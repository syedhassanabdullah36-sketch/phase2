/**
 * P8.12 — Pure Partial, Failed & Rescheduled Delivery Governance Validators.
 *
 * Fail-closed deterministic evaluator enforcing:
 * - Exact BigInt conservation: Q_expected === Q_delivered + Q_not_delivered
 * - Mutually exclusive breakdown:
 *   Q_not_delivered === proposedReturn + returnPhysicallyUnverified + disputed
 *                       + stillInCustody + unresolved
 * - No over-delivery, no negative qty, no silent zeroing of unresolved qty,
 *   no double-counting delivered qty across repeated attempts
 * - Reschedule proposal governance (distinct schedules, preserved history,
 *   reason/evidence, customer/tenant match, terminal/version/duplicate checks)
 * - Separate failure & refusal governance stages (never converting refusal to
 *   commercial cancellation/refund or failed delivery to warehouse return)
 * - Return declaration != physical warehouse return confirmation (P7.15 SoD)
 * - Lifecycle authority delegated strictly to P8.04 `evaluateDeliveryTransition`
 * - NO_AI, SoD, MW-GAP-10 auth availability, idempotency, optimistic concurrency
 *
 * Preserves `DELIVERY_LOCK_SUB_TIER = '5.75'` and `WAREHOUSE_POSTING_DISABLED`.
 * Deep-import only; `src/shared/index.ts` is intentionally NOT modified.
 */

import {
  DELIVERY_LOCK_SUB_TIER,
  type DeliveryStopStatus,
  type DeliveryTripStatus,
} from './deliveryContracts.ts';
import {
  DELIVERY_OUTCOME_GOVERNANCE_VERSION,
  DeliveryOutcomeErrorCode,
  OUTCOME_NON_CLAIMS,
  type DeliveryOutcomeClassification,
  type DeliveryOutcomeEvaluationResult,
  type DeliveryOutcomeIssue,
  type EvaluateDeliveryOutcomeInput,
  type FailureAndRefusalGovernanceStages,
} from './deliveryOutcomeContracts.ts';
import {
  DELIVERY_WORKFLOW_CONTRACT_VERSION,
  type DeliveryTransitionPreconditionFacts,
} from './deliveryWorkflowContracts.ts';
import type { DeliveryWorkflowDiagnostic } from './deliveryWorkflowErrors.ts';
import { validateAuthorityBoundariesInvariant } from './deliveryWorkflowInvariants.ts';
import { evaluateDeliveryTransition } from './deliveryWorkflowValidators.ts';
import { MAX_INVENTORY_SCALED_QUANTITY } from './inventory.ts';
import { ActorKind } from './security.ts';

const SHA256_HEX_RE = /^[a-f0-9]{64}$/;
const ISO_UTC_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;

const TERMINAL_TRIP_STATUSES: ReadonlySet<DeliveryTripStatus> = new Set([
  'closed',
  'cancelled_pre_dispatch',
]);

const TERMINAL_STOP_STATUSES: ReadonlySet<DeliveryStopStatus> = new Set([
  'delivered_verified',
  'partially_delivered',
  'returned_to_warehouse_uninspected',
  'rescheduled',
  'cancelled_pre_dispatch',
]);

const ZERO_DELIVERED_OUTCOMES: ReadonlySet<DeliveryOutcomeClassification> = new Set([
  'failed_delivery',
  'customer_refusal',
  'customer_unavailable',
  'address_or_location_issue',
  'rescheduled_delivery',
  'cancelled_stop',
]);

const REASON_REQUIRED_OUTCOMES: ReadonlySet<DeliveryOutcomeClassification> = new Set([
  'partial_delivery',
  'customer_refusal',
  'customer_unavailable',
  'address_or_location_issue',
  'damaged_or_disputed_goods',
  'failed_delivery',
  'rescheduled_delivery',
  'cancelled_stop',
  'unresolved_delivery_outcome',
]);

function isNonEmpty(v: unknown, maxLen = 512): v is string {
  return typeof v === 'string' && v.trim().length > 0 && v.length <= maxLen;
}

function isValidScaledNonNeg(v: unknown): v is bigint {
  return typeof v === 'bigint' && v >= 0n && v <= MAX_INVENTORY_SCALED_QUANTITY;
}

function parseUtcMs(raw: string | null): number | null {
  if (typeof raw !== 'string' || !ISO_UTC_RE.test(raw)) return null;
  const ms = Date.parse(raw);
  return Number.isFinite(ms) ? ms : null;
}

function hasUntrustedOverride(input: EvaluateDeliveryOutcomeInput): boolean {
  const claims = input.auth.untrustedClientClaims;
  if (!claims) return false;
  return (
    claims.bypassAuth === true ||
    claims.bypassSod === true ||
    claims.assertedApproved === true ||
    (typeof claims.assertedTenantId === 'string' && claims.assertedTenantId !== input.tenantId) ||
    (typeof claims.assertedActorId === 'string' &&
      claims.assertedActorId !== input.auth.principal.actorId)
  );
}

