/**
 * P8.12 — Partial, Failed & Rescheduled Delivery Governance Contracts.
 *
 * Pure, DB-agnostic, immutable contracts governing partial deliveries, failed
 * attempts, customer refusals, rescheduling proposals, and mutually exclusive
 * accounting of not-delivered quantities using exact BigInt arithmetic
 * (`QUANTITY_SCALE = 1000`).
 *
 * STRICT AUTHORITY & NON-CLAIM BOUNDARIES:
 * - A reschedule proposal is NOT an authorized schedule change.
 * - Customer refusal is NOT a commercial cancellation, refund, or credit note.
 * - Failed delivery does NOT automatically mean stock returned to warehouse.
 * - Partial delivery does NOT automatically close remaining fulfilment demand.
 * - Physical return confirmation requires warehouse authority (P7.15), distinct
 *   from driver return declaration.
 * - Lifecycle authority delegates strictly to P8.04 (`delivery_stop` machine).
 * - Preserves `DELIVERY_LOCK_SUB_TIER = '5.75'` and `WAREHOUSE_POSTING_DISABLED`.
 * - Deep-import only; `src/shared/index.ts` is intentionally NOT modified.
 */

import type { BatchId } from './batchInventory.ts';
import type { ProductId } from './catalogue.ts';
import type { UnitId } from './catalogueTaxonomy.ts';
import {
  DELIVERY_LOCK_SUB_TIER,
  type DeliveryAttemptId,
  type DeliveryExceptionId,
  type DeliveryRescheduleId,
  type DeliveryStopStatus,
  type DeliveryTripId,
  type DeliveryTripStatus,
  type DeliveryTripStopId,
  type DispatchManifestLineId,
  type DriverReturnDeclarationId,
  type PodRecordId,
  type WarehouseReturnHandoverId,
} from './deliveryContracts.ts';
import type { UntrustedClientClaims } from './deliveryWorkflowEngine.ts';
import type { DeliveryWorkflowDiagnostic } from './deliveryWorkflowErrors.ts';
import type { AuthorityBoundaryClaims } from './deliveryWorkflowInvariants.ts';
import type { CustomerId, PartyId } from './partyIdentityContracts.ts';
import type { PodOutcomeGovernanceStages } from './proofOfDeliveryContracts.ts';
import type { ScaledQuantity } from './quantity.ts';
import type { SalesOrderId, SalesOrderLineId } from './salesOrderContracts.ts';
import type {
  ActorId,
  ActorKind,
  AuthPrincipal,
  TenantContext,
  TenantId,
} from './security.ts';
import type { DispatchManifestId } from './transferContracts.ts';
import type { DriverAssignmentRefId } from './vanLoadPlanningContracts.ts';
import type { WarehouseId } from './warehouse.ts';

export const DELIVERY_OUTCOME_GOVERNANCE_VERSION = 'p8.12.v1' as const;

export const OUTCOME_NON_CLAIMS = Object.freeze({
  lockSubTier: DELIVERY_LOCK_SUB_TIER,
  executesLiveDelivery: false as const,
  authorizesRescheduleExecution: false as const,
  mutatesSalesOrderOrFulfilment: false as const,
  closesRemainingFulfilmentDemand: false as const,
  movesStockOrReservations: false as const,
  failedDeliveryImpliesStockReturned: false as const,
  refusalImpliesCommercialCancellation: false as const,
  postsFinancialReceiptOrRefund: false as const,
  issuesCreditNote: false as const,
  executesWarehouseReturnReceipt: false as const,
  executesReturnDisposition: false as const,
  enablesWarehousePosting: false as const,
  modifiesPartyIdentity: false as const,
  isLiveAuthorization: false as const,
  isPersisted: false as const,
});

// ---------------------------------------------------------------------------
// 10 Delivery Outcome Classifications
// ---------------------------------------------------------------------------

