import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import test from 'node:test';

import * as Shared from '../src/shared/index.ts';
import {
  asBatchId,
  BatchLifecycleStatus,
  ExpiryBoundaryPolicy,
} from '../src/shared/batchInventory.ts';
import { asProductId } from '../src/shared/catalogue.ts';
import { asUnitId } from '../src/shared/catalogueTaxonomy.ts';
import {
  asCustodyAssignmentId,
  validateCustodyAssignmentContext,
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
  asReservationAllocationId,
  asReservationId,
  ReservationAllocationStatus,
  ReservationStatus,
} from '../src/shared/inventoryReservation.ts';
import { InventoryErrorCode } from '../src/shared/inventory.ts';
import {
  asLocationId,
  LocationType,
  validateLocationHierarchy,
  type InTransitLocationNode,
  type LegacyUnassignedLocationNode,
  type LocationHierarchyNode,
  type QuarantineLocationNode,
  type ReceivingInspectionLocationNode,
  type VehicleLocationNode,
  type WarehouseLocationNode,
} from '../src/shared/locationContracts.ts';
import {
  reconcileP373DomainState,
  ReconciliationDiscrepancyCode,
} from '../src/shared/reconciliationDiagnosticContracts.ts';
import { ActorKind } from '../src/shared/security.ts';
import {
  asStockLocationCustodyRecordId,
  validateStockLocationCustodyContext,
  type StockLocationCustodyRecord,
} from '../src/shared/stockLocationCustodyRecords.ts';
import {
  asCustodianRefId,
  asDispatchManifestId,
  asTransferAllocationId,
  asTransferId,
  asTransferLineId,
} from '../src/shared/transferContracts.ts';
import { asDriverAssignmentRefId } from '../src/shared/vanLoadPlanningContracts.ts';
import { asWarehouseId, WAREHOUSE_PERMISSIONS, WarehouseLifecycleStatus } from '../src/shared/warehouse.ts';

// ---------------------------------------------------------------------------
// Shared Pure Integration Fixture Constants
// ---------------------------------------------------------------------------

const TENANT_A = 'tenant-alpha';
const TENANT_B = 'tenant-bravo';
const WH_1 = asWarehouseId('wh-1');
const WH_2 = asWarehouseId('wh-2');
const PROD_1 = asProductId('prod-1');
const PROD_2 = asProductId('prod-2');
const UNIT_EA = asUnitId('unit-ea');
const BATCH_A = asBatchId('batch-a');
const BATCH_B = asBatchId('batch-b');
const BUSINESS_DATE = '2026-12-22';

const NODE_NON_CLAIMS = {
  isPersisted: false as const,
  isWarehouseRegistryRecord: false as const,
  grantsAccess: false as const,
  establishesCustody: false as const,
  establishesStockAvailability: false as const,
};

const ASSIGN_NON_CLAIMS = {
  isPersisted: false as const,
  grantsAccess: false as const,
  establishesPhysicalCustody: false as const,
  establishesStockAvailability: false as const,
  authorizesPosting: false as const,
};

const REC_NON_CLAIMS = {
  isPersisted: false as const,
  isInventoryPosted: false as const,
  isCryptographicallyImmutable: false as const,
  grantsAccess: false as const,
  establishesPhysicalHandover: false as const,
  establishesSellableAvailability: false as const,
};

function makeSecurityCtx(
  tenantId: string,
  allowedWarehouseIds = [WH_1, WH_2],
  allowLegacyUnassignedAccess = false,
) {
  return {
    principal: {
      actorId: 'actor-integ-1',
      actorKind: ActorKind.HumanUser,
      tenantId,
      roleIds: ['role-wh-auditor'],
      permissions: [WAREHOUSE_PERMISSIONS.READ],
    },
    tenantContext: {
      tenantId,
      isolationMode: 'strict_row_scoped' as const,
      source: 'auth_token' as const,
    },
    targetTenantId: tenantId,
    requiredPermission: WAREHOUSE_PERMISSIONS.READ,
    isStateMutating: false,
    allowLegacyUnassignedAccess,
    warehouseAccessGrant: {
      status: 'explicit_allowlist' as const,
      tenantId,
      source: 'server_verified_allowlist' as const,
      allowedWarehouseIds,
      isPersisted: false as const,
      grantsWarehouseAccessByDefault: false as const,
    },
  };
}

