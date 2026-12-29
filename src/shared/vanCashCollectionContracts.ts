/**
 * P9.12 — Cash Collection & Receipt Integration Contracts.
 *
 * Pure, DB-agnostic, isomorphic TypeScript contracts capturing and validating
 * van-sales cash/non-cash collection declarations, allocations, evidence,
 * offline replay metadata, discrepancies, and daily declared summaries for
 * non-authoritative P6 receipt revalidation readiness.
 *
 * REUSED CANONICAL AUTHORITIES (ZERO DUPLICATION):
 * - Platform Security: `TenantId`, `ActorId`, `ActorKind`, `PermissionCode` (`./security.ts`)
 * - Money & Currency: `PaisaAmount` (`./money.ts`), `SUPPORTED_COST_CURRENCY`,
 *   `SupportedCostCurrency`, `MAX_COST_PAISA` (`./costEvidenceContracts.ts`),
 *   `MONEY_DECIMALS`, `PAISA_PER_UNIT`, `AiAuthorityLevel`, `DomainId` (`./constants.ts`)
 * - P5 Identity: `PartyId`, `CustomerId` (`./partyIdentityContracts.ts`), `OutletId` (`./outletIdentityContracts.ts`)
 * - P6 Sales & Payment Refs: `SalesOrderId`, `InvoiceId`, `PaymentMethod`,
 *   `PaymentReceiptId`, `PaymentAllocationId` (`./salesOrderContracts.ts`)
 *   (NOTE: P6 live `PaymentReceipt` and AR/Khata posting services are NOT implemented
 *   in `server/sales/`; only contract types/validators exist.)
 * - P7 Authority Map: `WAREHOUSE_AUTHORITY_MAP` (`./warehouseReliabilityContracts.ts`)
 * - P8 Delivery & Collection Refs: `DELIVERY_LOCK_SUB_TIER` (`'5.75'`),
 *   `CollectionDeclarationId`, `ExpectedCollectionId`, `DriverSettlementId`,
 *   `DeliveryTripId`, `DeliveryTripStopId`, `DeliveryAttemptId`, `DeliveryOfflineOpId`
 *   (`./deliveryContracts.ts`), `CollectionEvidenceKind`, `NonCashInstrumentKind`
 *   (`./deliveryCollectionContracts.ts`)
 * - P9.02 / P9.04 / P9.11: `VAN_SALES_LOCK_SUB_TIER_PROPOSED` (`'5.85'`),
 *   `AdapterAvailabilityState`, `CustomerVisitId`, `VanCashReconciliationId`,
 *   `VanTripId`, `CustomerRefVerificationState`, `VanDeliveryConfirmationId`
 *
 * FIVE STRICTLY SEPARATED LAYERS (NEVER COLLAPSED):
 * 1. Collector declaration (`CollectorCollectionDeclaration`)
 * 2. Customer acknowledgement (`CustomerCollectionAcknowledgement`)
 * 3. Evidence of payment (`CollectionPaymentEvidenceRef`)
 * 4. Authoritative P6 receipt (`P6ReceiptAuthorityNonClaim` — ALWAYS non-authoritative in P9.12)
 * 5. Actual financial posting (`FinancialPostingNonClaim` — ALWAYS null/false in P9.12)
 *
 * STRICT NON-CLAIM BOUNDARIES:
 * - `READY_FOR_P6_REVALIDATION` is ONLY a readiness status, NEVER a receipt or approval.
 * - NEVER creates receipts, marks invoices paid, modifies Khata/balances, posts
 *   cash/bank/ledger transactions, or authorizes refunds or credit notes.
 * - Preserves `DELIVERY_LOCK_SUB_TIER = '5.75'`, `WAREHOUSE_POSTING_DISABLED`, `NO_AI`.
 * - Deep-import only; `src/shared/index.ts` is intentionally NOT modified.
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
import type {
  CollectionEvidenceKind,
  NonCashInstrumentKind,
} from './deliveryCollectionContracts.ts';
import {
  DELIVERY_LOCK_SUB_TIER,
  type CollectionDeclarationId,
  type DeliveryAttemptId,
  type DeliveryOfflineOpId,
  type DeliveryTripId,
  type DeliveryTripStopId,
  type DriverSettlementId,
  type ExpectedCollectionId,
} from './deliveryContracts.ts';
import type { PaisaAmount } from './money.ts';
import type { OutletId } from './outletIdentityContracts.ts';
import type { CustomerId, PartyId } from './partyIdentityContracts.ts';
import type { CustomerRefVerificationState } from './routeTerritoryContracts.ts';
import type {
  InvoiceId,
  PaymentAllocationId,
  PaymentMethod,
  PaymentReceiptId,
  SalesOrderId,
} from './salesOrderContracts.ts';
import type { ActorId, ActorKind, PermissionCode, TenantId } from './security.ts';
import type { VanDeliveryConfirmationId } from './vanDeliveryConfirmationContracts.ts';
import {
  VAN_SALES_LOCK_SUB_TIER_PROPOSED,
  type AdapterAvailabilityState,
  type CustomerVisitId,
  type VanCashReconciliationId,
  type VanTripId,
} from './vanSalesContracts.ts';
import { WAREHOUSE_AUTHORITY_MAP } from './warehouseReliabilityContracts.ts';

// ---------------------------------------------------------------------------
// Version, Limits, Currency & Governance Non-Claims
// ---------------------------------------------------------------------------

export const VAN_CASH_COLLECTION_VERSION = 'p9.12.v1' as const;
export const VAN_CASH_COLLECTION_CURRENCY: SupportedCostCurrency = SUPPORTED_COST_CURRENCY;
export const VAN_CASH_COLLECTION_MONEY_DECIMALS = MONEY_DECIMALS;
export const VAN_CASH_COLLECTION_PAISA_PER_UNIT = PAISA_PER_UNIT;
export const VAN_CASH_COLLECTION_PRESERVED_LOCK_SUB_TIER = DELIVERY_LOCK_SUB_TIER;
export const VAN_CASH_COLLECTION_PROPOSED_LOCK_SUB_TIER = VAN_SALES_LOCK_SUB_TIER_PROPOSED;

/** Explicit integer paisa overflow ceiling aligned with `MAX_COST_PAISA` (signed 64-bit BIGINT). */
export const MAX_SAFE_PAISA_AMOUNT = MAX_COST_PAISA;
export const MAX_COLLECTION_ALLOCATIONS = 100 as const;
export const MAX_COLLECTION_EVIDENCE_REFS = 30 as const;
export const MAX_COLLECTION_DISCREPANCIES = 20 as const;
export const MAX_DAILY_SUMMARY_ITEMS = 1_000 as const;
export const MAX_COLLECTION_TEXT_LENGTH = 512 as const;
export const MAX_EVIDENCE_AGE_MINUTES_CAP = 10_080 as const; // 7 days
export const MAX_OUTSTANDING_SNAPSHOT_AGE_MINUTES_CAP = 1_440 as const; // 24 hours

