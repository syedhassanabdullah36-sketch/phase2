/**
 * P8.07 — Deterministic, Advisory Stop & Route Sequencing.
 *
 * Pure, DB-agnostic, zero-IO stop sequencing over verified caller-supplied
 * stop metadata and optional P5 `OutletGeographicCoordinatesRef` integer
 * micro-degree coordinates.
 *
 * STRICT NON-CLAIM BOUNDARIES:
 * - Zero external map APIs, paid routing services, or autonomous dispatch.
 * - Zero fabricated distance (km/miles), ETA, traffic, or GPS data.
 * - Integer `BigInt` squared micro-degree deltas are used strictly as a
 *   deterministic relative ordering key when ALL coordinates are valid — never
 *   exposed or represented as road distance or travel time.
 * - Pure deterministic comparisons (zero `.localeCompare`, zero floats, zero clocks).
 * - Deep-import only; `src/shared/index.ts` is intentionally NOT modified.
 */

import type { DeliveryTripStopId } from './deliveryContracts.ts';
import type {
  OutletGeographicCoordinatesRef,
  OutletId,
  OutletLocationState,
} from './outletIdentityContracts.ts';

export const DELIVERY_ROUTE_PLANNING_VERSION = 'p8.07.v1' as const;

const MIN_LAT_MICRO = -90_000_000;
const MAX_LAT_MICRO = 90_000_000;
const MIN_LON_MICRO = -180_000_000;
const MAX_LON_MICRO = 180_000_000;
const MINUTES_PER_DAY = 1440;

