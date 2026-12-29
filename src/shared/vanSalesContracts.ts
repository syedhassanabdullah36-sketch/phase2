/**
 * P9.02 — Canonical Van Sales Domain Contracts & Governance Constants.
 *
 * Strictly DB-agnostic, isomorphic, pure TypeScript contracts implementing the
 * P9.01 Van Sales domain foundation across all 15 bounded contexts and 16
 * required contract areas.
 *
 * AUTHORITIES REUSED (ZERO DUPLICATION):
 * - Security & tenant scope: `TenantId`, `ActorId`, `ActorKind`, `PermissionCode` (`./security.ts`)
 * - Quantities: `ScaledQuantity` (`QUANTITY_SCALE = 1000`) (`./quantity.ts`, `./constants.ts`)
 * - Money: `PaisaAmount` (`BigInt` minor units) & `SupportedCostCurrency` (`./money.ts`, `./costEvidenceContracts.ts`)
 * - P3.1–P3.7: `ProductId`, `UnitId`, `BatchId`, `WarehouseId`, `InventoryTransactionId`,
 *   `ReservationId`, `VehicleRefId`, `VehicleCustodyReference`, `ResponsibleCustodian`,
 *   `VanLoadPlanId`, `DriverAssignmentRefId`, `VehicleCapacitySpec`, `DispatchManifestId`
 * - P5: `PartyId`, `CustomerId`, `OutletId` (NO invented `EmployeeId`)
 * - P6: `SalesOrderId`, `InvoiceId`, `SalesReturnId`, `CreditNoteId`, `PaymentReceiptId`, `PaymentMethod`
 * - P7: `PackStagingWorkflowId`, `PackingPackageId`, `HandlingUnitId`, `HandoverRefId`, `WarehouseReturnSessionId`
 * - P8: `DELIVERY_LOCK_SUB_TIER` (`'5.75'`), `DeliveryRouteId`, `DeliveryTripId`, `DeliveryTripStopId`,
 *   `DeliveryAttemptId`, `PodRecordId`, `PodVerificationId`, `DriverReturnDeclarationId`,
 *   `WarehouseReturnHandoverId`, `ExpectedCollectionId`, `CollectionDeclarationId`,
 *   `DriverSettlementId`, `DeliveryOfflineOpId`
 *
 * STRICT NON-CLAIM BOUNDARIES:
 * - Zero DB tables, migrations, persistence adapters, APIs, UI, or posting logic.
 * - Preserves `DELIVERY_LOCK_SUB_TIER = '5.75'`, `WAREHOUSE_POSTING_DISABLED`, `NO_AI`,
 *   and existing `server/db/unitOfWork.ts` tiers 0..6 verbatim.
 * - `VAN_SALES_LOCK_SUB_TIER_PROPOSED = '5.85'` is documentation/planning metadata ONLY.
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
import {
  DELIVERY_LOCK_SUB_TIER,
  type CollectionDeclarationId,
  type DeliveryAttemptId,
  type DeliveryOfflineOpId,
  type DeliveryRouteId,
  type DeliveryTripId,
  type DeliveryTripStopId,
  type DriverReturnDeclarationId,
  type DriverSettlementId,
  type ExpectedCollectionId,
  type PodRecordId,
  type PodVerificationId,
  type WarehouseReturnHandoverId,
} from './deliveryContracts.ts';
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
  SalesReturnId,
} from './salesOrderContracts.ts';
import type { ActorId, ActorKind, PermissionCode, TenantId } from './security.ts';
import type { DispatchManifestId } from './transferContracts.ts';
import type {
  DriverAssignmentRefId,
  VanLoadPlanId,
  VehicleCapacitySpec,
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
// Version, Precision & Non-Invasive Lock Boundary Constants
// ---------------------------------------------------------------------------

export const VAN_SALES_CONTRACT_VERSION = 'p9.02.v1' as const;
export const VAN_SALES_QUANTITY_SCALE = QUANTITY_SCALE;
export const VAN_SALES_QUANTITY_DECIMALS = QUANTITY_DECIMALS;
export const VAN_SALES_MONEY_DECIMALS = MONEY_DECIMALS;
export const VAN_SALES_PAISA_PER_UNIT = PAISA_PER_UNIT;

/**
 * Preserved P8 lock sub-tier (`'5.75'`) — untouched.
 * Proposed P9 lock sub-tier (`'5.85'`) is documentation metadata ONLY and is NOT
 * registered in `server/db/unitOfWork.ts` in P9.02.
 */
export const VAN_SALES_PRESERVED_DELIVERY_LOCK_SUB_TIER = DELIVERY_LOCK_SUB_TIER;
export const VAN_SALES_LOCK_SUB_TIER_PROPOSED = '5.85' as const;

export const MAX_VAN_TEXT_LENGTH = 512 as const;
export const MAX_VAN_ROUTE_STOPS = 500 as const;
export const MAX_VAN_LOAD_LINES = 1_000 as const;
export const MAX_VAN_STOCK_LINES = 1_000 as const;
export const MAX_VAN_SALE_LINES = 500 as const;
export const MAX_VAN_RETURN_LINES = 500 as const;

// ---------------------------------------------------------------------------
// P9-Only Branded Identifiers (No Duplicate P3/P5/P6/P7/P8 IDs)
// ---------------------------------------------------------------------------

declare const vehicleReadinessCheckIdBrand: unique symbol;
declare const vanCrewAssignmentIdBrand: unique symbol;
declare const salesTerritoryIdBrand: unique symbol;
declare const routeVersionIdBrand: unique symbol;
declare const routeStopTemplateIdBrand: unique symbol;
declare const vanTripIdBrand: unique symbol;
declare const customerVisitIdBrand: unique symbol;
declare const vanLoadOrderIdBrand: unique symbol;
declare const vanLoadLineIdBrand: unique symbol;
declare const vanStockSnapshotIdBrand: unique symbol;
declare const vanStockCountLineIdBrand: unique symbol;
declare const vanSaleRequestIdBrand: unique symbol;
declare const vanSaleLineIdBrand: unique symbol;
declare const vanDeliveryLinkIdBrand: unique symbol;
declare const vanReturnRequestIdBrand: unique symbol;
declare const vanExpenseIdBrand: unique symbol;
declare const expenseEvidenceIdBrand: unique symbol;
declare const vanStockReconciliationIdBrand: unique symbol;
declare const vanCashReconciliationIdBrand: unique symbol;
declare const vanTripSettlementIdBrand: unique symbol;

