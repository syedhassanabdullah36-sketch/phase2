/**
 * P7.12 — Bin Transfers, Inter-Warehouse Transfers & In-Transit Control Contracts.
 *
 * Pure, DB-agnostic, isomorphic contracts reusing canonical P3.2, P3.3, P3.4,
 * P3.5, P4/P6 transfer & warehouse identities, and P7.03–P7.11 foundations
 * without creating any competing stock ledger, reservation authority, or
 * sales/fulfilment demand authority.
 *
 * STRICT AUTHORITY & NON-CLAIM BOUNDARIES:
 * - P3.3 `StockLedgerService` remains SOLE stock ledger and movement authority.
 * - P3.5 `ReservationLifecycleService` remains SOLE reservation authority.
 * - P6 Sales & Order Management remains SOLE sales/fulfilment demand authority.
 * - P7 owns transfer workflow and location metadata ONLY.
 * - In-transit stock is NEVER double-counted into source available, destination
 *   available, or available-to-promise (ATP) projections.
 * - Partial receipts and discrepancies NEVER silently adjust or post inventory.
 * - Uncertain/ambiguous commits MUST be reconciled — NEVER blindly retried.
 * - `WAREHOUSE_POSTING_DISABLED` remains strictly unchanged.
 *
 * Deep-import only; `src/shared/index.ts` is intentionally NOT modified.
 */

import type { BatchId, BatchLifecycleStatus } from './batchInventory.ts';
import type { ProductId } from './catalogue.ts';
import type { PackagingId, UnitId } from './catalogueTaxonomy.ts';
import { AiAuthorityLevel, DomainId, QUANTITY_SCALE } from './constants.ts';
import type { ActorId, AuthPrincipal, TenantContext, TenantId } from './security.ts';
import type { WarehouseAccessGrant } from './securityTenantIsolationContracts.ts';
import type {
  TransferDiscrepancyId,
  TransferId,
  TransferLineId,
  TransferReceiptId,
} from './transferContracts.ts';
import type { WarehouseId } from './warehouse.ts';
import type { WarehouseLocationId, WarehouseLocationRecord } from './warehouseLocationContracts.ts';
import {
  WAREHOUSE_AUTHORITY_MAP,
  type WarehouseReliabilityBlocker,
} from './warehouseReliabilityContracts.ts';
import type { HandlingUnitId, HandlingUnitStatus } from './warehouseStockDimensions.ts';
import type { TransferWorkflowStatus } from './warehouseWorkflowContracts.ts';

export const WAREHOUSE_TRANSFER_GOV_CONTRACT_VERSION = 'p7.12.v1' as const;
export const WAREHOUSE_TRANSFER_GOV_QUANTITY_SCALE = QUANTITY_SCALE;
export const MAX_TRANSFER_LINES = 500 as const;
export const MAX_TRANSFER_DISCREPANCIES = 200 as const;
export const MAX_TRANSFER_REASON_LENGTH = 512 as const;

// ---------------------------------------------------------------------------
// Branded Identifier for Internal Same-Warehouse Bin Transfers
// ---------------------------------------------------------------------------

declare const binTransferIdBrand: unique symbol;

export type BinTransferId = string & { readonly [binTransferIdBrand]: true };

export function asBinTransferId(value: string): BinTransferId {
  return value as BinTransferId;
}

// ---------------------------------------------------------------------------
// Explicit Non-Claims & Preserved Unresolved Policies
// ---------------------------------------------------------------------------

export const WAREHOUSE_TRANSFER_GOV_NON_CLAIMS = Object.freeze({
  domainId: DomainId.CoreDistribution,
  aiAuthorityLevel: AiAuthorityLevel.None,
  ownsStockQuantities: false as const,
  isInventoryLedger: false as const,
  isReservationAuthority: false as const,
  isSalesDemandAuthority: false as const,
  doubleCountsInTransitStock: false as const,
  inTransitCountsAsSourceAvailable: false as const,
  inTransitCountsAsDestinationAvailable: false as const,
  inTransitCountsAsAtp: false as const,
  silentlyAdjustsInventory: false as const,
  blindlyRetriesUncertainOperations: false as const,
  modifiesStockLedger: false as const,
  invokesStockLedgerService: false as const,
  mutatesReservations: false as const,
  isPersisted: false as const,
  productionDurabilityVerified: false as const,
  enablesWarehousePosting: false as const,
  soleStockAuthority: WAREHOUSE_AUTHORITY_MAP.soleStockAuthority,
  soleReservationAuthority: WAREHOUSE_AUTHORITY_MAP.soleReservationAuthority,
  soleSalesDemandAuthority: WAREHOUSE_AUTHORITY_MAP.soleSalesDemandAuthority,
});

