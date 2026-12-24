/**
 * DISTROVA — P4.10: Pure, Deterministic GRN Acceptance Contracts &
 * Inventory Authority Integration Boundary.
 *
 * Schema Version: `p4.10.v1`
 *
 * CANONICAL AUTHORITIES REUSED (ZERO DUPLICATION):
 * - `ProductId`, `SupplierId` (`./catalogue.ts`)
 * - `UnitId` (`./catalogueTaxonomy.ts`)
 * - `WarehouseId`, `WarehouseAttributionRef` (`./warehouse.ts`)
 * - `BatchId` (`./batchInventory.ts`)
 * - `ScaledQuantity` (`./quantity.ts`)
 * - `UnresolvedOwnerDecision` (`./costingPolicyArchitecture.ts`)
 * - `InventoryReferenceType`, `InventoryTransactionType`, `StockBucket`,
 *   `StockMovementDirection`, `StockMovementType`, `InventoryTransactionId`,
 *   `InventoryPostingId`, `StockMovementId`, `INVENTORY_EVENT_TYPES`,
 *   `INVENTORY_PERMISSIONS` (`./inventory.ts`)
 * - `AcceptanceDecisionId`, `GoodsReceiptId`, `GoodsReceiptLineId`,
 *   `InspectionId`, `InspectionLineId`, `PurchaseOrderId`,
 *   `PurchaseOrderRevisionId`, `PurchaseOrderLineId`, `AsnId`, `ApprovalId`,
 *   `ReceiptAcceptanceLifecycleStatus`, `PROCUREMENT_PERMISSIONS`,
 *   `PROCUREMENT_INHERITED_OWNER_DECISIONS` (`./procurementContracts.ts`)
 * - `InspectionPolicyId`, `InspectionPolicyVersionId`,
 *   `AcceptanceEligibilityOutcome` (`./goodsInspectionQualityContracts.ts`)
 * - `GrnExistingBatchScopeRef` (`./goodsReceiptReceivingContracts.ts`)
 * - `SuppliedEvidenceProvenance` (`./supplierIdentityContracts.ts`)
 * - `TenantId`, `ActorId`, `AuthPrincipal`, `PermissionCode`, `TenantContext`
 *   (`./security.ts`)
 * - `WarehouseAccessGrant` (`./securityTenantIsolationContracts.ts`)
 * - `AiAuthorityLevel` (`./constants.ts`)
 *
 * STRICT SCOPE BOUNDARIES (P4.10):
 * - Pure contracts, validators, and immutable posting-intent boundary ONLY.
 * - Eligibility != Approval != Inventory Posting.
 * - Target future execution authority: existing `StockLedgerService.postReceipt`.
 * - Posting is strictly NOT EXECUTABLE in P4.10 (`isExecutable: false`).
 * - ZERO `StockLedgerService` invocation, ZERO ledger adapter, ZERO DB/SQL/API/UI.
 * - ZERO valuation, invoice recognition, AP, or supplier payment effects.
 * - `rolePermissionMatrixVerified` remains `false`.
 * - `OD-01`–`OD-10` remain `UNRESOLVED_OWNER_SIGN_OFF_REQUIRED`.
 */

import type { BatchId } from './batchInventory.ts';
import type { ProductId, SupplierId } from './catalogue.ts';
import type { UnitId } from './catalogueTaxonomy.ts';
import { AiAuthorityLevel } from './constants.ts';
import type { UnresolvedOwnerDecision } from './costingPolicyArchitecture.ts';
import type {
  AcceptanceEligibilityOutcome,
  InspectionPolicyId,
  InspectionPolicyVersionId,
} from './goodsInspectionQualityContracts.ts';
import type { GrnExistingBatchScopeRef } from './goodsReceiptReceivingContracts.ts';
import type {
  INVENTORY_EVENT_TYPES,
  INVENTORY_PERMISSIONS,
  InventoryPostingId,
  InventoryReferenceType,
  InventoryTransactionId,
  InventoryTransactionType,
  StockBucket,
  StockMovementDirection,
  StockMovementId,
  StockMovementType,
} from './inventory.ts';
import {
  PROCUREMENT_INHERITED_OWNER_DECISIONS,
  type AcceptanceDecisionId,
  type ApprovalId,
  type AsnId,
  type GoodsReceiptId,
  type GoodsReceiptLineId,
  type InspectionId,
  type InspectionLineId,
  type PurchaseOrderId,
  type PurchaseOrderLineId,
  type PurchaseOrderRevisionId,
  type ReceiptAcceptanceLifecycleStatus,
} from './procurementContracts.ts';
import type { ScaledQuantity } from './quantity.ts';
import type {
  ActorId,
  AuthPrincipal,
  PermissionCode,
  TenantContext,
  TenantId,
} from './security.ts';
import type { WarehouseAccessGrant } from './securityTenantIsolationContracts.ts';
import type { SuppliedEvidenceProvenance } from './supplierIdentityContracts.ts';
import type { WarehouseAttributionRef, WarehouseId } from './warehouse.ts';

