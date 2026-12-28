import assert from 'node:assert/strict';
import fs from 'node:fs';
import { describe, it } from 'node:test';

import { asBatchId } from '../src/shared/batchInventory.ts';
import { asProductId } from '../src/shared/catalogue.ts';
import { asUnitId } from '../src/shared/catalogueTaxonomy.ts';
import { asVehicleRefId } from '../src/shared/custodyContracts.ts';
import {
  asCollectionDeclarationId,
  asDeliveryAttemptId,
  asDeliveryExceptionId,
  asDeliveryOutcomeLineId,
  asDeliveryRouteId,
  asDeliveryTripId,
  asDeliveryTripStopId,
  asDeliveryTripStopLineId,
  asDispatchManifestLineId,
  asDriverReturnDeclarationId,
  asExpectedCollectionId,
  asPodRecordId,
  asPodVerificationId,
  asWarehouseReturnHandoverId,
  DELIVERY_AUTHORITY_MAP,
  DELIVERY_CONTRACT_VERSION,
  DELIVERY_LOCK_SCOPE_ORDER,
  DELIVERY_LOCK_SUB_TIER,
  DELIVERY_NON_CLAIMS,
  DeliveryErrorCode,
  type CollectionEvidence,
  type CustodyHandover,
  type DeliveryAssignment,
  type DeliveryException,
  type DeliveryExecution,
  type DeliveryReconciliation,
  type DeliveryStop,
  type DeliveryTrip,
  type DispatchManifest,
  type DriverReturnDeclaration,
  type ProofOfDelivery,
  type WarehouseReturnHandover,
} from '../src/shared/deliveryContracts.ts';
import {
  validateCollectionEvidence,
  validateCustodyHandover,
  validateDeliveryAssignment,
  validateDeliveryException,
  validateDeliveryExecution,
  validateDeliveryReconciliation,
  validateDeliveryStop,
  validateDeliveryTrip,
  validateDispatchManifest,
  validateDriverReturnDeclaration,
  validateManifestAmendment,
  validateProofOfDelivery,
  validateWarehouseReturnHandover,
  type DeliveryValidationContext,
} from '../src/shared/deliveryValidators.ts';
import { asPaisa } from '../src/shared/money.ts';
import type { OutletId } from '../src/shared/outletIdentityContracts.ts';
import type { CustomerId, PartyId } from '../src/shared/partyIdentityContracts.ts';
import { asScaledQuantity } from '../src/shared/quantity.ts';
import type { InvoiceId, SalesOrderId, SalesOrderLineId } from '../src/shared/salesOrderContracts.ts';
import { ActorKind, type ActorId, type TenantId } from '../src/shared/security.ts';
import { asCustodianRefId, asDispatchManifestId } from '../src/shared/transferContracts.ts';
import { asDeliveryRefId, asDriverAssignmentRefId } from '../src/shared/vanLoadPlanningContracts.ts';
import { asWarehouseId } from '../src/shared/warehouse.ts';
import { asHandoverRefId, asPackingPackageId } from '../src/shared/warehousePackingDispatchContracts.ts';
import { asPackStagingWorkflowId } from '../src/shared/warehouseWorkflowContracts.ts';

const TENANT = 'tenant-a' as TenantId;
const OTHER_TENANT = 'tenant-b' as TenantId;
const WH = asWarehouseId('wh-main');
const PROD = asProductId('prod-tea-1kg');
const UNIT = asUnitId('unit-pack');
const BATCH = asBatchId('BATCH-2026-01');
const TRIP_ID = asDeliveryTripId('trip-001');
const STOP_ID = asDeliveryTripStopId('stop-001');
const MANIFEST_ID = asDispatchManifestId('man-001');
const MANIFEST_LINE_ID = asDispatchManifestLineId('ml-001');
const ATTEMPT_ID = asDeliveryAttemptId('att-001');
const POD_ID = asPodRecordId('pod-001');
const DECL_ID = asDriverReturnDeclarationId('rdecl-001');
const EXP_COLL_ID = asExpectedCollectionId('ecol-001');
const DRIVER_ACTOR = 'actor-driver-1' as ActorId;
const ISSUER_ACTOR = 'actor-wh-issuer-1' as ActorId;
const VERIFIER_ACTOR = 'actor-supervisor-1' as ActorId;
const CASHIER_ACTOR = 'actor-cashier-1' as ActorId;
const VEHICLE_ID = asVehicleRefId('veh-van-01');
const NOW = '2026-12-27T08:00:00Z';
const SHA256_OK = 'a'.repeat(64);