export const UNRESOLVED_TRANSFER_POLICY_DECISIONS = Object.freeze([
  'P6-OD-01_stock_deduction_timing',
  'P6-OD-06_short_pick_and_partial_fulfilment',
  'P6-OD-07_return_and_quarantine_release',
  'P6-OD-09_rbac_and_sod_thresholds',
  'P7-OD-01_optional_location_on_p3_3',
  'P7-OD-02_min_remaining_shelf_life_and_fefo_override',
  'transfer_in_transit_atp_policy',
  'transfer_discrepancy_writeoff_policy',
  'transfer_partial_receipt_closure_policy',
  'transfer_cancel_after_dispatch_policy',
] as const);

// ---------------------------------------------------------------------------
// Stable Error Codes
// ---------------------------------------------------------------------------

export enum TransferGovErrorCode {
  MalformedInput = 'WH_XFER_MALFORMED_INPUT',
  HostileInput = 'WH_XFER_HOSTILE_INPUT',
  ForgedClientClaim = 'WH_XFER_FORGED_CLIENT_CLAIM',
  UnverifiedTenantContext = 'WH_XFER_UNVERIFIED_TENANT_CONTEXT',
  CrossTenantDenied = 'WH_XFER_CROSS_TENANT_DENIED',
  WarehouseAccessUnavailable = 'WH_XFER_WAREHOUSE_ACCESS_UNAVAILABLE',
  WarehouseAccessDenied = 'WH_XFER_WAREHOUSE_ACCESS_DENIED',
  DualWarehouseScopeInvalid = 'WH_XFER_DUAL_WAREHOUSE_SCOPE_INVALID',
  PermissionDenied = 'WH_XFER_PERMISSION_DENIED',
  AiMutationForbidden = 'WH_XFER_AI_MUTATION_FORBIDDEN',
  SodViolation = 'WH_XFER_SOD_VIOLATION',
  MissingApprovalEvidence = 'WH_XFER_MISSING_APPROVAL_EVIDENCE',
  LocationIneligible = 'WH_XFER_LOCATION_INELIGIBLE',
  SameLocationRejected = 'WH_XFER_SAME_LOCATION_REJECTED',
  BatchOrExpiryInvalid = 'WH_XFER_BATCH_OR_EXPIRY_INVALID',
  HandlingUnitIneligible = 'WH_XFER_HANDLING_UNIT_INELIGIBLE',
  DuplicateLineOrRef = 'WH_XFER_DUPLICATE_LINE_OR_REF',
  QuantityConservationViolation = 'WH_XFER_QUANTITY_CONSERVATION_VIOLATION',
  InTransitDoubleCount = 'WH_XFER_IN_TRANSIT_DOUBLE_COUNT',
  DiscrepancyEvidenceRequired = 'WH_XFER_DISCREPANCY_EVIDENCE_REQUIRED',
  IllegalTransition = 'WH_XFER_ILLEGAL_TRANSITION',
  TerminalStateLocked = 'WH_XFER_TERMINAL_STATE_LOCKED',
  CancelBlockedAfterDispatch = 'WH_XFER_CANCEL_BLOCKED_AFTER_DISPATCH',
  PostingDisabled = 'WAREHOUSE_POSTING_DISABLED',
  PolicyGateBlocked = 'WH_XFER_POLICY_GATE_BLOCKED',
  VersionConflict = 'WH_XFER_VERSION_CONFLICT',
  IdempotencyBlocked = 'WH_XFER_IDEMPOTENCY_BLOCKED',
  PersistenceUnavailable = 'WH_XFER_PERSISTENCE_UNAVAILABLE',
  ReconciliationRequired = 'WH_XFER_RECONCILIATION_REQUIRED',
}

