import assert from 'node:assert/strict';
import fs from 'node:fs';
import { describe, it } from 'node:test';

import type { BatchId } from '../src/shared/batchInventory.ts';
import type { ProductId } from '../src/shared/catalogue.ts';
import type { UnitId } from '../src/shared/catalogueTaxonomy.ts';
import {
  asDeliveryAttemptId,
  asDeliveryExceptionId,
  asDeliveryRescheduleId,
  asDeliveryTripId,
  asDeliveryTripStopId,
  asDispatchManifestLineId,
  asDriverReturnDeclarationId,
  asPodRecordId,
  asWarehouseReturnHandoverId,
  DELIVERY_LOCK_SUB_TIER,
  DELIVERY_PROVISIONAL_PERMISSIONS,
} from '../src/shared/deliveryContracts.ts';
import {
  DELIVERY_OUTCOME_GOVERNANCE_VERSION,
  DeliveryOutcomeErrorCode,
  getOutcomeRecoveryPlaybook,
  OUTCOME_NON_CLAIMS,
  OUTCOME_RECOVERY_PLAYBOOKS,
  type EvaluateDeliveryOutcomeInput,
  type OutcomeRecoveryScenario,
} from '../src/shared/deliveryOutcomeContracts.ts';
import { evaluateDeliveryOutcome } from '../src/shared/deliveryOutcomeValidators.ts';
import type { CustomerId, PartyId } from '../src/shared/partyIdentityContracts.ts';
import { asScaledQuantity } from '../src/shared/quantity.ts';
import type { SalesOrderId, SalesOrderLineId } from '../src/shared/salesOrderContracts.ts';
import { ActorKind, type ActorId, type TenantId } from '../src/shared/security.ts';
import type { DispatchManifestId } from '../src/shared/transferContracts.ts';
import type { DriverAssignmentRefId } from '../src/shared/vanLoadPlanningContracts.ts';
import type { WarehouseId } from '../src/shared/warehouse.ts';

const TENANT = 'tenant-a' as TenantId;
const OTHER_TENANT = 'tenant-b' as TenantId;
const WH_1 = 'wh-01' as WarehouseId;
const TRIP_1 = asDeliveryTripId('trip-1');
const STOP_1 = asDeliveryTripStopId('stop-1');
const ATT_1 = asDeliveryAttemptId('att-1');
const ATT_2 = asDeliveryAttemptId('att-2');
const MAN_1 = 'man-1' as DispatchManifestId;
const ML_1 = asDispatchManifestLineId('ml-1');
const SO_1 = 'so-1' as SalesOrderId;
const SOL_1 = 'sol-1' as SalesOrderLineId;
const PROD_1 = 'prod-1' as ProductId;
const UNIT_CTN = 'unit-ctn' as UnitId;
const BATCH_A = 'batch-a' as BatchId;
const PARTY_1 = 'party-cust-1' as PartyId;
const CUST_1 = 'cust-1' as CustomerId;
const CUST_2 = 'cust-2' as CustomerId;
const ASN_1 = 'asn-1' as DriverAssignmentRefId;
const POD_1 = asPodRecordId('pod-1');
const EXC_1 = asDeliveryExceptionId('exc-1');
const RESCH_1 = asDeliveryRescheduleId('resch-1');
const RET_DECL_1 = asDriverReturnDeclarationId('ret-decl-1');
const RET_HO_1 = asWarehouseReturnHandoverId('ret-ho-1');
const DRIVER = 'actor-driver-1' as ActorId;
const APPROVER = 'actor-approver-1' as ActorId;
const RECEIVER = 'actor-receiver-1' as ActorId;
const HASH_1 = 'a'.repeat(64);
const HASH_2 = 'b'.repeat(64);
const NOW = '2026-12-27T11:00:00Z';

