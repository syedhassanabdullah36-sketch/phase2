/**
 * P8.03 — Canonical Delivery Domain Models & Core Contracts.
 *
 * Strictly DB-agnostic, isomorphic, pure TypeScript contracts implementing the
 * accepted P8.02 architecture (`/P8.02-DELIVERY-ARCHITECTURE-AND-DOMAIN-BOUNDARIES.md`
 * and `/P8.02-DELIVERY-AUTHORITY-CONTRACTS-AND-WORKFLOW-DESIGN.md`).
 *
 * AUTHORITIES REUSED (ZERO DUPLICATION):
 * - Security & tenant scope: `TenantId`, `ActorId`, `ActorKind`, `PermissionCode` (`./security.ts`)
 * - Quantities: `ScaledQuantity` with `QUANTITY_SCALE = 1000` (`./quantity.ts`, `./constants.ts`)
 * - Money: `PaisaAmount` (`BigInt` minor units) & `SupportedCostCurrency` (`./money.ts`, `./costEvidenceContracts.ts`)
 * - P5 party/outlet identity: `PartyId`, `CustomerId`, `OutletId` (NO invented `EmployeeId`)
 * - P6 sales/billing refs: `SalesOrderId`, `SalesOrderLineId`, `SalesReturnId`, `InvoiceId`,
 *   `CreditNoteId`, `PaymentReceiptId`, `PaymentMethod` (`./salesOrderContracts.ts`)
 * - P7 warehouse refs: `PackStagingWorkflowId`, `PackingPackageId`, `HandoverRefId`,
 *   `WarehouseReturnSessionId`, `ReturnStockClassification`
 * - P3.3/P3.4/P3.5/P3.7 refs: `WarehouseId`, `ProductId`, `UnitId`, `BatchId`,
 *   `HandlingUnitId`, `ReservationId`, `InventoryTransactionId`, `CustodianRefId`,
 *   `DispatchManifestId`, `VehicleRefId`, `ResponsibleCustodian`,
 *   `VehicleCustodyReference`, `DeliveryRefId`, `DriverAssignmentRefId`, `VanLoadPlanId`
 *
 * STRICT NON-CLAIM BOUNDARIES:
 * - Zero stock ledger mutation, reservation mutation, invoice/receipt posting,
 *   refund authorization, or warehouse bin mutation (`WAREHOUSE_POSTING_DISABLED` intact).
 * - Delivery status NEVER implies stock status; driver return declaration NEVER
 *   implies warehouse verification; physical return NEVER implies commercial return
 *   or refund; cash declared NEVER implies cash verified or authoritative receipt.
 * - Lock ordering preserves P6.07 `unitOfWork.ts` tiers 0..6 and P7.05 sub-tier 5.5
 *   by reserving sub-tier `5.75` strictly between P7 (5.5) and P3.3 (6).
 * - Deep-import only; `src/shared/index.ts` is intentionally NOT modified.
 */

import type { BatchId } from './batchInventory.ts';
import type { ProductId } from './catalogue.ts';
import type { UnitId } from './catalogueTaxonomy.ts';
import {
  AiAuthorityLevel,
  DomainId,
  MONEY_DECIMALS,
  PAISA_PER_UNIT,
  QUANTITY_DECIMALS,
  QUANTITY_SCALE,
} from './constants.ts';
import type { SupportedCostCurrency } from './costEvidenceContracts.ts';
import type {
  ResponsibleCustodian,
  VehicleCustodyReference,
  VehicleRefId,
} from './custodyContracts.ts';
import type { InventoryTransactionId } from './inventory.ts';
import type { ReservationId } from './inventoryReservation.ts';
import type { PaisaAmount } from './money.ts';
import type { OutletId } from './outletIdentityContracts.ts';
import type { CustomerId, PartyId } from './partyIdentityContracts.ts';
import type { ScaledQuantity } from './quantity.ts';
import type {
  CreditNoteId,
  InvoiceId,
  PaymentMethod,
  PaymentReceiptId,
  SalesOrderId,
  SalesOrderLineId,
  SalesReturnId,
} from './salesOrderContracts.ts';
import type { ActorId, ActorKind, PermissionCode, TenantId } from './security.ts';
import type { CustodianRefId, DispatchManifestId } from './transferContracts.ts';
import type {
  DeliveryRefId,
  DriverAssignmentRefId,
  VanLoadPlanId,
} from './vanLoadPlanningContracts.ts';
import type { WarehouseId } from './warehouse.ts';
import type {
  HandoverRefId,
  PackingPackageId,
} from './warehousePackingDispatchContracts.ts';
import type { WarehouseReturnSessionId } from './warehouseReturnContracts.ts';
import type { HandlingUnitId } from './warehouseStockDimensions.ts';
import type { PackStagingWorkflowId } from './warehouseWorkflowContracts.ts';

// ---------------------------------------------------------------------------
// Version, Precision & Non-Invasive Lock Sub-Tier Boundary
// ---------------------------------------------------------------------------

export const DELIVERY_CONTRACT_VERSION = 'p8.03.v1' as const;
export const DELIVERY_QUANTITY_SCALE = QUANTITY_SCALE;
export const DELIVERY_QUANTITY_DECIMALS = QUANTITY_DECIMALS;
export const DELIVERY_MONEY_DECIMALS = MONEY_DECIMALS;
export const DELIVERY_PAISA_PER_UNIT = PAISA_PER_UNIT;

