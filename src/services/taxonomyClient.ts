/**
 * Typed frontend REST client for the deterministic Product Taxonomy APIs
 * (/api/catalogue/categories, /units, /unit-conversions, /packaging, /barcodes).
 *
 * Security & determinism invariants:
 * - Backend API remains strictly authoritative for authentication, tenant
 *   isolation, RBAC, validation, lifecycle transitions, and concurrency.
 * - Never fabricates mock fallback data or injects spoofed tenant headers.
 * - Rational numbers (`numerator` / `denominator`) and barcode values remain
 *   strictly strings end-to-end (never coerced to JS `number`, never trimmed).
 * - Supports `AbortSignal` and provides `createRequestGuard` / `createTenantScopedCache`
 *   so tenant/auth context changes purge state and drop stale responses.
 */

import {
  ApiErrorCode,
  type ApiResponse,
  type BarcodeLookupResult,
  type BarcodeSymbology,
  type CategoryCreateInput,
  type CategoryDeactivateInput,
  type CategoryRecord,
  type CategoryUpdateInput,
  type ProductBarcodeCreateInput,
  type ProductBarcodeDeactivateInput,
  type ProductBarcodeRecord,
  type ProductBarcodeUpdateInput,
  type ProductPackagingCreateInput,
  type ProductPackagingDeactivateInput,
  type ProductPackagingRecord,
  type ProductPackagingUpdateInput,
  type RoundingMode,
  type SerializedRational,
  type TaxonomyHistoryEntry,
  type TaxonomyLifecycleStatus,
  type UnitConversionCreateInput,
  type UnitConversionDeactivateInput,
  type UnitConversionRecord,
  type UnitCreateInput,
  type UnitDeactivateInput,
  type UnitDimension,
  type UnitRecord,
  type UnitUpdateInput,
} from '../shared/index.ts';
import {
  generateIdempotencyKey,
  type CatalogueClientOptions,
} from './catalogueClient.ts';

export { generateIdempotencyKey };

export interface TaxonomyClientOptions extends CatalogueClientOptions {
  readonly signal?: AbortSignal;
}

export interface TaxonomyPageResult<TItem> {
  readonly items: readonly TItem[];
  readonly total: number;
  readonly limit: number;
  readonly offset: number;
}

export interface TaxonomyClientResponse<TData> {
  readonly data: TData;
  readonly idempotentReplay: boolean;
  readonly requestId?: string;
}

export interface CategoryListQuery {
  readonly search?: string;
  readonly parentId?: string | null;
  readonly lifecycleStatus?: TaxonomyLifecycleStatus;
  readonly limit?: number;
  readonly offset?: number;
}

export interface UnitListQuery {
  readonly search?: string;
  readonly dimension?: UnitDimension;
  readonly isBaseUnit?: boolean;
  readonly lifecycleStatus?: TaxonomyLifecycleStatus;
  readonly limit?: number;
  readonly offset?: number;
}

export interface UnitConversionListQuery {
  readonly dimension?: UnitDimension;
  readonly fromUnitId?: string;
  readonly toUnitId?: string;
  readonly lifecycleStatus?: TaxonomyLifecycleStatus;
  readonly limit?: number;
  readonly offset?: number;
}

export interface UnitConversionLockInput {
  readonly expectedVersion: number;
}

export interface UnitConversionRequestDto {
  readonly fromUnitId: string;
  readonly toUnitId: string;
  readonly quantityDecimal?: string;
  readonly quantityScaled?: string;
  readonly roundingMode?: RoundingMode;
}

export interface HistoricalConversionRequestDto extends UnitConversionRequestDto {
  readonly conversionIds: readonly string[];
}

export interface AppliedConversionSnapshotDto {
  readonly id: string;
  readonly version: number;
  readonly fromUnitId: string;
  readonly toUnitId: string;
  readonly factor: SerializedRational;
  readonly effectiveFrom: string;
  readonly lifecycleStatus: TaxonomyLifecycleStatus;
}

export interface UnitConversionResultDto {
  readonly tenantId: string;
  readonly dimension: UnitDimension;
  readonly fromUnitId: string;
  readonly toUnitId: string;
  readonly inputQuantity: string;
  readonly inputDecimal: string;
  readonly outputQuantity: string;
  readonly outputDecimal: string;
  readonly combinedFactor: SerializedRational;
  readonly roundingMode: RoundingMode;
  readonly appliedConversions: readonly AppliedConversionSnapshotDto[];
}

