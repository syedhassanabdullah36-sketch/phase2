/**
 * P3.9.11 — Secure Read-Only Cost Intelligence API Router.
 *
 * Mounted at `/api/cost-intelligence` inside `server/app.ts`.
 *
 * SECURITY & ARCHITECTURAL BOUNDARIES (STRICT):
 * - Composes existing DISTROVA authorities with ZERO duplication:
 *   - `PrincipalResolver` (verified auth context; defaults fail-closed -> 401)
 *   - `WarehouseAccessResolver` (`MW-GAP-10` server-side allowlist; defaults fail-closed -> 403)
 *   - `evaluateGovernanceGuard` + canonical `INVENTORY_PERMISSIONS`
 *     (NO invented financial/costing RBAC permissions — OD-10 unratified)
 *   - `evaluateP373TenantAndAccessScope` for tenant + warehouse isolation
 *   - Pure P3.9.8–P3.9.10 read-only evaluators & exact BigInt JSON serializers
 *   - `sendSuccess` / `sendError` sanitized API response envelopes
 * - ZERO database/ORM/SQL access, ZERO durable persistence, ZERO inventory
 *   or financial posting, ZERO permanent costing-policy activation, ZERO
 *   background jobs, ZERO AI mutation execution.
 * - Preserves Production Blockers A & B, P3.5 `HIGH-01`, `WAREHOUSE_POSTING_DISABLED`,
 *   unresolved `MW-GAP-10`, P2.4 migration reconciliation hold, Master Integration
 *   I1–I14 HOLD, durable persistence block, and unratified financial/insight RBAC.
 * - Audit hook emits structured, non-persisted security/denial events
 *   (`auditPersisted: false`) and never logs bearer tokens, credentials, or
 *   raw request payloads.
 */

import { Router, type Request, type Response } from 'express';
import { ApiErrorCode } from '../../../src/shared/api.ts';
import { validateBatchIdentifierStrict } from '../../../src/shared/batchInventory.ts';
import {
  evaluateCogsAndGrossMargin,
  serializeCogsGrossMarginForJson,
  type CogsGrossMarginRequest,
} from '../../../src/shared/cogsGrossMarginEngine.ts';
import { HTTP_HEADERS } from '../../../src/shared/constants.ts';
import {
  INVENTORY_PERMISSIONS,
  InventoryErrorCode,
} from '../../../src/shared/inventory.ts';
import { parseStrictIsoTimestamp } from '../../../src/shared/inventoryEvidenceContracts.ts';
import {
  evaluateInventoryValuationSnapshot,
  serializeInventoryValuationForJson,
  type InventoryValuationRequest,
} from '../../../src/shared/inventoryValuationEngine.ts';
import {
  evaluateReturnsDamageReconciliation,
  serializeReturnsDamageReconciliationForJson,
  type ReturnsDamageReconciliationRequest,
} from '../../../src/shared/returnsDamageCostReconciliation.ts';
import {
  ActorKind,
  evaluateGovernanceGuard,
  type AuthPrincipal,
  type PermissionCode,
  type TenantContext,
  type TenantId,
} from '../../../src/shared/security.ts';
import {
  evaluateP373TenantAndAccessScope,
  type WarehouseAccessGrant,
} from '../../../src/shared/securityTenantIsolationContracts.ts';
import type { WarehouseId } from '../../../src/shared/warehouse.ts';
import { sendError, sendSuccess } from '../../middleware/requestContext.ts';
import type { PrincipalResolver } from '../core-distribution/catalogue/router.ts';
import type { WarehouseAccessResolver } from '../core-distribution/inventory/warehouseRouter.ts';

// ---------------------------------------------------------------------------
// Public Router Contracts & Governance Constants
// ---------------------------------------------------------------------------

export type CostIntelligenceAuthorizationResult = 'allowed' | 'denied' | 'blocked_mutation';

export interface CostIntelligenceAuditEvent {
  readonly requestId: string;
  readonly correlationId: string;
  readonly actorId: string | null;
  readonly actorKind: ActorKind | null;
  readonly tenantId: TenantId | null;
  readonly operationType: string;
  readonly method: string;
  readonly route: string;
  readonly authorizationResult: CostIntelligenceAuthorizationResult;
  readonly outcome: string;
  readonly rejectionCode: string | null;
  readonly resourceRefs: readonly string[];
  readonly timestamp: string;
  readonly isReadOnlyEvaluation: boolean;
  readonly isFinancialPosting: false;
  readonly isPersisted: false;
  readonly auditPersisted: false;
}

export type CostIntelligenceAuditSink = (event: CostIntelligenceAuditEvent) => void;

export interface CostIntelligenceSecurityRouterOptions {
  /** Authoritative principal resolver backed by verified auth middleware (defaults fail-closed -> 401). */
  readonly resolvePrincipal?: PrincipalResolver;
  /** Trusted server-side warehouse allowlist resolver for MW-GAP-10 (defaults fail-closed -> 403). */
  readonly resolveWarehouseAccess?: WarehouseAccessResolver;
  /** Optional non-persistent audit event sink (never logs secrets or raw payloads). */
  readonly auditSink?: CostIntelligenceAuditSink;
  /** Optional deterministic clock override for tests. */
  readonly clock?: () => string;
}

export const COST_INTELLIGENCE_SECURITY_ERROR_CODES = Object.freeze({
  AUTHENTICATION_REQUIRED: 'AUTHENTICATION_REQUIRED',
  MISSING_TENANT_CONTEXT: 'MISSING_TENANT_CONTEXT',
  CROSS_TENANT_CONTEXT_MISMATCH: 'CROSS_TENANT_CONTEXT_MISMATCH',
  CROSS_TENANT_REFERENCE_REJECTED: 'CROSS_TENANT_REFERENCE_REJECTED',
  TENANT_QUERY_FORBIDDEN: 'TENANT_QUERY_FORBIDDEN',
  TENANT_BODY_FORBIDDEN: 'TENANT_BODY_FORBIDDEN',
  PRIVILEGED_FIELD_FORBIDDEN: 'PRIVILEGED_FIELD_FORBIDDEN',
  POLICY_ACTIVATION_BLOCKED: 'POLICY_ACTIVATION_BLOCKED',
  PROTOTYPE_POLLUTION_REJECTED: 'PROTOTYPE_POLLUTION_REJECTED',
  UNSAFE_OBJECT_STRUCTURE: 'UNSAFE_OBJECT_STRUCTURE',
  UNKNOWN_FIELD: 'UNKNOWN_FIELD',
  INVALID_IDENTIFIER: 'INVALID_IDENTIFIER',
  INVALID_NUMERIC_VALUE: 'INVALID_NUMERIC_VALUE',
  INVALID_TIMESTAMP: 'INVALID_TIMESTAMP',
  PAYLOAD_DEPTH_EXCEEDED: 'PAYLOAD_DEPTH_EXCEEDED',
  COLLECTION_LIMIT_EXCEEDED: 'COLLECTION_LIMIT_EXCEEDED',
  AI_EXECUTION_DENIED: 'AI_EXECUTION_DENIED',
  PERMISSION_DENIED: 'PERMISSION_DENIED',
  WAREHOUSE_ACCESS_UNAVAILABLE: 'WAREHOUSE_ACCESS_UNAVAILABLE',
  WAREHOUSE_ACCESS_DENIED: 'WAREHOUSE_ACCESS_DENIED',
  AUTHORITATIVE_SOURCE_UNAVAILABLE: 'AUTHORITATIVE_SOURCE_UNAVAILABLE',
  DURABLE_PERSISTENCE_BLOCKED: 'DURABLE_PERSISTENCE_BLOCKED',
  PRODUCTION_MUTATION_BLOCKED: 'PRODUCTION_MUTATION_BLOCKED',
  WAREHOUSE_POSTING_DISABLED: InventoryErrorCode.WarehousePostingDisabled,
  METHOD_NOT_ALLOWED: 'METHOD_NOT_ALLOWED',
  MISSING_AUDIT_CONTEXT: 'MISSING_AUDIT_CONTEXT',
});