export const VAN_CASH_COLLECTION_NON_CLAIMS = Object.freeze({
  domainId: DomainId.CoreDistribution,
  aiAuthorityLevel: AiAuthorityLevel.None,
  soleStockAuthority: WAREHOUSE_AUTHORITY_MAP.soleStockAuthority,
  warehousePostingFlag: WAREHOUSE_AUTHORITY_MAP.warehousePostingFlag,
  preservedDeliveryLockSubTier: DELIVERY_LOCK_SUB_TIER,
  proposedVanSalesLockSubTier: VAN_SALES_LOCK_SUB_TIER_PROPOSED,
  supportedCurrency: SUPPORTED_COST_CURRENCY,
  moneyDecimals: MONEY_DECIMALS,
  paisaPerUnit: PAISA_PER_UNIT,
  createsAuthoritativeReceipt: false as const,
  marksInvoicePaid: false as const,
  modifiesCustomerKhata: false as const,
  postsLedgerTransactions: false as const,
  authorizesRefund: false as const,
  issuesCreditNote: false as const,
  treatsDeclarationAsVerifiedPayment: false as const,
  treatsCustomerAckAsPostedReceipt: false as const,
  integratesExternalPaymentProvider: false as const,
  enablesWarehousePosting: false as const,
  isLiveCollectionExecution: false as const,
  isLiveReceiptPersistence: false as const,
  hasDurableOfflineStorage: false as const,
  providesConcurrencySafety: false as const,
  isPersisted: false as const,
});

