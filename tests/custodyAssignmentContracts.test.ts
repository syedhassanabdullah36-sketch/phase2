import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';

import {
  asCustodianRefId,
  asCustodyAssignmentId,
  asDispatchManifestId,
  asDriverAssignmentRefId,
  asLocationId,
  asTransitRefId,
  asVehicleRefId,
  asWarehouseId,
  buildCustodyIdentityKey,
  CustodyAssignmentErrorCode,
  CustodyStage,
  deriveAllowedLocationTypesForCustodyStage,
  LocationType,
  SUPPORTED_CUSTODIAN_CATEGORIES,
  UNRESOLVED_CUSTODY_ASSIGNMENT_POLICY_DECISIONS,
  validateCustodyAssignment,
  validateCustodyAssignmentContext,
  validateCustodyDriverAssignmentBinding,
  validateCustodyIdentityRecord,
  type ActorId,
  type TenantId,
} from '../src/shared/index.ts';

const TENANT_A = 'tenant-a' as TenantId;
const TENANT_B = 'tenant-b' as TenantId;
const WH_1 = asWarehouseId('wh-lhr-01');
const WH_2 = asWarehouseId('wh-khi-01');
const ACTOR_1 = 'actor-01' as ActorId;
const ACTOR_2 = 'actor-02' as ActorId;
const ACTOR_3 = 'actor-03' as ActorId;
const VEH_1 = asVehicleRefId('veh-01');
const VEH_2 = asVehicleRefId('veh-02');
const MAN_1 = asDispatchManifestId('man-01');
const TR_1 = asTransitRefId('tr-01');
const DRV_REF_1 = asDriverAssignmentRefId('drv-assign-01');
const DRV_REF_2 = asDriverAssignmentRefId('drv-assign-02');

const LOC_NON_CLAIMS = {
  isPersisted: false,
  isWarehouseRegistryRecord: false,
  grantsAccess: false,
  establishesCustody: false,
  establishesStockAvailability: false,
} as const;

const ASSIGN_NON_CLAIMS = {
  isPersisted: false,
  grantsAccess: false,
  establishesPhysicalCustody: false,
  establishesStockAvailability: false,
  authorizesPosting: false,
} as const;

function makeLocations(tenantId: TenantId = TENANT_A) {
  return [
    {
      locationId: asLocationId('loc-wh-1'),
      locationType: LocationType.Warehouse,
      tenantId,
      parentLocationId: null,
      warehouse: { tenantId, warehouseId: WH_1 },
      ...LOC_NON_CLAIMS,
    },
    {
      locationId: asLocationId('loc-ri-1'),
      locationType: LocationType.ReceivingInspection,
      tenantId,
      parentLocationId: asLocationId('loc-wh-1'),
      warehouse: { tenantId, warehouseId: WH_1 },
      bayCode: 'BAY-01',
      ...LOC_NON_CLAIMS,
    },
    {
      locationId: asLocationId('loc-q-1'),
      locationType: LocationType.Quarantine,
      tenantId,
      parentLocationId: asLocationId('loc-wh-1'),
      warehouse: { tenantId, warehouseId: WH_1 },
      zoneCode: 'ZONE-Q1',
      ...LOC_NON_CLAIMS,
    },
    {
      locationId: asLocationId('loc-tr-1'),
      locationType: LocationType.InTransit,
      tenantId,
      parentLocationId: null,
      transitRefId: TR_1,
      manifestId: MAN_1,
      ...LOC_NON_CLAIMS,
    },
    {
      locationId: asLocationId('loc-veh-1'),
      locationType: LocationType.Vehicle,
      tenantId,
      parentLocationId: null,
      vehicleRefId: VEH_1,
      vehicleCode: 'VAN-01',
      ...LOC_NON_CLAIMS,
    },
    {
      locationId: asLocationId('loc-leg-1'),
      locationType: LocationType.LegacyUnassigned,
      tenantId,
      parentLocationId: null,
      scope: 'legacy_unassigned' as const,
      ...LOC_NON_CLAIMS,
    },
  ];
}