export type VehicleReadinessCheckId = string & { readonly [vehicleReadinessCheckIdBrand]: true };
export type VanCrewAssignmentId = string & { readonly [vanCrewAssignmentIdBrand]: true };
export type SalesTerritoryId = string & { readonly [salesTerritoryIdBrand]: true };
export type RouteVersionId = string & { readonly [routeVersionIdBrand]: true };
export type RouteStopTemplateId = string & { readonly [routeStopTemplateIdBrand]: true };
export type VanTripId = string & { readonly [vanTripIdBrand]: true };
export type CustomerVisitId = string & { readonly [customerVisitIdBrand]: true };
export type VanLoadOrderId = string & { readonly [vanLoadOrderIdBrand]: true };
export type VanLoadLineId = string & { readonly [vanLoadLineIdBrand]: true };
export type VanStockSnapshotId = string & { readonly [vanStockSnapshotIdBrand]: true };
export type VanStockCountLineId = string & { readonly [vanStockCountLineIdBrand]: true };
export type VanSaleRequestId = string & { readonly [vanSaleRequestIdBrand]: true };
export type VanSaleLineId = string & { readonly [vanSaleLineIdBrand]: true };
export type VanDeliveryLinkId = string & { readonly [vanDeliveryLinkIdBrand]: true };
export type VanReturnRequestId = string & { readonly [vanReturnRequestIdBrand]: true };
export type VanExpenseId = string & { readonly [vanExpenseIdBrand]: true };
export type ExpenseEvidenceId = string & { readonly [expenseEvidenceIdBrand]: true };
export type VanStockReconciliationId = string & { readonly [vanStockReconciliationIdBrand]: true };
export type VanCashReconciliationId = string & { readonly [vanCashReconciliationIdBrand]: true };
export type VanTripSettlementId = string & { readonly [vanTripSettlementIdBrand]: true };

export const asVehicleReadinessCheckId = (v: string): VehicleReadinessCheckId => v as VehicleReadinessCheckId;
export const asVanCrewAssignmentId = (v: string): VanCrewAssignmentId => v as VanCrewAssignmentId;
export const asSalesTerritoryId = (v: string): SalesTerritoryId => v as SalesTerritoryId;
export const asRouteVersionId = (v: string): RouteVersionId => v as RouteVersionId;
export const asRouteStopTemplateId = (v: string): RouteStopTemplateId => v as RouteStopTemplateId;
export const asVanTripId = (v: string): VanTripId => v as VanTripId;
export const asCustomerVisitId = (v: string): CustomerVisitId => v as CustomerVisitId;
export const asVanLoadOrderId = (v: string): VanLoadOrderId => v as VanLoadOrderId;
export const asVanLoadLineId = (v: string): VanLoadLineId => v as VanLoadLineId;
export const asVanStockSnapshotId = (v: string): VanStockSnapshotId => v as VanStockSnapshotId;
export const asVanStockCountLineId = (v: string): VanStockCountLineId => v as VanStockCountLineId;
export const asVanSaleRequestId = (v: string): VanSaleRequestId => v as VanSaleRequestId;
export const asVanSaleLineId = (v: string): VanSaleLineId => v as VanSaleLineId;
export const asVanDeliveryLinkId = (v: string): VanDeliveryLinkId => v as VanDeliveryLinkId;
export const asVanReturnRequestId = (v: string): VanReturnRequestId => v as VanReturnRequestId;
export const asVanExpenseId = (v: string): VanExpenseId => v as VanExpenseId;
export const asExpenseEvidenceId = (v: string): ExpenseEvidenceId => v as ExpenseEvidenceId;
export const asVanStockReconciliationId = (v: string): VanStockReconciliationId => v as VanStockReconciliationId;
export const asVanCashReconciliationId = (v: string): VanCashReconciliationId => v as VanCashReconciliationId;
export const asVanTripSettlementId = (v: string): VanTripSettlementId => v as VanTripSettlementId;

// ---------------------------------------------------------------------------
// Authority Map, Non-Claims, Permissions, Open Decisions & Blockers
// ---------------------------------------------------------------------------

export type AdapterAvailabilityState = 'available' | 'unavailable' | 'unverified';

export const VAN_SALES_AUTHORITY_MAP = Object.freeze({
  soleStockAuthority: 'P3.3_StockLedgerService' as const,
  soleBatchAuthority: 'P3.4_BatchFefo' as const,
  soleReservationAuthority: 'P3.5_ReservationLifecycleService' as const,
  solePartyAuthority: 'P5_PartyIdentity' as const,
  soleSalesAndFinancialAuthority: 'P6_SalesOrderAndFinance' as const,
  solePaymentsAuthority: 'P6_Payments_And_AR_Unimplemented' as const,
  soleWarehouseOperationsAuthority: 'P7_WarehouseOperations' as const,
  soleDeliveryExecutionAuthority: 'P8_DeliverAndReturn' as const,
  vanSalesOrchestration: 'P9_VanSales' as const,
  preservedDeliveryLockSubTier: DELIVERY_LOCK_SUB_TIER,
  proposedVanSalesLockSubTier: VAN_SALES_LOCK_SUB_TIER_PROPOSED,
  warehousePostingFlag: 'WAREHOUSE_POSTING_DISABLED' as const,
});

export const VAN_SALES_NON_CLAIMS = Object.freeze({
  domainId: DomainId.CoreDistribution,
  aiAuthorityLevel: AiAuthorityLevel.None,
  ownsStockLedger: false as const,
  ownsReservations: false as const,
  ownsPartyIdentity: false as const,
  ownsEmployeeDirectory: false as const,
  hasCanonicalP5EmployeeId: false as const,
  ownsSalesPricingCreditOrInvoicing: false as const,
  ownsPaymentsOrKhataLedger: false as const,
  ownsWarehouseOperations: false as const,
  ownsDeliveryOrPodAuthority: false as const,
  enablesWarehousePosting: false as const,
  autoWritesOffVariance: false as const,
  isPersisted: false as const,
  realPostgresVerified: false as const,
  productionAuthVerified: false as const,
  liveObjectStorageVerified: false as const,
  durableOfflineQueueVerified: false as const,
  liveTelematicsGpsVerified: false as const,
  rbacMatrixRatified: false as const,
});