function makeBasePartialInput(
  overrides: Partial<EvaluateDeliveryOutcomeInput> = {},
): EvaluateDeliveryOutcomeInput {
  return {
    operationId: 'op-out-1',
    requestHashSha256: HASH_1,
    tenantId: TENANT,
    warehouseId: WH_1,
    tripId: TRIP_1,
    stopId: STOP_1,
    attemptId: ATT_2,
    attemptNumber: 2,
    manifestId: MAN_1,
    customerPartyId: PARTY_1,
    customerId: CUST_1,
    assignmentRefId: ASN_1,
    custodyHandoverAccepted: true,
    manifestHandedOver: true,
    tripStatus: 'in_progress',
    tripVersion: 1,
    expectedTripVersion: 1,
    currentStopStatus: 'arrived',
    targetStopStatus: 'partially_delivered_pending_pod',
    stopVersion: 2,
    expectedStopVersion: 2,
    classification: 'partial_delivery',
    lines: [
      {
        manifestLineId: ML_1,
        salesOrderId: SO_1,
        salesOrderLineId: SOL_1,
        productId: PROD_1,
        baseUnitId: UNIT_CTN,
        batchId: BATCH_A,
        expectedQty: asScaledQuantity(10_000n),
        deliveredQty: asScaledQuantity(6_000n),
        notDeliveredQty: asScaledQuantity(4_000n),
        priorVerifiedDeliveredQty: asScaledQuantity(0n),
        breakdown: {
          proposedReturnQty: asScaledQuantity(1_500n),
          returnPhysicallyUnverifiedQty: asScaledQuantity(500n),
          disputedQty: asScaledQuantity(1_000n),
          stillInCustodyQty: asScaledQuantity(500n),
          unresolvedQty: asScaledQuantity(500n),
        },
        returnDeclarationId: RET_DECL_1,
        warehouseReturnHandoverId: null,
        warehouseReturnPhysicallyConfirmed: false,
        exceptionRefId: EXC_1,
      },
    ],
    podRecordId: POD_1,
    podEvidenceVerified: false,
    podEvidenceUnavailable: true,
    podStages: null,
    refusalEvidenceKeys: [],
    failureReason: null,
    reason: 'Outlet accepted 6 cartons; 4 held across return/dispute/custody/unresolved',
    evidenceKeys: ['line_accounting_ref', 'partial_reason_ref'],
    referenceKeys: ['stop_id', 'attempt_id', 'manifest_id', 'reschedule_id'],
    rescheduleProposal: null,
    existingRescheduleIds: [],
    priorAttempts: [
      {
        attemptId: ATT_1,
        attemptNumber: 1,
        stopId: STOP_1,
        classification: 'customer_unavailable',
        deliveredQtyByManifestLine: new Map([[ML_1, asScaledQuantity(0n)]]),
        evidenceKeys: ['att-1-note'],
      },
    ],
    actors: {
      driverActorId: DRIVER,
      driverActorKind: ActorKind.HumanUser,
      approverActorId: APPROVER,
      approverActorKind: ActorKind.HumanUser,
      warehouseReturnReceiverActorId: RECEIVER,
      warehouseReturnReceiverActorKind: ActorKind.HumanUser,
    },
    auth: {
      authResolverAvailable: true,
      tenantContext: { tenantId: TENANT, isolationMode: 'strict_row_scoped', source: 'auth_token' },
      principal: {
        actorId: DRIVER,
        actorKind: ActorKind.HumanUser,
        tenantId: TENANT,
        roleIds: ['driver'],
        permissions: [
          DELIVERY_PROVISIONAL_PERMISSIONS.STOP_RECORD_OUTCOME,
          DELIVERY_PROVISIONAL_PERMISSIONS.POD_VERIFY,
          DELIVERY_PROVISIONAL_PERMISSIONS.EXCEPTION_RESOLVE,
          DELIVERY_PROVISIONAL_PERMISSIONS.TRIP_PLAN,
        ],
      },
      untrustedClientClaims: null,
    },
    evaluatedAtUtc: NOW,
    priorOperationHashes: new Map(),
    requestedAuthorityClaims: null,
    ...overrides,
  };
}

