/**
 * Typed frontend REST client for the P3.7.10 `/api/distribution` boundary.
 *
 * Security & honesty invariants:
 * - Exclusively calls verified `/api/distribution` routes.
 * - Never sends client-selected `tenantId`, `targetTenantId`, `roleIds`,
 *   `permissions`, or bypass flags in headers, query strings, or request bodies.
 * - Never exposes client helpers for the 9 permanently blocked mutation routes
 *   (`403 PRODUCTION_MUTATION_BLOCKED` / `WAREHOUSE_POSTING_DISABLED`).
 * - Never fabricates operational data, zero KPIs, or healthy states when an
 *   endpoint returns `501`, `401`, `403`, `409`, `400`, `500`, malformed JSON,
 *   or network failure.
 * - Never auto-retries requests.
 * - Preserves exact scaled integer quantity strings (BigInt, `QUANTITY_SCALE = 1000`).
 */

import {
  ApiErrorCode,
  type ApiResponse,
} from '../shared/index.ts';
import {
  RequestGuard,
  TenantScopedCache,
  type TaxonomyClientOptions,
} from './taxonomyClient.ts';
import { formatScaledInventoryQuantity } from './inventoryClient.ts';

export { RequestGuard, TenantScopedCache, formatScaledInventoryQuantity };

export type DistributionClientOptions = TaxonomyClientOptions;

export type DistributionDiagnosticDomain =
  | 'availability'
  | 'transfers'
  | 'in-transit'
  | 'receiving'
  | 'van-loads'
  | 'vehicles'
  | 'exceptions';

export type DistributionResourceStatus =
  | 'idle'
  | 'loading'
  | 'loaded'
  | 'unavailable_501'
  | 'auth_required_401'
  | 'forbidden_403'
  | 'conflict_409'
  | 'validation_400'
  | 'malformed_response'
  | 'network_error'
  | 'server_error';

export interface DistributionResourceState<TData> {
  readonly status: DistributionResourceStatus;
  readonly data: TData | null;
  readonly error: DistributionApiError | null;
  readonly requestId?: string;
  readonly fetchedAt: string | null;
  readonly sourceEndpoint: string;
}

export interface DistributionClientResponse<TData> {
  readonly data: TData;
  readonly statusCode: number;
  readonly requestId?: string;
  readonly fetchedAt: string;
}

export interface BoundedDistributionListQuery {
  readonly warehouseId?: string;
  readonly limit?: number;
  readonly cursor?: string;
}

/**
 * Read-only reference register of the 9 mutation routes permanently blocked
 * by P3.7.10 (`403 PRODUCTION_MUTATION_BLOCKED` / `WAREHOUSE_POSTING_DISABLED`).
 * Intentionally has NO executable client request functions.
 */
export const BLOCKED_DISTRIBUTION_MUTATIONS: ReadonlyArray<{
  readonly path: string;
  readonly label: string;
  readonly guard: string;
}> = Object.freeze([
  { path: '/api/distribution/transfers/execute', label: 'Execute Transfer Posting', guard: 'WAREHOUSE_POSTING_DISABLED' },
  { path: '/api/distribution/receiving/post', label: 'Post Receiving Acceptance', guard: 'WAREHOUSE_POSTING_DISABLED' },
  { path: '/api/distribution/inventory/post', label: 'Post Inventory Movement', guard: 'WAREHOUSE_POSTING_DISABLED' },
  { path: '/api/distribution/reservations/commit', label: 'Commit Reservation', guard: 'HIGH-01 / Production Blocker A & B' },
  { path: '/api/distribution/vehicles/handover/commit', label: 'Commit Vehicle Handover', guard: 'WAREHOUSE_POSTING_DISABLED' },
  { path: '/api/distribution/vehicles/unload/post', label: 'Post Vehicle Unloading', guard: 'WAREHOUSE_POSTING_DISABLED' },
  { path: '/api/distribution/returns/post', label: 'Post Customer Returns', guard: 'WAREHOUSE_POSTING_DISABLED' },
  { path: '/api/distribution/quarantine/release', label: 'Release Quarantined Stock', guard: 'WAREHOUSE_POSTING_DISABLED' },
  { path: '/api/distribution/custody/confirm-physical', label: 'Confirm Physical Custody', guard: 'WAREHOUSE_POSTING_DISABLED' },
]);