export interface PackagingListQuery {
  readonly productId?: string;
  readonly unitId?: string;
  readonly lifecycleStatus?: TaxonomyLifecycleStatus;
  readonly search?: string;
  readonly limit?: number;
  readonly offset?: number;
}

export interface PackagingLockInput {
  readonly expectedVersion: number;
}

export interface PackagingConversionRequestDto {
  readonly packagingId: string;
  readonly quantityDecimal?: string;
  readonly quantityScaled?: string;
  readonly roundingMode?: RoundingMode;
}

export interface PackagingConversionResultDto {
  readonly tenantId: string;
  readonly productId: string;
  readonly packagingId: string;
  readonly packagingVersion: number;
  readonly direction: 'to_base' | 'from_base';
  readonly dimension: UnitDimension;
  readonly unitId: string;
  readonly baseUnitId: string;
  readonly inputQuantity: string;
  readonly inputDecimal: string;
  readonly outputQuantity: string;
  readonly outputDecimal: string;
  readonly appliedFactor: SerializedRational;
  readonly roundingMode: RoundingMode;
}

export interface PackagingConversionSnapshotDto {
  readonly snapshotSchemaVersion: 1;
  readonly tenantId: string;
  readonly productId: string;
  readonly packagingId: string;
  readonly packagingVersion: number;
  readonly packagingCode: string;
  readonly unitId: string;
  readonly unitCode: string;
  readonly unitSymbol: string;
  readonly unitDimension: UnitDimension;
  readonly baseUnitId: string;
  readonly baseUnitCode: string;
  readonly baseUnitSymbol: string;
  readonly baseUnitDimension: UnitDimension;
  readonly baseQtyPerPackage: SerializedRational;
  readonly packagingLifecycleStatus: TaxonomyLifecycleStatus;
  readonly capturedAt: string;
}

export interface BarcodeListQuery {
  readonly productId?: string;
  readonly packagingId?: string;
  readonly symbology?: BarcodeSymbology;
  readonly lifecycleStatus?: TaxonomyLifecycleStatus;
  readonly isPrimary?: boolean;
  /** Exact substring preserving leading zeros verbatim. */
  readonly search?: string;
  readonly limit?: number;
  readonly offset?: number;
}

export interface BarcodeReactivateInput {
  readonly expectedVersion: number;
  readonly reason: string;
  readonly isPrimary?: boolean;
}

export class TaxonomyApiError extends Error {
  readonly statusCode: number;
  readonly apiCode: ApiErrorCode | 'NETWORK_ERROR' | 'ABORTED';
  readonly taxonomyCode?: string;
  readonly requestId?: string;
  readonly details?: Readonly<Record<string, string | number | boolean | null>>;

  constructor(params: {
    message: string;
    statusCode: number;
    apiCode: ApiErrorCode | 'NETWORK_ERROR' | 'ABORTED';
    taxonomyCode?: string;
    requestId?: string;
    details?: Readonly<Record<string, string | number | boolean | null>>;
  }) {
    super(params.message);
    this.name = 'TaxonomyApiError';
    this.statusCode = params.statusCode;
    this.apiCode = params.apiCode;
    this.taxonomyCode = params.taxonomyCode;
    this.requestId = params.requestId;
    this.details = params.details;
  }
}

export function isAbortedError(err: unknown): boolean {
  if (err instanceof TaxonomyApiError && err.apiCode === 'ABORTED') {
    return true;
  }
  return err instanceof Error && err.name === 'AbortError';
}