describe('P8.12 — Partial, Failed & Rescheduled Delivery Governance', () => {
  it('validates partial delivery conservation, mutually exclusive breakdown, P8.04 delegation, and strict non-claims', () => {
    const out = evaluateDeliveryOutcome(makeBasePartialInput());
    assert.equal(out.allowed, true);
    assert.equal(out.conservationBalanced, true);
    assert.equal(out.breakdownBalanced, true);
    assert.equal(out.p804StopTransitionAllowed, true);
    assert.equal(out.nextStopVersion, 3);
    assert.equal(out.lockSubTier, DELIVERY_LOCK_SUB_TIER);
    assert.equal(out.governanceVersion, DELIVERY_OUTCOME_GOVERNANCE_VERSION);
    assert.equal(out.totalExpectedQty, 10_000n);
    assert.equal(out.totalDeliveredQty, 6_000n);
    assert.equal(out.totalNotDeliveredQty, 4_000n);
    assert.equal(out.totalUnresolvedQty, 500n);
    assert.deepEqual(out.preservedAttemptIds, [ATT_1]);
    assert.equal(out.failureRefusalStages.returnProposed, true);
    assert.equal(out.failureRefusalStages.physicalReturnConfirmedByWarehouse, false);
    assert.equal(out.failureRefusalStages.podEvidenceUnavailable, true);
    assert.equal(out.remainingDemandRemainsOpen, true);

    assert.equal(out.executesLiveDelivery, false);
    assert.equal(out.authorizesRescheduleExecution, false);
    assert.equal(out.mutatesSalesOrderOrFulfilment, false);
    assert.equal(out.closesRemainingFulfilmentDemand, false);
    assert.equal(out.movesStockOrReservations, false);
    assert.equal(out.failedDeliveryImpliesStockReturned, false);
    assert.equal(out.refusalImpliesCommercialCancellation, false);
    assert.equal(out.postsFinancialReceiptOrRefund, false);
    assert.equal(out.issuesCreditNote, false);
    assert.equal(out.executesWarehouseReturnReceipt, false);
    assert.equal(out.executesReturnDisposition, false);
    assert.equal(out.enablesWarehousePosting, false);
    assert.equal(out.modifiesPartyIdentity, false);
    assert.equal(out.isLiveAuthorization, false);
    assert.equal(out.isPersisted, false);
    assert.equal(OUTCOME_NON_CLAIMS.lockSubTier, '5.75');
    assert.equal(Object.isFrozen(out), true);
  });

  it('rejects cross-tenant refs, over-delivery, negative qty, double-counted breakdown, duplicate attempts, and BigInt conservation breaches', () => {
    const base = makeBasePartialInput();

    const crossTenant = evaluateDeliveryOutcome(
      makeBasePartialInput({
        auth: {
          ...base.auth,
          tenantContext: { ...base.auth.tenantContext, tenantId: OTHER_TENANT },
        },
      }),
    );
    assert.equal(crossTenant.allowed, false);
    assert.ok(crossTenant.issues.some((i) => i.code === DeliveryOutcomeErrorCode.CrossTenantMismatch));

    const negQty = evaluateDeliveryOutcome(
      makeBasePartialInput({
        lines: [{ ...base.lines[0], deliveredQty: asScaledQuantity(-1n) }],
      }),
    );
    assert.equal(negQty.allowed, false);
    assert.ok(negQty.issues.some((i) => i.code === DeliveryOutcomeErrorCode.InvalidQuantity));

    const doubleCount = evaluateDeliveryOutcome(
      makeBasePartialInput({
        lines: [
          {
            ...base.lines[0],
            breakdown: {
              ...base.lines[0].breakdown,
              proposedReturnQty: asScaledQuantity(2_000n), // sum 4500 != 4000
            },
          },
        ],
      }),
    );
    assert.equal(doubleCount.allowed, false);
    assert.equal(doubleCount.breakdownBalanced, false);
    assert.ok(
      doubleCount.issues.some((i) => i.code === DeliveryOutcomeErrorCode.NotDeliveredBreakdownMismatch),
    );

    const overDeliver = evaluateDeliveryOutcome(
      makeBasePartialInput({
        lines: [
          {
            ...base.lines[0],
            priorVerifiedDeliveredQty: asScaledQuantity(5_000n), // 5000 + 6000 > 10000
          },
        ],
      }),
    );
    assert.equal(overDeliver.allowed, false);
    assert.ok(overDeliver.issues.some((i) => i.code === DeliveryOutcomeErrorCode.OverDeliveryForbidden));

    const dupAttempt = evaluateDeliveryOutcome(
      makeBasePartialInput({ attemptId: ATT_1, attemptNumber: 1 }),
    );
    assert.equal(dupAttempt.allowed, false);
    assert.ok(dupAttempt.issues.some((i) => i.code === DeliveryOutcomeErrorCode.DuplicateAttempt));

    const bigIntBreach = evaluateDeliveryOutcome(
      makeBasePartialInput({
        lines: [
          {
            ...base.lines[0],
            expectedQty: asScaledQuantity(9_007_199_254_740_993n),
            deliveredQty: asScaledQuantity(9_007_199_254_740_992n),
            notDeliveredQty: asScaledQuantity(0n),
            breakdown: {
              proposedReturnQty: asScaledQuantity(0n),
              returnPhysicallyUnverifiedQty: asScaledQuantity(0n),
              disputedQty: asScaledQuantity(0n),
              stillInCustodyQty: asScaledQuantity(0n),
              unresolvedQty: asScaledQuantity(0n),
            },
          },
        ],
      }),
    );
    assert.equal(bigIntBreach.allowed, false);
    assert.equal(bigIntBreach.conservationBalanced, false);
    assert.ok(
      bigIntBreach.issues.some((i) => i.code === DeliveryOutcomeErrorCode.ConservationViolation),
    );
  });

  it('distinguishes refusal/return declaration from physical confirmation and guards rescheduling, terminal states, and version conflicts', () => {
    const base = makeBasePartialInput();

    const refusalNoEvidence = evaluateDeliveryOutcome(
      makeBasePartialInput({
        classification: 'customer_refusal',
        currentStopStatus: 'arrived',
        targetStopStatus: 'failed_pending_return',
        lines: [
          {
            ...base.lines[0],
            deliveredQty: asScaledQuantity(0n),
            notDeliveredQty: asScaledQuantity(10_000n),
            breakdown: {
              proposedReturnQty: asScaledQuantity(10_000n),
              returnPhysicallyUnverifiedQty: asScaledQuantity(0n),
              disputedQty: asScaledQuantity(0n),
              stillInCustodyQty: asScaledQuantity(0n),
              unresolvedQty: asScaledQuantity(0n),
            },
            warehouseReturnHandoverId: null,
            warehouseReturnPhysicallyConfirmed: true,
          },
        ],
        refusalEvidenceKeys: [],
        reason: 'Customer refused damaged outer boxes',
      }),
    );
    assert.equal(refusalNoEvidence.allowed, false);
    assert.ok(refusalNoEvidence.issues.some((i) => i.code === DeliveryOutcomeErrorCode.MissingEvidence));
    assert.ok(
      refusalNoEvidence.issues.some((i) => i.code === DeliveryOutcomeErrorCode.ReturnVerificationViolation),
    );

    const validReschedule = evaluateDeliveryOutcome(
      makeBasePartialInput({
        classification: 'rescheduled_delivery',
        currentStopStatus: 'failed_pending_return',
        targetStopStatus: 'rescheduled',
        lines: [
          {
            ...base.lines[0],
            deliveredQty: asScaledQuantity(0n),
            notDeliveredQty: asScaledQuantity(10_000n),
            breakdown: {
              proposedReturnQty: asScaledQuantity(0n),
              returnPhysicallyUnverifiedQty: asScaledQuantity(0n),
              disputedQty: asScaledQuantity(0n),
              stillInCustodyQty: asScaledQuantity(10_000n),
              unresolvedQty: asScaledQuantity(0n),
            },
            warehouseReturnHandoverId: RET_HO_1,
            warehouseReturnPhysicallyConfirmed: false,
          },
        ],
        reason: 'Reschedule requested for next business morning',
        evidenceKeys: ['reschedule_reason'],
        referenceKeys: ['stop_id', 'reschedule_id'],
        rescheduleProposal: {
          rescheduleId: RESCH_1,
          tenantId: TENANT,
          tripId: TRIP_1,
          stopId: STOP_1,
          customerPartyId: PARTY_1,
          customerId: CUST_1,
          previousSchedule: {
            scheduleId: 'sched-1',
            plannedWindowStartUtc: '2026-12-27T09:00:00Z',
            plannedWindowEndUtc: '2026-12-27T11:00:00Z',
            scheduleVersion: 1,
          },
          proposedSchedule: {
            scheduleId: 'sched-2',
            plannedWindowStartUtc: '2026-12-28T09:00:00Z',
            plannedWindowEndUtc: '2026-12-28T11:00:00Z',
            scheduleVersion: 2,
          },
          preservedScheduleIds: ['sched-1'],
          reason: 'Customer requested next morning window',
          evidenceKeys: ['customer-call-log-1'],
          isProposalOnly: true,
        },
      }),
    );
    assert.equal(validReschedule.allowed, true);
    assert.equal(validReschedule.rescheduleRemainsProposalOnly, true);
    assert.equal(validReschedule.authorizesRescheduleExecution, false);
    assert.deepEqual(validReschedule.preservedScheduleIds, ['sched-1']);

    const badReschedule = evaluateDeliveryOutcome(
      makeBasePartialInput({
        classification: 'rescheduled_delivery',
        tripStatus: 'closed',
        currentStopStatus: 'delivered_verified',
        targetStopStatus: 'rescheduled',
        stopVersion: 5,
        expectedStopVersion: 2,
        existingRescheduleIds: [RESCH_1],
        rescheduleProposal: {
          rescheduleId: RESCH_1,
          tenantId: TENANT,
          tripId: TRIP_1,
          stopId: STOP_1,
          customerPartyId: PARTY_1,
          customerId: CUST_2,
          previousSchedule: {
            scheduleId: 'sched-1',
            plannedWindowStartUtc: '2026-12-27T09:00:00Z',
            plannedWindowEndUtc: '2026-12-27T11:00:00Z',
            scheduleVersion: 1,
          },
          proposedSchedule: {
            scheduleId: 'sched-1',
            plannedWindowStartUtc: '2026-12-28T11:00:00Z',
            plannedWindowEndUtc: '2026-12-28T09:00:00Z',
            scheduleVersion: 1,
          },
          preservedScheduleIds: [],
          reason: 'Conflict test',
          evidenceKeys: [],
          isProposalOnly: true,
        },
      }),
    );
    assert.equal(badReschedule.allowed, false);
    assert.ok(badReschedule.issues.some((i) => i.code === DeliveryOutcomeErrorCode.TerminalStateLocked));
    assert.ok(badReschedule.issues.some((i) => i.code === DeliveryOutcomeErrorCode.StaleVersion));
    assert.ok(badReschedule.issues.some((i) => i.code === DeliveryOutcomeErrorCode.CustomerMismatch));
    assert.ok(badReschedule.issues.some((i) => i.code === DeliveryOutcomeErrorCode.RescheduleHistoryLost));
    assert.ok(badReschedule.issues.some((i) => i.code === DeliveryOutcomeErrorCode.TimestampInvalid));
  });

  it('rejects unauthorized completion claims, contradictory outcomes, AI actors, untrusted auth claims, and silent unresolved zeroing', () => {
    const base = makeBasePartialInput();

    const unverifiedComplete = evaluateDeliveryOutcome(
      makeBasePartialInput({
        currentStopStatus: 'partially_delivered_pending_pod',
        targetStopStatus: 'partially_delivered',
        podEvidenceVerified: false,
        podEvidenceUnavailable: true,
      }),
    );
    assert.equal(unverifiedComplete.allowed, false);
    assert.ok(unverifiedComplete.issues.some((i) => i.code === DeliveryOutcomeErrorCode.MissingEvidence));

    const contradictory = evaluateDeliveryOutcome(
      makeBasePartialInput({
        priorAttempts: [
          {
            attemptId: ATT_1,
            attemptNumber: 1,
            stopId: STOP_1,
            classification: 'full_delivery',
            deliveredQtyByManifestLine: new Map([[ML_1, asScaledQuantity(10_000n)]]),
            evidenceKeys: ['prev-full'],
          },
        ],
      }),
    );
    assert.equal(contradictory.allowed, false);
    assert.ok(
      contradictory.issues.some(
        (i) => i.code === DeliveryOutcomeErrorCode.ContradictoryAttemptOutcome,
      ),
    );

    const silentZero = evaluateDeliveryOutcome(
      makeBasePartialInput({
        classification: 'unresolved_delivery_outcome',
        lines: [
          {
            ...base.lines[0],
            breakdown: {
              proposedReturnQty: asScaledQuantity(4_000n),
              returnPhysicallyUnverifiedQty: asScaledQuantity(0n),
              disputedQty: asScaledQuantity(0n),
              stillInCustodyQty: asScaledQuantity(0n),
              unresolvedQty: asScaledQuantity(0n),
            },
          },
        ],
      }),
    );
    assert.equal(silentZero.allowed, false);
    assert.ok(
      silentZero.issues.some((i) => i.code === DeliveryOutcomeErrorCode.OutcomeQuantityRuleViolation),
    );

    const aiAndUntrusted = evaluateDeliveryOutcome(
      makeBasePartialInput({
        priorOperationHashes: new Map([['op-out-1', HASH_2]]),
        auth: {
          authResolverAvailable: false,
          tenantContext: { tenantId: TENANT, isolationMode: 'strict_row_scoped', source: 'header_unverified' },
          principal: { ...base.auth.principal, actorKind: ActorKind.AiAgent },
          untrustedClientClaims: { bypassAuth: true, assertedApproved: true },
        },
      }),
    );
    assert.equal(aiAndUntrusted.allowed, false);
    assert.ok(aiAndUntrusted.issues.some((i) => i.code === DeliveryOutcomeErrorCode.AuthUnavailable));
    assert.ok(aiAndUntrusted.issues.some((i) => i.code === DeliveryOutcomeErrorCode.UntrustedAuthClaim));
    assert.ok(aiAndUntrusted.issues.some((i) => i.code === DeliveryOutcomeErrorCode.AiActorForbidden));
    assert.ok(
      aiAndUntrusted.issues.some((i) => i.code === DeliveryOutcomeErrorCode.IdempotencyPayloadConflict),
    );
  });

  it('defines all 12 history-preserving recovery playbooks, evaluates deterministically, and passes static purity hygiene', () => {
    const scenarios: OutcomeRecoveryScenario[] = [
      'partial_delivery',
      'customer_unavailable',
      'customer_refusal',
      'incorrect_address',
      'damaged_or_disputed_goods',
      'duplicate_failed_attempt',
      'reschedule_conflict',
      'driver_interruption',
      'missing_pod_evidence',
      'terminal_trip_conflict',
      'unresolved_quantity_recovery',
      'contradictory_attempt_outcomes',
    ];
    assert.equal(Object.keys(OUTCOME_RECOVERY_PLAYBOOKS).length, 12);
    for (const s of scenarios) {
      const pb = getOutcomeRecoveryPlaybook(s);
      assert.equal(pb.preservesAttemptAndEvidenceHistory, true);
      assert.equal(pb.autoClosesFulfilmentDemand, false);
      assert.equal(pb.autoRestocksInventory, false);
      assert.equal(pb.autoCancelsOrderOrRefunds, false);
    }

    const input = makeBasePartialInput();
    const out1 = evaluateDeliveryOutcome(input);
    const out2 = evaluateDeliveryOutcome(input);
    assert.deepEqual(out1, out2);

    const forbiddenTokens = [
      'Date.now(',
      'new Date(',
      'Math.random(',
      'fetch(',
      'node:fs',
      'process.env',
      'window.',
      'localStorage',
      'sessionStorage',
    ];
    for (const file of [
      'src/shared/deliveryOutcomeContracts.ts',
      'src/shared/deliveryOutcomeValidators.ts',
    ]) {
      const src = fs.readFileSync(file, 'utf8');
      for (const tok of forbiddenTokens) {
        assert.equal(src.includes(tok), false, `${file} must not contain '${tok}'`);
      }
    }
  });
});