/**
 * Non-invasive operational lock sub-tier between P7 warehouse locks (`5.5`)
 * and P3.3 stock ledger locks (`6`), preserving `server/db/unitOfWork.ts` verbatim.
 */
export const DELIVERY_LOCK_SUB_TIER = '5.75' as const;

export type DeliveryOperationalLockScope =
  | 'delivery_trip'
  | 'delivery_manifest'
  | 'delivery_stop'
  | 'delivery_pod'
  | 'delivery_return_handover'
  | 'delivery_collection'
  | 'delivery_settlement';

export const DELIVERY_LOCK_SCOPE_ORDER: Readonly<Record<DeliveryOperationalLockScope, number>> =
  Object.freeze({
    delivery_trip: 0,
    delivery_manifest: 1,
    delivery_stop: 2,
    delivery_pod: 3,
    delivery_return_handover: 4,
    delivery_collection: 5,
    delivery_settlement: 6,
  });

export const MAX_DELIVERY_TEXT_LENGTH = 512 as const;
export const MAX_MANIFEST_LINES = 1_000 as const;
export const MAX_DELIVERY_STOP_LINES = 500 as const;
export const MAX_DELIVERY_RETURN_LINES = 500 as const;
export const MAX_POD_BYTE_LENGTH = 25 * 1024 * 1024; // 25 MiB upper safety cap (policy gated by P8-OD-01)

// ---------------------------------------------------------------------------
// P8-Only Branded Identifiers (17 New IDs per P8.02 Companion §2)
// ---------------------------------------------------------------------------

declare const deliveryRouteIdBrand: unique symbol;
declare const deliveryTripIdBrand: unique symbol;
declare const deliveryTripStopIdBrand: unique symbol;
declare const deliveryTripStopLineIdBrand: unique symbol;
declare const dispatchManifestLineIdBrand: unique symbol;
declare const deliveryAttemptIdBrand: unique symbol;
declare const deliveryOutcomeLineIdBrand: unique symbol;
declare const podRecordIdBrand: unique symbol;
declare const podVerificationIdBrand: unique symbol;
declare const deliveryExceptionIdBrand: unique symbol;
declare const deliveryRescheduleIdBrand: unique symbol;
declare const driverReturnDeclarationIdBrand: unique symbol;
declare const warehouseReturnHandoverIdBrand: unique symbol;
declare const expectedCollectionIdBrand: unique symbol;
declare const collectionDeclarationIdBrand: unique symbol;
declare const driverSettlementIdBrand: unique symbol;
declare const deliveryOfflineOpIdBrand: unique symbol;

export type DeliveryRouteId = string & { readonly [deliveryRouteIdBrand]: true };
export type DeliveryTripId = string & { readonly [deliveryTripIdBrand]: true };
export type DeliveryTripStopId = string & { readonly [deliveryTripStopIdBrand]: true };
export type DeliveryTripStopLineId = string & { readonly [deliveryTripStopLineIdBrand]: true };
export type DispatchManifestLineId = string & { readonly [dispatchManifestLineIdBrand]: true };
export type DeliveryAttemptId = string & { readonly [deliveryAttemptIdBrand]: true };
export type DeliveryOutcomeLineId = string & { readonly [deliveryOutcomeLineIdBrand]: true };
export type PodRecordId = string & { readonly [podRecordIdBrand]: true };
export type PodVerificationId = string & { readonly [podVerificationIdBrand]: true };
export type DeliveryExceptionId = string & { readonly [deliveryExceptionIdBrand]: true };
export type DeliveryRescheduleId = string & { readonly [deliveryRescheduleIdBrand]: true };
export type DriverReturnDeclarationId = string & { readonly [driverReturnDeclarationIdBrand]: true };
export type WarehouseReturnHandoverId = string & { readonly [warehouseReturnHandoverIdBrand]: true };
export type ExpectedCollectionId = string & { readonly [expectedCollectionIdBrand]: true };
export type CollectionDeclarationId = string & { readonly [collectionDeclarationIdBrand]: true };
export type DriverSettlementId = string & { readonly [driverSettlementIdBrand]: true };
export type DeliveryOfflineOpId = string & { readonly [deliveryOfflineOpIdBrand]: true };

