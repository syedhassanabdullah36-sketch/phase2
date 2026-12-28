import assert from 'node:assert/strict';
import fs from 'node:fs';
import { describe, it } from 'node:test';

import type { BatchId } from '../src/shared/batchInventory.ts';
import type { ProductId } from '../src/shared/catalogue.ts';
import type { UnitId } from '../src/shared/catalogueTaxonomy.ts';
import type { VehicleRefId } from '../src/shared/custodyContracts.ts';
import {
  asDeliveryTripId,
  asDeliveryTripStopId,
  asDispatchManifestLineId,
  DELIVERY_LOCK_SUB_TIER,
} from '../src/shared/deliveryContracts.ts';
import {
  DELIVERY_MANIFEST_GOVERNANCE_VERSION,
  DeliveryManifestErrorCode,
  getManifestRecoveryPlaybook,
  MANIFEST_NON_CLAIMS,
  MANIFEST_RECOVERY_PLAYBOOKS,
  type EvaluateCustodyHandoverInput,
  type EvaluateManifestInput,
  type ManifestRecoveryScenario,
} from '../src/shared/deliveryManifestContracts.ts';
import {
  evaluateCustodyHandoverGovernance,
  evaluateManifestAndLoadSheet,
} from '../src/shared/deliveryManifestValidators.ts';
import { asScaledQuantity } from '../src/shared/quantity.ts';
import type { SalesOrderId, SalesOrderLineId } from '../src/shared/salesOrderContracts.ts';
import { ActorKind, type ActorId, type TenantId } from '../src/shared/security.ts';
import type { CustodianRefId, DispatchManifestId } from '../src/shared/transferContracts.ts';
import type { DriverAssignmentRefId } from '../src/shared/vanLoadPlanningContracts.ts';
import type { WarehouseId } from '../src/shared/warehouse.ts';
import type {
  DispatchReadinessResult,
  HandoverRefId,
  PackingPackageId,
} from '../src/shared/warehousePackingDispatchContracts.ts';
import type { PackStagingWorkflowId } from '../src/shared/warehouseWorkflowContracts.ts';

const TENANT = 'tenant-a' as TenantId;
const OTHER_TENANT = 'tenant-b' as TenantId;
const WH_1 = 'wh-01' as WarehouseId;
const WH_2 = 'wh-02' as WarehouseId;
const TRIP_1 = asDeliveryTripId('trip-1');
const STOP_1 = asDeliveryTripStopId('stop-1');
const MAN_1 = 'man-1' as DispatchManifestId;
const MAN_2 = 'man-2' as DispatchManifestId;
const ML_1 = asDispatchManifestLineId('ml-1');
const ML_2 = asDispatchManifestLineId('ml-2');
const SO_1 = 'so-1' as SalesOrderId;
const SOL_1 = 'sol-1' as SalesOrderLineId;
const PS_1 = 'ps-1' as PackStagingWorkflowId;
const PKG_1 = 'pkg-1' as PackingPackageId;
const PROD_1 = 'prod-1' as ProductId;
const UNIT_CTN = 'unit-ctn' as UnitId;
const UNIT_KG = 'unit-kg' as UnitId;
const BATCH_A = 'batch-a' as BatchId;
const BATCH_B = 'batch-b' as BatchId;
const VEH_1 = 'veh-1' as VehicleRefId;
const CUST_WH = 'cust-wh-1' as CustodianRefId;
const CUST_DRV = 'cust-drv-1' as CustodianRefId;
const ASN_1 = 'asn-1' as DriverAssignmentRefId;
const HO_1 = 'ho-1' as HandoverRefId;
const PROPOSER = 'actor-proposer' as ActorId;
const VERIFIER = 'actor-verifier' as ActorId;
const APPROVER = 'actor-approver' as ActorId;
const RELEASER = 'actor-releaser' as ActorId;
const DRIVER = 'actor-driver' as ActorId;
const HASH_OK = 'c'.repeat(64);
const HASH_ALT = 'd'.repeat(64);
const NOW = '2026-12-27T10:00:00Z';

