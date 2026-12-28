/**
 * P7.10 — Focused Adversarial & Contract Tests for FEFO, Reservation-Aware
 * Picking Planning, Anti-Double-Counting Invariants & Pick Verification.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';

import {
  checkPickingIdempotency,
  evaluatePickVerification,
  inspectPickingReadiness,
  planFefoReservationAwarePicking,
  validatePickQuantityBreakdown,
} from '../server/warehouse/fefoPickingGovernance.ts';
import { BatchLifecycleStatus, asBatchId } from '../src/shared/batchInventory.ts';
import { asProductId } from '../src/shared/catalogue.ts';
import { asPackagingId, asUnitId } from '../src/shared/catalogueTaxonomy.ts';
import { AiAuthorityLevel, DomainId } from '../src/shared/constants.ts';
import { INVENTORY_PERMISSIONS } from '../src/shared/inventory.ts';
import { ReservationStatus, asReservationId } from '../src/shared/inventoryReservation.ts';
import type { SalesOrderId, SalesOrderLineId } from '../src/shared/salesOrderContracts.ts';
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
  PickingErrorCode,
  type AuthoritativePickCandidateEvidence,
  type FefoPickPlanRequest,
  type PickVerificationRequest,
  type PickingExpiryPolicy,
} from '../src/shared/warehousePickingContracts.ts';
import {
  WAREHOUSE_AUTHORITY_MAP,
  type IdempotencyPersistencePort,
} from '../src/shared/warehouseReliabilityContracts.ts';
import {
  asStockPlacementId,
  type StockPlacementRecord,
} from '../src/shared/warehousePutawayContracts.ts';
import { PickWorkflowStatus, asPickWorkflowId } from '../src/shared/warehouseWorkflowContracts.ts';

const TENANT_A: TenantContext = Object.freeze({
  tenantId: 'tenant-alpha',
  isolationMode: 'strict_row_scoped',
  source: 'auth_token',
});

const WH_MAIN = asWarehouseId('wh-main');
const WH_ANNEX = asWarehouseId('wh-annex');
const PROD_COLA = asProductId('prod-cola-330');
const PROD_JUICE = asProductId('prod-juice-500');
const UNIT_CAN = asUnitId('unit-can');
const PKG_CTN24 = asPackagingId('pkg-ctn-24');
const SO_1 = 'so-1001' as SalesOrderId;
const SO_LINE_1 = 'so-line-1' as SalesOrderLineId;
const RES_1 = asReservationId('res-1001');
const PICK_1 = asPickWorkflowId('pick-wf-1');

const GRANT_MAIN: WarehouseAccessGrant = Object.freeze({
  status: 'explicit_allowlist',
  tenantId: 'tenant-alpha',
  source: 'server_verified_allowlist',
  allowedWarehouseIds: Object.freeze([WH_MAIN]),
  isPersisted: false,
  grantsWarehouseAccessByDefault: false,
});

const PLANNER: AuthPrincipal = Object.freeze({
  actorId: 'user-planner-1',
  actorKind: ActorKind.HumanUser,
  tenantId: 'tenant-alpha',
  roleIds: Object.freeze(['inventory_viewer']),
  permissions: Object.freeze([INVENTORY_PERMISSIONS.READ]),
});

const PICKER: AuthPrincipal = Object.freeze({
  actorId: 'user-picker-1',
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

const NO_PERM: AuthPrincipal = Object.freeze({
  actorId: 'user-none-3',
  actorKind: ActorKind.HumanUser,
  tenantId: 'tenant-alpha',
  roleIds: Object.freeze(['guest']),
  permissions: Object.freeze([]),
});

const AI_AGENT: AuthPrincipal = Object.freeze({
  actorId: 'ai-agent-1',
  actorKind: ActorKind.AiAgent,
  tenantId: 'tenant-alpha',
  roleIds: Object.freeze(['assistant']),
  permissions: Object.freeze([WAREHOUSE_PERMISSIONS.UPDATE, INVENTORY_PERMISSIONS.READ]),
});

const STRICT_EXPIRY_POLICY: PickingExpiryPolicy = Object.freeze({
  allowUnknownExpiryPolicy: false,
  allowExpiredPolicy: false,
  allowBlockedOrQuarantinedPolicy: false,
  nearExpiryThresholdDaysPolicy: 30,
  allowNearExpiryPolicy: true,
});

function makeLocation(overrides: {
  id: string;
  code: string;
  type?: WarehouseLocationType;
  status?: WarehouseLocationStatus;
  warehouseId?: typeof WH_MAIN;
  tenantId?: string;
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
      type: overrides.type ?? WarehouseLocationType.Picking,
      storageClass: WarehouseLocationStorageClass.DryFood,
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
      maxUnitsScaled: '500000',
      maxWeightGrams: null,
      maxCartons: null,
    }),
    createdAtIso: '2026-12-01T00:00:00Z',
    createdBy: 'user-sup-2',
  });
}

function makePlacement(overrides: {
  id: string;
  locationId: string;
  batchId?: string | null;
  productId?: typeof PROD_COLA;
  status?: StockPlacementRecord['status'];
  packagingId?: typeof PKG_CTN24 | null;
  warehouseId?: typeof WH_MAIN;
  tenantId?: string;
}): StockPlacementRecord {
  const status = overrides.status ?? 'confirmed_physical_unposted';
  return Object.freeze({
    contractVersion: 'p7.08.v1',
    domainId: DomainId.CoreDistribution,
    aiAuthorityLevel: AiAuthorityLevel.None,
    ownsStockQuantities: false,
    isInventoryLedger: false,
    isReservationAuthority: false,
    impliesStockExistsAtLocation: false,
    isAvailableInventory: false,
    isInventoryPosted: false,
    isPersisted: false,
    enablesWarehousePosting: false,
    soleStockAuthority: WAREHOUSE_AUTHORITY_MAP.soleStockAuthority,
    placementId: asStockPlacementId(overrides.id),
    status,
    tenantId: overrides.tenantId ?? 'tenant-alpha',
    warehouseId: overrides.warehouseId ?? WH_MAIN,
    locationId: asWarehouseLocationId(overrides.locationId),
    productId: overrides.productId ?? PROD_COLA,
    baseUnitId: UNIT_CAN,
    packagingId: overrides.packagingId === undefined ? PKG_CTN24 : overrides.packagingId,
    batchId: overrides.batchId === undefined ? asBatchId('batch-1') : overrides.batchId ? asBatchId(overrides.batchId) : null,
    handlingUnitId: null,
    putawayId: null,
    receivingSessionId: null,
    p33ReconciliationRef: null,
    plannedByActorId: PICKER.actorId,
    confirmedByActorId: status === 'confirmed_physical_unposted' ? SUPERVISOR.actorId : null,
    confirmationApprovalRefId: status === 'confirmed_physical_unposted' ? 'appr-put-1' : null,
    placementScanRef: status === 'confirmed_physical_unposted' ? 'scan-put-1' : null,
    version: status === 'confirmed_physical_unposted' ? 2 : 1,
    createdAtUtc: '2026-12-01T00:00:00Z',
    updatedAtUtc: '2026-12-01T01:00:00Z',
  });
}

function makeCandidate(overrides: {
  placementId: string;
  locationId: string;
  locationCode: string;
  locationType?: WarehouseLocationType;
  locationStatus?: WarehouseLocationStatus;
  placementStatus?: StockPlacementRecord['status'];
  batchId?: string | null;
  batchNumber?: string | null;
  batchStatus?: BatchLifecycleStatus | null;
  expiryDate?: string | null;
  receiptSeq?: string | null;
  p33Available?: string;
  p33OnHand?: string;
  otherReserved?: string;
  quantityBreakdown?: AuthoritativePickCandidateEvidence['quantityBreakdown'];
  productId?: typeof PROD_COLA;
}): AuthoritativePickCandidateEvidence {
  return Object.freeze({
    placement: makePlacement({
      id: overrides.placementId,
      locationId: overrides.locationId,
      batchId: overrides.batchId === undefined ? 'batch-a' : overrides.batchId,
      status: overrides.placementStatus,
      productId: overrides.productId,
    }),
    location: makeLocation({
      id: overrides.locationId,
      code: overrides.locationCode,
      type: overrides.locationType,
      status: overrides.locationStatus,
    }),
    batchId: overrides.batchId === undefined ? asBatchId('batch-a') : overrides.batchId ? asBatchId(overrides.batchId) : null,
    batchNumber: overrides.batchNumber === undefined ? 'LOT-A' : overrides.batchNumber,
    batchLifecycleStatus: overrides.batchStatus === undefined ? BatchLifecycleStatus.Active : overrides.batchStatus,
    expiryDate: overrides.expiryDate === undefined ? '2027-06-01' : overrides.expiryDate,
    verifiedReceiptSequence: overrides.receiptSeq === undefined ? '10' : overrides.receiptSeq,
    p33AvailableQtyScaled: overrides.p33Available ?? '100000',
    p33OnHandQtyScaled: overrides.p33OnHand ?? '100000',
    otherReservedQtyScaled: overrides.otherReserved ?? '0',
    ...(overrides.quantityBreakdown !== undefined ? { quantityBreakdown: overrides.quantityBreakdown } : {}),
  });
}

function makePlanReq(overrides: Partial<FefoPickPlanRequest> = {}): FefoPickPlanRequest {
  return {
    pickId: PICK_1,
    idempotencyKey: 'idem-pick-plan-1',
    operationId: 'op-pick-plan-1',
    businessDateIso: '2026-12-27',
    tenantContext: TENANT_A,
    principal: PLANNER,
    warehouseAccessGrant: GRANT_MAIN,
    targetTenantId: 'tenant-alpha',
    warehouseId: WH_MAIN,
    demand: {
      salesOrderId: SO_1,
      salesOrderLineId: SO_LINE_1,
      reservationId: RES_1,
      reservationStatus: ReservationStatus.Active,
      productId: PROD_COLA,
      baseUnitId: UNIT_CAN,
      packagingId: PKG_CTN24,
      requestedQtyScaled: '120000',
      reservationQtyScaled: '150000',
      stockSnapshotCompleteness: 'complete',
      stockSnapshotFreshness: 'fresh',
      reservationCompleteness: 'complete',
      reservationFreshness: 'fresh',
    },
    expiryPolicy: STRICT_EXPIRY_POLICY,
    candidates: [
      makeCandidate({
        placementId: 'plc-late',
        locationId: 'loc-pick-b',
        locationCode: 'P-B',
        batchId: 'batch-late',
        batchNumber: 'LOT-LATE',
        expiryDate: '2027-09-01',
        receiptSeq: '5',
        p33Available: '100000',
        p33OnHand: '100000',
      }),
      makeCandidate({
        placementId: 'plc-early-storage',
        locationId: 'loc-stor-a',
        locationCode: 'S-A',
        locationType: WarehouseLocationType.Storage,
        batchId: 'batch-early-s',
        batchNumber: 'LOT-ES',
        expiryDate: '2027-03-01',
        receiptSeq: '2',
        p33Available: '50000',
        p33OnHand: '50000',
      }),
      makeCandidate({
        placementId: 'plc-early-pick-seq10',
        locationId: 'loc-pick-c',
        locationCode: 'P-C',
        locationType: WarehouseLocationType.Picking,
        batchId: 'batch-early-p2',
        batchNumber: 'LOT-EP2',
        expiryDate: '2027-03-01',
        receiptSeq: '10',
        p33Available: '50000',
        p33OnHand: '50000',
      }),
      makeCandidate({
        placementId: 'plc-early-pick-seq2',
        locationId: 'loc-pick-a',
        locationCode: 'P-A',
        locationType: WarehouseLocationType.Picking,
        batchId: 'batch-early-p1',
        batchNumber: 'LOT-EP1',
        expiryDate: '2027-03-01',
        receiptSeq: '2',
        p33Available: '40000',
        p33OnHand: '40000',
      }),
    ],
    ...overrides,
  };
}

function makeVerifyReq(overrides: Partial<PickVerificationRequest> = {}): PickVerificationRequest {
  return {
    pickId: PICK_1,
    pickLineId: 'pick-line-1',
    reservationId: RES_1,
    salesOrderId: SO_1,
    currentWorkflowStatus: PickWorkflowStatus.Picking,
    currentWorkflowVersion: 2,
    expectedWorkflowVersion: 2,
    idempotencyKey: 'idem-verify-1',
    operationId: 'op-verify-1',
    occurredAtUtc: '2026-12-27T04:00:00Z',
    tenantContext: TENANT_A,
    principal: SUPERVISOR,
    warehouseAccessGrant: GRANT_MAIN,
    targetTenantId: 'tenant-alpha',
    warehouseId: WH_MAIN,
    expectedLocationId: asWarehouseLocationId('loc-pick-a'),
    actualLocationId: asWarehouseLocationId('loc-pick-a'),
    expectedProductId: PROD_COLA,
    actualProductId: PROD_COLA,
    expectedBatchId: asBatchId('batch-early-p1'),
    actualBatchId: asBatchId('batch-early-p1'),
    expectedBaseUnitId: UNIT_CAN,
    expectedQtyScaled: '24000',
    packageCount: '1',
    baseQtyPerPackage: { numerator: '24', denominator: '1' },
    pickedQtyScaled: '24000',
    scanInputMethod: 'barcode_scanner',
    scannedBarcode: '8901234567890',
    manualFallbackReason: null,
    shortageReason: null,
    initiatorActorId: PICKER.actorId,
    approvalRefId: 'appr-pick-1',
    requireSod: true,
    ...overrides,
  };
}

function makeDurableTestPort(): IdempotencyPersistencePort {
  return {
    adapterKind: 'test_double',
    durable: true,
    crossProcessSafe: true,
    realPostgresVerified: false,
    async lookup() {
      return { status: 'not_found' };
    },
  };
}

describe('P7.10 — FEFO, Reservation-Aware Picking & Pick Verification', () => {
  it('ranks candidates deterministically by FEFO, Picking before Storage, and numeric receipt sequence', () => {
    const plan = planFefoReservationAwarePicking(makePlanReq());
    assert.equal(plan.ok, true);
    assert.equal(plan.status, 'planned_full');
    assert.equal(plan.totalRecommendedQtyScaled, '120000');
    assert.equal(plan.shortfallQtyScaled, '0');
    assert.equal(plan.isPartialPlan, false);
    assert.equal(plan.partialPickAuthorized, false);
    assert.equal(plan.infersAtpFromPlacement, false);
    assert.equal(plan.reservesOrReleasesStock, false);
    assert.equal(plan.consumesReservations, false);
    assert.equal(plan.modifiesStockLedger, false);
    assert.equal(plan.invokesStockLedgerService, false);
    assert.equal(plan.liveFefoExecutionVerified, false);
    assert.equal(plan.warehousePostingEnabled, false);
    assert.ok(plan.requestHashSha256 && plan.requestHashSha256.length === 64);

    // Same expiry 2027-03-01: Picking seq 2 (40k) -> Picking seq 10 (50k) -> Storage seq 2 (take 30k of 50k)
    assert.deepEqual(
      plan.recommendedLines.map((l) => [l.placementId, l.recommendedPickQtyScaled]),
      [
        ['plc-early-pick-seq2', '40000'],
        ['plc-early-pick-seq10', '50000'],
        ['plc-early-storage', '30000'],
      ],
    );
    assert.equal(plan.recommendedLines[2].remainingEligibleAfterPlanScaled, '20000');

    // Reversed input order must yield identical recommendation output
    const reqReversed = makePlanReq({
      candidates: [...makePlanReq().candidates].reverse(),
    });
    const planReversed = planFefoReservationAwarePicking(reqReversed);
    assert.deepEqual(planReversed.recommendedLines, plan.recommendedLines);
    assert.equal(planReversed.requestHashSha256, plan.requestHashSha256);
  });

  it('excludes unknown, invalid, expired, near-expiry (policy), blocked, unconfirmed, wrong-type, and duplicate placements', () => {
    const req = makePlanReq({
      expiryPolicy: {
        allowUnknownExpiryPolicy: false,
        allowExpiredPolicy: false,
        allowBlockedOrQuarantinedPolicy: false,
        nearExpiryThresholdDaysPolicy: 30,
        allowNearExpiryPolicy: false,
      },
      candidates: [
        makeCandidate({ placementId: 'plc-unknown', locationId: 'loc-1', locationCode: 'L1', expiryDate: null }),
        makeCandidate({ placementId: 'plc-invalid-dt', locationId: 'loc-2', locationCode: 'L2', expiryDate: '2026-02-30' }),
        makeCandidate({ placementId: 'plc-expired', locationId: 'loc-3', locationCode: 'L3', expiryDate: '2026-12-27' }),
        makeCandidate({ placementId: 'plc-near', locationId: 'loc-4', locationCode: 'L4', expiryDate: '2027-01-15' }),
        makeCandidate({ placementId: 'plc-quar-batch', locationId: 'loc-5', locationCode: 'L5', batchStatus: BatchLifecycleStatus.Quarantined }),
        makeCandidate({ placementId: 'plc-quar-loc', locationId: 'loc-6', locationCode: 'L6', locationType: WarehouseLocationType.Quarantine }),
        makeCandidate({ placementId: 'plc-blocked-loc', locationId: 'loc-7', locationCode: 'L7', locationStatus: WarehouseLocationStatus.Blocked }),
        makeCandidate({ placementId: 'plc-planned', locationId: 'loc-8', locationCode: 'L8', placementStatus: 'planned' }),
        makeCandidate({ placementId: 'plc-good', locationId: 'loc-9', locationCode: 'L9', expiryDate: '2027-06-01', p33Available: '120000', p33OnHand: '120000' }),
        makeCandidate({ placementId: 'plc-good', locationId: 'loc-9', locationCode: 'L9', expiryDate: '2027-06-01', p33Available: '120000', p33OnHand: '120000' }),
      ],
    });
    const plan = planFefoReservationAwarePicking(req);
    assert.equal(plan.ok, true);
    assert.equal(plan.recommendedLines.length, 1);
    assert.equal(plan.recommendedLines[0].placementId, 'plc-good');
    assert.equal(plan.excludedCandidates.length, 9);

    const byId = new Map(plan.excludedCandidates.map((e) => [`${e.placementId}:${e.locationId}:${e.reasons[0]}`, e]));
    const unknownEx = plan.excludedCandidates.find((e) => e.placementId === 'plc-unknown');
    assert.equal(unknownEx?.expiryState, 'unknown_expiry');
    assert.ok(unknownEx?.reasons.includes('UNKNOWN_EXPIRY_EXCLUDED_BY_POLICY'));
    assert.equal(plan.excludedCandidates.find((e) => e.placementId === 'plc-invalid-dt')?.expiryState, 'invalid_date');
    assert.equal(plan.excludedCandidates.find((e) => e.placementId === 'plc-expired')?.expiryState, 'known_expired');
    assert.equal(plan.excludedCandidates.find((e) => e.placementId === 'plc-near')?.expiryState, 'known_near_expiry');
    assert.ok(plan.excludedCandidates.find((e) => e.placementId === 'plc-quar-batch')?.reasons.includes('BATCH_STATUS_INELIGIBLE:quarantined'));
    assert.ok(plan.excludedCandidates.find((e) => e.placementId === 'plc-quar-loc')?.reasons.includes('LOCATION_TYPE_NOT_PICKABLE:quarantine'));
    assert.ok(plan.excludedCandidates.find((e) => e.placementId === 'plc-blocked-loc')?.reasons.includes('LOCATION_NOT_ACTIVE:blocked'));
    assert.ok(plan.excludedCandidates.find((e) => e.placementId === 'plc-planned')?.reasons.includes('PLACEMENT_NOT_CONFIRMED:planned'));
    assert.ok([...byId.values()].some((e) => e.reasons.includes('DUPLICATE_CANDIDATE_PLACEMENT')));

    // When unknown expiry IS explicitly allowed, known expiry still ranks strictly first
    const allowUnknown = planFefoReservationAwarePicking(
      makePlanReq({
        expiryPolicy: { ...STRICT_EXPIRY_POLICY, allowUnknownExpiryPolicy: true },
        candidates: [
          makeCandidate({ placementId: 'plc-unk', locationId: 'loc-u', locationCode: 'A-1', expiryDate: null, p33Available: '80000', p33OnHand: '80000' }),
          makeCandidate({ placementId: 'plc-kwn', locationId: 'loc-k', locationCode: 'Z-9', expiryDate: '2028-01-01', p33Available: '80000', p33OnHand: '80000' }),
        ],
      }),
    );
    assert.equal(allowUnknown.ok, true);
    assert.deepEqual(
      allowUnknown.recommendedLines.map((l) => [l.placementId, l.expiryState]),
      [
        ['plc-kwn', 'known_fresh'],
        ['plc-unk', 'unknown_expiry'],
      ],
    );
  });

  it('fails closed on stale/incomplete/unavailable stock or reservation evidence and ineligible reservations', () => {
    const staleStock = planFefoReservationAwarePicking(
      makePlanReq({ demand: { ...makePlanReq().demand, stockSnapshotFreshness: 'stale' } }),
    );
    assert.equal(staleStock.ok, false);
    assert.equal(staleStock.code, PickingErrorCode.SourceStaleOrIncomplete);

    const partialRes = planFefoReservationAwarePicking(
      makePlanReq({ demand: { ...makePlanReq().demand, reservationCompleteness: 'incomplete' } }),
    );
    assert.equal(partialRes.ok, false);
    assert.equal(partialRes.code, PickingErrorCode.SourceStaleOrIncomplete);

    const unavailable = planFefoReservationAwarePicking(
      makePlanReq({ demand: { ...makePlanReq().demand, reservationFreshness: 'unavailable' } }),
    );
    assert.equal(unavailable.ok, false);
    assert.equal(unavailable.code, PickingErrorCode.SourceUnavailable);

    const expiredRes = planFefoReservationAwarePicking(
      makePlanReq({ demand: { ...makePlanReq().demand, reservationStatus: ReservationStatus.Expired } }),
    );
    assert.equal(expiredRes.ok, false);
    assert.equal(expiredRes.code, PickingErrorCode.ReservationIneligible);

    const exceedsRes = planFefoReservationAwarePicking(
      makePlanReq({ demand: { ...makePlanReq().demand, requestedQtyScaled: '200000', reservationQtyScaled: '150000' } }),
    );
    assert.equal(exceedsRes.ok, false);
    assert.equal(exceedsRes.code, PickingErrorCode.ReservationIneligible);
  });

  it('prevents double counting, enforces breakdown subset hierarchy, and never auto-authorizes partial plans', () => {
    assert.equal(
      validatePickQuantityBreakdown({
        onHandQtyScaled: '100',
        reservedQtyScaled: '80',
        allocatedQtyScaled: '60',
        pickedQtyScaled: '40',
        stagedQtyScaled: '20',
      }).valid,
      true,
    );

    const badBreakdown = validatePickQuantityBreakdown({
      onHandQtyScaled: '100',
      reservedQtyScaled: '80',
      allocatedQtyScaled: '90',
      pickedQtyScaled: '40',
      stagedQtyScaled: '20',
    });
    assert.equal(badBreakdown.valid, false);
    assert.equal(badBreakdown.code, PickingErrorCode.ReservationDoubleCount);

    const planWithBadBreakdown = planFefoReservationAwarePicking(
      makePlanReq({
        candidates: [
          makeCandidate({
            placementId: 'plc-bad',
            locationId: 'loc-1',
            locationCode: 'P-1',
            quantityBreakdown: {
              onHandQtyScaled: '100',
              reservedQtyScaled: '120',
              allocatedQtyScaled: '0',
              pickedQtyScaled: '0',
              stagedQtyScaled: '0',
            },
          }),
        ],
      }),
    );
    assert.equal(planWithBadBreakdown.ok, false);
    assert.equal(planWithBadBreakdown.code, PickingErrorCode.ReservationDoubleCount);

    // Other reservation reduces net eligible without double-subtracting own reservation
    const otherResPlan = planFefoReservationAwarePicking(
      makePlanReq({
        demand: { ...makePlanReq().demand, requestedQtyScaled: '100000', reservationQtyScaled: '100000' },
        candidates: [
          makeCandidate({
            placementId: 'plc-shared',
            locationId: 'loc-s',
            locationCode: 'P-S',
            p33OnHand: '150000',
            p33Available: '150000',
            otherReserved: '70000',
          }),
        ],
      }),
    );
    assert.equal(otherResPlan.ok, false);
    assert.equal(otherResPlan.status, 'insufficient_eligible_stock');
    assert.equal(otherResPlan.code, PickingErrorCode.InsufficientEligibleStock);
    assert.equal(otherResPlan.totalRecommendedQtyScaled, '80000');
    assert.equal(otherResPlan.shortfallQtyScaled, '20000');
    assert.equal(otherResPlan.isPartialPlan, true);
    assert.equal(otherResPlan.partialPickAuthorized, false);
  });

  it('verifies full picks via barcode scanner and manual fallback, blocks partial pick via P6-OD-06, and rejects mismatches', async () => {
    const port = makeDurableTestPort();

    const fullOk = await evaluatePickVerification(makeVerifyReq(), port);
    assert.equal(fullOk.allowed, true);
    assert.equal(fullOk.verifiedQtyScaled, '24000');
    assert.equal(fullOk.shortageQtyScaled, '0');
    assert.equal(fullOk.isPartialPick, false);
    assert.equal(fullOk.nextWorkflowStatus, PickWorkflowStatus.PickedVerified);
    assert.equal(fullOk.nextWorkflowVersion, 3);
    assert.equal(fullOk.durableIdempotency, true);
    assert.equal(fullOk.modifiesStockLedger, false);
    assert.equal(fullOk.consumesReservations, false);
    assert.equal(fullOk.mutatesReservations, false);
    assert.equal(fullOk.warehousePostingEnabled, false);

    // Manual entry requires bounded fallback reason
    const manualMissing = await evaluatePickVerification(
      makeVerifyReq({ scanInputMethod: 'manual_entry', scannedBarcode: null, manualFallbackReason: null }),
      port,
    );
    assert.equal(manualMissing.allowed, false);
    assert.equal(manualMissing.code, PickingErrorCode.MalformedInput);

    const manualOk = await evaluatePickVerification(
      makeVerifyReq({
        scanInputMethod: 'manual_entry',
        scannedBarcode: null,
        manualFallbackReason: 'Damaged barcode label visually verified with supervisor.',
      }),
      port,
    );
    assert.equal(manualOk.allowed, true);

    // Wrong product / batch / location strictly rejected
    const wrongProd = await evaluatePickVerification(makeVerifyReq({ actualProductId: PROD_JUICE }), port);
    assert.equal(wrongProd.allowed, false);
    assert.equal(wrongProd.code, PickingErrorCode.WrongProduct);

    const wrongBatch = await evaluatePickVerification(makeVerifyReq({ actualBatchId: asBatchId('batch-wrong') }), port);
    assert.equal(wrongBatch.allowed, false);
    assert.equal(wrongBatch.code, PickingErrorCode.WrongBatch);

    const wrongLoc = await evaluatePickVerification(
      makeVerifyReq({ actualLocationId: asWarehouseLocationId('loc-wrong') }),
      port,
    );
    assert.equal(wrongLoc.allowed, false);
    assert.equal(wrongLoc.code, PickingErrorCode.WrongLocation);

    // Conversion mismatch & over-pick rejected
    const convMismatch = await evaluatePickVerification(
      makeVerifyReq({ packageCount: '1', baseQtyPerPackage: { numerator: '12', denominator: '1' }, pickedQtyScaled: '24000' }),
      port,
    );
    assert.equal(convMismatch.allowed, false);
    assert.equal(convMismatch.code, PickingErrorCode.ConversionInvalid);

    const overPick = await evaluatePickVerification(
      makeVerifyReq({ packageCount: null, baseQtyPerPackage: null, pickedQtyScaled: '25000' }),
      port,
    );
    assert.equal(overPick.allowed, false);
    assert.equal(overPick.code, PickingErrorCode.MalformedInput);

    // Partial pick fails closed on P6-OD-06 short-pick policy gate
    const shortPick = await evaluatePickVerification(
      makeVerifyReq({
        packageCount: null,
        baseQtyPerPackage: null,
        pickedQtyScaled: '20000',
        shortageReason: 'Only 20 cans undamaged in bin.',
      }),
      port,
    );
    assert.equal(shortPick.allowed, false);
    assert.equal(shortPick.code, PickingErrorCode.ShortPickPolicyBlocked);
    assert.equal(shortPick.isPartialPick, true);
    assert.equal(shortPick.requiresShortPickReview, true);
    assert.equal(shortPick.shortageQtyScaled, '4000');
  });

  it('enforces tenant isolation, warehouse grant, RBAC, NO_AI, SoD, hostile input rejection, and durable idempotency', async () => {
    const port = makeDurableTestPort();

    // Cross-tenant & cross-warehouse
    assert.equal(
      planFefoReservationAwarePicking(makePlanReq({ targetTenantId: 'tenant-beta' })).code,
      PickingErrorCode.CrossTenantDenied,
    );
    assert.equal(
      planFefoReservationAwarePicking(makePlanReq({ warehouseId: WH_ANNEX })).code,
      PickingErrorCode.WarehouseAccessDenied,
    );
    assert.equal(
      planFefoReservationAwarePicking(makePlanReq({ principal: NO_PERM })).code,
      PickingErrorCode.PermissionDenied,
    );

    // NO_AI & SoD & Terminal state
    assert.equal(
      (await evaluatePickVerification(makeVerifyReq({ principal: AI_AGENT }), port)).code,
      PickingErrorCode.AiMutationForbidden,
    );
    assert.equal(
      (await evaluatePickVerification(makeVerifyReq({ initiatorActorId: SUPERVISOR.actorId }), port)).code,
      PickingErrorCode.SodViolation,
    );
    assert.equal(
      (await evaluatePickVerification(makeVerifyReq({ approvalRefId: null }), port)).code,
      PickingErrorCode.MissingApprovalEvidence,
    );
    assert.equal(
      (await evaluatePickVerification(makeVerifyReq({ currentWorkflowStatus: PickWorkflowStatus.PickedVerified }), port)).code,
      PickingErrorCode.TerminalStateLocked,
    );

    // Hostile / forged root bypass key rejected
    const forgedReq = { ...makeVerifyReq(), bypassSod: true } as unknown as PickVerificationRequest;
    assert.equal((await evaluatePickVerification(forgedReq, port)).code, PickingErrorCode.ForgedClientClaim);

    // Default UnavailableDurableIdempotencyAdapter & non-durable port fail closed
    assert.equal(
      (await evaluatePickVerification(makeVerifyReq())).code,
      PickingErrorCode.PersistenceUnavailable,
    );
    const nonDurablePort: IdempotencyPersistencePort = {
      adapterKind: 'test_double',
      durable: false,
      crossProcessSafe: false,
      realPostgresVerified: false,
      async lookup() {
        return { status: 'not_found' };
      },
    };
    assert.equal(
      (await evaluatePickVerification(makeVerifyReq(), nonDurablePort)).code,
      PickingErrorCode.PersistenceUnavailable,
    );

    // Ambiguous commit requires reconciliation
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
            operationType: 'warehouse.picking.verify',
            idempotencyKey: 'idem-ambig-1',
            requestHashSha256: 'b'.repeat(64),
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
    const ambig = await checkPickingIdempotency({
      tenantId: 'tenant-alpha',
      idempotencyKey: 'idem-ambig-1',
      requestHashSha256: 'b'.repeat(64),
      port: ambigPort,
    });
    assert.equal(ambig.allowed, false);
    assert.equal(ambig.reconciliationRequired, true);

    const readiness = inspectPickingReadiness();
    assert.equal(readiness.nonClaims.enablesWarehousePosting, false);
    assert.equal(readiness.nonClaims.liveFefoExecutionVerified, false);
    assert.equal(readiness.nonClaims.doubleSubtractsReservedAllocatedPicked, false);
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
      'src/shared/warehousePickingContracts.ts',
      'server/warehouse/fefoPickingGovernance.ts',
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
