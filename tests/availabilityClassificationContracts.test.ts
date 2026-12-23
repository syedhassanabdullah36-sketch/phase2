import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';

import {
  asBatchId,
  asCustodianRefId,
  asCustodyAssignmentId,
  asDispatchManifestId,
  asLocationId,
  asProductId,
  asReservationAllocationId,
  asReservationId,
  asStockLocationCustodyRecordId,
  asTransferAllocationId,
  asTransferId,
  asTransferLineId,
  asTransitRefId,
  asUnitId,
  asVehicleRefId,
  asWarehouseId,
  AvailabilityClassificationBucket,
  AvailabilityClassificationErrorCode,
  AvailabilityExceptionCode,
  BatchLifecycleStatus,
  classifyStockAvailability,
  CustodyStage,
  ExpiryBoundaryPolicy,
  ExpiryClassification,
  LocationType,
  MAX_INVENTORY_SCALED_QUANTITY,
  ReservationAllocationStatus,
  ReservationStatus,
  StockBucket,
  TRACKED_UPSTREAM_CR_OBSERVATIONS,
  UNRESOLVED_AVAILABILITY_CLASSIFICATION_POLICY_DECISIONS,
  WarehouseLifecycleStatus,
  type ActorId,
  type AvailabilityClassificationTotals,
  type TenantId,
} from '../src/shared/index.ts';

const TENANT_A = 'tenant-a' as TenantId;
const TENANT_B = 'tenant-b' as TenantId;
const WH_1 = asWarehouseId('wh-lhr-01');
const WH_2 = asWarehouseId('wh-khi-01');
const PROD_1 = asProductId('prod-01');
const PROD_2 = asProductId('prod-02');
const UNIT_EA = asUnitId('unit-ea');
const UNIT_KG = asUnitId('unit-kg');
const BATCH_1 = asBatchId('batch-01');
const BATCH_2 = asBatchId('batch-02');
const ACTOR_1 = 'actor-01' as ActorId;
const ACTOR_3 = 'actor-03' as ActorId;
const VEH_1 = asVehicleRefId('veh-01');
const MAN_1 = asDispatchManifestId('man-01');
const TR_1 = asTransitRefId('tr-01');

const LOC_NC = {
  isPersisted: false,
  isWarehouseRegistryRecord: false,
  grantsAccess: false,
  establishesCustody: false,
  establishesStockAvailability: false,
} as const;

const ASG_NC = {
  isPersisted: false,
  grantsAccess: false,
  establishesPhysicalCustody: false,
  establishesStockAvailability: false,
  authorizesPosting: false,
} as const;

const REC_NC = {
  isPersisted: false,
  isInventoryPosted: false,
  isCryptographicallyImmutable: false,
  grantsAccess: false,
  establishesPhysicalHandover: false,
  establishesSellableAvailability: false,
} as const;

const NON_CLAIM_KEYS = [
  'isPersisted',
  'isInventoryPosted',
  'isReservationExecuted',
  'grantsAccess',
  'authorizesAllocationOrIssue',
  'establishesFinalSellablePromise',
] as const;

function makeLocations(tenantId: TenantId = TENANT_A, suffix = '') {
  return [
    {
      locationId: asLocationId(`loc-wh-1${suffix}`),
      locationType: LocationType.Warehouse,
      tenantId,
      parentLocationId: null,
      warehouse: { tenantId, warehouseId: WH_1 },
      ...LOC_NC,
    },
    {
      locationId: asLocationId(`loc-wh-2${suffix}`),
      locationType: LocationType.Warehouse,
      tenantId,
      parentLocationId: null,
      warehouse: { tenantId, warehouseId: WH_2 },
      ...LOC_NC,
    },
    {
      locationId: asLocationId(`loc-ri-1${suffix}`),
      locationType: LocationType.ReceivingInspection,
      tenantId,
      parentLocationId: asLocationId(`loc-wh-1${suffix}`),
      warehouse: { tenantId, warehouseId: WH_1 },
      bayCode: 'BAY-01',
      ...LOC_NC,
    },
    {
      locationId: asLocationId(`loc-q-1${suffix}`),
      locationType: LocationType.Quarantine,
      tenantId,
      parentLocationId: asLocationId(`loc-wh-1${suffix}`),
      warehouse: { tenantId, warehouseId: WH_1 },
      zoneCode: 'ZONE-Q1',
      ...LOC_NC,
    },
    {
      locationId: asLocationId(`loc-tr-1${suffix}`),
      locationType: LocationType.InTransit,
      tenantId,
      parentLocationId: null,
      transitRefId: TR_1,
      manifestId: MAN_1,
      ...LOC_NC,
    },
    {
      locationId: asLocationId(`loc-veh-1${suffix}`),
      locationType: LocationType.Vehicle,
      tenantId,
      parentLocationId: null,
      vehicleRefId: VEH_1,
      vehicleCode: 'VAN-01',
      ...LOC_NC,
    },
    {
      locationId: asLocationId(`loc-leg-1${suffix}`),
      locationType: LocationType.LegacyUnassigned,
      tenantId,
      parentLocationId: null,
      scope: 'legacy_unassigned' as const,
      ...LOC_NC,
    },
  ];
}

