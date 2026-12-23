/**
 * Shared Pure, Deterministic Security & Tenant-Isolation Contracts
 * for DISTROVA Phase 2 (P3.7.3-F).
 *
 * DB-agnostic, isomorphic, strictly pure, read-only, deterministic, and
 * non-mutating.
 *
 * Composes existing canonical DISTROVA authorities without duplicating them:
 * - Foundation Security (`security.ts`):
 *   `ActorId`, `ActorKind`, `AuthPrincipal`, `PermissionCode`,
 *   `RbacEvaluationResult`, `TenantContext`, `TenantId`,
 *   `evaluateGovernanceGuard`
 * - Foundation Constants (`constants.ts`): `DomainId`
 * - P3.6 (`warehouse.ts`):
 *   `WAREHOUSE_PERMISSIONS`, `WarehouseId`, `validateWarehouseId`
 * - P3.4 (`batchInventory.ts`): `validateBatchIdentifierStrict`
 * - P3.7.3-A (`locationContracts.ts`):
 *   `LocationHierarchyNode`, `LocationId`, `LocationType`,
 *   `getOwningWarehouseId`, `validateLocationNode`
 * - P3.7.3-B (`custodyAssignmentContracts.ts`):
 *   `CustodyAssignmentId`, `CustodyAssignmentRecord`,
 *   `validateCustodyAssignment`
 * - P3.7.3-C (`stockLocationCustodyRecords.ts`):
 *   `StockLocationCustodyRecord`, `StockLocationCustodyRecordId`,
 *   `validateStockLocationCustodyRecord`
 * - P3.7.2-B (`custodyContracts.ts`):
 *   `AllocationDispositionSnapshot`, `CustodyPhysicalLocation`,
 *   `ExclusiveCustodyClaim`, `validateCustodyPhysicalLocation`,
 *   `validateCustodyPositionRef`, `validateResponsibleCustodian`,
 *   `validateVehicleCustodyReference`
 * - P3.7.3-D / E (`availabilityClassificationContracts.ts`,
 *   `crossLocationConsistencyContracts.ts`):
 *   `TRACKED_UPSTREAM_CR_OBSERVATIONS`, `TRACKED_UPSTREAM_DR_OBSERVATIONS`
 *
 * STRICT SCOPE BOUNDARIES (P3.7.3-F):
 * - Pure, non-mutating security & tenant-isolation validation contracts ONLY.
 * - Does NOT create a second authentication, RBAC, location, custody, ledger,
 *   FEFO, reservation, or availability engine.
 * - Does NOT perform DB, schema, migration, API, UI, session, or persisted
 *   RBAC changes.
 * - Does NOT invent owner-policy defaults: `warehouseAccessGrant` is strictly
 *   caller-supplied and fail-closed (`MW-GAP-10` — missing or `'unavailable'`
 *   NEVER defaults to allow-all or a default warehouse).
 * - Does NOT silently resolve inherited findings (`OBS-CR-01`–`04`,
 *   `OBS-DR-01`–`04`, `OBS-ER-05`, `NOTE-EFR-01`). Defensively rejects
 *   cross-tenant `vehicleRef.tenantId` on `ExclusiveCustodyClaim`,
 *   `CustodyAssignmentRecord`, and `StockLocationCustodyRecord` without
 *   modifying upstream P3.7.2-B or P3.7.3-A–E contracts.
 * - Preserves `WAREHOUSE_POSTING_DISABLED` and all governance guards.
 */

import { TRACKED_UPSTREAM_CR_OBSERVATIONS } from './availabilityClassificationContracts.ts';
import { validateBatchIdentifierStrict } from './batchInventory.ts';
import { DomainId } from './constants.ts';
import { TRACKED_UPSTREAM_DR_OBSERVATIONS } from './crossLocationConsistencyContracts.ts';
import {
  validateCustodyAssignment,
  type CustodyAssignmentId,
  type CustodyAssignmentRecord,
} from './custodyAssignmentContracts.ts';
import {
  validateCustodyPhysicalLocation,
  validateCustodyPositionRef,
  validateResponsibleCustodian,
  validateVehicleCustodyReference,
  type AllocationDispositionSnapshot,
  type CustodyPhysicalLocation,
  type ExclusiveCustodyClaim,
} from './custodyContracts.ts';
import {
  getOwningWarehouseId,
  LocationType,
  validateLocationNode,
  type LocationHierarchyNode,
  type LocationId,
} from './locationContracts.ts';
import {
  ActorKind,
  evaluateGovernanceGuard,
  type AuthPrincipal,
  type PermissionCode,
  type RbacEvaluationResult,
  type TenantContext,
  type TenantId,
} from './security.ts';
import {
  validateStockLocationCustodyRecord,
  type StockLocationCustodyRecord,
  type StockLocationCustodyRecordId,
} from './stockLocationCustodyRecords.ts';
import {
  validateWarehouseId,
  WAREHOUSE_PERMISSIONS,
  type WarehouseId,
} from './warehouse.ts';

// ---------------------------------------------------------------------------
// Explicitly Unresolved Security & Tenant-Isolation Policies
// ---------------------------------------------------------------------------

/**
 * Owner policy decisions that remain explicitly UNRESOLVED.
 * None of these are defaulted, bypassed, or inferred by P3.7.3-F.
 */
export const UNRESOLVED_SECURITY_TENANT_POLICY_DECISIONS = Object.freeze([
  'warehouse_rbac_allowlist_source_policy',
  'cross_tenant_intercompany_transfer_policy',
  'service_account_warehouse_scope_policy',
  'header_tenant_trust_policy',
  'custody_override_approval_matrix',
  'legacy_unassigned_access_policy',
  'ai_agent_read_scope_policy',
  'warehouse_posting_activation',
] as const);

export type UnresolvedSecurityTenantPolicyDecision =
  (typeof UNRESOLVED_SECURITY_TENANT_POLICY_DECISIONS)[number];

/**
 * Honest consolidated tracking register for inherited upstream observations.
 * P3.7.3-F modifies zero upstream files, so every item remains explicitly OPEN
 * in its originating layer.
 */
export const TRACKED_UPSTREAM_SECURITY_OBSERVATIONS = Object.freeze({
  upstreamCR: TRACKED_UPSTREAM_CR_OBSERVATIONS,
  upstreamDR: TRACKED_UPSTREAM_DR_OBSERVATIONS,
  'OBS-ER-05': Object.freeze({
    status: 'open_deferred_low' as const,
    summary:
      'Low-severity E-R classification/documentation items remain deferred unchanged in E.',
  }),
  'NOTE-EFR-01': Object.freeze({
    status: 'open_upstream_in_p372b' as const,
    summary:
      'P3.7.2-B validateVehicleCustodianSeparation (custodyContracts.ts:1738–1773) does not cross-check vehicleRef.tenantId === custodian.tenantId on non-vehicle locations in ExclusiveCustodyClaim.',
    fLayerHandling:
      'Defensively rejected at the P3.7.3-F boundary via SEC_ISO_VEHICLE_TENANT_MISMATCH on ExclusiveCustodyClaim (all location kinds), CustodyAssignmentRecord, and StockLocationCustodyRecord without modifying P3.7.2-B.',
  }),
} as const);

// ---------------------------------------------------------------------------
// Strict Non-Claim Flags (Always False in Pure Contract Layer)
// ---------------------------------------------------------------------------

export interface SecurityTenantIsolationNonClaims {
  readonly isPersisted: false;
  readonly isAuthenticatedByServer: false;
  readonly isRbacEnforcedInDb: false;
  readonly isInventoryPosted: false;
  readonly grantsWarehouseAccessByDefault: false;
  readonly establishesFinalAuthorization: false;
}

const NON_CLAIMS: SecurityTenantIsolationNonClaims = Object.freeze({
  isPersisted: false,
  isAuthenticatedByServer: false,
  isRbacEnforcedInDb: false,
  isInventoryPosted: false,
  grantsWarehouseAccessByDefault: false,
  establishesFinalAuthorization: false,
});

// ---------------------------------------------------------------------------
// Stable Fail-Closed Error Codes & Issue Envelope
// ---------------------------------------------------------------------------

export enum SecurityIsolationErrorCode {
  ValidationError = 'SEC_ISO_VALIDATION_ERROR',
  UnknownField = 'SEC_ISO_UNKNOWN_FIELD',
  MalformedInput = 'SEC_ISO_MALFORMED_INPUT',
  InvalidPrincipal = 'SEC_ISO_INVALID_PRINCIPAL',
  InvalidTenantContext = 'SEC_ISO_INVALID_TENANT_CONTEXT',
  UntrustedTenantSource = 'SEC_ISO_UNTRUSTED_TENANT_SOURCE',
  MissingIdentity = 'SEC_ISO_MISSING_IDENTITY',
  CrossTenantDenied = 'SEC_ISO_CROSS_TENANT_DENIED',
  AiMutationDenied = 'SEC_ISO_AI_MUTATION_DENIED',
  PermissionDenied = 'SEC_ISO_PERMISSION_DENIED',
  WarehouseAccessUnavailable = 'SEC_ISO_WAREHOUSE_ACCESS_UNAVAILABLE',
  WarehouseAccessDenied = 'SEC_ISO_WAREHOUSE_ACCESS_DENIED',
  LegacyAccessUnconfigured = 'SEC_ISO_LEGACY_ACCESS_UNCONFIGURED',
  OwnershipConflict = 'SEC_ISO_OWNERSHIP_CONFLICT',
  VehicleTenantMismatch = 'SEC_ISO_VEHICLE_TENANT_MISMATCH',
  DuplicateId = 'SEC_ISO_DUPLICATE_ID',
  InvalidReference = 'SEC_ISO_INVALID_REFERENCE',
}

export interface SecurityIsolationIssue {
  readonly code: SecurityIsolationErrorCode;
  readonly scope:
    | 'request'
    | 'principal'
    | 'tenant_context'
    | 'governance'
    | 'warehouse_access'
    | 'location'
    | 'custody_assignment'
    | 'stock_location_record'
    | 'exclusive_claim'
    | 'disposition_snapshot';
  readonly recordId: string | null;
  readonly field: string | null;
  readonly expectedTenantId: TenantId | null;
  readonly actualTenantId: TenantId | null;
  readonly warehouseId: WarehouseId | null;
  readonly message: string;
}

// ---------------------------------------------------------------------------
// Explicit Caller-Supplied Warehouse Access Grant Contract (MW-GAP-10)
// ---------------------------------------------------------------------------

/**
 * Caller-supplied warehouse access scope reflecting `MW-GAP-10`:
 * - `'unavailable'` (or omitted/missing) ALWAYS fails closed with
 *   `SEC_ISO_WAREHOUSE_ACCESS_UNAVAILABLE` (matching `WAREHOUSE_ACCESS_UNAVAILABLE`).
 * - `'explicit_allowlist'` grants scope ONLY to the listed `WarehouseId`s for
 *   the exact `tenantId` from a `'server_verified_allowlist'` source.
 *
 * This pure contract NEVER populates, persists, or defaults an allowlist.
 */
