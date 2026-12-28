/**
 * DISTROVA — P6.14: Cancellation, Returns, Reversal & Compensation Foundation.
 *
 * Module Version: `p6.14.v1`
 *
 * CRITICAL AUTHORITY & INFRASTRUCTURE BOUNDARY (VERIFIED):
 * - Pure deterministic order-cancellation planning, sales-return eligibility &
 *   multi-batch disposition planning, linked compensation-action planning,
 *   snapshot integrity/conservation verification, and a strictly fail-closed
 *   execution boundary.
 * - Reuses P3.3 (`StockBucket`), P5 (`validatePartyApprovalEvidence`), P6.02
 *   (`P6_OWNER_DECISION_REGISTER`, `SALES_ORDER_TRANSITIONS`,
 *   `SALES_RETURN_TRANSITIONS`, `SALES_ORDER_TERMINAL_STATES`,
 *   `SALES_RETURN_TERMINAL_STATES`, `SALES_PROVISIONAL_PERMISSIONS`,
 *   `SalesApprovalEvidenceRef`), P6.07 (`TransactionalUnitOfWork`,
 *   `createCanonicalLockKey`, `sortAndDedupeCanonicalLocks`), and P6.08
 *   (`verifyPricingSnapshot`).
 * - Preserves `QUANTITY_SCALE = 1000` and exact `BigInt` precision throughout.
 * - Original invoices, confirmed pricing snapshots, and posted ledger entries
 *   are strictly immutable. Return requests/receipts NEVER auto-issue credit
 *   notes; credit notes NEVER imply refund authorization; returned goods NEVER
 *   automatically become saleable (`StockBucket.Available`) stock.
 * - Live PostgreSQL ACID (`RC-DB-01`, `P2.4`), durable idempotency
 *   (`RC-IDEM-01`), shared P3.3/P3.5 transactions (`P3_5_HIGH_01_UNRESOLVED`),
 *   persisted audit/outbox, warehouse posting (`WAREHOUSE_POSTING_DISABLED`),
 *   and owner policy gates (`P6-OD-01`, `P6-OD-04`, `P6-OD-05`, `P6-OD-06`,
 *   `P6-OD-07`, `P6-OD-08`, `P6-OD-09`) remain unresolved.
 */

import type { BatchId } from '../../src/shared/batchInventory.ts';
import type { ProductId } from '../../src/shared/catalogue.ts';
import type { UnitId } from '../../src/shared/catalogueTaxonomy.ts';
import {
  AiAuthorityLevel,
  DomainId,
  QUANTITY_SCALE,
} from '../../src/shared/constants.ts';
import { MAX_INVENTORY_SCALED_QUANTITY, StockBucket } from '../../src/shared/inventory.ts';
import type { ReservationId } from '../../src/shared/inventoryReservation.ts';
import type { CustomerId, PartyId } from '../../src/shared/partyIdentityContracts.ts';
import { validatePartyApprovalEvidence } from '../../src/shared/partyIdentityValidators.ts';
import {
  P6_OWNER_DECISION_REGISTER,
  SALES_ORDER_TERMINAL_STATES,
  SALES_ORDER_TRANSITIONS,
  SALES_PROVISIONAL_PERMISSIONS,
  SALES_RETURN_TERMINAL_STATES,
  SALES_RETURN_TRANSITIONS,
  type InvoiceId,
  type InvoiceLineId,
  type P6OwnerDecisionId,
  type SaleId,
  type SaleLineId,
  type SalesApprovalEvidenceRef,
  type SalesOrderId,
  type SalesOrderLineId,
  type SalesOrderStatus,
  type SalesPriceSnapshotId,
  type SalesReturnId,
  type SalesReturnLineId,
  type SalesReturnStatus,
} from '../../src/shared/salesOrderContracts.ts';
import {
  verifyPricingSnapshot,
  type ImmutablePricingCalculationSnapshot,
} from '../../src/shared/salesPricingEngine.ts';
import {
  ActorKind,
  evaluateGovernanceGuard,
  type ActorId,
  type AuthPrincipal,
  type PermissionCode,
  type TenantContext,
  type TenantId,
} from '../../src/shared/security.ts';
import type { WarehouseAccessGrant } from '../../src/shared/securityTenantIsolationContracts.ts';
import type { WarehouseId } from '../../src/shared/warehouse.ts';
import {
  createCanonicalLockKey,
  sortAndDedupeCanonicalLocks,
  type CanonicalLockKey,
  type TransactionalUnitOfWork,
  type UnitOfWorkAtomicityClaim,
  type UnitOfWorkDriverKind,
} from '../db/unitOfWork.ts';

export const CANCELLATION_RETURNS_VERSION = 'p6.14.v1' as const;
export const CANCELLATION_RETURNS_INTEGRITY_ALGORITHM = 'canonical-json-fnv1a64x2' as const;
export const CANCELLATION_RETURNS_QUANTITY_SCALE = QUANTITY_SCALE;

const CONTROL_CHAR_PATTERN = /[\u0000-\u001f\u007f]/;
const UNSIGNED_INT_PATTERN = /^\d+$/;
const SHA256_HEX_PATTERN = /^[a-f0-9]{64}$/;
const STRICT_ISO_UTC_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/;
const FORBIDDEN_KEYS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype']);
const MAX_ID_LENGTH = 128;
const MAX_TEXT_LENGTH = 512;
const MAX_SCAN_DEPTH = 16;
const MAX_SCAN_NODES = 25_000;

export type CancellationStage = 'pre_confirmation' | 'post_confirmation';

export type CompensationActionType =
  | 'release_p35_reservation_full'
  | 'release_p35_reservation_unconsumed_only'
  | 'preserve_dispatched_sales'
  | 'stage_inventory_reversal_p33'
  | 'require_credit_note_draft'
  | 'require_ar_compensating_entry'
  | 'require_separate_refund_authorization';

export type CancellationReturnReasonCode =
  | 'UNVERIFIED_TENANT_CONTEXT'
  | 'TENANT_MISMATCH'
  | 'AI_ACTOR_FORBIDDEN'
  | 'PERMISSION_DENIED'
  | 'WAREHOUSE_ACCESS_DENIED'
  | 'INVALID_INPUT'
  | 'UNSAFE_OBJECT_STRUCTURE'
  | 'ORDER_TERMINAL_STATE'
  | 'ORDER_NOT_CANCELLABLE'
  | 'CANCELLATION_OVERLAPS_FULFILLED'
  | 'CANCELLATION_EXCEEDS_CANCELLABLE'
  | 'DUPLICATE_CANCELLATION_COMMAND'
  | 'RETURN_TERMINAL_STATE'
  | 'ILLEGAL_RETURN_TRANSITION'
  | 'RETURN_EXCEEDS_FULFILLED'
  | 'RETURN_DISPOSITION_SUM_MISMATCH'
  | 'DUPLICATE_RETURN_COMMAND'
  | 'DUPLICATE_LINE_REFERENCE'
  | 'IDENTITY_MISMATCH'
  | 'PRODUCT_OR_UNIT_SUBSTITUTION_FORBIDDEN'
  | 'CROSS_WAREHOUSE_SUBSTITUTION_FORBIDDEN'
  | 'NEGATIVE_QUANTITY_FORBIDDEN'
  | 'MISSING_REQUIRED_EVIDENCE'
  | 'PRICING_SNAPSHOT_INVALID_OR_MISSING'
  | 'APPROVAL_MISSING_OR_INVALID'
  | 'APPROVAL_EXPIRED'
  | 'SEGREGATION_OF_DUTIES_VIOLATION'
  | 'DUPLICATE_COMPENSATION_COMMAND'
  | 'AMBIGUOUS_RETRY_OUTCOME'
  | 'SNAPSHOT_VERSION_UNSUPPORTED'
  | 'SNAPSHOT_INTEGRITY_MISMATCH'
  | 'SNAPSHOT_RECOMPUTATION_MISMATCH'
  | 'SNAPSHOT_NOT_IMMUTABLE'
  | 'NO_AUTHORITATIVE_DATABASE'
  | 'SHARED_TX_PARTICIPATION_UNAVAILABLE'
  | 'POLICY_GATE_UNRESOLVED'
  | 'WAREHOUSE_POSTING_DISABLED';

export interface CancellationReturnDiagnostic {
  readonly code: CancellationReturnReasonCode;
  readonly severity: 'blocking' | 'warning' | 'info';
  readonly path: string;
  readonly message: string;
}

// ---------------------------------------------------------------------------
// Order Cancellation Contracts
// ---------------------------------------------------------------------------

export interface CancellationOrderLineInput {
  readonly salesOrderLineId: SalesOrderLineId;
  readonly tenantId: TenantId;
  readonly salesOrderId: SalesOrderId;
  readonly warehouseId: WarehouseId;
  readonly productId: ProductId;
  readonly baseUnitId: UnitId;
  readonly priceSnapshotId: SalesPriceSnapshotId;
  readonly orderedQty: bigint;
  readonly fulfilledQty: bigint;
  readonly alreadyCancelledQty: bigint;
  readonly requestedCancelQty: bigint;
  readonly reservationId: ReservationId | null;
}

export interface OrderCancellationRequest {
  readonly planId: string;
  readonly idempotencyKey: string;
  readonly requestHashSha256: string;
  readonly principal: AuthPrincipal;
  readonly tenantContext: TenantContext;
  readonly warehouseAccessGrant: WarehouseAccessGrant | null;
  readonly targetTenantId: TenantId;
  readonly salesOrderId: SalesOrderId;
  readonly orderVersion: number;
  readonly orderStatus: SalesOrderStatus;
  readonly partyId: PartyId;
  readonly customerId: CustomerId;
  readonly fulfilmentWarehouseId: WarehouseId;
  readonly confirmedPricingSnapshot: ImmutablePricingCalculationSnapshot | null;
  readonly reasonCode: string;
  readonly reasonDetail: string;
  readonly evaluatedAtIso: string;
  readonly approvalRef: SalesApprovalEvidenceRef | null;
  readonly priorCancellationKeys: readonly {
    readonly idempotencyKey: string;
    readonly requestHashSha256: string;
    readonly outcome: 'committed_simulated' | 'ambiguous_unknown';
  }[];
  readonly lines: readonly CancellationOrderLineInput[];
  /** Caller-supplied flag; strictly ignored for policy and approval gates. */
  readonly ownerApprovalClaim?: boolean;
}

export interface SerializedCancellationLinePlan {
  readonly salesOrderLineId: string;
  readonly productId: string;
  readonly baseUnitId: string;
  readonly warehouseId: string;
  readonly priceSnapshotId: string;
  readonly reservationId: string | null;
  readonly orderedQtyScaled: string;
  readonly fulfilledQtyScaled: string;
  readonly alreadyCancelledQtyScaled: string;
  readonly cancellableQtyScaled: string;
  readonly requestedCancelQtyScaled: string;
  readonly projectedCancelledQtyScaled: string;
  readonly remainingOpenQtyScaled: string;
}

export interface ImmutableCancellationPlanSnapshot {
  readonly version: typeof CANCELLATION_RETURNS_VERSION;
  readonly integrityAlgorithm: typeof CANCELLATION_RETURNS_INTEGRITY_ALGORITHM;
  readonly integrityDigest: string;
  readonly kind: 'order_cancellation_plan';
  readonly planId: string;
  readonly domainId: DomainId.CoreDistribution;
  readonly aiAuthorityLevel: AiAuthorityLevel.None;
  readonly quantityScale: typeof CANCELLATION_RETURNS_QUANTITY_SCALE;
  readonly isImmutable: true;
  readonly isCancellationExecuted: false;
  readonly isReservationReleased: false;
  readonly isStockMovementPosted: false;
  readonly isInvoiceMutated: false;
  readonly isPricingSnapshotMutated: false;
  readonly isLedgerEntryPosted: false;
  readonly isPolicyRatified: false;
  readonly isProductionAuthorized: false;
  readonly header: {
    readonly tenantId: string;
    readonly salesOrderId: string;
    readonly orderVersion: number;
    readonly orderStatus: SalesOrderStatus;
    readonly stage: CancellationStage;
    readonly partyId: string;
    readonly customerId: string;
    readonly fulfilmentWarehouseId: string;
    readonly idempotencyKey: string;
    readonly requestHashSha256: string;
    readonly reasonCode: string;
    readonly evaluatedAtIso: string;
    readonly confirmedPricingSnapshotId: string | null;
    readonly confirmedPricingSnapshotDigest: string | null;
    readonly approvalRefId: string | null;
  };
  readonly linePlans: readonly SerializedCancellationLinePlan[];
  readonly totals: {
    readonly totalOrderedQtyScaled: string;
    readonly totalFulfilledQtyScaled: string;
    readonly totalAlreadyCancelledQtyScaled: string;
    readonly totalRequestedCancelQtyScaled: string;
    readonly totalProjectedCancelledQtyScaled: string;
    readonly totalRemainingOpenQtyScaled: string;
  };
  readonly requiredCompensationActions: readonly CompensationActionType[];
  readonly requiredPolicyGates: readonly P6OwnerDecisionId[];
  readonly unmetPrerequisites: readonly string[];
}

