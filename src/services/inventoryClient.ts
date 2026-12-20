/**
 * Typed frontend REST client for the deterministic Inventory Core APIs
 * (/api/inventory).
 *
 * Security, precision & compatibility invariants:
 * - Backend API remains strictly authoritative for authentication, tenant
 *   isolation, RBAC, opening-stock eligibility, negative-stock enforcement,
 *   reversal rules, idempotency, and projection reconciliation.
 * - Never fabricates mock fallback data, fake balances, or spoofed `x-tenant-id`
 *   headers. Never auto-retries mutations.
 * - All authoritative quantities remain scaled integer / decimal strings
 *   (QUANTITY_SCALE = 1000, BigInt arithmetic via `src/shared/quantity.ts`).
 *   Never coerces quantities to JS `number`.
 * - Inherits safe compatibility with the `:` identifier discrepancy between
 *   `src/shared/catalogue.ts` (allows `:`) and `server/middleware/requestContext.ts`
 *   (omits `:`): client-generated Idempotency-Key tokens reuse
 *   `generateIdempotencyKey` (`[a-zA-Z0-9._-]+`, no colons), while opaque
 *   server IDs are passed verbatim with `encodeURIComponent` and never renamed.
 * - Intentionally omits unsupported `POST /availability-transfers` (501) and
 *   non-existent projection repair routes.
 */

import {
  ApiErrorCode,
  BatchLifecycleStatus,
  ExpiryBoundaryPolicy,
  ExpiryClassification,
  InventoryErrorCode,
  InventoryReferenceType,
  InventoryTransactionType,
  MAX_INVENTORY_SCALED_QUANTITY,
  StockBucket,
  StockMovementDirection,
  parseScaledQuantity,
  scaledQuantityFromInteger,
  scaledQuantityToString,
  serializeScaledQuantity,
  validateIsoDateOnly,
  type ApiResponse,
  type BatchId,
  type BatchLinkedMovementRef,
  type BatchProjectionCompleteness,
  type BatchProjectionCompletenessStatus,
  type ProductBatchRecord,
  type ProductId,
  type StockBalanceRecord,
  type StockMovementId,
  type StockMovementRecord,
  type StockTransactionRecord,
  type UnitId,
  type UnprojectedCommittedBatchRef,
} from '../shared/index.ts';

export type {
  BatchProjectionCompleteness,
  BatchProjectionCompletenessStatus,
  UnprojectedCommittedBatchRef,
};
import {
  RequestGuard,
  TenantScopedCache,
  generateIdempotencyKey,
  type RequestGuardToken,
  type TaxonomyClientOptions,
} from './taxonomyClient.ts';

export {
  RequestGuard,
  TenantScopedCache,
  generateIdempotencyKey,
  type RequestGuardToken,
};

export type InventoryClientOptions = TaxonomyClientOptions;

export interface InventoryPageResult<TItem> {
  readonly items: readonly TItem[];
  readonly total: number;
  readonly limit: number;
  readonly offset: number;
}

export interface ProjectionSyncOutcome {
  readonly status: 'synced' | 'failed' | 'not_configured';
  readonly syncedProductIds: readonly string[];
  readonly error: string | null;
}

export interface BatchProjectionSyncOutcome {
  readonly status: 'synced' | 'failed' | 'not_configured';
  readonly syncedBatches: readonly { readonly productId: string; readonly batchId: string }[];
  readonly error: string | null;
}

export interface InventoryMutationResult {
  readonly lifecycleStage: 'posted';
  readonly replayed: boolean;
  readonly transaction: StockTransactionRecord;
  readonly movements: readonly StockMovementRecord[];
  /** Present on batch-linked postings (omitted/empty for unbatched P3.3 posts). */
  readonly batchLegs?: readonly BatchLinkedMovementRef[];
  readonly eventPublishError: string | null;
  readonly projectionSync: ProjectionSyncOutcome;
  /** Present strictly when batch legs were committed (omitted on unbatched P3.3 posts). */
  readonly batchProjectionSync?: BatchProjectionSyncOutcome;
}

/**
 * Explicit 6-state transaction lifecycle representation for P3.4.8 posting &
 * reversal workflows. Never conflates failed projection sync with ledger
 * rollback, and never hides uncertain network/5xx outcomes.
 */
export type MutationLifecycleState =
  | 'not_submitted'
  | 'pending'
  | 'rejected_before_commit'
  | 'committed_synced'
  | 'committed_sync_incomplete'
  | 'outcome_unknown';

export interface ClassifiedMutationOutcome {
  readonly state: MutationLifecycleState;
  readonly summary: string;
  readonly shouldRetainIdempotencyKey: boolean;
}

export function classifyCommittedMutation(result: InventoryMutationResult): ClassifiedMutationOutcome {
  const productOk = result.projectionSync.status === 'synced';
  const batchSync = result.batchProjectionSync;
  const batchOk = batchSync === undefined || batchSync.status === 'synced';

  if (productOk && batchOk) {
    return {
      state: 'committed_synced',
      summary: result.replayed
        ? 'Idempotent replay returned existing committed transaction; derived projections are synchronized.'
        : 'Ledger transaction committed and derived projections are synchronized.',
      shouldRetainIdempotencyKey: false,
    };
  }

  return {
    state: 'committed_sync_incomplete',
    summary:
      'Ledger transaction committed authoritatively (NOT rolled back), but derived projection synchronization failed or is unconfigured. Do not re-post; verify via reconciliation.',
    shouldRetainIdempotencyKey: false,
  };
}

