/**
 * DISTROVA — P6.18: Salesman Workflow, RBAC, Approvals & Exception Management
 *
 * Schema Version: `p6.18.v1`
 * Integrity Algorithm: `canonical-json-fnv1a64x2`
 *
 * STRICT SECURITY & SCOPE BOUNDARIES:
 * - Server-enforced, deny-by-default authorization using verified `AuthPrincipal`
 *   and `TenantContext` (`source === 'auth_token'`, `isolationMode === 'strict_row_scoped'`).
 * - Client-supplied role, actor, tenant, or permission claims are NEVER trusted.
 * - Unconditional `NO_AI` (`AiAuthorityLevel.None` on `DomainId.CoreDistribution`):
 *   AI actors are forbidden from approvals, mutations, exception closure, and
 *   workflow execution.
 * - Reuses P5 `validatePartyApprovalEvidence`, P6.02 `SALES_PROVISIONAL_PERMISSIONS`,
 *   `P6_OWNER_DECISION_REGISTER`, `SalesApprovalSubjectType`, `SalesApprovalEvidenceRef`,
 *   `evaluateGovernanceGuard`, and P6.07 `TransactionalUnitOfWork` canonical locks.
 * - Pure deterministic core with caller-supplied ISO timestamps (no implicit system clock,
 *   no pseudo-randomness, no locale-dependent collation, no runtime storage globals).
 * - Does NOT claim production authentication, ratified RBAC (`P6-OD-09`), live PostgreSQL
 *   ACID guarantees (`RC-DB-01`), durable idempotency (`RC-IDEM-01`), or persisted audit logs.
 * - Does NOT execute direct financial, invoice, tax, credit-ledger, payment, or stock mutations.
 */

import { AiAuthorityLevel, DomainId, QUANTITY_SCALE } from '../../src/shared/constants.ts';
import { SUPPORTED_COST_CURRENCY } from '../../src/shared/costEvidenceContracts.ts';
import { validatePartyApprovalEvidence } from '../../src/shared/partyIdentityValidators.ts';
import {
  P6_OWNER_DECISION_REGISTER,
  SALES_PROVISIONAL_PERMISSIONS,
  type P6OwnerDecisionId,
  type SalesApprovalEvidenceRef,
  type SalesApprovalSubjectType,
  type SalesOrderId,
  type SalesOrderStatus,
} from '../../src/shared/salesOrderContracts.ts';
import {
  ActorKind,
  evaluateGovernanceGuard,
  type ActorId,
  type AuthPrincipal,
  type PermissionCode,
  type TenantContext,
  type TenantId,
} from '../../src/shared/security.ts';
import {
  TransactionalUnitOfWork,
  createCanonicalLockKey,
  sortAndDedupeCanonicalLocks,
  type CanonicalLockKey,
  type TxHandle,
  type UnitOfWorkAtomicityClaim,
  type UnitOfWorkDriverKind,
} from '../db/unitOfWork.ts';

// ---------------------------------------------------------------------------
// 1. Constants, Roles, Permissions & Non-Claims
// ---------------------------------------------------------------------------

export const SALESMAN_WORKFLOW_VERSION = 'p6.18.v1' as const;
export const SALESMAN_WORKFLOW_INTEGRITY_ALG = 'canonical-json-fnv1a64x2' as const;
export const WORKFLOW_QUANTITY_SCALE = QUANTITY_SCALE;
export const WORKFLOW_CURRENCY = SUPPORTED_COST_CURRENCY;

const SAFE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const ISO_UTC_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;
const MAX_TEXT_LENGTH = 512;
const MAX_LIST_SIZE = 200;

export const SALESMAN_WORKFLOW_NON_CLAIMS = Object.freeze({
  moduleVersion: SALESMAN_WORKFLOW_VERSION,
  rolePermissionMatrixVerified: false as const,
  ownerRatificationRequired: 'P6-OD-09' as P6OwnerDecisionId,
  isProductionReady: false as const,
  isAuthProductionVerified: false as const,
  isAuditPersisted: false as const,
  realPostgresVerified: false as const,
  directFinancialMutation: false as const,
  directInventoryMutation: false as const,
  aiAuthorityLevel: AiAuthorityLevel.None,
  preservedBlockers: Object.freeze([
    'RC-DB-01',
    'RC-IDEM-01',
    'P2.4',
    'NO_PERSISTED_AUDIT_SINK',
    'ROLE_PERMISSION_MATRIX_UNVERIFIED',
    'P6-OD-01',
    'P6-OD-02',
    'P6-OD-03',
    'P6-OD-04',
    'P6-OD-05',
    'P6-OD-06',
    'P6-OD-07',
    'P6-OD-08',
    'P6-OD-09',
    'P6-OD-10',
    'NO_GIT_REPO',
  ] as const),
});

export type WorkflowRole = 'distributor_owner' | 'manager' | 'salesman' | 'delivery_person';

const WORKFLOW_ROLE_SET: Readonly<Record<WorkflowRole, true>> = Object.freeze({
  distributor_owner: true,
  manager: true,
  salesman: true,
  delivery_person: true,
});

/**
 * Additional P6.18 workflow/exception permissions layered onto P6.02
 * `SALES_PROVISIONAL_PERMISSIONS` without modifying P6.02.
 */
export const SALESMAN_WORKFLOW_PERMISSIONS = Object.freeze({
  ...SALES_PROVISIONAL_PERMISSIONS,
  TERRITORY_ASSIGN: `${DomainId.CoreDistribution}:sales:territory_assign` as PermissionCode,
  ORDER_REASSIGN: `${DomainId.CoreDistribution}:sales:order_reassign` as PermissionCode,
  CUSTOMER_CREDIT_HOLD: `${DomainId.CoreDistribution}:credit:customer_hold` as PermissionCode,
  EXCEPTION_OPEN: `${DomainId.CoreDistribution}:exceptions:open` as PermissionCode,
  EXCEPTION_ASSIGN: `${DomainId.CoreDistribution}:exceptions:assign` as PermissionCode,
  EXCEPTION_REVIEW: `${DomainId.CoreDistribution}:exceptions:review` as PermissionCode,
  EXCEPTION_RESOLVE: `${DomainId.CoreDistribution}:exceptions:resolve` as PermissionCode,
  EXCEPTION_REJECT: `${DomainId.CoreDistribution}:exceptions:reject` as PermissionCode,
  EXCEPTION_ESCALATE: `${DomainId.CoreDistribution}:exceptions:escalate` as PermissionCode,
  OWNER_POLICY_RATIFY: `${DomainId.CoreDistribution}:governance:owner_policy_ratify` as PermissionCode,
  APPROVAL_DECIDE: `${DomainId.CoreDistribution}:governance:approval_decide` as PermissionCode,
} as const);

export const OWNER_ONLY_PERMISSIONS: ReadonlySet<PermissionCode> = new Set([
  SALESMAN_WORKFLOW_PERMISSIONS.OWNER_POLICY_RATIFY,
  SALESMAN_WORKFLOW_PERMISSIONS.CREDIT_OVERRIDE_APPROVE,
  SALESMAN_WORKFLOW_PERMISSIONS.INVOICE_FINALIZE,
]);

export const DIRECT_MUTATION_ACTIONS: ReadonlySet<string> = new Set([
  'direct_stock_adjust',
  'direct_stock_deduct',
  'direct_invoice_issue',
  'direct_tax_mutate',
  'direct_credit_ledger_write',
  'direct_payment_post',
  'direct_payment_reverse',
]);

export interface RolePermissionMatrixEntry {
  readonly role: WorkflowRole;
  readonly provisional: true;
  readonly ownerRatificationRequired: 'P6-OD-09';
  readonly allowedPermissions: readonly PermissionCode[];
}

/**
 * Explicit, deny-by-default provisional role permission matrix.
 * All entries require owner ratification under `P6-OD-09`.
 */
