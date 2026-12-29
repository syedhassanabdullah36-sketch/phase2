/**
 * P8.18 — Pure, Fail-Closed Delivery Workforce Access Validators.
 *
 * Deterministic, zero-mutation evaluator enforcing tenant isolation, NO_AI,
 * server-side identity authority, least-privilege permissions, role/phase
 * separation, trip/stop/vehicle scopes, revocation/expiry, delegation rules,
 * and execution-boundary revalidation.
 *
 * Purity Guarantees:
 * - Zero `Date.now`, `new Date`, `Math.random`, `.localeCompare`, `parseFloat`,
 *   `.toFixed`, `process.env`, `localStorage`, `sessionStorage`, `console.log`,
 *   `eval`, `new Function`.
 * - Preserves `DELIVERY_LOCK_SUB_TIER = '5.75'` and `WAREHOUSE_POSTING_DISABLED`.
 * - Deep-import only; `src/shared/index.ts` is intentionally NOT modified.
 */

import { DELIVERY_LOCK_SUB_TIER } from './deliveryContracts.ts';
import {
  DELIVERY_CAPABILITY_REGISTRY,
  DELIVERY_ROLE_RESPONSIBILITIES,
  DELIVERY_WORKFORCE_ACCESS_VERSION,
  DeliveryWorkforceAccessErrorCode,
  FORBIDDEN_CROSS_DOMAIN_CAPABILITIES,
  MAX_WORKFORCE_REASON_LENGTH,
  type DeliveryCapability,
  type DeliveryWorkforceAccessResult,
  type EvaluateDeliveryWorkforceAccessInput,
  type GovernancePhase,
  type WorkforceAccessIssue,
} from './deliveryWorkforceAccessContracts.ts';
import { ActorKind } from './security.ts';

const STRICT_ISO_UTC_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/;

function parseStrictUtcMs(iso: string | null | undefined): number | null {
  if (typeof iso !== 'string' || !STRICT_ISO_UTC_RE.test(iso)) return null;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : null;
}

function makeIssue(
  code: DeliveryWorkforceAccessErrorCode,
  field: string,
  message: string,
  severity: 'error' | 'warning' = 'error',
): WorkforceAccessIssue {
  return Object.freeze({ code, severity, field, message });
}

function finalize(
  allowed: boolean,
  issues: WorkforceAccessIssue[],
  input: EvaluateDeliveryWorkforceAccessInput,
  phase: GovernancePhase | 'forbidden',
  usedDelegationId: string | null,
): DeliveryWorkforceAccessResult {
  const evidence = allowed
    ? Object.freeze({
        evaluationId: input.evaluationId,
        tenantId: input.tenantId,
        actorId: input.actorRef.actorId,
        role: input.actorRef.role,
        requestedCapability: input.requestedCapability,
        governancePhase: phase,
        usedDelegationId,
        evaluatedAtUtc: input.evaluatedAtUtc,
        accessVersion: input.actorRef.accessVersion,
        revalidatedAtExecutionBoundary: input.revalidationAtExecutionBoundary,
        auditEvidenceRef: `audit:wfa:${input.tenantId}:${input.evaluationId}`,
        auditDurablyRecorded: false as const,
      })
    : null;

  return Object.freeze({
    contractVersion: DELIVERY_WORKFORCE_ACCESS_VERSION,
    lockSubTier: DELIVERY_LOCK_SUB_TIER,
    warehousePostingFlag: 'WAREHOUSE_POSTING_DISABLED' as const,
    allowed,
    evidence,
    issues: Object.freeze(issues),
    hasCanonicalP5EmployeeId: false as const,
    isLiveEmployeeDirectoryBacked: false as const,
    isLiveAuthBacked: false as const,
    isPersisted: false as const,
    authorizesP3StockMovement: false as const,
    authorizesP6FinancialPosting: false as const,
    authorizesReceiptRefundOrKhata: false as const,
    enablesWarehousePosting: false as const,
    mutatesP3P5P6P7Authority: false as const,
  });
}

