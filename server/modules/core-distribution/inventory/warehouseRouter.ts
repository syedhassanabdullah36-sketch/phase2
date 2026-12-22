/**
 * Tenant-Scoped Warehouse API Router (P3.6.7).
 *
 * Mounted at `/api/warehouses` (consistent with `/api/catalogue` and `/api/inventory`).
 *
 * Exposed endpoints (minimum justified scope):
 * A. Warehouse Registry
 *    - POST /                           Create warehouse (Idempotency-Key required; WAREHOUSE_PERMISSIONS.CREATE; non-AI)
 *    - GET  /                           List accessible warehouses (WAREHOUSE_PERMISSIONS.READ + trusted warehouse access)
 *    - GET  /:warehouseId               Retrieve accessible warehouse (WAREHOUSE_PERMISSIONS.READ + trusted warehouse access)
 *
 * B. Warehouse Inventory Reads (strictly read-only)
 *    - GET  /:warehouseId/inventory/positions?productId=...
 *                                       Warehouse-scoped stock projections with explicit freshness, completeness,
 *                                       and `availabilityTrusted` flag (never converts missing/stale to zero stock)
 *
 * C. Planning Preview (strictly read-only, non-persistent)
 *    - GET  /:warehouseId/inventory/availability/:productId
 *    - POST /:warehouseId/inventory/fefo/plan
 *    - POST /:warehouseId/inventory/reservations/plan
 *
 * Explicitly NOT exposed (fail closed via API 404 handler):
 * - Warehouse deactivation / reactivation
 * - Warehouse deletion
 * - Stock posting / adjustment / opening stock / reversal (also blocked by WAREHOUSE_POSTING_DISABLED in P3.3)
 * - Reservation creation / activation / consumption / release / cancellation
 * - Inter-warehouse transfers
 * - Van inventory operations
 *
 * SECURITY & AUTHORIZATION BOUNDARIES:
 * - Fails closed with 401 UNAUTHORIZED unless a verified `resolvePrincipal` is wired.
 * - Tenant identity is derived exclusively from the verified `AuthPrincipal` — NEVER from
 *   client-supplied body/query `tenantId` or unverified `x-tenant-id` headers.
 * - Rejects `?tenantId=` (400), body `tenantId` (403), and mismatched raw `x-tenant-id` (403).
 * - Reuses existing `evaluateGovernanceGuard` (`src/shared/security.ts`) for tenant isolation,
 *   AI mutation denial, and existing `PermissionCode` checks. Does NOT duplicate RBAC or invent
 *   role-to-permission mappings.
 * - Because `AuthPrincipal` cannot yet express per-warehouse access grants (MW-GAP-10),
 *   warehouse-scoped read/planning routes require a trusted server-side `resolveWarehouseAccess`
 *   callback and FAIL CLOSED with 403 FORBIDDEN when unavailable.
 * - Non-disclosing 404 responses prevent enumeration across nonexistent, cross-tenant, and
 *   unauthorized same-tenant warehouses once the caller passes tenant-level auth & RBAC.
 * - `POST /` rejects silent initial-status defaults: if `initialWarehouseStatus` is not
 *   explicitly configured on the server, creation fails closed with 501 NOT_IMPLEMENTED.
 * - Default in-memory stores and idempotency cache are strictly NON-PRODUCTION.
 */

import crypto from 'node:crypto';
import { Router, type NextFunction, type Request, type Response } from 'express';
import { ApiErrorCode, type ApiSuccess } from '../../../../src/shared/api.ts';
import {
  ExpiryBoundaryPolicy,
  validateBatchIdentifierStrict,
  type BatchId,
} from '../../../../src/shared/batchInventory.ts';
import { validateIdentifier, type ProductId } from '../../../../src/shared/catalogue.ts';
import type { UnitId } from '../../../../src/shared/catalogueTaxonomy.ts';
import { HTTP_HEADERS } from '../../../../src/shared/constants.ts';
import {
  INVENTORY_PERMISSIONS,
  resolveMovementWarehouseAttribution,
  type StockMovementId,
} from '../../../../src/shared/inventory.ts';
import {
  evaluateGovernanceGuard,
  type AuthPrincipal,
  type PermissionCode,
  type TenantId,
} from '../../../../src/shared/security.ts';
import {
  asWarehouseId,
  validateCreateWarehouseRequestDto,
  validateWarehouseId,
  validateWarehouseLifecycleStatus,
  WAREHOUSE_PERMISSIONS,
  WarehouseErrorCode,
  type WarehouseId,
  type WarehouseLifecycleStatus,
  type WarehouseRecord,
} from '../../../../src/shared/warehouse.ts';
import {
  buildApiMeta,
  requireIdempotencyKey,
  sendError,
  sendSuccess,
} from '../../../middleware/requestContext.ts';
import type {
  InMemoryIdempotencyStore,
  PrincipalResolver,
} from '../catalogue/router.ts';
import type { FefoAllocationPolicy } from './fefoAllocation.ts';
import type { StockLedgerRepository } from './repository.ts';
import type {
  WarehouseAvailabilityPlanningService,
  WarehousePlanningBlockedResult,
} from './warehouseAvailabilityPlanning.ts';
import {
  evaluateWarehousePositionFreshness,
  type InMemoryWarehouseStockProjectionStore,
  type ProjectedWarehousePositionRecord,
  type WarehousePositionFreshnessResult,
  type WarehousePositionFreshnessStatus,
  type WarehouseReconciliationDiscrepancy,
  type WarehouseStockProjectionService,
} from './warehouseProjection.ts';
import type { WarehouseRegistryService } from './warehouseRegistryService.ts';
import type { WarehouseRepository } from './warehouseRepository.ts';