export const asDeliveryRouteId = (v: string): DeliveryRouteId => v as DeliveryRouteId;
export const asDeliveryTripId = (v: string): DeliveryTripId => v as DeliveryTripId;
export const asDeliveryTripStopId = (v: string): DeliveryTripStopId => v as DeliveryTripStopId;
export const asDeliveryTripStopLineId = (v: string): DeliveryTripStopLineId => v as DeliveryTripStopLineId;
export const asDispatchManifestLineId = (v: string): DispatchManifestLineId => v as DispatchManifestLineId;
export const asDeliveryAttemptId = (v: string): DeliveryAttemptId => v as DeliveryAttemptId;
export const asDeliveryOutcomeLineId = (v: string): DeliveryOutcomeLineId => v as DeliveryOutcomeLineId;
export const asPodRecordId = (v: string): PodRecordId => v as PodRecordId;
export const asPodVerificationId = (v: string): PodVerificationId => v as PodVerificationId;
export const asDeliveryExceptionId = (v: string): DeliveryExceptionId => v as DeliveryExceptionId;
export const asDeliveryRescheduleId = (v: string): DeliveryRescheduleId => v as DeliveryRescheduleId;
export const asDriverReturnDeclarationId = (v: string): DriverReturnDeclarationId => v as DriverReturnDeclarationId;
export const asWarehouseReturnHandoverId = (v: string): WarehouseReturnHandoverId => v as WarehouseReturnHandoverId;
export const asExpectedCollectionId = (v: string): ExpectedCollectionId => v as ExpectedCollectionId;
export const asCollectionDeclarationId = (v: string): CollectionDeclarationId => v as CollectionDeclarationId;
export const asDriverSettlementId = (v: string): DriverSettlementId => v as DriverSettlementId;
export const asDeliveryOfflineOpId = (v: string): DeliveryOfflineOpId => v as DeliveryOfflineOpId;

// ---------------------------------------------------------------------------
// Authority Map, Provisional Permissions, Blockers & Non-Claims
// ---------------------------------------------------------------------------

export const DELIVERY_AUTHORITY_MAP = Object.freeze({
  solePartyAuthority: 'P5_PartyIdentity' as const,
  soleSalesDemandAuthority: 'P6_SalesOrderManagement' as const,
  soleWarehouseOperationsAuthority: 'P7_WarehouseOperations' as const,
  soleStockAuthority: 'P3.3_StockLedgerService' as const,
  soleReservationAuthority: 'P3.5_ReservationLifecycleService' as const,
  solePaymentsAuthority: 'P6_Payments_And_AR_Unimplemented' as const,
  deliveryExecutionAuthority: 'P8_DeliverAndReturn' as const,
  warehousePostingFlag: 'WAREHOUSE_POSTING_DISABLED' as const,
});

export const DELIVERY_NON_CLAIMS = Object.freeze({
  domainId: DomainId.CoreDistribution,
  aiAuthorityLevel: AiAuthorityLevel.None,
  ownsPartyIdentity: false as const,
  ownsEmployeeDirectory: false as const,
  ownsSalesDemandOrInvoicing: false as const,
  ownsWarehouseOperations: false as const,
  ownsStockLedger: false as const,
  ownsReservations: false as const,
  ownsPaymentsOrKhataLedger: false as const,
  deliveryStatusImpliesStockStatus: false as const,
  returnDeclarationIsWarehouseVerification: false as const,
  physicalReturnIsCommercialReturn: false as const,
  cashDeclaredIsVerifiedReceipt: false as const,
  autoWritesOffCashVariance: false as const,
  enablesWarehousePosting: false as const,
  isPersisted: false as const,
  liveObjectStorageVerified: false as const,
  durableOfflineQueueVerified: false as const,
  realPostgresVerified: false as const,
  productionAuthVerified: false as const,
  rbacMatrixRatified: false as const,
});

export const DELIVERY_PROVISIONAL_PERMISSIONS = Object.freeze({
  TRIP_READ: `${DomainId.CoreDistribution}:delivery:trip:read` as PermissionCode,
  TRIP_PLAN: `${DomainId.CoreDistribution}:delivery:trip:plan` as PermissionCode,
  TRIP_ASSIGN: `${DomainId.CoreDistribution}:delivery:trip:assign` as PermissionCode,
  MANIFEST_FINALIZE: `${DomainId.CoreDistribution}:delivery:manifest:finalize` as PermissionCode,
  HANDOVER_ISSUE: `${DomainId.CoreDistribution}:delivery:handover:issue` as PermissionCode,
  HANDOVER_ACCEPT: `${DomainId.CoreDistribution}:delivery:handover:accept` as PermissionCode,
  STOP_RECORD_OUTCOME: `${DomainId.CoreDistribution}:delivery:stop:record_outcome` as PermissionCode,
  POD_UPLOAD: `${DomainId.CoreDistribution}:delivery:pod:upload` as PermissionCode,
  POD_VERIFY: `${DomainId.CoreDistribution}:delivery:pod:verify` as PermissionCode,
  RETURN_DECLARE: `${DomainId.CoreDistribution}:delivery:return:declare` as PermissionCode,
  RETURN_RECEIVE_HANDOVER: `${DomainId.CoreDistribution}:delivery:return:receive_handover` as PermissionCode,
  COLLECTION_DECLARE: `${DomainId.CoreDistribution}:delivery:collection:declare` as PermissionCode,
  SETTLEMENT_VERIFY: `${DomainId.CoreDistribution}:delivery:settlement:verify` as PermissionCode,
  EXCEPTION_RESOLVE: `${DomainId.CoreDistribution}:delivery:exception:resolve` as PermissionCode,
  RECONCILIATION_READ: `${DomainId.CoreDistribution}:delivery:reconciliation:read` as PermissionCode,
});

