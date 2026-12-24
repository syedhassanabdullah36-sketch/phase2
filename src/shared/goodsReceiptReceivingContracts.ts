/**
 * DISTROVA — P4.8: Pure, Deterministic Goods Receipt & Physical Receiving
 * Evidence Contracts.
 *
 * Schema Version: `p4.8.v1`
 *
 * CANONICAL AUTHORITIES REUSED (ZERO DUPLICATION):
 * - `ProductId`, `SupplierId` (`./catalogue.ts`)
 * - `UnitId`, `UnitDimension`, `ExactRational`, `SerializedRational` (`./catalogueTaxonomy.ts`)
 * - `WarehouseId` (`./warehouse.ts`)
 * - `BatchId` (`./batchInventory.ts`)
 * - `ScaledQuantity` (`./quantity.ts`)
 * - `RoundingMode` (`./money.ts`)
 * - `UnresolvedOwnerDecision` (`./costingPolicyArchitecture.ts`)
 * - `GoodsReceiptId`, `GoodsReceiptLineId`, `PurchaseOrderId`,
 *   `PurchaseOrderRevisionId`, `PurchaseOrderLineId`, `AsnId`, `AsnLineId`,
 *   `ApprovalId`, `PurchaseOrderLifecycleStatus`, `PROCUREMENT_PERMISSIONS`,
 *   `PROCUREMENT_INHERITED_OWNER_DECISIONS` (`./procurementContracts.ts`)
 * - `RevisionSnapshotStatus` (`./purchaseOrderContracts.ts`)
 * - `AsnEvidenceLifecycleStatus`, `ShipmentId` (`./supplierDispatchAsnContracts.ts`)
 * - `SuppliedEvidenceProvenance`, `SupplierProcurementProfileRecord`
 *   (`./supplierIdentityContracts.ts`)
 * - `TenantId`, `ActorId`, `AuthPrincipal`, `PermissionCode`, `TenantContext`
 *   (`./security.ts`)
 * - `WarehouseAccessGrant` (`./securityTenantIsolationContracts.ts`)
 * - `AiAuthorityLevel` (`./constants.ts`)
 *
 * STRICT SCOPE BOUNDARIES (P4.8):
 * - Captures physically received arrival evidence ONLY.
 * - Physical receipt is NOT inspection, quality acceptance, valuation,
 *   invoice recognition, or inventory posting.
 * - ZERO `StockLedgerService` calls, ZERO inventory mutation, ZERO sellable
 *   stock availability claims, ZERO auto-acceptance of excess/damaged/substitutions.
 * - ZERO database, SQL, ORM, migrations, repositories, HTTP APIs, or UI.
 * - `rolePermissionMatrixVerified` remains `false`.
 * - `OD-01`–`OD-10` remain `UNRESOLVED_OWNER_SIGN_OFF_REQUIRED` where relevant.
 */

import type { BatchId } from './batchInventory.ts';
import type { ProductId, SupplierId } from './catalogue.ts';
import type {
  ExactRational,
  SerializedRational,
  UnitDimension,
  UnitId,
} from './catalogueTaxonomy.ts';
import { AiAuthorityLevel } from './constants.ts';
import type { UnresolvedOwnerDecision } from './costingPolicyArchitecture.ts';
import type { RoundingMode } from './money.ts';
import {
  PROCUREMENT_INHERITED_OWNER_DECISIONS,
  PROCUREMENT_PERMISSIONS,
  type ApprovalId,
  type AsnId,
  type AsnLineId,
  type GoodsReceiptId,
  type GoodsReceiptLineId,
  type PurchaseOrderId,
  type PurchaseOrderLifecycleStatus,
  type PurchaseOrderLineId,
  type PurchaseOrderRevisionId,
} from './procurementContracts.ts';
import type { RevisionSnapshotStatus } from './purchaseOrderContracts.ts';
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
  AsnEvidenceLifecycleStatus,
  ShipmentId,
} from './supplierDispatchAsnContracts.ts';
import type {
  SuppliedEvidenceProvenance,
  SupplierProcurementProfileRecord,
} from './supplierIdentityContracts.ts';
import type { WarehouseId } from './warehouse.ts';

// ---------------------------------------------------------------------------
// Schema Version, Bounds & Explicit Non-Claims
// ---------------------------------------------------------------------------