export function formatTaxonomyErrorMessage(err: unknown): string {
  if (!(err instanceof TaxonomyApiError)) {
    return err instanceof Error ? err.message : 'An unexpected error occurred.';
  }

  switch (err.taxonomyCode) {
    case 'DUPLICATE_CODE':
      return err.message || 'This normalized code already exists in the authorized scope.';
    case 'DUPLICATE_BARCODE':
      return err.message || 'This barcode value is already registered in this tenant.';
    case 'PRIMARY_CONFLICT':
      return err.message || 'Another active primary barcode already exists for this packaging.';
    case 'CONVERSION_LOCKED':
      return 'This conversion is permanently locked and cannot be modified or unlocked.';
    case 'PACKAGING_LOCKED':
      return 'This packaging configuration is permanently locked and cannot be modified or unlocked.';
    case 'DIMENSION_MISMATCH':
      return err.message || 'Incompatible measurement unit dimensions.';
    case 'INVALID_CONVERSION_FACTOR':
      return err.message || 'Conversion factor must be a strictly positive exact integer ratio.';
    case 'HIERARCHY_CYCLE':
      return err.message || 'Selected parent would create a hierarchy cycle.';
    case 'MAX_DEPTH_EXCEEDED':
      return err.message || 'Hierarchy depth exceeds the maximum allowed depth of 8.';
    case 'INVALID_BARCODE_FORMAT':
    case 'INVALID_CHECK_DIGIT':
      return err.message;
    case 'VERSION_CONFLICT':
      return 'This record was updated elsewhere (stale version). Reload the latest version before saving.';
    case 'ARCHIVED_READ_ONLY':
      return 'Archived records are read-only and cannot be modified.';
    case 'LIFECYCLE_BLOCKED':
      return err.message || 'This lifecycle action is blocked by active references or permissions.';
    case 'TENANT_MISMATCH':
      return 'Tenant context does not match the authorized account scope.';
    case 'IDEMPOTENCY_KEY_CONFLICT':
      return 'This idempotency key was already used with different request data. Review and submit again.';
    default:
      break;
  }

  switch (err.apiCode) {
    case ApiErrorCode.Unauthorized:
      return 'Authentication required: the Catalogue Taxonomy API rejected this request (HTTP 401) because verified authentication middleware is not configured on the server.';
    case ApiErrorCode.Forbidden:
      return err.message || 'You do not have permission to perform this taxonomy action (HTTP 403).';
    case ApiErrorCode.NotFound:
      return err.message || 'The requested record was not found in the authorized tenant scope (HTTP 404).';
    case ApiErrorCode.IdempotencyRequired:
      return 'A valid Idempotency-Key header is required for taxonomy mutations.';
    case ApiErrorCode.InternalError:
      return err.statusCode >= 500
        ? 'The server encountered an internal error. Please try again or contact support.'
        : err.message;
    case 'NETWORK_ERROR':
      return `Network error reaching Catalogue Taxonomy API: ${err.message}`;
    case 'ABORTED':
      return 'Request was cancelled.';
    default:
      return err.message;
  }
}

/**
 * Deterministic stale-response guard combining AbortController cancellation
 * with a monotonic generation token. Calling `reset()` on tenant/auth switch
 * cancels active requests and marks every older in-flight response stale.
 */
export interface RequestGuardToken {
  readonly signal: AbortSignal;
  readonly isCurrent: () => boolean;
}

export class RequestGuard {
  private generation = 0;
  private controller: AbortController | null = null;

  begin(): RequestGuardToken {
    this.generation += 1;
    const tokenGeneration = this.generation;
    this.controller?.abort();
    const controller = new AbortController();
    this.controller = controller;
    return {
      signal: controller.signal,
      isCurrent: () => tokenGeneration === this.generation && !controller.signal.aborted,
    };
  }

  reset(): void {
    this.generation += 1;
    this.controller?.abort();
    this.controller = null;
  }
}

/**
 * Tenant-scoped in-memory read cache that guarantees complete isolation across
 * tenant/user context switches. Never shares entries across context keys.
 */
export class TenantScopedCache<TValue> {
  private activeContextKey: string | null = null;
  private readonly entries = new Map<string, TValue>();

  setContext(contextKey: string): void {
    if (this.activeContextKey !== contextKey) {
      this.entries.clear();
      this.activeContextKey = contextKey;
    }
  }

  getContext(): string | null {
    return this.activeContextKey;
  }

  get(contextKey: string, key: string): TValue | undefined {
    if (this.activeContextKey !== contextKey) {
      return undefined;
    }
    return this.entries.get(key);
  }

  set(contextKey: string, key: string, value: TValue): void {
    if (this.activeContextKey !== contextKey) {
      this.entries.clear();
      this.activeContextKey = contextKey;
    }
    this.entries.set(key, value);
  }

  invalidatePrefix(prefix: string): void {
    for (const key of Array.from(this.entries.keys())) {
      if (key.startsWith(prefix)) {
        this.entries.delete(key);
      }
    }
  }

