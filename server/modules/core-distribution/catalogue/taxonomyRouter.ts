/**
 * Deterministic Product Taxonomy HTTP API router (P3.2.7).
 *
 * Integrates P3.2.3–P3.2.6 Category, Measurement Unit / Conversion, Product
 * Packaging, and Barcode services under the established `/api/catalogue` prefix:
 *
 * Categories:
 * - POST   /categories
 * - GET    /categories
 * - GET    /categories/:id
 * - GET    /categories/:id/history
 * - PATCH  /categories/:id
 * - POST   /categories/:id/archive
 *
 * Measurement Units & Exact Conversions:
 * - POST   /units
 * - GET    /units
 * - GET    /units/:id
 * - GET    /units/:id/history
 * - PATCH  /units/:id
 * - POST   /units/:id/archive
 * - POST   /unit-conversions
 * - GET    /unit-conversions
 * - POST   /unit-conversions/convert       (pure read; exact rational math)
 * - POST   /unit-conversions/reconstruct   (pure read; historical reconstruction)
 * - GET    /unit-conversions/:id
 * - GET    /unit-conversions/:id/history
 * - POST   /unit-conversions/:id/lock
 * - POST   /unit-conversions/:id/archive
 *
 * Product Packaging:
 * - POST   /packaging
 * - GET    /packaging
 * - POST   /packaging/convert/to-base      (pure read; direct ratio only)
 * - POST   /packaging/convert/from-base    (pure read; direct ratio only)
 * - GET    /packaging/:id
 * - GET    /packaging/:id/history
 * - GET    /packaging/:id/snapshot
 * - PATCH  /packaging/:id
 * - POST   /packaging/:id/lock
 * - POST   /packaging/:id/archive
 *
 * Product Barcodes:
 * - POST   /barcodes
 * - GET    /barcodes
 * - GET    /barcodes/lookup                (pure read; strict string validation)
 * - GET    /barcodes/:id
 * - GET    /barcodes/:id/history
 * - PATCH  /barcodes/:id
 * - POST   /barcodes/:id/deactivate
 * - POST   /barcodes/:id/reactivate
 *
 * SECURITY & ARCHITECTURE NOTES:
 * - Fails closed with 401 UNAUTHORIZED unless a verified AuthPrincipal resolver
 *   is injected. Never trusts unverified client headers, query params, or body
 *   tenant IDs.
 * - Also inspects the raw `x-tenant-id` header so malformed/colon-containing
 *   spoofed headers fail closed with 403 TENANT_MISMATCH rather than being
 *   silently dropped by `requestContext.ts`.
 * - Does NOT add a competing HTTP-level idempotency cache; delegates mutation
 *   idempotency directly to the domain services (which own canonical hashing,
 *   replay, and conflict detection).
 * - All underlying in-memory stores remain explicitly NON-PRODUCTION.
 */

import { Router, type NextFunction, type Request, type Response } from 'express';
import { ApiErrorCode } from '../../../../src/shared/api.ts';
import {
  validateIdentifier,
  type CategoryId,
  type ProductId,
} from '../../../../src/shared/catalogue.ts';
import {
  BarcodeSymbology,
  TAXONOMY_PERMISSIONS,
  TaxonomyError,
  TaxonomyErrorCode,
  TaxonomyLifecycleStatus,
  UnitDimension,
  type BarcodeLookupResult,
  type ProductBarcodeRecord,
  type UnitId,
} from '../../../../src/shared/catalogueTaxonomy.ts';
import { HTTP_HEADERS } from '../../../../src/shared/constants.ts';
import {
  evaluateGovernanceGuard,
  type AuthPrincipal,
  type PermissionCode,
  type TenantId,
} from '../../../../src/shared/security.ts';
import {
  requireIdempotencyKey,
  sendError,
  sendSuccess,
} from '../../../middleware/requestContext.ts';
import type { BarcodeListFilter } from './barcodes/repository.ts';
import type { BarcodeService } from './barcodes/service.ts';
import type { CategoryListFilter } from './categories/repository.ts';
import type { CategoryService } from './categories/service.ts';
import type { PackagingListFilter } from './packaging/repository.ts';
import type { PackagingService } from './packaging/service.ts';
import type { PrincipalResolver } from './router.ts';
import type {
  UnitConversionListFilter,
  UnitListFilter,
} from './units/repository.ts';
import type { UnitService } from './units/service.ts';

