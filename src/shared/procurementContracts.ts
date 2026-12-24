/**
 * DISTROVA — P4.2: Pure, Deterministic, DB-Agnostic Procurement & GRN Contracts.
 *
 * Schema Version: `p4.2.v1`
 *
 * CANONICAL AUTHORITIES REUSED (ZERO DUPLICATION):
 * - `SupplierId`, `ProductId` (`./catalogue.ts`)
 * - `UnitId`, `PackagingId`, `ExactRational`, `SerializedRational`, `UnitDimension` (`./catalogueTaxonomy.ts`)
 * - `WarehouseId` (`./warehouse.ts`)
 * - `BatchId` (`./batchInventory.ts`)
 * - `PaisaAmount`, `RoundingMode` (`./money.ts`)
 * - `ScaledQuantity` (`./quantity.ts`)
 * - `InventoryReferenceType`, `InventoryTransactionId`, `StockMovementId`, `InventoryPackagingSnapshotRef`, `MAX_INVENTORY_SCALED_QUANTITY` (`./inventory.ts`)
 * - `SUPPORTED_COST_CURRENCY`, `NeutralExactDecimalRate`, `TaxRecoverabilityStatus`, `CostEvidenceAvailabilityState` (`./costEvidenceContracts.ts`)
 * - `COSTING_POLICY_OWNER_DECISIONS`, `type UnresolvedOwnerDecision` (`./costingPolicyArchitecture.ts`)
 * - `TenantId`, `ActorId`, `ActorKind`, `PermissionCode`, `TenantContext`, `AuthPrincipal` (`./security.ts`)
 * - `WarehouseAccessGrant` (`./securityTenantIsolationContracts.ts`)
 * - `DomainEventEnvelope`, `SyncEnvelope` (`./events.ts`)
 * - `DomainId`, `AiAuthorityLevel` (`./constants.ts`)
 *
 * STRICT SCOPE BOUNDARIES (P4.2):
 * - Pure contracts, branded IDs, non-claims, and policy evidence types ONLY.
 * - ZERO database, SQL, ORM, migrations, repositories, HTTP APIs, UI, or `StockLedgerService` calls.
 * - ZERO persistence, idempotency backing, transactional outbox, or audit-sink claims.
 * - ZERO inventory mutation, batch/FEFO authority duplication, or warehouse authorization implementation.
 * - ZERO hardcoded costing, tax, free-goods, FX, rounding, or approval-threshold defaults.
 * - `OD-01`–`OD-10` remain explicitly `UNRESOLVED_OWNER_SIGN_OFF_REQUIRED`.
 * - `rolePermissionMatrixVerified` remains `false`.
 * - `AI` actors remain permanently `AdvisoryOnly` and cannot approve or mutate records.
 */

import type { BatchId } from './batchInventory.ts';
import type { ProductId, SupplierId } from './catalogue.ts';
import type {
  ExactRational,
  PackagingId,
  SerializedRational,
  UnitDimension,
  UnitId,
} from './catalogueTaxonomy.ts';
import { AiAuthorityLevel, DomainId } from './constants.ts';
import type {
  CostEvidenceAvailabilityState,
  NeutralExactDecimalRate,
  SupportedCostCurrency,
  TaxRecoverabilityStatus,
} from './costEvidenceContracts.ts';
import {
  COSTING_POLICY_OWNER_DECISIONS,
  type UnresolvedOwnerDecision,
} from './costingPolicyArchitecture.ts';
import type { DomainEventEnvelope, SyncEnvelope } from './events.ts';
import type {
  InventoryPackagingSnapshotRef,
  InventoryReferenceType,
  InventoryTransactionId,
  StockMovementId,
} from './inventory.ts';
import type { PaisaAmount, RoundingMode } from './money.ts';
import type { ScaledQuantity } from './quantity.ts';
import type { ActorId, PermissionCode, TenantId } from './security.ts';
import type { WarehouseId } from './warehouse.ts';

// ---------------------------------------------------------------------------
// Schema Version, Governance Non-Claims & Bounds
// ---------------------------------------------------------------------------

export const PROCUREMENT_CONTRACT_VERSION = 'p4.2.v1' as const;

export const MAX_PROCUREMENT_COLLECTION_SIZE = 500 as const;
export const MAX_PROCUREMENT_TEXT_LENGTH = 512 as const;

export interface ProcurementNonClaims {
  readonly isPersisted: false;
  readonly isIdempotencyBacked: false;
  readonly isTransactionalOutboxBacked: false;
  readonly isAuditSinkPersisted: false;
  readonly isInventoryAuthority: false;
  readonly canMutateInventoryLedger: false;
  readonly invokesStockLedgerService: false;
  readonly isSupplierMasterAuthority: false;
  readonly isFinancialLedgerOrGl: false;
  readonly isBatchFefoAuthority: false;
  readonly isValuationOrCostingAuthority: false;
  readonly warehousePostingEnabled: false;
  readonly rolePermissionMatrixVerified: false;
  readonly isAccountingPolicyRatified: false;
  readonly isTaxDeterminationOrAdvice: false;
  readonly isProductionReady: false;
  readonly aiAuthorityLevel: AiAuthorityLevel.AdvisoryOnly;
}

export const PROCUREMENT_NON_CLAIMS: ProcurementNonClaims = Object.freeze({
  isPersisted: false,
  isIdempotencyBacked: false,
  isTransactionalOutboxBacked: false,
  isAuditSinkPersisted: false,
  isInventoryAuthority: false,
  canMutateInventoryLedger: false,
  invokesStockLedgerService: false,
  isSupplierMasterAuthority: false,
  isFinancialLedgerOrGl: false,
  isBatchFefoAuthority: false,
  isValuationOrCostingAuthority: false,
  warehousePostingEnabled: false,
  rolePermissionMatrixVerified: false,
  isAccountingPolicyRatified: false,
  isTaxDeterminationOrAdvice: false,
  isProductionReady: false,
  aiAuthorityLevel: AiAuthorityLevel.AdvisoryOnly,
});