// ---------------------------------------------------------------------------
// Schema Version, Bounds & Explicit Non-Claims
// ---------------------------------------------------------------------------

export const GRN_ACCEPTANCE_CONTRACT_VERSION = 'p4.10.v1' as const;
export const MAX_ACCEPTANCE_COLLECTION_SIZE = 500 as const;

export interface GrnAcceptanceNonClaims {
  readonly isPersisted: false;
  readonly isDatabaseUnique: false;
  readonly isDurableImmutabilityGuaranteed: false;
  readonly isPersistentIdempotencyBacked: false;
  readonly isAtomicAcceptancePostingBacked: false;
  readonly isConcurrencySafe: false;
  readonly isAuthorizationEnforced: false;
  readonly isApprovalExecuted: false;
  readonly isInventoryPosted: false;
  readonly isSellableStockAvailable: false;
  readonly isQuarantineMutationExecuted: false;
  readonly invokesStockLedgerService: false;
  readonly isLedgerAdapterImplemented: false;
  readonly isValuationOrCostingAuthority: false;
  readonly isInvoiceRecognized: false;
  readonly isAccountsPayableEffect: false;
  readonly isSupplierPaymentAuthorized: false;
  readonly isBatchFefoAuthority: false;
  readonly isAuditSinkPersisted: false;
  readonly warehousePostingEnabled: false;
  readonly rolePermissionMatrixVerified: false;
  readonly isProductionReady: false;
  readonly aiAuthorityLevel: AiAuthorityLevel.AdvisoryOnly;
}

export const GRN_ACCEPTANCE_NON_CLAIMS: GrnAcceptanceNonClaims = Object.freeze({
  isPersisted: false,
  isDatabaseUnique: false,
  isDurableImmutabilityGuaranteed: false,
  isPersistentIdempotencyBacked: false,
  isAtomicAcceptancePostingBacked: false,
  isConcurrencySafe: false,
  isAuthorizationEnforced: false,
  isApprovalExecuted: false,
  isInventoryPosted: false,
  isSellableStockAvailable: false,
  isQuarantineMutationExecuted: false,
  invokesStockLedgerService: false,
  isLedgerAdapterImplemented: false,
  isValuationOrCostingAuthority: false,
  isInvoiceRecognized: false,
  isAccountsPayableEffect: false,
  isSupplierPaymentAuthorized: false,
  isBatchFefoAuthority: false,
  isAuditSinkPersisted: false,
  warehousePostingEnabled: false,
  rolePermissionMatrixVerified: false,
  isProductionReady: false,
  aiAuthorityLevel: AiAuthorityLevel.AdvisoryOnly,
});

export const GRN_ACCEPTANCE_INHERITED_OWNER_DECISIONS: readonly UnresolvedOwnerDecision[] =
  PROCUREMENT_INHERITED_OWNER_DECISIONS;

export const GRN_ACCEPTANCE_OPEN_BLOCKERS = Object.freeze([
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
  'NO_ATOMIC_ACCEPTANCE_POSTING_TX',
  'NO_LIVE_GRN_ACCEPTANCE_EXECUTION',
  'NO_STOCK_LEDGER_POSTING_ADAPTER',
  'NO_GRN_INVENTORY_POSTING',
] as const);

// ---------------------------------------------------------------------------
// Branded P4.10 Identifiers (Reuses P4.2 AcceptanceDecisionId / Receipt / Inspection IDs)
// ---------------------------------------------------------------------------

declare const acceptanceLineDecisionIdBrand: unique symbol;
declare const acceptancePolicyRefIdBrand: unique symbol;
declare const postingIntentIdBrand: unique symbol;
declare const postingIntentLineIdBrand: unique symbol;

