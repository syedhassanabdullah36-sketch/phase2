/**
 * P9.04 — Adversarial Test Suite for Route & Territory Management.
 *
 * Uses synthetic test fixtures only (NO fabricated real customer, employee,
 * vehicle, territory, or GPS records).
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';

import { UnitDimension, asUnitId } from '../src/shared/catalogueTaxonomy.ts';
import { AiAuthorityLevel, DomainId } from '../src/shared/constants.ts';
import {
  asVehicleRefId,
  type ResponsibleCustodian,
} from '../src/shared/custodyContracts.ts';
import { DELIVERY_LOCK_SUB_TIER, asDeliveryRouteId } from '../src/shared/deliveryContracts.ts';
import type { OutletId } from '../src/shared/outletIdentityContracts.ts';
import type { CustomerId, PartyId } from '../src/shared/partyIdentityContracts.ts';
import type { ScaledQuantity } from '../src/shared/quantity.ts';
import { ActorKind, type ActorId, type TenantId } from '../src/shared/security.ts';
import { asCustodianRefId } from '../src/shared/transferContracts.ts';
import type { DriverAssignmentRefId } from '../src/shared/vanLoadPlanningContracts.ts';
import {
  asRouteStopTemplateId,
  asRouteVersionId,
  asSalesTerritoryId,
  asVehicleReadinessCheckId,
} from '../src/shared/vanSalesContracts.ts';
import {
  asVehicleRegistrationRefId,
  asVehicleRegistryRecordId,
  VEHICLE_FLEET_CONTRACT_VERSION,
  type DriverAssignmentRef,
  type VehicleRegistryRecord,
} from '../src/shared/vehicleFleetContracts.ts';
import {
  asCustomerRouteMappingId,
  asCustomerTerritoryMappingId,
  asRouteAssignmentId,
  asRouteTerritoryEvidenceId,
  asRouteTerritoryOperationId,
  ROUTE_TERRITORY_CONCURRENCY_BOUNDARY_NOTE,
  ROUTE_TERRITORY_CONTRACT_VERSION,
  ROUTE_TERRITORY_NON_CLAIMS,
  ROUTE_TERRITORY_PRESERVED_DELIVERY_LOCK_SUB_TIER,
  ROUTE_TERRITORY_PROPOSED_LOCK_SUB_TIER,
  RouteTerritoryErrorCode,
  type CancelRouteAssignmentRequest,
  type CreateRouteAssignmentRequest,
  type CreateRouteRequest,
  type CreateTerritoryRequest,
  type CustomerRouteMapping,
  type CustomerTerritoryMapping,
  type ManagedRouteRecord,
  type ReassignRouteRequest,
  type RouteAssignmentRecord,
  type RouteStopDefinition,
  type RouteTerritoryEvidenceRef,
  type TerritoryRecord,
  type TransitionRouteRequest,
  type TransitionTerritoryRequest,
  type UpdateTerritoryRequest,
} from '../src/shared/routeTerritoryContracts.ts';
import {
  assertRouteTerritoryAuthorityAvailable,
  evaluateRouteTerritoryIdempotency,
  normalizeDomainCode,
  validateCancelRouteAssignmentRequest,
  validateCreateRouteAssignmentRequest,
  validateCreateRouteRequest,
  validateCreateTerritoryRequest,
  validateCustomerRouteMapping,
  validateCustomerTerritoryMapping,
  validateManagedRouteRecord,
  validateNoRouteAssignmentConflicts,
  validateReassignRouteRequest,
  validateRouteAssignmentRecord,
  validateRouteStopDefinitions,
  validateRouteTerritoryTransition,
  validateTerritoryRecord,
  validateTransitionRouteRequest,
  validateTransitionTerritoryRequest,
  validateUpdateTerritoryRequest,
  type RouteTerritoryValidationContext,
} from '../src/shared/routeTerritoryValidators.ts';
import { asWarehouseId } from '../src/shared/warehouse.ts';

// ---------------------------------------------------------------------------
// Synthetic Fixtures
// ---------------------------------------------------------------------------

const asTenantId = (v: string): TenantId => v as TenantId;
const asActorId = (v: string): ActorId => v as ActorId;
const asPartyId = (v: string): PartyId => v as PartyId;
const asCustomerId = (v: string): CustomerId => v as CustomerId;
const asOutletId = (v: string): OutletId => v as OutletId;
const asDriverAssignmentRefId = (v: string): DriverAssignmentRefId => v as DriverAssignmentRefId;

const T1 = asTenantId('tenant-rt-a');
const T2 = asTenantId('tenant-rt-b');
const WH1 = asWarehouseId('wh-rt-01');
const VEH1 = asVehicleRefId('veh-rt-01');
const VEH2 = asVehicleRefId('veh-rt-02');
const TERR1 = asSalesTerritoryId('terr-01');
const TERR2 = asSalesTerritoryId('terr-02');
const ROUTE1 = asRouteVersionId('route-v1');
const ROUTE2 = asRouteVersionId('route-v2');
const PARTY1 = asPartyId('party-rt-1');
const CUST1 = asCustomerId('cust-rt-1');
const OUTLET1 = asOutletId('outlet-rt-1');
const PARTY2 = asPartyId('party-rt-2');
const CUST2 = asCustomerId('cust-rt-2');
const OUTLET2 = asOutletId('outlet-rt-2');
const ACTOR_SUP = asActorId('actor-sup-1');
const ACTOR_DISP = asActorId('actor-disp-1');
const ACTOR_FM = asActorId('actor-fm-1');
const ACTOR_DRV = asActorId('actor-drv-1');
const SHA_1 = 'a'.repeat(64);
const SHA_2 = 'b'.repeat(64);
const qty = (v: bigint): ScaledQuantity => v as ScaledQuantity;

const baseCtx: RouteTerritoryValidationContext = {
  expectedTenantId: T1,
  currentAsOfUtc: '2026-06-15T08:00:00Z',
};

function makeEvidence(kind: RouteTerritoryEvidenceRef['evidenceKind'], id = 'ev-1'): RouteTerritoryEvidenceRef {
  return {
    evidenceId: asRouteTerritoryEvidenceId(id),
    tenantId: T1,
    evidenceKind: kind,
    referenceCode: `EV-${id}`,
    digestSha256: SHA_1,
    capturedByActorId: ACTOR_SUP,
    capturedAtUtc: '2026-06-15T07:00:00Z',
    storageAvailability: 'unavailable',
    isCryptographicallyAnchored: false,
  };
}

function makeTerritory(overrides: Partial<TerritoryRecord> = {}): TerritoryRecord {
  return {
    contractVersion: ROUTE_TERRITORY_CONTRACT_VERSION,
    territoryId: TERR1,
    tenantId: T1,
    territoryCode: 'TERR-NORTH',
    normalizedTerritoryCode: 'TERRNORTH',
    name: 'North Zone',
    description: 'Synthetic test territory',
    warehouseId: WH1,
    status: 'active',
    version: 2,
    createdAtUtc: '2026-06-01T00:00:00Z',
    updatedAtUtc: '2026-06-10T00:00:00Z',
    retiredAtUtc: null,
    evidenceRefs: [makeEvidence('territory_approval', 'ev-terr')],
    providesDurableUniqueness: false,
    ...overrides,
  };
}

function makeStop(overrides: Partial<RouteStopDefinition> = {}): RouteStopDefinition {
  return {
    stopId: asRouteStopTemplateId('stop-1'),
    tenantId: T1,
    sequenceNumber: 1,
    partyId: PARTY1,
    customerId: CUST1,
    outletId: OUTLET1,
    customerVerificationState: 'verified_p5_ref',
    plannedWindow: { startMinuteUtc: 480, endMinuteUtc: 540 },
    visitPurposeNote: 'Scheduled visit',
    ...overrides,
  };
}

function makeRoute(overrides: Partial<ManagedRouteRecord> = {}): ManagedRouteRecord {
  return {
    contractVersion: ROUTE_TERRITORY_CONTRACT_VERSION,
    routeVersionId: ROUTE1,
    deliveryRouteId: asDeliveryRouteId('dlv-route-1'),
    tenantId: T1,
    territoryId: TERR1,
    routeCode: 'R-101',
    normalizedRouteCode: 'R101',
    name: 'Route 101',
    description: null,
    versionNumber: 2,
    status: 'active',
    supersedesRouteVersionId: null,
    stops: [
      makeStop(),
      makeStop({
        stopId: asRouteStopTemplateId('stop-2'),
        sequenceNumber: 2,
        partyId: PARTY2,
        customerId: CUST2,
        outletId: OUTLET2,
      }),
    ],
    evidenceRefs: [makeEvidence('route_activation_approval', 'ev-rt')],
    createdAtUtc: '2026-06-01T00:00:00Z',
    updatedAtUtc: '2026-06-10T00:00:00Z',
    retiredAtUtc: null,
    isLiveGpsOrMapBacked: false,
    providesRouteOptimization: false,
    providesDurableUniqueness: false,
    ...overrides,
  };
}

function makeVehicle(overrides: Partial<VehicleRegistryRecord> = {}): VehicleRegistryRecord {
  return {
    contractVersion: VEHICLE_FLEET_CONTRACT_VERSION,
    registryRecordId: asVehicleRegistryRecordId('vrec-1'),
    tenantId: T1,
    vehicleRef: { tenantId: T1, vehicleRefId: VEH1, vehicleCode: 'TEST-VEH-1' },
    registrationRef: {
      registrationRefId: asVehicleRegistrationRefId('reg-1'),
      tenantId: T1,
      rawRegistrationNumber: 'TST-01',
      normalizedRegistrationNumber: 'TST01',
      issuingJurisdiction: 'TEST',
      validUntilDateIso: '2027-06-15',
      isLiveRegistryVerified: false,
    },
    category: 'van_cargo',
    homeWarehouseId: WH1,
    capacityEntries: [
      {
        dimension: 'gross_weight',
        unitId: asUnitId('unit-kg'),
        unitCode: 'KG',
        unitDimension: UnitDimension.Mass,
        maxCapacity: qty(1_000_000n),
      },
    ],
    status: 'active',
    availability: 'available',
    activeReadinessCheckId: asVehicleReadinessCheckId('rd-1'),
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

function makeDriverRef(overrides: Partial<DriverAssignmentRef> = {}): DriverAssignmentRef {
  const custodian: ResponsibleCustodian = {
    kind: 'human_actor',
    tenantId: T1,
    custodianRefId: asCustodianRefId('cref-drv-1'),
    actorId: ACTOR_DRV,
    displayName: 'Driver One',
  };
  return {
    driverAssignmentRefId: asDriverAssignmentRefId('dref-1'),
    tenantId: T1,
    driverActorId: ACTOR_DRV,
    driverActorKind: ActorKind.HumanUser,
    custodianRef: custodian,
    externalUnresolvedHrRef: null,
    identityVerificationState: 'verified_actor_ref',
    hasCanonicalP5EmployeeId: false,
    isLiveHrDirectoryBacked: false,
    ...overrides,
  };
}

function makeRouteAssignment(overrides: Partial<RouteAssignmentRecord> = {}): RouteAssignmentRecord {
  return {
    contractVersion: ROUTE_TERRITORY_CONTRACT_VERSION,
    routeAssignmentId: asRouteAssignmentId('rasn-1'),
    tenantId: T1,
    routeVersionId: ROUTE1,
    territoryId: TERR1,
    vehicleRefId: VEH1,
    linkedFleetAssignmentId: null,
    driverRef: makeDriverRef(),
    salesmanRef: null,
    effectivePeriod: {
      validFromUtc: '2026-06-15T06:00:00Z',
      validUntilUtc: '2026-06-15T18:00:00Z',
    },
    status: 'active',
    isHistorical: false,
    supersedesRouteAssignmentId: null,
    supersededByRouteAssignmentId: null,
    proposedByActorId: ACTOR_DISP,
    approvedByActorId: ACTOR_SUP,
    cancelledByActorId: null,
    cancellationReason: null,
    evidenceRefs: [makeEvidence('assignment_approval', 'ev-ra')],
    version: 2,
    authorizesLiveTrip: false,
    providesConcurrencySafety: false,
    ...overrides,
  };
}

function deepFreeze<T>(obj: T): T {
  if (obj !== null && typeof obj === 'object') {
    Object.freeze(obj);
    for (const v of Object.values(obj as Record<string, unknown>)) deepFreeze(v);
  }
  return obj;
}

// ---------------------------------------------------------------------------
// Suites
// ---------------------------------------------------------------------------

describe('P9.04 — Preserved Boundaries & Non-Claims', () => {
  it('preserves 5.75, keeps 5.85 doc-only, and enforces honest non-claims', () => {
    assert.equal(ROUTE_TERRITORY_PRESERVED_DELIVERY_LOCK_SUB_TIER, '5.75');
    assert.equal(DELIVERY_LOCK_SUB_TIER, '5.75');
    assert.equal(ROUTE_TERRITORY_PROPOSED_LOCK_SUB_TIER, '5.85');
    assert.equal(ROUTE_TERRITORY_NON_CLAIMS.domainId, DomainId.CoreDistribution);
    assert.equal(ROUTE_TERRITORY_NON_CLAIMS.aiAuthorityLevel, AiAuthorityLevel.None);
    assert.equal(ROUTE_TERRITORY_NON_CLAIMS.ownsPartyOrCustomerIdentity, false);
    assert.equal(ROUTE_TERRITORY_NON_CLAIMS.ownsVehicleOrFleetRegistry, false);
    assert.equal(ROUTE_TERRITORY_NON_CLAIMS.isLiveGpsOrMapBacked, false);
    assert.equal(ROUTE_TERRITORY_NON_CLAIMS.providesDurableUniqueness, false);
    assert.ok(ROUTE_TERRITORY_CONCURRENCY_BOUNDARY_NOTE.includes('PostgreSQL'));
  });
});

describe('P9.04 — Territory Lifecycle, Duplicate Codes & Tenant Isolation', () => {
  it('validates territory records, rejects duplicate codes and immutable edits on retired territories', () => {
    assert.equal(normalizeDomainCode(' terr-north '), 'TERRNORTH');
    assert.equal(normalizeDomainCode('x'), null);
    const t1 = makeTerritory();
    assert.equal(validateTerritoryRecord(t1, baseCtx).ok, true);

    const createDup: CreateTerritoryRequest = {
      contractVersion: ROUTE_TERRITORY_CONTRACT_VERSION,
      operationId: asRouteTerritoryOperationId('op-terr-1'),
      idempotencyKey: 'idem-terr-1',
      requestDigestSha256: SHA_1,
      tenantId: T1,
      territoryId: TERR2,
      territoryCode: 'terr north',
      name: 'Duplicate North',
      description: null,
      warehouseId: WH1,
      evidenceRefs: [],
      requestedByActorId: ACTOR_FM,
      requestedByActorKind: ActorKind.HumanUser,
      requestedByActorCategory: 'fleet_manager',
      requestedAtUtc: '2026-06-15T08:00:00Z',
    };
    const rDup = validateCreateTerritoryRequest(createDup, { ...baseCtx, existingTerritories: [t1] });
    assert.equal(rDup.ok, false);
    assert.ok(rDup.findings.some((f) => f.code === RouteTerritoryErrorCode.DuplicateTerritoryCode));

    // Same territory code in different tenant is valid.
    const rOtherTenant = validateCreateTerritoryRequest(
      { ...createDup, tenantId: T2, evidenceRefs: [] },
      { expectedTenantId: T2, existingTerritories: [t1] },
    );
    assert.equal(rOtherTenant.ok, true);

    const retired = makeTerritory({ status: 'retired', retiredAtUtc: '2026-06-14T12:00:00Z' });
    const upd: UpdateTerritoryRequest = {
      contractVersion: ROUTE_TERRITORY_CONTRACT_VERSION,
      operationId: asRouteTerritoryOperationId('op-tupd-1'),
      idempotencyKey: 'idem-tupd-1',
      requestDigestSha256: SHA_1,
      tenantId: T1,
      territoryId: TERR1,
      expectedVersion: retired.version,
      name: 'Renamed',
      reason: 'Attempted edit after retire',
      evidenceRefs: [],
      requestedByActorId: ACTOR_SUP,
      requestedByActorKind: ActorKind.HumanUser,
      requestedByActorCategory: 'supervisor',
      requestedAtUtc: '2026-06-15T08:00:00Z',
    };
    const rUpd = validateUpdateTerritoryRequest(upd, retired, baseCtx);
    assert.equal(rUpd.ok, false);
    assert.ok(rUpd.findings.some((f) => f.code === RouteTerritoryErrorCode.TerminalStateLocked));

    const badTransition: TransitionTerritoryRequest = {
      contractVersion: ROUTE_TERRITORY_CONTRACT_VERSION,
      operationId: asRouteTerritoryOperationId('op-ttr-1'),
      idempotencyKey: 'idem-ttr-1',
      requestDigestSha256: SHA_1,
      tenantId: T1,
      territoryId: TERR1,
      expectedVersion: t1.version,
      targetStatus: 'draft',
      reason: 'Illegal revert to draft',
      evidenceRefs: [],
      requestedByActorId: ACTOR_FM,
      approverActorId: ACTOR_SUP,
      requestedByActorKind: ActorKind.HumanUser,
      requestedByActorCategory: 'supervisor',
      requestedAtUtc: '2026-06-15T08:00:00Z',
    };
    const rTrans = validateTransitionTerritoryRequest(badTransition, t1, baseCtx);
    assert.equal(rTrans.ok, false);
    assert.ok(rTrans.findings.some((f) => f.code === RouteTerritoryErrorCode.InvalidTransition));
  });
});

describe('P9.04 — Route Management, Activation Prerequisites & Stop Rules', () => {
  it('validates route creation/activation and blocks missing/retired territory, duplicate codes, and invalid stops', () => {
    const activeTerr = makeTerritory();
    const r1 = makeRoute();
    assert.equal(validateManagedRouteRecord(r1, activeTerr, baseCtx).ok, true);

    const dupRoute: CreateRouteRequest = {
      contractVersion: ROUTE_TERRITORY_CONTRACT_VERSION,
      operationId: asRouteTerritoryOperationId('op-rt-1'),
      idempotencyKey: 'idem-rt-1',
      requestDigestSha256: SHA_1,
      tenantId: T1,
      routeVersionId: ROUTE2,
      deliveryRouteId: asDeliveryRouteId('dlv-route-2'),
      territoryId: TERR1,
      routeCode: 'r 101',
      name: 'Duplicate Route',
      description: null,
      stops: [makeStop()],
      evidenceRefs: [],
      requestedByActorId: ACTOR_DISP,
      requestedByActorKind: ActorKind.HumanUser,
      requestedByActorCategory: 'dispatcher',
      requestedAtUtc: '2026-06-15T08:00:00Z',
    };
    const rDup = validateCreateRouteRequest(dupRoute, activeTerr, { ...baseCtx, existingRoutes: [r1] });
    assert.equal(rDup.ok, false);
    assert.ok(rDup.findings.some((f) => f.code === RouteTerritoryErrorCode.DuplicateRouteCode));

    const retiredTerr = makeTerritory({ status: 'retired', retiredAtUtc: '2026-06-14T10:00:00Z' });
    const draftRoute = makeRoute({ status: 'draft', versionNumber: 1 });
    const activateReq: TransitionRouteRequest = {
      contractVersion: ROUTE_TERRITORY_CONTRACT_VERSION,
      operationId: asRouteTerritoryOperationId('op-act-1'),
      idempotencyKey: 'idem-act-1',
      requestDigestSha256: SHA_1,
      tenantId: T1,
      routeVersionId: ROUTE1,
      expectedVersionNumber: 1,
      targetStatus: 'active',
      reason: 'Activate route for operations',
      evidenceRefs: [makeEvidence('route_activation_approval', 'ev-act')],
      requestedByActorId: ACTOR_DISP,
      approverActorId: ACTOR_SUP,
      requestedByActorKind: ActorKind.HumanUser,
      requestedByActorCategory: 'supervisor',
      requestedAtUtc: '2026-06-15T08:00:00Z',
    };
    const rBlockedTerr = validateTransitionRouteRequest(activateReq, draftRoute, retiredTerr, baseCtx);
    assert.equal(rBlockedTerr.ok, false);
    assert.ok(rBlockedTerr.findings.some((f) => f.code === RouteTerritoryErrorCode.RouteActivationBlocked));
    assert.ok(rBlockedTerr.findings.some((f) => f.code === RouteTerritoryErrorCode.TerritoryNotActive));

    const rMissingTerr = validateTransitionRouteRequest(activateReq, draftRoute, undefined, baseCtx);
    assert.equal(rMissingTerr.ok, false);
    assert.ok(rMissingTerr.findings.some((f) => f.code === RouteTerritoryErrorCode.InvalidTerritoryReference));
  });

  it('rejects duplicate stop sequences, duplicate customers (unless policy allows), unverified customers, and bad visit windows', () => {
    const dupSeq = validateRouteStopDefinitions(
      [
        makeStop(),
        makeStop({
          stopId: asRouteStopTemplateId('stop-2'),
          sequenceNumber: 1,
          partyId: PARTY2,
          customerId: CUST2,
          outletId: OUTLET2,
        }),
      ],
      baseCtx,
    );
    assert.equal(dupSeq.ok, false);
    assert.ok(dupSeq.findings.some((f) => f.code === RouteTerritoryErrorCode.DuplicateStopSequence));

    const dupCust = validateRouteStopDefinitions(
      [makeStop(), makeStop({ stopId: asRouteStopTemplateId('stop-2'), sequenceNumber: 2 })],
      baseCtx,
    );
    assert.equal(dupCust.ok, false);
    assert.ok(dupCust.findings.some((f) => f.code === RouteTerritoryErrorCode.DuplicateCustomerInRoute));
    assert.equal(
      validateRouteStopDefinitions(
        [makeStop(), makeStop({ stopId: asRouteStopTemplateId('stop-2'), sequenceNumber: 2 })],
        { ...baseCtx, policyFlags: { allowDuplicateCustomersPerRoute: true } },
      ).ok,
      true,
    );

    const badWindow = validateRouteStopDefinitions(
      [makeStop({ plannedWindow: { startMinuteUtc: 600, endMinuteUtc: 540 } })],
      baseCtx,
    );
    assert.equal(badWindow.ok, false);
    assert.ok(badWindow.findings.some((f) => f.code === RouteTerritoryErrorCode.InvalidVisitWindow));

    const unverifiedCust = validateRouteStopDefinitions(
      [makeStop({ customerVerificationState: 'unverified' })],
      baseCtx,
    );
    assert.equal(unverifiedCust.ok, false);
    assert.ok(unverifiedCust.findings.some((f) => f.code === RouteTerritoryErrorCode.CustomerIdentityUnverified));

    const crossTenantStop = validateRouteStopDefinitions([makeStop({ tenantId: T2 })], baseCtx);
    assert.equal(crossTenantStop.ok, false);
    assert.ok(crossTenantStop.findings.some((f) => f.code === RouteTerritoryErrorCode.CrossTenantReference));
  });
});

describe('P9.04 — Customer Mappings & Route Assignments', () => {
  it('detects duplicate overlapping customer-to-territory and customer-to-route mappings', () => {
    const terr = makeTerritory();
    const route = makeRoute();
    const mTerr: CustomerTerritoryMapping = {
      contractVersion: ROUTE_TERRITORY_CONTRACT_VERSION,
      mappingId: asCustomerTerritoryMappingId('ctm-1'),
      tenantId: T1,
      territoryId: TERR1,
      partyId: PARTY1,
      customerId: CUST1,
      outletId: OUTLET1,
      customerVerificationState: 'verified_p5_ref',
      effectivePeriod: { validFromUtc: '2026-06-01T00:00:00Z', validUntilUtc: '2026-12-31T23:59:59Z' },
      status: 'active',
      version: 1,
      isLiveCustomerDirectoryVerified: false,
    };
    assert.equal(validateCustomerTerritoryMapping(mTerr, terr, baseCtx).ok, true);
    const rDupTerrMap = validateCustomerTerritoryMapping(
      { ...mTerr, mappingId: asCustomerTerritoryMappingId('ctm-2') },
      terr,
      { ...baseCtx, existingTerritoryMappings: [mTerr] },
    );
    assert.equal(rDupTerrMap.ok, false);
    assert.ok(rDupTerrMap.findings.some((f) => f.code === RouteTerritoryErrorCode.DuplicateMapping));

    const mRoute: CustomerRouteMapping = {
      contractVersion: ROUTE_TERRITORY_CONTRACT_VERSION,
      mappingId: asCustomerRouteMappingId('crm-1'),
      tenantId: T1,
      routeVersionId: ROUTE1,
      territoryId: TERR1,
      partyId: PARTY1,
      customerId: CUST1,
      outletId: OUTLET1,
      plannedSequenceNumber: 1,
      customerVerificationState: 'verified_p5_ref',
      effectivePeriod: { validFromUtc: '2026-06-01T00:00:00Z', validUntilUtc: '2026-12-31T23:59:59Z' },
      status: 'active',
      version: 1,
      isLiveCustomerDirectoryVerified: false,
    };
    assert.equal(validateCustomerRouteMapping(mRoute, route, baseCtx).ok, true);
    const rBadTerr = validateCustomerRouteMapping({ ...mRoute, territoryId: TERR2 }, route, baseCtx);
    assert.equal(rBadTerr.ok, false);
    assert.ok(rBadTerr.findings.some((f) => f.code === RouteTerritoryErrorCode.InvalidTerritoryReference));
  });

  it('rejects retired/unavailable vehicles, unverified driver refs, overlapping assignments, and gates P9-OD-04 reassignment', () => {
    const route = makeRoute();
    const vehicle = makeVehicle();
    const asn = makeRouteAssignment();
    assert.equal(validateRouteAssignmentRecord(asn, route, vehicle, baseCtx).ok, true);

    const retiredVeh = makeVehicle({
      status: 'retired',
      availability: 'retired_permanent',
      retiredAtUtc: '2026-06-14T10:00:00Z',
    });
    const rRet = validateRouteAssignmentRecord(asn, route, retiredVeh, baseCtx);
    assert.equal(rRet.ok, false);
    assert.ok(rRet.findings.some((f) => f.code === RouteTerritoryErrorCode.VehicleRetired));

    const unverifiedDrv = makeRouteAssignment({
      driverRef: makeDriverRef({ identityVerificationState: 'unverified' }),
    });
    const rUnv = validateRouteAssignmentRecord(unverifiedDrv, route, vehicle, baseCtx);
    assert.equal(rUnv.ok, false);
    assert.ok(rUnv.findings.some((f) => f.code === RouteTerritoryErrorCode.IdentityUnavailable));

    const overlap = makeRouteAssignment({
      routeAssignmentId: asRouteAssignmentId('rasn-2'),
      vehicleRefId: VEH2,
    });
    const rOv = validateNoRouteAssignmentConflicts([asn, overlap], baseCtx);
    assert.equal(rOv.ok, false);
    assert.ok(rOv.findings.some((f) => f.code === RouteTerritoryErrorCode.OverlappingAssignment));

    const reassign: ReassignRouteRequest = {
      contractVersion: ROUTE_TERRITORY_CONTRACT_VERSION,
      operationId: asRouteTerritoryOperationId('op-re-1'),
      idempotencyKey: 'idem-re-1',
      requestDigestSha256: SHA_1,
      tenantId: T1,
      previousRouteAssignmentId: asn.routeAssignmentId,
      previousRouteVersionId: ROUTE1,
      previousExpectedVersion: asn.version,
      replacementAssignment: makeRouteAssignment({
        routeAssignmentId: asRouteAssignmentId('rasn-2'),
        vehicleRefId: VEH2,
        supersedesRouteAssignmentId: asn.routeAssignmentId,
      }),
      reassignmentReason: 'Temporary vehicle swap',
      requestedByActorId: ACTOR_DISP,
      approverActorId: ACTOR_SUP,
      requestedByActorKind: ActorKind.HumanUser,
      requestedByActorCategory: 'dispatcher',
      evidenceRefs: [makeEvidence('reassignment_authorization', 'ev-re')],
      requestedAtUtc: '2026-06-15T08:00:00Z',
    };
    const veh2 = makeVehicle({
      vehicleRef: { tenantId: T1, vehicleRefId: VEH2, vehicleCode: 'TEST-VEH-2' },
    });
    // Blocked pending P9-OD-04
    const rOd04 = validateReassignRouteRequest(reassign, asn, route, veh2, baseCtx);
    assert.equal(rOd04.ok, false);
    assert.ok(rOd04.findings.some((f) => f.code === RouteTerritoryErrorCode.PolicyBoundaryBlocked));

    // Allowed when P9-OD-04 policy flag explicitly enabled
    assert.equal(
      validateReassignRouteRequest(reassign, asn, route, veh2, {
        ...baseCtx,
        policyFlags: { allowRouteReassignment: true },
        existingRouteAssignments: [asn],
      }).ok,
      true,
    );

    const cancelReq: CancelRouteAssignmentRequest = {
      contractVersion: ROUTE_TERRITORY_CONTRACT_VERSION,
      operationId: asRouteTerritoryOperationId('op-can-1'),
      idempotencyKey: 'idem-can-1',
      requestDigestSha256: SHA_1,
      tenantId: T1,
      routeAssignmentId: asn.routeAssignmentId,
      routeVersionId: ROUTE1,
      expectedVersion: asn.version,
      cancellationReason: 'Route cancelled for holiday',
      requestedByActorId: ACTOR_DISP,
      approverActorId: ACTOR_SUP,
      requestedByActorKind: ActorKind.HumanUser,
      requestedByActorCategory: 'dispatcher',
      evidenceRefs: [makeEvidence('cancellation_notice', 'ev-can')],
      requestedAtUtc: '2026-06-15T08:00:00Z',
    };
    assert.equal(validateCancelRouteAssignmentRequest(cancelReq, asn, baseCtx).ok, true);
  });
});

describe('P9.04 — Fail-Closed Authorities, Idempotency, Immutability, Purity & Barrel Isolation', () => {
  it('fails closed on missing authorities, replay conflicts, AI actors, malformed dates, and client bypass keys', () => {
    assert.equal(assertRouteTerritoryAuthorityAvailable('customerIdentityAuthority', baseCtx).ok, false);
    assert.equal(assertRouteTerritoryAuthorityAvailable('persistenceAuthority', baseCtx).ok, false);

    const prior = [
      {
        tenantId: T1,
        operationId: asRouteTerritoryOperationId('op-1'),
        idempotencyKey: 'idem-1',
        requestDigestSha256: SHA_1,
      },
    ];
    assert.equal(evaluateRouteTerritoryIdempotency(prior[0], prior).kind, 'replay_match');
    const mismatch = evaluateRouteTerritoryIdempotency({ ...prior[0], requestDigestSha256: SHA_2 }, prior);
    assert.equal(mismatch.kind, 'conflict');

    const badDate: CreateRouteAssignmentRequest = {
      contractVersion: ROUTE_TERRITORY_CONTRACT_VERSION,
      operationId: asRouteTerritoryOperationId('op-ca-1'),
      idempotencyKey: 'idem-ca-1',
      requestDigestSha256: SHA_1,
      tenantId: T1,
      assignment: makeRouteAssignment({
        effectivePeriod: {
          validFromUtc: '2026-02-29T06:00:00Z',
          validUntilUtc: '2026-03-01T06:00:00Z',
        },
      }),
      requestedByActorId: ACTOR_DISP,
      requestedByActorKind: ActorKind.HumanUser,
      requestedByActorCategory: 'dispatcher',
      requestedAtUtc: '2026-06-15T08:00:00Z',
    };
    const rBadDate = validateCreateRouteAssignmentRequest(badDate, makeRoute(), makeVehicle(), {
      ...baseCtx,
      requireAvailableAuthorities: ['persistenceAuthority'],
    });
    assert.equal(rBadDate.ok, false);
    assert.ok(rBadDate.findings.some((f) => f.code === RouteTerritoryErrorCode.InvalidEffectivePeriod));
    assert.ok(rBadDate.findings.some((f) => f.code === RouteTerritoryErrorCode.PersistenceUnavailable));

    const aiTrans = validateRouteTerritoryTransition({
      domain: 'territory',
      fromStatus: 'draft',
      toStatus: 'active',
      actorId: asActorId('ai-agent-1'),
      actorKind: ActorKind.AiAgent,
      actorCategory: 'supervisor',
      currentVersion: 1,
      nextVersion: 2,
      evidenceRefs: [makeEvidence('territory_approval')],
      tenantId: T1,
    });
    assert.equal(aiTrans.ok, false);
    assert.ok(aiTrans.findings.some((f) => f.code === RouteTerritoryErrorCode.AiActorForbidden));

    const bypass = { ...makeTerritory(), bypassSod: true };
    const rBypass = validateTerritoryRecord(bypass, baseCtx);
    assert.equal(rBypass.ok, false);
    assert.ok(rBypass.findings.some((f) => f.code === RouteTerritoryErrorCode.ClientAuthClaimForbidden));
  });

  it('never mutates deeply frozen inputs and passes static purity & barrel-isolation checks', () => {
    const terr = deepFreeze(makeTerritory());
    const route = deepFreeze(makeRoute());
    const before = JSON.stringify(route);
    const res1 = validateManagedRouteRecord(route, terr, baseCtx);
    const res2 = validateManagedRouteRecord(route, terr, baseCtx);
    assert.deepEqual(res1, res2);
    assert.equal(res1.ok, true);
    assert.equal(JSON.stringify(route), before);

    const forbidden = [
      'Date.now',
      'new Date(',
      'Math.random',
      '.localeCompare',
      'parseFloat',
      '.toFixed',
      'process.env',
      'localStorage',
      'sessionStorage',
      'console.log',
      'eval(',
      'new Function',
    ];
    for (const rel of ['src/shared/routeTerritoryContracts.ts', 'src/shared/routeTerritoryValidators.ts']) {
      const code = fs
        .readFileSync(path.resolve(process.cwd(), rel), 'utf8')
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/\/\/.*$/gm, '');
      for (const tok of forbidden) {
        assert.equal(code.includes(tok), false, `Forbidden token "${tok}" in ${rel}`);
      }
    }

    const barrel = fs.readFileSync(path.resolve(process.cwd(), 'src/shared/index.ts'), 'utf8');
    assert.equal(barrel.includes('routeTerritoryContracts'), false);
    assert.equal(barrel.includes('routeTerritoryValidators'), false);
  });
});
