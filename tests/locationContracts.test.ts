import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';

import {
  asDispatchManifestId,
  asLocationId,
  asTransitRefId,
  asVehicleRefId,
  asWarehouseId,
  fromCustodyPhysicalLocation,
  getOwningWarehouseId,
  LOCATION_ALLOWED_PARENT_TYPES,
  LocationErrorCode,
  LocationType,
  UNRESOLVED_LOCATION_POLICY_DECISIONS,
  validateLocationHierarchy,
  validateLocationNode,
  validateLocationParentChildEdge,
  type CustodyPhysicalLocation,
  type TenantId,
} from '../src/shared/index.ts';

const TENANT_A = 'tenant-a' as TenantId;
const TENANT_B = 'tenant-b' as TenantId;
const WH_1 = asWarehouseId('wh-lhr-01');
const WH_2 = asWarehouseId('wh-khi-01');
const MANIFEST_1 = asDispatchManifestId('man-01');
const TRANSIT_1 = asTransitRefId('tr-ref-01');
const VEHICLE_1 = asVehicleRefId('veh-01');

const NON_CLAIMS = {
  isPersisted: false,
  isWarehouseRegistryRecord: false,
  grantsAccess: false,
  establishesCustody: false,
  establishesStockAvailability: false,
} as const;

function makeWhNode(id = 'loc-wh-1', warehouseId = WH_1, tenantId: TenantId = TENANT_A) {
  return {
    locationId: asLocationId(id),
    locationType: LocationType.Warehouse,
    tenantId,
    parentLocationId: null,
    warehouse: { tenantId, warehouseId },
    ...NON_CLAIMS,
  };
}

function makeReceivingNode(
  id = 'loc-ri-1',
  parentLocationId = 'loc-wh-1',
  warehouseId = WH_1,
  bayCode: string | null = 'BAY-01',
  tenantId: TenantId = TENANT_A,
) {
  return {
    locationId: asLocationId(id),
    locationType: LocationType.ReceivingInspection,
    tenantId,
    parentLocationId: asLocationId(parentLocationId),
    warehouse: { tenantId, warehouseId },
    bayCode,
    ...NON_CLAIMS,
  };
}

function makeQuarantineNode(
  id = 'loc-q-1',
  parentLocationId = 'loc-wh-1',
  warehouseId = WH_1,
  zoneCode: string | null = 'ZONE-Q1',
  tenantId: TenantId = TENANT_A,
) {
  return {
    locationId: asLocationId(id),
    locationType: LocationType.Quarantine,
    tenantId,
    parentLocationId: asLocationId(parentLocationId),
    warehouse: { tenantId, warehouseId },
    zoneCode,
    ...NON_CLAIMS,
  };
}

function makeInTransitNode(id = 'loc-tr-1', tenantId: TenantId = TENANT_A) {
  return {
    locationId: asLocationId(id),
    locationType: LocationType.InTransit,
    tenantId,
    parentLocationId: null,
    transitRefId: TRANSIT_1,
    manifestId: MANIFEST_1,
    ...NON_CLAIMS,
  };
}

function makeVehicleNode(id = 'loc-veh-1', vehicleCode = 'VAN-01', tenantId: TenantId = TENANT_A) {
  return {
    locationId: asLocationId(id),
    locationType: LocationType.Vehicle,
    tenantId,
    parentLocationId: null,
    vehicleRefId: VEHICLE_1,
    vehicleCode,
    ...NON_CLAIMS,
  };
}

function makeLegacyNode(id = 'loc-leg-1', tenantId: TenantId = TENANT_A) {
  return {
    locationId: asLocationId(id),
    locationType: LocationType.LegacyUnassigned,
    tenantId,
    parentLocationId: null,
    scope: 'legacy_unassigned' as const,
    ...NON_CLAIMS,
  };
}

