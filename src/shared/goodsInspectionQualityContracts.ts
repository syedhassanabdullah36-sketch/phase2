/**
 * DISTROVA — P4.9: Pure, Deterministic Goods Inspection, Quality Gates &
 * Discrepancy Resolution Evidence Contracts.
 *
 * Schema Version: `p4.9.v1`
 *
 * CANONICAL AUTHORITIES REUSED (ZERO DUPLICATION):
 * - `ProductId`, `SupplierId` (`./catalogue.ts`)
 * - `UnitId` (`./catalogueTaxonomy.ts`)
 * - `WarehouseId` (`./warehouse.ts`)
 * - `BatchId`, `ExpiryBoundaryPolicy` (`./batchInventory.ts`)
 * - `ScaledQuantity` (`./quantity.ts`)
 * - `UnresolvedOwnerDecision` (`./costingPolicyArchitecture.ts`)
 * - `CostEvidenceAvailabilityState` (`./costEvidenceContracts.ts`)
 * - `InspectionId`, `InspectionLineId`, `DiscrepancyId`, `GoodsReceiptId`,
 *   `GoodsReceiptLineId`, `PurchaseOrderId`, `PurchaseOrderRevisionId`,
 *   `PurchaseOrderLineId`, `AsnId`, `AsnLineId`, `ApprovalId`, `CreditNoteId`,
 *   `SupplierReturnId`, `PROCUREMENT_PERMISSIONS`,
 *   `PROCUREMENT_INHERITED_OWNER_DECISIONS` (`./procurementContracts.ts`)
 * - `ReceivingSessionId`, `GrnSourceClassification`,
 *   `GrnExistingBatchScopeRef` (`./goodsReceiptReceivingContracts.ts`)
 * - `SuppliedEvidenceProvenance` (`./supplierIdentityContracts.ts`)
 * - `TenantId`, `ActorId`, `AuthPrincipal`, `PermissionCode`, `TenantContext`
 *   (`./security.ts`)
 * - `WarehouseAccessGrant` (`./securityTenantIsolationContracts.ts`)
 * - `AiAuthorityLevel` (`./constants.ts`)
 *
 * STRICT SCOPE BOUNDARIES (P4.9):
 * - Determines eligibility for acceptance REVIEW ONLY.
 * - NOT final GRN acceptance, NOT inventory posting, NOT quarantine mutation,
 *   NOT valuation/costing, NOT invoice recognition, NOT AP/credit-note execution.
 * - ZERO invented regulatory standards, defect rates, shelf-life thresholds,
 *   or sampling procedures.
 * - ZERO `StockLedgerService` calls, ZERO database, SQL, ORM, APIs, or UI.
 * - `rolePermissionMatrixVerified` remains `false`.
 * - `OD-01`–`OD-10` remain `UNRESOLVED_OWNER_SIGN_OFF_REQUIRED`.
 */