  clear(): void {
    this.entries.clear();
  }
}

function buildQuery(paramsObj: Record<string, string | number | boolean | null | undefined>): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(paramsObj)) {
    if (value === undefined) {
      continue;
    }
    if (value === null) {
      params.set(key, 'null');
      continue;
    }
    params.set(key, String(value));
  }
  const encoded = params.toString();
  return encoded.length > 0 ? `?${encoded}` : '';
}

async function requestTaxonomyJson<TData>(
  path: string,
  init: RequestInit,
  options: TaxonomyClientOptions = {},
): Promise<TaxonomyClientResponse<TData>> {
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
      signal: options.signal ?? init.signal,
    });
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      throw new TaxonomyApiError({
        message: 'Request cancelled.',
        statusCode: 0,
        apiCode: 'ABORTED',
      });
    }
    throw new TaxonomyApiError({
      message: err instanceof Error ? err.message : 'Network error reaching Taxonomy API.',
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
    throw new TaxonomyApiError({
      message:
        response.status >= 500
          ? 'The server encountered an internal error.'
          : `Unexpected non-JSON response (HTTP ${response.status}).`,
      statusCode: response.status,
      apiCode: ApiErrorCode.InternalError,
      requestId,
    });
  }

  if (!response.ok || !parsed.ok) {
    const errBody = !parsed.ok ? parsed.error : undefined;
    const rawTaxonomyCode = errBody?.details?.taxonomyCode;
    throw new TaxonomyApiError({
      message: errBody?.message ?? `Taxonomy API responded with HTTP ${response.status}.`,
      statusCode: response.status,
      apiCode: errBody?.code ?? ApiErrorCode.InternalError,
      taxonomyCode: typeof rawTaxonomyCode === 'string' ? rawTaxonomyCode : undefined,
      requestId: parsed.meta?.requestId ?? requestId,
      details: errBody?.details,
    });
  }

  return {
    data: parsed.data,
    idempotentReplay,
    requestId: parsed.meta?.requestId ?? requestId,
  };
}

function jsonMutationInit(method: 'POST' | 'PATCH', body: unknown, idempotencyKey: string): RequestInit {
  return {
    method,
    headers: {
      'content-type': 'application/json',
      'idempotency-key': idempotencyKey,
    },
    body: JSON.stringify(body),
  };
}

function jsonReadPostInit(body: unknown): RequestInit {
  return {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  };
}

// ============================================================================
// 1. Product Categories
// ============================================================================

export function listCategories(query: CategoryListQuery = {}, options?: TaxonomyClientOptions) {
  const qs = buildQuery({
    search: query.search && query.search.trim().length > 0 ? query.search.trim() : undefined,
    parentId: query.parentId,
    lifecycleStatus: query.lifecycleStatus,
    limit: query.limit,
    offset: query.offset,
  });
  return requestTaxonomyJson<TaxonomyPageResult<CategoryRecord>>(
    `/api/catalogue/categories${qs}`,
    { method: 'GET' },
    options,
  );
}

export function getCategory(id: string, options?: TaxonomyClientOptions) {
  return requestTaxonomyJson<CategoryRecord>(
    `/api/catalogue/categories/${encodeURIComponent(id)}`,
    { method: 'GET' },
    options,
  );
}

export function getCategoryHistory(id: string, options?: TaxonomyClientOptions) {
  return requestTaxonomyJson<readonly TaxonomyHistoryEntry[]>(
    `/api/catalogue/categories/${encodeURIComponent(id)}/history`,
    { method: 'GET' },
    options,
  );
}

export function createCategory(
  input: CategoryCreateInput,
  idempotencyKey: string,
  options?: TaxonomyClientOptions,
) {
  return requestTaxonomyJson<CategoryRecord>(
    '/api/catalogue/categories',
    jsonMutationInit('POST', input, idempotencyKey),
    options,
  );
}

export function updateCategory(
  id: string,
  input: CategoryUpdateInput,
  idempotencyKey: string,
  options?: TaxonomyClientOptions,
) {
  return requestTaxonomyJson<CategoryRecord>(
    `/api/catalogue/categories/${encodeURIComponent(id)}`,
    jsonMutationInit('PATCH', input, idempotencyKey),
    options,
  );
}

