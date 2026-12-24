/**
 * Typed frontend REST client for the P3.8.10 `/api/intelligence` boundary.
 *
 * Security, honesty & precision invariants:
 * - Exclusively consumes verified `/api/intelligence/*` endpoints (zero bypasses).
 * - Never sends client-selected `tenantId`, `targetTenantId`, `x-tenant-id`,
 *   `roleIds`, `permissions`, `principal`, or bypass flags.
 * - Exposes ZERO executable helpers for the 7 permanently blocked persistence,
 *   mutation, or approval execution routes (`403 PRODUCTION_MUTATION_BLOCKED`).
 * - Never fabricates operational rows, zero KPIs, historical trends, or healthy
 *   states on `501`, `401`, `403`, `400`, `500`, malformed JSON, or network error.
 * - Never auto-retries requests.
 * - Preserves exact decimal/scaled integer quantity & paisa strings (BigInt-safe;
 *   never coerces large integers to JS `number`).
 */

import { ApiErrorCode, type ApiResponse } from '../shared/index.ts';
import {
  RequestGuard,
  TenantScopedCache,
  type TaxonomyClientOptions,
} from './taxonomyClient.ts';
import { formatScaledInventoryQuantity } from './inventoryClient.ts';

export { RequestGuard, TenantScopedCache, formatScaledInventoryQuantity };

export type IntelligenceClientOptions = TaxonomyClientOptions;

export type IntelligenceResourceStatus =
  | 'idle'
  | 'loading'
  | 'loaded'
  | 'unavailable_501'
  | 'auth_required_401'
  | 'forbidden_403'
  | 'validation_400'
  | 'malformed_response'
  | 'network_error'
  | 'server_error';

export interface IntelligenceResourceState<TData> {
  readonly status: IntelligenceResourceStatus;
  readonly data: TData | null;
  readonly error: IntelligenceApiError | null;
  readonly requestId?: string;
  readonly fetchedAt: string | null;
  readonly sourceEndpoint: string;
}

export interface IntelligenceClientResponse<TData> {
  readonly data: TData;
  readonly statusCode: number;
  readonly requestId?: string;
  readonly fetchedAt: string;
}

export interface IntelligenceNonClaims {
  readonly isReadOnlyEvaluation?: boolean;
  readonly isAdvisoryOnly?: boolean;
  readonly isPersisted?: boolean;
  readonly durablePersistenceStatus?: string;
  readonly isInventoryPosted?: boolean;
  readonly warehousePostingEnabled?: boolean;
  readonly isConcurrencySafeAcrossCallers?: boolean;
  readonly authoritativeIdempotencyBacked?: boolean;
  readonly mwGap10PersistedAuthResolved?: boolean;
  readonly insightSpecificRbacRatified?: boolean;
  readonly forecastBacktestStatus?: string;
}

export interface IntelligenceEvaluationEnvelope {
  readonly ok?: boolean;
  readonly status?: string;
  readonly decision?: string;
  readonly outcome?: string;
  readonly reasonCode?: string;
  readonly nonClaims?: IntelligenceNonClaims;
  readonly findings?: readonly Record<string, unknown>[];
  readonly limitations?: readonly string[];
  readonly [key: string]: unknown;
}

export interface BoundedIntelligenceListQuery {
  readonly warehouseId?: string;
  readonly state?: string;
  readonly actionType?: string;
  readonly limit?: number;
  readonly cursor?: string;
}

/**
 * Read-only register of the 7 persistence / mutation / execution routes
 * permanently blocked by P3.8.10 (`403 PRODUCTION_MUTATION_BLOCKED`).
 * Intentionally has ZERO executable client functions.
 */