function makeEvidence(id: string) {
  return [
    {
      evidenceId: asCustodyEvidenceId(id),
      evidenceType: 'handover_receipt' as const,
      referenceCode: `REF-${id}`,
      verifiedBy: 'actor-integ-1',
      verifiedAt: '2026-12-20T09:00:00Z',
    },
  ];
}

// ---------------------------------------------------------------------------
// 1. Full A -> B -> C -> D -> E -> F -> G Pipeline With All 6 LocationTypes
// ---------------------------------------------------------------------------

test('1. end-to-end A–G pipeline composes all 6 LocationTypes with exact BigInt conservation and non-claims', () => {
  const whNode: WarehouseLocationNode = {
    locationId: asLocationId('loc-wh-1'),
    locationType: LocationType.Warehouse,
    tenantId: TENANT_A,
    parentLocationId: null,
    warehouse: { tenantId: TENANT_A, warehouseId: WH_1 },
    ...NODE_NON_CLAIMS,
  };
  const recvNode: ReceivingInspectionLocationNode = {
    locationId: asLocationId('loc-recv-1'),
    locationType: LocationType.ReceivingInspection,
    tenantId: TENANT_A,
    parentLocationId: whNode.locationId,
    warehouse: { tenantId: TENANT_A, warehouseId: WH_1 },
    bayCode: 'BAY-1',
    ...NODE_NON_CLAIMS,
  };
  const quarNode: QuarantineLocationNode = {
    locationId: asLocationId('loc-quar-1'),
    locationType: LocationType.Quarantine,
    tenantId: TENANT_A,
    parentLocationId: whNode.locationId,
    warehouse: { tenantId: TENANT_A, warehouseId: WH_1 },
    zoneCode: 'Q-1',
    ...NODE_NON_CLAIMS,
  };
  const transitNode: InTransitLocationNode = {
    locationId: asLocationId('loc-transit-1'),
    locationType: LocationType.InTransit,
    tenantId: TENANT_A,
    parentLocationId: null,
    transitRefId: asTransitRefId('trf-ref-1'),
    manifestId: asDispatchManifestId('man-1'),
    ...NODE_NON_CLAIMS,
  };
  const vehicleNode: VehicleLocationNode = {
    locationId: asLocationId('loc-veh-1'),
    locationType: LocationType.Vehicle,
    tenantId: TENANT_A,
    parentLocationId: null,
    vehicleRefId: asVehicleRefId('veh-1'),
    vehicleCode: 'VAN-01',
    ...NODE_NON_CLAIMS,
  };
  const legacyNode: LegacyUnassignedLocationNode = {
    locationId: asLocationId('loc-legacy-1'),
    locationType: LocationType.LegacyUnassigned,
    tenantId: TENANT_A,
    parentLocationId: null,
    scope: 'legacy_unassigned',
    ...NODE_NON_CLAIMS,
  };

  const allNodes: LocationHierarchyNode[] = [
    whNode,
    recvNode,
    quarNode,
    transitNode,
    vehicleNode,
    legacyNode,
  ];

  // Validate A directly
  const aRes = validateLocationHierarchy(allNodes, TENANT_A);
  assert.equal(aRes.valid, true);
  if (!aRes.valid) return;
  assert.equal(aRes.value.isPersisted, false);
  assert.equal(aRes.value.establishesCustody, false);
  assert.equal(aRes.value.establishesStockAvailability, false);

  const humanCustodian = {
    kind: 'human_actor' as const,
    tenantId: TENANT_A,
    custodianRefId: asCustodianRefId('cust-wh-1'),
    actorId: 'actor-wh-1',
    displayName: 'WH Custodian',
  };
  const driverCustodian = {
    kind: 'assigned_driver' as const,
    tenantId: TENANT_A,
    custodianRefId: asCustodianRefId('cust-drv-1'),
    actorId: 'actor-drv-1',
    displayName: 'Van Driver',
    driverAssignmentRef: 'da-1',
  };

  const assignWh: CustodyAssignmentRecord = {
    assignmentId: asCustodyAssignmentId('ca-wh-1'),
    tenantId: TENANT_A,
    locationId: whNode.locationId,
    warehouse: { tenantId: TENANT_A, warehouseId: WH_1 },
    custodian: humanCustodian,
    vehicleRef: null,
    driverAssignment: null,
    custodyStage: CustodyStage.StagedAtOrigin,
    priorAssignmentId: null,
    ...ASSIGN_NON_CLAIMS,
  };
  const assignVeh: CustodyAssignmentRecord = {
    assignmentId: asCustodyAssignmentId('ca-veh-1'),
    tenantId: TENANT_A,
    locationId: vehicleNode.locationId,
    warehouse: null,
    custodian: driverCustodian,
    vehicleRef: {
      tenantId: TENANT_A,
      vehicleRefId: asVehicleRefId('veh-1'),
      vehicleCode: 'VAN-01',
    },
    driverAssignment: {
      assignmentRefId: asDriverAssignmentRefId('da-1'),
      tenantId: TENANT_A,
      driverActorId: 'actor-drv-1',
      vehicleRefId: asVehicleRefId('veh-1'),
      assignmentStatus: 'assigned',
      validFrom: '2026-12-20T00:00:00Z',
      validUntil: '2026-12-31T23:59:59Z',
    },
    custodyStage: CustodyStage.InVehicleCustody,
    priorAssignmentId: null,
    ...ASSIGN_NON_CLAIMS,
  };

  // Validate B directly
  const bRes = validateCustodyAssignmentContext([assignWh, assignVeh], allNodes, TENANT_A);
  assert.equal(bRes.valid, true);
  if (!bRes.valid) return;
  assert.equal(bRes.value.establishesPhysicalCustody, false);

  const posBatchA = {
    trackingMode: 'batch_tracked' as const,
    tenantId: TENANT_A,
    productId: PROD_1,
    baseUnitId: UNIT_EA,
    batchId: BATCH_A,
    expiryDate: '2027-09-30',
  };

  const records: StockLocationCustodyRecord[] = [
    {
      recordId: asStockLocationCustodyRecordId('rec-wh'),
      tenantId: TENANT_A,
      locationId: whNode.locationId,
      warehouseAttribution: { mode: 'attributed', warehouseRef: { tenantId: TENANT_A, warehouseId: WH_1 } },
      position: posBatchA,
      quantity: '10000',
      recordedAt: '2026-12-20T09:00:00Z',
      recordedBy: 'actor-integ-1',
      custodyLink: {
        custodyAssignmentId: assignWh.assignmentId,
        custodyRecordId: asCustodyRecordId('cr-wh'),
        custodyChainId: asCustodyChainId('cc-wh'),
        custodyStage: CustodyStage.StagedAtOrigin,
        custodian: humanCustodian,
        vehicleRef: null,
        evidenceRefs: makeEvidence('ev-wh'),
      },
      transferTrace: null,
      priorRecordId: null,
      ...REC_NON_CLAIMS,
    },
    {
      recordId: asStockLocationCustodyRecordId('rec-recv'),
      tenantId: TENANT_A,
      locationId: recvNode.locationId,
      warehouseAttribution: { mode: 'attributed', warehouseRef: { tenantId: TENANT_A, warehouseId: WH_1 } },
      position: posBatchA,
      quantity: '2000',
      recordedAt: '2026-12-20T09:05:00Z',
      recordedBy: 'actor-integ-1',
      custodyLink: null,
      transferTrace: null,
      priorRecordId: null,
      ...REC_NON_CLAIMS,
    },
    {
      recordId: asStockLocationCustodyRecordId('rec-quar'),
      tenantId: TENANT_A,
      locationId: quarNode.locationId,
      warehouseAttribution: { mode: 'attributed', warehouseRef: { tenantId: TENANT_A, warehouseId: WH_1 } },
      position: posBatchA,
      quantity: '1500',
      recordedAt: '2026-12-20T09:10:00Z',
      recordedBy: 'actor-integ-1',
      custodyLink: null,
      transferTrace: null,
      priorRecordId: null,
      ...REC_NON_CLAIMS,
    },
    {
      recordId: asStockLocationCustodyRecordId('rec-transit'),
      tenantId: TENANT_A,
      locationId: transitNode.locationId,
      warehouseAttribution: null,
      position: posBatchA,
      quantity: '3000',
      recordedAt: '2026-12-20T09:15:00Z',
      recordedBy: 'actor-integ-1',
      custodyLink: null,
      transferTrace: null,
      priorRecordId: null,
      ...REC_NON_CLAIMS,
    },
    {
      recordId: asStockLocationCustodyRecordId('rec-veh'),
      tenantId: TENANT_A,
      locationId: vehicleNode.locationId,
      warehouseAttribution: null,
      position: posBatchA,
      quantity: '4000',
      recordedAt: '2026-12-20T09:20:00Z',
      recordedBy: 'actor-integ-1',
      custodyLink: {
        custodyAssignmentId: assignVeh.assignmentId,
        custodyRecordId: asCustodyRecordId('cr-veh'),
        custodyChainId: asCustodyChainId('cc-veh'),
        custodyStage: CustodyStage.InVehicleCustody,
        custodian: driverCustodian,
        vehicleRef: assignVeh.vehicleRef,
        evidenceRefs: makeEvidence('ev-veh'),
      },
      transferTrace: null,
      priorRecordId: null,
      ...REC_NON_CLAIMS,
    },
    {
      recordId: asStockLocationCustodyRecordId('rec-legacy'),
      tenantId: TENANT_A,
      locationId: legacyNode.locationId,
      warehouseAttribution: { mode: 'legacy_unassigned', warehouseRef: null },
      position: posBatchA,
      quantity: '500',
      recordedAt: '2026-12-20T09:25:00Z',
      recordedBy: 'actor-integ-1',
      custodyLink: null,
      transferTrace: null,
      priorRecordId: null,
      ...REC_NON_CLAIMS,
    },
  ];

  // Validate C directly
  const cRes = validateStockLocationCustodyContext(records, allNodes, {
    expectedTenantId: TENANT_A,
    rawCustodyAssignments: [assignWh, assignVeh],
  });
  assert.equal(cRes.valid, true);
  if (!cRes.valid) return;
  assert.equal(cRes.value.establishesSellableAvailability, false);

  // Full G composition (invoking E -> D -> C -> B -> A and F)
  const reportInput = {
    consistencyInput: {
      expectedTenantId: TENANT_A,
      classificationInput: {
        expectedTenantId: TENANT_A,
        locationNodes: allNodes,
        rawCustodyAssignments: [assignWh, assignVeh],
        records,
        batchEvidence: [
          {
            tenantId: TENANT_A,
            productId: PROD_1,
            baseUnitId: UNIT_EA,
            batchId: BATCH_A,
            lifecycleStatus: BatchLifecycleStatus.Active,
            expiryDate: '2027-09-30',
          },
        ],
        reservationAllocations: [
          {
            tenantId: TENANT_A,
            reservationId: asReservationId('res-1'),
            allocationId: asReservationAllocationId('ralloc-1'),
            reservationStatus: ReservationStatus.Active,
            allocationStatus: ReservationAllocationStatus.Active,
            warehouseScope: 'attributed' as const,
            warehouseId: WH_1,
            trackingMode: 'batch_tracked' as const,
            productId: PROD_1,
            baseUnitId: UNIT_EA,
            batchId: BATCH_A,
            remainingQty: '2500',
          },
        ],
        projectionEvidence: [
          {
            tenantId: TENANT_A,
            warehouseId: WH_1,
            trackingMode: 'batch_tracked' as const,
            productId: PROD_1,
            batchId: BATCH_A,
            freshnessStatus: 'fresh' as const,
            completenessStatus: 'complete' as const,
            ledgerStockBucket: null,
          },
        ],
        warehouseStatuses: [
          {
            tenantId: TENANT_A,
            warehouseId: WH_1,
            status: WarehouseLifecycleStatus.Active,
          },
        ],
        policy: {
          expiryBoundaryPolicy: ExpiryBoundaryPolicy.OnOrAfter,
          expiryTrackingRequired: true,
          nearExpiryThresholdDays: 30,
          businessDate: BUSINESS_DATE,
          allowPreNettedBasis: false as const,
        },
      },
    },
    securityContext: makeSecurityCtx(TENANT_A, [WH_1], true),
  };

  const before = JSON.stringify(reportInput);
  const report = reconcileP373DomainState(reportInput);

  assert.equal(JSON.stringify(reportInput), before, 'caller state must remain unmutated');
  assert.equal(report.securityScopeEvaluated, true);
  assert.equal(report.securityScopeAllowed, true);
  assert.equal(report.conservation.totalObservedQty, '21000');
  assert.equal(report.conservation.locationPartitionSumQty, '21000');
  assert.equal(report.conservation.availabilityPartitionSumQty, '21000');
  assert.equal(report.conservation.locationPartitionConserved, true);
  assert.equal(report.conservation.availabilityPartitionConserved, true);
  assert.equal(report.conservation.conservationVerified, true);
  assert.equal(report.conservation.totalActiveReservedQty, '2500');
  assert.equal(report.doubleCountingDetected, false);
  assert.equal(Object.isFrozen(report), true);
  assert.equal(report.isPersisted, false);
  assert.equal(report.isInventoryPosted, false);
  assert.equal(report.isReconciliationExecuted, false);
  assert.equal(report.authorizesAdjustmentOrWriteOff, false);
  assert.equal(report.grantsAccess, false);
  assert.equal(report.establishesFinalSellablePromise, false);
  assert.equal(report.resolvesUpstreamFindings, false);
  assert.ok(
    report.discrepancies.some(
      (d) => d.code === ReconciliationDiscrepancyCode.LegacyUnassignedPresent,
    ),
    'legacy_unassigned must remain explicitly surfaced',
  );
});