export type AcceptanceLineDecisionId = string & {
  readonly [acceptanceLineDecisionIdBrand]: true;
};
export type AcceptancePolicyRefId = string & {
  readonly [acceptancePolicyRefIdBrand]: true;
};
export type PostingIntentId = string & { readonly [postingIntentIdBrand]: true };
export type PostingIntentLineId = string & { readonly [postingIntentLineIdBrand]: true };

export const asAcceptanceLineDecisionId = (v: string): AcceptanceLineDecisionId =>
  v as AcceptanceLineDecisionId;
export const asAcceptancePolicyRefId = (v: string): AcceptancePolicyRefId =>
  v as AcceptancePolicyRefId;
export const asPostingIntentId = (v: string): PostingIntentId => v as PostingIntentId;
export const asPostingIntentLineId = (v: string): PostingIntentLineId =>
  v as PostingIntentLineId;

// ---------------------------------------------------------------------------
// Error Codes, Severity & Validation Envelope
// ---------------------------------------------------------------------------

export enum GrnAcceptanceErrorCode {
  MalformedInput = 'GRN_ACC_MALFORMED_INPUT',
  PrototypePollutionKey = 'GRN_ACC_PROTOTYPE_POLLUTION_KEY',
  DisallowedPiiField = 'GRN_ACC_DISALLOWED_PII_FIELD',
  CollectionLimitExceeded = 'GRN_ACC_COLLECTION_LIMIT_EXCEEDED',
  TenantMismatch = 'GRN_ACC_TENANT_MISMATCH',
  TenantContextUnverified = 'GRN_ACC_TENANT_CONTEXT_UNVERIFIED',
  WarehouseMismatch = 'GRN_ACC_WAREHOUSE_MISMATCH',
  WarehouseAccessUnavailable = 'GRN_ACC_WAREHOUSE_ACCESS_UNAVAILABLE',
  WarehouseAccessDenied = 'GRN_ACC_WAREHOUSE_ACCESS_DENIED',
  SupplierMismatch = 'GRN_ACC_SUPPLIER_MISMATCH',
  ReceiptMismatch = 'GRN_ACC_RECEIPT_MISMATCH',
  ReceiptLineMissing = 'GRN_ACC_RECEIPT_LINE_MISSING',
  InspectionMismatch = 'GRN_ACC_INSPECTION_MISMATCH',
  InspectionLineMissing = 'GRN_ACC_INSPECTION_LINE_MISSING',
  InspectionNotTerminalEligible = 'GRN_ACC_INSPECTION_NOT_TERMINAL_ELIGIBLE',
  ProductMismatch = 'GRN_ACC_PRODUCT_MISMATCH',
  UnitMismatch = 'GRN_ACC_UNIT_MISMATCH',
  BatchMismatch = 'GRN_ACC_BATCH_MISMATCH',
  InvalidLifecycleState = 'GRN_ACC_INVALID_LIFECYCLE_STATE',
  IllegalLifecycleTransition = 'GRN_ACC_ILLEGAL_LIFECYCLE_TRANSITION',
  SelfTransitionRejected = 'GRN_ACC_SELF_TRANSITION_REJECTED',
  TerminalStateLocked = 'GRN_ACC_TERMINAL_STATE_LOCKED',
  MissingRequiredEvidence = 'GRN_ACC_MISSING_REQUIRED_EVIDENCE',
  AiMutationForbidden = 'GRN_ACC_AI_MUTATION_FORBIDDEN',
  PermissionDenied = 'GRN_ACC_PERMISSION_DENIED',
  SegregationOfDutiesViolation = 'GRN_ACC_SOD_VIOLATION',
  ActorSpoofingDetected = 'GRN_ACC_ACTOR_SPOOFING_DETECTED',
  DuplicateDecisionId = 'GRN_ACC_DUPLICATE_DECISION_ID',
  DuplicateLineDecisionId = 'GRN_ACC_DUPLICATE_LINE_DECISION_ID',
  DuplicateIdempotencyKey = 'GRN_ACC_DUPLICATE_IDEMPOTENCY_KEY',
  ContradictoryLineDecision = 'GRN_ACC_CONTRADICTORY_LINE_DECISION',
  ReplayDetected = 'GRN_ACC_REPLAY_DETECTED',
  StalePolicyVersion = 'GRN_ACC_STALE_POLICY_VERSION',
  InvalidTimestampOrTimezone = 'GRN_ACC_INVALID_TIMESTAMP_OR_TIMEZONE',
  InvalidQuantity = 'GRN_ACC_INVALID_QUANTITY',
  QuantityOverflow = 'GRN_ACC_QUANTITY_OVERFLOW',
  QuantityConservationFailed = 'GRN_ACC_QUANTITY_CONSERVATION_FAILED',
  OverAcceptanceForbidden = 'GRN_ACC_OVER_ACCEPTANCE_FORBIDDEN',
  UninspectedAcceptanceForbidden = 'GRN_ACC_UNINSPECTED_ACCEPTANCE_FORBIDDEN',
  EvidenceQuantityDrift = 'GRN_ACC_EVIDENCE_QUANTITY_DRIFT',
  MissingAcceptanceHistory = 'GRN_ACC_MISSING_ACCEPTANCE_HISTORY',
  PolicyUnresolved = 'GRN_ACC_POLICY_UNRESOLVED',
  PartialAcceptanceDisallowed = 'GRN_ACC_PARTIAL_ACCEPTANCE_DISALLOWED',
  ConditionalApprovalMissing = 'GRN_ACC_CONDITIONAL_APPROVAL_MISSING',
  ClaimedAuthorityForbidden = 'GRN_ACC_CLAIMED_AUTHORITY_FORBIDDEN',
  PostingNotExecutable = 'GRN_ACC_POSTING_NOT_EXECUTABLE',
  WarehousePostingDisabled = 'GRN_ACC_WAREHOUSE_POSTING_DISABLED',
  UnknownPostingOutcome = 'GRN_ACC_UNKNOWN_POSTING_OUTCOME',
  MissingAuthoritativePostingResult = 'GRN_ACC_MISSING_AUTHORITATIVE_POSTING_RESULT',
}