/** Canonical code-unit comparator (locale-independent, 100% deterministic). */
function compareCodeUnits(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

export type RouteSequencingMode = 'manual' | 'deterministic_default';

export type StopLocationDataStatus =
  | 'coordinates_available_unverified'
  | 'zone_or_city_only'
  | 'missing_location'
  | 'conflicted_location';

export type RouteOrderingBasis =
  | 'manual_sequence'
  | 'relative_micro_degree_nearest_neighbor'
  | 'deterministic_zone_outlet_fallback'
  | 'incomplete_location_deterministic_id';

export type RouteTimeWindowStatus =
  | 'within_order'
  | 'conflict_detected'
  | 'invalid_window'
  | 'window_data_unavailable';

export interface StopTimeWindowInput {
  /** Verified UTC minute-of-day [0, 1439] start (inclusive). */
  readonly windowStartMinuteUtc: number;
  /** Verified UTC minute-of-day [1, 1440] end (exclusive, must exceed start). */
  readonly windowEndMinuteUtc: number;
  /** Authority reference proving source window was not fabricated. */
  readonly sourceRef: string;
}

export interface RouteStopCandidate {
  readonly stopId: DeliveryTripStopId;
  readonly outletId: OutletId;
  readonly locationState: OutletLocationState | null;
  readonly isDeliveryDestination: boolean;
  readonly regionOrZone: string | null;
  readonly cityCode: string | null;
  readonly addressTextPresent: boolean;
  readonly coordinates: OutletGeographicCoordinatesRef | null;
  readonly timeWindow: StopTimeWindowInput | null;
}

export interface RouteDiagnostic {
  readonly code:
    | 'DLV_ROUTE_MANUAL_ORDER_INVALID'
    | 'DLV_ROUTE_MANUAL_ORDER_DUPLICATE'
    | 'DLV_ROUTE_MANUAL_ORDER_UNKNOWN_STOP'
    | 'DLV_ROUTE_LOCATION_MISSING'
    | 'DLV_ROUTE_LOCATION_CONFLICTED'
    | 'DLV_ROUTE_COORDINATES_INVALID'
    | 'DLV_ROUTE_COORDINATES_INCOMPLETE'
    | 'DLV_ROUTE_TIME_WINDOW_INVALID'
    | 'DLV_ROUTE_TIME_WINDOW_CONFLICT';
  readonly severity: 'error' | 'warning';
  readonly stopId: DeliveryTripStopId | null;
  readonly message: string;
}

export interface SequencedStopEntry {
  readonly stopId: DeliveryTripStopId;
  readonly outletId: OutletId;
  readonly sequenceNumber: number;
  readonly locationStatus: StopLocationDataStatus;
  readonly timeWindowStatus: RouteTimeWindowStatus;
  readonly isAdvisoryOrder: true;
  /** Explicit null: travel distance is never fabricated without a verified routing source. */
  readonly estimatedDistanceMeters: null;
  /** Explicit null: ETA is never fabricated without a verified routing source. */
  readonly estimatedArrivalUtc: null;
}

export interface RoutePlanInput {
  readonly mode: RouteSequencingMode;
  readonly stops: readonly RouteStopCandidate[];
  /** Required when `mode === 'manual'`. Must list every stop exactly once. */
  readonly manualStopOrder?: readonly DeliveryTripStopId[] | null;
  /** Optional warehouse depot caller-declared coordinates (integer micro-degrees). */
  readonly depotCoordinates?: OutletGeographicCoordinatesRef | null;
  /** Whether a draft trip may still be re-sequenced (`false` after dispatch). */
  readonly tripIsMutableDraft: boolean;
}

export interface RoutePlanResult {
  readonly planningVersion: typeof DELIVERY_ROUTE_PLANNING_VERSION;
  readonly valid: boolean;
  readonly mode: RouteSequencingMode;
  readonly orderingBasis: RouteOrderingBasis;
  readonly orderedStops: readonly SequencedStopEntry[];
  readonly stopsWithCoordinates: number;
  readonly stopsMissingLocation: number;
  readonly stopsConflictedLocation: number;
  readonly timeWindowStatus: RouteTimeWindowStatus;
  readonly diagnostics: readonly RouteDiagnostic[];
  readonly travelEstimateStatus: 'advisory_ordering_only_no_travel_time';
  readonly totalEstimatedDistanceMeters: null;
  readonly totalEstimatedDurationMinutes: null;
  readonly isLiveRouteOptimization: false;
  readonly usesExternalRoutingApi: false;
  readonly fabricatesDistanceOrEta: false;
  readonly isGpsVerified: false;
  readonly authorizesDispatch: false;
}

// ---------------------------------------------------------------------------
// Helpers (Exact Integer Math Only — Zero Floats)
// ---------------------------------------------------------------------------

function hasValidMicroDegrees(
  coords: OutletGeographicCoordinatesRef | null | undefined,
): coords is OutletGeographicCoordinatesRef & {
  readonly latitudeMicroDegrees: number;
  readonly longitudeMicroDegrees: number;
} {
  if (!coords) return false;
  if (coords.coordinateSource !== 'caller_declared') return false;
  const { latitudeMicroDegrees: lat, longitudeMicroDegrees: lon } = coords;
  if (typeof lat !== 'number' || typeof lon !== 'number') return false;
  if (!Number.isSafeInteger(lat) || !Number.isSafeInteger(lon)) return false;
  return (
    lat >= MIN_LAT_MICRO &&
    lat <= MAX_LAT_MICRO &&
    lon >= MIN_LON_MICRO &&
    lon <= MAX_LON_MICRO
  );
}

function classifyStopLocation(
  stop: RouteStopCandidate,
  diagnostics: RouteDiagnostic[],
): StopLocationDataStatus {
  if (stop.locationState === 'CONFLICTED' || stop.locationState === 'REJECTED') {
    diagnostics.push({
      code: 'DLV_ROUTE_LOCATION_CONFLICTED',
      severity: 'warning',
      stopId: stop.stopId,
      message: `Stop "${stop.stopId}" has location state "${stop.locationState}".`,
    });
    return 'conflicted_location';
  }

  const coordsProvided =
    stop.coordinates !== null &&
    (stop.coordinates.latitudeMicroDegrees !== null ||
      stop.coordinates.longitudeMicroDegrees !== null);

  if (coordsProvided && !hasValidMicroDegrees(stop.coordinates)) {
    diagnostics.push({
      code: 'DLV_ROUTE_COORDINATES_INVALID',
      severity: 'warning',
      stopId: stop.stopId,
      message: `Stop "${stop.stopId}" coordinates are outside valid integer micro-degree bounds.`,
    });
    return 'conflicted_location';
  }

  if (
    stop.locationState !== 'MISSING' &&
    stop.locationState !== 'EXPIRED' &&
    hasValidMicroDegrees(stop.coordinates)
  ) {
    return 'coordinates_available_unverified';
  }

  const hasTextZone =
    (typeof stop.regionOrZone === 'string' && stop.regionOrZone.trim().length > 0) ||
    (typeof stop.cityCode === 'string' && stop.cityCode.trim().length > 0) ||
    stop.addressTextPresent;

  if (stop.locationState === 'MISSING' || stop.locationState === 'EXPIRED' || !hasTextZone) {
    diagnostics.push({
      code: 'DLV_ROUTE_LOCATION_MISSING',
      severity: 'warning',
      stopId: stop.stopId,
      message: `Stop "${stop.stopId}" lacks sufficient verified location data (${stop.locationState ?? 'unspecified'}).`,
    });
    return 'missing_location';
  }

  return 'zone_or_city_only';
}

function squaredMicroDegreeDelta(
  latA: number,
  lonA: number,
  latB: number,
  lonB: number,
): bigint {
  const dLat = BigInt(latA) - BigInt(latB);
  const dLon = BigInt(lonA) - BigInt(lonB);
  return dLat * dLat + dLon * dLon;
}

function evaluateTimeWindowValidity(
  stop: RouteStopCandidate,
  diagnostics: RouteDiagnostic[],
): RouteTimeWindowStatus {
  const win = stop.timeWindow;
  if (!win) return 'window_data_unavailable';
  if (
    !Number.isSafeInteger(win.windowStartMinuteUtc) ||
    !Number.isSafeInteger(win.windowEndMinuteUtc) ||
    win.windowStartMinuteUtc < 0 ||
    win.windowStartMinuteUtc >= MINUTES_PER_DAY ||
    win.windowEndMinuteUtc <= 0 ||
    win.windowEndMinuteUtc > MINUTES_PER_DAY ||
    win.windowStartMinuteUtc >= win.windowEndMinuteUtc ||
    typeof win.sourceRef !== 'string' ||
    win.sourceRef.trim().length === 0
  ) {
    diagnostics.push({
      code: 'DLV_ROUTE_TIME_WINDOW_INVALID',
      severity: 'error',
      stopId: stop.stopId,
      message: `Stop "${stop.stopId}" has an invalid or unsourced delivery time window.`,
    });
    return 'invalid_window';
  }
  return 'within_order';
}

/**
 * Pure advisory sequencing check: flags when a later stop in the sequence
 * has an earlier hard window end than a previous stop's window start
 * (impossible to satisfy in order even at zero travel time).
 * NEVER invents travel times between stops.
 */
function detectSequenceTimeWindowConflicts(
  orderedStops: readonly RouteStopCandidate[],
  baseStatuses: Map<DeliveryTripStopId, RouteTimeWindowStatus>,
  diagnostics: RouteDiagnostic[],
): RouteTimeWindowStatus {
  let sawAnyWindow = false;
  let sawInvalid = false;
  let sawConflict = false;
  let maxPriorWindowStart = -1;

  for (const stop of orderedStops) {
    const status = baseStatuses.get(stop.stopId) ?? 'window_data_unavailable';
    if (status === 'invalid_window') {
      sawInvalid = true;
      continue;
    }
    if (status === 'window_data_unavailable' || !stop.timeWindow) {
      continue;
    }
    sawAnyWindow = true;
    const { windowStartMinuteUtc: start, windowEndMinuteUtc: end } = stop.timeWindow;
    if (maxPriorWindowStart >= 0 && end <= maxPriorWindowStart) {
      sawConflict = true;
      baseStatuses.set(stop.stopId, 'conflict_detected');
      diagnostics.push({
        code: 'DLV_ROUTE_TIME_WINDOW_CONFLICT',
        severity: 'warning',
        stopId: stop.stopId,
        message: `Stop "${stop.stopId}" time window ends at UTC minute ${end}, at or before an earlier sequenced stop's window start (${maxPriorWindowStart}).`,
      });
    }
    if (start > maxPriorWindowStart) {
      maxPriorWindowStart = start;
    }
  }

  if (sawInvalid) return 'invalid_window';
  if (sawConflict) return 'conflict_detected';
  if (sawAnyWindow) return 'within_order';
  return 'window_data_unavailable';
}

function freezeResult(result: RoutePlanResult): RoutePlanResult {
  return Object.freeze({
    ...result,
    orderedStops: Object.freeze(result.orderedStops.map((s) => Object.freeze({ ...s }))),
    diagnostics: Object.freeze(result.diagnostics.map((d) => Object.freeze({ ...d }))),
  });
}

// ---------------------------------------------------------------------------
// Public Pure Entry Point
// ---------------------------------------------------------------------------

export function planAdvisoryStopSequence(input: RoutePlanInput): RoutePlanResult {
  const diagnostics: RouteDiagnostic[] = [];

  if (!input.tripIsMutableDraft) {
    diagnostics.push({
      code: 'DLV_ROUTE_MANUAL_ORDER_INVALID',
      severity: 'error',
      stopId: null,
      message: 'Stop sequence can only be modified while trip is in mutable draft state.',
    });
    return freezeResult({
      planningVersion: DELIVERY_ROUTE_PLANNING_VERSION,
      valid: false,
      mode: input.mode,
      orderingBasis:
        input.mode === 'manual' ? 'manual_sequence' : 'incomplete_location_deterministic_id',
      orderedStops: [],
      stopsWithCoordinates: 0,
      stopsMissingLocation: 0,
      stopsConflictedLocation: 0,
      timeWindowStatus: 'window_data_unavailable',
      diagnostics,
      travelEstimateStatus: 'advisory_ordering_only_no_travel_time',
      totalEstimatedDistanceMeters: null,
      totalEstimatedDurationMinutes: null,
      isLiveRouteOptimization: false,
      usesExternalRoutingApi: false,
      fabricatesDistanceOrEta: false,
      isGpsVerified: false,
      authorizesDispatch: false,
    });
  }

  // Classify location & time window metadata without mutating input.
  const locationMap = new Map<DeliveryTripStopId, StopLocationDataStatus>();
  const windowMap = new Map<DeliveryTripStopId, RouteTimeWindowStatus>();
  const stopById = new Map<DeliveryTripStopId, RouteStopCandidate>();
  let stopsWithCoordinates = 0;
  let stopsMissingLocation = 0;
  let stopsConflictedLocation = 0;

  for (const stop of input.stops) {
    if (stopById.has(stop.stopId)) {
      diagnostics.push({
        code: 'DLV_ROUTE_MANUAL_ORDER_DUPLICATE',
        severity: 'error',
        stopId: stop.stopId,
        message: `Duplicate stopId "${stop.stopId}" in route planning candidates.`,
      });
      continue;
    }
    stopById.set(stop.stopId, stop);

    const locStatus = classifyStopLocation(stop, diagnostics);
    locationMap.set(stop.stopId, locStatus);
    if (locStatus === 'coordinates_available_unverified') stopsWithCoordinates += 1;
    else if (locStatus === 'missing_location') stopsMissingLocation += 1;
    else if (locStatus === 'conflicted_location') stopsConflictedLocation += 1;

    windowMap.set(stop.stopId, evaluateTimeWindowValidity(stop, diagnostics));
  }

  const uniqueStops = Array.from(stopById.values());
  let ordered: RouteStopCandidate[] = [];
  let orderingBasis: RouteOrderingBasis;

  if (input.mode === 'manual') {
    orderingBasis = 'manual_sequence';
    const manualOrder = input.manualStopOrder;
    if (!Array.isArray(manualOrder) || manualOrder.length !== uniqueStops.length) {
      diagnostics.push({
        code: 'DLV_ROUTE_MANUAL_ORDER_INVALID',
        severity: 'error',
        stopId: null,
        message: 'Manual stop order must reference every candidate stop exactly once.',
      });
    } else {
      const seen = new Set<DeliveryTripStopId>();
      for (const id of manualOrder) {
        if (seen.has(id)) {
          diagnostics.push({
            code: 'DLV_ROUTE_MANUAL_ORDER_DUPLICATE',
            severity: 'error',
            stopId: id,
            message: `Duplicate stopId "${id}" in manualStopOrder.`,
          });
          continue;
        }
        const match = stopById.get(id);
        if (!match) {
          diagnostics.push({
            code: 'DLV_ROUTE_MANUAL_ORDER_UNKNOWN_STOP',
            severity: 'error',
            stopId: id,
            message: `manualStopOrder references unknown stopId "${id}".`,
          });
          continue;
        }
        seen.add(id);
        ordered.push(match);
      }
      if (ordered.length !== uniqueStops.length) {
        ordered = [];
      }
    }
  } else {
    // Deterministic default ordering: NEVER fabricates distances or travel times.
    const allHaveValidCoords =
      uniqueStops.length > 0 &&
      uniqueStops.every((s) => locationMap.get(s.stopId) === 'coordinates_available_unverified');

    if (allHaveValidCoords) {
      orderingBasis = 'relative_micro_degree_nearest_neighbor';
      const remaining = [...uniqueStops].sort((a, b) => compareCodeUnits(a.stopId, b.stopId));
      const startDepot = hasValidMicroDegrees(input.depotCoordinates)
        ? {
            lat: input.depotCoordinates.latitudeMicroDegrees,
            lon: input.depotCoordinates.longitudeMicroDegrees,
          }
        : null;

      if (startDepot) {
        let curLat = startDepot.lat;
        let curLon = startDepot.lon;
        while (remaining.length > 0) {
          let bestIdx = 0;
          let bestDelta: bigint | null = null;
          for (let i = 0; i < remaining.length; i += 1) {
            const c = remaining[i].coordinates!;
            const delta = squaredMicroDegreeDelta(
              curLat,
              curLon,
              c.latitudeMicroDegrees!,
              c.longitudeMicroDegrees!,
            );
            if (bestDelta === null || delta < bestDelta) {
              bestDelta = delta;
              bestIdx = i;
            }
          }
          const [picked] = remaining.splice(bestIdx, 1);
          ordered.push(picked);
          curLat = picked.coordinates!.latitudeMicroDegrees!;
          curLon = picked.coordinates!.longitudeMicroDegrees!;
        }
      } else {
        // Without depot coords, start from canonical lowest stopId for pure determinism.
        const first = remaining.shift()!;
        ordered.push(first);
        let curLat = first.coordinates!.latitudeMicroDegrees!;
        let curLon = first.coordinates!.longitudeMicroDegrees!;
        while (remaining.length > 0) {
          let bestIdx = 0;
          let bestDelta: bigint | null = null;
          for (let i = 0; i < remaining.length; i += 1) {
            const c = remaining[i].coordinates!;
            const delta = squaredMicroDegreeDelta(
              curLat,
              curLon,
              c.latitudeMicroDegrees!,
              c.longitudeMicroDegrees!,
            );
            if (bestDelta === null || delta < bestDelta) {
              bestDelta = delta;
              bestIdx = i;
            }
          }
          const [picked] = remaining.splice(bestIdx, 1);
          ordered.push(picked);
          curLat = picked.coordinates!.latitudeMicroDegrees!;
          curLon = picked.coordinates!.longitudeMicroDegrees!;
        }
      }
    } else {
      const anyZoneData = uniqueStops.some(
        (s) =>
          locationMap.get(s.stopId) === 'zone_or_city_only' ||
          locationMap.get(s.stopId) === 'coordinates_available_unverified',
      );
      orderingBasis = anyZoneData
        ? 'deterministic_zone_outlet_fallback'
        : 'incomplete_location_deterministic_id';

      if (uniqueStops.length > 0 && stopsWithCoordinates > 0) {
        diagnostics.push({
          code: 'DLV_ROUTE_COORDINATES_INCOMPLETE',
          severity: 'warning',
          stopId: null,
          message: 'Only a subset of stops provide valid coordinates; fell back to deterministic zone/outlet/ID ordering without fabricating coordinates.',
        });
      }

      ordered = [...uniqueStops].sort((a, b) => {
        const rank = (status: StopLocationDataStatus | undefined): number => {
          if (status === 'coordinates_available_unverified') return 0;
          if (status === 'zone_or_city_only') return 1;
          if (status === 'missing_location') return 2;
          return 3;
        };
        const rDiff = rank(locationMap.get(a.stopId)) - rank(locationMap.get(b.stopId));
        if (rDiff !== 0) return rDiff;
        const zDiff = compareCodeUnits(a.regionOrZone ?? '', b.regionOrZone ?? '');
        if (zDiff !== 0) return zDiff;
        const cDiff = compareCodeUnits(a.cityCode ?? '', b.cityCode ?? '');
        if (cDiff !== 0) return cDiff;
        const oDiff = compareCodeUnits(a.outletId, b.outletId);
        if (oDiff !== 0) return oDiff;
        return compareCodeUnits(a.stopId, b.stopId);
      });
    }
  }

  const timeWindowStatus = detectSequenceTimeWindowConflicts(ordered, windowMap, diagnostics);

  const orderedEntries: SequencedStopEntry[] = ordered.map((stop, idx) => ({
    stopId: stop.stopId,
    outletId: stop.outletId,
    sequenceNumber: idx + 1,
    locationStatus: locationMap.get(stop.stopId) ?? 'missing_location',
    timeWindowStatus: windowMap.get(stop.stopId) ?? 'window_data_unavailable',
    isAdvisoryOrder: true,
    estimatedDistanceMeters: null,
    estimatedArrivalUtc: null,
  }));

  const hasErrors = diagnostics.some((d) => d.severity === 'error');
  return freezeResult({
    planningVersion: DELIVERY_ROUTE_PLANNING_VERSION,
    valid: !hasErrors,
    mode: input.mode,
    orderingBasis,
    orderedStops: orderedEntries,
    stopsWithCoordinates,
    stopsMissingLocation,
    stopsConflictedLocation,
    timeWindowStatus,
    diagnostics,
    travelEstimateStatus: 'advisory_ordering_only_no_travel_time',
    totalEstimatedDistanceMeters: null,
    totalEstimatedDurationMinutes: null,
    isLiveRouteOptimization: false,
    usesExternalRoutingApi: false,
    fabricatesDistanceOrEta: false,
    isGpsVerified: false,
    authorizesDispatch: false,
  });
}
