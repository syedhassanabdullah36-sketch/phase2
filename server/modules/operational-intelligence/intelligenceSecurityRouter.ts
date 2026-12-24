/**
 * P3.8.10 — Secure Read-Only Inventory Intelligence & Insight Lifecycle API Router.
 *
 * Mounted at `/api/intelligence` inside `server/app.ts`.
 *
 * SECURITY & ARCHITECTURAL BOUNDARIES (STRICT):
 * - Composes existing DISTROVA authorities with ZERO duplication:
 *   - `PrincipalResolver` (verified auth context; defaults fail-closed -> 401)
 *   - `WarehouseAccessResolver` (`MW-GAP-10` server-side allowlist; defaults fail-closed -> 403)
 *   - `evaluateGovernanceGuard` + canonical `INVENTORY_PERMISSIONS`,
 *     `WAREHOUSE_PERMISSIONS`, `PLANNING_PERMISSIONS` (NO invented insight permissions/roles)
 *   - `evaluateP373TenantAndAccessScope` for tenant + warehouse isolation
 *   - Pure P3.8.2–P3.8.9 read-only evaluators & JSON serializers
 *   - `sendSuccess` / `sendError` sanitized API response envelopes
 * - ZERO database/ORM/SQL access, ZERO durable insight persistence, ZERO inventory
 *   or financial posting, ZERO approval execution, ZERO schedulers, ZERO AI execution.
 * - Preserves Production Blockers A & B, P3.5 `HIGH-01`, `WAREHOUSE_POSTING_DISABLED`,
 *   unresolved `MW-GAP-10`, P2.4 migration reconciliation, and Master Integration I1–I14 HOLD.
 * - Audit hook emits structured, non-persisted security/denial events (`auditPersisted: false`)
 *   and never logs bearer tokens, credentials, or raw request payloads.
 */

import { Router, type NextFunction, type Request, type Response } from 'express';
import { ApiErrorCode } from '../../../src/shared/api.ts';
import { validateBatchIdentifierStrict } from '../../../src/shared/batchInventory.ts';
import { HTTP_HEADERS } from '../../../src/shared/constants.ts';
import { evaluateDeadStockAndExcessInventory } from '../../../src/shared/deadStockExcessIntelligence.ts';
import {
  buildDemandProfile,
  generateDemandForecast,
  validateDemandEvidence,
  type DemandForecastPolicy,
  type DemandProfileOptions,
} from '../../../src/shared/demandIntelligence.ts';
import { evaluateExpiryAndBatchRisk } from '../../../src/shared/expiryBatchRisk.ts';
import {
  classifyInsightEvidenceUpdate,
  deriveInsightIdentity,
  evaluateInsightExpiration,
  evaluateInsightTransition,
  type InsightExpirationPolicy,
  type InsightLifecycleEvent,
} from '../../../src/shared/insightLifecycle.ts';
import {
  INVENTORY_PERMISSIONS,
  InventoryErrorCode,
} from '../../../src/shared/inventory.ts';
import {
  parseStrictIsoTimestamp,
  validateAndNormalizeInventoryEvidenceSnapshot,
} from '../../../src/shared/inventoryEvidenceContracts.ts';
import { PLANNING_PERMISSIONS } from '../../../src/shared/planningContracts.ts';
import { evaluateRecommendationsAndImpact } from '../../../src/shared/recommendationEngine.ts';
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
import { evaluateStockHealthAndRisk } from '../../../src/shared/stockHealthRisk.ts';
import {
  WAREHOUSE_PERMISSIONS,
  type WarehouseId,
} from '../../../src/shared/warehouse.ts';
import { evaluateWarehouseIntelligence } from '../../../src/shared/warehouseIntelligence.ts';
import { sendError, sendSuccess } from '../../middleware/requestContext.ts';
import type { PrincipalResolver } from '../core-distribution/catalogue/router.ts';
import type { WarehouseAccessResolver } from '../core-distribution/inventory/warehouseRouter.ts';

// ---------------------------------------------------------------------------
// Public Router Contracts & Governance Constants
// ---------------------------------------------------------------------------

export type IntelligenceAuthorizationResult = 'allowed' | 'denied' | 'blocked_mutation';

export interface IntelligenceAuditEvent {
  readonly requestId: string;
  readonly correlationId: string;
  readonly actorId: string | null;
  readonly actorKind: ActorKind | null;
  readonly tenantId: TenantId | null;
  readonly operationType: string;
  readonly method: string;
  readonly route: string;
  readonly authorizationResult: IntelligenceAuthorizationResult;
  readonly outcome: string;
  readonly rejectionCode: string | null;
  readonly resourceRefs: readonly string[];
  readonly timestamp: string;
  readonly isAdvisoryOperation: boolean;
  readonly isPhysicalOperation: false;
  readonly isPersisted: false;
  readonly auditPersisted: false;
}

export type IntelligenceAuditSink = (event: IntelligenceAuditEvent) => void;

export interface IntelligenceSecurityRouterOptions {
  /** Authoritative principal resolver backed by verified auth middleware (defaults fail-closed -> 401). */
  readonly resolvePrincipal?: PrincipalResolver;
  /** Trusted server-side warehouse allowlist resolver for MW-GAP-10 (defaults fail-closed -> 403). */
  readonly resolveWarehouseAccess?: WarehouseAccessResolver;
  /** Optional non-persistent audit event sink (never logs secrets or raw payloads). */
  readonly auditSink?: IntelligenceAuditSink;
  /** Optional deterministic clock override for tests. */
  readonly clock?: () => string;
}

export const INTELLIGENCE_SECURITY_ERROR_CODES = Object.freeze({
  AUTHENTICATION_REQUIRED: 'AUTHENTICATION_REQUIRED',
  MISSING_TENANT_CONTEXT: 'MISSING_TENANT_CONTEXT',
  CROSS_TENANT_CONTEXT_MISMATCH: 'CROSS_TENANT_CONTEXT_MISMATCH',
  CROSS_TENANT_REFERENCE_REJECTED: 'CROSS_TENANT_REFERENCE_REJECTED',
  TENANT_QUERY_FORBIDDEN: 'TENANT_QUERY_FORBIDDEN',
  TENANT_BODY_FORBIDDEN: 'TENANT_BODY_FORBIDDEN',
  PRIVILEGED_FIELD_FORBIDDEN: 'PRIVILEGED_FIELD_FORBIDDEN',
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
  MISSING_AUDIT_CONTEXT: 'MISSING_AUDIT_CONTEXT',
});

export const INTELLIGENCE_API_NON_CLAIMS = Object.freeze({
  isReadOnlyEvaluation: true,
  isAdvisoryOnly: true,
  isPersisted: false,
  durablePersistenceStatus: 'BLOCKED' as const,
  isInventoryPosted: false,
  warehousePostingEnabled: false,
  isConcurrencySafeAcrossCallers: false,
  authoritativeIdempotencyBacked: false,
  mwGap10PersistedAuthResolved: false,
  insightSpecificRbacRatified: false,
  forecastBacktestStatus: 'NOT_BACKTESTED' as const,
});