export const UNRESOLVED_DELIVERY_POLICY_DECISIONS = Object.freeze([
  'P6-OD-01_stock_deduction_timing',
  'P6-OD-06_partial_fulfilment_and_split_invoicing',
  'P6-OD-07_return_window_inspection_and_credit_note',
  'P6-OD-08_cod_collection_and_settlement_rules',
  'P6-OD-09_delivery_rbac_and_sod_thresholds',
  'P6-OD-10_offline_staleness_and_conflict_sla',
  'P7-OD-01_optional_location_metadata_on_p3_3',
  'P7-OD-02_min_remaining_shelf_life_and_fefo_override',
  'P7-OD-03_variance_approval_thresholds',
  'P8-OD-01_pod_evidence_policy_and_retention',
  'P8-OD-02_driver_cash_variance_tolerance_and_sla',
  'P8-OD-03_post_dispatch_cancellation_and_reattempt_policy',
  'P8-OD-04_driver_identity_source_of_truth',
] as const);

export const DELIVERY_OPEN_BLOCKERS = Object.freeze([
  'RC-DB-01_no_live_postgresql_driver_or_schema',
  'P3_5_HIGH_01_disjoint_stock_and_reservation_transactions',
  'WAREHOUSE_POSTING_DISABLED',
  'MW_GAP_10_unwired_server_auth_and_warehouse_access_resolver',
  'RC-IDEM-01_no_cross_process_durable_idempotency_table',
  'NO_PERSISTED_AUDIT_SINK',
  'NO_OBJECT_STORAGE_FOR_POD_EVIDENCE',
  'NO_DURABLE_OFFLINE_QUEUE',
  'NO_P6_PAYMENT_RECEIPT_POSTING_SERVICE',
  'NO_LIVE_EMPLOYEE_DIRECTORY',
  'NO_GIT_REPO',
] as const);

// ---------------------------------------------------------------------------
// Stable Validation & Governance Error Codes
// ---------------------------------------------------------------------------

export enum DeliveryErrorCode {
  MalformedInput = 'DLV_MALFORMED_INPUT',
  HostileInput = 'DLV_HOSTILE_INPUT',
  ForgedAuthorityClaim = 'DLV_FORGED_AUTHORITY_CLAIM',
  CrossTenantReference = 'DLV_CROSS_TENANT_REFERENCE',
  InvalidIdentifier = 'DLV_INVALID_IDENTIFIER',
  InvalidTimestamp = 'DLV_INVALID_TIMESTAMP',
  InvalidQuantity = 'DLV_INVALID_QUANTITY',
  InvalidMoney = 'DLV_INVALID_MONEY',
  InvalidCurrency = 'DLV_INVALID_CURRENCY',
  InvalidStatus = 'DLV_INVALID_STATUS',
  InvalidStateFields = 'DLV_INVALID_STATE_FIELDS',
  InvalidVersion = 'DLV_INVALID_VERSION',
  InvalidAmendment = 'DLV_INVALID_AMENDMENT',
  DuplicateLine = 'DLV_DUPLICATE_LINE',
  DuplicateOperationId = 'DLV_DUPLICATE_OPERATION_ID',
  QuantityOverAllocation = 'DLV_QUANTITY_OVER_ALLOCATION',
  QuantityConservationViolation = 'DLV_QUANTITY_CONSERVATION_VIOLATION',
  VehicleAsCustodianForbidden = 'DLV_VEHICLE_AS_CUSTODIAN_FORBIDDEN',
  AiActorForbidden = 'DLV_AI_ACTOR_FORBIDDEN',
  SodViolation = 'DLV_SOD_VIOLATION',
  PodIntegrityIncomplete = 'DLV_POD_INTEGRITY_INCOMPLETE',
  PodDigestInvalid = 'DLV_POD_DIGEST_INVALID',
  CashAuthorityViolation = 'DLV_CASH_AUTHORITY_VIOLATION',
  CashVarianceUnresolved = 'DLV_CASH_VARIANCE_UNRESOLVED',
  ReturnBoundaryViolation = 'DLV_RETURN_BOUNDARY_VIOLATION',
  PostingFlagViolation = 'DLV_POSTING_FLAG_VIOLATION',
}

// ---------------------------------------------------------------------------
// Minimum Status Unions (Per P8.02 — No Duplicate State-Machine Framework)
// ---------------------------------------------------------------------------

export type DeliveryTripStatus =
  | 'draft'
  | 'planned'
  | 'assigned'
  | 'manifested'
  | 'dispatched'
  | 'in_progress'
  | 'returning'
  | 'reconciling'
  | 'closed'
  | 'cancelled_pre_dispatch';

export type DeliveryStopStatus =
  | 'pending'
  | 'arrived'
  | 'delivered_pending_pod'
  | 'delivered_verified'
  | 'partially_delivered_pending_pod'
  | 'partially_delivered'
  | 'failed_pending_return'
  | 'returned_to_warehouse_uninspected'
  | 'rescheduled'
  | 'cancelled_pre_dispatch';

export type DeliveryAssignmentStatus = 'active' | 'superseded' | 'revoked' | 'completed';

export type DispatchManifestStatus =
  | 'draft'
  | 'pending_warehouse_ready'
  | 'ready_for_handover'
  | 'handed_over'
  | 'amended'
  | 'cancelled_pre_dispatch';

export type CustodyHandoverOutcome =
  | 'accepted'
  | 'rejected'
  | 'partial_exception'
  | 'ambiguous_pending_reconciliation';

