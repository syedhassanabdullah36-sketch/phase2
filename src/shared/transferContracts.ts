/**
 * Canonical Stock Transfer Domain Contracts & Deterministic State Machine
 * for DISTROVA Phase 2 (P3.7.2-A).
 *
 * DB-agnostic and isomorphic (safe for browser and Node.js).
 * Reuses established P3.1–P3.6 canonical primitives without duplicating
 * warehouse, product, batch, FEFO, reservation, quantity, or authorization logic:
 * - `WarehouseId`, `WarehouseAttributionRef`, `validateWarehouseAttributionRef` (`warehouse.ts`)
 * - `ProductId` (`catalogue.ts`)
 * - `UnitId` (`catalogueTaxonomy.ts`)
 * - `BatchId`, `validateBatchIdentifierStrict`, `validateIsoDateOnly` (`batchInventory.ts`)
 * - `ScaledQuantity`, `addQuantity`, `subtractQuantity`, `serializeScaledQuantity` (`quantity.ts`)
 * - `parseInventoryScaledQuantity`, `InventoryTransactionId` (`inventory.ts`)
 * - `TenantId`, `ActorId`, `PermissionCode` (`security.ts`)
 * - `DomainId` (`constants.ts`)
 *
 * STRICT SCOPE BOUNDARIES (P3.7.2-A):
 * - Canonical transfer domain contracts, explicit lifecycle semantics, pure
 *   deterministic transition validation, revision-aware commands, and typed
 *   domain errors ONLY.
 * - NO custody models, replenishment algorithms, van-planning DTOs, database
 *   schemas, repositories, API routes, UI components, or stock-ledger posting.
 * - `ALLOCATED` represents a PROPOSED batch-aware allocation ONLY — NEVER a
 *   persisted P3.5 stock reservation or stock commitment.
 * - P3.3 `StockLedgerService` remains the SOLE stock-posting authority
 *   (`WAREHOUSE_POSTING_DISABLED` remains intact and untouched).
 * - P3.4 remains the SOLE batch/FEFO eligibility & allocation authority.
 * - P3.5 remains the SOLE reservation lifecycle & commitment authority.
 * - This pure state machine provides ZERO authorization enforcement, ZERO
 *   concurrency/locking safety, and ZERO database-enforced idempotency.
 *   `commandId` is correlation metadata only.
 */

import {
  validateBatchIdentifierStrict,
  validateIsoDateOnly,
  type BatchId,
} from './batchInventory.ts';
import type { ProductId } from './catalogue.ts';
import type { UnitId } from './catalogueTaxonomy.ts';
import { DomainId } from './constants.ts';
import {
  parseInventoryScaledQuantity,
  type InventoryTransactionId,
} from './inventory.ts';
import {
  addQuantity,
  asScaledQuantity,
  serializeScaledQuantity,
  subtractQuantity,
  type ScaledQuantity,
} from './quantity.ts';
import type { ActorId, PermissionCode, TenantId } from './security.ts';
import {
  validateWarehouseAttributionRef,
  type WarehouseAttributionRef,
} from './warehouse.ts';

// ---------------------------------------------------------------------------
// Branded Opaque Identifiers
// ---------------------------------------------------------------------------

declare const transferIdBrand: unique symbol;
declare const transferLineIdBrand: unique symbol;
declare const transferAllocationIdBrand: unique symbol;
declare const transferCommandIdBrand: unique symbol;
declare const dispatchManifestIdBrand: unique symbol;
declare const custodianRefIdBrand: unique symbol;
declare const transferReceiptIdBrand: unique symbol;
declare const transferReconciliationIdBrand: unique symbol;
declare const transferDiscrepancyIdBrand: unique symbol;

export type TransferId = string & { readonly [transferIdBrand]: true };
export type TransferLineId = string & { readonly [transferLineIdBrand]: true };
export type TransferAllocationId = string & { readonly [transferAllocationIdBrand]: true };
export type TransferCommandId = string & { readonly [transferCommandIdBrand]: true };
export type DispatchManifestId = string & { readonly [dispatchManifestIdBrand]: true };
export type CustodianRefId = string & { readonly [custodianRefIdBrand]: true };
export type TransferReceiptId = string & { readonly [transferReceiptIdBrand]: true };
export type TransferReconciliationId = string & { readonly [transferReconciliationIdBrand]: true };
export type TransferDiscrepancyId = string & { readonly [transferDiscrepancyIdBrand]: true };

export function asTransferId(value: string): TransferId {
  return value as TransferId;
}

export function asTransferLineId(value: string): TransferLineId {
  return value as TransferLineId;
}

export function asTransferAllocationId(value: string): TransferAllocationId {
  return value as TransferAllocationId;
}

export function asTransferCommandId(value: string): TransferCommandId {
  return value as TransferCommandId;
}

export function asDispatchManifestId(value: string): DispatchManifestId {
  return value as DispatchManifestId;
}

export function asCustodianRefId(value: string): CustodianRefId {
  return value as CustodianRefId;
}

export function asTransferReceiptId(value: string): TransferReceiptId {
  return value as TransferReceiptId;
}

export function asTransferReconciliationId(value: string): TransferReconciliationId {
  return value as TransferReconciliationId;
}

export function asTransferDiscrepancyId(value: string): TransferDiscrepancyId {
  return value as TransferDiscrepancyId;
}

// ---------------------------------------------------------------------------
// Provisional RBAC Permission & Event Type Constants (No Enforcement Here)
// ---------------------------------------------------------------------------

/**
 * Provisional RBAC permission codes for future server-side enforcement.
 * Pure contracts never grant permissions or authenticate actors; callers must
 * enforce `evaluateGovernanceGuard` (including permanent AI denial on mutations)
 * plus durable warehouse-scoped access checks (`MW-GAP-10`).
 */
export const TRANSFER_PERMISSIONS = {
  READ: `${DomainId.CoreDistribution}:transfer:read` as PermissionCode,
  CREATE: `${DomainId.CoreDistribution}:transfer:create` as PermissionCode,
  SUBMIT: `${DomainId.CoreDistribution}:transfer:submit` as PermissionCode,
  APPROVE: `${DomainId.CoreDistribution}:transfer:approve` as PermissionCode,
  REJECT: `${DomainId.CoreDistribution}:transfer:reject` as PermissionCode,
  ALLOCATE: `${DomainId.CoreDistribution}:transfer:allocate` as PermissionCode,
  DISPATCH: `${DomainId.CoreDistribution}:transfer:dispatch` as PermissionCode,
  HANDOVER: `${DomainId.CoreDistribution}:transfer:handover` as PermissionCode,
  RECEIVE: `${DomainId.CoreDistribution}:transfer:receive` as PermissionCode,
  CANCEL: `${DomainId.CoreDistribution}:transfer:cancel` as PermissionCode,
} as const;

export const TRANSFER_EVENT_TYPES = {
  DRAFT_CREATED: 'core.distribution.transfer.draft_created',
  SUBMITTED: 'core.distribution.transfer.submitted',
  APPROVED: 'core.distribution.transfer.approved',
  REJECTED: 'core.distribution.transfer.rejected',
  ALLOCATED: 'core.distribution.transfer.allocated',
  DISPATCHED: 'core.distribution.transfer.dispatched',
  CUSTODY_HANDOVER_CONFIRMED: 'core.distribution.transfer.custody_handover_confirmed',
  PARTIALLY_RECEIVED: 'core.distribution.transfer.partially_received',
  RECEIVED: 'core.distribution.transfer.received',
  CANCELLED: 'core.distribution.transfer.cancelled',
} as const;

export type TransferEventType =
  (typeof TRANSFER_EVENT_TYPES)[keyof typeof TRANSFER_EVENT_TYPES];

// ---------------------------------------------------------------------------
// Explicit Transfer Lifecycle States & Priority
// ---------------------------------------------------------------------------

/**
 * Canonical stock transfer lifecycle statuses.
 *
 * Exception/discrepancy records are modeled independently (never replacing the
 * transfer's lifecycle status) so `IN_TRANSIT` and `PARTIALLY_RECEIVED` remain
 * unambiguous until final reconciliation completes.
 */
export enum TransferLifecycleStatus {
  /** Editable transfer proposal. */
  Draft = 'DRAFT',
  /** Submitted for authorization; protected from ordinary editing. */
  Submitted = 'SUBMITTED',
  /** Authorized for preparation. */
  Approved = 'APPROVED',
  /** Proposed batch-aware allocation prepared (NOT a persisted reservation). */
  Allocated = 'ALLOCATED',
  /** Dispatch manifest & dispatch finalized; physical handover not yet confirmed. */
  Dispatched = 'DISPATCHED',
  /** Physical custody handover to authorized custodian evidenced. */
  InTransit = 'IN_TRANSIT',
  /** One or more receipt quantities recorded while dispatched quantity remains unresolved. */
  PartiallyReceived = 'PARTIALLY_RECEIVED',
  /** All dispatched quantity has approved final disposition and discrepancies resolved. */
  Received = 'RECEIVED',
  /** Authorization refused prior to dispatch (terminal). */
  Rejected = 'REJECTED',
  /** Transfer cancelled prior to dispatch (terminal). */
  Cancelled = 'CANCELLED',
}

export enum TransferPriority {
  Low = 'low',
  Normal = 'normal',
  High = 'high',
  Urgent = 'urgent',
}

export type TransferTrackingMode = 'batch_tracked' | 'non_batch';

// ---------------------------------------------------------------------------
// Typed Domain Errors & Validation Envelopes
// ---------------------------------------------------------------------------

export enum TransferErrorCode {
  ValidationError = 'TRANSFER_VALIDATION_ERROR',
  UnknownField = 'TRANSFER_UNKNOWN_FIELD',
  InvalidStatus = 'TRANSFER_INVALID_STATUS',
  InvalidCommand = 'TRANSFER_INVALID_COMMAND',
  InvalidTransition = 'TRANSFER_INVALID_TRANSITION',
  TerminalState = 'TRANSFER_TERMINAL_STATE',
  StaleRevision = 'TRANSFER_STALE_REVISION',
  SameWarehouse = 'TRANSFER_SAME_WAREHOUSE',
  TenantMismatch = 'TRANSFER_TENANT_MISMATCH',
  QuantityInvalid = 'TRANSFER_QUANTITY_INVALID',
  QuantityMismatch = 'TRANSFER_QUANTITY_MISMATCH',
  QuantityExceeded = 'TRANSFER_QUANTITY_EXCEEDED',
  BatchIdentityMismatch = 'TRANSFER_BATCH_IDENTITY_MISMATCH',
  DuplicateLine = 'TRANSFER_DUPLICATE_LINE',
  DuplicateAllocation = 'TRANSFER_DUPLICATE_ALLOCATION',
  DuplicateReceipt = 'TRANSFER_DUPLICATE_RECEIPT',
  MissingEvidence = 'TRANSFER_MISSING_EVIDENCE',
  ManifestMismatch = 'TRANSFER_MANIFEST_MISMATCH',
  LineNotFound = 'TRANSFER_LINE_NOT_FOUND',
  UnresolvedDiscrepancies = 'TRANSFER_UNRESOLVED_DISCREPANCIES',
  PostDispatchMutationBlocked = 'TRANSFER_POST_DISPATCH_MUTATION_BLOCKED',
  ReservationSemanticsViolation = 'TRANSFER_RESERVATION_SEMANTICS_VIOLATION',
}

export class TransferError extends Error {
  readonly code: TransferErrorCode;
  readonly details?: Readonly<Record<string, string | number | boolean | null>>;

  constructor(
    code: TransferErrorCode,
    message: string,
    details?: Readonly<Record<string, string | number | boolean | null>>,
  ) {
    super(message);
    this.name = 'TransferError';
    this.code = code;
    this.details = details;
  }
}

