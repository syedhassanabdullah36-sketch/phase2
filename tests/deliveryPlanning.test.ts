import assert from 'node:assert/strict';
import fs from 'node:fs';
import { describe, it } from 'node:test';

import { UnitDimension, type UnitId } from '../src/shared/catalogueTaxonomy.ts';
import {
  asDeliveryTripId,
  DELIVERY_LOCK_SUB_TIER,
} from '../src/shared/deliveryContracts.ts';
import {
  DELIVERY_PLANNING_VERSION,
  DeliveryPlanningErrorCode,
  planDeliveryTrip,
  replanDraftDeliveryTrip,
  type FulfilmentDemandLineInput,
  type PlanDeliveryTripInput,
} from '../src/shared/deliveryPlanning.ts';
import { DeliveryEngineErrorCode } from '../src/shared/deliveryWorkflowErrors.ts';
import type { OutletId } from '../src/shared/outletIdentityContracts.ts';
import type { CustomerId, PartyId } from '../src/shared/partyIdentityContracts.ts';
import type { ProductId } from '../src/shared/catalogue.ts';
import { asScaledQuantity } from '../src/shared/quantity.ts';
import type { SalesOrderId, SalesOrderLineId } from '../src/shared/salesOrderContracts.ts';
import type { ActorId, TenantId } from '../src/shared/security.ts';
import type {
  CapacitySpecId,
  DeliveryRefId,
  VehicleCapacitySpec,
} from '../src/shared/vanLoadPlanningContracts.ts';
import type { WarehouseId } from '../src/shared/warehouse.ts';
import type { DispatchReadinessResult } from '../src/shared/warehousePackingDispatchContracts.ts';
import type { PackStagingWorkflowId } from '../src/shared/warehouseWorkflowContracts.ts';

const TENANT = 'tenant-p807' as TenantId;
const OTHER_TENANT = 'tenant-other' as TenantId;
const WH_1 = 'wh-01' as WarehouseId;
const WH_2 = 'wh-02' as WarehouseId;
const PLANNER = 'actor-planner-1' as ActorId;
const UNIT_CTN = 'unit-ctn' as UnitId;
const UNIT_KG = 'unit-kg' as UnitId;
const UNIT_LTR = 'unit-ltr' as UnitId;

function makeDemandLine(overrides: Partial<FulfilmentDemandLineInput> = {}): FulfilmentDemandLineInput {
  return {
    tenantId: TENANT,
    warehouseId: WH_1,
    salesOrderId: 'so-100' as SalesOrderId,
    salesOrderLineId: 'sol-1' as SalesOrderLineId,
    salesOrderStatus: 'confirmed',
    fulfilmentEligibleVerifiedByP6: true,
    sourceOrderVersion: 2,
    expectedSourceVersion: 2,
    deliveryRefId: 'del-100' as DeliveryRefId,
    destination: {
      outletId: 'out-1' as OutletId,
      partyId: 'party-1' as PartyId,
      customerId: 'cust-1' as CustomerId,
      locationState: 'UNVERIFIED',
      isDeliveryDestination: true,
      regionOrZone: 'SOUTH',
      cityCode: 'KHI',
      addressTextPresent: true,
      coordinates: {
        latitudeMicroDegrees: 24_860_700,
        longitudeMicroDegrees: 67_001_100,
        coordinateSource: 'caller_declared',
        isGpsVerified: false,
        isGeocodingPerformed: false,
        isPhysicalLocationVerified: false,
      },
      timeWindow: null,
    },
    productId: 'prod-1' as ProductId,
    baseUnitId: UNIT_CTN,
    baseUnitDimension: UnitDimension.Count,
    batchId: null,
    sourceRemainingQty: asScaledQuantity(10_000n),
    plannedQty: asScaledQuantity(6_000n),
    ...overrides,
  };
}

function makeBaseInput(overrides: Partial<PlanDeliveryTripInput> = {}): PlanDeliveryTripInput {
  return {
    tenantId: TENANT,
    tripId: asDeliveryTripId('trip-p807-1'),
    warehouseId: WH_1,
    routeRef: null,
    vanLoadPlanId: null,
    plannedDateIso: '2026-12-28',
    createdByActorId: PLANNER,
    createdAtUtc: '2026-12-27T08:00:00Z',
    demandLines: [makeDemandLine()],
    sequencingMode: 'deterministic_default',
    constraints: {
      maxStops: 10,
      vehicleCapacitySpec: null,
    },
    ...overrides,
  };
}

