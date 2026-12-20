/**
 * Warehouse-Scoped Availability, FEFO & Reservation Planning Integration (P3.6.6).
 *
 * ARCHITECTURAL BOUNDARIES & SINGLE AUTHORITIES:
 * - P3.3 `StockLedgerService` / `StockLedgerRepository`: SOLE stock-posting and
 *   committed movement/batch-leg history authority (read-only here).
 * - P3.6.5 `WarehouseStockProjectionService`: SOLE warehouse-attributed balance,
 *   freshness, completeness, and read-only reconciliation source (read-only here).
 * - P3.4 `planFefoAllocation`: SOLE batch eligibility, expiry boundary, and
 *   deterministic FEFO ordering authority.
 * - P3.5 `planReservationAllocation` & `ReservationRepository`: SOLE
 *   reservation semantics, availability-basis double-subtraction safeguard,
 *   lifecycle terminal/active classification, and policy gate authority.
 * - P3.6.3 `WarehouseRepository`: verifies tenant-scoped warehouse identity
 *   (a requested `warehouseId` is NEVER proof of authorization or ownership).
 *
 * STRICT SAFETY BOUNDARIES (P3.6.6):
 * - Read-only / planning-only. ZERO stock posting, ZERO reservation creation,
 *   activation, consumption, release, cancellation, coordinator execution, or
 *   repository/store mutations.
 * - Requires explicit `warehouseId` selection. Zero default warehouse, zero
 *   automatic warehouse selection, zero cross-warehouse splitting/allocation.
 * - NEVER assigns `legacy_unassigned` inventory to any warehouse.
 * - NEVER treats missing, stale, or incomplete projections as zero stock.
 * - NEVER trusts caller-supplied reservation totals or projection freshness.
 * - Fails closed when authoritative reservation data or reservation warehouse
 *   attribution cannot be verified (`status: 'unresolved_reservations'`).
 * - Exact BigInt scaled-integer arithmetic (`QUANTITY_SCALE = 1000`) throughout.
 * - Preserves `WAREHOUSE_POSTING_DISABLED`, `HIGH-01`, Production Blocker A
 *   (shared PostgreSQL ACID), and Production Blocker B (read-only
 *   `StockLedgerRepository.getIdempotencyRecord`) as strictly OPEN/BLOCKED.
 */

import type { ProductId } from '../../../../src/shared/catalogue.ts';
import type { UnitId } from '../../../../src/shared/catalogueTaxonomy.ts';
import {
  ExpiryBoundaryPolicy,
  validateBatchIdentifierStrict,
  type BatchId,
  type BatchProjectionCompleteness,
  type ProductBatchRecord,
} from '../../../../src/shared/batchInventory.ts';
import {
  INVENTORY_PERMISSIONS,
  resolveMovementWarehouseAttribution,
  StockMovementDirection,
} from '../../../../src/shared/inventory.ts';
import {
  TERMINAL_RESERVATION_STATUSES,
  ReservationAllocationStatus,
  type ReservationAllocationId,
  type ReservationId,
  type ReservationRecord,
} from '../../../../src/shared/inventoryReservation.ts';
import { asScaledQuantity, serializeScaledQuantity } from '../../../../src/shared/quantity.ts';
import {
  evaluateGovernanceGuard,
  type AuthPrincipal,
  type TenantId,
} from '../../../../src/shared/security.ts';
import {
  validateWarehouseId,
  type WarehouseId,
  type WarehouseRecord,
} from '../../../../src/shared/warehouse.ts';
import {
  BATCH_PROJECTION_NAME,
  BATCH_PROJECTION_SCHEMA_VERSION,
  type ProjectedBatchBalanceRecord,
} from './batchProjectionRepository.ts';
import type { ProductBatchRepository } from './batchRepository.ts';
import {
  planFefoAllocation,
  type FefoAllocationPlan,
  type FefoAllocationPolicy,
  type FefoBatchCandidate,
} from './fefoAllocation.ts';
import type { StockLedgerRepository } from './repository.ts';
import {
  planReservationAllocation,
  type ReservationAllocationPlanResult,
  type ReservationAvailabilityBasis,
  type ReservationBatchCandidate,
} from './reservationAllocation.ts';
import type { ReservationRepository } from './reservationRepository.ts';
import {
  evaluateWarehousePositionFreshness,
  type InMemoryWarehouseStockProjectionStore,
  type ProjectedWarehousePositionRecord,
  type WarehousePositionFreshnessStatus,
  type WarehouseProductCompletenessResult,
  type WarehouseStockProjectionService,
} from './warehouseProjection.ts';
import type { WarehouseRepository } from './warehouseRepository.ts';

// ---------------------------------------------------------------------------
// Reservation Warehouse Attribution Read Port (Contract Gap Adapter for P3.5)
// ---------------------------------------------------------------------------

/**
 * Existing P3.5 `ReservationIdentity` and `ReservationAllocationIdentity` do
 * NOT yet carry `warehouseId`. This explicit read-only port supplies verified
 * server-side warehouse attribution for stored reservation allocations without
 * mutating P3.5 contracts or guessing a default warehouse.
 */
export type ReservationAllocationWarehouseAttribution =
  | {
      readonly mode: 'attributed';
      readonly tenantId: TenantId;
      readonly warehouseId: WarehouseId;
      readonly reservationId: ReservationId;
      readonly allocationId: ReservationAllocationId;
      readonly productId: ProductId;
      readonly batchId: BatchId;
    }
  | {
      readonly mode: 'legacy_unassigned';
      readonly tenantId: TenantId;
      readonly warehouseId: null;
      readonly reservationId: ReservationId;
      readonly allocationId: ReservationAllocationId;
      readonly productId: ProductId;
      readonly batchId: BatchId;
    };

export interface WarehouseReservationAttributionSource {
  getAllocationAttribution(params: {
    readonly tenantId: TenantId;
    readonly reservationId: ReservationId;
    readonly allocationId: ReservationAllocationId;
  }): Promise<ReservationAllocationWarehouseAttribution | null>;
}

/**
 * Read-only in-memory attribution lookup strictly for non-production planning
 * and tests. Zero mutation methods exposed beyond initial construction.
 */
export class InMemoryWarehouseReservationAttributionSource
  implements WarehouseReservationAttributionSource
{
  readonly isNonProductionAdapter = true as const;

  private readonly entries = new Map<string, ReservationAllocationWarehouseAttribution>();

  constructor(attributions: readonly ReservationAllocationWarehouseAttribution[] = []) {
    for (const entry of attributions) {
      const key = makeAttributionLookupKey(entry.tenantId, entry.reservationId, entry.allocationId);
      this.entries.set(key, Object.freeze({ ...entry }));
    }
  }

  async getAllocationAttribution(params: {
    readonly tenantId: TenantId;
    readonly reservationId: ReservationId;
    readonly allocationId: ReservationAllocationId;
  }): Promise<ReservationAllocationWarehouseAttribution | null> {
    const found = this.entries.get(
      makeAttributionLookupKey(params.tenantId, params.reservationId, params.allocationId),
    );
    return found ? Object.freeze({ ...found }) : null;
  }
}

function makeAttributionLookupKey(
  tenantId: TenantId,
  reservationId: ReservationId,
  allocationId: ReservationAllocationId,
): string {
  return JSON.stringify([tenantId, reservationId, allocationId]);
}