export const GRN_RECEIVING_CONTRACT_VERSION = 'p4.8.v1' as const;
export const MAX_GRN_COLLECTION_SIZE = 500 as const;

export interface GrnReceivingNonClaims {
  readonly isPersisted: false;
  readonly isDatabaseUnique: false;
  readonly isDurableImmutabilityGuaranteed: false;
  readonly isPersistentIdempotencyBacked: false;
  readonly isConcurrencySafe: false;
  readonly isAuthorizationEnforced: false;
  readonly isInspectionCompleted: false;
  readonly isQualityAccepted: false;
  readonly isQualityCertified: false;
  readonly isValuationOrCostingAuthority: false;
  readonly isInvoiceRecognized: false;
  readonly isInventoryPosted: false;
  readonly isSellableStockAvailable: false;
  readonly invokesStockLedgerService: false;
  readonly isBatchFefoAuthority: false;
  readonly isSupplierMasterAuthority: false;
  readonly isAutoAcceptancePermitted: false;
  readonly isAuditSinkPersisted: false;
  readonly warehousePostingEnabled: false;
  readonly rolePermissionMatrixVerified: false;
  readonly isProductionReady: false;
  readonly aiAuthorityLevel: AiAuthorityLevel.AdvisoryOnly;
}

export const GRN_RECEIVING_NON_CLAIMS: GrnReceivingNonClaims = Object.freeze({
  isPersisted: false,
  isDatabaseUnique: false,
  isDurableImmutabilityGuaranteed: false,
  isPersistentIdempotencyBacked: false,
  isConcurrencySafe: false,
  isAuthorizationEnforced: false,
  isInspectionCompleted: false,
  isQualityAccepted: false,
  isQualityCertified: false,
  isValuationOrCostingAuthority: false,
  isInvoiceRecognized: false,
  isInventoryPosted: false,
  isSellableStockAvailable: false,
  invokesStockLedgerService: false,
  isBatchFefoAuthority: false,
  isSupplierMasterAuthority: false,
  isAutoAcceptancePermitted: false,
  isAuditSinkPersisted: false,
  warehousePostingEnabled: false,
  rolePermissionMatrixVerified: false,
  isProductionReady: false,
  aiAuthorityLevel: AiAuthorityLevel.AdvisoryOnly,
});

export const GRN_INHERITED_OWNER_DECISIONS: readonly UnresolvedOwnerDecision[] =
  PROCUREMENT_INHERITED_OWNER_DECISIONS;

export const GRN_OPEN_BLOCKERS = Object.freeze([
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
  'NO_INSPECTION_OR_ACCEPTANCE_EXECUTION',
  'NO_GRN_INVENTORY_POSTING',
] as const);

// ---------------------------------------------------------------------------
// Branded P4.8 Identifiers (Reuses P4.2 GoodsReceiptId / GoodsReceiptLineId)
// ---------------------------------------------------------------------------

declare const receivingSessionIdBrand: unique symbol;
declare const receiptAmendmentIdBrand: unique symbol;
declare const receiptDiscrepancyIdBrand: unique symbol;

export type ReceivingSessionId = string & { readonly [receivingSessionIdBrand]: true };
export type ReceiptAmendmentId = string & { readonly [receiptAmendmentIdBrand]: true };
export type ReceiptDiscrepancyId = string & { readonly [receiptDiscrepancyIdBrand]: true };

export const asReceivingSessionId = (v: string): ReceivingSessionId => v as ReceivingSessionId;
export const asReceiptAmendmentId = (v: string): ReceiptAmendmentId => v as ReceiptAmendmentId;
export const asReceiptDiscrepancyId = (v: string): ReceiptDiscrepancyId =>
  v as ReceiptDiscrepancyId;

// ---------------------------------------------------------------------------
// Error Codes, Severity & Validation Envelope
// ---------------------------------------------------------------------------

