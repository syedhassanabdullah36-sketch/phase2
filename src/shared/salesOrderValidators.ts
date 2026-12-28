/**
 * DISTROVA — P6.03: Pure Deterministic Validators for P6.02 Sales, Order,
 * Invoice, Return, Payment & Credit (Khata/AR) Logical Contracts.
 *
 * Contract Version: `p6.02.v1`
 * Workstream: WS-A — Sales & Order Architecture
 *
 * STRICT PURITY, SECURITY & SCOPE GUARANTEES:
 * - Zero `Date.now`, `new Date`, `Math.random`, `.localeCompare`, `process.env`,
 *   `fetch`, DB, ORM, filesystem, or side-effect dependencies.
 * - Zero mutation of caller-owned inputs. All returned results/findings are frozen.
 * - Safe hostile-input scanning: rejects non-plain objects, prototype-pollution
 *   keys (`__proto__`, `constructor`, `prototype`), getter/setter accessors
 *   (checked via `Object.getOwnPropertyDescriptor` BEFORE property access so
 *   attacker-controlled getters are never invoked), circular references, and
 *   oversized depth/node/collection counts.
 * - Strict BigInt `PaisaAmount` and `ScaledQuantity` validation (zero floats,
 *   zero `parseFloat`, zero `toFixed`, zero silent `?? 0n` fallbacks).
 * - Fail-closed policy gates: `P6-OD-01`..`P6-OD-10` ALL remain
 *   `UNRESOLVED_POLICY_REQUIRED` in `P6_OWNER_DECISION_REGISTER`; even a
 *   caller-supplied claim of `isRatifiedByOwner: true` cannot bypass an
 *   unresolved register entry.
 * - Preserves `AiAuthorityLevel.None` (`NO_AI`) on `DomainId.CoreDistribution`.
 * - Deep-import ONLY — do NOT add to `src/shared/index.ts`.
 * - Does NOT duplicate P3/P4/P5 authorities; reuses `validatePartyApprovalEvidence`,
 *   `evaluateGovernanceGuard`, `getDomainManifest`, and canonical P3/P5/P6.02 types.
 */

import { AiAuthorityLevel, DomainId } from './constants.ts';
import { SUPPORTED_COST_CURRENCY } from './costEvidenceContracts.ts';
import { getDomainManifest } from './domains.ts';
import { ReservationStatus } from './inventoryReservation.ts';
import { RoundingMode } from './money.ts';
import {
  PARTY_GOVERNANCE_NON_CLAIMS,
  type PartyLifecycleStatus,
} from './partyIdentityContracts.ts';
import { validatePartyApprovalEvidence } from './partyIdentityValidators.ts';
import type { CustomerLifecycleStatus } from './relationshipLifecycleArchitectureContracts.ts';
import {
  CREDIT_NOTE_TERMINAL_STATES,
  CREDIT_NOTE_TRANSITIONS,
  INVOICE_TERMINAL_STATES,
  INVOICE_TRANSITIONS,
  MAX_PAYMENT_ALLOCATIONS,
  MAX_RETURN_LINES,
  MAX_SALES_ID_LENGTH,
  MAX_SALES_ORDER_LINES,
  MAX_SALES_TEXT_LENGTH,
  P6_OWNER_DECISION_IDS,
  P6_OWNER_DECISION_REGISTER,
  PAYMENT_RECEIPT_TERMINAL_STATES,
  PAYMENT_RECEIPT_TRANSITIONS,
  SALE_TERMINAL_STATES,
  SALE_TRANSITIONS,
  SALES_ORDER_ARCHITECTURE_NON_CLAIMS,
  SALES_ORDER_CONTRACT_VERSION,
  SALES_ORDER_TERMINAL_STATES,
  SALES_ORDER_TRANSITIONS,
  SALES_RETURN_TERMINAL_STATES,
  SALES_RETURN_TRANSITIONS,
  type CreditNoteRecord,
  type CreditNoteStatus,
  type CustomerLedgerEntryRecord,
  type CustomerLedgerEntryType,
  type CustomerLedgerSourceDocType,
  type InvoiceRecord,
  type InvoiceStatus,
  type LifecycleTransitionRule,
  type P6OwnerDecisionId,
  type P6PolicyReference,
  type PaymentMethod,
  type PaymentReceiptRecord,
  type PaymentReceiptStatus,
  type PolicyGateOutcome,
  type ReturnStockDisposition,
  type SaleRecord,
  type SaleStatus,
  type SalesApprovalEvidenceRef,
  type SalesApprovalSubjectType,
  type SalesAuditOutboxRef,
  type SalesDiscountSnapshot,
  type SalesIdempotencyEnvelope,
  type SalesOrderArchitectureNonClaims,
  type SalesOrderRecord,
  type SalesOrderStatus,
  type SalesPriceSnapshot,
  type SalesReturnRecord,
  type SalesReturnStatus,
  type SalesTaxSnapshot,
} from './salesOrderContracts.ts';
import {
  ActorKind,
  evaluateGovernanceGuard,
  type ActorId,
  type AuthPrincipal,
  type PermissionCode,
  type TenantContext,
  type TenantId,
} from './security.ts';
import type { WarehouseAccessGrant } from './securityTenantIsolationContracts.ts';
import type { WarehouseId } from './warehouse.ts';

// ---------------------------------------------------------------------------
// 1. Error Codes, Severities & Canonical Validation Result
// ---------------------------------------------------------------------------

export enum SalesOrderFindingSeverity {
  Info = 'info',
  Warning = 'warning',
  Error = 'error',
  Critical = 'critical',
}

export enum SalesOrderErrorCode {
  MalformedInput = 'SO_MALFORMED_INPUT',
  UnknownField = 'SO_UNKNOWN_FIELD',
  PrototypePollutionKey = 'SO_PROTOTYPE_POLLUTION_KEY',
  AccessorPropertyForbidden = 'SO_ACCESSOR_PROPERTY_FORBIDDEN',
  CircularReference = 'SO_CIRCULAR_REFERENCE',
  DepthOrNodeLimitExceeded = 'SO_DEPTH_OR_NODE_LIMIT_EXCEEDED',
  CollectionLimitExceeded = 'SO_COLLECTION_LIMIT_EXCEEDED',
  TextLimitExceeded = 'SO_TEXT_LIMIT_EXCEEDED',
  MissingRequiredField = 'SO_MISSING_REQUIRED_FIELD',
  InvalidIdentifier = 'SO_INVALID_IDENTIFIER',
  InvalidVersion = 'SO_INVALID_VERSION',
  InvalidTimestamp = 'SO_INVALID_TIMESTAMP',
  TimestampRegression = 'SO_TIMESTAMP_REGRESSION',
  InvalidCurrency = 'SO_INVALID_CURRENCY',
  TenantMismatch = 'SO_TENANT_MISMATCH',
  TenantContextUnverified = 'SO_TENANT_CONTEXT_UNVERIFIED',
  WarehouseAccessDenied = 'SO_WAREHOUSE_ACCESS_DENIED',
  PermissionDenied = 'SO_PERMISSION_DENIED',
  AiAuthorityForbidden = 'SO_AI_AUTHORITY_FORBIDDEN',
  SegregationOfDutiesViolation = 'SO_SOD_VIOLATION',
  InvalidQuantity = 'SO_INVALID_QUANTITY',
  NegativeQuantity = 'SO_NEGATIVE_QUANTITY',
  QuantityInvariantViolation = 'SO_QUANTITY_INVARIANT_VIOLATION',
  InvalidMoneyAmount = 'SO_INVALID_MONEY_AMOUNT',
  NegativeMoneyAmount = 'SO_NEGATIVE_MONEY_AMOUNT',
  FinancialInvariantViolation = 'SO_FINANCIAL_INVARIANT_VIOLATION',
  DuplicateReference = 'SO_DUPLICATE_REFERENCE',
  ReferenceMismatch = 'SO_REFERENCE_MISMATCH',
  MissingSnapshot = 'SO_MISSING_SNAPSHOT',
  SnapshotImmutabilityViolation = 'SO_SNAPSHOT_IMMUTABILITY_VIOLATION',
  InvalidProvenance = 'SO_INVALID_PROVENANCE',
  InvalidNonClaims = 'SO_INVALID_NON_CLAIMS',
  InvalidLifecycleState = 'SO_INVALID_LIFECYCLE_STATE',
  IllegalLifecycleTransition = 'SO_ILLEGAL_LIFECYCLE_TRANSITION',
  TerminalStateTransition = 'SO_TERMINAL_STATE_TRANSITION',
  MissingRequiredEvidence = 'SO_MISSING_REQUIRED_EVIDENCE',
  InvalidApprovalEvidence = 'SO_INVALID_APPROVAL_EVIDENCE',
  ApprovalExpired = 'SO_APPROVAL_EXPIRED',
  UnresolvedPolicyRequired = 'UNRESOLVED_POLICY_REQUIRED',
  CustomerNotEligible = 'SO_CUSTOMER_NOT_ELIGIBLE',
}

export interface SalesOrderValidationFinding {
  readonly code: SalesOrderErrorCode;
  readonly severity: SalesOrderFindingSeverity;
  readonly field: string;
  readonly message: string;
  readonly policyRef?: P6OwnerDecisionId;
}

export interface SalesOrderValidationResult<TValue> {
  readonly valid: boolean;
  readonly value: TValue | null;
  readonly findings: readonly SalesOrderValidationFinding[];
  readonly contractVersion: typeof SALES_ORDER_CONTRACT_VERSION;
  readonly nonClaims: SalesOrderArchitectureNonClaims;
}

// ---------------------------------------------------------------------------
// 2. Strict Bounds, Enum Sets & Key Allowlists
// ---------------------------------------------------------------------------

const MAX_SCAN_DEPTH = 12;
const MAX_SCAN_NODES = 5_000;
const MAX_COLLECTION_SCAN = 500;
const MAX_HASH_LENGTH = 128;

const FORBIDDEN_PROTO_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const SAFE_ID_PATTERN = /^[a-zA-Z0-9._:/-]{1,128}$/;
const SHA256_HEX_PATTERN = /^[a-fA-F0-9]{64}$/;
const ISO_DATETIME_PATTERN =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/;
const ISO_DATE_ONLY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const UNSAFE_CONTROL_OR_BIDI_PATTERN =
  // eslint-disable-next-line no-control-regex
  /[\u0000-\u001F\u007F\u200B-\u200F\u202A-\u202E\u2066-\u2069]/;

const P6_OD_SET = new Set<string>(P6_OWNER_DECISION_IDS);
const ROUNDING_MODE_SET = new Set<string>(Object.values(RoundingMode));
const ORIGIN_CHANNEL_SET = new Set<string>(['web', 'pos', 'offline_field', 'api_service']);
const ORDER_CHANNEL_SET = new Set<string>(['field_booking', 'pos', 'office_entry', 'offline_queued']);
const SALE_CHANNEL_SET = new Set<string>(['order_fulfilment', 'pos_direct']);
const CREDIT_CHECK_STATUS_SET = new Set<string>([
  'NOT_CHECKED',
  'UNRESOLVED_POLICY_REQUIRED',
  'APPROVED_SNAPSHOT',
]);
const APPROVAL_SUBJECT_TYPE_SET = new Set<string>([
  'price_override',
  'discount_approval',
  'credit_limit_override',
  'order_cancellation',
  'partial_fulfilment_closure',
  'invoice_finalization',
  'sales_return_approval',
  'credit_note_approval',
  'payment_reversal',
]);
const APPROVAL_STATUS_SET = new Set<string>(['approved', 'rejected', 'pending', 'expired']);
const PARTY_LIFECYCLE_SET = new Set<string>([
  'unverified_draft',
  'pending_review',
  'active',
  'restricted_hold',
  'merged_superseded',
  'split_superseded',
  'archived',
]);
const CUSTOMER_LIFECYCLE_SET = new Set<string>([
  'prospect',
  'pending_review',
  'active',
  'suspended',
  'blocked',
  'archived',
]);
const RESERVATION_STATUS_SET = new Set<string>(Object.values(ReservationStatus));
const RETURN_DISPOSITION_SET = new Set<string>([
  'resalable',
  'quarantine',
  'damaged',
  'expired_excluded',
]);
const PAYMENT_METHOD_SET = new Set<string>([
  'cash',
  'bank_transfer',
  'cheque',
  'digital_wallet',
  'other_unverified',
]);
const LEDGER_ENTRY_TYPES = new Set<string>([
  'invoice_debit',
  'credit_note_credit',
  'payment_credit',
  'payment_reversal_debit',
  'opening_balance_debit',
  'opening_balance_credit',
  'manual_adjustment_debit',
  'manual_adjustment_credit',
]);
const LEDGER_SOURCE_DOC_TYPES = new Set<string>([
  'invoice',
  'credit_note',
  'payment_receipt',
  'payment_reversal',
  'opening_balance',
  'approved_adjustment',
]);
const LEDGER_POLICY_GATE_SET = new Set<string>(['P6-OD-02', 'P6-OD-05', 'P6-OD-08']);
const ACTOR_KIND_SET = new Set<string>(Object.values(ActorKind));

const SALES_ORDER_STATUS_SET = new Set<SalesOrderStatus>([
  'draft',
  'booked',
  'pending_approval',
  'confirmed',
  'partially_fulfilled',
  'fulfilled',
  'cancelled',
]);
const SALE_STATUS_SET = new Set<SaleStatus>([
  'draft',
  'posted',
  'partially_returned',
  'returned',
  'voided',
]);
const INVOICE_STATUS_SET = new Set<InvoiceStatus>([
  'draft',
  'pending_finalization',
  'finalized',
  'partially_paid',
  'paid',
  'credited',
  'voided',
]);
const INVOICE_FINALIZED_OR_LATER_SET = new Set<string>([
  'finalized',
  'partially_paid',
  'paid',
  'credited',
]);
const SALES_RETURN_STATUS_SET = new Set<SalesReturnStatus>([
  'requested',
  'pending_approval',
  'approved',
  'rejected',
  'received_pending_inspection',
  'completed',
  'cancelled',
]);
const CREDIT_NOTE_STATUS_SET = new Set<CreditNoteStatus>([
  'draft',
  'pending_approval',
  'issued',
  'applied',
  'voided',
]);
const CREDIT_NOTE_ISSUED_OR_LATER_SET = new Set<string>(['issued', 'applied']);
const PAYMENT_RECEIPT_STATUS_SET = new Set<PaymentReceiptStatus>([
  'recorded',
  'pending_clearance',
  'posted',
  'partially_allocated',
  'allocated',
  'reversed',
]);

// Own-key allowlists matching P6.02 contract interfaces verbatim
const IDEMPOTENCY_ALLOWED_KEYS = new Set([
  'idempotencyKey',
  'requestHashSha256',
  'originChannel',
  'originOperationId',
  'durableStoreVerified',
]);
const AUDIT_REF_ALLOWED_KEYS = new Set([
  'auditEventId',
  'outboxEventId',
  'correlationId',
  'causationId',
  'actorId',
  'actorKind',
  'occurredAtIso',
  'isPersisted',
]);
const PROVENANCE_ALLOWED_KEYS = new Set([
  'sourceSystem',
  'sourceRefId',
  'createdBy',
  'createdAtIso',
  'updatedBy',
  'updatedAtIso',
  'isCallerSuppliedUntrusted',
  'isPersistedAuditRecord',
]);
const ROUNDING_POLICY_ALLOWED_KEYS = new Set(['mode', 'policyDecisionId', 'policyStatus']);
const PRICE_SNAPSHOT_ALLOWED_KEYS = new Set([
  'priceSnapshotId',
  'tenantId',
  'productId',
  'baseUnitId',
  'packagingId',
  'packagingConversionRatio',
  'currency',
  'unitListPricePaisa',
  'unitNetPricePaisa',
  'commercialTermSnapshotId',
  'priceOverrideApprovalRefId',
  'roundingPolicy',
  'capturedAtIso',
  'snapshotPolicyStatus',
  'immutableAfterCapture',
]);
const DISCOUNT_SNAPSHOT_ALLOWED_KEYS = new Set([
  'discountSnapshotId',
  'tenantId',
  'currency',
  'lineDiscountPaisa',
  'schemeRefId',
  'stackingRuleStatus',
  'approvalRefId',
  'capturedAtIso',
  'immutableAfterCapture',
]);
const TAX_SNAPSHOT_ALLOWED_KEYS = new Set([
  'taxSnapshotId',
  'tenantId',
  'currency',
  'taxAmountPaisa',
  'taxTreatmentStatus',
  'fbrFilingStatus',
  'roundingPolicy',
  'capturedAtIso',
  'immutableAfterCapture',
]);
const APPROVAL_REF_ALLOWED_KEYS = new Set([
  'approvalRefId',
  'subjectType',
  'subjectId',
  'partyApprovalEvidence',
  'tenantId',
  'approvedByActorId',
  'approvedByActorKind',
  'submittedByActorId',
  'status',
  'expiresAtIso',
]);
const WAREHOUSE_GRANT_UNAVAILABLE_KEYS = new Set([
  'status',
  'tenantId',
  'source',
  'allowedWarehouseIds',
  'isPersisted',
  'grantsWarehouseAccessByDefault',
]);
const SALES_ORDER_ALLOWED_KEYS = new Set([
  'salesOrderId',
  'tenantId',
  'orderNumber',
  'channel',
  'partyId',
  'customerId',
  'customerRelationshipId',
  'customerLifecycleSnapshot',
  'partyLifecycleSnapshot',
  'deliveryOutletId',
  'fulfilmentWarehouseId',
  'warehouseAccessGrantRef',
  'status',
  'version',
  'currency',
  'grossSubtotalPaisa',
  'totalDiscountPaisa',
  'netBeforeTaxPaisa',
  'totalTaxPaisa',
  'grandTotalPaisa',
  'lines',
  'creditCheckStatus',
  'approvalRefs',
  'idempotency',
  'auditRef',
  'provenance',
  'createdByActorId',
  'createdAtIso',
  'updatedByActorId',
  'updatedAtIso',
  'confirmedAtIso',
]);
const SALES_ORDER_LINE_ALLOWED_KEYS = new Set([
  'salesOrderLineId',
  'salesOrderId',
  'tenantId',
  'lineNumber',
  'productId',
  'baseUnitId',
  'orderedPackagingId',
  'orderedQty',
  'reservedQty',
  'dispatchedQty',
  'cancelledQty',
  'reservationId',
  'reservationStatusSnapshot',
  'priceSnapshot',
  'discountSnapshot',
  'taxSnapshot',
  'lineGrossPaisa',
  'lineNetBeforeTaxPaisa',
  'lineTotalPaisa',
]);
const SALE_ALLOWED_KEYS = new Set([
  'saleId',
  'tenantId',
  'sourceOrderId',
  'saleChannel',
  'partyId',
  'customerId',
  'customerRelationshipId',
  'warehouseId',
  'status',
  'version',
  'currency',
  'netBeforeTaxPaisa',
  'totalTaxPaisa',
  'totalAmountPaisa',
  'stockLedgerTransactionIds',
  'lines',
  'idempotency',
  'auditRef',
  'postedByActorId',
  'postedAtIso',
]);
const SALE_LINE_ALLOWED_KEYS = new Set([
  'saleLineId',
  'saleId',
  'tenantId',
  'sourceOrderLineId',
  'productId',
  'baseUnitId',
  'batchId',
  'soldQty',
  'returnedQty',
  'stockMovementIds',
  'priceSnapshotId',
  'discountSnapshotId',
  'taxSnapshotId',
  'lineNetBeforeTaxPaisa',
  'lineTotalPaisa',
]);
const INVOICE_ALLOWED_KEYS = new Set([
  'invoiceId',
  'tenantId',
  'saleId',
  'sourceOrderId',
  'sequenceSeriesId',
  'fiscalPeriodKey',
  'invoiceNumber',
  'partyId',
  'customerId',
  'customerRelationshipId',
  'billingOutletId',
  'status',
  'version',
  'currency',
  'grossSubtotalPaisa',
  'totalDiscountPaisa',
  'netBeforeTaxPaisa',
  'totalTaxPaisa',
  'totalInvoicePaisa',
  'derivedOpenBalancePaisa',
  'lines',
  'dueDateIso',
  'taxComplianceStatus',
  'approvalRefs',
  'idempotency',
  'auditRef',
  'finalizedByActorId',
  'finalizedAtIso',
  'isSnapshotImmutable',
]);
const INVOICE_LINE_ALLOWED_KEYS = new Set([
  'invoiceLineId',
  'invoiceId',
  'tenantId',
  'saleLineId',
  'productId',
  'baseUnitId',
  'batchId',
  'invoicedQty',
  'priceSnapshot',
  'discountSnapshot',
  'taxSnapshot',
  'lineNetBeforeTaxPaisa',
  'lineTotalPaisa',
]);
const SALES_RETURN_ALLOWED_KEYS = new Set([
  'salesReturnId',
  'tenantId',
  'sourceSaleId',
  'sourceInvoiceId',
  'partyId',
  'customerId',
  'receivingWarehouseId',
  'status',
  'version',
  'reasonCode',
  'returnWindowPolicyStatus',
  'lines',
  'linkedStockLedgerTxIds',
  'linkedCreditNoteId',
  'approvalRefs',
  'idempotency',
  'auditRef',
  'requestedByActorId',
  'requestedAtIso',
  'completedAtIso',
]);
const SALES_RETURN_LINE_ALLOWED_KEYS = new Set([
  'salesReturnLineId',
  'salesReturnId',
  'tenantId',
  'sourceSaleLineId',
  'productId',
  'baseUnitId',
  'batchId',
  'requestedReturnQty',
  'receivedReturnQty',
  'disposition',
  'stockMovementIds',
]);
const CREDIT_NOTE_ALLOWED_KEYS = new Set([
  'creditNoteId',
  'tenantId',
  'sequenceSeriesId',
  'fiscalPeriodKey',
  'creditNoteNumber',
  'targetInvoiceId',
  'sourceSalesReturnId',
  'partyId',
  'customerId',
  'status',
  'version',
  'currency',
  'netCreditBeforeTaxPaisa',
  'taxCreditPaisa',
  'totalCreditPaisa',
  'lines',
  'approvalRefs',
  'idempotency',
  'auditRef',
  'issuedByActorId',
  'issuedAtIso',
  'isSnapshotImmutable',
]);
const CREDIT_NOTE_LINE_ALLOWED_KEYS = new Set([
  'creditNoteLineId',
  'creditNoteId',
  'tenantId',
  'sourceInvoiceLineId',
  'productId',
  'baseUnitId',
  'creditedQty',
  'originalPriceSnapshotId',
  'originalTaxSnapshotId',
  'lineNetCreditPaisa',
  'lineTotalCreditPaisa',
]);
const PAYMENT_RECEIPT_ALLOWED_KEYS = new Set([
  'paymentReceiptId',
  'tenantId',
  'receiptNumber',
  'partyId',
  'customerId',
  'customerRelationshipId',
  'paymentMethod',
  'instrumentRef',
  'status',
  'version',
  'currency',
  'receivedAmountPaisa',
  'allocatedAmountPaisa',
  'unallocatedAmountPaisa',
  'allocations',
  'reversalOfReceiptId',
  'approvalRefs',
  'idempotency',
  'auditRef',
  'recordedByActorId',
  'recordedAtIso',
  'postedAtIso',
]);
const PAYMENT_ALLOCATION_ALLOWED_KEYS = new Set([
  'paymentAllocationId',
  'paymentReceiptId',
  'tenantId',
  'invoiceId',
  'allocatedAmountPaisa',
  'allocatedAtIso',
  'allocatedByActorId',
  'isReversed',
]);
const CUSTOMER_LEDGER_ENTRY_ALLOWED_KEYS = new Set([
  'entryId',
  'tenantId',
  'partyId',
  'customerId',
  'customerRelationshipId',
  'sequence',
  'entryType',
  'direction',
  'currency',
  'amountPaisa',
  'sourceDocType',
  'sourceDocId',
  'reversalOfEntryId',
  'policyGateDecisionId',
  'approvalRefId',
  'idempotencyKey',
  'auditRef',
  'postedByActorId',
  'postedAtIso',
  'isImmutableAppendOnly',
]);
const POLICY_REF_ALLOWED_KEYS = new Set([
  'decisionId',
  'resolutionState',
  'value',
  'signOffEvidenceRef',
  'isRatifiedByOwner',
]);

// ---------------------------------------------------------------------------
// 3. Internal Pure Helpers & Hostile-Input Defense
// ---------------------------------------------------------------------------

