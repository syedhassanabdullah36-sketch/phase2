/**
 * P7.06 — Focused Adversarial & Contract Tests for Warehouse Operational
 * Workflow Contracts, Validators, Cross-Domain Invariants & State Machines.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';

import { AiAuthorityLevel, DomainId } from '../src/shared/constants.ts';
import { INVENTORY_PERMISSIONS } from '../src/shared/inventory.ts';
import { ActorKind, type AuthPrincipal, type TenantContext } from '../src/shared/security.ts';
import type { WarehouseAccessGrant } from '../src/shared/securityTenantIsolationContracts.ts';
import { TRANSFER_PERMISSIONS } from '../src/shared/transferContracts.ts';
import { WAREHOUSE_PERMISSIONS, asWarehouseId } from '../src/shared/warehouse.ts';
import { WAREHOUSE_AUTHORITY_MAP } from '../src/shared/warehouseReliabilityContracts.ts';
import {
  CountInspectionWorkflowStatus,
  PACK_STAGING_TERMINALS,
  PICK_WORKFLOW_TERMINALS,
  PUTAWAY_WORKFLOW_TERMINALS,
  PackStagingWorkflowStatus,
  PickWorkflowStatus,
  PutawayWorkflowStatus,
  RECEIVING_WORKFLOW_TERMINALS,
  ReceivingWorkflowStatus,
  TRANSFER_WORKFLOW_TERMINALS,
  TransferWorkflowStatus,
  UNRESOLVED_WORKFLOW_POLICY_GATES,
  WAREHOUSE_TASK_TERMINALS,
  WAREHOUSE_WORKFLOW_CONTRACT_VERSION,
  WAREHOUSE_WORKFLOW_NON_CLAIMS,
  WarehouseTaskKind,
  WarehouseTaskStatus,
  WarehouseWorkflowErrorCode,
  asCountWorkflowId,
  asPackStagingWorkflowId,
  asPickWorkflowId,
  asPutawayWorkflowId,
  asWarehouseTaskId,
  type WarehouseWorkflowCommandEnvelope,
} from '../src/shared/warehouseWorkflowContracts.ts';
import {
  evaluateWarehouseWorkflowTransition,
  validateWarehouseCommandEnvelope,
  validateWarehouseQuantitySubsetInvariant,
  validateWarehouseWorkflowRecord,
} from '../src/shared/warehouseWorkflowValidators.ts';

const TENANT_A: TenantContext = Object.freeze({
  tenantId: 'tenant-alpha',
  isolationMode: 'strict_row_scoped',
  source: 'auth_token',
});

const WH_SRC = asWarehouseId('wh-src');
const WH_DST = asWarehouseId('wh-dst');
const WH_OTHER = asWarehouseId('wh-other');

const GRANT_BOTH: WarehouseAccessGrant = Object.freeze({
  status: 'explicit_allowlist',
  tenantId: 'tenant-alpha',
  source: 'server_verified_allowlist',
  allowedWarehouseIds: Object.freeze([WH_SRC, WH_DST]),
  isPersisted: false,
  grantsWarehouseAccessByDefault: false,
});

const GRANT_SRC_ONLY: WarehouseAccessGrant = Object.freeze({
  status: 'explicit_allowlist',
  tenantId: 'tenant-alpha',
  source: 'server_verified_allowlist',
  allowedWarehouseIds: Object.freeze([WH_SRC]),
  isPersisted: false,
  grantsWarehouseAccessByDefault: false,
});

const OPS_USER: AuthPrincipal = Object.freeze({
  actorId: 'user-ops-1',
  actorKind: ActorKind.HumanUser,
  tenantId: 'tenant-alpha',
  roleIds: Object.freeze(['warehouse_manager']),
  permissions: Object.freeze([
    WAREHOUSE_PERMISSIONS.READ,
    WAREHOUSE_PERMISSIONS.UPDATE,
    INVENTORY_PERMISSIONS.WRITE,
    TRANSFER_PERMISSIONS.SUBMIT,
    TRANSFER_PERMISSIONS.APPROVE,
    TRANSFER_PERMISSIONS.DISPATCH,
    TRANSFER_PERMISSIONS.HANDOVER,
    TRANSFER_PERMISSIONS.RECEIVE,
    TRANSFER_PERMISSIONS.CANCEL,
  ]),
});

const AI_ACTOR: AuthPrincipal = Object.freeze({
  actorId: 'ai-agent-1',
  actorKind: ActorKind.AiAgent,
  tenantId: 'tenant-alpha',
  roleIds: Object.freeze(['assistant']),
  permissions: OPS_USER.permissions,
});

function makeBaseRef() {
  return {
    contractVersion: WAREHOUSE_WORKFLOW_CONTRACT_VERSION,
    domainId: DomainId.CoreDistribution,
    aiAuthorityLevel: AiAuthorityLevel.None,
    changesStockQuantities: false as const,
    mutatesReservations: false as const,
    modifiesSalesDemand: false as const,
    isInventoryLedger: false as const,
    isReservationAuthority: false as const,
    isPersisted: false as const,
    enablesWarehousePosting: false as const,
    soleStockAuthority: WAREHOUSE_AUTHORITY_MAP.soleStockAuthority,
    soleReservationAuthority: WAREHOUSE_AUTHORITY_MAP.soleReservationAuthority,
    soleSalesDemandAuthority: WAREHOUSE_AUTHORITY_MAP.soleSalesDemandAuthority,
    tenantId: 'tenant-alpha',
    warehouseId: WH_SRC,
    version: 1,
    createdAtUtc: '2026-12-26T09:00:00Z',
    updatedAtUtc: '2026-12-26T09:05:00Z',
  };
}

function makeCommand(
  evidenceKeys: readonly string[],
  overrides: Partial<WarehouseWorkflowCommandEnvelope> & {
    readonly approvalRefId?: string | null;
    readonly initiatorActorId?: string | null;
    readonly reason?: string | null;
  } = {},
): WarehouseWorkflowCommandEnvelope {
  return {
    contractVersion: WAREHOUSE_WORKFLOW_CONTRACT_VERSION,
    operationId: 'op-1',
    idempotencyKey: 'idem-1',
    requestHashSha256: 'a'.repeat(64),
    expectedVersion: overrides.expectedVersion ?? 1,
    occurredAtUtc: overrides.occurredAtUtc ?? '2026-12-26T09:10:00Z',
    evidence: overrides.evidence ?? {
      evidenceKeys,
      reason: overrides.reason ?? null,
      approvalRefId: overrides.approvalRefId ?? null,
      initiatorActorId: overrides.initiatorActorId ?? null,
    },
  };
}

describe('P7.06 — Warehouse Contracts, Validators, Invariants & State Machines', () => {
  describe('Non-claims, IDs & all 7 minimal workflow reference contracts', () => {
    it('preserves sole authorities, non-claims, and all 6 terminal sets', () => {
      assert.equal(WAREHOUSE_WORKFLOW_NON_CLAIMS.changesStockQuantities, false);
      assert.equal(WAREHOUSE_WORKFLOW_NON_CLAIMS.mutatesReservations, false);
      assert.equal(WAREHOUSE_WORKFLOW_NON_CLAIMS.modifiesSalesDemand, false);
      assert.equal(WAREHOUSE_WORKFLOW_NON_CLAIMS.enablesWarehousePosting, false);
      assert.equal(Object.isFrozen(UNRESOLVED_WORKFLOW_POLICY_GATES), true);
      assert.equal(WAREHOUSE_TASK_TERMINALS.has(WarehouseTaskStatus.Completed), true);
      assert.equal(RECEIVING_WORKFLOW_TERMINALS.has(ReceivingWorkflowStatus.AcceptedPendingPosting), true);
      assert.equal(PUTAWAY_WORKFLOW_TERMINALS.has(PutawayWorkflowStatus.Completed), true);
      assert.equal(PICK_WORKFLOW_TERMINALS.has(PickWorkflowStatus.PickedVerified), true);
      assert.equal(PACK_STAGING_TERMINALS.has(PackStagingWorkflowStatus.ReadyForHandover), true);
      assert.equal(TRANSFER_WORKFLOW_TERMINALS.has(TransferWorkflowStatus.ClosedReconciled), true);
      assert.equal(asWarehouseTaskId('t1'), 't1');
      assert.equal(asPutawayWorkflowId('pw1'), 'pw1');
      assert.equal(asPickWorkflowId('pk1'), 'pk1');
      assert.equal(asPackStagingWorkflowId('ps1'), 'ps1');
      assert.equal(asCountWorkflowId('c1'), 'c1');
    });

    it('validates all 7 workflow reference kinds and returns deeply frozen records', () => {
      const records = [
        {
          ...makeBaseRef(),
          kind: 'warehouse_task',
          taskId: 'task-1',
          taskKind: WarehouseTaskKind.Pick,
          status: WarehouseTaskStatus.Open,
          assigneeActorId: null,
          locationId: 'loc-a1',
          relatedSalesOrderId: 'so-1',
          relatedReceivingSessionId: null,
          relatedTransferId: null,
        },
        {
          ...makeBaseRef(),
          kind: 'receiving',
          receivingSessionId: 'grn-1',
          status: ReceivingWorkflowStatus.Draft,
          receivingLocationId: 'loc-rcv',
          productId: 'prod-1',
          batchId: 'batch-1',
        },
        {
          ...makeBaseRef(),
          kind: 'putaway',
          putawayId: 'pw-1',
          status: PutawayWorkflowStatus.Pending,
          receivingSessionId: 'grn-1',
          sourceLocationId: 'loc-rcv',
          targetLocationId: 'loc-a1',
          handlingUnitId: 'hu-1',
        },
        {
          ...makeBaseRef(),
          kind: 'picking',
          pickId: 'pk-1',
          status: PickWorkflowStatus.Planned,
          salesOrderId: 'so-1',
          reservationId: 'res-1',
          productId: 'prod-1',
          batchId: 'batch-1',
          locationId: 'loc-a1',
        },
        {
          ...makeBaseRef(),
          kind: 'packing_staging',
          packStagingId: 'ps-1',
          status: PackStagingWorkflowStatus.Open,
          pickId: 'pk-1',
          salesOrderId: 'so-1',
          reservationId: 'res-1',
          stagingLocationId: 'loc-stage',
          handlingUnitId: null,
        },
        {
          ...makeBaseRef(),
          kind: 'transfer',
          transferId: 'trf-1',
          status: TransferWorkflowStatus.Draft,
          sourceWarehouseId: WH_SRC,
          destinationWarehouseId: WH_DST,
        },
        {
          ...makeBaseRef(),
          kind: 'count_inspection',
          countId: 'cnt-1',
          status: CountInspectionWorkflowStatus.Open,
          locationId: 'loc-a1',
          productId: 'prod-1',
          batchId: null,
          blindCount: true,
        },
      ];
      for (const rec of records) {
        const res = validateWarehouseWorkflowRecord(rec, { tenantId: 'tenant-alpha', warehouseId: WH_SRC });
        assert.equal(res.valid, true, `Expected ${rec.kind} to be valid`);
        assert.equal(Object.isFrozen(res.value), true);
      }
    });

    it('rejects cross-tenant/cross-warehouse scope, same source/dest transfer, forged non-claims, and bad enums', () => {
      const crossTenant = validateWarehouseWorkflowRecord(
        { ...makeBaseRef(), kind: 'receiving', receivingSessionId: 'grn-1', status: 'draft', receivingLocationId: null, productId: null, batchId: null },
        { tenantId: 'tenant-beta' },
      );
      assert.equal(crossTenant.valid, false);
      assert.equal(crossTenant.code, WarehouseWorkflowErrorCode.CrossTenantMismatch);

      const crossWh = validateWarehouseWorkflowRecord(
        { ...makeBaseRef(), kind: 'receiving', receivingSessionId: 'grn-1', status: 'draft', receivingLocationId: null, productId: null, batchId: null },
        { warehouseId: WH_OTHER },
      );
      assert.equal(crossWh.valid, false);
      assert.equal(crossWh.code, WarehouseWorkflowErrorCode.WarehouseMismatch);

      const selfTransfer = validateWarehouseWorkflowRecord({
        ...makeBaseRef(),
        kind: 'transfer',
        transferId: 'trf-1',
        status: TransferWorkflowStatus.Draft,
        sourceWarehouseId: WH_SRC,
        destinationWarehouseId: WH_SRC,
      });
      assert.equal(selfTransfer.valid, false);
      assert.equal(selfTransfer.code, WarehouseWorkflowErrorCode.WarehouseMismatch);

      const forgedStock = validateWarehouseWorkflowRecord({
        ...makeBaseRef(),
        changesStockQuantities: true,
        kind: 'receiving',
        receivingSessionId: 'grn-1',
        status: 'draft',
        receivingLocationId: null,
        productId: null,
        batchId: null,
      });
      assert.equal(forgedStock.valid, false);
      assert.equal(forgedStock.code, WarehouseWorkflowErrorCode.NonClaimViolated);

      const badEnum = validateWarehouseWorkflowRecord({
        ...makeBaseRef(),
        kind: 'warehouse_task',
        taskId: 't-1',
        taskKind: 'pick',
        status: 'invented_status',
        assigneeActorId: null,
        locationId: null,
        relatedSalesOrderId: null,
        relatedReceivingSessionId: null,
        relatedTransferId: null,
      });
      assert.equal(badEnum.valid, false);
      assert.equal(badEnum.code, WarehouseWorkflowErrorCode.InvalidState);
    });
  });

  describe('Anti-double-counting quantity subset invariant', () => {
    it('accepts reserved >= allocated >= pickedOrStaged >= 0 and rejects subset inversions', () => {
      assert.equal(
        validateWarehouseQuantitySubsetInvariant({
          reservedScaled: '10000',
          allocatedScaled: '8000',
          pickedOrStagedScaled: '5000',
        }).valid,
        true,
      );
      const allocExceeds = validateWarehouseQuantitySubsetInvariant({
        reservedScaled: '5000',
        allocatedScaled: '6000',
        pickedOrStagedScaled: '0',
      });
      assert.equal(allocExceeds.valid, false);
      assert.equal(allocExceeds.code, WarehouseWorkflowErrorCode.DoubleCountViolation);

      const pickExceeds = validateWarehouseQuantitySubsetInvariant({
        reservedScaled: '10000',
        allocatedScaled: '4000',
        pickedOrStagedScaled: '5000',
      });
      assert.equal(pickExceeds.valid, false);
      assert.equal(pickExceeds.code, WarehouseWorkflowErrorCode.DoubleCountViolation);
    });
  });

  describe('All 6 State Machines: legal transitions, terminals, evidence, SoD, dual-WH & gates', () => {
    it('allows legal WarehouseTask, Putaway, Pick, and Pack transitions without changing stock/reservations/demand', () => {
      const taskRes = evaluateWarehouseWorkflowTransition({
        domain: 'warehouse_task',
        tenantId: 'tenant-alpha',
        warehouseId: WH_SRC,
        currentState: WarehouseTaskStatus.Open,
        targetState: WarehouseTaskStatus.Assigned,
        currentVersion: 1,
        command: makeCommand(['assignee_id']),
        tenantContext: TENANT_A,
        principal: OPS_USER,
        warehouseAccessGrant: GRANT_BOTH,
      });
      assert.equal(taskRes.allowed, true);
      assert.equal(taskRes.nextVersion, 2);
      assert.equal(taskRes.changesStockQuantities, false);
      assert.equal(taskRes.mutatesReservations, false);
      assert.equal(taskRes.modifiesSalesDemand, false);

      const putRes = evaluateWarehouseWorkflowTransition({
        domain: 'putaway',
        tenantId: 'tenant-alpha',
        warehouseId: WH_SRC,
        currentState: PutawayWorkflowStatus.InProgress,
        targetState: PutawayWorkflowStatus.Completed,
        currentVersion: 1,
        command: makeCommand(['target_location_ref', 'placement_scan_ref']),
        tenantContext: TENANT_A,
        principal: OPS_USER,
        warehouseAccessGrant: GRANT_BOTH,
      });
      assert.equal(putRes.allowed, true);
      assert.equal(putRes.isTerminalTarget, true);

      const pickRes = evaluateWarehouseWorkflowTransition({
        domain: 'picking',
        tenantId: 'tenant-alpha',
        warehouseId: WH_SRC,
        currentState: PickWorkflowStatus.Picking,
        targetState: PickWorkflowStatus.PickedVerified,
        currentVersion: 1,
        command: makeCommand(['scan_verification_ref', 'batch_check_ref']),
        tenantContext: TENANT_A,
        principal: OPS_USER,
        warehouseAccessGrant: GRANT_BOTH,
        quantitySubsets: { reservedScaled: '10000', allocatedScaled: '10000', pickedOrStagedScaled: '10000' },
      });
      assert.equal(pickRes.allowed, true);

      const packRes = evaluateWarehouseWorkflowTransition({
        domain: 'packing_staging',
        tenantId: 'tenant-alpha',
        warehouseId: WH_SRC,
        currentState: PackStagingWorkflowStatus.Packed,
        targetState: PackStagingWorkflowStatus.Staged,
        currentVersion: 1,
        command: makeCommand(['staging_location_ref']),
        tenantContext: TENANT_A,
        principal: OPS_USER,
        warehouseAccessGrant: GRANT_BOTH,
      });
      assert.equal(packRes.allowed, true);
    });

    it('rejects terminal-state mutation, illegal edges, missing evidence, and stale versions', () => {
      const fromTerminal = evaluateWarehouseWorkflowTransition({
        domain: 'warehouse_task',
        tenantId: 'tenant-alpha',
        warehouseId: WH_SRC,
        currentState: WarehouseTaskStatus.Completed,
        targetState: WarehouseTaskStatus.InProgress,
        currentVersion: 1,
        command: makeCommand(['unblock_resolution']),
        tenantContext: TENANT_A,
        principal: OPS_USER,
        warehouseAccessGrant: GRANT_BOTH,
      });
      assert.equal(fromTerminal.allowed, false);
      assert.equal(fromTerminal.code, WarehouseWorkflowErrorCode.TerminalStateLocked);

      const illegal = evaluateWarehouseWorkflowTransition({
        domain: 'putaway',
        tenantId: 'tenant-alpha',
        warehouseId: WH_SRC,
        currentState: PutawayWorkflowStatus.Pending,
        targetState: PutawayWorkflowStatus.Completed,
        currentVersion: 1,
        command: makeCommand(['target_location_ref', 'placement_scan_ref']),
        tenantContext: TENANT_A,
        principal: OPS_USER,
        warehouseAccessGrant: GRANT_BOTH,
      });
      assert.equal(illegal.allowed, false);
      assert.equal(illegal.code, WarehouseWorkflowErrorCode.IllegalTransition);

      const missingEv = evaluateWarehouseWorkflowTransition({
        domain: 'picking',
        tenantId: 'tenant-alpha',
        warehouseId: WH_SRC,
        currentState: PickWorkflowStatus.Picking,
        targetState: PickWorkflowStatus.PickedVerified,
        currentVersion: 1,
        command: makeCommand(['scan_verification_ref']),
        tenantContext: TENANT_A,
        principal: OPS_USER,
        warehouseAccessGrant: GRANT_BOTH,
      });
      assert.equal(missingEv.allowed, false);
      assert.equal(missingEv.code, WarehouseWorkflowErrorCode.MissingEvidence);

      const staleVer = evaluateWarehouseWorkflowTransition({
        domain: 'warehouse_task',
        tenantId: 'tenant-alpha',
        warehouseId: WH_SRC,
        currentState: WarehouseTaskStatus.Open,
        targetState: WarehouseTaskStatus.Assigned,
        currentVersion: 2,
        command: makeCommand(['assignee_id'], { expectedVersion: 1 }),
        tenantContext: TENANT_A,
        principal: OPS_USER,
        warehouseAccessGrant: GRANT_BOTH,
      });
      assert.equal(staleVer.allowed, false);
      assert.equal(staleVer.code, WarehouseWorkflowErrorCode.VersionConflict);
    });

    it('fails closed on WAREHOUSE_POSTING_DISABLED, P6-OD-01, P6-OD-06, and P6-OD-07 policy gates', () => {
      const rcvAccept = evaluateWarehouseWorkflowTransition({
        domain: 'receiving',
        tenantId: 'tenant-alpha',
        warehouseId: WH_SRC,
        currentState: ReceivingWorkflowStatus.PendingApproval,
        targetState: ReceivingWorkflowStatus.AcceptedPendingPosting,
        currentVersion: 1,
        command: makeCommand(['inspection_summary_ref', 'approval_ref'], {
          initiatorActorId: 'user-receiver-2',
          approvalRefId: 'appr-rcv-1',
        }),
        tenantContext: TENANT_A,
        principal: OPS_USER,
        warehouseAccessGrant: GRANT_BOTH,
      });
      assert.equal(rcvAccept.allowed, false);
      assert.equal(rcvAccept.code, WarehouseWorkflowErrorCode.PostingDisabled);

      const shortPick = evaluateWarehouseWorkflowTransition({
        domain: 'picking',
        tenantId: 'tenant-alpha',
        warehouseId: WH_SRC,
        currentState: PickWorkflowStatus.Picking,
        targetState: PickWorkflowStatus.ShortPickReview,
        currentVersion: 1,
        command: makeCommand(['short_pick_reason_ref']),
        tenantContext: TENANT_A,
        principal: OPS_USER,
        warehouseAccessGrant: GRANT_BOTH,
      });
      assert.equal(shortPick.allowed, false);
      assert.equal(shortPick.code, WarehouseWorkflowErrorCode.PolicyGateBlocked);
      assert.equal(shortPick.policyGate, 'P6-OD-06_short_pick_and_partial_fulfilment');

      const readyHandover = evaluateWarehouseWorkflowTransition({
        domain: 'packing_staging',
        tenantId: 'tenant-alpha',
        warehouseId: WH_SRC,
        currentState: PackStagingWorkflowStatus.Staged,
        targetState: PackStagingWorkflowStatus.ReadyForHandover,
        currentVersion: 1,
        command: makeCommand(['handover_checklist_ref']),
        tenantContext: TENANT_A,
        principal: OPS_USER,
        warehouseAccessGrant: GRANT_BOTH,
      });
      assert.equal(readyHandover.allowed, false);
      assert.equal(readyHandover.code, WarehouseWorkflowErrorCode.PolicyGateBlocked);
      assert.equal(readyHandover.policyGate, 'P6-OD-01_stock_deduction_timing');

      const quarantineRelease = evaluateWarehouseWorkflowTransition({
        domain: 'receiving',
        tenantId: 'tenant-alpha',
        warehouseId: WH_SRC,
        currentState: ReceivingWorkflowStatus.Quarantined,
        targetState: ReceivingWorkflowStatus.PendingApproval,
        currentVersion: 1,
        command: makeCommand(['reinspection_ref']),
        tenantContext: TENANT_A,
        principal: OPS_USER,
        warehouseAccessGrant: GRANT_BOTH,
      });
      assert.equal(quarantineRelease.allowed, false);
      assert.equal(quarantineRelease.code, WarehouseWorkflowErrorCode.PolicyGateBlocked);
      assert.equal(quarantineRelease.policyGate, 'P6-OD-07_return_and_quarantine_release');
    });

    it('enforces dual-warehouse transfer auth, SoD, NO_AI, and missing permissions', () => {
      const oneWhTransfer = evaluateWarehouseWorkflowTransition({
        domain: 'transfer',
        tenantId: 'tenant-alpha',
        warehouseId: WH_SRC,
        secondaryWarehouseId: WH_DST,
        currentState: TransferWorkflowStatus.Draft,
        targetState: TransferWorkflowStatus.Submitted,
        currentVersion: 1,
        command: makeCommand(['transfer_plan_ref']),
        tenantContext: TENANT_A,
        principal: OPS_USER,
        warehouseAccessGrant: GRANT_SRC_ONLY,
      });
      assert.equal(oneWhTransfer.allowed, false);
      assert.equal(oneWhTransfer.code, WarehouseWorkflowErrorCode.WarehouseAccessDenied);

      const bothWhTransfer = evaluateWarehouseWorkflowTransition({
        domain: 'transfer',
        tenantId: 'tenant-alpha',
        warehouseId: WH_SRC,
        secondaryWarehouseId: WH_DST,
        currentState: TransferWorkflowStatus.Draft,
        targetState: TransferWorkflowStatus.Submitted,
        currentVersion: 1,
        command: makeCommand(['transfer_plan_ref']),
        tenantContext: TENANT_A,
        principal: OPS_USER,
        warehouseAccessGrant: GRANT_BOTH,
      });
      assert.equal(bothWhTransfer.allowed, true);
      assert.equal(bothWhTransfer.idempotencyExpectation, 'required_separate_key_per_leg');

      const selfApproveTransfer = evaluateWarehouseWorkflowTransition({
        domain: 'transfer',
        tenantId: 'tenant-alpha',
        warehouseId: WH_SRC,
        secondaryWarehouseId: WH_DST,
        currentState: TransferWorkflowStatus.Submitted,
        targetState: TransferWorkflowStatus.Approved,
        currentVersion: 1,
        command: makeCommand(['approval_ref'], {
          initiatorActorId: OPS_USER.actorId,
          approvalRefId: 'appr-trf-1',
        }),
        tenantContext: TENANT_A,
        principal: OPS_USER,
        warehouseAccessGrant: GRANT_BOTH,
      });
      assert.equal(selfApproveTransfer.allowed, false);
      assert.equal(selfApproveTransfer.code, WarehouseWorkflowErrorCode.SodViolation);

      const aiAttempt = evaluateWarehouseWorkflowTransition({
        domain: 'warehouse_task',
        tenantId: 'tenant-alpha',
        warehouseId: WH_SRC,
        currentState: WarehouseTaskStatus.Open,
        targetState: WarehouseTaskStatus.Assigned,
        currentVersion: 1,
        command: makeCommand(['assignee_id']),
        tenantContext: TENANT_A,
        principal: AI_ACTOR,
        warehouseAccessGrant: GRANT_BOTH,
      });
      assert.equal(aiAttempt.allowed, false);
      assert.equal(aiAttempt.code, WarehouseWorkflowErrorCode.AiMutationForbidden);

      const noPerm = evaluateWarehouseWorkflowTransition({
        domain: 'warehouse_task',
        tenantId: 'tenant-alpha',
        warehouseId: WH_SRC,
        currentState: WarehouseTaskStatus.Open,
        targetState: WarehouseTaskStatus.Assigned,
        currentVersion: 1,
        command: makeCommand(['assignee_id']),
        tenantContext: TENANT_A,
        principal: { ...OPS_USER, permissions: [WAREHOUSE_PERMISSIONS.READ] },
        warehouseAccessGrant: GRANT_BOTH,
      });
      assert.equal(noPerm.allowed, false);
      assert.equal(noPerm.code, WarehouseWorkflowErrorCode.PermissionDenied);
    });
  });

  describe('Hostile inputs, forged command overrides & mutation resistance', () => {
    it('rejects prototype pollution, getters, circular refs, Symbols, and forged override keys', () => {
      const polluted = JSON.parse('{"contractVersion":"p7.06.v1","__proto__":{"x":1}}');
      assert.equal(validateWarehouseCommandEnvelope(polluted).code, WarehouseWorkflowErrorCode.HostileInput);

      const forged = { ...makeCommand(['assignee_id']), tenantId: 'tenant-evil' };
      assert.equal(validateWarehouseCommandEnvelope(forged).code, WarehouseWorkflowErrorCode.ForgedClientClaim);

      const withGetter = makeCommand(['assignee_id']) as unknown as Record<string, unknown>;
      Object.defineProperty(withGetter, 'operationId', {
        enumerable: true,
        get() {
          throw new Error('getter executed!');
        },
      });
      assert.equal(validateWarehouseCommandEnvelope(withGetter).code, WarehouseWorkflowErrorCode.HostileInput);

      const circular = makeCommand(['assignee_id']) as unknown as Record<string, unknown>;
      circular.evidence = circular;
      assert.equal(validateWarehouseCommandEnvelope(circular).code, WarehouseWorkflowErrorCode.HostileInput);

      const withSym = makeCommand(['assignee_id']) as unknown as Record<PropertyKey, unknown>;
      withSym[Symbol('evil')] = 1;
      assert.equal(validateWarehouseCommandEnvelope(withSym).code, WarehouseWorkflowErrorCode.HostileInput);
    });

    it('contains zero forbidden runtime APIs in executable lines of P7.06 modules', () => {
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
        'src/shared/warehouseWorkflowContracts.ts',
        'src/shared/warehouseWorkflowValidators.ts',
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
            `Forbidden runtime token "${token}" found in executable code of ${rel}`,
          );
        }
      }
    });
  });
});
