/**
 * P8.15 — Delivery Reconciliation & Variance Governance Contracts.
 *
 * Pure, DB-agnostic, immutable, versioned contracts reconciling P8 delivery
 * physical quantities (P8.09/P8.10/P8.12/P8.13), delivery evidence (P8.11),
 * and cash/collection evidence (P8.14) without becoming an inventory,
 * warehouse, commercial, or financial posting authority.
 *
 * STRICT DOMAIN SEPARATION:
 * - Physical quantity reconciliation (BigInt scaled integer, QUANTITY_SCALE = 1000)
 * - Delivery & POD evidence reconciliation
 * - Cash & collection evidence reconciliation (BigInt paisa, PKR)
 * Quantity reconciliation and monetary reconciliation are NEVER merged.
 *
 * EXACT CONSERVATION & VARIANCE FORMULAS:
 * - Quantity: `Q_loaded = Q_delivered + Q_not_delivered`
 *   where `Q_not_delivered = proposedReturnQty + returnPhysicallyUnverifiedQty
 *   + disputedQty + stillInCustodyQty + unresolvedQty` (P8.12 mutually exclusive).
 * - Monetary: `Variance = DeclaredAmountPaisa - VerifiedAmountPaisa`
 *   (positive => cash shortage; negative => cash surplus).
 * - Posted amount remains strictly `null` while financial posting authority is
 *   unavailable. Never fabricate `0n` or a posted result.
 *
 * STRICT NON-CLAIMS:
 * - A resolution proposal is NOT an approved resolution.
 * - A reconciled P8 evidence record is NOT proof that stock or financial
 *   ledgers are reconciled.
 * - Declared return is NOT physically received stock.
 * - Zero DB persistence, zero P3 stock movement, zero P6 receipt/refund/invoice/
 *   AR/Khata posting, zero P7 receiving/disposition, zero auto write-offs.
 * - Preserves `DELIVERY_LOCK_SUB_TIER = '5.75'` and `WAREHOUSE_POSTING_DISABLED`.
 * - Deep-import only; `src/shared/index.ts` is intentionally NOT modified.
 */

import type { BatchId } from './batchInventory.ts';
import type { ProductId } from './catalogue.ts';
import type { UnitId } from './catalogueTaxonomy.ts';
import type { SupportedCostCurrency } from './costEvidenceContracts.ts';
import {
  DELIVERY_LOCK_SUB_TIER,
  type CollectionDeclarationId,
  type DeliveryAttemptId,
  type DeliveryExceptionId,
  type DeliveryReconciliationStatus,
  type DeliveryTripId,
  type DeliveryTripStopId,
  type DispatchManifestLineId,
  type DriverReturnDeclarationId,
  type DriverSettlementId,
  type ExpectedCollectionId,
  type PodRecordId,
  type PodStatus,
  type WarehouseReturnHandoverId,
} from './deliveryContracts.ts';
import type { NotDeliveredQuantityBreakdown } from './deliveryOutcomeContracts.ts';
import type { UntrustedClientClaims } from './deliveryWorkflowEngine.ts';
import type { DeliveryWorkflowDiagnostic } from './deliveryWorkflowErrors.ts';
import type { AuthorityBoundaryClaims } from './deliveryWorkflowInvariants.ts';
import type { PaisaAmount } from './money.ts';
import type { CustomerId } from './partyIdentityContracts.ts';
import type { ScaledQuantity } from './quantity.ts';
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
import type { WarehouseId } from './warehouse.ts';

export const RECONCILIATION_GOVERNANCE_VERSION = 'p8.15.v1' as const;