export const VAN_CASH_COLLECTION_PERMISSIONS = Object.freeze({
  COLLECTION_READ: `${DomainId.CoreDistribution}:van:cash_collection:read` as PermissionCode,
  COLLECTION_DECLARE:
    `${DomainId.CoreDistribution}:van:cash_collection:declare` as PermissionCode,
  DISCREPANCY_DECLARE:
    `${DomainId.CoreDistribution}:van:cash_collection:discrepancy` as PermissionCode,
  SUBMIT_FOR_P6_REVALIDATION:
    `${DomainId.CoreDistribution}:van:cash_collection:submit_p6` as PermissionCode,
});

// ---------------------------------------------------------------------------
// P9.12-Only Branded Identifiers
// ---------------------------------------------------------------------------

declare const vanCashCollectionSessionIdBrand: unique symbol;
declare const vanCashCollectionIdBrand: unique symbol;
declare const vanCashCollectionAllocationIdBrand: unique symbol;
declare const vanCashCollectionEvidenceRefIdBrand: unique symbol;
declare const vanCashCollectionDiscrepancyIdBrand: unique symbol;
declare const vanCashCollectionOpIdBrand: unique symbol;
declare const vanDailyCollectionSummaryIdBrand: unique symbol;

export type VanCashCollectionSessionId = string & {
  readonly [vanCashCollectionSessionIdBrand]: true;
};
export type VanCashCollectionId = string & { readonly [vanCashCollectionIdBrand]: true };
export type VanCashCollectionAllocationId = string & {
  readonly [vanCashCollectionAllocationIdBrand]: true;
};
export type VanCashCollectionEvidenceRefId = string & {
  readonly [vanCashCollectionEvidenceRefIdBrand]: true;
};
export type VanCashCollectionDiscrepancyId = string & {
  readonly [vanCashCollectionDiscrepancyIdBrand]: true;
};
export type VanCashCollectionOpId = string & { readonly [vanCashCollectionOpIdBrand]: true };
export type VanDailyCollectionSummaryId = string & {
  readonly [vanDailyCollectionSummaryIdBrand]: true;
};

export const asVanCashCollectionSessionId = (v: string): VanCashCollectionSessionId =>
  v as VanCashCollectionSessionId;
export const asVanCashCollectionId = (v: string): VanCashCollectionId => v as VanCashCollectionId;
export const asVanCashCollectionAllocationId = (v: string): VanCashCollectionAllocationId =>
  v as VanCashCollectionAllocationId;
export const asVanCashCollectionEvidenceRefId = (v: string): VanCashCollectionEvidenceRefId =>
  v as VanCashCollectionEvidenceRefId;
export const asVanCashCollectionDiscrepancyId = (v: string): VanCashCollectionDiscrepancyId =>
  v as VanCashCollectionDiscrepancyId;
export const asVanCashCollectionOpId = (v: string): VanCashCollectionOpId =>
  v as VanCashCollectionOpId;
export const asVanDailyCollectionSummaryId = (v: string): VanDailyCollectionSummaryId =>
  v as VanDailyCollectionSummaryId;

// ---------------------------------------------------------------------------
// Error Codes & Closed Domain Unions
// ---------------------------------------------------------------------------