/**
 * Trusted server-side warehouse-access resolver bridging MW-GAP-10 without
 * duplicating RBAC or inventing role-to-permission mappings.
 *
 * Returns the explicit list of `WarehouseId`s the verified principal is allowed
 * to access within `targetTenantId`, or `null` when warehouse authorization data
 * is unavailable (fails closed with 403 FORBIDDEN).
 *
 * NEVER derive this list from client-supplied headers, query params, or bodies.
 */
export type WarehouseAccessResolver = (
  req: Request,
  principal: AuthPrincipal,
  targetTenantId: TenantId,
) => readonly WarehouseId[] | null | Promise<readonly WarehouseId[] | null>;

export interface WarehouseRouterOptions {
  readonly registryService: WarehouseRegistryService;
  readonly warehouseRepository?: WarehouseRepository;
  readonly projectionStore?: InMemoryWarehouseStockProjectionStore;
  readonly projectionService?: WarehouseStockProjectionService;
  readonly ledgerRepository?: StockLedgerRepository;
  readonly availabilityPlanningService?: WarehouseAvailabilityPlanningService;
  /**
   * Authoritative principal resolver backed by verified auth middleware.
   * Defaults to fail-closed (returns null -> 401 UNAUTHORIZED).
   */
  readonly resolvePrincipal?: PrincipalResolver;
  /**
   * Trusted server-side warehouse access resolver.
   * Defaults to fail-closed (returns null -> 403 FORBIDDEN on warehouse-scoped reads/planning).
   */
  readonly resolveWarehouseAccess?: WarehouseAccessResolver;
  /**
   * Explicit server-configured initial lifecycle status for POST /api/warehouses.
   * No silent default is invented here (matching P3.6.3 policy boundary).
   */
  readonly initialWarehouseStatus?: WarehouseLifecycleStatus;
  /** Non-production idempotency cache reused from catalogue router conventions. */
  readonly idempotencyStore?: InMemoryIdempotencyStore;
  /** Optional clock override for deterministic tests. */
  readonly clock?: () => string;
}

interface AuthorizedWarehouseContext {
  readonly principal: AuthPrincipal;
  readonly targetTenantId: TenantId;
  readonly correlationId: string;
}

interface WarehouseApiError extends Error {
  readonly statusCode: number;
  readonly apiCode: ApiErrorCode;
  readonly details?: Record<string, string | number | boolean | null>;
}

const NOT_FOUND_MESSAGE = 'Warehouse not found or inaccessible.';

function makeHttpError(
  statusCode: number,
  apiCode: ApiErrorCode,
  message: string,
  details?: Record<string, string | number | boolean | null>,
): WarehouseApiError {
  const err = new Error(message) as WarehouseApiError & {
    statusCode: number;
    apiCode: ApiErrorCode;
    details?: Record<string, string | number | boolean | null>;
  };
  err.name = 'WarehouseApiError';
  err.statusCode = statusCode;
  err.apiCode = apiCode;
  err.details = details;
  return err;
}

function isPlainObject(raw: unknown): raw is Record<string, unknown> {
  return (
    raw !== null &&
    typeof raw === 'object' &&
    !Array.isArray(raw) &&
    (Object.getPrototypeOf(raw) === Object.prototype || Object.getPrototypeOf(raw) === null)
  );
}

function canonicalizeForHash(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonicalizeForHash);
  }
  if (value !== null && typeof value === 'object') {
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      sorted[key] = canonicalizeForHash((value as Record<string, unknown>)[key]);
    }
    return sorted;
  }
  return value;
}

function hashCanonicalJson(value: unknown): string {
  return crypto
    .createHash('sha256')
    .update(JSON.stringify(canonicalizeForHash(value ?? null)))
    .digest('hex');
}

function assertAllowedQueryParams(req: Request, allowed: readonly string[]): void {
  const allowSet = new Set(allowed);
  for (const key of Object.keys(req.query)) {
    if (key === 'tenantId') {
      throw makeHttpError(
        400,
        ApiErrorCode.BadRequest,
        'Query parameter "tenantId" is not permitted; tenant scope is derived exclusively from verified authentication context.',
        { warehouseCode: 'TENANT_QUERY_FORBIDDEN' },
      );
    }
    if (!allowSet.has(key)) {
      throw makeHttpError(
        400,
        ApiErrorCode.BadRequest,
        `Unsupported query parameter "${key}".`,
        { warehouseCode: WarehouseErrorCode.UnknownField, field: key },
      );
    }
  }
}

function readSingleQueryParam(req: Request, name: string): string | undefined {
  const raw = req.query[name];
  if (raw === undefined) return undefined;
  if (typeof raw !== 'string') {
    throw makeHttpError(
      400,
      ApiErrorCode.BadRequest,
      `Query parameter "${name}" must be a single string value.`,
      { warehouseCode: WarehouseErrorCode.ValidationError, field: name },
    );
  }
  return raw;
}

function assertPlainJsonBody(raw: unknown): Record<string, unknown> {
  if (!isPlainObject(raw)) {
    throw makeHttpError(400, ApiErrorCode.BadRequest, 'Request body must be a JSON object.', {
      warehouseCode: WarehouseErrorCode.ValidationError,
    });
  }
  if ('tenantId' in raw) {
    throw makeHttpError(
      403,
      ApiErrorCode.Forbidden,
      'Client-supplied "tenantId" in request body is forbidden; tenant identity is derived exclusively from verified authentication context.',
      { warehouseCode: 'TENANT_MISMATCH' },
    );
  }
  return raw;
}