function makeBatchPosition(
  tenantId: TenantId = TENANT_A,
  batchId = BATCH_1,
  expiryDate: string | null = '2027-06-30',
  productId = PROD_1,
  baseUnitId = UNIT_EA,
) {
  return {
    trackingMode: 'batch_tracked' as const,
    tenantId,
    productId,
    baseUnitId,
    batchId,
    expiryDate,
  };
}

function makeNonBatchPosition(
  tenantId: TenantId = TENANT_A,
  productId = PROD_2,
  baseUnitId = UNIT_EA,
) {
  return {
    trackingMode: 'non_batch' as const,
    tenantId,
    productId,
    baseUnitId,
    batchId: null,
    expiryDate: null,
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
    quantity: '1000',
    recordedAt: '2026-12-21T10:00:00Z',
    recordedBy: ACTOR_1,
    custodyLink: null,
    transferTrace: null,
    priorRecordId: null,
    ...REC_NC,
    ...overrides,
  };
}

function makePolicy(overrides: Record<string, unknown> = {}) {
  return {
    expiryBoundaryPolicy: ExpiryBoundaryPolicy.OnOrAfter,
    expiryTrackingRequired: true,
    nearExpiryThresholdDays: 30,
    businessDate: '2026-12-21',
    allowPreNettedBasis: false as const,
    ...overrides,
  };
}

function makeBatchEv(overrides: Record<string, unknown> = {}) {
  return {
    tenantId: TENANT_A,
    productId: PROD_1,
    baseUnitId: UNIT_EA,
    batchId: BATCH_1,
    lifecycleStatus: BatchLifecycleStatus.Active,
    expiryDate: '2027-06-30',
    ...overrides,
  };
}

function makeProjEv(overrides: Record<string, unknown> = {}) {
  return {
    tenantId: TENANT_A,
    warehouseId: WH_1,
    trackingMode: 'batch_tracked' as const,
    productId: PROD_1,
    batchId: BATCH_1,
    freshnessStatus: 'fresh' as const,
    completenessStatus: 'complete' as const,
    ledgerStockBucket: StockBucket.Available,
    ...overrides,
  };
}

function makeResvAlloc(overrides: Record<string, unknown> = {}) {
  return {
    tenantId: TENANT_A,
    reservationId: asReservationId('res-1'),
    allocationId: asReservationAllocationId('ra-1'),
    reservationStatus: ReservationStatus.Active,
    allocationStatus: ReservationAllocationStatus.Active,
    warehouseScope: 'attributed' as const,
    warehouseId: WH_1,
    trackingMode: 'batch_tracked' as const,
    productId: PROD_1,
    baseUnitId: UNIT_EA,
    batchId: BATCH_1,
    remainingQty: '700',
    ...overrides,
  };
}

function assertConservation(totals: AvailabilityClassificationTotals) {
  const obs = BigInt(totals.totalObservedQty);
  const bucketSum =
    BigInt(totals.eligibleUnreservedQty) +
    BigInt(totals.reservedAgainstEligibleQty) +
    BigInt(totals.unavailableQty) +
    BigInt(totals.custodyLocationExceptionQty);
  assert.equal(bucketSum, obs, 'Primary classification buckets must conserve totalObservedQty');

  const loc = totals.locationBreakdown;
  const physWh =
    BigInt(loc.warehouseQty) + BigInt(loc.receivingInspectionQty) + BigInt(loc.quarantineQty);
  assert.equal(physWh, BigInt(totals.physicallyPresentAtWarehouseQty));
  assert.equal(
    physWh + BigInt(loc.inTransitQty) + BigInt(loc.vehicleQty) + BigInt(loc.legacyUnassignedQty),
    obs,
    'Location breakdown must conserve totalObservedQty',
  );
  assert.equal(
    BigInt(totals.eligibleUnreservedQty) + BigInt(totals.reservedAgainstEligibleQty),
    BigInt(totals.eligibleQty),
    'eligibleQty must equal eligibleUnreservedQty + reservedAgainstEligibleQty',
  );
}

