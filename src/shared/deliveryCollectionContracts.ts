/**
 * P8.14 — Cash Collection & Delivery Settlement Evidence Contracts.
 *
 * Pure, DB-agnostic, immutable contracts recording collection declarations,
 * supporting evidence, physical cash handover proposals/acknowledgements,
 * independent verification results, variance/dispute records, and
 * reconciliation references for delivery operations.
 *
 * VERIFIED REPOSITORY AUTHORITY STATUS:
 * - P6 `PaymentReceipt` posting service is NOT IMPLEMENTED in `server/sales/`.
 *   Only contracts (`src/shared/salesOrderContracts.ts`) and validators
 *   (`src/shared/salesOrderValidators.ts`) exist.
 * - P6 AR / Customer Khata ledger posting service is NOT IMPLEMENTED.
 * - `P6-OD-08` (COD collection/settlement rules), `P6-OD-09` (RBAC/SoD matrix),
 *   and `P8-OD-02` (driver cash variance tolerance & SLA) remain unresolved.
 *
 * DISTINCT MONETARY LAYERS (NEVER COLLAPSED OR INFERRED):
 * 1. Amount expected (read-only upstream snapshot reference)
 * 2. Amount declared collected (driver declaration only; NOT company receipt)
 * 3. Amount physically handed over (handover proposal & receiver count)
 * 4. Amount independently verified (verifier physical count; NOT financial posting)
 * 5. Amount accepted by financial authority (external P6 authority ref only)
 * 6. Amount posted to ledger (external P6 AR/Khata only; ALWAYS null in P8.14)
 *
 * STRICT NON-CLAIMS:
 * - Driver declaration != company receipt.
 * - Handover acknowledgement != financial posting.
 * - Non-cash instrument evidence != bank settlement or cleared funds.
 * - Zero receipt issuance, zero customer Khata mutation, zero ledger posting,
 *   zero invoice/receivable mutation, zero bank/payment gateway integration.
 * - Preserves `DELIVERY_LOCK_SUB_TIER = '5.75'` and `WAREHOUSE_POSTING_DISABLED`.
 * - Deep-import only; `src/shared/index.ts` is intentionally NOT modified.
 */

import type { SupportedCostCurrency } from './costEvidenceContracts.ts';
import {
  DELIVERY_LOCK_SUB_TIER,
  type CollectionDeclarationId,
  type DeliveryAttemptId,
  type DeliveryExceptionId,
  type DeliveryTripId,
  type DeliveryTripStopId,
  type DriverSettlementId,
  type ExpectedCollectionId,
} from './deliveryContracts.ts';
import type { CollectionWorkflowState } from './deliveryWorkflowContracts.ts';
import type { UntrustedClientClaims } from './deliveryWorkflowEngine.ts';
import type { DeliveryWorkflowDiagnostic } from './deliveryWorkflowErrors.ts';
import type { AuthorityBoundaryClaims } from './deliveryWorkflowInvariants.ts';
import type { PaisaAmount } from './money.ts';
import type { OutletId } from './outletIdentityContracts.ts';
import type { CustomerId } from './partyIdentityContracts.ts';
import type {
  InvoiceId,
  PaymentMethod,
  PaymentReceiptId,
  SalesOrderId,
} from './salesOrderContracts.ts';
import type {
  ActorId,
  ActorKind,
  AuthPrincipal,
  TenantContext,
  TenantId,
} from './security.ts';

export const COLLECTION_GOVERNANCE_VERSION = 'p8.14.v1' as const;

export const COLLECTION_NON_CLAIMS = Object.freeze({
  lockSubTier: DELIVERY_LOCK_SUB_TIER,
  warehousePostingFlag: 'WAREHOUSE_POSTING_DISABLED' as const,
  issuesReceipt: false as const,
  mutatesCustomerKhata: false as const,
  postsLedger: false as const,
  executesSettlement: false as const,
  mutatesInvoiceOrReceivable: false as const,
  integratesBankOrPaymentGateway: false as const,
  driverDeclarationIsCompanyReceipt: false as const,
  handoverAckIsFinancialPosting: false as const,
  nonCashEvidenceIsClearedFunds: false as const,
  autoWritesOffVariance: false as const,
  enablesWarehousePosting: false as const,
  mutatesP5OrP6Authority: false as const,
  isLiveAuthorization: false as const,
  isPersisted: false as const,
  hasFinancialPosting: false as const,
});

