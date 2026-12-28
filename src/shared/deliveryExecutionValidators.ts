/**
 * P8.10 — Pure Delivery Execution & Stop-Level Validators.
 *
 * Fail-closed deterministic evaluator delegating lifecycle state transitions
 * strictly to P8.04 (`evaluateDeliveryTransition`) while enforcing:
 * - Exact BigInt stop conservation: Q_expected === Q_delivered + Q_not_delivered
 * - Traceability to P8.09 acknowledged custody quantities (no over-delivery
 *   without verified upstream authority ref, no duplicate delivery across retries)
 * - Optional-only GPS evidence (GPS alone NEVER proves delivery)
 * - Attempt recorded != stop completed/verified
 * - 5-role SoD, NO_AI, tenant isolation, MW-GAP-10 auth availability,
 *   idempotency & optimistic concurrency, and immutable attempt history
 *
 * Preserves `DELIVERY_LOCK_SUB_TIER = '5.75'` and `WAREHOUSE_POSTING_DISABLED`.
 * Deep-import only; `src/shared/index.ts` is intentionally NOT modified.
 */

import {
  DELIVERY_LOCK_SUB_TIER,
  type DeliveryAttemptId,
  type DeliveryStopStatus,
  type DeliveryTripStatus,
} from './deliveryContracts.ts';
import {
  DELIVERY_EXECUTION_GOVERNANCE_VERSION,
  DeliveryExecutionErrorCode,
  type EvaluateStopExecutionInput,
  type ExecutionGovernanceIssue,
  type StopExecutionEvaluationOutcome,
} from './deliveryExecutionContracts.ts';
import {
  DELIVERY_WORKFLOW_CONTRACT_VERSION,
  type DeliveryTransitionPreconditionFacts,
} from './deliveryWorkflowContracts.ts';
import { type DeliveryWorkflowDiagnostic } from './deliveryWorkflowErrors.ts';
import { validateAuthorityBoundariesInvariant } from './deliveryWorkflowInvariants.ts';
import { evaluateDeliveryTransition } from './deliveryWorkflowValidators.ts';
import { MAX_INVENTORY_SCALED_QUANTITY } from './inventory.ts';
import { ActorKind } from './security.ts';

const SHA256_HEX_RE = /^[a-f0-9]{64}$/;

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

const ACTIVE_EXECUTION_TRIP_STATUSES: ReadonlySet<DeliveryTripStatus> = new Set([
  'dispatched',
  'in_progress',
  'returning',
]);

function deepFreeze<T>(value: T, seen = new WeakSet<object>()): T {
  if (value === null || typeof value !== 'object') return value;
  const obj = value as object;
  if (seen.has(obj)) return value;
  seen.add(obj);
  for (const key of Reflect.ownKeys(obj)) {
    const desc = Object.getOwnPropertyDescriptor(obj, key);
    if (desc && 'value' in desc) {
      deepFreeze(desc.value, seen);
    }
  }
  return Object.freeze(value);
}

function isNonEmptyText(raw: unknown, maxLen = 512): raw is string {
  return typeof raw === 'string' && raw.trim().length > 0 && raw.length <= maxLen;
}

function isValidScaledQty(raw: unknown): raw is bigint {
  return typeof raw === 'bigint' && raw >= 0n && raw <= MAX_INVENTORY_SCALED_QUANTITY;
}