export const COST_INTELLIGENCE_API_NON_CLAIMS = Object.freeze({
  isReadOnlyEvaluation: true,
  liveDatabaseBacked: false,
  isPersisted: false,
  durablePersistenceStatus: 'BLOCKED' as const,
  costingPolicyActivated: false,
  financialPostingEnabled: false,
  isInventoryPosted: false,
  warehousePostingEnabled: false,
  isConcurrencySafeAcrossCallers: false,
  authoritativeIdempotencyBacked: false,
  mwGap10PersistedAuthResolved: false,
  financialRbacRatified: false,
  auditPersisted: false,
});

export const COST_INTELLIGENCE_OPEN_BLOCKERS = Object.freeze([
  'PRODUCTION_BLOCKER_A_NO_SHARED_POSTGRESQL_ACID',
  'PRODUCTION_BLOCKER_B_NO_PERSISTED_IDEMPOTENCY',
  'P3_5_HIGH_01_UNRESOLVED',
  'WAREHOUSE_POSTING_DISABLED',
  'MW_GAP_10_NO_PERSISTED_WAREHOUSE_AUTHORIZATION',
  'P2_4_MIGRATION_RECONCILIATION_HOLD',
  'MASTER_INTEGRATION_I1_I14_HOLD',
  'NO_DURABLE_COST_LAYER_OR_SALES_LEDGER_PERSISTENCE',
  'NO_RATIFIED_FINANCIAL_COSTING_RBAC_POLICY',
  'UNRESOLVED_OWNER_DECISIONS_OD_01_TO_OD_10',
] as const);

export const COST_INTELLIGENCE_CAPABILITIES = Object.freeze({
  supportedReadOnlyEvaluations: Object.freeze([
    Object.freeze({
      method: 'POST',
      path: '/api/cost-intelligence/valuation/evaluate',
      engine: 'P3.9.8 Inventory Valuation Engine',
      mode: 'caller_supplied_snapshot',
    }),
    Object.freeze({
      method: 'POST',
      path: '/api/cost-intelligence/cogs-margin/evaluate',
      engine: 'P3.9.9 COGS & Gross Margin Intelligence Engine',
      mode: 'caller_supplied_snapshot',
    }),
    Object.freeze({
      method: 'POST',
      path: '/api/cost-intelligence/returns-damage/reconcile',
      engine: 'P3.9.10 Returns, Damage & Cost Reconciliation Engine',
      mode: 'caller_supplied_snapshot',
    }),
  ]),
  unavailableLiveReads: Object.freeze([
    '/api/cost-intelligence/valuation',
    '/api/cost-intelligence/cogs-margin',
    '/api/cost-intelligence/returns-damage',
  ]),
  blockedMutations: Object.freeze([
    '/api/cost-intelligence/policy/activate',
    '/api/cost-intelligence/valuation/post',
    '/api/cost-intelligence/cogs/post',
    '/api/cost-intelligence/write-offs',
    '/api/cost-intelligence/journals',
  ]),
});

// ---------------------------------------------------------------------------
// Input Hardening & Safe Serialization Constants / Helpers
// ---------------------------------------------------------------------------

const SAFE_ID_PATTERN = /^[a-zA-Z0-9._:-]{1,128}$/;
const MAX_JSON_DEPTH = 14;
const MAX_COLLECTION_SIZE = 200;
const MAX_TOTAL_NODES = 4000;
const MAX_STRING_FIELD_LENGTH = 2048;
const MAX_AGE_MS_LIMIT = 10 * 365 * 24 * 60 * 60 * 1000;

const DANGEROUS_KEYS: ReadonlySet<string> = new Set([
  '__proto__',
  'constructor',
  'prototype',
]);

const TENANT_ID_KEYS: ReadonlySet<string> = new Set([
  'tenantId',
  'targetTenantId',
  'customerTenantId',
]);

const PRIVILEGED_BODY_KEYS: ReadonlySet<string> = new Set([
  'tenantId',
  'targetTenantId',
  'customerTenantId',
  'principal',
  'tenantContext',
  'trustedTenantContext',
  'warehouseAccessGrant',
  'authorizationContext',
  'allowLegacyUnassignedAccess',
  'verifiedProductIds',
  'verifiedBatchIds',
  'roleIds',
  'permissions',
  'actorId',
  'actorKind',
  'trustedContext',
  'isAdmin',
  'bypassAuth',
  'bypassRbac',
  'skipWarehouseGuard',
  'forcePost',
  'overridePostingDisabled',
  'isApproved',
  'isPersisted',
  'isInventoryPosted',
  'isFinancialPosting',
  'isActivated',
  'mutatesLedger',
  'mutatesInventory',
  'mutatesReservations',
  'isProductionSafe',
]);

const SAFE_FALSE_NESTED_KEYS: ReadonlySet<string> = new Set([
  'isActivated',
  'isPersisted',
  'isInventoryPosted',
  'isFinancialPosting',
  'isProductionSafe',
  'mutatesLedger',
  'mutatesInventory',
  'mutatesReservations',
]);

const SINGLE_WAREHOUSE_KEYS: ReadonlySet<string> = new Set([
  'warehouseId',
  'sourceWarehouseId',
  'destinationWarehouseId',
]);

const MULTI_WAREHOUSE_KEYS: ReadonlySet<string> = new Set([
  'warehouseIds',
  'allowedWarehouseIds',
]);

class CostIntelligenceApiError extends Error {
  readonly statusCode: number;
  readonly apiCode: ApiErrorCode;
  readonly details: Record<string, string | number | boolean | null>;

  constructor(
    statusCode: number,
    apiCode: ApiErrorCode,
    message: string,
    reasonCode: string,
    extraDetails?: Record<string, string | number | boolean | null>,
  ) {
    super(message);
    this.name = 'CostIntelligenceApiError';
    this.statusCode = statusCode;
    this.apiCode = apiCode;
    this.details = {
      reasonCode,
      ...(extraDetails ?? {}),
    };
  }
}