// ---------------------------------------------------------------------------
// 2. Multi-Warehouse, Multi-Batch & Non-Batch Isolation + Order Invariance
// ---------------------------------------------------------------------------

test('2. isolates multi-warehouse, multi-batch, and non-batch stock with byte-identical order invariance', () => {
  const wh1: WarehouseLocationNode = {
    locationId: asLocationId('loc-wh-1'),
    locationType: LocationType.Warehouse,
    tenantId: TENANT_A,
    parentLocationId: null,
    warehouse: { tenantId: TENANT_A, warehouseId: WH_1 },
    ...NODE_NON_CLAIMS,
  };
  const wh2: WarehouseLocationNode = {
    locationId: asLocationId('loc-wh-2'),
    locationType: LocationType.Warehouse,
    tenantId: TENANT_A,
    parentLocationId: null,
    warehouse: { tenantId: TENANT_A, warehouseId: WH_2 },
    ...NODE_NON_CLAIMS,
  };

  const r1: StockLocationCustodyRecord = {
    recordId: asStockLocationCustodyRecordId('r-w1-ba'),
    tenantId: TENANT_A,
    locationId: wh1.locationId,
    warehouseAttribution: { mode: 'attributed', warehouseRef: { tenantId: TENANT_A, warehouseId: WH_1 } },
    position: { trackingMode: 'batch_tracked', tenantId: TENANT_A, productId: PROD_1, baseUnitId: UNIT_EA, batchId: BATCH_A, expiryDate: '2027-08-01' },
    quantity: '5000',
    recordedAt: '2026-12-20T09:00:00Z',
    recordedBy: 'actor-integ-1',
    custodyLink: null,
    transferTrace: null,
    priorRecordId: null,
    ...REC_NON_CLAIMS,
  };
  const r2: StockLocationCustodyRecord = {
    ...r1,
    recordId: asStockLocationCustodyRecordId('r-w1-bb'),
    position: { ...r1.position, trackingMode: 'batch_tracked', batchId: BATCH_B, expiryDate: '2027-12-01' },
    quantity: '7000',
  };
  const r3: StockLocationCustodyRecord = {
    ...r1,
    recordId: asStockLocationCustodyRecordId('r-w2-ba'),
    locationId: wh2.locationId,
    warehouseAttribution: { mode: 'attributed', warehouseRef: { tenantId: TENANT_A, warehouseId: WH_2 } },
    quantity: '3000',
  };
  const r4: StockLocationCustodyRecord = {
    ...r1,
    recordId: asStockLocationCustodyRecordId('r-w1-nb'),
    position: { trackingMode: 'non_batch', tenantId: TENANT_A, productId: PROD_2, baseUnitId: UNIT_EA, batchId: null, expiryDate: null },
    quantity: '4000',
  };

  const common = {
    batchEvidence: [
      { tenantId: TENANT_A, productId: PROD_1, baseUnitId: UNIT_EA, batchId: BATCH_A, lifecycleStatus: BatchLifecycleStatus.Active, expiryDate: '2027-08-01' },
      { tenantId: TENANT_A, productId: PROD_1, baseUnitId: UNIT_EA, batchId: BATCH_B, lifecycleStatus: BatchLifecycleStatus.Active, expiryDate: '2027-12-01' },
    ],
    projectionEvidence: [
      { tenantId: TENANT_A, warehouseId: WH_1, trackingMode: 'batch_tracked' as const, productId: PROD_1, batchId: BATCH_A, freshnessStatus: 'fresh' as const, completenessStatus: 'complete' as const, ledgerStockBucket: null },
      { tenantId: TENANT_A, warehouseId: WH_1, trackingMode: 'batch_tracked' as const, productId: PROD_1, batchId: BATCH_B, freshnessStatus: 'fresh' as const, completenessStatus: 'complete' as const, ledgerStockBucket: null },
      { tenantId: TENANT_A, warehouseId: WH_2, trackingMode: 'batch_tracked' as const, productId: PROD_1, batchId: BATCH_A, freshnessStatus: 'fresh' as const, completenessStatus: 'complete' as const, ledgerStockBucket: null },
      { tenantId: TENANT_A, warehouseId: WH_1, trackingMode: 'non_batch' as const, productId: PROD_2, batchId: null, freshnessStatus: 'fresh' as const, completenessStatus: 'complete' as const, ledgerStockBucket: null },
    ],
    warehouseStatuses: [
      { tenantId: TENANT_A, warehouseId: WH_1, status: WarehouseLifecycleStatus.Active },
      { tenantId: TENANT_A, warehouseId: WH_2, status: WarehouseLifecycleStatus.Active },
    ],
    policy: {
      expiryBoundaryPolicy: ExpiryBoundaryPolicy.OnOrAfter,
      expiryTrackingRequired: true,
      nearExpiryThresholdDays: 30,
      businessDate: BUSINESS_DATE,
      allowPreNettedBasis: false as const,
    },
  };

  const forward = reconcileP373DomainState({
    consistencyInput: {
      expectedTenantId: TENANT_A,
      classificationInput: { expectedTenantId: TENANT_A, locationNodes: [wh1, wh2], records: [r1, r2, r3, r4], ...common },
    },
    securityContext: makeSecurityCtx(TENANT_A, [WH_1, WH_2]),
  });
  const reversed = reconcileP373DomainState({
    consistencyInput: {
      expectedTenantId: TENANT_A,
      classificationInput: {
        expectedTenantId: TENANT_A,
        locationNodes: [wh2, wh1],
        records: [r4, r3, r2, r1],
        ...common,
        batchEvidence: [...common.batchEvidence].reverse(),
        projectionEvidence: [...common.projectionEvidence].reverse(),
        warehouseStatuses: [...common.warehouseStatuses].reverse(),
      },
    },
    securityContext: makeSecurityCtx(TENANT_A, [WH_2, WH_1]),
  });

  assert.equal(JSON.stringify(forward), JSON.stringify(reversed), 'must be byte-identical across permutations');
  assert.equal(forward.conservation.totalObservedQty, '19000');
  assert.equal(forward.consistencySnapshot?.positionReconciliations.length, 4);
  assert.equal(forward.conservation.conservationVerified, true);
});