export const MAX_DISTRIBUTION_PAGE_LIMIT = 100;
export const DEFAULT_DISTRIBUTION_PAGE_LIMIT = 25;

// ============================================================================
// Structured Error Class & Honest Classification
// ============================================================================

export class DistributionApiError extends Error {
  readonly statusCode: number;
  readonly apiCode: ApiErrorCode | 'NETWORK_ERROR' | 'ABORTED' | 'MALFORMED_RESPONSE';
  readonly reasonCode?: string;
  readonly requestId?: string;
  readonly details?: Readonly<Record<string, string | number | boolean | null>>;

  constructor(params: {
    message: string;
    statusCode: number;
    apiCode: ApiErrorCode | 'NETWORK_ERROR' | 'ABORTED' | 'MALFORMED_RESPONSE';
    reasonCode?: string;
    requestId?: string;
    details?: Readonly<Record<string, string | number | boolean | null>>;
  }) {
    super(params.message);
    this.name = 'DistributionApiError';
    this.statusCode = params.statusCode;
    this.apiCode = params.apiCode;
    this.reasonCode = params.reasonCode;
    this.requestId = params.requestId;
    this.details = params.details;
  }
}

export function isDistributionAbortedError(err: unknown): boolean {
  if (err instanceof DistributionApiError && err.apiCode === 'ABORTED') return true;
  return err instanceof Error && err.name === 'AbortError';
}

export function classifyDistributionErrorStatus(
  err: DistributionApiError,
): Exclude<DistributionResourceStatus, 'idle' | 'loading' | 'loaded'> {
  if (err.apiCode === 'MALFORMED_RESPONSE') return 'malformed_response';
  if (err.apiCode === 'NETWORK_ERROR' || err.statusCode === 0) return 'network_error';
  if (err.statusCode === 501 || err.apiCode === ApiErrorCode.NotImplemented) return 'unavailable_501';
  if (err.statusCode === 401 || err.apiCode === ApiErrorCode.Unauthorized) return 'auth_required_401';
  if (err.statusCode === 403 || err.apiCode === ApiErrorCode.Forbidden) return 'forbidden_403';
  if (err.statusCode === 409 || err.apiCode === ApiErrorCode.Conflict) return 'conflict_409';
  if (
    err.statusCode === 400 ||
    err.statusCode === 413 ||
    err.statusCode === 422 ||
    err.apiCode === ApiErrorCode.BadRequest
  ) {
    return 'validation_400';
  }
  return 'server_error';
}

export function formatDistributionErrorMessage(err: unknown): string {
  if (!(err instanceof DistributionApiError)) {
    return err instanceof Error ? err.message : 'An unexpected distribution API error occurred.';
  }

  if (err.apiCode === 'ABORTED') return 'Request cancelled.';
  if (err.apiCode === 'NETWORK_ERROR') {
    return `Unable to reach the distribution API: ${err.message}`;
  }
  if (err.apiCode === 'MALFORMED_RESPONSE') {
    return 'Received a malformed response from the distribution API. Data is marked unavailable rather than zero.';
  }
  if (err.statusCode === 401) {
    return 'Authentication required (HTTP 401). Sign in through verified server-side authentication to view distribution data.';
  }
  if (err.statusCode === 403) {
    if (err.reasonCode === 'WAREHOUSE_ACCESS_UNAVAILABLE') {
      return 'Warehouse authorization scope is unavailable on the server (HTTP 403, MW-GAP-10). Access fails closed.';
    }
    if (err.reasonCode === 'AI_EXECUTION_DENIED') {
      return 'AI actors are permanently prohibited from human approvals, inspections, handovers, and physical confirmations (HTTP 403).';
    }
    if (err.reasonCode === 'PRODUCTION_MUTATION_BLOCKED') {
      return 'Blocked mutation (HTTP 403): WAREHOUSE_POSTING_DISABLED, Production Blocker A, Production Blocker B, and HIGH-01 remain active.';
    }
    if (
      err.reasonCode === 'CROSS_TENANT_CONTEXT_MISMATCH' ||
      err.reasonCode === 'CROSS_TENANT_REFERENCE_REJECTED' ||
      err.reasonCode === 'TENANT_BODY_FORBIDDEN'
    ) {
      return 'Tenant boundary mismatch rejected by the server (HTTP 403).';
    }
    return err.message || 'Access denied by server authorization policy (HTTP 403).';
  }
  if (err.statusCode === 501) {
    return err.message || 'Authoritative persistent data source is not yet configured on the server (HTTP 501).';
  }
  if (err.statusCode === 409) {
    return err.message || 'Conflict or stale planning evidence detected (HTTP 409). Replanning or review required.';
  }
  if (err.statusCode === 413) {
    return 'Request payload exceeded the server size limit (HTTP 413).';
  }
  if (err.statusCode === 400 || err.statusCode === 422) {
    return err.message || `Validation failed (HTTP ${err.statusCode}).`;
  }
  if (err.statusCode >= 500) {
    return 'The server encountered an internal error while serving this distribution request.';
  }
  return err.message || 'Distribution request failed.';
}

