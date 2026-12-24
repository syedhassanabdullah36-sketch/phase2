/**
 * Typed frontend REST client for the P3.9.11 `/api/cost-intelligence` boundary.
 *
 * Security, honesty & precision invariants:
 * - Exclusively consumes documented read-only `/api/cost-intelligence/*` routes.
 * - Never sends client-selected `x-tenant-id` headers, role claims, or bypass flags.
 * - Exposes ZERO executable helpers for the 5 permanently blocked mutation,
 *   policy-activation, write-off, journal, or posting routes (HTTP 403).
 * - Never fabricates valuation, revenue, COGS, gross-margin, or loss KPIs on
 *   501, 401, 403, 400, 500, malformed JSON, or network errors.
 * - Never auto-retries requests.
 * - Preserves exact server-provided BigInt decimal strings without coercion.
 */

import { ApiErrorCode, type ApiResponse } from '../shared/index.ts';
import { RequestGuard, type TaxonomyClientOptions } from './taxonomyClient.ts';

export { RequestGuard };
export type CostIntelligenceClientOptions = TaxonomyClientOptions;

export const COST_INTELLIGENCE_ENDPOINTS = Object.freeze({
  status: '/api/cost-intelligence/status',
  liveValuation: '/api/cost-intelligence/valuation',
  liveCogsMargin: '/api/cost-intelligence/cogs-margin',
  liveReturnsDamage: '/api/cost-intelligence/returns-damage',
  evaluateValuation: '/api/cost-intelligence/valuation/evaluate',
  evaluateCogsMargin: '/api/cost-intelligence/cogs-margin/evaluate',
  reconcileReturnsDamage: '/api/cost-intelligence/returns-damage/reconcile',
} as const);

/**
 * Read-only registry of permanently blocked P3.9.11 mutation routes (HTTP 403).
 * Intentionally provides ZERO executable client functions.
 */
export const BLOCKED_COST_MUTATIONS: ReadonlyArray<{
  readonly path: string;
  readonly labelEn: string;
  readonly labelUr: string;
  readonly guard: string;
}> = Object.freeze([
  {
    path: '/api/cost-intelligence/policy/activate',
    labelEn: 'Activate Costing Policy',
    labelUr: 'لاگت کی پالیسی فعال کرنا',
    guard: 'PRODUCTION_MUTATION_BLOCKED / POLICY_ACTIVATION_BLOCKED',
  },
  {
    path: '/api/cost-intelligence/valuation/post',
    labelEn: 'Post Inventory Valuation',
    labelUr: 'انوینٹری ویلیوایشن پوسٹنگ',
    guard: 'PRODUCTION_MUTATION_BLOCKED / WAREHOUSE_POSTING_DISABLED',
  },
  {
    path: '/api/cost-intelligence/cogs/post',
    labelEn: 'Post COGS Entries',
    labelUr: 'COGS اندراجات کی پوسٹنگ',
    guard: 'PRODUCTION_MUTATION_BLOCKED / WAREHOUSE_POSTING_DISABLED',
  },
  {
    path: '/api/cost-intelligence/write-offs',
    labelEn: 'Post Damage / Expiry Write-Offs',
    labelUr: 'نقصان یا میعاد ختم رائٹ آف',
    guard: 'PRODUCTION_MUTATION_BLOCKED / DURABLE_PERSISTENCE_BLOCKED',
  },
  {
    path: '/api/cost-intelligence/journals',
    labelEn: 'Create Financial Journal Entries',
    labelUr: 'مالی جرنل اندراجات',
    guard: 'PRODUCTION_MUTATION_BLOCKED / DURABLE_PERSISTENCE_BLOCKED',
  },
]);

export type CostResourceStatus =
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

export interface CostResourceState<TData> {
  readonly status: CostResourceStatus;
  readonly data: TData | null;
  readonly error: CostIntelligenceApiError | null;
  readonly requestId?: string;
  readonly fetchedAt: string | null;
  readonly sourceEndpoint: string;
}

export interface CostClientResponse<TData> {
  readonly data: TData;
  readonly statusCode: number;
  readonly requestId?: string;
  readonly fetchedAt: string;
}