function isTargetWithinScope(
  target: EvaluateDeliveryWorkforceAccessInput['target'],
  scope: EvaluateDeliveryWorkforceAccessInput['grantedScope'],
  visibilityMode: 'assigned_only' | 'warehouse_scoped',
): { ok: boolean; reason: string } {
  if (target.warehouseId !== null && !scope.warehouseIds.includes(target.warehouseId)) {
    return { ok: false, reason: `Warehouse '${target.warehouseId}' is outside granted scope.` };
  }
  if (visibilityMode === 'assigned_only') {
    if (target.tripId !== null && !scope.assignedTripIds.includes(target.tripId)) {
      return { ok: false, reason: `Trip '${target.tripId}' is not assigned to actor.` };
    }
    if (target.stopId !== null && !scope.assignedStopIds.includes(target.stopId)) {
      return { ok: false, reason: `Stop '${target.stopId}' is not assigned to actor.` };
    }
    if (target.vehicleRefId !== null && !scope.assignedVehicleRefIds.includes(target.vehicleRefId)) {
      return { ok: false, reason: `Vehicle '${target.vehicleRefId}' is not assigned to actor.` };
    }
    if (target.assignmentRefId !== null && !scope.assignmentRefIds.includes(target.assignmentRefId)) {
      return { ok: false, reason: `Assignment '${target.assignmentRefId}' is not assigned to actor.` };
    }
  } else {
    if (
      target.tripId !== null &&
      scope.assignedTripIds.length > 0 &&
      !scope.assignedTripIds.includes(target.tripId)
    ) {
      return { ok: false, reason: `Trip '${target.tripId}' is outside granted trip scope.` };
    }
    if (
      target.vehicleRefId !== null &&
      scope.assignedVehicleRefIds.length > 0 &&
      !scope.assignedVehicleRefIds.includes(target.vehicleRefId)
    ) {
      return { ok: false, reason: `Vehicle '${target.vehicleRefId}' is outside granted vehicle scope.` };
    }
  }
  return { ok: true, reason: '' };
}

/**
 * Pure fail-closed evaluator for delivery workforce access and delegation.
 * Never claims live authorization, canonical P5 EmployeeId, or durable audit.
 */