function makeFinding(
  code: SalesOrderErrorCode,
  severity: SalesOrderFindingSeverity,
  field: string,
  message: string,
  policyRef?: P6OwnerDecisionId,
): SalesOrderValidationFinding {
  return Object.freeze({
    code,
    severity,
    field,
    message,
    ...(policyRef !== undefined ? { policyRef } : {}),
  });
}

function buildResult<TValue>(
  findings: readonly SalesOrderValidationFinding[],
  value: TValue | null,
): SalesOrderValidationResult<TValue> {
  const hasBlocking = findings.some(
    (f) =>
      f.severity === SalesOrderFindingSeverity.Error ||
      f.severity === SalesOrderFindingSeverity.Critical,
  );
  return Object.freeze({
    valid: !hasBlocking,
    value: hasBlocking ? null : value,
    findings: Object.freeze([...findings]),
    contractVersion: SALES_ORDER_CONTRACT_VERSION,
    nonClaims: SALES_ORDER_ARCHITECTURE_NON_CLAIMS,
  });
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function compareAscii(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function isSafeId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length <= MAX_SALES_ID_LENGTH &&
    SAFE_ID_PATTERN.test(value)
  );
}

function isBoundedNonEmptyText(value: unknown, maxLen: number = MAX_SALES_TEXT_LENGTH): value is string {
  return (
    typeof value === 'string' &&
    value.trim().length > 0 &&
    value.length <= maxLen &&
    !UNSAFE_CONTROL_OR_BIDI_PATTERN.test(value)
  );
}

function isIsoDateTime(value: unknown): value is string {
  return typeof value === 'string' && ISO_DATETIME_PATTERN.test(value);
}

function isIsoDateOrDateTime(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    (ISO_DATETIME_PATTERN.test(value) || ISO_DATE_ONLY_PATTERN.test(value))
  );
}

function isPositiveInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && Number.isSafeInteger(value) && value >= 1;
}

function isBigIntValue(value: unknown): value is bigint {
  return typeof value === 'bigint';
}

function isValidSerializedRational(value: unknown): boolean {
  if (!isPlainObject(value)) {
    return false;
  }
  const numDesc = Object.getOwnPropertyDescriptor(value, 'numerator');
  const denDesc = Object.getOwnPropertyDescriptor(value, 'denominator');
  if (
    !numDesc ||
    numDesc.get !== undefined ||
    !denDesc ||
    denDesc.get !== undefined
  ) {
    return false;
  }
  return (
    typeof numDesc.value === 'string' &&
    /^\d+$/.test(numDesc.value) &&
    BigInt(numDesc.value) > 0n &&
    typeof denDesc.value === 'string' &&
    /^\d+$/.test(denDesc.value) &&
    BigInt(denDesc.value) > 0n
  );
}

/**
 * Safe own-property reader that never invokes getter accessors.
 */
function readDataProp(obj: Record<string, unknown>, key: string): unknown {
  const desc = Object.getOwnPropertyDescriptor(obj, key);
  if (!desc || desc.get !== undefined || desc.set !== undefined) {
    return undefined;
  }
  return desc.value;
}

/**
 * Recursive defensive scanner: rejects non-plain objects, prototype-pollution
 * keys, getter/setter accessors (WITHOUT invoking them), circular references,
 * and excessive depth/node/collection sizes.
 */
function scanHostileInput(
  value: unknown,
  rootPath: string,
  findings: SalesOrderValidationFinding[],
  seen = new WeakSet<object>(),
  depth = 0,
  counter = { nodes: 0 },
): void {
  if (depth > MAX_SCAN_DEPTH) {
    findings.push(
      makeFinding(
        SalesOrderErrorCode.DepthOrNodeLimitExceeded,
        SalesOrderFindingSeverity.Critical,
        rootPath,
        `Input nesting depth exceeds maximum (${MAX_SCAN_DEPTH}).`,
      ),
    );
    return;
  }
  counter.nodes += 1;
  if (counter.nodes > MAX_SCAN_NODES) {
    findings.push(
      makeFinding(
        SalesOrderErrorCode.DepthOrNodeLimitExceeded,
        SalesOrderFindingSeverity.Critical,
        rootPath,
        `Input node count exceeds maximum (${MAX_SCAN_NODES}).`,
      ),
    );
    return;
  }
  if (value === null || typeof value !== 'object') {
    return;
  }
  if (seen.has(value)) {
    findings.push(
      makeFinding(
        SalesOrderErrorCode.CircularReference,
        SalesOrderFindingSeverity.Critical,
        rootPath,
        'Circular reference detected in input payload.',
      ),
    );
    return;
  }
  seen.add(value);
  try {
    if (Array.isArray(value)) {
      if (value.length > MAX_COLLECTION_SCAN) {
        findings.push(
          makeFinding(
            SalesOrderErrorCode.CollectionLimitExceeded,
            SalesOrderFindingSeverity.Error,
            rootPath,
            `Array length ${value.length} exceeds maximum (${MAX_COLLECTION_SCAN}).`,
          ),
        );
        return;
      }
      for (let i = 0; i < value.length; i += 1) {
        const desc = Object.getOwnPropertyDescriptor(value, i);
        if (desc && (desc.get !== undefined || desc.set !== undefined)) {
          findings.push(
            makeFinding(
              SalesOrderErrorCode.AccessorPropertyForbidden,
              SalesOrderFindingSeverity.Critical,
              `${rootPath}[${i}]`,
              'Getter/setter accessor properties are forbidden on array elements.',
            ),
          );
          continue;
        }
        scanHostileInput(desc ? desc.value : undefined, `${rootPath}[${i}]`, findings, seen, depth + 1, counter);
      }
      return;
    }

    if (!isPlainObject(value)) {
      findings.push(
        makeFinding(
          SalesOrderErrorCode.MalformedInput,
          SalesOrderFindingSeverity.Error,
          rootPath,
          'Expected a plain object.',
        ),
      );
      return;
    }

    const ownKeys = Object.getOwnPropertyNames(value);
    for (const key of ownKeys) {
      const fieldPath = `${rootPath}.${key}`;
      if (FORBIDDEN_PROTO_KEYS.has(key)) {
        findings.push(
          makeFinding(
            SalesOrderErrorCode.PrototypePollutionKey,
            SalesOrderFindingSeverity.Critical,
            fieldPath,
            'Forbidden prototype-pollution key detected.',
          ),
        );
        continue;
      }
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (descriptor && (descriptor.get !== undefined || descriptor.set !== undefined)) {
        findings.push(
          makeFinding(
            SalesOrderErrorCode.AccessorPropertyForbidden,
            SalesOrderFindingSeverity.Critical,
            fieldPath,
            'Getter/setter accessor properties are forbidden on contract payloads.',
          ),
        );
        continue;
      }
      scanHostileInput(descriptor ? descriptor.value : undefined, fieldPath, findings, seen, depth + 1, counter);
    }
  } finally {
    seen.delete(value);
  }
}

function checkAllowedKeys(
  obj: Record<string, unknown>,
  allowedKeys: ReadonlySet<string>,
  path: string,
  findings: SalesOrderValidationFinding[],
): void {
  for (const key of Object.keys(obj)) {
    if (!allowedKeys.has(key)) {
      findings.push(
        makeFinding(
          SalesOrderErrorCode.UnknownField,
          SalesOrderFindingSeverity.Error,
          `${path}.${key}`,
          `Unknown field "${key}" is not allowed in ${SALES_ORDER_CONTRACT_VERSION} contract.`,
        ),
      );
    }
  }
}

function hasCriticalFinding(findings: readonly SalesOrderValidationFinding[]): boolean {
  return findings.some((f) => f.severity === SalesOrderFindingSeverity.Critical);
}

function validateNonNegativePaisa(
  value: unknown,
  path: string,
  findings: SalesOrderValidationFinding[],
): bigint | null {
  if (!isBigIntValue(value)) {
    findings.push(
      makeFinding(
        SalesOrderErrorCode.InvalidMoneyAmount,
        SalesOrderFindingSeverity.Error,
        path,
        'Monetary amount must be an exact BigInt PaisaAmount (floating-point numbers and strings rejected).',
      ),
    );
    return null;
  }
  if (value < 0n) {
    findings.push(
      makeFinding(
        SalesOrderErrorCode.NegativeMoneyAmount,
        SalesOrderFindingSeverity.Error,
        path,
        'Monetary amount must be non-negative (>= 0n).',
      ),
    );
    return null;
  }
  return value;
}

function validatePositivePaisa(
  value: unknown,
  path: string,
  findings: SalesOrderValidationFinding[],
): bigint | null {
  const checked = validateNonNegativePaisa(value, path, findings);
  if (checked === null) {
    return null;
  }
  if (checked === 0n) {
    findings.push(
      makeFinding(
        SalesOrderErrorCode.FinancialInvariantViolation,
        SalesOrderFindingSeverity.Error,
        path,
        'Monetary amount must be strictly positive (> 0n).',
      ),
    );
    return null;
  }
  return checked;
}

function validateNonNegativeQuantity(
  value: unknown,
  path: string,
  findings: SalesOrderValidationFinding[],
): bigint | null {
  if (!isBigIntValue(value)) {
    findings.push(
      makeFinding(
        SalesOrderErrorCode.InvalidQuantity,
        SalesOrderFindingSeverity.Error,
        path,
        'Quantity must be an exact BigInt ScaledQuantity (QUANTITY_SCALE = 1000).',
      ),
    );
    return null;
  }
  if (value < 0n) {
    findings.push(
      makeFinding(
        SalesOrderErrorCode.NegativeQuantity,
        SalesOrderFindingSeverity.Error,
        path,
        'Quantity cannot be negative (< 0n).',
      ),
    );
    return null;
  }
  return value;
}

function validatePositiveQuantity(
  value: unknown,
  path: string,
  findings: SalesOrderValidationFinding[],
): bigint | null {
  const checked = validateNonNegativeQuantity(value, path, findings);
  if (checked === null) {
    return null;
  }
  if (checked === 0n) {
    findings.push(
      makeFinding(
        SalesOrderErrorCode.QuantityInvariantViolation,
        SalesOrderFindingSeverity.Error,
        path,
        'Quantity must be strictly positive (> 0n).',
      ),
    );
    return null;
  }
  return checked;
}

function validateTenantMatch(
  value: unknown,
  expectedTenantId: TenantId | undefined,
  path: string,
  findings: SalesOrderValidationFinding[],
): string | null {
  if (!isSafeId(value)) {
    findings.push(
      makeFinding(
        SalesOrderErrorCode.InvalidIdentifier,
        SalesOrderFindingSeverity.Error,
        path,
        'tenantId must be a valid canonical identifier.',
      ),
    );
    return null;
  }
  if (expectedTenantId !== undefined && value !== expectedTenantId) {
    findings.push(
      makeFinding(
        SalesOrderErrorCode.TenantMismatch,
        SalesOrderFindingSeverity.Critical,
        path,
        'Cross-tenant reference mismatch rejected.',
      ),
    );
  }
  return value;
}

function validateCurrency(
  value: unknown,
  path: string,
  findings: SalesOrderValidationFinding[],
): void {
  if (value !== SUPPORTED_COST_CURRENCY) {
    findings.push(
      makeFinding(
        SalesOrderErrorCode.InvalidCurrency,
        SalesOrderFindingSeverity.Error,
        path,
        `Currency must equal supported canonical currency "${SUPPORTED_COST_CURRENCY}" (non-PKR blocked behind P5-OD-13/OD-06).`,
      ),
    );
  }
}

// ---------------------------------------------------------------------------
// 4. AI Governance (`NO_AI`) & Fail-Closed Policy Gates (`P6-OD-01`..`10`)
// ---------------------------------------------------------------------------

/**
 * Verifies `CoreDistribution` AI authority remains `AiAuthorityLevel.None`
 * (`NO_AI`) in both the domain manifest and P6.02 non-claims, and rejects AI actors.
 */
export function validateSalesAiAuthority(
  actorKind?: ActorKind,
): SalesOrderValidationResult<true> {
  const findings: SalesOrderValidationFinding[] = [];
  const manifestLevel = getDomainManifest(DomainId.CoreDistribution).aiGovernance.level;

  if (manifestLevel !== AiAuthorityLevel.None) {
    findings.push(
      makeFinding(
        SalesOrderErrorCode.AiAuthorityForbidden,
        SalesOrderFindingSeverity.Critical,
        'domainManifest.aiGovernance.level',
        'CoreDistribution AI governance parity violation: expected AiAuthorityLevel.None.',
      ),
    );
  }

  if (SALES_ORDER_ARCHITECTURE_NON_CLAIMS.aiAuthorityLevel !== AiAuthorityLevel.None) {
    findings.push(
      makeFinding(
        SalesOrderErrorCode.InvalidNonClaims,
        SalesOrderFindingSeverity.Critical,
        'nonClaims.aiAuthorityLevel',
        'P6.02 nonClaims.aiAuthorityLevel must remain AiAuthorityLevel.None.',
      ),
    );
  }

  if (actorKind === ActorKind.AiAgent) {
    findings.push(
      makeFinding(
        SalesOrderErrorCode.AiAuthorityForbidden,
        SalesOrderFindingSeverity.Critical,
        'actorKind',
        'AI actors are permanently forbidden from P6 sales/order/billing/credit operations (NO_AI).',
      ),
    );
  }

  return buildResult(findings, true);
}

/**
 * Strictly fail-closed policy-gate evaluator for `P6-OD-01`..`P6-OD-10`.
 * Because every decision in `P6_OWNER_DECISION_REGISTER` is currently
 * `UNRESOLVED_POLICY_REQUIRED`, caller-supplied claims (even with
 * `isRatifiedByOwner: true`) are NEVER accepted as approved defaults.
 */
export function evaluateP6PolicyGate(
  decisionId: P6OwnerDecisionId,
  suppliedPolicy?: P6PolicyReference,
): PolicyGateOutcome {
  if (!P6_OD_SET.has(decisionId)) {
    return Object.freeze({
      status: 'UNRESOLVED_POLICY_REQUIRED',
      decisionId,
      reason: 'Unknown P6 owner-decision ID; failing closed.',
    });
  }

  const registerEntry = P6_OWNER_DECISION_REGISTER[decisionId];
  if (registerEntry.status === 'UNRESOLVED_POLICY_REQUIRED') {
    const callerClaimedRatified =
      isPlainObject(suppliedPolicy) &&
      readDataProp(suppliedPolicy as unknown as Record<string, unknown>, 'isRatifiedByOwner') === true;
    return Object.freeze({
      status: 'UNRESOLVED_POLICY_REQUIRED',
      decisionId,
      reason: callerClaimedRatified
        ? `Policy ${decisionId} remains UNRESOLVED_POLICY_REQUIRED in P6_OWNER_DECISION_REGISTER; caller-supplied ratification claim cannot bypass owner sign-off.`
        : `Policy ${decisionId} is UNRESOLVED_POLICY_REQUIRED: ${registerEntry.failClosedBehavior}`,
    });
  }

  // Defensive fallback — unreachable while all register entries are unresolved.
  return Object.freeze({
    status: 'UNRESOLVED_POLICY_REQUIRED',
    decisionId,
    reason: `Policy ${decisionId} lacks verified owner sign-off; failing closed.`,
  });
}

/**
 * Evaluates a list of required P6 policy gates and emits blocking
 * `UNRESOLVED_POLICY_REQUIRED` findings for every unresolved decision.
 */
export function validateP6PolicyGates(
  requiredGates: readonly P6OwnerDecisionId[],
  suppliedPolicies?: readonly P6PolicyReference[],
  fieldPath = 'policyGates',
): SalesOrderValidationResult<true> {
  const findings: SalesOrderValidationFinding[] = [];
  const policyById = new Map<string, P6PolicyReference>();

  if (suppliedPolicies !== undefined) {
    if (!Array.isArray(suppliedPolicies)) {
      findings.push(
        makeFinding(
          SalesOrderErrorCode.MalformedInput,
          SalesOrderFindingSeverity.Error,
          fieldPath,
          'suppliedPolicies must be an array.',
        ),
      );
    } else {
      for (let i = 0; i < suppliedPolicies.length; i += 1) {
        const raw = suppliedPolicies[i];
        const p = `${fieldPath}.supplied[${i}]`;
        scanHostileInput(raw, p, findings);
        if (!isPlainObject(raw)) {
          findings.push(
            makeFinding(
              SalesOrderErrorCode.MalformedInput,
              SalesOrderFindingSeverity.Error,
              p,
              'Policy reference must be a plain object.',
            ),
          );
          continue;
        }
        checkAllowedKeys(raw, POLICY_REF_ALLOWED_KEYS, p, findings);
        const decId = readDataProp(raw, 'decisionId');
        if (typeof decId !== 'string' || !P6_OD_SET.has(decId)) {
          findings.push(
            makeFinding(
              SalesOrderErrorCode.InvalidIdentifier,
              SalesOrderFindingSeverity.Error,
              `${p}.decisionId`,
              'Unknown P6 owner-decision ID in supplied policy reference.',
            ),
          );
          continue;
        }
        policyById.set(decId, raw as unknown as P6PolicyReference);
      }
    }
  }

  const seenGates = new Set<string>();
  for (const gateId of requiredGates) {
    if (seenGates.has(gateId)) {
      continue;
    }
    seenGates.add(gateId);
    const outcome = evaluateP6PolicyGate(gateId, policyById.get(gateId));
    if (outcome.status === 'UNRESOLVED_POLICY_REQUIRED') {
      findings.push(
        makeFinding(
          SalesOrderErrorCode.UnresolvedPolicyRequired,
          SalesOrderFindingSeverity.Error,
          `${fieldPath}.${gateId}`,
          outcome.reason,
          gateId,
        ),
      );
    }
  }

  return buildResult(findings, true);
}

// ---------------------------------------------------------------------------
// 5. Internal Shared Sub-Validators
// ---------------------------------------------------------------------------

function validateIdempotencyInline(
  raw: unknown,
  path: string,
  findings: SalesOrderValidationFinding[],
): void {
  if (!isPlainObject(raw)) {
    findings.push(
      makeFinding(
        SalesOrderErrorCode.MissingRequiredField,
        SalesOrderFindingSeverity.Error,
        path,
        'Idempotency envelope must be a plain object.',
      ),
    );
    return;
  }
  checkAllowedKeys(raw, IDEMPOTENCY_ALLOWED_KEYS, path, findings);
  if (!isSafeId(readDataProp(raw, 'idempotencyKey'))) {
    findings.push(
      makeFinding(
        SalesOrderErrorCode.InvalidIdentifier,
        SalesOrderFindingSeverity.Error,
        `${path}.idempotencyKey`,
        'idempotencyKey must be a valid bounded identifier.',
      ),
    );
  }
  const hash = readDataProp(raw, 'requestHashSha256');
  if (typeof hash !== 'string' || hash.length > MAX_HASH_LENGTH || !SHA256_HEX_PATTERN.test(hash)) {
    findings.push(
      makeFinding(
        SalesOrderErrorCode.InvalidIdentifier,
        SalesOrderFindingSeverity.Error,
        `${path}.requestHashSha256`,
        'requestHashSha256 must be a 64-character hex SHA-256 digest.',
      ),
    );
  }
  const channel = readDataProp(raw, 'originChannel');
  if (typeof channel !== 'string' || !ORIGIN_CHANNEL_SET.has(channel)) {
    findings.push(
      makeFinding(
        SalesOrderErrorCode.MalformedInput,
        SalesOrderFindingSeverity.Error,
        `${path}.originChannel`,
        'Invalid originChannel.',
      ),
    );
  }
  if (!isSafeId(readDataProp(raw, 'originOperationId'))) {
    findings.push(
      makeFinding(
        SalesOrderErrorCode.InvalidIdentifier,
        SalesOrderFindingSeverity.Error,
        `${path}.originOperationId`,
        'originOperationId must be a valid bounded identifier.',
      ),
    );
  }
  if (readDataProp(raw, 'durableStoreVerified') !== false) {
    findings.push(
      makeFinding(
        SalesOrderErrorCode.InvalidNonClaims,
        SalesOrderFindingSeverity.Critical,
        `${path}.durableStoreVerified`,
        'Pure contract idempotency cannot claim durableStoreVerified: true (PRODUCTION_BLOCKER_B).',
      ),
    );
  }
}

function validateAuditOutboxInline(
  raw: unknown,
  path: string,
  findings: SalesOrderValidationFinding[],
): void {
  if (!isPlainObject(raw)) {
    findings.push(
      makeFinding(
        SalesOrderErrorCode.MissingRequiredField,
        SalesOrderFindingSeverity.Error,
        path,
        'auditRef must be a plain object.',
      ),
    );
    return;
  }
  checkAllowedKeys(raw, AUDIT_REF_ALLOWED_KEYS, path, findings);
  if (!isSafeId(readDataProp(raw, 'auditEventId'))) {
    findings.push(makeFinding(SalesOrderErrorCode.InvalidIdentifier, SalesOrderFindingSeverity.Error, `${path}.auditEventId`, 'Invalid auditEventId.'));
  }
  if (!isSafeId(readDataProp(raw, 'outboxEventId'))) {
    findings.push(makeFinding(SalesOrderErrorCode.InvalidIdentifier, SalesOrderFindingSeverity.Error, `${path}.outboxEventId`, 'Invalid outboxEventId.'));
  }
  if (!isSafeId(readDataProp(raw, 'correlationId'))) {
    findings.push(makeFinding(SalesOrderErrorCode.InvalidIdentifier, SalesOrderFindingSeverity.Error, `${path}.correlationId`, 'Invalid correlationId.'));
  }
  const causationId = readDataProp(raw, 'causationId');
  if (causationId !== null && !isSafeId(causationId)) {
    findings.push(makeFinding(SalesOrderErrorCode.InvalidIdentifier, SalesOrderFindingSeverity.Error, `${path}.causationId`, 'causationId must be null or a valid identifier.'));
  }
  if (!isSafeId(readDataProp(raw, 'actorId'))) {
    findings.push(makeFinding(SalesOrderErrorCode.InvalidIdentifier, SalesOrderFindingSeverity.Error, `${path}.actorId`, 'Invalid actorId.'));
  }
  const actorKind = readDataProp(raw, 'actorKind');
  if (typeof actorKind !== 'string' || !ACTOR_KIND_SET.has(actorKind)) {
    findings.push(makeFinding(SalesOrderErrorCode.MalformedInput, SalesOrderFindingSeverity.Error, `${path}.actorKind`, 'Invalid actorKind.'));
  } else if (actorKind === ActorKind.AiAgent) {
    findings.push(makeFinding(SalesOrderErrorCode.AiAuthorityForbidden, SalesOrderFindingSeverity.Critical, `${path}.actorKind`, 'AI actors cannot originate P6 transactional audit events (NO_AI).'));
  }
  if (!isIsoDateTime(readDataProp(raw, 'occurredAtIso'))) {
    findings.push(makeFinding(SalesOrderErrorCode.InvalidTimestamp, SalesOrderFindingSeverity.Error, `${path}.occurredAtIso`, 'occurredAtIso must be an ISO-8601 datetime.'));
  }
  if (readDataProp(raw, 'isPersisted') !== false) {
    findings.push(makeFinding(SalesOrderErrorCode.InvalidNonClaims, SalesOrderFindingSeverity.Critical, `${path}.isPersisted`, 'Pure contract auditRef cannot claim isPersisted: true.'));
  }
}

