/**
 * P10.03 — Pure, Deterministic Geospatial Geometry & Topology Validators.
 *
 * Uses planar WGS84 (`EPSG:4326`) math with explicit epsilon uncertainty
 * classification (`valid` | `invalid` | `uncertain`). Never silently repairs
 * invalid geometry and never claims production-grade geodetic/PostGIS accuracy.
 *
 * Zero `Date.now`, `new Date`, `Math.random`, `parseFloat`, DOM, or Node I/O.
 * Deep-import only; `src/shared/index.ts` is intentionally NOT modified.
 */

import {
  validateP10BiTemporalMetadata,
  validateP10ConcurrencyMetadata,
  validateP10HistoricalRevisionAppend,
  validateP10Identifier,
  validateP10TenantContext,
  validateP10TraceContext,
} from './fieldSalesFoundationValidators.ts';
import { FORBIDDEN_PROTOTYPE_KEYS } from './inventoryEvidenceContracts.ts';
import {
  P10_BOUNDARY_ID_PREFIX,
  P10_BOUNDARY_LIFECYCLE_STATUSES,
  P10_BOUNDARY_LIFECYCLE_TRANSITIONS,
  P10_BOUNDARY_TERMINAL_STATUSES,
  P10_BOUNDARY_VERSION_ID_PREFIX,
  P10_GEO_CONTRACT_VERSION,
  P10_GEO_EPSILON,
  P10_GEO_MAX_PAIRWISE_SEGMENTS,
  P10_GEO_MAX_POLYGONS_PER_MULTIPOLYGON,
  P10_GEO_MAX_RINGS_PER_POLYGON,
  P10_GEO_MAX_TOTAL_COORDINATES,
  P10_GEO_MAX_VERTICES_PER_RING,
  P10_GEO_MIN_AREA_EPSILON,
  P10_SUPPORTED_WGS84_CRS,
  P10GeoErrorCode,
  type P10BoundaryValidationStatus,
  type P10GeoError,
  type P10GeoResult,
  type P10LinearRing,
  type P10LonLatCoordinate,
  type P10OverlapPolicy,
  type P10ParentChildGeographyResult,
  type P10TerritoryBoundaryRecord,
  type P10TerritoryGeometry,
  type P10TopologyEvaluationResult,
  type P10TopologyRelation,
} from './territoryGeospatialContracts.ts';
import type { P10TerritoryRecord } from './territoryHierarchyContracts.ts';
import { isValidIsoUtcTimestamp } from './vanSalesValidators.ts';

const MAX_SCAN_DEPTH = 12;
const MAX_SCAN_NODES = 15_000;
const CONTROL_CHAR_REGEX = /[\u0000-\u001f\u007f]/;
const SAFE_ID_BODY_REGEX = /^[A-Za-z0-9._-]{3,120}$/;
const SAFE_ACTOR_REGEX = /^[A-Za-z0-9._:-]{3,128}$/;
const SAFE_CRS_REGEX = /^[A-Z0-9]+:[A-Z0-9._-]+$/;
const VALID_SOURCE_KINDS: ReadonlySet<string> = new Set([
  'manual_survey',
  'official_registry',
  'imported_geojson',
  'derived_composite',
  'external_partner',
]);
const VALID_STATUSES: ReadonlySet<string> = new Set(P10_BOUNDARY_LIFECYCLE_STATUSES);

const UNCERTAIN_CODES: ReadonlySet<P10GeoErrorCode> = new Set([
  P10GeoErrorCode.AntimeridianUncertain,
  P10GeoErrorCode.NumericalUncertainty,
  P10GeoErrorCode.UnsupportedCrsTopology,
]);

function pushError(
  errors: P10GeoError[],
  code: P10GeoErrorCode,
  path: string,
  message: string,
): void {
  errors.push({ code, path, message });
}