export const INTELLIGENCE_OPEN_BLOCKERS = Object.freeze([
  'PRODUCTION_BLOCKER_A_NO_SHARED_POSTGRESQL_ACID',
  'PRODUCTION_BLOCKER_B_NO_PERSISTED_IDEMPOTENCY',
  'P3_5_HIGH_01_UNRESOLVED',
  'WAREHOUSE_POSTING_DISABLED',
  'MW_GAP_10_NO_PERSISTED_WAREHOUSE_AUTHORIZATION',
  'P2_4_MIGRATION_RECONCILIATION_HOLD',
  'MASTER_INTEGRATION_I1_I14_HOLD',
  'NO_DURABLE_INSIGHT_PERSISTENCE',
  'NO_RATIFIED_INSIGHT_SPECIFIC_RBAC_POLICY',
] as const);

// ---------------------------------------------------------------------------
// Input Hardening & Safe Serialization Constants / Helpers
// ---------------------------------------------------------------------------

const SAFE_ID_PATTERN = /^[a-zA-Z0-9._:-]{1,128}$/;
const MAX_JSON_DEPTH = 12;
const MAX_COLLECTION_SIZE = 200;
const MAX_TOTAL_NODES = 2500;
const MAX_PAGE_LIMIT = 100;
const MAX_STRING_FIELD_LENGTH = 2048;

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
  'mutatesLedger',
  'mutatesInventory',
  'mutatesReservations',
  'isProductionSafe',
]);

/**
 * Subset of keys that legitimately appear inside historical P3.8.9
 * `InsightLifecycleRecord` / `InsightLifecycleEvent` snapshots (never used for
 * server authentication, authorization, or persistence claims).
 */
const HISTORICAL_RECORD_NESTED_KEYS: ReadonlySet<string> = new Set([
  'actorId',
  'actorKind',
  'roleIds',
  'isPersisted',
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

const ALLOWED_INSIGHT_STATES: ReadonlySet<string> = new Set([
  'ACTIVE',
  'ACKNOWLEDGED',
  'RESOLVED',
  'DISMISSED',
  'EXPIRED',
  'SUPERSEDED',
]);

class IntelligenceApiError extends Error {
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
    this.name = 'IntelligenceApiError';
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
 * Converts any unexpected BigInt values to decimal strings and rejects non-finite
 * numbers so JSON responses never throw `TypeError: Do not know how to serialize a BigInt`.
 */
function serializeSafeForJson<T>(value: T): unknown {
  return JSON.parse(
    JSON.stringify(value, (_key, v: unknown) => {
      if (typeof v === 'bigint') {
        return v.toString(10);
      }
      if (typeof v === 'number' && !Number.isFinite(v)) {
        throw new IntelligenceApiError(
          400,
          ApiErrorCode.BadRequest,
          'Non-finite numeric value cannot be serialized safely.',
          INTELLIGENCE_SECURITY_ERROR_CODES.INVALID_NUMERIC_VALUE,
        );
      }
      return v;
    }),
  ) as unknown;
}

/**
 * Recursively scans JSON input for prototype-pollution keys, accessor descriptors,
 * non-finite numbers, privileged mass-assignment fields, oversized strings,
 * excessive nesting depth, oversized arrays, and total node count bombs.
 */
function assertSafeJsonInput(
  raw: unknown,
  options: {
    readonly allowNestedTenantId?: boolean;
    readonly allowHistoricalRecordFieldsUnder?: ReadonlySet<string>;
    readonly inHistoricalRecord?: boolean;
    readonly inNonClaims?: boolean;
    readonly depth?: number;
    readonly state?: { nodes: number };
    readonly seen?: WeakSet<object>;
  } = {},
): void {
  const depth = options.depth ?? 0;
  const state = options.state ?? { nodes: 0 };
  const seen = options.seen ?? new WeakSet<object>();

  state.nodes += 1;
  if (state.nodes > MAX_TOTAL_NODES) {
    throw new IntelligenceApiError(
      400,
      ApiErrorCode.BadRequest,
      `Request node count exceeds maximum (${MAX_TOTAL_NODES}).`,
      INTELLIGENCE_SECURITY_ERROR_CODES.COLLECTION_LIMIT_EXCEEDED,
    );
  }
  if (depth > MAX_JSON_DEPTH) {
    throw new IntelligenceApiError(
      400,
      ApiErrorCode.BadRequest,
      `Request nesting depth exceeds maximum (${MAX_JSON_DEPTH}).`,
      INTELLIGENCE_SECURITY_ERROR_CODES.PAYLOAD_DEPTH_EXCEEDED,
    );
  }

  if (raw === null || raw === undefined) return;
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw)) {
      throw new IntelligenceApiError(
        400,
        ApiErrorCode.BadRequest,
        'Non-finite numeric values (NaN/Infinity) are rejected.',
        INTELLIGENCE_SECURITY_ERROR_CODES.INVALID_NUMERIC_VALUE,
      );
    }
    return;
  }
  if (typeof raw === 'string') {
    if (raw.length > MAX_STRING_FIELD_LENGTH) {
      throw new IntelligenceApiError(
        400,
        ApiErrorCode.BadRequest,
        `String field exceeds maximum allowed length (${MAX_STRING_FIELD_LENGTH}).`,
        INTELLIGENCE_SECURITY_ERROR_CODES.COLLECTION_LIMIT_EXCEEDED,
      );
    }
    return;
  }
  if (typeof raw === 'boolean') return;
  if (typeof raw === 'bigint') {
    // JSON bodies cannot natively hold BigInt, but guard in-process callers safely.
    throw new IntelligenceApiError(
      400,
      ApiErrorCode.BadRequest,
      'Raw BigInt values must be encoded as decimal strings.',
      INTELLIGENCE_SECURITY_ERROR_CODES.INVALID_NUMERIC_VALUE,
    );
  }
  if (typeof raw !== 'object') {
    throw new IntelligenceApiError(
      400,
      ApiErrorCode.BadRequest,
      'Unsupported value type in request payload.',
      INTELLIGENCE_SECURITY_ERROR_CODES.UNSAFE_OBJECT_STRUCTURE,
    );
  }

  if (seen.has(raw)) {
    throw new IntelligenceApiError(
      400,
      ApiErrorCode.BadRequest,
      'Circular object reference rejected.',
      INTELLIGENCE_SECURITY_ERROR_CODES.UNSAFE_OBJECT_STRUCTURE,
    );
  }
  seen.add(raw);

  try {
    if (Array.isArray(raw)) {
      if (raw.length > MAX_COLLECTION_SIZE) {
        throw new IntelligenceApiError(
          400,
          ApiErrorCode.BadRequest,
          `Array length exceeds maximum allowed size (${MAX_COLLECTION_SIZE}).`,
          INTELLIGENCE_SECURITY_ERROR_CODES.COLLECTION_LIMIT_EXCEEDED,
        );
      }
      for (let i = 0; i < raw.length; i += 1) {
        const desc = Object.getOwnPropertyDescriptor(raw, i);
        if (desc && (typeof desc.get === 'function' || typeof desc.set === 'function')) {
          throw new IntelligenceApiError(
            400,
            ApiErrorCode.BadRequest,
            'Accessor property (getter/setter) is forbidden.',
            INTELLIGENCE_SECURITY_ERROR_CODES.UNSAFE_OBJECT_STRUCTURE,
          );
        }
        assertSafeJsonInput(raw[i], {
          allowNestedTenantId: options.allowNestedTenantId,
          allowHistoricalRecordFieldsUnder: options.allowHistoricalRecordFieldsUnder,
          inHistoricalRecord: options.inHistoricalRecord,
          inNonClaims: options.inNonClaims,
          depth: depth + 1,
          state,
          seen,
        });
      }
      return;
    }

    if (!isPlainObject(raw)) {
      throw new IntelligenceApiError(
        400,
        ApiErrorCode.BadRequest,
        'Request body must contain plain JSON objects only.',
        INTELLIGENCE_SECURITY_ERROR_CODES.UNSAFE_OBJECT_STRUCTURE,
      );
    }

    for (const key of Object.keys(raw)) {
      if (DANGEROUS_KEYS.has(key)) {
        throw new IntelligenceApiError(
          400,
          ApiErrorCode.BadRequest,
          'Unsafe object property name rejected.',
          INTELLIGENCE_SECURITY_ERROR_CODES.PROTOTYPE_POLLUTION_REJECTED,
          { field: key },
        );
      }
      const desc = Object.getOwnPropertyDescriptor(raw, key);
      if (desc && (typeof desc.get === 'function' || typeof desc.set === 'function')) {
        throw new IntelligenceApiError(
          400,
          ApiErrorCode.BadRequest,
          'Accessor property (getter/setter) is forbidden.',
          INTELLIGENCE_SECURITY_ERROR_CODES.UNSAFE_OBJECT_STRUCTURE,
          { field: key },
        );
      }
      if (depth === 0 && PRIVILEGED_BODY_KEYS.has(key)) {
        const code = TENANT_ID_KEYS.has(key)
          ? INTELLIGENCE_SECURITY_ERROR_CODES.TENANT_BODY_FORBIDDEN
          : INTELLIGENCE_SECURITY_ERROR_CODES.PRIVILEGED_FIELD_FORBIDDEN;
        throw new IntelligenceApiError(
          403,
          ApiErrorCode.Forbidden,
          `Client-supplied field "${key}" is forbidden; security context is derived exclusively on the server.`,
          code,
          { field: key },
        );
      }
      if (depth > 0 && PRIVILEGED_BODY_KEYS.has(key)) {
        const isNestedTenantAllowed = options.allowNestedTenantId === true && TENANT_ID_KEYS.has(key);
        const isHistoricalFieldAllowed =
          options.inHistoricalRecord === true && HISTORICAL_RECORD_NESTED_KEYS.has(key);
        const isSafeNonClaimsFalse =
          options.inNonClaims === true && key === 'isPersisted' && raw[key] === false;
        if (!isNestedTenantAllowed && !isHistoricalFieldAllowed && !isSafeNonClaimsFalse) {
          throw new IntelligenceApiError(
            403,
            ApiErrorCode.Forbidden,
            `Nested privileged field "${key}" is forbidden.`,
            INTELLIGENCE_SECURITY_ERROR_CODES.PRIVILEGED_FIELD_FORBIDDEN,
            { field: key },
          );
        }
      }
      const nextInHistorical =
        options.inHistoricalRecord === true ||
        (depth === 0 && options.allowHistoricalRecordFieldsUnder?.has(key) === true);
      const nextInNonClaims = depth >= 1 && key === 'nonClaims';
      assertSafeJsonInput(raw[key], {
        allowNestedTenantId: options.allowNestedTenantId,
        allowHistoricalRecordFieldsUnder: options.allowHistoricalRecordFieldsUnder,
        inHistoricalRecord: nextInHistorical,
        inNonClaims: nextInNonClaims,
        depth: depth + 1,
        state,
        seen,
      });
    }
  } finally {
    seen.delete(raw);
  }
}