export const VAN_SALES_PROVISIONAL_PERMISSIONS = Object.freeze({
  FLEET_READ: `${DomainId.CoreDistribution}:van:fleet:read` as PermissionCode,
  FLEET_MANAGE: `${DomainId.CoreDistribution}:van:fleet:manage` as PermissionCode,
  FLEET_INSPECT: `${DomainId.CoreDistribution}:van:fleet:inspect` as PermissionCode,
  ASSIGNMENT_READ: `${DomainId.CoreDistribution}:van:assignment:read` as PermissionCode,
  ASSIGNMENT_PROPOSE: `${DomainId.CoreDistribution}:van:assignment:propose` as PermissionCode,
  ASSIGNMENT_APPROVE: `${DomainId.CoreDistribution}:van:assignment:approve` as PermissionCode,
  ROUTE_READ: `${DomainId.CoreDistribution}:van:route:read` as PermissionCode,
  ROUTE_PLAN: `${DomainId.CoreDistribution}:van:route:plan` as PermissionCode,
  ROUTE_APPROVE_REASSIGNMENT: `${DomainId.CoreDistribution}:van:route:approve_reassignment` as PermissionCode,
  TRIP_READ: `${DomainId.CoreDistribution}:van:trip:read` as PermissionCode,
  TRIP_PLAN: `${DomainId.CoreDistribution}:van:trip:plan` as PermissionCode,
  TRIP_EXECUTE: `${DomainId.CoreDistribution}:van:trip:execute` as PermissionCode,
  TRIP_CLOSE: `${DomainId.CoreDistribution}:van:trip:close` as PermissionCode,
  LOAD_PREPARE: `${DomainId.CoreDistribution}:van:load:prepare` as PermissionCode,
  LOAD_ISSUE: `${DomainId.CoreDistribution}:van:load:issue` as PermissionCode,
  LOAD_ACCEPT: `${DomainId.CoreDistribution}:van:load:accept` as PermissionCode,
  STOCK_READ: `${DomainId.CoreDistribution}:van:stock:read` as PermissionCode,
  STOCK_COUNT: `${DomainId.CoreDistribution}:van:stock:count` as PermissionCode,
  STOCK_VERIFY: `${DomainId.CoreDistribution}:van:stock:verify` as PermissionCode,
  SALE_CREATE: `${DomainId.CoreDistribution}:van:sale:create` as PermissionCode,
  SALE_READ: `${DomainId.CoreDistribution}:van:sale:read` as PermissionCode,
  SALE_OVERRIDE_REQUEST: `${DomainId.CoreDistribution}:van:sale:override_request` as PermissionCode,
  SALE_OVERRIDE_APPROVE: `${DomainId.CoreDistribution}:van:sale:override_approve` as PermissionCode,
  RETURN_CAPTURE: `${DomainId.CoreDistribution}:van:return:capture` as PermissionCode,
  RETURN_RECEIVE_HANDOVER: `${DomainId.CoreDistribution}:van:return:receive_handover` as PermissionCode,
  EXPENSE_SUBMIT: `${DomainId.CoreDistribution}:van:expense:submit` as PermissionCode,
  EXPENSE_APPROVE: `${DomainId.CoreDistribution}:van:expense:approve` as PermissionCode,
  RECON_STOCK_RUN: `${DomainId.CoreDistribution}:van:recon:stock:run` as PermissionCode,
  RECON_STOCK_REVIEW: `${DomainId.CoreDistribution}:van:recon:stock:review` as PermissionCode,
  RECON_CASH_RUN: `${DomainId.CoreDistribution}:van:recon:cash:run` as PermissionCode,
  RECON_CASH_COUNT: `${DomainId.CoreDistribution}:van:recon:cash:count` as PermissionCode,
  SETTLEMENT_PREPARE: `${DomainId.CoreDistribution}:van:settlement:prepare` as PermissionCode,
  SETTLEMENT_APPROVE: `${DomainId.CoreDistribution}:van:settlement:approve` as PermissionCode,
  ANALYTICS_READ: `${DomainId.OperationalIntelligence}:van:analytics:read` as PermissionCode,
});

export const UNRESOLVED_VAN_SALES_POLICY_DECISIONS = Object.freeze([
  'P9-OD-01_cash_vs_credit_van_sales',
  'P9-OD-02_multiple_salesmen_per_vehicle',
  'P9-OD-03_multiple_trips_per_vehicle_per_day',
  'P9-OD-04_route_reassignment_authority',
  'P9-OD-05_customer_return_acceptance_policy',
  'P9-OD-06_vehicle_expense_and_fuel_approval_limits',
  'P9-OD-07_damaged_and_expired_stock_disposition',
  'P9-OD-08_credit_override_authority',
  'P9-OD-09_gps_tracking_and_privacy_policy',
  'P9-OD-10_offline_sales_acceptance_limits',
  'P9-OD-11_van_to_van_transfers',
] as const);

export const VAN_SALES_OPEN_BLOCKERS = Object.freeze([
  'IR-01_postgresql_foundation_blocked',
  'RC-DB-01_no_live_postgresql_driver_or_schema',
  'P3_5_HIGH_01_disjoint_stock_and_reservation_transactions',
  'WAREHOUSE_POSTING_DISABLED',
  'MW_GAP_10_unwired_server_auth_and_warehouse_access_resolver',
  'RC-IDEM-01_no_cross_process_durable_idempotency_table',
  'NO_PERSISTED_AUDIT_SINK',
  'NO_DURABLE_APPROVAL_STORE',
  'NO_P6_PAYMENT_RECEIPT_POSTING_SERVICE',
  'NO_LIVE_EMPLOYEE_DIRECTORY',
  'NO_OBJECT_STORAGE_FOR_POD_EVIDENCE',
  'NO_DURABLE_OFFLINE_QUEUE',
  'NO_TELEMATICS_GPS_PROVIDER',
  'P8.19-F04_cash_variance_sign_adapter',
  'NO_GIT_REPO',
] as const);

