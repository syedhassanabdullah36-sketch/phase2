/**
 * P8.08 — Pure Driver, Vehicle & Assignment Governance Validators.
 *
 * Fail-closed deterministic evaluators implementing P8.08 assignment checks,
 * SoD rules, capacity/unit verification, conflict detection, version/duplicate
 * guards, reassignment history preservation, and handover-readiness evaluation.
 *
 * STRICT BOUNDARIES:
 * - Pure deterministic logic only (zero clock, locale, float, env, storage, IO).
 * - Never mutates caller-supplied objects; returns deeply frozen outcomes.
 * - Never trusts client-supplied role/approval/bypass claims.
 * - Never treats pure policy evaluation as live authorization or dispatch.
 * - Preserves `DELIVERY_LOCK_SUB_TIER = '5.75'` and `WAREHOUSE_POSTING_DISABLED`.
 * - Deep-import only; `src/shared/index.ts` is intentionally NOT modified.
 */

import {
  DELIVERY_ASSIGNMENT_GOVERNANCE_VERSION,
  DeliveryAssignmentErrorCode,
  type AssignmentGovernanceIssue,
  type AssignmentGovernanceOutcome,
  type EvaluateAssignmentInput,
  type ExistingAssignmentSnapshot,
} from './deliveryAssignmentGovernance.ts';
import {
  DELIVERY_CONTRACT_VERSION,
  DELIVERY_LOCK_SUB_TIER,
  type DeliveryAssignment,
  type DeliveryTripStatus,
} from './deliveryContracts.ts';
import {
  buildDeliveryDiagnostic,
  DeliveryEngineErrorCode,
  type DeliveryWorkflowDiagnostic,
} from './deliveryWorkflowErrors.ts';
import {
  validateAuthorityBoundariesInvariant,
  validateIdentityAndUpstreamReferences,
} from './deliveryWorkflowInvariants.ts';
import { ActorKind } from './security.ts';
import {
  CAPACITY_DIMENSION_TO_UNIT_DIMENSION,
  type CapacityDimension,
} from './vanLoadPlanningContracts.ts';

const ISO_UTC_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;
const SHA256_HEX_RE = /^[a-f0-9]{64}$/;

const TERMINAL_TRIP_STATUSES: ReadonlySet<DeliveryTripStatus> = new Set([
  'closed',
  'cancelled_pre_dispatch',
]);

const ASSIGNABLE_TRIP_STATUSES: ReadonlySet<DeliveryTripStatus> = new Set([
  'draft',
  'planned',
  'assigned',
  'manifested',
]);