export type DeliveryOutcomeClassification =
  | 'full_delivery'
  | 'partial_delivery'
  | 'customer_refusal'
  | 'customer_unavailable'
  | 'address_or_location_issue'
  | 'damaged_or_disputed_goods'
  | 'failed_delivery'
  | 'rescheduled_delivery'
  | 'cancelled_stop'
  | 'unresolved_delivery_outcome';

// ---------------------------------------------------------------------------
// Error Codes
// ---------------------------------------------------------------------------

export enum DeliveryOutcomeErrorCode {
  CrossTenantMismatch = 'DLV_OUT_CROSS_TENANT_MISMATCH',
  CustomerMismatch = 'DLV_OUT_CUSTOMER_MISMATCH',
  InvalidQuantity = 'DLV_OUT_INVALID_QUANTITY',
  ConservationViolation = 'DLV_OUT_CONSERVATION_VIOLATION',
  NotDeliveredBreakdownMismatch = 'DLV_OUT_BREAKDOWN_MISMATCH',
  OverDeliveryForbidden = 'DLV_OUT_OVER_DELIVERY_FORBIDDEN',
  DuplicateLineRef = 'DLV_OUT_DUPLICATE_LINE_REF',
  DuplicateAttempt = 'DLV_OUT_DUPLICATE_ATTEMPT',
  ContradictoryAttemptOutcome = 'DLV_OUT_CONTRADICTORY_OUTCOME',
  DuplicateOperation = 'DLV_OUT_DUPLICATE_OPERATION',
  IdempotencyPayloadConflict = 'DLV_OUT_IDEMPOTENCY_CONFLICT',
  StaleVersion = 'DLV_OUT_STALE_VERSION',
  TerminalStateLocked = 'DLV_OUT_TERMINAL_STATE_LOCKED',
  InvalidTransition = 'DLV_OUT_INVALID_TRANSITION',
  CustodyOrAssignmentRequired = 'DLV_OUT_CUSTODY_OR_ASSIGNMENT_REQUIRED',
  PreHandoverRequiredForCancel = 'DLV_OUT_PRE_HANDOVER_REQUIRED',
  MissingReason = 'DLV_OUT_MISSING_REASON',
  MissingEvidence = 'DLV_OUT_MISSING_EVIDENCE',
  OutcomeQuantityRuleViolation = 'DLV_OUT_QTY_RULE_VIOLATION',
  ReturnVerificationViolation = 'DLV_OUT_RETURN_VERIFICATION_VIOLATION',
  RescheduleConflict = 'DLV_OUT_RESCHEDULE_CONFLICT',
  RescheduleHistoryLost = 'DLV_OUT_RESCHEDULE_HISTORY_LOST',
  TimestampInvalid = 'DLV_OUT_TIMESTAMP_INVALID',
  AuthUnavailable = 'DLV_OUT_AUTH_UNAVAILABLE',
  UntrustedAuthClaim = 'DLV_OUT_UNTRUSTED_AUTH_CLAIM',
  AiActorForbidden = 'DLV_OUT_AI_ACTOR_FORBIDDEN',
  SodViolation = 'DLV_OUT_SOD_VIOLATION',
  NonClaimBoundaryBreach = 'DLV_OUT_NON_CLAIM_BREACH',
}

export interface DeliveryOutcomeIssue {
  readonly code: DeliveryOutcomeErrorCode;
  readonly severity: 'error' | 'warning';
  readonly ref: string | null;
  readonly message: string;
  readonly recoveryGuidance: string;
}

// ---------------------------------------------------------------------------
// Quantity Accounting Contracts (Exact BigInt, Mutually Exclusive Breakdown)
// ---------------------------------------------------------------------------

/**
 * Mutually exclusive classification of `notDeliveredQty`.
 * Invariant: sum of all 5 fields === `notDeliveredQty` (zero double counting).
 */
