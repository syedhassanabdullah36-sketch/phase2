/**
 * P9.13 — Customer Returns & Reverse Logistics Integration Contracts.
 *
 * Pure, DB-agnostic, isomorphic TypeScript contracts capturing customer return
 * declarations, driver-collected goods declarations, physical evidence refs,
 * exact BigInt quantity and condition reconciliation, offline replay metadata,
 * and non-authoritative P8/P7/P3/P6 revalidation readiness.
 *
 * REUSED CANONICAL AUTHORITIES (ZERO DUPLICATION):
 * - Platform Security: `TenantId`, `ActorId`, `ActorKind`, `PermissionCode` (`./security.ts`)
 * - P3 Catalogue, Batch & Quantities: `ProductId` (`./catalogue.ts`), `UnitId`,
 *   `UnitDimension` (`./catalogueTaxonomy.ts`), `BatchId` (`./batchInventory.ts`),
 *   `ScaledQuantity` (`./quantity.ts`), `MAX_INVENTORY_SCALED_QUANTITY`,
 *   `InventoryTransactionId` (`./inventory.ts`), `QUANTITY_SCALE`,
 *   `AiAuthorityLevel`, `DomainId` (`./constants.ts`)
 * - P5 Identity: `PartyId`, `CustomerId` (`./partyIdentityContracts.ts`),
 *   `OutletId` (`./outletIdentityContracts.ts`)
 * - P6 Sales & Commercial Refs: `SalesOrderId`, `SalesOrderLineId`, `InvoiceId`,
 *   `SalesReturnId`, `CreditNoteId` (`./salesOrderContracts.ts`)
 * - P7 Warehouse Inspection Refs: `WarehouseReturnSessionId`, `ReturnInspectionId`,
 *   `ReturnStockClassification` (`./warehouseReturnContracts.ts`),
 *   `WAREHOUSE_AUTHORITY_MAP` (`./warehouseReliabilityContracts.ts`)
 * - P8 Delivery & Reverse-Logistics Refs: `DELIVERY_LOCK_SUB_TIER` (`'5.75'`),
 *   `DeliveryTripId`, `DeliveryTripStopId`, `DeliveryAttemptId`,
 *   `DriverReturnDeclarationId`, `WarehouseReturnHandoverId`,
 *   `DeliveryOfflineOpId` (`./deliveryContracts.ts`)
 * - P9.02 / P9.04 / P9.11: `VAN_SALES_LOCK_SUB_TIER_PROPOSED` (`'5.85'`),
 *   `AdapterAvailabilityState`, `CustomerVisitId`, `VanReturnRequestId`,
 *   `VanTripId`, `CustomerRefVerificationState`, `VanDeliveryConfirmationId`
 *
 * SIX STRICTLY SEPARATED LAYERS (NEVER COLLAPSED):
 * 1. Customer return request (`CustomerReturnRequestDeclaration`)
 * 2. Driver-collected goods declaration (`DriverCollectedGoodsDeclaration`)
 * 3. Physical goods evidence (`ReturnPhysicalEvidenceRef`)
 * 4. Warehouse inspection non-claim (`WarehouseInspectionNonClaim` — ALWAYS non-verified in P9.13)
 * 5. Authoritative stock receipt non-claim (`StockReceiptNonClaim` — ALWAYS non-posted in P9.13)
 * 6. Commercial credit/refund decision non-claim (`CommercialAdjustmentNonClaim` — ALWAYS null/false in P9.13)
 *
 * STRICT NON-CLAIM BOUNDARIES:
 * - Readiness statuses (`READY_FOR_P8_REVALIDATION`, `READY_FOR_P7_INSPECTION`,
 *   `READY_FOR_P3_STOCK_REVALIDATION`, `READY_FOR_P6_COMMERCIAL_REVALIDATION`)
 *   NEVER imply approval, posting, or completed physical receipt.
 * - Preserves `DELIVERY_LOCK_SUB_TIER = '5.75'`, `WAREHOUSE_POSTING_DISABLED`, `NO_AI`.
 * - Deep-import only; `src/shared/index.ts` is intentionally NOT modified.
 */