function assertAllowedKeys(
  obj: Record<string, unknown>,
  allowed: readonly string[],
): void {
  const allowSet = new Set(allowed);
  for (const key of Object.keys(obj)) {
    if (!allowSet.has(key)) {
      throw new IntelligenceApiError(
        400,
        ApiErrorCode.BadRequest,
        `Unsupported field "${key}".`,
        INTELLIGENCE_SECURITY_ERROR_CODES.UNKNOWN_FIELD,
        { field: key },
      );
    }
  }
}

function assertAllowedQueryParams(req: Request, allowed: readonly string[]): void {
  const allowSet = new Set(allowed);
  for (const key of Object.keys(req.query)) {
    if (TENANT_ID_KEYS.has(key)) {
      throw new IntelligenceApiError(
        400,
        ApiErrorCode.BadRequest,
        `Query parameter "${key}" is forbidden; tenant scope is derived exclusively from verified authentication context.`,
        INTELLIGENCE_SECURITY_ERROR_CODES.TENANT_QUERY_FORBIDDEN,
        { field: key },
      );
    }
    if (DANGEROUS_KEYS.has(key)) {
      throw new IntelligenceApiError(
        400,
        ApiErrorCode.BadRequest,
        'Unsafe query parameter rejected.',
        INTELLIGENCE_SECURITY_ERROR_CODES.PROTOTYPE_POLLUTION_REJECTED,
        { field: key },
      );
    }
    if (!allowSet.has(key)) {
      throw new IntelligenceApiError(
        400,
        ApiErrorCode.BadRequest,
        `Unsupported query parameter "${key}".`,
        INTELLIGENCE_SECURITY_ERROR_CODES.UNKNOWN_FIELD,
        { field: key },
      );
    }
  }
}

function assertSafeIdentifier(raw: unknown, fieldName: string): string {
  if (typeof raw !== 'string' || !SAFE_ID_PATTERN.test(raw)) {
    throw new IntelligenceApiError(
      400,
      ApiErrorCode.BadRequest,
      `Invalid identifier for "${fieldName}".`,
      INTELLIGENCE_SECURITY_ERROR_CODES.INVALID_IDENTIFIER,
      { field: fieldName },
    );
  }
  return raw;
}

function parseOptionalStrictTimestamp(raw: unknown, fieldName: string): string | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== 'string') {
    throw new IntelligenceApiError(
      400,
      ApiErrorCode.BadRequest,
      `Field "${fieldName}" must be a strict ISO-8601 timestamp string.`,
      INTELLIGENCE_SECURITY_ERROR_CODES.INVALID_TIMESTAMP,
      { field: fieldName },
    );
  }
  const parsed = parseStrictIsoTimestamp(raw, fieldName);
  if (!parsed.valid) {
    throw new IntelligenceApiError(
      400,
      ApiErrorCode.BadRequest,
      `Field "${fieldName}" is not a valid ISO-8601 timestamp.`,
      INTELLIGENCE_SECURITY_ERROR_CODES.INVALID_TIMESTAMP,
      { field: fieldName },
    );
  }
  return parsed.value.utc;
}

function parseOptionalNonNegativeNumber(raw: unknown, fieldName: string, max: number): number | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < 0 || raw > max) {
    throw new IntelligenceApiError(
      400,
      ApiErrorCode.BadRequest,
      `Field "${fieldName}" must be a finite number between 0 and ${max}.`,
      INTELLIGENCE_SECURITY_ERROR_CODES.INVALID_NUMERIC_VALUE,
      { field: fieldName },
    );
  }
  return raw;
}

