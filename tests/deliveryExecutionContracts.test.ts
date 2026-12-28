import assert from 'node:assert/strict';
import fs from 'node:fs';
import { describe, it } from 'node:test';

import type { BatchId } from '../src/shared/batchInventory.ts';
import type { ProductId } from '../src/shared/catalogue.ts';
import type { UnitId } from '../src/shared/catalogueTaxonomy.ts';
import {
  asDeliveryAttemptId,
  asDeliveryTripId,
  asDeliveryTripStopId,
  asDispatchManifestLineId,
  DELIVERY_LOCK_SUB_TIER,
  DELIVERY_PROVISIONAL_PERMISSIONS,
} from '../src/shared/deliveryContracts.ts';
import {
  DELIVERY_EXECUTION_GOVERNANCE_VERSION,
  DeliveryExecutionErrorCode,
  EXECUTION_NON_CLAIMS,
  EXECUTION_RECOVERY_PLAYBOOKS,
  getExecutionRecoveryPlaybook,
  type EvaluateStopExecutionInput,
  type ExecutionRecoveryScenario,
} from '../src/shared/deliveryExecutionContracts.ts';
import { evaluateStopExecution } from '../src/shared/deliveryExecutionValidators.ts';
import type { OutletId } from '../src/shared/outletIdentityContracts.ts';
import type { CustomerId, PartyId } from '../src/shared/partyIdentityContracts.ts';
import { asScaledQuantity } from '../src/shared/quantity.ts';
import type { SalesOrderId, SalesOrderLineId } from '../src/shared/salesOrderContracts.ts';
import { ActorKind, type ActorId, type TenantId } from '../src/shared/security.ts';
import type { DispatchManifestId } from '../src/shared/transferContracts.ts';
import type { DriverAssignmentRefId } from '../src/shared/vanLoadPlanningContracts.ts';
import type { WarehouseId } from '../src/shared/warehouse.ts';
import type { HandoverRefId } from '../src/shared/warehousePackingDispatchContracts.ts';

const TENANT = 'tenant-a' as TenantId;
const OTHER_TENANT = 'tenant-b' as TenantId;
const WH_1 = 'wh-01' as WarehouseId;
const TRIP_1 = asDeliveryTripId('trip-1');
const MAN_1 = 'man-1' as DispatchManifestId;
const STOP_1 = asDeliveryTripStopId('stop-1');
const ML_1 = asDispatchManifestLineId('ml-1');
const ATT_1 = asDeliveryAttemptId('att-1');
const ATT_2 = asDeliveryAttemptId('att-2');
const SO_1 = 'so-1' as SalesOrderId;
const SOL_1 = 'sol-1' as SalesOrderLineId;
const PROD_1 = 'prod-1' as ProductId;
const UNIT_CTN = 'unit-ctn' as UnitId;
const BATCH_A = 'batch-a' as BatchId;
const HO_1 = 'ho-1' as HandoverRefId;
const ASN_1 = 'asn-1' as DriverAssignmentRefId;
const DRIVER = 'actor-driver-1' as ActorId;
const RELEASER = 'actor-releaser-1' as ActorId;
const VERIFIER = 'actor-verifier-1' as ActorId;
const APPROVER = 'actor-approver-1' as ActorId;
const HASH_OK = 'e'.repeat(64);
const HASH_ALT = 'f'.repeat(64);
const NOW = '2026-12-27T11:00:00Z';