export const ROLE_PERMISSION_MATRIX: Readonly<Record<WorkflowRole, RolePermissionMatrixEntry>> =
  Object.freeze({
    distributor_owner: Object.freeze({
      role: 'distributor_owner',
      provisional: true,
      ownerRatificationRequired: 'P6-OD-09',
      allowedPermissions: Object.freeze([
        SALESMAN_WORKFLOW_PERMISSIONS.ORDER_READ,
        SALESMAN_WORKFLOW_PERMISSIONS.ORDER_BOOK,
        SALESMAN_WORKFLOW_PERMISSIONS.ORDER_CONFIRM,
        SALESMAN_WORKFLOW_PERMISSIONS.ORDER_CANCEL,
        SALESMAN_WORKFLOW_PERMISSIONS.ORDER_REASSIGN,
        SALESMAN_WORKFLOW_PERMISSIONS.TERRITORY_ASSIGN,
        SALESMAN_WORKFLOW_PERMISSIONS.PRICE_OVERRIDE_REQUEST,
        SALESMAN_WORKFLOW_PERMISSIONS.PRICE_OVERRIDE_APPROVE,
        SALESMAN_WORKFLOW_PERMISSIONS.DISCOUNT_APPROVE,
        SALESMAN_WORKFLOW_PERMISSIONS.CREDIT_EXPOSURE_READ,
        SALESMAN_WORKFLOW_PERMISSIONS.CREDIT_OVERRIDE_APPROVE,
        SALESMAN_WORKFLOW_PERMISSIONS.CUSTOMER_CREDIT_HOLD,
        SALESMAN_WORKFLOW_PERMISSIONS.DISPATCH_EXECUTE,
        SALESMAN_WORKFLOW_PERMISSIONS.INVOICE_READ,
        SALESMAN_WORKFLOW_PERMISSIONS.INVOICE_FINALIZE,
        SALESMAN_WORKFLOW_PERMISSIONS.PAYMENT_READ,
        SALESMAN_WORKFLOW_PERMISSIONS.RETURN_REQUEST,
        SALESMAN_WORKFLOW_PERMISSIONS.RETURN_APPROVE,
        SALESMAN_WORKFLOW_PERMISSIONS.CREDIT_NOTE_APPROVE,
        SALESMAN_WORKFLOW_PERMISSIONS.LEDGER_READ,
        SALESMAN_WORKFLOW_PERMISSIONS.EXCEPTION_OPEN,
        SALESMAN_WORKFLOW_PERMISSIONS.EXCEPTION_ASSIGN,
        SALESMAN_WORKFLOW_PERMISSIONS.EXCEPTION_REVIEW,
        SALESMAN_WORKFLOW_PERMISSIONS.EXCEPTION_RESOLVE,
        SALESMAN_WORKFLOW_PERMISSIONS.EXCEPTION_REJECT,
        SALESMAN_WORKFLOW_PERMISSIONS.EXCEPTION_ESCALATE,
        SALESMAN_WORKFLOW_PERMISSIONS.APPROVAL_DECIDE,
        SALESMAN_WORKFLOW_PERMISSIONS.OWNER_POLICY_RATIFY,
      ]),
    }),
    manager: Object.freeze({
      role: 'manager',
      provisional: true,
      ownerRatificationRequired: 'P6-OD-09',
      allowedPermissions: Object.freeze([
        SALESMAN_WORKFLOW_PERMISSIONS.ORDER_READ,
        SALESMAN_WORKFLOW_PERMISSIONS.ORDER_CONFIRM,
        SALESMAN_WORKFLOW_PERMISSIONS.ORDER_CANCEL,
        SALESMAN_WORKFLOW_PERMISSIONS.ORDER_REASSIGN,
        SALESMAN_WORKFLOW_PERMISSIONS.TERRITORY_ASSIGN,
        SALESMAN_WORKFLOW_PERMISSIONS.PRICE_OVERRIDE_APPROVE,
        SALESMAN_WORKFLOW_PERMISSIONS.DISCOUNT_APPROVE,
        SALESMAN_WORKFLOW_PERMISSIONS.CREDIT_EXPOSURE_READ,
        SALESMAN_WORKFLOW_PERMISSIONS.CUSTOMER_CREDIT_HOLD,
        SALESMAN_WORKFLOW_PERMISSIONS.INVOICE_READ,
        SALESMAN_WORKFLOW_PERMISSIONS.PAYMENT_READ,
        SALESMAN_WORKFLOW_PERMISSIONS.RETURN_APPROVE,
        SALESMAN_WORKFLOW_PERMISSIONS.LEDGER_READ,
        SALESMAN_WORKFLOW_PERMISSIONS.EXCEPTION_OPEN,
        SALESMAN_WORKFLOW_PERMISSIONS.EXCEPTION_ASSIGN,
        SALESMAN_WORKFLOW_PERMISSIONS.EXCEPTION_REVIEW,
        SALESMAN_WORKFLOW_PERMISSIONS.EXCEPTION_RESOLVE,
        SALESMAN_WORKFLOW_PERMISSIONS.EXCEPTION_REJECT,
        SALESMAN_WORKFLOW_PERMISSIONS.EXCEPTION_ESCALATE,
        SALESMAN_WORKFLOW_PERMISSIONS.APPROVAL_DECIDE,
      ]),
    }),
    salesman: Object.freeze({
      role: 'salesman',
      provisional: true,
      ownerRatificationRequired: 'P6-OD-09',
      allowedPermissions: Object.freeze([
        SALESMAN_WORKFLOW_PERMISSIONS.ORDER_READ,
        SALESMAN_WORKFLOW_PERMISSIONS.ORDER_BOOK,
        SALESMAN_WORKFLOW_PERMISSIONS.PRICE_OVERRIDE_REQUEST,
        SALESMAN_WORKFLOW_PERMISSIONS.CREDIT_EXPOSURE_READ,
        SALESMAN_WORKFLOW_PERMISSIONS.INVOICE_READ,
        SALESMAN_WORKFLOW_PERMISSIONS.PAYMENT_READ,
        SALESMAN_WORKFLOW_PERMISSIONS.RETURN_REQUEST,
        SALESMAN_WORKFLOW_PERMISSIONS.EXCEPTION_OPEN,
      ]),
    }),
    delivery_person: Object.freeze({
      role: 'delivery_person',
      provisional: true,
      ownerRatificationRequired: 'P6-OD-09',
      allowedPermissions: Object.freeze([
        SALESMAN_WORKFLOW_PERMISSIONS.ORDER_READ,
        SALESMAN_WORKFLOW_PERMISSIONS.DISPATCH_EXECUTE,
        SALESMAN_WORKFLOW_PERMISSIONS.EXCEPTION_OPEN,
      ]),
    }),
  });

const ROLE_PERMISSION_SETS: Readonly<Record<WorkflowRole, ReadonlySet<PermissionCode>>> = Object.freeze({
  distributor_owner: new Set(ROLE_PERMISSION_MATRIX.distributor_owner.allowedPermissions),
  manager: new Set(ROLE_PERMISSION_MATRIX.manager.allowedPermissions),
  salesman: new Set(ROLE_PERMISSION_MATRIX.salesman.allowedPermissions),
  delivery_person: new Set(ROLE_PERMISSION_MATRIX.delivery_person.allowedPermissions),
});

export type WorkflowDenialCode =
  | 'UNAUTHENTICATED'
  | 'UNVERIFIED_TENANT_CONTEXT'
  | 'TENANT_MISMATCH'
  | 'FORGED_ACTOR_CLAIM'
  | 'FORGED_ROLE_CLAIM'
  | 'FORGED_PERMISSION_CLAIM'
  | 'AI_ACTOR_FORBIDDEN'
  | 'DIRECT_MUTATION_FORBIDDEN'
  | 'ROLE_UNKNOWN_OR_EMPTY'
  | 'PERMISSION_DENIED'
  | 'OWNER_ROLE_REQUIRED'
  | 'TERRITORY_NOT_VERIFIED'
  | 'CUSTOMER_NOT_ASSIGNED'
  | 'INVALID_INPUT'
  | 'ORDER_REASSIGNMENT_DENIED'
  | 'SOD_SELF_APPROVAL_FORBIDDEN'
  | 'APPROVAL_TENANT_MISMATCH'
  | 'APPROVAL_SUBJECT_MISMATCH'
  | 'APPROVAL_ACTION_MISMATCH'
  | 'APPROVAL_STATUS_NOT_APPROVED'
  | 'APPROVAL_EXPIRED'
  | 'APPROVAL_ALREADY_CONSUMED'
  | 'APPROVAL_EVIDENCE_TAMPERED'
  | 'APPROVAL_PARTY_VALIDATION_FAILED'
  | 'EXCEPTION_INVALID_TRANSITION'
  | 'EXCEPTION_MISSING_EVIDENCE'
  | 'EXCEPTION_UNAUTHORIZED_ACTION'
  | 'REQUEST_SUBMISSION_CANNOT_CLOSE_EXCEPTION'
  | 'EXCEPTION_EVIDENCE_TAMPERED'
  | 'PERSISTENCE_UNAVAILABLE'
  | 'NO_AUTHORITATIVE_DATABASE';

// ---------------------------------------------------------------------------
// 2. Deterministic Canonical Hashing (Pure, No Implicit Runtime APIs)
// ---------------------------------------------------------------------------

