/**
 * P10.03 — Geospatial Boundaries & Topology Adversarial Tests.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';

import {
  P10_FOUNDATION_CONTRACT_VERSION,
  asP10IsoUtcTimestamp,
  asP10RecordId,
  asP10TerritoryId,
  asP10VersionToken,
} from '../src/shared/fieldSalesFoundationContracts.ts';
import { ActorKind, type ActorId, type TenantId } from '../src/shared/security.ts';
import {
  P10_GEO_CONTRACT_VERSION,
  P10_GEO_MAX_VERTICES_PER_RING,
  P10_GEO_NON_CLAIMS,
  P10_SUPPORTED_WGS84_CRS,
  P10GeoErrorCode,
  asP10BoundaryId,
  asP10BoundaryVersionId,
  type P10MultiPolygonGeometry,
  type P10PolygonGeometry,
  type P10TerritoryBoundaryRecord,
} from '../src/shared/territoryGeospatialContracts.ts';
import {
  evaluateBoundaryTopology,
  evaluateParentChildGeography,
  validateBoundaryGeometry,
  validateBoundaryVersionUpdate,
  validateTerritoryBoundaryRecord,
} from '../src/shared/territoryGeospatialValidators.ts';
import {
  P10_TERRITORY_CONTRACT_VERSION,
  type P10TerritoryRecord,
} from '../src/shared/territoryHierarchyContracts.ts';

const TENANT_A: TenantId = 'tenant-alpha-01';
const TENANT_B: TenantId = 'tenant-beta-02';
const ACTOR_GIS: ActorId = 'actor-gis-ops-01';

function square(minX: number, minY: number, maxX: number, maxY: number): readonly (readonly [number, number])[] {
  return [
    [minX, minY],
    [maxX, minY],
    [maxX, maxY],
    [minX, maxY],
    [minX, minY],
  ];
}

function makeTerritory(idSuffix: string, tenantId: TenantId = TENANT_A): P10TerritoryRecord {
  return {
    contractVersion: P10_TERRITORY_CONTRACT_VERSION,
    territoryId: asP10TerritoryId(`ter_${idSuffix}`),
    tenantId,
    tenantSource: 'auth_token',
    code: `CODE-${idSuffix}`,
    name: `Territory ${idSuffix}`,
    territoryType: 'sales_zone',
    classification: 'root',
    parentTerritoryId: null,
    parentTenantId: null,
    description: null,
    metadata: {},
    status: 'ACTIVE',
    createdAtUtc: asP10IsoUtcTimestamp('2026-12-01T08:00:00Z'),
    createdByActorId: ACTOR_GIS,
    lifecycleChangedAtUtc: asP10IsoUtcTimestamp('2026-12-01T08:00:00Z'),
    lifecycleChangedByActorId: ACTOR_GIS,
    lifecycleReason: null,
    biTemporal: {
      recordId: asP10RecordId(`prec_${idSuffix}_r1`),
      tenantId,
      validTime: {
        validFromUtc: asP10IsoUtcTimestamp('2026-12-01T08:00:00Z'),
        validToUtc: null,
      },
      transactionTime: {
        recordedAtUtc: asP10IsoUtcTimestamp('2026-12-01T08:00:00Z'),
        supersededAtUtc: null,
        isCurrentRevision: true,
      },
      revisionNumber: 1,
      supersedesRecordId: null,
    },
    concurrency: {
      schemaVersion: P10_FOUNDATION_CONTRACT_VERSION,
      aggregateVersion: 1,
      versionToken: asP10VersionToken('v1:abcdef01'),
      updatedAtUtc: asP10IsoUtcTimestamp('2026-12-01T08:00:00Z'),
      updatedByActorId: ACTOR_GIS,
      actorKind: ActorKind.HumanUser,
    },
    trace: null,
  };
}

function makeBoundary(
  idSuffix: string,
  geometry: P10PolygonGeometry | P10MultiPolygonGeometry,
  overrides: Partial<P10TerritoryBoundaryRecord> = {},
): P10TerritoryBoundaryRecord {
  const tenantId = overrides.tenantId ?? TENANT_A;
  return {
    contractVersion: P10_GEO_CONTRACT_VERSION,
    boundaryId: asP10BoundaryId(`tbnd_${idSuffix}`),
    boundaryVersionId: asP10BoundaryVersionId(`tbv_${idSuffix}_v1`),
    tenantId,
    tenantSource: 'auth_token',
    territoryId: asP10TerritoryId(`ter_${idSuffix}`),
    crs: P10_SUPPORTED_WGS84_CRS,
    geometry,
    lifecycleStatus: 'DRAFT',
    validationStatus: 'valid',
    provenance: {
      sourceKind: 'official_registry',
      sourceRef: 'REG-GIS-2026-001',
      capturedAtUtc: asP10IsoUtcTimestamp('2026-12-01T08:00:00Z'),
      capturedByActorId: ACTOR_GIS,
      accuracyNote: 'Planar WGS84 survey import',
    },
    biTemporal: {
      recordId: asP10RecordId(`prec_bnd_${idSuffix}_r1`),
      tenantId,
      validTime: {
        validFromUtc: asP10IsoUtcTimestamp('2026-12-01T08:00:00Z'),
        validToUtc: null,
      },
      transactionTime: {
        recordedAtUtc: asP10IsoUtcTimestamp('2026-12-01T08:00:00Z'),
        supersededAtUtc: null,
        isCurrentRevision: true,
      },
      revisionNumber: 1,
      supersedesRecordId: null,
    },
    concurrency: {
      schemaVersion: P10_FOUNDATION_CONTRACT_VERSION,
      aggregateVersion: 1,
      versionToken: asP10VersionToken('v1:a0000001'),
      updatedAtUtc: asP10IsoUtcTimestamp('2026-12-01T08:00:00Z'),
      updatedByActorId: ACTOR_GIS,
      actorKind: ActorKind.HumanUser,
    },
    trace: null,
    preservesHistoricalVisitEvidence: true,
    ...overrides,
  };
}

describe('P10.03 — Geospatial Boundaries & Topology', () => {
  it('enforces non-claims and rejects invalid coordinates, open rings without silent repair, self-intersections, and degenerate polygons', () => {
    assert.equal(P10_GEO_NON_CLAIMS.usesPostGis, false);
    assert.equal(P10_GEO_NON_CLAIMS.isProductionGisCertified, false);
    assert.equal(P10_GEO_NON_CLAIMS.silentlyRepairsGeometry, false);
    assert.equal(P10_GEO_NON_CLAIMS.assumesAllOverlapsForbidden, false);
    assert.equal(P10_GEO_NON_CLAIMS.assumesCompleteParentChildCoverage, false);
    assert.equal(P10_GEO_NON_CLAIMS.includesCustomerGeography, false);
    assert.equal(P10_GEO_NON_CLAIMS.includesTerritoryAssignments, false);
    assert.equal(P10_GEO_NON_CLAIMS.rewritesHistoricalVisitEvidence, false);
    assert.equal(P10_GEO_NON_CLAIMS.startsP1004OrLater, false);

    // Out-of-range WGS84 coordinates (lon = 181, lat = -91)
    const oobLon = validateBoundaryGeometry({
      type: 'Polygon',
      coordinates: [[[181, 0], [182, 0], [182, 1], [181, 0]]],
    });
    assert.equal(oobLon.ok, false);
    if (!oobLon.ok) {
      assert.equal(oobLon.status, 'invalid');
      assert.ok(oobLon.errors.some((e) => e.code === P10GeoErrorCode.CoordinateOutOfRange));
    }

    const oobLat = validateBoundaryGeometry({
      type: 'Polygon',
      coordinates: [[[0, -91], [1, -91], [1, -89], [0, -91]]],
    });
    assert.equal(oobLat.ok, false);
    if (!oobLat.ok) {
      assert.ok(oobLat.errors.some((e) => e.code === P10GeoErrorCode.CoordinateOutOfRange));
    }

    // NaN & Infinity coordinates
    for (const badVal of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      const badRes = validateBoundaryGeometry({
        type: 'Polygon',
        coordinates: [[[badVal, 0], [1, 0], [1, 1], [badVal, 0]]],
      });
      assert.equal(badRes.ok, false);
      if (!badRes.ok) {
        assert.ok(badRes.errors.some((e) => e.code === P10GeoErrorCode.InvalidCoordinate));
      }
    }

    // Open ring (must NOT be silently closed)
    const openRing = [
      [0, 0],
      [10, 0],
      [10, 10],
      [0, 10],
    ];
    const openRes = validateBoundaryGeometry({ type: 'Polygon', coordinates: [openRing] });
    assert.equal(openRes.ok, false);
    if (!openRes.ok) {
      assert.equal(openRes.status, 'invalid');
      assert.ok(openRes.errors.some((e) => e.code === P10GeoErrorCode.OpenRing));
    }
    assert.equal(openRing.length, 4, 'validator must never mutate/repair caller geometry');

    // Self-intersecting bowtie / figure-8 polygon
    const bowtieRes = validateBoundaryGeometry({
      type: 'Polygon',
      coordinates: [[[0, 0], [10, 10], [10, 0], [0, 10], [0, 0]]],
    });
    assert.equal(bowtieRes.ok, false);
    if (!bowtieRes.ok) {
      assert.ok(bowtieRes.errors.some((e) => e.code === P10GeoErrorCode.SelfIntersection));
    }

    // Degenerate collinear zero-area polygon
    const degenRes = validateBoundaryGeometry({
      type: 'Polygon',
      coordinates: [[[0, 0], [5, 0], [10, 0], [5, 0], [0, 0]]],
    });
    assert.equal(degenRes.ok, false);
    if (!degenRes.ok) {
      assert.ok(degenRes.errors.some((e) => e.code === P10GeoErrorCode.DegenerateGeometry));
    }
  });

  it('rejects malformed multipolygons, invalid holes, and oversized rings exceeding safety limits', () => {
    // Empty MultiPolygon
    const emptyMp = validateBoundaryGeometry({ type: 'MultiPolygon', coordinates: [] });
    assert.equal(emptyMp.ok, false);
    if (!emptyMp.ok) {
      assert.ok(emptyMp.errors.some((e) => e.code === P10GeoErrorCode.MalformedMultiPolygon));
    }

    // Crossing MultiPolygon members
    const crossMp = validateBoundaryGeometry({
      type: 'MultiPolygon',
      coordinates: [
        [square(0, 0, 10, 10)],
        [square(5, 5, 15, 15)],
      ],
    });
    assert.equal(crossMp.ok, false);
    if (!crossMp.ok) {
      assert.ok(crossMp.errors.some((e) => e.code === P10GeoErrorCode.MalformedMultiPolygon));
    }

    // Nested MultiPolygon members
    const nestedMp = validateBoundaryGeometry({
      type: 'MultiPolygon',
      coordinates: [
        [square(0, 0, 20, 20)],
        [square(5, 5, 10, 10)],
      ],
    });
    assert.equal(nestedMp.ok, false);
    if (!nestedMp.ok) {
      assert.ok(nestedMp.errors.some((e) => e.code === P10GeoErrorCode.MalformedMultiPolygon));
    }

    // Hole outside exterior
    const holeOut = validateBoundaryGeometry({
      type: 'Polygon',
      coordinates: [square(0, 0, 10, 10), square(20, 20, 25, 25)],
    });
    assert.equal(holeOut.ok, false);
    if (!holeOut.ok) {
      assert.ok(holeOut.errors.some((e) => e.code === P10GeoErrorCode.InvalidHole));
    }

    // Hole touching exterior
    const holeTouch = validateBoundaryGeometry({
      type: 'Polygon',
      coordinates: [square(0, 0, 10, 10), square(0, 2, 5, 6)],
    });
    assert.equal(holeTouch.ok, false);
    if (!holeTouch.ok) {
      assert.ok(holeTouch.errors.some((e) => e.code === P10GeoErrorCode.InvalidHole));
    }

    // Overlapping holes
    const holeOverlap = validateBoundaryGeometry({
      type: 'Polygon',
      coordinates: [square(0, 0, 20, 20), square(2, 2, 8, 8), square(6, 6, 12, 12)],
    });
    assert.equal(holeOverlap.ok, false);
    if (!holeOverlap.ok) {
      assert.ok(holeOverlap.errors.some((e) => e.code === P10GeoErrorCode.InvalidHole));
    }

    // Nested holes
    const holeNested = validateBoundaryGeometry({
      type: 'Polygon',
      coordinates: [square(0, 0, 20, 20), square(2, 2, 16, 16), square(5, 5, 10, 10)],
    });
    assert.equal(holeNested.ok, false);
    if (!holeNested.ok) {
      assert.ok(holeNested.errors.some((e) => e.code === P10GeoErrorCode.InvalidHole));
    }

    // Oversized ring exceeding P10_GEO_MAX_VERTICES_PER_RING
    const bigRing: [number, number][] = [];
    for (let i = 0; i <= P10_GEO_MAX_VERTICES_PER_RING; i += 1) {
      const angle = (i / P10_GEO_MAX_VERTICES_PER_RING) * Math.PI * 2;
      bigRing.push([Math.cos(angle), Math.sin(angle)]);
    }
    bigRing.push([bigRing[0][0], bigRing[0][1]]);
    const bigRes = validateBoundaryGeometry({ type: 'Polygon', coordinates: [bigRing] });
    assert.equal(bigRes.ok, false);
    if (!bigRes.ok) {
      assert.ok(bigRes.errors.some((e) => e.code === P10GeoErrorCode.CoordinateLimitExceeded));
    }
  });

  it('handles valid polygons with holes, disjoint multipolygons, shared boundaries, antimeridian uncertainty, and non-WGS84 uncertainty', () => {
    // Valid polygon with interior hole
    const withHole: P10PolygonGeometry = {
      type: 'Polygon',
      coordinates: [square(0, 0, 20, 20), square(5, 5, 12, 12)],
    };
    assert.equal(validateBoundaryGeometry(withHole).ok, true);

    // Valid disjoint MultiPolygon
    const multi: P10MultiPolygonGeometry = {
      type: 'MultiPolygon',
      coordinates: [[square(0, 0, 5, 5)], [square(10, 10, 15, 15)]],
    };
    assert.equal(validateBoundaryGeometry(multi).ok, true);

    // Adjacent equal-area polygons starting on the shared edge must be shared_boundary (not equal!)
    const adjA = makeBoundary('adj-a', {
      type: 'Polygon',
      coordinates: [
        [
          [10, 0],
          [10, 10],
          [0, 10],
          [0, 0],
          [10, 0],
        ],
      ],
    });
    const adjB = makeBoundary('adj-b', {
      type: 'Polygon',
      coordinates: [
        [
          [10, 0],
          [10, 10],
          [20, 10],
          [20, 0],
          [10, 0],
        ],
      ],
    });
    const sharedRes = evaluateBoundaryTopology(adjA, adjB);
    assert.equal(sharedRes.ok, true);
    if (sharedRes.ok) {
      assert.equal(sharedRes.value.relation, 'shared_boundary');
      assert.equal(sharedRes.value.overlapPermitted, true);
    }

    // Antimeridian crossing (>180 deg longitude jump) -> status: 'uncertain'
    const antiRes = validateBoundaryGeometry({
      type: 'Polygon',
      coordinates: [[[170, 0], [-170, 0], [-170, 10], [170, 10], [170, 0]]],
    });
    assert.equal(antiRes.ok, false);
    if (!antiRes.ok) {
      assert.equal(antiRes.status, 'uncertain');
      assert.ok(antiRes.errors.some((e) => e.code === P10GeoErrorCode.AntimeridianUncertain));
    }

    // Non-WGS84 CRS -> status: 'uncertain'
    const webMercRes = validateBoundaryGeometry(
      { type: 'Polygon', coordinates: [square(0, 0, 1000, 1000)] },
      'EPSG:3857',
    );
    assert.equal(webMercRes.ok, false);
    if (!webMercRes.ok) {
      assert.equal(webMercRes.status, 'uncertain');
      assert.ok(webMercRes.errors.some((e) => e.code === P10GeoErrorCode.UnsupportedCrsTopology));
    }
  });

  it('enforces overlap policy, parent-child geography consistency without forcing complete coverage, and cross-tenant isolation', () => {
    const bA = makeBoundary('ovl-a', { type: 'Polygon', coordinates: [square(0, 0, 10, 10)] });
    const bB = makeBoundary('ovl-b', { type: 'Polygon', coordinates: [square(5, 5, 15, 15)] });

    // Forbidden overlap by default
    const forbidRes = evaluateBoundaryTopology(bA, bB);
    assert.equal(forbidRes.ok, false);
    if (!forbidRes.ok) {
      assert.equal(forbidRes.status, 'invalid');
      assert.ok(forbidRes.errors.some((e) => e.code === P10GeoErrorCode.ForbiddenOverlap));
    }

    // Permitted overlap when policy allows appliedOverlapKind
    const permitRes = evaluateBoundaryTopology(bA, bB, {
      allowOverlap: true,
      permittedOverlapKinds: ['overlay', 'transition_window'],
      appliedOverlapKind: 'overlay',
      policyReason: 'Key-account overlay territory',
    });
    assert.equal(permitRes.ok, true);
    if (permitRes.ok) {
      assert.equal(permitRes.value.relation, 'proper_overlap');
      assert.equal(permitRes.value.overlapPermitted, true);
    }

    // Cross-tenant boundary record and P10TerritoryRecord mismatch
    const foreignTerritory = makeTerritory('ovl-a', TENANT_B);
    const xTenantRec = validateTerritoryBoundaryRecord(bA, TENANT_A, foreignTerritory);
    assert.equal(xTenantRec.ok, false);
    if (!xTenantRec.ok) {
      assert.ok(xTenantRec.errors.some((e) => e.code === P10GeoErrorCode.CrossTenantReference));
    }

    const otherTenantBoundary = makeBoundary('ovl-c', { type: 'Polygon', coordinates: [square(20, 20, 30, 30)] }, {
      tenantId: TENANT_B,
      biTemporal: { ...bA.biTemporal, tenantId: TENANT_B },
    });
    const xTopo = evaluateBoundaryTopology(bA, otherTenantBoundary);
    assert.equal(xTopo.ok, false);
    if (!xTopo.ok) {
      assert.ok(xTopo.errors.some((e) => e.code === P10GeoErrorCode.CrossTenantReference));
    }

    // Parent-child geography: child extending outside parent -> inconsistency
    const parent = makeBoundary('par-01', { type: 'Polygon', coordinates: [square(0, 0, 20, 20)] });
    const goodPartialChild = makeBoundary('chd-ok', { type: 'Polygon', coordinates: [square(2, 2, 8, 8)] });
    const outsideChild = makeBoundary('chd-out', { type: 'Polygon', coordinates: [square(15, 15, 25, 25)] });

    const partialRes = evaluateParentChildGeography(parent, [goodPartialChild]);
    assert.equal(partialRes.ok, true);
    if (partialRes.ok) {
      assert.equal(partialRes.value.coverageEstimate, 'incomplete_area_sum_estimate');
      assert.equal(partialRes.value.requiresCompleteCoverage, false);
      assert.equal(partialRes.value.inconsistentChildIds.length, 0);
    }

    const badParentChild = evaluateParentChildGeography(parent, [goodPartialChild, outsideChild]);
    assert.equal(badParentChild.ok, false);
    if (!badParentChild.ok) {
      assert.ok(badParentChild.errors.some((e) => e.code === P10GeoErrorCode.ParentChildBoundaryInconsistency));
    }

    // Child inside parent's hole -> outside -> inconsistency
    const parentWithHole = makeBoundary('par-hole', {
      type: 'Polygon',
      coordinates: [square(0, 0, 20, 20), square(5, 5, 15, 15)],
    });
    const childInHole = makeBoundary('chd-hole', { type: 'Polygon', coordinates: [square(7, 7, 12, 12)] });
    const holeRes = evaluateParentChildGeography(parentWithHole, [childInHole]);
    assert.equal(holeRes.ok, false);
    if (!holeRes.ok) {
      assert.ok(holeRes.errors.some((e) => e.code === P10GeoErrorCode.ParentChildBoundaryInconsistency));
    }
  });

  it('enforces boundary versioning, historical evidence preservation, hostile-input safety, static purity, and barrel isolation', () => {
    const draft = makeBoundary('ver-01', { type: 'Polygon', coordinates: [square(0, 0, 10, 10)] }, {
      lifecycleStatus: 'DRAFT',
    });
    const published: P10TerritoryBoundaryRecord = {
      ...draft,
      boundaryVersionId: asP10BoundaryVersionId('tbv_ver-01_v2'),
      lifecycleStatus: 'PUBLISHED',
      biTemporal: {
        ...draft.biTemporal,
        recordId: asP10RecordId('prec_bnd_ver-01_r2'),
        revisionNumber: 2,
        supersedesRecordId: draft.biTemporal.recordId,
        transactionTime: {
          recordedAtUtc: asP10IsoUtcTimestamp('2026-12-02T08:00:00Z'),
          supersededAtUtc: null,
          isCurrentRevision: true,
        },
      },
      concurrency: {
        ...draft.concurrency,
        aggregateVersion: 2,
        versionToken: asP10VersionToken('v2:a0000002'),
        updatedAtUtc: asP10IsoUtcTimestamp('2026-12-02T08:00:00Z'),
      },
    };
    const superseded: P10TerritoryBoundaryRecord = {
      ...published,
      boundaryVersionId: asP10BoundaryVersionId('tbv_ver-01_v3'),
      lifecycleStatus: 'SUPERSEDED',
      biTemporal: {
        ...published.biTemporal,
        recordId: asP10RecordId('prec_bnd_ver-01_r3'),
        revisionNumber: 3,
        supersedesRecordId: published.biTemporal.recordId,
        transactionTime: {
          recordedAtUtc: asP10IsoUtcTimestamp('2026-12-03T08:00:00Z'),
          supersededAtUtc: null,
          isCurrentRevision: true,
        },
      },
      concurrency: {
        ...published.concurrency,
        aggregateVersion: 3,
        versionToken: asP10VersionToken('v3:a0000003'),
        updatedAtUtc: asP10IsoUtcTimestamp('2026-12-03T08:00:00Z'),
      },
    };

    assert.equal(validateBoundaryVersionUpdate(draft, published).ok, true);
    assert.equal(validateBoundaryVersionUpdate(published, superseded).ok, true);

    // PUBLISHED -> PUBLISHED replacement & reused boundaryVersionId forbidden
    const badReplace = validateBoundaryVersionUpdate(published, {
      ...superseded,
      boundaryVersionId: published.boundaryVersionId,
      lifecycleStatus: 'PUBLISHED',
    });
    assert.equal(badReplace.ok, false);
    if (!badReplace.ok) {
      assert.ok(badReplace.errors.some((e) => e.code === P10GeoErrorCode.PublishedReplacementForbidden));
    }

    // Tampered historical visit evidence & stale concurrency & PUBLISHED with invalid geometry
    const tampered = makeBoundary('tamp-01', {
      type: 'Polygon',
      coordinates: [[[0, 0], [10, 0], [10, 10], [0, 10]]],
    }, {
      lifecycleStatus: 'PUBLISHED',
      preservesHistoricalVisitEvidence: false as unknown as true,
    });
    const tampRes = validateTerritoryBoundaryRecord(tampered, TENANT_A);
    assert.equal(tampRes.ok, false);
    if (!tampRes.ok) {
      const codes = new Set(tampRes.errors.map((e) => e.code));
      assert.ok(codes.has(P10GeoErrorCode.OpenRing));
      assert.ok(codes.has(P10GeoErrorCode.HistoricalEvidenceTampered));
    }

    const staleNext = { ...superseded, concurrency: published.concurrency };
    const staleRes = validateBoundaryVersionUpdate(published, staleNext);
    assert.equal(staleRes.ok, false);
    if (!staleRes.ok) {
      assert.ok(staleRes.errors.some((e) => e.code === P10GeoErrorCode.VersionConflict));
    }

    // Invalid temporal range (validToUtc before validFromUtc)
    const badTemporal = makeBoundary('tmp-01', { type: 'Polygon', coordinates: [square(0, 0, 5, 5)] }, {
      biTemporal: {
        ...draft.biTemporal,
        validTime: {
          validFromUtc: asP10IsoUtcTimestamp('2026-12-10T00:00:00Z'),
          validToUtc: asP10IsoUtcTimestamp('2026-12-01T00:00:00Z'),
        },
      },
    });
    assert.equal(validateTerritoryBoundaryRecord(badTemporal, TENANT_A).ok, false);

    // Hostile inputs: own __proto__, getter trap (must not fire), circular ref
    const protoObj = { ...draft };
    Object.defineProperty(protoObj, '__proto__', { value: { polluted: true }, enumerable: true });
    assert.equal(validateTerritoryBoundaryRecord(protoObj, TENANT_A).ok, false);

    let fired = false;
    const getterObj = { ...draft };
    Object.defineProperty(getterObj, 'crs', {
      enumerable: true,
      get() {
        fired = true;
        return P10_SUPPORTED_WGS84_CRS;
      },
    });
    assert.equal(validateTerritoryBoundaryRecord(getterObj, TENANT_A).ok, false);
    assert.equal(fired, false);

    const circ: Record<string, unknown> = { ...draft };
    circ.self = circ;
    assert.equal(validateTerritoryBoundaryRecord(circ, TENANT_A).ok, false);

    // Static purity scan & barrel isolation
    const root = process.cwd();
    const contractsSrc = readFileSync(path.join(root, 'src/shared/territoryGeospatialContracts.ts'), 'utf8');
    const validatorsSrc = readFileSync(path.join(root, 'src/shared/territoryGeospatialValidators.ts'), 'utf8');
    const barrelSrc = readFileSync(path.join(root, 'src/shared/index.ts'), 'utf8');

    const forbidden: ReadonlyArray<{ label: string; regex: RegExp }> = [
      { label: 'Date.now', regex: /\bDate\.now\s*\(/ },
      { label: 'new Date', regex: /\bnew\s+Date\s*\(/ },
      { label: 'Math.random', regex: /\bMath\.random\s*\(/ },
      { label: 'parseFloat', regex: /\bparseFloat\s*\(/ },
      { label: 'window access', regex: /\b(globalThis\.)?window\s*(\.[A-Za-z_]|\[)/ },
      { label: 'document access', regex: /\b(globalThis\.)?document\s*(\.[A-Za-z_]|\[)/ },
      { label: 'process.env', regex: /\bprocess\.env\b/ },
      { label: 'fetch(', regex: /\bfetch\s*\(/ },
      { label: 'node:fs', regex: /node:fs/ },
    ];

    for (const [label, src] of [
      ['contracts', contractsSrc],
      ['validators', validatorsSrc],
    ] as const) {
      const codeOnly = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
      for (const pat of forbidden) {
        assert.equal(pat.regex.test(codeOnly), false, `${label} must not contain ${pat.label}`);
      }
    }

    assert.equal(barrelSrc.includes('territoryGeospatial'), false);
  });
});