export enum VanCashCollectionErrorCode {
  MalformedInput = 'VCC_MALFORMED_INPUT',
  HostileInput = 'VCC_HOSTILE_INPUT',
  PayloadOversized = 'VCC_PAYLOAD_OVERSIZED',
  InvalidIdentifier = 'VCC_INVALID_IDENTIFIER',
  CrossTenantReference = 'VCC_CROSS_TENANT_REFERENCE',
  ReferenceMismatch = 'VCC_REFERENCE_MISMATCH',
  InvalidCurrency = 'VCC_INVALID_CURRENCY',
  InvalidAmount = 'VCC_INVALID_AMOUNT',
  AmountOverflow = 'VCC_AMOUNT_OVERFLOW',
  NegativeAmountForbidden = 'VCC_NEGATIVE_AMOUNT_FORBIDDEN',
  FloatingPointForbidden = 'VCC_FLOATING_POINT_FORBIDDEN',
  ExceedsOutstandingBalance = 'VCC_EXCEEDS_OUTSTANDING_BALANCE',
  OutstandingSnapshotStale = 'VCC_OUTSTANDING_SNAPSHOT_STALE',
  OutstandingSnapshotUnverified = 'VCC_OUTSTANDING_SNAPSHOT_UNVERIFIED',
  AllocationMismatch = 'VCC_ALLOCATION_MISMATCH',
  DuplicateAllocation = 'VCC_DUPLICATE_ALLOCATION',
  MissingMandatoryEvidence = 'VCC_MISSING_MANDATORY_EVIDENCE',
  EvidenceAltered = 'VCC_EVIDENCE_ALTERED',
  EvidenceExpired = 'VCC_EVIDENCE_EXPIRED',
  EvidenceStale = 'VCC_EVIDENCE_STALE',
  EvidenceSuperseded = 'VCC_EVIDENCE_SUPERSEDED',
  EvidenceInvalid = 'VCC_EVIDENCE_INVALID',
  SensitiveCredentialForbidden = 'VCC_SENSITIVE_CREDENTIAL_FORBIDDEN',
  CustomerIdentityUnverified = 'VCC_CUSTOMER_IDENTITY_UNVERIFIED',
  CollectorIdentityUnverified = 'VCC_COLLECTOR_IDENTITY_UNVERIFIED',
  LayerConfusion = 'VCC_LAYER_CONFUSION',
  DuplicateCollection = 'VCC_DUPLICATE_COLLECTION',
  ConflictingSubmission = 'VCC_CONFLICTING_SUBMISSION',
  OfflineReplayMutation = 'VCC_OFFLINE_REPLAY_MUTATION',
  DuplicateOperationId = 'VCC_DUPLICATE_OPERATION_ID',
  InvalidDiscrepancy = 'VCC_INVALID_DISCREPANCY',
  InvalidTimestamp = 'VCC_INVALID_TIMESTAMP',
  InvalidChronology = 'VCC_INVALID_CHRONOLOGY',
  InvalidStatus = 'VCC_INVALID_STATUS',
  InvalidTransition = 'VCC_INVALID_TRANSITION',
  TerminalStateLocked = 'VCC_TERMINAL_STATE_LOCKED',
  InvalidVersion = 'VCC_INVALID_VERSION',
  AuthorityUnavailable = 'VCC_AUTHORITY_UNAVAILABLE',
  ReceiptAuthorityForbidden = 'VCC_RECEIPT_AUTHORITY_FORBIDDEN',
  KhataAuthorityForbidden = 'VCC_KHATA_AUTHORITY_FORBIDDEN',
  FinancialAuthorityForbidden = 'VCC_FINANCIAL_AUTHORITY_FORBIDDEN',
  RefundAuthorityForbidden = 'VCC_REFUND_AUTHORITY_FORBIDDEN',
  CreditNoteAuthorityForbidden = 'VCC_CREDIT_NOTE_AUTHORITY_FORBIDDEN',
  ClientAuthClaimForbidden = 'VCC_CLIENT_AUTH_CLAIM_FORBIDDEN',
  AiActorForbidden = 'VCC_AI_ACTOR_FORBIDDEN',
  NonClaimBoundaryViolation = 'VCC_NON_CLAIM_BOUNDARY_VIOLATION',
}

export type VanCashCollectionStatus =
  | 'DRAFT'
  | 'DECLARED'
  | 'DISCREPANCY_OPEN'
  | 'INCOMPLETE'
  | 'BLOCKED'
  | 'READY_FOR_P6_REVALIDATION'
  | 'SUPERSEDED'
  | 'CANCELLED';

