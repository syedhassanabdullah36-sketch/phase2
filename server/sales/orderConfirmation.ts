/**
 * DISTROVA — P6.11: Atomic Order Confirmation, Sale Conversion & Invoice Creation
 * Orchestration Boundary.
 *
 * Module Version: `p6.11.v1`
 *
 * CRITICAL INFRASTRUCTURE & AUTHORITY REALITY (VERIFIED):
 * - P6.07 `TransactionalUnitOfWork` currently defaults to `UnavailablePostgresDriverAdapter`
 *   (`NO_AUTHORITATIVE_DATABASE`, `realPostgresVerified: false`).
 * - P3.3 `StockLedgerRepository.runInTransaction` and P3.5 `ReservationRepository` remain
 *   DISJOINT repository boundaries today (`P3_5_HIGH_01_UNRESOLVED`).
 * - `P6-OD-01`–`P6-OD-10` remain `UNRESOLVED_POLICY_REQUIRED` in authoritative
 *   `P6_OWNER_DECISION_REGISTER`. Tax determination (`P6-OD-04`), official invoice numbering
 *   (`P6-OD-05`), stock deduction timing (`P6-OD-01`), credit policy (`P6-OD-02`), and pricing
 *   policy (`P6-OD-03`) are NOT ratified.
 * - Therefore, NO live PostgreSQL ACID workflow, NO production order/inventory/invoice/AR
 *   posting, NO tax calculation, NO official invoice numbering, and NO in-memory production
 *   fallback exists here.
 *
 * INTENDED ATOMIC BUSINESS WORKFLOW (INSIDE ONE SHARED `TxHandle`):
 *   Order Confirmation -> Stock Reservation -> Sale Creation -> Invoice Creation ->
 *   Receivable Posting -> Audit/Outbox -> Idempotency Record
 *
 * If the shared transaction or any required port is unavailable, execution FAILS CLOSED
 * before any mutation occurs. Ambiguous `COMMIT_FAILED` outcomes are NEVER retried
 * automatically.
 */

import type { BatchId } from '../../src/shared/batchInventory.ts';
import type { ProductId } from '../../src/shared/catalogue.ts';
import type { UnitId } from '../../src/shared/catalogueTaxonomy.ts';
import { SUPPORTED_COST_CURRENCY, type SupportedCostCurrency } from '../../src/shared/costEvidenceContracts.ts';
import { MAX_INVENTORY_SCALED_QUANTITY } from '../../src/shared/inventory.ts';
import { ReservationStatus, type ReservationId } from '../../src/shared/inventoryReservation.ts';
import type { PaisaAmount } from '../../src/shared/money.ts';
import type { CustomerId, PartyId, PartyLifecycleStatus } from '../../src/shared/partyIdentityContracts.ts';
import { validatePartyApprovalEvidence } from '../../src/shared/partyIdentityValidators.ts';
import type { ScaledQuantity } from '../../src/shared/quantity.ts';
import type {
  CustomerLifecycleStatus,
  CustomerRelationshipId,
} from '../../src/shared/relationshipLifecycleArchitectureContracts.ts';
import {
  verifyCreditExposureSnapshot,
  type ImmutableCreditExposureSnapshot,
} from '../../src/shared/salesCreditEngine.ts';
import {
  P6_OWNER_DECISION_REGISTER,
  SALES_ORDER_TRANSITIONS,
  SALES_PROVISIONAL_PERMISSIONS,
  type InvoiceId,
  type P6OwnerDecisionId,
  type SaleId,
  type SalesApprovalEvidenceRef,
  type SalesOrderId,
  type SalesOrderLineId,
  type SalesOrderStatus,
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
  type TenantContext,
  type TenantId,
} from '../../src/shared/security.ts';
import type { WarehouseAccessGrant } from '../../src/shared/securityTenantIsolationContracts.ts';
import type { WarehouseId } from '../../src/shared/warehouse.ts';
import {
  createCanonicalLockKey,
  type CanonicalLockKey,
  type TransactionalUnitOfWork,
  type TxHandle,
  type UnitOfWorkAtomicityClaim,
  type UnitOfWorkDriverKind,
} from '../db/unitOfWork.ts';
import type {
  LockedAvailableStockEvidence,
  LockedReservationSnapshot,
  SharedTxLockedStockReaderPort,
  SharedTxReservationPort,
  SharedTxStockLedgerPort,
} from './stockReservation.ts';

export const ORDER_CONFIRMATION_VERSION = 'p6.11.v1' as const;

const CONTROL_CHAR_PATTERN = /[\u0000-\u001f\u007f]/;
const SHA256_HEX_PATTERN = /^[0-9a-f]{64}$/;
const STRICT_ISO_UTC_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/;
const MAX_ID_LENGTH = 128;

const REQUIRED_CONFIRMATION_POLICY_GATES: readonly P6OwnerDecisionId[] = Object.freeze([
  'P6-OD-01',
  'P6-OD-02',
  'P6-OD-03',
  'P6-OD-04',
  'P6-OD-05',
  'P6-OD-06',
  'P6-OD-09',
]);

const REQUIRED_CONFIRMATION_PERMISSIONS = Object.freeze([
  SALES_PROVISIONAL_PERMISSIONS.ORDER_CONFIRM,
  SALES_PROVISIONAL_PERMISSIONS.SALE_POST,
  SALES_PROVISIONAL_PERMISSIONS.INVOICE_DRAFT,
]);

export type OrderConfirmationExecutionMode =
  | 'enforce_production_safety'
  | 'controlled_interface_test_only';

export type OrderConfirmationStage =
  | 'preflight_auth'
  | 'preflight_ports_and_policy'
  | 'preflight_input'
  | 'preflight_pricing_snapshot'
  | 'preflight_credit_snapshot'
  | 'tx_idempotency_check'
  | 'tx_order_lock_and_validate'
  | 'tx_approval_consume'
  | 'tx_stock_check_and_reserve'
  | 'tx_order_confirm'
  | 'tx_sale_create'
  | 'tx_invoice_create'
  | 'tx_receivable_post'
  | 'tx_audit_outbox'
  | 'tx_idempotency_record'
  | 'tx_commit'
  | 'completed';

export type OrderConfirmationErrorCode =
  | 'NO_AUTHORITATIVE_DATABASE'
  | 'SHARED_TX_PARTICIPATION_UNAVAILABLE'
  | 'POLICY_GATE_UNRESOLVED'
  | 'UNVERIFIED_TENANT_CONTEXT'
  | 'TENANT_MISMATCH'
  | 'AI_ACTOR_FORBIDDEN'
  | 'PERMISSION_DENIED'
  | 'WAREHOUSE_ACCESS_DENIED'
  | 'INVALID_INPUT'
  | 'PRICING_SNAPSHOT_INVALID'
  | 'PRICING_SNAPSHOT_MISMATCH'
  | 'CREDIT_SNAPSHOT_INVALID'
  | 'CREDIT_SNAPSHOT_MISMATCH'
  | 'CREDIT_SNAPSHOT_STALE'
  | 'CREDIT_NOT_APPROVED'
  | 'CUSTOMER_NOT_ELIGIBLE'
  | 'ORDER_NOT_FOUND'
  | 'ORDER_VERSION_CONFLICT'
  | 'INVALID_ORDER_TRANSITION'
  | 'APPROVAL_INVALID_OR_MISSING'
  | 'SEGREGATION_OF_DUTIES_VIOLATION'
  | 'PROJECTION_INCOMPLETE'
  | 'STALE_STOCK_EVIDENCE'
  | 'INSUFFICIENT_AVAILABLE_STOCK'
  | 'DUPLICATE_SALE_REJECTED'
  | 'DUPLICATE_INVOICE_REJECTED'
  | 'DUPLICATE_RECEIVABLE_REJECTED'
  | 'IDEMPOTENCY_CONFLICT'
  | 'TRANSACTION_COMMIT_AMBIGUOUS'
  | 'TRANSACTION_ROLLED_BACK';

export interface OrderConfirmationLineIntent {
  readonly salesOrderLineId: SalesOrderLineId;
  readonly productId: ProductId;
  readonly baseUnitId: UnitId;
  readonly requestedQty: ScaledQuantity;
  readonly reservationId: ReservationId;
  readonly batchIds: readonly BatchId[];
}