export enum GrnReceivingErrorCode {
  MalformedInput = 'GRN_RCV_MALFORMED_INPUT',
  PrototypePollutionKey = 'GRN_RCV_PROTOTYPE_POLLUTION_KEY',
  DisallowedPiiField = 'GRN_RCV_DISALLOWED_PII_FIELD',
  CollectionLimitExceeded = 'GRN_RCV_COLLECTION_LIMIT_EXCEEDED',
  TenantMismatch = 'GRN_RCV_TENANT_MISMATCH',
  TenantContextUnverified = 'GRN_RCV_TENANT_CONTEXT_UNVERIFIED',
  WarehouseMismatch = 'GRN_RCV_WAREHOUSE_MISMATCH',
  WarehouseAccessUnavailable = 'GRN_RCV_WAREHOUSE_ACCESS_UNAVAILABLE',
  WarehouseAccessDenied = 'GRN_RCV_WAREHOUSE_ACCESS_DENIED',
  SupplierMismatch = 'GRN_RCV_SUPPLIER_MISMATCH',
  PoMismatch = 'GRN_RCV_PO_MISMATCH',
  PoRevisionMismatch = 'GRN_RCV_PO_REVISION_MISMATCH',
  PoRevisionSupersededOrCancelled = 'GRN_RCV_PO_REVISION_SUPERSEDED_OR_CANCELLED',
  PoStatusNotReceivable = 'GRN_RCV_PO_STATUS_NOT_RECEIVABLE',
  AsnMismatch = 'GRN_RCV_ASN_MISMATCH',
  AsnCancelledOrInvalid = 'GRN_RCV_ASN_CANCELLED_OR_INVALID',
  LineReferenceMissing = 'GRN_RCV_LINE_REFERENCE_MISSING',
  ProductMismatch = 'GRN_RCV_PRODUCT_MISMATCH',
  UnitMismatch = 'GRN_RCV_UNIT_MISMATCH',
  InvalidLifecycleState = 'GRN_RCV_INVALID_LIFECYCLE_STATE',
  IllegalLifecycleTransition = 'GRN_RCV_ILLEGAL_LIFECYCLE_TRANSITION',
  SelfTransitionRejected = 'GRN_RCV_SELF_TRANSITION_REJECTED',
  TerminalStateLocked = 'GRN_RCV_TERMINAL_STATE_LOCKED',
  MissingRequiredEvidence = 'GRN_RCV_MISSING_REQUIRED_EVIDENCE',
  AiMutationForbidden = 'GRN_RCV_AI_MUTATION_FORBIDDEN',
  PermissionDenied = 'GRN_RCV_PERMISSION_DENIED',
  UnauthorizedAmendment = 'GRN_RCV_UNAUTHORIZED_AMENDMENT',
  DuplicateReceiptId = 'GRN_RCV_DUPLICATE_RECEIPT_ID',
  DuplicateGrnNumber = 'GRN_RCV_DUPLICATE_GRN_NUMBER',
  DuplicateLineId = 'GRN_RCV_DUPLICATE_LINE_ID',
  DuplicateIdempotencyKey = 'GRN_RCV_DUPLICATE_IDEMPOTENCY_KEY',
  ReplayDetected = 'GRN_RCV_REPLAY_DETECTED',
  InvalidTimestampOrTimezone = 'GRN_RCV_INVALID_TIMESTAMP_OR_TIMEZONE',
  InvalidQuantity = 'GRN_RCV_INVALID_QUANTITY',
  QuantityOverflow = 'GRN_RCV_QUANTITY_OVERFLOW',
  QuantityConservationFailed = 'GRN_RCV_QUANTITY_CONSERVATION_FAILED',
  AutoAcceptanceForbidden = 'GRN_RCV_AUTO_ACCEPTANCE_FORBIDDEN',
  OverReceiptRejected = 'GRN_RCV_OVER_RECEIPT_REJECTED',
  UnscheduledReceiptPolicyUnresolved = 'GRN_RCV_UNSCHEDULED_POLICY_UNRESOLVED',
  UnscheduledReceiptRejected = 'GRN_RCV_UNSCHEDULED_RECEIPT_REJECTED',
  OverReceiptPolicyUnresolved = 'GRN_RCV_OVER_RECEIPT_POLICY_UNRESOLVED',
  MissingHistoricalDispatchEvidence = 'GRN_RCV_MISSING_HISTORICAL_DISPATCH_EVIDENCE',
  MissingHistoricalReceiptEvidence = 'GRN_RCV_MISSING_HISTORICAL_RECEIPT_EVIDENCE',
  MissingAuthoritativePostingEvidence = 'GRN_RCV_MISSING_AUTHORITATIVE_POSTING_EVIDENCE',
  UomDimensionMismatch = 'GRN_RCV_UOM_DIMENSION_MISMATCH',
  UomRoundingDrift = 'GRN_RCV_UOM_ROUNDING_DRIFT',
  InvalidRationalFactor = 'GRN_RCV_INVALID_RATIONAL_FACTOR',
  InvalidBatchEvidence = 'GRN_RCV_INVALID_BATCH_EVIDENCE',
  InvalidExpiryOrMfgDate = 'GRN_RCV_INVALID_EXPIRY_OR_MFG_DATE',
  BatchScopeMismatch = 'GRN_RCV_BATCH_SCOPE_MISMATCH',
  MixedBatchPolicyRejected = 'GRN_RCV_MIXED_BATCH_POLICY_REJECTED',
  MixedBatchPolicyUnresolved = 'GRN_RCV_MIXED_BATCH_POLICY_UNRESOLVED',
  ClaimedVerificationForbidden = 'GRN_RCV_CLAIMED_VERIFICATION_FORBIDDEN',
  InvalidDiscrepancyRecord = 'GRN_RCV_INVALID_DISCREPANCY_RECORD',
  UnapprovedSubstitution = 'GRN_RCV_UNAPPROVED_SUBSTITUTION',
}

