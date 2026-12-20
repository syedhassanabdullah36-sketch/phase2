/**
 * Typed frontend REST client for the deterministic Product Catalogue APIs
 * (/api/catalogue/products).
 *
 * The backend API remains strictly authoritative for authentication, tenant
 * scoping, validation, lifecycle transitions, and optimistic concurrency.
 */

import {
  ApiErrorCode,
  type ApiResponse,
  type ProductCreateInput,
  type ProductDeactivateInput,
  type ProductListFilter,
  type ProductListResult,
  type ProductRecord,
  type ProductUpdateInput,
} from '../shared/index.ts';

export class CatalogueApiError extends Error {
  readonly statusCode: number;
  readonly apiCode: ApiErrorCode | 'NETWORK_ERROR';
  readonly catalogueCode?: string;
  readonly requestId?: string;
  readonly details?: Readonly<Record<string, string | number | boolean | null>>;

  constructor(params: {
    message: string;
    statusCode: number;
    apiCode: ApiErrorCode | 'NETWORK_ERROR';
    catalogueCode?: string;
    requestId?: string;
    details?: Readonly<Record<string, string | number | boolean | null>>;
  }) {
    super(params.message);
    this.name = 'CatalogueApiError';
    this.statusCode = params.statusCode;
    this.apiCode = params.apiCode;
    this.catalogueCode = params.catalogueCode;
    this.requestId = params.requestId;
    this.details = params.details;
  }
}

export interface CatalogueClientOptions {
  readonly baseUrl?: string;
  readonly fetchImpl?: typeof fetch;
  readonly headers?: Readonly<Record<string, string>>;
}

export function generateIdempotencyKey(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return `cat-${globalThis.crypto.randomUUID()}`;
  }
  return `cat-${Date.now()}-${Math.floor(Math.random() * 1_000_000)}`;
}

export function formatCatalogueErrorMessage(err: unknown): string {
  if (!(err instanceof CatalogueApiError)) {
    return err instanceof Error ? err.message : 'An unexpected error occurred.';
  }

  switch (err.catalogueCode) {
    case 'DUPLICATE_SKU':
      return 'A product with this normalized SKU already exists in this tenant.';
    case 'VERSION_CONFLICT':
      return 'This product was updated elsewhere (stale version). Reload the latest version before saving.';
    case 'INVALID_LIFECYCLE_TRANSITION':
      return err.message;
    case 'ARCHIVED_READ_ONLY':
      return 'Archived products are read-only and cannot be modified.';
    case 'TENANT_MISMATCH':
      return 'Tenant context does not match the authorized account scope.';
    case 'PERMISSION_DENIED':
      return 'You do not have permission to perform this catalogue action.';
    case 'IDEMPOTENCY_KEY_CONFLICT':
      return 'This idempotency key was already used with different data. Review and submit again.';
    default:
      break;
  }

  switch (err.apiCode) {
    case ApiErrorCode.Unauthorized:
      return 'Authentication required: the Catalogue API rejected this request (HTTP 401) because verified authentication middleware is not configured on the server.';
    case ApiErrorCode.IdempotencyRequired:
      return 'A valid Idempotency-Key header is required for catalogue changes.';
    case ApiErrorCode.NotFound:
      return 'The requested product was not found in the authorized tenant scope.';
    default:
      return err.message;
  }
}

function buildQueryString(filter: ProductListFilter): string {
  const params = new URLSearchParams();
  if (filter.search && filter.search.trim().length > 0) {
    params.set('search', filter.search.trim());
  }
  if (filter.lifecycleStatus) {
    params.set('lifecycleStatus', filter.lifecycleStatus);
  }
  if (filter.classification) {
    params.set('classification', filter.classification);
  }
  if (filter.brandId) {
    params.set('brandId', filter.brandId);
  }
  if (filter.categoryId) {
    params.set('categoryId', filter.categoryId);
  }
  if (filter.principalId) {
    params.set('principalId', filter.principalId);
  }
  if (filter.supplierId) {
    params.set('supplierId', filter.supplierId);
  }
  if (filter.limit !== undefined) {
    params.set('limit', String(filter.limit));
  }
  if (filter.offset !== undefined) {
    params.set('offset', String(filter.offset));
  }
  const encoded = params.toString();
  return encoded.length > 0 ? `?${encoded}` : '';
}

