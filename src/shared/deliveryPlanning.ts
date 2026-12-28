/**
 * P8.07 — Pure Advisory Delivery Trip Planning & Capacity Evaluation.
 *
 * Organizes eligible P6 fulfilment demand into a draft `DeliveryTrip`, grouped
 * `DeliveryStop[]`, and traceable `DeliveryStopLine[]`, reusing P8.03–P8.06
 * contracts, P5 outlet location metadata, P6 sales order statuses, P7 dispatch
 * readiness references, and P3.7 `VehicleCapacitySpec` dimensions verbatim.
 *
 * STRICT AUTHORITY & NON-CLAIM BOUNDARIES:
 * - Planning is strictly ADVISORY: NEVER reserves inventory, picks/packs/dispatches
 *   goods, assigns/authorizes drivers, creates manifests/handovers, mutates P6
 *   order/fulfilment status, or guarantees stock availability.
 * - Missing vehicle capacity produces explicit `UNKNOWN` / `MISSING_LIMIT`
 *   outcomes — NEVER assumes unlimited capacity.
 * - Exact `BigInt` scaled quantities (`QUANTITY_SCALE = 1000`); zero floats.
 * - Zero mutation of caller-supplied inputs or prior draft plans.
 * - Preserves `DELIVERY_LOCK_SUB_TIER = '5.75'` and `WAREHOUSE_POSTING_DISABLED`.
 * - Deep-import only; `src/shared/index.ts` is intentionally NOT modified.
 */

import type { BatchId } from './batchInventory.ts';
import type { ProductId } from './catalogue.ts';
import type { UnitDimension, UnitId } from './catalogueTaxonomy.ts';
import {
  asDeliveryTripStopId,
  asDeliveryTripStopLineId,
  DELIVERY_CONTRACT_VERSION,
  DELIVERY_LOCK_SUB_TIER,
  MAX_DELIVERY_STOP_LINES,
  type DeliveryRouteRef,
  type DeliveryStop,
  type DeliveryStopLine,
  type DeliveryTrip,
  type DeliveryTripId,
  type DeliveryTripStopId,
} from './deliveryContracts.ts';
import {
  planAdvisoryStopSequence,
  type RoutePlanResult,
  type RouteSequencingMode,
  type StopTimeWindowInput,
} from './deliveryRoutePlanning.ts';
import {
  buildDeliveryDiagnostic,
  DeliveryEngineErrorCode,
  type DeliveryWorkflowDiagnostic,
} from './deliveryWorkflowErrors.ts';
import {
  validateAuthorityBoundariesInvariant,
  validateIdentityAndUpstreamReferences,
  type AuthorityBoundaryClaims,
  type UpstreamAuthorityRefCheck,
} from './deliveryWorkflowInvariants.ts';
import { MAX_INVENTORY_SCALED_QUANTITY } from './inventory.ts';
import type {
  OutletGeographicCoordinatesRef,
  OutletId,
  OutletLocationState,
} from './outletIdentityContracts.ts';
import type { CustomerId, PartyId } from './partyIdentityContracts.ts';
import { asScaledQuantity, type ScaledQuantity } from './quantity.ts';
import {
  SALES_ORDER_TERMINAL_STATES,
  type SalesOrderId,
  type SalesOrderLineId,
  type SalesOrderStatus,
} from './salesOrderContracts.ts';
import type { ActorId, TenantId } from './security.ts';
import {
  CAPACITY_DIMENSION_TO_UNIT_DIMENSION,
  type CapacityDimension,
  type CapacityUtilizationSummary,
  type DeliveryRefId,
  type NormalizedCapacityMeasurement,
  type VanLoadPlanId,
  type VehicleCapacitySpec,
} from './vanLoadPlanningContracts.ts';
import type { WarehouseId } from './warehouse.ts';
import type { DispatchReadinessResult } from './warehousePackingDispatchContracts.ts';
import type { PackStagingWorkflowId } from './warehouseWorkflowContracts.ts';

export const DELIVERY_PLANNING_VERSION = 'p8.07.v1' as const;