export interface OrderCancellationPlanResult {
  readonly ok: boolean;
  readonly status: 'ELIGIBLE_PLAN_POLICY_BLOCKED' | 'REJECTED';
  readonly stage: CancellationStage | null;
  readonly snapshot: ImmutableCancellationPlanSnapshot | null;
  readonly isExecutionReady: false;
  readonly isCancellationExecuted: false;
  readonly isReservationReleased: false;
  readonly isStockMovementPosted: false;
  readonly isInvoiceMutated: false;
  readonly isPricingSnapshotMutated: false;
  readonly diagnostics: readonly CancellationReturnDiagnostic[];
}

// ---------------------------------------------------------------------------
// Sales Return Contracts
// ---------------------------------------------------------------------------

export interface PriorReturnLineInput {
  readonly sourceSaleLineId: SaleLineId;
  readonly returnedQty: bigint;
}

export interface PriorReturnBatchInput {
  readonly salesReturnId: SalesReturnId;
  readonly idempotencyKey: string;
  readonly requestHashSha256: string;
  readonly tenantId: TenantId;
  readonly sourceOrderId: SalesOrderId;
  readonly sourceSaleId: SaleId;
  readonly sourceInvoiceId: InvoiceId | null;
  readonly customerId: CustomerId;
  readonly status: SalesReturnStatus | 'ambiguous_unknown';
  readonly lines: readonly PriorReturnLineInput[];
}

export interface SalesReturnLineInput {
  readonly salesReturnLineId: SalesReturnLineId;
  readonly sourceOrderLineId: SalesOrderLineId;
  readonly sourceSaleLineId: SaleLineId;
  readonly sourceInvoiceLineId: InvoiceLineId | null;
  readonly tenantId: TenantId;
  readonly warehouseId: WarehouseId;
  readonly productId: ProductId;
  readonly baseUnitId: UnitId;
  readonly batchId: BatchId | null;
  readonly priceSnapshotId: SalesPriceSnapshotId;
  readonly originalFulfilledQty: bigint;
  readonly alreadyReturnedQty: bigint;
  readonly requestedReturnQty: bigint;
  /** Explicit disposition breakdown summing to requestedReturnQty (never coerced from null). */
  readonly acceptedResalableQty: bigint;
  readonly quarantineQty: bigint;
  readonly damagedQty: bigint;
  readonly expiredExcludedQty: bigint;
  readonly rejectedQty: bigint;
}

export interface SalesReturnPlanRequest {
  readonly planId: string;
  readonly salesReturnId: SalesReturnId;
  readonly idempotencyKey: string;
  readonly requestHashSha256: string;
  readonly principal: AuthPrincipal;
  readonly tenantContext: TenantContext;
  readonly warehouseAccessGrant: WarehouseAccessGrant | null;
  readonly targetTenantId: TenantId;
  readonly partyId: PartyId;
  readonly customerId: CustomerId;
  readonly sourceOrderId: SalesOrderId;
  readonly sourceSaleId: SaleId;
  readonly sourceInvoiceId: InvoiceId | null;
  readonly receivingWarehouseId: WarehouseId;
  readonly currentStatus: SalesReturnStatus;
  readonly targetStatus: SalesReturnStatus;
  readonly reasonCode: string;
  readonly reasonDetail: string;
  readonly evaluatedAtIso: string;
  readonly originalPricingSnapshot: ImmutablePricingCalculationSnapshot;
  readonly approvalRef: SalesApprovalEvidenceRef | null;
  readonly priorReturns: readonly PriorReturnBatchInput[];
  readonly lines: readonly SalesReturnLineInput[];
  /** Caller-supplied flag; strictly ignored for policy and approval gates. */
  readonly ownerApprovalClaim?: boolean;
}

export interface SerializedSalesReturnLinePlan {
  readonly salesReturnLineId: string;
  readonly sourceOrderLineId: string;
  readonly sourceSaleLineId: string;
  readonly sourceInvoiceLineId: string | null;
  readonly productId: string;
  readonly baseUnitId: string;
  readonly warehouseId: string;
  readonly batchId: string | null;
  readonly priceSnapshotId: string;
  readonly originalFulfilledQtyScaled: string;
  readonly alreadyReturnedQtyScaled: string;
  readonly requestedReturnQtyScaled: string;
  readonly remainingReturnableAfterQtyScaled: string;
  readonly acceptedResalableQtyScaled: string;
  readonly quarantineQtyScaled: string;
  readonly damagedQtyScaled: string;
  readonly expiredExcludedQtyScaled: string;
  readonly rejectedQtyScaled: string;
  /** Strictly `StockBucket.Unavailable` in P6.14 — goods never auto-become saleable. */
  readonly stagedTargetBucket: StockBucket.Unavailable;
  readonly automaticallyBecomesSaleable: false;
}

export interface ImmutableSalesReturnPlanSnapshot {
  readonly version: typeof CANCELLATION_RETURNS_VERSION;
  readonly integrityAlgorithm: typeof CANCELLATION_RETURNS_INTEGRITY_ALGORITHM;
  readonly integrityDigest: string;
  readonly kind: 'sales_return_plan';
  readonly planId: string;
  readonly salesReturnId: string;
  readonly domainId: DomainId.CoreDistribution;
  readonly aiAuthorityLevel: AiAuthorityLevel.None;
  readonly quantityScale: typeof CANCELLATION_RETURNS_QUANTITY_SCALE;
  readonly isImmutable: true;
  readonly isReturnExecuted: false;
  readonly isStockMovementPosted: false;
  readonly goodsAutomaticallySaleable: false;
  readonly createsCreditNoteAutomatically: false;
  readonly impliesRefundAuthorization: false;
  readonly originalInvoiceMutated: false;
  readonly originalPricingSnapshotMutated: false;
  readonly isLedgerEntryPosted: false;
  readonly isPolicyRatified: false;
  readonly isProductionAuthorized: false;
  readonly header: {
    readonly tenantId: string;
    readonly partyId: string;
    readonly customerId: string;
    readonly sourceOrderId: string;
    readonly sourceSaleId: string;
    readonly sourceInvoiceId: string | null;
    readonly receivingWarehouseId: string;
    readonly currentStatus: SalesReturnStatus;
    readonly targetStatus: SalesReturnStatus;
    readonly idempotencyKey: string;
    readonly requestHashSha256: string;
    readonly reasonCode: string;
    readonly evaluatedAtIso: string;
    readonly originalPricingSnapshotId: string;
    readonly originalPricingSnapshotDigest: string;
    readonly approvalRefId: string | null;
  };
  readonly linePlans: readonly SerializedSalesReturnLinePlan[];
  readonly totals: {
    readonly totalOriginalFulfilledQtyScaled: string;
    readonly totalAlreadyReturnedQtyScaled: string;
    readonly totalRequestedReturnQtyScaled: string;
    readonly totalAcceptedResalableStagedQtyScaled: string;
    readonly totalQuarantineQtyScaled: string;
    readonly totalDamagedQtyScaled: string;
    readonly totalExpiredExcludedQtyScaled: string;
    readonly totalRejectedQtyScaled: string;
  };
  readonly requiredPolicyGates: readonly P6OwnerDecisionId[];
  readonly unmetPrerequisites: readonly string[];
}

export interface SalesReturnPlanResult {
  readonly ok: boolean;
  readonly status: 'ELIGIBLE_PLAN_POLICY_BLOCKED' | 'REJECTED';
  readonly snapshot: ImmutableSalesReturnPlanSnapshot | null;
  readonly isExecutionReady: false;
  readonly isStockMovementPosted: false;
  readonly goodsAutomaticallySaleable: false;
  readonly createsCreditNoteAutomatically: false;
  readonly impliesRefundAuthorization: false;
  readonly originalInvoiceMutated: false;
  readonly originalPricingSnapshotMutated: false;
  readonly diagnostics: readonly CancellationReturnDiagnostic[];
}

// ---------------------------------------------------------------------------
// Compensation Plan Contracts
// ---------------------------------------------------------------------------

export interface CompensationActionEntry {
  readonly actionId: string;
  readonly actionType: CompensationActionType;
  readonly sourceOperationType: 'order_cancellation' | 'sales_return';
  readonly sourceOperationId: string;
  readonly targetAuthority: 'P3.3_STOCK_LEDGER' | 'P3.5_RESERVATION' | 'P6_BILLING_CREDIT_NOTE' | 'P6_AR_LEDGER' | 'P6_PAYMENTS_REFUND';
  readonly duplicateProtectionKey: string;
  readonly requiresSeparateAuthorization: boolean;
  readonly requiredPolicyGates: readonly P6OwnerDecisionId[];
  readonly mutatesOriginalRecord: false;
  readonly deletesPostedRecord: false;
}

export interface ImmutableCompensationPlanSnapshot {
  readonly version: typeof CANCELLATION_RETURNS_VERSION;
  readonly integrityAlgorithm: typeof CANCELLATION_RETURNS_INTEGRITY_ALGORITHM;
  readonly integrityDigest: string;
  readonly kind: 'compensation_plan';
  readonly compensationPlanId: string;
  readonly compensationIdempotencyKey: string;
  readonly domainId: DomainId.CoreDistribution;
  readonly aiAuthorityLevel: AiAuthorityLevel.None;
  readonly isImmutable: true;
  readonly isExecuted: false;
  readonly deletesPostedRecords: false;
  readonly rewritesLedgerEntries: false;
  readonly creditNoteImpliesRefund: false;
  readonly isPolicyRatified: false;
  readonly isProductionAuthorized: false;
  readonly tenantId: string;
  readonly sourceKind: 'order_cancellation_plan' | 'sales_return_plan';
  readonly sourcePlanId: string;
  readonly sourcePlanDigest: string;
  readonly actions: readonly CompensationActionEntry[];
  readonly blockedPolicyGates: readonly P6OwnerDecisionId[];
}

export interface CompensationPlanRequest {
  readonly compensationPlanId: string;
  readonly compensationIdempotencyKey: string;
  readonly sourceSnapshot: ImmutableCancellationPlanSnapshot | ImmutableSalesReturnPlanSnapshot;
  readonly requiresCreditNoteDraft: boolean;
  readonly requiresArAdjustment: boolean;
  readonly requiresRefundEvaluation: boolean;
  readonly priorCompensationKeys: readonly string[];
}

export interface CompensationPlanResult {
  readonly ok: boolean;
  readonly snapshot: ImmutableCompensationPlanSnapshot | null;
  readonly diagnostics: readonly CancellationReturnDiagnostic[];
}

export interface SnapshotVerificationResult {
  readonly valid: boolean;
  readonly version: string | null;
  readonly diagnostics: readonly CancellationReturnDiagnostic[];
}

export interface CompensationExecutionPorts {
  readonly stockLedger: { readonly supportsSharedUnitOfWorkTx?: boolean } | null;
  readonly reservation: { readonly supportsSharedUnitOfWorkTx?: boolean } | null;
  readonly salesOrder: { readonly supportsSharedUnitOfWorkTx?: boolean } | null;
  readonly salesReturn: { readonly supportsSharedUnitOfWorkTx?: boolean } | null;
  readonly creditNote: { readonly supportsSharedUnitOfWorkTx?: boolean } | null;
  readonly idempotency: { readonly supportsSharedUnitOfWorkTx?: boolean } | null;
  readonly auditOutbox: { readonly supportsSharedUnitOfWorkTx?: boolean } | null;
}

export interface ExecuteCompensationCommand {
  readonly principal: AuthPrincipal;
  readonly tenantContext: TenantContext;
  readonly warehouseAccessGrant: WarehouseAccessGrant | null;
  readonly targetTenantId: TenantId;
  readonly salesOrderId: SalesOrderId;
  readonly warehouseId: WarehouseId;
  readonly compensationSnapshot: ImmutableCompensationPlanSnapshot;
  readonly idempotencyKey: string;
  readonly requestHashSha256: string;
  readonly reservationIds: readonly string[];
  readonly productIds: readonly string[];
  readonly batchIds: readonly string[];
  readonly knownIdempotencyOutcome?: {
    readonly idempotencyKey: string;
    readonly requestHashSha256: string;
    readonly outcome: 'committed_simulated' | 'ambiguous_unknown';
  } | null;
  /** Strictly ignored; policy gates cannot be ratified by callers. */
  readonly ownerRatificationClaim?: boolean;
}

export interface CompensationExecutionResult {
  readonly ok: false;
  readonly status: 'blocked_no_atomic_transaction' | 'blocked_unresolved_policy' | 'rejected';
  readonly code: CancellationReturnReasonCode;
  readonly message: string;
  readonly blockedDecisionIds: readonly P6OwnerDecisionId[];
  readonly driverKind: UnitOfWorkDriverKind;
  readonly atomicityClaim: UnitOfWorkAtomicityClaim;
  readonly realPostgresVerified: false;
  readonly isProductionSafe: false;
  readonly isWarehousePostingEnabled: false;
  readonly isStockMovementPosted: false;
  readonly isReservationReleased: false;
  readonly isCreditNoteIssued: false;
  readonly isRefundAuthorized: false;
  readonly isLedgerEntryPosted: false;
  readonly mutationsPerformed: false;
  readonly canonicalLockOrder: readonly CanonicalLockKey[];
}

// ---------------------------------------------------------------------------
// Internal pure helpers
// ---------------------------------------------------------------------------

