import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ActorKind,
  asBatchId,
  asProductId,
  asUnitId,
  BatchLifecycleStatus,
  ExpiryBoundaryPolicy,
  ExpiryClassification,
  INVENTORY_PERMISSIONS,
  InventoryError,
  InventoryErrorCode,
  type AuthPrincipal,
  type BatchId,
  type ProductBatchRecord,
  type TenantId,
} from '../src/shared/index.ts';
import {
  BATCH_PROJECTION_NAME,
  BATCH_PROJECTION_SCHEMA_VERSION,
  type ProjectedBatchBalanceRecord,
} from '../server/modules/core-distribution/inventory/batchProjectionRepository.ts';
import {
  assessQuarantineReleaseSafety,
  buildExpiryIntelligenceReport,
  evaluateBatchExpiry,
  type ExpiryEvaluationCandidate,
} from '../server/modules/core-distribution/inventory/expiryIntelligence.ts';
import { planFefoAllocation } from '../server/modules/core-distribution/inventory/fefoAllocation.ts';

const TENANT_A = 'tenant-alpha';
const TENANT_B = 'tenant-beta';
const PROD_1 = asProductId('prod-exp-1');
const UNIT_EA = asUnitId('unit-ea');

function makePrincipal(overrides: Partial<AuthPrincipal> = {}): AuthPrincipal {
  return {
    actorId: 'user-qa',
    actorKind: ActorKind.HumanUser,
    tenantId: TENANT_A,
    roleIds: ['qa_viewer'],
    permissions: [INVENTORY_PERMISSIONS.READ],
    ...overrides,
  };
}

function makeCandidate(params: {
  readonly id: BatchId;
  readonly tenantId?: TenantId;
  readonly expiryDate: string | null;
  readonly manufacturingDate?: string | null;
  readonly status?: BatchLifecycleStatus;
  readonly availableQty: string;
  readonly unavailableQty?: string;
  readonly lastProcessedSequence?: string | null;
  readonly latestAuthoritativeBatchSequence?: string | null;
}): ExpiryEvaluationCandidate {
  const tenantId = params.tenantId ?? TENANT_A;
  const unavailableQty = params.unavailableQty ?? '0';
  const onHandQty = (BigInt(params.availableQty) + BigInt(unavailableQty)).toString();
  const batch: ProductBatchRecord = {
    identity: {
      id: params.id,
      tenantId,
      productId: PROD_1,
      baseUnitId: UNIT_EA,
      batchNumber: params.id.toUpperCase(),
      normalizedBatchNumber: params.id.toUpperCase(),
      supplierBatchRef: null,
      supplierId: null,
      manufacturingDate: params.manufacturingDate === undefined ? '2024-01-01' : params.manufacturingDate,
      expiryDate: params.expiryDate,
    },
    lifecycle: {
      status: params.status ?? BatchLifecycleStatus.Active,
      statusReason:
        params.status && params.status !== BatchLifecycleStatus.Active ? 'Hold' : null,
      firstReceivedAt: null,
      version: 1,
      updatedAt: '2026-12-19T10:00:00.000Z',
      updatedBy: 'seed',
    },
    createdAt: '2026-12-19T10:00:00.000Z',
    createdBy: 'seed',
  };
  const balance: ProjectedBatchBalanceRecord = {
    tenantId,
    productId: PROD_1,
    batchId: params.id,
    baseUnitId: UNIT_EA,
    availableQty: params.availableQty,
    unavailableQty,
    onHandQty,
    projectionName: BATCH_PROJECTION_NAME,
    projectionSchemaVersion: BATCH_PROJECTION_SCHEMA_VERSION,
    lastProcessedMovementId: null,
    lastProcessedSequence:
      params.lastProcessedSequence === undefined ? '5' : params.lastProcessedSequence,
    lastTransactionId: null,
    processedMovementCount: 1,
    lastRebuildId: null,
    lastRebuildSourceMaxSequence: null,
    lastRepairReason: null,
    version: 1,
    updatedAt: '2026-12-19T10:00:00.000Z',
    updatedBy: 'seed',
  };
  return {
    batch,
    balance,
    latestAuthoritativeBatchSequence: params.latestAuthoritativeBatchSequence,
  };
}