function parseBoundedPagination(req: Request): { readonly limit: number; readonly cursor: string | null } {
  let limit = 25;
  const rawLimit = req.query.limit;
  if (rawLimit !== undefined) {
    if (typeof rawLimit !== 'string' || !/^[1-9][0-9]*$/.test(rawLimit)) {
      throw new IntelligenceApiError(
        400,
        ApiErrorCode.BadRequest,
        'Query parameter "limit" must be a positive integer.',
        INTELLIGENCE_SECURITY_ERROR_CODES.INVALID_NUMERIC_VALUE,
        { field: 'limit' },
      );
    }
    const n = Number.parseInt(rawLimit, 10);
    if (!Number.isSafeInteger(n) || n < 1 || n > MAX_PAGE_LIMIT) {
      throw new IntelligenceApiError(
        400,
        ApiErrorCode.BadRequest,
        `Query parameter "limit" must be between 1 and ${MAX_PAGE_LIMIT}.`,
        INTELLIGENCE_SECURITY_ERROR_CODES.COLLECTION_LIMIT_EXCEEDED,
        { field: 'limit' },
      );
    }
    limit = n;
  }
  let cursor: string | null = null;
  if (req.query.cursor !== undefined) {
    cursor = assertSafeIdentifier(req.query.cursor, 'cursor');
  }
  return { limit, cursor };
}

/**
 * Verifies every nested `tenantId` / `targetTenantId` / `customerTenantId` matches
 * the verified server `tenantId`. Prevents cross-tenant nested IDOR/spoofing.
 */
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
        throw new IntelligenceApiError(
          403,
          ApiErrorCode.Forbidden,
          `Nested "${key}" does not match the verified tenant context.`,
          INTELLIGENCE_SECURITY_ERROR_CODES.CROSS_TENANT_REFERENCE_REJECTED,
          { field: key },
        );
      }
    }
    assertNoCrossTenantNestedReferences(obj[key], verifiedTenantId, depth + 1);
  }
}

/**
 * Recursively extracts all non-null warehouse ID references from caller payloads
 * so MW-GAP-10 allowlist enforcement checks every referenced warehouse before evaluation.
 */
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
        throw new IntelligenceApiError(
          400,
          ApiErrorCode.BadRequest,
          `Invalid warehouse identifier for "${key}".`,
          INTELLIGENCE_SECURITY_ERROR_CODES.INVALID_IDENTIFIER,
          { field: key },
        );
      }
    } else if (MULTI_WAREHOUSE_KEYS.has(key) && val !== undefined && val !== null) {
      if (!Array.isArray(val)) {
        throw new IntelligenceApiError(
          400,
          ApiErrorCode.BadRequest,
          `Field "${key}" must be an array of warehouse identifiers.`,
          INTELLIGENCE_SECURITY_ERROR_CODES.INVALID_IDENTIFIER,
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
        throw new IntelligenceApiError(
          400,
          ApiErrorCode.BadRequest,
          check.message,
          INTELLIGENCE_SECURITY_ERROR_CODES.INVALID_IDENTIFIER,
          { field: 'batchId' },
        );
      }
    }
    validateBatchFieldsIfPresent(obj[key], depth + 1);
  }
}

function assertSafeBodyObject(
  req: Request,
  options: {
    readonly allowNestedTenantId?: boolean;
    readonly allowHistoricalRecordFieldsUnder?: ReadonlySet<string>;
  } = {},
): Record<string, unknown> {
  if (!isPlainObject(req.body)) {
    throw new IntelligenceApiError(
      400,
      ApiErrorCode.BadRequest,
      'Request body must be a JSON object.',
      INTELLIGENCE_SECURITY_ERROR_CODES.UNKNOWN_FIELD,
    );
  }
  assertSafeJsonInput(req.body, {
    allowNestedTenantId: options.allowNestedTenantId,
    allowHistoricalRecordFieldsUnder: options.allowHistoricalRecordFieldsUnder,
  });
  return req.body;
}

function safeTimestamp(clock?: () => string): string {
  return clock ? clock() : new Date().toISOString();
}