describe('P3.7.3-A locationContracts', () => {
  it('1. validates complete repo-evidenced hierarchy deterministically and deeply freezes output', () => {
    const nodesA = [
      makeLegacyNode(),
      makeVehicleNode(),
      makeInTransitNode(),
      makeQuarantineNode(),
      makeReceivingNode(),
      makeWhNode(),
    ];
    const nodesB = [...nodesA].reverse();

    const r1 = validateLocationHierarchy(nodesA, TENANT_A);
    const r2 = validateLocationHierarchy(nodesB, TENANT_A);
    assert.equal(r1.valid, true);
    assert.equal(r2.valid, true);
    if (!r1.valid || !r2.valid) return;

    // Input-order independent determinism
    assert.deepEqual(r1.value, r2.value);
    assert.equal(Object.isFrozen(r1.value), true);
    assert.equal(Object.isFrozen(r1.value.nodes), true);
    assert.equal(Object.isFrozen(r1.value.rootLocationIds), true);
    assert.equal(Object.isFrozen(r1.value.childrenByParentId), true);
    assert.deepEqual(r1.value.rootLocationIds, [
      asLocationId('loc-leg-1'),
      asLocationId('loc-tr-1'),
      asLocationId('loc-veh-1'),
      asLocationId('loc-wh-1'),
    ]);
    assert.deepEqual(r1.value.childrenByParentId['loc-wh-1'], [
      asLocationId('loc-q-1'),
      asLocationId('loc-ri-1'),
    ]);
    assert.equal(r1.value.isPersisted, false);
    assert.equal(r1.value.isWarehouseRegistryRecord, false);
    assert.equal(r1.value.grantsAccess, false);
    assert.equal(r1.value.establishesCustody, false);
    assert.equal(r1.value.establishesStockAvailability, false);

    // Owning warehouse helper
    for (const node of r1.value.nodes) {
      if (
        node.locationType === LocationType.Warehouse ||
        node.locationType === LocationType.ReceivingInspection ||
        node.locationType === LocationType.Quarantine
      ) {
        assert.equal(getOwningWarehouseId(node), WH_1);
      } else {
        assert.equal(getOwningWarehouseId(node), null);
      }
    }
  });

  it('2. rejects missing/invalid identity, unsupported location types, unknown fields, and authority claims', () => {
    assert.equal(validateLocationNode(null).valid, false);

    const unsupported = validateLocationNode({ ...makeWhNode(), locationType: 'aisle_bin' });
    assert.equal(unsupported.valid, false);
    if (!unsupported.valid) assert.equal(unsupported.code, LocationErrorCode.InvalidLocationType);

    const badId = validateLocationNode({ ...makeWhNode(), locationId: '  loc-wh-1' });
    assert.equal(badId.valid, false);
    if (!badId.valid) assert.equal(badId.code, LocationErrorCode.InvalidIdentity);

    const blankId = validateLocationNode({ ...makeWhNode(), locationId: '' });
    assert.equal(blankId.valid, false);
    if (!blankId.valid) assert.equal(blankId.code, LocationErrorCode.InvalidIdentity);

    const ctrlId = validateLocationNode({ ...makeWhNode(), locationId: 'loc\u0000bad' });
    assert.equal(ctrlId.valid, false);
    if (!ctrlId.valid) assert.equal(ctrlId.code, LocationErrorCode.InvalidIdentity);

    const unknownField = validateLocationNode({ ...makeWhNode(), defaultLocation: true });
    assert.equal(unknownField.valid, false);
    if (!unknownField.valid) assert.equal(unknownField.code, LocationErrorCode.UnknownField);

    for (const flag of [
      'isPersisted',
      'isWarehouseRegistryRecord',
      'grantsAccess',
      'establishesCustody',
      'establishesStockAvailability',
    ] as const) {
      const claim = validateLocationNode({ ...makeWhNode(), [flag]: true });
      assert.equal(claim.valid, false);
      if (!claim.valid) assert.equal(claim.code, LocationErrorCode.AuthorityViolation);
    }

    // legacy_unassigned cannot carry a warehouseId
    const legacyWithWh = validateLocationNode({ ...makeLegacyNode(), warehouseId: WH_1 });
    assert.equal(legacyWithWh.valid, false);
    if (!legacyWithWh.valid) assert.equal(legacyWithWh.code, LocationErrorCode.UnknownField);
  });

  it('3. enforces supported parent-child rules, missing parent refs, tenant isolation, and warehouse alignment', () => {
    // Supported parent matrix matches repo evidence strictly
    assert.deepEqual(LOCATION_ALLOWED_PARENT_TYPES[LocationType.Warehouse], []);
    assert.deepEqual(LOCATION_ALLOWED_PARENT_TYPES[LocationType.InTransit], []);
    assert.deepEqual(LOCATION_ALLOWED_PARENT_TYPES[LocationType.Vehicle], []);
    assert.deepEqual(LOCATION_ALLOWED_PARENT_TYPES[LocationType.LegacyUnassigned], []);
    assert.deepEqual(LOCATION_ALLOWED_PARENT_TYPES[LocationType.ReceivingInspection], [
      LocationType.Warehouse,
    ]);
    assert.deepEqual(LOCATION_ALLOWED_PARENT_TYPES[LocationType.Quarantine], [
      LocationType.Warehouse,
    ]);

    // Missing parent ref
    const missingParent = validateLocationHierarchy([makeReceivingNode('loc-ri-1', 'loc-missing')]);
    assert.equal(missingParent.valid, false);
    if (!missingParent.valid) {
      assert.equal(missingParent.code, LocationErrorCode.MissingParentReference);
    }

    // Root-only types cannot accept parentLocationId
    for (const rootBad of [
      { ...makeWhNode(), parentLocationId: asLocationId('loc-parent') },
      { ...makeInTransitNode(), parentLocationId: asLocationId('loc-parent') },
      { ...makeVehicleNode(), parentLocationId: asLocationId('loc-parent') },
      { ...makeLegacyNode(), parentLocationId: asLocationId('loc-parent') },
    ]) {
      const r = validateLocationNode(rootBad);
      assert.equal(r.valid, false);
      if (!r.valid) assert.equal(r.code, LocationErrorCode.UnsupportedHierarchy);
    }

    // Receiving inspection requires non-null parent
    const riNoParent = validateLocationNode({ ...makeReceivingNode(), parentLocationId: null });
    assert.equal(riNoParent.valid, false);
    if (!riNoParent.valid) assert.equal(riNoParent.code, LocationErrorCode.InvalidParentChild);

    // Unsupported edge: quarantine -> receiving_inspection
    const badEdge = validateLocationHierarchy([
      makeWhNode(),
      makeQuarantineNode('loc-q-1', 'loc-wh-1'),
      makeReceivingNode('loc-ri-1', 'loc-q-1'),
    ]);
    assert.equal(badEdge.valid, false);
    if (!badEdge.valid) assert.equal(badEdge.code, LocationErrorCode.UnsupportedHierarchy);

    // Warehouse mismatch between parent warehouse and child quarantine
    const whMismatch = validateLocationHierarchy([
      makeWhNode('loc-wh-1', WH_1),
      makeQuarantineNode('loc-q-1', 'loc-wh-1', WH_2),
    ]);
    assert.equal(whMismatch.valid, false);
    if (!whMismatch.valid) assert.equal(whMismatch.code, LocationErrorCode.WarehouseMismatch);

    // Cross-tenant parent-child rejected even without expectedTenantId
    const crossTenant = validateLocationHierarchy([
      makeWhNode('loc-wh-a', WH_1, TENANT_A),
      makeReceivingNode('loc-ri-b', 'loc-wh-a', WH_1, 'BAY-1', TENANT_B),
    ]);
    assert.equal(crossTenant.valid, false);
    if (!crossTenant.valid) assert.equal(crossTenant.code, LocationErrorCode.TenantMismatch);

    // Direct single-edge helper rejects legacy_unassigned
    const legRes = validateLocationNode(makeLegacyNode());
    const whRes = validateLocationNode(makeWhNode());
    assert.equal(legRes.valid, true);
    assert.equal(whRes.valid, true);
    if (legRes.valid && whRes.valid) {
      const e = validateLocationParentChildEdge(whRes.value, legRes.value);
      assert.equal(e.valid, false);
      if (!e.valid) assert.equal(e.code, LocationErrorCode.LegacyIsolationViolation);
    }
  });

  it('4. detects duplicate locationId and duplicate semantic identities within tenant', () => {
    const dupId = validateLocationHierarchy([
      makeWhNode('loc-dup', WH_1),
      makeWhNode('loc-dup', WH_2),
    ]);
    assert.equal(dupId.valid, false);
    if (!dupId.valid) assert.equal(dupId.code, LocationErrorCode.DuplicateLocationId);

    const dupWhSemantic = validateLocationHierarchy([
      makeWhNode('loc-wh-a', WH_1),
      makeWhNode('loc-wh-b', WH_1),
    ]);
    assert.equal(dupWhSemantic.valid, false);
    if (!dupWhSemantic.valid) {
      assert.equal(dupWhSemantic.code, LocationErrorCode.DuplicateSemanticIdentity);
    }

    const dupLegacy = validateLocationHierarchy([
      makeLegacyNode('loc-leg-1'),
      makeLegacyNode('loc-leg-2'),
    ]);
    assert.equal(dupLegacy.valid, false);
    if (!dupLegacy.valid) {
      assert.equal(dupLegacy.code, LocationErrorCode.DuplicateSemanticIdentity);
    }

    const dupBay = validateLocationHierarchy([
      makeWhNode('loc-wh-1', WH_1),
      makeReceivingNode('loc-ri-1', 'loc-wh-1', WH_1, 'BAY-1'),
      makeReceivingNode('loc-ri-2', 'loc-wh-1', WH_1, 'BAY-1'),
    ]);
    assert.equal(dupBay.valid, false);
    if (!dupBay.valid) assert.equal(dupBay.code, LocationErrorCode.DuplicateSemanticIdentity);

    // Distinct casing is preserved verbatim (no invented normalization policy)
    const distinctCase = validateLocationHierarchy([
      makeWhNode('loc-wh-1', WH_1),
      makeReceivingNode('loc-ri-1', 'loc-wh-1', WH_1, 'BAY-1'),
      makeReceivingNode('loc-ri-2', 'loc-wh-1', WH_1, 'bay-1'),
    ]);
    assert.equal(distinctCase.valid, true);
  });

  it('5. detects self-loops and multi-node cycles deterministically', () => {
    const selfLoop = validateLocationNode(makeReceivingNode('loc-self', 'loc-self'));
    assert.equal(selfLoop.valid, false);
    if (!selfLoop.valid) assert.equal(selfLoop.code, LocationErrorCode.HierarchyCycle);

    const twoNodeCycle = validateLocationHierarchy([
      makeReceivingNode('loc-a', 'loc-b', WH_1, 'BAY-A'),
      makeReceivingNode('loc-b', 'loc-a', WH_1, 'BAY-B'),
    ]);
    assert.equal(twoNodeCycle.valid, false);
    if (!twoNodeCycle.valid) assert.equal(twoNodeCycle.code, LocationErrorCode.HierarchyCycle);

    const threeNodeCycle = validateLocationHierarchy([
      makeQuarantineNode('loc-1', 'loc-2', WH_1, 'Z1'),
      makeQuarantineNode('loc-2', 'loc-3', WH_1, 'Z2'),
      makeQuarantineNode('loc-3', 'loc-1', WH_1, 'Z3'),
    ]);
    assert.equal(threeNodeCycle.valid, false);
    if (!threeNodeCycle.valid) assert.equal(threeNodeCycle.code, LocationErrorCode.HierarchyCycle);
  });

  it('6. adapts P3.7.2-B CustodyPhysicalLocation variants cleanly without mutation', () => {
    const samples: Array<{ loc: CustodyPhysicalLocation; id: string; parent: string | null; expectedType: LocationType }> = [
      { loc: { kind: 'origin_warehouse', warehouse: { tenantId: TENANT_A, warehouseId: WH_1 } }, id: 'l-orig', parent: null, expectedType: LocationType.Warehouse },
      { loc: { kind: 'destination_warehouse', warehouse: { tenantId: TENANT_A, warehouseId: WH_2 } }, id: 'l-dest', parent: null, expectedType: LocationType.Warehouse },
      { loc: { kind: 'receiving_inspection', warehouse: { tenantId: TENANT_A, warehouseId: WH_1 }, bayCode: 'B1' }, id: 'l-ri', parent: 'l-orig', expectedType: LocationType.ReceivingInspection },
      { loc: { kind: 'quarantine', warehouse: { tenantId: TENANT_A, warehouseId: WH_1 }, zoneCode: 'Q1' }, id: 'l-q', parent: 'l-orig', expectedType: LocationType.Quarantine },
      { loc: { kind: 'in_transit', tenantId: TENANT_A, transitRefId: TRANSIT_1, manifestId: MANIFEST_1 }, id: 'l-tr', parent: null, expectedType: LocationType.InTransit },
      { loc: { kind: 'vehicle', tenantId: TENANT_A, vehicleRefId: VEHICLE_1, vehicleCode: 'VAN-01' }, id: 'l-v', parent: null, expectedType: LocationType.Vehicle },
    ];
    for (const s of samples) {
      const before = JSON.stringify(s.loc);
      const res = fromCustodyPhysicalLocation(
        s.loc,
        asLocationId(s.id),
        s.parent ? asLocationId(s.parent) : null,
      );
      assert.equal(res.valid, true);
      if (res.valid) assert.equal(res.value.locationType, s.expectedType);
      assert.equal(JSON.stringify(s.loc), before);
    }

    assert.ok(UNRESOLVED_LOCATION_POLICY_DECISIONS.includes('sub_warehouse_hierarchy_levels'));
    assert.ok(UNRESOLVED_LOCATION_POLICY_DECISIONS.includes('default_location_assignment'));
  });

  it('7. static purity guard: zero Date.now(), floats, DB, network, filesystem, or runtime state', () => {
    const raw = readFileSync('src/shared/locationContracts.ts', 'utf8');
    const code = raw
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/^\s*\/\/.*$/gm, '');
    const forbidden = [
      'Date.now(',
      'parseFloat',
      'Number(',
      'Math.round',
      'Math.floor',
      'StockLedgerService',
      'fetch(',
      'window.',
      'document.',
      'localStorage',
      'process.env',
      'node:fs',
      'drizzle',
      'prisma',
      'express',
    ];
    for (const token of forbidden) {
      assert.equal(code.includes(token), false, `Forbidden token "${token}" found in locationContracts.ts`);
    }
  });

  it('8. [OBS-AR-01] prevents semantic key collisions from delimiter placement or null literals', () => {
    // Distinct in_transit identities with shifted '|' delimiter must NOT collide
    const shiftedPipe = validateLocationHierarchy([
      {
        ...makeInTransitNode('loc-it-1'),
        transitRefId: asTransitRefId('a|b'),
        manifestId: asDispatchManifestId('c'),
      },
      {
        ...makeInTransitNode('loc-it-2'),
        transitRefId: asTransitRefId('a'),
        manifestId: asDispatchManifestId('b|c'),
      },
    ]);
    assert.equal(shiftedPipe.valid, true);
    if (shiftedPipe.valid) {
      assert.equal(shiftedPipe.value.semanticKeys.length, 2);
      assert.notEqual(shiftedPipe.value.semanticKeys[0], shiftedPipe.value.semanticKeys[1]);
    }

    // Distinct JSON-special characters (quotes, backslashes, commas) must NOT collide
    const specialChars = validateLocationHierarchy([
      {
        ...makeInTransitNode('loc-sc-1'),
        transitRefId: asTransitRefId('x","y'),
        manifestId: asDispatchManifestId('z'),
      },
      {
        ...makeInTransitNode('loc-sc-2'),
        transitRefId: asTransitRefId('x'),
        manifestId: asDispatchManifestId('y","z'),
      },
    ]);
    assert.equal(specialChars.valid, true);

    // Distinct tenantIds with shifted '|' against transitRefId must NOT collide
    const tenantPipe = validateLocationHierarchy([
      {
        ...makeInTransitNode('loc-tp-1', 't|a' as TenantId),
        transitRefId: asTransitRefId('b'),
        manifestId: asDispatchManifestId('m'),
      },
      {
        ...makeInTransitNode('loc-tp-2', 't' as TenantId),
        transitRefId: asTransitRefId('a|b'),
        manifestId: asDispatchManifestId('m'),
      },
    ]);
    assert.equal(tenantPipe.valid, true);

    // Literal '<NULL>' bayCode/zoneCode must NOT collide with actual null
    const nullVsLiteral = validateLocationHierarchy([
      makeWhNode('loc-wh-1', WH_1),
      makeReceivingNode('loc-ri-null', 'loc-wh-1', WH_1, null),
      makeReceivingNode('loc-ri-lit', 'loc-wh-1', WH_1, '<NULL>'),
      makeQuarantineNode('loc-q-null', 'loc-wh-1', WH_1, null),
      makeQuarantineNode('loc-q-lit', 'loc-wh-1', WH_1, '<NULL>'),
    ]);
    assert.equal(nullVsLiteral.valid, true);
    if (nullVsLiteral.valid) {
      assert.equal(nullVsLiteral.value.semanticKeys.length, 5);
    }

    // Identical delimiter-containing in_transit identities MUST still collide
    const identicalPipe = validateLocationHierarchy([
      {
        ...makeInTransitNode('loc-dup-1'),
        transitRefId: asTransitRefId('a|b'),
        manifestId: asDispatchManifestId('c'),
      },
      {
        ...makeInTransitNode('loc-dup-2'),
        transitRefId: asTransitRefId('a|b'),
        manifestId: asDispatchManifestId('c'),
      },
    ]);
    assert.equal(identicalPipe.valid, false);
    if (!identicalPipe.valid) {
      assert.equal(identicalPipe.code, LocationErrorCode.DuplicateSemanticIdentity);
    }

    // Empty and control-char delimiter-containing IDs remain rejected consistently
    const emptyTr = validateLocationNode({
      ...makeInTransitNode('loc-empty-tr'),
      transitRefId: asTransitRefId(''),
    });
    assert.equal(emptyTr.valid, false);
    if (!emptyTr.valid) assert.equal(emptyTr.code, LocationErrorCode.InvalidIdentity);

    const paddedPipe = validateLocationNode({
      ...makeInTransitNode('loc-pad-pipe'),
      transitRefId: asTransitRefId(' a|b'),
    });
    assert.equal(paddedPipe.valid, false);
    if (!paddedPipe.valid) assert.equal(paddedPipe.code, LocationErrorCode.InvalidIdentity);
  });
});