function utf16Compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function deepFreeze<T>(value: T, seen = new WeakSet<object>()): T {
  if (value === null || typeof value !== 'object') return value;
  const obj = value as unknown as object;
  if (seen.has(obj)) return value;
  seen.add(obj);
  for (const key of Object.keys(obj)) {
    deepFreeze((obj as Record<string, unknown>)[key], seen);
  }
  return Object.freeze(value);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function isValidTrimmedId(raw: unknown): raw is string {
  return (
    typeof raw === 'string' &&
    raw.trim().length > 0 &&
    raw === raw.trim() &&
    raw.length <= MAX_ID_LENGTH &&
    !CONTROL_CHAR_PATTERN.test(raw)
  );
}

function isValidText(raw: unknown): raw is string {
  return (
    typeof raw === 'string' &&
    raw.trim().length > 0 &&
    raw.length <= MAX_TEXT_LENGTH &&
    !CONTROL_CHAR_PATTERN.test(raw)
  );
}

function parseIsoUtcSeconds(iso: string): bigint | null {
  if (!STRICT_ISO_UTC_PATTERN.test(iso)) return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?Z$/.exec(iso);
  if (!match) return null;
  const year = Number.parseInt(match[1], 10);
  const month = Number.parseInt(match[2], 10);
  const day = Number.parseInt(match[3], 10);
  const hour = Number.parseInt(match[4], 10);
  const minute = Number.parseInt(match[5], 10);
  const second = Number.parseInt(match[6], 10);
  if (month < 1 || month > 12 || hour > 23 || minute > 59 || second > 59) return null;
  const isLeap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
  const daysInMonth = [31, isLeap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1];
  if (day < 1 || day > daysInMonth) return null;
  const y = BigInt(year);
  const prevY = y - 1n;
  const monthOffsets = [0, 31, 59, 90, 120, 151, 181, 212, 243, 273, 304, 334];
  const days =
    prevY * 365n +
    prevY / 4n -
    prevY / 100n +
    prevY / 400n +
    BigInt(monthOffsets[month - 1] + (month > 2 && isLeap ? 1 : 0) + (day - 1));
  return days * 86400n + BigInt(hour) * 3600n + BigInt(minute) * 60n + BigInt(second);
}

function diag(
  code: CancellationReturnReasonCode,
  severity: CancellationReturnDiagnostic['severity'],
  path: string,
  message: string,
): CancellationReturnDiagnostic {
  return Object.freeze({ code, severity, path, message });
}

function scanHostileInput(
  value: unknown,
  path: string,
  diagnostics: CancellationReturnDiagnostic[],
  seen = new WeakSet<object>(),
  depth = 0,
  counter = { count: 0 },
): void {
  if (depth > MAX_SCAN_DEPTH) {
    diagnostics.push(diag('UNSAFE_OBJECT_STRUCTURE', 'blocking', path, 'Input nesting exceeds safe depth.'));
    return;
  }
  counter.count += 1;
  if (counter.count > MAX_SCAN_NODES) {
    diagnostics.push(diag('UNSAFE_OBJECT_STRUCTURE', 'blocking', path, 'Input graph exceeds safe node bound.'));
    return;
  }
  if (value === null || typeof value !== 'object') return;
  if (seen.has(value)) {
    diagnostics.push(diag('UNSAFE_OBJECT_STRUCTURE', 'blocking', path, 'Circular object reference rejected.'));
    return;
  }
  seen.add(value);
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      const desc = Object.getOwnPropertyDescriptor(value, i);
      if (!desc || desc.get || desc.set) {
        diagnostics.push(diag('UNSAFE_OBJECT_STRUCTURE', 'blocking', `${path}[${i}]`, 'Sparse or accessor array rejected.'));
        return;
      }
      scanHostileInput(desc.value, `${path}[${i}]`, diagnostics, seen, depth + 1, counter);
    }
    return;
  }
  if (!isPlainObject(value)) {
    diagnostics.push(diag('UNSAFE_OBJECT_STRUCTURE', 'blocking', path, 'Only plain data objects and arrays are accepted.'));
    return;
  }
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== 'string' || FORBIDDEN_KEYS.has(key)) {
      diagnostics.push(diag('UNSAFE_OBJECT_STRUCTURE', 'blocking', path, `Forbidden key "${String(key)}" rejected.`));
      return;
    }
    const desc = Object.getOwnPropertyDescriptor(value, key);
    if (!desc || desc.get || desc.set) {
      diagnostics.push(diag('UNSAFE_OBJECT_STRUCTURE', 'blocking', `${path}.${key}`, 'Accessor properties are rejected.'));
      return;
    }
    scanHostileInput(desc.value, `${path}.${key}`, diagnostics, seen, depth + 1, counter);
  }
}

function canonicalJsonStringify(value: unknown): string {
  if (value === null) return 'null';
  if (typeof value === 'boolean' || typeof value === 'number' || typeof value === 'string') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((v) => canonicalJsonStringify(v)).join(',')}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort(utf16Compare);
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJsonStringify(obj[k])}`).join(',')}}`;
}

function computeCanonicalDigest(payload: unknown): string {
  const text = canonicalJsonStringify(payload);
  const MASK_64 = 0xffffffffffffffffn;
  const PRIME_64 = 0x100000001b3n;
  let h1 = 0xcbf29ce484222325n;
  let h2 = 0x84222325cbf29ce4n;
  for (let i = 0; i < text.length; i += 1) {
    const code = BigInt(text.charCodeAt(i));
    h1 ^= code;
    h1 = (h1 * PRIME_64) & MASK_64;
    h2 ^= code ^ BigInt((i + 1) & 0xff);
    h2 = (h2 * PRIME_64) & MASK_64;
  }
  return `${h1.toString(16).padStart(16, '0')}${h2.toString(16).padStart(16, '0')}`;
}

function validateAuth(params: {
  readonly principal: AuthPrincipal;
  readonly tenantContext: TenantContext;
  readonly warehouseAccessGrant: WarehouseAccessGrant | null;
  readonly requireWarehouseGrant: boolean;
  readonly targetTenantId: TenantId;
  readonly warehouseId: WarehouseId;
  readonly requiredPermission: PermissionCode;
}): CancellationReturnDiagnostic | null {
  if (
    !params.tenantContext ||
    params.tenantContext.source !== 'auth_token' ||
    params.tenantContext.isolationMode !== 'strict_row_scoped'
  ) {
    return diag('UNVERIFIED_TENANT_CONTEXT', 'blocking', 'tenantContext', 'Server-verified auth_token TenantContext with strict_row_scoped isolation is required.');
  }
  if (params.tenantContext.tenantId !== params.targetTenantId) {
    return diag('TENANT_MISMATCH', 'blocking', 'targetTenantId', 'targetTenantId does not match verified TenantContext.tenantId.');
  }
  if (params.principal?.actorKind === ActorKind.AiAgent) {
    return diag('AI_ACTOR_FORBIDDEN', 'blocking', 'principal.actorKind', 'AI actors cannot authorize or execute cancellations, returns, or compensations (NO_AI).');
  }
  const guard = evaluateGovernanceGuard({
    principal: params.principal,
    targetTenantId: params.targetTenantId,
    requiredPermission: params.requiredPermission,
    isStateMutating: false,
  });
  if (!guard.allowed) {
    return diag(
      params.principal.tenantId !== params.targetTenantId ? 'TENANT_MISMATCH' : 'PERMISSION_DENIED',
      'blocking',
      'principal',
      guard.reason,
    );
  }
  if (params.requireWarehouseGrant) {
    const grant = params.warehouseAccessGrant;
    if (
      !grant ||
      grant.status !== 'explicit_allowlist' ||
      grant.source !== 'server_verified_allowlist' ||
      grant.tenantId !== params.targetTenantId ||
      !grant.allowedWarehouseIds.includes(params.warehouseId)
    ) {
      return diag('WAREHOUSE_ACCESS_DENIED', 'blocking', 'warehouseAccessGrant', 'Missing or non-matching server-verified WarehouseAccessGrant (MW_GAP_10).');
    }
  }
  return null;
}

function validateApprovalRef(
  ref: SalesApprovalEvidenceRef | null | undefined,
  params: {
    readonly expectedTenantId: TenantId;
    readonly expectedSubjectId: string;
    readonly expectedSubjectType: SalesApprovalEvidenceRef['subjectType'];
    readonly initiatorActorId: ActorId;
    readonly evaluatedAtIso: string;
    readonly evalSec: bigint;
  },
): CancellationReturnDiagnostic | null {
  if (!ref || typeof ref !== 'object') {
    return diag('APPROVAL_MISSING_OR_INVALID', 'blocking', 'approvalRef', `Approval evidence of type "${params.expectedSubjectType}" is required.`);
  }
  if (ref.tenantId !== params.expectedTenantId) {
    return diag('TENANT_MISMATCH', 'blocking', 'approvalRef.tenantId', 'Approval evidence tenantId does not match targetTenantId.');
  }
  if (ref.subjectId !== params.expectedSubjectId || ref.subjectType !== params.expectedSubjectType) {
    return diag(
      'APPROVAL_MISSING_OR_INVALID',
      'blocking',
      'approvalRef',
      `Approval must bind to subjectType="${params.expectedSubjectType}" and subjectId="${params.expectedSubjectId}".`,
    );
  }
  if (ref.status !== 'approved') {
    return diag('APPROVAL_MISSING_OR_INVALID', 'blocking', 'approvalRef.status', `Approval status must be "approved" (received "${ref.status}").`);
  }
  if ((ref.approvedByActorKind as ActorKind) === ActorKind.AiAgent) {
    return diag('AI_ACTOR_FORBIDDEN', 'blocking', 'approvalRef.approvedByActorKind', 'AI actors cannot issue approval evidence (NO_AI).');
  }
  if (
    !isValidTrimmedId(ref.approvalRefId) ||
    !isValidTrimmedId(ref.approvedByActorId) ||
    !isValidTrimmedId(ref.submittedByActorId)
  ) {
    return diag('APPROVAL_MISSING_OR_INVALID', 'blocking', 'approvalRef', 'Approval identifiers must be valid trimmed non-empty strings.');
  }
  if (
    ref.approvedByActorId === ref.submittedByActorId ||
    ref.approvedByActorId === params.initiatorActorId
  ) {
    return diag('SEGREGATION_OF_DUTIES_VIOLATION', 'blocking', 'approvalRef', 'Approver must differ from both submitter and initiating actor (SoD).');
  }
  if (ref.expiresAtIso !== null) {
    const expSec = parseIsoUtcSeconds(ref.expiresAtIso);
    if (expSec === null || params.evalSec > expSec) {
      return diag('APPROVAL_EXPIRED', 'blocking', 'approvalRef.expiresAtIso', 'Approval evidence has expired or has an invalid expiry timestamp.');
    }
  }
  const p5Check = validatePartyApprovalEvidence(
    ref.partyApprovalEvidence,
    params.expectedTenantId,
    params.evaluatedAtIso,
  );
  if (!p5Check.valid || !p5Check.value) {
    return diag(
      'APPROVAL_MISSING_OR_INVALID',
      'blocking',
      'approvalRef.partyApprovalEvidence',
      `Inner P5 approval evidence invalid (${p5Check.findings.map((f) => f.code).join(', ')}).`,
    );
  }
  if (p5Check.value.status !== 'approved' || !p5Check.value.approverPermissionGranted) {
    return diag('APPROVAL_MISSING_OR_INVALID', 'blocking', 'approvalRef.partyApprovalEvidence', 'Inner P5 approval is not approved or lacks permission.');
  }
  if (p5Check.value.approverActorKind === ActorKind.AiAgent) {
    return diag('AI_ACTOR_FORBIDDEN', 'blocking', 'approvalRef.partyApprovalEvidence.approverActorKind', 'AI actors cannot issue P5 approval evidence.');
  }
  if (p5Check.value.approverActorId !== ref.approvedByActorId) {
    return diag('APPROVAL_MISSING_OR_INVALID', 'blocking', 'approvalRef.partyApprovalEvidence.approverActorId', 'Inner P5 approverActorId does not match outer approvedByActorId.');
  }
  return null;
}

function collectUnresolvedGates(candidates: readonly P6OwnerDecisionId[]): P6OwnerDecisionId[] {
  const unique = new Set<P6OwnerDecisionId>();
  for (const id of candidates) {
    if (P6_OWNER_DECISION_REGISTER[id]?.status === 'UNRESOLVED_POLICY_REQUIRED') {
      unique.add(id);
    }
  }
  return [...unique].sort(utf16Compare);
}

// ---------------------------------------------------------------------------
// 1. Order Cancellation Planning (Pure, Deterministic, Fail-Closed)
// ---------------------------------------------------------------------------

function rejectCancel(diagnostics: readonly CancellationReturnDiagnostic[], stage: CancellationStage | null = null): OrderCancellationPlanResult {
  return deepFreeze({
    ok: false,
    status: 'REJECTED',
    stage,
    snapshot: null,
    isExecutionReady: false,
    isCancellationExecuted: false,
    isReservationReleased: false,
    isStockMovementPosted: false,
    isInvoiceMutated: false,
    isPricingSnapshotMutated: false,
    diagnostics,
  });
}

