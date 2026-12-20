/**
 * Deterministic Product Catalogue REST API router.
 *
 * Mounted at /api/catalogue:
 * - POST   /products
 * - GET    /products
 * - GET    /products/:id
 * - PATCH  /products/:id
 * - POST   /products/:id/deactivate
 *
 * SECURITY & NON-PRODUCTION NOTES:
 * - Fails closed with 401 UNAUTHORIZED unless a verified AuthPrincipal resolver
 *   is injected. Unverified client headers (e.g. x-tenant-id alone) are never
 *   trusted as authentication or tenant authority.
 * - Default in-memory idempotency store is single-process and non-production;
 *   durable PostgreSQL idempotency storage is required before production use.
 */

import crypto from 'node:crypto';
import { Router, type NextFunction, type Request, type Response } from 'express';
import { ApiErrorCode, type ApiSuccess } from '../../../../src/shared/api.ts';
import {
  CatalogueError,
  CatalogueErrorCode,
  ProductClassification,
  ProductLifecycleStatus,
  validateIdentifier,
  type BrandId,
  type CategoryId,
  type PrincipalId,
  type ProductListFilter,
  type SupplierId,
} from '../../../../src/shared/catalogue.ts';
import type { AuthPrincipal } from '../../../../src/shared/security.ts';
import {
  buildApiMeta,
  requireIdempotencyKey,
  sendError,
} from '../../../middleware/requestContext.ts';
import type { CatalogueExecutionContext, ProductCatalogueService } from './service.ts';

export type PrincipalResolver = (req: Request) => AuthPrincipal | null | Promise<AuthPrincipal | null>;

interface CachedIdempotentResponse {
  readonly requestHash: string;
  readonly statusCode: number;
  readonly body: ApiSuccess<unknown>;
}

/**
 * EXPLICITLY NON-PRODUCTION single-process idempotency cache for deterministic
 * replay and conflicting-payload rejection on mutating catalogue endpoints.
 */
export class InMemoryIdempotencyStore {
  readonly isNonProductionStore = true as const;
  private readonly entries = new Map<string, CachedIdempotentResponse>();
  private readonly maxEntries: number;

  constructor(maxEntries = 5000) {
    this.maxEntries = maxEntries;
  }

  get(scopedKey: string): CachedIdempotentResponse | undefined {
    return this.entries.get(scopedKey);
  }

  set(scopedKey: string, value: CachedIdempotentResponse): void {
    if (this.entries.size >= this.maxEntries && !this.entries.has(scopedKey)) {
      const oldest = this.entries.keys().next().value;
      if (oldest !== undefined) {
        this.entries.delete(oldest);
      }
    }
    this.entries.set(scopedKey, value);
  }
}

export interface CatalogueRouterOptions {
  readonly service: ProductCatalogueService;
  /**
   * Authoritative principal resolver backed by verified auth middleware.
   * Defaults to fail-closed (returns null -> 401 UNAUTHORIZED).
   */
  readonly resolvePrincipal?: PrincipalResolver;
  readonly idempotencyStore?: InMemoryIdempotencyStore;
}

const VALID_CLASSIFICATIONS = new Set<string>(Object.values(ProductClassification));
const VALID_LIFECYCLE_STATUSES = new Set<string>(Object.values(ProductLifecycleStatus));
const STRICT_UINT_PATTERN = /^\d+$/;
const CONTROL_CHAR_PATTERN = /[\u0000-\u001F\u007F]/;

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

function hashRequestBody(body: unknown): string {
  const canonical = JSON.stringify(canonicalizeForHash(body ?? null));
  return crypto.createHash('sha256').update(canonical).digest('hex');
}

function readSingleQueryParam(req: Request, name: string): string | undefined {
  const raw = req.query[name];
  if (raw === undefined) {
    return undefined;
  }
  if (typeof raw !== 'string') {
    throw new CatalogueError(
      CatalogueErrorCode.ValidationError,
      `Query parameter "${name}" must be a single string value.`,
    );
  }
  return raw;
}