export const CASH_COLLECTION_TERMINAL_STATUSES: ReadonlySet<VanCashCollectionStatus> = new Set([
  'SUPERSEDED',
  'CANCELLED',
]);

export type VanCashCollectionKind = 'full' | 'partial' | 'zero';

export type VanCashCollectionActorRole =
  | 'collector'
  | 'driver'
  | 'salesman'
  | 'supervisor'
  | 'cashier';

export type VanCollectionDiscrepancyType = 'shortage' | 'excess' | 'disputed' | 'unallocated';

/** P9.12 cannot resolve, approve, or write off discrepancies authoritatively — only P6 can. */
export type VanCollectionDiscrepancyState =
  | 'open'
  | 'pending_review'
  | 'pending_p6_revalidation'
  | 'escalated';

export type VanCollectionReconciliationStatus =
  | 'DECLARED_BALANCED'
  | 'RECONCILIATION_DISCREPANCY_OPEN'
  | 'INCOMPLETE'
  | 'BLOCKED';

export type VanCollectionOfflineSyncState =
  | 'online_declaration'
  | 'offline_queued_local_unverified'
  | 'offline_replay_pending';

export type CollectorVerificationState = 'verified_p5_ref' | 'unverified' | 'unavailable';

export interface CashCollectionTransitionRule {
  readonly fromStatus: VanCashCollectionStatus;
  readonly toStatus: VanCashCollectionStatus;
  readonly authorizedRoles: readonly VanCashCollectionActorRole[];
  readonly requiresReason: boolean;
  readonly isTerminalTarget: boolean;
}

export const CASH_COLLECTION_TRANSITION_RULES: readonly CashCollectionTransitionRule[] =
  Object.freeze([
    {
      fromStatus: 'DRAFT',
      toStatus: 'DECLARED',
      authorizedRoles: ['collector', 'driver', 'salesman'],
      requiresReason: false,
      isTerminalTarget: false,
    },
    {
      fromStatus: 'DRAFT',
      toStatus: 'CANCELLED',
      authorizedRoles: ['collector', 'driver', 'salesman', 'supervisor'],
      requiresReason: true,
      isTerminalTarget: true,
    },
    {
      fromStatus: 'DECLARED',
      toStatus: 'DISCREPANCY_OPEN',
      authorizedRoles: ['collector', 'driver', 'salesman', 'supervisor', 'cashier'],
      requiresReason: true,
      isTerminalTarget: false,
    },
    {
      fromStatus: 'DECLARED',
      toStatus: 'INCOMPLETE',
      authorizedRoles: ['supervisor', 'cashier'],
      requiresReason: true,
      isTerminalTarget: false,
    },
    {
      fromStatus: 'DECLARED',
      toStatus: 'READY_FOR_P6_REVALIDATION',
      authorizedRoles: ['supervisor', 'cashier'],
      requiresReason: false,
      isTerminalTarget: false,
    },
    {
      fromStatus: 'DECLARED',
      toStatus: 'SUPERSEDED',
      authorizedRoles: ['supervisor', 'cashier'],
      requiresReason: true,
      isTerminalTarget: true,
    },
    {
      fromStatus: 'DISCREPANCY_OPEN',
      toStatus: 'READY_FOR_P6_REVALIDATION',
      authorizedRoles: ['supervisor', 'cashier'],
      requiresReason: true,
      isTerminalTarget: false,
    },
    {
      fromStatus: 'DISCREPANCY_OPEN',
      toStatus: 'SUPERSEDED',
      authorizedRoles: ['supervisor', 'cashier'],
      requiresReason: true,
      isTerminalTarget: true,
    },
    {
      fromStatus: 'INCOMPLETE',
      toStatus: 'DECLARED',
      authorizedRoles: ['collector', 'driver', 'salesman', 'supervisor'],
      requiresReason: true,
      isTerminalTarget: false,
    },
    {
      fromStatus: 'INCOMPLETE',
      toStatus: 'CANCELLED',
      authorizedRoles: ['supervisor', 'cashier'],
      requiresReason: true,
      isTerminalTarget: true,
    },
    {
      fromStatus: 'BLOCKED',
      toStatus: 'SUPERSEDED',
      authorizedRoles: ['supervisor', 'cashier'],
      requiresReason: true,
      isTerminalTarget: true,
    },
    {
      fromStatus: 'READY_FOR_P6_REVALIDATION',
      toStatus: 'SUPERSEDED',
      authorizedRoles: ['supervisor', 'cashier'],
      requiresReason: true,
      isTerminalTarget: true,
    },
  ]);