export function planOrderCancellation(request: OrderCancellationRequest): OrderCancellationPlanResult {
  const diagnostics: CancellationReturnDiagnostic[] = [];
  scanHostileInput(request, 'request', diagnostics);
  if (diagnostics.length > 0) return rejectCancel(diagnostics);

  const isPostConfirm = request.orderStatus === 'confirmed' || request.orderStatus === 'partially_fulfilled';
  const stage: CancellationStage | null = SALES_ORDER_TERMINAL_STATES.includes(request.orderStatus)
    ? null
    : isPostConfirm
      ? 'post_confirmation'
      : 'pre_confirmation';

  const authErr = validateAuth({
    principal: request.principal,
    tenantContext: request.tenantContext,
    warehouseAccessGrant: request.warehouseAccessGrant,
    requireWarehouseGrant: isPostConfirm,
    targetTenantId: request.targetTenantId,
    warehouseId: request.fulfilmentWarehouseId,
    requiredPermission: SALES_PROVISIONAL_PERMISSIONS.ORDER_CANCEL,
  });
  if (authErr) return rejectCancel([authErr], stage);

  if (
    !isValidTrimmedId(request.planId) ||
    !isValidTrimmedId(request.idempotencyKey) ||
    !SHA256_HEX_PATTERN.test(request.requestHashSha256) ||
    !isValidTrimmedId(request.targetTenantId) ||
    !isValidTrimmedId(request.salesOrderId) ||
    !isValidTrimmedId(request.partyId) ||
    !isValidTrimmedId(request.customerId) ||
    !isValidTrimmedId(request.fulfilmentWarehouseId) ||
    !Number.isSafeInteger(request.orderVersion) ||
    request.orderVersion < 1 ||
    !isValidTrimmedId(request.reasonCode) ||
    !isValidText(request.reasonDetail)
  ) {
    return rejectCancel([diag('INVALID_INPUT', 'blocking', 'request', 'Invalid cancellation identifiers, version, request hash, or reason.')], stage);
  }

  const evalSec = parseIsoUtcSeconds(request.evaluatedAtIso);
  if (evalSec === null) {
    return rejectCancel([diag('INVALID_INPUT', 'blocking', 'evaluatedAtIso', 'Invalid ISO-8601 UTC timestamp.')], stage);
  }

  // Duplicate / ambiguous command check
  for (const prev of request.priorCancellationKeys) {
    if (prev.idempotencyKey === request.idempotencyKey) {
      if (prev.outcome === 'ambiguous_unknown' || prev.requestHashSha256 !== request.requestHashSha256) {
        return rejectCancel([diag('AMBIGUOUS_RETRY_OUTCOME', 'blocking', 'idempotencyKey', 'Prior cancellation outcome is ambiguous or hash-conflicted.')], stage);
      }
      return rejectCancel([diag('DUPLICATE_CANCELLATION_COMMAND', 'blocking', 'idempotencyKey', 'Duplicate cancellation command rejected.')], stage);
    }
  }

  // Lifecycle eligibility against P6.02 SALES_ORDER_TRANSITIONS
  if (SALES_ORDER_TERMINAL_STATES.includes(request.orderStatus)) {
    return rejectCancel([diag('ORDER_TERMINAL_STATE', 'blocking', 'orderStatus', `Terminal order status "${request.orderStatus}" cannot be cancelled.`)], null);
  }
  const rule = SALES_ORDER_TRANSITIONS.find((r) => r.from === request.orderStatus && r.to === 'cancelled');
  if (!rule) {
    return rejectCancel([diag('ORDER_NOT_CANCELLABLE', 'blocking', 'orderStatus', `No cancellation transition from "${request.orderStatus}".`)], stage);
  }

  // Confirmed pricing snapshot verification (mandatory post-confirmation)
  let pricingSnapshotId: string | null = null;
  let pricingSnapshotDigest: string | null = null;
  if (request.confirmedPricingSnapshot !== null) {
    const pv = verifyPricingSnapshot(request.confirmedPricingSnapshot);
    if (!pv.valid) {
      return rejectCancel([diag('PRICING_SNAPSHOT_INVALID_OR_MISSING', 'blocking', 'confirmedPricingSnapshot', 'Confirmed pricing snapshot failed P6.08 integrity verification.')], stage);
    }
    if (request.confirmedPricingSnapshot.inputs.tenantId !== request.targetTenantId) {
      return rejectCancel([diag('TENANT_MISMATCH', 'blocking', 'confirmedPricingSnapshot.inputs.tenantId', 'Pricing snapshot tenant mismatch.')], stage);
    }
    pricingSnapshotId = request.confirmedPricingSnapshot.priceSnapshotId;
    pricingSnapshotDigest = request.confirmedPricingSnapshot.integrityDigest;
  } else if (isPostConfirm) {
    return rejectCancel([diag('PRICING_SNAPSHOT_INVALID_OR_MISSING', 'blocking', 'confirmedPricingSnapshot', 'Post-confirmation cancellation must preserve the verified confirmed pricing snapshot.')], stage);
  }

  // Post-confirmation approval validation (P5 + SoD + subject binding; ignores caller booleans)
  let approvalRefId: string | null = null;
  if (rule.requiresSegregationOfDuties) {
    const expectedSubjectType: SalesApprovalEvidenceRef['subjectType'] =
      request.orderStatus === 'partially_fulfilled' ? 'partial_fulfilment_closure' : 'order_cancellation';
    const appErr = validateApprovalRef(request.approvalRef, {
      expectedTenantId: request.targetTenantId,
      expectedSubjectId: request.salesOrderId,
      expectedSubjectType,
      initiatorActorId: request.principal.actorId,
      evaluatedAtIso: request.evaluatedAtIso,
      evalSec,
    });
    if (appErr) return rejectCancel([appErr], stage);
    approvalRefId = request.approvalRef!.approvalRefId;
  }

  // Line-level quantity validation & non-overlap with fulfilled qty
  if (!Array.isArray(request.lines) || request.lines.length === 0) {
    return rejectCancel([diag('INVALID_INPUT', 'blocking', 'lines', 'At least one order line is required.')], stage);
  }
  const seenLines = new Set<string>();
  const linePlans: SerializedCancellationLinePlan[] = [];
  let sumOrdered = 0n;
  let sumFulfilled = 0n;
  let sumAlreadyCanc = 0n;
  let sumReqCanc = 0n;
  let sumProjCanc = 0n;
  let sumRemaining = 0n;

  for (let i = 0; i < request.lines.length; i += 1) {
    const line = request.lines[i];
    const lp = `lines[${i}]`;
    if (
      !isValidTrimmedId(line.salesOrderLineId) ||
      !isValidTrimmedId(line.productId) ||
      !isValidTrimmedId(line.baseUnitId) ||
      !isValidTrimmedId(line.priceSnapshotId)
    ) {
      return rejectCancel([diag('INVALID_INPUT', 'blocking', lp, 'Line identifiers and priceSnapshotId must be valid.')], stage);
    }
    if (seenLines.has(line.salesOrderLineId)) {
      return rejectCancel([diag('DUPLICATE_LINE_REFERENCE', 'blocking', `${lp}.salesOrderLineId`, `Duplicate order line "${line.salesOrderLineId}".`)], stage);
    }
    seenLines.add(line.salesOrderLineId);
    if (line.tenantId !== request.targetTenantId) {
      return rejectCancel([diag('TENANT_MISMATCH', 'blocking', `${lp}.tenantId`, 'Order line tenant mismatch.')], stage);
    }
    if (line.salesOrderId !== request.salesOrderId) {
      return rejectCancel([diag('IDENTITY_MISMATCH', 'blocking', `${lp}.salesOrderId`, 'Order line salesOrderId mismatch.')], stage);
    }
    if (line.warehouseId !== request.fulfilmentWarehouseId) {
      return rejectCancel([diag('CROSS_WAREHOUSE_SUBSTITUTION_FORBIDDEN', 'blocking', `${lp}.warehouseId`, 'Order line warehouse mismatch.')], stage);
    }
    if (
      typeof line.orderedQty !== 'bigint' ||
      typeof line.fulfilledQty !== 'bigint' ||
      typeof line.alreadyCancelledQty !== 'bigint' ||
      typeof line.requestedCancelQty !== 'bigint' ||
      line.orderedQty <= 0n ||
      line.fulfilledQty < 0n ||
      line.alreadyCancelledQty < 0n ||
      line.requestedCancelQty < 0n ||
      line.orderedQty > MAX_INVENTORY_SCALED_QUANTITY
    ) {
      return rejectCancel([diag('NEGATIVE_QUANTITY_FORBIDDEN', 'blocking', lp, 'Invalid or negative BigInt line quantities.')], stage);
    }
    const ord: bigint = line.orderedQty;
    const ful: bigint = line.fulfilledQty;
    const alreadyCanc: bigint = line.alreadyCancelledQty;
    const reqCanc: bigint = line.requestedCancelQty;
    if (ful + alreadyCanc > ord) {
      return rejectCancel([diag('CANCELLATION_OVERLAPS_FULFILLED', 'blocking', lp, 'Existing fulfilled + cancelled exceeds orderedQty.')], stage);
    }
    const cancellable: bigint = BigInt(ord - ful) - alreadyCanc;
    if (reqCanc > cancellable) {
      return rejectCancel([
        diag(
          ful > 0n ? 'CANCELLATION_OVERLAPS_FULFILLED' : 'CANCELLATION_EXCEEDS_CANCELLABLE',
          'blocking',
          `${lp}.requestedCancelQty`,
          `Requested cancel (${reqCanc.toString()}) exceeds cancellable qty (${cancellable.toString()}); fulfilled qty (${ful.toString()}) cannot be cancelled.`,
        ),
      ], stage);
    }
    const projCanc: bigint = alreadyCanc + reqCanc;
    const remOpen: bigint = BigInt(cancellable - reqCanc);

    linePlans.push({
      salesOrderLineId: line.salesOrderLineId,
      productId: line.productId,
      baseUnitId: line.baseUnitId,
      warehouseId: line.warehouseId,
      priceSnapshotId: line.priceSnapshotId,
      reservationId: line.reservationId,
      orderedQtyScaled: line.orderedQty.toString(),
      fulfilledQtyScaled: line.fulfilledQty.toString(),
      alreadyCancelledQtyScaled: line.alreadyCancelledQty.toString(),
      cancellableQtyScaled: cancellable.toString(),
      requestedCancelQtyScaled: line.requestedCancelQty.toString(),
      projectedCancelledQtyScaled: projCanc.toString(),
      remainingOpenQtyScaled: remOpen.toString(),
    });

    sumOrdered += line.orderedQty;
    sumFulfilled += line.fulfilledQty;
    sumAlreadyCanc += line.alreadyCancelledQty;
    sumReqCanc += line.requestedCancelQty;
    sumProjCanc += projCanc;
    sumRemaining += remOpen;
  }

  linePlans.sort((a, b) => utf16Compare(a.salesOrderLineId, b.salesOrderLineId));

  if (sumReqCanc === 0n) {
    return rejectCancel([diag('INVALID_INPUT', 'blocking', 'lines', 'Total requested cancellation quantity must be strictly positive.')], stage);
  }

  const requiredCompensationActions: CompensationActionType[] = [];
  if (request.orderStatus === 'confirmed') {
    requiredCompensationActions.push('release_p35_reservation_full');
  } else if (request.orderStatus === 'partially_fulfilled') {
    requiredCompensationActions.push('release_p35_reservation_unconsumed_only', 'preserve_dispatched_sales');
  }

  const requiredPolicyGates = collectUnresolvedGates(rule.requiredPolicyGates);
  const unmetPrerequisites = [
    ...requiredPolicyGates.map((g) => `${g}_UNRESOLVED`),
    'RC-DB-01_NO_AUTHORITATIVE_POSTGRES',
    'RC-IDEM-01_NO_DURABLE_IDEMPOTENCY',
    'P3_5_HIGH_01_DISJOINT_LEDGER_RESERVATION_TX',
    'WAREHOUSE_POSTING_DISABLED',
  ];

  const unsigned: Omit<ImmutableCancellationPlanSnapshot, 'integrityDigest'> = {
    version: CANCELLATION_RETURNS_VERSION,
    integrityAlgorithm: CANCELLATION_RETURNS_INTEGRITY_ALGORITHM,
    kind: 'order_cancellation_plan',
    planId: request.planId,
    domainId: DomainId.CoreDistribution,
    aiAuthorityLevel: AiAuthorityLevel.None,
    quantityScale: CANCELLATION_RETURNS_QUANTITY_SCALE,
    isImmutable: true,
    isCancellationExecuted: false,
    isReservationReleased: false,
    isStockMovementPosted: false,
    isInvoiceMutated: false,
    isPricingSnapshotMutated: false,
    isLedgerEntryPosted: false,
    isPolicyRatified: false,
    isProductionAuthorized: false,
    header: {
      tenantId: request.targetTenantId,
      salesOrderId: request.salesOrderId,
      orderVersion: request.orderVersion,
      orderStatus: request.orderStatus,
      stage: stage!,
      partyId: request.partyId,
      customerId: request.customerId,
      fulfilmentWarehouseId: request.fulfilmentWarehouseId,
      idempotencyKey: request.idempotencyKey,
      requestHashSha256: request.requestHashSha256,
      reasonCode: request.reasonCode,
      evaluatedAtIso: request.evaluatedAtIso,
      confirmedPricingSnapshotId: pricingSnapshotId,
      confirmedPricingSnapshotDigest: pricingSnapshotDigest,
      approvalRefId,
    },
    linePlans,
    totals: {
      totalOrderedQtyScaled: sumOrdered.toString(),
      totalFulfilledQtyScaled: sumFulfilled.toString(),
      totalAlreadyCancelledQtyScaled: sumAlreadyCanc.toString(),
      totalRequestedCancelQtyScaled: sumReqCanc.toString(),
      totalProjectedCancelledQtyScaled: sumProjCanc.toString(),
      totalRemainingOpenQtyScaled: sumRemaining.toString(),
    },
    requiredCompensationActions,
    requiredPolicyGates,
    unmetPrerequisites,
  };

  const snapshot: ImmutableCancellationPlanSnapshot = deepFreeze({
    ...unsigned,
    integrityDigest: computeCanonicalDigest(unsigned),
  });

  return deepFreeze({
    ok: true,
    status: 'ELIGIBLE_PLAN_POLICY_BLOCKED',
    stage,
    snapshot,
    isExecutionReady: false,
    isCancellationExecuted: false,
    isReservationReleased: false,
    isStockMovementPosted: false,
    isInvoiceMutated: false,
    isPricingSnapshotMutated: false,
    diagnostics: [
      diag(
        'POLICY_GATE_UNRESOLVED',
        'warning',
        'requiredPolicyGates',
        `Cancellation plan eligible for review but blocked pending policy (${requiredPolicyGates.join(', ')}) and live DB.`,
      ),
    ],
  });
}

