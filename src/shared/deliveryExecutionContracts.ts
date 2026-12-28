/**
 * P8.10 — Delivery Execution & Stop-Level Management Contracts.
 *
 * Pure, DB-agnostic, immutable contracts tracing a delivery trip from accepted
 * P8.09 custody handover through individual customer stops and immutable attempt
 * records to trip completion pending reconciliation.
 *
 * STRICT AUTHORITY & NON-CLAIM BOUNDARIES:
 * - Lifecycle authority delegates strictly to P8.04 (`deliveryWorkflowContracts.ts`
 *   / `deliveryWorkflowValidators.ts`) — ZERO conflicting state machines.
 * - Stop attempt recorded != stop delivered/completed.
 * - GPS/location metadata is OPTIONAL supporting evidence, NEVER sole proof of delivery.
 * - Zero P3.3 stock ledger, P3.5 reservation, P6 order/invoice/receipt/refund mutations.
 * - Zero invented canonical customer or employee IDs (`hasCanonicalP5EmployeeId: false`).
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
  type DeliveryExecutionOutcome,
  type DeliveryRescheduleId,
  type DeliveryStopStatus,
  type DeliveryTripId,
  type DeliveryTripStatus,
  type DeliveryTripStopId,
  type DispatchManifestLineId,
  type PodRecordId,
} from './deliveryContracts.ts';
import type { UntrustedClientClaims } from './deliveryWorkflowEngine.ts';
import type { DeliveryExecutionWorkflowState } from './deliveryWorkflowContracts.ts';
import type { DeliveryWorkflowDiagnostic } from './deliveryWorkflowErrors.ts';
import type { AuthorityBoundaryClaims } from './deliveryWorkflowInvariants.ts';
import type { OutletGeographicCoordinatesRef, OutletId } from './outletIdentityContracts.ts';
import type { CustomerId, PartyId } from './partyIdentityContracts.ts';
import type { ScaledQuantity } from './quantity.ts';
import type { SalesOrderId, SalesOrderLineId } from './salesOrderContracts.ts';
import type { ActorId, ActorKind, AuthPrincipal, TenantContext, TenantId } from './security.ts';
import type { DispatchManifestId } from './transferContracts.ts';
import type { DriverAssignmentRefId } from './vanLoadPlanningContracts.ts';
import type { WarehouseId } from './warehouse.ts';
import type { HandoverRefId } from './warehousePackingDispatchContracts.ts';

export const DELIVERY_EXECUTION_GOVERNANCE_VERSION = 'p8.10.v1' as const;

export const EXECUTION_NON_CLAIMS = Object.freeze({
  lockSubTier: DELIVERY_LOCK_SUB_TIER,
  attemptRecordedImpliesCompleted: false as const,
  gpsAloneProvesDelivery: false as const,
  executesLiveDelivery: false as const,
  confirmsCustomerReceipt: false as const,
  mutatesSalesOrderOrInvoice: false as const,
  modifiesStockLedger: false as const,
  mutatesReservations: false as const,
  postsFinancialReceiptOrRefund: false as const,
  enablesWarehousePosting: false as const,
  hasCanonicalP5EmployeeId: false as const,
  isLiveAuthorization: false as const,
  isPersisted: false as const,
});

// ---------------------------------------------------------------------------
// Error Codes
// ---------------------------------------------------------------------------

export enum DeliveryExecutionErrorCode {
  CrossTenantMismatch = 'DLV_EXEC_CROSS_TENANT_MISMATCH',
  WarehouseMismatch = 'DLV_EXEC_WAREHOUSE_MISMATCH',
  CustodyHandoverRequired = 'DLV_EXEC_CUSTODY_HANDOVER_REQUIRED',
  ManifestMismatch = 'DLV_EXEC_MANIFEST_MISMATCH',
  AssignmentInvalid = 'DLV_EXEC_ASSIGNMENT_INVALID',
  TripStateInvalid = 'DLV_EXEC_TRIP_STATE_INVALID',
  StopStateInvalid = 'DLV_EXEC_STOP_STATE_INVALID',
  TerminalStateLocked = 'DLV_EXEC_TERMINAL_STATE_LOCKED',
  InvalidTransition = 'DLV_EXEC_INVALID_TRANSITION',
  StaleVersion = 'DLV_EXEC_STALE_VERSION',
  StopSequenceConflict = 'DLV_EXEC_STOP_SEQUENCE_CONFLICT',
  DuplicateAttempt = 'DLV_EXEC_DUPLICATE_ATTEMPT',
  DuplicateOperation = 'DLV_EXEC_DUPLICATE_OPERATION',
  IdempotencyPayloadConflict = 'DLV_EXEC_IDEMPOTENCY_CONFLICT',
  InvalidQuantity = 'DLV_EXEC_INVALID_QUANTITY',
  StopConservationViolation = 'DLV_EXEC_STOP_CONSERVATION_VIOLATION',
  OverDeliveryForbidden = 'DLV_EXEC_OVER_DELIVERY_FORBIDDEN',
  CustodyTraceabilityExceeded = 'DLV_EXEC_CUSTODY_TRACEABILITY_EXCEEDED',
  UnitOrBatchMismatch = 'DLV_EXEC_UNIT_OR_BATCH_MISMATCH',
  GpsSoleProofForbidden = 'DLV_EXEC_GPS_SOLE_PROOF_FORBIDDEN',
  AttemptOnlyCompletionForbidden = 'DLV_EXEC_ATTEMPT_ONLY_COMPLETION_FORBIDDEN',
  MissingEvidence = 'DLV_EXEC_MISSING_EVIDENCE',
  MissingReason = 'DLV_EXEC_MISSING_REASON',
  AuthUnavailable = 'DLV_EXEC_AUTH_UNAVAILABLE',
  WarehouseAccessUnavailable = 'DLV_EXEC_WAREHOUSE_ACCESS_UNAVAILABLE',
  UntrustedAuthClaim = 'DLV_EXEC_UNTRUSTED_AUTH_CLAIM',
  SodViolation = 'DLV_EXEC_SOD_VIOLATION',
  AiActorForbidden = 'DLV_EXEC_AI_ACTOR_FORBIDDEN',
  HistoryOverwriteForbidden = 'DLV_EXEC_HISTORY_OVERWRITE_FORBIDDEN',
  NonClaimBoundaryBreach = 'DLV_EXEC_NON_CLAIM_BREACH',
}

export interface ExecutionGovernanceIssue {
  readonly code: DeliveryExecutionErrorCode;
  readonly severity: 'error' | 'warning';
  readonly ref: string | null;
  readonly message: string;
  readonly recoveryGuidance: string;
}

// ---------------------------------------------------------------------------
// Immutable Execution Contracts
// ---------------------------------------------------------------------------

/** Optional supporting arrival/departure evidence — GPS alone NEVER proves delivery. */
export interface StopArrivalDepartureEvidence {
  readonly arrivedAtUtc: string | null;
  readonly departedAtUtc: string | null;
  readonly optionalCoordinates: OutletGeographicCoordinatesRef | null;
  readonly soleDeliveryProofAttempted: boolean;
  readonly isGpsVerified: false;
}