// ---------------------------------------------------------------------------
// Error Codes & Issues
// ---------------------------------------------------------------------------

export enum CollectionErrorCode {
  CrossTenantMismatch = 'DLV_COL_CROSS_TENANT_MISMATCH',
  CurrencyMismatch = 'DLV_COL_CURRENCY_MISMATCH',
  InvalidAmount = 'DLV_COL_INVALID_AMOUNT',
  NegativeAmountForbidden = 'DLV_COL_NEGATIVE_AMOUNT_FORBIDDEN',
  FloatingPointForbidden = 'DLV_COL_FLOATING_POINT_FORBIDDEN',
  AmountMismatch = 'DLV_COL_AMOUNT_MISMATCH',
  DuplicateCollection = 'DLV_COL_DUPLICATE_COLLECTION',
  DoubleCountingForbidden = 'DLV_COL_DOUBLE_COUNTING_FORBIDDEN',
  ExcessCollectionWithoutAuthority = 'DLV_COL_EXCESS_WITHOUT_AUTHORITY',
  PartialCollectionUnresolved = 'DLV_COL_PARTIAL_UNRESOLVED',
  MissingDeclaration = 'DLV_COL_MISSING_DECLARATION',
  MissingEvidence = 'DLV_COL_MISSING_EVIDENCE',
  SensitiveCredentialForbidden = 'DLV_COL_SENSITIVE_CREDENTIAL_FORBIDDEN',
  MissingHandoverAcknowledgement = 'DLV_COL_MISSING_HANDOVER_ACK',
  CashVarianceUnresolved = 'DLV_COL_CASH_VARIANCE_UNRESOLVED',
  CollectorReceiverDisagreement = 'DLV_COL_COLLECTOR_RECEIVER_DISAGREEMENT',
  NonCashSettlementClaimForbidden = 'DLV_COL_NON_CASH_SETTLEMENT_CLAIM_FORBIDDEN',
  DisputeReferenceRequired = 'DLV_COL_DISPUTE_REF_REQUIRED',
  FinancialAuthorityUnavailable = 'DLV_COL_FINANCIAL_AUTHORITY_UNAVAILABLE',
  StaleVersion = 'DLV_COL_STALE_VERSION',
  IdempotencyPayloadConflict = 'DLV_COL_IDEMPOTENCY_CONFLICT',
  DuplicateOperation = 'DLV_COL_DUPLICATE_OPERATION',
  TerminalStateLocked = 'DLV_COL_TERMINAL_STATE_LOCKED',
  InvalidTransition = 'DLV_COL_INVALID_TRANSITION',
  MissingReason = 'DLV_COL_MISSING_REASON',
  AuthUnavailable = 'DLV_COL_AUTH_UNAVAILABLE',
  UntrustedAuthClaim = 'DLV_COL_UNTRUSTED_AUTH_CLAIM',
  AiActorForbidden = 'DLV_COL_AI_ACTOR_FORBIDDEN',
  SodViolation = 'DLV_COL_SOD_VIOLATION',
  NonClaimBoundaryBreach = 'DLV_COL_NON_CLAIM_BOUNDARY_BREACH',
}

export interface CollectionIssue {
  readonly code: CollectionErrorCode;
  readonly severity: 'error' | 'warning';
  readonly ref: string | null;
  readonly message: string;
  readonly recoveryGuidance: string;
}

// ---------------------------------------------------------------------------
// Evidence & Non-Cash Instrument Metadata (Zero Secrets / Zero Funds Claims)
// ---------------------------------------------------------------------------