export interface LockedSalesOrderForConfirmation {
  readonly salesOrderId: SalesOrderId;
  readonly tenantId: TenantId;
  readonly partyId: PartyId;
  readonly customerId: CustomerId;
  readonly customerRelationshipId: CustomerRelationshipId;
  readonly partyLifecycleStatus: PartyLifecycleStatus;
  readonly customerLifecycleStatus: CustomerLifecycleStatus;
  readonly fulfilmentWarehouseId: WarehouseId;
  readonly status: SalesOrderStatus;
  readonly version: number;
  readonly currency: SupportedCostCurrency;
  readonly lines: readonly {
    readonly salesOrderLineId: SalesOrderLineId;
    readonly productId: ProductId;
    readonly baseUnitId: UnitId;
    readonly orderedQty: ScaledQuantity;
  }[];
}

export interface ConfirmedSaleSummary {
  readonly saleId: SaleId;
  readonly tenantId: TenantId;
  readonly salesOrderId: SalesOrderId;
  readonly netBeforeTaxPaisa: PaisaAmount;
  readonly totalTaxPaisa: null;
  readonly totalAmountPaisa: null;
  readonly status: 'draft';
  readonly reservationIds: readonly ReservationId[];
}

export interface DraftInvoiceSummary {
  readonly invoiceId: InvoiceId;
  readonly tenantId: TenantId;
  readonly saleId: SaleId;
  readonly salesOrderId: SalesOrderId;
  readonly invoiceNumber: null; // P6-OD-05 unresolved — never fabricated
  readonly status: 'draft';
  readonly netBeforeTaxPaisa: PaisaAmount;
  readonly totalTaxPaisa: null; // P6-OD-04 unresolved — never fabricated
  readonly totalInvoicePaisa: null; // P6-OD-04 unresolved — never fabricated
  readonly isSnapshotImmutable: false;
}

export interface ReceivableEntrySummary {
  readonly receivableEntryRefId: string;
  readonly tenantId: TenantId;
  readonly invoiceId: InvoiceId;
  readonly customerRelationshipId: CustomerRelationshipId;
  readonly amountPaisa: PaisaAmount;
  readonly isProductionPosted: false;
}

export interface ConfirmationIdempotencyInput {
  readonly tenantId: TenantId;
  readonly operation: 'sales_confirm_sale_invoice';
  readonly idempotencyKey: string;
  readonly requestHashSha256: string;
}

export interface ConfirmationReplayRecord {
  readonly orderVersionAfter: number;
  readonly saleId: SaleId;
  readonly invoiceId: InvoiceId;
  readonly receivableEntryRefId: string;
  readonly reservationIds: readonly ReservationId[];
  readonly pricingSnapshotDigest: string;
  readonly creditSnapshotDigest: string;
}

export type ConfirmationIdempotencyCheck =
  | { readonly status: 'new' }
  | { readonly status: 'replayed'; readonly record: ConfirmationReplayRecord }
  | { readonly status: 'conflict' };

// ---------------------------------------------------------------------------
// Shared-Transaction Participant Ports (ALL must declare supportsSharedUnitOfWorkTx: true)
// ---------------------------------------------------------------------------

export interface SharedTxConfirmationIdempotencyPort {
  readonly supportsSharedUnitOfWorkTx: true;
  checkAndAcquire(
    tx: TxHandle,
    input: ConfirmationIdempotencyInput,
  ): Promise<ConfirmationIdempotencyCheck>;
  recordResult(
    tx: TxHandle,
    input: ConfirmationIdempotencyInput,
    record: ConfirmationReplayRecord,
  ): Promise<void>;
}

export interface SharedTxSalesOrderPort {
  readonly supportsSharedUnitOfWorkTx: true;
  getForUpdateInTx(
    tx: TxHandle,
    scope: { readonly tenantId: TenantId; readonly salesOrderId: SalesOrderId },
  ): Promise<LockedSalesOrderForConfirmation | null>;
  confirmOrderInTx(
    tx: TxHandle,
    input: {
      readonly tenantId: TenantId;
      readonly salesOrderId: SalesOrderId;
      readonly expectedVersion: number;
      readonly pricingSnapshotId: string;
      readonly pricingSnapshotDigest: string;
      readonly creditSnapshotId: string;
      readonly creditSnapshotDigest: string;
      readonly reservationIds: readonly ReservationId[];
      readonly confirmedByActorId: ActorId;
      readonly occurredAtIso: string;
    },
  ): Promise<{ readonly salesOrderId: SalesOrderId; readonly version: number; readonly status: 'confirmed' }>;
}

export interface SharedTxApprovalConsumptionPort {
  readonly supportsSharedUnitOfWorkTx: true;
  consumeApprovalInTx(
    tx: TxHandle,
    input: {
      readonly tenantId: TenantId;
      readonly approvalRefId: string;
      readonly subjectType: 'order_confirmation_exception' | 'credit_limit_override';
      readonly subjectId: SalesOrderId;
      readonly approvedByActorId: ActorId;
      readonly consumedByActorId: ActorId;
      readonly occurredAtIso: string;
    },
  ): Promise<void>;
}

export interface SharedTxSalePort {
  readonly supportsSharedUnitOfWorkTx: true;
  createSaleInTx(
    tx: TxHandle,
    input: {
      readonly saleId: SaleId;
      readonly tenantId: TenantId;
      readonly salesOrderId: SalesOrderId;
      readonly partyId: PartyId;
      readonly customerId: CustomerId;
      readonly customerRelationshipId: CustomerRelationshipId;
      readonly warehouseId: WarehouseId;
      readonly currency: SupportedCostCurrency;
      readonly netBeforeTaxPaisa: PaisaAmount;
      readonly pricingSnapshotId: string;
      readonly reservationIds: readonly ReservationId[];
      readonly idempotencyKey: string;
      readonly occurredAtIso: string;
    },
  ): Promise<ConfirmedSaleSummary>;
}

export interface SharedTxInvoicePort {
  readonly supportsSharedUnitOfWorkTx: true;
  createDraftInvoiceInTx(
    tx: TxHandle,
    input: {
      readonly invoiceId: InvoiceId;
      readonly tenantId: TenantId;
      readonly saleId: SaleId;
      readonly salesOrderId: SalesOrderId;
      readonly partyId: PartyId;
      readonly customerId: CustomerId;
      readonly customerRelationshipId: CustomerRelationshipId;
      readonly currency: SupportedCostCurrency;
      readonly grossSubtotalPaisa: PaisaAmount;
      readonly totalDiscountPaisa: PaisaAmount;
      readonly netBeforeTaxPaisa: PaisaAmount;
      readonly pricingSnapshotId: string;
      readonly idempotencyKey: string;
      readonly occurredAtIso: string;
    },
  ): Promise<DraftInvoiceSummary>;
}

export interface SharedTxReceivablePort {
  readonly supportsSharedUnitOfWorkTx: true;
  postReceivablePreviewInTx(
    tx: TxHandle,
    input: {
      readonly tenantId: TenantId;
      readonly partyId: PartyId;
      readonly customerId: CustomerId;
      readonly customerRelationshipId: CustomerRelationshipId;
      readonly invoiceId: InvoiceId;
      readonly salesOrderId: SalesOrderId;
      readonly currency: SupportedCostCurrency;
      readonly amountPaisa: PaisaAmount;
      readonly idempotencyKey: string;
      readonly occurredAtIso: string;
    },
  ): Promise<ReceivableEntrySummary>;
}

export interface SharedTxConfirmationAuditOutboxPort {
  readonly supportsSharedUnitOfWorkTx: true;
  appendInTx(
    tx: TxHandle,
    event: {
      readonly eventType: string;
      readonly tenantId: TenantId;
      readonly actorId: ActorId;
      readonly actorKind: Exclude<ActorKind, ActorKind.AiAgent>;
      readonly salesOrderId: SalesOrderId;
      readonly saleId: SaleId;
      readonly invoiceId: InvoiceId;
      readonly receivableEntryRefId: string;
      readonly reservationIds: readonly ReservationId[];
      readonly correlationId: string;
      readonly occurredAtIso: string;
    },
  ): Promise<{ readonly auditRefId: string }>;
}

export interface OrderConfirmationTxPorts {
  readonly idempotency: SharedTxConfirmationIdempotencyPort | null;
  readonly salesOrder: SharedTxSalesOrderPort | null;
  readonly approval: SharedTxApprovalConsumptionPort | null;
  readonly stockReader: SharedTxLockedStockReaderPort | null;
  readonly reservation: SharedTxReservationPort | null;
  readonly stockLedger: SharedTxStockLedgerPort | null;
  readonly sale: SharedTxSalePort | null;
  readonly invoice: SharedTxInvoicePort | null;
  readonly receivable: SharedTxReceivablePort | null;
  readonly auditOutbox: SharedTxConfirmationAuditOutboxPort | null;
}