function makeP7Ready(
  status: 'ready_pending_authorization' | 'blocked' = 'ready_pending_authorization',
): DispatchReadinessResult {
  return {
    readinessStatus: status,
    readyForAuthorizedReview: status === 'ready_pending_authorization',
    blockingCodes: [],
    blockingReasons: status === 'blocked' ? ['Blocked'] : [],
    packStagingId: PS_1,
    salesOrderId: SO_1,
    requestHashSha256: HASH_OK,
    duplicateOrReplayed: false,
    reconciliationRequired: false,
    isDispatchAuthorization: false,
    executesDispatch: false,
    marksDeliveryCompleted: false,
    modifiesStockLedger: false,
    invokesStockLedgerService: false,
    mutatesReservations: false,
    warehousePostingEnabled: false,
  };
}

function makeAssignmentReady() {
  return {
    assignmentRefId: ASN_1,
    tenantId: TENANT,
    tripId: TRIP_1,
    warehouseId: WH_1,
    vehicleRefId: VEH_1,
    driverActorId: DRIVER,
    custodianRefId: CUST_DRV,
    handoverReady: true,
  };
}

function makeManifestInput(
  overrides: Partial<EvaluateManifestInput> = {},
): EvaluateManifestInput {
  return {
    operationId: 'op-man-1',
    requestHashSha256: HASH_OK,
    tenantId: TENANT,
    warehouseId: WH_1,
    tripId: TRIP_1,
    tripStatus: 'assigned',
    manifestId: MAN_1,
    manifestStatus: 'ready_for_handover',
    manifestVersion: 1,
    currentVersion: 1,
    expectedVersion: 1,
    contentDigestSha256: HASH_OK,
    previousManifest: null,
    supersedesManifestId: null,
    amendmentReason: null,
    amendmentHistory: [],
    assignmentReadiness: makeAssignmentReady(),
    sourceReadinessRefs: [
      { packStagingId: PS_1, tenantId: TENANT, result: makeP7Ready() },
    ],
    loadSheet: {
      loadSheetId: 'ls-1',
      manifestId: MAN_1,
      tripId: TRIP_1,
      tenantId: TENANT,
      warehouseId: WH_1,
      manifestVersion: 1,
      status: 'verified',
      preparedByActorId: PROPOSER,
      verifiedByActorId: VERIFIER,
      verifiedAtUtc: NOW,
      isCustodyTransferred: false,
      lines: [
        {
          manifestLineId: ML_1,
          tenantId: TENANT,
          stopId: STOP_1,
          salesOrderId: SO_1,
          salesOrderLineId: SOL_1,
          packStagingId: PS_1,
          packageId: PKG_1,
          handlingUnitId: null,
          productId: PROD_1,
          baseUnitId: UNIT_CTN,
          expectedBaseUnitId: UNIT_CTN,
          batchId: BATCH_A,
          expectedBatchId: BATCH_A,
          expectedQty: asScaledQuantity(10_000n),
          loadedQty: asScaledQuantity(10_000n),
          notLoadedQty: asScaledQuantity(0n),
          discrepancyRef: null,
        },
      ],
    },
    actors: {
      proposerActorId: PROPOSER,
      proposerActorKind: ActorKind.HumanUser,
      verifierActorId: VERIFIER,
      verifierActorKind: ActorKind.HumanUser,
      approverActorId: APPROVER,
      approverActorKind: ActorKind.HumanUser,
    },
    auth: {
      authResolverAvailable: true,
      warehouseAccessVerified: true,
      approvalAuthorityAvailable: true,
      approvalRefId: 'appr-1',
      approvalStatus: 'approved',
    },
    createdAtUtc: NOW,
    ...overrides,
  };
}

