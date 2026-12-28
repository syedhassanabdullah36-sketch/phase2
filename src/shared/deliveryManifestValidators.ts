/**
 * P8.09 — Pure Dispatch Manifest, Load Sheet & Custody Handover Validators.
 *
 * Deterministic, fail-closed, zero-mutation governance evaluators enforcing:
 * - Exact BigInt load conservation:     Q_expected === Q_loaded + Q_not_loaded
 * - Exact BigInt handover conservation: Q_loaded   === Q_acknowledged + Q_disputed + Q_unresolved
 * - Immutable versioned manifest amendments & full history preservation
 * - Strict 5-role Separation of Duties (proposer, verifier, approver,
 *   releasingActor, receivingDriver) & NO_AI invariant
 * - Explicit separation between manifest preparation, load verification,
 *   handover proposal validity, driver acknowledgement, and live authorization
 *
 * Preserves `DELIVERY_LOCK_SUB_TIER = '5.75'` and `WAREHOUSE_POSTING_DISABLED`.
 * Deep-import only; `src/shared/index.ts` is intentionally NOT modified.
 */

import {
  DELIVERY_LOCK_SUB_TIER,
  type DeliveryTripStatus,
} from './deliveryContracts.ts';
import {
  DELIVERY_MANIFEST_GOVERNANCE_VERSION,
  DeliveryManifestErrorCode,
  type CustodyHandoverEvaluationOutcome,
  type EvaluateCustodyHandoverInput,
  type EvaluateManifestInput,
  type HandoverEvaluationStatus,
  type ManifestAmendmentHistoryEntry,
  type ManifestAuthContext,
  type ManifestEvaluationOutcome,
  type ManifestGovernanceIssue,
} from './deliveryManifestContracts.ts';
import { type DeliveryWorkflowDiagnostic } from './deliveryWorkflowErrors.ts';
import {
  validateAuthorityBoundariesInvariant,
  type AuthorityBoundaryClaims,
} from './deliveryWorkflowInvariants.ts';
import { MAX_INVENTORY_SCALED_QUANTITY } from './inventory.ts';
import { ActorKind, type ActorId, type TenantId } from './security.ts';

const SHA256_HEX_RE = /^[a-f0-9]{64}$/;
const ISO_UTC_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;

const TERMINAL_TRIP_STATUSES: ReadonlySet<DeliveryTripStatus> = new Set([
  'closed',
  'cancelled_pre_dispatch',
]);