// ---------------------------------------------------------------------------
// 3. Transfer Disposition Non-Sellable & Cross-Layer NOTE-EFR-01 Block
// ---------------------------------------------------------------------------

test('3. preserves disposition sellableQtyEstablished=false and blocks NOTE-EFR-01 cross-layer in G', () => {
  const wh1: WarehouseLocationNode = {
    locationId: asLocationId('loc-wh-1'),
    locationType: LocationType.Warehouse,
    tenantId: TENANT_A,
    parentLocationId: null,
    warehouse: { tenantId: TENANT_A, warehouseId: WH_1 },
    ...NODE_NON_CLAIMS,
  };
  const rec: StockLocationCustodyRecord = {
    recordId: asStockLocationCustodyRecordId('r-1'),
    tenantId: TENANT_A,
    locationId: wh1.locationId,
    warehouseAttribution: { mode: 'attributed', warehouseRef: { tenantId: TENANT_A, warehouseId: WH_1 } },
    position: { trackingMode: 'batch_tracked', tenantId: TENANT_A, productId: PROD_1, baseUnitId: UNIT_EA, batchId: BATCH_A, expiryDate: '2027-08-01' },
    quantity: '5000',
    recordedAt: '2026-12-20T09:00:00Z',
    recordedBy: 'actor-integ-1',
    custodyLink: null,
    transferTrace: {
      transferId: asTransferId('tr-1'),
      manifestId: asDispatchManifestId('man-1'),
      custodyPosition: {
        trackingMode: 'batch_tracked',
        transferLineId: asTransferLineId('tl-1'),
        allocationId: asTransferAllocationId('ta-1'),
        productId: PROD_1,
        baseUnitId: UNIT_EA,
        batchId: BATCH_A,
        expiryDate: '2027-08-01',
      },
      dispositionBucket: 'accepted',
    },
    priorRecordId: null,
    ...REC_NON_CLAIMS,
  };
  const snap: AllocationDispositionSnapshot = {
    tenantId: TENANT_A,
    transferId: asTransferId('tr-1'),
    manifestId: asDispatchManifestId('man-1'),
    position: rec.transferTrace!.custodyPosition,
    dispatchedQty: '5000',
    revision: 1,
    buckets: {
      in_transit_unreceived: '0',
      received_pending_inspection: '0',
      accepted: '5000',
      quarantined: '0',
      rejected_pending_return: '0',
      returned_verified_origin: '0',
      confirmed_loss: '0',
    },
    nonSellableReceivedQty: '0',
    acceptedPendingAvailabilityQty: '5000',
    sellableQtyEstablished: false,
    excessDiscrepancies: [],
    discrepancies: [],
    history: [],
  };
  const claimWithForeignVehicle: ExclusiveCustodyClaim = {
    claimId: asExclusiveCustodyClaimId('claim-foreign-veh'),
    tenantId: TENANT_A,
    transferId: asTransferId('tr-1'),
    position: rec.transferTrace!.custodyPosition,
    custodian: {
      kind: 'human_actor',
      tenantId: TENANT_A,
      custodianRefId: asCustodianRefId('cust-1'),
      actorId: 'actor-1',
      displayName: 'Alpha Custodian',
    },
    location: {
      kind: 'origin_warehouse',
      warehouse: { tenantId: TENANT_A, warehouseId: WH_1 },
    },
    vehicleRef: {
      tenantId: TENANT_B,
      vehicleRefId: asVehicleRefId('veh-b'),
      vehicleCode: 'VEH-B',
    },
    claimedQty: '5000',
    exclusive: true,
    custodyRecordId: asCustodyRecordId('cr-1'),
  };

  const report = reconcileP373DomainState({
    consistencyInput: {
      expectedTenantId: TENANT_A,
      classificationInput: {
        expectedTenantId: TENANT_A,
        locationNodes: [wh1],
        records: [rec],
        policy: {
          expiryBoundaryPolicy: ExpiryBoundaryPolicy.OnOrAfter,
          expiryTrackingRequired: true,
          nearExpiryThresholdDays: 30,
          businessDate: BUSINESS_DATE,
          allowPreNettedBasis: false,
        },
      },
      dispositionSnapshots: [snap],
      exclusiveClaims: [claimWithForeignVehicle],
    },
    securityContext: makeSecurityCtx(TENANT_A, [WH_1]),
  });

  assert.equal(report.status, 'blocked_security_or_invalid_input');
  assert.equal(report.establishesFinalSellablePromise, false);
  assert.ok(
    report.discrepancies.some(
      (d) =>
        d.code === ReconciliationDiscrepancyCode.VehicleTenantMismatch &&
        d.sourceLayer === 'P3.7.3-F',
    ),
  );
});