// ---------------------------------------------------------------------------
// 2. Sales Return Planning (Pure, Deterministic, Stock-Safe, Fail-Closed)
// ---------------------------------------------------------------------------

function rejectReturn(diagnostics: readonly CancellationReturnDiagnostic[]): SalesReturnPlanResult {
  return deepFreeze({
    ok: false,
    status: 'REJECTED',
    snapshot: null,
    isExecutionReady: false,
    isStockMovementPosted: false,
    goodsAutomaticallySaleable: false,
    createsCreditNoteAutomatically: false,
    impliesRefundAuthorization: false,
    originalInvoiceMutated: false,
    originalPricingSnapshotMutated: false,
    diagnostics,
  });
}

export function planSalesReturn(request: SalesReturnPlanRequest): SalesReturnPlanResult {
  const diagnostics: CancellationReturnDiagnostic[] = [];
  scanHostileInput(request, 'request', diagnostics);
  if (diagnostics.length > 0) return rejectReturn(diagnostics);

  const rule = SALES_RETURN_TRANSITIONS.find(
    (r) => r.from === request.currentStatus && r.to === request.targetStatus,
  );
  const reqPerm = rule?.requiredPermission ?? SALES_PROVISIONAL_PERMISSIONS.RETURN_REQUEST;
  const authErr = validateAuth({
    principal: request.principal,
    tenantContext: request.tenantContext,
    warehouseAccessGrant: request.warehouseAccessGrant,
    requireWarehouseGrant: true,
    targetTenantId: request.targetTenantId,
    warehouseId: request.receivingWarehouseId,
    requiredPermission: reqPerm,
  });
  if (authErr) return rejectReturn([authErr]);

  if (
    !isValidTrimmedId(request.planId) ||
    !isValidTrimmedId(request.salesReturnId) ||
    !isValidTrimmedId(request.idempotencyKey) ||
    !SHA256_HEX_PATTERN.test(request.requestHashSha256) ||
    !isValidTrimmedId(request.targetTenantId) ||
    !isValidTrimmedId(request.partyId) ||
    !isValidTrimmedId(request.customerId) ||
    !isValidTrimmedId(request.sourceOrderId) ||
    !isValidTrimmedId(request.sourceSaleId) ||
    !isValidTrimmedId(request.receivingWarehouseId) ||
    !isValidTrimmedId(request.reasonCode) ||
    !isValidText(request.reasonDetail)
  ) {
    return rejectReturn([diag('INVALID_INPUT', 'blocking', 'request', 'Invalid return identifiers, request hash, or reason.')]);
  }
  const evalSec = parseIsoUtcSeconds(request.evaluatedAtIso);
  if (evalSec === null) {
    return rejectReturn([diag('INVALID_INPUT', 'blocking', 'evaluatedAtIso', 'Invalid ISO-8601 UTC timestamp.')]);
  }

  // Lifecycle transition validation strictly against P6.02 SALES_RETURN_TRANSITIONS
  if (SALES_RETURN_TERMINAL_STATES.includes(request.currentStatus)) {
    return rejectReturn([diag('RETURN_TERMINAL_STATE', 'blocking', 'currentStatus', `Terminal return status "${request.currentStatus}" cannot transition.`)]);
  }
  if (!rule) {
    return rejectReturn([diag('ILLEGAL_RETURN_TRANSITION', 'blocking', 'targetStatus', `Illegal return transition "${request.currentStatus}" -> "${request.targetStatus}".`)]);
  }

  // Verify immutable P6.08 original pricing snapshot (never coerce missing to zero)
  const pv = verifyPricingSnapshot(request.originalPricingSnapshot);
  if (!pv.valid) {
    return rejectReturn([diag('PRICING_SNAPSHOT_INVALID_OR_MISSING', 'blocking', 'originalPricingSnapshot', 'Original pricing snapshot failed P6.08 integrity verification.')]);
  }
  if (request.originalPricingSnapshot.inputs.tenantId !== request.targetTenantId) {
    return rejectReturn([diag('TENANT_MISMATCH', 'blocking', 'originalPricingSnapshot.inputs.tenantId', 'Pricing snapshot tenant mismatch.')]);
  }

  // Approval check for transitions requiring SoD / authorization (ignores caller booleans)
  let approvalRefId: string | null = null;
  if (rule.requiresSegregationOfDuties) {
    const appErr = validateApprovalRef(request.approvalRef, {
      expectedTenantId: request.targetTenantId,
      expectedSubjectId: request.salesReturnId,
      expectedSubjectType: 'sales_return_approval',
      initiatorActorId: request.principal.actorId,
      evaluatedAtIso: request.evaluatedAtIso,
      evalSec,
    });
    if (appErr) return rejectReturn([appErr]);
    approvalRefId = request.approvalRef!.approvalRefId;
  }

  // Multi-batch prior return tracking & duplicate protection
  const seenReturnIds = new Set<string>([request.salesReturnId]);
  const priorReturnedBySaleLine = new Map<string, bigint>();
  for (let i = 0; i < request.priorReturns.length; i += 1) {
    const pr = request.priorReturns[i];
    const pp = `priorReturns[${i}]`;
    if (pr.tenantId !== request.targetTenantId) {
      return rejectReturn([diag('TENANT_MISMATCH', 'blocking', `${pp}.tenantId`, 'Prior return tenant mismatch.')]);
    }
    if (
      pr.sourceOrderId !== request.sourceOrderId ||
      pr.sourceSaleId !== request.sourceSaleId ||
      pr.customerId !== request.customerId ||
      (request.sourceInvoiceId !== null && pr.sourceInvoiceId !== request.sourceInvoiceId)
    ) {
      return rejectReturn([diag('IDENTITY_MISMATCH', 'blocking', pp, 'Prior return order/sale/invoice/customer mismatch.')]);
    }
    if (pr.status === 'ambiguous_unknown') {
      return rejectReturn([diag('AMBIGUOUS_RETRY_OUTCOME', 'blocking', `${pp}.status`, 'Prior return has ambiguous outcome; fail closed.')]);
    }
    if (pr.idempotencyKey === request.idempotencyKey) {
      return rejectReturn([
        diag(
          pr.requestHashSha256 === request.requestHashSha256 ? 'DUPLICATE_RETURN_COMMAND' : 'AMBIGUOUS_RETRY_OUTCOME',
          'blocking',
          `${pp}.idempotencyKey`,
          'Return idempotencyKey already used.',
        ),
      ]);
    }
    if (seenReturnIds.has(pr.salesReturnId)) {
      return rejectReturn([diag('DUPLICATE_RETURN_COMMAND', 'blocking', `${pp}.salesReturnId`, `Duplicate salesReturnId "${pr.salesReturnId}".`)]);
    }
    seenReturnIds.add(pr.salesReturnId);
    if (pr.status !== 'rejected' && pr.status !== 'cancelled') {
      for (const pl of pr.lines) {
        if (typeof pl.returnedQty !== 'bigint' || pl.returnedQty <= 0n) {
          return rejectReturn([diag('NEGATIVE_QUANTITY_FORBIDDEN', 'blocking', pp, 'Prior return line quantity must be strictly positive BigInt.')]);
        }
        priorReturnedBySaleLine.set(pl.sourceSaleLineId, (priorReturnedBySaleLine.get(pl.sourceSaleLineId) ?? 0n) + pl.returnedQty);
      }
    }
  }

  // Validate return lines, exact disposition conservation, and non-saleable staging
  if (!Array.isArray(request.lines) || request.lines.length === 0) {
    return rejectReturn([diag('INVALID_INPUT', 'blocking', 'lines', 'At least one sales return line is required.')]);
  }
  const seenReturnLines = new Set<string>();
  const linePlans: SerializedSalesReturnLinePlan[] = [];
  let sumFulfilled = 0n;
  let sumAlready = 0n;
  let sumReq = 0n;
  let sumResalable = 0n;
  let sumQuarantine = 0n;
  let sumDamaged = 0n;
  let sumExpired = 0n;
  let sumRejected = 0n;

  for (let i = 0; i < request.lines.length; i += 1) {
    const line = request.lines[i];
    const lp = `lines[${i}]`;
    if (
      !isValidTrimmedId(line.salesReturnLineId) ||
      !isValidTrimmedId(line.sourceOrderLineId) ||
      !isValidTrimmedId(line.sourceSaleLineId) ||
      !isValidTrimmedId(line.productId) ||
      !isValidTrimmedId(line.baseUnitId) ||
      !isValidTrimmedId(line.priceSnapshotId)
    ) {
      return rejectReturn([diag('INVALID_INPUT', 'blocking', lp, 'Return line identifiers and priceSnapshotId must be valid.')]);
    }
    if (seenReturnLines.has(line.salesReturnLineId)) {
      return rejectReturn([diag('DUPLICATE_LINE_REFERENCE', 'blocking', `${lp}.salesReturnLineId`, `Duplicate return line "${line.salesReturnLineId}".`)]);
    }
    seenReturnLines.add(line.salesReturnLineId);
    if (line.tenantId !== request.targetTenantId) {
      return rejectReturn([diag('TENANT_MISMATCH', 'blocking', `${lp}.tenantId`, 'Return line tenant mismatch.')]);
    }
    if (line.warehouseId !== request.receivingWarehouseId) {
      return rejectReturn([diag('CROSS_WAREHOUSE_SUBSTITUTION_FORBIDDEN', 'blocking', `${lp}.warehouseId`, 'Return line warehouse mismatch.')]);
    }
    const qtys = [
      line.originalFulfilledQty,
      line.alreadyReturnedQty,
      line.requestedReturnQty,
      line.acceptedResalableQty,
      line.quarantineQty,
      line.damagedQty,
      line.expiredExcludedQty,
      line.rejectedQty,
    ];
    if (qtys.some((q) => typeof q !== 'bigint')) {
      return rejectReturn([diag('MISSING_REQUIRED_EVIDENCE', 'blocking', lp, 'All return quantities must be explicit BigInt values (never coerced to zero).')]);
    }
    if (qtys.some((q) => q < 0n)) {
      return rejectReturn([diag('NEGATIVE_QUANTITY_FORBIDDEN', 'blocking', lp, 'Negative return or disposition quantities are forbidden.')]);
    }
    if (line.requestedReturnQty === 0n || line.originalFulfilledQty === 0n || line.originalFulfilledQty > MAX_INVENTORY_SCALED_QUANTITY) {
      return rejectReturn([diag('INVALID_INPUT', 'blocking', lp, 'requestedReturnQty and originalFulfilledQty must be positive and bounded.')]);
    }
    const priorSum = priorReturnedBySaleLine.get(line.sourceSaleLineId) ?? 0n;
    if (priorSum !== line.alreadyReturnedQty) {
      return rejectReturn([diag('SNAPSHOT_RECOMPUTATION_MISMATCH', 'blocking', lp, `Prior return batch sum (${priorSum.toString()}) does not match alreadyReturnedQty (${line.alreadyReturnedQty.toString()}).`)]);
    }
    if (line.alreadyReturnedQty + line.requestedReturnQty > line.originalFulfilledQty) {
      return rejectReturn([
        diag(
          'RETURN_EXCEEDS_FULFILLED',
          'blocking',
          `${lp}.requestedReturnQty`,
          `Cumulative return (${(line.alreadyReturnedQty + line.requestedReturnQty).toString()}) exceeds original fulfilled qty (${line.originalFulfilledQty.toString()}).`,
        ),
      ]);
    }
    const dispSum =
      line.acceptedResalableQty +
      line.quarantineQty +
      line.damagedQty +
      line.expiredExcludedQty +
      line.rejectedQty;
    if (dispSum !== line.requestedReturnQty) {
      return rejectReturn([
        diag(
          'RETURN_DISPOSITION_SUM_MISMATCH',
          'blocking',
          lp,
          `Disposition sum (${dispSum.toString()}) must equal requestedReturnQty (${line.requestedReturnQty.toString()}).`,
        ),
      ]);
    }

    const remAfter = line.originalFulfilledQty - line.alreadyReturnedQty - line.requestedReturnQty;
    linePlans.push({
      salesReturnLineId: line.salesReturnLineId,
      sourceOrderLineId: line.sourceOrderLineId,
      sourceSaleLineId: line.sourceSaleLineId,
      sourceInvoiceLineId: line.sourceInvoiceLineId,
      productId: line.productId,
      baseUnitId: line.baseUnitId,
      warehouseId: line.warehouseId,
      batchId: line.batchId,
      priceSnapshotId: line.priceSnapshotId,
      originalFulfilledQtyScaled: line.originalFulfilledQty.toString(),
      alreadyReturnedQtyScaled: line.alreadyReturnedQty.toString(),
      requestedReturnQtyScaled: line.requestedReturnQty.toString(),
      remainingReturnableAfterQtyScaled: remAfter.toString(),
      acceptedResalableQtyScaled: line.acceptedResalableQty.toString(),
      quarantineQtyScaled: line.quarantineQty.toString(),
      damagedQtyScaled: line.damagedQty.toString(),
      expiredExcludedQtyScaled: line.expiredExcludedQty.toString(),
      rejectedQtyScaled: line.rejectedQty.toString(),
      stagedTargetBucket: StockBucket.Unavailable,
      automaticallyBecomesSaleable: false,
    });

    sumFulfilled += line.originalFulfilledQty;
    sumAlready += line.alreadyReturnedQty;
    sumReq += line.requestedReturnQty;
    sumResalable += line.acceptedResalableQty;
    sumQuarantine += line.quarantineQty;
    sumDamaged += line.damagedQty;
    sumExpired += line.expiredExcludedQty;
    sumRejected += line.rejectedQty;
  }

  linePlans.sort((a, b) => utf16Compare(a.salesReturnLineId, b.salesReturnLineId));

  const requiredPolicyGates = collectUnresolvedGates([
    ...rule.requiredPolicyGates,
    'P6-OD-04',
    'P6-OD-05',
    'P6-OD-07',
    'P6-OD-09',
  ]);
  const unmetPrerequisites = [
    ...requiredPolicyGates.map((g) => `${g}_UNRESOLVED`),
    'RC-DB-01_NO_AUTHORITATIVE_POSTGRES',
    'RC-IDEM-01_NO_DURABLE_IDEMPOTENCY',
    'P3_5_HIGH_01_DISJOINT_LEDGER_RESERVATION_TX',
    'WAREHOUSE_POSTING_DISABLED',
    'NO_TAX_DETERMINATION_ENGINE',
    'NO_INVOICE_PERSISTENCE_SCHEMA',
  ];

  const unsigned: Omit<ImmutableSalesReturnPlanSnapshot, 'integrityDigest'> = {
    version: CANCELLATION_RETURNS_VERSION,
    integrityAlgorithm: CANCELLATION_RETURNS_INTEGRITY_ALGORITHM,
    kind: 'sales_return_plan',
    planId: request.planId,
    salesReturnId: request.salesReturnId,
    domainId: DomainId.CoreDistribution,
    aiAuthorityLevel: AiAuthorityLevel.None,
    quantityScale: CANCELLATION_RETURNS_QUANTITY_SCALE,
    isImmutable: true,
    isReturnExecuted: false,
    isStockMovementPosted: false,
    goodsAutomaticallySaleable: false,
    createsCreditNoteAutomatically: false,
    impliesRefundAuthorization: false,
    originalInvoiceMutated: false,
    originalPricingSnapshotMutated: false,
    isLedgerEntryPosted: false,
    isPolicyRatified: false,
    isProductionAuthorized: false,
    header: {
      tenantId: request.targetTenantId,
      partyId: request.partyId,
      customerId: request.customerId,
      sourceOrderId: request.sourceOrderId,
      sourceSaleId: request.sourceSaleId,
      sourceInvoiceId: request.sourceInvoiceId,
      receivingWarehouseId: request.receivingWarehouseId,
      currentStatus: request.currentStatus,
      targetStatus: request.targetStatus,
      idempotencyKey: request.idempotencyKey,
      requestHashSha256: request.requestHashSha256,
      reasonCode: request.reasonCode,
      evaluatedAtIso: request.evaluatedAtIso,
      originalPricingSnapshotId: request.originalPricingSnapshot.priceSnapshotId,
      originalPricingSnapshotDigest: request.originalPricingSnapshot.integrityDigest,
      approvalRefId,
    },
    linePlans,
    totals: {
      totalOriginalFulfilledQtyScaled: sumFulfilled.toString(),
      totalAlreadyReturnedQtyScaled: sumAlready.toString(),
      totalRequestedReturnQtyScaled: sumReq.toString(),
      totalAcceptedResalableStagedQtyScaled: sumResalable.toString(),
      totalQuarantineQtyScaled: sumQuarantine.toString(),
      totalDamagedQtyScaled: sumDamaged.toString(),
      totalExpiredExcludedQtyScaled: sumExpired.toString(),
      totalRejectedQtyScaled: sumRejected.toString(),
    },
    requiredPolicyGates,
    unmetPrerequisites,
  };

  const snapshot: ImmutableSalesReturnPlanSnapshot = deepFreeze({
    ...unsigned,
    integrityDigest: computeCanonicalDigest(unsigned),
  });

  return deepFreeze({
    ok: true,
    status: 'ELIGIBLE_PLAN_POLICY_BLOCKED',
    snapshot,
    isExecutionReady: false,
    isStockMovementPosted: false,
    goodsAutomaticallySaleable: false,
    createsCreditNoteAutomatically: false,
    impliesRefundAuthorization: false,
    originalInvoiceMutated: false,
    originalPricingSnapshotMutated: false,
    diagnostics: [
      diag(
        'POLICY_GATE_UNRESOLVED',
        'warning',
        'requiredPolicyGates',
        'Sales return plan eligible for review; goods stay staged in Unavailable bucket, no credit note or refund authorized.',
      ),
    ],
  });
}