export interface ConfirmOrderAndCreateInvoiceCommand {
  readonly principal: AuthPrincipal;
  readonly tenantContext: TenantContext;
  readonly warehouseAccessGrant: WarehouseAccessGrant | null;
  readonly targetTenantId: TenantId;
  readonly warehouseId: WarehouseId;
  readonly salesOrderId: SalesOrderId;
  readonly expectedOrderVersion: number;
  readonly saleId: SaleId;
  readonly invoiceId: InvoiceId;
  readonly partyId: PartyId;
  readonly customerId: CustomerId;
  readonly customerRelationshipId: CustomerRelationshipId;
  readonly sequenceSeriesScopeKey?: string | null;
  readonly lines: readonly OrderConfirmationLineIntent[];
  readonly pricingSnapshot: ImmutablePricingCalculationSnapshot;
  readonly expectedNetBeforeTaxPaisa: PaisaAmount;
  readonly creditSnapshot: ImmutableCreditExposureSnapshot;
  readonly orderExceptionApprovalRef?: SalesApprovalEvidenceRef | null;
  readonly creditOverrideApprovalRef?: SalesApprovalEvidenceRef | null;
  readonly idempotencyKey: string;
  readonly requestHashSha256: string;
  readonly correlationId: string;
  readonly occurredAtIso: string;
  readonly maxStockEvidenceAgeSeconds: number;
  readonly maxCreditEvidenceAgeSeconds: number;
  readonly executionMode?: OrderConfirmationExecutionMode;
  /** Explicitly ignored; P6-OD-01..10 cannot be ratified by caller flags. */
  readonly ownerRatificationClaim?: boolean;
  /** Explicitly ignored; credit approval must come from verified P6.09 evidence. */
  readonly isApprovedClaim?: boolean;
}

export interface OrderConfirmationResult {
  readonly ok: boolean;
  readonly status:
    | 'confirmed_test_only'
    | 'replayed'
    | 'blocked_no_atomic_transaction'
    | 'blocked_unresolved_policy'
    | 'rejected';
  readonly code: OrderConfirmationErrorCode | 'OK';
  readonly stage: OrderConfirmationStage;
  readonly message: string;
  readonly replayed: boolean;
  readonly outcomeAmbiguous: boolean;
  readonly connectionDiscarded: boolean;
  readonly blockedDecisionIds: readonly P6OwnerDecisionId[];
  readonly driverKind: UnitOfWorkDriverKind;
  readonly atomicityClaim: UnitOfWorkAtomicityClaim;
  readonly realPostgresVerified: false;
  readonly isProductionSafe: false;
  readonly isPolicyRatified: false;
  readonly isWarehousePostingEnabled: false;
  readonly isTaxComputed: false;
  readonly isOfficialInvoiceNumberAssigned: false;
  readonly orderedLocks: readonly CanonicalLockKey[];
  readonly outcome: ConfirmationReplayRecord | null;
  readonly mutationsAttemptedBeforeFailure: boolean;
  readonly boundPorts: {
    readonly idempotency: boolean;
    readonly salesOrder: boolean;
    readonly approval: boolean;
    readonly stockReader: boolean;
    readonly reservation: boolean;
    readonly stockLedger: boolean;
    readonly sale: boolean;
    readonly invoice: boolean;
    readonly receivable: boolean;
    readonly auditOutbox: boolean;
  };
}

// ---------------------------------------------------------------------------
// Internal pure helpers
// ---------------------------------------------------------------------------