export const RECONCILIATION_NON_CLAIMS = Object.freeze({
  lockSubTier: DELIVERY_LOCK_SUB_TIER,
  warehousePostingFlag: 'WAREHOUSE_POSTING_DISABLED' as const,
  executesStockMovementOrAdjustment: false as const,
  executesWarehouseReceiptOrDisposition: false as const,
  issuesReceiptOrRefund: false as const,
  postsInvoiceOrArOrKhata: false as const,
  postsFinancialLedger: false as const,
  autoWritesOffVariance: false as const,
  resolutionProposalIsApprovedResolution: false as const,
  reconciledEvidenceIsStockLedgerReconciled: false as const,
  reconciledEvidenceIsFinancialLedgerReconciled: false as const,
  declaredReturnIsPhysicallyReceived: false as const,
  enablesWarehousePosting: false as const,
  mutatesExistingAuthorityModules: false as const,
  isLiveAuthorization: false as const,
  isPersisted: false as const,
});

// ---------------------------------------------------------------------------
// Error Codes & Diagnostics
// ---------------------------------------------------------------------------

export enum ReconciliationErrorCode {
  CrossTenantMismatch = 'DLV_REC_CROSS_TENANT_MISMATCH',
  WarehouseMismatch = 'DLV_REC_WAREHOUSE_MISMATCH',
  DuplicateSourceOperation = 'DLV_REC_DUPLICATE_SOURCE_OPERATION',
  DoubleCountingForbidden = 'DLV_REC_DOUBLE_COUNTING_FORBIDDEN',
  IdempotencyPayloadConflict = 'DLV_REC_IDEMPOTENCY_CONFLICT',
  InvalidQuantity = 'DLV_REC_INVALID_QUANTITY',
  QuantityConservationMismatch = 'DLV_REC_QUANTITY_CONSERVATION_MISMATCH',
  SkuUnitBatchMismatch = 'DLV_REC_SKU_UNIT_BATCH_MISMATCH',
  ReturnNotReceived = 'DLV_REC_RETURN_NOT_RECEIVED',
  InvalidAmount = 'DLV_REC_INVALID_AMOUNT',
  FloatingPointForbidden = 'DLV_REC_FLOATING_POINT_FORBIDDEN',
  NegativeAmountForbidden = 'DLV_REC_NEGATIVE_AMOUNT_FORBIDDEN',
  CurrencyMismatch = 'DLV_REC_CURRENCY_MISMATCH',
  CashVarianceUnresolved = 'DLV_REC_CASH_VARIANCE_UNRESOLVED',
  ForgedPostingAmountForbidden = 'DLV_REC_FORGED_POSTING_AMOUNT_FORBIDDEN',
  MissingPodEvidence = 'DLV_REC_MISSING_POD_EVIDENCE',
  PodDisputedOrRejected = 'DLV_REC_POD_DISPUTED_OR_REJECTED',
  MissingCollectionEvidence = 'DLV_REC_MISSING_COLLECTION_EVIDENCE',
  UpstreamAuthorityUnavailable = 'DLV_REC_UPSTREAM_AUTHORITY_UNAVAILABLE',
  StaleSourceVersion = 'DLV_REC_STALE_SOURCE_VERSION',
  StaleReconciliationSnapshot = 'DLV_REC_STALE_SNAPSHOT',
  ConflictingOutcomes = 'DLV_REC_CONFLICTING_OUTCOMES',
  UnauthorizedVarianceClosure = 'DLV_REC_UNAUTHORIZED_VARIANCE_CLOSURE',
  TerminalStateLocked = 'DLV_REC_TERMINAL_STATE_LOCKED',
  InvalidTransition = 'DLV_REC_INVALID_TRANSITION',
  MissingReason = 'DLV_REC_MISSING_REASON',
  AuthUnavailable = 'DLV_REC_AUTH_UNAVAILABLE',
  UntrustedAuthClaim = 'DLV_REC_UNTRUSTED_AUTH_CLAIM',
  AiActorForbidden = 'DLV_REC_AI_ACTOR_FORBIDDEN',
  SodViolation = 'DLV_REC_SOD_VIOLATION',
  NonClaimBoundaryBreach = 'DLV_REC_NON_CLAIM_BOUNDARY_BREACH',
}