const CTX: DeliveryValidationContext = { expectedTenantId: TENANT };

function makeTrip(overrides: Partial<DeliveryTrip> = {}): DeliveryTrip {
  return {
    contractVersion: DELIVERY_CONTRACT_VERSION,
    tripId: TRIP_ID,
    tenantId: TENANT,
    warehouseId: WH,
    routeRef: { tenantId: TENANT, routeId: asDeliveryRouteId('rt-1'), routeCode: 'R-NORTH', routeLabel: 'North Route' },
    vanLoadPlanId: null,
    plannedDateIso: '2026-12-27',
    status: 'planned',
    version: 1,
    activeAssignmentRefId: null,
    manifestIds: [MANIFEST_ID],
    stopIds: [STOP_ID],
    createdByActorId: ISSUER_ACTOR,
    createdAtUtc: NOW,
    dispatchedAtUtc: null,
    closedAtUtc: null,
    stockStatusImplied: false,
    ...overrides,
  };
}

function makeStop(overrides: Partial<DeliveryStop> = {}): DeliveryStop {
  return {
    contractVersion: DELIVERY_CONTRACT_VERSION,
    stopId: STOP_ID,
    tripId: TRIP_ID,
    tenantId: TENANT,
    sequenceNumber: 1,
    salesOrderId: 'so-001' as SalesOrderId,
    partyId: 'party-001' as PartyId,
    customerId: 'cust-001' as CustomerId,
    outletId: 'out-001' as OutletId,
    deliveryRefId: asDeliveryRefId('dlv-001'),
    status: 'pending',
    version: 1,
    lines: [
      {
        stopLineId: asDeliveryTripStopLineId('sl-001'),
        stopId: STOP_ID,
        tenantId: TENANT,
        salesOrderLineId: 'sol-001' as SalesOrderLineId,
        productId: PROD,
        baseUnitId: UNIT,
        batchId: BATCH,
        plannedQty: asScaledQuantity(10_000n),
      },
    ],
    arrivedAtUtc: null,
    completedAtUtc: null,
    stockStatusImplied: false,
    ...overrides,
  };
}

function makeAssignment(overrides: Partial<DeliveryAssignment> = {}): DeliveryAssignment {
  return {
    contractVersion: DELIVERY_CONTRACT_VERSION,
    assignmentRefId: asDriverAssignmentRefId('assign-001'),
    tripId: TRIP_ID,
    tenantId: TENANT,
    warehouseId: WH,
    vehicleRef: { tenantId: TENANT, vehicleRefId: VEHICLE_ID, vehicleCode: 'VAN-01' },
    driverActorId: DRIVER_ACTOR,
    driverActorKind: ActorKind.HumanUser,
    custodianRef: {
      kind: 'assigned_driver',
      tenantId: TENANT,
      custodianRefId: asCustodianRefId('cust-driver-1'),
      actorId: DRIVER_ACTOR,
      displayName: 'Tariq Mahmood',
      driverAssignmentRef: 'assign-001',
    },
    status: 'active',
    version: 1,
    validFromUtc: '2026-12-27T07:00:00Z',
    validUntilUtc: '2026-12-27T19:00:00Z',
    assignedByActorId: ISSUER_ACTOR,
    reassignmentReason: null,
    supersedesAssignmentRefId: null,
    isLiveHrVerified: false,
    ...overrides,
  };
}

function makeManifest(overrides: Partial<DispatchManifest> = {}): DispatchManifest {
  return {
    contractVersion: DELIVERY_CONTRACT_VERSION,
    manifestId: MANIFEST_ID,
    tripId: TRIP_ID,
    tenantId: TENANT,
    warehouseId: WH,
    manifestVersion: 1,
    status: 'ready_for_handover',
    supersedesManifestId: null,
    amendmentReason: null,
    contentDigestSha256: SHA256_OK,
    packStagingIds: [asPackStagingWorkflowId('ps-001')],
    lines: [
      {
        manifestLineId: MANIFEST_LINE_ID,
        manifestId: MANIFEST_ID,
        tenantId: TENANT,
        stopId: STOP_ID,
        salesOrderId: 'so-001' as SalesOrderId,
        salesOrderLineId: 'sol-001' as SalesOrderLineId,
        packStagingId: asPackStagingWorkflowId('ps-001'),
        packageId: asPackingPackageId('pkg-001'),
        handlingUnitId: null,
        reservationId: null,
        productId: PROD,
        baseUnitId: UNIT,
        batchId: BATCH,
        dispatchedQty: asScaledQuantity(10_000n),
      },
    ],
    finalizedByActorId: ISSUER_ACTOR,
    finalizedAtUtc: NOW,
    handedOverAtUtc: null,
    impliesStockIssued: false,
    ...overrides,
  };
}

