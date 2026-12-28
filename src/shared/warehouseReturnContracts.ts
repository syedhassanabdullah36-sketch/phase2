/**
 * P7.15 — Customer/Supplier Returns & Reverse Logistics Governance Contracts.
 *
 * Pure, DB-agnostic, isomorphic contracts reusing canonical P3.3, P3.4, P3.5,
 * P4, P5, P6, and P7.03–P7.14 identities without creating any competing return,
 * party, inventory, reservation, or financial settlement authority.
 *
 * STRICT AUTHORITY & NON-CLAIM BOUNDARIES:
 * - P5 remains SOLE party identity authority (`PartyId`, `CustomerId`, `SupplierId`).
 * - P6 remains SOLE sales/order/return demand authority (`SalesOrderId`, `SalesReturnId`).
 * - P3.3 `StockLedgerService` remains SOLE stock ledger and movement authority.
 * - P3.5 `ReservationLifecycleService` remains SOLE reservation authority.
 * - P7 owns warehouse inspection, physical handling, and return workflow evidence ONLY.
 * - ZERO stock receipt posting, write-off, refund, credit-note, supplier financial
 *   settlement, or reservation mutation.
 * - `WAREHOUSE_POSTING_DISABLED` and unresolved owner policies fail closed.
 * - Zero AI-authorized return mutations (`NO_AI`).
 *
 * Deep-import only; `src/shared/index.ts` is intentionally NOT modified.
 */

import type { BatchId, BatchLifecycleStatus } from './batchInventory.ts';
import type { ProductId, SupplierId } from './catalogue.ts';
import type { UnitId } from './catalogueTaxonomy.ts';
import { AiAuthorityLevel, DomainId, QUANTITY_SCALE } from './constants.ts';
import { InventoryReferenceType, type InventoryTransactionId } from './inventory.ts';
import type { ReservationId } from './inventoryReservation.ts';
import type { CustomerId, PartyId } from './partyIdentityContracts.ts';
import type { GoodsReceiptId, PurchaseOrderId } from './procurementContracts.ts';
import type {
  InvoiceId,
  SaleId,
  SalesOrderId,
  SalesReturnId,
  SalesReturnLineId,
} from './salesOrderContracts.ts';
import type { ActorId, AuthPrincipal, TenantContext, TenantId } from './security.ts';
import type { WarehouseAccessGrant } from './securityTenantIsolationContracts.ts';
import type { WarehouseId } from './warehouse.ts';
import type { WarehouseLocationRecord } from './warehouseLocationContracts.ts';
import type { QuarantineCaseId } from './warehouseQualityContracts.ts';
import {
  WAREHOUSE_AUTHORITY_MAP,
  type WarehouseReliabilityBlocker,
} from './warehouseReliabilityContracts.ts';
import type { HandlingUnitId } from './warehouseStockDimensions.ts';

export const WAREHOUSE_RETURN_CONTRACT_VERSION = 'p7.15.v1' as const;
export const WAREHOUSE_RETURN_QUANTITY_SCALE = QUANTITY_SCALE;
export const MAX_RETURN_SESSION_LINES = 500 as const;
export const MAX_RETURN_INSPECTION_OUTCOMES = 50 as const;
export const MAX_RETURN_REASON_LENGTH = 512 as const;

// ---------------------------------------------------------------------------
// Branded Identifiers
// ---------------------------------------------------------------------------

declare const warehouseReturnSessionIdBrand: unique symbol;
declare const warehouseReturnLineIdBrand: unique symbol;
declare const returnInspectionIdBrand: unique symbol;
declare const returnDispositionProposalIdBrand: unique symbol;
declare const offlineReturnSubmissionIdBrand: unique symbol;

