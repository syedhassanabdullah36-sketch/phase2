/**
 * DISTROVA — P4.7: Pure, Deterministic Supplier Dispatch Advice (ASN),
 * Shipment Evidence & Delivery Commitment Contracts.
 *
 * Schema Version: `p4.7.v1`
 *
 * CANONICAL AUTHORITIES REUSED (ZERO DUPLICATION):
 * - `SupplierId`, `ProductId` (`./catalogue.ts`)
 * - `UnitId`, `UnitDimension`, `ExactRational`, `SerializedRational` (`./catalogueTaxonomy.ts`)
 * - `WarehouseId` (`./warehouse.ts`)
 * - `BatchId` (`./batchInventory.ts`)
 * - `ScaledQuantity` (`./quantity.ts`)
 * - `RoundingMode` (`./money.ts`)
 * - `CostEvidenceAvailabilityState` (`./costEvidenceContracts.ts`)
 * - `UnresolvedOwnerDecision` (`./costingPolicyArchitecture.ts`)
 * - `AsnId`, `AsnLineId`, `PurchaseOrderId`, `PurchaseOrderRevisionId`,
 *   `PurchaseOrderLineId`, `ApprovalId`, `PurchaseOrderLifecycleStatus`,
 *   `PROCUREMENT_INHERITED_OWNER_DECISIONS`, `PROCUREMENT_PERMISSIONS`,
 *   `type UnresolvedPolicyInput` (`./procurementContracts.ts`)
 * - `EffectiveDateWindow`, `SuppliedEvidenceProvenance`,
 *   `SupplierProcurementProfileRecord`, `DISALLOWED_SUPPLIER_PII_FIELDS`
 *   (`./supplierIdentityContracts.ts`)
 * - `RevisionSnapshotStatus`, `PurchaseOrderDeliveryWindow`
 *   (`./purchaseOrderContracts.ts`)
 * - `TenantId`, `ActorId`, `AuthPrincipal`, `PermissionCode`, `TenantContext`
 *   (`./security.ts`)
 * - `WarehouseAccessGrant` (`./securityTenantIsolationContracts.ts`)
 * - `AiAuthorityLevel` (`./constants.ts`)
 *
 * STRICT SCOPE BOUNDARIES (P4.7):
 * - Supplier-reported dispatch & shipment evidence contracts ONLY.
 * - ASN is NOT a GRN, physical receipt, inspection, accepted stock, or
 *   inventory posting.
 * - ZERO database, SQL, ORM, migrations, repositories, HTTP APIs, UI,
 *   carrier integration, GPS tracking, live ETA, or supplier notifications.
 * - ZERO direct `StockLedgerService` calls or inventory mutations.
 * - ZERO competing batch, FEFO, warehouse, supplier, or inventory authority.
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
import type { CostEvidenceAvailabilityState } from './costEvidenceContracts.ts';
import type { UnresolvedOwnerDecision } from './costingPolicyArchitecture.ts';
import type { RoundingMode } from './money.ts';
import {
  PROCUREMENT_INHERITED_OWNER_DECISIONS,
  PROCUREMENT_PERMISSIONS,
  type ApprovalId,
  type AsnId,
  type AsnLineId,
  type PurchaseOrderId,
  type PurchaseOrderLifecycleStatus,
  type PurchaseOrderLineId,
  type PurchaseOrderRevisionId,
  type UnresolvedPolicyInput,
} from './procurementContracts.ts';
import type {
  PurchaseOrderDeliveryWindow,
  RevisionSnapshotStatus,
} from './purchaseOrderContracts.ts';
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
  EffectiveDateWindow,
  SuppliedEvidenceProvenance,
  SupplierProcurementProfileRecord,
} from './supplierIdentityContracts.ts';
import type { WarehouseId } from './warehouse.ts';

// ---------------------------------------------------------------------------
// Schema Version, Bounds & Explicit Non-Claims
// ---------------------------------------------------------------------------

export const ASN_EVIDENCE_CONTRACT_VERSION = 'p4.7.v1' as const;
export const MAX_ASN_COLLECTION_SIZE = 500 as const;
export const MAX_ASN_TEXT_LENGTH = 512 as const;

export interface AsnEvidenceNonClaims {
  readonly isPersisted: false;
  readonly isDatabaseUnique: false;
  readonly isDurableReplayProtected: false;
  readonly isAuthorizationEnforced: false;
  readonly isFraudDetectionGuaranteed: false;
  readonly isGrnOrPhysicalReceipt: false;
  readonly isInspectedOrAcceptedStock: false;
  readonly isInventoryPosted: false;
  readonly invokesStockLedgerService: false;
  readonly isBatchFefoAuthority: false;
  readonly isCarrierVerified: false;
  readonly isGpsTracked: false;
  readonly isLiveEta: false;
  readonly isConfirmedPhysicalDelivery: false;
  readonly isSupplierNotificationExecuted: false;
  readonly isSupplierMasterAuthority: false;
  readonly isAuditSinkPersisted: false;
  readonly rolePermissionMatrixVerified: false;
  readonly isProductionReady: false;
  readonly aiAuthorityLevel: AiAuthorityLevel.AdvisoryOnly;
}

export const ASN_EVIDENCE_NON_CLAIMS: AsnEvidenceNonClaims = Object.freeze({
  isPersisted: false,
  isDatabaseUnique: false,
  isDurableReplayProtected: false,
  isAuthorizationEnforced: false,
  isFraudDetectionGuaranteed: false,
  isGrnOrPhysicalReceipt: false,
  isInspectedOrAcceptedStock: false,
  isInventoryPosted: false,
  invokesStockLedgerService: false,
  isBatchFefoAuthority: false,
  isCarrierVerified: false,
  isGpsTracked: false,
  isLiveEta: false,
  isConfirmedPhysicalDelivery: false,
  isSupplierNotificationExecuted: false,
  isSupplierMasterAuthority: false,
  isAuditSinkPersisted: false,
  rolePermissionMatrixVerified: false,
  isProductionReady: false,
  aiAuthorityLevel: AiAuthorityLevel.AdvisoryOnly,
});

export const ASN_INHERITED_OWNER_DECISIONS: readonly UnresolvedOwnerDecision[] =
  PROCUREMENT_INHERITED_OWNER_DECISIONS;

export const ASN_OPEN_BLOCKERS = Object.freeze([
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
  'NO_LIVE_CARRIER_OR_GPS_INTEGRATION',
  'NO_PHYSICAL_RECEIVING_OR_GRN_POSTING',
] as const);

// ---------------------------------------------------------------------------
// Branded P4.7 Identifiers (Reuses Canonical AsnId, AsnLineId, PO/Batch/Warehouse IDs)
// ---------------------------------------------------------------------------

declare const shipmentIdBrand: unique symbol;
declare const asnAmendmentIdBrand: unique symbol;
declare const supportingDocRefIdBrand: unique symbol;

export type ShipmentId = string & { readonly [shipmentIdBrand]: true };
export type AsnAmendmentId = string & { readonly [asnAmendmentIdBrand]: true };
export type SupportingDocRefId = string & { readonly [supportingDocRefIdBrand]: true };

export const asShipmentId = (v: string): ShipmentId => v as ShipmentId;
export const asAsnAmendmentId = (v: string): AsnAmendmentId => v as AsnAmendmentId;
export const asSupportingDocRefId = (v: string): SupportingDocRefId => v as SupportingDocRefId;

// ---------------------------------------------------------------------------
// Error Codes, Severity & Validation Envelope
// ---------------------------------------------------------------------------

export enum AsnEvidenceErrorCode {
  MalformedInput = 'ASN_MALFORMED_INPUT',
  PrototypePollutionKey = 'ASN_PROTOTYPE_POLLUTION_KEY',
  DisallowedPiiField = 'ASN_DISALLOWED_PII_FIELD',
  CollectionLimitExceeded = 'ASN_COLLECTION_LIMIT_EXCEEDED',
  TenantMismatch = 'ASN_TENANT_MISMATCH',
  TenantContextUnverified = 'ASN_TENANT_CONTEXT_UNVERIFIED',
  WarehouseMismatch = 'ASN_WAREHOUSE_MISMATCH',
  WarehouseAccessUnavailable = 'ASN_WAREHOUSE_ACCESS_UNAVAILABLE',
  WarehouseAccessDenied = 'ASN_WAREHOUSE_ACCESS_DENIED',
  SupplierMismatch = 'ASN_SUPPLIER_MISMATCH',
  SupplierSpoofingSuspected = 'ASN_SUPPLIER_SPOOFING_SUSPECTED',
  SupplierIneligible = 'ASN_SUPPLIER_INELIGIBLE',
  PoMismatch = 'ASN_PO_MISMATCH',
  PoRevisionMismatch = 'ASN_PO_REVISION_MISMATCH',
  PoRevisionSupersededOrCancelled = 'ASN_PO_REVISION_SUPERSEDED_OR_CANCELLED',
  PoStatusNotDispatchEligible = 'ASN_PO_STATUS_NOT_DISPATCH_ELIGIBLE',
  PoLineMissing = 'ASN_PO_LINE_MISSING',
  ProductMismatch = 'ASN_PRODUCT_MISMATCH',
  UnitMismatch = 'ASN_UNIT_MISMATCH',
  InvalidLifecycleState = 'ASN_INVALID_LIFECYCLE_STATE',
  IllegalLifecycleTransition = 'ASN_ILLEGAL_LIFECYCLE_TRANSITION',
  SelfTransitionRejected = 'ASN_SELF_TRANSITION_REJECTED',
  TerminalStateLocked = 'ASN_TERMINAL_STATE_LOCKED',
  MissingRequiredEvidence = 'ASN_MISSING_REQUIRED_EVIDENCE',
  UnauthorizedAmendment = 'ASN_UNAUTHORIZED_AMENDMENT',
  AiMutationForbidden = 'ASN_AI_MUTATION_FORBIDDEN',
  PermissionDenied = 'ASN_PERMISSION_DENIED',
  DuplicateAsnId = 'ASN_DUPLICATE_ASN_ID',
  DuplicateDispatchRef = 'ASN_DUPLICATE_DISPATCH_REF',
  DuplicateLineId = 'ASN_DUPLICATE_LINE_ID',
  ShipmentReusedAcrossPos = 'ASN_SHIPMENT_REUSED_ACROSS_POS',
  ReplayDetected = 'ASN_REPLAY_DETECTED',
  InvalidTimestampOrTimezone = 'ASN_INVALID_TIMESTAMP_OR_TIMEZONE',
  InvalidDeliveryWindow = 'ASN_INVALID_DELIVERY_WINDOW',
  DeliveryWindowIncompatibleWithPo = 'ASN_DELIVERY_WINDOW_INCOMPATIBLE_WITH_PO',
  InvalidRevisedEta = 'ASN_INVALID_REVISED_ETA',
  ClaimedVerificationForbidden = 'ASN_CLAIMED_VERIFICATION_FORBIDDEN',
  InvalidQuantity = 'ASN_INVALID_QUANTITY',
  QuantityOverflow = 'ASN_QUANTITY_OVERFLOW',
  QuantityConservationFailed = 'ASN_QUANTITY_CONSERVATION_FAILED',
  OverDispatchRejected = 'ASN_OVER_DISPATCH_REJECTED',
  MissingHistoricalDispatchEvidence = 'ASN_MISSING_HISTORICAL_DISPATCH_EVIDENCE',
  MissingAuthoritativeReceiptEvidence = 'ASN_MISSING_AUTHORITATIVE_RECEIPT_EVIDENCE',
  UnresolvedOverDispatchPolicy = 'ASN_UNRESOLVED_OVER_DISPATCH_POLICY',
  UomDimensionMismatch = 'ASN_UOM_DIMENSION_MISMATCH',
  UomRoundingDrift = 'ASN_UOM_ROUNDING_DRIFT',
  InvalidRationalFactor = 'ASN_INVALID_RATIONAL_FACTOR',
  InvalidBatchDeclaration = 'ASN_INVALID_BATCH_DECLARATION',
  InvalidExpiryDateDeclaration = 'ASN_INVALID_EXPIRY_DATE_DECLARATION',
  ShelfLifeDeclarationMismatch = 'ASN_SHELF_LIFE_DECLARATION_MISMATCH',
  ClaimedBatchAuthorityForbidden = 'ASN_CLAIMED_BATCH_AUTHORITY_FORBIDDEN',
  UnauthorizedSubstitutionRequest = 'ASN_UNAUTHORIZED_SUBSTITUTION_REQUEST',
}

export enum AsnEvidenceSeverity {
  Info = 'INFO',
  Warning = 'WARNING',
  Error = 'ERROR',
  Critical = 'CRITICAL',
}

export interface AsnEvidenceFinding {
  readonly code: AsnEvidenceErrorCode;
  readonly severity: AsnEvidenceSeverity;
  readonly field: string;
  readonly message: string;
}

export interface AsnValidationResult<TValue = true> {
  readonly valid: boolean;
  readonly status: 'VALID' | 'INVALID' | 'UNAVAILABLE_HISTORY' | 'UNRESOLVED_POLICY_REQUIRED';
  readonly value: TValue | null;
  readonly findings: readonly AsnEvidenceFinding[];
  readonly contractVersion: typeof ASN_EVIDENCE_CONTRACT_VERSION;
  readonly nonClaims: AsnEvidenceNonClaims;
}

// ---------------------------------------------------------------------------
// 1. Extended ASN Evidence Lifecycle (Pure, Non-Modifying Companion to P4.2)
// ---------------------------------------------------------------------------

export enum AsnEvidenceLifecycleStatus {
  Draft = 'draft',
  Submitted = 'submitted',
  Confirmed = 'confirmed',
  Dispatched = 'dispatched',
  PartiallyDelivered = 'partially_delivered',
  Delivered = 'delivered',
  Cancelled = 'cancelled',
  Disputed = 'disputed',
}

export const ASN_EVIDENCE_TERMINAL_STATES: readonly AsnEvidenceLifecycleStatus[] = Object.freeze([
  AsnEvidenceLifecycleStatus.Delivered,
  AsnEvidenceLifecycleStatus.Cancelled,
]);

export interface AsnLifecycleTransitionRule {
  readonly from: AsnEvidenceLifecycleStatus;
  readonly to: AsnEvidenceLifecycleStatus;
  readonly requiredEvidence: readonly string[];
  readonly requiredPermission: PermissionCode;
  readonly requiresWarehouseScope: boolean;
  readonly description: string;
}

export const ASN_EVIDENCE_LIFECYCLE_TRANSITIONS: readonly AsnLifecycleTransitionRule[] =
  Object.freeze([
    Object.freeze({
      from: AsnEvidenceLifecycleStatus.Draft,
      to: AsnEvidenceLifecycleStatus.Submitted,
      requiredEvidence: Object.freeze(['po_revision_ref', 'asn_lines', 'shipment_evidence']),
      requiredPermission: PROCUREMENT_PERMISSIONS.ASN_WRITE,
      requiresWarehouseScope: true,
      description: 'Submit supplier-reported draft ASN linked to approved PO revision.',
    }),
    Object.freeze({
      from: AsnEvidenceLifecycleStatus.Submitted,
      to: AsnEvidenceLifecycleStatus.Confirmed,
      requiredEvidence: Object.freeze(['po_revision_ref', 'acknowledgement_ref']),
      requiredPermission: PROCUREMENT_PERMISSIONS.ASN_WRITE,
      requiresWarehouseScope: true,
      description: 'Record distributor acknowledgement of submitted ASN (not receipt).',
    }),
    Object.freeze({
      from: AsnEvidenceLifecycleStatus.Submitted,
      to: AsnEvidenceLifecycleStatus.Dispatched,
      requiredEvidence: Object.freeze(['dispatch_ref', 'dispatch_timestamp_tz']),
      requiredPermission: PROCUREMENT_PERMISSIONS.ASN_WRITE,
      requiresWarehouseScope: true,
      description: 'Supplier reports shipment dispatched.',
    }),
    Object.freeze({
      from: AsnEvidenceLifecycleStatus.Confirmed,
      to: AsnEvidenceLifecycleStatus.Dispatched,
      requiredEvidence: Object.freeze(['dispatch_ref', 'dispatch_timestamp_tz']),
      requiredPermission: PROCUREMENT_PERMISSIONS.ASN_WRITE,
      requiresWarehouseScope: true,
      description: 'Confirmed ASN reported dispatched by supplier.',
    }),
    Object.freeze({
      from: AsnEvidenceLifecycleStatus.Dispatched,
      to: AsnEvidenceLifecycleStatus.PartiallyDelivered,
      requiredEvidence: Object.freeze(['partial_delivery_evidence_ref']),
      requiredPermission: PROCUREMENT_PERMISSIONS.GRN_RECEIVE,
      requiresWarehouseScope: true,
      description: 'Partial shipment reported delivered at dock (requires separate GRN).',
    }),
    Object.freeze({
      from: AsnEvidenceLifecycleStatus.Dispatched,
      to: AsnEvidenceLifecycleStatus.Delivered,
      requiredEvidence: Object.freeze(['delivery_evidence_ref']),
      requiredPermission: PROCUREMENT_PERMISSIONS.GRN_RECEIVE,
      requiresWarehouseScope: true,
      description: 'Full shipment reported arrived at dock (NOT accepted or posted stock).',
    }),
    Object.freeze({
      from: AsnEvidenceLifecycleStatus.PartiallyDelivered,
      to: AsnEvidenceLifecycleStatus.Delivered,
      requiredEvidence: Object.freeze(['delivery_evidence_ref']),
      requiredPermission: PROCUREMENT_PERMISSIONS.GRN_RECEIVE,
      requiresWarehouseScope: true,
      description: 'Remaining dispatched quantity reported arrived at dock (NOT GRN).',
    }),
    Object.freeze({
      from: AsnEvidenceLifecycleStatus.Dispatched,
      to: AsnEvidenceLifecycleStatus.Disputed,
      requiredEvidence: Object.freeze(['dispute_reason', 'evidence_ref']),
      requiredPermission: PROCUREMENT_PERMISSIONS.GRN_RECEIVE,
      requiresWarehouseScope: true,
      description: 'Flag dispatched ASN as disputed due to discrepancy or unverified claim.',
    }),
    Object.freeze({
      from: AsnEvidenceLifecycleStatus.PartiallyDelivered,
      to: AsnEvidenceLifecycleStatus.Disputed,
      requiredEvidence: Object.freeze(['dispute_reason', 'evidence_ref']),
      requiredPermission: PROCUREMENT_PERMISSIONS.GRN_RECEIVE,
      requiresWarehouseScope: true,
      description: 'Flag partially delivered ASN as disputed.',
    }),
    Object.freeze({
      from: AsnEvidenceLifecycleStatus.Disputed,
      to: AsnEvidenceLifecycleStatus.Delivered,
      requiredEvidence: Object.freeze(['dispute_resolution_ref', 'delivery_evidence_ref']),
      requiredPermission: PROCUREMENT_PERMISSIONS.GRN_RECEIVE,
      requiresWarehouseScope: true,
      description: 'Resolve disputed ASN once delivery evidence is recorded.',
    }),
    Object.freeze({
      from: AsnEvidenceLifecycleStatus.Disputed,
      to: AsnEvidenceLifecycleStatus.Cancelled,
      requiredEvidence: Object.freeze(['cancellation_reason', 'dispute_resolution_ref']),
      requiredPermission: PROCUREMENT_PERMISSIONS.ASN_WRITE,
      requiresWarehouseScope: true,
      description: 'Cancel disputed ASN after resolution.',
    }),
    Object.freeze({
      from: AsnEvidenceLifecycleStatus.Draft,
      to: AsnEvidenceLifecycleStatus.Cancelled,
      requiredEvidence: Object.freeze(['cancellation_reason']),
      requiredPermission: PROCUREMENT_PERMISSIONS.ASN_WRITE,
      requiresWarehouseScope: true,
      description: 'Cancel draft ASN.',
    }),
    Object.freeze({
      from: AsnEvidenceLifecycleStatus.Submitted,
      to: AsnEvidenceLifecycleStatus.Cancelled,
      requiredEvidence: Object.freeze(['cancellation_reason']),
      requiredPermission: PROCUREMENT_PERMISSIONS.ASN_WRITE,
      requiresWarehouseScope: true,
      description: 'Cancel submitted ASN prior to dispatch.',
    }),
    Object.freeze({
      from: AsnEvidenceLifecycleStatus.Confirmed,
      to: AsnEvidenceLifecycleStatus.Cancelled,
      requiredEvidence: Object.freeze(['cancellation_reason']),
      requiredPermission: PROCUREMENT_PERMISSIONS.ASN_WRITE,
      requiresWarehouseScope: true,
      description: 'Cancel confirmed ASN prior to dispatch.',
    }),
  ]);

// ---------------------------------------------------------------------------
// 2. Untrusted Shipment, Carrier, Handling & ETA Evidence
// ---------------------------------------------------------------------------

export interface UntrustedCarrierEvidence {
  readonly carrierName: string;
  readonly consignmentRef: string | null;
  readonly trackingRef: string | null;
  readonly vehiclePlateRef: string | null;
  readonly driverRefCode: string | null;
  readonly isCarrierVerified: false;
  readonly isGpsTracked: false;
  readonly isPersonalPii: false;
}

export interface DeliveryContactRef {
  readonly contactRefId: string;
  readonly departmentLabel: string;
  readonly businessChannel: string;
  readonly isPersonalPii: false;
}

export interface TransportHandlingDeclaration {
  readonly temperatureMinCelsius: number | null;
  readonly temperatureMaxCelsius: number | null;
  readonly coldChainDeclared: boolean;
  readonly fragileDeclared: boolean;
  readonly hazmatDeclared: boolean;
  readonly handlingInstructions: string | null;
  readonly isVerifiedCondition: false;
}

export interface RevisedEtaEvidence {
  readonly originalExpectedArrivalWindow: EffectiveDateWindow;
  readonly revisedExpectedArrivalWindow: EffectiveDateWindow;
  readonly delayReasonCode: string;
  readonly reportedAtIso: string;
  readonly reportedTimezone: string;
  readonly isLiveEta: false;
}

export interface ShipmentHeaderEvidence {
  readonly shipmentId: ShipmentId;
  readonly consignmentRef: string | null;
  readonly dispatchRef: string;
  readonly dispatchedAtIso: string;
  readonly dispatchTimezone: string;
  readonly expectedArrivalWindow: EffectiveDateWindow;
  readonly originAddressRef: string;
  readonly destinationWarehouseId: WarehouseId;
  readonly destinationInstructionsRef: string | null;
  readonly carrier: UntrustedCarrierEvidence | null;
  readonly deliveryContact: DeliveryContactRef | null;
  readonly handlingDeclaration: TransportHandlingDeclaration | null;
  readonly revisedEta: RevisedEtaEvidence | null;
  readonly completenessState: CostEvidenceAvailabilityState;
  readonly isSupplierSuppliedUntrusted: true;
  readonly isConfirmedPhysicalDelivery: false;
}

// ---------------------------------------------------------------------------
// 3. Unverified Supplier Batch, Expiry & Substitution Declarations
// ---------------------------------------------------------------------------

/**
 * Unverified supplier-declared lot/expiry metadata ONLY.
 * Reuses P3.4 `BatchId` if referencing an existing known batch — NEVER mints
 * a competing batch identity or asserts inspected/accepted stock.
 */