export interface ReconciliationIssue {
  readonly code: ReconciliationErrorCode;
  readonly severity: 'error' | 'warning';
  readonly ref: string | null;
  readonly message: string;
  readonly recoveryGuidance: string;
}

// ---------------------------------------------------------------------------
// Lifecycle, Authority & Variance Classification
// ---------------------------------------------------------------------------

/** 10 explicit reconciliation governance stages (never collapsed). */
export type ReconciliationLifecycleStage =
  | 'draft'
  | 'sources_validated'
  | 'reconciliation_calculated'
  | 'variances_identified'
  | 'review_required'
  | 'resolution_proposed'
  | 'resolution_evidence_supplied'
  | 'authority_confirmation_pending'
  | 'reconciled_under_verified_scope'
  | 'blocked_or_unresolved';

export type DelegatedAuthorityCode = 'P3.3' | 'P5' | 'P6' | 'P7' | 'P8' | 'none';

export type ReconciliationVarianceCategory =
  | 'missing_quantity'
  | 'excess_quantity'
  | 'wrong_sku_unit_batch'
  | 'delivery_evidence_missing'
  | 'pod_disputed_or_rejected'
  | 'return_declared_not_received'
  | 'warehouse_receipt_discrepancy'
  | 'cash_shortage'
  | 'cash_surplus'
  | 'collection_evidence_missing'
  | 'financial_authority_unavailable'
  | 'conflicting_or_stale_references'
  | 'unresolved_reconciliation';

export type VarianceSeverity = 'low' | 'medium' | 'high' | 'critical';

export type ReconciliationResolutionCase =
  | 'quantity_discrepancy_investigation'
  | 'missing_pod_evidence'
  | 'driver_warehouse_disagreement'
  | 'cash_variance_investigation'
  | 'duplicate_collection_or_delivery_evidence'
  | 'stale_source_references'
  | 'conflicting_outcomes'
  | 'authority_acknowledgement_unavailable';

export interface ReconciliationVarianceRecord {
  readonly varianceId: string;
  readonly category: ReconciliationVarianceCategory;
  readonly tenantId: TenantId;
  readonly sourceOperationIds: readonly string[];
  /** Explicitly null when expected value is unknown. */
  readonly expectedValue: string | null;
  /** Explicitly null when observed value is unknown. */
  readonly observedValue: string | null;
  /** Exact BigInt delta rendered as integer string (or null when unknown/non-numeric). */
  readonly exactDiscrepancy: string | null;
  readonly unitOrCurrency: string | null;
  readonly severity: VarianceSeverity;
  readonly resolutionEligible: boolean;
  readonly delegatedAuthority: DelegatedAuthorityCode;
  readonly evidenceRefs: readonly string[];
  readonly ownerActorId: ActorId | null;
  readonly historyRef: string;
  readonly recoveryScenario: ReconciliationRecoveryScenario;
}

// ---------------------------------------------------------------------------
// 3 Separated Reconciliation Domain Inputs
// ---------------------------------------------------------------------------