import type { BatchId, ExpiryBoundaryPolicy } from './batchInventory.ts';
import type { ProductId, SupplierId } from './catalogue.ts';
import type { UnitId } from './catalogueTaxonomy.ts';
import { AiAuthorityLevel } from './constants.ts';
import type { CostEvidenceAvailabilityState } from './costEvidenceContracts.ts';
import type { UnresolvedOwnerDecision } from './costingPolicyArchitecture.ts';
import type {
  GrnExistingBatchScopeRef,
  GrnSourceClassification,
  ReceivingSessionId,
} from './goodsReceiptReceivingContracts.ts';
import {
  PROCUREMENT_INHERITED_OWNER_DECISIONS,
  PROCUREMENT_PERMISSIONS,
  type ApprovalId,
  type AsnId,
  type AsnLineId,
  type CreditNoteId,
  type DiscrepancyId,
  type GoodsReceiptId,
  type GoodsReceiptLineId,
  type InspectionId,
  type InspectionLineId,
  type PurchaseOrderId,
  type PurchaseOrderLineId,
  type PurchaseOrderRevisionId,
  type SupplierReturnId,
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
import type { WarehouseId } from './warehouse.ts';

// ---------------------------------------------------------------------------
// Schema Version, Bounds & Explicit Non-Claims
// ---------------------------------------------------------------------------

export const GRN_INSPECTION_CONTRACT_VERSION = 'p4.9.v1' as const;
export const MAX_INSPECTION_COLLECTION_SIZE = 500 as const;

export interface GrnInspectionNonClaims {
  readonly isPersisted: false;
  readonly isDatabaseUnique: false;
  readonly isDurableImmutabilityGuaranteed: false;
  readonly isPersistentIdempotencyBacked: false;
  readonly isConcurrencySafe: false;
  readonly isAuthorizationEnforced: false;
  readonly isFinalGrnAcceptance: false;
  readonly isInventoryPosted: false;
  readonly isSellableStockAvailable: false;
  readonly isQuarantineMutationExecuted: false;
  readonly invokesStockLedgerService: false;
  readonly isValuationOrCostingAuthority: false;
  readonly isInvoiceRecognized: false;
  readonly isAccountsPayableEffect: false;
  readonly isCreditNoteIssued: false;
  readonly isSupplierPaymentAuthorized: false;
  readonly isRegulatoryComplianceCertified: false;
  readonly isBatchFefoAuthority: false;
  readonly isAuditSinkPersisted: false;
  readonly warehousePostingEnabled: false;
  readonly rolePermissionMatrixVerified: false;
  readonly isProductionReady: false;
  readonly aiAuthorityLevel: AiAuthorityLevel.AdvisoryOnly;
}

export const GRN_INSPECTION_NON_CLAIMS: GrnInspectionNonClaims = Object.freeze({
  isPersisted: false,
  isDatabaseUnique: false,
  isDurableImmutabilityGuaranteed: false,
  isPersistentIdempotencyBacked: false,
  isConcurrencySafe: false,
  isAuthorizationEnforced: false,
  isFinalGrnAcceptance: false,
  isInventoryPosted: false,
  isSellableStockAvailable: false,
  isQuarantineMutationExecuted: false,
  invokesStockLedgerService: false,
  isValuationOrCostingAuthority: false,
  isInvoiceRecognized: false,
  isAccountsPayableEffect: false,
  isCreditNoteIssued: false,
  isSupplierPaymentAuthorized: false,
  isRegulatoryComplianceCertified: false,
  isBatchFefoAuthority: false,
  isAuditSinkPersisted: false,
  warehousePostingEnabled: false,
  rolePermissionMatrixVerified: false,
  isProductionReady: false,
  aiAuthorityLevel: AiAuthorityLevel.AdvisoryOnly,
});

export const GRN_INSPECTION_INHERITED_OWNER_DECISIONS: readonly UnresolvedOwnerDecision[] =
  PROCUREMENT_INHERITED_OWNER_DECISIONS;

export const GRN_INSPECTION_OPEN_BLOCKERS = Object.freeze([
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
  'NO_FINAL_GRN_ACCEPTANCE',
  'NO_INSPECTION_EXECUTION',
  'NO_QUARANTINE_LEDGER_MUTATION',
  'NO_GRN_INVENTORY_POSTING',
  'NO_REGULATORY_QUALITY_STANDARDS_CONFIGURED',
] as const);

// ---------------------------------------------------------------------------
// Branded P4.9 Identifiers (Reuses P4.2 InspectionId / InspectionLineId / DiscrepancyId)
// ---------------------------------------------------------------------------

declare const inspectionSessionIdBrand: unique symbol;
declare const inspectionPolicyIdBrand: unique symbol;
declare const inspectionPolicyVersionIdBrand: unique symbol;
declare const inspectionCriterionIdBrand: unique symbol;
declare const inspectionRevisionIdBrand: unique symbol;
declare const claimEvidenceRefIdBrand: unique symbol;
declare const discrepancyResolutionIdBrand: unique symbol;

export type InspectionSessionId = string & { readonly [inspectionSessionIdBrand]: true };
export type InspectionPolicyId = string & { readonly [inspectionPolicyIdBrand]: true };
export type InspectionPolicyVersionId = string & { readonly [inspectionPolicyVersionIdBrand]: true };
export type InspectionCriterionId = string & { readonly [inspectionCriterionIdBrand]: true };
export type InspectionRevisionId = string & { readonly [inspectionRevisionIdBrand]: true };
export type ClaimEvidenceRefId = string & { readonly [claimEvidenceRefIdBrand]: true };
export type DiscrepancyResolutionId = string & { readonly [discrepancyResolutionIdBrand]: true };

export const asInspectionSessionId = (v: string): InspectionSessionId => v as InspectionSessionId;
export const asInspectionPolicyId = (v: string): InspectionPolicyId => v as InspectionPolicyId;
export const asInspectionPolicyVersionId = (v: string): InspectionPolicyVersionId =>
  v as InspectionPolicyVersionId;
export const asInspectionCriterionId = (v: string): InspectionCriterionId =>
  v as InspectionCriterionId;
export const asInspectionRevisionId = (v: string): InspectionRevisionId =>
  v as InspectionRevisionId;
export const asClaimEvidenceRefId = (v: string): ClaimEvidenceRefId => v as ClaimEvidenceRefId;
export const asDiscrepancyResolutionId = (v: string): DiscrepancyResolutionId =>
  v as DiscrepancyResolutionId;
/** Convenience constructor returning P4.2's canonical `InspectionLineId` brand. */
export const asCanonicalInspectionLineId = (v: string): InspectionLineId => v as InspectionLineId;

// ---------------------------------------------------------------------------
// Error Codes, Severity & Validation Envelope
// ---------------------------------------------------------------------------

export enum GrnInspectionErrorCode {
  MalformedInput = 'GRN_INSP_MALFORMED_INPUT',
  PrototypePollutionKey = 'GRN_INSP_PROTOTYPE_POLLUTION_KEY',
  DisallowedPiiField = 'GRN_INSP_DISALLOWED_PII_FIELD',
  CollectionLimitExceeded = 'GRN_INSP_COLLECTION_LIMIT_EXCEEDED',
  TenantMismatch = 'GRN_INSP_TENANT_MISMATCH',
  TenantContextUnverified = 'GRN_INSP_TENANT_CONTEXT_UNVERIFIED',
  WarehouseMismatch = 'GRN_INSP_WAREHOUSE_MISMATCH',
  WarehouseAccessUnavailable = 'GRN_INSP_WAREHOUSE_ACCESS_UNAVAILABLE',
  WarehouseAccessDenied = 'GRN_INSP_WAREHOUSE_ACCESS_DENIED',
  ReceiptMismatch = 'GRN_INSP_RECEIPT_MISMATCH',
  ReceiptStatusNotInspectable = 'GRN_INSP_RECEIPT_STATUS_NOT_INSPECTABLE',
  ReceiptLineMissing = 'GRN_INSP_RECEIPT_LINE_MISSING',
  ProductMismatch = 'GRN_INSP_PRODUCT_MISMATCH',
  SupplierMismatch = 'GRN_INSP_SUPPLIER_MISMATCH',
  UnitMismatch = 'GRN_INSP_UNIT_MISMATCH',
  BatchScopeMismatch = 'GRN_INSP_BATCH_SCOPE_MISMATCH',
  InvalidBatchEvidence = 'GRN_INSP_INVALID_BATCH_EVIDENCE',
  InvalidExpiryOrMfgDate = 'GRN_INSP_INVALID_EXPIRY_OR_MFG_DATE',
  ExpiredBatchDetected = 'GRN_INSP_EXPIRED_BATCH_DETECTED',
  ShelfLifeBelowPolicyMinimum = 'GRN_INSP_SHELF_LIFE_BELOW_POLICY_MINIMUM',
  ShelfLifePolicyUnresolved = 'GRN_INSP_SHELF_LIFE_POLICY_UNRESOLVED',
  InvalidLifecycleState = 'GRN_INSP_INVALID_LIFECYCLE_STATE',
  IllegalLifecycleTransition = 'GRN_INSP_ILLEGAL_LIFECYCLE_TRANSITION',
  SelfTransitionRejected = 'GRN_INSP_SELF_TRANSITION_REJECTED',
  TerminalStateLocked = 'GRN_INSP_TERMINAL_STATE_LOCKED',
  MissingRequiredEvidence = 'GRN_INSP_MISSING_REQUIRED_EVIDENCE',
  AiMutationForbidden = 'GRN_INSP_AI_MUTATION_FORBIDDEN',
  PermissionDenied = 'GRN_INSP_PERMISSION_DENIED',
  SegregationOfDutiesViolation = 'GRN_INSP_SOD_VIOLATION',
  ActorSpoofingDetected = 'GRN_INSP_ACTOR_SPOOFING_DETECTED',
  UnauthorizedRevision = 'GRN_INSP_UNAUTHORIZED_REVISION',
  DuplicateInspectionId = 'GRN_INSP_DUPLICATE_INSPECTION_ID',
  DuplicateLineId = 'GRN_INSP_DUPLICATE_LINE_ID',
  DuplicateCriterionEvidence = 'GRN_INSP_DUPLICATE_CRITERION_EVIDENCE',
  DuplicateIdempotencyKey = 'GRN_INSP_DUPLICATE_IDEMPOTENCY_KEY',
  ReplayDetected = 'GRN_INSP_REPLAY_DETECTED',
  InvalidTimestampOrTimezone = 'GRN_INSP_INVALID_TIMESTAMP_OR_TIMEZONE',
  InvalidQuantity = 'GRN_INSP_INVALID_QUANTITY',
  QuantityOverflow = 'GRN_INSP_QUANTITY_OVERFLOW',
  QuantityConservationFailed = 'GRN_INSP_QUANTITY_CONSERVATION_FAILED',
  ReceiptQuantityDrift = 'GRN_INSP_RECEIPT_QUANTITY_DRIFT',
  SegregatedQtyPromotedToPass = 'GRN_INSP_SEGREGATED_QTY_PROMOTED_TO_PASS',
  MissingAcceptanceHistory = 'GRN_INSP_MISSING_ACCEPTANCE_HISTORY',
  PolicyUnresolved = 'GRN_INSP_POLICY_UNRESOLVED',
  MissingMandatoryCriterion = 'GRN_INSP_MISSING_MANDATORY_CRITERION',
  ContradictoryCriteriaOutcome = 'GRN_INSP_CONTRADICTORY_CRITERIA_OUTCOME',
  SupplierDeclarationMisrepresented = 'GRN_INSP_SUPPLIER_DECL_MISREPRESENTED',
  ClaimedAuthorityForbidden = 'GRN_INSP_CLAIMED_AUTHORITY_FORBIDDEN',
  InvalidDiscrepancyRecord = 'GRN_INSP_INVALID_DISCREPANCY_RECORD',
  InvalidClaimEvidenceRecord = 'GRN_INSP_INVALID_CLAIM_EVIDENCE_RECORD',
  QualityGateFailed = 'GRN_INSP_QUALITY_GATE_FAILED',
  QualityGateConditional = 'GRN_INSP_QUALITY_GATE_CONDITIONAL',
}

export enum GrnInspectionSeverity {
  Info = 'INFO',
  Warning = 'WARNING',
  Error = 'ERROR',
  Critical = 'CRITICAL',
}

export interface GrnInspectionFinding {
  readonly code: GrnInspectionErrorCode;
  readonly severity: GrnInspectionSeverity;
  readonly field: string;
  readonly message: string;
}

export type GrnInspectionValidationStatus =
  | 'VALID'
  | 'INVALID'
  | 'UNAVAILABLE_HISTORY'
  | 'UNRESOLVED_POLICY_REQUIRED'
  | 'INSUFFICIENT_EVIDENCE';

export interface GrnInspectionValidationResult<TValue = true> {
  readonly valid: boolean;
  readonly status: GrnInspectionValidationStatus;
  readonly value: TValue | null;
  readonly findings: readonly GrnInspectionFinding[];
  readonly contractVersion: typeof GRN_INSPECTION_CONTRACT_VERSION;
  readonly nonClaims: GrnInspectionNonClaims;
}

// ---------------------------------------------------------------------------
// 1. Goods Inspection Lifecycle (Companion to P4.2 InspectionLifecycleStatus)
// ---------------------------------------------------------------------------

export enum GoodsInspectionLifecycleStatus {
  Pending = 'pending',
  InProgress = 'in_progress',
  Passed = 'passed',
  Failed = 'failed',
  ConditionallyPassed = 'conditionally_passed',
  Disputed = 'disputed',
  Cancelled = 'cancelled',
}

export const GRN_INSPECTION_TERMINAL_STATES: readonly GoodsInspectionLifecycleStatus[] =
  Object.freeze([
    GoodsInspectionLifecycleStatus.Passed,
    GoodsInspectionLifecycleStatus.Failed,
    GoodsInspectionLifecycleStatus.ConditionallyPassed,
    GoodsInspectionLifecycleStatus.Cancelled,
  ]);

export interface GrnInspectionTransitionRule {
  readonly from: GoodsInspectionLifecycleStatus;
  readonly to: GoodsInspectionLifecycleStatus;
  readonly requiredEvidence: readonly string[];
  readonly requiredPermission: PermissionCode;
  readonly requiresSegregationOfDuties: boolean;
  readonly requiresWarehouseScope: boolean;
  readonly description: string;
}

export const GRN_INSPECTION_LIFECYCLE_TRANSITIONS: readonly GrnInspectionTransitionRule[] =
  Object.freeze([
    Object.freeze({
      from: GoodsInspectionLifecycleStatus.Pending,
      to: GoodsInspectionLifecycleStatus.InProgress,
      requiredEvidence: Object.freeze(['goods_receipt_ref', 'inspection_session_ref']),
      requiredPermission: PROCUREMENT_PERMISSIONS.GRN_INSPECT,
      requiresSegregationOfDuties: false,
      requiresWarehouseScope: true,
      description: 'Open inspection session against physically received GRN.',
    }),
    Object.freeze({
      from: GoodsInspectionLifecycleStatus.InProgress,
      to: GoodsInspectionLifecycleStatus.Passed,
      requiredEvidence: Object.freeze(['criteria_evaluations', 'quantity_conservation_proof']),
      requiredPermission: PROCUREMENT_PERMISSIONS.GRN_INSPECT,
      requiresSegregationOfDuties: false,
      requiresWarehouseScope: true,
      description: 'Complete inspection with policy-backed pass eligibility.',
    }),
    Object.freeze({
      from: GoodsInspectionLifecycleStatus.InProgress,
      to: GoodsInspectionLifecycleStatus.Failed,
      requiredEvidence: Object.freeze(['criteria_evaluations', 'discrepancy_evidence']),
      requiredPermission: PROCUREMENT_PERMISSIONS.GRN_INSPECT,
      requiresSegregationOfDuties: false,
      requiresWarehouseScope: true,
      description: 'Fail inspection under explicit supplied policy.',
    }),
    Object.freeze({
      from: GoodsInspectionLifecycleStatus.InProgress,
      to: GoodsInspectionLifecycleStatus.ConditionallyPassed,
      requiredEvidence: Object.freeze(['criteria_evaluations', 'concession_approval_ref', 'concession_reason']),
      requiredPermission: PROCUREMENT_PERMISSIONS.GRN_OVERRIDE,
      requiresSegregationOfDuties: true,
      requiresWarehouseScope: true,
      description: 'Conditionally pass inspection with segregated concession approval.',
    }),
    Object.freeze({
      from: GoodsInspectionLifecycleStatus.InProgress,
      to: GoodsInspectionLifecycleStatus.Disputed,
      requiredEvidence: Object.freeze(['dispute_reason', 'discrepancy_evidence']),
      requiredPermission: PROCUREMENT_PERMISSIONS.GRN_INSPECT,
      requiresSegregationOfDuties: false,
      requiresWarehouseScope: true,
      description: 'Place inspection in disputed hold pending resolution or reinspection.',
    }),
    Object.freeze({
      from: GoodsInspectionLifecycleStatus.Disputed,
      to: GoodsInspectionLifecycleStatus.Passed,
      requiredEvidence: Object.freeze(['dispute_resolution_ref', 'criteria_evaluations', 'quantity_conservation_proof']),
      requiredPermission: PROCUREMENT_PERMISSIONS.GRN_INSPECT,
      requiresSegregationOfDuties: false,
      requiresWarehouseScope: true,
      description: 'Resolve dispute with documented full pass under supplied policy.',
    }),
    Object.freeze({
      from: GoodsInspectionLifecycleStatus.Disputed,
      to: GoodsInspectionLifecycleStatus.ConditionallyPassed,
      requiredEvidence: Object.freeze(['dispute_resolution_ref', 'concession_approval_ref', 'concession_reason']),
      requiredPermission: PROCUREMENT_PERMISSIONS.GRN_OVERRIDE,
      requiresSegregationOfDuties: true,
      requiresWarehouseScope: true,
      description: 'Resolve dispute with segregated conditional concession.',
    }),
    Object.freeze({
      from: GoodsInspectionLifecycleStatus.Disputed,
      to: GoodsInspectionLifecycleStatus.Failed,
      requiredEvidence: Object.freeze(['dispute_resolution_ref', 'rejection_reason']),
      requiredPermission: PROCUREMENT_PERMISSIONS.GRN_INSPECT,
      requiresSegregationOfDuties: false,
      requiresWarehouseScope: true,
      description: 'Resolve disputed inspection as policy-backed failure.',
    }),
    Object.freeze({
      from: GoodsInspectionLifecycleStatus.Pending,
      to: GoodsInspectionLifecycleStatus.Cancelled,
      requiredEvidence: Object.freeze(['cancellation_reason']),
      requiredPermission: PROCUREMENT_PERMISSIONS.GRN_INSPECT,
      requiresSegregationOfDuties: false,
      requiresWarehouseScope: true,
      description: 'Cancel pending inspection record.',
    }),
    Object.freeze({
      from: GoodsInspectionLifecycleStatus.InProgress,
      to: GoodsInspectionLifecycleStatus.Cancelled,
      requiredEvidence: Object.freeze(['cancellation_reason']),
      requiredPermission: PROCUREMENT_PERMISSIONS.GRN_INSPECT,
      requiresSegregationOfDuties: false,
      requiresWarehouseScope: true,
      description: 'Cancel in-progress inspection before terminal outcome.',
    }),
    Object.freeze({
      from: GoodsInspectionLifecycleStatus.Disputed,
      to: GoodsInspectionLifecycleStatus.Cancelled,
      requiredEvidence: Object.freeze(['cancellation_reason', 'dispute_resolution_ref']),
      requiredPermission: PROCUREMENT_PERMISSIONS.GRN_INSPECT,
      requiresSegregationOfDuties: false,
      requiresWarehouseScope: true,
      description: 'Cancel disputed inspection with documented resolution reference.',
    }),
  ]);

// ---------------------------------------------------------------------------
// 2. Policy Version, Criteria & Evidence Origin Contracts (No Invented Defaults)
// ---------------------------------------------------------------------------

export type InspectionEvidenceOrigin =
  | 'observed_fact'
  | 'supplier_declaration'
  | 'external_document'
  | 'policy_derived';

export type InspectionCriterionCategory =
  | 'packaging_and_seal'
  | 'physical_damage'
  | 'contamination'
  | 'product_identity_spec'
  | 'batch_lot_consistency'
  | 'manufacturing_expiry'
  | 'remaining_shelf_life'
  | 'temperature_handling'
  | 'sampling_coverage'
  | 'documentation_evidence';

export type InspectionCriterionOutcome =
  | 'pass'
  | 'fail'
  | 'conditional'
  | 'unavailable';

export interface InspectionCriterionDefinition {
  readonly criterionId: InspectionCriterionId;
  readonly category: InspectionCriterionCategory;
  readonly label: string;
  readonly mandatory: boolean;
  readonly allowsConditionalPass: boolean;
  readonly requiresObservedFact: boolean;
  readonly policyThresholdNote: string | null;
}

export interface InspectionPolicyRef {
  readonly policyId: InspectionPolicyId;
  readonly policyVersionId: InspectionPolicyVersionId;
  readonly resolutionState:
    | 'UNRESOLVED_OWNER_SIGN_OFF_REQUIRED'
    | 'EXPLICIT_CALLER_SUPPLIED';
  readonly batchTrackingRequired: boolean | null;
  readonly expiryTrackingRequired: boolean | null;
  readonly minRemainingShelfLifeDays: number | null;
  readonly expiryBoundaryPolicy: ExpiryBoundaryPolicy | null;
  readonly allowConditionalPass: boolean | null;
  readonly allowExpiredConcession: false;
  readonly samplingProcedureRef: string | null;
  readonly acceptableDefectNote: string | null;
  readonly criteria: readonly InspectionCriterionDefinition[];
  readonly signOffEvidenceRef: string | null;
  readonly isRegulatoryStandardCertified: false;
}

export interface QualityObservationRecord {
  readonly observationId: string;
  readonly criterionId: InspectionCriterionId;
  readonly category: InspectionCriterionCategory;
  readonly origin: InspectionEvidenceOrigin;
  /** True when the underlying source came from the supplier (prevents spoofing as observed_fact). */
  readonly derivedFromSupplierSubmission: boolean;
  readonly outcome: InspectionCriterionOutcome;
  readonly observedValue: string | null;
  readonly evidenceRefs: readonly string[];
  readonly notes: string | null;
  readonly completenessState: CostEvidenceAvailabilityState;
  readonly isRegulatoryStandardCertified: false;
}

// ---------------------------------------------------------------------------
// 3. Batch/Expiry Observation & Quantity Disposition Contracts
// ---------------------------------------------------------------------------

export interface InspectionBatchExpiryEvidence {
  readonly existingCanonicalBatchId: BatchId | null;
  readonly supplierDeclaredBatchRef: string | null;
  readonly observedBatchRef: string | null;
  readonly supplierDeclaredMfgDate: string | null;
  readonly observedMfgDate: string | null;
  readonly supplierDeclaredExpiryDate: string | null;
  readonly observedExpiryDate: string | null;
  readonly derivedRemainingShelfLifeDays: number | null;
  readonly isUnidentifiedBatch: boolean;
  readonly isBatchFefoAuthority: false;
  readonly isVerifiedInventoryBatch: false;
}

export interface InspectionLineQuantityDisposition {
  readonly physicallyReceivedQty: ScaledQuantity;
  readonly inspectedQty: ScaledQuantity;
  readonly passedQty: ScaledQuantity;
  readonly failedQty: ScaledQuantity;
  readonly conditionallyPassedQty: ScaledQuantity;
  readonly damagedQty: ScaledQuantity;
  readonly rejectedQty: ScaledQuantity;
  readonly quarantinedQty: ScaledQuantity;
  readonly pendingInspectionQty: ScaledQuantity;
  /** `null` = authoritative prior acceptance history unavailable (never assume `0n`). */
  readonly previouslyAcceptedQty: ScaledQuantity | null;
}

// ---------------------------------------------------------------------------
// 4. Discrepancy, Resolution & Separated Commercial Claim Evidence
// ---------------------------------------------------------------------------

export type InspectionDiscrepancyType =
  | 'DAMAGE'
  | 'SHORT_RECEIPT'
  | 'EXCESS_RECEIPT'
  | 'WRONG_PRODUCT_OR_SPEC'
  | 'BATCH_EXPIRY_MISMATCH'
  | 'PACKAGING_MISMATCH'
  | 'TEMPERATURE_HANDLING_VIOLATION'
  | 'CONTAMINATION_OR_QUALITY_FAILURE'
  | 'MISSING_DOCUMENTS'
  | 'SUPPLIER_DISPUTE';

export type InspectionPhysicalDispositionAction =
  | 'none'
  | 'hold_pending_evidence'
  | 'quarantine_hold'
  | 'concession_review'
  | 'reject';

export type InspectionDiscrepancyStatus =
  | 'open'
  | 'under_review'
  | 'escalated'
  | 'resolved'
  | 'unresolved';

export interface DiscrepancyResolutionRecord {
  readonly resolutionId: DiscrepancyResolutionId;
  readonly resolutionSummary: string;
  readonly correctiveEvidenceRefs: readonly string[];
  readonly resolvedBy: ActorId;
  readonly resolvedAtIso: string;
  readonly approvalRef: ApprovalId | null;
}

export interface CommercialClaimEvidenceRef {
  readonly claimEvidenceId: ClaimEvidenceRefId;
  readonly supplierReturnRef: SupplierReturnId | null;
  readonly creditNoteRef: CreditNoteId | null;
  readonly claimStatus: 'draft_evidence_only' | 'submitted_external' | 'disputed' | 'unresolved';
  readonly evidenceRefs: readonly string[];
  readonly decidesCreditNote: false;
  readonly decidesSupplierPayment: false;
  readonly isAccountsPayableEffect: false;
}

export interface InspectionDiscrepancyRecord {
  readonly discrepancyId: DiscrepancyId;
  readonly inspectionLineId: InspectionLineId | null;
  readonly discrepancyType: InspectionDiscrepancyType;
  readonly quantity: ScaledQuantity | null;
  readonly physicalDisposition: InspectionPhysicalDispositionAction;
  readonly status: InspectionDiscrepancyStatus;
  readonly notes: string;
  readonly evidenceRefs: readonly string[];
  readonly resolution: DiscrepancyResolutionRecord | null;
  readonly commercialClaimRef: CommercialClaimEvidenceRef | null;
  readonly decidesFinalGrnAcceptance: false;
  readonly decidesCreditNote: false;
  readonly decidesSupplierPayment: false;
}

// ---------------------------------------------------------------------------
// 5. Reinspection / Correction, Line, Header & Evaluation Summary Contracts
// ---------------------------------------------------------------------------

export interface InspectionRevisionRef {
  readonly revisionId: InspectionRevisionId;
  readonly kind: 'reinspection' | 'correction';
  readonly previousInspectionId: InspectionId;
  readonly reason: string;
  readonly revisedBy: ActorId;
  readonly revisedAtIso: string;
  readonly approvalRef: ApprovalId | null;
}

export interface InspectionActorContext {
  readonly principal: AuthPrincipal | null | undefined;
  readonly tenantContext: TenantContext | null | undefined;
  readonly warehouseAccessGrant?: WarehouseAccessGrant | null;
  /** Optional receipt creator/receiver actor for SoD checks on concession approvals. */
  readonly receivedByActorId: ActorId | null;
}

export interface GoodsInspectionLineRecord {
  readonly inspectionLineId: InspectionLineId;
  readonly goodsReceiptLineId: GoodsReceiptLineId;
  readonly purchaseOrderLineId: PurchaseOrderLineId | null;
  readonly asnLineId: AsnLineId | null;
  readonly productId: ProductId;
  readonly baseUnitId: UnitId;
  readonly sampleSizeQty: ScaledQuantity | null;
  readonly samplingCoverageNote: string | null;
  readonly quantities: InspectionLineQuantityDisposition;
  readonly batchExpiry: InspectionBatchExpiryEvidence;
  readonly observations: readonly QualityObservationRecord[];
  readonly discrepancies: readonly InspectionDiscrepancyRecord[];
  readonly concessionApprovalRef: ApprovalId | null;
  readonly evidenceRefs: readonly string[];
  readonly lineIdempotencyKey: string;
}

export interface GoodsInspectionRecord {
  readonly inspectionId: InspectionId;
  readonly inspectionSessionId: InspectionSessionId;
  readonly tenantId: TenantId;
  readonly supplierId: SupplierId;
  readonly warehouseId: WarehouseId;
  readonly goodsReceiptId: GoodsReceiptId;
  readonly receivingSessionId: ReceivingSessionId;
  readonly sourceClassification: GrnSourceClassification;
  readonly purchaseOrderId: PurchaseOrderId | null;
  readonly poRevisionId: PurchaseOrderRevisionId | null;
  readonly asnId: AsnId | null;
  readonly status: GoodsInspectionLifecycleStatus;
  readonly inspectedBy: ActorId;
  readonly inspectedAtIso: string;
  readonly inspectionTimezone: string;
  readonly policy: InspectionPolicyRef;
  readonly revisionRef: InspectionRevisionRef | null;
  readonly cancellationReason: string | null;
  readonly disputeReason: string | null;
  readonly lines: readonly GoodsInspectionLineRecord[];
  readonly headerDiscrepancies: readonly InspectionDiscrepancyRecord[];
  readonly supportingDocRefs: readonly string[];
  readonly provenance: SuppliedEvidenceProvenance;
  readonly actorContext: InspectionActorContext;
  readonly isFinalGrnAcceptance: false;
  readonly isInventoryPosted: false;
  readonly isSellableStockAvailable: false;
  readonly isQuarantineMutationExecuted: false;
  readonly isValuationOrCostingAuthority: false;
  readonly isInvoiceRecognized: false;
  readonly isAccountsPayableEffect: false;
}

export type AcceptanceEligibilityOutcome =
  | 'ELIGIBLE_FOR_ACCEPTANCE_REVIEW'
  | 'PARTIALLY_ELIGIBLE'
  | 'BLOCKED_PENDING_EVIDENCE'
  | 'REJECTED_UNDER_SUPPLIED_POLICY'
  | 'UNRESOLVED_POLICY_REQUIRED';

export interface InspectionLineEligibilityResult {
  readonly inspectionLineId: InspectionLineId;
  readonly goodsReceiptLineId: GoodsReceiptLineId;
  readonly outcome: AcceptanceEligibilityOutcome;
  readonly derivedRemainingShelfLifeDays: number | null;
  readonly passedQty: ScaledQuantity;
  readonly conditionallyPassedQty: ScaledQuantity;
  readonly failedQty: ScaledQuantity;
  readonly quarantinedQty: ScaledQuantity;
  readonly pendingInspectionQty: ScaledQuantity;
  readonly missingCriterionIds: readonly InspectionCriterionId[];
  readonly evidenceRefsUsed: readonly string[];
}

export interface InspectionQualityGateSummary {
  readonly inspectionId: InspectionId;
  readonly goodsReceiptId: GoodsReceiptId;
  readonly policyId: InspectionPolicyId;
  readonly policyVersionId: InspectionPolicyVersionId;
  readonly inspectedBusinessDate: string;
  readonly eligibilityOutcome: AcceptanceEligibilityOutcome;
  readonly lineResults: readonly InspectionLineEligibilityResult[];
  readonly totalPhysicallyReceivedQty: ScaledQuantity;
  readonly totalInspectedQty: ScaledQuantity;
  readonly totalPassedQty: ScaledQuantity;
  readonly totalConditionallyPassedQty: ScaledQuantity;
  readonly totalFailedQty: ScaledQuantity;
  readonly totalDamagedQty: ScaledQuantity;
  readonly totalRejectedQty: ScaledQuantity;
  readonly totalQuarantinedQty: ScaledQuantity;
  readonly totalPendingInspectionQty: ScaledQuantity;
  readonly discrepancyCount: number;
  readonly evidenceRefsUsed: readonly string[];
  readonly isFinalGrnAcceptance: false;
  readonly isInventoryPosted: false;
  readonly isSellableStockAvailable: false;
  readonly isValuationOrCostingAuthority: false;
  readonly isInvoiceRecognized: false;
  readonly isAccountsPayableEffect: false;
  readonly rolePermissionMatrixVerified: false;
}

export type InspectionBatchScopeLookup = readonly GrnExistingBatchScopeRef[];