export enum GrnReceivingSeverity {
  Info = 'INFO',
  Warning = 'WARNING',
  Error = 'ERROR',
  Critical = 'CRITICAL',
}

export interface GrnReceivingFinding {
  readonly code: GrnReceivingErrorCode;
  readonly severity: GrnReceivingSeverity;
  readonly field: string;
  readonly message: string;
}

export interface GrnReceivingValidationResult<TValue = true> {
  readonly valid: boolean;
  readonly status: 'VALID' | 'INVALID' | 'UNAVAILABLE_HISTORY' | 'UNRESOLVED_POLICY_REQUIRED';
  readonly value: TValue | null;
  readonly findings: readonly GrnReceivingFinding[];
  readonly contractVersion: typeof GRN_RECEIVING_CONTRACT_VERSION;
  readonly nonClaims: GrnReceivingNonClaims;
}

// ---------------------------------------------------------------------------
// 1. Physical Receiving Lifecycle (Pure Companion to P4.2 GoodsReceiptLifecycle)
// ---------------------------------------------------------------------------

export enum GrnReceivingLifecycleStatus {
  Draft = 'draft',
  Receiving = 'receiving',
  Received = 'received',
  AwaitingInspection = 'awaiting_inspection',
  Disputed = 'disputed',
  Cancelled = 'cancelled',
}

export const GRN_RECEIVING_TERMINAL_STATES: readonly GrnReceivingLifecycleStatus[] =
  Object.freeze([
    GrnReceivingLifecycleStatus.AwaitingInspection,
    GrnReceivingLifecycleStatus.Cancelled,
  ]);

export interface GrnReceivingTransitionRule {
  readonly from: GrnReceivingLifecycleStatus;
  readonly to: GrnReceivingLifecycleStatus;
  readonly requiredEvidence: readonly string[];
  readonly requiredPermission: PermissionCode;
  readonly requiresWarehouseScope: boolean;
  readonly description: string;
}

