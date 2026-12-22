/**
 * Typed frontend REST client for the DISTROVA Warehouse API (`/api/warehouses`, P3.6.7).
 *
 * Security & precision invariants:
 * - Backend API remains strictly authoritative for authentication, tenant isolation,
 *   RBAC, warehouse-level access checks, inventory freshness, and planning results.
 * - Never sends client-selected `tenantId` (header, query, or body) or client-supplied
 *   warehouse permission lists.
 * - Never fabricates mock fallback data, zero-stock balances, or client-side FEFO/
 *   availability calculations.
 * - Never auto-retries mutations (`createWarehouse`).
 * - Preserves exact scaled integer quantity strings (`QUANTITY_SCALE = 1000`, BigInt)
 *   end-to-end without converting to JavaScript floating-point numbers.
 */

import {
  ApiErrorCode,
  ExpiryBoundaryPolicy,
  type ApiResponse,
  type BatchLifecycleStatus,
  type CreateWarehouseRequestDto,
  type ExpiryClassification,
  type WarehouseId,
  type WarehouseRecord,
} from '../shared/index.ts';
import {
  RequestGuard,
  TenantScopedCache,
  generateIdempotencyKey,
  type TaxonomyClientOptions,
} from './taxonomyClient.ts';
import {
  formatScaledInventoryQuantity,
  parsePositiveDecimalToScaledString,
  validateBusinessDateInput,
} from './inventoryClient.ts';

export {
  RequestGuard,
  TenantScopedCache,
  generateIdempotencyKey,
  formatScaledInventoryQuantity,
  parsePositiveDecimalToScaledString,
  validateBusinessDateInput,
};

export type WarehouseClientOptions = TaxonomyClientOptions;

export interface WarehouseClientResponse<TData> {
  readonly data: TData;
  readonly statusCode: number;
  readonly requestId?: string;
}

// ============================================================================
// A. Warehouse Registry DTOs
// ============================================================================

export interface WarehouseCreateResponseDto {
  readonly warehouse: WarehouseRecord;
  readonly replayed: boolean;
}

export interface WarehouseListResponseDto {
  readonly items: readonly WarehouseRecord[];
  readonly total: number;
}

export interface WarehouseDetailResponseDto {
  readonly warehouse: WarehouseRecord;
}

// ============================================================================
// B. Warehouse Inventory Projection Read DTOs
// ============================================================================

export type WarehousePositionFreshnessStatus =
  | 'fresh'
  | 'stale_behind'
  | 'ahead_conflict'
  | 'missing_projection'
  | 'unverifiable';

export type WarehouseAggregateFreshnessStatus =
  | WarehousePositionFreshnessStatus
  | 'mixed';

export interface WarehousePositionFreshnessDto {
  readonly status: WarehousePositionFreshnessStatus;
  readonly positionKey: string;
  readonly projectionLastSequence: string | null;
  readonly authoritativeMaxSequence: string | null;
  readonly reason: string;
}

export type WarehouseProjectionPositionIdentityDto =
  | {
      readonly warehouseScope: 'attributed';
      readonly position:
        | {
            readonly trackingMode: 'batch_tracked';
            readonly tenantId: string;
            readonly warehouseId: WarehouseId;
            readonly productId: string;
            readonly batchId: string;
          }
        | {
            readonly trackingMode: 'non_batch';
            readonly tenantId: string;
            readonly warehouseId: WarehouseId;
            readonly productId: string;
            readonly batchId: null;
          };
    }
  | {
      readonly warehouseScope: 'legacy_unassigned';
      readonly trackingMode: 'batch_tracked' | 'non_batch';
      readonly tenantId: string;
      readonly warehouseId: null;
      readonly productId: string;
      readonly batchId: string | null;
    };

export interface WarehouseReconciliationDiscrepancyDto {
  readonly code: string;
  readonly positionKey: string | null;
  readonly movementId: string | null;
  readonly expected: string | null;
  readonly actual: string | null;
  readonly difference: string | null;
  readonly message: string;
}