export interface ExecutionCustodyPrerequisiteRef {
  readonly handoverRefId: HandoverRefId;
  readonly tenantId: TenantId;
  readonly tripId: DeliveryTripId;
  readonly manifestId: DispatchManifestId;
  readonly driverActorId: ActorId;
  readonly assignmentRefId: DriverAssignmentRefId;
  readonly acknowledgedByLineId: ReadonlyMap<DispatchManifestLineId, ScaledQuantity>;
  readonly handoverAccepted: boolean;
}

export interface StopLineExecutionInput {
  readonly manifestLineId: DispatchManifestLineId;
  readonly salesOrderId: SalesOrderId;
  readonly salesOrderLineId: SalesOrderLineId;
  readonly productId: ProductId;
  readonly baseUnitId: UnitId;
  readonly expectedBaseUnitId: UnitId;
  readonly batchId: BatchId | null;
  readonly expectedBatchId: BatchId | null;
  /** Exact BigInt scaled integer (`QUANTITY_SCALE = 1000`). */
  readonly expectedQty: ScaledQuantity;
  readonly deliveredQty: ScaledQuantity;
  readonly notDeliveredQty: ScaledQuantity;
  /** Optional quantity previously verified as delivered across earlier attempts on same line. */
  readonly priorDeliveredQty: ScaledQuantity;
  /** Optional quantity whose final disposition is still unknown (stays unresolved). */
  readonly unresolvedQty: ScaledQuantity;
  /** Explicit upstream authority ref required to permit over-delivery beyond expectedQty. */
  readonly overDeliveryAuthorityRef: string | null;
  readonly discrepancyRef: string | null;
}