/** Domain A: Physical quantity conservation (P8.09 / P8.10 / P8.12 / P8.13). */
export interface ReconciliationQuantityLineInput {
  readonly manifestLineId: DispatchManifestLineId;
  readonly tenantId: TenantId;
  readonly sourceOperationId: string;
  readonly sourceVersion: number;
  readonly expectedSourceVersion: number;
  readonly stopId: DeliveryTripStopId;
  readonly attemptId: DeliveryAttemptId;
  readonly salesOrderId: SalesOrderId;
  readonly productId: ProductId;
  readonly expectedProductId: ProductId;
  readonly baseUnitId: UnitId;
  readonly expectedBaseUnitId: UnitId;
  readonly batchId: BatchId | null;
  readonly expectedBatchId: BatchId | null;
  /** P8.09 loaded & custody-acknowledged quantities (BigInt scaled integer). */
  readonly loadedQty: ScaledQuantity;
  readonly custodyAcknowledgedQty: ScaledQuantity;
  /** P8.10 delivered quantity. */
  readonly deliveredQty: ScaledQuantity;
  /** P8.12 not-delivered quantity & mutually exclusive 5-way breakdown. */
  readonly notDeliveredQty: ScaledQuantity;
  readonly notDeliveredBreakdown: NotDeliveredQuantityBreakdown;
  /** P8.13 driver-declared return vs warehouse physically received return. */
  readonly returnDeclarationId: DriverReturnDeclarationId | null;
  readonly driverDeclaredReturnQty: ScaledQuantity;
  readonly warehouseReturnHandoverId: WarehouseReturnHandoverId | null;
  /** Null when warehouse physical receipt has NOT occurred (never inferred from declared). */
  readonly warehousePhysicallyReceivedReturnQty: ScaledQuantity | null;
  readonly disputedReturnQty: ScaledQuantity;
  readonly unresolvedReturnQty: ScaledQuantity;
  readonly exceptionRefId: DeliveryExceptionId | null;
  readonly evidenceRefs: readonly string[];
}

/** Domain B: Delivery & POD evidence references (P8.10 / P8.11). */
export interface ReconciliationEvidenceItemInput {
  readonly stopId: DeliveryTripStopId;
  readonly attemptId: DeliveryAttemptId;
  readonly tenantId: TenantId;
  readonly sourceOperationId: string;
  readonly sourceVersion: number;
  readonly expectedSourceVersion: number;
  readonly outcomeRecorded: boolean;
  readonly conflictingOutcomeFlag: boolean;
  readonly podRecordId: PodRecordId | null;
  readonly podStatus: PodStatus | null;
  readonly evidenceRefs: readonly string[];
  readonly exceptionRefId: DeliveryExceptionId | null;
}

/** Domain C: Cash & collection evidence references (P8.14, BigInt paisa). */
export interface ReconciliationCollectionItemInput {
  readonly expectedCollectionId: ExpectedCollectionId;
  readonly declarationId: CollectionDeclarationId;
  readonly settlementId: DriverSettlementId | null;
  readonly tenantId: TenantId;
  readonly sourceOperationId: string;
  readonly sourceVersion: number;
  readonly expectedSourceVersion: number;
  readonly stopId: DeliveryTripStopId;
  readonly customerId: CustomerId;
  readonly salesOrderId: SalesOrderId;
  readonly invoiceId: InvoiceId | null;
  readonly paymentMethod: PaymentMethod;
  readonly currency: SupportedCostCurrency;
  /** Strictly distinct BigInt paisa layers. */
  readonly expectedAmountPaisa: PaisaAmount;
  readonly declaredAmountPaisa: PaisaAmount;
  readonly handedOverAmountPaisa: PaisaAmount | null;
  readonly verifiedAmountPaisa: PaisaAmount | null;
  readonly financialAuthorityAckRef: PaymentReceiptId | null;
  readonly financialAuthorityAcceptedAmountPaisa: PaisaAmount | null;
  /** Must remain strictly null when financial posting authority is unavailable. */
  readonly postedAmountPaisa: PaisaAmount | null;
  readonly evidenceRefs: readonly string[];
  readonly evidenceDigests: readonly string[];
  readonly exceptionRefId: DeliveryExceptionId | null;
}

export interface UpstreamAuthorityAvailability {
  readonly p33StockAuthorityAvailable: boolean;
  readonly p5PartyAuthorityAvailable: boolean;
  readonly p6CommercialAuthorityAvailable: boolean;
  /** Verified repository status: false (no PaymentReceipt/Khata posting service). */
  readonly p6PaymentsPostingAvailable: boolean;
  readonly p7WarehouseAuthorityAvailable: boolean;
}

