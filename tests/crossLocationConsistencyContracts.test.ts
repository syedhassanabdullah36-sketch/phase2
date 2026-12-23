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
  asExclusiveCustodyClaimId,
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
  BatchLifecycleStatus,
  createInitialAllocationDisposition,
  CrossLocationConsistencyErrorCode,
  CrossLocationConsistencyIssueCode,
  CustodyStage,
  ExpiryBoundaryPolicy,
  LocationType,
  MAX_INVENTORY_SCALED_QUANTITY,
  ReservationAllocationStatus,
  ReservationStatus,
  StockBucket,
  TRACKED_UPSTREAM_CR_OBSERVATIONS,
  TRACKED_UPSTREAM_DR_OBSERVATIONS,
  UNRESOLVED_CROSS_LOCATION_CONSISTENCY_POLICY_DECISIONS,
  validateCrossLocationStockConsistency,
  WarehouseLifecycleStatus,
  type ActorId,
  type ExclusiveCustodyClaim,
  type TenantId,
} from '../src/shared/index.ts';

const TENANT_A = 'tenant-a' as TenantId;
const TENANT_B = 'tenant-b' as TenantId;
const WH_1 = asWarehouseId('wh-lhr-01');
const WH_2 = asWarehouseId('wh-khi-01');
const WH_ORPHAN = asWarehouseId('wh-orphan-99');
const PROD_1 = asProductId('prod-01');
const PROD_2 = asProductId('prod-02');
const UNIT_EA = asUnitId('unit-ea');
const UNIT_KG = asUnitId('unit-kg');
const BATCH_1 = asBatchId('batch-01');
const BATCH_2 = asBatchId('batch-02');
const ACTOR_1 = 'actor-01' as ActorId;
const ACTOR_2 = 'actor-02' as ActorId;
const VEH_1 = asVehicleRefId('veh-01');
const MAN_1 = asDispatchManifestId('man-01');
const TR_1 = asTransitRefId('tr-01');
const TXF_1 = asTransferId('txf-01');
const LINE_1 = asTransferLineId('line-01');
const ALLOC_1 = asTransferAllocationId('alloc-01');