/**
 * Re-exported read-only reference to canonical P3.9.4 unresolved owner decisions
 * (`OD-01`–`OD-10`). None are defaulted or resolved by P4.2.
 */
export const PROCUREMENT_INHERITED_OWNER_DECISIONS: readonly UnresolvedOwnerDecision[] =
  COSTING_POLICY_OWNER_DECISIONS;

export type ProcurementOwnerDecisionId =
  | 'OD-01'
  | 'OD-02'
  | 'OD-03'
  | 'OD-04'
  | 'OD-05'
  | 'OD-06'
  | 'OD-07'
  | 'OD-08'
  | 'OD-09'
  | 'OD-10';

export const PROCUREMENT_OPEN_BLOCKERS = Object.freeze([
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
] as const);

// ---------------------------------------------------------------------------
// Provisional RBAC Permission Codes (Pending P2.4 & rolePermissionMatrixVerified)
// ---------------------------------------------------------------------------

/**
 * Provisional permission codes for contract validation ONLY.
 * Does NOT constitute an approved role-to-permission matrix
 * (`rolePermissionMatrixVerified === false`).
 */
export const PROCUREMENT_PERMISSIONS = {
  REQUISITION_READ: `${DomainId.CoreDistribution}:procurement:requisition:read` as PermissionCode,
  REQUISITION_WRITE: `${DomainId.CoreDistribution}:procurement:requisition:write` as PermissionCode,
  REQUISITION_APPROVE: `${DomainId.CoreDistribution}:procurement:requisition:approve` as PermissionCode,
  PO_READ: `${DomainId.CoreDistribution}:procurement:po:read` as PermissionCode,
  PO_WRITE: `${DomainId.CoreDistribution}:procurement:po:write` as PermissionCode,
  PO_APPROVE: `${DomainId.CoreDistribution}:procurement:po:approve` as PermissionCode,
  PO_ISSUE: `${DomainId.CoreDistribution}:procurement:po:issue` as PermissionCode,
  PO_CLOSE: `${DomainId.CoreDistribution}:procurement:po:close` as PermissionCode,
  PO_CANCEL: `${DomainId.CoreDistribution}:procurement:po:cancel` as PermissionCode,
  ASN_WRITE: `${DomainId.CoreDistribution}:procurement:asn:write` as PermissionCode,
  GRN_RECEIVE: `${DomainId.CoreDistribution}:procurement:grn:receive` as PermissionCode,
  GRN_INSPECT: `${DomainId.CoreDistribution}:procurement:grn:inspect` as PermissionCode,
  GRN_ACCEPT: `${DomainId.CoreDistribution}:procurement:grn:accept` as PermissionCode,
  GRN_POST: `${DomainId.CoreDistribution}:procurement:grn:post` as PermissionCode,
  GRN_REVERSE: `${DomainId.CoreDistribution}:procurement:grn:reverse` as PermissionCode,
  GRN_OVERRIDE: `${DomainId.CoreDistribution}:procurement:grn:override` as PermissionCode,
  INVOICE_READ: `${DomainId.CoreDistribution}:procurement:invoice:read` as PermissionCode,
  INVOICE_WRITE: `${DomainId.CoreDistribution}:procurement:invoice:write` as PermissionCode,
  INVOICE_MATCH: `${DomainId.CoreDistribution}:procurement:invoice:match` as PermissionCode,
  INVOICE_RESOLVE_HOLD: `${DomainId.CoreDistribution}:procurement:invoice:resolve_hold` as PermissionCode,
  RETURN_WRITE: `${DomainId.CoreDistribution}:procurement:return:write` as PermissionCode,
  RETURN_APPROVE: `${DomainId.CoreDistribution}:procurement:return:approve` as PermissionCode,
  RETURN_DISPATCH: `${DomainId.CoreDistribution}:procurement:return:dispatch` as PermissionCode,
  SUBSTITUTION_APPROVE: `${DomainId.CoreDistribution}:procurement:substitution:approve` as PermissionCode,
} as const;

export const PROCUREMENT_EVENT_TYPES = {
  REQUISITION_STATUS_CHANGED: 'core.distribution.procurement.requisition.status_changed',
  PO_REVISION_CREATED: 'core.distribution.procurement.po.revision_created',
  PO_STATUS_CHANGED: 'core.distribution.procurement.po.status_changed',
  APPROVAL_RECORDED: 'core.distribution.procurement.approval.recorded',
  ASN_STATUS_CHANGED: 'core.distribution.procurement.asn.status_changed',
  GRN_STATUS_CHANGED: 'core.distribution.procurement.grn.status_changed',
  INSPECTION_RECORDED: 'core.distribution.procurement.inspection.recorded',
  DISCREPANCY_RECORDED: 'core.distribution.procurement.discrepancy.recorded',
  ACCEPTANCE_DECIDED: 'core.distribution.procurement.acceptance.decided',
  INVOICE_MATCH_EVALUATED: 'core.distribution.procurement.invoice.match_evaluated',
  RETURN_STATUS_CHANGED: 'core.distribution.procurement.return.status_changed',
  CREDIT_NOTE_REFERENCED: 'core.distribution.procurement.credit_note.referenced',
  SUBSTITUTION_DECIDED: 'core.distribution.procurement.substitution.decided',
} as const;

export type ProcurementEventType =
  (typeof PROCUREMENT_EVENT_TYPES)[keyof typeof PROCUREMENT_EVENT_TYPES];

// ---------------------------------------------------------------------------
// Branded Procurement Document Identifiers (No Duplicate External IDs)
// ---------------------------------------------------------------------------