function makeHandover(overrides: Partial<CustodyHandover> = {}): CustodyHandover {
  return {
    contractVersion: DELIVERY_CONTRACT_VERSION,
    handoverRefId: asHandoverRefId('ho-001'),
    operationId: 'op-ho-001',
    manifestId: MANIFEST_ID,
    tripId: TRIP_ID,
    tenantId: TENANT,
    warehouseId: WH,
    vehicleRefId: VEHICLE_ID,
    fromCustodianRefId: asCustodianRefId('cust-wh-1'),
    toCustodianRefId: asCustodianRefId('cust-driver-1'),
    warehouseIssuerActorId: ISSUER_ACTOR,
    receivingDriverActorId: DRIVER_ACTOR,
    outcome: 'accepted',
    acceptanceEvidenceRef: 'ack-ho-001',
    exceptionReason: null,
    occurredAtUtc: NOW,
    ledgerMovementRefId: null,
    enablesWarehousePosting: false,
    mutatesReservations: false,
    ...overrides,
  };
}

function makeExecution(overrides: Partial<DeliveryExecution> = {}): DeliveryExecution {
  return {
    contractVersion: DELIVERY_CONTRACT_VERSION,
    attemptId: ATTEMPT_ID,
    operationId: 'op-exec-001',
    offlineOperationId: null,
    stopId: STOP_ID,
    tripId: TRIP_ID,
    manifestId: MANIFEST_ID,
    tenantId: TENANT,
    attemptNumber: 1,
    outcome: 'partial',
    driverActorId: DRIVER_ACTOR,
    podRecordId: POD_ID,
    customerAckRef: 'cack-001',
    reasonCode: null,
    occurredAtUtc: NOW,
    lines: [
      {
        outcomeLineId: asDeliveryOutcomeLineId('ol-001'),
        attemptId: ATTEMPT_ID,
        manifestLineId: MANIFEST_LINE_ID,
        tenantId: TENANT,
        productId: PROD,
        baseUnitId: UNIT,
        batchId: BATCH,
        expectedQty: asScaledQuantity(10_000n),
        deliveredQty: asScaledQuantity(6_000n),
        returnedToVehicleQty: asScaledQuantity(3_000n),
        unresolvedQty: asScaledQuantity(1_000n),
      },
    ],
    impliesStockIssued: false,
    impliesInvoiceFinalized: false,
    ...overrides,
  };
}

function makePod(overrides: Partial<ProofOfDelivery> = {}): ProofOfDelivery {
  return {
    contractVersion: DELIVERY_CONTRACT_VERSION,
    podRecordId: POD_ID,
    tenantId: TENANT,
    tripId: TRIP_ID,
    stopId: STOP_ID,
    attemptId: ATTEMPT_ID,
    manifestId: MANIFEST_ID,
    evidenceKind: 'photo',
    status: 'verified',
    captureChannel: 'online',
    capturedByActorId: DRIVER_ACTOR,
    capturedAtUtc: NOW,
    recipientName: 'Imran Shopkeeper',
    supersedesPodRecordId: null,
    storageMetadata: {
      objectKey: 'tenant/tenant-a/pod/trip-001/stop-001/pod-001',
      contentType: 'image/jpeg',
      byteLength: 42_000,
      sha256Digest: SHA256_OK,
      writeOnce: true,
      storageConfirmed: true,
      integrityVerified: true,
      uploadedAtUtc: NOW,
      retentionPolicyRef: 'ret-pod-1y',
    },
    verification: {
      verificationId: asPodVerificationId('pver-001'),
      podRecordId: POD_ID,
      tenantId: TENANT,
      verifierActorId: VERIFIER_ACTOR,
      verifierActorKind: ActorKind.HumanUser,
      decision: 'verified',
      reason: 'Image clear and recipient name matches outlet.',
      verifiedAtUtc: NOW,
    },
    liveObjectStorageVerified: false,
    ...overrides,
  };
}