export interface NotDeliveredQuantityBreakdown {
  readonly proposedReturnQty: ScaledQuantity;
  readonly returnPhysicallyUnverifiedQty: ScaledQuantity;
  readonly disputedQty: ScaledQuantity;
  readonly stillInCustodyQty: ScaledQuantity;
  readonly unresolvedQty: ScaledQuantity;
}

export interface OutcomeLineAccountingInput {
  readonly manifestLineId: DispatchManifestLineId;
  readonly salesOrderId: SalesOrderId;
  readonly salesOrderLineId: SalesOrderLineId;
  readonly productId: ProductId;
  readonly baseUnitId: UnitId;
  readonly batchId: BatchId | null;
  /** Exact BigInt scaled integer (`QUANTITY_SCALE = 1000`). */
  readonly expectedQty: ScaledQuantity;
  readonly deliveredQty: ScaledQuantity;
  readonly notDeliveredQty: ScaledQuantity;
  /** Delivered quantity already verified in earlier immutable attempts on this line. */
  readonly priorVerifiedDeliveredQty: ScaledQuantity;
  readonly breakdown: NotDeliveredQuantityBreakdown;
  readonly returnDeclarationId: DriverReturnDeclarationId | null;
  readonly warehouseReturnHandoverId: WarehouseReturnHandoverId | null;
  readonly warehouseReturnPhysicallyConfirmed: boolean;
  readonly exceptionRefId: DeliveryExceptionId | null;
}

// ---------------------------------------------------------------------------
// Rescheduling & Attempt History Contracts
// ---------------------------------------------------------------------------

export interface DeliveryScheduleRef {
  readonly scheduleId: string;
  readonly plannedWindowStartUtc: string;
  readonly plannedWindowEndUtc: string;
  readonly scheduleVersion: number;
}

export interface RescheduleProposalContract {
  readonly rescheduleId: DeliveryRescheduleId;
  readonly tenantId: TenantId;
  readonly tripId: DeliveryTripId;
  readonly stopId: DeliveryTripStopId;
  readonly customerPartyId: PartyId;
  readonly customerId: CustomerId;
  readonly previousSchedule: DeliveryScheduleRef;
  readonly proposedSchedule: DeliveryScheduleRef;
  readonly preservedScheduleIds: readonly string[];
  readonly reason: string;
  readonly evidenceKeys: readonly string[];
  readonly isProposalOnly: true;
}

export interface PriorOutcomeAttemptRef {
  readonly attemptId: DeliveryAttemptId;
  readonly attemptNumber: number;
  readonly stopId: DeliveryTripStopId;
  readonly classification: DeliveryOutcomeClassification;
  readonly deliveredQtyByManifestLine: ReadonlyMap<DispatchManifestLineId, ScaledQuantity>;
  readonly evidenceKeys: readonly string[];
}

export interface DeliveryOutcomeActors {
  readonly driverActorId: ActorId;
  readonly driverActorKind: ActorKind;
  readonly approverActorId: ActorId | null;
  readonly approverActorKind: ActorKind | null;
  readonly warehouseReturnReceiverActorId: ActorId | null;
  readonly warehouseReturnReceiverActorKind: ActorKind | null;
}

export interface DeliveryOutcomeAuthContext {
  readonly authResolverAvailable: boolean;
  readonly tenantContext: TenantContext;
  readonly principal: AuthPrincipal;
  readonly untrustedClientClaims?: UntrustedClientClaims | null;
}