function isPlainObject(raw: unknown): raw is Record<string, unknown> {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return false;
  const proto = Object.getPrototypeOf(raw);
  return proto === Object.prototype || proto === null;
}

/**
 * Ensures any BigInt values are encoded as decimal strings and rejects non-finite
 * numbers so JSON responses never throw serialization exceptions.
 */
function serializeSafeForJson<T>(value: T): unknown {
  return JSON.parse(
    JSON.stringify(value, (_key, v: unknown) => {
      if (typeof v === 'bigint') {
        return v.toString(10);
      }
      if (typeof v === 'number' && !Number.isFinite(v)) {
        throw new CostIntelligenceApiError(
          400,
          ApiErrorCode.BadRequest,
          'Non-finite numeric value cannot be serialized safely.',
          COST_INTELLIGENCE_SECURITY_ERROR_CODES.INVALID_NUMERIC_VALUE,
        );
      }
      return v;
    }),
  ) as unknown;
}

/**
 * Recursively scans JSON input using an active-ancestor stack (so shared
 * immutable DAG nodes inside upstream P3.9.8/P3.9.9 outputs are allowed while
 * true circular references are rejected).
 */
function assertSafeJsonInput(
  raw: unknown,
  options: {
    readonly allowNestedTenantId?: boolean;
    readonly depth?: number;
    readonly state?: { nodes: number };
    readonly active?: WeakSet<object>;
  } = {},
): void {
  const depth = options.depth ?? 0;
  const state = options.state ?? { nodes: 0 };
  const active = options.active ?? new WeakSet<object>();

  state.nodes += 1;
  if (state.nodes > MAX_TOTAL_NODES) {
    throw new CostIntelligenceApiError(
      400,
      ApiErrorCode.BadRequest,
      `Request node count exceeds maximum (${MAX_TOTAL_NODES}).`,
      COST_INTELLIGENCE_SECURITY_ERROR_CODES.COLLECTION_LIMIT_EXCEEDED,
    );
  }
  if (depth > MAX_JSON_DEPTH) {
    throw new CostIntelligenceApiError(
      400,
      ApiErrorCode.BadRequest,
      `Request nesting depth exceeds maximum (${MAX_JSON_DEPTH}).`,
      COST_INTELLIGENCE_SECURITY_ERROR_CODES.PAYLOAD_DEPTH_EXCEEDED,
    );
  }

  if (raw === null || raw === undefined) return;
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw)) {
      throw new CostIntelligenceApiError(
        400,
        ApiErrorCode.BadRequest,
        'Non-finite numeric values (NaN/Infinity) are rejected.',
        COST_INTELLIGENCE_SECURITY_ERROR_CODES.INVALID_NUMERIC_VALUE,
      );
    }
    return;
  }
  if (typeof raw === 'string') {
    if (raw.length > MAX_STRING_FIELD_LENGTH) {
      throw new CostIntelligenceApiError(
        400,
        ApiErrorCode.BadRequest,
        `String field exceeds maximum allowed length (${MAX_STRING_FIELD_LENGTH}).`,
        COST_INTELLIGENCE_SECURITY_ERROR_CODES.COLLECTION_LIMIT_EXCEEDED,
      );
    }
    return;
  }
  if (typeof raw === 'boolean') return;
  if (typeof raw === 'bigint') {
    throw new CostIntelligenceApiError(
      400,
      ApiErrorCode.BadRequest,
      'Raw BigInt values must be encoded as decimal strings.',
      COST_INTELLIGENCE_SECURITY_ERROR_CODES.INVALID_NUMERIC_VALUE,
    );
  }
  if (typeof raw !== 'object') {
    throw new CostIntelligenceApiError(
      400,
      ApiErrorCode.BadRequest,
      'Unsupported value type in request payload.',
      COST_INTELLIGENCE_SECURITY_ERROR_CODES.UNSAFE_OBJECT_STRUCTURE,
    );
  }

  if (active.has(raw)) {
    throw new CostIntelligenceApiError(
      400,
      ApiErrorCode.BadRequest,
      'Circular object reference rejected.',
      COST_INTELLIGENCE_SECURITY_ERROR_CODES.UNSAFE_OBJECT_STRUCTURE,
    );
  }
  active.add(raw);

  try {
    if (Array.isArray(raw)) {
      if (raw.length > MAX_COLLECTION_SIZE) {
        throw new CostIntelligenceApiError(
          400,
          ApiErrorCode.BadRequest,
          `Array length exceeds maximum allowed size (${MAX_COLLECTION_SIZE}).`,
          COST_INTELLIGENCE_SECURITY_ERROR_CODES.COLLECTION_LIMIT_EXCEEDED,
        );
      }
      for (let i = 0; i < raw.length; i += 1) {
        const desc = Object.getOwnPropertyDescriptor(raw, i);
        if (desc && (typeof desc.get === 'function' || typeof desc.set === 'function')) {
          throw new CostIntelligenceApiError(
            400,
            ApiErrorCode.BadRequest,
            'Accessor property (getter/setter) is forbidden.',
            COST_INTELLIGENCE_SECURITY_ERROR_CODES.UNSAFE_OBJECT_STRUCTURE,
          );
        }
        assertSafeJsonInput(raw[i], {
          allowNestedTenantId: options.allowNestedTenantId,
          depth: depth + 1,
          state,
          active,
        });
      }
      return;
    }

    if (!isPlainObject(raw)) {
      throw new CostIntelligenceApiError(
        400,
        ApiErrorCode.BadRequest,
        'Request body must contain plain JSON objects only.',
        COST_INTELLIGENCE_SECURITY_ERROR_CODES.UNSAFE_OBJECT_STRUCTURE,
      );
    }

    for (const key of Object.keys(raw)) {
      if (DANGEROUS_KEYS.has(key)) {
        throw new CostIntelligenceApiError(
          400,
          ApiErrorCode.BadRequest,
          'Unsafe object property name rejected.',
          COST_INTELLIGENCE_SECURITY_ERROR_CODES.PROTOTYPE_POLLUTION_REJECTED,
          { field: key },
        );
      }
      const desc = Object.getOwnPropertyDescriptor(raw, key);
      if (desc && (typeof desc.get === 'function' || typeof desc.set === 'function')) {
        throw new CostIntelligenceApiError(
          400,
          ApiErrorCode.BadRequest,
          'Accessor property (getter/setter) is forbidden.',
          COST_INTELLIGENCE_SECURITY_ERROR_CODES.UNSAFE_OBJECT_STRUCTURE,
          { field: key },
        );
      }
      if (depth === 0 && PRIVILEGED_BODY_KEYS.has(key)) {
        const code = TENANT_ID_KEYS.has(key)
          ? COST_INTELLIGENCE_SECURITY_ERROR_CODES.TENANT_BODY_FORBIDDEN
          : key === 'isActivated'
            ? COST_INTELLIGENCE_SECURITY_ERROR_CODES.POLICY_ACTIVATION_BLOCKED
            : COST_INTELLIGENCE_SECURITY_ERROR_CODES.PRIVILEGED_FIELD_FORBIDDEN;
        throw new CostIntelligenceApiError(
          403,
          ApiErrorCode.Forbidden,
          `Client-supplied field "${key}" is forbidden; security context is derived exclusively on the server.`,
          code,
          { field: key },
        );
      }
      if (depth > 0 && PRIVILEGED_BODY_KEYS.has(key)) {
        const isNestedTenantAllowed = options.allowNestedTenantId === true && TENANT_ID_KEYS.has(key);
        const isSafeFalseFlag = SAFE_FALSE_NESTED_KEYS.has(key) && raw[key] === false;
        if (!isNestedTenantAllowed && !isSafeFalseFlag) {
          const code =
            key === 'isActivated'
              ? COST_INTELLIGENCE_SECURITY_ERROR_CODES.POLICY_ACTIVATION_BLOCKED
              : COST_INTELLIGENCE_SECURITY_ERROR_CODES.PRIVILEGED_FIELD_FORBIDDEN;
          throw new CostIntelligenceApiError(
            403,
            ApiErrorCode.Forbidden,
            key === 'isActivated'
              ? 'Permanent costing-policy activation is blocked; policyEnvelope.isActivated must be false.'
              : `Nested privileged field "${key}" is forbidden.`,
            code,
            { field: key },
          );
        }
      }
      assertSafeJsonInput(raw[key], {
        allowNestedTenantId: options.allowNestedTenantId,
        depth: depth + 1,
        state,
        active,
      });
    }
  } finally {
    active.delete(raw);
  }
}