export type WarehouseAccessGrant =
  | {
      readonly status: 'unavailable';
      readonly tenantId: TenantId;
      readonly source: 'unconfigured';
      readonly allowedWarehouseIds: readonly [];
      readonly isPersisted: false;
      readonly grantsWarehouseAccessByDefault: false;
    }
  | {
      readonly status: 'explicit_allowlist';
      readonly tenantId: TenantId;
      readonly source: 'server_verified_allowlist';
      readonly allowedWarehouseIds: readonly WarehouseId[];
      readonly isPersisted: false;
      readonly grantsWarehouseAccessByDefault: false;
    };

// ---------------------------------------------------------------------------
// Request & Result Contracts
// ---------------------------------------------------------------------------

export interface P373TenantScopeRequest {
  readonly principal: AuthPrincipal;
  readonly tenantContext: TenantContext;
  readonly targetTenantId: TenantId;
  readonly requiredPermission: PermissionCode;
  readonly isStateMutating: boolean;
  /**
   * Fail-closed warehouse access allowlist (`MW-GAP-10`).
   * Omitting this field or supplying `status: 'unavailable'` denies access.
   */
  readonly warehouseAccessGrant?: WarehouseAccessGrant | null;
  /**
   * Explicit opt-in for accessing `legacy_unassigned` records without a
   * warehouse binding. Defaults to `false` (fail-closed) while
   * `legacy_unassigned_access_policy` remains unresolved.
   */
  readonly allowLegacyUnassignedAccess?: boolean;
  /** Optional P3.7.3-A location nodes to validate for tenant/warehouse ownership. */
  readonly locationNodes?: readonly LocationHierarchyNode[];
  /** Optional P3.7.3-B custody assignments to validate for ownership consistency. */
  readonly custodyAssignments?: readonly CustodyAssignmentRecord[];
  /** Optional P3.7.3-C stock-location custody records to validate for ownership consistency. */
  readonly stockLocationRecords?: readonly StockLocationCustodyRecord[];
  /** Optional P3.7.2-B exclusive custody claims (incl. NOTE-EFR-01 vehicleRef tenant guard). */
  readonly exclusiveClaims?: readonly ExclusiveCustodyClaim[];
  /** Optional P3.7.2-B disposition snapshots to validate for tenant isolation. */
  readonly dispositionSnapshots?: readonly AllocationDispositionSnapshot[];
}

export interface P373TenantScopeCheckedCounts {
  readonly locationNodes: number;
  readonly custodyAssignments: number;
  readonly stockLocationRecords: number;
  readonly exclusiveClaims: number;
  readonly dispositionSnapshots: number;
}

export interface P373TenantScopeEvaluationResult extends SecurityTenantIsolationNonClaims {
  readonly allowed: boolean;
  readonly outcome: 'authorized_scope' | 'denied';
  readonly tenantId: TenantId | null;
  readonly governanceResult: RbacEvaluationResult | null;
  readonly authorizedWarehouseIds: readonly WarehouseId[];
  readonly checkedCounts: P373TenantScopeCheckedCounts;
  readonly issues: readonly SecurityIsolationIssue[];
}

export interface TenantScopedReferenceValidationResult<TValue>
  extends SecurityTenantIsolationNonClaims {
  readonly valid: boolean;
  readonly value: TValue | null;
  readonly tenantId: TenantId | null;
  readonly owningWarehouseId: WarehouseId | null;
  readonly issues: readonly SecurityIsolationIssue[];
}

// ---------------------------------------------------------------------------
// Internal Strict Pure Helpers (Zero Exceptions, UTF-16 Locale-Invariant)
// ---------------------------------------------------------------------------

const CONTROL_CHAR_PATTERN = /[\u0000-\u001F\u007F]/;
const PRINTABLE_ASCII_PERMISSION_SUFFIX = /^[\x21-\x7E]+$/;
const MAX_PERMISSION_LENGTH = 160;
const VALID_DOMAINS = new Set<string>(Object.values(DomainId));
const VALID_ACTOR_KINDS = new Set<string>(Object.values(ActorKind));
const VALID_WAREHOUSE_PERMISSION_VALUES = new Set<string>(Object.values(WAREHOUSE_PERMISSIONS));

const ALLOWED_REQUEST_KEYS = new Set([
  'principal',
  'tenantContext',
  'targetTenantId',
  'requiredPermission',
  'isStateMutating',
  'warehouseAccessGrant',
  'allowLegacyUnassignedAccess',
  'locationNodes',
  'custodyAssignments',
  'stockLocationRecords',
  'exclusiveClaims',
  'dispositionSnapshots',
]);

const ALLOWED_PRINCIPAL_KEYS = new Set([
  'actorId',
  'actorKind',
  'tenantId',
  'roleIds',
  'permissions',
]);

const ALLOWED_TENANT_CONTEXT_KEYS = new Set(['tenantId', 'isolationMode', 'source']);

const ALLOWED_WAREHOUSE_GRANT_KEYS = new Set([
  'status',
  'tenantId',
  'source',
  'allowedWarehouseIds',
  'isPersisted',
  'grantsWarehouseAccessByDefault',
]);

const ALLOWED_DISPOSITION_SNAPSHOT_KEYS = new Set([
  'tenantId',
  'transferId',
  'manifestId',
  'position',
  'dispatchedQty',
  'revision',
  'buckets',
  'nonSellableReceivedQty',
  'acceptedPendingAvailabilityQty',
  'sellableQtyEstablished',
  'excessDiscrepancies',
  'discrepancies',
  'history',
]);

const ALLOWED_EXCLUSIVE_CLAIM_KEYS = new Set([
  'claimId',
  'tenantId',
  'transferId',
  'position',
  'custodian',
  'location',
  'vehicleRef',
  'claimedQty',
  'exclusive',
  'custodyRecordId',
]);

function compareUtf16(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function deepFreeze<T>(value: T, seen = new WeakSet<object>()): T {
  if (value === null || typeof value !== 'object') {
    return value;
  }
  const obj = value as object;
  if (seen.has(obj)) {
    return value;
  }
  seen.add(obj);
  if (Array.isArray(obj)) {
    for (const item of obj) {
      deepFreeze(item, seen);
    }
  } else {
    for (const key of Object.keys(obj)) {
      deepFreeze((obj as Record<string, unknown>)[key], seen);
    }
  }
  return Object.freeze(value);
}

function isPlainObject(raw: unknown): raw is Record<string, unknown> {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    return false;
  }
  const proto = Object.getPrototypeOf(raw);
  return proto === Object.prototype || proto === null;
}

function safeString(raw: unknown): string | null {
  return typeof raw === 'string' && raw.length > 0 ? raw : null;
}

function makeIssue(
  code: SecurityIsolationErrorCode,
  scope: SecurityIsolationIssue['scope'],
  message: string,
  meta?: Partial<Omit<SecurityIsolationIssue, 'code' | 'scope' | 'message'>>,
): SecurityIsolationIssue {
  return Object.freeze({
    code,
    scope,
    recordId: meta?.recordId ?? null,
    field: meta?.field ?? null,
    expectedTenantId: meta?.expectedTenantId ?? null,
    actualTenantId: meta?.actualTenantId ?? null,
    warehouseId: meta?.warehouseId ?? null,
    message,
  });
}

function sortIssues(issues: readonly SecurityIsolationIssue[]): readonly SecurityIsolationIssue[] {
  return [...issues].sort((a, b) => {
    const ka = JSON.stringify([
      a.scope,
      a.code,
      a.recordId ?? '',
      a.field ?? '',
      a.warehouseId ?? '',
      a.actualTenantId ?? '',
      a.message,
    ]);
    const kb = JSON.stringify([
      b.scope,
      b.code,
      b.recordId ?? '',
      b.field ?? '',
      b.warehouseId ?? '',
      b.actualTenantId ?? '',
      b.message,
    ]);
    return compareUtf16(ka, kb);
  });
}

function checkAllowedKeys(
  obj: Record<string, unknown>,
  allowed: ReadonlySet<string>,
  scope: SecurityIsolationIssue['scope'],
  context: string,
  recordId: string | null = null,
): SecurityIsolationIssue[] {
  const found: SecurityIsolationIssue[] = [];
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) {
      found.push(
        makeIssue(
          SecurityIsolationErrorCode.UnknownField,
          scope,
          `Unexpected field "${key}" in ${context}.`,
          { field: key, recordId },
        ),
      );
    }
  }
  return found;
}

function validateStrictId(raw: unknown, fieldName: string): { valid: true; value: string } | { valid: false; message: string } {
  const res = validateBatchIdentifierStrict(raw, fieldName);
  if (!res.valid) {
    return { valid: false, message: res.message };
  }
  return { valid: true, value: res.value };
}

function validatePermissionCode(raw: unknown): { valid: true; value: PermissionCode } | { valid: false; message: string } {
  if (typeof raw !== 'string') {
    return { valid: false, message: 'PermissionCode must be a non-empty string.' };
  }
  if (
    raw.length === 0 ||
    raw.length > MAX_PERMISSION_LENGTH ||
    raw !== raw.trim() ||
    CONTROL_CHAR_PATTERN.test(raw) ||
    !PRINTABLE_ASCII_PERMISSION_SUFFIX.test(raw)
  ) {
    return { valid: false, message: 'PermissionCode contains invalid characters or length.' };
  }
  const colonIdx = raw.indexOf(':');
  if (colonIdx <= 0 || colonIdx === raw.length - 1) {
    return { valid: false, message: 'PermissionCode must match "<domain>:<action>".' };
  }
  const domain = raw.slice(0, colonIdx);
  if (!VALID_DOMAINS.has(domain)) {
    return { valid: false, message: `PermissionCode domain "${domain}" is not recognized.` };
  }
  // Sanity-check warehouse permissions are canonically recognized if prefix matches.
  if (raw.startsWith(`${DomainId.CoreDistribution}:warehouse:`) && !VALID_WAREHOUSE_PERMISSION_VALUES.has(raw)) {
    return { valid: false, message: `Warehouse permission "${raw}" is not in WAREHOUSE_PERMISSIONS.` };
  }
  return { valid: true, value: raw as PermissionCode };
}