export interface TransferDomainFailure {
  readonly valid: false;
  readonly code: TransferErrorCode;
  readonly message: string;
  readonly details?: Readonly<Record<string, string | number | boolean | null>>;
}

export type TransferValidationResult<TValue = true> =
  | { readonly valid: true; readonly value: TValue }
  | TransferDomainFailure;

// ---------------------------------------------------------------------------
// A. Identity & Line Contracts (Immutable Proposal Identity)
// ---------------------------------------------------------------------------

/** Strictly immutable tenant-scoped transfer identity. */
export interface TransferIdentity {
  readonly transferId: TransferId;
  readonly tenantId: TenantId;
  readonly transferCode: string;
  readonly sourceWarehouse: WarehouseAttributionRef;
  readonly destinationWarehouse: WarehouseAttributionRef;
  readonly reason: string;
  readonly priority: TransferPriority;
  /** Explicit ISO date-only `YYYY-MM-DD` required arrival date. */
  readonly requiredDate: string;
  readonly createdAt: string;
  readonly createdBy: ActorId;
}

/**
 * Transfer line referencing a canonical product and base unit with exact
 * scaled-integer quantity string (`QUANTITY_SCALE = 1000`).
 */
export interface TransferLine {
  readonly lineId: TransferLineId;
  readonly productId: ProductId;
  readonly baseUnitId: UnitId;
  /** Positive base-10 scaled integer string (`QUANTITY_SCALE = 1000`). */
  readonly requestedQty: string;
}

// ---------------------------------------------------------------------------
// B. Proposed Batch-Aware Allocation (Explicitly NOT a P3.5 Reservation)
// ---------------------------------------------------------------------------

export interface BatchTrackedTransferAllocationProposal {
  readonly trackingMode: 'batch_tracked';
  readonly allocationId: TransferAllocationId;
  readonly lineId: TransferLineId;
  readonly productId: ProductId;
  readonly batchId: BatchId;
  /** Positive base-10 scaled integer string (`QUANTITY_SCALE = 1000`). */
  readonly proposedQty: string;
  /** Explicit marker: this proposal is NOT a persisted P3.5 reservation. */
  readonly isReservation: false;
  /** Explicit marker: this proposal does NOT commit or deduct stock. */
  readonly isStockCommitment: false;
}

export interface NonBatchTransferAllocationProposal {
  readonly trackingMode: 'non_batch';
  readonly allocationId: TransferAllocationId;
  readonly lineId: TransferLineId;
  readonly productId: ProductId;
  readonly batchId: null;
  /** Positive base-10 scaled integer string (`QUANTITY_SCALE = 1000`). */
  readonly proposedQty: string;
  readonly isReservation: false;
  readonly isStockCommitment: false;
}

export type TransferAllocationProposal =
  | BatchTrackedTransferAllocationProposal
  | NonBatchTransferAllocationProposal;

// ---------------------------------------------------------------------------
// C. Business Evidence References (Distinct from Identity & State)
// ---------------------------------------------------------------------------

export interface TransferApprovalEvidence {
  readonly approvalRef: string;
  readonly approvedBy: ActorId;
  readonly approvedAt: string;
  readonly note: string | null;
}

export interface TransferRejectionEvidence {
  readonly rejectionRef: string;
  readonly rejectedBy: ActorId;
  readonly rejectedAt: string;
  readonly reason: string;
}

export interface TransferCancellationEvidence {
  readonly cancellationRef: string;
  readonly cancelledBy: ActorId;
  readonly cancelledAt: string;
  readonly reason: string;
}

export interface TransferAllocationEvidence {
  readonly allocationRef: string;
  readonly preparedBy: ActorId;
  readonly preparedAt: string;
  /** Optional reference to P3.4 FEFO planning preview output (never computed here). */
  readonly fefoPlanRef: string | null;
  readonly proposals: readonly TransferAllocationProposal[];
}

export interface BatchTrackedDispatchedLineRef {
  readonly trackingMode: 'batch_tracked';
  readonly lineId: TransferLineId;
  readonly productId: ProductId;
  readonly batchId: BatchId;
  readonly dispatchedQty: string;
}

export interface NonBatchDispatchedLineRef {
  readonly trackingMode: 'non_batch';
  readonly lineId: TransferLineId;
  readonly productId: ProductId;
  readonly batchId: null;
  readonly dispatchedQty: string;
}

export type TransferDispatchedLineRef =
  | BatchTrackedDispatchedLineRef
  | NonBatchDispatchedLineRef;

export interface TransferDispatchEvidence {
  readonly manifestId: DispatchManifestId;
  readonly dispatchedBy: ActorId;
  readonly dispatchedAt: string;
  readonly dispatchedLines: readonly TransferDispatchedLineRef[];
  /**
   * Optional reference to a future authorized P3.3 ledger transaction.
   * Pure state transitions never post to `StockLedgerService`.
   */
  readonly ledgerTransactionRef: InventoryTransactionId | null;
  readonly note: string | null;
}

export interface TransferCustodyHandoverEvidence {
  readonly handoverRef: string;
  readonly manifestId: DispatchManifestId;
  readonly custodianRef: CustodianRefId;
  readonly custodianName: string;
  readonly confirmedBy: ActorId;
  readonly confirmedAt: string;
  /** Optional planned/manual expected arrival date (`YYYY-MM-DD`); no live GPS/ETA. */
  readonly expectedArrivalDate: string | null;
}

export interface BatchTrackedReceiptLineEvidence {
  readonly trackingMode: 'batch_tracked';
  readonly receiptLineId: string;
  readonly lineId: TransferLineId;
  readonly productId: ProductId;
  readonly batchId: BatchId;
  /** Non-negative scaled integer strings; total accounted on line must be `> 0`. */
  readonly acceptedQty: string;
  readonly quarantinedQty: string;
  readonly rejectedOnArrivalQty: string;
  readonly discrepancyRefs: readonly TransferDiscrepancyId[];
}

export interface NonBatchReceiptLineEvidence {
  readonly trackingMode: 'non_batch';
  readonly receiptLineId: string;
  readonly lineId: TransferLineId;
  readonly productId: ProductId;
  readonly batchId: null;
  readonly acceptedQty: string;
  readonly quarantinedQty: string;
  readonly rejectedOnArrivalQty: string;
  readonly discrepancyRefs: readonly TransferDiscrepancyId[];
}

export type TransferReceiptLineEvidence =
  | BatchTrackedReceiptLineEvidence
  | NonBatchReceiptLineEvidence;

export interface TransferReceiptEvidence {
  readonly receiptId: TransferReceiptId;
  readonly manifestId: DispatchManifestId;
  readonly receivedBy: ActorId;
  readonly receivedAt: string;
  readonly lines: readonly TransferReceiptLineEvidence[];
  readonly note: string | null;
}

export interface TransferReconciliationEvidence {
  readonly reconciliationRef: TransferReconciliationId;
  readonly approvedBy: ActorId;
  readonly approvedAt: string;
  readonly resolvedDiscrepancyRefs: readonly TransferDiscrepancyId[];
  readonly unresolvedDiscrepancyCount: number;
  readonly allDispatchedQtyAccounted: boolean;
  readonly note: string | null;
}

export interface TransferEvidenceBundle {
  readonly approval: TransferApprovalEvidence | null;
  readonly rejection: TransferRejectionEvidence | null;
  readonly cancellation: TransferCancellationEvidence | null;
  readonly allocation: TransferAllocationEvidence | null;
  readonly dispatch: TransferDispatchEvidence | null;
  readonly custodyHandover: TransferCustodyHandoverEvidence | null;
  readonly reconciliation: TransferReconciliationEvidence | null;
}

// ---------------------------------------------------------------------------
// D. Aggregate State & Transition Audit Metadata
// ---------------------------------------------------------------------------

export interface TransferTransitionMetadata {
  /** Correlation metadata ONLY — NOT proof of database-enforced idempotency. */
  readonly commandId: TransferCommandId;
  readonly commandType: TransferCommandType;
  readonly actorId: ActorId;
  readonly occurredAt: string;
  readonly fromStatus: TransferLifecycleStatus;
  readonly toStatus: TransferLifecycleStatus;
  readonly fromRevision: number;
  readonly toRevision: number;
}

export interface TransferAggregate {
  readonly identity: TransferIdentity;
  readonly lines: readonly TransferLine[];
  readonly status: TransferLifecycleStatus;
  readonly revision: number;
  readonly evidence: TransferEvidenceBundle;
  readonly receipts: readonly TransferReceiptEvidence[];
  readonly lastTransition: TransferTransitionMetadata | null;
  /** Explicit non-execution invariants for this pure contract layer. */
  readonly isInventoryPosted: false;
  readonly hasPersistedReservation: false;
}

// ---------------------------------------------------------------------------
// E. Explicit Operational Commands (No Arbitrary State Assignment)
// ---------------------------------------------------------------------------

interface BaseTransferCommand {
  /** Correlation metadata ONLY — not DB idempotency proof. */
  readonly commandId: TransferCommandId;
  readonly actorId: ActorId;
  readonly occurredAt: string;
  readonly expectedRevision: number;
}

export interface SubmitTransferCommand extends BaseTransferCommand {
  readonly type: 'SUBMIT';
}

export interface ApproveTransferCommand extends BaseTransferCommand {
  readonly type: 'APPROVE';
  readonly evidence: TransferApprovalEvidence;
}

export interface RejectTransferCommand extends BaseTransferCommand {
  readonly type: 'REJECT';
  readonly evidence: TransferRejectionEvidence;
}

export interface AllocateTransferCommand extends BaseTransferCommand {
  readonly type: 'ALLOCATE';
  readonly evidence: TransferAllocationEvidence;
}

export interface ConfirmDispatchCommand extends BaseTransferCommand {
  readonly type: 'CONFIRM_DISPATCH';
  readonly evidence: TransferDispatchEvidence;
}

export interface ConfirmCustodyHandoverCommand extends BaseTransferCommand {
  readonly type: 'CONFIRM_CUSTODY_HANDOVER';
  readonly evidence: TransferCustodyHandoverEvidence;
}

export interface RecordPartialReceiptCommand extends BaseTransferCommand {
  readonly type: 'RECORD_PARTIAL_RECEIPT';
  readonly evidence: TransferReceiptEvidence;
}

export interface ConfirmFinalReceiptCommand extends BaseTransferCommand {
  readonly type: 'CONFIRM_FINAL_RECEIPT';
  readonly evidence: TransferReceiptEvidence;
  readonly reconciliation: TransferReconciliationEvidence;
}

export interface CancelTransferCommand extends BaseTransferCommand {
  readonly type: 'CANCEL';
  readonly evidence: TransferCancellationEvidence;
}

export type TransferCommand =
  | SubmitTransferCommand
  | ApproveTransferCommand
  | RejectTransferCommand
  | AllocateTransferCommand
  | ConfirmDispatchCommand
  | ConfirmCustodyHandoverCommand
  | RecordPartialReceiptCommand
  | ConfirmFinalReceiptCommand
  | CancelTransferCommand;

export type TransferCommandType = TransferCommand['type'];

// ---------------------------------------------------------------------------
// F. Deterministic Transition Matrix & Result Types
// ---------------------------------------------------------------------------

export const TRANSFER_TERMINAL_STATUSES: ReadonlySet<TransferLifecycleStatus> = new Set([
  TransferLifecycleStatus.Received,
  TransferLifecycleStatus.Rejected,
  TransferLifecycleStatus.Cancelled,
]);

export const TRANSFER_PRE_DISPATCH_STATUSES: ReadonlySet<TransferLifecycleStatus> = new Set([
  TransferLifecycleStatus.Draft,
  TransferLifecycleStatus.Submitted,
  TransferLifecycleStatus.Approved,
  TransferLifecycleStatus.Allocated,
]);

