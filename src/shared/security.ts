/**
 * Shared RBAC, tenant-isolation, and AI governance contracts.
 * Compatible placeholder interfaces awaiting reconciliation with original
 * DISTROVA role and tenant schemas.
 */

import { AiAuthorityLevel, DomainId } from './constants.ts';

export type TenantId = string;
export type ActorId = string;
export type PermissionCode = `${DomainId}:${string}`;

export enum ActorKind {
  HumanUser = 'human_user',
  ServiceAccount = 'service_account',
  AiAgent = 'ai_agent',
}

export interface TenantContext {
  readonly tenantId: TenantId;
  readonly isolationMode: 'strict_row_scoped';
  readonly source: 'auth_token' | 'header_unverified';
}

export interface AuthPrincipal {
  readonly actorId: ActorId;
  readonly actorKind: ActorKind;
  readonly tenantId: TenantId;
  readonly roleIds: readonly string[];
  readonly permissions: readonly PermissionCode[];
}

export interface RbacEvaluationRequest {
  readonly principal: AuthPrincipal;
  readonly targetTenantId: TenantId;
  readonly requiredPermission: PermissionCode;
  readonly isStateMutating: boolean;
}

export interface RbacEvaluationResult {
  readonly allowed: boolean;
  readonly reason: string;
}

/**
 * Non-negotiable invariant: AI actors can never hold unrestricted authority
 * over transactional business writes.
 */
export function evaluateGovernanceGuard(request: RbacEvaluationRequest): RbacEvaluationResult {
  if (request.principal.tenantId !== request.targetTenantId) {
    return {
      allowed: false,
      reason: 'Cross-tenant access denied by tenant-isolation policy.',
    };
  }

  if (request.principal.actorKind === ActorKind.AiAgent && request.isStateMutating) {
    return {
      allowed: false,
      reason: `AI actors operate under ${AiAuthorityLevel.AdvisoryOnly} authority and require human approval for business mutations.`,
    };
  }

  if (!request.principal.permissions.includes(request.requiredPermission)) {
    return {
      allowed: false,
      reason: `Missing required permission: ${request.requiredPermission}`,
    };
  }

  return {
    allowed: true,
    reason: 'Authorized within tenant and permission scope.',
  };
}

export interface AiGovernanceConstraint {
  readonly level: AiAuthorityLevel;
  readonly canMutateLedger: false;
  readonly canBypassApproval: false;
  readonly requiresHumanConfirmation: boolean;
}