function makeReturnDeclaration(overrides: Partial<DriverReturnDeclaration> = {}): DriverReturnDeclaration {
  return {
    contractVersion: DELIVERY_CONTRACT_VERSION,
    declarationId: DECL_ID,
    operationId: 'op-rdecl-001',
    tripId: TRIP_ID,
    manifestId: MANIFEST_ID,
    tenantId: TENANT,
    driverActorId: DRIVER_ACTOR,
    destinationWarehouseId: WH,
    status: 'declared_by_driver',
    version: 1,
    lines: [
      {
        manifestLineId: MANIFEST_LINE_ID,
        tenantId: TENANT,
        productId: PROD,
        baseUnitId: UNIT,
        batchId: BATCH,
        undeliveredQty: asScaledQuantity(3_000n),
        customerReturnedQty: asScaledQuantity(0n),
        damagedInTransitQty: asScaledQuantity(0n),
        missingQty: asScaledQuantity(0n),
      },
    ],
    declaredAtUtc: NOW,
    notes: null,
    isWarehouseVerified: false,
    isCommercialReturn: false,
    ...overrides,
  };
}

function makeReturnHandover(overrides: Partial<WarehouseReturnHandover> = {}): WarehouseReturnHandover {
  return {
    contractVersion: DELIVERY_CONTRACT_VERSION,
    returnHandoverId: asWarehouseReturnHandoverId('rho-001'),
    operationId: 'op-rho-001',
    declarationId: DECL_ID,
    tripId: TRIP_ID,
    manifestId: MANIFEST_ID,
    tenantId: TENANT,
    destinationWarehouseId: WH,
    driverActorId: DRIVER_ACTOR,
    warehouseReceiverActorId: ISSUER_ACTOR,
    status: 'handed_over_uninspected',
    version: 1,
    p7ReturnSessionId: null,
    p6SalesReturnRefId: null,
    p6CreditNoteRefId: null,
    lines: [
      {
        manifestLineId: MANIFEST_LINE_ID,
        tenantId: TENANT,
        productId: PROD,
        baseUnitId: UNIT,
        batchId: BATCH,
        declaredQty: asScaledQuantity(3_000n),
        physicallyReceivedQty: asScaledQuantity(3_000n),
        varianceQty: asScaledQuantity(0n),
      },
    ],
    receivedAtUtc: NOW,
    discrepancyNote: null,
    isCommercialReturn: false,
    issuesCreditNote: false,
    issuesRefund: false,
    makesStockPickable: false,
    postsStockReceipt: false,
    ...overrides,
  };
}

function makeCollection(overrides: Partial<CollectionEvidence> = {}): CollectionEvidence {
  return {
    contractVersion: DELIVERY_CONTRACT_VERSION,
    tenantId: TENANT,
    tripId: TRIP_ID,
    settlementId: null,
    settlementStatus: 'pending_cashier_verification',
    expected: {
      expectedCollectionId: EXP_COLL_ID,
      tenantId: TENANT,
      tripId: TRIP_ID,
      stopId: STOP_ID,
      salesOrderId: 'so-001' as SalesOrderId,
      invoiceId: 'inv-001' as InvoiceId,
      currency: 'PKR',
      expectedAmountPaisa: asPaisa(500_000n),
      sourceSnapshotRef: 'inv-snap-001',
    },
    declaration: {
      declarationId: asCollectionDeclarationId('cdecl-001'),
      operationId: 'op-cdecl-001',
      tenantId: TENANT,
      tripId: TRIP_ID,
      stopId: STOP_ID,
      expectedCollectionId: EXP_COLL_ID,
      driverActorId: DRIVER_ACTOR,
      paymentMethod: 'cash',
      currency: 'PKR',
      declaredAmountPaisa: asPaisa(500_000n),
      instrumentRef: null,
      evidenceRef: null,
      status: 'pending_verification',
      declaredAtUtc: NOW,
    },
    verification: null,
    linkedPaymentReceiptRefId: null,
    isAuthoritativeReceipt: false,
    postsCustomerLedger: false,
    autoWritesOffVariance: false,
    ...overrides,
  };
}