// ---------------------------------------------------------------------------
// Shared Request, Issue & Status Types
// ---------------------------------------------------------------------------

export interface WarehousePlanningRequestContext {
  readonly principal: AuthPrincipal | null | undefined;
  readonly targetTenantId: TenantId;
}

export interface WarehousePlanningIssue {
  readonly code: string;
  readonly message: string;
  readonly warehouseId?: WarehouseId;
  readonly batchId?: BatchId;
  readonly reservationId?: ReservationId;
  readonly positionKey?: string;
}

export type WarehousePlanningBlockedStatus =
  | 'unauthorized'
  | 'invalid_input'
  | 'warehouse_not_found'
  | 'incomplete_projection'
  | 'stale_projection'
  | 'unresolved_reservations'
  | 'missing_batch_record'
  | 'policy_blocked';

export interface WarehousePlanningBlockedResult {
  readonly ok: false;
  readonly status: WarehousePlanningBlockedStatus;
  readonly tenantId: TenantId | null;
  readonly warehouseId: WarehouseId | null;
  readonly productId: ProductId | null;
  readonly executionAuthorized: false;
  readonly mutatedState: false;
  readonly isReadOnly: true;
  readonly issues: readonly WarehousePlanningIssue[];
}

export interface WarehousePositionAvailability {
  readonly positionKey: string;
  readonly tenantId: TenantId;
  readonly warehouseId: WarehouseId;
  readonly productId: ProductId;
  readonly trackingMode: 'batch_tracked' | 'non_batch';
  readonly batchId: BatchId | null;
  readonly baseUnitId: UnitId;
  /** Physical on-hand quantity from verified P3.6.5 projection (`available + unavailable`). */
  readonly physicalOnHandQty: string;
  /** Physical available quantity from verified P3.6.5 projection (NOT pre-netted). */
  readonly physicalAvailableQty: string;
  /** Blocked/unavailable quantity (e.g., quarantine/hold bucket). */
  readonly blockedUnavailableQty: string;
  /** Sum of remaining active allocations scoped strictly to this warehouse position. */
  readonly activeReservedQty: string;
  /** Exact BigInt `physicalAvailableQty - activeReservedQty`, computed once. */
  readonly netAvailableQty: string;
  /** Always `'physical_available'` — callers cannot pass pre-netted figures. */
  readonly availabilityBasis: 'physical_available';
  /** Explicitly true: reservations were subtracted strictly once. */
  readonly reservationSubtractedOnce: true;
  readonly activeReservationCount: number;
  readonly lastProcessedSequence: string;
  readonly latestAuthoritativeSequence: string;
  readonly freshnessStatus: WarehousePositionFreshnessStatus;
}

export interface WarehouseAvailabilitySnapshot {
  readonly ok: true;
  readonly isReadOnly: true;
  readonly executionAuthorized: false;
  readonly mutatedState: false;
  readonly tenantId: TenantId;
  readonly warehouseId: WarehouseId;
  readonly warehouse: WarehouseRecord;
  readonly productId: ProductId;
  readonly availabilityBasis: 'physical_available';
  readonly reservationSubtractedOnce: true;
  readonly positions: readonly WarehousePositionAvailability[];
  readonly totalPhysicalOnHandQty: string;
  readonly totalPhysicalAvailableQty: string;
  readonly totalBlockedUnavailableQty: string;
  readonly totalActiveReservedQty: string;
  readonly totalNetAvailableQty: string;
  readonly excludedLegacyPositionCount: number;
  readonly excludedOtherWarehousePositionCount: number;
  readonly excludedOtherWarehouseReservationCount: number;
  readonly excludedTerminalReservationCount: number;
  readonly completeness: WarehouseProductCompletenessResult;
}

export type WarehouseAvailabilityResult =
  | WarehouseAvailabilitySnapshot
  | WarehousePlanningBlockedResult;

export interface WarehouseFefoPlanningInput {
  readonly warehouseId: WarehouseId;
  readonly productId: ProductId;
  readonly baseUnitId?: UnitId;
  readonly requestedQuantity: string;
  readonly businessDate?: string;
  readonly businessTime?: {
    readonly instantIso: string;
    readonly timezone: string;
  };
  readonly policy: FefoAllocationPolicy;
  /** Whether to net active reservations once before FEFO planning (default `true`). */
  readonly deductActiveReservations?: boolean;
}

export interface WarehouseFefoPlanSuccess {
  readonly ok: true;
  readonly isReadOnly: true;
  readonly executionAuthorized: false;
  readonly mutatedState: false;
  readonly warehouseSelectionBoundary: 'explicit_caller_selected';
  readonly fefoAuthority: 'p3_4_planFefoAllocation';
  readonly availabilityAuthority: 'single_warehouse_availability_boundary';
  readonly tenantId: TenantId;
  readonly warehouseId: WarehouseId;
  readonly productId: ProductId;
  readonly availabilityBasis: 'physical_available';
  readonly reservationsDeductedOnce: boolean;
  readonly excludedLegacyPositionCount: number;
  readonly excludedOtherWarehouseReservationCount: number;
  readonly availabilitySnapshot: WarehouseAvailabilitySnapshot;
  readonly fefoPlan: FefoAllocationPlan;
}

export type WarehouseFefoPlanResult =
  | WarehouseFefoPlanSuccess
  | WarehousePlanningBlockedResult;

export interface WarehouseReservationAllocationLine {
  readonly tenantId: TenantId;
  readonly warehouseId: WarehouseId;
  readonly productId: ProductId;
  readonly batchId: BatchId;
  readonly batchNumber: string;
  readonly baseUnitId: UnitId;
  readonly rank: number;
  readonly expiryDate: string | null;
  readonly verifiedReceiptSequence: string;
  readonly availableBeforeQty: string;
  readonly allocatedQty: string;
  readonly availableAfterPlannedQty: string;
}

export interface WarehouseReservationPlanningInput {
  readonly warehouseId: WarehouseId;
  readonly productId: ProductId;
  readonly baseUnitId?: UnitId;
  readonly requestedQuantity: string;
  readonly businessDate?: string;
  readonly businessTime?: {
    readonly instantIso: string;
    readonly timezone: string;
  };
  readonly expiryTrackingRequired: boolean;
  readonly policyConfig?: unknown;
}

export interface WarehouseReservationPlanSuccess {
  readonly ok: true;
  readonly isReadOnly: true;
  readonly executionAuthorized: false;
  readonly mutatedState: false;
  readonly warehouseSelectionBoundary: 'explicit_caller_selected';
  readonly reservationAuthority: 'p3_5_planReservationAllocation';
  readonly fefoAuthority: 'p3_4_planFefoAllocation';
  readonly tenantId: TenantId;
  readonly warehouseId: WarehouseId;
  readonly productId: ProductId;
  readonly availabilityBasis: 'physical_available';
  readonly reservationSubtractedOnce: true;
  readonly excludedLegacyPositionCount: number;
  readonly excludedOtherWarehousePositionCount: number;
  readonly excludedOtherWarehouseReservationCount: number;
  readonly excludedTerminalReservationCount: number;
  readonly warehouseAllocations: readonly WarehouseReservationAllocationLine[];
  readonly reservationPlan: ReservationAllocationPlanResult;
  readonly availabilitySnapshot: WarehouseAvailabilitySnapshot;
}

export type WarehouseReservationPlanResult =
  | WarehouseReservationPlanSuccess
  | WarehousePlanningBlockedResult;