async function requestJson<TData>(
  path: string,
  init: RequestInit,
  options: CatalogueClientOptions = {},
): Promise<{ readonly data: TData; readonly idempotentReplay: boolean; readonly requestId?: string }> {
  const fetchFn = options.fetchImpl ?? globalThis.fetch;
  const baseUrl = options.baseUrl ?? '';
  const headers: Record<string, string> = {
    ...(options.headers ?? {}),
    ...(init.headers as Record<string, string> | undefined),
  };

  let response: Response;
  try {
    response = await fetchFn(`${baseUrl}${path}`, {
      ...init,
      headers,
    });
  } catch (err) {
    throw new CatalogueApiError({
      message: err instanceof Error ? err.message : 'Network error reaching Catalogue API.',
      statusCode: 0,
      apiCode: 'NETWORK_ERROR',
    });
  }

  const requestId = response.headers.get('x-request-id') ?? undefined;
  const idempotentReplay = response.headers.get('x-idempotent-replay') === 'true';

  let parsed: ApiResponse<TData> | null = null;
  try {
    parsed = (await response.json()) as ApiResponse<TData>;
  } catch {
    throw new CatalogueApiError({
      message: `Unexpected non-JSON response (HTTP ${response.status}).`,
      statusCode: response.status,
      apiCode: ApiErrorCode.InternalError,
      requestId,
    });
  }

  if (!response.ok || !parsed.ok) {
    const errBody = !parsed.ok ? parsed.error : undefined;
    const rawCatalogueCode = errBody?.details?.catalogueCode;
    throw new CatalogueApiError({
      message: errBody?.message ?? `Catalogue API responded with HTTP ${response.status}.`,
      statusCode: response.status,
      apiCode: errBody?.code ?? ApiErrorCode.InternalError,
      catalogueCode: typeof rawCatalogueCode === 'string' ? rawCatalogueCode : undefined,
      requestId: parsed.meta?.requestId ?? requestId,
      details: errBody?.details,
    });
  }

  return { data: parsed.data, idempotentReplay, requestId: parsed.meta?.requestId ?? requestId };
}

export function listCatalogueProducts(
  filter: ProductListFilter = {},
  options?: CatalogueClientOptions,
) {
  return requestJson<ProductListResult>(
    `/api/catalogue/products${buildQueryString(filter)}`,
    { method: 'GET' },
    options,
  );
}

export function getCatalogueProduct(id: string, options?: CatalogueClientOptions) {
  return requestJson<ProductRecord>(
    `/api/catalogue/products/${encodeURIComponent(id)}`,
    { method: 'GET' },
    options,
  );
}

export function createCatalogueProduct(
  input: ProductCreateInput,
  idempotencyKey: string,
  options?: CatalogueClientOptions,
) {
  return requestJson<ProductRecord>(
    '/api/catalogue/products',
    {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'idempotency-key': idempotencyKey,
      },
      body: JSON.stringify(input),
    },
    options,
  );
}

export function updateCatalogueProduct(
  id: string,
  input: ProductUpdateInput,
  idempotencyKey: string,
  options?: CatalogueClientOptions,
) {
  return requestJson<ProductRecord>(
    `/api/catalogue/products/${encodeURIComponent(id)}`,
    {
      method: 'PATCH',
      headers: {
        'content-type': 'application/json',
        'idempotency-key': idempotencyKey,
      },
      body: JSON.stringify(input),
    },
    options,
  );
}

export function deactivateCatalogueProduct(
  id: string,
  input: ProductDeactivateInput,
  idempotencyKey: string,
  options?: CatalogueClientOptions,
) {
  return requestJson<ProductRecord>(
    `/api/catalogue/products/${encodeURIComponent(id)}/deactivate`,
    {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'idempotency-key': idempotencyKey,
      },
      body: JSON.stringify(input),
    },
    options,
  );
}