function validateProvenanceInline(
  raw: unknown,
  path: string,
  findings: SalesOrderValidationFinding[],
): void {
  if (!isPlainObject(raw)) {
    findings.push(makeFinding(SalesOrderErrorCode.InvalidProvenance, SalesOrderFindingSeverity.Error, path, 'provenance must be a plain object.'));
    return;
  }
  checkAllowedKeys(raw, PROVENANCE_ALLOWED_KEYS, path, findings);
  if (!isBoundedNonEmptyText(readDataProp(raw, 'sourceSystem'))) {
    findings.push(makeFinding(SalesOrderErrorCode.InvalidProvenance, SalesOrderFindingSeverity.Error, `${path}.sourceSystem`, 'sourceSystem must be non-empty bounded text.'));
  }
  if (!isSafeId(readDataProp(raw, 'sourceRefId'))) {
    findings.push(makeFinding(SalesOrderErrorCode.InvalidProvenance, SalesOrderFindingSeverity.Error, `${path}.sourceRefId`, 'sourceRefId must be a valid identifier.'));
  }
  if (!isSafeId(readDataProp(raw, 'createdBy'))) {
    findings.push(makeFinding(SalesOrderErrorCode.InvalidProvenance, SalesOrderFindingSeverity.Error, `${path}.createdBy`, 'Invalid createdBy.'));
  }
  if (!isSafeId(readDataProp(raw, 'updatedBy'))) {
    findings.push(makeFinding(SalesOrderErrorCode.InvalidProvenance, SalesOrderFindingSeverity.Error, `${path}.updatedBy`, 'Invalid updatedBy.'));
  }
  const createdAt = readDataProp(raw, 'createdAtIso');
  const updatedAt = readDataProp(raw, 'updatedAtIso');
  if (!isIsoDateTime(createdAt)) {
    findings.push(makeFinding(SalesOrderErrorCode.InvalidTimestamp, SalesOrderFindingSeverity.Error, `${path}.createdAtIso`, 'createdAtIso must be an ISO-8601 datetime.'));
  }
  if (!isIsoDateTime(updatedAt)) {
    findings.push(makeFinding(SalesOrderErrorCode.InvalidTimestamp, SalesOrderFindingSeverity.Error, `${path}.updatedAtIso`, 'updatedAtIso must be an ISO-8601 datetime.'));
  } else if (isIsoDateTime(createdAt) && compareAscii(updatedAt, createdAt) < 0) {
    findings.push(makeFinding(SalesOrderErrorCode.TimestampRegression, SalesOrderFindingSeverity.Error, `${path}.updatedAtIso`, 'updatedAtIso cannot precede createdAtIso.'));
  }
  if (typeof readDataProp(raw, 'isCallerSuppliedUntrusted') !== 'boolean') {
    findings.push(makeFinding(SalesOrderErrorCode.InvalidProvenance, SalesOrderFindingSeverity.Error, `${path}.isCallerSuppliedUntrusted`, 'Must be boolean.'));
  }
  if (readDataProp(raw, 'isPersistedAuditRecord') !== false) {
    findings.push(makeFinding(SalesOrderErrorCode.InvalidNonClaims, SalesOrderFindingSeverity.Critical, `${path}.isPersistedAuditRecord`, 'Pure contract provenance cannot claim isPersistedAuditRecord: true.'));
  }
}

function validateRoundingPolicyInline(
  raw: unknown,
  path: string,
  allowedDecisions: ReadonlySet<string>,
  findings: SalesOrderValidationFinding[],
): void {
  if (!isPlainObject(raw)) {
    findings.push(makeFinding(SalesOrderErrorCode.MissingSnapshot, SalesOrderFindingSeverity.Error, path, 'roundingPolicy must be a plain object.'));
    return;
  }
  checkAllowedKeys(raw, ROUNDING_POLICY_ALLOWED_KEYS, path, findings);
  const mode = readDataProp(raw, 'mode');
  if (typeof mode !== 'string' || !ROUNDING_MODE_SET.has(mode)) {
    findings.push(makeFinding(SalesOrderErrorCode.FinancialInvariantViolation, SalesOrderFindingSeverity.Error, `${path}.mode`, 'Invalid RoundingMode.'));
  }
  const decisionId = readDataProp(raw, 'policyDecisionId');
  if (typeof decisionId !== 'string' || !allowedDecisions.has(decisionId)) {
    findings.push(makeFinding(SalesOrderErrorCode.InvalidIdentifier, SalesOrderFindingSeverity.Error, `${path}.policyDecisionId`, 'Invalid rounding policyDecisionId.'));
  }
  if (readDataProp(raw, 'policyStatus') !== 'UNRESOLVED_POLICY_REQUIRED') {
    findings.push(makeFinding(SalesOrderErrorCode.UnresolvedPolicyRequired, SalesOrderFindingSeverity.Error, `${path}.policyStatus`, 'roundingPolicy.policyStatus must remain UNRESOLVED_POLICY_REQUIRED.'));
  }
}

function validatePriceSnapshotInline(
  raw: unknown,
  expectedTenantId: TenantId | undefined,
  expectedProductId: string | null,
  expectedBaseUnitId: string | null,
  path: string,
  findings: SalesOrderValidationFinding[],
): void {
  if (!isPlainObject(raw)) {
    findings.push(makeFinding(SalesOrderErrorCode.MissingSnapshot, SalesOrderFindingSeverity.Error, path, 'Immutable priceSnapshot is required.'));
    return;
  }
  checkAllowedKeys(raw, PRICE_SNAPSHOT_ALLOWED_KEYS, path, findings);
  if (!isSafeId(readDataProp(raw, 'priceSnapshotId'))) {
    findings.push(makeFinding(SalesOrderErrorCode.InvalidIdentifier, SalesOrderFindingSeverity.Error, `${path}.priceSnapshotId`, 'Invalid priceSnapshotId.'));
  }
  validateTenantMatch(readDataProp(raw, 'tenantId'), expectedTenantId, `${path}.tenantId`, findings);
  const productId = readDataProp(raw, 'productId');
  if (!isSafeId(productId)) {
    findings.push(makeFinding(SalesOrderErrorCode.InvalidIdentifier, SalesOrderFindingSeverity.Error, `${path}.productId`, 'Invalid productId.'));
  } else if (expectedProductId !== null && productId !== expectedProductId) {
    findings.push(makeFinding(SalesOrderErrorCode.ReferenceMismatch, SalesOrderFindingSeverity.Error, `${path}.productId`, 'priceSnapshot.productId does not match line productId.'));
  }
  const baseUnitId = readDataProp(raw, 'baseUnitId');
  if (!isSafeId(baseUnitId)) {
    findings.push(makeFinding(SalesOrderErrorCode.InvalidIdentifier, SalesOrderFindingSeverity.Error, `${path}.baseUnitId`, 'Invalid baseUnitId.'));
  } else if (expectedBaseUnitId !== null && baseUnitId !== expectedBaseUnitId) {
    findings.push(makeFinding(SalesOrderErrorCode.ReferenceMismatch, SalesOrderFindingSeverity.Error, `${path}.baseUnitId`, 'priceSnapshot.baseUnitId does not match line baseUnitId.'));
  }
  const packagingId = readDataProp(raw, 'packagingId');
  const ratio = readDataProp(raw, 'packagingConversionRatio');
  if (packagingId !== null && !isSafeId(packagingId)) {
    findings.push(makeFinding(SalesOrderErrorCode.InvalidIdentifier, SalesOrderFindingSeverity.Error, `${path}.packagingId`, 'Invalid packagingId.'));
  }
  if (ratio !== null && !isValidSerializedRational(ratio)) {
    findings.push(makeFinding(SalesOrderErrorCode.QuantityInvariantViolation, SalesOrderFindingSeverity.Error, `${path}.packagingConversionRatio`, 'packagingConversionRatio must be a valid positive SerializedRational or null.'));
  }
  if (packagingId !== null && ratio === null) {
    findings.push(makeFinding(SalesOrderErrorCode.MissingRequiredField, SalesOrderFindingSeverity.Error, `${path}.packagingConversionRatio`, 'packagingConversionRatio is required when packagingId is specified.'));
  }
  validateCurrency(readDataProp(raw, 'currency'), `${path}.currency`, findings);
  validateNonNegativePaisa(readDataProp(raw, 'unitListPricePaisa'), `${path}.unitListPricePaisa`, findings);
  validateNonNegativePaisa(readDataProp(raw, 'unitNetPricePaisa'), `${path}.unitNetPricePaisa`, findings);
  const termId = readDataProp(raw, 'commercialTermSnapshotId');
  if (termId !== null && !isSafeId(termId)) {
    findings.push(makeFinding(SalesOrderErrorCode.InvalidIdentifier, SalesOrderFindingSeverity.Error, `${path}.commercialTermSnapshotId`, 'Invalid commercialTermSnapshotId.'));
  }
  const overrideRef = readDataProp(raw, 'priceOverrideApprovalRefId');
  if (overrideRef !== null && !isSafeId(overrideRef)) {
    findings.push(makeFinding(SalesOrderErrorCode.InvalidIdentifier, SalesOrderFindingSeverity.Error, `${path}.priceOverrideApprovalRefId`, 'Invalid priceOverrideApprovalRefId.'));
  }
  validateRoundingPolicyInline(readDataProp(raw, 'roundingPolicy'), `${path}.roundingPolicy`, new Set(['P6-OD-03', 'P6-OD-04']), findings);
  if (!isIsoDateTime(readDataProp(raw, 'capturedAtIso'))) {
    findings.push(makeFinding(SalesOrderErrorCode.InvalidTimestamp, SalesOrderFindingSeverity.Error, `${path}.capturedAtIso`, 'capturedAtIso must be an ISO-8601 datetime.'));
  }
  if (readDataProp(raw, 'snapshotPolicyStatus') !== 'UNRESOLVED_POLICY_REQUIRED') {
    findings.push(makeFinding(SalesOrderErrorCode.UnresolvedPolicyRequired, SalesOrderFindingSeverity.Error, `${path}.snapshotPolicyStatus`, 'snapshotPolicyStatus must remain UNRESOLVED_POLICY_REQUIRED.', 'P6-OD-03'));
  }
  if (readDataProp(raw, 'immutableAfterCapture') !== true) {
    findings.push(makeFinding(SalesOrderErrorCode.SnapshotImmutabilityViolation, SalesOrderFindingSeverity.Error, `${path}.immutableAfterCapture`, 'priceSnapshot must preserve immutableAfterCapture: true.'));
  }
}

function validateDiscountSnapshotInline(
  raw: unknown,
  expectedTenantId: TenantId | undefined,
  path: string,
  findings: SalesOrderValidationFinding[],
): bigint | null {
  if (!isPlainObject(raw)) {
    findings.push(makeFinding(SalesOrderErrorCode.MissingSnapshot, SalesOrderFindingSeverity.Error, path, 'Immutable discountSnapshot is required.'));
    return null;
  }
  checkAllowedKeys(raw, DISCOUNT_SNAPSHOT_ALLOWED_KEYS, path, findings);
  if (!isSafeId(readDataProp(raw, 'discountSnapshotId'))) {
    findings.push(makeFinding(SalesOrderErrorCode.InvalidIdentifier, SalesOrderFindingSeverity.Error, `${path}.discountSnapshotId`, 'Invalid discountSnapshotId.'));
  }
  validateTenantMatch(readDataProp(raw, 'tenantId'), expectedTenantId, `${path}.tenantId`, findings);
  validateCurrency(readDataProp(raw, 'currency'), `${path}.currency`, findings);
  const lineDiscount = validateNonNegativePaisa(readDataProp(raw, 'lineDiscountPaisa'), `${path}.lineDiscountPaisa`, findings);
  const schemeRefId = readDataProp(raw, 'schemeRefId');
  if (schemeRefId !== null && !isSafeId(schemeRefId)) {
    findings.push(makeFinding(SalesOrderErrorCode.InvalidIdentifier, SalesOrderFindingSeverity.Error, `${path}.schemeRefId`, 'Invalid schemeRefId.'));
  }
  if (readDataProp(raw, 'stackingRuleStatus') !== 'UNRESOLVED_POLICY_REQUIRED') {
    findings.push(makeFinding(SalesOrderErrorCode.UnresolvedPolicyRequired, SalesOrderFindingSeverity.Error, `${path}.stackingRuleStatus`, 'stackingRuleStatus must remain UNRESOLVED_POLICY_REQUIRED.', 'P6-OD-03'));
  }
  const approvalRefId = readDataProp(raw, 'approvalRefId');
  if (approvalRefId !== null && !isSafeId(approvalRefId)) {
    findings.push(makeFinding(SalesOrderErrorCode.InvalidIdentifier, SalesOrderFindingSeverity.Error, `${path}.approvalRefId`, 'Invalid approvalRefId.'));
  }
  if (!isIsoDateTime(readDataProp(raw, 'capturedAtIso'))) {
    findings.push(makeFinding(SalesOrderErrorCode.InvalidTimestamp, SalesOrderFindingSeverity.Error, `${path}.capturedAtIso`, 'capturedAtIso must be an ISO-8601 datetime.'));
  }
  if (readDataProp(raw, 'immutableAfterCapture') !== true) {
    findings.push(makeFinding(SalesOrderErrorCode.SnapshotImmutabilityViolation, SalesOrderFindingSeverity.Error, `${path}.immutableAfterCapture`, 'discountSnapshot must preserve immutableAfterCapture: true.'));
  }
  return lineDiscount;
}

function validateTaxSnapshotInline(
  raw: unknown,
  expectedTenantId: TenantId | undefined,
  path: string,
  findings: SalesOrderValidationFinding[],
): { readonly present: boolean; readonly taxAmount: bigint | null } {
  if (!isPlainObject(raw)) {
    findings.push(makeFinding(SalesOrderErrorCode.MissingSnapshot, SalesOrderFindingSeverity.Error, path, 'Immutable taxSnapshot is required.'));
    return { present: false, taxAmount: null };
  }
  checkAllowedKeys(raw, TAX_SNAPSHOT_ALLOWED_KEYS, path, findings);
  if (!isSafeId(readDataProp(raw, 'taxSnapshotId'))) {
    findings.push(makeFinding(SalesOrderErrorCode.InvalidIdentifier, SalesOrderFindingSeverity.Error, `${path}.taxSnapshotId`, 'Invalid taxSnapshotId.'));
  }
  validateTenantMatch(readDataProp(raw, 'tenantId'), expectedTenantId, `${path}.tenantId`, findings);
  validateCurrency(readDataProp(raw, 'currency'), `${path}.currency`, findings);
  const rawTax = readDataProp(raw, 'taxAmountPaisa');
  let taxAmount: bigint | null = null;
  if (rawTax !== null) {
    taxAmount = validateNonNegativePaisa(rawTax, `${path}.taxAmountPaisa`, findings);
  }
  if (readDataProp(raw, 'taxTreatmentStatus') !== 'UNRESOLVED_POLICY_REQUIRED') {
    findings.push(makeFinding(SalesOrderErrorCode.UnresolvedPolicyRequired, SalesOrderFindingSeverity.Error, `${path}.taxTreatmentStatus`, 'taxTreatmentStatus must remain UNRESOLVED_POLICY_REQUIRED.', 'P6-OD-04'));
  }
  if (readDataProp(raw, 'fbrFilingStatus') !== 'NOT_APPLICABLE_UNVERIFIED') {
    findings.push(makeFinding(SalesOrderErrorCode.InvalidNonClaims, SalesOrderFindingSeverity.Error, `${path}.fbrFilingStatus`, 'fbrFilingStatus must remain NOT_APPLICABLE_UNVERIFIED until P6-OD-04 is ratified.', 'P6-OD-04'));
  }
  validateRoundingPolicyInline(readDataProp(raw, 'roundingPolicy'), `${path}.roundingPolicy`, new Set(['P6-OD-03', 'P6-OD-04']), findings);
  if (!isIsoDateTime(readDataProp(raw, 'capturedAtIso'))) {
    findings.push(makeFinding(SalesOrderErrorCode.InvalidTimestamp, SalesOrderFindingSeverity.Error, `${path}.capturedAtIso`, 'capturedAtIso must be an ISO-8601 datetime.'));
  }
  if (readDataProp(raw, 'immutableAfterCapture') !== true) {
    findings.push(makeFinding(SalesOrderErrorCode.SnapshotImmutabilityViolation, SalesOrderFindingSeverity.Error, `${path}.immutableAfterCapture`, 'taxSnapshot must preserve immutableAfterCapture: true.'));
  }
  return { present: true, taxAmount };
}

function validateWarehouseAccessGrantInline(
  raw: unknown,
  expectedTenantId: TenantId | undefined,
  requiredWarehouseId: string | null,
  requireExplicitGrant: boolean,
  path: string,
  findings: SalesOrderValidationFinding[],
): void {
  if (raw === null || raw === undefined) {
    if (requireExplicitGrant) {
      findings.push(
        makeFinding(
          SalesOrderErrorCode.WarehouseAccessDenied,
          SalesOrderFindingSeverity.Error,
          path,
          'Explicit server-verified WarehouseAccessGrant is required (MW-GAP-10 fail-closed).',
        ),
      );
    }
    return;
  }
  if (!isPlainObject(raw)) {
    findings.push(makeFinding(SalesOrderErrorCode.WarehouseAccessDenied, SalesOrderFindingSeverity.Error, path, 'WarehouseAccessGrant must be a plain object.'));
    return;
  }
  checkAllowedKeys(raw, WAREHOUSE_GRANT_UNAVAILABLE_KEYS, path, findings);
  validateTenantMatch(readDataProp(raw, 'tenantId'), expectedTenantId, `${path}.tenantId`, findings);
  if (readDataProp(raw, 'isPersisted') !== false) {
    findings.push(makeFinding(SalesOrderErrorCode.InvalidNonClaims, SalesOrderFindingSeverity.Critical, `${path}.isPersisted`, 'WarehouseAccessGrant cannot claim isPersisted: true.'));
  }
  if (readDataProp(raw, 'grantsWarehouseAccessByDefault') !== false) {
    findings.push(makeFinding(SalesOrderErrorCode.WarehouseAccessDenied, SalesOrderFindingSeverity.Critical, `${path}.grantsWarehouseAccessByDefault`, 'WarehouseAccessGrant cannot grant access by default.'));
  }

  const status = readDataProp(raw, 'status');
  const source = readDataProp(raw, 'source');
  const allowed = readDataProp(raw, 'allowedWarehouseIds');
  if (status === 'unavailable') {
    if (source !== 'unconfigured' || !Array.isArray(allowed) || allowed.length !== 0) {
      findings.push(makeFinding(SalesOrderErrorCode.WarehouseAccessDenied, SalesOrderFindingSeverity.Error, path, 'Malformed unavailable WarehouseAccessGrant.'));
    }
    if (requireExplicitGrant) {
      findings.push(makeFinding(SalesOrderErrorCode.WarehouseAccessDenied, SalesOrderFindingSeverity.Error, path, 'Unavailable WarehouseAccessGrant cannot authorize warehouse mutation (MW-GAP-10 fail-closed).'));
    }
    return;
  }
  if (status === 'explicit_allowlist') {
    if (source !== 'server_verified_allowlist' || !Array.isArray(allowed)) {
      findings.push(makeFinding(SalesOrderErrorCode.WarehouseAccessDenied, SalesOrderFindingSeverity.Error, path, 'Malformed explicit_allowlist WarehouseAccessGrant.'));
      return;
    }
    if (requireExplicitGrant && requiredWarehouseId !== null && !allowed.includes(requiredWarehouseId)) {
      findings.push(makeFinding(SalesOrderErrorCode.WarehouseAccessDenied, SalesOrderFindingSeverity.Error, `${path}.allowedWarehouseIds`, 'Target warehouse is not in the caller explicit allowlist.'));
    }
    return;
  }
  findings.push(makeFinding(SalesOrderErrorCode.WarehouseAccessDenied, SalesOrderFindingSeverity.Error, `${path}.status`, 'Unsupported WarehouseAccessGrant status.'));
}

function validateApprovalRefInline(
  raw: unknown,
  expectedTenantId: TenantId | undefined,
  path: string,
  findings: SalesOrderValidationFinding[],
  options?: {
    readonly requiredSubjectType?: SalesApprovalSubjectType;
    readonly requiredSubjectId?: string;
    readonly requireApprovedStatus?: boolean;
    readonly requireSegregationOfDuties?: boolean;
    readonly referenceTimeIso?: string;
  },
): SalesApprovalEvidenceRef | null {
  if (!isPlainObject(raw)) {
    findings.push(makeFinding(SalesOrderErrorCode.InvalidApprovalEvidence, SalesOrderFindingSeverity.Error, path, 'Approval evidence reference must be a plain object.'));
    return null;
  }
  checkAllowedKeys(raw, APPROVAL_REF_ALLOWED_KEYS, path, findings);
  if (!isSafeId(readDataProp(raw, 'approvalRefId'))) {
    findings.push(makeFinding(SalesOrderErrorCode.InvalidApprovalEvidence, SalesOrderFindingSeverity.Error, `${path}.approvalRefId`, 'Invalid approvalRefId.'));
  }
  const tenantId = validateTenantMatch(readDataProp(raw, 'tenantId'), expectedTenantId, `${path}.tenantId`, findings);
  const subjectType = readDataProp(raw, 'subjectType');
  if (typeof subjectType !== 'string' || !APPROVAL_SUBJECT_TYPE_SET.has(subjectType)) {
    findings.push(makeFinding(SalesOrderErrorCode.InvalidApprovalEvidence, SalesOrderFindingSeverity.Error, `${path}.subjectType`, 'Unsupported SalesApprovalSubjectType.'));
  } else if (options?.requiredSubjectType && subjectType !== options.requiredSubjectType) {
    findings.push(makeFinding(SalesOrderErrorCode.InvalidApprovalEvidence, SalesOrderFindingSeverity.Error, `${path}.subjectType`, `Expected approval subjectType "${options.requiredSubjectType}".`));
  }
  const subjectId = readDataProp(raw, 'subjectId');
  if (!isSafeId(subjectId)) {
    findings.push(makeFinding(SalesOrderErrorCode.InvalidApprovalEvidence, SalesOrderFindingSeverity.Error, `${path}.subjectId`, 'Invalid subjectId.'));
  } else if (options?.requiredSubjectId && subjectId !== options.requiredSubjectId) {
    findings.push(makeFinding(SalesOrderErrorCode.ReferenceMismatch, SalesOrderFindingSeverity.Error, `${path}.subjectId`, 'Approval subjectId does not match target entity.'));
  }
  const status = readDataProp(raw, 'status');
  if (typeof status !== 'string' || !APPROVAL_STATUS_SET.has(status)) {
    findings.push(makeFinding(SalesOrderErrorCode.InvalidApprovalEvidence, SalesOrderFindingSeverity.Error, `${path}.status`, 'Invalid approval status.'));
  } else if (options?.requireApprovedStatus && status !== 'approved') {
    findings.push(makeFinding(SalesOrderErrorCode.InvalidApprovalEvidence, SalesOrderFindingSeverity.Error, `${path}.status`, 'Approval evidence status must be "approved".'));
  }
  const approverKind = readDataProp(raw, 'approvedByActorKind');
  if (approverKind === ActorKind.AiAgent) {
    findings.push(makeFinding(SalesOrderErrorCode.AiAuthorityForbidden, SalesOrderFindingSeverity.Critical, `${path}.approvedByActorKind`, 'AI actors cannot issue P6 approvals (NO_AI).'));
  } else if (approverKind !== ActorKind.HumanUser && approverKind !== ActorKind.ServiceAccount) {
    findings.push(makeFinding(SalesOrderErrorCode.InvalidApprovalEvidence, SalesOrderFindingSeverity.Error, `${path}.approvedByActorKind`, 'Invalid approvedByActorKind.'));
  }
  const approverId = readDataProp(raw, 'approvedByActorId');
  const submitterId = readDataProp(raw, 'submittedByActorId');
  if (!isSafeId(approverId)) {
    findings.push(makeFinding(SalesOrderErrorCode.InvalidApprovalEvidence, SalesOrderFindingSeverity.Error, `${path}.approvedByActorId`, 'Invalid approvedByActorId.'));
  }
  if (!isSafeId(submitterId)) {
    findings.push(makeFinding(SalesOrderErrorCode.InvalidApprovalEvidence, SalesOrderFindingSeverity.Error, `${path}.submittedByActorId`, 'Invalid submittedByActorId.'));
  }
  if (
    options?.requireSegregationOfDuties &&
    typeof approverId === 'string' &&
    typeof submitterId === 'string' &&
    approverId === submitterId
  ) {
    findings.push(makeFinding(SalesOrderErrorCode.SegregationOfDutiesViolation, SalesOrderFindingSeverity.Error, `${path}.approvedByActorId`, 'Approver must differ from submitter (SoD).'));
  }
  const expiresAtIso = readDataProp(raw, 'expiresAtIso');
  if (expiresAtIso !== null) {
    if (!isIsoDateTime(expiresAtIso)) {
      findings.push(makeFinding(SalesOrderErrorCode.InvalidTimestamp, SalesOrderFindingSeverity.Error, `${path}.expiresAtIso`, 'expiresAtIso must be null or ISO-8601 datetime.'));
    } else if (
      options?.referenceTimeIso &&
      isIsoDateTime(options.referenceTimeIso) &&
      compareAscii(expiresAtIso, options.referenceTimeIso) < 0
    ) {
      findings.push(makeFinding(SalesOrderErrorCode.ApprovalExpired, SalesOrderFindingSeverity.Error, `${path}.expiresAtIso`, 'Approval evidence has expired.'));
    }
  }

  // Reuse canonical P5 PartyApprovalEvidenceRecord validator (no duplicate approval authority)
  const innerEvidence = readDataProp(raw, 'partyApprovalEvidence');
  const targetTenant = (expectedTenantId ?? tenantId) as TenantId | null;
  if (!targetTenant) {
    findings.push(makeFinding(SalesOrderErrorCode.InvalidApprovalEvidence, SalesOrderFindingSeverity.Error, `${path}.partyApprovalEvidence`, 'Cannot validate inner partyApprovalEvidence without a valid tenantId.'));
  } else {
    const innerResult = validatePartyApprovalEvidence(innerEvidence, targetTenant, options?.referenceTimeIso);
    if (!innerResult.valid) {
      findings.push(
        makeFinding(
          SalesOrderErrorCode.InvalidApprovalEvidence,
          SalesOrderFindingSeverity.Error,
          `${path}.partyApprovalEvidence`,
          `Inner P5 approval evidence failed validation (${innerResult.findings.map((f) => f.code).join(', ')}).`,
        ),
      );
    }
  }

  return raw as unknown as SalesApprovalEvidenceRef;
}