export type DeliveryExecutionOutcome =
  | 'delivered'
  | 'partial'
  | 'failed'
  | 'refused'
  | 'cancelled_post_dispatch';

export type PodEvidenceKind =
  | 'photo'
  | 'signature'
  | 'otp_verification'
  | 'recipient_ack'
  | 'refusal_evidence';

export type PodStatus =
  | 'pending_upload'
  | 'uploaded_unverified'
  | 'verified'
  | 'rejected_tampered'
  | 'rejected_insufficient'
  | 'expired_disputed';

export type PodCaptureChannel = 'online' | 'offline_queued';

export type DeliveryExceptionCategory =
  | 'customer_closed'
  | 'customer_refused'
  | 'short_load'
  | 'damaged_in_transit'
  | 'wrong_item'
  | 'expired_rejected'
  | 'price_dispute'
  | 'post_dispatch_cancel_recall'
  | 'missing_quantity'
  | 'pod_tampered'
  | 'cash_variance';

export type DeliveryExceptionSeverity = 'low' | 'medium' | 'high' | 'critical';

export type DeliveryExceptionStatus =
  | 'open'
  | 'under_investigation'
  | 'resolved'
  | 'escalated';

export type DriverReturnDeclarationStatus =
  | 'declared_by_driver'
  | 'pending_warehouse_unload'
  | 'handed_over_uninspected'
  | 'handover_discrepancy';

export type WarehouseReturnHandoverStatus =
  | 'handed_over_uninspected'
  | 'handover_discrepancy'
  | 'closed_physical_handover';

export type CollectionDeclarationStatus =
  | 'declared'
  | 'pending_verification'
  | 'verified'
  | 'discrepancy'
  | 'rejected';

export type DriverSettlementStatus =
  | 'draft'
  | 'pending_cashier_verification'
  | 'verified_pending_p6_receipt'
  | 'discrepancy_escalated'
  | 'closed_reconciled';

export type DeliveryReconciliationStatus = 'balanced' | 'unresolved_discrepancies' | 'incomplete';

// ---------------------------------------------------------------------------
// 1. DeliveryTrip & Lightweight Route Tag
// ---------------------------------------------------------------------------

export interface DeliveryRouteRef {
  readonly tenantId: TenantId;
  readonly routeId: DeliveryRouteId;
  readonly routeCode: string;
  readonly routeLabel: string;
}

export interface DeliveryTrip {
  readonly contractVersion: typeof DELIVERY_CONTRACT_VERSION;
  readonly tripId: DeliveryTripId;
  readonly tenantId: TenantId;
  readonly warehouseId: WarehouseId;
  readonly routeRef: DeliveryRouteRef | null;
  readonly vanLoadPlanId: VanLoadPlanId | null;
  readonly plannedDateIso: string;
  readonly status: DeliveryTripStatus;
  readonly version: number;
  readonly activeAssignmentRefId: DriverAssignmentRefId | null;
  readonly manifestIds: readonly DispatchManifestId[];
  readonly stopIds: readonly DeliveryTripStopId[];
  readonly createdByActorId: ActorId;
  readonly createdAtUtc: string;
  readonly dispatchedAtUtc: string | null;
  readonly closedAtUtc: string | null;
  readonly stockStatusImplied: false;
}

// ---------------------------------------------------------------------------
// 2. DeliveryStop & Lines
// ---------------------------------------------------------------------------

export interface DeliveryStopLine {
  readonly stopLineId: DeliveryTripStopLineId;
  readonly stopId: DeliveryTripStopId;
  readonly tenantId: TenantId;
  readonly salesOrderLineId: SalesOrderLineId;
  readonly productId: ProductId;
  readonly baseUnitId: UnitId;
  readonly batchId: BatchId | null;
  readonly plannedQty: ScaledQuantity;
}

export interface DeliveryStop {
  readonly contractVersion: typeof DELIVERY_CONTRACT_VERSION;
  readonly stopId: DeliveryTripStopId;
  readonly tripId: DeliveryTripId;
  readonly tenantId: TenantId;
  readonly sequenceNumber: number;
  readonly salesOrderId: SalesOrderId;
  readonly partyId: PartyId;
  readonly customerId: CustomerId;
  readonly outletId: OutletId;
  readonly deliveryRefId: DeliveryRefId;
  readonly status: DeliveryStopStatus;
  readonly version: number;
  readonly lines: readonly DeliveryStopLine[];
  readonly arrivedAtUtc: string | null;
  readonly completedAtUtc: string | null;
  readonly stockStatusImplied: false;
}

// ---------------------------------------------------------------------------
// 3. DeliveryAssignment (Driver Actor + Vehicle Reference; Vehicle != Custodian)
// ---------------------------------------------------------------------------

export interface DeliveryAssignment {
  readonly contractVersion: typeof DELIVERY_CONTRACT_VERSION;
  readonly assignmentRefId: DriverAssignmentRefId;
  readonly tripId: DeliveryTripId;
  readonly tenantId: TenantId;
  readonly warehouseId: WarehouseId;
  readonly vehicleRef: VehicleCustodyReference;
  readonly driverActorId: ActorId;
  readonly driverActorKind: Exclude<ActorKind, ActorKind.AiAgent>;
  readonly custodianRef: ResponsibleCustodian;
  readonly status: DeliveryAssignmentStatus;
  readonly version: number;
  readonly validFromUtc: string;
  readonly validUntilUtc: string;
  readonly assignedByActorId: ActorId;
  readonly reassignmentReason: string | null;
  readonly supersedesAssignmentRefId: DriverAssignmentRefId | null;
  readonly isLiveHrVerified: false;
}

