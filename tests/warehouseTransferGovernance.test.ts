/**
 * P7.12 — Focused Adversarial & Contract Tests for Bin Transfers,
 * Inter-Warehouse Transfers, In-Transit Control, Partial Receipts & Recovery.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';

import {
  checkTransferIdempotency,
  evaluateBinTransfer,
  evaluateInterWarehouseTransfer,
  evaluateTransferCancellationOrRecovery,
  evaluateTransferPartialReceiptAndDiscrepancy,
  inspectTransferGovernanceReadiness,
  validateInTransitNoDoubleCount,
  validateTransferQuantityConservation,
} from '../server/warehouse/transferGovernance.ts';
import { BatchLifecycleStatus, asBatchId } from '../src/shared/batchInventory.ts';
import { asProductId } from '../src/shared/catalogue.ts';
import { asPackagingId, asUnitId } from '../src/shared/catalogueTaxonomy.ts';
import { AiAuthorityLevel, DomainId } from '../src/shared/constants.ts';
import { ActorKind, type AuthPrincipal, type TenantContext } from '../src/shared/security.ts';
import type { WarehouseAccessGrant } from '../src/shared/securityTenantIsolationContracts.ts';
import {
  TRANSFER_PERMISSIONS,
  asTransferDiscrepancyId,
  asTransferId,
  asTransferLineId,
  asTransferReceiptId,
} from '../src/shared/transferContracts.ts';
import { WAREHOUSE_PERMISSIONS, asWarehouseId } from '../src/shared/warehouse.ts';
import {
  WarehouseLocationStatus,
  WarehouseLocationStorageClass,
  WarehouseLocationType,
  asWarehouseLocationId,
  type WarehouseLocationRecord,
} from '../src/shared/warehouseLocationContracts.ts';
import type { IdempotencyPersistencePort } from '../src/shared/warehouseReliabilityContracts.ts';
import { HandlingUnitStatus, asHandlingUnitId } from '../src/shared/warehouseStockDimensions.ts';
import {
  TransferGovErrorCode,
  TransferGovernanceStatus,
  asBinTransferId,
  type BinTransferRequest,
  type InterWarehouseTransferRequest,
  type TransferCancellationOrRecoveryRequest,
  type TransferGovLineItem,
  type TransferPartialReceiptRequest,
} from '../src/shared/warehouseTransferGovernanceContracts.ts';
import { TransferWorkflowStatus } from '../src/shared/warehouseWorkflowContracts.ts';

const TENANT_A: TenantContext = Object.freeze({
  tenantId: 'tenant-alpha',
  isolationMode: 'strict_row_scoped',
  source: 'auth_token',
});

const WH_MAIN = asWarehouseId('wh-main');
const WH_EAST = asWarehouseId('wh-east');
const PROD_COLA = asProductId('prod-cola-330');
const UNIT_CAN = asUnitId('unit-can');
const PKG_CTN24 = asPackagingId('pkg-ctn-24');
const BATCH_A = asBatchId('batch-a');
const HU_1 = asHandlingUnitId('hu-pal-1');
const HU_2 = asHandlingUnitId('hu-pal-2');
const BIN_XFER_1 = asBinTransferId('bx-1001');
const XFER_1 = asTransferId('xfer-1001');
const LINE_1 = asTransferLineId('xfer-line-1');
const LINE_2 = asTransferLineId('xfer-line-2');
const RCPT_1 = asTransferReceiptId('xfer-rcpt-1');
const DISC_1 = asTransferDiscrepancyId('xfer-disc-1');

const GRANT_BOTH: WarehouseAccessGrant = Object.freeze({
  status: 'explicit_allowlist',
  tenantId: 'tenant-alpha',
  source: 'server_verified_allowlist',
  allowedWarehouseIds: Object.freeze([WH_MAIN, WH_EAST]),
  isPersisted: false,
  grantsWarehouseAccessByDefault: false,
});

const GRANT_MAIN_ONLY: WarehouseAccessGrant = Object.freeze({
  status: 'explicit_allowlist',
  tenantId: 'tenant-alpha',
  source: 'server_verified_allowlist',
  allowedWarehouseIds: Object.freeze([WH_MAIN]),
  isPersisted: false,
  grantsWarehouseAccessByDefault: false,
});

const INITIATOR: AuthPrincipal = Object.freeze({
  actorId: 'user-init-1',
  actorKind: ActorKind.HumanUser,
  tenantId: 'tenant-alpha',
  roleIds: Object.freeze(['operator']),
  permissions: Object.freeze([
    WAREHOUSE_PERMISSIONS.UPDATE,
    TRANSFER_PERMISSIONS.SUBMIT,
    TRANSFER_PERMISSIONS.CANCEL,
  ]),
});

const SUPERVISOR: AuthPrincipal = Object.freeze({
  actorId: 'user-sup-2',
  actorKind: ActorKind.HumanUser,
  tenantId: 'tenant-alpha',
  roleIds: Object.freeze(['supervisor']),
  permissions: Object.freeze([
    WAREHOUSE_PERMISSIONS.UPDATE,
    TRANSFER_PERMISSIONS.SUBMIT,
    TRANSFER_PERMISSIONS.APPROVE,
    TRANSFER_PERMISSIONS.DISPATCH,
    TRANSFER_PERMISSIONS.HANDOVER,
    TRANSFER_PERMISSIONS.RECEIVE,
    TRANSFER_PERMISSIONS.CANCEL,
  ]),
});

const AI_AGENT: AuthPrincipal = Object.freeze({
  actorId: 'ai-agent-1',
  actorKind: ActorKind.AiAgent,
  tenantId: 'tenant-alpha',
  roleIds: Object.freeze(['assistant']),
  permissions: Object.freeze([
    WAREHOUSE_PERMISSIONS.UPDATE,
    TRANSFER_PERMISSIONS.SUBMIT,
    TRANSFER_PERMISSIONS.APPROVE,
    TRANSFER_PERMISSIONS.DISPATCH,
    TRANSFER_PERMISSIONS.RECEIVE,
  ]),
});

function makeDurablePort(): IdempotencyPersistencePort {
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

function makeLoc(overrides: {
  id: string;
  code: string;
  warehouseId?: typeof WH_MAIN;
  tenantId?: string;
  type?: WarehouseLocationType;
  status?: WarehouseLocationStatus;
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
      name: `Loc ${overrides.code}`,
      type: overrides.type ?? WarehouseLocationType.Storage,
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

function makeLine(overrides: Partial<TransferGovLineItem> = {}): TransferGovLineItem {
  return {
    lineId: LINE_1,
    productId: PROD_COLA,
    baseUnitId: UNIT_CAN,
    packagingId: PKG_CTN24,
    batchId: BATCH_A,
    batchLifecycleStatus: BatchLifecycleStatus.Active,
    expiryDate: '2027-06-01',
    handlingUnitId: HU_1,
    handlingUnitStatus: HandlingUnitStatus.Active,
    quantities: {
      expectedQtyScaled: '100000',
      dispatchedQtyScaled: '100000',
      receivedGoodQtyScaled: '0',
      receivedDamagedQtyScaled: '0',
      discrepantQtyScaled: '0',
      inTransitQtyScaled: '100000',
    },
    ...overrides,
  };
}

function makeBinReq(overrides: Partial<BinTransferRequest> = {}): BinTransferRequest {
  return {
    binTransferId: BIN_XFER_1,
    action: 'authorize',
    currentStatus: TransferGovernanceStatus.Draft,
    currentVersion: 1,
    expectedVersion: 1,
    idempotencyKey: 'idem-bin-1',
    operationId: 'op-bin-1',
    occurredAtUtc: '2026-12-27T05:30:00Z',
    tenantContext: TENANT_A,
    principal: SUPERVISOR,
    warehouseAccessGrant: GRANT_MAIN_ONLY,
    targetTenantId: 'tenant-alpha',
    warehouseId: WH_MAIN,
    sourceLocation: makeLoc({ id: 'loc-s1', code: 'S-01', type: WarehouseLocationType.Storage }),
    destinationLocation: makeLoc({ id: 'loc-p1', code: 'P-01', type: WarehouseLocationType.Picking }),
    lines: [makeLine()],
    discrepancies: [],
    initiatorActorId: INITIATOR.actorId,
    approvalRefId: 'appr-bin-1',
    reason: null,
    requireSod: true,
    ...overrides,
  };
}

function makeInterWhReq(overrides: Partial<InterWarehouseTransferRequest> = {}): InterWarehouseTransferRequest {
  return {
    transferId: XFER_1,
    commandKind: 'submit',
    currentWorkflowStatus: TransferWorkflowStatus.Draft,
    currentVersion: 1,
    expectedVersion: 1,
    idempotencyKey: 'idem-wh-1',
    operationId: 'op-wh-1',
    occurredAtUtc: '2026-12-27T05:30:00Z',
    tenantContext: TENANT_A,
    principal: SUPERVISOR,
    warehouseAccessGrant: GRANT_BOTH,
    targetTenantId: 'tenant-alpha',
    sourceWarehouseId: WH_MAIN,
    destinationWarehouseId: WH_EAST,
    sourceLocation: makeLoc({ id: 'loc-m1', code: 'M-01', warehouseId: WH_MAIN }),
    destinationLocation: makeLoc({ id: 'loc-e1', code: 'E-01', warehouseId: WH_EAST }),
    lines: [makeLine()],
    discrepancies: [],
    inTransitProjection: {
      totalSystemOnHandQtyScaled: '300000',
      sourceAvailableQtyScaled: '120000',
      destinationAvailableQtyScaled: '80000',
      atpQtyScaled: '200000',
      inTransitQtyScaled: '100000',
      inTransitIncludedInSourceAvailable: false,
      inTransitIncludedInDestinationAvailable: false,
      inTransitIncludedInAtp: false,
    },
    evidenceKeys: ['transfer_plan_ref'],
    initiatorActorId: INITIATOR.actorId,
    approvalRefId: 'appr-xfer-1',
    reason: 'Replenish East depot',
    ...overrides,
  };
}

function makeReceiptReq(overrides: Partial<TransferPartialReceiptRequest> = {}): TransferPartialReceiptRequest {
  return {
    transferId: XFER_1,
    receiptId: RCPT_1,
    currentGovStatus: TransferGovernanceStatus.DispatchedInTransit,
    idempotencyKey: 'idem-rcpt-1',
    operationId: 'op-rcpt-1',
    occurredAtUtc: '2026-12-27T05:40:00Z',
    tenantContext: TENANT_A,
    principal: SUPERVISOR,
    warehouseAccessGrant: GRANT_BOTH,
    targetTenantId: 'tenant-alpha',
    sourceWarehouseId: WH_MAIN,
    destinationWarehouseId: WH_EAST,
    destinationLocation: makeLoc({ id: 'loc-e1', code: 'E-01', warehouseId: WH_EAST }),
    lines: [
      makeLine({
        quantities: {
          expectedQtyScaled: '100000',
          dispatchedQtyScaled: '100000',
          receivedGoodQtyScaled: '60000',
          receivedDamagedQtyScaled: '0',
          discrepantQtyScaled: '0',
          inTransitQtyScaled: '40000',
        },
      }),
    ],
    discrepancies: [],
    initiatorActorId: INITIATOR.actorId,
    approvalRefId: 'appr-rcpt-1',
    requireSod: true,
    ...overrides,
  };
}

function makeCancelReq(
  overrides: Partial<TransferCancellationOrRecoveryRequest> = {},
): TransferCancellationOrRecoveryRequest {
  return {
    transferId: XFER_1,
    kind: 'cancel',
    currentGovStatus: TransferGovernanceStatus.Draft,
    idempotencyKey: 'idem-cancel-1',
    operationId: 'op-cancel-1',
    occurredAtUtc: '2026-12-27T05:50:00Z',
    tenantContext: TENANT_A,
    principal: SUPERVISOR,
    warehouseAccessGrant: GRANT_BOTH,
    targetTenantId: 'tenant-alpha',
    sourceWarehouseId: WH_MAIN,
    destinationWarehouseId: WH_EAST,
    reason: 'Order demand withdrawn prior to dispatch.',
    initiatorActorId: INITIATOR.actorId,
    approvalRefId: 'appr-cancel-1',
    priorAttemptAmbiguous: false,
    ...overrides,
  };
}

describe('P7.12 — Bin Transfers, Inter-Warehouse Transfers & In-Transit Control', () => {
  it('enforces exact BigInt quantity conservation and rejects in-transit double-counting against source/dest/ATP', () => {
    assert.equal(
      validateTransferQuantityConservation({
        expectedQtyScaled: '100000',
        dispatchedQtyScaled: '80000',
        receivedGoodQtyScaled: '50000',
        receivedDamagedQtyScaled: '5000',
        discrepantQtyScaled: '5000',
        inTransitQtyScaled: '20000',
      }).valid,
      true,
    );

    assert.equal(
      validateTransferQuantityConservation({
        expectedQtyScaled: '100000',
        dispatchedQtyScaled: '100001',
        receivedGoodQtyScaled: '0',
        receivedDamagedQtyScaled: '0',
        discrepantQtyScaled: '0',
        inTransitQtyScaled: '100001',
      }).code,
      TransferGovErrorCode.QuantityConservationViolation,
    );

    assert.equal(
      validateTransferQuantityConservation({
        expectedQtyScaled: '100000',
        dispatchedQtyScaled: '100000',
        receivedGoodQtyScaled: '60000',
        receivedDamagedQtyScaled: '0',
        discrepantQtyScaled: '0',
        inTransitQtyScaled: '30000',
      }).code,
      TransferGovErrorCode.QuantityConservationViolation,
    );

    assert.equal(
      validateTransferQuantityConservation({
        expectedQtyScaled: '100.5',
        dispatchedQtyScaled: '100',
        receivedGoodQtyScaled: '0',
        receivedDamagedQtyScaled: '0',
        discrepantQtyScaled: '0',
        inTransitQtyScaled: '100',
      }).code,
      TransferGovErrorCode.MalformedInput,
    );

    assert.equal(
      validateInTransitNoDoubleCount({
        totalSystemOnHandQtyScaled: '300000',
        sourceAvailableQtyScaled: '120000',
        destinationAvailableQtyScaled: '80000',
        atpQtyScaled: '200000',
        inTransitQtyScaled: '100000',
        inTransitIncludedInSourceAvailable: false,
        inTransitIncludedInDestinationAvailable: false,
        inTransitIncludedInAtp: false,
      }).valid,
      true,
    );

    assert.equal(
      validateInTransitNoDoubleCount({
        totalSystemOnHandQtyScaled: '300000',
        sourceAvailableQtyScaled: '120000',
        destinationAvailableQtyScaled: '80000',
        atpQtyScaled: '200000',
        inTransitQtyScaled: '100000',
        inTransitIncludedInSourceAvailable: false,
        inTransitIncludedInDestinationAvailable: false,
        inTransitIncludedInAtp: true,
      }).code,
      TransferGovErrorCode.InTransitDoubleCount,
    );

    assert.equal(
      validateInTransitNoDoubleCount({
        totalSystemOnHandQtyScaled: '300000',
        sourceAvailableQtyScaled: '150000',
        destinationAvailableQtyScaled: '100000',
        atpQtyScaled: '250000',
        inTransitQtyScaled: '100000',
        inTransitIncludedInSourceAvailable: false,
        inTransitIncludedInDestinationAvailable: false,
        inTransitIncludedInAtp: false,
      }).code,
      TransferGovErrorCode.InTransitDoubleCount,
    );
  });

  it('governs internal bin transfers and blocks ineligible locations, same-bin, damaged HU, blocked batch, duplicates, and post-dispatch cancel', async () => {
    const port = makeDurablePort();

    const ok = await evaluateBinTransfer(makeBinReq(), port);
    assert.equal(ok.allowed, true);
    assert.equal(ok.nextStatus, TransferGovernanceStatus.Authorized);
    assert.equal(ok.nextVersion, 2);
    assert.equal(ok.silentlyAdjustsInventory, false);
    assert.equal(ok.modifiesStockLedger, false);
    assert.equal(ok.mutatesReservations, false);
    assert.equal(ok.warehousePostingEnabled, false);

    // Same location rejected
    assert.equal(
      (await evaluateBinTransfer(makeBinReq({ destinationLocation: makeLoc({ id: 'loc-s1', code: 'S-01' }) }), port)).code,
      TransferGovErrorCode.SameLocationRejected,
    );

    // Blocked, inactive, quarantine destinations rejected
    assert.equal(
      (await evaluateBinTransfer(makeBinReq({ destinationLocation: makeLoc({ id: 'loc-b', code: 'B-1', status: WarehouseLocationStatus.Blocked }) }), port)).code,
      TransferGovErrorCode.LocationIneligible,
    );
    assert.equal(
      (await evaluateBinTransfer(makeBinReq({ destinationLocation: makeLoc({ id: 'loc-i', code: 'I-1', status: WarehouseLocationStatus.Inactive }) }), port)).code,
      TransferGovErrorCode.LocationIneligible,
    );
    assert.equal(
      (await evaluateBinTransfer(makeBinReq({ destinationLocation: makeLoc({ id: 'loc-q', code: 'Q-1', type: WarehouseLocationType.Quarantine }) }), port)).code,
      TransferGovErrorCode.LocationIneligible,
    );

    // Damaged HU & blocked batch & duplicate HU
    assert.equal(
      (await evaluateBinTransfer(makeBinReq({ lines: [makeLine({ handlingUnitStatus: HandlingUnitStatus.Damaged })] }), port)).code,
      TransferGovErrorCode.HandlingUnitIneligible,
    );
    assert.equal(
      (await evaluateBinTransfer(makeBinReq({ lines: [makeLine({ batchLifecycleStatus: BatchLifecycleStatus.Blocked })] }), port)).code,
      TransferGovErrorCode.BatchOrExpiryInvalid,
    );
    assert.equal(
      (await evaluateBinTransfer(makeBinReq({ lines: [makeLine({ lineId: LINE_1, handlingUnitId: HU_1 }), makeLine({ lineId: LINE_2, handlingUnitId: HU_1 })] }), port)).code,
      TransferGovErrorCode.DuplicateLineOrRef,
    );

    // Cancel after dispatch blocked; reconciliation marks retryAllowed: false
    assert.equal(
      (await evaluateBinTransfer(makeBinReq({ action: 'cancel', currentStatus: TransferGovernanceStatus.DispatchedInTransit, reason: 'Try cancel' }), port)).code,
      TransferGovErrorCode.CancelBlockedAfterDispatch,
    );
    const rec = await evaluateBinTransfer(
      makeBinReq({ action: 'mark_reconciliation_required', currentStatus: TransferGovernanceStatus.DispatchedInTransit }),
      port,
    );
    assert.equal(rec.allowed, false);
    assert.equal(rec.code, TransferGovErrorCode.ReconciliationRequired);
    assert.equal(rec.reconciliationRequired, true);
    assert.equal(rec.retryAllowed, false);
  });

  it('enforces dual-warehouse authorization and preserves WAREHOUSE_POSTING_DISABLED on inter-warehouse transfers', async () => {
    const port = makeDurablePort();

    const submitOk = await evaluateInterWarehouseTransfer(makeInterWhReq(), port);
    assert.equal(submitOk.allowed, true);
    assert.equal(submitOk.nextWorkflowStatus, TransferWorkflowStatus.Submitted);
    assert.equal(submitOk.doubleCountsInTransitStock, false);
    assert.equal(submitOk.modifiesStockLedger, false);
    assert.equal(submitOk.mutatesReservations, false);
    assert.equal(submitOk.warehousePostingEnabled, false);

    // Single-warehouse grant denied
    assert.equal(
      (await evaluateInterWarehouseTransfer(makeInterWhReq({ warehouseAccessGrant: GRANT_MAIN_ONLY }), port)).code,
      TransferGovErrorCode.WarehouseAccessDenied,
    );

    // Same source and destination warehouse rejected
    assert.equal(
      (await evaluateInterWarehouseTransfer(makeInterWhReq({ destinationWarehouseId: WH_MAIN }), port)).code,
      TransferGovErrorCode.DualWarehouseScopeInvalid,
    );

    // Dispatch fails closed on WAREHOUSE_POSTING_DISABLED
    const dispatchGated = await evaluateInterWarehouseTransfer(
      makeInterWhReq({
        commandKind: 'dispatch',
        currentWorkflowStatus: TransferWorkflowStatus.Approved,
        evidenceKeys: ['dispatch_manifest_ref', 'seal_ref'],
      }),
      port,
    );
    assert.equal(dispatchGated.allowed, false);
    assert.equal(dispatchGated.code, TransferGovErrorCode.PostingDisabled);

    // In-transit ATP double count rejected
    assert.equal(
      (
        await evaluateInterWarehouseTransfer(
          makeInterWhReq({
            inTransitProjection: {
              ...makeInterWhReq().inTransitProjection,
              atpQtyScaled: '250000',
            },
          }),
          port,
        )
      ).code,
      TransferGovErrorCode.InTransitDoubleCount,
    );
  });

  it('handles partial receipts and discrepancies without silently adjusting inventory', async () => {
    const port = makeDurablePort();

    const partialOk = await evaluateTransferPartialReceiptAndDiscrepancy(makeReceiptReq(), port);
    assert.equal(partialOk.allowed, true);
    assert.equal(partialOk.nextGovStatus, TransferGovernanceStatus.PartiallyReceived);
    assert.equal(partialOk.totalRemainingInTransitQtyScaled, '40000');
    assert.equal(partialOk.silentlyAdjustsInventory, false);
    assert.equal(partialOk.modifiesStockLedger, false);

    // Damaged/discrepant quantity without discrepancy evidence fails closed
    assert.equal(
      (
        await evaluateTransferPartialReceiptAndDiscrepancy(
          makeReceiptReq({
            lines: [
              makeLine({
                handlingUnitId: HU_2,
                quantities: {
                  expectedQtyScaled: '100000',
                  dispatchedQtyScaled: '100000',
                  receivedGoodQtyScaled: '90000',
                  receivedDamagedQtyScaled: '10000',
                  discrepantQtyScaled: '0',
                  inTransitQtyScaled: '0',
                },
              }),
            ],
          }),
          port,
        )
      ).code,
      TransferGovErrorCode.DiscrepancyEvidenceRequired,
    );

    // With discrepancy evidence -> Discrepancy status, zero silent stock adjustment
    const discOk = await evaluateTransferPartialReceiptAndDiscrepancy(
      makeReceiptReq({
        lines: [
          makeLine({
            handlingUnitId: HU_2,
            quantities: {
              expectedQtyScaled: '100000',
              dispatchedQtyScaled: '100000',
              receivedGoodQtyScaled: '90000',
              receivedDamagedQtyScaled: '10000',
              discrepantQtyScaled: '0',
              inTransitQtyScaled: '0',
            },
          }),
        ],
        discrepancies: [
          {
            discrepancyId: DISC_1,
            lineId: LINE_1,
            kind: 'damaged',
            quantityScaled: '10000',
            reason: '10 cans crushed during transit.',
            reportedByActorId: SUPERVISOR.actorId,
            resolved: false,
          },
        ],
      }),
      port,
    );
    assert.equal(discOk.allowed, true);
    assert.equal(discOk.nextGovStatus, TransferGovernanceStatus.Discrepancy);
    assert.equal(discOk.hasOpenDiscrepancies, true);
    assert.equal(discOk.silentlyAdjustsInventory, false);
  });

  it('enforces cancellation rules, ambiguous-commit recovery, NO_AI, cross-tenant, forged overrides, and durable idempotency', async () => {
    const port = makeDurablePort();

    const cancelOk = await evaluateTransferCancellationOrRecovery(makeCancelReq(), port);
    assert.equal(cancelOk.allowed, true);
    assert.equal(cancelOk.nextGovStatus, TransferGovernanceStatus.Cancelled);
    assert.equal(cancelOk.blindRetryPermitted, false);

    // Post-dispatch cancel blocked
    assert.equal(
      (await evaluateTransferCancellationOrRecovery(makeCancelReq({ currentGovStatus: TransferGovernanceStatus.DispatchedInTransit }), port)).code,
      TransferGovErrorCode.CancelBlockedAfterDispatch,
    );

    // Prior ambiguous attempt forbids cancel/blind retry
    const ambigCancel = await evaluateTransferCancellationOrRecovery(
      makeCancelReq({ priorAttemptAmbiguous: true }),
      port,
    );
    assert.equal(ambigCancel.allowed, false);
    assert.equal(ambigCancel.code, TransferGovErrorCode.ReconciliationRequired);
    assert.equal(ambigCancel.reconciliationRequired, true);
    assert.equal(ambigCancel.blindRetryPermitted, false);

    // Reconcile ambiguous enforces SoD and never permits blind retry
    assert.equal(
      (await evaluateTransferCancellationOrRecovery(makeCancelReq({ kind: 'reconcile_ambiguous', initiatorActorId: SUPERVISOR.actorId }), port)).code,
      TransferGovErrorCode.SodViolation,
    );
    const recAmbig = await evaluateTransferCancellationOrRecovery(
      makeCancelReq({ kind: 'reconcile_ambiguous' }),
      port,
    );
    assert.equal(recAmbig.reconciliationRequired, true);
    assert.equal(recAmbig.blindRetryPermitted, false);

    // NO_AI, cross-tenant, forged bypass, default unavailable idempotency
    assert.equal(
      (await evaluateBinTransfer(makeBinReq({ principal: AI_AGENT }), port)).code,
      TransferGovErrorCode.AiMutationForbidden,
    );
    assert.equal(
      (await evaluateBinTransfer(makeBinReq({ targetTenantId: 'tenant-beta' }), port)).code,
      TransferGovErrorCode.CrossTenantDenied,
    );
    const forged = { ...makeBinReq(), enableWarehousePosting: true } as unknown as BinTransferRequest;
    assert.equal(
      (await evaluateBinTransfer(forged, port)).code,
      TransferGovErrorCode.ForgedClientClaim,
    );
    assert.equal(
      (await evaluateBinTransfer(makeBinReq())).code,
      TransferGovErrorCode.PersistenceUnavailable,
    );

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
            operationType: 'warehouse.bin_transfer',
            idempotencyKey: 'idem-ambig-x',
            requestHashSha256: 'd'.repeat(64),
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
    const ambigCheck = await checkTransferIdempotency({
      tenantId: 'tenant-alpha',
      operationType: 'warehouse.bin_transfer',
      idempotencyKey: 'idem-ambig-x',
      requestHashSha256: 'd'.repeat(64),
      port: ambigPort,
    });
    assert.equal(ambigCheck.allowed, false);
    assert.equal(ambigCheck.reconciliationRequired, true);

    const readiness = inspectTransferGovernanceReadiness();
    assert.equal(readiness.nonClaims.enablesWarehousePosting, false);
    assert.equal(readiness.nonClaims.doubleCountsInTransitStock, false);
    assert.equal(readiness.nonClaims.blindlyRetriesUncertainOperations, false);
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
      'src/shared/warehouseTransferGovernanceContracts.ts',
      'server/warehouse/transferGovernance.ts',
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