function assertAllowedKeys(
  obj: Record<string, unknown>,
  allowed: readonly string[],
): void {
  const allowSet = new Set(allowed);
  for (const key of Object.keys(obj)) {
    if (!allowSet.has(key)) {
      throw new CostIntelligenceApiError(
        400,
        ApiErrorCode.BadRequest,
        `Unsupported field "${key}".`,
        COST_INTELLIGENCE_SECURITY_ERROR_CODES.UNKNOWN_FIELD,
        { field: key },
      );
    }
  }
}

function assertAllowedQueryParams(req: Request, allowed: readonly string[]): void {
  const allowSet = new Set(allowed);
  for (const key of Object.keys(req.query)) {
    if (TENANT_ID_KEYS.has(key)) {
      throw new CostIntelligenceApiError(
        400,
        ApiErrorCode.BadRequest,
        `Query parameter "${key}" is forbidden; tenant scope is derived exclusively from verified authentication context.`,
        COST_INTELLIGENCE_SECURITY_ERROR_CODES.TENANT_QUERY_FORBIDDEN,
        { field: key },
      );
    }
    if (DANGEROUS_KEYS.has(key)) {
      throw new CostIntelligenceApiError(
        400,
        ApiErrorCode.BadRequest,
        'Unsafe query parameter rejected.',
        COST_INTELLIGENCE_SECURITY_ERROR_CODES.PROTOTYPE_POLLUTION_REJECTED,
        { field: key },
      );
    }
    if (!allowSet.has(key)) {
      throw new CostIntelligenceApiError(
        400,
        ApiErrorCode.BadRequest,
        `Unsupported query parameter "${key}".`,
        COST_INTELLIGENCE_SECURITY_ERROR_CODES.UNKNOWN_FIELD,
        { field: key },
      );
    }
  }
}

function assertSafeIdentifier(raw: unknown, fieldName: string): string {
  if (typeof raw !== 'string' || !SAFE_ID_PATTERN.test(raw)) {
    throw new CostIntelligenceApiError(
      400,
      ApiErrorCode.BadRequest,
      `Invalid identifier for "${fieldName}".`,
      COST_INTELLIGENCE_SECURITY_ERROR_CODES.INVALID_IDENTIFIER,
      { field: fieldName },
    );
  }
  return raw;
}

function requireStrictTimestamp(raw: unknown, fieldName: string): string {
  if (typeof raw !== 'string') {
    throw new CostIntelligenceApiError(
      400,
      ApiErrorCode.BadRequest,
      `Field "${fieldName}" is required and must be a strict ISO-8601 timestamp string.`,
      COST_INTELLIGENCE_SECURITY_ERROR_CODES.INVALID_TIMESTAMP,
      { field: fieldName },
    );
  }
  const parsed = parseStrictIsoTimestamp(raw, fieldName);
  if (!parsed.valid) {
    throw new CostIntelligenceApiError(
      400,
      ApiErrorCode.BadRequest,
      `Field "${fieldName}" is not a valid ISO-8601 timestamp.`,
      COST_INTELLIGENCE_SECURITY_ERROR_CODES.INVALID_TIMESTAMP,
      { field: fieldName },
    );
  }
  return parsed.value.utc;
}

function requireNonNegativeFiniteNumber(
  raw: unknown,
  fieldName: string,
  max: number,
): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < 0 || raw > max) {
    throw new CostIntelligenceApiError(
      400,
      ApiErrorCode.BadRequest,
      `Field "${fieldName}" is required and must be a finite number between 0 and ${max}.`,
      COST_INTELLIGENCE_SECURITY_ERROR_CODES.INVALID_NUMERIC_VALUE,
      { field: fieldName },
    );
  }
  return raw;
}

function assertNoCrossTenantNestedReferences(
  raw: unknown,
  verifiedTenantId: TenantId,
  depth = 0,
): void {
  if (depth > MAX_JSON_DEPTH || raw === null || typeof raw !== 'object') return;
  if (Array.isArray(raw)) {
    for (const item of raw) {
      assertNoCrossTenantNestedReferences(item, verifiedTenantId, depth + 1);
    }
    return;
  }
  const obj = raw as Record<string, unknown>;
  for (const key of Object.keys(obj)) {
    if (TENANT_ID_KEYS.has(key) && obj[key] !== undefined && obj[key] !== null) {
      if (typeof obj[key] !== 'string' || obj[key] !== verifiedTenantId) {
        throw new CostIntelligenceApiError(
          403,
          ApiErrorCode.Forbidden,
          `Nested "${key}" does not match the verified tenant context.`,
          COST_INTELLIGENCE_SECURITY_ERROR_CODES.CROSS_TENANT_REFERENCE_REJECTED,
          { field: key },
        );
      }
    }
    assertNoCrossTenantNestedReferences(obj[key], verifiedTenantId, depth + 1);
  }
}

