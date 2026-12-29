/**
 * P9.17 — Cash, Expense & Settlement Reconciliation Contracts for DISTROVA Van Sales.
 *
 * Pure, DB-agnostic, isomorphic TypeScript contracts defining deterministic,
 * exact integer-paisa (`BigInt` `PaisaAmount`, `PKR`) reconciliation of opening
 * van cash, customer cash/non-cash collection declarations, P6 receipt references,
 * approved/verified expense payments, refunds, cash handovers, closing physical
 * cash count, and daily settlement governance.
 *
 * VERIFIED UPSTREAM REALITY (EVIDENCE GAP):
 * - `server/sales/` contains 10 modules and NO live `PaymentReceipt` issuance service,
 *   NO AR/Khata posting service, NO GL/AP ledger service, and NO live settlement engine.
 * - `PaymentReceiptId`, `PaymentMethod`, `CreditNoteId`, `InvoiceId`, and
 *   `SalesReturnId` are reused from `./salesOrderContracts.ts` without inventing
 *   missing upstream services.
 * - NO `EmployeeId` authority exists in P5; driver/collector identity reuses
 *   `ActorId` and optional `PartyId` (`./partyIdentityContracts.ts`).
 *
 * RECONCILIATION EQUATIONS (EXACT INTEGER PAISA / BIGINT ONLY):
 *   Expected closing cash =
 *       Opening cash (authoritative_confirmed)
 *     + Verified cash receipts (paymentMethod === 'cash', authoritative_confirmed)
 *     - Verified cash expenses paid from van cash (paymentMethod === 'cash', paidFromVanCash === true, authoritative_confirmed)
 *     - Verified cash refunds (paymentMethod === 'cash', authoritative_confirmed)
 *     - Verified cash handovers (paymentMethod === 'cash', authoritative_confirmed)
 *
 *   Observed cash variance = Physical closing cash - Expected closing cash
 *
 * STRICT SEPARATION:
 * - Declared, evidenced, verified_ref, and authoritative_confirmed amounts are
 *   kept strictly separate.
 * - Non-cash collections NEVER enter physical cash.
 * - Unverified expenses, pending refunds, unconfirmed handovers, screenshots, and
 *   driver declarations NEVER alter expected closing cash.
 * - A readiness status (`READY_FOR_AUTHORIZED_SETTLEMENT`) NEVER implies `SETTLED`.
 * - `SETTLED` requires an explicit authoritative confirmation reference.
 *
 * Deep-import only; `src/shared/index.ts` is intentionally NOT modified.
 */

import {
  AiAuthorityLevel,
  DomainId,
  MONEY_DECIMALS,
  PAISA_PER_UNIT,
} from './constants.ts';
import {
  MAX_COST_PAISA,
  SUPPORTED_COST_CURRENCY,
  type SupportedCostCurrency,
} from './costEvidenceContracts.ts';
import type { VehicleRefId } from './custodyContracts.ts';
import {
  DELIVERY_LOCK_SUB_TIER,
  type DriverSettlementId,
} from './deliveryContracts.ts';
import type { PaisaAmount } from './money.ts';
import type { CustomerId, PartyId } from './partyIdentityContracts.ts';
import type {
  CreditNoteId,
  InvoiceId,
  PaymentMethod,
  PaymentReceiptId,
  SalesReturnId,
} from './salesOrderContracts.ts';
import type { ActorId, ActorKind, PermissionCode, TenantId } from './security.ts';
import type { VanCashCollectionId } from './vanCashCollectionContracts.ts';
import type { VanCustomerReturnId } from './vanCustomerReturnsContracts.ts';
import type { VanExpenseDeclarationId } from './vanExpenseContracts.ts';
import type { VanOfflineOperationId } from './vanOfflineSyncContracts.ts';
import {
  VAN_SALES_LOCK_SUB_TIER_PROPOSED,
  type AdapterAvailabilityState,
  type VanCashReconciliationId,
  type VanStockReconciliationId,
  type VanTripId,
  type VanTripSettlementId,
} from './vanSalesContracts.ts';
import type { VanStockReconSessionId } from './vanStockReconciliationContracts.ts';
import { WAREHOUSE_AUTHORITY_MAP } from './warehouseReliabilityContracts.ts';

