/**
 * P9.07 — Adversarial Test Suite for Vehicle Stock Visibility & Batch Traceability.
 *
 * Uses synthetic test fixtures only (NO fabricated real stock, product,
 * vehicle, warehouse, or batch records).
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';

import {
  BatchLifecycleStatus,
  ExpiryBoundaryPolicy,
  asBatchId,
} from '../src/shared/batchInventory.ts';
import type { ProductId } from '../src/shared/catalogue.ts';
import { UnitDimension, asUnitId } from '../src/shared/catalogueTaxonomy.ts';
import { AiAuthorityLevel, DomainId } from '../src/shared/constants.ts';
import { asVehicleRefId } from '../src/shared/custodyContracts.ts';
import { DELIVERY_LOCK_SUB_TIER } from '../src/shared/deliveryContracts.ts';
import {
  MAX_INVENTORY_SCALED_QUANTITY,
  asInventoryTransactionId,
} from '../src/shared/inventory.ts';
import type { ScaledQuantity } from '../src/shared/quantity.ts';
import { ActorKind, type ActorId, type TenantId } from '../src/shared/security.ts';
import {
  asVanLoadLineId,
  asVanLoadOrderId,
  asVanStockSnapshotId,
  asVanTripId,
  asVehicleReadinessCheckId,
} from '../src/shared/vanSalesContracts.ts';
import {
  VEHICLE_FLEET_CONTRACT_VERSION,
  asVehicleRegistrationRefId,
  asVehicleRegistryRecordId,
  type VehicleRegistryRecord,
} from '../src/shared/vehicleFleetContracts.ts';
import { asWarehouseId } from '../src/shared/warehouse.ts';
import {
  asQualityInspectionId,
  asQuarantineCaseId,
  asRecallCaseId,
} from '../src/shared/warehouseQualityContracts.ts';
import {
  VEHICLE_STOCK_CONCURRENCY_BOUNDARY_NOTE,
  VEHICLE_STOCK_CONTRACT_VERSION,
  VEHICLE_STOCK_NON_CLAIMS,
  VEHICLE_STOCK_PERMISSIONS,
  VEHICLE_STOCK_PRESERVED_DELIVERY_LOCK_SUB_TIER,
  VEHICLE_STOCK_PROPOSED_LOCK_SUB_TIER,
  VEHICLE_STOCK_RECON_TERMINAL_STATUSES,
  VEHICLE_STOCK_RECON_TRANSITION_RULES,
  VehicleStockErrorCode,
  asVehicleStockBatchTraceId,
  asVehicleStockObservationId,
  asVehicleStockOperationId,
  asVehicleStockReconciliationRunId,
  type TransitionVehicleStockReconRequest,
  type VehicleBatchTraceRef,
  type VehicleStockObservationLine,
  type VehicleStockProvenanceRef,
  type VehicleStockReconLine,
  type VehicleStockReconciliationRecord,
  type VehicleStockVisibilitySnapshot,
} from '../src/shared/vehicleStockContracts.ts';
import {
  aggregateVehicleStockByProduct,
  assertVehicleStockAuthorityAvailable,
  classifyVehicleExpiryStatus,
  evaluateVehicleStockIdempotency,
  validateTransitionVehicleStockReconRequest,
  validateVehicleBatchTraceRef,
  validateVehicleStockObservationLine,
  validateVehicleStockReconciliation,
  validateVehicleStockVisibilitySnapshot,
  type VehicleStockValidationContext,
} from '../src/shared/vehicleStockValidators.ts';

// ---------------------------------------------------------------------------
// Synthetic Test-Only Branded Casts & Fixtures
// ---------------------------------------------------------------------------

const asTenantId = (v: string): TenantId => v as TenantId;
const asActorId = (v: string): ActorId => v as ActorId;
const asProductId = (v: string): ProductId => v as ProductId;
const qty = (v: bigint): ScaledQuantity => v as ScaledQuantity;

const T1 = asTenantId('tenant-vs-a');
const T2 = asTenantId('tenant-vs-b');
const WH1 = asWarehouseId('wh-vs-01');
const VEH1 = asVehicleRefId('veh-vs-01');
const VEH2 = asVehicleRefId('veh-vs-02');
const TRIP1 = asVanTripId('trip-vs-01');
const SNAP1 = asVanStockSnapshotId('snap-vs-01');
const RECON1 = asVehicleStockReconciliationRunId('recon-vs-01');
const PROD1 = asProductId('prod-vs-01');
const PROD2 = asProductId('prod-vs-02');
const UNIT_CASE = asUnitId('unit-case');
const UNIT_KG = asUnitId('unit-kg');
const BATCH1 = asBatchId('BATCH-VS-2026-01');
const BATCH2 = asBatchId('BATCH-VS-2026-02');
const ACTOR_OBS = asActorId('actor-obs-1');
const ACTOR_VER = asActorId('actor-ver-1');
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

function makeVehicle(overrides: Partial<VehicleRegistryRecord> = {}): VehicleRegistryRecord {
  return {
    contractVersion: VEHICLE_FLEET_CONTRACT_VERSION,
    registryRecordId: asVehicleRegistryRecordId('vrec-vs-1'),
    tenantId: T1,
    vehicleRef: { tenantId: T1, vehicleRefId: VEH1, vehicleCode: 'TST-VS-1' },
    registrationRef: {
      registrationRefId: asVehicleRegistrationRefId('reg-vs-1'),
      tenantId: T1,
      rawRegistrationNumber: 'TST-VS1',
      normalizedRegistrationNumber: 'TSTVS1',
      issuingJurisdiction: 'TEST',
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
        maxCapacity: qty(1_000_000n),
      },
    ],
    status: 'active',
    availability: 'available',
    activeReadinessCheckId: asVehicleReadinessCheckId('rd-vs-1'),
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

function makeProvenance(
  overrides: Partial<VehicleStockProvenanceRef> = {},
): VehicleStockProvenanceRef {
  return {
    sourceAuthority: 'P9.06_VanLoading',
    tenantId: T1,
    inventoryTransactionId: asInventoryTransactionId('inv-tx-vs-1'),
    reservationId: null,
    vanLoadOrderId: asVanLoadOrderId('load-req-vs-1'),
    vanLoadLineId: asVanLoadLineId('load-line-vs-1'),
    warehouseId: WH1,
    quarantineCaseId: null,
    referenceCode: 'PROV-VS-1',
    observedAtUtc: '2026-06-15T08:00:00Z',
    impliesStockPosted: false,
    enablesStockAdjustment: false,
    ...overrides,
  };
}

function makeBatchTrace(overrides: Partial<VehicleBatchTraceRef> = {}): VehicleBatchTraceRef {
  return {
    traceId: asVehicleStockBatchTraceId('btrace-1'),
    tenantId: T1,
    productId: PROD1,
    batchId: BATCH1,
    manufacturingDateIso: '2026-01-10',
    expiryDateIso: '2026-12-31',
    expiryStatus: 'valid',
    expiryBoundaryPolicy: ExpiryBoundaryPolicy.OnOrAfter,
    batchLifecycleStatus: BatchLifecycleStatus.Active,
    quarantineCaseId: null,
    qualityInspectionId: asQualityInspectionId('qi-vs-1'),
    recallCaseId: null,
    provenanceSource: 'P9.06_VanLoading',
    provenanceRefId: 'load-req-vs-1',
    verificationStatus: 'verified_ref',
    isInventedBatchRecord: false,
    ...overrides,
  };
}

function makeObs(
  overrides: Partial<VehicleStockObservationLine> = {},
): VehicleStockObservationLine {
  return {
    observationId: asVehicleStockObservationId('obs-vs-1'),
    tenantId: T1,
    vehicleRefId: VEH1,
    productId: PROD1,
    unitId: UNIT_CASE,
    unitDimension: UnitDimension.Count,
    capacityDimension: 'pallet_positions',
    quantity: qty(10_000n),
    classification: 'available_to_view',
    verificationStatus: 'verified_ref',
    sourceAuthority: 'P9.06_VanLoading',
    observedAtUtc: '2026-06-15T08:05:00Z',
    batchTrace: makeBatchTrace(),
    provenance: makeProvenance(),
    isAuthoritativeStockLedger: false,
    isSellableOrAllocatable: false,
    impliesStockPosted: false,
    ...overrides,
  };
}

function makeSnapshot(
  overrides: Partial<VehicleStockVisibilitySnapshot> = {},
): VehicleStockVisibilitySnapshot {
  return {
    contractVersion: VEHICLE_STOCK_CONTRACT_VERSION,
    snapshotId: SNAP1,
    tenantId: T1,
    vehicleRefId: VEH1,
    vanTripId: TRIP1,
    asOfUtc: '2026-06-15T08:10:00Z',
    asOfBusinessDateIso: '2026-06-15',
    sourceFreshness: 'fresh',
    lines: [makeObs()],
    isAuthoritativeStockLedger: false,
    isSellableOrAllocatable: false,
    stockPosted: false,
    enablesWarehousePosting: false,
    providesConcurrencySafety: false,
    ...overrides,
  };
}

function makeReconLine(overrides: Partial<VehicleStockReconLine> = {}): VehicleStockReconLine {
  return {
    lineKey: 'rline-1',
    tenantId: T1,
    vehicleRefId: VEH1,
    productId: PROD1,
    unitId: UNIT_CASE,
    unitDimension: UnitDimension.Count,
    batchId: BATCH1,
    expectedQty: qty(10_000n),
    observedQty: qty(10_000n),
    varianceQty: qty(0n),
    damagedQty: qty(0n),
    expiredQty: qty(0n),
    quarantinedQty: qty(0n),
    differenceKind: 'matched',
    reason: null,
    provenanceRefs: [makeProvenance()],
    ...overrides,
  };
}

function makeRecon(
  overrides: Partial<VehicleStockReconciliationRecord> = {},
): VehicleStockReconciliationRecord {
  return {
    contractVersion: VEHICLE_STOCK_CONTRACT_VERSION,
    reconciliationRunId: RECON1,
    tenantId: T1,
    vehicleRefId: VEH1,
    vanTripId: TRIP1,
    status: 'UNDER_REVIEW',
    statusReason: null,
    preparedByActorId: ACTOR_OBS,
    preparedByActorKind: ActorKind.HumanUser,
    reviewedByActorId: null,
    asOfUtc: '2026-06-15T18:00:00Z',
    asOfBusinessDateIso: '2026-06-15',
    lines: [makeReconLine()],
    version: 2,
    createdAtUtc: '2026-06-15T17:50:00Z',
    updatedAtUtc: '2026-06-15T18:00:00Z',
    stockAdjustmentPosted: false,
    enablesStockAdjustment: false,
    enablesWarehousePosting: false,
    isAuthoritativeStockLedger: false,
    ...overrides,
  };
}

function makeTransition(
  overrides: Partial<TransitionVehicleStockReconRequest> = {},
): TransitionVehicleStockReconRequest {
  return {
    contractVersion: VEHICLE_STOCK_CONTRACT_VERSION,
    operationId: asVehicleStockOperationId('vsop-1'),
    idempotencyKey: 'idem-vsop-1',
    requestDigestSha256: SHA_1,
    tenantId: T1,
    reconciliationRunId: RECON1,
    expectedVersion: 2,
    targetStatus: 'RECONCILED_VIEW',
    reason: null,
    requestedByActorId: ACTOR_VER,
    requestedByActorKind: ActorKind.HumanUser,
    requestedByActorRole: 'inventory_verifier',
    requestedAtUtc: '2026-06-15T18:10:00Z',
    ...overrides,
  };
}

const baseCtx: VehicleStockValidationContext = {
  expectedTenantId: T1,
  currentAsOfUtc: '2026-06-15T08:15:00Z',
  currentAsOfBusinessDateIso: '2026-06-15',
  nearExpiryThresholdDays: 30,
  expiryBoundaryPolicy: ExpiryBoundaryPolicy.OnOrAfter,
  vehicle: makeVehicle(),
  requireVehicleContext: true,
  knownProductIds: new Set([PROD1, PROD2]),
  requireKnownProducts: true,
  knownUnitIds: new Set([UNIT_CASE, UNIT_KG]),
  requireKnownUnits: true,
  batchToProductMap: new Map([[BATCH1, PROD1], [BATCH2, PROD2]]),
};

function hasCode(
  res: { readonly findings: readonly { readonly code: VehicleStockErrorCode }[] },
  code: VehicleStockErrorCode,
): boolean {
  return res.findings.some((f) => f.code === code);
}

// ---------------------------------------------------------------------------
// Test Suites
// ---------------------------------------------------------------------------

describe('P9.07 Vehicle Stock & Batch Traceability — Governance & Non-Claims', () => {
  it('preserves governance constants, lock sub-tiers, permissions, and terminal states', () => {
    assert.equal(VEHICLE_STOCK_CONTRACT_VERSION, 'p9.07.v1');
    assert.equal(VEHICLE_STOCK_PRESERVED_DELIVERY_LOCK_SUB_TIER, DELIVERY_LOCK_SUB_TIER);
    assert.equal(VEHICLE_STOCK_PRESERVED_DELIVERY_LOCK_SUB_TIER, '5.75');
    assert.equal(VEHICLE_STOCK_PROPOSED_LOCK_SUB_TIER, '5.85');
    assert.equal(VEHICLE_STOCK_NON_CLAIMS.domainId, DomainId.CoreDistribution);
    assert.equal(VEHICLE_STOCK_NON_CLAIMS.aiAuthorityLevel, AiAuthorityLevel.None);
    assert.equal(VEHICLE_STOCK_NON_CLAIMS.warehousePostingFlag, 'WAREHOUSE_POSTING_DISABLED');
    assert.equal(VEHICLE_STOCK_NON_CLAIMS.isAuthoritativeStockLedger, false);
    assert.equal(VEHICLE_STOCK_NON_CLAIMS.visibilityEqualsSellableStock, false);
    assert.equal(VEHICLE_STOCK_NON_CLAIMS.assumesUnknownExpiryValid, false);
    assert.equal(VEHICLE_STOCK_NON_CLAIMS.ownsStockAdjustmentsOrPosting, false);
    assert.equal(VEHICLE_STOCK_NON_CLAIMS.stockPosted, false);
    assert.equal(VEHICLE_STOCK_NON_CLAIMS.enablesWarehousePosting, false);
    assert.equal(VEHICLE_STOCK_NON_CLAIMS.providesConcurrencySafety, false);
    assert.equal(VEHICLE_STOCK_NON_CLAIMS.isPersisted, false);
    assert.match(VEHICLE_STOCK_CONCURRENCY_BOUNDARY_NOTE, /WAREHOUSE_POSTING_DISABLED/);
    assert.equal(VEHICLE_STOCK_PERMISSIONS.STOCK_VIEW.includes(':van:stock:view'), true);
    assert.equal(VEHICLE_STOCK_RECON_TERMINAL_STATUSES.has('RECONCILED_VIEW'), true);
    assert.equal(VEHICLE_STOCK_RECON_TERMINAL_STATUSES.has('ESCALATED'), true);
    assert.equal(
      VEHICLE_STOCK_RECON_TRANSITION_RULES.every((r) => !VEHICLE_STOCK_RECON_TERMINAL_STATUSES.has(r.fromStatus)),
      true,
    );
  });

  it('fails closed on missing authorities and proves stock posting/sellable flags cannot be enabled', () => {
    const authRes = assertVehicleStockAuthorityAvailable('stockLedgerAuthority', {
      expectedTenantId: T1,
      authorities: { stockLedgerAuthority: 'unavailable' },
    });
    assert.equal(authRes.ok, false);
    assert.equal(hasCode(authRes, VehicleStockErrorCode.AuthorityUnavailable), true);

    const forgedSnap = validateVehicleStockVisibilitySnapshot(
      {
        ...makeSnapshot(),
        isAuthoritativeStockLedger: true,
        isSellableOrAllocatable: true,
        stockPosted: true,
        enablesWarehousePosting: true,
        providesConcurrencySafety: true,
        lines: [
          {
            ...makeObs(),
            isAuthoritativeStockLedger: true,
            isSellableOrAllocatable: true,
            impliesStockPosted: true,
            provenance: {
              ...makeProvenance(),
              impliesStockPosted: true,
              enablesStockAdjustment: true,
            },
          },
        ],
      } as unknown as VehicleStockVisibilitySnapshot,
      baseCtx,
    );
    assert.equal(forgedSnap.ok, false);
    assert.equal(hasCode(forgedSnap, VehicleStockErrorCode.StockPostingForbidden), true);
    assert.equal(hasCode(forgedSnap, VehicleStockErrorCode.NonClaimBoundaryViolation), true);

    const forgedRecon = validateVehicleStockReconciliation(
      {
        ...makeRecon(),
        stockAdjustmentPosted: true,
        enablesStockAdjustment: true,
        enablesWarehousePosting: true,
        isAuthoritativeStockLedger: true,
      } as unknown as VehicleStockReconciliationRecord,
      baseCtx,
    );
    assert.equal(forgedRecon.ok, false);
    assert.equal(hasCode(forgedRecon, VehicleStockErrorCode.StockPostingForbidden), true);
  });
});

describe('P9.07 Visibility, Batch/Expiry Governance & Unit-Dimension Rules', () => {
  it('accepts valid frozen visibility snapshot without mutation', () => {
    const snap = deepFreeze(makeSnapshot());
    const res = validateVehicleStockVisibilitySnapshot(snap, baseCtx);
    assert.equal(res.ok, true);
    assert.equal(res.findings.length, 0);
  });

  it('derives expiry deterministically and never treats unknown or expired dates as valid', () => {
    assert.equal(classifyVehicleExpiryStatus(null, '2026-06-15', 30), 'unknown');
    assert.equal(classifyVehicleExpiryStatus('2026-12-31', null, 30), 'unknown');
    assert.equal(classifyVehicleExpiryStatus('2026-06-15', '2026-06-15', 30, ExpiryBoundaryPolicy.OnOrAfter), 'expired');
    assert.equal(classifyVehicleExpiryStatus('2026-06-15', '2026-06-15', 30, ExpiryBoundaryPolicy.After), 'nearing_expiry');
    assert.equal(classifyVehicleExpiryStatus('2026-06-30', '2026-06-15', 30), 'nearing_expiry');
    assert.equal(classifyVehicleExpiryStatus('2026-12-31', '2026-06-15', 30), 'valid');

    // Missing expiryDateIso claiming valid fails
    const unknownAsValid = validateVehicleBatchTraceRef(
      makeBatchTrace({ expiryDateIso: null, expiryStatus: 'valid' }),
      PROD1,
      baseCtx,
    );
    assert.equal(unknownAsValid.ok, false);
    assert.equal(hasCode(unknownAsValid, VehicleStockErrorCode.UnknownExpiryTreatedAsValid), true);

    // Unknown expiry cannot be classified available_to_view
    const unknownAvail = validateVehicleStockObservationLine(
      makeObs({
        classification: 'available_to_view',
        batchTrace: makeBatchTrace({ expiryDateIso: null, expiryStatus: 'unknown' }),
      }),
      baseCtx,
    );
    assert.equal(unknownAvail.ok, false);
    assert.equal(hasCode(unknownAvail, VehicleStockErrorCode.UnknownExpiryTreatedAsValid), true);

    // Expired batch cannot be labeled valid or classified available_to_view
    const expAvail = validateVehicleStockObservationLine(
      makeObs({
        classification: 'available_to_view',
        batchTrace: makeBatchTrace({ expiryDateIso: '2026-06-14', expiryStatus: 'expired' }),
      }),
      baseCtx,
    );
    assert.equal(expAvail.ok, false);
    assert.equal(hasCode(expAvail, VehicleStockErrorCode.ExpiredStockAsAvailable), true);

    // Manufacturing date after expiry date rejected
    const invertedDates = validateVehicleBatchTraceRef(
      makeBatchTrace({ manufacturingDateIso: '2026-12-31', expiryDateIso: '2026-01-01', expiryStatus: 'expired' }),
      PROD1,
      baseCtx,
    );
    assert.equal(invertedDates.ok, false);
    assert.equal(hasCode(invertedDates, VehicleStockErrorCode.BatchExpiryInvalid), true);

    // Quarantined, blocked, or recalled batch cannot be classified available_to_view
    for (const bt of [
      makeBatchTrace({ batchLifecycleStatus: BatchLifecycleStatus.Quarantined }),
      makeBatchTrace({ quarantineCaseId: asQuarantineCaseId('qcase-1') }),
      makeBatchTrace({ recallCaseId: asRecallCaseId('rcase-1') }),
    ]) {
      const res = validateVehicleStockObservationLine(
        makeObs({ classification: 'available_to_view', batchTrace: bt }),
        baseCtx,
      );
      assert.equal(res.ok, false);
      assert.equal(hasCode(res, VehicleStockErrorCode.QuarantinedStockAsAvailable), true);
    }

    // Same batch classified as quarantined IS allowed
    assert.equal(
      validateVehicleStockObservationLine(
        makeObs({
          classification: 'quarantined',
          batchTrace: makeBatchTrace({
            batchLifecycleStatus: BatchLifecycleStatus.Quarantined,
            quarantineCaseId: asQuarantineCaseId('qcase-1'),
          }),
        }),
        baseCtx,
      ).ok,
      true,
    );
  });

  it('rejects tenant, vehicle, batch/product, unit-dimension, provenance, and quantity violations', () => {
    const crossTenant = validateVehicleStockVisibilitySnapshot(makeSnapshot({ tenantId: T2 }), baseCtx);
    assert.equal(crossTenant.ok, false);
    assert.equal(hasCode(crossTenant, VehicleStockErrorCode.CrossTenantReference), true);

    const vehMismatch = validateVehicleStockVisibilitySnapshot(
      makeSnapshot({ lines: [makeObs({ vehicleRefId: VEH2 })] }),
      baseCtx,
    );
    assert.equal(vehMismatch.ok, false);
    assert.equal(hasCode(vehMismatch, VehicleStockErrorCode.VehicleMismatch), true);

    // Batch belongs to PROD2 per authoritative map, but line claims PROD1
    const batchProdMismatch = validateVehicleStockObservationLine(
      makeObs({
        productId: PROD1,
        batchTrace: makeBatchTrace({ productId: PROD1, batchId: BATCH2 }),
      }),
      baseCtx,
    );
    assert.equal(batchProdMismatch.ok, false);
    assert.equal(hasCode(batchProdMismatch, VehicleStockErrorCode.BatchProductMismatch), true);

    // Unit-dimension mismatch against P3.7.2-C2 CAPACITY_DIMENSION_TO_UNIT_DIMENSION
    const badUnitDim = validateVehicleStockObservationLine(
      makeObs({
        unitDimension: UnitDimension.Count,
        capacityDimension: 'gross_weight',
      }),
      baseCtx,
    );
    assert.equal(badUnitDim.ok, false);
    assert.equal(hasCode(badUnitDim, VehicleStockErrorCode.InvalidUnitDimension), true);

    // Missing provenance pointers
    const noProv = validateVehicleStockObservationLine(
      makeObs({
        provenance: makeProvenance({
          inventoryTransactionId: null,
          reservationId: null,
          vanLoadOrderId: null,
          warehouseId: null,
        }),
      }),
      baseCtx,
    );
    assert.equal(noProv.ok, false);
    assert.equal(hasCode(noProv, VehicleStockErrorCode.MissingProvenance), true);

    // Source authority mismatch between line and provenance
    const srcMismatch = validateVehicleStockObservationLine(
      makeObs({
        sourceAuthority: 'P3.3_StockLedgerService',
        provenance: makeProvenance({ sourceAuthority: 'P9.06_VanLoading' }),
      }),
      baseCtx,
    );
    assert.equal(srcMismatch.ok, false);
    assert.equal(hasCode(srcMismatch, VehicleStockErrorCode.InvalidAuthorityRef), true);

    // Negative, float, and overflow quantities
    for (const badQty of [-1n, 1.5, '100']) {
      const res = validateVehicleStockObservationLine(
        makeObs({ quantity: badQty as unknown as ScaledQuantity }),
        baseCtx,
      );
      assert.equal(res.ok, false);
      assert.equal(hasCode(res, VehicleStockErrorCode.InvalidQuantity), true);
    }
    const overQty = validateVehicleStockObservationLine(
      makeObs({ quantity: qty(MAX_INVENTORY_SCALED_QUANTITY + 1n) }),
      baseCtx,
    );
    assert.equal(overQty.ok, false);
    assert.equal(hasCode(overQty, VehicleStockErrorCode.QuantityOverflow), true);
  });

  it('detects duplicate batch lines, conflicting source observations, and mixed-unit aggregation', () => {
    const dupBatch = validateVehicleStockVisibilitySnapshot(
      makeSnapshot({
        lines: [
          makeObs(),
          makeObs({ observationId: asVehicleStockObservationId('obs-vs-2') }),
        ],
      }),
      baseCtx,
    );
    assert.equal(dupBatch.ok, false);
    assert.equal(hasCode(dupBatch, VehicleStockErrorCode.DuplicateBatchLine), true);

    const conflict = validateVehicleStockVisibilitySnapshot(
      makeSnapshot({
        lines: [
          makeObs({
            sourceAuthority: 'P9.06_VanLoading',
            quantity: qty(10_000n),
            provenance: makeProvenance({ sourceAuthority: 'P9.06_VanLoading' }),
          }),
          makeObs({
            observationId: asVehicleStockObservationId('obs-vs-2'),
            sourceAuthority: 'P3.3_StockLedgerService',
            quantity: qty(8_000n),
            classification: 'discrepancy_pending',
            provenance: makeProvenance({ sourceAuthority: 'P3.3_StockLedgerService' }),
          }),
        ],
      }),
      baseCtx,
    );
    assert.equal(conflict.ok, false);
    assert.equal(hasCode(conflict, VehicleStockErrorCode.ConflictingObservation), true);

    // Pure exact BigInt aggregation: compatible units succeed, mixed units fail closed
    const goodAgg = aggregateVehicleStockByProduct([
      makeObs({ quantity: qty(10_000n), classification: 'available_to_view' }),
      makeObs({
        observationId: asVehicleStockObservationId('obs-vs-2'),
        quantity: qty(2_000n),
        classification: 'damaged',
      }),
    ]);
    assert.equal(goodAgg.ok, true);
    assert.equal(goodAgg.value[0].totalObservedQty, qty(12_000n));
    assert.equal(goodAgg.value[0].availableToViewQty, qty(10_000n));
    assert.equal(goodAgg.value[0].nonAvailableQty, qty(2_000n));
    assert.equal(goodAgg.value[0].isSellableOrAllocatable, false);

    const mixedAgg = aggregateVehicleStockByProduct([
      makeObs({ unitId: UNIT_CASE, unitDimension: UnitDimension.Count }),
      makeObs({
        observationId: asVehicleStockObservationId('obs-vs-2'),
        unitId: UNIT_KG,
        unitDimension: UnitDimension.Mass,
      }),
    ]);
    assert.equal(mixedAgg.ok, false);
    assert.equal(hasCode(mixedAgg, VehicleStockErrorCode.QuantityAggregationInvalid), true);
  });
});

describe('P9.07 Reconciliation, Transitions, Hostile Inputs, Purity & Barrel Isolation', () => {
  it('validates expected-vs-observed reconciliation and blocks invalid deltas/transitions', () => {
    assert.equal(validateVehicleStockReconciliation(deepFreeze(makeRecon()), baseCtx).ok, true);
    assert.equal(validateTransitionVehicleStockReconRequest(makeTransition(), makeRecon(), baseCtx).ok, true);

    // Wrong varianceQty
    const badVar = validateVehicleStockReconciliation(
      makeRecon({ lines: [makeReconLine({ expectedQty: qty(10_000n), observedQty: qty(7_000n), varianceQty: qty(0n), differenceKind: 'shortage', reason: 'Missing 3 cases' })] }),
      baseCtx,
    );
    assert.equal(badVar.ok, false);
    assert.equal(hasCode(badVar, VehicleStockErrorCode.InvalidReconciliation), true);

    // Discrepancy blocks RECONCILED_VIEW
    const openDisc = makeRecon({
      lines: [
        makeReconLine({
          expectedQty: qty(10_000n),
          observedQty: qty(0n),
          varianceQty: qty(-10_000n),
          differenceKind: 'missing_batch',
          reason: 'Batch missing during check',
        }),
      ],
    });
    assert.equal(validateVehicleStockReconciliation(openDisc, baseCtx).ok, true);
    const blockedClose = validateTransitionVehicleStockReconRequest(makeTransition(), openDisc, baseCtx);
    assert.equal(blockedClose.ok, false);
    assert.equal(hasCode(blockedClose, VehicleStockErrorCode.InvalidReconciliation), true);

    // SoD violation, terminal lock, AI actor, replay conflict
    const sod = validateTransitionVehicleStockReconRequest(
      makeTransition({ requestedByActorId: ACTOR_OBS }),
      makeRecon(),
      baseCtx,
    );
    assert.equal(sod.ok, false);
    assert.equal(hasCode(sod, VehicleStockErrorCode.SodViolation), true);

    const term = validateTransitionVehicleStockReconRequest(
      makeTransition({ targetStatus: 'UNDER_REVIEW' }),
      makeRecon({ status: 'RECONCILED_VIEW' }),
      baseCtx,
    );
    assert.equal(term.ok, false);
    assert.equal(hasCode(term, VehicleStockErrorCode.TerminalStateLocked), true);

    const ai = validateTransitionVehicleStockReconRequest(
      makeTransition({ requestedByActorKind: ActorKind.AiAgent as unknown as ActorKind.HumanUser }),
      makeRecon(),
      baseCtx,
    );
    assert.equal(ai.ok, false);
    assert.equal(hasCode(ai, VehicleStockErrorCode.AiActorForbidden), true);

    const prior = [
      {
        tenantId: T1,
        operationId: asVehicleStockOperationId('vsop-1'),
        idempotencyKey: 'idem-vsop-1',
        requestDigestSha256: SHA_1,
      },
    ];
    assert.equal(evaluateVehicleStockIdempotency(prior[0], prior).kind, 'replay_match');
    assert.equal(
      evaluateVehicleStockIdempotency({ ...prior[0], requestDigestSha256: SHA_2 }, prior).kind,
      'conflict',
    );
  });

  it('blocks hostile bypass keys, prototype pollution, accessors, circular refs, and passes purity/barrel checks', () => {
    for (const key of ['postAdjustment', 'markSellable', 'overrideExpiry', 'bypassQuarantine']) {
      const res = validateVehicleStockVisibilitySnapshot({ ...makeSnapshot(), [key]: true }, baseCtx);
      assert.equal(res.ok, false);
      assert.equal(hasCode(res, VehicleStockErrorCode.ClientAuthClaimForbidden), true);
    }

    const protoObj = JSON.parse('{"__proto__":{"polluted":true}}') as Record<string, unknown>;
    assert.equal(validateVehicleStockVisibilitySnapshot({ ...makeSnapshot(), ...protoObj }, baseCtx).ok, false);

    const acc = makeSnapshot();
    Object.defineProperty(acc, 'trap', {
      enumerable: true,
      get() {
        throw new Error('getter executed');
      },
    });
    assert.equal(validateVehicleStockVisibilitySnapshot(acc, baseCtx).ok, false);

    const circ: Record<string, unknown> = { ...makeSnapshot() };
    circ.self = circ;
    assert.equal(validateVehicleStockVisibilitySnapshot(circ, baseCtx).ok, false);

    // Determinism
    const snap = deepFreeze(makeSnapshot());
    assert.deepEqual(
      validateVehicleStockVisibilitySnapshot(snap, baseCtx),
      validateVehicleStockVisibilitySnapshot(snap, baseCtx),
    );

    const stripComments = (src: string): string =>
      src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
    const forbidden = [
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
    for (const rel of ['src/shared/vehicleStockContracts.ts', 'src/shared/vehicleStockValidators.ts']) {
      const code = stripComments(fs.readFileSync(path.resolve(rel), 'utf8'));
      for (const re of forbidden) {
        assert.equal(re.test(code), false, `Forbidden pattern ${re} found in ${rel}`);
      }
    }

    const barrel = fs.readFileSync(path.resolve('src/shared/index.ts'), 'utf8');
    assert.equal(/vehicleStock/.test(barrel), false, 'vehicleStock must not be exported from barrel');
  });
});