export const GRN_RECEIVING_LIFECYCLE_TRANSITIONS: readonly GrnReceivingTransitionRule[] =
  Object.freeze([
    Object.freeze({
      from: GrnReceivingLifecycleStatus.Draft,
      to: GrnReceivingLifecycleStatus.Receiving,
      requiredEvidence: Object.freeze(['receiving_session_ref', 'delivery_document_ref']),
      requiredPermission: PROCUREMENT_PERMISSIONS.GRN_RECEIVE,
      requiresWarehouseScope: true,
      description: 'Open physical receiving session at destination warehouse dock.',
    }),
    Object.freeze({
      from: GrnReceivingLifecycleStatus.Receiving,
      to: GrnReceivingLifecycleStatus.Received,
      requiredEvidence: Object.freeze(['received_lines', 'received_timestamp_tz']),
      requiredPermission: PROCUREMENT_PERMISSIONS.GRN_RECEIVE,
      requiresWarehouseScope: true,
      description: 'Complete physical arrival count (NOT inspection, acceptance, or stock).',
    }),
    Object.freeze({
      from: GrnReceivingLifecycleStatus.Received,
      to: GrnReceivingLifecycleStatus.AwaitingInspection,
      requiredEvidence: Object.freeze(['received_lines', 'quantity_conservation_proof']),
      requiredPermission: PROCUREMENT_PERMISSIONS.GRN_RECEIVE,
      requiresWarehouseScope: true,
      description: 'Hand physically received goods off to inspection queue (terminal in P4.8).',
    }),
    Object.freeze({
      from: GrnReceivingLifecycleStatus.Receiving,
      to: GrnReceivingLifecycleStatus.Disputed,
      requiredEvidence: Object.freeze(['dispute_reason', 'discrepancy_evidence']),
      requiredPermission: PROCUREMENT_PERMISSIONS.GRN_RECEIVE,
      requiresWarehouseScope: true,
      description: 'Flag receiving session as disputed on physical or document mismatch.',
    }),
    Object.freeze({
      from: GrnReceivingLifecycleStatus.Received,
      to: GrnReceivingLifecycleStatus.Disputed,
      requiredEvidence: Object.freeze(['dispute_reason', 'discrepancy_evidence']),
      requiredPermission: PROCUREMENT_PERMISSIONS.GRN_RECEIVE,
      requiresWarehouseScope: true,
      description: 'Flag completed physical receipt as disputed prior to inspection.',
    }),
    Object.freeze({
      from: GrnReceivingLifecycleStatus.Disputed,
      to: GrnReceivingLifecycleStatus.AwaitingInspection,
      requiredEvidence: Object.freeze(['dispute_resolution_ref', 'quantity_conservation_proof']),
      requiredPermission: PROCUREMENT_PERMISSIONS.GRN_RECEIVE,
      requiresWarehouseScope: true,
      description: 'Release disputed physical receipt to inspection queue.',
    }),
    Object.freeze({
      from: GrnReceivingLifecycleStatus.Draft,
      to: GrnReceivingLifecycleStatus.Cancelled,
      requiredEvidence: Object.freeze(['cancellation_reason']),
      requiredPermission: PROCUREMENT_PERMISSIONS.GRN_RECEIVE,
      requiresWarehouseScope: true,
      description: 'Cancel draft physical receipt.',
    }),
    Object.freeze({
      from: GrnReceivingLifecycleStatus.Receiving,
      to: GrnReceivingLifecycleStatus.Cancelled,
      requiredEvidence: Object.freeze(['cancellation_reason']),
      requiredPermission: PROCUREMENT_PERMISSIONS.GRN_RECEIVE,
      requiresWarehouseScope: true,
      description: 'Cancel open receiving session prior to acceptance or posting.',
    }),
    Object.freeze({
      from: GrnReceivingLifecycleStatus.Disputed,
      to: GrnReceivingLifecycleStatus.Cancelled,
      requiredEvidence: Object.freeze(['cancellation_reason', 'dispute_resolution_ref']),
      requiredPermission: PROCUREMENT_PERMISSIONS.GRN_RECEIVE,
      requiresWarehouseScope: true,
      description: 'Cancel refused/disputed receipt prior to inspection.',
    }),
  ]);

// ---------------------------------------------------------------------------
// 2. Source Classification, Batch Capture & Discrepancy Contracts
// ---------------------------------------------------------------------------

export type GrnSourceClassification =
  | 'asn_linked'
  | 'po_direct_no_asn'
  | 'unscheduled_receipt';

/**
 * Explicitly distinguishes supplier-declared vs physically observed batch/lot
 * evidence at receiving time. Never creates a competing batch identity or
 * claims verified/inspected batch records.
 */
export interface GrnBatchCaptureEntry {
  readonly existingCanonicalBatchId: BatchId | null;
  readonly supplierDeclaredBatchRef: string | null;
  readonly physicallyObservedBatchRef: string | null;
  readonly supplierDeclaredMfgDate: string | null;
  readonly physicallyObservedMfgDate: string | null;
  readonly supplierDeclaredExpiryDate: string | null;
  readonly physicallyObservedExpiryDate: string | null;
  readonly supplierDeclaredShelfLifeDays: number | null;
  readonly observedQty: ScaledQuantity;
  readonly isUnidentifiedBatch: boolean;
  readonly isDamagedBatch: boolean;
  readonly isVerifiedBatchRecord: false;
  readonly isBatchFefoAuthority: false;
}