export const VAN_SETTLEMENT_RECON_CONTRACT_VERSION = 'p9.17.v1' as const;
export const VAN_SETTLEMENT_CURRENCY: SupportedCostCurrency = SUPPORTED_COST_CURRENCY;
export const VAN_SETTLEMENT_MONEY_DECIMALS = MONEY_DECIMALS;
export const VAN_SETTLEMENT_PAISA_PER_UNIT = PAISA_PER_UNIT;
export const MAX_SAFE_SETTLEMENT_PAISA = MAX_COST_PAISA;
export const MAX_SETTLEMENT_TXNS = 1_000 as const;
export const MAX_SETTLEMENT_EVIDENCE_PER_TXN = 20 as const;
export const MAX_SETTLEMENT_TEXT_LENGTH = 512 as const;

// ---------------------------------------------------------------------------
// Branded P9.17 Identifiers
// ---------------------------------------------------------------------------

declare const vanSettlementSessionIdBrand: unique symbol;
declare const vanSettlementTxnIdBrand: unique symbol;
declare const vanSettlementEvidenceIdBrand: unique symbol;
declare const vanSettlementHandoverIdBrand: unique symbol;
declare const vanSettlementAuthConfIdBrand: unique symbol;
declare const vanSettlementReviewIdBrand: unique symbol;

export type VanSettlementSessionId = string & { readonly [vanSettlementSessionIdBrand]: true };
export type VanSettlementTxnId = string & { readonly [vanSettlementTxnIdBrand]: true };
export type VanSettlementEvidenceId = string & { readonly [vanSettlementEvidenceIdBrand]: true };
export type VanSettlementHandoverId = string & { readonly [vanSettlementHandoverIdBrand]: true };
export type VanSettlementAuthorityConfirmationId = string & {
  readonly [vanSettlementAuthConfIdBrand]: true;
};
export type VanSettlementReviewId = string & { readonly [vanSettlementReviewIdBrand]: true };

export const asVanSettlementSessionId = (v: string): VanSettlementSessionId =>
  v as VanSettlementSessionId;
export const asVanSettlementTxnId = (v: string): VanSettlementTxnId => v as VanSettlementTxnId;
export const asVanSettlementEvidenceId = (v: string): VanSettlementEvidenceId =>
  v as VanSettlementEvidenceId;
export const asVanSettlementHandoverId = (v: string): VanSettlementHandoverId =>
  v as VanSettlementHandoverId;
export const asVanSettlementAuthorityConfirmationId = (
  v: string,
): VanSettlementAuthorityConfirmationId => v as VanSettlementAuthorityConfirmationId;
export const asVanSettlementReviewId = (v: string): VanSettlementReviewId =>
  v as VanSettlementReviewId;

// ---------------------------------------------------------------------------
// Explicit Non-Claims & Preserved Authority Boundaries
// ---------------------------------------------------------------------------

export interface VanSettlementReconNonClaims {
  readonly domainId: DomainId;
  readonly aiAuthorityLevel: AiAuthorityLevel;
  readonly deliveryLockSubTier: typeof DELIVERY_LOCK_SUB_TIER;
  readonly proposedVanSalesLockSubTier: typeof VAN_SALES_LOCK_SUB_TIER_PROPOSED;
  readonly warehousePostingFlag: 'WAREHOUSE_POSTING_DISABLED';
  readonly soleStockAuthority: typeof WAREHOUSE_AUTHORITY_MAP.soleStockAuthority;
  readonly soleReservationAuthority: typeof WAREHOUSE_AUTHORITY_MAP.soleReservationAuthority;
  readonly soleSalesDemandAuthority: typeof WAREHOUSE_AUTHORITY_MAP.soleSalesDemandAuthority;
  readonly issuesReceipts: false;
  readonly postsPayments: false;
  readonly updatesCustomerKhata: false;
  readonly postsGlOrArEntries: false;
  readonly approvesExpenses: false;
  readonly authorizesRefunds: false;
  readonly modifiesSupplierOrCustomerBalances: false;
  readonly treatsCashDeclarationsAsReceipts: false;
  readonly treatsSettlementReadinessAsSettlement: false;
  readonly deductsShortagesFromEmployeePay: false;
  readonly autoResolvesFinancialDiscrepancies: false;
  readonly bypassesServerAuthOrIdempotency: false;
  readonly isLiveSettlement: false;
  readonly isPersisted: false;
  readonly enablesWarehousePosting: false;
}

