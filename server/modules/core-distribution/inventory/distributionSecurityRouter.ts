/**
 * P3.7.10 — Secure Distribution API, Tenant Isolation & Authorization Router.
 *
 * Mounted at `/api/distribution` inside `server/app.ts`.
 *
 * SECURITY & ARCHITECTURAL BOUNDARIES (STRICT):
 * - Composes existing DISTROVA authentication (`PrincipalResolver`), RBAC
 *   (`evaluateGovernanceGuard` + `evaluateP373TenantAndAccessScope` + canonical
 *   `*_PERMISSIONS`), `MW-GAP-10` warehouse access (`WarehouseAccessResolver`),
 *   and pure P3.7.2–P3.7.9 domain authorities.
 * - ZERO second auth framework, ZERO duplicate RBAC engine, ZERO direct
 *   repository access, ZERO `StockLedgerService` mutation calls, ZERO
 *   fabricated live data (returns explicit `501 NOT_IMPLEMENTED` when durable
 *   repositories are unavailable).
 * - Fails closed:
 *   - `401 UNAUTHORIZED` when `resolvePrincipal` is absent or returns null.
 *   - `403 FORBIDDEN` when `x-tenant-id` header mismatches verified tenant, body
 *     contains privileged/identity fields (`tenantId`, `principal`, `roleIds`,
 *     `permissions`, `bypassAuth`, etc.), AI actor attempts protected human
 *     operations, or `resolveWarehouseAccess` is unavailable (`MW-GAP-10`).
 *   - `400 BAD_REQUEST` on `?tenantId=`, prototype-pollution keys (`__proto__`,
 *     `constructor`, `prototype`), malformed IDs/quantities, unknown fields, or
 *     excessive depth/collection size.
 *   - `403 FORBIDDEN` (`WAREHOUSE_POSTING_DISABLED` / `PRODUCTION_MUTATION_BLOCKED`)
 *     on every blocked mutation endpoint — NEVER returns `200 OK`.
 * - Preserves `WAREHOUSE_POSTING_DISABLED`, Production Blocker A, Production
 *   Blocker B, `HIGH-01`, and `MW-GAP-10`.
 * - Audit hook records security-sensitive decisions and denials without logging
 *   tokens, credentials, or raw request payloads (`auditPersisted: false`).
 */

import crypto from 'node:crypto';
import { Router, type NextFunction, type Request, type Response } from 'express';
import { ApiErrorCode } from '../../../../src/shared/api.ts';
import { validateBatchIdentifierStrict } from '../../../../src/shared/batchInventory.ts';
import { evaluateBatchFefoReservationEligibility } from '../../../../src/shared/batchFefoReservationPlanning.ts';
import { HTTP_HEADERS, QUANTITY_SCALE } from '../../../../src/shared/constants.ts';
import { validateCrossLocationStockConsistency } from '../../../../src/shared/crossLocationConsistencyContracts.ts';
import { CUSTODY_PERMISSIONS } from '../../../../src/shared/custodyContracts.ts';
import {
  INVENTORY_PERMISSIONS,
  InventoryErrorCode,
  parseInventoryScaledQuantity,
} from '../../../../src/shared/inventory.ts';
import { PLANNING_PERMISSIONS } from '../../../../src/shared/planningContracts.ts';
import { buildPlanningExplainabilityReport } from '../../../../src/shared/planningExplainabilityDiagnostics.ts';
import { reconcileP373DomainState } from '../../../../src/shared/reconciliationDiagnosticContracts.ts';
import { evaluateReplenishmentRecommendation } from '../../../../src/shared/replenishmentRecommendationRules.ts';
import {
  ActorKind,
  evaluateGovernanceGuard,
  type AuthPrincipal,
  type PermissionCode,
  type TenantContext,
  type TenantId,
} from '../../../../src/shared/security.ts';
import {
  evaluateP373TenantAndAccessScope,
  type WarehouseAccessGrant,
} from '../../../../src/shared/securityTenantIsolationContracts.ts';
import { TRANSFER_PERMISSIONS } from '../../../../src/shared/transferContracts.ts';
import { planInterWarehouseTransferQuantity } from '../../../../src/shared/transferQuantityPlanning.ts';
import { VAN_LOAD_PERMISSIONS } from '../../../../src/shared/vanLoadPlanningContracts.ts';
import type { WarehouseId } from '../../../../src/shared/warehouse.ts';
import { sendError, sendSuccess } from '../../../middleware/requestContext.ts';
import type { PrincipalResolver } from '../catalogue/router.ts';
import {
  evaluateInTransitCustodyTransition,
  evaluateTransferExecutionTransition,
  OPEN_TRANSFER_EXECUTION_BLOCKERS,
} from './transferExecutionCustody.ts';
import {
  evaluateInspectionDecision,
  evaluateReceivingSession,
  reconcileReceivingAndExceptions,
} from './transferReceivingInspection.ts';
import {
  planVanLoad,
  validateVanLoadPlan,
} from './vanLoadPlanningEngine.ts';
import {
  evaluateCustomerReturns,
  evaluateDeliveryOutcomes,
  evaluateVehicleCustodyTransition,
  evaluateVehicleUnloadReturn,
  evaluateWarehouseToVehicleHandover,
  reconcileVehicleStockLifecycle,
  revalidateOfflineVehicleOperation,
  validateVehicleStockIdentities,
} from './vehicleStockReturnsOffline.ts';
import type { WarehouseAccessResolver } from './warehouseRouter.ts';

// ---------------------------------------------------------------------------
// Public Router Contracts & Audit Event Shape
// ---------------------------------------------------------------------------

export type DistributionAuthorizationResult = 'allowed' | 'denied' | 'blocked_mutation';

export interface DistributionAuditEvent {
  readonly requestId: string;
  readonly correlationId: string;
  readonly actorId: string | null;
  readonly actorKind: ActorKind | null;
  readonly tenantId: TenantId | null;
  readonly operationType: string;
  readonly method: string;
  readonly route: string;
  readonly authorizationResult: DistributionAuthorizationResult;
  readonly outcome: string;
  readonly rejectionCode: string | null;
  readonly resourceRefs: readonly string[];
  readonly snapshotRef: string | null;
  readonly timestamp: string;
  readonly isAdvisoryOperation: boolean;
  readonly isPhysicalOperation: false;
  readonly auditPersisted: false;
}

export type DistributionAuditSink = (event: DistributionAuditEvent) => void;

export interface DistributionSecurityRouterOptions {
  /** Authoritative principal resolver backed by verified auth middleware (defaults fail-closed -> 401). */
  readonly resolvePrincipal?: PrincipalResolver;
  /** Trusted server-side warehouse allowlist resolver for MW-GAP-10 (defaults fail-closed -> 403). */
  readonly resolveWarehouseAccess?: WarehouseAccessResolver;
  /** Optional non-persistent audit event sink (never logs secrets or raw payloads). */
  readonly auditSink?: DistributionAuditSink;
  /** Optional deterministic clock override for tests. */
  readonly clock?: () => string;
}

export const DISTRIBUTION_OPEN_BLOCKERS = OPEN_TRANSFER_EXECUTION_BLOCKERS;

export const DISTRIBUTION_SECURITY_ERROR_CODES = Object.freeze({
  AUTHENTICATION_REQUIRED: 'AUTHENTICATION_REQUIRED',
  MISSING_TENANT_CONTEXT: 'MISSING_TENANT_CONTEXT',
  CROSS_TENANT_CONTEXT_MISMATCH: 'CROSS_TENANT_CONTEXT_MISMATCH',
  CROSS_TENANT_REFERENCE_REJECTED: 'CROSS_TENANT_REFERENCE_REJECTED',
  TENANT_QUERY_FORBIDDEN: 'TENANT_QUERY_FORBIDDEN',
  TENANT_BODY_FORBIDDEN: 'TENANT_BODY_FORBIDDEN',
  PRIVILEGED_FIELD_FORBIDDEN: 'PRIVILEGED_FIELD_FORBIDDEN',
  PROTOTYPE_POLLUTION_REJECTED: 'PROTOTYPE_POLLUTION_REJECTED',
  UNKNOWN_FIELD: 'UNKNOWN_FIELD',
  INVALID_IDENTIFIER: 'INVALID_IDENTIFIER',
  INVALID_QUANTITY: 'INVALID_QUANTITY',
  PAYLOAD_DEPTH_EXCEEDED: 'PAYLOAD_DEPTH_EXCEEDED',
  COLLECTION_LIMIT_EXCEEDED: 'COLLECTION_LIMIT_EXCEEDED',
  AI_EXECUTION_DENIED: 'AI_EXECUTION_DENIED',
  WAREHOUSE_ACCESS_UNAVAILABLE: 'WAREHOUSE_ACCESS_UNAVAILABLE',
  WAREHOUSE_ACCESS_DENIED: 'WAREHOUSE_ACCESS_DENIED',
  AUTHORITATIVE_SOURCE_UNAVAILABLE: 'AUTHORITATIVE_SOURCE_UNAVAILABLE',
  PRODUCTION_MUTATION_BLOCKED: 'PRODUCTION_MUTATION_BLOCKED',
  WAREHOUSE_POSTING_DISABLED: InventoryErrorCode.WarehousePostingDisabled,
  STALE_PLAN_EVIDENCE: 'STALE_PLAN_EVIDENCE',
  MISSING_AUDIT_CONTEXT: 'MISSING_AUDIT_CONTEXT',
});