function compareAscii(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function canonicalize(value: unknown): string {
  if (value === null || value === undefined) return 'null';
  if (typeof value === 'bigint') return JSON.stringify(`bigint:${value.toString(10)}`);
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new Error('Non-finite numbers are forbidden in canonical serialization.');
    }
    return JSON.stringify(value);
  }
  if (typeof value === 'boolean' || typeof value === 'string') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalize(item)).join(',')}]`;
  }
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record).sort(compareAscii);
    const parts: string[] = [];
    for (const key of keys) {
      if (key === '__proto__' || key === 'constructor' || key === 'prototype') {
        throw new Error(`Forbidden prototype key "${key}" in canonical serialization.`);
      }
      const fieldValue = record[key];
      if (fieldValue === undefined) continue;
      parts.push(`${JSON.stringify(key)}:${canonicalize(fieldValue)}`);
    }
    return `{${parts.join(',')}}`;
  }
  throw new Error(`Unsupported value type in canonical serialization: ${typeof value}`);
}

const FNV_OFFSET_A = 0xcbf29ce484222325n;
const FNV_OFFSET_B = 0x84222325cbf29ce4n;
const FNV_PRIME = 0x100000001b3n;
const MASK_64 = 0xffffffffffffffffn;

/**
 * Pure dual-lane 64-bit FNV-1a digest matching P6.12–P6.17 canonical digests.
 */
export function computeCanonicalWorkflowDigest(payload: unknown): string {
  const serialized = canonicalize(payload);
  let hashA = FNV_OFFSET_A;
  let hashB = FNV_OFFSET_B;
  for (let i = 0; i < serialized.length; i += 1) {
    const code = BigInt(serialized.charCodeAt(i));
    hashA = ((hashA ^ code) * FNV_PRIME) & MASK_64;
    hashB = ((hashB ^ (code + BigInt(i & 0xff))) * FNV_PRIME) & MASK_64;
  }
  const hexA = hashA.toString(16).padStart(16, '0');
  const hexB = hashB.toString(16).padStart(16, '0');
  return `${SALESMAN_WORKFLOW_INTEGRITY_ALG}:${hexA}${hexB}`;
}

function isValidId(value: unknown): value is string {
  return typeof value === 'string' && SAFE_ID_PATTERN.test(value);
}

function isValidIso(value: unknown): value is string {
  return typeof value === 'string' && ISO_UTC_PATTERN.test(value);
}

function isValidText(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= MAX_TEXT_LENGTH;
}

const FORBIDDEN_PROTO_KEYS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype']);

function hasForbiddenProtoKey(input: unknown, activePath = new WeakSet<object>()): boolean {
  if (typeof input !== 'object' || input === null) return false;
  const obj = input as object;
  if (activePath.has(obj)) return true;
  activePath.add(obj);
  try {
    for (const key of Reflect.ownKeys(obj)) {
      if (typeof key === 'string' && FORBIDDEN_PROTO_KEYS.has(key)) return true;
      const desc = Object.getOwnPropertyDescriptor(obj, key);
      if (!desc || desc.get || desc.set) return true;
      if (hasForbiddenProtoKey(desc.value, activePath)) return true;
    }
    return false;
  } finally {
    activePath.delete(obj);
  }
}

function freezeList<T>(items: readonly T[]): readonly T[] {
  return Object.freeze([...items]);
}

function uniqueSortedStrings(items: readonly string[]): readonly string[] {
  return Object.freeze([...new Set(items)].sort(compareAscii));
}

// ---------------------------------------------------------------------------
// 3. Server-Enforced Authorization & Territory/Customer Ownership
// ---------------------------------------------------------------------------

export interface ClientClaimBundle {
  readonly claimedActorId?: string;
  readonly claimedTenantId?: string;
  readonly claimedRole?: string;
  readonly claimedPermissions?: readonly string[];
}

export interface WorkflowAuthorizationRequest {
  readonly principal: AuthPrincipal | null | undefined;
  readonly tenantContext: TenantContext | null | undefined;
  readonly targetTenantId: TenantId;
  readonly requiredPermission: PermissionCode;
  readonly actionName: string;
  readonly isStateMutating: boolean;
  readonly clientClaims?: ClientClaimBundle;
  readonly ownerRatificationClaim?: boolean;
}

export interface WorkflowAuthorizationResult {
  readonly allowed: boolean;
  readonly code: 'AUTHORIZED' | WorkflowDenialCode;
  readonly reason: string;
  readonly effectiveRole: WorkflowRole | null;
  readonly provisionalRoleMatrix: true;
  readonly ownerDecisionRef: 'P6-OD-09';
  readonly rolePermissionMatrixVerified: false;
  readonly aiAuthorityLevel: AiAuthorityLevel.None;
}

function resolveVerifiedRoles(principal: AuthPrincipal): readonly WorkflowRole[] {
  const roles: WorkflowRole[] = [];
  for (const roleId of principal.roleIds) {
    if (typeof roleId === 'string' && Object.prototype.hasOwnProperty.call(WORKFLOW_ROLE_SET, roleId)) {
      roles.push(roleId as WorkflowRole);
    }
  }
  return roles;
}

function denyAuth(code: WorkflowDenialCode, reason: string, effectiveRole: WorkflowRole | null = null): WorkflowAuthorizationResult {
  return Object.freeze({
    allowed: false,
    code,
    reason,
    effectiveRole,
    provisionalRoleMatrix: true,
    ownerDecisionRef: 'P6-OD-09',
    rolePermissionMatrixVerified: false,
    aiAuthorityLevel: AiAuthorityLevel.None,
  });
}

/**
 * Strict, deny-by-default server authorization evaluator.
 * Rejects unverified tenant contexts, forged client claims, AI actors,
 * direct financial/inventory mutations, and unratified owner-only claims.
 */
export function authorizeWorkflowAction(request: WorkflowAuthorizationRequest): WorkflowAuthorizationResult {
  if (!request || typeof request !== 'object' || hasForbiddenProtoKey(request)) {
    return denyAuth('INVALID_INPUT', 'Authorization request is invalid or contains forbidden keys.');
  }

  if (!request.principal || !request.principal.actorId || !isValidId(request.principal.actorId)) {
    return denyAuth('UNAUTHENTICATED', 'Verified AuthPrincipal with valid actorId is required.');
  }

  if (
    !request.tenantContext ||
    request.tenantContext.source !== 'auth_token' ||
    request.tenantContext.isolationMode !== 'strict_row_scoped' ||
    !isValidId(request.tenantContext.tenantId)
  ) {
    return denyAuth(
      'UNVERIFIED_TENANT_CONTEXT',
      'Server-verified auth_token TenantContext with strict_row_scoped isolation is required.',
    );
  }

  if (!isValidId(request.targetTenantId)) {
    return denyAuth('INVALID_INPUT', 'targetTenantId must be a valid identifier.');
  }

  const principal = request.principal;

  // Reject AI actors unconditionally on CoreDistribution workflow operations (NO_AI).
  if (principal.actorKind === ActorKind.AiAgent) {
    return denyAuth(
      'AI_ACTOR_FORBIDDEN',
      `AI actors hold ${AiAuthorityLevel.None} authority on ${DomainId.CoreDistribution} and cannot execute workflow actions.`,
    );
  }

  // Reject tenant mismatch across principal, verified tenantContext, and target tenant.
  if (
    principal.tenantId !== request.tenantContext.tenantId ||
    principal.tenantId !== request.targetTenantId
  ) {
    return denyAuth('TENANT_MISMATCH', 'Cross-tenant workflow access is strictly denied.');
  }

  // Explicitly detect and reject forged client-supplied identity/role/permission claims.
  if (request.clientClaims) {
    if (
      request.clientClaims.claimedTenantId !== undefined &&
      request.clientClaims.claimedTenantId !== principal.tenantId
    ) {
      return denyAuth('TENANT_MISMATCH', 'Client-claimed tenantId does not match verified principal.');
    }
    if (
      request.clientClaims.claimedActorId !== undefined &&
      request.clientClaims.claimedActorId !== principal.actorId
    ) {
      return denyAuth('FORGED_ACTOR_CLAIM', 'Client-claimed actorId does not match verified principal.');
    }
    if (
      request.clientClaims.claimedRole !== undefined &&
      !principal.roleIds.includes(request.clientClaims.claimedRole)
    ) {
      return denyAuth('FORGED_ROLE_CLAIM', 'Client-claimed role is not present on verified principal.');
    }
    if (request.clientClaims.claimedPermissions !== undefined) {
      for (const claimedPerm of request.clientClaims.claimedPermissions) {
        if (!principal.permissions.includes(claimedPerm as PermissionCode)) {
          return denyAuth(
            'FORGED_PERMISSION_CLAIM',
            `Client-claimed permission "${claimedPerm}" is not granted to verified principal.`,
          );
        }
      }
    }
  }

  // Block direct financial, invoice, tax, credit-ledger, payment, or stock mutations.
  if (DIRECT_MUTATION_ACTIONS.has(request.actionName)) {
    return denyAuth(
      'DIRECT_MUTATION_FORBIDDEN',
      `Direct mutation action "${request.actionName}" is forbidden in P6.18 workflow boundary.`,
    );
  }

  // Require at least one recognized workflow role.
  const verifiedRoles = resolveVerifiedRoles(principal);
  if (verifiedRoles.length === 0) {
    return denyAuth('ROLE_UNKNOWN_OR_EMPTY', 'Principal has no recognized workflow role.');
  }

  // Choose highest-privilege verified role deterministically for reporting.
  const rolePriority: readonly WorkflowRole[] = [
    'distributor_owner',
    'manager',
    'salesman',
    'delivery_person',
  ];
  const effectiveRole = rolePriority.find((r) => verifiedRoles.includes(r)) ?? null;

  // Owner-only permissions strictly require distributor_owner role.
  if (
    OWNER_ONLY_PERMISSIONS.has(request.requiredPermission) &&
    !verifiedRoles.includes('distributor_owner')
  ) {
    return denyAuth(
      'OWNER_ROLE_REQUIRED',
      `Permission "${request.requiredPermission}" is restricted to distributor_owner pending P6-OD-09.`,
      effectiveRole,
    );
  }

  // Never trust caller-supplied owner ratification flags when P6-OD-09 is unresolved.
  if (
    request.requiredPermission === SALESMAN_WORKFLOW_PERMISSIONS.OWNER_POLICY_RATIFY &&
    P6_OWNER_DECISION_REGISTER['P6-OD-09'].status === 'UNRESOLVED_POLICY_REQUIRED'
  ) {
    return denyAuth(
      'OWNER_ROLE_REQUIRED',
      'Owner policy ratification cannot be self-asserted; P6-OD-09 remains UNRESOLVED_POLICY_REQUIRED.',
      effectiveRole,
    );
  }

  // Explicit role permission matrix check (intersection of verified role matrix AND principal.permissions).
  const roleAllowsPermission = verifiedRoles.some((role) =>
    ROLE_PERMISSION_SETS[role].has(request.requiredPermission),
  );
  if (!roleAllowsPermission) {
    return denyAuth(
      'PERMISSION_DENIED',
      `Role(s) [${verifiedRoles.join(', ')}] do not grant provisional permission "${request.requiredPermission}".`,
      effectiveRole,
    );
  }

  // Reuse core governance guard for tenant, AI, and principal permission checks.
  const coreGuard = evaluateGovernanceGuard({
    principal,
    targetTenantId: request.targetTenantId,
    requiredPermission: request.requiredPermission,
    isStateMutating: request.isStateMutating,
  });
  if (!coreGuard.allowed) {
    return denyAuth('PERMISSION_DENIED', coreGuard.reason, effectiveRole);
  }

  return Object.freeze({
    allowed: true,
    code: 'AUTHORIZED',
    reason: 'Authorized under verified tenant, role matrix, and principal permission scope (provisional P6-OD-09).',
    effectiveRole,
    provisionalRoleMatrix: true,
    ownerDecisionRef: 'P6-OD-09',
    rolePermissionMatrixVerified: false,
    aiAuthorityLevel: AiAuthorityLevel.None,
  });
}

// ---------------------------------------------------------------------------
// 4. Assigned Customers, Territories & Order Reassignment
// ---------------------------------------------------------------------------

export interface TerritoryAssignment {
  readonly tenantId: TenantId;
  readonly territoryId: string;
  readonly salesmanActorId: ActorId;
  readonly active: boolean;
  readonly verifiedFromServer: boolean;
  readonly effectiveFromIso: string;
  readonly effectiveUntilIso: string | null;
}

export interface CustomerAssignment {
  readonly tenantId: TenantId;
  readonly customerRelationshipId: string;
  readonly territoryId: string;
  readonly assignedSalesmanActorId: ActorId;
  readonly active: boolean;
  readonly verifiedFromServer: boolean;
}

export interface CustomerAccessCheckRequest {
  readonly principal: AuthPrincipal | null | undefined;
  readonly tenantContext: TenantContext | null | undefined;
  readonly targetTenantId: TenantId;
  readonly customerRelationshipId: string;
  readonly evaluatedAtIso: string;
  readonly territoryAssignments: readonly TerritoryAssignment[];
  readonly customerAssignments: readonly CustomerAssignment[];
  readonly clientClaims?: ClientClaimBundle;
}

export interface CustomerAccessResult {
  readonly allowed: boolean;
  readonly code: 'AUTHORIZED' | WorkflowDenialCode;
  readonly reason: string;
  readonly matchedTerritoryId: string | null;
}

/**
 * Verifies salesman/manager/owner access to a customer relationship.
 * Salesmen MUST hold both an active server-verified customer assignment AND
 * an active, in-window server-verified territory assignment in the same tenant.
 */
export function authorizeCustomerAccess(request: CustomerAccessCheckRequest): CustomerAccessResult {
  const auth = authorizeWorkflowAction({
    principal: request.principal,
    tenantContext: request.tenantContext,
    targetTenantId: request.targetTenantId,
    requiredPermission: SALESMAN_WORKFLOW_PERMISSIONS.ORDER_READ,
    actionName: 'customer_read',
    isStateMutating: false,
    clientClaims: request.clientClaims,
  });
  if (!auth.allowed) {
    return Object.freeze({
      allowed: false,
      code: auth.code as WorkflowDenialCode,
      reason: auth.reason,
      matchedTerritoryId: null,
    });
  }

  if (!isValidId(request.customerRelationshipId) || !isValidIso(request.evaluatedAtIso)) {
    return Object.freeze({
      allowed: false,
      code: 'INVALID_INPUT',
      reason: 'customerRelationshipId and evaluatedAtIso must be valid.',
      matchedTerritoryId: null,
    });
  }

  if (auth.effectiveRole === 'distributor_owner' || auth.effectiveRole === 'manager') {
    return Object.freeze({
      allowed: true,
      code: 'AUTHORIZED',
      reason: `Tenant-scoped ${auth.effectiveRole} access granted to customer relationship.`,
      matchedTerritoryId: null,
    });
  }

  const actorId = request.principal!.actorId;
  const customerAssignment = request.customerAssignments.find(
    (entry) =>
      entry.tenantId === request.targetTenantId &&
      entry.customerRelationshipId === request.customerRelationshipId &&
      entry.assignedSalesmanActorId === actorId &&
      entry.active &&
      entry.verifiedFromServer,
  );

  if (!customerAssignment) {
    return Object.freeze({
      allowed: false,
      code: 'CUSTOMER_NOT_ASSIGNED',
      reason: 'Customer is not actively assigned to this salesman by a verified server record.',
      matchedTerritoryId: null,
    });
  }

  const territoryAssignment = request.territoryAssignments.find(
    (entry) =>
      entry.tenantId === request.targetTenantId &&
      entry.territoryId === customerAssignment.territoryId &&
      entry.salesmanActorId === actorId &&
      entry.active &&
      entry.verifiedFromServer &&
      compareAscii(entry.effectiveFromIso, request.evaluatedAtIso) <= 0 &&
      (entry.effectiveUntilIso === null ||
        compareAscii(request.evaluatedAtIso, entry.effectiveUntilIso) <= 0),
  );

  if (!territoryAssignment) {
    return Object.freeze({
      allowed: false,
      code: 'TERRITORY_NOT_VERIFIED',
      reason: 'Salesman lacks an active, in-window, server-verified territory assignment for this customer.',
      matchedTerritoryId: null,
    });
  }

  return Object.freeze({
    allowed: true,
    code: 'AUTHORIZED',
    reason: 'Verified customer and territory assignment confirmed.',
    matchedTerritoryId: territoryAssignment.territoryId,
  });
}

export interface OrderReassignmentRequest {
  readonly principal: AuthPrincipal | null | undefined;
  readonly tenantContext: TenantContext | null | undefined;
  readonly targetTenantId: TenantId;
  readonly orderId: SalesOrderId;
  readonly customerRelationshipId: string;
  readonly fromSalesmanActorId: ActorId;
  readonly toSalesmanActorId: ActorId;
  readonly territoryId: string;
  readonly reason: string;
  readonly evaluatedAtIso: string;
  readonly targetTerritoryAssignments: readonly TerritoryAssignment[];
  readonly clientClaims?: ClientClaimBundle;
}

export interface OrderReassignmentDecision {
  readonly allowed: boolean;
  readonly code: 'REASSIGNMENT_ELIGIBLE' | WorkflowDenialCode;
  readonly reason: string;
  readonly auditDigest: string | null;
  readonly mutationsPerformed: false;
  readonly isAuditPersisted: false;
}

export function evaluateOrderReassignment(request: OrderReassignmentRequest): OrderReassignmentDecision {
  const auth = authorizeWorkflowAction({
    principal: request.principal,
    tenantContext: request.tenantContext,
    targetTenantId: request.targetTenantId,
    requiredPermission: SALESMAN_WORKFLOW_PERMISSIONS.ORDER_REASSIGN,
    actionName: 'order_reassign',
    isStateMutating: true,
    clientClaims: request.clientClaims,
  });
  if (!auth.allowed) {
    return Object.freeze({
      allowed: false,
      code: auth.code === 'PERMISSION_DENIED' ? 'ORDER_REASSIGNMENT_DENIED' : (auth.code as WorkflowDenialCode),
      reason: auth.reason,
      auditDigest: null,
      mutationsPerformed: false,
      isAuditPersisted: false,
    });
  }

  if (
    !isValidId(request.orderId) ||
    !isValidId(request.customerRelationshipId) ||
    !isValidId(request.fromSalesmanActorId) ||
    !isValidId(request.toSalesmanActorId) ||
    !isValidId(request.territoryId) ||
    !isValidText(request.reason) ||
    !isValidIso(request.evaluatedAtIso)
  ) {
    return Object.freeze({
      allowed: false,
      code: 'INVALID_INPUT',
      reason: 'Order reassignment request contains invalid identifiers, reason, or timestamp.',
      auditDigest: null,
      mutationsPerformed: false,
      isAuditPersisted: false,
    });
  }

  if (request.fromSalesmanActorId === request.toSalesmanActorId) {
    return Object.freeze({
      allowed: false,
      code: 'ORDER_REASSIGNMENT_DENIED',
      reason: 'Target salesman must differ from current assigned salesman.',
      auditDigest: null,
      mutationsPerformed: false,
      isAuditPersisted: false,
    });
  }

  const targetTerritoryValid = request.targetTerritoryAssignments.some(
    (entry) =>
      entry.tenantId === request.targetTenantId &&
      entry.territoryId === request.territoryId &&
      entry.salesmanActorId === request.toSalesmanActorId &&
      entry.active &&
      entry.verifiedFromServer &&
      compareAscii(entry.effectiveFromIso, request.evaluatedAtIso) <= 0 &&
      (entry.effectiveUntilIso === null ||
        compareAscii(request.evaluatedAtIso, entry.effectiveUntilIso) <= 0),
  );

  if (!targetTerritoryValid) {
    return Object.freeze({
      allowed: false,
      code: 'TERRITORY_NOT_VERIFIED',
      reason: 'Target salesman does not hold an active, server-verified assignment for the order territory.',
      auditDigest: null,
      mutationsPerformed: false,
      isAuditPersisted: false,
    });
  }

  const auditDigest = computeCanonicalWorkflowDigest({
    kind: 'order_reassignment_decision',
    version: SALESMAN_WORKFLOW_VERSION,
    tenantId: request.targetTenantId,
    orderId: request.orderId,
    customerRelationshipId: request.customerRelationshipId,
    fromSalesmanActorId: request.fromSalesmanActorId,
    toSalesmanActorId: request.toSalesmanActorId,
    territoryId: request.territoryId,
    authorizedByActorId: request.principal!.actorId,
    reason: request.reason.trim(),
    evaluatedAtIso: request.evaluatedAtIso,
  });

  return Object.freeze({
    allowed: true,
    code: 'REASSIGNMENT_ELIGIBLE',
    reason: 'Order reassignment authorized and verified against target territory (read-only plan; not persisted).',
    auditDigest,
    mutationsPerformed: false,
    isAuditPersisted: false,
  });
}

// ---------------------------------------------------------------------------
// 5. Read-Only Salesman Order Visibility Summary (PII-Free)
// ---------------------------------------------------------------------------

export interface SalesmanOrderLineSummaryInput {
  readonly productId: string;
  readonly quantityScaled: bigint;
  readonly netAmountPaisa: bigint;
}

export interface SalesmanOrderRecordInput {
  readonly tenantId: TenantId;
  readonly orderId: SalesOrderId;
  readonly customerRelationshipId: string;
  readonly assignedSalesmanActorId: ActorId;
  readonly status: SalesOrderStatus;
  readonly totalAmountPaisa: bigint;
  readonly totalQuantityScaled: bigint;
  readonly exceptionIds: readonly string[];
  readonly isBlocked: boolean;
  readonly lines: readonly SalesmanOrderLineSummaryInput[];
}

export interface SalesmanOrderSummary {
  readonly tenantId: TenantId;
  readonly salesmanActorId: ActorId;
  readonly currency: typeof WORKFLOW_CURRENCY;
  readonly quantityScale: typeof WORKFLOW_QUANTITY_SCALE;
  readonly pendingConfirmationCount: number;
  readonly pendingFulfilmentCount: number;
  readonly blockedOrRejectedOrReturnedCount: number;
  readonly totalVisibleOrderValuePaisa: bigint;
  readonly totalVisibleQuantityScaled: bigint;
  readonly visibleOrderIds: readonly SalesOrderId[];
  readonly exceptionHistoryIds: readonly string[];
  readonly mutationsPerformed: false;
  readonly piiStripped: true;
}

const SALES_ORDER_STATUS_GROUP: Readonly<
  Record<SalesOrderStatus, 'pending_confirmation' | 'pending_fulfilment' | 'blocked_or_terminal' | 'other'>
> = Object.freeze({
  draft: 'pending_confirmation',
  booked: 'pending_confirmation',
  pending_approval: 'pending_confirmation',
  confirmed: 'pending_fulfilment',
  partially_fulfilled: 'pending_fulfilment',
  fulfilled: 'other',
  cancelled: 'blocked_or_terminal',
});

export function buildSalesmanOrderSummary(params: {
  readonly principal: AuthPrincipal | null | undefined;
  readonly tenantContext: TenantContext | null | undefined;
  readonly targetTenantId: TenantId;
  readonly orders: readonly SalesmanOrderRecordInput[];
}): { readonly ok: true; readonly summary: SalesmanOrderSummary } | { readonly ok: false; readonly code: WorkflowDenialCode; readonly reason: string } {
  const auth = authorizeWorkflowAction({
    principal: params.principal,
    tenantContext: params.tenantContext,
    targetTenantId: params.targetTenantId,
    requiredPermission: SALESMAN_WORKFLOW_PERMISSIONS.ORDER_READ,
    actionName: 'salesman_order_summary_read',
    isStateMutating: false,
  });
  if (!auth.allowed) {
    return Object.freeze({ ok: false, code: auth.code as WorkflowDenialCode, reason: auth.reason });
  }

  if (!Array.isArray(params.orders) || params.orders.length > MAX_LIST_SIZE) {
    return Object.freeze({ ok: false, code: 'INVALID_INPUT', reason: 'orders must be a bounded array.' });
  }
  const orders: readonly SalesmanOrderRecordInput[] = params.orders;

  const actorId = params.principal!.actorId;
  const isSupervisor = auth.effectiveRole === 'distributor_owner' || auth.effectiveRole === 'manager';

  let pendingConfirmationCount = 0;
  let pendingFulfilmentCount = 0;
  let blockedOrRejectedOrReturnedCount = 0;
  let totalVisibleOrderValuePaisa = 0n;
  let totalVisibleQuantityScaled = 0n;
  const visibleOrderIds: SalesOrderId[] = [];
  const exceptionHistoryIds: string[] = [];

  for (const order of orders) {
    if (order.tenantId !== params.targetTenantId) {
      return Object.freeze({
        ok: false,
        code: 'TENANT_MISMATCH',
        reason: 'Order list contains cross-tenant record; summary rejected fail-closed.',
      });
    }
    if (!isSupervisor && order.assignedSalesmanActorId !== actorId) {
      continue;
    }
    if (typeof order.totalAmountPaisa !== 'bigint' || typeof order.totalQuantityScaled !== 'bigint') {
      return Object.freeze({
        ok: false,
        code: 'INVALID_INPUT',
        reason: 'Order amounts and quantities must use BigInt representations.',
      });
    }
    visibleOrderIds.push(order.orderId);
    totalVisibleOrderValuePaisa += order.totalAmountPaisa;
    totalVisibleQuantityScaled += order.totalQuantityScaled;
    for (const excId of order.exceptionIds) {
      if (isValidId(excId)) exceptionHistoryIds.push(excId);
    }

    const group = SALES_ORDER_STATUS_GROUP[order.status];
    if (order.isBlocked || group === 'blocked_or_terminal') {
      blockedOrRejectedOrReturnedCount += 1;
    } else if (group === 'pending_confirmation') {
      pendingConfirmationCount += 1;
    } else if (group === 'pending_fulfilment') {
      pendingFulfilmentCount += 1;
    }
  }

  return Object.freeze({
    ok: true,
    summary: Object.freeze({
      tenantId: params.targetTenantId,
      salesmanActorId: actorId,
      currency: WORKFLOW_CURRENCY,
      quantityScale: WORKFLOW_QUANTITY_SCALE,
      pendingConfirmationCount,
      pendingFulfilmentCount,
      blockedOrRejectedOrReturnedCount,
      totalVisibleOrderValuePaisa,
      totalVisibleQuantityScaled,
      visibleOrderIds: Object.freeze(visibleOrderIds.sort(compareAscii) as SalesOrderId[]),
      exceptionHistoryIds: uniqueSortedStrings(exceptionHistoryIds),
      mutationsPerformed: false,
      piiStripped: true,
    }),
  });
}

// ---------------------------------------------------------------------------
// 6. Subject-Bound Immutable Approval Governance (Reusing P5 Validator)
// ---------------------------------------------------------------------------

export type ExtendedApprovalSubjectType =
  | SalesApprovalSubjectType
  | 'customer_credit_hold'
  | 'partial_fulfilment_exception'
  | 'commercial_exception';

export type ApprovalDecisionStatus = 'pending' | 'approved' | 'rejected' | 'expired' | 'revoked';

export type SodCheckResult = 'passed' | 'failed_self_approval';

export interface WorkflowApprovalRecord {
  readonly schemaVersion: typeof SALESMAN_WORKFLOW_VERSION;
  readonly tenantId: TenantId;
  readonly approvalId: string;
  readonly subjectType: ExtendedApprovalSubjectType;
  readonly subjectId: string;
  readonly requestingActorId: ActorId;
  readonly requestingActorKind: ActorKind;
  readonly approvingActorId: ActorId | null;
  readonly approvingActorKind: ActorKind | null;
  readonly requestedAction: string;
  readonly policyContext: string;
  readonly decisionStatus: ApprovalDecisionStatus;
  readonly decidedAtIso: string | null;
  readonly expiresAtIso: string | null;
  readonly reason: string;
  readonly evidenceRefs: readonly string[];
  readonly sodResult: SodCheckResult | null;
  readonly partyApprovalEvidence: SalesApprovalEvidenceRef['partyApprovalEvidence'] | null;
  readonly isPersistedAuditRecord: false;
  readonly integrityDigest: string;
}

function buildApprovalDigestPayload(record: Omit<WorkflowApprovalRecord, 'integrityDigest'>): unknown {
  return {
    schemaVersion: record.schemaVersion,
    tenantId: record.tenantId,
    approvalId: record.approvalId,
    subjectType: record.subjectType,
    subjectId: record.subjectId,
    requestingActorId: record.requestingActorId,
    requestingActorKind: record.requestingActorKind,
    approvingActorId: record.approvingActorId,
    approvingActorKind: record.approvingActorKind,
    requestedAction: record.requestedAction,
    policyContext: record.policyContext,
    decisionStatus: record.decisionStatus,
    decidedAtIso: record.decidedAtIso,
    expiresAtIso: record.expiresAtIso,
    reason: record.reason,
    evidenceRefs: record.evidenceRefs,
    sodResult: record.sodResult,
    partyApprovalEvidence: record.partyApprovalEvidence,
    isPersistedAuditRecord: record.isPersistedAuditRecord,
  };
}

export function createWorkflowApprovalRecord(
  input: Omit<WorkflowApprovalRecord, 'schemaVersion' | 'isPersistedAuditRecord' | 'integrityDigest' | 'sodResult'>,
): WorkflowApprovalRecord {
  const sodResult: SodCheckResult | null =
    input.approvingActorId === null
      ? null
      : input.approvingActorId === input.requestingActorId
        ? 'failed_self_approval'
        : 'passed';

  const base: Omit<WorkflowApprovalRecord, 'integrityDigest'> = {
    schemaVersion: SALESMAN_WORKFLOW_VERSION,
    tenantId: input.tenantId,
    approvalId: input.approvalId,
    subjectType: input.subjectType,
    subjectId: input.subjectId,
    requestingActorId: input.requestingActorId,
    requestingActorKind: input.requestingActorKind,
    approvingActorId: input.approvingActorId,
    approvingActorKind: input.approvingActorKind,
    requestedAction: input.requestedAction,
    policyContext: input.policyContext,
    decisionStatus: input.decisionStatus,
    decidedAtIso: input.decidedAtIso,
    expiresAtIso: input.expiresAtIso,
    reason: input.reason,
    evidenceRefs: uniqueSortedStrings(input.evidenceRefs),
    sodResult,
    partyApprovalEvidence: input.partyApprovalEvidence,
    isPersistedAuditRecord: false,
  };

  const integrityDigest = computeCanonicalWorkflowDigest(buildApprovalDigestPayload(base));
  return Object.freeze({ ...base, integrityDigest });
}

export function verifyWorkflowApprovalRecord(record: WorkflowApprovalRecord): boolean {
  if (!record || typeof record !== 'object' || hasForbiddenProtoKey(record)) return false;
  if (record.isPersistedAuditRecord !== false) return false;
  if (record.schemaVersion !== SALESMAN_WORKFLOW_VERSION) return false;
  if (!isValidId(record.tenantId) || !isValidId(record.approvalId) || !isValidId(record.subjectId)) {
    return false;
  }
  const { integrityDigest, ...rest } = record;
  try {
    const expected = computeCanonicalWorkflowDigest(buildApprovalDigestPayload(rest));
    return integrityDigest === expected;
  } catch {
    return false;
  }
}

export interface ApprovalVerificationRequest {
  readonly record: WorkflowApprovalRecord;
  readonly expectedTenantId: TenantId;
  readonly expectedSubjectType: ExtendedApprovalSubjectType;
  readonly expectedSubjectId: string;
  readonly expectedAction: string;
  readonly executingActorId: ActorId;
  readonly evaluatedAtIso: string;
  readonly consumedApprovalIds: ReadonlySet<string>;
}

export interface ApprovalVerificationResult {
  readonly valid: boolean;
  readonly code: 'APPROVAL_VERIFIED' | WorkflowDenialCode;
  readonly reason: string;
  readonly partyEvidenceFindingsCount: number;
  readonly isAuditPersisted: false;
}

/**
 * Revalidates a subject-bound immutable approval record at execution time.
 * Enforces digest integrity, tenant/subject/action binding, status, expiry,
 * Segregation of Duties (SoD), NO_AI, replay prevention, and P5
 * `validatePartyApprovalEvidence` when party evidence is attached.
 */
export function evaluateAndVerifyApproval(
  request: ApprovalVerificationRequest,
): ApprovalVerificationResult {
  const { record } = request;

  if (!verifyWorkflowApprovalRecord(record)) {
    return Object.freeze({
      valid: false,
      code: 'APPROVAL_EVIDENCE_TAMPERED',
      reason: 'Approval record integrity digest mismatch or malformed fields.',
      partyEvidenceFindingsCount: 0,
      isAuditPersisted: false,
    });
  }

  if (record.tenantId !== request.expectedTenantId) {
    return Object.freeze({
      valid: false,
      code: 'APPROVAL_TENANT_MISMATCH',
      reason: 'Approval belongs to a different tenant.',
      partyEvidenceFindingsCount: 0,
      isAuditPersisted: false,
    });
  }

  if (record.requestingActorKind === ActorKind.AiAgent || record.approvingActorKind === ActorKind.AiAgent) {
    return Object.freeze({
      valid: false,
      code: 'AI_ACTOR_FORBIDDEN',
      reason: 'AI actors cannot request or grant binding approvals (NO_AI).',
      partyEvidenceFindingsCount: 0,
      isAuditPersisted: false,
    });
  }

  if (record.subjectType !== request.expectedSubjectType || record.subjectId !== request.expectedSubjectId) {
    return Object.freeze({
      valid: false,
      code: 'APPROVAL_SUBJECT_MISMATCH',
      reason: 'Approval subjectType or subjectId does not match the execution target.',
      partyEvidenceFindingsCount: 0,
      isAuditPersisted: false,
    });
  }

  if (record.requestedAction !== request.expectedAction) {
    return Object.freeze({
      valid: false,
      code: 'APPROVAL_ACTION_MISMATCH',
      reason: 'Approval requestedAction does not match the execution action.',
      partyEvidenceFindingsCount: 0,
      isAuditPersisted: false,
    });
  }

  if (request.consumedApprovalIds.has(record.approvalId)) {
    return Object.freeze({
      valid: false,
      code: 'APPROVAL_ALREADY_CONSUMED',
      reason: 'Approval has already been consumed; single-use replay prevention triggered.',
      partyEvidenceFindingsCount: 0,
      isAuditPersisted: false,
    });
  }

  if (record.decisionStatus !== 'approved') {
    return Object.freeze({
      valid: false,
      code: 'APPROVAL_STATUS_NOT_APPROVED',
      reason: `Approval status "${record.decisionStatus}" cannot authorize execution.`,
      partyEvidenceFindingsCount: 0,
      isAuditPersisted: false,
    });
  }

  if (!isValidIso(request.evaluatedAtIso)) {
    return Object.freeze({
      valid: false,
      code: 'INVALID_INPUT',
      reason: 'evaluatedAtIso must be a valid UTC ISO-8601 timestamp.',
      partyEvidenceFindingsCount: 0,
      isAuditPersisted: false,
    });
  }

  if (record.expiresAtIso !== null) {
    if (!isValidIso(record.expiresAtIso) || compareAscii(record.expiresAtIso, request.evaluatedAtIso) < 0) {
      return Object.freeze({
        valid: false,
        code: 'APPROVAL_EXPIRED',
        reason: 'Approval has expired relative to evaluatedAtIso.',
        partyEvidenceFindingsCount: 0,
        isAuditPersisted: false,
      });
    }
  }

  if (
    record.approvingActorId === null ||
    record.approvingActorId === record.requestingActorId ||
    record.sodResult !== 'passed'
  ) {
    return Object.freeze({
      valid: false,
      code: 'SOD_SELF_APPROVAL_FORBIDDEN',
      reason: 'Requester cannot approve their own request (Separation of Duties).',
      partyEvidenceFindingsCount: 0,
      isAuditPersisted: false,
    });
  }

  let partyEvidenceFindingsCount = 0;
  if (record.partyApprovalEvidence !== null) {
    const p5Result = validatePartyApprovalEvidence(
      record.partyApprovalEvidence,
      request.expectedTenantId,
      request.evaluatedAtIso,
    );
    partyEvidenceFindingsCount = p5Result.findings.length;
    if (!p5Result.valid) {
      return Object.freeze({
        valid: false,
        code: 'APPROVAL_PARTY_VALIDATION_FAILED',
        reason: `Underlying P5 Party approval evidence failed validation (${p5Result.findings.length} finding(s)).`,
        partyEvidenceFindingsCount,
        isAuditPersisted: false,
      });
    }
    if (record.partyApprovalEvidence.approverActorId !== record.approvingActorId) {
      return Object.freeze({
        valid: false,
        code: 'APPROVAL_PARTY_VALIDATION_FAILED',
        reason: 'Underlying P5 Party approverActorId does not match workflow approvingActorId.',
        partyEvidenceFindingsCount,
        isAuditPersisted: false,
      });
    }
  }

  return Object.freeze({
    valid: true,
    code: 'APPROVAL_VERIFIED',
    reason: 'Subject-bound approval verified for single-use execution (not persisted).',
    partyEvidenceFindingsCount,
    isAuditPersisted: false,
  });
}

// ---------------------------------------------------------------------------
// 7. Operational Exception Lifecycle Management
// ---------------------------------------------------------------------------

export type WorkflowExceptionStatus =
  | 'open'
  | 'assigned'
  | 'under_review'
  | 'resolved'
  | 'rejected'
  | 'escalated';

export type ExceptionSeverity = 'low' | 'medium' | 'high' | 'critical';

export interface WorkflowExceptionRecord {
  readonly schemaVersion: typeof SALESMAN_WORKFLOW_VERSION;
  readonly tenantId: TenantId;
  readonly exceptionId: string;
  readonly affectedEntityType: string;
  readonly affectedEntityId: string;
  readonly reasonCode: string;
  readonly severity: ExceptionSeverity;
  readonly status: WorkflowExceptionStatus;
  readonly openedByActorId: ActorId;
  readonly assignedActorId: ActorId | null;
  readonly requiredAction: string;
  readonly sourceEvidenceRefs: readonly string[];
  readonly resolutionEvidenceRefs: readonly string[];
  readonly openedAtIso: string;
  readonly updatedAtIso: string;
  readonly closedAtIso: string | null;
  readonly resolutionNote: string | null;
  readonly isAuditPersisted: false;
  readonly integrityDigest: string;
}

const EXCEPTION_TRANSITION_MATRIX: Readonly<
  Record<WorkflowExceptionStatus, Readonly<Record<WorkflowExceptionStatus, PermissionCode | null>>>
> = Object.freeze({
  open: Object.freeze({
    open: null,
    assigned: SALESMAN_WORKFLOW_PERMISSIONS.EXCEPTION_ASSIGN,
    under_review: SALESMAN_WORKFLOW_PERMISSIONS.EXCEPTION_REVIEW,
    resolved: null,
    rejected: null,
    escalated: SALESMAN_WORKFLOW_PERMISSIONS.EXCEPTION_ESCALATE,
  }),
  assigned: Object.freeze({
    open: null,
    assigned: SALESMAN_WORKFLOW_PERMISSIONS.EXCEPTION_ASSIGN,
    under_review: SALESMAN_WORKFLOW_PERMISSIONS.EXCEPTION_REVIEW,
    resolved: null,
    rejected: null,
    escalated: SALESMAN_WORKFLOW_PERMISSIONS.EXCEPTION_ESCALATE,
  }),
  under_review: Object.freeze({
    open: null,
    assigned: SALESMAN_WORKFLOW_PERMISSIONS.EXCEPTION_ASSIGN,
    under_review: null,
    resolved: SALESMAN_WORKFLOW_PERMISSIONS.EXCEPTION_RESOLVE,
    rejected: SALESMAN_WORKFLOW_PERMISSIONS.EXCEPTION_REJECT,
    escalated: SALESMAN_WORKFLOW_PERMISSIONS.EXCEPTION_ESCALATE,
  }),
  escalated: Object.freeze({
    open: null,
    assigned: SALESMAN_WORKFLOW_PERMISSIONS.EXCEPTION_ASSIGN,
    under_review: SALESMAN_WORKFLOW_PERMISSIONS.EXCEPTION_REVIEW,
    resolved: SALESMAN_WORKFLOW_PERMISSIONS.EXCEPTION_RESOLVE,
    rejected: SALESMAN_WORKFLOW_PERMISSIONS.EXCEPTION_REJECT,
    escalated: null,
  }),
  resolved: Object.freeze({
    open: null,
    assigned: null,
    under_review: null,
    resolved: null,
    rejected: null,
    escalated: null,
  }),
  rejected: Object.freeze({
    open: null,
    assigned: null,
    under_review: null,
    resolved: null,
    rejected: null,
    escalated: null,
  }),
});

function buildExceptionDigestPayload(record: Omit<WorkflowExceptionRecord, 'integrityDigest'>): unknown {
  return {
    schemaVersion: record.schemaVersion,
    tenantId: record.tenantId,
    exceptionId: record.exceptionId,
    affectedEntityType: record.affectedEntityType,
    affectedEntityId: record.affectedEntityId,
    reasonCode: record.reasonCode,
    severity: record.severity,
    status: record.status,
    openedByActorId: record.openedByActorId,
    assignedActorId: record.assignedActorId,
    requiredAction: record.requiredAction,
    sourceEvidenceRefs: record.sourceEvidenceRefs,
    resolutionEvidenceRefs: record.resolutionEvidenceRefs,
    openedAtIso: record.openedAtIso,
    updatedAtIso: record.updatedAtIso,
    closedAtIso: record.closedAtIso,
    resolutionNote: record.resolutionNote,
    isAuditPersisted: record.isAuditPersisted,
  };
}

export function createWorkflowExceptionRecord(input: {
  readonly tenantId: TenantId;
  readonly exceptionId: string;
  readonly affectedEntityType: string;
  readonly affectedEntityId: string;
  readonly reasonCode: string;
  readonly severity: ExceptionSeverity;
  readonly openedByActorId: ActorId;
  readonly requiredAction: string;
  readonly sourceEvidenceRefs: readonly string[];
  readonly openedAtIso: string;
}): WorkflowExceptionRecord {
  const base: Omit<WorkflowExceptionRecord, 'integrityDigest'> = {
    schemaVersion: SALESMAN_WORKFLOW_VERSION,
    tenantId: input.tenantId,
    exceptionId: input.exceptionId,
    affectedEntityType: input.affectedEntityType,
    affectedEntityId: input.affectedEntityId,
    reasonCode: input.reasonCode,
    severity: input.severity,
    status: 'open',
    openedByActorId: input.openedByActorId,
    assignedActorId: null,
    requiredAction: input.requiredAction,
    sourceEvidenceRefs: uniqueSortedStrings(input.sourceEvidenceRefs),
    resolutionEvidenceRefs: freezeList([]),
    openedAtIso: input.openedAtIso,
    updatedAtIso: input.openedAtIso,
    closedAtIso: null,
    resolutionNote: null,
    isAuditPersisted: false,
  };
  return Object.freeze({
    ...base,
    integrityDigest: computeCanonicalWorkflowDigest(buildExceptionDigestPayload(base)),
  });
}

export function verifyWorkflowExceptionRecord(record: WorkflowExceptionRecord): boolean {
  if (!record || typeof record !== 'object' || hasForbiddenProtoKey(record)) return false;
  if (record.schemaVersion !== SALESMAN_WORKFLOW_VERSION || record.isAuditPersisted !== false) return false;
  const { integrityDigest, ...rest } = record;
  try {
    return integrityDigest === computeCanonicalWorkflowDigest(buildExceptionDigestPayload(rest));
  } catch {
    return false;
  }
}

export interface ExceptionTransitionRequest {
  readonly exception: WorkflowExceptionRecord;
  readonly targetStatus: WorkflowExceptionStatus;
  readonly principal: AuthPrincipal | null | undefined;
  readonly tenantContext: TenantContext | null | undefined;
  readonly targetTenantId: TenantId;
  readonly transitionedAtIso: string;
  readonly assignedActorId?: ActorId;
  readonly resolutionEvidenceRefs?: readonly string[];
  readonly resolutionNote?: string;
  readonly triggeredByRequestSubmissionOnly?: boolean;
}

export type ExceptionTransitionResult =
  | { readonly ok: true; readonly exception: WorkflowExceptionRecord; readonly isAuditPersisted: false }
  | { readonly ok: false; readonly code: WorkflowDenialCode; readonly reason: string };

export function transitionWorkflowException(
  request: ExceptionTransitionRequest,
): ExceptionTransitionResult {
  if (!verifyWorkflowExceptionRecord(request.exception)) {
    return Object.freeze({
      ok: false,
      code: 'EXCEPTION_EVIDENCE_TAMPERED',
      reason: 'Exception record integrity digest mismatch or malformed fields.',
    });
  }

  if (request.exception.tenantId !== request.targetTenantId) {
    return Object.freeze({
      ok: false,
      code: 'TENANT_MISMATCH',
      reason: 'Cannot transition exception across tenants.',
    });
  }

  const requiredPermission = EXCEPTION_TRANSITION_MATRIX[request.exception.status][request.targetStatus];
  if (requiredPermission === null) {
    return Object.freeze({
      ok: false,
      code: 'EXCEPTION_INVALID_TRANSITION',
      reason: `Transition from "${request.exception.status}" to "${request.targetStatus}" is not allowed.`,
    });
  }

  const auth = authorizeWorkflowAction({
    principal: request.principal,
    tenantContext: request.tenantContext,
    targetTenantId: request.targetTenantId,
    requiredPermission,
    actionName: `exception_${request.targetStatus}`,
    isStateMutating: true,
  });
  if (!auth.allowed) {
    return Object.freeze({
      ok: false,
      code:
        auth.code === 'PERMISSION_DENIED'
          ? 'EXCEPTION_UNAUTHORIZED_ACTION'
          : (auth.code as WorkflowDenialCode),
      reason: auth.reason,
    });
  }

  if (!isValidIso(request.transitionedAtIso)) {
    return Object.freeze({
      ok: false,
      code: 'INVALID_INPUT',
      reason: 'transitionedAtIso must be a valid UTC ISO-8601 timestamp.',
    });
  }

  const isClosing = request.targetStatus === 'resolved' || request.targetStatus === 'rejected';
  if (isClosing) {
    if (request.triggeredByRequestSubmissionOnly === true) {
      return Object.freeze({
        ok: false,
        code: 'REQUEST_SUBMISSION_CANNOT_CLOSE_EXCEPTION',
        reason: 'Exceptions cannot auto-close solely because an associated request was submitted.',
      });
    }
    const evidence = request.resolutionEvidenceRefs ?? [];
    if (evidence.length === 0 || !evidence.every(isValidId) || !isValidText(request.resolutionNote)) {
      return Object.freeze({
        ok: false,
        code: 'EXCEPTION_MISSING_EVIDENCE',
        reason: 'Closing an exception requires valid resolutionEvidenceRefs and a non-empty resolutionNote.',
      });
    }
  }

  let nextAssignedActorId = request.exception.assignedActorId;
  if (request.targetStatus === 'assigned') {
    if (!isValidId(request.assignedActorId)) {
      return Object.freeze({
        ok: false,
        code: 'INVALID_INPUT',
        reason: 'Transitioning to "assigned" requires a valid assignedActorId.',
      });
    }
    nextAssignedActorId = request.assignedActorId;
  }

  const base: Omit<WorkflowExceptionRecord, 'integrityDigest'> = {
    schemaVersion: SALESMAN_WORKFLOW_VERSION,
    tenantId: request.exception.tenantId,
    exceptionId: request.exception.exceptionId,
    affectedEntityType: request.exception.affectedEntityType,
    affectedEntityId: request.exception.affectedEntityId,
    reasonCode: request.exception.reasonCode,
    severity: request.exception.severity,
    status: request.targetStatus,
    openedByActorId: request.exception.openedByActorId,
    assignedActorId: nextAssignedActorId,
    requiredAction: request.exception.requiredAction,
    sourceEvidenceRefs: request.exception.sourceEvidenceRefs,
    resolutionEvidenceRefs: isClosing
      ? uniqueSortedStrings([...(request.resolutionEvidenceRefs ?? [])])
      : request.exception.resolutionEvidenceRefs,
    openedAtIso: request.exception.openedAtIso,
    updatedAtIso: request.transitionedAtIso,
    closedAtIso: isClosing ? request.transitionedAtIso : null,
    resolutionNote: isClosing ? request.resolutionNote!.trim() : request.exception.resolutionNote,
    isAuditPersisted: false,
  };

  return Object.freeze({
    ok: true,
    exception: Object.freeze({
      ...base,
      integrityDigest: computeCanonicalWorkflowDigest(buildExceptionDigestPayload(base)),
    }),
    isAuditPersisted: false,
  });
}

// ---------------------------------------------------------------------------
// 8. Fail-Closed Approval Execution Coordinator
// ---------------------------------------------------------------------------

export interface WorkflowApprovalPort {
  readonly isAvailable: boolean;
  readonly atomicityClaim: UnitOfWorkAtomicityClaim;
  /**
   * Atomically checks and marks an approval ID as consumed inside the active
   * transaction. Returns `false` if already consumed (preventing replay/races).
   */
  claimApprovalOnce(
    tx: TxHandle,
    tenantId: TenantId,
    approvalId: string,
    claimedByActorId: ActorId,
    claimedAtIso: string,
  ): Promise<boolean>;
  isApprovalConsumed(tx: TxHandle, tenantId: TenantId, approvalId: string): Promise<boolean>;
}

export const UNAVAILABLE_WORKFLOW_APPROVAL_PORT: WorkflowApprovalPort = Object.freeze({
  isAvailable: false,
  atomicityClaim: 'none_no_database',
  async claimApprovalOnce() {
    throw new Error('WorkflowApprovalPort unavailable: no authoritative database configured.');
  },
  async isApprovalConsumed() {
    throw new Error('WorkflowApprovalPort unavailable: no authoritative database configured.');
  },
});

export interface ExecuteApprovedActionRequest {
  readonly principal: AuthPrincipal | null | undefined;
  readonly tenantContext: TenantContext | null | undefined;
  readonly targetTenantId: TenantId;
  readonly idempotencyKey: string;
  readonly correlationId: string;
  readonly requiredPermission: PermissionCode;
  readonly actionName: string;
  readonly approval: WorkflowApprovalRecord;
  readonly expectedSubjectType: ExtendedApprovalSubjectType;
  readonly expectedSubjectId: string;
  readonly evaluatedAtIso: string;
}

export interface ExecuteApprovedActionResult {
  readonly ok: boolean;
  readonly code: 'EXECUTION_ELIGIBLE_NOT_POSTED' | WorkflowDenialCode;
  readonly reason: string;
  readonly driverKind: UnitOfWorkDriverKind;
  readonly atomicityClaim: UnitOfWorkAtomicityClaim;
  readonly orderedLocks: readonly CanonicalLockKey[];
  readonly mutationsPerformed: false;
  readonly directFinancialMutation: false;
  readonly directInventoryMutation: false;
  readonly realPostgresVerified: false;
  readonly isAuditPersisted: false;
  readonly isProductionReady: false;
}

/**
 * Coordinates canonical locks (`idempotency` → `approval` → `sales_order`),
 * authorization, approval revalidation, and atomic single-use consumption
 * through `TransactionalUnitOfWork`. Never posts financial or stock mutations.
 */
export class SalesmanWorkflowCoordinator {
  private readonly unitOfWork: TransactionalUnitOfWork;
  private readonly approvalPort: WorkflowApprovalPort;

  constructor(
    unitOfWork: TransactionalUnitOfWork,
    approvalPort: WorkflowApprovalPort = UNAVAILABLE_WORKFLOW_APPROVAL_PORT,
  ) {
    this.unitOfWork = unitOfWork;
    this.approvalPort = approvalPort;
  }

  async executeApprovedAction(
    request: ExecuteApprovedActionRequest,
  ): Promise<ExecuteApprovedActionResult> {
    const driverKind = this.unitOfWork.getDriverKind();
    const atomicityClaim = this.unitOfWork.getAtomicityClaim();

    const fail = (code: WorkflowDenialCode, reason: string, orderedLocks: readonly CanonicalLockKey[] = []) =>
      Object.freeze({
        ok: false,
        code,
        reason,
        driverKind,
        atomicityClaim,
        orderedLocks,
        mutationsPerformed: false as const,
        directFinancialMutation: false as const,
        directInventoryMutation: false as const,
        realPostgresVerified: false as const,
        isAuditPersisted: false as const,
        isProductionReady: false as const,
      });

    // 1. Server-enforced authorization before acquiring any locks.
    const auth = authorizeWorkflowAction({
      principal: request.principal,
      tenantContext: request.tenantContext,
      targetTenantId: request.targetTenantId,
      requiredPermission: request.requiredPermission,
      actionName: request.actionName,
      isStateMutating: true,
    });
    if (!auth.allowed) {
      return fail(auth.code as WorkflowDenialCode, auth.reason);
    }

    if (!isValidId(request.idempotencyKey) || !isValidId(request.correlationId)) {
      return fail('INVALID_INPUT', 'idempotencyKey and correlationId must be valid identifiers.');
    }

    // 2. Canonical deadlock-free lock order: idempotency → approval → sales_order.
    const orderedLocks = sortAndDedupeCanonicalLocks([
      createCanonicalLockKey('idempotency', request.targetTenantId, request.idempotencyKey),
      createCanonicalLockKey('approval', request.targetTenantId, request.approval.approvalId),
      createCanonicalLockKey('sales_order', request.targetTenantId, request.expectedSubjectId),
    ]);

    // 3. Fail closed when persistence port is unavailable.
    if (!this.approvalPort.isAvailable) {
      return fail(
        'PERSISTENCE_UNAVAILABLE',
        'WorkflowApprovalPort unavailable; cannot safely verify or consume single-use approval.',
        orderedLocks,
      );
    }

    // 4. Execute check-and-claim inside TransactionalUnitOfWork.
    const uowResult = await this.unitOfWork.runInTransaction(
      {
        tenantContext: request.tenantContext!,
        actorId: request.principal!.actorId,
        actorKind: request.principal!.actorKind,
        correlationId: request.correlationId,
        lockKeys: orderedLocks,
      },
      async (tx) => {
        const alreadyConsumed = await this.approvalPort.isApprovalConsumed(
          tx,
          request.targetTenantId,
          request.approval.approvalId,
        );
        const consumedSet = alreadyConsumed ? new Set([request.approval.approvalId]) : new Set<string>();

        const verification = evaluateAndVerifyApproval({
          record: request.approval,
          expectedTenantId: request.targetTenantId,
          expectedSubjectType: request.expectedSubjectType,
          expectedSubjectId: request.expectedSubjectId,
          expectedAction: request.actionName,
          executingActorId: request.principal!.actorId,
          evaluatedAtIso: request.evaluatedAtIso,
          consumedApprovalIds: consumedSet,
        });

        if (!verification.valid) {
          return { ok: false as const, code: verification.code as WorkflowDenialCode, reason: verification.reason };
        }

        const claimed = await this.approvalPort.claimApprovalOnce(
          tx,
          request.targetTenantId,
          request.approval.approvalId,
          request.principal!.actorId,
          request.evaluatedAtIso,
        );

        if (!claimed) {
          return {
            ok: false as const,
            code: 'APPROVAL_ALREADY_CONSUMED' as WorkflowDenialCode,
            reason: 'Concurrent approval consumption detected; only one execution may claim an approval.',
          };
        }

        return {
          ok: true as const,
          code: 'EXECUTION_ELIGIBLE_NOT_POSTED' as const,
          reason:
            'Approval verified and atomically claimed in transaction boundary. Downstream financial/inventory posting remains disabled.',
        };
      },
    );

    if (!uowResult.ok) {
      if (uowResult.code === 'NO_AUTHORITATIVE_DATABASE') {
        return fail('NO_AUTHORITATIVE_DATABASE', uowResult.message, orderedLocks);
      }
      if (uowResult.code === 'UNVERIFIED_TENANT_CONTEXT') {
        return fail('UNVERIFIED_TENANT_CONTEXT', uowResult.message, orderedLocks);
      }
      if (uowResult.code === 'AI_ACTOR_MUTATION_FORBIDDEN') {
        return fail('AI_ACTOR_FORBIDDEN', uowResult.message, orderedLocks);
      }
      return fail('PERSISTENCE_UNAVAILABLE', uowResult.message, orderedLocks);
    }

    if (!uowResult.value.ok) {
      return fail(uowResult.value.code, uowResult.value.reason, uowResult.orderedLocks);
    }

    return Object.freeze({
      ok: true,
      code: uowResult.value.code,
      reason: uowResult.value.reason,
      driverKind: uowResult.driverKind,
      atomicityClaim: uowResult.atomicityClaim,
      orderedLocks: uowResult.orderedLocks,
      mutationsPerformed: false,
      directFinancialMutation: false,
      directInventoryMutation: false,
      realPostgresVerified: false,
      isAuditPersisted: false,
      isProductionReady: false,
    });
  }
}
