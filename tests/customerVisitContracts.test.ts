/**
 * P9.05 — Adversarial Test Suite for Customer Visit Management.
 *
 * Uses synthetic test fixtures only (NO fabricated real customer, employee,
 * vehicle, route, GPS, order, receipt, or delivery records).
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';

import type { ProductId } from '../src/shared/catalogue.ts';
import { asUnitId } from '../src/shared/catalogueTaxonomy.ts';
import { AiAuthorityLevel, DomainId } from '../src/shared/constants.ts';
import { asVehicleRefId, type ResponsibleCustodian } from '../src/shared/custodyContracts.ts';
import {
  DELIVERY_LOCK_SUB_TIER,
  asDeliveryRouteId,
  type DeliveryOfflineOpId,
} from '../src/shared/deliveryContracts.ts';
import { MAX_INVENTORY_SCALED_QUANTITY } from '../src/shared/inventory.ts';
import type { OutletId } from '../src/shared/outletIdentityContracts.ts';
import type { CustomerId, PartyId } from '../src/shared/partyIdentityContracts.ts';
import type { ScaledQuantity } from '../src/shared/quantity.ts';
import {
  ROUTE_TERRITORY_CONTRACT_VERSION,
  asRouteTerritoryEvidenceId,
  type ManagedRouteRecord,
  type RouteStopDefinition,
} from '../src/shared/routeTerritoryContracts.ts';
import type { SalesOrderId } from '../src/shared/salesOrderContracts.ts';
import { ActorKind, type ActorId, type TenantId } from '../src/shared/security.ts';
import { asCustodianRefId } from '../src/shared/transferContracts.ts';
import type { DriverAssignmentRefId } from '../src/shared/vanLoadPlanningContracts.ts';
import {
  asCustomerVisitId,
  asRouteStopTemplateId,
  asRouteVersionId,
  asSalesTerritoryId,
  asVanCrewAssignmentId,
  asVanTripId,
} from '../src/shared/vanSalesContracts.ts';
import {
  asSalesmanAssignmentRefId,
  type DriverAssignmentRef,
  type SalesmanAssignmentRef,
} from '../src/shared/vehicleFleetContracts.ts';
import {
  CUSTOMER_VISIT_CONCURRENCY_BOUNDARY_NOTE,
  CUSTOMER_VISIT_CONTRACT_VERSION,
  CUSTOMER_VISIT_NON_CLAIMS,
  CUSTOMER_VISIT_PERMISSIONS,
  CUSTOMER_VISIT_PRESERVED_DELIVERY_LOCK_SUB_TIER,
  CUSTOMER_VISIT_PROPOSED_LOCK_SUB_TIER,
  CUSTOMER_VISIT_TRANSITION_RULES,
  CustomerVisitErrorCode,
  MAX_VISIT_EVIDENCE_ITEMS,
  MAX_VISIT_FOLLOW_UPS,
  MAX_VISIT_PRODUCT_INTERESTS,
  MAX_VISIT_SUMMARY_LENGTH,
  VISIT_TERMINAL_STATUSES,
  asVisitEvidenceId,
  asVisitFollowUpId,
  asVisitOperationId,
  asVisitProductInterestId,
  type CreateCustomerVisitRequest,
  type CustomerVisitRecord,
  type OfflineVisitOperationEnvelope,
  type TransitionCustomerVisitRequest,
  type VisitEvidenceArtifactRef,
  type VisitExecutionEvidence,
  type VisitLifecycleStatus,
  type VisitOutcomeCode,
} from '../src/shared/customerVisitContracts.ts';
import {
  assertCustomerVisitAuthorityAvailable,
  evaluateCustomerVisitIdempotency,
  evaluateOfflineVisitProposalOutcome,
  validateCreateCustomerVisitRequest,
  validateCustomerVisitRecord,
  validateOfflineVisitOperation,
  validateVisitExecutionEvidence,
  validateVisitTransitionRequest,
  type CustomerVisitValidationContext,
} from '../src/shared/customerVisitValidators.ts';

// ---------------------------------------------------------------------------
// Synthetic Test-Only Branded Casts & Fixtures
// ---------------------------------------------------------------------------

const asTenantId = (v: string): TenantId => v as TenantId;
const asActorId = (v: string): ActorId => v as ActorId;
const asPartyId = (v: string): PartyId => v as PartyId;
const asCustomerId = (v: string): CustomerId => v as CustomerId;
const asOutletId = (v: string): OutletId => v as OutletId;
const asProductId = (v: string): ProductId => v as ProductId;
const asSalesOrderId = (v: string): SalesOrderId => v as SalesOrderId;
const asDeliveryOfflineOpId = (v: string): DeliveryOfflineOpId => v as DeliveryOfflineOpId;
const asDriverAssignmentRefId = (v: string): DriverAssignmentRefId => v as DriverAssignmentRefId;
const qty = (v: bigint): ScaledQuantity => v as ScaledQuantity;

const T1 = asTenantId('tenant-vst-a');
const T2 = asTenantId('tenant-vst-b');
const TERR1 = asSalesTerritoryId('terr-vst-01');
const ROUTE1 = asRouteVersionId('route-vst-v1');
const ROUTE2 = asRouteVersionId('route-vst-v2');
const STOP1 = asRouteStopTemplateId('stop-vst-1');
const STOP2 = asRouteStopTemplateId('stop-vst-2');
const VISIT1 = asCustomerVisitId('visit-vst-1');
const VISIT2 = asCustomerVisitId('visit-vst-2');
const TRIP1 = asVanTripId('trip-vst-1');
const VEH1 = asVehicleRefId('veh-vst-1');
const ASN1 = asVanCrewAssignmentId('asn-vst-1');
const PARTY1 = asPartyId('party-vst-1');
const CUST1 = asCustomerId('cust-vst-1');
const OUTLET1 = asOutletId('outlet-vst-1');
const PARTY2 = asPartyId('party-vst-2');
const CUST2 = asCustomerId('cust-vst-2');
const OUTLET2 = asOutletId('outlet-vst-2');
const ACTOR_DISP = asActorId('actor-disp-1');
const ACTOR_SUP = asActorId('actor-sup-1');
const ACTOR_DRV = asActorId('actor-drv-1');
const ACTOR_SLS = asActorId('actor-sls-1');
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

function makeStop(overrides: Partial<RouteStopDefinition> = {}): RouteStopDefinition {
  return {
    stopId: STOP1,
    tenantId: T1,
    sequenceNumber: 1,
    partyId: PARTY1,
    customerId: CUST1,
    outletId: OUTLET1,
    customerVerificationState: 'verified_p5_ref',
    plannedWindow: { startMinuteUtc: 480, endMinuteUtc: 540 },
    visitPurposeNote: 'Synthetic scheduled stop',
    ...overrides,
  };
}

function makeRoute(overrides: Partial<ManagedRouteRecord> = {}): ManagedRouteRecord {
  return {
    contractVersion: ROUTE_TERRITORY_CONTRACT_VERSION,
    routeVersionId: ROUTE1,
    deliveryRouteId: asDeliveryRouteId('dlv-route-vst-1'),
    tenantId: T1,
    territoryId: TERR1,
    routeCode: 'R-VST-1',
    normalizedRouteCode: 'RVST1',
    name: 'Synthetic Visit Route',
    description: null,
    versionNumber: 2,
    status: 'active',
    supersedesRouteVersionId: null,
    stops: [
      makeStop(),
      makeStop({
        stopId: STOP2,
        sequenceNumber: 2,
        partyId: PARTY2,
        customerId: CUST2,
        outletId: OUTLET2,
      }),
    ],
    evidenceRefs: [
      {
        evidenceId: asRouteTerritoryEvidenceId('ev-rt-1'),
        tenantId: T1,
        evidenceKind: 'route_activation_approval',
        referenceCode: 'EV-RT-1',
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

function makeDriverRef(overrides: Partial<DriverAssignmentRef> = {}): DriverAssignmentRef {
  const custodian: ResponsibleCustodian = {
    kind: 'human_actor',
    tenantId: T1,
    custodianRefId: asCustodianRefId('cref-drv-vst-1'),
    actorId: ACTOR_DRV,
    displayName: 'Synthetic Driver',
  };
  return {
    driverAssignmentRefId: asDriverAssignmentRefId('dref-vst-1'),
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

function makeSalesmanRef(overrides: Partial<SalesmanAssignmentRef> = {}): SalesmanAssignmentRef {
  const custodian: ResponsibleCustodian = {
    kind: 'human_actor',
    tenantId: T1,
    custodianRefId: asCustodianRefId('cref-sls-vst-1'),
    actorId: ACTOR_SLS,
    displayName: 'Synthetic Salesman',
  };
  return {
    salesmanAssignmentRefId: asSalesmanAssignmentRefId('sref-vst-1'),
    tenantId: T1,
    salesmanActorId: ACTOR_SLS,
    salesmanActorKind: ActorKind.HumanUser,
    custodianRef: custodian,
    externalUnresolvedHrRef: null,
    identityVerificationState: 'verified_actor_ref',
    hasCanonicalP5EmployeeId: false,
    isLiveHrDirectoryBacked: false,
    ...overrides,
  };
}

function makeArtifact(overrides: Partial<VisitEvidenceArtifactRef> = {}): VisitEvidenceArtifactRef {
  return {
    evidenceId: asVisitEvidenceId('vev-1'),
    tenantId: T1,
    captureMethod: 'manual_entry',
    referenceCode: 'ART-VST-1',
    digestSha256: SHA_1,
    capturedByActorId: ACTOR_SLS,
    capturedAtUtc: '2026-06-15T08:30:00Z',
    storageAvailability: 'unavailable',
    ...overrides,
  };
}

function makeEvidence(overrides: Partial<VisitExecutionEvidence> = {}): VisitExecutionEvidence {
  return {
    checkInAtUtc: '2026-06-15T08:05:00Z',
    checkOutAtUtc: '2026-06-15T08:35:00Z',
    outcomeCode: 'ORDER_PLACED',
    outcomeReasonCode: 'ORD_INTENT',
    otherOutcomeExplanation: null,
    interactionSummary: 'Synthetic visit completed with order intent reference.',
    followUps: [
      {
        followUpId: asVisitFollowUpId('fu-1'),
        summary: 'Confirm dispatch slot',
        dueDateIso: '2026-06-16',
        assignedRole: 'dispatcher',
      },
    ],
    productInterests: [
      {
        interestId: asVisitProductInterestId('pi-1'),
        tenantId: T1,
        productId: asProductId('prod-vst-1'),
        unitId: asUnitId('unit-case'),
        indicatedQty: qty(10_000n),
        note: 'Synthetic product interest',
      },
    ],
    orderIntentRefId: asSalesOrderId('so-intent-vst-1'),
    artifacts: [makeArtifact()],
    captureMethod: 'manual_entry',
    provenanceNote: 'Manual test capture without GPS or signature verification.',
    gpsVerified: false,
    physicalPresenceVerified: false,
    customerSignatureVerified: false,
    authorizesOrderOrSale: false,
    ...overrides,
  };
}

function makeVisit(overrides: Partial<CustomerVisitRecord> = {}): CustomerVisitRecord {
  return {
    contractVersion: CUSTOMER_VISIT_CONTRACT_VERSION,
    visitId: VISIT1,
    tenantId: T1,
    partyId: PARTY1,
    customerId: CUST1,
    outletId: OUTLET1,
    customerVerificationState: 'verified_p5_ref',
    territoryId: TERR1,
    routeVersionId: ROUTE1,
    routeStopId: STOP1,
    plannedDateIso: '2026-06-15',
    plannedWindow: { startMinuteUtc: 480, endMinuteUtc: 540 },
    priority: 'normal',
    purpose: 'sales_order',
    vanTripId: TRIP1,
    vehicleRefId: VEH1,
    linkedFleetAssignmentId: ASN1,
    driverRef: makeDriverRef(),
    salesmanRef: makeSalesmanRef(),
    status: 'PLANNED',
    statusReason: null,
    rescheduledFromVisitId: null,
    rescheduledToVisitId: null,
    nextPlannedDateIso: null,
    nextPlannedWindow: null,
    evidence: null,
    version: 1,
    createdAtUtc: '2026-06-14T10:00:00Z',
    updatedAtUtc: '2026-06-14T10:00:00Z',
    hasCanonicalP5EmployeeId: false,
    ownsOrderOrSalesAuthority: false,
    authorizesAttendanceOrPresence: false,
    providesDurableUniqueness: false,
    ...overrides,
  };
}

function makeCreateReq(
  overrides: Partial<CreateCustomerVisitRequest> = {},
): CreateCustomerVisitRequest {
  return {
    contractVersion: CUSTOMER_VISIT_CONTRACT_VERSION,
    operationId: asVisitOperationId('vop-create-1'),
    idempotencyKey: 'idem-create-1',
    requestDigestSha256: SHA_1,
    tenantId: T1,
    visit: makeVisit(),
    requestedByActorId: ACTOR_DISP,
    requestedByActorKind: ActorKind.HumanUser,
    requestedByActorCategory: 'dispatcher',
    requestedAtUtc: '2026-06-14T10:00:00Z',
    ...overrides,
  };
}

function makeTransitionReq(
  overrides: Partial<TransitionCustomerVisitRequest> = {},
): TransitionCustomerVisitRequest {
  return {
    contractVersion: CUSTOMER_VISIT_CONTRACT_VERSION,
    operationId: asVisitOperationId('vop-trans-1'),
    idempotencyKey: 'idem-trans-1',
    requestDigestSha256: SHA_1,
    tenantId: T1,
    visitId: VISIT1,
    expectedVersion: 1,
    targetStatus: 'ASSIGNED',
    reason: null,
    evidence: null,
    nextPlannedDateIso: null,
    nextPlannedWindow: null,
    rescheduledToVisitId: null,
    requestedByActorId: ACTOR_DISP,
    requestedByActorKind: ActorKind.HumanUser,
    requestedByActorCategory: 'dispatcher',
    requestedAtUtc: '2026-06-14T12:00:00Z',
    ...overrides,
  };
}

function makeOfflineOp(
  overrides: Partial<OfflineVisitOperationEnvelope> = {},
): OfflineVisitOperationEnvelope {
  return {
    contractVersion: CUSTOMER_VISIT_CONTRACT_VERSION,
    clientOperationId: asDeliveryOfflineOpId('offline-vst-1'),
    visitOperationId: asVisitOperationId('vop-off-1'),
    idempotencyKey: 'idem-off-1',
    requestDigestSha256: SHA_1,
    tenantId: T1,
    visitId: VISIT1,
    deviceId: 'device-test-01',
    capturedAtDeviceUtc: '2026-06-15T08:40:00Z',
    captureMethod: 'manual_entry',
    proposedAction: 'COMPLETE_VISIT',
    syncState: 'PENDING_SYNC',
    proposedByActorId: ACTOR_SLS,
    proposedByActorKind: ActorKind.HumanUser,
    proposedEvidence: makeEvidence(),
    proposedNextDateIso: null,
    proposedNextWindow: null,
    proposedReason: null,
    revalidationChecks: {
      identityVerified: false,
      tenantMatched: false,
      routeAndStopMatched: false,
      lifecycleTransitionLegal: false,
      idempotencyChecked: false,
      chronologyValid: false,
    },
    revalidationRequired: true,
    untrustedProposal: true,
    authorizesIdentity: false,
    authorizesAttendance: false,
    authorizesSales: false,
    authorizesStock: false,
    authorizesFinancialAction: false,
    durableOfflineQueueAvailable: false,
    ...overrides,
  };
}

const baseCtx: CustomerVisitValidationContext = {
  expectedTenantId: T1,
  currentAsOfDateIso: '2026-06-15',
  currentAsOfUtc: '2026-06-15T08:00:00Z',
  route: makeRoute(),
  requireRouteContext: true,
};

function hasCode(
  res: { readonly ok: boolean; readonly findings: readonly { readonly code: CustomerVisitErrorCode }[] },
  code: CustomerVisitErrorCode,
): boolean {
  return res.findings.some((f) => f.code === code);
}

// ---------------------------------------------------------------------------
// Test Suites
// ---------------------------------------------------------------------------

describe('P9.05 Customer Visit Management — Governance & Non-Claims', () => {
  it('preserves governance constants, lock sub-tiers, permissions, and terminal states', () => {
    assert.equal(CUSTOMER_VISIT_CONTRACT_VERSION, 'p9.05.v1');
    assert.equal(CUSTOMER_VISIT_PRESERVED_DELIVERY_LOCK_SUB_TIER, DELIVERY_LOCK_SUB_TIER);
    assert.equal(CUSTOMER_VISIT_PRESERVED_DELIVERY_LOCK_SUB_TIER, '5.75');
    assert.equal(CUSTOMER_VISIT_PROPOSED_LOCK_SUB_TIER, '5.85');
    assert.equal(CUSTOMER_VISIT_NON_CLAIMS.domainId, DomainId.CoreDistribution);
    assert.equal(CUSTOMER_VISIT_NON_CLAIMS.aiAuthorityLevel, AiAuthorityLevel.None);
    assert.equal(CUSTOMER_VISIT_NON_CLAIMS.ownsCustomerIdentity, false);
    assert.equal(CUSTOMER_VISIT_NON_CLAIMS.ownsRouteOrStopDefinitions, false);
    assert.equal(CUSTOMER_VISIT_NON_CLAIMS.ownsFleetOrVehicleAssignments, false);
    assert.equal(CUSTOMER_VISIT_NON_CLAIMS.ownsSalesOrOrderAuthority, false);
    assert.equal(CUSTOMER_VISIT_NON_CLAIMS.ownsDeliveryOrReverseLogistics, false);
    assert.equal(CUSTOMER_VISIT_NON_CLAIMS.hasCanonicalP5EmployeeId, false);
    assert.equal(CUSTOMER_VISIT_NON_CLAIMS.verifiesGpsOrPhysicalPresence, false);
    assert.equal(CUSTOMER_VISIT_NON_CLAIMS.verifiesCustomerSignature, false);
    assert.equal(CUSTOMER_VISIT_NON_CLAIMS.durableOfflinePersistenceImplemented, false);
    assert.equal(CUSTOMER_VISIT_NON_CLAIMS.durableReplayIdempotencyImplemented, false);
    assert.equal(CUSTOMER_VISIT_NON_CLAIMS.providesConcurrencySafety, false);
    assert.equal(CUSTOMER_VISIT_NON_CLAIMS.isPersisted, false);
    assert.equal(CUSTOMER_VISIT_NON_CLAIMS.enablesWarehousePosting, false);
    assert.match(CUSTOMER_VISIT_CONCURRENCY_BOUNDARY_NOTE, /IR-01/);
    assert.match(CUSTOMER_VISIT_CONCURRENCY_BOUNDARY_NOTE, /NO_DURABLE_OFFLINE_QUEUE/);

    assert.equal(CUSTOMER_VISIT_PERMISSIONS.VISIT_PLAN.includes(':van:visit:plan'), true);
    assert.equal(VISIT_TERMINAL_STATUSES.size, 5);
    assert.equal(VISIT_TERMINAL_STATUSES.has('COMPLETED'), true);
    assert.equal(VISIT_TERMINAL_STATUSES.has('MISSED'), true);
    assert.equal(VISIT_TERMINAL_STATUSES.has('SKIPPED'), true);
    assert.equal(VISIT_TERMINAL_STATUSES.has('RESCHEDULED'), true);
    assert.equal(VISIT_TERMINAL_STATUSES.has('CANCELLED'), true);
    assert.equal(VISIT_TERMINAL_STATUSES.has('PLANNED'), false);
    assert.equal(CUSTOMER_VISIT_TRANSITION_RULES.every((r) => !VISIT_TERMINAL_STATUSES.has(r.fromStatus)), true);
  });

  it('fails closed when required authorities are unavailable or omitted', () => {
    const authRes = assertCustomerVisitAuthorityAvailable('customerIdentityAuthority', {
      expectedTenantId: T1,
      authorities: { customerIdentityAuthority: 'unavailable' },
    });
    assert.equal(authRes.ok, false);
    assert.equal(hasCode(authRes, CustomerVisitErrorCode.AuthorityUnavailable), true);

    const createRes = validateCreateCustomerVisitRequest(makeCreateReq(), {
      ...baseCtx,
      requireAvailableAuthorities: ['persistenceAuthority', 'offlineQueueAuthority'],
      authorities: { persistenceAuthority: 'available' },
    });
    assert.equal(createRes.ok, false);
    assert.equal(hasCode(createRes, CustomerVisitErrorCode.AuthorityUnavailable), true);

    const okAuth = assertCustomerVisitAuthorityAvailable('routeRegistryAuthority', {
      expectedTenantId: T1,
      authorities: { routeRegistryAuthority: 'available' },
    });
    assert.equal(okAuth.ok, true);
  });
});

describe('P9.05 Visit Planning, Tenant Isolation & Route Consistency', () => {
  it('accepts valid PLANNED and ASSIGNED visit creation without mutating frozen inputs', () => {
    const plannedReq = deepFreeze(makeCreateReq());
    const resPlanned = validateCreateCustomerVisitRequest(plannedReq, baseCtx);
    assert.equal(resPlanned.ok, true);
    assert.equal(resPlanned.findings.length, 0);

    const assignedReq = deepFreeze(
      makeCreateReq({
        operationId: asVisitOperationId('vop-create-2'),
        idempotencyKey: 'idem-create-2',
        requestedByActorId: ACTOR_SUP,
        requestedByActorCategory: 'supervisor',
        visit: makeVisit({ status: 'ASSIGNED' }),
      }),
    );
    const resAssigned = validateCreateCustomerVisitRequest(assignedReq, baseCtx);
    assert.equal(resAssigned.ok, true);

    // Reject starting directly in terminal or in-progress state
    for (const badStatus of ['IN_PROGRESS', 'COMPLETED', 'MISSED', 'SKIPPED', 'RESCHEDULED', 'CANCELLED'] as VisitLifecycleStatus[]) {
      const res = validateCreateCustomerVisitRequest(
        makeCreateReq({ visit: makeVisit({ status: badStatus }) }),
        baseCtx,
      );
      assert.equal(res.ok, false, `Expected ${badStatus} to fail creation`);
      assert.equal(hasCode(res, CustomerVisitErrorCode.InvalidStatus), true);
    }

    // Reject unauthorized actor category and AI agent
    const driverCreate = validateCreateCustomerVisitRequest(
      makeCreateReq({ requestedByActorCategory: 'driver' }),
      baseCtx,
    );
    assert.equal(driverCreate.ok, false);
    assert.equal(hasCode(driverCreate, CustomerVisitErrorCode.UnauthorizedActorCategory), true);

    const aiCreate = validateCreateCustomerVisitRequest(
      makeCreateReq({ requestedByActorKind: ActorKind.AiAgent as unknown as ActorKind.HumanUser }),
      baseCtx,
    );
    assert.equal(aiCreate.ok, false);
    assert.equal(hasCode(aiCreate, CustomerVisitErrorCode.AiActorForbidden), true);
  });

  it('rejects cross-tenant references, route/stop mismatches, and missing required route context', () => {
    // Missing required route context
    const missingCtx = validateCustomerVisitRecord(makeVisit(), {
      expectedTenantId: T1,
      requireRouteContext: true,
    });
    assert.equal(missingCtx.ok, false);
    assert.equal(hasCode(missingCtx, CustomerVisitErrorCode.MissingRequiredContext), true);

    // Cross-tenant visit
    const badTenant = validateCustomerVisitRecord(makeVisit({ tenantId: T2 }), baseCtx);
    assert.equal(badTenant.ok, false);
    assert.equal(hasCode(badTenant, CustomerVisitErrorCode.CrossTenantReference), true);

    // Cross-tenant route
    const badRouteTenant = validateCustomerVisitRecord(makeVisit(), {
      ...baseCtx,
      route: makeRoute({ tenantId: T2 }),
    });
    assert.equal(badRouteTenant.ok, false);
    assert.equal(hasCode(badRouteTenant, CustomerVisitErrorCode.CrossTenantReference), true);

    // Route version mismatch
    const badRouteVer = validateCustomerVisitRecord(makeVisit({ routeVersionId: ROUTE2 }), baseCtx);
    assert.equal(badRouteVer.ok, false);
    assert.equal(hasCode(badRouteVer, CustomerVisitErrorCode.RouteMismatch), true);

    // Stop missing from route
    const badStop = validateCustomerVisitRecord(
      makeVisit({ routeStopId: asRouteStopTemplateId('stop-missing') }),
      baseCtx,
    );
    assert.equal(badStop.ok, false);
    assert.equal(hasCode(badStop, CustomerVisitErrorCode.RouteStopInvalid), true);

    // Cross-tenant stop on route
    const badStopTenant = validateCustomerVisitRecord(makeVisit(), {
      ...baseCtx,
      route: makeRoute({ stops: [makeStop({ tenantId: T2 })] }),
    });
    assert.equal(badStopTenant.ok, false);
    assert.equal(hasCode(badStopTenant, CustomerVisitErrorCode.CrossTenantReference), true);

    // Customer / party / outlet mismatch against referenced stop
    const custMismatch = validateCustomerVisitRecord(
      makeVisit({ customerId: CUST2, partyId: PARTY2, outletId: OUTLET2 }),
      baseCtx,
    );
    assert.equal(custMismatch.ok, false);
    assert.equal(hasCode(custMismatch, CustomerVisitErrorCode.CustomerMismatch), true);

    // Unverified and unavailable customer identity
    const unverifiedCust = validateCustomerVisitRecord(
      makeVisit({ customerVerificationState: 'unverified' }),
      baseCtx,
    );
    assert.equal(unverifiedCust.ok, false);
    assert.equal(hasCode(unverifiedCust, CustomerVisitErrorCode.CustomerIdentityUnverified), true);

    const unavailableCust = validateCustomerVisitRecord(
      makeVisit({ customerVerificationState: 'unavailable' }),
      baseCtx,
    );
    assert.equal(unavailableCust.ok, false);
    assert.equal(hasCode(unavailableCust, CustomerVisitErrorCode.CustomerAuthorityUnavailable), true);
  });

  it('detects duplicate visits and rejects invalid assignment references', () => {
    const existing = makeVisit();
    const dupId = validateCustomerVisitRecord(makeVisit(), {
      ...baseCtx,
      existingVisits: [existing],
    });
    assert.equal(dupId.ok, false);
    assert.equal(hasCode(dupId, CustomerVisitErrorCode.DuplicateVisit), true);

    const dupStopDate = validateCustomerVisitRecord(makeVisit({ visitId: VISIT2 }), {
      ...baseCtx,
      existingVisits: [existing],
    });
    assert.equal(dupStopDate.ok, false);
    assert.equal(hasCode(dupStopDate, CustomerVisitErrorCode.DuplicateVisit), true);

    // Cancelled/rescheduled existing visit does NOT block a new visit; rescheduled child also allowed
    const afterCancel = validateCustomerVisitRecord(makeVisit({ visitId: VISIT2 }), {
      ...baseCtx,
      existingVisits: [makeVisit({ status: 'CANCELLED', statusReason: 'Customer closed' })],
    });
    assert.equal(afterCancel.ok, true);

    const rescheduledChild = validateCustomerVisitRecord(
      makeVisit({ visitId: VISIT2, rescheduledFromVisitId: VISIT1 }),
      { ...baseCtx, existingVisits: [existing] },
    );
    assert.equal(rescheduledChild.ok, true);

    // ASSIGNED / IN_PROGRESS without driver or salesman fails
    const noCrew = validateCustomerVisitRecord(
      makeVisit({ status: 'ASSIGNED', driverRef: null, salesmanRef: null }),
      baseCtx,
    );
    assert.equal(noCrew.ok, false);
    assert.equal(hasCode(noCrew, CustomerVisitErrorCode.InvalidAssignment), true);

    // Unverified driver, AI driver, vehicle-as-custodian all rejected
    const unverifiedDriver = validateCustomerVisitRecord(
      makeVisit({
        driverRef: makeDriverRef({ identityVerificationState: 'unverified' }),
      }),
      baseCtx,
    );
    assert.equal(unverifiedDriver.ok, false);
    assert.equal(hasCode(unverifiedDriver, CustomerVisitErrorCode.InvalidAssignment), true);

    const unavailableSalesman = validateCustomerVisitRecord(
      makeVisit({
        salesmanRef: makeSalesmanRef({ identityVerificationState: 'unavailable' }),
      }),
      baseCtx,
    );
    assert.equal(unavailableSalesman.ok, false);
    assert.equal(hasCode(unavailableSalesman, CustomerVisitErrorCode.InvalidAssignment), true);

    const aiDriver = validateCustomerVisitRecord(
      makeVisit({
        driverRef: makeDriverRef({
          driverActorKind: ActorKind.AiAgent as unknown as ActorKind.HumanUser,
        }),
      }),
      baseCtx,
    );
    assert.equal(aiDriver.ok, false);
    assert.equal(hasCode(aiDriver, CustomerVisitErrorCode.InvalidAssignment), true);

    const vehAsCustodian = validateCustomerVisitRecord(
      makeVisit({
        driverRef: makeDriverRef({
          driverActorId: asActorId('veh-vst-1'),
          custodianRef: {
            kind: 'human_actor',
            tenantId: T1,
            custodianRefId: asCustodianRefId('veh-vst-1'),
            actorId: asActorId('veh-vst-1'),
            displayName: 'Vehicle Spoof',
          },
        }),
      }),
      baseCtx,
    );
    assert.equal(vehAsCustodian.ok, false);
    assert.equal(hasCode(vehAsCustodian, CustomerVisitErrorCode.InvalidAssignment), true);

    const nonHumanCustodian = validateCustomerVisitRecord(
      makeVisit({
        driverRef: makeDriverRef({
          custodianRef: {
            kind: 'vehicle',
            tenantId: T1,
            custodianRefId: asCustodianRefId('veh-vst-1'),
            actorId: asActorId('veh-vst-1'),
            displayName: 'Vehicle Kind Spoof',
          } as unknown as ResponsibleCustodian,
        }),
      }),
      baseCtx,
    );
    assert.equal(nonHumanCustodian.ok, false);
    assert.equal(hasCode(nonHumanCustodian, CustomerVisitErrorCode.InvalidAssignment), true);
  });
});

describe('P9.05 Visit Lifecycle, Chronology, Rescheduling & Terminal Locks', () => {
  it('enforces valid lifecycle transitions and rejects illegal shortcuts and unauthorized actors', () => {
    const planned = makeVisit({ status: 'PLANNED', version: 1 });
    const assigned = makeVisit({ status: 'ASSIGNED', version: 2 });
    const inProgress = makeVisit({ status: 'IN_PROGRESS', version: 3 });

    // Valid: PLANNED -> ASSIGNED
    assert.equal(
      validateVisitTransitionRequest(makeTransitionReq(), planned, baseCtx).ok,
      true,
    );
    // Valid: ASSIGNED -> IN_PROGRESS by salesman
    assert.equal(
      validateVisitTransitionRequest(
        makeTransitionReq({
          expectedVersion: 2,
          targetStatus: 'IN_PROGRESS',
          requestedByActorId: ACTOR_SLS,
          requestedByActorCategory: 'salesman',
        }),
        assigned,
        baseCtx,
      ).ok,
      true,
    );
    // Valid: IN_PROGRESS -> COMPLETED with full evidence
    assert.equal(
      validateVisitTransitionRequest(
        makeTransitionReq({
          expectedVersion: 3,
          targetStatus: 'COMPLETED',
          evidence: makeEvidence(),
          requestedByActorId: ACTOR_SLS,
          requestedByActorCategory: 'salesman',
        }),
        inProgress,
        baseCtx,
      ).ok,
      true,
    );

    // Invalid shortcut: PLANNED -> COMPLETED
    const shortcut = validateVisitTransitionRequest(
      makeTransitionReq({
        targetStatus: 'COMPLETED',
        evidence: makeEvidence(),
        requestedByActorCategory: 'supervisor',
      }),
      planned,
      baseCtx,
    );
    assert.equal(shortcut.ok, false);
    assert.equal(hasCode(shortcut, CustomerVisitErrorCode.InvalidTransition), true);

    // Unauthorized actor: driver cannot cancel or complete from ASSIGNED
    const drvCancel = validateVisitTransitionRequest(
      makeTransitionReq({
        expectedVersion: 2,
        targetStatus: 'CANCELLED',
        reason: 'Trying to cancel',
        requestedByActorId: ACTOR_DRV,
        requestedByActorCategory: 'driver',
      }),
      assigned,
      baseCtx,
    );
    assert.equal(drvCancel.ok, false);
    assert.equal(hasCode(drvCancel, CustomerVisitErrorCode.UnauthorizedActorCategory), true);

    // Stale version & visitId mismatch
    const stale = validateVisitTransitionRequest(
      makeTransitionReq({ expectedVersion: 99, visitId: VISIT2 }),
      planned,
      baseCtx,
    );
    assert.equal(stale.ok, false);
    assert.equal(hasCode(stale, CustomerVisitErrorCode.InvalidVersion), true);
    assert.equal(hasCode(stale, CustomerVisitErrorCode.ImmutableFieldViolation), true);

    // AI agent transition rejected
    const aiTrans = validateVisitTransitionRequest(
      makeTransitionReq({
        requestedByActorKind: ActorKind.AiAgent as unknown as ActorKind.HumanUser,
      }),
      planned,
      baseCtx,
    );
    assert.equal(aiTrans.ok, false);
    assert.equal(hasCode(aiTrans, CustomerVisitErrorCode.AiActorForbidden), true);
  });

  it('locks all 5 terminal statuses against further transitions', () => {
    const terminalFixtures: CustomerVisitRecord[] = [
      makeVisit({ status: 'COMPLETED', version: 4, evidence: makeEvidence() }),
      makeVisit({ status: 'MISSED', version: 3, statusReason: 'Shop locked' }),
      makeVisit({ status: 'SKIPPED', version: 3, statusReason: 'Out of window' }),
      makeVisit({
        status: 'RESCHEDULED',
        version: 3,
        statusReason: 'Customer asked next day',
        rescheduledToVisitId: VISIT2,
        nextPlannedDateIso: '2026-06-16',
        nextPlannedWindow: { startMinuteUtc: 540, endMinuteUtc: 600 },
      }),
      makeVisit({ status: 'CANCELLED', version: 2, statusReason: 'Cancelled by supervisor' }),
    ];

    for (const current of terminalFixtures) {
      const res = validateVisitTransitionRequest(
        makeTransitionReq({
          expectedVersion: current.version,
          targetStatus: 'IN_PROGRESS',
          requestedByActorCategory: 'supervisor',
        }),
        current,
        baseCtx,
      );
      assert.equal(res.ok, false, `Expected terminal status ${current.status} to reject transition`);
      assert.equal(hasCode(res, CustomerVisitErrorCode.TerminalStateLocked), true);
    }
  });

  it('rejects invalid dates, visit windows, check-in/check-out chronology, and reschedules', () => {
    // Invalid leap date
    const leapDate = validateCustomerVisitRecord(
      makeVisit({ plannedDateIso: '2026-02-29' }),
      baseCtx,
    );
    assert.equal(leapDate.ok, false);
    assert.equal(hasCode(leapDate, CustomerVisitErrorCode.InvalidDate), true);

    // Invalid visit window (start >= end, end > 1440)
    const badWin1 = validateCustomerVisitRecord(
      makeVisit({ plannedWindow: { startMinuteUtc: 600, endMinuteUtc: 600 } }),
      baseCtx,
    );
    assert.equal(badWin1.ok, false);
    assert.equal(hasCode(badWin1, CustomerVisitErrorCode.InvalidVisitWindow), true);

    const badWin2 = validateCustomerVisitRecord(
      makeVisit({ plannedWindow: { startMinuteUtc: 600, endMinuteUtc: 1441 } }),
      baseCtx,
    );
    assert.equal(badWin2.ok, false);
    assert.equal(hasCode(badWin2, CustomerVisitErrorCode.InvalidVisitWindow), true);

    // updatedAtUtc < createdAtUtc
    const badAuditChron = validateCustomerVisitRecord(
      makeVisit({
        createdAtUtc: '2026-06-15T10:00:00Z',
        updatedAtUtc: '2026-06-15T09:59:59Z',
      }),
      baseCtx,
    );
    assert.equal(badAuditChron.ok, false);
    assert.equal(hasCode(badAuditChron, CustomerVisitErrorCode.InvalidChronology), true);

    // checkOut < checkIn and checkOut without checkIn
    const revChron = validateVisitExecutionEvidence(
      makeEvidence({
        checkInAtUtc: '2026-06-15T09:00:00Z',
        checkOutAtUtc: '2026-06-15T08:59:59Z',
      }),
      baseCtx,
    );
    assert.equal(revChron.ok, false);
    assert.equal(hasCode(revChron, CustomerVisitErrorCode.InvalidChronology), true);

    const outOnly = validateVisitExecutionEvidence(
      makeEvidence({ checkInAtUtc: null, checkOutAtUtc: '2026-06-15T09:00:00Z' }),
      baseCtx,
    );
    assert.equal(outOnly.ok, false);
    assert.equal(hasCode(outOnly, CustomerVisitErrorCode.InvalidChronology), true);

    // Reschedule rules: past date, same-day earlier/equal window, self-link, missing reason
    const assigned = makeVisit({ status: 'ASSIGNED', version: 2 });
    const pastResched = validateVisitTransitionRequest(
      makeTransitionReq({
        expectedVersion: 2,
        targetStatus: 'RESCHEDULED',
        reason: 'Customer requested move',
        nextPlannedDateIso: '2026-06-14',
        nextPlannedWindow: { startMinuteUtc: 600, endMinuteUtc: 660 },
        rescheduledToVisitId: VISIT2,
      }),
      assigned,
      baseCtx,
    );
    assert.equal(pastResched.ok, false);
    assert.equal(hasCode(pastResched, CustomerVisitErrorCode.InvalidReschedule), true);

    const sameDayEarlier = validateVisitTransitionRequest(
      makeTransitionReq({
        expectedVersion: 2,
        targetStatus: 'RESCHEDULED',
        reason: 'Try same start minute',
        nextPlannedDateIso: '2026-06-15',
        nextPlannedWindow: { startMinuteUtc: 480, endMinuteUtc: 540 },
        rescheduledToVisitId: VISIT2,
      }),
      assigned,
      baseCtx,
    );
    assert.equal(sameDayEarlier.ok, false);
    assert.equal(hasCode(sameDayEarlier, CustomerVisitErrorCode.InvalidReschedule), true);

    const selfLink = validateVisitTransitionRequest(
      makeTransitionReq({
        expectedVersion: 2,
        targetStatus: 'RESCHEDULED',
        reason: 'Self reschedule forbidden',
        nextPlannedDateIso: '2026-06-16',
        nextPlannedWindow: { startMinuteUtc: 480, endMinuteUtc: 540 },
        rescheduledToVisitId: VISIT1,
      }),
      assigned,
      baseCtx,
    );
    assert.equal(selfLink.ok, false);
    assert.equal(hasCode(selfLink, CustomerVisitErrorCode.InvalidReschedule), true);

    const validResched = validateVisitTransitionRequest(
      makeTransitionReq({
        expectedVersion: 2,
        targetStatus: 'RESCHEDULED',
        reason: 'Moved to later same-day window',
        nextPlannedDateIso: '2026-06-15',
        nextPlannedWindow: { startMinuteUtc: 540, endMinuteUtc: 600 },
        rescheduledToVisitId: VISIT2,
      }),
      assigned,
      baseCtx,
    );
    assert.equal(validResched.ok, true);

    // Cancellation without reason fails
    const noReasonCancel = validateVisitTransitionRequest(
      makeTransitionReq({ expectedVersion: 2, targetStatus: 'CANCELLED', reason: null }),
      assigned,
      baseCtx,
    );
    assert.equal(noReasonCancel.ok, false);
    assert.equal(hasCode(noReasonCancel, CustomerVisitErrorCode.InvalidCancellation), true);
  });
});

describe('P9.05 Execution Evidence, Outcome Codes & Non-Claim Boundaries', () => {
  it('supports all 8 outcome codes and enforces OTHER explanation and completion evidence', () => {
    const allOutcomes: VisitOutcomeCode[] = [
      'ORDER_PLACED',
      'NO_ORDER',
      'CUSTOMER_UNAVAILABLE',
      'CUSTOMER_REFUSED',
      'SHOP_CLOSED',
      'CREDIT_OR_COMMERCIAL_ISSUE',
      'RESCHEDULED',
      'OTHER',
    ];
    for (const outcomeCode of allOutcomes) {
      const ev = makeEvidence({
        outcomeCode,
        otherOutcomeExplanation: outcomeCode === 'OTHER' ? 'Custom documented reason' : null,
      });
      const res = validateVisitExecutionEvidence(ev, baseCtx);
      assert.equal(res.ok, true, `Expected outcome ${outcomeCode} to pass`);
    }

    // OTHER without explanation fails
    const otherNoExpl = validateVisitExecutionEvidence(
      makeEvidence({ outcomeCode: 'OTHER', otherOutcomeExplanation: null }),
      baseCtx,
    );
    assert.equal(otherNoExpl.ok, false);
    assert.equal(hasCode(otherNoExpl, CustomerVisitErrorCode.InvalidOutcome), true);

    // Non-OTHER with explanation fails
    const nonOtherExpl = validateVisitExecutionEvidence(
      makeEvidence({ outcomeCode: 'NO_ORDER', otherOutcomeExplanation: 'Unexpected note' }),
      baseCtx,
    );
    assert.equal(nonOtherExpl.ok, false);
    assert.equal(hasCode(nonOtherExpl, CustomerVisitErrorCode.InvalidOutcome), true);

    // Unknown outcome fails
    const unknownOutcome = validateVisitExecutionEvidence(
      makeEvidence({ outcomeCode: 'MAGIC_SALE' as VisitOutcomeCode }),
      baseCtx,
    );
    assert.equal(unknownOutcome.ok, false);
    assert.equal(hasCode(unknownOutcome, CustomerVisitErrorCode.InvalidOutcome), true);

    // COMPLETED visit without evidence or missing check-in/out/outcome fails
    const inProgress = makeVisit({ status: 'IN_PROGRESS', version: 3 });
    const missingEv = validateVisitTransitionRequest(
      makeTransitionReq({
        expectedVersion: 3,
        targetStatus: 'COMPLETED',
        evidence: null,
        requestedByActorCategory: 'salesman',
      }),
      inProgress,
      baseCtx,
    );
    assert.equal(missingEv.ok, false);
    assert.equal(hasCode(missingEv, CustomerVisitErrorCode.MissingCompletionEvidence), true);

    const missingOutcome = validateVisitTransitionRequest(
      makeTransitionReq({
        expectedVersion: 3,
        targetStatus: 'COMPLETED',
        evidence: makeEvidence({ outcomeCode: null }),
        requestedByActorCategory: 'salesman',
      }),
      inProgress,
      baseCtx,
    );
    assert.equal(missingOutcome.ok, false);
    assert.equal(hasCode(missingOutcome, CustomerVisitErrorCode.MissingCompletionEvidence), true);
  });

  it('rejects forged verification claims, sales authority claims, invalid quantities, and oversized payloads', () => {
    const forgedEv = validateVisitExecutionEvidence(
      {
        ...makeEvidence(),
        gpsVerified: true,
        physicalPresenceVerified: true,
        customerSignatureVerified: true,
        authorizesOrderOrSale: true,
      } as unknown as VisitExecutionEvidence,
      baseCtx,
    );
    assert.equal(forgedEv.ok, false);
    assert.equal(hasCode(forgedEv, CustomerVisitErrorCode.UnverifiedEvidenceClaim), true);
    assert.equal(hasCode(forgedEv, CustomerVisitErrorCode.NonClaimBoundaryViolation), true);

    // Forged visit record non-claim flags
    const forgedVisit = validateCustomerVisitRecord(
      {
        ...makeVisit(),
        hasCanonicalP5EmployeeId: true,
        ownsOrderOrSalesAuthority: true,
        authorizesAttendanceOrPresence: true,
        providesDurableUniqueness: true,
      } as unknown as CustomerVisitRecord,
      baseCtx,
    );
    assert.equal(forgedVisit.ok, false);
    assert.equal(hasCode(forgedVisit, CustomerVisitErrorCode.NonClaimBoundaryViolation), true);

    // Invalid indicatedQty (float, zero, negative, overflow)
    for (const badQty of [1.5, 0n, -10n, MAX_INVENTORY_SCALED_QUANTITY + 1n]) {
      const res = validateVisitExecutionEvidence(
        makeEvidence({
          productInterests: [
            {
              interestId: asVisitProductInterestId('pi-bad'),
              tenantId: T1,
              productId: asProductId('prod-1'),
              unitId: asUnitId('unit-case'),
              indicatedQty: badQty as unknown as ScaledQuantity,
              note: null,
            },
          ],
        }),
        baseCtx,
      );
      assert.equal(res.ok, false, `Expected bad quantity ${String(badQty)} to fail`);
      assert.equal(hasCode(res, CustomerVisitErrorCode.InvalidQuantity), true);
    }

    // Oversized summary, followUps, productInterests, artifacts
    const bigSummary = validateVisitExecutionEvidence(
      makeEvidence({ interactionSummary: 'x'.repeat(MAX_VISIT_SUMMARY_LENGTH + 1) }),
      baseCtx,
    );
    assert.equal(bigSummary.ok, false);
    assert.equal(hasCode(bigSummary, CustomerVisitErrorCode.PayloadOversized), true);

    const manyFollowUps = validateVisitExecutionEvidence(
      makeEvidence({
        followUps: Array.from({ length: MAX_VISIT_FOLLOW_UPS + 1 }, (_, i) => ({
          followUpId: asVisitFollowUpId(`fu-${i}`),
          summary: 'Follow up',
          dueDateIso: '2026-06-17',
          assignedRole: 'dispatcher' as const,
        })),
      }),
      baseCtx,
    );
    assert.equal(manyFollowUps.ok, false);
    assert.equal(hasCode(manyFollowUps, CustomerVisitErrorCode.PayloadOversized), true);

    const manyInterests = validateVisitExecutionEvidence(
      makeEvidence({
        productInterests: Array.from({ length: MAX_VISIT_PRODUCT_INTERESTS + 1 }, (_, i) => ({
          interestId: asVisitProductInterestId(`pi-${i}`),
          tenantId: T1,
          productId: asProductId(`prod-${i}`),
          unitId: asUnitId('unit-case'),
          indicatedQty: null,
          note: null,
        })),
      }),
      baseCtx,
    );
    assert.equal(manyInterests.ok, false);
    assert.equal(hasCode(manyInterests, CustomerVisitErrorCode.PayloadOversized), true);

    const manyArtifacts = validateVisitExecutionEvidence(
      makeEvidence({
        artifacts: Array.from({ length: MAX_VISIT_EVIDENCE_ITEMS + 1 }, (_, i) =>
          makeArtifact({ evidenceId: asVisitEvidenceId(`vev-${i}`) }),
        ),
      }),
      baseCtx,
    );
    assert.equal(manyArtifacts.ok, false);
    assert.equal(hasCode(manyArtifacts, CustomerVisitErrorCode.PayloadOversized), true);
  });
});

describe('P9.05 Untrusted Offline Visit Proposals, Replay & Idempotency', () => {
  it('accepts valid untrusted offline proposals and flags non-durable outcome', () => {
    const op = deepFreeze(makeOfflineOp());
    const res = validateOfflineVisitOperation(op, baseCtx);
    assert.equal(res.ok, true);

    const outcome = evaluateOfflineVisitProposalOutcome(op, baseCtx);
    assert.equal(outcome.outcome, 'ACCEPTED_PROPOSAL');
    assert.equal(outcome.reasonCodes.length, 0);
    assert.equal(outcome.serverRevalidationRequired, true);
    assert.equal(outcome.durablePersistConfirmed, false);

    // PROPOSE_RESCHEDULE requires next date, window, and reason
    const badReschedOp = validateOfflineVisitOperation(
      makeOfflineOp({ proposedAction: 'PROPOSE_RESCHEDULE' }),
      baseCtx,
    );
    assert.equal(badReschedOp.ok, false);
    assert.equal(hasCode(badReschedOp, CustomerVisitErrorCode.InvalidDate), true);
    assert.equal(hasCode(badReschedOp, CustomerVisitErrorCode.InvalidVisitWindow), true);

    const goodReschedOp = validateOfflineVisitOperation(
      makeOfflineOp({
        proposedAction: 'PROPOSE_RESCHEDULE',
        proposedNextDateIso: '2026-06-16',
        proposedNextWindow: { startMinuteUtc: 480, endMinuteUtc: 540 },
        proposedReason: 'Customer closed early',
      }),
      baseCtx,
    );
    assert.equal(goodReschedOp.ok, true);
  });

  it('rejects offline envelopes that claim trust, authorization, or durable queue availability', () => {
    const bad = {
      ...makeOfflineOp(),
      untrustedProposal: false,
      revalidationRequired: false,
      authorizesIdentity: true,
      authorizesAttendance: true,
      authorizesSales: true,
      authorizesStock: true,
      authorizesFinancialAction: true,
      durableOfflineQueueAvailable: true,
    } as unknown as OfflineVisitOperationEnvelope;

    const res = validateOfflineVisitOperation(bad, baseCtx);
    assert.equal(res.ok, false);
    assert.equal(hasCode(res, CustomerVisitErrorCode.OfflineProposalViolation), true);
    assert.equal(hasCode(res, CustomerVisitErrorCode.NonClaimBoundaryViolation), true);

    const outcome = evaluateOfflineVisitProposalOutcome(bad, baseCtx);
    assert.equal(outcome.outcome, 'REJECTED');
    assert.equal(outcome.serverRevalidationRequired, true);
    assert.equal(outcome.durablePersistConfirmed, false);
  });

  it('detects idempotency replays, payload conflicts, and duplicate offline operationIds', () => {
    const prior = [
      {
        tenantId: T1,
        operationId: asVisitOperationId('vop-off-1'),
        idempotencyKey: 'idem-off-1',
        requestDigestSha256: SHA_1,
      },
    ];

    const match = evaluateCustomerVisitIdempotency(prior[0], prior);
    assert.equal(match.kind, 'replay_match');

    const conflict = evaluateCustomerVisitIdempotency(
      { ...prior[0], requestDigestSha256: SHA_2 },
      prior,
    );
    assert.equal(conflict.kind, 'conflict');
    assert.equal(conflict.finding.code, CustomerVisitErrorCode.IdempotencyPayloadConflict);

    const dupOp = evaluateCustomerVisitIdempotency(
      { ...prior[0], idempotencyKey: 'idem-different' },
      prior,
    );
    assert.equal(dupOp.kind, 'conflict');
    assert.equal(dupOp.finding.code, CustomerVisitErrorCode.DuplicateOperationId);

    // Offline evaluator reports CONFLICT_DETECTED on duplicate clientOperationId or digest mismatch
    const dupClient = evaluateOfflineVisitProposalOutcome(makeOfflineOp(), {
      ...baseCtx,
      priorClientOperationIds: new Set(['offline-vst-1']),
    });
    assert.equal(dupClient.outcome, 'CONFLICT_DETECTED');
    assert.equal(dupClient.reasonCodes.includes(CustomerVisitErrorCode.DuplicateOperationId), true);

    const payloadConflict = evaluateOfflineVisitProposalOutcome(
      makeOfflineOp({ requestDigestSha256: SHA_2 }),
      { ...baseCtx, priorIdempotencyRecords: prior },
    );
    assert.equal(payloadConflict.outcome, 'CONFLICT_DETECTED');
    assert.equal(
      payloadConflict.reasonCodes.includes(CustomerVisitErrorCode.IdempotencyPayloadConflict),
      true,
    );
  });
});

describe('P9.05 Adversarial Hostile Inputs, Purity & Barrel Isolation', () => {
  it('rejects client bypass keys, prototype pollution, accessors, and circular refs', () => {
    for (const key of ['bypassAuth', 'forceComplete', 'markOrderPlaced']) {
      const poisoned = { ...makeCreateReq(), [key]: true };
      const res = validateCreateCustomerVisitRequest(poisoned, baseCtx);
      assert.equal(res.ok, false, `Expected bypass key ${key} to fail`);
      assert.equal(hasCode(res, CustomerVisitErrorCode.ClientAuthClaimForbidden), true);
    }

    const protoObj = JSON.parse('{"__proto__":{"polluted":true}}') as Record<string, unknown>;
    const protoRes = validateCustomerVisitRecord({ ...makeVisit(), ...protoObj }, baseCtx);
    assert.equal(protoRes.ok, false);
    assert.equal(hasCode(protoRes, CustomerVisitErrorCode.HostileInput), true);

    const accessorObj = makeVisit();
    Object.defineProperty(accessorObj, 'trap', {
      enumerable: true,
      get() {
        throw new Error('getter executed');
      },
    });
    const accRes = validateCustomerVisitRecord(accessorObj, baseCtx);
    assert.equal(accRes.ok, false);
    assert.equal(hasCode(accRes, CustomerVisitErrorCode.HostileInput), true);

    const circular: Record<string, unknown> = { ...makeVisit() };
    circular.self = circular;
    const circRes = validateCustomerVisitRecord(circular, baseCtx);
    assert.equal(circRes.ok, false);
    assert.equal(hasCode(circRes, CustomerVisitErrorCode.HostileInput), true);
  });

  it('is deterministic and free of forbidden runtime APIs and barrel leakage', () => {
    const req = deepFreeze(makeCreateReq());
    const r1 = validateCreateCustomerVisitRequest(req, baseCtx);
    const r2 = validateCreateCustomerVisitRequest(req, baseCtx);
    assert.deepEqual(r1, r2);

    const stripComments = (src: string): string =>
      src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');

    const forbiddenPatterns = [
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

    for (const rel of [
      'src/shared/customerVisitContracts.ts',
      'src/shared/customerVisitValidators.ts',
    ]) {
      const code = stripComments(fs.readFileSync(path.resolve(rel), 'utf8'));
      for (const re of forbiddenPatterns) {
        assert.equal(re.test(code), false, `Forbidden pattern ${re} found in ${rel}`);
      }
    }

    const barrel = fs.readFileSync(path.resolve('src/shared/index.ts'), 'utf8');
    assert.equal(/customerVisit/.test(barrel), false, 'customerVisit must not be exported from barrel');
  });
});