export interface WarehousePositionWithTrustDto {
  readonly positionKey: string;
  readonly identity: WarehouseProjectionPositionIdentityDto;
  readonly baseUnitId: string;
  readonly availableQty: string;
  readonly unavailableQty: string;
  readonly onHandQty: string;
  readonly lastProcessedMovementId: string | null;
  readonly lastProcessedSequence: string | null;
  readonly processedMovementCount: number;
  readonly freshness: WarehousePositionFreshnessDto;
  readonly isTrusted: boolean;
}

export interface WarehousePositionsCompletenessDto {
  readonly status: 'complete' | 'incomplete_missing_projection' | 'unverified';
  readonly isComplete: boolean;
  readonly missingWarehousePositionCount: number;
  readonly missingProductPositionCount: number;
  readonly sequenceGapCount: number;
  readonly unprocessedMovementCount: number;
  readonly reason: string | null;
}

export interface WarehousePositionsResponseDto {
  readonly isReadOnly: true;
  readonly mutatedState: false;
  readonly tenantId: string;
  readonly warehouseId: WarehouseId;
  readonly productId: string;
  readonly hasProjectedPositions: boolean;
  readonly availabilityTrusted: boolean;
  readonly trustReason: string | null;
  readonly freshnessStatus: WarehouseAggregateFreshnessStatus;
  readonly completeness: WarehousePositionsCompletenessDto;
  readonly excludedLegacyPositionCount: number;
  readonly discrepancyCount: number;
  readonly discrepancies: readonly WarehouseReconciliationDiscrepancyDto[];
  readonly positions: readonly WarehousePositionWithTrustDto[];
}

// ============================================================================
// C. Planning Preview DTOs (Read-Only, Non-Persistent)
// ============================================================================

export interface WarehousePositionAvailabilityDto {
  readonly positionKey: string;
  readonly tenantId: string;
  readonly warehouseId: WarehouseId;
  readonly productId: string;
  readonly trackingMode: 'batch_tracked' | 'non_batch';
  readonly batchId: string | null;
  readonly baseUnitId: string;
  readonly physicalOnHandQty: string;
  readonly physicalAvailableQty: string;
  readonly blockedUnavailableQty: string;
  readonly activeReservedQty: string;
  readonly netAvailableQty: string;
  readonly availabilityBasis: 'physical_available';
  readonly reservationSubtractedOnce: true;
  readonly activeReservationCount: number;
  readonly lastProcessedSequence: string;
  readonly latestAuthoritativeSequence: string;
  readonly freshnessStatus: WarehousePositionFreshnessStatus;
}

export interface WarehouseProductCompletenessDto {
  readonly tenantId: string;
  readonly productId: string;
  readonly status: 'complete' | 'incomplete_missing_projection' | 'unverified';
  readonly isComplete: boolean;
  readonly missingPositionKeys: readonly string[];
  readonly unprocessedMovementIds: readonly string[];
  readonly attributedPositionCount: number;
  readonly legacyPositionCount: number;
  readonly reason: string | null;
}

export interface WarehouseAvailabilitySnapshotDto {
  readonly ok: true;
  readonly isReadOnly: true;
  readonly executionAuthorized: false;
  readonly mutatedState: false;
  readonly tenantId: string;
  readonly warehouseId: WarehouseId;
  readonly warehouse: WarehouseRecord;
  readonly productId: string;
  readonly availabilityBasis: 'physical_available';
  readonly reservationSubtractedOnce: true;
  readonly positions: readonly WarehousePositionAvailabilityDto[];
  readonly totalPhysicalOnHandQty: string;
  readonly totalPhysicalAvailableQty: string;
  readonly totalBlockedUnavailableQty: string;
  readonly totalActiveReservedQty: string;
  readonly totalNetAvailableQty: string;
  readonly excludedLegacyPositionCount: number;
  readonly excludedOtherWarehousePositionCount: number;
  readonly excludedOtherWarehouseReservationCount: number;
  readonly excludedTerminalReservationCount: number;
  readonly completeness: WarehouseProductCompletenessDto;
}

export interface WarehouseFefoPlanRequestDto {
  readonly productId: string;
  readonly baseUnitId?: string;
  readonly requestedQuantity: string;
  readonly businessDate?: string;
  readonly businessTime?: {
    readonly instantIso: string;
    readonly timezone: string;
  };
  readonly policy: {
    readonly expiryBoundaryPolicy: ExpiryBoundaryPolicy;
    readonly expiryTrackingRequired: boolean;
  };
  readonly deductActiveReservations?: boolean;
}