export type CollectionEvidenceKind =
  | 'cash_count_sheet'
  | 'handover_slip'
  | 'cheque_image'
  | 'bank_transfer_receipt'
  | 'digital_wallet_ref'
  | 'excess_authority_approval'
  | 'dispute_note'
  | 'other_supporting';

export interface CollectionEvidenceRef {
  readonly evidenceId: string;
  readonly kind: CollectionEvidenceKind;
  readonly referenceKey: string;
  readonly sha256Digest: string | null;
  readonly recordedAtUtc: string;
}

export type NonCashInstrumentKind =
  | 'cheque'
  | 'bank_transfer'
  | 'digital_wallet'
  | 'other_unverified';

/**
 * Redacted, non-sensitive metadata for non-cash collection declarations.
 * Must NEVER store PANs, CVVs, PINs, passwords, full bank account numbers,
 * or raw banking/payment secrets, and NEVER claims bank settlement.
 */
export interface NonCashInstrumentMetadata {
  readonly instrumentKind: NonCashInstrumentKind;
  /** Masked/redacted reference only (e.g. "CHQ-****4821", "TXN-****9910"). */
  readonly maskedInstrumentRef: string;
  readonly bankOrProviderCode: string | null;
  readonly instrumentDateIso: string | null;
  readonly claimsFundsAvailable: boolean;
  readonly claimsBankSettled: boolean;
}

// ---------------------------------------------------------------------------
// Collection Declaration & Handover Contracts
// ---------------------------------------------------------------------------

export interface CollectionDeclarationEntry {
  readonly declarationId: CollectionDeclarationId;
  readonly declarationTenantId: TenantId;
  readonly tripId: DeliveryTripId;
  readonly tripTenantId: TenantId;
  readonly stopId: DeliveryTripStopId;
  readonly attemptId: DeliveryAttemptId;
  readonly customerId: CustomerId;
  readonly customerTenantId: TenantId;
  readonly outletId: OutletId | null;
  readonly salesOrderId: SalesOrderId;
  readonly invoiceId: InvoiceId | null;
  readonly expectedCollectionId: ExpectedCollectionId;
  readonly expectedTenantId: TenantId;
  /** Monotonic positive integer attempt number per expectedCollectionId. */
  readonly declarationAttemptNumber: number;
  readonly declarationVersion: number;
  readonly expectedDeclarationVersion: number;
  /** Read-only expected collectible reference (never authoritative receivable). */
  readonly expectedCurrency: SupportedCostCurrency;
  readonly expectedAmountPaisa: PaisaAmount;
  /** Collector declaration amount (never a company receipt). */
  readonly declaredCurrency: SupportedCostCurrency;
  readonly declaredAmountPaisa: PaisaAmount;
  readonly paymentMethod: PaymentMethod;
  readonly nonCashMetadata: NonCashInstrumentMetadata | null;
  readonly evidenceRefs: readonly CollectionEvidenceRef[];
  /** Required when cumulative declared amount exceeds expected collectible. */
  readonly excessAuthorityEvidenceRef: string | null;
  readonly disputeRefId: DeliveryExceptionId | null;
  readonly discrepancyReason: string | null;
  readonly collectorDeclaredAtUtc: string;
}

export interface CollectionHistoryEntry {
  readonly declarationId: CollectionDeclarationId;
  readonly expectedCollectionId: ExpectedCollectionId;
  readonly declarationAttemptNumber: number;
  readonly declaredCurrency: SupportedCostCurrency;
  readonly declaredAmountPaisa: PaisaAmount;
  readonly handedOverAmountPaisa: PaisaAmount | null;
  readonly verifiedAmountPaisa: PaisaAmount | null;
  readonly paymentMethod: PaymentMethod;
  readonly evidenceDigests: readonly string[];
  readonly handoverId: DriverSettlementId | null;
  readonly recordedAtUtc: string;
  readonly status: 'active' | 'disputed' | 'rejected' | 'superseded_by_correction';
}