export type GrnDiscrepancyType =
  | 'SHORT_SHIPMENT'
  | 'EXCESS_SHIPMENT'
  | 'DAMAGED_GOODS'
  | 'WRONG_PRODUCT'
  | 'UNAPPROVED_SUBSTITUTION'
  | 'MISSING_BATCH_EXPIRY'
  | 'PACKAGING_MISMATCH'
  | 'QUALITY_TEMPERATURE_CONCERN'
  | 'ASN_PO_DOCUMENT_MISMATCH'
  | 'UNSCHEDULED_DELIVERY';

export type GrnDiscrepancySource =
  | 'physical_receiving'
  | 'document_check'
  | 'asn_comparison'
  | 'po_comparison';

export type GrnDiscrepancyStatus =
  | 'open'
  | 'under_review'
  | 'escalated'
  | 'resolved'
  | 'unresolved';

export interface GrnReceivingDiscrepancyRecord {
  readonly discrepancyId: ReceiptDiscrepancyId;
  readonly goodsReceiptLineId: GoodsReceiptLineId | null;
  readonly source: GrnDiscrepancySource;
  readonly discrepancyType: GrnDiscrepancyType;
  readonly quantity: ScaledQuantity | null;
  readonly notes: string;
  readonly evidenceRefs: readonly string[];
  readonly status: GrnDiscrepancyStatus;
  readonly resolutionRef: string | null;
  readonly decidesQualityAcceptance: false;
  readonly decidesSupplierCredit: false;
}

// ---------------------------------------------------------------------------
// 3. Distinct Quantity Profile, Packaging Trace & GRN Line Contracts
// ---------------------------------------------------------------------------

export interface GrnReceivingLineQuantityProfile {
  readonly poOrderedQty: ScaledQuantity | null;
  readonly poApprovedQty: ScaledQuantity | null;
  readonly asnDeclaredQty: ScaledQuantity | null;
  readonly asnDispatchedQty: ScaledQuantity | null;
  readonly previouslyDispatchedQty: ScaledQuantity | null;
  /** `null` = prior receipt history unavailable (NEVER assume zero). */
  readonly previouslyReceivedQty: ScaledQuantity | null;
  readonly currentReceivedQty: ScaledQuantity;
  readonly cumulativeReceivedQty: ScaledQuantity | null;
  readonly shortQty: ScaledQuantity;
  readonly excessQty: ScaledQuantity;
  readonly damagedQty: ScaledQuantity;
  readonly disputedQty: ScaledQuantity;
  readonly pendingInspectionQty: ScaledQuantity;
  /** MUST remain `0n` in P4.8 (physical receipt is never accepted stock). */
  readonly acceptedQty: ScaledQuantity;
  /** `null` = authoritative P3.3 ledger posting history unavailable. */
  readonly previouslyPostedQty: ScaledQuantity | null;
}

export interface GrnReceivingPackagingTrace {
  readonly enteredUnitId: UnitId;
  readonly enteredDimension: UnitDimension;
  readonly baseUnitId: UnitId;
  readonly baseDimension: UnitDimension;
  readonly enteredQty: ScaledQuantity;
  readonly baseQty: ScaledQuantity;
  readonly factor: ExactRational | SerializedRational;
  readonly exactProductRequired: boolean;
  readonly roundingMode: RoundingMode | null;
}

export interface GrnReceivingLineRecord {
  readonly lineId: GoodsReceiptLineId;
  readonly purchaseOrderLineId: PurchaseOrderLineId | null;
  readonly asnLineId: AsnLineId | null;
  readonly productId: ProductId | null;
  readonly supplierSku: string | null;
  readonly baseUnitId: UnitId;
  readonly isUnidentifiedProduct: boolean;
  readonly isSubstitutionProposed: boolean;
  readonly substitutionApprovalRef: ApprovalId | null;
  readonly quantities: GrnReceivingLineQuantityProfile;
  readonly packagingTrace: GrnReceivingPackagingTrace | null;
  readonly batchEntries: readonly GrnBatchCaptureEntry[];
  readonly discrepancies: readonly GrnReceivingDiscrepancyRecord[];
  readonly supportingDocRefs: readonly string[];
  readonly lineIdempotencyKey: string;
}