function buildResult(params: {
  allowed: boolean;
  idempotentReplay: boolean;
  nextStopVersion: number | null;
  conservationBalanced: boolean;
  breakdownBalanced: boolean;
  p804StopTransitionAllowed: boolean;
  failureRefusalStages: FailureAndRefusalGovernanceStages;
  preservedAttemptIds: readonly string[];
  preservedScheduleIds: readonly string[];
  totalExpectedQty: bigint;
  totalDeliveredQty: bigint;
  totalNotDeliveredQty: bigint;
  totalUnresolvedQty: bigint;
  rescheduleRemainsProposalOnly: boolean;
  issues: readonly DeliveryOutcomeIssue[];
  workflowDiagnostics: readonly DeliveryWorkflowDiagnostic[];
}): DeliveryOutcomeEvaluationResult {
  return Object.freeze({
    governanceVersion: DELIVERY_OUTCOME_GOVERNANCE_VERSION,
    lockSubTier: DELIVERY_LOCK_SUB_TIER,
    allowed: params.allowed,
    idempotentReplay: params.idempotentReplay,
    nextStopVersion: params.nextStopVersion,
    conservationBalanced: params.conservationBalanced,
    breakdownBalanced: params.breakdownBalanced,
    p804StopTransitionAllowed: params.p804StopTransitionAllowed,
    failureRefusalStages: Object.freeze({ ...params.failureRefusalStages }),
    preservedAttemptIds: Object.freeze(
      params.preservedAttemptIds as DeliveryOutcomeEvaluationResult['preservedAttemptIds'],
    ),
    preservedScheduleIds: Object.freeze([...params.preservedScheduleIds]),
    totalExpectedQty: params.totalExpectedQty,
    totalDeliveredQty: params.totalDeliveredQty,
    totalNotDeliveredQty: params.totalNotDeliveredQty,
    totalUnresolvedQty: params.totalUnresolvedQty,
    rescheduleRemainsProposalOnly: params.rescheduleRemainsProposalOnly,
    remainingDemandRemainsOpen: true as const,
    requiresServerSideAuthorization: true as const,
    issues: Object.freeze(params.issues.map((i) => Object.freeze({ ...i }))),
    workflowDiagnostics: Object.freeze(
      params.workflowDiagnostics.map((d) => Object.freeze({ ...d })),
    ),
    executesLiveDelivery: OUTCOME_NON_CLAIMS.executesLiveDelivery,
    authorizesRescheduleExecution: OUTCOME_NON_CLAIMS.authorizesRescheduleExecution,
    mutatesSalesOrderOrFulfilment: OUTCOME_NON_CLAIMS.mutatesSalesOrderOrFulfilment,
    closesRemainingFulfilmentDemand: OUTCOME_NON_CLAIMS.closesRemainingFulfilmentDemand,
    movesStockOrReservations: OUTCOME_NON_CLAIMS.movesStockOrReservations,
    failedDeliveryImpliesStockReturned: OUTCOME_NON_CLAIMS.failedDeliveryImpliesStockReturned,
    refusalImpliesCommercialCancellation: OUTCOME_NON_CLAIMS.refusalImpliesCommercialCancellation,
    postsFinancialReceiptOrRefund: OUTCOME_NON_CLAIMS.postsFinancialReceiptOrRefund,
    issuesCreditNote: OUTCOME_NON_CLAIMS.issuesCreditNote,
    executesWarehouseReturnReceipt: OUTCOME_NON_CLAIMS.executesWarehouseReturnReceipt,
    executesReturnDisposition: OUTCOME_NON_CLAIMS.executesReturnDisposition,
    enablesWarehousePosting: OUTCOME_NON_CLAIMS.enablesWarehousePosting,
    modifiesPartyIdentity: OUTCOME_NON_CLAIMS.modifiesPartyIdentity,
    isLiveAuthorization: OUTCOME_NON_CLAIMS.isLiveAuthorization,
    isPersisted: OUTCOME_NON_CLAIMS.isPersisted,
  });
}

/**
 * Pure, deterministic, fail-closed evaluator for partial, failed, refusal,
 * rescheduled, cancelled, and unresolved delivery outcomes.
 */