export type WarehouseReturnSessionId = string & { readonly [warehouseReturnSessionIdBrand]: true };
export type WarehouseReturnLineId = string & { readonly [warehouseReturnLineIdBrand]: true };
export type ReturnInspectionId = string & { readonly [returnInspectionIdBrand]: true };
export type ReturnDispositionProposalId = string & { readonly [returnDispositionProposalIdBrand]: true };
export type OfflineReturnSubmissionId = string & { readonly [offlineReturnSubmissionIdBrand]: true };

export function asWarehouseReturnSessionId(v: string): WarehouseReturnSessionId {
  return v as WarehouseReturnSessionId;
}

export function asWarehouseReturnLineId(v: string): WarehouseReturnLineId {
  return v as WarehouseReturnLineId;
}

export function asReturnInspectionId(v: string): ReturnInspectionId {
  return v as ReturnInspectionId;
}

export function asReturnDispositionProposalId(v: string): ReturnDispositionProposalId {
  return v as ReturnDispositionProposalId;
}

export function asOfflineReturnSubmissionId(v: string): OfflineReturnSubmissionId {
  return v as OfflineReturnSubmissionId;
}

// ---------------------------------------------------------------------------
// Explicit Non-Claims & Preserved Unresolved Policy Decisions
// ---------------------------------------------------------------------------

export const WAREHOUSE_RETURN_NON_CLAIMS = Object.freeze({
  domainId: DomainId.CoreDistribution,
  aiAuthorityLevel: AiAuthorityLevel.None,
  solePartyAuthority: 'P5_PartyIdentity' as const,
  soleDemandAuthority: WAREHOUSE_AUTHORITY_MAP.soleSalesDemandAuthority,
  soleStockAuthority: WAREHOUSE_AUTHORITY_MAP.soleStockAuthority,
  soleReservationAuthority: WAREHOUSE_AUTHORITY_MAP.soleReservationAuthority,
  ownsPartyIdentity: false as const,
  ownsReturnDemand: false as const,
  ownsStockQuantities: false as const,
  isInventoryLedger: false as const,
  isReservationAuthority: false as const,
  postsStockReceipt: false as const,
  executesWriteOff: false as const,
  issuesRefund: false as const,
  issuesCreditNote: false as const,
  executesSupplierFinancialSettlement: false as const,
  mutatesReservations: false as const,
  makesUninspectedStockPickable: false as const,
  makesQuarantinedStockPickable: false as const,
  allowsAiReturnMutations: false as const,
  isPersisted: false as const,
  enablesWarehousePosting: false as const,
});

export const UNRESOLVED_RETURN_POLICY_DECISIONS = Object.freeze([
  'P6-OD-01_stock_deduction_timing',
  'P6-OD-06_short_pick_and_partial_fulfilment',
  'P6-OD-07_return_and_quarantine_release',
  'P6-OD-09_rbac_and_sod_thresholds',
  'P6-OD-10_offline_staleness_sla',
  'P7-OD-01_optional_location_on_p3_3',
  'P7-OD-02_min_remaining_shelf_life_and_fefo_override',
  'customer_return_window_and_refund_policy',
  'supplier_return_claim_and_settlement_policy',
  'return_restock_quarantine_threshold_policy',
] as const);

// ---------------------------------------------------------------------------
// Stable Error Codes
// ---------------------------------------------------------------------------