/** Canonical code-unit comparator (locale-independent, 100% deterministic). */
function compareCodeUnits(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

const ELIGIBLE_SALES_ORDER_STATUSES: ReadonlySet<SalesOrderStatus> = new Set([
  'confirmed',
  'partially_fulfilled',
]);
const TERMINAL_SALES_ORDER_STATUSES: ReadonlySet<SalesOrderStatus> = new Set(
  SALES_ORDER_TERMINAL_STATES,
);

// ---------------------------------------------------------------------------
// Stable Planning Error Codes
// ---------------------------------------------------------------------------

export enum DeliveryPlanningErrorCode {
  IneligibleDemandStatus = 'DLV_PLAN_INELIGIBLE_DEMAND_STATUS',
  TerminalDemandForbidden = 'DLV_PLAN_TERMINAL_DEMAND_FORBIDDEN',
  StaleDemandSource = 'DLV_PLAN_STALE_DEMAND_SOURCE',
  DuplicateDemandAllocation = 'DLV_PLAN_DUPLICATE_DEMAND_ALLOCATION',
  QuantityMismatch = 'DLV_PLAN_QUANTITY_MISMATCH',
  UnitMismatch = 'DLV_PLAN_UNIT_MISMATCH',
  UnsupportedUnitDimension = 'DLV_PLAN_UNSUPPORTED_UNIT_DIMENSION',
  DestinationInvalid = 'DLV_PLAN_DESTINATION_INVALID',
  DestinationConflict = 'DLV_PLAN_DESTINATION_CONFLICT',
  MaxStopsExceeded = 'DLV_PLAN_MAX_STOPS_EXCEEDED',
  CapacityExceeded = 'DLV_PLAN_CAPACITY_EXCEEDED',
  CapacityUnknown = 'DLV_PLAN_CAPACITY_UNKNOWN',
  DispatchReadinessBlocked = 'DLV_PLAN_DISPATCH_READINESS_BLOCKED',
  NonDraftReplanForbidden = 'DLV_PLAN_NON_DRAFT_REPLAN_FORBIDDEN',
  RouteSequenceError = 'DLV_PLAN_ROUTE_SEQUENCE_ERROR',
}

export interface DeliveryPlanningIssue {
  readonly code: DeliveryPlanningErrorCode | DeliveryEngineErrorCode | string;
  readonly severity: 'error' | 'warning';
  readonly ref: string | null;
  readonly message: string;
}

// ---------------------------------------------------------------------------
// Input Contracts (Reusing Existing P5 / P6 / P7 / P3.7 Types)
// ---------------------------------------------------------------------------

export interface EligibleDemandDestination {
  readonly outletId: OutletId;
  readonly partyId: PartyId;
  readonly customerId: CustomerId;
  readonly locationState: OutletLocationState | null;
  readonly isDeliveryDestination: boolean;
  readonly regionOrZone: string | null;
  readonly cityCode: string | null;
  readonly addressTextPresent: boolean;
  readonly coordinates: OutletGeographicCoordinatesRef | null;
  readonly timeWindow: StopTimeWindowInput | null;
}

export interface FulfilmentDemandLineInput {
  readonly tenantId: TenantId;
  readonly warehouseId: WarehouseId;
  readonly salesOrderId: SalesOrderId;
  readonly salesOrderLineId: SalesOrderLineId;
  readonly salesOrderStatus: SalesOrderStatus;
  /** Whether P6 authoritatively cleared this order line for fulfilment planning. */
  readonly fulfilmentEligibleVerifiedByP6: boolean;
  /** Optimistic source version; compared against `expectedSourceVersion` when given. */
  readonly sourceOrderVersion: number;
  readonly expectedSourceVersion?: number | null;
  readonly isSourceStale?: boolean;
  readonly deliveryRefId: DeliveryRefId;
  readonly destination: EligibleDemandDestination;
  readonly productId: ProductId;
  readonly baseUnitId: UnitId;
  readonly baseUnitDimension: UnitDimension;
  readonly batchId: BatchId | null;
  /** Exact BigInt scaled remaining eligible demand quantity (`QUANTITY_SCALE = 1000`). */
  readonly sourceRemainingQty: ScaledQuantity;
  /** Exact BigInt scaled quantity requested on this draft trip. */
  readonly plannedQty: ScaledQuantity;
  /** Optional normalized load measurements for vehicle-capacity checks (no auto unit conversion). */
  readonly loadMeasurements?: readonly NormalizedCapacityMeasurement[];
  /** Optional P7 pack/staging dispatch readiness result (read-only reference). */
  readonly p7ReadinessRef?: {
    readonly packStagingId: PackStagingWorkflowId;
    readonly result: DispatchReadinessResult;
  } | null;
}

export interface ExistingTripAllocationRef {
  readonly tripId: DeliveryTripId;
  readonly salesOrderId: SalesOrderId;
  readonly salesOrderLineId: SalesOrderLineId;
  readonly allocatedQty: ScaledQuantity;
  readonly baseUnitId: UnitId;
}

export interface DeliveryPlanningConstraints {
  readonly maxStops: number | null;
  readonly vehicleCapacitySpec: VehicleCapacitySpec | null;
}

export interface PlanDeliveryTripInput {
  readonly tenantId: TenantId;
  readonly tripId: DeliveryTripId;
  readonly warehouseId: WarehouseId;
  readonly routeRef: DeliveryRouteRef | null;
  readonly vanLoadPlanId: VanLoadPlanId | null;
  readonly plannedDateIso: string;
  readonly createdByActorId: ActorId;
  readonly createdAtUtc: string;
  readonly demandLines: readonly FulfilmentDemandLineInput[];
  readonly existingAllocations?: readonly ExistingTripAllocationRef[];
  readonly constraints?: DeliveryPlanningConstraints | null;
  readonly sequencingMode: RouteSequencingMode;
  readonly manualStopOrder?: readonly DeliveryTripStopId[] | null;
  readonly depotCoordinates?: OutletGeographicCoordinatesRef | null;
  readonly requestedAuthorityClaims?: AuthorityBoundaryClaims | null;
}

// ---------------------------------------------------------------------------
// Output Contracts (Deeply Frozen, Strictly Advisory)
// ---------------------------------------------------------------------------

export interface TripQuantitySummaryLine {
  readonly productId: ProductId;
  readonly baseUnitId: UnitId;
  readonly batchId: BatchId | null;
  readonly totalPlannedQty: ScaledQuantity;
  readonly stopCount: number;
  readonly sourceLineCount: number;
}

export type CapacityEvaluationOverallStatus =
  | 'within_limit'
  | 'exceeded'
  | 'unknown_or_missing'
  | 'incompatible_unit';

export interface TripCapacitySummary {
  readonly status: CapacityEvaluationOverallStatus;
  readonly maxStops: number | null;
  readonly stopCount: number;
  readonly maxStopsStatus: 'WITHIN_LIMIT' | 'EXCEEDED' | 'UNKNOWN_UNCONFIGURED';
  readonly dimensions: readonly CapacityUtilizationSummary[];
}

export interface DeliveryDemandAllocationTrace {
  readonly salesOrderId: SalesOrderId;
  readonly salesOrderLineId: SalesOrderLineId;
  readonly deliveryRefId: DeliveryRefId;
  readonly stopId: DeliveryTripStopId;
  readonly baseUnitId: UnitId;
  readonly plannedQty: ScaledQuantity;
  readonly p7PackStagingId: PackStagingWorkflowId | null;
  readonly p7ReadinessStatus: 'ready_pending_authorization' | 'blocked' | 'not_supplied';
  readonly p7IsDispatchAuthorization: false;
}

export interface DeliveryTripPlanResult {
  readonly planningVersion: typeof DELIVERY_PLANNING_VERSION;
  readonly lockSubTier: typeof DELIVERY_LOCK_SUB_TIER;
  readonly valid: boolean;
  readonly draftTrip: DeliveryTrip | null;
  readonly stops: readonly DeliveryStop[];
  readonly routePlan: RoutePlanResult;
  readonly quantitySummary: readonly TripQuantitySummaryLine[];
  readonly capacitySummary: TripCapacitySummary;
  readonly allocationTrace: readonly DeliveryDemandAllocationTrace[];
  readonly issues: readonly DeliveryPlanningIssue[];
  readonly workflowDiagnostics: readonly DeliveryWorkflowDiagnostic[];
  // Non-claim governance flags (always constant literal types)
  readonly isAdvisoryPlanOnly: true;
  readonly reservesInventory: false;
  readonly picksPacksOrDispatchesGoods: false;
  readonly assignsOrAuthorizesDriver: false;
  readonly createsManifestOrHandover: false;
  readonly changesSalesOrderOrFulfilmentStatus: false;
  readonly guaranteesStockAvailability: false;
  readonly enablesWarehousePosting: false;
  readonly isPersisted: false;
}

// ---------------------------------------------------------------------------
// Internal Deep Freeze & Helpers
// ---------------------------------------------------------------------------

function deepFreeze<T>(value: T, seen = new WeakSet<object>()): T {
  if (value === null || typeof value !== 'object') return value;
  const obj = value as object;
  if (seen.has(obj)) return value;
  seen.add(obj);
  for (const key of Reflect.ownKeys(obj)) {
    const desc = Object.getOwnPropertyDescriptor(obj, key);
    if (desc && 'value' in desc) {
      deepFreeze(desc.value, seen);
    }
  }
  return Object.freeze(value);
}

function parseExactScaledString(raw: string | null): bigint | null {
  if (typeof raw !== 'string' || !/^\d+$/.test(raw)) return null;
  return BigInt(raw);
}

function makeEmptyRouteFallback(mode: RouteSequencingMode): RoutePlanResult {
  return planAdvisoryStopSequence({
    mode,
    stops: [],
    manualStopOrder: mode === 'manual' ? [] : undefined,
    tripIsMutableDraft: true,
  });
}

function makeDeterministicStopId(
  tripId: DeliveryTripId,
  outletId: OutletId,
  salesOrderId: SalesOrderId,
): DeliveryTripStopId {
  return asDeliveryTripStopId(`stop:${tripId}:${outletId}:${salesOrderId}`);
}

function evaluateVehicleCapacity(
  spec: VehicleCapacitySpec | null | undefined,
  tenantId: TenantId,
  demandLines: readonly FulfilmentDemandLineInput[],
  stopCount: number,
  maxStops: number | null,
  issues: DeliveryPlanningIssue[],
): TripCapacitySummary {
  let maxStopsStatus: 'WITHIN_LIMIT' | 'EXCEEDED' | 'UNKNOWN_UNCONFIGURED' =
    'UNKNOWN_UNCONFIGURED';
  if (maxStops === null || maxStops === undefined) {
    issues.push({
      code: DeliveryPlanningErrorCode.CapacityUnknown,
      severity: 'warning',
      ref: null,
      message: 'Maximum stop count is unconfigured (unknown); unlimited stops are NOT assumed.',
    });
  } else if (!Number.isSafeInteger(maxStops) || maxStops <= 0) {
    maxStopsStatus = 'EXCEEDED';
    issues.push({
      code: DeliveryPlanningErrorCode.MaxStopsExceeded,
      severity: 'error',
      ref: null,
      message: 'Configured maxStops must be a positive safe integer.',
    });
  } else if (stopCount > maxStops) {
    maxStopsStatus = 'EXCEEDED';
    issues.push({
      code: DeliveryPlanningErrorCode.MaxStopsExceeded,
      severity: 'error',
      ref: null,
      message: `Planned stop count (${stopCount}) exceeds configured maxStops (${maxStops}).`,
    });
  } else {
    maxStopsStatus = 'WITHIN_LIMIT';
  }

  if (!spec) {
    issues.push({
      code: DeliveryPlanningErrorCode.CapacityUnknown,
      severity: 'warning',
      ref: null,
      message: 'Vehicle capacity specification is missing (unknown); unlimited capacity is NOT assumed.',
    });
    return {
      status: maxStopsStatus === 'EXCEEDED' ? 'exceeded' : 'unknown_or_missing',
      maxStops: maxStops ?? null,
      stopCount,
      maxStopsStatus,
      dimensions: [],
    };
  }

  if (spec.tenantId !== tenantId) {
    issues.push({
      code: DeliveryEngineErrorCode.AuthorityDependencyUnavailable,
      severity: 'error',
      ref: spec.capacitySpecId,
      message: 'VehicleCapacitySpec belongs to a different tenant.',
    });
    return {
      status: 'unknown_or_missing',
      maxStops: maxStops ?? null,
      stopCount,
      maxStopsStatus,
      dimensions: [],
    };
  }

  const summaries: CapacityUtilizationSummary[] = [];
  let sawExceeded = maxStopsStatus === 'EXCEEDED';
  let sawUnknown = maxStopsStatus === 'UNKNOWN_UNCONFIGURED';
  let sawIncompatible = false;

  // Check for measurements referencing units incompatible with the dimension or spec.
  const limitByDimension = new Map<CapacityDimension, (typeof spec.limits)[number]>();
  for (const limit of spec.limits) {
    limitByDimension.set(limit.dimension, limit);
  }

  const loadTotals = new Map<CapacityDimension, bigint>();
  const missingLoadDim = new Set<CapacityDimension>();

  for (const line of demandLines) {
    for (const m of line.loadMeasurements ?? []) {
      const allowedUnitDims = CAPACITY_DIMENSION_TO_UNIT_DIMENSION[m.dimension];
      if (!allowedUnitDims || !allowedUnitDims.includes(m.unitDimension)) {
        sawIncompatible = true;
        issues.push({
          code: DeliveryPlanningErrorCode.UnsupportedUnitDimension,
          severity: 'error',
          ref: line.salesOrderLineId,
          message: `Measurement unit dimension "${m.unitDimension}" is incompatible with capacity dimension "${m.dimension}".`,
        });
        continue;
      }
      const limit = limitByDimension.get(m.dimension);
      if (limit && limit.unitId !== m.unitId) {
        sawIncompatible = true;
        issues.push({
          code: DeliveryPlanningErrorCode.UnitMismatch,
          severity: 'error',
          ref: line.salesOrderLineId,
          message: `Measurement unit "${m.unitCode}" (${m.unitId}) does not match capacity limit unit "${limit.unitCode}" (${limit.unitId}); implicit conversion is forbidden.`,
        });
        continue;
      }
      if (m.value === null) {
        missingLoadDim.add(m.dimension);
        continue;
      }
      const parsed = parseExactScaledString(m.value);
      if (parsed === null) {
        sawIncompatible = true;
        issues.push({
          code: DeliveryPlanningErrorCode.QuantityMismatch,
          severity: 'error',
          ref: line.salesOrderLineId,
          message: `Load measurement for "${m.dimension}" is not an exact non-negative scaled integer string.`,
        });
        continue;
      }
      loadTotals.set(m.dimension, (loadTotals.get(m.dimension) ?? 0n) + parsed);
    }
  }

  if (spec.limits.length === 0) {
    sawUnknown = true;
    issues.push({
      code: DeliveryPlanningErrorCode.CapacityUnknown,
      severity: 'warning',
      ref: spec.capacitySpecId,
      message: 'VehicleCapacitySpec defines zero limits (unknown); unlimited capacity is NOT assumed.',
    });
  }

  for (const limit of spec.limits) {
    const maxVal =
      limit.limitStatus === 'VERIFIED' ? parseExactScaledString(limit.maxLimit) : null;
    const totalVal = loadTotals.get(limit.dimension) ?? null;

    if (maxVal === null) {
      sawUnknown = true;
      issues.push({
        code: DeliveryPlanningErrorCode.CapacityUnknown,
        severity: 'warning',
        ref: spec.capacitySpecId,
        message: `Vehicle capacity limit for "${limit.dimension}" is ${limit.limitStatus}; unlimited capacity is NOT assumed.`,
      });
      summaries.push({
        dimension: limit.dimension,
        unitId: limit.unitId,
        unitCode: limit.unitCode,
        unitDimension: limit.unitDimension,
        totalLoadValue: totalVal !== null ? totalVal.toString() : null,
        maxLimit: null,
        remainingCapacity: null,
        exceeded: null,
        status: 'MISSING_LIMIT',
      });
      continue;
    }

    if (missingLoadDim.has(limit.dimension) || (totalVal === null && demandLines.length > 0)) {
      sawUnknown = true;
      issues.push({
        code: DeliveryPlanningErrorCode.CapacityUnknown,
        severity: 'warning',
        ref: spec.capacitySpecId,
        message: `Load measurements for "${limit.dimension}" are incomplete; capacity check cannot be verified.`,
      });
      summaries.push({
        dimension: limit.dimension,
        unitId: limit.unitId,
        unitCode: limit.unitCode,
        unitDimension: limit.unitDimension,
        totalLoadValue: totalVal !== null ? totalVal.toString() : null,
        maxLimit: maxVal.toString(),
        remainingCapacity: null,
        exceeded: null,
        status: 'MISSING_MEASUREMENT',
      });
      continue;
    }

    const effectiveTotal = totalVal ?? 0n;
    const exceeded = effectiveTotal > maxVal;
    if (exceeded) {
      sawExceeded = true;
      issues.push({
        code: DeliveryPlanningErrorCode.CapacityExceeded,
        severity: 'error',
        ref: spec.capacitySpecId,
        message: `Capacity overflow on "${limit.dimension}": total ${effectiveTotal} exceeds limit ${maxVal} (${limit.unitCode}).`,
      });
    }
    summaries.push({
      dimension: limit.dimension,
      unitId: limit.unitId,
      unitCode: limit.unitCode,
      unitDimension: limit.unitDimension,
      totalLoadValue: effectiveTotal.toString(),
      maxLimit: maxVal.toString(),
      remainingCapacity: (maxVal - effectiveTotal).toString(),
      exceeded,
      status: exceeded ? 'EXCEEDED' : 'WITHIN_LIMIT',
    });
  }

  let status: CapacityEvaluationOverallStatus = 'within_limit';
  if (sawIncompatible) status = 'incompatible_unit';
  else if (sawExceeded) status = 'exceeded';
  else if (sawUnknown) status = 'unknown_or_missing';

  return {
    status,
    maxStops: maxStops ?? null,
    stopCount,
    maxStopsStatus,
    dimensions: summaries,
  };
}

// ---------------------------------------------------------------------------
// Public Entry Points
// ---------------------------------------------------------------------------

/**
 * Create a deterministic, advisory draft delivery trip plan from eligible
 * P6 fulfilment demand lines. Zero mutations to caller inputs or external state.
 */
export function planDeliveryTrip(input: PlanDeliveryTripInput): DeliveryTripPlanResult {
  const issues: DeliveryPlanningIssue[] = [];
  const workflowDiagnostics: DeliveryWorkflowDiagnostic[] = [];

  // 1. P8.06 authority boundary non-claims check.
  if (input.requestedAuthorityClaims) {
    const authDiags = validateAuthorityBoundariesInvariant(
      'delivery_trip',
      input.requestedAuthorityClaims,
      input.tripId,
    );
    workflowDiagnostics.push(...authDiags);
    for (const d of authDiags) {
      issues.push({ code: d.code, severity: 'error', ref: input.tripId, message: d.message });
    }
  }

  // 2. Tenant scope & upstream P5/P6/P7 reference check via P8.06.
  const upstreamRefs: UpstreamAuthorityRefCheck[] = [];
  for (const line of input.demandLines) {
    upstreamRefs.push(
      {
        authority: 'P5',
        refName: 'outletId',
        refId: line.destination.outletId,
        refTenantId: line.tenantId,
        required: true,
        availability: 'verified_available',
      },
      {
        authority: 'P6',
        refName: 'salesOrderId',
        refId: line.salesOrderId,
        refTenantId: line.tenantId,
        required: true,
        availability: 'verified_available',
      },
    );
    if (line.p7ReadinessRef) {
      upstreamRefs.push({
        authority: 'P7',
        refName: 'packStagingId',
        refId: line.p7ReadinessRef.packStagingId,
        refTenantId: line.tenantId,
        required: true,
        availability: 'verified_available',
      });
    }
  }
  if (input.routeRef) {
    upstreamRefs.push({
      authority: 'P5',
      refName: 'routeRef.tenantId',
      refId: input.routeRef.routeId,
      refTenantId: input.routeRef.tenantId,
      required: false,
      availability: 'verified_available',
    });
  }

  const refDiags = validateIdentityAndUpstreamReferences({
    domain: 'delivery_trip',
    expectedTenantId: input.tenantId,
    entityRef: input.tripId,
    upstreamRefs,
  });
  workflowDiagnostics.push(...refDiags);
  for (const d of refDiags) {
    issues.push({ code: d.code, severity: 'error', ref: d.entityRef, message: d.message });
  }

  // 3. Track existing allocations across other trips for duplicate/over-allocation detection.
  const existingQtyByOrderLine = new Map<string, { qty: bigint; unitId: UnitId; tripIds: Set<string> }>();
  for (const alloc of input.existingAllocations ?? []) {
    const key = `${alloc.salesOrderId}\u0000${alloc.salesOrderLineId}`;
    const entry = existingQtyByOrderLine.get(key) ?? {
      qty: 0n,
      unitId: alloc.baseUnitId,
      tripIds: new Set<string>(),
    };
    if (entry.unitId !== alloc.baseUnitId) {
      issues.push({
        code: DeliveryPlanningErrorCode.UnitMismatch,
        severity: 'error',
        ref: alloc.salesOrderLineId,
        message: `Existing allocation unit mismatch on order line "${alloc.salesOrderLineId}".`,
      });
    }
    entry.qty += alloc.allocatedQty;
    if (alloc.tripId !== input.tripId) {
      entry.tripIds.add(alloc.tripId);
    }
    existingQtyByOrderLine.set(key, entry);
  }

  // 4. Validate each demand line and group into stops by (outletId, salesOrderId).
  const seenOrderLineKeys = new Set<string>();
  const destinationByOutlet = new Map<OutletId, EligibleDemandDestination>();
  const grouped = new Map<
    DeliveryTripStopId,
    {
      outletId: OutletId;
      partyId: PartyId;
      customerId: CustomerId;
      salesOrderId: SalesOrderId;
      deliveryRefId: DeliveryRefId;
      destination: EligibleDemandDestination;
      lines: FulfilmentDemandLineInput[];
    }
  >();

  for (const line of input.demandLines) {
    if (line.warehouseId !== input.warehouseId) {
      issues.push({
        code: DeliveryPlanningErrorCode.DestinationConflict,
        severity: 'error',
        ref: line.salesOrderLineId,
        message: `Demand line "${line.salesOrderLineId}" belongs to warehouse "${line.warehouseId}", not trip warehouse "${input.warehouseId}".`,
      });
      continue;
    }

    // Terminal vs ineligible vs stale source checks.
    if (TERMINAL_SALES_ORDER_STATUSES.has(line.salesOrderStatus)) {
      issues.push({
        code: DeliveryPlanningErrorCode.TerminalDemandForbidden,
        severity: 'error',
        ref: line.salesOrderId,
        message: `Cannot plan from terminal sales order "${line.salesOrderId}" (status "${line.salesOrderStatus}").`,
      });
      continue;
    }
    if (
      !ELIGIBLE_SALES_ORDER_STATUSES.has(line.salesOrderStatus) ||
      !line.fulfilmentEligibleVerifiedByP6
    ) {
      issues.push({
        code: DeliveryPlanningErrorCode.IneligibleDemandStatus,
        severity: 'error',
        ref: line.salesOrderId,
        message: `Order "${line.salesOrderId}" (status "${line.salesOrderStatus}", P6 verified=${line.fulfilmentEligibleVerifiedByP6}) is not eligible for trip planning.`,
      });
      continue;
    }
    if (
      line.isSourceStale === true ||
      (line.expectedSourceVersion != null &&
        line.sourceOrderVersion !== line.expectedSourceVersion)
    ) {
      issues.push({
        code: DeliveryPlanningErrorCode.StaleDemandSource,
        severity: 'error',
        ref: line.salesOrderId,
        message: `Order "${line.salesOrderId}" source version is stale (actual ${line.sourceOrderVersion}, expected ${line.expectedSourceVersion ?? 'fresh'}).`,
      });
      continue;
    }

    // Exact BigInt quantity validation.
    if (
      typeof line.sourceRemainingQty !== 'bigint' ||
      typeof line.plannedQty !== 'bigint' ||
      line.sourceRemainingQty <= 0n ||
      line.plannedQty <= 0n ||
      line.sourceRemainingQty > MAX_INVENTORY_SCALED_QUANTITY ||
      line.plannedQty > MAX_INVENTORY_SCALED_QUANTITY
    ) {
      const diag = buildDeliveryDiagnostic({
        code: DeliveryEngineErrorCode.QuantityPrecisionInvalid,
        domain: 'delivery_trip',
        entityRef: line.salesOrderLineId,
        message: 'sourceRemainingQty and plannedQty must be positive in-range BigInt ScaledQuantity values.',
        recoveryGuidance: 'Use exact scaled integer BigInt quantities (QUANTITY_SCALE = 1000).',
      });
      workflowDiagnostics.push(diag);
      issues.push({
        code: DeliveryPlanningErrorCode.QuantityMismatch,
        severity: 'error',
        ref: line.salesOrderLineId,
        message: diag.message,
      });
      continue;
    }

    // Duplicate allocation within this trip or across existing trips.
    const orderLineKey = `${line.salesOrderId}\u0000${line.salesOrderLineId}`;
    if (seenOrderLineKeys.has(orderLineKey)) {
      issues.push({
        code: DeliveryPlanningErrorCode.DuplicateDemandAllocation,
        severity: 'error',
        ref: line.salesOrderLineId,
        message: `Duplicate demand allocation for order line "${line.salesOrderLineId}" inside trip "${input.tripId}".`,
      });
      continue;
    }
    seenOrderLineKeys.add(orderLineKey);

    const existing = existingQtyByOrderLine.get(orderLineKey);
    if (existing && existing.tripIds.size > 0) {
      issues.push({
        code: DeliveryPlanningErrorCode.DuplicateDemandAllocation,
        severity: 'error',
        ref: line.salesOrderLineId,
        message: `Order line "${line.salesOrderLineId}" is already allocated on trip(s): ${Array.from(existing.tripIds).sort(compareCodeUnits).join(', ')}.`,
      });
      continue;
    }
    if (existing && existing.unitId !== line.baseUnitId) {
      issues.push({
        code: DeliveryPlanningErrorCode.UnitMismatch,
        severity: 'error',
        ref: line.salesOrderLineId,
        message: `Unit mismatch on order line "${line.salesOrderLineId}".`,
      });
      continue;
    }
    const alreadyAllocated = existing?.qty ?? 0n;
    if (line.plannedQty + alreadyAllocated > line.sourceRemainingQty) {
      issues.push({
        code: DeliveryPlanningErrorCode.QuantityMismatch,
        severity: 'error',
        ref: line.salesOrderLineId,
        message: `Planned quantity (${line.plannedQty}) + existing (${alreadyAllocated}) exceeds source remaining demand (${line.sourceRemainingQty}).`,
      });
      continue;
    }

    // Destination validation & conflict detection.
    const dest = line.destination;
    if (!dest.isDeliveryDestination) {
      issues.push({
        code: DeliveryPlanningErrorCode.DestinationInvalid,
        severity: 'error',
        ref: dest.outletId,
        message: `Outlet "${dest.outletId}" is not designated as a delivery destination.`,
      });
      continue;
    }
    if (dest.locationState === 'CONFLICTED' || dest.locationState === 'REJECTED') {
      issues.push({
        code: DeliveryPlanningErrorCode.DestinationConflict,
        severity: 'error',
        ref: dest.outletId,
        message: `Outlet "${dest.outletId}" has invalid/conflicted location state "${dest.locationState}".`,
      });
      continue;
    }
    const priorDest = destinationByOutlet.get(dest.outletId);
    if (
      priorDest &&
      (priorDest.customerId !== dest.customerId || priorDest.partyId !== dest.partyId)
    ) {
      issues.push({
        code: DeliveryPlanningErrorCode.DestinationConflict,
        severity: 'error',
        ref: dest.outletId,
        message: `Conflicting customer/party identity for delivery outlet "${dest.outletId}".`,
      });
      continue;
    }
    destinationByOutlet.set(dest.outletId, dest);

    // Optional P7 DispatchReadinessResult validation (authoritative source ref).
    if (line.p7ReadinessRef) {
      const res = line.p7ReadinessRef.result;
      if (res.salesOrderId !== line.salesOrderId) {
        issues.push({
          code: DeliveryPlanningErrorCode.DestinationConflict,
          severity: 'error',
          ref: line.p7ReadinessRef.packStagingId,
          message: `P7 DispatchReadinessResult salesOrderId mismatch for "${line.salesOrderId}".`,
        });
        continue;
      }
      if (res.readinessStatus === 'blocked') {
        issues.push({
          code: DeliveryPlanningErrorCode.DispatchReadinessBlocked,
          severity: 'warning',
          ref: line.p7ReadinessRef.packStagingId,
          message: `P7 staging "${line.p7ReadinessRef.packStagingId}" reports readinessStatus="blocked" (${res.blockingCodes.join(', ') || 'unspecified'}). Planning remains advisory only.`,
        });
      }
    }

    const stopId = makeDeterministicStopId(input.tripId, dest.outletId, line.salesOrderId);
    const group = grouped.get(stopId) ?? {
      outletId: dest.outletId,
      partyId: dest.partyId,
      customerId: dest.customerId,
      salesOrderId: line.salesOrderId,
      deliveryRefId: line.deliveryRefId,
      destination: dest,
      lines: [],
    };
    if (group.lines.length >= MAX_DELIVERY_STOP_LINES) {
      issues.push({
        code: DeliveryPlanningErrorCode.QuantityMismatch,
        severity: 'error',
        ref: stopId,
        message: `Stop "${stopId}" exceeds MAX_DELIVERY_STOP_LINES (${MAX_DELIVERY_STOP_LINES}).`,
      });
      continue;
    }
    group.lines.push(line);
    grouped.set(stopId, group);
  }

  // 5. Advisory route & stop sequencing.
  const routeCandidates = Array.from(grouped.entries()).map(([stopId, g]) => ({
    stopId,
    outletId: g.outletId,
    locationState: g.destination.locationState,
    isDeliveryDestination: g.destination.isDeliveryDestination,
    regionOrZone: g.destination.regionOrZone,
    cityCode: g.destination.cityCode,
    addressTextPresent: g.destination.addressTextPresent,
    coordinates: g.destination.coordinates,
    timeWindow: g.destination.timeWindow,
  }));

  const routePlan =
    routeCandidates.length > 0
      ? planAdvisoryStopSequence({
          mode: input.sequencingMode,
          stops: routeCandidates,
          manualStopOrder: input.manualStopOrder,
          depotCoordinates: input.depotCoordinates,
          tripIsMutableDraft: true,
        })
      : makeEmptyRouteFallback(input.sequencingMode);

  for (const rd of routePlan.diagnostics) {
    issues.push({
      code:
        rd.severity === 'error'
          ? DeliveryPlanningErrorCode.RouteSequenceError
          : rd.code,
      severity: rd.severity,
      ref: rd.stopId,
      message: rd.message,
    });
  }

  // 6. Capacity & max-stops evaluation (missing config -> explicit unknown).
  const capacitySummary = evaluateVehicleCapacity(
    input.constraints?.vehicleCapacitySpec,
    input.tenantId,
    input.demandLines,
    grouped.size,
    input.constraints?.maxStops ?? null,
    issues,
  );

  // 7. Build stops, lines, exact BigInt quantity summary (never summing different units), and trace.
  const stops: DeliveryStop[] = [];
  const allocationTrace: DeliveryDemandAllocationTrace[] = [];
  const summaryMap = new Map<
    string,
    {
      productId: ProductId;
      baseUnitId: UnitId;
      batchId: BatchId | null;
      totalQty: bigint;
      stops: Set<DeliveryTripStopId>;
      sourceLines: number;
    }
  >();

  for (const seq of routePlan.orderedStops) {
    const g = grouped.get(seq.stopId);
    if (!g) continue;
    const stopLines: DeliveryStopLine[] = g.lines.map((line, idx) => {
      allocationTrace.push({
        salesOrderId: line.salesOrderId,
        salesOrderLineId: line.salesOrderLineId,
        deliveryRefId: line.deliveryRefId,
        stopId: seq.stopId,
        baseUnitId: line.baseUnitId,
        plannedQty: line.plannedQty,
        p7PackStagingId: line.p7ReadinessRef?.packStagingId ?? null,
        p7ReadinessStatus: line.p7ReadinessRef?.result.readinessStatus ?? 'not_supplied',
        p7IsDispatchAuthorization: false,
      });

      const key = `${line.productId}\u0000${line.baseUnitId}\u0000${line.batchId ?? '__NO_BATCH__'}`;
      const agg = summaryMap.get(key) ?? {
        productId: line.productId,
        baseUnitId: line.baseUnitId,
        batchId: line.batchId,
        totalQty: 0n,
        stops: new Set<DeliveryTripStopId>(),
        sourceLines: 0,
      };
      agg.totalQty += line.plannedQty;
      agg.stops.add(seq.stopId);
      agg.sourceLines += 1;
      summaryMap.set(key, agg);

      return {
        stopLineId: asDeliveryTripStopLineId(`${seq.stopId}:line:${idx + 1}:${line.salesOrderLineId}`),
        stopId: seq.stopId,
        tenantId: input.tenantId,
        salesOrderLineId: line.salesOrderLineId,
        productId: line.productId,
        baseUnitId: line.baseUnitId,
        batchId: line.batchId,
        plannedQty: line.plannedQty,
      };
    });

    stops.push({
      contractVersion: DELIVERY_CONTRACT_VERSION,
      stopId: seq.stopId,
      tripId: input.tripId,
      tenantId: input.tenantId,
      sequenceNumber: seq.sequenceNumber,
      salesOrderId: g.salesOrderId,
      partyId: g.partyId,
      customerId: g.customerId,
      outletId: g.outletId,
      deliveryRefId: g.deliveryRefId,
      status: 'pending',
      version: 1,
      lines: stopLines,
      arrivedAtUtc: null,
      completedAtUtc: null,
      stockStatusImplied: false,
    });
  }

  const quantitySummary: TripQuantitySummaryLine[] = Array.from(summaryMap.entries())
    .sort(([a], [b]) => compareCodeUnits(a, b))
    .map(([, v]) => ({
      productId: v.productId,
      baseUnitId: v.baseUnitId,
      batchId: v.batchId,
      totalPlannedQty: asScaledQuantity(v.totalQty),
      stopCount: v.stops.size,
      sourceLineCount: v.sourceLines,
    }));

  const hasErrors = issues.some((i) => i.severity === 'error');
  const draftTrip: DeliveryTrip | null =
    !hasErrors && stops.length > 0
      ? {
          contractVersion: DELIVERY_CONTRACT_VERSION,
          tripId: input.tripId,
          tenantId: input.tenantId,
          warehouseId: input.warehouseId,
          routeRef: input.routeRef,
          vanLoadPlanId: input.vanLoadPlanId,
          plannedDateIso: input.plannedDateIso,
          status: 'draft',
          version: 1,
          activeAssignmentRefId: null,
          manifestIds: [],
          stopIds: stops.map((s) => s.stopId),
          createdByActorId: input.createdByActorId,
          createdAtUtc: input.createdAtUtc,
          dispatchedAtUtc: null,
          closedAtUtc: null,
          stockStatusImplied: false,
        }
      : null;

  return deepFreeze({
    planningVersion: DELIVERY_PLANNING_VERSION,
    lockSubTier: DELIVERY_LOCK_SUB_TIER,
    valid: !hasErrors && draftTrip !== null,
    draftTrip,
    stops,
    routePlan,
    quantitySummary,
    capacitySummary,
    allocationTrace,
    issues,
    workflowDiagnostics,
    isAdvisoryPlanOnly: true,
    reservesInventory: false,
    picksPacksOrDispatchesGoods: false,
    assignsOrAuthorizesDriver: false,
    createsManifestOrHandover: false,
    changesSalesOrderOrFulfilmentStatus: false,
    guaranteesStockAvailability: false,
    enablesWarehousePosting: false,
    isPersisted: false,
  });
}

/**
 * Recalculate a draft trip plan cleanly without mutating `existingTrip` or
 * `nextInput`. Rejects non-draft trips (only `'draft'` plans may be replanned here).
 */
export function replanDraftDeliveryTrip(
  existingTrip: DeliveryTrip,
  nextInput: PlanDeliveryTripInput,
): DeliveryTripPlanResult {
  if (existingTrip.tenantId !== nextInput.tenantId || existingTrip.tripId !== nextInput.tripId) {
    const issue: DeliveryPlanningIssue = {
      code: DeliveryEngineErrorCode.AuthorityDependencyUnavailable,
      severity: 'error',
      ref: existingTrip.tripId,
      message: 'Replan tenantId/tripId must match the existing draft trip.',
    };
    return deepFreeze({
      planningVersion: DELIVERY_PLANNING_VERSION,
      lockSubTier: DELIVERY_LOCK_SUB_TIER,
      valid: false,
      draftTrip: null,
      stops: [],
      routePlan: makeEmptyRouteFallback(nextInput.sequencingMode),
      quantitySummary: [],
      capacitySummary: {
        status: 'unknown_or_missing',
        maxStops: nextInput.constraints?.maxStops ?? null,
        stopCount: 0,
        maxStopsStatus: 'UNKNOWN_UNCONFIGURED',
        dimensions: [],
      },
      allocationTrace: [],
      issues: [issue],
      workflowDiagnostics: [],
      isAdvisoryPlanOnly: true,
      reservesInventory: false,
      picksPacksOrDispatchesGoods: false,
      assignsOrAuthorizesDriver: false,
      createsManifestOrHandover: false,
      changesSalesOrderOrFulfilmentStatus: false,
      guaranteesStockAvailability: false,
      enablesWarehousePosting: false,
      isPersisted: false,
    });
  }

  if (existingTrip.status !== 'draft') {
    const issue: DeliveryPlanningIssue = {
      code: DeliveryPlanningErrorCode.NonDraftReplanForbidden,
      severity: 'error',
      ref: existingTrip.tripId,
      message: `Trip "${existingTrip.tripId}" is in status "${existingTrip.status}"; advisory replanning is permitted only while status === "draft".`,
    };
    return deepFreeze({
      planningVersion: DELIVERY_PLANNING_VERSION,
      lockSubTier: DELIVERY_LOCK_SUB_TIER,
      valid: false,
      draftTrip: null,
      stops: [],
      routePlan: makeEmptyRouteFallback(nextInput.sequencingMode),
      quantitySummary: [],
      capacitySummary: {
        status: 'unknown_or_missing',
        maxStops: nextInput.constraints?.maxStops ?? null,
        stopCount: 0,
        maxStopsStatus: 'UNKNOWN_UNCONFIGURED',
        dimensions: [],
      },
      allocationTrace: [],
      issues: [issue],
      workflowDiagnostics: [],
      isAdvisoryPlanOnly: true,
      reservesInventory: false,
      picksPacksOrDispatchesGoods: false,
      assignsOrAuthorizesDriver: false,
      createsManifestOrHandover: false,
      changesSalesOrderOrFulfilmentStatus: false,
      guaranteesStockAvailability: false,
      enablesWarehousePosting: false,
      isPersisted: false,
    });
  }

  return planDeliveryTrip(nextInput);
}