// ---------------------------------------------------------------------------
// Explicit Transfer Governance Lifecycle States
// ---------------------------------------------------------------------------

/**
 * Explicit operational transfer governance statuses covering both internal
 * bin transfers and inter-warehouse receipt/recovery tracking.
 */
export enum TransferGovernanceStatus {
  Draft = 'draft',
  Authorized = 'authorized',
  DispatchedInTransit = 'dispatched_in_transit',
  PartiallyReceived = 'partially_received',
  Received = 'received',
  Discrepancy = 'discrepancy',
  Cancelled = 'cancelled',
  ReconciliationRequired = 'reconciliation_required',
}

export const TERMINAL_TRANSFER_GOV_STATUSES: ReadonlySet<TransferGovernanceStatus> = new Set([
  TransferGovernanceStatus.Received,
  TransferGovernanceStatus.Cancelled,
]);

// ---------------------------------------------------------------------------
// Canonical Scaled Quantity Conservation & In-Transit Anti-Double-Counting
// ---------------------------------------------------------------------------

/**
 * Exact scaled integer strings (`QUANTITY_SCALE = 1000`). Zero floats.
 * Conservation invariant:
 * - `dispatchedQtyScaled <= expectedQtyScaled`
 * - `receivedGoodQtyScaled + receivedDamagedQtyScaled + discrepantQtyScaled + inTransitQtyScaled === dispatchedQtyScaled`
 */
export interface TransferQuantityAccountingRef {
  readonly expectedQtyScaled: string;
  readonly dispatchedQtyScaled: string;
  readonly receivedGoodQtyScaled: string;
  readonly receivedDamagedQtyScaled: string;
  readonly discrepantQtyScaled: string;
  readonly inTransitQtyScaled: string;
}

/**
 * Anti-double-counting check ensuring in-transit stock is NEVER counted as
 * source available, destination available, or ATP.
 */
export interface InTransitProjectionCheckInput {
  readonly totalSystemOnHandQtyScaled: string;
  readonly sourceAvailableQtyScaled: string;
  readonly destinationAvailableQtyScaled: string;
  readonly atpQtyScaled: string;
  readonly inTransitQtyScaled: string;
  readonly inTransitIncludedInSourceAvailable: boolean;
  readonly inTransitIncludedInDestinationAvailable: boolean;
  readonly inTransitIncludedInAtp: boolean;
}

export type TransferDiscrepancyKind =
  | 'shortage'
  | 'overage'
  | 'damaged'
  | 'wrong_batch'
  | 'wrong_product'
  | 'missing';

export interface TransferDiscrepancyEvidence {
  readonly discrepancyId: TransferDiscrepancyId;
  readonly lineId: TransferLineId;
  readonly kind: TransferDiscrepancyKind;
  readonly quantityScaled: string;
  readonly reason: string;
  readonly reportedByActorId: ActorId;
  readonly resolved: boolean;
}

// ---------------------------------------------------------------------------
// Shared Transfer Line Metadata
// ---------------------------------------------------------------------------

export interface TransferGovLineItem {
  readonly lineId: TransferLineId;
  readonly productId: ProductId;
  readonly baseUnitId: UnitId;
  readonly packagingId: PackagingId | null;
  readonly batchId: BatchId | null;
  readonly batchLifecycleStatus: BatchLifecycleStatus | null;
  /** Strict Gregorian `YYYY-MM-DD` or null. */
  readonly expiryDate: string | null;
  readonly handlingUnitId: HandlingUnitId | null;
  readonly handlingUnitStatus: HandlingUnitStatus | null;
  readonly quantities: TransferQuantityAccountingRef;
}

// ---------------------------------------------------------------------------
// 1. Internal Bin Transfer (Same Warehouse, Two Distinct Active Locations)
// ---------------------------------------------------------------------------

export type BinTransferAction =
  | 'authorize'
  | 'dispatch'
  | 'receive_partial'
  | 'receive_full'
  | 'report_discrepancy'
  | 'cancel'
  | 'mark_reconciliation_required';

