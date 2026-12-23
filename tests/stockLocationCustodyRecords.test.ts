import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';

import {
  asBatchId,
  asCustodianRefId,
  asCustodyAssignmentId,
  asCustodyChainId,
  asCustodyEvidenceId,
  asCustodyRecordId,
  asDispatchManifestId,
  asDriverAssignmentRefId,
  asLocationId,
  asProductId,
  asStockLocationCustodyRecordId,
  asTransferAllocationId,
  asTransferId,
  asTransferLineId,
  asTransitRefId,
  asUnitId,
  asVehicleRefId,
  asWarehouseId,
  buildStockLocationPositionKey,
  CustodyStage,
  LocationType,
  MAX_INVENTORY_SCALED_QUANTITY,
  StockLocationCustodyErrorCode,
  toInventoryPositionIdentity,
  UNRESOLVED_STOCK_LOCATION_CUSTODY_POLICY_DECISIONS,
  validateStockLocationCustodyContext,
  validateStockLocationCustodyRecord,
  validateStockPositionRef,
  type ActorId,
  type TenantId,
} from '../src/shared/index.ts';

const TENANT_A = 'tenant-a' as TenantId;
const TENANT_B = 'tenant-b' as TenantId;
const WH_1 = asWarehouseId('wh-lhr-01');
const WH_2 = asWarehouseId('wh-khi-01');
const PROD_1 = asProductId('prod-01');
const PROD_2 = asProductId('prod-02');
const UNIT_1 = asUnitId('unit-ea');
const BATCH_1 = asBatchId('batch-01');
const ACTOR_1 = 'actor-01' as ActorId;
const ACTOR_2 = 'actor-02' as ActorId;
const ACTOR_3 = 'actor-03' as ActorId;
const VEH_1 = asVehicleRefId('veh-01');
const VEH_2 = asVehicleRefId('veh-02');
const MAN_1 = asDispatchManifestId('man-01');
const MAN_2 = asDispatchManifestId('man-02');
const TR_1 = asTransitRefId('tr-01');
const DRV_REF_1 = asDriverAssignmentRefId('drv-assign-01');
const TRANSFER_1 = asTransferId('txf-01');
const LINE_1 = asTransferLineId('line-01');
const ALLOC_1 = asTransferAllocationId('alloc-01');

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

const REC_NON_CLAIMS = {
  isPersisted: false,
  isInventoryPosted: false,
  isCryptographicallyImmutable: false,
  grantsAccess: false,
  establishesPhysicalHandover: false,
  establishesSellableAvailability: false,
} as const;

