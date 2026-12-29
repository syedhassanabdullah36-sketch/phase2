/**
 * P9.02 — Adversarial Contract, Validator & Lifecycle Test Suite for Van Sales.
 *
 * Exercises pure, deterministic, DB-agnostic validators in
 * `src/shared/vanSalesValidators.ts` over `src/shared/vanSalesContracts.ts`.
 * No DB, network, auth provider, or posting side effects.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';

import { asBatchId } from '../src/shared/batchInventory.ts';
import { asProductId } from '../src/shared/catalogue.ts';
import { asUnitId } from '../src/shared/catalogueTaxonomy.ts';
import { AiAuthorityLevel, DomainId } from '../src/shared/constants.ts';
import { SUPPORTED_COST_CURRENCY } from '../src/shared/costEvidenceContracts.ts';
import {
  asVehicleRefId,
  type ResponsibleCustodian,
  type VehicleCustodyReference,
} from '../src/shared/custodyContracts.ts';
import {
  asCollectionDeclarationId,
  asDeliveryOfflineOpId,
  asDeliveryRouteId,
  asDeliveryTripId,
  asDeliveryTripStopId,
  asExpectedCollectionId,
  asPodRecordId,
  asPodVerificationId,
  DELIVERY_LOCK_SUB_TIER,
} from '../src/shared/deliveryContracts.ts';
import { MAX_INVENTORY_SCALED_QUANTITY } from '../src/shared/inventory.ts';
import type { PaisaAmount } from '../src/shared/money.ts';
import type { OutletId } from '../src/shared/outletIdentityContracts.ts';
import type { CustomerId, PartyId } from '../src/shared/partyIdentityContracts.ts';
import type { ScaledQuantity } from '../src/shared/quantity.ts';
import type { SalesOrderId } from '../src/shared/salesOrderContracts.ts';
import { ActorKind, type ActorId, type TenantId } from '../src/shared/security.ts';
import { asCustodianRefId, asDispatchManifestId } from '../src/shared/transferContracts.ts';
import { asCapacitySpecId, type VehicleCapacitySpec } from '../src/shared/vanLoadPlanningContracts.ts';
import {
  asCustomerVisitId,
  asRouteStopTemplateId,
  asRouteVersionId,
  asSalesTerritoryId,
  asVanCashReconciliationId,
  asVanCrewAssignmentId,
  asVanDeliveryLinkId,
  asVanExpenseId,
  asVanLoadLineId,
  asVanLoadOrderId,
  asVanReturnRequestId,
  asVanSaleLineId,
  asVanSaleRequestId,
  asVanStockCountLineId,
  asVanStockReconciliationId,
  asVanStockSnapshotId,
  asVanTripId,
  asVanTripSettlementId,
  asVehicleReadinessCheckId,
  VAN_SALES_CONTRACT_VERSION,
  VAN_SALES_LOCK_SUB_TIER_PROPOSED,
  VAN_SALES_NON_CLAIMS,
  VAN_SALES_PRESERVED_DELIVERY_LOCK_SUB_TIER,
  VanSalesErrorCode,
  type CustomerVisit,
  type SalesTerritory,
  type VanCashReconciliation,
  type VanCollectionEvidence,
  type VanCrewAssignment,
  type VanDeliveryLink,
  type VanExpenseClaim,
  type VanLoadOrder,
  type VanReturnRequest,
  type VanRouteTemplate,
  type VanSaleRequest,
  type VanSalesAnalyticsSnapshotRef,
  type VanStockReconciliation,
  type VanStockSnapshot,
  type VanTrip,
  type VanTripSettlement,
  type VanVehicleProfile,
  type VehicleReadinessCheck,
} from '../src/shared/vanSalesContracts.ts';
import {
  adaptP814VarianceToP9,
  assertAdapterAvailable,
  isValidIsoDateOnly,
  isValidIsoUtcTimestamp,
  validateCustomerVisit,
  validateNoConflictingActiveTrips,
  validateNoConflictingVehicleAssignments,
  validateSalesTerritory,
  validateVanCashReconciliation,
  validateVanCollectionEvidence,
  validateVanCrewAssignment,
  validateVanDeliveryLink,
  validateVanExpenseClaim,
  validateVanLoadOrder,
  validateVanReturnRequest,
  validateVanRouteTemplate,
  validateVanSaleRequest,
  validateVanSalesAnalyticsSnapshotRef,
  validateVanSalesTransition,
  validateVanStockReconciliation,
  validateVanStockSnapshot,
  validateVanTrip,
  validateVanTripSettlement,
  validateVanVehicleProfile,
  validateVehicleReadinessCheck,
  type VanSalesValidationContext,
} from '../src/shared/vanSalesValidators.ts';
import { asWarehouseId } from '../src/shared/warehouse.ts';
import type { HandoverRefId } from '../src/shared/warehousePackingDispatchContracts.ts';

// Local test-only branded fixture helpers (no authority semantics).
const asTenantId = (v: string): TenantId => v as TenantId;
const asActorId = (v: string): ActorId => v as ActorId;
const asPartyId = (v: string): PartyId => v as PartyId;
const asCustomerId = (v: string): CustomerId => v as CustomerId;
const asOutletId = (v: string): OutletId => v as OutletId;
const asSalesOrderId = (v: string): SalesOrderId => v as SalesOrderId;
const asHandoverRefId = (v: string): HandoverRefId => v as HandoverRefId;

// ---------------------------------------------------------------------------
// Test Fixtures
// ---------------------------------------------------------------------------

const T1 = asTenantId('tenant-lahore-01');
const T2 = asTenantId('tenant-karachi-02');
const WH1 = asWarehouseId('wh-main-01');
const VEH1 = asVehicleRefId('veh-001');
const VEH2 = asVehicleRefId('veh-002');
const PROD1 = asProductId('prod-oil-1l');
const UNIT1 = asUnitId('unit-ctn');
const BATCH1 = asBatchId('batch-2026-a');
const PARTY1 = asPartyId('party-al-madina');
const CUST1 = asCustomerId('cust-al-madina');
const OUTLET1 = asOutletId('outlet-gulberg-1');
const ACTOR_DISPATCH = asActorId('actor-dispatch-1');
const ACTOR_SUPERVISOR = asActorId('actor-supervisor-1');
const ACTOR_DRIVER = asActorId('actor-driver-1');
const ACTOR_SALESMAN = asActorId('actor-salesman-1');
const ACTOR_SALESMAN_2 = asActorId('actor-salesman-2');
const ACTOR_CHECKER = asActorId('actor-checker-1');
const ACTOR_CASHIER = asActorId('actor-cashier-1');
const ACTOR_INSPECTOR = asActorId('actor-inspector-1');
const SHA_A = 'a'.repeat(64);
const SHA_B = 'b'.repeat(64);

const ctx: VanSalesValidationContext = {
  expectedTenantId: T1,
  currentAsOfDateIso: '2026-06-15',
  currentAsOfUtc: '2026-06-15T08:00:00Z',
};

const qty = (v: bigint): ScaledQuantity => v as ScaledQuantity;
const paisa = (v: bigint): PaisaAmount => v as PaisaAmount;

const baseVehicleRef: VehicleCustodyReference = {
  tenantId: T1,
  vehicleRefId: VEH1,
  vehicleCode: 'LEB-4012',
};

const baseCustodian: ResponsibleCustodian = {
  kind: 'human_actor',
  tenantId: T1,
  custodianRefId: asCustodianRefId('custref-1'),
  actorId: ACTOR_DRIVER,
  displayName: 'Tariq Mahmood',
};

function makeAssignment(overrides: Partial<VanCrewAssignment> = {}): VanCrewAssignment {
  return {
    contractVersion: VAN_SALES_CONTRACT_VERSION,
    assignmentId: asVanCrewAssignmentId('asgn-1'),
    linkedDriverAssignmentRefId: null,
    tenantId: T1,
    vehicleRefId: VEH1,
    vanTripId: asVanTripId('trip-1'),
    crewRole: 'driver',
    isPrimaryCustodian: true,
    actorId: ACTOR_DRIVER,
    actorKind: ActorKind.HumanUser,
    custodianRef: baseCustodian,
    externalHrRef: null,
    validFromUtc: '2026-06-15T06:00:00Z',
    validUntilUtc: '2026-06-15T18:00:00Z',
    status: 'active',
    assignedByActorId: ACTOR_DISPATCH,
    approvedByActorId: ACTOR_SUPERVISOR,
    supersedesAssignmentId: null,
    version: 1,
    hasCanonicalP5EmployeeId: false,
    isLiveHrVerified: false,
    ...overrides,
  };
}

function makeTrip(overrides: Partial<VanTrip> = {}): VanTrip {
  return {
    contractVersion: VAN_SALES_CONTRACT_VERSION,
    vanTripId: asVanTripId('trip-1'),
    tenantId: T1,
    warehouseId: WH1,
    vehicleRefId: VEH1,
    routeVersionId: asRouteVersionId('route-v1'),
    primaryAssignmentId: asVanCrewAssignmentId('asgn-1'),
    linkedDeliveryTripId: asDeliveryTripId('dtrip-1'),
    plannedDateIso: '2026-06-15',
    windowStartUtc: '2026-06-15T07:00:00Z',
    windowEndUtc: '2026-06-15T17:00:00Z',
    status: 'dispatched',
    version: 3,
    readinessCheckPassed: true,
    openingStockVerified: true,
    closingStockVerified: false,
    settlementClosed: false,
    createdByActorId: ACTOR_DISPATCH,
    closedByActorId: null,
    dispatchedAtUtc: '2026-06-15T07:30:00Z',
    closedAtUtc: null,
    stockStatusImplied: false,
    ...overrides,
  };
}

function makeLoadOrder(overrides: Partial<VanLoadOrder> = {}): VanLoadOrder {
  return {
    contractVersion: VAN_SALES_CONTRACT_VERSION,
    loadOrderId: asVanLoadOrderId('load-1'),
    operationId: 'op-load-001',
    tenantId: T1,
    vanTripId: asVanTripId('trip-1'),
    warehouseId: WH1,
    vanLoadPlanId: null,
    manifestId: asDispatchManifestId('man-1'),
    handoverRefId: asHandoverRefId('hov-1'),
    packStagingId: null,
    packageId: null,
    handlingUnitId: null,
    reservationId: null,
    status: 'handed_over',
    issuerActorId: ACTOR_CHECKER,
    receiverActorId: ACTOR_DRIVER,
    lines: [
      {
        loadLineId: asVanLoadLineId('ll-1'),
        tenantId: T1,
        productId: PROD1,
        unitId: UNIT1,
        batchId: BATCH1,
        expiryDateIso: '2026-12-31',
        requestedQty: qty(10_000n),
        loadedQty: qty(10_000n),
        ledgerMovementRefId: null,
      },
    ],
    version: 2,
    handedOverAtUtc: '2026-06-15T07:15:00Z',
    impliesStockIssued: false,
    enablesWarehousePosting: false,
    ...overrides,
  };
}

function makeSaleRequest(overrides: Partial<VanSaleRequest> = {}): VanSaleRequest {
  return {
    contractVersion: VAN_SALES_CONTRACT_VERSION,
    vanSaleRequestId: asVanSaleRequestId('sale-1'),
    operationId: 'op-sale-001',
    offlineOperationId: null,
    tenantId: T1,
    vanTripId: asVanTripId('trip-1'),
    customerVisitId: asCustomerVisitId('visit-1'),
    partyId: PARTY1,
    customerId: CUST1,
    outletId: OUTLET1,
    saleMode: 'cash',
    currency: SUPPORTED_COST_CURRENCY,
    requestedTotalPaisa: paisa(500_000n),
    salesmanActorId: ACTOR_SALESMAN,
    creditOverrideApproverActorId: null,
    linkedSalesOrderId: null,
    linkedInvoiceId: null,
    status: 'pending_p6_validation',
    lines: [
      {
        saleLineId: asVanSaleLineId('sl-1'),
        tenantId: T1,
        productId: PROD1,
        unitId: UNIT1,
        batchId: BATCH1,
        expiryDateIso: '2026-12-31',
        conditionBucket: 'sellable',
        quantity: qty(2_000n),
        quotedUnitPricePaisa: paisa(250_000n),
      },
    ],
    version: 1,
    isP6Validated: false,
    isInvoiceFinalized: false,
    partyOnHold: false,
    ...overrides,
  };
}

function makeCollection(overrides: Partial<VanCollectionEvidence> = {}): VanCollectionEvidence {
  return {
    contractVersion: VAN_SALES_CONTRACT_VERSION,
    operationId: 'op-coll-001',
    tenantId: T1,
    vanTripId: asVanTripId('trip-1'),
    customerVisitId: asCustomerVisitId('visit-1'),
    expectedCollectionId: asExpectedCollectionId('exp-1'),
    declarationId: asCollectionDeclarationId('decl-1'),
    settlementId: null,
    linkedSalesOrderId: asSalesOrderId('so-1'),
    linkedInvoiceId: null,
    paymentMethod: 'cash',
    currency: SUPPORTED_COST_CURRENCY,
    expectedAmountPaisa: paisa(500_000n),
    declaredAmountPaisa: paisa(500_000n),
    handedOverAmountPaisa: paisa(500_000n),
    verifiedAmountPaisa: paisa(500_000n),
    acceptedByP6AmountPaisa: null,
    postedAmountPaisa: null,
    collectorActorId: ACTOR_SALESMAN,
    verifierActorId: ACTOR_CASHIER,
    instrumentRef: null,
    evidenceRef: 'ev-slip-001',
    linkedPaymentReceiptRefId: null,
    status: 'verified',
    declaredAtUtc: '2026-06-15T11:00:00Z',
    isAuthoritativeReceipt: false,
    postsCustomerLedger: false,
    isClearedFunds: false,
    ...overrides,
  };
}

function makeReturn(overrides: Partial<VanReturnRequest> = {}): VanReturnRequest {
  return {
    contractVersion: VAN_SALES_CONTRACT_VERSION,
    returnRequestId: asVanReturnRequestId('ret-1'),
    operationId: 'op-ret-001',
    tenantId: T1,
    vanTripId: asVanTripId('trip-1'),
    customerVisitId: asCustomerVisitId('visit-1'),
    customerId: CUST1,
    outletId: OUTLET1,
    returnReason: 'Damaged outer carton on delivery',
    evidenceRef: 'ev-photo-ret-1',
    driverReturnDeclarationId: null,
    warehouseReturnHandoverId: null,
    p7ReturnSessionId: null,
    p6SalesReturnId: null,
    p6CreditNoteId: null,
    capturedByActorId: ACTOR_DRIVER,
    warehouseReceiverActorId: ACTOR_CHECKER,
    status: 'handed_over_to_p7_uninspected',
    lines: [
      {
        tenantId: T1,
        productId: PROD1,
        unitId: UNIT1,
        batchId: BATCH1,
        expiryDateIso: '2026-12-31',
        conditionBucket: 'customer_returned_uninspected',
        requestedQty: qty(1_000n),
      },
    ],
    version: 2,
    isWarehouseVerified: false,
    isCommercialReturn: false,
    makesStockPickable: false,
    ...overrides,
  };
}

function makeStockRecon(overrides: Partial<VanStockReconciliation> = {}): VanStockReconciliation {
  return {
    contractVersion: VAN_SALES_CONTRACT_VERSION,
    reconciliationId: asVanStockReconciliationId('srecon-1'),
    tenantId: T1,
    vanTripId: asVanTripId('trip-1'),
    runNumber: 1,
    status: 'balanced',
    classification: 'balanced_evidence',
    reviewerActorId: ACTOR_CHECKER,
    crewActorIds: [ACTOR_DRIVER, ACTOR_SALESMAN],
    openExceptionCount: 0,
    lines: [
      {
        tenantId: T1,
        productId: PROD1,
        unitId: UNIT1,
        batchId: BATCH1,
        conditionBucket: 'sellable',
        openingVerifiedQty: qty(0n),
        loadedHandedOverQty: qty(10_000n),
        supplementalLoadedQty: qty(0n),
        customerReturnsCollectedQty: qty(1_000n),
        deliveredConfirmedQty: qty(6_000n),
        closingPhysicalCountQty: qty(4_000n),
        warehouseReturnReceivedQty: qty(1_000n),
        expectedOnVanQty: qty(5_000n),
        accountedClosingQty: qty(5_000n),
        stockVarianceQty: qty(0n),
      },
    ],
    evaluatedAtUtc: '2026-06-15T18:00:00Z',
    derivesAuthoritativeStockBalances: false,
    ...overrides,
  };
}

function makeCashRecon(overrides: Partial<VanCashReconciliation> = {}): VanCashReconciliation {
  return {
    contractVersion: VAN_SALES_CONTRACT_VERSION,
    reconciliationId: asVanCashReconciliationId('crecon-1'),
    tenantId: T1,
    vanTripId: asVanTripId('trip-1'),
    runNumber: 1,
    currency: SUPPORTED_COST_CURRENCY,
    expectedCashVanSalesPaisa: paisa(500_000n),
    expectedCodDeliveriesPaisa: paisa(200_000n),
    expectedPriorInvoiceCashPaisa: paisa(100_000n),
    totalExpectedCashPaisa: paisa(800_000n),
    declaredCashPaisa: paisa(800_000n),
    verifiedCashPaisa: paisa(800_000n),
    approvedCashExpenseDeductionPaisa: paisa(0n),
    declarationVsCountVariancePaisa: paisa(0n),
    expectedVsDepositVariancePaisa: paisa(0n),
    nonCashDeclaredPaisa: paisa(150_000n),
    nonCashIsClearedFunds: false,
    postedAmountPaisa: null,
    status: 'balanced_pending_p6_posting',
    classification: 'balanced_pending_external_posting',
    cashierActorId: ACTOR_CASHIER,
    crewActorIds: [ACTOR_DRIVER, ACTOR_SALESMAN],
    evaluatedAtUtc: '2026-06-15T18:05:00Z',
    derivesAuthoritativeArBalances: false,
    ...overrides,
  };
}

function makeSettlement(overrides: Partial<VanTripSettlement> = {}): VanTripSettlement {
  return {
    contractVersion: VAN_SALES_CONTRACT_VERSION,
    settlementId: asVanTripSettlementId('set-1'),
    tenantId: T1,
    vanTripId: asVanTripId('trip-1'),
    stockReconciliationId: asVanStockReconciliationId('srecon-1'),
    cashReconciliationId: asVanCashReconciliationId('crecon-1'),
    linkedDriverSettlementId: null,
    checklist: {
      readinessVerified: true,
      openingStockVerified: true,
      closingStockVerified: true,
      returnHandoverVerified: true,
      stockReconciliationBalanced: true,
      cashReconciliationBalanced: true,
      openExceptionCount: 0,
      hasAmbiguousHandover: false,
    },
    status: 'closed_reconciled',
    preparedByActorId: ACTOR_DISPATCH,
    approvedByActorId: ACTOR_SUPERVISOR,
    crewActorIds: [ACTOR_DRIVER, ACTOR_SALESMAN],
    cashierActorId: ACTOR_CASHIER,
    hasUnresolvedVariances: false,
    varianceEscalationReason: null,
    closedAtUtc: '2026-06-15T18:30:00Z',
    version: 3,
    externalPostingsConfirmed: false,
    erasesUnresolvedVariance: false,
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// Test Suites
// ---------------------------------------------------------------------------

describe('P9.02 — Van Sales Contracts & Preserved Boundaries', () => {
  it('preserves P8 DELIVERY_LOCK_SUB_TIER = 5.75 and keeps 5.85 doc-only', () => {
    assert.equal(VAN_SALES_PRESERVED_DELIVERY_LOCK_SUB_TIER, '5.75');
    assert.equal(DELIVERY_LOCK_SUB_TIER, '5.75');
    assert.equal(VAN_SALES_LOCK_SUB_TIER_PROPOSED, '5.85');
    assert.equal(VAN_SALES_NON_CLAIMS.aiAuthorityLevel, AiAuthorityLevel.None);
    assert.equal(VAN_SALES_NON_CLAIMS.domainId, DomainId.CoreDistribution);
    assert.equal(VAN_SALES_NON_CLAIMS.hasCanonicalP5EmployeeId, false);
    assert.equal(VAN_SALES_NON_CLAIMS.enablesWarehousePosting, false);
    assert.equal(VAN_SALES_NON_CLAIMS.isPersisted, false);
  });

  it('validates strict calendar dates and UTC timestamps', () => {
    assert.equal(isValidIsoDateOnly('2024-02-29'), true);
    assert.equal(isValidIsoDateOnly('2026-02-29'), false);
    assert.equal(isValidIsoDateOnly('2026-13-01'), false);
    assert.equal(isValidIsoUtcTimestamp('2026-06-15T08:00:00Z'), true);
    assert.equal(isValidIsoUtcTimestamp('2026-06-15T08:00:00+05:00'), false);
    assert.equal(isValidIsoUtcTimestamp('2026-06-15T25:00:00Z'), false);
  });
});

describe('P9.02 — Vehicle, Crew Assignments & Conflict Rules', () => {
  it('accepts a valid vehicle profile and rejects forged live-registry flag', () => {
    const profile: VanVehicleProfile = {
      contractVersion: VAN_SALES_CONTRACT_VERSION,
      tenantId: T1,
      vehicleRef: baseVehicleRef,
      registrationNumber: 'LEB-4012',
      vehicleClass: 'shehzore_1t',
      homeWarehouseId: WH1,
      capacitySpec: {
        capacitySpecId: asCapacitySpecId('cap-1'),
        tenantId: T1,
        vehicleRefId: VEH1,
        limits: [],
        restrictions: [],
      } as unknown as VehicleCapacitySpec,
      status: 'active',
      activeReadinessCheckId: asVehicleReadinessCheckId('rd-1'),
      version: 1,
      isLiveVehicleRegistryBacked: false,
    };
    assert.equal(validateVanVehicleProfile(profile, ctx).ok, true);

    const forged = { ...profile, isLiveVehicleRegistryBacked: true };
    const res = validateVanVehicleProfile(forged, ctx);
    assert.equal(res.ok, false);
    assert.ok(res.findings.some((f) => f.code === VanSalesErrorCode.AuthorityBoundaryViolation));
  });

  it('rejects vehicle masquerading as responsible custodian and self-approval', () => {
    const vehicleAsCustodian = makeAssignment({
      custodianRef: {
        kind: 'vehicle',
        tenantId: T1,
        vehicleRefId: VEH1,
        vehicleCode: 'LEB-4012',
      } as unknown as ResponsibleCustodian,
    });
    const r1 = validateVanCrewAssignment(vehicleAsCustodian, ctx);
    assert.equal(r1.ok, false);
    assert.ok(r1.findings.some((f) => f.code === VanSalesErrorCode.VehicleAsCustodianForbidden));

    const selfApproved = makeAssignment({ approvedByActorId: ACTOR_DISPATCH });
    const r2 = validateVanCrewAssignment(selfApproved, ctx);
    assert.equal(r2.ok, false);
    assert.ok(r2.findings.some((f) => f.code === VanSalesErrorCode.SodViolation));

    const fakeEmployee = { ...makeAssignment(), hasCanonicalP5EmployeeId: true };
    const r3 = validateVanCrewAssignment(fakeEmployee, ctx);
    assert.equal(r3.ok, false);
    assert.ok(r3.findings.some((f) => f.code === VanSalesErrorCode.AuthorityBoundaryViolation));
  });

  it('detects duplicate, overlapping primary, multi-salesmen (P9-OD-02), and dual-vehicle driver conflicts', () => {
    const a1 = makeAssignment();
    const aDup = makeAssignment();
    const rDup = validateNoConflictingVehicleAssignments([a1, aDup], ctx);
    assert.equal(rDup.ok, false);
    assert.ok(rDup.findings.some((f) => f.code === VanSalesErrorCode.DuplicateIdentifier));

    const a2 = makeAssignment({
      assignmentId: asVanCrewAssignmentId('asgn-2'),
      actorId: ACTOR_SALESMAN,
    });
    const rOverlap = validateNoConflictingVehicleAssignments([a1, a2], ctx);
    assert.equal(rOverlap.ok, false);
    assert.ok(rOverlap.findings.some((f) => f.code === VanSalesErrorCode.AssignmentConflict));

    const s1 = makeAssignment({
      assignmentId: asVanCrewAssignmentId('asgn-s1'),
      crewRole: 'salesman',
      isPrimaryCustodian: false,
      actorId: ACTOR_SALESMAN,
    });
    const s2 = makeAssignment({
      assignmentId: asVanCrewAssignmentId('asgn-s2'),
      crewRole: 'salesman',
      isPrimaryCustodian: false,
      actorId: ACTOR_SALESMAN_2,
    });
    const rPolicy = validateNoConflictingVehicleAssignments([s1, s2], ctx);
    assert.equal(rPolicy.ok, false);
    assert.ok(rPolicy.findings.some((f) => f.code === VanSalesErrorCode.PolicyUnresolved));

    const rAllowed = validateNoConflictingVehicleAssignments([s1, s2], {
      ...ctx,
      policyFlags: { allowMultipleSalesmenPerVehicle: true },
    });
    assert.equal(rAllowed.ok, true);

    const d2 = makeAssignment({
      assignmentId: asVanCrewAssignmentId('asgn-d2'),
      vehicleRefId: VEH2,
      actorId: ACTOR_DRIVER,
    });
    const rDriver = validateNoConflictingVehicleAssignments([a1, d2], ctx);
    assert.equal(rDriver.ok, false);
    assert.ok(rDriver.findings.some((f) => f.code === VanSalesErrorCode.AssignmentConflict));
  });
});

describe('P9.02 — Territory, Route, Readiness & Active Trip Conflicts', () => {
  it('validates territory, route template uniqueness, and readiness expiration', () => {
    const territory: SalesTerritory = {
      contractVersion: VAN_SALES_CONTRACT_VERSION,
      territoryId: asSalesTerritoryId('terr-1'),
      tenantId: T1,
      territoryCode: 'LHR-EAST',
      labelEn: 'Lahore East',
      labelUr: 'لاہور مشرق',
      warehouseId: WH1,
      status: 'active',
      version: 1,
    };
    assert.equal(validateSalesTerritory(territory, ctx).ok, true);

    const route: VanRouteTemplate = {
      contractVersion: VAN_SALES_CONTRACT_VERSION,
      routeVersionId: asRouteVersionId('route-v1'),
      deliveryRouteId: asDeliveryRouteId('dr-1'),
      territoryId: asSalesTerritoryId('terr-1'),
      tenantId: T1,
      routeCode: 'R-01',
      versionNumber: 1,
      status: 'active',
      supersedesRouteVersionId: null,
      stops: [
        {
          stopTemplateId: asRouteStopTemplateId('st-1'),
          tenantId: T1,
          sequenceNumber: 1,
          partyId: PARTY1,
          customerId: CUST1,
          outletId: OUTLET1,
          visitPurposeHint: 'sale',
        },
        {
          stopTemplateId: asRouteStopTemplateId('st-2'),
          tenantId: T1,
          sequenceNumber: 1,
          partyId: PARTY1,
          customerId: CUST1,
          outletId: OUTLET1,
          visitPurposeHint: 'collection',
        },
      ],
    };
    const rRoute = validateVanRouteTemplate(route, ctx);
    assert.equal(rRoute.ok, false);
    assert.ok(rRoute.findings.some((f) => f.code === VanSalesErrorCode.DuplicateIdentifier));

    const expiredReadiness: VehicleReadinessCheck = {
      contractVersion: VAN_SALES_CONTRACT_VERSION,
      readinessCheckId: asVehicleReadinessCheckId('rd-1'),
      tenantId: T1,
      vehicleRefId: VEH1,
      inspectorActorId: ACTOR_INSPECTOR,
      inspectorActorKind: ActorKind.HumanUser,
      overrideApproverActorId: null,
      checklistVersion: 'v1',
      status: 'passed',
      odometerKmInt: 12000,
      evidenceRef: 'ev-rd-1',
      checkedAtUtc: '2026-06-14T06:00:00Z',
      expiresAtUtc: '2026-06-15T07:00:00Z',
    };
    const rReadiness = validateVehicleReadinessCheck(expiredReadiness, ctx);
    assert.equal(rReadiness.ok, false);
    assert.ok(rReadiness.findings.some((f) => f.code === VanSalesErrorCode.ReadinessBlocked));
  });

  it('blocks conflicting overlapping active trips and enforces P9-OD-03 same-day rule', () => {
    const t1 = makeTrip();
    assert.equal(validateVanTrip(t1, ctx).ok, true);

    const tOverlap = makeTrip({
      vanTripId: asVanTripId('trip-2'),
      windowStartUtc: '2026-06-15T10:00:00Z',
      windowEndUtc: '2026-06-15T19:00:00Z',
    });
    const r1 = validateNoConflictingActiveTrips([t1, tOverlap], ctx);
    assert.equal(r1.ok, false);
    assert.ok(r1.findings.some((f) => f.code === VanSalesErrorCode.ActiveTripConflict));

    const tSameDayNonOverlap = makeTrip({
      vanTripId: asVanTripId('trip-3'),
      windowStartUtc: '2026-06-15T17:30:00Z',
      windowEndUtc: '2026-06-15T22:00:00Z',
    });
    const r2 = validateNoConflictingActiveTrips([t1, tSameDayNonOverlap], ctx);
    assert.equal(r2.ok, false);
    assert.ok(r2.findings.some((f) => f.code === VanSalesErrorCode.PolicyUnresolved));

    const r3 = validateNoConflictingActiveTrips([t1, tSameDayNonOverlap], {
      ...ctx,
      policyFlags: { allowMultipleTripsPerVehiclePerDay: true },
    });
    assert.equal(r3.ok, true);
  });
});

describe('P9.02 — Lifecycle Transitions, AI Guard & Terminal Locks', () => {
  it('permits valid transitions and blocks invalid transitions, terminal edits, AI actors, and version skips', () => {
    const ok = validateVanSalesTransition({
      domain: 'trip',
      fromStatus: 'stock_verified',
      toStatus: 'dispatched',
      actorId: ACTOR_DISPATCH,
      actorKind: ActorKind.HumanUser,
      currentVersion: 2,
      nextVersion: 3,
    });
    assert.equal(ok.ok, true);

    const skip = validateVanSalesTransition({
      domain: 'trip',
      fromStatus: 'draft',
      toStatus: 'dispatched',
      actorId: ACTOR_DISPATCH,
      actorKind: ActorKind.HumanUser,
      currentVersion: 1,
      nextVersion: 2,
    });
    assert.equal(skip.ok, false);
    assert.ok(skip.findings.some((f) => f.code === VanSalesErrorCode.InvalidTransition));

    const terminal = validateVanSalesTransition({
      domain: 'trip',
      fromStatus: 'settled_closed',
      toStatus: 'in_progress',
      actorId: ACTOR_SUPERVISOR,
      actorKind: ActorKind.HumanUser,
      currentVersion: 9,
      nextVersion: 10,
    });
    assert.equal(terminal.ok, false);
    assert.ok(terminal.findings.some((f) => f.code === VanSalesErrorCode.TerminalStateLocked));

    const aiActor = validateVanSalesTransition({
      domain: 'load_order',
      fromStatus: 'counting',
      toStatus: 'handed_over',
      actorId: asActorId('ai-bot-1'),
      actorKind: ActorKind.AiAgent,
      priorActorId: ACTOR_CHECKER,
      requiresSod: true,
      currentVersion: 1,
      nextVersion: 2,
    });
    assert.equal(aiActor.ok, false);
    assert.ok(aiActor.findings.some((f) => f.code === VanSalesErrorCode.AiActorForbidden));

    const sodFail = validateVanSalesTransition({
      domain: 'load_order',
      fromStatus: 'counting',
      toStatus: 'handed_over',
      actorId: ACTOR_CHECKER,
      actorKind: ActorKind.HumanUser,
      priorActorId: ACTOR_CHECKER,
      requiresSod: true,
      currentVersion: 1,
      nextVersion: 2,
    });
    assert.equal(sodFail.ok, false);
    assert.ok(sodFail.findings.some((f) => f.code === VanSalesErrorCode.SodViolation));
  });
});

describe('P9.02 — Loading, Stock Verification & Numeric Safety', () => {
  it('enforces issuer !== receiver SoD and preserves WAREHOUSE_POSTING_DISABLED', () => {
    assert.equal(validateVanLoadOrder(makeLoadOrder(), ctx).ok, true);

    const sameActor = makeLoadOrder({ receiverActorId: ACTOR_CHECKER });
    const r1 = validateVanLoadOrder(sameActor, ctx);
    assert.equal(r1.ok, false);
    assert.ok(r1.findings.some((f) => f.code === VanSalesErrorCode.SodViolation));

    const forgedPosting = { ...makeLoadOrder(), enablesWarehousePosting: true };
    const r2 = validateVanLoadOrder(forgedPosting, ctx);
    assert.equal(r2.ok, false);
    assert.ok(r2.findings.some((f) => f.code === VanSalesErrorCode.PostingFlagViolation));

    const policyBypass = validateVanLoadOrder(makeLoadOrder(), {
      ...ctx,
      policyFlags: { warehousePostingDisabled: false },
    });
    assert.equal(policyBypass.ok, false);
    assert.ok(policyBypass.findings.some((f) => f.code === VanSalesErrorCode.PostingFlagViolation));
  });

  it('rejects negative, float number, string, and overflow BigInt quantities', () => {
    const badQuantities: unknown[] = [
      -1n,
      1.5,
      1000,
      '1000',
      MAX_INVENTORY_SCALED_QUANTITY + 1n,
    ];
    for (const bad of badQuantities) {
      const order = makeLoadOrder({
        lines: [{ ...makeLoadOrder().lines[0], loadedQty: bad as ScaledQuantity }],
      });
      const res = validateVanLoadOrder(order, ctx);
      assert.equal(res.ok, false);
      assert.ok(res.findings.some((f) => f.code === VanSalesErrorCode.InvalidQuantity));
    }
  });

  it('rejects untraced stock delta and batch/expiry inconsistency', () => {
    const snap: VanStockSnapshot = {
      contractVersion: VAN_SALES_CONTRACT_VERSION,
      snapshotId: asVanStockSnapshotId('snap-1'),
      tenantId: T1,
      vanTripId: asVanTripId('trip-1'),
      snapshotPhase: 'opening',
      status: 'independently_verified',
      countedByActorId: ACTOR_DRIVER,
      verifierActorId: ACTOR_CHECKER,
      sourceFreshness: 'fresh',
      capturedAtUtc: '2026-06-15T07:25:00Z',
      lines: [
        {
          countLineId: asVanStockCountLineId('scl-1'),
          tenantId: T1,
          productId: PROD1,
          unitId: UNIT1,
          batchId: null,
          expiryDateIso: '2026-12-31',
          conditionBucket: 'sellable',
          expectedQty: qty(5_000n),
          countedQty: qty(5_000n),
          sourceRefs: [],
        },
      ],
      isAuthoritativeStockLedger: false,
    };
    const res = validateVanStockSnapshot(snap, ctx);
    assert.equal(res.ok, false);
    assert.ok(res.findings.some((f) => f.code === VanSalesErrorCode.BatchExpiryInvalid));
    assert.ok(res.findings.some((f) => f.code === VanSalesErrorCode.UntracedStockDelta));
  });
});

describe('P9.02 — Visits, Sales, Delivery, Collections, Returns & Expenses', () => {
  it('blocks sales exceeding sellable stock, expired/damaged stock, credit pending P9-OD-01, and invoice finalization', () => {
    const stockCtx: VanSalesValidationContext = {
      ...ctx,
      availableSellableStockByKey: new Map([[`${PROD1}|${UNIT1}|${BATCH1}`, qty(1_500n)]]),
    };
    const overStock = validateVanSaleRequest(makeSaleRequest(), stockCtx);
    assert.equal(overStock.ok, false);
    assert.ok(overStock.findings.some((f) => f.code === VanSalesErrorCode.StockExceeded));

    const expired = makeSaleRequest({
      lines: [{ ...makeSaleRequest().lines[0], expiryDateIso: '2026-06-01' }],
    });
    const rExpired = validateVanSaleRequest(expired, ctx);
    assert.equal(rExpired.ok, false);
    assert.ok(rExpired.findings.some((f) => f.code === VanSalesErrorCode.ExpiredOrNonSellableSaleBlocked));

    const damaged = makeSaleRequest({
      lines: [{ ...makeSaleRequest().lines[0], conditionBucket: 'damaged' }],
    });
    const rDamaged = validateVanSaleRequest(damaged, ctx);
    assert.equal(rDamaged.ok, false);
    assert.ok(rDamaged.findings.some((f) => f.code === VanSalesErrorCode.ExpiredOrNonSellableSaleBlocked));

    const credit = makeSaleRequest({ saleMode: 'credit' });
    const rCredit = validateVanSaleRequest(credit, ctx);
    assert.equal(rCredit.ok, false);
    assert.ok(rCredit.findings.some((f) => f.code === VanSalesErrorCode.PolicyUnresolved));

    const offlineBad = makeSaleRequest({
      status: 'offline_queued_unvalidated',
      offlineOperationId: asDeliveryOfflineOpId('off-1'),
      isP6Validated: true,
    });
    const rOffline = validateVanSaleRequest(offlineBad, {
      ...ctx,
      policyFlags: { allowOfflineSalesQueuing: true },
    });
    assert.equal(rOffline.ok, false);
    assert.ok(rOffline.findings.some((f) => f.code === VanSalesErrorCode.OfflineAuthorityViolation));

    const forgedInvoice = { ...makeSaleRequest(), isInvoiceFinalized: true };
    const rInvoice = validateVanSaleRequest(forgedInvoice, ctx);
    assert.equal(rInvoice.ok, false);
    assert.ok(rInvoice.findings.some((f) => f.code === VanSalesErrorCode.AuthorityBoundaryViolation));
  });

  it('rejects duplicate operationId, skipped visit without reason, and delivery qty mismatch', () => {
    const dupCtx: VanSalesValidationContext = {
      ...ctx,
      priorOperationIds: new Set(['op-sale-001']),
    };
    const rDup = validateVanSaleRequest(makeSaleRequest(), dupCtx);
    assert.equal(rDup.ok, false);
    assert.ok(rDup.findings.some((f) => f.code === VanSalesErrorCode.DuplicateOperationId));

    const badVisit: CustomerVisit = {
      contractVersion: VAN_SALES_CONTRACT_VERSION,
      customerVisitId: asCustomerVisitId('visit-1'),
      operationId: 'op-visit-1',
      tenantId: T1,
      vanTripId: asVanTripId('trip-1'),
      sequenceNumber: 1,
      partyId: PARTY1,
      customerId: CUST1,
      outletId: OUTLET1,
      isPlanned: true,
      status: 'skipped',
      arrivedAtUtc: null,
      departedAtUtc: null,
      locationEvidenceTag: 'unavailable',
      skipReasonCode: null,
      version: 2,
    };
    const rVisit = validateCustomerVisit(badVisit, ctx);
    assert.equal(rVisit.ok, false);
    assert.ok(rVisit.findings.some((f) => f.code === VanSalesErrorCode.MissingEvidence));

    const badDelivery: VanDeliveryLink = {
      contractVersion: VAN_SALES_CONTRACT_VERSION,
      deliveryLinkId: asVanDeliveryLinkId('dl-1'),
      operationId: 'op-dl-1',
      tenantId: T1,
      vanTripId: asVanTripId('trip-1'),
      customerVisitId: asCustomerVisitId('visit-1'),
      vanSaleRequestId: asVanSaleRequestId('sale-1'),
      deliveryTripId: asDeliveryTripId('dt-1'),
      deliveryTripStopId: asDeliveryTripStopId('dts-1'),
      deliveryAttemptId: null,
      podRecordId: asPodRecordId('pod-1'),
      podVerificationId: asPodVerificationId('podv-1'),
      expectedQty: qty(5_000n),
      deliveredQty: qty(3_000n),
      nonDeliveredQty: qty(1_000n),
      podCapturedByActorId: ACTOR_DRIVER,
      podVerifierActorId: ACTOR_CHECKER,
      status: 'verified_by_p8',
      stockStatusImplied: false,
      liveObjectStorageVerified: false,
    };
    const rDel = validateVanDeliveryLink(badDelivery, ctx);
    assert.equal(rDel.ok, false);
    assert.ok(rDel.findings.some((f) => f.code === VanSalesErrorCode.DeliveryQuantityMismatch));
  });

  it('keeps collection declarations non-authoritative, bans postedAmountPaisa and sensitive credentials', () => {
    assert.equal(validateVanCollectionEvidence(makeCollection(), ctx).ok, true);

    const posted = makeCollection({ postedAmountPaisa: paisa(500_000n) });
    const rPosted = validateVanCollectionEvidence(posted, ctx);
    assert.equal(rPosted.ok, false);
    assert.ok(rPosted.findings.some((f) => f.code === VanSalesErrorCode.CashReceiptAuthorityViolation));

    const forgedReceipt = { ...makeCollection(), isAuthoritativeReceipt: true };
    const rRec = validateVanCollectionEvidence(forgedReceipt, ctx);
    assert.equal(rRec.ok, false);
    assert.ok(rRec.findings.some((f) => f.code === VanSalesErrorCode.CashReceiptAuthorityViolation));

    const sensitiveKey = { ...makeCollection(), cardPin: '1234' };
    const rSens = validateVanCollectionEvidence(sensitiveKey, ctx);
    assert.equal(rSens.ok, false);
    assert.ok(rSens.findings.some((f) => f.code === VanSalesErrorCode.SensitiveCredentialForbidden));

    const sensitiveVal = makeCollection({ instrumentRef: 'PIN: 4321' });
    const rSensVal = validateVanCollectionEvidence(sensitiveVal, ctx);
    assert.equal(rSensVal.ok, false);
    assert.ok(rSensVal.findings.some((f) => f.code === VanSalesErrorCode.SensitiveCredentialForbidden));
  });

  it('blocks returns without evidence, sellable return bucket, or forged warehouse/commercial flags', () => {
    assert.equal(validateVanReturnRequest(makeReturn(), ctx).ok, true);

    const noEvidence = makeReturn({ evidenceRef: null });
    const r1 = validateVanReturnRequest(noEvidence, ctx);
    assert.equal(r1.ok, false);
    assert.ok(r1.findings.some((f) => f.code === VanSalesErrorCode.MissingEvidence));

    const sellableBucket = makeReturn({
      lines: [{ ...makeReturn().lines[0], conditionBucket: 'sellable' }],
    });
    const r2 = validateVanReturnRequest(sellableBucket, ctx);
    assert.equal(r2.ok, false);
    assert.ok(r2.findings.some((f) => f.code === VanSalesErrorCode.ConditionBucketViolation));

    const forgedFlags = {
      ...makeReturn(),
      isWarehouseVerified: true,
      isCommercialReturn: true,
      makesStockPickable: true,
    };
    const r3 = validateVanReturnRequest(forgedFlags, ctx);
    assert.equal(r3.ok, false);
    assert.equal(
      r3.findings.filter((f) => f.code === VanSalesErrorCode.AuthorityBoundaryViolation).length,
      3,
    );
  });

  it('validates expense claims, duplicate receipt digest, cash-netting policy, and postsApOrGl: false', () => {
    const expense: VanExpenseClaim = {
      contractVersion: VAN_SALES_CONTRACT_VERSION,
      expenseId: asVanExpenseId('exp-1'),
      evidenceId: null,
      operationId: 'op-exp-1',
      tenantId: T1,
      vanTripId: asVanTripId('trip-1'),
      vehicleRefId: VEH1,
      submitterActorId: ACTOR_DRIVER,
      approverActorId: ACTOR_SUPERVISOR,
      category: 'fuel',
      currency: SUPPORTED_COST_CURRENCY,
      amountPaisa: paisa(150_000n),
      receiptRef: 'fuel-slip-001',
      receiptDigestSha256: SHA_A,
      deductFromCashRequested: false,
      policyAllowsCashNetting: false,
      status: 'approved_for_settlement',
      submittedAtUtc: '2026-06-15T14:00:00Z',
      version: 2,
      postsApOrGl: false,
    };
    assert.equal(validateVanExpenseClaim(expense, ctx).ok, true);

    const dupDigest = validateVanExpenseClaim(expense, {
      ...ctx,
      priorReceiptDigests: new Set([SHA_A]),
    });
    assert.equal(dupDigest.ok, false);
    assert.ok(dupDigest.findings.some((f) => f.code === VanSalesErrorCode.DuplicateIdentifier));

    const forgedAp = { ...expense, postsApOrGl: true, deductFromCashRequested: true, receiptDigestSha256: SHA_B };
    const rAp = validateVanExpenseClaim(forgedAp, ctx);
    assert.equal(rAp.ok, false);
    assert.ok(rAp.findings.some((f) => f.code === VanSalesErrorCode.PolicyUnresolved));
    assert.ok(rAp.findings.some((f) => f.code === VanSalesErrorCode.AuthorityBoundaryViolation));
  });
});

describe('P9.02 — Stock & Cash Reconciliation, P8.19-F04 Sign Adapter & Settlement', () => {
  it('enforces exact P9.01 stock reconciliation equation and incomplete null handling', () => {
    assert.equal(validateVanStockReconciliation(makeStockRecon(), ctx).ok, true);

    const incomplete = makeStockRecon({
      status: 'balanced',
      lines: [
        {
          ...makeStockRecon().lines[0],
          closingPhysicalCountQty: null,
          accountedClosingQty: qty(1_000n),
          stockVarianceQty: qty(0n),
        },
      ],
    });
    const rInc = validateVanStockReconciliation(incomplete, ctx);
    assert.equal(rInc.ok, false);
    assert.ok(rInc.findings.some((f) => f.code === VanSalesErrorCode.ReconciliationIncomplete));

    const wrongVar = makeStockRecon({
      status: 'unresolved_discrepancies',
      lines: [
        {
          ...makeStockRecon().lines[0],
          closingPhysicalCountQty: qty(3_000n),
          accountedClosingQty: qty(4_000n),
          // Correct variance = 5000 - 4000 = +1000 (shortage); flip sign to test rejection.
          stockVarianceQty: qty(-1_000n),
        },
      ],
    });
    const rSign = validateVanStockReconciliation(wrongVar, ctx);
    assert.equal(rSign.ok, false);
    assert.ok(rSign.findings.some((f) => f.code === VanSalesErrorCode.VarianceSignViolation));
  });

  it('applies P8.19-F04 sign inversion and rejects wrong-sign cash variances or non-cash commingling', () => {
    assert.equal(validateVanCashReconciliation(makeCashRecon(), ctx).ok, true);

    // P8.14 reports verified - declared = -25_000 (shortage); P9 expects +25_000 (shortage).
    assert.equal(adaptP814VarianceToP9(-25_000n), 25_000n);
    assert.equal(adaptP814VarianceToP9(15_000n), -15_000n);
    assert.equal(Object.is(adaptP814VarianceToP9(0n), 0n), true);

    const shortageRecon = makeCashRecon({
      declaredCashPaisa: paisa(800_000n),
      verifiedCashPaisa: paisa(775_000n),
      declarationVsCountVariancePaisa: paisa(adaptP814VarianceToP9(-25_000n)),
      expectedVsDepositVariancePaisa: paisa(25_000n),
      status: 'unresolved_variance',
      classification: 'shortage_unresolved',
    });
    assert.equal(validateVanCashReconciliation(shortageRecon, ctx).ok, true);

    const wrongSign = makeCashRecon({
      declaredCashPaisa: paisa(800_000n),
      verifiedCashPaisa: paisa(775_000n),
      declarationVsCountVariancePaisa: paisa(-25_000n), // P8.14 raw sign mistakenly kept!
      expectedVsDepositVariancePaisa: paisa(25_000n),
      status: 'unresolved_variance',
      classification: 'shortage_unresolved',
    });
    const rWrong = validateVanCashReconciliation(wrongSign, ctx);
    assert.equal(rWrong.ok, false);
    assert.ok(rWrong.findings.some((f) => f.code === VanSalesErrorCode.VarianceSignViolation));

    const forgedCleared = { ...makeCashRecon(), nonCashIsClearedFunds: true };
    const rNonCash = validateVanCashReconciliation(forgedCleared, ctx);
    assert.equal(rNonCash.ok, false);
    assert.ok(rNonCash.findings.some((f) => f.code === VanSalesErrorCode.CashReceiptAuthorityViolation));
  });

  it('blocks settlement with unresolved variance or missing SoD and supports documented escalation', () => {
    assert.equal(validateVanTripSettlement(makeSettlement(), ctx).ok, true);

    const blocked = makeSettlement({
      hasUnresolvedVariances: true,
      checklist: { ...makeSettlement().checklist, cashReconciliationBalanced: false },
    });
    const rBlock = validateVanTripSettlement(blocked, ctx);
    assert.equal(rBlock.ok, false);
    assert.ok(rBlock.findings.some((f) => f.code === VanSalesErrorCode.UnresolvedVarianceBlocksSettlement));

    const crewApprover = makeSettlement({ approvedByActorId: ACTOR_DRIVER });
    const rSod = validateVanTripSettlement(crewApprover, ctx);
    assert.equal(rSod.ok, false);
    assert.ok(rSod.findings.some((f) => f.code === VanSalesErrorCode.SodViolation));

    const escalated = makeSettlement({
      status: 'closed_with_approved_escalation',
      hasUnresolvedVariances: true,
      varianceEscalationReason: 'Shortage escalated to supervisor review docket #42',
    });
    assert.equal(validateVanTripSettlement(escalated, ctx).ok, true);
  });
});

describe('P9.02 — Security, Adapters, Determinism, Purity & Barrel Isolation', () => {
  it('fails closed when required adapters are unavailable or unverified', () => {
    for (const adapter of [
      'identity',
      'persistence',
      'receiptPosting',
      'objectStorage',
    ] as const) {
      const rMissing = assertAdapterAvailable(adapter, ctx);
      assert.equal(rMissing.ok, false);
      assert.equal(rMissing.findings[0]?.code, VanSalesErrorCode.AdapterUnavailable);

      const rUnverified = assertAdapterAvailable(adapter, {
        ...ctx,
        adapterAvailability: { [adapter]: 'unverified' },
      });
      assert.equal(rUnverified.ok, false);
    }
    const rAvail = assertAdapterAvailable('identity', {
      ...ctx,
      adapterAvailability: { identity: 'available' },
    });
    assert.equal(rAvail.ok, true);
  });

  it('rejects cross-tenant nested references and hostile inputs (prototype pollution, accessors, cycles)', () => {
    const crossTenant = makeLoadOrder({
      lines: [{ ...makeLoadOrder().lines[0], tenantId: T2 }],
    });
    const rTenant = validateVanLoadOrder(crossTenant, ctx);
    assert.equal(rTenant.ok, false);
    assert.ok(rTenant.findings.some((f) => f.code === VanSalesErrorCode.CrossTenantReference));

    const protoPolluted = JSON.parse('{"__proto__":{"polluted":true}}');
    const rProto = validateVanTrip(protoPolluted, ctx);
    assert.equal(rProto.ok, false);
    assert.ok(rProto.findings.some((f) => f.code === VanSalesErrorCode.HostileInput));

    const withGetter: Record<string, unknown> = { ...makeTrip() };
    Object.defineProperty(withGetter, 'sneaky', {
      enumerable: true,
      get() {
        return 1;
      },
    });
    const rGetter = validateVanTrip(withGetter, ctx);
    assert.equal(rGetter.ok, false);
    assert.ok(rGetter.findings.some((f) => f.code === VanSalesErrorCode.HostileInput));

    const cyclic: Record<string, unknown> = { ...makeTrip() };
    cyclic.self = cyclic;
    const rCycle = validateVanTrip(cyclic, ctx);
    assert.equal(rCycle.ok, false);
    assert.ok(rCycle.findings.some((f) => f.code === VanSalesErrorCode.HostileInput));

    const bypass = { ...makeTrip(), bypassSod: true };
    const rBypass = validateVanTrip(bypass, ctx);
    assert.equal(rBypass.ok, false);
    assert.ok(rBypass.findings.some((f) => f.code === VanSalesErrorCode.AuthorityBoundaryViolation));
  });

  it('validates read-only analytics snapshot envelope and enforces deterministic repeat runs', () => {
    const snap: VanSalesAnalyticsSnapshotRef = {
      contractVersion: VAN_SALES_CONTRACT_VERSION,
      tenantId: T1,
      asOfUtc: '2026-06-15T18:00:00Z',
      freshness: 'partial',
      aiAuthorityLevel: AiAuthorityLevel.AdvisoryOnly,
      canMutateOperationalState: false,
      liveTelematicsAvailable: false,
    };
    const a = validateVanSalesAnalyticsSnapshotRef(snap, ctx);
    const b = validateVanSalesAnalyticsSnapshotRef(snap, ctx);
    assert.deepEqual(a, b);
    assert.equal(a.ok, true);
  });

  it('passes static purity scan and confirms src/shared/index.ts does not export P9 vanSales modules', () => {
    const forbiddenTokens = [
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
    for (const rel of ['src/shared/vanSalesContracts.ts', 'src/shared/vanSalesValidators.ts']) {
      const content = fs.readFileSync(path.resolve(process.cwd(), rel), 'utf8');
      // Strip block comments and line comments so docstrings citing bans don't trip the scan.
      const stripped = content
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/\/\/.*$/gm, '');
      for (const token of forbiddenTokens) {
        assert.equal(
          stripped.includes(token),
          false,
          `Forbidden non-pure token "${token}" found in ${rel}`,
        );
      }
    }

    const barrel = fs.readFileSync(path.resolve(process.cwd(), 'src/shared/index.ts'), 'utf8');
    assert.equal(barrel.includes('vanSalesContracts'), false);
    assert.equal(barrel.includes('vanSalesValidators'), false);
  });
});