const MANIFEST_EDITABLE_TRIP_STATUSES: ReadonlySet<DeliveryTripStatus> = new Set([
  'planned',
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

function isNonEmptyText(raw: unknown, maxLen = 512): raw is string {
  return typeof raw === 'string' && raw.trim().length > 0 && raw.length <= maxLen;
}

function isValidScaledQty(raw: unknown): raw is bigint {
  return typeof raw === 'bigint' && raw >= 0n && raw <= MAX_INVENTORY_SCALED_QUANTITY;
}

function checkAuthAndClaims(
  tenantId: TenantId,
  proposerActorId: ActorId,
  warehouseId: string,
  auth: ManifestAuthContext,
  entityRef: string,
  issues: ManifestGovernanceIssue[],
): void {
  if (auth.authResolverAvailable !== true) {
    issues.push({
      code: DeliveryManifestErrorCode.AuthUnavailable,
      severity: 'error',
      ref: entityRef,
      message: 'Server-side authorization resolver is unavailable (MW-GAP-10 fail-closed).',
      recoveryGuidance: 'Wire verified resolvePrincipal before executing manifest or handover mutations.',
    });
  }
  if (auth.warehouseAccessVerified === false) {
    issues.push({
      code: DeliveryManifestErrorCode.WarehouseAccessUnavailable,
      severity: 'error',
      ref: warehouseId,
      message: 'WarehouseAccessGrant verification is unavailable or denied (MW-GAP-10).',
      recoveryGuidance: 'Obtain verified warehouse access grant for the target warehouse.',
    });
  }
  if (auth.untrustedClientClaims) {
    const c = auth.untrustedClientClaims;
    if (
      c.bypassAuth === true ||
      c.bypassSod === true ||
      c.assertedApproved === true ||
      (c.assertedTenantId != null && c.assertedTenantId !== tenantId) ||
      (c.assertedActorId != null && c.assertedActorId !== proposerActorId)
    ) {
      issues.push({
        code: DeliveryManifestErrorCode.UntrustedAuthClaim,
        severity: 'error',
        ref: entityRef,
        message: 'Untrusted client role, approval, tenant, actor, or bypass claim rejected.',
        recoveryGuidance: 'Supply server-verified identity and independent approval evidence only.',
      });
    }
  }
}

function checkBoundaryClaims(
  domain: 'dispatch_manifest' | 'custody_handover',
  claims: AuthorityBoundaryClaims | null | undefined,
  entityRef: string,
  operationId: string,
  issues: ManifestGovernanceIssue[],
  workflowDiagnostics: DeliveryWorkflowDiagnostic[],
): void {
  if (!claims) return;
  const diags = validateAuthorityBoundariesInvariant(domain, claims, entityRef, operationId);
  workflowDiagnostics.push(...diags);
  for (const d of diags) {
    issues.push({
      code: DeliveryManifestErrorCode.NonClaimBoundaryBreach,
      severity: 'error',
      ref: entityRef,
      message: d.message,
      recoveryGuidance: d.recoveryGuidance,
    });
  }
}

function checkIdempotencyAndVersion(
  operationId: string,
  requestHashSha256: string,
  expectedVersion: number,
  currentVersion: number,
  entityRef: string,
  priorOperationHashes: ReadonlyMap<string, string> | undefined,
  issues: ManifestGovernanceIssue[],
): boolean {
  let idempotentReplay = false;
  if (!SHA256_HEX_RE.test(requestHashSha256)) {
    issues.push({
      code: DeliveryManifestErrorCode.InvalidDigest,
      severity: 'error',
      ref: operationId,
      message: 'requestHashSha256 must be a lowercase 64-hex SHA-256 digest.',
      recoveryGuidance: 'Compute canonical SHA-256 digest over request payload.',
    });
  } else if (priorOperationHashes?.has(operationId)) {
    const prior = priorOperationHashes.get(operationId)!;
    if (prior === requestHashSha256) {
      idempotentReplay = true;
      issues.push({
        code: DeliveryManifestErrorCode.DuplicateOperation,
        severity: 'error',
        ref: operationId,
        message: 'Duplicate operationId with identical SHA-256 payload digest (idempotent replay).',
        recoveryGuidance: 'Return cached acknowledgement without re-executing operation.',
      });
    } else {
      issues.push({
        code: DeliveryManifestErrorCode.IdempotencyPayloadConflict,
        severity: 'error',
        ref: operationId,
        message: 'operationId reused with a conflicting SHA-256 payload digest.',
        recoveryGuidance: 'Reconcile conflicting payload before submitting a new operationId.',
      });
    }
  }

  if (
    !Number.isSafeInteger(expectedVersion) ||
    !Number.isSafeInteger(currentVersion) ||
    expectedVersion !== currentVersion
  ) {
    issues.push({
      code: DeliveryManifestErrorCode.StaleVersion,
      severity: 'error',
      ref: entityRef,
      message: `Stale expectedVersion (${expectedVersion}) != currentVersion (${currentVersion}).`,
      recoveryGuidance: 'Reload latest manifest/handover version before retrying.',
    });
  }

  return idempotentReplay;
}

// ---------------------------------------------------------------------------
// 1. Manifest & Load-Sheet Evaluator
// ---------------------------------------------------------------------------

export function evaluateManifestAndLoadSheet(
  input: EvaluateManifestInput,
): ManifestEvaluationOutcome {
  const issues: ManifestGovernanceIssue[] = [];
  const workflowDiagnostics: DeliveryWorkflowDiagnostic[] = [];

  checkBoundaryClaims(
    'dispatch_manifest',
    input.requestedAuthorityClaims,
    input.manifestId,
    input.operationId,
    issues,
    workflowDiagnostics,
  );
  checkAuthAndClaims(
    input.tenantId,
    input.actors.proposerActorId,
    input.warehouseId,
    input.auth,
    input.manifestId,
    issues,
  );

  // NO_AI check across all actors.
  if (
    input.actors.proposerActorKind === ActorKind.AiAgent ||
    input.actors.verifierActorKind === ActorKind.AiAgent ||
    input.actors.approverActorKind === ActorKind.AiAgent
  ) {
    issues.push({
      code: DeliveryManifestErrorCode.AiActorForbidden,
      severity: 'error',
      ref: input.manifestId,
      message: 'AI actors are permanently forbidden from preparing, verifying, or approving dispatch manifests.',
      recoveryGuidance: 'Assign authorized human actors to all manifest governance roles.',
    });
  }

  const idempotentReplay = checkIdempotencyAndVersion(
    input.operationId,
    input.requestHashSha256,
    input.expectedVersion,
    input.currentVersion,
    input.manifestId,
    input.priorOperationHashes,
    issues,
  );

  if (!SHA256_HEX_RE.test(input.contentDigestSha256)) {
    issues.push({
      code: DeliveryManifestErrorCode.InvalidDigest,
      severity: 'error',
      ref: input.manifestId,
      message: 'contentDigestSha256 must be a lowercase 64-hex SHA-256 digest.',
      recoveryGuidance: 'Compute canonical manifest SHA-256 content digest.',
    });
  }

  // Tenant, warehouse, and trip state checks.
  if (
    input.loadSheet.tenantId !== input.tenantId ||
    input.loadSheet.manifestId !== input.manifestId ||
    input.loadSheet.tripId !== input.tripId
  ) {
    issues.push({
      code: DeliveryManifestErrorCode.CrossTenantMismatch,
      severity: 'error',
      ref: input.loadSheet.loadSheetId,
      message: 'LoadSheet tenantId, manifestId, or tripId does not match manifest envelope.',
      recoveryGuidance: 'Bind load sheet strictly to the same tenant, trip, and manifest.',
    });
  }
  if (input.loadSheet.warehouseId !== input.warehouseId) {
    issues.push({
      code: DeliveryManifestErrorCode.WarehouseMismatch,
      severity: 'error',
      ref: input.loadSheet.loadSheetId,
      message: 'LoadSheet warehouseId does not match manifest warehouseId.',
      recoveryGuidance: 'Ensure load sheet originates from the trip dispatch warehouse.',
    });
  }

  if (TERMINAL_TRIP_STATUSES.has(input.tripStatus)) {
    issues.push({
      code: DeliveryManifestErrorCode.TerminalTripForbidden,
      severity: 'error',
      ref: input.tripId,
      message: `Trip "${input.tripId}" is terminal ("${input.tripStatus}"); manifest evaluation/edits are forbidden.`,
      recoveryGuidance: 'Plan a new trip instead of modifying a closed or cancelled trip.',
    });
  } else if (!MANIFEST_EDITABLE_TRIP_STATUSES.has(input.tripStatus)) {
    issues.push({
      code: DeliveryManifestErrorCode.TripStateInvalid,
      severity: 'error',
      ref: input.tripId,
      message: `Trip status "${input.tripStatus}" does not allow manifest preparation or amendment.`,
      recoveryGuidance: 'Post-dispatch changes require exception/recall or return workflows.',
    });
  }

  // Assignment & handover-readiness reference check (P8.08).
  if (
    !input.assignmentReadiness ||
    input.assignmentReadiness.tenantId !== input.tenantId ||
    input.assignmentReadiness.tripId !== input.tripId ||
    input.assignmentReadiness.warehouseId !== input.warehouseId ||
    !input.assignmentReadiness.handoverReady
  ) {
    issues.push({
      code: DeliveryManifestErrorCode.AssignmentNotReady,
      severity: 'error',
      ref: input.assignmentReadiness?.assignmentRefId ?? null,
      message: 'Valid tenant-scoped P8.08 assignment handover readiness reference is required.',
      recoveryGuidance: 'Complete P8.08 evaluateAssignmentHandoverReadiness before finalizing manifest.',
    });
  }

  // P7.11 dispatch readiness source evidence.
  if (input.sourceReadinessRefs.length === 0) {
    issues.push({
      code: DeliveryManifestErrorCode.DispatchReadinessMissing,
      severity: 'error',
      ref: input.manifestId,
      message: 'At least one P7.11 DispatchReadinessResult source reference is required.',
      recoveryGuidance: 'Attach authoritative P7.11 packing/staging dispatch readiness evidence.',
    });
  } else {
    for (const ref of input.sourceReadinessRefs) {
      if (ref.tenantId !== input.tenantId) {
        issues.push({
          code: DeliveryManifestErrorCode.CrossTenantMismatch,
          severity: 'error',
          ref: ref.packStagingId,
          message: `P7 readiness ref "${ref.packStagingId}" belongs to a different tenant.`,
          recoveryGuidance: 'Reject cross-tenant warehouse staging references.',
        });
      } else if (ref.result.readinessStatus === 'blocked') {
        issues.push({
          code: DeliveryManifestErrorCode.DispatchReadinessBlocked,
          severity: 'error',
          ref: ref.packStagingId,
          message: `P7 staging "${ref.packStagingId}" readinessStatus is "blocked".`,
          recoveryGuidance: 'Resolve P7 packing/staging blockers before finalizing manifest.',
        });
      }
    }
  }

  // Manifest amendment & immutable history rules.
  const preservedHistory: ManifestAmendmentHistoryEntry[] = [...input.amendmentHistory];
  if (input.previousManifest) {
    const prev = input.previousManifest;
    if (prev.status === 'handed_over') {
      issues.push({
        code: DeliveryManifestErrorCode.AmendmentImmutable,
        severity: 'error',
        ref: prev.manifestId,
        message: 'Post-handover manifest is permanently immutable and cannot be amended.',
        recoveryGuidance: 'Use compensating delivery exception, recall, or return workflows.',
      });
    }
    if (input.manifestId === prev.manifestId || input.supersedesManifestId !== prev.manifestId) {
      issues.push({
        code: DeliveryManifestErrorCode.AmendmentHistoryInvalid,
        severity: 'error',
        ref: input.manifestId,
        message: 'Amendment must use a new manifestId and set supersedesManifestId to previous manifestId.',
        recoveryGuidance: 'Preserve prior manifest version immutably and create a linked superseding version.',
      });
    }
    if (input.manifestVersion !== prev.manifestVersion + 1) {
      issues.push({
        code: DeliveryManifestErrorCode.StaleVersion,
        severity: 'error',
        ref: input.manifestId,
        message: `Amendment manifestVersion (${input.manifestVersion}) must equal previous (${prev.manifestVersion}) + 1.`,
        recoveryGuidance: 'Reload latest manifest version and increment monotonically.',
      });
    }
    if (!isNonEmptyText(input.amendmentReason)) {
      issues.push({
        code: DeliveryManifestErrorCode.AmendmentReasonRequired,
        severity: 'error',
        ref: input.manifestId,
        message: 'Manifest amendment requires an explicit non-empty amendmentReason.',
        recoveryGuidance: 'Provide auditable rationale for amending prior manifest version.',
      });
    }
    if (
      prev.loadSheetStatus === 'verified' &&
      (input.auth.approvalAuthorityAvailable !== true ||
        input.auth.approvalStatus !== 'approved' ||
        !isNonEmptyText(input.auth.approvalRefId, 128) ||
        input.actors.approverActorId === null)
    ) {
      issues.push({
        code: DeliveryManifestErrorCode.ApprovalUnavailableOrInvalid,
        severity: 'error',
        ref: input.manifestId,
        message: 'Amending a previously verified manifest requires verified independent approval.',
        recoveryGuidance: 'Obtain supervisor approval before amending a verified manifest.',
      });
    } else if (
      input.actors.approverActorId &&
      input.actors.approverActorId === input.actors.proposerActorId
    ) {
      issues.push({
        code: DeliveryManifestErrorCode.SodViolation,
        severity: 'error',
        ref: input.actors.approverActorId,
        message: 'SoD violation: manifest proposer cannot self-approve an amendment.',
        recoveryGuidance: 'Route amendment approval to an independent supervisor.',
      });
    }
    if (!preservedHistory.some((h) => h.manifestId === prev.manifestId)) {
      preservedHistory.push({
        manifestId: prev.manifestId,
        manifestVersion: prev.manifestVersion,
        supersedesManifestId: null,
        amendmentReason: 'Prior version preserved by P8.09 amendment guard.',
        amendedByActorId: input.actors.proposerActorId,
        approvedByActorId: input.actors.approverActorId,
        occurredAtUtc: input.createdAtUtc,
      });
    }
  }

  // Load-sheet line checks: duplicate, tenant, unit/batch, exact BigInt conservation.
  const seenLineIds = new Set<string>();
  const seenCompositeKeys = new Set<string>();
  let loadConservationBalanced = true;
  let sawAnyDiscrepancy = false;

  if (input.loadSheet.lines.length === 0) {
    loadConservationBalanced = false;
    issues.push({
      code: DeliveryManifestErrorCode.InvalidQuantity,
      severity: 'error',
      ref: input.loadSheet.loadSheetId,
      message: 'Load sheet must contain at least one line item.',
      recoveryGuidance: 'Populate manifest load-sheet lines from verified P7 staging records.',
    });
  }

  for (const line of input.loadSheet.lines) {
    if (line.tenantId !== input.tenantId) {
      issues.push({
        code: DeliveryManifestErrorCode.CrossTenantMismatch,
        severity: 'error',
        ref: line.manifestLineId,
        message: `Load-sheet line "${line.manifestLineId}" belongs to a different tenant.`,
        recoveryGuidance: 'Reject cross-tenant manifest lines.',
      });
    }
    if (seenLineIds.has(line.manifestLineId)) {
      issues.push({
        code: DeliveryManifestErrorCode.DuplicateLine,
        severity: 'error',
        ref: line.manifestLineId,
        message: `Duplicate manifestLineId "${line.manifestLineId}".`,
        recoveryGuidance: 'Deduplicate manifest line identifiers.',
      });
    }
    seenLineIds.add(line.manifestLineId);

    const compositeKey = `${line.stopId}\u0000${line.salesOrderLineId}\u0000${line.packageId}\u0000${line.productId}\u0000${line.baseUnitId}\u0000${line.batchId ?? '__NO_BATCH__'}`;
    if (seenCompositeKeys.has(compositeKey)) {
      issues.push({
        code: DeliveryManifestErrorCode.DuplicateLine,
        severity: 'error',
        ref: line.manifestLineId,
        message: `Duplicate composite load-sheet line for order line "${line.salesOrderLineId}" / package "${line.packageId}".`,
        recoveryGuidance: 'Merge or remove duplicate SKU/unit/batch allocation lines.',
      });
    }
    seenCompositeKeys.add(compositeKey);

    if (
      (line.expectedBaseUnitId !== undefined && line.expectedBaseUnitId !== line.baseUnitId) ||
      (line.expectedBatchId !== undefined && line.expectedBatchId !== line.batchId)
    ) {
      issues.push({
        code: DeliveryManifestErrorCode.UnitOrBatchMismatch,
        severity: 'error',
        ref: line.manifestLineId,
        message: `Unit or batch mismatch on load-sheet line "${line.manifestLineId}".`,
        recoveryGuidance: 'Reconcile physical unit/batch with P7 staging source before verifying.',
      });
    }

    if (
      !isValidScaledQty(line.expectedQty) ||
      !isValidScaledQty(line.loadedQty) ||
      !isValidScaledQty(line.notLoadedQty) ||
      line.expectedQty === 0n
    ) {
      loadConservationBalanced = false;
      issues.push({
        code: DeliveryManifestErrorCode.InvalidQuantity,
        severity: 'error',
        ref: line.manifestLineId,
        message: `Invalid or non-BigInt scaled quantities on line "${line.manifestLineId}".`,
        recoveryGuidance: 'Supply non-negative in-range BigInt ScaledQuantity values (expectedQty > 0n).',
      });
      continue;
    }

    // Strict conservation law: Q_expected === Q_loaded + Q_not_loaded
    if (line.loadedQty + line.notLoadedQty !== line.expectedQty) {
      loadConservationBalanced = false;
      issues.push({
        code: DeliveryManifestErrorCode.LoadConservationViolation,
        severity: 'error',
        ref: line.manifestLineId,
        message: `Conservation breach on "${line.manifestLineId}": expected (${line.expectedQty}) != loaded (${line.loadedQty}) + notLoaded (${line.notLoadedQty}).`,
        recoveryGuidance: 'Ensure Q_expected === Q_loaded + Q_not_loaded in exact BigInt units.',
      });
    }

    if (line.notLoadedQty > 0n) {
      sawAnyDiscrepancy = true;
      if (!isNonEmptyText(line.discrepancyRef, 128)) {
        issues.push({
          code: DeliveryManifestErrorCode.LoadDiscrepancyUnexplained,
          severity: 'error',
          ref: line.manifestLineId,
          message: `Unloaded quantity (${line.notLoadedQty}) on line "${line.manifestLineId}" requires discrepancyRef.`,
          recoveryGuidance: 'Record explicit discrepancyRef for every unloaded quantity.',
        });
      }
    }
  }

  // Load verification coherence & SoD.
  if (input.loadSheet.status === 'verified') {
    if (sawAnyDiscrepancy) {
      issues.push({
        code: DeliveryManifestErrorCode.LoadVerificationContradictory,
        severity: 'error',
        ref: input.loadSheet.loadSheetId,
        message: 'Load sheet cannot be marked "verified" while unloaded discrepancies exist.',
        recoveryGuidance: 'Set status to "discrepancy_flagged" or amend manifest to match verified load.',
      });
    }
    if (
      !input.loadSheet.verifiedByActorId ||
      !input.loadSheet.verifiedAtUtc ||
      !ISO_UTC_RE.test(input.loadSheet.verifiedAtUtc)
    ) {
      issues.push({
        code: DeliveryManifestErrorCode.LoadVerificationRequired,
        severity: 'error',
        ref: input.loadSheet.loadSheetId,
        message: 'Verified load sheet requires verifiedByActorId and valid ISO-8601 UTC verifiedAtUtc.',
        recoveryGuidance: 'Complete independent physical load verification before setting status="verified".',
      });
    }
    if (
      input.loadSheet.verifiedByActorId &&
      input.loadSheet.verifiedByActorId === input.loadSheet.preparedByActorId
    ) {
      issues.push({
        code: DeliveryManifestErrorCode.SodViolation,
        severity: 'error',
        ref: input.loadSheet.verifiedByActorId,
        message: 'SoD violation: load-sheet preparer cannot self-verify the load sheet.',
        recoveryGuidance: 'Assign an independent verifier actor.',
      });
    }
  }

  const allowed = !issues.some((i) => i.severity === 'error');
  const stage: ManifestEvaluationOutcome['stage'] = !allowed
    ? 'blocked'
    : input.loadSheet.status === 'verified'
      ? 'load_verified'
      : 'manifest_prepared';

  return deepFreeze({
    governanceVersion: DELIVERY_MANIFEST_GOVERNANCE_VERSION,
    lockSubTier: DELIVERY_LOCK_SUB_TIER,
    allowed,
    idempotentReplay,
    stage,
    nextVersion: allowed ? input.currentVersion + 1 : null,
    loadConservationBalanced,
    preservedHistory,
    issues,
    workflowDiagnostics,
    manifestPreparedImpliesLoadVerified: false,
    loadVerifiedImpliesCustodyTransferred: false,
    handoverProposalImpliesAuthorizedHandover: false,
    acknowledgementImpliesLiveAuthVerified: false,
    executesCustodyTransfer: false,
    executesDispatch: false,
    modifiesStockLedger: false,
    mutatesReservations: false,
    enablesWarehousePosting: false,
    hasCanonicalP5EmployeeId: false,
    isLiveAuthorization: false,
    isPersisted: false,
  });
}

// ---------------------------------------------------------------------------
// 2. Custody Handover Evaluator
// ---------------------------------------------------------------------------

export function evaluateCustodyHandoverGovernance(
  input: EvaluateCustodyHandoverInput,
): CustodyHandoverEvaluationOutcome {
  const issues: ManifestGovernanceIssue[] = [];
  const workflowDiagnostics: DeliveryWorkflowDiagnostic[] = [];

  checkBoundaryClaims(
    'custody_handover',
    input.requestedAuthorityClaims,
    input.handoverRefId,
    input.operationId,
    issues,
    workflowDiagnostics,
  );
  checkAuthAndClaims(
    input.tenantId,
    input.actors.proposerActorId,
    input.warehouseId,
    input.auth,
    input.handoverRefId,
    issues,
  );

  // NO_AI across all 5 custody roles.
  if (
    input.actors.proposerActorKind === ActorKind.AiAgent ||
    input.actors.verifierActorKind === ActorKind.AiAgent ||
    input.actors.approverActorKind === ActorKind.AiAgent ||
    input.actors.releasingActorKind === ActorKind.AiAgent ||
    input.actors.receivingDriverActorKind === ActorKind.AiAgent
  ) {
    issues.push({
      code: DeliveryManifestErrorCode.AiActorForbidden,
      severity: 'error',
      ref: input.handoverRefId,
      message: 'AI actors are permanently forbidden from participating in custody handover governance.',
      recoveryGuidance: 'Use authorized human actors for all custody handover roles.',
    });
  }

  const idempotentReplay = checkIdempotencyAndVersion(
    input.operationId,
    input.requestHashSha256,
    input.expectedVersion,
    input.currentVersion,
    input.handoverRefId,
    input.priorOperationHashes,
    issues,
  );

  if (!SHA256_HEX_RE.test(input.manifestDigestSha256)) {
    issues.push({
      code: DeliveryManifestErrorCode.InvalidDigest,
      severity: 'error',
      ref: input.manifestId,
      message: 'manifestDigestSha256 must be a lowercase 64-hex SHA-256 digest.',
      recoveryGuidance: 'Bind handover strictly to the verified manifest SHA-256 digest.',
    });
  }

  // Trip & manifest prerequisites.
  if (TERMINAL_TRIP_STATUSES.has(input.tripStatus)) {
    issues.push({
      code: DeliveryManifestErrorCode.TerminalTripForbidden,
      severity: 'error',
      ref: input.tripId,
      message: `Trip "${input.tripId}" is terminal ("${input.tripStatus}"); custody handover is forbidden.`,
      recoveryGuidance: 'Create a new trip instead of handing over a closed/cancelled trip.',
    });
  } else if (input.tripStatus !== 'manifested') {
    issues.push({
      code: DeliveryManifestErrorCode.TripStateInvalid,
      severity: 'error',
      ref: input.tripId,
      message: `Trip must be in "manifested" state for handover (current: "${input.tripStatus}").`,
      recoveryGuidance: 'Finalize manifest before proposing custody handover.',
    });
  }

  if (input.manifestStatus !== 'ready_for_handover') {
    issues.push({
      code: DeliveryManifestErrorCode.LoadVerificationRequired,
      severity: 'error',
      ref: input.manifestId,
      message: `Manifest must be "ready_for_handover" (current: "${input.manifestStatus}").`,
      recoveryGuidance: 'Complete P7.11 readiness and manifest verification before handover.',
    });
  }

  if (input.loadSheetStatus !== 'verified') {
    issues.push({
      code: DeliveryManifestErrorCode.LoadVerificationRequired,
      severity: 'error',
      ref: input.manifestId,
      message: `Load sheet must be "verified" before custody handover (current: "${input.loadSheetStatus}").`,
      recoveryGuidance: 'Resolve load-sheet discrepancies and verify load first.',
    });
  }

  // Assignment readiness & vehicle != custodian.
  if (
    !input.assignmentReadiness ||
    input.assignmentReadiness.tenantId !== input.tenantId ||
    input.assignmentReadiness.tripId !== input.tripId ||
    input.assignmentReadiness.warehouseId !== input.warehouseId ||
    !input.assignmentReadiness.handoverReady ||
    input.assignmentReadiness.driverActorId !== input.actors.receivingDriverActorId ||
    input.assignmentReadiness.vehicleRefId !== input.vehicleRefId
  ) {
    issues.push({
      code: DeliveryManifestErrorCode.AssignmentNotReady,
      severity: 'error',
      ref: input.assignmentReadiness?.assignmentRefId ?? null,
      message: 'Handover requires matching tenant-scoped P8.08 handoverReady assignment for the receiving driver and vehicle.',
      recoveryGuidance: 'Re-evaluate P8.08 assignment handover readiness for current driver/vehicle.',
    });
  }

  if (
    input.fromCustodianRefId === (input.vehicleRefId as unknown as string) ||
    input.toCustodianRefId === (input.vehicleRefId as unknown as string) ||
    input.actors.receivingDriverActorId === (input.vehicleRefId as unknown as string)
  ) {
    issues.push({
      code: DeliveryManifestErrorCode.VehicleAsCustodian,
      severity: 'error',
      ref: input.vehicleRefId,
      message: 'Vehicle cannot serve as custodian or receiving driver.',
      recoveryGuidance: 'Provide distinct human custodians and VehicleRefId.',
    });
  }

  // Strict 5-role SoD checks.
  if (input.actors.releasingActorId === input.actors.receivingDriverActorId) {
    issues.push({
      code: DeliveryManifestErrorCode.SodViolation,
      severity: 'error',
      ref: input.actors.releasingActorId,
      message: 'SoD violation: releasing warehouse actor cannot also be the receiving driver.',
      recoveryGuidance: 'Require distinct releasing warehouse actor and receiving driver.',
    });
  }
  if (
    input.actors.approverActorId !== null &&
    (input.actors.approverActorId === input.actors.proposerActorId ||
      input.actors.approverActorId === input.actors.receivingDriverActorId)
  ) {
    issues.push({
      code: DeliveryManifestErrorCode.SodViolation,
      severity: 'error',
      ref: input.actors.approverActorId,
      message: 'SoD violation: approver must differ from proposer and receiving driver.',
      recoveryGuidance: 'Assign an independent supervisor approver.',
    });
  }
  if (
    input.actors.verifierActorId !== null &&
    input.actors.verifierActorId === input.actors.receivingDriverActorId
  ) {
    issues.push({
      code: DeliveryManifestErrorCode.SodViolation,
      severity: 'error',
      ref: input.actors.verifierActorId,
      message: 'SoD violation: load-sheet verifier cannot be the receiving driver.',
      recoveryGuidance: 'Keep load verification independent from receiving driver.',
    });
  }

  // Acknowledgement vs requestedOutcome consistency.
  if (input.requestedOutcome === 'accepted') {
    if (input.driverAcknowledgementStatus !== 'acknowledged') {
      issues.push({
        code: DeliveryManifestErrorCode.AcknowledgementConflict,
        severity: 'error',
        ref: input.handoverRefId,
        message: `Accepted handover conflicts with driverAcknowledgementStatus="${input.driverAcknowledgementStatus}".`,
        recoveryGuidance: 'Record explicit driver acknowledgement before proposing accepted handover.',
      });
    }
    if (!isNonEmptyText(input.acceptanceEvidenceRef, 128)) {
      issues.push({
        code: DeliveryManifestErrorCode.HandoverEvidenceMissing,
        severity: 'error',
        ref: input.handoverRefId,
        message: 'Accepted handover requires non-empty acceptanceEvidenceRef.',
        recoveryGuidance: 'Attach signed/captured physical handover acceptance reference.',
      });
    }
  } else if (
    (input.requestedOutcome === 'rejected' ||
      input.requestedOutcome === 'partial_exception' ||
      input.requestedOutcome === 'ambiguous_pending_reconciliation') &&
    !isNonEmptyText(input.exceptionReason)
  ) {
    issues.push({
      code: DeliveryManifestErrorCode.HandoverEvidenceMissing,
      severity: 'error',
      ref: input.handoverRefId,
      message: `Handover outcome "${input.requestedOutcome}" requires explicit exceptionReason.`,
      recoveryGuidance: 'Provide auditable reason for rejected, disputed, or interrupted handover.',
    });
  }

  if (
    input.requestedOutcome === 'partial_exception' &&
    (input.auth.approvalAuthorityAvailable !== true ||
      input.auth.approvalStatus !== 'approved' ||
      !isNonEmptyText(input.auth.approvalRefId, 128) ||
      input.actors.approverActorId === null)
  ) {
    issues.push({
      code: DeliveryManifestErrorCode.ApprovalUnavailableOrInvalid,
      severity: 'error',
      ref: input.handoverRefId,
      message: 'Partial/disputed handover requires verified independent supervisor approval.',
      recoveryGuidance: 'Obtain independent approval for partial_exception handover.',
    });
  }

  // Strict BigInt handover conservation law: Q_loaded === Q_acknowledged + Q_disputed + Q_unresolved
  const seenLines = new Set<string>();
  let handoverConservationBalanced = true;
  let sawDisputedOrUnresolved = false;

  if (input.lines.length === 0) {
    handoverConservationBalanced = false;
    issues.push({
      code: DeliveryManifestErrorCode.InvalidQuantity,
      severity: 'error',
      ref: input.handoverRefId,
      message: 'Handover evaluation requires at least one manifest line.',
      recoveryGuidance: 'Include all verified manifest lines in custody handover accounting.',
    });
  }

  for (const line of input.lines) {
    if (line.tenantId !== input.tenantId) {
      issues.push({
        code: DeliveryManifestErrorCode.CrossTenantMismatch,
        severity: 'error',
        ref: line.manifestLineId,
        message: `Handover line "${line.manifestLineId}" belongs to a different tenant.`,
        recoveryGuidance: 'Reject cross-tenant handover lines.',
      });
    }
    if (seenLines.has(line.manifestLineId)) {
      issues.push({
        code: DeliveryManifestErrorCode.DuplicateLine,
        severity: 'error',
        ref: line.manifestLineId,
        message: `Duplicate handover manifestLineId "${line.manifestLineId}".`,
        recoveryGuidance: 'Account for each manifest line exactly once.',
      });
    }
    seenLines.add(line.manifestLineId);

    if (
      !isValidScaledQty(line.loadedQty) ||
      !isValidScaledQty(line.acknowledgedQty) ||
      !isValidScaledQty(line.disputedQty) ||
      !isValidScaledQty(line.unresolvedQty)
    ) {
      handoverConservationBalanced = false;
      issues.push({
        code: DeliveryManifestErrorCode.InvalidQuantity,
        severity: 'error',
        ref: line.manifestLineId,
        message: `Invalid or non-BigInt scaled quantities on handover line "${line.manifestLineId}".`,
        recoveryGuidance: 'Supply non-negative in-range BigInt ScaledQuantity values.',
      });
      continue;
    }

    if (line.acknowledgedQty + line.disputedQty + line.unresolvedQty !== line.loadedQty) {
      handoverConservationBalanced = false;
      issues.push({
        code: DeliveryManifestErrorCode.HandoverConservationViolation,
        severity: 'error',
        ref: line.manifestLineId,
        message: `Handover conservation breach on "${line.manifestLineId}": loaded (${line.loadedQty}) != ack (${line.acknowledgedQty}) + disputed (${line.disputedQty}) + unresolved (${line.unresolvedQty}).`,
        recoveryGuidance: 'Ensure Q_loaded === Q_acknowledged + Q_disputed + Q_unresolved in exact BigInt units.',
      });
    }

    if (line.disputedQty > 0n || line.unresolvedQty > 0n) {
      sawDisputedOrUnresolved = true;
      if (!isNonEmptyText(line.discrepancyRef, 128)) {
        issues.push({
          code: DeliveryManifestErrorCode.LoadDiscrepancyUnexplained,
          severity: 'error',
          ref: line.manifestLineId,
          message: `Disputed/unresolved quantity on "${line.manifestLineId}" requires discrepancyRef.`,
          recoveryGuidance: 'Attach explicit discrepancyRef; never silently treat discrepancy as acknowledged.',
        });
      }
    }
  }

  if (input.requestedOutcome === 'accepted' && sawDisputedOrUnresolved) {
    issues.push({
      code: DeliveryManifestErrorCode.AcknowledgementConflict,
      severity: 'error',
      ref: input.handoverRefId,
      message: 'Cannot classify handover as "accepted" while disputed or unresolved quantities remain.',
      recoveryGuidance: 'Use "partial_exception" or "rejected" and preserve discrepancy evidence.',
    });
  }

  const allowed = !issues.some((i) => i.severity === 'error');
  let evaluationStatus: HandoverEvaluationStatus = 'blocked';
  if (allowed) {
    if (input.requestedOutcome === 'accepted') evaluationStatus = 'handover_proposal_valid';
    else if (input.requestedOutcome === 'rejected') evaluationStatus = 'rejected';
    else if (input.requestedOutcome === 'partial_exception') evaluationStatus = 'disputed';
    else evaluationStatus = 'interrupted_pending_reconciliation';
  }

  return deepFreeze({
    governanceVersion: DELIVERY_MANIFEST_GOVERNANCE_VERSION,
    lockSubTier: DELIVERY_LOCK_SUB_TIER,
    allowed,
    idempotentReplay,
    evaluationStatus,
    nextVersion: allowed ? input.currentVersion + 1 : null,
    handoverConservationBalanced,
    requiresServerSideAuthorization: true,
    issues,
    workflowDiagnostics,
    manifestPreparedImpliesLoadVerified: false,
    loadVerifiedImpliesCustodyTransferred: false,
    handoverProposalImpliesAuthorizedHandover: false,
    acknowledgementImpliesLiveAuthVerified: false,
    executesCustodyTransfer: false,
    executesDispatch: false,
    modifiesStockLedger: false,
    mutatesReservations: false,
    enablesWarehousePosting: false,
    hasCanonicalP5EmployeeId: false,
    isLiveAuthorization: false,
    isPersisted: false,
  });
}