export interface EvaluateDeliveryOutcomeInput {
  readonly operationId: string;
  readonly requestHashSha256: string;
  readonly tenantId: TenantId;
  readonly warehouseId: WarehouseId;
  readonly tripId: DeliveryTripId;
  readonly stopId: DeliveryTripStopId;
  readonly attemptId: DeliveryAttemptId;
  readonly attemptNumber: number;
  readonly manifestId: DispatchManifestId;
  readonly customerPartyId: PartyId;
  readonly customerId: CustomerId;
  readonly assignmentRefId: DriverAssignmentRefId | null;
  readonly custodyHandoverAccepted: boolean;
  readonly manifestHandedOver: boolean;
  readonly tripStatus: DeliveryTripStatus;
  readonly tripVersion: number;
  readonly expectedTripVersion: number;
  readonly currentStopStatus: DeliveryStopStatus;
  readonly targetStopStatus: DeliveryStopStatus;
  readonly stopVersion: number;
  readonly expectedStopVersion: number;
  readonly classification: DeliveryOutcomeClassification;
  readonly lines: readonly OutcomeLineAccountingInput[];
  readonly podRecordId: PodRecordId | null;
  readonly podEvidenceVerified: boolean;
  readonly podEvidenceUnavailable: boolean;
  readonly podStages: PodOutcomeGovernanceStages | null;
  readonly refusalEvidenceKeys: readonly string[];
  readonly failureReason: string | null;
  readonly reason: string | null;
  readonly evidenceKeys: readonly string[];
  readonly referenceKeys: readonly string[];
  readonly rescheduleProposal: RescheduleProposalContract | null;
  readonly existingRescheduleIds: readonly DeliveryRescheduleId[];
  readonly priorAttempts: readonly PriorOutcomeAttemptRef[];
  readonly actors: DeliveryOutcomeActors;
  readonly auth: DeliveryOutcomeAuthContext;
  readonly evaluatedAtUtc: string;
  readonly priorOperationHashes?: ReadonlyMap<string, string>;
  readonly requestedAuthorityClaims?: AuthorityBoundaryClaims | null;
}

export interface FailureAndRefusalGovernanceStages {
  readonly attemptRecorded: boolean;
  readonly failureReasonRecorded: boolean;
  readonly refusalEvidenceSupplied: boolean;
  readonly podEvidenceVerified: boolean;
  readonly podEvidenceUnavailable: boolean;
  readonly remainingQuantityAccounted: boolean;
  readonly returnProposed: boolean;
  readonly physicalReturnConfirmedByWarehouse: boolean;
}

export interface DeliveryOutcomeEvaluationResult {
  readonly governanceVersion: typeof DELIVERY_OUTCOME_GOVERNANCE_VERSION;
  readonly lockSubTier: typeof DELIVERY_LOCK_SUB_TIER;
  readonly allowed: boolean;
  readonly idempotentReplay: boolean;
  readonly nextStopVersion: number | null;
  readonly conservationBalanced: boolean;
  readonly breakdownBalanced: boolean;
  readonly p804StopTransitionAllowed: boolean;
  readonly failureRefusalStages: FailureAndRefusalGovernanceStages;
  readonly preservedAttemptIds: readonly DeliveryAttemptId[];
  readonly preservedScheduleIds: readonly string[];
  readonly totalExpectedQty: bigint;
  readonly totalDeliveredQty: bigint;
  readonly totalNotDeliveredQty: bigint;
  readonly totalUnresolvedQty: bigint;
  readonly rescheduleRemainsProposalOnly: boolean;
  readonly remainingDemandRemainsOpen: true;
  readonly requiresServerSideAuthorization: true;
  readonly issues: readonly DeliveryOutcomeIssue[];
  readonly workflowDiagnostics: readonly DeliveryWorkflowDiagnostic[];
  readonly executesLiveDelivery: false;
  readonly authorizesRescheduleExecution: false;
  readonly mutatesSalesOrderOrFulfilment: false;
  readonly closesRemainingFulfilmentDemand: false;
  readonly movesStockOrReservations: false;
  readonly failedDeliveryImpliesStockReturned: false;
  readonly refusalImpliesCommercialCancellation: false;
  readonly postsFinancialReceiptOrRefund: false;
  readonly issuesCreditNote: false;
  readonly executesWarehouseReturnReceipt: false;
  readonly executesReturnDisposition: false;
  readonly enablesWarehousePosting: false;
  readonly modifiesPartyIdentity: false;
  readonly isLiveAuthorization: false;
  readonly isPersisted: false;
}