function makeReconciliation(overrides: Partial<DeliveryReconciliation> = {}): DeliveryReconciliation {
  return {
    contractVersion: DELIVERY_CONTRACT_VERSION,
    tripId: TRIP_ID,
    tenantId: TENANT,
    warehouseId: WH,
    status: 'balanced',
    lines: [
      {
        manifestId: MANIFEST_ID,
        tenantId: TENANT,
        productId: PROD,
        baseUnitId: UNIT,
        batchId: BATCH,
        dispatchedQty: asScaledQuantity(10_000n),
        deliveredQty: asScaledQuantity(7_000n),
        returnedQty: asScaledQuantity(3_000n),
        unresolvedQty: asScaledQuantity(0n),
        conservationDeltaQty: asScaledQuantity(0n),
      },
    ],
    cashSummary: {
      currency: 'PKR',
      totalExpectedPaisa: asPaisa(500_000n),
      totalDeclaredCashPaisa: asPaisa(500_000n),
      totalVerifiedCashPaisa: asPaisa(500_000n),
      cashVariancePaisa: asPaisa(0n),
      pendingReceiptIntentCount: 1,
    },
    hasUnresolvedDiscrepancies: false,
    openExceptionCount: 0,
    evaluatedAtUtc: NOW,
    liveDatabaseBacked: false,
    derivesAuthoritativeStockBalances: false,
    derivesAuthoritativeArBalances: false,
    enablesWarehousePosting: false,
    ...overrides,
  };
}