import type { BatchId } from './batchInventory.ts';
import type { ProductId } from './catalogue.ts';
import type { UnitDimension, UnitId } from './catalogueTaxonomy.ts';
import { AiAuthorityLevel, DomainId, QUANTITY_SCALE } from './constants.ts';
import {
  DELIVERY_LOCK_SUB_TIER,
  type DeliveryAttemptId,
  type DeliveryOfflineOpId,
  type DeliveryTripId,
  type DeliveryTripStopId,
  type DriverReturnDeclarationId,
  type WarehouseReturnHandoverId,
} from './deliveryContracts.ts';
import {
  MAX_INVENTORY_SCALED_QUANTITY,
  type InventoryTransactionId,
} from './inventory.ts';
import type { OutletId } from './outletIdentityContracts.ts';
import type { CustomerId, PartyId } from './partyIdentityContracts.ts';
import type { ScaledQuantity } from './quantity.ts';
import type { CustomerRefVerificationState } from './routeTerritoryContracts.ts';
import type {
  CreditNoteId,
  InvoiceId,
  SalesOrderId,
  SalesOrderLineId,
  SalesReturnId,
} from './salesOrderContracts.ts';
import type { ActorId, ActorKind, PermissionCode, TenantId } from './security.ts';
import type { VanDeliveryConfirmationId } from './vanDeliveryConfirmationContracts.ts';
import {
  VAN_SALES_LOCK_SUB_TIER_PROPOSED,
  type AdapterAvailabilityState,
  type CustomerVisitId,
  type VanReturnRequestId,
  type VanTripId,
} from './vanSalesContracts.ts';
import { WAREHOUSE_AUTHORITY_MAP } from './warehouseReliabilityContracts.ts';
import type {
  ReturnInspectionId,
  WarehouseReturnSessionId,
} from './warehouseReturnContracts.ts';

// ---------------------------------------------------------------------------
// Version, Limits & Governance Non-Claims
// ---------------------------------------------------------------------------

export const VAN_CUSTOMER_RETURNS_VERSION = 'p9.13.v1' as const;
export const VAN_CUSTOMER_RETURNS_QUANTITY_SCALE = QUANTITY_SCALE;
export const VAN_CUSTOMER_RETURNS_PRESERVED_LOCK_SUB_TIER = DELIVERY_LOCK_SUB_TIER;
export const VAN_CUSTOMER_RETURNS_PROPOSED_LOCK_SUB_TIER = VAN_SALES_LOCK_SUB_TIER_PROPOSED;

/** Explicit exact BigInt overflow ceiling aligned with P3 (`MAX_INVENTORY_SCALED_QUANTITY`). */
export const MAX_SAFE_RETURN_SCALED_QUANTITY = MAX_INVENTORY_SCALED_QUANTITY;
export const MAX_RETURN_DECLARATION_LINES = 500 as const;
export const MAX_RETURN_EVIDENCE_REFS = 30 as const;
export const MAX_RETURN_TEXT_LENGTH = 512 as const;
export const MAX_RETURN_EVIDENCE_AGE_MINUTES_CAP = 10_080 as const; // 7 days
export const MAX_ELIGIBILITY_SNAPSHOT_AGE_MINUTES_CAP = 1_440 as const; // 24 hours

export const VAN_CUSTOMER_RETURNS_NON_CLAIMS = Object.freeze({
  domainId: DomainId.CoreDistribution,
  aiAuthorityLevel: AiAuthorityLevel.None,
  soleStockAuthority: WAREHOUSE_AUTHORITY_MAP.soleStockAuthority,
  warehousePostingFlag: WAREHOUSE_AUTHORITY_MAP.warehousePostingFlag,
  preservedDeliveryLockSubTier: DELIVERY_LOCK_SUB_TIER,
  proposedVanSalesLockSubTier: VAN_SALES_LOCK_SUB_TIER_PROPOSED,
  approvesReturn: false as const,
  treatsDriverDeclarationAsPhysicalReceipt: false as const,
  treatsCustomerAckAsApproval: false as const,
  increasesWarehouseStock: false as const,
  increasesVehicleStock: false as const,
  changesInventoryBalances: false as const,
  createsStockLedgerMovements: false as const,
  issuesCreditNote: false as const,
  authorizesRefund: false as const,
  modifiesCustomerKhata: false as const,
  reversesOriginalInvoice: false as const,
  autoClassifiesReturnedStockAsAvailable: false as const,
  enablesWarehousePosting: false as const,
  isLiveReturnExecution: false as const,
  isLiveObjectStorageVerified: false as const,
  hasDurableOfflineStorage: false as const,
  providesConcurrencySafety: false as const,
  isPersisted: false as const,
});