declare const requisitionIdBrand: unique symbol;
declare const requisitionLineIdBrand: unique symbol;
declare const purchaseOrderIdBrand: unique symbol;
declare const purchaseOrderRevisionIdBrand: unique symbol;
declare const purchaseOrderLineIdBrand: unique symbol;
declare const approvalIdBrand: unique symbol;
declare const asnIdBrand: unique symbol;
declare const asnLineIdBrand: unique symbol;
declare const goodsReceiptIdBrand: unique symbol;
declare const goodsReceiptLineIdBrand: unique symbol;
declare const inspectionIdBrand: unique symbol;
declare const inspectionLineIdBrand: unique symbol;
declare const discrepancyIdBrand: unique symbol;
declare const acceptanceDecisionIdBrand: unique symbol;
declare const supplierInvoiceIdBrand: unique symbol;
declare const supplierInvoiceLineIdBrand: unique symbol;
declare const supplierReturnIdBrand: unique symbol;
declare const supplierReturnLineIdBrand: unique symbol;
declare const creditNoteIdBrand: unique symbol;
declare const supplierOfferIdBrand: unique symbol;
declare const substitutionRequestIdBrand: unique symbol;
declare const commitmentEntryIdBrand: unique symbol;

export type RequisitionId = string & { readonly [requisitionIdBrand]: true };
export type RequisitionLineId = string & { readonly [requisitionLineIdBrand]: true };
export type PurchaseOrderId = string & { readonly [purchaseOrderIdBrand]: true };
export type PurchaseOrderRevisionId = string & { readonly [purchaseOrderRevisionIdBrand]: true };
export type PurchaseOrderLineId = string & { readonly [purchaseOrderLineIdBrand]: true };
export type ApprovalId = string & { readonly [approvalIdBrand]: true };
export type AsnId = string & { readonly [asnIdBrand]: true };
export type AsnLineId = string & { readonly [asnLineIdBrand]: true };
export type GoodsReceiptId = string & { readonly [goodsReceiptIdBrand]: true };
export type GoodsReceiptLineId = string & { readonly [goodsReceiptLineIdBrand]: true };
export type InspectionId = string & { readonly [inspectionIdBrand]: true };
export type InspectionLineId = string & { readonly [inspectionLineIdBrand]: true };
export type DiscrepancyId = string & { readonly [discrepancyIdBrand]: true };
export type AcceptanceDecisionId = string & { readonly [acceptanceDecisionIdBrand]: true };
export type SupplierInvoiceId = string & { readonly [supplierInvoiceIdBrand]: true };
export type SupplierInvoiceLineId = string & { readonly [supplierInvoiceLineIdBrand]: true };
export type SupplierReturnId = string & { readonly [supplierReturnIdBrand]: true };
export type SupplierReturnLineId = string & { readonly [supplierReturnLineIdBrand]: true };
export type CreditNoteId = string & { readonly [creditNoteIdBrand]: true };
export type SupplierOfferId = string & { readonly [supplierOfferIdBrand]: true };
export type SubstitutionRequestId = string & { readonly [substitutionRequestIdBrand]: true };
export type CommitmentEntryId = string & { readonly [commitmentEntryIdBrand]: true };

export const asRequisitionId = (v: string): RequisitionId => v as RequisitionId;
export const asPurchaseOrderId = (v: string): PurchaseOrderId => v as PurchaseOrderId;
export const asPurchaseOrderRevisionId = (v: string): PurchaseOrderRevisionId =>
  v as PurchaseOrderRevisionId;
export const asPurchaseOrderLineId = (v: string): PurchaseOrderLineId => v as PurchaseOrderLineId;
export const asApprovalId = (v: string): ApprovalId => v as ApprovalId;
export const asAsnId = (v: string): AsnId => v as AsnId;
export const asGoodsReceiptId = (v: string): GoodsReceiptId => v as GoodsReceiptId;
export const asGoodsReceiptLineId = (v: string): GoodsReceiptLineId => v as GoodsReceiptLineId;
export const asInspectionId = (v: string): InspectionId => v as InspectionId;
export const asDiscrepancyId = (v: string): DiscrepancyId => v as DiscrepancyId;
export const asAcceptanceDecisionId = (v: string): AcceptanceDecisionId =>
  v as AcceptanceDecisionId;
export const asSupplierInvoiceId = (v: string): SupplierInvoiceId => v as SupplierInvoiceId;
export const asSupplierInvoiceLineId = (v: string): SupplierInvoiceLineId =>
  v as SupplierInvoiceLineId;
export const asSupplierReturnId = (v: string): SupplierReturnId => v as SupplierReturnId;
export const asCreditNoteId = (v: string): CreditNoteId => v as CreditNoteId;
export const asSupplierOfferId = (v: string): SupplierOfferId => v as SupplierOfferId;
export const asSubstitutionRequestId = (v: string): SubstitutionRequestId =>
  v as SubstitutionRequestId;

// ---------------------------------------------------------------------------
// Error Codes, Severity & Deterministic Validation Envelope
// ---------------------------------------------------------------------------