// ---------------------------------------------------------------------------
// Stable Validation Error Codes
// ---------------------------------------------------------------------------

export enum VanSalesErrorCode {
  MalformedInput = 'VAN_MALFORMED_INPUT',
  HostileInput = 'VAN_HOSTILE_INPUT',
  CrossTenantReference = 'VAN_CROSS_TENANT_REFERENCE',
  InvalidIdentifier = 'VAN_INVALID_IDENTIFIER',
  InvalidTimestamp = 'VAN_INVALID_TIMESTAMP',
  InvalidDate = 'VAN_INVALID_DATE',
  InvalidQuantity = 'VAN_INVALID_QUANTITY',
  InvalidMoney = 'VAN_INVALID_MONEY',
  InvalidCurrency = 'VAN_INVALID_CURRENCY',
  InvalidStatus = 'VAN_INVALID_STATUS',
  InvalidTransition = 'VAN_INVALID_TRANSITION',
  TerminalStateLocked = 'VAN_TERMINAL_STATE_LOCKED',
  InvalidVersion = 'VAN_INVALID_VERSION',
  DuplicateIdentifier = 'VAN_DUPLICATE_IDENTIFIER',
  DuplicateOperationId = 'VAN_DUPLICATE_OPERATION_ID',
  AssignmentConflict = 'VAN_ASSIGNMENT_CONFLICT',
  ActiveTripConflict = 'VAN_ACTIVE_TRIP_CONFLICT',
  VehicleAsCustodianForbidden = 'VAN_VEHICLE_AS_CUSTODIAN_FORBIDDEN',
  AiActorForbidden = 'VAN_AI_ACTOR_FORBIDDEN',
  SodViolation = 'VAN_SOD_VIOLATION',
  ReadinessBlocked = 'VAN_READINESS_BLOCKED',
  MissingStockVerification = 'VAN_MISSING_STOCK_VERIFICATION',
  UntracedStockDelta = 'VAN_UNTRACED_STOCK_DELTA',
  ConditionBucketViolation = 'VAN_CONDITION_BUCKET_VIOLATION',
  BatchExpiryInvalid = 'VAN_BATCH_EXPIRY_INVALID',
  StockExceeded = 'VAN_STOCK_EXCEEDED',
  ExpiredOrNonSellableSaleBlocked = 'VAN_NON_SELLABLE_SALE_BLOCKED',
  MissingEvidence = 'VAN_MISSING_EVIDENCE',
  DeliveryQuantityMismatch = 'VAN_DELIVERY_QUANTITY_MISMATCH',
  AuthorityBoundaryViolation = 'VAN_AUTHORITY_BOUNDARY_VIOLATION',
  SensitiveCredentialForbidden = 'VAN_SENSITIVE_CREDENTIAL_FORBIDDEN',
  CashReceiptAuthorityViolation = 'VAN_CASH_RECEIPT_AUTHORITY_VIOLATION',
  VarianceSignViolation = 'VAN_VARIANCE_SIGN_VIOLATION',
  ReconciliationIncomplete = 'VAN_RECONCILIATION_INCOMPLETE',
  UnresolvedVarianceBlocksSettlement = 'VAN_UNRESOLVED_VARIANCE_BLOCKS_SETTLEMENT',
  PolicyUnresolved = 'VAN_POLICY_UNRESOLVED',
  AdapterUnavailable = 'VAN_ADAPTER_UNAVAILABLE',
  OfflineAuthorityViolation = 'VAN_OFFLINE_AUTHORITY_VIOLATION',
  PostingFlagViolation = 'VAN_POSTING_FLAG_VIOLATION',
}

// ---------------------------------------------------------------------------
// Closed Status Unions (All 14 Lifecycles) & Disjoint Stock Condition Buckets
// ---------------------------------------------------------------------------

export type VanVehicleStatus = 'draft' | 'active' | 'maintenance' | 'retired';
export type VehicleReadinessStatus = 'pending' | 'passed' | 'failed_blocked' | 'expired';
export type VanCrewRole = 'driver' | 'salesman' | 'helper';
export type VanCrewAssignmentStatus = 'proposed' | 'active' | 'completed' | 'superseded' | 'revoked';
export type VanRouteStatus = 'draft' | 'active' | 'superseded' | 'archived';

export type VanTripStatus =
  | 'draft'
  | 'planned'
  | 'assigned'
  | 'loading'
  | 'stock_verified'
  | 'dispatched'
  | 'in_progress'
  | 'returning'
  | 'reconciling'
  | 'settled_closed'
  | 'cancelled_pre_dispatch';

export type CustomerVisitStatus =
  | 'planned'
  | 'arrived'
  | 'completed_sale'
  | 'completed_delivery'
  | 'completed_collection'
  | 'completed_no_sale'
  | 'skipped'
  | 'cancelled';

export type VanLoadOrderStatus =
  | 'draft'
  | 'requested_from_warehouse'
  | 'staged_by_p7'
  | 'counting'
  | 'handed_over'
  | 'partial_exception'
  | 'cancelled_pre_handover';

export type VanStockSnapshotPhase = 'opening' | 'mid_trip' | 'closing';
export type VanStockVerificationStatus =
  | 'draft'
  | 'counted_by_crew'
  | 'independently_verified'
  | 'discrepancy_flagged'
  | 'unverified_unavailable';

export type VanStockConditionBucket =
  | 'sellable'
  | 'customer_returned_uninspected'
  | 'damaged'
  | 'expired'
  | 'quarantine';

export type VanSaleMode = 'cash' | 'credit';
export type VanSaleRequestStatus =
  | 'draft'
  | 'offline_queued_unvalidated'
  | 'pending_p6_validation'
  | 'validated_pending_posting'
  | 'rejected_by_p6'
  | 'accepted_by_p6'
  | 'cancelled_pre_submission';