export function classifyMutationFailure(err: unknown): ClassifiedMutationOutcome {
  if (err instanceof InventoryApiError) {
    if (
      err.apiCode === 'NETWORK_ERROR' ||
      err.apiCode === 'ABORTED' ||
      err.statusCode === 0 ||
      err.statusCode >= 500 && err.statusCode !== 501
    ) {
      return {
        state: 'outcome_unknown',
        summary:
          'Transaction outcome is unknown (connection lost, timed out, or server error). Do NOT assume it failed and do NOT start a new operation yet — verify ledger history or retry safely with the same Idempotency-Key.',
        shouldRetainIdempotencyKey: true,
      };
    }

    return {
      state: 'rejected_before_commit',
      summary: formatInventoryErrorMessage(err),
      shouldRetainIdempotencyKey: err.statusCode !== 409,
    };
  }

  return {
    state: 'outcome_unknown',
    summary:
      'Transaction outcome is unknown due to an unexpected client or transport failure. Verify ledger history before creating a new operation.',
    shouldRetainIdempotencyKey: true,
  };
}

export interface ProjectedStockBalanceDto extends StockBalanceRecord {
  readonly projectionName: string;
  readonly projectionSchemaVersion: number;
  readonly lastProcessedMovementId: StockMovementId | null;
  readonly lastProcessedSequence: string | null;
  readonly processedMovementCount: number;
  readonly lastRebuildId: string | null;
  readonly lastRebuildSourceMaxSequence: string | null;
  readonly lastRepairReason: string | null;
}

export interface ProductAvailabilityDto {
  readonly tenantId: string;
  readonly productId: ProductId;
  readonly exists: boolean;
  readonly baseUnitId: string | null;
  readonly availableQty: string | null;
  readonly unavailableQty: string | null;
  readonly onHandQty: string | null;
  readonly isZeroBalance: boolean | null;
  readonly requestedQty: string | null;
  readonly hasSufficientAvailability: boolean | null;
  readonly shortfallQty: string | null;
  readonly asOfSequence: string | null;
  readonly projectionSchemaVersion: number | null;
}

export type ReconciliationDiscrepancyCode =
  | 'MISSING_PROJECTION'
  | 'MISSING_MOVEMENTS'
  | 'DUPLICATE_PROCESSING'
  | 'UNEXPECTED_MOVEMENT'
  | 'BUCKET_MISMATCH_AVAILABLE'
  | 'BUCKET_MISMATCH_UNAVAILABLE'
  | 'ON_HAND_MISMATCH'
  | 'INVALID_NEGATIVE_QUANTITY'
  | 'STALE_CHECKPOINT'
  | 'PROJECTION_VERSION_MISMATCH';

export interface ReconciliationDiscrepancyDto {
  readonly code: ReconciliationDiscrepancyCode;
  readonly tenantId: string;
  readonly productId: ProductId;
  readonly message: string;
  readonly expected: string | null;
  readonly actual: string | null;
  /** Exact BigInt difference string (`actual - expected`) when numeric. */
  readonly difference: string | null;
}

export interface ProductReconciliationReportDto {
  readonly ok: boolean;
  readonly tenantId: string;
  readonly productId: ProductId;
  readonly checkedAt: string;
  readonly projectionSchemaVersion: number | null;
  readonly ledgerMovementCount: number;
  readonly ledgerMaxSequence: string | null;
  readonly ledgerAvailableQty: string;
  readonly ledgerUnavailableQty: string;
  readonly ledgerOnHandQty: string;
  readonly projectionMovementCount: number | null;
  readonly projectionLastSequence: string | null;
  readonly projectionAvailableQty: string | null;
  readonly projectionUnavailableQty: string | null;
  readonly projectionOnHandQty: string | null;
  readonly discrepancies: readonly ReconciliationDiscrepancyDto[];
}

export interface InventoryTransactionDetailDto {
  readonly transaction: StockTransactionRecord;
  readonly movements: readonly StockMovementRecord[];
}

export interface InventoryClientResponse<TData> {
  readonly data: TData;
  readonly idempotentReplay: boolean;
  readonly requestId?: string;
}

export interface BatchLegAllocationDto {
  readonly batchId: string;
  /** Strictly positive scaled integer string (QUANTITY_SCALE = 1000). */
  readonly quantity: string;
}

export interface InventoryMovementLineDto {
  readonly productId: string;
  readonly baseUnitId: string;
  /** Strictly positive scaled integer string (QUANTITY_SCALE = 1000). */
  readonly quantity: string;
  readonly bucket?: StockBucket;
  /** Optional batch allocations whose exact BigInt sum must equal `quantity`. */
  readonly batchAllocations?: readonly BatchLegAllocationDto[];
}

export interface InventoryAdjustmentLineDto extends InventoryMovementLineDto {
  readonly direction: StockMovementDirection;
}

export interface PostInventoryReceiptRequest {
  readonly referenceType?: InventoryReferenceType;
  readonly referenceId?: string | null;
  readonly reason?: string | null;
  readonly lines: readonly InventoryMovementLineDto[];
}

export interface PostInventoryIssueRequest {
  readonly referenceType?: InventoryReferenceType;
  readonly referenceId?: string | null;
  readonly reason?: string | null;
  readonly lines: readonly InventoryMovementLineDto[];
}