export const TRANSFER_ALLOWED_TRANSITIONS: Readonly<
  Record<
    TransferLifecycleStatus,
    Readonly<Partial<Record<TransferCommandType, TransferLifecycleStatus>>>
  >
> = Object.freeze({
  [TransferLifecycleStatus.Draft]: Object.freeze({
    SUBMIT: TransferLifecycleStatus.Submitted,
    CANCEL: TransferLifecycleStatus.Cancelled,
  }),
  [TransferLifecycleStatus.Submitted]: Object.freeze({
    APPROVE: TransferLifecycleStatus.Approved,
    REJECT: TransferLifecycleStatus.Rejected,
    CANCEL: TransferLifecycleStatus.Cancelled,
  }),
  [TransferLifecycleStatus.Approved]: Object.freeze({
    ALLOCATE: TransferLifecycleStatus.Allocated,
    CANCEL: TransferLifecycleStatus.Cancelled,
  }),
  [TransferLifecycleStatus.Allocated]: Object.freeze({
    CONFIRM_DISPATCH: TransferLifecycleStatus.Dispatched,
    CANCEL: TransferLifecycleStatus.Cancelled,
  }),
  [TransferLifecycleStatus.Dispatched]: Object.freeze({
    CONFIRM_CUSTODY_HANDOVER: TransferLifecycleStatus.InTransit,
  }),
  [TransferLifecycleStatus.InTransit]: Object.freeze({
    RECORD_PARTIAL_RECEIPT: TransferLifecycleStatus.PartiallyReceived,
    CONFIRM_FINAL_RECEIPT: TransferLifecycleStatus.Received,
  }),
  [TransferLifecycleStatus.PartiallyReceived]: Object.freeze({
    RECORD_PARTIAL_RECEIPT: TransferLifecycleStatus.PartiallyReceived,
    CONFIRM_FINAL_RECEIPT: TransferLifecycleStatus.Received,
  }),
  [TransferLifecycleStatus.Received]: Object.freeze({}),
  [TransferLifecycleStatus.Rejected]: Object.freeze({}),
  [TransferLifecycleStatus.Cancelled]: Object.freeze({}),
});

export interface TransferTransitionSuccess {
  readonly ok: true;
  readonly aggregate: TransferAggregate;
  readonly transition: TransferTransitionMetadata;
  readonly eventType: TransferEventType;
  /** Explicitly false: pure state machine never posts stock or locks DB rows. */
  readonly isInventoryPosted: false;
  readonly hasPersistedReservation: false;
  readonly idempotencyEnforced: false;
}

export interface TransferTransitionRejection {
  readonly ok: false;
  readonly code: TransferErrorCode;
  readonly message: string;
  readonly details?: Readonly<Record<string, string | number | boolean | null>>;
}

export type TransferTransitionResult =
  | TransferTransitionSuccess
  | TransferTransitionRejection;

// ---------------------------------------------------------------------------
// Internal Strict Validation Helpers
// ---------------------------------------------------------------------------

const CONTROL_CHAR_PATTERN = /[\u0000-\u001F\u007F]/;
const STRICT_PRINTABLE_ASCII_NO_EDGE_WS = /^[\x21-\x7E](?:[\x20-\x7E]*[\x21-\x7E])?$/;
const ISO_DATETIME_PATTERN =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;

const MAX_CODE_LENGTH = 64;
const MAX_TEXT_LENGTH = 500;
const MAX_NAME_LENGTH = 160;

const VALID_PRIORITIES = new Set<string>(Object.values(TransferPriority));
const VALID_STATUSES = new Set<string>(Object.values(TransferLifecycleStatus));
const VALID_COMMAND_TYPES = new Set<string>([
  'SUBMIT',
  'APPROVE',
  'REJECT',
  'ALLOCATE',
  'CONFIRM_DISPATCH',
  'CONFIRM_CUSTODY_HANDOVER',
  'RECORD_PARTIAL_RECEIPT',
  'CONFIRM_FINAL_RECEIPT',
  'CANCEL',
]);

const ALLOWED_IDENTITY_KEYS = new Set([
  'transferId',
  'tenantId',
  'transferCode',
  'sourceWarehouse',
  'destinationWarehouse',
  'reason',
  'priority',
  'requiredDate',
  'createdAt',
  'createdBy',
]);
const ALLOWED_LINE_KEYS = new Set(['lineId', 'productId', 'baseUnitId', 'requestedQty']);
const ALLOWED_ALLOCATION_PROPOSAL_KEYS = new Set([
  'trackingMode',
  'allocationId',
  'lineId',
  'productId',
  'batchId',
  'proposedQty',
  'isReservation',
  'isStockCommitment',
]);
const ALLOWED_APPROVAL_KEYS = new Set(['approvalRef', 'approvedBy', 'approvedAt', 'note']);
const ALLOWED_REJECTION_KEYS = new Set(['rejectionRef', 'rejectedBy', 'rejectedAt', 'reason']);
const ALLOWED_CANCELLATION_KEYS = new Set([
  'cancellationRef',
  'cancelledBy',
  'cancelledAt',
  'reason',
]);
const ALLOWED_ALLOCATION_EVIDENCE_KEYS = new Set([
  'allocationRef',
  'preparedBy',
  'preparedAt',
  'fefoPlanRef',
  'proposals',
]);
const ALLOWED_DISPATCH_LINE_KEYS = new Set([
  'trackingMode',
  'lineId',
  'productId',
  'batchId',
  'dispatchedQty',
]);
const ALLOWED_DISPATCH_KEYS = new Set([
  'manifestId',
  'dispatchedBy',
  'dispatchedAt',
  'dispatchedLines',
  'ledgerTransactionRef',
  'note',
]);
const ALLOWED_HANDOVER_KEYS = new Set([
  'handoverRef',
  'manifestId',
  'custodianRef',
  'custodianName',
  'confirmedBy',
  'confirmedAt',
  'expectedArrivalDate',
]);
const ALLOWED_RECEIPT_LINE_KEYS = new Set([
  'trackingMode',
  'receiptLineId',
  'lineId',
  'productId',
  'batchId',
  'acceptedQty',
  'quarantinedQty',
  'rejectedOnArrivalQty',
  'discrepancyRefs',
]);
const ALLOWED_RECEIPT_KEYS = new Set([
  'receiptId',
  'manifestId',
  'receivedBy',
  'receivedAt',
  'lines',
  'note',
]);
const ALLOWED_RECONCILIATION_KEYS = new Set([
  'reconciliationRef',
  'approvedBy',
  'approvedAt',
  'resolvedDiscrepancyRefs',
  'unresolvedDiscrepancyCount',
  'allDispatchedQtyAccounted',
  'note',
]);
const ALLOWED_EVIDENCE_BUNDLE_KEYS = new Set([
  'approval',
  'rejection',
  'cancellation',
  'allocation',
  'dispatch',
  'custodyHandover',
  'reconciliation',
]);
const ALLOWED_LAST_TRANSITION_KEYS = new Set([
  'commandId',
  'commandType',
  'actorId',
  'occurredAt',
  'fromStatus',
  'toStatus',
  'fromRevision',
  'toRevision',
]);
const ALLOWED_AGGREGATE_KEYS = new Set([
  'identity',
  'lines',
  'status',
  'revision',
  'evidence',
  'receipts',
  'lastTransition',
  'isInventoryPosted',
  'hasPersistedReservation',
]);
const ALLOWED_BASE_CMD_KEYS = new Set(['type', 'commandId', 'actorId', 'occurredAt', 'expectedRevision']);
const ALLOWED_CMD_WITH_EVIDENCE_KEYS = new Set([...ALLOWED_BASE_CMD_KEYS, 'evidence']);
const ALLOWED_FINAL_RECEIPT_CMD_KEYS = new Set([
  ...ALLOWED_BASE_CMD_KEYS,
  'evidence',
  'reconciliation',
]);

function fail(
  code: TransferErrorCode,
  message: string,
  details?: Readonly<Record<string, string | number | boolean | null>>,
): TransferDomainFailure {
  return { valid: false, code, message, ...(details ? { details } : {}) };
}

function reject(
  code: TransferErrorCode,
  message: string,
  details?: Readonly<Record<string, string | number | boolean | null>>,
): TransferTransitionRejection {
  return { ok: false, code, message, ...(details ? { details } : {}) };
}

function isPlainObject(raw: unknown): raw is Record<string, unknown> {
  return (
    raw !== null &&
    typeof raw === 'object' &&
    !Array.isArray(raw) &&
    (Object.getPrototypeOf(raw) === Object.prototype || Object.getPrototypeOf(raw) === null)
  );
}

function assertAllowedKeys(
  obj: Record<string, unknown>,
  allowed: ReadonlySet<string>,
  context: string,
): TransferDomainFailure | null {
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) {
      return fail(
        TransferErrorCode.UnknownField,
        `Unexpected field "${key}" in ${context}.`,
        { field: key, context },
      );
    }
  }
  return null;
}

function validateStrictId(raw: unknown, fieldName: string): TransferValidationResult<string> {
  const res = validateBatchIdentifierStrict(raw, fieldName);
  if (!res.valid) {
    return fail(TransferErrorCode.ValidationError, res.message, { field: fieldName });
  }
  return { valid: true, value: res.value };
}

function validateText(
  raw: unknown,
  fieldName: string,
  maxLength: number,
): TransferValidationResult<string> {
  if (typeof raw !== 'string') {
    return fail(TransferErrorCode.ValidationError, `${fieldName} must be a non-empty string.`, {
      field: fieldName,
    });
  }
  if (raw.length === 0 || raw !== raw.trim()) {
    return fail(
      TransferErrorCode.ValidationError,
      `${fieldName} cannot be empty or contain leading/trailing whitespace.`,
      { field: fieldName },
    );
  }
  if (CONTROL_CHAR_PATTERN.test(raw)) {
    return fail(
      TransferErrorCode.ValidationError,
      `${fieldName} cannot contain control characters.`,
      { field: fieldName },
    );
  }
  if (raw.length > maxLength) {
    return fail(
      TransferErrorCode.ValidationError,
      `${fieldName} exceeds maximum length of ${maxLength}.`,
      { field: fieldName, maxLength },
    );
  }
  return { valid: true, value: raw };
}

function validateOptionalText(
  raw: unknown,
  fieldName: string,
  maxLength: number,
): TransferValidationResult<string | null> {
  if (raw === null) return { valid: true, value: null };
  return validateText(raw, fieldName, maxLength);
}

function validateCode(raw: unknown, fieldName: string): TransferValidationResult<string> {
  if (
    typeof raw !== 'string' ||
    raw.length === 0 ||
    raw.length > MAX_CODE_LENGTH ||
    !STRICT_PRINTABLE_ASCII_NO_EDGE_WS.test(raw)
  ) {
    return fail(
      TransferErrorCode.ValidationError,
      `${fieldName} must be 1–${MAX_CODE_LENGTH} printable ASCII characters without leading/trailing whitespace or control characters.`,
      { field: fieldName, maxLength: MAX_CODE_LENGTH },
    );
  }
  return { valid: true, value: raw };
}

function validateTimestamp(raw: unknown, fieldName: string): TransferValidationResult<string> {
  if (typeof raw !== 'string' || !ISO_DATETIME_PATTERN.test(raw) || Number.isNaN(Date.parse(raw))) {
    return fail(
      TransferErrorCode.ValidationError,
      `${fieldName} must be a valid ISO-8601 timestamp with timezone offset or Z.`,
      { field: fieldName },
    );
  }
  return { valid: true, value: raw };
}

function validateDateOnlyField(raw: unknown, fieldName: string): TransferValidationResult<string> {
  const res = validateIsoDateOnly(raw, fieldName);
  if (!res.valid) {
    return fail(TransferErrorCode.ValidationError, res.message, { field: fieldName });
  }
  return { valid: true, value: res.value };
}