function validatePrincipal(
  raw: unknown,
  issues: SecurityIsolationIssue[],
): AuthPrincipal | null {
  if (!isPlainObject(raw)) {
    issues.push(
      makeIssue(
        SecurityIsolationErrorCode.InvalidPrincipal,
        'principal',
        'AuthPrincipal must be a plain object.',
      ),
    );
    return null;
  }
  issues.push(...checkAllowedKeys(raw, ALLOWED_PRINCIPAL_KEYS, 'principal', 'AuthPrincipal'));

  const actorIdRes = validateStrictId(raw.actorId, 'principal.actorId');
  if (!actorIdRes.valid) {
    issues.push(
      makeIssue(SecurityIsolationErrorCode.MissingIdentity, 'principal', actorIdRes.message, {
        field: 'actorId',
      }),
    );
  }
  if (typeof raw.actorKind !== 'string' || !VALID_ACTOR_KINDS.has(raw.actorKind)) {
    issues.push(
      makeIssue(
        SecurityIsolationErrorCode.InvalidPrincipal,
        'principal',
        'principal.actorKind must be a supported ActorKind.',
        { field: 'actorKind' },
      ),
    );
  }
  const tenantIdRes = validateStrictId(raw.tenantId, 'principal.tenantId');
  if (!tenantIdRes.valid) {
    issues.push(
      makeIssue(SecurityIsolationErrorCode.MissingIdentity, 'principal', tenantIdRes.message, {
        field: 'tenantId',
      }),
    );
  }

  const roleIds: string[] = [];
  if (!Array.isArray(raw.roleIds)) {
    issues.push(
      makeIssue(
        SecurityIsolationErrorCode.InvalidPrincipal,
        'principal',
        'principal.roleIds must be an array.',
        { field: 'roleIds' },
      ),
    );
  } else {
    for (let i = 0; i < raw.roleIds.length; i++) {
      const rRes = validateStrictId(raw.roleIds[i], `principal.roleIds[${i}]`);
      if (!rRes.valid) {
        issues.push(
          makeIssue(SecurityIsolationErrorCode.InvalidPrincipal, 'principal', rRes.message, {
            field: `roleIds[${i}]`,
          }),
        );
      } else {
        roleIds.push(rRes.value);
      }
    }
  }

  const permissions: PermissionCode[] = [];
  if (!Array.isArray(raw.permissions)) {
    issues.push(
      makeIssue(
        SecurityIsolationErrorCode.InvalidPrincipal,
        'principal',
        'principal.permissions must be an array.',
        { field: 'permissions' },
      ),
    );
  } else {
    for (let i = 0; i < raw.permissions.length; i++) {
      const pRes = validatePermissionCode(raw.permissions[i]);
      if (!pRes.valid) {
        issues.push(
          makeIssue(
            SecurityIsolationErrorCode.InvalidPrincipal,
            'principal',
            `principal.permissions[${i}]: ${pRes.message}`,
            { field: `permissions[${i}]` },
          ),
        );
      } else {
        permissions.push(pRes.value);
      }
    }
  }

  if (
    !actorIdRes.valid ||
    typeof raw.actorKind !== 'string' ||
    !VALID_ACTOR_KINDS.has(raw.actorKind) ||
    !tenantIdRes.valid ||
    !Array.isArray(raw.roleIds) ||
    !Array.isArray(raw.permissions)
  ) {
    return null;
  }

  return {
    actorId: actorIdRes.value,
    actorKind: raw.actorKind as ActorKind,
    tenantId: tenantIdRes.value,
    roleIds,
    permissions,
  };
}

function validateTenantContext(
  raw: unknown,
  targetTenantId: TenantId | null,
  principalTenantId: TenantId | null,
  issues: SecurityIsolationIssue[],
): TenantContext | null {
  if (!isPlainObject(raw)) {
    issues.push(
      makeIssue(
        SecurityIsolationErrorCode.InvalidTenantContext,
        'tenant_context',
        'TenantContext must be a plain object.',
      ),
    );
    return null;
  }
  issues.push(
    ...checkAllowedKeys(raw, ALLOWED_TENANT_CONTEXT_KEYS, 'tenant_context', 'TenantContext'),
  );

  const tenantRes = validateStrictId(raw.tenantId, 'tenantContext.tenantId');
  if (!tenantRes.valid) {
    issues.push(
      makeIssue(SecurityIsolationErrorCode.MissingIdentity, 'tenant_context', tenantRes.message, {
        field: 'tenantId',
        expectedTenantId: targetTenantId,
      }),
    );
  }
  if (raw.isolationMode !== 'strict_row_scoped') {
    issues.push(
      makeIssue(
        SecurityIsolationErrorCode.InvalidTenantContext,
        'tenant_context',
        'tenantContext.isolationMode must be "strict_row_scoped".',
        { field: 'isolationMode' },
      ),
    );
  }
  if (raw.source === 'header_unverified') {
    issues.push(
      makeIssue(
        SecurityIsolationErrorCode.UntrustedTenantSource,
        'tenant_context',
        'Unverified header tenant source ("header_unverified") is rejected; authenticated token source required.',
        {
          field: 'source',
          expectedTenantId: targetTenantId,
          actualTenantId: tenantRes.valid ? tenantRes.value : null,
        },
      ),
    );
  } else if (raw.source !== 'auth_token') {
    issues.push(
      makeIssue(
        SecurityIsolationErrorCode.InvalidTenantContext,
        'tenant_context',
        'tenantContext.source must be "auth_token" or "header_unverified".',
        { field: 'source' },
      ),
    );
  }

  if (tenantRes.valid) {
    if (targetTenantId !== null && tenantRes.value !== targetTenantId) {
      issues.push(
        makeIssue(
          SecurityIsolationErrorCode.CrossTenantDenied,
          'tenant_context',
          `tenantContext.tenantId ("${tenantRes.value}") does not match targetTenantId ("${targetTenantId}").`,
          {
            field: 'tenantId',
            expectedTenantId: targetTenantId,
            actualTenantId: tenantRes.value,
          },
        ),
      );
    }
    if (principalTenantId !== null && tenantRes.value !== principalTenantId) {
      issues.push(
        makeIssue(
          SecurityIsolationErrorCode.CrossTenantDenied,
          'tenant_context',
          `tenantContext.tenantId ("${tenantRes.value}") does not match principal.tenantId ("${principalTenantId}").`,
          {
            field: 'tenantId',
            expectedTenantId: principalTenantId,
            actualTenantId: tenantRes.value,
          },
        ),
      );
    }
  }

  if (
    !tenantRes.valid ||
    raw.isolationMode !== 'strict_row_scoped' ||
    raw.source !== 'auth_token'
  ) {
    return null;
  }

  return {
    tenantId: tenantRes.value,
    isolationMode: 'strict_row_scoped',
    source: 'auth_token',
  };
}

function validateWarehouseAccessGrant(
  raw: unknown,
  targetTenantId: TenantId | null,
  issues: SecurityIsolationIssue[],
): { readonly available: boolean; readonly allowedWarehouseIds: readonly WarehouseId[] } {
  if (raw === undefined || raw === null) {
    issues.push(
      makeIssue(
        SecurityIsolationErrorCode.WarehouseAccessUnavailable,
        'warehouse_access',
        'Warehouse access grant is missing; failing closed per MW-GAP-10 (WAREHOUSE_ACCESS_UNAVAILABLE).',
        { expectedTenantId: targetTenantId },
      ),
    );
    return { available: false, allowedWarehouseIds: [] };
  }

  if (!isPlainObject(raw)) {
    issues.push(
      makeIssue(
        SecurityIsolationErrorCode.MalformedInput,
        'warehouse_access',
        'warehouseAccessGrant must be a plain object.',
        { expectedTenantId: targetTenantId },
      ),
    );
    return { available: false, allowedWarehouseIds: [] };
  }

  issues.push(
    ...checkAllowedKeys(
      raw,
      ALLOWED_WAREHOUSE_GRANT_KEYS,
      'warehouse_access',
      'WarehouseAccessGrant',
    ),
  );

  if (raw.isPersisted !== false || raw.grantsWarehouseAccessByDefault !== false) {
    issues.push(
      makeIssue(
        SecurityIsolationErrorCode.ValidationError,
        'warehouse_access',
        'WarehouseAccessGrant non-claim flags (isPersisted, grantsWarehouseAccessByDefault) must be strictly false.',
        { expectedTenantId: targetTenantId },
      ),
    );
  }

  const grantTenantRes = validateStrictId(raw.tenantId, 'warehouseAccessGrant.tenantId');
  if (!grantTenantRes.valid) {
    issues.push(
      makeIssue(
        SecurityIsolationErrorCode.MissingIdentity,
        'warehouse_access',
        grantTenantRes.message,
        { field: 'tenantId', expectedTenantId: targetTenantId },
      ),
    );
  } else if (targetTenantId !== null && grantTenantRes.value !== targetTenantId) {
    issues.push(
      makeIssue(
        SecurityIsolationErrorCode.CrossTenantDenied,
        'warehouse_access',
        `warehouseAccessGrant.tenantId ("${grantTenantRes.value}") does not match targetTenantId ("${targetTenantId}").`,
        {
          field: 'tenantId',
          expectedTenantId: targetTenantId,
          actualTenantId: grantTenantRes.value,
        },
      ),
    );
  }

  if (raw.status === 'unavailable') {
    issues.push(
      makeIssue(
        SecurityIsolationErrorCode.WarehouseAccessUnavailable,
        'warehouse_access',
        'Warehouse access allowlist is unavailable; failing closed per MW-GAP-10 (WAREHOUSE_ACCESS_UNAVAILABLE).',
        {
          field: 'status',
          expectedTenantId: targetTenantId,
          actualTenantId: grantTenantRes.valid ? grantTenantRes.value : null,
        },
      ),
    );
    return { available: false, allowedWarehouseIds: [] };
  }

  if (raw.status !== 'explicit_allowlist' || raw.source !== 'server_verified_allowlist') {
    issues.push(
      makeIssue(
        SecurityIsolationErrorCode.WarehouseAccessUnavailable,
        'warehouse_access',
        'warehouseAccessGrant must specify status "explicit_allowlist" with source "server_verified_allowlist" (or "unavailable").',
        { field: 'source', expectedTenantId: targetTenantId },
      ),
    );
    return { available: false, allowedWarehouseIds: [] };
  }

  if (!Array.isArray(raw.allowedWarehouseIds)) {
    issues.push(
      makeIssue(
        SecurityIsolationErrorCode.MalformedInput,
        'warehouse_access',
        'warehouseAccessGrant.allowedWarehouseIds must be an array.',
        { field: 'allowedWarehouseIds', expectedTenantId: targetTenantId },
      ),
    );
    return { available: false, allowedWarehouseIds: [] };
  }

  const seen = new Set<string>();
  const validated: WarehouseId[] = [];
  for (let i = 0; i < raw.allowedWarehouseIds.length; i++) {
    const widRes = validateWarehouseId(
      raw.allowedWarehouseIds[i],
      `warehouseAccessGrant.allowedWarehouseIds[${i}]`,
    );
    if (!widRes.valid) {
      issues.push(
        makeIssue(
          SecurityIsolationErrorCode.InvalidReference,
          'warehouse_access',
          widRes.message,
          { field: `allowedWarehouseIds[${i}]`, expectedTenantId: targetTenantId },
        ),
      );
      continue;
    }
    if (seen.has(widRes.value)) {
      issues.push(
        makeIssue(
          SecurityIsolationErrorCode.DuplicateId,
          'warehouse_access',
          `Duplicate warehouseId "${widRes.value}" in warehouseAccessGrant.allowedWarehouseIds.`,
          {
            field: `allowedWarehouseIds[${i}]`,
            warehouseId: widRes.value,
            expectedTenantId: targetTenantId,
          },
        ),
      );
      continue;
    }
    seen.add(widRes.value);
    validated.push(widRes.value);
  }

  validated.sort(compareUtf16);
  return {
    available: grantTenantRes.valid && (targetTenantId === null || grantTenantRes.value === targetTenantId),
    allowedWarehouseIds: validated,
  };
}