// ---------------------------------------------------------------------------
// 4. DispatchManifest & Manifest Lines (Versioned Amendments Only)
// ---------------------------------------------------------------------------

export interface DispatchManifestLine {
  readonly manifestLineId: DispatchManifestLineId;
  readonly manifestId: DispatchManifestId;
  readonly tenantId: TenantId;
  readonly stopId: DeliveryTripStopId;
  readonly salesOrderId: SalesOrderId;
  readonly salesOrderLineId: SalesOrderLineId;
  readonly packStagingId: PackStagingWorkflowId;
  readonly packageId: PackingPackageId;
  readonly handlingUnitId: HandlingUnitId | null;
  readonly reservationId: ReservationId | null;
  readonly productId: ProductId;
  readonly baseUnitId: UnitId;
  readonly batchId: BatchId | null;
  readonly dispatchedQty: ScaledQuantity;
}

export interface DispatchManifest {
  readonly contractVersion: typeof DELIVERY_CONTRACT_VERSION;
  readonly manifestId: DispatchManifestId;
  readonly tripId: DeliveryTripId;
  readonly tenantId: TenantId;
  readonly warehouseId: WarehouseId;
  readonly manifestVersion: number;
  readonly status: DispatchManifestStatus;
  readonly supersedesManifestId: DispatchManifestId | null;
  readonly amendmentReason: string | null;
  readonly contentDigestSha256: string | null;
  readonly packStagingIds: readonly PackStagingWorkflowId[];
  readonly lines: readonly DispatchManifestLine[];
  readonly finalizedByActorId: ActorId | null;
  readonly finalizedAtUtc: string | null;
  readonly handedOverAtUtc: string | null;
  readonly impliesStockIssued: false;
}

// ---------------------------------------------------------------------------
// 5. CustodyHandover (Warehouse Issuer -> Authorized Driver; Dual-Party SoD)
// ---------------------------------------------------------------------------

export interface CustodyHandover {
  readonly contractVersion: typeof DELIVERY_CONTRACT_VERSION;
  readonly handoverRefId: HandoverRefId;
  readonly operationId: string;
  readonly manifestId: DispatchManifestId;
  readonly tripId: DeliveryTripId;
  readonly tenantId: TenantId;
  readonly warehouseId: WarehouseId;
  readonly vehicleRefId: VehicleRefId;
  readonly fromCustodianRefId: CustodianRefId;
  readonly toCustodianRefId: CustodianRefId;
  readonly warehouseIssuerActorId: ActorId;
  readonly receivingDriverActorId: ActorId;
  readonly outcome: CustodyHandoverOutcome;
  readonly acceptanceEvidenceRef: string | null;
  readonly exceptionReason: string | null;
  readonly occurredAtUtc: string;
  readonly ledgerMovementRefId: InventoryTransactionId | null;
  readonly enablesWarehousePosting: false;
  readonly mutatesReservations: false;
}

// ---------------------------------------------------------------------------
// 6. DeliveryExecution & Lines (Stop-Level Attempt Outcomes)
// ---------------------------------------------------------------------------

export interface DeliveryExecutionLine {
  readonly outcomeLineId: DeliveryOutcomeLineId;
  readonly attemptId: DeliveryAttemptId;
  readonly manifestLineId: DispatchManifestLineId;
  readonly tenantId: TenantId;
  readonly productId: ProductId;
  readonly baseUnitId: UnitId;
  readonly batchId: BatchId | null;
  readonly expectedQty: ScaledQuantity;
  readonly deliveredQty: ScaledQuantity;
  readonly returnedToVehicleQty: ScaledQuantity;
  readonly unresolvedQty: ScaledQuantity;
}

export interface DeliveryExecution {
  readonly contractVersion: typeof DELIVERY_CONTRACT_VERSION;
  readonly attemptId: DeliveryAttemptId;
  readonly operationId: string;
  readonly offlineOperationId: DeliveryOfflineOpId | null;
  readonly stopId: DeliveryTripStopId;
  readonly tripId: DeliveryTripId;
  readonly manifestId: DispatchManifestId;
  readonly tenantId: TenantId;
  readonly attemptNumber: number;
  readonly outcome: DeliveryExecutionOutcome;
  readonly driverActorId: ActorId;
  readonly podRecordId: PodRecordId | null;
  readonly customerAckRef: string | null;
  readonly reasonCode: string | null;
  readonly occurredAtUtc: string;
  readonly lines: readonly DeliveryExecutionLine[];
  readonly impliesStockIssued: false;
  readonly impliesInvoiceFinalized: false;
}

// ---------------------------------------------------------------------------
// 7. ProofOfDelivery Metadata (Write-Once Integrity Gate)
// ---------------------------------------------------------------------------