describe('P8.03 — Delivery Domain Models & Core Contracts', () => {
  it('accepts valid baseline instances for all 12 domain models and preserves lock sub-tier 5.75', () => {
    assert.equal(DELIVERY_LOCK_SUB_TIER, '5.75');
    assert.equal(DELIVERY_LOCK_SCOPE_ORDER.delivery_trip, 0);
    assert.equal(DELIVERY_LOCK_SCOPE_ORDER.delivery_settlement, 6);
    assert.equal(DELIVERY_NON_CLAIMS.enablesWarehousePosting, false);
    assert.equal(DELIVERY_NON_CLAIMS.ownsEmployeeDirectory, false);
    assert.equal(DELIVERY_NON_CLAIMS.ownsPaymentsOrKhataLedger, false);
    assert.equal(DELIVERY_AUTHORITY_MAP.soleStockAuthority, 'P3.3_StockLedgerService');

    assert.equal(validateDeliveryTrip(makeTrip(), CTX).ok, true);
    assert.equal(validateDeliveryStop(makeStop(), CTX).ok, true);
    assert.equal(validateDeliveryAssignment(makeAssignment(), CTX).ok, true);
    assert.equal(validateDispatchManifest(makeManifest(), CTX).ok, true);
    assert.equal(validateCustodyHandover(makeHandover(), CTX).ok, true);
    assert.equal(validateDeliveryExecution(makeExecution(), CTX).ok, true);
    assert.equal(validateProofOfDelivery(makePod(), CTX).ok, true);
    assert.equal(validateDriverReturnDeclaration(makeReturnDeclaration(), CTX).ok, true);
    assert.equal(validateWarehouseReturnHandover(makeReturnHandover(), CTX).ok, true);
    assert.equal(validateCollectionEvidence(makeCollection(), CTX).ok, true);
    assert.equal(validateDeliveryReconciliation(makeReconciliation(), CTX).ok, true);

    const ex: DeliveryException = {
      contractVersion: DELIVERY_CONTRACT_VERSION,
      exceptionId: asDeliveryExceptionId('ex-001'),
      tenantId: TENANT,
      tripId: TRIP_ID,
      stopId: STOP_ID,
      attemptId: ATTEMPT_ID,
      category: 'missing_quantity',
      severity: 'high',
      status: 'open',
      reason: 'One carton unaccounted for at shop handover.',
      affectedLines: [{ productId: PROD, baseUnitId: UNIT, batchId: BATCH, affectedQty: asScaledQuantity(1_000n) }],
      openedByActorId: DRIVER_ACTOR,
      resolutionOwnerActorId: null,
      resolutionNote: null,
      rescheduleId: null,
      openedAtUtc: NOW,
      resolvedAtUtc: null,
    };
    assert.equal(validateDeliveryException(ex, CTX).ok, true);
  });

  it('enforces strict tenant isolation and rejects hostile/prototype/forged inputs', () => {
    const crossTenantTrip = makeTrip({ tenantId: OTHER_TENANT });
    const r1 = validateDeliveryTrip(crossTenantTrip, CTX);
    assert.equal(r1.ok, false);
    assert.ok(r1.findings.some((f) => f.code === DeliveryErrorCode.CrossTenantReference));

    const crossNestedStop = makeStop({
      lines: [{ ...makeStop().lines[0], tenantId: OTHER_TENANT }],
    });
    const r2 = validateDeliveryStop(crossNestedStop, CTX);
    assert.equal(r2.ok, false);
    assert.ok(r2.findings.some((f) => f.code === DeliveryErrorCode.CrossTenantReference));

    const forged = JSON.parse('{"contractVersion":"p8.03.v1","tenantId":"tenant-a","bypassAuth":true,"__proto__":{"polluted":true}}');
    const r3 = validateDeliveryTrip(forged, CTX);
    assert.equal(r3.ok, false);
    assert.ok(r3.findings.some((f) => f.code === DeliveryErrorCode.HostileInput || f.code === DeliveryErrorCode.ForgedAuthorityClaim));

    const aiAssign = makeAssignment({ driverActorKind: ActorKind.AiAgent as unknown as Exclude<ActorKind, ActorKind.AiAgent> });
    assert.equal(validateDeliveryAssignment(aiAssign, CTX).ok, false);

    const vehAsCustodian = makeAssignment({
      custodianRef: {
        kind: 'assigned_driver',
        tenantId: TENANT,
        custodianRefId: asCustodianRefId(VEHICLE_ID),
        actorId: DRIVER_ACTOR,
        displayName: 'Invalid Vehicle Custodian',
        driverAssignmentRef: 'assign-001',
      },
    });
    const r4 = validateDeliveryAssignment(vehAsCustodian, CTX);
    assert.equal(r4.ok, false);
    assert.ok(r4.findings.some((f) => f.code === DeliveryErrorCode.VehicleAsCustodianForbidden));
  });

  it('enforces exact BigInt quantity conservation, rejects floats/negatives, and never assumes unresolved=0', () => {
    // Float / number quantity rejected
    const floatExec = makeExecution({
      lines: [{ ...makeExecution().lines[0], deliveredQty: 6.5 as unknown as ReturnType<typeof asScaledQuantity> }],
    });
    const rFloat = validateDeliveryExecution(floatExec, CTX);
    assert.equal(rFloat.ok, false);
    assert.ok(rFloat.findings.some((f) => f.code === DeliveryErrorCode.InvalidQuantity));

    // Negative quantity rejected
    const negStop = makeStop({
      lines: [{ ...makeStop().lines[0], plannedQty: asScaledQuantity(-100n) }],
    });
    assert.equal(validateDeliveryStop(negStop, CTX).ok, false);

    // Over-allocation rejected (6 + 4 + 1 = 11 > 10)
    const overExec = makeExecution({
      lines: [{ ...makeExecution().lines[0], deliveredQty: asScaledQuantity(6_000n), returnedToVehicleQty: asScaledQuantity(4_000n), unresolvedQty: asScaledQuantity(1_000n) }],
    });
    const rOver = validateDeliveryExecution(overExec, CTX);
    assert.equal(rOver.ok, false);
    assert.ok(rOver.findings.some((f) => f.code === DeliveryErrorCode.QuantityOverAllocation));

    // Non-zero unresolved prevents status="balanced"
    const unresolvedRecon = makeReconciliation({
      status: 'balanced',
      hasUnresolvedDiscrepancies: false,
      lines: [{
        ...makeReconciliation().lines[0],
        deliveredQty: asScaledQuantity(6_000n),
        returnedQty: asScaledQuantity(3_000n),
        unresolvedQty: asScaledQuantity(1_000n),
        conservationDeltaQty: asScaledQuantity(0n),
      }],
    });
    const rUnres = validateDeliveryReconciliation(unresolvedRecon, CTX);
    assert.equal(rUnres.ok, false);
    assert.ok(rUnres.findings.some((f) => f.code === DeliveryErrorCode.QuantityConservationViolation));

    // Valid unresolved_discrepancies reconciliation passes
    assert.equal(
      validateDeliveryReconciliation(
        { ...unresolvedRecon, status: 'unresolved_discrepancies', hasUnresolvedDiscrepancies: true },
        CTX,
      ).ok,
      true,
    );
  });

  it('rejects duplicate manifest lines, duplicate operation IDs, and invalid lifecycle combinations', () => {
    const dupLine = makeManifest().lines[0];
    const dupManifest = makeManifest({
      lines: [dupLine, { ...dupLine, manifestLineId: asDispatchManifestLineId('ml-002') }],
    });
    const rDup = validateDispatchManifest(dupManifest, CTX);
    assert.equal(rDup.ok, false);
    assert.ok(rDup.findings.some((f) => f.code === DeliveryErrorCode.DuplicateLine));

    const rDupOp = validateCustodyHandover(makeHandover(), {
      ...CTX,
      priorOperationIds: new Set(['op-ho-001']),
    });
    assert.equal(rDupOp.ok, false);
    assert.ok(rDupOp.findings.some((f) => f.code === DeliveryErrorCode.DuplicateOperationId));

    // Failed outcome cannot report deliveredQty > 0
    const failedDelivered = makeExecution({
      outcome: 'failed',
      reasonCode: 'customer_closed',
    });
    assert.equal(validateDeliveryExecution(failedDelivered, CTX).ok, false);

    // Dispatched trip without dispatchedAtUtc rejected
    assert.equal(validateDeliveryTrip(makeTrip({ status: 'dispatched', activeAssignmentRefId: asDriverAssignmentRefId('assign-001'), dispatchedAtUtc: null }), CTX).ok, false);
    // Warehouse issuer cannot self-accept handover (SoD)
    const selfHo = validateCustodyHandover(makeHandover({ receivingDriverActorId: ISSUER_ACTOR }), CTX);
    assert.equal(selfHo.ok, false);
    assert.ok(selfHo.findings.some((f) => f.code === DeliveryErrorCode.SodViolation));
  });

  it('enforces POD evidence integrity, write-once persistence, valid SHA-256, and verifier SoD', () => {
    const unpersistedPod = makePod({
      storageMetadata: { ...makePod().storageMetadata, storageConfirmed: false, writeOnce: false },
    });
    const r1 = validateProofOfDelivery(unpersistedPod, CTX);
    assert.equal(r1.ok, false);
    assert.ok(r1.findings.some((f) => f.code === DeliveryErrorCode.PodIntegrityIncomplete));

    const badDigest = makePod({
      storageMetadata: { ...makePod().storageMetadata, sha256Digest: 'not-a-sha256' },
    });
    const r2 = validateProofOfDelivery(badDigest, CTX);
    assert.equal(r2.ok, false);
    assert.ok(r2.findings.some((f) => f.code === DeliveryErrorCode.PodDigestInvalid));

    const selfVerify = makePod({
      verification: { ...makePod().verification!, verifierActorId: DRIVER_ACTOR },
    });
    const r3 = validateProofOfDelivery(selfVerify, CTX);
    assert.equal(r3.ok, false);
    assert.ok(r3.findings.some((f) => f.code === DeliveryErrorCode.SodViolation));

    const pendingClaimingConfirmed = makePod({
      status: 'pending_upload',
      verification: null,
    });
    assert.equal(validateProofOfDelivery(pendingClaimingConfirmed, CTX).ok, false);
  });

  it('separates cash declaration from verification, rejects float money, and blocks variance auto-write-off', () => {
    const floatCash = makeCollection({
      declaration: { ...makeCollection().declaration, declaredAmountPaisa: 5000.25 as unknown as ReturnType<typeof asPaisa> },
    });
    const r1 = validateCollectionEvidence(floatCash, CTX);
    assert.equal(r1.ok, false);
    assert.ok(r1.findings.some((f) => f.code === DeliveryErrorCode.InvalidMoney));

    const verifiedWithoutRecord = makeCollection({
      declaration: { ...makeCollection().declaration, status: 'verified' },
      verification: null,
    });
    const r2 = validateCollectionEvidence(verifiedWithoutRecord, CTX);
    assert.equal(r2.ok, false);
    assert.ok(r2.findings.some((f) => f.code === DeliveryErrorCode.CashAuthorityViolation));

    const selfVerifyCash = makeCollection({
      verification: {
        verifierActorId: DRIVER_ACTOR,
        verifierActorKind: ActorKind.HumanUser,
        verifiedAmountPaisa: asPaisa(500_000n),
        variancePaisa: asPaisa(0n),
        varianceReason: null,
        escalationApprovalRef: null,
        verifiedAtUtc: NOW,
      },
    });
    const r3 = validateCollectionEvidence(selfVerifyCash, CTX);
    assert.equal(r3.ok, false);
    assert.ok(r3.findings.some((f) => f.code === DeliveryErrorCode.SodViolation));

    const unapprovedCloseWithVariance = makeCollection({
      settlementStatus: 'closed_reconciled',
      verification: {
        verifierActorId: CASHIER_ACTOR,
        verifierActorKind: ActorKind.HumanUser,
        verifiedAmountPaisa: asPaisa(480_000n),
        variancePaisa: asPaisa(-20_000n),
        varianceReason: 'Short cash counted at dock.',
        escalationApprovalRef: null,
        verifiedAtUtc: NOW,
      },
    });
    const r4 = validateCollectionEvidence(unapprovedCloseWithVariance, CTX);
    assert.equal(r4.ok, false);
    assert.ok(r4.findings.some((f) => f.code === DeliveryErrorCode.CashVarianceUnresolved));

    const forgedReceipt = makeCollection({ isAuthoritativeReceipt: true as unknown as false });
    assert.equal(validateCollectionEvidence(forgedReceipt, CTX).ok, false);
  });

  it('separates physical return handover from commercial returns, credit notes, refunds, and pickable stock', () => {
    const forgedDecl = makeReturnDeclaration({ isWarehouseVerified: true as unknown as false });
    assert.equal(validateDriverReturnDeclaration(forgedDecl, CTX).ok, false);

    const selfReceive = validateWarehouseReturnHandover(
      makeReturnHandover({ warehouseReceiverActorId: DRIVER_ACTOR }),
      CTX,
    );
    assert.equal(selfReceive.ok, false);
    assert.ok(selfReceive.findings.some((f) => f.code === DeliveryErrorCode.SodViolation));

    const commercialReturn = validateWarehouseReturnHandover(
      makeReturnHandover({ isCommercialReturn: true as unknown as false }),
      CTX,
    );
    assert.equal(commercialReturn.ok, false);
    assert.ok(commercialReturn.findings.some((f) => f.code === DeliveryErrorCode.ReturnBoundaryViolation));

    const varianceWrongStatus = validateWarehouseReturnHandover(
      makeReturnHandover({
        status: 'handed_over_uninspected',
        lines: [{
          ...makeReturnHandover().lines[0],
          physicallyReceivedQty: asScaledQuantity(2_000n),
          varianceQty: asScaledQuantity(-1_000n),
        }],
      }),
      CTX,
    );
    assert.equal(varianceWrongStatus.ok, false);
  });

  it('enforces versioned pre-handover manifest amendments and blocks post-handover edits', () => {
    const prev = makeManifest({ status: 'ready_for_handover', manifestVersion: 1 });
    const next = makeManifest({
      manifestId: asDispatchManifestId('man-002'),
      manifestVersion: 2,
      status: 'amended',
      supersedesManifestId: MANIFEST_ID,
      amendmentReason: 'Customer adjusted order qty prior to gate departure.',
      lines: [{ ...makeManifest().lines[0], manifestId: asDispatchManifestId('man-002') }],
    });
    assert.equal(validateManifestAmendment(prev, next, CTX).ok, true);

    // Post-handover mutation rejected
    const handedOver = makeManifest({ status: 'handed_over', handedOverAtUtc: NOW });
    const rPost = validateManifestAmendment(handedOver, next, CTX);
    assert.equal(rPost.ok, false);
    assert.ok(rPost.findings.some((f) => f.code === DeliveryErrorCode.InvalidAmendment));

    // Missing supersedes / wrong version increment rejected
    const badVersion = { ...next, manifestVersion: 3, supersedesManifestId: null };
    assert.equal(validateManifestAmendment(prev, badVersion, CTX).ok, false);
  });

  it('passes static purity & authority hygiene scan across both P8.03 shared modules', () => {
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
    ];
    for (const file of ['src/shared/deliveryContracts.ts', 'src/shared/deliveryValidators.ts']) {
      const src = fs.readFileSync(file, 'utf8');
      // Strip block/line comments so documentation notes mentioning forbidden tokens don't false-positive.
      const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
      for (const tok of forbidden) {
        assert.equal(code.includes(tok), false, `Forbidden token "${tok}" found in ${file}`);
      }
    }
  });
});