// ---------------------------------------------------------------------------
// 4. Multi-Tenant Colliding-ID Isolation Across Combined A–G Pipeline
// ---------------------------------------------------------------------------

test('4. colliding IDs across tenant-alpha and tenant-bravo stay strictly isolated and fail closed on mixing', () => {
  const makeTenantState = (tenantId: string) => ({
    locationNodes: [
      {
        locationId: asLocationId('loc-same'),
        locationType: LocationType.Warehouse as const,
        tenantId,
        parentLocationId: null,
        warehouse: { tenantId, warehouseId: WH_1 },
        ...NODE_NON_CLAIMS,
      },
    ],
    records: [
      {
        recordId: asStockLocationCustodyRecordId('rec-same'),
        tenantId,
        locationId: asLocationId('loc-same'),
        warehouseAttribution: { mode: 'attributed' as const, warehouseRef: { tenantId, warehouseId: WH_1 } },
        position: {
          trackingMode: 'batch_tracked' as const,
          tenantId,
          productId: PROD_1,
          baseUnitId: UNIT_EA,
          batchId: BATCH_A,
          expiryDate: '2027-08-01',
        },
        quantity: '1000',
        recordedAt: '2026-12-20T09:00:00Z',
        recordedBy: 'actor-1',
        custodyLink: null,
        transferTrace: null,
        priorRecordId: null,
        ...REC_NON_CLAIMS,
      },
    ],
  });

  const stateA = makeTenantState(TENANT_A);
  const stateB = makeTenantState(TENANT_B);
  const policy = {
    expiryBoundaryPolicy: ExpiryBoundaryPolicy.OnOrAfter,
    expiryTrackingRequired: true,
    nearExpiryThresholdDays: 30,
    businessDate: BUSINESS_DATE,
    allowPreNettedBasis: false as const,
  };

  // Separate tenants succeed independently
  const resA = reconcileP373DomainState({
    consistencyInput: {
      expectedTenantId: TENANT_A,
      classificationInput: { expectedTenantId: TENANT_A, ...stateA, policy },
    },
    securityContext: makeSecurityCtx(TENANT_A, [WH_1]),
  });
  const resB = reconcileP373DomainState({
    consistencyInput: {
      expectedTenantId: TENANT_B,
      classificationInput: { expectedTenantId: TENANT_B, ...stateB, policy },
    },
    securityContext: makeSecurityCtx(TENANT_B, [WH_1]),
  });
  assert.notEqual(resA.status, 'blocked_security_or_invalid_input');
  assert.notEqual(resB.status, 'blocked_security_or_invalid_input');

  // Mixing tenant-bravo record into tenant-alpha MUST block
  const mixed = reconcileP373DomainState({
    consistencyInput: {
      expectedTenantId: TENANT_A,
      classificationInput: {
        expectedTenantId: TENANT_A,
        locationNodes: stateA.locationNodes,
        records: stateB.records,
        policy,
      },
    },
    securityContext: makeSecurityCtx(TENANT_A, [WH_1]),
  });
  assert.equal(mixed.status, 'blocked_security_or_invalid_input');
  assert.equal(mixed.securityScopeAllowed, false);
});