function finalize<T>(value: T, errors: P10GeoError[]): P10GeoResult<T> {
  if (errors.length === 0) {
    const empty: readonly [] = Object.freeze([]);
    return Object.freeze({ ok: true as const, value, errors: empty });
  }
  const hasHardInvalid = errors.some((e) => !UNCERTAIN_CODES.has(e.code));
  return Object.freeze({
    ok: false as const,
    status: hasHardInvalid ? ('invalid' as const) : ('uncertain' as const),
    errors: Object.freeze([...errors]),
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function scanHostileInput(root: unknown, rootPath: string, errors: P10GeoError[]): boolean {
  let nodeCount = 0;
  const inStack = new WeakSet<object>();
  let ok = true;

  function visit(node: unknown, path: string, depth: number): void {
    if (!ok) return;
    if (depth > MAX_SCAN_DEPTH) {
      pushError(errors, P10GeoErrorCode.HostileInput, path, 'Max scan depth exceeded.');
      ok = false;
      return;
    }
    if (typeof node === 'symbol' || typeof node === 'function') {
      pushError(errors, P10GeoErrorCode.HostileInput, path, `Forbidden value type '${typeof node}'.`);
      ok = false;
      return;
    }
    if (node === null || typeof node !== 'object') return;
    if (inStack.has(node)) {
      pushError(errors, P10GeoErrorCode.HostileInput, path, 'Circular reference detected.');
      ok = false;
      return;
    }
    nodeCount += 1;
    if (nodeCount > MAX_SCAN_NODES) {
      pushError(errors, P10GeoErrorCode.HostileInput, path, 'Max scan node count exceeded.');
      ok = false;
      return;
    }
    inStack.add(node);

    if (Object.getOwnPropertySymbols(node).length > 0) {
      pushError(errors, P10GeoErrorCode.HostileInput, path, 'Symbol keys are forbidden.');
      ok = false;
      return;
    }

    for (const key of Object.getOwnPropertyNames(node)) {
      if (FORBIDDEN_PROTOTYPE_KEYS.has(key)) {
        pushError(
          errors,
          P10GeoErrorCode.HostileInput,
          `${path}.${key}`,
          `Forbidden prototype pollution key '${key}'.`,
        );
        ok = false;
        return;
      }
      const desc = Object.getOwnPropertyDescriptor(node, key);
      if (!desc) continue;
      if (typeof desc.get === 'function' || typeof desc.set === 'function') {
        pushError(
          errors,
          P10GeoErrorCode.HostileInput,
          `${path}.${key}`,
          `Accessor property '${key}' is forbidden.`,
        );
        ok = false;
        return;
      }
      if (Array.isArray(node) && key === 'length') continue;
      visit(desc.value, `${path}.${key}`, depth + 1);
      if (!ok) return;
    }
    inStack.delete(node);
  }

  visit(root, rootPath, 0);
  return ok;
}

function isPrefixedId(value: unknown, prefix: string): boolean {
  if (typeof value !== 'string' || CONTROL_CHAR_REGEX.test(value) || value.trim() !== value) {
    return false;
  }
  if (!value.startsWith(prefix)) return false;
  return SAFE_ID_BODY_REGEX.test(value.slice(prefix.length));
}

// ---------------------------------------------------------------------------
// Pure Planar Geometry Primitives
// ---------------------------------------------------------------------------

function coordsEqual(a: P10LonLatCoordinate, b: P10LonLatCoordinate): boolean {
  return a[0] === b[0] && a[1] === b[1];
}

function signedRingArea(ring: P10LinearRing): number {
  let sum = 0;
  for (let i = 0; i < ring.length - 1; i += 1) {
    sum += ring[i][0] * ring[i + 1][1] - ring[i + 1][0] * ring[i][1];
  }
  return sum / 2;
}

function cross(o: P10LonLatCoordinate, a: P10LonLatCoordinate, b: P10LonLatCoordinate): number {
  return (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
}

function onSegment(p: P10LonLatCoordinate, a: P10LonLatCoordinate, b: P10LonLatCoordinate): boolean {
  return (
    p[0] >= Math.min(a[0], b[0]) - P10_GEO_EPSILON &&
    p[0] <= Math.max(a[0], b[0]) + P10_GEO_EPSILON &&
    p[1] >= Math.min(a[1], b[1]) - P10_GEO_EPSILON &&
    p[1] <= Math.max(a[1], b[1]) + P10_GEO_EPSILON
  );
}

type SegmentRelation = 'none' | 'proper' | 'touch' | 'collinear_overlap' | 'uncertain';

function segmentRelation(
  a: P10LonLatCoordinate,
  b: P10LonLatCoordinate,
  c: P10LonLatCoordinate,
  d: P10LonLatCoordinate,
): SegmentRelation {
  const o1 = cross(a, b, c);
  const o2 = cross(a, b, d);
  const o3 = cross(c, d, a);
  const o4 = cross(c, d, b);

  const absMin = Math.min(Math.abs(o1), Math.abs(o2), Math.abs(o3), Math.abs(o4));
  const strictlyOpp1 = (o1 > P10_GEO_EPSILON && o2 < -P10_GEO_EPSILON) || (o1 < -P10_GEO_EPSILON && o2 > P10_GEO_EPSILON);
  const strictlyOpp2 = (o3 > P10_GEO_EPSILON && o4 < -P10_GEO_EPSILON) || (o3 < -P10_GEO_EPSILON && o4 > P10_GEO_EPSILON);
  if (strictlyOpp1 && strictlyOpp2) return 'proper';

  const allCollinear =
    Math.abs(o1) <= P10_GEO_EPSILON &&
    Math.abs(o2) <= P10_GEO_EPSILON &&
    Math.abs(o3) <= P10_GEO_EPSILON &&
    Math.abs(o4) <= P10_GEO_EPSILON;
  if (allCollinear) {
    const overlapX = Math.min(Math.max(a[0], b[0]), Math.max(c[0], d[0])) - Math.max(Math.min(a[0], b[0]), Math.min(c[0], d[0]));
    const overlapY = Math.min(Math.max(a[1], b[1]), Math.max(c[1], d[1])) - Math.max(Math.min(a[1], b[1]), Math.min(c[1], d[1]));
    if (overlapX > P10_GEO_EPSILON || overlapY > P10_GEO_EPSILON) return 'collinear_overlap';
    if (onSegment(c, a, b) || onSegment(d, a, b) || onSegment(a, c, d) || onSegment(b, c, d)) {
      return 'touch';
    }
    return 'none';
  }

  if (Math.abs(o1) <= P10_GEO_EPSILON && onSegment(c, a, b)) return 'touch';
  if (Math.abs(o2) <= P10_GEO_EPSILON && onSegment(d, a, b)) return 'touch';
  if (Math.abs(o3) <= P10_GEO_EPSILON && onSegment(a, c, d)) return 'touch';
  if (Math.abs(o4) <= P10_GEO_EPSILON && onSegment(b, c, d)) return 'touch';

  if (absMin > 0 && absMin <= P10_GEO_EPSILON * 10) {
    return 'uncertain';
  }
  return 'none';
}

type PointRingStatus = 'inside' | 'outside' | 'boundary' | 'uncertain';

function pointInRing(pt: P10LonLatCoordinate, ring: P10LinearRing): PointRingStatus {
  let inside = false;
  for (let i = 0; i < ring.length - 1; i += 1) {
    const a = ring[i];
    const b = ring[i + 1];
    const c = cross(a, b, pt);
    if (Math.abs(c) <= P10_GEO_EPSILON && onSegment(pt, a, b)) {
      return 'boundary';
    }
    const intersects =
      a[1] > pt[1] !== b[1] > pt[1] &&
      pt[0] < ((b[0] - a[0]) * (pt[1] - a[1])) / (b[1] - a[1]) + a[0];
    if (intersects) inside = !inside;
  }
  return inside ? 'inside' : 'outside';
}

function getRings(geometry: P10TerritoryGeometry): readonly (readonly P10LinearRing[])[] {
  return geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.coordinates;
}

function computePolygonNetArea(poly: readonly P10LinearRing[]): number {
  if (poly.length === 0) return 0;
  let area = Math.abs(signedRingArea(poly[0]));
  for (let r = 1; r < poly.length; r += 1) {
    area -= Math.abs(signedRingArea(poly[r]));
  }
  return Math.max(0, area);
}

function computeGeometryArea(geometry: P10TerritoryGeometry): number {
  let total = 0;
  for (const poly of getRings(geometry)) {
    total += computePolygonNetArea(poly);
  }
  return total;
}

function ringsHaveBoundaryOverlapOrCross(
  ringA: P10LinearRing,
  ringB: P10LinearRing,
): { readonly properCross: boolean; readonly sharedEdge: boolean; readonly uncertain: boolean } {
  const segA = ringA.length - 1;
  const segB = ringB.length - 1;
  let properCross = false;
  let sharedEdge = false;
  let uncertain = false;

  if (segA * segB > P10_GEO_MAX_PAIRWISE_SEGMENTS) {
    return { properCross: false, sharedEdge: false, uncertain: true };
  }

  for (let i = 0; i < segA; i += 1) {
    for (let j = 0; j < segB; j += 1) {
      const rel = segmentRelation(ringA[i], ringA[i + 1], ringB[j], ringB[j + 1]);
      if (rel === 'proper') properCross = true;
      else if (rel === 'collinear_overlap' || rel === 'touch') sharedEdge = true;
      else if (rel === 'uncertain') uncertain = true;
    }
  }
  return { properCross, sharedEdge, uncertain };
}

function pointInPolygon(pt: P10LonLatCoordinate, poly: readonly P10LinearRing[]): PointRingStatus {
  const ext = pointInRing(pt, poly[0]);
  if (ext !== 'inside') return ext;
  for (let h = 1; h < poly.length; h += 1) {
    const hole = pointInRing(pt, poly[h]);
    if (hole === 'inside') return 'outside';
    if (hole === 'boundary') return 'boundary';
    if (hole === 'uncertain') return 'uncertain';
  }
  return 'inside';
}

function midpoint(a: P10LonLatCoordinate, b: P10LonLatCoordinate): P10LonLatCoordinate {
  return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
}

// ---------------------------------------------------------------------------
// 1. Geometry Validation (NO silent repair)
// ---------------------------------------------------------------------------

function validateLinearRing(
  ring: unknown,
  crs: string,
  path: string,
  errors: P10GeoError[],
  totalCoordsCounter: { count: number },
): P10LinearRing | null {
  if (!Array.isArray(ring) || ring.length === 0) {
    pushError(errors, P10GeoErrorCode.EmptyGeometry, path, 'LinearRing must be a non-empty coordinate array.');
    return null;
  }
  if (ring.length > P10_GEO_MAX_VERTICES_PER_RING) {
    pushError(
      errors,
      P10GeoErrorCode.CoordinateLimitExceeded,
      path,
      `LinearRing exceeds max vertices (${P10_GEO_MAX_VERTICES_PER_RING}).`,
    );
    return null;
  }
  totalCoordsCounter.count += ring.length;
  if (totalCoordsCounter.count > P10_GEO_MAX_TOTAL_COORDINATES) {
    pushError(
      errors,
      P10GeoErrorCode.CoordinateLimitExceeded,
      path,
      `Geometry exceeds max total coordinates (${P10_GEO_MAX_TOTAL_COORDINATES}).`,
    );
    return null;
  }
  if (ring.length < 4) {
    pushError(
      errors,
      P10GeoErrorCode.RingTooFewVertices,
      path,
      'LinearRing must contain at least 4 coordinates (3 unique + closing vertex).',
    );
    return null;
  }

  let coordsOk = true;
  const parsed: P10LonLatCoordinate[] = [];
  for (let i = 0; i < ring.length; i += 1) {
    const pt = ring[i];
    if (
      !Array.isArray(pt) ||
      pt.length !== 2 ||
      typeof pt[0] !== 'number' ||
      typeof pt[1] !== 'number' ||
      !Number.isFinite(pt[0]) ||
      !Number.isFinite(pt[1])
    ) {
      pushError(
        errors,
        P10GeoErrorCode.InvalidCoordinate,
        `${path}[${i}]`,
        'Coordinate must be a finite [longitude, latitude] number tuple.',
      );
      coordsOk = false;
      continue;
    }
    if (crs === P10_SUPPORTED_WGS84_CRS) {
      if (pt[0] < -180 || pt[0] > 180 || pt[1] < -90 || pt[1] > 90) {
        pushError(
          errors,
          P10GeoErrorCode.CoordinateOutOfRange,
          `${path}[${i}]`,
          `WGS84 coordinate [${pt[0]}, ${pt[1]}] out of bounds (lon [-180,180], lat [-90,90]).`,
        );
        coordsOk = false;
      }
    }
    parsed.push([pt[0], pt[1]]);
  }
  if (!coordsOk) return null;

  // Closed ring check (NO silent closing!)
  if (!coordsEqual(parsed[0], parsed[parsed.length - 1])) {
    pushError(
      errors,
      P10GeoErrorCode.OpenRing,
      path,
      'LinearRing must be explicitly closed (first coordinate must equal last coordinate).',
    );
  }

  // Consecutive & interior duplicate vertex checks
  const seenInterior = new Set<string>();
  for (let i = 0; i < parsed.length - 1; i += 1) {
    if (coordsEqual(parsed[i], parsed[i + 1])) {
      pushError(
        errors,
        P10GeoErrorCode.DuplicateCoordinate,
        `${path}[${i + 1}]`,
        'Consecutive duplicate coordinate detected.',
      );
    }
    if (crs === P10_SUPPORTED_WGS84_CRS && Math.abs(parsed[i + 1][0] - parsed[i][0]) > 180) {
      pushError(
        errors,
        P10GeoErrorCode.AntimeridianUncertain,
        `${path}[${i}]`,
        'Segment crosses antimeridian (>180° longitude jump); planar topology is uncertain.',
      );
    }
    const key = `${parsed[i][0]},${parsed[i][1]}`;
    if (seenInterior.has(key)) {
      pushError(
        errors,
        P10GeoErrorCode.DuplicateCoordinate,
        `${path}[${i}]`,
        'Repeated vertex detected inside ring (possible pinch/figure-8).',
      );
    } else {
      seenInterior.add(key);
    }
  }

  const area = Math.abs(signedRingArea(parsed));
  if (area <= P10_GEO_MIN_AREA_EPSILON) {
    pushError(
      errors,
      P10GeoErrorCode.DegenerateGeometry,
      path,
      'LinearRing is degenerate (zero or near-zero planar area).',
    );
  }

  // Self-intersection detection across non-adjacent segments
  const segCount = parsed.length - 1;
  if (segCount * segCount <= P10_GEO_MAX_PAIRWISE_SEGMENTS) {
    for (let i = 0; i < segCount; i += 1) {
      for (let j = i + 2; j < segCount; j += 1) {
        if (i === 0 && j === segCount - 1) continue;
        const rel = segmentRelation(parsed[i], parsed[i + 1], parsed[j], parsed[j + 1]);
        if (rel === 'proper' || rel === 'collinear_overlap' || rel === 'touch') {
          pushError(
            errors,
            P10GeoErrorCode.SelfIntersection,
            `${path}[${i},${j}]`,
            `LinearRing self-intersection detected (${rel}).`,
          );
        } else if (rel === 'uncertain') {
          pushError(
            errors,
            P10GeoErrorCode.NumericalUncertainty,
            `${path}[${i},${j}]`,
            'Ring segment proximity falls within numerical uncertainty band.',
          );
        }
      }
    }
  } else {
    pushError(
      errors,
      P10GeoErrorCode.NumericalUncertainty,
      path,
      'Ring too large for exhaustive planar self-intersection check.',
    );
  }

  return parsed;
}

function validatePolygonRings(
  ringsRaw: unknown,
  crs: string,
  path: string,
  errors: P10GeoError[],
  totalCoordsCounter: { count: number },
): readonly P10LinearRing[] | null {
  if (!Array.isArray(ringsRaw) || ringsRaw.length === 0) {
    pushError(errors, P10GeoErrorCode.EmptyGeometry, path, 'Polygon must contain at least one exterior ring.');
    return null;
  }
  if (ringsRaw.length > P10_GEO_MAX_RINGS_PER_POLYGON) {
    pushError(
      errors,
      P10GeoErrorCode.CoordinateLimitExceeded,
      path,
      `Polygon exceeds max ring count (${P10_GEO_MAX_RINGS_PER_POLYGON}).`,
    );
    return null;
  }

  const rings: P10LinearRing[] = [];
  for (let r = 0; r < ringsRaw.length; r += 1) {
    const validated = validateLinearRing(ringsRaw[r], crs, `${path}[${r}]`, errors, totalCoordsCounter);
    if (validated) rings.push(validated);
  }
  if (rings.length !== ringsRaw.length) return null;

  const exterior = rings[0];
  for (let h = 1; h < rings.length; h += 1) {
    const hole = rings[h];
    // Each vertex of hole must be inside exterior ring
    for (let v = 0; v < hole.length - 1; v += 1) {
      const st = pointInRing(hole[v], exterior);
      if (st !== 'inside') {
        pushError(
          errors,
          P10GeoErrorCode.InvalidHole,
          `${path}[${h}][${v}]`,
          `Interior hole vertex is not strictly inside exterior ring (${st}).`,
        );
        break;
      }
    }
    const edgeCheck = ringsHaveBoundaryOverlapOrCross(exterior, hole);
    if (edgeCheck.properCross || edgeCheck.sharedEdge) {
      pushError(
        errors,
        P10GeoErrorCode.InvalidHole,
        `${path}[${h}]`,
        'Interior hole crosses or touches exterior ring boundary.',
      );
    } else if (edgeCheck.uncertain) {
      pushError(
        errors,
        P10GeoErrorCode.NumericalUncertainty,
        `${path}[${h}]`,
        'Interior hole proximity to exterior ring is numerically uncertain.',
      );
    }

    // Check against previously validated holes (no overlapping / nested holes)
    for (let prevH = 1; prevH < h; prevH += 1) {
      const hCheck = ringsHaveBoundaryOverlapOrCross(hole, rings[prevH]);
      if (hCheck.properCross || hCheck.sharedEdge) {
        pushError(
          errors,
          P10GeoErrorCode.InvalidHole,
          `${path}[${h}]`,
          `Interior hole intersects hole [${prevH}].`,
        );
      }
      if (
        pointInRing(hole[0], rings[prevH]) === 'inside' ||
        pointInRing(rings[prevH][0], hole) === 'inside'
      ) {
        pushError(
          errors,
          P10GeoErrorCode.InvalidHole,
          `${path}[${h}]`,
          `Interior hole is nested inside hole [${prevH}].`,
        );
      }
    }
  }

  return rings;
}

export function validateBoundaryGeometry(
  geometry: unknown,
  crs: string = P10_SUPPORTED_WGS84_CRS,
): P10GeoResult<P10TerritoryGeometry> {
  const errors: P10GeoError[] = [];
  if (!scanHostileInput(geometry, 'geometry', errors)) {
    return finalize(null as unknown as P10TerritoryGeometry, errors);
  }
  if (typeof crs !== 'string' || !SAFE_CRS_REGEX.test(crs)) {
    pushError(errors, P10GeoErrorCode.InvalidCrs, 'crs', `Invalid CRS identifier '${String(crs)}'.`);
    return finalize(null as unknown as P10TerritoryGeometry, errors);
  }
  if (!isRecord(geometry)) {
    pushError(errors, P10GeoErrorCode.MalformedInput, 'geometry', 'Geometry must be an object.');
    return finalize(null as unknown as P10TerritoryGeometry, errors);
  }

  const counter = { count: 0 };
  if (geometry.type === 'Polygon') {
    validatePolygonRings(geometry.coordinates, crs, 'geometry.coordinates', errors, counter);
  } else if (geometry.type === 'MultiPolygon') {
    if (!Array.isArray(geometry.coordinates) || geometry.coordinates.length === 0) {
      pushError(
        errors,
        P10GeoErrorCode.MalformedMultiPolygon,
        'geometry.coordinates',
        'MultiPolygon must contain at least one Polygon.',
      );
    } else if (geometry.coordinates.length > P10_GEO_MAX_POLYGONS_PER_MULTIPOLYGON) {
      pushError(
        errors,
        P10GeoErrorCode.CoordinateLimitExceeded,
        'geometry.coordinates',
        `MultiPolygon exceeds max polygon count (${P10_GEO_MAX_POLYGONS_PER_MULTIPOLYGON}).`,
      );
    } else {
      const polys: (readonly P10LinearRing[])[] = [];
      for (let p = 0; p < geometry.coordinates.length; p += 1) {
        const res = validatePolygonRings(
          geometry.coordinates[p],
          crs,
          `geometry.coordinates[${p}]`,
          errors,
          counter,
        );
        if (res) polys.push(res);
      }
      // Reject overlapping MultiPolygon member polygons
      for (let i = 0; i < polys.length; i += 1) {
        for (let j = i + 1; j < polys.length; j += 1) {
          const check = ringsHaveBoundaryOverlapOrCross(polys[i][0], polys[j][0]);
          if (check.properCross) {
            pushError(
              errors,
              P10GeoErrorCode.MalformedMultiPolygon,
              `geometry.coordinates[${i},${j}]`,
              'MultiPolygon member polygons must not cross/overlap.',
            );
          } else if (
            pointInRing(polys[i][0][0], polys[j][0]) === 'inside' ||
            pointInRing(polys[j][0][0], polys[i][0]) === 'inside'
          ) {
            pushError(
              errors,
              P10GeoErrorCode.MalformedMultiPolygon,
              `geometry.coordinates[${i},${j}]`,
              'MultiPolygon member polygons must not nest inside each other.',
            );
          }
        }
      }
    }
  } else {
    pushError(
      errors,
      P10GeoErrorCode.MalformedInput,
      'geometry.type',
      `Unsupported geometry type '${String(geometry.type)}' (expected 'Polygon' or 'MultiPolygon').`,
    );
  }

  if (crs !== P10_SUPPORTED_WGS84_CRS) {
    pushError(
      errors,
      P10GeoErrorCode.UnsupportedCrsTopology,
      'crs',
      `CRS '${crs}' is non-WGS84; planar lon/lat bounds and topology checks are uncertain.`,
    );
  }

  return finalize(geometry as unknown as P10TerritoryGeometry, errors);
}

// ---------------------------------------------------------------------------
// 2. Territory Boundary Record Validator
// ---------------------------------------------------------------------------

export function validateTerritoryBoundaryRecord(
  record: unknown,
  expectedTenantId: string,
  territory?: P10TerritoryRecord,
): P10GeoResult<P10TerritoryBoundaryRecord> {
  const errors: P10GeoError[] = [];
  if (!scanHostileInput(record, 'boundary', errors)) {
    return finalize(null as unknown as P10TerritoryBoundaryRecord, errors);
  }
  if (!isRecord(record)) {
    pushError(errors, P10GeoErrorCode.MalformedInput, 'boundary', 'Boundary record must be an object.');
    return finalize(null as unknown as P10TerritoryBoundaryRecord, errors);
  }
  if (record.contractVersion !== P10_GEO_CONTRACT_VERSION) {
    pushError(
      errors,
      P10GeoErrorCode.UnsupportedContractVersion,
      'boundary.contractVersion',
      `contractVersion must equal '${P10_GEO_CONTRACT_VERSION}'.`,
    );
  }
  if (!isPrefixedId(record.boundaryId, P10_BOUNDARY_ID_PREFIX)) {
    pushError(
      errors,
      P10GeoErrorCode.InvalidBoundaryId,
      'boundary.boundaryId',
      `boundaryId must start with '${P10_BOUNDARY_ID_PREFIX}' followed by 3-120 safe chars.`,
    );
  }
  if (!isPrefixedId(record.boundaryVersionId, P10_BOUNDARY_VERSION_ID_PREFIX)) {
    pushError(
      errors,
      P10GeoErrorCode.InvalidBoundaryId,
      'boundary.boundaryVersionId',
      `boundaryVersionId must start with '${P10_BOUNDARY_VERSION_ID_PREFIX}' followed by 3-120 safe chars.`,
    );
  }

  const tenantRes = validateP10TenantContext({
    tenantId: record.tenantId,
    isolationMode: 'strict_row_scoped',
    source: record.tenantSource,
  });
  if (!tenantRes.ok) {
    pushError(
      errors,
      P10GeoErrorCode.FoundationValidationFailed,
      'boundary.tenantId',
      tenantRes.errors.map((e) => e.message).join('; '),
    );
  } else if (record.tenantId !== expectedTenantId) {
    pushError(
      errors,
      P10GeoErrorCode.CrossTenantReference,
      'boundary.tenantId',
      `Cross-tenant boundary rejected ('${String(record.tenantId)}' !== '${expectedTenantId}').`,
    );
  }

  const terIdRes = validateP10Identifier(record.territoryId, 'p10_territory', 'boundary.territoryId');
  if (!terIdRes.ok) {
    pushError(
      errors,
      P10GeoErrorCode.FoundationValidationFailed,
      'boundary.territoryId',
      terIdRes.errors.map((e) => e.message).join('; '),
    );
  }
  if (territory !== undefined) {
    if (territory.tenantId !== expectedTenantId) {
      pushError(
        errors,
        P10GeoErrorCode.CrossTenantReference,
        'territory.tenantId',
        'Referenced P10TerritoryRecord belongs to a different tenant.',
      );
    }
    if (territory.territoryId !== record.territoryId) {
      pushError(
        errors,
        P10GeoErrorCode.MalformedInput,
        'boundary.territoryId',
        'boundary.territoryId does not match provided P10TerritoryRecord.',
      );
    }
  }

  const geomRes = validateBoundaryGeometry(record.geometry, String(record.crs));
  if (!geomRes.ok) {
    errors.push(...geomRes.errors);
  }

  if (typeof record.lifecycleStatus !== 'string' || !VALID_STATUSES.has(record.lifecycleStatus)) {
    pushError(
      errors,
      P10GeoErrorCode.InvalidLifecycleTransition,
      'boundary.lifecycleStatus',
      `Unsupported lifecycleStatus '${String(record.lifecycleStatus)}'.`,
    );
  }

  if (
    record.validationStatus !== 'valid' &&
    record.validationStatus !== 'invalid' &&
    record.validationStatus !== 'uncertain'
  ) {
    pushError(
      errors,
      P10GeoErrorCode.MalformedInput,
      'boundary.validationStatus',
      `Invalid validationStatus '${String(record.validationStatus)}'.`,
    );
  } else if (record.lifecycleStatus === 'PUBLISHED' && !geomRes.ok) {
    pushError(
      errors,
      P10GeoErrorCode.MalformedInput,
      'boundary.lifecycleStatus',
      'Cannot mark boundary PUBLISHED with invalid or uncertain geometry.',
    );
  }

  if (!isRecord(record.provenance)) {
    pushError(errors, P10GeoErrorCode.InvalidProvenance, 'boundary.provenance', 'provenance object is required.');
  } else {
    if (typeof record.provenance.sourceKind !== 'string' || !VALID_SOURCE_KINDS.has(record.provenance.sourceKind)) {
      pushError(
        errors,
        P10GeoErrorCode.InvalidProvenance,
        'boundary.provenance.sourceKind',
        `Unsupported sourceKind '${String(record.provenance.sourceKind)}'.`,
      );
    }
    if (
      typeof record.provenance.sourceRef !== 'string' ||
      record.provenance.sourceRef.trim().length < 3 ||
      CONTROL_CHAR_REGEX.test(record.provenance.sourceRef)
    ) {
      pushError(
        errors,
        P10GeoErrorCode.InvalidProvenance,
        'boundary.provenance.sourceRef',
        'provenance.sourceRef must be a non-empty safe string.',
      );
    }
    if (
      typeof record.provenance.capturedAtUtc !== 'string' ||
      !isValidIsoUtcTimestamp(record.provenance.capturedAtUtc)
    ) {
      pushError(
        errors,
        P10GeoErrorCode.InvalidProvenance,
        'boundary.provenance.capturedAtUtc',
        'provenance.capturedAtUtc must be a valid ISO-8601 UTC timestamp.',
      );
    }
    if (
      typeof record.provenance.capturedByActorId !== 'string' ||
      !SAFE_ACTOR_REGEX.test(record.provenance.capturedByActorId)
    ) {
      pushError(
        errors,
        P10GeoErrorCode.InvalidProvenance,
        'boundary.provenance.capturedByActorId',
        'provenance.capturedByActorId must be a valid actor ID.',
      );
    }
  }

  const btRes = validateP10BiTemporalMetadata(record.biTemporal, expectedTenantId);
  if (!btRes.ok) {
    pushError(
      errors,
      P10GeoErrorCode.FoundationValidationFailed,
      'boundary.biTemporal',
      btRes.errors.map((e) => e.message).join('; '),
    );
  }

  const concRes = validateP10ConcurrencyMetadata(record.concurrency);
  if (!concRes.ok) {
    pushError(
      errors,
      P10GeoErrorCode.VersionConflict,
      'boundary.concurrency',
      concRes.errors.map((e) => e.message).join('; '),
    );
  }

  if (record.trace !== null) {
    const tRes = validateP10TraceContext(record.trace);
    if (!tRes.ok) {
      pushError(
        errors,
        P10GeoErrorCode.FoundationValidationFailed,
        'boundary.trace',
        tRes.errors.map((e) => e.message).join('; '),
      );
    }
  }

  if (record.preservesHistoricalVisitEvidence !== true) {
    pushError(
      errors,
      P10GeoErrorCode.HistoricalEvidenceTampered,
      'boundary.preservesHistoricalVisitEvidence',
      'Boundary records must preserve historical visit evidence (must strictly be true).',
    );
  }

  return finalize(record as unknown as P10TerritoryBoundaryRecord, errors);
}

// ---------------------------------------------------------------------------
// 3. Boundary Versioning Validator
// ---------------------------------------------------------------------------

export function validateBoundaryVersionUpdate(
  prior: P10TerritoryBoundaryRecord,
  next: P10TerritoryBoundaryRecord,
): P10GeoResult<P10TerritoryBoundaryRecord> {
  const errors: P10GeoError[] = [];
  const pRes = validateTerritoryBoundaryRecord(prior, prior.tenantId);
  if (!pRes.ok) errors.push(...pRes.errors);
  const nRes = validateTerritoryBoundaryRecord(next, prior.tenantId);
  if (!nRes.ok) errors.push(...nRes.errors);

  if (next.boundaryId !== prior.boundaryId || next.territoryId !== prior.territoryId) {
    pushError(
      errors,
      P10GeoErrorCode.MalformedInput,
      'next.boundaryId',
      'Boundary version update must preserve boundaryId and territoryId.',
    );
  }
  if (next.boundaryVersionId === prior.boundaryVersionId) {
    pushError(
      errors,
      P10GeoErrorCode.PublishedReplacementForbidden,
      'next.boundaryVersionId',
      'New boundary version must use a distinct boundaryVersionId instead of replacing in place.',
    );
  }
  if (P10_BOUNDARY_TERMINAL_STATUSES.has(prior.lifecycleStatus)) {
    pushError(
      errors,
      P10GeoErrorCode.InvalidLifecycleTransition,
      'next.lifecycleStatus',
      `Terminal boundary status '${prior.lifecycleStatus}' cannot transition to '${next.lifecycleStatus}'.`,
    );
  } else if (
    prior.lifecycleStatus === 'PUBLISHED' &&
    next.lifecycleStatus === 'PUBLISHED'
  ) {
    pushError(
      errors,
      P10GeoErrorCode.PublishedReplacementForbidden,
      'next.lifecycleStatus',
      'Published boundary cannot be silently overwritten; prior version must become SUPERSEDED.',
    );
  } else if (
    prior.lifecycleStatus !== next.lifecycleStatus &&
    !P10_BOUNDARY_LIFECYCLE_TRANSITIONS[prior.lifecycleStatus].includes(next.lifecycleStatus)
  ) {
    pushError(
      errors,
      P10GeoErrorCode.InvalidLifecycleTransition,
      'next.lifecycleStatus',
      `Transition '${prior.lifecycleStatus}' -> '${next.lifecycleStatus}' is not permitted.`,
    );
  }

  const btRes = validateP10HistoricalRevisionAppend(prior.biTemporal, next.biTemporal);
  if (!btRes.ok) {
    pushError(
      errors,
      P10GeoErrorCode.FoundationValidationFailed,
      'next.biTemporal',
      btRes.errors.map((e) => e.message).join('; '),
    );
  }

  const concRes = validateP10ConcurrencyMetadata(next.concurrency, prior.concurrency);
  if (!concRes.ok) {
    pushError(
      errors,
      P10GeoErrorCode.VersionConflict,
      'next.concurrency',
      concRes.errors.map((e) => e.message).join('; '),
    );
  }

  return finalize(next, errors);
}

// ---------------------------------------------------------------------------
// 4. Pairwise Topology & Overlap Policy Evaluator
// ---------------------------------------------------------------------------

function computePairwiseRelation(
  geomA: P10TerritoryGeometry,
  geomB: P10TerritoryGeometry,
): P10TopologyRelation {
  const polysA = getRings(geomA);
  const polysB = getRings(geomB);

  let anyCross = false;
  let anyShared = false;
  let anyUncertain = false;
  let aSampleInB = false;
  let bSampleInA = false;
  let aSampleOutB = false;
  let bSampleOutA = false;

  for (const pA of polysA) {
    for (const pB of polysB) {
      const check = ringsHaveBoundaryOverlapOrCross(pA[0], pB[0]);
      if (check.properCross) anyCross = true;
      if (check.sharedEdge) anyShared = true;
      if (check.uncertain) anyUncertain = true;
    }
  }

  for (const pA of polysA) {
    const ext = pA[0];
    for (let i = 0; i < ext.length - 1; i += 1) {
      const v = ext[i];
      const mid = midpoint(v, ext[i + 1]);
      const st = polysB.some((pB) => pointInPolygon(v, pB) === 'inside')
        ? 'inside'
        : polysB.some((pB) => pointInPolygon(v, pB) === 'boundary')
          ? 'boundary'
          : 'outside';
      const stMid = polysB.some((pB) => pointInPolygon(mid, pB) === 'inside')
        ? 'inside'
        : polysB.some((pB) => pointInPolygon(mid, pB) === 'boundary')
          ? 'boundary'
          : 'outside';
      if (st === 'inside' || stMid === 'inside') aSampleInB = true;
      if (st === 'outside' || stMid === 'outside') aSampleOutB = true;
    }
  }

  for (const pB of polysB) {
    const ext = pB[0];
    for (let i = 0; i < ext.length - 1; i += 1) {
      const v = ext[i];
      const mid = midpoint(v, ext[i + 1]);
      const st = polysA.some((pA) => pointInPolygon(v, pA) === 'inside')
        ? 'inside'
        : polysA.some((pA) => pointInPolygon(v, pA) === 'boundary')
          ? 'boundary'
          : 'outside';
      const stMid = polysA.some((pA) => pointInPolygon(mid, pA) === 'inside')
        ? 'inside'
        : polysA.some((pA) => pointInPolygon(mid, pA) === 'boundary')
          ? 'boundary'
          : 'outside';
      if (st === 'inside' || stMid === 'inside') bSampleInA = true;
      if (st === 'outside' || stMid === 'outside') bSampleOutA = true;
    }
  }

  if (anyUncertain) return 'uncertain';
  if (anyCross) return 'proper_overlap';
  if (aSampleInB && !aSampleOutB && !bSampleInA) return 'contained';
  if (bSampleInA && !bSampleOutA && !aSampleInB) return 'contains';
  if (aSampleInB || bSampleInA) return 'proper_overlap';
  if (anyShared) {
    const areaA = computeGeometryArea(geomA);
    const areaB = computeGeometryArea(geomB);
    if (!aSampleOutB && !bSampleOutA && Math.abs(areaA - areaB) <= P10_GEO_EPSILON) {
      return 'equal';
    }
    return 'shared_boundary';
  }
  return 'disjoint';
}

export function evaluateBoundaryTopology(
  boundaryA: P10TerritoryBoundaryRecord,
  boundaryB: P10TerritoryBoundaryRecord,
  overlapPolicy: P10OverlapPolicy = {
    allowOverlap: false,
    permittedOverlapKinds: [],
    appliedOverlapKind: null,
    policyReason: null,
  },
): P10GeoResult<P10TopologyEvaluationResult> {
  const errors: P10GeoError[] = [];
  if (boundaryA.tenantId !== boundaryB.tenantId) {
    pushError(
      errors,
      P10GeoErrorCode.CrossTenantReference,
      'topology.tenantId',
      'Cannot compare boundaries across different tenants.',
    );
    return finalize(null as unknown as P10TopologyEvaluationResult, errors);
  }
  if (boundaryA.crs !== P10_SUPPORTED_WGS84_CRS || boundaryB.crs !== P10_SUPPORTED_WGS84_CRS) {
    pushError(
      errors,
      P10GeoErrorCode.UnsupportedCrsTopology,
      'topology.crs',
      'Planar topology evaluation requires EPSG:4326 (WGS84) on both boundaries.',
    );
    return finalize(null as unknown as P10TopologyEvaluationResult, errors);
  }

  const gARes = validateBoundaryGeometry(boundaryA.geometry, boundaryA.crs);
  const gBRes = validateBoundaryGeometry(boundaryB.geometry, boundaryB.crs);
  if (!gARes.ok) errors.push(...gARes.errors);
  if (!gBRes.ok) errors.push(...gBRes.errors);
  if (errors.length > 0) {
    return finalize(null as unknown as P10TopologyEvaluationResult, errors);
  }

  const relation = computePairwiseRelation(boundaryA.geometry, boundaryB.geometry);
  const isOverlap =
    relation === 'proper_overlap' ||
    relation === 'contained' ||
    relation === 'contains' ||
    relation === 'equal';

  const permittedByPolicy =
    overlapPolicy.allowOverlap === true &&
    overlapPolicy.appliedOverlapKind !== null &&
    overlapPolicy.permittedOverlapKinds.includes(overlapPolicy.appliedOverlapKind);

  let status: P10BoundaryValidationStatus = 'valid';
  const notes: string[] = [];

  if (relation === 'uncertain') {
    status = 'uncertain';
    pushError(
      errors,
      P10GeoErrorCode.NumericalUncertainty,
      'topology.relation',
      'Topology relation could not be determined reliably within planar epsilon tolerance.',
    );
  } else if (isOverlap && !permittedByPolicy) {
    status = 'invalid';
    pushError(
      errors,
      P10GeoErrorCode.ForbiddenOverlap,
      'topology.relation',
      `Overlap relation '${relation}' is not permitted by the active overlap policy.`,
    );
  } else if (isOverlap && permittedByPolicy) {
    notes.push(`Overlap '${relation}' explicitly permitted under '${overlapPolicy.appliedOverlapKind}'.`);
  } else if (relation === 'shared_boundary') {
    notes.push('Shared boundary edge detected without interior overlap.');
  }

  return finalize(
    Object.freeze({
      relation,
      validationStatus: status,
      overlapPermitted: !isOverlap || permittedByPolicy,
      notes: Object.freeze(notes),
    }),
    errors,
  );
}

// ---------------------------------------------------------------------------
// 5. Parent-Child Geographical Consistency Evaluator
// ---------------------------------------------------------------------------

export function evaluateParentChildGeography(
  parentBoundary: P10TerritoryBoundaryRecord,
  childBoundaries: readonly P10TerritoryBoundaryRecord[],
  options: { readonly requireCompleteCoverage?: boolean } = {},
): P10GeoResult<P10ParentChildGeographyResult> {
  const errors: P10GeoError[] = [];
  const pRes = validateBoundaryGeometry(parentBoundary.geometry, parentBoundary.crs);
  if (!pRes.ok) {
    errors.push(...pRes.errors);
    return finalize(null as unknown as P10ParentChildGeographyResult, errors);
  }

  const inconsistentChildIds: P10TerritoryBoundaryRecord['boundaryId'][] = [];
  const uncertainChildIds: P10TerritoryBoundaryRecord['boundaryId'][] = [];
  const parentPolys = getRings(parentBoundary.geometry);
  const parentArea = computeGeometryArea(parentBoundary.geometry);
  let childAreaSum = 0;

  for (const child of childBoundaries) {
    if (child.tenantId !== parentBoundary.tenantId) {
      pushError(
        errors,
        P10GeoErrorCode.CrossTenantReference,
        `children.${child.boundaryId}.tenantId`,
        'Child boundary belongs to a different tenant than parent boundary.',
      );
      continue;
    }
    const cRes = validateBoundaryGeometry(child.geometry, child.crs);
    if (!cRes.ok) {
      errors.push(...cRes.errors);
      continue;
    }

    childAreaSum += computeGeometryArea(child.geometry);
    const childPolys = getRings(child.geometry);
    let outsideFound = false;
    let uncertainFound = false;

    for (const cPoly of childPolys) {
      const ext = cPoly[0];
      for (let i = 0; i < ext.length - 1; i += 1) {
        const st = parentPolys.some((p) => pointInPolygon(ext[i], p) !== 'outside')
          ? 'inside_or_boundary'
          : 'outside';
        if (st === 'outside') outsideFound = true;
      }
      for (const pPoly of parentPolys) {
        const edgeCheck = ringsHaveBoundaryOverlapOrCross(ext, pPoly[0]);
        if (edgeCheck.properCross) outsideFound = true;
        if (edgeCheck.uncertain) uncertainFound = true;
      }
    }

    if (outsideFound) {
      inconsistentChildIds.push(child.boundaryId);
      pushError(
        errors,
        P10GeoErrorCode.ParentChildBoundaryInconsistency,
        `children.${child.boundaryId}`,
        `Child boundary '${child.boundaryId}' extends outside parent boundary '${parentBoundary.boundaryId}'.`,
      );
    } else if (uncertainFound) {
      uncertainChildIds.push(child.boundaryId);
      pushError(
        errors,
        P10GeoErrorCode.NumericalUncertainty,
        `children.${child.boundaryId}`,
        `Parent-child containment for '${child.boundaryId}' is numerically uncertain.`,
      );
    }
  }

  let coverageEstimate: P10ParentChildGeographyResult['coverageEstimate'] =
    'unknown_requires_gis_engine';
  if (parentArea > P10_GEO_MIN_AREA_EPSILON && childBoundaries.length > 0) {
    coverageEstimate =
      Math.abs(parentArea - childAreaSum) <= P10_GEO_EPSILON * 1_000
        ? 'complete_area_sum_estimate'
        : 'incomplete_area_sum_estimate';
  }

  return finalize(
    Object.freeze({
      parentBoundaryId: parentBoundary.boundaryId,
      childrenChecked: childBoundaries.length,
      inconsistentChildIds: Object.freeze(inconsistentChildIds),
      uncertainChildIds: Object.freeze(uncertainChildIds),
      coverageEstimate,
      requiresCompleteCoverage: options.requireCompleteCoverage === true,
    }),
    errors,
  );
}
