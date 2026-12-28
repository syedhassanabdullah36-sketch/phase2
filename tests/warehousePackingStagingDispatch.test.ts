/**
 * P7.11 — Focused Adversarial & Contract Tests for Packing, Staging,
 * Dispatch Readiness & Controlled Handover Governance.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';

import {
  checkPackingDispatchIdempotency,
  evaluateControlledHandover,
  evaluateDispatchReadiness,
  evaluatePackingCompletion,
  evaluateStagingAssignment,
  inspectPackingDispatchReadiness,
  validatePickPackStageQuantities,
} from '../server/warehouse/packingStagingDispatchGovernance.ts';
import { BatchLifecycleStatus, asBatchId } from '../src/shared/batchInventory.ts';
import { asProductId } from '../src/shared/catalogue.ts';
import { asPackagingId, asUnitId } from '../src/shared/catalogueTaxonomy.ts';
import { AiAuthorityLevel, DomainId } from '../src/shared/constants.ts';
import { INVENTORY_PERMISSIONS } from '../src/shared/inventory.ts';
import { asReservationId } from '../src/shared/inventoryReservation.ts';
import type { SalesOrderId, SalesOrderLineId } from '../src/shared/salesOrderContracts.ts';
import { ActorKind, type AuthPrincipal, type TenantContext } from '../src/shared/security.ts';
import type { WarehouseAccessGrant } from '../src/shared/securityTenantIsolationContracts.ts';
import type { DeliveryRefId } from '../src/shared/vanLoadPlanningContracts.ts';
import { WAREHOUSE_PERMISSIONS, asWarehouseId } from '../src/shared/warehouse.ts';
import {
  WarehouseLocationStatus,
  WarehouseLocationStorageClass,
  WarehouseLocationType,
  asWarehouseLocationId,
  type WarehouseLocationRecord,
} from '../src/shared/warehouseLocationContracts.ts';
import {
  PackingDispatchErrorCode,
  asHandoverRefId,
  asPackingPackageId,
  type DispatchReadinessRequest,
  type HandoverRequest,
  type PackingEvaluationRequest,
  type StagingEvaluationRequest,
} from '../src/shared/warehousePackingDispatchContracts.ts';
import type { IdempotencyPersistencePort } from '../src/shared/warehouseReliabilityContracts.ts';
import {
  HandlingUnitStatus,
  HandlingUnitType,
  asHandlingUnitId,
} from '../src/shared/warehouseStockDimensions.ts';
import {
  PackStagingWorkflowStatus,
  PickWorkflowStatus,
  asPackStagingWorkflowId,
  asPickWorkflowId,
} from '../src/shared/warehouseWorkflowContracts.ts';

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
const BATCH_A = asBatchId('batch-a');
const BATCH_B = asBatchId('batch-b');
const SO_1 = 'so-2001' as SalesOrderId;
const SO_2 = 'so-2002' as SalesOrderId;
const SO_LINE_1 = 'so-line-1' as SalesOrderLineId;
const RES_1 = asReservationId('res-2001');
const DEL_1 = 'del-route-1' as DeliveryRefId;
const PICK_1 = asPickWorkflowId('pick-wf-1');
const PS_1 = asPackStagingWorkflowId('ps-wf-1');
const PKG_1 = asPackingPackageId('pkg-box-1');
const PKG_2 = asPackingPackageId('pkg-box-2');
const HU_1 = asHandlingUnitId('hu-pal-1');
const HU_2 = asHandlingUnitId('hu-pal-2');
const HO_1 = asHandoverRefId('ho-ref-1');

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
  permissions: Object.freeze([WAREHOUSE_PERMISSIONS.UPDATE, INVENTORY_PERMISSIONS.READ]),
});

const AI_AGENT: AuthPrincipal = Object.freeze({
  actorId: 'ai-bot-1',
  actorKind: ActorKind.AiAgent,
  tenantId: 'tenant-alpha',
  roleIds: Object.freeze(['assistant']),
  permissions: Object.freeze([WAREHOUSE_PERMISSIONS.UPDATE, INVENTORY_PERMISSIONS.READ]),
});

const NO_PERM: AuthPrincipal = Object.freeze({
  actorId: 'user-guest-3',
  actorKind: ActorKind.HumanUser,
  tenantId: 'tenant-alpha',
  roleIds: Object.freeze(['guest']),
  permissions: Object.freeze([]),
});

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

function makeAmbiguousPort(hash: string): IdempotencyPersistencePort {
  return {
    adapterKind: 'test_double',
    durable: true,
    crossProcessSafe: true,
    realPostgresVerified: false,
    async lookup() {
      return {
        status: 'found',
        record: {
          tenantId: 'tenant-alpha',
          operationType: 'warehouse.handover.evaluate',
          idempotencyKey: 'idem-dup-ho-1',
          requestHashSha256: hash,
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
}

function makeStagingLocation(overrides: {
  type?: WarehouseLocationType;
  status?: WarehouseLocationStatus;
  warehouseId?: typeof WH_MAIN;
  tenantId?: string;
} = {}): WarehouseLocationRecord {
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
      locationId: asWarehouseLocationId('loc-dispatch-1'),
      tenantId: overrides.tenantId ?? 'tenant-alpha',
      warehouseId: overrides.warehouseId ?? WH_MAIN,
      code: 'D-01',
      name: 'Dispatch Bay 1',
      type: overrides.type ?? WarehouseLocationType.Dispatch,
      storageClass: WarehouseLocationStorageClass.DryFood,
      parentLocationId: null,
      groupLabel: null,
    }),
    lifecycle: Object.freeze({
      status: overrides.status ?? WarehouseLocationStatus.Active,
      statusReason: null,
      version: 1,
      updatedAtIso: '2026-12-01T00:00:00Z',
      updatedBy: SUPERVISOR.actorId,
    }),
    capacity: Object.freeze({
      maxUnitsScaled: '500000',
      maxWeightGrams: null,
      maxCartons: null,
    }),
    createdAtIso: '2026-12-01T00:00:00Z',
    createdBy: SUPERVISOR.actorId,
  });
}

function makePackReq(overrides: Partial<PackingEvaluationRequest> = {}): PackingEvaluationRequest {
  return {
    packStagingId: PS_1,
    currentWorkflowStatus: PackStagingWorkflowStatus.Open,
    currentWorkflowVersion: 1,
    expectedWorkflowVersion: 1,
    idempotencyKey: 'idem-pack-1',
    operationId: 'op-pack-1',
    occurredAtUtc: '2026-12-27T04:10:00Z',
    tenantContext: TENANT_A,
    principal: SUPERVISOR,
    warehouseAccessGrant: GRANT_MAIN,
    targetTenantId: 'tenant-alpha',
    warehouseId: WH_MAIN,
    pickEvidence: {
      pickId: PICK_1,
      pickLineId: 'pick-line-1',
      pickStatus: PickWorkflowStatus.PickedVerified,
      pickVerified: true,
      scanVerificationRef: 'scan-pick-1',
      batchCheckRef: 'batch-chk-1',
      salesOrderId: SO_1,
      salesOrderLineId: SO_LINE_1,
      reservationId: RES_1,
      productId: PROD_COLA,
      baseUnitId: UNIT_CAN,
      packagingId: PKG_CTN24,
      batchId: BATCH_A,
      batchLifecycleStatus: BatchLifecycleStatus.Active,
      expiryDate: '2027-06-01',
      expectedQtyScaled: '48000',
      verifiedPickedQtyScaled: '48000',
    },
    packages: [
      {
        packageId: PKG_1,
        handlingUnitId: HU_1,
        handlingUnitType: HandlingUnitType.Carton,
        handlingUnitStatus: HandlingUnitStatus.Active,
        productId: PROD_COLA,
        baseUnitId: UNIT_CAN,
        packagingId: PKG_CTN24,
        batchId: BATCH_A,
        expiryDate: '2027-06-01',
        packedQtyScaled: '24000',
        condition: 'intact',
        damageReason: null,
      },
      {
        packageId: PKG_2,
        handlingUnitId: HU_2,
        handlingUnitType: HandlingUnitType.Carton,
        handlingUnitStatus: HandlingUnitStatus.Active,
        productId: PROD_COLA,
        baseUnitId: UNIT_CAN,
        packagingId: PKG_CTN24,
        batchId: BATCH_A,
        expiryDate: '2027-06-01',
        packedQtyScaled: '24000',
        condition: 'intact',
        damageReason: null,
      },
    ],
    allowPartialPackingPolicy: false,
    shortageReason: null,
    exceptions: [],
    initiatorActorId: WORKER.actorId,
    approvalRefId: 'appr-pack-1',
    requireSod: true,
    packageCountEvidenceRef: 'pkg-cnt-2',
    ...overrides,
  };
}

function makeStageReq(overrides: Partial<StagingEvaluationRequest> = {}): StagingEvaluationRequest {
  return {
    packStagingId: PS_1,
    currentWorkflowStatus: PackStagingWorkflowStatus.Packed,
    currentWorkflowVersion: 2,
    expectedWorkflowVersion: 2,
    idempotencyKey: 'idem-stage-1',
    operationId: 'op-stage-1',
    occurredAtUtc: '2026-12-27T04:20:00Z',
    tenantContext: TENANT_A,
    principal: SUPERVISOR,
    warehouseAccessGrant: GRANT_MAIN,
    targetTenantId: 'tenant-alpha',
    warehouseId: WH_MAIN,
    salesOrderId: SO_1,
    reservationId: RES_1,
    stagingLocation: makeStagingLocation(),
    expectedPackageIds: [PKG_1, PKG_2],
    expectedProductId: PROD_COLA,
    expectedBaseUnitId: UNIT_CAN,
    expectedBatchId: BATCH_A,
    quantityCheck: {
      pickedQtyScaled: '48000',
      packedQtyScaled: '48000',
      stagedQtyScaled: '48000',
      handedOverQtyScaled: '0',
    },
    stagedPackages: [
      {
        packageId: PKG_1,
        handlingUnitId: HU_1,
        salesOrderId: SO_1,
        productId: PROD_COLA,
        baseUnitId: UNIT_CAN,
        batchId: BATCH_A,
        stagedQtyScaled: '24000',
        condition: 'intact',
        scanRef: 'scan-stg-1',
      },
      {
        packageId: PKG_2,
        handlingUnitId: HU_2,
        salesOrderId: SO_1,
        productId: PROD_COLA,
        baseUnitId: UNIT_CAN,
        batchId: BATCH_A,
        stagedQtyScaled: '24000',
        condition: 'intact',
        scanRef: 'scan-stg-2',
      },
    ],
    allowPartialStagingPolicy: false,
    snapshotCompleteness: 'complete',
    snapshotFreshness: 'fresh',
    reconciliationRef: 'recon-stg-1',
    exceptions: [],
    initiatorActorId: WORKER.actorId,
    approvalRefId: 'appr-stg-1',
    requireSod: true,
    ...overrides,
  };
}

function makeReadinessReq(overrides: Partial<DispatchReadinessRequest> = {}): DispatchReadinessRequest {
  return {
    packStagingId: PS_1,
    idempotencyKey: 'idem-ready-1',
    operationId: 'op-ready-1',
    tenantContext: TENANT_A,
    principal: SUPERVISOR,
    warehouseAccessGrant: GRANT_MAIN,
    targetTenantId: 'tenant-alpha',
    warehouseId: WH_MAIN,
    fulfilment: {
      salesOrderId: SO_1,
      salesOrderStatus: 'confirmed',
      fulfilmentAuthorizedByP6: true,
      fulfilmentAuthRefId: 'p6-auth-1',
      destinationRefId: 'dest-retail-7',
      authorizedDestinationIds: ['dest-retail-7'],
      deliveryRefId: DEL_1,
      orderedQtyScaled: '48000',
      reservedQtyScaled: '48000',
      stageQuantities: {
        pickedQtyScaled: '48000',
        packedQtyScaled: '48000',
        stagedQtyScaled: '48000',
        handedOverQtyScaled: '0',
      },
      pickVerified: true,
      packingCompleted: true,
      stagingCompleted: true,
      stagingFreshness: 'fresh',
      stagingCompleteness: 'complete',
      openExceptions: [],
      approvalRefId: 'appr-ready-1',
      initiatorActorId: WORKER.actorId,
      reviewerActorId: SUPERVISOR.actorId,
      requireSod: true,
    },
    ...overrides,
  };
}

function makeHandoverReq(overrides: Partial<HandoverRequest> = {}): HandoverRequest {
  return {
    handoverRefId: HO_1,
    packStagingId: PS_1,
    currentWorkflowStatus: PackStagingWorkflowStatus.Staged,
    currentWorkflowVersion: 3,
    expectedWorkflowVersion: 3,
    idempotencyKey: 'idem-ho-1',
    operationId: 'op-ho-1',
    occurredAtUtc: '2026-12-27T04:30:00Z',
    tenantContext: TENANT_A,
    principal: SUPERVISOR,
    warehouseAccessGrant: GRANT_MAIN,
    targetTenantId: 'tenant-alpha',
    warehouseId: WH_MAIN,
    destinationRefId: 'dest-retail-7',
    authorizedDestinationIds: ['dest-retail-7'],
    salesOrderId: SO_1,
    reservationId: RES_1,
    deliveryRefId: DEL_1,
    receivingDeliveryActorId: 'driver-9',
    warehouseInitiatorActorId: WORKER.actorId,
    approvalRefId: 'appr-ho-1',
    requireSod: true,
    handoverChecklistRef: 'chk-ho-1',
    acceptanceEvidenceRef: 'sig-driver-9',
    rejectionOrExceptionReason: null,
    requestedOutcome: 'accepted',
    stageQuantities: {
      pickedQtyScaled: '48000',
      packedQtyScaled: '48000',
      stagedQtyScaled: '48000',
      handedOverQtyScaled: '48000',
    },
    packages: [
      {
        packageId: PKG_1,
        handlingUnitId: HU_1,
        expectedQtyScaled: '24000',
        handedOverQtyScaled: '24000',
        condition: 'intact',
      },
      {
        packageId: PKG_2,
        handlingUnitId: HU_2,
        expectedQtyScaled: '24000',
        handedOverQtyScaled: '24000',
        condition: 'intact',
      },
    ],
    ...overrides,
  };
}

describe('P7.11 — Packing, Staging, Dispatch Readiness & Handover', () => {
  it('completes valid packing with zero stock/ledger/dispatch side effects and blocks invalid/mismatched/duplicate/partial packs', async () => {
    const port = makeDurableTestPort();

    const ok = await evaluatePackingCompletion(makePackReq(), port);
    assert.equal(ok.allowed, true);
    assert.equal(ok.totalPackedQtyScaled, '48000');
    assert.equal(ok.packageCount, 2);
    assert.equal(ok.nextWorkflowStatus, PackStagingWorkflowStatus.Packed);
    assert.equal(ok.nextWorkflowVersion, 2);
    assert.equal(ok.impliesStockExistsInPackage, false);
    assert.equal(ok.modifiesStockLedger, false);
    assert.equal(ok.invokesStockLedgerService, false);
    assert.equal(ok.mutatesReservations, false);
    assert.equal(ok.executesDispatch, false);
    assert.equal(ok.warehousePostingEnabled, false);

    // Unverified pick evidence
    const badPick = await evaluatePackingCompletion(
      makePackReq({ pickEvidence: { ...makePackReq().pickEvidence, pickVerified: false } }),
      port,
    );
    assert.equal(badPick.code, PackingDispatchErrorCode.InvalidPickEvidence);

    // Duplicate package & duplicate handling unit
    const dupPkg = await evaluatePackingCompletion(
      makePackReq({ packages: [makePackReq().packages[0], makePackReq().packages[0]] }),
      port,
    );
    assert.equal(dupPkg.code, PackingDispatchErrorCode.DuplicatePackageRef);

    const dupHu = await evaluatePackingCompletion(
      makePackReq({
        packages: [
          makePackReq().packages[0],
          { ...makePackReq().packages[1], handlingUnitId: HU_1 },
        ],
      }),
      port,
    );
    assert.equal(dupHu.code, PackingDispatchErrorCode.DuplicatePackageRef);

    // Product / batch / expiry mismatches
    assert.equal(
      (await evaluatePackingCompletion(makePackReq({ packages: [{ ...makePackReq().packages[0], productId: PROD_JUICE }] }), port)).code,
      PackingDispatchErrorCode.ProductMismatch,
    );
    assert.equal(
      (await evaluatePackingCompletion(makePackReq({ packages: [{ ...makePackReq().packages[0], batchId: BATCH_B }] }), port)).code,
      PackingDispatchErrorCode.BatchMismatch,
    );
    assert.equal(
      (await evaluatePackingCompletion(makePackReq({ packages: [{ ...makePackReq().packages[0], expiryDate: '2028-01-01' }] }), port)).code,
      PackingDispatchErrorCode.ExpiryMismatch,
    );

    // Damaged package / open exception
    assert.equal(
      (await evaluatePackingCompletion(makePackReq({ packages: [{ ...makePackReq().packages[0], condition: 'damaged', damageReason: 'Crushed corner' }] }), port)).code,
      PackingDispatchErrorCode.PackageExceptionOpen,
    );

    // Partial packing blocked by unresolved policy, allowed when policy explicitly enabled with reason
    const partialBlocked = await evaluatePackingCompletion(
      makePackReq({ packages: [makePackReq().packages[0]] }),
      port,
    );
    assert.equal(partialBlocked.code, PackingDispatchErrorCode.PolicyGateBlocked);
    assert.equal(partialBlocked.isPartialPacking, true);

    const partialAllowed = await evaluatePackingCompletion(
      makePackReq({
        packages: [makePackReq().packages[0]],
        allowPartialPackingPolicy: true,
        shortageReason: 'Second carton held for repacking.',
      }),
      port,
    );
    assert.equal(partialAllowed.allowed, true);
    assert.equal(partialAllowed.isPartialPacking, true);
    assert.equal(partialAllowed.shortageQtyScaled, '24000');
  });

  it('enforces staging location eligibility, anti-double-counting subset conservation, and partial staging rules', async () => {
    const port = makeDurableTestPort();

    // Valid subset invariant vs inversions
    assert.equal(
      validatePickPackStageQuantities({
        pickedQtyScaled: '100',
        packedQtyScaled: '100',
        stagedQtyScaled: '80',
        handedOverQtyScaled: '40',
      }).valid,
      true,
    );
    assert.equal(
      validatePickPackStageQuantities({
        pickedQtyScaled: '100',
        packedQtyScaled: '80',
        stagedQtyScaled: '90',
        handedOverQtyScaled: '0',
      }).code,
      PackingDispatchErrorCode.DoubleCountViolation,
    );

    const ok = await evaluateStagingAssignment(makeStageReq(), port);
    assert.equal(ok.allowed, true);
    assert.equal(ok.nextWorkflowStatus, PackStagingWorkflowStatus.Staged);
    assert.equal(ok.doubleCountsPickedAndStaged, false);
    assert.equal(ok.modifiesStockLedger, false);
    assert.equal(ok.mutatesReservations, false);
    assert.equal(ok.executesDispatch, false);

    // Blocked staging location & wrong location type
    assert.equal(
      (await evaluateStagingAssignment(makeStageReq({ stagingLocation: makeStagingLocation({ status: WarehouseLocationStatus.Blocked }) }), port)).code,
      PackingDispatchErrorCode.StagingLocationIneligible,
    );
    assert.equal(
      (await evaluateStagingAssignment(makeStageReq({ stagingLocation: makeStagingLocation({ type: WarehouseLocationType.Storage }) }), port)).code,
      PackingDispatchErrorCode.StagingLocationIneligible,
    );

    // Stale staging snapshot
    assert.equal(
      (await evaluateStagingAssignment(makeStageReq({ snapshotFreshness: 'stale' }), port)).code,
      PackingDispatchErrorCode.StagingSourceStaleOrIncomplete,
    );

    // Wrong sales order grouping
    assert.equal(
      (await evaluateStagingAssignment(makeStageReq({ stagedPackages: [{ ...makeStageReq().stagedPackages[0], salesOrderId: SO_2 }, makeStageReq().stagedPackages[1]] }), port)).code,
      PackingDispatchErrorCode.ProductMismatch,
    );

    // Partial staging blocked unless policy explicitly enabled
    assert.equal(
      (await evaluateStagingAssignment(makeStageReq({ stagedPackages: [makeStageReq().stagedPackages[0]] }), port)).code,
      PackingDispatchErrorCode.PolicyGateBlocked,
    );
    const partialStage = await evaluateStagingAssignment(
      makeStageReq({ stagedPackages: [makeStageReq().stagedPackages[0]], allowPartialStagingPolicy: true }),
      port,
    );
    assert.equal(partialStage.allowed, true);
    assert.equal(partialStage.isPartialStaging, true);
    assert.deepEqual(partialStage.missingPackageIds, [PKG_2]);
  });

  it('keeps dispatch readiness strictly separate from dispatch authorization and blocks incomplete/unauthorized evidence', async () => {
    const port = makeDurableTestPort();

    const ready = await evaluateDispatchReadiness(makeReadinessReq(), port);
    assert.equal(ready.readinessStatus, 'ready_pending_authorization');
    assert.equal(ready.readyForAuthorizedReview, true);
    assert.equal(ready.isDispatchAuthorization, false);
    assert.equal(ready.executesDispatch, false);
    assert.equal(ready.marksDeliveryCompleted, false);
    assert.equal(ready.modifiesStockLedger, false);
    assert.equal(ready.mutatesReservations, false);
    assert.equal(ready.warehousePostingEnabled, false);

    // Incomplete P6 fulfilment, unauthorized destination, open exception, SoD violation
    const blocked = await evaluateDispatchReadiness(
      makeReadinessReq({
        fulfilment: {
          ...makeReadinessReq().fulfilment,
          fulfilmentAuthorizedByP6: false,
          destinationRefId: 'dest-unauthorized',
          reviewerActorId: WORKER.actorId,
          openExceptions: [{ exceptionRefId: 'exc-1', packageId: PKG_1, kind: 'damaged', reason: 'Leak detected', resolved: false }],
        },
      }),
      port,
    );
    assert.equal(blocked.readinessStatus, 'blocked');
    assert.equal(blocked.readyForAuthorizedReview, false);
    assert.ok(blocked.blockingCodes.includes(PackingDispatchErrorCode.DestinationUnauthorized));
    assert.ok(blocked.blockingCodes.includes(PackingDispatchErrorCode.IncompleteFulfilmentEvidence));
    assert.ok(blocked.blockingCodes.includes(PackingDispatchErrorCode.PackageExceptionOpen));
    assert.ok(blocked.blockingCodes.includes(PackingDispatchErrorCode.SodViolation));
  });

  it('gates controlled handover on P6-OD-01, rejects unauthorized/ambiguous/mismatched handovers, and enforces idempotency', async () => {
    const port = makeDurableTestPort();

    // Even fully valid accepted handover fails closed on P7.06 `P6-OD-01_stock_deduction_timing`
    const gated = await evaluateControlledHandover(makeHandoverReq(), port);
    assert.equal(gated.allowed, false);
    assert.equal(gated.code, PackingDispatchErrorCode.PolicyGateBlocked);
    assert.equal(gated.executesDispatch, false);
    assert.equal(gated.marksDeliveryCompleted, false);
    assert.equal(gated.modifiesStockLedger, false);
    assert.equal(gated.mutatesReservations, false);
    assert.equal(gated.liveDeliveryIntegrationVerified, false);
    assert.equal(gated.productionHandoverGuaranteed, false);

    // Unauthorized destination, SoD violation, rejection, ambiguous outcome
    assert.equal(
      (await evaluateControlledHandover(makeHandoverReq({ destinationRefId: 'dest-rogue' }), port)).code,
      PackingDispatchErrorCode.DestinationUnauthorized,
    );
    assert.equal(
      (await evaluateControlledHandover(makeHandoverReq({ principal: WORKER }), port)).code,
      PackingDispatchErrorCode.SodViolation,
    );
    assert.equal(
      (await evaluateControlledHandover(makeHandoverReq({ requestedOutcome: 'rejected', rejectionOrExceptionReason: 'Seal broken at loading bay.' }), port)).code,
      PackingDispatchErrorCode.HandoverRejected,
    );
    const ambiguous = await evaluateControlledHandover(
      makeHandoverReq({ requestedOutcome: 'ambiguous_pending_reconciliation' }),
      port,
    );
    assert.equal(ambiguous.code, PackingDispatchErrorCode.ReconciliationRequired);
    assert.equal(ambiguous.reconciliationRequired, true);

    // Ambiguous / replayed idempotency record
    const ambigIdem = await checkPackingDispatchIdempotency({
      tenantId: 'tenant-alpha',
      operationType: 'warehouse.handover.evaluate',
      idempotencyKey: 'idem-dup-ho-1',
      requestHashSha256: 'c'.repeat(64),
      port: makeAmbiguousPort('c'.repeat(64)),
    });
    assert.equal(ambigIdem.allowed, false);
    assert.equal(ambigIdem.reconciliationRequired, true);

    // Default UnavailableDurableIdempotencyAdapter fails closed on packing
    assert.equal(
      (await evaluatePackingCompletion(makePackReq())).code,
      PackingDispatchErrorCode.PersistenceUnavailable,
    );
  });

  it('enforces cross-tenant, cross-warehouse, RBAC, NO_AI, and forged bypass rejection', async () => {
    const port = makeDurableTestPort();

    assert.equal(
      (await evaluatePackingCompletion(makePackReq({ targetTenantId: 'tenant-beta' }), port)).code,
      PackingDispatchErrorCode.CrossTenantDenied,
    );
    assert.equal(
      (await evaluateStagingAssignment(makeStageReq({ warehouseId: WH_ANNEX }), port)).code,
      PackingDispatchErrorCode.WarehouseAccessDenied,
    );
    assert.equal(
      (await evaluatePackingCompletion(makePackReq({ principal: NO_PERM }), port)).code,
      PackingDispatchErrorCode.PermissionDenied,
    );
    assert.equal(
      (await evaluateControlledHandover(makeHandoverReq({ principal: AI_AGENT }), port)).code,
      PackingDispatchErrorCode.AiMutationForbidden,
    );
    const forged = { ...makeHandoverReq(), executeDispatch: true } as unknown as HandoverRequest;
    assert.equal(
      (await evaluateControlledHandover(forged, port)).code,
      PackingDispatchErrorCode.ForgedClientClaim,
    );

    const readiness = inspectPackingDispatchReadiness();
    assert.equal(readiness.nonClaims.readinessIsDispatchAuthorization, false);
    assert.equal(readiness.nonClaims.packageMetadataImpliesStock, false);
    assert.equal(readiness.nonClaims.doubleCountsPickedAndStaged, false);
    assert.equal(readiness.nonClaims.enablesWarehousePosting, false);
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
      'src/shared/warehousePackingDispatchContracts.ts',
      'server/warehouse/packingStagingDispatchGovernance.ts',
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