export enum ProcurementErrorCode {
  ValidationError = 'PROC_VALIDATION_ERROR',
  MalformedInput = 'PROC_MALFORMED_INPUT',
  PrototypePollutionKey = 'PROC_PROTOTYPE_POLLUTION_KEY',
  CollectionLimitExceeded = 'PROC_COLLECTION_LIMIT_EXCEEDED',
  InvalidLifecycleState = 'PROC_INVALID_LIFECYCLE_STATE',
  IllegalTransition = 'PROC_ILLEGAL_TRANSITION',
  TerminalStateLocked = 'PROC_TERMINAL_STATE_LOCKED',
  SelfTransitionRejected = 'PROC_SELF_TRANSITION_REJECTED',
  MissingRequiredEvidence = 'PROC_MISSING_REQUIRED_EVIDENCE',
  TenantMismatch = 'PROC_TENANT_MISMATCH',
  TenantContextUnverified = 'PROC_TENANT_CONTEXT_UNVERIFIED',
  WarehouseMismatch = 'PROC_WAREHOUSE_MISMATCH',
  WarehouseAccessUnavailable = 'PROC_WAREHOUSE_ACCESS_UNAVAILABLE',
  WarehouseAccessDenied = 'PROC_WAREHOUSE_ACCESS_DENIED',
  PermissionDenied = 'PROC_PERMISSION_DENIED',
  AiMutationForbidden = 'PROC_AI_MUTATION_FORBIDDEN',
  SegregationOfDutiesViolation = 'PROC_SOD_VIOLATION',
  InvalidApprovalEvidence = 'PROC_INVALID_APPROVAL_EVIDENCE',
  ApprovalExpired = 'PROC_APPROVAL_EXPIRED',
  ApprovalSubjectMismatch = 'PROC_APPROVAL_SUBJECT_MISMATCH',
  DuplicateLineId = 'PROC_DUPLICATE_LINE_ID',
  ReplayDetected = 'PROC_REPLAY_DETECTED',
  InvalidQuantity = 'PROC_INVALID_QUANTITY',
  QuantityOverflow = 'PROC_QUANTITY_OVERFLOW',
  QuantityConservationFailed = 'PROC_QUANTITY_CONSERVATION_FAILED',
  RejectedOrDamagedAccepted = 'PROC_REJECTED_OR_DAMAGED_ACCEPTED',
  PostedExceedsAccepted = 'PROC_POSTED_EXCEEDS_ACCEPTED',
  PhysicalReceiptEquatedToAccepted = 'PROC_PHYSICAL_RECEIPT_EQUATED_TO_ACCEPTED',
  OverReceiptNotPermitted = 'PROC_OVER_RECEIPT_NOT_PERMITTED',
  PartialReceiptExceedsRemaining = 'PROC_PARTIAL_RECEIPT_EXCEEDS_REMAINING',
  UomDimensionMismatch = 'PROC_UOM_DIMENSION_MISMATCH',
  UomConversionMismatch = 'PROC_UOM_CONVERSION_MISMATCH',
  UomRoundingDrift = 'PROC_UOM_ROUNDING_DRIFT',
  InvalidRationalFactor = 'PROC_INVALID_RATIONAL_FACTOR',
  OfferExpired = 'PROC_OFFER_EXPIRED',
  OfferNotYetValid = 'PROC_OFFER_NOT_YET_VALID',
  UnsupportedCurrency = 'PROC_UNSUPPORTED_CURRENCY',
  MoqNotMet = 'PROC_MOQ_NOT_MET',
  PackMultipleViolation = 'PROC_PACK_MULTIPLE_VIOLATION',
  InvalidCommercialTerms = 'PROC_INVALID_COMMERCIAL_TERMS',
  TaxPolicyUnresolved = 'PROC_TAX_POLICY_UNRESOLVED',
  BatchRequirementFailed = 'PROC_BATCH_REQUIREMENT_FAILED',
  ShelfLifeViolation = 'PROC_SHELF_LIFE_VIOLATION',
  SubstitutionUnauthorized = 'PROC_SUBSTITUTION_UNAUTHORIZED',
  DuplicateInvoice = 'PROC_DUPLICATE_INVOICE',
  ThreeWayQtyMismatch = 'PROC_THREE_WAY_QTY_MISMATCH',
  ThreeWayPriceMismatch = 'PROC_THREE_WAY_PRICE_MISMATCH',
  MissingGrnReference = 'PROC_MISSING_GRN_REFERENCE',
  BonusQuantityPolicyUnresolved = 'PROC_BONUS_POLICY_UNRESOLVED',
  UnresolvedOwnerDecision = 'PROC_UNRESOLVED_OWNER_DECISION',
  InvalidAuditEnvelope = 'PROC_INVALID_AUDIT_ENVELOPE',
}

export enum ProcurementFindingSeverity {
  Info = 'INFO',
  Warning = 'WARNING',
  Error = 'ERROR',
  Critical = 'CRITICAL',
}

export interface ProcurementFinding {
  readonly code: ProcurementErrorCode;
  readonly severity: ProcurementFindingSeverity;
  readonly field: string;
  readonly message: string;
  readonly policyRef?: ProcurementOwnerDecisionId | null;
}

export interface ProcurementValidationResult<TValue = true> {
  readonly valid: boolean;
  readonly value: TValue | null;
  readonly findings: readonly ProcurementFinding[];
  readonly contractVersion: typeof PROCUREMENT_CONTRACT_VERSION;
  readonly nonClaims: ProcurementNonClaims;
}

// ---------------------------------------------------------------------------
// Lifecycle Status Enums (Shared Across Contracts & State Machines)
// ---------------------------------------------------------------------------

export enum RequisitionLifecycleStatus {
  Draft = 'draft',
  Submitted = 'submitted',
  UnderReview = 'under_review',
  Approved = 'approved',
  ConvertedToPo = 'converted_to_po',
  Rejected = 'rejected',
  Cancelled = 'cancelled',
}

export enum PurchaseOrderLifecycleStatus {
  Draft = 'draft',
  PendingApproval = 'pending_approval',
  Approved = 'approved',
  Issued = 'issued',
  PartiallyReceived = 'partially_received',
  FullyReceived = 'fully_received',
  ShortClosed = 'short_closed',
  Closed = 'closed',
  Cancelled = 'cancelled',
}

export enum ApprovalLifecycleStatus {
  Pending = 'pending',
  Approved = 'approved',
  Rejected = 'rejected',
  Withdrawn = 'withdrawn',
  Expired = 'expired',
  Superseded = 'superseded',
}

export enum AsnLifecycleStatus {
  Draft = 'draft',
  Submitted = 'submitted',
  InTransit = 'in_transit',
  Arrived = 'arrived',
  Received = 'received',
  Cancelled = 'cancelled',
}

export enum GoodsReceiptLifecycleStatus {
  Draft = 'draft',
  Received = 'received',
  Inspecting = 'inspecting',
  Inspected = 'inspected',
  Quarantined = 'quarantined',
  ReadyToPost = 'ready_to_post',
  Posted = 'posted',
  Reversed = 'reversed',
  Cancelled = 'cancelled',
}