function makeHumanCustodian(
  custodianRefId = 'cust-h1',
  actorId: ActorId = ACTOR_1,
  displayName = 'Amina Khan',
  tenantId: TenantId = TENANT_A,
) {
  return {
    kind: 'human_actor' as const,
    tenantId,
    custodianRefId: asCustodianRefId(custodianRefId),
    actorId,
    displayName,
  };
}

function makeDriverCustodian(
  custodianRefId = 'cust-d1',
  actorId: ActorId = ACTOR_2,
  driverAssignmentRef: string = DRV_REF_1,
  displayName = 'Bilal Tariq',
  tenantId: TenantId = TENANT_A,
) {
  return {
    kind: 'assigned_driver' as const,
    tenantId,
    custodianRefId: asCustodianRefId(custodianRefId),
    actorId,
    displayName,
    driverAssignmentRef,
  };
}

function makeOperationalCustodian(
  custodianRefId = 'cust-o1',
  actorId: ActorId = ACTOR_3,
  authorityRef = 'auth-ops-01',
  displayName = 'Sara Malik',
  tenantId: TenantId = TENANT_A,
) {
  return {
    kind: 'authorized_operational_custodian' as const,
    tenantId,
    custodianRefId: asCustodianRefId(custodianRefId),
    actorId,
    displayName,
    authorityRef,
  };
}

function makeVehicleRef(
  vehicleRefId = VEH_1,
  vehicleCode = 'VAN-01',
  tenantId: TenantId = TENANT_A,
) {
  return { tenantId, vehicleRefId, vehicleCode };
}

function makeDriverBinding(
  assignmentRefId = DRV_REF_1,
  driverActorId: ActorId = ACTOR_2,
  vehicleRefId = VEH_1,
  assignmentStatus: 'assigned' | 'pending' | 'expired' | 'revoked' | 'unknown' = 'assigned',
  tenantId: TenantId = TENANT_A,
) {
  return {
    assignmentRefId,
    tenantId,
    driverActorId,
    vehicleRefId,
    assignmentStatus,
    validFrom: '2026-12-21T08:00:00Z',
    validUntil: '2026-12-21T20:00:00Z',
  };
}

function makeAssignment(overrides: Record<string, unknown> = {}) {
  return {
    assignmentId: asCustodyAssignmentId('ca-1'),
    tenantId: TENANT_A,
    locationId: asLocationId('loc-wh-1'),
    warehouse: { tenantId: TENANT_A, warehouseId: WH_1 },
    custodian: makeHumanCustodian(),
    vehicleRef: null,
    driverAssignment: null,
    custodyStage: CustodyStage.StagedAtOrigin,
    priorAssignmentId: null,
    ...ASSIGN_NON_CLAIMS,
    ...overrides,
  };
}