export const VAN_SETTLEMENT_RECON_NON_CLAIMS: VanSettlementReconNonClaims = Object.freeze({
  domainId: DomainId.CoreDistribution,
  aiAuthorityLevel: AiAuthorityLevel.None,
  deliveryLockSubTier: DELIVERY_LOCK_SUB_TIER,
  proposedVanSalesLockSubTier: VAN_SALES_LOCK_SUB_TIER_PROPOSED,
  warehousePostingFlag: 'WAREHOUSE_POSTING_DISABLED' as const,
  soleStockAuthority: WAREHOUSE_AUTHORITY_MAP.soleStockAuthority,
  soleReservationAuthority: WAREHOUSE_AUTHORITY_MAP.soleReservationAuthority,
  soleSalesDemandAuthority: WAREHOUSE_AUTHORITY_MAP.soleSalesDemandAuthority,
  issuesReceipts: false as const,
  postsPayments: false as const,
  updatesCustomerKhata: false as const,
  postsGlOrArEntries: false as const,
  approvesExpenses: false as const,
  authorizesRefunds: false as const,
  modifiesSupplierOrCustomerBalances: false as const,
  treatsCashDeclarationsAsReceipts: false as const,
  treatsSettlementReadinessAsSettlement: false as const,
  deductsShortagesFromEmployeePay: false as const,
  autoResolvesFinancialDiscrepancies: false as const,
  bypassesServerAuthOrIdempotency: false as const,
  isLiveSettlement: false as const,
  isPersisted: false as const,
  enablesWarehousePosting: false as const,
});

export const VAN_SETTLEMENT_RECON_PERMISSIONS = Object.freeze({
  VIEW: `${DomainId.CoreDistribution}:van:settlement_recon:view` as PermissionCode,
  PREPARE: `${DomainId.CoreDistribution}:van:settlement_recon:prepare` as PermissionCode,
  REVIEW: `${DomainId.CoreDistribution}:van:settlement_recon:review` as PermissionCode,
  ESCALATE: `${DomainId.CoreDistribution}:van:settlement_recon:escalate` as PermissionCode,
});

// ---------------------------------------------------------------------------
// Payment Methods, Verification Tiers, Transaction Kinds & Classifications
// ---------------------------------------------------------------------------

export const NON_CASH_PAYMENT_METHODS: ReadonlySet<PaymentMethod> = new Set<PaymentMethod>([
  'bank_transfer',
  'cheque',
  'digital_wallet',
  'other_unverified',
]);

export const VAN_SETTLEMENT_VERIFICATION_TIERS = Object.freeze([
  'declared',
  'evidenced',
  'verified_ref',
  'authoritative_confirmed',
] as const);

export type VanSettlementVerificationTier = (typeof VAN_SETTLEMENT_VERIFICATION_TIERS)[number];

export const VAN_SETTLEMENT_TXN_KINDS = Object.freeze([
  'opening_cash',
  'collection_declaration',
  'p6_receipt_ref',
  'expense_declaration',
  'verified_expense_payment',
  'refund_pending',
  'verified_cash_refund',
  'handover_declaration',
  'confirmed_cash_handover',
  'closing_physical_cash',
] as const);

export type VanSettlementTxnKind = (typeof VAN_SETTLEMENT_TXN_KINDS)[number];