function expectInvErr(fn: () => unknown, code: InventoryErrorCode): void {
  try {
    fn();
  } catch (err) {
    assert.ok(err instanceof InventoryError, `Expected InventoryError, got ${String(err)}`);
    assert.equal(err.code, code, `Expected ${code}, got ${err.code} (${err.message})`);
    return;
  }
  assert.fail(`Expected InventoryError(${code}), but call returned.`);
}

test('expiry evaluation: boundary policies, leap-year calendar validation, timezone resolution, and separation of factual vs risk classification', () => {
  const sameDayBatch = makeCandidate({
    id: asBatchId('bat-same-day'),
    expiryDate: '2024-02-29', // valid leap day
    availableQty: '4000',
  });

  // Unconfigured threshold -> factual expiry returned, risk classification stays null (no invented window!)
  const unconf = evaluateBatchExpiry({
    tenantId: TENANT_A,
    businessDate: '2024-02-29',
    policy: {
      policyVersion: 'pol-v1',
      expiryBoundaryPolicy: ExpiryBoundaryPolicy.OnOrAfter,
      expiryTrackingRequired: true,
      nearExpiryThresholdDays: null,
    },
    candidate: sameDayBatch,
  });
  assert.equal(unconf.factual.isExpired, true);
  assert.equal(unconf.factual.daysUntilExpiry, 0);
  assert.equal(unconf.riskClassification.classification, ExpiryClassification.Expired);

  // One day earlier with unconfigured threshold -> factual fresh delta, risk classification null
  const oneDayPriorUnconf = evaluateBatchExpiry({
    tenantId: TENANT_A,
    businessDate: '2024-02-28',
    policy: {
      policyVersion: 'pol-v1',
      expiryBoundaryPolicy: ExpiryBoundaryPolicy.OnOrAfter,
      expiryTrackingRequired: true,
      nearExpiryThresholdDays: null,
    },
    candidate: sameDayBatch,
  });
  assert.equal(oneDayPriorUnconf.factual.isExpired, false);
  assert.equal(oneDayPriorUnconf.factual.daysUntilExpiry, 1);
  assert.equal(oneDayPriorUnconf.riskClassification.status, 'threshold_not_configured');
  assert.equal(oneDayPriorUnconf.riskClassification.classification, null);

  // Under After boundary, expiryDate === businessDate is valid through end of day
  const afterBoundary = evaluateBatchExpiry({
    tenantId: TENANT_A,
    businessDate: '2024-02-29',
    policy: {
      policyVersion: 'pol-v2',
      expiryBoundaryPolicy: ExpiryBoundaryPolicy.After,
      expiryTrackingRequired: true,
      nearExpiryThresholdDays: 10,
    },
    candidate: sameDayBatch,
  });
  assert.equal(afterBoundary.factual.isExpired, false);
  assert.equal(afterBoundary.riskClassification.classification, ExpiryClassification.NearExpiry);

  // Timezone-derived business date: 2024-02-28T21:00:00Z = 2024-02-29 in Asia/Karachi
  const tzEval = evaluateBatchExpiry({
    tenantId: TENANT_A,
    businessTime: { instantIso: '2024-02-28T21:00:00Z', timezone: 'Asia/Karachi' },
    policy: {
      policyVersion: 'pol-v1',
      expiryBoundaryPolicy: ExpiryBoundaryPolicy.OnOrAfter,
      expiryTrackingRequired: true,
      nearExpiryThresholdDays: null,
    },
    candidate: sameDayBatch,
  });
  assert.equal(tzEval.businessDate, '2024-02-29');
  assert.equal(tzEval.factual.isExpired, true);

  // Invalid non-leap-year 2025-02-29 fails closed
  expectInvErr(
    () =>
      evaluateBatchExpiry({
        tenantId: TENANT_A,
        businessDate: '2025-02-29',
        policy: {
          policyVersion: 'pol-v1',
          expiryBoundaryPolicy: ExpiryBoundaryPolicy.OnOrAfter,
          expiryTrackingRequired: true,
          nearExpiryThresholdDays: null,
        },
        candidate: sameDayBatch,
      }),
    InventoryErrorCode.ValidationError,
  );
});

