import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { asDeliveryTripStopId } from '../src/shared/deliveryContracts.ts';
import {
  DELIVERY_ROUTE_PLANNING_VERSION,
  planAdvisoryStopSequence,
  type RouteStopCandidate,
} from '../src/shared/deliveryRoutePlanning.ts';
import type { OutletGeographicCoordinatesRef, OutletId } from '../src/shared/outletIdentityContracts.ts';

function coords(lat: number, lon: number): OutletGeographicCoordinatesRef {
  return {
    latitudeMicroDegrees: lat,
    longitudeMicroDegrees: lon,
    coordinateSource: 'caller_declared',
    isGpsVerified: false,
    isGeocodingPerformed: false,
    isPhysicalLocationVerified: false,
  };
}

function makeStop(
  id: string,
  overrides: Partial<RouteStopCandidate> = {},
): RouteStopCandidate {
  return {
    stopId: asDeliveryTripStopId(id),
    outletId: `out-${id}` as OutletId,
    locationState: 'UNVERIFIED',
    isDeliveryDestination: true,
    regionOrZone: 'ZONE-A',
    cityCode: 'KHI',
    addressTextPresent: true,
    coordinates: null,
    timeWindow: null,
    ...overrides,
  };
}

describe('P8.07 — Deterministic Advisory Route Sequencing', () => {
  it('orders stops deterministically using integer micro-degree nearest-neighbor from depot without fabricating distance or ETA', () => {
    const depot = coords(24_860_700, 67_001_100);
    const sFar = makeStop('stop-far', { coordinates: coords(24_950_000, 67_120_000) });
    const sNear = makeStop('stop-near', { coordinates: coords(24_865_000, 67_005_000) });
    const sMid = makeStop('stop-mid', { coordinates: coords(24_890_000, 67_040_000) });

    const r1 = planAdvisoryStopSequence({
      mode: 'deterministic_default',
      stops: [sFar, sNear, sMid],
      depotCoordinates: depot,
      tripIsMutableDraft: true,
    });
    const r2 = planAdvisoryStopSequence({
      mode: 'deterministic_default',
      stops: [sMid, sFar, sNear],
      depotCoordinates: depot,
      tripIsMutableDraft: true,
    });

    assert.equal(r1.valid, true);
    assert.equal(r1.planningVersion, DELIVERY_ROUTE_PLANNING_VERSION);
    assert.equal(r1.orderingBasis, 'relative_micro_degree_nearest_neighbor');
    assert.deepEqual(
      r1.orderedStops.map((s) => s.stopId),
      ['stop-near', 'stop-mid', 'stop-far'],
    );
    assert.deepEqual(r1.orderedStops, r2.orderedStops);
    assert.equal(r1.travelEstimateStatus, 'advisory_ordering_only_no_travel_time');
    assert.equal(r1.totalEstimatedDistanceMeters, null);
    assert.equal(r1.totalEstimatedDurationMinutes, null);
    assert.equal(r1.isLiveRouteOptimization, false);
    assert.equal(r1.usesExternalRoutingApi, false);
    assert.equal(r1.fabricatesDistanceOrEta, false);
    assert.equal(r1.isGpsVerified, false);
    assert.equal(r1.authorizesDispatch, false);
    assert.ok(
      r1.orderedStops.every(
        (s) => s.estimatedDistanceMeters === null && s.estimatedArrivalUtc === null,
      ),
    );
  });

  it('explicitly flags missing, conflicted, expired, and out-of-range coordinates without fabricating values', () => {
    const res = planAdvisoryStopSequence({
      mode: 'deterministic_default',
      stops: [
        makeStop('s-ok', { coordinates: coords(24_860_000, 67_000_000) }),
        makeStop('s-missing', { locationState: 'MISSING', regionOrZone: null, cityCode: null, addressTextPresent: false }),
        makeStop('s-conflict', { locationState: 'CONFLICTED', coordinates: coords(24_860_000, 67_000_000) }),
        makeStop('s-bad-coords', { coordinates: coords(99_000_000, 67_000_000) }),
      ],
      tripIsMutableDraft: true,
    });

    assert.equal(res.valid, true);
    assert.equal(res.orderingBasis, 'deterministic_zone_outlet_fallback');
    assert.equal(res.stopsWithCoordinates, 1);
    assert.equal(res.stopsMissingLocation, 1);
    assert.equal(res.stopsConflictedLocation, 2);
    assert.ok(res.diagnostics.some((d) => d.code === 'DLV_ROUTE_COORDINATES_INCOMPLETE'));
    assert.ok(res.diagnostics.some((d) => d.code === 'DLV_ROUTE_LOCATION_MISSING'));
    assert.ok(res.diagnostics.some((d) => d.code === 'DLV_ROUTE_LOCATION_CONFLICTED'));
    assert.ok(res.diagnostics.some((d) => d.code === 'DLV_ROUTE_COORDINATES_INVALID'));
    assert.equal(res.totalEstimatedDistanceMeters, null);
  });

  it('preserves manual draft stop ordering and rejects duplicate, unknown, incomplete, or post-draft edits', () => {
    const stops = [makeStop('a'), makeStop('b'), makeStop('c')];

    const manualOk = planAdvisoryStopSequence({
      mode: 'manual',
      stops,
      manualStopOrder: [asDeliveryTripStopId('c'), asDeliveryTripStopId('a'), asDeliveryTripStopId('b')],
      tripIsMutableDraft: true,
    });
    assert.equal(manualOk.valid, true);
    assert.equal(manualOk.orderingBasis, 'manual_sequence');
    assert.deepEqual(
      manualOk.orderedStops.map((s) => [s.stopId, s.sequenceNumber]),
      [
        ['c', 1],
        ['a', 2],
        ['b', 3],
      ],
    );

    const dupManual = planAdvisoryStopSequence({
      mode: 'manual',
      stops,
      manualStopOrder: [asDeliveryTripStopId('a'), asDeliveryTripStopId('a'), asDeliveryTripStopId('b')],
      tripIsMutableDraft: true,
    });
    assert.equal(dupManual.valid, false);
    assert.ok(dupManual.diagnostics.some((d) => d.code === 'DLV_ROUTE_MANUAL_ORDER_DUPLICATE'));

    const unknownManual = planAdvisoryStopSequence({
      mode: 'manual',
      stops,
      manualStopOrder: [asDeliveryTripStopId('a'), asDeliveryTripStopId('b'), asDeliveryTripStopId('z')],
      tripIsMutableDraft: true,
    });
    assert.equal(unknownManual.valid, false);
    assert.ok(unknownManual.diagnostics.some((d) => d.code === 'DLV_ROUTE_MANUAL_ORDER_UNKNOWN_STOP'));

    const lockedTrip = planAdvisoryStopSequence({
      mode: 'manual',
      stops,
      manualStopOrder: [asDeliveryTripStopId('a'), asDeliveryTripStopId('b'), asDeliveryTripStopId('c')],
      tripIsMutableDraft: false,
    });
    assert.equal(lockedTrip.valid, false);
    assert.equal(lockedTrip.orderedStops.length, 0);
  });

  it('detects invalid and out-of-order delivery time windows and reports unavailable when absent', () => {
    const noWindow = planAdvisoryStopSequence({
      mode: 'manual',
      stops: [makeStop('w0')],
      manualStopOrder: [asDeliveryTripStopId('w0')],
      tripIsMutableDraft: true,
    });
    assert.equal(noWindow.timeWindowStatus, 'window_data_unavailable');

    const conflict = planAdvisoryStopSequence({
      mode: 'manual',
      stops: [
        makeStop('late', {
          timeWindow: { windowStartMinuteUtc: 720, windowEndMinuteUtc: 900, sourceRef: 'p5-win-1' },
        }),
        makeStop('early', {
          timeWindow: { windowStartMinuteUtc: 480, windowEndMinuteUtc: 600, sourceRef: 'p5-win-2' },
        }),
      ],
      manualStopOrder: [asDeliveryTripStopId('late'), asDeliveryTripStopId('early')],
      tripIsMutableDraft: true,
    });
    assert.equal(conflict.valid, true);
    assert.equal(conflict.timeWindowStatus, 'conflict_detected');
    assert.ok(conflict.diagnostics.some((d) => d.code === 'DLV_ROUTE_TIME_WINDOW_CONFLICT'));

    const invalid = planAdvisoryStopSequence({
      mode: 'manual',
      stops: [
        makeStop('bad', {
          timeWindow: { windowStartMinuteUtc: 600, windowEndMinuteUtc: 600, sourceRef: '' },
        }),
      ],
      manualStopOrder: [asDeliveryTripStopId('bad')],
      tripIsMutableDraft: true,
    });
    assert.equal(invalid.valid, false);
    assert.equal(invalid.timeWindowStatus, 'invalid_window');
    assert.ok(invalid.diagnostics.some((d) => d.code === 'DLV_ROUTE_TIME_WINDOW_INVALID'));
  });
});