export function archiveCategory(
  id: string,
  input: CategoryDeactivateInput,
  idempotencyKey: string,
  options?: TaxonomyClientOptions,
) {
  return requestTaxonomyJson<CategoryRecord>(
    `/api/catalogue/categories/${encodeURIComponent(id)}/archive`,
    jsonMutationInit('POST', input, idempotencyKey),
    options,
  );
}

// ============================================================================
// 2. Measurement Units & Exact Rational Conversions
// ============================================================================

export function listUnits(query: UnitListQuery = {}, options?: TaxonomyClientOptions) {
  const qs = buildQuery({
    search: query.search && query.search.trim().length > 0 ? query.search.trim() : undefined,
    dimension: query.dimension,
    isBaseUnit: query.isBaseUnit,
    lifecycleStatus: query.lifecycleStatus,
    limit: query.limit,
    offset: query.offset,
  });
  return requestTaxonomyJson<TaxonomyPageResult<UnitRecord>>(
    `/api/catalogue/units${qs}`,
    { method: 'GET' },
    options,
  );
}

export function getUnit(id: string, options?: TaxonomyClientOptions) {
  return requestTaxonomyJson<UnitRecord>(
    `/api/catalogue/units/${encodeURIComponent(id)}`,
    { method: 'GET' },
    options,
  );
}

export function getUnitHistory(id: string, options?: TaxonomyClientOptions) {
  return requestTaxonomyJson<readonly TaxonomyHistoryEntry[]>(
    `/api/catalogue/units/${encodeURIComponent(id)}/history`,
    { method: 'GET' },
    options,
  );
}

export function createUnit(
  input: UnitCreateInput,
  idempotencyKey: string,
  options?: TaxonomyClientOptions,
) {
  return requestTaxonomyJson<UnitRecord>(
    '/api/catalogue/units',
    jsonMutationInit('POST', input, idempotencyKey),
    options,
  );
}

export function updateUnit(
  id: string,
  input: UnitUpdateInput,
  idempotencyKey: string,
  options?: TaxonomyClientOptions,
) {
  return requestTaxonomyJson<UnitRecord>(
    `/api/catalogue/units/${encodeURIComponent(id)}`,
    jsonMutationInit('PATCH', input, idempotencyKey),
    options,
  );
}

export function archiveUnit(
  id: string,
  input: UnitDeactivateInput,
  idempotencyKey: string,
  options?: TaxonomyClientOptions,
) {
  return requestTaxonomyJson<UnitRecord>(
    `/api/catalogue/units/${encodeURIComponent(id)}/archive`,
    jsonMutationInit('POST', input, idempotencyKey),
    options,
  );
}

export function listUnitConversions(
  query: UnitConversionListQuery = {},
  options?: TaxonomyClientOptions,
) {
  const qs = buildQuery({
    dimension: query.dimension,
    fromUnitId: query.fromUnitId,
    toUnitId: query.toUnitId,
    lifecycleStatus: query.lifecycleStatus,
    limit: query.limit,
    offset: query.offset,
  });
  return requestTaxonomyJson<TaxonomyPageResult<UnitConversionRecord>>(
    `/api/catalogue/unit-conversions${qs}`,
    { method: 'GET' },
    options,
  );
}

export function getUnitConversion(id: string, options?: TaxonomyClientOptions) {
  return requestTaxonomyJson<UnitConversionRecord>(
    `/api/catalogue/unit-conversions/${encodeURIComponent(id)}`,
    { method: 'GET' },
    options,
  );
}

export function getUnitConversionHistory(id: string, options?: TaxonomyClientOptions) {
  return requestTaxonomyJson<readonly TaxonomyHistoryEntry[]>(
    `/api/catalogue/unit-conversions/${encodeURIComponent(id)}/history`,
    { method: 'GET' },
    options,
  );
}

export function createUnitConversion(
  input: UnitConversionCreateInput,
  idempotencyKey: string,
  options?: TaxonomyClientOptions,
) {
  return requestTaxonomyJson<UnitConversionRecord>(
    '/api/catalogue/unit-conversions',
    jsonMutationInit('POST', input, idempotencyKey),
    options,
  );
}