function makeBaseInput(
  overrides: Partial<EvaluateStopExecutionInput> = {},
): EvaluateStopExecutionInput {
  return {
    operationId: 'op-exec-1',
    requestHashSha256: HASH_OK,
    session: {
      tenantId: TENANT,
      warehouseId: WH_1,
      tripId: TRIP_1,
      manifestId: MAN_1,
      tripStatus: 'in_progress',
      targetTripStatus: 'in_progress',
      tripVersion: 1,
      expectedTripVersion: 1,
      interrupted: false,
      interruptionReason: null,
    },
    custody: {
      handoverRefId: HO_1,
      tenantId: TENANT,
      tripId: TRIP_1,
      manifestId: MAN_1,
      driverActorId: DRIVER,
      assignmentRefId: ASN_1,
      acknowledgedByLineId: new Map([[ML_1, asScaledQuantity(10_000n)]]),
      handoverAccepted: true,
    },
    stopId: STOP_1,
    stopTenantId: TENANT,
    stopSequenceNumber: 1,
    totalPlannedStops: 3,
    customerPartyId: 'party-1' as PartyId,
    customerId: 'cust-1' as CustomerId,
    outletId: 'out-1' as OutletId,
    stopStatus: 'arrived',
    targetStopStatus: 'partially_delivered_pending_pod',
    stopVersion: 1,
    expectedStopVersion: 1,
    attemptId: ATT_1,
    attemptNumber: 1,
    executionState: 'pending_attempt',
    targetExecutionState: 'recorded',
    attemptOutcome: 'partial',
    podRecordId: null,
    podVerified: false,
    arrivalDepartureEvidence: {
      arrivedAtUtc: NOW,
      departedAtUtc: null,
      optionalCoordinates: null,
      soleDeliveryProofAttempted: false,
      isGpsVerified: false,
    },
    lines: [
      {
        manifestLineId: ML_1,
        salesOrderId: SO_1,
        salesOrderLineId: SOL_1,
        productId: PROD_1,
        baseUnitId: UNIT_CTN,
        expectedBaseUnitId: UNIT_CTN,
        batchId: BATCH_A,
        expectedBatchId: BATCH_A,
        expectedQty: asScaledQuantity(10_000n),
        deliveredQty: asScaledQuantity(6_000n),
        notDeliveredQty: asScaledQuantity(4_000n),
        priorDeliveredQty: asScaledQuantity(0n),
        unresolvedQty: asScaledQuantity(0n),
        overDeliveryAuthorityRef: null,
        discrepancyRef: null,
      },
    ],
    historicalAttempts: [],
    exceptionRefId: null,
    rescheduleRefId: null,
    reason: 'Partial customer acceptance',
    evidenceKeys: ['line_accounting_ref', 'partial_reason_ref'],
    referenceKeys: ['stop_id', 'attempt_id', 'manifest_id'],
    actors: {
      assignedDriverActorId: DRIVER,
      assignedDriverActorKind: ActorKind.HumanUser,
      releasingWarehouseActorId: RELEASER,
      releasingWarehouseActorKind: ActorKind.HumanUser,
      verifierActorId: VERIFIER,
      verifierActorKind: ActorKind.HumanUser,
      approverActorId: APPROVER,
      approverActorKind: ActorKind.HumanUser,
    },
    auth: {
      authResolverAvailable: true,
      warehouseAccessVerified: true,
      tenantContext: {
        tenantId: TENANT,
        isolationMode: 'strict_row_scoped',
        source: 'auth_token',
      },
      principal: {
        actorId: DRIVER,
        actorKind: ActorKind.HumanUser,
        tenantId: TENANT,
        roleIds: ['delivery_person'],
        permissions: Object.values(DELIVERY_PROVISIONAL_PERMISSIONS),
      },
    },
    occurredAtUtc: NOW,
    ...overrides,
  };
}

