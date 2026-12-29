/**
 * P9.08 — Pre-Trip Readiness & Vehicle Dispatch Check Adversarial Tests.
 *
 * Pure, deterministic tests over `src/shared/preTripReadinessContracts.ts` and
 * `src/shared/preTripReadinessValidators.ts`. Uses synthetic fixtures only —
 * zero invented HR/EmployeeId, live inspections, GPS/telematics, or stock rows.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { asVehicleRefId } from '../src/shared/custodyContracts.ts';
import type { CustomerVisitRecord } from '../src/shared/customerVisitContracts.ts';
import { DELIVERY_LOCK_SUB_TIER, asDeliveryRouteId } from '../src/shared/deliveryContracts.ts';
import type { OutletId } from '../src/shared/outletIdentityContracts.ts';
import type { CustomerId, PartyId } from '../src/shared/partyIdentityContracts.ts';
import {
  PRE_TRIP_PRESERVED_DELIVERY_LOCK_SUB_TIER,
  PRE_TRIP_PROPOSED_LOCK_SUB_TIER,
  PRE_TRIP_READINESS_CONCURRENCY_BOUNDARY_NOTE,
  PRE_TRIP_READINESS_CONTRACT_VERSION,
  PRE_TRIP_READINESS_NON_CLAIMS,
  PRE_TRIP_READINESS_PERMISSIONS,
  PRE_TRIP_READINESS_TERMINAL_STATUSES,
  PreTripReadinessErrorCode,
  asPreTripReadinessAssessmentId,
  asReadinessEvidenceRefId,
  asReadinessOperationId,
  asReadinessPolicyRefId,
  type PreTripReadinessAssessment,
  type ReadinessDocumentRef,
  type ReadinessPolicyContext,
  type SafetyChecklistItem,
  type TransitionPreTripReadinessRequest,
} from '../src/shared/preTripReadinessContracts.ts';
import {
  assertPreTripReadinessAuthorityAvailable,
  evaluatePreTripReadiness,
  evaluatePreTripReadinessIdempotency,
  validateTransitionPreTripReadinessRequest,
  type PreTripReadinessValidationContext,
} from '../src/shared/preTripReadinessValidators.ts';
import {
  ROUTE_TERRITORY_CONTRACT_VERSION,
  type ManagedRouteRecord,
} from '../src/shared/routeTerritoryContracts.ts';
import { ActorKind, type ActorId, type TenantId } from '../src/shared/security.ts';
import { asCustodianRefId } from '../src/shared/transferContracts.ts';
import type { DriverAssignmentRefId } from '../src/shared/vanLoadPlanningContracts.ts';
import {
  VAN_LOADING_CONTRACT_VERSION,
  type VanLoadingRequest,
} from '../src/shared/vanLoadingContracts.ts';
import {
  asCustomerVisitId,
  asRouteStopTemplateId,
  asRouteVersionId,
  asSalesTerritoryId,
  asVanLoadOrderId,
  asVanStockSnapshotId,
  asVanTripId,
  asVehicleReadinessCheckId,
} from '../src/shared/vanSalesContracts.ts';
import {
  VEHICLE_FLEET_CONTRACT_VERSION,
  asSalesmanAssignmentRefId,
  asVehicleRegistrationRefId,
  asVehicleRegistryRecordId,
  type DriverAssignmentRef,
  type SalesmanAssignmentRef,
  type VehicleRegistryRecord,
} from '../src/shared/vehicleFleetContracts.ts';
import {
  VEHICLE_STOCK_CONTRACT_VERSION,
  asVehicleStockReconciliationRunId,
  type VehicleStockReconciliationRecord,
  type VehicleStockVisibilitySnapshot,
} from '../src/shared/vehicleStockContracts.ts';
import type { WarehouseId } from '../src/shared/warehouse.ts';

// ---------------------------------------------------------------------------
// Local Test-Only Branded Casts & Synthetic Fixtures
// ---------------------------------------------------------------------------

const asTenantId = (v: string): TenantId => v as TenantId;
const asActorId = (v: string): ActorId => v as ActorId;
const asPartyId = (v: string): PartyId => v as PartyId;
const asCustomerId = (v: string): CustomerId => v as CustomerId;
const asOutletId = (v: string): OutletId => v as OutletId;
const asDriverAssignmentRefId = (v: string): DriverAssignmentRefId => v as DriverAssignmentRefId;
const asWarehouseId = (v: string): WarehouseId => v as WarehouseId;

const TENANT_A = asTenantId('tenant-a');
const TENANT_B = asTenantId('tenant-b');
const ASSESSOR_ID = asActorId('actor-inspector-01');
const REVIEWER_ID = asActorId('actor-supervisor-01');
const DRIVER_ACTOR = asActorId('actor-driver-01');
const SALESMAN_ACTOR = asActorId('actor-salesman-01');
const VEHICLE_ID = asVehicleRefId('veh-van-01');
const TERRITORY_ID = asSalesTerritoryId('terr-north-01');
const ROUTE_VER_ID = asRouteVersionId('route-ver-01');
const VISIT_ID = asCustomerVisitId('visit-01');
const LOAD_REQ_ID = asVanLoadOrderId('load-req-01');
const SNAPSHOT_ID = asVanStockSnapshotId('snap-01');
const RECON_ID = asVehicleStockReconciliationRunId('recon-01');
const SHA_A = 'a'.repeat(64);
const SHA_B = 'b'.repeat(64);

const AS_OF_DATE = '2026-12-27';
const AS_OF_UTC = '2026-12-27T08:00:00Z';

function deepFreeze<T>(obj: T): T {
  if (obj === null || typeof obj !== 'object') return obj;
  Object.freeze(obj);
  for (const key of Object.keys(obj as Record<string, unknown>)) {
    deepFreeze((obj as Record<string, unknown>)[key]);
  }
  return obj;
}

function makeDoc(overrides?: Partial<ReadinessDocumentRef>): ReadinessDocumentRef {
  return {
    evidenceRefId: asReadinessEvidenceRefId('ev-doc-01'),
    tenantId: TENANT_A,
    documentKind: 'registration_document',
    referenceCode: 'REF-REG-2026-01',
    digestSha256: SHA_A,
    capturedAtUtc: '2026-12-27T06:00:00Z',
    validUntilDateIso: '2027-06-30',
    verificationState: 'verified_actor_ref',
    storageAvailability: 'available',
    isLiveVerified: false,
    ...overrides,
  };
}

function makeAllPassSafetyChecklist(): SafetyChecklistItem[] {
  const codes = [
    'brakes',
    'lights',
    'tires',
    'fire_extinguisher',
    'first_aid_kit',
    'mirrors_visibility',
    'seatbelts',
    'cargo_restraint',
  ] as const;
  return codes.map((itemCode) => ({
    itemCode,
    mandatory: true,
    outcome: 'pass',
    evidenceRefId: asReadinessEvidenceRefId(`ev-safety-${itemCode}`),
    note: null,
  }));
}

function makePolicy(overrides?: Partial<ReadinessPolicyContext>): ReadinessPolicyContext {
  return {
    policyRefId: asReadinessPolicyRefId('pol-ptr-01'),
    tenantId: TENANT_A,
    maxEvidenceAgeMinutes: 240,
    requiredSafetyItems: ['brakes', 'lights', 'tires', 'fire_extinguisher', 'cargo_restraint'],
    requireQualificationDocs: true,
    allowReadyWithWarnings: true,
    policyRatified: true,
    ...overrides,
  };
}

function makeDriverRef(overrides?: Partial<DriverAssignmentRef>): DriverAssignmentRef {
  return {
    driverAssignmentRefId: asDriverAssignmentRefId('drv-asgn-01'),
    tenantId: TENANT_A,
    driverActorId: DRIVER_ACTOR,
    driverActorKind: ActorKind.HumanUser,
    custodianRef: {
      kind: 'assigned_driver',
      tenantId: TENANT_A,
      custodianRefId: asCustodianRefId('cust-drv-01'),
      actorId: DRIVER_ACTOR,
      displayName: 'Driver One',
      driverAssignmentRef: 'drv-asgn-01',
    },
    externalUnresolvedHrRef: null,
    identityVerificationState: 'verified_actor_ref',
    hasCanonicalP5EmployeeId: false,
    isLiveHrDirectoryBacked: false,
    ...overrides,
  };
}

function makeSalesmanRef(overrides?: Partial<SalesmanAssignmentRef>): SalesmanAssignmentRef {
  return {
    salesmanAssignmentRefId: asSalesmanAssignmentRefId('sls-asgn-01'),
    tenantId: TENANT_A,
    salesmanActorId: SALESMAN_ACTOR,
    salesmanActorKind: ActorKind.HumanUser,
    custodianRef: {
      kind: 'human_actor',
      tenantId: TENANT_A,
      custodianRefId: asCustodianRefId('cust-sls-01'),
      actorId: SALESMAN_ACTOR,
      displayName: 'Salesman One',
    },
    externalUnresolvedHrRef: null,
    identityVerificationState: 'verified_actor_ref',
    hasCanonicalP5EmployeeId: false,
    isLiveHrDirectoryBacked: false,
    ...overrides,
  };
}

function makeVehicleRecord(overrides?: Partial<VehicleRegistryRecord>): VehicleRegistryRecord {
  return {
    contractVersion: VEHICLE_FLEET_CONTRACT_VERSION,
    registryRecordId: asVehicleRegistryRecordId('vreg-01'),
    tenantId: TENANT_A,
    vehicleRef: {
      tenantId: TENANT_A,
      vehicleRefId: VEHICLE_ID,
      vehicleCode: 'VAN-01',
    },
    registrationRef: {
      registrationRefId: asVehicleRegistrationRefId('reg-ref-01'),
      tenantId: TENANT_A,
      rawRegistrationNumber: 'ABC-1234',
      normalizedRegistrationNumber: 'ABC1234',
      issuingJurisdiction: 'SYNTH',
      validUntilDateIso: '2027-06-30',
      isLiveRegistryVerified: false,
    },
    category: 'van_cargo',
    homeWarehouseId: asWarehouseId('wh-main-01'),
    capacityEntries: [],
    status: 'active',
    availability: 'available',
    activeReadinessCheckId: asVehicleReadinessCheckId('vrcheck-01'),
    evidenceRefs: [],
    historicalAssignmentCount: 0,
    version: 1,
    createdAtUtc: '2026-12-01T00:00:00Z',
    updatedAtUtc: '2026-12-27T00:00:00Z',
    retiredAtUtc: null,
    isLiveVehicleRegistryBacked: false,
    providesDurableUniqueness: false,
    ...overrides,
  };
}

function makeRouteRecord(overrides?: Partial<ManagedRouteRecord>): ManagedRouteRecord {
  return {
    contractVersion: ROUTE_TERRITORY_CONTRACT_VERSION,
    routeVersionId: ROUTE_VER_ID,
    deliveryRouteId: asDeliveryRouteId('del-route-01'),
    tenantId: TENANT_A,
    territoryId: TERRITORY_ID,
    routeCode: 'NORTH-1',
    normalizedRouteCode: 'NORTH1',
    name: 'North Route 1',
    description: null,
    versionNumber: 1,
    status: 'active',
    supersedesRouteVersionId: null,
    stops: [],
    evidenceRefs: [],
    createdAtUtc: '2026-12-01T00:00:00Z',
    updatedAtUtc: '2026-12-27T00:00:00Z',
    retiredAtUtc: null,
    isLiveGpsOrMapBacked: false,
    providesRouteOptimization: false,
    providesDurableUniqueness: false,
    ...overrides,
  };
}

function makeVisitRecord(overrides?: Partial<CustomerVisitRecord>): CustomerVisitRecord {
  return {
    contractVersion: 'p9.05.v1',
    visitId: VISIT_ID,
    tenantId: TENANT_A,
    partyId: asPartyId('party-01'),
    customerId: asCustomerId('cust-01'),
    outletId: asOutletId('outlet-01'),
    customerVerificationState: 'verified_p5_ref',
    territoryId: TERRITORY_ID,
    routeVersionId: ROUTE_VER_ID,
    routeStopId: asRouteStopTemplateId('stop-01'),
    plannedDateIso: AS_OF_DATE,
    plannedWindow: { startMinuteUtc: 540, endMinuteUtc: 600 },
    priority: 'normal',
    purpose: 'sales_order',
    vanTripId: asVanTripId('trip-01'),
    vehicleRefId: VEHICLE_ID,
    linkedFleetAssignmentId: null,
    driverRef: null,
    salesmanRef: null,
    status: 'ASSIGNED',
    statusReason: null,
    rescheduledFromVisitId: null,
    rescheduledToVisitId: null,
    nextPlannedDateIso: null,
    nextPlannedWindow: null,
    evidence: null,
    version: 1,
    createdAtUtc: '2026-12-26T10:00:00Z',
    updatedAtUtc: '2026-12-26T10:00:00Z',
    hasCanonicalP5EmployeeId: false,
    ownsOrderOrSalesAuthority: false,
    authorizesAttendanceOrPresence: false,
    providesDurableUniqueness: false,
    ...overrides,
  };
}

function makeLoadingRequest(overrides?: Partial<VanLoadingRequest>): VanLoadingRequest {
  return {
    contractVersion: VAN_LOADING_CONTRACT_VERSION,
    loadRequestId: LOAD_REQ_ID,
    tenantId: TENANT_A,
    vanTripId: asVanTripId('trip-01'),
    warehouseId: asWarehouseId('wh-main-01'),
    vehicleRefId: VEHICLE_ID,
    routeVersionId: ROUTE_VER_ID,
    territoryId: TERRITORY_ID,
    loadingWindow: { startUtc: '2026-12-27T05:00:00Z', endUtc: '2026-12-27T07:00:00Z' },
    lines: [],
    status: 'VERIFIED',
    statusReason: null,
    approvalRefId: null,
    requestedByActorId: ASSESSOR_ID,
    requestedByActorKind: ActorKind.HumanUser,
    approvedByActorId: REVIEWER_ID,
    verifiedByActorId: REVIEWER_ID,
    evidenceRefs: [],
    warehouseExecutionRef: null,
    version: 3,
    createdAtUtc: '2026-12-27T04:00:00Z',
    updatedAtUtc: '2026-12-27T07:00:00Z',
    stockPosted: false,
    enablesWarehousePosting: false,
    isDispatchAuthorization: false,
    providesDurableUniqueness: false,
    ...overrides,
  };
}

function makeStockSnapshot(
  overrides?: Partial<VehicleStockVisibilitySnapshot>,
): VehicleStockVisibilitySnapshot {
  return {
    contractVersion: VEHICLE_STOCK_CONTRACT_VERSION,
    snapshotId: SNAPSHOT_ID,
    tenantId: TENANT_A,
    vehicleRefId: VEHICLE_ID,
    vanTripId: asVanTripId('trip-01'),
    asOfUtc: '2026-12-27T07:30:00Z',
    asOfBusinessDateIso: AS_OF_DATE,
    sourceFreshness: 'fresh',
    lines: [],
    isAuthoritativeStockLedger: false,
    isSellableOrAllocatable: false,
    stockPosted: false,
    enablesWarehousePosting: false,
    providesConcurrencySafety: false,
    ...overrides,
  };
}

function makeStockRecon(
  overrides?: Partial<VehicleStockReconciliationRecord>,
): VehicleStockReconciliationRecord {
  return {
    contractVersion: VEHICLE_STOCK_CONTRACT_VERSION,
    reconciliationRunId: RECON_ID,
    tenantId: TENANT_A,
    vehicleRefId: VEHICLE_ID,
    vanTripId: asVanTripId('trip-01'),
    status: 'RECONCILED_VIEW',
    statusReason: null,
    preparedByActorId: ASSESSOR_ID,
    preparedByActorKind: ActorKind.HumanUser,
    reviewedByActorId: REVIEWER_ID,
    asOfUtc: '2026-12-27T07:30:00Z',
    asOfBusinessDateIso: AS_OF_DATE,
    lines: [],
    version: 2,
    createdAtUtc: '2026-12-27T07:00:00Z',
    updatedAtUtc: '2026-12-27T07:30:00Z',
    stockAdjustmentPosted: false,
    enablesStockAdjustment: false,
    enablesWarehousePosting: false,
    isAuthoritativeStockLedger: false,
    ...overrides,
  };
}

function makeAssessment(
  overrides?: Partial<PreTripReadinessAssessment>,
): PreTripReadinessAssessment {
  return {
    contractVersion: PRE_TRIP_READINESS_CONTRACT_VERSION,
    assessmentId: asPreTripReadinessAssessmentId('ptr-01'),
    tenantId: TENANT_A,
    vanTripId: asVanTripId('trip-01'),
    plannedTripStartUtc: '2026-12-27T09:00:00Z',
    plannedTripEndUtc: '2026-12-27T17:00:00Z',
    assessedAtUtc: '2026-12-27T07:45:00Z',
    assessedByActorId: ASSESSOR_ID,
    assessedByActorKind: ActorKind.HumanUser,
    reviewedByActorId: null,
    status: 'READY_FOR_REVIEW',
    statusReason: null,
    supersedesAssessmentId: null,
    reassessmentHistory: [],
    vehicle: {
      vehicleRefId: VEHICLE_ID,
      readinessCheckId: asVehicleReadinessCheckId('vrcheck-01'),
      registryStatus: 'active',
      availabilityState: 'available',
      registrationDoc: makeDoc({
        evidenceRefId: asReadinessEvidenceRefId('ev-reg-01'),
        documentKind: 'registration_document',
      }),
      maintenanceInspectionDoc: makeDoc({
        evidenceRefId: asReadinessEvidenceRefId('ev-maint-01'),
        documentKind: 'inspection_certificate',
      }),
      capacityCompatible: true,
      safetyChecklist: makeAllPassSafetyChecklist(),
      activeBlockingDefects: [],
    },
    personnel: {
      driverRef: makeDriverRef(),
      salesmanRef: makeSalesmanRef(),
      requireSalesmanAssignment: true,
      assignmentValidFromUtc: '2026-12-27T08:00:00Z',
      assignmentValidUntilUtc: '2026-12-27T18:00:00Z',
      qualificationDocs: [
        makeDoc({
          evidenceRefId: asReadinessEvidenceRefId('ev-qual-01'),
          documentKind: 'driver_licence_ref',
        }),
      ],
      hasCanonicalP5EmployeeId: false,
      isLiveHrDirectoryBacked: false,
    },
    route: {
      territoryId: TERRITORY_ID,
      routeVersionId: ROUTE_VER_ID,
      plannedVisitIds: [VISIT_ID],
      routeVehicleCompatible: true,
      routeInformationComplete: true,
      routeStatusVerified: true,
    },
    stockAndLoading: {
      loadRequestId: LOAD_REQ_ID,
      loadingStatus: 'VERIFIED',
      loadingVerificationComplete: true,
      stockSnapshotId: SNAPSHOT_ID,
      stockReconRunId: RECON_ID,
      unresolvedMandatoryDiscrepancies: 0,
      missingStockWarning: false,
      damagedStockWarning: false,
      expiredStockWarning: false,
      quarantinedStockWarning: false,
      createsStockAuthority: false,
      determinesSellableInventory: false,
    },
    evidenceRefs: [
      makeDoc({ evidenceRefId: asReadinessEvidenceRefId('ev-sum-01'), documentKind: 'summary' }),
    ],
    version: 1,
    authorizesDispatch: false,
    isLiveInspection: false,
    stockPosted: false,
    enablesWarehousePosting: false,
    providesConcurrencySafety: false,
    ...overrides,
  };
}

function makeCtx(
  overrides?: Partial<PreTripReadinessValidationContext>,
): PreTripReadinessValidationContext {
  return {
    expectedTenantId: TENANT_A,
    currentAsOfDateIso: AS_OF_DATE,
    currentAsOfUtc: AS_OF_UTC,
    policy: makePolicy(),
    vehicle: makeVehicleRecord(),
    requireVehicleContext: true,
    route: makeRouteRecord(),
    requireRouteContext: true,
    plannedVisits: [makeVisitRecord()],
    loadingRequest: makeLoadingRequest(),
    requireLoadingContext: true,
    stockSnapshot: makeStockSnapshot(),
    stockReconciliation: makeStockRecon(),
    ...overrides,
  };
}

function makeTransitionReq(
  overrides?: Partial<TransitionPreTripReadinessRequest>,
): TransitionPreTripReadinessRequest {
  return {
    contractVersion: PRE_TRIP_READINESS_CONTRACT_VERSION,
    operationId: asReadinessOperationId('op-ptr-01'),
    idempotencyKey: 'idem-ptr-01',
    requestDigestSha256: SHA_A,
    tenantId: TENANT_A,
    assessmentId: asPreTripReadinessAssessmentId('ptr-01'),
    expectedVersion: 1,
    targetStatus: 'READY_ASSESSMENT',
    reason: null,
    requestedByActorId: REVIEWER_ID,
    requestedByActorKind: ActorKind.HumanUser,
    requestedByActorCategory: 'supervisor',
    requestedAtUtc: AS_OF_UTC,
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// 1. Governance Constants & Non-Claims
// ---------------------------------------------------------------------------

test('governance constants preserve lock sub-tiers, non-claims, and terminal status', () => {
  assert.equal(PRE_TRIP_READINESS_CONTRACT_VERSION, 'p9.08.v1');
  assert.equal(PRE_TRIP_PRESERVED_DELIVERY_LOCK_SUB_TIER, '5.75');
  assert.equal(PRE_TRIP_PRESERVED_DELIVERY_LOCK_SUB_TIER, DELIVERY_LOCK_SUB_TIER);
  assert.equal(PRE_TRIP_PROPOSED_LOCK_SUB_TIER, '5.85');
  assert.match(PRE_TRIP_READINESS_CONCURRENCY_BOUNDARY_NOTE, /IR-01/);
  assert.match(PRE_TRIP_READINESS_CONCURRENCY_BOUNDARY_NOTE, /RC-DB-01/);
  assert.equal(PRE_TRIP_READINESS_NON_CLAIMS.authorizesDispatch, false);
  assert.equal(PRE_TRIP_READINESS_NON_CLAIMS.isLiveInspection, false);
  assert.equal(PRE_TRIP_READINESS_NON_CLAIMS.hasCanonicalP5EmployeeId, false);
  assert.equal(PRE_TRIP_READINESS_NON_CLAIMS.isLiveHrOrLicenceVerified, false);
  assert.equal(PRE_TRIP_READINESS_NON_CLAIMS.isLiveGpsOrTelematicsBacked, false);
  assert.equal(PRE_TRIP_READINESS_NON_CLAIMS.createsStockAuthority, false);
  assert.equal(PRE_TRIP_READINESS_NON_CLAIMS.determinesSellableInventory, false);
  assert.equal(PRE_TRIP_READINESS_NON_CLAIMS.stockPosted, false);
  assert.equal(PRE_TRIP_READINESS_NON_CLAIMS.enablesWarehousePosting, false);
  assert.equal(PRE_TRIP_READINESS_NON_CLAIMS.providesConcurrencySafety, false);
  assert.equal(PRE_TRIP_READINESS_NON_CLAIMS.isPersisted, false);
  assert.equal(PRE_TRIP_READINESS_TERMINAL_STATUSES.has('READY_ASSESSMENT'), true);
  assert.equal(PRE_TRIP_READINESS_TERMINAL_STATUSES.size, 1);
  assert.ok(PRE_TRIP_READINESS_PERMISSIONS.READINESS_REVIEW.includes(':van:readiness:review'));
});

// ---------------------------------------------------------------------------
// 2. Valid Evaluation, Determinism & Immutability
// ---------------------------------------------------------------------------

test('valid READY_FOR_REVIEW and READY_ASSESSMENT pass deterministically without mutation', () => {
  const reviewAssessment = deepFreeze(makeAssessment({ status: 'READY_FOR_REVIEW' }));
  const ctx = deepFreeze(makeCtx());

  const r1 = evaluatePreTripReadiness(reviewAssessment, ctx);
  const r2 = evaluatePreTripReadiness(reviewAssessment, ctx);
  assert.deepEqual(r1, r2);
  assert.equal(r1.computedStatus, 'READY_FOR_REVIEW');
  assert.equal(r1.isReadyAssessment, false);
  assert.equal(r1.blockingIssues.length, 0);
  assert.equal(r1.warnings.length, 0);
  assert.equal(r1.authorizesDispatch, false);
  assert.equal(r1.isLiveInspection, false);
  assert.equal(r1.stockPosted, false);
  assert.equal(r1.warehousePostingEnabled, false);

  const readyAssessment = deepFreeze(
    makeAssessment({ status: 'READY_ASSESSMENT', reviewedByActorId: REVIEWER_ID }),
  );
  const readyRes = evaluatePreTripReadiness(readyAssessment, ctx);
  assert.equal(readyRes.computedStatus, 'READY_ASSESSMENT');
  assert.equal(readyRes.isReadyAssessment, true);
  assert.equal(readyRes.authorizesDispatch, false);
  assert.equal(readyRes.stockPosted, false);
  assert.equal(readyRes.warehousePostingEnabled, false);
});

// ---------------------------------------------------------------------------
// 3. Policy Context Fails Closed
// ---------------------------------------------------------------------------

test('missing, unratified, or cross-tenant policy context fails closed', () => {
  const base = makeAssessment();

  const missing = evaluatePreTripReadiness(base, makeCtx({ policy: undefined }));
  assert.equal(missing.computedStatus, 'BLOCKED');
  assert.ok(missing.blockingIssues.some((f) => f.code === PreTripReadinessErrorCode.MissingPolicyContext));

  const unratified = evaluatePreTripReadiness(
    base,
    makeCtx({ policy: makePolicy({ policyRatified: false }) }),
  );
  assert.equal(unratified.computedStatus, 'BLOCKED');
  assert.ok(unratified.blockingIssues.some((f) => f.code === PreTripReadinessErrorCode.MissingPolicyContext));

  const crossTenant = evaluatePreTripReadiness(
    base,
    makeCtx({ policy: makePolicy({ tenantId: TENANT_B }) }),
  );
  assert.equal(crossTenant.computedStatus, 'BLOCKED');
  assert.ok(crossTenant.blockingIssues.some((f) => f.code === PreTripReadinessErrorCode.CrossTenantReference));
});

// ---------------------------------------------------------------------------
// 4. Vehicle Readiness Checks
// ---------------------------------------------------------------------------

test('vehicle readiness rejects retired/unavailable, missing/expired/stale/future docs, defects, and safety failures', () => {
  const base = makeAssessment();
  const ctx = makeCtx();

  const retired = evaluatePreTripReadiness(
    makeAssessment({
      vehicle: { ...base.vehicle, registryStatus: 'retired', availabilityState: 'retired_permanent' },
    }),
    ctx,
  );
  assert.equal(retired.computedStatus, 'BLOCKED');
  assert.ok(retired.blockingIssues.some((f) => f.code === PreTripReadinessErrorCode.VehicleUnavailable));

  const missingReg = evaluatePreTripReadiness(
    makeAssessment({ vehicle: { ...base.vehicle, registrationDoc: null } }),
    ctx,
  );
  assert.equal(missingReg.computedStatus, 'INCOMPLETE');
  assert.ok(missingReg.blockingIssues.some((f) => f.code === PreTripReadinessErrorCode.MissingMandatoryEvidence));

  const expiredMaint = evaluatePreTripReadiness(
    makeAssessment({
      vehicle: {
        ...base.vehicle,
        maintenanceInspectionDoc: makeDoc({
          evidenceRefId: asReadinessEvidenceRefId('ev-maint-exp'),
          validUntilDateIso: '2026-12-26',
        }),
      },
    }),
    ctx,
  );
  assert.ok(expiredMaint.blockingIssues.some((f) => f.code === PreTripReadinessErrorCode.DocumentExpired));

  const staleDoc = evaluatePreTripReadiness(
    makeAssessment({
      vehicle: {
        ...base.vehicle,
        registrationDoc: makeDoc({
          evidenceRefId: asReadinessEvidenceRefId('ev-reg-stale'),
          capturedAtUtc: '2026-12-27T01:00:00Z',
        }),
      },
    }),
    ctx,
  );
  assert.ok(staleDoc.blockingIssues.some((f) => f.code === PreTripReadinessErrorCode.StaleEvidence));

  const futureDoc = evaluatePreTripReadiness(
    makeAssessment({
      vehicle: {
        ...base.vehicle,
        registrationDoc: makeDoc({
          evidenceRefId: asReadinessEvidenceRefId('ev-reg-future'),
          capturedAtUtc: '2026-12-27T08:05:00Z',
        }),
      },
    }),
    ctx,
  );
  assert.ok(futureDoc.blockingIssues.some((f) => f.code === PreTripReadinessErrorCode.InvalidChronology));

  const capMismatch = evaluatePreTripReadiness(
    makeAssessment({ vehicle: { ...base.vehicle, capacityCompatible: false } }),
    ctx,
  );
  assert.ok(capMismatch.blockingIssues.some((f) => f.code === PreTripReadinessErrorCode.CapacityIncompatible));

  const defect = evaluatePreTripReadiness(
    makeAssessment({ vehicle: { ...base.vehicle, activeBlockingDefects: ['brake_fluid_leak'] } }),
    ctx,
  );
  assert.ok(defect.blockingIssues.some((f) => f.code === PreTripReadinessErrorCode.VehicleDefectBlocked));

  for (const outcome of ['fail', 'not_checked', 'unknown'] as const) {
    const checklist = makeAllPassSafetyChecklist().map((item) =>
      item.itemCode === 'brakes' ? { ...item, outcome } : item,
    );
    const res = evaluatePreTripReadiness(
      makeAssessment({ vehicle: { ...base.vehicle, safetyChecklist: checklist } }),
      ctx,
    );
    assert.equal(res.computedStatus, 'BLOCKED');
    assert.ok(res.blockingIssues.some((f) => f.code === PreTripReadinessErrorCode.SafetyCheckFailed));
  }

  const missingReqItem = evaluatePreTripReadiness(
    makeAssessment({
      vehicle: {
        ...base.vehicle,
        safetyChecklist: makeAllPassSafetyChecklist().filter((i) => i.itemCode !== 'fire_extinguisher'),
      },
    }),
    ctx,
  );
  assert.ok(missingReqItem.blockingIssues.some((f) => f.code === PreTripReadinessErrorCode.SafetyCheckFailed));

  const unknownReqItem = evaluatePreTripReadiness(
    makeAssessment({
      vehicle: {
        ...base.vehicle,
        safetyChecklist: [
          ...makeAllPassSafetyChecklist(),
          {
            itemCode: 'flux_capacitor' as unknown as SafetyChecklistItem['itemCode'],
            mandatory: true,
            outcome: 'pass',
            evidenceRefId: null,
            note: null,
          },
        ],
      },
    }),
    ctx,
  );
  assert.ok(
    unknownReqItem.blockingIssues.some((f) => f.code === PreTripReadinessErrorCode.UnknownChecklistRequirement),
  );

  const nonPlainItem = evaluatePreTripReadiness(
    makeAssessment({
      vehicle: {
        ...base.vehicle,
        safetyChecklist: [
          ...makeAllPassSafetyChecklist(),
          'not-an-object' as unknown as SafetyChecklistItem,
        ],
      },
    }),
    ctx,
  );
  assert.equal(nonPlainItem.computedStatus, 'BLOCKED');
  assert.ok(
    nonPlainItem.blockingIssues.some(
      (f) => f.code === PreTripReadinessErrorCode.MalformedInput && f.domain === 'vehicle',
    ),
  );
});

// ---------------------------------------------------------------------------
// 5. Personnel Readiness Checks
// ---------------------------------------------------------------------------

test('personnel readiness validates driver/salesman refs, coverage window, qualification docs, and HR non-claims', () => {
  const base = makeAssessment();
  const ctx = makeCtx();

  const missingDriver = evaluatePreTripReadiness(
    makeAssessment({ personnel: { ...base.personnel, driverRef: null } }),
    ctx,
  );
  assert.ok(missingDriver.blockingIssues.some((f) => f.code === PreTripReadinessErrorCode.InvalidPersonnelAssignment));

  const unverifiedDriver = evaluatePreTripReadiness(
    makeAssessment({
      personnel: {
        ...base.personnel,
        driverRef: makeDriverRef({ identityVerificationState: 'unverified' }),
      },
    }),
    ctx,
  );
  assert.ok(unverifiedDriver.blockingIssues.some((f) => f.code === PreTripReadinessErrorCode.InvalidPersonnelAssignment));

  const aiDriver = evaluatePreTripReadiness(
    makeAssessment({
      personnel: {
        ...base.personnel,
        driverRef: makeDriverRef({
          driverActorKind: ActorKind.AiAgent as unknown as DriverAssignmentRef['driverActorKind'],
        }),
      },
    }),
    ctx,
  );
  assert.ok(aiDriver.blockingIssues.some((f) => f.code === PreTripReadinessErrorCode.InvalidPersonnelAssignment));

  const vehicleAsDriver = evaluatePreTripReadiness(
    makeAssessment({
      personnel: {
        ...base.personnel,
        driverRef: makeDriverRef({
          driverActorId: asActorId(VEHICLE_ID),
        }),
      },
    }),
    ctx,
  );
  assert.ok(vehicleAsDriver.blockingIssues.some((f) => f.code === PreTripReadinessErrorCode.InvalidPersonnelAssignment));

  const missingSalesman = evaluatePreTripReadiness(
    makeAssessment({
      personnel: { ...base.personnel, requireSalesmanAssignment: true, salesmanRef: null },
    }),
    ctx,
  );
  assert.ok(missingSalesman.blockingIssues.some((f) => f.code === PreTripReadinessErrorCode.InvalidPersonnelAssignment));

  const shortWindow = evaluatePreTripReadiness(
    makeAssessment({
      personnel: { ...base.personnel, assignmentValidUntilUtc: '2026-12-27T16:00:00Z' },
    }),
    ctx,
  );
  assert.ok(shortWindow.blockingIssues.some((f) => f.code === PreTripReadinessErrorCode.InvalidPersonnelAssignment));

  const noQualDocs = evaluatePreTripReadiness(
    makeAssessment({ personnel: { ...base.personnel, qualificationDocs: [] } }),
    ctx,
  );
  assert.equal(noQualDocs.computedStatus, 'INCOMPLETE');
  assert.ok(noQualDocs.blockingIssues.some((f) => f.code === PreTripReadinessErrorCode.MissingMandatoryEvidence));

  const forgedEmployeeId = evaluatePreTripReadiness(
    makeAssessment({
      personnel: {
        ...base.personnel,
        hasCanonicalP5EmployeeId: true as unknown as false,
        isLiveHrDirectoryBacked: true as unknown as false,
      },
    }),
    ctx,
  );
  assert.equal(
    forgedEmployeeId.blockingIssues.filter(
      (f) => f.code === PreTripReadinessErrorCode.NonClaimBoundaryViolation,
    ).length,
    2,
  );
});

// ---------------------------------------------------------------------------
// 6. Route Readiness Checks
// ---------------------------------------------------------------------------

test('route readiness checks context presence, tenant isolation, active status, compatibility, and visits', () => {
  const base = makeAssessment();

  const missingRoute = evaluatePreTripReadiness(base, makeCtx({ route: undefined }));
  assert.ok(missingRoute.blockingIssues.some((f) => f.code === PreTripReadinessErrorCode.InvalidRouteReference));

  const crossTenantRoute = evaluatePreTripReadiness(
    base,
    makeCtx({ route: makeRouteRecord({ tenantId: TENANT_B }) }),
  );
  assert.ok(crossTenantRoute.blockingIssues.some((f) => f.code === PreTripReadinessErrorCode.CrossTenantReference));

  const inactiveRoute = evaluatePreTripReadiness(
    base,
    makeCtx({ route: makeRouteRecord({ status: 'suspended' }) }),
  );
  assert.ok(inactiveRoute.blockingIssues.some((f) => f.code === PreTripReadinessErrorCode.InvalidRouteReference));

  const routeMismatch = evaluatePreTripReadiness(
    base,
    makeCtx({ route: makeRouteRecord({ territoryId: asSalesTerritoryId('terr-other-99') }) }),
  );
  assert.ok(routeMismatch.blockingIssues.some((f) => f.code === PreTripReadinessErrorCode.InvalidRouteReference));

  const incompatibleVehicle = evaluatePreTripReadiness(
    makeAssessment({ route: { ...base.route, routeVehicleCompatible: false } }),
    makeCtx(),
  );
  assert.ok(incompatibleVehicle.blockingIssues.some((f) => f.code === PreTripReadinessErrorCode.RouteVehicleIncompatible));

  const incompleteInfo = evaluatePreTripReadiness(
    makeAssessment({ route: { ...base.route, routeInformationComplete: false } }),
    makeCtx(),
  );
  assert.ok(incompleteInfo.blockingIssues.some((f) => f.code === PreTripReadinessErrorCode.InvalidRouteReference));

  const missingVisit = evaluatePreTripReadiness(base, makeCtx({ plannedVisits: [] }));
  assert.ok(missingVisit.blockingIssues.some((f) => f.code === PreTripReadinessErrorCode.InvalidRouteReference));

  const crossTenantVisit = evaluatePreTripReadiness(
    base,
    makeCtx({ plannedVisits: [makeVisitRecord({ tenantId: TENANT_B })] }),
  );
  assert.ok(crossTenantVisit.blockingIssues.some((f) => f.code === PreTripReadinessErrorCode.CrossTenantReference));

  const wrongRouteVisit = evaluatePreTripReadiness(
    base,
    makeCtx({ plannedVisits: [makeVisitRecord({ routeVersionId: asRouteVersionId('route-ver-99') })] }),
  );
  assert.ok(wrongRouteVisit.blockingIssues.some((f) => f.code === PreTripReadinessErrorCode.InvalidRouteReference));
});

// ---------------------------------------------------------------------------
// 7. Stock & Loading Readiness Checks
// ---------------------------------------------------------------------------

test('stock and loading checks enforce loading status, discrepancies, warning policy, tenant isolation, and stock non-claims', () => {
  const base = makeAssessment();

  const missingLoad = evaluatePreTripReadiness(base, makeCtx({ loadingRequest: undefined }));
  assert.equal(missingLoad.computedStatus, 'INCOMPLETE');
  assert.ok(missingLoad.blockingIssues.some((f) => f.code === PreTripReadinessErrorCode.IncompleteLoadingVerification));

  const loadingInProgress = evaluatePreTripReadiness(
    makeAssessment({ stockAndLoading: { ...base.stockAndLoading, loadingStatus: 'LOADING' } }),
    makeCtx({ loadingRequest: makeLoadingRequest({ status: 'LOADING' }) }),
  );
  assert.equal(loadingInProgress.computedStatus, 'INCOMPLETE');
  assert.ok(
    loadingInProgress.blockingIssues.some(
      (f) => f.code === PreTripReadinessErrorCode.IncompleteLoadingVerification,
    ),
  );

  const discrepancy = evaluatePreTripReadiness(
    makeAssessment({
      stockAndLoading: { ...base.stockAndLoading, unresolvedMandatoryDiscrepancies: 2 },
    }),
    makeCtx(),
  );
  assert.equal(discrepancy.computedStatus, 'BLOCKED');
  assert.ok(discrepancy.blockingIssues.some((f) => f.code === PreTripReadinessErrorCode.UnresolvedStockDiscrepancy));

  const warned = makeAssessment({
    stockAndLoading: {
      ...base.stockAndLoading,
      missingStockWarning: true,
      damagedStockWarning: true,
      expiredStockWarning: true,
      quarantinedStockWarning: true,
    },
  });
  const allowWarn = evaluatePreTripReadiness(
    warned,
    makeCtx({ policy: makePolicy({ allowReadyWithWarnings: true }) }),
  );
  assert.equal(allowWarn.computedStatus, 'READY_FOR_REVIEW');
  assert.equal(allowWarn.warnings.length, 4);

  const blockWarn = evaluatePreTripReadiness(
    warned,
    makeCtx({ policy: makePolicy({ allowReadyWithWarnings: false }) }),
  );
  assert.equal(blockWarn.computedStatus, 'BLOCKED');
  assert.equal(blockWarn.warnings.length, 4);

  const crossTenantStock = evaluatePreTripReadiness(
    base,
    makeCtx({
      stockSnapshot: makeStockSnapshot({ tenantId: TENANT_B }),
      stockReconciliation: makeStockRecon({ tenantId: TENANT_B }),
    }),
  );
  assert.equal(
    crossTenantStock.blockingIssues.filter((f) => f.code === PreTripReadinessErrorCode.CrossTenantReference)
      .length,
    2,
  );

  const forgedStockAuth = evaluatePreTripReadiness(
    makeAssessment({
      stockAndLoading: {
        ...base.stockAndLoading,
        createsStockAuthority: true as unknown as false,
        determinesSellableInventory: true as unknown as false,
      },
    }),
    makeCtx(),
  );
  assert.equal(
    forgedStockAuth.blockingIssues.filter((f) => f.code === PreTripReadinessErrorCode.StockAuthorityForbidden)
      .length,
    2,
  );
});

// ---------------------------------------------------------------------------
// 8. Lifecycle Transitions, SoD, Reassessment & Idempotency
// ---------------------------------------------------------------------------

test('transitions enforce SoD, terminal lock, version, reassessment history, AI rejection, and idempotency', () => {
  const reviewAssessment = makeAssessment({ status: 'READY_FOR_REVIEW', version: 1 });
  const ctx = makeCtx();

  const valid = validateTransitionPreTripReadinessRequest(
    makeTransitionReq(),
    reviewAssessment,
    ctx,
  );
  assert.equal(valid.ok, true);

  const sodFail = validateTransitionPreTripReadinessRequest(
    makeTransitionReq({ requestedByActorId: ASSESSOR_ID }),
    reviewAssessment,
    ctx,
  );
  assert.equal(sodFail.ok, false);
  if (!sodFail.ok) {
    assert.ok(sodFail.findings.some((f) => f.code === PreTripReadinessErrorCode.SodViolation));
  }

  const terminalLocked = validateTransitionPreTripReadinessRequest(
    makeTransitionReq({ targetStatus: 'BLOCKED', reason: 'late defect found' }),
    makeAssessment({ status: 'READY_ASSESSMENT', reviewedByActorId: REVIEWER_ID, version: 2 }),
    ctx,
  );
  assert.equal(terminalLocked.ok, false);
  if (!terminalLocked.ok) {
    assert.ok(terminalLocked.findings.some((f) => f.code === PreTripReadinessErrorCode.TerminalStateLocked));
  }

  const shortcut = validateTransitionPreTripReadinessRequest(
    makeTransitionReq({ targetStatus: 'READY_ASSESSMENT' }),
    makeAssessment({ status: 'NOT_ASSESSED', version: 1 }),
    ctx,
  );
  assert.equal(shortcut.ok, false);
  if (!shortcut.ok) {
    assert.ok(shortcut.findings.some((f) => f.code === PreTripReadinessErrorCode.InvalidTransition));
  }

  const staleVer = validateTransitionPreTripReadinessRequest(
    makeTransitionReq({ expectedVersion: 99 }),
    reviewAssessment,
    ctx,
  );
  assert.equal(staleVer.ok, false);
  if (!staleVer.ok) {
    assert.ok(staleVer.findings.some((f) => f.code === PreTripReadinessErrorCode.InvalidVersion));
  }

  const idMismatch = validateTransitionPreTripReadinessRequest(
    makeTransitionReq({ assessmentId: asPreTripReadinessAssessmentId('ptr-other') }),
    reviewAssessment,
    ctx,
  );
  assert.equal(idMismatch.ok, false);
  if (!idMismatch.ok) {
    assert.ok(idMismatch.findings.some((f) => f.code === PreTripReadinessErrorCode.ImmutableFieldViolation));
  }

  const aiReq = validateTransitionPreTripReadinessRequest(
    makeTransitionReq({
      requestedByActorKind:
        ActorKind.AiAgent as unknown as TransitionPreTripReadinessRequest['requestedByActorKind'],
    }),
    reviewAssessment,
    ctx,
  );
  assert.equal(aiReq.ok, false);
  if (!aiReq.ok) {
    assert.ok(aiReq.findings.some((f) => f.code === PreTripReadinessErrorCode.AiActorForbidden));
  }

  const selfSupersede = evaluatePreTripReadiness(
    makeAssessment({
      reassessmentHistory: [
        {
          priorAssessmentId: asPreTripReadinessAssessmentId('ptr-01'),
          priorStatus: 'BLOCKED',
          supersededAtUtc: '2026-12-27T07:30:00Z',
          reason: 'self loop',
        },
      ],
    }),
    ctx,
  );
  assert.ok(selfSupersede.blockingIssues.some((f) => f.code === PreTripReadinessErrorCode.InvalidReassessment));

  const priorRecord = {
    tenantId: TENANT_A,
    operationId: asReadinessOperationId('op-ptr-01'),
    idempotencyKey: 'idem-ptr-01',
    requestDigestSha256: SHA_A,
  };
  assert.equal(evaluatePreTripReadinessIdempotency(priorRecord, [priorRecord]).kind, 'replay_match');
  const conflict = evaluatePreTripReadinessIdempotency(
    { ...priorRecord, requestDigestSha256: SHA_B },
    [priorRecord],
  );
  assert.equal(conflict.kind, 'conflict');
  if (conflict.kind === 'conflict') {
    assert.equal(conflict.finding.code, PreTripReadinessErrorCode.IdempotencyPayloadConflict);
  }
});

// ---------------------------------------------------------------------------
// 9. Adversarial Hostile Inputs & Unavailable Authorities
// ---------------------------------------------------------------------------

test('hostile bypass keys, prototype pollution, accessors, circular refs, and unavailable authorities fail closed', () => {
  const ctx = makeCtx();

  for (const bypassKey of [
    'authorizeDispatch',
    'forceReady',
    'skipReadiness',
    'postStock',
    'enableWarehousePosting',
  ]) {
    const evil = { ...makeAssessment(), [bypassKey]: true };
    const res = evaluatePreTripReadiness(evil, ctx);
    assert.equal(res.computedStatus, 'BLOCKED');
    assert.equal(res.authorizesDispatch, false);
    assert.equal(res.stockPosted, false);
    assert.equal(res.warehousePostingEnabled, false);
    assert.ok(
      res.blockingIssues.some((f) => f.code === PreTripReadinessErrorCode.ClientAuthClaimForbidden),
    );
  }

  const protoPayload = JSON.parse('{"__proto__":{"polluted":true}}') as unknown;
  const protoRes = evaluatePreTripReadiness(protoPayload, ctx);
  assert.equal(protoRes.computedStatus, 'BLOCKED');
  assert.ok(protoRes.blockingIssues.some((f) => f.code === PreTripReadinessErrorCode.HostileInput));

  const accessorObj: Record<string, unknown> = { ...makeAssessment() };
  Object.defineProperty(accessorObj, 'status', {
    enumerable: true,
    get() {
      throw new Error('accessor trap must not execute');
    },
  });
  const accRes = evaluatePreTripReadiness(accessorObj, ctx);
  assert.equal(accRes.computedStatus, 'BLOCKED');
  assert.ok(accRes.blockingIssues.some((f) => f.code === PreTripReadinessErrorCode.HostileInput));

  const circular: Record<string, unknown> = { ...makeAssessment() };
  circular.self = circular;
  const circRes = evaluatePreTripReadiness(circular, ctx);
  assert.equal(circRes.computedStatus, 'BLOCKED');
  assert.ok(circRes.blockingIssues.some((f) => f.code === PreTripReadinessErrorCode.HostileInput));

  const unavail = assertPreTripReadinessAuthorityAvailable(
    'persistenceAuthority',
    makeCtx({ authorities: { persistenceAuthority: 'unavailable' } }),
  );
  assert.equal(unavail.ok, false);
  if (!unavail.ok) {
    assert.equal(unavail.findings[0].code, PreTripReadinessErrorCode.AuthorityUnavailable);
  }

  const evalWithUnavail = evaluatePreTripReadiness(
    makeAssessment(),
    makeCtx({
      requireAvailableAuthorities: ['evidenceStorageAuthority'],
      authorities: { evidenceStorageAuthority: 'unavailable' },
    }),
  );
  assert.equal(evalWithUnavail.computedStatus, 'BLOCKED');
  assert.ok(
    evalWithUnavail.blockingIssues.some((f) => f.code === PreTripReadinessErrorCode.AuthorityUnavailable),
  );
});

// ---------------------------------------------------------------------------
// 10. Static Purity & Barrel Isolation
// ---------------------------------------------------------------------------

function stripComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
}

test('P9.08 modules remain pure and are NOT re-exported from src/shared/index.ts', () => {
  const forbidden = [
    /\bDate\.now\b/,
    /\bnew\s+Date\b/,
    /\bMath\.random\b/,
    /\bcrypto\.randomUUID\b/,
    /\bprocess\.env\b/,
    /\bfetch\s*\(/,
    /\bfs\./,
    /\b(globalThis\.)?window\s*(\.[A-Za-z_]|\[)/,
    /\b(globalThis\.)?document\s*(\.[A-Za-z_]|\[)/,
  ];
  for (const rel of [
    'src/shared/preTripReadinessContracts.ts',
    'src/shared/preTripReadinessValidators.ts',
  ]) {
    const raw = fs.readFileSync(path.resolve(rel), 'utf8');
    const code = stripComments(raw);
    for (const pat of forbidden) {
      assert.equal(pat.test(code), false, `Forbidden pattern ${pat} found in ${rel}`);
    }
  }
  const barrel = fs.readFileSync(path.resolve('src/shared/index.ts'), 'utf8');
  assert.equal(barrel.includes('preTripReadiness'), false);
});