function validateApprovalRefArray(
  raw: unknown,
  expectedTenantId: TenantId | undefined,
  path: string,
  findings: SalesOrderValidationFinding[],
  referenceTimeIso?: string,
): SalesApprovalEvidenceRef[] {
  if (!Array.isArray(raw)) {
    findings.push(makeFinding(SalesOrderErrorCode.MalformedInput, SalesOrderFindingSeverity.Error, path, 'approvalRefs must be an array.'));
    return [];
  }
  const seen = new Set<string>();
  const collected: SalesApprovalEvidenceRef[] = [];
  for (let i = 0; i < raw.length; i += 1) {
    const p = `${path}[${i}]`;
    const ref = validateApprovalRefInline(raw[i], expectedTenantId, p, findings, { referenceTimeIso });
    if (ref && isSafeId(readDataProp(raw[i] as Record<string, unknown>, 'approvalRefId'))) {
      const id = readDataProp(raw[i] as Record<string, unknown>, 'approvalRefId') as string;
      if (seen.has(id)) {
        findings.push(makeFinding(SalesOrderErrorCode.DuplicateReference, SalesOrderFindingSeverity.Error, `${p}.approvalRefId`, `Duplicate approvalRefId "${id}".`));
      } else {
        seen.add(id);
      }
      collected.push(ref);
    }
  }
  return collected;
}

function validatePrincipalAndContext(
  principal: AuthPrincipal,
  tenantContext: TenantContext,
  targetTenantId: TenantId,
  requiredPermission: PermissionCode,
  findings: SalesOrderValidationFinding[],
): void {
  const aiResult = validateSalesAiAuthority(principal.actorKind);
  findings.push(...aiResult.findings);

  if (tenantContext.source !== 'auth_token') {
    findings.push(
      makeFinding(
        SalesOrderErrorCode.TenantContextUnverified,
        SalesOrderFindingSeverity.Critical,
        'tenantContext.source',
        'Untrusted tenant context rejected (header_unverified fails closed).',
      ),
    );
  }
  if (tenantContext.tenantId !== targetTenantId || principal.tenantId !== targetTenantId) {
    findings.push(
      makeFinding(
        SalesOrderErrorCode.TenantMismatch,
        SalesOrderFindingSeverity.Critical,
        'tenantId',
        'Principal or tenantContext tenant does not match target tenant.',
      ),
    );
  }

  if (principal.actorKind === ActorKind.AiAgent) {
    return;
  }

  const guard = evaluateGovernanceGuard({
    principal,
    targetTenantId,
    requiredPermission,
    isStateMutating: true,
  });
  if (!guard.allowed) {
    findings.push(
      makeFinding(
        principal.tenantId !== targetTenantId
          ? SalesOrderErrorCode.TenantMismatch
          : SalesOrderErrorCode.PermissionDenied,
        SalesOrderFindingSeverity.Error,
        'principal.permissions',
        guard.reason,
        'P6-OD-09',
      ),
    );
  }
}

// ---------------------------------------------------------------------------
// 6. Public Standalone Validators (Snapshots, Approvals, Envelopes)
// ---------------------------------------------------------------------------

export function validateSalesIdempotencyEnvelope(
  input: unknown,
): SalesOrderValidationResult<SalesIdempotencyEnvelope> {
  const findings: SalesOrderValidationFinding[] = [];
  scanHostileInput(input, 'idempotency', findings);
  if (hasCriticalFinding(findings)) {
    return buildResult<SalesIdempotencyEnvelope>(findings, null);
  }
  validateIdempotencyInline(input, 'idempotency', findings);
  return buildResult(findings, input as SalesIdempotencyEnvelope);
}

export function validateSalesAuditOutboxRef(
  input: unknown,
): SalesOrderValidationResult<SalesAuditOutboxRef> {
  const findings: SalesOrderValidationFinding[] = [];
  scanHostileInput(input, 'auditRef', findings);
  if (hasCriticalFinding(findings)) {
    return buildResult<SalesAuditOutboxRef>(findings, null);
  }
  validateAuditOutboxInline(input, 'auditRef', findings);
  return buildResult(findings, input as SalesAuditOutboxRef);
}

export function validateSalesPriceSnapshot(
  input: unknown,
  expectedTenantId: TenantId,
  expectedProductId?: string,
  expectedBaseUnitId?: string,
): SalesOrderValidationResult<SalesPriceSnapshot> {
  const findings: SalesOrderValidationFinding[] = [];
  scanHostileInput(input, 'priceSnapshot', findings);
  if (hasCriticalFinding(findings)) {
    return buildResult<SalesPriceSnapshot>(findings, null);
  }
  validatePriceSnapshotInline(
    input,
    expectedTenantId,
    expectedProductId ?? null,
    expectedBaseUnitId ?? null,
    'priceSnapshot',
    findings,
  );
  return buildResult(findings, input as SalesPriceSnapshot);
}

export function validateSalesDiscountSnapshot(
  input: unknown,
  expectedTenantId: TenantId,
): SalesOrderValidationResult<SalesDiscountSnapshot> {
  const findings: SalesOrderValidationFinding[] = [];
  scanHostileInput(input, 'discountSnapshot', findings);
  if (hasCriticalFinding(findings)) {
    return buildResult<SalesDiscountSnapshot>(findings, null);
  }
  validateDiscountSnapshotInline(input, expectedTenantId, 'discountSnapshot', findings);
  return buildResult(findings, input as SalesDiscountSnapshot);
}

export function validateSalesTaxSnapshot(
  input: unknown,
  expectedTenantId: TenantId,
): SalesOrderValidationResult<SalesTaxSnapshot> {
  const findings: SalesOrderValidationFinding[] = [];
  scanHostileInput(input, 'taxSnapshot', findings);
  if (hasCriticalFinding(findings)) {
    return buildResult<SalesTaxSnapshot>(findings, null);
  }
  validateTaxSnapshotInline(input, expectedTenantId, 'taxSnapshot', findings);
  return buildResult(findings, input as SalesTaxSnapshot);
}

export function validateSalesApprovalEvidenceRef(
  input: unknown,
  expectedTenantId: TenantId,
  options?: {
    readonly requiredSubjectType?: SalesApprovalSubjectType;
    readonly requiredSubjectId?: string;
    readonly requireApprovedStatus?: boolean;
    readonly requireSegregationOfDuties?: boolean;
    readonly referenceTimeIso?: string;
  },
): SalesOrderValidationResult<SalesApprovalEvidenceRef> {
  const findings: SalesOrderValidationFinding[] = [];
  scanHostileInput(input, 'approvalRef', findings);
  if (hasCriticalFinding(findings)) {
    return buildResult<SalesApprovalEvidenceRef>(findings, null);
  }
  validateApprovalRefInline(input, expectedTenantId, 'approvalRef', findings, options);
  return buildResult(findings, input as SalesApprovalEvidenceRef);
}

// ---------------------------------------------------------------------------
// 7. Entity Invariant Validators (All 8 Canonical P6.02 Entities)
// ---------------------------------------------------------------------------

export interface EntityValidationOptions {
  readonly expectedTenantId?: TenantId;
  readonly referenceTimeIso?: string;
}

/**
 * 1 & 2. Validates `SalesOrderRecord` and all owned `SalesOrderLineRecord` rows.
 */
export function validateSalesOrderRecord(
  input: unknown,
  options?: EntityValidationOptions,
): SalesOrderValidationResult<SalesOrderRecord> {
  const findings: SalesOrderValidationFinding[] = [];
  scanHostileInput(input, 'salesOrder', findings);
  if (hasCriticalFinding(findings)) {
    return buildResult<SalesOrderRecord>(findings, null);
  }
  if (!isPlainObject(input)) {
    findings.push(makeFinding(SalesOrderErrorCode.MalformedInput, SalesOrderFindingSeverity.Error, 'salesOrder', 'SalesOrder must be a plain object.'));
    return buildResult<SalesOrderRecord>(findings, null);
  }
  checkAllowedKeys(input, SALES_ORDER_ALLOWED_KEYS, 'salesOrder', findings);

  const salesOrderId = readDataProp(input, 'salesOrderId');
  if (!isSafeId(salesOrderId)) {
    findings.push(makeFinding(SalesOrderErrorCode.InvalidIdentifier, SalesOrderFindingSeverity.Error, 'salesOrder.salesOrderId', 'Invalid salesOrderId (reuses P3.5 OrderReferenceId).'));
  }
  const tenantId = validateTenantMatch(readDataProp(input, 'tenantId'), options?.expectedTenantId, 'salesOrder.tenantId', findings);
  const orderNumber = readDataProp(input, 'orderNumber');
  if (orderNumber !== null && !isSafeId(orderNumber)) {
    findings.push(makeFinding(SalesOrderErrorCode.InvalidIdentifier, SalesOrderFindingSeverity.Error, 'salesOrder.orderNumber', 'orderNumber must be null or valid identifier.'));
  }
  const channel = readDataProp(input, 'channel');
  if (typeof channel !== 'string' || !ORDER_CHANNEL_SET.has(channel)) {
    findings.push(makeFinding(SalesOrderErrorCode.MalformedInput, SalesOrderFindingSeverity.Error, 'salesOrder.channel', 'Invalid SalesOrder channel.'));
  }

  for (const idField of ['partyId', 'customerId', 'customerRelationshipId', 'fulfilmentWarehouseId'] as const) {
    if (!isSafeId(readDataProp(input, idField))) {
      findings.push(makeFinding(SalesOrderErrorCode.InvalidIdentifier, SalesOrderFindingSeverity.Error, `salesOrder.${idField}`, `Invalid ${idField}.`));
    }
  }
  const deliveryOutletId = readDataProp(input, 'deliveryOutletId');
  if (deliveryOutletId !== null && !isSafeId(deliveryOutletId)) {
    findings.push(makeFinding(SalesOrderErrorCode.InvalidIdentifier, SalesOrderFindingSeverity.Error, 'salesOrder.deliveryOutletId', 'deliveryOutletId must be null or valid identifier.'));
  }
  const custStatus = readDataProp(input, 'customerLifecycleSnapshot');
  if (typeof custStatus !== 'string' || !CUSTOMER_LIFECYCLE_SET.has(custStatus)) {
    findings.push(makeFinding(SalesOrderErrorCode.InvalidLifecycleState, SalesOrderFindingSeverity.Error, 'salesOrder.customerLifecycleSnapshot', 'Invalid customerLifecycleSnapshot.'));
  }
  const partyStatus = readDataProp(input, 'partyLifecycleSnapshot');
  if (typeof partyStatus !== 'string' || !PARTY_LIFECYCLE_SET.has(partyStatus)) {
    findings.push(makeFinding(SalesOrderErrorCode.InvalidLifecycleState, SalesOrderFindingSeverity.Error, 'salesOrder.partyLifecycleSnapshot', 'Invalid partyLifecycleSnapshot.'));
  }

  const status = readDataProp(input, 'status');
  if (typeof status !== 'string' || !SALES_ORDER_STATUS_SET.has(status as SalesOrderStatus)) {
    findings.push(makeFinding(SalesOrderErrorCode.InvalidLifecycleState, SalesOrderFindingSeverity.Error, 'salesOrder.status', 'Invalid SalesOrderStatus.'));
  }
  if (!isPositiveInt(readDataProp(input, 'version'))) {
    findings.push(makeFinding(SalesOrderErrorCode.InvalidVersion, SalesOrderFindingSeverity.Error, 'salesOrder.version', 'version must be a positive safe integer >= 1.'));
  }
  validateCurrency(readDataProp(input, 'currency'), 'salesOrder.currency', findings);

  const warehouseId = isSafeId(readDataProp(input, 'fulfilmentWarehouseId'))
    ? (readDataProp(input, 'fulfilmentWarehouseId') as string)
    : null;
  validateWarehouseAccessGrantInline(
    readDataProp(input, 'warehouseAccessGrantRef'),
    (options?.expectedTenantId ?? tenantId) as TenantId | undefined,
    warehouseId,
    status === 'confirmed' || status === 'partially_fulfilled' || status === 'fulfilled',
    'salesOrder.warehouseAccessGrantRef',
    findings,
  );

  const grossSubtotal = validateNonNegativePaisa(readDataProp(input, 'grossSubtotalPaisa'), 'salesOrder.grossSubtotalPaisa', findings);
  const totalDiscount = validateNonNegativePaisa(readDataProp(input, 'totalDiscountPaisa'), 'salesOrder.totalDiscountPaisa', findings);
  const netBeforeTax = validateNonNegativePaisa(readDataProp(input, 'netBeforeTaxPaisa'), 'salesOrder.netBeforeTaxPaisa', findings);
  const rawTotalTax = readDataProp(input, 'totalTaxPaisa');
  const rawGrandTotal = readDataProp(input, 'grandTotalPaisa');
  const totalTax = rawTotalTax === null ? null : validateNonNegativePaisa(rawTotalTax, 'salesOrder.totalTaxPaisa', findings);
  const grandTotal = rawGrandTotal === null ? null : validateNonNegativePaisa(rawGrandTotal, 'salesOrder.grandTotalPaisa', findings);

  if (grossSubtotal !== null && totalDiscount !== null && netBeforeTax !== null) {
    if (totalDiscount > grossSubtotal || netBeforeTax !== grossSubtotal - totalDiscount) {
      findings.push(makeFinding(SalesOrderErrorCode.FinancialInvariantViolation, SalesOrderFindingSeverity.Error, 'salesOrder.netBeforeTaxPaisa', 'Header netBeforeTaxPaisa must equal grossSubtotalPaisa - totalDiscountPaisa.'));
    }
  }
  if (totalTax === null && grandTotal !== null) {
    findings.push(makeFinding(SalesOrderErrorCode.FinancialInvariantViolation, SalesOrderFindingSeverity.Error, 'salesOrder.grandTotalPaisa', 'grandTotalPaisa must be null when totalTaxPaisa is null (P6-OD-04 unresolved).', 'P6-OD-04'));
  }
  if (totalTax !== null && netBeforeTax !== null) {
    if (grandTotal === null || grandTotal !== netBeforeTax + totalTax) {
      findings.push(makeFinding(SalesOrderErrorCode.FinancialInvariantViolation, SalesOrderFindingSeverity.Error, 'salesOrder.grandTotalPaisa', 'grandTotalPaisa must equal netBeforeTaxPaisa + totalTaxPaisa.'));
    }
  }

  const creditCheckStatus = readDataProp(input, 'creditCheckStatus');
  if (typeof creditCheckStatus !== 'string' || !CREDIT_CHECK_STATUS_SET.has(creditCheckStatus)) {
    findings.push(makeFinding(SalesOrderErrorCode.MalformedInput, SalesOrderFindingSeverity.Error, 'salesOrder.creditCheckStatus', 'Invalid creditCheckStatus.'));
  }

  // Validate lines
  const lines = readDataProp(input, 'lines');
  if (!Array.isArray(lines)) {
    findings.push(makeFinding(SalesOrderErrorCode.MalformedInput, SalesOrderFindingSeverity.Error, 'salesOrder.lines', 'lines must be an array.'));
  } else if (lines.length === 0) {
    findings.push(makeFinding(SalesOrderErrorCode.MissingRequiredField, SalesOrderFindingSeverity.Error, 'salesOrder.lines', 'SalesOrder must contain at least one line.'));
  } else if (lines.length > MAX_SALES_ORDER_LINES) {
    findings.push(makeFinding(SalesOrderErrorCode.CollectionLimitExceeded, SalesOrderFindingSeverity.Error, 'salesOrder.lines', `lines exceeds MAX_SALES_ORDER_LINES (${MAX_SALES_ORDER_LINES}).`));
  } else {
    const seenLineIds = new Set<string>();
    const seenLineNumbers = new Set<number>();
    const seenReservationIds = new Set<string>();
    let sumGross = 0n;
    let sumDiscount = 0n;
    let sumNet = 0n;
    let sumTax = 0n;
    let anyNullTax = false;
    let totalsValid = true;
    const targetTenant = (options?.expectedTenantId ?? tenantId) as TenantId | undefined;

    for (let i = 0; i < lines.length; i += 1) {
      const lp = `salesOrder.lines[${i}]`;
      const line = lines[i];
      if (!isPlainObject(line)) {
        findings.push(makeFinding(SalesOrderErrorCode.MalformedInput, SalesOrderFindingSeverity.Error, lp, 'SalesOrderLine must be a plain object.'));
        totalsValid = false;
        continue;
      }
      checkAllowedKeys(line, SALES_ORDER_LINE_ALLOWED_KEYS, lp, findings);

      const lineId = readDataProp(line, 'salesOrderLineId');
      if (!isSafeId(lineId)) {
        findings.push(makeFinding(SalesOrderErrorCode.InvalidIdentifier, SalesOrderFindingSeverity.Error, `${lp}.salesOrderLineId`, 'Invalid salesOrderLineId.'));
      } else if (seenLineIds.has(lineId)) {
        findings.push(makeFinding(SalesOrderErrorCode.DuplicateReference, SalesOrderFindingSeverity.Error, `${lp}.salesOrderLineId`, `Duplicate salesOrderLineId "${lineId}".`));
      } else {
        seenLineIds.add(lineId);
      }
      if (isSafeId(salesOrderId) && readDataProp(line, 'salesOrderId') !== salesOrderId) {
        findings.push(makeFinding(SalesOrderErrorCode.ReferenceMismatch, SalesOrderFindingSeverity.Error, `${lp}.salesOrderId`, 'Line salesOrderId does not match parent order.'));
      }
      validateTenantMatch(readDataProp(line, 'tenantId'), targetTenant, `${lp}.tenantId`, findings);

      const lineNumber = readDataProp(line, 'lineNumber');
      if (!isPositiveInt(lineNumber)) {
        findings.push(makeFinding(SalesOrderErrorCode.MalformedInput, SalesOrderFindingSeverity.Error, `${lp}.lineNumber`, 'lineNumber must be a positive safe integer.'));
      } else if (seenLineNumbers.has(lineNumber)) {
        findings.push(makeFinding(SalesOrderErrorCode.DuplicateReference, SalesOrderFindingSeverity.Error, `${lp}.lineNumber`, `Duplicate lineNumber ${lineNumber}.`));
      } else {
        seenLineNumbers.add(lineNumber);
      }

      const productId = readDataProp(line, 'productId');
      const baseUnitId = readDataProp(line, 'baseUnitId');
      if (!isSafeId(productId)) {
        findings.push(makeFinding(SalesOrderErrorCode.InvalidIdentifier, SalesOrderFindingSeverity.Error, `${lp}.productId`, 'Invalid productId.'));
      }
      if (!isSafeId(baseUnitId)) {
        findings.push(makeFinding(SalesOrderErrorCode.InvalidIdentifier, SalesOrderFindingSeverity.Error, `${lp}.baseUnitId`, 'Invalid baseUnitId.'));
      }
      const orderedPkg = readDataProp(line, 'orderedPackagingId');
      if (orderedPkg !== null && !isSafeId(orderedPkg)) {
        findings.push(makeFinding(SalesOrderErrorCode.InvalidIdentifier, SalesOrderFindingSeverity.Error, `${lp}.orderedPackagingId`, 'Invalid orderedPackagingId.'));
      }

      // Exact BigInt quantity invariants
      const orderedQty = validatePositiveQuantity(readDataProp(line, 'orderedQty'), `${lp}.orderedQty`, findings);
      const reservedQty = validateNonNegativeQuantity(readDataProp(line, 'reservedQty'), `${lp}.reservedQty`, findings);
      const dispatchedQty = validateNonNegativeQuantity(readDataProp(line, 'dispatchedQty'), `${lp}.dispatchedQty`, findings);
      const cancelledQty = validateNonNegativeQuantity(readDataProp(line, 'cancelledQty'), `${lp}.cancelledQty`, findings);
      if (orderedQty !== null && reservedQty !== null && dispatchedQty !== null && cancelledQty !== null) {
        if (dispatchedQty + cancelledQty > orderedQty) {
          findings.push(makeFinding(SalesOrderErrorCode.QuantityInvariantViolation, SalesOrderFindingSeverity.Error, lp, 'dispatchedQty + cancelledQty cannot exceed orderedQty.'));
        }
        if (reservedQty + dispatchedQty + cancelledQty > orderedQty) {
          findings.push(makeFinding(SalesOrderErrorCode.QuantityInvariantViolation, SalesOrderFindingSeverity.Error, lp, 'reservedQty + dispatchedQty + cancelledQty cannot exceed orderedQty.'));
        }
      }

      const reservationId = readDataProp(line, 'reservationId');
      const reservationStatus = readDataProp(line, 'reservationStatusSnapshot');
      if (reservationId !== null) {
        if (!isSafeId(reservationId)) {
          findings.push(makeFinding(SalesOrderErrorCode.InvalidIdentifier, SalesOrderFindingSeverity.Error, `${lp}.reservationId`, 'Invalid reservationId.'));
        } else if (seenReservationIds.has(reservationId)) {
          findings.push(makeFinding(SalesOrderErrorCode.DuplicateReference, SalesOrderFindingSeverity.Error, `${lp}.reservationId`, `Duplicate reservationId "${reservationId}".`));
        } else {
          seenReservationIds.add(reservationId);
        }
      }
      if (reservationStatus !== null && (typeof reservationStatus !== 'string' || !RESERVATION_STATUS_SET.has(reservationStatus))) {
        findings.push(makeFinding(SalesOrderErrorCode.InvalidLifecycleState, SalesOrderFindingSeverity.Error, `${lp}.reservationStatusSnapshot`, 'Invalid reservationStatusSnapshot.'));
      }
      if (reservationId === null && reservationStatus !== null) {
        findings.push(makeFinding(SalesOrderErrorCode.ReferenceMismatch, SalesOrderFindingSeverity.Error, `${lp}.reservationStatusSnapshot`, 'reservationStatusSnapshot must be null when reservationId is null.'));
      }

      // Snapshots
      validatePriceSnapshotInline(
        readDataProp(line, 'priceSnapshot'),
        targetTenant,
        isSafeId(productId) ? productId : null,
        isSafeId(baseUnitId) ? baseUnitId : null,
        `${lp}.priceSnapshot`,
        findings,
      );
      const lineDiscount = validateDiscountSnapshotInline(readDataProp(line, 'discountSnapshot'), targetTenant, `${lp}.discountSnapshot`, findings);
      const taxCheck = validateTaxSnapshotInline(readDataProp(line, 'taxSnapshot'), targetTenant, `${lp}.taxSnapshot`, findings);

      const lineGross = validateNonNegativePaisa(readDataProp(line, 'lineGrossPaisa'), `${lp}.lineGrossPaisa`, findings);
      const lineNet = validateNonNegativePaisa(readDataProp(line, 'lineNetBeforeTaxPaisa'), `${lp}.lineNetBeforeTaxPaisa`, findings);
      const rawLineTotal = readDataProp(line, 'lineTotalPaisa');
      const lineTotal = rawLineTotal === null ? null : validateNonNegativePaisa(rawLineTotal, `${lp}.lineTotalPaisa`, findings);

      if (lineGross !== null && lineDiscount !== null && lineNet !== null) {
        if (lineDiscount > lineGross || lineNet !== lineGross - lineDiscount) {
          findings.push(makeFinding(SalesOrderErrorCode.FinancialInvariantViolation, SalesOrderFindingSeverity.Error, `${lp}.lineNetBeforeTaxPaisa`, 'lineNetBeforeTaxPaisa must equal lineGrossPaisa - lineDiscountPaisa.'));
        }
        sumGross += lineGross;
        sumDiscount += lineDiscount;
        sumNet += lineNet;
      } else {
        totalsValid = false;
      }

      if (!taxCheck.present || taxCheck.taxAmount === null) {
        anyNullTax = true;
        if (lineTotal !== null) {
          findings.push(makeFinding(SalesOrderErrorCode.FinancialInvariantViolation, SalesOrderFindingSeverity.Error, `${lp}.lineTotalPaisa`, 'lineTotalPaisa must be null when taxSnapshot.taxAmountPaisa is null.'));
        }
      } else {
        sumTax += taxCheck.taxAmount;
        if (lineNet !== null && (lineTotal === null || lineTotal !== lineNet + taxCheck.taxAmount)) {
          findings.push(makeFinding(SalesOrderErrorCode.FinancialInvariantViolation, SalesOrderFindingSeverity.Error, `${lp}.lineTotalPaisa`, 'lineTotalPaisa must equal lineNetBeforeTaxPaisa + taxSnapshot.taxAmountPaisa.'));
        }
      }
    }

    if (totalsValid && grossSubtotal !== null && totalDiscount !== null && netBeforeTax !== null) {
      if (grossSubtotal !== sumGross) {
        findings.push(makeFinding(SalesOrderErrorCode.FinancialInvariantViolation, SalesOrderFindingSeverity.Error, 'salesOrder.grossSubtotalPaisa', 'grossSubtotalPaisa does not match sum of lineGrossPaisa.'));
      }
      if (totalDiscount !== sumDiscount) {
        findings.push(makeFinding(SalesOrderErrorCode.FinancialInvariantViolation, SalesOrderFindingSeverity.Error, 'salesOrder.totalDiscountPaisa', 'totalDiscountPaisa does not match sum of line discounts.'));
      }
      if (netBeforeTax !== sumNet) {
        findings.push(makeFinding(SalesOrderErrorCode.FinancialInvariantViolation, SalesOrderFindingSeverity.Error, 'salesOrder.netBeforeTaxPaisa', 'netBeforeTaxPaisa does not match sum of lineNetBeforeTaxPaisa.'));
      }
    }
    if (anyNullTax && totalTax !== null) {
      findings.push(makeFinding(SalesOrderErrorCode.FinancialInvariantViolation, SalesOrderFindingSeverity.Error, 'salesOrder.totalTaxPaisa', 'totalTaxPaisa must be null when any line taxAmountPaisa is null.', 'P6-OD-04'));
    }
    if (!anyNullTax && totalTax !== null && totalTax !== sumTax) {
      findings.push(makeFinding(SalesOrderErrorCode.FinancialInvariantViolation, SalesOrderFindingSeverity.Error, 'salesOrder.totalTaxPaisa', 'totalTaxPaisa does not match sum of line taxAmountPaisa.'));
    }
  }

  validateApprovalRefArray(
    readDataProp(input, 'approvalRefs'),
    (options?.expectedTenantId ?? tenantId) as TenantId | undefined,
    'salesOrder.approvalRefs',
    findings,
    options?.referenceTimeIso,
  );
  validateIdempotencyInline(readDataProp(input, 'idempotency'), 'salesOrder.idempotency', findings);
  validateAuditOutboxInline(readDataProp(input, 'auditRef'), 'salesOrder.auditRef', findings);
  validateProvenanceInline(readDataProp(input, 'provenance'), 'salesOrder.provenance', findings);

  if (!isSafeId(readDataProp(input, 'createdByActorId'))) {
    findings.push(makeFinding(SalesOrderErrorCode.InvalidIdentifier, SalesOrderFindingSeverity.Error, 'salesOrder.createdByActorId', 'Invalid createdByActorId.'));
  }
  if (!isSafeId(readDataProp(input, 'updatedByActorId'))) {
    findings.push(makeFinding(SalesOrderErrorCode.InvalidIdentifier, SalesOrderFindingSeverity.Error, 'salesOrder.updatedByActorId', 'Invalid updatedByActorId.'));
  }
  const createdAt = readDataProp(input, 'createdAtIso');
  const updatedAt = readDataProp(input, 'updatedAtIso');
  const confirmedAt = readDataProp(input, 'confirmedAtIso');
  if (!isIsoDateTime(createdAt)) {
    findings.push(makeFinding(SalesOrderErrorCode.InvalidTimestamp, SalesOrderFindingSeverity.Error, 'salesOrder.createdAtIso', 'createdAtIso must be an ISO-8601 datetime.'));
  }
  if (!isIsoDateTime(updatedAt)) {
    findings.push(makeFinding(SalesOrderErrorCode.InvalidTimestamp, SalesOrderFindingSeverity.Error, 'salesOrder.updatedAtIso', 'updatedAtIso must be an ISO-8601 datetime.'));
  } else if (isIsoDateTime(createdAt) && compareAscii(updatedAt, createdAt) < 0) {
    findings.push(makeFinding(SalesOrderErrorCode.TimestampRegression, SalesOrderFindingSeverity.Error, 'salesOrder.updatedAtIso', 'updatedAtIso cannot precede createdAtIso.'));
  }
  if (confirmedAt !== null) {
    if (!isIsoDateTime(confirmedAt)) {
      findings.push(makeFinding(SalesOrderErrorCode.InvalidTimestamp, SalesOrderFindingSeverity.Error, 'salesOrder.confirmedAtIso', 'confirmedAtIso must be null or ISO-8601 datetime.'));
    } else if (isIsoDateTime(createdAt) && compareAscii(confirmedAt, createdAt) < 0) {
      findings.push(makeFinding(SalesOrderErrorCode.TimestampRegression, SalesOrderFindingSeverity.Error, 'salesOrder.confirmedAtIso', 'confirmedAtIso cannot precede createdAtIso.'));
    }
  }
  if ((status === 'confirmed' || status === 'partially_fulfilled' || status === 'fulfilled') && confirmedAt === null) {
    findings.push(makeFinding(SalesOrderErrorCode.MissingRequiredEvidence, SalesOrderFindingSeverity.Error, 'salesOrder.confirmedAtIso', 'confirmedAtIso is required once order is confirmed or fulfilled.'));
  }

  return buildResult(findings, input as unknown as SalesOrderRecord);
}