export interface HistoricalAttemptRef {
  readonly attemptId: DeliveryAttemptId;
  readonly attemptNumber: number;
  readonly stopId: DeliveryTripStopId;
  readonly outcome: DeliveryExecutionOutcome;
  readonly executionState: DeliveryExecutionWorkflowState;
  readonly deliveredQtyByManifestLine: ReadonlyMap<DispatchManifestLineId, ScaledQuantity>;
  readonly evidenceRefs: readonly string[];
}

export interface TripExecutionSessionRef {
  readonly tenantId: TenantId;
  readonly warehouseId: WarehouseId;
  readonly tripId: DeliveryTripId;
  readonly manifestId: DispatchManifestId;
  readonly tripStatus: DeliveryTripStatus;
  readonly targetTripStatus: DeliveryTripStatus;
  readonly tripVersion: number;
  readonly expectedTripVersion: number;
  readonly interrupted: boolean;
  readonly interruptionReason: string | null;
}

export interface ExecutionRoleActors {
  readonly assignedDriverActorId: ActorId;
  readonly assignedDriverActorKind: ActorKind;
  readonly releasingWarehouseActorId: ActorId | null;
  readonly releasingWarehouseActorKind: ActorKind | null;
  readonly verifierActorId: ActorId | null;
  readonly verifierActorKind: ActorKind | null;
  readonly approverActorId: ActorId | null;
  readonly approverActorKind: ActorKind | null;
}

export interface ExecutionAuthContext {
  readonly authResolverAvailable: boolean;
  readonly warehouseAccessVerified: boolean | null;
  readonly tenantContext: TenantContext;
  readonly principal: AuthPrincipal;
  readonly untrustedClientClaims?: UntrustedClientClaims | null;
}

export interface EvaluateStopExecutionInput {
  readonly operationId: string;
  readonly requestHashSha256: string;
  readonly session: TripExecutionSessionRef;
  readonly custody: ExecutionCustodyPrerequisiteRef | null;
  readonly stopId: DeliveryTripStopId;
  readonly stopTenantId: TenantId;
  readonly stopSequenceNumber: number;
  readonly totalPlannedStops: number;
  readonly customerPartyId: PartyId;
  readonly customerId: CustomerId;
  readonly outletId: OutletId;
  readonly stopStatus: DeliveryStopStatus;
  readonly targetStopStatus: DeliveryStopStatus;
  readonly stopVersion: number;
  readonly expectedStopVersion: number;
  readonly attemptId: DeliveryAttemptId;
  readonly attemptNumber: number;
  readonly executionState: DeliveryExecutionWorkflowState;
  readonly targetExecutionState: DeliveryExecutionWorkflowState;
  readonly attemptOutcome: DeliveryExecutionOutcome;
  readonly podRecordId: PodRecordId | null;
  readonly podVerified: boolean;
  readonly arrivalDepartureEvidence: StopArrivalDepartureEvidence | null;
  readonly lines: readonly StopLineExecutionInput[];
  readonly historicalAttempts: readonly HistoricalAttemptRef[];
  readonly exceptionRefId: DeliveryExceptionId | null;
  readonly rescheduleRefId: DeliveryRescheduleId | null;
  readonly reason: string | null;
  readonly evidenceKeys: readonly string[];
  readonly referenceKeys: readonly string[];
  readonly actors: ExecutionRoleActors;
  readonly auth: ExecutionAuthContext;
  readonly occurredAtUtc: string;
  readonly priorOperationHashes?: ReadonlyMap<string, string>;
  readonly requestedAuthorityClaims?: AuthorityBoundaryClaims | null;
}