export interface PodStorageEvidenceMetadata {
  readonly objectKey: string | null;
  readonly contentType: string;
  readonly byteLength: number;
  readonly sha256Digest: string;
  readonly writeOnce: boolean;
  readonly storageConfirmed: boolean;
  readonly integrityVerified: boolean;
  readonly uploadedAtUtc: string | null;
  readonly retentionPolicyRef: string | null;
}

export interface PodVerificationRecord {
  readonly verificationId: PodVerificationId;
  readonly podRecordId: PodRecordId;
  readonly tenantId: TenantId;
  readonly verifierActorId: ActorId;
  readonly verifierActorKind: Exclude<ActorKind, ActorKind.AiAgent>;
  readonly decision: 'verified' | 'rejected_tampered' | 'rejected_insufficient';
  readonly reason: string;
  readonly verifiedAtUtc: string;
}

export interface ProofOfDelivery {
  readonly contractVersion: typeof DELIVERY_CONTRACT_VERSION;
  readonly podRecordId: PodRecordId;
  readonly tenantId: TenantId;
  readonly tripId: DeliveryTripId;
  readonly stopId: DeliveryTripStopId;
  readonly attemptId: DeliveryAttemptId;
  readonly manifestId: DispatchManifestId;
  readonly evidenceKind: PodEvidenceKind;
  readonly status: PodStatus;
  readonly captureChannel: PodCaptureChannel;
  readonly capturedByActorId: ActorId;
  readonly capturedAtUtc: string;
  readonly recipientName: string | null;
  readonly supersedesPodRecordId: PodRecordId | null;
  readonly storageMetadata: PodStorageEvidenceMetadata;
  readonly verification: PodVerificationRecord | null;
  readonly liveObjectStorageVerified: false;
}

// ---------------------------------------------------------------------------
// 8. DeliveryException (Exceptions, Recalls & Reschedule Proposals)
// ---------------------------------------------------------------------------

export interface DeliveryExceptionLineRef {
  readonly productId: ProductId;
  readonly baseUnitId: UnitId;
  readonly batchId: BatchId | null;
  readonly affectedQty: ScaledQuantity;
}

export interface DeliveryException {
  readonly contractVersion: typeof DELIVERY_CONTRACT_VERSION;
  readonly exceptionId: DeliveryExceptionId;
  readonly tenantId: TenantId;
  readonly tripId: DeliveryTripId;
  readonly stopId: DeliveryTripStopId | null;
  readonly attemptId: DeliveryAttemptId | null;
  readonly category: DeliveryExceptionCategory;
  readonly severity: DeliveryExceptionSeverity;
  readonly status: DeliveryExceptionStatus;
  readonly reason: string;
  readonly affectedLines: readonly DeliveryExceptionLineRef[];
  readonly openedByActorId: ActorId;
  readonly resolutionOwnerActorId: ActorId | null;
  readonly resolutionNote: string | null;
  readonly rescheduleId: DeliveryRescheduleId | null;
  readonly openedAtUtc: string;
  readonly resolvedAtUtc: string | null;
}

// ---------------------------------------------------------------------------
// 9. DriverReturnDeclaration (Claimed Trip-End Return; NOT Verified Stock)
// ---------------------------------------------------------------------------

export interface DriverReturnDeclarationLine {
  readonly manifestLineId: DispatchManifestLineId;
  readonly tenantId: TenantId;
  readonly productId: ProductId;
  readonly baseUnitId: UnitId;
  readonly batchId: BatchId | null;
  readonly undeliveredQty: ScaledQuantity;
  readonly customerReturnedQty: ScaledQuantity;
  readonly damagedInTransitQty: ScaledQuantity;
  readonly missingQty: ScaledQuantity;
}

export interface DriverReturnDeclaration {
  readonly contractVersion: typeof DELIVERY_CONTRACT_VERSION;
  readonly declarationId: DriverReturnDeclarationId;
  readonly operationId: string;
  readonly tripId: DeliveryTripId;
  readonly manifestId: DispatchManifestId;
  readonly tenantId: TenantId;
  readonly driverActorId: ActorId;
  readonly destinationWarehouseId: WarehouseId;
  readonly status: DriverReturnDeclarationStatus;
  readonly version: number;
  readonly lines: readonly DriverReturnDeclarationLine[];
  readonly declaredAtUtc: string;
  readonly notes: string | null;
  readonly isWarehouseVerified: false;
  readonly isCommercialReturn: false;
}

// ---------------------------------------------------------------------------
// 10. WarehouseReturnHandover (Physical Dock Receipt Reference -> P7.15)
// ---------------------------------------------------------------------------

export interface WarehouseReturnHandoverLine {
  readonly manifestLineId: DispatchManifestLineId;
  readonly tenantId: TenantId;
  readonly productId: ProductId;
  readonly baseUnitId: UnitId;
  readonly batchId: BatchId | null;
  readonly declaredQty: ScaledQuantity;
  readonly physicallyReceivedQty: ScaledQuantity;
  readonly varianceQty: ScaledQuantity;
}

