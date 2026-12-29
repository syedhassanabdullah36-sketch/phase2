/**
 * P9.06 — Adversarial Test Suite for Warehouse-to-Van Loading.
 *
 * Uses synthetic test fixtures only (NO fabricated real product, batch,
 * warehouse, vehicle, route, or stock records).
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';

import { asBatchId } from '../src/shared/batchInventory.ts';
import type { ProductId } from '../src/shared/catalogue.ts';
import { UnitDimension, asUnitId } from '../src/shared/catalogueTaxonomy.ts';
import { AiAuthorityLevel, DomainId } from '../src/shared/constants.ts';
import { asVehicleRefId } from '../src/shared/custodyContracts.ts';
import { DELIVERY_LOCK_SUB_TIER, asDeliveryRouteId } from '../src/shared/deliveryContracts.ts';
import {
  MAX_INVENTORY_SCALED_QUANTITY,
  asInventoryTransactionId,
} from '../src/shared/inventory.ts';
import { asReservationId } from '../src/shared/inventoryReservation.ts';
import type { OutletId } from '../src/shared/outletIdentityContracts.ts';
import type { CustomerId, PartyId } from '../src/shared/partyIdentityContracts.ts';
import type { ScaledQuantity } from '../src/shared/quantity.ts';
import {
  ROUTE_TERRITORY_CONTRACT_VERSION,
  asRouteTerritoryEvidenceId,
  type ManagedRouteRecord,
} from '../src/shared/routeTerritoryContracts.ts';
import { ActorKind, type ActorId, type TenantId } from '../src/shared/security.ts';
import { asDispatchManifestId } from '../src/shared/transferContracts.ts';
import { asVanLoadPlanId } from '../src/shared/vanLoadPlanningContracts.ts';
import {
  asRouteStopTemplateId,
  asRouteVersionId,
  asSalesTerritoryId,
  asVanLoadLineId,
  asVanLoadOrderId,
  asVanTripId,
  asVehicleReadinessCheckId,
} from '../src/shared/vanSalesContracts.ts';
import {
  VEHICLE_FLEET_CONTRACT_VERSION,
  asVehicleRegistrationRefId,
  asVehicleRegistryRecordId,
  type VehicleRegistryRecord,
} from '../src/shared/vehicleFleetContracts.ts';
import { asWarehouseId } from '../src/shared/warehouse.ts';
import {
  asHandoverRefId,
  asPackingPackageId,
} from '../src/shared/warehousePackingDispatchContracts.ts';
import { asHandlingUnitId } from '../src/shared/warehouseStockDimensions.ts';
import { asPackStagingWorkflowId } from '../src/shared/warehouseWorkflowContracts.ts';
import {
  MAX_LOADING_EVIDENCE_ITEMS,
  MAX_LOADING_LINES,
  VAN_LOADING_CONCURRENCY_BOUNDARY_NOTE,
  VAN_LOADING_CONTRACT_VERSION,
  VAN_LOADING_NON_CLAIMS,
  VAN_LOADING_PERMISSIONS,
  VAN_LOADING_PRESERVED_DELIVERY_LOCK_SUB_TIER,
  VAN_LOADING_PROPOSED_LOCK_SUB_TIER,
  VAN_LOADING_TERMINAL_STATUSES,
  VAN_LOADING_TRANSITION_RULES,
  VanLoadingErrorCode,
  asLoadingApprovalRefId,
  asLoadingEvidenceId,
  asLoadingOperationId,
  asLoadingTaskId,
  type LoadingEvidenceRef,
  type LoadingOperatorRef,
  type StockMovementAuthorityRef,
  type TransitionVanLoadingRequest,
  type VanLoadingLine,
  type VanLoadingRequest,
  type VanLoadingTask,
  type WarehouseExecutionRef,
} from '../src/shared/vanLoadingContracts.ts';
import {
  assessLoadingDispatchReadiness,
  assertVanLoadingAuthorityAvailable,
  evaluateVanLoadingIdempotency,
  validateTransitionVanLoadingRequest,
  validateVanLoadingLines,
  validateVanLoadingRequest,
  validateVanLoadingTask,
  type VanLoadingValidationContext,
} from '../src/shared/vanLoadingValidators.ts';

// ---------------------------------------------------------------------------
// Synthetic Test-Only Branded Casts & Fixtures
// ---------------------------------------------------------------------------

const asTenantId = (v: string): TenantId => v as TenantId;
const asActorId = (v: string): ActorId => v as ActorId;
const asProductId = (v: string): ProductId => v as ProductId;
const asPartyId = (v: string): PartyId => v as PartyId;
const asCustomerId = (v: string): CustomerId => v as CustomerId;
const asOutletId = (v: string): OutletId => v as OutletId;
const qty = (v: bigint): ScaledQuantity => v as ScaledQuantity;

const T1 = asTenantId('tenant-vld-a');
const T2 = asTenantId('tenant-vld-b');
const WH1 = asWarehouseId('wh-vld-01');
const WH2 = asWarehouseId('wh-vld-02');
const VEH1 = asVehicleRefId('veh-vld-01');
const TERR1 = asSalesTerritoryId('terr-vld-01');
const ROUTE1 = asRouteVersionId('route-vld-v1');
const TRIP1 = asVanTripId('trip-vld-01');
const REQ1 = asVanLoadOrderId('load-req-01');
const TASK1 = asLoadingTaskId('load-task-01');
const PROD1 = asProductId('prod-vld-01');
const PROD2 = asProductId('prod-vld-02');
const UNIT_CASE = asUnitId('unit-case');
const UNIT_KG = asUnitId('unit-kg');
const UNIT_L = asUnitId('unit-litre');
const BATCH1 = asBatchId('BATCH-2026-01');
const ACTOR_DISP = asActorId('actor-disp-1');
const ACTOR_SUP = asActorId('actor-sup-1');
const ACTOR_OP = asActorId('actor-whop-1');
const ACTOR_VER = asActorId('actor-ver-1');
const SHA_1 = 'a'.repeat(64);
const SHA_2 = 'b'.repeat(64);

function deepFreeze<T>(value: T): T {
  if (value === null || typeof value !== 'object') return value;
  Object.freeze(value);
  for (const key of Reflect.ownKeys(value)) {
    deepFreeze((value as Record<PropertyKey, unknown>)[key]);
  }
  return value;
}

function makeVehicle(overrides: Partial<VehicleRegistryRecord> = {}): VehicleRegistryRecord {
  return {
    contractVersion: VEHICLE_FLEET_CONTRACT_VERSION,
    registryRecordId: asVehicleRegistryRecordId('vrec-vld-1'),
    tenantId: T1,
    vehicleRef: { tenantId: T1, vehicleRefId: VEH1, vehicleCode: 'TST-VAN-1' },
    registrationRef: {
      registrationRefId: asVehicleRegistrationRefId('reg-vld-1'),
      tenantId: T1,
      rawRegistrationNumber: 'TST-101',
      normalizedRegistrationNumber: 'TST101',
      issuingJurisdiction: 'TEST',
      validUntilDateIso: '2027-06-15',
      isLiveRegistryVerified: false,
    },
    category: 'van_cargo',
    homeWarehouseId: WH1,
    capacityEntries: [
      {
        dimension: 'gross_weight',
        unitId: UNIT_KG,
        unitCode: 'KG',
        unitDimension: UnitDimension.Mass,
        maxCapacity: qty(1_000_000n),
      },
      {
        dimension: 'pallet_positions',
        unitId: UNIT_CASE,
        unitCode: 'PLT',
        unitDimension: UnitDimension.Count,
        maxCapacity: qty(100_000n),
      },
    ],
    status: 'active',
    availability: 'available',
    activeReadinessCheckId: asVehicleReadinessCheckId('rd-vld-1'),
    evidenceRefs: [],
    historicalAssignmentCount: 0,
    version: 2,
    createdAtUtc: '2026-06-01T00:00:00Z',
    updatedAtUtc: '2026-06-10T00:00:00Z',
    retiredAtUtc: null,
    isLiveVehicleRegistryBacked: false,
    providesDurableUniqueness: false,
    ...overrides,
  };
}

function makeRoute(overrides: Partial<ManagedRouteRecord> = {}): ManagedRouteRecord {
  return {
    contractVersion: ROUTE_TERRITORY_CONTRACT_VERSION,
    routeVersionId: ROUTE1,
    deliveryRouteId: asDeliveryRouteId('dlv-rt-vld-1'),
    tenantId: T1,
    territoryId: TERR1,
    routeCode: 'R-VLD-1',
    normalizedRouteCode: 'RVLD1',
    name: 'Synthetic Loading Route',
    description: null,
    versionNumber: 2,
    status: 'active',
    supersedesRouteVersionId: null,
    stops: [
      {
        stopId: asRouteStopTemplateId('stop-vld-1'),
        tenantId: T1,
        sequenceNumber: 1,
        partyId: asPartyId('party-vld-1'),
        customerId: asCustomerId('cust-vld-1'),
        outletId: asOutletId('outlet-vld-1'),
        customerVerificationState: 'verified_p5_ref',
        plannedWindow: { startMinuteUtc: 480, endMinuteUtc: 540 },
        visitPurposeNote: 'Synthetic stop',
      },
    ],
    evidenceRefs: [
      {
        evidenceId: asRouteTerritoryEvidenceId('ev-rt-vld-1'),
        tenantId: T1,
        evidenceKind: 'route_activation_approval',
        referenceCode: 'EV-RT-VLD-1',
        digestSha256: SHA_1,
        capturedByActorId: ACTOR_SUP,
        capturedAtUtc: '2026-06-15T06:00:00Z',
        storageAvailability: 'unavailable',
        isCryptographicallyAnchored: false,
      },
    ],
    createdAtUtc: '2026-06-01T00:00:00Z',
    updatedAtUtc: '2026-06-10T00:00:00Z',
    retiredAtUtc: null,
    isLiveGpsOrMapBacked: false,
    providesRouteOptimization: false,
    providesDurableUniqueness: false,
    ...overrides,
  };
}

function makeEvidence(
  phase: LoadingEvidenceRef['phase'] = 'actual',
  id = 'lev-1',
): LoadingEvidenceRef {
  return {
    evidenceId: asLoadingEvidenceId(id),
    tenantId: T1,
    phase,
    referenceCode: `LEV-${id}`,
    digestSha256: SHA_1,
    capturedByActorId: ACTOR_OP,
    capturedAtUtc: '2026-06-15T07:30:00Z',
    storageAvailability: 'unavailable',
    isCryptographicallyAnchored: false,
  };
}

function makeWhRef(overrides: Partial<WarehouseExecutionRef> = {}): WarehouseExecutionRef {
  return {
    sourceAuthority: 'P7_WarehouseOperations',
    tenantId: T1,
    warehouseId: WH1,
    packStagingId: asPackStagingWorkflowId('pstg-1'),
    handoverRefId: asHandoverRefId('hnd-1'),
    packageId: asPackingPackageId('pkg-1'),
    handlingUnitId: asHandlingUnitId('hu-1'),
    manifestId: asDispatchManifestId('mnf-1'),
    vanLoadPlanId: asVanLoadPlanId('vlp-1'),
    enablesWarehousePosting: false,
    ...overrides,
  };
}

function makeStockRef(
  overrides: Partial<StockMovementAuthorityRef> = {},
): StockMovementAuthorityRef {
  return {
    sourceAuthority: 'P3.3_StockLedgerService',
    tenantId: T1,
    inventoryTransactionId: asInventoryTransactionId('inv-tx-1'),
    reservationId: asReservationId('res-1'),
    verificationState: 'unverified',
    impliesStockPosted: false,
    ...overrides,
  };
}

function makeOperator(overrides: Partial<LoadingOperatorRef> = {}): LoadingOperatorRef {
  return {
    actorId: ACTOR_OP,
    actorKind: ActorKind.HumanUser,
    actorCategory: 'warehouse_operator',
    tenantId: T1,
    verificationState: 'verified_actor_ref',
    hasCanonicalP5EmployeeId: false,
    isLiveHrDirectoryBacked: false,
    ...overrides,
  };
}

function makeLine(overrides: Partial<VanLoadingLine> = {}): VanLoadingLine {
  return {
    loadLineId: asVanLoadLineId('line-1'),
    tenantId: T1,
    productId: PROD1,
    unitId: UNIT_CASE,
    requestedQty: qty(10_000n),
    loadedQty: qty(10_000n),
    damagedQty: qty(0n),
    substitutedQty: qty(0n),
    substitutedProductId: null,
    discrepancyKind: 'none',
    discrepancyReason: null,
    batchId: BATCH1,
    batchVerificationStatus: 'verified_ref',
    expiryDateIso: '2026-12-31',
    expiryVerificationStatus: 'verified_ref',
    capacityMeasures: [
      {
        dimension: 'gross_weight',
        unitId: UNIT_KG,
        unitDimension: UnitDimension.Mass,
        measuredTotal: qty(200_000n),
      },
      {
        dimension: 'pallet_positions',
        unitId: UNIT_CASE,
        unitDimension: UnitDimension.Count,
        measuredTotal: qty(10_000n),
      },
    ],
    stockMovementRef: makeStockRef(),
    ...overrides,
  };
}

function makeRequest(overrides: Partial<VanLoadingRequest> = {}): VanLoadingRequest {
  return {
    contractVersion: VAN_LOADING_CONTRACT_VERSION,
    loadRequestId: REQ1,
    tenantId: T1,
    vanTripId: TRIP1,
    warehouseId: WH1,
    vehicleRefId: VEH1,
    routeVersionId: ROUTE1,
    territoryId: TERR1,
    loadingWindow: {
      startUtc: '2026-06-15T06:00:00Z',
      endUtc: '2026-06-15T08:00:00Z',
    },
    lines: [makeLine()],
    status: 'VERIFIED',
    statusReason: null,
    approvalRefId: asLoadingApprovalRefId('lapr-1'),
    requestedByActorId: ACTOR_DISP,
    requestedByActorKind: ActorKind.HumanUser,
    approvedByActorId: ACTOR_SUP,
    verifiedByActorId: ACTOR_VER,
    evidenceRefs: [makeEvidence('actual', 'lev-act-1'), makeEvidence('verification', 'lev-ver-1')],
    warehouseExecutionRef: makeWhRef(),
    version: 5,
    createdAtUtc: '2026-06-15T05:00:00Z',
    updatedAtUtc: '2026-06-15T07:45:00Z',
    stockPosted: false,
    enablesWarehousePosting: false,
    isDispatchAuthorization: false,
    providesDurableUniqueness: false,
    ...overrides,
  };
}

function makeTask(overrides: Partial<VanLoadingTask> = {}): VanLoadingTask {
  return {
    contractVersion: VAN_LOADING_CONTRACT_VERSION,
    taskId: TASK1,
    loadRequestId: REQ1,
    tenantId: T1,
    warehouseExecutionRef: makeWhRef(),
    assignedOperator: makeOperator(),
    status: 'LOADING',
    plannedEvidenceRefs: [makeEvidence('planned', 'lev-plan-1')],
    actualEvidenceRefs: [],
    hasCompletedPhysicalEvidence: false,
    cancellationReason: null,
    version: 1,
    createdAtUtc: '2026-06-15T06:00:00Z',
    updatedAtUtc: '2026-06-15T06:10:00Z',
    stockPosted: false,
    enablesWarehousePosting: false,
    ...overrides,
  };
}

function makeTransition(
  overrides: Partial<TransitionVanLoadingRequest> = {},
): TransitionVanLoadingRequest {
  return {
    contractVersion: VAN_LOADING_CONTRACT_VERSION,
    operationId: asLoadingOperationId('lop-1'),
    idempotencyKey: 'idem-lop-1',
    requestDigestSha256: SHA_1,
    tenantId: T1,
    loadRequestId: REQ1,
    expectedVersion: 5,
    targetStatus: 'READY_FOR_DISPATCH',
    reason: null,
    approvalRefId: null,
    updatedLines: null,
    evidenceRefs: [makeEvidence('verification', 'lev-v-1')],
    requestedByActorId: ACTOR_DISP,
    requestedByActorKind: ActorKind.HumanUser,
    requestedByActorCategory: 'dispatcher',
    requestedAtUtc: '2026-06-15T07:50:00Z',
    ...overrides,
  };
}

const baseCtx: VanLoadingValidationContext = {
  expectedTenantId: T1,
  currentAsOfDateIso: '2026-06-15',
  currentAsOfUtc: '2026-06-15T07:55:00Z',
  knownWarehouseIds: new Set([WH1, WH2]),
  requireKnownWarehouses: true,
  knownProductIds: new Set([PROD1, PROD2]),
  requireKnownProducts: true,
  knownUnitIds: new Set([UNIT_CASE, UNIT_KG]),
  requireKnownUnits: true,
  vehicle: makeVehicle(),
  requireVehicleContext: true,
  route: makeRoute(),
  requireRouteContext: true,
};

function hasCode(
  res: { readonly findings: readonly { readonly code: VanLoadingErrorCode }[] },
  code: VanLoadingErrorCode,
): boolean {
  return res.findings.some((f) => f.code === code);
}

// ---------------------------------------------------------------------------
// Test Suites
// ---------------------------------------------------------------------------

describe('P9.06 Warehouse-to-Van Loading — Governance, Authorities & Non-Claims', () => {
  it('preserves governance constants, lock sub-tiers, permissions, and terminal states', () => {
    assert.equal(VAN_LOADING_CONTRACT_VERSION, 'p9.06.v1');
    assert.equal(VAN_LOADING_PRESERVED_DELIVERY_LOCK_SUB_TIER, DELIVERY_LOCK_SUB_TIER);
    assert.equal(VAN_LOADING_PRESERVED_DELIVERY_LOCK_SUB_TIER, '5.75');
    assert.equal(VAN_LOADING_PROPOSED_LOCK_SUB_TIER, '5.85');
    assert.equal(VAN_LOADING_NON_CLAIMS.domainId, DomainId.CoreDistribution);
    assert.equal(VAN_LOADING_NON_CLAIMS.aiAuthorityLevel, AiAuthorityLevel.None);
    assert.equal(VAN_LOADING_NON_CLAIMS.warehousePostingFlag, 'WAREHOUSE_POSTING_DISABLED');
    assert.equal(VAN_LOADING_NON_CLAIMS.ownsStockLedger, false);
    assert.equal(VAN_LOADING_NON_CLAIMS.ownsReservations, false);
    assert.equal(VAN_LOADING_NON_CLAIMS.ownsWarehouseOperations, false);
    assert.equal(VAN_LOADING_NON_CLAIMS.stockPosted, false);
    assert.equal(VAN_LOADING_NON_CLAIMS.enablesWarehousePosting, false);
    assert.equal(VAN_LOADING_NON_CLAIMS.readinessIsDispatchAuthorization, false);
    assert.equal(VAN_LOADING_NON_CLAIMS.executesPhysicalLoadingOrDispatch, false);
    assert.equal(VAN_LOADING_NON_CLAIMS.providesConcurrencySafety, false);
    assert.equal(VAN_LOADING_NON_CLAIMS.isPersisted, false);
    assert.match(VAN_LOADING_CONCURRENCY_BOUNDARY_NOTE, /WAREHOUSE_POSTING_DISABLED/);
    assert.match(VAN_LOADING_CONCURRENCY_BOUNDARY_NOTE, /P3_5_HIGH_01/);
    assert.equal(VAN_LOADING_PERMISSIONS.LOADING_REQUEST.includes(':van:loading:request'), true);
    assert.equal(VAN_LOADING_TERMINAL_STATUSES.has('READY_FOR_DISPATCH'), true);
    assert.equal(VAN_LOADING_TERMINAL_STATUSES.has('CANCELLED'), true);
    assert.equal(VAN_LOADING_TERMINAL_STATUSES.has('REJECTED'), true);
    assert.equal(VAN_LOADING_TRANSITION_RULES.every((r) => !VAN_LOADING_TERMINAL_STATUSES.has(r.fromStatus)), true);
  });

  it('fails closed when required authorities or registries are unavailable and forbids stock posting flags', () => {
    const authRes = assertVanLoadingAuthorityAvailable('stockLedgerAuthority', {
      expectedTenantId: T1,
      authorities: { stockLedgerAuthority: 'unavailable' },
    });
    assert.equal(authRes.ok, false);
    assert.equal(hasCode(authRes, VanLoadingErrorCode.AuthorityUnavailable), true);

    const reqMissingAuth = validateVanLoadingRequest(makeRequest(), {
      ...baseCtx,
      requireAvailableAuthorities: ['persistenceAuthority', 'warehouseRegistryAuthority'],
      authorities: { warehouseRegistryAuthority: 'available' },
    });
    assert.equal(reqMissingAuth.ok, false);
    assert.equal(hasCode(reqMissingAuth, VanLoadingErrorCode.AuthorityUnavailable), true);

    // Proof that no loading contract or authority ref can claim stock posted or dispatch authorized
    const forgedReq = validateVanLoadingRequest(
      {
        ...makeRequest(),
        stockPosted: true,
        enablesWarehousePosting: true,
        isDispatchAuthorization: true,
        providesDurableUniqueness: true,
        warehouseExecutionRef: {
          ...makeWhRef(),
          sourceAuthority: 'FAKE_WH',
          enablesWarehousePosting: true,
        },
        lines: [
          makeLine({
            stockMovementRef: {
              ...makeStockRef(),
              impliesStockPosted: true,
              inventoryTransactionId: null,
            } as unknown as StockMovementAuthorityRef,
          }),
        ],
      } as unknown as VanLoadingRequest,
      baseCtx,
    );
    assert.equal(forgedReq.ok, false);
    assert.equal(hasCode(forgedReq, VanLoadingErrorCode.StockPostingForbidden), true);
    assert.equal(hasCode(forgedReq, VanLoadingErrorCode.DispatchAuthorizationForbidden), true);
    assert.equal(hasCode(forgedReq, VanLoadingErrorCode.NonClaimBoundaryViolation), true);
    assert.equal(hasCode(forgedReq, VanLoadingErrorCode.InvalidAuthorityRef), true);
  });
});

describe('P9.06 Loading Request, Task & Reference Integrity', () => {
  it('accepts valid frozen loading request and loading task without mutation', () => {
    const req = deepFreeze(makeRequest());
    const res = validateVanLoadingRequest(req, baseCtx);
    assert.equal(res.ok, true);
    assert.equal(res.findings.length, 0);

    const task = deepFreeze(makeTask());
    const tRes = validateVanLoadingTask(task, baseCtx, VEH1);
    assert.equal(tRes.ok, true);
  });

  it('rejects tenant mismatches, unknown warehouse/vehicle/route/product/unit, and incompatible vehicle/route', () => {
    const crossTenant = validateVanLoadingRequest(makeRequest({ tenantId: T2 }), baseCtx);
    assert.equal(crossTenant.ok, false);
    assert.equal(hasCode(crossTenant, VanLoadingErrorCode.CrossTenantReference), true);

    const badWh = validateVanLoadingRequest(
      makeRequest({ warehouseId: asWarehouseId('wh-unknown') }),
      baseCtx,
    );
    assert.equal(badWh.ok, false);
    assert.equal(hasCode(badWh, VanLoadingErrorCode.UnknownWarehouse), true);

    const crossWh = validateVanLoadingRequest(makeRequest({ warehouseId: WH2 }), baseCtx);
    assert.equal(crossWh.ok, false);
    assert.equal(hasCode(crossWh, VanLoadingErrorCode.RouteVehicleIncompatible), true);

    const retiredVeh = validateVanLoadingRequest(makeRequest(), {
      ...baseCtx,
      vehicle: makeVehicle({ status: 'retired', availability: 'retired_permanent' }),
    });
    assert.equal(retiredVeh.ok, false);
    assert.equal(hasCode(retiredVeh, VanLoadingErrorCode.VehicleUnavailable), true);

    const inactiveRoute = validateVanLoadingRequest(makeRequest(), {
      ...baseCtx,
      route: makeRoute({ status: 'suspended' }),
    });
    assert.equal(inactiveRoute.ok, false);
    assert.equal(hasCode(inactiveRoute, VanLoadingErrorCode.RouteVehicleIncompatible), true);

    const missingVehCtx = validateVanLoadingRequest(makeRequest(), {
      ...baseCtx,
      vehicle: undefined,
      requireVehicleContext: true,
    });
    assert.equal(missingVehCtx.ok, false);
    assert.equal(hasCode(missingVehCtx, VanLoadingErrorCode.UnknownVehicle), true);

    const badProdUnit = validateVanLoadingLines(
      [makeLine({ productId: asProductId('prod-unknown'), unitId: UNIT_L })],
      baseCtx,
    );
    assert.equal(badProdUnit.ok, false);
    assert.equal(hasCode(badProdUnit, VanLoadingErrorCode.UnknownProduct), true);
    assert.equal(hasCode(badProdUnit, VanLoadingErrorCode.UnknownUnit), true);

    // Operator validation: unverified, AI, and vehicle-as-operator rejected
    const badOps = [
      makeOperator({ verificationState: 'unverified' }),
      makeOperator({ actorKind: ActorKind.AiAgent as unknown as ActorKind.HumanUser }),
      makeOperator({ actorId: asActorId(VEH1) }),
    ];
    for (const op of badOps) {
      const tRes = validateVanLoadingTask(makeTask({ assignedOperator: op }), baseCtx, VEH1);
      assert.equal(tRes.ok, false);
    }

    // Invalid loading window
    const badWin = validateVanLoadingRequest(
      makeRequest({
        loadingWindow: { startUtc: '2026-06-15T09:00:00Z', endUtc: '2026-06-15T08:00:00Z' },
      }),
      baseCtx,
    );
    assert.equal(badWin.ok, false);
    assert.equal(hasCode(badWin, VanLoadingErrorCode.InvalidLoadingWindow), true);
  });
});

describe('P9.06 Exact BigInt Quantities, Discrepancies, Batch/Expiry & Capacity', () => {
  it('rejects negative, zero, float, and overflow quantities plus duplicate lines', () => {
    for (const badQty of [0n, -1000n, 10.5, '1000']) {
      const res = validateVanLoadingLines(
        [makeLine({ requestedQty: badQty as unknown as ScaledQuantity })],
        baseCtx,
      );
      assert.equal(res.ok, false);
      assert.equal(hasCode(res, VanLoadingErrorCode.InvalidQuantity), true);
    }

    const overflow = validateVanLoadingLines(
      [makeLine({ requestedQty: qty(MAX_INVENTORY_SCALED_QUANTITY + 1n) })],
      baseCtx,
    );
    assert.equal(overflow.ok, false);
    assert.equal(hasCode(overflow, VanLoadingErrorCode.QuantityOverflow), true);

    // Duplicate loadLineId and duplicate (productId, unitId, batchId)
    const dupLine = validateVanLoadingLines(
      [makeLine(), makeLine({ loadLineId: asVanLoadLineId('line-2') })],
      baseCtx,
    );
    assert.equal(dupLine.ok, false);
    assert.equal(hasCode(dupLine, VanLoadingErrorCode.DuplicateLine), true);

    const dupId = validateVanLoadingLines(
      [makeLine(), makeLine({ productId: PROD2 })],
      baseCtx,
    );
    assert.equal(dupId.ok, false);
    assert.equal(hasCode(dupId, VanLoadingErrorCode.DuplicateLine), true);
  });

  it('enforces exact discrepancy classifications (shortage, excess, damaged, substituted) and subset bounds', () => {
    const shortage = validateVanLoadingLines(
      [
        makeLine({
          requestedQty: qty(10_000n),
          loadedQty: qty(7_000n),
          discrepancyKind: 'shortage',
          discrepancyReason: 'Warehouse short stock',
        }),
      ],
      baseCtx,
    );
    assert.equal(shortage.ok, true);

    const excess = validateVanLoadingLines(
      [
        makeLine({
          requestedQty: qty(10_000n),
          loadedQty: qty(12_000n),
          discrepancyKind: 'excess',
          discrepancyReason: 'Over-picked full pallet',
        }),
      ],
      baseCtx,
    );
    assert.equal(excess.ok, true);

    const damaged = validateVanLoadingLines(
      [
        makeLine({
          requestedQty: qty(10_000n),
          loadedQty: qty(10_000n),
          damagedQty: qty(2_000n),
          discrepancyKind: 'damaged',
          discrepancyReason: 'Crushed outer cartons',
        }),
      ],
      baseCtx,
    );
    assert.equal(damaged.ok, true);

    const substituted = validateVanLoadingLines(
      [
        makeLine({
          requestedQty: qty(10_000n),
          loadedQty: qty(10_000n),
          substitutedQty: qty(3_000n),
          substitutedProductId: PROD2,
          discrepancyKind: 'substituted',
          discrepancyReason: 'Approved alternate pack',
        }),
      ],
      baseCtx,
    );
    assert.equal(substituted.ok, true);

    // Mislabeled shortage as none fails
    const mislabeled = validateVanLoadingLines(
      [makeLine({ loadedQty: qty(8_000n), discrepancyKind: 'none' })],
      baseCtx,
    );
    assert.equal(mislabeled.ok, false);
    assert.equal(hasCode(mislabeled, VanLoadingErrorCode.DiscrepancyClassificationInvalid), true);

    // damaged + substituted > loaded fails
    const subsetOverflow = validateVanLoadingLines(
      [
        makeLine({
          loadedQty: qty(5_000n),
          damagedQty: qty(3_000n),
          substitutedQty: qty(3_000n),
          substitutedProductId: PROD2,
          discrepancyKind: 'damaged',
          discrepancyReason: 'Conflict test',
        }),
      ],
      baseCtx,
    );
    assert.equal(subsetOverflow.ok, false);
    assert.equal(hasCode(subsetOverflow, VanLoadingErrorCode.QuantityMismatch), true);

    // substitutedProductId === productId fails
    const sameSub = validateVanLoadingLines(
      [
        makeLine({
          substitutedQty: qty(2_000n),
          substitutedProductId: PROD1,
          discrepancyKind: 'substituted',
          discrepancyReason: 'Invalid self-sub',
        }),
      ],
      baseCtx,
    );
    assert.equal(sameSub.ok, false);
    assert.equal(hasCode(sameSub, VanLoadingErrorCode.DiscrepancyClassificationInvalid), true);
  });

  it('rejects batch/expiry inconsistencies and expired batches', () => {
    const mismatchBatch = validateVanLoadingLines(
      [makeLine({ batchId: BATCH1, batchVerificationStatus: 'not_applicable' })],
      baseCtx,
    );
    assert.equal(mismatchBatch.ok, false);
    assert.equal(hasCode(mismatchBatch, VanLoadingErrorCode.BatchExpiryInvalid), true);

    const expiredClaimedVerified = validateVanLoadingLines(
      [makeLine({ expiryDateIso: '2026-06-14', expiryVerificationStatus: 'verified_ref' })],
      baseCtx,
    );
    assert.equal(expiredClaimedVerified.ok, false);
    assert.equal(hasCode(expiredClaimedVerified, VanLoadingErrorCode.ExpiredBatchBlocked), true);

    const unverifiedOnVerifiedReq = validateVanLoadingRequest(
      makeRequest({
        status: 'VERIFIED',
        lines: [makeLine({ batchVerificationStatus: 'unverified' })],
      }),
      baseCtx,
    );
    assert.equal(unverifiedOnVerifiedReq.ok, false);
    assert.equal(hasCode(unverifiedOnVerifiedReq, VanLoadingErrorCode.UnverifiedBatchOrExpiry), true);
  });

  it('enforces vehicle capacity limits, missing dimensions, and unit matching', () => {
    const overWeight = validateVanLoadingRequest(
      makeRequest({
        lines: [
          makeLine({
            capacityMeasures: [
              {
                dimension: 'gross_weight',
                unitId: UNIT_KG,
                unitDimension: UnitDimension.Mass,
                measuredTotal: qty(1_200_000n),
              },
            ],
          }),
        ],
      }),
      baseCtx,
    );
    assert.equal(overWeight.ok, false);
    assert.equal(hasCode(overWeight, VanLoadingErrorCode.CapacityExceeded), true);

    const missingDim = validateVanLoadingRequest(
      makeRequest({
        lines: [
          makeLine({
            capacityMeasures: [
              {
                dimension: 'cargo_volume',
                unitId: UNIT_KG,
                unitDimension: UnitDimension.Volume,
                measuredTotal: qty(10_000n),
              },
            ],
          }),
        ],
      }),
      baseCtx,
    );
    assert.equal(missingDim.ok, false);
    assert.equal(hasCode(missingDim, VanLoadingErrorCode.CapacityDimensionMissing), true);

    const badUnit = validateVanLoadingRequest(
      makeRequest({
        lines: [
          makeLine({
            capacityMeasures: [
              {
                dimension: 'gross_weight',
                unitId: UNIT_CASE,
                unitDimension: UnitDimension.Mass,
                measuredTotal: qty(10_000n),
              },
            ],
          }),
        ],
      }),
      baseCtx,
    );
    assert.equal(badUnit.ok, false);
    assert.equal(hasCode(badUnit, VanLoadingErrorCode.CapacityUnitMismatch), true);
  });
});

describe('P9.06 Lifecycle Transitions, Silent Substitution, Cancellation & Dispatch Readiness', () => {
  it('computes honest dispatch readiness assessment without authorizing dispatch or posting stock', () => {
    const ready = assessLoadingDispatchReadiness(makeRequest(), baseCtx);
    assert.equal(ready.isReadyForDispatch, true);
    assert.equal(ready.blockingReasons.length, 0);
    assert.equal(ready.totalRequestedQty, qty(10_000n));
    assert.equal(ready.totalLoadedQty, qty(10_000n));
    assert.equal(ready.totalVarianceQty, qty(0n));
    assert.equal(ready.hasAnyDiscrepancy, false);
    assert.equal(ready.batchAndExpiryAllVerified, true);
    assert.equal(ready.routeVehicleCompatible, true);
    assert.equal(ready.isDispatchAuthorization, false);
    assert.equal(ready.stockPosted, false);
    assert.equal(ready.warehousePostingEnabled, false);

    // Partial/shortage loading blocks dispatch readiness
    const partial = assessLoadingDispatchReadiness(
      makeRequest({
        lines: [
          makeLine({
            loadedQty: qty(8_000n),
            discrepancyKind: 'shortage',
            discrepancyReason: 'Short loaded',
          }),
        ],
      }),
      baseCtx,
    );
    assert.equal(partial.isReadyForDispatch, false);
    assert.equal(partial.hasAnyDiscrepancy, true);
    assert.equal(partial.totalVarianceQty, qty(-2_000n));
    assert.equal(partial.blockingReasons.some((f) => f.code === VanLoadingErrorCode.UnresolvedDiscrepancy), true);
    assert.equal(partial.isDispatchAuthorization, false);
    assert.equal(partial.stockPosted, false);

    // Incomplete verification (LOADED, missing verifier, missing evidence) blocks readiness
    const incomplete = assessLoadingDispatchReadiness(
      makeRequest({
        status: 'LOADED',
        verifiedByActorId: null,
        warehouseExecutionRef: null,
        evidenceRefs: [],
      }),
      baseCtx,
    );
    assert.equal(incomplete.isReadyForDispatch, false);
    assert.equal(incomplete.blockingReasons.some((f) => f.code === VanLoadingErrorCode.IncompleteVerification), true);
    assert.equal(incomplete.blockingReasons.some((f) => f.code === VanLoadingErrorCode.MissingEvidence), true);
  });

  it('validates lifecycle transitions, SoD, terminal locks, silent substitution, and cancellation evidence locks', () => {
    // Valid VERIFIED -> READY_FOR_DISPATCH
    assert.equal(validateTransitionVanLoadingRequest(makeTransition(), makeRequest(), baseCtx).ok, true);

    // Terminal lock
    for (const term of ['READY_FOR_DISPATCH', 'CANCELLED', 'REJECTED'] as const) {
      const res = validateTransitionVanLoadingRequest(
        makeTransition({ targetStatus: 'LOADING', requestedByActorCategory: 'supervisor' }),
        makeRequest({ status: term }),
        baseCtx,
      );
      assert.equal(res.ok, false);
      assert.equal(hasCode(res, VanLoadingErrorCode.TerminalStateLocked), true);
    }

    // Invalid shortcut DRAFT -> READY_FOR_DISPATCH
    const shortcut = validateTransitionVanLoadingRequest(
      makeTransition({ expectedVersion: 1, targetStatus: 'READY_FOR_DISPATCH' }),
      makeRequest({ status: 'DRAFT', version: 1 }),
      baseCtx,
    );
    assert.equal(shortcut.ok, false);
    assert.equal(hasCode(shortcut, VanLoadingErrorCode.InvalidTransition), true);

    // SoD violation: requester tries to approve own REQUESTED load
    const sodFail = validateTransitionVanLoadingRequest(
      makeTransition({
        expectedVersion: 2,
        targetStatus: 'APPROVED_REFERENCE_PENDING',
        approvalRefId: asLoadingApprovalRefId('lapr-2'),
        requestedByActorId: ACTOR_DISP,
        requestedByActorCategory: 'supervisor',
      }),
      makeRequest({ status: 'REQUESTED', version: 2, requestedByActorId: ACTOR_DISP }),
      baseCtx,
    );
    assert.equal(sodFail.ok, false);
    assert.equal(hasCode(sodFail, VanLoadingErrorCode.SodViolation), true);

    // Silent substitution of requestedQty to hide a shortage is blocked
    const silentSub = validateTransitionVanLoadingRequest(
      makeTransition({
        expectedVersion: 4,
        targetStatus: 'VERIFIED',
        requestedByActorId: ACTOR_VER,
        requestedByActorCategory: 'inventory_verifier',
        updatedLines: [makeLine({ requestedQty: qty(8_000n), loadedQty: qty(8_000n) })],
      }),
      makeRequest({ status: 'LOADED', version: 4 }),
      baseCtx,
    );
    assert.equal(silentSub.ok, false);
    assert.equal(hasCode(silentSub, VanLoadingErrorCode.SilentQuantitySubstitution), true);

    // Cancellation after LOADED is blocked; cancellation from LOADING with physical evidence is blocked
    const cancelLoaded = validateTransitionVanLoadingRequest(
      makeTransition({
        expectedVersion: 4,
        targetStatus: 'CANCELLED',
        reason: 'Trying to cancel loaded van',
        requestedByActorId: ACTOR_SUP,
        requestedByActorCategory: 'supervisor',
      }),
      makeRequest({ status: 'LOADED', version: 4 }),
      baseCtx,
    );
    assert.equal(cancelLoaded.ok, false);
    assert.equal(hasCode(cancelLoaded, VanLoadingErrorCode.InvalidCancellation), true);

    const cancelWithEvidence = validateTransitionVanLoadingRequest(
      makeTransition({
        expectedVersion: 3,
        targetStatus: 'CANCELLED',
        reason: 'Trying to erase physical evidence',
        requestedByActorId: ACTOR_SUP,
        requestedByActorCategory: 'supervisor',
      }),
      makeRequest({ status: 'LOADING', version: 3 }),
      {
        ...baseCtx,
        task: makeTask({
          hasCompletedPhysicalEvidence: true,
          actualEvidenceRefs: [makeEvidence('actual', 'lev-done-1')],
        }),
      },
    );
    assert.equal(cancelWithEvidence.ok, false);
    assert.equal(hasCode(cancelWithEvidence, VanLoadingErrorCode.InvalidCancellation), true);

    // Task cancellation with completed physical evidence fails
    const badTaskCancel = validateVanLoadingTask(
      makeTask({
        status: 'CANCELLED',
        cancellationReason: 'Cancelled late',
        hasCompletedPhysicalEvidence: true,
        actualEvidenceRefs: [makeEvidence('actual', 'lev-done-2')],
      }),
      baseCtx,
      VEH1,
    );
    assert.equal(badTaskCancel.ok, false);
    assert.equal(hasCode(badTaskCancel, VanLoadingErrorCode.InvalidCancellation), true);

    // AI agent rejected
    const aiTrans = validateTransitionVanLoadingRequest(
      makeTransition({
        requestedByActorKind: ActorKind.AiAgent as unknown as ActorKind.HumanUser,
      }),
      makeRequest(),
      baseCtx,
    );
    assert.equal(aiTrans.ok, false);
    assert.equal(hasCode(aiTrans, VanLoadingErrorCode.AiActorForbidden), true);
  });

  it('detects idempotency replays, conflicts, and rejects oversized/hostile inputs', () => {
    const prior = [
      {
        tenantId: T1,
        operationId: asLoadingOperationId('lop-1'),
        idempotencyKey: 'idem-lop-1',
        requestDigestSha256: SHA_1,
      },
    ];
    assert.equal(evaluateVanLoadingIdempotency(prior[0], prior).kind, 'replay_match');
    const conflict = evaluateVanLoadingIdempotency({ ...prior[0], requestDigestSha256: SHA_2 }, prior);
    assert.equal(conflict.kind, 'conflict');
    assert.equal(conflict.finding.code, VanLoadingErrorCode.IdempotencyPayloadConflict);

    const dupOp = evaluateVanLoadingIdempotency({ ...prior[0], idempotencyKey: 'other-key' }, prior);
    assert.equal(dupOp.kind, 'conflict');
    assert.equal(dupOp.finding.code, VanLoadingErrorCode.DuplicateOperationId);

    // Client bypass / posting keys
    for (const key of ['postStock', 'enableWarehousePosting', 'authorizeDispatch', 'forceReady']) {
      const res = validateVanLoadingRequest({ ...makeRequest(), [key]: true }, baseCtx);
      assert.equal(res.ok, false);
      assert.equal(hasCode(res, VanLoadingErrorCode.ClientAuthClaimForbidden), true);
    }

    // Prototype pollution, accessor, circular ref
    const protoObj = JSON.parse('{"__proto__":{"polluted":true}}') as Record<string, unknown>;
    assert.equal(validateVanLoadingRequest({ ...makeRequest(), ...protoObj }, baseCtx).ok, false);

    const accObj = makeRequest();
    Object.defineProperty(accObj, 'trap', {
      enumerable: true,
      get() {
        throw new Error('getter ran');
      },
    });
    assert.equal(validateVanLoadingRequest(accObj, baseCtx).ok, false);

    const circ: Record<string, unknown> = { ...makeRequest() };
    circ.self = circ;
    assert.equal(validateVanLoadingRequest(circ, baseCtx).ok, false);

    // Oversized line/evidence arrays
    const tooManyLines = Array.from({ length: MAX_LOADING_LINES + 1 }, (_, i) =>
      makeLine({ loadLineId: asVanLoadLineId(`line-${i}`), productId: asProductId(`prod-${i}`) }),
    );
    const overLineRes = validateVanLoadingLines(tooManyLines, {
      ...baseCtx,
      requireKnownProducts: false,
    });
    assert.equal(overLineRes.ok, false);
    assert.equal(hasCode(overLineRes, VanLoadingErrorCode.PayloadOversized), true);

    const tooManyEv = Array.from({ length: MAX_LOADING_EVIDENCE_ITEMS + 1 }, (_, i) =>
      makeEvidence('planned', `ev-${i}`),
    );
    const overEvRes = validateVanLoadingRequest(makeRequest({ evidenceRefs: tooManyEv }), baseCtx);
    assert.equal(overEvRes.ok, false);
    assert.equal(hasCode(overEvRes, VanLoadingErrorCode.PayloadOversized), true);
  });
});

describe('P9.06 Determinism, Static Purity & Barrel Isolation', () => {
  it('is deterministic and free of forbidden runtime APIs and barrel exports', () => {
    const req = deepFreeze(makeRequest());
    assert.deepEqual(validateVanLoadingRequest(req, baseCtx), validateVanLoadingRequest(req, baseCtx));
    assert.deepEqual(
      assessLoadingDispatchReadiness(req, baseCtx),
      assessLoadingDispatchReadiness(req, baseCtx),
    );

    const stripComments = (src: string): string =>
      src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');

    const forbidden = [
      /\bDate\.now\s*\(/,
      /\bnew\s+Date\s*\(/,
      /\bMath\.random\s*\(/,
      /\.localeCompare\s*\(/,
      /\bparseFloat\s*\(/,
      /\.toFixed\s*\(/,
      /\bprocess\.env\b/,
      /\blocalStorage\b/,
      /\bsessionStorage\b/,
      /\bconsole\.log\s*\(/,
      /\beval\s*\(/,
      /\bnew\s+Function\s*\(/,
    ];

    for (const rel of ['src/shared/vanLoadingContracts.ts', 'src/shared/vanLoadingValidators.ts']) {
      const code = stripComments(fs.readFileSync(path.resolve(rel), 'utf8'));
      for (const re of forbidden) {
        assert.equal(re.test(code), false, `Forbidden pattern ${re} found in ${rel}`);
      }
    }

    const barrel = fs.readFileSync(path.resolve('src/shared/index.ts'), 'utf8');
    assert.equal(/vanLoading/.test(barrel), false, 'vanLoading must not be exported from barrel');
  });
});