function validateRevision(raw: unknown, fieldName: string): TransferValidationResult<number> {
  if (typeof raw !== 'number' || !Number.isSafeInteger(raw) || raw < 1) {
    return fail(
      TransferErrorCode.ValidationError,
      `${fieldName} must be a positive safe integer (>= 1).`,
      { field: fieldName },
    );
  }
  return { valid: true, value: raw };
}

function validatePositiveScaledQty(
  raw: unknown,
  fieldName: string,
): TransferValidationResult<ScaledQuantity> {
  const res = parseInventoryScaledQuantity(raw, { allowNegative: false, fieldName });
  if (!res.valid) {
    return fail(TransferErrorCode.QuantityInvalid, res.message, { field: fieldName });
  }
  if (res.value <= 0n) {
    return fail(
      TransferErrorCode.QuantityInvalid,
      `${fieldName} must be strictly positive (> 0).`,
      { field: fieldName },
    );
  }
  return { valid: true, value: res.value };
}

function validateNonNegativeScaledQty(
  raw: unknown,
  fieldName: string,
): TransferValidationResult<ScaledQuantity> {
  const res = parseInventoryScaledQuantity(raw, { allowNegative: false, fieldName });
  if (!res.valid) {
    return fail(TransferErrorCode.QuantityInvalid, res.message, { field: fieldName });
  }
  return { valid: true, value: res.value };
}

function positionKey(lineId: string, trackingMode: TransferTrackingMode, batchId: string | null): string {
  return JSON.stringify([lineId, trackingMode, batchId]);
}

function validateDiscrepancyRefArray(
  raw: unknown,
  fieldName: string,
): TransferValidationResult<readonly TransferDiscrepancyId[]> {
  if (!Array.isArray(raw)) {
    return fail(TransferErrorCode.ValidationError, `${fieldName} must be an array.`, {
      field: fieldName,
    });
  }
  const seen = new Set<string>();
  const out: TransferDiscrepancyId[] = [];
  for (let i = 0; i < raw.length; i += 1) {
    const idRes = validateStrictId(raw[i], `${fieldName}[${i}]`);
    if (!idRes.valid) return idRes;
    if (seen.has(idRes.value)) {
      return fail(
        TransferErrorCode.ValidationError,
        `Duplicate discrepancy reference "${idRes.value}" in ${fieldName}.`,
        { field: `${fieldName}[${i}]` },
      );
    }
    seen.add(idRes.value);
    out.push(asTransferDiscrepancyId(idRes.value));
  }
  return { valid: true, value: Object.freeze(out) };
}

// ---------------------------------------------------------------------------
// Public Helper Queries
// ---------------------------------------------------------------------------

export function isTerminalTransferStatus(status: TransferLifecycleStatus): boolean {
  return TRANSFER_TERMINAL_STATUSES.has(status);
}

export function isPreDispatchTransferStatus(status: TransferLifecycleStatus): boolean {
  return TRANSFER_PRE_DISPATCH_STATUSES.has(status);
}

export function getAllowedTransferCommands(
  status: TransferLifecycleStatus,
): readonly TransferCommandType[] {
  const table = TRANSFER_ALLOWED_TRANSITIONS[status];
  return table ? (Object.keys(table) as TransferCommandType[]) : [];
}

// ---------------------------------------------------------------------------
// Public Structural Validators
// ---------------------------------------------------------------------------

export function validateTransferIdentity(raw: unknown): TransferValidationResult<TransferIdentity> {
  if (!isPlainObject(raw)) {
    return fail(TransferErrorCode.ValidationError, 'TransferIdentity must be a plain object.');
  }
  const unknownErr = assertAllowedKeys(raw, ALLOWED_IDENTITY_KEYS, 'TransferIdentity');
  if (unknownErr) return unknownErr;

  const transferIdRes = validateStrictId(raw.transferId, 'transferId');
  if (!transferIdRes.valid) return transferIdRes;

  const tenantIdRes = validateStrictId(raw.tenantId, 'tenantId');
  if (!tenantIdRes.valid) return tenantIdRes;

  const codeRes = validateCode(raw.transferCode, 'transferCode');
  if (!codeRes.valid) return codeRes;

  const sourceRes = validateWarehouseAttributionRef(raw.sourceWarehouse);
  if (!sourceRes.valid) {
    return fail(TransferErrorCode.ValidationError, `sourceWarehouse: ${sourceRes.message}`, {
      field: 'sourceWarehouse',
    });
  }
  const destRes = validateWarehouseAttributionRef(raw.destinationWarehouse);
  if (!destRes.valid) {
    return fail(TransferErrorCode.ValidationError, `destinationWarehouse: ${destRes.message}`, {
      field: 'destinationWarehouse',
    });
  }
  if (
    sourceRes.value.tenantId !== tenantIdRes.value ||
    destRes.value.tenantId !== tenantIdRes.value
  ) {
    return fail(
      TransferErrorCode.TenantMismatch,
      'Source and destination warehouse tenantId must match transfer tenantId.',
    );
  }
  if (sourceRes.value.warehouseId === destRes.value.warehouseId) {
    return fail(
      TransferErrorCode.SameWarehouse,
      'Source and destination warehouses must be distinct.',
      { warehouseId: sourceRes.value.warehouseId },
    );
  }

  const reasonRes = validateText(raw.reason, 'reason', MAX_TEXT_LENGTH);
  if (!reasonRes.valid) return reasonRes;

  if (typeof raw.priority !== 'string' || !VALID_PRIORITIES.has(raw.priority)) {
    return fail(TransferErrorCode.ValidationError, 'priority must be low, normal, high, or urgent.', {
      field: 'priority',
    });
  }

  const requiredDateRes = validateDateOnlyField(raw.requiredDate, 'requiredDate');
  if (!requiredDateRes.valid) return requiredDateRes;

  const createdAtRes = validateTimestamp(raw.createdAt, 'createdAt');
  if (!createdAtRes.valid) return createdAtRes;

  const createdByRes = validateStrictId(raw.createdBy, 'createdBy');
  if (!createdByRes.valid) return createdByRes;

  return {
    valid: true,
    value: Object.freeze({
      transferId: asTransferId(transferIdRes.value),
      tenantId: tenantIdRes.value as TenantId,
      transferCode: codeRes.value,
      sourceWarehouse: sourceRes.value,
      destinationWarehouse: destRes.value,
      reason: reasonRes.value,
      priority: raw.priority as TransferPriority,
      requiredDate: requiredDateRes.value,
      createdAt: createdAtRes.value,
      createdBy: createdByRes.value as ActorId,
    }),
  };
}

export function validateTransferLines(
  raw: unknown,
): TransferValidationResult<readonly TransferLine[]> {
  if (!Array.isArray(raw) || raw.length === 0) {
    return fail(TransferErrorCode.ValidationError, 'lines must be a non-empty array.');
  }
  const seenLineIds = new Set<string>();
  const lines: TransferLine[] = [];
  for (let i = 0; i < raw.length; i += 1) {
    const item = raw[i];
    if (!isPlainObject(item)) {
      return fail(TransferErrorCode.ValidationError, `lines[${i}] must be a plain object.`);
    }
    const unknownErr = assertAllowedKeys(item, ALLOWED_LINE_KEYS, `lines[${i}]`);
    if (unknownErr) return unknownErr;

    const lineIdRes = validateStrictId(item.lineId, `lines[${i}].lineId`);
    if (!lineIdRes.valid) return lineIdRes;
    if (seenLineIds.has(lineIdRes.value)) {
      return fail(
        TransferErrorCode.DuplicateLine,
        `Duplicate transfer lineId "${lineIdRes.value}".`,
        { lineId: lineIdRes.value },
      );
    }
    seenLineIds.add(lineIdRes.value);

    const productIdRes = validateStrictId(item.productId, `lines[${i}].productId`);
    if (!productIdRes.valid) return productIdRes;

    const baseUnitIdRes = validateStrictId(item.baseUnitId, `lines[${i}].baseUnitId`);
    if (!baseUnitIdRes.valid) return baseUnitIdRes;

    const qtyRes = validatePositiveScaledQty(item.requestedQty, `lines[${i}].requestedQty`);
    if (!qtyRes.valid) return qtyRes;

    lines.push(
      Object.freeze({
        lineId: asTransferLineId(lineIdRes.value),
        productId: productIdRes.value as ProductId,
        baseUnitId: baseUnitIdRes.value as UnitId,
        requestedQty: serializeScaledQuantity(qtyRes.value),
      }),
    );
  }
  return { valid: true, value: Object.freeze(lines) };
}

function validateApprovalEvidence(
  raw: unknown,
): TransferValidationResult<TransferApprovalEvidence> {
  if (!isPlainObject(raw)) {
    return fail(TransferErrorCode.MissingEvidence, 'Approval evidence must be a plain object.');
  }
  const unknownErr = assertAllowedKeys(raw, ALLOWED_APPROVAL_KEYS, 'TransferApprovalEvidence');
  if (unknownErr) return unknownErr;

  const refRes = validateStrictId(raw.approvalRef, 'evidence.approvalRef');
  if (!refRes.valid) return refRes;
  const byRes = validateStrictId(raw.approvedBy, 'evidence.approvedBy');
  if (!byRes.valid) return byRes;
  const atRes = validateTimestamp(raw.approvedAt, 'evidence.approvedAt');
  if (!atRes.valid) return atRes;
  const noteRes = validateOptionalText(raw.note, 'evidence.note', MAX_TEXT_LENGTH);
  if (!noteRes.valid) return noteRes;

  return {
    valid: true,
    value: Object.freeze({
      approvalRef: refRes.value,
      approvedBy: byRes.value as ActorId,
      approvedAt: atRes.value,
      note: noteRes.value,
    }),
  };
}

function validateRejectionEvidence(
  raw: unknown,
): TransferValidationResult<TransferRejectionEvidence> {
  if (!isPlainObject(raw)) {
    return fail(TransferErrorCode.MissingEvidence, 'Rejection evidence must be a plain object.');
  }
  const unknownErr = assertAllowedKeys(raw, ALLOWED_REJECTION_KEYS, 'TransferRejectionEvidence');
  if (unknownErr) return unknownErr;

  const refRes = validateStrictId(raw.rejectionRef, 'evidence.rejectionRef');
  if (!refRes.valid) return refRes;
  const byRes = validateStrictId(raw.rejectedBy, 'evidence.rejectedBy');
  if (!byRes.valid) return byRes;
  const atRes = validateTimestamp(raw.rejectedAt, 'evidence.rejectedAt');
  if (!atRes.valid) return atRes;
  const reasonRes = validateText(raw.reason, 'evidence.reason', MAX_TEXT_LENGTH);
  if (!reasonRes.valid) return reasonRes;

  return {
    valid: true,
    value: Object.freeze({
      rejectionRef: refRes.value,
      rejectedBy: byRes.value as ActorId,
      rejectedAt: atRes.value,
      reason: reasonRes.value,
    }),
  };
}

function validateCancellationEvidence(
  raw: unknown,
): TransferValidationResult<TransferCancellationEvidence> {
  if (!isPlainObject(raw)) {
    return fail(TransferErrorCode.MissingEvidence, 'Cancellation evidence must be a plain object.');
  }
  const unknownErr = assertAllowedKeys(
    raw,
    ALLOWED_CANCELLATION_KEYS,
    'TransferCancellationEvidence',
  );
  if (unknownErr) return unknownErr;

  const refRes = validateStrictId(raw.cancellationRef, 'evidence.cancellationRef');
  if (!refRes.valid) return refRes;
  const byRes = validateStrictId(raw.cancelledBy, 'evidence.cancelledBy');
  if (!byRes.valid) return byRes;
  const atRes = validateTimestamp(raw.cancelledAt, 'evidence.cancelledAt');
  if (!atRes.valid) return atRes;
  const reasonRes = validateText(raw.reason, 'evidence.reason', MAX_TEXT_LENGTH);
  if (!reasonRes.valid) return reasonRes;

  return {
    valid: true,
    value: Object.freeze({
      cancellationRef: refRes.value,
      cancelledBy: byRes.value as ActorId,
      cancelledAt: atRes.value,
      reason: reasonRes.value,
    }),
  };
}