// ---------------------------------------------------------------------------
// 3. Snapshot Integrity & Exact BigInt Conservation Verifiers
// ---------------------------------------------------------------------------

export function verifyCancellationPlanSnapshot(snapshot: unknown): SnapshotVerificationResult {
  const diagnostics: CancellationReturnDiagnostic[] = [];
  scanHostileInput(snapshot, 'snapshot', diagnostics);
  if (diagnostics.length > 0 || !isPlainObject(snapshot)) {
    return deepFreeze({ valid: false, version: null, diagnostics: diagnostics.length > 0 ? diagnostics : [diag('INVALID_INPUT', 'blocking', 'snapshot', 'Snapshot must be a plain object.')] });
  }
  const version = typeof snapshot.version === 'string' ? snapshot.version : null;
  if (version !== CANCELLATION_RETURNS_VERSION || snapshot.kind !== 'order_cancellation_plan') {
    return deepFreeze({ valid: false, version, diagnostics: [diag('SNAPSHOT_VERSION_UNSUPPORTED', 'blocking', 'snapshot.version', 'Unsupported cancellation snapshot version or kind.')] });
  }
  if (
    snapshot.integrityAlgorithm !== CANCELLATION_RETURNS_INTEGRITY_ALGORITHM ||
    snapshot.quantityScale !== CANCELLATION_RETURNS_QUANTITY_SCALE ||
    snapshot.isImmutable !== true ||
    snapshot.domainId !== DomainId.CoreDistribution ||
    snapshot.aiAuthorityLevel !== AiAuthorityLevel.None ||
    snapshot.isCancellationExecuted !== false ||
    snapshot.isReservationReleased !== false ||
    snapshot.isStockMovementPosted !== false ||
    snapshot.isInvoiceMutated !== false ||
    snapshot.isPricingSnapshotMutated !== false ||
    snapshot.isLedgerEntryPosted !== false ||
    snapshot.isPolicyRatified !== false ||
    snapshot.isProductionAuthorized !== false
  ) {
    diagnostics.push(diag('SNAPSHOT_INTEGRITY_MISMATCH', 'blocking', 'snapshot', 'Cancellation snapshot non-claim or immutability invariant violated.'));
  }
  const { header, linePlans, totals, requiredCompensationActions, requiredPolicyGates, unmetPrerequisites } = snapshot;
  if (!isPlainObject(header) || !Array.isArray(linePlans) || !isPlainObject(totals) || !Array.isArray(requiredCompensationActions) || !Array.isArray(requiredPolicyGates) || !Array.isArray(unmetPrerequisites)) {
    diagnostics.push(diag('INVALID_INPUT', 'blocking', 'snapshot', 'Cancellation snapshot missing required sections.'));
    return deepFreeze({ valid: false, version, diagnostics });
  }
  const unsigned = {
    version: snapshot.version,
    integrityAlgorithm: snapshot.integrityAlgorithm,
    kind: snapshot.kind,
    planId: snapshot.planId,
    domainId: snapshot.domainId,
    aiAuthorityLevel: snapshot.aiAuthorityLevel,
    quantityScale: snapshot.quantityScale,
    isImmutable: snapshot.isImmutable,
    isCancellationExecuted: snapshot.isCancellationExecuted,
    isReservationReleased: snapshot.isReservationReleased,
    isStockMovementPosted: snapshot.isStockMovementPosted,
    isInvoiceMutated: snapshot.isInvoiceMutated,
    isPricingSnapshotMutated: snapshot.isPricingSnapshotMutated,
    isLedgerEntryPosted: snapshot.isLedgerEntryPosted,
    isPolicyRatified: snapshot.isPolicyRatified,
    isProductionAuthorized: snapshot.isProductionAuthorized,
    header,
    linePlans,
    totals,
    requiredCompensationActions,
    requiredPolicyGates,
    unmetPrerequisites,
  };
  if (typeof snapshot.integrityDigest !== 'string' || computeCanonicalDigest(unsigned) !== snapshot.integrityDigest) {
    diagnostics.push(diag('SNAPSHOT_INTEGRITY_MISMATCH', 'blocking', 'snapshot.integrityDigest', 'Digest mismatch.'));
  }

  let sOrd = 0n;
  let sFul = 0n;
  let sAC = 0n;
  let sRC = 0n;
  let sPC = 0n;
  let sRem = 0n;
  for (let i = 0; i < linePlans.length; i += 1) {
    const lp = linePlans[i];
    if (
      !isPlainObject(lp) ||
      typeof lp.orderedQtyScaled !== 'string' || !UNSIGNED_INT_PATTERN.test(lp.orderedQtyScaled) ||
      typeof lp.fulfilledQtyScaled !== 'string' || !UNSIGNED_INT_PATTERN.test(lp.fulfilledQtyScaled) ||
      typeof lp.alreadyCancelledQtyScaled !== 'string' || !UNSIGNED_INT_PATTERN.test(lp.alreadyCancelledQtyScaled) ||
      typeof lp.requestedCancelQtyScaled !== 'string' || !UNSIGNED_INT_PATTERN.test(lp.requestedCancelQtyScaled) ||
      typeof lp.projectedCancelledQtyScaled !== 'string' || !UNSIGNED_INT_PATTERN.test(lp.projectedCancelledQtyScaled) ||
      typeof lp.remainingOpenQtyScaled !== 'string' || !UNSIGNED_INT_PATTERN.test(lp.remainingOpenQtyScaled)
    ) {
      diagnostics.push(diag('SNAPSHOT_RECOMPUTATION_MISMATCH', 'blocking', `linePlans[${i}]`, 'Malformed cancellation line.'));
      return deepFreeze({ valid: false, version, diagnostics });
    }
    const ord = BigInt(lp.orderedQtyScaled);
    const ful = BigInt(lp.fulfilledQtyScaled);
    const ac = BigInt(lp.alreadyCancelledQtyScaled);
    const rc = BigInt(lp.requestedCancelQtyScaled);
    const pc = BigInt(lp.projectedCancelledQtyScaled);
    const rem = BigInt(lp.remainingOpenQtyScaled);
    if (ac + rc !== pc || ful + pc + rem !== ord) {
      diagnostics.push(diag('SNAPSHOT_RECOMPUTATION_MISMATCH', 'blocking', `linePlans[${i}]`, 'Cancellation quantity conservation violated.'));
    }
    sOrd += ord; sFul += ful; sAC += ac; sRC += rc; sPC += pc; sRem += rem;
  }
  if (
    totals.totalOrderedQtyScaled !== sOrd.toString() ||
    totals.totalFulfilledQtyScaled !== sFul.toString() ||
    totals.totalAlreadyCancelledQtyScaled !== sAC.toString() ||
    totals.totalRequestedCancelQtyScaled !== sRC.toString() ||
    totals.totalProjectedCancelledQtyScaled !== sPC.toString() ||
    totals.totalRemainingOpenQtyScaled !== sRem.toString()
  ) {
    diagnostics.push(diag('SNAPSHOT_RECOMPUTATION_MISMATCH', 'blocking', 'snapshot.totals', 'Cancellation totals mismatch.'));
  }
  return deepFreeze({ valid: diagnostics.length === 0, version, diagnostics });
}