export enum ReturnGovErrorCode {
  MalformedInput = 'WH_RET_MALFORMED_INPUT',
  HostileInput = 'WH_RET_HOSTILE_INPUT',
  ForgedClientClaim = 'WH_RET_FORGED_CLIENT_CLAIM',
  UnverifiedTenantContext = 'WH_RET_UNVERIFIED_TENANT_CONTEXT',
  CrossTenantDenied = 'WH_RET_CROSS_TENANT_DENIED',
  UpstreamAuthUnavailable = 'WH_RET_UPSTREAM_AUTH_UNAVAILABLE',
  WarehouseAccessDenied = 'WH_RET_WAREHOUSE_ACCESS_DENIED',
  PermissionDenied = 'WH_RET_PERMISSION_DENIED',
  AiMutationForbidden = 'WH_RET_AI_MUTATION_FORBIDDEN',
  SodViolation = 'WH_RET_SOD_VIOLATION',
  MissingApprovalEvidence = 'WH_RET_MISSING_APPROVAL_EVIDENCE',
  MissingInspectionEvidence = 'WH_RET_MISSING_INSPECTION_EVIDENCE',
  InvalidPartyOrTransactionBinding = 'WH_RET_PARTY_BINDING_INVALID',
  LocationIneligible = 'WH_RET_LOCATION_INELIGIBLE',
  QuantityConservationViolation = 'WH_RET_QUANTITY_CONSERVATION_VIOLATION',
  BucketDoubleCount = 'WH_RET_BUCKET_DOUBLE_COUNT',
  ExpiryClassificationMismatch = 'WH_RET_EXPIRY_CLASSIFICATION_MISMATCH',
  DuplicateOfflineReplay = 'WH_RET_DUPLICATE_OFFLINE_REPLAY',
  UninspectedPickableForbidden = 'WH_RET_UNINSPECTED_PICKABLE_FORBIDDEN',
  QuarantinedPickableForbidden = 'WH_RET_QUARANTINED_PICKABLE_FORBIDDEN',
  FinancialMutationForbidden = 'WH_RET_FINANCIAL_MUTATION_FORBIDDEN',
  PolicyGateBlocked = 'WH_RET_POLICY_GATE_BLOCKED',
  PostingDisabled = 'WAREHOUSE_POSTING_DISABLED',
  IdempotencyBlocked = 'WH_RET_IDEMPOTENCY_BLOCKED',
  PersistenceUnavailable = 'WH_RET_PERSISTENCE_UNAVAILABLE',
  ReconciliationRequired = 'WH_RET_RECONCILIATION_REQUIRED',
}

// ---------------------------------------------------------------------------
// Core Enums & Classification Types
// ---------------------------------------------------------------------------

export type ReturnFlowKind = 'customer_return' | 'supplier_return';

export type ReturnStockClassification =
  | 'saleable'
  | 'quarantine'
  | 'damaged'
  | 'expired'
  | 'recalled'
  | 'rejected';

export type ReturnSessionStatus =
  | 'draft'
  | 'awaiting_receipt'
  | 'partially_received'
  | 'received_uninspected'
  | 'inspecting'
  | 'inspected_pending_disposition'
  | 'discrepancy'
  | 'closed_non_posting'
  | 'cancelled';

export type ReturnDispositionProposalAction =
  | 'restock_to_saleable'
  | 'hold_quarantine'
  | 'return_to_supplier_dispatch'
  | 'rework_repack'
  | 'destroy_write_off'
  | 'reject_return';

export type ForbiddenFinancialActionKind =
  | 'refund'
  | 'credit_note'
  | 'supplier_settlement';

// ---------------------------------------------------------------------------
// Canonical Reference Binding & Exact Quantity Accounting
// ---------------------------------------------------------------------------

export interface ReturnCanonicalBindingRef {
  readonly flowKind: ReturnFlowKind;
  readonly partyId: PartyId;
  readonly customerId: CustomerId | null;
  readonly supplierId: SupplierId | null;
  readonly salesOrderId: SalesOrderId | null;
  readonly saleId: SaleId | null;
  readonly invoiceId: InvoiceId | null;
  readonly salesReturnId: SalesReturnId | null;
  readonly salesReturnLineId: SalesReturnLineId | null;
  readonly purchaseOrderId: PurchaseOrderId | null;
  readonly goodsReceiptId: GoodsReceiptId | null;
  readonly originalInventoryTxId: InventoryTransactionId | null;
  readonly reservationId: ReservationId | null;
  readonly productId: ProductId;
  readonly batchId: BatchId | null;
  readonly baseUnitId: UnitId;
  readonly handlingUnitId: HandlingUnitId | null;
}