/**
 * 3. Validates `SaleRecord` and all owned `SaleLineRecord` rows.
 */
export function validateSaleRecord(
  input: unknown,
  options?: EntityValidationOptions,
): SalesOrderValidationResult<SaleRecord> {
  const findings: SalesOrderValidationFinding[] = [];
  scanHostileInput(input, 'sale', findings);
  if (hasCriticalFinding(findings)) {
    return buildResult<SaleRecord>(findings, null);
  }
  if (!isPlainObject(input)) {
    findings.push(makeFinding(SalesOrderErrorCode.MalformedInput, SalesOrderFindingSeverity.Error, 'sale', 'Sale must be a plain object.'));
    return buildResult<SaleRecord>(findings, null);
  }
  checkAllowedKeys(input, SALE_ALLOWED_KEYS, 'sale', findings);

  const saleId = readDataProp(input, 'saleId');
  if (!isSafeId(saleId)) {
    findings.push(makeFinding(SalesOrderErrorCode.InvalidIdentifier, SalesOrderFindingSeverity.Error, 'sale.saleId', 'Invalid saleId.'));
  }
  const tenantId = validateTenantMatch(readDataProp(input, 'tenantId'), options?.expectedTenantId, 'sale.tenantId', findings);
  const sourceOrderId = readDataProp(input, 'sourceOrderId');
  const saleChannel = readDataProp(input, 'saleChannel');
  if (typeof saleChannel !== 'string' || !SALE_CHANNEL_SET.has(saleChannel)) {
    findings.push(makeFinding(SalesOrderErrorCode.MalformedInput, SalesOrderFindingSeverity.Error, 'sale.saleChannel', 'Invalid saleChannel.'));
  }
  if (sourceOrderId !== null && !isSafeId(sourceOrderId)) {
    findings.push(makeFinding(SalesOrderErrorCode.InvalidIdentifier, SalesOrderFindingSeverity.Error, 'sale.sourceOrderId', 'Invalid sourceOrderId.'));
  }
  if (saleChannel === 'order_fulfilment' && sourceOrderId === null) {
    findings.push(makeFinding(SalesOrderErrorCode.MissingRequiredField, SalesOrderFindingSeverity.Error, 'sale.sourceOrderId', 'order_fulfilment sale requires non-null sourceOrderId.'));
  }
  for (const field of ['partyId', 'customerId', 'customerRelationshipId', 'warehouseId'] as const) {
    if (!isSafeId(readDataProp(input, field))) {
      findings.push(makeFinding(SalesOrderErrorCode.InvalidIdentifier, SalesOrderFindingSeverity.Error, `sale.${field}`, `Invalid ${field}.`));
    }
  }
  const status = readDataProp(input, 'status');
  if (typeof status !== 'string' || !SALE_STATUS_SET.has(status as SaleStatus)) {
    findings.push(makeFinding(SalesOrderErrorCode.InvalidLifecycleState, SalesOrderFindingSeverity.Error, 'sale.status', 'Invalid SaleStatus.'));
  }
  if (!isPositiveInt(readDataProp(input, 'version'))) {
    findings.push(makeFinding(SalesOrderErrorCode.InvalidVersion, SalesOrderFindingSeverity.Error, 'sale.version', 'version must be a positive safe integer >= 1.'));
  }
  validateCurrency(readDataProp(input, 'currency'), 'sale.currency', findings);
  const netBeforeTax = validateNonNegativePaisa(readDataProp(input, 'netBeforeTaxPaisa'), 'sale.netBeforeTaxPaisa', findings);
  const totalTax = readDataProp(input, 'totalTaxPaisa') === null ? null : validateNonNegativePaisa(readDataProp(input, 'totalTaxPaisa'), 'sale.totalTaxPaisa', findings);
  const totalAmount = readDataProp(input, 'totalAmountPaisa') === null ? null : validateNonNegativePaisa(readDataProp(input, 'totalAmountPaisa'), 'sale.totalAmountPaisa', findings);
  if (totalTax === null && totalAmount !== null) {
    findings.push(makeFinding(SalesOrderErrorCode.FinancialInvariantViolation, SalesOrderFindingSeverity.Error, 'sale.totalAmountPaisa', 'totalAmountPaisa must be null when totalTaxPaisa is null.'));
  }
  if (totalTax !== null && netBeforeTax !== null && (totalAmount === null || totalAmount !== netBeforeTax + totalTax)) {
    findings.push(makeFinding(SalesOrderErrorCode.FinancialInvariantViolation, SalesOrderFindingSeverity.Error, 'sale.totalAmountPaisa', 'totalAmountPaisa must equal netBeforeTaxPaisa + totalTaxPaisa.'));
  }

  const txIds = readDataProp(input, 'stockLedgerTransactionIds');
  if (!Array.isArray(txIds)) {
    findings.push(makeFinding(SalesOrderErrorCode.MalformedInput, SalesOrderFindingSeverity.Error, 'sale.stockLedgerTransactionIds', 'stockLedgerTransactionIds must be an array.'));
  } else {
    const seenTx = new Set<string>();
    for (let i = 0; i < txIds.length; i += 1) {
      if (!isSafeId(txIds[i])) {
        findings.push(makeFinding(SalesOrderErrorCode.InvalidIdentifier, SalesOrderFindingSeverity.Error, `sale.stockLedgerTransactionIds[${i}]`, 'Invalid InventoryTransactionId.'));
      } else if (seenTx.has(txIds[i])) {
        findings.push(makeFinding(SalesOrderErrorCode.DuplicateReference, SalesOrderFindingSeverity.Error, `sale.stockLedgerTransactionIds[${i}]`, 'Duplicate InventoryTransactionId.'));
      } else {
        seenTx.add(txIds[i]);
      }
    }
    if ((status === 'posted' || status === 'partially_returned' || status === 'returned') && txIds.length === 0) {
      findings.push(makeFinding(SalesOrderErrorCode.MissingRequiredEvidence, SalesOrderFindingSeverity.Error, 'sale.stockLedgerTransactionIds', 'Posted sale requires at least one P3.3 stockLedgerTransactionId.'));
    }
  }

  const lines = readDataProp(input, 'lines');
  if (!Array.isArray(lines) || lines.length === 0) {
    findings.push(makeFinding(SalesOrderErrorCode.MissingRequiredField, SalesOrderFindingSeverity.Error, 'sale.lines', 'Sale must contain at least one line.'));
  } else if (lines.length > MAX_SALES_ORDER_LINES) {
    findings.push(makeFinding(SalesOrderErrorCode.CollectionLimitExceeded, SalesOrderFindingSeverity.Error, 'sale.lines', `lines exceeds ${MAX_SALES_ORDER_LINES}.`));
  } else {
    const seenLineIds = new Set<string>();
    let sumNet = 0n;
    let sumOk = true;
    const targetTenant = (options?.expectedTenantId ?? tenantId) as TenantId | undefined;
    for (let i = 0; i < lines.length; i += 1) {
      const lp = `sale.lines[${i}]`;
      const line = lines[i];
      if (!isPlainObject(line)) {
        findings.push(makeFinding(SalesOrderErrorCode.MalformedInput, SalesOrderFindingSeverity.Error, lp, 'SaleLine must be a plain object.'));
        sumOk = false;
        continue;
      }
      checkAllowedKeys(line, SALE_LINE_ALLOWED_KEYS, lp, findings);
      const lineId = readDataProp(line, 'saleLineId');
      if (!isSafeId(lineId)) {
        findings.push(makeFinding(SalesOrderErrorCode.InvalidIdentifier, SalesOrderFindingSeverity.Error, `${lp}.saleLineId`, 'Invalid saleLineId.'));
      } else if (seenLineIds.has(lineId)) {
        findings.push(makeFinding(SalesOrderErrorCode.DuplicateReference, SalesOrderFindingSeverity.Error, `${lp}.saleLineId`, `Duplicate saleLineId "${lineId}".`));
      } else {
        seenLineIds.add(lineId);
      }
      if (isSafeId(saleId) && readDataProp(line, 'saleId') !== saleId) {
        findings.push(makeFinding(SalesOrderErrorCode.ReferenceMismatch, SalesOrderFindingSeverity.Error, `${lp}.saleId`, 'SaleLine saleId mismatch.'));
      }
      validateTenantMatch(readDataProp(line, 'tenantId'), targetTenant, `${lp}.tenantId`, findings);
      for (const f of ['productId', 'baseUnitId', 'priceSnapshotId', 'discountSnapshotId', 'taxSnapshotId'] as const) {
        if (!isSafeId(readDataProp(line, f))) {
          findings.push(makeFinding(SalesOrderErrorCode.InvalidIdentifier, SalesOrderFindingSeverity.Error, `${lp}.${f}`, `Invalid ${f}.`));
        }
      }
      const srcLineId = readDataProp(line, 'sourceOrderLineId');
      if (srcLineId !== null && !isSafeId(srcLineId)) {
        findings.push(makeFinding(SalesOrderErrorCode.InvalidIdentifier, SalesOrderFindingSeverity.Error, `${lp}.sourceOrderLineId`, 'Invalid sourceOrderLineId.'));
      }
      const batchId = readDataProp(line, 'batchId');
      if (batchId !== null && !isSafeId(batchId)) {
        findings.push(makeFinding(SalesOrderErrorCode.InvalidIdentifier, SalesOrderFindingSeverity.Error, `${lp}.batchId`, 'Invalid batchId.'));
      }
      const soldQty = validatePositiveQuantity(readDataProp(line, 'soldQty'), `${lp}.soldQty`, findings);
      const returnedQty = validateNonNegativeQuantity(readDataProp(line, 'returnedQty'), `${lp}.returnedQty`, findings);
      if (soldQty !== null && returnedQty !== null && returnedQty > soldQty) {
        findings.push(makeFinding(SalesOrderErrorCode.QuantityInvariantViolation, SalesOrderFindingSeverity.Error, `${lp}.returnedQty`, 'returnedQty cannot exceed soldQty.'));
      }
      const mIds = readDataProp(line, 'stockMovementIds');
      if (!Array.isArray(mIds)) {
        findings.push(makeFinding(SalesOrderErrorCode.MalformedInput, SalesOrderFindingSeverity.Error, `${lp}.stockMovementIds`, 'stockMovementIds must be an array.'));
      } else {
        for (let m = 0; m < mIds.length; m += 1) {
          if (!isSafeId(mIds[m])) {
            findings.push(makeFinding(SalesOrderErrorCode.InvalidIdentifier, SalesOrderFindingSeverity.Error, `${lp}.stockMovementIds[${m}]`, 'Invalid StockMovementId.'));
          }
        }
      }
      const lineNet = validateNonNegativePaisa(readDataProp(line, 'lineNetBeforeTaxPaisa'), `${lp}.lineNetBeforeTaxPaisa`, findings);
      if (lineNet !== null) {
        sumNet += lineNet;
      } else {
        sumOk = false;
      }
      const rawLineTotal = readDataProp(line, 'lineTotalPaisa');
      if (rawLineTotal !== null) {
        validateNonNegativePaisa(rawLineTotal, `${lp}.lineTotalPaisa`, findings);
      }
    }
    if (sumOk && netBeforeTax !== null && netBeforeTax !== sumNet) {
      findings.push(makeFinding(SalesOrderErrorCode.FinancialInvariantViolation, SalesOrderFindingSeverity.Error, 'sale.netBeforeTaxPaisa', 'netBeforeTaxPaisa does not match sum of sale line nets.'));
    }
  }

  validateIdempotencyInline(readDataProp(input, 'idempotency'), 'sale.idempotency', findings);
  validateAuditOutboxInline(readDataProp(input, 'auditRef'), 'sale.auditRef', findings);
  const postedBy = readDataProp(input, 'postedByActorId');
  const postedAt = readDataProp(input, 'postedAtIso');
  if (postedBy !== null && !isSafeId(postedBy)) {
    findings.push(makeFinding(SalesOrderErrorCode.InvalidIdentifier, SalesOrderFindingSeverity.Error, 'sale.postedByActorId', 'Invalid postedByActorId.'));
  }
  if (postedAt !== null && !isIsoDateTime(postedAt)) {
    findings.push(makeFinding(SalesOrderErrorCode.InvalidTimestamp, SalesOrderFindingSeverity.Error, 'sale.postedAtIso', 'Invalid postedAtIso.'));
  }
  if ((status === 'posted' || status === 'partially_returned' || status === 'returned') && (postedBy === null || postedAt === null)) {
    findings.push(makeFinding(SalesOrderErrorCode.MissingRequiredEvidence, SalesOrderFindingSeverity.Error, 'sale.postedAtIso', 'Posted sale requires postedByActorId and postedAtIso.'));
  }

  return buildResult(findings, input as unknown as SaleRecord);
}

/**
 * 4. Validates `InvoiceRecord` and all owned `InvoiceLineRecord` rows.
 */