export interface BinTransferRequest {
  readonly binTransferId: BinTransferId;
  readonly action: BinTransferAction;
  readonly currentStatus: TransferGovernanceStatus;
  readonly currentVersion: number;
  readonly expectedVersion: number;
  readonly idempotencyKey: string;
  readonly operationId: string;
  readonly occurredAtUtc: string;
  readonly tenantContext: TenantContext;
  readonly principal: AuthPrincipal;
  readonly warehouseAccessGrant: WarehouseAccessGrant | null | undefined;
  readonly targetTenantId: TenantId;
  readonly warehouseId: WarehouseId;
  readonly sourceLocation: WarehouseLocationRecord;
  readonly destinationLocation: WarehouseLocationRecord;
  readonly lines: readonly TransferGovLineItem[];
  readonly discrepancies: readonly TransferDiscrepancyEvidence[];
  readonly initiatorActorId: ActorId;
  readonly approvalRefId: string | null;
  readonly reason: string | null;
  readonly requireSod: boolean;
}

export interface BinTransferDecision {
  readonly allowed: boolean;
  readonly code: TransferGovErrorCode | null;
  readonly reason: string;
  readonly binTransferId: BinTransferId;
  readonly warehouseId: WarehouseId;
  readonly sourceLocationId: WarehouseLocationId | null;
  readonly destinationLocationId: WarehouseLocationId | null;
  readonly nextStatus: TransferGovernanceStatus | null;
  readonly nextVersion: number | null;
  readonly totalDispatchedQtyScaled: string;
  readonly totalInTransitQtyScaled: string;
  readonly durableIdempotency: boolean;
  readonly reconciliationRequired: boolean;
  readonly retryAllowed: false;
  readonly silentlyAdjustsInventory: false;
  readonly modifiesStockLedger: false;
  readonly invokesStockLedgerService: false;
  readonly mutatesReservations: false;
  readonly warehousePostingEnabled: false;
}

// ---------------------------------------------------------------------------
// 2. Inter-Warehouse Transfer (Dual-Warehouse Auth + P7.06 State Machine)
// ---------------------------------------------------------------------------

export type WarehouseTransferCommandKind =
  | 'submit'
  | 'approve'
  | 'dispatch'
  | 'handover'
  | 'arrive_inspection'
  | 'record_discrepancy'
  | 'close_reconciled'
  | 'cancel';

export interface InterWarehouseTransferRequest {
  readonly transferId: TransferId;
  readonly commandKind: WarehouseTransferCommandKind;
  readonly currentWorkflowStatus: TransferWorkflowStatus;
  readonly currentVersion: number;
  readonly expectedVersion: number;
  readonly idempotencyKey: string;
  readonly operationId: string;
  readonly occurredAtUtc: string;
  readonly tenantContext: TenantContext;
  readonly principal: AuthPrincipal;
  readonly warehouseAccessGrant: WarehouseAccessGrant | null | undefined;
  readonly targetTenantId: TenantId;
  readonly sourceWarehouseId: WarehouseId;
  readonly destinationWarehouseId: WarehouseId;
  readonly sourceLocation: WarehouseLocationRecord;
  readonly destinationLocation: WarehouseLocationRecord;
  readonly lines: readonly TransferGovLineItem[];
  readonly discrepancies: readonly TransferDiscrepancyEvidence[];
  readonly inTransitProjection: InTransitProjectionCheckInput;
  readonly evidenceKeys: readonly string[];
  readonly initiatorActorId: ActorId;
  readonly approvalRefId: string | null;
  readonly reason: string | null;
}

export interface InterWarehouseTransferDecision {
  readonly allowed: boolean;
  readonly code: TransferGovErrorCode | null;
  readonly reason: string;
  readonly transferId: TransferId;
  readonly sourceWarehouseId: WarehouseId;
  readonly destinationWarehouseId: WarehouseId;
  readonly nextWorkflowStatus: TransferWorkflowStatus | null;
  readonly nextVersion: number | null;
  readonly totalExpectedQtyScaled: string;
  readonly totalDispatchedQtyScaled: string;
  readonly totalInTransitQtyScaled: string;
  readonly durableIdempotency: boolean;
  readonly reconciliationRequired: boolean;
  readonly retryAllowed: false;
  readonly doubleCountsInTransitStock: false;
  readonly silentlyAdjustsInventory: false;
  readonly modifiesStockLedger: false;
  readonly invokesStockLedgerService: false;
  readonly mutatesReservations: false;
  readonly warehousePostingEnabled: false;
}