export interface PriorReconciliationSnapshotRef {
  readonly snapshotId: string;
  readonly tenantId: TenantId;
  readonly version: number;
  readonly p804Status: DeliveryReconciliationStatus;
  readonly stage: ReconciliationLifecycleStage;
  readonly recordedAtUtc: string;
  readonly varianceIds: readonly string[];
}

export interface ReconciliationActors {
  readonly initiatorActorId: ActorId;
  readonly initiatorActorKind: ActorKind;
  readonly reviewerActorId: ActorId | null;
  readonly reviewerActorKind: ActorKind | null;
  readonly proposerActorId: ActorId | null;
  readonly proposerActorKind: ActorKind | null;
  readonly approverActorId: ActorId | null;
  readonly approverActorKind: ActorKind | null;
}

export interface ReconciliationUntrustedClaims extends UntrustedClientClaims {
  readonly assertedReconciliationStatus?: DeliveryReconciliationStatus;
  readonly assertedLifecycleStage?: ReconciliationLifecycleStage;
}

export interface ReconciliationAuthContext {
  readonly authResolverAvailable: boolean;
  readonly tenantContext: TenantContext;
  readonly principal: AuthPrincipal;
  readonly untrustedClientClaims?: ReconciliationUntrustedClaims | null;
}

export interface ResolutionProposalInput {
  readonly resolutionCase: ReconciliationResolutionCase;
  readonly targetVarianceIds: readonly string[];
  readonly evidenceRefs: readonly string[];
  readonly authorityConfirmationRef: string | null;
  readonly rationale: string;
}

export type ReconciliationAction =
  | 'validate_sources'
  | 'calculate_reconciliation'
  | 'submit_review'
  | 'propose_resolution'
  | 'supply_resolution_evidence'
  | 'attempt_reconciled_closure'
  | 'mark_blocked_or_unresolved';

export interface EvaluateDeliveryReconciliationInput {
  readonly operationId: string;
  readonly requestHashSha256: string;
  readonly action: ReconciliationAction;
  readonly tenantId: TenantId;
  readonly tripId: DeliveryTripId;
  readonly warehouseId: WarehouseId;
  readonly expectedWarehouseId: WarehouseId;
  readonly reconciliationId: string;
  readonly reconciliationVersion: number;
  readonly expectedReconciliationVersion: number;
  readonly currentP804Status: DeliveryReconciliationStatus;
  readonly targetP804Status: DeliveryReconciliationStatus;
  readonly currentStage: ReconciliationLifecycleStage;
  readonly quantityLines: readonly ReconciliationQuantityLineInput[];
  readonly evidenceItems: readonly ReconciliationEvidenceItemInput[];
  readonly collectionItems: readonly ReconciliationCollectionItemInput[];
  readonly openExceptionIds: readonly DeliveryExceptionId[];
  readonly authorities: UpstreamAuthorityAvailability;
  readonly priorSnapshots: readonly PriorReconciliationSnapshotRef[];
  readonly priorSourceOperationIds: readonly string[];
  readonly resolutionProposal: ResolutionProposalInput | null;
  readonly actors: ReconciliationActors;
  readonly auth: ReconciliationAuthContext;
  readonly reason: string | null;
  readonly evidenceKeys: readonly string[];
  readonly referenceKeys: readonly string[];
  readonly evaluatedAtUtc: string;
  readonly priorOperationHashes?: ReadonlyMap<string, string>;
  readonly requestedAuthorityClaims?: AuthorityBoundaryClaims | null;
}

// ---------------------------------------------------------------------------
// Separated Domain Summaries & Evaluation Output
// ---------------------------------------------------------------------------

export interface QuantityReconciliationSummary {
  readonly totalLoadedQty: bigint;
  readonly totalCustodyAcknowledgedQty: bigint;
  readonly totalDeliveredQty: bigint;
  readonly totalNotDeliveredQty: bigint;
  readonly totalDriverDeclaredReturnQty: bigint;
  readonly totalWarehousePhysicallyReceivedReturnQty: bigint | null;
  readonly totalDisputedReturnQty: bigint;
  readonly totalUnresolvedQty: bigint;
  readonly totalConservationDeltaQty: bigint;
  readonly conservationBalanced: boolean;
}