const LOC_NC = {
  isPersisted: false,
  isWarehouseRegistryRecord: false,
  grantsAccess: false,
  establishesCustody: false,
  establishesStockAvailability: false,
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
  'isReconciliationExecuted',
  'grantsAccess',
  'authorizesAdjustmentOrWriteOff',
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

function makeBatchPos(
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

function makeRecord(overrides: Record<string, unknown> = {}) {
  return {
    recordId: asStockLocationCustodyRecordId('slcr-01'),
    tenantId: TENANT_A,
    locationId: asLocationId('loc-wh-1'),
    warehouseAttribution: {
      mode: 'attributed' as const,
      warehouseRef: { tenantId: TENANT_A, warehouseId: WH_1 },
    },
    position: makeBatchPos(),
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
    remainingQty: '400',
    ...overrides,
  };
}

function makeCustodyPosition(expiryDate: string | null = '2027-06-30') {
  return {
    trackingMode: 'batch_tracked' as const,
    transferLineId: LINE_1,
    allocationId: ALLOC_1,
    productId: PROD_1,
    baseUnitId: UNIT_EA,
    batchId: BATCH_1,
    expiryDate,
  };
}

function makeCustodyEvidence() {
  return {
    evidenceId: asCustodyEvidenceId('ev-1'),
    evidenceType: 'dispatch_manifest' as const,
    referenceCode: 'SCAN-001',
    verifiedBy: ACTOR_1,
    verifiedAt: '2026-12-21T09:00:00Z',
  };
}

function makeDispositionSnap(dispatchedQty = '1000', expiryDate: string | null = '2027-06-30') {
  const res = createInitialAllocationDisposition({
    tenantId: TENANT_A,
    transferId: TXF_1,
    manifestId: MAN_1,
    position: makeCustodyPosition(expiryDate),
    dispatchedQty,
    evidenceRef: makeCustodyEvidence(),
    actorId: ACTOR_1,
    occurredAt: '2026-12-21T09:00:00Z',
  });
  assert.equal(res.valid, true);
  if (!res.valid) throw new Error('createInitialAllocationDisposition failed');
  return res.value;
}

describe('P3.7.3-E crossLocationConsistencyContracts', () => {
  it('1. validates consistent multi-location stock matching fresh reference balances with exact BigInt conservation and deep freeze', () => {
    const input = {
      expectedTenantId: TENANT_A,
      classificationInput: {
        expectedTenantId: TENANT_A,
        records: [
          makeRecord({ recordId: asStockLocationCustodyRecordId('r-w1'), quantity: '1000' }),
          makeRecord({
            recordId: asStockLocationCustodyRecordId('r-w2'),
            locationId: asLocationId('loc-wh-2'),
            warehouseAttribution: { mode: 'attributed', warehouseRef: { tenantId: TENANT_A, warehouseId: WH_2 } },
            quantity: '600',
          }),
        ],
        locationNodes: makeLocations(),
        batchEvidence: [makeBatchEv()],
        projectionEvidence: [makeProjEv(), makeProjEv({ warehouseId: WH_2 })],
        warehouseStatuses: [
          { tenantId: TENANT_A, warehouseId: WH_1, status: WarehouseLifecycleStatus.Active },
          { tenantId: TENANT_A, warehouseId: WH_2, status: WarehouseLifecycleStatus.Active },
        ],
        reservationAllocations: [makeResvAlloc({ remainingQty: '400' })],
        policy: makePolicy(),
      },
      referenceBalances: [
        {
          tenantId: TENANT_A,
          warehouseScope: 'attributed' as const,
          warehouseId: WH_1,
          productId: PROD_1,
          baseUnitId: UNIT_EA,
          trackingMode: 'batch_tracked' as const,
          batchId: BATCH_1,
          expectedQty: '1000',
          freshnessStatus: 'fresh' as const,
          completenessStatus: 'complete' as const,
        },
        {
          tenantId: TENANT_A,
          warehouseScope: 'attributed' as const,
          warehouseId: WH_2,
          productId: PROD_1,
          baseUnitId: UNIT_EA,
          trackingMode: 'batch_tracked' as const,
          batchId: BATCH_1,
          expectedQty: '600',
          freshnessStatus: 'fresh' as const,
          completenessStatus: 'complete' as const,
        },
      ],
    };
    const callerBefore = JSON.stringify(input);

    const r1 = validateCrossLocationStockConsistency(input);
    const r2 = validateCrossLocationStockConsistency({
      ...input,
      classificationInput: {
        ...input.classificationInput,
        records: [...input.classificationInput.records].reverse(),
      },
      referenceBalances: [...input.referenceBalances].reverse(),
    });

    assert.equal(r1.valid, true);
    assert.equal(r2.valid, true);
    if (!r1.valid || !r2.valid) return;

    assert.deepEqual(r1.value, r2.value);
    assert.equal(JSON.stringify(input), callerBefore);
    assert.equal(r1.value.status, 'consistent');
    assert.equal(r1.value.conservationVerified, true);
    assert.equal(r1.value.doubleCountingDetected, false);
    assert.equal(r1.value.referenceComparisonPerformed, true);
    assert.equal(r1.value.totals.totalObservedQty, '1600');
    assert.equal(r1.value.totals.totalReferenceQty, '1600');
    assert.equal(r1.value.totals.totalDeltaVsReferenceQty, '0');
    assert.equal(r1.value.totals.totalEligibleUnreservedQty, '1200');
    assert.equal(r1.value.totals.totalActiveReservedQty, '400');
    assert.equal(r1.value.issues.length, 0);

    for (const k of NON_CLAIM_KEYS) {
      assert.equal(r1.value[k], false);
      assert.equal(r1.value.positionReconciliations[0][k], false);
    }

    assert.equal(Object.isFrozen(r1.value), true);
    assert.equal(Object.isFrozen(r1.value.totals), true);
    assert.equal(Object.isFrozen(r1.value.positionReconciliations), true);
    assert.equal(Object.isFrozen(r1.value.issues), true);
    assert.equal(Object.isFrozen(r1.value.trackedUpstreamCrObservations), true);
    assert.equal(Object.isFrozen(r1.value.trackedUpstreamDrObservations), true);
  });

  it('2. detects duplicate stock claims across locations, duplicate custodyRecordId, and exclusive custody claim conflicts via P3.7.2-B', () => {
    const snap = makeDispositionSnap('1000');
    const sharedCustodyRecordId = asCustodyRecordId('cust-rec-dup');
    const custA = {
      kind: 'human_actor' as const,
      tenantId: TENANT_A,
      custodianRefId: asCustodianRefId('ch-1'),
      actorId: ACTOR_1,
      displayName: 'Amina',
    };
    const custB = {
      kind: 'human_actor' as const,
      tenantId: TENANT_A,
      custodianRefId: asCustodianRefId('ch-2'),
      actorId: ACTOR_2,
      displayName: 'Bilal',
    };

    const exclusiveClaims: ExclusiveCustodyClaim[] = [
      {
        claimId: asExclusiveCustodyClaimId('clm-1'),
        tenantId: TENANT_A,
        transferId: TXF_1,
        position: makeCustodyPosition(),
        custodian: custA,
        location: { kind: 'origin_warehouse', warehouse: { tenantId: TENANT_A, warehouseId: WH_1 } },
        vehicleRef: null,
        claimedQty: '600',
        exclusive: true,
        custodyRecordId: sharedCustodyRecordId,
      },
      {
        claimId: asExclusiveCustodyClaimId('clm-2'),
        tenantId: TENANT_A,
        transferId: TXF_1,
        position: makeCustodyPosition(),
        custodian: custB,
        location: { kind: 'destination_warehouse', warehouse: { tenantId: TENANT_A, warehouseId: WH_2 } },
        vehicleRef: null,
        claimedQty: '600',
        exclusive: true,
        custodyRecordId: sharedCustodyRecordId,
      },
    ];

    const res = validateCrossLocationStockConsistency({
      expectedTenantId: TENANT_A,
      classificationInput: {
        expectedTenantId: TENANT_A,
        records: [
          makeRecord({
            recordId: asStockLocationCustodyRecordId('dup-tr'),
            locationId: asLocationId('loc-tr-1'),
            warehouseAttribution: null,
            quantity: '700',
            custodyLink: {
              custodyAssignmentId: asCustodyAssignmentId('ca-1'),
              custodyRecordId: sharedCustodyRecordId,
              custodyChainId: asCustodyChainId('chain-01'),
              custodyStage: CustodyStage.InCarrierCustody,
              custodian: custA,
              vehicleRef: null,
              evidenceRefs: [],
            },
            transferTrace: {
              transferId: TXF_1,
              manifestId: MAN_1,
              custodyPosition: makeCustodyPosition(),
              dispositionBucket: 'in_transit_unreceived',
            },
          }),
          makeRecord({
            recordId: asStockLocationCustodyRecordId('dup-veh'),
            locationId: asLocationId('loc-veh-1'),
            warehouseAttribution: null,
            quantity: '500',
            custodyLink: {
              custodyAssignmentId: asCustodyAssignmentId('ca-2'),
              custodyRecordId: sharedCustodyRecordId,
              custodyChainId: asCustodyChainId('chain-01'),
              custodyStage: CustodyStage.InVehicleCustody,
              custodian: custB,
              vehicleRef: { tenantId: TENANT_A, vehicleRefId: VEH_1, vehicleCode: 'VAN-01' },
              evidenceRefs: [],
            },
            transferTrace: {
              transferId: TXF_1,
              manifestId: MAN_1,
              custodyPosition: makeCustodyPosition(),
              dispositionBucket: 'in_transit_unreceived',
            },
          }),
        ],
        locationNodes: makeLocations(),
        policy: makePolicy(),
      },
      dispositionSnapshots: [snap],
      exclusiveClaims,
    });

    assert.equal(res.valid, true);
    if (!res.valid) return;
    assert.equal(res.value.status, 'inconsistent');
    assert.equal(res.value.doubleCountingDetected, true);
    assert.equal(res.value.conservationVerified, false);

    const codes = new Set(res.value.issues.map((i) => i.code));
    assert.ok(codes.has(CrossLocationConsistencyIssueCode.ExclusiveCustodyClaimConflict));
    assert.ok(codes.has(CrossLocationConsistencyIssueCode.DuplicateCustodyRecordAcrossLocations));
    assert.ok(codes.has(CrossLocationConsistencyIssueCode.DuplicateStockClaimAcrossLocations));
    assert.ok(codes.has(CrossLocationConsistencyIssueCode.DispositionQuantityExceeded));
    assert.ok(codes.has(CrossLocationConsistencyIssueCode.DispositionBucketQuantityExceeded));
    assert.equal(res.value.transferAllocationChecks[0].deltaVsDispatchedQty, '200');
  });

  it('3. surfaces OBS-DR-01 suppressed prior warehouse quantity and detects orphaned warehouse, claim, reservation, and disposition references', () => {
    const orphanClaim: ExclusiveCustodyClaim = {
      claimId: asExclusiveCustodyClaimId('clm-orphan'),
      tenantId: TENANT_A,
      transferId: TXF_1,
      position: makeCustodyPosition(),
      custodian: {
        kind: 'human_actor',
        tenantId: TENANT_A,
        custodianRefId: asCustodianRefId('ch-9'),
        actorId: ACTOR_1,
        displayName: 'Nadia',
      },
      location: { kind: 'origin_warehouse', warehouse: { tenantId: TENANT_A, warehouseId: WH_1 } },
      vehicleRef: null,
      claimedQty: '100',
      exclusive: true,
      custodyRecordId: asCustodyRecordId('cust-missing'),
    };

    const res = validateCrossLocationStockConsistency({
      expectedTenantId: TENANT_A,
      classificationInput: {
        expectedTenantId: TENANT_A,
        records: [
          makeRecord({ recordId: asStockLocationCustodyRecordId('r-wh1'), quantity: '1000' }),
          makeRecord({
            recordId: asStockLocationCustodyRecordId('r-wh2'),
            locationId: asLocationId('loc-wh-2'),
            warehouseAttribution: { mode: 'attributed', warehouseRef: { tenantId: TENANT_A, warehouseId: WH_2 } },
            quantity: '200',
            priorRecordId: asStockLocationCustodyRecordId('r-wh1'),
          }),
        ],
        locationNodes: makeLocations(),
        batchEvidence: [makeBatchEv()],
        projectionEvidence: [
          makeProjEv(),
          makeProjEv({ warehouseId: WH_2 }),
          makeProjEv({ warehouseId: WH_ORPHAN }),
        ],
        warehouseStatuses: [{ tenantId: TENANT_A, warehouseId: WH_ORPHAN, status: WarehouseLifecycleStatus.Active }],
        reservationAllocations: [
          makeResvAlloc({
            warehouseId: WH_1,
            productId: PROD_2,
            trackingMode: 'non_batch',
            batchId: null,
            remainingQty: '300',
          }),
        ],
        policy: makePolicy(),
      },
      dispositionSnapshots: [makeDispositionSnap('500')],
      exclusiveClaims: [orphanClaim],
    });

    assert.equal(res.valid, true);
    if (!res.valid) return;
    assert.equal(res.value.status, 'inconsistent');
    assert.equal(res.value.conservationVerified, false);
    assert.equal(res.value.totals.totalSuppressedPriorQty, '1000');

    const codes = new Set(res.value.issues.map((i) => i.code));
    assert.ok(codes.has(CrossLocationConsistencyIssueCode.CrossScopePriorChainSuppressedQty));
    assert.ok(codes.has(CrossLocationConsistencyIssueCode.OrphanedWarehouseReference));
    assert.ok(codes.has(CrossLocationConsistencyIssueCode.OrphanedExclusiveClaim));
    assert.ok(codes.has(CrossLocationConsistencyIssueCode.OrphanedReservationReference));
    assert.ok(codes.has(CrossLocationConsistencyIssueCode.OrphanedDispositionSnapshot));

    const wh1Recon = res.value.positionReconciliations.find((p) => p.warehouseId === WH_1 && p.productId === PROD_1)!;
    assert.equal(wh1Recon.suppressedPriorQty, '1000');
    assert.equal(wh1Recon.conservationVerified, false);
  });

  it('4. detects OBS-DR-02 expiry metadata mismatches and OBS-DR-03 zero-qty active reservations, trackingMode conflicts, and multi-tenant resolvedTenant', () => {
    // (a) Orphan expired batch + zero-qty active reservation + non_batch vs batch_tracked conflict
    const rA = validateCrossLocationStockConsistency({
      expectedTenantId: TENANT_A,
      classificationInput: {
        expectedTenantId: TENANT_A,
        records: [
          makeRecord({
            recordId: asStockLocationCustodyRecordId('nb-p1'),
            position: {
              trackingMode: 'non_batch',
              tenantId: TENANT_A,
              productId: PROD_1,
              baseUnitId: UNIT_EA,
              batchId: null,
              expiryDate: null,
            },
          }),
        ],
        locationNodes: makeLocations(),
        batchEvidence: [makeBatchEv({ expiryDate: '2026-12-01' })],
        projectionEvidence: [makeProjEv({ trackingMode: 'non_batch', batchId: null })],
        reservationAllocations: [
          makeResvAlloc({ remainingQty: '200' }),
          makeResvAlloc({
            reservationId: asReservationId('res-zero'),
            allocationId: asReservationAllocationId('ra-zero'),
            remainingQty: '0',
          }),
        ],
        policy: makePolicy({ businessDate: '2026-12-21' }),
      },
    });
    assert.equal(rA.valid, true);
    if (rA.valid) {
      const codes = new Set(rA.value.issues.map((i) => i.code));
      assert.ok(codes.has(CrossLocationConsistencyIssueCode.OrphanReservationExpiryMetadataMismatch));
      assert.ok(codes.has(CrossLocationConsistencyIssueCode.ZeroQtyActiveReservation));
      assert.ok(codes.has(CrossLocationConsistencyIssueCode.TrackingModeConflict));
    }

    // (b) Reservation + batch_tracked record WITHOUT batchEvidence -> position expiry metadata drift
    const rB = validateCrossLocationStockConsistency({
      expectedTenantId: TENANT_A,
      classificationInput: {
        expectedTenantId: TENANT_A,
        records: [makeRecord({ position: makeBatchPos(TENANT_A, BATCH_1, '2027-06-30') })],
        locationNodes: makeLocations(),
        projectionEvidence: [makeProjEv()],
        reservationAllocations: [makeResvAlloc({ remainingQty: '100' })],
        policy: makePolicy(),
      },
    });
    assert.equal(rB.valid, true);
    if (rB.valid) {
      const codes = new Set(rB.value.issues.map((i) => i.code));
      assert.ok(codes.has(CrossLocationConsistencyIssueCode.PositionExpiryMetadataDrift));
      assert.ok(codes.has(CrossLocationConsistencyIssueCode.MissingBatchEvidence));
    }

    // (c) Multi-tenant unresolved reservation without expectedTenantId keeps snapshot.tenantId null
    const rC = validateCrossLocationStockConsistency({
      classificationInput: {
        records: [makeRecord({ tenantId: TENANT_A })],
        locationNodes: makeLocations(TENANT_A),
        batchEvidence: [makeBatchEv({ tenantId: TENANT_A })],
        projectionEvidence: [makeProjEv({ tenantId: TENANT_A })],
        reservationAllocations: [
          makeResvAlloc({
            tenantId: TENANT_B,
            warehouseScope: 'unresolved',
            warehouseId: null,
            remainingQty: '100',
          }),
        ],
        policy: makePolicy(),
      },
    });
    assert.equal(rC.valid, true);
    if (rC.valid) {
      assert.equal(rC.value.tenantId, null);
      assert.ok(rC.value.issues.some((i) => i.code === CrossLocationConsistencyIssueCode.TenantConsistencyMismatch));
    }
  });

  it('5. flags reference balance drift (signed exact BigInt), stale/missing/incomplete references, and isolates legacy_unassigned stock', () => {
    const res = validateCrossLocationStockConsistency({
      expectedTenantId: TENANT_A,
      classificationInput: {
        expectedTenantId: TENANT_A,
        records: [
          makeRecord({ recordId: asStockLocationCustodyRecordId('r-wh'), quantity: '900' }),
          makeRecord({
            recordId: asStockLocationCustodyRecordId('r-leg'),
            locationId: asLocationId('loc-leg-1'),
            warehouseAttribution: { mode: 'legacy_unassigned', warehouseRef: null },
            quantity: '150',
          }),
        ],
        locationNodes: makeLocations(),
        batchEvidence: [makeBatchEv()],
        projectionEvidence: [makeProjEv({ freshnessStatus: 'stale_behind', completenessStatus: 'incomplete_missing_projection' })],
        policy: makePolicy(),
      },
      referenceBalances: [
        {
          tenantId: TENANT_A,
          warehouseScope: 'attributed',
          warehouseId: WH_1,
          productId: PROD_1,
          baseUnitId: UNIT_EA,
          trackingMode: 'batch_tracked',
          batchId: BATCH_1,
          expectedQty: '1000',
          freshnessStatus: 'stale_behind',
          completenessStatus: 'incomplete_missing_projection',
        },
        {
          tenantId: TENANT_A,
          warehouseScope: 'attributed',
          warehouseId: WH_2,
          productId: PROD_1,
          baseUnitId: UNIT_EA,
          trackingMode: 'batch_tracked',
          batchId: BATCH_1,
          expectedQty: '250',
          freshnessStatus: 'missing_projection',
          completenessStatus: 'unverified',
        },
      ],
    });

    assert.equal(res.valid, true);
    if (!res.valid) return;
    assert.equal(res.value.status, 'inconsistent');
    assert.equal(res.value.totals.totalObservedQty, '1050');
    assert.equal(res.value.totals.totalReferenceQty, '1250');
    assert.equal(res.value.totals.totalDeltaVsReferenceQty, '-350');
    assert.equal(res.value.totals.totalLegacyUnassignedQty, '150');

    const codes = new Set(res.value.issues.map((i) => i.code));
    assert.ok(codes.has(CrossLocationConsistencyIssueCode.ReferenceBalanceMismatch));
    assert.ok(codes.has(CrossLocationConsistencyIssueCode.StaleReferenceBalance));
    assert.ok(codes.has(CrossLocationConsistencyIssueCode.MissingReferenceBalance));
    assert.ok(codes.has(CrossLocationConsistencyIssueCode.IncompleteReferenceBalance));
    assert.ok(codes.has(CrossLocationConsistencyIssueCode.StaleOrMissingProjectionEvidence));
    assert.ok(codes.has(CrossLocationConsistencyIssueCode.LegacyUnassignedStockPresent));
  });

  it('6. rejects unknown fields, cross-tenant evidence, duplicate reference balances, invalid/overflow quantities, and class instances', () => {
    const base = {
      expectedTenantId: TENANT_A,
      classificationInput: {
        expectedTenantId: TENANT_A,
        records: [],
        locationNodes: makeLocations(),
        policy: makePolicy(),
      },
    };

    const unk = validateCrossLocationStockConsistency({ ...base, extra: true });
    assert.equal(unk.valid, false);
    if (!unk.valid) assert.equal(unk.code, CrossLocationConsistencyErrorCode.UnknownField);

    const tenantConflict = validateCrossLocationStockConsistency({
      expectedTenantId: TENANT_A,
      classificationInput: { ...base.classificationInput, expectedTenantId: TENANT_B },
    });
    assert.equal(tenantConflict.valid, false);
    if (!tenantConflict.valid) assert.equal(tenantConflict.code, CrossLocationConsistencyErrorCode.TenantMismatch);

    const crossTenantRef = validateCrossLocationStockConsistency({
      ...base,
      referenceBalances: [
        {
          tenantId: TENANT_B,
          warehouseScope: 'attributed',
          warehouseId: WH_1,
          productId: PROD_1,
          baseUnitId: UNIT_EA,
          trackingMode: 'batch_tracked',
          batchId: BATCH_1,
          expectedQty: '10',
          freshnessStatus: 'fresh',
          completenessStatus: 'complete',
        },
      ],
    });
    assert.equal(crossTenantRef.valid, false);
    if (!crossTenantRef.valid) assert.equal(crossTenantRef.code, CrossLocationConsistencyErrorCode.TenantMismatch);

    const dupRefEntry = {
      tenantId: TENANT_A,
      warehouseScope: 'attributed' as const,
      warehouseId: WH_1,
      productId: PROD_1,
      baseUnitId: UNIT_EA,
      trackingMode: 'batch_tracked' as const,
      batchId: BATCH_1,
      expectedQty: '10',
      freshnessStatus: 'fresh' as const,
      completenessStatus: 'complete' as const,
    };
    const dupRef = validateCrossLocationStockConsistency({ ...base, referenceBalances: [dupRefEntry, dupRefEntry] });
    assert.equal(dupRef.valid, false);
    if (!dupRef.valid) assert.equal(dupRef.code, CrossLocationConsistencyErrorCode.DuplicateReferenceBalance);

    const badQty = validateCrossLocationStockConsistency({
      ...base,
      referenceBalances: [{ ...dupRefEntry, expectedQty: '-5' }],
    });
    assert.equal(badQty.valid, false);
    if (!badQty.valid) assert.equal(badQty.code, CrossLocationConsistencyErrorCode.InvalidQuantity);

    const overflowRef = validateCrossLocationStockConsistency({
      expectedTenantId: TENANT_A,
      classificationInput: {
        expectedTenantId: TENANT_A,
        records: [],
        locationNodes: makeLocations(),
        policy: makePolicy(),
      },
      referenceBalances: [
        { ...dupRefEntry, expectedQty: MAX_INVENTORY_SCALED_QUANTITY.toString() },
        { ...dupRefEntry, warehouseId: WH_2, expectedQty: '1' },
      ],
    });
    assert.equal(overflowRef.valid, false);
    if (!overflowRef.valid) assert.equal(overflowRef.code, CrossLocationConsistencyErrorCode.QuantityOverflow);

    class BadInput {}
    const cls = validateCrossLocationStockConsistency(new BadInput());
    assert.equal(cls.valid, false);
    if (!cls.valid) assert.equal(cls.code, CrossLocationConsistencyErrorCode.ValidationError);

    const nullProto = Object.assign(Object.create(null), base);
    assert.equal(validateCrossLocationStockConsistency(nullProto).valid, true);

    const malformedClaim = validateCrossLocationStockConsistency({
      classificationInput: { records: [], locationNodes: makeLocations(), policy: makePolicy() },
      exclusiveClaims: [null],
    });
    assert.equal(malformedClaim.valid, false);
    if (!malformedClaim.valid) assert.equal(malformedClaim.code, CrossLocationConsistencyErrorCode.ExclusiveClaimInvalid);
  });

  it('7. preserves cross-batch expiry consistency, baseUnitId checks across reference balances, and detects disposition shortfall', () => {
    const res = validateCrossLocationStockConsistency({
      expectedTenantId: TENANT_A,
      classificationInput: {
        expectedTenantId: TENANT_A,
        records: [
          makeRecord({
            recordId: asStockLocationCustodyRecordId('tr-short'),
            locationId: asLocationId('loc-tr-1'),
            warehouseAttribution: null,
            quantity: '600',
            transferTrace: {
              transferId: TXF_1,
              manifestId: MAN_1,
              custodyPosition: makeCustodyPosition('2027-06-30'),
              dispositionBucket: 'in_transit_unreceived',
            },
          }),
        ],
        locationNodes: makeLocations(),
        policy: makePolicy(),
      },
      dispositionSnapshots: [makeDispositionSnap('1000', '2027-06-30')],
      referenceBalances: [
        {
          tenantId: TENANT_A,
          warehouseScope: 'attributed',
          warehouseId: WH_1,
          productId: PROD_1,
          baseUnitId: UNIT_KG,
          trackingMode: 'batch_tracked',
          batchId: BATCH_2,
          expectedQty: '0',
          freshnessStatus: 'fresh',
          completenessStatus: 'complete',
        },
      ],
    });

    assert.equal(res.valid, true);
    if (!res.valid) return;
    const codes = new Set(res.value.issues.map((i) => i.code));
    assert.ok(codes.has(CrossLocationConsistencyIssueCode.DispositionQuantityShortfall));
    assert.ok(codes.has(CrossLocationConsistencyIssueCode.CrossLocationBaseUnitConflict));
    assert.equal(res.value.transferAllocationChecks[0].deltaVsDispatchedQty, '-400');
  });

  it('8. keeps OBS-CR-01..04 and OBS-DR-01..04 honestly open, exposes unresolved policies, and passes static purity guard', () => {
    for (const id of ['OBS-CR-01', 'OBS-CR-02', 'OBS-CR-03', 'OBS-CR-04'] as const) {
      assert.equal(TRACKED_UPSTREAM_CR_OBSERVATIONS[id].status, 'open_upstream_in_c');
    }
    for (const id of ['OBS-DR-01', 'OBS-DR-02', 'OBS-DR-03', 'OBS-DR-04'] as const) {
      assert.equal(TRACKED_UPSTREAM_DR_OBSERVATIONS[id].status, 'open_upstream_in_d');
    }
    assert.ok(UNRESOLVED_CROSS_LOCATION_CONSISTENCY_POLICY_DECISIONS.includes('warehouse_posting_activation'));
    assert.ok(UNRESOLVED_CROSS_LOCATION_CONSISTENCY_POLICY_DECISIONS.includes('cross_location_stock_split_policy'));

    const raw = readFileSync('src/shared/crossLocationConsistencyContracts.ts', 'utf8');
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
      assert.equal(code.includes(token), false, `Forbidden token "${token}" found`);
    }
  });

  it('9. [E-01] rejects malformed exclusiveClaims (class instance, null position, unknown field, non-positive qty, exclusive!==true, bad custodian/location) without uncaught exceptions', () => {
    const base = {
      classificationInput: {
        records: [],
        locationNodes: makeLocations(),
        policy: makePolicy(),
      },
    };
    const validClaim: ExclusiveCustodyClaim = {
      claimId: asExclusiveCustodyClaimId('clm-ok'),
      tenantId: TENANT_A,
      transferId: TXF_1,
      position: makeCustodyPosition(),
      custodian: {
        kind: 'human_actor',
        tenantId: TENANT_A,
        custodianRefId: asCustodianRefId('ch-ok'),
        actorId: ACTOR_1,
        displayName: 'Amina',
      },
      location: { kind: 'origin_warehouse', warehouse: { tenantId: TENANT_A, warehouseId: WH_1 } },
      vehicleRef: null,
      claimedQty: '10',
      exclusive: true,
      custodyRecordId: asCustodyRecordId('cust-ok'),
    };

    class FakeClaim {
      tenantId = TENANT_A;
    }

    const rClass = validateCrossLocationStockConsistency({ ...base, exclusiveClaims: [new FakeClaim()] });
    assert.equal(rClass.valid, false);
    if (!rClass.valid) assert.equal(rClass.code, CrossLocationConsistencyErrorCode.ExclusiveClaimInvalid);

    const rNullPos = validateCrossLocationStockConsistency({
      ...base,
      exclusiveClaims: [{ ...validClaim, position: null }],
    });
    assert.equal(rNullPos.valid, false);
    if (!rNullPos.valid) assert.equal(rNullPos.code, CrossLocationConsistencyErrorCode.ExclusiveClaimInvalid);

    const rUnknown = validateCrossLocationStockConsistency({
      ...base,
      exclusiveClaims: [{ ...validClaim, extraField: 'nope' }],
    });
    assert.equal(rUnknown.valid, false);
    if (!rUnknown.valid) assert.equal(rUnknown.code, CrossLocationConsistencyErrorCode.UnknownField);

    const rZeroQty = validateCrossLocationStockConsistency({
      ...base,
      exclusiveClaims: [{ ...validClaim, claimedQty: '0' }],
    });
    assert.equal(rZeroQty.valid, false);
    if (!rZeroQty.valid) assert.equal(rZeroQty.code, CrossLocationConsistencyErrorCode.ExclusiveClaimInvalid);

    const rNotExcl = validateCrossLocationStockConsistency({
      ...base,
      exclusiveClaims: [{ ...validClaim, exclusive: false }],
    });
    assert.equal(rNotExcl.valid, false);
    if (!rNotExcl.valid) assert.equal(rNotExcl.code, CrossLocationConsistencyErrorCode.ExclusiveClaimInvalid);

    const rBadVeh = validateCrossLocationStockConsistency({
      ...base,
      exclusiveClaims: [{ ...validClaim, vehicleRef: 'veh-string' }],
    });
    assert.equal(rBadVeh.valid, false);
    if (!rBadVeh.valid) assert.equal(rBadVeh.code, CrossLocationConsistencyErrorCode.ExclusiveClaimInvalid);

    const rBadLoc = validateCrossLocationStockConsistency({
      ...base,
      exclusiveClaims: [{ ...validClaim, location: { kind: 'origin_warehouse', warehouse: { tenantId: TENANT_B, warehouseId: WH_1 } } }],
    });
    assert.equal(rBadLoc.valid, false);
    if (!rBadLoc.valid) assert.equal(rBadLoc.code, CrossLocationConsistencyErrorCode.ExclusiveClaimInvalid);

    const rNullProto = validateCrossLocationStockConsistency({
      ...base,
      exclusiveClaims: [Object.assign(Object.create(null), validClaim)],
    });
    assert.equal(rNullProto.valid, true);
  });

  it('10. [E-02] prevents transfer-allocation key collisions across distinct products, batches, and units in snapshots and active traces', () => {
    const posP1B1 = {
      trackingMode: 'batch_tracked' as const,
      transferLineId: LINE_1,
      allocationId: ALLOC_1,
      productId: PROD_1,
      baseUnitId: UNIT_EA,
      batchId: BATCH_1,
      expiryDate: '2027-06-30',
    };
    const posP2B2 = {
      trackingMode: 'batch_tracked' as const,
      transferLineId: LINE_1,
      allocationId: ALLOC_1,
      productId: PROD_2,
      baseUnitId: UNIT_EA,
      batchId: BATCH_2,
      expiryDate: '2027-06-30',
    };
    const posP1B2UnitKg = {
      trackingMode: 'batch_tracked' as const,
      transferLineId: LINE_1,
      allocationId: ALLOC_1,
      productId: PROD_1,
      baseUnitId: UNIT_KG,
      batchId: BATCH_2,
      expiryDate: '2027-06-30',
    };

    const mkSnapFor = (position: typeof posP1B1, qty: string) => {
      const r = createInitialAllocationDisposition({
        tenantId: TENANT_A,
        transferId: TXF_1,
        manifestId: MAN_1,
        position,
        dispatchedQty: qty,
        evidenceRef: makeCustodyEvidence(),
        actorId: ACTOR_1,
        occurredAt: '2026-12-21T09:00:00Z',
      });
      assert.equal(r.valid, true);
      if (!r.valid) throw new Error('createInitialAllocationDisposition failed');
      return r.value;
    };

    // (a) Distinct snapshots sharing (tenantId, transferId, transferLineId, allocationId) must NOT overwrite each other.
    const rSnaps = validateCrossLocationStockConsistency({
      expectedTenantId: TENANT_A,
      classificationInput: { expectedTenantId: TENANT_A, records: [], locationNodes: makeLocations(), policy: makePolicy() },
      dispositionSnapshots: [mkSnapFor(posP1B1, '100'), mkSnapFor(posP2B2, '500')],
    });
    assert.equal(rSnaps.valid, true);
    if (rSnaps.valid) {
      assert.equal(rSnaps.value.transferAllocationChecks.length, 2);
      const dispByProd = new Map(rSnaps.value.transferAllocationChecks.map((c) => [c.productId, c.dispatchedQty]));
      assert.equal(dispByProd.get(PROD_1), '100');
      assert.equal(dispByProd.get(PROD_2), '500');
    }

    // (b) Distinct active trace records sharing (tenantId, transferId, transferLineId, allocationId) must NOT sum into false consistency.
    const rTraces = validateCrossLocationStockConsistency({
      expectedTenantId: TENANT_A,
      classificationInput: {
        expectedTenantId: TENANT_A,
        records: [
          makeRecord({
            recordId: asStockLocationCustodyRecordId('tr-p1b1'),
            locationId: asLocationId('loc-tr-1'),
            warehouseAttribution: null,
            quantity: '60',
            position: makeBatchPos(TENANT_A, BATCH_1, '2027-06-30', PROD_1, UNIT_EA),
            transferTrace: { transferId: TXF_1, manifestId: MAN_1, custodyPosition: posP1B1, dispositionBucket: 'in_transit_unreceived' },
          }),
          makeRecord({
            recordId: asStockLocationCustodyRecordId('tr-p2b2'),
            locationId: asLocationId('loc-veh-1'),
            warehouseAttribution: null,
            quantity: '40',
            position: makeBatchPos(TENANT_A, BATCH_2, '2027-06-30', PROD_2, UNIT_EA),
            transferTrace: { transferId: TXF_1, manifestId: MAN_1, custodyPosition: posP2B2, dispositionBucket: 'in_transit_unreceived' },
          }),
        ],
        locationNodes: makeLocations(),
        policy: makePolicy(),
      },
      dispositionSnapshots: [mkSnapFor(posP1B1, '100')],
    });
    assert.equal(rTraces.valid, true);
    if (rTraces.valid) {
      assert.equal(rTraces.value.status, 'inconsistent');
      assert.equal(rTraces.value.conservationVerified, false);
      assert.equal(rTraces.value.transferAllocationChecks.length, 2);
      const p1Check = rTraces.value.transferAllocationChecks.find((c) => c.productId === PROD_1)!;
      const p2Check = rTraces.value.transferAllocationChecks.find((c) => c.productId === PROD_2)!;
      assert.equal(p1Check.tracedQtyAcrossLocations, '60');
      assert.equal(p1Check.deltaVsDispatchedQty, '-40');
      assert.equal(p2Check.tracedQtyAcrossLocations, '40');
      assert.equal(p2Check.dispatchedQty, null);
    }

    // (c) Same productId/transferLineId/allocationId differing only in baseUnitId/batchId remain distinct.
    const rUnits = validateCrossLocationStockConsistency({
      expectedTenantId: TENANT_A,
      classificationInput: { expectedTenantId: TENANT_A, records: [], locationNodes: makeLocations(), policy: makePolicy() },
      dispositionSnapshots: [mkSnapFor(posP1B1, '10'), mkSnapFor(posP1B2UnitKg, '20')],
    });
    assert.equal(rUnits.valid, true);
    if (rUnits.valid) {
      assert.equal(rUnits.value.transferAllocationChecks.length, 2);
    }
  });

  it('11. [E-03] emits all five lifted D exceptions into snapshot.issues and sets hasCrossLocationDuplicate accurately on affected positions', () => {
    const custA = {
      kind: 'human_actor' as const,
      tenantId: TENANT_A,
      custodianRefId: asCustodianRefId('cu-e03'),
      actorId: ACTOR_1,
      displayName: 'Amina',
    };

    // (a) NonVehicleWithVehicleRef & InTransitMissingManifest must make snapshot.status 'inconsistent' and appear in snapshot.issues.
    const r1 = validateCrossLocationStockConsistency({
      expectedTenantId: TENANT_A,
      classificationInput: {
        expectedTenantId: TENANT_A,
        records: [
          makeRecord({
            recordId: asStockLocationCustodyRecordId('r-nonveh'),
            custodyLink: {
              custodyAssignmentId: asCustodyAssignmentId('ca-nv'),
              custodyRecordId: asCustodyRecordId('cr-nv'),
              custodyChainId: asCustodyChainId('ch-nv'),
              custodyStage: CustodyStage.StagedAtOrigin,
              custodian: custA,
              vehicleRef: { tenantId: TENANT_A, vehicleRefId: VEH_1, vehicleCode: 'VAN-01' },
              evidenceRefs: [],
            },
          }),
          makeRecord({
            recordId: asStockLocationCustodyRecordId('r-tr-noman'),
            locationId: asLocationId('loc-tr-1'),
            warehouseAttribution: null,
            position: makeBatchPos(TENANT_A, BATCH_2, '2027-06-30', PROD_2),
            transferTrace: {
              transferId: TXF_1,
              manifestId: null,
              custodyPosition: {
                trackingMode: 'batch_tracked',
                transferLineId: LINE_1,
                allocationId: ALLOC_1,
                productId: PROD_2,
                baseUnitId: UNIT_EA,
                batchId: BATCH_2,
                expiryDate: '2027-06-30',
              },
              dispositionBucket: 'in_transit_unreceived',
            },
          }),
        ],
        locationNodes: makeLocations(),
        policy: makePolicy(),
      },
    });
    assert.equal(r1.valid, true);
    if (r1.valid) {
      assert.equal(r1.value.status, 'inconsistent');
      const issueCodes = new Set(r1.value.issues.map((i) => i.code));
      assert.ok(issueCodes.has(CrossLocationConsistencyIssueCode.NonVehicleWithVehicleRef));
      assert.ok(issueCodes.has(CrossLocationConsistencyIssueCode.InTransitMissingManifest));
    }

    // (b) SupersededAssignmentReference, CustodyStageLocationMismatch, and DispositionLocationMismatch appear in snapshot.issues.
    const r2 = validateCrossLocationStockConsistency({
      expectedTenantId: TENANT_A,
      classificationInput: {
        expectedTenantId: TENANT_A,
        records: [
          makeRecord({
            recordId: asStockLocationCustodyRecordId('r-stage-disp'),
            locationId: asLocationId('loc-wh-1'),
            custodyLink: {
              custodyAssignmentId: asCustodyAssignmentId('ca-old'),
              custodyRecordId: asCustodyRecordId('cr-sd'),
              custodyChainId: asCustodyChainId('ch-sd'),
              custodyStage: null,
              custodian: custA,
              vehicleRef: null,
              evidenceRefs: [],
            },
            transferTrace: {
              transferId: TXF_1,
              manifestId: MAN_1,
              custodyPosition: makeCustodyPosition(),
              dispositionBucket: 'in_transit_unreceived',
            },
          }),
        ],
        locationNodes: makeLocations(),
        rawCustodyAssignments: [
          {
            assignmentId: asCustodyAssignmentId('ca-old'),
            tenantId: TENANT_A,
            locationId: asLocationId('loc-wh-1'),
            warehouse: { tenantId: TENANT_A, warehouseId: WH_1 },
            custodian: custA,
            vehicleRef: null,
            driverAssignment: null,
            custodyStage: CustodyStage.AtDestinationReceiving,
            priorAssignmentId: null,
            isPersisted: false,
            grantsAccess: false,
            establishesPhysicalCustody: false,
            establishesStockAvailability: false,
            authorizesPosting: false,
          },
          {
            assignmentId: asCustodyAssignmentId('ca-new'),
            tenantId: TENANT_A,
            locationId: asLocationId('loc-wh-1'),
            warehouse: { tenantId: TENANT_A, warehouseId: WH_1 },
            custodian: custA,
            vehicleRef: null,
            driverAssignment: null,
            custodyStage: CustodyStage.StagedAtOrigin,
            priorAssignmentId: asCustodyAssignmentId('ca-old'),
            isPersisted: false,
            grantsAccess: false,
            establishesPhysicalCustody: false,
            establishesStockAvailability: false,
            authorizesPosting: false,
          },
        ],
        policy: makePolicy(),
      },
    });
    assert.equal(r2.valid, true);
    if (r2.valid) {
      assert.equal(r2.value.status, 'inconsistent');
      const issueCodes = new Set(r2.value.issues.map((i) => i.code));
      assert.ok(issueCodes.has(CrossLocationConsistencyIssueCode.SupersededAssignmentReference));
      assert.ok(issueCodes.has(CrossLocationConsistencyIssueCode.CustodyStageLocationMismatch));
      assert.ok(issueCodes.has(CrossLocationConsistencyIssueCode.DispositionLocationMismatch));
    }

    // (c) DuplicateCustodyRecordAcrossLocations & DuplicateStockClaimAcrossLocations set hasCrossLocationDuplicate: true on affected positions.
    const dupCr = asCustodyRecordId('cr-dup-e03');
    const r3 = validateCrossLocationStockConsistency({
      expectedTenantId: TENANT_A,
      classificationInput: {
        expectedTenantId: TENANT_A,
        records: [
          makeRecord({
            recordId: asStockLocationCustodyRecordId('d1'),
            locationId: asLocationId('loc-tr-1'),
            warehouseAttribution: null,
            quantity: '70',
            custodyLink: {
              custodyAssignmentId: asCustodyAssignmentId('ca-d1'),
              custodyRecordId: dupCr,
              custodyChainId: asCustodyChainId('ch-d1'),
              custodyStage: CustodyStage.InCarrierCustody,
              custodian: custA,
              vehicleRef: null,
              evidenceRefs: [],
            },
            transferTrace: { transferId: TXF_1, manifestId: MAN_1, custodyPosition: makeCustodyPosition(), dispositionBucket: 'in_transit_unreceived' },
          }),
          makeRecord({
            recordId: asStockLocationCustodyRecordId('d2'),
            locationId: asLocationId('loc-veh-1'),
            warehouseAttribution: null,
            quantity: '70',
            custodyLink: {
              custodyAssignmentId: asCustodyAssignmentId('ca-d2'),
              custodyRecordId: dupCr,
              custodyChainId: asCustodyChainId('ch-d1'),
              custodyStage: CustodyStage.InVehicleCustody,
              custodian: custA,
              vehicleRef: { tenantId: TENANT_A, vehicleRefId: VEH_1, vehicleCode: 'VAN-01' },
              evidenceRefs: [],
            },
            transferTrace: { transferId: TXF_1, manifestId: MAN_1, custodyPosition: makeCustodyPosition(), dispositionBucket: 'in_transit_unreceived' },
          }),
        ],
        locationNodes: makeLocations(),
        policy: makePolicy(),
      },
      dispositionSnapshots: [makeDispositionSnap('100')],
    });
    assert.equal(r3.valid, true);
    if (r3.valid) {
      assert.equal(r3.value.doubleCountingDetected, true);
      const nonWh = r3.value.positionReconciliations.find((p) => p.warehouseScope === 'non_warehouse')!;
      assert.equal(nonWh.hasCrossLocationDuplicate, true);
      assert.ok(nonWh.issueCodes.includes(CrossLocationConsistencyIssueCode.DuplicateCustodyRecordAcrossLocations));
      assert.ok(nonWh.issueCodes.includes(CrossLocationConsistencyIssueCode.DuplicateStockClaimAcrossLocations));
    }
  });

  it('12. [E-04] partitions exclusiveClaims and dispatched quantities by (tenantId, transferId) and catches global duplicate claimIds', () => {
    const snapA = makeDispositionSnap('100');
    const claimB: ExclusiveCustodyClaim = {
      claimId: asExclusiveCustodyClaimId('clm-tb-txf2'),
      tenantId: TENANT_B,
      transferId: asTransferId('txf-2'),
      position: makeCustodyPosition(),
      custodian: {
        kind: 'human_actor',
        tenantId: TENANT_B,
        custodianRefId: asCustodianRefId('cu-b'),
        actorId: ACTOR_2,
        displayName: 'Bilal',
      },
      location: { kind: 'origin_warehouse', warehouse: { tenantId: TENANT_B, warehouseId: WH_1 } },
      vehicleRef: null,
      claimedQty: '150',
      exclusive: true,
      custodyRecordId: asCustodyRecordId('cr-tb'),
    };

    // (a) Without expectedTenantId, tenant-b/txf-2 claim (150) must NOT match tenant-a/txf-1 snapshot (100).
    const rCross = validateCrossLocationStockConsistency({
      classificationInput: { records: [], locationNodes: makeLocations(TENANT_A), policy: makePolicy() },
      dispositionSnapshots: [snapA],
      exclusiveClaims: [claimB],
    });
    assert.equal(rCross.valid, true);
    if (rCross.valid) {
      assert.equal(rCross.value.tenantId, null);
      assert.equal(rCross.value.doubleCountingDetected, false);
      const codes = new Set(rCross.value.issues.map((i) => i.code));
      assert.equal(codes.has(CrossLocationConsistencyIssueCode.ExclusiveCustodyClaimConflict), false);
      assert.ok(codes.has(CrossLocationConsistencyIssueCode.TenantConsistencyMismatch));
      assert.ok(codes.has(CrossLocationConsistencyIssueCode.OrphanedExclusiveClaim));
      assert.ok(codes.has(CrossLocationConsistencyIssueCode.OrphanedDispositionSnapshot));
    }

    // (b) Same tenant, different transferId must NOT match snapshot from txf-1.
    const claimSameTenantOtherTxf: ExclusiveCustodyClaim = {
      claimId: asExclusiveCustodyClaimId('clm-ta-txf2'),
      tenantId: TENANT_A,
      transferId: asTransferId('txf-2'),
      position: makeCustodyPosition(),
      custodian: {
        kind: 'human_actor',
        tenantId: TENANT_A,
        custodianRefId: asCustodianRefId('cu-a'),
        actorId: ACTOR_1,
        displayName: 'Amina',
      },
      location: { kind: 'origin_warehouse', warehouse: { tenantId: TENANT_A, warehouseId: WH_1 } },
      vehicleRef: null,
      claimedQty: '150',
      exclusive: true,
      custodyRecordId: asCustodyRecordId('cr-ta-2'),
    };
    const rDiffTxf = validateCrossLocationStockConsistency({
      expectedTenantId: TENANT_A,
      classificationInput: { expectedTenantId: TENANT_A, records: [], locationNodes: makeLocations(TENANT_A), policy: makePolicy() },
      dispositionSnapshots: [snapA],
      exclusiveClaims: [claimSameTenantOtherTxf],
    });
    assert.equal(rDiffTxf.valid, true);
    if (rDiffTxf.valid) {
      assert.equal(rDiffTxf.value.doubleCountingDetected, false);
      assert.equal(
        rDiffTxf.value.issues.some((i) => i.code === CrossLocationConsistencyIssueCode.ExclusiveCustodyClaimConflict),
        false,
      );
    }

    // (c) Duplicate claimId across distinct (tenantId, transferId) scopes still triggers conflict.
    const dupClaimAcrossScopes: ExclusiveCustodyClaim = {
      ...claimSameTenantOtherTxf,
      claimId: claimB.claimId,
    };
    const rDupGlobal = validateCrossLocationStockConsistency({
      classificationInput: { records: [], locationNodes: makeLocations(TENANT_A), policy: makePolicy() },
      exclusiveClaims: [claimB, dupClaimAcrossScopes],
    });
    assert.equal(rDupGlobal.valid, true);
    if (rDupGlobal.valid) {
      assert.equal(rDupGlobal.value.doubleCountingDetected, true);
      assert.ok(
        rDupGlobal.value.issues.some(
          (i) =>
            i.code === CrossLocationConsistencyIssueCode.ExclusiveCustodyClaimConflict &&
            i.details?.upstreamCode === 'CUSTODY_DUPLICATE_EVENT',
        ),
      );
    }
  });
});