export interface CashHandoverProposal {
  readonly settlementId: DriverSettlementId;
  readonly settlementTenantId: TenantId;
  readonly currency: SupportedCostCurrency;
  readonly proposedHandoverAmountPaisa: PaisaAmount;
  readonly receiverAcknowledged: boolean;
  readonly receiverCountedAmountPaisa: PaisaAmount | null;
  readonly receiverAckEvidenceRef: string | null;
  readonly verifierCountedAmountPaisa: PaisaAmount | null;
  readonly verifierEvidenceRef: string | null;
  readonly financialAuthorityAckRef: PaymentReceiptId | null;
  readonly financialAuthorityAcceptedAmountPaisa: PaisaAmount | null;
  readonly proposedAtUtc: string;
  readonly acknowledgedAtUtc: string | null;
  readonly verifiedAtUtc: string | null;
}

export interface FinancialAuthorityAvailability {
  /** Verified repository status: false (no posting service in server/sales/). */
  readonly p6PaymentReceiptServiceAvailable: boolean;
  /** Verified repository status: false (no AR/Khata posting service). */
  readonly p6CustomerKhataAvailable: boolean;
  /** Verified repository status: false (no ledger posting service). */
  readonly p6LedgerPostingAvailable: boolean;
  /** Owner policy gate `P6-OD-08_cod_collection_and_settlement_rules`. */
  readonly p6ReceiptPolicyRatified: boolean;
}

export interface CollectionActors {
  readonly proposerActorId: ActorId;
  readonly proposerActorKind: ActorKind;
  readonly collectorActorId: ActorId;
  readonly collectorActorKind: ActorKind;
  readonly receiverActorId: ActorId | null;
  readonly receiverActorKind: ActorKind | null;
  readonly verifierActorId: ActorId | null;
  readonly verifierActorKind: ActorKind | null;
  readonly approverActorId: ActorId | null;
  readonly approverActorKind: ActorKind | null;
}

export interface CollectionAuthContext {
  readonly authResolverAvailable: boolean;
  readonly tenantContext: TenantContext;
  readonly principal: AuthPrincipal;
  readonly untrustedClientClaims?: UntrustedClientClaims | null;
}

export type CollectionAction =
  | 'record_declaration'
  | 'submit_handover_proposal'
  | 'acknowledge_handover'
  | 'verify_physical_cash'
  | 'flag_discrepancy'
  | 'complete_settlement_review'
  | 'request_financial_authority_ack'
  | 'close_reconciled';

export interface EvaluateCollectionSettlementInput {
  readonly operationId: string;
  readonly requestHashSha256: string;
  readonly action: CollectionAction;
  readonly tenantId: TenantId;
  readonly tripId: DeliveryTripId;
  readonly settlementId: DriverSettlementId | null;
  readonly settlementVersion: number;
  readonly expectedSettlementVersion: number;
  readonly currentWorkflowState: CollectionWorkflowState;
  readonly targetWorkflowState: CollectionWorkflowState;
  readonly declarations: readonly CollectionDeclarationEntry[];
  readonly handover: CashHandoverProposal | null;
  readonly priorHistory: readonly CollectionHistoryEntry[];
  readonly financialAuthority: FinancialAuthorityAvailability;
  readonly actors: CollectionActors;
  readonly auth: CollectionAuthContext;
  readonly reason: string | null;
  readonly evidenceKeys: readonly string[];
  readonly referenceKeys: readonly string[];
  readonly evaluatedAtUtc: string;
  readonly priorOperationHashes?: ReadonlyMap<string, string>;
  readonly requestedAuthorityClaims?: AuthorityBoundaryClaims | null;
}

// ---------------------------------------------------------------------------
// 6 Distinct Monetary Layers & 8 Governance Stages (Never Collapsed)
// ---------------------------------------------------------------------------