export enum InspectionLifecycleStatus {
  Pending = 'pending',
  InProgress = 'in_progress',
  Passed = 'passed',
  PassedWithConcession = 'passed_with_concession',
  HoldQuarantine = 'hold_quarantine',
  FailedRejected = 'failed_rejected',
}

export enum ReceiptAcceptanceLifecycleStatus {
  PendingDecision = 'pending_decision',
  Accepted = 'accepted',
  PartiallyAccepted = 'partially_accepted',
  Rejected = 'rejected',
  RevokedBeforePost = 'revoked_before_post',
}

export enum SupplierInvoiceMatchLifecycleStatus {
  Received = 'received',
  MatchingInProgress = 'matching_in_progress',
  Matched = 'matched',
  MatchedWithinTolerance = 'matched_within_tolerance',
  HoldQtyVariance = 'hold_qty_variance',
  HoldPriceVariance = 'hold_price_variance',
  HoldDuplicate = 'hold_duplicate',
  ManuallyApprovedException = 'manually_approved_exception',
  Rejected = 'rejected',
}

export enum ReturnToSupplierLifecycleStatus {
  Draft = 'draft',
  PendingApproval = 'pending_approval',
  Approved = 'approved',
  Dispatched = 'dispatched',
  Acknowledged = 'acknowledged',
  Settled = 'settled',
  Cancelled = 'cancelled',
}

// ---------------------------------------------------------------------------
// Distinct Quantity Profile (Zero Conflation, Zero Silent Clamping)
// ---------------------------------------------------------------------------

/**
 * Explicitly distinguishes all 14 lifecycle quantities plus optional promotional/
 * free-goods quantity in canonical base units (`ScaledQuantity`, scale 1000).
 *
 * INVARIANT: `received` is physical arrival ONLY — NEVER equivalent to
 * `accepted` or `posted`.
 */
export interface ProcurementQuantityProfile {
  readonly ordered: ScaledQuantity;
  readonly approved: ScaledQuantity;
  readonly dispatched: ScaledQuantity;
  readonly received: ScaledQuantity;
  readonly inspected: ScaledQuantity;
  readonly accepted: ScaledQuantity;
  readonly rejected: ScaledQuantity;
  readonly damaged: ScaledQuantity;
  readonly short: ScaledQuantity;
  readonly excess: ScaledQuantity;
  readonly pending: ScaledQuantity;
  readonly posted: ScaledQuantity;
  readonly invoiced: ScaledQuantity;
  readonly returned: ScaledQuantity;
  readonly freeGoodsPromotional: ScaledQuantity;
}

// ---------------------------------------------------------------------------
// Explicit Unresolved Policy Input Wrapper (OD-01–OD-10)
// ---------------------------------------------------------------------------

export type PolicyResolutionState =
  | 'UNRESOLVED_OWNER_SIGN_OFF_REQUIRED'
  | 'EXPLICIT_CALLER_SUPPLIED';

export interface UnresolvedPolicyInput<TPolicy = unknown> {
  readonly decisionId: ProcurementOwnerDecisionId;
  readonly resolutionState: PolicyResolutionState;
  readonly value: TPolicy | null;
  readonly signOffEvidenceRef: string | null;
}

// ---------------------------------------------------------------------------
// Commercial & Policy Evidence Contracts
// ---------------------------------------------------------------------------

export interface SupplierOfferEvidence {
  readonly offerId: SupplierOfferId;
  readonly tenantId: TenantId;
  readonly supplierId: SupplierId;
  readonly productId: ProductId;
  readonly packagingId: PackagingId | null;
  readonly baseUnitId: UnitId;
  readonly currency: SupportedCostCurrency | string;
  readonly unitRate: NeutralExactDecimalRate;
  readonly validFrom: string;
  readonly validUntil: string;
  readonly isAuthoritativeMaster: false;
  readonly fxPolicyRef: UnresolvedPolicyInput | null;
}

export interface MoqPackConstraint {
  readonly productId: ProductId;
  readonly baseUnitId: UnitId;
  readonly minimumOrderQty: ScaledQuantity;
  readonly packMultipleQty: ScaledQuantity;
  readonly allowBelowMoqOverrideRef: ApprovalId | null;
}

export interface FreeGoodsPromotionalEvidence {
  readonly schemeRef: string;
  readonly paidBaseQty: ScaledQuantity;
  readonly freeGoodsBaseQty: ScaledQuantity;
  readonly accountingTreatmentPolicy: UnresolvedPolicyInput<string>;
}

export interface FreightChargeEvidence {
  readonly chargeRef: string;
  readonly currency: SupportedCostCurrency | string;
  readonly amountPaisa: PaisaAmount;
  readonly allocationPolicyRef: UnresolvedPolicyInput<string>;
}

export interface TaxLineEvidence {
  readonly taxCode: string;
  readonly rate: NeutralExactDecimalRate;
  readonly amountPaisa: PaisaAmount;
  readonly recoverability: TaxRecoverabilityStatus;
  readonly taxPolicyRef: UnresolvedPolicyInput<string>;
}

export interface CreditTermsEvidence {
  readonly termsCode: string;
  readonly creditDays: number;
  readonly earlyPaymentDiscountRate: NeutralExactDecimalRate | null;
  readonly earlyPaymentDays: number | null;
}

export interface CommercialTermsEvidence {
  readonly currency: SupportedCostCurrency | string;
  readonly discountRate: NeutralExactDecimalRate | null;
  readonly discountAmountPaisa: PaisaAmount | null;
  readonly freightCharges: readonly FreightChargeEvidence[];
  readonly taxLines: readonly TaxLineEvidence[];
  readonly creditTerms: CreditTermsEvidence | null;
  readonly freeGoodsSchemes: readonly FreeGoodsPromotionalEvidence[];
  readonly availabilityState: CostEvidenceAvailabilityState;
}

export interface LeadTimeCommitmentEvidence {
  readonly supplierId: SupplierId;
  readonly productId: ProductId | null;
  readonly warehouseId: WarehouseId | null;
  readonly committedLeadTimeDays: number;
  readonly agreedDeliveryDate: string | null;
  readonly sourceRef: string;
}