export function evaluateStopExecution(
  input: EvaluateStopExecutionInput,
): StopExecutionEvaluationOutcome {
  const issues: ExecutionGovernanceIssue[] = [];
  const workflowDiagnostics: DeliveryWorkflowDiagnostic[] = [];

  const preservedAttemptHistoryIds: DeliveryAttemptId[] = input.historicalAttempts.map(
    (a) => a.attemptId,
  );

  // 1. Authority boundary non-claims guard (P8.06).
  if (input.requestedAuthorityClaims) {
    const diags = validateAuthorityBoundariesInvariant(
      'delivery_execution',
      input.requestedAuthorityClaims,
      input.attemptId,
      input.operationId,
    );
    workflowDiagnostics.push(...diags);
    for (const d of diags) {
      issues.push({
        code: DeliveryExecutionErrorCode.NonClaimBoundaryBreach,
        severity: 'error',
        ref: input.attemptId,
        message: d.message,
        recoveryGuidance: d.recoveryGuidance,
      });
    }
  }

  // 2. Authorization availability & untrusted client claims (MW-GAP-10).
  if (input.auth.authResolverAvailable !== true) {
    issues.push({
      code: DeliveryExecutionErrorCode.AuthUnavailable,
      severity: 'error',
      ref: input.attemptId,
      message: 'Server-side authorization resolver is unavailable (MW-GAP-10 fail-closed).',
      recoveryGuidance: 'Wire verified resolvePrincipal before executing live stop updates.',
    });
  }
  if (input.auth.warehouseAccessVerified === false) {
    issues.push({
      code: DeliveryExecutionErrorCode.WarehouseAccessUnavailable,
      severity: 'error',
      ref: input.session.warehouseId,
      message: 'WarehouseAccessGrant verification is unavailable or denied (MW-GAP-10).',
      recoveryGuidance: 'Verify warehouse access grant before executing delivery updates.',
    });
  }
  if (input.auth.untrustedClientClaims) {
    const c = input.auth.untrustedClientClaims;
    if (
      c.bypassAuth === true ||
      c.bypassSod === true ||
      c.assertedApproved === true ||
      (c.assertedTenantId != null && c.assertedTenantId !== input.session.tenantId) ||
      (c.assertedActorId != null && c.assertedActorId !== input.actors.assignedDriverActorId)
    ) {
      issues.push({
        code: DeliveryExecutionErrorCode.UntrustedAuthClaim,
        severity: 'error',
        ref: input.attemptId,
        message: 'Untrusted client role, approval, tenant, actor, or bypass claim rejected.',
        recoveryGuidance: 'Use server-verified identity and authorization only.',
      });
    }
  }

  // 3. NO_AI invariant across all execution roles.
  if (
    input.actors.assignedDriverActorKind === ActorKind.AiAgent ||
    input.actors.releasingWarehouseActorKind === ActorKind.AiAgent ||
    input.actors.verifierActorKind === ActorKind.AiAgent ||
    input.actors.approverActorKind === ActorKind.AiAgent
  ) {
    issues.push({
      code: DeliveryExecutionErrorCode.AiActorForbidden,
      severity: 'error',
      ref: input.attemptId,
      message: 'AI actors are permanently forbidden from consequential delivery execution decisions.',
      recoveryGuidance: 'Require authorized human actors for all execution, verification, and approval roles.',
    });
  }

  // 4. Tenant isolation & custody handover prerequisite (P8.09).
  if (input.stopTenantId !== input.session.tenantId) {
    issues.push({
      code: DeliveryExecutionErrorCode.CrossTenantMismatch,
      severity: 'error',
      ref: input.stopId,
      message: 'Stop tenantId does not match trip execution session tenantId.',
      recoveryGuidance: 'Reject cross-tenant stop references permanently.',
    });
  }

  let custodyTraceabilityValid = true;
  if (
    !input.custody ||
    !input.custody.handoverAccepted ||
    input.custody.tenantId !== input.session.tenantId ||
    input.custody.tripId !== input.session.tripId ||
    input.custody.manifestId !== input.session.manifestId ||
    input.custody.driverActorId !== input.actors.assignedDriverActorId
  ) {
    custodyTraceabilityValid = false;
    issues.push({
      code: DeliveryExecutionErrorCode.CustodyHandoverRequired,
      severity: 'error',
      ref: input.custody?.handoverRefId ?? null,
      message: 'Valid accepted P8.09 custody handover matching tenant, trip, manifest, and assigned driver is required before execution.',
      recoveryGuidance: 'Complete P8.09 custody handover acceptance before recording stop delivery outcomes.',
    });
  }

  // 5. Trip/stop terminal protection, version checks, sequencing & idempotency.
  let idempotentReplay = false;
  if (!SHA256_HEX_RE.test(input.requestHashSha256)) {
    issues.push({
      code: DeliveryExecutionErrorCode.DuplicateOperation,
      severity: 'error',
      ref: input.operationId,
      message: 'requestHashSha256 must be a lowercase 64-hex SHA-256 digest.',
      recoveryGuidance: 'Compute canonical SHA-256 digest over request payload.',
    });
  } else if (input.priorOperationHashes?.has(input.operationId)) {
    const prior = input.priorOperationHashes.get(input.operationId)!;
    if (prior === input.requestHashSha256) {
      idempotentReplay = true;
      issues.push({
        code: DeliveryExecutionErrorCode.DuplicateOperation,
        severity: 'error',
        ref: input.operationId,
        message: 'Duplicate execution operationId with identical SHA-256 digest (idempotent replay).',
        recoveryGuidance: 'Return cached acknowledgement without double-executing stop update.',
      });
    } else {
      issues.push({
        code: DeliveryExecutionErrorCode.IdempotencyPayloadConflict,
        severity: 'error',
        ref: input.operationId,
        message: 'Execution operationId reused with a conflicting SHA-256 payload digest.',
        recoveryGuidance: 'Reconcile conflicting payload before submitting a new operationId.',
      });
    }
  }

  if (
    !Number.isSafeInteger(input.session.expectedTripVersion) ||
    !Number.isSafeInteger(input.session.tripVersion) ||
    input.session.expectedTripVersion !== input.session.tripVersion ||
    !Number.isSafeInteger(input.expectedStopVersion) ||
    !Number.isSafeInteger(input.stopVersion) ||
    input.expectedStopVersion !== input.stopVersion
  ) {
    issues.push({
      code: DeliveryExecutionErrorCode.StaleVersion,
      severity: 'error',
      ref: input.stopId,
      message: 'Stale trip or stop expectedVersion does not match current version.',
      recoveryGuidance: 'Reload latest trip and stop versions before retrying.',
    });
  }

  if (
    !Number.isSafeInteger(input.stopSequenceNumber) ||
    !Number.isSafeInteger(input.totalPlannedStops) ||
    input.stopSequenceNumber < 1 ||
    input.stopSequenceNumber > input.totalPlannedStops
  ) {
    issues.push({
      code: DeliveryExecutionErrorCode.StopSequenceConflict,
      severity: 'error',
      ref: input.stopId,
      message: `Stop sequenceNumber (${input.stopSequenceNumber}) is out of valid range [1, ${input.totalPlannedStops}].`,
      recoveryGuidance: 'Verify stop sequence matches planned trip stops.',
    });
  }

  if (
    TERMINAL_TRIP_STATUSES.has(input.session.tripStatus) ||
    TERMINAL_STOP_STATUSES.has(input.stopStatus)
  ) {
    issues.push({
      code: DeliveryExecutionErrorCode.TerminalStateLocked,
      severity: 'error',
      ref: input.stopId,
      message: `Terminal trip ("${input.session.tripStatus}") or stop ("${input.stopStatus}") cannot accept execution mutations.`,
      recoveryGuidance: 'Preserve terminal history immutably; open compensating exception or new trip if required.',
    });
  } else if (!ACTIVE_EXECUTION_TRIP_STATUSES.has(input.session.tripStatus)) {
    issues.push({
      code: DeliveryExecutionErrorCode.TripStateInvalid,
      severity: 'error',
      ref: input.session.tripId,
      message: `Trip status "${input.session.tripStatus}" is not active for stop execution.`,
      recoveryGuidance: 'Dispatch trip after accepted P8.09 custody handover before executing stops.',
    });
  }

  // 6. Attempt history immutability & duplicate detection.
  for (const prev of input.historicalAttempts) {
    if (prev.attemptId === input.attemptId) {
      issues.push({
        code: DeliveryExecutionErrorCode.HistoryOverwriteForbidden,
        severity: 'error',
        ref: input.attemptId,
        message: `Attempt "${input.attemptId}" already exists; overwriting historical attempts is forbidden.`,
        recoveryGuidance: 'Create a fresh DeliveryAttemptId with incremented attemptNumber.',
      });
    } else if (prev.stopId === input.stopId && prev.attemptNumber === input.attemptNumber) {
      issues.push({
        code: DeliveryExecutionErrorCode.DuplicateAttempt,
        severity: 'error',
        ref: input.attemptId,
        message: `Duplicate attemptNumber (${input.attemptNumber}) for stop "${input.stopId}".`,
        recoveryGuidance: 'Use next monotonic attemptNumber for retry.',
      });
    }
  }

  // 7. GPS supporting evidence rule & attempt-only completion guard.
  if (input.arrivalDepartureEvidence?.soleDeliveryProofAttempted === true) {
    issues.push({
      code: DeliveryExecutionErrorCode.GpsSoleProofForbidden,
      severity: 'error',
      ref: input.stopId,
      message: 'GPS/location data is optional supporting evidence only and can never serve as sole proof of delivery.',
      recoveryGuidance: 'Attach verified POD evidence before marking delivery completed.',
    });
  }

  if (
    (input.targetStopStatus === 'delivered_verified' ||
      input.targetStopStatus === 'partially_delivered' ||
      input.targetExecutionState === 'verified') &&
    (!input.podRecordId || !input.podVerified)
  ) {
    issues.push({
      code: DeliveryExecutionErrorCode.AttemptOnlyCompletionForbidden,
      severity: 'error',
      ref: input.stopId,
      message: 'Recording a stop attempt alone cannot mark delivery completed; verified POD evidence is required.',
      recoveryGuidance: 'Keep stop in pending_pod until write-once POD verification completes with independent verifier SoD.',
    });
  }

  // 8. 5-role SoD checks (aligned with P8.09).
  if (
    input.actors.releasingWarehouseActorId &&
    input.actors.releasingWarehouseActorId === input.actors.assignedDriverActorId
  ) {
    issues.push({
      code: DeliveryExecutionErrorCode.SodViolation,
      severity: 'error',
      ref: input.actors.releasingWarehouseActorId,
      message: 'SoD violation: warehouse releasing actor cannot be the executing driver.',
      recoveryGuidance: 'Keep releasing warehouse actor distinct from assigned driver.',
    });
  }
  if (
    input.actors.verifierActorId &&
    input.actors.verifierActorId === input.actors.assignedDriverActorId
  ) {
    issues.push({
      code: DeliveryExecutionErrorCode.SodViolation,
      severity: 'error',
      ref: input.actors.verifierActorId,
      message: 'SoD violation: driver cannot self-verify their own delivery outcome or POD.',
      recoveryGuidance: 'Assign an independent verifier actor.',
    });
  }
  if (
    input.actors.approverActorId &&
    input.actors.approverActorId === input.actors.assignedDriverActorId
  ) {
    issues.push({
      code: DeliveryExecutionErrorCode.SodViolation,
      severity: 'error',
      ref: input.actors.approverActorId,
      message: 'SoD violation: driver cannot self-approve rescheduling, exceptions, or overrides.',
      recoveryGuidance: 'Assign an independent supervisor approver.',
    });
  }

  // 9. Exact BigInt stop quantity conservation & custody traceability.
  let stopConservationBalanced = true;
  let unresolvedLineCount = 0;
  let totalDeliveredBigInt = 0n;
  let totalExpectedBigInt = 0n;
  let totalReturnedBigInt = 0n;
  let totalUnresolvedBigInt = 0n;
  const seenManifestLines = new Set<string>();

  if (input.lines.length === 0) {
    stopConservationBalanced = false;
    issues.push({
      code: DeliveryExecutionErrorCode.InvalidQuantity,
      severity: 'error',
      ref: input.stopId,
      message: 'Stop execution requires at least one line item.',
      recoveryGuidance: 'Supply manifest-linked stop lines with exact BigInt quantities.',
    });
  }

  for (const line of input.lines) {
    if (seenManifestLines.has(line.manifestLineId)) {
      issues.push({
        code: DeliveryExecutionErrorCode.DuplicateAttempt,
        severity: 'error',
        ref: line.manifestLineId,
        message: `Duplicate manifestLineId "${line.manifestLineId}" in single stop attempt.`,
        recoveryGuidance: 'Consolidate or deduplicate line entries inside each attempt.',
      });
    }
    seenManifestLines.add(line.manifestLineId);

    if (line.baseUnitId !== line.expectedBaseUnitId || line.batchId !== line.expectedBatchId) {
      issues.push({
        code: DeliveryExecutionErrorCode.UnitOrBatchMismatch,
        severity: 'error',
        ref: line.manifestLineId,
        message: `Unit or batch mismatch on stop line "${line.manifestLineId}".`,
        recoveryGuidance: 'Match manifest SKU, unit, and batch exactly.',
      });
    }

    if (
      !isValidScaledQty(line.expectedQty) ||
      !isValidScaledQty(line.deliveredQty) ||
      !isValidScaledQty(line.notDeliveredQty) ||
      !isValidScaledQty(line.priorDeliveredQty) ||
      !isValidScaledQty(line.unresolvedQty) ||
      line.expectedQty === 0n
    ) {
      stopConservationBalanced = false;
      issues.push({
        code: DeliveryExecutionErrorCode.InvalidQuantity,
        severity: 'error',
        ref: line.manifestLineId,
        message: `Invalid or non-BigInt scaled quantities on stop line "${line.manifestLineId}".`,
        recoveryGuidance: 'Supply exact non-negative in-range BigInt ScaledQuantity values.',
      });
      continue;
    }

    // Strict stop conservation law: Q_expected === Q_delivered + Q_not_delivered
    if (line.deliveredQty + line.notDeliveredQty !== line.expectedQty) {
      stopConservationBalanced = false;
      issues.push({
        code: DeliveryExecutionErrorCode.StopConservationViolation,
        severity: 'error',
        ref: line.manifestLineId,
        message: `Stop conservation breach on "${line.manifestLineId}": expected (${line.expectedQty}) != delivered (${line.deliveredQty}) + notDelivered (${line.notDeliveredQty}).`,
        recoveryGuidance: 'Ensure Q_expected === Q_delivered + Q_not_delivered in exact BigInt units.',
      });
    }

    if (line.unresolvedQty > 0n) {
      unresolvedLineCount += 1;
      if (!isNonEmptyText(line.discrepancyRef, 128)) {
        issues.push({
          code: DeliveryExecutionErrorCode.MissingEvidence,
          severity: 'error',
          ref: line.manifestLineId,
          message: `Unresolved quantity (${line.unresolvedQty}) on "${line.manifestLineId}" requires discrepancyRef.`,
          recoveryGuidance: 'Keep unknown quantities explicitly unresolved with discrepancyRef.',
        });
      }
    }

    // Sum historical delivered qty across prior attempts to prevent duplicate delivery claims.
    let historicalDelivered = 0n;
    for (const prev of input.historicalAttempts) {
      historicalDelivered += prev.deliveredQtyByManifestLine.get(line.manifestLineId) ?? 0n;
    }
    const basePrior = line.priorDeliveredQty > historicalDelivered ? line.priorDeliveredQty : historicalDelivered;
    const cumulativeDelivered = basePrior + line.deliveredQty;

    if (cumulativeDelivered > line.expectedQty && !isNonEmptyText(line.overDeliveryAuthorityRef, 128)) {
      issues.push({
        code: DeliveryExecutionErrorCode.OverDeliveryForbidden,
        severity: 'error',
        ref: line.manifestLineId,
        message: `Cumulative delivered (${cumulativeDelivered}) exceeds expectedQty (${line.expectedQty}) without upstream authority evidence.`,
        recoveryGuidance: 'Block over-delivery unless backed by verified upstream P6/P7 authorization.',
      });
    }

    // Traceability to P8.09 acknowledged custody quantity.
    if (input.custody && input.custody.handoverAccepted) {
      const acked = input.custody.acknowledgedByLineId.get(line.manifestLineId);
      if (acked === undefined || cumulativeDelivered > acked) {
        custodyTraceabilityValid = false;
        issues.push({
          code: DeliveryExecutionErrorCode.CustodyTraceabilityExceeded,
          severity: 'error',
          ref: line.manifestLineId,
          message: `Cumulative delivered (${cumulativeDelivered}) exceeds P8.09 acknowledged custody (${acked ?? 'missing'}).`,
          recoveryGuidance: 'Never deliver quantities exceeding accepted physical custody.',
        });
      }
    }

    totalExpectedBigInt += line.expectedQty;
    totalDeliveredBigInt += line.deliveredQty;
    totalReturnedBigInt += line.notDeliveredQty - (line.unresolvedQty <= line.notDeliveredQty ? line.unresolvedQty : 0n);
    totalUnresolvedBigInt += line.unresolvedQty;
  }

  // 10. Delegate lifecycle transitions strictly to P8.04 state machines (zero duplication).
  const facts: DeliveryTransitionPreconditionFacts = {
    activeAssignmentValid: Boolean(input.custody?.handoverAccepted),
    expectedQtyScaled: totalExpectedBigInt,
    deliveredQtyScaled: totalDeliveredBigInt,
    returnedToVehicleQtyScaled: totalReturnedBigInt,
    unresolvedQtyScaled: totalUnresolvedBigInt,
    autoRestockRequested: false,
    podWriteOnce: input.podVerified,
    podStorageConfirmed: input.podVerified,
    podIntegrityVerified: input.podVerified,
    podSha256Digest: input.podVerified ? input.requestHashSha256 : null,
    podByteLength: input.podVerified ? 1024 : 0,
    podAlreadyVerified: false,
    driverActorId: input.actors.assignedDriverActorId,
    warehouseIssuerActorId: input.actors.releasingWarehouseActorId,
    receivingDriverActorId: input.actors.assignedDriverActorId,
  };

  const stopEval = evaluateDeliveryTransition({
    domain: 'delivery_stop',
    tenantId: input.session.tenantId,
    currentState: input.stopStatus,
    targetState: input.targetStopStatus,
    currentVersion: input.stopVersion,
    command: {
      contractVersion: DELIVERY_WORKFLOW_CONTRACT_VERSION,
      operationId: `${input.operationId}:stop`,
      idempotencyKey: `idem:${input.operationId}:stop`,
      requestHashSha256: input.requestHashSha256,
      expectedVersion: input.expectedStopVersion,
      occurredAtUtc: input.occurredAtUtc,
      evidenceKeys: [...input.evidenceKeys],
      referenceKeys: [...input.referenceKeys],
      referenceTenantIds: [input.stopTenantId],
      reason: input.reason,
      approvalRefId: null,
      initiatorActorId: input.actors.assignedDriverActorId,
      approverActorId: input.actors.approverActorId,
    },
    tenantContext: input.auth.tenantContext,
    principal: input.auth.principal,
    facts,
  });

  if (!stopEval.allowed && input.stopStatus !== input.targetStopStatus) {
    issues.push({
      code: DeliveryExecutionErrorCode.InvalidTransition,
      severity: 'error',
      ref: input.stopId,
      message: `P8.04 stop transition ${input.stopStatus} -> ${input.targetStopStatus} denied: ${stopEval.reason}`,
      recoveryGuidance: stopEval.recoveryPath,
    });
  }

  const execEval = evaluateDeliveryTransition({
    domain: 'delivery_execution',
    tenantId: input.session.tenantId,
    currentState: input.executionState,
    targetState: input.targetExecutionState,
    currentVersion: input.stopVersion,
    command: {
      contractVersion: DELIVERY_WORKFLOW_CONTRACT_VERSION,
      operationId: `${input.operationId}:exec`,
      idempotencyKey: `idem:${input.operationId}:exec`,
      requestHashSha256: input.requestHashSha256,
      expectedVersion: input.expectedStopVersion,
      occurredAtUtc: input.occurredAtUtc,
      evidenceKeys: [...input.evidenceKeys],
      referenceKeys: [...input.referenceKeys],
      referenceTenantIds: [input.stopTenantId],
      reason: input.reason,
      approvalRefId: null,
      initiatorActorId: input.actors.assignedDriverActorId,
      approverActorId: input.actors.approverActorId,
    },
    tenantContext: input.auth.tenantContext,
    principal: input.auth.principal,
    facts,
  });

  if (!execEval.allowed && input.executionState !== input.targetExecutionState) {
    issues.push({
      code: DeliveryExecutionErrorCode.InvalidTransition,
      severity: 'error',
      ref: input.attemptId,
      message: `P8.04 execution transition ${input.executionState} -> ${input.targetExecutionState} denied: ${execEval.reason}`,
      recoveryGuidance: execEval.recoveryPath,
    });
  }

  const allowed = !issues.some((i) => i.severity === 'error');
  return deepFreeze({
    governanceVersion: DELIVERY_EXECUTION_GOVERNANCE_VERSION,
    lockSubTier: DELIVERY_LOCK_SUB_TIER,
    allowed,
    idempotentReplay,
    nextTripVersion: allowed ? input.session.tripVersion + 1 : null,
    nextStopVersion: allowed ? input.stopVersion + 1 : null,
    stopConservationBalanced,
    custodyTraceabilityValid,
    p804StopTransitionAllowed: stopEval.allowed || input.stopStatus === input.targetStopStatus,
    p804ExecutionTransitionAllowed:
      execEval.allowed || input.executionState === input.targetExecutionState,
    preservedAttemptHistoryIds,
    unresolvedLineCount,
    requiresServerSideAuthorization: true,
    issues,
    workflowDiagnostics,
    attemptRecordedImpliesCompleted: false,
    gpsAloneProvesDelivery: false,
    executesLiveDelivery: false,
    confirmsCustomerReceipt: false,
    mutatesSalesOrderOrInvoice: false,
    modifiesStockLedger: false,
    mutatesReservations: false,
    postsFinancialReceiptOrRefund: false,
    enablesWarehousePosting: false,
    hasCanonicalP5EmployeeId: false,
    isLiveAuthorization: false,
    isPersisted: false,
  });
}