export function verifySalesReturnPlanSnapshot(snapshot: unknown): SnapshotVerificationResult {
  const diagnostics: CancellationReturnDiagnostic[] = [];
  scanHostileInput(snapshot, 'snapshot', diagnostics);
  if (diagnostics.length > 0 || !isPlainObject(snapshot)) {
    return deepFreeze({ valid: false, version: null, diagnostics: diagnostics.length > 0 ? diagnostics : [diag('INVALID_INPUT', 'blocking', 'snapshot', 'Snapshot must be a plain object.')] });
  }
  const version = typeof snapshot.version === 'string' ? snapshot.version : null;
  if (version !== CANCELLATION_RETURNS_VERSION || snapshot.kind !== 'sales_return_plan') {
    return deepFreeze({ valid: false, version, diagnostics: [diag('SNAPSHOT_VERSION_UNSUPPORTED', 'blocking', 'snapshot.version', 'Unsupported return snapshot version or kind.')] });
  }
  if (
    snapshot.integrityAlgorithm !== CANCELLATION_RETURNS_INTEGRITY_ALGORITHM ||
    snapshot.quantityScale !== CANCELLATION_RETURNS_QUANTITY_SCALE ||
    snapshot.isImmutable !== true ||
    snapshot.domainId !== DomainId.CoreDistribution ||
    snapshot.aiAuthorityLevel !== AiAuthorityLevel.None ||
    snapshot.isReturnExecuted !== false ||
    snapshot.isStockMovementPosted !== false ||
    snapshot.goodsAutomaticallySaleable !== false ||
    snapshot.createsCreditNoteAutomatically !== false ||
    snapshot.impliesRefundAuthorization !== false ||
    snapshot.originalInvoiceMutated !== false ||
    snapshot.originalPricingSnapshotMutated !== false ||
    snapshot.isLedgerEntryPosted !== false ||
    snapshot.isPolicyRatified !== false ||
    snapshot.isProductionAuthorized !== false
  ) {
    diagnostics.push(diag('SNAPSHOT_INTEGRITY_MISMATCH', 'blocking', 'snapshot', 'Sales return snapshot non-claim or safety invariant violated.'));
  }
  const { header, linePlans, totals, requiredPolicyGates, unmetPrerequisites } = snapshot;
  if (!isPlainObject(header) || !Array.isArray(linePlans) || !isPlainObject(totals) || !Array.isArray(requiredPolicyGates) || !Array.isArray(unmetPrerequisites)) {
    diagnostics.push(diag('INVALID_INPUT', 'blocking', 'snapshot', 'Return snapshot missing required sections.'));
    return deepFreeze({ valid: false, version, diagnostics });
  }
  const unsigned = {
    version: snapshot.version,
    integrityAlgorithm: snapshot.integrityAlgorithm,
    kind: snapshot.kind,
    planId: snapshot.planId,
    salesReturnId: snapshot.salesReturnId,
    domainId: snapshot.domainId,
    aiAuthorityLevel: snapshot.aiAuthorityLevel,
    quantityScale: snapshot.quantityScale,
    isImmutable: snapshot.isImmutable,
    isReturnExecuted: snapshot.isReturnExecuted,
    isStockMovementPosted: snapshot.isStockMovementPosted,
    goodsAutomaticallySaleable: snapshot.goodsAutomaticallySaleable,
    createsCreditNoteAutomatically: snapshot.createsCreditNoteAutomatically,
    impliesRefundAuthorization: snapshot.impliesRefundAuthorization,
    originalInvoiceMutated: snapshot.originalInvoiceMutated,
    originalPricingSnapshotMutated: snapshot.originalPricingSnapshotMutated,
    isLedgerEntryPosted: snapshot.isLedgerEntryPosted,
    isPolicyRatified: snapshot.isPolicyRatified,
    isProductionAuthorized: snapshot.isProductionAuthorized,
    header,
    linePlans,
    totals,
    requiredPolicyGates,
    unmetPrerequisites,
  };
  if (typeof snapshot.integrityDigest !== 'string' || computeCanonicalDigest(unsigned) !== snapshot.integrityDigest) {
    diagnostics.push(diag('SNAPSHOT_INTEGRITY_MISMATCH', 'blocking', 'snapshot.integrityDigest', 'Digest mismatch.'));
  }

  let sFul = 0n;
  let sAlr = 0n;
  let sReq = 0n;
  let sRes = 0n;
  let sQua = 0n;
  let sDam = 0n;
  let sExp = 0n;
  let sRej = 0n;
  for (let i = 0; i < linePlans.length; i += 1) {
    const lp = linePlans[i];
    if (
      !isPlainObject(lp) ||
      typeof lp.originalFulfilledQtyScaled !== 'string' || !UNSIGNED_INT_PATTERN.test(lp.originalFulfilledQtyScaled) ||
      typeof lp.alreadyReturnedQtyScaled !== 'string' || !UNSIGNED_INT_PATTERN.test(lp.alreadyReturnedQtyScaled) ||
      typeof lp.requestedReturnQtyScaled !== 'string' || !UNSIGNED_INT_PATTERN.test(lp.requestedReturnQtyScaled) ||
      typeof lp.acceptedResalableQtyScaled !== 'string' || !UNSIGNED_INT_PATTERN.test(lp.acceptedResalableQtyScaled) ||
      typeof lp.quarantineQtyScaled !== 'string' || !UNSIGNED_INT_PATTERN.test(lp.quarantineQtyScaled) ||
      typeof lp.damagedQtyScaled !== 'string' || !UNSIGNED_INT_PATTERN.test(lp.damagedQtyScaled) ||
      typeof lp.expiredExcludedQtyScaled !== 'string' || !UNSIGNED_INT_PATTERN.test(lp.expiredExcludedQtyScaled) ||
      typeof lp.rejectedQtyScaled !== 'string' || !UNSIGNED_INT_PATTERN.test(lp.rejectedQtyScaled) ||
      lp.stagedTargetBucket !== StockBucket.Unavailable ||
      lp.automaticallyBecomesSaleable !== false
    ) {
      diagnostics.push(diag('SNAPSHOT_RECOMPUTATION_MISMATCH', 'blocking', `linePlans[${i}]`, 'Malformed or unsafe return line (goods must stay Unavailable).'));
      return deepFreeze({ valid: false, version, diagnostics });
    }
    const ful = BigInt(lp.originalFulfilledQtyScaled);
    const alr = BigInt(lp.alreadyReturnedQtyScaled);
    const req = BigInt(lp.requestedReturnQtyScaled);
    const res = BigInt(lp.acceptedResalableQtyScaled);
    const qua = BigInt(lp.quarantineQtyScaled);
    const dam = BigInt(lp.damagedQtyScaled);
    const exp = BigInt(lp.expiredExcludedQtyScaled);
    const rej = BigInt(lp.rejectedQtyScaled);
    if (alr + req > ful || res + qua + dam + exp + rej !== req) {
      diagnostics.push(diag('SNAPSHOT_RECOMPUTATION_MISMATCH', 'blocking', `linePlans[${i}]`, 'Return quantity or disposition conservation violated.'));
    }
    sFul += ful; sAlr += alr; sReq += req; sRes += res; sQua += qua; sDam += dam; sExp += exp; sRej += rej;
  }
  if (
    totals.totalOriginalFulfilledQtyScaled !== sFul.toString() ||
    totals.totalAlreadyReturnedQtyScaled !== sAlr.toString() ||
    totals.totalRequestedReturnQtyScaled !== sReq.toString() ||
    totals.totalAcceptedResalableStagedQtyScaled !== sRes.toString() ||
    totals.totalQuarantineQtyScaled !== sQua.toString() ||
    totals.totalDamagedQtyScaled !== sDam.toString() ||
    totals.totalExpiredExcludedQtyScaled !== sExp.toString() ||
    totals.totalRejectedQtyScaled !== sRej.toString()
  ) {
    diagnostics.push(diag('SNAPSHOT_RECOMPUTATION_MISMATCH', 'blocking', 'snapshot.totals', 'Return totals mismatch.'));
  }
  return deepFreeze({ valid: diagnostics.length === 0, version, diagnostics });
}

// ---------------------------------------------------------------------------
// 4. Linked Compensation Plan Builder & Verifier
// ---------------------------------------------------------------------------

export function buildCompensationPlan(request: CompensationPlanRequest): CompensationPlanResult {
  const diagnostics: CancellationReturnDiagnostic[] = [];
  scanHostileInput(request, 'request', diagnostics);
  if (diagnostics.length > 0) {
    return deepFreeze({ ok: false, snapshot: null, diagnostics });
  }
  if (
    !isValidTrimmedId(request.compensationPlanId) ||
    !isValidTrimmedId(request.compensationIdempotencyKey)
  ) {
    return deepFreeze({
      ok: false,
      snapshot: null,
      diagnostics: [diag('INVALID_INPUT', 'blocking', 'request', 'Invalid compensation identifiers.')],
    });
  }
  if (request.priorCompensationKeys.includes(request.compensationIdempotencyKey)) {
    return deepFreeze({
      ok: false,
      snapshot: null,
      diagnostics: [diag('DUPLICATE_COMPENSATION_COMMAND', 'blocking', 'compensationIdempotencyKey', 'Duplicate compensation command rejected.')],
    });
  }

  const src = request.sourceSnapshot;
  const srcCheck =
    src?.kind === 'order_cancellation_plan'
      ? verifyCancellationPlanSnapshot(src)
      : verifySalesReturnPlanSnapshot(src);
  if (!srcCheck.valid) {
    return deepFreeze({
      ok: false,
      snapshot: null,
      diagnostics: [diag('SNAPSHOT_INTEGRITY_MISMATCH', 'blocking', 'sourceSnapshot', 'Source snapshot failed integrity verification.')],
    });
  }

  const tenantId = src.header.tenantId;
  const actions: CompensationActionEntry[] = [];
  const gates = new Set<P6OwnerDecisionId>(src.requiredPolicyGates);

  if (src.kind === 'order_cancellation_plan') {
    for (const actionType of src.requiredCompensationActions) {
      actions.push({
        actionId: `comp:${src.planId}:${actionType}`,
        actionType,
        sourceOperationType: 'order_cancellation',
        sourceOperationId: src.planId,
        targetAuthority: actionType === 'preserve_dispatched_sales' ? 'P6_AR_LEDGER' : 'P3.5_RESERVATION',
        duplicateProtectionKey: `${tenantId}:cancel:${src.planId}:${actionType}`,
        requiresSeparateAuthorization: true,
        requiredPolicyGates: [...src.requiredPolicyGates],
        mutatesOriginalRecord: false,
        deletesPostedRecord: false,
      });
    }
  } else {
    actions.push({
      actionId: `comp:${src.salesReturnId}:stage_inventory_reversal_p33`,
      actionType: 'stage_inventory_reversal_p33',
      sourceOperationType: 'sales_return',
      sourceOperationId: src.salesReturnId,
      targetAuthority: 'P3.3_STOCK_LEDGER',
      duplicateProtectionKey: `${tenantId}:return:${src.salesReturnId}:stock_rev`,
      requiresSeparateAuthorization: true,
      requiredPolicyGates: ['P6-OD-01', 'P6-OD-07', 'P6-OD-09'],
      mutatesOriginalRecord: false,
      deletesPostedRecord: false,
    });
    gates.add('P6-OD-01');
    gates.add('P6-OD-07');
    gates.add('P6-OD-09');
  }

  if (request.requiresCreditNoteDraft) {
    actions.push({
      actionId: `comp:${src.planId}:require_credit_note_draft`,
      actionType: 'require_credit_note_draft',
      sourceOperationType: src.kind === 'order_cancellation_plan' ? 'order_cancellation' : 'sales_return',
      sourceOperationId: src.kind === 'order_cancellation_plan' ? src.planId : src.salesReturnId,
      targetAuthority: 'P6_BILLING_CREDIT_NOTE',
      duplicateProtectionKey: `${tenantId}:cn_draft:${src.planId}`,
      requiresSeparateAuthorization: true,
      requiredPolicyGates: ['P6-OD-04', 'P6-OD-05', 'P6-OD-07', 'P6-OD-09'],
      mutatesOriginalRecord: false,
      deletesPostedRecord: false,
    });
    gates.add('P6-OD-04');
    gates.add('P6-OD-05');
    gates.add('P6-OD-07');
  }
  if (request.requiresArAdjustment) {
    actions.push({
      actionId: `comp:${src.planId}:require_ar_compensating_entry`,
      actionType: 'require_ar_compensating_entry',
      sourceOperationType: src.kind === 'order_cancellation_plan' ? 'order_cancellation' : 'sales_return',
      sourceOperationId: src.kind === 'order_cancellation_plan' ? src.planId : src.salesReturnId,
      targetAuthority: 'P6_AR_LEDGER',
      duplicateProtectionKey: `${tenantId}:ar_comp:${src.planId}`,
      requiresSeparateAuthorization: true,
      requiredPolicyGates: ['P6-OD-02', 'P6-OD-07', 'P6-OD-09'],
      mutatesOriginalRecord: false,
      deletesPostedRecord: false,
    });
    gates.add('P6-OD-02');
  }
  if (request.requiresRefundEvaluation) {
    actions.push({
      actionId: `comp:${src.planId}:require_separate_refund_authorization`,
      actionType: 'require_separate_refund_authorization',
      sourceOperationType: src.kind === 'order_cancellation_plan' ? 'order_cancellation' : 'sales_return',
      sourceOperationId: src.kind === 'order_cancellation_plan' ? src.planId : src.salesReturnId,
      targetAuthority: 'P6_PAYMENTS_REFUND',
      duplicateProtectionKey: `${tenantId}:refund_auth:${src.planId}`,
      requiresSeparateAuthorization: true,
      requiredPolicyGates: ['P6-OD-08', 'P6-OD-09'],
      mutatesOriginalRecord: false,
      deletesPostedRecord: false,
    });
    gates.add('P6-OD-08');
  }

  const unsigned: Omit<ImmutableCompensationPlanSnapshot, 'integrityDigest'> = {
    version: CANCELLATION_RETURNS_VERSION,
    integrityAlgorithm: CANCELLATION_RETURNS_INTEGRITY_ALGORITHM,
    kind: 'compensation_plan',
    compensationPlanId: request.compensationPlanId,
    compensationIdempotencyKey: request.compensationIdempotencyKey,
    domainId: DomainId.CoreDistribution,
    aiAuthorityLevel: AiAuthorityLevel.None,
    isImmutable: true,
    isExecuted: false,
    deletesPostedRecords: false,
    rewritesLedgerEntries: false,
    creditNoteImpliesRefund: false,
    isPolicyRatified: false,
    isProductionAuthorized: false,
    tenantId,
    sourceKind: src.kind,
    sourcePlanId: src.planId,
    sourcePlanDigest: src.integrityDigest,
    actions,
    blockedPolicyGates: collectUnresolvedGates([...gates]),
  };

  const snapshot: ImmutableCompensationPlanSnapshot = deepFreeze({
    ...unsigned,
    integrityDigest: computeCanonicalDigest(unsigned),
  });

  return deepFreeze({ ok: true, snapshot, diagnostics: [] });
}