function collectReferencedWarehouseIds(
  raw: unknown,
  out: Set<string>,
  depth = 0,
): void {
  if (depth > MAX_JSON_DEPTH || raw === null || typeof raw !== 'object') return;
  if (Array.isArray(raw)) {
    for (const item of raw) {
      collectReferencedWarehouseIds(item, out, depth + 1);
    }
    return;
  }
  const obj = raw as Record<string, unknown>;
  for (const key of Object.keys(obj)) {
    const val = obj[key];
    if (SINGLE_WAREHOUSE_KEYS.has(key) && val !== undefined && val !== null) {
      if (typeof val === 'string') {
        out.add(assertSafeIdentifier(val, key));
      } else {
        throw new CostIntelligenceApiError(
          400,
          ApiErrorCode.BadRequest,
          `Invalid warehouse identifier for "${key}".`,
          COST_INTELLIGENCE_SECURITY_ERROR_CODES.INVALID_IDENTIFIER,
          { field: key },
        );
      }
    } else if (MULTI_WAREHOUSE_KEYS.has(key) && val !== undefined && val !== null) {
      if (!Array.isArray(val)) {
        throw new CostIntelligenceApiError(
          400,
          ApiErrorCode.BadRequest,
          `Field "${key}" must be an array of warehouse identifiers.`,
          COST_INTELLIGENCE_SECURITY_ERROR_CODES.INVALID_IDENTIFIER,
          { field: key },
        );
      }
      for (const entry of val) {
        out.add(assertSafeIdentifier(entry, key));
      }
    }
    collectReferencedWarehouseIds(val, out, depth + 1);
  }
}

function validateBatchFieldsIfPresent(raw: unknown, depth = 0): void {
  if (depth > MAX_JSON_DEPTH || raw === null || typeof raw !== 'object') return;
  if (Array.isArray(raw)) {
    for (const item of raw) validateBatchFieldsIfPresent(item, depth + 1);
    return;
  }
  const obj = raw as Record<string, unknown>;
  for (const key of Object.keys(obj)) {
    if (key === 'batchId' && obj[key] !== null && obj[key] !== undefined) {
      const check = validateBatchIdentifierStrict(obj[key], 'batchId');
      if (!check.valid) {
        throw new CostIntelligenceApiError(
          400,
          ApiErrorCode.BadRequest,
          check.message,
          COST_INTELLIGENCE_SECURITY_ERROR_CODES.INVALID_IDENTIFIER,
          { field: 'batchId' },
        );
      }
    }
    validateBatchFieldsIfPresent(obj[key], depth + 1);
  }
}

function assertSafeBodyObject(
  req: Request,
  options: { readonly allowNestedTenantId?: boolean } = {},
): Record<string, unknown> {
  if (!isPlainObject(req.body)) {
    throw new CostIntelligenceApiError(
      400,
      ApiErrorCode.BadRequest,
      'Request body must be a JSON object.',
      COST_INTELLIGENCE_SECURITY_ERROR_CODES.UNKNOWN_FIELD,
    );
  }
  assertSafeJsonInput(req.body, {
    allowNestedTenantId: options.allowNestedTenantId,
  });
  return req.body;
}

function safeTimestamp(clock?: () => string): string {
  return clock ? clock() : new Date().toISOString();
}

function emitAudit(
  sink: CostIntelligenceAuditSink | undefined,
  event: CostIntelligenceAuditEvent,
): void {
  if (!sink) return;
  try {
    sink(Object.freeze(event));
  } catch {
    // Audit sink failure must never leak internals or turn denials into 200 OK.
  }
}

// ---------------------------------------------------------------------------
// Router Factory
// ---------------------------------------------------------------------------

interface AuthorizedRequestContext {
  readonly requestId: string;
  readonly correlationId: string;
  readonly principal: AuthPrincipal;
  readonly tenantId: TenantId;
  readonly tenantContext: TenantContext;
}