// ---------------------------------------------------------------------------
// 5. Barrel Discoverability, Zero Export Collisions & A–G Purity Audit
// ---------------------------------------------------------------------------

test('5. all A–G contracts are exported cleanly via src/shared/index.ts with zero runtime side effects', () => {
  for (const symbol of [
    // A
    'validateLocationNode',
    'validateLocationHierarchy',
    'getOwningWarehouseId',
    // B
    'validateCustodyAssignment',
    'validateCustodyAssignmentContext',
    // C
    'validateStockLocationCustodyRecord',
    'validateStockLocationCustodyContext',
    // D
    'classifyStockAvailability',
    'TRACKED_UPSTREAM_CR_OBSERVATIONS',
    // E
    'validateCrossLocationStockConsistency',
    'TRACKED_UPSTREAM_DR_OBSERVATIONS',
    // F
    'evaluateP373TenantAndAccessScope',
    'TRACKED_UPSTREAM_SECURITY_OBSERVATIONS',
    // G
    'reconcileP373DomainState',
    'TRACKED_UPSTREAM_RECONCILIATION_OBSERVATIONS',
  ] as const) {
    assert.ok(symbol in Shared, `Missing barrel export: ${symbol}`);
  }

  const agFiles = [
    'src/shared/locationContracts.ts',
    'src/shared/custodyAssignmentContracts.ts',
    'src/shared/stockLocationCustodyRecords.ts',
    'src/shared/availabilityClassificationContracts.ts',
    'src/shared/crossLocationConsistencyContracts.ts',
    'src/shared/securityTenantIsolationContracts.ts',
    'src/shared/reconciliationDiagnosticContracts.ts',
  ];
  const forbiddenTokens = [
    'Date.now',
    'Math.random',
    'fetch(',
    'process.env',
    'StockLedgerService',
    'drizzle',
    'prisma',
    'express',
    'localStorage',
  ];
  for (const file of agFiles) {
    const codeOnly = readFileSync(resolve(file), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\/\/.*$/gm, '');
    for (const token of forbiddenTokens) {
      assert.equal(codeOnly.includes(token), false, `${file} must not contain "${token}"`);
    }
  }
});

// ---------------------------------------------------------------------------
// 6. Governance Guard & Honest Open OBS Continuity
// ---------------------------------------------------------------------------

test('6. WAREHOUSE_POSTING_DISABLED and all inherited OBS/NOTE findings remain honestly open', () => {
  assert.equal(InventoryErrorCode.WarehousePostingDisabled, 'WAREHOUSE_POSTING_DISABLED');

  const obs = Shared.TRACKED_UPSTREAM_RECONCILIATION_OBSERVATIONS;
  for (const k of ['OBS-CR-01', 'OBS-CR-02', 'OBS-CR-03', 'OBS-CR-04'] as const) {
    assert.equal(obs.upstreamCR[k].status, 'open_upstream_in_c');
  }
  for (const k of ['OBS-DR-01', 'OBS-DR-02', 'OBS-DR-03', 'OBS-DR-04'] as const) {
    assert.equal(obs.upstreamDR[k].status, 'open_upstream_in_d');
  }
  assert.equal(obs['OBS-ER-05'].status, 'open_deferred_low');
  assert.equal(obs['NOTE-EFR-01'].status, 'open_upstream_in_p372b');
});
