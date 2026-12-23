import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import test from 'node:test';

import * as SharedBarrel from '../src/shared/index.ts';
import {
  asBatchId,
} from '../src/shared/batchInventory.ts';
import {
  asProductId,
} from '../src/shared/catalogue.ts';
import {
  asUnitId,
} from '../src/shared/catalogueTaxonomy.ts';
import {
  asCustodyAssignmentId,
  type CustodyAssignmentRecord,
} from '../src/shared/custodyAssignmentContracts.ts';
import {
  asCustodyChainId,
  asCustodyEvidenceId,
  asCustodyRecordId,
  asExclusiveCustodyClaimId,
  asTransitRefId,
  asVehicleRefId,
  CustodyStage,
  type AllocationDispositionSnapshot,
  type ExclusiveCustodyClaim,
} from '../src/shared/custodyContracts.ts';
import {
  asLocationId,
  LocationType,
  type LegacyUnassignedLocationNode,
  type QuarantineLocationNode,
  type WarehouseLocationNode,
} from '../src/shared/locationContracts.ts';
import {
  ActorKind,
  type AuthPrincipal,
  type TenantContext,
} from '../src/shared/security.ts';
import {
  evaluateP373TenantAndAccessScope,
  SecurityIsolationErrorCode,
  TRACKED_UPSTREAM_SECURITY_OBSERVATIONS,
  UNRESOLVED_SECURITY_TENANT_POLICY_DECISIONS,
  validateTenantScopedCustodyAssignmentReference,
  validateTenantScopedLocationReference,
  validateTenantScopedStockLocationRecordReference,
  type WarehouseAccessGrant,
} from '../src/shared/securityTenantIsolationContracts.ts';
import {
  asStockLocationCustodyRecordId,
  type StockLocationCustodyRecord,
} from '../src/shared/stockLocationCustodyRecords.ts';
import {
  asCustodianRefId,
  asDispatchManifestId,
  asTransferAllocationId,
  asTransferId,
  asTransferLineId,
} from '../src/shared/transferContracts.ts';
import {
  asWarehouseId,
  WAREHOUSE_PERMISSIONS,
} from '../src/shared/warehouse.ts';

// ---------------------------------------------------------------------------
// Fixture Builders (Pure, Minimal, Deterministic)
// ---------------------------------------------------------------------------

const TENANT_A = 'tenant-alpha';
const TENANT_B = 'tenant-bravo';
const WH_A1 = asWarehouseId('wh-alpha-1');
const WH_A2 = asWarehouseId('wh-alpha-2');
const WH_B1 = asWarehouseId('wh-bravo-1');
const LOC_WH_A1 = asLocationId('loc-wh-a1');
const LOC_QUAR_A1 = asLocationId('loc-quar-a1');
const LOC_LEGACY_A = asLocationId('loc-legacy-a');
const CA_A1 = asCustodyAssignmentId('ca-a1');
const REC_A1 = asStockLocationCustodyRecordId('slcr-a1');

function makePrincipal(overrides?: Partial<AuthPrincipal>): AuthPrincipal {
  return {
    actorId: 'actor-ops-1',
    actorKind: ActorKind.HumanUser,
    tenantId: TENANT_A,
    roleIds: ['role-warehouse-reader'],
    permissions: [WAREHOUSE_PERMISSIONS.READ],
    ...overrides,
  };
}

function makeTenantContext(overrides?: Partial<TenantContext>): TenantContext {
  return {
    tenantId: TENANT_A,
    isolationMode: 'strict_row_scoped',
    source: 'auth_token',
    ...overrides,
  };
}

function makeAllowlistGrant(
  warehouseIds = [WH_A1],
  tenantId = TENANT_A,
): WarehouseAccessGrant {
  return {
    status: 'explicit_allowlist',
    tenantId,
    source: 'server_verified_allowlist',
    allowedWarehouseIds: warehouseIds,
    isPersisted: false,
    grantsWarehouseAccessByDefault: false,
  };
}

function makeWarehouseNode(
  locationId = LOC_WH_A1,
  tenantId = TENANT_A,
  warehouseId = WH_A1,
  warehouseTenantId = tenantId,
): WarehouseLocationNode {
  return {
    locationId,
    locationType: LocationType.Warehouse,
    tenantId,
    parentLocationId: null,
    warehouse: { tenantId: warehouseTenantId, warehouseId },
    isPersisted: false,
    isWarehouseRegistryRecord: false,
    grantsAccess: false,
    establishesCustody: false,
    establishesStockAvailability: false,
  };
}

function makeQuarantineNode(
  locationId = LOC_QUAR_A1,
  parentLocationId = LOC_WH_A1,
  tenantId = TENANT_A,
  warehouseId = WH_A1,
): QuarantineLocationNode {
  return {
    locationId,
    locationType: LocationType.Quarantine,
    tenantId,
    parentLocationId,
    warehouse: { tenantId, warehouseId },
    zoneCode: 'Q-01',
    isPersisted: false,
    isWarehouseRegistryRecord: false,
    grantsAccess: false,
    establishesCustody: false,
    establishesStockAvailability: false,
  };
}