function assertAllowedBodyKeys(
  obj: Record<string, unknown>,
  allowed: readonly string[],
  label: string,
): void {
  const allowSet = new Set(allowed);
  for (const key of Object.keys(obj)) {
    if (key === 'tenantId') {
      throw makeHttpError(
        403,
        ApiErrorCode.Forbidden,
        'Client-supplied "tenantId" in request body is forbidden; tenant identity is derived exclusively from verified authentication context.',
        { warehouseCode: 'TENANT_MISMATCH' },
      );
    }
    if (!allowSet.has(key)) {
      const isUntrustedEvidence = /reserv|fresh|sequence|completeness|basis|balance|available|permission|allowed/i.test(
        key,
      );
      throw makeHttpError(
        400,
        ApiErrorCode.BadRequest,
        isUntrustedEvidence
          ? `Caller-supplied "${key}" in ${label} is forbidden; availability, freshness, authorization, and reservations are derived strictly from authoritative server sources.`
          : `Unsupported field "${key}" in ${label}.`,
        {
          warehouseCode: isUntrustedEvidence
            ? 'UNTRUSTED_CALLER_EVIDENCE_REJECTED'
            : WarehouseErrorCode.UnknownField,
          field: key,
        },
      );
    }
  }
}

function requireStrictStringField(obj: Record<string, unknown>, field: string, label: string): string {
  const val = obj[field];
  if (typeof val !== 'string' || val.trim().length === 0) {
    throw makeHttpError(
      400,
      ApiErrorCode.BadRequest,
      `${label}.${field} must be a non-empty string.`,
      { warehouseCode: WarehouseErrorCode.ValidationError, field },
    );
  }
  return val;
}

function parseOptionalBusinessTime(
  raw: unknown,
): { readonly instantIso: string; readonly timezone: string } | undefined {
  if (raw === undefined) return undefined;
  if (!isPlainObject(raw)) {
    throw makeHttpError(400, ApiErrorCode.BadRequest, 'businessTime must be a JSON object.', {
      warehouseCode: WarehouseErrorCode.ValidationError,
    });
  }
  assertAllowedBodyKeys(raw, ['instantIso', 'timezone'], 'businessTime');
  return {
    instantIso: requireStrictStringField(raw, 'instantIso', 'businessTime'),
    timezone: requireStrictStringField(raw, 'timezone', 'businessTime'),
  };
}

function parseFefoPolicy(raw: unknown): FefoAllocationPolicy {
  if (!isPlainObject(raw)) {
    throw makeHttpError(400, ApiErrorCode.BadRequest, 'policy must be a JSON object.', {
      warehouseCode: WarehouseErrorCode.ValidationError,
    });
  }
  assertAllowedBodyKeys(raw, ['expiryBoundaryPolicy', 'expiryTrackingRequired'], 'policy');
  const boundary = raw.expiryBoundaryPolicy;
  if (
    boundary !== ExpiryBoundaryPolicy.OnOrAfter &&
    boundary !== ExpiryBoundaryPolicy.After
  ) {
    throw makeHttpError(
      400,
      ApiErrorCode.BadRequest,
      `policy.expiryBoundaryPolicy must be "${ExpiryBoundaryPolicy.OnOrAfter}" or "${ExpiryBoundaryPolicy.After}".`,
      { warehouseCode: WarehouseErrorCode.ValidationError, field: 'expiryBoundaryPolicy' },
    );
  }
  if (typeof raw.expiryTrackingRequired !== 'boolean') {
    throw makeHttpError(
      400,
      ApiErrorCode.BadRequest,
      'policy.expiryTrackingRequired must be an explicit boolean.',
      { warehouseCode: WarehouseErrorCode.ValidationError, field: 'expiryTrackingRequired' },
    );
  }
  return {
    expiryBoundaryPolicy: boundary,
    expiryTrackingRequired: raw.expiryTrackingRequired,
  };
}

function parseWarehouseIdParam(req: Request): WarehouseId {
  const res = validateWarehouseId(req.params.warehouseId, 'warehouseId');
  if (!res.valid) {
    throw makeHttpError(400, ApiErrorCode.BadRequest, res.message, {
      warehouseCode: res.code,
      field: 'warehouseId',
    });
  }
  return res.value;
}

function parseProductIdStrict(raw: unknown): ProductId {
  const res = validateBatchIdentifierStrict(raw, 'productId');
  if (!res.valid) {
    throw makeHttpError(400, ApiErrorCode.BadRequest, res.message, {
      warehouseCode: WarehouseErrorCode.ValidationError,
      field: 'productId',
    });
  }
  return res.value as ProductId;
}

function parsePositiveSeq(raw: string | null | undefined): bigint | null {
  if (typeof raw !== 'string' || !/^\d+$/.test(raw)) return null;
  const v = BigInt(raw);
  return v > 0n ? v : null;
}

function handleWarehouseApiError(
  req: Request,
  res: Response,
  err: unknown,
  next: NextFunction,
): void {
  if (err && typeof err === 'object' && 'statusCode' in err && 'apiCode' in err) {
    const apiErr = err as WarehouseApiError;
    sendError(req, res, apiErr.statusCode, apiErr.apiCode, apiErr.message, apiErr.details);
    return;
  }
  next(err);
}

function sendBlockedPlanningResult(
  req: Request,
  res: Response,
  blocked: WarehousePlanningBlockedResult,
): void {
  let statusCode = 409;
  let apiCode = ApiErrorCode.Conflict;
  let message = blocked.issues[0]?.message ?? 'Warehouse planning request was blocked.';

  switch (blocked.status) {
    case 'unauthorized':
      statusCode = 403;
      apiCode = ApiErrorCode.Forbidden;
      break;
    case 'invalid_input':
      statusCode = 400;
      apiCode = ApiErrorCode.BadRequest;
      break;
    case 'warehouse_not_found':
      // Non-disclosing message matching direct registry lookup.
      statusCode = 404;
      apiCode = ApiErrorCode.NotFound;
      message = NOT_FOUND_MESSAGE;
      break;
    case 'incomplete_projection':
    case 'stale_projection':
    case 'unresolved_reservations':
    case 'missing_batch_record':
    case 'policy_blocked':
      statusCode = 409;
      apiCode = ApiErrorCode.Conflict;
      break;
  }

  sendError(req, res, statusCode, apiCode, message, {
    planningStatus: blocked.status,
    issueCodes: blocked.issues.map((i) => i.code).join(','),
    isReadOnly: true,
    executionAuthorized: false,
    mutatedState: false,
    ...(blocked.warehouseId ? { warehouseId: blocked.warehouseId } : {}),
    ...(blocked.productId ? { productId: blocked.productId } : {}),
  });
}