// ---------------------------------------------------------------------------
// Five Strictly Separated Collection Layers
// ---------------------------------------------------------------------------

/** Layer 1: Collector declaration (NEVER verified payment or P6 receipt). */
export interface CollectorCollectionDeclaration {
  readonly layer: 'collector_declaration';
  readonly actorId: ActorId;
  readonly actorKind: Exclude<ActorKind, ActorKind.AiAgent>;
  readonly collectorVerificationState: CollectorVerificationState;
  readonly declaredAtUtc: string;
  readonly note: string | null;
  readonly isCustomerAcknowledgement: false;
  readonly isVerifiedPayment: false;
  readonly isAuthoritativeP6Receipt: false;
  readonly isFinancialPosting: false;
}

/** Layer 2: Customer acknowledgement (NEVER verified payment or posted receipt). */
export interface CustomerCollectionAcknowledgement {
  readonly layer: 'customer_acknowledgement';
  readonly customerActorId: ActorId;
  readonly partyId: PartyId;
  readonly customerId: CustomerId;
  readonly outletId: OutletId;
  readonly customerVerificationState: CustomerRefVerificationState;
  readonly acknowledgedAtUtc: string;
  readonly note: string | null;
  readonly isCollectorDeclaration: false;
  readonly isVerifiedPayment: false;
  readonly isAuthoritativeP6Receipt: false;
  readonly isFinancialPosting: false;
}

/** Layer 3: Evidence of payment (metadata ref only; NOT cleared funds or live object storage). */
export interface CollectionPaymentEvidenceRef {
  readonly layer: 'payment_evidence';
  readonly evidenceRefId: VanCashCollectionEvidenceRefId;
  readonly tenantId: TenantId;
  readonly collectionId: VanCashCollectionId;
  readonly kind: CollectionEvidenceKind;
  readonly digestSha256: string;
  readonly provenanceSource: string;
  readonly capturedByActorId: ActorId;
  readonly capturedAtUtc: string;
  readonly validUntilUtc: string;
  readonly storageAvailability: AdapterAvailabilityState;
  readonly supersededByEvidenceRefId: VanCashCollectionEvidenceRefId | null;
  readonly isLiveStorageVerified: false;
  readonly isClearedFunds: false;
  readonly isAuthoritativeP6Receipt: false;
  readonly isFinancialPosting: false;
}

/** Layer 4: Authoritative P6 receipt non-claim (P9.12 NEVER issues receipts). */
export interface P6ReceiptAuthorityNonClaim {
  readonly layer: 'p6_authoritative_receipt_non_claim';
  readonly receiptState: 'not_issued_in_p9';
  readonly p6PaymentReceiptIdRef: PaymentReceiptId | null;
  readonly isAuthoritativeP6Receipt: false;
  readonly marksInvoicePaid: false;
}

/** Layer 5: Actual financial posting non-claim (P9.12 NEVER posts ledger/Khata entries). */
export interface FinancialPostingNonClaim {
  readonly layer: 'financial_posting_non_claim';
  readonly postingState: 'not_posted_in_p9';
  readonly postedAmountPaisa: null;
  readonly modifiesCustomerKhata: false;
  readonly postsLedgerTransactions: false;
  readonly authorizesRefund: false;
  readonly issuesCreditNote: false;
}

// ---------------------------------------------------------------------------
// Supporting References (Outstanding Snapshot, Non-Cash, Allocations, Offline)
// ---------------------------------------------------------------------------