test('expiry evaluation: rejects missing date/timezone, missing/conflicting policy, tenant mismatch, and manual expired status', () => {
  const valid = makeCandidate({ id: asBatchId('bat-ok'), expiryDate: '2027-01-10', availableQty: '1000' });

  // Missing business date & timezone
  expectInvErr(
    () =>
      evaluateBatchExpiry({
        tenantId: TENANT_A,
        policy: {
          policyVersion: 'pol-v1',
          expiryBoundaryPolicy: ExpiryBoundaryPolicy.OnOrAfter,
          expiryTrackingRequired: true,
          nearExpiryThresholdDays: null,
        },
        candidate: valid,
      }),
    InventoryErrorCode.ValidationError,
  );

  // Missing policyVersion
  expectInvErr(
    () =>
      evaluateBatchExpiry({
        tenantId: TENANT_A,
        businessDate: '2026-12-19',
        policy: {
          policyVersion: '',
          expiryBoundaryPolicy: ExpiryBoundaryPolicy.OnOrAfter,
          expiryTrackingRequired: true,
          nearExpiryThresholdDays: null,
        },
        candidate: valid,
      }),
    InventoryErrorCode.ValidationError,
  );

  // Conflicting explicit businessDate and businessTime
  expectInvErr(
    () =>
      evaluateBatchExpiry({
        tenantId: TENANT_A,
        businessDate: '2026-12-19',
        businessTime: { instantIso: '2026-12-19T22:00:00Z', timezone: 'Asia/Karachi' },
        policy: {
          policyVersion: 'pol-v1',
          expiryBoundaryPolicy: ExpiryBoundaryPolicy.OnOrAfter,
          expiryTrackingRequired: true,
          nearExpiryThresholdDays: null,
        },
        candidate: valid,
      }),
    InventoryErrorCode.ValidationError,
  );

  // Cross-tenant candidate rejected
  expectInvErr(
    () =>
      evaluateBatchExpiry({
        principal: makePrincipal({ tenantId: TENANT_A }),
        tenantId: TENANT_A,
        businessDate: '2026-12-19',
        policy: {
          policyVersion: 'pol-v1',
          expiryBoundaryPolicy: ExpiryBoundaryPolicy.OnOrAfter,
          expiryTrackingRequired: true,
          nearExpiryThresholdDays: null,
        },
        candidate: makeCandidate({ id: asBatchId('bat-tb'), tenantId: TENANT_B, expiryDate: '2027-01-10', availableQty: '1000' }),
      }),
    InventoryErrorCode.TenantMismatch,
  );

  // Manual 'expired' lifecycle status rejected
  expectInvErr(
    () =>
      evaluateBatchExpiry({
        tenantId: TENANT_A,
        businessDate: '2026-12-19',
        policy: {
          policyVersion: 'pol-v1',
          expiryBoundaryPolicy: ExpiryBoundaryPolicy.OnOrAfter,
          expiryTrackingRequired: true,
          nearExpiryThresholdDays: null,
        },
        candidate: makeCandidate({
          id: asBatchId('bat-man'),
          expiryDate: '2027-01-10',
          status: 'expired' as BatchLifecycleStatus,
          availableQty: '1000',
        }),
      }),
    InventoryErrorCode.ValidationError,
  );
});