export function createIdleResourceState<TData>(
  sourceEndpoint: string,
): DistributionResourceState<TData> {
  return {
    status: 'idle',
    data: null,
    error: null,
    fetchedAt: null,
    sourceEndpoint,
  };
}

export function createLoadingResourceState<TData>(
  sourceEndpoint: string,
): DistributionResourceState<TData> {
  return {
    status: 'loading',
    data: null,
    error: null,
    fetchedAt: null,
    sourceEndpoint,
  };
}

export function resourceStateFromError<TData>(
  sourceEndpoint: string,
  err: unknown,
): DistributionResourceState<TData> {
  const apiErr =
    err instanceof DistributionApiError
      ? err
      : new DistributionApiError({
          message: formatDistributionErrorMessage(err),
          statusCode: 0,
          apiCode: 'NETWORK_ERROR',
        });
  return {
    status: classifyDistributionErrorStatus(apiErr),
    data: null,
    error: apiErr,
    requestId: apiErr.requestId,
    fetchedAt: null,
    sourceEndpoint,
  };
}

// ============================================================================
// Envelope Validation & Core Fetch Helper
// ============================================================================

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isValidApiEnvelope(value: unknown): value is ApiResponse<unknown> {
  if (!isPlainRecord(value)) return false;
  if (typeof value.ok !== 'boolean') return false;
  if (value.ok === true) {
    return 'data' in value && value.data !== undefined && value.data !== null;
  }
  if (!isPlainRecord(value.error)) return false;
  return typeof value.error.code === 'string' && typeof value.error.message === 'string';
}

function sanitizeQueryString(query?: BoundedDistributionListQuery): string {
  if (!query) return '';
  const params = new URLSearchParams();
  if (query.warehouseId && query.warehouseId.trim().length > 0) {
    params.set('warehouseId', query.warehouseId.trim());
  }
  if (query.limit !== undefined) {
    const clamped = Math.max(1, Math.min(MAX_DISTRIBUTION_PAGE_LIMIT, Math.trunc(query.limit)));
    if (Number.isFinite(clamped)) {
      params.set('limit', String(clamped));
    }
  }
  if (query.cursor && query.cursor.trim().length > 0) {
    params.set('cursor', query.cursor.trim());
  }
  const encoded = params.toString();
  return encoded.length > 0 ? `?${encoded}` : '';
}

/**
 * Strips any accidental `x-tenant-id` header from caller options so the UI
 * never injects client-selected tenant identity.
 */
function stripUntrustedTenantHeaders(
  raw?: Readonly<Record<string, string>>,
): Record<string, string> {
  const out: Record<string, string> = {};
  if (!raw) return out;
  for (const [k, v] of Object.entries(raw)) {
    if (k.toLowerCase() === 'x-tenant-id') continue;
    out[k] = v;
  }
  return out;
}