export interface SupplierDeclaredBatchInfo {
  readonly supplierBatchRef: string | null;
  readonly linkedCanonicalBatchId: BatchId | null;
  readonly manufacturingDate: string | null;
  readonly expiryDate: string | null;
  readonly declaredRemainingShelfLifeDays: number | null;
  readonly temperatureConditionNote: string | null;
  readonly isInspectedOrAcceptedBatch: false;
  readonly isBatchFefoAuthority: false;
}

export interface SupplierDeclaredSubstitutionRef {
  readonly originalProductId: ProductId;
  readonly proposedSubstituteProductId: ProductId;
  readonly reason: string;
  readonly approvalRef: ApprovalId | null;
  readonly isAuthorizedSubstitution: false;
}

// ---------------------------------------------------------------------------
// 4. ASN Line & Distinct Quantity Reconciliation Contracts
// ---------------------------------------------------------------------------

export interface AsnLineQuantityProfile {
  readonly poOrderedQty: ScaledQuantity;
  readonly poApprovedQty: ScaledQuantity;
  readonly asnDeclaredQty: ScaledQuantity;
  readonly dispatchedQty: ScaledQuantity;
  /** `null` = historical dispatch evidence unavailable (fail honestly). */
  readonly previouslyDispatchedQty: ScaledQuantity | null;
  /** `null` = authoritative GRN receipt evidence unavailable. */
  readonly previouslyReceivedQty: ScaledQuantity | null;
  readonly remainingOpenQty: ScaledQuantity;
  readonly cancelledQty: ScaledQuantity;
  readonly undeliveredQty: ScaledQuantity;
  readonly disputedQty: ScaledQuantity;
}