export const VAN_SETTLEMENT_EVIDENCE_KINDS = Object.freeze([
  'payment_screenshot_ref',
  'customer_acknowledgement_ref',
  'deposit_slip_ref',
  'expense_receipt_ref',
  'handover_voucher_ref',
  'physical_cash_count_sheet_ref',
  'p6_receipt_query_ref',
  'refund_voucher_ref',
] as const);

export type VanSettlementEvidenceKind = (typeof VAN_SETTLEMENT_EVIDENCE_KINDS)[number];

export const VAN_SETTLEMENT_CLASSIFICATIONS = Object.freeze([
  'matched_collection_and_receipt',
  'unmatched_collection_declaration',
  'missing_receipt_reference',
  'duplicate_collection',
  'amount_mismatch',
  'payment_method_mismatch',
  'tenant_mismatch',
  'customer_reference_mismatch',
  'pending_receipt_verification',
  'non_cash_payment',
  'matched_expense_and_payment_ref',
  'unverified_expense_payment',
  'pending_refund',
  'confirmed_cash_handover',
  'unconfirmed_handover',
  'duplicate_transaction_evidence',
  'unknown_financial_outcome',
] as const);

export type VanSettlementTxnClassification = (typeof VAN_SETTLEMENT_CLASSIFICATIONS)[number];

// ---------------------------------------------------------------------------
// Daily Settlement Lifecycle & Roles
// ---------------------------------------------------------------------------

export const VAN_SETTLEMENT_STATUSES = Object.freeze([
  'DRAFT',
  'READY_FOR_REVIEW',
  'RECONCILIATION_REQUIRED',
  'DISCREPANCY_DETECTED',
  'AWAITING_AUTHORITY_VERIFICATION',
  'READY_FOR_AUTHORIZED_SETTLEMENT',
  'SETTLED',
  'REJECTED',
  'CANCELLED',
] as const);

export type VanSettlementStatus = (typeof VAN_SETTLEMENT_STATUSES)[number];

export const VAN_SETTLEMENT_TERMINAL_STATUSES: ReadonlySet<VanSettlementStatus> =
  new Set<VanSettlementStatus>(['SETTLED', 'REJECTED', 'CANCELLED']);

export const VAN_SETTLEMENT_TRANSITION_RULES: Readonly<
  Record<VanSettlementStatus, readonly VanSettlementStatus[]>
> = Object.freeze({
  DRAFT: Object.freeze(['READY_FOR_REVIEW', 'RECONCILIATION_REQUIRED', 'CANCELLED'] as const),
  READY_FOR_REVIEW: Object.freeze([
    'RECONCILIATION_REQUIRED',
    'DISCREPANCY_DETECTED',
    'AWAITING_AUTHORITY_VERIFICATION',
    'REJECTED',
    'CANCELLED',
  ] as const),
  RECONCILIATION_REQUIRED: Object.freeze([
    'READY_FOR_REVIEW',
    'DISCREPANCY_DETECTED',
    'AWAITING_AUTHORITY_VERIFICATION',
    'CANCELLED',
  ] as const),
  DISCREPANCY_DETECTED: Object.freeze([
    'RECONCILIATION_REQUIRED',
    'AWAITING_AUTHORITY_VERIFICATION',
    'REJECTED',
    'CANCELLED',
  ] as const),
  AWAITING_AUTHORITY_VERIFICATION: Object.freeze([
    'DISCREPANCY_DETECTED',
    'READY_FOR_AUTHORIZED_SETTLEMENT',
    'REJECTED',
  ] as const),
  READY_FOR_AUTHORIZED_SETTLEMENT: Object.freeze([
    'SETTLED',
    'DISCREPANCY_DETECTED',
    'REJECTED',
  ] as const),
  SETTLED: Object.freeze([] as const),
  REJECTED: Object.freeze([] as const),
  CANCELLED: Object.freeze([] as const),
});

export type VanSettlementActorRole =
  | 'driver'
  | 'salesman'
  | 'cashier'
  | 'accountant'
  | 'supervisor'
  | 'finance_controller'
  | 'auditor';