export interface EvidenceReconciliationSummary {
  readonly totalStopsChecked: number;
  readonly verifiedPodCount: number;
  readonly missingPodCount: number;
  readonly disputedOrRejectedPodCount: number;
  readonly conflictingOutcomeCount: number;
}

export interface MonetaryReconciliationSummary {
  readonly currency: SupportedCostCurrency | null;
  readonly totalExpectedPaisa: bigint;
  readonly totalDeclaredPaisa: bigint;
  readonly totalHandedOverPaisa: bigint | null;
  readonly totalVerifiedPaisa: bigint | null;
  readonly totalFinancialAuthorityAcceptedPaisa: bigint | null;
  /** Strictly null while financial posting authority is unavailable. */
  readonly totalPostedPaisa: bigint | null;
  /** Exact BigInt paisa formula: DeclaredAmountPaisa - VerifiedAmountPaisa (null if verified unknown). */
  readonly varianceDeclaredMinusVerifiedPaisa: bigint | null;
  readonly financialAuthorityUnavailable: boolean;
}

export interface ReconciliationEvaluationResult {
  readonly governanceVersion: typeof RECONCILIATION_GOVERNANCE_VERSION;
  readonly lockSubTier: typeof DELIVERY_LOCK_SUB_TIER;
  readonly warehousePostingFlag: 'WAREHOUSE_POSTING_DISABLED';
  readonly allowed: boolean;
  readonly idempotentReplay: boolean;
  readonly nextVersion: number | null;
  readonly nextLifecycleStage: ReconciliationLifecycleStage;
  readonly p804TransitionAllowed: boolean;
  readonly quantitySummary: QuantityReconciliationSummary;
  readonly evidenceSummary: EvidenceReconciliationSummary;
  readonly monetarySummary: MonetaryReconciliationSummary;
  readonly variances: readonly ReconciliationVarianceRecord[];
  readonly preservedSnapshotIds: readonly string[];
  readonly requiresServerSideAuthorization: true;
  readonly issues: readonly ReconciliationIssue[];
  readonly workflowDiagnostics: readonly DeliveryWorkflowDiagnostic[];
  readonly executesStockMovementOrAdjustment: false;
  readonly executesWarehouseReceiptOrDisposition: false;
  readonly issuesReceiptOrRefund: false;
  readonly postsInvoiceOrArOrKhata: false;
  readonly postsFinancialLedger: false;
  readonly autoWritesOffVariance: false;
  readonly resolutionProposalIsApprovedResolution: false;
  readonly reconciledEvidenceIsStockLedgerReconciled: false;
  readonly reconciledEvidenceIsFinancialLedgerReconciled: false;
  readonly declaredReturnIsPhysicallyReceived: false;
  readonly enablesWarehousePosting: false;
  readonly mutatesExistingAuthorityModules: false;
  readonly isLiveAuthorization: false;
  readonly isPersisted: false;
}

// ---------------------------------------------------------------------------
// 14 History-Preserving Recovery Playbooks
// ---------------------------------------------------------------------------

export type ReconciliationRecoveryScenario =
  | 'quantity_shortage'
  | 'quantity_surplus'
  | 'wrong_batch_unit'
  | 'missing_pod'
  | 'disputed_delivery'
  | 'driver_warehouse_return_mismatch'
  | 'partial_physical_return'
  | 'cash_shortage'
  | 'cash_surplus'
  | 'duplicate_collection_evidence'
  | 'missing_financial_authority'
  | 'stale_source_versions'
  | 'conflicting_reconciliation_results'
  | 'interrupted_review_or_recovery';