export interface FefoBatchAllocationLineDto {
  readonly rank: number;
  readonly batchId: string;
  readonly batchNumber: string;
  readonly baseUnitId: string;
  readonly expiryDate: string | null;
  readonly verifiedReceiptSequence: string;
  readonly availableBeforeQty: string;
  readonly allocatedQty: string;
  readonly availableAfterPlannedQty: string;
}

export interface FefoExcludedBatchDto {
  readonly batchId: string;
  readonly batchNumber: string;
  readonly expiryDate: string | null;
  readonly lifecycleStatus: BatchLifecycleStatus;
  readonly availableQty: string;
  readonly unavailableQty: string;
  readonly reasons: readonly string[];
}

export interface WarehouseFefoPlanSuccessDto {
  readonly ok: true;
  readonly isReadOnly: true;
  readonly executionAuthorized: false;
  readonly mutatedState: false;
  readonly warehouseSelectionBoundary: 'explicit_caller_selected';
  readonly fefoAuthority: 'p3_4_planFefoAllocation';
  readonly availabilityAuthority: 'single_warehouse_availability_boundary';
  readonly tenantId: string;
  readonly warehouseId: WarehouseId;
  readonly productId: string;
  readonly availabilityBasis: 'physical_available';
  readonly reservationsDeductedOnce: boolean;
  readonly excludedLegacyPositionCount: number;
  readonly excludedOtherWarehouseReservationCount: number;
  readonly availabilitySnapshot: WarehouseAvailabilitySnapshotDto;
  readonly fefoPlan: {
    readonly tenantId: string;
    readonly productId: string;
    readonly baseUnitId: string | null;
    readonly businessDate: string;
    readonly expiryBoundaryPolicy: ExpiryBoundaryPolicy;
    readonly expiryTrackingRequired: boolean;
    readonly requestedQty: string;
    readonly totalAllocatedQty: string;
    readonly remainingUnallocatedQty: string;
    readonly status: 'allocated' | 'insufficient_stock' | 'no_eligible_stock' | 'incomplete_projection';
    readonly isPartialPlan: boolean;
    readonly partialIssueAuthorized: false;
    readonly hasShortfall: boolean;
    readonly allocations: readonly FefoBatchAllocationLineDto[];
    readonly excludedBatches: readonly FefoExcludedBatchDto[];
    readonly projectionCompleteness?: {
      readonly status: string;
      readonly isComplete?: boolean;
      readonly reason?: string | null;
    };
  };
}

export interface WarehouseReservationPlanRequestDto {
  readonly productId: string;
  readonly baseUnitId?: string;
  readonly requestedQuantity: string;
  readonly businessDate?: string;
  readonly businessTime?: {
    readonly instantIso: string;
    readonly timezone: string;
  };
  readonly expiryTrackingRequired: boolean;
  readonly policyConfig?: unknown;
}

export interface WarehouseReservationAllocationLineDto {
  readonly tenantId: string;
  readonly warehouseId: WarehouseId;
  readonly productId: string;
  readonly batchId: string;
  readonly batchNumber: string;
  readonly baseUnitId: string;
  readonly rank: number;
  readonly expiryDate: string | null;
  readonly verifiedReceiptSequence: string;
  readonly availableBeforeQty: string;
  readonly allocatedQty: string;
  readonly availableAfterPlannedQty: string;
}

export interface ReservationPlanIssueDto {
  readonly code: string;
  readonly message: string;
  readonly batchId?: string;
  readonly reservationId?: string;
}

export interface ReservationBatchAccountingEntryDto {
  readonly batchId: string;
  readonly batchNumber: string;
  readonly baseUnitId: string;
  readonly availabilityBasis: 'physical_available' | 'already_net_of_reservations';
  readonly upstreamAvailableQty: string;
  readonly physicalAvailableQty: string | null;
  readonly unavailableQty: string;
  readonly activeReservedQty: string;
  readonly netReservableQty: string;
  readonly activeReservationCount: number;
  readonly lastProcessedSequence: string;
  readonly latestAuthoritativeBatchSequence: string;
}