export function evaluateDeliveryWorkforceAccess(
  input: EvaluateDeliveryWorkforceAccessInput,
): DeliveryWorkforceAccessResult {
  const issues: WorkforceAccessIssue[] = [];

  // 1. Cross-domain authority requests are unconditionally forbidden.
  if (FORBIDDEN_CROSS_DOMAIN_CAPABILITIES.has(input.requestedCapability)) {
    issues.push(
      makeIssue(
        DeliveryWorkforceAccessErrorCode.CrossDomainAuthorityForbidden,
        'requestedCapability',
        `Delivery permissions cannot authorize cross-domain action '${input.requestedCapability}'.`,
      ),
    );
    return finalize(false, issues, input, 'forbidden', null);
  }

  const capKey = input.requestedCapability as DeliveryCapability;
  const descriptor = DELIVERY_CAPABILITY_REGISTRY[capKey];
  if (!descriptor) {
    issues.push(
      makeIssue(
        DeliveryWorkforceAccessErrorCode.InvalidInput,
        'requestedCapability',
        `Unknown delivery capability '${String(input.requestedCapability)}'.`,
      ),
    );
    return finalize(false, issues, input, 'forbidden', null);
  }

  // 2. Timestamp check.
  const evaluatedMs = parseStrictUtcMs(input.evaluatedAtUtc);
  if (evaluatedMs === null) {
    issues.push(
      makeIssue(
        DeliveryWorkforceAccessErrorCode.InvalidTimestamp,
        'evaluatedAtUtc',
        'Invalid strict ISO-8601 UTC timestamp for evaluation.',
      ),
    );
    return finalize(false, issues, input, descriptor.phase, null);
  }

  // 3. Server-side auth resolver & tenant context verification.
  if (!input.authResolverAvailable || input.tenantContext.source !== 'auth_token') {
    issues.push(
      makeIssue(
        DeliveryWorkforceAccessErrorCode.AuthUnavailable,
        'authResolverAvailable',
        'Authentication resolver unavailable or tenant context is not verified from auth_token.',
      ),
    );
    return finalize(false, issues, input, descriptor.phase, null);
  }

  // 4. Reject untrusted client identity/role/tenant/approval claims.
  if (input.untrustedClientClaims) {
    const c = input.untrustedClientClaims;
    if (
      c.bypassAuth === true ||
      c.assertedApproved === true ||
      (typeof c.assertedTenantId === 'string' && c.assertedTenantId !== input.tenantId) ||
      (typeof c.assertedActorId === 'string' && c.assertedActorId !== input.principal.actorId) ||
      (typeof c.assertedEmployeeId === 'string' && c.assertedEmployeeId.length > 0) ||
      (Array.isArray(c.assertedRoleIds) && c.assertedRoleIds.length > 0)
    ) {
      issues.push(
        makeIssue(
          DeliveryWorkforceAccessErrorCode.UntrustedClientClaim,
          'untrustedClientClaims',
          'Client-provided identity, tenant, role, employee, or approval claims are rejected.',
        ),
      );
      return finalize(false, issues, input, descriptor.phase, null);
    }
  }

  // 5. NO_AI enforcement across principal, actorRef, and delegation grantor.
  if (
    input.principal.actorKind === ActorKind.AiAgent ||
    input.actorRef.actorKind === ActorKind.AiAgent ||
    (input.delegation && input.delegation.grantorActorKind === ActorKind.AiAgent)
  ) {
    issues.push(
      makeIssue(
        DeliveryWorkforceAccessErrorCode.AiActorForbidden,
        'actorKind',
        'AI actors are permanently forbidden from consequential delivery access or delegation (NO_AI).',
      ),
    );
    return finalize(false, issues, input, descriptor.phase, null);
  }

  // 6. Strict tenant isolation across every envelope and reference.
  if (
    input.tenantContext.tenantId !== input.tenantId ||
    input.principal.tenantId !== input.tenantId ||
    input.actorRef.tenantId !== input.tenantId ||
    input.grantedScope.tenantId !== input.tenantId ||
    input.target.tenantId !== input.tenantId ||
    (input.delegation &&
      (input.delegation.tenantId !== input.tenantId || input.delegation.scope.tenantId !== input.tenantId))
  ) {
    issues.push(
      makeIssue(
        DeliveryWorkforceAccessErrorCode.CrossTenantDenied,
        'tenantId',
        'Cross-tenant access denied across principal, actor, scope, target, or delegation.',
      ),
    );
    return finalize(false, issues, input, descriptor.phase, null);
  }

  // 7. Actor identity match & employee directory availability (no invented P5 EmployeeId).
  if (!input.employeeDirectoryAvailable || input.actorRef.employmentStatus === 'unknown') {
    issues.push(
      makeIssue(
        DeliveryWorkforceAccessErrorCode.EmployeeIdentityUnavailable,
        'employeeDirectoryAvailable',
        'Employee directory is unavailable or actor identity status is unknown (no canonical P5 EmployeeId exists).',
      ),
    );
    return finalize(false, issues, input, descriptor.phase, null);
  }

  if (input.principal.actorId !== input.actorRef.actorId) {
    issues.push(
      makeIssue(
        DeliveryWorkforceAccessErrorCode.UntrustedClientClaim,
        'actorRef.actorId',
        'Principal actorId does not match workforce actorRef actorId.',
      ),
    );
    return finalize(false, issues, input, descriptor.phase, null);
  }

  if (input.actorRef.employmentStatus !== 'active') {
    issues.push(
      makeIssue(
        DeliveryWorkforceAccessErrorCode.ActorInactive,
        'actorRef.employmentStatus',
        `Workforce actor is '${input.actorRef.employmentStatus}' and cannot access delivery operations.`,
      ),
    );
    return finalize(false, issues, input, descriptor.phase, null);
  }

  // 8. Access version check (concurrency / stale permission grant protection).
  if (input.expectedAccessVersion !== input.actorRef.accessVersion) {
    issues.push(
      makeIssue(
        DeliveryWorkforceAccessErrorCode.StaleAccessVersion,
        'expectedAccessVersion',
        `Expected accessVersion ${input.expectedAccessVersion} does not match current version ${input.actorRef.accessVersion}.`,
      ),
    );
    return finalize(false, issues, input, descriptor.phase, null);
  }

  // 9. Revocation & expiry check.
  if (input.actorRef.accessRevokedAtUtc !== null) {
    const revMs = parseStrictUtcMs(input.actorRef.accessRevokedAtUtc);
    if (revMs === null || evaluatedMs >= revMs) {
      issues.push(
        makeIssue(
          DeliveryWorkforceAccessErrorCode.AccessRevoked,
          'actorRef.accessRevokedAtUtc',
          'Workforce access grant has been revoked.',
        ),
      );
      return finalize(false, issues, input, descriptor.phase, null);
    }
  }
  if (input.actorRef.accessExpiresAtUtc !== null) {
    const expMs = parseStrictUtcMs(input.actorRef.accessExpiresAtUtc);
    if (expMs === null || evaluatedMs > expMs) {
      issues.push(
        makeIssue(
          DeliveryWorkforceAccessErrorCode.AccessExpired,
          'actorRef.accessExpiresAtUtc',
          'Workforce access grant has expired.',
        ),
      );
      return finalize(false, issues, input, descriptor.phase, null);
    }
  }

  // 10. Base permission + role alignment/responsibility check vs validated delegation.
  if (!input.principal.roleIds.includes(input.actorRef.role)) {
    issues.push(
      makeIssue(
        DeliveryWorkforceAccessErrorCode.RoleResponsibilityDenied,
        'actorRef.role',
        `Actor role '${input.actorRef.role}' is not granted in server-verified principal.roleIds.`,
      ),
    );
    return finalize(false, issues, input, descriptor.phase, null);
  }
  const roleProfile = DELIVERY_ROLE_RESPONSIBILITIES[input.actorRef.role];
  const hasAllPermissions = descriptor.requiredPermissions.every((perm) =>
    input.principal.permissions.includes(perm),
  );
  const roleAllows = roleProfile.allowedCapabilities.includes(capKey);
  const baseScopeCheck = isTargetWithinScope(input.target, input.grantedScope, roleProfile.visibilityMode);

  if (hasAllPermissions && roleAllows && baseScopeCheck.ok) {
    return finalize(true, issues, input, descriptor.phase, null);
  }

  // If base authorization did not satisfy, evaluate delegation ONLY if explicitly provided.
  if (input.delegation) {
    const del = input.delegation;
    if (del.granteeActorId !== input.actorRef.actorId) {
      issues.push(
        makeIssue(
          DeliveryWorkforceAccessErrorCode.DelegationDenied,
          'delegation.granteeActorId',
          'Delegation does not belong to requesting actor.',
        ),
      );
      return finalize(false, issues, input, descriptor.phase, null);
    }
    if (del.grantorActorId === del.granteeActorId) {
      issues.push(
        makeIssue(
          DeliveryWorkforceAccessErrorCode.DelegationDenied,
          'delegation.grantorActorId',
          'Self-delegation is forbidden.',
        ),
      );
      return finalize(false, issues, input, descriptor.phase, null);
    }
    if (del.status !== 'approved' || del.approvalRefId === null || del.approvalRefId.trim().length === 0) {
      issues.push(
        makeIssue(
          DeliveryWorkforceAccessErrorCode.DelegationDenied,
          'delegation.status',
          `Delegation status '${del.status}' is not an approved temporary access grant.`,
        ),
      );
      return finalize(false, issues, input, descriptor.phase, null);
    }
    if (del.revokedAtUtc !== null) {
      issues.push(
        makeIssue(
          DeliveryWorkforceAccessErrorCode.AccessRevoked,
          'delegation.revokedAtUtc',
          'Delegated access proposal has been revoked.',
        ),
      );
      return finalize(false, issues, input, descriptor.phase, null);
    }
    if (!del.reason || del.reason.trim().length === 0 || del.reason.length > MAX_WORKFORCE_REASON_LENGTH) {
      issues.push(
        makeIssue(
          DeliveryWorkforceAccessErrorCode.DelegationDenied,
          'delegation.reason',
          'Delegation requires a bounded non-empty reason.',
        ),
      );
      return finalize(false, issues, input, descriptor.phase, null);
    }
    const startMs = parseStrictUtcMs(del.startsAtUtc);
    const endMs = parseStrictUtcMs(del.expiresAtUtc);
    if (startMs === null || endMs === null || startMs > endMs) {
      issues.push(
        makeIssue(
          DeliveryWorkforceAccessErrorCode.InvalidTimestamp,
          'delegation',
          'Delegation validity window timestamps are invalid.',
        ),
      );
      return finalize(false, issues, input, descriptor.phase, null);
    }
    if (evaluatedMs < startMs || evaluatedMs > endMs) {
      issues.push(
        makeIssue(
          DeliveryWorkforceAccessErrorCode.AccessExpired,
          'delegation.expiresAtUtc',
          'Delegation window is not active at evaluation timestamp.',
        ),
      );
      return finalize(false, issues, input, descriptor.phase, null);
    }
    if (!descriptor.delegatable) {
      issues.push(
        makeIssue(
          DeliveryWorkforceAccessErrorCode.DelegationDenied,
          'requestedCapability',
          `Capability '${capKey}' is non-delegatable under least-privilege governance.`,
        ),
      );
      return finalize(false, issues, input, descriptor.phase, null);
    }
    if (!del.delegatedCapabilities.includes(capKey) || !del.grantorHeldCapabilities.includes(capKey)) {
      issues.push(
        makeIssue(
          DeliveryWorkforceAccessErrorCode.DelegationDenied,
          'delegation.delegatedCapabilities',
          `Delegation does not validly transfer capability '${capKey}' from grantor.`,
        ),
      );
      return finalize(false, issues, input, descriptor.phase, null);
    }
    const delScopeCheck = isTargetWithinScope(input.target, del.scope, 'assigned_only');
    if (!delScopeCheck.ok) {
      issues.push(
        makeIssue(DeliveryWorkforceAccessErrorCode.ScopeDenied, 'delegation.scope', delScopeCheck.reason),
      );
      return finalize(false, issues, input, descriptor.phase, null);
    }
    return finalize(true, issues, input, descriptor.phase, del.delegationId);
  }

  // Emit exact base denial reason.
  if (!roleAllows) {
    issues.push(
      makeIssue(
        DeliveryWorkforceAccessErrorCode.RoleResponsibilityDenied,
        'actorRef.role',
        `Role '${input.actorRef.role}' does not hold responsibility for '${capKey}' (${descriptor.phase}).`,
      ),
    );
  } else if (!hasAllPermissions) {
    issues.push(
      makeIssue(
        DeliveryWorkforceAccessErrorCode.PermissionDenied,
        'principal.permissions',
        `Missing required permission(s) for capability '${capKey}'.`,
      ),
    );
  } else {
    issues.push(
      makeIssue(
        DeliveryWorkforceAccessErrorCode.ScopeDenied,
        'target',
        baseScopeCheck.reason,
      ),
    );
  }
  return finalize(false, issues, input, descriptor.phase, null);
}

/**
 * Explicit execution-boundary revalidation helper forcing
 * `revalidationAtExecutionBoundary: true`.
 */
export function revalidateAccessAtExecutionBoundary(
  input: Omit<EvaluateDeliveryWorkforceAccessInput, 'revalidationAtExecutionBoundary'>,
): DeliveryWorkforceAccessResult {
  return evaluateDeliveryWorkforceAccess({
    ...input,
    revalidationAtExecutionBoundary: true,
  });
}