export const VAN_CUSTOMER_RETURNS_PERMISSIONS = Object.freeze({
  RETURN_READ: `${DomainId.CoreDistribution}:van:customer_return:read` as PermissionCode,
  RETURN_DECLARE: `${DomainId.CoreDistribution}:van:customer_return:declare` as PermissionCode,
  RETURN_COLLECT_DECLARE:
    `${DomainId.CoreDistribution}:van:customer_return:collect_declare` as PermissionCode,
  RETURN_SUBMIT_REVALIDATION:
    `${DomainId.CoreDistribution}:van:customer_return:submit_revalidation` as PermissionCode,
});

// ---------------------------------------------------------------------------
// P9.13-Only Branded Identifiers
// ---------------------------------------------------------------------------

declare const vanCustomerReturnIdBrand: unique symbol;
declare const vanCustomerReturnLineIdBrand: unique symbol;
declare const vanCustomerReturnEvidenceRefIdBrand: unique symbol;
declare const vanCustomerReturnOpIdBrand: unique symbol;

export type VanCustomerReturnId = string & { readonly [vanCustomerReturnIdBrand]: true };
export type VanCustomerReturnLineId = string & { readonly [vanCustomerReturnLineIdBrand]: true };
export type VanCustomerReturnEvidenceRefId = string & {
  readonly [vanCustomerReturnEvidenceRefIdBrand]: true;
};
export type VanCustomerReturnOpId = string & { readonly [vanCustomerReturnOpIdBrand]: true };

export const asVanCustomerReturnId = (v: string): VanCustomerReturnId => v as VanCustomerReturnId;
export const asVanCustomerReturnLineId = (v: string): VanCustomerReturnLineId =>
  v as VanCustomerReturnLineId;
export const asVanCustomerReturnEvidenceRefId = (v: string): VanCustomerReturnEvidenceRefId =>
  v as VanCustomerReturnEvidenceRefId;
export const asVanCustomerReturnOpId = (v: string): VanCustomerReturnOpId =>
  v as VanCustomerReturnOpId;

// ---------------------------------------------------------------------------
// Error Codes & Closed Domain Unions
// ---------------------------------------------------------------------------