function makeLegacyNode(tenantId = TENANT_A): LegacyUnassignedLocationNode {
  return {
    locationId: LOC_LEGACY_A,
    locationType: LocationType.LegacyUnassigned,
    tenantId,
    parentLocationId: null,
    scope: 'legacy_unassigned',
    isPersisted: false,
    isWarehouseRegistryRecord: false,
    grantsAccess: false,
    establishesCustody: false,
    establishesStockAvailability: false,
  };
}

function makeCustodyAssignment(overrides?: Partial<CustodyAssignmentRecord>): CustodyAssignmentRecord {
  return {
    assignmentId: CA_A1,
    tenantId: TENANT_A,
    locationId: LOC_WH_A1,
    warehouse: { tenantId: TENANT_A, warehouseId: WH_A1 },
    custodian: {
      kind: 'human_actor',
      tenantId: TENANT_A,
      custodianRefId: asCustodianRefId('cust-a1'),
      actorId: 'actor-cust-a1',
      displayName: 'Alpha Custodian',
    },
    vehicleRef: null,
    driverAssignment: null,
    custodyStage: CustodyStage.StagedAtOrigin,
    priorAssignmentId: null,
    isPersisted: false,
    grantsAccess: false,
    establishesPhysicalCustody: false,
    establishesStockAvailability: false,
    authorizesPosting: false,
    ...overrides,
  };
}

function makeStockRecord(
  overrides?: Partial<StockLocationCustodyRecord>,
): StockLocationCustodyRecord {
  return {
    recordId: REC_A1,
    tenantId: TENANT_A,
    locationId: LOC_WH_A1,
    warehouseAttribution: {
      mode: 'attributed',
      warehouseRef: { tenantId: TENANT_A, warehouseId: WH_A1 },
    },
    position: {
      trackingMode: 'batch_tracked',
      tenantId: TENANT_A,
      productId: asProductId('prod-1'),
      baseUnitId: asUnitId('unit-box'),
      batchId: asBatchId('batch-1'),
      expiryDate: '2027-06-30',
    },
    quantity: '10000',
    recordedAt: '2026-12-20T08:00:00Z',
    recordedBy: 'actor-ops-1',
    custodyLink: {
      custodyAssignmentId: CA_A1,
      custodyRecordId: asCustodyRecordId('crec-a1'),
      custodyChainId: asCustodyChainId('cchain-a1'),
      custodyStage: CustodyStage.StagedAtOrigin,
      custodian: {
        kind: 'human_actor',
        tenantId: TENANT_A,
        custodianRefId: asCustodianRefId('cust-a1'),
        actorId: 'actor-cust-a1',
        displayName: 'Alpha Custodian',
      },
      vehicleRef: null,
      evidenceRefs: [
        {
          evidenceId: asCustodyEvidenceId('ev-1'),
          evidenceType: 'staging_slip',
          referenceCode: 'SLIP-001',
          verifiedBy: 'actor-ops-1',
          verifiedAt: '2026-12-20T08:00:00Z',
        },
      ],
    },
    transferTrace: null,
    priorRecordId: null,
    isPersisted: false,
    isInventoryPosted: false,
    isCryptographicallyImmutable: false,
    grantsAccess: false,
    establishesPhysicalHandover: false,
    establishesSellableAvailability: false,
    ...overrides,
  };
}

function makeExclusiveClaim(overrides?: Partial<ExclusiveCustodyClaim>): ExclusiveCustodyClaim {
  return {
    claimId: asExclusiveCustodyClaimId('claim-a1'),
    tenantId: TENANT_A,
    transferId: asTransferId('tr-a1'),
    position: {
      trackingMode: 'batch_tracked',
      transferLineId: asTransferLineId('trl-a1'),
      allocationId: asTransferAllocationId('tra-a1'),
      productId: asProductId('prod-1'),
      baseUnitId: asUnitId('unit-box'),
      batchId: asBatchId('batch-1'),
      expiryDate: '2027-06-30',
    },
    custodian: {
      kind: 'human_actor',
      tenantId: TENANT_A,
      custodianRefId: asCustodianRefId('cust-a1'),
      actorId: 'actor-cust-a1',
      displayName: 'Alpha Custodian',
    },
    location: {
      kind: 'origin_warehouse',
      warehouse: { tenantId: TENANT_A, warehouseId: WH_A1 },
    },
    vehicleRef: null,
    claimedQty: '5000',
    exclusive: true,
    custodyRecordId: asCustodyRecordId('crec-a1'),
    ...overrides,
  };
}