export function lockUnitConversion(
  id: string,
  input: UnitConversionLockInput,
  idempotencyKey: string,
  options?: TaxonomyClientOptions,
) {
  return requestTaxonomyJson<UnitConversionRecord>(
    `/api/catalogue/unit-conversions/${encodeURIComponent(id)}/lock`,
    jsonMutationInit('POST', input, idempotencyKey),
    options,
  );
}

export function archiveUnitConversion(
  id: string,
  input: UnitConversionDeactivateInput,
  idempotencyKey: string,
  options?: TaxonomyClientOptions,
) {
  return requestTaxonomyJson<UnitConversionRecord>(
    `/api/catalogue/unit-conversions/${encodeURIComponent(id)}/archive`,
    jsonMutationInit('POST', input, idempotencyKey),
    options,
  );
}

export function convertUnitQuantity(
  input: UnitConversionRequestDto,
  options?: TaxonomyClientOptions,
) {
  return requestTaxonomyJson<UnitConversionResultDto>(
    '/api/catalogue/unit-conversions/convert',
    jsonReadPostInit(input),
    options,
  );
}

export function reconstructHistoricalUnitConversion(
  input: HistoricalConversionRequestDto,
  options?: TaxonomyClientOptions,
) {
  return requestTaxonomyJson<UnitConversionResultDto>(
    '/api/catalogue/unit-conversions/reconstruct',
    jsonReadPostInit(input),
    options,
  );
}

// ============================================================================
// 3. Product Packaging Configurations
// ============================================================================

export function listPackaging(query: PackagingListQuery = {}, options?: TaxonomyClientOptions) {
  const qs = buildQuery({
    productId: query.productId,
    unitId: query.unitId,
    lifecycleStatus: query.lifecycleStatus,
    search: query.search && query.search.trim().length > 0 ? query.search.trim() : undefined,
    limit: query.limit,
    offset: query.offset,
  });
  return requestTaxonomyJson<TaxonomyPageResult<ProductPackagingRecord>>(
    `/api/catalogue/packaging${qs}`,
    { method: 'GET' },
    options,
  );
}

export function getPackaging(id: string, options?: TaxonomyClientOptions) {
  return requestTaxonomyJson<ProductPackagingRecord>(
    `/api/catalogue/packaging/${encodeURIComponent(id)}`,
    { method: 'GET' },
    options,
  );
}

export function getPackagingHistory(id: string, options?: TaxonomyClientOptions) {
  return requestTaxonomyJson<readonly TaxonomyHistoryEntry[]>(
    `/api/catalogue/packaging/${encodeURIComponent(id)}/history`,
    { method: 'GET' },
    options,
  );
}

export function getPackagingSnapshot(id: string, options?: TaxonomyClientOptions) {
  return requestTaxonomyJson<PackagingConversionSnapshotDto>(
    `/api/catalogue/packaging/${encodeURIComponent(id)}/snapshot`,
    { method: 'GET' },
    options,
  );
}

export function createPackaging(
  input: ProductPackagingCreateInput,
  idempotencyKey: string,
  options?: TaxonomyClientOptions,
) {
  return requestTaxonomyJson<ProductPackagingRecord>(
    '/api/catalogue/packaging',
    jsonMutationInit('POST', input, idempotencyKey),
    options,
  );
}

export function updatePackaging(
  id: string,
  input: ProductPackagingUpdateInput,
  idempotencyKey: string,
  options?: TaxonomyClientOptions,
) {
  return requestTaxonomyJson<ProductPackagingRecord>(
    `/api/catalogue/packaging/${encodeURIComponent(id)}`,
    jsonMutationInit('PATCH', input, idempotencyKey),
    options,
  );
}

export function lockPackaging(
  id: string,
  input: PackagingLockInput,
  idempotencyKey: string,
  options?: TaxonomyClientOptions,
) {
  return requestTaxonomyJson<ProductPackagingRecord>(
    `/api/catalogue/packaging/${encodeURIComponent(id)}/lock`,
    jsonMutationInit('POST', input, idempotencyKey),
    options,
  );
}

export function archivePackaging(
  id: string,
  input: ProductPackagingDeactivateInput,
  idempotencyKey: string,
  options?: TaxonomyClientOptions,
) {
  return requestTaxonomyJson<ProductPackagingRecord>(
    `/api/catalogue/packaging/${encodeURIComponent(id)}/archive`,
    jsonMutationInit('POST', input, idempotencyKey),
    options,
  );
}