// ---------------------------------------------------------------------------
// Input Hardening Constants & Helpers (Zero Mass Assignment / Proto Pollution)
// ---------------------------------------------------------------------------

const SAFE_ID_PATTERN = /^[a-zA-Z0-9._:-]{1,128}$/;
const MAX_JSON_DEPTH = 12;
const MAX_COLLECTION_SIZE = 200;
const MAX_PAGE_LIMIT = 100;

const DANGEROUS_KEYS: ReadonlySet<string> = new Set([
  '__proto__',
  'constructor',
  'prototype',
]);

const PRIVILEGED_BODY_KEYS: ReadonlySet<string> = new Set([
  'tenantId',
  'targetTenantId',
  'principal',
  'tenantContext',
  'warehouseAccessGrant',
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
  'isInventoryPosted',
  'mutatesLedger',
  'mutatesInventory',
  'mutatesReservations',
  'isProductionSafe',
]);

const DIAGNOSTIC_DOMAINS: ReadonlySet<string> = new Set([
  'availability',
  'transfers',
  'in-transit',
  'receiving',
  'van-loads',
  'vehicles',
  'exceptions',
]);

class DistributionApiError extends Error {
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
    this.name = 'DistributionApiError';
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

function hasOwn(obj: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

/**
 * Recursively scans JSON input for prototype-pollution keys, privileged
 * mass-assignment fields at root level, excessive nesting depth, and unbounded
 * arrays. Never mutates input.
 */
function assertSafeJsonInput(
  raw: unknown,
  options: { readonly allowNestedTenantId?: boolean; readonly depth?: number } = {},
): void {
  const depth = options.depth ?? 0;
  if (depth > MAX_JSON_DEPTH) {
    throw new DistributionApiError(
      400,
      ApiErrorCode.BadRequest,
      `Request nesting depth exceeds maximum (${MAX_JSON_DEPTH}).`,
      DISTRIBUTION_SECURITY_ERROR_CODES.PAYLOAD_DEPTH_EXCEEDED,
    );
  }
  if (raw === null || typeof raw !== 'object') return;

  if (Array.isArray(raw)) {
    if (raw.length > MAX_COLLECTION_SIZE) {
      throw new DistributionApiError(
        400,
        ApiErrorCode.BadRequest,
        `Array length exceeds maximum allowed size (${MAX_COLLECTION_SIZE}).`,
        DISTRIBUTION_SECURITY_ERROR_CODES.COLLECTION_LIMIT_EXCEEDED,
      );
    }
    for (const item of raw) {
      assertSafeJsonInput(item, { allowNestedTenantId: options.allowNestedTenantId, depth: depth + 1 });
    }
    return;
  }

  if (!isPlainObject(raw)) {
    throw new DistributionApiError(
      400,
      ApiErrorCode.BadRequest,
      'Request body must contain plain JSON objects only.',
      DISTRIBUTION_SECURITY_ERROR_CODES.UNKNOWN_FIELD,
    );
  }

  for (const key of Object.keys(raw)) {
    if (DANGEROUS_KEYS.has(key)) {
      throw new DistributionApiError(
        400,
        ApiErrorCode.BadRequest,
        'Unsafe object property name rejected.',
        DISTRIBUTION_SECURITY_ERROR_CODES.PROTOTYPE_POLLUTION_REJECTED,
        { field: key },
      );
    }
    if (depth === 0 && PRIVILEGED_BODY_KEYS.has(key)) {
      const code =
        key === 'tenantId' || key === 'targetTenantId'
          ? DISTRIBUTION_SECURITY_ERROR_CODES.TENANT_BODY_FORBIDDEN
          : DISTRIBUTION_SECURITY_ERROR_CODES.PRIVILEGED_FIELD_FORBIDDEN;
      throw new DistributionApiError(
        403,
        ApiErrorCode.Forbidden,
        `Client-supplied field "${key}" is forbidden; security context is derived exclusively on the server.`,
        code,
        { field: key },
      );
    }
    if (depth > 0 && PRIVILEGED_BODY_KEYS.has(key)) {
      const isNestedTenantAllowed =
        options.allowNestedTenantId === true && (key === 'tenantId' || key === 'targetTenantId');
      if (!isNestedTenantAllowed) {
        throw new DistributionApiError(
          403,
          ApiErrorCode.Forbidden,
          `Nested privileged field "${key}" is forbidden.`,
          DISTRIBUTION_SECURITY_ERROR_CODES.PRIVILEGED_FIELD_FORBIDDEN,
          { field: key },
        );
      }
    }
    assertSafeJsonInput(raw[key], { allowNestedTenantId: options.allowNestedTenantId, depth: depth + 1 });
  }
}

function assertAllowedKeys(
  obj: Record<string, unknown>,
  allowed: readonly string[],
): void {
  const allowSet = new Set(allowed);
  for (const key of Object.keys(obj)) {
    if (!allowSet.has(key)) {
      throw new DistributionApiError(
        400,
        ApiErrorCode.BadRequest,
        `Unsupported field "${key}".`,
        DISTRIBUTION_SECURITY_ERROR_CODES.UNKNOWN_FIELD,
        { field: key },
      );
    }
  }
}

function assertAllowedQueryParams(req: Request, allowed: readonly string[]): void {
  const allowSet = new Set(allowed);
  for (const key of Object.keys(req.query)) {
    if (key === 'tenantId' || key === 'targetTenantId') {
      throw new DistributionApiError(
        400,
        ApiErrorCode.BadRequest,
        'Query parameter "tenantId" is forbidden; tenant scope is derived exclusively from verified authentication context.',
        DISTRIBUTION_SECURITY_ERROR_CODES.TENANT_QUERY_FORBIDDEN,
      );
    }
    if (DANGEROUS_KEYS.has(key)) {
      throw new DistributionApiError(
        400,
        ApiErrorCode.BadRequest,
        'Unsafe query parameter rejected.',
        DISTRIBUTION_SECURITY_ERROR_CODES.PROTOTYPE_POLLUTION_REJECTED,
      );
    }
    if (!allowSet.has(key)) {
      throw new DistributionApiError(
        400,
        ApiErrorCode.BadRequest,
        `Unsupported query parameter "${key}".`,
        DISTRIBUTION_SECURITY_ERROR_CODES.UNKNOWN_FIELD,
        { field: key },
      );
    }
  }
}

function assertSafeIdentifier(raw: unknown, fieldName: string): string {
  if (typeof raw !== 'string' || !SAFE_ID_PATTERN.test(raw)) {
    throw new DistributionApiError(
      400,
      ApiErrorCode.BadRequest,
      `Invalid identifier for "${fieldName}".`,
      DISTRIBUTION_SECURITY_ERROR_CODES.INVALID_IDENTIFIER,
      { field: fieldName },
    );
  }
  return raw;
}

function assertValidQuantityString(raw: unknown, fieldName: string): string {
  if (typeof raw !== 'string' || !/^(0|[1-9][0-9]*)$/.test(raw)) {
    throw new DistributionApiError(
      400,
      ApiErrorCode.BadRequest,
      `Field "${fieldName}" must be a non-negative integer string scaled by QUANTITY_SCALE (${QUANTITY_SCALE}).`,
      DISTRIBUTION_SECURITY_ERROR_CODES.INVALID_QUANTITY,
      { field: fieldName },
    );
  }
  const parsed = parseInventoryScaledQuantity(raw);
  if (!parsed.valid) {
    throw new DistributionApiError(
      400,
      ApiErrorCode.BadRequest,
      `Field "${fieldName}" failed exact BigInt quantity validation.`,
      DISTRIBUTION_SECURITY_ERROR_CODES.INVALID_QUANTITY,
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
      throw new DistributionApiError(
        400,
        ApiErrorCode.BadRequest,
        'Query parameter "limit" must be a positive integer.',
        DISTRIBUTION_SECURITY_ERROR_CODES.INVALID_QUANTITY,
        { field: 'limit' },
      );
    }
    const n = Number.parseInt(rawLimit, 10);
    if (!Number.isSafeInteger(n) || n < 1 || n > MAX_PAGE_LIMIT) {
      throw new DistributionApiError(
        400,
        ApiErrorCode.BadRequest,
        `Query parameter "limit" must be between 1 and ${MAX_PAGE_LIMIT}.`,
        DISTRIBUTION_SECURITY_ERROR_CODES.COLLECTION_LIMIT_EXCEEDED,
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
 * Verifies any nested `tenantId` / `targetTenantId` inside the body matches the
 * verified server `tenantId`. Prevents cross-tenant nested ID injection.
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
    if ((key === 'tenantId' || key === 'targetTenantId' || key === 'customerTenantId') && obj[key] !== undefined) {
      if (typeof obj[key] !== 'string' || obj[key] !== verifiedTenantId) {
        throw new DistributionApiError(
          403,
          ApiErrorCode.Forbidden,
          `Nested "${key}" does not match the verified tenant context.`,
          DISTRIBUTION_SECURITY_ERROR_CODES.CROSS_TENANT_REFERENCE_REJECTED,
          { field: key },
        );
      }
    }
    assertNoCrossTenantNestedReferences(obj[key], verifiedTenantId, depth + 1);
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
        throw new DistributionApiError(
          400,
          ApiErrorCode.BadRequest,
          check.message,
          DISTRIBUTION_SECURITY_ERROR_CODES.INVALID_IDENTIFIER,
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
    throw new DistributionApiError(
      400,
      ApiErrorCode.BadRequest,
      'Request body must be a JSON object.',
      DISTRIBUTION_SECURITY_ERROR_CODES.UNKNOWN_FIELD,
    );
  }
  assertSafeJsonInput(req.body, { allowNestedTenantId: options.allowNestedTenantId });
  return req.body;
}

function safeTimestamp(clock?: () => string): string {
  return clock ? clock() : new Date().toISOString();
}

function emitAudit(
  sink: DistributionAuditSink | undefined,
  event: DistributionAuditEvent,
): void {
  if (!sink) return;
  try {
    sink(Object.freeze(event));
  } catch {
    // Audit sink failure must never leak internals or turn denials into 200 OK.
  }
}

function canonicalFingerprint(payload: unknown): string {
  const sortVal = (v: unknown): unknown => {
    if (v === null || typeof v !== 'object') return v;
    if (Array.isArray(v)) return v.map(sortVal);
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(v as Record<string, unknown>).sort()) {
      out[k] = sortVal((v as Record<string, unknown>)[k]);
    }
    return out;
  };
  return crypto.createHash('sha256').update(JSON.stringify(sortVal(payload)), 'utf8').digest('hex');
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

export function createDistributionSecurityRouter(
  options: DistributionSecurityRouterOptions = {},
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
      readonly authorizationResult: DistributionAuthorizationResult;
      readonly outcome: string;
      readonly rejectionCode?: string | null;
      readonly resourceRefs?: readonly string[];
      readonly snapshotRef?: string | null;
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
      snapshotRef: params.snapshotRef ?? null,
      timestamp: safeTimestamp(options.clock),
      isAdvisoryOperation: params.isAdvisoryOperation,
      isPhysicalOperation: false,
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
    if (err instanceof DistributionApiError) {
      audit(req, ctx, {
        operationType,
        route: routeLabel,
        authorizationResult: err.statusCode === 401 || err.statusCode === 403 ? 'denied' : 'denied',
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

  /** Step 1: Fail-closed authentication & trusted immutable tenant context. */
  const authenticateAndAuthorize = async (
    req: Request,
    params: {
      readonly requiredPermission: PermissionCode;
      readonly isHumanApprovalOrPhysical?: boolean;
      readonly allowAiAdvisory?: boolean;
    },
  ): Promise<AuthorizedRequestContext> => {
    const requestId = req.distrovaContext?.requestId;
    const correlationId = req.distrovaContext?.correlationId;
    if (!requestId || !correlationId) {
      throw new DistributionApiError(
        400,
        ApiErrorCode.BadRequest,
        'Missing required request correlation context.',
        DISTRIBUTION_SECURITY_ERROR_CODES.MISSING_AUDIT_CONTEXT,
      );
    }

    if (!resolvePrincipal) {
      throw new DistributionApiError(
        401,
        ApiErrorCode.Unauthorized,
        'Authentication required.',
        DISTRIBUTION_SECURITY_ERROR_CODES.AUTHENTICATION_REQUIRED,
      );
    }

    const principal = await resolvePrincipal(req);
    if (!principal || typeof principal.actorId !== 'string' || principal.actorId.trim().length === 0) {
      throw new DistributionApiError(
        401,
        ApiErrorCode.Unauthorized,
        'Authentication required.',
        DISTRIBUTION_SECURITY_ERROR_CODES.AUTHENTICATION_REQUIRED,
      );
    }

    if (typeof principal.tenantId !== 'string' || principal.tenantId.trim().length === 0) {
      throw new DistributionApiError(
        403,
        ApiErrorCode.Forbidden,
        'Verified tenant context is missing.',
        DISTRIBUTION_SECURITY_ERROR_CODES.MISSING_TENANT_CONTEXT,
      );
    }

    // Raw x-tenant-id header must never override or contradict verified tenant
    const rawTenantHeader = req.header(HTTP_HEADERS.TENANT_ID);
    if (rawTenantHeader && rawTenantHeader.trim() !== principal.tenantId) {
      throw new DistributionApiError(
        403,
        ApiErrorCode.Forbidden,
        'Tenant header contradicts verified authentication context.',
        DISTRIBUTION_SECURITY_ERROR_CODES.CROSS_TENANT_CONTEXT_MISMATCH,
      );
    }

    const tenantContext: TenantContext = Object.freeze({
      tenantId: principal.tenantId,
      isolationMode: 'strict_row_scoped',
      source: 'auth_token',
    });

    // Hard AI guard on approvals, inspections, and physical confirmations
    if (
      principal.actorKind === ActorKind.AiAgent &&
      (params.isHumanApprovalOrPhysical === true || params.allowAiAdvisory === false)
    ) {
      throw new DistributionApiError(
        403,
        ApiErrorCode.Forbidden,
        'AI actors are permanently prohibited from approvals, inspections, and physical confirmations.',
        DISTRIBUTION_SECURITY_ERROR_CODES.AI_EXECUTION_DENIED,
      );
    }

    const rbac = evaluateGovernanceGuard({
      principal,
      targetTenantId: principal.tenantId,
      requiredPermission: params.requiredPermission,
      isStateMutating: params.isHumanApprovalOrPhysical === true,
    });
    if (!rbac.allowed) {
      throw new DistributionApiError(
        403,
        ApiErrorCode.Forbidden,
        'Insufficient permission for requested operation.',
        principal.actorKind === ActorKind.AiAgent && params.isHumanApprovalOrPhysical
          ? DISTRIBUTION_SECURITY_ERROR_CODES.AI_EXECUTION_DENIED
          : ApiErrorCode.Forbidden,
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
      throw new DistributionApiError(
        403,
        ApiErrorCode.Forbidden,
        'Warehouse access authorization is unavailable; failing closed per MW-GAP-10.',
        DISTRIBUTION_SECURITY_ERROR_CODES.WAREHOUSE_ACCESS_UNAVAILABLE,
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
      throw new DistributionApiError(
        403,
        ApiErrorCode.Forbidden,
        'Warehouse scope authorization denied.',
        DISTRIBUTION_SECURITY_ERROR_CODES.WAREHOUSE_ACCESS_DENIED,
      );
    }

    const allowSet = new Set(scope.authorizedWarehouseIds.map(String));
    for (const whId of requiredWarehouseIds) {
      const safeWh = assertSafeIdentifier(whId, 'warehouseId');
      if (!allowSet.has(safeWh)) {
        throw new DistributionApiError(
          403,
          ApiErrorCode.Forbidden,
          'Access to the requested warehouse is denied.',
          DISTRIBUTION_SECURITY_ERROR_CODES.WAREHOUSE_ACCESS_DENIED,
        );
      }
    }

    return grant;
  };

  /** Helper wrapping an async advisory route handler safely. */
  const register = (
    method: 'get' | 'post',
    routePath: string,
    operationType: string,
    handler: (req: Request, res: Response, ctx: AuthorizedRequestContext) => Promise<void>,
    authConfig: {
      readonly requiredPermission: PermissionCode;
      readonly isHumanApprovalOrPhysical?: boolean;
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

  /** Helper registering permanently blocked mutation endpoints (ALWAYS 403, NEVER 200). */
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
          isHumanApprovalOrPhysical: true,
          allowAiAdvisory: false,
        });
        assertSafeBodyObject(req, { allowNestedTenantId: true });
        audit(req, ctx, {
          operationType,
          route: routePath,
          authorizationResult: 'blocked_mutation',
          outcome: DISTRIBUTION_SECURITY_ERROR_CODES.WAREHOUSE_POSTING_DISABLED,
          rejectionCode: DISTRIBUTION_SECURITY_ERROR_CODES.PRODUCTION_MUTATION_BLOCKED,
          isAdvisoryOperation: false,
        });
        sendError(
          req,
          res,
          403,
          ApiErrorCode.Forbidden,
          `Operation "${operationType}" is blocked while WAREHOUSE_POSTING_DISABLED, Production Blocker A, Production Blocker B, and HIGH-01 remain active.`,
          {
            reasonCode: DISTRIBUTION_SECURITY_ERROR_CODES.PRODUCTION_MUTATION_BLOCKED,
            postingGuard: DISTRIBUTION_SECURITY_ERROR_CODES.WAREHOUSE_POSTING_DISABLED,
            isProductionSafe: false,
          },
        );
      } catch (err) {
        handleRouterError(err, req, res, routePath, operationType, ctx);
      }
    });
  };

  // =========================================================================
  // A. Replenishment & Transfer Planning (Pure Advisory)
  // =========================================================================

  register(
    'post',
    '/planning/replenishment',
    'planning.replenishment.evaluate',
    async (req, res, ctx) => {
      assertAllowedQueryParams(req, []);
      const body = assertSafeBodyObject(req, { allowNestedTenantId: true });
      assertAllowedKeys(body, ['warehouseId', 'input']);
      const warehouseId = assertSafeIdentifier(body.warehouseId, 'warehouseId');
      await resolveAndCheckWarehouses(req, ctx, [warehouseId], PLANNING_PERMISSIONS.EVALUATE_REPLENISHMENT);
      assertNoCrossTenantNestedReferences(body.input, ctx.tenantId);
      validateBatchFieldsIfPresent(body.input);

      const result = evaluateReplenishmentRecommendation(body.input);
      audit(req, ctx, {
        operationType: 'planning.replenishment.evaluate',
        route: '/planning/replenishment',
        authorizationResult: 'allowed',
        outcome: result.outcome,
        resourceRefs: [warehouseId],
        isAdvisoryOperation: true,
      });
      sendSuccess(req, res, { ...result, isAdvisoryOnly: true, isInventoryPosted: false });
    },
    { requiredPermission: PLANNING_PERMISSIONS.EVALUATE_REPLENISHMENT, allowAiAdvisory: true },
  );

  register(
    'post',
    '/planning/transfers',
    'planning.transfers.evaluate',
    async (req, res, ctx) => {
      assertAllowedQueryParams(req, []);
      const body = assertSafeBodyObject(req, { allowNestedTenantId: true });
      assertAllowedKeys(body, ['sourceWarehouseId', 'destinationWarehouseId', 'input']);
      const srcWh = assertSafeIdentifier(body.sourceWarehouseId, 'sourceWarehouseId');
      const dstWh = assertSafeIdentifier(body.destinationWarehouseId, 'destinationWarehouseId');
      await resolveAndCheckWarehouses(
        req,
        ctx,
        [srcWh, dstWh],
        PLANNING_PERMISSIONS.EVALUATE_TRANSFER_PLAN,
      );
      assertNoCrossTenantNestedReferences(body.input, ctx.tenantId);
      validateBatchFieldsIfPresent(body.input);

      const result = planInterWarehouseTransferQuantity(body.input);
      audit(req, ctx, {
        operationType: 'planning.transfers.evaluate',
        route: '/planning/transfers',
        authorizationResult: 'allowed',
        outcome: result.outcome,
        resourceRefs: [srcWh, dstWh],
        isAdvisoryOperation: true,
      });
      sendSuccess(req, res, { ...result, isAdvisoryOnly: true, isInventoryPosted: false });
    },
    { requiredPermission: PLANNING_PERMISSIONS.EVALUATE_TRANSFER_PLAN, allowAiAdvisory: true },
  );

  register(
    'post',
    '/planning/batch-fefo',
    'planning.batch_fefo.evaluate',
    async (req, res, ctx) => {
      assertAllowedQueryParams(req, []);
      const body = assertSafeBodyObject(req, { allowNestedTenantId: true });
      assertAllowedKeys(body, ['warehouseId', 'input']);
      const warehouseId = assertSafeIdentifier(body.warehouseId, 'warehouseId');
      await resolveAndCheckWarehouses(req, ctx, [warehouseId], PLANNING_PERMISSIONS.EVALUATE_REPLENISHMENT);
      assertNoCrossTenantNestedReferences(body.input, ctx.tenantId);
      validateBatchFieldsIfPresent(body.input);

      const result = evaluateBatchFefoReservationEligibility(body.input);
      audit(req, ctx, {
        operationType: 'planning.batch_fefo.evaluate',
        route: '/planning/batch-fefo',
        authorizationResult: 'allowed',
        outcome: result.outcome,
        resourceRefs: [warehouseId],
        isAdvisoryOperation: true,
      });
      sendSuccess(req, res, { ...result, isAdvisoryOnly: true, isInventoryPosted: false });
    },
    { requiredPermission: PLANNING_PERMISSIONS.EVALUATE_REPLENISHMENT, allowAiAdvisory: true },
  );

  register(
    'post',
    '/planning/diagnostics',
    'planning.diagnostics.build',
    async (req, res, ctx) => {
      assertAllowedQueryParams(req, []);
      const body = assertSafeBodyObject(req, { allowNestedTenantId: true });
      assertAllowedKeys(body, ['warehouseIds', 'input']);
      const whIds = Array.isArray(body.warehouseIds)
        ? body.warehouseIds.map((w) => assertSafeIdentifier(w, 'warehouseIds[]'))
        : [];
      if (whIds.length === 0) {
        throw new DistributionApiError(
          400,
          ApiErrorCode.BadRequest,
          'At least one warehouseId is required for scoped planning diagnostics.',
          DISTRIBUTION_SECURITY_ERROR_CODES.INVALID_IDENTIFIER,
        );
      }
      await resolveAndCheckWarehouses(req, ctx, whIds, PLANNING_PERMISSIONS.READ_TRANSFER_PLAN);
      assertNoCrossTenantNestedReferences(body.input, ctx.tenantId);

      const result = buildPlanningExplainabilityReport(body.input);
      audit(req, ctx, {
        operationType: 'planning.diagnostics.build',
        route: '/planning/diagnostics',
        authorizationResult: 'allowed',
        outcome: 'ok',
        resourceRefs: whIds,
        isAdvisoryOperation: true,
      });
      sendSuccess(req, res, { ...result, isAdvisoryOnly: true });
    },
    { requiredPermission: PLANNING_PERMISSIONS.READ_TRANSFER_PLAN, allowAiAdvisory: true },
  );

  register(
    'post',
    '/planning/freshness/validate',
    'planning.freshness.validate',
    async (req, res, ctx) => {
      assertAllowedQueryParams(req, []);
      const body = assertSafeBodyObject(req);
      assertAllowedKeys(body, [
        'warehouseId',
        'planId',
        'expectedFingerprint',
        'currentSnapshotRevision',
        'planSnapshotRevision',
        'planPayload',
      ]);
      const warehouseId = assertSafeIdentifier(body.warehouseId, 'warehouseId');
      const planId = assertSafeIdentifier(body.planId, 'planId');
      const expectedFp = assertSafeIdentifier(body.expectedFingerprint, 'expectedFingerprint');
      const currentRev = assertSafeIdentifier(body.currentSnapshotRevision, 'currentSnapshotRevision');
      const planRev = assertSafeIdentifier(body.planSnapshotRevision, 'planSnapshotRevision');
      await resolveAndCheckWarehouses(req, ctx, [warehouseId], PLANNING_PERMISSIONS.READ_TRANSFER_PLAN);

      const computedFp = body.planPayload !== undefined ? canonicalFingerprint(body.planPayload) : expectedFp;
      const fingerprintMatches = computedFp === expectedFp;
      const revisionMatches = planRev === currentRev;
      const isFresh = fingerprintMatches && revisionMatches;

      audit(req, ctx, {
        operationType: 'planning.freshness.validate',
        route: '/planning/freshness/validate',
        authorizationResult: 'allowed',
        outcome: isFresh ? 'fresh' : 'stale',
        resourceRefs: [warehouseId, planId],
        snapshotRef: currentRev,
        isAdvisoryOperation: true,
      });

      if (!isFresh) {
        sendError(
          req,
          res,
          409,
          ApiErrorCode.Conflict,
          'Planning evidence is stale or fingerprint mismatch detected; replanning is required.',
          {
            reasonCode: DISTRIBUTION_SECURITY_ERROR_CODES.STALE_PLAN_EVIDENCE,
            fingerprintMatches,
            revisionMatches,
            requiresReplanning: true,
          },
        );
        return;
      }

      sendSuccess(req, res, {
        planId,
        warehouseId,
        fresh: true,
        fingerprintMatches: true,
        revisionMatches: true,
        requiresReplanning: false,
        isAdvisoryOnly: true,
      });
    },
    { requiredPermission: PLANNING_PERMISSIONS.READ_TRANSFER_PLAN, allowAiAdvisory: true },
  );

  register(
    'get',
    '/planning/transfers',
    'planning.transfers.list',
    async (req, res, ctx) => {
      assertAllowedQueryParams(req, ['warehouseId', 'limit', 'cursor']);
      const pagination = parseBoundedPagination(req);
      const warehouseId = req.query.warehouseId
        ? assertSafeIdentifier(req.query.warehouseId, 'warehouseId')
        : null;
      await resolveAndCheckWarehouses(
        req,
        ctx,
        warehouseId ? [warehouseId] : [],
        PLANNING_PERMISSIONS.READ_TRANSFER_PLAN,
      );
      audit(req, ctx, {
        operationType: 'planning.transfers.list',
        route: '/planning/transfers',
        authorizationResult: 'allowed',
        outcome: 'authoritative_source_unavailable',
        resourceRefs: warehouseId ? [warehouseId] : [],
        isAdvisoryOperation: true,
      });
      sendError(
        req,
        res,
        501,
        ApiErrorCode.NotImplemented,
        'Authoritative persistent transfer-plan repository is not configured.',
        {
          reasonCode: DISTRIBUTION_SECURITY_ERROR_CODES.AUTHORITATIVE_SOURCE_UNAVAILABLE,
          limit: pagination.limit,
        },
      );
    },
    { requiredPermission: PLANNING_PERMISSIONS.READ_TRANSFER_PLAN, allowAiAdvisory: true },
  );

  // =========================================================================
  // B. Transfer & In-Transit Custody Coordination (Non-Mutating)
  // =========================================================================

  register(
    'get',
    '/transfers/:transferId',
    'transfers.read',
    async (req, res, ctx) => {
      assertAllowedQueryParams(req, ['warehouseId']);
      const transferId = assertSafeIdentifier(req.params.transferId, 'transferId');
      const whId = req.query.warehouseId ? assertSafeIdentifier(req.query.warehouseId, 'warehouseId') : null;
      await resolveAndCheckWarehouses(req, ctx, whId ? [whId] : [], TRANSFER_PERMISSIONS.READ);
      sendError(
        req,
        res,
        501,
        ApiErrorCode.NotImplemented,
        'Authoritative persistent transfer repository is not configured.',
        {
          reasonCode: DISTRIBUTION_SECURITY_ERROR_CODES.AUTHORITATIVE_SOURCE_UNAVAILABLE,
          transferId,
        },
      );
    },
    { requiredPermission: TRANSFER_PERMISSIONS.READ, allowAiAdvisory: true },
  );

  register(
    'post',
    '/transfers/coordinate',
    'transfers.coordinate',
    async (req, res, ctx) => {
      assertAllowedQueryParams(req, []);
      const body = assertSafeBodyObject(req, { allowNestedTenantId: true });
      assertAllowedKeys(body, ['sourceWarehouseId', 'destinationWarehouseId', 'request']);
      const srcWh = assertSafeIdentifier(body.sourceWarehouseId, 'sourceWarehouseId');
      const dstWh = assertSafeIdentifier(body.destinationWarehouseId, 'destinationWarehouseId');
      const grant = await resolveAndCheckWarehouses(
        req,
        ctx,
        [srcWh, dstWh],
        TRANSFER_PERMISSIONS.DISPATCH,
      );
      if (!isPlainObject(body.request)) {
        throw new DistributionApiError(
          400,
          ApiErrorCode.BadRequest,
          'Field "request" must be a plain object.',
          DISTRIBUTION_SECURITY_ERROR_CODES.UNKNOWN_FIELD,
        );
      }
      assertNoCrossTenantNestedReferences(body.request, ctx.tenantId);

      const result = evaluateTransferExecutionTransition({
        ...(body.request as unknown as Parameters<typeof evaluateTransferExecutionTransition>[0]),
        principal: ctx.principal,
        tenantContext: ctx.tenantContext,
        warehouseAccessGrant: grant,
      });
      audit(req, ctx, {
        operationType: 'transfers.coordinate',
        route: '/transfers/coordinate',
        authorizationResult: result.ok ? 'allowed' : 'denied',
        outcome: result.ok ? 'coordinated_advisory' : 'rejected',
        resourceRefs: [srcWh, dstWh],
        isAdvisoryOperation: true,
      });
      sendSuccess(req, res, result, result.ok ? 200 : 422);
    },
    { requiredPermission: TRANSFER_PERMISSIONS.DISPATCH, isHumanApprovalOrPhysical: false, allowAiAdvisory: false },
  );

  register(
    'post',
    '/custody/in-transit/coordinate',
    'custody.in_transit.coordinate',
    async (req, res, ctx) => {
      assertAllowedQueryParams(req, []);
      const body = assertSafeBodyObject(req, { allowNestedTenantId: true });
      assertAllowedKeys(body, ['sourceWarehouseId', 'destinationWarehouseId', 'request']);
      const srcWh = assertSafeIdentifier(body.sourceWarehouseId, 'sourceWarehouseId');
      const dstWh = assertSafeIdentifier(body.destinationWarehouseId, 'destinationWarehouseId');
      const grant = await resolveAndCheckWarehouses(
        req,
        ctx,
        [srcWh, dstWh],
        CUSTODY_PERMISSIONS.HANDOVER,
      );
      if (!isPlainObject(body.request)) {
        throw new DistributionApiError(
          400,
          ApiErrorCode.BadRequest,
          'Field "request" must be a plain object.',
          DISTRIBUTION_SECURITY_ERROR_CODES.UNKNOWN_FIELD,
        );
      }
      assertNoCrossTenantNestedReferences(body.request, ctx.tenantId);

      const result = evaluateInTransitCustodyTransition({
        ...(body.request as unknown as Parameters<typeof evaluateInTransitCustodyTransition>[0]),
        principal: ctx.principal,
        tenantContext: ctx.tenantContext,
        warehouseAccessGrant: grant,
      });
      audit(req, ctx, {
        operationType: 'custody.in_transit.coordinate',
        route: '/custody/in-transit/coordinate',
        authorizationResult: result.ok ? 'allowed' : 'denied',
        outcome: result.ok ? 'coordinated_advisory' : 'rejected',
        resourceRefs: [srcWh, dstWh],
        isAdvisoryOperation: true,
      });
      sendSuccess(req, res, result, result.ok ? 200 : 422);
    },
    { requiredPermission: CUSTODY_PERMISSIONS.HANDOVER, allowAiAdvisory: false },
  );

  register(
    'post',
    '/custody/consistency',
    'custody.consistency.validate',
    async (req, res, ctx) => {
      assertAllowedQueryParams(req, []);
      const body = assertSafeBodyObject(req, { allowNestedTenantId: true });
      assertAllowedKeys(body, ['warehouseIds', 'input']);
      const whIds = Array.isArray(body.warehouseIds)
        ? body.warehouseIds.map((w) => assertSafeIdentifier(w, 'warehouseIds[]'))
        : [];
      await resolveAndCheckWarehouses(req, ctx, whIds, CUSTODY_PERMISSIONS.READ);
      assertNoCrossTenantNestedReferences(body.input, ctx.tenantId);
      const result = validateCrossLocationStockConsistency(body.input);
      sendSuccess(req, res, { ...result, isAdvisoryOnly: true });
    },
    { requiredPermission: CUSTODY_PERMISSIONS.READ, allowAiAdvisory: true },
  );

  register(
    'get',
    '/custody/in-transit',
    'custody.in_transit.list',
    async (req, res, ctx) => {
      assertAllowedQueryParams(req, ['warehouseId', 'limit', 'cursor']);
      const pagination = parseBoundedPagination(req);
      const whId = req.query.warehouseId ? assertSafeIdentifier(req.query.warehouseId, 'warehouseId') : null;
      await resolveAndCheckWarehouses(req, ctx, whId ? [whId] : [], CUSTODY_PERMISSIONS.READ);
      sendError(
        req,
        res,
        501,
        ApiErrorCode.NotImplemented,
        'Authoritative persistent in-transit custody store is not configured.',
        {
          reasonCode: DISTRIBUTION_SECURITY_ERROR_CODES.AUTHORITATIVE_SOURCE_UNAVAILABLE,
          limit: pagination.limit,
        },
      );
    },
    { requiredPermission: CUSTODY_PERMISSIONS.READ, allowAiAdvisory: true },
  );

  // =========================================================================
  // C. Receiving & Inspection Coordination (Non-Mutating)
  // =========================================================================

  register(
    'post',
    '/receiving/coordinate',
    'receiving.coordinate',
    async (req, res, ctx) => {
      assertAllowedQueryParams(req, []);
      const body = assertSafeBodyObject(req, { allowNestedTenantId: true });
      assertAllowedKeys(body, ['destinationWarehouseId', 'request']);
      const dstWh = assertSafeIdentifier(body.destinationWarehouseId, 'destinationWarehouseId');
      const grant = await resolveAndCheckWarehouses(req, ctx, [dstWh], TRANSFER_PERMISSIONS.RECEIVE);
      if (!isPlainObject(body.request)) {
        throw new DistributionApiError(400, ApiErrorCode.BadRequest, 'Field "request" must be a plain object.', DISTRIBUTION_SECURITY_ERROR_CODES.UNKNOWN_FIELD);
      }
      assertNoCrossTenantNestedReferences(body.request, ctx.tenantId);

      const result = evaluateReceivingSession({
        ...(body.request as unknown as Parameters<typeof evaluateReceivingSession>[0]),
        principal: ctx.principal,
        tenantContext: ctx.tenantContext,
        tenantId: ctx.tenantId,
        destinationWarehouseId: dstWh as WarehouseId,
        warehouseAccessGrant: grant,
      });
      audit(req, ctx, {
        operationType: 'receiving.coordinate',
        route: '/receiving/coordinate',
        authorizationResult: result.ok ? 'allowed' : 'denied',
        outcome: result.ok ? 'receiving_proposal_evaluated' : 'rejected',
        resourceRefs: [dstWh],
        isAdvisoryOperation: true,
      });
      sendSuccess(req, res, result, result.ok ? 200 : 422);
    },
    { requiredPermission: TRANSFER_PERMISSIONS.RECEIVE, allowAiAdvisory: false },
  );

  register(
    'post',
    '/receiving/inspection/coordinate',
    'receiving.inspection.coordinate',
    async (req, res, ctx) => {
      assertAllowedQueryParams(req, []);
      const body = assertSafeBodyObject(req, { allowNestedTenantId: true });
      assertAllowedKeys(body, ['destinationWarehouseId', 'request']);
      const dstWh = assertSafeIdentifier(body.destinationWarehouseId, 'destinationWarehouseId');
      const grant = await resolveAndCheckWarehouses(req, ctx, [dstWh], CUSTODY_PERMISSIONS.INSPECT);
      if (!isPlainObject(body.request)) {
        throw new DistributionApiError(400, ApiErrorCode.BadRequest, 'Field "request" must be a plain object.', DISTRIBUTION_SECURITY_ERROR_CODES.UNKNOWN_FIELD);
      }
      assertNoCrossTenantNestedReferences(body.request, ctx.tenantId);

      const result = evaluateInspectionDecision({
        ...(body.request as unknown as Parameters<typeof evaluateInspectionDecision>[0]),
        principal: ctx.principal,
        tenantContext: ctx.tenantContext,
        tenantId: ctx.tenantId,
        destinationWarehouseId: dstWh as WarehouseId,
        warehouseAccessGrant: grant,
      });
      audit(req, ctx, {
        operationType: 'receiving.inspection.coordinate',
        route: '/receiving/inspection/coordinate',
        authorizationResult: result.ok ? 'allowed' : 'denied',
        outcome: result.ok ? 'inspection_evaluated' : 'rejected',
        resourceRefs: [dstWh],
        isAdvisoryOperation: true,
      });
      sendSuccess(req, res, result, result.ok ? 200 : 422);
    },
    { requiredPermission: CUSTODY_PERMISSIONS.INSPECT, allowAiAdvisory: false },
  );

  register(
    'post',
    '/receiving/reconcile',
    'receiving.reconcile',
    async (req, res, ctx) => {
      assertAllowedQueryParams(req, []);
      const body = assertSafeBodyObject(req, { allowNestedTenantId: true });
      assertAllowedKeys(body, ['destinationWarehouseId', 'request']);
      const dstWh = assertSafeIdentifier(body.destinationWarehouseId, 'destinationWarehouseId');
      await resolveAndCheckWarehouses(req, ctx, [dstWh], CUSTODY_PERMISSIONS.READ);
      if (!isPlainObject(body.request)) {
        throw new DistributionApiError(400, ApiErrorCode.BadRequest, 'Field "request" must be a plain object.', DISTRIBUTION_SECURITY_ERROR_CODES.UNKNOWN_FIELD);
      }
      assertNoCrossTenantNestedReferences(body.request, ctx.tenantId);

      const result = reconcileReceivingAndExceptions(
        body.request as unknown as Parameters<typeof reconcileReceivingAndExceptions>[0],
      );
      sendSuccess(req, res, result);
    },
    { requiredPermission: CUSTODY_PERMISSIONS.READ, allowAiAdvisory: true },
  );

  register(
    'get',
    '/receiving/exceptions',
    'receiving.exceptions.list',
    async (req, res, ctx) => {
      assertAllowedQueryParams(req, ['warehouseId', 'limit', 'cursor']);
      const pagination = parseBoundedPagination(req);
      const whId = req.query.warehouseId ? assertSafeIdentifier(req.query.warehouseId, 'warehouseId') : null;
      await resolveAndCheckWarehouses(req, ctx, whId ? [whId] : [], CUSTODY_PERMISSIONS.READ);
      sendError(
        req,
        res,
        501,
        ApiErrorCode.NotImplemented,
        'Authoritative persistent receiving-exception store is not configured.',
        {
          reasonCode: DISTRIBUTION_SECURITY_ERROR_CODES.AUTHORITATIVE_SOURCE_UNAVAILABLE,
          limit: pagination.limit,
        },
      );
    },
    { requiredPermission: CUSTODY_PERMISSIONS.READ, allowAiAdvisory: true },
  );

  // =========================================================================
  // D. Van Load Planning (Pure Advisory)
  // =========================================================================

  register(
    'post',
    '/van-loads/plan',
    'van_loads.plan',
    async (req, res, ctx) => {
      assertAllowedQueryParams(req, []);
      const body = assertSafeBodyObject(req, { allowNestedTenantId: true });
      assertAllowedKeys(body, ['warehouseId', 'request']);
      const whId = assertSafeIdentifier(body.warehouseId, 'warehouseId');
      const grant = await resolveAndCheckWarehouses(req, ctx, [whId], VAN_LOAD_PERMISSIONS.EVALUATE_VAN_LOAD_PLAN);
      if (!isPlainObject(body.request)) {
        throw new DistributionApiError(400, ApiErrorCode.BadRequest, 'Field "request" must be a plain object.', DISTRIBUTION_SECURITY_ERROR_CODES.UNKNOWN_FIELD);
      }
      assertNoCrossTenantNestedReferences(body.request, ctx.tenantId);
      validateBatchFieldsIfPresent(body.request);
      if (hasOwn(body.request, 'requestedQty')) {
        assertValidQuantityString(body.request.requestedQty, 'requestedQty');
      }

      const result = planVanLoad({
        ...(body.request as unknown as Parameters<typeof planVanLoad>[0]),
        principal: ctx.principal,
        tenantContext: ctx.tenantContext,
        tenantId: ctx.tenantId,
        warehouseAccessGrant: grant,
        sourceWarehouseId: whId as WarehouseId,
      });
      audit(req, ctx, {
        operationType: 'van_loads.plan',
        route: '/van-loads/plan',
        authorizationResult: result.ok ? 'allowed' : 'denied',
        outcome: result.outcome,
        resourceRefs: [whId],
        snapshotRef: result.inputSnapshotRefs.availabilitySnapshotRevision,
        isAdvisoryOperation: true,
      });
      sendSuccess(req, res, result, result.ok ? 200 : 422);
    },
    { requiredPermission: VAN_LOAD_PERMISSIONS.EVALUATE_VAN_LOAD_PLAN, allowAiAdvisory: true },
  );

  register(
    'post',
    '/van-loads/validate',
    'van_loads.validate',
    async (req, res, ctx) => {
      assertAllowedQueryParams(req, []);
      const body = assertSafeBodyObject(req, { allowNestedTenantId: true });
      assertAllowedKeys(body, ['warehouseId', 'params']);
      const whId = assertSafeIdentifier(body.warehouseId, 'warehouseId');
      await resolveAndCheckWarehouses(req, ctx, [whId], VAN_LOAD_PERMISSIONS.READ_VAN_LOAD_PLAN);
      if (!isPlainObject(body.params)) {
        throw new DistributionApiError(400, ApiErrorCode.BadRequest, 'Field "params" must be a plain object.', DISTRIBUTION_SECURITY_ERROR_CODES.UNKNOWN_FIELD);
      }
      assertNoCrossTenantNestedReferences(body.params, ctx.tenantId);

      const report = validateVanLoadPlan({
        ...(body.params as unknown as Parameters<typeof validateVanLoadPlan>[0]),
        expectedTenantId: ctx.tenantId,
        expectedWarehouseId: whId as WarehouseId,
      });
      sendSuccess(req, res, report, report.valid ? 200 : 409);
    },
    { requiredPermission: VAN_LOAD_PERMISSIONS.READ_VAN_LOAD_PLAN, allowAiAdvisory: true },
  );

  // =========================================================================
  // E. Vehicle Stock, Returns & Offline Handover Coordination (Non-Mutating)
  // =========================================================================

  register(
    'post',
    '/vehicles/identities/validate',
    'vehicles.identities.validate',
    async (req, res, ctx) => {
      assertAllowedQueryParams(req, []);
      const body = assertSafeBodyObject(req, { allowNestedTenantId: true });
      assertAllowedKeys(body, ['warehouseIds', 'request']);
      const whIds = Array.isArray(body.warehouseIds)
        ? body.warehouseIds.map((w) => assertSafeIdentifier(w, 'warehouseIds[]'))
        : [];
      const grant = await resolveAndCheckWarehouses(req, ctx, whIds, CUSTODY_PERMISSIONS.READ);
      if (!isPlainObject(body.request)) {
        throw new DistributionApiError(400, ApiErrorCode.BadRequest, 'Field "request" must be a plain object.', DISTRIBUTION_SECURITY_ERROR_CODES.UNKNOWN_FIELD);
      }
      assertNoCrossTenantNestedReferences(body.request, ctx.tenantId);
      validateBatchFieldsIfPresent(body.request);

      const result = validateVehicleStockIdentities({
        ...(body.request as unknown as Parameters<typeof validateVehicleStockIdentities>[0]),
        principal: ctx.principal,
        tenantContext: ctx.tenantContext,
        targetTenantId: ctx.tenantId,
        warehouseAccessGrant: grant,
      });
      sendSuccess(req, res, result, result.ok ? 200 : 422);
    },
    { requiredPermission: CUSTODY_PERMISSIONS.READ, allowAiAdvisory: true },
  );

  register(
    'post',
    '/vehicles/custody/coordinate',
    'vehicles.custody.coordinate',
    async (req, res, ctx) => {
      assertAllowedQueryParams(req, []);
      const body = assertSafeBodyObject(req, { allowNestedTenantId: true });
      assertAllowedKeys(body, ['sourceWarehouseId', 'destinationWarehouseId', 'request']);
      const srcWh = assertSafeIdentifier(body.sourceWarehouseId, 'sourceWarehouseId');
      const dstWh = body.destinationWarehouseId
        ? assertSafeIdentifier(body.destinationWarehouseId, 'destinationWarehouseId')
        : null;
      const grant = await resolveAndCheckWarehouses(
        req,
        ctx,
        dstWh ? [srcWh, dstWh] : [srcWh],
        CUSTODY_PERMISSIONS.HANDOVER,
      );
      if (!isPlainObject(body.request)) {
        throw new DistributionApiError(400, ApiErrorCode.BadRequest, 'Field "request" must be a plain object.', DISTRIBUTION_SECURITY_ERROR_CODES.UNKNOWN_FIELD);
      }
      assertNoCrossTenantNestedReferences(body.request, ctx.tenantId);

      const result = evaluateVehicleCustodyTransition({
        ...(body.request as unknown as Parameters<typeof evaluateVehicleCustodyTransition>[0]),
        principal: ctx.principal,
        tenantContext: ctx.tenantContext,
        targetTenantId: ctx.tenantId,
        warehouseAccessGrant: grant,
        sourceWarehouseId: srcWh as WarehouseId,
        destinationWarehouseId: dstWh as WarehouseId | null,
      });
      sendSuccess(req, res, result, result.ok ? 200 : 422);
    },
    { requiredPermission: CUSTODY_PERMISSIONS.HANDOVER, allowAiAdvisory: false },
  );

  register(
    'post',
    '/vehicles/handover/coordinate',
    'vehicles.handover.coordinate',
    async (req, res, ctx) => {
      assertAllowedQueryParams(req, []);
      const body = assertSafeBodyObject(req, { allowNestedTenantId: true });
      assertAllowedKeys(body, ['warehouseId', 'request']);
      const whId = assertSafeIdentifier(body.warehouseId, 'warehouseId');
      const grant = await resolveAndCheckWarehouses(req, ctx, [whId], CUSTODY_PERMISSIONS.HANDOVER);
      if (!isPlainObject(body.request)) {
        throw new DistributionApiError(400, ApiErrorCode.BadRequest, 'Field "request" must be a plain object.', DISTRIBUTION_SECURITY_ERROR_CODES.UNKNOWN_FIELD);
      }
      assertNoCrossTenantNestedReferences(body.request, ctx.tenantId);
      validateBatchFieldsIfPresent(body.request);

      const result = evaluateWarehouseToVehicleHandover({
        ...(body.request as unknown as Parameters<typeof evaluateWarehouseToVehicleHandover>[0]),
        principal: ctx.principal,
        tenantContext: ctx.tenantContext,
        targetTenantId: ctx.tenantId,
        warehouseAccessGrant: grant,
      });
      sendSuccess(req, res, result, result.ok ? 200 : 422);
    },
    { requiredPermission: CUSTODY_PERMISSIONS.HANDOVER, allowAiAdvisory: false },
  );

  register(
    'post',
    '/vehicles/deliveries/coordinate',
    'vehicles.deliveries.coordinate',
    async (req, res, ctx) => {
      assertAllowedQueryParams(req, []);
      const body = assertSafeBodyObject(req, { allowNestedTenantId: true });
      assertAllowedKeys(body, ['warehouseId', 'request']);
      const whId = assertSafeIdentifier(body.warehouseId, 'warehouseId');
      const grant = await resolveAndCheckWarehouses(req, ctx, [whId], CUSTODY_PERMISSIONS.READ);
      if (!isPlainObject(body.request)) {
        throw new DistributionApiError(400, ApiErrorCode.BadRequest, 'Field "request" must be a plain object.', DISTRIBUTION_SECURITY_ERROR_CODES.UNKNOWN_FIELD);
      }
      assertNoCrossTenantNestedReferences(body.request, ctx.tenantId);
      validateBatchFieldsIfPresent(body.request);

      const result = evaluateDeliveryOutcomes({
        ...(body.request as unknown as Parameters<typeof evaluateDeliveryOutcomes>[0]),
        principal: ctx.principal,
        tenantContext: ctx.tenantContext,
        targetTenantId: ctx.tenantId,
        warehouseAccessGrant: grant,
      });
      sendSuccess(req, res, result, result.ok ? 200 : 422);
    },
    { requiredPermission: CUSTODY_PERMISSIONS.READ, allowAiAdvisory: true },
  );

  register(
    'post',
    '/vehicles/returns/coordinate',
    'vehicles.returns.coordinate',
    async (req, res, ctx) => {
      assertAllowedQueryParams(req, []);
      const body = assertSafeBodyObject(req, { allowNestedTenantId: true });
      assertAllowedKeys(body, ['warehouseId', 'request']);
      const whId = assertSafeIdentifier(body.warehouseId, 'warehouseId');
      const grant = await resolveAndCheckWarehouses(req, ctx, [whId], TRANSFER_PERMISSIONS.RECEIVE);
      if (!isPlainObject(body.request)) {
        throw new DistributionApiError(400, ApiErrorCode.BadRequest, 'Field "request" must be a plain object.', DISTRIBUTION_SECURITY_ERROR_CODES.UNKNOWN_FIELD);
      }
      assertNoCrossTenantNestedReferences(body.request, ctx.tenantId);
      validateBatchFieldsIfPresent(body.request);

      const result = evaluateCustomerReturns({
        ...(body.request as unknown as Parameters<typeof evaluateCustomerReturns>[0]),
        principal: ctx.principal,
        tenantContext: ctx.tenantContext,
        targetTenantId: ctx.tenantId,
        warehouseAccessGrant: grant,
      });
      sendSuccess(req, res, result, result.ok ? 200 : 422);
    },
    { requiredPermission: TRANSFER_PERMISSIONS.RECEIVE, allowAiAdvisory: false },
  );

  register(
    'post',
    '/vehicles/unload/coordinate',
    'vehicles.unload.coordinate',
    async (req, res, ctx) => {
      assertAllowedQueryParams(req, []);
      const body = assertSafeBodyObject(req, { allowNestedTenantId: true });
      assertAllowedKeys(body, ['destinationWarehouseId', 'request']);
      const dstWh = assertSafeIdentifier(body.destinationWarehouseId, 'destinationWarehouseId');
      const grant = await resolveAndCheckWarehouses(req, ctx, [dstWh], TRANSFER_PERMISSIONS.RECEIVE);
      if (!isPlainObject(body.request)) {
        throw new DistributionApiError(400, ApiErrorCode.BadRequest, 'Field "request" must be a plain object.', DISTRIBUTION_SECURITY_ERROR_CODES.UNKNOWN_FIELD);
      }
      assertNoCrossTenantNestedReferences(body.request, ctx.tenantId);

      const result = evaluateVehicleUnloadReturn({
        ...(body.request as unknown as Parameters<typeof evaluateVehicleUnloadReturn>[0]),
        principal: ctx.principal,
        tenantContext: ctx.tenantContext,
        targetTenantId: ctx.tenantId,
        warehouseAccessGrant: grant,
      });
      sendSuccess(req, res, result, result.ok ? 200 : 422);
    },
    { requiredPermission: TRANSFER_PERMISSIONS.RECEIVE, allowAiAdvisory: false },
  );

  register(
    'post',
    '/vehicles/reconcile',
    'vehicles.reconcile',
    async (req, res, ctx) => {
      assertAllowedQueryParams(req, []);
      const body = assertSafeBodyObject(req);
      assertAllowedKeys(body, ['warehouseId', 'items']);
      const whId = assertSafeIdentifier(body.warehouseId, 'warehouseId');
      await resolveAndCheckWarehouses(req, ctx, [whId], CUSTODY_PERMISSIONS.READ);
      if (!Array.isArray(body.items)) {
        throw new DistributionApiError(400, ApiErrorCode.BadRequest, 'Field "items" must be an array.', DISTRIBUTION_SECURITY_ERROR_CODES.UNKNOWN_FIELD);
      }
      for (const item of body.items) {
        if (isPlainObject(item)) {
          for (const qk of [
            'originalHandoverQty',
            'deliveryConfirmedQty',
            'customerReturnedQty',
            'remainingVehicleUnreturnedQty',
            'undeliveredReturnedGoodQty',
            'damagedQty',
            'quarantinedQty',
            'rejectedQty',
            'unresolvedDiscrepancyQty',
            'excessObservedQty',
          ]) {
            if (hasOwn(item, qk)) {
              assertValidQuantityString(item[qk], qk);
            }
          }
        }
      }
      const result = reconcileVehicleStockLifecycle(
        body.items as unknown as Parameters<typeof reconcileVehicleStockLifecycle>[0],
      );
      sendSuccess(req, res, result, result.ok ? 200 : 422);
    },
    { requiredPermission: CUSTODY_PERMISSIONS.READ, allowAiAdvisory: true },
  );

  register(
    'post',
    '/vehicles/offline/revalidate',
    'vehicles.offline.revalidate',
    async (req, res, ctx) => {
      assertAllowedQueryParams(req, []);
      const body = assertSafeBodyObject(req, { allowNestedTenantId: true });
      assertAllowedKeys(body, ['warehouseId', 'request']);
      const whId = assertSafeIdentifier(body.warehouseId, 'warehouseId');
      const grant = await resolveAndCheckWarehouses(req, ctx, [whId], CUSTODY_PERMISSIONS.READ);
      if (!isPlainObject(body.request)) {
        throw new DistributionApiError(400, ApiErrorCode.BadRequest, 'Field "request" must be a plain object.', DISTRIBUTION_SECURITY_ERROR_CODES.UNKNOWN_FIELD);
      }
      assertNoCrossTenantNestedReferences(body.request, ctx.tenantId);

      const result = revalidateOfflineVehicleOperation({
        ...(body.request as unknown as Parameters<typeof revalidateOfflineVehicleOperation>[0]),
        principal: ctx.principal,
        tenantContext: ctx.tenantContext,
        targetTenantId: ctx.tenantId,
        warehouseAccessGrant: grant,
      });

      audit(req, ctx, {
        operationType: 'vehicles.offline.revalidate',
        route: '/vehicles/offline/revalidate',
        authorizationResult: result.ok ? 'allowed' : 'denied',
        outcome: result.outcome,
        resourceRefs: [whId],
        isAdvisoryOperation: true,
      });

      const statusCode =
        result.ok
          ? 200
          : result.outcome === 'denied'
            ? 403
            : 409;
      sendSuccess(req, res, result, statusCode);
    },
    { requiredPermission: CUSTODY_PERMISSIONS.READ, allowAiAdvisory: true },
  );

  register(
    'get',
    '/vehicles/:vehicleRefId/custody',
    'vehicles.custody.read',
    async (req, res, ctx) => {
      assertAllowedQueryParams(req, ['warehouseId']);
      const vehicleRefId = assertSafeIdentifier(req.params.vehicleRefId, 'vehicleRefId');
      const whId = req.query.warehouseId ? assertSafeIdentifier(req.query.warehouseId, 'warehouseId') : null;
      await resolveAndCheckWarehouses(req, ctx, whId ? [whId] : [], CUSTODY_PERMISSIONS.READ);
      sendError(
        req,
        res,
        501,
        ApiErrorCode.NotImplemented,
        'Authoritative persistent vehicle-custody store is not configured.',
        {
          reasonCode: DISTRIBUTION_SECURITY_ERROR_CODES.AUTHORITATIVE_SOURCE_UNAVAILABLE,
          vehicleRefId,
        },
      );
    },
    { requiredPermission: CUSTODY_PERMISSIONS.READ, allowAiAdvisory: true },
  );

  // =========================================================================
  // F. Read-Only Management Diagnostics (Zero Fabricated Data)
  // =========================================================================

  register(
    'post',
    '/diagnostics/reconcile',
    'diagnostics.reconcile',
    async (req, res, ctx) => {
      assertAllowedQueryParams(req, []);
      const body = assertSafeBodyObject(req, { allowNestedTenantId: true });
      assertAllowedKeys(body, ['warehouseIds', 'input']);
      const whIds = Array.isArray(body.warehouseIds)
        ? body.warehouseIds.map((w) => assertSafeIdentifier(w, 'warehouseIds[]'))
        : [];
      await resolveAndCheckWarehouses(req, ctx, whIds, INVENTORY_PERMISSIONS.READ);
      assertNoCrossTenantNestedReferences(body.input, ctx.tenantId);

      const report = reconcileP373DomainState(body.input);
      sendSuccess(req, res, { ...report, isAdvisoryOnly: true });
    },
    { requiredPermission: INVENTORY_PERMISSIONS.READ, allowAiAdvisory: true },
  );

  register(
    'get',
    '/diagnostics/:domain',
    'diagnostics.read',
    async (req, res, ctx) => {
      assertAllowedQueryParams(req, ['warehouseId', 'limit', 'cursor']);
      const domain = assertSafeIdentifier(req.params.domain, 'domain');
      if (!DIAGNOSTIC_DOMAINS.has(domain)) {
        throw new DistributionApiError(
          400,
          ApiErrorCode.BadRequest,
          `Unsupported diagnostics domain "${domain}".`,
          DISTRIBUTION_SECURITY_ERROR_CODES.UNKNOWN_FIELD,
          { field: 'domain' },
        );
      }
      const pagination = parseBoundedPagination(req);
      const whId = req.query.warehouseId ? assertSafeIdentifier(req.query.warehouseId, 'warehouseId') : null;
      await resolveAndCheckWarehouses(req, ctx, whId ? [whId] : [], INVENTORY_PERMISSIONS.READ);
      sendError(
        req,
        res,
        501,
        ApiErrorCode.NotImplemented,
        `Authoritative persistent diagnostics source for "${domain}" is not configured.`,
        {
          reasonCode: DISTRIBUTION_SECURITY_ERROR_CODES.AUTHORITATIVE_SOURCE_UNAVAILABLE,
          domain,
          limit: pagination.limit,
        },
      );
    },
    { requiredPermission: INVENTORY_PERMISSIONS.READ, allowAiAdvisory: true },
  );

  // =========================================================================
  // G. Permanently Blocked Mutation Routes (P3.7.5 Blockers Open — ALWAYS 403)
  // =========================================================================

  registerBlockedMutation('/transfers/execute', 'transfers.execute', TRANSFER_PERMISSIONS.DISPATCH);
  registerBlockedMutation('/receiving/post', 'receiving.post', TRANSFER_PERMISSIONS.RECEIVE);
  registerBlockedMutation('/inventory/post', 'inventory.post', INVENTORY_PERMISSIONS.WRITE);
  registerBlockedMutation('/reservations/commit', 'reservations.commit', INVENTORY_PERMISSIONS.WRITE);
  registerBlockedMutation('/vehicles/handover/commit', 'vehicles.handover.commit', CUSTODY_PERMISSIONS.HANDOVER);
  registerBlockedMutation('/vehicles/unload/post', 'vehicles.unload.post', TRANSFER_PERMISSIONS.RECEIVE);
  registerBlockedMutation('/returns/post', 'returns.post', TRANSFER_PERMISSIONS.RECEIVE);
  registerBlockedMutation('/quarantine/release', 'quarantine.release', CUSTODY_PERMISSIONS.QUARANTINE);
  registerBlockedMutation('/custody/confirm-physical', 'custody.confirm_physical', CUSTODY_PERMISSIONS.HANDOVER);

  return router;
}
