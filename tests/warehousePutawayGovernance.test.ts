/**
 * P7.08 — Focused Adversarial & Contract Tests for Putaway Planning,
 * Location Capacity, Metadata-Only StockPlacement & P3.3 Reconciliation.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';

import {
  buildPlannedStockPlacement,
  checkPutawayIdempotency,
  evaluateLocationCapacity,
  evaluatePutawayConfirmation,
  inspectPutawayReadiness,
  planPutawayRecommendations,
  reconcileStockPlacementWithP33Movement,
  validateStockPlacementRecord,
} from '../server/warehouse/putawayGovernance.ts';
import { BatchLifecycleStatus, asBatchId } from '../src/shared/batchInventory.ts';
import { asProductId } from '../src/shared/catalogue.ts';
import { asPackagingId, asUnitId } from '../src/shared/catalogueTaxonomy.ts';
import { AiAuthorityLevel, DomainId } from '../src/shared/constants.ts';
import { asReceivingSessionId } from '../src/shared/goodsReceiptReceivingContracts.ts';
import {
  InventoryReferenceType,
  InventoryTransactionStatus,
  InventoryTransactionType,
  StockBucket,
  StockMovementDirection,
  StockMovementType,
  asInventoryPostingId,
  asInventoryTransactionId,
  asStockMovementId,
  type StockMovementRecord,
  type StockTransactionRecord,
} from '../src/shared/inventory.ts';
import { ActorKind, type AuthPrincipal, type TenantContext } from '../src/shared/security.ts';
import type { WarehouseAccessGrant } from '../src/shared/securityTenantIsolationContracts.ts';
import { WAREHOUSE_PERMISSIONS, asWarehouseId } from '../src/shared/warehouse.ts';
import {
  WarehouseLocationStatus,
  WarehouseLocationStorageClass,
  WarehouseLocationType,
  asWarehouseLocationId,
  type WarehouseLocationRecord,
} from '../src/shared/warehouseLocationContracts.ts';
import {
  PutawayErrorCode,
  asStockPlacementId,
  type LocationOccupancySnapshot,
  type PutawayPlanRequest,
  type PutawayReceivedGoodsInput,
} from '../src/shared/warehousePutawayContracts.ts';
import type { IdempotencyPersistencePort } from '../src/shared/warehouseReliabilityContracts.ts';
import { asHandlingUnitId } from '../src/shared/warehouseStockDimensions.ts';
import { PutawayWorkflowStatus, asPutawayWorkflowId } from '../src/shared/warehouseWorkflowContracts.ts';

const TENANT_A: TenantContext = Object.freeze({
  tenantId: 'tenant-alpha',
  isolationMode: 'strict_row_scoped',
  source: 'auth_token',
});

const WH_MAIN = asWarehouseId('wh-main');
const WH_ANNEX = asWarehouseId('wh-annex');
const PROD_COLA = asProductId('prod-cola-330');
const UNIT_CAN = asUnitId('unit-can');
const UNIT_BOTTLE = asUnitId('unit-bottle');
const PKG_CTN24 = asPackagingId('pkg-ctn-24');
const BATCH_A1 = asBatchId('batch-a1');
const BATCH_B2 = asBatchId('batch-b2');
const HU_1 = asHandlingUnitId('hu-pal-1');
const GRN_1 = asReceivingSessionId('grn-sess-1');
const PUT_1 = asPutawayWorkflowId('put-wf-1');

const GRANT_MAIN: WarehouseAccessGrant = Object.freeze({
  status: 'explicit_allowlist',
  tenantId: 'tenant-alpha',
  source: 'server_verified_allowlist',
  allowedWarehouseIds: Object.freeze([WH_MAIN]),
  isPersisted: false,
  grantsWarehouseAccessByDefault: false,
});

const WORKER: AuthPrincipal = Object.freeze({
  actorId: 'user-wh-1',
  actorKind: ActorKind.HumanUser,
  tenantId: 'tenant-alpha',
  roleIds: Object.freeze(['warehouse_operator']),
  permissions: Object.freeze([WAREHOUSE_PERMISSIONS.UPDATE]),
});

const SUPERVISOR: AuthPrincipal = Object.freeze({
  actorId: 'user-sup-2',
  actorKind: ActorKind.HumanUser,
  tenantId: 'tenant-alpha',
  roleIds: Object.freeze(['warehouse_supervisor']),
  permissions: Object.freeze([WAREHOUSE_PERMISSIONS.UPDATE]),
});

const AI_AGENT: AuthPrincipal = Object.freeze({
  actorId: 'ai-bot-1',
  actorKind: ActorKind.AiAgent,
  tenantId: 'tenant-alpha',
  roleIds: Object.freeze(['assistant']),
  permissions: Object.freeze([WAREHOUSE_PERMISSIONS.UPDATE]),
});

const READ_ONLY: AuthPrincipal = Object.freeze({
  actorId: 'user-ro-3',
  actorKind: ActorKind.HumanUser,
  tenantId: 'tenant-alpha',
  roleIds: Object.freeze(['viewer']),
  permissions: Object.freeze([]),
});

function makeLocation(overrides: {
  id: string;
  code: string;
  type?: WarehouseLocationType;
  status?: WarehouseLocationStatus;
  storageClass?: WarehouseLocationStorageClass;
  tenantId?: string;
  warehouseId?: typeof WH_MAIN;
  maxUnitsScaled?: string | null;
  maxWeightGrams?: string | null;
  maxCartons?: number | null;
}): WarehouseLocationRecord {
  return Object.freeze({
    contractVersion: 'p7.03.v1',
    domainId: DomainId.CoreDistribution,
    aiAuthorityLevel: AiAuthorityLevel.None,
    ownsStockQuantities: false,
    isInventoryLedger: false,
    impliesStockExistsAtLocation: false,
    isPersisted: false,
    enablesWarehousePosting: false,
    identity: Object.freeze({
      locationId: asWarehouseLocationId(overrides.id),
      tenantId: overrides.tenantId ?? 'tenant-alpha',
      warehouseId: overrides.warehouseId ?? WH_MAIN,
      code: overrides.code,
      name: `Location ${overrides.code}`,
      type: overrides.type ?? WarehouseLocationType.Storage,
      storageClass: overrides.storageClass ?? WarehouseLocationStorageClass.DryFood,
      parentLocationId: null,
      groupLabel: null,
    }),
    lifecycle: Object.freeze({
      status: overrides.status ?? WarehouseLocationStatus.Active,
      statusReason: null,
      version: 1,
      updatedAtIso: '2026-12-01T00:00:00Z',
      updatedBy: 'user-sup-2',
    }),
    capacity: Object.freeze({
      maxUnitsScaled: overrides.maxUnitsScaled === undefined ? '500000' : overrides.maxUnitsScaled,
      maxWeightGrams: overrides.maxWeightGrams === undefined ? null : overrides.maxWeightGrams,
      maxCartons: overrides.maxCartons === undefined ? null : overrides.maxCartons,
    }),
    createdAtIso: '2026-12-01T00:00:00Z',
    createdBy: 'user-sup-2',
  });
}

function makeOccupancy(
  locationId: string,
  overrides: Partial<LocationOccupancySnapshot> = {},
): LocationOccupancySnapshot {
  return Object.freeze({
    locationId: asWarehouseLocationId(locationId),
    tenantId: 'tenant-alpha',
    warehouseId: WH_MAIN,
    baseUnitId: UNIT_CAN,
    occupiedUnitsScaled: '100000',
    occupiedWeightGrams: null,
    occupiedCartons: null,
    pendingPutawayUnitsScaled: '0',
    pendingPutawayWeightGrams: null,
    pendingPutawayCartons: null,
    snapshotVersion: 1,
    durableSharedTxVerified: false,
    ...overrides,
  });
}

function makeGoods(overrides: Partial<PutawayReceivedGoodsInput> = {}): PutawayReceivedGoodsInput {
  return {
    receivingSessionId: GRN_1,
    receivingStatus: 'inspected',
    unresolvedDiscrepancyCount: 0,
    expectedLineId: 'line-1',
    productId: PROD_COLA,
    baseUnitId: UNIT_CAN,
    packagingId: PKG_CTN24,
    packageCount: '5',
    baseQtyPerPackage: { numerator: '24', denominator: '1' },
    quantityScaled: null,
    weightGrams: null,
    cartonCount: null,
    batchId: BATCH_A1,
    batchNumber: 'LOT-2026-A1',
    batchLifecycleStatus: BatchLifecycleStatus.Active,
    expiryDate: '2027-06-30',
    requiresBatchAndExpiry: true,
    isDamagedOrQuarantined: false,
    isExpired: false,
    requiredStorageClass: WarehouseLocationStorageClass.DryFood,
    handlingUnitId: HU_1,
    sourceReceivingLocationId: asWarehouseLocationId('loc-rcv-1'),
    ...overrides,
  };
}

const LOC_STR_A = makeLocation({ id: 'loc-str-a', code: 'STR-A01', type: WarehouseLocationType.Storage });
const LOC_STR_B = makeLocation({ id: 'loc-str-b', code: 'STR-B01', type: WarehouseLocationType.Storage });
const LOC_PICK = makeLocation({ id: 'loc-pick-1', code: 'PCK-01', type: WarehouseLocationType.Picking });
const LOC_RCV = makeLocation({ id: 'loc-rcv-1', code: 'RCV-01', type: WarehouseLocationType.Receiving });
const LOC_DISP = makeLocation({ id: 'loc-disp-1', code: 'DSP-01', type: WarehouseLocationType.Dispatch });
const LOC_QUAR = makeLocation({ id: 'loc-quar-1', code: 'QRN-01', type: WarehouseLocationType.Quarantine });
const LOC_GRP = makeLocation({ id: 'loc-grp-1', code: 'GRP-01', type: WarehouseLocationType.Group });
const LOC_BLK = makeLocation({ id: 'loc-blk-1', code: 'STR-BLK', status: WarehouseLocationStatus.Blocked });
const LOC_INACT = makeLocation({ id: 'loc-inact-1', code: 'STR-INA', status: WarehouseLocationStatus.Inactive });

function makeReq(overrides: Partial<PutawayPlanRequest> = {}): PutawayPlanRequest {
  return {
    putawayId: PUT_1,
    idempotencyKey: 'idem-put-1',
    operationId: 'op-put-1',
    correlationId: 'corr-put-1',
    planningDateIso: '2026-12-27',
    intent: 'saleable_storage',
    tenantContext: TENANT_A,
    principal: WORKER,
    warehouseAccessGrant: GRANT_MAIN,
    targetTenantId: 'tenant-alpha',
    warehouseId: WH_MAIN,
    receivedGoods: makeGoods(),
    candidateLocations: [LOC_STR_B, LOC_PICK, LOC_RCV, LOC_DISP, LOC_QUAR, LOC_GRP, LOC_BLK, LOC_INACT, LOC_STR_A],
    occupancySnapshots: [
      makeOccupancy('loc-str-a', { occupiedUnitsScaled: '100000' }),
      makeOccupancy('loc-str-b', { occupiedUnitsScaled: '100000' }),
      makeOccupancy('loc-pick-1', { occupiedUnitsScaled: '100000' }),
    ],
    allowUnknownCapacityPolicy: false,
    allowBatchMixingPolicy: false,
    requireDurableSharedTxForCapacity: false,
    ...overrides,
  };
}

describe('P7.08 — Putaway, Location Capacity & Metadata-Only Stock Placement', () => {
  describe('Deterministic recommendation & location type exclusions', () => {
    it('recommends deterministically independent of order and excludes blocked, inactive, group, receiving, dispatch, and quarantine', () => {
      const r1 = planPutawayRecommendations(makeReq());
      const r2 = planPutawayRecommendations(
        makeReq({ candidateLocations: [...makeReq().candidateLocations].reverse() }),
      );
      assert.equal(r1.ok, true);
      assert.equal(r2.ok, true);
      assert.equal(r1.selectionMode, 'deterministic_auto');
      assert.equal(r1.recommendedLocationCode, 'STR-A01');
      assert.equal(r2.recommendedLocationCode, 'STR-A01');
      assert.equal(r1.resolvedQuantityScaled, '120000'); // 5 * 24 * 1000
      assert.equal(r1.ownsStockQuantities, false);
      assert.equal(r1.isInventoryLedger, false);
      assert.equal(r1.impliesStockExistsAtLocation, false);
      assert.equal(r1.isAvailableInventory, false);
      assert.equal(r1.modifiesStockLedger, false);
      assert.equal(r1.invokesStockLedgerService, false);
      assert.equal(r1.capacityGuaranteedInProduction, false);
      assert.equal(r1.warehousePostingEnabled, false);

      const eligibleCodes = new Set(r1.eligibleCandidates.map((c) => c.locationCode));
      assert.deepEqual(eligibleCodes, new Set(['STR-A01', 'STR-B01', 'PCK-01']));
      for (const excluded of ['RCV-01', 'DSP-01', 'QRN-01', 'GRP-01', 'STR-BLK', 'STR-INA']) {
        assert.equal(eligibleCodes.has(excluded), false, `${excluded} must never be recommended for ordinary storage`);
      }

      // Picking replenishment prefers Picking over Storage
      const pickPlan = planPutawayRecommendations(makeReq({ intent: 'picking_replenishment' }));
      assert.equal(pickPlan.ok, true);
      assert.equal(pickPlan.recommendedLocationCode, 'PCK-01');

      // Quarantine hold allows ONLY active Quarantine location
      const quarPlan = planPutawayRecommendations(
        makeReq({
          intent: 'quarantine_hold',
          receivedGoods: makeGoods({ isDamagedOrQuarantined: true, batchLifecycleStatus: BatchLifecycleStatus.Quarantined }),
          occupancySnapshots: [makeOccupancy('loc-quar-1')],
        }),
      );
      assert.equal(quarPlan.ok, true);
      assert.equal(quarPlan.recommendedLocationCode, 'QRN-01');
      assert.equal(quarPlan.eligibleCandidates.length, 1);

      // Dispatch staging allows ONLY active Dispatch location
      const dispPlan = planPutawayRecommendations(
        makeReq({
          intent: 'dispatch_staging',
          occupancySnapshots: [makeOccupancy('loc-disp-1')],
        }),
      );
      assert.equal(dispPlan.ok, true);
      assert.equal(dispPlan.recommendedLocationCode, 'DSP-01');
      assert.equal(dispPlan.eligibleCandidates.length, 1);
    });

    it('rejects unresolved receiving discrepancies, expired/quarantined/blocked batches, storage class mismatch, and batch mixing', () => {
      const unresolved = planPutawayRecommendations(
        makeReq({ receivedGoods: makeGoods({ unresolvedDiscrepancyCount: 1, receivingStatus: 'discrepancy' }) }),
      );
      assert.equal(unresolved.ok, false);
      assert.equal(unresolved.code, PutawayErrorCode.ReceivingNotEligible);

      const expired = planPutawayRecommendations(
        makeReq({ receivedGoods: makeGoods({ expiryDate: '2026-12-01' }) }),
      );
      assert.equal(expired.ok, false);
      assert.equal(expired.code, PutawayErrorCode.BatchExpiryIncompatible);

      const quarBatch = planPutawayRecommendations(
        makeReq({ receivedGoods: makeGoods({ batchLifecycleStatus: BatchLifecycleStatus.Quarantined }) }),
      );
      assert.equal(quarBatch.ok, false);
      assert.equal(quarBatch.code, PutawayErrorCode.BatchExpiryIncompatible);

      // Storage class mismatch: chilled product vs dry_food and unspecified locations
      const unspecLoc = makeLocation({ id: 'loc-unspec', code: 'STR-UNS', storageClass: WarehouseLocationStorageClass.Unspecified });
      const noChilled = planPutawayRecommendations(
        makeReq({
          receivedGoods: makeGoods({ requiredStorageClass: WarehouseLocationStorageClass.Chilled }),
          candidateLocations: [LOC_STR_A, unspecLoc],
          occupancySnapshots: [makeOccupancy('loc-str-a'), makeOccupancy('loc-unspec')],
        }),
      );
      assert.equal(noChilled.ok, false);
      assert.equal(noChilled.code, PutawayErrorCode.NoEligibleLocation);
      assert.ok(noChilled.noEligibleLocationReason?.includes('STORAGE_CLASS'));

      // Batch mixing blocked by policy
      const mixedBatch = planPutawayRecommendations(
        makeReq({
          candidateLocations: [LOC_STR_A],
          occupancySnapshots: [makeOccupancy('loc-str-a', { existingBatchIds: [BATCH_B2] })],
          allowBatchMixingPolicy: false,
        }),
      );
      assert.equal(mixedBatch.ok, false);
      assert.equal(mixedBatch.code, PutawayErrorCode.NoEligibleLocation);
      assert.ok(mixedBatch.noEligibleLocationReason?.includes('BATCH_MIXING_DISALLOWED_BY_POLICY'));
    });
  });

  describe('Capacity boundaries, unknown capacity, exact conversion & conservative concurrency', () => {
    it('enforces exact BigInt unit/weight/carton bounds and never treats missing capacity as unlimited', () => {
      const bounded = makeLocation({
        id: 'loc-bnd',
        code: 'STR-BND',
        maxUnitsScaled: '220000',
        maxWeightGrams: '50000',
        maxCartons: 10,
      });

      // Exact fit (100000 occupied + 0 pending + 120000 incoming = 220000)
      const exactFit = evaluateLocationCapacity({
        location: bounded,
        incoming: { baseUnitId: UNIT_CAN, unitsScaled: '120000', weightGrams: '30000', cartonCount: 5 },
        occupancy: makeOccupancy('loc-bnd', {
          occupiedUnitsScaled: '100000',
          occupiedWeightGrams: '20000',
          occupiedCartons: 5,
        }),
      });
      assert.equal(exactFit.status, 'fits');
      assert.equal(exactFit.withinKnownBounds, true);
      assert.equal(exactFit.concurrentCapacitySafe, false);
      assert.equal(exactFit.capacityGuaranteedInProduction, false);

      // Overflow by 1 scaled unit via conservative pendingPutaway load
      const pendingOverflow = evaluateLocationCapacity({
        location: bounded,
        incoming: { baseUnitId: UNIT_CAN, unitsScaled: '120000', weightGrams: '30000', cartonCount: 5 },
        occupancy: makeOccupancy('loc-bnd', {
          occupiedUnitsScaled: '100000',
          pendingPutawayUnitsScaled: '1',
          occupiedWeightGrams: '20000',
          occupiedCartons: 5,
        }),
      });
      assert.equal(pendingOverflow.status, 'overflow');
      assert.equal(pendingOverflow.withinKnownBounds, false);
      assert.equal(pendingOverflow.projectedUnitsScaled, '220001');

      // Missing physical weight measurement is NEVER invented
      const missingWeight = evaluateLocationCapacity({
        location: bounded,
        incoming: { baseUnitId: UNIT_CAN, unitsScaled: '10000', weightGrams: null, cartonCount: 1 },
        occupancy: makeOccupancy('loc-bnd', {
          occupiedUnitsScaled: '0',
          occupiedWeightGrams: '0',
          occupiedCartons: 0,
        }),
      });
      assert.equal(missingWeight.status, 'missing_dimension_measurement');

      // Unknown capacity is NEVER unlimited
      const unknownCap = makeLocation({ id: 'loc-unk', code: 'STR-UNK', maxUnitsScaled: null });
      const unkRes = evaluateLocationCapacity({
        location: unknownCap,
        incoming: { baseUnitId: UNIT_CAN, unitsScaled: '1000', weightGrams: null, cartonCount: null },
        occupancy: null,
      });
      assert.equal(unkRes.status, 'unknown_capacity');
      assert.equal(unkRes.withinKnownBounds, false);

      // Unit mismatch fails closed
      const unitMismatch = evaluateLocationCapacity({
        location: bounded,
        incoming: { baseUnitId: UNIT_BOTTLE, unitsScaled: '1000', weightGrams: '100', cartonCount: 1 },
        occupancy: makeOccupancy('loc-bnd', {
          baseUnitId: UNIT_CAN,
          occupiedUnitsScaled: '1000',
          occupiedWeightGrams: '100',
          occupiedCartons: 1,
        }),
      });
      assert.equal(unitMismatch.status, 'unit_mismatch');

      // Planner blocks unknown capacity by default, allows only with explicit policy
      const blockedUnknown = planPutawayRecommendations(
        makeReq({ candidateLocations: [unknownCap], occupancySnapshots: [], allowUnknownCapacityPolicy: false }),
      );
      assert.equal(blockedUnknown.ok, false);
      assert.equal(blockedUnknown.code, PutawayErrorCode.NoEligibleLocation);

      const allowedUnknown = planPutawayRecommendations(
        makeReq({ candidateLocations: [unknownCap], occupancySnapshots: [], allowUnknownCapacityPolicy: true }),
      );
      assert.equal(allowedUnknown.ok, true);
      assert.equal(allowedUnknown.recommendedLocationCode, 'STR-UNK');

      // Requiring durable shared TX rejects non-durable occupancy snapshot
      const unsafeConcurrent = planPutawayRecommendations(
        makeReq({ candidateLocations: [LOC_STR_A], requireDurableSharedTxForCapacity: true }),
      );
      assert.equal(unsafeConcurrent.ok, false);
      assert.equal(unsafeConcurrent.code, PutawayErrorCode.NoEligibleLocation);
      assert.ok(unsafeConcurrent.noEligibleLocationReason?.includes('CONCURRENT_CAPACITY_REQUIRES_DURABLE_SHARED_TX'));
    });

    it('rejects non-integral rational package conversions', () => {
      const badConv = planPutawayRecommendations(
        makeReq({ receivedGoods: makeGoods({ packageCount: '1', baseQtyPerPackage: { numerator: '1', denominator: '3' } }) }),
      );
      assert.equal(badConv.ok, false);
      assert.equal(badConv.code, PutawayErrorCode.PackagingConversionInvalid);
    });
  });

  describe('Manual selection, cross-tenant/warehouse, StockPlacement metadata & confirmation', () => {
    it('enforces manual selection eligibility and cross-tenant/warehouse/RBAC/AI/hostile boundaries', () => {
      const validManual = planPutawayRecommendations(
        makeReq({
          manualSelection: { selectedLocationId: LOC_STR_B.identity.locationId, approvalRefId: null, reason: 'Closer to fast-moving aisle.' },
        }),
      );
      assert.equal(validManual.ok, true);
      assert.equal(validManual.selectionMode, 'manual_selected');
      assert.equal(validManual.recommendedLocationCode, 'STR-B01');

      const manualBlocked = planPutawayRecommendations(
        makeReq({
          manualSelection: { selectedLocationId: LOC_BLK.identity.locationId, approvalRefId: 'appr-1', reason: 'Try blocked bin.' },
        }),
      );
      assert.equal(manualBlocked.ok, false);
      assert.equal(manualBlocked.code, PutawayErrorCode.ManualOverrideDenied);

      const crossWh = planPutawayRecommendations(makeReq({ warehouseId: WH_ANNEX }));
      assert.equal(crossWh.ok, false);
      assert.equal(crossWh.code, PutawayErrorCode.WarehouseAccessDenied);

      const crossTenant = planPutawayRecommendations(makeReq({ targetTenantId: 'tenant-beta' }));
      assert.equal(crossTenant.ok, false);
      assert.equal(crossTenant.code, PutawayErrorCode.CrossTenantDenied);

      const aiDenied = planPutawayRecommendations(makeReq({ principal: AI_AGENT }));
      assert.equal(aiDenied.ok, false);
      assert.equal(aiDenied.code, PutawayErrorCode.AiMutationForbidden);

      const rbacDenied = planPutawayRecommendations(makeReq({ principal: READ_ONLY }));
      assert.equal(rbacDenied.ok, false);
      assert.equal(rbacDenied.code, PutawayErrorCode.PermissionDenied);

      const forged = planPutawayRecommendations(
        makeReq({ receivedGoods: { ...makeGoods(), enableWarehousePosting: true } as unknown as PutawayReceivedGoodsInput }),
      );
      assert.equal(forged.ok, false);
      assert.equal(forged.code, PutawayErrorCode.ForgedClientClaim);

      const polluted = JSON.parse('{"receivingSessionId":"grn-1","__proto__":{"polluted":true}}');
      const hostile = planPutawayRecommendations(makeReq({ receivedGoods: polluted }));
      assert.equal(hostile.ok, false);
      assert.equal(hostile.code, PutawayErrorCode.HostileInput);
    });

    it('rejects authoritative quantity fields on StockPlacementRecord and fails closed on non-durable confirmation / SoD / illegal transitions', async () => {
      const req = makeReq();
      const plan = planPutawayRecommendations(req);
      const built = buildPlannedStockPlacement({
        placementId: asStockPlacementId('plc-1'),
        plan,
        request: req,
        createdAtUtc: '2026-12-27T01:00:00Z',
        p33ReconciliationRef: {
          transactionId: asInventoryTransactionId('tx-1'),
          movementId: asStockMovementId('mv-1'),
          expectedWarehouseAttributionMode: 'attributed',
        },
      });
      assert.equal(built.ok, true);
      if (!built.ok) return;

      const validCheck = validateStockPlacementRecord(built.placement, { tenantId: 'tenant-alpha', warehouseId: WH_MAIN });
      assert.equal(validCheck.valid, true);

      // Authoritative quantity field injected into StockPlacement MUST be rejected
      const withOnHand = validateStockPlacementRecord({ ...built.placement, onHandQty: '120000' });
      assert.equal(withOnHand.valid, false);
      assert.equal(withOnHand.code, PutawayErrorCode.ForbiddenQuantityField);

      // Cross-tenant & cross-warehouse checks
      assert.equal(validateStockPlacementRecord(built.placement, { tenantId: 'tenant-beta' }).code, PutawayErrorCode.CrossTenantDenied);
      assert.equal(validateStockPlacementRecord(built.placement, { warehouseId: WH_ANNEX }).code, PutawayErrorCode.WarehouseMismatch);

      // Default UnavailableDurableIdempotencyAdapter fails closed on confirmation
      const nonDurableConfirm = await evaluatePutawayConfirmation({
        plannedPlacement: built.placement,
        targetLocation: LOC_STR_A,
        currentWorkflowStatus: PutawayWorkflowStatus.InProgress,
        currentWorkflowVersion: 2,
        expectedWorkflowVersion: 2,
        idempotencyKey: 'idem-confirm-1',
        operationId: 'op-confirm-1',
        occurredAtUtc: '2026-12-27T02:00:00Z',
        placementScanRef: 'scan-str-a01',
        initiatorActorId: WORKER.actorId,
        approvalRefId: 'appr-sup-1',
        requireSod: true,
        tenantContext: TENANT_A,
        principal: SUPERVISOR,
        warehouseAccessGrant: GRANT_MAIN,
      });
      assert.equal(nonDurableConfirm.allowed, false);
      assert.equal(nonDurableConfirm.code, PutawayErrorCode.PersistenceUnavailable);
      assert.equal(nonDurableConfirm.durableIdempotency, false);
      assert.equal(nonDurableConfirm.modifiesStockLedger, false);

      // Even a non-durable adapter returning not_found MUST fail closed
      const fakeNonDurablePort: IdempotencyPersistencePort = {
        adapterKind: 'in_memory_double',
        durable: false,
        crossProcessSafe: false,
        realPostgresVerified: false,
        async lookup() {
          return { status: 'not_found' };
        },
      };
      const stillBlocked = await evaluatePutawayConfirmation(
        {
          plannedPlacement: built.placement,
          targetLocation: LOC_STR_A,
          currentWorkflowStatus: PutawayWorkflowStatus.InProgress,
          currentWorkflowVersion: 2,
          expectedWorkflowVersion: 2,
          idempotencyKey: 'idem-confirm-2',
          operationId: 'op-confirm-2',
          occurredAtUtc: '2026-12-27T02:00:00Z',
          placementScanRef: 'scan-str-a01',
          initiatorActorId: WORKER.actorId,
          approvalRefId: 'appr-sup-1',
          requireSod: true,
          tenantContext: TENANT_A,
          principal: SUPERVISOR,
          warehouseAccessGrant: GRANT_MAIN,
        },
        fakeNonDurablePort,
      );
      assert.equal(stillBlocked.allowed, false);
      assert.equal(stillBlocked.code, PutawayErrorCode.PersistenceUnavailable);

      // SoD violation rejected
      const sodFail = await evaluatePutawayConfirmation({
        plannedPlacement: built.placement,
        targetLocation: LOC_STR_A,
        currentWorkflowStatus: PutawayWorkflowStatus.InProgress,
        currentWorkflowVersion: 2,
        expectedWorkflowVersion: 2,
        idempotencyKey: 'idem-confirm-3',
        operationId: 'op-confirm-3',
        occurredAtUtc: '2026-12-27T02:00:00Z',
        placementScanRef: 'scan-str-a01',
        initiatorActorId: WORKER.actorId,
        approvalRefId: 'appr-self',
        requireSod: true,
        tenantContext: TENANT_A,
        principal: WORKER,
        warehouseAccessGrant: GRANT_MAIN,
      });
      assert.equal(sodFail.allowed, false);
      assert.equal(sodFail.code, PutawayErrorCode.SodViolation);

      // Illegal P7.06 transition (`Pending -> Completed`) rejected
      const illegalTrans = await evaluatePutawayConfirmation({
        plannedPlacement: built.placement,
        targetLocation: LOC_STR_A,
        currentWorkflowStatus: PutawayWorkflowStatus.Pending,
        currentWorkflowVersion: 0,
        expectedWorkflowVersion: 0,
        idempotencyKey: 'idem-confirm-4',
        operationId: 'op-confirm-4',
        occurredAtUtc: '2026-12-27T02:00:00Z',
        placementScanRef: 'scan-str-a01',
        initiatorActorId: WORKER.actorId,
        approvalRefId: 'appr-sup-1',
        requireSod: true,
        tenantContext: TENANT_A,
        principal: SUPERVISOR,
        warehouseAccessGrant: GRANT_MAIN,
      });
      assert.equal(illegalTrans.allowed, false);
      assert.equal(illegalTrans.code, PutawayErrorCode.IllegalTransition);

      // Duplicate / ambiguous idempotency check
      const ambigPort: IdempotencyPersistencePort = {
        adapterKind: 'test_double',
        durable: false,
        crossProcessSafe: false,
        realPostgresVerified: false,
        async lookup() {
          return {
            status: 'found',
            record: {
              tenantId: 'tenant-alpha',
              operationType: 'warehouse.putaway.confirm',
              idempotencyKey: 'idem-dup-1',
              requestHashSha256: 'a'.repeat(64),
              status: 'commit_ambiguous',
              operationId: 'op-old',
              responseSummaryJson: null,
              createdAtUtc: '2026-12-27T00:00:00Z',
              updatedAtUtc: '2026-12-27T00:00:01Z',
              expiresAtUtc: '2026-12-28T00:00:00Z',
            },
          };
        },
      };
      const ambig = await checkPutawayIdempotency({
        tenantId: 'tenant-alpha',
        idempotencyKey: 'idem-dup-1',
        requestHashSha256: 'a'.repeat(64),
        port: ambigPort,
      });
      assert.equal(ambig.allowed, false);
      assert.equal(ambig.reconciliationRequired, true);
    });
  });

  describe('P3.3 reconciliation & static purity/security hygiene', () => {
    it('reconciles StockPlacement metadata against P3.3 movement without defining stock quantities', () => {
      const req = makeReq();
      const plan = planPutawayRecommendations(req);
      const built = buildPlannedStockPlacement({
        placementId: asStockPlacementId('plc-rec-1'),
        plan,
        request: req,
        createdAtUtc: '2026-12-27T01:00:00Z',
        p33ReconciliationRef: {
          transactionId: asInventoryTransactionId('tx-1'),
          movementId: asStockMovementId('mv-1'),
          expectedWarehouseAttributionMode: 'attributed',
        },
      });
      assert.equal(built.ok, true);
      if (!built.ok) return;

      const tx: StockTransactionRecord = {
        id: asInventoryTransactionId('tx-1'),
        tenantId: 'tenant-alpha',
        transactionType: InventoryTransactionType.Receipt,
        status: InventoryTransactionStatus.Posted,
        referenceType: InventoryReferenceType.Grn,
        referenceId: GRN_1,
        reason: null,
        actorId: WORKER.actorId,
        idempotencyKey: 'idem-p33-1',
        correlationId: 'corr-p33-1',
        postingId: asInventoryPostingId('post-1'),
        occurredAt: '2026-12-27T01:00:00Z',
        postedAt: '2026-12-27T01:00:05Z',
        reversesTransactionId: null,
        reversedByTransactionId: null,
        movementIds: [asStockMovementId('mv-1')],
      };
      const mv: StockMovementRecord = {
        id: asStockMovementId('mv-1'),
        tenantId: 'tenant-alpha',
        transactionId: asInventoryTransactionId('tx-1'),
        sequence: '1',
        productId: PROD_COLA,
        baseUnitId: UNIT_CAN,
        movementType: StockMovementType.Receipt,
        direction: StockMovementDirection.In,
        quantity: '120000',
        bucket: StockBucket.Available,
        balanceBefore: '0',
        balanceAfter: '120000',
        packagingTrace: null,
        reversesMovementId: null,
        reason: null,
        referenceType: InventoryReferenceType.Grn,
        referenceId: GRN_1,
        actorId: WORKER.actorId,
        occurredAt: '2026-12-27T01:00:00Z',
        correlationId: 'corr-p33-1',
        idempotencyKey: 'idem-p33-1',
        warehouseAttribution: {
          mode: 'attributed',
          warehouseRef: { tenantId: 'tenant-alpha', warehouseId: WH_MAIN },
        },
      };

      const matched = reconcileStockPlacementWithP33Movement({ placement: built.placement, transaction: tx, movement: mv });
      assert.equal(matched.matched, true);
      assert.equal(matched.placementDefinesQuantity, false);
      assert.equal(matched.soleStockAuthority, 'P3.3_StockLedgerService');

      const mismatch = reconcileStockPlacementWithP33Movement({
        placement: built.placement,
        transaction: tx,
        movement: { ...mv, baseUnitId: UNIT_BOTTLE, warehouseAttribution: { mode: 'legacy_unassigned', warehouseRef: null } },
      });
      assert.equal(mismatch.matched, false);
      assert.equal(mismatch.code, PutawayErrorCode.ReconciliationMismatch);
      assert.ok(mismatch.discrepancies.includes('BASE_UNIT_ID_MISMATCH'));
      assert.ok(mismatch.discrepancies.some((d) => d.startsWith('WAREHOUSE_ATTRIBUTION_MODE_MISMATCH')));

      const readiness = inspectPutawayReadiness();
      assert.equal(readiness.nonClaims.enablesWarehousePosting, false);
      assert.equal(readiness.nonClaims.capacityGuaranteedInProduction, false);
    });

    it('passes static security & purity hygiene scan with zero forbidden tokens', () => {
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
      ];
      for (const rel of [
        'src/shared/warehousePutawayContracts.ts',
        'server/warehouse/putawayGovernance.ts',
      ]) {
        const content = fs.readFileSync(path.resolve(process.cwd(), rel), 'utf8');
        const executable = content
          .replace(/\/\*[\s\S]*?\*\//g, '')
          .split('\n')
          .filter((line) => !line.trimStart().startsWith('//'))
          .join('\n');
        for (const token of forbidden) {
          assert.equal(
            executable.includes(token),
            false,
            `Forbidden token "${token}" found in ${rel}`,
          );
        }
      }
    });
  });
});