export interface CostApiNonClaims {
  readonly isReadOnlyEvaluation?: boolean;
  readonly liveDatabaseBacked?: boolean;
  readonly isPersisted?: boolean;
  readonly durablePersistenceStatus?: string;
  readonly costingPolicyActivated?: boolean;
  readonly financialPostingEnabled?: boolean;
  readonly isInventoryPosted?: boolean;
  readonly warehousePostingEnabled?: boolean;
  readonly isConcurrencySafeAcrossCallers?: boolean;
  readonly authoritativeIdempotencyBacked?: boolean;
  readonly mwGap10PersistedAuthResolved?: boolean;
  readonly financialRbacRatified?: boolean;
  readonly auditPersisted?: boolean;
}

export interface CostStatusPayload {
  readonly capabilities?: {
    readonly supportedReadOnlyEvaluations?: ReadonlyArray<{
      readonly method: string;
      readonly path: string;
      readonly engine: string;
      readonly mode: string;
    }>;
    readonly unavailableLiveReads?: readonly string[];
    readonly blockedMutations?: readonly string[];
  };
  readonly nonClaims?: CostApiNonClaims;
  readonly openBlockers?: readonly string[];
}

export interface CostEvaluationEnvelope {
  readonly ok: boolean;
  readonly valuation?: Record<string, unknown> | null;
  readonly report?: Record<string, unknown> | null;
  readonly reconciliation?: Record<string, unknown> | null;
  readonly findings?: readonly Record<string, unknown>[];
  readonly truncatedFindingCount?: number;
  readonly nonClaims?: Record<string, unknown>;
  readonly apiNonClaims?: CostApiNonClaims;
  readonly [key: string]: unknown;
}

export interface LiveCostReadQuery {
  readonly productId?: string;
  readonly warehouseId?: string;
  readonly batchId?: string;
}

export class CostIntelligenceApiError extends Error {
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
    this.name = 'CostIntelligenceApiError';
    this.statusCode = params.statusCode;
    this.apiCode = params.apiCode;
    this.reasonCode = params.reasonCode;
    this.requestId = params.requestId;
    this.details = params.details;
  }
}

export function isCostAbortedError(err: unknown): boolean {
  if (err instanceof CostIntelligenceApiError && err.apiCode === 'ABORTED') return true;
  return err instanceof Error && err.name === 'AbortError';
}