export interface BatchExpiryRequirement {
  readonly batchTrackingRequired: boolean;
  readonly expiryTrackingRequired: boolean;
  readonly minRemainingShelfLifeDays: number | null;
  readonly concessionApprovalId: ApprovalId | null;
}

export interface BatchExpiryInspectionEvidence {
  readonly productId: ProductId;
  readonly batchId: BatchId | null;
  readonly supplierBatchRef: string | null;
  readonly manufacturingDate: string | null;
  readonly expiryDate: string | null;
  readonly requirement: BatchExpiryRequirement;
  readonly isBatchFefoAuthority: false;
}

export interface SubstitutionRequestEvidence {
  readonly substitutionId: SubstitutionRequestId;
  readonly tenantId: TenantId;
  readonly purchaseOrderId: PurchaseOrderId;
  readonly purchaseOrderLineId: PurchaseOrderLineId;
  readonly originalProductId: ProductId;
  readonly substitutedProductId: ProductId;
  readonly reason: string;
  readonly requestedBy: ActorId;
  readonly requestedAt: string;
  readonly approvalEvidence: ApprovalEvidenceRecord | null;
}

/**
 * Caller-supplied invoice matching tolerance configuration.
 * NO global defaults are invented by P4.2.
 */
export interface ThreeWayMatchTolerancePolicy {
  readonly policyId: string;
  readonly tenantId: TenantId;
  readonly qtyToleranceBaseUnits: ScaledQuantity;
  readonly priceTolerancePaisa: PaisaAmount;
  readonly allowOverReceiptWithoutOverride: boolean;
  readonly approvedByRef: string;
}

// ---------------------------------------------------------------------------
// Core Procurement Document Contracts
// ---------------------------------------------------------------------------

export interface ApprovalRequirement {
  readonly requiredPermission: PermissionCode;
  readonly requiresSegregationOfDuties: boolean;
  readonly subjectType:
    | 'requisition'
    | 'purchase_order_revision'
    | 'grn_override'
    | 'receipt_acceptance'
    | 'invoice_hold_resolution'
    | 'return_to_supplier'
    | 'substitution';
  readonly subjectId: string;
  readonly subjectRevision: number;
  readonly tenantId: TenantId;
  readonly warehouseId: WarehouseId | null;
}

export interface ApprovalEvidenceRecord {
  readonly approvalId: ApprovalId;
  readonly tenantId: TenantId;
  readonly warehouseId: WarehouseId | null;
  readonly subjectType: ApprovalRequirement['subjectType'];
  readonly subjectId: string;
  readonly subjectRevision: number;
  readonly status: ApprovalLifecycleStatus;
  readonly approverActorId: ActorId;
  readonly creatorActorId: ActorId;
  readonly approverActorKind: 'human_user' | 'service_account' | 'ai_agent';
  readonly approverPermissionGranted: boolean;
  readonly decisionReason: string;
  readonly decidedAt: string;
  readonly expiresAt: string | null;
  readonly payloadHash: string;
}

export interface PurchaseRequisitionLine {
  readonly lineId: RequisitionLineId;
  readonly productId: ProductId;
  readonly baseUnitId: UnitId;
  readonly requestedQty: ScaledQuantity;
  readonly freeGoodsRequestedQty: ScaledQuantity;
  readonly preferredSupplierId: SupplierId | null;
  readonly sourceAdvisoryRef: string | null;
}

export interface PurchaseRequisitionRecord {
  readonly requisitionId: RequisitionId;
  readonly tenantId: TenantId;
  readonly warehouseId: WarehouseId;
  readonly status: RequisitionLifecycleStatus;
  readonly revision: number;
  readonly createdBy: ActorId;
  readonly createdAt: string;
  readonly lines: readonly PurchaseRequisitionLine[];
  readonly approvalEvidence: readonly ApprovalEvidenceRecord[];
}

export interface PurchaseOrderLine {
  readonly lineId: PurchaseOrderLineId;
  readonly productId: ProductId;
  readonly baseUnitId: UnitId;
  readonly packagingSnapshot: InventoryPackagingSnapshotRef | null;
  readonly orderedQty: ScaledQuantity;
  readonly approvedQty: ScaledQuantity;
  readonly freeGoodsQty: ScaledQuantity;
  readonly cancelledQty: ScaledQuantity;
  readonly shortClosedQty: ScaledQuantity;
  readonly currency: SupportedCostCurrency | string;
  readonly unitRate: NeutralExactDecimalRate;
  readonly lineTotalPaisa: PaisaAmount;
  readonly moqConstraint: MoqPackConstraint | null;
  readonly offerRef: SupplierOfferId | null;
  readonly taxLines: readonly TaxLineEvidence[];
}

export interface PurchaseOrderRevisionRecord {
  readonly revisionId: PurchaseOrderRevisionId;
  readonly purchaseOrderId: PurchaseOrderId;
  readonly revisionNumber: number;
  readonly tenantId: TenantId;
  readonly warehouseId: WarehouseId;
  readonly supplierId: SupplierId;
  readonly supersededRevisionId: PurchaseOrderRevisionId | null;
  readonly changeReason: string;
  readonly payloadHash: string;
  readonly createdBy: ActorId;
  readonly createdAt: string;
  readonly lines: readonly PurchaseOrderLine[];
  readonly commercialTerms: CommercialTermsEvidence;
  readonly isImmutableSnapshot: true;
}

export interface PurchaseOrderRecord {
  readonly purchaseOrderId: PurchaseOrderId;
  readonly poNumber: string;
  readonly tenantId: TenantId;
  readonly warehouseId: WarehouseId;
  readonly supplierId: SupplierId;
  readonly requisitionId: RequisitionId | null;
  readonly status: PurchaseOrderLifecycleStatus;
  readonly currentRevisionNumber: number;
  readonly currentRevision: PurchaseOrderRevisionRecord;
  readonly leadTimeCommitment: LeadTimeCommitmentEvidence | null;
  readonly createdBy: ActorId;
  readonly createdAt: string;
  readonly approvalEvidence: readonly ApprovalEvidenceRecord[];
}

