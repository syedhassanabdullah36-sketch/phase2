import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';

import { asBatchId } from '../src/shared/batchInventory.ts';
import { asProductId } from '../src/shared/catalogue.ts';
import { asUnitId } from '../src/shared/catalogueTaxonomy.ts';
import { INVENTORY_PERMISSIONS, InventoryReferenceType } from '../src/shared/inventory.ts';
import {
  ActorKind,
  type ActorId,
  type AuthPrincipal,
  type TenantContext,
  type TenantId,
} from '../src/shared/security.ts';
import type { WarehouseAccessGrant } from '../src/shared/securityTenantIsolationContracts.ts';
import { WAREHOUSE_PERMISSIONS, asWarehouseId } from '../src/shared/warehouse.ts';
import {
  CycleCountErrorCode,
  UNRESOLVED_CYCLE_COUNT_POLICY_DECISIONS,
  WAREHOUSE_CYCLE_COUNT_NON_CLAIMS,
  asAdjustmentProposalId,
  asCountEvidenceId,
  asCycleCountPlanId,
  asCycleCountSessionId,
  asOfflineCountSubmissionId,
  asVarianceCaseId,
  type CountEvidenceSubmission,
  type CycleCountBucketSnapshotRef,
  type CycleCountExpectedLineRef,
  type CycleCountSessionRef,
  type VarianceInvestigationEvidenceRecord,
} from '../src/shared/warehouseCycleCountContracts.ts';
import {
  WarehouseLocationStatus,
  WarehouseLocationStorageClass,
  WarehouseLocationType,
  asWarehouseLocationId,
  type WarehouseLocationRecord,
} from '../src/shared/warehouseLocationContracts.ts';
import type {
  DurableIdempotencyRecord,
  IdempotencyPersistencePort,
} from '../src/shared/warehouseReliabilityContracts.ts';
import {
  CountInspectionWorkflowStatus,
  asCountWorkflowId,
} from '../src/shared/warehouseWorkflowContracts.ts';
import {
  buildBlindSafeCountSheetView,
  classifyCycleCountVariances,
  evaluateAdjustmentProposal,
  evaluateCountEvidenceSubmission,
  inspectCycleCountGovernanceReadiness,
  validateCycleCountBucketNoDoubleCount,
} from '../server/warehouse/cycleCountGovernance.ts';
import { UnavailableDurableIdempotencyAdapter } from '../server/warehouse/reliabilityFoundation.ts';

const TENANT_A: TenantId = 'tenant-a';
const TENANT_B: TenantId = 'tenant-b';
const WH_1 = asWarehouseId('wh-1');
const WH_2 = asWarehouseId('wh-2');
const LOC_A = asWarehouseLocationId('loc-a1');
const LOC_GROUP = asWarehouseLocationId('loc-zone-1');
const PROD_1 = asProductId('prod-rice-5kg');
const PROD_2 = asProductId('prod-oil-1l');
const BATCH_1 = asBatchId('batch-2026-01');
const BATCH_2 = asBatchId('batch-2026-02');
const UNIT_EA = asUnitId('unit-ea');
const ACTOR_COUNTER: ActorId = 'actor-counter-1';
const ACTOR_RECOUNTER: ActorId = 'actor-counter-2';
const ACTOR_INVESTIGATOR: ActorId = 'actor-investigator-1';
const ACTOR_APPROVER: ActorId = 'actor-approver-1';
const ACTOR_AI: ActorId = 'actor-ai-1';

function makeTenantContext(tenantId = TENANT_A, source: TenantContext['source'] = 'auth_token'): TenantContext {
  return {
    tenantId,
    source,
    isolationMode: 'strict_row_scoped',
  };
}

function makePrincipal(
  actorId: ActorId,
  permissions: AuthPrincipal['permissions'],
  actorKind: ActorKind = ActorKind.HumanUser,
  tenantId = TENANT_A,
): AuthPrincipal {
  return {
    tenantId,
    actorId,
    actorKind,
    roleIds: ['role-wh'],
    permissions,
  };
}

function makeGrant(allowedWarehouseIds = [WH_1], tenantId = TENANT_A): WarehouseAccessGrant {
  return {
    tenantId,
    status: 'explicit_allowlist',
    source: 'server_verified_allowlist',
    allowedWarehouseIds,
    isPersisted: false,
    grantsWarehouseAccessByDefault: false,
  };
}