export enum GrnAcceptanceSeverity {
  Info = 'INFO',
  Warning = 'WARNING',
  Error = 'ERROR',
  Critical = 'CRITICAL',
}

export interface GrnAcceptanceFinding {
  readonly code: GrnAcceptanceErrorCode;
  readonly severity: GrnAcceptanceSeverity;
  readonly field: string;
  readonly message: string;
}

export type GrnAcceptanceValidationStatus =
  | 'VALID'
  | 'INVALID'
  | 'UNAVAILABLE_HISTORY'
  | 'UNRESOLVED_POLICY_REQUIRED'
  | 'BLOCKED';

export interface GrnAcceptanceValidationResult<TValue = true> {
  readonly valid: boolean;
  readonly status: GrnAcceptanceValidationStatus;
  readonly value: TValue | null;
  readonly findings: readonly GrnAcceptanceFinding[];
  readonly contractVersion: typeof GRN_ACCEPTANCE_CONTRACT_VERSION;
  readonly nonClaims: GrnAcceptanceNonClaims;
}

// ---------------------------------------------------------------------------
// 1. Policy, Quantity Reconciliation & Decision Contracts
// ---------------------------------------------------------------------------

export type AcceptanceEligibilityResult =
  | 'ELIGIBLE_FOR_APPROVAL'
  | 'PARTIALLY_ELIGIBLE'
  | 'BLOCKED'
  | 'REJECTED'
  | 'UNRESOLVED_POLICY_REQUIRED';

export interface AcceptancePolicyRef {
  readonly policyRefId: AcceptancePolicyRefId;
  readonly policyVersion: string;
  readonly resolutionState:
    | 'UNRESOLVED_OWNER_SIGN_OFF_REQUIRED'
    | 'EXPLICIT_CALLER_SUPPLIED';
  readonly allowPartialAcceptance: boolean | null;
  readonly allowConditionalAcceptance: boolean | null;
  readonly requireConcessionApprovalForConditional: boolean | null;
  readonly signOffEvidenceRef: string | null;
}