export const BLOCKED_INTELLIGENCE_MUTATIONS: ReadonlyArray<{
  readonly path: string;
  readonly labelEn: string;
  readonly labelUr: string;
  readonly guard: string;
}> = Object.freeze([
  {
    path: '/api/intelligence/insights',
    labelEn: 'Create or Persist Insight',
    labelUr: 'بصیرت محفوظ کرنا',
    guard: 'DURABLE_PERSISTENCE_BLOCKED',
  },
  {
    path: '/api/intelligence/insights/:insightId/acknowledge',
    labelEn: 'Acknowledge Insight (Persist)',
    labelUr: 'بصیرت کی تصدیق (محفوظ)',
    guard: 'DURABLE_PERSISTENCE_BLOCKED / WAREHOUSE_POSTING_DISABLED',
  },
  {
    path: '/api/intelligence/insights/:insightId/resolve',
    labelEn: 'Resolve Insight (Persist)',
    labelUr: 'بصیرت کا حل (محفوظ)',
    guard: 'DURABLE_PERSISTENCE_BLOCKED / WAREHOUSE_POSTING_DISABLED',
  },
  {
    path: '/api/intelligence/insights/:insightId/dismiss',
    labelEn: 'Dismiss Insight (Persist)',
    labelUr: 'بصیرت مسترد کرنا (محفوظ)',
    guard: 'DURABLE_PERSISTENCE_BLOCKED / WAREHOUSE_POSTING_DISABLED',
  },
  {
    path: '/api/intelligence/insights/:insightId/supersede',
    labelEn: 'Supersede Insight (Persist)',
    labelUr: 'بصیرت تبدیل کرنا (محفوظ)',
    guard: 'DURABLE_PERSISTENCE_BLOCKED / WAREHOUSE_POSTING_DISABLED',
  },
  {
    path: '/api/intelligence/recommendations/execute',
    labelEn: 'Execute Recommendation',
    labelUr: 'سفارش پر عمل درآمد',
    guard: 'WAREHOUSE_POSTING_DISABLED / Blocker A & B',
  },
  {
    path: '/api/intelligence/approvals/execute',
    labelEn: 'Execute Approval',
    labelUr: 'منظوری پر عمل درآمد',
    guard: 'WAREHOUSE_POSTING_DISABLED / HIGH-01',
  },
]);

export const MAX_INTELLIGENCE_PAGE_LIMIT = 100;
export const DEFAULT_INTELLIGENCE_PAGE_LIMIT = 25;

// ============================================================================
// Structured Error Class & Honest Classification
// ============================================================================

export class IntelligenceApiError extends Error {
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
    this.name = 'IntelligenceApiError';
    this.statusCode = params.statusCode;
    this.apiCode = params.apiCode;
    this.reasonCode = params.reasonCode;
    this.requestId = params.requestId;
    this.details = params.details;
  }
}

export function isIntelligenceAbortedError(err: unknown): boolean {
  if (err instanceof IntelligenceApiError && err.apiCode === 'ABORTED') return true;
  return err instanceof Error && err.name === 'AbortError';
}