export const VAN_SETTLEMENT_TRANSITION_ROLES: ReadonlySet<VanSettlementActorRole> =
  new Set<VanSettlementActorRole>(['cashier', 'accountant', 'supervisor', 'finance_controller']);

// ---------------------------------------------------------------------------
// Stable Error Codes
// ---------------------------------------------------------------------------

export enum VanSettlementReconErrorCode {
  AuthorityUnavailable = 'VSRN_AUTHORITY_UNAVAILABLE',
  MalformedInput = 'VSRN_MALFORMED_INPUT',
  HostileInput = 'VSRN_HOSTILE_INPUT',
  FinancialBypassForbidden = 'VSRN_FINANCIAL_BYPASS_FORBIDDEN',
  NonClaimBoundaryBreach = 'VSRN_NON_CLAIM_BOUNDARY_BREACH',
  AiActorForbidden = 'VSRN_AI_ACTOR_FORBIDDEN',
  TenantMismatch = 'VSRN_TENANT_MISMATCH',
  VehicleMismatch = 'VSRN_VEHICLE_MISMATCH',
  InvalidCurrency = 'VSRN_INVALID_CURRENCY',
  InvalidMoneyType = 'VSRN_INVALID_MONEY_TYPE',
  NegativeAmountForbidden = 'VSRN_NEGATIVE_AMOUNT_FORBIDDEN',
  AmountOverflow = 'VSRN_AMOUNT_OVERFLOW',
  DuplicateTxnId = 'VSRN_DUPLICATE_TXN_ID',
  DuplicateReceiptRef = 'VSRN_DUPLICATE_RECEIPT_REF',
  DuplicateEvidenceDigest = 'VSRN_DUPLICATE_EVIDENCE_DIGEST',
  ConflictingAmountDeclaration = 'VSRN_CONFLICTING_AMOUNT_DECLARATION',
  DeclarationAsAuthoritative = 'VSRN_DECLARATION_AS_AUTHORITATIVE',
  UnverifiedExpenseAsCashOutflow = 'VSRN_UNVERIFIED_EXPENSE_AS_OUTFLOW',
  PendingRefundAsCompleted = 'VSRN_PENDING_REFUND_AS_COMPLETED',
  UnconfirmedHandoverAsReceived = 'VSRN_UNCONFIRMED_HANDOVER_AS_RECEIVED',
  NonCashInPhysicalCash = 'VSRN_NON_CASH_IN_PHYSICAL_CASH',
  PaymentMethodMismatch = 'VSRN_PAYMENT_METHOD_MISMATCH',
  CustomerRefMismatch = 'VSRN_CUSTOMER_REF_MISMATCH',
  MissingReceiptRef = 'VSRN_MISSING_RECEIPT_REF',
  InvalidTimestamp = 'VSRN_INVALID_TIMESTAMP',
  InvalidChronology = 'VSRN_INVALID_CHRONOLOGY',
  IllegalTransition = 'VSRN_ILLEGAL_TRANSITION',
  TerminalStateLocked = 'VSRN_TERMINAL_STATE_LOCKED',
  StaleVersion = 'VSRN_STALE_VERSION',
  UnauthorizedTransitionRole = 'VSRN_UNAUTHORIZED_TRANSITION_ROLE',
  MissingTransitionReason = 'VSRN_MISSING_TRANSITION_REASON',
  SettlementWithoutAuthorityConfirmation = 'VSRN_SETTLEMENT_WITHOUT_AUTHORITY_CONF',
  TxnLimitExceeded = 'VSRN_TXN_LIMIT_EXCEEDED',
}

// ---------------------------------------------------------------------------
// Core Settlement Reconciliation Contracts
// ---------------------------------------------------------------------------