export interface WarehouseReservationPlanSuccessDto {
  readonly ok: true;
  readonly isReadOnly: true;
  readonly executionAuthorized: false;
  readonly mutatedState: false;
  readonly warehouseSelectionBoundary: 'explicit_caller_selected';
  readonly reservationAuthority: 'p3_5_planReservationAllocation';
  readonly fefoAuthority: 'p3_4_planFefoAllocation';
  readonly tenantId: string;
  readonly warehouseId: WarehouseId;
  readonly productId: string;
  readonly availabilityBasis: 'physical_available';
  readonly reservationSubtractedOnce: true;
  readonly excludedLegacyPositionCount: number;
  readonly excludedOtherWarehousePositionCount: number;
  readonly excludedOtherWarehouseReservationCount: number;
  readonly excludedTerminalReservationCount: number;
  readonly warehouseAllocations: readonly WarehouseReservationAllocationLineDto[];
  readonly availabilitySnapshot: WarehouseAvailabilitySnapshotDto;
  readonly reservationPlan: {
    readonly status:
      | 'allocated'
      | 'insufficient_stock'
      | 'invalid_input'
      | 'ownership_mismatch'
      | 'incomplete_projection'
      | 'stale_or_unverifiable'
      | 'policy_blocked';
    readonly baseUnitId?: string | null;
    readonly requestedQty: string | null;
    readonly totalAllocatedQty?: string;
    readonly remainingUnallocatedQty?: string;
    readonly allocatableQty?: string;
    readonly shortfallQty?: string;
    readonly businessDate: string | null;
    readonly effectiveExpiryCutoffDate: string | null;
    readonly executionAuthorized: false;
    readonly mutatedState: false;
    readonly partialReservationAuthorized: false;
    readonly isCompleteAndTrustworthy: boolean;
    readonly excludedBatches?: readonly FefoExcludedBatchDto[];
    readonly batchAccounting?: readonly ReservationBatchAccountingEntryDto[];
    readonly excludedTerminalReservationCount?: number;
    readonly activeReservationCount?: number;
    readonly issues: readonly ReservationPlanIssueDto[];
    readonly expiryClassification?: ExpiryClassification;
  };
}

// ============================================================================
// Error Handling
// ============================================================================

export class WarehouseApiError extends Error {
  readonly statusCode: number;
  readonly apiCode: ApiErrorCode | 'NETWORK_ERROR' | 'ABORTED';
  readonly warehouseCode?: string;
  readonly planningStatus?: string;
  readonly issueCodes: readonly string[];
  readonly requestId?: string;
  readonly details?: Readonly<Record<string, string | number | boolean | null>>;

  constructor(params: {
    message: string;
    statusCode: number;
    apiCode: ApiErrorCode | 'NETWORK_ERROR' | 'ABORTED';
    warehouseCode?: string;
    planningStatus?: string;
    issueCodes?: readonly string[];
    requestId?: string;
    details?: Readonly<Record<string, string | number | boolean | null>>;
  }) {
    super(params.message);
    this.name = 'WarehouseApiError';
    this.statusCode = params.statusCode;
    this.apiCode = params.apiCode;
    this.warehouseCode = params.warehouseCode;
    this.planningStatus = params.planningStatus;
    this.issueCodes = params.issueCodes ?? [];
    this.requestId = params.requestId;
    this.details = params.details;
  }
}

export function isWarehouseAbortedError(err: unknown): boolean {
  if (err instanceof WarehouseApiError && err.apiCode === 'ABORTED') {
    return true;
  }
  return err instanceof Error && err.name === 'AbortError';
}

