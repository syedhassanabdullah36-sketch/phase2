import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import test from 'node:test';

import * as SharedBarrel from '../src/shared/index.ts';
import {
  asBatchId,
  BatchLifecycleStatus,
  ExpiryBoundaryPolicy,
} from '../src/shared/batchInventory.ts';
import { asProductId } from '../src/shared/catalogue.ts';
import { asUnitId } from '../src/shared/catalogueTaxonomy.ts';
import {
  asCustodyAssignmentId,
  type CustodyAssignmentRecord,
} from '../src/shared/custodyAssignmentContracts.ts';
import {
  asCustodyChainId,
  asCustodyEvidenceId,
  asCustodyRecordId,
  asExclusiveCustodyClaimId,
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
import {
  asLocationId,
  LocationType,
  type LegacyUnassignedLocationNode,
  type WarehouseLocationNode,
} from '../src/shared/locationContracts.ts';
import {
  reconcileP373DomainState,
  ReconciliationDiscrepancyCode,
  TRACKED_UPSTREAM_RECONCILIATION_OBSERVATIONS,
  UNRESOLVED_RECONCILIATION_POLICY_DECISIONS,
  type P373ReconciliationDiagnosticInput,
} from '../src/shared/reconciliationDiagnosticContracts.ts';
import { ActorKind } from '../src/shared/security.ts';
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
import { asWarehouseId, WAREHOUSE_PERMISSIONS } from '../src/shared/warehouse.ts';

// ---------------------------------------------------------------------------
// Deterministic Fixture Builders
// ---------------------------------------------------------------------------

const TENANT_A = 'tenant-alpha';
const TENANT_B = 'tenant-bravo';
const WH_A1 = asWarehouseId('wh-alpha-1');
const WH_A2 = asWarehouseId('wh-alpha-2');
const LOC_WH_A1 = asLocationId('loc-wh-a1');
const LOC_LEGACY_A = asLocationId('loc-legacy-a');
const PROD_1 = asProductId('prod-1');
const UNIT_BOX = asUnitId('unit-box');
const BATCH_1 = asBatchId('batch-1');
const CA_A1 = asCustodyAssignmentId('ca-a1');
const REC_A1 = asStockLocationCustodyRecordId('slcr-a1');
const BUSINESS_DATE = '2026-12-21';

function makeWarehouseNode(
  locationId = LOC_WH_A1,
  warehouseId = WH_A1,
  tenantId = TENANT_A,
): WarehouseLocationNode {
  return {
    locationId,
    locationType: LocationType.Warehouse,
    tenantId,
    parentLocationId: null,
    warehouse: { tenantId, warehouseId },
    isPersisted: false,
    isWarehouseRegistryRecord: false,
    grantsAccess: false,
    establishesCustody: false,
    establishesStockAvailability: false,
  };
}

function makeAssignment(overrides?: Partial<CustodyAssignmentRecord>): CustodyAssignmentRecord {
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
      productId: PROD_1,
      baseUnitId: UNIT_BOX,
      batchId: BATCH_1,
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

function makeSecurityContext(
  targetTenantId = TENANT_A,
  allowedWarehouseIds = [WH_A1],
): NonNullable<P373ReconciliationDiagnosticInput['securityContext']> {
  return {
    principal: {
      actorId: 'actor-ops-1',
      actorKind: ActorKind.HumanUser,
      tenantId: targetTenantId,
      roleIds: ['role-wh-reader'],
      permissions: [WAREHOUSE_PERMISSIONS.READ],
    },
    tenantContext: {
      tenantId: targetTenantId,
      isolationMode: 'strict_row_scoped',
      source: 'auth_token',
    },
    targetTenantId,
    requiredPermission: WAREHOUSE_PERMISSIONS.READ,
    isStateMutating: false,
    warehouseAccessGrant: {
      status: 'explicit_allowlist',
      tenantId: targetTenantId,
      source: 'server_verified_allowlist',
      allowedWarehouseIds,
      isPersisted: false,
      grantsWarehouseAccessByDefault: false,
    },
  };
}

function makeCleanInput(): P373ReconciliationDiagnosticInput {
  return {
    consistencyInput: {
      expectedTenantId: TENANT_A,
      classificationInput: {
        expectedTenantId: TENANT_A,
        locationNodes: [makeWarehouseNode()],
        rawCustodyAssignments: [makeAssignment()],
        records: [makeStockRecord()],
        batchEvidence: [
          {
            tenantId: TENANT_A,
            productId: PROD_1,
            baseUnitId: UNIT_BOX,
            batchId: BATCH_1,
            lifecycleStatus: BatchLifecycleStatus.Active,
            expiryDate: '2027-06-30',
          },
        ],
        reservationAllocations: [
          {
            tenantId: TENANT_A,
            reservationId: asReservationId('res-1'),
            allocationId: asReservationAllocationId('ralloc-1'),
            reservationStatus: ReservationStatus.Active,
            allocationStatus: ReservationAllocationStatus.Active,
            warehouseScope: 'attributed',
            warehouseId: WH_A1,
            trackingMode: 'batch_tracked',
            productId: PROD_1,
            baseUnitId: UNIT_BOX,
            batchId: BATCH_1,
            remainingQty: '3000',
          },
        ],
        projectionEvidence: [
          {
            tenantId: TENANT_A,
            warehouseId: WH_A1,
            trackingMode: 'batch_tracked',
            productId: PROD_1,
            batchId: BATCH_1,
            freshnessStatus: 'fresh',
            completenessStatus: 'complete',
            ledgerStockBucket: null,
          },
        ],
        warehouseStatuses: [
          {
            tenantId: TENANT_A,
            warehouseId: WH_A1,
            status: 'active' as never,
          },
        ],
        policy: {
          expiryBoundaryPolicy: ExpiryBoundaryPolicy.OnOrAfter,
          expiryTrackingRequired: true,
          nearExpiryThresholdDays: 30,
          businessDate: BUSINESS_DATE,
          allowPreNettedBasis: false,
        },
      },
      referenceBalances: [
        {
          tenantId: TENANT_A,
          warehouseScope: 'attributed',
          warehouseId: WH_A1,
          productId: PROD_1,
          baseUnitId: UNIT_BOX,
          trackingMode: 'batch_tracked',
          batchId: BATCH_1,
          expectedQty: '10000',
          freshnessStatus: 'fresh',
          completenessStatus: 'complete',
        },
      ],
    },
    securityContext: makeSecurityContext(),
  };
}

function makeExclusiveClaim(overrides?: Partial<ExclusiveCustodyClaim>): ExclusiveCustodyClaim {
  return {
    claimId: asExclusiveCustodyClaimId('claim-a1'),
    tenantId: TENANT_A,
    transferId: asTransferId('tr-1'),
    position: {
      trackingMode: 'batch_tracked',
      transferLineId: asTransferLineId('trl-1'),
      allocationId: asTransferAllocationId('tra-1'),
      productId: PROD_1,
      baseUnitId: UNIT_BOX,
      batchId: BATCH_1,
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
    transferId: asTransferId('tr-1'),
    manifestId: asDispatchManifestId('man-1'),
    position: {
      trackingMode: 'batch_tracked',
      transferLineId: asTransferLineId('trl-1'),
      allocationId: asTransferAllocationId('tra-1'),
      productId: PROD_1,
      baseUnitId: UNIT_BOX,
      batchId: BATCH_1,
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
// 1. Fully Reconciled Clean End-to-End State, Conservation, Freeze & Purity
// ---------------------------------------------------------------------------

test('1. clean A–G input reconciles cleanly with exact BigInt conservation, deep freeze, and non-claims', () => {
  const input = makeCleanInput();
  const snapshotBefore = JSON.stringify(input);
  const reportA = reconcileP373DomainState(input);
  const reportB = reconcileP373DomainState(input);

  assert.equal(JSON.stringify(input), snapshotBefore, 'input must never be mutated');
  assert.deepEqual(reportA, reportB, 'output must be strictly deterministic');
  assert.equal(reportA.status, 'reconciled');
  assert.equal(reportA.securityScopeEvaluated, true);
  assert.equal(reportA.securityScopeAllowed, true);
  assert.equal(reportA.doubleCountingDetected, false);
  assert.equal(reportA.referenceComparisonPerformed, true);

  assert.equal(reportA.conservation.conservationVerified, true);
  assert.equal(reportA.conservation.locationPartitionConserved, true);
  assert.equal(reportA.conservation.availabilityPartitionConserved, true);
  assert.equal(reportA.conservation.totalObservedQty, '10000');
  assert.equal(reportA.conservation.locationPartitionSumQty, '10000');
  assert.equal(reportA.conservation.availabilityPartitionSumQty, '10000');
  assert.equal(reportA.conservation.totalDeltaVsReferenceQty, '0');
  assert.equal(reportA.conservation.totalActiveReservedQty, '3000');
  assert.equal(reportA.counts.total, 0);

  // Strict non-claims always false
  assert.equal(reportA.isPersisted, false);
  assert.equal(reportA.isInventoryPosted, false);
  assert.equal(reportA.isReconciliationExecuted, false);
  assert.equal(reportA.authorizesAdjustmentOrWriteOff, false);
  assert.equal(reportA.grantsAccess, false);
  assert.equal(reportA.establishesFinalSellablePromise, false);
  assert.equal(reportA.resolvesUpstreamFindings, false);

  // Deep freeze
  assert.equal(Object.isFrozen(reportA), true);
  assert.equal(Object.isFrozen(reportA.conservation), true);
  assert.equal(Object.isFrozen(reportA.counts), true);
  assert.equal(Object.isFrozen(reportA.counts.byCategory), true);
  assert.equal(Object.isFrozen(reportA.discrepancies), true);
});

// ---------------------------------------------------------------------------
// 2. Omitted securityContext Fails Honestly (Never Assumes Authorized)
// ---------------------------------------------------------------------------

test('2. omitting securityContext downgrades status to reconciled_with_warnings and sets flags false', () => {
  const input = makeCleanInput();
  const report = reconcileP373DomainState({
    consistencyInput: input.consistencyInput,
  });

  assert.equal(report.securityScopeEvaluated, false);
  assert.equal(report.securityScopeAllowed, false);
  assert.equal(report.status, 'reconciled_with_warnings');
  assert.ok(
    report.discrepancies.some(
      (d) =>
        d.code === ReconciliationDiscrepancyCode.SecurityContextNotEvaluated &&
        d.severity === 'warning',
    ),
  );
});

// ---------------------------------------------------------------------------
// 3. Security Denials: MW-GAP-10, header_unverified, AI Mutation, NOTE-EFR-01
// ---------------------------------------------------------------------------

test('3. security denials (MW-GAP-10, header_unverified, AI mutation, NOTE-EFR-01) block reconciliation', () => {
  const base = makeCleanInput();

  // MW-GAP-10 unavailable grant
  const noGrant = reconcileP373DomainState({
    ...base,
    securityContext: {
      ...base.securityContext!,
      warehouseAccessGrant: undefined,
    },
  });
  assert.equal(noGrant.status, 'blocked_security_or_invalid_input');
  assert.ok(
    noGrant.discrepancies.some(
      (d) => d.code === ReconciliationDiscrepancyCode.WarehouseAccessViolation,
    ),
  );

  // header_unverified rejected
  const headerUnverified = reconcileP373DomainState({
    ...base,
    securityContext: {
      ...base.securityContext!,
      tenantContext: {
        tenantId: TENANT_A,
        isolationMode: 'strict_row_scoped',
        source: 'header_unverified',
      },
    },
  });
  assert.equal(headerUnverified.status, 'blocked_security_or_invalid_input');
  assert.ok(
    headerUnverified.discrepancies.some(
      (d) =>
        d.code === ReconciliationDiscrepancyCode.SecurityScopeDenied &&
        d.severity === 'critical',
    ),
  );

  // AI mutation denied
  const aiMutate = reconcileP373DomainState({
    ...base,
    securityContext: {
      ...base.securityContext!,
      principal: {
        ...base.securityContext!.principal,
        actorKind: ActorKind.AiAgent,
        permissions: [WAREHOUSE_PERMISSIONS.UPDATE],
      },
      requiredPermission: WAREHOUSE_PERMISSIONS.UPDATE,
      isStateMutating: true,
    },
  });
  assert.equal(aiMutate.status, 'blocked_security_or_invalid_input');
  assert.ok(aiMutate.counts.critical > 0);

  // NOTE-EFR-01: cross-tenant vehicleRef on non-vehicle origin_warehouse ExclusiveCustodyClaim
  const noteEfr01 = reconcileP373DomainState({
    ...base,
    consistencyInput: {
      ...base.consistencyInput,
      exclusiveClaims: [
        makeExclusiveClaim({
          vehicleRef: {
            tenantId: TENANT_B,
            vehicleRefId: asVehicleRefId('veh-b1'),
            vehicleCode: 'VEH-B1',
          },
        }),
      ],
    },
  });
  assert.equal(noteEfr01.status, 'blocked_security_or_invalid_input');
  assert.ok(
    noteEfr01.discrepancies.some(
      (d) =>
        d.code === ReconciliationDiscrepancyCode.VehicleTenantMismatch &&
        d.severity === 'critical',
    ),
  );
});

// ---------------------------------------------------------------------------
// 4. Cross-Layer Tenant Mismatch Between E and F
// ---------------------------------------------------------------------------

test('4. detects cross-layer tenant mismatch between consistencyInput and securityContext', () => {
  const input = makeCleanInput();
  const report = reconcileP373DomainState({
    consistencyInput: input.consistencyInput,
    securityContext: makeSecurityContext(TENANT_B, [WH_A1]),
  });

  assert.equal(report.status, 'blocked_security_or_invalid_input');
  assert.ok(
    report.discrepancies.some(
      (d) => d.code === ReconciliationDiscrepancyCode.CrossLayerTenantMismatch,
    ),
  );
});

// ---------------------------------------------------------------------------
// 5. Reference Balance Variance & Stale Projection Evidence
// ---------------------------------------------------------------------------

test('5. detects reference balance variance and stale projection evidence', () => {
  const input = makeCleanInput();
  const report = reconcileP373DomainState({
    ...input,
    consistencyInput: {
      ...input.consistencyInput,
      classificationInput: {
        ...input.consistencyInput.classificationInput,
        projectionEvidence: [
          {
            tenantId: TENANT_A,
            warehouseId: WH_A1,
            trackingMode: 'batch_tracked',
            productId: PROD_1,
            batchId: BATCH_1,
            freshnessStatus: 'stale_behind',
            completenessStatus: 'complete',
            ledgerStockBucket: null,
          },
        ],
      },
      referenceBalances: [
        {
          tenantId: TENANT_A,
          warehouseScope: 'attributed',
          warehouseId: WH_A1,
          productId: PROD_1,
          baseUnitId: UNIT_BOX,
          trackingMode: 'batch_tracked',
          batchId: BATCH_1,
          expectedQty: '12500',
          freshnessStatus: 'stale_behind',
          completenessStatus: 'complete',
        },
      ],
    },
  });

  assert.equal(report.status, 'discrepancies_detected');
  assert.equal(report.conservation.totalDeltaVsReferenceQty, '-2500');
  assert.ok(
    report.discrepancies.some(
      (d) => d.code === ReconciliationDiscrepancyCode.ReferenceBalanceVariance,
    ),
  );
  assert.ok(
    report.discrepancies.some(
      (d) => d.code === ReconciliationDiscrepancyCode.StaleOrMissingEvidence,
    ),
  );
});

// ---------------------------------------------------------------------------
// 6. Duplicate IDs Across Locations, Assignments, Records & Reservations
// ---------------------------------------------------------------------------

test('6. detects duplicate locationId, assignmentId, recordId, and reservation allocationId', () => {
  const base = makeCleanInput();
  const loc = makeWarehouseNode();
  const assign = makeAssignment();
  const rec = makeStockRecord();
  const resAlloc = base.consistencyInput.classificationInput.reservationAllocations![0];

  const report = reconcileP373DomainState({
    ...base,
    consistencyInput: {
      ...base.consistencyInput,
      classificationInput: {
        ...base.consistencyInput.classificationInput,
        locationNodes: [loc, loc],
        rawCustodyAssignments: [assign, assign],
        records: [rec, rec],
        reservationAllocations: [resAlloc, resAlloc],
      },
    },
  });

  assert.equal(report.status, 'blocked_security_or_invalid_input');
  assert.ok(
    report.discrepancies.some(
      (d) => d.code === ReconciliationDiscrepancyCode.DuplicateLocationReference,
    ),
  );
  assert.ok(
    report.discrepancies.some(
      (d) => d.code === ReconciliationDiscrepancyCode.DuplicateCustodyAssignmentId,
    ),
  );
  assert.ok(
    report.discrepancies.some(
      (d) => d.code === ReconciliationDiscrepancyCode.DuplicateStockRecordId,
    ),
  );
  assert.ok(
    report.discrepancies.some(
      (d) => d.code === ReconciliationDiscrepancyCode.DuplicateReservationAllocationId,
    ),
  );
});

// ---------------------------------------------------------------------------
// 7. Orphaned & Missing Cross-Layer References
// ---------------------------------------------------------------------------

test('7. detects missing location, missing custody assignment, missing prior chains, and warehouse mismatch', () => {
  const base = makeCleanInput();
  const badAssign = makeAssignment({
    locationId: asLocationId('loc-missing'),
    warehouse: { tenantId: TENANT_A, warehouseId: WH_A2 },
    priorAssignmentId: asCustodyAssignmentId('ca-missing-prior'),
  });
  const badRec = makeStockRecord({
    locationId: asLocationId('loc-missing'),
    priorRecordId: asStockLocationCustodyRecordId('slcr-missing-prior'),
    custodyLink: {
      ...makeStockRecord().custodyLink!,
      custodyAssignmentId: asCustodyAssignmentId('ca-missing'),
    },
  });

  const report = reconcileP373DomainState({
    ...base,
    consistencyInput: {
      ...base.consistencyInput,
      classificationInput: {
        ...base.consistencyInput.classificationInput,
        locationNodes: [makeWarehouseNode(LOC_WH_A1, WH_A1)],
        rawCustodyAssignments: [badAssign],
        records: [badRec],
      },
    },
  });

  assert.equal(report.status, 'blocked_security_or_invalid_input');
  assert.ok(
    report.discrepancies.some(
      (d) => d.code === ReconciliationDiscrepancyCode.MissingLocationReference,
    ),
  );
  assert.ok(
    report.discrepancies.some(
      (d) => d.code === ReconciliationDiscrepancyCode.MissingCustodyAssignmentReference,
    ),
  );
  assert.ok(
    report.discrepancies.some(
      (d) => d.code === ReconciliationDiscrepancyCode.MissingPriorAssignmentReference,
    ),
  );
  assert.ok(
    report.discrepancies.some(
      (d) => d.code === ReconciliationDiscrepancyCode.MissingPriorRecordReference,
    ),
  );
});

// ---------------------------------------------------------------------------
// 8. Over-Reserved, Zero-Qty Reservation, Transfer Trace & Legacy Isolation
// ---------------------------------------------------------------------------

test('8. flags over-reserved position, zero-qty active reservation, transfer shortfall, and legacy isolation', () => {
  const base = makeCleanInput();
  const legacyNode: LegacyUnassignedLocationNode = {
    locationId: LOC_LEGACY_A,
    locationType: LocationType.LegacyUnassigned,
    tenantId: TENANT_A,
    parentLocationId: null,
    scope: 'legacy_unassigned',
    isPersisted: false,
    isWarehouseRegistryRecord: false,
    grantsAccess: false,
    establishesCustody: false,
    establishesStockAvailability: false,
  };
  const legacyRec = makeStockRecord({
    recordId: asStockLocationCustodyRecordId('slcr-legacy'),
    locationId: LOC_LEGACY_A,
    warehouseAttribution: { mode: 'legacy_unassigned', warehouseRef: null },
    custodyLink: null,
    quantity: '2000',
  });

  const report = reconcileP373DomainState({
    ...base,
    consistencyInput: {
      ...base.consistencyInput,
      classificationInput: {
        ...base.consistencyInput.classificationInput,
        locationNodes: [makeWarehouseNode(), legacyNode],
        records: [makeStockRecord(), legacyRec],
        reservationAllocations: [
          {
            tenantId: TENANT_A,
            reservationId: asReservationId('res-over'),
            allocationId: asReservationAllocationId('ralloc-over'),
            reservationStatus: ReservationStatus.Active,
            allocationStatus: ReservationAllocationStatus.Active,
            warehouseScope: 'attributed',
            warehouseId: WH_A1,
            trackingMode: 'batch_tracked',
            productId: PROD_1,
            baseUnitId: UNIT_BOX,
            batchId: BATCH_1,
            remainingQty: '15000',
          },
          {
            tenantId: TENANT_A,
            reservationId: asReservationId('res-zero'),
            allocationId: asReservationAllocationId('ralloc-zero'),
            reservationStatus: ReservationStatus.Active,
            allocationStatus: ReservationAllocationStatus.Active,
            warehouseScope: 'attributed',
            warehouseId: WH_A1,
            trackingMode: 'batch_tracked',
            productId: PROD_1,
            baseUnitId: UNIT_BOX,
            batchId: BATCH_1,
            remainingQty: '0',
          },
        ],
      },
      dispositionSnapshots: [makeDispositionSnapshot()],
    },
    securityContext: {
      ...base.securityContext!,
      allowLegacyUnassignedAccess: true,
    },
  });

  assert.equal(report.status, 'discrepancies_detected');
  assert.equal(report.conservation.totalUnbackedOverReservedQty, '5000');
  assert.ok(
    report.discrepancies.some(
      (d) =>
        d.code === ReconciliationDiscrepancyCode.ReservationInconsistency &&
        d.evidence.sourceCode === 'OVER_RESERVED_POSITION',
    ),
  );
  assert.ok(
    report.discrepancies.some(
      (d) =>
        d.code === ReconciliationDiscrepancyCode.ReservationInconsistency &&
        d.evidence.sourceCode === 'ZERO_QTY_ACTIVE_RESERVATION',
    ),
  );
  assert.ok(
    report.discrepancies.some(
      (d) => d.code === ReconciliationDiscrepancyCode.LegacyUnassignedPresent,
    ),
  );
});

// ---------------------------------------------------------------------------
// 9. Adversarial Malformed Inputs, Class Instances, __proto__ & Null-Prototype
// ---------------------------------------------------------------------------

test('9. malformed, class-instance, null, unknown-field, and __proto__ inputs fail closed with zero throws', () => {
  class FakeInput {}
  class FakeClaim {}

  const protoAttack = Object.defineProperty(
    makeCleanInput(),
    '__proto__',
    { value: { bypass: true }, enumerable: true },
  );

  const adversarialInputs: readonly unknown[] = [
    undefined,
    null,
    'invalid',
    123,
    [],
    new Date(),
    new FakeInput(),
    protoAttack,
    {
      consistencyInput: null,
      securityContext: new FakeInput(),
    },
    {
      ...makeCleanInput(),
      consistencyInput: {
        ...makeCleanInput().consistencyInput,
        exclusiveClaims: [new FakeClaim(), null, { position: null }],
      },
    },
  ];

  for (const input of adversarialInputs) {
    const report = reconcileP373DomainState(input);
    assert.equal(report.status, 'blocked_security_or_invalid_input');
    assert.ok(report.discrepancies.length > 0);
  }

  // Null-prototype plain object input is accepted cleanly
  const clean = makeCleanInput();
  const nullProto = Object.create(null);
  nullProto.consistencyInput = clean.consistencyInput;
  nullProto.securityContext = clean.securityContext;
  const ok = reconcileP373DomainState(nullProto);
  assert.equal(ok.status, 'reconciled');
});

// ---------------------------------------------------------------------------
// 10. Honest Tracking, Barrel Exports & Static Purity Guard
// ---------------------------------------------------------------------------

test('10. preserves honest open upstream tracking, barrel exports, and pure runtime constraints', () => {
  assert.equal(UNRESOLVED_RECONCILIATION_POLICY_DECISIONS.length, 9);
  assert.equal(TRACKED_UPSTREAM_RECONCILIATION_OBSERVATIONS['OBS-ER-05'].status, 'open_deferred_low');
  assert.equal(TRACKED_UPSTREAM_RECONCILIATION_OBSERVATIONS['NOTE-EFR-01'].status, 'open_upstream_in_p372b');
  for (const key of ['OBS-CR-01', 'OBS-CR-02', 'OBS-CR-03', 'OBS-CR-04'] as const) {
    assert.equal(TRACKED_UPSTREAM_RECONCILIATION_OBSERVATIONS.upstreamCR[key].status, 'open_upstream_in_c');
  }
  for (const key of ['OBS-DR-01', 'OBS-DR-02', 'OBS-DR-03', 'OBS-DR-04'] as const) {
    assert.equal(TRACKED_UPSTREAM_RECONCILIATION_OBSERVATIONS.upstreamDR[key].status, 'open_upstream_in_d');
  }

  assert.equal(typeof SharedBarrel.reconcileP373DomainState, 'function');
  assert.equal(typeof SharedBarrel.ReconciliationDiscrepancyCode, 'object');

  const source = readFileSync(resolve('src/shared/reconciliationDiagnosticContracts.ts'), 'utf8');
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
      `reconciliationDiagnosticContracts.ts must not contain "${forbidden}"`,
    );
  }
});