function validateAllocationEvidence(
  raw: unknown,
  lineMap: ReadonlyMap<string, { readonly productId: ProductId; readonly requestedQty: ScaledQuantity }>,
): TransferValidationResult<TransferAllocationEvidence> {
  if (!isPlainObject(raw)) {
    return fail(TransferErrorCode.MissingEvidence, 'Allocation evidence must be a plain object.');
  }
  const unknownErr = assertAllowedKeys(
    raw,
    ALLOWED_ALLOCATION_EVIDENCE_KEYS,
    'TransferAllocationEvidence',
  );
  if (unknownErr) return unknownErr;

  const refRes = validateStrictId(raw.allocationRef, 'evidence.allocationRef');
  if (!refRes.valid) return refRes;
  const byRes = validateStrictId(raw.preparedBy, 'evidence.preparedBy');
  if (!byRes.valid) return byRes;
  const atRes = validateTimestamp(raw.preparedAt, 'evidence.preparedAt');
  if (!atRes.valid) return atRes;

  let fefoPlanRef: string | null = null;
  if (raw.fefoPlanRef !== null) {
    const fefoRes = validateStrictId(raw.fefoPlanRef, 'evidence.fefoPlanRef');
    if (!fefoRes.valid) return fefoRes;
    fefoPlanRef = fefoRes.value;
  }

  if (!Array.isArray(raw.proposals) || raw.proposals.length === 0) {
    return fail(
      TransferErrorCode.MissingEvidence,
      'Allocation evidence requires at least one proposed allocation.',
    );
  }

  const seenAllocIds = new Set<string>();
  const lineTotals = new Map<string, ScaledQuantity>();
  const proposals: TransferAllocationProposal[] = [];

  for (let i = 0; i < raw.proposals.length; i += 1) {
    const p = raw.proposals[i];
    if (!isPlainObject(p)) {
      return fail(TransferErrorCode.ValidationError, `evidence.proposals[${i}] must be a plain object.`);
    }
    const pUnknown = assertAllowedKeys(
      p,
      ALLOWED_ALLOCATION_PROPOSAL_KEYS,
      `evidence.proposals[${i}]`,
    );
    if (pUnknown) return pUnknown;

    // Non-negotiable P3.7.2-A invariant: allocation proposal is NEVER a reservation or commitment.
    if (p.isReservation !== false || p.isStockCommitment !== false) {
      return fail(
        TransferErrorCode.ReservationSemanticsViolation,
        'Transfer allocation proposal must explicitly set isReservation: false and isStockCommitment: false.',
        { index: i },
      );
    }

    const allocIdRes = validateStrictId(p.allocationId, `evidence.proposals[${i}].allocationId`);
    if (!allocIdRes.valid) return allocIdRes;
    if (seenAllocIds.has(allocIdRes.value)) {
      return fail(
        TransferErrorCode.DuplicateAllocation,
        `Duplicate transfer allocationId "${allocIdRes.value}".`,
        { allocationId: allocIdRes.value },
      );
    }
    seenAllocIds.add(allocIdRes.value);

    const lineIdRes = validateStrictId(p.lineId, `evidence.proposals[${i}].lineId`);
    if (!lineIdRes.valid) return lineIdRes;
    const lineMeta = lineMap.get(lineIdRes.value);
    if (!lineMeta) {
      return fail(
        TransferErrorCode.LineNotFound,
        `Allocation references unknown transfer lineId "${lineIdRes.value}".`,
        { lineId: lineIdRes.value },
      );
    }

    const productIdRes = validateStrictId(p.productId, `evidence.proposals[${i}].productId`);
    if (!productIdRes.valid) return productIdRes;
    if (productIdRes.value !== lineMeta.productId) {
      return fail(
        TransferErrorCode.ValidationError,
        `Allocation productId "${productIdRes.value}" does not match line "${lineIdRes.value}".`,
        { lineId: lineIdRes.value },
      );
    }

    const qtyRes = validatePositiveScaledQty(p.proposedQty, `evidence.proposals[${i}].proposedQty`);
    if (!qtyRes.valid) return qtyRes;

    const prevTotal = lineTotals.get(lineIdRes.value) ?? asScaledQuantity(0n);
    const nextTotal = addQuantity(prevTotal, qtyRes.value);
    if (nextTotal > lineMeta.requestedQty) {
      return fail(
        TransferErrorCode.QuantityExceeded,
        `Proposed allocation total exceeds requestedQty for line "${lineIdRes.value}".`,
        { lineId: lineIdRes.value },
      );
    }
    lineTotals.set(lineIdRes.value, nextTotal);

    if (p.trackingMode === 'batch_tracked') {
      const batchIdRes = validateStrictId(p.batchId, `evidence.proposals[${i}].batchId`);
      if (!batchIdRes.valid) {
        return fail(
          TransferErrorCode.BatchIdentityMismatch,
          'batch_tracked allocation proposal requires an explicit valid batchId.',
          { index: i },
        );
      }
      proposals.push(
        Object.freeze({
          trackingMode: 'batch_tracked',
          allocationId: asTransferAllocationId(allocIdRes.value),
          lineId: asTransferLineId(lineIdRes.value),
          productId: productIdRes.value as ProductId,
          batchId: batchIdRes.value as BatchId,
          proposedQty: serializeScaledQuantity(qtyRes.value),
          isReservation: false,
          isStockCommitment: false,
        }),
      );
    } else if (p.trackingMode === 'non_batch') {
      if (p.batchId !== null) {
        return fail(
          TransferErrorCode.BatchIdentityMismatch,
          'non_batch allocation proposal requires batchId to be explicitly null.',
          { index: i },
        );
      }
      proposals.push(
        Object.freeze({
          trackingMode: 'non_batch',
          allocationId: asTransferAllocationId(allocIdRes.value),
          lineId: asTransferLineId(lineIdRes.value),
          productId: productIdRes.value as ProductId,
          batchId: null,
          proposedQty: serializeScaledQuantity(qtyRes.value),
          isReservation: false,
          isStockCommitment: false,
        }),
      );
    } else {
      return fail(
        TransferErrorCode.BatchIdentityMismatch,
        'trackingMode must be "batch_tracked" or "non_batch".',
        { index: i },
      );
    }
  }

  return {
    valid: true,
    value: Object.freeze({
      allocationRef: refRes.value,
      preparedBy: byRes.value as ActorId,
      preparedAt: atRes.value,
      fefoPlanRef,
      proposals: Object.freeze(proposals),
    }),
  };
}

function validateDispatchEvidence(
  raw: unknown,
  lineMap: ReadonlyMap<string, { readonly productId: ProductId; readonly requestedQty: ScaledQuantity }>,
): TransferValidationResult<TransferDispatchEvidence> {
  if (!isPlainObject(raw)) {
    return fail(TransferErrorCode.MissingEvidence, 'Dispatch evidence must be a plain object.');
  }
  const unknownErr = assertAllowedKeys(raw, ALLOWED_DISPATCH_KEYS, 'TransferDispatchEvidence');
  if (unknownErr) return unknownErr;

  const manifestIdRes = validateStrictId(raw.manifestId, 'evidence.manifestId');
  if (!manifestIdRes.valid) return manifestIdRes;
  const byRes = validateStrictId(raw.dispatchedBy, 'evidence.dispatchedBy');
  if (!byRes.valid) return byRes;
  const atRes = validateTimestamp(raw.dispatchedAt, 'evidence.dispatchedAt');
  if (!atRes.valid) return atRes;
  const noteRes = validateOptionalText(raw.note, 'evidence.note', MAX_TEXT_LENGTH);
  if (!noteRes.valid) return noteRes;

  let ledgerTransactionRef: InventoryTransactionId | null = null;
  if (raw.ledgerTransactionRef !== null) {
    const txRes = validateStrictId(raw.ledgerTransactionRef, 'evidence.ledgerTransactionRef');
    if (!txRes.valid) return txRes;
    ledgerTransactionRef = txRes.value as InventoryTransactionId;
  }

  if (!Array.isArray(raw.dispatchedLines) || raw.dispatchedLines.length === 0) {
    return fail(
      TransferErrorCode.MissingEvidence,
      'Dispatch evidence requires at least one dispatched line.',
    );
  }

  const seenPositions = new Set<string>();
  const dispatchedLines: TransferDispatchedLineRef[] = [];

  for (let i = 0; i < raw.dispatchedLines.length; i += 1) {
    const d = raw.dispatchedLines[i];
    if (!isPlainObject(d)) {
      return fail(TransferErrorCode.ValidationError, `evidence.dispatchedLines[${i}] must be a plain object.`);
    }
    const dUnknown = assertAllowedKeys(d, ALLOWED_DISPATCH_LINE_KEYS, `evidence.dispatchedLines[${i}]`);
    if (dUnknown) return dUnknown;

    const lineIdRes = validateStrictId(d.lineId, `evidence.dispatchedLines[${i}].lineId`);
    if (!lineIdRes.valid) return lineIdRes;
    const lineMeta = lineMap.get(lineIdRes.value);
    if (!lineMeta) {
      return fail(
        TransferErrorCode.LineNotFound,
        `Dispatch references unknown transfer lineId "${lineIdRes.value}".`,
        { lineId: lineIdRes.value },
      );
    }

    const productIdRes = validateStrictId(d.productId, `evidence.dispatchedLines[${i}].productId`);
    if (!productIdRes.valid) return productIdRes;
    if (productIdRes.value !== lineMeta.productId) {
      return fail(
        TransferErrorCode.ValidationError,
        `Dispatch productId "${productIdRes.value}" does not match line "${lineIdRes.value}".`,
      );
    }

    const qtyRes = validatePositiveScaledQty(d.dispatchedQty, `evidence.dispatchedLines[${i}].dispatchedQty`);
    if (!qtyRes.valid) return qtyRes;

    if (d.trackingMode === 'batch_tracked') {
      const batchIdRes = validateStrictId(d.batchId, `evidence.dispatchedLines[${i}].batchId`);
      if (!batchIdRes.valid) {
        return fail(
          TransferErrorCode.BatchIdentityMismatch,
          'batch_tracked dispatched line requires an explicit valid batchId.',
          { index: i },
        );
      }
      const key = positionKey(lineIdRes.value, 'batch_tracked', batchIdRes.value);
      if (seenPositions.has(key)) {
        return fail(
          TransferErrorCode.DuplicateLine,
          `Duplicate dispatched position for line "${lineIdRes.value}" and batch "${batchIdRes.value}".`,
        );
      }
      seenPositions.add(key);
      dispatchedLines.push(
        Object.freeze({
          trackingMode: 'batch_tracked',
          lineId: asTransferLineId(lineIdRes.value),
          productId: productIdRes.value as ProductId,
          batchId: batchIdRes.value as BatchId,
          dispatchedQty: serializeScaledQuantity(qtyRes.value),
        }),
      );
    } else if (d.trackingMode === 'non_batch') {
      if (d.batchId !== null) {
        return fail(
          TransferErrorCode.BatchIdentityMismatch,
          'non_batch dispatched line requires batchId to be explicitly null.',
          { index: i },
        );
      }
      const key = positionKey(lineIdRes.value, 'non_batch', null);
      if (seenPositions.has(key)) {
        return fail(
          TransferErrorCode.DuplicateLine,
          `Duplicate non_batch dispatched position for line "${lineIdRes.value}".`,
        );
      }
      seenPositions.add(key);
      dispatchedLines.push(
        Object.freeze({
          trackingMode: 'non_batch',
          lineId: asTransferLineId(lineIdRes.value),
          productId: productIdRes.value as ProductId,
          batchId: null,
          dispatchedQty: serializeScaledQuantity(qtyRes.value),
        }),
      );
    } else {
      return fail(
        TransferErrorCode.BatchIdentityMismatch,
        'trackingMode must be "batch_tracked" or "non_batch".',
        { index: i },
      );
    }
  }

  return {
    valid: true,
    value: Object.freeze({
      manifestId: asDispatchManifestId(manifestIdRes.value),
      dispatchedBy: byRes.value as ActorId,
      dispatchedAt: atRes.value,
      dispatchedLines: Object.freeze(dispatchedLines),
      ledgerTransactionRef,
      note: noteRes.value,
    }),
  };
}