export function classifyCostErrorStatus(
  err: CostIntelligenceApiError,
): Exclude<CostResourceStatus, 'idle' | 'loading' | 'loaded'> {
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

export function formatCostErrorMessage(err: unknown): string {
  if (!(err instanceof CostIntelligenceApiError)) {
    return err instanceof Error
      ? err.message
      : 'An unexpected error occurred while contacting the cost intelligence API.';
  }

  if (err.apiCode === 'ABORTED') return 'Request cancelled.';
  if (err.apiCode === 'NETWORK_ERROR') {
    return `Unable to reach the cost intelligence API: ${err.message}`;
  }
  if (err.apiCode === 'MALFORMED_RESPONSE') {
    return 'Received an invalid or partial response from the cost intelligence API. Missing metrics are marked unavailable rather than zero.';
  }
  if (err.statusCode === 401) {
    return 'Authentication required (HTTP 401). Sign in through verified server-side authentication to access cost intelligence.';
  }
  if (err.statusCode === 403) {
    if (err.reasonCode === 'WAREHOUSE_ACCESS_UNAVAILABLE') {
      return 'Warehouse authorization scope is unavailable on the server (HTTP 403, MW-GAP-10). Access fails closed.';
    }
    if (err.reasonCode === 'WAREHOUSE_ACCESS_DENIED') {
      return 'Access to one or more referenced warehouses was denied by the server allowlist (HTTP 403).';
    }
    if (err.reasonCode === 'PERMISSION_DENIED') {
      const reqPerm = err.details?.requiredPermission;
      return typeof reqPerm === 'string'
        ? `Missing required permission "${reqPerm}" (HTTP 403). Role names alone do not grant access.`
        : 'Insufficient permission for the requested cost intelligence operation (HTTP 403).';
    }
    if (
      err.reasonCode === 'CROSS_TENANT_CONTEXT_MISMATCH' ||
      err.reasonCode === 'CROSS_TENANT_REFERENCE_REJECTED' ||
      err.reasonCode === 'TENANT_BODY_FORBIDDEN'
    ) {
      return 'Tenant boundary mismatch rejected by the server (HTTP 403).';
    }
    if (err.reasonCode === 'POLICY_ACTIVATION_BLOCKED') {
      return 'Costing-policy activation is permanently blocked (HTTP 403). Policy envelope must remain non-activated.';
    }
    if (err.reasonCode === 'PRODUCTION_MUTATION_BLOCKED') {
      return 'Operation permanently blocked (HTTP 403): durable persistence and financial posting are unavailable.';
    }
    return err.message || 'Access denied by server authorization policy (HTTP 403).';
  }
  if (err.statusCode === 501) {
    return (
      err.message ||
      'Live persisted cost-layer, valuation, and sales-ledger reads are not implemented (HTTP 501).'
    );
  }
  if (err.statusCode === 413) {
    return 'Request payload exceeded the server size limit (HTTP 413).';
  }
  if (err.statusCode === 400 || err.statusCode === 422) {
    return err.message || `Validation failed (HTTP ${err.statusCode}).`;
  }
  if (err.statusCode >= 500) {
    return 'The server encountered an internal error while handling this cost intelligence request.';
  }
  return err.message || 'Cost intelligence API request failed.';
}

export function createIdleCostState<TData>(sourceEndpoint: string): CostResourceState<TData> {
  return {
    status: 'idle',
    data: null,
    error: null,
    fetchedAt: null,
    sourceEndpoint,
  };
}

export function createLoadingCostState<TData>(sourceEndpoint: string): CostResourceState<TData> {
  return {
    status: 'loading',
    data: null,
    error: null,
    fetchedAt: null,
    sourceEndpoint,
  };
}

export function costStateFromError<TData>(
  sourceEndpoint: string,
  err: unknown,
): CostResourceState<TData> {
  const apiErr =
    err instanceof CostIntelligenceApiError
      ? err
      : new CostIntelligenceApiError({
          message: formatCostErrorMessage(err),
          statusCode: 0,
          apiCode: 'NETWORK_ERROR',
        });
  return {
    status: classifyCostErrorStatus(apiErr),
    data: null,
    error: apiErr,
    requestId: apiErr.requestId,
    fetchedAt: null,
    sourceEndpoint,
  };
}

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

function isValidCostStatus(value: unknown): value is CostStatusPayload {
  if (!isPlainRecord(value)) return false;
  return (
    isPlainRecord(value.capabilities) ||
    isPlainRecord(value.nonClaims) ||
    Array.isArray(value.openBlockers)
  );
}

function isValidCostEvaluation(value: unknown): value is CostEvaluationEnvelope {
  if (!isPlainRecord(value)) return false;
  return typeof value.ok === 'boolean';
}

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

function buildLiveReadQueryString(query?: LiveCostReadQuery): string {
  if (!query) return '';
  const params = new URLSearchParams();
  if (query.productId && query.productId.trim().length > 0) {
    params.set('productId', query.productId.trim());
  }
  if (query.warehouseId && query.warehouseId.trim().length > 0) {
    params.set('warehouseId', query.warehouseId.trim());
  }
  if (query.batchId && query.batchId.trim().length > 0) {
    params.set('batchId', query.batchId.trim());
  }
  const encoded = params.toString();
  return encoded.length > 0 ? `?${encoded}` : '';
}

async function requestCostJson<TData>(
  path: string,
  init: RequestInit,
  options: CostIntelligenceClientOptions = {},
  validator?: (raw: unknown) => raw is TData,
): Promise<CostClientResponse<TData>> {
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
      throw new CostIntelligenceApiError({
        message: 'Request cancelled.',
        statusCode: 0,
        apiCode: 'ABORTED',
      });
    }
    throw new CostIntelligenceApiError({
      message: err instanceof Error ? err.message : 'Network error reaching cost intelligence API.',
      statusCode: 0,
      apiCode: 'NETWORK_ERROR',
    });
  }

  const headerRequestId = response.headers.get('x-request-id') ?? undefined;
  let parsedRaw: unknown;
  try {
    parsedRaw = await response.json();
  } catch {
    throw new CostIntelligenceApiError({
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
    throw new CostIntelligenceApiError({
      message: 'Cost intelligence API returned an invalid response envelope.',
      statusCode: response.status,
      apiCode: 'MALFORMED_RESPONSE',
      requestId: headerRequestId,
    });
  }

  if (!response.ok || !parsedRaw.ok) {
    const errBody = !parsedRaw.ok ? parsedRaw.error : undefined;
    const details = errBody?.details;
    const rawReason = details?.reasonCode;
    throw new CostIntelligenceApiError({
      message: errBody?.message ?? `Cost intelligence API responded with HTTP ${response.status}.`,
      statusCode: response.status,
      apiCode: errBody?.code ?? ApiErrorCode.InternalError,
      reasonCode: typeof rawReason === 'string' ? rawReason : undefined,
      requestId: parsedRaw.meta?.requestId ?? headerRequestId,
      details,
    });
  }

  if (validator && !validator(parsedRaw.data)) {
    throw new CostIntelligenceApiError({
      message: 'Cost intelligence API payload did not match expected contract shape.',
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

function postCostEvaluation(
  path: string,
  body: Record<string, unknown>,
  options?: CostIntelligenceClientOptions,
) {
  return requestCostJson<CostEvaluationEnvelope>(
    path,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    },
    options,
    isValidCostEvaluation,
  );
}

// ============================================================================
// A. Capability Manifest & Honest 501 Live-Read Endpoints
// ============================================================================

export function getCostIntelligenceStatus(options?: CostIntelligenceClientOptions) {
  return requestCostJson<CostStatusPayload>(
    COST_INTELLIGENCE_ENDPOINTS.status,
    { method: 'GET' },
    options,
    isValidCostStatus,
  );
}

export function getLiveValuation(
  query?: LiveCostReadQuery,
  options?: CostIntelligenceClientOptions,
) {
  return requestCostJson<Record<string, unknown>>(
    `${COST_INTELLIGENCE_ENDPOINTS.liveValuation}${buildLiveReadQueryString(query)}`,
    { method: 'GET' },
    options,
    isPlainRecord,
  );
}

export function getLiveCogsMargin(
  query?: LiveCostReadQuery,
  options?: CostIntelligenceClientOptions,
) {
  return requestCostJson<Record<string, unknown>>(
    `${COST_INTELLIGENCE_ENDPOINTS.liveCogsMargin}${buildLiveReadQueryString(query)}`,
    { method: 'GET' },
    options,
    isPlainRecord,
  );
}

export function getLiveReturnsDamage(
  query?: LiveCostReadQuery,
  options?: CostIntelligenceClientOptions,
) {
  return requestCostJson<Record<string, unknown>>(
    `${COST_INTELLIGENCE_ENDPOINTS.liveReturnsDamage}${buildLiveReadQueryString(query)}`,
    { method: 'GET' },
    options,
    isPlainRecord,
  );
}

// ============================================================================
// B. Supported Read-Only Snapshot Evaluation Endpoints (Non-Mutating POST)
// ============================================================================

export function evaluateValuationApi(
  body: Record<string, unknown>,
  options?: CostIntelligenceClientOptions,
) {
  return postCostEvaluation(COST_INTELLIGENCE_ENDPOINTS.evaluateValuation, body, options);
}

export function evaluateCogsMarginApi(
  body: Record<string, unknown>,
  options?: CostIntelligenceClientOptions,
) {
  return postCostEvaluation(COST_INTELLIGENCE_ENDPOINTS.evaluateCogsMargin, body, options);
}

export function reconcileReturnsDamageApi(
  body: Record<string, unknown>,
  options?: CostIntelligenceClientOptions,
) {
  return postCostEvaluation(COST_INTELLIGENCE_ENDPOINTS.reconcileReturnsDamage, body, options);
}