export type VanDeliveryLinkStatus = 'linked' | 'pending_pod' | 'verified_by_p8' | 'exception_open';
export type VanCollectionStatus = 'declared' | 'pending_verification' | 'verified' | 'discrepancy' | 'rejected';

export type VanReturnRequestStatus =
  | 'requested'
  | 'collected_on_van_uninspected'
  | 'declared_for_unload'
  | 'handed_over_to_p7_uninspected'
  | 'pending_disposition'
  | 'rejected_at_field';

export type VanExpenseCategory = 'fuel' | 'toll' | 'parking' | 'repair_minor' | 'allowance' | 'other';
export type VanExpenseStatus =
  | 'draft'
  | 'submitted'
  | 'pending_approval'
  | 'approved_for_settlement'
  | 'rejected'
  | 'disputed';

export type VanStockReconciliationStatus = 'incomplete' | 'unresolved_discrepancies' | 'balanced';
export type VanCashReconciliationStatus =
  | 'incomplete'
  | 'pending_cashier_count'
  | 'unresolved_variance'
  | 'balanced_pending_p6_posting'
  | 'escalated';

export type VanTripSettlementStatus =
  | 'draft'
  | 'pending_review'
  | 'approved_pending_external_postings'
  | 'variance_escalated'
  | 'closed_reconciled'
  | 'closed_with_approved_escalation';

export type VanAnalyticsFreshness = 'fresh' | 'stale' | 'partial' | 'conflicting' | 'unavailable';
export type LocationEvidenceTag = 'unavailable' | 'unverified_client_evidence';
export type ReconciliationClassification =
  | 'balanced_evidence'
  | 'incomplete'
  | 'shortage_unresolved'
  | 'overage_unresolved'
  | 'disputed_pending_review'
  | 'balanced_pending_external_posting';

export type VanLifecycleDomain =
  | 'vehicle_readiness'
  | 'crew_assignment'
  | 'route'
  | 'trip'
  | 'load_order'
  | 'stock_verification'
  | 'customer_visit'
  | 'van_sale'
  | 'delivery_link'
  | 'collection'
  | 'customer_return'
  | 'vehicle_expense'
  | 'stock_reconciliation'
  | 'cash_reconciliation'
  | 'trip_settlement';

// ---------------------------------------------------------------------------
// 1. Vehicle Registry Contracts (Context 1: p9.fleet)
// ---------------------------------------------------------------------------

export interface VanVehicleProfile {
  readonly contractVersion: typeof VAN_SALES_CONTRACT_VERSION;
  readonly tenantId: TenantId;
  readonly vehicleRef: VehicleCustodyReference;
  readonly registrationNumber: string;
  readonly vehicleClass: string;
  readonly homeWarehouseId: WarehouseId;
  readonly capacitySpec: VehicleCapacitySpec;
  readonly status: VanVehicleStatus;
  readonly activeReadinessCheckId: VehicleReadinessCheckId | null;
  readonly version: number;
  readonly isLiveVehicleRegistryBacked: false;
}

// ---------------------------------------------------------------------------
// 2 & 3. Vehicle & Crew Assignment Contracts (Context 2: p9.assignment)
// ---------------------------------------------------------------------------

export interface VanCrewAssignment {
  readonly contractVersion: typeof VAN_SALES_CONTRACT_VERSION;
  readonly assignmentId: VanCrewAssignmentId;
  readonly linkedDriverAssignmentRefId: DriverAssignmentRefId | null;
  readonly tenantId: TenantId;
  readonly vehicleRefId: VehicleRefId;
  readonly vanTripId: VanTripId | null;
  readonly crewRole: VanCrewRole;
  readonly isPrimaryCustodian: boolean;
  readonly actorId: ActorId;
  readonly actorKind: Exclude<ActorKind, ActorKind.AiAgent>;
  readonly custodianRef: ResponsibleCustodian;
  readonly externalHrRef: string | null;
  readonly validFromUtc: string;
  readonly validUntilUtc: string;
  readonly status: VanCrewAssignmentStatus;
  readonly assignedByActorId: ActorId;
  readonly approvedByActorId: ActorId | null;
  readonly supersedesAssignmentId: VanCrewAssignmentId | null;
  readonly version: number;
  readonly hasCanonicalP5EmployeeId: false;
  readonly isLiveHrVerified: false;
}

// ---------------------------------------------------------------------------
// 4. Route & Territory Contracts (Context 3: p9.route)
// ---------------------------------------------------------------------------

export interface SalesTerritory {
  readonly contractVersion: typeof VAN_SALES_CONTRACT_VERSION;
  readonly territoryId: SalesTerritoryId;
  readonly tenantId: TenantId;
  readonly territoryCode: string;
  readonly labelEn: string;
  readonly labelUr: string | null;
  readonly warehouseId: WarehouseId;
  readonly status: VanRouteStatus;
  readonly version: number;
}

export interface RouteStopTemplate {
  readonly stopTemplateId: RouteStopTemplateId;
  readonly tenantId: TenantId;
  readonly sequenceNumber: number;
  readonly partyId: PartyId;
  readonly customerId: CustomerId;
  readonly outletId: OutletId;
  readonly visitPurposeHint: string | null;
}

export interface VanRouteTemplate {
  readonly contractVersion: typeof VAN_SALES_CONTRACT_VERSION;
  readonly routeVersionId: RouteVersionId;
  readonly deliveryRouteId: DeliveryRouteId;
  readonly territoryId: SalesTerritoryId;
  readonly tenantId: TenantId;
  readonly routeCode: string;
  readonly versionNumber: number;
  readonly status: VanRouteStatus;
  readonly supersedesRouteVersionId: RouteVersionId | null;
  readonly stops: readonly RouteStopTemplate[];
}

// ---------------------------------------------------------------------------
// 5. Trip Lifecycle Contracts (Context 4: p9.trip)
// ---------------------------------------------------------------------------