export function formatWarehouseErrorMessage(err: unknown): string {
  if (!(err instanceof WarehouseApiError)) {
    return err instanceof Error ? err.message : 'An unexpected warehouse error occurred.';
  }

  if (err.statusCode === 401 || err.apiCode === ApiErrorCode.Unauthorized) {
    return 'Authentication required (HTTP 401): verified server-side authentication is not available for this session.';
  }

  if (err.statusCode === 403 || err.apiCode === ApiErrorCode.Forbidden) {
    if (err.warehouseCode === 'WAREHOUSE_ACCESS_UNAVAILABLE') {
      return 'Warehouse authorization scope is unavailable on the server (HTTP 403). Access fails closed until trusted server-side warehouse permissions are configured.';
    }
    if (err.warehouseCode === 'TENANT_MISMATCH') {
      return 'Tenant context does not match the authenticated account scope (HTTP 403).';
    }
    return err.message || 'You do not have permission to perform this warehouse operation (HTTP 403).';
  }

  if (err.statusCode === 404 || err.apiCode === ApiErrorCode.NotFound) {
    // Preserve non-disclosing 404 message — never hint whether resource exists or is unauthorized.
    return 'Warehouse not found or inaccessible.';
  }

  if (err.statusCode === 409) {
    if (err.planningStatus) {
      return `Planning blocked (${err.planningStatus}): ${err.message}`;
    }
    if (err.warehouseCode === 'IDEMPOTENCY_CONFLICT') {
      return 'This idempotency key was already used with a different warehouse creation payload (HTTP 409).';
    }
    return err.message || 'Warehouse operation conflicted with current server state (HTTP 409).';
  }

  if (err.statusCode === 501 || err.apiCode === ApiErrorCode.NotImplemented) {
    if (err.warehouseCode === 'INITIAL_WAREHOUSE_STATUS_UNCONFIGURED') {
      return 'Warehouse creation is currently unavailable: initial warehouse lifecycle policy is not configured on the server (HTTP 501).';
    }
    return err.message || 'This warehouse capability is not configured on the server (HTTP 501).';
  }

  if (err.apiCode === 'NETWORK_ERROR') {
    return `Network error reaching Warehouse API: ${err.message}`;
  }

  if (err.apiCode === 'ABORTED') {
    return 'Request was cancelled.';
  }

  if (err.statusCode >= 500) {
    return 'The server encountered an internal error while handling the warehouse request.';
  }

  return err.message || 'Warehouse request failed.';
}

// ============================================================================
// Core Request Helper (strictly no client tenantId or permission injection)
// ============================================================================

async function requestWarehouseJson<TData>(
  path: string,
  init: RequestInit,
  options: WarehouseClientOptions = {},
): Promise<WarehouseClientResponse<TData>> {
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
      throw new WarehouseApiError({
        message: 'Request cancelled.',
        statusCode: 0,
        apiCode: 'ABORTED',
      });
    }
    throw new WarehouseApiError({
      message: err instanceof Error ? err.message : 'Network error reaching Warehouse API.',
      statusCode: 0,
      apiCode: 'NETWORK_ERROR',
    });
  }

  const requestId = response.headers.get('x-request-id') ?? undefined;

  let parsed: ApiResponse<TData> | null = null;
  try {
    parsed = (await response.json()) as ApiResponse<TData>;
  } catch {
    throw new WarehouseApiError({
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
    const details = errBody?.details;
    const rawWarehouseCode = details?.warehouseCode;
    const rawPlanningStatus = details?.planningStatus;
    const rawIssueCodes = details?.issueCodes;
    const issueCodes =
      typeof rawIssueCodes === 'string' && rawIssueCodes.length > 0
        ? rawIssueCodes.split(',').filter((c) => c.length > 0)
        : [];

    throw new WarehouseApiError({
      message: errBody?.message ?? `Warehouse API responded with HTTP ${response.status}.`,
      statusCode: response.status,
      apiCode: errBody?.code ?? ApiErrorCode.InternalError,
      warehouseCode: typeof rawWarehouseCode === 'string' ? rawWarehouseCode : undefined,
      planningStatus: typeof rawPlanningStatus === 'string' ? rawPlanningStatus : undefined,
      issueCodes,
      requestId: parsed.meta?.requestId ?? requestId,
      details,
    });
  }

  return {
    data: parsed.data,
    statusCode: response.status,
    requestId: parsed.meta?.requestId ?? requestId,
  };
}

// ============================================================================
// A. Warehouse Registry Endpoints
// ============================================================================

export function listWarehouses(options?: WarehouseClientOptions) {
  return requestWarehouseJson<WarehouseListResponseDto>(
    '/api/warehouses',
    { method: 'GET' },
    options,
  );
}

export function getWarehouse(warehouseId: string, options?: WarehouseClientOptions) {
  return requestWarehouseJson<WarehouseDetailResponseDto>(
    `/api/warehouses/${encodeURIComponent(warehouseId)}`,
    { method: 'GET' },
    options,
  );
}

/**
 * Create a new warehouse. Never retries automatically.
 * Sends strictly `{ code, nameEn, nameUr? }` with `Idempotency-Key`.
 */
export function createWarehouse(
  dto: CreateWarehouseRequestDto,
  idempotencyKey: string,
  options?: WarehouseClientOptions,
) {
  const payload: CreateWarehouseRequestDto = {
    code: dto.code,
    nameEn: dto.nameEn,
    ...(dto.nameUr !== undefined ? { nameUr: dto.nameUr } : {}),
  };
  return requestWarehouseJson<WarehouseCreateResponseDto>(
    '/api/warehouses',
    {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'idempotency-key': idempotencyKey,
      },
      body: JSON.stringify(payload),
    },
    options,
  );
}