interface WarehousePositionWithTrust {
  readonly positionKey: string;
  readonly identity: ProjectedWarehousePositionRecord['identity'];
  readonly baseUnitId: UnitId;
  readonly availableQty: string;
  readonly unavailableQty: string;
  readonly onHandQty: string;
  readonly lastProcessedMovementId: StockMovementId | null;
  readonly lastProcessedSequence: string | null;
  readonly processedMovementCount: number;
  readonly freshness: WarehousePositionFreshnessResult;
  readonly isTrusted: boolean;
}

export function createWarehouseRouter(options: WarehouseRouterOptions): Router {
  const router = Router();
  const {
    registryService,
    warehouseRepository,
    projectionStore,
    projectionService,
    ledgerRepository,
    availabilityPlanningService,
    idempotencyStore,
    initialWarehouseStatus,
  } = options;
  const resolvePrincipal: PrincipalResolver = options.resolvePrincipal ?? (() => null);
  const resolveWarehouseAccess: WarehouseAccessResolver =
    options.resolveWarehouseAccess ?? (() => null);
  const clock = options.clock ?? (() => new Date().toISOString());

  async function resolveAuthorizedContext(
    req: Request,
    res: Response,
    requiredPermission: PermissionCode,
    isStateMutating: boolean,
  ): Promise<AuthorizedWarehouseContext | null> {
    const principal = await resolvePrincipal(req);
    if (!principal) {
      sendError(
        req,
        res,
        401,
        ApiErrorCode.Unauthorized,
        'Verified authentication principal is required; production auth middleware is not yet configured.',
      );
      return null;
    }

    let principalActorId: string;
    let principalTenantId: string;
    try {
      principalActorId = validateIdentifier(principal.actorId, 'principal.actorId');
      principalTenantId = validateIdentifier(principal.tenantId, 'principal.tenantId');
    } catch {
      sendError(
        req,
        res,
        401,
        ApiErrorCode.Unauthorized,
        'Authentication principal context is malformed.',
      );
      return null;
    }

    // Fail closed on ANY raw x-tenant-id header mismatch (including malformed tokens).
    const rawHeaderTenant = req.header(HTTP_HEADERS.TENANT_ID);
    if (rawHeaderTenant !== undefined && rawHeaderTenant.trim() !== principalTenantId) {
      sendError(
        req,
        res,
        403,
        ApiErrorCode.Forbidden,
        'Header tenant ID does not match authenticated principal tenant.',
        { warehouseCode: 'TENANT_MISMATCH' },
      );
      return null;
    }

    const verifiedPrincipal: AuthPrincipal = {
      ...principal,
      actorId: principalActorId,
      tenantId: principalTenantId,
    };

    const decision = evaluateGovernanceGuard({
      principal: verifiedPrincipal,
      targetTenantId: principalTenantId,
      requiredPermission,
      isStateMutating,
    });
    if (!decision.allowed) {
      sendError(req, res, 403, ApiErrorCode.Forbidden, decision.reason, {
        warehouseCode: 'AUTHORIZATION_DENIED',
      });
      return null;
    }

    const correlationId =
      req.distrovaContext?.correlationId ?? req.distrovaContext?.requestId ?? 'unknown';
    const requestId = req.distrovaContext?.requestId ?? correlationId;

    req.distrovaContext = {
      ...req.distrovaContext,
      requestId,
      correlationId,
      tenant: {
        tenantId: principalTenantId,
        isolationMode: 'strict_row_scoped',
        source: 'auth_token',
      },
    };

    return {
      principal: verifiedPrincipal,
      targetTenantId: principalTenantId,
      correlationId,
    };
  }

  /**
   * Resolve trusted server-side warehouse access grants for the authenticated principal.
   * Fails closed with 403 FORBIDDEN when unavailable or malformed (MW-GAP-10).
   */
  async function resolveAllowedWarehouseSet(
    req: Request,
    res: Response,
    ctx: AuthorizedWarehouseContext,
  ): Promise<ReadonlySet<WarehouseId> | null> {
    const rawList = await resolveWarehouseAccess(req, ctx.principal, ctx.targetTenantId);
    if (rawList === null || rawList === undefined) {
      sendError(
        req,
        res,
        403,
        ApiErrorCode.Forbidden,
        'Trusted server-side warehouse authorization scope is not configured.',
        { warehouseCode: 'WAREHOUSE_ACCESS_UNAVAILABLE' },
      );
      return null;
    }
    if (!Array.isArray(rawList)) {
      sendError(
        req,
        res,
        403,
        ApiErrorCode.Forbidden,
        'Server-side warehouse authorization scope is malformed.',
        { warehouseCode: 'WAREHOUSE_ACCESS_UNAVAILABLE' },
      );
      return null;
    }

    const allowed = new Set<WarehouseId>();
    for (const candidate of rawList) {
      const idRes = validateWarehouseId(candidate, 'allowedWarehouseId');
      if (!idRes.valid) {
        sendError(
          req,
          res,
          403,
          ApiErrorCode.Forbidden,
          'Server-side warehouse authorization scope contains an invalid identifier.',
          { warehouseCode: 'WAREHOUSE_ACCESS_UNAVAILABLE' },
        );
        return null;
      }
      allowed.add(idRes.value);
    }
    return allowed;
  }

  /**
   * Enforce warehouse-level access before querying any warehouse metadata or inventory.
   * Returns a non-disclosing 404 NOT_FOUND for unauthorized warehouses to prevent enumeration.
   */
  function ensureWarehouseAllowed(
    req: Request,
    res: Response,
    allowedSet: ReadonlySet<WarehouseId>,
    warehouseId: WarehouseId,
  ): boolean {
    if (!allowedSet.has(warehouseId)) {
      sendError(req, res, 404, ApiErrorCode.NotFound, NOT_FOUND_MESSAGE, {
        warehouseCode: 'WAREHOUSE_NOT_FOUND',
      });
      return false;
    }
    return true;
  }

  // =========================================================================
  // A. Warehouse Registry (Create / List / Retrieve only; no delete/lifecycle)
  // =========================================================================

  router.post('/', (req: Request, res: Response, next: NextFunction) => {
    void (async () => {
      try {
        // 1. Auth + tenant + WAREHOUSE_PERMISSIONS.CREATE + non-AI guard BEFORE idempotency check.
        const ctx = await resolveAuthorizedContext(req, res, WAREHOUSE_PERMISSIONS.CREATE, true);
        if (!ctx) return;

        assertAllowedQueryParams(req, []);

        // 2. Require fail-closed Idempotency-Key header.
        let keyOk = false;
        requireIdempotencyKey(req, res, () => {
          keyOk = true;
        });
        if (!keyOk) return;
        const idempotencyKey = req.distrovaContext!.idempotencyKey!;

        // 3. Reject body tenantId (403) and validate strictly against canonical P3.6.2 DTO.
        const body = assertPlainJsonBody(req.body);
        const dtoRes = validateCreateWarehouseRequestDto(body);
        if (!dtoRes.valid) {
          sendError(req, res, 400, ApiErrorCode.BadRequest, dtoRes.message, {
            warehouseCode: dtoRes.code,
            ...(dtoRes.details ?? {}),
          });
          return;
        }

        // 4. Do NOT silently invent an initial lifecycle default (per P3.6.3 policy boundary).
        if (initialWarehouseStatus === undefined) {
          sendError(
            req,
            res,
            501,
            ApiErrorCode.NotImplemented,
            'Initial warehouse lifecycle policy is not configured on the server.',
            { warehouseCode: 'INITIAL_WAREHOUSE_STATUS_UNCONFIGURED' },
          );
          return;
        }
        const statusCheck = validateWarehouseLifecycleStatus(
          initialWarehouseStatus,
          'initialWarehouseStatus',
        );
        if (!statusCheck.valid) {
          sendError(
            req,
            res,
            501,
            ApiErrorCode.NotImplemented,
            'Configured initial warehouse lifecycle status is invalid.',
            { warehouseCode: statusCheck.code },
          );
          return;
        }

        // 5. Replay-safe idempotency cache check scoped by tenantId.
        const scopedKey = JSON.stringify([ctx.targetTenantId, 'POST', '/api/warehouses', idempotencyKey]);
        const requestHash = hashCanonicalJson(dtoRes.value);
        if (idempotencyStore) {
          const cached = idempotencyStore.get(scopedKey);
          if (cached) {
            if (cached.requestHash !== requestHash) {
              sendError(
                req,
                res,
                409,
                ApiErrorCode.Conflict,
                'Idempotency-Key was already used with a different warehouse creation payload.',
                { warehouseCode: 'IDEMPOTENCY_CONFLICT' },
              );
              return;
            }
            const cachedData =
              cached.body.data && typeof cached.body.data === 'object'
                ? { ...(cached.body.data as Record<string, unknown>), replayed: true }
                : cached.body.data;
            res.status(200).json({
              ok: true,
              data: cachedData,
              meta: buildApiMeta(req),
            } satisfies ApiSuccess<unknown>);
            return;
          }
        }

        // 6. Execute authoritative registry creation with server-assigned ID & timestamp.
        const warehouseId = asWarehouseId(`wh-${crypto.randomUUID()}`);
        const occurredAt = clock();
        const created = await registryService.createWarehouse(
          { principal: ctx.principal, targetTenantId: ctx.targetTenantId },
          {
            warehouseId,
            dto: dtoRes.value,
            initialStatus: statusCheck.value,
            occurredAt,
          },
        );

        if (!created.ok) {
          const statusCode =
            created.status === 'unauthorized'
              ? 403
              : created.status === 'conflict'
                ? 409
                : created.status === 'not_found'
                  ? 404
                  : 400;
          const apiCode =
            statusCode === 403
              ? ApiErrorCode.Forbidden
              : statusCode === 409
                ? ApiErrorCode.Conflict
                : statusCode === 404
                  ? ApiErrorCode.NotFound
                  : ApiErrorCode.BadRequest;
          sendError(req, res, statusCode, apiCode, created.message, {
            warehouseCode: created.code,
          });
          return;
        }

        const responseData = { warehouse: created.warehouse, replayed: false };
        const envelope: ApiSuccess<typeof responseData> = {
          ok: true,
          data: responseData,
          meta: buildApiMeta(req),
        };
        if (idempotencyStore) {
          idempotencyStore.set(scopedKey, {
            requestHash,
            statusCode: 201,
            body: envelope,
          });
        }
        res.status(201).json(envelope);
      } catch (err) {
        handleWarehouseApiError(req, res, err, next);
      }
    })();
  });

  router.get('/', (req: Request, res: Response, next: NextFunction) => {
    void (async () => {
      try {
        const ctx = await resolveAuthorizedContext(req, res, WAREHOUSE_PERMISSIONS.READ, false);
        if (!ctx) return;
        assertAllowedQueryParams(req, []);

        const allowedSet = await resolveAllowedWarehouseSet(req, res, ctx);
        if (!allowedSet) return;

        const listed = await registryService.listWarehouses({
          principal: ctx.principal,
          targetTenantId: ctx.targetTenantId,
        });
        if (!listed.ok) {
          const statusCode = listed.status === 'unauthorized' ? 403 : 400;
          const apiCode = statusCode === 403 ? ApiErrorCode.Forbidden : ApiErrorCode.BadRequest;
          sendError(req, res, statusCode, apiCode, listed.message, {
            warehouseCode: listed.code,
          });
          return;
        }

        // Filter strictly to warehouses granted by trusted server-side access resolver.
        const accessible: readonly WarehouseRecord[] = listed.items.filter((w) =>
          allowedSet.has(w.identity.id),
        );
        sendSuccess(req, res, { items: accessible, total: accessible.length }, 200);
      } catch (err) {
        handleWarehouseApiError(req, res, err, next);
      }
    })();
  });

  router.get('/:warehouseId', (req: Request, res: Response, next: NextFunction) => {
    void (async () => {
      try {
        const ctx = await resolveAuthorizedContext(req, res, WAREHOUSE_PERMISSIONS.READ, false);
        if (!ctx) return;
        assertAllowedQueryParams(req, []);

        const allowedSet = await resolveAllowedWarehouseSet(req, res, ctx);
        if (!allowedSet) return;

        const warehouseId = parseWarehouseIdParam(req);
        if (!ensureWarehouseAllowed(req, res, allowedSet, warehouseId)) return;

        const result = await registryService.getWarehouse(
          { principal: ctx.principal, targetTenantId: ctx.targetTenantId },
          warehouseId,
        );
        if (!result.ok) {
          if (result.status === 'not_found') {
            sendError(req, res, 404, ApiErrorCode.NotFound, NOT_FOUND_MESSAGE, {
              warehouseCode: 'WAREHOUSE_NOT_FOUND',
            });
            return;
          }
          const statusCode = result.status === 'unauthorized' ? 403 : 400;
          const apiCode = statusCode === 403 ? ApiErrorCode.Forbidden : ApiErrorCode.BadRequest;
          sendError(req, res, statusCode, apiCode, result.message, {
            warehouseCode: result.code,
          });
          return;
        }

        sendSuccess(req, res, { warehouse: result.warehouse }, 200);
      } catch (err) {
        handleWarehouseApiError(req, res, err, next);
      }
    })();
  });

  // =========================================================================
  // B. Read-Only Warehouse Inventory Projections (with Freshness & Completeness)
  // =========================================================================

  router.get(
    '/:warehouseId/inventory/positions',
    (req: Request, res: Response, next: NextFunction) => {
      void (async () => {
        try {
          const ctx = await resolveAuthorizedContext(req, res, INVENTORY_PERMISSIONS.READ, false);
          if (!ctx) return;
          assertAllowedQueryParams(req, ['productId']);

          const allowedSet = await resolveAllowedWarehouseSet(req, res, ctx);
          if (!allowedSet) return;

          const warehouseId = parseWarehouseIdParam(req);
          if (!ensureWarehouseAllowed(req, res, allowedSet, warehouseId)) return;

          const productIdRaw = readSingleQueryParam(req, 'productId');
          const productId = parseProductIdStrict(productIdRaw);

          if (!warehouseRepository || !projectionStore || !projectionService || !ledgerRepository) {
            sendError(
              req,
              res,
              501,
              ApiErrorCode.NotImplemented,
              'Warehouse projection read services are not configured.',
            );
            return;
          }

          // Verify tenant-scoped warehouse ownership before reading inventory projections.
          const whRes = await warehouseRepository.getWarehouseById(ctx.targetTenantId, warehouseId);
          if (!whRes.ok) {
            sendError(req, res, 404, ApiErrorCode.NotFound, NOT_FOUND_MESSAGE, {
              warehouseCode: 'WAREHOUSE_NOT_FOUND',
            });
            return;
          }

          // Read-only reconciliation (NEVER mutates ledger or repairs projections).
          const recon = await projectionService.reconcileProductReadOnly(
            { principal: ctx.principal, targetTenantId: ctx.targetTenantId },
            productId,
          );

          // Partition strictly to requested warehouse without leaking other warehouses.
          const storedForWarehouse: ProjectedWarehousePositionRecord[] = [];
          let excludedLegacyPositionCount = 0;
          for (const pos of recon.storedPositions) {
            if (pos.identity.warehouseScope === 'legacy_unassigned') {
              excludedLegacyPositionCount += 1;
              continue;
            }
            if (pos.identity.position.warehouseId === warehouseId) {
              storedForWarehouse.push(pos);
            }
          }

          const derivedKeysForWarehouse = new Set<string>();
          for (const pos of recon.derivedPositions) {
            if (
              pos.identity.warehouseScope === 'attributed' &&
              pos.identity.position.warehouseId === warehouseId
            ) {
              derivedKeysForWarehouse.add(pos.positionKey);
            }
          }

          const storedKeysForWarehouse = new Set<string>(
            storedForWarehouse.map((p) => p.positionKey),
          );
          const relevantKeys = new Set<string>([
            ...storedKeysForWarehouse,
            ...derivedKeysForWarehouse,
          ]);

          let missingWarehousePositionCount = 0;
          for (const derivedKey of derivedKeysForWarehouse) {
            if (!storedKeysForWarehouse.has(derivedKey)) {
              missingWarehousePositionCount += 1;
            }
          }

          // Derive authoritative max sequence per position inside THIS warehouse strictly from P3.3 ledger.
          const movements = await ledgerRepository.getPostedMovementsByProduct(
            ctx.targetTenantId,
            productId,
          );
          const batchMaxSeq = new Map<BatchId, bigint>();
          let nonBatchMaxSeq: bigint | null = null;
          for (const mv of movements) {
            const seq = parsePositiveSeq(mv.sequence);
            if (seq === null) continue;
            const attr = resolveMovementWarehouseAttribution(mv);
            if (attr.mode !== 'attributed' || attr.warehouseRef.warehouseId !== warehouseId) {
              continue;
            }
            const legs = await ledgerRepository.getBatchLegsByMovementId(ctx.targetTenantId, mv.id);
            if (legs.length === 0) {
              if (nonBatchMaxSeq === null || seq > nonBatchMaxSeq) {
                nonBatchMaxSeq = seq;
              }
              continue;
            }
            for (const leg of legs) {
              const cur = batchMaxSeq.get(leg.batchId);
              if (cur === undefined || seq > cur) {
                batchMaxSeq.set(leg.batchId, seq);
              }
            }
          }

          // Scope exposed discrepancies so other warehouses' positionKeys are never leaked.
          const scopedDiscrepancies: WarehouseReconciliationDiscrepancy[] =
            recon.discrepancies.filter(
              (d) => d.positionKey === null || relevantKeys.has(d.positionKey),
            );
          const discrepancyKeys = new Set<string>(
            scopedDiscrepancies
              .map((d) => d.positionKey)
              .filter((k): k is string => k !== null),
          );
          const hasProductLevelDiscrepancy = scopedDiscrepancies.some(
            (d) => d.positionKey === null,
          );

          const positionViews: WarehousePositionWithTrust[] = storedForWarehouse.map((pos) => {
            const p = pos.identity;
            const authSeq =
              p.warehouseScope === 'attributed' && p.position.trackingMode === 'batch_tracked'
                ? (batchMaxSeq.get(p.position.batchId)?.toString() ?? null)
                : (nonBatchMaxSeq?.toString() ?? null);
            const freshness = evaluateWarehousePositionFreshness(
              pos.positionKey,
              pos,
              authSeq,
            );
            const isTrusted =
              freshness.status === 'fresh' &&
              !discrepancyKeys.has(pos.positionKey) &&
              !hasProductLevelDiscrepancy &&
              recon.completeness.isComplete;

            return Object.freeze({
              positionKey: pos.positionKey,
              identity: pos.identity,
              baseUnitId: pos.baseUnitId,
              availableQty: pos.availableQty,
              unavailableQty: pos.unavailableQty,
              onHandQty: pos.onHandQty,
              lastProcessedMovementId: pos.lastProcessedMovementId,
              lastProcessedSequence: pos.lastProcessedSequence,
              processedMovementCount: pos.processedMovementCount,
              freshness,
              isTrusted,
            });
          });

          // Determine aggregate freshness status without ever representing missing/stale as trusted.
          let freshnessStatus: WarehousePositionFreshnessStatus | 'mixed';
          if (positionViews.length === 0 || missingWarehousePositionCount > 0) {
            freshnessStatus = 'missing_projection';
          } else {
            const statuses = new Set<WarehousePositionFreshnessStatus>(
              positionViews.map((p) => p.freshness.status),
            );
            if (statuses.size === 1) {
              freshnessStatus = [...statuses][0];
            } else {
              freshnessStatus = 'mixed';
            }
          }

          const availabilityTrusted =
            positionViews.length > 0 &&
            missingWarehousePositionCount === 0 &&
            recon.completeness.isComplete &&
            scopedDiscrepancies.length === 0 &&
            positionViews.every((p) => p.isTrusted);

          const trustReason = availabilityTrusted
            ? null
            : positionViews.length === 0
              ? 'No attributed projection exists for this product in the requested warehouse; missing projection never implies zero stock.'
              : missingWarehousePositionCount > 0
                ? `${missingWarehousePositionCount} attributed warehouse position(s) are missing projections.`
                : freshnessStatus !== 'fresh'
                  ? `Warehouse projection freshness is "${freshnessStatus}"; data cannot be treated as trusted availability.`
                  : !recon.completeness.isComplete
                    ? (recon.completeness.reason ??
                      'Product projection completeness could not be verified.')
                    : `${scopedDiscrepancies.length} reconciliation discrepancy(ies) detected; data cannot be treated as trusted availability.`;

          sendSuccess(
            req,
            res,
            {
              isReadOnly: true,
              mutatedState: false,
              tenantId: ctx.targetTenantId,
              warehouseId,
              productId,
              hasProjectedPositions: positionViews.length > 0,
              availabilityTrusted,
              trustReason,
              freshnessStatus,
              completeness: {
                status:
                  missingWarehousePositionCount > 0
                    ? 'incomplete_missing_projection'
                    : recon.completeness.status,
                isComplete:
                  missingWarehousePositionCount === 0 && recon.completeness.isComplete,
                missingWarehousePositionCount,
                missingProductPositionCount: recon.completeness.missingPositionKeys.length,
                sequenceGapCount: recon.completeness.sequenceGaps.length,
                unprocessedMovementCount: recon.completeness.unprocessedMovementIds.length,
                reason: recon.completeness.reason,
              },
              excludedLegacyPositionCount,
              discrepancyCount: scopedDiscrepancies.length,
              discrepancies: scopedDiscrepancies,
              positions: positionViews,
            },
            200,
          );
        } catch (err) {
          handleWarehouseApiError(req, res, err, next);
        }
      })();
    },
  );

  // =========================================================================
  // C. Read-Only Warehouse Availability & Planning Preview
  //    (Explicit warehouseId required; non-persistent; deterministic)
  // =========================================================================

  router.get(
    '/:warehouseId/inventory/availability/:productId',
    (req: Request, res: Response, next: NextFunction) => {
      void (async () => {
        try {
          const ctx = await resolveAuthorizedContext(req, res, INVENTORY_PERMISSIONS.READ, false);
          if (!ctx) return;
          assertAllowedQueryParams(req, []);

          const allowedSet = await resolveAllowedWarehouseSet(req, res, ctx);
          if (!allowedSet) return;

          const warehouseId = parseWarehouseIdParam(req);
          if (!ensureWarehouseAllowed(req, res, allowedSet, warehouseId)) return;

          const productId = parseProductIdStrict(req.params.productId);

          if (!availabilityPlanningService) {
            sendError(
              req,
              res,
              501,
              ApiErrorCode.NotImplemented,
              'Warehouse availability planning service is not configured.',
            );
            return;
          }

          const result = await availabilityPlanningService.getWarehouseAvailability(
            { principal: ctx.principal, targetTenantId: ctx.targetTenantId },
            { warehouseId, productId },
          );
          if (!result.ok) {
            sendBlockedPlanningResult(req, res, result);
            return;
          }

          sendSuccess(req, res, result, 200);
        } catch (err) {
          handleWarehouseApiError(req, res, err, next);
        }
      })();
    },
  );

  router.post(
    '/:warehouseId/inventory/fefo/plan',
    (req: Request, res: Response, next: NextFunction) => {
      void (async () => {
        try {
          const ctx = await resolveAuthorizedContext(req, res, INVENTORY_PERMISSIONS.READ, false);
          if (!ctx) return;
          assertAllowedQueryParams(req, []);

          const allowedSet = await resolveAllowedWarehouseSet(req, res, ctx);
          if (!allowedSet) return;

          const warehouseId = parseWarehouseIdParam(req);
          if (!ensureWarehouseAllowed(req, res, allowedSet, warehouseId)) return;

          if (!availabilityPlanningService) {
            sendError(
              req,
              res,
              501,
              ApiErrorCode.NotImplemented,
              'Warehouse availability planning service is not configured.',
            );
            return;
          }

          const body = assertPlainJsonBody(req.body);
          assertAllowedBodyKeys(
            body,
            [
              'productId',
              'baseUnitId',
              'requestedQuantity',
              'businessDate',
              'businessTime',
              'policy',
              'deductActiveReservations',
            ],
            'body',
          );

          const productId = parseProductIdStrict(body.productId);
          const requestedQuantity = requireStrictStringField(body, 'requestedQuantity', 'body');
          const baseUnitId =
            body.baseUnitId !== undefined
              ? (requireStrictStringField(body, 'baseUnitId', 'body') as UnitId)
              : undefined;
          const businessDate =
            body.businessDate !== undefined
              ? requireStrictStringField(body, 'businessDate', 'body')
              : undefined;
          const businessTime = parseOptionalBusinessTime(body.businessTime);
          const policy = parseFefoPolicy(body.policy);

          if (
            body.deductActiveReservations !== undefined &&
            typeof body.deductActiveReservations !== 'boolean'
          ) {
            throw makeHttpError(
              400,
              ApiErrorCode.BadRequest,
              'deductActiveReservations must be a boolean when provided.',
              { warehouseCode: WarehouseErrorCode.ValidationError, field: 'deductActiveReservations' },
            );
          }

          const result = await availabilityPlanningService.planWarehouseFefo(
            { principal: ctx.principal, targetTenantId: ctx.targetTenantId },
            {
              warehouseId,
              productId,
              ...(baseUnitId !== undefined ? { baseUnitId } : {}),
              requestedQuantity,
              ...(businessDate !== undefined ? { businessDate } : {}),
              ...(businessTime !== undefined ? { businessTime } : {}),
              policy,
              ...(body.deductActiveReservations !== undefined
                ? { deductActiveReservations: body.deductActiveReservations }
                : {}),
            },
          );
          if (!result.ok) {
            sendBlockedPlanningResult(req, res, result);
            return;
          }

          sendSuccess(req, res, result, 200);
        } catch (err) {
          handleWarehouseApiError(req, res, err, next);
        }
      })();
    },
  );

  router.post(
    '/:warehouseId/inventory/reservations/plan',
    (req: Request, res: Response, next: NextFunction) => {
      void (async () => {
        try {
          const ctx = await resolveAuthorizedContext(req, res, INVENTORY_PERMISSIONS.READ, false);
          if (!ctx) return;
          assertAllowedQueryParams(req, []);

          const allowedSet = await resolveAllowedWarehouseSet(req, res, ctx);
          if (!allowedSet) return;

          const warehouseId = parseWarehouseIdParam(req);
          if (!ensureWarehouseAllowed(req, res, allowedSet, warehouseId)) return;

          if (!availabilityPlanningService) {
            sendError(
              req,
              res,
              501,
              ApiErrorCode.NotImplemented,
              'Warehouse availability planning service is not configured.',
            );
            return;
          }

          const body = assertPlainJsonBody(req.body);
          assertAllowedBodyKeys(
            body,
            [
              'productId',
              'baseUnitId',
              'requestedQuantity',
              'businessDate',
              'businessTime',
              'expiryTrackingRequired',
              'policyConfig',
            ],
            'body',
          );

          const productId = parseProductIdStrict(body.productId);
          const requestedQuantity = requireStrictStringField(body, 'requestedQuantity', 'body');
          const baseUnitId =
            body.baseUnitId !== undefined
              ? (requireStrictStringField(body, 'baseUnitId', 'body') as UnitId)
              : undefined;
          const businessDate =
            body.businessDate !== undefined
              ? requireStrictStringField(body, 'businessDate', 'body')
              : undefined;
          const businessTime = parseOptionalBusinessTime(body.businessTime);
          if (typeof body.expiryTrackingRequired !== 'boolean') {
            throw makeHttpError(
              400,
              ApiErrorCode.BadRequest,
              'expiryTrackingRequired must be an explicit boolean.',
              { warehouseCode: WarehouseErrorCode.ValidationError, field: 'expiryTrackingRequired' },
            );
          }

          const result = await availabilityPlanningService.planWarehouseReservation(
            { principal: ctx.principal, targetTenantId: ctx.targetTenantId },
            {
              warehouseId,
              productId,
              ...(baseUnitId !== undefined ? { baseUnitId } : {}),
              requestedQuantity,
              ...(businessDate !== undefined ? { businessDate } : {}),
              ...(businessTime !== undefined ? { businessTime } : {}),
              expiryTrackingRequired: body.expiryTrackingRequired,
              ...(body.policyConfig !== undefined ? { policyConfig: body.policyConfig } : {}),
            },
          );
          if (!result.ok) {
            sendBlockedPlanningResult(req, res, result);
            return;
          }

          sendSuccess(req, res, result, 200);
        } catch (err) {
          handleWarehouseApiError(req, res, err, next);
        }
      })();
    },
  );

  return router;
}