export interface VanTrip {
  readonly contractVersion: typeof VAN_SALES_CONTRACT_VERSION;
  readonly vanTripId: VanTripId;
  readonly tenantId: TenantId;
  readonly warehouseId: WarehouseId;
  readonly vehicleRefId: VehicleRefId;
  readonly routeVersionId: RouteVersionId | null;
  readonly primaryAssignmentId: VanCrewAssignmentId | null;
  readonly linkedDeliveryTripId: DeliveryTripId | null;
  readonly plannedDateIso: string;
  readonly windowStartUtc: string;
  readonly windowEndUtc: string;
  readonly status: VanTripStatus;
  readonly version: number;
  readonly readinessCheckPassed: boolean;
  readonly openingStockVerified: boolean;
  readonly closingStockVerified: boolean;
  readonly settlementClosed: boolean;
  readonly createdByActorId: ActorId;
  readonly closedByActorId: ActorId | null;
  readonly dispatchedAtUtc: string | null;
  readonly closedAtUtc: string | null;
  readonly stockStatusImplied: false;
}

// ---------------------------------------------------------------------------
// 6. Vehicle Readiness Contracts (Context 1: p9.fleet)
// ---------------------------------------------------------------------------

export interface VehicleReadinessCheck {
  readonly contractVersion: typeof VAN_SALES_CONTRACT_VERSION;
  readonly readinessCheckId: VehicleReadinessCheckId;
  readonly tenantId: TenantId;
  readonly vehicleRefId: VehicleRefId;
  readonly inspectorActorId: ActorId;
  readonly inspectorActorKind: Exclude<ActorKind, ActorKind.AiAgent>;
  readonly overrideApproverActorId: ActorId | null;
  readonly checklistVersion: string;
  readonly status: VehicleReadinessStatus;
  readonly odometerKmInt: number | null;
  readonly evidenceRef: string | null;
  readonly checkedAtUtc: string;
  readonly expiresAtUtc: string;
}

// ---------------------------------------------------------------------------
// 7. Warehouse Loading Request Contracts (Context 5: p9.loading)
// ---------------------------------------------------------------------------

export interface VanLoadLine {
  readonly loadLineId: VanLoadLineId;
  readonly tenantId: TenantId;
  readonly productId: ProductId;
  readonly unitId: UnitId;
  readonly batchId: BatchId | null;
  readonly expiryDateIso: string | null;
  readonly requestedQty: ScaledQuantity;
  readonly loadedQty: ScaledQuantity;
  readonly ledgerMovementRefId: InventoryTransactionId | null;
}

export interface VanLoadOrder {
  readonly contractVersion: typeof VAN_SALES_CONTRACT_VERSION;
  readonly loadOrderId: VanLoadOrderId;
  readonly operationId: string;
  readonly tenantId: TenantId;
  readonly vanTripId: VanTripId;
  readonly warehouseId: WarehouseId;
  readonly vanLoadPlanId: VanLoadPlanId | null;
  readonly manifestId: DispatchManifestId | null;
  readonly handoverRefId: HandoverRefId | null;
  readonly packStagingId: PackStagingWorkflowId | null;
  readonly packageId: PackingPackageId | null;
  readonly handlingUnitId: HandlingUnitId | null;
  readonly reservationId: ReservationId | null;
  readonly status: VanLoadOrderStatus;
  readonly issuerActorId: ActorId;
  readonly receiverActorId: ActorId;
  readonly lines: readonly VanLoadLine[];
  readonly version: number;
  readonly handedOverAtUtc: string | null;
  readonly impliesStockIssued: false;
  readonly enablesWarehousePosting: false;
}

// ---------------------------------------------------------------------------
// 8. Van Stock Verification Contracts (Context 6: p9.van_stock)
// ---------------------------------------------------------------------------

export interface VanStockCountLine {
  readonly countLineId: VanStockCountLineId;
  readonly tenantId: TenantId;
  readonly productId: ProductId;
  readonly unitId: UnitId;
  readonly batchId: BatchId | null;
  readonly expiryDateIso: string | null;
  readonly conditionBucket: VanStockConditionBucket;
  readonly expectedQty: ScaledQuantity | null;
  readonly countedQty: ScaledQuantity | null;
  readonly sourceRefs: readonly string[];
}

export interface VanStockSnapshot {
  readonly contractVersion: typeof VAN_SALES_CONTRACT_VERSION;
  readonly snapshotId: VanStockSnapshotId;
  readonly tenantId: TenantId;
  readonly vanTripId: VanTripId;
  readonly snapshotPhase: VanStockSnapshotPhase;
  readonly status: VanStockVerificationStatus;
  readonly countedByActorId: ActorId;
  readonly verifierActorId: ActorId | null;
  readonly sourceFreshness: VanAnalyticsFreshness;
  readonly capturedAtUtc: string;
  readonly lines: readonly VanStockCountLine[];
  readonly isAuthoritativeStockLedger: false;
}

// ---------------------------------------------------------------------------
// 9. Customer Visit Contracts (Context 4: p9.trip)
// ---------------------------------------------------------------------------

export interface CustomerVisit {
  readonly contractVersion: typeof VAN_SALES_CONTRACT_VERSION;
  readonly customerVisitId: CustomerVisitId;
  readonly operationId: string;
  readonly tenantId: TenantId;
  readonly vanTripId: VanTripId;
  readonly sequenceNumber: number;
  readonly partyId: PartyId;
  readonly customerId: CustomerId;
  readonly outletId: OutletId;
  readonly isPlanned: boolean;
  readonly status: CustomerVisitStatus;
  readonly arrivedAtUtc: string | null;
  readonly departedAtUtc: string | null;
  readonly locationEvidenceTag: LocationEvidenceTag;
  readonly skipReasonCode: string | null;
  readonly version: number;
}

// ---------------------------------------------------------------------------
// 10. Van Sales Operation Contracts (Context 7: p9.sales)
// ---------------------------------------------------------------------------

export interface VanSaleLine {
  readonly saleLineId: VanSaleLineId;
  readonly tenantId: TenantId;
  readonly productId: ProductId;
  readonly unitId: UnitId;
  readonly batchId: BatchId | null;
  readonly expiryDateIso: string | null;
  readonly conditionBucket: VanStockConditionBucket;
  readonly quantity: ScaledQuantity;
  readonly quotedUnitPricePaisa: PaisaAmount;
}