export interface AcceptanceLineQuantityProfile {
  readonly receivedQty: ScaledQuantity;
  readonly inspectedQty: ScaledQuantity;
  readonly passedQty: ScaledQuantity;
  readonly failedQty: ScaledQuantity;
  readonly damagedQty: ScaledQuantity;
  readonly rejectedQty: ScaledQuantity;
  readonly quarantinedQty: ScaledQuantity;
  readonly conditionallyEligibleQty: ScaledQuantity;
  readonly acceptedQty: ScaledQuantity;
  readonly pendingQty: ScaledQuantity;
  /** `null` = authoritative prior acceptance history unavailable (never assumed `0n`). */
  readonly previouslyAcceptedQty: ScaledQuantity | null;
}

export interface GrnAcceptanceLineDecision {
  readonly lineDecisionId: AcceptanceLineDecisionId;
  readonly goodsReceiptLineId: GoodsReceiptLineId;
  readonly inspectionLineId: InspectionLineId;
  readonly purchaseOrderLineId: PurchaseOrderLineId | null;
  readonly productId: ProductId;
  readonly baseUnitId: UnitId;
  readonly batchId: BatchId | null;
  readonly observedBatchRef: string | null;
  readonly quantities: AcceptanceLineQuantityProfile;
  readonly concessionApprovalRef: ApprovalId | null;
  readonly decisionOutcome: 'accept' | 'partially_accept' | 'reject' | 'hold_pending';
  readonly reason: string;
  readonly evidenceRefs: readonly string[];
  readonly lineIdempotencyKey: string;
}

export interface AcceptanceActorContext {
  readonly principal: AuthPrincipal | null | undefined;
  readonly tenantContext: TenantContext | null | undefined;
  readonly warehouseAccessGrant?: WarehouseAccessGrant | null;
  readonly receivedByActorId: ActorId;
  readonly inspectedByActorId: ActorId;
}

export interface GrnAcceptanceDecisionRecord {
  readonly acceptanceDecisionId: AcceptanceDecisionId;
  readonly idempotencyKey: string;
  readonly tenantId: TenantId;
  readonly supplierId: SupplierId;
  readonly warehouseId: WarehouseId;
  readonly goodsReceiptId: GoodsReceiptId;
  readonly inspectionId: InspectionId;
  readonly purchaseOrderId: PurchaseOrderId | null;
  readonly poRevisionId: PurchaseOrderRevisionId | null;
  readonly asnId: AsnId | null;
  readonly status: ReceiptAcceptanceLifecycleStatus;
  readonly policyRef: AcceptancePolicyRef;
  readonly expectedInspectionPolicyId: InspectionPolicyId;
  readonly expectedInspectionPolicyVersionId: InspectionPolicyVersionId;
  readonly inspectionEligibilityOutcome: AcceptanceEligibilityOutcome;
  readonly decidedBy: ActorId;
  readonly decidedAtIso: string;
  readonly decisionTimezone: string;
  readonly approvalEvidenceRef: ApprovalId | null;
  readonly revocationReason: string | null;
  readonly lines: readonly GrnAcceptanceLineDecision[];
  readonly supportingDocRefs: readonly string[];
  readonly provenance: SuppliedEvidenceProvenance;
  readonly actorContext: AcceptanceActorContext;
  readonly isApprovalExecuted: false;
  readonly isInventoryPosted: false;
  readonly isSellableStockAvailable: false;
  readonly invokesStockLedgerService: false;
  readonly isValuationOrCostingAuthority: false;
  readonly isInvoiceRecognized: false;
  readonly isAccountsPayableEffect: false;
}

// ---------------------------------------------------------------------------
// 2. Acceptance Eligibility Summary (Eligibility != Approval != Posting)
// ---------------------------------------------------------------------------

export interface GrnAcceptanceEligibilitySummary {
  readonly acceptanceDecisionId: AcceptanceDecisionId;
  readonly goodsReceiptId: GoodsReceiptId;
  readonly inspectionId: InspectionId;
  readonly policyRefId: AcceptancePolicyRefId;
  readonly policyVersion: string;
  readonly decisionBusinessDate: string;
  readonly eligibilityResult: AcceptanceEligibilityResult;
  readonly totalReceivedQty: ScaledQuantity;
  readonly totalInspectedQty: ScaledQuantity;
  readonly totalPassedQty: ScaledQuantity;
  readonly totalConditionallyEligibleQty: ScaledQuantity;
  readonly totalFailedQty: ScaledQuantity;
  readonly totalDamagedQty: ScaledQuantity;
  readonly totalRejectedQty: ScaledQuantity;
  readonly totalQuarantinedQty: ScaledQuantity;
  readonly totalAcceptedQty: ScaledQuantity;
  readonly totalPendingQty: ScaledQuantity;
  readonly evidenceRefsUsed: readonly string[];
  readonly isApprovalExecuted: false;
  readonly isInventoryPosted: false;
  readonly isSellableStockAvailable: false;
  readonly invokesStockLedgerService: false;
  readonly rolePermissionMatrixVerified: false;
}