async function requestDistributionJson<TData>(
  path: string,
  init: RequestInit,
  options: DistributionClientOptions = {},
  validator?: (raw: unknown) => raw is TData,
): Promise<DistributionClientResponse<TData>> {
  const fetchFn = options.fetchImpl ?? globalThis.fetch;
  const baseUrl = options.baseUrl ?? '';
  const headers: Record<string, string> = {
    ...stripUntrustedTenantHeaders(options.headers),
    ...stripUntrustedTenantHeaders(init.headers as Record<string, string> | undefined),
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
      throw new DistributionApiError({
        message: 'Request cancelled.',
        statusCode: 0,
        apiCode: 'ABORTED',
      });
    }
    throw new DistributionApiError({
      message: err instanceof Error ? err.message : 'Network error reaching distribution API.',
      statusCode: 0,
      apiCode: 'NETWORK_ERROR',
    });
  }

  const headerRequestId = response.headers.get('x-request-id') ?? undefined;
  let parsedRaw: unknown;
  try {
    parsedRaw = await response.json();
  } catch {
    throw new DistributionApiError({
      message:
        response.status >= 500
          ? 'The server encountered an internal error.'
          : `Unexpected non-JSON response (HTTP ${response.status}).`,
      statusCode: response.status,
      apiCode: response.ok ? 'MALFORMED_RESPONSE' : ApiErrorCode.InternalError,
      requestId: headerRequestId,
    });
  }

  if (!isValidApiEnvelope(parsedRaw)) {
    throw new DistributionApiError({
      message: 'Distribution API returned an invalid response envelope.',
      statusCode: response.status,
      apiCode: 'MALFORMED_RESPONSE',
      requestId: headerRequestId,
    });
  }

  if (!response.ok || !parsedRaw.ok) {
    const errBody = !parsedRaw.ok ? parsedRaw.error : undefined;
    const details = errBody?.details;
    const rawReason = details?.reasonCode;
    throw new DistributionApiError({
      message: errBody?.message ?? `Distribution API responded with HTTP ${response.status}.`,
      statusCode: response.status,
      apiCode: errBody?.code ?? ApiErrorCode.InternalError,
      reasonCode: typeof rawReason === 'string' ? rawReason : undefined,
      requestId: parsedRaw.meta?.requestId ?? headerRequestId,
      details,
    });
  }

  if (validator && !validator(parsedRaw.data)) {
    throw new DistributionApiError({
      message: 'Distribution API payload did not match expected contract shape.',
      statusCode: response.status,
      apiCode: 'MALFORMED_RESPONSE',
      requestId: parsedRaw.meta?.requestId ?? headerRequestId,
    });
  }

  return {
    data: parsedRaw.data as TData,
    statusCode: response.status,
    requestId: parsedRaw.meta?.requestId ?? headerRequestId,
    fetchedAt: new Date().toISOString(),
  };
}

// ============================================================================
// Lightweight Typed DTOs (matching P3.7.10 response envelopes honestly)
// ============================================================================

export interface PagedOperationalEnvelope<TItem> {
  readonly items: readonly TItem[];
  readonly total: number;
  readonly limit: number;
  readonly nextCursor?: string | null;
  readonly source?: string;
  readonly asOf?: string;
  readonly freshness?: string;
}

export interface AdvisoryFreshnessResult {
  readonly planId: string;
  readonly warehouseId: string;
  readonly fresh: boolean;
  readonly fingerprintMatches: boolean;
  readonly revisionMatches: boolean;
  readonly requiresReplanning: boolean;
  readonly isAdvisoryOnly: true;
}

export interface GenericAdvisoryResult {
  readonly ok?: boolean;
  readonly outcome?: string;
  readonly isAdvisoryOnly?: boolean;
  readonly isInventoryPosted?: boolean;
  readonly isProvisionalOffline?: boolean;
  readonly overwritesAuthoritativeOnlineState?: boolean;
  readonly allConserved?: boolean;
  readonly warehousePostingEnabled?: boolean;
  readonly [key: string]: unknown;
}

function isPagedEnvelope(raw: unknown): raw is PagedOperationalEnvelope<Record<string, unknown>> {
  return isPlainRecord(raw) && Array.isArray(raw.items) && typeof raw.total === 'number';
}

function isAdvisoryObject(raw: unknown): raw is GenericAdvisoryResult {
  return isPlainRecord(raw);
}

function isFreshnessResult(raw: unknown): raw is AdvisoryFreshnessResult {
  return (
    isPlainRecord(raw) &&
    typeof raw.planId === 'string' &&
    typeof raw.warehouseId === 'string' &&
    typeof raw.fresh === 'boolean'
  );
}

// ============================================================================
// A. Verified Persistent Read Routes (currently honest HTTP 501)
// ============================================================================

export function listTransferPlans(
  query?: BoundedDistributionListQuery,
  options?: DistributionClientOptions,
) {
  return requestDistributionJson<PagedOperationalEnvelope<Record<string, unknown>>>(
    `/api/distribution/planning/transfers${sanitizeQueryString(query)}`,
    { method: 'GET' },
    options,
    isPagedEnvelope,
  );
}