export enum VanCustomerReturnsErrorCode {
  MalformedInput = 'VCR_MALFORMED_INPUT',
  HostileInput = 'VCR_HOSTILE_INPUT',
  PayloadOversized = 'VCR_PAYLOAD_OVERSIZED',
  InvalidIdentifier = 'VCR_INVALID_IDENTIFIER',
  CrossTenantReference = 'VCR_CROSS_TENANT_REFERENCE',
  ReferenceMismatch = 'VCR_REFERENCE_MISMATCH',
  MissingOriginalReference = 'VCR_MISSING_ORIGINAL_REFERENCE',
  InvalidQuantity = 'VCR_INVALID_QUANTITY',
  NegativeQuantityForbidden = 'VCR_NEGATIVE_QUANTITY_FORBIDDEN',
  FloatingPointForbidden = 'VCR_FLOATING_POINT_FORBIDDEN',
  QuantityOverflow = 'VCR_QUANTITY_OVERFLOW',
  ExceedsEligibleQuantity = 'VCR_EXCEEDS_ELIGIBLE_QUANTITY',
  QuantityReconciliationMismatch = 'VCR_QUANTITY_RECONCILIATION_MISMATCH',
  ConditionReconciliationMismatch = 'VCR_CONDITION_RECONCILIATION_MISMATCH',
  ContradictoryCondition = 'VCR_CONTRADICTORY_CONDITION',
  EligibilitySnapshotStale = 'VCR_ELIGIBILITY_SNAPSHOT_STALE',
  EligibilitySnapshotUnverified = 'VCR_ELIGIBILITY_SNAPSHOT_UNVERIFIED',
  InvalidReasonCode = 'VCR_INVALID_REASON_CODE',
  MissingBatchOrExpiry = 'VCR_MISSING_BATCH_OR_EXPIRY',
  MissingMandatoryEvidence = 'VCR_MISSING_MANDATORY_EVIDENCE',
  EvidenceAltered = 'VCR_EVIDENCE_ALTERED',
  EvidenceExpired = 'VCR_EVIDENCE_EXPIRED',
  EvidenceStale = 'VCR_EVIDENCE_STALE',
  EvidenceSuperseded = 'VCR_EVIDENCE_SUPERSEDED',
  EvidenceInvalid = 'VCR_EVIDENCE_INVALID',
  CustomerIdentityUnverified = 'VCR_CUSTOMER_IDENTITY_UNVERIFIED',
  LayerConfusion = 'VCR_LAYER_CONFUSION',
  DuplicateReturn = 'VCR_DUPLICATE_RETURN',
  ConflictingSubmission = 'VCR_CONFLICTING_SUBMISSION',
  SupersededReturn = 'VCR_SUPERSEDED_RETURN',
  OfflineReplayMutation = 'VCR_OFFLINE_REPLAY_MUTATION',
  DuplicateOperationId = 'VCR_DUPLICATE_OPERATION_ID',
  InvalidTimestamp = 'VCR_INVALID_TIMESTAMP',
  InvalidChronology = 'VCR_INVALID_CHRONOLOGY',
  InvalidStatus = 'VCR_INVALID_STATUS',
  InvalidTransition = 'VCR_INVALID_TRANSITION',
  TerminalStateLocked = 'VCR_TERMINAL_STATE_LOCKED',
  InvalidVersion = 'VCR_INVALID_VERSION',
  AuthorityUnavailable = 'VCR_AUTHORITY_UNAVAILABLE',
  ReturnApprovalForbidden = 'VCR_RETURN_APPROVAL_FORBIDDEN',
  WarehouseAuthorityForbidden = 'VCR_WAREHOUSE_AUTHORITY_FORBIDDEN',
  StockAuthorityForbidden = 'VCR_STOCK_AUTHORITY_FORBIDDEN',
  CommercialAuthorityForbidden = 'VCR_COMMERCIAL_AUTHORITY_FORBIDDEN',
  ClientAuthClaimForbidden = 'VCR_CLIENT_AUTH_CLAIM_FORBIDDEN',
  AiActorForbidden = 'VCR_AI_ACTOR_FORBIDDEN',
  NonClaimBoundaryViolation = 'VCR_NON_CLAIM_BOUNDARY_VIOLATION',
}

export type VanCustomerReturnReadinessStatus =
  | 'READY_FOR_P8_REVALIDATION'
  | 'READY_FOR_P7_INSPECTION'
  | 'READY_FOR_P3_STOCK_REVALIDATION'
  | 'READY_FOR_P6_COMMERCIAL_REVALIDATION';

export type VanCustomerReturnStatus =
  | 'DRAFT'
  | 'DECLARED'
  | 'DISPUTED'
  | 'REJECTED_DECLARED'
  | 'INCOMPLETE'
  | 'BLOCKED'
  | VanCustomerReturnReadinessStatus
  | 'SUPERSEDED'
  | 'CANCELLED';

export const CUSTOMER_RETURN_TERMINAL_STATUSES: ReadonlySet<VanCustomerReturnStatus> = new Set([
  'REJECTED_DECLARED',
  'SUPERSEDED',
  'CANCELLED',
]);

export type VanCustomerReturnKind = 'full' | 'partial';