export interface VanSaleRequest {
  readonly contractVersion: typeof VAN_SALES_CONTRACT_VERSION;
  readonly vanSaleRequestId: VanSaleRequestId;
  readonly operationId: string;
  readonly offlineOperationId: DeliveryOfflineOpId | null;
  readonly tenantId: TenantId;
  readonly vanTripId: VanTripId;
  readonly customerVisitId: CustomerVisitId;
  readonly partyId: PartyId;
  readonly customerId: CustomerId;
  readonly outletId: OutletId;
  readonly saleMode: VanSaleMode;
  readonly currency: SupportedCostCurrency;
  readonly requestedTotalPaisa: PaisaAmount;
  readonly salesmanActorId: ActorId;
  readonly creditOverrideApproverActorId: ActorId | null;
  readonly linkedSalesOrderId: SalesOrderId | null;
  readonly linkedInvoiceId: InvoiceId | null;
  readonly status: VanSaleRequestStatus;
  readonly lines: readonly VanSaleLine[];
  readonly version: number;
  readonly isP6Validated: boolean;
  readonly isInvoiceFinalized: false;
  readonly partyOnHold: boolean;
}

// ---------------------------------------------------------------------------
// 11. Delivery Confirmation Contracts (Context 8: p9.delivery)
// ---------------------------------------------------------------------------

export interface VanDeliveryLink {
  readonly contractVersion: typeof VAN_SALES_CONTRACT_VERSION;
  readonly deliveryLinkId: VanDeliveryLinkId;
  readonly operationId: string;
  readonly tenantId: TenantId;
  readonly vanTripId: VanTripId;
  readonly customerVisitId: CustomerVisitId;
  readonly vanSaleRequestId: VanSaleRequestId | null;
  readonly deliveryTripId: DeliveryTripId;
  readonly deliveryTripStopId: DeliveryTripStopId;
  readonly deliveryAttemptId: DeliveryAttemptId | null;
  readonly podRecordId: PodRecordId | null;
  readonly podVerificationId: PodVerificationId | null;
  readonly expectedQty: ScaledQuantity;
  readonly deliveredQty: ScaledQuantity;
  readonly nonDeliveredQty: ScaledQuantity;
  readonly podCapturedByActorId: ActorId | null;
  readonly podVerifierActorId: ActorId | null;
  readonly status: VanDeliveryLinkStatus;
  readonly stockStatusImplied: false;
  readonly liveObjectStorageVerified: false;
}

// ---------------------------------------------------------------------------
// 12. Collection Declaration Contracts (Context 9: p9.collection)
// ---------------------------------------------------------------------------

export interface VanCollectionEvidence {
  readonly contractVersion: typeof VAN_SALES_CONTRACT_VERSION;
  readonly operationId: string;
  readonly tenantId: TenantId;
  readonly vanTripId: VanTripId;
  readonly customerVisitId: CustomerVisitId;
  readonly expectedCollectionId: ExpectedCollectionId;
  readonly declarationId: CollectionDeclarationId;
  readonly settlementId: DriverSettlementId | null;
  readonly linkedSalesOrderId: SalesOrderId | null;
  readonly linkedInvoiceId: InvoiceId | null;
  readonly paymentMethod: PaymentMethod;
  readonly currency: SupportedCostCurrency;
  readonly expectedAmountPaisa: PaisaAmount;
  readonly declaredAmountPaisa: PaisaAmount;
  readonly handedOverAmountPaisa: PaisaAmount | null;
  readonly verifiedAmountPaisa: PaisaAmount | null;
  readonly acceptedByP6AmountPaisa: PaisaAmount | null;
  readonly postedAmountPaisa: PaisaAmount | null;
  readonly collectorActorId: ActorId;
  readonly verifierActorId: ActorId | null;
  readonly instrumentRef: string | null;
  readonly evidenceRef: string | null;
  readonly linkedPaymentReceiptRefId: PaymentReceiptId | null;
  readonly status: VanCollectionStatus;
  readonly declaredAtUtc: string;
  readonly isAuthoritativeReceipt: false;
  readonly postsCustomerLedger: false;
  readonly isClearedFunds: false;
}

// ---------------------------------------------------------------------------
// 13. Customer Return Request Contracts (Context 10: p9.returns)
// ---------------------------------------------------------------------------

export interface VanReturnLine {
  readonly tenantId: TenantId;
  readonly productId: ProductId;
  readonly unitId: UnitId;
  readonly batchId: BatchId | null;
  readonly expiryDateIso: string | null;
  readonly conditionBucket: VanStockConditionBucket;
  readonly requestedQty: ScaledQuantity;
}

export interface VanReturnRequest {
  readonly contractVersion: typeof VAN_SALES_CONTRACT_VERSION;
  readonly returnRequestId: VanReturnRequestId;
  readonly operationId: string;
  readonly tenantId: TenantId;
  readonly vanTripId: VanTripId;
  readonly customerVisitId: CustomerVisitId;
  readonly customerId: CustomerId;
  readonly outletId: OutletId;
  readonly returnReason: string;
  readonly evidenceRef: string | null;
  readonly driverReturnDeclarationId: DriverReturnDeclarationId | null;
  readonly warehouseReturnHandoverId: WarehouseReturnHandoverId | null;
  readonly p7ReturnSessionId: WarehouseReturnSessionId | null;
  readonly p6SalesReturnId: SalesReturnId | null;
  readonly p6CreditNoteId: CreditNoteId | null;
  readonly capturedByActorId: ActorId;
  readonly warehouseReceiverActorId: ActorId | null;
  readonly status: VanReturnRequestStatus;
  readonly lines: readonly VanReturnLine[];
  readonly version: number;
  readonly isWarehouseVerified: false;
  readonly isCommercialReturn: false;
  readonly makesStockPickable: false;
}

// ---------------------------------------------------------------------------
// 14. Vehicle Expense Declaration Contracts (Context 11: p9.expense)
// ---------------------------------------------------------------------------