export interface StopExecutionEvaluationOutcome {
  readonly governanceVersion: typeof DELIVERY_EXECUTION_GOVERNANCE_VERSION;
  readonly lockSubTier: typeof DELIVERY_LOCK_SUB_TIER;
  readonly allowed: boolean;
  readonly idempotentReplay: boolean;
  readonly nextTripVersion: number | null;
  readonly nextStopVersion: number | null;
  readonly stopConservationBalanced: boolean;
  readonly custodyTraceabilityValid: boolean;
  readonly p804StopTransitionAllowed: boolean;
  readonly p804ExecutionTransitionAllowed: boolean;
  readonly preservedAttemptHistoryIds: readonly DeliveryAttemptId[];
  readonly unresolvedLineCount: number;
  readonly requiresServerSideAuthorization: true;
  readonly issues: readonly ExecutionGovernanceIssue[];
  readonly workflowDiagnostics: readonly DeliveryWorkflowDiagnostic[];
  readonly attemptRecordedImpliesCompleted: false;
  readonly gpsAloneProvesDelivery: false;
  readonly executesLiveDelivery: false;
  readonly confirmsCustomerReceipt: false;
  readonly mutatesSalesOrderOrInvoice: false;
  readonly modifiesStockLedger: false;
  readonly mutatesReservations: false;
  readonly postsFinancialReceiptOrRefund: false;
  readonly enablesWarehousePosting: false;
  readonly hasCanonicalP5EmployeeId: false;
  readonly isLiveAuthorization: false;
  readonly isPersisted: false;
}

// ---------------------------------------------------------------------------
// 10 History-Preserving Recovery Playbooks
// ---------------------------------------------------------------------------

export type ExecutionRecoveryScenario =
  | 'customer_unavailable'
  | 'customer_refuses_delivery'
  | 'partial_fulfilment'
  | 'wrong_or_damaged_goods'
  | 'duplicate_stop_attempt'
  | 'driver_interruption_or_reassignment'
  | 'rescheduling'
  | 'stale_trip_or_stop_version'
  | 'conflicting_delivery_outcomes'
  | 'interrupted_trip_recovery';

export interface ExecutionRecoveryPlaybook {
  readonly scenario: ExecutionRecoveryScenario;
  readonly preservesAttemptHistory: true;
  readonly autoCompletesStop: false;
  readonly autoRestocksVehicleQty: false;
  readonly requiresExceptionOrReason: boolean;
  readonly requiresIndependentApproval: boolean;
  readonly recommendedAction: string;
}

export const EXECUTION_RECOVERY_PLAYBOOKS: Readonly<
  Record<ExecutionRecoveryScenario, ExecutionRecoveryPlaybook>