export type VanCustomerReturnReasonCode =
  | 'damaged_in_transit'
  | 'expired_product'
  | 'defective_quality'
  | 'wrong_item_delivered'
  | 'short_expiry_rejected'
  | 'excess_quantity_returned'
  | 'customer_order_mistake'
  | 'packaging_damaged'
  | 'recall_notice'
  | 'unidentified_goods'
  | 'disputed_return';

export type VanReturnEvidenceKind =
  | 'photo'
  | 'customer_signature'
  | 'batch_label_photo'
  | 'handover_note'
  | 'dispute_report'
  | 'rejection_note';

export type VanCustomerReturnActorRole = 'customer_rep' | 'driver' | 'salesman' | 'supervisor' | 'dispatcher';

export type VanReturnOfflineSyncState =
  | 'online_declaration'
  | 'offline_queued_local_unverified'
  | 'offline_replay_pending';

export interface CustomerReturnTransitionRule {
  readonly fromStatus: VanCustomerReturnStatus;
  readonly toStatus: VanCustomerReturnStatus;
  readonly authorizedRoles: readonly VanCustomerReturnActorRole[];
  readonly requiresReason: boolean;
  readonly isTerminalTarget: boolean;
}

export const CUSTOMER_RETURN_TRANSITION_RULES: readonly CustomerReturnTransitionRule[] =
  Object.freeze([
    {
      fromStatus: 'DRAFT',
      toStatus: 'DECLARED',
      authorizedRoles: ['customer_rep', 'driver', 'salesman'],
      requiresReason: false,
      isTerminalTarget: false,
    },
    {
      fromStatus: 'DRAFT',
      toStatus: 'CANCELLED',
      authorizedRoles: ['driver', 'salesman', 'supervisor'],
      requiresReason: true,
      isTerminalTarget: true,
    },
    {
      fromStatus: 'DECLARED',
      toStatus: 'DISPUTED',
      authorizedRoles: ['driver', 'salesman', 'supervisor', 'dispatcher'],
      requiresReason: true,
      isTerminalTarget: false,
    },
    {
      fromStatus: 'DECLARED',
      toStatus: 'REJECTED_DECLARED',
      authorizedRoles: ['supervisor', 'dispatcher'],
      requiresReason: true,
      isTerminalTarget: true,
    },
    {
      fromStatus: 'DECLARED',
      toStatus: 'INCOMPLETE',
      authorizedRoles: ['supervisor', 'dispatcher'],
      requiresReason: true,
      isTerminalTarget: false,
    },
    {
      fromStatus: 'DECLARED',
      toStatus: 'READY_FOR_P8_REVALIDATION',
      authorizedRoles: ['supervisor', 'dispatcher'],
      requiresReason: false,
      isTerminalTarget: false,
    },
    {
      fromStatus: 'DECLARED',
      toStatus: 'READY_FOR_P7_INSPECTION',
      authorizedRoles: ['supervisor', 'dispatcher'],
      requiresReason: false,
      isTerminalTarget: false,
    },
    {
      fromStatus: 'DECLARED',
      toStatus: 'READY_FOR_P3_STOCK_REVALIDATION',
      authorizedRoles: ['supervisor', 'dispatcher'],
      requiresReason: false,
      isTerminalTarget: false,
    },
    {
      fromStatus: 'DECLARED',
      toStatus: 'READY_FOR_P6_COMMERCIAL_REVALIDATION',
      authorizedRoles: ['supervisor', 'dispatcher'],
      requiresReason: false,
      isTerminalTarget: false,
    },
    {
      fromStatus: 'DECLARED',
      toStatus: 'SUPERSEDED',
      authorizedRoles: ['supervisor', 'dispatcher'],
      requiresReason: true,
      isTerminalTarget: true,
    },
    {
      fromStatus: 'DISPUTED',
      toStatus: 'REJECTED_DECLARED',
      authorizedRoles: ['supervisor', 'dispatcher'],
      requiresReason: true,
      isTerminalTarget: true,
    },
    {
      fromStatus: 'DISPUTED',
      toStatus: 'READY_FOR_P8_REVALIDATION',
      authorizedRoles: ['supervisor', 'dispatcher'],
      requiresReason: true,
      isTerminalTarget: false,
    },
    {
      fromStatus: 'DISPUTED',
      toStatus: 'SUPERSEDED',
      authorizedRoles: ['supervisor', 'dispatcher'],
      requiresReason: true,
      isTerminalTarget: true,
    },
    {
      fromStatus: 'INCOMPLETE',
      toStatus: 'DECLARED',
      authorizedRoles: ['driver', 'salesman', 'supervisor'],
      requiresReason: true,
      isTerminalTarget: false,
    },
    {
      fromStatus: 'INCOMPLETE',
      toStatus: 'CANCELLED',
      authorizedRoles: ['supervisor', 'dispatcher'],
      requiresReason: true,
      isTerminalTarget: true,
    },
    {
      fromStatus: 'BLOCKED',
      toStatus: 'SUPERSEDED',
      authorizedRoles: ['supervisor', 'dispatcher'],
      requiresReason: true,
      isTerminalTarget: true,
    },
    {
      fromStatus: 'READY_FOR_P8_REVALIDATION',
      toStatus: 'SUPERSEDED',
      authorizedRoles: ['supervisor', 'dispatcher'],
      requiresReason: true,
      isTerminalTarget: true,
    },
    {
      fromStatus: 'READY_FOR_P7_INSPECTION',
      toStatus: 'SUPERSEDED',
      authorizedRoles: ['supervisor', 'dispatcher'],
      requiresReason: true,
      isTerminalTarget: true,
    },
    {
      fromStatus: 'READY_FOR_P3_STOCK_REVALIDATION',
      toStatus: 'SUPERSEDED',
      authorizedRoles: ['supervisor', 'dispatcher'],
      requiresReason: true,
      isTerminalTarget: true,
    },
    {
      fromStatus: 'READY_FOR_P6_COMMERCIAL_REVALIDATION',
      toStatus: 'SUPERSEDED',
      authorizedRoles: ['supervisor', 'dispatcher'],
      requiresReason: true,
      isTerminalTarget: true,
    },
  ]);