function isValidTrimmedId(raw: unknown): raw is string {
  return (
    typeof raw === 'string' &&
    raw.trim().length > 0 &&
    raw === raw.trim() &&
    raw.length <= MAX_ID_LENGTH &&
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

class ConfirmationAbortError extends Error {
  readonly code: OrderConfirmationErrorCode;
  readonly stage: OrderConfirmationStage;
  readonly resultStatus: OrderConfirmationResult['status'];
  readonly mutationsAttempted: boolean;

  constructor(
    code: OrderConfirmationErrorCode,
    stage: OrderConfirmationStage,
    message: string,
    options?: {
      readonly status?: OrderConfirmationResult['status'];
      readonly mutationsAttempted?: boolean;
    },
  ) {
    super(message);
    this.name = 'ConfirmationAbortError';
    this.code = code;
    this.stage = stage;
    this.resultStatus = options?.status ?? 'rejected';
    this.mutationsAttempted = options?.mutationsAttempted === true;
  }
}

function freezeResult(result: OrderConfirmationResult): OrderConfirmationResult {
  return Object.freeze({
    ...result,
    blockedDecisionIds: Object.freeze([...result.blockedDecisionIds]),
    orderedLocks: Object.freeze([...result.orderedLocks]),
    boundPorts: Object.freeze({ ...result.boundPorts }),
    outcome: result.outcome
      ? Object.freeze({
          ...result.outcome,
          reservationIds: Object.freeze([...result.outcome.reservationIds]),
        })
      : null,
  });
}

function validateApprovalRefForConfirmation(
  ref: SalesApprovalEvidenceRef | null | undefined,
  params: {
    readonly expectedTenantId: TenantId;
    readonly expectedOrderId: SalesOrderId;
    readonly expectedSubjectType?: SalesApprovalEvidenceRef['subjectType'];
    readonly initiatorActorId: ActorId;
    readonly referenceTimeIso: string;
    readonly referenceEpochSec: bigint;
  },
): { readonly ok: true; readonly ref: SalesApprovalEvidenceRef } | { readonly ok: false; readonly code: OrderConfirmationErrorCode; readonly message: string } {
  if (!ref || typeof ref !== 'object') {
    return { ok: false, code: 'APPROVAL_INVALID_OR_MISSING', message: 'Required approval evidence is missing.' };
  }
  if (ref.tenantId !== params.expectedTenantId) {
    return { ok: false, code: 'TENANT_MISMATCH', message: 'Approval evidence tenantId does not match targetTenantId.' };
  }
  if (ref.subjectId !== params.expectedOrderId) {
    return { ok: false, code: 'APPROVAL_INVALID_OR_MISSING', message: 'Approval evidence subjectId does not match salesOrderId.' };
  }
  if (params.expectedSubjectType && ref.subjectType !== params.expectedSubjectType) {
    return {
      ok: false,
      code: 'APPROVAL_INVALID_OR_MISSING',
      message: `Approval subjectType must be "${params.expectedSubjectType}" (received "${ref.subjectType}").`,
    };
  }
  if (ref.status !== 'approved') {
    return { ok: false, code: 'APPROVAL_INVALID_OR_MISSING', message: `Approval status must be "approved" (received "${ref.status}").` };
  }
  if ((ref.approvedByActorKind as ActorKind) === ActorKind.AiAgent) {
    return { ok: false, code: 'AI_ACTOR_FORBIDDEN', message: 'AI actors cannot issue approval evidence (NO_AI).' };
  }
  if (
    !isValidTrimmedId(ref.approvalRefId) ||
    !isValidTrimmedId(ref.approvedByActorId) ||
    !isValidTrimmedId(ref.submittedByActorId)
  ) {
    return { ok: false, code: 'APPROVAL_INVALID_OR_MISSING', message: 'Approval identifiers must be valid trimmed non-empty strings.' };
  }
  if (
    ref.approvedByActorId === ref.submittedByActorId ||
    ref.approvedByActorId === params.initiatorActorId
  ) {
    return {
      ok: false,
      code: 'SEGREGATION_OF_DUTIES_VIOLATION',
      message: 'Approver must differ from both submitter and initiating actor (SoD).',
    };
  }
  if (ref.expiresAtIso !== null) {
    const expSec = parseIsoUtcSeconds(ref.expiresAtIso);
    if (expSec === null || params.referenceEpochSec > expSec) {
      return { ok: false, code: 'APPROVAL_INVALID_OR_MISSING', message: 'Approval evidence has expired or has an invalid expiry timestamp.' };
    }
  }
  const p5Check = validatePartyApprovalEvidence(
    ref.partyApprovalEvidence,
    params.expectedTenantId,
    params.referenceTimeIso,
  );
  if (!p5Check.valid || !p5Check.value) {
    return {
      ok: false,
      code: 'APPROVAL_INVALID_OR_MISSING',
      message: `Inner P5 approval evidence invalid (${p5Check.findings.map((f) => f.code).join(', ')}).`,
    };
  }
  if (p5Check.value.status !== 'approved' || !p5Check.value.approverPermissionGranted) {
    return { ok: false, code: 'APPROVAL_INVALID_OR_MISSING', message: 'Inner P5 approval evidence is not approved or lacks permission.' };
  }
  if (p5Check.value.approverActorKind === ActorKind.AiAgent) {
    return { ok: false, code: 'AI_ACTOR_FORBIDDEN', message: 'Inner P5 approval evidence cannot come from an AI actor.' };
  }
  if (p5Check.value.approverActorId !== ref.approvedByActorId) {
    return { ok: false, code: 'APPROVAL_INVALID_OR_MISSING', message: 'Inner P5 approverActorId does not match outer approvedByActorId.' };
  }
  return { ok: true, ref };
}

function getStockEvidenceError(
  stock: LockedAvailableStockEvidence | null,
  params: {
    readonly tenantId: TenantId;
    readonly warehouseId: WarehouseId;
    readonly productId: ProductId;
    readonly baseUnitId: UnitId;
    readonly requiredQty: bigint;
    readonly nowSec: bigint;
    readonly maxAgeSeconds: number;
  },
): { readonly code: OrderConfirmationErrorCode; readonly message: string } | null {
  if (!stock) {
    return { code: 'PROJECTION_INCOMPLETE', message: 'Authoritative locked stock evidence is unavailable.' };
  }
  if (
    stock.tenantId !== params.tenantId ||
    stock.warehouseId !== params.warehouseId ||
    stock.productId !== params.productId ||
    stock.baseUnitId !== params.baseUnitId
  ) {
    return { code: 'TENANT_MISMATCH', message: 'Locked stock evidence identity does not match order line scope.' };
  }
  if (stock.isProjectionComplete !== true) {
    return { code: 'PROJECTION_INCOMPLETE', message: 'Stock projection is incomplete (P3.4-I4).' };
  }
  const capSec = parseIsoUtcSeconds(stock.capturedAtIso);
  if (capSec === null || capSec > params.nowSec || params.nowSec - capSec > BigInt(params.maxAgeSeconds)) {
    return { code: 'STALE_STOCK_EVIDENCE', message: 'Stock evidence is stale, future-dated, or has an invalid timestamp.' };
  }
  if (typeof stock.availableQty !== 'bigint' || stock.availableQty < params.requiredQty) {
    return { code: 'INSUFFICIENT_AVAILABLE_STOCK', message: 'Requested quantity exceeds authoritative available stock.' };
  }
  return null;
}

function isDuplicateError(error: unknown, pattern: RegExp): boolean {
  if (error instanceof Error && pattern.test(error.message)) {
    return true;
  }
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const code = (error as { readonly code?: unknown }).code;
    return code === '23505';
  }
  return false;
}

// ---------------------------------------------------------------------------
// Atomic Order Confirmation -> Reservation -> Sale -> Invoice -> AR Coordinator
// ---------------------------------------------------------------------------

export class AtomicOrderConfirmationCoordinator {
  private readonly uow: TransactionalUnitOfWork;
  private readonly ports: OrderConfirmationTxPorts;

  constructor(uow: TransactionalUnitOfWork, ports: OrderConfirmationTxPorts) {
    this.uow = uow;
    this.ports = ports;
  }

  private getBoundPorts(): OrderConfirmationResult['boundPorts'] {
    return {
      idempotency: this.ports.idempotency?.supportsSharedUnitOfWorkTx === true,
      salesOrder: this.ports.salesOrder?.supportsSharedUnitOfWorkTx === true,
      approval: this.ports.approval?.supportsSharedUnitOfWorkTx === true,
      stockReader: this.ports.stockReader?.supportsSharedUnitOfWorkTx === true,
      reservation: this.ports.reservation?.supportsSharedUnitOfWorkTx === true,
      stockLedger: this.ports.stockLedger?.supportsSharedUnitOfWorkTx === true,
      sale: this.ports.sale?.supportsSharedUnitOfWorkTx === true,
      invoice: this.ports.invoice?.supportsSharedUnitOfWorkTx === true,
      receivable: this.ports.receivable?.supportsSharedUnitOfWorkTx === true,
      auditOutbox: this.ports.auditOutbox?.supportsSharedUnitOfWorkTx === true,
    };
  }

  private buildResult(
    overrides: Partial<OrderConfirmationResult> &
      Pick<OrderConfirmationResult, 'ok' | 'status' | 'code' | 'stage' | 'message'>,
  ): OrderConfirmationResult {
    return freezeResult({
      replayed: false,
      outcomeAmbiguous: false,
      connectionDiscarded: false,
      blockedDecisionIds: [],
      driverKind: this.uow.getDriverKind(),
      atomicityClaim: this.uow.getAtomicityClaim(),
      realPostgresVerified: false,
      isProductionSafe: false,
      isPolicyRatified: false,
      isWarehousePostingEnabled: false,
      isTaxComputed: false,
      isOfficialInvoiceNumberAssigned: false,
      orderedLocks: [],
      outcome: null,
      mutationsAttemptedBeforeFailure: false,
      boundPorts: this.getBoundPorts(),
      ...overrides,
    });
  }

  private checkRuntimeAndPolicy(mode: OrderConfirmationExecutionMode): OrderConfirmationResult | null {
    // 1. Default blocked PostgreSQL adapter ALWAYS fails closed regardless of executionMode.
    if (this.uow.getDriverKind() === 'unconfigured_postgres') {
      return this.buildResult({
        ok: false,
        status: 'blocked_no_atomic_transaction',
        code: 'NO_AUTHORITATIVE_DATABASE',
        stage: 'preflight_ports_and_policy',
        message:
          'Authoritative PostgreSQL database is not configured (RC-DB-01 / P2.4). Order confirmation fails closed before any mutation.',
      });
    }

    // 2. EVERY participant port MUST declare shared-TX support (no split/non-atomic execution).
    const bound = this.getBoundPorts();
    if (Object.values(bound).some((flag) => !flag)) {
      return this.buildResult({
        ok: false,
        status: 'blocked_no_atomic_transaction',
        code: 'SHARED_TX_PARTICIPATION_UNAVAILABLE',
        stage: 'preflight_ports_and_policy',
        message:
          'One or more required ports (order, approval, stockReader, P3.5 reservation, P3.3 stockLedger, sale, invoice, receivable, auditOutbox, idempotency) do not support shared UnitOfWork transactions.',
      });
    }

    // 3. Enforce unresolved P6 owner decisions in default mode (caller flags ignored).
    if (mode === 'enforce_production_safety') {
      const blocked = REQUIRED_CONFIRMATION_POLICY_GATES.filter(
        (id) => P6_OWNER_DECISION_REGISTER[id].status === 'UNRESOLVED_POLICY_REQUIRED',
      );
      if (blocked.length > 0) {
        return this.buildResult({
          ok: false,
          status: 'blocked_unresolved_policy',
          code: 'POLICY_GATE_UNRESOLVED',
          stage: 'preflight_ports_and_policy',
          message:
            'Order confirmation, reservation, invoicing, and receivable posting remain blocked by unresolved P6 owner decisions (caller ratification flags ignored).',
          blockedDecisionIds: blocked,
        });
      }
    }

    return null;
  }

  private validateAuthAndContext(cmd: ConfirmOrderAndCreateInvoiceCommand): OrderConfirmationResult | null {
    if (
      !cmd.tenantContext ||
      cmd.tenantContext.source !== 'auth_token' ||
      cmd.tenantContext.isolationMode !== 'strict_row_scoped'
    ) {
      return this.buildResult({
        ok: false,
        status: 'rejected',
        code: 'UNVERIFIED_TENANT_CONTEXT',
        stage: 'preflight_auth',
        message: 'Server-verified auth_token TenantContext with strict_row_scoped isolation is required.',
      });
    }
    if (cmd.tenantContext.tenantId !== cmd.targetTenantId) {
      return this.buildResult({
        ok: false,
        status: 'rejected',
        code: 'TENANT_MISMATCH',
        stage: 'preflight_auth',
        message: 'targetTenantId does not match verified TenantContext.tenantId.',
      });
    }
    if (cmd.principal?.actorKind === ActorKind.AiAgent) {
      return this.buildResult({
        ok: false,
        status: 'rejected',
        code: 'AI_ACTOR_FORBIDDEN',
        stage: 'preflight_auth',
        message: 'AI actors are unconditionally forbidden from confirming orders, reserving stock, or creating invoices (NO_AI).',
      });
    }
    for (const permission of REQUIRED_CONFIRMATION_PERMISSIONS) {
      const guard = evaluateGovernanceGuard({
        principal: cmd.principal,
        targetTenantId: cmd.targetTenantId,
        requiredPermission: permission,
        isStateMutating: true,
      });
      if (!guard.allowed) {
        const code: OrderConfirmationErrorCode =
          cmd.principal.tenantId !== cmd.targetTenantId ? 'TENANT_MISMATCH' : 'PERMISSION_DENIED';
        return this.buildResult({
          ok: false,
          status: 'rejected',
          code,
          stage: 'preflight_auth',
          message: guard.reason,
        });
      }
    }
    const grant = cmd.warehouseAccessGrant;
    if (
      !grant ||
      grant.status !== 'explicit_allowlist' ||
      grant.source !== 'server_verified_allowlist' ||
      grant.tenantId !== cmd.targetTenantId ||
      !grant.allowedWarehouseIds.includes(cmd.warehouseId)
    ) {
      return this.buildResult({
        ok: false,
        status: 'rejected',
        code: 'WAREHOUSE_ACCESS_DENIED',
        stage: 'preflight_auth',
        message: 'Missing or non-matching server-verified WarehouseAccessGrant (MW_GAP_10).',
      });
    }
    return null;
  }

  private validateInputsAndSnapshots(
    cmd: ConfirmOrderAndCreateInvoiceCommand,
  ): { readonly error: OrderConfirmationResult } | { readonly error: null; readonly nowSec: bigint; readonly pricingNetPaisa: PaisaAmount; readonly pricingGrossPaisa: PaisaAmount; readonly pricingDiscountPaisa: PaisaAmount } {
    if (
      !isValidTrimmedId(cmd.targetTenantId) ||
      !isValidTrimmedId(cmd.warehouseId) ||
      !isValidTrimmedId(cmd.salesOrderId) ||
      !isValidTrimmedId(cmd.saleId) ||
      !isValidTrimmedId(cmd.invoiceId) ||
      !isValidTrimmedId(cmd.partyId) ||
      !isValidTrimmedId(cmd.customerId) ||
      !isValidTrimmedId(cmd.customerRelationshipId) ||
      !isValidTrimmedId(cmd.idempotencyKey) ||
      !isValidTrimmedId(cmd.correlationId)
    ) {
      return {
        error: this.buildResult({
          ok: false,
          status: 'rejected',
          code: 'INVALID_INPUT',
          stage: 'preflight_input',
          message: 'All required identifiers, idempotencyKey, and correlationId must be valid trimmed non-empty strings.',
        }),
      };
    }

    if (typeof cmd.requestHashSha256 !== 'string' || !SHA256_HEX_PATTERN.test(cmd.requestHashSha256)) {
      return {
        error: this.buildResult({
          ok: false,
          status: 'rejected',
          code: 'INVALID_INPUT',
          stage: 'preflight_input',
          message: 'requestHashSha256 must be a 64-character lowercase hex SHA-256 string.',
        }),
      };
    }

    const nowSec = parseIsoUtcSeconds(cmd.occurredAtIso);
    if (nowSec === null) {
      return {
        error: this.buildResult({
          ok: false,
          status: 'rejected',
          code: 'INVALID_INPUT',
          stage: 'preflight_input',
          message: 'occurredAtIso must be a valid strict ISO-8601 UTC timestamp.',
        }),
      };
    }

    if (
      !Number.isSafeInteger(cmd.expectedOrderVersion) ||
      cmd.expectedOrderVersion < 1 ||
      !Number.isSafeInteger(cmd.maxStockEvidenceAgeSeconds) ||
      cmd.maxStockEvidenceAgeSeconds < 0 ||
      !Number.isSafeInteger(cmd.maxCreditEvidenceAgeSeconds) ||
      cmd.maxCreditEvidenceAgeSeconds < 0
    ) {
      return {
        error: this.buildResult({
          ok: false,
          status: 'rejected',
          code: 'INVALID_INPUT',
          stage: 'preflight_input',
          message: 'expectedOrderVersion must be >= 1 and evidence max-age bounds must be non-negative safe integers.',
        }),
      };
    }

    if (typeof cmd.expectedNetBeforeTaxPaisa !== 'bigint' || cmd.expectedNetBeforeTaxPaisa < 0n) {
      return {
        error: this.buildResult({
          ok: false,
          status: 'rejected',
          code: 'INVALID_INPUT',
          stage: 'preflight_input',
          message: 'expectedNetBeforeTaxPaisa must be a non-negative BigInt paisa amount.',
        }),
      };
    }

    if (!Array.isArray(cmd.lines) || cmd.lines.length === 0) {
      return {
        error: this.buildResult({
          ok: false,
          status: 'rejected',
          code: 'INVALID_INPUT',
          stage: 'preflight_input',
          message: 'At least one order line is required for confirmation.',
        }),
      };
    }

    const seenLineIds = new Set<string>();
    const seenResIds = new Set<string>();
    for (const line of cmd.lines) {
      if (
        !isValidTrimmedId(line.salesOrderLineId) ||
        !isValidTrimmedId(line.productId) ||
        !isValidTrimmedId(line.baseUnitId) ||
        !isValidTrimmedId(line.reservationId) ||
        typeof line.requestedQty !== 'bigint' ||
        line.requestedQty <= 0n ||
        line.requestedQty > MAX_INVENTORY_SCALED_QUANTITY ||
        !Array.isArray(line.batchIds)
      ) {
        return {
          error: this.buildResult({
            ok: false,
            status: 'rejected',
            code: 'INVALID_INPUT',
            stage: 'preflight_input',
            message: 'Every line intent must specify valid IDs, positive bounded BigInt requestedQty, and batchIds array.',
          }),
        };
      }
      if (seenLineIds.has(line.salesOrderLineId) || seenResIds.has(line.reservationId)) {
        return {
          error: this.buildResult({
            ok: false,
            status: 'rejected',
            code: 'INVALID_INPUT',
            stage: 'preflight_input',
            message: 'Duplicate salesOrderLineId or reservationId detected in confirmation request.',
          }),
        };
      }
      seenLineIds.add(line.salesOrderLineId);
      seenResIds.add(line.reservationId);
    }

    // 1. Verify P6.08 immutable pricing snapshot (digest + exact BigInt recomputation)
    const priceVerify = verifyPricingSnapshot(cmd.pricingSnapshot);
    if (!priceVerify.valid) {
      return {
        error: this.buildResult({
          ok: false,
          status: 'rejected',
          code: 'PRICING_SNAPSHOT_INVALID',
          stage: 'preflight_pricing_snapshot',
          message: `Pricing snapshot failed P6.08 verification (${priceVerify.diagnostics.map((d) => d.code).join(', ')}).`,
        }),
      };
    }

    const ps = cmd.pricingSnapshot;
    if (
      ps.inputs.tenantId !== cmd.targetTenantId ||
      ps.inputs.customerRelationshipId !== cmd.customerRelationshipId ||
      ps.inputs.currency !== SUPPORTED_COST_CURRENCY
    ) {
      return {
        error: this.buildResult({
          ok: false,
          status: 'rejected',
          code: 'PRICING_SNAPSHOT_MISMATCH',
          stage: 'preflight_pricing_snapshot',
          message: 'Pricing snapshot tenant, customerRelationshipId, or currency does not match confirmation command.',
        }),
      };
    }
    if (ps.outputs.totalTaxPaisa !== null || ps.outputs.grandTotalPaisa !== null) {
      return {
        error: this.buildResult({
          ok: false,
          status: 'blocked_unresolved_policy',
          code: 'POLICY_GATE_UNRESOLVED',
          stage: 'preflight_pricing_snapshot',
          message: 'Tax totals cannot be populated while P6-OD-04 remains unresolved.',
          blockedDecisionIds: ['P6-OD-04'],
        }),
      };
    }

    const pricingGrossPaisa = BigInt(ps.outputs.grossSubtotalPaisa) as PaisaAmount;
    const pricingDiscountPaisa = BigInt(ps.outputs.totalDiscountPaisa) as PaisaAmount;
    const pricingNetPaisa = BigInt(ps.outputs.netBeforeTaxPaisa) as PaisaAmount;
    if (pricingNetPaisa !== cmd.expectedNetBeforeTaxPaisa) {
      return {
        error: this.buildResult({
          ok: false,
          status: 'rejected',
          code: 'PRICING_SNAPSHOT_MISMATCH',
          stage: 'preflight_pricing_snapshot',
          message: 'Command expectedNetBeforeTaxPaisa does not match verified immutable pricing snapshot total.',
        }),
      };
    }

    if (ps.inputs.lines.length !== cmd.lines.length) {
      return {
        error: this.buildResult({
          ok: false,
          status: 'rejected',
          code: 'PRICING_SNAPSHOT_MISMATCH',
          stage: 'preflight_pricing_snapshot',
          message: 'Pricing snapshot line count does not match confirmation command line count.',
        }),
      };
    }
    const snapshotLineById = new Map(ps.inputs.lines.map((l) => [l.salesOrderLineId, l]));
    for (const line of cmd.lines) {
      const snapLine = snapshotLineById.get(line.salesOrderLineId);
      if (
        !snapLine ||
        snapLine.productId !== line.productId ||
        snapLine.baseUnitId !== line.baseUnitId ||
        BigInt(snapLine.orderedQtyScaled) !== line.requestedQty
      ) {
        return {
          error: this.buildResult({
            ok: false,
            status: 'rejected',
            code: 'PRICING_SNAPSHOT_MISMATCH',
            stage: 'preflight_pricing_snapshot',
            message: `Line "${line.salesOrderLineId}" does not match immutable pricing snapshot inputs.`,
          }),
        };
      }
    }

    // 2. Verify P6.09 immutable credit-exposure snapshot (digest + exact BigInt recomputation)
    const creditVerify = verifyCreditExposureSnapshot(cmd.creditSnapshot);
    if (!creditVerify.valid) {
      return {
        error: this.buildResult({
          ok: false,
          status: 'rejected',
          code: 'CREDIT_SNAPSHOT_INVALID',
          stage: 'preflight_credit_snapshot',
          message: `Credit exposure snapshot failed P6.09 verification (${creditVerify.diagnostics.map((d) => d.code).join(', ')}).`,
        }),
      };
    }

    const cs = cmd.creditSnapshot;
    if (
      cs.inputs.tenantId !== cmd.targetTenantId ||
      cs.inputs.partyId !== cmd.partyId ||
      cs.inputs.customerId !== cmd.customerId ||
      cs.inputs.customerRelationshipId !== cmd.customerRelationshipId ||
      cs.inputs.salesOrderId !== cmd.salesOrderId ||
      cs.inputs.orderVersion !== cmd.expectedOrderVersion ||
      cs.inputs.currency !== SUPPORTED_COST_CURRENCY
    ) {
      return {
        error: this.buildResult({
          ok: false,
          status: 'rejected',
          code: 'CREDIT_SNAPSHOT_MISMATCH',
          stage: 'preflight_credit_snapshot',
          message: 'Credit snapshot identity, orderVersion, or currency does not match confirmation command.',
        }),
      };
    }

    if (BigInt(cs.inputs.orderExposurePaisa) !== pricingNetPaisa) {
      return {
        error: this.buildResult({
          ok: false,
          status: 'rejected',
          code: 'CREDIT_SNAPSHOT_MISMATCH',
          stage: 'preflight_credit_snapshot',
          message: 'Credit snapshot orderExposurePaisa does not match verified pricing snapshot netBeforeTaxPaisa.',
        }),
      };
    }

    const creditCapSec = parseIsoUtcSeconds(cs.inputs.evidenceCapturedAtIso);
    if (
      creditCapSec === null ||
      creditCapSec > nowSec ||
      nowSec - creditCapSec > BigInt(cmd.maxCreditEvidenceAgeSeconds)
    ) {
      return {
        error: this.buildResult({
          ok: false,
          status: 'rejected',
          code: 'CREDIT_SNAPSHOT_STALE',
          stage: 'preflight_credit_snapshot',
          message: 'Credit exposure evidence is stale, future-dated, or has an invalid timestamp.',
        }),
      };
    }

    // Never trust caller `isApprovedClaim`; require P6.09 verified outcome.
    if (
      cs.outcome !== 'APPROVED_WITHIN_LIMIT_SIMULATION' &&
      cs.outcome !== 'APPROVED_OVERRIDE_SIMULATION'
    ) {
      return {
        error: this.buildResult({
          ok: false,
          status: 'rejected',
          code: 'CREDIT_NOT_APPROVED',
          stage: 'preflight_credit_snapshot',
          message: `Credit exposure outcome "${cs.outcome}" does not authorize order confirmation.`,
        }),
      };
    }

    if (cs.outcome === 'APPROVED_OVERRIDE_SIMULATION') {
      const ovCheck = validateApprovalRefForConfirmation(cmd.creditOverrideApprovalRef, {
        expectedTenantId: cmd.targetTenantId,
        expectedOrderId: cmd.salesOrderId,
        expectedSubjectType: 'credit_limit_override',
        initiatorActorId: cmd.principal.actorId,
        referenceTimeIso: cmd.occurredAtIso,
        referenceEpochSec: nowSec,
      });
      if (!ovCheck.ok) {
        return {
          error: this.buildResult({
            ok: false,
            status: 'rejected',
            code: ovCheck.code,
            stage: 'preflight_credit_snapshot',
            message: ovCheck.message,
          }),
        };
      }
      if (
        cs.inputs.overrideApprovalRefId !== ovCheck.ref.approvalRefId ||
        cs.inputs.overrideApprovedByActorId !== ovCheck.ref.approvedByActorId ||
        cs.inputs.overrideSubmittedByActorId !== ovCheck.ref.submittedByActorId
      ) {
        return {
          error: this.buildResult({
            ok: false,
            status: 'rejected',
            code: 'APPROVAL_INVALID_OR_MISSING',
            stage: 'preflight_credit_snapshot',
            message: 'Credit override approval evidence does not match verified P6.09 credit snapshot.',
          }),
        };
      }
    }

    return { error: null, nowSec, pricingNetPaisa, pricingGrossPaisa, pricingDiscountPaisa };
  }

  /**
   * Execute the intended atomic workflow inside ONE shared `TransactionalUnitOfWork`:
   *   Order Confirmation -> Stock Reservation -> Sale Creation -> Invoice Creation ->
   *   Receivable Posting -> Audit/Outbox -> Idempotency Record
   *
   * Default mode fails closed before opening any transaction or mutating any state.
   */
  async confirmOrderAndCreateInvoice(
    cmd: ConfirmOrderAndCreateInvoiceCommand,
  ): Promise<OrderConfirmationResult> {
    const mode: OrderConfirmationExecutionMode = cmd.executionMode ?? 'enforce_production_safety';
    if (mode !== 'enforce_production_safety' && mode !== 'controlled_interface_test_only') {
      return this.buildResult({
        ok: false,
        status: 'rejected',
        code: 'INVALID_INPUT',
        stage: 'preflight_input',
        message: 'Invalid executionMode.',
      });
    }

    // 1. Auth, TenantContext, NO_AI, provisional RBAC, WarehouseAccessGrant
    const authErr = this.validateAuthAndContext(cmd);
    if (authErr) return authErr;

    // 2. Database availability, shared-TX participation across ALL ports, and P6-OD gates
    const gateErr = this.checkRuntimeAndPolicy(mode);
    if (gateErr) return gateErr;

    // 3. Input, P6.08 pricing snapshot, and P6.09 credit snapshot verification
    const preflight = this.validateInputsAndSnapshots(cmd);
    if (preflight.error) return preflight.error;

    // 4. Build canonical P6.05 lock keys (tiers 0..6, automatically sorted & deduped by UoW)
    const lockKeys: CanonicalLockKey[] = [
      createCanonicalLockKey(
        'idempotency',
        cmd.targetTenantId,
        `sales_confirm_sale_invoice:${cmd.idempotencyKey}`,
      ),
      createCanonicalLockKey('customer_credit_account', cmd.targetTenantId, cmd.customerRelationshipId),
      createCanonicalLockKey('sales_order', cmd.targetTenantId, cmd.salesOrderId),
    ];
    if (cmd.orderExceptionApprovalRef?.approvalRefId) {
      lockKeys.push(
        createCanonicalLockKey('approval', cmd.targetTenantId, cmd.orderExceptionApprovalRef.approvalRefId),
      );
    }
    if (cmd.creditOverrideApprovalRef?.approvalRefId) {
      lockKeys.push(
        createCanonicalLockKey('approval', cmd.targetTenantId, cmd.creditOverrideApprovalRef.approvalRefId),
      );
    }
    if (cmd.sequenceSeriesScopeKey && isValidTrimmedId(cmd.sequenceSeriesScopeKey)) {
      lockKeys.push(
        createCanonicalLockKey('invoice_sequence_series', cmd.targetTenantId, cmd.sequenceSeriesScopeKey),
      );
    }
    for (const line of cmd.lines) {
      lockKeys.push(createCanonicalLockKey('reservation', cmd.targetTenantId, line.reservationId));
      lockKeys.push(
        createCanonicalLockKey('product', cmd.targetTenantId, `${cmd.warehouseId}:${line.productId}`),
      );
      for (const batchId of line.batchIds) {
        lockKeys.push(
          createCanonicalLockKey(
            'batch',
            cmd.targetTenantId,
            `${cmd.warehouseId}:${line.productId}:${batchId}`,
          ),
        );
      }
    }

    const idemInput: ConfirmationIdempotencyInput = {
      tenantId: cmd.targetTenantId,
      operation: 'sales_confirm_sale_invoice',
      idempotencyKey: cmd.idempotencyKey,
      requestHashSha256: cmd.requestHashSha256,
    };

    let currentStage: OrderConfirmationStage = 'tx_idempotency_check';
    let mutationsAttempted = false;

    const uowRes = await this.uow.runInTransaction(
      {
        tenantContext: cmd.tenantContext,
        actorId: cmd.principal.actorId,
        actorKind: cmd.principal.actorKind,
        correlationId: cmd.correlationId,
        lockKeys,
        // NEVER auto-retry ambiguous commits or multi-step workflows here
        maxRetries: 0,
      },
      async (tx) => {
        // Step 1: Idempotency check FIRST inside the transaction
        currentStage = 'tx_idempotency_check';
        const idem = await this.ports.idempotency!.checkAndAcquire(tx, idemInput);
        if (idem.status === 'conflict') {
          throw new ConfirmationAbortError(
            'IDEMPOTENCY_CONFLICT',
            'tx_idempotency_check',
            'Idempotency key already used with a different requestHashSha256.',
          );
        }
        if (idem.status === 'replayed') {
          return { replayed: true as const, record: idem.record };
        }

        // Step 2: Lock & validate SalesOrder identity, version, lifecycle, and customer hold status
        currentStage = 'tx_order_lock_and_validate';
        const lockedOrder = await this.ports.salesOrder!.getForUpdateInTx(tx, {
          tenantId: cmd.targetTenantId,
          salesOrderId: cmd.salesOrderId,
        });
        if (!lockedOrder) {
          throw new ConfirmationAbortError(
            'ORDER_NOT_FOUND',
            'tx_order_lock_and_validate',
            'Sales order not found in verified tenant scope.',
          );
        }
        if (
          lockedOrder.tenantId !== cmd.targetTenantId ||
          lockedOrder.partyId !== cmd.partyId ||
          lockedOrder.customerId !== cmd.customerId ||
          lockedOrder.customerRelationshipId !== cmd.customerRelationshipId ||
          lockedOrder.fulfilmentWarehouseId !== cmd.warehouseId ||
          lockedOrder.currency !== SUPPORTED_COST_CURRENCY
        ) {
          throw new ConfirmationAbortError(
            'TENANT_MISMATCH',
            'tx_order_lock_and_validate',
            'Locked order identity, customer link, warehouse, or currency does not match request.',
          );
        }
        if (lockedOrder.version !== cmd.expectedOrderVersion) {
          throw new ConfirmationAbortError(
            'ORDER_VERSION_CONFLICT',
            'tx_order_lock_and_validate',
            `Expected order version ${cmd.expectedOrderVersion} (found ${lockedOrder.version}).`,
          );
        }
        if (
          lockedOrder.partyLifecycleStatus !== 'active' ||
          lockedOrder.customerLifecycleStatus !== 'active'
        ) {
          throw new ConfirmationAbortError(
            'CUSTOMER_NOT_ELIGIBLE',
            'tx_order_lock_and_validate',
            `Party (${lockedOrder.partyLifecycleStatus}) and Customer (${lockedOrder.customerLifecycleStatus}) must both be "active".`,
          );
        }

        const transitionRule = SALES_ORDER_TRANSITIONS.find(
          (r) => r.from === lockedOrder.status && r.to === 'confirmed',
        );
        if (!transitionRule) {
          throw new ConfirmationAbortError(
            'INVALID_ORDER_TRANSITION',
            'tx_order_lock_and_validate',
            `Order transition "${lockedOrder.status}" -> "confirmed" is forbidden by P6.02 SALES_ORDER_TRANSITIONS.`,
          );
        }

        if (lockedOrder.lines.length !== cmd.lines.length) {
          throw new ConfirmationAbortError(
            'PRICING_SNAPSHOT_MISMATCH',
            'tx_order_lock_and_validate',
            'Locked order line count does not match confirmation command.',
          );
        }
        const lockedLineById = new Map(lockedOrder.lines.map((l) => [l.salesOrderLineId, l]));
        for (const line of cmd.lines) {
          const lockedLine = lockedLineById.get(line.salesOrderLineId);
          if (
            !lockedLine ||
            lockedLine.productId !== line.productId ||
            lockedLine.baseUnitId !== line.baseUnitId ||
            lockedLine.orderedQty !== line.requestedQty
          ) {
            throw new ConfirmationAbortError(
              'PRICING_SNAPSHOT_MISMATCH',
              'tx_order_lock_and_validate',
              `Locked order line "${line.salesOrderLineId}" diverges from verified pricing snapshot/command.`,
            );
          }
        }

        // Step 3: Validate & consume required approval evidence (SoD enforced) BEFORE any domain writes
        currentStage = 'tx_approval_consume';
        let exceptionApproval: SalesApprovalEvidenceRef | null = null;
        if (transitionRule.requiresSegregationOfDuties) {
          const check = validateApprovalRefForConfirmation(cmd.orderExceptionApprovalRef, {
            expectedTenantId: cmd.targetTenantId,
            expectedOrderId: cmd.salesOrderId,
            initiatorActorId: cmd.principal.actorId,
            referenceTimeIso: cmd.occurredAtIso,
            referenceEpochSec: preflight.nowSec,
          });
          if (!check.ok) {
            throw new ConfirmationAbortError(check.code, 'tx_approval_consume', check.message);
          }
          exceptionApproval = check.ref;
        }

        // Pre-validate stock availability for EVERY line BEFORE executing ANY mutation
        currentStage = 'tx_stock_check_and_reserve';
        const cumulativeQtyBySku = new Map<string, bigint>();
        for (const line of cmd.lines) {
          const skuKey = `${cmd.warehouseId}:${line.productId}:${line.baseUnitId}`;
          const prevQty = cumulativeQtyBySku.get(skuKey) ?? 0n;
          const totalNeeded = prevQty + line.requestedQty;
          const stock = await this.ports.stockReader!.readLockedAvailability(tx, {
            tenantId: cmd.targetTenantId,
            warehouseId: cmd.warehouseId,
            productId: line.productId,
            baseUnitId: line.baseUnitId,
          });
          const stockErr = getStockEvidenceError(stock, {
            tenantId: cmd.targetTenantId,
            warehouseId: cmd.warehouseId,
            productId: line.productId,
            baseUnitId: line.baseUnitId,
            requiredQty: totalNeeded,
            nowSec: preflight.nowSec,
            maxAgeSeconds: cmd.maxStockEvidenceAgeSeconds,
          });
          if (stockErr) {
            throw new ConfirmationAbortError(
              stockErr.code,
              'tx_stock_check_and_reserve',
              stockErr.message,
            );
          }
          cumulativeQtyBySku.set(skuKey, totalNeeded);
        }

        // === MUTATION PHASE (all prerequisites verified; single shared TxHandle) ===
        mutationsAttempted = true;

        if (exceptionApproval) {
          await this.ports.approval!.consumeApprovalInTx(tx, {
            tenantId: cmd.targetTenantId,
            approvalRefId: exceptionApproval.approvalRefId,
            subjectType: 'order_confirmation_exception',
            subjectId: cmd.salesOrderId,
            approvedByActorId: exceptionApproval.approvedByActorId,
            consumedByActorId: cmd.principal.actorId,
            occurredAtIso: cmd.occurredAtIso,
          });
        }
        if (cmd.creditSnapshot.outcome === 'APPROVED_OVERRIDE_SIMULATION' && cmd.creditOverrideApprovalRef) {
          await this.ports.approval!.consumeApprovalInTx(tx, {
            tenantId: cmd.targetTenantId,
            approvalRefId: cmd.creditOverrideApprovalRef.approvalRefId,
            subjectType: 'credit_limit_override',
            subjectId: cmd.salesOrderId,
            approvedByActorId: cmd.creditOverrideApprovalRef.approvedByActorId,
            consumedByActorId: cmd.principal.actorId,
            occurredAtIso: cmd.occurredAtIso,
          });
        }

        // Step 4: Reserve stock for all lines + link ledger inside the SAME transaction
        const createdReservationIds: ReservationId[] = [];
        for (const line of cmd.lines) {
          const resSnap: LockedReservationSnapshot =
            await this.ports.reservation!.createCommitmentInTx(tx, {
              reservationId: line.reservationId,
              tenantId: cmd.targetTenantId,
              warehouseId: cmd.warehouseId,
              salesOrderId: cmd.salesOrderId,
              productId: line.productId,
              baseUnitId: line.baseUnitId,
              quantity: line.requestedQty,
              batchIds: [...line.batchIds],
              idempotencyKey: `${cmd.idempotencyKey}:res:${line.reservationId}`,
              occurredAtIso: cmd.occurredAtIso,
            });
          if (resSnap.status !== ReservationStatus.Active) {
            throw new ConfirmationAbortError(
              'TRANSACTION_ROLLED_BACK',
              'tx_stock_check_and_reserve',
              `Reservation "${resSnap.reservationId}" was not created in Active state.`,
              { mutationsAttempted: true },
            );
          }
          await this.ports.stockLedger!.recordReservationLinkInTx(tx, {
            tenantId: cmd.targetTenantId,
            warehouseId: cmd.warehouseId,
            productId: line.productId,
            reservationId: resSnap.reservationId,
            salesOrderId: cmd.salesOrderId,
            direction: 'reserve',
            quantity: line.requestedQty,
            idempotencyKey: `${cmd.idempotencyKey}:ledger:${line.reservationId}`,
          });
          createdReservationIds.push(resSnap.reservationId);
        }

        // Step 5: Confirm order (binds immutable pricing & credit snapshot digests)
        currentStage = 'tx_order_confirm';
        const confirmedOrder = await this.ports.salesOrder!.confirmOrderInTx(tx, {
          tenantId: cmd.targetTenantId,
          salesOrderId: cmd.salesOrderId,
          expectedVersion: lockedOrder.version,
          pricingSnapshotId: cmd.pricingSnapshot.priceSnapshotId,
          pricingSnapshotDigest: cmd.pricingSnapshot.integrityDigest,
          creditSnapshotId: cmd.creditSnapshot.exposureSnapshotId,
          creditSnapshotDigest: cmd.creditSnapshot.integrityDigest,
          reservationIds: createdReservationIds,
          confirmedByActorId: cmd.principal.actorId,
          occurredAtIso: cmd.occurredAtIso,
        });

        // Step 6: Create Sale (single sale per order/idempotency; zero tax invention)
        currentStage = 'tx_sale_create';
        let createdSale: ConfirmedSaleSummary;
        try {
          createdSale = await this.ports.sale!.createSaleInTx(tx, {
            saleId: cmd.saleId,
            tenantId: cmd.targetTenantId,
            salesOrderId: cmd.salesOrderId,
            partyId: cmd.partyId,
            customerId: cmd.customerId,
            customerRelationshipId: cmd.customerRelationshipId,
            warehouseId: cmd.warehouseId,
            currency: SUPPORTED_COST_CURRENCY,
            netBeforeTaxPaisa: preflight.pricingNetPaisa,
            pricingSnapshotId: cmd.pricingSnapshot.priceSnapshotId,
            reservationIds: createdReservationIds,
            idempotencyKey: `${cmd.idempotencyKey}:sale:${cmd.saleId}`,
            occurredAtIso: cmd.occurredAtIso,
          });
        } catch (err) {
          if (isDuplicateError(err, /duplicate.*sale/i)) {
            throw new ConfirmationAbortError(
              'DUPLICATE_SALE_REJECTED',
              'tx_sale_create',
              'Duplicate sale creation rejected; rolling back transaction.',
              { mutationsAttempted: true },
            );
          }
          throw err;
        }

        // Step 7: Create draft Invoice (invoiceNumber: null [P6-OD-05], tax: null [P6-OD-04])
        currentStage = 'tx_invoice_create';
        let createdInvoice: DraftInvoiceSummary;
        try {
          createdInvoice = await this.ports.invoice!.createDraftInvoiceInTx(tx, {
            invoiceId: cmd.invoiceId,
            tenantId: cmd.targetTenantId,
            saleId: createdSale.saleId,
            salesOrderId: cmd.salesOrderId,
            partyId: cmd.partyId,
            customerId: cmd.customerId,
            customerRelationshipId: cmd.customerRelationshipId,
            currency: SUPPORTED_COST_CURRENCY,
            grossSubtotalPaisa: preflight.pricingGrossPaisa,
            totalDiscountPaisa: preflight.pricingDiscountPaisa,
            netBeforeTaxPaisa: preflight.pricingNetPaisa,
            pricingSnapshotId: cmd.pricingSnapshot.priceSnapshotId,
            idempotencyKey: `${cmd.idempotencyKey}:inv:${cmd.invoiceId}`,
            occurredAtIso: cmd.occurredAtIso,
          });
        } catch (err) {
          if (isDuplicateError(err, /duplicate.*invoice/i)) {
            throw new ConfirmationAbortError(
              'DUPLICATE_INVOICE_REJECTED',
              'tx_invoice_create',
              'Duplicate invoice creation rejected; rolling back transaction.',
              { mutationsAttempted: true },
            );
          }
          throw err;
        }

        // Step 8: Post receivable preview entry atomically (duplicate-protected)
        currentStage = 'tx_receivable_post';
        let postedReceivable: ReceivableEntrySummary;
        try {
          postedReceivable = await this.ports.receivable!.postReceivablePreviewInTx(tx, {
            tenantId: cmd.targetTenantId,
            partyId: cmd.partyId,
            customerId: cmd.customerId,
            customerRelationshipId: cmd.customerRelationshipId,
            invoiceId: createdInvoice.invoiceId,
            salesOrderId: cmd.salesOrderId,
            currency: SUPPORTED_COST_CURRENCY,
            amountPaisa: preflight.pricingNetPaisa,
            idempotencyKey: `${cmd.idempotencyKey}:ar:${createdInvoice.invoiceId}`,
            occurredAtIso: cmd.occurredAtIso,
          });
        } catch (err) {
          if (isDuplicateError(err, /duplicate.*receivable/i)) {
            throw new ConfirmationAbortError(
              'DUPLICATE_RECEIVABLE_REJECTED',
              'tx_receivable_post',
              'Duplicate receivable posting rejected; rolling back transaction.',
              { mutationsAttempted: true },
            );
          }
          throw err;
        }

        // Step 9: Transactional Audit / Outbox append (rolled back if anything above or below fails)
        currentStage = 'tx_audit_outbox';
        await this.ports.auditOutbox!.appendInTx(tx, {
          eventType: 'sales.order_confirmed_sale_invoice_preview',
          tenantId: cmd.targetTenantId,
          actorId: cmd.principal.actorId,
          actorKind: cmd.principal.actorKind as Exclude<ActorKind, ActorKind.AiAgent>,
          salesOrderId: cmd.salesOrderId,
          saleId: createdSale.saleId,
          invoiceId: createdInvoice.invoiceId,
          receivableEntryRefId: postedReceivable.receivableEntryRefId,
          reservationIds: createdReservationIds,
          correlationId: cmd.correlationId,
          occurredAtIso: cmd.occurredAtIso,
        });

        // Step 10: Persist idempotency replay record inside the same TX
        currentStage = 'tx_idempotency_record';
        const record: ConfirmationReplayRecord = {
          orderVersionAfter: confirmedOrder.version,
          saleId: createdSale.saleId,
          invoiceId: createdInvoice.invoiceId,
          receivableEntryRefId: postedReceivable.receivableEntryRefId,
          reservationIds: createdReservationIds,
          pricingSnapshotDigest: cmd.pricingSnapshot.integrityDigest,
          creditSnapshotDigest: cmd.creditSnapshot.integrityDigest,
        };
        await this.ports.idempotency!.recordResult(tx, idemInput, record);

        currentStage = 'tx_commit';
        return { replayed: false as const, record };
      },
    );

    if (!uowRes.ok) {
      const cause = uowRes.cause;
      if (cause instanceof ConfirmationAbortError) {
        return this.buildResult({
          ok: false,
          status: cause.resultStatus,
          code: cause.code,
          stage: cause.stage,
          message: cause.message,
          connectionDiscarded: uowRes.connectionDiscarded,
          mutationsAttemptedBeforeFailure: cause.mutationsAttempted || mutationsAttempted,
        });
      }
      const isAmbiguousCommit = uowRes.code === 'COMMIT_FAILED';
      return this.buildResult({
        ok: false,
        status: 'rejected',
        code: isAmbiguousCommit ? 'TRANSACTION_COMMIT_AMBIGUOUS' : 'TRANSACTION_ROLLED_BACK',
        stage: isAmbiguousCommit ? 'tx_commit' : currentStage,
        message: uowRes.message,
        outcomeAmbiguous: isAmbiguousCommit,
        connectionDiscarded: uowRes.connectionDiscarded,
        mutationsAttemptedBeforeFailure: mutationsAttempted,
      });
    }

    return this.buildResult({
      ok: true,
      status: uowRes.value.replayed ? 'replayed' : 'confirmed_test_only',
      code: 'OK',
      stage: 'completed',
      message: uowRes.value.replayed
        ? 'Order confirmation command replayed idempotently.'
        : 'Atomic order confirmation workflow executed inside controlled test-double transaction (NOT live PostgreSQL).',
      replayed: uowRes.value.replayed,
      orderedLocks: uowRes.orderedLocks,
      outcome: uowRes.value.record,
      mutationsAttemptedBeforeFailure: false,
    });
  }
}