export interface CollectionAmountLayers {
  readonly currency: SupportedCostCurrency;
  readonly amountExpectedPaisa: bigint;
  readonly amountDeclaredCollectedPaisa: bigint;
  readonly amountPhysicallyHandedOverPaisa: bigint | null;
  readonly amountIndependentlyVerifiedPaisa: bigint | null;
  readonly amountAcceptedByFinancialAuthorityPaisa: bigint | null;
  /** ALWAYS null in P8.14 — P8 never posts to any financial/Khata ledger. */
  readonly amountPostedToLedgerPaisa: null;
}

export interface CashCustodyGovernanceStages {
  readonly collectorDeclarationPresent: boolean;
  readonly supportingEvidencePresent: boolean;
  readonly cashHandoverProposalPresent: boolean;
  readonly receivingActorAcknowledged: boolean;
  readonly physicalVerificationPresent: boolean;
  readonly varianceOrDisputeRecorded: boolean;
  readonly settlementReviewCompleted: boolean;
  readonly financialAuthorityAcknowledgementRefPresent: boolean;
}

export type CollectionVarianceClassification =
  | 'exact_match'
  | 'partial_collection'
  | 'excess_collection_authorized'
  | 'excess_collection_unauthorized'
  | 'cash_shortfall'
  | 'cash_surplus'
  | 'collector_receiver_disagreement'
  | 'unresolved_variance'
  | 'non_cash_unverified';

export interface SettlementReconciliationReference {
  readonly collectionToStopMatched: boolean;
  readonly collectionToInvoiceRefMatched: boolean;
  readonly handoverToReconciliationRefId: DriverSettlementId | null;
  readonly linkedPaymentReceiptRefId: PaymentReceiptId | null;
  readonly varianceClassification: CollectionVarianceClassification;
  readonly duplicatePaymentEvidenceDetected: boolean;
  readonly financialAuthorityUnavailable: boolean;
  readonly unresolvedSettlement: boolean;
  /** Remaining expected collectible balance (expected - declared cumulative; >= 0n). */
  readonly remainingExpectedBalancePaisa: bigint;
  /** Signed variance delta (verified/handedOver minus declared). */
  readonly discrepancyDeltaPaisa: bigint;
}

export interface CollectionEvaluationResult {
  readonly governanceVersion: typeof COLLECTION_GOVERNANCE_VERSION;
  readonly lockSubTier: typeof DELIVERY_LOCK_SUB_TIER;
  readonly warehousePostingFlag: 'WAREHOUSE_POSTING_DISABLED';
  readonly allowed: boolean;
  readonly idempotentReplay: boolean;
  readonly nextSettlementVersion: number | null;
  readonly p804TransitionAllowed: boolean;
  readonly amountLayers: CollectionAmountLayers;
  readonly custodyStages: CashCustodyGovernanceStages;
  readonly reconciliation: SettlementReconciliationReference;
  readonly preservedHistoryDeclarationIds: readonly CollectionDeclarationId[];
  readonly requiresServerSideAuthorization: true;
  readonly issues: readonly CollectionIssue[];
  readonly workflowDiagnostics: readonly DeliveryWorkflowDiagnostic[];
  readonly issuesReceipt: false;
  readonly mutatesCustomerKhata: false;
  readonly postsLedger: false;
  readonly executesSettlement: false;
  readonly mutatesInvoiceOrReceivable: false;
  readonly integratesBankOrPaymentGateway: false;
  readonly driverDeclarationIsCompanyReceipt: false;
  readonly handoverAckIsFinancialPosting: false;
  readonly nonCashEvidenceIsClearedFunds: false;
  readonly autoWritesOffVariance: false;
  readonly enablesWarehousePosting: false;
  readonly mutatesP5OrP6Authority: false;
  readonly isLiveAuthorization: false;
  readonly isPersisted: false;
  readonly hasFinancialPosting: false;
}

// ---------------------------------------------------------------------------
// 12 History-Preserving Recovery Playbooks
// ---------------------------------------------------------------------------