> = Object.freeze({
  customer_unavailable: Object.freeze({
    scenario: 'customer_unavailable',
    preservesAttemptHistory: true,
    autoCompletesStop: false,
    autoRestocksVehicleQty: false,
    requiresExceptionOrReason: true,
    requiresIndependentApproval: false,
    recommendedAction:
      'Record failed attempt with deliveredQty=0n, keep goods in vehicle custody (failed_pending_return), and schedule reattempt or dock return handover.',
  }),
  customer_refuses_delivery: Object.freeze({
    scenario: 'customer_refuses_delivery',
    preservesAttemptHistory: true,
    autoCompletesStop: false,
    autoRestocksVehicleQty: false,
    requiresExceptionOrReason: true,
    requiresIndependentApproval: false,
    recommendedAction:
      'Record refusal outcome with explicit reason and evidence ref; retain goods under driver custody until physical dock handover (never auto-restock).',
  }),
  partial_fulfilment: Object.freeze({
    scenario: 'partial_fulfilment',
    preservesAttemptHistory: true,
    autoCompletesStop: false,
    autoRestocksVehicleQty: false,
    requiresExceptionOrReason: true,
    requiresIndependentApproval: false,
    recommendedAction:
      'Preserve Q_expected = Q_delivered + Q_not_delivered, link delivered qty to verified POD, and retain undelivered qty in vehicle custody pending return or exception resolution.',
  }),
  wrong_or_damaged_goods: Object.freeze({
    scenario: 'wrong_or_damaged_goods',
    preservesAttemptHistory: true,
    autoCompletesStop: false,
    autoRestocksVehicleQty: false,
    requiresExceptionOrReason: true,
    requiresIndependentApproval: true,
    recommendedAction:
      'Open DeliveryException preserving original attempt; keep affected qty in unresolved/return custody for P7.15 inspection (never mark pickable).',
  }),
  duplicate_stop_attempt: Object.freeze({
    scenario: 'duplicate_stop_attempt',
    preservesAttemptHistory: true,
    autoCompletesStop: false,
    autoRestocksVehicleQty: false,
    requiresExceptionOrReason: false,
    requiresIndependentApproval: false,
    recommendedAction:
      'Reject duplicate attemptId/attemptNumber; return idempotent ack only when operationId and SHA-256 payload digest match identically.',
  }),
  driver_interruption_or_reassignment: Object.freeze({
    scenario: 'driver_interruption_or_reassignment',
    preservesAttemptHistory: true,
    autoCompletesStop: false,
    autoRestocksVehicleQty: false,
    requiresExceptionOrReason: true,
    requiresIndependentApproval: true,
    recommendedAction:
      'Freeze remaining pending stops, complete P8.08 reassignment preserving prior assignment/attempts, and verify custody transfer before resuming.',
  }),
  rescheduling: Object.freeze({
    scenario: 'rescheduling',
    preservesAttemptHistory: true,
    autoCompletesStop: false,
    autoRestocksVehicleQty: false,
    requiresExceptionOrReason: true,
    requiresIndependentApproval: true,
    recommendedAction:
      'Transition failed_pending_return stop to rescheduled with explicit DeliveryRescheduleId and supervisor approval; retain failed attempt history.',
  }),
  stale_trip_or_stop_version: Object.freeze({
    scenario: 'stale_trip_or_stop_version',
    preservesAttemptHistory: true,
    autoCompletesStop: false,
    autoRestocksVehicleQty: false,
    requiresExceptionOrReason: false,
    requiresIndependentApproval: false,
    recommendedAction:
      'Reject stale mutation; reload latest trip and stop versions and re-evaluate against current authoritative state.',
  }),
  conflicting_delivery_outcomes: Object.freeze({
    scenario: 'conflicting_delivery_outcomes',
    preservesAttemptHistory: true,
    autoCompletesStop: false,
    autoRestocksVehicleQty: false,
    requiresExceptionOrReason: true,
    requiresIndependentApproval: true,
    recommendedAction:
      'Place execution in disputed_correction_pending and open compensating DeliveryException; never overwrite prior attempt outcomes.',
  }),
  interrupted_trip_recovery: Object.freeze({
    scenario: 'interrupted_trip_recovery',
    preservesAttemptHistory: true,
    autoCompletesStop: false,
    autoRestocksVehicleQty: false,
    requiresExceptionOrReason: true,
    requiresIndependentApproval: true,
    recommendedAction:
      'Hold trip pending reconciliation (reconcile_before_resend), account for all completed/pending/failed stops, and route remaining vehicle qty to dock return handover.',
  }),
});

export function getExecutionRecoveryPlaybook(
  scenario: ExecutionRecoveryScenario,
): ExecutionRecoveryPlaybook {
  return EXECUTION_RECOVERY_PLAYBOOKS[scenario];
}