function parseListFilter(req: Request): ProductListFilter {
  const filter: {
    search?: string;
    lifecycleStatus?: ProductLifecycleStatus;
    classification?: ProductClassification;
    brandId?: BrandId;
    categoryId?: CategoryId;
    principalId?: PrincipalId;
    supplierId?: SupplierId;
    limit?: number;
    offset?: number;
  } = {};

  const search = readSingleQueryParam(req, 'search');
  if (search !== undefined) {
    if (CONTROL_CHAR_PATTERN.test(search) || search.length > 200) {
      throw new CatalogueError(
        CatalogueErrorCode.ValidationError,
        'Query parameter "search" must be 200 characters or fewer with no control characters.',
      );
    }
    if (search.trim().length > 0) {
      filter.search = search.trim();
    }
  }

  const lifecycleStatus = readSingleQueryParam(req, 'lifecycleStatus');
  if (lifecycleStatus !== undefined) {
    if (!VALID_LIFECYCLE_STATUSES.has(lifecycleStatus)) {
      throw new CatalogueError(
        CatalogueErrorCode.ValidationError,
        `Invalid lifecycleStatus filter: "${lifecycleStatus}".`,
      );
    }
    filter.lifecycleStatus = lifecycleStatus as ProductLifecycleStatus;
  }

  const classification = readSingleQueryParam(req, 'classification');
  if (classification !== undefined) {
    if (!VALID_CLASSIFICATIONS.has(classification)) {
      throw new CatalogueError(
        CatalogueErrorCode.ValidationError,
        `Invalid classification filter: "${classification}".`,
      );
    }
    filter.classification = classification as ProductClassification;
  }

  const brandId = readSingleQueryParam(req, 'brandId');
  if (brandId !== undefined) {
    filter.brandId = validateIdentifier(brandId, 'brandId') as BrandId;
  }

  const categoryId = readSingleQueryParam(req, 'categoryId');
  if (categoryId !== undefined) {
    filter.categoryId = validateIdentifier(categoryId, 'categoryId') as CategoryId;
  }

  const principalId = readSingleQueryParam(req, 'principalId');
  if (principalId !== undefined) {
    filter.principalId = validateIdentifier(principalId, 'principalId') as PrincipalId;
  }

  const supplierId = readSingleQueryParam(req, 'supplierId');
  if (supplierId !== undefined) {
    filter.supplierId = validateIdentifier(supplierId, 'supplierId') as SupplierId;
  }

  const limitRaw = readSingleQueryParam(req, 'limit');
  if (limitRaw !== undefined) {
    if (!STRICT_UINT_PATTERN.test(limitRaw.trim())) {
      throw new CatalogueError(
        CatalogueErrorCode.ValidationError,
        'Query parameter "limit" must be a positive integer between 1 and 200.',
      );
    }
    const parsedLimit = Number.parseInt(limitRaw.trim(), 10);
    if (parsedLimit < 1 || parsedLimit > 200) {
      throw new CatalogueError(
        CatalogueErrorCode.ValidationError,
        'Query parameter "limit" must be between 1 and 200.',
      );
    }
    filter.limit = parsedLimit;
  }

  const offsetRaw = readSingleQueryParam(req, 'offset');
  if (offsetRaw !== undefined) {
    if (!STRICT_UINT_PATTERN.test(offsetRaw.trim())) {
      throw new CatalogueError(
        CatalogueErrorCode.ValidationError,
        'Query parameter "offset" must be a non-negative integer.',
      );
    }
    filter.offset = Number.parseInt(offsetRaw.trim(), 10);
  }

  return filter;
}

function mapCatalogueErrorToHttp(err: CatalogueError): {
  readonly statusCode: number;
  readonly apiCode: ApiErrorCode;
} {
  switch (err.code) {
    case CatalogueErrorCode.ValidationError:
      return { statusCode: 400, apiCode: ApiErrorCode.BadRequest };
    case CatalogueErrorCode.NotFound:
      return { statusCode: 404, apiCode: ApiErrorCode.NotFound };
    case CatalogueErrorCode.DuplicateSku:
    case CatalogueErrorCode.VersionConflict:
    case CatalogueErrorCode.InvalidLifecycleTransition:
    case CatalogueErrorCode.ArchivedReadOnly:
      return { statusCode: 409, apiCode: ApiErrorCode.Conflict };
    case CatalogueErrorCode.TenantMismatch:
    case CatalogueErrorCode.PermissionDenied:
      return { statusCode: 403, apiCode: ApiErrorCode.Forbidden };
  }
}

function handleCatalogueError(
  req: Request,
  res: Response,
  err: unknown,
  next: NextFunction,
): void {
  if (err instanceof CatalogueError) {
    const mapped = mapCatalogueErrorToHttp(err);
    sendError(req, res, mapped.statusCode, mapped.apiCode, err.message, {
      catalogueCode: err.code,
      ...(err.details ?? {}),
    });
    return;
  }
  next(err);
}

function createIdempotentResponse<TData>(
  req: Request,
  data: TData,
): ApiSuccess<TData> {
  return {
    ok: true,
    data,
    meta: buildApiMeta(req),
  };
}