export function evaluateDeliveryOutcome(
  input: EvaluateDeliveryOutcomeInput,
): DeliveryOutcomeEvaluationResult {
  const issues: DeliveryOutcomeIssue[] = [];
  const workflowDiagnostics: DeliveryWorkflowDiagnostic[] = [];
  const preservedAttemptIds = input.priorAttempts.map((a) => a.attemptId);
  const preservedScheduleIds = input.rescheduleProposal
    ? [...input.rescheduleProposal.preservedScheduleIds]
    : [];

  // 1. Authority boundary non-claims (reuse P8.06 invariant).
  if (input.requestedAuthorityClaims) {
    const boundaryDiags = validateAuthorityBoundariesInvariant(
      'delivery_stop',
      input.requestedAuthorityClaims,
      input.operationId,
    );
    if (boundaryDiags.length > 0) {
      workflowDiagnostics.push(...boundaryDiags);
      issues.push({
        code: DeliveryOutcomeErrorCode.NonClaimBoundaryBreach,
        severity: 'error',
        ref: input.stopId,
        message: 'Requested authority claims violate P8.12 non-claim boundaries.',
        recoveryGuidance:
          'Outcome governance cannot claim stock, reservation, order, refund, credit note, or warehouse posting authority.',
      });
    }
  }

  // 2. Fail closed on unavailable auth resolver or unverified tenant context.
  if (!input.auth.authResolverAvailable || input.auth.tenantContext.source !== 'auth_token') {
    issues.push({
      code: DeliveryOutcomeErrorCode.AuthUnavailable,
      severity: 'error',
      ref: input.stopId,
      message: 'Authentication resolver is unavailable or tenant context is not auth_token verified.',
      recoveryGuidance: 'Fail closed until server-verified auth_token context is available.',
    });
  }

  // 3. Reject untrusted client authorization/bypass claims.
  if (hasUntrustedOverride(input)) {
    issues.push({
      code: DeliveryOutcomeErrorCode.UntrustedAuthClaim,
      severity: 'error',
      ref: input.stopId,
      message: 'Untrusted client authorization, tenant, or bypass claims are rejected.',
      recoveryGuidance: 'Use server-verified auth context exclusively.',
    });
  }

  // 4. NO_AI across all consequential outcome & return roles.
  const roleKinds: Array<{ label: string; kind: ActorKind | null }> = [
    { label: 'principal', kind: input.auth.principal.actorKind },
    { label: 'driver', kind: input.actors.driverActorKind },
    { label: 'approver', kind: input.actors.approverActorKind },
    { label: 'warehouse_return_receiver', kind: input.actors.warehouseReturnReceiverActorKind },
  ];
  for (const r of roleKinds) {
    if (r.kind === ActorKind.AiAgent) {
      issues.push({
        code: DeliveryOutcomeErrorCode.AiActorForbidden,
        severity: 'error',
        ref: input.stopId,
        message: `AI actor is forbidden for outcome governance role '${r.label}' (NO_AI).`,
        recoveryGuidance: 'Require an authenticated human actor for delivery and quantity decisions.',
      });
    }
  }

  // 5. Tenant isolation across context, principal, and reschedule proposal.
  if (
    input.auth.tenantContext.tenantId !== input.tenantId ||
    input.auth.principal.tenantId !== input.tenantId ||
    (input.rescheduleProposal !== null && input.rescheduleProposal.tenantId !== input.tenantId)
  ) {
    issues.push({
      code: DeliveryOutcomeErrorCode.CrossTenantMismatch,
      severity: 'error',
      ref: input.stopId,
      message: 'One or more outcome or reschedule references cross tenant boundaries.',
      recoveryGuidance: 'Reject cross-tenant references permanently.',
    });
  }

  // 6. Idempotency replay vs payload conflict.
  let idempotentReplay = false;
  if (!SHA256_HEX_RE.test(input.requestHashSha256) || !isNonEmpty(input.operationId, 128)) {
    issues.push({
      code: DeliveryOutcomeErrorCode.DuplicateOperation,
      severity: 'error',
      ref: input.operationId || null,
      message: 'operationId and lowercase 64-hex requestHashSha256 are required.',
      recoveryGuidance: 'Provide a deterministic operationId and SHA-256 payload digest.',
    });
  } else if (input.priorOperationHashes && input.priorOperationHashes.has(input.operationId)) {
    const prior = input.priorOperationHashes.get(input.operationId);
    if (prior === input.requestHashSha256) {
      idempotentReplay = true;
    } else {
      issues.push({
        code: DeliveryOutcomeErrorCode.IdempotencyPayloadConflict,
        severity: 'error',
        ref: input.operationId,
        message: 'operationId was already executed with a different SHA-256 payload hash.',
        recoveryGuidance: 'Reject conflicting replay; issue a new operationId for intentional changes.',
      });
    }
  }

  // 7. Optimistic concurrency checks (trip & stop versions).
  if (
    !Number.isSafeInteger(input.tripVersion) ||
    !Number.isSafeInteger(input.expectedTripVersion) ||
    input.tripVersion !== input.expectedTripVersion ||
    !Number.isSafeInteger(input.stopVersion) ||
    !Number.isSafeInteger(input.expectedStopVersion) ||
    input.stopVersion !== input.expectedStopVersion
  ) {
    issues.push({
      code: DeliveryOutcomeErrorCode.StaleVersion,
      severity: 'error',
      ref: input.stopId,
      message: 'Trip or stop version mismatch detected (optimistic concurrency conflict).',
      recoveryGuidance: 'Reload latest trip and stop versions before re-evaluating outcome.',
    });
  }

  // 8. Terminal trip/stop protection.
  if (TERMINAL_TRIP_STATUSES.has(input.tripStatus)) {
    issues.push({
      code: DeliveryOutcomeErrorCode.TerminalStateLocked,
      severity: 'error',
      ref: input.tripId,
      message: `Trip is in terminal status '${input.tripStatus}' and cannot accept outcome changes or reschedules.`,
      recoveryGuidance: 'Open a new trip referencing historical exception records instead.',
    });
  }
  if (TERMINAL_STOP_STATUSES.has(input.currentStopStatus)) {
    issues.push({
      code: DeliveryOutcomeErrorCode.TerminalStateLocked,
      severity: 'error',
      ref: input.stopId,
      message: `Stop is in terminal status '${input.currentStopStatus}' and cannot be overwritten or rescheduled.`,
      recoveryGuidance: 'Preserve terminal stop history immutably; open a compensating exception if needed.',
    });
  }

  // 9. Duplicate attempt & contradictory attempt outcome checks.
  for (const prev of input.priorAttempts) {
    if (
      !idempotentReplay &&
      (prev.attemptId === input.attemptId || prev.attemptNumber === input.attemptNumber)
    ) {
      issues.push({
        code: DeliveryOutcomeErrorCode.DuplicateAttempt,
        severity: 'error',
        ref: input.attemptId,
        message: `Duplicate attemptId '${input.attemptId}' or attemptNumber ${input.attemptNumber} detected.`,
        recoveryGuidance: 'Never overwrite prior attempts; use a new attempt number or idempotent replay.',
      });
    }
    if (
      prev.stopId === input.stopId &&
      prev.classification === 'full_delivery' &&
      input.classification !== 'full_delivery'
    ) {
      issues.push({
        code: DeliveryOutcomeErrorCode.ContradictoryAttemptOutcome,
        severity: 'error',
        ref: prev.attemptId,
        message: `Contradictory outcome '${input.classification}' after prior 'full_delivery' attempt '${prev.attemptId}'.`,
        recoveryGuidance: 'Escalate conflicting delivery outcomes to exception review preserving all history.',
      });
    }
  }

  // 10. Custody & assignment prerequisites.
  if (input.classification === 'cancelled_stop') {
    if (input.manifestHandedOver) {
      issues.push({
        code: DeliveryOutcomeErrorCode.PreHandoverRequiredForCancel,
        severity: 'error',
        ref: input.stopId,
        message: 'Pre-dispatch stop cancellation is forbidden after custody handover.',
        recoveryGuidance: 'Route post-dispatch cancellation through a recall DeliveryException.',
      });
    }
  } else if (!input.assignmentRefId || !input.custodyHandoverAccepted) {
    issues.push({
      code: DeliveryOutcomeErrorCode.CustodyOrAssignmentRequired,
      severity: 'error',
      ref: input.stopId,
      message: 'Active driver assignment and accepted custody handover are required for stop outcomes.',
      recoveryGuidance: 'Complete P8.08 assignment and P8.09 custody acceptance first.',
    });
  }

  // 11. Reason & refusal evidence checks.
  const effectiveReason = input.reason ?? input.failureReason ?? input.rescheduleProposal?.reason ?? null;
  const failureReasonRecorded = isNonEmpty(effectiveReason, 512);
  if (REASON_REQUIRED_OUTCOMES.has(input.classification) && !failureReasonRecorded) {
    issues.push({
      code: DeliveryOutcomeErrorCode.MissingReason,
      severity: 'error',
      ref: input.stopId,
      message: `Outcome '${input.classification}' requires an explicit non-empty reason.`,
      recoveryGuidance: 'Supply an auditable reason describing why delivery was partial, failed, refused, or rescheduled.',
    });
  }

  const refusalEvidenceSupplied =
    input.refusalEvidenceKeys.length > 0 &&
    input.refusalEvidenceKeys.every((k) => isNonEmpty(k, 256));
  if (input.classification === 'customer_refusal' && !refusalEvidenceSupplied) {
    issues.push({
      code: DeliveryOutcomeErrorCode.MissingEvidence,
      severity: 'error',
      ref: input.stopId,
      message: 'customer_refusal requires explicit refusalEvidenceKeys.',
      recoveryGuidance: 'Attach refusal evidence references without cancelling the P6 order.',
    });
  }

  // 12. Exact BigInt quantity conservation & mutually exclusive not-delivered breakdown.
  let conservationBalanced = input.lines.length > 0;
  let breakdownBalanced = input.lines.length > 0;
  let totalExpectedQty = 0n;
  let totalDeliveredQty = 0n;
  let totalNotDeliveredQty = 0n;
  let totalUnresolvedQty = 0n;
  let returnProposed = false;
  let physicalReturnConfirmedByWarehouse = false;

  const seenLineIds = new Set<string>();
  const priorDeliveredTotals = new Map<string, bigint>();
  for (const prev of input.priorAttempts) {
    for (const [mlId, qty] of prev.deliveredQtyByManifestLine.entries()) {
      priorDeliveredTotals.set(mlId, (priorDeliveredTotals.get(mlId) ?? 0n) + qty);
    }
  }

  if (input.lines.length === 0) {
    issues.push({
      code: DeliveryOutcomeErrorCode.ConservationViolation,
      severity: 'error',
      ref: input.stopId,
      message: 'At least one delivery line is required for outcome quantity accounting.',
      recoveryGuidance: 'Supply line-level expected, delivered, and not-delivered BigInt quantities.',
    });
  }

  for (const line of input.lines) {
    if (seenLineIds.has(line.manifestLineId)) {
      issues.push({
        code: DeliveryOutcomeErrorCode.DuplicateLineRef,
        severity: 'error',
        ref: line.manifestLineId,
        message: `Duplicate manifestLineId '${line.manifestLineId}' in outcome accounting.`,
        recoveryGuidance: 'Supply each manifestLineId once per evaluation to prevent double counting.',
      });
    }
    seenLineIds.add(line.manifestLineId);

    const b = line.breakdown;
    const allValidBigInts =
      isValidScaledNonNeg(line.expectedQty) &&
      isValidScaledNonNeg(line.deliveredQty) &&
      isValidScaledNonNeg(line.notDeliveredQty) &&
      isValidScaledNonNeg(line.priorVerifiedDeliveredQty) &&
      isValidScaledNonNeg(b.proposedReturnQty) &&
      isValidScaledNonNeg(b.returnPhysicallyUnverifiedQty) &&
      isValidScaledNonNeg(b.disputedQty) &&
      isValidScaledNonNeg(b.stillInCustodyQty) &&
      isValidScaledNonNeg(b.unresolvedQty);

    if (!allValidBigInts) {
      conservationBalanced = false;
      breakdownBalanced = false;
      issues.push({
        code: DeliveryOutcomeErrorCode.InvalidQuantity,
        severity: 'error',
        ref: line.manifestLineId,
        message: 'All line and breakdown quantities must be non-negative exact BigInt scaled integers.',
        recoveryGuidance: 'Use QUANTITY_SCALE=1000 BigInt values within MAX_INVENTORY_SCALED_QUANTITY.',
      });
      continue;
    }

    // Conservation: Q_expected === Q_delivered + Q_not_delivered
    if (line.deliveredQty + line.notDeliveredQty !== line.expectedQty) {
      conservationBalanced = false;
      issues.push({
        code: DeliveryOutcomeErrorCode.ConservationViolation,
        severity: 'error',
        ref: line.manifestLineId,
        message: `Conservation breach: expected (${line.expectedQty}) != delivered (${line.deliveredQty}) + notDelivered (${line.notDeliveredQty}).`,
        recoveryGuidance: 'Reconcile exact BigInt quantities so Q_expected = Q_delivered + Q_not_delivered.',
      });
    }

    // Mutually exclusive breakdown: sum(5 categories) === Q_not_delivered
    const breakdownSum =
      b.proposedReturnQty +
      b.returnPhysicallyUnverifiedQty +
      b.disputedQty +
      b.stillInCustodyQty +
      b.unresolvedQty;
    if (breakdownSum !== line.notDeliveredQty) {
      breakdownBalanced = false;
      issues.push({
        code: DeliveryOutcomeErrorCode.NotDeliveredBreakdownMismatch,
        severity: 'error',
        ref: line.manifestLineId,
        message: `Not-delivered breakdown sum (${breakdownSum}) != notDeliveredQty (${line.notDeliveredQty}).`,
        recoveryGuidance:
          'Classify every not-delivered unit into exactly one mutually exclusive bucket to avoid double counting or silent loss.',
      });
    }

    // Prevent double-counting delivered quantities across repeated attempts.
    const historyDelivered = priorDeliveredTotals.get(line.manifestLineId) ?? 0n;
    const effectivePriorDelivered =
      line.priorVerifiedDeliveredQty > historyDelivered
        ? line.priorVerifiedDeliveredQty
        : historyDelivered;
    if (effectivePriorDelivered + line.deliveredQty > line.expectedQty) {
      issues.push({
        code: DeliveryOutcomeErrorCode.OverDeliveryForbidden,
        severity: 'error',
        ref: line.manifestLineId,
        message: `Cumulative delivered (${effectivePriorDelivered + line.deliveredQty}) exceeds expectedQty (${line.expectedQty}).`,
        recoveryGuidance: 'Prevent over-delivery and double counting across repeated attempts.',
      });
    }

    // Classification-specific quantity rules.
    if (input.classification === 'full_delivery' && line.notDeliveredQty !== 0n) {
      issues.push({
        code: DeliveryOutcomeErrorCode.OutcomeQuantityRuleViolation,
        severity: 'error',
        ref: line.manifestLineId,
        message: 'full_delivery cannot have non-zero notDeliveredQty.',
        recoveryGuidance: 'Use partial_delivery or account for remaining quantities explicitly.',
      });
    }
    if (ZERO_DELIVERED_OUTCOMES.has(input.classification) && line.deliveredQty !== 0n) {
      issues.push({
        code: DeliveryOutcomeErrorCode.OutcomeQuantityRuleViolation,
        severity: 'error',
        ref: line.manifestLineId,
        message: `Outcome '${input.classification}' requires deliveredQty === 0n.`,
        recoveryGuidance: 'Use partial_delivery when any quantity was delivered.',
      });
    }
    if (
      (b.disputedQty > 0n || b.unresolvedQty > 0n) &&
      !isNonEmpty(line.exceptionRefId, 128)
    ) {
      issues.push({
        code: DeliveryOutcomeErrorCode.MissingEvidence,
        severity: 'error',
        ref: line.manifestLineId,
        message: 'Non-zero disputedQty or unresolvedQty requires an explicit exceptionRefId.',
        recoveryGuidance: 'Open a DeliveryException to track disputed or unresolved quantities explicitly.',
      });
    }

    // Return declaration vs physical warehouse confirmation (SoD).
    if (b.proposedReturnQty > 0n || line.returnDeclarationId !== null) {
      returnProposed = true;
    }
    if (line.warehouseReturnPhysicallyConfirmed) {
      if (
        !isNonEmpty(line.warehouseReturnHandoverId, 128) ||
        !isNonEmpty(input.actors.warehouseReturnReceiverActorId, 128) ||
        input.actors.warehouseReturnReceiverActorId === input.actors.driverActorId
      ) {
        issues.push({
          code: DeliveryOutcomeErrorCode.ReturnVerificationViolation,
          severity: 'error',
          ref: line.manifestLineId,
          message:
            'Physical return confirmation requires a warehouseReturnHandoverId and an independent warehouse receiver distinct from the driver.',
          recoveryGuidance: 'Keep return unverified until P7.15 physical dock handover completes with SoD.',
        });
      } else {
        physicalReturnConfirmedByWarehouse = true;
      }
    }

    totalExpectedQty += line.expectedQty;
    totalDeliveredQty += line.deliveredQty;
    totalNotDeliveredQty += line.notDeliveredQty;
    totalUnresolvedQty += b.unresolvedQty;
  }

  // Outcome-level silent-zeroing protection.
  if (
    input.classification === 'unresolved_delivery_outcome' &&
    input.lines.length > 0 &&
    totalUnresolvedQty === 0n
  ) {
    issues.push({
      code: DeliveryOutcomeErrorCode.OutcomeQuantityRuleViolation,
      severity: 'error',
      ref: input.stopId,
      message: 'unresolved_delivery_outcome cannot silently zero out unresolvedQty.',
      recoveryGuidance: 'Keep unresolved quantities explicitly tracked in breakdown.unresolvedQty.',
    });
  }

  if (
    input.classification === 'partial_delivery' &&
    (totalDeliveredQty === 0n || totalNotDeliveredQty === 0n)
  ) {
    issues.push({
      code: DeliveryOutcomeErrorCode.OutcomeQuantityRuleViolation,
      severity: 'error',
      ref: input.stopId,
      message: 'partial_delivery requires both totalDeliveredQty > 0n and totalNotDeliveredQty > 0n.',
      recoveryGuidance: 'Classify strictly based on actual delivered and not-delivered totals.',
    });
  }

  // 13. Reschedule proposal governance.
  const reschedule = input.rescheduleProposal;
  if (input.classification === 'rescheduled_delivery' && reschedule === null) {
    issues.push({
      code: DeliveryOutcomeErrorCode.RescheduleConflict,
      severity: 'error',
      ref: input.stopId,
      message: 'rescheduled_delivery requires an explicit RescheduleProposalContract.',
      recoveryGuidance: 'Attach previous and proposed schedules, reason, and evidence references.',
    });
  }

  if (reschedule !== null) {
    if (reschedule.tripId !== input.tripId || reschedule.stopId !== input.stopId) {
      issues.push({
        code: DeliveryOutcomeErrorCode.RescheduleConflict,
        severity: 'error',
        ref: reschedule.rescheduleId,
        message: 'Reschedule proposal tripId or stopId does not match target stop.',
        recoveryGuidance: 'Bind reschedule proposal strictly to the affected trip and stop.',
      });
    }
    if (
      reschedule.customerPartyId !== input.customerPartyId ||
      reschedule.customerId !== input.customerId
    ) {
      issues.push({
        code: DeliveryOutcomeErrorCode.CustomerMismatch,
        severity: 'error',
        ref: reschedule.rescheduleId,
        message: 'Reschedule proposal customer identity does not match stop customer.',
        recoveryGuidance: 'Verify customerPartyId and customerId match the original stop.',
      });
    }
    if (!idempotentReplay && input.existingRescheduleIds.includes(reschedule.rescheduleId)) {
      issues.push({
        code: DeliveryOutcomeErrorCode.RescheduleConflict,
        severity: 'error',
        ref: reschedule.rescheduleId,
        message: `Duplicate rescheduleId '${reschedule.rescheduleId}' detected.`,
        recoveryGuidance: 'Issue a unique DeliveryRescheduleId per proposal.',
      });
    }
    if (!isNonEmpty(reschedule.reason, 512)) {
      issues.push({
        code: DeliveryOutcomeErrorCode.MissingReason,
        severity: 'error',
        ref: reschedule.rescheduleId,
        message: 'Reschedule proposal requires an explicit reason.',
        recoveryGuidance: 'Document the operational reason for rescheduling.',
      });
    }
    if (reschedule.evidenceKeys.length === 0) {
      issues.push({
        code: DeliveryOutcomeErrorCode.MissingEvidence,
        severity: 'error',
        ref: reschedule.rescheduleId,
        message: 'Reschedule proposal requires at least one evidence reference.',
        recoveryGuidance: 'Attach customer notice, attempt record, or exception evidence reference.',
      });
    }
    if (
      reschedule.previousSchedule.scheduleId === reschedule.proposedSchedule.scheduleId ||
      reschedule.proposedSchedule.scheduleVersion <= reschedule.previousSchedule.scheduleVersion
    ) {
      issues.push({
        code: DeliveryOutcomeErrorCode.RescheduleConflict,
        severity: 'error',
        ref: reschedule.rescheduleId,
        message: 'Proposed schedule must have a distinct scheduleId and incremented scheduleVersion.',
        recoveryGuidance: 'Preserve previous schedule and assign a new versioned schedule ID.',
      });
    }
    if (!reschedule.preservedScheduleIds.includes(reschedule.previousSchedule.scheduleId)) {
      issues.push({
        code: DeliveryOutcomeErrorCode.RescheduleHistoryLost,
        severity: 'error',
        ref: reschedule.rescheduleId,
        message: 'preservedScheduleIds must retain previousSchedule.scheduleId.',
        recoveryGuidance: 'Never discard prior schedule history when proposing a reschedule.',
      });
    }

    const prevStart = parseUtcMs(reschedule.previousSchedule.plannedWindowStartUtc);
    const prevEnd = parseUtcMs(reschedule.previousSchedule.plannedWindowEndUtc);
    const propStart = parseUtcMs(reschedule.proposedSchedule.plannedWindowStartUtc);
    const propEnd = parseUtcMs(reschedule.proposedSchedule.plannedWindowEndUtc);
    if (
      prevStart === null ||
      prevEnd === null ||
      propStart === null ||
      propEnd === null ||
      prevEnd <= prevStart ||
      propEnd <= propStart
    ) {
      issues.push({
        code: DeliveryOutcomeErrorCode.TimestampInvalid,
        severity: 'error',
        ref: reschedule.rescheduleId,
        message: 'Previous and proposed schedule windows must be valid UTC ranges (end > start).',
        recoveryGuidance: 'Supply valid ISO-8601 UTC window start/end timestamps.',
      });
    }

    if (
      !input.actors.approverActorId ||
      input.actors.approverActorId === input.actors.driverActorId
    ) {
      issues.push({
        code: DeliveryOutcomeErrorCode.SodViolation,
        severity: 'error',
        ref: reschedule.rescheduleId,
        message: 'Rescheduling requires an independent approver distinct from the driver.',
        recoveryGuidance: 'Obtain supervisor approval before transitioning stop to rescheduled.',
      });
    }
  }

  // 14. POD completion claim consistency check (respects P8.11 stages).
  const podVerifiedEffective =
    input.podEvidenceVerified &&
    (input.podStages === null || input.podStages.integrityVerified) &&
    !input.podEvidenceUnavailable;
  if (
    (input.targetStopStatus === 'delivered_verified' ||
      input.targetStopStatus === 'partially_delivered') &&
    !podVerifiedEffective
  ) {
    issues.push({
      code: DeliveryOutcomeErrorCode.MissingEvidence,
      severity: 'error',
      ref: input.stopId,
      message: `Cannot complete stop as '${input.targetStopStatus}' without verified POD evidence.`,
      recoveryGuidance: 'Hold stop in *_pending_pod until P8.11 POD integrity is verified.',
    });
  }

  // 15. Delegate lifecycle transition strictly to P8.04 `delivery_stop` state machine.
  let p804StopTransitionAllowed = true;
  let nextStopVersion: number | null =
    input.currentStopStatus === input.targetStopStatus ? input.stopVersion : null;

  if (input.currentStopStatus !== input.targetStopStatus) {
    const facts: DeliveryTransitionPreconditionFacts = {
      activeAssignmentValid: Boolean(input.assignmentRefId && input.custodyHandoverAccepted),
      manifestStatusBefore: input.manifestHandedOver ? 'handed_over' : 'ready_for_handover',
      expectedQtyScaled: totalExpectedQty,
      deliveredQtyScaled: totalDeliveredQty,
      returnedToVehicleQtyScaled: totalNotDeliveredQty - totalUnresolvedQty,
      unresolvedQtyScaled: totalUnresolvedQty,
      autoRestockRequested: false,
      podWriteOnce: podVerifiedEffective,
      podStorageConfirmed: podVerifiedEffective,
      podIntegrityVerified: podVerifiedEffective,
      podSha256Digest: podVerifiedEffective ? input.requestHashSha256 : null,
      podByteLength: podVerifiedEffective ? 1024 : 0,
      podAlreadyVerified: false,
      driverActorId: input.actors.driverActorId,
      warehouseIssuerActorId: input.actors.warehouseReturnReceiverActorId,
      receivingDriverActorId: input.actors.driverActorId,
    };

    const wfEval = evaluateDeliveryTransition({
      domain: 'delivery_stop',
      tenantId: input.tenantId,
      currentState: input.currentStopStatus,
      targetState: input.targetStopStatus,
      currentVersion: input.stopVersion,
      command: {
        contractVersion: DELIVERY_WORKFLOW_CONTRACT_VERSION,
        operationId: input.operationId,
        idempotencyKey: `idem:${input.operationId}`,
        requestHashSha256: input.requestHashSha256,
        expectedVersion: input.expectedStopVersion,
        occurredAtUtc: input.evaluatedAtUtc,
        evidenceKeys: [...input.evidenceKeys],
        referenceKeys: [...input.referenceKeys],
        referenceTenantIds: [input.tenantId],
        reason: effectiveReason,
        approvalRefId: input.actors.approverActorId
          ? `approval:${input.actors.approverActorId}`
          : null,
        initiatorActorId: input.auth.principal.actorId,
        approverActorId: input.actors.approverActorId,
      },
      tenantContext: input.auth.tenantContext,
      principal: input.auth.principal,
      facts,
      priorOperationHashes: input.priorOperationHashes,
    });

    p804StopTransitionAllowed = wfEval.allowed;
    if (wfEval.idempotentReplay) {
      idempotentReplay = true;
    }
    if (!wfEval.allowed) {
      issues.push({
        code: DeliveryOutcomeErrorCode.InvalidTransition,
        severity: 'error',
        ref: input.stopId,
        message: `P8.04 delivery_stop transition ${input.currentStopStatus} -> ${input.targetStopStatus} denied: ${wfEval.reason}`,
        recoveryGuidance: wfEval.recoveryPath,
      });
    } else {
      nextStopVersion = wfEval.nextVersion;
    }
  }

  const hasErrors = issues.some((i) => i.severity === 'error');
  const failureRefusalStages: FailureAndRefusalGovernanceStages = {
    attemptRecorded: isNonEmpty(input.attemptId, 128) && input.attemptNumber >= 1,
    failureReasonRecorded,
    refusalEvidenceSupplied,
    podEvidenceVerified: podVerifiedEffective,
    podEvidenceUnavailable: input.podEvidenceUnavailable,
    remainingQuantityAccounted: conservationBalanced && breakdownBalanced,
    returnProposed,
    physicalReturnConfirmedByWarehouse,
  };

  return buildResult({
    allowed: !hasErrors && p804StopTransitionAllowed && workflowDiagnostics.length === 0,
    idempotentReplay,
    nextStopVersion:
      !hasErrors && p804StopTransitionAllowed && workflowDiagnostics.length === 0
        ? nextStopVersion
        : null,
    conservationBalanced,
    breakdownBalanced,
    p804StopTransitionAllowed,
    failureRefusalStages,
    preservedAttemptIds,
    preservedScheduleIds,
    totalExpectedQty,
    totalDeliveredQty,
    totalNotDeliveredQty,
    totalUnresolvedQty,
    rescheduleRemainsProposalOnly: reschedule !== null,
    issues,
    workflowDiagnostics,
  });
}