export function createCostIntelligenceSecurityRouter(
  options: CostIntelligenceSecurityRouterOptions = {},
): Router {
  const router = Router();
  const resolvePrincipal = options.resolvePrincipal;
  const resolveWarehouseAccess = options.resolveWarehouseAccess;
  const auditSink = options.auditSink;

  const audit = (
    req: Request,
    ctx: AuthorizedRequestContext | null,
    params: {
      readonly operationType: string;
      readonly route: string;
      readonly authorizationResult: CostIntelligenceAuthorizationResult;
      readonly outcome: string;
      readonly rejectionCode?: string | null;
      readonly resourceRefs?: readonly string[];
      readonly isReadOnlyEvaluation: boolean;
    },
  ): void => {
    emitAudit(auditSink, {
      requestId: ctx?.requestId ?? req.distrovaContext?.requestId ?? 'missing',
      correlationId: ctx?.correlationId ?? req.distrovaContext?.correlationId ?? 'missing',
      actorId: ctx?.principal.actorId ?? null,
      actorKind: ctx?.principal.actorKind ?? null,
      tenantId: ctx?.tenantId ?? null,
      operationType: params.operationType,
      method: req.method,
      route: params.route,
      authorizationResult: params.authorizationResult,
      outcome: params.outcome,
      rejectionCode: params.rejectionCode ?? null,
      resourceRefs: Object.freeze([...(params.resourceRefs ?? [])]),
      timestamp: safeTimestamp(options.clock),
      isReadOnlyEvaluation: params.isReadOnlyEvaluation,
      isFinancialPosting: false,
      isPersisted: false,
      auditPersisted: false,
    });
  };

  const handleRouterError = (
    err: unknown,
    req: Request,
    res: Response,
    routeLabel: string,
    operationType: string,
    ctx: AuthorizedRequestContext | null,
  ): void => {
    if (err instanceof CostIntelligenceApiError) {
      audit(req, ctx, {
        operationType,
        route: routeLabel,
        authorizationResult: 'denied',
        outcome: err.apiCode,
        rejectionCode: String(err.details.reasonCode ?? err.apiCode),
        isReadOnlyEvaluation: true,
      });
      sendError(req, res, err.statusCode, err.apiCode, err.message, err.details);
      return;
    }
    // Never leak stack traces, internal exceptions, or credentials.
    audit(req, ctx, {
      operationType,
      route: routeLabel,
      authorizationResult: 'denied',
      outcome: ApiErrorCode.InternalError,
      rejectionCode: ApiErrorCode.InternalError,
      isReadOnlyEvaluation: true,
    });
    sendError(
      req,
      res,
      500,
      ApiErrorCode.InternalError,
      'An unexpected server error occurred.',
    );
  };

  /** Step 1: Fail-closed authentication, immutable tenant context, and canonical RBAC. */
  const authenticateAndAuthorize = async (
    req: Request,
    params: {
      readonly requiredPermission: PermissionCode;
      readonly isHumanOnly?: boolean;
      readonly allowAiReadOnly?: boolean;
    },
  ): Promise<AuthorizedRequestContext> => {
    const requestId = req.distrovaContext?.requestId;
    const correlationId = req.distrovaContext?.correlationId;
    if (!requestId || !correlationId) {
      throw new CostIntelligenceApiError(
        400,
        ApiErrorCode.BadRequest,
        'Missing required request correlation context.',
        COST_INTELLIGENCE_SECURITY_ERROR_CODES.MISSING_AUDIT_CONTEXT,
      );
    }

    if (!resolvePrincipal) {
      throw new CostIntelligenceApiError(
        401,
        ApiErrorCode.Unauthorized,
        'Authentication required.',
        COST_INTELLIGENCE_SECURITY_ERROR_CODES.AUTHENTICATION_REQUIRED,
      );
    }

    const principal = await resolvePrincipal(req);
    if (!principal || typeof principal.actorId !== 'string' || principal.actorId.trim().length === 0) {
      throw new CostIntelligenceApiError(
        401,
        ApiErrorCode.Unauthorized,
        'Authentication required.',
        COST_INTELLIGENCE_SECURITY_ERROR_CODES.AUTHENTICATION_REQUIRED,
      );
    }

    if (typeof principal.tenantId !== 'string' || principal.tenantId.trim().length === 0) {
      throw new CostIntelligenceApiError(
        403,
        ApiErrorCode.Forbidden,
        'Verified tenant context is missing.',
        COST_INTELLIGENCE_SECURITY_ERROR_CODES.MISSING_TENANT_CONTEXT,
      );
    }

    const rawTenantHeader = req.header(HTTP_HEADERS.TENANT_ID);
    if (rawTenantHeader && rawTenantHeader.trim() !== principal.tenantId) {
      throw new CostIntelligenceApiError(
        403,
        ApiErrorCode.Forbidden,
        'Tenant header contradicts verified authentication context.',
        COST_INTELLIGENCE_SECURITY_ERROR_CODES.CROSS_TENANT_CONTEXT_MISMATCH,
      );
    }

    const tenantContext: TenantContext = Object.freeze({
      tenantId: principal.tenantId,
      isolationMode: 'strict_row_scoped',
      source: 'auth_token',
    });

    if (
      principal.actorKind === ActorKind.AiAgent &&
      (params.isHumanOnly === true || params.allowAiReadOnly === false)
    ) {
      throw new CostIntelligenceApiError(
        403,
        ApiErrorCode.Forbidden,
        'AI actors are prohibited from policy activation, posting, and mutating operations.',
        COST_INTELLIGENCE_SECURITY_ERROR_CODES.AI_EXECUTION_DENIED,
      );
    }

    const rbac = evaluateGovernanceGuard({
      principal,
      targetTenantId: principal.tenantId,
      requiredPermission: params.requiredPermission,
      isStateMutating: params.isHumanOnly === true,
    });
    if (!rbac.allowed) {
      throw new CostIntelligenceApiError(
        403,
        ApiErrorCode.Forbidden,
        'Insufficient permission for requested operation.',
        COST_INTELLIGENCE_SECURITY_ERROR_CODES.PERMISSION_DENIED,
        { requiredPermission: params.requiredPermission },
      );
    }

    return Object.freeze({
      requestId,
      correlationId,
      principal: Object.freeze({
        actorId: principal.actorId,
        actorKind: principal.actorKind,
        tenantId: principal.tenantId,
        roleIds: Object.freeze([...principal.roleIds]),
        permissions: Object.freeze([...principal.permissions]),
      }),
      tenantId: principal.tenantId,
      tenantContext,
    });
  };

  /** Step 2: Fail-closed MW-GAP-10 warehouse grant resolution + independent ID checks. */
  const resolveAndCheckWarehouses = async (
    req: Request,
    ctx: AuthorizedRequestContext,
    requiredWarehouseIds: readonly string[],
    requiredPermission: PermissionCode,
  ): Promise<WarehouseAccessGrant> => {
    const resolved = resolveWarehouseAccess
      ? await resolveWarehouseAccess(req, ctx.principal, ctx.tenantId)
      : null;
    if (!resolved) {
      throw new CostIntelligenceApiError(
        403,
        ApiErrorCode.Forbidden,
        'Warehouse access authorization is unavailable; failing closed per MW-GAP-10.',
        COST_INTELLIGENCE_SECURITY_ERROR_CODES.WAREHOUSE_ACCESS_UNAVAILABLE,
      );
    }

    const grant: WarehouseAccessGrant = Object.freeze({
      status: 'explicit_allowlist',
      tenantId: ctx.tenantId,
      source: 'server_verified_allowlist',
      allowedWarehouseIds: Object.freeze([...resolved] as WarehouseId[]),
      isPersisted: false,
      grantsWarehouseAccessByDefault: false,
    });

    const scope = evaluateP373TenantAndAccessScope({
      principal: ctx.principal,
      tenantContext: ctx.tenantContext,
      targetTenantId: ctx.tenantId,
      requiredPermission,
      isStateMutating: false,
      warehouseAccessGrant: grant,
      allowLegacyUnassignedAccess: false,
    });
    if (!scope.allowed) {
      throw new CostIntelligenceApiError(
        403,
        ApiErrorCode.Forbidden,
        'Warehouse scope authorization denied.',
        COST_INTELLIGENCE_SECURITY_ERROR_CODES.WAREHOUSE_ACCESS_DENIED,
      );
    }

    const allowSet = new Set(scope.authorizedWarehouseIds.map(String));
    for (const whId of requiredWarehouseIds) {
      const safeWh = assertSafeIdentifier(whId, 'warehouseId');
      if (!allowSet.has(safeWh)) {
        throw new CostIntelligenceApiError(
          403,
          ApiErrorCode.Forbidden,
          'Access to the requested warehouse is denied.',
          COST_INTELLIGENCE_SECURITY_ERROR_CODES.WAREHOUSE_ACCESS_DENIED,
        );
      }
    }

    return grant;
  };

  /** Validate caller payload against tenant + MW-GAP-10 warehouse boundaries. */
  const preparePayloadScope = async (
    req: Request,
    ctx: AuthorizedRequestContext,
    payload: unknown,
    requiredPermission: PermissionCode,
  ): Promise<{ readonly grant: WarehouseAccessGrant; readonly warehouseIds: readonly string[] }> => {
    const whSet = new Set<string>();
    assertNoCrossTenantNestedReferences(payload, ctx.tenantId);
    validateBatchFieldsIfPresent(payload);
    collectReferencedWarehouseIds(payload, whSet);
    const warehouseIds = [...whSet].sort();
    const grant = await resolveAndCheckWarehouses(req, ctx, warehouseIds, requiredPermission);
    return { grant, warehouseIds };
  };

  const register = (
    method: 'get' | 'post',
    routePath: string,
    operationType: string,
    handler: (req: Request, res: Response, ctx: AuthorizedRequestContext) => Promise<void>,
    authConfig: {
      readonly requiredPermission: PermissionCode;
      readonly isHumanOnly?: boolean;
      readonly allowAiReadOnly?: boolean;
    },
  ): void => {
    router[method](routePath, async (req: Request, res: Response) => {
      let ctx: AuthorizedRequestContext | null = null;
      try {
        ctx = await authenticateAndAuthorize(req, authConfig);
        await handler(req, res, ctx);
      } catch (err) {
        handleRouterError(err, req, res, routePath, operationType, ctx);
      }
    });
  };

  const registerBlockedMutation = (
    routePath: string,
    operationType: string,
    requiredPermission: PermissionCode,
  ): void => {
    router.post(routePath, async (req: Request, res: Response) => {
      let ctx: AuthorizedRequestContext | null = null;
      try {
        ctx = await authenticateAndAuthorize(req, {
          requiredPermission,
          isHumanOnly: true,
          allowAiReadOnly: false,
        });
        assertSafeBodyObject(req, { allowNestedTenantId: true });
        assertNoCrossTenantNestedReferences(req.body, ctx.tenantId);
        audit(req, ctx, {
          operationType,
          route: routePath,
          authorizationResult: 'blocked_mutation',
          outcome: COST_INTELLIGENCE_SECURITY_ERROR_CODES.PRODUCTION_MUTATION_BLOCKED,
          rejectionCode: COST_INTELLIGENCE_SECURITY_ERROR_CODES.DURABLE_PERSISTENCE_BLOCKED,
          isReadOnlyEvaluation: false,
        });
        sendError(
          req,
          res,
          403,
          ApiErrorCode.Forbidden,
          `Operation "${operationType}" is blocked: permanent policy activation, durable persistence, and financial posting are unavailable.`,
          {
            reasonCode: COST_INTELLIGENCE_SECURITY_ERROR_CODES.PRODUCTION_MUTATION_BLOCKED,
            postingGuard: COST_INTELLIGENCE_SECURITY_ERROR_CODES.WAREHOUSE_POSTING_DISABLED,
            persistenceStatus: COST_INTELLIGENCE_SECURITY_ERROR_CODES.DURABLE_PERSISTENCE_BLOCKED,
            isPersisted: false,
            isFinancialPosting: false,
            costingPolicyActivated: false,
          },
        );
      } catch (err) {
        handleRouterError(err, req, res, routePath, operationType, ctx);
      }
    });
  };

  const requireRequestEnvelope = (
    body: Record<string, unknown>,
  ): {
    readonly request: Record<string, unknown>;
    readonly referenceTime: string;
    readonly maxAgeMs: number;
  } => {
    assertAllowedKeys(body, ['request', 'referenceTime', 'maxAgeMs']);
    if (!isPlainObject(body.request)) {
      throw new CostIntelligenceApiError(
        400,
        ApiErrorCode.BadRequest,
        'Field "request" must be a plain JSON object.',
        COST_INTELLIGENCE_SECURITY_ERROR_CODES.UNKNOWN_FIELD,
        { field: 'request' },
      );
    }
    const referenceTime = requireStrictTimestamp(body.referenceTime, 'referenceTime');
    const maxAgeMs = requireNonNegativeFiniteNumber(body.maxAgeMs, 'maxAgeMs', MAX_AGE_MS_LIMIT);
    return { request: body.request, referenceTime, maxAgeMs };
  };

  // =========================================================================
  // A. Read-Only Capability & Governance Manifest
  // =========================================================================

  register(
    'get',
    '/status',
    'cost_intelligence.status',
    async (req, res, ctx) => {
      assertAllowedQueryParams(req, []);
      await resolveAndCheckWarehouses(req, ctx, [], INVENTORY_PERMISSIONS.READ);
      audit(req, ctx, {
        operationType: 'cost_intelligence.status',
        route: '/status',
        authorizationResult: 'allowed',
        outcome: 'OK',
        isReadOnlyEvaluation: true,
      });
      sendSuccess(
        req,
        res,
        serializeSafeForJson({
          capabilities: COST_INTELLIGENCE_CAPABILITIES,
          nonClaims: COST_INTELLIGENCE_API_NON_CLAIMS,
          openBlockers: COST_INTELLIGENCE_OPEN_BLOCKERS,
        }),
      );
    },
    { requiredPermission: INVENTORY_PERMISSIONS.READ, allowAiReadOnly: true },
  );

  // =========================================================================
  // B. P3.9.8 — Inventory Valuation Snapshot Evaluation (Pure Read-Only)
  // =========================================================================

  register(
    'post',
    '/valuation/evaluate',
    'cost_intelligence.valuation.evaluate',
    async (req, res, ctx) => {
      assertAllowedQueryParams(req, []);
      const body = assertSafeBodyObject(req, { allowNestedTenantId: true });
      const { request, referenceTime, maxAgeMs } = requireRequestEnvelope(body);
      const { grant, warehouseIds } = await preparePayloadScope(
        req,
        ctx,
        request,
        INVENTORY_PERMISSIONS.READ,
      );

      const result = evaluateInventoryValuationSnapshot(
        request as unknown as InventoryValuationRequest,
        {
          tenantContext: ctx.tenantContext,
          warehouseAccessGrant: grant,
          referenceTime,
          maxAgeMs,
          allowLegacyUnassignedAccess: false,
        },
      );

      audit(req, ctx, {
        operationType: 'cost_intelligence.valuation.evaluate',
        route: '/valuation/evaluate',
        authorizationResult: 'allowed',
        outcome: result.ok ? 'EVALUATED' : 'VALIDATION_FINDINGS',
        resourceRefs: warehouseIds,
        isReadOnlyEvaluation: true,
      });

      const serialized = serializeInventoryValuationForJson(result);
      sendSuccess(
        req,
        res,
        serializeSafeForJson({
          ...(serialized as Record<string, unknown>),
          apiNonClaims: COST_INTELLIGENCE_API_NON_CLAIMS,
        }),
      );
    },
    { requiredPermission: INVENTORY_PERMISSIONS.READ, allowAiReadOnly: true },
  );

  // =========================================================================
  // C. P3.9.9 — COGS & Gross Margin Intelligence Evaluation (Pure Read-Only)
  // =========================================================================

  register(
    'post',
    '/cogs-margin/evaluate',
    'cost_intelligence.cogs_margin.evaluate',
    async (req, res, ctx) => {
      assertAllowedQueryParams(req, []);
      const body = assertSafeBodyObject(req, { allowNestedTenantId: true });
      const { request, referenceTime, maxAgeMs } = requireRequestEnvelope(body);
      const { grant, warehouseIds } = await preparePayloadScope(
        req,
        ctx,
        request,
        INVENTORY_PERMISSIONS.READ,
      );

      const result = evaluateCogsAndGrossMargin(
        request as unknown as CogsGrossMarginRequest,
        {
          tenantContext: ctx.tenantContext,
          warehouseAccessGrant: grant,
          referenceTime,
          maxAgeMs,
          allowLegacyUnassignedAccess: false,
        },
      );

      audit(req, ctx, {
        operationType: 'cost_intelligence.cogs_margin.evaluate',
        route: '/cogs-margin/evaluate',
        authorizationResult: 'allowed',
        outcome: result.ok ? 'EVALUATED' : 'VALIDATION_FINDINGS',
        resourceRefs: warehouseIds,
        isReadOnlyEvaluation: true,
      });

      const serialized = serializeCogsGrossMarginForJson(result);
      sendSuccess(
        req,
        res,
        serializeSafeForJson({
          ...(serialized as Record<string, unknown>),
          apiNonClaims: COST_INTELLIGENCE_API_NON_CLAIMS,
        }),
      );
    },
    { requiredPermission: INVENTORY_PERMISSIONS.READ, allowAiReadOnly: true },
  );

  // =========================================================================
  // D. P3.9.10 — Returns, Damage & Cost Reconciliation (Pure Read-Only)
  // =========================================================================

  register(
    'post',
    '/returns-damage/reconcile',
    'cost_intelligence.returns_damage.reconcile',
    async (req, res, ctx) => {
      assertAllowedQueryParams(req, []);
      const body = assertSafeBodyObject(req, { allowNestedTenantId: true });
      const { request, referenceTime, maxAgeMs } = requireRequestEnvelope(body);
      const { grant, warehouseIds } = await preparePayloadScope(
        req,
        ctx,
        request,
        INVENTORY_PERMISSIONS.READ,
      );

      const result = evaluateReturnsDamageReconciliation(
        request as unknown as ReturnsDamageReconciliationRequest,
        {
          tenantContext: ctx.tenantContext,
          warehouseAccessGrant: grant,
          referenceTime,
          maxAgeMs,
        },
      );

      audit(req, ctx, {
        operationType: 'cost_intelligence.returns_damage.reconcile',
        route: '/returns-damage/reconcile',
        authorizationResult: 'allowed',
        outcome: result.ok ? 'EVALUATED' : 'VALIDATION_FINDINGS',
        resourceRefs: warehouseIds,
        isReadOnlyEvaluation: true,
      });

      const serialized = serializeReturnsDamageReconciliationForJson(result);
      sendSuccess(
        req,
        res,
        serializeSafeForJson({
          ...(serialized as Record<string, unknown>),
          apiNonClaims: COST_INTELLIGENCE_API_NON_CLAIMS,
        }),
      );
    },
    { requiredPermission: INVENTORY_PERMISSIONS.READ, allowAiReadOnly: true },
  );

  // =========================================================================
  // E. Honest 501 Unbacked Live-Database Read Routes (Zero Fabricated Rows)
  // =========================================================================

  const registerUnbackedRead = (
    routePath: string,
    operationType: string,
    allowedQueryParams: readonly string[],
  ): void => {
    register(
      'get',
      routePath,
      operationType,
      async (req, res, ctx) => {
        assertAllowedQueryParams(req, allowedQueryParams);
        const whIds: string[] = [];
        if (req.query.warehouseId !== undefined) {
          whIds.push(assertSafeIdentifier(req.query.warehouseId, 'warehouseId'));
        }
        if (req.query.productId !== undefined) {
          assertSafeIdentifier(req.query.productId, 'productId');
        }
        if (req.query.batchId !== undefined) {
          const check = validateBatchIdentifierStrict(req.query.batchId, 'batchId');
          if (!check.valid) {
            throw new CostIntelligenceApiError(
              400,
              ApiErrorCode.BadRequest,
              check.message,
              COST_INTELLIGENCE_SECURITY_ERROR_CODES.INVALID_IDENTIFIER,
              { field: 'batchId' },
            );
          }
        }
        await resolveAndCheckWarehouses(req, ctx, whIds, INVENTORY_PERMISSIONS.READ);

        audit(req, ctx, {
          operationType,
          route: routePath,
          authorizationResult: 'allowed',
          outcome: COST_INTELLIGENCE_SECURITY_ERROR_CODES.AUTHORITATIVE_SOURCE_UNAVAILABLE,
          resourceRefs: whIds,
          isReadOnlyEvaluation: true,
        });

        sendError(
          req,
          res,
          501,
          ApiErrorCode.NotImplemented,
          'Live persisted cost-layer, valuation, and sales-ledger reads are not implemented in this repository.',
          {
            reasonCode: COST_INTELLIGENCE_SECURITY_ERROR_CODES.AUTHORITATIVE_SOURCE_UNAVAILABLE,
            persistenceStatus: COST_INTELLIGENCE_SECURITY_ERROR_CODES.DURABLE_PERSISTENCE_BLOCKED,
            liveDatabaseBacked: false,
            isPersisted: false,
          },
        );
      },
      { requiredPermission: INVENTORY_PERMISSIONS.READ, allowAiReadOnly: true },
    );
  };

  registerUnbackedRead(
    '/valuation',
    'cost_intelligence.valuation.read',
    ['productId', 'warehouseId', 'batchId'],
  );
  registerUnbackedRead(
    '/cogs-margin',
    'cost_intelligence.cogs_margin.read',
    ['productId', 'warehouseId', 'batchId'],
  );
  registerUnbackedRead(
    '/returns-damage',
    'cost_intelligence.returns_damage.read',
    ['productId', 'warehouseId', 'batchId'],
  );

  // =========================================================================
  // F. Permanently Blocked Policy Activation, Posting & Mutation Routes (403)
  // =========================================================================

  registerBlockedMutation('/policy/activate', 'cost_intelligence.policy.activate', INVENTORY_PERMISSIONS.WRITE);
  registerBlockedMutation('/valuation/post', 'cost_intelligence.valuation.post', INVENTORY_PERMISSIONS.WRITE);
  registerBlockedMutation('/cogs/post', 'cost_intelligence.cogs.post', INVENTORY_PERMISSIONS.WRITE);
  registerBlockedMutation('/write-offs', 'cost_intelligence.write_offs.post', INVENTORY_PERMISSIONS.WRITE);
  registerBlockedMutation('/journals', 'cost_intelligence.journals.post', INVENTORY_PERMISSIONS.WRITE);

  // =========================================================================
  // G. Explicit 405 Method Not Allowed for Mutating HTTP Verbs
  // =========================================================================

  const rejectUnsupportedMethod = async (req: Request, res: Response): Promise<void> => {
    let ctx: AuthorizedRequestContext | null = null;
    try {
      ctx = await authenticateAndAuthorize(req, {
        requiredPermission: INVENTORY_PERMISSIONS.READ,
        allowAiReadOnly: false,
      });
      res.setHeader('Allow', 'GET, POST');
      audit(req, ctx, {
        operationType: 'cost_intelligence.method_not_allowed',
        route: req.path,
        authorizationResult: 'denied',
        outcome: COST_INTELLIGENCE_SECURITY_ERROR_CODES.METHOD_NOT_ALLOWED,
        rejectionCode: COST_INTELLIGENCE_SECURITY_ERROR_CODES.METHOD_NOT_ALLOWED,
        isReadOnlyEvaluation: false,
      });
      sendError(
        req,
        res,
        405,
        ApiErrorCode.BadRequest,
        `HTTP method "${req.method}" is not supported on this read-only API.`,
        {
          reasonCode: COST_INTELLIGENCE_SECURITY_ERROR_CODES.METHOD_NOT_ALLOWED,
        },
      );
    } catch (err) {
      handleRouterError(err, req, res, req.path, 'cost_intelligence.method_not_allowed', ctx);
    }
  };

  router.put('*', rejectUnsupportedMethod);
  router.patch('*', rejectUnsupportedMethod);
  router.delete('*', rejectUnsupportedMethod);

  return router;
}