function makeCapacitySpec(overrides: Partial<VehicleCapacitySpec> = {}): VehicleCapacitySpec {
  return {
    capacitySpecId: 'cap-1' as CapacitySpecId,
    tenantId: TENANT,
    vehicleRefId: 'veh-1' as VehicleCapacitySpec['vehicleRefId'],
    policyRef: {} as VehicleCapacitySpec['policyRef'],
    limits: [
      {
        dimension: 'gross_weight',
        unitId: UNIT_KG,
        unitCode: 'KG',
        unitDimension: UnitDimension.Mass,
        maxLimit: '100000', // 100.000 KG
        limitStatus: 'VERIFIED',
      },
    ],
    restrictions: [],
    specEvidence: {} as VehicleCapacitySpec['specEvidence'],
    ...overrides,
  };
}

describe('P8.07 — Pure Advisory Delivery Trip Planning', () => {
  it('builds a valid frozen draft trip with exact BigInt summaries, traceable P7 readiness refs, and explicit unknown capacity when missing', () => {
    const p7Blocked: DispatchReadinessResult = {
      readinessStatus: 'blocked',
      readyForAuthorizedReview: false,
      blockingCodes: [],
      blockingReasons: ['Staging not complete'],
      packStagingId: 'ps-1' as PackStagingWorkflowId,
      salesOrderId: 'so-100' as SalesOrderId,
      requestHashSha256: null,
      duplicateOrReplayed: false,
      reconciliationRequired: false,
      isDispatchAuthorization: false,
      executesDispatch: false,
      marksDeliveryCompleted: false,
      modifiesStockLedger: false,
      invokesStockLedgerService: false,
      mutatesReservations: false,
      warehousePostingEnabled: false,
    };

    const plan = planDeliveryTrip(
      makeBaseInput({
        demandLines: [
          makeDemandLine({
            salesOrderLineId: 'sol-1' as SalesOrderLineId,
            baseUnitId: UNIT_CTN,
            plannedQty: asScaledQuantity(4_000n),
            p7ReadinessRef: { packStagingId: 'ps-1' as PackStagingWorkflowId, result: p7Blocked },
          }),
          makeDemandLine({
            salesOrderLineId: 'sol-2' as SalesOrderLineId,
            baseUnitId: UNIT_KG,
            baseUnitDimension: UnitDimension.Mass,
            plannedQty: asScaledQuantity(2_500n),
          }),
        ],
      }),
    );

    assert.equal(plan.valid, true);
    assert.equal(plan.planningVersion, DELIVERY_PLANNING_VERSION);
    assert.equal(plan.lockSubTier, DELIVERY_LOCK_SUB_TIER);
    assert.equal(plan.draftTrip?.status, 'draft');
    assert.equal(plan.stops.length, 1);
    assert.equal(plan.quantitySummary.length, 2); // Separate units NEVER summed together
    assert.equal(plan.capacitySummary.status, 'unknown_or_missing');
    assert.ok(plan.issues.some((i) => i.code === DeliveryPlanningErrorCode.CapacityUnknown));
    assert.ok(plan.issues.some((i) => i.code === DeliveryPlanningErrorCode.DispatchReadinessBlocked));
    assert.equal(plan.allocationTrace[0]?.p7IsDispatchAuthorization, false);
    assert.equal(plan.isAdvisoryPlanOnly, true);
    assert.equal(plan.reservesInventory, false);
    assert.equal(plan.picksPacksOrDispatchesGoods, false);
    assert.equal(plan.assignsOrAuthorizesDriver, false);
    assert.equal(plan.createsManifestOrHandover, false);
    assert.equal(plan.changesSalesOrderOrFulfilmentStatus, false);
    assert.equal(plan.guaranteesStockAvailability, false);
    assert.equal(plan.enablesWarehousePosting, false);
    assert.equal(plan.isPersisted, false);
    assert.equal(Object.isFrozen(plan), true);
  });

  it('rejects ineligible, terminal, stale, cross-tenant, wrong-warehouse, duplicate, and over-allocated demand', () => {
    const res = planDeliveryTrip(
      makeBaseInput({
        existingAllocations: [
          {
            tripId: asDeliveryTripId('trip-other'),
            salesOrderId: 'so-dup' as SalesOrderId,
            salesOrderLineId: 'sol-dup' as SalesOrderLineId,
            allocatedQty: asScaledQuantity(5_000n),
            baseUnitId: UNIT_CTN,
          },
        ],
        demandLines: [
          makeDemandLine({ salesOrderId: 'so-term' as SalesOrderId, salesOrderLineId: 'sol-term' as SalesOrderLineId, salesOrderStatus: 'fulfilled' }),
          makeDemandLine({ salesOrderId: 'so-draft' as SalesOrderId, salesOrderLineId: 'sol-draft' as SalesOrderLineId, salesOrderStatus: 'draft' }),
          makeDemandLine({ salesOrderId: 'so-stale' as SalesOrderId, salesOrderLineId: 'sol-stale' as SalesOrderLineId, sourceOrderVersion: 3, expectedSourceVersion: 2 }),
          makeDemandLine({ salesOrderId: 'so-xt' as SalesOrderId, salesOrderLineId: 'sol-xt' as SalesOrderLineId, tenantId: OTHER_TENANT }),
          makeDemandLine({ salesOrderId: 'so-wh' as SalesOrderId, salesOrderLineId: 'sol-wh' as SalesOrderLineId, warehouseId: WH_2 }),
          makeDemandLine({ salesOrderId: 'so-dup' as SalesOrderId, salesOrderLineId: 'sol-dup' as SalesOrderLineId }),
          makeDemandLine({ salesOrderId: 'so-over' as SalesOrderId, salesOrderLineId: 'sol-over' as SalesOrderLineId, sourceRemainingQty: asScaledQuantity(3_000n), plannedQty: asScaledQuantity(5_000n) }),
        ],
      }),
    );

    assert.equal(res.valid, false);
    assert.equal(res.draftTrip, null);
    assert.ok(res.issues.some((i) => i.code === DeliveryPlanningErrorCode.TerminalDemandForbidden));
    assert.ok(res.issues.some((i) => i.code === DeliveryPlanningErrorCode.IneligibleDemandStatus));
    assert.ok(res.issues.some((i) => i.code === DeliveryPlanningErrorCode.StaleDemandSource));
    assert.ok(res.issues.some((i) => i.code === 'DLV_WF_CROSS_TENANT_MISMATCH'));
    assert.ok(res.issues.some((i) => i.code === DeliveryPlanningErrorCode.DestinationConflict));
    assert.ok(res.issues.some((i) => i.code === DeliveryPlanningErrorCode.DuplicateDemandAllocation));
    assert.ok(res.issues.some((i) => i.code === DeliveryPlanningErrorCode.QuantityMismatch));
  });

  it('rejects capacity overflow, maxStops overflow, unit mismatch, incompatible dimensions, and unknown limits', () => {
    const overflow = planDeliveryTrip(
      makeBaseInput({
        constraints: { maxStops: 1, vehicleCapacitySpec: makeCapacitySpec() },
        demandLines: [
          makeDemandLine({
            salesOrderId: 'so-1' as SalesOrderId,
            salesOrderLineId: 'sol-1' as SalesOrderLineId,
            loadMeasurements: [
              { dimension: 'gross_weight', unitId: UNIT_KG, unitCode: 'KG', unitDimension: UnitDimension.Mass, value: '70000', isNormalized: true, measurementSourceRef: 'm1' },
            ],
          }),
          makeDemandLine({
            salesOrderId: 'so-2' as SalesOrderId,
            salesOrderLineId: 'sol-2' as SalesOrderLineId,
            destination: { ...makeDemandLine().destination, outletId: 'out-2' as OutletId },
            loadMeasurements: [
              { dimension: 'gross_weight', unitId: UNIT_KG, unitCode: 'KG', unitDimension: UnitDimension.Mass, value: '50000', isNormalized: true, measurementSourceRef: 'm2' },
            ],
          }),
        ],
      }),
    );
    assert.equal(overflow.valid, false);
    assert.equal(overflow.capacitySummary.status, 'exceeded');
    assert.ok(overflow.issues.some((i) => i.code === DeliveryPlanningErrorCode.CapacityExceeded));
    assert.ok(overflow.issues.some((i) => i.code === DeliveryPlanningErrorCode.MaxStopsExceeded));

    const badUnit = planDeliveryTrip(
      makeBaseInput({
        constraints: { maxStops: 5, vehicleCapacitySpec: makeCapacitySpec() },
        demandLines: [
          makeDemandLine({
            loadMeasurements: [
              { dimension: 'gross_weight', unitId: UNIT_LTR, unitCode: 'LTR', unitDimension: UnitDimension.Volume, value: '1000', isNormalized: true, measurementSourceRef: 'm3' },
            ],
          }),
        ],
      }),
    );
    assert.equal(badUnit.valid, false);
    assert.equal(badUnit.capacitySummary.status, 'incompatible_unit');
    assert.ok(badUnit.issues.some((i) => i.code === DeliveryPlanningErrorCode.UnsupportedUnitDimension));

    const missingLimit = planDeliveryTrip(
      makeBaseInput({
        constraints: {
          maxStops: 5,
          vehicleCapacitySpec: makeCapacitySpec({
            limits: [
              { dimension: 'gross_weight', unitId: UNIT_KG, unitCode: 'KG', unitDimension: UnitDimension.Mass, maxLimit: null, limitStatus: 'MISSING' },
            ],
          }),
        },
      }),
    );
    assert.equal(missingLimit.capacitySummary.status, 'unknown_or_missing');
    assert.equal(missingLimit.capacitySummary.dimensions[0]?.status, 'MISSING_LIMIT');
  });

  it('rejects authority boundary breaches, supports non-mutating draft replanning, and blocks non-draft or cross-tenant replan', () => {
    const initialInput = makeBaseInput();
    const snapBefore = JSON.stringify(initialInput, (_k, v) => (typeof v === 'bigint' ? v.toString() : v));
    const initialPlan = planDeliveryTrip(initialInput);
    assert.equal(initialPlan.valid, true);
    assert.equal(
      JSON.stringify(initialInput, (_k, v) => (typeof v === 'bigint' ? v.toString() : v)),
      snapBefore,
    );

    const replanned = replanDraftDeliveryTrip(initialPlan.draftTrip!, makeBaseInput({ plannedDateIso: '2026-12-29' }));
    assert.equal(replanned.valid, true);
    assert.equal(replanned.draftTrip?.plannedDateIso, '2026-12-29');
    assert.equal(initialPlan.draftTrip?.plannedDateIso, '2026-12-28');

    const blockedDispatched = replanDraftDeliveryTrip(
      { ...initialPlan.draftTrip!, status: 'dispatched' },
      makeBaseInput(),
    );
    assert.equal(blockedDispatched.valid, false);
    assert.ok(blockedDispatched.issues.some((i) => i.code === DeliveryPlanningErrorCode.NonDraftReplanForbidden));

    const blockedCrossTenant = replanDraftDeliveryTrip(
      { ...initialPlan.draftTrip!, tenantId: OTHER_TENANT },
      makeBaseInput(),
    );
    assert.equal(blockedCrossTenant.valid, false);
    assert.ok(blockedCrossTenant.issues.some((i) => i.code === DeliveryEngineErrorCode.AuthorityDependencyUnavailable));

    const authBreach = planDeliveryTrip(
      makeBaseInput({ requestedAuthorityClaims: { mutatesReservations: true, postsInventory: true } }),
    );
    assert.equal(authBreach.valid, false);
    assert.ok(authBreach.issues.some((i) => i.code === DeliveryEngineErrorCode.NonClaimBoundaryBreach));
  });

  it('passes static purity hygiene scan across both P8.07 modules', () => {
    const forbidden = [
      'process.env',
      'localStorage',
      'sessionStorage',
      'eval(',
      'new Function',
      'Date.now',
      'new Date',
      'Math.random',
      '.localeCompare',
      'parseFloat',
      '.toFixed',
      'console.log',
      'fetch(',
    ];
    for (const file of [
      'src/shared/deliveryRoutePlanning.ts',
      'src/shared/deliveryPlanning.ts',
    ]) {
      const src = fs.readFileSync(file, 'utf8');
      const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
      for (const tok of forbidden) {
        assert.equal(code.includes(tok), false, `Forbidden token "${tok}" found in ${file}`);
      }
    }
  });
});