function makeLocation(overrides?: {
  locationId?: ReturnType<typeof asWarehouseLocationId>;
  warehouseId?: ReturnType<typeof asWarehouseId>;
  tenantId?: TenantId;
  type?: WarehouseLocationType;
  status?: WarehouseLocationStatus;
}): WarehouseLocationRecord {
  return {
    contractVersion: 'p7.03.v1',
    identity: {
      tenantId: overrides?.tenantId ?? TENANT_A,
      warehouseId: overrides?.warehouseId ?? WH_1,
      locationId: overrides?.locationId ?? LOC_A,
      code: 'A-01-01',
      name: 'Bin A-01-01',
      type: overrides?.type ?? WarehouseLocationType.Storage,
      storageClass: WarehouseLocationStorageClass.Ambient,
    },
    hierarchy: {
      parentLocationId: null,
      zoneLabel: null,
      aisleLabel: null,
      rackLabel: null,
      shelfLabel: null,
      binLabel: '01',
    },
    capacity: {
      maxUnitsScaled: null,
      maxWeightGrams: null,
      maxCartons: null,
    },
    lifecycle: {
      status: overrides?.status ?? WarehouseLocationStatus.Active,
      version: 1,
      createdAtUtc: '2026-12-01T00:00:00Z',
      updatedAtUtc: '2026-12-01T00:00:00Z',
      updatedByActorId: ACTOR_APPROVER,
      lastStatusReason: null,
    },
    ownership: {
      ownsStockQuantities: false,
      isInventoryLedger: false,
      isReservationAuthority: false,
      enablesWarehousePosting: false,
      aiAuthorityLevel: 'NO_AI',
    },
  } as unknown as WarehouseLocationRecord;
}

function makeBucket(overrides?: Partial<CycleCountBucketSnapshotRef>): CycleCountBucketSnapshotRef {
  return {
    totalOnHandQtyScaled: '100000',
    availableQtyScaled: '50000',
    reservedQtyScaled: '30000',
    allocatedQtyScaled: '20000',
    pickedQtyScaled: '10000',
    stagedQtyScaled: '5000',
    inTransitQtyScaled: '15000',
    quarantinedQtyScaled: '12000',
    damagedQtyScaled: '8000',
    overlapFlagDetected: false,
    ...overrides,
  };
}

function makeSession(overrides?: Partial<CycleCountSessionRef>): CycleCountSessionRef {
  return {
    sessionId: asCycleCountSessionId('cc-sess-1'),
    planId: asCycleCountPlanId('cc-plan-1'),
    countWorkflowId: asCountWorkflowId('wf-cnt-1'),
    status: CountInspectionWorkflowStatus.Counting,
    tenantId: TENANT_A,
    warehouseId: WH_1,
    scopeLevel: 'warehouse',
    targetLocationId: null,
    targetProductId: null,
    targetBatchId: null,
    blindCount: true,
    expectedSnapshotId: 'snap-2026-12-27-01',
    expectedSnapshotVersion: 7,
    expectedSnapshotAsOfUtc: '2026-12-27T05:00:00Z',
    requireRecountSod: true,
    ...overrides,
  };
}

function makeExpectedLine(overrides?: Partial<CycleCountExpectedLineRef>): CycleCountExpectedLineRef {
  return {
    lineKey: 'line-001',
    warehouseId: WH_1,
    locationId: LOC_A,
    productId: PROD_1,
    batchId: BATCH_1,
    baseUnitId: UNIT_EA,
    expectedQtyScaled: '100000',
    bucketSnapshot: makeBucket(),
    ...overrides,
  };
}

function makeSubmission(overrides?: Partial<CountEvidenceSubmission>): CountEvidenceSubmission {
  return {
    evidenceId: asCountEvidenceId('ev-1'),
    offlineSubmissionId: null,
    sessionId: asCycleCountSessionId('cc-sess-1'),
    idempotencyKey: 'idem-cc-1',
    operationId: 'op-cc-1',
    countRound: 1,
    lineKey: 'line-001',
    warehouseId: WH_1,
    locationId: LOC_A,
    productId: PROD_1,
    batchId: BATCH_1,
    handlingUnitId: null,
    baseUnitId: UNIT_EA,
    countedQtyScaled: '95000',
    countedByActorId: ACTOR_COUNTER,
    countedAtUtc: '2026-12-27T05:10:00Z',
    isRecount: false,
    isOfflineCaptured: false,
    priorRoundEvidenceId: null,
    overridePreviousRound: false,
    overrideApprovalRefId: null,
    notes: 'Counted sealed cartons.',
    ...overrides,
  };
}