function makeDispositionSnapshot(
  overrides?: Partial<AllocationDispositionSnapshot>,
): AllocationDispositionSnapshot {
  return {
    tenantId: TENANT_A,
    transferId: asTransferId('tr-a1'),
    manifestId: asDispatchManifestId('man-a1'),
    position: {
      trackingMode: 'batch_tracked',
      transferLineId: asTransferLineId('trl-a1'),
      allocationId: asTransferAllocationId('tra-a1'),
      productId: asProductId('prod-1'),
      baseUnitId: asUnitId('unit-box'),
      batchId: asBatchId('batch-1'),
      expiryDate: '2027-06-30',
    },
    dispatchedQty: '5000',
    revision: 1,
    buckets: {
      in_transit_unreceived: '5000',
      received_pending_inspection: '0',
      accepted: '0',
      quarantined: '0',
      rejected_pending_return: '0',
      returned_verified_origin: '0',
      confirmed_loss: '0',
    },
    nonSellableReceivedQty: '0',
    acceptedPendingAvailabilityQty: '0',
    sellableQtyEstablished: false,
    excessDiscrepancies: [],
    discrepancies: [],
    history: [],
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// 1. Valid Authorized Scope, Deep Freeze, Non-Claims, Order Invariance
// ---------------------------------------------------------------------------

test('1. valid authorized tenant-scoped evaluation succeeds, deep-freezes, and preserves non-claims', () => {
  const whNode = makeWarehouseNode();
  const quarNode = makeQuarantineNode();
  const assignment = makeCustodyAssignment();
  const record = makeStockRecord();
  const claim = makeExclusiveClaim();
  const snap = makeDispositionSnapshot();

  const requestA = {
    principal: makePrincipal(),
    tenantContext: makeTenantContext(),
    targetTenantId: TENANT_A,
    requiredPermission: WAREHOUSE_PERMISSIONS.READ,
    isStateMutating: false,
    warehouseAccessGrant: makeAllowlistGrant([WH_A2, WH_A1]),
    locationNodes: [whNode, quarNode],
    custodyAssignments: [assignment],
    stockLocationRecords: [record],
    exclusiveClaims: [claim],
    dispositionSnapshots: [snap],
  };

  const requestB = {
    ...requestA,
    warehouseAccessGrant: makeAllowlistGrant([WH_A1, WH_A2]),
    locationNodes: [quarNode, whNode],
  };

  const before = JSON.stringify(requestA);
  const resA = evaluateP373TenantAndAccessScope(requestA);
  const resB = evaluateP373TenantAndAccessScope(requestB);

  assert.equal(JSON.stringify(requestA), before, 'caller inputs must never be mutated');
  assert.equal(resA.allowed, true);
  assert.equal(resA.outcome, 'authorized_scope');
  assert.deepEqual(resA.authorizedWarehouseIds, [WH_A1, WH_A2]);
  assert.deepEqual(resA, resB, 'output must be deterministic and order-invariant');
  assert.deepEqual(resA.checkedCounts, {
    locationNodes: 2,
    custodyAssignments: 1,
    stockLocationRecords: 1,
    exclusiveClaims: 1,
    dispositionSnapshots: 1,
  });
  assert.equal(resA.issues.length, 0);

  // Strict non-claims always false
  assert.equal(resA.isPersisted, false);
  assert.equal(resA.isAuthenticatedByServer, false);
  assert.equal(resA.isRbacEnforcedInDb, false);
  assert.equal(resA.isInventoryPosted, false);
  assert.equal(resA.grantsWarehouseAccessByDefault, false);
  assert.equal(resA.establishesFinalAuthorization, false);

  // Deep freeze
  assert.equal(Object.isFrozen(resA), true);
  assert.equal(Object.isFrozen(resA.authorizedWarehouseIds), true);
  assert.equal(Object.isFrozen(resA.checkedCounts), true);
  assert.equal(Object.isFrozen(resA.issues), true);
  assert.equal(Object.isFrozen(resA.governanceResult), true);
});

// ---------------------------------------------------------------------------
// 2. TenantContext, Principal, AI Mutation Denial & Permission Delegation
// ---------------------------------------------------------------------------

test('2. rejects header_unverified, cross-tenant principal/context, AI mutation, and missing permission', () => {
  // header_unverified rejected
  const unverified = evaluateP373TenantAndAccessScope({
    principal: makePrincipal(),
    tenantContext: makeTenantContext({ source: 'header_unverified' }),
    targetTenantId: TENANT_A,
    requiredPermission: WAREHOUSE_PERMISSIONS.READ,
    isStateMutating: false,
    warehouseAccessGrant: makeAllowlistGrant(),
  });
  assert.equal(unverified.allowed, false);
  assert.ok(unverified.issues.some((i) => i.code === SecurityIsolationErrorCode.UntrustedTenantSource));

  // Cross-tenant principal rejected via evaluateGovernanceGuard
  const crossPrincipal = evaluateP373TenantAndAccessScope({
    principal: makePrincipal({ tenantId: TENANT_B }),
    tenantContext: makeTenantContext({ tenantId: TENANT_A }),
    targetTenantId: TENANT_A,
    requiredPermission: WAREHOUSE_PERMISSIONS.READ,
    isStateMutating: false,
    warehouseAccessGrant: makeAllowlistGrant(),
  });
  assert.equal(crossPrincipal.allowed, false);
  assert.equal(crossPrincipal.governanceResult?.allowed, false);
  assert.ok(crossPrincipal.issues.some((i) => i.code === SecurityIsolationErrorCode.CrossTenantDenied));

  // AI agent mutation denied; advisory read allowed
  const aiMutate = evaluateP373TenantAndAccessScope({
    principal: makePrincipal({
      actorKind: ActorKind.AiAgent,
      permissions: [WAREHOUSE_PERMISSIONS.UPDATE],
    }),
    tenantContext: makeTenantContext(),
    targetTenantId: TENANT_A,
    requiredPermission: WAREHOUSE_PERMISSIONS.UPDATE,
    isStateMutating: true,
    warehouseAccessGrant: makeAllowlistGrant(),
  });
  assert.equal(aiMutate.allowed, false);
  assert.ok(aiMutate.issues.some((i) => i.code === SecurityIsolationErrorCode.AiMutationDenied));

  const aiRead = evaluateP373TenantAndAccessScope({
    principal: makePrincipal({
      actorKind: ActorKind.AiAgent,
      permissions: [WAREHOUSE_PERMISSIONS.READ],
    }),
    tenantContext: makeTenantContext(),
    targetTenantId: TENANT_A,
    requiredPermission: WAREHOUSE_PERMISSIONS.READ,
    isStateMutating: false,
    warehouseAccessGrant: makeAllowlistGrant(),
  });
  assert.equal(aiRead.allowed, true);

  // Missing permission denied
  const noPerm = evaluateP373TenantAndAccessScope({
    principal: makePrincipal({ permissions: [] }),
    tenantContext: makeTenantContext(),
    targetTenantId: TENANT_A,
    requiredPermission: WAREHOUSE_PERMISSIONS.READ,
    isStateMutating: false,
    warehouseAccessGrant: makeAllowlistGrant(),
  });
  assert.equal(noPerm.allowed, false);
  assert.ok(noPerm.issues.some((i) => i.code === SecurityIsolationErrorCode.PermissionDenied));
});

// ---------------------------------------------------------------------------
// 3. MW-GAP-10 Fail-Closed Warehouse Access Grant
// ---------------------------------------------------------------------------

test('3. warehouse access grant fails closed when missing, unavailable, cross-tenant, or unauthorized', () => {
  const missing = evaluateP373TenantAndAccessScope({
    principal: makePrincipal(),
    tenantContext: makeTenantContext(),
    targetTenantId: TENANT_A,
    requiredPermission: WAREHOUSE_PERMISSIONS.READ,
    isStateMutating: false,
    locationNodes: [makeWarehouseNode()],
  });
  assert.equal(missing.allowed, false);
  assert.ok(missing.issues.some((i) => i.code === SecurityIsolationErrorCode.WarehouseAccessUnavailable));

  const unavailable = evaluateP373TenantAndAccessScope({
    principal: makePrincipal(),
    tenantContext: makeTenantContext(),
    targetTenantId: TENANT_A,
    requiredPermission: WAREHOUSE_PERMISSIONS.READ,
    isStateMutating: false,
    warehouseAccessGrant: {
      status: 'unavailable',
      tenantId: TENANT_A,
      source: 'unconfigured',
      allowedWarehouseIds: [],
      isPersisted: false,
      grantsWarehouseAccessByDefault: false,
    },
  });
  assert.equal(unavailable.allowed, false);
  assert.ok(unavailable.issues.some((i) => i.code === SecurityIsolationErrorCode.WarehouseAccessUnavailable));

  const wrongWh = evaluateP373TenantAndAccessScope({
    principal: makePrincipal(),
    tenantContext: makeTenantContext(),
    targetTenantId: TENANT_A,
    requiredPermission: WAREHOUSE_PERMISSIONS.READ,
    isStateMutating: false,
    warehouseAccessGrant: makeAllowlistGrant([WH_A2]),
    locationNodes: [makeWarehouseNode(LOC_WH_A1, TENANT_A, WH_A1)],
  });
  assert.equal(wrongWh.allowed, false);
  assert.ok(wrongWh.issues.some((i) => i.code === SecurityIsolationErrorCode.WarehouseAccessDenied));

  const dupWh = evaluateP373TenantAndAccessScope({
    principal: makePrincipal(),
    tenantContext: makeTenantContext(),
    targetTenantId: TENANT_A,
    requiredPermission: WAREHOUSE_PERMISSIONS.READ,
    isStateMutating: false,
    warehouseAccessGrant: makeAllowlistGrant([WH_A1, WH_A1]),
  });
  assert.equal(dupWh.allowed, false);
  assert.ok(dupWh.issues.some((i) => i.code === SecurityIsolationErrorCode.DuplicateId));

  const wrongTenantGrant = evaluateP373TenantAndAccessScope({
    principal: makePrincipal(),
    tenantContext: makeTenantContext(),
    targetTenantId: TENANT_A,
    requiredPermission: WAREHOUSE_PERMISSIONS.READ,
    isStateMutating: false,
    warehouseAccessGrant: makeAllowlistGrant([WH_A1], TENANT_B),
  });
  assert.equal(wrongTenantGrant.allowed, false);
  assert.ok(wrongTenantGrant.issues.some((i) => i.code === SecurityIsolationErrorCode.CrossTenantDenied));
});

// ---------------------------------------------------------------------------
// 4. legacy_unassigned Fail-Closed Isolation
// ---------------------------------------------------------------------------

test('4. legacy_unassigned locations and records fail closed unless explicitly opted in', () => {
  const legacyLoc = makeLegacyNode(TENANT_A);
  const legacyRec = makeStockRecord({
    locationId: LOC_LEGACY_A,
    warehouseAttribution: { mode: 'legacy_unassigned', warehouseRef: null },
    custodyLink: null,
  });

  const denied = evaluateP373TenantAndAccessScope({
    principal: makePrincipal(),
    tenantContext: makeTenantContext(),
    targetTenantId: TENANT_A,
    requiredPermission: WAREHOUSE_PERMISSIONS.READ,
    isStateMutating: false,
    warehouseAccessGrant: makeAllowlistGrant([WH_A1]),
    locationNodes: [legacyLoc],
    stockLocationRecords: [legacyRec],
  });
  assert.equal(denied.allowed, false);
  assert.equal(
    denied.issues.filter((i) => i.code === SecurityIsolationErrorCode.LegacyAccessUnconfigured).length,
    2,
  );

  const optedIn = evaluateP373TenantAndAccessScope({
    principal: makePrincipal(),
    tenantContext: makeTenantContext(),
    targetTenantId: TENANT_A,
    requiredPermission: WAREHOUSE_PERMISSIONS.READ,
    isStateMutating: false,
    warehouseAccessGrant: makeAllowlistGrant([WH_A1]),
    allowLegacyUnassignedAccess: true,
    locationNodes: [legacyLoc],
    stockLocationRecords: [legacyRec],
  });
  assert.equal(optedIn.allowed, true);

  // Even when opted in, cross-tenant legacy_unassigned is ALWAYS rejected
  const crossTenantLegacy = evaluateP373TenantAndAccessScope({
    principal: makePrincipal(),
    tenantContext: makeTenantContext(),
    targetTenantId: TENANT_A,
    requiredPermission: WAREHOUSE_PERMISSIONS.READ,
    isStateMutating: false,
    warehouseAccessGrant: makeAllowlistGrant([WH_A1]),
    allowLegacyUnassignedAccess: true,
    locationNodes: [makeLegacyNode(TENANT_B)],
  });
  assert.equal(crossTenantLegacy.allowed, false);
  assert.ok(crossTenantLegacy.issues.some((i) => i.code === SecurityIsolationErrorCode.CrossTenantDenied));
});

// ---------------------------------------------------------------------------
// 5. Cross-Tenant Ownership Checks Across Locations, Assignments & Stock Records
// ---------------------------------------------------------------------------

test('5. detects cross-tenant mismatches across locations, custody assignments, and stock records', () => {
  const crossLoc = makeWarehouseNode(asLocationId('loc-b1'), TENANT_B, WH_B1);
  const crossWhRefLoc = makeWarehouseNode(asLocationId('loc-mixed'), TENANT_A, WH_A1, TENANT_B);
  const badParentChild = evaluateP373TenantAndAccessScope({
    principal: makePrincipal(),
    tenantContext: makeTenantContext(),
    targetTenantId: TENANT_A,
    requiredPermission: WAREHOUSE_PERMISSIONS.READ,
    isStateMutating: false,
    warehouseAccessGrant: makeAllowlistGrant([WH_A1, WH_A2]),
    locationNodes: [
      makeWarehouseNode(LOC_WH_A1, TENANT_A, WH_A1),
      makeQuarantineNode(LOC_QUAR_A1, LOC_WH_A1, TENANT_A, WH_A2),
    ],
  });
  assert.equal(badParentChild.allowed, false);
  assert.ok(badParentChild.issues.some((i) => i.code === SecurityIsolationErrorCode.OwnershipConflict));

  const badLocs = evaluateP373TenantAndAccessScope({
    principal: makePrincipal(),
    tenantContext: makeTenantContext(),
    targetTenantId: TENANT_A,
    requiredPermission: WAREHOUSE_PERMISSIONS.READ,
    isStateMutating: false,
    warehouseAccessGrant: makeAllowlistGrant([WH_A1]),
    locationNodes: [crossLoc, crossWhRefLoc],
  });
  assert.equal(badLocs.allowed, false);
  assert.ok(badLocs.issues.some((i) => i.field === 'tenantId' && i.code === SecurityIsolationErrorCode.CrossTenantDenied));
  assert.ok(badLocs.issues.some((i) => i.field === 'warehouse.tenantId' && i.code === SecurityIsolationErrorCode.CrossTenantDenied));

  // Custody assignment with cross-tenant vehicleRef & custodian & driverAssignment
  const badAssignment = makeCustodyAssignment({
    vehicleRef: {
      tenantId: TENANT_B,
      vehicleRefId: asVehicleRefId('veh-b1'),
      vehicleCode: 'VEH-B1',
    },
    driverAssignment: {
      assignmentRefId: 'da-b1' as CustodyAssignmentRecord['driverAssignment'] extends { assignmentRefId: infer T } | null ? T : never,
      tenantId: TENANT_B,
      driverActorId: 'driver-b1',
      vehicleRefId: asVehicleRefId('veh-b1'),
      assignmentStatus: 'assigned',
      validFrom: null,
      validUntil: null,
    },
  });
  const badAssignRes = evaluateP373TenantAndAccessScope({
    principal: makePrincipal(),
    tenantContext: makeTenantContext(),
    targetTenantId: TENANT_A,
    requiredPermission: WAREHOUSE_PERMISSIONS.READ,
    isStateMutating: false,
    warehouseAccessGrant: makeAllowlistGrant([WH_A1]),
    custodyAssignments: [badAssignment],
  });
  assert.equal(badAssignRes.allowed, false);
  assert.ok(badAssignRes.issues.some((i) => i.code === SecurityIsolationErrorCode.VehicleTenantMismatch));
  assert.ok(badAssignRes.issues.some((i) => i.field === 'driverAssignment.tenantId' && i.code === SecurityIsolationErrorCode.CrossTenantDenied));

  // Stock record with cross-tenant position & custodyLink.vehicleRef
  const badStockRec = makeStockRecord({
    position: {
      trackingMode: 'non_batch',
      tenantId: TENANT_B,
      productId: asProductId('prod-1'),
      baseUnitId: asUnitId('unit-box'),
      batchId: null,
      expiryDate: null,
    },
    custodyLink: {
      custodyAssignmentId: CA_A1,
      custodyRecordId: null,
      custodyChainId: null,
      custodyStage: CustodyStage.StagedAtOrigin,
      custodian: {
        kind: 'human_actor',
        tenantId: TENANT_B,
        custodianRefId: asCustodianRefId('cust-b1'),
        actorId: 'actor-b1',
        displayName: 'Bravo Custodian',
      },
      vehicleRef: {
        tenantId: TENANT_B,
        vehicleRefId: asVehicleRefId('veh-b1'),
        vehicleCode: 'VEH-B1',
      },
      evidenceRefs: [],
    },
  });
  const badStockRes = evaluateP373TenantAndAccessScope({
    principal: makePrincipal(),
    tenantContext: makeTenantContext(),
    targetTenantId: TENANT_A,
    requiredPermission: WAREHOUSE_PERMISSIONS.READ,
    isStateMutating: false,
    warehouseAccessGrant: makeAllowlistGrant([WH_A1]),
    stockLocationRecords: [badStockRec],
  });
  assert.equal(badStockRes.allowed, false);
  assert.ok(badStockRes.issues.some((i) => i.field === 'position.tenantId' && i.code === SecurityIsolationErrorCode.CrossTenantDenied));
  assert.ok(badStockRes.issues.some((i) => i.field === 'custodyLink.custodian.tenantId' && i.code === SecurityIsolationErrorCode.CrossTenantDenied));
  assert.ok(badStockRes.issues.some((i) => i.code === SecurityIsolationErrorCode.VehicleTenantMismatch));
});

// ---------------------------------------------------------------------------
// 6. NOTE-EFR-01 Defensive Guard on ExclusiveCustodyClaim
// ---------------------------------------------------------------------------

test('6. NOTE-EFR-01 guard rejects cross-tenant vehicleRef even on non-vehicle ExclusiveCustodyClaim locations', () => {
  const claimWithCrossTenantVehicle = makeExclusiveClaim({
    tenantId: TENANT_A,
    location: {
      kind: 'origin_warehouse',
      warehouse: { tenantId: TENANT_A, warehouseId: WH_A1 },
    },
    vehicleRef: {
      tenantId: TENANT_B,
      vehicleRefId: asVehicleRefId('veh-b1'),
      vehicleCode: 'VEH-B1',
    },
  });

  const claimCrossTransit = makeExclusiveClaim({
    claimId: asExclusiveCustodyClaimId('claim-a2'),
    location: {
      kind: 'in_transit',
      tenantId: TENANT_B,
      transitRefId: asTransitRefId('transit-1'),
      manifestId: asDispatchManifestId('man-1'),
    },
  });

  const claimUnauthorizedWh = makeExclusiveClaim({
    claimId: asExclusiveCustodyClaimId('claim-a3'),
    location: {
      kind: 'destination_warehouse',
      warehouse: { tenantId: TENANT_A, warehouseId: WH_A2 },
    },
  });

  const res = evaluateP373TenantAndAccessScope({
    principal: makePrincipal(),
    tenantContext: makeTenantContext(),
    targetTenantId: TENANT_A,
    requiredPermission: WAREHOUSE_PERMISSIONS.READ,
    isStateMutating: false,
    warehouseAccessGrant: makeAllowlistGrant([WH_A1]),
    exclusiveClaims: [claimWithCrossTenantVehicle, claimCrossTransit, claimUnauthorizedWh],
  });

  assert.equal(res.allowed, false);
  assert.ok(
    res.issues.some(
      (i) =>
        i.recordId === 'claim-a1' &&
        i.code === SecurityIsolationErrorCode.VehicleTenantMismatch &&
        i.field === 'vehicleRef.tenantId',
    ),
  );
  assert.ok(
    res.issues.some(
      (i) =>
        i.recordId === 'claim-a2' &&
        i.code === SecurityIsolationErrorCode.CrossTenantDenied &&
        i.field === 'location.tenantId',
    ),
  );
  assert.ok(
    res.issues.some(
      (i) =>
        i.recordId === 'claim-a3' &&
        i.code === SecurityIsolationErrorCode.WarehouseAccessDenied &&
        i.warehouseId === WH_A2,
    ),
  );
});

// ---------------------------------------------------------------------------
// 7. Disposition Snapshots Tenant Isolation & Composite Identity Uniqueness
// ---------------------------------------------------------------------------

test('7. rejects cross-tenant and duplicate disposition snapshots while keeping distinct batches separate', () => {
  const snapA = makeDispositionSnapshot();
  const snapOtherBatch = makeDispositionSnapshot({
    position: {
      trackingMode: 'batch_tracked',
      transferLineId: snapA.position.transferLineId,
      allocationId: snapA.position.allocationId,
      productId: snapA.position.productId,
      baseUnitId: snapA.position.baseUnitId,
      batchId: asBatchId('batch-2'),
      expiryDate: '2027-06-30',
    },
  });
  const okRes = evaluateP373TenantAndAccessScope({
    principal: makePrincipal(),
    tenantContext: makeTenantContext(),
    targetTenantId: TENANT_A,
    requiredPermission: WAREHOUSE_PERMISSIONS.READ,
    isStateMutating: false,
    warehouseAccessGrant: makeAllowlistGrant([WH_A1]),
    dispositionSnapshots: [snapA, snapOtherBatch],
  });
  assert.equal(okRes.allowed, true);
  assert.equal(okRes.checkedCounts.dispositionSnapshots, 2);

  const badRes = evaluateP373TenantAndAccessScope({
    principal: makePrincipal(),
    tenantContext: makeTenantContext(),
    targetTenantId: TENANT_A,
    requiredPermission: WAREHOUSE_PERMISSIONS.READ,
    isStateMutating: false,
    warehouseAccessGrant: makeAllowlistGrant([WH_A1]),
    dispositionSnapshots: [
      snapA,
      snapA,
      makeDispositionSnapshot({ tenantId: TENANT_B, revision: 2 }),
    ],
  });
  assert.equal(badRes.allowed, false);
  assert.ok(badRes.issues.some((i) => i.code === SecurityIsolationErrorCode.DuplicateId));
  assert.ok(badRes.issues.some((i) => i.code === SecurityIsolationErrorCode.CrossTenantDenied));
});

// ---------------------------------------------------------------------------
// 8. Adversarial Malformed Inputs, Class Instances, Unknown Fields, __proto__
// ---------------------------------------------------------------------------

test('8. malformed, class-instance, null, unknown-field, and own __proto__ inputs fail closed with zero throws', () => {
  class FakeRequest {}
  class FakeRecord {}

  const protoAttack = Object.defineProperty(
    {
      principal: makePrincipal(),
      tenantContext: makeTenantContext(),
      targetTenantId: TENANT_A,
      requiredPermission: WAREHOUSE_PERMISSIONS.READ,
      isStateMutating: false,
      warehouseAccessGrant: makeAllowlistGrant(),
    },
    '__proto__',
    { value: { admin: true }, enumerable: true },
  );

  const malformedCases: readonly unknown[] = [
    undefined,
    null,
    'invalid',
    42,
    [],
    new Date(),
    new FakeRequest(),
    protoAttack,
    {
      principal: new FakeRecord(),
      tenantContext: null,
      targetTenantId: '',
      requiredPermission: 'bogus',
      isStateMutating: 'false',
      warehouseAccessGrant: new Date(),
      locationNodes: [null, new FakeRecord()],
      custodyAssignments: [undefined, 'bad'],
      stockLocationRecords: [42, null],
      exclusiveClaims: [null, new FakeRecord(), { claimId: 'x', position: null, custodian: null, location: null }],
      dispositionSnapshots: [null, { transferId: 't1', position: null, revision: -1 }],
    },
  ];

  for (const input of malformedCases) {
    const res = evaluateP373TenantAndAccessScope(input);
    assert.equal(res.allowed, false);
    assert.equal(res.outcome, 'denied');
    assert.ok(res.issues.length > 0);
  }

  // Null-prototype plain objects are accepted cleanly
  const nullProtoRequest = Object.create(null);
  nullProtoRequest.principal = makePrincipal();
  nullProtoRequest.tenantContext = makeTenantContext();
  nullProtoRequest.targetTenantId = TENANT_A;
  nullProtoRequest.requiredPermission = WAREHOUSE_PERMISSIONS.READ;
  nullProtoRequest.isStateMutating = false;
  nullProtoRequest.warehouseAccessGrant = makeAllowlistGrant();

  const nullProtoRes = evaluateP373TenantAndAccessScope(nullProtoRequest);
  assert.equal(nullProtoRes.allowed, true);
});

// ---------------------------------------------------------------------------
// 9. Focused Single-Record Helpers
// ---------------------------------------------------------------------------

test('9. focused tenant-scoped reference helpers fail closed on malformed options, cross-tenant, and null allowlist', () => {
  assert.equal(validateTenantScopedLocationReference(makeWarehouseNode(), null as never).valid, false);
  assert.equal(
    validateTenantScopedLocationReference(makeWarehouseNode(), {
      targetTenantId: TENANT_A,
      allowedWarehouseIds: null,
    }).valid,
    false,
  );
  assert.equal(
    validateTenantScopedLocationReference(makeWarehouseNode(), {
      targetTenantId: TENANT_A,
      allowedWarehouseIds: [WH_A1],
    }).valid,
    true,
  );

  assert.equal(
    validateTenantScopedCustodyAssignmentReference(makeCustodyAssignment(), {
      targetTenantId: TENANT_B,
    }).valid,
    false,
  );
  assert.equal(
    validateTenantScopedCustodyAssignmentReference(makeCustodyAssignment(), {
      targetTenantId: TENANT_A,
      locationNode: makeWarehouseNode(),
      allowedWarehouseIds: [WH_A1],
    }).valid,
    true,
  );

  assert.equal(
    validateTenantScopedStockLocationRecordReference(makeStockRecord(), {
      targetTenantId: TENANT_B,
    }).valid,
    false,
  );
  assert.equal(
    validateTenantScopedStockLocationRecordReference(makeStockRecord(), {
      targetTenantId: TENANT_A,
      locationNode: makeWarehouseNode(),
      custodyAssignment: makeCustodyAssignment(),
      allowedWarehouseIds: [WH_A1],
    }).valid,
    true,
  );
});

// ---------------------------------------------------------------------------
// 10. Honest Tracking, Barrel Export & Static Purity Guard
// ---------------------------------------------------------------------------

test('10. preserves honest open upstream tracking, barrel exports, and pure runtime constraints', () => {
  assert.equal(UNRESOLVED_SECURITY_TENANT_POLICY_DECISIONS.length, 8);
  assert.equal(TRACKED_UPSTREAM_SECURITY_OBSERVATIONS['OBS-ER-05'].status, 'open_deferred_low');
  assert.equal(TRACKED_UPSTREAM_SECURITY_OBSERVATIONS['NOTE-EFR-01'].status, 'open_upstream_in_p372b');
  for (const key of ['OBS-CR-01', 'OBS-CR-02', 'OBS-CR-03', 'OBS-CR-04'] as const) {
    assert.equal(TRACKED_UPSTREAM_SECURITY_OBSERVATIONS.upstreamCR[key].status, 'open_upstream_in_c');
  }
  for (const key of ['OBS-DR-01', 'OBS-DR-02', 'OBS-DR-03', 'OBS-DR-04'] as const) {
    assert.equal(TRACKED_UPSTREAM_SECURITY_OBSERVATIONS.upstreamDR[key].status, 'open_upstream_in_d');
  }

  // Barrel re-exports present
  assert.equal(typeof SharedBarrel.evaluateP373TenantAndAccessScope, 'function');
  assert.equal(typeof SharedBarrel.validateTenantScopedLocationReference, 'function');
  assert.equal(typeof SharedBarrel.validateTenantScopedCustodyAssignmentReference, 'function');
  assert.equal(typeof SharedBarrel.validateTenantScopedStockLocationRecordReference, 'function');

  // Static purity guard on F source (check code lines outside comments)
  const source = readFileSync(resolve('src/shared/securityTenantIsolationContracts.ts'), 'utf8');
  const codeOnly = source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/.*$/gm, '');

  for (const forbidden of [
    'Date.now',
    'Math.random',
    'fetch(',
    'process.env',
    'StockLedgerService',
    'drizzle',
    'prisma',
    'express',
    'localStorage',
    '.localeCompare(',
  ]) {
    assert.equal(
      codeOnly.includes(forbidden),
      false,
      `securityTenantIsolationContracts.ts must not contain "${forbidden}"`,
    );
  }
});