function makeHandoverInput(
  overrides: Partial<EvaluateCustodyHandoverInput> = {},
): EvaluateCustodyHandoverInput {
  return {
    handoverRefId: HO_1,
    operationId: 'op-ho-1',
    requestHashSha256: HASH_OK,
    tenantId: TENANT,
    warehouseId: WH_1,
    tripId: TRIP_1,
    tripStatus: 'manifested',
    manifestId: MAN_1,
    manifestStatus: 'ready_for_handover',
    manifestDigestSha256: HASH_OK,
    loadSheetStatus: 'verified',
    currentVersion: 1,
    expectedVersion: 1,
    assignmentReadiness: makeAssignmentReady(),
    fromCustodianRefId: CUST_WH,
    toCustodianRefId: CUST_DRV,
    vehicleRefId: VEH_1,
    requestedOutcome: 'accepted',
    driverAcknowledgementStatus: 'acknowledged',
    acceptanceEvidenceRef: 'sig-ref-001',
    exceptionReason: null,
    lines: [
      {
        manifestLineId: ML_1,
        tenantId: TENANT,
        productId: PROD_1,
        baseUnitId: UNIT_CTN,
        batchId: BATCH_A,
        loadedQty: asScaledQuantity(10_000n),
        acknowledgedQty: asScaledQuantity(10_000n),
        disputedQty: asScaledQuantity(0n),
        unresolvedQty: asScaledQuantity(0n),
        discrepancyRef: null,
      },
    ],
    actors: {
      proposerActorId: PROPOSER,
      proposerActorKind: ActorKind.HumanUser,
      verifierActorId: VERIFIER,
      verifierActorKind: ActorKind.HumanUser,
      approverActorId: APPROVER,
      approverActorKind: ActorKind.HumanUser,
      releasingActorId: RELEASER,
      releasingActorKind: ActorKind.HumanUser,
      receivingDriverActorId: DRIVER,
      receivingDriverActorKind: ActorKind.HumanUser,
    },
    auth: {
      authResolverAvailable: true,
      warehouseAccessVerified: true,
      approvalAuthorityAvailable: true,
      approvalRefId: 'appr-1',
      approvalStatus: 'approved',
    },
    occurredAtUtc: NOW,
    ...overrides,
  };
}