export interface PostInventoryAdjustmentRequest {
  readonly referenceType?: InventoryReferenceType;
  readonly referenceId?: string | null;
  readonly reason: string;
  readonly lines: readonly InventoryAdjustmentLineDto[];
}

export interface PostInventoryOpeningStockRequest {
  readonly referenceId?: string | null;
  readonly reason: string;
  readonly lines: readonly InventoryMovementLineDto[];
}

export interface ReverseInventoryTransactionRequest {
  readonly reason: string;
  readonly referenceId?: string | null;
}

export interface InventoryTransactionListQuery {
  readonly transactionType?: InventoryTransactionType;
  readonly limit?: number;
  readonly offset?: number;
}

export interface InventoryMovementListQuery {
  readonly productId?: string;
  readonly transactionId?: string;
  readonly limit?: number;
  readonly offset?: number;
}

const STRICT_UNSIGNED_DECIMAL_PATTERN = /^\d+(?:\.\d{1,3})?$/;
const STRICT_SCALED_INT_PATTERN = /^[+-]?\d+$/;

/**
 * Strictly parse a user-entered positive decimal quantity (max 3 decimal places,
 * no signs, no scientific notation, no JS float math) into a canonical scaled
 * integer string (QUANTITY_SCALE = 1000).
 */
export function parsePositiveDecimalToScaledString(
  raw: string,
): { readonly valid: true; readonly scaled: string; readonly decimal: string } | { readonly valid: false; readonly message: string } {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return { valid: false, message: 'Quantity is required.' };
  }
  if (!STRICT_UNSIGNED_DECIMAL_PATTERN.test(trimmed)) {
    return {
      valid: false,
      message: 'Quantity must be a positive decimal with up to 3 decimal places (digits only, no signs or exponents).',
    };
  }
  let parsed: ReturnType<typeof parseScaledQuantity>;
  try {
    parsed = parseScaledQuantity(trimmed);
  } catch (err) {
    return {
      valid: false,
      message: err instanceof Error ? err.message : 'Invalid quantity format.',
    };
  }
  if (parsed <= 0n) {
    return { valid: false, message: 'Quantity must be strictly greater than zero.' };
  }
  if (parsed > MAX_INVENTORY_SCALED_QUANTITY) {
    return {
      valid: false,
      message: `Quantity exceeds maximum supported scaled value (${MAX_INVENTORY_SCALED_QUANTITY.toString()}).`,
    };
  }
  return {
    valid: true,
    scaled: serializeScaledQuantity(parsed),
    decimal: scaledQuantityToString(parsed),
  };
}

/**
 * Format an authoritative scaled integer string (QUANTITY_SCALE = 1000) into
 * canonical fixed-3-decimal display text using exact BigInt arithmetic.
 */
export function formatScaledInventoryQuantity(raw: string | null | undefined): string {
  if (raw === null || raw === undefined || raw.length === 0) {
    return '—';
  }
  const trimmed = raw.trim();
  if (!STRICT_SCALED_INT_PATTERN.test(trimmed)) {
    return raw;
  }
  return scaledQuantityToString(scaledQuantityFromInteger(trimmed));
}

export class InventoryApiError extends Error {
  readonly statusCode: number;
  readonly apiCode: ApiErrorCode | 'NETWORK_ERROR' | 'ABORTED';
  readonly inventoryCode?: string;
  readonly requestId?: string;
  readonly details?: Readonly<Record<string, string | number | boolean | null>>;

  constructor(params: {
    message: string;
    statusCode: number;
    apiCode: ApiErrorCode | 'NETWORK_ERROR' | 'ABORTED';
    inventoryCode?: string;
    requestId?: string;
    details?: Readonly<Record<string, string | number | boolean | null>>;
  }) {
    super(params.message);
    this.name = 'InventoryApiError';
    this.statusCode = params.statusCode;
    this.apiCode = params.apiCode;
    this.inventoryCode = params.inventoryCode;
    this.requestId = params.requestId;
    this.details = params.details;
  }
}

export function isInventoryAbortedError(err: unknown): boolean {
  if (err instanceof InventoryApiError && err.apiCode === 'ABORTED') {
    return true;
  }
  return err instanceof Error && err.name === 'AbortError';
}