// ---------------------------------------------------------------------------
// Six Strictly Separated Return Layers
// ---------------------------------------------------------------------------

/** Layer 1: Customer return request (NEVER approval, receipt, or warehouse verification). */
export interface CustomerReturnRequestDeclaration {
  readonly layer: 'customer_return_request';
  readonly customerActorId: ActorId;
  readonly partyId: PartyId;
  readonly customerId: CustomerId;
  readonly outletId: OutletId;
  readonly customerVerificationState: CustomerRefVerificationState;
  readonly requestedAtUtc: string;
  readonly explanation: string;
  readonly isDriverDeclaration: false;
  readonly isWarehouseInspection: false;
  readonly isAuthoritativeStockReceipt: false;
  readonly isCommercialApproval: false;
}

/** Layer 2: Driver-collected goods declaration (NEVER verified physical receipt). */
export interface DriverCollectedGoodsDeclaration {
  readonly layer: 'driver_collected_goods';
  readonly driverActorId: ActorId;
  readonly actorKind: Exclude<ActorKind, ActorKind.AiAgent>;
  readonly collectedAtUtc: string;
  readonly note: string | null;
  readonly isCustomerAcknowledgement: false;
  readonly isWarehouseInspection: false;
  readonly isAuthoritativeStockReceipt: false;
  readonly isCommercialApproval: false;
}

/** Layer 3: Physical goods evidence ref (metadata only; NOT live object storage or verification). */
export interface ReturnPhysicalEvidenceRef {
  readonly layer: 'physical_goods_evidence';
  readonly evidenceRefId: VanCustomerReturnEvidenceRefId;
  readonly tenantId: TenantId;
  readonly returnId: VanCustomerReturnId;
  readonly kind: VanReturnEvidenceKind;
  readonly digestSha256: string;
  readonly provenanceSource: string;
  readonly capturedByActorId: ActorId;
  readonly capturedAtUtc: string;
  readonly validUntilUtc: string;
  readonly storageAvailability: AdapterAvailabilityState;
  readonly supersededByEvidenceRefId: VanCustomerReturnEvidenceRefId | null;
  readonly isLiveStorageVerified: false;
  readonly isWarehouseInspection: false;
  readonly isAuthoritativeStockReceipt: false;
}