export interface AsnLinePackagingConversionRef {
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

export interface AsnLineEvidenceRecord {
  readonly asnLineId: AsnLineId;
  readonly purchaseOrderLineId: PurchaseOrderLineId;
  readonly productId: ProductId;
  readonly baseUnitId: UnitId;
  readonly quantities: AsnLineQuantityProfile;
  readonly packagingConversion: AsnLinePackagingConversionRef | null;
  readonly declaredBatch: SupplierDeclaredBatchInfo | null;
  readonly substitutionRequest: SupplierDeclaredSubstitutionRef | null;
  readonly supportingDocRefs: readonly SupportingDocRefId[];
}

export interface OverDispatchPolicyInput {
  readonly resolutionState:
    | 'UNRESOLVED_OWNER_SIGN_OFF_REQUIRED'
    | 'EXPLICIT_CALLER_SUPPLIED';
  readonly allowOverDispatch: boolean | null;
  readonly maxOverDispatchBaseQty: ScaledQuantity | null;
  readonly signOffEvidenceRef: string | null;
}

export interface AsnAmendmentReference {
  readonly amendmentId: AsnAmendmentId;
  readonly previousAsnId: AsnId;
  readonly reason: string;
  readonly authorizedBy: ActorId;
  readonly amendedAtIso: string;
  readonly approvalRef: ApprovalId | null;
}

export interface AsnActorContext {
  readonly principal: AuthPrincipal | null | undefined;
  readonly tenantContext: TenantContext | null | undefined;
  readonly warehouseAccessGrant?: WarehouseAccessGrant | null;
}

export interface SupplierDispatchAsnRecord {
  readonly asnId: AsnId;
  readonly tenantId: TenantId;
  readonly supplierId: SupplierId;
  readonly warehouseId: WarehouseId;
  readonly purchaseOrderId: PurchaseOrderId;
  readonly poRevisionId: PurchaseOrderRevisionId;
  readonly poRevisionNumber: number;
  readonly poStatus: PurchaseOrderLifecycleStatus;
  readonly poRevisionStatus: RevisionSnapshotStatus;
  readonly poDeliveryWindow: PurchaseOrderDeliveryWindow | null;
  readonly status: AsnEvidenceLifecycleStatus;
  readonly amendmentRef: AsnAmendmentReference | null;
  readonly cancellationReason: string | null;
  readonly disputeReason: string | null;
  readonly shipment: ShipmentHeaderEvidence;
  readonly lines: readonly AsnLineEvidenceRecord[];
  readonly overDispatchPolicy: OverDispatchPolicyInput;
  readonly supplierProfileRef: SupplierProcurementProfileRecord | null;
  readonly supportingDocRefs: readonly SupportingDocRefId[];
  readonly provenance: SuppliedEvidenceProvenance;
  readonly actorContext: AsnActorContext;
  readonly isGrnOrPhysicalReceipt: false;
  readonly isInspectedOrAcceptedStock: false;
  readonly isInventoryPosted: false;
}

export interface AsnEvaluationSummary {
  readonly asnId: AsnId;
  readonly purchaseOrderId: PurchaseOrderId;
  readonly poRevisionId: PurchaseOrderRevisionId;
  readonly lineCount: number;
  readonly totalDeclaredBaseQty: ScaledQuantity;
  readonly totalDispatchedBaseQty: ScaledQuantity;
  readonly totalRemainingOpenBaseQty: ScaledQuantity;
  readonly totalDisputedBaseQty: ScaledQuantity;
  readonly dispatchBusinessDate: string;
  readonly hasDelayedRevisedEta: boolean;
  readonly isGrnOrPhysicalReceipt: false;
  readonly isInspectedOrAcceptedStock: false;
  readonly isInventoryPosted: false;
  readonly rolePermissionMatrixVerified: false;
}

export type { UnresolvedPolicyInput };