/** Read-only P6 outstanding balance snapshot reference (never client-inferred). */
export interface CollectionOutstandingSnapshotRef {
  readonly snapshotId: string;
  readonly currency: SupportedCostCurrency;
  readonly outstandingAmountPaisa: PaisaAmount;
  readonly capturedAtUtc: string;
  readonly sourceAuthority: 'p6_sales_order_authority';
  readonly verificationState: 'verified_p6_snapshot' | 'unverified' | 'unavailable';
  readonly isClientInferred: false;
}

/** Redacted non-cash instrument metadata (zero PAN/CVV/PIN/account numbers/provider claims). */
export interface VanCashCollectionNonCashMeta {
  readonly instrumentKind: NonCashInstrumentKind;
  readonly maskedInstrumentRef: string;
  readonly bankOrProviderCode: string | null;
  readonly instrumentDateIso: string | null;
  readonly claimsFundsAvailable: false;
  readonly claimsBankSettled: false;
}

export interface CollectionPaymentAllocationRef {
  readonly allocationRefId: VanCashCollectionAllocationId;
  readonly tenantId: TenantId;
  readonly collectionId: VanCashCollectionId;
  readonly salesOrderId: SalesOrderId;
  readonly invoiceId: InvoiceId | null;
  readonly currency: SupportedCostCurrency;
  readonly allocatedAmountPaisa: PaisaAmount;
  readonly p6PaymentAllocationIdRef: PaymentAllocationId | null;
  readonly isAuthoritativeAllocation: false;
}

export interface CollectionDiscrepancyDeclaration {
  readonly discrepancyId: VanCashCollectionDiscrepancyId;
  readonly type: VanCollectionDiscrepancyType;
  readonly currency: SupportedCostCurrency;
  readonly amountPaisa: PaisaAmount;
  readonly reasonCode: string;
  readonly description: string;
  readonly resolutionState: VanCollectionDiscrepancyState;
  readonly evidenceRefIds: readonly VanCashCollectionEvidenceRefId[];
  readonly autoResolved: false;
  readonly writesOffAmount: false;
}

export interface CollectionOfflineReplayMeta {
  readonly offlineOpId: DeliveryOfflineOpId | null;
  readonly syncState: VanCollectionOfflineSyncState;
  readonly attemptNumber: number;
  readonly payloadDigestSha256: string;
  readonly recordedOfflineAtUtc: string | null;
  readonly replayedAtUtc: string | null;
  readonly isDurableQueueVerified: false;
}

// ---------------------------------------------------------------------------
// Primary Collection Record, Daily Summary & Transition Request
// ---------------------------------------------------------------------------

export interface VanCashCollectionRecord {
  readonly contractVersion: typeof VAN_CASH_COLLECTION_VERSION;
  readonly collectionId: VanCashCollectionId;
  readonly sessionId: VanCashCollectionSessionId;
  readonly operationId: VanCashCollectionOpId;
  readonly submissionDigestSha256: string;
  readonly tenantId: TenantId;
  readonly vanTripId: VanTripId;
  readonly customerVisitId: CustomerVisitId;
  readonly deliveryConfirmationIdRef: VanDeliveryConfirmationId | null;
  readonly deliveryTripIdRef: DeliveryTripId | null;
  readonly deliveryTripStopIdRef: DeliveryTripStopId | null;
  readonly deliveryAttemptIdRef: DeliveryAttemptId | null;
  readonly expectedCollectionIdRef: ExpectedCollectionId | null;
  readonly collectionDeclarationIdRef: CollectionDeclarationId | null;
  readonly settlementIdRef: DriverSettlementId | null;
  readonly salesOrderId: SalesOrderId;
  readonly invoiceId: InvoiceId | null;
  readonly partyId: PartyId;
  readonly customerId: CustomerId;
  readonly outletId: OutletId;
  readonly attemptNumber: number;
  readonly collectionKind: VanCashCollectionKind;
  readonly paymentMethod: PaymentMethod;
  readonly currency: SupportedCostCurrency;
  readonly declaredAmountPaisa: PaisaAmount;
  readonly allocatedAmountPaisa: PaisaAmount;
  readonly unallocatedAmountPaisa: PaisaAmount;
  readonly outstandingSnapshotRef: CollectionOutstandingSnapshotRef | null;
  readonly nonCashMetadata: VanCashCollectionNonCashMeta | null;
  readonly status: VanCashCollectionStatus;
  readonly statusReason: string | null;
  readonly supersedesCollectionId: VanCashCollectionId | null;
  readonly collectorDeclaration: CollectorCollectionDeclaration;
  readonly customerAcknowledgement: CustomerCollectionAcknowledgement | null;
  readonly evidenceRefs: readonly CollectionPaymentEvidenceRef[];
  readonly p6ReceiptNonClaim: P6ReceiptAuthorityNonClaim;
  readonly financialPostingNonClaim: FinancialPostingNonClaim;
  readonly allocations: readonly CollectionPaymentAllocationRef[];
  readonly discrepancies: readonly CollectionDiscrepancyDeclaration[];
  readonly offlineReplay: CollectionOfflineReplayMeta;
  readonly version: number;
  readonly createdAtUtc: string;
  readonly updatedAtUtc: string;
  readonly createsAuthoritativeReceipt: false;
  readonly marksInvoicePaid: false;
  readonly modifiesCustomerKhata: false;
  readonly postsLedgerTransactions: false;
  readonly authorizesRefund: false;
  readonly issuesCreditNote: false;
  readonly enablesWarehousePosting: false;
  readonly providesConcurrencySafety: false;
}