function makeInvestigation(overrides?: Partial<VarianceInvestigationEvidenceRecord>): VarianceInvestigationEvidenceRecord {
  return {
    investigationId: 'inv-1',
    varianceCaseId: asVarianceCaseId('var-case-1'),
    sessionId: asCycleCountSessionId('cc-sess-1'),
    productId: PROD_1,
    batchId: BATCH_1,
    investigatedByActorId: ACTOR_INVESTIGATOR,
    investigatedAtUtc: '2026-12-27T05:20:00Z',
    rootCauseCode: 'PICKING_MISCOUNT',
    findingsSummary: 'Verified 5 units short on shelf A-01-01.',
    evidenceRefId: 'doc-photo-01',
    ...overrides,
  };
}

class FakeDurableIdempotencyAdapter implements IdempotencyPersistencePort {
  public readonly adapterKind = 'test_double' as const;
  public readonly durable = true;
  public readonly crossProcessSafe = true;
  public readonly realPostgresVerified = false;
  private readonly records = new Map<string, DurableIdempotencyRecord>();

  public async lookup(tenantId: string, operationType: string, idempotencyKey: string) {
    const rec = this.records.get(`${tenantId}::${operationType}::${idempotencyKey}`);
    return rec ? ({ status: 'found', record: rec } as const) : ({ status: 'not_found' } as const);
  }

  public seed(rec: DurableIdempotencyRecord) {
    this.records.set(`${rec.tenantId}::${rec.operationType}::${rec.idempotencyKey}`, rec);
  }
}