function makeLocations(tenantId: TenantId = TENANT_A, suffix = '') {
  return [
    {
      locationId: asLocationId(`loc-wh-1${suffix}`),
      locationType: LocationType.Warehouse,
      tenantId,
      parentLocationId: null,
      warehouse: { tenantId, warehouseId: WH_1 },
      ...LOC_NON_CLAIMS,
    },
    {
      locationId: asLocationId(`loc-ri-1${suffix}`),
      locationType: LocationType.ReceivingInspection,
      tenantId,
      parentLocationId: asLocationId(`loc-wh-1${suffix}`),
      warehouse: { tenantId, warehouseId: WH_1 },
      bayCode: 'BAY-01',
      ...LOC_NON_CLAIMS,
    },
    {
      locationId: asLocationId(`loc-q-1${suffix}`),
      locationType: LocationType.Quarantine,
      tenantId,
      parentLocationId: asLocationId(`loc-wh-1${suffix}`),
      warehouse: { tenantId, warehouseId: WH_1 },
      zoneCode: 'ZONE-Q1',
      ...LOC_NON_CLAIMS,
    },
    {
      locationId: asLocationId(`loc-tr-1${suffix}`),
      locationType: LocationType.InTransit,
      tenantId,
      parentLocationId: null,
      transitRefId: TR_1,
      manifestId: MAN_1,
      ...LOC_NON_CLAIMS,
    },
    {
      locationId: asLocationId(`loc-veh-1${suffix}`),
      locationType: LocationType.Vehicle,
      tenantId,
      parentLocationId: null,
      vehicleRefId: VEH_1,
      vehicleCode: 'VAN-01',
      ...LOC_NON_CLAIMS,
    },
    {
      locationId: asLocationId(`loc-leg-1${suffix}`),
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

function makeOpsCustodian(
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

function makeDriverBinding(tenantId: TenantId = TENANT_A) {
  return {
    assignmentRefId: DRV_REF_1,
    tenantId,
    driverActorId: ACTOR_2,
    vehicleRefId: VEH_1,
    assignmentStatus: 'assigned' as const,
    validFrom: '2026-12-21T08:00:00Z',
    validUntil: '2026-12-21T20:00:00Z',
  };
}

function makeAssignments(tenantId: TenantId = TENANT_A) {
  return [
    {
      assignmentId: asCustodyAssignmentId('ca-wh'),
      tenantId,
      locationId: asLocationId('loc-wh-1'),
      warehouse: { tenantId, warehouseId: WH_1 },
      custodian: makeHumanCustodian('cust-h1', ACTOR_1, 'Amina Khan', tenantId),
      vehicleRef: null,
      driverAssignment: null,
      custodyStage: CustodyStage.StagedAtOrigin,
      priorAssignmentId: null,
      ...ASSIGN_NON_CLAIMS,
    },
    {
      assignmentId: asCustodyAssignmentId('ca-ri'),
      tenantId,
      locationId: asLocationId('loc-ri-1'),
      warehouse: { tenantId, warehouseId: WH_1 },
      custodian: makeOpsCustodian('cust-o1', ACTOR_3, 'auth-ops-01', 'Sara Malik', tenantId),
      vehicleRef: null,
      driverAssignment: null,
      custodyStage: CustodyStage.InInspection,
      priorAssignmentId: null,
      ...ASSIGN_NON_CLAIMS,
    },
    {
      assignmentId: asCustodyAssignmentId('ca-q'),
      tenantId,
      locationId: asLocationId('loc-q-1'),
      warehouse: { tenantId, warehouseId: WH_1 },
      custodian: makeOpsCustodian('cust-o1', ACTOR_3, 'auth-ops-01', 'Sara Malik', tenantId),
      vehicleRef: null,
      driverAssignment: null,
      custodyStage: CustodyStage.InQuarantine,
      priorAssignmentId: null,
      ...ASSIGN_NON_CLAIMS,
    },
    {
      assignmentId: asCustodyAssignmentId('ca-tr'),
      tenantId,
      locationId: asLocationId('loc-tr-1'),
      warehouse: null,
      custodian: makeDriverCustodian('cust-d1', ACTOR_2, DRV_REF_1, 'Bilal Tariq', tenantId),
      vehicleRef: null,
      driverAssignment: null,
      custodyStage: CustodyStage.InCarrierCustody,
      priorAssignmentId: null,
      ...ASSIGN_NON_CLAIMS,
    },
    {
      assignmentId: asCustodyAssignmentId('ca-veh'),
      tenantId,
      locationId: asLocationId('loc-veh-1'),
      warehouse: null,
      custodian: makeDriverCustodian('cust-d1', ACTOR_2, DRV_REF_1, 'Bilal Tariq', tenantId),
      vehicleRef: makeVehicleRef(VEH_1, 'VAN-01', tenantId),
      driverAssignment: makeDriverBinding(tenantId),
      custodyStage: CustodyStage.InVehicleCustody,
      priorAssignmentId: null,
      ...ASSIGN_NON_CLAIMS,
    },
  ];
}

function makeBatchPosition(tenantId: TenantId = TENANT_A, expiryDate: string | null = '2027-06-30') {
  return {
    trackingMode: 'batch_tracked' as const,
    tenantId,
    productId: PROD_1,
    baseUnitId: UNIT_1,
    batchId: BATCH_1,
    expiryDate,
  };
}

function makeNonBatchPosition(tenantId: TenantId = TENANT_A) {
  return {
    trackingMode: 'non_batch' as const,
    tenantId,
    productId: PROD_2,
    baseUnitId: UNIT_1,
    batchId: null,
    expiryDate: null,
  };
}

function makeEvidence(evidenceId = 'ev-1', evidenceType: 'staging_slip' | 'handover_receipt' = 'staging_slip') {
  return {
    evidenceId: asCustodyEvidenceId(evidenceId),
    evidenceType,
    referenceCode: 'REF-001',
    verifiedBy: ACTOR_1,
    verifiedAt: '2026-12-21T09:00:00Z',
  };
}

function makeRecord(overrides: Record<string, unknown> = {}) {
  return {
    recordId: asStockLocationCustodyRecordId('slcr-01'),
    tenantId: TENANT_A,
    locationId: asLocationId('loc-wh-1'),
    warehouseAttribution: {
      mode: 'attributed' as const,
      warehouseRef: { tenantId: TENANT_A, warehouseId: WH_1 },
    },
    position: makeBatchPosition(),
    quantity: '2500',
    recordedAt: '2026-12-21T10:00:00Z',
    recordedBy: ACTOR_1,
    custodyLink: {
      custodyAssignmentId: asCustodyAssignmentId('ca-wh'),
      custodyRecordId: asCustodyRecordId('cr-01'),
      custodyChainId: asCustodyChainId('chain-01'),
      custodyStage: CustodyStage.StagedAtOrigin,
      custodian: makeHumanCustodian(),
      vehicleRef: null,
      evidenceRefs: [makeEvidence('ev-2'), makeEvidence('ev-1')],
    },
    transferTrace: null,
    priorRecordId: null,
    ...REC_NON_CLAIMS,
    ...overrides,
  };
}

describe('P3.7.3-C stockLocationCustodyRecords', () => {
  it('1. validates full cross-domain context across all location types deterministically with deep freeze and exact BigInt aggregation', () => {
    const locations = makeLocations();
    const assignments = makeAssignments();
    const records = [
      makeRecord({ recordId: asStockLocationCustodyRecordId('r-wh-1'), quantity: '1500' }),
      makeRecord({
        recordId: asStockLocationCustodyRecordId('r-wh-2'),
        position: makeNonBatchPosition(),
        quantity: '3000',
        custodyLink: null,
      }),
      makeRecord({
        recordId: asStockLocationCustodyRecordId('r-ri'),
        locationId: asLocationId('loc-ri-1'),
        quantity: '500',
        custodyLink: {
          custodyAssignmentId: asCustodyAssignmentId('ca-ri'),
          custodyRecordId: null,
          custodyChainId: null,
          custodyStage: CustodyStage.InInspection,
          custodian: makeOpsCustodian(),
          vehicleRef: null,
          evidenceRefs: [],
        },
        transferTrace: {
          transferId: TRANSFER_1,
          manifestId: MAN_1,
          custodyPosition: {
            trackingMode: 'batch_tracked',
            transferLineId: LINE_1,
            allocationId: ALLOC_1,
            productId: PROD_1,
            baseUnitId: UNIT_1,
            batchId: BATCH_1,
            expiryDate: '2027-06-30',
          },
          dispositionBucket: 'received_pending_inspection',
        },
      }),
      makeRecord({
        recordId: asStockLocationCustodyRecordId('r-tr'),
        locationId: asLocationId('loc-tr-1'),
        warehouseAttribution: null,
        quantity: '750',
        custodyLink: {
          custodyAssignmentId: asCustodyAssignmentId('ca-tr'),
          custodyRecordId: asCustodyRecordId('cr-tr'),
          custodyChainId: asCustodyChainId('chain-tr'),
          custodyStage: CustodyStage.InCarrierCustody,
          custodian: makeDriverCustodian(),
          vehicleRef: null,
          evidenceRefs: [makeEvidence('ev-tr', 'handover_receipt')],
        },
        transferTrace: {
          transferId: TRANSFER_1,
          manifestId: MAN_1,
          custodyPosition: {
            trackingMode: 'batch_tracked',
            transferLineId: LINE_1,
            allocationId: ALLOC_1,
            productId: PROD_1,
            baseUnitId: UNIT_1,
            batchId: BATCH_1,
            expiryDate: '2027-06-30',
          },
          dispositionBucket: 'in_transit_unreceived',
        },
      }),
      makeRecord({
        recordId: asStockLocationCustodyRecordId('r-veh'),
        locationId: asLocationId('loc-veh-1'),
        warehouseAttribution: null,
        quantity: '250',
        custodyLink: {
          custodyAssignmentId: asCustodyAssignmentId('ca-veh'),
          custodyRecordId: null,
          custodyChainId: null,
          custodyStage: CustodyStage.InVehicleCustody,
          custodian: makeDriverCustodian(),
          vehicleRef: makeVehicleRef(),
          evidenceRefs: [],
        },
      }),
      makeRecord({
        recordId: asStockLocationCustodyRecordId('r-leg'),
        locationId: asLocationId('loc-leg-1'),
        warehouseAttribution: { mode: 'legacy_unassigned', warehouseRef: null },
        quantity: '100',
        custodyLink: null,
        transferTrace: null,
      }),
    ];
    const callerSnapshot = JSON.stringify({ records, locations, assignments });

    const r1 = validateStockLocationCustodyContext(records, locations, {
      expectedTenantId: TENANT_A,
      rawCustodyAssignments: assignments,
    });
    const r2 = validateStockLocationCustodyContext([...records].reverse(), [...locations].reverse(), {
      expectedTenantId: TENANT_A,
      rawCustodyAssignments: [...assignments].reverse(),
    });

    assert.equal(r1.valid, true);
    assert.equal(r2.valid, true);
    if (!r1.valid || !r2.valid) return;

    assert.deepEqual(r1.value, r2.value);
    assert.equal(r1.value.records.length, 6);
    assert.equal(r1.value.activeRecordIds.length, 6);
    assert.equal(r1.value.custodyAssignmentContext?.assignments.length, 5);

    // Non-claim flags strictly false
    for (const flag of Object.keys(REC_NON_CLAIMS) as (keyof typeof REC_NON_CLAIMS)[]) {
      assert.equal(r1.value[flag], false);
    }

    // Deep immutability & caller untouched
    assert.equal(Object.isFrozen(r1.value), true);
    assert.equal(Object.isFrozen(r1.value.records), true);
    assert.equal(Object.isFrozen(r1.value.records[0]), true);
    assert.equal(Object.isFrozen(r1.value.records[0].position), true);
    assert.equal(Object.isFrozen(r1.value.totalQuantityByPositionKey), true);
    assert.equal(JSON.stringify({ records, locations, assignments }), callerSnapshot);

    // Evidence sorted canonically
    const whRec = r1.value.records.find((x) => x.recordId === 'r-wh-1')!;
    assert.deepEqual(
      whRec.custodyLink?.evidenceRefs.map((e) => e.evidenceId),
      [asCustodyEvidenceId('ev-1'), asCustodyEvidenceId('ev-2')],
    );

    // Adapter to P3.6 InventoryPositionIdentity
    const invPosWh = toInventoryPositionIdentity(whRec);
    assert.equal(invPosWh.valid, true);
    if (invPosWh.valid && invPosWh.value) {
      assert.equal(invPosWh.value.warehouseId, WH_1);
      assert.equal(invPosWh.value.trackingMode, 'batch_tracked');
    }
    const legRec = r1.value.records.find((x) => x.recordId === 'r-leg')!;
    const invPosLeg = toInventoryPositionIdentity(legRec);
    assert.equal(invPosLeg.valid, true);
    if (invPosLeg.valid) assert.equal(invPosLeg.value, null);
  });

  it('2. rejects missing/malformed inputs, unknown fields, non-claim violations, half-populated custody pairs, and invalid calendar timestamps', () => {
    assert.equal(validateStockLocationCustodyRecord(null).valid, false);
    assert.equal(validateStockLocationCustodyContext('bad', makeLocations()).valid, false);
    assert.equal(validateStockPositionRef({ ...makeNonBatchPosition(), batchId: BATCH_1 }).valid, false);

    const unknown = validateStockLocationCustodyRecord(makeRecord({ extra: true }));
    assert.equal(unknown.valid, false);
    if (!unknown.valid) assert.equal(unknown.code, StockLocationCustodyErrorCode.UnknownField);

    for (const flag of Object.keys(REC_NON_CLAIMS) as (keyof typeof REC_NON_CLAIMS)[]) {
      const claim = validateStockLocationCustodyRecord(makeRecord({ [flag]: true }));
      assert.equal(claim.valid, false);
      if (!claim.valid) assert.equal(claim.code, StockLocationCustodyErrorCode.AuthorityViolation);
    }

    // Zero and negative quantity rejected
    for (const badQty of ['0', '-500', '1.5', 'abc', '99999999999999999999999']) {
      const r = validateStockLocationCustodyRecord(makeRecord({ quantity: badQty }));
      assert.equal(r.valid, false);
    }

    // Strict calendar validation rejects impossible dates & out-of-range offsets (fixes OBS-BR-01 pattern)
    for (const badTs of [
      '2026-02-31T08:00:00Z',
      '2026-02-29T08:00:00Z',
      '2026-13-01T08:00:00Z',
      '2026-12-21T24:00:00Z',
      '2026-12-21T08:00:00+25:00',
      '2026-12-21 08:00:00Z',
    ]) {
      const r = validateStockLocationCustodyRecord(makeRecord({ recordedAt: badTs }));
      assert.equal(r.valid, false, `Expected invalid timestamp "${badTs}" to be rejected`);
      if (!r.valid) assert.equal(r.code, StockLocationCustodyErrorCode.InvalidTimestamp);
    }
    assert.equal(
      validateStockLocationCustodyRecord(makeRecord({ recordedAt: '2024-02-29T08:00:00+05:30' }))
        .valid,
      true,
    );

    // Half-populated custodyRecordId / custodyChainId rejected
    const halfPair = validateStockLocationCustodyRecord(
      makeRecord({
        custodyLink: {
          custodyAssignmentId: asCustodyAssignmentId('ca-wh'),
          custodyRecordId: asCustodyRecordId('cr-01'),
          custodyChainId: null,
          custodyStage: CustodyStage.StagedAtOrigin,
          custodian: makeHumanCustodian(),
          vehicleRef: null,
          evidenceRefs: [],
        },
      }),
    );
    assert.equal(halfPair.valid, false);
    if (!halfPair.valid) assert.equal(halfPair.code, StockLocationCustodyErrorCode.InvalidCustodyLink);

    // Duplicate evidenceId rejected
    const dupEv = validateStockLocationCustodyRecord(
      makeRecord({
        custodyLink: {
          custodyAssignmentId: asCustodyAssignmentId('ca-wh'),
          custodyRecordId: asCustodyRecordId('cr-01'),
          custodyChainId: asCustodyChainId('chain-01'),
          custodyStage: CustodyStage.StagedAtOrigin,
          custodian: makeHumanCustodian(),
          vehicleRef: null,
          evidenceRefs: [makeEvidence('ev-dup'), makeEvidence('ev-dup')],
        },
      }),
    );
    assert.equal(dupEv.valid, false);
    if (!dupEv.valid) assert.equal(dupEv.code, StockLocationCustodyErrorCode.DuplicateEvidenceId);

    // Vehicle identity aliased as custodian actorId rejected
    const vehAsActor = validateStockLocationCustodyRecord(
      makeRecord({
        locationId: asLocationId('loc-veh-1'),
        warehouseAttribution: null,
        custodyLink: {
          custodyAssignmentId: asCustodyAssignmentId('ca-veh'),
          custodyRecordId: null,
          custodyChainId: null,
          custodyStage: CustodyStage.InVehicleCustody,
          custodian: makeHumanCustodian('safe-ref', VEH_1 as unknown as ActorId),
          vehicleRef: makeVehicleRef(VEH_1, 'VAN-01'),
          evidenceRefs: [],
        },
      }),
    );
    assert.equal(vehAsActor.valid, false);
    if (!vehAsActor.valid) {
      assert.equal(vehAsActor.code, StockLocationCustodyErrorCode.VehicleIdentityConfusion);
    }
  });

  it('3. enforces cross-tenant consistency (including OBS-BR-03 single-record locationNode mapping), warehouse alignment, and legacy isolation', () => {
    const locationsA = makeLocations(TENANT_A);
    const locationsB = makeLocations(TENANT_B, '-b');

    // Single-record cross-tenant locationNode returns TenantMismatch directly (not wrapped InvalidLocation)
    const singleCrossTenant = validateStockLocationCustodyRecord(makeRecord(), {
      locationNode: locationsB[0],
    });
    assert.equal(singleCrossTenant.valid, false);
    if (!singleCrossTenant.valid) {
      assert.equal(singleCrossTenant.code, StockLocationCustodyErrorCode.TenantMismatch);
    }

    // Wrong warehouse attribution for warehouse-scoped location
    const whMismatch = validateStockLocationCustodyContext(
      [
        makeRecord({
          warehouseAttribution: {
            mode: 'attributed',
            warehouseRef: { tenantId: TENANT_A, warehouseId: WH_2 },
          },
        }),
      ],
      locationsA,
      { expectedTenantId: TENANT_A },
    );
    assert.equal(whMismatch.valid, false);
    if (!whMismatch.valid) {
      assert.equal(whMismatch.code, StockLocationCustodyErrorCode.WarehouseMismatch);
    }

    // Non-warehouse location carrying warehouse attribution
    const unexpectedWh = validateStockLocationCustodyContext(
      [makeRecord({ locationId: asLocationId('loc-tr-1'), custodyLink: null })],
      locationsA,
      { expectedTenantId: TENANT_A },
    );
    assert.equal(unexpectedWh.valid, false);
    if (!unexpectedWh.valid) {
      assert.equal(unexpectedWh.code, StockLocationCustodyErrorCode.WarehouseMismatch);
    }

    // Legacy location rejects custodyLink, transferTrace, and attributed warehouse
    for (const badLegacy of [
      makeRecord({
        locationId: asLocationId('loc-leg-1'),
        warehouseAttribution: { mode: 'legacy_unassigned', warehouseRef: null },
      }),
      makeRecord({
        locationId: asLocationId('loc-leg-1'),
        warehouseAttribution: { mode: 'attributed', warehouseRef: { tenantId: TENANT_A, warehouseId: WH_1 } },
        custodyLink: null,
      }),
      makeRecord({
        locationId: asLocationId('loc-leg-1'),
        warehouseAttribution: { mode: 'legacy_unassigned', warehouseRef: null },
        custodyLink: null,
        transferTrace: {
          transferId: TRANSFER_1,
          manifestId: MAN_1,
          custodyPosition: {
            trackingMode: 'batch_tracked',
            transferLineId: LINE_1,
            allocationId: ALLOC_1,
            productId: PROD_1,
            baseUnitId: UNIT_1,
            batchId: BATCH_1,
            expiryDate: '2027-06-30',
          },
          dispositionBucket: null,
        },
      }),
    ]) {
      const r = validateStockLocationCustodyContext([badLegacy], locationsA, {
        expectedTenantId: TENANT_A,
      });
      assert.equal(r.valid, false);
      if (!r.valid) {
        assert.equal(r.code, StockLocationCustodyErrorCode.LegacyIsolationViolation);
      }
    }

    // Cross-tenant warehouseAttribution inside single record
    const crossWhTenant = validateStockLocationCustodyRecord(
      makeRecord({
        warehouseAttribution: {
          mode: 'attributed',
          warehouseRef: { tenantId: TENANT_B, warehouseId: WH_1 },
        },
      }),
    );
    assert.equal(crossWhTenant.valid, false);
    if (!crossWhTenant.valid) {
      assert.equal(crossWhTenant.code, StockLocationCustodyErrorCode.TenantMismatch);
    }

    // Cross-tenant position
    const crossPosTenant = validateStockLocationCustodyRecord(
      makeRecord({ position: makeBatchPosition(TENANT_B) }),
    );
    assert.equal(crossPosTenant.valid, false);
    if (!crossPosTenant.valid) {
      assert.equal(crossPosTenant.code, StockLocationCustodyErrorCode.TenantMismatch);
    }
  });

  it('4. enforces custody assignment traceability, stage-location compatibility, manifest match, and transfer position match', () => {
    const locations = makeLocations();
    const assignments = makeAssignments();

    // Missing custodyAssignmentId in supplied context
    const missingAsg = validateStockLocationCustodyContext(
      [
        makeRecord({
          custodyLink: {
            custodyAssignmentId: asCustodyAssignmentId('ca-missing'),
            custodyRecordId: null,
            custodyChainId: null,
            custodyStage: CustodyStage.StagedAtOrigin,
            custodian: makeHumanCustodian(),
            vehicleRef: null,
            evidenceRefs: [],
          },
        }),
      ],
      locations,
      { expectedTenantId: TENANT_A, rawCustodyAssignments: assignments },
    );
    assert.equal(missingAsg.valid, false);
    if (!missingAsg.valid) {
      assert.equal(missingAsg.code, StockLocationCustodyErrorCode.MissingCustodyReference);
    }

    // Custodian mismatch vs referenced CustodyAssignmentRecord
    const custodianMismatch = validateStockLocationCustodyContext(
      [
        makeRecord({
          custodyLink: {
            custodyAssignmentId: asCustodyAssignmentId('ca-wh'),
            custodyRecordId: null,
            custodyChainId: null,
            custodyStage: CustodyStage.StagedAtOrigin,
            custodian: makeHumanCustodian('cust-other', ACTOR_2, 'Other Person'),
            vehicleRef: null,
            evidenceRefs: [],
          },
        }),
      ],
      locations,
      { expectedTenantId: TENANT_A, rawCustodyAssignments: assignments },
    );
    assert.equal(custodianMismatch.valid, false);
    if (!custodianMismatch.valid) {
      assert.equal(custodianMismatch.code, StockLocationCustodyErrorCode.CustodyAssignmentMismatch);
    }

    // Incompatible custodyStage for location type (InQuarantine on Warehouse)
    const badStage = validateStockLocationCustodyContext(
      [
        makeRecord({
          custodyLink: {
            custodyAssignmentId: asCustodyAssignmentId('ca-wh'),
            custodyRecordId: null,
            custodyChainId: null,
            custodyStage: CustodyStage.InQuarantine,
            custodian: makeHumanCustodian(),
            vehicleRef: null,
            evidenceRefs: [],
          },
        }),
      ],
      locations,
      { expectedTenantId: TENANT_A },
    );
    assert.equal(badStage.valid, false);
    if (!badStage.valid) {
      assert.equal(badStage.code, StockLocationCustodyErrorCode.UnsupportedCombination);
    }

    // in_transit manifest mismatch
    const badManifest = validateStockLocationCustodyContext(
      [
        makeRecord({
          locationId: asLocationId('loc-tr-1'),
          warehouseAttribution: null,
          custodyLink: null,
          transferTrace: {
            transferId: TRANSFER_1,
            manifestId: MAN_2,
            custodyPosition: {
              trackingMode: 'batch_tracked',
              transferLineId: LINE_1,
              allocationId: ALLOC_1,
              productId: PROD_1,
              baseUnitId: UNIT_1,
              batchId: BATCH_1,
              expiryDate: '2027-06-30',
            },
            dispositionBucket: 'in_transit_unreceived',
          },
        }),
      ],
      locations,
      { expectedTenantId: TENANT_A },
    );
    assert.equal(badManifest.valid, false);
    if (!badManifest.valid) {
      assert.equal(badManifest.code, StockLocationCustodyErrorCode.UnsupportedCombination);
    }

    // transferTrace.custodyPosition batch mismatch vs record.position
    const badPosTrace = validateStockLocationCustodyRecord(
      makeRecord({
        transferTrace: {
          transferId: TRANSFER_1,
          manifestId: MAN_1,
          custodyPosition: {
            trackingMode: 'batch_tracked',
            transferLineId: LINE_1,
            allocationId: ALLOC_1,
            productId: PROD_1,
            baseUnitId: UNIT_1,
            batchId: asBatchId('batch-wrong'),
            expiryDate: '2027-06-30',
          },
          dispositionBucket: null,
        },
      }),
    );
    assert.equal(badPosTrace.valid, false);
    if (!badPosTrace.valid) {
      assert.equal(badPosTrace.code, StockLocationCustodyErrorCode.PositionConflict);
    }

    // Missing location reference
    const missingLoc = validateStockLocationCustodyContext(
      [makeRecord({ locationId: asLocationId('loc-missing') })],
      locations,
      { expectedTenantId: TENANT_A },
    );
    assert.equal(missingLoc.valid, false);
    if (!missingLoc.valid) {
      assert.equal(missingLoc.code, StockLocationCustodyErrorCode.MissingLocationReference);
    }

    // Single record with vehicleRef mismatch vs custodyAssignment
    const badVeh = validateStockLocationCustodyRecord(
      makeRecord({
        locationId: asLocationId('loc-veh-1'),
        warehouseAttribution: null,
        custodyLink: {
          custodyAssignmentId: asCustodyAssignmentId('ca-veh'),
          custodyRecordId: null,
          custodyChainId: null,
          custodyStage: CustodyStage.InVehicleCustody,
          custodian: makeDriverCustodian(),
          vehicleRef: makeVehicleRef(VEH_2, 'VAN-02'),
          evidenceRefs: [],
        },
      }),
      { custodyAssignment: assignments[4] },
    );
    assert.equal(badVeh.valid, false);
    if (!badVeh.valid) {
      assert.equal(badVeh.code, StockLocationCustodyErrorCode.VehicleIdentityConfusion);
    }
  });

  it('5. detects duplicates, position conflicts, forks, missing priors, cross-tenant priors, cycles, and BigInt overflow; aggregates active leaf records only', () => {
    const locations = makeLocations();

    // Duplicate recordId
    const dupId = validateStockLocationCustodyContext(
      [
        makeRecord({ recordId: asStockLocationCustodyRecordId('dup') }),
        makeRecord({ recordId: asStockLocationCustodyRecordId('dup'), quantity: '999' }),
      ],
      locations,
      { expectedTenantId: TENANT_A },
    );
    assert.equal(dupId.valid, false);
    if (!dupId.valid) assert.equal(dupId.code, StockLocationCustodyErrorCode.DuplicateRecordId);

    // Duplicate semantic record
    const dupSem = validateStockLocationCustodyContext(
      [
        makeRecord({ recordId: asStockLocationCustodyRecordId('a') }),
        makeRecord({ recordId: asStockLocationCustodyRecordId('b') }),
      ],
      locations,
      { expectedTenantId: TENANT_A },
    );
    assert.equal(dupSem.valid, false);
    if (!dupSem.valid) assert.equal(dupSem.code, StockLocationCustodyErrorCode.DuplicateRecord);

    // Conflicting trackingMode for same product
    const modeConflict = validateStockLocationCustodyContext(
      [
        makeRecord({ recordId: asStockLocationCustodyRecordId('a'), position: makeBatchPosition() }),
        makeRecord({
          recordId: asStockLocationCustodyRecordId('b'),
          position: { ...makeNonBatchPosition(), productId: PROD_1 },
          custodyLink: null,
        }),
      ],
      locations,
      { expectedTenantId: TENANT_A },
    );
    assert.equal(modeConflict.valid, false);
    if (!modeConflict.valid) {
      assert.equal(modeConflict.code, StockLocationCustodyErrorCode.PositionConflict);
    }

    // Conflicting expiryDate for same batch
    const expiryConflict = validateStockLocationCustodyContext(
      [
        makeRecord({
          recordId: asStockLocationCustodyRecordId('a'),
          position: makeBatchPosition(TENANT_A, '2027-06-30'),
        }),
        makeRecord({
          recordId: asStockLocationCustodyRecordId('b'),
          position: makeBatchPosition(TENANT_A, '2027-12-31'),
          custodyLink: null,
        }),
      ],
      locations,
      { expectedTenantId: TENANT_A },
    );
    assert.equal(expiryConflict.valid, false);
    if (!expiryConflict.valid) {
      assert.equal(expiryConflict.code, StockLocationCustodyErrorCode.PositionConflict);
    }

    // Linear chain: superseded r1 is excluded from activeRecordIds and totalQuantityByPositionKey
    const r1 = makeRecord({
      recordId: asStockLocationCustodyRecordId('r1'),
      quantity: '1000',
      priorRecordId: null,
    });
    const r2 = makeRecord({
      recordId: asStockLocationCustodyRecordId('r2'),
      quantity: '2500',
      recordedAt: '2026-12-21T11:00:00Z',
      priorRecordId: asStockLocationCustodyRecordId('r1'),
    });
    const r3 = makeRecord({
      recordId: asStockLocationCustodyRecordId('r3'),
      quantity: '500',
      recordedAt: '2026-12-21T12:00:00Z',
      custodyLink: null,
    });
    const chainRes = validateStockLocationCustodyContext([r1, r2, r3], locations, {
      expectedTenantId: TENANT_A,
    });
    assert.equal(chainRes.valid, true);
    if (chainRes.valid) {
      assert.deepEqual(chainRes.value.activeRecordIds, [
        asStockLocationCustodyRecordId('r2'),
        asStockLocationCustodyRecordId('r3'),
      ]);
      const key = buildStockLocationPositionKey(chainRes.value.records[0]);
      assert.equal(chainRes.value.totalQuantityByPositionKey[key], '3000');
    }

    // Branching fork rejected
    const fork = validateStockLocationCustodyContext(
      [
        r1,
        r2,
        makeRecord({
          recordId: asStockLocationCustodyRecordId('r-fork'),
          quantity: '300',
          priorRecordId: asStockLocationCustodyRecordId('r1'),
        }),
      ],
      locations,
      { expectedTenantId: TENANT_A },
    );
    assert.equal(fork.valid, false);
    if (!fork.valid) assert.equal(fork.code, StockLocationCustodyErrorCode.RecordConflict);

    // Missing priorRecordId rejected
    const missingPrior = validateStockLocationCustodyContext(
      [makeRecord({ priorRecordId: asStockLocationCustodyRecordId('missing') })],
      locations,
      { expectedTenantId: TENANT_A },
    );
    assert.equal(missingPrior.valid, false);
    if (!missingPrior.valid) {
      assert.equal(missingPrior.code, StockLocationCustodyErrorCode.MissingRecordReference);
    }

    // Cross-tenant priorRecordId rejected
    const crossTenantPrior = validateStockLocationCustodyContext(
      [
        makeRecord({ recordId: asStockLocationCustodyRecordId('ta-1'), tenantId: TENANT_A }),
        makeRecord({
          recordId: asStockLocationCustodyRecordId('tb-1'),
          tenantId: TENANT_B,
          locationId: asLocationId('loc-wh-1-b'),
          warehouseAttribution: {
            mode: 'attributed',
            warehouseRef: { tenantId: TENANT_B, warehouseId: WH_1 },
          },
          position: makeBatchPosition(TENANT_B),
          custodyLink: null,
          priorRecordId: asStockLocationCustodyRecordId('ta-1'),
        }),
      ],
      [...locations, ...makeLocations(TENANT_B, '-b')],
    );
    assert.equal(crossTenantPrior.valid, false);
    if (!crossTenantPrior.valid) {
      assert.equal(crossTenantPrior.code, StockLocationCustodyErrorCode.TenantMismatch);
    }

    // Self-loop and 2-node cycle rejected
    const selfLoop = validateStockLocationCustodyRecord(
      makeRecord({
        recordId: asStockLocationCustodyRecordId('loop'),
        priorRecordId: asStockLocationCustodyRecordId('loop'),
      }),
    );
    assert.equal(selfLoop.valid, false);
    if (!selfLoop.valid) assert.equal(selfLoop.code, StockLocationCustodyErrorCode.RecordCycle);

    const twoCycle = validateStockLocationCustodyContext(
      [
        makeRecord({
          recordId: asStockLocationCustodyRecordId('c1'),
          priorRecordId: asStockLocationCustodyRecordId('c2'),
        }),
        makeRecord({
          recordId: asStockLocationCustodyRecordId('c2'),
          quantity: '100',
          priorRecordId: asStockLocationCustodyRecordId('c1'),
        }),
      ],
      locations,
      { expectedTenantId: TENANT_A },
    );
    assert.equal(twoCycle.valid, false);
    if (!twoCycle.valid) assert.equal(twoCycle.code, StockLocationCustodyErrorCode.RecordCycle);

    // BigInt aggregation overflow rejected
    const overflow = validateStockLocationCustodyContext(
      [
        makeRecord({
          recordId: asStockLocationCustodyRecordId('o1'),
          quantity: MAX_INVENTORY_SCALED_QUANTITY.toString(),
          custodyLink: null,
        }),
        makeRecord({
          recordId: asStockLocationCustodyRecordId('o2'),
          quantity: '1',
          custodyLink: null,
        }),
      ],
      locations,
      { expectedTenantId: TENANT_A },
    );
    assert.equal(overflow.valid, false);
    if (!overflow.valid) assert.equal(overflow.code, StockLocationCustodyErrorCode.QuantityOverflow);
  });

  it('6. handles collision-safe position keys, iterative deep chains/cycles without stack overflow, and unresolved policies', () => {
    const locations = makeLocations();
    const recA = validateStockLocationCustodyRecord(
      makeRecord({ recordId: asStockLocationCustodyRecordId('k1'), locationId: asLocationId('a|b') }),
    );
    const recB = validateStockLocationCustodyRecord(
      makeRecord({ recordId: asStockLocationCustodyRecordId('k2'), locationId: asLocationId('a","b') }),
    );
    assert.equal(recA.valid, true);
    assert.equal(recB.valid, true);
    if (recA.valid && recB.valid) {
      assert.notEqual(
        buildStockLocationPositionKey(recA.value),
        buildStockLocationPositionKey(recB.value),
      );
    }

    const N = 2500;
    const bigChain = Array.from({ length: N }, (_, i) =>
      makeRecord({
        recordId: asStockLocationCustodyRecordId(`ch-${String(i).padStart(4, '0')}`),
        quantity: String(i + 1),
        custodyLink: null,
        priorRecordId: i === 0 ? null : asStockLocationCustodyRecordId(`ch-${String(i - 1).padStart(4, '0')}`),
      }),
    );
    const bigRes = validateStockLocationCustodyContext(bigChain, locations, {
      expectedTenantId: TENANT_A,
    });
    assert.equal(bigRes.valid, true);
    if (bigRes.valid) assert.equal(bigRes.value.activeRecordIds.length, 1);

    const bigCycle = bigChain.map((item, i) =>
      i === 0
        ? { ...item, priorRecordId: asStockLocationCustodyRecordId(`ch-${String(N - 1).padStart(4, '0')}`) }
        : item,
    );
    const cycRes = validateStockLocationCustodyContext(bigCycle, locations, {
      expectedTenantId: TENANT_A,
    });
    assert.equal(cycRes.valid, false);
    if (!cycRes.valid) assert.equal(cycRes.code, StockLocationCustodyErrorCode.RecordCycle);

    assert.ok(
      UNRESOLVED_STOCK_LOCATION_CUSTODY_POLICY_DECISIONS.includes(
        'mandatory_custody_link_by_location_type',
      ),
    );
    assert.ok(
      UNRESOLVED_STOCK_LOCATION_CUSTODY_POLICY_DECISIONS.includes('warehouse_posting_activation'),
    );
  });

  it('7. static purity guard: zero Date.now(), Date.parse(), floats, DB, network, filesystem, or runtime state', () => {
    const raw = readFileSync('src/shared/stockLocationCustodyRecords.ts', 'utf8');
    const code = raw.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    const forbidden = [
      'Date.now(',
      'Date.parse(',
      'parseFloat',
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
        `Forbidden token "${token}" found in stockLocationCustodyRecords.ts`,
      );
    }
  });
});