export interface VanDailyCollectionSummary {
  readonly contractVersion: typeof VAN_CASH_COLLECTION_VERSION;
  readonly summaryId: VanDailyCollectionSummaryId;
  readonly reconciliationIdRef: VanCashReconciliationId | null;
  readonly tenantId: TenantId;
  readonly sessionId: VanCashCollectionSessionId;
  readonly vanTripId: VanTripId;
  readonly businessDateIso: string;
  readonly currency: SupportedCostCurrency;
  readonly collectionIds: readonly VanCashCollectionId[];
  readonly declaredCashTotalPaisa: PaisaAmount;
  readonly declaredNonCashTotalPaisa: PaisaAmount;
  readonly declaredTotalPaisa: PaisaAmount;
  readonly declaredAllocatedTotalPaisa: PaisaAmount;
  readonly declaredUnallocatedTotalPaisa: PaisaAmount;
  readonly declaredShortageTotalPaisa: PaisaAmount;
  readonly declaredExcessTotalPaisa: PaisaAmount;
  readonly declaredDisputedTotalPaisa: PaisaAmount;
  readonly authoritativeReceivedTotalPaisa: null;
  readonly authoritativeLedgerBalancePaisa: null;
  readonly unresolvedDiscrepancyCount: number;
  readonly reconciliationStatus: VanCollectionReconciliationStatus;
  readonly isAuthoritativeFinancialClose: false;
  readonly modifiesCustomerKhata: false;
  readonly postsLedgerTransactions: false;
}

export interface TransitionCashCollectionRequest {
  readonly contractVersion: typeof VAN_CASH_COLLECTION_VERSION;
  readonly operationId: VanCashCollectionOpId;
  readonly tenantId: TenantId;
  readonly collectionId: VanCashCollectionId;
  readonly expectedVersion: number;
  readonly targetStatus: VanCashCollectionStatus;
  readonly reason: string | null;
  readonly requestedByActorId: ActorId;
  readonly requestedByActorKind: Exclude<ActorKind, ActorKind.AiAgent>;
  readonly requestedByRole: VanCashCollectionActorRole;
  readonly requestedAtUtc: string;
}

export interface CashCollectionAuthorityAvailability {
  readonly p6PaymentAuthority: AdapterAvailabilityState;
  readonly p6InvoiceAuthority: AdapterAvailabilityState;
  readonly p5IdentityAuthority: AdapterAvailabilityState;
  readonly p8DeliveryAuthority: AdapterAvailabilityState;
  readonly evidenceStorageAuthority: AdapterAvailabilityState;
  readonly persistenceAuthority: AdapterAvailabilityState;
}