/**
 * Exact non-negative scaled integer strings (`QUANTITY_SCALE = 1000`). Zero floats.
 * Anti-double-counting & conservation invariants:
 * - `expectedQtyScaled > 0`
 * - `previouslyReceivedQtyScaled + physicallyReceivedQtyScaled <= expectedQtyScaled`
 * - `inspectedQtyScaled <= physicallyReceivedQtyScaled`
 * - `acceptedQtyScaled + rejectedQtyScaled + discrepantQtyScaled === inspectedQtyScaled`
 * - `uninspectedQtyScaled = physicallyReceivedQtyScaled - inspectedQtyScaled` (non-pickable)
 */
export interface ReturnQuantityAccountingRef {
  readonly expectedQtyScaled: string;
  readonly previouslyReceivedQtyScaled: string;
  readonly physicallyReceivedQtyScaled: string;
  readonly inspectedQtyScaled: string;
  readonly acceptedQtyScaled: string;
  readonly rejectedQtyScaled: string;
  readonly discrepantQtyScaled: string;
  readonly overlapFlagDetected: boolean;
}

export interface ReturnInspectionOutcomeRecord {
  readonly inspectionId: ReturnInspectionId;
  readonly classification: ReturnStockClassification;
  readonly quantityScaled: string;
  readonly batchId: BatchId | null;
  readonly expiryDate: string | null;
  readonly referenceBusinessDateIso: string;
  readonly destinationLocation: WarehouseLocationRecord;
  readonly quarantineCaseId: QuarantineCaseId | null;
  readonly inspectedByActorId: ActorId;
  readonly inspectedAtUtc: string;
  readonly findingsSummary: string;
  readonly evidenceRefId: string;
}

// ---------------------------------------------------------------------------
// 1. Return Receipt & Inspection Workflow Request / Decision
// ---------------------------------------------------------------------------

export interface ReturnReceiptAndInspectionRequest {
  readonly sessionId: WarehouseReturnSessionId;
  readonly returnLineId: WarehouseReturnLineId;
  readonly idempotencyKey: string;
  readonly operationId: string;
  readonly occurredAtUtc: string;
  readonly isOfflineCaptured: boolean;
  readonly offlineSubmissionId: OfflineReturnSubmissionId | null;
  readonly tenantContext: TenantContext;
  readonly principal: AuthPrincipal;
  readonly warehouseAccessGrant: WarehouseAccessGrant | null | undefined;
  readonly targetTenantId: TenantId;
  readonly sourceWarehouseId: WarehouseId | null;
  readonly destinationWarehouseId: WarehouseId;
  readonly binding: ReturnCanonicalBindingRef;
  readonly quantities: ReturnQuantityAccountingRef;
  readonly receivedByActorId: ActorId;
  readonly requireInspectionSod: boolean;
  readonly inspectionOutcomes: readonly ReturnInspectionOutcomeRecord[];
  readonly notes: string | null;
  readonly priorAttemptAmbiguous?: boolean;
}

export interface ReturnReceiptAndInspectionDecision {
  readonly allowed: boolean;
  readonly code: ReturnGovErrorCode | null;
  readonly reason: string;
  readonly sessionId: WarehouseReturnSessionId;
  readonly returnLineId: WarehouseReturnLineId;
  readonly flowKind: ReturnFlowKind;
  readonly resultingStatus: ReturnSessionStatus;
  readonly uninspectedQtyScaled: string;
  readonly remainingExpectedQtyScaled: string;
  readonly quarantinedQtyScaled: string;
  readonly durableIdempotency: boolean;
  readonly reconciliationRequired: boolean;
  readonly blindRetryPermitted: false;
  readonly makesStockPickable: false;
  readonly postsStockReceipt: false;
  readonly issuesRefund: false;
  readonly issuesCreditNote: false;
  readonly executesSupplierFinancialSettlement: false;
  readonly mutatesReservations: false;
  readonly warehousePostingEnabled: false;
}