function checkWarehouseAuthorized(
  warehouseId: WarehouseId,
  allowedSet: ReadonlySet<string>,
  grantAvailable: boolean,
  scope: SecurityIsolationIssue['scope'],
  recordId: string | null,
  targetTenantId: TenantId | null,
  issues: SecurityIsolationIssue[],
): void {
  if (!grantAvailable) {
    // Already recorded WAREHOUSE_ACCESS_UNAVAILABLE once at grant scope.
    return;
  }
  if (!allowedSet.has(warehouseId)) {
    issues.push(
      makeIssue(
        SecurityIsolationErrorCode.WarehouseAccessDenied,
        scope,
        `Principal is not authorized for warehouseId "${warehouseId}".`,
        {
          recordId,
          warehouseId,
          expectedTenantId: targetTenantId,
          field: 'warehouseId',
        },
      ),
    );
  }
}

function extractWarehouseIdFromCustodyLocation(
  location: CustodyPhysicalLocation,
): { readonly tenantId: TenantId; readonly warehouseId: WarehouseId | null } {
  switch (location.kind) {
    case 'origin_warehouse':
    case 'destination_warehouse':
    case 'receiving_inspection':
    case 'quarantine':
      return {
        tenantId: location.warehouse.tenantId,
        warehouseId: location.warehouse.warehouseId,
      };
    case 'in_transit':
    case 'vehicle':
      return { tenantId: location.tenantId, warehouseId: null };
  }
}

// ---------------------------------------------------------------------------
// Focused Single-Record Tenant-Scoped Reference Validators
// ---------------------------------------------------------------------------

/**
 * Pure tenant-scoped validator for a single P3.7.3-A `LocationHierarchyNode`.
 * Reuses `validateLocationNode` and enforces `targetTenantId`, optional
 * `allowedWarehouseIds`, and fail-closed `legacy_unassigned` access.
 */
export function validateTenantScopedLocationReference(
  rawNode: unknown,
  options: {
    readonly targetTenantId: TenantId;
    readonly allowedWarehouseIds?: readonly WarehouseId[] | null;
    readonly allowLegacyUnassignedAccess?: boolean;
  },
): TenantScopedReferenceValidationResult<LocationHierarchyNode> {
  const issues: SecurityIsolationIssue[] = [];
  if (!isPlainObject(options)) {
    issues.push(
      makeIssue(
        SecurityIsolationErrorCode.MalformedInput,
        'request',
        'options must be a plain object.',
      ),
    );
    return deepFreeze({
      ...NON_CLAIMS,
      valid: false,
      value: null,
      tenantId: null,
      owningWarehouseId: null,
      issues: sortIssues(issues),
    });
  }

  const targetRes = validateStrictId(options.targetTenantId, 'options.targetTenantId');
  if (!targetRes.valid) {
    issues.push(
      makeIssue(SecurityIsolationErrorCode.MissingIdentity, 'request', targetRes.message, {
        field: 'targetTenantId',
      }),
    );
    return deepFreeze({
      ...NON_CLAIMS,
      valid: false,
      value: null,
      tenantId: null,
      owningWarehouseId: null,
      issues: sortIssues(issues),
    });
  }
  const targetTenantId = targetRes.value;

  const rawId = isPlainObject(rawNode) ? safeString(rawNode.locationId) : null;
  const rawTenant = isPlainObject(rawNode) ? safeString(rawNode.tenantId) : null;

  if (!isPlainObject(rawNode)) {
    issues.push(
      makeIssue(
        SecurityIsolationErrorCode.MalformedInput,
        'location',
        'Location node must be a plain object.',
        { expectedTenantId: targetTenantId },
      ),
    );
    return deepFreeze({
      ...NON_CLAIMS,
      valid: false,
      value: null,
      tenantId: targetTenantId,
      owningWarehouseId: null,
      issues: sortIssues(issues),
    });
  }

  // First check explicit cross-tenant mismatches on top-level & nested warehouse ref.
  if (rawTenant !== null && rawTenant !== targetTenantId) {
    issues.push(
      makeIssue(
        SecurityIsolationErrorCode.CrossTenantDenied,
        'location',
        `Location node "${rawId ?? '<unknown>'}" belongs to tenant "${rawTenant}", not "${targetTenantId}".`,
        {
          recordId: rawId,
          field: 'tenantId',
          expectedTenantId: targetTenantId,
          actualTenantId: rawTenant,
        },
      ),
    );
  }
  if (isPlainObject(rawNode.warehouse)) {
    const whTenant = safeString(rawNode.warehouse.tenantId);
    if (whTenant !== null && whTenant !== targetTenantId) {
      issues.push(
        makeIssue(
          SecurityIsolationErrorCode.CrossTenantDenied,
          'location',
          `Location node "${rawId ?? '<unknown>'}" references warehouse owned by tenant "${whTenant}", not "${targetTenantId}".`,
          {
            recordId: rawId,
            field: 'warehouse.tenantId',
            expectedTenantId: targetTenantId,
            actualTenantId: whTenant,
            warehouseId: safeString(rawNode.warehouse.warehouseId) as WarehouseId | null,
          },
        ),
      );
    }
  }

  const nodeRes = validateLocationNode(rawNode, targetTenantId);
  if (!nodeRes.valid) {
    const mappedCode =
      nodeRes.code === 'LOCATION_TENANT_MISMATCH'
        ? SecurityIsolationErrorCode.CrossTenantDenied
        : SecurityIsolationErrorCode.InvalidReference;
    // Avoid duplicating identical cross-tenant message when already captured cleanly.
    if (issues.length === 0 || mappedCode !== SecurityIsolationErrorCode.CrossTenantDenied) {
      issues.push(
        makeIssue(mappedCode, 'location', nodeRes.message, {
          recordId: rawId,
          expectedTenantId: targetTenantId,
          actualTenantId: rawTenant,
        }),
      );
    }
    return deepFreeze({
      ...NON_CLAIMS,
      valid: false,
      value: null,
      tenantId: targetTenantId,
      owningWarehouseId: null,
      issues: sortIssues(issues),
    });
  }

  const node = nodeRes.value;
  const owningWarehouseId = getOwningWarehouseId(node);

  if (node.locationType === LocationType.LegacyUnassigned && options.allowLegacyUnassignedAccess !== true) {
    issues.push(
      makeIssue(
        SecurityIsolationErrorCode.LegacyAccessUnconfigured,
        'location',
        `Access to legacy_unassigned location "${node.locationId}" requires explicit opt-in while legacy_unassigned_access_policy is unresolved.`,
        {
          recordId: node.locationId,
          field: 'locationType',
          expectedTenantId: targetTenantId,
          actualTenantId: node.tenantId,
        },
      ),
    );
  }

  if (owningWarehouseId !== null && options.allowedWarehouseIds !== undefined) {
    if (options.allowedWarehouseIds === null || !Array.isArray(options.allowedWarehouseIds)) {
      issues.push(
        makeIssue(
          SecurityIsolationErrorCode.WarehouseAccessUnavailable,
          'warehouse_access',
          'allowedWarehouseIds is unavailable; failing closed.',
          {
            recordId: node.locationId,
            warehouseId: owningWarehouseId,
            expectedTenantId: targetTenantId,
          },
        ),
      );
    } else if (!options.allowedWarehouseIds.includes(owningWarehouseId)) {
      issues.push(
        makeIssue(
          SecurityIsolationErrorCode.WarehouseAccessDenied,
          'location',
          `Warehouse "${owningWarehouseId}" for location "${node.locationId}" is not authorized.`,
          {
            recordId: node.locationId,
            warehouseId: owningWarehouseId,
            expectedTenantId: targetTenantId,
          },
        ),
      );
    }
  }

  return deepFreeze({
    ...NON_CLAIMS,
    valid: issues.length === 0,
    value: issues.length === 0 ? node : null,
    tenantId: targetTenantId,
    owningWarehouseId,
    issues: sortIssues(issues),
  });
}

/**
 * Pure tenant-scoped validator for a single P3.7.3-B `CustodyAssignmentRecord`.
 * Reuses `validateCustodyAssignment` and enforces tenant consistency across
 * `tenantId`, `warehouse`, `custodian`, `vehicleRef`, and `driverAssignment`.
 */