test('expiry intelligence: stale projection flags, missing expiry, exact BigInt aggregation, reproducibility digest, and FEFO consistency', () => {
  const candidates = [
    makeCandidate({
      id: asBatchId('bat-exp'),
      expiryDate: '2026-12-19',
      availableQty: '2000',
      unavailableQty: '500',
      lastProcessedSequence: '1',
      latestAuthoritativeBatchSequence: '1',
    }),
    makeCandidate({
      id: asBatchId('bat-up-stale'),
      expiryDate: '2027-01-05',
      availableQty: '3000',
      unavailableQty: '1000',
      lastProcessedSequence: '2',
      latestAuthoritativeBatchSequence: '5',
    }),
    makeCandidate({
      id: asBatchId('bat-quar'),
      expiryDate: '2027-01-05',
      status: BatchLifecycleStatus.Quarantined,
      availableQty: '4000',
      lastProcessedSequence: '3',
      latestAuthoritativeBatchSequence: '3',
    }),
    makeCandidate({
      id: asBatchId('bat-miss'),
      expiryDate: null,
      availableQty: '1500',
      lastProcessedSequence: '4',
      latestAuthoritativeBatchSequence: '4',
    }),
  ];
  const snapshotBefore = JSON.stringify(candidates);

  const policy = {
    policyVersion: 'exp-pol-2026.1',
    expiryBoundaryPolicy: ExpiryBoundaryPolicy.OnOrAfter,
    expiryTrackingRequired: true,
    nearExpiryThresholdDays: null,
  };

  const report1 = buildExpiryIntelligenceReport({
    principal: makePrincipal(),
    tenantId: TENANT_A,
    businessDate: '2026-12-19',
    policy,
    candidates,
  });
  const report2 = buildExpiryIntelligenceReport({
    principal: makePrincipal(),
    tenantId: TENANT_A,
    businessDate: '2026-12-19',
    policy,
    candidates: [...candidates].reverse(),
  });

  // Repeated identical runs (even different input order) produce identical digest & totals
  assert.deepEqual(report1, report2);
  assert.equal(JSON.stringify(candidates), snapshotBefore);

  assert.equal(report1.expired.batchCount, 1);
  assert.equal(report1.expired.availableQty, '2000');
  assert.equal(report1.expired.unavailableQty, '500');
  assert.equal(report1.missingExpiry.batchCount, 1);
  assert.equal(report1.missingExpiry.availableQty, '1500');
  assert.equal(report1.nearExpirySummary, null); // unconfigured threshold stays null
  assert.equal(report1.totals.staleProjectionCount, 1);
  assert.equal(report1.upcomingByExpiryDate.length, 1);
  assert.equal(report1.upcomingByExpiryDate[0].expiryDate, '2027-01-05');
  assert.equal(report1.upcomingByExpiryDate[0].availableQty, '7000');

  const staleEv = report1.evaluations.find((e) => e.batchId === 'bat-up-stale')!;
  assert.ok(staleEv.factual.dataQualityReasons.includes('STALE_PROJECTION_SEQUENCE'));
  assert.equal(staleEv.projectionReference.isStaleProjection, true);

  // Exact agreement with P3.4.5 planFefoAllocation on every batch's eligibility/exclusion
  const fefoPlan = planFefoAllocation({
    tenantId: TENANT_A,
    productId: PROD_1,
    requestedQuantity: '10000',
    businessDate: '2026-12-19',
    policy: {
      expiryBoundaryPolicy: policy.expiryBoundaryPolicy,
      expiryTrackingRequired: policy.expiryTrackingRequired,
    },
    candidates: candidates.map((c) => ({
      batch: c.batch,
      balance: c.balance,
      verifiedReceiptSequence: '1',
    })),
  });
  assert.equal(report1.totals.fefoEligibleBatchCount, fefoPlan.allocations.length);
  assert.equal(report1.totals.fefoEligibleAvailableQty, fefoPlan.totalAllocatedQty);
  assert.equal(report1.projectionCompleteness.status, 'unverified');
  assert.equal(report1.projectionCompleteness.isComplete, false);
  assert.equal(fefoPlan.projectionCompleteness.status, 'unverified');
  assert.equal(fefoPlan.projectionCompleteness.isComplete, false);
  const fefoExcludedIds = new Set(fefoPlan.excludedBatches.map((e) => e.batchId));
  for (const ev of report1.evaluations) {
    assert.equal(!ev.factual.isFefoEligibleByExpiryAndStatus, fefoExcludedIds.has(ev.batchId));
  }
});