// ---------------------------------------------------------------------------
// 3. Partial Receipt & Discrepancy Evaluation (Zero Silent Posting)
// ---------------------------------------------------------------------------

export interface TransferPartialReceiptRequest {
  readonly transferId: TransferId;
  readonly receiptId: TransferReceiptId;
  readonly currentGovStatus: TransferGovernanceStatus;
  readonly idempotencyKey: string;
  readonly operationId: string;
  readonly occurredAtUtc: string;
  readonly tenantContext: TenantContext;
  readonly principal: AuthPrincipal;
  readonly warehouseAccessGrant: WarehouseAccessGrant | null | undefined;
  readonly targetTenantId: TenantId;
  readonly sourceWarehouseId: WarehouseId;
  readonly destinationWarehouseId: WarehouseId;
  readonly destinationLocation: WarehouseLocationRecord;
  readonly lines: readonly TransferGovLineItem[];
  readonly discrepancies: readonly TransferDiscrepancyEvidence[];
  readonly initiatorActorId: ActorId;
  readonly approvalRefId: string | null;
  readonly requireSod: boolean;
}

export interface TransferPartialReceiptDecision {
  readonly allowed: boolean;
  readonly code: TransferGovErrorCode | null;
  readonly reason: string;
  readonly transferId: TransferId;
  readonly receiptId: TransferReceiptId;
  readonly nextGovStatus: TransferGovernanceStatus | null;
  readonly totalDispatchedQtyScaled: string;
  readonly totalReceivedGoodQtyScaled: string;
  readonly totalReceivedDamagedQtyScaled: string;
  readonly totalDiscrepantQtyScaled: string;
  readonly totalRemainingInTransitQtyScaled: string;
  readonly hasOpenDiscrepancies: boolean;
  readonly durableIdempotency: boolean;
  readonly reconciliationRequired: boolean;
  readonly silentlyAdjustsInventory: false;
  readonly modifiesStockLedger: false;
  readonly invokesStockLedgerService: false;
  readonly mutatesReservations: false;
  readonly warehousePostingEnabled: false;
}

// ---------------------------------------------------------------------------
// 4. Cancellation & Ambiguous-Commit Recovery Governance
// ---------------------------------------------------------------------------

export interface TransferCancellationOrRecoveryRequest {
  readonly transferId: TransferId;
  readonly kind: 'cancel' | 'reconcile_ambiguous';
  readonly currentGovStatus: TransferGovernanceStatus;
  readonly idempotencyKey: string;
  readonly operationId: string;
  readonly occurredAtUtc: string;
  readonly tenantContext: TenantContext;
  readonly principal: AuthPrincipal;
  readonly warehouseAccessGrant: WarehouseAccessGrant | null | undefined;
  readonly targetTenantId: TenantId;
  readonly sourceWarehouseId: WarehouseId;
  readonly destinationWarehouseId: WarehouseId;
  readonly reason: string;
  readonly initiatorActorId: ActorId;
  readonly approvalRefId: string | null;
  readonly priorAttemptAmbiguous: boolean;
}

export interface TransferCancellationOrRecoveryDecision {
  readonly allowed: boolean;
  readonly code: TransferGovErrorCode | null;
  readonly reason: string;
  readonly transferId: TransferId;
  readonly nextGovStatus: TransferGovernanceStatus | null;
  readonly reconciliationRequired: boolean;
  readonly blindRetryPermitted: false;
  readonly durableIdempotency: boolean;
  readonly modifiesStockLedger: false;
  readonly mutatesReservations: false;
  readonly warehousePostingEnabled: false;
}

export interface TransferGovReadinessSnapshot {
  readonly contractVersion: typeof WAREHOUSE_TRANSFER_GOV_CONTRACT_VERSION;
  readonly nonClaims: typeof WAREHOUSE_TRANSFER_GOV_NON_CLAIMS;
  readonly unresolvedPolicies: typeof UNRESOLVED_TRANSFER_POLICY_DECISIONS;
  readonly openBlockers: readonly WarehouseReliabilityBlocker[];
}