export interface VanSettlementAuthorityAvailability {
  readonly p6ReceiptAuthorityAdapter: AdapterAvailabilityState;
  readonly p6PaymentPostingAdapter: AdapterAvailabilityState;
  readonly p6ExpenseApprovalAdapter: AdapterAvailabilityState;
  readonly p6RefundAuthorityAdapter: AdapterAvailabilityState;
  readonly cashierHandoverAdapter: AdapterAvailabilityState;
  readonly auditSinkAdapter: AdapterAvailabilityState;
  readonly isLiveSettlementEnabled: false;
  readonly reason: string | null;
}

export interface VanSettlementEvidenceRef {
  readonly evidenceId: VanSettlementEvidenceId;
  readonly tenantId: TenantId;
  readonly kind: VanSettlementEvidenceKind;
  readonly referenceId: string;
  readonly digestSha256: string;
  readonly capturedAtUtc: string;
  /** Evidence (e.g., screenshot / ack) is NEVER an authoritative P6 receipt. */
  readonly isAuthoritativeReceipt: false;
}

export interface VanSettlementTxnEntry {
  readonly txnId: VanSettlementTxnId;
  readonly tenantId: TenantId;
  readonly vehicleRefId: VehicleRefId;
  readonly collectorActorId: ActorId;
  readonly collectorPartyId: PartyId | null;
  readonly customerId: CustomerId | null;
  readonly kind: VanSettlementTxnKind;
  readonly paymentMethod: PaymentMethod;
  readonly currency: SupportedCostCurrency;
  /** Exact non-negative integer paisa (`BigInt` `PaisaAmount`). */
  readonly amountPaisa: PaisaAmount;
  readonly verificationTier: VanSettlementVerificationTier;
  /** For expenses: true only when physically paid from van cash drawer. */
  readonly paidFromVanCash: boolean;
  /** True when upstream financial outcome is ambiguous/timeout. */
  readonly isUnknownOutcome: boolean;
  readonly occurredAtUtc: string;
  readonly evidenceRefs: readonly VanSettlementEvidenceRef[];
  /** Matching / upstream references (never silently merged). */
  readonly matchedTxnId?: VanSettlementTxnId | null;
  readonly collectionDeclarationId?: VanCashCollectionId | null;
  readonly p6ReceiptId?: PaymentReceiptId | null;
  readonly invoiceId?: InvoiceId | null;
  readonly expenseDeclarationId?: VanExpenseDeclarationId | null;
  readonly customerReturnId?: VanCustomerReturnId | null;
  readonly salesReturnId?: SalesReturnId | null;
  readonly creditNoteId?: CreditNoteId | null;
  readonly handoverId?: VanSettlementHandoverId | null;
  readonly offlineOperationId?: VanOfflineOperationId | null;
}

export interface VanSettlementAuthorityConfirmationRef {
  readonly confirmationId: VanSettlementAuthorityConfirmationId;
  readonly sessionId: VanSettlementSessionId;
  readonly tenantId: TenantId;
  readonly currency: SupportedCostCurrency;
  readonly confirmedNetCashPaisa: PaisaAmount;
  readonly confirmationDigestSha256: string;
  readonly confirmedByActorId: ActorId;
  readonly confirmedAtUtc: string;
  readonly isAuthoritativeConfirmation: true;
  readonly p6DriverSettlementId?: DriverSettlementId | null;
}

export interface VanSettlementReviewMetadata {
  readonly reviewId: VanSettlementReviewId;
  readonly reviewerActorId: ActorId | null;
  readonly reviewerRole: VanSettlementActorRole | null;
  readonly escalatedToActorId: ActorId | null;
  readonly escalationReason: string | null;
  readonly reviewedAtUtc: string | null;
  readonly notes: string | null;
}