describe('P8.09 — Dispatch Manifest, Load Sheet & Custody Handover', () => {
  it('validates manifest load sheet and custody handover proposal cleanly with all separation non-claims preserved', () => {
    const man = evaluateManifestAndLoadSheet(makeManifestInput());
    assert.equal(man.allowed, true);
    assert.equal(man.governanceVersion, DELIVERY_MANIFEST_GOVERNANCE_VERSION);
    assert.equal(man.lockSubTier, DELIVERY_LOCK_SUB_TIER);
    assert.equal(man.stage, 'load_verified');
    assert.equal(man.loadConservationBalanced, true);
    assert.equal(man.manifestPreparedImpliesLoadVerified, false);
    assert.equal(man.loadVerifiedImpliesCustodyTransferred, false);
    assert.equal(man.handoverProposalImpliesAuthorizedHandover, false);
    assert.equal(man.acknowledgementImpliesLiveAuthVerified, false);
    assert.equal(man.executesCustodyTransfer, false);
    assert.equal(man.modifiesStockLedger, false);
    assert.equal(man.mutatesReservations, false);
    assert.equal(man.enablesWarehousePosting, false);
    assert.equal(Object.isFrozen(man), true);
    assert.equal(MANIFEST_NON_CLAIMS.executesCustodyTransfer, false);

    const ho = evaluateCustodyHandoverGovernance(makeHandoverInput());
    assert.equal(ho.allowed, true);
    assert.equal(ho.evaluationStatus, 'handover_proposal_valid');
    assert.equal(ho.handoverConservationBalanced, true);
    assert.equal(ho.requiresServerSideAuthorization, true);
    assert.equal(ho.handoverProposalImpliesAuthorizedHandover, false);
    assert.equal(ho.acknowledgementImpliesLiveAuthVerified, false);
    assert.equal(ho.executesCustodyTransfer, false);
    assert.equal(ho.enablesWarehousePosting, false);
  });

  it('rejects cross-tenant refs, missing/blocked P7 readiness, duplicate lines, unit/batch mismatch, load conservation breach, and contradictory verification', () => {
    const base = makeManifestInput();
    const bad = evaluateManifestAndLoadSheet({
      ...base,
      sourceReadinessRefs: [
        { packStagingId: PS_1, tenantId: OTHER_TENANT, result: makeP7Ready('blocked') },
      ],
      loadSheet: {
        ...base.loadSheet,
        warehouseId: WH_2,
        verifiedByActorId: PROPOSER,
        lines: [
          base.loadSheet.lines[0],
          {
            ...base.loadSheet.lines[0],
            manifestLineId: ML_1,
            baseUnitId: UNIT_KG,
            batchId: BATCH_B,
            loadedQty: asScaledQuantity(7_000n),
            notLoadedQty: asScaledQuantity(1_000n),
            discrepancyRef: null,
          },
        ],
      },
      tripStatus: 'closed',
    });

    assert.equal(bad.allowed, false);
    assert.equal(bad.loadConservationBalanced, false);
    assert.ok(bad.issues.some((i) => i.code === DeliveryManifestErrorCode.CrossTenantMismatch));
    assert.ok(bad.issues.some((i) => i.code === DeliveryManifestErrorCode.WarehouseMismatch));
    assert.ok(bad.issues.some((i) => i.code === DeliveryManifestErrorCode.TerminalTripForbidden));
    assert.ok(bad.issues.some((i) => i.code === DeliveryManifestErrorCode.DuplicateLine));
    assert.ok(bad.issues.some((i) => i.code === DeliveryManifestErrorCode.UnitOrBatchMismatch));
    assert.ok(bad.issues.some((i) => i.code === DeliveryManifestErrorCode.LoadConservationViolation));
    assert.ok(bad.issues.some((i) => i.code === DeliveryManifestErrorCode.LoadDiscrepancyUnexplained));
    assert.ok(bad.issues.some((i) => i.code === DeliveryManifestErrorCode.LoadVerificationContradictory));
    assert.ok(bad.issues.some((i) => i.code === DeliveryManifestErrorCode.SodViolation));

    const noReadiness = evaluateManifestAndLoadSheet(
      makeManifestInput({ sourceReadinessRefs: [], assignmentReadiness: null }),
    );
    assert.ok(noReadiness.issues.some((i) => i.code === DeliveryManifestErrorCode.DispatchReadinessMissing));
    assert.ok(noReadiness.issues.some((i) => i.code === DeliveryManifestErrorCode.AssignmentNotReady));
  });

  it('enforces immutable post-handover/post-verification amendments, history preservation, stale versions, and idempotency', () => {
    const blockedAmend = evaluateManifestAndLoadSheet(
      makeManifestInput({
        manifestId: MAN_1,
        previousManifest: {
          manifestId: MAN_1,
          manifestVersion: 1,
          status: 'handed_over',
          loadSheetStatus: 'verified',
        },
        supersedesManifestId: null,
        manifestVersion: 1,
        amendmentReason: '',
        expectedVersion: 9,
        priorOperationHashes: new Map([['op-man-1', HASH_ALT]]),
      }),
    );
    assert.equal(blockedAmend.allowed, false);
    assert.ok(blockedAmend.issues.some((i) => i.code === DeliveryManifestErrorCode.AmendmentImmutable));
    assert.ok(blockedAmend.issues.some((i) => i.code === DeliveryManifestErrorCode.AmendmentHistoryInvalid));
    assert.ok(blockedAmend.issues.some((i) => i.code === DeliveryManifestErrorCode.AmendmentReasonRequired));
    assert.ok(blockedAmend.issues.some((i) => i.code === DeliveryManifestErrorCode.StaleVersion));
    assert.ok(blockedAmend.issues.some((i) => i.code === DeliveryManifestErrorCode.IdempotencyPayloadConflict));

    const baseForAmend = makeManifestInput();
    const validAmend = evaluateManifestAndLoadSheet({
      ...baseForAmend,
      manifestId: MAN_2,
      manifestVersion: 2,
      supersedesManifestId: MAN_1,
      amendmentReason: 'Adjusted pre-handover package count',
      previousManifest: {
        manifestId: MAN_1,
        manifestVersion: 1,
        status: 'pending_warehouse_ready',
        loadSheetStatus: 'verified',
      },
      loadSheet: {
        ...baseForAmend.loadSheet,
        manifestId: MAN_2,
        manifestVersion: 2,
      },
    });
    assert.equal(validAmend.allowed, true);
    assert.equal(validAmend.preservedHistory.length, 1);
    assert.equal(validAmend.preservedHistory[0]?.manifestId, MAN_1);

    const replay = evaluateManifestAndLoadSheet(
      makeManifestInput({ priorOperationHashes: new Map([['op-man-1', HASH_OK]]) }),
    );
    assert.equal(replay.allowed, false);
    assert.equal(replay.idempotentReplay, true);
    assert.ok(replay.issues.some((i) => i.code === DeliveryManifestErrorCode.DuplicateOperation));
  });

  it('enforces handover conservation, conflicting acknowledgements, missing auth, untrusted claims, 5-role SoD, NO_AI, and interrupted/partial outcomes', () => {
    const badHo = evaluateCustodyHandoverGovernance(
      makeHandoverInput({
        requestedOutcome: 'accepted',
        driverAcknowledgementStatus: 'rejected',
        acceptanceEvidenceRef: null,
        fromCustodianRefId: VEH_1 as unknown as CustodianRefId,
        actors: {
          proposerActorId: PROPOSER,
          proposerActorKind: ActorKind.AiAgent,
          verifierActorId: DRIVER,
          verifierActorKind: ActorKind.HumanUser,
          approverActorId: PROPOSER,
          approverActorKind: ActorKind.HumanUser,
          releasingActorId: DRIVER,
          releasingActorKind: ActorKind.HumanUser,
          receivingDriverActorId: DRIVER,
          receivingDriverActorKind: ActorKind.HumanUser,
        },
        auth: {
          authResolverAvailable: false,
          warehouseAccessVerified: false,
          approvalAuthorityAvailable: false,
          approvalRefId: null,
          approvalStatus: 'not_provided',
          untrustedClientClaims: { bypassSod: true },
        },
        lines: [
          {
            manifestLineId: ML_1,
            tenantId: TENANT,
            productId: PROD_1,
            baseUnitId: UNIT_CTN,
            batchId: BATCH_A,
            loadedQty: asScaledQuantity(10_000n),
            acknowledgedQty: asScaledQuantity(8_000n),
            disputedQty: asScaledQuantity(1_000n),
            unresolvedQty: asScaledQuantity(0n),
            discrepancyRef: null,
          },
          {
            manifestLineId: ML_2,
            tenantId: OTHER_TENANT,
            productId: PROD_1,
            baseUnitId: UNIT_CTN,
            batchId: BATCH_A,
            loadedQty: asScaledQuantity(10_000n),
            acknowledgedQty: asScaledQuantity(10_000n),
            disputedQty: asScaledQuantity(0n),
            unresolvedQty: asScaledQuantity(0n),
            discrepancyRef: null,
          },
        ],
        requestedAuthorityClaims: { postsInventory: true },
      }),
    );

    assert.equal(badHo.allowed, false);
    assert.equal(badHo.handoverConservationBalanced, false);
    assert.ok(badHo.issues.some((i) => i.code === DeliveryManifestErrorCode.AcknowledgementConflict));
    assert.ok(badHo.issues.some((i) => i.code === DeliveryManifestErrorCode.HandoverEvidenceMissing));
    assert.ok(badHo.issues.some((i) => i.code === DeliveryManifestErrorCode.VehicleAsCustodian));
    assert.ok(badHo.issues.some((i) => i.code === DeliveryManifestErrorCode.AiActorForbidden));
    assert.ok(badHo.issues.some((i) => i.code === DeliveryManifestErrorCode.SodViolation));
    assert.ok(badHo.issues.some((i) => i.code === DeliveryManifestErrorCode.AuthUnavailable));
    assert.ok(badHo.issues.some((i) => i.code === DeliveryManifestErrorCode.WarehouseAccessUnavailable));
    assert.ok(badHo.issues.some((i) => i.code === DeliveryManifestErrorCode.UntrustedAuthClaim));
    assert.ok(badHo.issues.some((i) => i.code === DeliveryManifestErrorCode.HandoverConservationViolation));
    assert.ok(badHo.issues.some((i) => i.code === DeliveryManifestErrorCode.LoadDiscrepancyUnexplained));
    assert.ok(badHo.issues.some((i) => i.code === DeliveryManifestErrorCode.CrossTenantMismatch));
    assert.ok(badHo.issues.some((i) => i.code === DeliveryManifestErrorCode.NonClaimBoundaryBreach));

    const interrupted = evaluateCustodyHandoverGovernance(
      makeHandoverInput({
        requestedOutcome: 'ambiguous_pending_reconciliation',
        driverAcknowledgementStatus: 'interrupted',
        exceptionReason: 'Network dropped mid-dock acknowledgement',
      }),
    );
    assert.equal(interrupted.allowed, true);
    assert.equal(interrupted.evaluationStatus, 'interrupted_pending_reconciliation');

    const partial = evaluateCustodyHandoverGovernance(
      makeHandoverInput({
        requestedOutcome: 'partial_exception',
        driverAcknowledgementStatus: 'disputed',
        exceptionReason: '1 carton damaged at dock',
        lines: [
          {
            manifestLineId: ML_1,
            tenantId: TENANT,
            productId: PROD_1,
            baseUnitId: UNIT_CTN,
            batchId: BATCH_A,
            loadedQty: asScaledQuantity(10_000n),
            acknowledgedQty: asScaledQuantity(9_000n),
            disputedQty: asScaledQuantity(1_000n),
            unresolvedQty: asScaledQuantity(0n),
            discrepancyRef: 'disc-001',
          },
        ],
      }),
    );
    assert.equal(partial.allowed, true);
    assert.equal(partial.evaluationStatus, 'disputed');
  });

  it('exposes all 9 immutable recovery playbooks, preserves input immutability, is deterministic, and passes static purity scan', () => {
    const scenarios = Object.keys(MANIFEST_RECOVERY_PLAYBOOKS) as ManifestRecoveryScenario[];
    assert.equal(scenarios.length, 9);
    for (const s of scenarios) {
      const pb = getManifestRecoveryPlaybook(s);
      assert.equal(pb.preservesHistory, true);
      assert.equal(pb.overwritesPriorManifest, false);
      assert.equal(pb.autoAuthorizesHandover, false);
    }

    const input = makeHandoverInput();
    const before = JSON.stringify(input, (_k, v) => (typeof v === 'bigint' ? v.toString() : v));
    const r1 = evaluateCustodyHandoverGovernance(input);
    const r2 = evaluateCustodyHandoverGovernance(input);
    assert.equal(JSON.stringify(input, (_k, v) => (typeof v === 'bigint' ? v.toString() : v)), before);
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
      'src/shared/deliveryManifestContracts.ts',
      'src/shared/deliveryManifestValidators.ts',
    ]) {
      const src = fs.readFileSync(file, 'utf8');
      const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
      for (const tok of forbidden) {
        assert.equal(code.includes(tok), false, `Forbidden token "${tok}" found in ${file}`);
      }
    }
  });
});