// ---------------------------------------------------------------------------
// Strict Allowlists Rejecting Untrusted Caller Evidence
// ---------------------------------------------------------------------------

const ALLOWED_AVAILABILITY_INPUT_KEYS = new Set(['warehouseId', 'productId']);

const ALLOWED_FEFO_INPUT_KEYS = new Set([
  'warehouseId',
  'productId',
  'baseUnitId',
  'requestedQuantity',
  'businessDate',
  'businessTime',
  'policy',
  'deductActiveReservations',
]);

const ALLOWED_RESERVATION_INPUT_KEYS = new Set([
  'warehouseId',
  'productId',
  'baseUnitId',
  'requestedQuantity',
  'businessDate',
  'businessTime',
  'expiryTrackingRequired',
  'policyConfig',
]);

function isPlainObject(raw: unknown): raw is Record<string, unknown> {
  return (
    raw !== null &&
    typeof raw === 'object' &&
    !Array.isArray(raw) &&
    (Object.getPrototypeOf(raw) === Object.prototype || Object.getPrototypeOf(raw) === null)
  );
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function parsePositiveSeq(raw: string | null | undefined): bigint | null {
  if (typeof raw !== 'string' || !/^\d+$/.test(raw)) return null;
  const v = BigInt(raw);
  return v > 0n ? v : null;
}

function makeBlocked(
  status: WarehousePlanningBlockedStatus,
  issues: readonly WarehousePlanningIssue[],
  ctx: {
    readonly tenantId?: TenantId | null;
    readonly warehouseId?: WarehouseId | null;
    readonly productId?: ProductId | null;
  },
): WarehousePlanningBlockedResult {
  const sorted = [...issues].sort((a, b) => {
    const c = compareStrings(a.code, b.code);
    if (c !== 0) return c;
    const bCmp = compareStrings(a.batchId ?? '', b.batchId ?? '');
    if (bCmp !== 0) return bCmp;
    const rCmp = compareStrings(a.reservationId ?? '', b.reservationId ?? '');
    if (rCmp !== 0) return rCmp;
    return compareStrings(a.message, b.message);
  });
  return Object.freeze({
    ok: false,
    status,
    tenantId: ctx.tenantId ?? null,
    warehouseId: ctx.warehouseId ?? null,
    productId: ctx.productId ?? null,
    executionAuthorized: false,
    mutatedState: false,
    isReadOnly: true,
    issues: Object.freeze(sorted.map((i) => Object.freeze({ ...i }))),
  });
}

function checkUnknownInputKeys(
  raw: unknown,
  allowedKeys: ReadonlySet<string>,
): readonly WarehousePlanningIssue[] {
  if (!isPlainObject(raw)) {
    return [{ code: 'INVALID_REQUEST', message: 'Planning input must be a plain object.' }];
  }
  const issues: WarehousePlanningIssue[] = [];
  for (const key of Object.keys(raw).sort(compareStrings)) {
    if (!allowedKeys.has(key)) {
      const isUntrustedEvidence = /reserv|fresh|sequence|completeness|basis|balance|available/i.test(
        key,
      );
      issues.push({
        code: isUntrustedEvidence ? 'UNTRUSTED_CALLER_EVIDENCE_REJECTED' : 'UNKNOWN_REQUEST_FIELD',
        message: isUntrustedEvidence
          ? `Caller-supplied "${key}" is forbidden; availability, freshness, and reservations are derived strictly from authoritative sources.`
          : `Unexpected field "${key}" in warehouse planning request.`,
      });
    }
  }
  return issues;
}

// ---------------------------------------------------------------------------
// Internal Ledger Sequence & Receipt Derivation (Warehouse-Scoped, Read-Only)
// ---------------------------------------------------------------------------

interface LedgerPositionSeqInfo {
  readonly latestSequence: bigint;
  readonly earliestReceiptSequence: bigint | null;
}

interface ScopedLedgerEvidence {
  readonly batchSeqByBatchId: ReadonlyMap<BatchId, LedgerPositionSeqInfo>;
  readonly nonBatchSeq: LedgerPositionSeqInfo | null;
}

async function loadWarehouseScopedLedgerEvidence(params: {
  readonly ledgerRepository: StockLedgerRepository;
  readonly tenantId: TenantId;
  readonly warehouseId: WarehouseId;
  readonly productId: ProductId;
}): Promise<ScopedLedgerEvidence> {
  const movements = await params.ledgerRepository.getPostedMovementsByProduct(
    params.tenantId,
    params.productId,
  );
  const batchSeqByBatchId = new Map<BatchId, { latest: bigint; receipt: bigint | null }>();
  let nonBatchSeq: { latest: bigint; receipt: bigint | null } | null = null;

  for (const mv of movements) {
    const seq = parsePositiveSeq(mv.sequence);
    if (seq === null) continue;
    const attr = resolveMovementWarehouseAttribution(mv);
    if (attr.mode !== 'attributed' || attr.warehouseRef.warehouseId !== params.warehouseId) {
      continue;
    }

    const legs = await params.ledgerRepository.getBatchLegsByMovementId(params.tenantId, mv.id);
    if (legs.length === 0) {
      if (!nonBatchSeq) {
        nonBatchSeq = {
          latest: seq,
          receipt: mv.direction === StockMovementDirection.In ? seq : null,
        };
      } else {
        if (seq > nonBatchSeq.latest) nonBatchSeq.latest = seq;
        if (
          mv.direction === StockMovementDirection.In &&
          (nonBatchSeq.receipt === null || seq < nonBatchSeq.receipt)
        ) {
          nonBatchSeq.receipt = seq;
        }
      }
      continue;
    }

    for (const leg of legs) {
      const existing = batchSeqByBatchId.get(leg.batchId);
      if (!existing) {
        batchSeqByBatchId.set(leg.batchId, {
          latest: seq,
          receipt: leg.direction === StockMovementDirection.In ? seq : null,
        });
      } else {
        if (seq > existing.latest) existing.latest = seq;
        if (
          leg.direction === StockMovementDirection.In &&
          (existing.receipt === null || seq < existing.receipt)
        ) {
          existing.receipt = seq;
        }
      }
    }
  }

  const outBatch = new Map<BatchId, LedgerPositionSeqInfo>();
  for (const [batchId, info] of batchSeqByBatchId.entries()) {
    outBatch.set(batchId, {
      latestSequence: info.latest,
      earliestReceiptSequence: info.receipt,
    });
  }
  return {
    batchSeqByBatchId: outBatch,
    nonBatchSeq: nonBatchSeq
      ? {
          latestSequence: nonBatchSeq.latest,
          earliestReceiptSequence: nonBatchSeq.receipt,
        }
      : null,
  };
}

// ---------------------------------------------------------------------------
// Internal Authoritative Reservation Resolution (Warehouse-Scoped, Fail-Closed)
// ---------------------------------------------------------------------------

interface ResolvedWarehouseReservations {
  readonly activeReservedByBatch: ReadonlyMap<BatchId, bigint>;
  readonly activeCountByBatch: ReadonlyMap<BatchId, number>;
  readonly scopedActiveReservationsForP35: readonly ReservationRecord[];
  readonly excludedOtherWarehouseReservationCount: number;
  readonly excludedTerminalReservationCount: number;
  readonly hasUnattributedActiveNonBatchReservation: boolean;
}

async function resolveAuthoritativeWarehouseReservations(params: {
  readonly reservationRepository: ReservationRepository | null | undefined;
  readonly attributionSource: WarehouseReservationAttributionSource | null | undefined;
  readonly tenantId: TenantId;
  readonly warehouseId: WarehouseId;
  readonly productId: ProductId;
}): Promise<
  | { readonly ok: true; readonly value: ResolvedWarehouseReservations }
  | { readonly ok: false; readonly blocked: WarehousePlanningBlockedResult }
> {
  const ctx = {
    tenantId: params.tenantId,
    warehouseId: params.warehouseId,
    productId: params.productId,
  };

  if (!params.reservationRepository) {
    return {
      ok: false,
      blocked: makeBlocked(
        'unresolved_reservations',
        [
          {
            code: 'RESERVATION_REPOSITORY_UNAVAILABLE',
            message:
              'Authoritative ReservationRepository is unavailable; availability fails closed rather than inventing reserved quantities.',
            warehouseId: params.warehouseId,
          },
        ],
        ctx,
      ),
    };
  }

  const listRes = await params.reservationRepository.listCommitmentsByProduct(
    params.tenantId,
    params.productId,
  );
  if (!listRes.ok) {
    return {
      ok: false,
      blocked: makeBlocked(
        'unresolved_reservations',
        [
          {
            code: 'RESERVATION_READ_FAILED',
            message: `Failed to read authoritative reservations (${listRes.code}): ${listRes.message}`,
            warehouseId: params.warehouseId,
          },
        ],
        ctx,
      ),
    };
  }

  const activeReservedByBatch = new Map<BatchId, bigint>();
  const activeCountByBatch = new Map<BatchId, number>();
  const scopedActiveReservationsForP35: ReservationRecord[] = [];
  let excludedOtherWarehouseReservationCount = 0;
  let excludedTerminalReservationCount = 0;

  for (const commitment of listRes.data) {
    const rec = commitment.reservation;
    if (rec.identity.tenantId !== params.tenantId || rec.identity.productId !== params.productId) {
      return {
        ok: false,
        blocked: makeBlocked(
          'unresolved_reservations',
          [
            {
              code: 'RESERVATION_OWNERSHIP_MISMATCH',
              message: `Reservation "${rec.identity.id}" ownership does not match (${params.tenantId}, ${params.productId}).`,
              warehouseId: params.warehouseId,
              reservationId: rec.identity.id,
            },
          ],
          ctx,
        ),
      };
    }

    if (TERMINAL_RESERVATION_STATUSES.has(rec.lifecycle.status)) {
      excludedTerminalReservationCount += 1;
      continue;
    }

    // Active reservation: EVERY active allocation must carry verified warehouse attribution.
    if (!params.attributionSource) {
      return {
        ok: false,
        blocked: makeBlocked(
          'unresolved_reservations',
          [
            {
              code: 'RESERVATION_WAREHOUSE_ATTRIBUTION_UNAVAILABLE',
              message: `Active reservation "${rec.identity.id}" exists, but no authoritative warehouse attribution source is configured (P3.5 ReservationIdentity has no warehouseId).`,
              warehouseId: params.warehouseId,
              reservationId: rec.identity.id,
            },
          ],
          ctx,
        ),
      };
    }

    const matchingAllocations = [];
    let sawOtherWarehouse = false;

    for (const alloc of rec.allocations) {
      if (alloc.status !== ReservationAllocationStatus.Active) continue;
      const remaining =
        BigInt(alloc.allocatedQty) - BigInt(alloc.consumedQty) - BigInt(alloc.releasedQty);
      if (remaining <= 0n) continue;

      const attr = await params.attributionSource.getAllocationAttribution({
        tenantId: params.tenantId,
        reservationId: rec.identity.id,
        allocationId: alloc.identity.id,
      });

      if (!attr) {
        return {
          ok: false,
          blocked: makeBlocked(
            'unresolved_reservations',
            [
              {
                code: 'RESERVATION_WAREHOUSE_UNRESOLVED',
                message: `Active reservation "${rec.identity.id}" allocation "${alloc.identity.id}" lacks authoritative warehouse attribution.`,
                warehouseId: params.warehouseId,
                batchId: alloc.identity.batchId,
                reservationId: rec.identity.id,
              },
            ],
            ctx,
          ),
        };
      }

      if (
        attr.tenantId !== params.tenantId ||
        attr.productId !== params.productId ||
        attr.reservationId !== rec.identity.id ||
        attr.allocationId !== alloc.identity.id ||
        attr.batchId !== alloc.identity.batchId
      ) {
        return {
          ok: false,
          blocked: makeBlocked(
            'unresolved_reservations',
            [
              {
                code: 'RESERVATION_ATTRIBUTION_CONFLICT',
                message: `Warehouse attribution for reservation "${rec.identity.id}" allocation "${alloc.identity.id}" conflicts with reservation identity.`,
                warehouseId: params.warehouseId,
                batchId: alloc.identity.batchId,
                reservationId: rec.identity.id,
              },
            ],
            ctx,
          ),
        };
      }

      if (attr.mode === 'legacy_unassigned') {
        return {
          ok: false,
          blocked: makeBlocked(
            'unresolved_reservations',
            [
              {
                code: 'LEGACY_UNASSIGNED_RESERVATION_BLOCKED',
                message: `Active reservation "${rec.identity.id}" allocation "${alloc.identity.id}" is legacy_unassigned and cannot be safely mapped to warehouse "${params.warehouseId}".`,
                warehouseId: params.warehouseId,
                batchId: alloc.identity.batchId,
                reservationId: rec.identity.id,
              },
            ],
            ctx,
          ),
        };
      }

      if (attr.warehouseId === params.warehouseId) {
        matchingAllocations.push(alloc);
        const batchId = alloc.identity.batchId;
        activeReservedByBatch.set(batchId, (activeReservedByBatch.get(batchId) ?? 0n) + remaining);
        activeCountByBatch.set(batchId, (activeCountByBatch.get(batchId) ?? 0) + 1);
      } else {
        sawOtherWarehouse = true;
      }
    }

    if (matchingAllocations.length > 0 && sawOtherWarehouse) {
      return {
        ok: false,
        blocked: makeBlocked(
          'unresolved_reservations',
          [
            {
              code: 'CROSS_WAREHOUSE_RESERVATION_SPLIT_UNSUPPORTED',
              message: `Reservation "${rec.identity.id}" spans multiple warehouses; cross-warehouse reservation splitting is prohibited.`,
              warehouseId: params.warehouseId,
              reservationId: rec.identity.id,
            },
          ],
          ctx,
        ),
      };
    }

    if (matchingAllocations.length > 0) {
      // Pass the authoritative ReservationRecord verbatim to P3.5 so P3.5
      // validates lifecycle/allocation invariants and subtracts once.
      scopedActiveReservationsForP35.push(rec);
    } else if (sawOtherWarehouse) {
      excludedOtherWarehouseReservationCount += 1;
    }
  }

  return {
    ok: true,
    value: {
      activeReservedByBatch,
      activeCountByBatch,
      scopedActiveReservationsForP35,
      excludedOtherWarehouseReservationCount,
      excludedTerminalReservationCount,
      hasUnattributedActiveNonBatchReservation: false,
    },
  };
}

// ---------------------------------------------------------------------------
// Adapter: P3.6.5 ProjectedWarehousePositionRecord -> P3.4 ProjectedBatchBalanceRecord
// ---------------------------------------------------------------------------

function adaptWarehousePositionToBatchProjection(
  pos: ProjectedWarehousePositionRecord,
  warehouseId: WarehouseId,
  actorId: string,
): ProjectedBatchBalanceRecord {
  if (
    pos.identity.warehouseScope !== 'attributed' ||
    pos.identity.position.warehouseId !== warehouseId ||
    pos.identity.position.trackingMode !== 'batch_tracked'
  ) {
    throw new Error('Only attributed batch_tracked positions in the selected warehouse may adapt to ProjectedBatchBalanceRecord.');
  }
  const p = pos.identity.position;
  return Object.freeze({
    tenantId: p.tenantId,
    productId: p.productId,
    batchId: p.batchId,
    baseUnitId: pos.baseUnitId,
    availableQty: pos.availableQty,
    unavailableQty: pos.unavailableQty,
    onHandQty: pos.onHandQty,
    projectionName: BATCH_PROJECTION_NAME,
    projectionSchemaVersion: BATCH_PROJECTION_SCHEMA_VERSION,
    lastProcessedMovementId: pos.lastProcessedMovementId,
    lastProcessedSequence: pos.lastProcessedSequence,
    lastTransactionId: null,
    processedMovementCount: pos.processedMovementCount,
    lastRebuildId: pos.lastRebuildId,
    lastRebuildSourceMaxSequence: pos.lastProcessedSequence,
    lastRepairReason: null,
    version: pos.version,
    updatedAt: pos.updatedAt,
    updatedBy: actorId,
  });
}

// ---------------------------------------------------------------------------
// Warehouse Availability, FEFO & Reservation Planning Service (Non-Mutating)
// ---------------------------------------------------------------------------

export interface WarehouseAvailabilityPlanningServiceDeps {
  readonly warehouseRepository: WarehouseRepository;
  readonly ledgerRepository: StockLedgerRepository;
  readonly projectionStore: InMemoryWarehouseStockProjectionStore;
  readonly projectionService: WarehouseStockProjectionService;
  readonly batchRepository: ProductBatchRepository;
  readonly reservationRepository?: ReservationRepository | null;
  readonly reservationAttributionSource?: WarehouseReservationAttributionSource | null;
}

export class WarehouseAvailabilityPlanningService {
  private readonly warehouseRepository: WarehouseRepository;
  private readonly ledgerRepository: StockLedgerRepository;
  private readonly projectionStore: InMemoryWarehouseStockProjectionStore;
  private readonly projectionService: WarehouseStockProjectionService;
  private readonly batchRepository: ProductBatchRepository;
  private readonly reservationRepository: ReservationRepository | null;
  private readonly reservationAttributionSource: WarehouseReservationAttributionSource | null;

  constructor(deps: WarehouseAvailabilityPlanningServiceDeps) {
    this.warehouseRepository = deps.warehouseRepository;
    this.ledgerRepository = deps.ledgerRepository;
    this.projectionStore = deps.projectionStore;
    this.projectionService = deps.projectionService;
    this.batchRepository = deps.batchRepository;
    this.reservationRepository = deps.reservationRepository ?? null;
    this.reservationAttributionSource = deps.reservationAttributionSource ?? null;
  }

  private async authorizeAndVerifyWarehouse(
    ctx: WarehousePlanningRequestContext,
    rawWarehouseId: unknown,
    rawProductId: unknown,
  ): Promise<
    | {
        readonly ok: true;
        readonly tenantId: TenantId;
        readonly warehouseId: WarehouseId;
        readonly warehouse: WarehouseRecord;
        readonly productId: ProductId;
        readonly actorId: string;
      }
    | { readonly ok: false; readonly blocked: WarehousePlanningBlockedResult }
  > {
    if (!ctx?.principal) {
      return {
        ok: false,
        blocked: makeBlocked(
          'unauthorized',
          [
            {
              code: 'AUTHENTICATION_REQUIRED',
              message: 'Authenticated principal is required for warehouse planning.',
            },
          ],
          {},
        ),
      };
    }

    const guard = evaluateGovernanceGuard({
      principal: ctx.principal,
      targetTenantId: ctx.targetTenantId,
      requiredPermission: INVENTORY_PERMISSIONS.READ,
      isStateMutating: false,
    });
    if (!guard.allowed) {
      return {
        ok: false,
        blocked: makeBlocked(
          'unauthorized',
          [{ code: 'AUTHORIZATION_DENIED', message: guard.reason }],
          { tenantId: ctx.targetTenantId },
        ),
      };
    }

    const whIdRes = validateWarehouseId(rawWarehouseId, 'warehouseId');
    if (!whIdRes.valid) {
      return {
        ok: false,
        blocked: makeBlocked(
          'invalid_input',
          [
            {
              code: 'MISSING_OR_INVALID_WAREHOUSE_ID',
              message:
                'An explicit valid warehouseId is required; default or automatic warehouse selection is prohibited.',
            },
          ],
          { tenantId: ctx.targetTenantId },
        ),
      };
    }
    const warehouseId = whIdRes.value;

    const prodRes = validateBatchIdentifierStrict(rawProductId, 'productId');
    if (!prodRes.valid) {
      return {
        ok: false,
        blocked: makeBlocked(
          'invalid_input',
          [{ code: 'INVALID_PRODUCT_ID', message: prodRes.message }],
          { tenantId: ctx.targetTenantId, warehouseId },
        ),
      };
    }
    const productId = prodRes.value as ProductId;

    // Never treat a requested warehouseId as proof of authorization/ownership.
    const whRes = await this.warehouseRepository.getWarehouseById(ctx.targetTenantId, warehouseId);
    if (!whRes.ok) {
      return {
        ok: false,
        blocked: makeBlocked(
          'warehouse_not_found',
          [
            {
              code: 'WAREHOUSE_NOT_FOUND',
              message: `Warehouse "${warehouseId}" was not found in tenant "${ctx.targetTenantId}".`,
              warehouseId,
            },
          ],
          { tenantId: ctx.targetTenantId, warehouseId, productId },
        ),
      };
    }

    return {
      ok: true,
      tenantId: ctx.targetTenantId,
      warehouseId,
      warehouse: whRes.data,
      productId,
      actorId: ctx.principal.actorId,
    };
  }

  private async evaluateVerifiedAvailabilityInternal(
    ctx: WarehousePlanningRequestContext,
    warehouseId: WarehouseId,
    productId: ProductId,
  ): Promise<
    | {
        readonly ok: true;
        readonly snapshot: WarehouseAvailabilitySnapshot;
        readonly warehousePositions: readonly ProjectedWarehousePositionRecord[];
        readonly ledgerEvidence: ScopedLedgerEvidence;
        readonly reservations: ResolvedWarehouseReservations;
        readonly actorId: string;
      }
    | { readonly ok: false; readonly blocked: WarehousePlanningBlockedResult }
  > {
    const auth = await this.authorizeAndVerifyWarehouse(ctx, warehouseId, productId);
    if (!auth.ok) return auth;

    const idCtx = {
      tenantId: auth.tenantId,
      warehouseId: auth.warehouseId,
      productId: auth.productId,
    };

    // 1. Authoritative read-only P3.6.5 reconciliation & completeness check.
    const recon = await this.projectionService.reconcileProductReadOnly(ctx, auth.productId);
    if (recon.completeness.missingPositionKeys.length > 0) {
      return {
        ok: false,
        blocked: makeBlocked(
          'incomplete_projection',
          [
            {
              code: 'INCOMPLETE_PROJECTION',
              message:
                recon.completeness.reason ??
                'Warehouse projection completeness could not be verified.',
              warehouseId: auth.warehouseId,
            },
          ],
          idCtx,
        ),
      };
    }

    const staleOrConflict = recon.discrepancies.filter(
      (d) =>
        d.code === 'STALE_CHECKPOINT' ||
        d.code === 'AHEAD_CHECKPOINT' ||
        d.code === 'UNVERIFIABLE_SEQUENCE' ||
        d.code === 'SEQUENCE_GAP' ||
        d.code === 'MISSING_MOVEMENTS' ||
        d.code === 'UNEXPECTED_MOVEMENT' ||
        d.code === 'CONFLICTING_MOVEMENT_PAYLOAD' ||
        d.code === 'REVERSAL_WAREHOUSE_MISMATCH',
    );
    if (staleOrConflict.length > 0) {
      return {
        ok: false,
        blocked: makeBlocked(
          'stale_projection',
          staleOrConflict.map((d) => ({
            code: d.code,
            message: d.message,
            warehouseId: auth.warehouseId,
            ...(d.positionKey ? { positionKey: d.positionKey } : {}),
          })),
          idCtx,
        ),
      };
    }

    if (!recon.completeness.isComplete) {
      return {
        ok: false,
        blocked: makeBlocked(
          'incomplete_projection',
          [
            {
              code: 'INCOMPLETE_PROJECTION',
              message:
                recon.completeness.reason ??
                'Warehouse projection completeness could not be verified.',
              warehouseId: auth.warehouseId,
            },
          ],
          idCtx,
        ),
      };
    }

    if (!recon.ok) {
      return {
        ok: false,
        blocked: makeBlocked(
          'incomplete_projection',
          recon.discrepancies.map((d) => ({
            code: d.code,
            message: d.message,
            warehouseId: auth.warehouseId,
            ...(d.positionKey ? { positionKey: d.positionKey } : {}),
          })),
          idCtx,
        ),
      };
    }

    // 2. Partition P3.6.5 positions strictly: selected warehouse vs other warehouses vs legacy_unassigned.
    const allPositions = this.projectionStore.listPositionsByProduct(auth.tenantId, auth.productId);
    const warehousePositions: ProjectedWarehousePositionRecord[] = [];
    let excludedLegacyPositionCount = 0;
    let excludedOtherWarehousePositionCount = 0;

    for (const pos of allPositions) {
      if (pos.identity.warehouseScope === 'legacy_unassigned') {
        excludedLegacyPositionCount += 1;
        continue;
      }
      if (pos.identity.position.warehouseId === auth.warehouseId) {
        warehousePositions.push(pos);
      } else {
        excludedOtherWarehousePositionCount += 1;
      }
    }

    // Never treat missing warehouse projection as zero stock.
    if (warehousePositions.length === 0) {
      return {
        ok: false,
        blocked: makeBlocked(
          'incomplete_projection',
          [
            {
              code: 'MISSING_WAREHOUSE_PROJECTION',
              message: `No attributed projection exists for product "${auth.productId}" in warehouse "${auth.warehouseId}". Missing projection never implies zero stock.`,
              warehouseId: auth.warehouseId,
            },
          ],
          idCtx,
        ),
      };
    }

    // 3. Derive per-position authoritative sequences directly from P3.3 ledger.
    const ledgerEvidence = await loadWarehouseScopedLedgerEvidence({
      ledgerRepository: this.ledgerRepository,
      tenantId: auth.tenantId,
      warehouseId: auth.warehouseId,
      productId: auth.productId,
    });

    // Verify per-position freshness against ledger evidence.
    for (const pos of warehousePositions) {
      if (pos.identity.warehouseScope !== 'attributed') continue;
      const p = pos.identity.position;
      const seqInfo =
        p.trackingMode === 'batch_tracked'
          ? ledgerEvidence.batchSeqByBatchId.get(p.batchId)
          : ledgerEvidence.nonBatchSeq;
      const authMaxSeq = seqInfo ? seqInfo.latestSequence.toString() : null;
      const freshness = evaluateWarehousePositionFreshness(pos.positionKey, pos, authMaxSeq);
      if (freshness.status !== 'fresh') {
        return {
          ok: false,
          blocked: makeBlocked(
            freshness.status === 'missing_projection' ? 'incomplete_projection' : 'stale_projection',
            [
              {
                code: `POSITION_${freshness.status.toUpperCase()}`,
                message: freshness.reason,
                warehouseId: auth.warehouseId,
                positionKey: pos.positionKey,
                ...(p.trackingMode === 'batch_tracked' ? { batchId: p.batchId } : {}),
              },
            ],
            idCtx,
          ),
        };
      }
    }

    // 4. Resolve authoritative warehouse-scoped reservations (fail closed if unavailable/unattributed).
    const resOutcome = await resolveAuthoritativeWarehouseReservations({
      reservationRepository: this.reservationRepository,
      attributionSource: this.reservationAttributionSource,
      tenantId: auth.tenantId,
      warehouseId: auth.warehouseId,
      productId: auth.productId,
    });
    if (!resOutcome.ok) return resOutcome;
    const reservations = resOutcome.value;

    // 5. Verify no active reservation references a batch absent from this warehouse's projections.
    const warehouseBatchIds = new Set<BatchId>();
    for (const pos of warehousePositions) {
      if (
        pos.identity.warehouseScope === 'attributed' &&
        pos.identity.position.trackingMode === 'batch_tracked'
      ) {
        warehouseBatchIds.add(pos.identity.position.batchId);
      }
    }
    for (const reservedBatchId of reservations.activeReservedByBatch.keys()) {
      if (!warehouseBatchIds.has(reservedBatchId)) {
        return {
          ok: false,
          blocked: makeBlocked(
            'incomplete_projection',
            [
              {
                code: 'MISSING_BATCH_PROJECTION_FOR_RESERVATION',
                message: `Active reservation references batch "${reservedBatchId}" in warehouse "${auth.warehouseId}", which has no projected position.`,
                warehouseId: auth.warehouseId,
                batchId: reservedBatchId,
              },
            ],
            idCtx,
          ),
        };
      }
    }

    // 6. Compute exact BigInt warehouse availability (subtract reservations strictly once).
    let totalOnHand = 0n;
    let totalPhysicalAvail = 0n;
    let totalBlocked = 0n;
    let totalReserved = 0n;
    let totalNet = 0n;
    const positionResults: WarehousePositionAvailability[] = [];

    for (const pos of warehousePositions) {
      if (pos.identity.warehouseScope !== 'attributed') continue;
      const p = pos.identity.position;
      const physAvail = BigInt(pos.availableQty);
      const blocked = BigInt(pos.unavailableQty);
      const physOnHand = BigInt(pos.onHandQty);
      if (physOnHand !== physAvail + blocked) {
        return {
          ok: false,
          blocked: makeBlocked(
            'stale_projection',
            [
              {
                code: 'CONTRADICTORY_PROJECTION_BALANCE',
                message: `Position "${pos.positionKey}" violates onHandQty = availableQty + unavailableQty.`,
                warehouseId: auth.warehouseId,
                positionKey: pos.positionKey,
              },
            ],
            idCtx,
          ),
        };
      }

      const activeReserved =
        p.trackingMode === 'batch_tracked'
          ? (reservations.activeReservedByBatch.get(p.batchId) ?? 0n)
          : 0n;
      const activeCount =
        p.trackingMode === 'batch_tracked'
          ? (reservations.activeCountByBatch.get(p.batchId) ?? 0)
          : 0;

      if (activeReserved > physAvail) {
        return {
          ok: false,
          blocked: makeBlocked(
            'stale_projection',
            [
              {
                code: 'RESERVED_EXCEEDS_AVAILABLE',
                message: `Active reserved (${activeReserved.toString()}) exceeds physical available (${physAvail.toString()}) for position "${pos.positionKey}".`,
                warehouseId: auth.warehouseId,
                positionKey: pos.positionKey,
                ...(p.trackingMode === 'batch_tracked' ? { batchId: p.batchId } : {}),
              },
            ],
            idCtx,
          ),
        };
      }

      const netAvail = physAvail - activeReserved;
      const seqInfo =
        p.trackingMode === 'batch_tracked'
          ? ledgerEvidence.batchSeqByBatchId.get(p.batchId)!
          : ledgerEvidence.nonBatchSeq!;

      totalOnHand += physOnHand;
      totalPhysicalAvail += physAvail;
      totalBlocked += blocked;
      totalReserved += activeReserved;
      totalNet += netAvail;

      positionResults.push(
        Object.freeze({
          positionKey: pos.positionKey,
          tenantId: auth.tenantId,
          warehouseId: auth.warehouseId,
          productId: auth.productId,
          trackingMode: p.trackingMode,
          batchId: p.trackingMode === 'batch_tracked' ? p.batchId : null,
          baseUnitId: pos.baseUnitId,
          physicalOnHandQty: serializeScaledQuantity(asScaledQuantity(physOnHand)),
          physicalAvailableQty: serializeScaledQuantity(asScaledQuantity(physAvail)),
          blockedUnavailableQty: serializeScaledQuantity(asScaledQuantity(blocked)),
          activeReservedQty: serializeScaledQuantity(asScaledQuantity(activeReserved)),
          netAvailableQty: serializeScaledQuantity(asScaledQuantity(netAvail)),
          availabilityBasis: 'physical_available',
          reservationSubtractedOnce: true,
          activeReservationCount: activeCount,
          lastProcessedSequence: pos.lastProcessedSequence!,
          latestAuthoritativeSequence: seqInfo.latestSequence.toString(),
          freshnessStatus: 'fresh',
        }),
      );
    }

    const snapshot: WarehouseAvailabilitySnapshot = Object.freeze({
      ok: true,
      isReadOnly: true,
      executionAuthorized: false,
      mutatedState: false,
      tenantId: auth.tenantId,
      warehouseId: auth.warehouseId,
      warehouse: auth.warehouse,
      productId: auth.productId,
      availabilityBasis: 'physical_available',
      reservationSubtractedOnce: true,
      positions: Object.freeze(positionResults),
      totalPhysicalOnHandQty: serializeScaledQuantity(asScaledQuantity(totalOnHand)),
      totalPhysicalAvailableQty: serializeScaledQuantity(asScaledQuantity(totalPhysicalAvail)),
      totalBlockedUnavailableQty: serializeScaledQuantity(asScaledQuantity(totalBlocked)),
      totalActiveReservedQty: serializeScaledQuantity(asScaledQuantity(totalReserved)),
      totalNetAvailableQty: serializeScaledQuantity(asScaledQuantity(totalNet)),
      excludedLegacyPositionCount,
      excludedOtherWarehousePositionCount,
      excludedOtherWarehouseReservationCount: reservations.excludedOtherWarehouseReservationCount,
      excludedTerminalReservationCount: reservations.excludedTerminalReservationCount,
      completeness: recon.completeness,
    });

    return {
      ok: true,
      snapshot,
      warehousePositions,
      ledgerEvidence,
      reservations,
      actorId: auth.actorId,
    };
  }

  /**
   * Single authoritative read-only warehouse-scoped availability query.
   * Rejects untrusted caller-supplied totals/freshness fields.
   */
  async getWarehouseAvailability(
    ctx: WarehousePlanningRequestContext,
    input: { readonly warehouseId: WarehouseId; readonly productId: ProductId },
  ): Promise<WarehouseAvailabilityResult> {
    const unknownIssues = checkUnknownInputKeys(input, ALLOWED_AVAILABILITY_INPUT_KEYS);
    if (unknownIssues.length > 0) {
      return makeBlocked('invalid_input', unknownIssues, { tenantId: ctx?.targetTenantId ?? null });
    }
    const res = await this.evaluateVerifiedAvailabilityInternal(
      ctx,
      input.warehouseId,
      input.productId,
    );
    return res.ok ? res.snapshot : res.blocked;
  }

  /**
   * Warehouse-scoped FEFO planning delegating eligibility, expiry boundary, and
   * deterministic ordering EXCLUSIVELY to P3.4 `planFefoAllocation`.
   */
  async planWarehouseFefo(
    ctx: WarehousePlanningRequestContext,
    input: WarehouseFefoPlanningInput,
  ): Promise<WarehouseFefoPlanResult> {
    const unknownIssues = checkUnknownInputKeys(input, ALLOWED_FEFO_INPUT_KEYS);
    if (unknownIssues.length > 0) {
      return makeBlocked('invalid_input', unknownIssues, { tenantId: ctx?.targetTenantId ?? null });
    }

    const availRes = await this.evaluateVerifiedAvailabilityInternal(
      ctx,
      input.warehouseId,
      input.productId,
    );
    if (!availRes.ok) return availRes.blocked;

    const deduct = input.deductActiveReservations ?? true;
    const availByBatch = new Map<BatchId, WarehousePositionAvailability>();
    for (const pos of availRes.snapshot.positions) {
      if (pos.trackingMode === 'batch_tracked' && pos.batchId !== null) {
        availByBatch.set(pos.batchId, pos);
      }
    }

    const candidates: FefoBatchCandidate[] = [];
    for (const pos of availRes.warehousePositions) {
      if (
        pos.identity.warehouseScope !== 'attributed' ||
        pos.identity.position.trackingMode !== 'batch_tracked'
      ) {
        // Non-batch positions are strictly excluded from batch-level FEFO candidates.
        continue;
      }
      const batchId = pos.identity.position.batchId;
      const batch: ProductBatchRecord | null = await this.batchRepository.getBatchById(
        availRes.snapshot.tenantId,
        batchId,
      );
      if (!batch) {
        return makeBlocked(
          'missing_batch_record',
          [
            {
              code: 'MISSING_BATCH_RECORD',
              message: `Batch "${batchId}" not found in authoritative ProductBatchRepository.`,
              warehouseId: input.warehouseId,
              batchId,
            },
          ],
          {
            tenantId: availRes.snapshot.tenantId,
            warehouseId: input.warehouseId,
            productId: input.productId,
          },
        );
      }

      const seqInfo = availRes.ledgerEvidence.batchSeqByBatchId.get(batchId);
      const posAvail = availByBatch.get(batchId)!;
      const baseBalance = adaptWarehousePositionToBatchProjection(
        pos,
        input.warehouseId,
        availRes.actorId,
      );
      const effectiveAvail = deduct
        ? BigInt(posAvail.netAvailableQty)
        : BigInt(posAvail.physicalAvailableQty);
      const blocked = BigInt(posAvail.blockedUnavailableQty);
      const balance: ProjectedBatchBalanceRecord = Object.freeze({
        ...baseBalance,
        availableQty: serializeScaledQuantity(asScaledQuantity(effectiveAvail)),
        onHandQty: serializeScaledQuantity(asScaledQuantity(effectiveAvail + blocked)),
      });

      candidates.push({
        batch,
        balance,
        verifiedReceiptSequence: seqInfo?.earliestReceiptSequence?.toString() ?? null,
      });
    }

    const fefoPlan = planFefoAllocation({
      tenantId: availRes.snapshot.tenantId,
      productId: input.productId,
      ...(input.baseUnitId !== undefined ? { baseUnitId: input.baseUnitId } : {}),
      requestedQuantity: input.requestedQuantity,
      ...(input.businessDate !== undefined ? { businessDate: input.businessDate } : {}),
      ...(input.businessTime !== undefined ? { businessTime: input.businessTime } : {}),
      policy: input.policy,
      candidates,
      projectionCompleteness: availRes.snapshot.completeness.batchCompleteness,
    });

    return Object.freeze({
      ok: true,
      isReadOnly: true,
      executionAuthorized: false,
      mutatedState: false,
      warehouseSelectionBoundary: 'explicit_caller_selected',
      fefoAuthority: 'p3_4_planFefoAllocation',
      availabilityAuthority: 'single_warehouse_availability_boundary',
      tenantId: availRes.snapshot.tenantId,
      warehouseId: input.warehouseId,
      productId: input.productId,
      availabilityBasis: 'physical_available',
      reservationsDeductedOnce: deduct,
      excludedLegacyPositionCount: availRes.snapshot.excludedLegacyPositionCount,
      excludedOtherWarehouseReservationCount:
        availRes.snapshot.excludedOtherWarehouseReservationCount,
      availabilitySnapshot: availRes.snapshot,
      fefoPlan,
    });
  }

  /**
   * Warehouse-scoped reservation planning reusing P3.5 `planReservationAllocation`
   * (and transitively P3.4 `planFefoAllocation`) with explicit `physical_available`
   * basis, verified warehouse-scoped completeness/freshness, and strictly
   * filtered authoritative reservations (zero double subtraction, zero leakage).
   */
  async planWarehouseReservation(
    ctx: WarehousePlanningRequestContext,
    input: WarehouseReservationPlanningInput,
  ): Promise<WarehouseReservationPlanResult> {
    const unknownIssues = checkUnknownInputKeys(input, ALLOWED_RESERVATION_INPUT_KEYS);
    if (unknownIssues.length > 0) {
      return makeBlocked('invalid_input', unknownIssues, { tenantId: ctx?.targetTenantId ?? null });
    }

    const availRes = await this.evaluateVerifiedAvailabilityInternal(
      ctx,
      input.warehouseId,
      input.productId,
    );
    if (!availRes.ok) return availRes.blocked;

    const candidates: ReservationBatchCandidate[] = [];
    for (const pos of availRes.warehousePositions) {
      if (
        pos.identity.warehouseScope !== 'attributed' ||
        pos.identity.position.trackingMode !== 'batch_tracked'
      ) {
        continue;
      }
      const batchId = pos.identity.position.batchId;
      const batch = await this.batchRepository.getBatchById(availRes.snapshot.tenantId, batchId);
      if (!batch) {
        return makeBlocked(
          'missing_batch_record',
          [
            {
              code: 'MISSING_BATCH_RECORD',
              message: `Batch "${batchId}" not found in authoritative ProductBatchRepository.`,
              warehouseId: input.warehouseId,
              batchId,
            },
          ],
          {
            tenantId: availRes.snapshot.tenantId,
            warehouseId: input.warehouseId,
            productId: input.productId,
          },
        );
      }

      const seqInfo = availRes.ledgerEvidence.batchSeqByBatchId.get(batchId)!;
      // Pass raw physical warehouse balance (NOT pre-netted) so P3.5 subtracts once.
      const balance = adaptWarehousePositionToBatchProjection(
        pos,
        input.warehouseId,
        availRes.actorId,
      );
      candidates.push({
        batch,
        balance,
        verifiedReceiptSequence: seqInfo.earliestReceiptSequence?.toString() ?? null,
        latestAuthoritativeBatchSequence: seqInfo.latestSequence.toString(),
      });
    }

    const batchCompleteness: BatchProjectionCompleteness =
      availRes.snapshot.completeness.batchCompleteness;
    const availabilityBasis: ReservationAvailabilityBasis = 'physical_available';

    const reservationPlan = planReservationAllocation({
      tenantId: availRes.snapshot.tenantId,
      productId: input.productId,
      ...(input.baseUnitId !== undefined ? { baseUnitId: input.baseUnitId } : {}),
      requestedQuantity: input.requestedQuantity,
      ...(input.businessDate !== undefined ? { businessDate: input.businessDate } : {}),
      ...(input.businessTime !== undefined ? { businessTime: input.businessTime } : {}),
      availabilityBasis,
      expiryTrackingRequired: input.expiryTrackingRequired,
      ...(input.policyConfig !== undefined ? { policyConfig: input.policyConfig } : {}),
      candidates,
      existingReservations: availRes.reservations.scopedActiveReservationsForP35,
      projectionCompleteness: batchCompleteness,
    });

    const warehouseAllocations: WarehouseReservationAllocationLine[] =
      reservationPlan.status === 'allocated'
        ? reservationPlan.allocations.map((line) =>
            Object.freeze({
              tenantId: availRes.snapshot.tenantId,
              warehouseId: input.warehouseId,
              productId: input.productId,
              batchId: line.batchId,
              batchNumber: line.batchNumber,
              baseUnitId: line.baseUnitId,
              rank: line.rank,
              expiryDate: line.expiryDate,
              verifiedReceiptSequence: line.verifiedReceiptSequence,
              availableBeforeQty: line.availableBeforeQty,
              allocatedQty: line.allocatedQty,
              availableAfterPlannedQty: line.availableAfterPlannedQty,
            }),
          )
        : [];

    return Object.freeze({
      ok: true,
      isReadOnly: true,
      executionAuthorized: false,
      mutatedState: false,
      warehouseSelectionBoundary: 'explicit_caller_selected',
      reservationAuthority: 'p3_5_planReservationAllocation',
      fefoAuthority: 'p3_4_planFefoAllocation',
      tenantId: availRes.snapshot.tenantId,
      warehouseId: input.warehouseId,
      productId: input.productId,
      availabilityBasis,
      reservationSubtractedOnce: true,
      excludedLegacyPositionCount: availRes.snapshot.excludedLegacyPositionCount,
      excludedOtherWarehousePositionCount: availRes.snapshot.excludedOtherWarehousePositionCount,
      excludedOtherWarehouseReservationCount:
        availRes.snapshot.excludedOtherWarehouseReservationCount,
      excludedTerminalReservationCount: availRes.snapshot.excludedTerminalReservationCount,
      warehouseAllocations: Object.freeze(warehouseAllocations),
      reservationPlan,
      availabilitySnapshot: availRes.snapshot,
    });
  }
}

export { ExpiryBoundaryPolicy };