describe('P3.7.3-D availabilityClassificationContracts', () => {
  it('1. classifies warehouse, receiving, quarantine, in-transit, vehicle, and legacy stock with exact BigInt conservation and single reservation subtraction', () => {
    const locations = makeLocations();
    const records = [
      makeRecord({ recordId: asStockLocationCustodyRecordId('r-wh-1'), quantity: '600' }),
      makeRecord({ recordId: asStockLocationCustodyRecordId('r-wh-2'), quantity: '400', recordedAt: '2026-12-21T10:05:00Z' }),
      makeRecord({
        recordId: asStockLocationCustodyRecordId('r-wh-superseded'),
        quantity: '9000',
        recordedAt: '2026-12-21T09:00:00Z',
      }),
      makeRecord({
        recordId: asStockLocationCustodyRecordId('r-wh-1-replacement'),
        quantity: '500',
        recordedAt: '2026-12-21T10:10:00Z',
        priorRecordId: asStockLocationCustodyRecordId('r-wh-superseded'),
      }),
      makeRecord({
        recordId: asStockLocationCustodyRecordId('r-ri'),
        locationId: asLocationId('loc-ri-1'),
        quantity: '200',
      }),
      makeRecord({
        recordId: asStockLocationCustodyRecordId('r-q'),
        locationId: asLocationId('loc-q-1'),
        quantity: '150',
      }),
      makeRecord({
        recordId: asStockLocationCustodyRecordId('r-tr'),
        locationId: asLocationId('loc-tr-1'),
        warehouseAttribution: null,
        quantity: '300',
      }),
      makeRecord({
        recordId: asStockLocationCustodyRecordId('r-veh'),
        locationId: asLocationId('loc-veh-1'),
        warehouseAttribution: null,
        quantity: '250',
      }),
      makeRecord({
        recordId: asStockLocationCustodyRecordId('r-leg'),
        locationId: asLocationId('loc-leg-1'),
        warehouseAttribution: { mode: 'legacy_unassigned', warehouseRef: null },
        quantity: '100',
      }),
    ];

    const input = {
      expectedTenantId: TENANT_A,
      records,
      locationNodes: locations,
      batchEvidence: [makeBatchEv()],
      projectionEvidence: [makeProjEv()],
      warehouseStatuses: [{ tenantId: TENANT_A, warehouseId: WH_1, status: WarehouseLifecycleStatus.Active }],
      reservationAllocations: [
        makeResvAlloc({ allocationId: asReservationAllocationId('ra-active'), remainingQty: '700' }),
        makeResvAlloc({
          allocationId: asReservationAllocationId('ra-cancelled'),
          reservationId: asReservationId('res-2'),
          reservationStatus: ReservationStatus.Cancelled,
          allocationStatus: ReservationAllocationStatus.Closed,
          remainingQty: '500',
        }),
      ],
      policy: makePolicy(),
    };
    const callerSnapshot = JSON.stringify(input);

    const r1 = classifyStockAvailability(input);
    const r2 = classifyStockAvailability({
      ...input,
      records: [...records].reverse(),
      locationNodes: [...locations].reverse(),
      reservationAllocations: [...input.reservationAllocations].reverse(),
    });

    assert.equal(r1.valid, true);
    assert.equal(r2.valid, true);
    if (!r1.valid || !r2.valid) return;

    assert.deepEqual(r1.value, r2.value);
    assert.equal(JSON.stringify(input), callerSnapshot);
    assert.equal(r1.value.status, 'classified_with_exceptions');
    assert.equal(r1.value.excludedSupersededRecordCount, 1);
    assert.equal(r1.value.excludedTerminalReservationCount, 1);
    assert.equal(r1.value.reservationSubtractedOnce, true);
    assert.equal(r1.value.availabilityBasis, 'physical_available');
    assert.equal(r1.value.conservationVerified, true);
    assert.equal(r1.value.doubleCountingPrevented, true);

    assertConservation(r1.value.totals);
    // Active records total: 600 + 400 + 500 + 200 + 150 + 300 + 250 + 100 = 2500 (superseded 9000 excluded)
    assert.equal(r1.value.totals.totalObservedQty, '2500');
    assert.equal(r1.value.totals.physicallyPresentAtWarehouseQty, '1850');
    assert.equal(r1.value.totals.eligibleQty, '1500');
    assert.equal(r1.value.totals.activeReservedQty, '700');
    assert.equal(r1.value.totals.reservedAgainstEligibleQty, '700');
    assert.equal(r1.value.totals.unbackedOverReservedQty, '0');
    assert.equal(r1.value.totals.eligibleUnreservedQty, '800');
    assert.equal(r1.value.totals.unavailableQty, '0');
    assert.equal(r1.value.totals.custodyLocationExceptionQty, '1000');

    // Non-claim flags strictly false on snapshot, records, and positions
    for (const k of NON_CLAIM_KEYS) {
      assert.equal(r1.value[k], false);
      assert.equal(r1.value.records[0][k], false);
      assert.equal(r1.value.positions[0][k], false);
    }

    // Legacy isolated from warehouse summary
    const legacyPos = r1.value.positions.find((p) => p.warehouseScope === 'legacy_unassigned');
    assert.ok(legacyPos);
    assert.equal(legacyPos.warehouseId, null);
    assert.equal(legacyPos.eligibleUnreservedQty, '0');
    assert.equal(legacyPos.custodyLocationExceptionQty, '100');

    // Deep freeze verified
    assert.equal(Object.isFrozen(r1.value), true);
    assert.equal(Object.isFrozen(r1.value.totals), true);
    assert.equal(Object.isFrozen(r1.value.totals.locationBreakdown), true);
    assert.equal(Object.isFrozen(r1.value.records), true);
    assert.equal(Object.isFrozen(r1.value.records[0]), true);
    assert.equal(Object.isFrozen(r1.value.records[0].exceptionCodes), true);
    assert.equal(Object.isFrozen(r1.value.positions), true);
    assert.equal(Object.isFrozen(r1.value.positions[0].locationBreakdown), true);
  });

  it('2. distinguishes unavailable stock across batch status, expiry boundaries, missing expiry, inactive warehouse, unavailable ledger bucket, and non-sellable warehouse disposition', () => {
    const locations = makeLocations();
    const cases = [
      {
        name: 'quarantined batch',
        batchEv: makeBatchEv({ lifecycleStatus: BatchLifecycleStatus.Quarantined }),
        expectedCode: AvailabilityExceptionCode.BatchQuarantined,
      },
      {
        name: 'blocked batch',
        batchEv: makeBatchEv({ lifecycleStatus: BatchLifecycleStatus.Blocked }),
        expectedCode: AvailabilityExceptionCode.BatchBlocked,
      },
      {
        name: 'archived batch',
        batchEv: makeBatchEv({ lifecycleStatus: BatchLifecycleStatus.Archived }),
        expectedCode: AvailabilityExceptionCode.BatchArchived,
      },
      {
        name: 'expired on_or_after boundary',
        batchEv: makeBatchEv({ expiryDate: '2026-12-21' }),
        recExpiry: '2026-12-21',
        policy: makePolicy({ expiryBoundaryPolicy: ExpiryBoundaryPolicy.OnOrAfter, businessDate: '2026-12-21' }),
        expectedCode: AvailabilityExceptionCode.BatchExpired,
      },
      {
        name: 'missing required expiryDate',
        batchEv: makeBatchEv({ expiryDate: null }),
        recExpiry: null,
        policy: makePolicy({ expiryTrackingRequired: true }),
        expectedCode: AvailabilityExceptionCode.MissingExpiryDate,
      },
      {
        name: 'inactive warehouse',
        whStatus: WarehouseLifecycleStatus.Inactive,
        expectedCode: AvailabilityExceptionCode.WarehouseInactive,
      },
      {
        name: 'ledger bucket unavailable',
        projBucket: StockBucket.Unavailable,
        expectedCode: AvailabilityExceptionCode.LedgerBucketUnavailable,
      },
    ];

    for (const c of cases) {
      const res = classifyStockAvailability({
        expectedTenantId: TENANT_A,
        records: [makeRecord({ position: makeBatchPosition(TENANT_A, BATCH_1, c.recExpiry !== undefined ? c.recExpiry : '2027-06-30') })],
        locationNodes: locations,
        batchEvidence: [c.batchEv ?? makeBatchEv()],
        projectionEvidence: [makeProjEv({ ledgerStockBucket: c.projBucket ?? StockBucket.Available })],
        warehouseStatuses: [{ tenantId: TENANT_A, warehouseId: WH_1, status: c.whStatus ?? WarehouseLifecycleStatus.Active }],
        policy: c.policy ?? makePolicy(),
      });
      assert.equal(res.valid, true, c.name);
      if (!res.valid) continue;
      assert.equal(res.value.totals.eligibleUnreservedQty, '0', c.name);
      assert.equal(res.value.totals.unavailableQty, '1000', c.name);
      assert.equal(res.value.records[0].primaryBucket, AvailabilityClassificationBucket.Unavailable, c.name);
      assert.ok(res.value.records[0].exceptionCodes.includes(c.expectedCode), `${c.name}: missing ${c.expectedCode}`);
      assertConservation(res.value.totals);
    }

    // ExpiryBoundaryPolicy.After keeps same-day expiry eligible (and near-expiry null stays unclassified_not_expired)
    const afterOk = classifyStockAvailability({
      expectedTenantId: TENANT_A,
      records: [makeRecord({ position: makeBatchPosition(TENANT_A, BATCH_1, '2026-12-21') })],
      locationNodes: locations,
      batchEvidence: [makeBatchEv({ expiryDate: '2026-12-21' })],
      projectionEvidence: [makeProjEv()],
      policy: makePolicy({
        expiryBoundaryPolicy: ExpiryBoundaryPolicy.After,
        businessDate: '2026-12-21',
        nearExpiryThresholdDays: null,
      }),
    });
    assert.equal(afterOk.valid, true);
    if (afterOk.valid) {
      assert.equal(afterOk.value.status, 'classified');
      assert.equal(afterOk.value.totals.eligibleUnreservedQty, '1000');
      assert.equal(afterOk.value.records[0].expiryClassification, 'unclassified_not_expired');
      assert.equal(afterOk.value.records[0].warehouseStatusVerified, false);
    }

    // Near-expiry threshold classification delegates directly to P3.4
    const nearExp = classifyStockAvailability({
      expectedTenantId: TENANT_A,
      records: [makeRecord({ position: makeBatchPosition(TENANT_A, BATCH_1, '2027-01-10') })],
      locationNodes: locations,
      batchEvidence: [makeBatchEv({ expiryDate: '2027-01-10' })],
      projectionEvidence: [makeProjEv()],
      policy: makePolicy({ nearExpiryThresholdDays: 30, businessDate: '2026-12-21' }),
    });
    assert.equal(nearExp.valid, true);
    if (nearExp.valid) {
      assert.equal(nearExp.value.records[0].expiryClassification, ExpiryClassification.NearExpiry);
    }
  });

  it('3. handles non-batch positions and separates warehouses without cross-warehouse leakage', () => {
    const locations = makeLocations();
    const res = classifyStockAvailability({
      expectedTenantId: TENANT_A,
      records: [
        makeRecord({ recordId: asStockLocationCustodyRecordId('nb-w1'), position: makeNonBatchPosition(), quantity: '800' }),
        makeRecord({
          recordId: asStockLocationCustodyRecordId('nb-w2'),
          locationId: asLocationId('loc-wh-2'),
          warehouseAttribution: { mode: 'attributed', warehouseRef: { tenantId: TENANT_A, warehouseId: WH_2 } },
          position: makeNonBatchPosition(),
          quantity: '500',
        }),
      ],
      locationNodes: locations,
      projectionEvidence: [
        makeProjEv({ warehouseId: WH_1, trackingMode: 'non_batch', productId: PROD_2, batchId: null }),
        makeProjEv({ warehouseId: WH_2, trackingMode: 'non_batch', productId: PROD_2, batchId: null }),
      ],
      reservationAllocations: [
        makeResvAlloc({
          warehouseId: WH_1,
          trackingMode: 'non_batch',
          productId: PROD_2,
          batchId: null,
          remainingQty: '300',
        }),
      ],
      policy: makePolicy(),
    });
    assert.equal(res.valid, true);
    if (!res.valid) return;
    assert.equal(res.value.positions.length, 2);
    const pW1 = res.value.positions.find((p) => p.warehouseId === WH_1)!;
    const pW2 = res.value.positions.find((p) => p.warehouseId === WH_2)!;
    assert.equal(pW1.eligibleUnreservedQty, '500');
    assert.equal(pW1.activeReservedQty, '300');
    assert.equal(pW2.eligibleUnreservedQty, '500');
    assert.equal(pW2.activeReservedQty, '0');
    assert.equal(pW1.expiryClassification, 'not_applicable');
    assertConservation(res.value.totals);
  });

  it('4. blocks missing/stale/incomplete projection evidence, missing batch evidence, unresolved reservations, and surfaces over-reserved shortfalls', () => {
    const locations = makeLocations();

    // Missing projection evidence blocks sellability
    const noProj = classifyStockAvailability({
      expectedTenantId: TENANT_A,
      records: [makeRecord()],
      locationNodes: locations,
      batchEvidence: [makeBatchEv()],
      policy: makePolicy(),
    });
    assert.equal(noProj.valid, true);
    if (noProj.valid) {
      assert.equal(noProj.value.totals.eligibleUnreservedQty, '0');
      assert.equal(noProj.value.totals.custodyLocationExceptionQty, '1000');
      assert.ok(noProj.value.records[0].exceptionCodes.includes(AvailabilityExceptionCode.ProjectionEvidenceUnverified));
    }

    // Stale + incomplete projection blocks sellability
    const stale = classifyStockAvailability({
      expectedTenantId: TENANT_A,
      records: [makeRecord()],
      locationNodes: locations,
      batchEvidence: [makeBatchEv()],
      projectionEvidence: [makeProjEv({ freshnessStatus: 'stale_behind', completenessStatus: 'incomplete_missing_projection' })],
      policy: makePolicy(),
    });
    assert.equal(stale.valid, true);
    if (stale.valid) {
      assert.equal(stale.value.totals.eligibleUnreservedQty, '0');
      assert.ok(stale.value.records[0].exceptionCodes.includes(AvailabilityExceptionCode.StaleProjection));
      assert.ok(stale.value.records[0].exceptionCodes.includes(AvailabilityExceptionCode.IncompleteProjection));
    }

    // Missing batch evidence blocks sellability
    const noBatch = classifyStockAvailability({
      expectedTenantId: TENANT_A,
      records: [makeRecord()],
      locationNodes: locations,
      projectionEvidence: [makeProjEv()],
      policy: makePolicy(),
    });
    assert.equal(noBatch.valid, true);
    if (noBatch.valid) {
      assert.equal(noBatch.value.totals.eligibleUnreservedQty, '0');
      assert.ok(noBatch.value.records[0].exceptionCodes.includes(AvailabilityExceptionCode.MissingBatchEvidence));
    }

    // Unresolved (legacy_unassigned) reservation blocks warehouse sellability without inventing default warehouse
    const unres = classifyStockAvailability({
      expectedTenantId: TENANT_A,
      records: [makeRecord()],
      locationNodes: locations,
      batchEvidence: [makeBatchEv()],
      projectionEvidence: [makeProjEv()],
      reservationAllocations: [
        makeResvAlloc({ warehouseScope: 'legacy_unassigned', warehouseId: null, remainingQty: '200' }),
      ],
      policy: makePolicy(),
    });
    assert.equal(unres.valid, true);
    if (unres.valid) {
      assert.equal(unres.value.totals.eligibleUnreservedQty, '0');
      assert.equal(unres.value.totals.custodyLocationExceptionQty, '1000');
      assert.deepEqual(unres.value.unresolvedReservationAllocationIds, [asReservationAllocationId('ra-1')]);
      assert.ok(unres.value.records[0].exceptionCodes.includes(AvailabilityExceptionCode.UnresolvedReservationAttribution));
      assertConservation(unres.value.totals);
    }

    // Over-reserved position surfaces unbackedOverReservedQty explicitly and keeps conservation exact
    const over = classifyStockAvailability({
      expectedTenantId: TENANT_A,
      records: [makeRecord({ quantity: '1000' })],
      locationNodes: locations,
      batchEvidence: [makeBatchEv()],
      projectionEvidence: [makeProjEv()],
      reservationAllocations: [makeResvAlloc({ remainingQty: '1300' })],
      policy: makePolicy(),
    });
    assert.equal(over.valid, true);
    if (over.valid) {
      assert.equal(over.value.status, 'classified_with_exceptions');
      assert.equal(over.value.totals.eligibleQty, '1000');
      assert.equal(over.value.totals.activeReservedQty, '1300');
      assert.equal(over.value.totals.reservedAgainstEligibleQty, '1000');
      assert.equal(over.value.totals.unbackedOverReservedQty, '300');
      assert.equal(over.value.totals.eligibleUnreservedQty, '0');
      assert.ok(over.value.positions[0].exceptionCodes.includes(AvailabilityExceptionCode.OverReserved));
      assertConservation(over.value.totals);
    }

    // Orphan active reservation with zero stock records is never silently dropped
    const orphan = classifyStockAvailability({
      expectedTenantId: TENANT_A,
      records: [],
      locationNodes: locations,
      reservationAllocations: [makeResvAlloc({ remainingQty: '450' })],
      policy: makePolicy(),
    });
    assert.equal(orphan.valid, true);
    if (orphan.valid) {
      assert.equal(orphan.value.positions.length, 1);
      assert.equal(orphan.value.totals.totalObservedQty, '0');
      assert.equal(orphan.value.totals.activeReservedQty, '450');
      assert.equal(orphan.value.totals.unbackedOverReservedQty, '450');
      assertConservation(orphan.value.totals);
    }
  });

  it('5. defensively detects OBS-CR-01 and OBS-CR-02 anomalies at the D layer without modifying C', () => {
    const locations = makeLocations();
    const assignments = [
      {
        assignmentId: asCustodyAssignmentId('ca-1'),
        tenantId: TENANT_A,
        locationId: asLocationId('loc-wh-1'),
        warehouse: { tenantId: TENANT_A, warehouseId: WH_1 },
        custodian: {
          kind: 'human_actor' as const,
          tenantId: TENANT_A,
          custodianRefId: asCustodianRefId('ch-1'),
          actorId: ACTOR_1,
          displayName: 'Amina',
        },
        vehicleRef: null,
        driverAssignment: null,
        custodyStage: CustodyStage.StagedAtOrigin,
        priorAssignmentId: null,
        ...ASG_NC,
      },
      {
        assignmentId: asCustodyAssignmentId('ca-2'),
        tenantId: TENANT_A,
        locationId: asLocationId('loc-wh-1'),
        warehouse: { tenantId: TENANT_A, warehouseId: WH_1 },
        custodian: {
          kind: 'authorized_operational_custodian' as const,
          tenantId: TENANT_A,
          custodianRefId: asCustodianRefId('co-1'),
          actorId: ACTOR_3,
          displayName: 'Sara',
          authorityRef: 'auth-01',
        },
        vehicleRef: null,
        driverAssignment: null,
        custodyStage: CustodyStage.StagedAtOrigin,
        priorAssignmentId: asCustodyAssignmentId('ca-1'),
        ...ASG_NC,
      },
    ];

    const res = classifyStockAvailability({
      expectedTenantId: TENANT_A,
      records: [
        makeRecord({
          recordId: asStockLocationCustodyRecordId('r-sup-asg'),
          custodyLink: {
            custodyAssignmentId: asCustodyAssignmentId('ca-1'),
            custodyRecordId: null,
            custodyChainId: null,
            custodyStage: null,
            custodian: assignments[0].custodian,
            vehicleRef: null,
            evidenceRefs: [],
          },
        }),
        makeRecord({
          recordId: asStockLocationCustodyRecordId('r-cross-prior'),
          locationId: asLocationId('loc-wh-2'),
          warehouseAttribution: { mode: 'attributed', warehouseRef: { tenantId: TENANT_A, warehouseId: WH_2 } },
          priorRecordId: asStockLocationCustodyRecordId('r-sup-asg'),
        }),
        makeRecord({
          recordId: asStockLocationCustodyRecordId('r-wh-vehref'),
          quantity: '120',
          custodyLink: {
            custodyAssignmentId: asCustodyAssignmentId('ca-2'),
            custodyRecordId: null,
            custodyChainId: null,
            custodyStage: CustodyStage.StagedAtOrigin,
            custodian: assignments[1].custodian,
            vehicleRef: { tenantId: TENANT_A, vehicleRefId: VEH_1, vehicleCode: 'VAN-01' },
            evidenceRefs: [],
          },
        }),
        makeRecord({
          recordId: asStockLocationCustodyRecordId('r-tr-nom'),
          locationId: asLocationId('loc-tr-1'),
          warehouseAttribution: null,
          transferTrace: {
            transferId: asTransferId('txf-1'),
            manifestId: null,
            custodyPosition: {
              trackingMode: 'batch_tracked',
              transferLineId: asTransferLineId('line-1'),
              allocationId: asTransferAllocationId('alloc-1'),
              productId: PROD_1,
              baseUnitId: UNIT_EA,
              batchId: BATCH_1,
              expiryDate: '2027-06-30',
            },
            dispositionBucket: 'quarantined',
          },
        }),
      ],
      locationNodes: locations,
      rawCustodyAssignments: assignments.slice(0, 2).map((a, i) => (i === 1 ? { ...a, vehicleRef: { tenantId: TENANT_A, vehicleRefId: VEH_1, vehicleCode: 'VAN-01' }, driverAssignment: null } : a)),
      batchEvidence: [makeBatchEv()],
      projectionEvidence: [makeProjEv(), makeProjEv({ warehouseId: WH_2 })],
      policy: makePolicy(),
    });
    assert.equal(res.valid, true);
    if (!res.valid) return;

    const rCross = res.value.records.find((r) => r.recordId === 'r-cross-prior')!;
    assert.ok(rCross.exceptionCodes.includes(AvailabilityExceptionCode.CrossScopePriorChain));
    assert.equal(rCross.primaryBucket, AvailabilityClassificationBucket.CustodyLocationException);

    const rVehRef = res.value.records.find((r) => r.recordId === 'r-wh-vehref')!;
    assert.ok(rVehRef.exceptionCodes.includes(AvailabilityExceptionCode.NonVehicleWithVehicleRef));

    const rTr = res.value.records.find((r) => r.recordId === 'r-tr-nom')!;
    assert.ok(rTr.exceptionCodes.includes(AvailabilityExceptionCode.InTransitMissingManifest));
    assert.ok(rTr.exceptionCodes.includes(AvailabilityExceptionCode.DispositionLocationMismatch));

    // Superseded custodyAssignment check when record is active leaf
    const supLeaf = classifyStockAvailability({
      expectedTenantId: TENANT_A,
      records: [
        makeRecord({
          recordId: asStockLocationCustodyRecordId('r-active-sup-asg'),
          custodyLink: {
            custodyAssignmentId: asCustodyAssignmentId('ca-1'),
            custodyRecordId: null,
            custodyChainId: null,
            custodyStage: null,
            custodian: assignments[0].custodian,
            vehicleRef: null,
            evidenceRefs: [],
          },
        }),
      ],
      locationNodes: locations,
      rawCustodyAssignments: assignments,
      batchEvidence: [makeBatchEv()],
      projectionEvidence: [makeProjEv()],
      policy: makePolicy(),
    });
    assert.equal(supLeaf.valid, true);
    if (supLeaf.valid) {
      assert.ok(supLeaf.value.records[0].exceptionCodes.includes(AvailabilityExceptionCode.SupersededCustodyAssignment));
      assert.ok(supLeaf.value.records[0].exceptionCodes.includes(AvailabilityExceptionCode.CustodyStageMismatch));
      assert.equal(supLeaf.value.totals.eligibleUnreservedQty, '0');
    }

    // Tracked OBS-CR-01..04 remain honestly marked open_upstream_in_c
    assert.equal(TRACKED_UPSTREAM_CR_OBSERVATIONS['OBS-CR-01'].status, 'open_upstream_in_c');
    assert.equal(TRACKED_UPSTREAM_CR_OBSERVATIONS['OBS-CR-02'].status, 'open_upstream_in_c');
    assert.equal(TRACKED_UPSTREAM_CR_OBSERVATIONS['OBS-CR-03'].status, 'open_upstream_in_c');
    assert.equal(TRACKED_UPSTREAM_CR_OBSERVATIONS['OBS-CR-04'].status, 'open_upstream_in_c');
  });

  it('6. rejects pre-netted basis, missing/conflicting businessDate, duplicate IDs, conflicting reservation state, baseUnitId conflicts, cross-tenant evidence, and BigInt overflow', () => {
    const locations = makeLocations();

    const preNetted = classifyStockAvailability({
      expectedTenantId: TENANT_A,
      records: [],
      locationNodes: locations,
      policy: { ...makePolicy(), allowPreNettedBasis: true },
    });
    assert.equal(preNetted.valid, false);
    if (!preNetted.valid) assert.equal(preNetted.code, AvailabilityClassificationErrorCode.PreNettedBasisForbidden);

    const noDate = classifyStockAvailability({
      expectedTenantId: TENANT_A,
      records: [],
      locationNodes: locations,
      policy: {
        expiryBoundaryPolicy: ExpiryBoundaryPolicy.OnOrAfter,
        expiryTrackingRequired: true,
        nearExpiryThresholdDays: 30,
        allowPreNettedBasis: false,
      },
    });
    assert.equal(noDate.valid, false);
    if (!noDate.valid) assert.equal(noDate.code, AvailabilityClassificationErrorCode.InvalidBusinessDate);

    // Conflicting businessDate vs timezone-derived businessTime
    const conflictDate = classifyStockAvailability({
      expectedTenantId: TENANT_A,
      records: [],
      locationNodes: locations,
      policy: makePolicy({
        businessDate: '2026-12-20',
        businessTime: { instantIso: '2026-12-21T02:00:00Z', timezone: 'Asia/Karachi' },
      }),
    });
    assert.equal(conflictDate.valid, false);
    if (!conflictDate.valid) assert.equal(conflictDate.code, AvailabilityClassificationErrorCode.InvalidBusinessDate);

    // Conflicting baseUnitId for same product (OBS-CR-02 defended in D)
    const unitConflict = classifyStockAvailability({
      expectedTenantId: TENANT_A,
      records: [
        makeRecord({ recordId: asStockLocationCustodyRecordId('u1'), position: makeBatchPosition(TENANT_A, BATCH_1, '2027-06-30', PROD_1, UNIT_EA) }),
        makeRecord({ recordId: asStockLocationCustodyRecordId('u2'), position: makeBatchPosition(TENANT_A, BATCH_2, '2027-07-30', PROD_1, UNIT_KG) }),
      ],
      locationNodes: locations,
      policy: makePolicy(),
    });
    assert.equal(unitConflict.valid, false);
    if (!unitConflict.valid) assert.equal(unitConflict.code, AvailabilityClassificationErrorCode.PositionConflict);

    // Duplicate reservation allocationId
    const dupAlloc = classifyStockAvailability({
      expectedTenantId: TENANT_A,
      records: [],
      locationNodes: locations,
      reservationAllocations: [makeResvAlloc(), makeResvAlloc({ remainingQty: '100' })],
      policy: makePolicy(),
    });
    assert.equal(dupAlloc.valid, false);
    if (!dupAlloc.valid) assert.equal(dupAlloc.code, AvailabilityClassificationErrorCode.DuplicateReservationAllocation);

    // Active allocation under terminal reservation
    const badResvState = classifyStockAvailability({
      expectedTenantId: TENANT_A,
      records: [],
      locationNodes: locations,
      reservationAllocations: [
        makeResvAlloc({
          reservationStatus: ReservationStatus.Released,
          allocationStatus: ReservationAllocationStatus.Active,
        }),
      ],
      policy: makePolicy(),
    });
    assert.equal(badResvState.valid, false);
    if (!badResvState.valid) assert.equal(badResvState.code, AvailabilityClassificationErrorCode.ConflictingReservationState);

    // Cross-tenant batch/projection/reservation/warehouseStatus rejected
    for (const badField of [
      { batchEvidence: [makeBatchEv({ tenantId: TENANT_B })] },
      { projectionEvidence: [makeProjEv({ tenantId: TENANT_B })] },
      { reservationAllocations: [makeResvAlloc({ tenantId: TENANT_B })] },
      { warehouseStatuses: [{ tenantId: TENANT_B, warehouseId: WH_1, status: WarehouseLifecycleStatus.Active }] },
    ]) {
      const r = classifyStockAvailability({
        expectedTenantId: TENANT_A,
        records: [],
        locationNodes: locations,
        policy: makePolicy(),
        ...badField,
      });
      assert.equal(r.valid, false);
      if (!r.valid) assert.equal(r.code, AvailabilityClassificationErrorCode.TenantMismatch);
    }

    // BigInt precision above Number.MAX_SAFE_INTEGER and overflow guard
    const bigPrec = classifyStockAvailability({
      expectedTenantId: TENANT_A,
      records: [
        makeRecord({ recordId: asStockLocationCustodyRecordId('bp1'), quantity: '9007199254740993' }),
        makeRecord({ recordId: asStockLocationCustodyRecordId('bp2'), quantity: '100' }),
      ],
      locationNodes: locations,
      batchEvidence: [makeBatchEv()],
      projectionEvidence: [makeProjEv()],
      policy: makePolicy(),
    });
    assert.equal(bigPrec.valid, true);
    if (bigPrec.valid) assert.equal(bigPrec.value.totals.eligibleUnreservedQty, '9007199254741093');

    const overflow = classifyStockAvailability({
      expectedTenantId: TENANT_A,
      records: [
        makeRecord({ recordId: asStockLocationCustodyRecordId('ov1'), quantity: MAX_INVENTORY_SCALED_QUANTITY.toString() }),
        makeRecord({ recordId: asStockLocationCustodyRecordId('ov2'), quantity: '1' }),
      ],
      locationNodes: locations,
      policy: makePolicy(),
    });
    assert.equal(overflow.valid, false);
    if (!overflow.valid) assert.equal(overflow.code, AvailabilityClassificationErrorCode.QuantityOverflow);
  });

  it('7. guards resolvedTenant across multi-tenant location hierarchies, exposes unresolved policies, and passes static purity guard', () => {
    const locationsA = makeLocations(TENANT_A);
    const locationsB = makeLocations(TENANT_B, '-b');

    const mixedLocs = classifyStockAvailability({
      records: [makeRecord({ tenantId: TENANT_A, locationId: asLocationId('loc-wh-1') })],
      locationNodes: [...locationsA, ...locationsB],
      batchEvidence: [makeBatchEv()],
      projectionEvidence: [makeProjEv()],
      policy: makePolicy(),
    });
    assert.equal(mixedLocs.valid, true);
    if (mixedLocs.valid) {
      assert.equal(mixedLocs.value.tenantId, null);
    }

    assert.ok(UNRESOLVED_AVAILABILITY_CLASSIFICATION_POLICY_DECISIONS.includes('warehouse_posting_activation'));
    assert.ok(UNRESOLVED_AVAILABILITY_CLASSIFICATION_POLICY_DECISIONS.includes('over_reserved_stock_handling_policy'));

    const raw = readFileSync('src/shared/availabilityClassificationContracts.ts', 'utf8');
    const code = raw.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    const forbidden = [
      'Date.now(',
      'Date.parse(',
      'parseFloat',
      'Math.round',
      'Math.floor',
      '.localeCompare(',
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
        `Forbidden token "${token}" found in availabilityClassificationContracts.ts`,
      );
    }
  });
});