export function classifyIntelligenceErrorStatus(
  err: IntelligenceApiError,
): Exclude<IntelligenceResourceStatus, 'idle' | 'loading' | 'loaded'> {
  if (err.apiCode === 'MALFORMED_RESPONSE') return 'malformed_response';
  if (err.apiCode === 'NETWORK_ERROR' || err.statusCode === 0) return 'network_error';
  if (err.statusCode === 501 || err.apiCode === ApiErrorCode.NotImplemented) return 'unavailable_501';
  if (err.statusCode === 401 || err.apiCode === ApiErrorCode.Unauthorized) return 'auth_required_401';
  if (err.statusCode === 403 || err.apiCode === ApiErrorCode.Forbidden) return 'forbidden_403';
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

export function formatIntelligenceErrorMessage(err: unknown): string {
  if (!(err instanceof IntelligenceApiError)) {
    return err instanceof Error
      ? err.message
      : 'An unexpected error occurred while contacting the intelligence API.';
  }

  if (err.apiCode === 'ABORTED') return 'Request cancelled.';
  if (err.apiCode === 'NETWORK_ERROR') {
    return `Unable to reach the intelligence API: ${err.message}`;
  }
  if (err.apiCode === 'MALFORMED_RESPONSE') {
    return 'Received an invalid or partial response from the intelligence API. Values are marked unavailable rather than zero.';
  }
  if (err.statusCode === 401) {
    return 'Authentication required (HTTP 401). Sign in through verified server-side authentication to access inventory intelligence.';
  }
  if (err.statusCode === 403) {
    if (err.reasonCode === 'WAREHOUSE_ACCESS_UNAVAILABLE') {
      return 'Warehouse authorization scope is unavailable on the server (HTTP 403, MW-GAP-10). Access fails closed.';
    }
    if (err.reasonCode === 'WAREHOUSE_ACCESS_DENIED') {
      return 'Access to one or more referenced warehouses was denied by the server allowlist (HTTP 403).';
    }
    if (err.reasonCode === 'AI_EXECUTION_DENIED') {
      return 'AI actors are prohibited from lifecycle transitions, approvals, and mutating actions (HTTP 403).';
    }
    if (err.reasonCode === 'PERMISSION_DENIED') {
      const reqPerm = err.details?.requiredPermission;
      return typeof reqPerm === 'string'
        ? `Missing required permission "${reqPerm}" (HTTP 403). Role names alone do not grant access.`
        : 'Insufficient permission for the requested intelligence operation (HTTP 403).';
    }
    if (
      err.reasonCode === 'CROSS_TENANT_CONTEXT_MISMATCH' ||
      err.reasonCode === 'CROSS_TENANT_REFERENCE_REJECTED' ||
      err.reasonCode === 'TENANT_BODY_FORBIDDEN'
    ) {
      return 'Tenant boundary mismatch rejected by the server (HTTP 403).';
    }
    if (err.reasonCode === 'PRODUCTION_MUTATION_BLOCKED') {
      return 'Operation permanently blocked (HTTP 403): durable insight persistence is unavailable and WAREHOUSE_POSTING_DISABLED remains active.';
    }
    return err.message || 'Access denied by server authorization policy (HTTP 403).';
  }
  if (err.statusCode === 501) {
    return err.message || 'Durable insight persistence is not implemented in this repository (HTTP 501).';
  }
  if (err.statusCode === 413) {
    return 'Request payload exceeded the server size limit (HTTP 413).';
  }
  if (err.statusCode === 400 || err.statusCode === 422) {
    return err.message || `Validation failed (HTTP ${err.statusCode}).`;
  }
  if (err.statusCode >= 500) {
    return 'The server encountered an internal error while handling this intelligence request.';
  }
  return err.message || 'Intelligence API request failed.';
}

export function createIdleIntelligenceState<TData>(
  sourceEndpoint: string,
): IntelligenceResourceState<TData> {
  return {
    status: 'idle',
    data: null,
    error: null,
    fetchedAt: null,
    sourceEndpoint,
  };
}

export function createLoadingIntelligenceState<TData>(
  sourceEndpoint: string,
): IntelligenceResourceState<TData> {
  return {
    status: 'loading',
    data: null,
    error: null,
    fetchedAt: null,
    sourceEndpoint,
  };
}

export function intelligenceStateFromError<TData>(
  sourceEndpoint: string,
  err: unknown,
): IntelligenceResourceState<TData> {
  const apiErr =
    err instanceof IntelligenceApiError
      ? err
      : new IntelligenceApiError({
          message: formatIntelligenceErrorMessage(err),
          statusCode: 0,
          apiCode: 'NETWORK_ERROR',
        });
  return {
    status: classifyIntelligenceErrorStatus(apiErr),
    data: null,
    error: apiErr,
    requestId: apiErr.requestId,
    fetchedAt: null,
    sourceEndpoint,
  };
}

// ============================================================================
// Envelope Validation & Secure Fetch Transport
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

function isValidEvaluationObject(value: unknown): value is IntelligenceEvaluationEnvelope {
  if (!isPlainRecord(value)) return false;
  // Require at least one recognizable P3.8 contract field so partial garbage fails closed.
  return (
    typeof value.ok === 'boolean' ||
    typeof value.status === 'string' ||
    typeof value.decision === 'string' ||
    typeof value.outcome === 'string'
  );
}

function sanitizeQueryString(query?: BoundedIntelligenceListQuery): string {
  if (!query) return '';
  const params = new URLSearchParams();
  if (query.warehouseId && query.warehouseId.trim().length > 0) {
    params.set('warehouseId', query.warehouseId.trim());
  }
  if (query.state && query.state.trim().length > 0) {
    params.set('state', query.state.trim());
  }
  if (query.actionType && query.actionType.trim().length > 0) {
    params.set('actionType', query.actionType.trim());
  }
  if (query.limit !== undefined) {
    const clamped = Math.max(1, Math.min(MAX_INTELLIGENCE_PAGE_LIMIT, Math.trunc(query.limit)));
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
 * Strips any accidental `x-tenant-id` header so client code never attempts
 * to override verified server-derived tenant identity.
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

async function requestIntelligenceJson<TData>(
  path: string,
  init: RequestInit,
  options: IntelligenceClientOptions = {},
  validator?: (raw: unknown) => raw is TData,
): Promise<IntelligenceClientResponse<TData>> {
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
      throw new IntelligenceApiError({
        message: 'Request cancelled.',
        statusCode: 0,
        apiCode: 'ABORTED',
      });
    }
    throw new IntelligenceApiError({
      message: err instanceof Error ? err.message : 'Network error reaching intelligence API.',
      statusCode: 0,
      apiCode: 'NETWORK_ERROR',
    });
  }

  const headerRequestId = response.headers.get('x-request-id') ?? undefined;
  let parsedRaw: unknown;
  try {
    parsedRaw = await response.json();
  } catch {
    throw new IntelligenceApiError({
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
    throw new IntelligenceApiError({
      message: 'Intelligence API returned an invalid response envelope.',
      statusCode: response.status,
      apiCode: 'MALFORMED_RESPONSE',
      requestId: headerRequestId,
    });
  }

  if (!response.ok || !parsedRaw.ok) {
    const errBody = !parsedRaw.ok ? parsedRaw.error : undefined;
    const details = errBody?.details;
    const rawReason = details?.reasonCode;
    throw new IntelligenceApiError({
      message: errBody?.message ?? `Intelligence API responded with HTTP ${response.status}.`,
      statusCode: response.status,
      apiCode: errBody?.code ?? ApiErrorCode.InternalError,
      reasonCode: typeof rawReason === 'string' ? rawReason : undefined,
      requestId: parsedRaw.meta?.requestId ?? headerRequestId,
      details,
    });
  }

  if (validator && !validator(parsedRaw.data)) {
    throw new IntelligenceApiError({
      message: 'Intelligence API payload did not match expected contract shape.',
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

function postIntelligenceEvaluation(
  path: string,
  body: Record<string, unknown>,
  options?: IntelligenceClientOptions,
) {
  return requestIntelligenceJson<IntelligenceEvaluationEnvelope>(
    path,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    },
    options,
    isValidEvaluationObject,
  );
}

// ============================================================================
// A. Unbacked Persistent Read Routes (currently honest HTTP 501)
// ============================================================================

export function listInsights(
  query?: BoundedIntelligenceListQuery,
  options?: IntelligenceClientOptions,
) {
  return requestIntelligenceJson<Record<string, unknown>>(
    `/api/intelligence/insights${sanitizeQueryString(query)}`,
    { method: 'GET' },
    options,
    isPlainRecord,
  );
}

export function getInsightById(
  insightId: string,
  query?: Pick<BoundedIntelligenceListQuery, 'warehouseId'>,
  options?: IntelligenceClientOptions,
) {
  return requestIntelligenceJson<Record<string, unknown>>(
    `/api/intelligence/insights/${encodeURIComponent(insightId)}${sanitizeQueryString(query)}`,
    { method: 'GET' },
    options,
    isPlainRecord,
  );
}

export function getInsightHistory(
  insightId: string,
  query?: Pick<BoundedIntelligenceListQuery, 'warehouseId' | 'limit' | 'cursor'>,
  options?: IntelligenceClientOptions,
) {
  return requestIntelligenceJson<Record<string, unknown>>(
    `/api/intelligence/insights/${encodeURIComponent(insightId)}/history${sanitizeQueryString(query)}`,
    { method: 'GET' },
    options,
    isPlainRecord,
  );
}

export function listRecommendations(
  query?: Pick<BoundedIntelligenceListQuery, 'warehouseId' | 'actionType' | 'limit' | 'cursor'>,
  options?: IntelligenceClientOptions,
) {
  return requestIntelligenceJson<Record<string, unknown>>(
    `/api/intelligence/recommendations${sanitizeQueryString(query)}`,
    { method: 'GET' },
    options,
    isPlainRecord,
  );
}

// ============================================================================
// B. Read-Only Caller-Supplied Evaluation Routes (Non-Mutating POST)
// ============================================================================

export function validateEvidenceApi(
  body: Record<string, unknown>,
  options?: IntelligenceClientOptions,
) {
  return postIntelligenceEvaluation('/api/intelligence/evidence/validate', body, options);
}

export function evaluateDemandProfileApi(
  body: Record<string, unknown>,
  options?: IntelligenceClientOptions,
) {
  return postIntelligenceEvaluation('/api/intelligence/demand/profile', body, options);
}

export function evaluateDemandForecastApi(
  body: Record<string, unknown>,
  options?: IntelligenceClientOptions,
) {
  return postIntelligenceEvaluation('/api/intelligence/demand/forecast', body, options);
}

export function evaluateStockHealthApi(
  body: Record<string, unknown>,
  options?: IntelligenceClientOptions,
) {
  return postIntelligenceEvaluation('/api/intelligence/stock-health/evaluate', body, options);
}

export function evaluateExpiryRiskApi(
  body: Record<string, unknown>,
  options?: IntelligenceClientOptions,
) {
  return postIntelligenceEvaluation('/api/intelligence/expiry-risk/evaluate', body, options);
}

export function evaluateDeadStockExcessApi(
  body: Record<string, unknown>,
  options?: IntelligenceClientOptions,
) {
  return postIntelligenceEvaluation('/api/intelligence/dead-stock-excess/evaluate', body, options);
}

export function evaluateWarehouseIntelligenceApi(
  body: Record<string, unknown>,
  options?: IntelligenceClientOptions,
) {
  return postIntelligenceEvaluation('/api/intelligence/warehouse/evaluate', body, options);
}

export function evaluateRecommendationsApi(
  body: Record<string, unknown>,
  options?: IntelligenceClientOptions,
) {
  return postIntelligenceEvaluation('/api/intelligence/recommendations/evaluate', body, options);
}

export function deriveInsightIdentityApi(
  body: Record<string, unknown>,
  options?: IntelligenceClientOptions,
) {
  return postIntelligenceEvaluation('/api/intelligence/lifecycle/identity', body, options);
}

export function classifyInsightUpdateApi(
  body: Record<string, unknown>,
  options?: IntelligenceClientOptions,
) {
  return postIntelligenceEvaluation('/api/intelligence/lifecycle/classify-update', body, options);
}

export function evaluateInsightExpirationApi(
  body: Record<string, unknown>,
  options?: IntelligenceClientOptions,
) {
  return postIntelligenceEvaluation('/api/intelligence/lifecycle/expiration/evaluate', body, options);
}

export function evaluateInsightTransitionApi(
  body: Record<string, unknown>,
  options?: IntelligenceClientOptions,
) {
  return postIntelligenceEvaluation('/api/intelligence/lifecycle/transition/evaluate', body, options);
}