export function getTransferById(
  transferId: string,
  query?: Pick<BoundedDistributionListQuery, 'warehouseId'>,
  options?: DistributionClientOptions,
) {
  return requestDistributionJson<Record<string, unknown>>(
    `/api/distribution/transfers/${encodeURIComponent(transferId)}${sanitizeQueryString(query)}`,
    { method: 'GET' },
    options,
    (raw): raw is Record<string, unknown> => isPlainRecord(raw),
  );
}

export function listInTransitCustody(
  query?: BoundedDistributionListQuery,
  options?: DistributionClientOptions,
) {
  return requestDistributionJson<PagedOperationalEnvelope<Record<string, unknown>>>(
    `/api/distribution/custody/in-transit${sanitizeQueryString(query)}`,
    { method: 'GET' },
    options,
    isPagedEnvelope,
  );
}

export function listReceivingExceptions(
  query?: BoundedDistributionListQuery,
  options?: DistributionClientOptions,
) {
  return requestDistributionJson<PagedOperationalEnvelope<Record<string, unknown>>>(
    `/api/distribution/receiving/exceptions${sanitizeQueryString(query)}`,
    { method: 'GET' },
    options,
    isPagedEnvelope,
  );
}

export function getVehicleCustody(
  vehicleRefId: string,
  query?: Pick<BoundedDistributionListQuery, 'warehouseId'>,
  options?: DistributionClientOptions,
) {
  return requestDistributionJson<Record<string, unknown>>(
    `/api/distribution/vehicles/${encodeURIComponent(vehicleRefId)}/custody${sanitizeQueryString(query)}`,
    { method: 'GET' },
    options,
    (raw): raw is Record<string, unknown> => isPlainRecord(raw),
  );
}

export function getDiagnosticsDomain(
  domain: DistributionDiagnosticDomain,
  query?: BoundedDistributionListQuery,
  options?: DistributionClientOptions,
) {
  return requestDistributionJson<PagedOperationalEnvelope<Record<string, unknown>>>(
    `/api/distribution/diagnostics/${encodeURIComponent(domain)}${sanitizeQueryString(query)}`,
    { method: 'GET' },
    options,
    isPagedEnvelope,
  );
}

// ============================================================================
// B. Verified Advisory Evaluation & Coordination Routes (Non-Mutating POST)
// ============================================================================

function postAdvisory<TData = GenericAdvisoryResult>(
  path: string,
  body: Record<string, unknown>,
  options?: DistributionClientOptions,
  validator: (raw: unknown) => raw is TData = isAdvisoryObject as (raw: unknown) => raw is TData,
) {
  return requestDistributionJson<TData>(
    path,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    },
    options,
    validator,
  );
}

export function evaluateReplenishmentApi(
  body: { readonly warehouseId: string; readonly input: Record<string, unknown> },
  options?: DistributionClientOptions,
) {
  return postAdvisory('/api/distribution/planning/replenishment', body, options);
}

export function evaluateTransferPlanApi(
  body: {
    readonly sourceWarehouseId: string;
    readonly destinationWarehouseId: string;
    readonly input: Record<string, unknown>;
  },
  options?: DistributionClientOptions,
) {
  return postAdvisory('/api/distribution/planning/transfers', body, options);
}

export function evaluateBatchFefoApi(
  body: { readonly warehouseId: string; readonly input: Record<string, unknown> },
  options?: DistributionClientOptions,
) {
  return postAdvisory('/api/distribution/planning/batch-fefo', body, options);
}

export function buildPlanningDiagnosticsApi(
  body: { readonly warehouseIds: readonly string[]; readonly input: Record<string, unknown> },
  options?: DistributionClientOptions,
) {
  return postAdvisory('/api/distribution/planning/diagnostics', body, options);
}

export function validatePlanFreshnessApi(
  body: {
    readonly warehouseId: string;
    readonly planId: string;
    readonly expectedFingerprint: string;
    readonly currentSnapshotRevision: string;
    readonly planSnapshotRevision: string;
    readonly planPayload?: unknown;
  },
  options?: DistributionClientOptions,
) {
  return postAdvisory<AdvisoryFreshnessResult>(
    '/api/distribution/planning/freshness/validate',
    body,
    options,
    isFreshnessResult,
  );
}

export function coordinateTransferApi(
  body: {
    readonly sourceWarehouseId: string;
    readonly destinationWarehouseId: string;
    readonly request: Record<string, unknown>;
  },
  options?: DistributionClientOptions,
) {
  return postAdvisory('/api/distribution/transfers/coordinate', body, options);
}