function emitAudit(
  sink: IntelligenceAuditSink | undefined,
  event: IntelligenceAuditEvent,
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

export function createIntelligenceSecurityRouter(
  options: IntelligenceSecurityRouterOptions = {},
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
      readonly authorizationResult: IntelligenceAuthorizationResult;
      readonly outcome: string;
      readonly rejectionCode?: string | null;
      readonly resourceRefs?: readonly string[];
      readonly isAdvisoryOperation: boolean;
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
      isAdvisoryOperation: params.isAdvisoryOperation,
      isPhysicalOperation: false,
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
    if (err instanceof IntelligenceApiError) {
      audit(req, ctx, {
        operationType,
        route: routeLabel,
        authorizationResult: 'denied',
        outcome: err.apiCode,
        rejectionCode: String(err.details.reasonCode ?? err.apiCode),
        isAdvisoryOperation: true,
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
      isAdvisoryOperation: true,
    });
    sendError(
      req,
      res,
      500,
      ApiErrorCode.InternalError,
      'An unexpected server error occurred.',
    );
  };

  /** Step 1: Fail-closed authentication, immutable tenant context, and existing RBAC. */
  const authenticateAndAuthorize = async (
    req: Request,
    params: {
      readonly requiredPermission: PermissionCode;
      readonly isHumanOnly?: boolean;
      readonly allowAiAdvisory?: boolean;
    },
  ): Promise<AuthorizedRequestContext> => {
    const requestId = req.distrovaContext?.requestId;
    const correlationId = req.distrovaContext?.correlationId;
    if (!requestId || !correlationId) {
      throw new IntelligenceApiError(
        400,
        ApiErrorCode.BadRequest,
        'Missing required request correlation context.',
        INTELLIGENCE_SECURITY_ERROR_CODES.MISSING_AUDIT_CONTEXT,
      );
    }

    if (!resolvePrincipal) {
      throw new IntelligenceApiError(
        401,
        ApiErrorCode.Unauthorized,
        'Authentication required.',
        INTELLIGENCE_SECURITY_ERROR_CODES.AUTHENTICATION_REQUIRED,
      );
    }

    const principal = await resolvePrincipal(req);
    if (!principal || typeof principal.actorId !== 'string' || principal.actorId.trim().length === 0) {
      throw new IntelligenceApiError(
        401,
        ApiErrorCode.Unauthorized,
        'Authentication required.',
        INTELLIGENCE_SECURITY_ERROR_CODES.AUTHENTICATION_REQUIRED,
      );
    }

    if (typeof principal.tenantId !== 'string' || principal.tenantId.trim().length === 0) {
      throw new IntelligenceApiError(
        403,
        ApiErrorCode.Forbidden,
        'Verified tenant context is missing.',
        INTELLIGENCE_SECURITY_ERROR_CODES.MISSING_TENANT_CONTEXT,
      );
    }

    // Raw x-tenant-id header must never override or contradict verified tenant context
    const rawTenantHeader = req.header(HTTP_HEADERS.TENANT_ID);
    if (rawTenantHeader && rawTenantHeader.trim() !== principal.tenantId) {
      throw new IntelligenceApiError(
        403,
        ApiErrorCode.Forbidden,
        'Tenant header contradicts verified authentication context.',
        INTELLIGENCE_SECURITY_ERROR_CODES.CROSS_TENANT_CONTEXT_MISMATCH,
      );
    }

    const tenantContext: TenantContext = Object.freeze({
      tenantId: principal.tenantId,
      isolationMode: 'strict_row_scoped',
      source: 'auth_token',
    });

    // Hard AI guard on lifecycle transitions, approvals, and blocked mutation routes
    if (
      principal.actorKind === ActorKind.AiAgent &&
      (params.isHumanOnly === true || params.allowAiAdvisory === false)
    ) {
      throw new IntelligenceApiError(
        403,
        ApiErrorCode.Forbidden,
        'AI actors are prohibited from lifecycle transitions, approvals, and mutating operations.',
        INTELLIGENCE_SECURITY_ERROR_CODES.AI_EXECUTION_DENIED,
      );
    }

    const rbac = evaluateGovernanceGuard({
      principal,
      targetTenantId: principal.tenantId,
      requiredPermission: params.requiredPermission,
      isStateMutating: params.isHumanOnly === true,
    });
    if (!rbac.allowed) {
      throw new IntelligenceApiError(
        403,
        ApiErrorCode.Forbidden,
        'Insufficient permission for requested operation.',
        INTELLIGENCE_SECURITY_ERROR_CODES.PERMISSION_DENIED,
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
      throw new IntelligenceApiError(
        403,
        ApiErrorCode.Forbidden,
        'Warehouse access authorization is unavailable; failing closed per MW-GAP-10.',
        INTELLIGENCE_SECURITY_ERROR_CODES.WAREHOUSE_ACCESS_UNAVAILABLE,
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
      throw new IntelligenceApiError(
        403,
        ApiErrorCode.Forbidden,
        'Warehouse scope authorization denied.',
        INTELLIGENCE_SECURITY_ERROR_CODES.WAREHOUSE_ACCESS_DENIED,
      );
    }

    const allowSet = new Set(scope.authorizedWarehouseIds.map(String));
    for (const whId of requiredWarehouseIds) {
      const safeWh = assertSafeIdentifier(whId, 'warehouseId');
      if (!allowSet.has(safeWh)) {
        throw new IntelligenceApiError(
          403,
          ApiErrorCode.Forbidden,
          'Access to the requested warehouse is denied.',
          INTELLIGENCE_SECURITY_ERROR_CODES.WAREHOUSE_ACCESS_DENIED,
        );
      }
    }

    return grant;
  };

  /** Prepare & verify caller-supplied payload against tenant + MW-GAP-10 warehouse boundaries. */
  const preparePayloadScope = async (
    req: Request,
    ctx: AuthorizedRequestContext,
    payloads: readonly unknown[],
    requiredPermission: PermissionCode,
  ): Promise<{ readonly grant: WarehouseAccessGrant; readonly warehouseIds: readonly string[] }> => {
    const whSet = new Set<string>();
    for (const p of payloads) {
      assertNoCrossTenantNestedReferences(p, ctx.tenantId);
      validateBatchFieldsIfPresent(p);
      collectReferencedWarehouseIds(p, whSet);
    }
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
      readonly allowAiAdvisory?: boolean;
    },
  ): void => {
    router[method](routePath, async (req: Request, res: Response, _next: NextFunction) => {
      let ctx: AuthorizedRequestContext | null = null;
      try {
        ctx = await authenticateAndAuthorize(req, authConfig);
        await handler(req, res, ctx);
      } catch (err) {
        handleRouterError(err, req, res, routePath, operationType, ctx);
      }
    });
  };

  /** Register permanently blocked persistence / mutation / execution routes (ALWAYS 403). */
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
          allowAiAdvisory: false,
        });
        assertSafeBodyObject(req, { allowNestedTenantId: true });
        if (req.params.insightId !== undefined) {
          assertSafeIdentifier(req.params.insightId, 'insightId');
        }
        assertNoCrossTenantNestedReferences(req.body, ctx.tenantId);
        audit(req, ctx, {
          operationType,
          route: routePath,
          authorizationResult: 'blocked_mutation',
          outcome: INTELLIGENCE_SECURITY_ERROR_CODES.PRODUCTION_MUTATION_BLOCKED,
          rejectionCode: INTELLIGENCE_SECURITY_ERROR_CODES.DURABLE_PERSISTENCE_BLOCKED,
          resourceRefs: req.params.insightId ? [req.params.insightId] : [],
          isAdvisoryOperation: false,
        });
        sendError(
          req,
          res,
          403,
          ApiErrorCode.Forbidden,
          `Operation "${operationType}" is blocked: durable insight persistence is unavailable and WAREHOUSE_POSTING_DISABLED, Production Blockers A & B, and HIGH-01 remain active.`,
          {
            reasonCode: INTELLIGENCE_SECURITY_ERROR_CODES.PRODUCTION_MUTATION_BLOCKED,
            postingGuard: INTELLIGENCE_SECURITY_ERROR_CODES.WAREHOUSE_POSTING_DISABLED,
            persistenceStatus: INTELLIGENCE_SECURITY_ERROR_CODES.DURABLE_PERSISTENCE_BLOCKED,
            isPersisted: false,
            isProductionSafe: false,
          },
        );
      } catch (err) {
        handleRouterError(err, req, res, routePath, operationType, ctx);
      }
    });
  };

  const sendEvaluationSuccess = (
    req: Request,
    res: Response,
    payload: unknown,
  ): void => {
    const safe = serializeSafeForJson(payload);
    sendSuccess(req, res, safe);
  };

  // =========================================================================
  // A. P3.8.2 — Evidence Snapshot Validation (Pure Read-Only)
  // =========================================================================

  register(
    'post',
    '/evidence/validate',
    'intelligence.evidence.validate',
    async (req, res, ctx) => {
      assertAllowedQueryParams(req, []);
      const body = assertSafeBodyObject(req, { allowNestedTenantId: true });
      assertAllowedKeys(body, ['evidence', 'referenceTime', 'maxAgeMs', 'allowedFutureSkewMs']);
      const referenceTime = parseOptionalStrictTimestamp(body.referenceTime, 'referenceTime');
      const maxAgeMs = parseOptionalNonNegativeNumber(body.maxAgeMs, 'maxAgeMs', 10 * 365 * 24 * 60 * 60 * 1000);
      const allowedFutureSkewMs = parseOptionalNonNegativeNumber(body.allowedFutureSkewMs, 'allowedFutureSkewMs', 24 * 60 * 60 * 1000);

      const { grant, warehouseIds } = await preparePayloadScope(
        req,
        ctx,
        [body.evidence],
        INVENTORY_PERMISSIONS.READ,
      );

      const result = validateAndNormalizeInventoryEvidenceSnapshot(body.evidence, {
        trustedTenantContext: ctx.tenantContext,
        warehouseAccessGrant: grant,
        referenceTime,
        ...(maxAgeMs !== undefined ? { maxAgeMs } : {}),
        ...(allowedFutureSkewMs !== undefined ? { allowedFutureSkewMs } : {}),
      });

      audit(req, ctx, {
        operationType: 'intelligence.evidence.validate',
        route: '/evidence/validate',
        authorizationResult: 'allowed',
        outcome: result.ok ? 'VALIDATED' : 'QUALIFIED_OR_INVALID',
        resourceRefs: warehouseIds,
        isAdvisoryOperation: true,
      });

      sendEvaluationSuccess(req, res, {
        ...result,
        nonClaims: INTELLIGENCE_API_NON_CLAIMS,
      });
    },
    { requiredPermission: INVENTORY_PERMISSIONS.READ, allowAiAdvisory: true },
  );

  // =========================================================================
  // B. P3.8.3 — Demand Profile & Uncalibrated Forecast (Pure Read-Only)
  // =========================================================================

  register(
    'post',
    '/demand/profile',
    'intelligence.demand.profile',
    async (req, res, ctx) => {
      assertAllowedQueryParams(req, []);
      const body = assertSafeBodyObject(req, { allowNestedTenantId: true });
      assertAllowedKeys(body, ['evidence', 'referenceTime', 'allowedFutureSkewMs', 'profileOptions']);
      const referenceTime = parseOptionalStrictTimestamp(body.referenceTime, 'referenceTime');
      const allowedFutureSkewMs = parseOptionalNonNegativeNumber(body.allowedFutureSkewMs, 'allowedFutureSkewMs', 24 * 60 * 60 * 1000);

      const { grant, warehouseIds } = await preparePayloadScope(
        req,
        ctx,
        [body.evidence],
        INVENTORY_PERMISSIONS.READ,
      );

      const demandRes = validateDemandEvidence(body.evidence, {
        trustedTenantContext: ctx.tenantContext,
        warehouseAccessGrant: grant,
        referenceTime,
        ...(allowedFutureSkewMs !== undefined ? { allowedFutureSkewMs } : {}),
      });

      const profileResult =
        demandRes.ok && demandRes.evidence
          ? buildDemandProfile(
              demandRes.evidence,
              demandRes.quality,
              (isPlainObject(body.profileOptions) ? body.profileOptions : {}) as DemandProfileOptions,
            )
          : { ok: false, profile: null, quality: demandRes.quality };

      audit(req, ctx, {
        operationType: 'intelligence.demand.profile',
        route: '/demand/profile',
        authorizationResult: 'allowed',
        outcome: profileResult.ok ? 'PROFILED' : 'QUALIFIED_OR_INVALID',
        resourceRefs: warehouseIds,
        isAdvisoryOperation: true,
      });

      sendEvaluationSuccess(req, res, {
        ...profileResult,
        nonClaims: INTELLIGENCE_API_NON_CLAIMS,
      });
    },
    { requiredPermission: INVENTORY_PERMISSIONS.READ, allowAiAdvisory: true },
  );

  register(
    'post',
    '/demand/forecast',
    'intelligence.demand.forecast',
    async (req, res, ctx) => {
      assertAllowedQueryParams(req, []);
      const body = assertSafeBodyObject(req, { allowNestedTenantId: true });
      assertAllowedKeys(body, ['evidence', 'policy', 'referenceTime', 'allowedFutureSkewMs']);
      const referenceTime = parseOptionalStrictTimestamp(body.referenceTime, 'referenceTime');
      const allowedFutureSkewMs = parseOptionalNonNegativeNumber(body.allowedFutureSkewMs, 'allowedFutureSkewMs', 24 * 60 * 60 * 1000);
      if (!isPlainObject(body.policy)) {
        throw new IntelligenceApiError(
          400,
          ApiErrorCode.BadRequest,
          'Field "policy" must be a plain JSON object.',
          INTELLIGENCE_SECURITY_ERROR_CODES.UNKNOWN_FIELD,
          { field: 'policy' },
        );
      }

      const { grant, warehouseIds } = await preparePayloadScope(
        req,
        ctx,
        [body.evidence],
        INVENTORY_PERMISSIONS.READ,
      );

      const demandRes = validateDemandEvidence(body.evidence, {
        trustedTenantContext: ctx.tenantContext,
        warehouseAccessGrant: grant,
        referenceTime,
        ...(allowedFutureSkewMs !== undefined ? { allowedFutureSkewMs } : {}),
      });

      const forecastResult =
        demandRes.ok && demandRes.evidence
          ? generateDemandForecast(
              demandRes.evidence,
              demandRes.quality,
              body.policy as unknown as DemandForecastPolicy,
            )
          : { ok: false, forecast: null, quality: demandRes.quality };

      audit(req, ctx, {
        operationType: 'intelligence.demand.forecast',
        route: '/demand/forecast',
        authorizationResult: 'allowed',
        outcome: forecastResult.ok ? 'FORECAST_QUALIFIED' : 'QUALIFIED_OR_INVALID',
        resourceRefs: warehouseIds,
        isAdvisoryOperation: true,
      });

      sendEvaluationSuccess(req, res, {
        ...forecastResult,
        nonClaims: INTELLIGENCE_API_NON_CLAIMS,
      });
    },
    { requiredPermission: INVENTORY_PERMISSIONS.READ, allowAiAdvisory: true },
  );

  // =========================================================================
  // C. P3.8.4–P3.8.8 — Pure Intelligence Evaluators
  // =========================================================================

  const registerEvaluatorPost = (
    routePath: string,
    operationType: string,
    requiredPermission: PermissionCode,
    evaluateFn: (
      input: unknown,
      opts: {
        readonly trustedTenantContext: TenantContext;
        readonly warehouseAccessGrant: WarehouseAccessGrant;
        readonly referenceTime: string | null;
        readonly allowedFutureSkewMs?: number;
      },
    ) => { readonly ok: boolean },
  ): void => {
    register(
      'post',
      routePath,
      operationType,
      async (req, res, ctx) => {
        assertAllowedQueryParams(req, []);
        const body = assertSafeBodyObject(req, { allowNestedTenantId: true });
        assertAllowedKeys(body, ['input', 'referenceTime', 'allowedFutureSkewMs']);
        const referenceTime = parseOptionalStrictTimestamp(body.referenceTime, 'referenceTime');
        const allowedFutureSkewMs = parseOptionalNonNegativeNumber(
          body.allowedFutureSkewMs,
          'allowedFutureSkewMs',
          24 * 60 * 60 * 1000,
        );

        const { grant, warehouseIds } = await preparePayloadScope(
          req,
          ctx,
          [body.input],
          requiredPermission,
        );

        const result = evaluateFn(body.input, {
          trustedTenantContext: ctx.tenantContext,
          warehouseAccessGrant: grant,
          referenceTime,
          ...(allowedFutureSkewMs !== undefined ? { allowedFutureSkewMs } : {}),
        });

        audit(req, ctx, {
          operationType,
          route: routePath,
          authorizationResult: 'allowed',
          outcome: result.ok ? 'EVALUATED' : 'QUALIFIED_OR_INVALID',
          resourceRefs: warehouseIds,
          isAdvisoryOperation: true,
        });

        sendEvaluationSuccess(req, res, {
          ...result,
          nonClaims: INTELLIGENCE_API_NON_CLAIMS,
        });
      },
      { requiredPermission, allowAiAdvisory: true },
    );
  };

  registerEvaluatorPost(
    '/stock-health/evaluate',
    'intelligence.stock_health.evaluate',
    INVENTORY_PERMISSIONS.READ,
    evaluateStockHealthAndRisk,
  );

  registerEvaluatorPost(
    '/expiry-risk/evaluate',
    'intelligence.expiry_risk.evaluate',
    INVENTORY_PERMISSIONS.READ,
    evaluateExpiryAndBatchRisk,
  );

  registerEvaluatorPost(
    '/dead-stock-excess/evaluate',
    'intelligence.dead_stock_excess.evaluate',
    INVENTORY_PERMISSIONS.READ,
    evaluateDeadStockAndExcessInventory,
  );

  registerEvaluatorPost(
    '/warehouse/evaluate',
    'intelligence.warehouse.evaluate',
    WAREHOUSE_PERMISSIONS.READ,
    evaluateWarehouseIntelligence,
  );

  registerEvaluatorPost(
    '/recommendations/evaluate',
    'intelligence.recommendations.evaluate',
    PLANNING_PERMISSIONS.READ_REPLENISHMENT,
    evaluateRecommendationsAndImpact,
  );

  // =========================================================================
  // D. P3.8.9 — Pure Insight Lifecycle Evaluators (Zero Persistence)
  // =========================================================================

  register(
    'post',
    '/lifecycle/identity',
    'intelligence.lifecycle.identity',
    async (req, res, ctx) => {
      assertAllowedQueryParams(req, []);
      const body = assertSafeBodyObject(req, { allowNestedTenantId: true });
      assertAllowedKeys(body, ['source', 'evaluationTime', 'allowedFutureSkewMs']);
      const evaluationTime = parseOptionalStrictTimestamp(body.evaluationTime, 'evaluationTime');
      const allowedFutureSkewMs = parseOptionalNonNegativeNumber(body.allowedFutureSkewMs, 'allowedFutureSkewMs', 24 * 60 * 60 * 1000);

      const { grant, warehouseIds } = await preparePayloadScope(
        req,
        ctx,
        [body.source],
        INVENTORY_PERMISSIONS.READ,
      );

      const result = deriveInsightIdentity(body.source, {
        trustedTenantContext: ctx.tenantContext,
        warehouseAccessGrant: grant,
        evaluationTime,
        ...(allowedFutureSkewMs !== undefined ? { allowedFutureSkewMs } : {}),
      });

      audit(req, ctx, {
        operationType: 'intelligence.lifecycle.identity',
        route: '/lifecycle/identity',
        authorizationResult: 'allowed',
        outcome: result.ok ? 'DERIVED' : result.reasonCode,
        resourceRefs: warehouseIds,
        isAdvisoryOperation: true,
      });

      sendEvaluationSuccess(req, res, {
        ...result,
        nonClaims: INTELLIGENCE_API_NON_CLAIMS,
      });
    },
    { requiredPermission: INVENTORY_PERMISSIONS.READ, allowAiAdvisory: true },
  );

  register(
    'post',
    '/lifecycle/classify-update',
    'intelligence.lifecycle.classify_update',
    async (req, res, ctx) => {
      assertAllowedQueryParams(req, []);
      const body = assertSafeBodyObject(req, {
        allowNestedTenantId: true,
        allowHistoricalRecordFieldsUnder: new Set(['existingRecord']),
      });
      assertAllowedKeys(body, [
        'existingRecord',
        'incomingSource',
        'evaluationTime',
        'allowedFutureSkewMs',
        'expirationPolicy',
      ]);
      const evaluationTime = parseOptionalStrictTimestamp(body.evaluationTime, 'evaluationTime');
      const allowedFutureSkewMs = parseOptionalNonNegativeNumber(body.allowedFutureSkewMs, 'allowedFutureSkewMs', 24 * 60 * 60 * 1000);

      const { grant, warehouseIds } = await preparePayloadScope(
        req,
        ctx,
        [body.existingRecord, body.incomingSource],
        INVENTORY_PERMISSIONS.READ,
      );

      const result = classifyInsightEvidenceUpdate(body.existingRecord, body.incomingSource, {
        trustedTenantContext: ctx.tenantContext,
        warehouseAccessGrant: grant,
        evaluationTime,
        ...(allowedFutureSkewMs !== undefined ? { allowedFutureSkewMs } : {}),
        ...(body.expirationPolicy !== undefined
          ? { expirationPolicy: body.expirationPolicy as InsightExpirationPolicy | null }
          : {}),
      });

      audit(req, ctx, {
        operationType: 'intelligence.lifecycle.classify_update',
        route: '/lifecycle/classify-update',
        authorizationResult: 'allowed',
        outcome: result.decision,
        resourceRefs: warehouseIds,
        isAdvisoryOperation: true,
      });

      sendEvaluationSuccess(req, res, {
        ...result,
        nonClaims: INTELLIGENCE_API_NON_CLAIMS,
      });
    },
    { requiredPermission: INVENTORY_PERMISSIONS.READ, allowAiAdvisory: true },
  );

  register(
    'post',
    '/lifecycle/expiration/evaluate',
    'intelligence.lifecycle.expiration.evaluate',
    async (req, res, ctx) => {
      assertAllowedQueryParams(req, []);
      const body = assertSafeBodyObject(req, {
        allowNestedTenantId: true,
        allowHistoricalRecordFieldsUnder: new Set(['record']),
      });
      assertAllowedKeys(body, ['record', 'policy', 'evaluationTime', 'allowedFutureSkewMs']);
      const evaluationTime = parseOptionalStrictTimestamp(body.evaluationTime, 'evaluationTime');
      const allowedFutureSkewMs = parseOptionalNonNegativeNumber(body.allowedFutureSkewMs, 'allowedFutureSkewMs', 24 * 60 * 60 * 1000);

      const { warehouseIds } = await preparePayloadScope(
        req,
        ctx,
        [body.record],
        INVENTORY_PERMISSIONS.READ,
      );

      const result = evaluateInsightExpiration(body.record, body.policy, {
        trustedTenantContext: ctx.tenantContext,
        evaluationTime,
        ...(allowedFutureSkewMs !== undefined ? { allowedFutureSkewMs } : {}),
      });

      audit(req, ctx, {
        operationType: 'intelligence.lifecycle.expiration.evaluate',
        route: '/lifecycle/expiration/evaluate',
        authorizationResult: 'allowed',
        outcome: result.status,
        resourceRefs: warehouseIds,
        isAdvisoryOperation: true,
      });

      sendEvaluationSuccess(req, res, {
        ...result,
        nonClaims: INTELLIGENCE_API_NON_CLAIMS,
      });
    },
    { requiredPermission: INVENTORY_PERMISSIONS.READ, allowAiAdvisory: true },
  );

  /**
   * Pure dry-run lifecycle transition evaluator.
   * Because NO canonical insight-specific RBAC mutation policy exists in DISTROVA,
   * `authorizationContext` is intentionally passed as `null`, so human-approval
   * transitions honestly fail closed with `ILC_AUTHORIZATION_CONTEXT_UNAVAILABLE`.
   * AI actors are explicitly rejected at the HTTP boundary (`403 AI_EXECUTION_DENIED`).
   */
  register(
    'post',
    '/lifecycle/transition/evaluate',
    'intelligence.lifecycle.transition.evaluate',
    async (req, res, ctx) => {
      assertAllowedQueryParams(req, []);
      const body = assertSafeBodyObject(req, {
        allowNestedTenantId: true,
        allowHistoricalRecordFieldsUnder: new Set(['record', 'knownEvents']),
      });
      assertAllowedKeys(body, [
        'record',
        'request',
        'expirationPolicy',
        'knownEvents',
        'allowedFutureSkewMs',
      ]);
      const allowedFutureSkewMs = parseOptionalNonNegativeNumber(body.allowedFutureSkewMs, 'allowedFutureSkewMs', 24 * 60 * 60 * 1000);

      const { grant, warehouseIds } = await preparePayloadScope(
        req,
        ctx,
        [body.record, body.request, body.knownEvents],
        INVENTORY_PERMISSIONS.READ,
      );

      const result = evaluateInsightTransition(body.record, body.request, {
        trustedTenantContext: ctx.tenantContext,
        warehouseAccessGrant: grant,
        // Honest fail-closed boundary: zero invented insight-specific RBAC permissions.
        authorizationContext: null,
        ...(body.expirationPolicy !== undefined
          ? { expirationPolicy: body.expirationPolicy as InsightExpirationPolicy | null }
          : {}),
        ...(Array.isArray(body.knownEvents)
          ? { knownEvents: body.knownEvents as readonly InsightLifecycleEvent[] }
          : {}),
        ...(allowedFutureSkewMs !== undefined ? { allowedFutureSkewMs } : {}),
      });

      audit(req, ctx, {
        operationType: 'intelligence.lifecycle.transition.evaluate',
        route: '/lifecycle/transition/evaluate',
        authorizationResult: result.ok ? 'allowed' : 'denied',
        outcome: result.outcome,
        rejectionCode: result.ok ? null : result.reasonCode,
        resourceRefs: warehouseIds,
        isAdvisoryOperation: true,
      });

      sendEvaluationSuccess(req, res, {
        ...result,
        nonClaims: INTELLIGENCE_API_NON_CLAIMS,
      });
    },
    { requiredPermission: INVENTORY_PERMISSIONS.READ, allowAiAdvisory: false },
  );

  // =========================================================================
  // E. Honest 501 Unbacked Persistent Read Routes (Zero Fabricated Rows)
  // =========================================================================

  const registerUnbackedRead = (
    routePath: string,
    operationType: string,
    requiredPermission: PermissionCode,
    allowedQueryParams: readonly string[],
  ): void => {
    register(
      'get',
      routePath,
      operationType,
      async (req, res, ctx) => {
        assertAllowedQueryParams(req, allowedQueryParams);
        if (req.params.insightId !== undefined) {
          assertSafeIdentifier(req.params.insightId, 'insightId');
        }
        if (allowedQueryParams.includes('limit')) {
          parseBoundedPagination(req);
        }
        if (req.query.state !== undefined) {
          if (typeof req.query.state !== 'string' || !ALLOWED_INSIGHT_STATES.has(req.query.state)) {
            throw new IntelligenceApiError(
              400,
              ApiErrorCode.BadRequest,
              'Invalid lifecycle state filter.',
              INTELLIGENCE_SECURITY_ERROR_CODES.UNKNOWN_FIELD,
              { field: 'state' },
            );
          }
        }
        if (req.query.actionType !== undefined) {
          assertSafeIdentifier(req.query.actionType, 'actionType');
        }
        const whIds: string[] = [];
        if (req.query.warehouseId !== undefined) {
          whIds.push(assertSafeIdentifier(req.query.warehouseId, 'warehouseId'));
        }
        await resolveAndCheckWarehouses(req, ctx, whIds, requiredPermission);

        audit(req, ctx, {
          operationType,
          route: routePath,
          authorizationResult: 'allowed',
          outcome: INTELLIGENCE_SECURITY_ERROR_CODES.AUTHORITATIVE_SOURCE_UNAVAILABLE,
          resourceRefs: req.params.insightId ? [req.params.insightId, ...whIds] : whIds,
          isAdvisoryOperation: true,
        });

        sendError(
          req,
          res,
          501,
          ApiErrorCode.NotImplemented,
          'Durable insight and recommendation persistence is not implemented in this repository.',
          {
            reasonCode: INTELLIGENCE_SECURITY_ERROR_CODES.AUTHORITATIVE_SOURCE_UNAVAILABLE,
            persistenceStatus: INTELLIGENCE_SECURITY_ERROR_CODES.DURABLE_PERSISTENCE_BLOCKED,
            isPersisted: false,
          },
        );
      },
      { requiredPermission, allowAiAdvisory: true },
    );
  };

  registerUnbackedRead(
    '/insights',
    'intelligence.insights.list',
    INVENTORY_PERMISSIONS.READ,
    ['limit', 'cursor', 'state', 'warehouseId'],
  );

  registerUnbackedRead(
    '/insights/:insightId',
    'intelligence.insights.get',
    INVENTORY_PERMISSIONS.READ,
    ['warehouseId'],
  );

  registerUnbackedRead(
    '/insights/:insightId/history',
    'intelligence.insights.history',
    INVENTORY_PERMISSIONS.READ,
    ['limit', 'cursor', 'warehouseId'],
  );

  registerUnbackedRead(
    '/recommendations',
    'intelligence.recommendations.list',
    PLANNING_PERMISSIONS.READ_REPLENISHMENT,
    ['limit', 'cursor', 'warehouseId', 'actionType'],
  );

  // =========================================================================
  // F. Permanently Blocked Mutation / Persistence / Execution Routes (403)
  // =========================================================================

  registerBlockedMutation('/insights', 'intelligence.insights.persist', INVENTORY_PERMISSIONS.WRITE);
  registerBlockedMutation(
    '/insights/:insightId/acknowledge',
    'intelligence.insights.acknowledge',
    INVENTORY_PERMISSIONS.WRITE,
  );
  registerBlockedMutation(
    '/insights/:insightId/resolve',
    'intelligence.insights.resolve',
    INVENTORY_PERMISSIONS.WRITE,
  );
  registerBlockedMutation(
    '/insights/:insightId/dismiss',
    'intelligence.insights.dismiss',
    INVENTORY_PERMISSIONS.WRITE,
  );
  registerBlockedMutation(
    '/insights/:insightId/supersede',
    'intelligence.insights.supersede',
    INVENTORY_PERMISSIONS.WRITE,
  );
  registerBlockedMutation(
    '/recommendations/execute',
    'intelligence.recommendations.execute',
    INVENTORY_PERMISSIONS.WRITE,
  );
  registerBlockedMutation(
    '/approvals/execute',
    'intelligence.approvals.execute',
    INVENTORY_PERMISSIONS.WRITE,
  );

  return router;
}