export function createCatalogueRouter(options: CatalogueRouterOptions): Router {
  const router = Router();
  const resolvePrincipal: PrincipalResolver = options.resolvePrincipal ?? (() => null);
  const idempotencyStore = options.idempotencyStore ?? new InMemoryIdempotencyStore();

  async function resolveAuthorizedContext(
    req: Request,
    res: Response,
    includeIdempotencyKey: boolean,
  ): Promise<CatalogueExecutionContext | null> {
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

    let principalTenantId: string;
    let principalActorId: string;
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

    const headerTenantId = req.distrovaContext?.tenant?.tenantId;
    if (headerTenantId && headerTenantId !== principalTenantId) {
      sendError(
        req,
        res,
        403,
        ApiErrorCode.Forbidden,
        'Header tenant ID does not match authenticated principal tenant.',
        { catalogueCode: CatalogueErrorCode.TenantMismatch },
      );
      return null;
    }

    const correlationId = req.distrovaContext?.correlationId ?? req.distrovaContext?.requestId ?? 'unknown';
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

    const idempotencyKey = includeIdempotencyKey
      ? req.distrovaContext.idempotencyKey
      : undefined;

    return {
      principal: {
        ...principal,
        actorId: principalActorId,
        tenantId: principalTenantId,
      },
      targetTenantId: principalTenantId,
      correlationId,
      ...(idempotencyKey ? { idempotencyKey } : {}),
    };
  }

  async function executeIdempotentMutation<TData>(
    req: Request,
    res: Response,
    next: NextFunction,
    statusCode: number,
    handler: (ctx: CatalogueExecutionContext) => Promise<TData>,
  ): Promise<void> {
    try {
      const ctx = await resolveAuthorizedContext(req, res, true);
      if (!ctx) {
        return;
      }

      const idempotencyKey = ctx.idempotencyKey;
      if (!idempotencyKey) {
        sendError(
          req,
          res,
          400,
          ApiErrorCode.IdempotencyRequired,
          'Missing or invalid idempotency-key header for state-mutating request.',
        );
        return;
      }

      const scopedKey = JSON.stringify([ctx.targetTenantId, req.method, req.path, idempotencyKey]);
      const requestHash = hashRequestBody(req.body);
      const cached = idempotencyStore.get(scopedKey);

      if (cached) {
        if (cached.requestHash !== requestHash) {
          sendError(
            req,
            res,
            409,
            ApiErrorCode.Conflict,
            'Idempotency key was already used with a different request payload.',
            { catalogueCode: 'IDEMPOTENCY_KEY_CONFLICT' },
          );
          return;
        }
        res.setHeader('x-idempotent-replay', 'true');
        res.status(cached.statusCode).json(cached.body);
        return;
      }

      const result = await handler(ctx);
      const body = createIdempotentResponse(req, result);
      idempotencyStore.set(scopedKey, {
        requestHash,
        statusCode,
        body,
      });
      res.status(statusCode).json(body);
    } catch (err) {
      handleCatalogueError(req, res, err, next);
    }
  }

  // POST /api/catalogue/products
  router.post('/products', requireIdempotencyKey, (req, res, next) => {
    void executeIdempotentMutation(req, res, next, 201, (ctx) =>
      options.service.createProduct(ctx, req.body),
    );
  });

  // GET /api/catalogue/products
  router.get('/products', (req, res, next) => {
    void (async () => {
      try {
        const ctx = await resolveAuthorizedContext(req, res, false);
        if (!ctx) {
          return;
        }
        const filter = parseListFilter(req);
        const result = await options.service.listProducts(ctx, filter);
        res.status(200).json(createIdempotentResponse(req, result));
      } catch (err) {
        handleCatalogueError(req, res, err, next);
      }
    })();
  });

  // GET /api/catalogue/products/:id
  router.get('/products/:id', (req, res, next) => {
    void (async () => {
      try {
        const ctx = await resolveAuthorizedContext(req, res, false);
        if (!ctx) {
          return;
        }
        const product = await options.service.getProduct(ctx, req.params.id);
        res.status(200).json(createIdempotentResponse(req, product));
      } catch (err) {
        handleCatalogueError(req, res, err, next);
      }
    })();
  });

  // PATCH /api/catalogue/products/:id
  router.patch('/products/:id', requireIdempotencyKey, (req, res, next) => {
    void executeIdempotentMutation(req, res, next, 200, (ctx) =>
      options.service.updateProduct(ctx, req.params.id, req.body),
    );
  });

  // POST /api/catalogue/products/:id/deactivate
  router.post('/products/:id/deactivate', requireIdempotencyKey, (req, res, next) => {
    void executeIdempotentMutation(req, res, next, 200, (ctx) =>
      options.service.deactivateProduct(ctx, req.params.id, req.body),
    );
  });

  return router;
}