test('P3.4-I4 M01 (F04): missing, malformed, zero, ahead/corrupt, and unverifiable checkpoints fail safely', () => {
  const policy = {
    policyVersion: 'exp-pol-2026.1',
    expiryBoundaryPolicy: ExpiryBoundaryPolicy.OnOrAfter,
    expiryTrackingRequired: true,
    nearExpiryThresholdDays: null,
  };

  // Missing checkpoint (null) with authoritative batch sequence
  const nullChk = evaluateBatchExpiry({
    principal: makePrincipal(),
    tenantId: TENANT_A,
    businessDate: '2026-12-19',
    policy,
    candidate: makeCandidate({
      id: asBatchId('bat-f04-null'),
      expiryDate: '2027-06-01',
      availableQty: '1000',
      lastProcessedSequence: null,
      latestAuthoritativeBatchSequence: '5',
    }),
  });
  assert.equal(nullChk.projectionReference.isStaleProjection, true);
  assert.ok(nullChk.factual.dataQualityReasons.includes('MISSING_PROJECTION_CHECKPOINT'));

  // Zero / malformed checkpoint with authoritative batch sequence
  for (const badSeq of ['0', 'corrupt']) {
    const badChk = evaluateBatchExpiry({
      principal: makePrincipal(),
      tenantId: TENANT_A,
      businessDate: '2026-12-19',
      policy,
      candidate: makeCandidate({
        id: asBatchId(`bat-f04-${badSeq}`),
        expiryDate: '2027-06-01',
        availableQty: '1000',
        lastProcessedSequence: badSeq,
        latestAuthoritativeBatchSequence: '5',
      }),
    });
    assert.equal(badChk.projectionReference.isStaleProjection, true);
    assert.ok(badChk.factual.dataQualityReasons.includes('MISSING_PROJECTION_CHECKPOINT'));
  }

  // Ahead/corrupt checkpoint (9 > 5) must NOT be treated as current
  const aheadChk = evaluateBatchExpiry({
    principal: makePrincipal(),
    tenantId: TENANT_A,
    businessDate: '2026-12-19',
    policy,
    candidate: makeCandidate({
      id: asBatchId('bat-f04-ahead'),
      expiryDate: '2027-06-01',
      availableQty: '1000',
      lastProcessedSequence: '9',
      latestAuthoritativeBatchSequence: '5',
    }),
  });
  assert.equal(aheadChk.projectionReference.isStaleProjection, true);
  assert.ok(aheadChk.factual.dataQualityReasons.includes('STALE_PROJECTION_SEQUENCE'));

  // Omitted authoritative sequence (undefined) or zero-leg batch (null) -> unverified (null)
  for (const target of [undefined, null] as const) {
    const unverified = evaluateBatchExpiry({
      principal: makePrincipal(),
      tenantId: TENANT_A,
      businessDate: '2026-12-19',
      policy,
      candidate: makeCandidate({
        id: asBatchId(`bat-f04-${target === undefined ? 'undef' : 'nulltgt'}`),
        expiryDate: '2027-06-01',
        availableQty: '1000',
        lastProcessedSequence: '5',
        latestAuthoritativeBatchSequence: target,
      }),
    });
    assert.equal(unverified.projectionReference.isStaleProjection, null);
    assert.equal(unverified.projectionReference.latestAuthoritativeBatchSequence, null);
  }

  // Invalid authoritative target ('0') fails closed with ValidationError
  expectInvErr(
    () =>
      evaluateBatchExpiry({
        principal: makePrincipal(),
        tenantId: TENANT_A,
        businessDate: '2026-12-19',
        policy,
        candidate: makeCandidate({
          id: asBatchId('bat-f04-zero-tgt'),
          expiryDate: '2027-06-01',
          availableQty: '1000',
          lastProcessedSequence: '1',
          latestAuthoritativeBatchSequence: '0',
        }),
      }),
    InventoryErrorCode.ValidationError,
  );
});

test('quarantine/release safety assessment confirms mutation remains strictly blocked without workaround', () => {
  const assessment = assessQuarantineReleaseSafety();
  assert.equal(assessment.mutationSupported, false);
  assert.equal(assessment.status, 'blocked');
  assert.equal(assessment.alternativeWorkaroundPermitted, false);
  assert.ok(assessment.blockers.length >= 2);
  assert.ok(assessment.requiredApprovals.length >= 2);
});