// ---------------------------------------------------------------------------
// 4. Explicit Receiving Policy, Amendment & Header Contracts
// ---------------------------------------------------------------------------

export interface GrnReceivingPolicyInput {
  readonly resolutionState:
    | 'UNRESOLVED_OWNER_SIGN_OFF_REQUIRED'
    | 'EXPLICIT_CALLER_SUPPLIED';
  readonly allowUnscheduledReceipt: boolean | null;
  readonly allowOverReceipt: boolean | null;
  readonly maxOverReceiptBaseQty: ScaledQuantity | null;
  readonly allowMixedBatchLines: boolean | null;
  readonly requireBatchAndExpiry: boolean | null;
  readonly signOffEvidenceRef: string | null;
}

export interface GrnReceiptAmendmentRef {
  readonly amendmentId: ReceiptAmendmentId;
  readonly previousGoodsReceiptId: GoodsReceiptId;
  readonly reason: string;
  readonly amendedBy: ActorId;
  readonly amendedAtIso: string;
  readonly approvalRef: ApprovalId | null;
}

export interface GrnReceivingActorContext {
  readonly principal: AuthPrincipal | null | undefined;
  readonly tenantContext: TenantContext | null | undefined;
  readonly warehouseAccessGrant?: WarehouseAccessGrant | null;
}

export interface GoodsReceiptReceivingRecord {
  readonly goodsReceiptId: GoodsReceiptId;
  readonly grnNumber: string;
  readonly receivingSessionId: ReceivingSessionId;
  readonly tenantId: TenantId;
  readonly supplierId: SupplierId;
  readonly warehouseId: WarehouseId;
  readonly receivingDockRef: string;
  readonly sourceClassification: GrnSourceClassification;
  readonly purchaseOrderId: PurchaseOrderId | null;
  readonly poRevisionId: PurchaseOrderRevisionId | null;
  readonly poRevisionNumber: number | null;
  readonly poStatus: PurchaseOrderLifecycleStatus | null;
  readonly poRevisionStatus: RevisionSnapshotStatus | null;
  readonly asnId: AsnId | null;
  readonly shipmentId: ShipmentId | null;
  readonly asnStatus: AsnEvidenceLifecycleStatus | null;
  readonly status: GrnReceivingLifecycleStatus;
  readonly receivedAtIso: string;
  readonly receivedTimezone: string;
  readonly deliveryDocumentRef: string;
  readonly amendmentRef: GrnReceiptAmendmentRef | null;
  readonly cancellationReason: string | null;
  readonly disputeReason: string | null;
  readonly lines: readonly GrnReceivingLineRecord[];
  readonly headerDiscrepancies: readonly GrnReceivingDiscrepancyRecord[];
  readonly receivingPolicy: GrnReceivingPolicyInput;
  readonly supplierProfileRef: SupplierProcurementProfileRecord | null;
  readonly supportingDocRefs: readonly string[];
  readonly provenance: SuppliedEvidenceProvenance;
  readonly actorContext: GrnReceivingActorContext;
  readonly isInspectionCompleted: false;
  readonly isQualityAccepted: false;
  readonly isInventoryPosted: false;
  readonly isSellableStockAvailable: false;
}

export interface GrnExistingBatchScopeRef {
  readonly batchId: BatchId;
  readonly tenantId: TenantId;
  readonly productId: ProductId;
  readonly warehouseId: WarehouseId;
}

export interface GrnReceivingEvaluationSummary {
  readonly goodsReceiptId: GoodsReceiptId;
  readonly sourceClassification: GrnSourceClassification;
  readonly lineCount: number;
  readonly totalCurrentReceivedBaseQty: ScaledQuantity;
  readonly totalPendingInspectionBaseQty: ScaledQuantity;
  readonly totalShortBaseQty: ScaledQuantity;
  readonly totalExcessBaseQty: ScaledQuantity;
  readonly totalDamagedBaseQty: ScaledQuantity;
  readonly totalDisputedBaseQty: ScaledQuantity;
  readonly discrepancyCount: number;
  readonly receivedBusinessDate: string;
  readonly isInspectionCompleted: false;
  readonly isQualityAccepted: false;
  readonly isInventoryPosted: false;
  readonly isSellableStockAvailable: false;
  readonly rolePermissionMatrixVerified: false;
}