function validateCustodyHandoverEvidence(
  raw: unknown,
  expectedManifestId: DispatchManifestId,
): TransferValidationResult<TransferCustodyHandoverEvidence> {
  if (!isPlainObject(raw)) {
    return fail(
      TransferErrorCode.MissingEvidence,
      'Custody handover evidence must be a plain object.',
    );
  }
  const unknownErr = assertAllowedKeys(
    raw,
    ALLOWED_HANDOVER_KEYS,
    'TransferCustodyHandoverEvidence',
  );
  if (unknownErr) return unknownErr;

  const refRes = validateStrictId(raw.handoverRef, 'evidence.handoverRef');
  if (!refRes.valid) return refRes;
  const manifestRes = validateStrictId(raw.manifestId, 'evidence.manifestId');
  if (!manifestRes.valid) return manifestRes;
  if (manifestRes.value !== expectedManifestId) {
    return fail(
      TransferErrorCode.ManifestMismatch,
      `Custody handover manifestId "${manifestRes.value}" does not match dispatched manifestId "${expectedManifestId}".`,
    );
  }
  const custodianRes = validateStrictId(raw.custodianRef, 'evidence.custodianRef');
  if (!custodianRes.valid) return custodianRes;
  const nameRes = validateText(raw.custodianName, 'evidence.custodianName', MAX_NAME_LENGTH);
  if (!nameRes.valid) return nameRes;
  const byRes = validateStrictId(raw.confirmedBy, 'evidence.confirmedBy');
  if (!byRes.valid) return byRes;
  const atRes = validateTimestamp(raw.confirmedAt, 'evidence.confirmedAt');
  if (!atRes.valid) return atRes;

  let expectedArrivalDate: string | null = null;
  if (raw.expectedArrivalDate !== null) {
    const dateRes = validateDateOnlyField(raw.expectedArrivalDate, 'evidence.expectedArrivalDate');
    if (!dateRes.valid) return dateRes;
    expectedArrivalDate = dateRes.value;
  }

  return {
    valid: true,
    value: Object.freeze({
      handoverRef: refRes.value,
      manifestId: asDispatchManifestId(manifestRes.value),
      custodianRef: asCustodianRefId(custodianRes.value),
      custodianName: nameRes.value,
      confirmedBy: byRes.value as ActorId,
      confirmedAt: atRes.value,
      expectedArrivalDate,
    }),
  };
}

function validateReceiptEvidence(
  raw: unknown,
  expectedManifestId: DispatchManifestId,
  existingReceiptIds: ReadonlySet<string>,
  dispatchedTotals: ReadonlyMap<string, { readonly productId: ProductId; readonly dispatchedQty: ScaledQuantity }>,
): TransferValidationResult<TransferReceiptEvidence> {
  if (!isPlainObject(raw)) {
    return fail(TransferErrorCode.MissingEvidence, 'Receipt evidence must be a plain object.');
  }
  const unknownErr = assertAllowedKeys(raw, ALLOWED_RECEIPT_KEYS, 'TransferReceiptEvidence');
  if (unknownErr) return unknownErr;

  const receiptIdRes = validateStrictId(raw.receiptId, 'evidence.receiptId');
  if (!receiptIdRes.valid) return receiptIdRes;
  if (existingReceiptIds.has(receiptIdRes.value)) {
    return fail(
      TransferErrorCode.DuplicateReceipt,
      `Duplicate receiptId "${receiptIdRes.value}".`,
      { receiptId: receiptIdRes.value },
    );
  }
  const manifestRes = validateStrictId(raw.manifestId, 'evidence.manifestId');
  if (!manifestRes.valid) return manifestRes;
  if (manifestRes.value !== expectedManifestId) {
    return fail(
      TransferErrorCode.ManifestMismatch,
      `Receipt manifestId "${manifestRes.value}" does not match dispatched manifestId "${expectedManifestId}".`,
    );
  }
  const byRes = validateStrictId(raw.receivedBy, 'evidence.receivedBy');
  if (!byRes.valid) return byRes;
  const atRes = validateTimestamp(raw.receivedAt, 'evidence.receivedAt');
  if (!atRes.valid) return atRes;
  const noteRes = validateOptionalText(raw.note, 'evidence.note', MAX_TEXT_LENGTH);
  if (!noteRes.valid) return noteRes;

  if (!Array.isArray(raw.lines) || raw.lines.length === 0) {
    return fail(
      TransferErrorCode.MissingEvidence,
      'Receipt evidence requires at least one receipt line.',
    );
  }

  const seenReceiptLineIds = new Set<string>();
  const lines: TransferReceiptLineEvidence[] = [];

  for (let i = 0; i < raw.lines.length; i += 1) {
    const l = raw.lines[i];
    if (!isPlainObject(l)) {
      return fail(TransferErrorCode.ValidationError, `evidence.lines[${i}] must be a plain object.`);
    }
    const lUnknown = assertAllowedKeys(l, ALLOWED_RECEIPT_LINE_KEYS, `evidence.lines[${i}]`);
    if (lUnknown) return lUnknown;

    const rLineIdRes = validateStrictId(l.receiptLineId, `evidence.lines[${i}].receiptLineId`);
    if (!rLineIdRes.valid) return rLineIdRes;
    if (seenReceiptLineIds.has(rLineIdRes.value)) {
      return fail(
        TransferErrorCode.DuplicateLine,
        `Duplicate receiptLineId "${rLineIdRes.value}".`,
      );
    }
    seenReceiptLineIds.add(rLineIdRes.value);

    const lineIdRes = validateStrictId(l.lineId, `evidence.lines[${i}].lineId`);
    if (!lineIdRes.valid) return lineIdRes;
    const productIdRes = validateStrictId(l.productId, `evidence.lines[${i}].productId`);
    if (!productIdRes.valid) return productIdRes;

    const acceptedRes = validateNonNegativeScaledQty(l.acceptedQty, `evidence.lines[${i}].acceptedQty`);
    if (!acceptedRes.valid) return acceptedRes;
    const quarantinedRes = validateNonNegativeScaledQty(
      l.quarantinedQty,
      `evidence.lines[${i}].quarantinedQty`,
    );
    if (!quarantinedRes.valid) return quarantinedRes;
    const rejectedRes = validateNonNegativeScaledQty(
      l.rejectedOnArrivalQty,
      `evidence.lines[${i}].rejectedOnArrivalQty`,
    );
    if (!rejectedRes.valid) return rejectedRes;

    const lineSum = addQuantity(
      addQuantity(acceptedRes.value, quarantinedRes.value),
      rejectedRes.value,
    );
    if (lineSum <= 0n) {
      return fail(
        TransferErrorCode.QuantityInvalid,
        `evidence.lines[${i}] total accounted quantity (accepted + quarantined + rejectedOnArrival) must be strictly positive (> 0).`,
        { index: i },
      );
    }

    const discRes = validateDiscrepancyRefArray(
      l.discrepancyRefs,
      `evidence.lines[${i}].discrepancyRefs`,
    );
    if (!discRes.valid) return discRes;

    if (l.trackingMode === 'batch_tracked') {
      const batchIdRes = validateStrictId(l.batchId, `evidence.lines[${i}].batchId`);
      if (!batchIdRes.valid) {
        return fail(
          TransferErrorCode.BatchIdentityMismatch,
          'batch_tracked receipt line requires an explicit valid batchId.',
          { index: i },
        );
      }
      const key = positionKey(lineIdRes.value, 'batch_tracked', batchIdRes.value);
      const dispatched = dispatchedTotals.get(key);
      if (!dispatched || dispatched.productId !== productIdRes.value) {
        return fail(
          TransferErrorCode.LineNotFound,
          `Receipt line does not match any dispatched batch_tracked position (${lineIdRes.value} / ${batchIdRes.value}).`,
        );
      }
      lines.push(
        Object.freeze({
          trackingMode: 'batch_tracked',
          receiptLineId: rLineIdRes.value,
          lineId: asTransferLineId(lineIdRes.value),
          productId: productIdRes.value as ProductId,
          batchId: batchIdRes.value as BatchId,
          acceptedQty: serializeScaledQuantity(acceptedRes.value),
          quarantinedQty: serializeScaledQuantity(quarantinedRes.value),
          rejectedOnArrivalQty: serializeScaledQuantity(rejectedRes.value),
          discrepancyRefs: discRes.value,
        }),
      );
    } else if (l.trackingMode === 'non_batch') {
      if (l.batchId !== null) {
        return fail(
          TransferErrorCode.BatchIdentityMismatch,
          'non_batch receipt line requires batchId to be explicitly null.',
          { index: i },
        );
      }
      const key = positionKey(lineIdRes.value, 'non_batch', null);
      const dispatched = dispatchedTotals.get(key);
      if (!dispatched || dispatched.productId !== productIdRes.value) {
        return fail(
          TransferErrorCode.LineNotFound,
          `Receipt line does not match any dispatched non_batch position (${lineIdRes.value}).`,
        );
      }
      lines.push(
        Object.freeze({
          trackingMode: 'non_batch',
          receiptLineId: rLineIdRes.value,
          lineId: asTransferLineId(lineIdRes.value),
          productId: productIdRes.value as ProductId,
          batchId: null,
          acceptedQty: serializeScaledQuantity(acceptedRes.value),
          quarantinedQty: serializeScaledQuantity(quarantinedRes.value),
          rejectedOnArrivalQty: serializeScaledQuantity(rejectedRes.value),
          discrepancyRefs: discRes.value,
        }),
      );
    } else {
      return fail(
        TransferErrorCode.BatchIdentityMismatch,
        'trackingMode must be "batch_tracked" or "non_batch".',
        { index: i },
      );
    }
  }

  return {
    valid: true,
    value: Object.freeze({
      receiptId: asTransferReceiptId(receiptIdRes.value),
      manifestId: asDispatchManifestId(manifestRes.value),
      receivedBy: byRes.value as ActorId,
      receivedAt: atRes.value,
      lines: Object.freeze(lines),
      note: noteRes.value,
    }),
  };
}