describe('P7.14 — Cycle Counting, Variance Investigation & Adjustment Governance', () => {
  it('enforces all-7-bucket anti-double-counting and subset hierarchy invariants', () => {
    const valid = validateCycleCountBucketNoDoubleCount(makeBucket());
    assert.equal(valid.valid, true);
    assert.equal(valid.parsed?.inTransit, 15000n);
    assert.equal(valid.parsed?.totalOnHand, 100000n);

    // Overlap flag rejected
    const overlap = validateCycleCountBucketNoDoubleCount(makeBucket({ overlapFlagDetected: true }));
    assert.equal(overlap.valid, false);
    assert.equal(overlap.code, CycleCountErrorCode.BucketDoubleCount);

    // Disjoint on-hand sum mismatch (e.g., inTransit erroneously included)
    const doubleCount = validateCycleCountBucketNoDoubleCount(makeBucket({ availableQtyScaled: '65000' }));
    assert.equal(doubleCount.valid, false);
    assert.equal(doubleCount.code, CycleCountErrorCode.BucketDoubleCount);

    // Subset hierarchy inversions: allocated > reserved, picked > allocated, staged > picked
    assert.equal(
      validateCycleCountBucketNoDoubleCount(makeBucket({ allocatedQtyScaled: '35000' })).code,
      CycleCountErrorCode.BucketDoubleCount,
    );
    assert.equal(
      validateCycleCountBucketNoDoubleCount(makeBucket({ pickedQtyScaled: '25000' })).code,
      CycleCountErrorCode.BucketDoubleCount,
    );
    assert.equal(
      validateCycleCountBucketNoDoubleCount(makeBucket({ stagedQtyScaled: '12000' })).code,
      CycleCountErrorCode.BucketDoubleCount,
    );

    // Beyond signed 64-bit MAX_INVENTORY_SCALED_QUANTITY rejected
    assert.equal(
      validateCycleCountBucketNoDoubleCount(makeBucket({ totalOnHandQtyScaled: '9999999999999999999999' })).code,
      CycleCountErrorCode.QuantityOutOfRange,
    );
  });

  it('enforces blind-count governance without exposing expected quantities', () => {
    const blindSession = makeSession({ blindCount: true });
    const lines = [makeExpectedLine({ lineKey: 'line-002' }), makeExpectedLine({ lineKey: 'line-001' })];

    const blocked = buildBlindSafeCountSheetView({
      session: blindSession,
      expectedLines: lines,
      requestExpectedQuantities: true,
    });
    assert.equal(blocked.ok, false);
    assert.equal(blocked.code, CycleCountErrorCode.BlindCountExposureForbidden);
    assert.equal(blocked.expectedQtyExposed, false);

    const safeBlind = buildBlindSafeCountSheetView({
      session: blindSession,
      expectedLines: lines,
      requestExpectedQuantities: false,
    });
    assert.equal(safeBlind.ok, true);
    assert.equal(safeBlind.expectedQtyExposed, false);
    assert.equal(safeBlind.lines[0].lineKey, 'line-001');
    assert.equal(safeBlind.lines[0].expectedQtyScaled, null);
    assert.equal(safeBlind.lines[1].expectedQtyScaled, null);
    assert.equal(Object.isFrozen(safeBlind), true);

    const nonBlind = buildBlindSafeCountSheetView({
      session: makeSession({ blindCount: false }),
      expectedLines: lines,
      requestExpectedQuantities: true,
    });
    assert.equal(nonBlind.ok, true);
    assert.equal(nonBlind.expectedQtyExposed, true);
    assert.equal(nonBlind.lines[0].expectedQtyScaled, '100000');
  });

  it('governs evidence submission, offline replay, duplicates, conflicts, recounts, SoD, and durable idempotency', async () => {
    const durable = new FakeDurableIdempotencyAdapter();
    const counter = makePrincipal(ACTOR_COUNTER, [WAREHOUSE_PERMISSIONS.UPDATE]);
    const recounter = makePrincipal(ACTOR_RECOUNTER, [WAREHOUSE_PERMISSIONS.UPDATE]);

    // Fails closed without durable idempotency
    const noDb = await evaluateCountEvidenceSubmission(
      {
        tenantContext: makeTenantContext(),
        principal: counter,
        warehouseAccessGrant: makeGrant(),
        targetTenantId: TENANT_A,
        session: makeSession(),
        location: makeLocation(),
        submission: makeSubmission(),
        existingSubmissions: [],
        maxRecountRounds: 3,
      },
      new UnavailableDurableIdempotencyAdapter(),
    );
    assert.equal(noDb.allowed, false);
    assert.equal(noDb.code, CycleCountErrorCode.PersistenceUnavailable);

    // Accepts valid round-1 offline submission with durable idempotency
    const offSub = makeSubmission({
      evidenceId: asCountEvidenceId('ev-off-1'),
      isOfflineCaptured: true,
      offlineSubmissionId: asOfflineCountSubmissionId('off-uuid-001'),
    });
    const ok1 = await evaluateCountEvidenceSubmission(
      {
        tenantContext: makeTenantContext(),
        principal: counter,
        warehouseAccessGrant: makeGrant(),
        targetTenantId: TENANT_A,
        session: makeSession(),
        location: makeLocation(),
        submission: offSub,
        existingSubmissions: [],
        maxRecountRounds: 3,
      },
      durable,
    );
    assert.equal(ok1.allowed, true);
    assert.equal(ok1.mutatesInventoryDirectly, false);
    assert.equal(ok1.warehousePostingEnabled, false);

    // Rejects offline submission missing offlineSubmissionId
    const missingOfflineId = await evaluateCountEvidenceSubmission(
      {
        tenantContext: makeTenantContext(),
        principal: counter,
        warehouseAccessGrant: makeGrant(),
        targetTenantId: TENANT_A,
        session: makeSession(),
        location: makeLocation(),
        submission: makeSubmission({ evidenceId: asCountEvidenceId('ev-off-2'), isOfflineCaptured: true, offlineSubmissionId: null }),
        existingSubmissions: [],
        maxRecountRounds: 3,
      },
      durable,
    );
    assert.equal(missingOfflineId.allowed, false);
    assert.equal(missingOfflineId.code, CycleCountErrorCode.MalformedInput);

    // Rejects duplicate offline replay
    const replay = await evaluateCountEvidenceSubmission(
      {
        tenantContext: makeTenantContext(),
        principal: counter,
        warehouseAccessGrant: makeGrant(),
        targetTenantId: TENANT_A,
        session: makeSession(),
        location: makeLocation(),
        submission: makeSubmission({ evidenceId: asCountEvidenceId('ev-off-dup'), offlineSubmissionId: asOfflineCountSubmissionId('off-uuid-001'), isOfflineCaptured: true }),
        existingSubmissions: [offSub],
        maxRecountRounds: 3,
      },
      durable,
    );
    assert.equal(replay.allowed, false);
    assert.equal(replay.code, CycleCountErrorCode.DuplicateCountSubmission);

    // Rejects conflicting round-1 submission
    const conflict = await evaluateCountEvidenceSubmission(
      {
        tenantContext: makeTenantContext(),
        principal: recounter,
        warehouseAccessGrant: makeGrant(),
        targetTenantId: TENANT_A,
        session: makeSession(),
        location: makeLocation(),
        submission: makeSubmission({ evidenceId: asCountEvidenceId('ev-conflict'), countedByActorId: ACTOR_RECOUNTER, countedQtyScaled: '99000' }),
        existingSubmissions: [offSub],
        maxRecountRounds: 3,
      },
      durable,
    );
    assert.equal(conflict.allowed, false);
    assert.equal(conflict.code, CycleCountErrorCode.ConflictingCountSubmission);

    // Rejects Group location
    const groupLoc = await evaluateCountEvidenceSubmission(
      {
        tenantContext: makeTenantContext(),
        principal: counter,
        warehouseAccessGrant: makeGrant(),
        targetTenantId: TENANT_A,
        session: makeSession(),
        location: makeLocation({ type: WarehouseLocationType.Group, locationId: LOC_GROUP }),
        submission: makeSubmission({ locationId: LOC_GROUP }),
        existingSubmissions: [],
        maxRecountRounds: 3,
      },
      durable,
    );
    assert.equal(groupLoc.allowed, false);
    assert.equal(groupLoc.code, CycleCountErrorCode.LocationIneligible);

    // Rejects same-actor recount under requireRecountSod
    const sameActorRecount = await evaluateCountEvidenceSubmission(
      {
        tenantContext: makeTenantContext(),
        principal: counter,
        warehouseAccessGrant: makeGrant(),
        targetTenantId: TENANT_A,
        session: makeSession({ requireRecountSod: true }),
        location: makeLocation(),
        submission: makeSubmission({
          evidenceId: asCountEvidenceId('ev-r2-bad'),
          countRound: 2,
          isRecount: true,
          priorRoundEvidenceId: offSub.evidenceId,
          countedQtyScaled: '96000',
        }),
        existingSubmissions: [offSub],
        maxRecountRounds: 3,
      },
      durable,
    );
    assert.equal(sameActorRecount.allowed, false);
    assert.equal(sameActorRecount.code, CycleCountErrorCode.SodViolation);

    // Rejects unauthorized overridePreviousRound without approvalRefId
    const badOverride = await evaluateCountEvidenceSubmission(
      {
        tenantContext: makeTenantContext(),
        principal: recounter,
        warehouseAccessGrant: makeGrant(),
        targetTenantId: TENANT_A,
        session: makeSession({ requireRecountSod: true }),
        location: makeLocation(),
        submission: makeSubmission({
          evidenceId: asCountEvidenceId('ev-r2-ovr'),
          countRound: 2,
          isRecount: true,
          priorRoundEvidenceId: offSub.evidenceId,
          countedByActorId: ACTOR_RECOUNTER,
          overridePreviousRound: true,
          overrideApprovalRefId: null,
        }),
        existingSubmissions: [offSub],
        maxRecountRounds: 3,
      },
      durable,
    );
    assert.equal(badOverride.allowed, false);
    assert.equal(badOverride.code, CycleCountErrorCode.UnauthorizedRecountOverride);

    // Accepts valid different-actor recount
    const okRecount = await evaluateCountEvidenceSubmission(
      {
        tenantContext: makeTenantContext(),
        principal: recounter,
        warehouseAccessGrant: makeGrant(),
        targetTenantId: TENANT_A,
        session: makeSession({ requireRecountSod: true }),
        location: makeLocation(),
        submission: makeSubmission({
          evidenceId: asCountEvidenceId('ev-r2-ok'),
          idempotencyKey: 'idem-cc-r2',
          countRound: 2,
          isRecount: true,
          priorRoundEvidenceId: offSub.evidenceId,
          countedByActorId: ACTOR_RECOUNTER,
          countedQtyScaled: '95000',
        }),
        existingSubmissions: [offSub],
        maxRecountRounds: 3,
      },
      durable,
    );
    assert.equal(okRecount.allowed, true);
    assert.equal(okRecount.isRecount, true);
    assert.equal(okRecount.countRound, 2);

    // Blocks blind retry when priorAttemptAmbiguous is true
    const ambig = await evaluateCountEvidenceSubmission(
      {
        tenantContext: makeTenantContext(),
        principal: counter,
        warehouseAccessGrant: makeGrant(),
        targetTenantId: TENANT_A,
        session: makeSession(),
        location: makeLocation(),
        submission: makeSubmission(),
        existingSubmissions: [],
        maxRecountRounds: 3,
        priorAttemptAmbiguous: true,
      },
      durable,
    );
    assert.equal(ambig.allowed, false);
    assert.equal(ambig.code, CycleCountErrorCode.ReconciliationRequired);
    assert.equal(ambig.reconciliationRequired, true);
    assert.equal(ambig.blindRetryPermitted, false);
  });

  it('detects stale snapshots/concurrent changes and classifies all 7 variance kinds deterministically', () => {
    const reader = makePrincipal(ACTOR_INVESTIGATOR, [INVENTORY_PERMISSIONS.READ]);
    const baseReq = {
      tenantContext: makeTenantContext(),
      principal: reader,
      warehouseAccessGrant: makeGrant(),
      targetTenantId: TENANT_A,
      session: makeSession(),
      currentInventorySnapshotId: 'snap-2026-12-27-01',
      currentInventoryVersion: 7,
      concurrentMovementDetected: false,
      snapshotStale: false,
    };

    // Stale snapshot version
    const stale = classifyCycleCountVariances({
      ...baseReq,
      currentInventoryVersion: 8,
      expectedLines: [],
      submissions: [],
    });
    assert.equal(stale.ok, false);
    assert.equal(stale.code, CycleCountErrorCode.StaleSnapshot);
    assert.equal(stale.staleSnapshotDetected, true);

    // Concurrent inventory movement
    const concurrent = classifyCycleCountVariances({
      ...baseReq,
      concurrentMovementDetected: true,
      expectedLines: [],
      submissions: [],
    });
    assert.equal(concurrent.ok, false);
    assert.equal(concurrent.code, CycleCountErrorCode.ConcurrentInventoryChange);
    assert.equal(concurrent.concurrentChangeDetected, true);

    // All 7 classifications in deterministic ASCII order
    const classified = classifyCycleCountVariances({
      ...baseReq,
      expectedLines: [
        makeExpectedLine({ lineKey: 'l1-exact', expectedQtyScaled: '100000' }),
        makeExpectedLine({ lineKey: 'l2-short', expectedQtyScaled: '100000' }),
        makeExpectedLine({ lineKey: 'l3-surplus', expectedQtyScaled: '100000' }),
        makeExpectedLine({ lineKey: 'l4-mismatch', expectedQtyScaled: '100000', productId: PROD_1 }),
        makeExpectedLine({ lineKey: 'l5-missing-batch', expectedQtyScaled: '100000', batchId: BATCH_1 }),
        makeExpectedLine({ lineKey: 'l7-conflict', expectedQtyScaled: '100000' }),
      ],
      submissions: [
        makeSubmission({ evidenceId: asCountEvidenceId('e1'), lineKey: 'l1-exact', countedQtyScaled: '100000' }),
        makeSubmission({ evidenceId: asCountEvidenceId('e2'), lineKey: 'l2-short', countedQtyScaled: '92500' }),
        makeSubmission({ evidenceId: asCountEvidenceId('e3'), lineKey: 'l3-surplus', countedQtyScaled: '105000' }),
        makeSubmission({ evidenceId: asCountEvidenceId('e4'), lineKey: 'l4-mismatch', productId: PROD_2, countedQtyScaled: '100000' }),
        makeSubmission({ evidenceId: asCountEvidenceId('e6'), lineKey: 'l6-unexpected-batch', batchId: BATCH_2, countedQtyScaled: '4000' }),
        makeSubmission({ evidenceId: asCountEvidenceId('e7a'), lineKey: 'l7-conflict', countedQtyScaled: '90000' }),
        makeSubmission({ evidenceId: asCountEvidenceId('e7b'), lineKey: 'l7-conflict', countedQtyScaled: '91000' }),
      ],
    });
    assert.equal(classified.ok, true);
    assert.equal(classified.summary.totalLines, 7);
    assert.equal(classified.summary.exactMatchCount, 1);
    assert.equal(classified.summary.shortageCount, 1);
    assert.equal(classified.summary.surplusCount, 1);
    assert.equal(classified.summary.mismatchCount, 1);
    assert.equal(classified.summary.missingBatchCount, 1);
    assert.equal(classified.summary.unexpectedBatchCount, 1);
    assert.equal(classified.summary.unresolvedDiscrepancyCount, 1);

    const shortLine = classified.lines.find((l) => l.lineKey === 'l2-short')!;
    assert.equal(shortLine.varianceQtyScaled, '-7500');
    assert.equal(shortLine.varianceAbsQtyScaled, '7500');
    assert.equal(classified.mutatesInventoryDirectly, false);
    assert.equal(classified.postsStockAdjustment, false);
    assert.equal(classified.warehousePostingEnabled, false);
  });

  it('enforces investigation evidence, 3-way SoD, NO_AI, P7-OD-03 gate, and non-posting P3.3 adjustment proposals', async () => {
    const durable = new FakeDurableIdempotencyAdapter();
    const approver = makePrincipal(ACTOR_APPROVER, [INVENTORY_PERMISSIONS.ADJUST]);
    const aiPrincipal = makePrincipal(ACTOR_AI, [INVENTORY_PERMISSIONS.ADJUST], ActorKind.AiAgent);

    const baseReq = {
      proposalId: asAdjustmentProposalId('adj-prop-1'),
      varianceCaseId: asVarianceCaseId('var-case-1'),
      idempotencyKey: 'idem-adj-1',
      operationId: 'op-adj-1',
      occurredAtUtc: '2026-12-27T05:30:00Z',
      tenantContext: makeTenantContext(),
      principal: approver,
      warehouseAccessGrant: makeGrant(),
      targetTenantId: TENANT_A,
      session: makeSession(),
      currentInventorySnapshotId: 'snap-2026-12-27-01',
      currentInventoryVersion: 7,
      concurrentMovementDetected: false,
      snapshotStale: false,
      productId: PROD_1,
      locationId: LOC_A,
      batchId: BATCH_1,
      baseUnitId: UNIT_EA,
      varianceKind: 'shortage' as const,
      varianceQtyScaled: '-5000',
      bucketSnapshot: makeBucket(),
      investigation: makeInvestigation(),
      countedByActorId: ACTOR_COUNTER,
      initiatorActorId: ACTOR_INVESTIGATOR,
      approvalRefId: 'appr-mgr-01',
      ownerVarianceThresholdPolicyApproved: true,
      reason: 'Verified physical shortage pending P3.3 ledger review.',
    };

    // AI denied permanently
    const aiDenied = await evaluateAdjustmentProposal({ ...baseReq, principal: aiPrincipal }, durable);
    assert.equal(aiDenied.allowed, false);
    assert.equal(aiDenied.code, CycleCountErrorCode.AiAdjustmentForbidden);

    // 3-way SoD: approver == counter, approver == investigator, approver == initiator
    assert.equal(
      (await evaluateAdjustmentProposal({ ...baseReq, countedByActorId: ACTOR_APPROVER }, durable)).code,
      CycleCountErrorCode.SodViolation,
    );
    assert.equal(
      (await evaluateAdjustmentProposal({ ...baseReq, investigation: makeInvestigation({ investigatedByActorId: ACTOR_APPROVER }) }, durable)).code,
      CycleCountErrorCode.SodViolation,
    );
    assert.equal(
      (await evaluateAdjustmentProposal({ ...baseReq, initiatorActorId: ACTOR_APPROVER }, durable)).code,
      CycleCountErrorCode.SodViolation,
    );

    // Unresolved P7-OD-03 variance threshold gate fails closed
    const policyBlocked = await evaluateAdjustmentProposal(
      { ...baseReq, ownerVarianceThresholdPolicyApproved: false },
      durable,
    );
    assert.equal(policyBlocked.allowed, false);
    assert.equal(policyBlocked.code, CycleCountErrorCode.PolicyGateBlocked);

    // Unresolved discrepancy blocked
    const unresolvedBlocked = await evaluateAdjustmentProposal(
      { ...baseReq, varianceKind: 'unresolved_discrepancy' },
      durable,
    );
    assert.equal(unresolvedBlocked.allowed, false);
    assert.equal(unresolvedBlocked.code, CycleCountErrorCode.UnresolvedDiscrepancyBlocked);

    // Sign conflict blocked
    const signConflict = await evaluateAdjustmentProposal(
      { ...baseReq, varianceKind: 'shortage', varianceQtyScaled: '5000' },
      durable,
    );
    assert.equal(signConflict.allowed, false);
    assert.equal(signConflict.code, CycleCountErrorCode.MalformedInput);

    // Approved non-posting proposal stays strictly blocked from posting
    const okProp = await evaluateAdjustmentProposal(baseReq, durable);
    assert.equal(okProp.allowed, true);
    assert.equal(okProp.authorityTarget, 'P3.3_StockLedgerService');
    assert.equal(okProp.referenceType, InventoryReferenceType.Count);
    assert.equal(okProp.adjustmentDirection, 'adjustment_out');
    assert.equal(okProp.absoluteQtyScaled, '5000');
    assert.equal(okProp.postingStatus, 'blocked_warehouse_posting_disabled');
    assert.equal(okProp.postsStockAdjustment, false);
    assert.equal(okProp.mutatesInventoryDirectly, false);
    assert.equal(okProp.mutatesReservations, false);
    assert.equal(okProp.allowsAiAdjustments, false);
    assert.equal(okProp.warehousePostingEnabled, false);
  });

  it('denies cross-tenant, unverified tenant context, unauthorized warehouse, and forged overrides', async () => {
    const durable = new FakeDurableIdempotencyAdapter();
    const counter = makePrincipal(ACTOR_COUNTER, [WAREHOUSE_PERMISSIONS.UPDATE]);

    const crossTenant = await evaluateCountEvidenceSubmission(
      {
        tenantContext: makeTenantContext(TENANT_A),
        principal: counter,
        warehouseAccessGrant: makeGrant([WH_1], TENANT_A),
        targetTenantId: TENANT_B,
        session: makeSession({ tenantId: TENANT_B }),
        location: makeLocation({ tenantId: TENANT_B }),
        submission: makeSubmission(),
        existingSubmissions: [],
        maxRecountRounds: 3,
      },
      durable,
    );
    assert.equal(crossTenant.allowed, false);
    assert.equal(crossTenant.code, CycleCountErrorCode.CrossTenantDenied);

    const unverifiedTc = await evaluateCountEvidenceSubmission(
      {
        tenantContext: makeTenantContext(TENANT_A, 'header_unverified'),
        principal: counter,
        warehouseAccessGrant: makeGrant(),
        targetTenantId: TENANT_A,
        session: makeSession(),
        location: makeLocation(),
        submission: makeSubmission(),
        existingSubmissions: [],
        maxRecountRounds: 3,
      },
      durable,
    );
    assert.equal(unverifiedTc.allowed, false);
    assert.equal(unverifiedTc.code, CycleCountErrorCode.UnverifiedTenantContext);

    const badWh = await evaluateCountEvidenceSubmission(
      {
        tenantContext: makeTenantContext(),
        principal: counter,
        warehouseAccessGrant: makeGrant([WH_2]),
        targetTenantId: TENANT_A,
        session: makeSession({ warehouseId: WH_1 }),
        location: makeLocation({ warehouseId: WH_1 }),
        submission: makeSubmission(),
        existingSubmissions: [],
        maxRecountRounds: 3,
      },
      durable,
    );
    assert.equal(badWh.allowed, false);
    assert.equal(badWh.code, CycleCountErrorCode.WarehouseAccessDenied);

    const forged = await evaluateCountEvidenceSubmission(
      {
        tenantContext: makeTenantContext(),
        principal: counter,
        warehouseAccessGrant: makeGrant(),
        targetTenantId: TENANT_A,
        session: makeSession(),
        location: makeLocation(),
        submission: makeSubmission(),
        existingSubmissions: [],
        maxRecountRounds: 3,
        ...({ bypassSod: true } as Record<string, unknown>),
      },
      durable,
    );
    assert.equal(forged.allowed, false);
    assert.equal(forged.code, CycleCountErrorCode.ForgedClientClaim);

    const readiness = inspectCycleCountGovernanceReadiness();
    assert.equal(readiness.nonClaims.enablesWarehousePosting, false);
    assert.equal(readiness.nonClaims.mutatesInventoryDirectly, false);
    assert.equal(readiness.nonClaims.allowsAiAdjustments, false);
    assert.equal(readiness.unresolvedPolicies.length, UNRESOLVED_CYCLE_COUNT_POLICY_DECISIONS.length);
    assert.equal(readiness.nonClaims.soleStockAuthority, WAREHOUSE_CYCLE_COUNT_NON_CLAIMS.soleStockAuthority);
    assert.equal(Object.isFrozen(readiness), true);
  });

  it('passes static security & purity hygiene scan with zero forbidden tokens', () => {
    const files = [
      resolve(process.cwd(), 'src/shared/warehouseCycleCountContracts.ts'),
      resolve(process.cwd(), 'server/warehouse/cycleCountGovernance.ts'),
    ];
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
    for (const filePath of files) {
      const content = readFileSync(filePath, 'utf8');
      const executableLines = content
        .split('\n')
        .filter((line) => {
          const trimmed = line.trim();
          return !trimmed.startsWith('*') && !trimmed.startsWith('//') && !trimmed.startsWith('/*');
        })
        .join('\n');
      for (const token of forbidden) {
        assert.equal(
          executableLines.includes(token),
          false,
          `Forbidden token "${token}" found in executable code of ${filePath}`,
        );
      }
    }
  });
});