/** Layer 4: Warehouse inspection non-claim (P7 owns inspection). */
export interface WarehouseInspectionNonClaim {
  readonly layer: 'warehouse_inspection_non_claim';
  readonly inspectionState: 'not_inspected_in_p9';
  readonly p7ReturnSessionIdRef: WarehouseReturnSessionId | null;
  readonly p7InspectionIdRef: ReturnInspectionId | null;
  readonly isWarehouseVerified: false;
}

/** Layer 5: Authoritative stock receipt non-claim (P3 owns stock ledger). */
export interface StockReceiptNonClaim {
  readonly layer: 'stock_receipt_non_claim';
  readonly receiptState: 'not_posted_in_p9';
  readonly inventoryTransactionIdRef: InventoryTransactionId | null;
  readonly increasesWarehouseStock: false;
  readonly increasesVehicleStock: false;
  readonly makesStockAvailable: false;
}

/** Layer 6: Commercial credit/refund decision non-claim (P6 owns commercial & financial authority). */
export interface CommercialAdjustmentNonClaim {
  readonly layer: 'commercial_adjustment_non_claim';
  readonly decisionState: 'not_decided_in_p9';
  readonly p6SalesReturnIdRef: SalesReturnId | null;
  readonly p6CreditNoteIdRef: CreditNoteId | null;
  readonly issuesCreditNote: false;
  readonly authorizesRefund: false;
  readonly modifiesCustomerKhata: false;
  readonly reversesInvoice: false;
}

// ---------------------------------------------------------------------------
// Eligibility Snapshot, Offline Metadata, Line & Root Return Record
// ---------------------------------------------------------------------------

/** Read-only authoritative eligibility snapshot reference (never client-inferred). */
export interface ReturnEligibilitySnapshotRef {
  readonly snapshotId: string;
  readonly sourceAuthority: 'p8_delivery_authority' | 'p6_sales_order_authority';
  readonly originalEligibleQty: ScaledQuantity;
  readonly capturedAtUtc: string;
  readonly verificationState: 'verified_authority_snapshot' | 'unverified' | 'unavailable';
  readonly isClientInferred: false;
}

export interface ReturnOfflineReplayMeta {
  readonly offlineOpId: DeliveryOfflineOpId | null;
  readonly syncState: VanReturnOfflineSyncState;
  readonly attemptNumber: number;
  readonly payloadDigestSha256: string;
  readonly recordedOfflineAtUtc: string | null;
  readonly replayedAtUtc: string | null;
  readonly isDurableQueueVerified: false;
}

export interface VanCustomerReturnLine {
  readonly lineId: VanCustomerReturnLineId;
  readonly tenantId: TenantId;
  readonly salesOrderId: SalesOrderId;
  readonly salesOrderLineId: SalesOrderLineId;
  readonly productId: ProductId;
  readonly unitId: UnitId;
  readonly unitDimension: UnitDimension;
  readonly batchTracked: boolean;
  readonly batchId: BatchId | null;
  readonly expiryDateIso: string | null;
  readonly reasonCode: VanCustomerReturnReasonCode;
  readonly explanation: string;
  readonly eligibilitySnapshotRef: ReturnEligibilitySnapshotRef | null;
  /** Exact BigInt scaled quantities (`>= 0n`, never float). */
  readonly originalEligibleQty: ScaledQuantity;
  readonly previouslyDeclaredReturnQty: ScaledQuantity;
  readonly currentDeclaredReturnQty: ScaledQuantity;
  readonly remainingDeclaredReturnAllowance: ScaledQuantity;
  /** Condition breakdown (must sum EXACTLY to `currentDeclaredReturnQty`). */
  readonly saleableDeclaredQty: ScaledQuantity;
  readonly damagedDeclaredQty: ScaledQuantity;
  readonly expiredDeclaredQty: ScaledQuantity;
  readonly defectiveDeclaredQty: ScaledQuantity;
  readonly unidentifiedOrDisputedQty: ScaledQuantity;
  readonly evidenceRefIds: readonly VanCustomerReturnEvidenceRefId[];
  readonly automaticallyClassifiedAsAvailableStock: false;
}