// ============================================================================
// B. Read-Only Warehouse Inventory Positions
// ============================================================================

export function getWarehouseInventoryPositions(
  warehouseId: string,
  productId: string,
  options?: WarehouseClientOptions,
) {
  const params = new URLSearchParams({ productId });
  return requestWarehouseJson<WarehousePositionsResponseDto>(
    `/api/warehouses/${encodeURIComponent(warehouseId)}/inventory/positions?${params.toString()}`,
    { method: 'GET' },
    options,
  );
}

// ============================================================================
// C. Read-Only Non-Persistent Planning Previews
// ============================================================================

export function getWarehouseAvailability(
  warehouseId: string,
  productId: string,
  options?: WarehouseClientOptions,
) {
  return requestWarehouseJson<WarehouseAvailabilitySnapshotDto>(
    `/api/warehouses/${encodeURIComponent(warehouseId)}/inventory/availability/${encodeURIComponent(productId)}`,
    { method: 'GET' },
    options,
  );
}

export function planWarehouseFefo(
  warehouseId: string,
  input: WarehouseFefoPlanRequestDto,
  options?: WarehouseClientOptions,
) {
  const body: WarehouseFefoPlanRequestDto = {
    productId: input.productId,
    requestedQuantity: input.requestedQuantity,
    policy: {
      expiryBoundaryPolicy: input.policy.expiryBoundaryPolicy,
      expiryTrackingRequired: input.policy.expiryTrackingRequired,
    },
    ...(input.baseUnitId !== undefined ? { baseUnitId: input.baseUnitId } : {}),
    ...(input.businessDate !== undefined ? { businessDate: input.businessDate } : {}),
    ...(input.businessTime !== undefined ? { businessTime: input.businessTime } : {}),
    ...(input.deductActiveReservations !== undefined
      ? { deductActiveReservations: input.deductActiveReservations }
      : {}),
  };
  return requestWarehouseJson<WarehouseFefoPlanSuccessDto>(
    `/api/warehouses/${encodeURIComponent(warehouseId)}/inventory/fefo/plan`,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    },
    options,
  );
}

export function planWarehouseReservation(
  warehouseId: string,
  input: WarehouseReservationPlanRequestDto,
  options?: WarehouseClientOptions,
) {
  const body: WarehouseReservationPlanRequestDto = {
    productId: input.productId,
    requestedQuantity: input.requestedQuantity,
    expiryTrackingRequired: input.expiryTrackingRequired,
    ...(input.baseUnitId !== undefined ? { baseUnitId: input.baseUnitId } : {}),
    ...(input.businessDate !== undefined ? { businessDate: input.businessDate } : {}),
    ...(input.businessTime !== undefined ? { businessTime: input.businessTime } : {}),
    ...(input.policyConfig !== undefined ? { policyConfig: input.policyConfig } : {}),
  };
  return requestWarehouseJson<WarehouseReservationPlanSuccessDto>(
    `/api/warehouses/${encodeURIComponent(warehouseId)}/inventory/reservations/plan`,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    },
    options,
  );
}