// ---------------------------------------------------------------------------
// 2. Non-Posting Disposition Proposal (P3.3 Authority Reference Only)
// ---------------------------------------------------------------------------

export interface ReturnDispositionProposalRequest {
  readonly proposalId: ReturnDispositionProposalId;
  readonly sessionId: WarehouseReturnSessionId;
  readonly returnLineId: WarehouseReturnLineId;
  readonly idempotencyKey: string;
  readonly operationId: string;
  readonly occurredAtUtc: string;
  readonly tenantContext: TenantContext;
  readonly principal: AuthPrincipal;
  readonly warehouseAccessGrant: WarehouseAccessGrant | null | undefined;
  readonly targetTenantId: TenantId;
  readonly warehouseId: WarehouseId;
  readonly binding: ReturnCanonicalBindingRef;
  readonly classification: ReturnStockClassification;
  readonly action: ReturnDispositionProposalAction;
  readonly proposedQtyScaled: string;
  readonly batchLifecycleStatus: BatchLifecycleStatus | null;
  readonly expiryDate: string | null;
  readonly referenceBusinessDateIso: string;
  readonly inspectionId: ReturnInspectionId;
  readonly inspectorActorId: ActorId;
  readonly initiatorActorId: ActorId;
  readonly approvalRefId: string | null;
  readonly ownerWriteOffPolicyApproved: boolean;
  readonly ownerSupplierReturnPolicyApproved: boolean;
  readonly reason: string;
  readonly priorAttemptAmbiguous?: boolean;
}

export interface ReturnDispositionProposalDecision {
  readonly allowed: boolean;
  readonly code: ReturnGovErrorCode | null;
  readonly reason: string;
  readonly proposalId: ReturnDispositionProposalId;
  readonly sessionId: WarehouseReturnSessionId;
  readonly authorityTarget: typeof WAREHOUSE_AUTHORITY_MAP.soleStockAuthority;
  readonly referenceType: InventoryReferenceType.Return;
  readonly action: ReturnDispositionProposalAction;
  readonly proposedQtyScaled: string;
  readonly postingStatus: 'blocked_warehouse_posting_disabled' | 'rejected';
  readonly durableIdempotency: boolean;
  readonly reconciliationRequired: boolean;
  readonly blindRetryPermitted: false;
  readonly postsStockReceipt: false;
  readonly executesWriteOff: false;
  readonly issuesRefund: false;
  readonly issuesCreditNote: false;
  readonly executesSupplierFinancialSettlement: false;
  readonly mutatesReservations: false;
  readonly allowsAiReturnMutations: false;
  readonly warehousePostingEnabled: false;
}

// ---------------------------------------------------------------------------
// 3. Returned Stock Pickability & Financial Authority Guards
// ---------------------------------------------------------------------------

export interface ReturnedStockPickabilityResult {
  readonly pickable: false;
  readonly code: ReturnGovErrorCode;
  readonly reasons: readonly string[];
}

export interface FinancialMutationGuardResult {
  readonly allowed: false;
  readonly code: ReturnGovErrorCode.FinancialMutationForbidden;
  readonly action: ForbiddenFinancialActionKind;
  readonly owningAuthority: 'P6_SalesOrderManagement' | 'Finance_Settlement_Authority';
  readonly reason: string;
}

export interface ReturnGovReadinessSnapshot {
  readonly contractVersion: typeof WAREHOUSE_RETURN_CONTRACT_VERSION;
  readonly nonClaims: typeof WAREHOUSE_RETURN_NON_CLAIMS;
  readonly unresolvedPolicies: typeof UNRESOLVED_RETURN_POLICY_DECISIONS;
  readonly openBlockers: readonly WarehouseReliabilityBlocker[];
}