export function formatInventoryErrorMessage(err: unknown): string {
  if (!(err instanceof InventoryApiError)) {
    return err instanceof Error ? err.message : 'An unexpected error occurred.';
  }

  switch (err.inventoryCode) {
    case InventoryErrorCode.TenantMismatch:
      return 'Tenant context does not match the authorized account scope (HTTP 403).';
    case InventoryErrorCode.ProductNotEligible:
      return err.message || 'This product is not eligible for the requested inventory operation.';
    case InventoryErrorCode.OpeningStockAlreadyPosted:
      return 'Opening stock has already been posted for this product in the current tenant scope.';
    case InventoryErrorCode.AlreadyReversed:
      return 'This transaction has already been reversed and cannot be reversed again.';
    case InventoryErrorCode.ReversalNotAllowed:
      return err.message || 'This transaction cannot be reversed under current ledger rules.';
    case InventoryErrorCode.InsufficientStock:
    case InventoryErrorCode.NegativeStockForbidden:
      return err.message || 'Insufficient available stock: negative balances are prohibited by policy.';
    case InventoryErrorCode.BaseUnitMismatch:
      return err.message || 'Provided base unit ID does not match the trusted product base unit.';
    case InventoryErrorCode.BaseUnitUnresolved:
      return err.message || 'Product base unit could not be resolved. Configure active product packaging first.';
    case InventoryErrorCode.IdempotencyConflict:
      return 'This idempotency key was already used with a different request payload. Review and submit again.';
    case InventoryErrorCode.VersionConflict:
      return 'Concurrent update conflict detected. Refresh the latest state and retry.';
    case InventoryErrorCode.LifecycleBlocked:
      return err.message || 'Action blocked by governance or authorization policy (HTTP 403).';
    default:
      break;
  }

  switch (err.apiCode) {
    case ApiErrorCode.Unauthorized:
      return 'Authentication required: the Inventory API rejected this request (HTTP 401). Sign in via verified authentication middleware to access live inventory data.';
    case ApiErrorCode.Forbidden:
      return err.message || 'Access denied: you do not have permission to perform this inventory action (HTTP 403).';
    case ApiErrorCode.NotFound:
      return err.message || 'The requested inventory record was not found in the authorized tenant scope (HTTP 404).';
    case ApiErrorCode.IdempotencyRequired:
      return 'A valid Idempotency-Key header (no colons) is required for inventory mutations.';
    case ApiErrorCode.NotImplemented:
      return err.message || 'This inventory operation is not currently supported by the server (HTTP 501).';
    case ApiErrorCode.InternalError:
      return err.statusCode >= 500
        ? 'The server encountered an internal error. Please refresh and try again.'
        : err.message;
    case 'NETWORK_ERROR':
      return `Network error reaching Inventory API: ${err.message}`;
    case 'ABORTED':
      return 'Request was cancelled or timed out before a response was received.';
    default:
      if (err.statusCode === 422) {
        return err.message || 'The request was rejected due to invalid data (HTTP 422).';
      }
      return err.message;
  }
}

/**
 * Pure format check reusing `validateIsoDateOnly` (no UTC/local Date parsing).
 */
export function validateBusinessDateInput(
  raw: string,
  fieldLabel = 'Business date',
): { readonly valid: true; readonly date: string } | { readonly valid: false; readonly message: string } {
  const trimmed = raw.trim();
  const res = validateIsoDateOnly(trimmed, fieldLabel);
  if (!res.valid) {
    return { valid: false, message: res.message };
  }
  return { valid: true, date: res.value };
}

/**
 * Pure pre-submit form validation verifying that entered batch allocation
 * quantities sum exactly (BigInt) to the entered line quantity.
 * Server remains strictly authoritative for all balance/allocation checks.
 */
export function validateDraftBatchAllocationsSum(
  lineQuantityScaled: string,
  allocationScaledQuantities: readonly string[],
): { readonly valid: true } | { readonly valid: false; readonly message: string } {
  if (allocationScaledQuantities.length === 0) {
    return { valid: true };
  }
  if (allocationScaledQuantities.length > 100) {
    return {
      valid: false,
      message: 'Batch allocations cannot exceed 100 entries per movement line.',
    };
  }
  let sum = 0n;
  for (const qty of allocationScaledQuantities) {
    if (!/^\d+$/.test(qty) || BigInt(qty) <= 0n) {
      return { valid: false, message: 'Each batch allocation quantity must be a strictly positive integer.' };
    }
    sum += BigInt(qty);
  }
  if (!/^\d+$/.test(lineQuantityScaled)) {
    return { valid: false, message: 'Line quantity must be valid before checking batch allocations.' };
  }
  const lineQty = BigInt(lineQuantityScaled);
  if (sum !== lineQty) {
    return {
      valid: false,
      message: `Pre-submit check: batch allocation sum (${formatScaledInventoryQuantity(sum.toString())}) must equal line quantity (${formatScaledInventoryQuantity(lineQty.toString())}).`,
    };
  }
  return { valid: true };
}

function buildQuery(paramsObj: Record<string, string | number | undefined>): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(paramsObj)) {
    if (value === undefined) {
      continue;
    }
    params.set(key, String(value));
  }
  const encoded = params.toString();
  return encoded.length > 0 ? `?${encoded}` : '';
}