export interface VanSettlementSessionRecord {
  readonly contractVersion: typeof VAN_SETTLEMENT_RECON_CONTRACT_VERSION;
  readonly sessionId: VanSettlementSessionId;
  readonly settlementId: VanTripSettlementId;
  readonly cashReconciliationId: VanCashReconciliationId;
  readonly stockReconciliationId: VanStockReconciliationId | null;
  readonly stockReconSessionId: VanStockReconSessionId | null;
  readonly tenantId: TenantId;
  readonly vanTripId: VanTripId;
  readonly vehicleRefId: VehicleRefId;
  readonly collectorActorId: ActorId;
  readonly collectorPartyId: PartyId | null;
  readonly currency: SupportedCostCurrency;
  readonly version: number;
  readonly status: VanSettlementStatus;
  readonly openedAtUtc: string;
  readonly closedAtUtc: string;
  readonly preparedByActorId: ActorId;
  readonly preparedByActorKind: ActorKind;
  readonly transactions: readonly VanSettlementTxnEntry[];
  readonly authorityConfirmationRef: VanSettlementAuthorityConfirmationRef | null;
  readonly review: VanSettlementReviewMetadata | null;
  readonly authorityNonClaims: VanSettlementReconNonClaims;
  readonly metadata?: Readonly<Record<string, unknown>> | null;
}

export interface VanSettlementTxnEvaluation {
  readonly txnId: VanSettlementTxnId;
  readonly kind: VanSettlementTxnKind;
  readonly paymentMethod: PaymentMethod;
  readonly amountPaisa: PaisaAmount;
  readonly verificationTier: VanSettlementVerificationTier;
  readonly includedInExpectedCash: boolean;
  readonly classifications: readonly VanSettlementTxnClassification[];
}

export interface VanSettlementReconciliationResult {
  readonly contractVersion: typeof VAN_SETTLEMENT_RECON_CONTRACT_VERSION;
  readonly sessionId: VanSettlementSessionId;
  readonly tenantId: TenantId;
  readonly vehicleRefId: VehicleRefId;
  readonly currency: SupportedCostCurrency;
  readonly status: VanSettlementStatus;
  /** Authoritative cash-equation components (exact BigInt paisa). */
  readonly openingCashPaisa: PaisaAmount;
  readonly verifiedCashReceiptsPaisa: PaisaAmount;
  readonly verifiedCashExpensesPaisa: PaisaAmount;
  readonly verifiedCashRefundsPaisa: PaisaAmount;
  readonly verifiedCashHandoversPaisa: PaisaAmount;
  readonly expectedClosingCashPaisa: PaisaAmount | null;
  readonly physicalClosingCashPaisa: PaisaAmount | null;
  /** Observed cash variance = Physical closing cash - Expected closing cash. */
  readonly cashVariancePaisa: PaisaAmount | null;
  /** Strictly separated non-cash & unverified/pending declared totals. */
  readonly nonCashDeclaredPaisa: PaisaAmount;
  readonly nonCashVerifiedRefPaisa: PaisaAmount;
  readonly unverifiedCollectionDeclaredPaisa: PaisaAmount;
  readonly unverifiedExpenseDeclaredPaisa: PaisaAmount;
  readonly pendingRefundPaisa: PaisaAmount;
  readonly unconfirmedHandoverPaisa: PaisaAmount;
  readonly countsByClassification: Readonly<Record<VanSettlementTxnClassification, number>>;
  readonly txnEvaluations: readonly VanSettlementTxnEvaluation[];
  readonly hasDiscrepancies: boolean;
  readonly hasUnknownOutcomes: boolean;
  readonly isBalancedEvidence: boolean;
  readonly isAuthoritativelySettled: false;
  readonly issuesReceipts: false;
  readonly postsPaymentsOrLedger: false;
  readonly deductsFromEmployeePay: false;
  readonly authorityNonClaims: VanSettlementReconNonClaims;
}

export interface TransitionVanSettlementRequest {
  readonly sessionId: VanSettlementSessionId;
  readonly tenantId: TenantId;
  readonly fromStatus: VanSettlementStatus;
  readonly toStatus: VanSettlementStatus;
  readonly expectedVersion: number;
  readonly currentVersion: number;
  readonly actorId: ActorId;
  readonly actorKind: ActorKind;
  readonly actorRole: VanSettlementActorRole;
  readonly hasDiscrepancies: boolean;
  readonly hasValidAuthorityConfirmation: boolean;
  readonly transitionAtUtc: string;
  readonly reason: string;
}