export interface VanCustomerReturnRecord {
  readonly contractVersion: typeof VAN_CUSTOMER_RETURNS_VERSION;
  readonly returnId: VanCustomerReturnId;
  readonly legacyVanReturnRequestIdRef: VanReturnRequestId | null;
  readonly operationId: VanCustomerReturnOpId;
  readonly submissionDigestSha256: string;
  readonly tenantId: TenantId;
  readonly vanTripId: VanTripId;
  readonly customerVisitId: CustomerVisitId;
  readonly salesOrderId: SalesOrderId;
  readonly invoiceId: InvoiceId | null;
  readonly deliveryConfirmationIdRef: VanDeliveryConfirmationId | null;
  readonly deliveryTripIdRef: DeliveryTripId;
  readonly deliveryTripStopIdRef: DeliveryTripStopId;
  readonly deliveryAttemptIdRef: DeliveryAttemptId;
  readonly driverReturnDeclarationIdRef: DriverReturnDeclarationId | null;
  readonly warehouseReturnHandoverIdRef: WarehouseReturnHandoverId | null;
  readonly partyId: PartyId;
  readonly customerId: CustomerId;
  readonly outletId: OutletId;
  readonly returnKind: VanCustomerReturnKind;
  readonly status: VanCustomerReturnStatus;
  readonly statusReason: string | null;
  readonly supersedesReturnId: VanCustomerReturnId | null;
  readonly customerRequest: CustomerReturnRequestDeclaration;
  readonly driverDeclaration: DriverCollectedGoodsDeclaration | null;
  readonly evidenceRefs: readonly ReturnPhysicalEvidenceRef[];
  readonly warehouseInspectionNonClaim: WarehouseInspectionNonClaim;
  readonly stockReceiptNonClaim: StockReceiptNonClaim;
  readonly commercialAdjustmentNonClaim: CommercialAdjustmentNonClaim;
  readonly offlineReplay: ReturnOfflineReplayMeta;
  readonly lines: readonly VanCustomerReturnLine[];
  readonly version: number;
  readonly createdAtUtc: string;
  readonly updatedAtUtc: string;
  readonly approvesReturn: false;
  readonly increasesWarehouseStock: false;
  readonly increasesVehicleStock: false;
  readonly createsStockLedgerMovements: false;
  readonly issuesCreditNote: false;
  readonly authorizesRefund: false;
  readonly modifiesCustomerKhata: false;
  readonly reversesOriginalInvoice: false;
  readonly enablesWarehousePosting: false;
  readonly providesConcurrencySafety: false;
}

export interface TransitionCustomerReturnRequest {
  readonly contractVersion: typeof VAN_CUSTOMER_RETURNS_VERSION;
  readonly operationId: VanCustomerReturnOpId;
  readonly tenantId: TenantId;
  readonly returnId: VanCustomerReturnId;
  readonly expectedVersion: number;
  readonly targetStatus: VanCustomerReturnStatus;
  readonly reason: string | null;
  readonly requestedByActorId: ActorId;
  readonly requestedByActorKind: Exclude<ActorKind, ActorKind.AiAgent>;
  readonly requestedByRole: VanCustomerReturnActorRole;
  readonly requestedAtUtc: string;
}

export interface CustomerReturnsAuthorityAvailability {
  readonly p8DeliveryAuthority: AdapterAvailabilityState;
  readonly p7WarehouseAuthority: AdapterAvailabilityState;
  readonly p3StockAuthority: AdapterAvailabilityState;
  readonly p6CommercialAuthority: AdapterAvailabilityState;
  readonly p5IdentityAuthority: AdapterAvailabilityState;
  readonly evidenceStorageAuthority: AdapterAvailabilityState;
  readonly persistenceAuthority: AdapterAvailabilityState;
}