export interface TaxonomyRouterOptions {
  readonly categoryService: CategoryService;
  readonly unitService: UnitService;
  readonly packagingService: PackagingService;
  readonly barcodeService: BarcodeService;
  /**
   * Authoritative principal resolver backed by verified auth middleware.
   * Defaults to fail-closed (returns null -> 401 UNAUTHORIZED).
   */
  readonly resolvePrincipal?: PrincipalResolver;
}

interface AuthorizedTaxonomyContext {
  readonly principal: AuthPrincipal;
  readonly targetTenantId: TenantId;
  readonly correlationId: string;
  readonly idempotencyKey?: string;
}

const VALID_LIFECYCLE = new Set<string>(Object.values(TaxonomyLifecycleStatus));
const VALID_DIMENSIONS = new Set<string>(Object.values(UnitDimension));
const VALID_SYMBOLOGIES = new Set<string>(Object.values(BarcodeSymbology));
const STRICT_UINT_PATTERN = /^\d+$/;
const CONTROL_CHAR_PATTERN = /[\u0000-\u001F\u007F]/;

function assertAllowedQueryParams(req: Request, allowed: readonly string[]): void {
  const allowSet = new Set(allowed);
  for (const key of Object.keys(req.query)) {
    if (key === 'tenantId') {
      throw new TaxonomyError(
        TaxonomyErrorCode.ValidationError,
        'Query parameter "tenantId" is not permitted; tenant scope is derived exclusively from verified authentication context.',
      );
    }
    if (!allowSet.has(key)) {
      throw new TaxonomyError(
        TaxonomyErrorCode.ValidationError,
        `Unsupported query parameter: "${key}".`,
      );
    }
  }
}

function readSingleQueryParam(req: Request, name: string): string | undefined {
  const raw = req.query[name];
  if (raw === undefined) {
    return undefined;
  }
  if (typeof raw !== 'string') {
    throw new TaxonomyError(
      TaxonomyErrorCode.ValidationError,
      `Query parameter "${name}" must be a single string value.`,
    );
  }
  return raw;
}

function parsePagination(req: Request): { limit?: number; offset?: number } {
  const pagination: { limit?: number; offset?: number } = {};
  const limitRaw = readSingleQueryParam(req, 'limit');
  if (limitRaw !== undefined) {
    if (!STRICT_UINT_PATTERN.test(limitRaw)) {
      throw new TaxonomyError(
        TaxonomyErrorCode.ValidationError,
        'Query parameter "limit" must be a positive integer between 1 and 200.',
      );
    }
    const parsedLimit = Number.parseInt(limitRaw, 10);
    if (parsedLimit < 1 || parsedLimit > 200) {
      throw new TaxonomyError(
        TaxonomyErrorCode.ValidationError,
        'Query parameter "limit" must be between 1 and 200.',
      );
    }
    pagination.limit = parsedLimit;
  }

  const offsetRaw = readSingleQueryParam(req, 'offset');
  if (offsetRaw !== undefined) {
    if (!STRICT_UINT_PATTERN.test(offsetRaw)) {
      throw new TaxonomyError(
        TaxonomyErrorCode.ValidationError,
        'Query parameter "offset" must be a non-negative integer.',
      );
    }
    pagination.offset = Number.parseInt(offsetRaw, 10);
  }

  return pagination;
}

function parseEnumQuery<TEnum extends string>(
  req: Request,
  name: string,
  validSet: ReadonlySet<string>,
): TEnum | undefined {
  const raw = readSingleQueryParam(req, name);
  if (raw === undefined) {
    return undefined;
  }
  if (!validSet.has(raw)) {
    throw new TaxonomyError(
      TaxonomyErrorCode.ValidationError,
      `Invalid "${name}" query parameter: "${raw}".`,
    );
  }
  return raw as TEnum;
}

function parseBooleanQuery(req: Request, name: string): boolean | undefined {
  const raw = readSingleQueryParam(req, name);
  if (raw === undefined) {
    return undefined;
  }
  if (raw === 'true') {
    return true;
  }
  if (raw === 'false') {
    return false;
  }
  throw new TaxonomyError(
    TaxonomyErrorCode.ValidationError,
    `Query parameter "${name}" must be "true" or "false".`,
  );
}