export interface VanExpenseClaim {
  readonly contractVersion: typeof VAN_SALES_CONTRACT_VERSION;
  readonly expenseId: VanExpenseId;
  readonly evidenceId: ExpenseEvidenceId | null;
  readonly operationId: string;
  readonly tenantId: TenantId;
  readonly vanTripId: VanTripId;
  readonly vehicleRefId: VehicleRefId;
  readonly submitterActorId: ActorId;
  readonly approverActorId: ActorId | null;
  readonly category: VanExpenseCategory;
  readonly currency: SupportedCostCurrency;
  readonly amountPaisa: PaisaAmount;
  readonly receiptRef: string | null;
  readonly receiptDigestSha256: string | null;
  readonly deductFromCashRequested: boolean;
  readonly policyAllowsCashNetting: boolean;
  readonly status: VanExpenseStatus;
  readonly submittedAtUtc: string;
  readonly version: number;
  readonly postsApOrGl: false;
}

// ---------------------------------------------------------------------------
// 15. Stock & Cash Reconciliation Contracts (Contexts 12 & 13)
// ---------------------------------------------------------------------------

export interface VanStockReconciliationLine {
  readonly tenantId: TenantId;
  readonly productId: ProductId;
  readonly unitId: UnitId;
  readonly batchId: BatchId | null;
  readonly conditionBucket: VanStockConditionBucket;
  readonly openingVerifiedQty: ScaledQuantity | null;
  readonly loadedHandedOverQty: ScaledQuantity;
  readonly supplementalLoadedQty: ScaledQuantity;
  readonly customerReturnsCollectedQty: ScaledQuantity;
  readonly deliveredConfirmedQty: ScaledQuantity;
  readonly closingPhysicalCountQty: ScaledQuantity | null;
  readonly warehouseReturnReceivedQty: ScaledQuantity | null;
  readonly expectedOnVanQty: ScaledQuantity | null;
  readonly accountedClosingQty: ScaledQuantity | null;
  readonly stockVarianceQty: ScaledQuantity | null;
}

export interface VanStockReconciliation {
  readonly contractVersion: typeof VAN_SALES_CONTRACT_VERSION;
  readonly reconciliationId: VanStockReconciliationId;
  readonly tenantId: TenantId;
  readonly vanTripId: VanTripId;
  readonly runNumber: number;
  readonly status: VanStockReconciliationStatus;
  readonly classification: ReconciliationClassification;
  readonly reviewerActorId: ActorId | null;
  readonly crewActorIds: readonly ActorId[];
  readonly openExceptionCount: number;
  readonly lines: readonly VanStockReconciliationLine[];
  readonly evaluatedAtUtc: string;
  readonly derivesAuthoritativeStockBalances: false;
}

export interface VanCashReconciliation {
  readonly contractVersion: typeof VAN_SALES_CONTRACT_VERSION;
  readonly reconciliationId: VanCashReconciliationId;
  readonly tenantId: TenantId;
  readonly vanTripId: VanTripId;
  readonly runNumber: number;
  readonly currency: SupportedCostCurrency;
  readonly expectedCashVanSalesPaisa: PaisaAmount;
  readonly expectedCodDeliveriesPaisa: PaisaAmount;
  readonly expectedPriorInvoiceCashPaisa: PaisaAmount;
  readonly totalExpectedCashPaisa: PaisaAmount;
  readonly declaredCashPaisa: PaisaAmount | null;
  readonly verifiedCashPaisa: PaisaAmount | null;
  readonly approvedCashExpenseDeductionPaisa: PaisaAmount;
  readonly declarationVsCountVariancePaisa: PaisaAmount | null;
  readonly expectedVsDepositVariancePaisa: PaisaAmount | null;
  readonly nonCashDeclaredPaisa: PaisaAmount;
  readonly nonCashIsClearedFunds: false;
  readonly postedAmountPaisa: PaisaAmount | null;
  readonly status: VanCashReconciliationStatus;
  readonly classification: ReconciliationClassification;
  readonly cashierActorId: ActorId | null;
  readonly crewActorIds: readonly ActorId[];
  readonly evaluatedAtUtc: string;
  readonly derivesAuthoritativeArBalances: false;
}

// ---------------------------------------------------------------------------
// 16. Trip Settlement & Analytics Read-Model Ref (Contexts 14 & 15)
// ---------------------------------------------------------------------------

export interface SettlementGateChecklist {
  readonly readinessVerified: boolean;
  readonly openingStockVerified: boolean;
  readonly closingStockVerified: boolean;
  readonly returnHandoverVerified: boolean;
  readonly stockReconciliationBalanced: boolean;
  readonly cashReconciliationBalanced: boolean;
  readonly openExceptionCount: number;
  readonly hasAmbiguousHandover: boolean;
}

export interface VanTripSettlement {
  readonly contractVersion: typeof VAN_SALES_CONTRACT_VERSION;
  readonly settlementId: VanTripSettlementId;
  readonly tenantId: TenantId;
  readonly vanTripId: VanTripId;
  readonly stockReconciliationId: VanStockReconciliationId;
  readonly cashReconciliationId: VanCashReconciliationId;
  readonly linkedDriverSettlementId: DriverSettlementId | null;
  readonly checklist: SettlementGateChecklist;
  readonly status: VanTripSettlementStatus;
  readonly preparedByActorId: ActorId;
  readonly approvedByActorId: ActorId | null;
  readonly crewActorIds: readonly ActorId[];
  readonly cashierActorId: ActorId | null;
  readonly hasUnresolvedVariances: boolean;
  readonly varianceEscalationReason: string | null;
  readonly closedAtUtc: string | null;
  readonly version: number;
  readonly externalPostingsConfirmed: false;
  readonly erasesUnresolvedVariance: false;
}

/** Minimal read-only analytics envelope reference for Context 15 (advisory_only). */
export interface VanSalesAnalyticsSnapshotRef {
  readonly contractVersion: typeof VAN_SALES_CONTRACT_VERSION;
  readonly tenantId: TenantId;
  readonly asOfUtc: string;
  readonly freshness: VanAnalyticsFreshness;
  readonly aiAuthorityLevel: AiAuthorityLevel.AdvisoryOnly;
  readonly canMutateOperationalState: false;
  readonly liveTelematicsAvailable: false;
}
