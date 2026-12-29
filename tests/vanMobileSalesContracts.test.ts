/**
 * P9.09 — Mobile Van Sales Adversarial Tests.
 *
 * Pure, deterministic tests over `src/shared/vanMobileSalesContracts.ts` and
 * `src/shared/vanMobileSalesValidators.ts`. Synthetic fixtures only — zero
 * invented EmployeeId, live pricing/credit approvals, stock reservations,
 * durable offline queues, or authoritative P6 orders.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import type { ProductId } from '../src/shared/catalogue.ts';
import { UnitDimension, type UnitId } from '../src/shared/catalogueTaxonomy.ts';
import { asVehicleRefId } from '../src/shared/custodyContracts.ts';
import type { CustomerVisitRecord } from '../src/shared/customerVisitContracts.ts';
import {
  DELIVERY_LOCK_SUB_TIER,
  asDeliveryOfflineOpId,
  asDeliveryRouteId,
} from '../src/shared/deliveryContracts.ts';
import { asPaisa } from '../src/shared/money.ts';
import type { OutletId } from '../src/shared/outletIdentityContracts.ts';
import type { CustomerId, PartyId } from '../src/shared/partyIdentityContracts.ts';
import { asPreTripReadinessAssessmentId } from '../src/shared/preTripReadinessContracts.ts';
import { asScaledQuantity } from '../src/shared/quantity.ts';
import {
  ROUTE_TERRITORY_CONTRACT_VERSION,
  type ManagedRouteRecord,
} from '../src/shared/routeTerritoryContracts.ts';
import type {
  SalesDiscountSnapshotId,
  SalesOrderId,
  SalesPriceSnapshotId,
} from '../src/shared/salesOrderContracts.ts';
import { ActorKind, type ActorId, type TenantId } from '../src/shared/security.ts';
import type { SchemeRuleId } from '../src/shared/supplierCommercialOfferContracts.ts';
import { asCustodianRefId } from '../src/shared/transferContracts.ts';
import {
  CUSTOMER_INTERACTION_TERMINAL_STATUSES,
  MOBILE_SALES_NON_CLAIMS,
  MOBILE_SALES_PERMISSIONS,
  MOBILE_SALES_SESSION_TERMINAL_STATUSES,
  ORDER_INTENT_TERMINAL_STATUSES,
  VAN_MOBILE_SALES_CONTRACT_VERSION,
  VAN_MOBILE_SALES_PRESERVED_DELIVERY_LOCK_SUB_TIER,
  VAN_MOBILE_SALES_PROPOSED_LOCK_SUB_TIER,
  VanMobileSalesErrorCode,
  asCustomerEligibilityRefId,
  asCustomerSalesInteractionId,
  asMobileSalesCartId,
  asMobileSalesCartLineId,
  asMobileSalesCreditRefId,
  asMobileSalesOperationId,
  asMobileSalesOrderIntentId,
  asMobileSalesSchemeRefId,
  asMobileSalesSessionId,
  type CustomerSalesInteraction,
  type MobileSalesCartLine,
  type MobileSalesOrderIntent,
  type MobileSalesSession,
  type OfflineMobileSalesOperation,
  type P6CreditDecisionRef,
  type P6PricingQuotationRef,
  type P6SchemeEligibilityRef,
} from '../src/shared/vanMobileSalesContracts.ts';
import {
  assertMobileSalesAuthorityAvailable,
  evaluateMobileSalesIdempotency,
  validateCustomerSalesInteraction,
  validateInteractionTransition,
  validateMobileSalesOrderIntent,
  validateMobileSalesSession,
  validateOfflineMobileSalesOperation,
  validateOrderIntentTransition,
  validateSessionTransition,
  type MobileSalesValidationContext,
} from '../src/shared/vanMobileSalesValidators.ts';
import type { DriverAssignmentRefId } from '../src/shared/vanLoadPlanningContracts.ts';
import {
  asCustomerVisitId,
  asRouteStopTemplateId,
  asRouteVersionId,
  asSalesTerritoryId,
  asVanTripId,
} from '../src/shared/vanSalesContracts.ts';
import {
  asSalesmanAssignmentRefId,
  type DriverAssignmentRef,
  type SalesmanAssignmentRef,
} from '../src/shared/vehicleFleetContracts.ts';

// ---------------------------------------------------------------------------
// Local Test-Only Branded Casts & Synthetic Fixtures
// ---------------------------------------------------------------------------

const asTenantId = (v: string): TenantId => v as TenantId;
const asActorId = (v: string): ActorId => v as ActorId;
const asPartyId = (v: string): PartyId => v as PartyId;
const asCustomerId = (v: string): CustomerId => v as CustomerId;
const asOutletId = (v: string): OutletId => v as OutletId;
const asProductId = (v: string): ProductId => v as ProductId;
const asUnitId = (v: string): UnitId => v as UnitId;
const asDriverAssignmentRefId = (v: string): DriverAssignmentRefId => v as DriverAssignmentRefId;
const asPriceSnapshotId = (v: string): SalesPriceSnapshotId => v as SalesPriceSnapshotId;
const asDiscountSnapshotId = (v: string): SalesDiscountSnapshotId => v as SalesDiscountSnapshotId;
const asSchemeRuleId = (v: string): SchemeRuleId => v as SchemeRuleId;
const asSalesOrderId = (v: string): SalesOrderId => v as SalesOrderId;

const TENANT_A = asTenantId('tenant-a');
const TENANT_B = asTenantId('tenant-b');
const SALESMAN_ACTOR = asActorId('actor-salesman-01');
const DRIVER_ACTOR = asActorId('actor-driver-01');
const VEHICLE_ID = asVehicleRefId('veh-van-01');
const TERRITORY_ID = asSalesTerritoryId('terr-north-01');
const ROUTE_VER_ID = asRouteVersionId('route-ver-01');
const TRIP_ID = asVanTripId('trip-01');
const VISIT_ID = asCustomerVisitId('visit-01');
const PARTY_ID = asPartyId('party-01');
const CUSTOMER_ID = asCustomerId('cust-01');
const OUTLET_ID = asOutletId('outlet-01');
const PROD_1 = asProductId('prod-cola-1l');
const PROD_2 = asProductId('prod-juice-500ml');
const UNIT_CASE = asUnitId('unit-case');
const READINESS_ID = asPreTripReadinessAssessmentId('ptr-01');
const SESSION_ID = asMobileSalesSessionId('mss-01');
const INTERACTION_ID = asCustomerSalesInteractionId('csi-01');
const INTENT_ID = asMobileSalesOrderIntentId('msoi-01');
const SHA_A = 'a'.repeat(64);
const SHA_B = 'b'.repeat(64);
const AS_OF_UTC = '2026-12-27T10:00:00Z';

function deepFreeze<T>(obj: T): T {
  if (obj === null || typeof obj !== 'object') return obj;
  Object.freeze(obj);
  for (const key of Object.keys(obj as Record<string, unknown>)) {
    deepFreeze((obj as Record<string, unknown>)[key]);
  }
  return obj;
}

function makeDriverRef(overrides?: Partial<DriverAssignmentRef>): DriverAssignmentRef {
  return {
    driverAssignmentRefId: asDriverAssignmentRefId('drv-01'),
    tenantId: TENANT_A,
    driverActorId: DRIVER_ACTOR,
    driverActorKind: ActorKind.HumanUser,
    custodianRef: {
      kind: 'assigned_driver',
      tenantId: TENANT_A,
      custodianRefId: asCustodianRefId('cust-drv-01'),
      actorId: DRIVER_ACTOR,
      displayName: 'Driver One',
      driverAssignmentRef: 'drv-01',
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
    salesmanAssignmentRefId: asSalesmanAssignmentRefId('sls-01'),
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

function makeRoute(overrides?: Partial<ManagedRouteRecord>): ManagedRouteRecord {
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

function makeVisit(overrides?: Partial<CustomerVisitRecord>): CustomerVisitRecord {
  return {
    contractVersion: 'p9.05.v1',
    visitId: VISIT_ID,
    tenantId: TENANT_A,
    partyId: PARTY_ID,
    customerId: CUSTOMER_ID,
    outletId: OUTLET_ID,
    customerVerificationState: 'verified_p5_ref',
    territoryId: TERRITORY_ID,
    routeVersionId: ROUTE_VER_ID,
    routeStopId: asRouteStopTemplateId('stop-01'),
    plannedDateIso: '2026-12-27',
    plannedWindow: { startMinuteUtc: 540, endMinuteUtc: 660 },
    priority: 'normal',
    purpose: 'sales_order',
    vanTripId: TRIP_ID,
    vehicleRefId: VEHICLE_ID,
    linkedFleetAssignmentId: null,
    driverRef: null,
    salesmanRef: null,
    status: 'IN_PROGRESS',
    statusReason: null,
    rescheduledFromVisitId: null,
    rescheduledToVisitId: null,
    nextPlannedDateIso: null,
    nextPlannedWindow: null,
    evidence: null,
    version: 2,
    createdAtUtc: '2026-12-27T07:00:00Z',
    updatedAtUtc: '2026-12-27T09:15:00Z',
    hasCanonicalP5EmployeeId: false,
    ownsOrderOrSalesAuthority: false,
    authorizesAttendanceOrPresence: false,
    providesDurableUniqueness: false,
    ...overrides,
  };
}

function makeSession(overrides?: Partial<MobileSalesSession>): MobileSalesSession {
  return {
    contractVersion: VAN_MOBILE_SALES_CONTRACT_VERSION,
    sessionId: SESSION_ID,
    tenantId: TENANT_A,
    vanTripId: TRIP_ID,
    vehicleRefId: VEHICLE_ID,
    territoryId: TERRITORY_ID,
    routeVersionId: ROUTE_VER_ID,
    driverRef: makeDriverRef(),
    salesmanRef: makeSalesmanRef(),
    readinessRef: {
      assessmentId: READINESS_ID,
      tenantId: TENANT_A,
      vanTripId: TRIP_ID,
      status: 'READY_ASSESSMENT',
      assessedAtUtc: '2026-12-27T08:30:00Z',
      authorizesDispatch: false,
    },
    status: 'ACTIVE',
    statusReason: null,
    startedAtUtc: '2026-12-27T09:00:00Z',
    endedAtUtc: null,
    provenanceRef: 'prov-trip-01',
    version: 2,
    authoritativeOrderCreated: false,
    authorizesDispatch: false,
    stockAllocatedOrReserved: false,
    paymentOrFinancialPosted: false,
    providesConcurrencySafety: false,
    ...overrides,
  };
}

function makeInteraction(
  overrides?: Partial<CustomerSalesInteraction>,
): CustomerSalesInteraction {
  return {
    contractVersion: VAN_MOBILE_SALES_CONTRACT_VERSION,
    interactionId: INTERACTION_ID,
    tenantId: TENANT_A,
    sessionId: SESSION_ID,
    visitId: VISIT_ID,
    routeVersionId: ROUTE_VER_ID,
    partyId: PARTY_ID,
    customerId: CUSTOMER_ID,
    outletId: OUTLET_ID,
    customerVerificationState: 'verified_p5_ref',
    eligibilityRef: {
      eligibilityRefId: asCustomerEligibilityRefId('elig-01'),
      tenantId: TENANT_A,
      partyId: PARTY_ID,
      customerId: CUSTOMER_ID,
      outletId: OUTLET_ID,
      status: 'eligible',
      authoritySource: 'P5_P6_Reference',
      assessedAtUtc: '2026-12-27T09:00:00Z',
      validUntilUtc: '2026-12-27T18:00:00Z',
      reasonCode: null,
      isAuthoritativeDecision: false,
    },
    status: 'OPEN',
    outcome: 'ORDER_INTENT_CAPTURED',
    statusReason: null,
    startedAtUtc: '2026-12-27T09:30:00Z',
    endedAtUtc: null,
    version: 1,
    authoritativeOrderCreated: false,
    authorizesCommercialTerms: false,
    isLiveGpsBacked: false,
    ...overrides,
  };
}

function makePricingRef(overrides?: Partial<P6PricingQuotationRef>): P6PricingQuotationRef {
  return {
    priceSnapshotId: asPriceSnapshotId('psnap-01'),
    taxSnapshotId: null,
    tenantId: TENANT_A,
    productId: PROD_1,
    unitId: UNIT_CASE,
    unitDimension: UnitDimension.Count,
    currency: 'PKR',
    quotedUnitPricePaisa: asPaisa(120_000n),
    capturedAtUtc: '2026-12-27T09:30:00Z',
    validUntilUtc: '2026-12-27T12:00:00Z',
    quoteDigestSha256: SHA_A,
    isPolicyRatified: true,
    authorizesPricing: false,
    ...overrides,
  };
}

function makeSchemeRef(overrides?: Partial<P6SchemeEligibilityRef>): P6SchemeEligibilityRef {
  return {
    schemeRefId: asMobileSalesSchemeRefId('schref-01'),
    schemeRuleId: asSchemeRuleId('schrule-01'),
    schemeApplicationId: null,
    discountSnapshotId: asDiscountSnapshotId('dsnap-01'),
    tenantId: TENANT_A,
    productId: PROD_1,
    currency: 'PKR',
    eligibilityStatus: 'eligible',
    referencedDiscountPaisa: asPaisa(5_000n),
    capturedAtUtc: '2026-12-27T09:30:00Z',
    validUntilUtc: '2026-12-27T12:00:00Z',
    authorizesDiscount: false,
    ...overrides,
  };
}

function makeCreditRef(overrides?: Partial<P6CreditDecisionRef>): P6CreditDecisionRef {
  return {
    creditRefId: asMobileSalesCreditRefId('credref-01'),
    tenantId: TENANT_A,
    partyId: PARTY_ID,
    customerId: CUSTOMER_ID,
    currency: 'PKR',
    decisionOutcome: 'APPROVED_WITHIN_LIMIT_SIMULATION',
    referencedExposurePaisa: asPaisa(240_000n),
    capturedAtUtc: '2026-12-27T09:40:00Z',
    validUntilUtc: '2026-12-27T12:00:00Z',
    authorizesCredit: false,
    ...overrides,
  };
}

function makeCartLine(overrides?: Partial<MobileSalesCartLine>): MobileSalesCartLine {
  const productId = overrides?.productId ?? PROD_1;
  const unitId = overrides?.unitId ?? UNIT_CASE;
  return {
    cartLineId: asMobileSalesCartLineId('line-01'),
    tenantId: TENANT_A,
    productId,
    unitId,
    unitDimension: UnitDimension.Count,
    capacityDimension: 'pallet_positions',
    quantity: asScaledQuantity(2_000n),
    pricingRef: makePricingRef({ productId, unitId }),
    schemeRefs: [makeSchemeRef({ productId })],
    lineValidationStatus: 'valid_intent',
    rejectionReasons: [],
    duplicateLineKey: `${productId}::${unitId}`,
    ...overrides,
  };
}

function makeOrderIntent(overrides?: Partial<MobileSalesOrderIntent>): MobileSalesOrderIntent {
  return {
    contractVersion: VAN_MOBILE_SALES_CONTRACT_VERSION,
    orderIntentId: INTENT_ID,
    cartId: asMobileSalesCartId('cart-01'),
    tenantId: TENANT_A,
    sessionId: SESSION_ID,
    interactionId: INTERACTION_ID,
    partyId: PARTY_ID,
    customerId: CUSTOMER_ID,
    outletId: OUTLET_ID,
    saleMode: 'credit',
    currency: 'PKR',
    creditRef: makeCreditRef(),
    lines: [makeCartLine()],
    status: 'VALIDATED_INTENT',
    rejectionReasons: [],
    linkedVanSaleRequestId: null,
    linkedP6SalesOrderId: null,
    createdAtUtc: '2026-12-27T09:45:00Z',
    updatedAtUtc: '2026-12-27T09:50:00Z',
    version: 1,
    isAuthoritativeP6Order: false,
    authoritativeOrderCreated: false,
    pricingAuthorized: false,
    discountAuthorized: false,
    creditAuthorized: false,
    stockAllocatedOrReserved: false,
    paymentOrFinancialPosted: false,
    enablesWarehousePosting: false,
    providesConcurrencySafety: false,
    ...overrides,
  };
}

function makeOfflineOp(
  overrides?: Partial<OfflineMobileSalesOperation>,
): OfflineMobileSalesOperation {
  return {
    contractVersion: VAN_MOBILE_SALES_CONTRACT_VERSION,
    clientOperationId: asDeliveryOfflineOpId('dev-op-01'),
    operationId: asMobileSalesOperationId('ms-op-02'),
    idempotencyKey: 'idem-ms-02',
    requestDigestSha256: SHA_A,
    tenantId: TENANT_A,
    sessionId: SESSION_ID,
    deviceId: 'handheld-01',
    localTimestampUtc: '2026-12-27T09:55:00Z',
    dependsOnOperationIds: [asMobileSalesOperationId('ms-op-01')],
    operationKind: 'ADD_CART_LINE',
    syncState: 'PENDING_SYNC',
    proposedByActorId: SALESMAN_ACTOR,
    proposedByActorKind: ActorKind.HumanUser,
    reconciliationOutcome: null,
    rejectionReasons: [],
    serverRevalidationRequired: true,
    untrustedProposal: true,
    authorizesOrder: false,
    authorizesPricing: false,
    authorizesDiscount: false,
    authorizesCredit: false,
    allocatesStock: false,
    postsFinancials: false,
    durableOfflineQueueAvailable: false,
    ...overrides,
  };
}

function makeCtx(overrides?: Partial<MobileSalesValidationContext>): MobileSalesValidationContext {
  return {
    expectedTenantId: TENANT_A,
    currentAsOfUtc: AS_OF_UTC,
    maxQuoteAgeMinutes: 60,
    allowSimulationPricing: false,
    allowSimulationCredit: true,
    knownProductIds: new Set([PROD_1, PROD_2]),
    knownUnitIds: new Set([UNIT_CASE]),
    route: makeRoute(),
    requireRouteContext: true,
    session: makeSession(),
    requireSessionContext: true,
    visit: makeVisit(),
    requireVisitContext: true,
    interaction: makeInteraction(),
    requireInteractionContext: true,
    knownPriorOperationIds: new Set(['ms-op-01']),
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// 1. Governance Constants & Non-Claims
// ---------------------------------------------------------------------------

test('governance constants preserve lock sub-tiers, non-claims, and terminal sets', () => {
  assert.equal(VAN_MOBILE_SALES_CONTRACT_VERSION, 'p9.09.v1');
  assert.equal(VAN_MOBILE_SALES_PRESERVED_DELIVERY_LOCK_SUB_TIER, '5.75');
  assert.equal(VAN_MOBILE_SALES_PRESERVED_DELIVERY_LOCK_SUB_TIER, DELIVERY_LOCK_SUB_TIER);
  assert.equal(VAN_MOBILE_SALES_PROPOSED_LOCK_SUB_TIER, '5.85');
  assert.equal(MOBILE_SALES_NON_CLAIMS.authoritativeOrderCreated, false);
  assert.equal(MOBILE_SALES_NON_CLAIMS.pricingAuthorized, false);
  assert.equal(MOBILE_SALES_NON_CLAIMS.discountAuthorized, false);
  assert.equal(MOBILE_SALES_NON_CLAIMS.creditAuthorized, false);
  assert.equal(MOBILE_SALES_NON_CLAIMS.stockAllocatedOrReserved, false);
  assert.equal(MOBILE_SALES_NON_CLAIMS.paymentOrFinancialPosted, false);
  assert.equal(MOBILE_SALES_NON_CLAIMS.enablesWarehousePosting, false);
  assert.equal(MOBILE_SALES_NON_CLAIMS.durableOfflineQueueAvailable, false);
  assert.equal(MOBILE_SALES_NON_CLAIMS.isPersisted, false);
  assert.equal(MOBILE_SALES_SESSION_TERMINAL_STATUSES.has('CLOSED'), true);
  assert.equal(CUSTOMER_INTERACTION_TERMINAL_STATUSES.has('COMPLETED'), true);
  assert.equal(ORDER_INTENT_TERMINAL_STATUSES.has('SUBMITTED_FOR_P6_REVIEW'), true);
  assert.ok(MOBILE_SALES_PERMISSIONS.INTENT_SUBMIT.includes(':van:mobile_sales:intent_submit'));
});

// ---------------------------------------------------------------------------
// 2. Sessions & Readiness Evidence
// ---------------------------------------------------------------------------

test('session validation enforces readiness evidence, route match, chronology, and transitions', () => {
  const ctx = deepFreeze(makeCtx());
  const valid = validateMobileSalesSession(deepFreeze(makeSession()), ctx);
  assert.equal(valid.ok, true);

  const missingReadiness = validateMobileSalesSession(makeSession({ readinessRef: null }), ctx);
  assert.equal(missingReadiness.ok, false);
  if (!missingReadiness.ok) {
    assert.ok(missingReadiness.findings.some((f) => f.code === VanMobileSalesErrorCode.MissingReadinessEvidence));
  }

  const blockedReadiness = validateMobileSalesSession(
    makeSession({
      readinessRef: { ...makeSession().readinessRef!, status: 'BLOCKED' },
    }),
    ctx,
  );
  assert.equal(blockedReadiness.ok, false);
  if (!blockedReadiness.ok) {
    assert.ok(blockedReadiness.findings.some((f) => f.code === VanMobileSalesErrorCode.ReadinessNotReady));
  }

  const closedNoEnd = validateMobileSalesSession(
    makeSession({ status: 'CLOSED', endedAtUtc: null }),
    ctx,
  );
  assert.equal(closedNoEnd.ok, false);
  if (!closedNoEnd.ok) {
    assert.ok(closedNoEnd.findings.some((f) => f.code === VanMobileSalesErrorCode.InvalidChronology));
  }

  const crossTenantRoute = validateMobileSalesSession(
    makeSession(),
    makeCtx({ route: makeRoute({ tenantId: TENANT_B }) }),
  );
  assert.equal(crossTenantRoute.ok, false);
  if (!crossTenantRoute.ok) {
    assert.ok(crossTenantRoute.findings.some((f) => f.code === VanMobileSalesErrorCode.CrossTenantReference));
  }

  const pauseNoReason = validateSessionTransition(
    {
      contractVersion: VAN_MOBILE_SALES_CONTRACT_VERSION,
      operationId: asMobileSalesOperationId('op-tr-1'),
      idempotencyKey: 'idem-tr-1',
      requestDigestSha256: SHA_A,
      tenantId: TENANT_A,
      targetEntityId: SESSION_ID,
      expectedVersion: 2,
      targetStatus: 'PAUSED',
      reason: null,
      requestedByActorId: SALESMAN_ACTOR,
      requestedByActorKind: ActorKind.HumanUser,
      requestedByActorCategory: 'salesman',
      requestedAtUtc: AS_OF_UTC,
    },
    makeSession({ status: 'ACTIVE', version: 2 }),
    ctx,
  );
  assert.equal(pauseNoReason.ok, false);
  if (!pauseNoReason.ok) {
    assert.ok(pauseNoReason.findings.some((f) => f.code === VanMobileSalesErrorCode.InvalidTransition));
  }

  const terminalSession = validateSessionTransition(
    {
      contractVersion: VAN_MOBILE_SALES_CONTRACT_VERSION,
      operationId: asMobileSalesOperationId('op-tr-2'),
      idempotencyKey: 'idem-tr-2',
      requestDigestSha256: SHA_A,
      tenantId: TENANT_A,
      targetEntityId: SESSION_ID,
      expectedVersion: 3,
      targetStatus: 'ACTIVE',
      reason: null,
      requestedByActorId: SALESMAN_ACTOR,
      requestedByActorKind: ActorKind.HumanUser,
      requestedByActorCategory: 'salesman',
      requestedAtUtc: AS_OF_UTC,
    },
    makeSession({ status: 'CLOSED', endedAtUtc: AS_OF_UTC, version: 3 }),
    ctx,
  );
  assert.equal(terminalSession.ok, false);
  if (!terminalSession.ok) {
    assert.ok(terminalSession.findings.some((f) => f.code === VanMobileSalesErrorCode.TerminalStateLocked));
  }
});

// ---------------------------------------------------------------------------
// 3. Customer Sales Interaction
// ---------------------------------------------------------------------------

test('interaction validation enforces P5 customer, P9.05 visit, session match, and eligibility', () => {
  const ctx = deepFreeze(makeCtx());
  const valid = validateCustomerSalesInteraction(deepFreeze(makeInteraction()), ctx);
  assert.equal(valid.ok, true);

  const custMismatch = validateCustomerSalesInteraction(
    makeInteraction({ customerId: asCustomerId('cust-wrong-99') }),
    ctx,
  );
  assert.equal(custMismatch.ok, false);
  if (!custMismatch.ok) {
    assert.ok(custMismatch.findings.some((f) => f.code === VanMobileSalesErrorCode.CustomerMismatch));
  }

  const unverified = validateCustomerSalesInteraction(
    makeInteraction({ customerVerificationState: 'unverified' }),
    ctx,
  );
  assert.equal(unverified.ok, false);
  if (!unverified.ok) {
    assert.ok(
      unverified.findings.some((f) => f.code === VanMobileSalesErrorCode.CustomerIdentityUnverified),
    );
  }

  const ineligible = validateCustomerSalesInteraction(
    makeInteraction({
      eligibilityRef: { ...makeInteraction().eligibilityRef!, status: 'hold' },
      outcome: 'ORDER_INTENT_CAPTURED',
    }),
    ctx,
  );
  assert.equal(ineligible.ok, false);
  if (!ineligible.ok) {
    assert.ok(ineligible.findings.some((f) => f.code === VanMobileSalesErrorCode.CustomerIneligible));
  }

  const visitMismatch = validateCustomerSalesInteraction(
    makeInteraction({ visitId: asCustomerVisitId('visit-other-99') }),
    ctx,
  );
  assert.equal(visitMismatch.ok, false);
  if (!visitMismatch.ok) {
    assert.ok(visitMismatch.findings.some((f) => f.code === VanMobileSalesErrorCode.InvalidVisitReference));
  }

  const aiTransition = validateInteractionTransition(
    {
      contractVersion: VAN_MOBILE_SALES_CONTRACT_VERSION,
      operationId: asMobileSalesOperationId('op-it-1'),
      idempotencyKey: 'idem-it-1',
      requestDigestSha256: SHA_A,
      tenantId: TENANT_A,
      targetEntityId: INTERACTION_ID,
      expectedVersion: 1,
      targetStatus: 'COMPLETED',
      reason: null,
      requestedByActorId: SALESMAN_ACTOR,
      requestedByActorKind:
        ActorKind.AiAgent as unknown as Exclude<ActorKind, ActorKind.AiAgent>,
      requestedByActorCategory: 'salesman',
      requestedAtUtc: AS_OF_UTC,
    },
    makeInteraction(),
    ctx,
  );
  assert.equal(aiTransition.ok, false);
  if (!aiTransition.ok) {
    assert.ok(aiTransition.findings.some((f) => f.code === VanMobileSalesErrorCode.AiActorForbidden));
  }
});

// ---------------------------------------------------------------------------
// 4. Order Intent, Cart, Pricing, Scheme & Credit References
// ---------------------------------------------------------------------------

test('order intent validates products, units, quantities, duplicate lines, and P6 pricing/scheme/credit refs', () => {
  const ctx = deepFreeze(makeCtx());
  const valid = validateMobileSalesOrderIntent(deepFreeze(makeOrderIntent()), ctx);
  assert.equal(valid.ok, true);

  const badProduct = validateMobileSalesOrderIntent(
    makeOrderIntent({ lines: [makeCartLine({ productId: asProductId('prod-unknown') })] }),
    ctx,
  );
  assert.equal(badProduct.ok, false);
  if (!badProduct.ok) {
    assert.ok(badProduct.findings.some((f) => f.code === VanMobileSalesErrorCode.InvalidProduct));
  }

  const badUnitDim = validateMobileSalesOrderIntent(
    makeOrderIntent({
      lines: [makeCartLine({ unitDimension: UnitDimension.Mass, capacityDimension: 'cargo_volume' })],
    }),
    ctx,
  );
  assert.equal(badUnitDim.ok, false);
  if (!badUnitDim.ok) {
    assert.ok(badUnitDim.findings.some((f) => f.code === VanMobileSalesErrorCode.InvalidUnitDimension));
  }

  const floatQty = validateMobileSalesOrderIntent(
    makeOrderIntent({
      lines: [makeCartLine({ quantity: 2.5 as unknown as MobileSalesCartLine['quantity'] })],
    }),
    ctx,
  );
  assert.equal(floatQty.ok, false);
  if (!floatQty.ok) {
    assert.ok(floatQty.findings.some((f) => f.code === VanMobileSalesErrorCode.InvalidQuantity));
  }

  const dupLines = validateMobileSalesOrderIntent(
    makeOrderIntent({
      lines: [
        makeCartLine({ cartLineId: asMobileSalesCartLineId('line-01') }),
        makeCartLine({ cartLineId: asMobileSalesCartLineId('line-02') }),
      ],
    }),
    ctx,
  );
  assert.equal(dupLines.ok, false);
  if (!dupLines.ok) {
    assert.ok(dupLines.findings.some((f) => f.code === VanMobileSalesErrorCode.DuplicateCartLine));
  }

  const missingPrice = validateMobileSalesOrderIntent(
    makeOrderIntent({ lines: [makeCartLine({ pricingRef: null })] }),
    ctx,
  );
  assert.equal(missingPrice.ok, false);
  if (!missingPrice.ok) {
    assert.ok(missingPrice.findings.some((f) => f.code === VanMobileSalesErrorCode.MissingPricingReference));
  }

  const expiredPrice = validateMobileSalesOrderIntent(
    makeOrderIntent({
      lines: [
        makeCartLine({
          pricingRef: makePricingRef({ validUntilUtc: '2026-12-27T09:59:00Z' }),
        }),
      ],
    }),
    ctx,
  );
  assert.equal(expiredPrice.ok, false);
  if (!expiredPrice.ok) {
    assert.ok(expiredPrice.findings.some((f) => f.code === VanMobileSalesErrorCode.ExpiredQuotation));
  }

  const stalePrice = validateMobileSalesOrderIntent(
    makeOrderIntent({
      lines: [
        makeCartLine({
          pricingRef: makePricingRef({ capturedAtUtc: '2026-12-27T08:00:00Z' }),
        }),
      ],
    }),
    ctx,
  );
  assert.equal(stalePrice.ok, false);
  if (!stalePrice.ok) {
    assert.ok(stalePrice.findings.some((f) => f.code === VanMobileSalesErrorCode.StaleQuotation));
  }

  const mismatchedPrice = validateMobileSalesOrderIntent(
    makeOrderIntent({
      lines: [
        makeCartLine({
          pricingRef: makePricingRef({ productId: PROD_2 }),
        }),
      ],
    }),
    ctx,
  );
  assert.equal(mismatchedPrice.ok, false);
  if (!mismatchedPrice.ok) {
    assert.ok(mismatchedPrice.findings.some((f) => f.code === VanMobileSalesErrorCode.PricingMismatch));
  }

  const badScheme = validateMobileSalesOrderIntent(
    makeOrderIntent({
      lines: [
        makeCartLine({
          schemeRefs: [
            makeSchemeRef({
              schemeRuleId: null,
              schemeApplicationId: null,
              discountSnapshotId: null,
              eligibilityStatus: 'pending_policy',
            }),
          ],
        }),
      ],
    }),
    ctx,
  );
  assert.equal(badScheme.ok, false);
  if (!badScheme.ok) {
    assert.ok(badScheme.findings.some((f) => f.code === VanMobileSalesErrorCode.InvalidSchemeReference));
  }

  const blockedCredit = validateMobileSalesOrderIntent(
    makeOrderIntent({
      creditRef: makeCreditRef({ decisionOutcome: 'REJECTED_LIMIT_EXCEEDED' }),
    }),
    ctx,
  );
  assert.equal(blockedCredit.ok, false);
  if (!blockedCredit.ok) {
    assert.ok(blockedCredit.findings.some((f) => f.code === VanMobileSalesErrorCode.CreditBlocked));
  }

  const simCreditDenied = validateMobileSalesOrderIntent(
    makeOrderIntent(),
    makeCtx({ allowSimulationCredit: false }),
  );
  assert.equal(simCreditDenied.ok, false);
  if (!simCreditDenied.ok) {
    assert.ok(simCreditDenied.findings.some((f) => f.code === VanMobileSalesErrorCode.CreditBlocked));
  }

  // Explicit proof order intent cannot become an authoritative P6 order or post records
  const forgedOrder = validateMobileSalesOrderIntent(
    makeOrderIntent({
      linkedP6SalesOrderId: asSalesOrderId('so-forged-01'),
      isAuthoritativeP6Order: true as unknown as false,
      authoritativeOrderCreated: true as unknown as false,
      pricingAuthorized: true as unknown as false,
      discountAuthorized: true as unknown as false,
      creditAuthorized: true as unknown as false,
      stockAllocatedOrReserved: true as unknown as false,
      paymentOrFinancialPosted: true as unknown as false,
      enablesWarehousePosting: true as unknown as false,
    }),
    ctx,
  );
  assert.equal(forgedOrder.ok, false);
  if (!forgedOrder.ok) {
    const codes = new Set(forgedOrder.findings.map((f) => f.code));
    assert.ok(codes.has(VanMobileSalesErrorCode.OrderAuthorityForbidden));
    assert.ok(codes.has(VanMobileSalesErrorCode.CommercialAuthorityForbidden));
    assert.ok(codes.has(VanMobileSalesErrorCode.StockAuthorityForbidden));
    assert.ok(codes.has(VanMobileSalesErrorCode.FinancialPostingForbidden));
  }

  const submitInvalid = validateOrderIntentTransition(
    {
      contractVersion: VAN_MOBILE_SALES_CONTRACT_VERSION,
      operationId: asMobileSalesOperationId('op-oi-1'),
      idempotencyKey: 'idem-oi-1',
      requestDigestSha256: SHA_A,
      tenantId: TENANT_A,
      targetEntityId: INTENT_ID,
      expectedVersion: 1,
      targetStatus: 'SUBMITTED_FOR_P6_REVIEW',
      reason: null,
      requestedByActorId: SALESMAN_ACTOR,
      requestedByActorKind: ActorKind.HumanUser,
      requestedByActorCategory: 'salesman',
      requestedAtUtc: AS_OF_UTC,
    },
    makeOrderIntent({ lines: [makeCartLine({ pricingRef: null })] }),
    ctx,
  );
  assert.equal(submitInvalid.ok, false);
});

// ---------------------------------------------------------------------------
// 5. Offline Proposals, Dependencies, Idempotency & Hostile Inputs
// ---------------------------------------------------------------------------

test('offline proposals enforce dependencies, idempotency, untrusted flags, and hostile input defense', () => {
  const ctx = deepFreeze(makeCtx());
  const validOp = validateOfflineMobileSalesOperation(deepFreeze(makeOfflineOp()), ctx);
  assert.equal(validOp.ok, true);

  const missingDep = validateOfflineMobileSalesOperation(
    makeOfflineOp({ dependsOnOperationIds: [asMobileSalesOperationId('ms-op-missing')] }),
    ctx,
  );
  assert.equal(missingDep.ok, false);
  if (!missingDep.ok) {
    assert.ok(
      missingDep.findings.some((f) => f.code === VanMobileSalesErrorCode.OfflineDependencyViolation),
    );
  }

  const selfDep = validateOfflineMobileSalesOperation(
    makeOfflineOp({ dependsOnOperationIds: [asMobileSalesOperationId('ms-op-02')] }),
    ctx,
  );
  assert.equal(selfDep.ok, false);
  if (!selfDep.ok) {
    assert.ok(
      selfDep.findings.some((f) => f.code === VanMobileSalesErrorCode.OfflineDependencyViolation),
    );
  }

  const futureOp = validateOfflineMobileSalesOperation(
    makeOfflineOp({ localTimestampUtc: '2026-12-27T10:15:00Z' }),
    ctx,
  );
  assert.equal(futureOp.ok, false);
  if (!futureOp.ok) {
    assert.ok(futureOp.findings.some((f) => f.code === VanMobileSalesErrorCode.InvalidChronology));
  }

  const forgedTrusted = validateOfflineMobileSalesOperation(
    makeOfflineOp({
      serverRevalidationRequired: false as unknown as true,
      untrustedProposal: false as unknown as true,
      authorizesOrder: true as unknown as false,
    }),
    ctx,
  );
  assert.equal(forgedTrusted.ok, false);
  if (!forgedTrusted.ok) {
    assert.ok(
      forgedTrusted.findings.some((f) => f.code === VanMobileSalesErrorCode.NonClaimBoundaryViolation),
    );
    assert.ok(
      forgedTrusted.findings.some((f) => f.code === VanMobileSalesErrorCode.OrderAuthorityForbidden),
    );
  }

  const priorRecord = {
    tenantId: TENANT_A,
    operationId: asMobileSalesOperationId('ms-op-02'),
    idempotencyKey: 'idem-ms-02',
    requestDigestSha256: SHA_A,
  };
  assert.equal(evaluateMobileSalesIdempotency(priorRecord, [priorRecord]).kind, 'replay_match');
  const conflict = evaluateMobileSalesIdempotency(
    { ...priorRecord, requestDigestSha256: SHA_B },
    [priorRecord],
  );
  assert.equal(conflict.kind, 'conflict');
  if (conflict.kind === 'conflict') {
    assert.equal(conflict.finding.code, VanMobileSalesErrorCode.IdempotencyPayloadConflict);
  }

  for (const bypassKey of [
    'createOrder',
    'authorizePricing',
    'authorizeDiscount',
    'authorizeCredit',
    'reserveStock',
    'postPayment',
    'enableWarehousePosting',
  ]) {
    const evil = { ...makeOrderIntent(), [bypassKey]: true };
    const res = validateMobileSalesOrderIntent(evil, ctx);
    assert.equal(res.ok, false);
    if (!res.ok) {
      assert.ok(res.findings.some((f) => f.code === VanMobileSalesErrorCode.ClientAuthClaimForbidden));
    }
  }

  const protoPayload = JSON.parse('{"__proto__":{"polluted":true}}') as unknown;
  const protoRes = validateMobileSalesOrderIntent(protoPayload, ctx);
  assert.equal(protoRes.ok, false);

  const accessorObj: Record<string, unknown> = { ...makeOrderIntent() };
  Object.defineProperty(accessorObj, 'status', {
    enumerable: true,
    get() {
      throw new Error('accessor trap must not run');
    },
  });
  const accRes = validateMobileSalesOrderIntent(accessorObj, ctx);
  assert.equal(accRes.ok, false);

  const unavail = assertMobileSalesAuthorityAvailable(
    'p6PricingAuthority',
    makeCtx({ authorities: { p6PricingAuthority: 'unavailable' } }),
  );
  assert.equal(unavail.ok, false);
});

// ---------------------------------------------------------------------------
// 6. Static Purity & Barrel Isolation
// ---------------------------------------------------------------------------

function stripComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
}

test('P9.09 modules remain pure and are NOT re-exported from src/shared/index.ts', () => {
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
    'src/shared/vanMobileSalesContracts.ts',
    'src/shared/vanMobileSalesValidators.ts',
  ]) {
    const raw = fs.readFileSync(path.resolve(rel), 'utf8');
    const code = stripComments(raw);
    for (const pat of forbidden) {
      assert.equal(pat.test(code), false, `Forbidden pattern ${pat} found in ${rel}`);
    }
  }
  const barrel = fs.readFileSync(path.resolve('src/shared/index.ts'), 'utf8');
  assert.equal(barrel.includes('vanMobileSales'), false);
});