export function validateInvoiceRecord(
  input: unknown,
  options?: EntityValidationOptions,
): SalesOrderValidationResult<InvoiceRecord> {
  const findings: SalesOrderValidationFinding[] = [];
  scanHostileInput(input, 'invoice', findings);
  if (hasCriticalFinding(findings)) {
    return buildResult<InvoiceRecord>(findings, null);
  }
  if (!isPlainObject(input)) {
    findings.push(makeFinding(SalesOrderErrorCode.MalformedInput, SalesOrderFindingSeverity.Error, 'invoice', 'Invoice must be a plain object.'));
    return buildResult<InvoiceRecord>(findings, null);
  }
  checkAllowedKeys(input, INVOICE_ALLOWED_KEYS, 'invoice', findings);

  const invoiceId = readDataProp(input, 'invoiceId');
  if (!isSafeId(invoiceId)) {
    findings.push(makeFinding(SalesOrderErrorCode.InvalidIdentifier, SalesOrderFindingSeverity.Error, 'invoice.invoiceId', 'Invalid invoiceId.'));
  }
  const tenantId = validateTenantMatch(readDataProp(input, 'tenantId'), options?.expectedTenantId, 'invoice.tenantId', findings);
  for (const field of ['saleId', 'partyId', 'customerId', 'customerRelationshipId'] as const) {
    if (!isSafeId(readDataProp(input, field))) {
      findings.push(makeFinding(SalesOrderErrorCode.InvalidIdentifier, SalesOrderFindingSeverity.Error, `invoice.${field}`, `Invalid ${field}.`));
    }
  }
  for (const optId of ['sourceOrderId', 'sequenceSeriesId', 'fiscalPeriodKey', 'invoiceNumber', 'billingOutletId'] as const) {
    const val = readDataProp(input, optId);
    if (val !== null && !isSafeId(val)) {
      findings.push(makeFinding(SalesOrderErrorCode.InvalidIdentifier, SalesOrderFindingSeverity.Error, `invoice.${optId}`, `Invalid ${optId}.`));
    }
  }

  const status = readDataProp(input, 'status');
  if (typeof status !== 'string' || !INVOICE_STATUS_SET.has(status as InvoiceStatus)) {
    findings.push(makeFinding(SalesOrderErrorCode.InvalidLifecycleState, SalesOrderFindingSeverity.Error, 'invoice.status', 'Invalid InvoiceStatus.'));
  }
  if (!isPositiveInt(readDataProp(input, 'version'))) {
    findings.push(makeFinding(SalesOrderErrorCode.InvalidVersion, SalesOrderFindingSeverity.Error, 'invoice.version', 'version must be a positive safe integer >= 1.'));
  }
  validateCurrency(readDataProp(input, 'currency'), 'invoice.currency', findings);

  const gross = validateNonNegativePaisa(readDataProp(input, 'grossSubtotalPaisa'), 'invoice.grossSubtotalPaisa', findings);
  const disc = validateNonNegativePaisa(readDataProp(input, 'totalDiscountPaisa'), 'invoice.totalDiscountPaisa', findings);
  const net = validateNonNegativePaisa(readDataProp(input, 'netBeforeTaxPaisa'), 'invoice.netBeforeTaxPaisa', findings);
  if (gross !== null && disc !== null && net !== null && (disc > gross || net !== gross - disc)) {
    findings.push(makeFinding(SalesOrderErrorCode.FinancialInvariantViolation, SalesOrderFindingSeverity.Error, 'invoice.netBeforeTaxPaisa', 'netBeforeTaxPaisa must equal grossSubtotalPaisa - totalDiscountPaisa.'));
  }
  const tax = readDataProp(input, 'totalTaxPaisa') === null ? null : validateNonNegativePaisa(readDataProp(input, 'totalTaxPaisa'), 'invoice.totalTaxPaisa', findings);
  const total = readDataProp(input, 'totalInvoicePaisa') === null ? null : validateNonNegativePaisa(readDataProp(input, 'totalInvoicePaisa'), 'invoice.totalInvoicePaisa', findings);
  if (tax === null && total !== null) {
    findings.push(makeFinding(SalesOrderErrorCode.FinancialInvariantViolation, SalesOrderFindingSeverity.Error, 'invoice.totalInvoicePaisa', 'totalInvoicePaisa must be null when totalTaxPaisa is null.', 'P6-OD-04'));
  }
  if (tax !== null && net !== null && (total === null || total !== net + tax)) {
    findings.push(makeFinding(SalesOrderErrorCode.FinancialInvariantViolation, SalesOrderFindingSeverity.Error, 'invoice.totalInvoicePaisa', 'totalInvoicePaisa must equal netBeforeTaxPaisa + totalTaxPaisa.'));
  }
  const openBal = readDataProp(input, 'derivedOpenBalancePaisa');
  if (openBal !== null) {
    const parsedOpen = validateNonNegativePaisa(openBal, 'invoice.derivedOpenBalancePaisa', findings);
    if (parsedOpen !== null && total !== null && parsedOpen > total) {
      findings.push(makeFinding(SalesOrderErrorCode.FinancialInvariantViolation, SalesOrderFindingSeverity.Error, 'invoice.derivedOpenBalancePaisa', 'derivedOpenBalancePaisa cannot exceed totalInvoicePaisa.'));
    }
  }
  if (readDataProp(input, 'taxComplianceStatus') !== 'UNRESOLVED_POLICY_REQUIRED') {
    findings.push(makeFinding(SalesOrderErrorCode.UnresolvedPolicyRequired, SalesOrderFindingSeverity.Error, 'invoice.taxComplianceStatus', 'taxComplianceStatus must remain UNRESOLVED_POLICY_REQUIRED.', 'P6-OD-04'));
  }

  const dueDate = readDataProp(input, 'dueDateIso');
  if (dueDate !== null && !isIsoDateOrDateTime(dueDate)) {
    findings.push(makeFinding(SalesOrderErrorCode.InvalidTimestamp, SalesOrderFindingSeverity.Error, 'invoice.dueDateIso', 'Invalid dueDateIso.'));
  }
  const finalizedBy = readDataProp(input, 'finalizedByActorId');
  const finalizedAt = readDataProp(input, 'finalizedAtIso');
  const isImmutable = readDataProp(input, 'isSnapshotImmutable');
  if (typeof isImmutable !== 'boolean') {
    findings.push(makeFinding(SalesOrderErrorCode.SnapshotImmutabilityViolation, SalesOrderFindingSeverity.Error, 'invoice.isSnapshotImmutable', 'isSnapshotImmutable must be boolean.'));
  }
  if (typeof status === 'string' && INVOICE_FINALIZED_OR_LATER_SET.has(status)) {
    if (isImmutable !== true) {
      findings.push(makeFinding(SalesOrderErrorCode.SnapshotImmutabilityViolation, SalesOrderFindingSeverity.Error, 'invoice.isSnapshotImmutable', 'Finalized invoice must preserve isSnapshotImmutable: true.'));
    }
    for (const req of ['sequenceSeriesId', 'fiscalPeriodKey', 'invoiceNumber', 'finalizedByActorId', 'finalizedAtIso'] as const) {
      if (readDataProp(input, req) === null) {
        findings.push(makeFinding(SalesOrderErrorCode.MissingRequiredEvidence, SalesOrderFindingSeverity.Error, `invoice.${req}`, `Finalized invoice requires non-null ${req}.`, 'P6-OD-05'));
      }
    }
  }
  if (finalizedBy !== null && !isSafeId(finalizedBy)) {
    findings.push(makeFinding(SalesOrderErrorCode.InvalidIdentifier, SalesOrderFindingSeverity.Error, 'invoice.finalizedByActorId', 'Invalid finalizedByActorId.'));
  }
  if (finalizedAt !== null && !isIsoDateTime(finalizedAt)) {
    findings.push(makeFinding(SalesOrderErrorCode.InvalidTimestamp, SalesOrderFindingSeverity.Error, 'invoice.finalizedAtIso', 'Invalid finalizedAtIso.'));
  }

  const lines = readDataProp(input, 'lines');
  if (!Array.isArray(lines) || lines.length === 0) {
    findings.push(makeFinding(SalesOrderErrorCode.MissingRequiredField, SalesOrderFindingSeverity.Error, 'invoice.lines', 'Invoice must contain at least one line.'));
  } else if (lines.length > MAX_SALES_ORDER_LINES) {
    findings.push(makeFinding(SalesOrderErrorCode.CollectionLimitExceeded, SalesOrderFindingSeverity.Error, 'invoice.lines', `lines exceeds ${MAX_SALES_ORDER_LINES}.`));
  } else {
    const seenLineIds = new Set<string>();
    const targetTenant = (options?.expectedTenantId ?? tenantId) as TenantId | undefined;
    let sumNet = 0n;
    let sumOk = true;
    for (let i = 0; i < lines.length; i += 1) {
      const lp = `invoice.lines[${i}]`;
      const line = lines[i];
      if (!isPlainObject(line)) {
        findings.push(makeFinding(SalesOrderErrorCode.MalformedInput, SalesOrderFindingSeverity.Error, lp, 'InvoiceLine must be a plain object.'));
        sumOk = false;
        continue;
      }
      checkAllowedKeys(line, INVOICE_LINE_ALLOWED_KEYS, lp, findings);
      const lineId = readDataProp(line, 'invoiceLineId');
      if (!isSafeId(lineId)) {
        findings.push(makeFinding(SalesOrderErrorCode.InvalidIdentifier, SalesOrderFindingSeverity.Error, `${lp}.invoiceLineId`, 'Invalid invoiceLineId.'));
      } else if (seenLineIds.has(lineId)) {
        findings.push(makeFinding(SalesOrderErrorCode.DuplicateReference, SalesOrderFindingSeverity.Error, `${lp}.invoiceLineId`, `Duplicate invoiceLineId "${lineId}".`));
      } else {
        seenLineIds.add(lineId);
      }
      if (isSafeId(invoiceId) && readDataProp(line, 'invoiceId') !== invoiceId) {
        findings.push(makeFinding(SalesOrderErrorCode.ReferenceMismatch, SalesOrderFindingSeverity.Error, `${lp}.invoiceId`, 'InvoiceLine invoiceId mismatch.'));
      }
      validateTenantMatch(readDataProp(line, 'tenantId'), targetTenant, `${lp}.tenantId`, findings);
      const productId = readDataProp(line, 'productId');
      const baseUnitId = readDataProp(line, 'baseUnitId');
      if (!isSafeId(readDataProp(line, 'saleLineId'))) {
        findings.push(makeFinding(SalesOrderErrorCode.InvalidIdentifier, SalesOrderFindingSeverity.Error, `${lp}.saleLineId`, 'Invalid saleLineId.'));
      }
      if (!isSafeId(productId)) {
        findings.push(makeFinding(SalesOrderErrorCode.InvalidIdentifier, SalesOrderFindingSeverity.Error, `${lp}.productId`, 'Invalid productId.'));
      }
      if (!isSafeId(baseUnitId)) {
        findings.push(makeFinding(SalesOrderErrorCode.InvalidIdentifier, SalesOrderFindingSeverity.Error, `${lp}.baseUnitId`, 'Invalid baseUnitId.'));
      }
      const batchId = readDataProp(line, 'batchId');
      if (batchId !== null && !isSafeId(batchId)) {
        findings.push(makeFinding(SalesOrderErrorCode.InvalidIdentifier, SalesOrderFindingSeverity.Error, `${lp}.batchId`, 'Invalid batchId.'));
      }
      validatePositiveQuantity(readDataProp(line, 'invoicedQty'), `${lp}.invoicedQty`, findings);
      validatePriceSnapshotInline(
        readDataProp(line, 'priceSnapshot'),
        targetTenant,
        isSafeId(productId) ? productId : null,
        isSafeId(baseUnitId) ? baseUnitId : null,
        `${lp}.priceSnapshot`,
        findings,
      );
      validateDiscountSnapshotInline(readDataProp(line, 'discountSnapshot'), targetTenant, `${lp}.discountSnapshot`, findings);
      validateTaxSnapshotInline(readDataProp(line, 'taxSnapshot'), targetTenant, `${lp}.taxSnapshot`, findings);
      const lineNet = validateNonNegativePaisa(readDataProp(line, 'lineNetBeforeTaxPaisa'), `${lp}.lineNetBeforeTaxPaisa`, findings);
      if (lineNet !== null) {
        sumNet += lineNet;
      } else {
        sumOk = false;
      }
      if (readDataProp(line, 'lineTotalPaisa') !== null) {
        validateNonNegativePaisa(readDataProp(line, 'lineTotalPaisa'), `${lp}.lineTotalPaisa`, findings);
      }
    }
    if (sumOk && net !== null && net !== sumNet) {
      findings.push(makeFinding(SalesOrderErrorCode.FinancialInvariantViolation, SalesOrderFindingSeverity.Error, 'invoice.netBeforeTaxPaisa', 'netBeforeTaxPaisa does not match sum of invoice line nets.'));
    }
  }

  validateApprovalRefArray(
    readDataProp(input, 'approvalRefs'),
    (options?.expectedTenantId ?? tenantId) as TenantId | undefined,
    'invoice.approvalRefs',
    findings,
    options?.referenceTimeIso,
  );
  validateIdempotencyInline(readDataProp(input, 'idempotency'), 'invoice.idempotency', findings);
  validateAuditOutboxInline(readDataProp(input, 'auditRef'), 'invoice.auditRef', findings);

  return buildResult(findings, input as unknown as InvoiceRecord);
}

/**
 * 5. Validates `SalesReturnRecord` and all owned `SalesReturnLineRecord` rows.
 */
export function validateSalesReturnRecord(
  input: unknown,
  options?: EntityValidationOptions,
): SalesOrderValidationResult<SalesReturnRecord> {
  const findings: SalesOrderValidationFinding[] = [];
  scanHostileInput(input, 'salesReturn', findings);
  if (hasCriticalFinding(findings)) {
    return buildResult<SalesReturnRecord>(findings, null);
  }
  if (!isPlainObject(input)) {
    findings.push(makeFinding(SalesOrderErrorCode.MalformedInput, SalesOrderFindingSeverity.Error, 'salesReturn', 'SalesReturn must be a plain object.'));
    return buildResult<SalesReturnRecord>(findings, null);
  }
  checkAllowedKeys(input, SALES_RETURN_ALLOWED_KEYS, 'salesReturn', findings);

  const returnId = readDataProp(input, 'salesReturnId');
  if (!isSafeId(returnId)) {
    findings.push(makeFinding(SalesOrderErrorCode.InvalidIdentifier, SalesOrderFindingSeverity.Error, 'salesReturn.salesReturnId', 'Invalid salesReturnId.'));
  }
  const tenantId = validateTenantMatch(readDataProp(input, 'tenantId'), options?.expectedTenantId, 'salesReturn.tenantId', findings);
  for (const field of ['sourceSaleId', 'partyId', 'customerId', 'receivingWarehouseId', 'requestedByActorId'] as const) {
    if (!isSafeId(readDataProp(input, field))) {
      findings.push(makeFinding(SalesOrderErrorCode.InvalidIdentifier, SalesOrderFindingSeverity.Error, `salesReturn.${field}`, `Invalid ${field}.`));
    }
  }
  for (const opt of ['sourceInvoiceId', 'linkedCreditNoteId'] as const) {
    const val = readDataProp(input, opt);
    if (val !== null && !isSafeId(val)) {
      findings.push(makeFinding(SalesOrderErrorCode.InvalidIdentifier, SalesOrderFindingSeverity.Error, `salesReturn.${opt}`, `Invalid ${opt}.`));
    }
  }
  const status = readDataProp(input, 'status');
  if (typeof status !== 'string' || !SALES_RETURN_STATUS_SET.has(status as SalesReturnStatus)) {
    findings.push(makeFinding(SalesOrderErrorCode.InvalidLifecycleState, SalesOrderFindingSeverity.Error, 'salesReturn.status', 'Invalid SalesReturnStatus.'));
  }
  if (!isPositiveInt(readDataProp(input, 'version'))) {
    findings.push(makeFinding(SalesOrderErrorCode.InvalidVersion, SalesOrderFindingSeverity.Error, 'salesReturn.version', 'version must be a positive safe integer >= 1.'));
  }
  if (!isBoundedNonEmptyText(readDataProp(input, 'reasonCode'), MAX_SALES_ID_LENGTH)) {
    findings.push(makeFinding(SalesOrderErrorCode.MissingRequiredField, SalesOrderFindingSeverity.Error, 'salesReturn.reasonCode', 'reasonCode is required.'));
  }
  if (readDataProp(input, 'returnWindowPolicyStatus') !== 'UNRESOLVED_POLICY_REQUIRED') {
    findings.push(makeFinding(SalesOrderErrorCode.UnresolvedPolicyRequired, SalesOrderFindingSeverity.Error, 'salesReturn.returnWindowPolicyStatus', 'returnWindowPolicyStatus must remain UNRESOLVED_POLICY_REQUIRED.', 'P6-OD-07'));
  }

  const lines = readDataProp(input, 'lines');
  if (!Array.isArray(lines) || lines.length === 0) {
    findings.push(makeFinding(SalesOrderErrorCode.MissingRequiredField, SalesOrderFindingSeverity.Error, 'salesReturn.lines', 'SalesReturn must contain at least one line.'));
  } else if (lines.length > MAX_RETURN_LINES) {
    findings.push(makeFinding(SalesOrderErrorCode.CollectionLimitExceeded, SalesOrderFindingSeverity.Error, 'salesReturn.lines', `lines exceeds MAX_RETURN_LINES (${MAX_RETURN_LINES}).`));
  } else {
    const seenLineIds = new Set<string>();
    const targetTenant = (options?.expectedTenantId ?? tenantId) as TenantId | undefined;
    for (let i = 0; i < lines.length; i += 1) {
      const lp = `salesReturn.lines[${i}]`;
      const line = lines[i];
      if (!isPlainObject(line)) {
        findings.push(makeFinding(SalesOrderErrorCode.MalformedInput, SalesOrderFindingSeverity.Error, lp, 'SalesReturnLine must be a plain object.'));
        continue;
      }
      checkAllowedKeys(line, SALES_RETURN_LINE_ALLOWED_KEYS, lp, findings);
      const lineId = readDataProp(line, 'salesReturnLineId');
      if (!isSafeId(lineId)) {
        findings.push(makeFinding(SalesOrderErrorCode.InvalidIdentifier, SalesOrderFindingSeverity.Error, `${lp}.salesReturnLineId`, 'Invalid salesReturnLineId.'));
      } else if (seenLineIds.has(lineId)) {
        findings.push(makeFinding(SalesOrderErrorCode.DuplicateReference, SalesOrderFindingSeverity.Error, `${lp}.salesReturnLineId`, `Duplicate salesReturnLineId "${lineId}".`));
      } else {
        seenLineIds.add(lineId);
      }
      if (isSafeId(returnId) && readDataProp(line, 'salesReturnId') !== returnId) {
        findings.push(makeFinding(SalesOrderErrorCode.ReferenceMismatch, SalesOrderFindingSeverity.Error, `${lp}.salesReturnId`, 'Return line salesReturnId mismatch.'));
      }
      validateTenantMatch(readDataProp(line, 'tenantId'), targetTenant, `${lp}.tenantId`, findings);
      for (const f of ['sourceSaleLineId', 'productId', 'baseUnitId'] as const) {
        if (!isSafeId(readDataProp(line, f))) {
          findings.push(makeFinding(SalesOrderErrorCode.InvalidIdentifier, SalesOrderFindingSeverity.Error, `${lp}.${f}`, `Invalid ${f}.`));
        }
      }
      const batchId = readDataProp(line, 'batchId');
      if (batchId !== null && !isSafeId(batchId)) {
        findings.push(makeFinding(SalesOrderErrorCode.InvalidIdentifier, SalesOrderFindingSeverity.Error, `${lp}.batchId`, 'Invalid batchId.'));
      }
      const reqQty = validatePositiveQuantity(readDataProp(line, 'requestedReturnQty'), `${lp}.requestedReturnQty`, findings);
      const recQty = validateNonNegativeQuantity(readDataProp(line, 'receivedReturnQty'), `${lp}.receivedReturnQty`, findings);
      if (reqQty !== null && recQty !== null && recQty > reqQty) {
        findings.push(makeFinding(SalesOrderErrorCode.QuantityInvariantViolation, SalesOrderFindingSeverity.Error, `${lp}.receivedReturnQty`, 'receivedReturnQty cannot exceed requestedReturnQty.'));
      }
      const disp = readDataProp(line, 'disposition');
      if (disp !== null && (typeof disp !== 'string' || !RETURN_DISPOSITION_SET.has(disp as ReturnStockDisposition))) {
        findings.push(makeFinding(SalesOrderErrorCode.MalformedInput, SalesOrderFindingSeverity.Error, `${lp}.disposition`, 'Invalid return stock disposition.'));
      }
      if (status === 'completed' && disp === null) {
        findings.push(makeFinding(SalesOrderErrorCode.MissingRequiredEvidence, SalesOrderFindingSeverity.Error, `${lp}.disposition`, 'Completed return line requires inspection disposition.'));
      }
      const mIds = readDataProp(line, 'stockMovementIds');
      if (!Array.isArray(mIds)) {
        findings.push(makeFinding(SalesOrderErrorCode.MalformedInput, SalesOrderFindingSeverity.Error, `${lp}.stockMovementIds`, 'stockMovementIds must be an array.'));
      }
    }
  }

  const txIds = readDataProp(input, 'linkedStockLedgerTxIds');
  if (!Array.isArray(txIds)) {
    findings.push(makeFinding(SalesOrderErrorCode.MalformedInput, SalesOrderFindingSeverity.Error, 'salesReturn.linkedStockLedgerTxIds', 'linkedStockLedgerTxIds must be an array.'));
  } else if (status === 'completed' && txIds.length === 0) {
    findings.push(makeFinding(SalesOrderErrorCode.MissingRequiredEvidence, SalesOrderFindingSeverity.Error, 'salesReturn.linkedStockLedgerTxIds', 'Completed return requires linked P3.3 stock ledger transaction IDs.'));
  }

  if (!isIsoDateTime(readDataProp(input, 'requestedAtIso'))) {
    findings.push(makeFinding(SalesOrderErrorCode.InvalidTimestamp, SalesOrderFindingSeverity.Error, 'salesReturn.requestedAtIso', 'Invalid requestedAtIso.'));
  }
  const completedAt = readDataProp(input, 'completedAtIso');
  if (completedAt !== null && !isIsoDateTime(completedAt)) {
    findings.push(makeFinding(SalesOrderErrorCode.InvalidTimestamp, SalesOrderFindingSeverity.Error, 'salesReturn.completedAtIso', 'Invalid completedAtIso.'));
  }
  if (status === 'completed' && completedAt === null) {
    findings.push(makeFinding(SalesOrderErrorCode.MissingRequiredEvidence, SalesOrderFindingSeverity.Error, 'salesReturn.completedAtIso', 'Completed return requires completedAtIso.'));
  }

  validateApprovalRefArray(
    readDataProp(input, 'approvalRefs'),
    (options?.expectedTenantId ?? tenantId) as TenantId | undefined,
    'salesReturn.approvalRefs',
    findings,
    options?.referenceTimeIso,
  );
  validateIdempotencyInline(readDataProp(input, 'idempotency'), 'salesReturn.idempotency', findings);
  validateAuditOutboxInline(readDataProp(input, 'auditRef'), 'salesReturn.auditRef', findings);

  return buildResult(findings, input as unknown as SalesReturnRecord);
}

/**
 * 6. Validates `CreditNoteRecord` and all owned `CreditNoteLineRecord` rows.
 */
export function validateCreditNoteRecord(
  input: unknown,
  options?: EntityValidationOptions,
): SalesOrderValidationResult<CreditNoteRecord> {
  const findings: SalesOrderValidationFinding[] = [];
  scanHostileInput(input, 'creditNote', findings);
  if (hasCriticalFinding(findings)) {
    return buildResult<CreditNoteRecord>(findings, null);
  }
  if (!isPlainObject(input)) {
    findings.push(makeFinding(SalesOrderErrorCode.MalformedInput, SalesOrderFindingSeverity.Error, 'creditNote', 'CreditNote must be a plain object.'));
    return buildResult<CreditNoteRecord>(findings, null);
  }
  checkAllowedKeys(input, CREDIT_NOTE_ALLOWED_KEYS, 'creditNote', findings);

  const creditNoteId = readDataProp(input, 'creditNoteId');
  if (!isSafeId(creditNoteId)) {
    findings.push(makeFinding(SalesOrderErrorCode.InvalidIdentifier, SalesOrderFindingSeverity.Error, 'creditNote.creditNoteId', 'Invalid creditNoteId.'));
  }
  const tenantId = validateTenantMatch(readDataProp(input, 'tenantId'), options?.expectedTenantId, 'creditNote.tenantId', findings);
  for (const field of ['targetInvoiceId', 'partyId', 'customerId'] as const) {
    if (!isSafeId(readDataProp(input, field))) {
      findings.push(makeFinding(SalesOrderErrorCode.InvalidIdentifier, SalesOrderFindingSeverity.Error, `creditNote.${field}`, `Invalid ${field}.`));
    }
  }
  for (const opt of ['sequenceSeriesId', 'fiscalPeriodKey', 'creditNoteNumber', 'sourceSalesReturnId', 'issuedByActorId'] as const) {
    const val = readDataProp(input, opt);
    if (val !== null && !isSafeId(val)) {
      findings.push(makeFinding(SalesOrderErrorCode.InvalidIdentifier, SalesOrderFindingSeverity.Error, `creditNote.${opt}`, `Invalid ${opt}.`));
    }
  }
  const status = readDataProp(input, 'status');
  if (typeof status !== 'string' || !CREDIT_NOTE_STATUS_SET.has(status as CreditNoteStatus)) {
    findings.push(makeFinding(SalesOrderErrorCode.InvalidLifecycleState, SalesOrderFindingSeverity.Error, 'creditNote.status', 'Invalid CreditNoteStatus.'));
  }
  if (!isPositiveInt(readDataProp(input, 'version'))) {
    findings.push(makeFinding(SalesOrderErrorCode.InvalidVersion, SalesOrderFindingSeverity.Error, 'creditNote.version', 'version must be a positive safe integer >= 1.'));
  }
  validateCurrency(readDataProp(input, 'currency'), 'creditNote.currency', findings);

  const netCredit = validateNonNegativePaisa(readDataProp(input, 'netCreditBeforeTaxPaisa'), 'creditNote.netCreditBeforeTaxPaisa', findings);
  const taxCredit = readDataProp(input, 'taxCreditPaisa') === null ? null : validateNonNegativePaisa(readDataProp(input, 'taxCreditPaisa'), 'creditNote.taxCreditPaisa', findings);
  const totalCredit = readDataProp(input, 'totalCreditPaisa') === null ? null : validateNonNegativePaisa(readDataProp(input, 'totalCreditPaisa'), 'creditNote.totalCreditPaisa', findings);
  if (taxCredit === null && totalCredit !== null) {
    findings.push(makeFinding(SalesOrderErrorCode.FinancialInvariantViolation, SalesOrderFindingSeverity.Error, 'creditNote.totalCreditPaisa', 'totalCreditPaisa must be null when taxCreditPaisa is null.'));
  }
  if (taxCredit !== null && netCredit !== null && (totalCredit === null || totalCredit !== netCredit + taxCredit)) {
    findings.push(makeFinding(SalesOrderErrorCode.FinancialInvariantViolation, SalesOrderFindingSeverity.Error, 'creditNote.totalCreditPaisa', 'totalCreditPaisa must equal netCreditBeforeTaxPaisa + taxCreditPaisa.'));
  }

  const isImmutable = readDataProp(input, 'isSnapshotImmutable');
  if (typeof isImmutable !== 'boolean') {
    findings.push(makeFinding(SalesOrderErrorCode.SnapshotImmutabilityViolation, SalesOrderFindingSeverity.Error, 'creditNote.isSnapshotImmutable', 'isSnapshotImmutable must be boolean.'));
  }
  const issuedAt = readDataProp(input, 'issuedAtIso');
  if (issuedAt !== null && !isIsoDateTime(issuedAt)) {
    findings.push(makeFinding(SalesOrderErrorCode.InvalidTimestamp, SalesOrderFindingSeverity.Error, 'creditNote.issuedAtIso', 'Invalid issuedAtIso.'));
  }
  if (typeof status === 'string' && CREDIT_NOTE_ISSUED_OR_LATER_SET.has(status)) {
    if (isImmutable !== true) {
      findings.push(makeFinding(SalesOrderErrorCode.SnapshotImmutabilityViolation, SalesOrderFindingSeverity.Error, 'creditNote.isSnapshotImmutable', 'Issued credit note must preserve isSnapshotImmutable: true.'));
    }
    for (const req of ['sequenceSeriesId', 'fiscalPeriodKey', 'creditNoteNumber', 'issuedByActorId', 'issuedAtIso'] as const) {
      if (readDataProp(input, req) === null) {
        findings.push(makeFinding(SalesOrderErrorCode.MissingRequiredEvidence, SalesOrderFindingSeverity.Error, `creditNote.${req}`, `Issued credit note requires non-null ${req}.`, 'P6-OD-05'));
      }
    }
  }

  const lines = readDataProp(input, 'lines');
  if (!Array.isArray(lines) || lines.length === 0) {
    findings.push(makeFinding(SalesOrderErrorCode.MissingRequiredField, SalesOrderFindingSeverity.Error, 'creditNote.lines', 'CreditNote must contain at least one line.'));
  } else if (lines.length > MAX_RETURN_LINES) {
    findings.push(makeFinding(SalesOrderErrorCode.CollectionLimitExceeded, SalesOrderFindingSeverity.Error, 'creditNote.lines', `lines exceeds ${MAX_RETURN_LINES}.`));
  } else {
    const seenLineIds = new Set<string>();
    const targetTenant = (options?.expectedTenantId ?? tenantId) as TenantId | undefined;
    let sumNet = 0n;
    let sumOk = true;
    for (let i = 0; i < lines.length; i += 1) {
      const lp = `creditNote.lines[${i}]`;
      const line = lines[i];
      if (!isPlainObject(line)) {
        findings.push(makeFinding(SalesOrderErrorCode.MalformedInput, SalesOrderFindingSeverity.Error, lp, 'CreditNoteLine must be a plain object.'));
        sumOk = false;
        continue;
      }
      checkAllowedKeys(line, CREDIT_NOTE_LINE_ALLOWED_KEYS, lp, findings);
      const lineId = readDataProp(line, 'creditNoteLineId');
      if (!isSafeId(lineId)) {
        findings.push(makeFinding(SalesOrderErrorCode.InvalidIdentifier, SalesOrderFindingSeverity.Error, `${lp}.creditNoteLineId`, 'Invalid creditNoteLineId.'));
      } else if (seenLineIds.has(lineId)) {
        findings.push(makeFinding(SalesOrderErrorCode.DuplicateReference, SalesOrderFindingSeverity.Error, `${lp}.creditNoteLineId`, `Duplicate creditNoteLineId "${lineId}".`));
      } else {
        seenLineIds.add(lineId);
      }
      if (isSafeId(creditNoteId) && readDataProp(line, 'creditNoteId') !== creditNoteId) {
        findings.push(makeFinding(SalesOrderErrorCode.ReferenceMismatch, SalesOrderFindingSeverity.Error, `${lp}.creditNoteId`, 'CreditNoteLine creditNoteId mismatch.'));
      }
      validateTenantMatch(readDataProp(line, 'tenantId'), targetTenant, `${lp}.tenantId`, findings);
      for (const f of ['sourceInvoiceLineId', 'productId', 'baseUnitId', 'originalPriceSnapshotId', 'originalTaxSnapshotId'] as const) {
        if (!isSafeId(readDataProp(line, f))) {
          findings.push(makeFinding(SalesOrderErrorCode.InvalidIdentifier, SalesOrderFindingSeverity.Error, `${lp}.${f}`, `Invalid ${f}.`));
        }
      }
      validatePositiveQuantity(readDataProp(line, 'creditedQty'), `${lp}.creditedQty`, findings);
      const lineNet = validateNonNegativePaisa(readDataProp(line, 'lineNetCreditPaisa'), `${lp}.lineNetCreditPaisa`, findings);
      if (lineNet !== null) {
        sumNet += lineNet;
      } else {
        sumOk = false;
      }
      if (readDataProp(line, 'lineTotalCreditPaisa') !== null) {
        validateNonNegativePaisa(readDataProp(line, 'lineTotalCreditPaisa'), `${lp}.lineTotalCreditPaisa`, findings);
      }
    }
    if (sumOk && netCredit !== null && netCredit !== sumNet) {
      findings.push(makeFinding(SalesOrderErrorCode.FinancialInvariantViolation, SalesOrderFindingSeverity.Error, 'creditNote.netCreditBeforeTaxPaisa', 'netCreditBeforeTaxPaisa does not match sum of credit note lines.'));
    }
  }

  validateApprovalRefArray(
    readDataProp(input, 'approvalRefs'),
    (options?.expectedTenantId ?? tenantId) as TenantId | undefined,
    'creditNote.approvalRefs',
    findings,
    options?.referenceTimeIso,
  );
  validateIdempotencyInline(readDataProp(input, 'idempotency'), 'creditNote.idempotency', findings);
  validateAuditOutboxInline(readDataProp(input, 'auditRef'), 'creditNote.auditRef', findings);

  return buildResult(findings, input as unknown as CreditNoteRecord);
}