describe('P8.10 — Delivery Execution & Stop-Level Management', () => {
  it('validates partial delivery execution via P8.04 with exact BigInt conservation and preserves all non-claim boundaries', () => {
    const out = evaluateStopExecution(makeBaseInput());
    assert.equal(out.allowed, true);
    assert.equal(out.governanceVersion, DELIVERY_EXECUTION_GOVERNANCE_VERSION);
    assert.equal(out.lockSubTier, DELIVERY_LOCK_SUB_TIER);
    assert.equal(out.stopConservationBalanced, true);
    assert.equal(out.custodyTraceabilityValid, true);
    assert.equal(out.p804StopTransitionAllowed, true);
    assert.equal(out.p804ExecutionTransitionAllowed, true);
    assert.equal(out.nextTripVersion, 2);
    assert.equal(out.nextStopVersion, 2);
    assert.equal(out.attemptRecordedImpliesCompleted, false);
    assert.equal(out.gpsAloneProvesDelivery, false);
    assert.equal(out.executesLiveDelivery, false);
    assert.equal(out.confirmsCustomerReceipt, false);
    assert.equal(out.mutatesSalesOrderOrInvoice, false);
    assert.equal(out.modifiesStockLedger, false);
    assert.equal(out.mutatesReservations, false);
    assert.equal(out.postsFinancialReceiptOrRefund, false);
    assert.equal(out.enablesWarehousePosting, false);
    assert.equal(out.hasCanonicalP5EmployeeId, false);
    assert.equal(out.isLiveAuthorization, false);
    assert.equal(out.isPersisted, false);
    assert.equal(Object.isFrozen(out), true);
    assert.equal(EXECUTION_NON_CLAIMS.attemptRecordedImpliesCompleted, false);
  });

  it('rejects cross-tenant stops, missing custody handover, duplicate attempts, history overwrite, over-delivery, conservation breach, and custody excess', () => {
    const base = makeBaseInput();
    const bad = evaluateStopExecution({
      ...base,
      stopTenantId: OTHER_TENANT,
      custody: {
        ...base.custody!,
        handoverAccepted: true,
        acknowledgedByLineId: new Map([[ML_1, asScaledQuantity(5_000n)]]),
      },
      historicalAttempts: [
        {
          attemptId: ATT_1,
          attemptNumber: 1,
          stopId: STOP_1,
          outcome: 'partial',
          executionState: 'recorded',
          deliveredQtyByManifestLine: new Map([[ML_1, asScaledQuantity(6_000n)]]),
          evidenceRefs: ['ev-1'],
        },
      ],
      lines: [
        {
          ...base.lines[0],
          deliveredQty: asScaledQuantity(6_000n),
          notDeliveredQty: asScaledQuantity(2_000n),
          unresolvedQty: asScaledQuantity(1_000n),
          discrepancyRef: null,
        },
      ],
    });

    assert.equal(bad.allowed, false);
    assert.equal(bad.stopConservationBalanced, false);
    assert.equal(bad.custodyTraceabilityValid, false);
    assert.ok(bad.issues.some((i) => i.code === DeliveryExecutionErrorCode.CrossTenantMismatch));
    assert.ok(bad.issues.some((i) => i.code === DeliveryExecutionErrorCode.HistoryOverwriteForbidden));
    assert.ok(bad.issues.some((i) => i.code === DeliveryExecutionErrorCode.StopConservationViolation));
    assert.ok(bad.issues.some((i) => i.code === DeliveryExecutionErrorCode.MissingEvidence));
    assert.ok(bad.issues.some((i) => i.code === DeliveryExecutionErrorCode.OverDeliveryForbidden));
    assert.ok(bad.issues.some((i) => i.code === DeliveryExecutionErrorCode.CustodyTraceabilityExceeded));

    const noCustody = evaluateStopExecution(makeBaseInput({ custody: null }));
    assert.equal(noCustody.allowed, false);
    assert.ok(noCustody.issues.some((i) => i.code === DeliveryExecutionErrorCode.CustodyHandoverRequired));

    const dupNum = evaluateStopExecution(
      makeBaseInput({
        attemptId: ATT_2,
        attemptNumber: 1,
        historicalAttempts: [
          {
            attemptId: ATT_1,
            attemptNumber: 1,
            stopId: STOP_1,
            outcome: 'failed',
            executionState: 'failed_recorded',
            deliveredQtyByManifestLine: new Map(),
            evidenceRefs: [],
          },
        ],
      }),
    );
    assert.ok(dupNum.issues.some((i) => i.code === DeliveryExecutionErrorCode.DuplicateAttempt));
  });

  it('blocks GPS-only completion, attempt-only completion, invalid transitions, terminal/cancelled trips, stale versions, and idempotency conflicts', () => {
    const base = makeBaseInput();
    const bad = evaluateStopExecution({
      ...base,
      session: {
        ...base.session,
        tripStatus: 'cancelled_pre_dispatch',
        expectedTripVersion: 9,
      },
      stopSequenceNumber: 9,
      targetStopStatus: 'delivered_verified',
      targetExecutionState: 'verified',
      podRecordId: null,
      podVerified: false,
      arrivalDepartureEvidence: {
        arrivedAtUtc: NOW,
        departedAtUtc: NOW,
        optionalCoordinates: null,
        soleDeliveryProofAttempted: true,
        isGpsVerified: false,
      },
      priorOperationHashes: new Map([['op-exec-1', HASH_ALT]]),
    });

    assert.equal(bad.allowed, false);
    assert.ok(bad.issues.some((i) => i.code === DeliveryExecutionErrorCode.TerminalStateLocked));
    assert.ok(bad.issues.some((i) => i.code === DeliveryExecutionErrorCode.StaleVersion));
    assert.ok(bad.issues.some((i) => i.code === DeliveryExecutionErrorCode.StopSequenceConflict));
    assert.ok(bad.issues.some((i) => i.code === DeliveryExecutionErrorCode.GpsSoleProofForbidden));
    assert.ok(bad.issues.some((i) => i.code === DeliveryExecutionErrorCode.AttemptOnlyCompletionForbidden));
    assert.ok(bad.issues.some((i) => i.code === DeliveryExecutionErrorCode.InvalidTransition));
    assert.ok(bad.issues.some((i) => i.code === DeliveryExecutionErrorCode.IdempotencyPayloadConflict));

    const replay = evaluateStopExecution(
      makeBaseInput({ priorOperationHashes: new Map([['op-exec-1', HASH_OK]]) }),
    );
    assert.equal(replay.allowed, false);
    assert.equal(replay.idempotentReplay, true);
    assert.ok(replay.issues.some((i) => i.code === DeliveryExecutionErrorCode.DuplicateOperation));
  });

  it('enforces auth availability, untrusted claims, NO_AI, SoD, and authority boundary non-claims', () => {
    const bad = evaluateStopExecution(
      makeBaseInput({
        auth: {
          ...makeBaseInput().auth,
          authResolverAvailable: false,
          warehouseAccessVerified: false,
          untrustedClientClaims: { bypassAuth: true, assertedApproved: true },
        },
        actors: {
          assignedDriverActorId: DRIVER,
          assignedDriverActorKind: ActorKind.AiAgent,
          releasingWarehouseActorId: DRIVER,
          releasingWarehouseActorKind: ActorKind.HumanUser,
          verifierActorId: DRIVER,
          verifierActorKind: ActorKind.HumanUser,
          approverActorId: DRIVER,
          approverActorKind: ActorKind.HumanUser,
        },
        requestedAuthorityClaims: { postsInventory: true, issuesInvoice: true },
      }),
    );

    assert.equal(bad.allowed, false);
    assert.ok(bad.issues.some((i) => i.code === DeliveryExecutionErrorCode.AuthUnavailable));
    assert.ok(bad.issues.some((i) => i.code === DeliveryExecutionErrorCode.WarehouseAccessUnavailable));
    assert.ok(bad.issues.some((i) => i.code === DeliveryExecutionErrorCode.UntrustedAuthClaim));
    assert.ok(bad.issues.some((i) => i.code === DeliveryExecutionErrorCode.AiActorForbidden));
    assert.ok(bad.issues.some((i) => i.code === DeliveryExecutionErrorCode.SodViolation));
    assert.ok(bad.issues.some((i) => i.code === DeliveryExecutionErrorCode.NonClaimBoundaryBreach));
  });

  it('exposes all 10 history-preserving recovery playbooks, is deterministic, and passes static purity hygiene scan', () => {
    const scenarios = Object.keys(EXECUTION_RECOVERY_PLAYBOOKS) as ExecutionRecoveryScenario[];
    assert.equal(scenarios.length, 10);
    for (const s of scenarios) {
      const pb = getExecutionRecoveryPlaybook(s);
      assert.equal(pb.preservesAttemptHistory, true);
      assert.equal(pb.autoCompletesStop, false);
      assert.equal(pb.autoRestocksVehicleQty, false);
    }

    const input = makeBaseInput();
    const r1 = evaluateStopExecution(input);
    const r2 = evaluateStopExecution(input);
    assert.deepEqual(r1, r2);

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
      'console.log',
      'fetch(',
    ];
    for (const file of [
      'src/shared/deliveryExecutionContracts.ts',
      'src/shared/deliveryExecutionValidators.ts',
    ]) {
      const src = fs.readFileSync(file, 'utf8');
      const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
      for (const tok of forbidden) {
        assert.equal(code.includes(tok), false, `Forbidden token "${tok}" found in ${file}`);
      }
    }
  });
});