// ---------------------------------------------------------------------------
// 3. Inventory Authority Posting-Intent Boundary (NOT Executable in P4.10)
// ---------------------------------------------------------------------------

export type GrnPostingReconciliationStatus =
  | 'NOT_EXECUTABLE'
  | 'POSTING_REQUEST_REJECTED'
  | 'DUPLICATE_REQUEST'
  | 'INCOMPLETE_EVIDENCE'
  | 'MISSING_AUTHORITATIVE_RESULT'
  | 'UNKNOWN_OUTCOME_RECONCILIATION_REQUIRED'
  | 'CONFIRMED_POSTED_EXTERNAL_REF';

export interface ExpectedPostingResultRef {
  readonly transactionId: InventoryTransactionId | null;
  readonly postingId: InventoryPostingId | null;
  readonly movementIds: readonly StockMovementId[];
  readonly idempotencyKey: string;
  readonly outcomeStatus: GrnPostingReconciliationStatus;
}

export interface GrnPostingIntentLine {
  readonly postingIntentLineId: PostingIntentLineId;
  readonly goodsReceiptLineId: GoodsReceiptLineId;
  readonly acceptanceLineDecisionId: AcceptanceLineDecisionId;
  readonly productId: ProductId;
  readonly baseUnitId: UnitId;
  readonly batchId: BatchId | null;
  readonly quantity: ScaledQuantity;
  readonly movementType: StockMovementType.Receipt;
  readonly direction: StockMovementDirection.In;
  readonly targetBucket: StockBucket;
  readonly warehouseAttribution: WarehouseAttributionRef;
}

/**
 * Immutable future posting-intent contract referencing existing P3.3
 * `StockLedgerService.postReceipt`. Strictly non-executable in P4.10.
 */
export interface GrnInventoryPostingIntent {
  readonly postingIntentId: PostingIntentId;
  readonly contractVersion: typeof GRN_ACCEPTANCE_CONTRACT_VERSION;
  readonly targetAuthority: 'StockLedgerService.postReceipt';
  readonly requiredPermission: typeof INVENTORY_PERMISSIONS.WRITE;
  readonly transactionType: InventoryTransactionType.Receipt;
  readonly referenceType: InventoryReferenceType.Grn;
  readonly expectedEventType: typeof INVENTORY_EVENT_TYPES.RECEIPT_POSTED;
  readonly tenantId: TenantId;
  readonly warehouseId: WarehouseId;
  readonly goodsReceiptId: GoodsReceiptId;
  readonly inspectionId: InspectionId;
  readonly acceptanceDecisionId: AcceptanceDecisionId;
  readonly idempotencyKey: string;
  readonly lines: readonly GrnPostingIntentLine[];
  readonly expectedPostingResultRef: ExpectedPostingResultRef;
  readonly executionStatus: 'NOT_EXECUTABLE_IN_P4_10';
  readonly isExecutable: false;
  readonly requiresDurableIdempotency: true;
  readonly requiresAtomicAcceptanceAndPostingTx: true;
  readonly warehousePostingEnabled: false;
  readonly invokesStockLedgerService: false;
}

export interface GrnPostingReconciliationAssessment {
  readonly status: GrnPostingReconciliationStatus;
  readonly requiresManualReconciliation: boolean;
  readonly treatAsSuccess: false;
  readonly treatAsFailure: boolean;
  readonly rationale: string;
}

export interface AcceptanceLifecycleTransitionRuleRef {
  readonly from: ReceiptAcceptanceLifecycleStatus;
  readonly to: ReceiptAcceptanceLifecycleStatus;
  readonly requiredPermission: PermissionCode;
  readonly requiredEvidence: readonly string[];
  readonly requiresSegregationOfDuties: boolean;
  readonly requiresWarehouseScope: boolean;
}

export type AcceptanceBatchScopeLookup = readonly GrnExistingBatchScopeRef[];