export function verifyCompensationPlanSnapshot(snapshot: unknown): SnapshotVerificationResult {
  const diagnostics: CancellationReturnDiagnostic[] = [];
  scanHostileInput(snapshot, 'snapshot', diagnostics);
  if (diagnostics.length > 0 || !isPlainObject(snapshot)) {
    return deepFreeze({ valid: false, version: null, diagnostics: diagnostics.length > 0 ? diagnostics : [diag('INVALID_INPUT', 'blocking', 'snapshot', 'Snapshot must be a plain object.')] });
  }
  const version = typeof snapshot.version === 'string' ? snapshot.version : null;
  if (version !== CANCELLATION_RETURNS_VERSION || snapshot.kind !== 'compensation_plan') {
    return deepFreeze({ valid: false, version, diagnostics: [diag('SNAPSHOT_VERSION_UNSUPPORTED', 'blocking', 'snapshot.version', 'Unsupported compensation snapshot version or kind.')] });
  }
  if (
    snapshot.integrityAlgorithm !== CANCELLATION_RETURNS_INTEGRITY_ALGORITHM ||
    snapshot.isImmutable !== true ||
    snapshot.domainId !== DomainId.CoreDistribution ||
    snapshot.aiAuthorityLevel !== AiAuthorityLevel.None ||
    snapshot.isExecuted !== false ||
    snapshot.deletesPostedRecords !== false ||
    snapshot.rewritesLedgerEntries !== false ||
    snapshot.creditNoteImpliesRefund !== false ||
    snapshot.isPolicyRatified !== false ||
    snapshot.isProductionAuthorized !== false
  ) {
    diagnostics.push(diag('SNAPSHOT_INTEGRITY_MISMATCH', 'blocking', 'snapshot', 'Compensation snapshot non-claim invariant violated.'));
  }
  const unsigned = {
    version: snapshot.version,
    integrityAlgorithm: snapshot.integrityAlgorithm,
    kind: snapshot.kind,
    compensationPlanId: snapshot.compensationPlanId,
    compensationIdempotencyKey: snapshot.compensationIdempotencyKey,
    domainId: snapshot.domainId,
    aiAuthorityLevel: snapshot.aiAuthorityLevel,
    isImmutable: snapshot.isImmutable,
    isExecuted: snapshot.isExecuted,
    deletesPostedRecords: snapshot.deletesPostedRecords,
    rewritesLedgerEntries: snapshot.rewritesLedgerEntries,
    creditNoteImpliesRefund: snapshot.creditNoteImpliesRefund,
    isPolicyRatified: snapshot.isPolicyRatified,
    isProductionAuthorized: snapshot.isProductionAuthorized,
    tenantId: snapshot.tenantId,
    sourceKind: snapshot.sourceKind,
    sourcePlanId: snapshot.sourcePlanId,
    sourcePlanDigest: snapshot.sourcePlanDigest,
    actions: snapshot.actions,
    blockedPolicyGates: snapshot.blockedPolicyGates,
  };
  if (typeof snapshot.integrityDigest !== 'string' || computeCanonicalDigest(unsigned) !== snapshot.integrityDigest) {
    diagnostics.push(diag('SNAPSHOT_INTEGRITY_MISMATCH', 'blocking', 'snapshot.integrityDigest', 'Digest mismatch.'));
  }
  return deepFreeze({ valid: diagnostics.length === 0, version, diagnostics });
}

// ---------------------------------------------------------------------------
// 5. Strictly Fail-Closed Execution Boundary
// ---------------------------------------------------------------------------

export function buildCompensationLockKeys(params: {
  readonly tenantId: TenantId;
  readonly idempotencyKey: string;
  readonly salesOrderId: SalesOrderId;
  readonly warehouseId: WarehouseId;
  readonly compensationPlanId: string;
  readonly reservationIds: readonly string[];
  readonly productIds: readonly string[];
  readonly batchIds: readonly string[];
}): readonly CanonicalLockKey[] {
  const keys: CanonicalLockKey[] = [
    createCanonicalLockKey('idempotency', params.tenantId, `sales_comp:${params.idempotencyKey}`),
    createCanonicalLockKey('sales_order', params.tenantId, params.salesOrderId),
    createCanonicalLockKey('stock_reversal', params.tenantId, params.compensationPlanId),
  ];
  for (const r of params.reservationIds) keys.push(createCanonicalLockKey('reservation', params.tenantId, r));
  for (const p of params.productIds) keys.push(createCanonicalLockKey('product', params.tenantId, `${params.warehouseId}:${p}`));
  for (const b of params.batchIds) keys.push(createCanonicalLockKey('batch', params.tenantId, `${params.warehouseId}:${b}`));
  return sortAndDedupeCanonicalLocks(keys);
}

/**
 * Execution boundary for cancellations, returns, reversals, and compensations.
 * ALWAYS fails closed with zero mutations in P6.14.
 */
export class CancellationReturnCompensationCoordinator {
  private readonly uow: TransactionalUnitOfWork;
  private readonly ports: CompensationExecutionPorts;

  constructor(uow: TransactionalUnitOfWork, ports: CompensationExecutionPorts) {
    this.uow = uow;
    this.ports = ports;
  }

  async executeCompensation(cmd: ExecuteCompensationCommand): Promise<CompensationExecutionResult> {
    const base = {
      ok: false as const,
      driverKind: this.uow.getDriverKind(),
      atomicityClaim: this.uow.getAtomicityClaim(),
      realPostgresVerified: false as const,
      isProductionSafe: false as const,
      isWarehousePostingEnabled: false as const,
      isStockMovementPosted: false as const,
      isReservationReleased: false as const,
      isCreditNoteIssued: false as const,
      isRefundAuthorized: false as const,
      isLedgerEntryPosted: false as const,
      mutationsPerformed: false as const,
    };

    const verify = verifyCompensationPlanSnapshot(cmd.compensationSnapshot);
    if (!verify.valid) {
      return deepFreeze({
        ...base,
        status: 'rejected',
        code: verify.diagnostics[0]?.code ?? 'SNAPSHOT_INTEGRITY_MISMATCH',
        message: 'Compensation plan snapshot failed integrity verification.',
        blockedDecisionIds: [],
        canonicalLockOrder: [],
      });
    }

    const authErr = validateAuth({
      principal: cmd.principal,
      tenantContext: cmd.tenantContext,
      warehouseAccessGrant: cmd.warehouseAccessGrant,
      requireWarehouseGrant: true,
      targetTenantId: cmd.targetTenantId,
      warehouseId: cmd.warehouseId,
      requiredPermission:
        cmd.compensationSnapshot.sourceKind === 'order_cancellation_plan'
          ? SALES_PROVISIONAL_PERMISSIONS.ORDER_CANCEL
          : SALES_PROVISIONAL_PERMISSIONS.RETURN_APPROVE,
    });
    if (authErr) {
      return deepFreeze({
        ...base,
        status: 'rejected',
        code: authErr.code,
        message: authErr.message,
        blockedDecisionIds: [],
        canonicalLockOrder: [],
      });
    }

    if (cmd.compensationSnapshot.tenantId !== cmd.targetTenantId) {
      return deepFreeze({
        ...base,
        status: 'rejected',
        code: 'TENANT_MISMATCH',
        message: 'Compensation snapshot tenant mismatch.',
        blockedDecisionIds: [],
        canonicalLockOrder: [],
      });
    }

    if (!isValidTrimmedId(cmd.idempotencyKey) || !SHA256_HEX_PATTERN.test(cmd.requestHashSha256)) {
      return deepFreeze({
        ...base,
        status: 'rejected',
        code: 'INVALID_INPUT',
        message: 'idempotencyKey and 64-hex requestHashSha256 are required.',
        blockedDecisionIds: [],
        canonicalLockOrder: [],
      });
    }

    if (cmd.knownIdempotencyOutcome && cmd.knownIdempotencyOutcome.idempotencyKey === cmd.idempotencyKey) {
      const hashMatches = cmd.knownIdempotencyOutcome.requestHashSha256 === cmd.requestHashSha256;
      const isAmbiguous = cmd.knownIdempotencyOutcome.outcome === 'ambiguous_unknown';
      return deepFreeze({
        ...base,
        status: 'rejected',
        code: !hashMatches || isAmbiguous ? 'AMBIGUOUS_RETRY_OUTCOME' : 'DUPLICATE_COMPENSATION_COMMAND',
        message: 'Prior compensation command already recorded or ambiguous; refusing automatic retry.',
        blockedDecisionIds: [],
        canonicalLockOrder: [],
      });
    }

    const canonicalLockOrder = buildCompensationLockKeys({
      tenantId: cmd.targetTenantId,
      idempotencyKey: cmd.idempotencyKey,
      salesOrderId: cmd.salesOrderId,
      warehouseId: cmd.warehouseId,
      compensationPlanId: cmd.compensationSnapshot.compensationPlanId,
      reservationIds: cmd.reservationIds,
      productIds: cmd.productIds,
      batchIds: cmd.batchIds,
    });

    if (this.uow.getDriverKind() === 'unconfigured_postgres') {
      return deepFreeze({
        ...base,
        status: 'blocked_no_atomic_transaction',
        code: 'NO_AUTHORITATIVE_DATABASE',
        message: 'Authoritative PostgreSQL database unavailable (RC-DB-01 / P2.4). Zero mutations performed.',
        blockedDecisionIds: [],
        canonicalLockOrder,
      });
    }

    const allBound =
      this.ports.stockLedger?.supportsSharedUnitOfWorkTx === true &&
      this.ports.reservation?.supportsSharedUnitOfWorkTx === true &&
      this.ports.salesOrder?.supportsSharedUnitOfWorkTx === true &&
      this.ports.salesReturn?.supportsSharedUnitOfWorkTx === true &&
      this.ports.creditNote?.supportsSharedUnitOfWorkTx === true &&
      this.ports.idempotency?.supportsSharedUnitOfWorkTx === true &&
      this.ports.auditOutbox?.supportsSharedUnitOfWorkTx === true;
    if (!allBound) {
      return deepFreeze({
        ...base,
        status: 'blocked_no_atomic_transaction',
        code: 'SHARED_TX_PARTICIPATION_UNAVAILABLE',
        message: 'Shared UnitOfWork transaction participation unavailable across P3.3/P3.5/P6 ports (P3_5_HIGH_01_UNRESOLVED).',
        blockedDecisionIds: [],
        canonicalLockOrder,
      });
    }

    const blocked = collectUnresolvedGates(cmd.compensationSnapshot.blockedPolicyGates);
    if (blocked.length > 0) {
      return deepFreeze({
        ...base,
        status: 'blocked_unresolved_policy',
        code: 'POLICY_GATE_UNRESOLVED',
        message: 'Compensation execution blocked by unresolved P6 owner policy gates (caller ratification flags ignored).',
        blockedDecisionIds: blocked,
        canonicalLockOrder,
      });
    }

    return deepFreeze({
      ...base,
      status: 'blocked_no_atomic_transaction',
      code: 'WAREHOUSE_POSTING_DISABLED',
      message: 'Live stock reversal, reservation release, credit-note issuance, and refunds are disabled in P6.14.',
      blockedDecisionIds: [],
      canonicalLockOrder,
    });
  }
}