export function coordinateInTransitCustodyApi(
  body: {
    readonly sourceWarehouseId: string;
    readonly destinationWarehouseId: string;
    readonly request: Record<string, unknown>;
  },
  options?: DistributionClientOptions,
) {
  return postAdvisory('/api/distribution/custody/in-transit/coordinate', body, options);
}

export function validateCrossLocationConsistencyApi(
  body: { readonly warehouseIds: readonly string[]; readonly input: Record<string, unknown> },
  options?: DistributionClientOptions,
) {
  return postAdvisory('/api/distribution/custody/consistency', body, options);
}

export function coordinateReceivingApi(
  body: { readonly destinationWarehouseId: string; readonly request: Record<string, unknown> },
  options?: DistributionClientOptions,
) {
  return postAdvisory('/api/distribution/receiving/coordinate', body, options);
}

export function coordinateInspectionApi(
  body: { readonly destinationWarehouseId: string; readonly request: Record<string, unknown> },
  options?: DistributionClientOptions,
) {
  return postAdvisory('/api/distribution/receiving/inspection/coordinate', body, options);
}

export function reconcileReceivingApi(
  body: { readonly destinationWarehouseId: string; readonly request: Record<string, unknown> },
  options?: DistributionClientOptions,
) {
  return postAdvisory('/api/distribution/receiving/reconcile', body, options);
}

export function planVanLoadApi(
  body: { readonly warehouseId: string; readonly request: Record<string, unknown> },
  options?: DistributionClientOptions,
) {
  return postAdvisory('/api/distribution/van-loads/plan', body, options);
}

export function validateVanLoadApi(
  body: { readonly warehouseId: string; readonly params: Record<string, unknown> },
  options?: DistributionClientOptions,
) {
  return postAdvisory('/api/distribution/van-loads/validate', body, options);
}

export function validateVehicleIdentitiesApi(
  body: { readonly warehouseIds: readonly string[]; readonly request: Record<string, unknown> },
  options?: DistributionClientOptions,
) {
  return postAdvisory('/api/distribution/vehicles/identities/validate', body, options);
}

export function coordinateVehicleCustodyApi(
  body: {
    readonly sourceWarehouseId: string;
    readonly destinationWarehouseId?: string | null;
    readonly request: Record<string, unknown>;
  },
  options?: DistributionClientOptions,
) {
  return postAdvisory('/api/distribution/vehicles/custody/coordinate', body, options);
}

export function coordinateVehicleHandoverApi(
  body: { readonly warehouseId: string; readonly request: Record<string, unknown> },
  options?: DistributionClientOptions,
) {
  return postAdvisory('/api/distribution/vehicles/handover/coordinate', body, options);
}

export function coordinateVehicleDeliveriesApi(
  body: { readonly warehouseId: string; readonly request: Record<string, unknown> },
  options?: DistributionClientOptions,
) {
  return postAdvisory('/api/distribution/vehicles/deliveries/coordinate', body, options);
}

export function coordinateVehicleReturnsApi(
  body: { readonly warehouseId: string; readonly request: Record<string, unknown> },
  options?: DistributionClientOptions,
) {
  return postAdvisory('/api/distribution/vehicles/returns/coordinate', body, options);
}

export function coordinateVehicleUnloadApi(
  body: { readonly destinationWarehouseId: string; readonly request: Record<string, unknown> },
  options?: DistributionClientOptions,
) {
  return postAdvisory('/api/distribution/vehicles/unload/coordinate', body, options);
}

export function reconcileVehicleStockApi(
  body: { readonly warehouseId: string; readonly items: readonly Record<string, unknown>[] },
  options?: DistributionClientOptions,
) {
  return postAdvisory('/api/distribution/vehicles/reconcile', body, options);
}

export function revalidateOfflineVehicleOpApi(
  body: { readonly warehouseId: string; readonly request: Record<string, unknown> },
  options?: DistributionClientOptions,
) {
  return postAdvisory('/api/distribution/vehicles/offline/revalidate', body, options);
}

export function reconcileDiagnosticsApi(
  body: { readonly warehouseIds: readonly string[]; readonly input: Record<string, unknown> },
  options?: DistributionClientOptions,
) {
  return postAdvisory('/api/distribution/diagnostics/reconcile', body, options);
}