const HANDOVER_READY_TRIP_STATUSES: ReadonlySet<DeliveryTripStatus> = new Set([
  'assigned',
  'manifested',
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

function isValidIsoUtc(raw: unknown): raw is string {
  return typeof raw === 'string' && ISO_UTC_RE.test(raw);
}

function isNonEmptyText(raw: unknown, maxLen = 512): raw is string {
  return (
    typeof raw === 'string' &&
    raw.trim().length > 0 &&
    raw.length <= maxLen
  );
}

function intervalsOverlap(
  aStart: string,
  aEnd: string,
  bStart: string,
  bEnd: string,
): boolean {
  // Valid strict ISO-8601 UTC strings compare chronologically in code-unit order.
  return aStart < bEnd && bStart < aEnd;
}

function parseExactScaledString(raw: string | null): bigint | null {
  if (typeof raw !== 'string' || !/^\d+$/.test(raw)) return null;
  return BigInt(raw);
}

function getCustodianId(input: EvaluateAssignmentInput): string {
  const c = input.driver.custodianRef;
  return c.custodianRefId;
}

function evaluateCapacityCompatibility(
  input: EvaluateAssignmentInput,
  issues: AssignmentGovernanceIssue[],
): AssignmentGovernanceOutcome['capacityStatus'] {
  const spec = input.vehicle.capacitySpec;
  const measurements = input.plannedLoadMeasurements ?? [];

  if (!spec || spec.limits.length === 0) {
    issues.push({
      code: DeliveryAssignmentErrorCode.CapacityUnknown,
      severity: 'warning',
      ref: input.vehicle.vehicleRef.vehicleRefId,
      message: 'Vehicle capacity specification is missing or empty; unlimited capacity is NOT assumed.',
      recoveryGuidance: 'Supply verified VehicleCapacitySpec limits before authorizing dispatch handover.',
    });
    return 'unknown_or_missing';
  }

  if (spec.tenantId !== input.tenantId) {
    issues.push({
      code: DeliveryAssignmentErrorCode.CrossTenantMismatch,
      severity: 'error',
      ref: spec.capacitySpecId,
      message: 'VehicleCapacitySpec belongs to a different tenant.',
      recoveryGuidance: 'Supply a tenant-scoped capacity specification.',
    });
    return 'unknown_or_missing';
  }

  const limitByDim = new Map<CapacityDimension, (typeof spec.limits)[number]>();
  for (const limit of spec.limits) limitByDim.set(limit.dimension, limit);

  let sawExceeded = false;
  let sawUnknown = false;
  let sawIncompatible = false;
  const totals = new Map<CapacityDimension, bigint>();
  const missingDims = new Set<CapacityDimension>();

  for (const m of measurements) {
    const allowed = CAPACITY_DIMENSION_TO_UNIT_DIMENSION[m.dimension];
    if (!allowed || !allowed.includes(m.unitDimension)) {
      sawIncompatible = true;
      issues.push({
        code: DeliveryAssignmentErrorCode.UnitIncompatible,
        severity: 'error',
        ref: input.vehicle.vehicleRef.vehicleRefId,
        message: `Load measurement unitDimension "${m.unitDimension}" is incompatible with capacity dimension "${m.dimension}".`,
        recoveryGuidance: 'Provide normalized measurements using compatible unit dimensions.',
      });
      continue;
    }
    const limit = limitByDim.get(m.dimension);
    if (limit && limit.unitId !== m.unitId) {
      sawIncompatible = true;
      issues.push({
        code: DeliveryAssignmentErrorCode.UnitIncompatible,
        severity: 'error',
        ref: input.vehicle.vehicleRef.vehicleRefId,
        message: `Load unit "${m.unitCode}" (${m.unitId}) does not match capacity limit unit "${limit.unitCode}" (${limit.unitId}); implicit conversion is forbidden.`,
        recoveryGuidance: 'Normalize load measurements into the vehicle capacity limit unit.',
      });
      continue;
    }
    if (m.value === null) {
      missingDims.add(m.dimension);
      continue;
    }
    const parsed = parseExactScaledString(m.value);
    if (parsed === null) {
      sawIncompatible = true;
      issues.push({
        code: DeliveryAssignmentErrorCode.UnitIncompatible,
        severity: 'error',
        ref: input.vehicle.vehicleRef.vehicleRefId,
        message: `Load measurement for "${m.dimension}" is not an exact non-negative scaled integer string.`,
        recoveryGuidance: 'Supply exact BigInt scaled quantity strings (QUANTITY_SCALE = 1000).',
      });
      continue;
    }
    totals.set(m.dimension, (totals.get(m.dimension) ?? 0n) + parsed);
  }

  for (const limit of spec.limits) {
    const maxVal = limit.limitStatus === 'VERIFIED' ? parseExactScaledString(limit.maxLimit) : null;
    if (maxVal === null) {
      sawUnknown = true;
      issues.push({
        code: DeliveryAssignmentErrorCode.CapacityUnknown,
        severity: 'warning',
        ref: spec.capacitySpecId,
        message: `Vehicle capacity limit "${limit.dimension}" is ${limit.limitStatus}; unlimited capacity is NOT assumed.`,
        recoveryGuidance: 'Verify vehicle capacity limit before handover.',
      });
      continue;
    }
    const totalVal = totals.get(limit.dimension) ?? null;
    if (missingDims.has(limit.dimension) || (totalVal === null && measurements.length > 0)) {
      sawUnknown = true;
      issues.push({
        code: DeliveryAssignmentErrorCode.CapacityUnknown,
        severity: 'warning',
        ref: spec.capacitySpecId,
        message: `Load measurements for "${limit.dimension}" are incomplete; capacity check cannot be verified.`,
        recoveryGuidance: 'Provide complete normalized load measurements for all capacity dimensions.',
      });
      continue;
    }
    if (totalVal !== null && totalVal > maxVal) {
      sawExceeded = true;
      issues.push({
        code: DeliveryAssignmentErrorCode.CapacityExceeded,
        severity: 'error',
        ref: spec.capacitySpecId,
        message: `Planned load (${totalVal}) exceeds "${limit.dimension}" capacity limit (${maxVal} ${limit.unitCode}).`,
        recoveryGuidance: 'Select a higher-capacity vehicle or reduce planned trip load.',
      });
    }
  }

  if (sawIncompatible) return 'incompatible_unit';
  if (sawExceeded) return 'exceeded';
  if (sawUnknown || measurements.length === 0) return 'unknown_or_missing';
  return 'within_limit';
}

function buildOutcome(
  input: EvaluateAssignmentInput,
  issues: AssignmentGovernanceIssue[],
  workflowDiagnostics: DeliveryWorkflowDiagnostic[],
  options: {
    readonly idempotentReplay?: boolean;
    readonly capacityStatus: AssignmentGovernanceOutcome['capacityStatus'];
    readonly handoverReady: boolean;
    readonly preview: DeliveryAssignment | null;
    readonly preservedHistory: readonly EvaluateAssignmentInput['assignmentRefId'][];
  },
): AssignmentGovernanceOutcome {
  const hasErrors = issues.some((i) => i.severity === 'error');
  const allowed = !hasErrors;
  return deepFreeze({
    governanceVersion: DELIVERY_ASSIGNMENT_GOVERNANCE_VERSION,
    lockSubTier: DELIVERY_LOCK_SUB_TIER,
    operation: input.operation,
    allowed,
    idempotentReplay: options.idempotentReplay ?? false,
    nextVersion: allowed ? input.currentVersion + 1 : null,
    requiresServerSideAuthorization: true,
    handoverReady: allowed && options.handoverReady,
    capacityStatus: options.capacityStatus,
    preservedHistoryRefIds: options.preservedHistory,
    proposedAssignmentPreview: allowed ? options.preview : null,
    issues,
    workflowDiagnostics,
    isPurePolicyEvaluationOnly: true,
    hasCanonicalP5EmployeeId: false,
    isLiveHrDirectoryBacked: false,
    isLiveVehicleRegistryBacked: false,
    isLiveAuthorization: false,
    executesAssignment: false,
    authorizesDispatch: false,
    enablesWarehousePosting: false,
    reservesInventory: false,
  });
}

// ---------------------------------------------------------------------------
// Public Pure Evaluators
// ---------------------------------------------------------------------------

export function evaluateDriverAssignmentGovernance(
  input: EvaluateAssignmentInput,
): AssignmentGovernanceOutcome {
  const issues: AssignmentGovernanceIssue[] = [];
  const workflowDiagnostics: DeliveryWorkflowDiagnostic[] = [];

  const preservedHistory: EvaluateAssignmentInput['assignmentRefId'][] = [
    ...(input.historicalAssignmentIds ?? []),
  ];
  if (
    input.currentActiveTripAssignment &&
    !preservedHistory.includes(input.currentActiveTripAssignment.assignmentRefId)
  ) {
    preservedHistory.push(input.currentActiveTripAssignment.assignmentRefId);
  }

  // 1. Authority boundary non-claims guard (P8.06).
  if (input.requestedAuthorityClaims) {
    const diags = validateAuthorityBoundariesInvariant(
      'delivery_assignment',
      input.requestedAuthorityClaims,
      input.assignmentRefId,
      input.operationId,
    );
    workflowDiagnostics.push(...diags);
    for (const d of diags) {
      issues.push({
        code: DeliveryAssignmentErrorCode.NonClaimBoundaryBreach,
        severity: 'error',
        ref: input.assignmentRefId,
        message: d.message,
        recoveryGuidance: d.recoveryGuidance,
      });
    }
  }

  // 2. Authorization availability & untrusted client claim guard (MW-GAP-10).
  if (input.auth.authResolverAvailable !== true) {
    issues.push({
      code: DeliveryAssignmentErrorCode.AuthUnavailable,
      severity: 'error',
      ref: input.assignmentRefId,
      message: 'Server-side authorization resolver is unavailable (MW-GAP-10 fail-closed).',
      recoveryGuidance: 'Wire verified server-side resolvePrincipal before executing live assignments.',
    });
  }
  if (input.auth.warehouseAccessVerified === false) {
    issues.push({
      code: DeliveryAssignmentErrorCode.WarehouseAccessUnavailable,
      severity: 'error',
      ref: input.warehouseId,
      message: 'WarehouseAccessGrant verification is unavailable or denied (MW-GAP-10).',
      recoveryGuidance: 'Verify warehouse-scoped access grant before assigning.',
    });
  }
  if (input.auth.untrustedClientClaims) {
    const c = input.auth.untrustedClientClaims;
    if (
      c.bypassAuth === true ||
      c.bypassSod === true ||
      c.assertedApproved === true ||
      (c.assertedTenantId != null && c.assertedTenantId !== input.tenantId) ||
      (c.assertedActorId != null && c.assertedActorId !== input.auth.proposerActorId)
    ) {
      issues.push({
        code: DeliveryAssignmentErrorCode.UntrustedAuthClaim,
        severity: 'error',
        ref: input.assignmentRefId,
        message: 'Client-supplied role, approval, tenant, actor, or bypass claim is untrusted and rejected.',
        recoveryGuidance: 'Rely strictly on server-verified principal and independent approval records.',
      });
    }
  }

  // 3. NO_AI invariant across all actor roles.
  if (
    input.auth.proposerActorKind === ActorKind.AiAgent ||
    input.driver.driverActorKind === ActorKind.AiAgent ||
    input.auth.handoverIssuerActorKind === ActorKind.AiAgent ||
    input.approval?.approverActorKind === ActorKind.AiAgent
  ) {
    issues.push({
      code: DeliveryAssignmentErrorCode.AiActorForbidden,
      severity: 'error',
      ref: input.assignmentRefId,
      message: 'AI actors are permanently forbidden from proposing, driving, approving, or issuing delivery assignments.',
      recoveryGuidance: 'Use authorized human actors for all assignment governance roles.',
    });
  }

  // 4. Tenant isolation & vehicle != custodian checks (P8.06 + P3.7.2-B).
  const refDiags = validateIdentityAndUpstreamReferences({
    domain: 'delivery_assignment',
    expectedTenantId: input.tenantId,
    entityRef: input.assignmentRefId,
    operationId: input.operationId,
    upstreamRefs: [
      {
        authority: 'P5',
        refName: 'driver.tenantId',
        refId: input.driver.driverActorId,
        refTenantId: input.driver.tenantId,
        required: true,
        availability: input.driver.directoryAvailability,
      },
      {
        authority: 'P7',
        refName: 'vehicle.tenantId',
        refId: input.vehicle.vehicleRef.vehicleRefId,
        refTenantId: input.vehicle.tenantId,
        required: true,
        availability: input.vehicle.registryAvailability,
      },
    ],
    conflictingPairs: [
      {
        leftLabel: 'driverActorId',
        leftValue: input.driver.driverActorId,
        rightLabel: 'vehicleRefId',
        rightValue: input.vehicle.vehicleRef.vehicleRefId,
      },
      {
        leftLabel: 'custodianRefId',
        leftValue: getCustodianId(input),
        rightLabel: 'vehicleRefId',
        rightValue: input.vehicle.vehicleRef.vehicleRefId,
      },
    ],
  });
  workflowDiagnostics.push(...refDiags);
  for (const d of refDiags) {
    if (d.code === 'DLV_WF_CROSS_TENANT_MISMATCH') {
      issues.push({
        code: DeliveryAssignmentErrorCode.CrossTenantMismatch,
        severity: 'error',
        ref: d.entityRef,
        message: d.message,
        recoveryGuidance: d.recoveryGuidance,
      });
    } else if (d.code === DeliveryEngineErrorCode.ConflictingIdentifier) {
      issues.push({
        code: DeliveryAssignmentErrorCode.VehicleAsCustodian,
        severity: 'error',
        ref: d.entityRef,
        message: 'Vehicle cannot serve as its own driver or custodian.',
        recoveryGuidance: 'Provide distinct human driver ActorId, ResponsibleCustodian, and VehicleCustodyReference.',
      });
    }
  }
  if (input.vehicle.vehicleRef.tenantId !== input.tenantId) {
    issues.push({
      code: DeliveryAssignmentErrorCode.CrossTenantMismatch,
      severity: 'error',
      ref: input.vehicle.vehicleRef.vehicleRefId,
      message: 'vehicleRef.tenantId does not match assignment tenantId.',
      recoveryGuidance: 'Reject cross-tenant vehicle references permanently.',
    });
  }

  // 5. Idempotency / duplicate operation & optimistic version checks.
  let idempotentReplay = false;
  if (!SHA256_HEX_RE.test(input.requestHashSha256)) {
    issues.push({
      code: DeliveryAssignmentErrorCode.DuplicateOperation,
      severity: 'error',
      ref: input.operationId,
      message: 'requestHashSha256 must be a lowercase 64-hex SHA-256 digest.',
      recoveryGuidance: 'Compute canonical SHA-256 digest over request payload before evaluating.',
    });
  } else if (input.priorOperationHashes?.has(input.operationId)) {
    const prior = input.priorOperationHashes.get(input.operationId)!;
    if (prior === input.requestHashSha256) {
      idempotentReplay = true;
      issues.push({
        code: DeliveryAssignmentErrorCode.DuplicateOperation,
        severity: 'error',
        ref: input.operationId,
        message: 'Duplicate assignment operationId with identical payload hash (idempotent replay).',
        recoveryGuidance: 'Return cached acknowledgement without re-executing assignment.',
      });
    } else {
      issues.push({
        code: DeliveryAssignmentErrorCode.IdempotencyPayloadConflict,
        severity: 'error',
        ref: input.operationId,
        message: 'Assignment operationId was previously used with a different payload hash.',
        recoveryGuidance: 'Reconcile conflicting assignment payload before issuing a new operationId.',
      });
    }
  }

  if (
    !Number.isSafeInteger(input.expectedVersion) ||
    !Number.isSafeInteger(input.currentVersion) ||
    input.expectedVersion !== input.currentVersion
  ) {
    issues.push({
      code: DeliveryAssignmentErrorCode.StaleVersion,
      severity: 'error',
      ref: input.assignmentRefId,
      message: `Stale expectedVersion (${input.expectedVersion}) does not match currentVersion (${input.currentVersion}).`,
      recoveryGuidance: 'Reload latest assignment/trip version before retrying.',
    });
  }

  // 6. Trip lifecycle restrictions.
  if (TERMINAL_TRIP_STATUSES.has(input.tripStatus)) {
    issues.push({
      code: DeliveryAssignmentErrorCode.TerminalTripForbidden,
      severity: 'error',
      ref: input.tripId,
      message: `Trip "${input.tripId}" is in terminal status "${input.tripStatus}"; assignment changes are forbidden.`,
      recoveryGuidance: 'Plan a new trip rather than modifying a closed or cancelled trip.',
    });
  } else if (
    input.operation === 'check_handover_readiness' &&
    !HANDOVER_READY_TRIP_STATUSES.has(input.tripStatus)
  ) {
    issues.push({
      code: DeliveryAssignmentErrorCode.TripStateInvalid,
      severity: 'error',
      ref: input.tripId,
      message: `Trip status "${input.tripStatus}" is not ready for dispatch handover evaluation.`,
      recoveryGuidance: 'Advance trip to "assigned" or "manifested" before evaluating handover readiness.',
    });
  } else if (
    input.operation !== 'check_handover_readiness' &&
    !ASSIGNABLE_TRIP_STATUSES.has(input.tripStatus)
  ) {
    issues.push({
      code: DeliveryAssignmentErrorCode.TripStateInvalid,
      severity: 'error',
      ref: input.tripId,
      message: `Trip status "${input.tripStatus}" does not allow "${input.operation}".`,
      recoveryGuidance: 'Post-dispatch changes require exception/recall governance instead of assignment edits.',
    });
  }

  // 7. Validity period validation.
  const validPeriod =
    isValidIsoUtc(input.validFromUtc) &&
    isValidIsoUtc(input.validUntilUtc) &&
    input.validFromUtc < input.validUntilUtc;
  if (!validPeriod) {
    issues.push({
      code: DeliveryAssignmentErrorCode.InvalidValidityPeriod,
      severity: 'error',
      ref: input.assignmentRefId,
      message: 'Assignment validity period must be valid ISO-8601 UTC with validFromUtc < validUntilUtc.',
      recoveryGuidance: 'Supply verified non-empty UTC start and end timestamps.',
    });
  }

  // 8. Driver identity & eligibility (fail-closed on unavailable directory — NO invented EmployeeId).
  if (input.driver.directoryAvailability !== 'verified_available') {
    issues.push({
      code: DeliveryAssignmentErrorCode.DriverIdentityUnavailable,
      severity: 'error',
      ref: input.driver.driverActorId,
      message: `Driver identity directory is ${input.driver.directoryAvailability} (no canonical P5 EmployeeId exists).`,
      recoveryGuidance: 'Await verified workforce identity directory adapter; never assume driver eligibility.',
    });
  } else if (
    input.driver.employmentStatus !== 'active' ||
    !input.driver.authorizedWarehouseIds.includes(input.warehouseId)
  ) {
    issues.push({
      code: DeliveryAssignmentErrorCode.DriverIneligible,
      severity: 'error',
      ref: input.driver.driverActorId,
      message: `Driver "${input.driver.driverActorId}" is ineligible (status="${input.driver.employmentStatus}", warehouse authorized=${input.driver.authorizedWarehouseIds.includes(input.warehouseId)}).`,
      recoveryGuidance: 'Assign an active driver authorized for the target warehouse.',
    });
  }

  // 9. Vehicle registry & eligibility (fail-closed on unavailable registry).
  if (input.vehicle.registryAvailability !== 'verified_available') {
    issues.push({
      code: DeliveryAssignmentErrorCode.VehicleRegistryUnavailable,
      severity: 'error',
      ref: input.vehicle.vehicleRef.vehicleRefId,
      message: `Vehicle registry is ${input.vehicle.registryAvailability}.`,
      recoveryGuidance: 'Await verified vehicle registry evidence; never assume vehicle capability.',
    });
  } else if (input.vehicle.operationalStatus !== 'active') {
    issues.push({
      code: DeliveryAssignmentErrorCode.VehicleIneligible,
      severity: 'error',
      ref: input.vehicle.vehicleRef.vehicleRefId,
      message: `Vehicle "${input.vehicle.vehicleRef.vehicleRefId}" is ineligible (status="${input.vehicle.operationalStatus}").`,
      recoveryGuidance: 'Select an active operational vehicle.',
    });
  }

  // 10. Driver/vehicle compatibility.
  if (
    input.driver.directoryAvailability === 'verified_available' &&
    input.vehicle.registryAvailability === 'verified_available' &&
    input.vehicle.vehicleClass !== null &&
    !input.driver.qualifiedVehicleClasses.includes(input.vehicle.vehicleClass)
  ) {
    issues.push({
      code: DeliveryAssignmentErrorCode.DriverVehicleIncompatible,
      severity: 'error',
      ref: input.assignmentRefId,
      message: `Driver "${input.driver.driverActorId}" is not qualified for vehicle class "${input.vehicle.vehicleClass}".`,
      recoveryGuidance: 'Assign a driver qualified for this vehicle class or pick a compatible vehicle.',
    });
  }

  // 11. Vehicle capacity vs planned trip load.
  const capacityStatus = evaluateCapacityCompatibility(input, issues);

  // 12. Conflicting active assignments & reassignment history preservation.
  const existingOnTrip = input.currentActiveTripAssignment ?? null;
  if (input.operation === 'propose_assign' && existingOnTrip && existingOnTrip.status === 'active') {
    issues.push({
      code: DeliveryAssignmentErrorCode.AssignmentConflict,
      severity: 'error',
      ref: existingOnTrip.assignmentRefId,
      message: `Trip "${input.tripId}" already has active assignment "${existingOnTrip.assignmentRefId}".`,
      recoveryGuidance: 'Use replace_reassign with supersedesAssignmentRefId and explicit reason.',
    });
  }

  if (input.operation === 'replace_reassign') {
    if (!existingOnTrip || existingOnTrip.status !== 'active') {
      issues.push({
        code: DeliveryAssignmentErrorCode.AssignmentConflict,
        severity: 'error',
        ref: input.assignmentRefId,
        message: 'replace_reassign requires an existing active assignment to supersede.',
        recoveryGuidance: 'Use propose_assign if no active assignment exists on this trip.',
      });
    } else if (input.supersedesAssignmentRefId !== existingOnTrip.assignmentRefId) {
      issues.push({
        code: DeliveryAssignmentErrorCode.HistoryOverwriteForbidden,
        severity: 'error',
        ref: input.assignmentRefId,
        message: 'Reassignment must reference the current active assignment via supersedesAssignmentRefId; silent overwrite is forbidden.',
        recoveryGuidance: 'Set supersedesAssignmentRefId to the existing active assignmentRefId and keep history immutable.',
      });
    }
    if (input.assignmentRefId === existingOnTrip?.assignmentRefId) {
      issues.push({
        code: DeliveryAssignmentErrorCode.HistoryOverwriteForbidden,
        severity: 'error',
        ref: input.assignmentRefId,
        message: 'New reassignment must use a new DriverAssignmentRefId; mutating prior ID is forbidden.',
        recoveryGuidance: 'Generate a fresh assignmentRefId referencing supersedesAssignmentRefId.',
      });
    }
    if (!isNonEmptyText(input.reason)) {
      issues.push({
        code: DeliveryAssignmentErrorCode.ReassignmentReasonRequired,
        severity: 'error',
        ref: input.assignmentRefId,
        message: 'Reassignment requires an explicit non-empty reason.',
        recoveryGuidance: 'Provide auditable reassignment rationale.',
      });
    }
  }

  if (input.operation === 'cancel_revoke' && !isNonEmptyText(input.reason)) {
    issues.push({
      code: DeliveryAssignmentErrorCode.ReassignmentReasonRequired,
      severity: 'error',
      ref: input.assignmentRefId,
      message: 'Assignment cancellation/revocation requires an explicit non-empty reason.',
      recoveryGuidance: 'Provide auditable revocation rationale.',
    });
  }

  const checkOverlap = (other: ExistingAssignmentSnapshot): boolean =>
    other.status === 'active' &&
    other.tripId !== input.tripId &&
    validPeriod &&
    isValidIsoUtc(other.validFromUtc) &&
    isValidIsoUtc(other.validUntilUtc) &&
    intervalsOverlap(input.validFromUtc, input.validUntilUtc, other.validFromUtc, other.validUntilUtc);

  for (const other of input.otherActiveAssignments ?? []) {
    if (other.tenantId !== input.tenantId) {
      issues.push({
        code: DeliveryAssignmentErrorCode.CrossTenantMismatch,
        severity: 'error',
        ref: other.assignmentRefId,
        message: 'Existing assignment comparison record belongs to a different tenant.',
        recoveryGuidance: 'Isolate conflict checks strictly within verified tenantId.',
      });
      continue;
    }
    if (checkOverlap(other)) {
      if (other.driverActorId === input.driver.driverActorId) {
        issues.push({
          code: DeliveryAssignmentErrorCode.AssignmentConflict,
          severity: 'error',
          ref: other.assignmentRefId,
          message: `Driver "${input.driver.driverActorId}" already has overlapping active assignment "${other.assignmentRefId}" on trip "${other.tripId}".`,
          recoveryGuidance: 'Resolve conflicting active driver assignment before assigning.',
        });
      }
      if (other.vehicleRefId === input.vehicle.vehicleRef.vehicleRefId) {
        issues.push({
          code: DeliveryAssignmentErrorCode.AssignmentConflict,
          severity: 'error',
          ref: other.assignmentRefId,
          message: `Vehicle "${input.vehicle.vehicleRef.vehicleRefId}" already has overlapping active assignment "${other.assignmentRefId}" on trip "${other.tripId}".`,
          recoveryGuidance: 'Select an unallocated vehicle or resolve overlapping trip assignment.',
        });
      }
    }
  }

  // 13. Separation of Duties & Approval verification.
  const requiresApproval =
    input.operation === 'replace_reassign' || input.operation === 'cancel_revoke';
  const approval = input.approval;
  if (requiresApproval) {
    if (
      !approval ||
      approval.approvalAuthorityAvailability !== 'verified_available' ||
      approval.status !== 'approved' ||
      !isNonEmptyText(approval.approvalRefId, 128) ||
      approval.approverActorId === null
    ) {
      issues.push({
        code: DeliveryAssignmentErrorCode.ApprovalUnavailableOrInvalid,
        severity: 'error',
        ref: input.assignmentRefId,
        message: `Operation "${input.operation}" requires verified independent approval (status="${approval?.status ?? 'missing'}", authority="${approval?.approvalAuthorityAvailability ?? 'unavailable'}").`,
        recoveryGuidance: 'Await server-verified supervisor approval before applying reassignment/revocation.',
      });
    } else {
      if (approval.approverActorId === input.auth.proposerActorId) {
        issues.push({
          code: DeliveryAssignmentErrorCode.SodViolation,
          severity: 'error',
          ref: approval.approverActorId,
          message: 'SoD violation: assignment proposer cannot self-approve reassignment or revocation.',
          recoveryGuidance: 'Route approval to an independent supervisor actor.',
        });
      }
      if (approval.approverActorId === input.driver.driverActorId) {
        issues.push({
          code: DeliveryAssignmentErrorCode.SodViolation,
          severity: 'error',
          ref: approval.approverActorId,
          message: 'SoD violation: assigned driver cannot approve their own assignment change.',
          recoveryGuidance: 'Route approval to an independent supervisor actor.',
        });
      }
    }
  }

  if (
    input.auth.handoverIssuerActorId &&
    input.auth.handoverIssuerActorId === input.driver.driverActorId
  ) {
    issues.push({
      code: DeliveryAssignmentErrorCode.SodViolation,
      severity: 'error',
      ref: input.auth.handoverIssuerActorId,
      message: 'SoD violation: warehouse handover issuer cannot also be the receiving driver.',
      recoveryGuidance: 'Require distinct warehouse issuer and receiving driver actors.',
    });
  }

  // 14. Build immutable preview record (never persisted or executed).
  const preview: DeliveryAssignment | null =
    input.driver.driverActorKind === ActorKind.AiAgent
      ? null
      : {
          contractVersion: DELIVERY_CONTRACT_VERSION,
          assignmentRefId: input.assignmentRefId,
          tripId: input.tripId,
          tenantId: input.tenantId,
          warehouseId: input.warehouseId,
          vehicleRef: input.vehicle.vehicleRef,
          driverActorId: input.driver.driverActorId,
          driverActorKind: input.driver.driverActorKind,
          custodianRef: input.driver.custodianRef,
          status: input.operation === 'cancel_revoke' ? 'revoked' : 'active',
          version: input.currentVersion + 1,
          validFromUtc: input.validFromUtc,
          validUntilUtc: input.validUntilUtc,
          assignedByActorId: input.auth.proposerActorId,
          reassignmentReason: input.reason ?? null,
          supersedesAssignmentRefId: input.supersedesAssignmentRefId ?? null,
          isLiveHrVerified: false,
        };

  const handoverReady =
    input.operation === 'check_handover_readiness' &&
    capacityStatus === 'within_limit' &&
    input.auth.handoverIssuerActorId != null &&
    input.auth.handoverIssuerActorId !== input.driver.driverActorId &&
    !issues.some((i) => i.severity === 'error');

  if (
    input.operation === 'check_handover_readiness' &&
    input.auth.handoverIssuerActorId == null
  ) {
    issues.push({
      code: DeliveryAssignmentErrorCode.SodViolation,
      severity: 'error',
      ref: input.assignmentRefId,
      message: 'Handover readiness check requires explicit handoverIssuerActorId to verify dual-party SoD.',
      recoveryGuidance: 'Supply verified warehouse issuer ActorId distinct from receiving driver.',
    });
  }

  workflowDiagnostics.push(
    buildDeliveryDiagnostic({
      code: DeliveryEngineErrorCode.AuthorityDependencyUnavailable,
      domain: 'delivery_assignment',
      entityRef: input.assignmentRefId,
      operationId: input.operationId,
      message: 'Pure policy evaluation complete; live server authorization and persistence remain external.',
      recoveryGuidance: 'Re-verify identity, grants, and approvals server-side at execution time.',
    }),
  );

  return buildOutcome(input, issues, workflowDiagnostics, {
    idempotentReplay,
    capacityStatus,
    handoverReady,
    preview,
    preservedHistory,
  });
}

/**
 * Convenience entry point for pre-dispatch assignment handover readiness.
 */
export function evaluateAssignmentHandoverReadiness(
  input: Omit<EvaluateAssignmentInput, 'operation'>,
): AssignmentGovernanceOutcome {
  return evaluateDriverAssignmentGovernance({
    ...input,
    operation: 'check_handover_readiness',
  });
}