export interface ReconciliationRecoveryPlaybook {
  readonly scenario: ReconciliationRecoveryScenario;
  readonly preservesSourceEvidenceAndPriorVersions: true;
  readonly autoWritesOffVariance: false;
  readonly autoAdjustsStock: false;
  readonly autoPostsRefundOrLedger: false;
  readonly delegatedAuthority: DelegatedAuthorityCode;
  readonly requiresIndependentApproval: boolean;
  readonly recommendedAction: string;
}

export const RECONCILIATION_RECOVERY_PLAYBOOKS: Readonly<
  Record<ReconciliationRecoveryScenario, ReconciliationRecoveryPlaybook>
> = Object.freeze({
  quantity_shortage: Object.freeze({
    scenario: 'quantity_shortage',
    preservesSourceEvidenceAndPriorVersions: true,
    autoWritesOffVariance: false,
    autoAdjustsStock: false,
    autoPostsRefundOrLedger: false,
    delegatedAuthority: 'P3.3',
    requiresIndependentApproval: true,
    recommendedAction:
      'Retain exact negative quantity delta and open investigation exception; delegate any authorized stock adjustment strictly to P3.3.',
  }),
  quantity_surplus: Object.freeze({
    scenario: 'quantity_surplus',
    preservesSourceEvidenceAndPriorVersions: true,
    autoWritesOffVariance: false,
    autoAdjustsStock: false,
    autoPostsRefundOrLedger: false,
    delegatedAuthority: 'P3.3',
    requiresIndependentApproval: true,
    recommendedAction:
      'Record exact positive quantity surplus and hold pending independent physical verification; never absorb silently into delivered totals.',
  }),
  wrong_batch_unit: Object.freeze({
    scenario: 'wrong_batch_unit',
    preservesSourceEvidenceAndPriorVersions: true,
    autoWritesOffVariance: false,
    autoAdjustsStock: false,
    autoPostsRefundOrLedger: false,
    delegatedAuthority: 'P7',
    requiresIndependentApproval: true,
    recommendedAction:
      'Block closure on SKU/unit/batch mismatch; route goods to P7 inspection/quarantine without rewriting expected manifest identity.',
  }),
  missing_pod: Object.freeze({
    scenario: 'missing_pod',
    preservesSourceEvidenceAndPriorVersions: true,
    autoWritesOffVariance: false,
    autoAdjustsStock: false,
    autoPostsRefundOrLedger: false,
    delegatedAuthority: 'P8',
    requiresIndependentApproval: false,
    recommendedAction:
      'Keep stop reconciliation incomplete until verified P8.11 POD evidence is attached or an approved exception is logged.',
  }),
  disputed_delivery: Object.freeze({
    scenario: 'disputed_delivery',
    preservesSourceEvidenceAndPriorVersions: true,
    autoWritesOffVariance: false,
    autoAdjustsStock: false,
    autoPostsRefundOrLedger: false,
    delegatedAuthority: 'P6',
    requiresIndependentApproval: true,
    recommendedAction:
      'Preserve rejected/disputed POD and outcome records immutably; escalate commercial dispute to P6 with supporting evidence.',
  }),
  driver_warehouse_return_mismatch: Object.freeze({
    scenario: 'driver_warehouse_return_mismatch',
    preservesSourceEvidenceAndPriorVersions: true,
    autoWritesOffVariance: false,
    autoAdjustsStock: false,
    autoPostsRefundOrLedger: false,
    delegatedAuthority: 'P7',
    requiresIndependentApproval: true,
    recommendedAction:
      'Preserve both driver-declared and warehouse-counted return quantities; require independent P7 dock recount and exception sign-off.',
  }),
  partial_physical_return: Object.freeze({
    scenario: 'partial_physical_return',
    preservesSourceEvidenceAndPriorVersions: true,
    autoWritesOffVariance: false,
    autoAdjustsStock: false,
    autoPostsRefundOrLedger: false,
    delegatedAuthority: 'P7',
    requiresIndependentApproval: true,
    recommendedAction:
      'Keep unreceived remainder explicitly in unresolvedReturnQty; never treat declared return as physically received stock.',
  }),
  cash_shortage: Object.freeze({
    scenario: 'cash_shortage',
    preservesSourceEvidenceAndPriorVersions: true,
    autoWritesOffVariance: false,
    autoAdjustsStock: false,
    autoPostsRefundOrLedger: false,
    delegatedAuthority: 'P6',
    requiresIndependentApproval: true,
    recommendedAction:
      'Record exact positive BigInt variance (declared - verified > 0) and escalate to P6 under P6-OD-08 / P8-OD-02 with zero auto-write-off.',
  }),
  cash_surplus: Object.freeze({
    scenario: 'cash_surplus',
    preservesSourceEvidenceAndPriorVersions: true,
    autoWritesOffVariance: false,
    autoAdjustsStock: false,
    autoPostsRefundOrLedger: false,
    delegatedAuthority: 'P6',
    requiresIndependentApproval: true,
    recommendedAction:
      'Record exact negative BigInt variance (declared - verified < 0) and hold surplus for independent P6 audit and allocation review.',
  }),
  duplicate_collection_evidence: Object.freeze({
    scenario: 'duplicate_collection_evidence',
    preservesSourceEvidenceAndPriorVersions: true,
    autoWritesOffVariance: false,
    autoAdjustsStock: false,
    autoPostsRefundOrLedger: false,
    delegatedAuthority: 'P6',
    requiresIndependentApproval: true,
    recommendedAction:
      'Block duplicate declaration or evidence digest immediately; preserve original record and require P6 review before resolving.',
  }),
  missing_financial_authority: Object.freeze({
    scenario: 'missing_financial_authority',
    preservesSourceEvidenceAndPriorVersions: true,
    autoWritesOffVariance: false,
    autoAdjustsStock: false,
    autoPostsRefundOrLedger: false,
    delegatedAuthority: 'P6',
    requiresIndependentApproval: true,
    recommendedAction:
      'Keep postedAmountPaisa strictly null and hold in authority_confirmation_pending until P6 PaymentReceipt posting service is implemented.',
  }),
  stale_source_versions: Object.freeze({
    scenario: 'stale_source_versions',
    preservesSourceEvidenceAndPriorVersions: true,
    autoWritesOffVariance: false,
    autoAdjustsStock: false,
    autoPostsRefundOrLedger: false,
    delegatedAuthority: 'P8',
    requiresIndependentApproval: false,
    recommendedAction:
      'Reject stale source references or snapshot version; reload latest immutable P8.09-P8.14 source versions and recalculate.',
  }),
  conflicting_reconciliation_results: Object.freeze({
    scenario: 'conflicting_reconciliation_results',
    preservesSourceEvidenceAndPriorVersions: true,
    autoWritesOffVariance: false,
    autoAdjustsStock: false,
    autoPostsRefundOrLedger: false,
    delegatedAuthority: 'P8',
    requiresIndependentApproval: true,
    recommendedAction:
      'Retain all prior reconciliation snapshots immutably; block closure and trigger independent supervisor audit of conflicting outcomes.',
  }),
  interrupted_review_or_recovery: Object.freeze({
    scenario: 'interrupted_review_or_recovery',
    preservesSourceEvidenceAndPriorVersions: true,
    autoWritesOffVariance: false,
    autoAdjustsStock: false,
    autoPostsRefundOrLedger: false,
    delegatedAuthority: 'P8',
    requiresIndependentApproval: false,
    recommendedAction:
      'Resume from incomplete state with explicit reopen reason while preserving every prior snapshot and open variance reference.',
  }),
});

export function getReconciliationRecoveryPlaybook(
  scenario: ReconciliationRecoveryScenario,
): ReconciliationRecoveryPlaybook {
  return RECONCILIATION_RECOVERY_PLAYBOOKS[scenario];
}