/**
 * 7. Validates `PaymentReceiptRecord` and all owned `PaymentAllocationRecord` rows.
 */
export function validatePaymentReceiptRecord(
  input: unknown,
  options?: EntityValidationOptions,
): SalesOrderValidationResult<PaymentReceiptRecord> {
  const findings: SalesOrderValidationFinding[] = [];
  scanHostileInput(input, 'paymentReceipt', findings);
  if (hasCriticalFinding(findings)) {
    return buildResult<PaymentReceiptRecord>(findings, null);
  }
  if (!isPlainObject(input)) {
    findings.push(makeFinding(SalesOrderErrorCode.MalformedInput, SalesOrderFindingSeverity.Error, 'paymentReceipt', 'PaymentReceipt must be a plain object.'));
    return buildResult<PaymentReceiptRecord>(findings, null);
  }
  checkAllowedKeys(input, PAYMENT_RECEIPT_ALLOWED_KEYS, 'paymentReceipt', findings);

  const receiptId = readDataProp(input, 'paymentReceiptId');
  if (!isSafeId(receiptId)) {
    findings.push(makeFinding(SalesOrderErrorCode.InvalidIdentifier, SalesOrderFindingSeverity.Error, 'paymentReceipt.paymentReceiptId', 'Invalid paymentReceiptId.'));
  }
  const tenantId = validateTenantMatch(readDataProp(input, 'tenantId'), options?.expectedTenantId, 'paymentReceipt.tenantId', findings);
  for (const f of ['partyId', 'customerId', 'customerRelationshipId', 'recordedByActorId'] as const) {
    if (!isSafeId(readDataProp(input, f))) {
      findings.push(makeFinding(SalesOrderErrorCode.InvalidIdentifier, SalesOrderFindingSeverity.Error, `paymentReceipt.${f}`, `Invalid ${f}.`));
    }
  }
  for (const opt of ['receiptNumber', 'instrumentRef', 'reversalOfReceiptId'] as const) {
    const val = readDataProp(input, opt);
    if (val !== null && !isSafeId(val)) {
      findings.push(makeFinding(SalesOrderErrorCode.InvalidIdentifier, SalesOrderFindingSeverity.Error, `paymentReceipt.${opt}`, `Invalid ${opt}.`));
    }
  }
  const paymentMethod = readDataProp(input, 'paymentMethod');
  if (typeof paymentMethod !== 'string' || !PAYMENT_METHOD_SET.has(paymentMethod as PaymentMethod)) {
    findings.push(makeFinding(SalesOrderErrorCode.MalformedInput, SalesOrderFindingSeverity.Error, 'paymentReceipt.paymentMethod', 'Invalid paymentMethod.'));
  }
  const status = readDataProp(input, 'status');
  if (typeof status !== 'string' || !PAYMENT_RECEIPT_STATUS_SET.has(status as PaymentReceiptStatus)) {
    findings.push(makeFinding(SalesOrderErrorCode.InvalidLifecycleState, SalesOrderFindingSeverity.Error, 'paymentReceipt.status', 'Invalid PaymentReceiptStatus.'));
  }
  if (!isPositiveInt(readDataProp(input, 'version'))) {
    findings.push(makeFinding(SalesOrderErrorCode.InvalidVersion, SalesOrderFindingSeverity.Error, 'paymentReceipt.version', 'version must be a positive safe integer >= 1.'));
  }
  validateCurrency(readDataProp(input, 'currency'), 'paymentReceipt.currency', findings);

  const received = validatePositivePaisa(readDataProp(input, 'receivedAmountPaisa'), 'paymentReceipt.receivedAmountPaisa', findings);
  const allocated = validateNonNegativePaisa(readDataProp(input, 'allocatedAmountPaisa'), 'paymentReceipt.allocatedAmountPaisa', findings);
  const unallocated = validateNonNegativePaisa(readDataProp(input, 'unallocatedAmountPaisa'), 'paymentReceipt.unallocatedAmountPaisa', findings);
  if (received !== null && allocated !== null && unallocated !== null && allocated + unallocated !== received) {
    findings.push(makeFinding(SalesOrderErrorCode.FinancialInvariantViolation, SalesOrderFindingSeverity.Error, 'paymentReceipt.unallocatedAmountPaisa', 'allocatedAmountPaisa + unallocatedAmountPaisa must equal receivedAmountPaisa.'));
  }

  const allocations = readDataProp(input, 'allocations');
  if (!Array.isArray(allocations)) {
    findings.push(makeFinding(SalesOrderErrorCode.MalformedInput, SalesOrderFindingSeverity.Error, 'paymentReceipt.allocations', 'allocations must be an array.'));
  } else if (allocations.length > MAX_PAYMENT_ALLOCATIONS) {
    findings.push(makeFinding(SalesOrderErrorCode.CollectionLimitExceeded, SalesOrderFindingSeverity.Error, 'paymentReceipt.allocations', `allocations exceeds MAX_PAYMENT_ALLOCATIONS (${MAX_PAYMENT_ALLOCATIONS}).`));
  } else {
    const seenAllocIds = new Set<string>();
    const targetTenant = (options?.expectedTenantId ?? tenantId) as TenantId | undefined;
    let activeAllocatedSum = 0n;
    let sumOk = true;
    for (let i = 0; i < allocations.length; i += 1) {
      const ap = `paymentReceipt.allocations[${i}]`;
      const alloc = allocations[i];
      if (!isPlainObject(alloc)) {
        findings.push(makeFinding(SalesOrderErrorCode.MalformedInput, SalesOrderFindingSeverity.Error, ap, 'PaymentAllocation must be a plain object.'));
        sumOk = false;
        continue;
      }
      checkAllowedKeys(alloc, PAYMENT_ALLOCATION_ALLOWED_KEYS, ap, findings);
      const allocId = readDataProp(alloc, 'paymentAllocationId');
      if (!isSafeId(allocId)) {
        findings.push(makeFinding(SalesOrderErrorCode.InvalidIdentifier, SalesOrderFindingSeverity.Error, `${ap}.paymentAllocationId`, 'Invalid paymentAllocationId.'));
      } else if (seenAllocIds.has(allocId)) {
        findings.push(makeFinding(SalesOrderErrorCode.DuplicateReference, SalesOrderFindingSeverity.Error, `${ap}.paymentAllocationId`, `Duplicate paymentAllocationId "${allocId}".`));
      } else {
        seenAllocIds.add(allocId);
      }
      if (isSafeId(receiptId) && readDataProp(alloc, 'paymentReceiptId') !== receiptId) {
        findings.push(makeFinding(SalesOrderErrorCode.ReferenceMismatch, SalesOrderFindingSeverity.Error, `${ap}.paymentReceiptId`, 'Allocation paymentReceiptId mismatch.'));
      }
      validateTenantMatch(readDataProp(alloc, 'tenantId'), targetTenant, `${ap}.tenantId`, findings);
      if (!isSafeId(readDataProp(alloc, 'invoiceId'))) {
        findings.push(makeFinding(SalesOrderErrorCode.InvalidIdentifier, SalesOrderFindingSeverity.Error, `${ap}.invoiceId`, 'Invalid invoiceId.'));
      }
      if (!isSafeId(readDataProp(alloc, 'allocatedByActorId'))) {
        findings.push(makeFinding(SalesOrderErrorCode.InvalidIdentifier, SalesOrderFindingSeverity.Error, `${ap}.allocatedByActorId`, 'Invalid allocatedByActorId.'));
      }
      if (!isIsoDateTime(readDataProp(alloc, 'allocatedAtIso'))) {
        findings.push(makeFinding(SalesOrderErrorCode.InvalidTimestamp, SalesOrderFindingSeverity.Error, `${ap}.allocatedAtIso`, 'Invalid allocatedAtIso.'));
      }
      const isRev = readDataProp(alloc, 'isReversed');
      if (typeof isRev !== 'boolean') {
        findings.push(makeFinding(SalesOrderErrorCode.MalformedInput, SalesOrderFindingSeverity.Error, `${ap}.isReversed`, 'isReversed must be boolean.'));
      }
      const amt = validatePositivePaisa(readDataProp(alloc, 'allocatedAmountPaisa'), `${ap}.allocatedAmountPaisa`, findings);
      if (amt !== null) {
        if (isRev === false) {
          activeAllocatedSum += amt;
        }
      } else {
        sumOk = false;
      }
    }
    if (sumOk && allocated !== null && activeAllocatedSum !== allocated) {
      findings.push(makeFinding(SalesOrderErrorCode.FinancialInvariantViolation, SalesOrderFindingSeverity.Error, 'paymentReceipt.allocatedAmountPaisa', 'allocatedAmountPaisa must equal sum of non-reversed allocations.'));
    }
  }

  if (!isIsoDateTime(readDataProp(input, 'recordedAtIso'))) {
    findings.push(makeFinding(SalesOrderErrorCode.InvalidTimestamp, SalesOrderFindingSeverity.Error, 'paymentReceipt.recordedAtIso', 'Invalid recordedAtIso.'));
  }
  const postedAt = readDataProp(input, 'postedAtIso');
  if (postedAt !== null && !isIsoDateTime(postedAt)) {
    findings.push(makeFinding(SalesOrderErrorCode.InvalidTimestamp, SalesOrderFindingSeverity.Error, 'paymentReceipt.postedAtIso', 'Invalid postedAtIso.'));
  }

  validateApprovalRefArray(
    readDataProp(input, 'approvalRefs'),
    (options?.expectedTenantId ?? tenantId) as TenantId | undefined,
    'paymentReceipt.approvalRefs',
    findings,
    options?.referenceTimeIso,
  );
  validateIdempotencyInline(readDataProp(input, 'idempotency'), 'paymentReceipt.idempotency', findings);
  validateAuditOutboxInline(readDataProp(input, 'auditRef'), 'paymentReceipt.auditRef', findings);

  return buildResult(findings, input as unknown as PaymentReceiptRecord);
}

/**
 * 8. Validates append-only `CustomerLedgerEntryRecord` (Khata / AR).
 */
export function validateCustomerLedgerEntryRecord(
  input: unknown,
  options?: EntityValidationOptions,
): SalesOrderValidationResult<CustomerLedgerEntryRecord> {
  const findings: SalesOrderValidationFinding[] = [];
  scanHostileInput(input, 'ledgerEntry', findings);
  if (hasCriticalFinding(findings)) {
    return buildResult<CustomerLedgerEntryRecord>(findings, null);
  }
  if (!isPlainObject(input)) {
    findings.push(makeFinding(SalesOrderErrorCode.MalformedInput, SalesOrderFindingSeverity.Error, 'ledgerEntry', 'CustomerLedgerEntry must be a plain object.'));
    return buildResult<CustomerLedgerEntryRecord>(findings, null);
  }
  checkAllowedKeys(input, CUSTOMER_LEDGER_ENTRY_ALLOWED_KEYS, 'ledgerEntry', findings);

  for (const f of ['entryId', 'partyId', 'customerId', 'customerRelationshipId', 'sourceDocId', 'idempotencyKey', 'postedByActorId'] as const) {
    if (!isSafeId(readDataProp(input, f))) {
      findings.push(makeFinding(SalesOrderErrorCode.InvalidIdentifier, SalesOrderFindingSeverity.Error, `ledgerEntry.${f}`, `Invalid ${f}.`));
    }
  }
  validateTenantMatch(readDataProp(input, 'tenantId'), options?.expectedTenantId, 'ledgerEntry.tenantId', findings);
  const revId = readDataProp(input, 'reversalOfEntryId');
  if (revId !== null && !isSafeId(revId)) {
    findings.push(makeFinding(SalesOrderErrorCode.InvalidIdentifier, SalesOrderFindingSeverity.Error, 'ledgerEntry.reversalOfEntryId', 'Invalid reversalOfEntryId.'));
  }
  const approvalRefId = readDataProp(input, 'approvalRefId');
  if (approvalRefId !== null && !isSafeId(approvalRefId)) {
    findings.push(makeFinding(SalesOrderErrorCode.InvalidIdentifier, SalesOrderFindingSeverity.Error, 'ledgerEntry.approvalRefId', 'Invalid approvalRefId.'));
  }

  const seq = readDataProp(input, 'sequence');
  if (!isBigIntValue(seq) || seq < 1n) {
    findings.push(makeFinding(SalesOrderErrorCode.InvalidVersion, SalesOrderFindingSeverity.Error, 'ledgerEntry.sequence', 'sequence must be a positive BigInt >= 1n.'));
  }
  const entryType = readDataProp(input, 'entryType');
  const direction = readDataProp(input, 'direction');
  if (typeof entryType !== 'string' || !LEDGER_ENTRY_TYPES.has(entryType as CustomerLedgerEntryType)) {
    findings.push(makeFinding(SalesOrderErrorCode.MalformedInput, SalesOrderFindingSeverity.Error, 'ledgerEntry.entryType', 'Invalid CustomerLedgerEntryType.'));
  } else {
    const expectedDir = entryType.endsWith('_debit') ? 'debit' : 'credit';
    if (direction !== expectedDir) {
      findings.push(makeFinding(SalesOrderErrorCode.FinancialInvariantViolation, SalesOrderFindingSeverity.Error, 'ledgerEntry.direction', `Entry type "${entryType}" requires direction "${expectedDir}".`));
    }
  }
  if (direction !== 'debit' && direction !== 'credit') {
    findings.push(makeFinding(SalesOrderErrorCode.MalformedInput, SalesOrderFindingSeverity.Error, 'ledgerEntry.direction', 'direction must be "debit" or "credit".'));
  }

  const sourceDocType = readDataProp(input, 'sourceDocType');
  if (typeof sourceDocType !== 'string' || !LEDGER_SOURCE_DOC_TYPES.has(sourceDocType as CustomerLedgerSourceDocType)) {
    findings.push(makeFinding(SalesOrderErrorCode.MalformedInput, SalesOrderFindingSeverity.Error, 'ledgerEntry.sourceDocType', 'Invalid CustomerLedgerSourceDocType.'));
  }
  validateCurrency(readDataProp(input, 'currency'), 'ledgerEntry.currency', findings);
  validatePositivePaisa(readDataProp(input, 'amountPaisa'), 'ledgerEntry.amountPaisa', findings);

  const policyGate = readDataProp(input, 'policyGateDecisionId');
  if (typeof policyGate !== 'string' || !LEDGER_POLICY_GATE_SET.has(policyGate)) {
    findings.push(makeFinding(SalesOrderErrorCode.InvalidIdentifier, SalesOrderFindingSeverity.Error, 'ledgerEntry.policyGateDecisionId', 'Invalid ledger policyGateDecisionId.'));
  }
  if (!isIsoDateTime(readDataProp(input, 'postedAtIso'))) {
    findings.push(makeFinding(SalesOrderErrorCode.InvalidTimestamp, SalesOrderFindingSeverity.Error, 'ledgerEntry.postedAtIso', 'Invalid postedAtIso.'));
  }
  if (readDataProp(input, 'isImmutableAppendOnly') !== true) {
    findings.push(makeFinding(SalesOrderErrorCode.SnapshotImmutabilityViolation, SalesOrderFindingSeverity.Critical, 'ledgerEntry.isImmutableAppendOnly', 'CustomerLedgerEntry must preserve isImmutableAppendOnly: true.'));
  }
  validateAuditOutboxInline(readDataProp(input, 'auditRef'), 'ledgerEntry.auditRef', findings);

  return buildResult(findings, input as unknown as CustomerLedgerEntryRecord);
}

// ---------------------------------------------------------------------------
// 8. Formal Lifecycle Transition Validator (Exact P6.02 Transition Tables)
// ---------------------------------------------------------------------------

export type P6LifecycleEntityType =
  | 'sales_order'
  | 'sale'
  | 'invoice'
  | 'sales_return'
  | 'credit_note'
  | 'payment_receipt';

interface TransitionTableEntry<TStatus extends string> {
  readonly statuses: ReadonlySet<string>;
  readonly terminalStates: ReadonlySet<string>;
  readonly rules: readonly LifecycleTransitionRule<TStatus>[];
}

const TRANSITION_TABLES: Readonly<Record<P6LifecycleEntityType, TransitionTableEntry<string>>> =
  Object.freeze({
    sales_order: Object.freeze({
      statuses: SALES_ORDER_STATUS_SET as ReadonlySet<string>,
      terminalStates: new Set<string>(SALES_ORDER_TERMINAL_STATES),
      rules: SALES_ORDER_TRANSITIONS as readonly LifecycleTransitionRule<string>[],
    }),
    sale: Object.freeze({
      statuses: SALE_STATUS_SET as ReadonlySet<string>,
      terminalStates: new Set<string>(SALE_TERMINAL_STATES),
      rules: SALE_TRANSITIONS as readonly LifecycleTransitionRule<string>[],
    }),
    invoice: Object.freeze({
      statuses: INVOICE_STATUS_SET as ReadonlySet<string>,
      terminalStates: new Set<string>(INVOICE_TERMINAL_STATES),
      rules: INVOICE_TRANSITIONS as readonly LifecycleTransitionRule<string>[],
    }),
    sales_return: Object.freeze({
      statuses: SALES_RETURN_STATUS_SET as ReadonlySet<string>,
      terminalStates: new Set<string>(SALES_RETURN_TERMINAL_STATES),
      rules: SALES_RETURN_TRANSITIONS as readonly LifecycleTransitionRule<string>[],
    }),
    credit_note: Object.freeze({
      statuses: CREDIT_NOTE_STATUS_SET as ReadonlySet<string>,
      terminalStates: new Set<string>(CREDIT_NOTE_TERMINAL_STATES),
      rules: CREDIT_NOTE_TRANSITIONS as readonly LifecycleTransitionRule<string>[],
    }),
    payment_receipt: Object.freeze({
      statuses: PAYMENT_RECEIPT_STATUS_SET as ReadonlySet<string>,
      terminalStates: new Set<string>(PAYMENT_RECEIPT_TERMINAL_STATES),
      rules: PAYMENT_RECEIPT_TRANSITIONS as readonly LifecycleTransitionRule<string>[],
    }),
  });

export interface LifecycleTransitionValidationRequest {
  readonly entityType: P6LifecycleEntityType;
  readonly fromStatus: string;
  readonly toStatus: string;
  readonly principal: AuthPrincipal;
  readonly tenantContext: TenantContext;
  readonly targetTenantId: TenantId;
  readonly initiatorActorId?: ActorId;
  readonly suppliedEvidenceKeys: readonly string[];
  readonly suppliedPolicies?: readonly P6PolicyReference[];
}

/**
 * Validates any P6.02 entity transition strictly against the canonical frozen
 * transition tables, rejecting unknown states, terminal-state exits, illegal
 * edges, missing evidence, missing permissions, AI actors, SoD violations,
 * and unresolved policy gates.
 */
export function validateLifecycleTransition(
  request: LifecycleTransitionValidationRequest,
): SalesOrderValidationResult<LifecycleTransitionRule<string>> {
  const findings: SalesOrderValidationFinding[] = [];
  const table = TRANSITION_TABLES[request.entityType];

  if (!table) {
    findings.push(
      makeFinding(
        SalesOrderErrorCode.InvalidLifecycleState,
        SalesOrderFindingSeverity.Error,
        'entityType',
        'Unknown P6 lifecycle entity type.',
      ),
    );
    return buildResult<LifecycleTransitionRule<string>>(findings, null);
  }

  if (!table.statuses.has(request.fromStatus)) {
    findings.push(
      makeFinding(
        SalesOrderErrorCode.InvalidLifecycleState,
        SalesOrderFindingSeverity.Error,
        'fromStatus',
        `Unknown ${request.entityType} status "${request.fromStatus}".`,
      ),
    );
  }
  if (!table.statuses.has(request.toStatus)) {
    findings.push(
      makeFinding(
        SalesOrderErrorCode.InvalidLifecycleState,
        SalesOrderFindingSeverity.Error,
        'toStatus',
        `Unknown ${request.entityType} status "${request.toStatus}".`,
      ),
    );
  }
  if (findings.length > 0) {
    return buildResult<LifecycleTransitionRule<string>>(findings, null);
  }

  if (table.terminalStates.has(request.fromStatus)) {
    findings.push(
      makeFinding(
        SalesOrderErrorCode.TerminalStateTransition,
        SalesOrderFindingSeverity.Error,
        'fromStatus',
        `Cannot transition ${request.entityType} out of terminal state "${request.fromStatus}".`,
      ),
    );
    return buildResult<LifecycleTransitionRule<string>>(findings, null);
  }

  const rule = table.rules.find(
    (r) => r.from === request.fromStatus && r.to === request.toStatus,
  );
  if (!rule) {
    findings.push(
      makeFinding(
        SalesOrderErrorCode.IllegalLifecycleTransition,
        SalesOrderFindingSeverity.Error,
        'toStatus',
        `Illegal ${request.entityType} transition: "${request.fromStatus}" -> "${request.toStatus}".`,
      ),
    );
    return buildResult<LifecycleTransitionRule<string>>(findings, null);
  }

  // Auth, Tenant, RBAC & NO_AI
  validatePrincipalAndContext(
    request.principal,
    request.tenantContext,
    request.targetTenantId,
    rule.requiredPermission,
    findings,
  );

  // Segregation of duties
  if (rule.requiresSegregationOfDuties) {
    if (
      request.initiatorActorId === undefined ||
      !isSafeId(request.initiatorActorId) ||
      request.initiatorActorId === request.principal.actorId
    ) {
      findings.push(
        makeFinding(
          SalesOrderErrorCode.SegregationOfDutiesViolation,
          SalesOrderFindingSeverity.Error,
          'initiatorActorId',
          `Transition "${request.fromStatus}" -> "${request.toStatus}" requires segregation of duties (actor must differ from initiator).`,
        ),
      );
    }
  }

  // Required evidence tokens
  const providedEvidence = new Set(request.suppliedEvidenceKeys);
  for (const req of rule.requiredEvidence) {
    if (!providedEvidence.has(req)) {
      findings.push(
        makeFinding(
          SalesOrderErrorCode.MissingRequiredEvidence,
          SalesOrderFindingSeverity.Error,
          `evidence.${req}`,
          `Missing required transition evidence "${req}" for ${request.entityType} "${request.fromStatus}" -> "${request.toStatus}".`,
        ),
      );
    }
  }

  // Fail-closed policy gates
  const gateResult = validateP6PolicyGates(
    rule.requiredPolicyGates,
    request.suppliedPolicies,
    'policyGates',
  );
  findings.push(...gateResult.findings);

  return buildResult(findings, rule);
}