/**
 * Operational purchase commitment evidence ONLY — explicitly NOT a financial
 * ledger, GL entry, inventory balance, or reservation.
 */
export interface PurchaseCommitmentEvidenceRecord {
  readonly commitmentEntryId: CommitmentEntryId;
  readonly tenantId: TenantId;
  readonly warehouseId: WarehouseId;
  readonly purchaseOrderId: PurchaseOrderId;
  readonly purchaseOrderLineId: PurchaseOrderLineId;
  readonly revisionNumber: number;
  readonly openCommittedQty: ScaledQuantity;
  readonly openExposurePaisa: PaisaAmount;
  readonly currency: SupportedCostCurrency | string;
  readonly recordedAt: string;
  readonly isFinancialLedgerOrGl: false;
  readonly isInventoryBalance: false;
}

export interface AsnLineRecord {
  readonly asnLineId: AsnLineId;
  readonly purchaseOrderLineId: PurchaseOrderLineId;
  readonly productId: ProductId;
  readonly baseUnitId: UnitId;
  readonly dispatchedQty: ScaledQuantity;
  readonly dispatchedFreeGoodsQty: ScaledQuantity;
  readonly expectedSupplierBatchRef: string | null;
  readonly expectedExpiryDate: string | null;
}

export interface AdvanceShippingNoticeRecord {
  readonly asnId: AsnId;
  readonly tenantId: TenantId;
  readonly warehouseId: WarehouseId;
  readonly supplierId: SupplierId;
  readonly purchaseOrderId: PurchaseOrderId;
  readonly poRevisionNumber: number;
  readonly status: AsnLifecycleStatus;
  readonly deliveryChallanRef: string;
  readonly expectedArrivalAt: string;
  readonly lines: readonly AsnLineRecord[];
  readonly createdBy: ActorId;
  readonly createdAt: string;
}

export type GrnEntryMode =
  | 'against_po_with_asn'
  | 'against_po_direct'
  | 'blind_unscheduled_hold';

export interface GrnUomConversionTrace {
  readonly enteredUnitId: UnitId;
  readonly enteredDimension: UnitDimension;
  readonly baseUnitId: UnitId;
  readonly baseDimension: UnitDimension;
  readonly enteredQty: ScaledQuantity;
  readonly baseQty: ScaledQuantity;
  readonly factor: ExactRational | SerializedRational;
  readonly roundingMode: RoundingMode | null;
  readonly exactProductRequired: boolean;
}

export interface GoodsReceiptLineRecord {
  readonly lineId: GoodsReceiptLineId;
  readonly purchaseOrderLineId: PurchaseOrderLineId | null;
  readonly asnLineId: AsnLineId | null;
  readonly productId: ProductId;
  readonly baseUnitId: UnitId;
  readonly receivedQty: ScaledQuantity;
  readonly receivedFreeGoodsQty: ScaledQuantity;
  readonly acceptedQty: ScaledQuantity;
  readonly rejectedQty: ScaledQuantity;
  readonly damagedQty: ScaledQuantity;
  readonly postedQty: ScaledQuantity;
  readonly uomTrace: GrnUomConversionTrace | null;
  readonly batchEvidence: BatchExpiryInspectionEvidence | null;
  readonly lineIdempotencyKey: string;
}

export interface GoodsReceiptRecord {
  readonly goodsReceiptId: GoodsReceiptId;
  readonly grnNumber: string;
  readonly tenantId: TenantId;
  readonly warehouseId: WarehouseId;
  readonly supplierId: SupplierId;
  readonly purchaseOrderId: PurchaseOrderId | null;
  readonly poRevisionNumber: number | null;
  readonly asnId: AsnId | null;
  readonly entryMode: GrnEntryMode;
  readonly status: GoodsReceiptLifecycleStatus;
  readonly deliveryChallanRef: string;
  readonly receivedAt: string;
  readonly receivedBy: ActorId;
  readonly ledgerReferenceType: InventoryReferenceType.Grn;
  readonly linkedInventoryTransactionId: InventoryTransactionId | null;
  readonly linkedStockMovementIds: readonly StockMovementId[];
  readonly lines: readonly GoodsReceiptLineRecord[];
  readonly isStockPostedByContract: false;
}

export type DiscrepancyType =
  | 'SHORT_DELIVERY'
  | 'OVER_DELIVERY'
  | 'DAMAGED_GOODS'
  | 'EXPIRED_AT_RECEIPT'
  | 'SHORT_SHELF_LIFE'
  | 'WRONG_PRODUCT'
  | 'WRONG_BATCH'
  | 'MISSING_BONUS_STOCK'
  | 'PRICE_VARIANCE'
  | 'TAX_VARIANCE'
  | 'DOCUMENTATION_MISMATCH';

export interface ReceivingDiscrepancyRecord {
  readonly discrepancyId: DiscrepancyId;
  readonly tenantId: TenantId;
  readonly warehouseId: WarehouseId;
  readonly goodsReceiptId: GoodsReceiptId;
  readonly goodsReceiptLineId: GoodsReceiptLineId;
  readonly discrepancyType: DiscrepancyType;
  readonly varianceQty: ScaledQuantity | null;
  readonly variancePaisa: PaisaAmount | null;
  readonly evidenceRefs: readonly string[];
  readonly recordedBy: ActorId;
  readonly recordedAt: string;
}

export interface InspectionLineResult {
  readonly inspectionLineId: InspectionLineId;
  readonly goodsReceiptLineId: GoodsReceiptLineId;
  readonly productId: ProductId;
  readonly inspectedQty: ScaledQuantity;
  readonly passedQty: ScaledQuantity;
  readonly quarantineQty: ScaledQuantity;
  readonly rejectedQty: ScaledQuantity;
  readonly damagedQty: ScaledQuantity;
  readonly disposition:
    | 'PASS'
    | 'PASS_WITH_CONCESSION'
    | 'QUARANTINE_HOLD'
    | 'REJECT_DAMAGED'
    | 'REJECT_EXPIRED'
    | 'REJECT_WRONG_SKU';
  readonly batchInspection: BatchExpiryInspectionEvidence | null;
  readonly discrepancyIds: readonly DiscrepancyId[];
}