describe('P3.7.3-B custodyAssignmentContracts', () => {
  it('1. validates full cross-domain assignment context deterministically with deep freeze and zero mutation', () => {
    const locations = makeLocations();
    const assignments = [
      makeAssignment({
        assignmentId: asCustodyAssignmentId('ca-wh'),
        locationId: asLocationId('loc-wh-1'),
        warehouse: { tenantId: TENANT_A, warehouseId: WH_1 },
        custodian: makeHumanCustodian(),
        custodyStage: CustodyStage.StagedAtOrigin,
      }),
      makeAssignment({
        assignmentId: asCustodyAssignmentId('ca-ri'),
        locationId: asLocationId('loc-ri-1'),
        warehouse: { tenantId: TENANT_A, warehouseId: WH_1 },
        custodian: makeOperationalCustodian(),
        custodyStage: CustodyStage.InInspection,
      }),
      makeAssignment({
        assignmentId: asCustodyAssignmentId('ca-q'),
        locationId: asLocationId('loc-q-1'),
        warehouse: { tenantId: TENANT_A, warehouseId: WH_1 },
        custodian: makeOperationalCustodian(),
        custodyStage: CustodyStage.InQuarantine,
      }),
      makeAssignment({
        assignmentId: asCustodyAssignmentId('ca-tr'),
        locationId: asLocationId('loc-tr-1'),
        warehouse: null,
        custodian: makeDriverCustodian(),
        custodyStage: CustodyStage.InCarrierCustody,
      }),
      makeAssignment({
        assignmentId: asCustodyAssignmentId('ca-veh'),
        locationId: asLocationId('loc-veh-1'),
        warehouse: null,
        custodian: makeDriverCustodian(),
        vehicleRef: makeVehicleRef(),
        driverAssignment: makeDriverBinding(),
        custodyStage: CustodyStage.InVehicleCustody,
      }),
    ];
    const callerSnapshot = JSON.stringify({ assignments, locations });

    const r1 = validateCustodyAssignmentContext(assignments, locations, TENANT_A);
    const r2 = validateCustodyAssignmentContext(
      [...assignments].reverse(),
      [...locations].reverse(),
      TENANT_A,
    );

    assert.equal(r1.valid, true);
    assert.equal(r2.valid, true);
    if (!r1.valid || !r2.valid) return;

    assert.deepEqual(r1.value, r2.value);
    assert.equal(r1.value.assignments.length, 5);
    assert.equal(r1.value.identityRecords.length, 3);
    assert.equal(r1.value.isPersisted, false);
    assert.equal(r1.value.grantsAccess, false);
    assert.equal(r1.value.establishesPhysicalCustody, false);
    assert.equal(r1.value.establishesStockAvailability, false);
    assert.equal(r1.value.authorizesPosting, false);
    assert.equal(Object.isFrozen(r1.value), true);
    assert.equal(Object.isFrozen(r1.value.assignments), true);
    assert.equal(Object.isFrozen(r1.value.assignments[0]), true);
    assert.equal(Object.isFrozen(r1.value.identityRecords), true);
    assert.equal(Object.isFrozen(r1.value.semanticKeys), true);
    assert.equal(JSON.stringify({ assignments, locations }), callerSnapshot);
  });

  it('2. represents only repo-evidenced custodian categories and rejects vehicles, invented roles, and non-claim violations', () => {
    assert.deepEqual(SUPPORTED_CUSTODIAN_CATEGORIES, [
      'human_actor',
      'assigned_driver',
      'authorized_operational_custodian',
    ]);

    const vehicleAsCustodian = validateCustodyIdentityRecord({
      kind: 'vehicle',
      tenantId: TENANT_A,
      vehicleRefId: VEH_1,
      vehicleCode: 'VAN-01',
    });
    assert.equal(vehicleAsCustodian.valid, false);
    if (!vehicleAsCustodian.valid) {
      assert.equal(vehicleAsCustodian.code, CustodyAssignmentErrorCode.VehicleIdentityConfusion);
    }

    const inventedRole = validateCustodyIdentityRecord({
      kind: 'depot_manager',
      tenantId: TENANT_A,
      custodianRefId: 'c-bad',
      actorId: ACTOR_1,
      displayName: 'Invented',
    });
    assert.equal(inventedRole.valid, false);
    if (!inventedRole.valid) {
      assert.equal(inventedRole.code, CustodyAssignmentErrorCode.InvalidCustodian);
    }

    const badVehicleId = validateCustodyAssignment(
      makeAssignment({
        locationId: asLocationId('loc-veh-1'),
        warehouse: null,
        custodian: makeHumanCustodian('veh-01', ACTOR_1),
        vehicleRef: makeVehicleRef(VEH_1, 'VAN-01'),
        custodyStage: CustodyStage.InVehicleCustody,
      }),
    );
    assert.equal(badVehicleId.valid, false);
    if (!badVehicleId.valid) {
      assert.equal(badVehicleId.code, CustodyAssignmentErrorCode.VehicleIdentityConfusion);
    }

    const unknownField = validateCustodyAssignment(makeAssignment({ roleName: 'supervisor' }));
    assert.equal(unknownField.valid, false);
    if (!unknownField.valid) {
      assert.equal(unknownField.code, CustodyAssignmentErrorCode.UnknownField);
    }

    for (const flag of [
      'isPersisted',
      'grantsAccess',
      'establishesPhysicalCustody',
      'establishesStockAvailability',
      'authorizesPosting',
    ] as const) {
      const claim = validateCustodyAssignment(makeAssignment({ [flag]: true }));
      assert.equal(claim.valid, false);
      if (!claim.valid) {
        assert.equal(claim.code, CustodyAssignmentErrorCode.AuthorityViolation);
      }
    }
  });

  it('3. reuses P3.7.2-B CUSTODY_TRANSITION_MATRIX for stage-location compatibility and rejects invalid combinations', () => {
    assert.deepEqual(deriveAllowedLocationTypesForCustodyStage(CustodyStage.StagedAtOrigin), [
      LocationType.Warehouse,
    ]);
    assert.deepEqual(deriveAllowedLocationTypesForCustodyStage(CustodyStage.InInspection), [
      LocationType.ReceivingInspection,
    ]);
    assert.deepEqual(deriveAllowedLocationTypesForCustodyStage(CustodyStage.InQuarantine), [
      LocationType.Quarantine,
    ]);
    assert.deepEqual(deriveAllowedLocationTypesForCustodyStage(CustodyStage.InCarrierCustody), [
      LocationType.InTransit,
    ]);
    assert.deepEqual(deriveAllowedLocationTypesForCustodyStage(CustodyStage.InVehicleCustody), [
      LocationType.Vehicle,
    ]);

    const locations = makeLocations();

    // Quarantine stage on warehouse node -> UnsupportedCombination
    const badStage = validateCustodyAssignmentContext(
      [
        makeAssignment({
          locationId: asLocationId('loc-wh-1'),
          warehouse: { tenantId: TENANT_A, warehouseId: WH_1 },
          custodyStage: CustodyStage.InQuarantine,
        }),
      ],
      locations,
      TENANT_A,
    );
    assert.equal(badStage.valid, false);
    if (!badStage.valid) {
      assert.equal(badStage.code, CustodyAssignmentErrorCode.UnsupportedCombination);
    }

    // Legacy unassigned rejects any custody assignment
    const legacyAssign = validateCustodyAssignmentContext(
      [
        makeAssignment({
          locationId: asLocationId('loc-leg-1'),
          warehouse: null,
          custodyStage: null,
        }),
      ],
      locations,
      TENANT_A,
    );
    assert.equal(legacyAssign.valid, false);
    if (!legacyAssign.valid) {
      assert.equal(legacyAssign.code, CustodyAssignmentErrorCode.LegacyIsolationViolation);
    }

    // Missing location reference
    const missingLoc = validateCustodyAssignmentContext(
      [makeAssignment({ locationId: asLocationId('loc-missing') })],
      locations,
      TENANT_A,
    );
    assert.equal(missingLoc.valid, false);
    if (!missingLoc.valid) {
      assert.equal(missingLoc.code, CustodyAssignmentErrorCode.MissingLocationReference);
    }

    // Driver binding attached to human_actor -> UnsupportedCombination
    const driverOnHuman = validateCustodyAssignment(
      makeAssignment({
        locationId: asLocationId('loc-veh-1'),
        warehouse: null,
        custodian: makeHumanCustodian(),
        vehicleRef: makeVehicleRef(),
        driverAssignment: makeDriverBinding(),
        custodyStage: CustodyStage.InVehicleCustody,
      }),
    );
    assert.equal(driverOnHuman.valid, false);
    if (!driverOnHuman.valid) {
      assert.equal(driverOnHuman.code, CustodyAssignmentErrorCode.UnsupportedCombination);
    }
  });

  it('4. enforces driver/vehicle consistency, tenant isolation, and warehouse alignment', () => {
    const locations = makeLocations();

    for (const badStatus of ['pending', 'expired', 'revoked', 'unknown'] as const) {
      const res = validateCustodyDriverAssignmentBinding(
        makeDriverBinding(DRV_REF_1, ACTOR_2, VEH_1, badStatus),
        TENANT_A,
      );
      assert.equal(res.valid, false);
      if (!res.valid) {
        assert.equal(res.code, CustodyAssignmentErrorCode.DriverAssignmentConflict);
      }
    }

    // Inverted validity window
    const inverted = validateCustodyDriverAssignmentBinding(
      {
        ...makeDriverBinding(),
        validFrom: '2026-12-22T08:00:00Z',
        validUntil: '2026-12-21T08:00:00Z',
      },
      TENANT_A,
    );
    assert.equal(inverted.valid, false);
    if (!inverted.valid) {
      assert.equal(inverted.code, CustodyAssignmentErrorCode.ValidationError);
    }

    // Mismatched vehicleRefId in driverAssignment vs vehicleRef
    const vehMismatch = validateCustodyAssignment(
      makeAssignment({
        locationId: asLocationId('loc-veh-1'),
        warehouse: null,
        custodian: makeDriverCustodian(),
        vehicleRef: makeVehicleRef(VEH_1, 'VAN-01'),
        driverAssignment: makeDriverBinding(DRV_REF_1, ACTOR_2, VEH_2),
        custodyStage: CustodyStage.InVehicleCustody,
      }),
    );
    assert.equal(vehMismatch.valid, false);
    if (!vehMismatch.valid) {
      assert.equal(vehMismatch.code, CustodyAssignmentErrorCode.DriverAssignmentConflict);
    }

    // Cross-tenant assignment against tenant-a location
    const crossTenant = validateCustodyAssignmentContext(
      [
        makeAssignment({
          tenantId: TENANT_B,
          warehouse: { tenantId: TENANT_B, warehouseId: WH_1 },
          custodian: makeHumanCustodian('cust-b1', ACTOR_1, 'Tenant B User', TENANT_B),
        }),
      ],
      locations,
    );
    assert.equal(crossTenant.valid, false);
    if (!crossTenant.valid) {
      assert.equal(crossTenant.code, CustodyAssignmentErrorCode.TenantMismatch);
    }

    // Wrong warehouse for warehouse-scoped location
    const whMismatch = validateCustodyAssignmentContext(
      [
        makeAssignment({
          locationId: asLocationId('loc-ri-1'),
          warehouse: { tenantId: TENANT_A, warehouseId: WH_2 },
          custodyStage: CustodyStage.InInspection,
        }),
      ],
      locations,
      TENANT_A,
    );
    assert.equal(whMismatch.valid, false);
    if (!whMismatch.valid) {
      assert.equal(whMismatch.code, CustodyAssignmentErrorCode.WarehouseMismatch);
    }

    // Non-warehouse location carrying warehouse attribution
    const unexpectedWh = validateCustodyAssignmentContext(
      [
        makeAssignment({
          locationId: asLocationId('loc-tr-1'),
          warehouse: { tenantId: TENANT_A, warehouseId: WH_1 },
          custodyStage: CustodyStage.InCarrierCustody,
        }),
      ],
      locations,
      TENANT_A,
    );
    assert.equal(unexpectedWh.valid, false);
    if (!unexpectedWh.valid) {
      assert.equal(unexpectedWh.code, CustodyAssignmentErrorCode.WarehouseMismatch);
    }
  });

  it('5. detects duplicates, identity conflicts, active vehicle conflicts, forks, missing refs, and cycles', () => {
    const locations = makeLocations();

    // Duplicate assignmentId
    const dupId = validateCustodyAssignmentContext(
      [
        makeAssignment({ assignmentId: asCustodyAssignmentId('dup') }),
        makeAssignment({
          assignmentId: asCustodyAssignmentId('dup'),
          locationId: asLocationId('loc-ri-1'),
          custodyStage: CustodyStage.InInspection,
        }),
      ],
      locations,
      TENANT_A,
    );
    assert.equal(dupId.valid, false);
    if (!dupId.valid) assert.equal(dupId.code, CustodyAssignmentErrorCode.DuplicateAssignmentId);

    // Duplicate exact semantic assignment
    const dupSem = validateCustodyAssignmentContext(
      [
        makeAssignment({ assignmentId: asCustodyAssignmentId('a1') }),
        makeAssignment({ assignmentId: asCustodyAssignmentId('a2') }),
      ],
      locations,
      TENANT_A,
    );
    assert.equal(dupSem.valid, false);
    if (!dupSem.valid) assert.equal(dupSem.code, CustodyAssignmentErrorCode.DuplicateAssignment);

    // Contradictory identity details for same custodianRefId
    const idConflict = validateCustodyAssignmentContext(
      [
        makeAssignment({
          assignmentId: asCustodyAssignmentId('a1'),
          custodian: makeHumanCustodian('cust-h1', ACTOR_1, 'Amina Khan'),
        }),
        makeAssignment({
          assignmentId: asCustodyAssignmentId('a2'),
          locationId: asLocationId('loc-ri-1'),
          custodyStage: CustodyStage.InInspection,
          custodian: makeHumanCustodian('cust-h1', ACTOR_2, 'Amina Khan'),
        }),
      ],
      locations,
      TENANT_A,
    );
    assert.equal(idConflict.valid, false);
    if (!idConflict.valid) assert.equal(idConflict.code, CustodyAssignmentErrorCode.IdentityConflict);

    // Two distinct active drivers assigned to the same vehicle at same location
    const vehConflict = validateCustodyAssignmentContext(
      [
        makeAssignment({
          assignmentId: asCustodyAssignmentId('v1'),
          locationId: asLocationId('loc-veh-1'),
          warehouse: null,
          custodian: makeDriverCustodian('cust-d1', ACTOR_2, DRV_REF_1),
          vehicleRef: makeVehicleRef(),
          driverAssignment: makeDriverBinding(DRV_REF_1, ACTOR_2, VEH_1),
          custodyStage: CustodyStage.InVehicleCustody,
        }),
        makeAssignment({
          assignmentId: asCustodyAssignmentId('v2'),
          locationId: asLocationId('loc-veh-1'),
          warehouse: null,
          custodian: makeDriverCustodian('cust-d2', ACTOR_3, DRV_REF_2, 'Zainab Ali'),
          vehicleRef: makeVehicleRef(),
          driverAssignment: makeDriverBinding(DRV_REF_2, ACTOR_3, VEH_1),
          custodyStage: CustodyStage.InVehicleCustody,
        }),
      ],
      locations,
      TENANT_A,
    );
    assert.equal(vehConflict.valid, false);
    if (!vehConflict.valid) {
      assert.equal(vehConflict.code, CustodyAssignmentErrorCode.AssignmentConflict);
    }

    // Valid linear reassignment chain (v1 superseded by v2)
    const linearChain = validateCustodyAssignmentContext(
      [
        makeAssignment({
          assignmentId: asCustodyAssignmentId('v1'),
          locationId: asLocationId('loc-veh-1'),
          warehouse: null,
          custodian: makeDriverCustodian('cust-d1', ACTOR_2, DRV_REF_1),
          vehicleRef: makeVehicleRef(),
          driverAssignment: makeDriverBinding(DRV_REF_1, ACTOR_2, VEH_1),
          custodyStage: CustodyStage.InVehicleCustody,
          priorAssignmentId: null,
        }),
        makeAssignment({
          assignmentId: asCustodyAssignmentId('v2'),
          locationId: asLocationId('loc-veh-1'),
          warehouse: null,
          custodian: makeDriverCustodian('cust-d2', ACTOR_3, DRV_REF_2, 'Zainab Ali'),
          vehicleRef: makeVehicleRef(),
          driverAssignment: makeDriverBinding(DRV_REF_2, ACTOR_3, VEH_1),
          custodyStage: CustodyStage.InVehicleCustody,
          priorAssignmentId: asCustodyAssignmentId('v1'),
        }),
      ],
      locations,
      TENANT_A,
    );
    assert.equal(linearChain.valid, true);
    if (linearChain.valid) {
      assert.deepEqual(linearChain.value.activeAssignmentIds, [asCustodyAssignmentId('v2')]);
    }

    // Branching fork (v2 and v3 both supersede v1)
    const fork = validateCustodyAssignmentContext(
      [
        makeAssignment({
          assignmentId: asCustodyAssignmentId('v1'),
          locationId: asLocationId('loc-wh-1'),
          custodian: makeHumanCustodian('c1', ACTOR_1),
          custodyStage: CustodyStage.StagedAtOrigin,
        }),
        makeAssignment({
          assignmentId: asCustodyAssignmentId('v2'),
          locationId: asLocationId('loc-ri-1'),
          custodian: makeHumanCustodian('c1', ACTOR_1),
          custodyStage: CustodyStage.InInspection,
          priorAssignmentId: asCustodyAssignmentId('v1'),
        }),
        makeAssignment({
          assignmentId: asCustodyAssignmentId('v3'),
          locationId: asLocationId('loc-q-1'),
          custodian: makeHumanCustodian('c1', ACTOR_1),
          custodyStage: CustodyStage.InQuarantine,
          priorAssignmentId: asCustodyAssignmentId('v1'),
        }),
      ],
      locations,
      TENANT_A,
    );
    assert.equal(fork.valid, false);
    if (!fork.valid) assert.equal(fork.code, CustodyAssignmentErrorCode.AssignmentConflict);

    // Missing priorAssignmentId reference
    const missingPrior = validateCustodyAssignmentContext(
      [makeAssignment({ priorAssignmentId: asCustodyAssignmentId('ca-missing') })],
      locations,
      TENANT_A,
    );
    assert.equal(missingPrior.valid, false);
    if (!missingPrior.valid) {
      assert.equal(missingPrior.code, CustodyAssignmentErrorCode.MissingAssignmentReference);
    }

    // Self-loop & 2-node cycle
    const selfLoop = validateCustodyAssignment(
      makeAssignment({
        assignmentId: asCustodyAssignmentId('loop'),
        priorAssignmentId: asCustodyAssignmentId('loop'),
      }),
    );
    assert.equal(selfLoop.valid, false);
    if (!selfLoop.valid) assert.equal(selfLoop.code, CustodyAssignmentErrorCode.AssignmentCycle);

    const twoCycle = validateCustodyAssignmentContext(
      [
        makeAssignment({
          assignmentId: asCustodyAssignmentId('c1'),
          priorAssignmentId: asCustodyAssignmentId('c2'),
        }),
        makeAssignment({
          assignmentId: asCustodyAssignmentId('c2'),
          locationId: asLocationId('loc-ri-1'),
          custodyStage: CustodyStage.InInspection,
          priorAssignmentId: asCustodyAssignmentId('c1'),
        }),
      ],
      locations,
      TENANT_A,
    );
    assert.equal(twoCycle.valid, false);
    if (!twoCycle.valid) assert.equal(twoCycle.code, CustodyAssignmentErrorCode.AssignmentCycle);
  });

  it('6. uses collision-safe identity keys for delimiter/special-char/surrogate IDs and rejects malformed inputs', () => {
    const k1 = buildCustodyIdentityKey(
      makeHumanCustodian('b', ACTOR_1, 'One', 't|a' as TenantId),
    );
    const k2 = buildCustodyIdentityKey(
      makeHumanCustodian('a|b', ACTOR_1, 'Two', 't' as TenantId),
    );
    const k3 = buildCustodyIdentityKey(
      makeHumanCustodian('a","b', ACTOR_1, 'Three', 't' as TenantId),
    );
    assert.equal(new Set([k1, k2, k3]).size, 3);

    // Malformed payloads fail closed
    assert.equal(validateCustodyAssignment(null).valid, false);
    assert.equal(validateCustodyAssignmentContext('bad', makeLocations()).valid, false);
    assert.equal(validateCustodyAssignment(makeAssignment({ assignmentId: '  pad' })).valid, false);
    assert.equal(
      validateCustodyAssignment(makeAssignment({ assignmentId: 'bad\u0000id' })).valid,
      false,
    );
    assert.equal(
      validateCustodyAssignment(makeAssignment({ locationId: '' })).valid,
      false,
    );

    // Unresolved policies recorded without defaults
    assert.ok(
      UNRESOLVED_CUSTODY_ASSIGNMENT_POLICY_DECISIONS.includes(
        'custodian_role_location_authorization_matrix',
      ),
    );
    assert.ok(
      UNRESOLVED_CUSTODY_ASSIGNMENT_POLICY_DECISIONS.includes('driver_assignment_validity_rules'),
    );
  });

  it('7. static purity guard: zero Date.now(), floats, DB, network, filesystem, or runtime state', () => {
    const raw = readFileSync('src/shared/custodyAssignmentContracts.ts', 'utf8');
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
      assert.equal(
        code.includes(token),
        false,
        `Forbidden token "${token}" found in custodyAssignmentContracts.ts`,
      );
    }
  });
});