// ---------------------------------------------------------------------------
// 9. Command-Level Logical Prerequisite Validators (Zero Side Effects)
// ---------------------------------------------------------------------------

export interface BaseSalesCommandContext {
  readonly principal: AuthPrincipal;
  readonly tenantContext: TenantContext;
  readonly targetTenantId: TenantId;
  readonly referenceTimeIso?: string;
  readonly suppliedPolicies?: readonly P6PolicyReference[];
}

export interface OrderSubmitCommandInput extends BaseSalesCommandContext {
  readonly order: SalesOrderRecord;
}

export function validateOrderSubmitCommand(
  input: OrderSubmitCommandInput,
): SalesOrderValidationResult<true> {
  const findings: SalesOrderValidationFinding[] = [];
  const orderResult = validateSalesOrderRecord(input.order, {
    expectedTenantId: input.targetTenantId,
    referenceTimeIso: input.referenceTimeIso,
  });
  findings.push(...orderResult.findings);

  const txResult = validateLifecycleTransition({
    entityType: 'sales_order',
    fromStatus: input.order?.status,
    toStatus: 'booked',
    principal: input.principal,
    tenantContext: input.tenantContext,
    targetTenantId: input.targetTenantId,
    suppliedEvidenceKeys:
      orderResult.valid && input.order.lines.length > 0
        ? ['customer_ref', 'warehouse_ref', 'line_items', 'price_snapshot']
        : [],
    suppliedPolicies: input.suppliedPolicies,
  });
  findings.push(...txResult.findings);

  return buildResult(findings, true);
}

export interface OrderConfirmCommandInput extends BaseSalesCommandContext {
  readonly order: SalesOrderRecord;
  readonly warehouseAccessGrant: WarehouseAccessGrant | null;
  readonly customerLifecycleStatus: CustomerLifecycleStatus;
  readonly partyLifecycleStatus: PartyLifecycleStatus;
  readonly approvalRef?: SalesApprovalEvidenceRef | null;
}

export function validateOrderConfirmCommand(
  input: OrderConfirmCommandInput,
): SalesOrderValidationResult<true> {
  const findings: SalesOrderValidationFinding[] = [];
  const orderResult = validateSalesOrderRecord(input.order, {
    expectedTenantId: input.targetTenantId,
    referenceTimeIso: input.referenceTimeIso,
  });
  findings.push(...orderResult.findings);

  if (input.partyLifecycleStatus !== 'active') {
    findings.push(
      makeFinding(
        SalesOrderErrorCode.CustomerNotEligible,
        SalesOrderFindingSeverity.Error,
        'partyLifecycleStatus',
        `Order confirmation requires party lifecycle "active" (received "${input.partyLifecycleStatus}").`,
      ),
    );
  }
  if (input.customerLifecycleStatus !== 'active') {
    findings.push(
      makeFinding(
        SalesOrderErrorCode.CustomerNotEligible,
        SalesOrderFindingSeverity.Error,
        'customerLifecycleStatus',
        `Order confirmation requires customer lifecycle "active" (received "${input.customerLifecycleStatus}").`,
      ),
    );
  }

  validateWarehouseAccessGrantInline(
    input.warehouseAccessGrant,
    input.targetTenantId,
    input.order?.fulfilmentWarehouseId ?? null,
    true,
    'warehouseAccessGrant',
    findings,
  );

  const evidenceKeys: string[] = [];
  if (input.partyLifecycleStatus === 'active' && input.customerLifecycleStatus === 'active') {
    evidenceKeys.push('customer_active_check');
  }
  if (input.order?.creditCheckStatus === 'APPROVED_SNAPSHOT') {
    evidenceKeys.push('credit_exposure_check');
  }
  if (
    input.warehouseAccessGrant?.status === 'explicit_allowlist' &&
    input.warehouseAccessGrant.allowedWarehouseIds.includes(input.order?.fulfilmentWarehouseId as WarehouseId)
  ) {
    evidenceKeys.push('warehouse_access_grant');
  }
  if (orderResult.valid) {
    evidenceKeys.push('frozen_price_snapshot');
  }

  const fromStatus = input.order?.status;
  if (fromStatus === 'pending_approval') {
    if (!input.approvalRef) {
      findings.push(
        makeFinding(
          SalesOrderErrorCode.InvalidApprovalEvidence,
          SalesOrderFindingSeverity.Error,
          'approvalRef',
          'Confirming a pending_approval order requires valid approval evidence.',
        ),
      );
    } else {
      scanHostileInput(input.approvalRef, 'approvalRef', findings);
      validateApprovalRefInline(input.approvalRef, input.targetTenantId, 'approvalRef', findings, {
        requiredSubjectId: input.order.salesOrderId,
        requireApprovedStatus: true,
        requireSegregationOfDuties: true,
        referenceTimeIso: input.referenceTimeIso,
      });
      if (!findings.some((f) => f.code === SalesOrderErrorCode.InvalidApprovalEvidence || f.code === SalesOrderErrorCode.SegregationOfDutiesViolation || f.code === SalesOrderErrorCode.ApprovalExpired)) {
        evidenceKeys.push('approved_exception_ref');
      }
    }
  }

  const txResult = validateLifecycleTransition({
    entityType: 'sales_order',
    fromStatus,
    toStatus: 'confirmed',
    principal: input.principal,
    tenantContext: input.tenantContext,
    targetTenantId: input.targetTenantId,
    initiatorActorId: input.order?.createdByActorId,
    suppliedEvidenceKeys: evidenceKeys,
    suppliedPolicies: input.suppliedPolicies,
  });
  findings.push(...txResult.findings);

  return buildResult(findings, true);
}

export interface DispatchFulfilmentCommandInput extends BaseSalesCommandContext {
  readonly order: SalesOrderRecord;
  readonly warehouseAccessGrant: WarehouseAccessGrant | null;
  readonly fefoBatchPlanRef: string | null;
  readonly lineDispatches: readonly {
    readonly salesOrderLineId: string;
    readonly dispatchQty: bigint;
    readonly reservationId: string | null;
  }[];
}

export function validateDispatchFulfilmentCommand(
  input: DispatchFulfilmentCommandInput,
): SalesOrderValidationResult<true> {
  const findings: SalesOrderValidationFinding[] = [];
  const orderResult = validateSalesOrderRecord(input.order, {
    expectedTenantId: input.targetTenantId,
    referenceTimeIso: input.referenceTimeIso,
  });
  findings.push(...orderResult.findings);

  validateWarehouseAccessGrantInline(
    input.warehouseAccessGrant,
    input.targetTenantId,
    input.order?.fulfilmentWarehouseId ?? null,
    true,
    'warehouseAccessGrant',
    findings,
  );

  const evidenceKeys: string[] = [];
  if (isSafeId(input.fefoBatchPlanRef)) {
    evidenceKeys.push('fefo_batch_plan');
  } else {
    findings.push(
      makeFinding(
        SalesOrderErrorCode.MissingRequiredEvidence,
        SalesOrderFindingSeverity.Error,
        'fefoBatchPlanRef',
        'Dispatch requires a valid FEFO batch plan reference.',
      ),
    );
  }

  let allHaveReservation = true;
  let totalRemainingAfterDispatch = 0n;
  let dispatchValid = false;

  if (!Array.isArray(input.lineDispatches) || input.lineDispatches.length === 0) {
    findings.push(
      makeFinding(
        SalesOrderErrorCode.MissingRequiredField,
        SalesOrderFindingSeverity.Error,
        'lineDispatches',
        'Dispatch command requires at least one line dispatch.',
      ),
    );
  } else if (orderResult.valid) {
    dispatchValid = true;
    const lineById = new Map(input.order.lines.map((l) => [l.salesOrderLineId as string, l]));
    const dispatchedByLine = new Map<string, bigint>();
    const seenDispatchLineIds = new Set<string>();

    for (let i = 0; i < input.lineDispatches.length; i += 1) {
      const dp = `lineDispatches[${i}]`;
      const d = input.lineDispatches[i];
      if (!isSafeId(d.salesOrderLineId)) {
        findings.push(makeFinding(SalesOrderErrorCode.InvalidIdentifier, SalesOrderFindingSeverity.Error, `${dp}.salesOrderLineId`, 'Invalid salesOrderLineId.'));
        dispatchValid = false;
        continue;
      }
      if (seenDispatchLineIds.has(d.salesOrderLineId)) {
        findings.push(makeFinding(SalesOrderErrorCode.DuplicateReference, SalesOrderFindingSeverity.Error, `${dp}.salesOrderLineId`, 'Duplicate salesOrderLineId in dispatch command.'));
        dispatchValid = false;
        continue;
      }
      seenDispatchLineIds.add(d.salesOrderLineId);
      const orderLine = lineById.get(d.salesOrderLineId);
      if (!orderLine) {
        findings.push(makeFinding(SalesOrderErrorCode.ReferenceMismatch, SalesOrderFindingSeverity.Error, `${dp}.salesOrderLineId`, 'Dispatch references unknown order line.'));
        dispatchValid = false;
        continue;
      }
      const qty = validatePositiveQuantity(d.dispatchQty, `${dp}.dispatchQty`, findings);
      if (qty === null) {
        dispatchValid = false;
        continue;
      }
      const remaining = orderLine.orderedQty - orderLine.dispatchedQty - orderLine.cancelledQty;
      if (qty > remaining) {
        findings.push(makeFinding(SalesOrderErrorCode.QuantityInvariantViolation, SalesOrderFindingSeverity.Error, `${dp}.dispatchQty`, 'dispatchQty exceeds remaining dispatchable quantity.'));
        dispatchValid = false;
        continue;
      }
      if (!isSafeId(d.reservationId)) {
        allHaveReservation = false;
        findings.push(makeFinding(SalesOrderErrorCode.MissingRequiredEvidence, SalesOrderFindingSeverity.Error, `${dp}.reservationId`, 'Dispatch line requires valid P3.5 reservationId.'));
      } else if (orderLine.reservationId !== null && d.reservationId !== orderLine.reservationId) {
        allHaveReservation = false;
        findings.push(makeFinding(SalesOrderErrorCode.ReferenceMismatch, SalesOrderFindingSeverity.Error, `${dp}.reservationId`, 'Dispatch reservationId does not match order line reservationId.'));
      }
      dispatchedByLine.set(d.salesOrderLineId, qty);
    }

    for (const line of input.order.lines) {
      const dQty = dispatchedByLine.get(line.salesOrderLineId) ?? 0n;
      totalRemainingAfterDispatch += line.orderedQty - line.dispatchedQty - line.cancelledQty - dQty;
    }
  }

  if (dispatchValid && allHaveReservation) {
    evidenceKeys.push('reservation_id');
  }

  const targetStatus: SalesOrderStatus =
    totalRemainingAfterDispatch > 0n ? 'partially_fulfilled' : 'fulfilled';
  if (dispatchValid) {
    if (input.order.status === 'confirmed') {
      evidenceKeys.push(totalRemainingAfterDispatch > 0n ? 'dispatch_qty_lt_ordered' : 'dispatch_qty_eq_ordered');
    } else if (input.order.status === 'partially_fulfilled') {
      evidenceKeys.push(totalRemainingAfterDispatch > 0n ? 'remaining_qty_positive' : 'remaining_qty_zero');
    }
  }

  const txResult = validateLifecycleTransition({
    entityType: 'sales_order',
    fromStatus: input.order?.status,
    toStatus: targetStatus,
    principal: input.principal,
    tenantContext: input.tenantContext,
    targetTenantId: input.targetTenantId,
    suppliedEvidenceKeys: evidenceKeys,
    suppliedPolicies: input.suppliedPolicies,
  });
  findings.push(...txResult.findings);

  return buildResult(findings, true);
}

export interface InvoiceFinalizationCommandInput extends BaseSalesCommandContext {
  readonly invoice: InvoiceRecord;
  readonly linkedSale: SaleRecord;
  readonly initiatorActorId: ActorId;
  readonly approvalRef: SalesApprovalEvidenceRef | null;
}

export function validateInvoiceFinalizationCommand(
  input: InvoiceFinalizationCommandInput,
): SalesOrderValidationResult<true> {
  const findings: SalesOrderValidationFinding[] = [];
  const invResult = validateInvoiceRecord(input.invoice, {
    expectedTenantId: input.targetTenantId,
    referenceTimeIso: input.referenceTimeIso,
  });
  findings.push(...invResult.findings);

  const saleResult = validateSaleRecord(input.linkedSale, {
    expectedTenantId: input.targetTenantId,
    referenceTimeIso: input.referenceTimeIso,
  });
  findings.push(...saleResult.findings);

  if (input.invoice && input.linkedSale) {
    if (input.invoice.saleId !== input.linkedSale.saleId) {
      findings.push(makeFinding(SalesOrderErrorCode.ReferenceMismatch, SalesOrderFindingSeverity.Error, 'invoice.saleId', 'Invoice saleId does not match linked Sale.'));
    }
    if (input.linkedSale.status !== 'posted') {
      findings.push(makeFinding(SalesOrderErrorCode.IllegalLifecycleTransition, SalesOrderFindingSeverity.Error, 'linkedSale.status', 'Invoice finalization requires a posted Sale.'));
    }
    if (input.invoice.partyId !== input.linkedSale.partyId || input.invoice.customerId !== input.linkedSale.customerId) {
      findings.push(makeFinding(SalesOrderErrorCode.ReferenceMismatch, SalesOrderFindingSeverity.Error, 'invoice.customerId', 'Invoice customer/party does not match linked Sale.'));
    }
  }

  const evidenceKeys: string[] = [];
  if (isSafeId(input.invoice?.sequenceSeriesId)) {
    evidenceKeys.push('sequence_series_id');
  }
  if (isSafeId(input.invoice?.fiscalPeriodKey)) {
    evidenceKeys.push('fiscal_period_key');
  }
  if (
    invResult.valid &&
    input.invoice.lines.every((l) => isSafeId(l.taxSnapshot.taxSnapshotId))
  ) {
    evidenceKeys.push('tax_snapshot_id');
  }

  if (!input.approvalRef) {
    findings.push(
      makeFinding(
        SalesOrderErrorCode.InvalidApprovalEvidence,
        SalesOrderFindingSeverity.Error,
        'approvalRef',
        'Invoice finalization requires valid invoice_finalization approval evidence.',
      ),
    );
  } else {
    scanHostileInput(input.approvalRef, 'approvalRef', findings);
    validateApprovalRefInline(input.approvalRef, input.targetTenantId, 'approvalRef', findings, {
      requiredSubjectType: 'invoice_finalization',
      requiredSubjectId: input.invoice?.invoiceId,
      requireApprovedStatus: true,
      requireSegregationOfDuties: true,
      referenceTimeIso: input.referenceTimeIso,
    });
  }

  const txResult = validateLifecycleTransition({
    entityType: 'invoice',
    fromStatus: input.invoice?.status,
    toStatus: 'finalized',
    principal: input.principal,
    tenantContext: input.tenantContext,
    targetTenantId: input.targetTenantId,
    initiatorActorId: input.initiatorActorId,
    suppliedEvidenceKeys: evidenceKeys,
    suppliedPolicies: input.suppliedPolicies,
  });
  findings.push(...txResult.findings);

  // Also enforce P6-OD-08 (receivable posting / settlement alignment) from TX_INVOICE_AND_RECEIVABLE_POSTING
  const arGate = validateP6PolicyGates(['P6-OD-08'], input.suppliedPolicies, 'policyGates');
  findings.push(...arGate.findings);

  return buildResult(findings, true);
}

export interface ReturnAuthorizationCommandInput extends BaseSalesCommandContext {
  readonly salesReturn: SalesReturnRecord;
  readonly sourceSale: SaleRecord;
  readonly approvalRef: SalesApprovalEvidenceRef | null;
}

export function validateReturnAuthorizationCommand(
  input: ReturnAuthorizationCommandInput,
): SalesOrderValidationResult<true> {
  const findings: SalesOrderValidationFinding[] = [];
  const retResult = validateSalesReturnRecord(input.salesReturn, {
    expectedTenantId: input.targetTenantId,
    referenceTimeIso: input.referenceTimeIso,
  });
  findings.push(...retResult.findings);

  const saleResult = validateSaleRecord(input.sourceSale, {
    expectedTenantId: input.targetTenantId,
    referenceTimeIso: input.referenceTimeIso,
  });
  findings.push(...saleResult.findings);

  if (input.salesReturn && input.sourceSale) {
    if (input.salesReturn.sourceSaleId !== input.sourceSale.saleId) {
      findings.push(makeFinding(SalesOrderErrorCode.ReferenceMismatch, SalesOrderFindingSeverity.Error, 'salesReturn.sourceSaleId', 'SalesReturn sourceSaleId does not match source Sale.'));
    }
    if (input.sourceSale.status !== 'posted' && input.sourceSale.status !== 'partially_returned') {
      findings.push(makeFinding(SalesOrderErrorCode.IllegalLifecycleTransition, SalesOrderFindingSeverity.Error, 'sourceSale.status', 'Return authorization requires a posted or partially_returned Sale.'));
    }
    if (input.salesReturn.partyId !== input.sourceSale.partyId || input.salesReturn.customerId !== input.sourceSale.customerId) {
      findings.push(makeFinding(SalesOrderErrorCode.ReferenceMismatch, SalesOrderFindingSeverity.Error, 'salesReturn.customerId', 'SalesReturn customer/party does not match source Sale.'));
    }
  }

  const evidenceKeys: string[] = [];
  if (!input.approvalRef) {
    findings.push(makeFinding(SalesOrderErrorCode.InvalidApprovalEvidence, SalesOrderFindingSeverity.Error, 'approvalRef', 'Return authorization requires sales_return_approval evidence.'));
  } else {
    scanHostileInput(input.approvalRef, 'approvalRef', findings);
    const before = findings.length;
    validateApprovalRefInline(input.approvalRef, input.targetTenantId, 'approvalRef', findings, {
      requiredSubjectType: 'sales_return_approval',
      requiredSubjectId: input.salesReturn?.salesReturnId,
      requireApprovedStatus: true,
      requireSegregationOfDuties: true,
      referenceTimeIso: input.referenceTimeIso,
    });
    if (findings.length === before) {
      evidenceKeys.push('return_approval_ref');
    }
  }
  // P6-OD-07 return window policy remains unresolved — never add 'window_policy_check'

  const txResult = validateLifecycleTransition({
    entityType: 'sales_return',
    fromStatus: input.salesReturn?.status,
    toStatus: 'approved',
    principal: input.principal,
    tenantContext: input.tenantContext,
    targetTenantId: input.targetTenantId,
    initiatorActorId: input.salesReturn?.requestedByActorId,
    suppliedEvidenceKeys: evidenceKeys,
    suppliedPolicies: input.suppliedPolicies,
  });
  findings.push(...txResult.findings);

  return buildResult(findings, true);
}

export interface CreditNoteAuthorizationCommandInput extends BaseSalesCommandContext {
  readonly creditNote: CreditNoteRecord;
  readonly targetInvoice: InvoiceRecord;
  readonly initiatorActorId: ActorId;
  readonly approvalRef: SalesApprovalEvidenceRef | null;
}

export function validateCreditNoteAuthorizationCommand(
  input: CreditNoteAuthorizationCommandInput,
): SalesOrderValidationResult<true> {
  const findings: SalesOrderValidationFinding[] = [];
  const cnResult = validateCreditNoteRecord(input.creditNote, {
    expectedTenantId: input.targetTenantId,
    referenceTimeIso: input.referenceTimeIso,
  });
  findings.push(...cnResult.findings);

  const invResult = validateInvoiceRecord(input.targetInvoice, {
    expectedTenantId: input.targetTenantId,
    referenceTimeIso: input.referenceTimeIso,
  });
  findings.push(...invResult.findings);

  if (input.creditNote && input.targetInvoice) {
    if (input.creditNote.targetInvoiceId !== input.targetInvoice.invoiceId) {
      findings.push(makeFinding(SalesOrderErrorCode.ReferenceMismatch, SalesOrderFindingSeverity.Error, 'creditNote.targetInvoiceId', 'CreditNote targetInvoiceId does not match target Invoice.'));
    }
    if (!INVOICE_FINALIZED_OR_LATER_SET.has(input.targetInvoice.status)) {
      findings.push(makeFinding(SalesOrderErrorCode.IllegalLifecycleTransition, SalesOrderFindingSeverity.Error, 'targetInvoice.status', 'CreditNote can only be authorized against a finalized/paid invoice.'));
    }
    if (input.creditNote.partyId !== input.targetInvoice.partyId || input.creditNote.customerId !== input.targetInvoice.customerId) {
      findings.push(makeFinding(SalesOrderErrorCode.ReferenceMismatch, SalesOrderFindingSeverity.Error, 'creditNote.customerId', 'CreditNote customer/party does not match target Invoice.'));
    }
  }

  const evidenceKeys: string[] = [];
  if (isSafeId(input.creditNote?.sequenceSeriesId)) {
    evidenceKeys.push('sequence_series_id');
  }
  if (isSafeId(input.creditNote?.fiscalPeriodKey)) {
    evidenceKeys.push('fiscal_period_key');
  }
  if (!input.approvalRef) {
    findings.push(makeFinding(SalesOrderErrorCode.InvalidApprovalEvidence, SalesOrderFindingSeverity.Error, 'approvalRef', 'CreditNote authorization requires credit_note_approval evidence.'));
  } else {
    scanHostileInput(input.approvalRef, 'approvalRef', findings);
    const before = findings.length;
    validateApprovalRefInline(input.approvalRef, input.targetTenantId, 'approvalRef', findings, {
      requiredSubjectType: 'credit_note_approval',
      requiredSubjectId: input.creditNote?.creditNoteId,
      requireApprovedStatus: true,
      requireSegregationOfDuties: true,
      referenceTimeIso: input.referenceTimeIso,
    });
    if (findings.length === before) {
      evidenceKeys.push('credit_note_approval_ref');
    }
  }

  const txResult = validateLifecycleTransition({
    entityType: 'credit_note',
    fromStatus: input.creditNote?.status,
    toStatus: 'issued',
    principal: input.principal,
    tenantContext: input.tenantContext,
    targetTenantId: input.targetTenantId,
    initiatorActorId: input.initiatorActorId,
    suppliedEvidenceKeys: evidenceKeys,
    suppliedPolicies: input.suppliedPolicies,
  });
  findings.push(...txResult.findings);

  return buildResult(findings, true);
}

// Re-export PARTY_GOVERNANCE_NON_CLAIMS check helper only via read-only type reference
export const SALES_ORDER_VALIDATOR_NON_CLAIMS_PARITY_VERIFIED: boolean =
  Object.keys(PARTY_GOVERNANCE_NON_CLAIMS).every(
    (k) =>
      (SALES_ORDER_ARCHITECTURE_NON_CLAIMS as unknown as Record<string, unknown>)[k] ===
      (PARTY_GOVERNANCE_NON_CLAIMS as unknown as Record<string, unknown>)[k],
  );