function validateReconciliationEvidence(
  raw: unknown,
): TransferValidationResult<TransferReconciliationEvidence> {
  if (!isPlainObject(raw)) {
    return fail(
      TransferErrorCode.MissingEvidence,
      'Reconciliation evidence must be a plain object.',
    );
  }
  const unknownErr = assertAllowedKeys(
    raw,
    ALLOWED_RECONCILIATION_KEYS,
    'TransferReconciliationEvidence',
  );
  if (unknownErr) return unknownErr;

  const refRes = validateStrictId(raw.reconciliationRef, 'reconciliation.reconciliationRef');
  if (!refRes.valid) return refRes;
  const byRes = validateStrictId(raw.approvedBy, 'reconciliation.approvedBy');
  if (!byRes.valid) return byRes;
  const atRes = validateTimestamp(raw.approvedAt, 'reconciliation.approvedAt');
  if (!atRes.valid) return atRes;
  const discRes = validateDiscrepancyRefArray(
    raw.resolvedDiscrepancyRefs,
    'reconciliation.resolvedDiscrepancyRefs',
  );
  if (!discRes.valid) return discRes;

  if (
    typeof raw.unresolvedDiscrepancyCount !== 'number' ||
    !Number.isSafeInteger(raw.unresolvedDiscrepancyCount) ||
    raw.unresolvedDiscrepancyCount < 0
  ) {
    return fail(
      TransferErrorCode.ValidationError,
      'reconciliation.unresolvedDiscrepancyCount must be a non-negative safe integer.',
    );
  }
  if (typeof raw.allDispatchedQtyAccounted !== 'boolean') {
    return fail(
      TransferErrorCode.ValidationError,
      'reconciliation.allDispatchedQtyAccounted must be a boolean.',
    );
  }
  const noteRes = validateOptionalText(raw.note, 'reconciliation.note', MAX_TEXT_LENGTH);
  if (!noteRes.valid) return noteRes;

  return {
    valid: true,
    value: Object.freeze({
      reconciliationRef: asTransferReconciliationId(refRes.value),
      approvedBy: byRes.value as ActorId,
      approvedAt: atRes.value,
      resolvedDiscrepancyRefs: discRes.value,
      unresolvedDiscrepancyCount: raw.unresolvedDiscrepancyCount,
      allDispatchedQtyAccounted: raw.allDispatchedQtyAccounted,
      note: noteRes.value,
    }),
  };
}

function buildLineMap(
  lines: readonly TransferLine[],
): ReadonlyMap<string, { readonly productId: ProductId; readonly requestedQty: ScaledQuantity }> {
  const map = new Map<string, { readonly productId: ProductId; readonly requestedQty: ScaledQuantity }>();
  for (const line of lines) {
    const qtyRes = parseInventoryScaledQuantity(line.requestedQty, { allowNegative: false });
    if (qtyRes.valid) {
      map.set(line.lineId, { productId: line.productId, requestedQty: qtyRes.value });
    }
  }
  return map;
}

function buildDispatchedTotals(
  dispatch: TransferDispatchEvidence | null,
): ReadonlyMap<string, { readonly productId: ProductId; readonly dispatchedQty: ScaledQuantity }> {
  const map = new Map<string, { readonly productId: ProductId; readonly dispatchedQty: ScaledQuantity }>();
  if (!dispatch) return map;
  for (const d of dispatch.dispatchedLines) {
    const qtyRes = parseInventoryScaledQuantity(d.dispatchedQty, { allowNegative: false });
    if (qtyRes.valid) {
      map.set(positionKey(d.lineId, d.trackingMode, d.batchId), {
        productId: d.productId,
        dispatchedQty: qtyRes.value,
      });
    }
  }
  return map;
}

function sumReceiptQuantities(
  receipts: readonly TransferReceiptEvidence[],
): {
  readonly accountedByPosition: ReadonlyMap<string, ScaledQuantity>;
  readonly discrepancyIds: ReadonlySet<TransferDiscrepancyId>;
} {
  const accountedByPosition = new Map<string, ScaledQuantity>();
  const discrepancyIds = new Set<TransferDiscrepancyId>();

  for (const receipt of receipts) {
    for (const line of receipt.lines) {
      const a = parseInventoryScaledQuantity(line.acceptedQty, { allowNegative: false });
      const q = parseInventoryScaledQuantity(line.quarantinedQty, { allowNegative: false });
      const r = parseInventoryScaledQuantity(line.rejectedOnArrivalQty, { allowNegative: false });
      const lineTotal = addQuantity(
        addQuantity(a.valid ? a.value : asScaledQuantity(0n), q.valid ? q.value : asScaledQuantity(0n)),
        r.valid ? r.value : asScaledQuantity(0n),
      );
      const key = positionKey(line.lineId, line.trackingMode, line.batchId);
      const prev = accountedByPosition.get(key) ?? asScaledQuantity(0n);
      accountedByPosition.set(key, addQuantity(prev, lineTotal));
      for (const dRef of line.discrepancyRefs) {
        discrepancyIds.add(dRef);
      }
    }
  }
  return { accountedByPosition, discrepancyIds };
}

function validateEvidenceBundleShape(raw: unknown): TransferValidationResult<TransferEvidenceBundle> {
  if (!isPlainObject(raw)) {
    return fail(TransferErrorCode.ValidationError, 'evidence must be a plain object.');
  }
  const unknownErr = assertAllowedKeys(raw, ALLOWED_EVIDENCE_BUNDLE_KEYS, 'TransferEvidenceBundle');
  if (unknownErr) return unknownErr;
  return {
    valid: true,
    value: Object.freeze({
      approval: raw.approval === null ? null : (raw.approval as TransferApprovalEvidence),
      rejection: raw.rejection === null ? null : (raw.rejection as TransferRejectionEvidence),
      cancellation:
        raw.cancellation === null ? null : (raw.cancellation as TransferCancellationEvidence),
      allocation: raw.allocation === null ? null : (raw.allocation as TransferAllocationEvidence),
      dispatch: raw.dispatch === null ? null : (raw.dispatch as TransferDispatchEvidence),
      custodyHandover:
        raw.custodyHandover === null
          ? null
          : (raw.custodyHandover as TransferCustodyHandoverEvidence),
      reconciliation:
        raw.reconciliation === null
          ? null
          : (raw.reconciliation as TransferReconciliationEvidence),
    }),
  };
}

function validateAggregateStructure(raw: unknown): TransferValidationResult<TransferAggregate> {
  if (!isPlainObject(raw)) {
    return fail(TransferErrorCode.ValidationError, 'TransferAggregate must be a plain object.');
  }
  const unknownErr = assertAllowedKeys(raw, ALLOWED_AGGREGATE_KEYS, 'TransferAggregate');
  if (unknownErr) return unknownErr;

  if (raw.isInventoryPosted !== false || raw.hasPersistedReservation !== false) {
    return fail(
      TransferErrorCode.ReservationSemanticsViolation,
      'TransferAggregate in P3.7.2-A must have isInventoryPosted: false and hasPersistedReservation: false.',
    );
  }

  const identityRes = validateTransferIdentity(raw.identity);
  if (!identityRes.valid) return identityRes;

  const linesRes = validateTransferLines(raw.lines);
  if (!linesRes.valid) return linesRes;

  if (typeof raw.status !== 'string' || !VALID_STATUSES.has(raw.status)) {
    return fail(TransferErrorCode.InvalidStatus, 'Invalid transfer lifecycle status.');
  }

  const revisionRes = validateRevision(raw.revision, 'revision');
  if (!revisionRes.valid) return revisionRes;

  const evidenceRes = validateEvidenceBundleShape(raw.evidence);
  if (!evidenceRes.valid) return evidenceRes;

  if (!Array.isArray(raw.receipts)) {
    return fail(TransferErrorCode.ValidationError, 'receipts must be an array.');
  }

  if (raw.lastTransition !== null) {
    if (!isPlainObject(raw.lastTransition)) {
      return fail(TransferErrorCode.ValidationError, 'lastTransition must be a plain object or null.');
    }
    const ltUnknown = assertAllowedKeys(
      raw.lastTransition,
      ALLOWED_LAST_TRANSITION_KEYS,
      'lastTransition',
    );
    if (ltUnknown) return ltUnknown;
  }

  return {
    valid: true,
    value: Object.freeze({
      identity: identityRes.value,
      lines: linesRes.value,
      status: raw.status as TransferLifecycleStatus,
      revision: revisionRes.value,
      evidence: evidenceRes.value,
      receipts: Object.freeze([...(raw.receipts as TransferReceiptEvidence[])]),
      lastTransition:
        raw.lastTransition === null
          ? null
          : Object.freeze({ ...(raw.lastTransition as unknown as TransferTransitionMetadata) }),
      isInventoryPosted: false,
      hasPersistedReservation: false,
    }),
  };
}

// ---------------------------------------------------------------------------
// Public Factory: Create Draft Transfer Aggregate
// ---------------------------------------------------------------------------

export interface CreateDraftTransferInput {
  readonly identity: TransferIdentity;
  readonly lines: readonly TransferLine[];
}

export function createDraftTransfer(
  input: CreateDraftTransferInput,
): TransferValidationResult<TransferAggregate> {
  if (!isPlainObject(input)) {
    return fail(TransferErrorCode.ValidationError, 'createDraftTransfer input must be a plain object.');
  }
  const unknownErr = assertAllowedKeys(
    input as unknown as Record<string, unknown>,
    new Set(['identity', 'lines']),
    'CreateDraftTransferInput',
  );
  if (unknownErr) return unknownErr;

  const identityRes = validateTransferIdentity(input.identity);
  if (!identityRes.valid) return identityRes;

  const linesRes = validateTransferLines(input.lines);
  if (!linesRes.valid) return linesRes;

  const emptyEvidence: TransferEvidenceBundle = Object.freeze({
    approval: null,
    rejection: null,
    cancellation: null,
    allocation: null,
    dispatch: null,
    custodyHandover: null,
    reconciliation: null,
  });

  return {
    valid: true,
    value: Object.freeze({
      identity: identityRes.value,
      lines: linesRes.value,
      status: TransferLifecycleStatus.Draft,
      revision: 1,
      evidence: emptyEvidence,
      receipts: Object.freeze([]),
      lastTransition: null,
      isInventoryPosted: false,
      hasPersistedReservation: false,
    }),
  };
}

// ---------------------------------------------------------------------------
// Pure Deterministic State Machine
// ---------------------------------------------------------------------------

function commandToEventType(commandType: TransferCommandType): TransferEventType {
  switch (commandType) {
    case 'SUBMIT':
      return TRANSFER_EVENT_TYPES.SUBMITTED;
    case 'APPROVE':
      return TRANSFER_EVENT_TYPES.APPROVED;
    case 'REJECT':
      return TRANSFER_EVENT_TYPES.REJECTED;
    case 'ALLOCATE':
      return TRANSFER_EVENT_TYPES.ALLOCATED;
    case 'CONFIRM_DISPATCH':
      return TRANSFER_EVENT_TYPES.DISPATCHED;
    case 'CONFIRM_CUSTODY_HANDOVER':
      return TRANSFER_EVENT_TYPES.CUSTODY_HANDOVER_CONFIRMED;
    case 'RECORD_PARTIAL_RECEIPT':
      return TRANSFER_EVENT_TYPES.PARTIALLY_RECEIVED;
    case 'CONFIRM_FINAL_RECEIPT':
      return TRANSFER_EVENT_TYPES.RECEIVED;
    case 'CANCEL':
      return TRANSFER_EVENT_TYPES.CANCELLED;
  }
}

/**
 * Pure deterministic transfer lifecycle transition function.
 *
 * Guarantees:
 * - Never mutates input aggregate or command objects.
 * - Identical inputs produce identical deterministic outputs.
 * - Enforces expectedRevision match, terminal-state protection, allowed
 *   command transitions, required evidence references, manifest consistency,
 *   and exact BigInt dispatched-vs-received accounting.
 * - Does NOT enforce RBAC/auth, locking/concurrency, DB idempotency, FEFO
 *   ordering, P3.5 reservation mutations, or P3.3 ledger posting.
 */