export interface ReceivingInspectionRecord {
  readonly inspectionId: InspectionId;
  readonly tenantId: TenantId;
  readonly warehouseId: WarehouseId;
  readonly goodsReceiptId: GoodsReceiptId;
  readonly status: InspectionLifecycleStatus;
  readonly inspectedBy: ActorId;
  readonly inspectedAt: string;
  readonly lineResults: readonly InspectionLineResult[];
}

export interface ReceiptAcceptanceDecisionRecord {
  readonly acceptanceDecisionId: AcceptanceDecisionId;
  readonly tenantId: TenantId;
  readonly warehouseId: WarehouseId;
  readonly goodsReceiptId: GoodsReceiptId;
  readonly inspectionId: InspectionId;
  readonly status: ReceiptAcceptanceLifecycleStatus;
  readonly totalAcceptedQty: ScaledQuantity;
  readonly totalRejectedQty: ScaledQuantity;
  readonly totalDamagedQty: ScaledQuantity;
  readonly decidedBy: ActorId;
  readonly decidedAt: string;
  readonly reason: string;
  readonly approvalEvidence: ApprovalEvidenceRecord | null;
  readonly postsInventoryDirectly: false;
}

export interface SupplierInvoiceLineRecord {
  readonly invoiceLineId: SupplierInvoiceLineId;
  readonly purchaseOrderLineId: PurchaseOrderLineId;
  readonly goodsReceiptLineIds: readonly GoodsReceiptLineId[];
  readonly productId: ProductId;
  readonly baseUnitId: UnitId;
  readonly invoicedPaidQty: ScaledQuantity;
  readonly invoicedFreeGoodsQty: ScaledQuantity;
  readonly unitRate: NeutralExactDecimalRate;
  readonly lineNetTotalPaisa: PaisaAmount;
  readonly taxLines: readonly TaxLineEvidence[];
}

export interface SupplierInvoiceRecord {
  readonly invoiceId: SupplierInvoiceId;
  readonly tenantId: TenantId;
  readonly supplierId: SupplierId;
  readonly purchaseOrderId: PurchaseOrderId;
  readonly rawInvoiceNumber: string;
  readonly normalizedInvoiceNumber: string;
  readonly fiscalYear: string;
  readonly invoiceDate: string;
  readonly currency: SupportedCostCurrency | string;
  readonly totalPaisa: PaisaAmount;
  readonly status: SupplierInvoiceMatchLifecycleStatus;
  readonly lines: readonly SupplierInvoiceLineRecord[];
  readonly submittedBy: ActorId;
  readonly submittedAt: string;
}

export interface ThreeWayMatchResult {
  readonly invoiceId: SupplierInvoiceId;
  readonly purchaseOrderId: PurchaseOrderId;
  readonly tenantId: TenantId;
  readonly outcomeStatus: SupplierInvoiceMatchLifecycleStatus;
  readonly tolerancePolicyId: string;
  readonly qtyVarianceBaseUnits: ScaledQuantity;
  readonly priceVariancePaisa: PaisaAmount;
  readonly freeGoodsVarianceBaseUnits: ScaledQuantity;
  readonly findings: readonly ProcurementFinding[];
  readonly evaluatedAt: string;
}

export interface SupplierReturnLineRecord {
  readonly returnLineId: SupplierReturnLineId;
  readonly goodsReceiptLineId: GoodsReceiptLineId;
  readonly productId: ProductId;
  readonly baseUnitId: UnitId;
  readonly batchId: BatchId | null;
  readonly returnQty: ScaledQuantity;
  readonly reasonCode: DiscrepancyType;
  readonly linkedInventoryTransactionId: InventoryTransactionId | null;
}

export interface CreditNoteReferenceRecord {
  readonly creditNoteId: CreditNoteId;
  readonly tenantId: TenantId;
  readonly supplierId: SupplierId;
  readonly supplierReturnId: SupplierReturnId | null;
  readonly rawCreditNoteNumber: string;
  readonly issuedDate: string;
  readonly currency: SupportedCostCurrency | string;
  readonly amountPaisa: PaisaAmount;
  readonly costReversalPolicyRef: UnresolvedPolicyInput<string>;
}

export interface SupplierReturnRecord {
  readonly supplierReturnId: SupplierReturnId;
  readonly tenantId: TenantId;
  readonly warehouseId: WarehouseId;
  readonly supplierId: SupplierId;
  readonly goodsReceiptId: GoodsReceiptId;
  readonly status: ReturnToSupplierLifecycleStatus;
  readonly lines: readonly SupplierReturnLineRecord[];
  readonly creditNoteRef: CreditNoteReferenceRecord | null;
  readonly createdBy: ActorId;
  readonly createdAt: string;
  readonly approvalEvidence: readonly ApprovalEvidenceRecord[];
}

// ---------------------------------------------------------------------------
// Procurement Audit-Event Envelope (Composes Canonical DomainEventEnvelope)
// ---------------------------------------------------------------------------

export interface ProcurementAuditEventPayload {
  readonly contractVersion: typeof PROCUREMENT_CONTRACT_VERSION;
  readonly entityType: string;
  readonly entityId: string;
  readonly warehouseId: WarehouseId | null;
  readonly previousState: string | null;
  readonly nextState: string | null;
  readonly evidenceRefs: readonly string[];
  readonly payloadHash: string;
  readonly isPersisted: false;
  readonly isOutboxGuaranteed: false;
}

export type ProcurementAuditEventEnvelope = DomainEventEnvelope<
  ProcurementEventType,
  ProcurementAuditEventPayload
>;

export type ProcurementSyncEnvelope = SyncEnvelope<ProcurementAuditEventPayload>;