function parseIdQuery<TId extends string>(req: Request, name: string): TId | undefined {
  const raw = readSingleQueryParam(req, name);
  if (raw === undefined) {
    return undefined;
  }
  try {
    return validateIdentifier(raw, name) as TId;
  } catch (err) {
    throw new TaxonomyError(
      TaxonomyErrorCode.ValidationError,
      err instanceof Error ? err.message : `Invalid "${name}" identifier.`,
    );
  }
}

function parseSearchQuery(req: Request, preserveExact: boolean): string | undefined {
  const raw = readSingleQueryParam(req, 'search');
  if (raw === undefined) {
    return undefined;
  }
  if (CONTROL_CHAR_PATTERN.test(raw) || raw.length > 200) {
    throw new TaxonomyError(
      TaxonomyErrorCode.ValidationError,
      'Query parameter "search" must be 200 characters or fewer with no control characters.',
    );
  }
  if (preserveExact) {
    return raw.length > 0 ? raw : undefined;
  }
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function parseCategoryListFilter(req: Request): CategoryListFilter {
  assertAllowedQueryParams(req, ['search', 'parentId', 'lifecycleStatus', 'limit', 'offset']);
  const parentRaw = readSingleQueryParam(req, 'parentId');
  let parentId: CategoryId | null | undefined;
  if (parentRaw !== undefined) {
    if (parentRaw === 'null') {
      parentId = null;
    } else {
      try {
        parentId = validateIdentifier(parentRaw, 'parentId') as CategoryId;
      } catch (err) {
        throw new TaxonomyError(
          TaxonomyErrorCode.ValidationError,
          err instanceof Error ? err.message : 'Invalid parentId query parameter.',
        );
      }
    }
  }
  return {
    ...parsePagination(req),
    ...(parseSearchQuery(req, false) ? { search: parseSearchQuery(req, false) } : {}),
    ...(parentId !== undefined ? { parentId } : {}),
    ...(parseEnumQuery<TaxonomyLifecycleStatus>(req, 'lifecycleStatus', VALID_LIFECYCLE)
      ? { lifecycleStatus: parseEnumQuery<TaxonomyLifecycleStatus>(req, 'lifecycleStatus', VALID_LIFECYCLE) }
      : {}),
  };
}

function parseUnitListFilter(req: Request): UnitListFilter {
  assertAllowedQueryParams(req, [
    'search',
    'dimension',
    'isBaseUnit',
    'lifecycleStatus',
    'limit',
    'offset',
  ]);
  const isBaseUnit = parseBooleanQuery(req, 'isBaseUnit');
  const search = parseSearchQuery(req, false);
  const dimension = parseEnumQuery<UnitDimension>(req, 'dimension', VALID_DIMENSIONS);
  const lifecycleStatus = parseEnumQuery<TaxonomyLifecycleStatus>(
    req,
    'lifecycleStatus',
    VALID_LIFECYCLE,
  );
  return {
    ...parsePagination(req),
    ...(search !== undefined ? { search } : {}),
    ...(dimension !== undefined ? { dimension } : {}),
    ...(isBaseUnit !== undefined ? { isBaseUnit } : {}),
    ...(lifecycleStatus !== undefined ? { lifecycleStatus } : {}),
  };
}

function parseUnitConversionListFilter(req: Request): UnitConversionListFilter {
  assertAllowedQueryParams(req, [
    'dimension',
    'fromUnitId',
    'toUnitId',
    'lifecycleStatus',
    'limit',
    'offset',
  ]);
  const dimension = parseEnumQuery<UnitDimension>(req, 'dimension', VALID_DIMENSIONS);
  const fromUnitId = parseIdQuery<UnitId>(req, 'fromUnitId');
  const toUnitId = parseIdQuery<UnitId>(req, 'toUnitId');
  const lifecycleStatus = parseEnumQuery<TaxonomyLifecycleStatus>(
    req,
    'lifecycleStatus',
    VALID_LIFECYCLE,
  );
  return {
    ...parsePagination(req),
    ...(dimension !== undefined ? { dimension } : {}),
    ...(fromUnitId !== undefined ? { fromUnitId } : {}),
    ...(toUnitId !== undefined ? { toUnitId } : {}),
    ...(lifecycleStatus !== undefined ? { lifecycleStatus } : {}),
  };
}

function parsePackagingListFilter(req: Request): PackagingListFilter {
  assertAllowedQueryParams(req, [
    'productId',
    'unitId',
    'lifecycleStatus',
    'search',
    'limit',
    'offset',
  ]);
  const productId = parseIdQuery<ProductId>(req, 'productId');
  const unitId = parseIdQuery<UnitId>(req, 'unitId');
  const lifecycleStatus = parseEnumQuery<TaxonomyLifecycleStatus>(
    req,
    'lifecycleStatus',
    VALID_LIFECYCLE,
  );
  const search = parseSearchQuery(req, false);
  return {
    ...parsePagination(req),
    ...(productId !== undefined ? { productId } : {}),
    ...(unitId !== undefined ? { unitId } : {}),
    ...(lifecycleStatus !== undefined ? { lifecycleStatus } : {}),
    ...(search !== undefined ? { search } : {}),
  };
}

function parseBarcodeListFilter(req: Request): BarcodeListFilter {
  assertAllowedQueryParams(req, [
    'productId',
    'packagingId',
    'symbology',
    'lifecycleStatus',
    'isPrimary',
    'search',
    'limit',
    'offset',
  ]);
  const productId = parseIdQuery<ProductId>(req, 'productId');
  const packagingId = parseIdQuery<BarcodeListFilter['packagingId'] & string>(req, 'packagingId');
  const symbology = parseEnumQuery<BarcodeSymbology>(req, 'symbology', VALID_SYMBOLOGIES);
  const lifecycleStatus = parseEnumQuery<TaxonomyLifecycleStatus>(
    req,
    'lifecycleStatus',
    VALID_LIFECYCLE,
  );
  const isPrimary = parseBooleanQuery(req, 'isPrimary');
  // Preserve exact string including leading zeros for barcode substring search.
  const search = parseSearchQuery(req, true);
  return {
    ...parsePagination(req),
    ...(productId !== undefined ? { productId } : {}),
    ...(packagingId !== undefined ? { packagingId } : {}),
    ...(symbology !== undefined ? { symbology } : {}),
    ...(lifecycleStatus !== undefined ? { lifecycleStatus } : {}),
    ...(isPrimary !== undefined ? { isPrimary } : {}),
    ...(search !== undefined ? { search } : {}),
  };
}

function isGovernanceDenial(err: TaxonomyError): boolean {
  if (err.code !== TaxonomyErrorCode.LifecycleBlocked) {
    return false;
  }
  const msg = err.message;
  return (
    msg.startsWith('Missing required permission:') ||
    msg.startsWith('AI actors operate under ')
  );
}

function mapTaxonomyErrorToHttp(err: TaxonomyError): {
  readonly statusCode: number;
  readonly apiCode: ApiErrorCode;
} {
  switch (err.code) {
    case TaxonomyErrorCode.ValidationError:
    case TaxonomyErrorCode.InvalidBarcodeFormat:
    case TaxonomyErrorCode.InvalidCheckDigit:
    case TaxonomyErrorCode.InvalidConversionFactor:
    case TaxonomyErrorCode.DimensionMismatch:
    case TaxonomyErrorCode.HierarchyCycle:
    case TaxonomyErrorCode.MaxDepthExceeded:
      return { statusCode: 400, apiCode: ApiErrorCode.BadRequest };
    case TaxonomyErrorCode.NotFound:
      return { statusCode: 404, apiCode: ApiErrorCode.NotFound };
    case TaxonomyErrorCode.TenantMismatch:
      return { statusCode: 403, apiCode: ApiErrorCode.Forbidden };
    case TaxonomyErrorCode.LifecycleBlocked:
      if (isGovernanceDenial(err)) {
        return { statusCode: 403, apiCode: ApiErrorCode.Forbidden };
      }
      return { statusCode: 409, apiCode: ApiErrorCode.Conflict };
    case TaxonomyErrorCode.DuplicateCode:
    case TaxonomyErrorCode.DuplicateBarcode:
    case TaxonomyErrorCode.PrimaryConflict:
    case TaxonomyErrorCode.ConversionLocked:
    case TaxonomyErrorCode.PackagingLocked:
    case TaxonomyErrorCode.VersionConflict:
    case TaxonomyErrorCode.IdempotencyConflict:
    case TaxonomyErrorCode.ArchivedReadOnly:
      return { statusCode: 409, apiCode: ApiErrorCode.Conflict };
  }
}

function handleTaxonomyError(
  req: Request,
  res: Response,
  err: unknown,
  next: NextFunction,
): void {
  if (err instanceof TaxonomyError) {
    const mapped = mapTaxonomyErrorToHttp(err);
    sendError(req, res, mapped.statusCode, mapped.apiCode, err.message, {
      taxonomyCode: err.code,
      ...(err.details ?? {}),
    });
    return;
  }
  next(err);
}

export function createTaxonomyRouter(options: TaxonomyRouterOptions): Router {
  const router = Router();
  const resolvePrincipal: PrincipalResolver = options.resolvePrincipal ?? (() => null);

  async function resolveAuthorizedContext(
    req: Request,
    res: Response,
    requiredPermission: PermissionCode,
    isStateMutating: boolean,
  ): Promise<AuthorizedTaxonomyContext | null> {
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

    // Fail closed on ANY raw x-tenant-id header that mismatches (including malformed/colon tokens
    // silently omitted by attachRequestContext).
    const rawHeaderTenant = req.header(HTTP_HEADERS.TENANT_ID);
    if (rawHeaderTenant !== undefined) {
      const trimmedHeaderTenant = rawHeaderTenant.trim();
      if (trimmedHeaderTenant !== principalTenantId) {
        sendError(
          req,
          res,
          403,
          ApiErrorCode.Forbidden,
          'Header tenant ID does not match authenticated principal tenant.',
          { taxonomyCode: TaxonomyErrorCode.TenantMismatch },
        );
        return null;
      }
    }

    const decision = evaluateGovernanceGuard({
      principal: {
        ...principal,
        actorId: principalActorId,
        tenantId: principalTenantId,
      },
      targetTenantId: principalTenantId,
      requiredPermission,
      isStateMutating,
    });
    if (!decision.allowed) {
      sendError(req, res, 403, ApiErrorCode.Forbidden, decision.reason, {
        taxonomyCode: TaxonomyErrorCode.LifecycleBlocked,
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
      principal: {
        ...principal,
        actorId: principalActorId,
        tenantId: principalTenantId,
      },
      targetTenantId: principalTenantId,
      correlationId,
      ...(isStateMutating && req.distrovaContext.idempotencyKey
        ? { idempotencyKey: req.distrovaContext.idempotencyKey }
        : {}),
    };
  }

  function runRead<TData>(
    handler: (ctx: AuthorizedTaxonomyContext, req: Request) => Promise<TData>,
  ) {
    return (req: Request, res: Response, next: NextFunction): void => {
      void (async () => {
        try {
          const ctx = await resolveAuthorizedContext(
            req,
            res,
            TAXONOMY_PERMISSIONS.READ,
            false,
          );
          if (!ctx) {
            return;
          }
          const data = await handler(ctx, req);
          sendSuccess(req, res, data, 200);
        } catch (err) {
          handleTaxonomyError(req, res, err, next);
        }
      })();
    };
  }

  function runMutation<TData>(
    requiredPermission: PermissionCode,
    statusCode: number,
    handler: (ctx: AuthorizedTaxonomyContext, req: Request) => Promise<TData>,
  ) {
    return (req: Request, res: Response, next: NextFunction): void => {
      void (async () => {
        try {
          // 1. Authenticate + verify tenant + enforce RBAC/AI governance BEFORE checking idempotency header.
          const ctx = await resolveAuthorizedContext(req, res, requiredPermission, true);
          if (!ctx) {
            return;
          }
          // 2. Reuse fail-closed idempotency-key middleware check.
          let keyOk = false;
          requireIdempotencyKey(req, res, () => {
            keyOk = true;
          });
          if (!keyOk) {
            return;
          }
          // 3. Delegate directly to the domain service (single source of idempotency & invariants).
          const data = await handler(
            { ...ctx, idempotencyKey: req.distrovaContext!.idempotencyKey },
            req,
          );
          sendSuccess(req, res, data, statusCode);
        } catch (err) {
          handleTaxonomyError(req, res, err, next);
        }
      })();
    };
  }

  // =========================================================================
  // 1. Product Categories
  // =========================================================================

  router.post(
    '/categories',
    runMutation(TAXONOMY_PERMISSIONS.WRITE, 201, (ctx, req) =>
      options.categoryService.createCategory(ctx, req.body),
    ),
  );
  router.get(
    '/categories',
    runRead((ctx, req) =>
      options.categoryService.listCategories(ctx, parseCategoryListFilter(req)),
    ),
  );
  router.get(
    '/categories/:id',
    runRead((ctx, req) => options.categoryService.getCategory(ctx, req.params.id)),
  );
  router.get(
    '/categories/:id/history',
    runRead((ctx, req) => options.categoryService.getCategoryHistory(ctx, req.params.id)),
  );
  router.patch(
    '/categories/:id',
    runMutation(TAXONOMY_PERMISSIONS.WRITE, 200, (ctx, req) =>
      options.categoryService.updateCategory(ctx, req.params.id, req.body),
    ),
  );
  router.post(
    '/categories/:id/archive',
    runMutation(TAXONOMY_PERMISSIONS.LIFECYCLE, 200, (ctx, req) =>
      options.categoryService.archiveCategory(ctx, req.params.id, req.body),
    ),
  );

  // =========================================================================
  // 2. Measurement Units & Exact Conversions
  // =========================================================================

  router.post(
    '/units',
    runMutation(TAXONOMY_PERMISSIONS.WRITE, 201, (ctx, req) =>
      options.unitService.createUnit(ctx, req.body),
    ),
  );
  router.get(
    '/units',
    runRead((ctx, req) => options.unitService.listUnits(ctx, parseUnitListFilter(req))),
  );
  router.get(
    '/units/:id',
    runRead((ctx, req) => options.unitService.getUnit(ctx, req.params.id)),
  );
  router.get(
    '/units/:id/history',
    runRead((ctx, req) => options.unitService.getUnitHistory(ctx, req.params.id)),
  );
  router.patch(
    '/units/:id',
    runMutation(TAXONOMY_PERMISSIONS.WRITE, 200, (ctx, req) =>
      options.unitService.updateUnit(ctx, req.params.id, req.body),
    ),
  );
  router.post(
    '/units/:id/archive',
    runMutation(TAXONOMY_PERMISSIONS.LIFECYCLE, 200, (ctx, req) =>
      options.unitService.archiveUnit(ctx, req.params.id, req.body),
    ),
  );

  router.post(
    '/unit-conversions',
    runMutation(TAXONOMY_PERMISSIONS.WRITE, 201, (ctx, req) =>
      options.unitService.createConversion(ctx, req.body),
    ),
  );
  router.get(
    '/unit-conversions',
    runRead((ctx, req) =>
      options.unitService.listConversions(ctx, parseUnitConversionListFilter(req)),
    ),
  );
  // Mount static paths BEFORE /:id
  router.post(
    '/unit-conversions/convert',
    runRead((ctx, req) => options.unitService.convertQuantity(ctx, req.body)),
  );
  router.post(
    '/unit-conversions/reconstruct',
    runRead((ctx, req) => options.unitService.reconstructHistoricalConversion(ctx, req.body)),
  );
  router.get(
    '/unit-conversions/:id',
    runRead((ctx, req) => options.unitService.getConversion(ctx, req.params.id)),
  );
  router.get(
    '/unit-conversions/:id/history',
    runRead((ctx, req) => options.unitService.getConversionHistory(ctx, req.params.id)),
  );
  router.post(
    '/unit-conversions/:id/lock',
    runMutation(TAXONOMY_PERMISSIONS.WRITE, 200, (ctx, req) =>
      options.unitService.lockConversion(ctx, req.params.id, req.body),
    ),
  );
  router.post(
    '/unit-conversions/:id/archive',
    runMutation(TAXONOMY_PERMISSIONS.LIFECYCLE, 200, (ctx, req) =>
      options.unitService.archiveConversion(ctx, req.params.id, req.body),
    ),
  );

  // =========================================================================
  // 3. Product Packaging Configurations
  // =========================================================================

  router.post(
    '/packaging',
    runMutation(TAXONOMY_PERMISSIONS.WRITE, 201, (ctx, req) =>
      options.packagingService.createPackaging(ctx, req.body),
    ),
  );
  router.get(
    '/packaging',
    runRead((ctx, req) =>
      options.packagingService.listPackaging(ctx, parsePackagingListFilter(req)),
    ),
  );
  // Mount static paths BEFORE /:id
  router.post(
    '/packaging/convert/to-base',
    runRead((ctx, req) => options.packagingService.convertPackageToBase(ctx, req.body)),
  );
  router.post(
    '/packaging/convert/from-base',
    runRead((ctx, req) => options.packagingService.convertBaseToPackage(ctx, req.body)),
  );
  router.get(
    '/packaging/:id',
    runRead((ctx, req) => options.packagingService.getPackaging(ctx, req.params.id)),
  );
  router.get(
    '/packaging/:id/history',
    runRead((ctx, req) => options.packagingService.getPackagingHistory(ctx, req.params.id)),
  );
  router.get(
    '/packaging/:id/snapshot',
    runRead((ctx, req) => options.packagingService.capturePackagingSnapshot(ctx, req.params.id)),
  );
  router.patch(
    '/packaging/:id',
    runMutation(TAXONOMY_PERMISSIONS.WRITE, 200, (ctx, req) =>
      options.packagingService.updatePackaging(ctx, req.params.id, req.body),
    ),
  );
  router.post(
    '/packaging/:id/lock',
    runMutation(TAXONOMY_PERMISSIONS.WRITE, 200, (ctx, req) =>
      options.packagingService.lockPackaging(ctx, req.params.id, req.body),
    ),
  );
  router.post(
    '/packaging/:id/archive',
    runMutation(TAXONOMY_PERMISSIONS.LIFECYCLE, 200, (ctx, req) =>
      options.packagingService.archivePackaging(ctx, req.params.id, req.body),
    ),
  );

  // =========================================================================
  // 4. Packaging-Linked Barcodes
  // =========================================================================

  router.post(
    '/barcodes',
    runMutation(TAXONOMY_PERMISSIONS.WRITE, 201, (ctx, req) =>
      options.barcodeService.registerBarcode(ctx, req.body),
    ),
  );
  router.get(
    '/barcodes',
    runRead((ctx, req) => options.barcodeService.listBarcodes(ctx, parseBarcodeListFilter(req))),
  );
  // Mount static path BEFORE /:id
  router.get(
    '/barcodes/lookup',
    runRead<BarcodeLookupResult | ProductBarcodeRecord>((ctx, req) => {
      assertAllowedQueryParams(req, ['symbology', 'value', 'includeInactive']);
      const symbology = parseEnumQuery<BarcodeSymbology>(req, 'symbology', VALID_SYMBOLOGIES);
      if (!symbology) {
        throw new TaxonomyError(
          TaxonomyErrorCode.InvalidBarcodeFormat,
          'Query parameter "symbology" is required.',
        );
      }
      const value = readSingleQueryParam(req, 'value');
      if (value === undefined) {
        throw new TaxonomyError(
          TaxonomyErrorCode.InvalidBarcodeFormat,
          'Query parameter "value" is required.',
        );
      }
      const includeInactive = parseBooleanQuery(req, 'includeInactive') ?? false;
      return includeInactive
        ? options.barcodeService.getBarcodeByValue(ctx, value, symbology)
        : options.barcodeService.lookupActiveBarcode(ctx, value, symbology);
    }),
  );
  router.get(
    '/barcodes/:id',
    runRead((ctx, req) => options.barcodeService.getBarcode(ctx, req.params.id)),
  );
  router.get(
    '/barcodes/:id/history',
    runRead((ctx, req) => options.barcodeService.getBarcodeHistory(ctx, req.params.id)),
  );
  router.patch(
    '/barcodes/:id',
    runMutation(TAXONOMY_PERMISSIONS.WRITE, 200, (ctx, req) =>
      options.barcodeService.updateBarcode(ctx, req.params.id, req.body),
    ),
  );
  router.post(
    '/barcodes/:id/deactivate',
    runMutation(TAXONOMY_PERMISSIONS.LIFECYCLE, 200, (ctx, req) =>
      options.barcodeService.deactivateBarcode(ctx, req.params.id, req.body),
    ),
  );
  router.post(
    '/barcodes/:id/reactivate',
    runMutation(TAXONOMY_PERMISSIONS.LIFECYCLE, 200, (ctx, req) =>
      options.barcodeService.reactivateBarcode(ctx, req.params.id, req.body),
    ),
  );

  return router;
}