// ---------------------------------------------------------------------------
// 12 History-Preserving Recovery Playbooks
// ---------------------------------------------------------------------------

export type OutcomeRecoveryScenario =
  | 'partial_delivery'
  | 'customer_unavailable'
  | 'customer_refusal'
  | 'incorrect_address'
  | 'damaged_or_disputed_goods'
  | 'duplicate_failed_attempt'
  | 'reschedule_conflict'
  | 'driver_interruption'
  | 'missing_pod_evidence'
  | 'terminal_trip_conflict'
  | 'unresolved_quantity_recovery'
  | 'contradictory_attempt_outcomes';

export interface OutcomeRecoveryPlaybook {
  readonly scenario: OutcomeRecoveryScenario;
  readonly preservesAttemptAndEvidenceHistory: true;
  readonly autoClosesFulfilmentDemand: false;
  readonly autoRestocksInventory: false;
  readonly autoCancelsOrderOrRefunds: false;
  readonly requiresReasonOrException: boolean;
  readonly requiresIndependentApproval: boolean;
  readonly recommendedAction: string;
}

export const OUTCOME_RECOVERY_PLAYBOOKS: Readonly<
  Record<OutcomeRecoveryScenario, OutcomeRecoveryPlaybook>
> = Object.freeze({
  partial_delivery: Object.freeze({
    scenario: 'partial_delivery',
    preservesAttemptAndEvidenceHistory: true,
    autoClosesFulfilmentDemand: false,
    autoRestocksInventory: false,
    autoCancelsOrderOrRefunds: false,
    requiresReasonOrException: true,
    requiresIndependentApproval: false,
    recommendedAction:
      'Account for Q_delivered and mutually exclusive not-delivered breakdown; keep remaining P6 fulfilment demand open pending commercial decision.',
  }),
  customer_unavailable: Object.freeze({
    scenario: 'customer_unavailable',
    preservesAttemptAndEvidenceHistory: true,
    autoClosesFulfilmentDemand: false,
    autoRestocksInventory: false,
    autoCancelsOrderOrRefunds: false,
    requiresReasonOrException: true,
    requiresIndependentApproval: false,
    recommendedAction:
      'Record failed attempt with deliveredQty=0n, keep goods in vehicle custody (stillInCustodyQty or proposedReturnQty), and propose reschedule or dock handover.',
  }),
  customer_refusal: Object.freeze({
    scenario: 'customer_refusal',
    preservesAttemptAndEvidenceHistory: true,
    autoClosesFulfilmentDemand: false,
    autoRestocksInventory: false,
    autoCancelsOrderOrRefunds: false,
    requiresReasonOrException: true,
    requiresIndependentApproval: false,
    recommendedAction:
      'Record refusal reason and evidence without cancelling the P6 order or issuing refunds; retain custody until physical warehouse return confirmation.',
  }),
  incorrect_address: Object.freeze({
    scenario: 'incorrect_address',
    preservesAttemptAndEvidenceHistory: true,
    autoClosesFulfilmentDemand: false,
    autoRestocksInventory: false,
    autoCancelsOrderOrRefunds: false,
    requiresReasonOrException: true,
    requiresIndependentApproval: false,
    recommendedAction:
      'Record address_or_location_issue with deliveredQty=0n, route address correction through P5 outlet authority, and propose reschedule or return.',
  }),
  damaged_or_disputed_goods: Object.freeze({
    scenario: 'damaged_or_disputed_goods',
    preservesAttemptAndEvidenceHistory: true,
    autoClosesFulfilmentDemand: false,
    autoRestocksInventory: false,
    autoCancelsOrderOrRefunds: false,
    requiresReasonOrException: true,
    requiresIndependentApproval: true,
    recommendedAction:
      'Segregate affected units into disputedQty with DeliveryException; never auto-restock or mark pickable before P7.15 inspection.',
  }),
  duplicate_failed_attempt: Object.freeze({
    scenario: 'duplicate_failed_attempt',
    preservesAttemptAndEvidenceHistory: true,
    autoClosesFulfilmentDemand: false,
    autoRestocksInventory: false,
    autoCancelsOrderOrRefunds: false,
    requiresReasonOrException: false,
    requiresIndependentApproval: false,
    recommendedAction:
      'Reject duplicate attemptId/attemptNumber; return idempotent ack only when operationId and SHA-256 request hash match identically.',
  }),
  reschedule_conflict: Object.freeze({
    scenario: 'reschedule_conflict',
    preservesAttemptAndEvidenceHistory: true,
    autoClosesFulfilmentDemand: false,
    autoRestocksInventory: false,
    autoCancelsOrderOrRefunds: false,
    requiresReasonOrException: true,
    requiresIndependentApproval: true,
    recommendedAction:
      'Reject stale/conflicting reschedule proposal; reload latest stop/trip versions, preserve prior schedule IDs, and obtain independent approval.',
  }),
  driver_interruption: Object.freeze({
    scenario: 'driver_interruption',
    preservesAttemptAndEvidenceHistory: true,
    autoClosesFulfilmentDemand: false,
    autoRestocksInventory: false,
    autoCancelsOrderOrRefunds: false,
    requiresReasonOrException: true,
    requiresIndependentApproval: true,
    recommendedAction:
      'Hold undelivered quantities in stillInCustodyQty/unresolvedQty, complete P8.08 reassignment and custody transfer before reattempt.',
  }),
  missing_pod_evidence: Object.freeze({
    scenario: 'missing_pod_evidence',
    preservesAttemptAndEvidenceHistory: true,
    autoClosesFulfilmentDemand: false,
    autoRestocksInventory: false,
    autoCancelsOrderOrRefunds: false,
    requiresReasonOrException: true,
    requiresIndependentApproval: true,
    recommendedAction:
      'Hold stop in *_pending_pod state and mark podEvidenceUnavailable; never finalize delivered_verified or partially_delivered without verified POD.',
  }),
  terminal_trip_conflict: Object.freeze({
    scenario: 'terminal_trip_conflict',
    preservesAttemptAndEvidenceHistory: true,
    autoClosesFulfilmentDemand: false,
    autoRestocksInventory: false,
    autoCancelsOrderOrRefunds: false,
    requiresReasonOrException: true,
    requiresIndependentApproval: true,
    recommendedAction:
      'Block mutation or reschedule against closed/cancelled trip; open a new trip plan referencing prior exception history instead.',
  }),
  unresolved_quantity_recovery: Object.freeze({
    scenario: 'unresolved_quantity_recovery',
    preservesAttemptAndEvidenceHistory: true,
    autoClosesFulfilmentDemand: false,
    autoRestocksInventory: false,
    autoCancelsOrderOrRefunds: false,
    requiresReasonOrException: true,
    requiresIndependentApproval: true,
    recommendedAction:
      'Preserve non-zero unresolvedQty explicitly without silent zeroing; reconcile via exception investigation and independent sign-off.',
  }),
  contradictory_attempt_outcomes: Object.freeze({
    scenario: 'contradictory_attempt_outcomes',
    preservesAttemptAndEvidenceHistory: true,
    autoClosesFulfilmentDemand: false,
    autoRestocksInventory: false,
    autoCancelsOrderOrRefunds: false,
    requiresReasonOrException: true,
    requiresIndependentApproval: true,
    recommendedAction:
      'Reject contradictory outcome claiming full_delivery or double-counting prior deliveredQty; escalate to exception review preserving all attempts.',
  }),
});

export function getOutcomeRecoveryPlaybook(
  scenario: OutcomeRecoveryScenario,
): OutcomeRecoveryPlaybook {
  return OUTCOME_RECOVERY_PLAYBOOKS[scenario];
}
