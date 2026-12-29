/**
 * P9.03 — Adversarial Test Suite for Vehicle Registry & Fleet Assignment.
 *
 * Covers every P9.03 requirement: valid/invalid vehicle IDs, duplicate active
 * registrations, unsafe/zero/negative capacity values & unit mismatches, retired
 * & inactive vehicle assignments, malformed/unverified/AI/cross-tenant identity
 * refs, duplicate active assignments, overlapping intervals, conflicting active
 * trips, invalid reassignment/silent vehicle transfer/cancellation, lifecycle
 * state-machine transitions, malformed dates/intervals, duplicate operation IDs,
 * idempotency replay & payload conflict, input immutability, missing identity &
 * persistence authorities, static purity scan, and barrel isolation.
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
import { DELIVERY_LOCK_SUB_TIER } from '../src/shared/deliveryContracts.ts';
import { MAX_INVENTORY_SCALED_QUANTITY } from '../src/shared/inventory.ts';
import type { ScaledQuantity } from '../src/shared/quantity.ts';
import { ActorKind, type ActorId, type TenantId } from '../src/shared/security.ts';
import { asCustodianRefId } from '../src/shared/transferContracts.ts';
import type { DriverAssignmentRefId } from '../src/shared/vanLoadPlanningContracts.ts';
import {
  asVanCrewAssignmentId,
  asVanTripId,
  asVehicleReadinessCheckId,
} from '../src/shared/vanSalesContracts.ts';
import {
  asFleetOperationId,
  asSalesmanAssignmentRefId,
  asVehicleFleetEvidenceId,
  asVehicleRegistrationRefId,
  asVehicleRegistryRecordId,
  VEHICLE_FLEET_CONCURRENCY_BOUNDARY_NOTE,
  VEHICLE_FLEET_CONTRACT_VERSION,
  VEHICLE_FLEET_NON_CLAIMS,
  VEHICLE_FLEET_PRESERVED_DELIVERY_LOCK_SUB_TIER,
  VEHICLE_FLEET_PROPOSED_LOCK_SUB_TIER,
  VehicleFleetErrorCode,
  type CancelFleetAssignmentRequest,
  type CreateFleetAssignmentRequest,
  type CreateVehicleRequest,
  type DeactivateVehicleRequest,
  type DriverAssignmentRef,
  type FleetActiveTripSnapshot,
  type FleetVehicleAssignment,
  type ReassignVehicleRequest,
  type RetireVehicleRequest,
  type SalesmanAssignmentRef,
  type UpdateVehicleRequest,
  type VehicleCapacityEntry,
  type VehicleFleetEvidenceRef,
  type VehicleRegistryRecord,
} from '../src/shared/vehicleFleetContracts.ts';
import {
  assertFleetAuthorityAvailable,
  evaluateFleetIdempotency,
  normalizeVehicleRegistration,
  validateAssignmentEffectivePeriod,
  validateCancelFleetAssignmentRequest,
  validateCreateFleetAssignmentRequest,
  validateCreateVehicleRequest,
  validateDeactivateVehicleRequest,
  validateDriverAssignmentRef,
  validateFleetTransition,
  validateFleetVehicleAssignment,
  validateNoFleetAssignmentConflicts,
  validateReassignVehicleRequest,
  validateRetireVehicleRequest,
  validateSalesmanAssignmentRef,
  validateUpdateVehicleRequest,
  validateVehicleCapacityEntries,
  validateVehicleRegistrationRef,
  validateVehicleRegistryRecord,
  type FleetValidationContext,
} from '../src/shared/vehicleFleetValidators.ts';
import { asWarehouseId } from '../src/shared/warehouse.ts';

// ---------------------------------------------------------------------------
// Synthetic Test Fixtures (NO real vehicle or registration records)
// ---------------------------------------------------------------------------

const asTenantId = (v: string): TenantId => v as TenantId;
const asActorId = (v: string): ActorId => v as ActorId;
const asDriverAssignmentRefId = (v: string): DriverAssignmentRefId => v as DriverAssignmentRefId;

const T1 = asTenantId('tenant-test-a');
const T2 = asTenantId('tenant-test-b');
const WH1 = asWarehouseId('wh-test-01');
const VEH1 = asVehicleRefId('veh-test-01');
const VEH2 = asVehicleRefId('veh-test-02');
const UNIT_KG = asUnitId('unit-kg');
const UNIT_L = asUnitId('unit-l');
const ACTOR_FM = asActorId('actor-fm-01');
const ACTOR_DISP = asActorId('actor-disp-01');
const ACTOR_SUP = asActorId('actor-sup-01');
const ACTOR_DRV = asActorId('actor-drv-01');
const ACTOR_DRV2 = asActorId('actor-drv-02');
const ACTOR_SLS = asActorId('actor-sls-01');
const ACTOR_SLS2 = asActorId('actor-sls-02');
const SHA_1 = '1'.repeat(64);
const SHA_2 = '2'.repeat(64);

const baseCtx: FleetValidationContext = {
  expectedTenantId: T1,
  currentAsOfDateIso: '2026-06-15',
  currentAsOfUtc: '2026-06-15T08:00:00Z',
};

const qty = (v: bigint): ScaledQuantity => v as ScaledQuantity;

function makeEvidence(kind: VehicleFleetEvidenceRef['evidenceKind'], id = 'ev-1'): VehicleFleetEvidenceRef {
  return {
    evidenceId: asVehicleFleetEvidenceId(id),
    tenantId: T1,
    evidenceKind: kind,
    referenceCode: `REF-${id}`,
    digestSha256: SHA_1,
    capturedByActorId: ACTOR_FM,
    capturedAtUtc: '2026-06-15T07:00:00Z',
    storageAvailability: 'unavailable',
    isCryptographicallyAnchored: false,
  };
}

function makeVehicle(overrides: Partial<VehicleRegistryRecord> = {}): VehicleRegistryRecord {
  return {
    contractVersion: VEHICLE_FLEET_CONTRACT_VERSION,
    registryRecordId: asVehicleRegistryRecordId('vrec-01'),
    tenantId: T1,
    vehicleRef: { tenantId: T1, vehicleRefId: VEH1, vehicleCode: 'TEST-VEH-01' },
    registrationRef: {
      registrationRefId: asVehicleRegistrationRefId('reg-01'),
      tenantId: T1,
      rawRegistrationNumber: 'TST-001',
      normalizedRegistrationNumber: 'TST001',
      issuingJurisdiction: 'TEST-REGION',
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
        maxCapacity: qty(1_500_000n),
      },
    ],
    status: 'active',
    availability: 'available',
    activeReadinessCheckId: asVehicleReadinessCheckId('rd-01'),
    evidenceRefs: [makeEvidence('registration_document', 'ev-reg')],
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

function makeCustodian(actorId: ActorId, name = 'Synthetic Crew'): ResponsibleCustodian {
  return {
    kind: 'human_actor',
    tenantId: T1,
    custodianRefId: asCustodianRefId(`cref-${actorId}`),
    actorId,
    displayName: name,
  };
}

function makeDriverRef(overrides: Partial<DriverAssignmentRef> = {}): DriverAssignmentRef {
  return {
    driverAssignmentRefId: asDriverAssignmentRefId('dref-01'),
    tenantId: T1,
    driverActorId: ACTOR_DRV,
    driverActorKind: ActorKind.HumanUser,
    custodianRef: makeCustodian(ACTOR_DRV, 'Driver One'),
    externalUnresolvedHrRef: null,
    identityVerificationState: 'verified_actor_ref',
    hasCanonicalP5EmployeeId: false,
    isLiveHrDirectoryBacked: false,
    ...overrides,
  };
}

function makeSalesmanRef(overrides: Partial<SalesmanAssignmentRef> = {}): SalesmanAssignmentRef {
  return {
    salesmanAssignmentRefId: asSalesmanAssignmentRefId('sref-01'),
    tenantId: T1,
    salesmanActorId: ACTOR_SLS,
    salesmanActorKind: ActorKind.HumanUser,
    custodianRef: makeCustodian(ACTOR_SLS, 'Salesman One'),
    externalUnresolvedHrRef: null,
    identityVerificationState: 'verified_actor_ref',
    hasCanonicalP5EmployeeId: false,
    isLiveHrDirectoryBacked: false,
    ...overrides,
  };
}

function makeAssignment(overrides: Partial<FleetVehicleAssignment> = {}): FleetVehicleAssignment {
  return {
    contractVersion: VEHICLE_FLEET_CONTRACT_VERSION,
    assignmentId: asVanCrewAssignmentId('asn-01'),
    tenantId: T1,
    vehicleRefId: VEH1,
    vanTripId: null,
    role: 'driver',
    isPrimaryCustodian: true,
    driverRef: makeDriverRef(),
    salesmanRef: null,
    helperActorId: null,
    helperActorKind: null,
    helperCustodianRef: null,
    effectivePeriod: {
      validFromUtc: '2026-06-15T06:00:00Z',
      validUntilUtc: '2026-06-15T18:00:00Z',
    },
    status: 'active',
    isHistorical: false,
    supersedesAssignmentId: null,
    supersededByAssignmentId: null,
    proposedByActorId: ACTOR_DISP,
    approvedByActorId: ACTOR_SUP,
    cancelledByActorId: null,
    cancellationReason: null,
    evidenceRefs: [makeEvidence('assignment_approval', 'ev-asn')],
    version: 2,
    hasCanonicalP5EmployeeId: false,
    isLiveHrDirectoryBacked: false,
    authorizesLiveTrip: false,
    providesConcurrencySafety: false,
    ...overrides,
  };
}

function deepFreeze<T>(obj: T): T {
  if (obj !== null && typeof obj === 'object') {
    Object.freeze(obj);
    for (const val of Object.values(obj as Record<string, unknown>)) {
      deepFreeze(val);
    }
  }
  return obj;
}

// ---------------------------------------------------------------------------
// Suites
// ---------------------------------------------------------------------------

describe('P9.03 — Preserved Boundaries & Non-Claims', () => {
  it('preserves 5.75 lock sub-tier, keeps 5.85 proposed-only, and declares concurrency non-claims', () => {
    assert.equal(VEHICLE_FLEET_PRESERVED_DELIVERY_LOCK_SUB_TIER, '5.75');
    assert.equal(DELIVERY_LOCK_SUB_TIER, '5.75');
    assert.equal(VEHICLE_FLEET_PROPOSED_LOCK_SUB_TIER, '5.85');
    assert.equal(VEHICLE_FLEET_NON_CLAIMS.domainId, DomainId.CoreDistribution);
    assert.equal(VEHICLE_FLEET_NON_CLAIMS.aiAuthorityLevel, AiAuthorityLevel.None);
    assert.equal(VEHICLE_FLEET_NON_CLAIMS.hasCanonicalP5EmployeeId, false);
    assert.equal(VEHICLE_FLEET_NON_CLAIMS.providesDurableUniqueness, false);
    assert.equal(VEHICLE_FLEET_NON_CLAIMS.providesConcurrencySafety, false);
    assert.equal(VEHICLE_FLEET_NON_CLAIMS.executesLiveTrip, false);
    assert.equal(VEHICLE_FLEET_NON_CLAIMS.enablesWarehousePosting, false);
    assert.ok(VEHICLE_FLEET_CONCURRENCY_BOUNDARY_NOTE.includes('PostgreSQL'));
  });
});

describe('P9.03 — Vehicle Registry, Registration Uniqueness & Capacity Rules', () => {
  it('validates vehicle IDs, registration normalization, and rejects duplicate active registrations', () => {
    assert.equal(normalizeVehicleRegistration(' tst-001 '), 'TST001');
    assert.equal(normalizeVehicleRegistration('a'), null);
    assert.equal(normalizeVehicleRegistration('BAD\u0000REG'), null);

    const v1 = makeVehicle();
    assert.equal(validateVehicleRegistryRecord(v1, baseCtx).ok, true);

    const badId = makeVehicle({
      vehicleRef: { tenantId: T1, vehicleRefId: asVehicleRefId('bad id!'), vehicleCode: 'TEST-VEH-01' },
    });
    const rBadId = validateVehicleRegistryRecord(badId, baseCtx);
    assert.equal(rBadId.ok, false);
    assert.ok(rBadId.findings.some((f) => f.code === VehicleFleetErrorCode.InvalidIdentifier));

    const dupCreate: CreateVehicleRequest = {
      contractVersion: VEHICLE_FLEET_CONTRACT_VERSION,
      operationId: asFleetOperationId('op-cv-1'),
      idempotencyKey: 'idem-cv-1',
      requestDigestSha256: SHA_1,
      tenantId: T1,
      vehicleRef: { tenantId: T1, vehicleRefId: VEH2, vehicleCode: 'TEST-VEH-02' },
      registrationRef: {
        registrationRefId: asVehicleRegistrationRefId('reg-02'),
        tenantId: T1,
        rawRegistrationNumber: 'tst 001',
        normalizedRegistrationNumber: 'TST001',
        issuingJurisdiction: 'TEST-REGION',
        validUntilDateIso: '2027-06-15',
        isLiveRegistryVerified: false,
      },
      category: 'van_cargo',
      homeWarehouseId: WH1,
      capacityEntries: v1.capacityEntries,
      evidenceRefs: [makeEvidence('registration_document', 'ev-reg-2')],
      requestedByActorId: ACTOR_FM,
      requestedByActorKind: ActorKind.HumanUser,
      requestedByActorCategory: 'fleet_manager',
      requestedAtUtc: '2026-06-15T08:00:00Z',
    };
    const rDup = validateCreateVehicleRequest(dupCreate, { ...baseCtx, existingVehicles: [v1] });
    assert.equal(rDup.ok, false);
    assert.ok(rDup.findings.some((f) => f.code === VehicleFleetErrorCode.DuplicateRegistration));

    // Retired vehicle registration no longer collides as an active duplicate.
    const retiredV1 = makeVehicle({
      status: 'retired',
      availability: 'retired_permanent',
      retiredAtUtc: '2026-06-14T10:00:00Z',
    });
    assert.equal(
      validateCreateVehicleRequest(dupCreate, { ...baseCtx, existingVehicles: [retiredV1] }).ok,
      true,
    );

    const expiredReg = validateVehicleRegistrationRef(
      { ...v1.registrationRef, validUntilDateIso: '2026-06-01' },
      baseCtx,
    );
    assert.equal(expiredReg.ok, false);
    assert.ok(expiredReg.findings.some((f) => f.code === VehicleFleetErrorCode.InvalidRegistration));
  });

  it('rejects negative, zero, float, string, overflow capacity values and incompatible units', () => {
    const badValues: unknown[] = [0n, -10n, 100.5, 1000, '1000', MAX_INVENTORY_SCALED_QUANTITY + 1n];
    for (const bad of badValues) {
      const entries = [
        {
          dimension: 'gross_weight',
          unitId: UNIT_KG,
          unitCode: 'KG',
          unitDimension: UnitDimension.Mass,
          maxCapacity: bad as ScaledQuantity,
        },
      ];
      const res = validateVehicleCapacityEntries(entries);
      assert.equal(res.ok, false);
      assert.ok(res.findings.some((f) => f.code === VehicleFleetErrorCode.InvalidCapacityValue));
    }

    const wrongUnit: VehicleCapacityEntry[] = [
      {
        dimension: 'gross_weight',
        unitId: UNIT_L,
        unitCode: 'L',
        unitDimension: UnitDimension.Volume,
        maxCapacity: qty(500_000n),
      },
    ];
    const rUnit = validateVehicleCapacityEntries(wrongUnit);
    assert.equal(rUnit.ok, false);
    assert.ok(rUnit.findings.some((f) => f.code === VehicleFleetErrorCode.InvalidCapacityUnit));
  });

  it('blocks updates to retired vehicles and enforces SoD on retirement', () => {
    const retired = makeVehicle({
      status: 'retired',
      availability: 'retired_permanent',
      retiredAtUtc: '2026-06-14T10:00:00Z',
    });
    const upd: UpdateVehicleRequest = {
      contractVersion: VEHICLE_FLEET_CONTRACT_VERSION,
      operationId: asFleetOperationId('op-upd-1'),
      idempotencyKey: 'idem-upd-1',
      requestDigestSha256: SHA_1,
      tenantId: T1,
      registryRecordId: retired.registryRecordId,
      vehicleRefId: VEH1,
      expectedVersion: retired.version,
      category: 'van_chilled',
      evidenceRefs: [],
      reason: 'Attempted edit after retirement',
      requestedByActorId: ACTOR_FM,
      requestedByActorKind: ActorKind.HumanUser,
      requestedByActorCategory: 'fleet_manager',
      requestedAtUtc: '2026-06-15T08:00:00Z',
    };
    const rUpd = validateUpdateVehicleRequest(upd, retired, baseCtx);
    assert.equal(rUpd.ok, false);
    assert.ok(rUpd.findings.some((f) => f.code === VehicleFleetErrorCode.TerminalStateLocked));

    const active = makeVehicle();
    const selfRetire: RetireVehicleRequest = {
      contractVersion: VEHICLE_FLEET_CONTRACT_VERSION,
      operationId: asFleetOperationId('op-ret-1'),
      idempotencyKey: 'idem-ret-1',
      requestDigestSha256: SHA_1,
      tenantId: T1,
      registryRecordId: active.registryRecordId,
      vehicleRefId: VEH1,
      expectedVersion: active.version,
      reason: 'End of service life',
      evidenceRefs: [makeEvidence('retirement_certificate', 'ev-ret')],
      requestedByActorId: ACTOR_FM,
      approverActorId: ACTOR_FM,
      requestedByActorKind: ActorKind.HumanUser,
      requestedByActorCategory: 'fleet_manager',
      requestedAtUtc: '2026-06-15T08:00:00Z',
    };
    const rSelf = validateRetireVehicleRequest(selfRetire, active, baseCtx);
    assert.equal(rSelf.ok, false);
    assert.ok(rSelf.findings.some((f) => f.code === VehicleFleetErrorCode.SodViolation));

    const validDeactivate: DeactivateVehicleRequest = {
      contractVersion: VEHICLE_FLEET_CONTRACT_VERSION,
      operationId: asFleetOperationId('op-deact-1'),
      idempotencyKey: 'idem-deact-1',
      requestDigestSha256: SHA_1,
      tenantId: T1,
      registryRecordId: active.registryRecordId,
      vehicleRefId: VEH1,
      expectedVersion: active.version,
      targetStatus: 'maintenance',
      reason: 'Scheduled brake inspection',
      evidenceRefs: [makeEvidence('maintenance_work_order', 'ev-mwo')],
      requestedByActorId: ACTOR_FM,
      requestedByActorKind: ActorKind.HumanUser,
      requestedByActorCategory: 'fleet_manager',
      requestedAtUtc: '2026-06-15T08:00:00Z',
    };
    assert.equal(validateDeactivateVehicleRequest(validDeactivate, active, baseCtx).ok, true);
  });
});

describe('P9.03 — Identity, Roles, Vehicle Status & Assignment Conflicts', () => {
  it('rejects unverified/unavailable/AI/cross-tenant/vehicle-as-custodian driver & salesman refs', () => {
    assert.equal(validateDriverAssignmentRef(makeDriverRef(), baseCtx, VEH1).ok, true);
    assert.equal(validateSalesmanAssignmentRef(makeSalesmanRef(), baseCtx, VEH1).ok, true);

    const unverified = validateDriverAssignmentRef(
      makeDriverRef({ identityVerificationState: 'unverified' }),
      baseCtx,
      VEH1,
    );
    assert.equal(unverified.ok, false);
    assert.ok(unverified.findings.some((f) => f.code === VehicleFleetErrorCode.IdentityUnverified));

    const unavailable = validateSalesmanAssignmentRef(
      makeSalesmanRef({ identityVerificationState: 'unavailable' }),
      baseCtx,
      VEH1,
    );
    assert.equal(unavailable.ok, false);
    assert.ok(unavailable.findings.some((f) => f.code === VehicleFleetErrorCode.IdentityAuthorityUnavailable));

    const crossTenant = validateDriverAssignmentRef(makeDriverRef({ tenantId: T2 }), baseCtx, VEH1);
    assert.equal(crossTenant.ok, false);
    assert.ok(crossTenant.findings.some((f) => f.code === VehicleFleetErrorCode.CrossTenantReference));

    const aiDriver = validateDriverAssignmentRef(
      makeDriverRef({ driverActorKind: ActorKind.AiAgent as unknown as Exclude<ActorKind, ActorKind.AiAgent> }),
      baseCtx,
      VEH1,
    );
    assert.equal(aiDriver.ok, false);
    assert.ok(aiDriver.findings.some((f) => f.code === VehicleFleetErrorCode.AiActorForbidden));

    const vehAsDriver = validateDriverAssignmentRef(
      makeDriverRef({ driverActorId: VEH1 as unknown as ActorId }),
      baseCtx,
      VEH1,
    );
    assert.equal(vehAsDriver.ok, false);
    assert.ok(vehAsDriver.findings.some((f) => f.code === VehicleFleetErrorCode.VehicleAsCustodianForbidden));
  });

  it('blocks assignments to retired, inactive, maintenance, or unavailable vehicles and prevents role mixing', () => {
    const asn = makeAssignment();
    const retired = makeVehicle({
      status: 'retired',
      availability: 'retired_permanent',
      retiredAtUtc: '2026-06-14T10:00:00Z',
    });
    const rRet = validateFleetVehicleAssignment(asn, baseCtx, retired);
    assert.equal(rRet.ok, false);
    assert.ok(rRet.findings.some((f) => f.code === VehicleFleetErrorCode.VehicleRetired));

    const inactive = makeVehicle({ status: 'inactive', availability: 'inactive_hold' });
    const rInact = validateFleetVehicleAssignment(asn, baseCtx, inactive);
    assert.equal(rInact.ok, false);
    assert.ok(rInact.findings.some((f) => f.code === VehicleFleetErrorCode.VehicleUnavailable));

    const readinessBlocked = makeVehicle({ status: 'active', availability: 'readiness_blocked' });
    const rReady = validateFleetVehicleAssignment(asn, baseCtx, readinessBlocked);
    assert.equal(rReady.ok, false);
    assert.ok(rReady.findings.some((f) => f.code === VehicleFleetErrorCode.VehicleUnavailable));

    const mixedRole = makeAssignment({ salesmanRef: makeSalesmanRef() });
    const rMix = validateFleetVehicleAssignment(mixedRole, baseCtx, makeVehicle());
    assert.equal(rMix.ok, false);
    assert.ok(rMix.findings.some((f) => f.code === VehicleFleetErrorCode.RoleResponsibilityMismatch));

    const forgedLiveTrip = { ...asn, authorizesLiveTrip: true };
    const rTripAuth = validateFleetVehicleAssignment(forgedLiveTrip, baseCtx, makeVehicle());
    assert.equal(rTripAuth.ok, false);
    assert.ok(rTripAuth.findings.some((f) => f.code === VehicleFleetErrorCode.NonClaimBoundaryViolation));
  });

  it('detects duplicate IDs, duplicate active assignments, overlapping intervals, P9-OD-02, and conflicting active trips', () => {
    const a1 = makeAssignment();
    const rDupId = validateNoFleetAssignmentConflicts([a1, a1], baseCtx);
    assert.equal(rDupId.ok, false);
    assert.ok(rDupId.findings.some((f) => f.code === VehicleFleetErrorCode.DuplicateAssignmentId));

    const a2 = makeAssignment({
      assignmentId: asVanCrewAssignmentId('asn-02'),
      driverRef: makeDriverRef({ driverActorId: ACTOR_DRV2, custodianRef: makeCustodian(ACTOR_DRV2, 'Driver Two') }),
    });
    const rDupActive = validateNoFleetAssignmentConflicts([a1, a2], baseCtx);
    assert.equal(rDupActive.ok, false);
    assert.ok(rDupActive.findings.some((f) => f.code === VehicleFleetErrorCode.DuplicateActiveAssignment));

    const aOtherVeh = makeAssignment({
      assignmentId: asVanCrewAssignmentId('asn-03'),
      vehicleRefId: VEH2,
    });
    const rSameDrv = validateNoFleetAssignmentConflicts([a1, aOtherVeh], baseCtx);
    assert.equal(rSameDrv.ok, false);
    assert.ok(rSameDrv.findings.some((f) => f.code === VehicleFleetErrorCode.OverlappingAssignmentInterval));

    const s1 = makeAssignment({
      assignmentId: asVanCrewAssignmentId('asn-s1'),
      role: 'salesman',
      isPrimaryCustodian: false,
      driverRef: null,
      salesmanRef: makeSalesmanRef(),
    });
    const s2 = makeAssignment({
      assignmentId: asVanCrewAssignmentId('asn-s2'),
      role: 'salesman',
      isPrimaryCustodian: false,
      driverRef: null,
      salesmanRef: makeSalesmanRef({
        salesmanAssignmentRefId: asSalesmanAssignmentRefId('sref-02'),
        salesmanActorId: ACTOR_SLS2,
        custodianRef: makeCustodian(ACTOR_SLS2, 'Salesman Two'),
      }),
    });
    const rOd02 = validateNoFleetAssignmentConflicts([s1, s2], baseCtx);
    assert.equal(rOd02.ok, false);
    assert.ok(rOd02.findings.some((f) => f.code === VehicleFleetErrorCode.PolicyBoundaryBlocked));
    assert.equal(
      validateNoFleetAssignmentConflicts([s1, s2], {
        ...baseCtx,
        policyFlags: { allowMultipleSalesmenPerVehicle: true },
      }).ok,
      true,
    );

    const activeTrip: FleetActiveTripSnapshot = {
      tenantId: T1,
      vanTripId: asVanTripId('trip-live-1'),
      vehicleRefId: VEH1,
      plannedDateIso: '2026-06-15',
      windowStartUtc: '2026-06-15T07:00:00Z',
      windowEndUtc: '2026-06-15T16:00:00Z',
      status: 'in_progress',
    };
    const rTripConflict = validateNoFleetAssignmentConflicts([a1], {
      ...baseCtx,
      existingActiveTrips: [activeTrip],
    });
    assert.equal(rTripConflict.ok, false);
    assert.ok(rTripConflict.findings.some((f) => f.code === VehicleFleetErrorCode.ConflictingActiveTrip));
  });
});

describe('P9.03 — Reassignment, Cancellation, Transitions & Period Validation', () => {
  it('blocks silent transfer on reassignment and allows properly linked reassignment', () => {
    const prev = makeAssignment();
    const targetVeh = makeVehicle({
      registryRecordId: asVehicleRegistryRecordId('vrec-02'),
      vehicleRef: { tenantId: T1, vehicleRefId: VEH2, vehicleCode: 'TEST-VEH-02' },
      registrationRef: {
        registrationRefId: asVehicleRegistrationRefId('reg-02'),
        tenantId: T1,
        rawRegistrationNumber: 'TST-002',
        normalizedRegistrationNumber: 'TST002',
        issuingJurisdiction: 'TEST-REGION',
        validUntilDateIso: '2027-06-15',
        isLiveRegistryVerified: false,
      },
    });
    const silent: ReassignVehicleRequest = {
      contractVersion: VEHICLE_FLEET_CONTRACT_VERSION,
      operationId: asFleetOperationId('op-re-1'),
      idempotencyKey: 'idem-re-1',
      requestDigestSha256: SHA_1,
      tenantId: T1,
      previousAssignmentId: prev.assignmentId,
      previousVehicleRefId: VEH1,
      previousExpectedVersion: prev.version,
      replacementAssignment: makeAssignment({ vehicleRefId: VEH2 }), // SAME assignmentId!
      reassignmentReason: 'Vehicle switched due to tyre issue',
      requestedByActorId: ACTOR_DISP,
      approverActorId: ACTOR_SUP,
      requestedByActorKind: ActorKind.HumanUser,
      requestedByActorCategory: 'dispatcher',
      evidenceRefs: [makeEvidence('reassignment_authorization', 'ev-re')],
      requestedAtUtc: '2026-06-15T08:00:00Z',
    };
    const rSilent = validateReassignVehicleRequest(silent, prev, targetVeh, baseCtx);
    assert.equal(rSilent.ok, false);
    assert.ok(rSilent.findings.some((f) => f.code === VehicleFleetErrorCode.SilentVehicleTransferForbidden));

    const validReassign: ReassignVehicleRequest = {
      ...silent,
      replacementAssignment: makeAssignment({
        assignmentId: asVanCrewAssignmentId('asn-02'),
        vehicleRefId: VEH2,
        supersedesAssignmentId: prev.assignmentId,
      }),
    };
    assert.equal(
      validateReassignVehicleRequest(validReassign, prev, targetVeh, {
        ...baseCtx,
        existingAssignments: [prev],
      }).ok,
      true,
    );
  });

  it('blocks cancelling terminal/historical assignments and enforces transition rules & malformed dates', () => {
    const historical = makeAssignment({ status: 'completed', isHistorical: true });
    const cancelReq: CancelFleetAssignmentRequest = {
      contractVersion: VEHICLE_FLEET_CONTRACT_VERSION,
      operationId: asFleetOperationId('op-can-1'),
      idempotencyKey: 'idem-can-1',
      requestDigestSha256: SHA_1,
      tenantId: T1,
      assignmentId: historical.assignmentId,
      vehicleRefId: VEH1,
      expectedVersion: historical.version,
      targetStatus: 'cancelled',
      cancellationReason: 'No longer needed',
      requestedByActorId: ACTOR_DISP,
      approverActorId: ACTOR_SUP,
      requestedByActorKind: ActorKind.HumanUser,
      requestedByActorCategory: 'dispatcher',
      evidenceRefs: [makeEvidence('cancellation_notice', 'ev-can')],
      requestedAtUtc: '2026-06-15T08:00:00Z',
    };
    const rCancel = validateCancelFleetAssignmentRequest(cancelReq, historical, baseCtx);
    assert.equal(rCancel.ok, false);
    assert.ok(rCancel.findings.some((f) => f.code === VehicleFleetErrorCode.HistoricalRecordImmutable));

    const badPeriod = validateAssignmentEffectivePeriod({
      validFromUtc: '2026-06-15T18:00:00Z',
      validUntilUtc: '2026-06-15T06:00:00Z',
    });
    assert.equal(badPeriod.ok, false);
    assert.ok(badPeriod.findings.some((f) => f.code === VehicleFleetErrorCode.InvalidEffectivePeriod));

    const badLeap = validateAssignmentEffectivePeriod({
      validFromUtc: '2026-02-29T06:00:00Z',
      validUntilUtc: '2026-03-01T06:00:00Z',
    });
    assert.equal(badLeap.ok, false);
    assert.ok(badLeap.findings.some((f) => f.code === VehicleFleetErrorCode.InvalidTimestamp));

    const badTransition = validateFleetTransition({
      domain: 'vehicle_registry',
      fromStatus: 'draft',
      toStatus: 'active',
      actorId: ACTOR_DISP,
      actorKind: ActorKind.HumanUser,
      actorCategory: 'dispatcher', // NOT authorized
      currentVersion: 1,
      nextVersion: 2,
      evidenceRefs: [],
      tenantId: T1,
    });
    assert.equal(badTransition.ok, false);
    assert.ok(badTransition.findings.some((f) => f.code === VehicleFleetErrorCode.UnauthorizedActorCategory));
    assert.ok(badTransition.findings.some((f) => f.code === VehicleFleetErrorCode.MissingEvidence));
  });
});

describe('P9.03 — Idempotency, Authorities, Immutability, Security, Purity & Barrel Isolation', () => {
  it('handles replay match, payload mismatch conflict, and duplicate operationId', () => {
    const prior = [
      {
        tenantId: T1,
        operationId: asFleetOperationId('op-1'),
        idempotencyKey: 'idem-1',
        requestDigestSha256: SHA_1,
      },
    ];
    assert.equal(evaluateFleetIdempotency(prior[0], prior).kind, 'replay_match');

    const conflict = evaluateFleetIdempotency(
      { ...prior[0], requestDigestSha256: SHA_2 },
      prior,
    );
    assert.equal(conflict.kind, 'conflict');
    if (conflict.kind === 'conflict') {
      assert.equal(conflict.finding.code, VehicleFleetErrorCode.IdempotencyPayloadConflict);
    }

    const dupOp = evaluateFleetIdempotency(
      {
        tenantId: T1,
        operationId: asFleetOperationId('op-1'),
        idempotencyKey: 'idem-2',
        requestDigestSha256: SHA_2,
      },
      prior,
    );
    assert.equal(dupOp.kind, 'conflict');
    if (dupOp.kind === 'conflict') {
      assert.equal(dupOp.finding.code, VehicleFleetErrorCode.DuplicateOperationId);
    }
  });

  it('fails closed on missing identity/persistence/registry authorities and client-forged auth claims', () => {
    const rId = assertFleetAuthorityAvailable('identityAuthority', baseCtx);
    assert.equal(rId.ok, false);
    assert.equal(rId.findings[0]?.code, VehicleFleetErrorCode.IdentityAuthorityUnavailable);

    const rDb = assertFleetAuthorityAvailable('persistenceAuthority', baseCtx);
    assert.equal(rDb.ok, false);
    assert.equal(rDb.findings[0]?.code, VehicleFleetErrorCode.PersistenceAuthorityUnavailable);

    const rReg = assertFleetAuthorityAvailable('vehicleRegistryAuthority', baseCtx);
    assert.equal(rReg.ok, false);
    assert.equal(rReg.findings[0]?.code, VehicleFleetErrorCode.RegistryAuthorityUnavailable);

    const req: CreateFleetAssignmentRequest = {
      contractVersion: VEHICLE_FLEET_CONTRACT_VERSION,
      operationId: asFleetOperationId('op-ca-1'),
      idempotencyKey: 'idem-ca-1',
      requestDigestSha256: SHA_1,
      tenantId: T1,
      assignment: makeAssignment(),
      requestedByActorId: ACTOR_DISP,
      requestedByActorKind: ActorKind.HumanUser,
      requestedByActorCategory: 'dispatcher',
      requestedAtUtc: '2026-06-15T08:00:00Z',
    };
    const rBlocked = validateCreateFleetAssignmentRequest(req, makeVehicle(), {
      ...baseCtx,
      requireAvailableAuthorities: ['identityAuthority', 'persistenceAuthority'],
    });
    assert.equal(rBlocked.ok, false);
    assert.ok(rBlocked.findings.some((f) => f.code === VehicleFleetErrorCode.IdentityAuthorityUnavailable));
    assert.ok(rBlocked.findings.some((f) => f.code === VehicleFleetErrorCode.PersistenceAuthorityUnavailable));

    const forgedAuth = { ...req, isAuthorized: true };
    const rForged = validateCreateFleetAssignmentRequest(forgedAuth, makeVehicle(), baseCtx);
    assert.equal(rForged.ok, false);
    assert.ok(rForged.findings.some((f) => f.code === VehicleFleetErrorCode.ClientAuthClaimForbidden));
  });

  it('never mutates deeply frozen inputs and remains deterministic across repeat runs', () => {
    const vehicle = deepFreeze(makeVehicle());
    const assignment = deepFreeze(makeAssignment());
    const beforeVehicle = JSON.stringify(vehicle, (_k, v) => (typeof v === 'bigint' ? v.toString() : v));
    const beforeAssignment = JSON.stringify(assignment, (_k, v) => (typeof v === 'bigint' ? v.toString() : v));

    const r1 = validateFleetVehicleAssignment(assignment, baseCtx, vehicle);
    const r2 = validateFleetVehicleAssignment(assignment, baseCtx, vehicle);
    assert.deepEqual(r1, r2);
    assert.equal(r1.ok, true);

    assert.equal(
      JSON.stringify(vehicle, (_k, v) => (typeof v === 'bigint' ? v.toString() : v)),
      beforeVehicle,
    );
    assert.equal(
      JSON.stringify(assignment, (_k, v) => (typeof v === 'bigint' ? v.toString() : v)),
      beforeAssignment,
    );
  });

  it('passes static purity scan and verifies src/shared/index.ts does not export P9.03 modules', () => {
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
    for (const rel of ['src/shared/vehicleFleetContracts.ts', 'src/shared/vehicleFleetValidators.ts']) {
      const text = fs
        .readFileSync(path.resolve(process.cwd(), rel), 'utf8')
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/\/\/.*$/gm, '');
      for (const token of forbidden) {
        assert.equal(text.includes(token), false, `Forbidden token "${token}" in ${rel}`);
      }
    }

    const barrel = fs.readFileSync(path.resolve(process.cwd(), 'src/shared/index.ts'), 'utf8');
    assert.equal(barrel.includes('vehicleFleetContracts'), false);
    assert.equal(barrel.includes('vehicleFleetValidators'), false);
  });
});