export interface WarehouseReturnHandover {
  readonly contractVersion: typeof DELIVERY_CONTRACT_VERSION;
  readonly returnHandoverId: WarehouseReturnHandoverId;
  readonly operationId: string;
  readonly declarationId: DriverReturnDeclarationId;
  readonly tripId: DeliveryTripId;
  readonly manifestId: DispatchManifestId;
  readonly tenantId: TenantId;
  readonly destinationWarehouseId: WarehouseId;
  readonly driverActorId: ActorId;
  readonly warehouseReceiverActorId: ActorId;
  readonly status: WarehouseReturnHandoverStatus;
  readonly version: number;
  readonly p7ReturnSessionId: WarehouseReturnSessionId | null;
  readonly p6SalesReturnRefId: SalesReturnId | null;
  readonly p6CreditNoteRefId: CreditNoteId | null;
  readonly lines: readonly WarehouseReturnHandoverLine[];
  readonly receivedAtUtc: string;
  readonly discrepancyNote: string | null;
  readonly isCommercialReturn: false;
  readonly issuesCreditNote: false;
  readonly issuesRefund: false;
  readonly makesStockPickable: false;
  readonly postsStockReceipt: false;
}

// ---------------------------------------------------------------------------
// 11. CollectionEvidence (Declaration vs Verification vs Receipt Boundary)
// ---------------------------------------------------------------------------

export interface ExpectedCollectionRef {
  readonly expectedCollectionId: ExpectedCollectionId;
  readonly tenantId: TenantId;
  readonly tripId: DeliveryTripId;
  readonly stopId: DeliveryTripStopId;
  readonly salesOrderId: SalesOrderId;
  readonly invoiceId: InvoiceId | null;
  readonly currency: SupportedCostCurrency;
  readonly expectedAmountPaisa: PaisaAmount;
  readonly sourceSnapshotRef: string;
}

export interface CollectionDeclaration {
  readonly declarationId: CollectionDeclarationId;
  readonly operationId: string;
  readonly tenantId: TenantId;
  readonly tripId: DeliveryTripId;
  readonly stopId: DeliveryTripStopId;
  readonly expectedCollectionId: ExpectedCollectionId;
  readonly driverActorId: ActorId;
  readonly paymentMethod: PaymentMethod;
  readonly currency: SupportedCostCurrency;
  readonly declaredAmountPaisa: PaisaAmount;
  readonly instrumentRef: string | null;
  readonly evidenceRef: string | null;
  readonly status: CollectionDeclarationStatus;
  readonly declaredAtUtc: string;
}

export interface CollectionVerificationRecord {
  readonly verifierActorId: ActorId;
  readonly verifierActorKind: Exclude<ActorKind, ActorKind.AiAgent>;
  readonly verifiedAmountPaisa: PaisaAmount;
  readonly variancePaisa: PaisaAmount;
  readonly varianceReason: string | null;
  readonly escalationApprovalRef: string | null;
  readonly verifiedAtUtc: string;
}

export interface CollectionEvidence {
  readonly contractVersion: typeof DELIVERY_CONTRACT_VERSION;
  readonly tenantId: TenantId;
  readonly tripId: DeliveryTripId;
  readonly settlementId: DriverSettlementId | null;
  readonly settlementStatus: DriverSettlementStatus | null;
  readonly expected: ExpectedCollectionRef;
  readonly declaration: CollectionDeclaration;
  readonly verification: CollectionVerificationRecord | null;
  readonly linkedPaymentReceiptRefId: PaymentReceiptId | null;
  readonly isAuthoritativeReceipt: false;
  readonly postsCustomerLedger: false;
  readonly autoWritesOffVariance: false;
}

// ---------------------------------------------------------------------------
// 12. DeliveryReconciliation (Exact Quantity Conservation & Cash Summary)
// ---------------------------------------------------------------------------

export interface DeliveryReconciliationLine {
  readonly manifestId: DispatchManifestId;
  readonly tenantId: TenantId;
  readonly productId: ProductId;
  readonly baseUnitId: UnitId;
  readonly batchId: BatchId | null;
  readonly dispatchedQty: ScaledQuantity;
  readonly deliveredQty: ScaledQuantity;
  readonly returnedQty: ScaledQuantity;
  readonly unresolvedQty: ScaledQuantity;
  readonly conservationDeltaQty: ScaledQuantity;
}

export interface DeliveryCashReconciliationSummary {
  readonly currency: SupportedCostCurrency;
  readonly totalExpectedPaisa: PaisaAmount;
  readonly totalDeclaredCashPaisa: PaisaAmount;
  readonly totalVerifiedCashPaisa: PaisaAmount;
  readonly cashVariancePaisa: PaisaAmount;
  readonly pendingReceiptIntentCount: number;
}

export interface DeliveryReconciliation {
  readonly contractVersion: typeof DELIVERY_CONTRACT_VERSION;
  readonly tripId: DeliveryTripId;
  readonly tenantId: TenantId;
  readonly warehouseId: WarehouseId;
  readonly status: DeliveryReconciliationStatus;
  readonly lines: readonly DeliveryReconciliationLine[];
  readonly cashSummary: DeliveryCashReconciliationSummary | null;
  readonly hasUnresolvedDiscrepancies: boolean;
  readonly openExceptionCount: number;
  readonly evaluatedAtUtc: string;
  readonly liveDatabaseBacked: false;
  readonly derivesAuthoritativeStockBalances: false;
  readonly derivesAuthoritativeArBalances: false;
  readonly enablesWarehousePosting: false;
}