export function validateTenantScopedCustodyAssignmentReference(
  rawAssignment: unknown,
  options: {
    readonly targetTenantId: TenantId;
    readonly locationNode?: unknown;
    readonly allowedWarehouseIds?: readonly WarehouseId[] | null;
  },
): TenantScopedReferenceValidationResult<CustodyAssignmentRecord> {
  const issues: SecurityIsolationIssue[] = [];
  if (!isPlainObject(options)) {
    issues.push(
      makeIssue(SecurityIsolationErrorCode.MalformedInput, 'request', 'options must be a plain object.'),
    );
    return deepFreeze({
      ...NON_CLAIMS,
      valid: false,
      value: null,
      tenantId: null,
      owningWarehouseId: null,
      issues: sortIssues(issues),
    });
  }

  const targetRes = validateStrictId(options.targetTenantId, 'options.targetTenantId');
  if (!targetRes.valid) {
    issues.push(
      makeIssue(SecurityIsolationErrorCode.MissingIdentity, 'request', targetRes.message, {
        field: 'targetTenantId',
      }),
    );
    return deepFreeze({
      ...NON_CLAIMS,
      valid: false,
      value: null,
      tenantId: null,
      owningWarehouseId: null,
      issues: sortIssues(issues),
    });
  }
  const targetTenantId = targetRes.value;

  if (!isPlainObject(rawAssignment)) {
    issues.push(
      makeIssue(
        SecurityIsolationErrorCode.MalformedInput,
        'custody_assignment',
        'Custody assignment must be a plain object.',
        { expectedTenantId: targetTenantId },
      ),
    );
    return deepFreeze({
      ...NON_CLAIMS,
      valid: false,
      value: null,
      tenantId: targetTenantId,
      owningWarehouseId: null,
      issues: sortIssues(issues),
    });
  }

  const recordId = safeString(rawAssignment.assignmentId);
  const rawTenant = safeString(rawAssignment.tenantId);

  if (rawTenant !== null && rawTenant !== targetTenantId) {
    issues.push(
      makeIssue(
        SecurityIsolationErrorCode.CrossTenantDenied,
        'custody_assignment',
        `Custody assignment "${recordId ?? '<unknown>'}" belongs to tenant "${rawTenant}", not "${targetTenantId}".`,
        { recordId, field: 'tenantId', expectedTenantId: targetTenantId, actualTenantId: rawTenant },
      ),
    );
  }

  if (isPlainObject(rawAssignment.warehouse)) {
    const whTenant = safeString(rawAssignment.warehouse.tenantId);
    if (whTenant !== null && whTenant !== targetTenantId) {
      issues.push(
        makeIssue(
          SecurityIsolationErrorCode.CrossTenantDenied,
          'custody_assignment',
          `Custody assignment "${recordId ?? '<unknown>'}" references warehouse in tenant "${whTenant}".`,
          {
            recordId,
            field: 'warehouse.tenantId',
            expectedTenantId: targetTenantId,
            actualTenantId: whTenant,
            warehouseId: safeString(rawAssignment.warehouse.warehouseId) as WarehouseId | null,
          },
        ),
      );
    }
  }

  if (isPlainObject(rawAssignment.custodian)) {
    const cTenant = safeString(rawAssignment.custodian.tenantId);
    if (cTenant !== null && cTenant !== targetTenantId) {
      issues.push(
        makeIssue(
          SecurityIsolationErrorCode.CrossTenantDenied,
          'custody_assignment',
          `Custody assignment "${recordId ?? '<unknown>'}" references custodian in tenant "${cTenant}".`,
          {
            recordId,
            field: 'custodian.tenantId',
            expectedTenantId: targetTenantId,
            actualTenantId: cTenant,
          },
        ),
      );
    }
  }

  if (isPlainObject(rawAssignment.vehicleRef)) {
    const vTenant = safeString(rawAssignment.vehicleRef.tenantId);
    if (vTenant !== null && vTenant !== targetTenantId) {
      issues.push(
        makeIssue(
          SecurityIsolationErrorCode.VehicleTenantMismatch,
          'custody_assignment',
          `Custody assignment "${recordId ?? '<unknown>'}" references vehicleRef in tenant "${vTenant}".`,
          {
            recordId,
            field: 'vehicleRef.tenantId',
            expectedTenantId: targetTenantId,
            actualTenantId: vTenant,
          },
        ),
      );
    }
  }

  if (isPlainObject(rawAssignment.driverAssignment)) {
    const dTenant = safeString(rawAssignment.driverAssignment.tenantId);
    if (dTenant !== null && dTenant !== targetTenantId) {
      issues.push(
        makeIssue(
          SecurityIsolationErrorCode.CrossTenantDenied,
          'custody_assignment',
          `Custody assignment "${recordId ?? '<unknown>'}" references driverAssignment in tenant "${dTenant}".`,
          {
            recordId,
            field: 'driverAssignment.tenantId',
            expectedTenantId: targetTenantId,
            actualTenantId: dTenant,
          },
        ),
      );
    }
  }

  const res = validateCustodyAssignment(rawAssignment, {
    expectedTenantId: targetTenantId,
    ...(options.locationNode !== undefined ? { locationNode: options.locationNode } : {}),
  });

  if (!res.valid) {
    const mappedCode =
      res.code === 'CUSTODY_ASSIGNMENT_TENANT_MISMATCH'
        ? SecurityIsolationErrorCode.CrossTenantDenied
        : SecurityIsolationErrorCode.InvalidReference;
    if (issues.length === 0 || mappedCode !== SecurityIsolationErrorCode.CrossTenantDenied) {
      issues.push(
        makeIssue(mappedCode, 'custody_assignment', res.message, {
          recordId,
          expectedTenantId: targetTenantId,
          actualTenantId: rawTenant,
        }),
      );
    }
    return deepFreeze({
      ...NON_CLAIMS,
      valid: false,
      value: null,
      tenantId: targetTenantId,
      owningWarehouseId: null,
      issues: sortIssues(issues),
    });
  }

  const assignment = res.value;
  const owningWarehouseId = assignment.warehouse?.warehouseId ?? null;

  if (owningWarehouseId !== null && options.allowedWarehouseIds !== undefined) {
    if (options.allowedWarehouseIds === null || !Array.isArray(options.allowedWarehouseIds)) {
      issues.push(
        makeIssue(
          SecurityIsolationErrorCode.WarehouseAccessUnavailable,
          'warehouse_access',
          'allowedWarehouseIds is unavailable; failing closed.',
          {
            recordId: assignment.assignmentId,
            warehouseId: owningWarehouseId,
            expectedTenantId: targetTenantId,
          },
        ),
      );
    } else if (!options.allowedWarehouseIds.includes(owningWarehouseId)) {
      issues.push(
        makeIssue(
          SecurityIsolationErrorCode.WarehouseAccessDenied,
          'custody_assignment',
          `Warehouse "${owningWarehouseId}" for custody assignment "${assignment.assignmentId}" is not authorized.`,
          {
            recordId: assignment.assignmentId,
            warehouseId: owningWarehouseId,
            expectedTenantId: targetTenantId,
          },
        ),
      );
    }
  }

  return deepFreeze({
    ...NON_CLAIMS,
    valid: issues.length === 0,
    value: issues.length === 0 ? assignment : null,
    tenantId: targetTenantId,
    owningWarehouseId,
    issues: sortIssues(issues),
  });
}

/**
 * Pure tenant-scoped validator for a single P3.7.3-C `StockLocationCustodyRecord`.
 * Reuses `validateStockLocationCustodyRecord` and enforces tenant/warehouse
 * consistency across `tenantId`, `warehouseAttribution`, `position`,
 * `custodyLink.custodian`, and `custodyLink.vehicleRef`.
 */
export function validateTenantScopedStockLocationRecordReference(
  rawRecord: unknown,
  options: {
    readonly targetTenantId: TenantId;
    readonly locationNode?: unknown;
    readonly custodyAssignment?: unknown;
    readonly allowedWarehouseIds?: readonly WarehouseId[] | null;
    readonly allowLegacyUnassignedAccess?: boolean;
  },
): TenantScopedReferenceValidationResult<StockLocationCustodyRecord> {
  const issues: SecurityIsolationIssue[] = [];
  if (!isPlainObject(options)) {
    issues.push(
      makeIssue(SecurityIsolationErrorCode.MalformedInput, 'request', 'options must be a plain object.'),
    );
    return deepFreeze({
      ...NON_CLAIMS,
      valid: false,
      value: null,
      tenantId: null,
      owningWarehouseId: null,
      issues: sortIssues(issues),
    });
  }

  const targetRes = validateStrictId(options.targetTenantId, 'options.targetTenantId');
  if (!targetRes.valid) {
    issues.push(
      makeIssue(SecurityIsolationErrorCode.MissingIdentity, 'request', targetRes.message, {
        field: 'targetTenantId',
      }),
    );
    return deepFreeze({
      ...NON_CLAIMS,
      valid: false,
      value: null,
      tenantId: null,
      owningWarehouseId: null,
      issues: sortIssues(issues),
    });
  }
  const targetTenantId = targetRes.value;

  if (!isPlainObject(rawRecord)) {
    issues.push(
      makeIssue(
        SecurityIsolationErrorCode.MalformedInput,
        'stock_location_record',
        'StockLocationCustodyRecord must be a plain object.',
        { expectedTenantId: targetTenantId },
      ),
    );
    return deepFreeze({
      ...NON_CLAIMS,
      valid: false,
      value: null,
      tenantId: targetTenantId,
      owningWarehouseId: null,
      issues: sortIssues(issues),
    });
  }

  const recordId = safeString(rawRecord.recordId);
  const rawTenant = safeString(rawRecord.tenantId);

  if (rawTenant !== null && rawTenant !== targetTenantId) {
    issues.push(
      makeIssue(
        SecurityIsolationErrorCode.CrossTenantDenied,
        'stock_location_record',
        `StockLocationCustodyRecord "${recordId ?? '<unknown>'}" belongs to tenant "${rawTenant}", not "${targetTenantId}".`,
        { recordId, field: 'tenantId', expectedTenantId: targetTenantId, actualTenantId: rawTenant },
      ),
    );
  }

  if (isPlainObject(rawRecord.position)) {
    const pTenant = safeString(rawRecord.position.tenantId);
    if (pTenant !== null && pTenant !== targetTenantId) {
      issues.push(
        makeIssue(
          SecurityIsolationErrorCode.CrossTenantDenied,
          'stock_location_record',
          `StockLocationCustodyRecord "${recordId ?? '<unknown>'}" position belongs to tenant "${pTenant}".`,
          {
            recordId,
            field: 'position.tenantId',
            expectedTenantId: targetTenantId,
            actualTenantId: pTenant,
          },
        ),
      );
    }
  }

  if (
    isPlainObject(rawRecord.warehouseAttribution) &&
    rawRecord.warehouseAttribution.mode === 'attributed' &&
    isPlainObject(rawRecord.warehouseAttribution.warehouseRef)
  ) {
    const wTenant = safeString(rawRecord.warehouseAttribution.warehouseRef.tenantId);
    if (wTenant !== null && wTenant !== targetTenantId) {
      issues.push(
        makeIssue(
          SecurityIsolationErrorCode.CrossTenantDenied,
          'stock_location_record',
          `StockLocationCustodyRecord "${recordId ?? '<unknown>'}" warehouseAttribution belongs to tenant "${wTenant}".`,
          {
            recordId,
            field: 'warehouseAttribution.warehouseRef.tenantId',
            expectedTenantId: targetTenantId,
            actualTenantId: wTenant,
            warehouseId: safeString(
              rawRecord.warehouseAttribution.warehouseRef.warehouseId,
            ) as WarehouseId | null,
          },
        ),
      );
    }
  }

  if (isPlainObject(rawRecord.custodyLink)) {
    if (isPlainObject(rawRecord.custodyLink.custodian)) {
      const cTenant = safeString(rawRecord.custodyLink.custodian.tenantId);
      if (cTenant !== null && cTenant !== targetTenantId) {
        issues.push(
          makeIssue(
            SecurityIsolationErrorCode.CrossTenantDenied,
            'stock_location_record',
            `StockLocationCustodyRecord "${recordId ?? '<unknown>'}" custodyLink.custodian belongs to tenant "${cTenant}".`,
            {
              recordId,
              field: 'custodyLink.custodian.tenantId',
              expectedTenantId: targetTenantId,
              actualTenantId: cTenant,
            },
          ),
        );
      }
    }
    if (isPlainObject(rawRecord.custodyLink.vehicleRef)) {
      const vTenant = safeString(rawRecord.custodyLink.vehicleRef.tenantId);
      if (vTenant !== null && vTenant !== targetTenantId) {
        issues.push(
          makeIssue(
            SecurityIsolationErrorCode.VehicleTenantMismatch,
            'stock_location_record',
            `StockLocationCustodyRecord "${recordId ?? '<unknown>'}" custodyLink.vehicleRef belongs to tenant "${vTenant}".`,
            {
              recordId,
              field: 'custodyLink.vehicleRef.tenantId',
              expectedTenantId: targetTenantId,
              actualTenantId: vTenant,
            },
          ),
        );
      }
    }
  }

  const res = validateStockLocationCustodyRecord(rawRecord, {
    expectedTenantId: targetTenantId,
    ...(options.locationNode !== undefined ? { locationNode: options.locationNode } : {}),
    ...(options.custodyAssignment !== undefined
      ? { custodyAssignment: options.custodyAssignment }
      : {}),
  });

  if (!res.valid) {
    const mappedCode =
      res.code === 'STOCK_LOC_CUSTODY_TENANT_MISMATCH'
        ? SecurityIsolationErrorCode.CrossTenantDenied
        : SecurityIsolationErrorCode.InvalidReference;
    if (issues.length === 0 || mappedCode !== SecurityIsolationErrorCode.CrossTenantDenied) {
      issues.push(
        makeIssue(mappedCode, 'stock_location_record', res.message, {
          recordId,
          expectedTenantId: targetTenantId,
          actualTenantId: rawTenant,
        }),
      );
    }
    return deepFreeze({
      ...NON_CLAIMS,
      valid: false,
      value: null,
      tenantId: targetTenantId,
      owningWarehouseId: null,
      issues: sortIssues(issues),
    });
  }

  const record = res.value;
  const owningWarehouseId =
    record.warehouseAttribution?.mode === 'attributed'
      ? record.warehouseAttribution.warehouseRef.warehouseId
      : null;

  if (
    record.warehouseAttribution?.mode === 'legacy_unassigned' &&
    options.allowLegacyUnassignedAccess !== true
  ) {
    issues.push(
      makeIssue(
        SecurityIsolationErrorCode.LegacyAccessUnconfigured,
        'stock_location_record',
        `Access to legacy_unassigned record "${record.recordId}" requires explicit opt-in while legacy_unassigned_access_policy is unresolved.`,
        {
          recordId: record.recordId,
          field: 'warehouseAttribution.mode',
          expectedTenantId: targetTenantId,
          actualTenantId: record.tenantId,
        },
      ),
    );
  }

  if (owningWarehouseId !== null && options.allowedWarehouseIds !== undefined) {
    if (options.allowedWarehouseIds === null || !Array.isArray(options.allowedWarehouseIds)) {
      issues.push(
        makeIssue(
          SecurityIsolationErrorCode.WarehouseAccessUnavailable,
          'warehouse_access',
          'allowedWarehouseIds is unavailable; failing closed.',
          {
            recordId: record.recordId,
            warehouseId: owningWarehouseId,
            expectedTenantId: targetTenantId,
          },
        ),
      );
    } else if (!options.allowedWarehouseIds.includes(owningWarehouseId)) {
      issues.push(
        makeIssue(
          SecurityIsolationErrorCode.WarehouseAccessDenied,
          'stock_location_record',
          `Warehouse "${owningWarehouseId}" for record "${record.recordId}" is not authorized.`,
          {
            recordId: record.recordId,
            warehouseId: owningWarehouseId,
            expectedTenantId: targetTenantId,
          },
        ),
      );
    }
  }

  return deepFreeze({
    ...NON_CLAIMS,
    valid: issues.length === 0,
    value: issues.length === 0 ? record : null,
    tenantId: targetTenantId,
    owningWarehouseId,
    issues: sortIssues(issues),
  });
}