export type CollectionRecoveryScenario =
  | 'missing_collection_declaration'
  | 'duplicate_collection'
  | 'partial_cash_collection'
  | 'excess_declaration'
  | 'cash_shortfall'
  | 'cash_surplus'
  | 'collector_receiver_disagreement'
  | 'interrupted_cash_handover'
  | 'missing_or_disputed_payment_evidence'
  | 'non_cash_settlement_unverified'
  | 'stale_settlement_version'
  | 'financial_authority_unavailable';

export interface CollectionRecoveryPlaybook {
  readonly scenario: CollectionRecoveryScenario;
  readonly preservesOriginalDeclarationsAndHistory: true;
  readonly autoWritesOffVariance: false;
  readonly autoIssuesReceipt: false;
  readonly autoPostsLedger: false;
  readonly autoClaimsBankSettlement: false;
  readonly requiresReasonOrDisputeRef: boolean;
  readonly requiresIndependentApproval: boolean;
  readonly recommendedAction: string;
}

export const COLLECTION_RECOVERY_PLAYBOOKS: Readonly<
  Record<CollectionRecoveryScenario, CollectionRecoveryPlaybook>
> = Object.freeze({
  missing_collection_declaration: Object.freeze({
    scenario: 'missing_collection_declaration',
    preservesOriginalDeclarationsAndHistory: true,
    autoWritesOffVariance: false,
    autoIssuesReceipt: false,
    autoPostsLedger: false,
    autoClaimsBankSettlement: false,
    requiresReasonOrDisputeRef: true,
    requiresIndependentApproval: false,
    recommendedAction:
      'Block handover and settlement review until the collector records a collection declaration referencing expectedCollectionId, stopId, and customerId.',
  }),
  duplicate_collection: Object.freeze({
    scenario: 'duplicate_collection',
    preservesOriginalDeclarationsAndHistory: true,
    autoWritesOffVariance: false,
    autoIssuesReceipt: false,
    autoPostsLedger: false,
    autoClaimsBankSettlement: false,
    requiresReasonOrDisputeRef: true,
    requiresIndependentApproval: true,
    recommendedAction:
      'Reject duplicate declarationId, attempt number, or reused evidence digest; return idempotent replay only when operationId and SHA-256 request digest match.',
  }),
  partial_cash_collection: Object.freeze({
    scenario: 'partial_cash_collection',
    preservesOriginalDeclarationsAndHistory: true,
    autoWritesOffVariance: false,
    autoIssuesReceipt: false,
    autoPostsLedger: false,
    autoClaimsBankSettlement: false,
    requiresReasonOrDisputeRef: true,
    requiresIndependentApproval: false,
    recommendedAction:
      'Preserve declared partial amount and track remainingExpectedBalancePaisa explicitly as unresolved; never mark the invoice reference settled.',
  }),
  excess_declaration: Object.freeze({
    scenario: 'excess_declaration',
    preservesOriginalDeclarationsAndHistory: true,
    autoWritesOffVariance: false,
    autoIssuesReceipt: false,
    autoPostsLedger: false,
    autoClaimsBankSettlement: false,
    requiresReasonOrDisputeRef: true,
    requiresIndependentApproval: true,
    recommendedAction:
      'Block cumulative declared amounts above expected collectible unless explicit upstream excessAuthorityEvidenceRef is attached and independently reviewed.',
  }),
  cash_shortfall: Object.freeze({
    scenario: 'cash_shortfall',
    preservesOriginalDeclarationsAndHistory: true,
    autoWritesOffVariance: false,
    autoIssuesReceipt: false,
    autoPostsLedger: false,
    autoClaimsBankSettlement: false,
    requiresReasonOrDisputeRef: true,
    requiresIndependentApproval: true,
    recommendedAction:
      'Record exact negative BigInt discrepancyDeltaPaisa, open DeliveryException (cash_variance), and escalate under P6-OD-08 / P8-OD-02 with zero auto-write-off.',
  }),
  cash_surplus: Object.freeze({
    scenario: 'cash_surplus',
    preservesOriginalDeclarationsAndHistory: true,
    autoWritesOffVariance: false,
    autoIssuesReceipt: false,
    autoPostsLedger: false,
    autoClaimsBankSettlement: false,
    requiresReasonOrDisputeRef: true,
    requiresIndependentApproval: true,
    recommendedAction:
      'Record exact positive BigInt discrepancyDeltaPaisa, hold surplus separately for independent audit and upstream allocation review; never absorb silently.',
  }),
  collector_receiver_disagreement: Object.freeze({
    scenario: 'collector_receiver_disagreement',
    preservesOriginalDeclarationsAndHistory: true,
    autoWritesOffVariance: false,
    autoIssuesReceipt: false,
    autoPostsLedger: false,
    autoClaimsBankSettlement: false,
    requiresReasonOrDisputeRef: true,
    requiresIndependentApproval: true,
    recommendedAction:
      'Preserve both collector-declared and receiver-counted amounts immutably; require independent third-party physical verification and dispute reference.',
  }),
  interrupted_cash_handover: Object.freeze({
    scenario: 'interrupted_cash_handover',
    preservesOriginalDeclarationsAndHistory: true,
    autoWritesOffVariance: false,
    autoIssuesReceipt: false,
    autoPostsLedger: false,
    autoClaimsBankSettlement: false,
    requiresReasonOrDisputeRef: true,
    requiresIndependentApproval: false,
    recommendedAction:
      'Hold declaration in pending_verification without assuming physical receipt; require explicit receiver acknowledgement before progressing handover.',
  }),
  missing_or_disputed_payment_evidence: Object.freeze({
    scenario: 'missing_or_disputed_payment_evidence',
    preservesOriginalDeclarationsAndHistory: true,
    autoWritesOffVariance: false,
    autoIssuesReceipt: false,
    autoPostsLedger: false,
    autoClaimsBankSettlement: false,
    requiresReasonOrDisputeRef: true,
    requiresIndependentApproval: true,
    recommendedAction:
      'Block verification and settlement review until supporting non-sensitive evidence refs are attached or dispute resolution is recorded.',
  }),
  non_cash_settlement_unverified: Object.freeze({
    scenario: 'non_cash_settlement_unverified',
    preservesOriginalDeclarationsAndHistory: true,
    autoWritesOffVariance: false,
    autoIssuesReceipt: false,
    autoPostsLedger: false,
    autoClaimsBankSettlement: false,
    requiresReasonOrDisputeRef: true,
    requiresIndependentApproval: true,
    recommendedAction:
      'Record redacted instrument metadata and evidence refs only; reject bank-settled or cleared-funds claims pending external P6 financial verification.',
  }),
  stale_settlement_version: Object.freeze({
    scenario: 'stale_settlement_version',
    preservesOriginalDeclarationsAndHistory: true,
    autoWritesOffVariance: false,
    autoIssuesReceipt: false,
    autoPostsLedger: false,
    autoClaimsBankSettlement: false,
    requiresReasonOrDisputeRef: false,
    requiresIndependentApproval: false,
    recommendedAction:
      'Reject stale mutation immediately; reload latest settlement and declaration versions before re-evaluating.',
  }),
  financial_authority_unavailable: Object.freeze({
    scenario: 'financial_authority_unavailable',
    preservesOriginalDeclarationsAndHistory: true,
    autoWritesOffVariance: false,
    autoIssuesReceipt: false,
    autoPostsLedger: false,
    autoClaimsBankSettlement: false,
    requiresReasonOrDisputeRef: false,
    requiresIndependentApproval: true,
    recommendedAction:
      'Fail closed with FinancialAuthorityUnavailable; remain in non-posting settlement-evidence state until P6 PaymentReceipt service and P6-OD-08 are available.',
  }),
});

export function getCollectionRecoveryPlaybook(
  scenario: CollectionRecoveryScenario,
): CollectionRecoveryPlaybook {
  return COLLECTION_RECOVERY_PLAYBOOKS[scenario];
}