export function transitionTransferState(
  rawAggregate: TransferAggregate,
  rawCommand: TransferCommand,
): TransferTransitionResult {
  const aggRes = validateAggregateStructure(rawAggregate);
  if (!aggRes.valid) {
    return reject(aggRes.code, aggRes.message, aggRes.details);
  }
  const aggregate = aggRes.value;

  if (!isPlainObject(rawCommand)) {
    return reject(TransferErrorCode.InvalidCommand, 'Transfer command must be a plain object.');
  }
  const cmdType = rawCommand.type;
  if (typeof cmdType !== 'string' || !VALID_COMMAND_TYPES.has(cmdType)) {
    return reject(
      TransferErrorCode.InvalidCommand,
      `Unsupported transfer command type "${String(cmdType)}".`,
    );
  }
  const commandType = cmdType as TransferCommandType;

  const allowedCmdKeys =
    commandType === 'SUBMIT'
      ? ALLOWED_BASE_CMD_KEYS
      : commandType === 'CONFIRM_FINAL_RECEIPT'
        ? ALLOWED_FINAL_RECEIPT_CMD_KEYS
        : ALLOWED_CMD_WITH_EVIDENCE_KEYS;
  const cmdUnknown = assertAllowedKeys(
    rawCommand as unknown as Record<string, unknown>,
    allowedCmdKeys,
    `TransferCommand(${commandType})`,
  );
  if (cmdUnknown) {
    return reject(cmdUnknown.code, cmdUnknown.message, cmdUnknown.details);
  }

  const commandIdRes = validateStrictId(rawCommand.commandId, 'commandId');
  if (!commandIdRes.valid) {
    return reject(commandIdRes.code, commandIdRes.message, commandIdRes.details);
  }
  const actorIdRes = validateStrictId(rawCommand.actorId, 'actorId');
  if (!actorIdRes.valid) {
    return reject(actorIdRes.code, actorIdRes.message, actorIdRes.details);
  }
  const occurredAtRes = validateTimestamp(rawCommand.occurredAt, 'occurredAt');
  if (!occurredAtRes.valid) {
    return reject(occurredAtRes.code, occurredAtRes.message, occurredAtRes.details);
  }
  const expectedRevRes = validateRevision(rawCommand.expectedRevision, 'expectedRevision');
  if (!expectedRevRes.valid) {
    return reject(expectedRevRes.code, expectedRevRes.message, expectedRevRes.details);
  }

  // Optimistic revision check (caller/DB remains responsible for concurrency locking).
  if (expectedRevRes.value !== aggregate.revision) {
    return reject(
      TransferErrorCode.StaleRevision,
      `Stale expectedRevision ${expectedRevRes.value}; current aggregate revision is ${aggregate.revision}.`,
      { expectedRevision: expectedRevRes.value, currentRevision: aggregate.revision },
    );
  }

  // Terminal-state guard.
  if (isTerminalTransferStatus(aggregate.status)) {
    return reject(
      TransferErrorCode.TerminalState,
      `Transfer is in terminal state "${aggregate.status}" and cannot accept command "${commandType}".`,
      { status: aggregate.status, commandType },
    );
  }

  // Explicit post-dispatch guard for reject/cancel attempts.
  if (
    (commandType === 'REJECT' || commandType === 'CANCEL') &&
    !isPreDispatchTransferStatus(aggregate.status)
  ) {
    return reject(
      TransferErrorCode.PostDispatchMutationBlocked,
      `Command "${commandType}" is forbidden in post-dispatch state "${aggregate.status}"; corrections require separately authorized compensating operations.`,
      { status: aggregate.status, commandType },
    );
  }

  const nextStatus = TRANSFER_ALLOWED_TRANSITIONS[aggregate.status]?.[commandType];
  if (!nextStatus) {
    return reject(
      TransferErrorCode.InvalidTransition,
      `Command "${commandType}" is not permitted from transfer state "${aggregate.status}".`,
      { status: aggregate.status, commandType },
    );
  }

  const lineMap = buildLineMap(aggregate.lines);
  let nextEvidence: TransferEvidenceBundle = aggregate.evidence;
  let nextReceipts: readonly TransferReceiptEvidence[] = aggregate.receipts;

  switch (commandType) {
    case 'SUBMIT':
      break;

    case 'APPROVE': {
      const evRes = validateApprovalEvidence((rawCommand as ApproveTransferCommand).evidence);
      if (!evRes.valid) return reject(evRes.code, evRes.message, evRes.details);
      nextEvidence = Object.freeze({ ...aggregate.evidence, approval: evRes.value });
      break;
    }

    case 'REJECT': {
      const evRes = validateRejectionEvidence((rawCommand as RejectTransferCommand).evidence);
      if (!evRes.valid) return reject(evRes.code, evRes.message, evRes.details);
      nextEvidence = Object.freeze({ ...aggregate.evidence, rejection: evRes.value });
      break;
    }

    case 'CANCEL': {
      const evRes = validateCancellationEvidence((rawCommand as CancelTransferCommand).evidence);
      if (!evRes.valid) return reject(evRes.code, evRes.message, evRes.details);
      nextEvidence = Object.freeze({ ...aggregate.evidence, cancellation: evRes.value });
      break;
    }

    case 'ALLOCATE': {
      const evRes = validateAllocationEvidence(
        (rawCommand as AllocateTransferCommand).evidence,
        lineMap,
      );
      if (!evRes.valid) return reject(evRes.code, evRes.message, evRes.details);
      nextEvidence = Object.freeze({ ...aggregate.evidence, allocation: evRes.value });
      break;
    }

    case 'CONFIRM_DISPATCH': {
      const evRes = validateDispatchEvidence(
        (rawCommand as ConfirmDispatchCommand).evidence,
        lineMap,
      );
      if (!evRes.valid) return reject(evRes.code, evRes.message, evRes.details);
      nextEvidence = Object.freeze({ ...aggregate.evidence, dispatch: evRes.value });
      break;
    }

    case 'CONFIRM_CUSTODY_HANDOVER': {
      const manifestId = aggregate.evidence.dispatch?.manifestId;
      if (!manifestId) {
        return reject(
          TransferErrorCode.MissingEvidence,
          'Cannot confirm physical custody handover without finalized dispatch manifest evidence.',
        );
      }
      const evRes = validateCustodyHandoverEvidence(
        (rawCommand as ConfirmCustodyHandoverCommand).evidence,
        manifestId,
      );
      if (!evRes.valid) return reject(evRes.code, evRes.message, evRes.details);
      nextEvidence = Object.freeze({ ...aggregate.evidence, custodyHandover: evRes.value });
      break;
    }

    case 'RECORD_PARTIAL_RECEIPT': {
      const dispatch = aggregate.evidence.dispatch;
      if (!dispatch) {
        return reject(
          TransferErrorCode.MissingEvidence,
          'Cannot record receipt without finalized dispatch manifest evidence.',
        );
      }
      const dispatchedTotals = buildDispatchedTotals(dispatch);
      const existingReceiptIds = new Set(aggregate.receipts.map((r) => r.receiptId));
      const evRes = validateReceiptEvidence(
        (rawCommand as RecordPartialReceiptCommand).evidence,
        dispatch.manifestId,
        existingReceiptIds,
        dispatchedTotals,
      );
      if (!evRes.valid) return reject(evRes.code, evRes.message, evRes.details);

      const candidateReceipts = Object.freeze([...aggregate.receipts, evRes.value]);
      const { accountedByPosition } = sumReceiptQuantities(candidateReceipts);

      let anyRemaining = false;
      for (const [key, meta] of dispatchedTotals.entries()) {
        const accounted = accountedByPosition.get(key) ?? asScaledQuantity(0n);
        if (accounted > meta.dispatchedQty) {
          return reject(
            TransferErrorCode.QuantityExceeded,
            `Cumulative received quantity exceeds dispatched quantity for position ${key}.`,
          );
        }
        if (subtractQuantity(meta.dispatchedQty, accounted) > 0n) {
          anyRemaining = true;
        }
      }
      if (!anyRemaining) {
        return reject(
          TransferErrorCode.QuantityMismatch,
          'All dispatched quantity is accounted for; use CONFIRM_FINAL_RECEIPT with approved reconciliation evidence instead of RECORD_PARTIAL_RECEIPT.',
        );
      }

      nextReceipts = candidateReceipts;
      break;
    }

    case 'CONFIRM_FINAL_RECEIPT': {
      const dispatch = aggregate.evidence.dispatch;
      if (!dispatch) {
        return reject(
          TransferErrorCode.MissingEvidence,
          'Cannot confirm final receipt without finalized dispatch manifest evidence.',
        );
      }
      const dispatchedTotals = buildDispatchedTotals(dispatch);
      const existingReceiptIds = new Set(aggregate.receipts.map((r) => r.receiptId));
      const evRes = validateReceiptEvidence(
        (rawCommand as ConfirmFinalReceiptCommand).evidence,
        dispatch.manifestId,
        existingReceiptIds,
        dispatchedTotals,
      );
      if (!evRes.valid) return reject(evRes.code, evRes.message, evRes.details);

      const reconRes = validateReconciliationEvidence(
        (rawCommand as ConfirmFinalReceiptCommand).reconciliation,
      );
      if (!reconRes.valid) return reject(reconRes.code, reconRes.message, reconRes.details);

      if (reconRes.value.unresolvedDiscrepancyCount !== 0) {
        return reject(
          TransferErrorCode.UnresolvedDiscrepancies,
          'Final receipt requires unresolvedDiscrepancyCount to be 0.',
          { unresolvedDiscrepancyCount: reconRes.value.unresolvedDiscrepancyCount },
        );
      }
      if (!reconRes.value.allDispatchedQtyAccounted) {
        return reject(
          TransferErrorCode.QuantityMismatch,
          'Final receipt requires reconciliation.allDispatchedQtyAccounted to be true.',
        );
      }

      const candidateReceipts = Object.freeze([...aggregate.receipts, evRes.value]);
      const { accountedByPosition, discrepancyIds } = sumReceiptQuantities(candidateReceipts);

      for (const [key, meta] of dispatchedTotals.entries()) {
        const accounted = accountedByPosition.get(key) ?? asScaledQuantity(0n);
        if (accounted > meta.dispatchedQty) {
          return reject(
            TransferErrorCode.QuantityExceeded,
            `Cumulative received quantity exceeds dispatched quantity for position ${key}.`,
          );
        }
        if (accounted !== meta.dispatchedQty) {
          return reject(
            TransferErrorCode.QuantityMismatch,
            `Cumulative received quantity does not equal dispatched quantity for position ${key}.`,
            {
              dispatchedQty: serializeScaledQuantity(meta.dispatchedQty),
              accountedQty: serializeScaledQuantity(accounted),
            },
          );
        }
      }

      const resolvedSet = new Set(reconRes.value.resolvedDiscrepancyRefs);
      for (const discId of discrepancyIds) {
        if (!resolvedSet.has(discId)) {
          return reject(
            TransferErrorCode.UnresolvedDiscrepancies,
            `Discrepancy "${discId}" is not included in reconciliation.resolvedDiscrepancyRefs.`,
            { discrepancyId: discId },
          );
        }
      }

      nextReceipts = candidateReceipts;
      nextEvidence = Object.freeze({ ...aggregate.evidence, reconciliation: reconRes.value });
      break;
    }
  }

  const nextRevision = aggregate.revision + 1;
  const transition: TransferTransitionMetadata = Object.freeze({
    commandId: asTransferCommandId(commandIdRes.value),
    commandType,
    actorId: actorIdRes.value as ActorId,
    occurredAt: occurredAtRes.value,
    fromStatus: aggregate.status,
    toStatus: nextStatus,
    fromRevision: aggregate.revision,
    toRevision: nextRevision,
  });

  const nextAggregate: TransferAggregate = Object.freeze({
    identity: aggregate.identity,
    lines: aggregate.lines,
    status: nextStatus,
    revision: nextRevision,
    evidence: nextEvidence,
    receipts: nextReceipts,
    lastTransition: transition,
    isInventoryPosted: false,
    hasPersistedReservation: false,
  });

  return Object.freeze({
    ok: true,
    aggregate: nextAggregate,
    transition,
    eventType: commandToEventType(commandType),
    isInventoryPosted: false,
    hasPersistedReservation: false,
    idempotencyEnforced: false,
  });
}