// ---------------------------------------------------------------------------
// Primary Pure Security & Tenant-Isolation Evaluator (P3.7.3-F)
// ---------------------------------------------------------------------------

/**
 * Pure, deterministic, fail-closed tenant-isolation and warehouse-scope
 * evaluator composing `evaluateGovernanceGuard`, `validateWarehouseId`,
 * `validateLocationNode`, `validateCustodyAssignment`,
 * `validateStockLocationCustodyRecord`, and P3.7.2-B custody validators.
 *
 * Guarantees:
 * - Zero uncaught exceptions on malformed/class-instance/null inputs.
 * - Zero mutations of caller-provided objects or arrays.
 * - Strictly deep-frozen output with locale-invariant UTF-16 ordering.
 * - Zero invented defaults (`header_unverified` rejected, missing or
 *   `'unavailable'` warehouse grant rejected, `legacy_unassigned` fails closed).
 * - Defensively blocks `NOTE-EFR-01` (`vehicleRef.tenantId` mismatch on
 *   non-vehicle `ExclusiveCustodyClaim` locations) without modifying P3.7.2-B.
 */
export function evaluateP373TenantAndAccessScope(
  request: unknown,
): P373TenantScopeEvaluationResult {
  const issues: SecurityIsolationIssue[] = [];
  const checkedCounts = {
    locationNodes: 0,
    custodyAssignments: 0,
    stockLocationRecords: 0,
    exclusiveClaims: 0,
    dispositionSnapshots: 0,
  };

  if (!isPlainObject(request)) {
    issues.push(
      makeIssue(
        SecurityIsolationErrorCode.MalformedInput,
        'request',
        'Evaluation request must be a plain object.',
      ),
    );
    return deepFreeze({
      ...NON_CLAIMS,
      allowed: false,
      outcome: 'denied',
      tenantId: null,
      governanceResult: null,
      authorizedWarehouseIds: [],
      checkedCounts,
      issues: sortIssues(issues),
    });
  }

  issues.push(
    ...checkAllowedKeys(request, ALLOWED_REQUEST_KEYS, 'request', 'P373TenantScopeRequest'),
  );

  // Target tenant ID
  const targetTenantRes = validateStrictId(request.targetTenantId, 'targetTenantId');
  const targetTenantId = targetTenantRes.valid ? targetTenantRes.value : null;
  if (!targetTenantRes.valid) {
    issues.push(
      makeIssue(SecurityIsolationErrorCode.MissingIdentity, 'request', targetTenantRes.message, {
        field: 'targetTenantId',
      }),
    );
  }

  // Required permission & mutation flag
  const permRes = validatePermissionCode(request.requiredPermission);
  if (!permRes.valid) {
    issues.push(
      makeIssue(SecurityIsolationErrorCode.ValidationError, 'request', permRes.message, {
        field: 'requiredPermission',
        expectedTenantId: targetTenantId,
      }),
    );
  }

  if (typeof request.isStateMutating !== 'boolean') {
    issues.push(
      makeIssue(
        SecurityIsolationErrorCode.ValidationError,
        'request',
        'isStateMutating must be a boolean.',
        { field: 'isStateMutating', expectedTenantId: targetTenantId },
      ),
    );
  }

  const allowLegacy =
    request.allowLegacyUnassignedAccess === undefined ? false : request.allowLegacyUnassignedAccess;
  if (typeof allowLegacy !== 'boolean') {
    issues.push(
      makeIssue(
        SecurityIsolationErrorCode.ValidationError,
        'request',
        'allowLegacyUnassignedAccess must be a boolean when provided.',
        { field: 'allowLegacyUnassignedAccess', expectedTenantId: targetTenantId },
      ),
    );
  }
  const allowLegacyAccess = allowLegacy === true;

  // Principal & TenantContext
  const principal = validatePrincipal(request.principal, issues);
  const tenantContext = validateTenantContext(
    request.tenantContext,
    targetTenantId,
    principal?.tenantId ?? null,
    issues,
  );

  // Delegate RBAC / tenant / AI-mutation guard directly to existing security.ts authority
  let governanceResult: RbacEvaluationResult | null = null;
  if (
    principal !== null &&
    targetTenantId !== null &&
    permRes.valid &&
    typeof request.isStateMutating === 'boolean'
  ) {
    governanceResult = evaluateGovernanceGuard({
      principal,
      targetTenantId,
      requiredPermission: permRes.value,
      isStateMutating: request.isStateMutating,
    });
    if (!governanceResult.allowed) {
      let code = SecurityIsolationErrorCode.PermissionDenied;
      if (principal.tenantId !== targetTenantId) {
        code = SecurityIsolationErrorCode.CrossTenantDenied;
      } else if (principal.actorKind === ActorKind.AiAgent && request.isStateMutating) {
        code = SecurityIsolationErrorCode.AiMutationDenied;
      }
      issues.push(
        makeIssue(code, 'governance', governanceResult.reason, {
          expectedTenantId: targetTenantId,
          actualTenantId: principal.tenantId,
          field:
            code === SecurityIsolationErrorCode.PermissionDenied
              ? 'requiredPermission'
              : code === SecurityIsolationErrorCode.AiMutationDenied
                ? 'actorKind'
                : 'principal.tenantId',
        }),
      );
    }
  }

  // Warehouse access grant (MW-GAP-10 fail-closed)
  const grantResult = validateWarehouseAccessGrant(
    request.warehouseAccessGrant,
    targetTenantId,
    issues,
  );
  const allowedWarehouseSet = new Set<string>(grantResult.allowedWarehouseIds);

  // 1. Validate Location Nodes (P3.7.3-A)
  const validatedLocationsById = new Map<LocationId, LocationHierarchyNode>();
  if (request.locationNodes !== undefined) {
    if (!Array.isArray(request.locationNodes)) {
      issues.push(
        makeIssue(
          SecurityIsolationErrorCode.MalformedInput,
          'location',
          'locationNodes must be an array when provided.',
          { expectedTenantId: targetTenantId },
        ),
      );
    } else {
      const seenLocationIds = new Set<string>();
      for (let i = 0; i < request.locationNodes.length; i++) {
        checkedCounts.locationNodes++;
        const rawNode = request.locationNodes[i];
        if (targetTenantId === null) {
          if (!isPlainObject(rawNode)) {
            issues.push(
              makeIssue(
                SecurityIsolationErrorCode.MalformedInput,
                'location',
                `locationNodes[${i}] must be a plain object.`,
              ),
            );
          }
          continue;
        }
        const locRes = validateTenantScopedLocationReference(rawNode, {
          targetTenantId,
          allowedWarehouseIds: grantResult.available ? grantResult.allowedWarehouseIds : undefined,
          allowLegacyUnassignedAccess: allowLegacyAccess,
        });
        if (!locRes.valid || locRes.value === null) {
          // Filter duplicate warehouse-access-denied if grant unavailable
          issues.push(...locRes.issues);
          if (isPlainObject(rawNode)) {
            const rid = safeString(rawNode.locationId);
            if (rid !== null) {
              if (seenLocationIds.has(rid)) {
                issues.push(
                  makeIssue(
                    SecurityIsolationErrorCode.DuplicateId,
                    'location',
                    `Duplicate locationId "${rid}" in locationNodes.`,
                    { recordId: rid, expectedTenantId: targetTenantId },
                  ),
                );
              } else {
                seenLocationIds.add(rid);
              }
            }
          }
          continue;
        }
        const node = locRes.value;
        if (seenLocationIds.has(node.locationId)) {
          issues.push(
            makeIssue(
              SecurityIsolationErrorCode.DuplicateId,
              'location',
              `Duplicate locationId "${node.locationId}" in locationNodes.`,
              { recordId: node.locationId, expectedTenantId: targetTenantId },
            ),
          );
          continue;
        }
        seenLocationIds.add(node.locationId);
        validatedLocationsById.set(node.locationId, node);
      }

      // Cross-record parent/child ownership consistency inside supplied locationNodes
      for (const node of validatedLocationsById.values()) {
        if (node.parentLocationId !== null) {
          const parent = validatedLocationsById.get(node.parentLocationId);
          if (parent !== undefined) {
            if (parent.tenantId !== node.tenantId) {
              issues.push(
                makeIssue(
                  SecurityIsolationErrorCode.CrossTenantDenied,
                  'location',
                  `Child location "${node.locationId}" tenant "${node.tenantId}" conflicts with parent "${parent.locationId}" tenant "${parent.tenantId}".`,
                  {
                    recordId: node.locationId,
                    field: 'parentLocationId',
                    expectedTenantId: parent.tenantId,
                    actualTenantId: node.tenantId,
                  },
                ),
              );
            }
            const parentWh = getOwningWarehouseId(parent);
            const childWh = getOwningWarehouseId(node);
            if (parentWh !== childWh) {
              issues.push(
                makeIssue(
                  SecurityIsolationErrorCode.OwnershipConflict,
                  'location',
                  `Child location "${node.locationId}" warehouse "${childWh ?? 'null'}" conflicts with parent "${parent.locationId}" warehouse "${parentWh ?? 'null'}".`,
                  {
                    recordId: node.locationId,
                    field: 'parentLocationId',
                    warehouseId: childWh,
                    expectedTenantId: targetTenantId,
                  },
                ),
              );
            }
          }
        }
      }
    }
  }

  // 2. Validate Custody Assignments (P3.7.3-B)
  const validatedAssignmentsById = new Map<CustodyAssignmentId, CustodyAssignmentRecord>();
  if (request.custodyAssignments !== undefined) {
    if (!Array.isArray(request.custodyAssignments)) {
      issues.push(
        makeIssue(
          SecurityIsolationErrorCode.MalformedInput,
          'custody_assignment',
          'custodyAssignments must be an array when provided.',
          { expectedTenantId: targetTenantId },
        ),
      );
    } else {
      const seenAssignmentIds = new Set<string>();
      for (let i = 0; i < request.custodyAssignments.length; i++) {
        checkedCounts.custodyAssignments++;
        const rawAssignment = request.custodyAssignments[i];
        if (targetTenantId === null) {
          if (!isPlainObject(rawAssignment)) {
            issues.push(
              makeIssue(
                SecurityIsolationErrorCode.MalformedInput,
                'custody_assignment',
                `custodyAssignments[${i}] must be a plain object.`,
              ),
            );
          }
          continue;
        }
        const linkedLocId = isPlainObject(rawAssignment)
          ? (safeString(rawAssignment.locationId) as LocationId | null)
          : null;
        const linkedLocation =
          linkedLocId !== null ? validatedLocationsById.get(linkedLocId) : undefined;

        const caRes = validateTenantScopedCustodyAssignmentReference(rawAssignment, {
          targetTenantId,
          ...(linkedLocation !== undefined ? { locationNode: linkedLocation } : {}),
          allowedWarehouseIds: grantResult.available ? grantResult.allowedWarehouseIds : undefined,
        });

        const rawId = isPlainObject(rawAssignment) ? safeString(rawAssignment.assignmentId) : null;
        if (rawId !== null) {
          if (seenAssignmentIds.has(rawId)) {
            issues.push(
              makeIssue(
                SecurityIsolationErrorCode.DuplicateId,
                'custody_assignment',
                `Duplicate assignmentId "${rawId}" in custodyAssignments.`,
                { recordId: rawId, expectedTenantId: targetTenantId },
              ),
            );
          } else {
            seenAssignmentIds.add(rawId);
          }
        }

        if (!caRes.valid || caRes.value === null) {
          issues.push(...caRes.issues);
          continue;
        }
        const assignment = caRes.value;
        if (validatedAssignmentsById.has(assignment.assignmentId)) {
          continue;
        }
        validatedAssignmentsById.set(assignment.assignmentId, assignment);

        // If locationNode was supplied in request & is legacy_unassigned, enforce opt-in flag
        if (
          linkedLocation !== undefined &&
          linkedLocation.locationType === LocationType.LegacyUnassigned &&
          !allowLegacyAccess
        ) {
          issues.push(
            makeIssue(
              SecurityIsolationErrorCode.LegacyAccessUnconfigured,
              'custody_assignment',
              `Custody assignment "${assignment.assignmentId}" targets legacy_unassigned location "${linkedLocation.locationId}" without explicit opt-in.`,
              {
                recordId: assignment.assignmentId,
                field: 'locationId',
                expectedTenantId: targetTenantId,
              },
            ),
          );
        }
      }

      // Check priorAssignmentId cross-record ownership consistency
      for (const assignment of validatedAssignmentsById.values()) {
        if (assignment.priorAssignmentId !== null) {
          const prior = validatedAssignmentsById.get(assignment.priorAssignmentId);
          if (prior !== undefined && prior.tenantId !== assignment.tenantId) {
            issues.push(
              makeIssue(
                SecurityIsolationErrorCode.CrossTenantDenied,
                'custody_assignment',
                `Custody assignment "${assignment.assignmentId}" priorAssignmentId "${prior.assignmentId}" belongs to tenant "${prior.tenantId}".`,
                {
                  recordId: assignment.assignmentId,
                  field: 'priorAssignmentId',
                  expectedTenantId: assignment.tenantId,
                  actualTenantId: prior.tenantId,
                },
              ),
            );
          }
        }
      }
    }
  }

  // 3. Validate Stock-Location Custody Records (P3.7.3-C)
  const validatedRecordsById = new Map<StockLocationCustodyRecordId, StockLocationCustodyRecord>();
  if (request.stockLocationRecords !== undefined) {
    if (!Array.isArray(request.stockLocationRecords)) {
      issues.push(
        makeIssue(
          SecurityIsolationErrorCode.MalformedInput,
          'stock_location_record',
          'stockLocationRecords must be an array when provided.',
          { expectedTenantId: targetTenantId },
        ),
      );
    } else {
      const seenRecordIds = new Set<string>();
      for (let i = 0; i < request.stockLocationRecords.length; i++) {
        checkedCounts.stockLocationRecords++;
        const rawRec = request.stockLocationRecords[i];
        if (targetTenantId === null) {
          if (!isPlainObject(rawRec)) {
            issues.push(
              makeIssue(
                SecurityIsolationErrorCode.MalformedInput,
                'stock_location_record',
                `stockLocationRecords[${i}] must be a plain object.`,
              ),
            );
          }
          continue;
        }
        const rawId = isPlainObject(rawRec) ? safeString(rawRec.recordId) : null;
        if (rawId !== null) {
          if (seenRecordIds.has(rawId)) {
            issues.push(
              makeIssue(
                SecurityIsolationErrorCode.DuplicateId,
                'stock_location_record',
                `Duplicate recordId "${rawId}" in stockLocationRecords.`,
                { recordId: rawId, expectedTenantId: targetTenantId },
              ),
            );
          } else {
            seenRecordIds.add(rawId);
          }
        }

        const linkedLocId = isPlainObject(rawRec)
          ? (safeString(rawRec.locationId) as LocationId | null)
          : null;
        const linkedLocation =
          linkedLocId !== null ? validatedLocationsById.get(linkedLocId) : undefined;
        const linkedAssignId =
          isPlainObject(rawRec) && isPlainObject(rawRec.custodyLink)
            ? (safeString(rawRec.custodyLink.custodyAssignmentId) as CustodyAssignmentId | null)
            : null;
        const linkedAssignment =
          linkedAssignId !== null ? validatedAssignmentsById.get(linkedAssignId) : undefined;

        const recRes = validateTenantScopedStockLocationRecordReference(rawRec, {
          targetTenantId,
          ...(linkedLocation !== undefined ? { locationNode: linkedLocation } : {}),
          ...(linkedAssignment !== undefined ? { custodyAssignment: linkedAssignment } : {}),
          allowedWarehouseIds: grantResult.available ? grantResult.allowedWarehouseIds : undefined,
          allowLegacyUnassignedAccess: allowLegacyAccess,
        });

        if (!recRes.valid || recRes.value === null) {
          issues.push(...recRes.issues);
          continue;
        }
        const rec = recRes.value;
        if (validatedRecordsById.has(rec.recordId)) {
          continue;
        }
        validatedRecordsById.set(rec.recordId, rec);
      }

      // Check priorRecordId cross-record ownership consistency
      for (const rec of validatedRecordsById.values()) {
        if (rec.priorRecordId !== null) {
          const prior = validatedRecordsById.get(rec.priorRecordId);
          if (prior !== undefined && prior.tenantId !== rec.tenantId) {
            issues.push(
              makeIssue(
                SecurityIsolationErrorCode.CrossTenantDenied,
                'stock_location_record',
                `StockLocationCustodyRecord "${rec.recordId}" priorRecordId "${prior.recordId}" belongs to tenant "${prior.tenantId}".`,
                {
                  recordId: rec.recordId,
                  field: 'priorRecordId',
                  expectedTenantId: rec.tenantId,
                  actualTenantId: prior.tenantId,
                },
              ),
            );
          }
        }
      }
    }
  }

  // 4. Validate Exclusive Custody Claims (P3.7.2-B + NOTE-EFR-01 defensive guard)
  if (request.exclusiveClaims !== undefined) {
    if (!Array.isArray(request.exclusiveClaims)) {
      issues.push(
        makeIssue(
          SecurityIsolationErrorCode.MalformedInput,
          'exclusive_claim',
          'exclusiveClaims must be an array when provided.',
          { expectedTenantId: targetTenantId },
        ),
      );
    } else {
      const seenClaimIds = new Set<string>();
      for (let i = 0; i < request.exclusiveClaims.length; i++) {
        checkedCounts.exclusiveClaims++;
        const rawClaim = request.exclusiveClaims[i];
        if (!isPlainObject(rawClaim)) {
          issues.push(
            makeIssue(
              SecurityIsolationErrorCode.MalformedInput,
              'exclusive_claim',
              `exclusiveClaims[${i}] must be a plain object.`,
              { expectedTenantId: targetTenantId },
            ),
          );
          continue;
        }

        const claimId = safeString(rawClaim.claimId);
        issues.push(
          ...checkAllowedKeys(
            rawClaim,
            ALLOWED_EXCLUSIVE_CLAIM_KEYS,
            'exclusive_claim',
            `exclusiveClaims[${i}]`,
            claimId,
          ),
        );

        if (claimId === null) {
          issues.push(
            makeIssue(
              SecurityIsolationErrorCode.MissingIdentity,
              'exclusive_claim',
              `exclusiveClaims[${i}].claimId must be a non-empty string.`,
              { field: 'claimId', expectedTenantId: targetTenantId },
            ),
          );
        } else if (seenClaimIds.has(claimId)) {
          issues.push(
            makeIssue(
              SecurityIsolationErrorCode.DuplicateId,
              'exclusive_claim',
              `Duplicate claimId "${claimId}" in exclusiveClaims.`,
              { recordId: claimId, field: 'claimId', expectedTenantId: targetTenantId },
            ),
          );
        } else {
          seenClaimIds.add(claimId);
        }

        const claimTenantRes = validateStrictId(rawClaim.tenantId, `exclusiveClaims[${i}].tenantId`);
        const claimTenantId = claimTenantRes.valid ? claimTenantRes.value : null;
        if (!claimTenantRes.valid) {
          issues.push(
            makeIssue(
              SecurityIsolationErrorCode.MissingIdentity,
              'exclusive_claim',
              claimTenantRes.message,
              { recordId: claimId, field: 'tenantId', expectedTenantId: targetTenantId },
            ),
          );
        } else if (targetTenantId !== null && claimTenantId !== targetTenantId) {
          issues.push(
            makeIssue(
              SecurityIsolationErrorCode.CrossTenantDenied,
              'exclusive_claim',
              `ExclusiveCustodyClaim "${claimId ?? i}" belongs to tenant "${claimTenantId}", not "${targetTenantId}".`,
              {
                recordId: claimId,
                field: 'tenantId',
                expectedTenantId: targetTenantId,
                actualTenantId: claimTenantId,
              },
            ),
          );
        }

        const effectiveTenant = targetTenantId ?? claimTenantId;

        // Validate position via P3.7.2-B authority
        const posRes = validateCustodyPositionRef(rawClaim.position);
        if (!posRes.valid) {
          issues.push(
            makeIssue(
              SecurityIsolationErrorCode.InvalidReference,
              'exclusive_claim',
              posRes.message,
              { recordId: claimId, field: 'position', expectedTenantId: effectiveTenant },
            ),
          );
        }

        // Validate custodian via P3.7.2-B authority + tenant check
        const custRes = validateResponsibleCustodian(rawClaim.custodian);
        if (!custRes.valid) {
          issues.push(
            makeIssue(
              SecurityIsolationErrorCode.InvalidReference,
              'exclusive_claim',
              custRes.message,
              { recordId: claimId, field: 'custodian', expectedTenantId: effectiveTenant },
            ),
          );
        } else if (effectiveTenant !== null && custRes.value.tenantId !== effectiveTenant) {
          issues.push(
            makeIssue(
              SecurityIsolationErrorCode.CrossTenantDenied,
              'exclusive_claim',
              `ExclusiveCustodyClaim "${claimId ?? i}" custodian belongs to tenant "${custRes.value.tenantId}".`,
              {
                recordId: claimId,
                field: 'custodian.tenantId',
                expectedTenantId: effectiveTenant,
                actualTenantId: custRes.value.tenantId,
              },
            ),
          );
        }

        // Validate physical location via P3.7.2-B authority + tenant & warehouse allowlist check
        const locRes = validateCustodyPhysicalLocation(rawClaim.location);
        if (!locRes.valid) {
          issues.push(
            makeIssue(
              SecurityIsolationErrorCode.InvalidReference,
              'exclusive_claim',
              locRes.message,
              { recordId: claimId, field: 'location', expectedTenantId: effectiveTenant },
            ),
          );
        } else {
          const { tenantId: locTenantId, warehouseId: locWhId } =
            extractWarehouseIdFromCustodyLocation(locRes.value);
          if (effectiveTenant !== null && locTenantId !== effectiveTenant) {
            issues.push(
              makeIssue(
                SecurityIsolationErrorCode.CrossTenantDenied,
                'exclusive_claim',
                `ExclusiveCustodyClaim "${claimId ?? i}" location belongs to tenant "${locTenantId}".`,
                {
                  recordId: claimId,
                  field: 'location.tenantId',
                  expectedTenantId: effectiveTenant,
                  actualTenantId: locTenantId,
                  warehouseId: locWhId,
                },
              ),
            );
          }
          if (locWhId !== null) {
            checkWarehouseAuthorized(
              locWhId,
              allowedWarehouseSet,
              grantResult.available,
              'exclusive_claim',
              claimId,
              effectiveTenant,
              issues,
            );
          }
        }

        // NOTE-EFR-01 defensive tenant check: ALWAYS reject cross-tenant vehicleRef
        // regardless of whether location.kind is 'vehicle' or non-vehicle.
        if (rawClaim.vehicleRef !== null && rawClaim.vehicleRef !== undefined) {
          const vehRes = validateVehicleCustodyReference(rawClaim.vehicleRef);
          if (!vehRes.valid) {
            issues.push(
              makeIssue(
                SecurityIsolationErrorCode.InvalidReference,
                'exclusive_claim',
                vehRes.message,
                { recordId: claimId, field: 'vehicleRef', expectedTenantId: effectiveTenant },
              ),
            );
          } else {
            if (effectiveTenant !== null && vehRes.value.tenantId !== effectiveTenant) {
              issues.push(
                makeIssue(
                  SecurityIsolationErrorCode.VehicleTenantMismatch,
                  'exclusive_claim',
                  `ExclusiveCustodyClaim "${claimId ?? i}" vehicleRef belongs to tenant "${vehRes.value.tenantId}", not "${effectiveTenant}" (NOTE-EFR-01 guard).`,
                  {
                    recordId: claimId,
                    field: 'vehicleRef.tenantId',
                    expectedTenantId: effectiveTenant,
                    actualTenantId: vehRes.value.tenantId,
                  },
                ),
              );
            }
            if (custRes.valid && vehRes.value.tenantId !== custRes.value.tenantId) {
              issues.push(
                makeIssue(
                  SecurityIsolationErrorCode.VehicleTenantMismatch,
                  'exclusive_claim',
                  `ExclusiveCustodyClaim "${claimId ?? i}" vehicleRef tenant "${vehRes.value.tenantId}" conflicts with custodian tenant "${custRes.value.tenantId}" (NOTE-EFR-01 guard).`,
                  {
                    recordId: claimId,
                    field: 'vehicleRef.tenantId',
                    expectedTenantId: custRes.value.tenantId,
                    actualTenantId: vehRes.value.tenantId,
                  },
                ),
              );
            }
          }
        }
      }
    }
  }

  // 5. Validate Disposition Snapshots (P3.7.2-B)
  if (request.dispositionSnapshots !== undefined) {
    if (!Array.isArray(request.dispositionSnapshots)) {
      issues.push(
        makeIssue(
          SecurityIsolationErrorCode.MalformedInput,
          'disposition_snapshot',
          'dispositionSnapshots must be an array when provided.',
          { expectedTenantId: targetTenantId },
        ),
      );
    } else {
      const seenSnapshotKeys = new Set<string>();
      for (let i = 0; i < request.dispositionSnapshots.length; i++) {
        checkedCounts.dispositionSnapshots++;
        const rawSnap = request.dispositionSnapshots[i];
        if (!isPlainObject(rawSnap)) {
          issues.push(
            makeIssue(
              SecurityIsolationErrorCode.MalformedInput,
              'disposition_snapshot',
              `dispositionSnapshots[${i}] must be a plain object.`,
              { expectedTenantId: targetTenantId },
            ),
          );
          continue;
        }
        const snapTransferId = safeString(rawSnap.transferId);
        issues.push(
          ...checkAllowedKeys(
            rawSnap,
            ALLOWED_DISPOSITION_SNAPSHOT_KEYS,
            'disposition_snapshot',
            `dispositionSnapshots[${i}]`,
            snapTransferId,
          ),
        );

        const snapTenantRes = validateStrictId(
          rawSnap.tenantId,
          `dispositionSnapshots[${i}].tenantId`,
        );
        const snapTenantId = snapTenantRes.valid ? snapTenantRes.value : null;
        if (!snapTenantRes.valid) {
          issues.push(
            makeIssue(
              SecurityIsolationErrorCode.MissingIdentity,
              'disposition_snapshot',
              snapTenantRes.message,
              { recordId: snapTransferId, field: 'tenantId', expectedTenantId: targetTenantId },
            ),
          );
        } else if (targetTenantId !== null && snapTenantId !== targetTenantId) {
          issues.push(
            makeIssue(
              SecurityIsolationErrorCode.CrossTenantDenied,
              'disposition_snapshot',
              `Disposition snapshot for transfer "${snapTransferId ?? i}" belongs to tenant "${snapTenantId}", not "${targetTenantId}".`,
              {
                recordId: snapTransferId,
                field: 'tenantId',
                expectedTenantId: targetTenantId,
                actualTenantId: snapTenantId,
              },
            ),
          );
        }

        const manifestId = safeString(rawSnap.manifestId);
        const posRes = validateCustodyPositionRef(rawSnap.position);
        if (!posRes.valid) {
          issues.push(
            makeIssue(
              SecurityIsolationErrorCode.InvalidReference,
              'disposition_snapshot',
              posRes.message,
              { recordId: snapTransferId, field: 'position', expectedTenantId: targetTenantId },
            ),
          );
        }
        if (snapTransferId === null) {
          issues.push(
            makeIssue(
              SecurityIsolationErrorCode.MissingIdentity,
              'disposition_snapshot',
              `dispositionSnapshots[${i}].transferId must be a non-empty string.`,
              { field: 'transferId', expectedTenantId: targetTenantId },
            ),
          );
        }
        if (manifestId === null) {
          issues.push(
            makeIssue(
              SecurityIsolationErrorCode.MissingIdentity,
              'disposition_snapshot',
              `dispositionSnapshots[${i}].manifestId must be a non-empty string.`,
              { recordId: snapTransferId, field: 'manifestId', expectedTenantId: targetTenantId },
            ),
          );
        }
        if (typeof rawSnap.revision !== 'number' || !Number.isInteger(rawSnap.revision) || rawSnap.revision < 0) {
          issues.push(
            makeIssue(
              SecurityIsolationErrorCode.ValidationError,
              'disposition_snapshot',
              `dispositionSnapshots[${i}].revision must be a non-negative integer.`,
              { recordId: snapTransferId, field: 'revision', expectedTenantId: targetTenantId },
            ),
          );
        } else if (snapTenantId !== null && snapTransferId !== null && manifestId !== null && posRes.valid) {
          const compositeKey = JSON.stringify([
            snapTenantId,
            snapTransferId,
            manifestId,
            posRes.value.transferLineId,
            posRes.value.allocationId,
            posRes.value.productId,
            posRes.value.batchId ?? null,
            rawSnap.revision,
          ]);
          if (seenSnapshotKeys.has(compositeKey)) {
            issues.push(
              makeIssue(
                SecurityIsolationErrorCode.DuplicateId,
                'disposition_snapshot',
                `Duplicate disposition snapshot composite identity for transfer "${snapTransferId}".`,
                { recordId: snapTransferId, expectedTenantId: targetTenantId },
              ),
            );
          } else {
            seenSnapshotKeys.add(compositeKey);
          }
        }
      }
    }
  }

  const sortedIssues = sortIssues(issues);
  const allowed = sortedIssues.length === 0 && tenantContext !== null && governanceResult?.allowed === true && grantResult.available;

  return deepFreeze({
    ...NON_CLAIMS,
    allowed,
    outcome: allowed ? 'authorized_scope' : 'denied',
    tenantId: targetTenantId,
    governanceResult: governanceResult ? { ...governanceResult } : null,
    authorizedWarehouseIds: allowed ? [...grantResult.allowedWarehouseIds] : [],
    checkedCounts,
    issues: sortedIssues,
  });
}