export function convertPackagingToBase(
  input: PackagingConversionRequestDto,
  options?: TaxonomyClientOptions,
) {
  return requestTaxonomyJson<PackagingConversionResultDto>(
    '/api/catalogue/packaging/convert/to-base',
    jsonReadPostInit(input),
    options,
  );
}

export function convertPackagingFromBase(
  input: PackagingConversionRequestDto,
  options?: TaxonomyClientOptions,
) {
  return requestTaxonomyJson<PackagingConversionResultDto>(
    '/api/catalogue/packaging/convert/from-base',
    jsonReadPostInit(input),
    options,
  );
}

// ============================================================================
// 4. Packaging-Linked Barcodes
// ============================================================================

export function listBarcodes(query: BarcodeListQuery = {}, options?: TaxonomyClientOptions) {
  // Preserve exact search string (do NOT trim) so leading zeros and spacing are retained.
  const qs = buildQuery({
    productId: query.productId,
    packagingId: query.packagingId,
    symbology: query.symbology,
    lifecycleStatus: query.lifecycleStatus,
    isPrimary: query.isPrimary,
    search: query.search && query.search.length > 0 ? query.search : undefined,
    limit: query.limit,
    offset: query.offset,
  });
  return requestTaxonomyJson<TaxonomyPageResult<ProductBarcodeRecord>>(
    `/api/catalogue/barcodes${qs}`,
    { method: 'GET' },
    options,
  );
}

export function lookupBarcode(
  symbology: BarcodeSymbology,
  value: string,
  includeInactive = false,
  options?: TaxonomyClientOptions,
): Promise<TaxonomyClientResponse<BarcodeLookupResult | ProductBarcodeRecord>> {
  // Pass barcode value verbatim — NEVER trim or coerce to number.
  const qs = buildQuery({
    symbology,
    value,
    ...(includeInactive ? { includeInactive: true } : {}),
  });
  return requestTaxonomyJson<BarcodeLookupResult | ProductBarcodeRecord>(
    `/api/catalogue/barcodes/lookup${qs}`,
    { method: 'GET' },
    options,
  );
}

export function getBarcode(id: string, options?: TaxonomyClientOptions) {
  return requestTaxonomyJson<ProductBarcodeRecord>(
    `/api/catalogue/barcodes/${encodeURIComponent(id)}`,
    { method: 'GET' },
    options,
  );
}

export function getBarcodeHistory(id: string, options?: TaxonomyClientOptions) {
  return requestTaxonomyJson<readonly TaxonomyHistoryEntry[]>(
    `/api/catalogue/barcodes/${encodeURIComponent(id)}/history`,
    { method: 'GET' },
    options,
  );
}

export function createBarcode(
  input: ProductBarcodeCreateInput,
  idempotencyKey: string,
  options?: TaxonomyClientOptions,
) {
  return requestTaxonomyJson<ProductBarcodeRecord>(
    '/api/catalogue/barcodes',
    jsonMutationInit('POST', input, idempotencyKey),
    options,
  );
}

export function updateBarcode(
  id: string,
  input: ProductBarcodeUpdateInput,
  idempotencyKey: string,
  options?: TaxonomyClientOptions,
) {
  return requestTaxonomyJson<ProductBarcodeRecord>(
    `/api/catalogue/barcodes/${encodeURIComponent(id)}`,
    jsonMutationInit('PATCH', input, idempotencyKey),
    options,
  );
}

export function deactivateBarcode(
  id: string,
  input: ProductBarcodeDeactivateInput,
  idempotencyKey: string,
  options?: TaxonomyClientOptions,
) {
  return requestTaxonomyJson<ProductBarcodeRecord>(
    `/api/catalogue/barcodes/${encodeURIComponent(id)}/deactivate`,
    jsonMutationInit('POST', input, idempotencyKey),
    options,
  );
}

export function reactivateBarcode(
  id: string,
  input: BarcodeReactivateInput,
  idempotencyKey: string,
  options?: TaxonomyClientOptions,
) {
  return requestTaxonomyJson<ProductBarcodeRecord>(
    `/api/catalogue/barcodes/${encodeURIComponent(id)}/reactivate`,
    jsonMutationInit('POST', input, idempotencyKey),
    options,
  );
}