async function requestInventoryJson<TData>(
  path: string,
  init: RequestInit,
  options: InventoryClientOptions = {},
): Promise<InventoryClientResponse<TData>> {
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
      throw new InventoryApiError({
        message: 'Request cancelled.',
        statusCode: 0,
        apiCode: 'ABORTED',
      });
    }
    throw new InventoryApiError({
      message: err instanceof Error ? err.message : 'Network error reaching Inventory API.',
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
    throw new InventoryApiError({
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
    const rawInventoryCode = errBody?.details?.inventoryCode;
    throw new InventoryApiError({
      message: errBody?.message ?? `Inventory API responded with HTTP ${response.status}.`,
      statusCode: response.status,
      apiCode: errBody?.code ?? ApiErrorCode.InternalError,
      inventoryCode: typeof rawInventoryCode === 'string' ? rawInventoryCode : undefined,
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

function jsonMutationInit(body: unknown, idempotencyKey: string): RequestInit {
  return {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'idempotency-key': idempotencyKey,
    },
    body: JSON.stringify(body),
  };
}

// ============================================================================
// 1. Supported Ledger Mutations (NO availability-transfers, NO repair)
// ============================================================================

export function postInventoryReceipt(
  input: PostInventoryReceiptRequest,
  idempotencyKey: string,
  options?: InventoryClientOptions,
) {
  return requestInventoryJson<InventoryMutationResult>(
    '/api/inventory/receipts',
    jsonMutationInit(input, idempotencyKey),
    options,
  );
}

export function postInventoryIssue(
  input: PostInventoryIssueRequest,
  idempotencyKey: string,
  options?: InventoryClientOptions,
) {
  return requestInventoryJson<InventoryMutationResult>(
    '/api/inventory/issues',
    jsonMutationInit(input, idempotencyKey),
    options,
  );
}

export function postInventoryAdjustment(
  input: PostInventoryAdjustmentRequest,
  idempotencyKey: string,
  options?: InventoryClientOptions,
) {
  return requestInventoryJson<InventoryMutationResult>(
    '/api/inventory/adjustments',
    jsonMutationInit(input, idempotencyKey),
    options,
  );
}

export function postInventoryOpeningStock(
  input: PostInventoryOpeningStockRequest,
  idempotencyKey: string,
  options?: InventoryClientOptions,
) {
  return requestInventoryJson<InventoryMutationResult>(
    '/api/inventory/opening-stock',
    jsonMutationInit(input, idempotencyKey),
    options,
  );
}

export function reverseInventoryTransaction(
  originalTransactionId: string,
  input: ReverseInventoryTransactionRequest,
  idempotencyKey: string,
  options?: InventoryClientOptions,
) {
  return requestInventoryJson<InventoryMutationResult>(
    `/api/inventory/transactions/${encodeURIComponent(originalTransactionId)}/reverse`,
    jsonMutationInit(input, idempotencyKey),
    options,
  );
}

// ============================================================================
// 2. Read-Only Ledger History
// ============================================================================

export function listInventoryTransactions(
  query: InventoryTransactionListQuery = {},
  options?: InventoryClientOptions,
) {
  const qs = buildQuery({
    transactionType: query.transactionType,
    limit: query.limit,
    offset: query.offset,
  });
  return requestInventoryJson<InventoryPageResult<StockTransactionRecord>>(
    `/api/inventory/transactions${qs}`,
    { method: 'GET' },
    options,
  );
}

export function getInventoryTransaction(id: string, options?: InventoryClientOptions) {
  return requestInventoryJson<InventoryTransactionDetailDto>(
    `/api/inventory/transactions/${encodeURIComponent(id)}`,
    { method: 'GET' },
    options,
  );
}

export function listInventoryMovements(
  query: InventoryMovementListQuery = {},
  options?: InventoryClientOptions,
) {
  const qs = buildQuery({
    productId: query.productId && query.productId.trim().length > 0 ? query.productId.trim() : undefined,
    transactionId:
      query.transactionId && query.transactionId.trim().length > 0
        ? query.transactionId.trim()
        : undefined,
    limit: query.limit,
    offset: query.offset,
  });
  return requestInventoryJson<InventoryPageResult<StockMovementRecord>>(
    `/api/inventory/movements${qs}`,
    { method: 'GET' },
    options,
  );
}

export function getInventoryMovement(id: string, options?: InventoryClientOptions) {
  return requestInventoryJson<StockMovementRecord>(
    `/api/inventory/movements/${encodeURIComponent(id)}`,
    { method: 'GET' },
    options,
  );
}

// ============================================================================
// 3. Read-Only Balances, Availability & Reconciliation
// ============================================================================

export function getInventoryBalance(productId: string, options?: InventoryClientOptions) {
  return requestInventoryJson<ProjectedStockBalanceDto>(
    `/api/inventory/balances/${encodeURIComponent(productId)}`,
    { method: 'GET' },
    options,
  );
}

export function getInventoryAvailability(
  productId: string,
  requestedQtyScaled?: string,
  options?: InventoryClientOptions,
) {
  const qs = buildQuery({
    requestedQty:
      requestedQtyScaled && requestedQtyScaled.trim().length > 0
        ? requestedQtyScaled.trim()
        : undefined,
  });
  return requestInventoryJson<ProductAvailabilityDto>(
    `/api/inventory/availability/${encodeURIComponent(productId)}${qs}`,
    { method: 'GET' },
    options,
  );
}

export function getInventoryReconciliation(productId: string, options?: InventoryClientOptions) {
  return requestInventoryJson<ProductReconciliationReportDto>(
    `/api/inventory/reconciliation/${encodeURIComponent(productId)}`,
    { method: 'GET' },
    options,
  );
}

// ============================================================================
// 4. Read-Only Batch Identity, Balances, Traceability & Reconciliation (P3.4.7)
//    (Batch projection repair & quarantine/release mutations intentionally omitted.)
// ============================================================================

export interface BatchListResponseDto {
  readonly productId: ProductId;
  readonly items: readonly ProductBatchRecord[];
  readonly total: number;
}

export interface ProjectedBatchBalanceDto {
  readonly tenantId: string;
  readonly productId: ProductId;
  readonly batchId: BatchId;
  readonly baseUnitId: UnitId;
  /** Non-negative scaled integer string (QUANTITY_SCALE = 1000). */
  readonly availableQty: string;
  /** Non-negative scaled integer string (QUANTITY_SCALE = 1000). */
  readonly unavailableQty: string;
  /** Derived exact BigInt sum: availableQty + unavailableQty. */
  readonly onHandQty: string;
  readonly projectionName: string;
  readonly projectionSchemaVersion: number;
  readonly lastProcessedMovementId: StockMovementId | null;
  readonly lastProcessedSequence: string | null;
  readonly lastTransactionId: string | null;
  readonly processedMovementCount: number;
  readonly lastRebuildId: string | null;
  readonly lastRebuildSourceMaxSequence: string | null;
  readonly lastRepairReason: string | null;
  readonly version: number;
  readonly updatedAt: string;
  readonly updatedBy: string;
}

export interface BatchBalanceListResponseDto {
  readonly productId: ProductId;
  readonly items: readonly ProjectedBatchBalanceDto[];
  readonly total: number;
}

export interface BatchLegsResponseDto {
  readonly batchId?: BatchId;
  readonly transactionId?: string;
  readonly movementId?: StockMovementId;
  readonly items: readonly BatchLinkedMovementRef[];
  readonly total: number;
}

export type BatchReconciliationDiscrepancyCode =
  | 'MISSING_BATCH_PROJECTION'
  | 'UNEXPECTED_BATCH_PROJECTION'
  | 'MISSING_MOVEMENTS'
  | 'DUPLICATE_PROCESSING'
  | 'UNEXPECTED_MOVEMENT'
  | 'BUCKET_MISMATCH_AVAILABLE'
  | 'BUCKET_MISMATCH_UNAVAILABLE'
  | 'ON_HAND_MISMATCH'
  | 'INVALID_NEGATIVE_QUANTITY'
  | 'INVALID_CHECKPOINT'
  | 'STALE_CHECKPOINT'
  | 'SEQUENCE_GAP'
  | 'IDENTITY_MISMATCH'
  | 'PROJECTION_VERSION_MISMATCH'
  | 'PRODUCT_PROJECTION_MISSING'
  | 'AGGREGATE_AVAILABLE_MISMATCH'
  | 'AGGREGATE_UNAVAILABLE_MISMATCH'
  | 'AGGREGATE_ON_HAND_MISMATCH'
  | 'UNBATCHED_MOVEMENT_VARIANCE';

export interface BatchReconciliationDiscrepancyDto {
  readonly code: BatchReconciliationDiscrepancyCode;
  readonly tenantId: string;
  readonly productId: ProductId;
  readonly batchId: BatchId | null;
  readonly movementId: StockMovementId | null;
  readonly message: string;
  readonly expected: string | null;
  readonly actual: string | null;
  /** Exact BigInt difference string (`actual - expected`) when numeric. */
  readonly difference: string | null;
}

export interface BatchReconciliationReportDto {
  readonly ok: boolean;
  readonly tenantId: string;
  readonly productId: ProductId;
  readonly batchId: BatchId;
  readonly checkedAt: string;
  readonly projectionSchemaVersion: number | null;
  readonly ledgerLegCount: number;
  readonly ledgerMaxSequence: string | null;
  readonly ledgerAvailableQty: string;
  readonly ledgerUnavailableQty: string;
  readonly ledgerOnHandQty: string;
  readonly projectionMovementCount: number | null;
  readonly projectionLastSequence: string | null;
  readonly projectionAvailableQty: string | null;
  readonly projectionUnavailableQty: string | null;
  readonly projectionOnHandQty: string | null;
  readonly discrepancies: readonly BatchReconciliationDiscrepancyDto[];
}

export interface AggregateProductBatchReconciliationReportDto {
  readonly ok: boolean;
  readonly tenantId: string;
  readonly productId: ProductId;
  readonly checkedAt: string;
  readonly batchCount: number;
  readonly unbatchedMovementCount: number;
  readonly batchSumAvailableQty: string;
  readonly batchSumUnavailableQty: string;
  readonly batchSumOnHandQty: string;
  readonly ledgerProductAvailableQty: string;
  readonly ledgerProductUnavailableQty: string;
  readonly ledgerProductOnHandQty: string;
  readonly productProjectionAvailableQty: string | null;
  readonly productProjectionUnavailableQty: string | null;
  readonly productProjectionOnHandQty: string | null;
  readonly batchReports: readonly BatchReconciliationReportDto[];
  readonly discrepancies: readonly BatchReconciliationDiscrepancyDto[];
}

export function listProductBatches(productId: string, options?: InventoryClientOptions) {
  const qs = buildQuery({ productId: productId.trim() });
  return requestInventoryJson<BatchListResponseDto>(
    `/api/inventory/batches${qs}`,
    { method: 'GET' },
    options,
  );
}

export function getBatchRecord(batchId: string, options?: InventoryClientOptions) {
  return requestInventoryJson<ProductBatchRecord>(
    `/api/inventory/batches/${encodeURIComponent(batchId)}`,
    { method: 'GET' },
    options,
  );
}

export function getBatchBalance(
  batchId: string,
  productId: string,
  options?: InventoryClientOptions,
) {
  const qs = buildQuery({ productId: productId.trim() });
  return requestInventoryJson<ProjectedBatchBalanceDto>(
    `/api/inventory/batches/${encodeURIComponent(batchId)}/balance${qs}`,
    { method: 'GET' },
    options,
  );
}

export function getBatchMovements(batchId: string, options?: InventoryClientOptions) {
  return requestInventoryJson<BatchLegsResponseDto>(
    `/api/inventory/batches/${encodeURIComponent(batchId)}/movements`,
    { method: 'GET' },
    options,
  );
}

export function getBatchReconciliation(
  batchId: string,
  productId: string,
  options?: InventoryClientOptions,
) {
  const qs = buildQuery({ productId: productId.trim() });
  return requestInventoryJson<BatchReconciliationReportDto>(
    `/api/inventory/batches/${encodeURIComponent(batchId)}/reconciliation${qs}`,
    { method: 'GET' },
    options,
  );
}

export function getTransactionBatchLegs(transactionId: string, options?: InventoryClientOptions) {
  return requestInventoryJson<BatchLegsResponseDto>(
    `/api/inventory/transactions/${encodeURIComponent(transactionId)}/batch-legs`,
    { method: 'GET' },
    options,
  );
}

export function getMovementBatchLegs(movementId: string, options?: InventoryClientOptions) {
  return requestInventoryJson<BatchLegsResponseDto>(
    `/api/inventory/movements/${encodeURIComponent(movementId)}/batch-legs`,
    { method: 'GET' },
    options,
  );
}

export function listProductBatchBalances(productId: string, options?: InventoryClientOptions) {
  return requestInventoryJson<BatchBalanceListResponseDto>(
    `/api/inventory/products/${encodeURIComponent(productId)}/batch-balances`,
    { method: 'GET' },
    options,
  );
}

export function getProductBatchReconciliation(
  productId: string,
  options?: InventoryClientOptions,
) {
  return requestInventoryJson<AggregateProductBatchReconciliationReportDto>(
    `/api/inventory/products/${encodeURIComponent(productId)}/batch-reconciliation`,
    { method: 'GET' },
    options,
  );
}

// ============================================================================
// 5. Read-Only FEFO Planning & Expiry Evaluation / Intelligence (P3.4.7)
//    Pure read-only POST queries — NO Idempotency-Key required, ZERO mutations.
// ============================================================================

export type FefoExclusionReasonCode =
  | 'BATCH_QUARANTINED'
  | 'BATCH_BLOCKED'
  | 'BATCH_ARCHIVED'
  | 'BATCH_EXPIRED'
  | 'MISSING_EXPIRY_DATE'
  | 'UNAVAILABLE_ONLY_STOCK'
  | 'ZERO_AVAILABLE_STOCK';

export interface ExplicitBusinessTimeDto {
  readonly instantIso: string;
  readonly timezone: string;
}

export interface FefoAllocationPolicyDto {
  readonly expiryBoundaryPolicy: ExpiryBoundaryPolicy;
  readonly expiryTrackingRequired: boolean;
}

export interface FefoPlanRequestDto {
  readonly productId: string;
  /** Strictly positive scaled integer string (QUANTITY_SCALE = 1000). */
  readonly requestedQuantity: string;
  readonly baseUnitId?: string;
  readonly businessDate?: string;
  readonly businessTime?: ExplicitBusinessTimeDto;
  readonly policy: FefoAllocationPolicyDto;
}

export interface FefoBatchAllocationLineDto {
  readonly rank: number;
  readonly batchId: BatchId;
  readonly batchNumber: string;
  readonly baseUnitId: UnitId;
  readonly expiryDate: string | null;
  readonly verifiedReceiptSequence: string;
  readonly availableBeforeQty: string;
  readonly allocatedQty: string;
  readonly availableAfterPlannedQty: string;
}

export interface FefoExcludedBatchDto {
  readonly batchId: BatchId;
  readonly batchNumber: string;
  readonly expiryDate: string | null;
  readonly lifecycleStatus: BatchLifecycleStatus;
  readonly availableQty: string;
  readonly unavailableQty: string;
  readonly reasons: readonly FefoExclusionReasonCode[];
}

export interface FefoAllocationPlanDto {
  readonly tenantId: string;
  readonly productId: ProductId;
  readonly baseUnitId: UnitId | null;
  readonly businessDate: string;
  readonly expiryBoundaryPolicy: ExpiryBoundaryPolicy;
  readonly expiryTrackingRequired: boolean;
  readonly requestedQty: string;
  readonly totalAllocatedQty: string;
  readonly remainingUnallocatedQty: string;
  readonly status: 'allocated' | 'insufficient_stock';
  readonly isPartialPlan: boolean;
  readonly partialIssueAuthorized: false;
  readonly hasShortfall: boolean;
  readonly allocations: readonly FefoBatchAllocationLineDto[];
  readonly excludedBatches: readonly FefoExcludedBatchDto[];
  readonly projectionCompleteness: BatchProjectionCompleteness;
}

export type ExpiryEvaluationReasonCode =
  | 'BATCH_EXPIRED'
  | 'BATCH_QUARANTINED'
  | 'BATCH_BLOCKED'
  | 'BATCH_ARCHIVED'
  | 'MISSING_EXPIRY_DATE'
  | 'UNAVAILABLE_ONLY_STOCK'
  | 'ZERO_AVAILABLE_STOCK';

export type ExpiryDataQualityReasonCode =
  | 'MISSING_EXPIRY_DATE'
  | 'STALE_PROJECTION_SEQUENCE'
  | 'MISSING_PROJECTION_CHECKPOINT';

export interface ExpiryEvaluationPolicyDto {
  readonly policyVersion: string;
  readonly expiryBoundaryPolicy: ExpiryBoundaryPolicy;
  readonly expiryTrackingRequired: boolean;
  /** Must be null when unconfigured — never invent a default threshold. */
  readonly nearExpiryThresholdDays: number | null;
}

export interface ExpiryEvaluateRequestDto {
  readonly productId: string;
  readonly batchId: string;
  readonly businessDate?: string;
  readonly businessTime?: ExplicitBusinessTimeDto;
  readonly policy: ExpiryEvaluationPolicyDto;
}

export interface ExpiryIntelligenceRequestDto {
  readonly productId: string;
  readonly businessDate?: string;
  readonly businessTime?: ExplicitBusinessTimeDto;
  readonly policy: ExpiryEvaluationPolicyDto;
}

export interface ExpiryProjectionReferenceDto {
  readonly projectionName: string;
  readonly projectionSchemaVersion: number;
  readonly version: number;
  readonly lastProcessedSequence: string | null;
  readonly lastProcessedMovementId: string | null;
  readonly lastRebuildId: string | null;
  readonly isStaleProjection: boolean | null;
  readonly latestAuthoritativeBatchSequence: string | null;
}

export interface FactualBatchExpiryStateDto {
  readonly expiryDate: string | null;
  readonly manufacturingDate: string | null;
  readonly businessDate: string;
  readonly daysUntilExpiry: number | null;
  readonly isExpired: boolean;
  readonly missingExpiry: boolean;
  readonly expiryTrackingRequired: boolean;
  readonly lifecycleStatus: BatchLifecycleStatus;
  readonly availableQty: string;
  readonly unavailableQty: string;
  readonly onHandQty: string;
  readonly isFefoEligibleByExpiryAndStatus: boolean;
  readonly exclusionReasons: readonly ExpiryEvaluationReasonCode[];
  readonly dataQualityReasons: readonly ExpiryDataQualityReasonCode[];
}

export interface BusinessExpiryRiskClassificationDto {
  readonly status: 'configured' | 'threshold_not_configured' | 'not_applicable';
  readonly classification: ExpiryClassification | null;
  readonly nearExpiryThresholdDays: number | null;
  readonly note: string;
}

export interface BatchExpiryEvaluationDto {
  readonly tenantId: string;
  readonly productId: ProductId;
  readonly batchId: BatchId;
  readonly batchNumber: string;
  readonly baseUnitId: UnitId;
  readonly businessDate: string;
  readonly policySnapshot: ExpiryEvaluationPolicyDto;
  readonly projectionReference: ExpiryProjectionReferenceDto;
  readonly factual: FactualBatchExpiryStateDto;
  readonly riskClassification: BusinessExpiryRiskClassificationDto;
  readonly evaluationDigest: string;
}

export interface ExpiryQuantityBucketSummaryDto {
  readonly batchCount: number;
  readonly availableQty: string;
  readonly unavailableQty: string;
  readonly onHandQty: string;
}

export interface UpcomingExpiryBucketDto {
  readonly expiryDate: string;
  readonly daysUntilExpiry: number;
  readonly batchCount: number;
  readonly availableQty: string;
  readonly unavailableQty: string;
  readonly onHandQty: string;
}

export interface QuarantineReleaseSafetyAssessmentDto {
  readonly mutationSupported: false;
  readonly status: 'blocked';
  readonly blockers: readonly string[];
  readonly requiredApprovals: readonly string[];
  readonly alternativeWorkaroundPermitted: false;
}

export interface ExpiryIntelligenceReportDto {
  readonly tenantId: string;
  readonly businessDate: string;
  readonly policySnapshot: ExpiryEvaluationPolicyDto;
  readonly totals: {
    readonly evaluatedBatchCount: number;
    readonly totalAvailableQty: string;
    readonly totalUnavailableQty: string;
    readonly totalOnHandQty: string;
    readonly staleProjectionCount: number;
    readonly fefoEligibleBatchCount: number;
    readonly fefoEligibleAvailableQty: string;
  };
  readonly expired: ExpiryQuantityBucketSummaryDto;
  readonly missingExpiry: ExpiryQuantityBucketSummaryDto;
  readonly upcomingByExpiryDate: readonly UpcomingExpiryBucketDto[];
  readonly nearExpirySummary: ExpiryQuantityBucketSummaryDto | null;
  readonly evaluations: readonly BatchExpiryEvaluationDto[];
  readonly projectionCompleteness: BatchProjectionCompleteness;
}

export interface ExpiryIntelligenceResponseDto extends ExpiryIntelligenceReportDto {
  readonly quarantineReleaseSafety: QuarantineReleaseSafetyAssessmentDto;
}

export function planFefoAllocationPreview(
  input: FefoPlanRequestDto,
  options?: InventoryClientOptions,
) {
  return requestInventoryJson<FefoAllocationPlanDto>(
    '/api/inventory/fefo/plan',
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(input),
    },
    options,
  );
}

export function evaluateBatchExpiryPreview(
  input: ExpiryEvaluateRequestDto,
  options?: InventoryClientOptions,
) {
  return requestInventoryJson<BatchExpiryEvaluationDto>(
    '/api/inventory/expiry/evaluate',
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(input),
    },
    options,
  );
}

export function getProductExpiryIntelligence(
  input: ExpiryIntelligenceRequestDto,
  options?: InventoryClientOptions,
) {
  return requestInventoryJson<ExpiryIntelligenceResponseDto>(
    '/api/inventory/expiry/intelligence',
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(input),
    },
    options,
  );
}
