/**
 * P3.8.5 — Adversarial Tests for Expiry & Batch Risk Intelligence Engine.
 *
 * Covers missing/invalid/explicit expiry dates, same-day boundary policies
 * (`on_or_after` vs `after`), date-only vs timestamp+timezone resolution,
 * leap years & month/year rollovers, missing/invalid/conflicting evaluation
 * dates, unconfigured & boundary threshold policies, tenant/scope/MW-GAP-10
 * isolation, lifecycle statuses, stale/conflicting/missing evidence, P3.8.2
 * snapshot integration, verified vs unverified vs missing batch quantities,
 * duplicate rejection & deterministic ordering, BigInt overflow, prototype
 * pollution/getter traps/non-plain objects, immutability, determinism, and
 * JSON serialization safety.
 */

import assert from 'node:assert/strict';
import test from 'node:test';

import {
  BatchLifecycleStatus,
  ExpiryBoundaryPolicy,
  ExpiryClassification,
  type BatchId,
} from '../src/shared/batchInventory.ts';
import type { ProductId } from '../src/shared/catalogue.ts';
import type { UnitId } from '../src/shared/catalogueTaxonomy.ts';
import { AiAuthorityLevel, QUANTITY_SCALE } from '../src/shared/constants.ts';
import {
  evaluateExpiryAndBatchRisk,
  EXPIRY_BATCH_RISK_ALGORITHM_VERSION,
  EXPIRY_BATCH_RISK_SCHEMA_VERSION,
  EXPIRY_RISK_NON_CLAIMS,
  ExpiryRiskFindingCode,
  serializeExpiryRiskAssessmentForJson,
  type BatchExpiryInputItem,
  type ExpiryRiskEvaluationOptions,
  type ExpiryRiskPolicy,
} from '../src/shared/expiryBatchRisk.ts';
import { MAX_INVENTORY_SCALED_QUANTITY } from '../src/shared/inventory.ts';
import {
  EvidenceAvailabilityState,
  INVENTORY_EVIDENCE_SCHEMA_VERSION,
  SupportedEvidenceCategory,
  validateAndNormalizeInventoryEvidenceSnapshot,
} from '../src/shared/inventoryEvidenceContracts.ts';
import { EvidenceCondition } from '../src/shared/planningContracts.ts';
import type { TenantContext, TenantId } from '../src/shared/security.ts';
import type { WarehouseAccessGrant } from '../src/shared/securityTenantIsolationContracts.ts';
import { asWarehouseId } from '../src/shared/warehouse.ts';

// ---------------------------------------------------------------------------
// Shared Branded Fixtures
// ---------------------------------------------------------------------------

const TENANT_A = 'tenant-p385-a' as TenantId;
const TENANT_B = 'tenant-p385-b' as TenantId;
const WH_1 = asWarehouseId('wh-001');
const WH_2 = asWarehouseId('wh-002');
const PROD_1 = 'prod-milk-1l' as ProductId;
const PROD_2 = 'prod-juice-1l' as ProductId;
const UNIT_L = 'unit-l' as UnitId;
const UNIT_KG = 'unit-kg' as UnitId;
const BATCH_1 = 'batch-001' as BatchId;
const BATCH_2 = 'batch-002' as BatchId;
const BATCH_3 = 'batch-003' as BatchId;
const BATCH_4 = 'batch-004' as BatchId;

const TRUSTED_CTX_A: TenantContext = {
  tenantId: TENANT_A,
  isolationMode: 'strict_row_scoped',
  source: 'auth_token',
};

const UNTRUSTED_CTX_A: TenantContext = {
  tenantId: TENANT_A,
  isolationMode: 'strict_row_scoped',
  source: 'header_unverified',
};

const GRANT_WH1: WarehouseAccessGrant = {
  status: 'explicit_allowlist',
  tenantId: TENANT_A,
  source: 'server_verified_allowlist',
  allowedWarehouseIds: [WH_1],
  isPersisted: false,
  grantsWarehouseAccessByDefault: false,
};

const GRANT_UNAVAILABLE: WarehouseAccessGrant = {
  status: 'unavailable',
  tenantId: TENANT_A,
  source: 'unconfigured',
  allowedWarehouseIds: [],
  isPersisted: false,
  grantsWarehouseAccessByDefault: false,
};

const GRANT_TENANT_B: WarehouseAccessGrant = {
  status: 'explicit_allowlist',
  tenantId: TENANT_B,
  source: 'server_verified_allowlist',
  allowedWarehouseIds: [WH_1],
  isPersisted: false,
  grantsWarehouseAccessByDefault: false,
};

const DEFAULT_POLICY: ExpiryRiskPolicy = {
  policyId: 'pol-exp-001',
  policyVersion: 'v1',
  expiryBoundaryPolicy: ExpiryBoundaryPolicy.OnOrAfter,
  nearExpiryThresholdDays: 30,
  criticalExpiryThresholdDays: 7,
  maxEvidenceAgeMs: 3_600_000,
};

const REF_TIME = '2026-12-22T10:00:00.000Z';

function makeSource(overrides: Record<string, unknown> = {}) {
  return {
    sourceRefId: 'src-exp-001',
    sourceSystem: 'batch_projection',
    sourceRevision: 'rev-1',
    tenantId: TENANT_A,
    observedAt: '2026-12-22T09:30:00.000Z',
    condition: EvidenceCondition.Verified,
    ...overrides,
  };
}

function makeBatch(overrides: Partial<BatchExpiryInputItem> = {}): BatchExpiryInputItem {
  return {
    batchId: BATCH_1,
    tenantId: TENANT_A,
    productId: PROD_1,
    warehouseId: WH_1,
    baseUnitId: UNIT_L,
    lifecycleStatus: BatchLifecycleStatus.Active,
    expiryDate: '2027-02-01',
    manufacturingDate: '2026-06-01',
    quantityEvidence: {
      scaledInteger: '10000',
      scale: QUANTITY_SCALE,
      source: makeSource({ sourceRefId: 'src-qty-001' }) as NonNullable<BatchExpiryInputItem['quantityEvidence']>['source'],
    },
    source: makeSource() as NonNullable<BatchExpiryInputItem['source']>,
    ...overrides,
  };
}

function makeOptions(
  overrides: Partial<ExpiryRiskEvaluationOptions> = {},
): ExpiryRiskEvaluationOptions {
  return {
    trustedTenantContext: TRUSTED_CTX_A,
    warehouseAccessGrant: GRANT_WH1,
    referenceTime: REF_TIME,
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// 1. Missing, Invalid & Explicit Expiry Dates
// ---------------------------------------------------------------------------

test('missing expiry date resolves to UNKNOWN_EXPIRY / INDETERMINATE and is NEVER assumed non-expiring', () => {
  const res = evaluateExpiryAndBatchRisk(
    {
      assessmentId: 'exp-missing-001',
      tenantId: TENANT_A,
      productId: PROD_1,
      warehouseId: WH_1,
      baseUnitId: UNIT_L,
      evaluationDate: '2026-12-22',
      batches: [makeBatch({ batchId: BATCH_1, expiryDate: null, manufacturingDate: null })],
      policy: DEFAULT_POLICY,
    },
    makeOptions(),
  );

  assert.equal(res.ok, true);
  assert.ok(res.assessment);
  assert.equal(res.assessment.schemaVersion, EXPIRY_BATCH_RISK_SCHEMA_VERSION);
  assert.equal(res.assessment.algorithmVersion, EXPIRY_BATCH_RISK_ALGORITHM_VERSION);
  assert.deepEqual(res.assessment.nonClaims, EXPIRY_RISK_NON_CLAIMS);
  assert.equal(res.assessment.nonClaims.isFefoAuthority, false);
  assert.equal(res.assessment.nonClaims.isBatchRegistryAuthority, false);
  assert.equal(res.assessment.nonClaims.isDisposalRecommendation, false);
  assert.equal(res.assessment.nonClaims.isWastageLossEstimate, false);
  assert.equal(res.assessment.nonClaims.warehousePostingEnabled, false);
  assert.equal(res.assessment.nonClaims.aiAuthorityLevel, AiAuthorityLevel.AdvisoryOnly);

  const b = res.assessment.batchAssessments[0];
  assert.equal(b.expiryStatus, 'UNKNOWN_EXPIRY');
  assert.equal(b.p34ExpiryClassification, null);
  assert.equal(b.riskSeverity, 'INDETERMINATE');
  assert.equal(b.dataQualityStatus, 'INSUFFICIENT_DATA');
  assert.equal(b.evidenceConfidence, 'LOW');
  assert.equal(b.shelfLife.expiryDate, null);
  assert.equal(b.shelfLife.daysUntilExpiry, null);
  assert.equal(b.shelfLife.isExpired, null);
  assert.equal(b.shelfLife.isMissingExpiry, true);
  assert.equal(b.shelfLife.isAssumedNonExpiring, false);
  assert.equal(res.assessment.summary.unknownExpiryBatchCount, 1);
  assert.ok(res.findings.some((f) => f.code === ExpiryRiskFindingCode.MissingExpiryDate));
});

test('invalid calendar expiry date (2026-02-30) and manufacturingDate > expiryDate fail closed', () => {
  const invalidDateRes = evaluateExpiryAndBatchRisk(
    {
      assessmentId: 'exp-bad-date-001',
      tenantId: TENANT_A,
      productId: PROD_1,
      warehouseId: WH_1,
      evaluationDate: '2026-12-22',
      batches: [makeBatch({ expiryDate: '2026-02-30' })],
      policy: DEFAULT_POLICY,
    },
    makeOptions(),
  );
  assert.equal(invalidDateRes.ok, false);
  assert.equal(invalidDateRes.assessment, null);
  assert.ok(invalidDateRes.findings.some((f) => f.code === ExpiryRiskFindingCode.InvalidExpiryDate));

  const badRangeRes = evaluateExpiryAndBatchRisk(
    {
      assessmentId: 'exp-bad-range-001',
      tenantId: TENANT_A,
      productId: PROD_1,
      warehouseId: WH_1,
      evaluationDate: '2026-12-22',
      batches: [makeBatch({ manufacturingDate: '2027-03-01', expiryDate: '2027-02-01' })],
      policy: DEFAULT_POLICY,
    },
    makeOptions(),
  );
  assert.equal(badRangeRes.ok, false);
  assert.ok(badRangeRes.findings.some((f) => f.code === ExpiryRiskFindingCode.InvalidDateRange));

  const badMfgRes = evaluateExpiryAndBatchRisk(
    {
      assessmentId: 'exp-bad-mfg-001',
      tenantId: TENANT_A,
      productId: PROD_1,
      warehouseId: WH_1,
      evaluationDate: '2026-12-22',
      batches: [makeBatch({ manufacturingDate: '2026-13-01', expiryDate: '2027-02-01' })],
      policy: DEFAULT_POLICY,
    },
    makeOptions(),
  );
  assert.equal(badMfgRes.ok, false);
  assert.ok(badMfgRes.findings.some((f) => f.code === ExpiryRiskFindingCode.InvalidManufacturingDate));
});

// ---------------------------------------------------------------------------
// 2. Expired, Same-Day (`on_or_after` vs `after`) & Future Boundaries
// ---------------------------------------------------------------------------

test('same-day expiry respects explicit boundaryPolicy (on_or_after -> EXPIRED vs after -> unexpired)', () => {
  const sameDayBatch = makeBatch({
    batchId: BATCH_1,
    expiryDate: '2026-12-22',
    manufacturingDate: '2026-11-22',
  });

  const onOrAfterRes = evaluateExpiryAndBatchRisk(
    {
      assessmentId: 'exp-boundary-ooa',
      tenantId: TENANT_A,
      productId: PROD_1,
      warehouseId: WH_1,
      baseUnitId: UNIT_L,
      evaluationDate: '2026-12-22',
      batches: [sameDayBatch],
      policy: { ...DEFAULT_POLICY, expiryBoundaryPolicy: ExpiryBoundaryPolicy.OnOrAfter },
    },
    makeOptions(),
  );
  assert.equal(onOrAfterRes.ok, true);
  assert.equal(onOrAfterRes.assessment!.batchAssessments[0].expiryStatus, 'EXPIRED');
  assert.equal(onOrAfterRes.assessment!.batchAssessments[0].p34ExpiryClassification, ExpiryClassification.Expired);
  assert.equal(onOrAfterRes.assessment!.batchAssessments[0].riskSeverity, 'CRITICAL');
  assert.equal(onOrAfterRes.assessment!.batchAssessments[0].shelfLife.isExpired, true);
  assert.equal(onOrAfterRes.assessment!.batchAssessments[0].shelfLife.daysUntilExpiry, 0);
  assert.equal(onOrAfterRes.assessment!.batchAssessments[0].shelfLife.totalShelfLifeDays, 30);

  const afterRes = evaluateExpiryAndBatchRisk(
    {
      assessmentId: 'exp-boundary-after',
      tenantId: TENANT_A,
      productId: PROD_1,
      warehouseId: WH_1,
      baseUnitId: UNIT_L,
      evaluationDate: '2026-12-22',
      batches: [sameDayBatch],
      policy: { ...DEFAULT_POLICY, expiryBoundaryPolicy: ExpiryBoundaryPolicy.After },
    },
    makeOptions(),
  );
  assert.equal(afterRes.ok, true);
  assert.equal(afterRes.assessment!.batchAssessments[0].expiryStatus, 'CRITICAL_NEAR_EXPIRY');
  assert.equal(afterRes.assessment!.batchAssessments[0].p34ExpiryClassification, ExpiryClassification.NearExpiry);
  assert.equal(afterRes.assessment!.batchAssessments[0].riskSeverity, 'HIGH');
  assert.equal(afterRes.assessment!.batchAssessments[0].shelfLife.isExpired, false);
  assert.equal(afterRes.assessment!.batchAssessments[0].shelfLife.daysUntilExpiry, 0);
});

test('past expiry is EXPIRED and far-future expiry is NOT_YET_AT_RISK', () => {
  const res = evaluateExpiryAndBatchRisk(
    {
      assessmentId: 'exp-past-future',
      tenantId: TENANT_A,
      productId: PROD_1,
      warehouseId: WH_1,
      baseUnitId: UNIT_L,
      evaluationDate: '2026-12-22',
      batches: [
        makeBatch({ batchId: BATCH_1, expiryDate: '2026-12-20', manufacturingDate: '2026-10-01' }),
        makeBatch({ batchId: BATCH_2, expiryDate: '2027-06-30', manufacturingDate: '2026-12-01' }),
      ],
      policy: DEFAULT_POLICY,
    },
    makeOptions(),
  );
  assert.equal(res.ok, true);
  const [b1, b2] = res.assessment!.batchAssessments;
  assert.equal(b1.batchId, BATCH_1);
  assert.equal(b1.expiryStatus, 'EXPIRED');
  assert.equal(b1.shelfLife.daysUntilExpiry, -2);
  assert.equal(b2.batchId, BATCH_2);
  assert.equal(b2.expiryStatus, 'NOT_YET_AT_RISK');
  assert.equal(b2.p34ExpiryClassification, ExpiryClassification.Fresh);
  assert.equal(b2.riskSeverity, 'LOW');
  assert.equal(res.assessment!.overallRiskSeverity, 'CRITICAL');
  assert.equal(res.assessment!.overallDataQualityStatus, 'VALID');
  assert.equal(res.assessment!.overallEvidenceConfidence, 'HIGH');
});

// ---------------------------------------------------------------------------
// 3. Date-Only vs Timestamp + Timezone Resolution
// ---------------------------------------------------------------------------

test('evaluationTime resolves business date in explicit IANA timezone (Asia/Karachi vs UTC)', () => {
  const instantIso = '2026-12-22T22:00:00.000Z';
  const batch = makeBatch({
    batchId: BATCH_1,
    expiryDate: '2026-12-23',
    source: makeSource({ observedAt: '2026-12-22T21:55:00.000Z' }) as BatchExpiryInputItem['source'],
    quantityEvidence: {
      scaledInteger: '5000',
      scale: QUANTITY_SCALE,
      source: makeSource({ sourceRefId: 'src-q', observedAt: '2026-12-22T21:55:00.000Z' }) as NonNullable<BatchExpiryInputItem['quantityEvidence']>['source'],
    },
  });

  const pktRes = evaluateExpiryAndBatchRisk(
    {
      assessmentId: 'exp-tz-pkt',
      tenantId: TENANT_A,
      productId: PROD_1,
      warehouseId: WH_1,
      evaluationTime: { instantIso, timezone: 'Asia/Karachi' },
      batches: [batch],
      policy: DEFAULT_POLICY,
    },
    makeOptions({ referenceTime: instantIso }),
  );
  assert.equal(pktRes.ok, true);
  assert.equal(pktRes.assessment!.evaluationBusinessDate, '2026-12-23');
  assert.equal(pktRes.assessment!.dateSemantics, 'timestamp_resolved_to_timezone');
  assert.equal(pktRes.assessment!.evaluationTimezone, 'Asia/Karachi');
  assert.equal(pktRes.assessment!.batchAssessments[0].expiryStatus, 'EXPIRED');
  assert.equal(pktRes.assessment!.batchAssessments[0].shelfLife.daysUntilExpiry, 0);

  const utcRes = evaluateExpiryAndBatchRisk(
    {
      assessmentId: 'exp-tz-utc',
      tenantId: TENANT_A,
      productId: PROD_1,
      warehouseId: WH_1,
      evaluationTime: { instantIso, timezone: 'UTC' },
      batches: [batch],
      policy: DEFAULT_POLICY,
    },
    makeOptions({ referenceTime: instantIso }),
  );
  assert.equal(utcRes.ok, true);
  assert.equal(utcRes.assessment!.evaluationBusinessDate, '2026-12-22');
  assert.equal(utcRes.assessment!.batchAssessments[0].expiryStatus, 'CRITICAL_NEAR_EXPIRY');
  assert.equal(utcRes.assessment!.batchAssessments[0].shelfLife.daysUntilExpiry, 1);
});

// ---------------------------------------------------------------------------
// 4. Leap Years & Month/Year Boundaries
// ---------------------------------------------------------------------------

test('leap year 2024-02-29 is valid, non-leap 2026-02-29 is rejected, and year-end rollover is exact', () => {
  const leapRes = evaluateExpiryAndBatchRisk(
    {
      assessmentId: 'exp-leap-valid',
      tenantId: TENANT_A,
      productId: PROD_1,
      warehouseId: WH_1,
      evaluationDate: '2024-02-28',
      batches: [
        makeBatch({
          batchId: BATCH_1,
          expiryDate: '2024-02-29',
          manufacturingDate: '2024-02-01',
          source: makeSource({ observedAt: '2024-02-28T09:30:00.000Z' }) as BatchExpiryInputItem['source'],
          quantityEvidence: {
            scaledInteger: '2000',
            scale: QUANTITY_SCALE,
            source: makeSource({ sourceRefId: 'src-q-leap', observedAt: '2024-02-28T09:30:00.000Z' }) as NonNullable<BatchExpiryInputItem['quantityEvidence']>['source'],
          },
        }),
      ],
      policy: DEFAULT_POLICY,
    },
    makeOptions({ referenceTime: '2024-02-28T10:00:00.000Z' }),
  );
  assert.equal(leapRes.ok, true);
  assert.equal(leapRes.assessment!.batchAssessments[0].shelfLife.daysUntilExpiry, 1);
  assert.equal(leapRes.assessment!.batchAssessments[0].shelfLife.totalShelfLifeDays, 28);

  const nonLeapRes = evaluateExpiryAndBatchRisk(
    {
      assessmentId: 'exp-leap-invalid',
      tenantId: TENANT_A,
      productId: PROD_1,
      warehouseId: WH_1,
      evaluationDate: '2026-02-28',
      batches: [makeBatch({ expiryDate: '2026-02-29' })],
      policy: DEFAULT_POLICY,
    },
    makeOptions({ referenceTime: '2026-02-28T10:00:00.000Z' }),
  );
  assert.equal(nonLeapRes.ok, false);
  assert.ok(nonLeapRes.findings.some((f) => f.code === ExpiryRiskFindingCode.InvalidExpiryDate));

  const rolloverRes = evaluateExpiryAndBatchRisk(
    {
      assessmentId: 'exp-year-rollover',
      tenantId: TENANT_A,
      productId: PROD_1,
      warehouseId: WH_1,
      evaluationDate: '2026-12-31',
      batches: [
        makeBatch({
          expiryDate: '2027-01-01',
          source: makeSource({ observedAt: '2026-12-31T09:30:00.000Z' }) as BatchExpiryInputItem['source'],
          quantityEvidence: {
            scaledInteger: '3000',
            scale: QUANTITY_SCALE,
            source: makeSource({ sourceRefId: 'src-q-yr', observedAt: '2026-12-31T09:30:00.000Z' }) as NonNullable<BatchExpiryInputItem['quantityEvidence']>['source'],
          },
        }),
      ],
      policy: DEFAULT_POLICY,
    },
    makeOptions({ referenceTime: '2026-12-31T10:00:00.000Z' }),
  );
  assert.equal(rolloverRes.ok, true);
  assert.equal(rolloverRes.assessment!.batchAssessments[0].shelfLife.daysUntilExpiry, 1);
});

// ---------------------------------------------------------------------------
// 5. Missing, Invalid & Conflicting Evaluation Dates
// ---------------------------------------------------------------------------

test('missing, invalid, missing-timezone, and conflicting evaluation dates fail closed', () => {
  const missingRes = evaluateExpiryAndBatchRisk(
    {
      assessmentId: 'exp-no-eval-date',
      tenantId: TENANT_A,
      productId: PROD_1,
      warehouseId: WH_1,
      batches: [makeBatch()],
      policy: DEFAULT_POLICY,
    },
    makeOptions(),
  );
  assert.equal(missingRes.ok, false);
  assert.ok(missingRes.findings.some((f) => f.code === ExpiryRiskFindingCode.MissingEvaluationDate));

  const invalidRes = evaluateExpiryAndBatchRisk(
    {
      assessmentId: 'exp-bad-eval-date',
      tenantId: TENANT_A,
      productId: PROD_1,
      warehouseId: WH_1,
      evaluationDate: '2026/12/22',
      batches: [makeBatch()],
      policy: DEFAULT_POLICY,
    },
    makeOptions(),
  );
  assert.equal(invalidRes.ok, false);
  assert.ok(invalidRes.findings.some((f) => f.code === ExpiryRiskFindingCode.InvalidEvaluationDate));

  const badTzRes = evaluateExpiryAndBatchRisk(
    {
      assessmentId: 'exp-bad-tz',
      tenantId: TENANT_A,
      productId: PROD_1,
      warehouseId: WH_1,
      evaluationTime: { instantIso: '2026-12-22T10:00:00.000Z', timezone: '' },
      batches: [makeBatch()],
      policy: DEFAULT_POLICY,
    },
    makeOptions(),
  );
  assert.equal(badTzRes.ok, false);
  assert.ok(badTzRes.findings.some((f) => f.code === ExpiryRiskFindingCode.InvalidTimezone));

  const conflictRes = evaluateExpiryAndBatchRisk(
    {
      assessmentId: 'exp-conflict-date',
      tenantId: TENANT_A,
      productId: PROD_1,
      warehouseId: WH_1,
      evaluationDate: '2026-12-22',
      evaluationTime: { instantIso: '2026-12-22T22:00:00.000Z', timezone: 'Asia/Karachi' },
      batches: [makeBatch()],
      policy: DEFAULT_POLICY,
    },
    makeOptions(),
  );
  assert.equal(conflictRes.ok, false);
  assert.ok(conflictRes.findings.some((f) => f.code === ExpiryRiskFindingCode.ConflictingEvaluationDate));
});

// ---------------------------------------------------------------------------
// 6. Missing / Unconfigured Policy (Zero Magic Defaults!)
// ---------------------------------------------------------------------------

test('null policy or null nearExpiryThresholdDays preserves UNCONFIGURED_POLICY while still flagging expired stock', () => {
  const unexpiredOnlyRes = evaluateExpiryAndBatchRisk(
    {
      assessmentId: 'exp-unconf-1',
      tenantId: TENANT_A,
      productId: PROD_1,
      warehouseId: WH_1,
      evaluationDate: '2026-12-22',
      batches: [makeBatch({ expiryDate: '2026-12-25' })],
      policy: null,
    },
    makeOptions(),
  );
  assert.equal(unexpiredOnlyRes.ok, true);
  assert.equal(unexpiredOnlyRes.assessment!.policyStatus, 'UNCONFIGURED');
  assert.equal(unexpiredOnlyRes.assessment!.appliedPolicyRef, null);
  assert.equal(unexpiredOnlyRes.assessment!.overallRiskSeverity, 'UNCONFIGURED_POLICY');
  assert.equal(unexpiredOnlyRes.assessment!.batchAssessments[0].expiryStatus, 'UNCONFIGURED_THRESHOLD');
  assert.equal(unexpiredOnlyRes.assessment!.batchAssessments[0].riskSeverity, 'UNCONFIGURED_POLICY');
  assert.equal(unexpiredOnlyRes.assessment!.summary.unconfiguredThresholdBatchCount, 1);

  const mixedRes = evaluateExpiryAndBatchRisk(
    {
      assessmentId: 'exp-unconf-2',
      tenantId: TENANT_A,
      productId: PROD_1,
      warehouseId: WH_1,
      evaluationDate: '2026-12-22',
      batches: [
        makeBatch({ batchId: BATCH_1, expiryDate: '2026-12-20' }),
        makeBatch({ batchId: BATCH_2, expiryDate: '2026-12-25' }),
      ],
      policy: {
        policyId: 'pol-partial',
        policyVersion: 'v1',
        expiryBoundaryPolicy: ExpiryBoundaryPolicy.OnOrAfter,
        nearExpiryThresholdDays: null,
      },
    },
    makeOptions(),
  );
  assert.equal(mixedRes.ok, true);
  assert.equal(mixedRes.assessment!.policyStatus, 'PARTIAL_UNCONFIGURED');
  assert.equal(mixedRes.assessment!.batchAssessments[0].expiryStatus, 'EXPIRED');
  assert.equal(mixedRes.assessment!.batchAssessments[0].riskSeverity, 'CRITICAL');
  assert.equal(mixedRes.assessment!.batchAssessments[1].expiryStatus, 'UNCONFIGURED_THRESHOLD');
  assert.equal(mixedRes.assessment!.overallRiskSeverity, 'CRITICAL');
});

// ---------------------------------------------------------------------------
// 7. Threshold Boundary Conditions
// ---------------------------------------------------------------------------

test('exact threshold boundaries (<= critical, <= near, > near) and invalid critical > near policy', () => {
  const res = evaluateExpiryAndBatchRisk(
    {
      assessmentId: 'exp-thresh-bounds',
      tenantId: TENANT_A,
      productId: PROD_1,
      warehouseId: WH_1,
      evaluationDate: '2026-12-22',
      batches: [
        makeBatch({ batchId: BATCH_1, expiryDate: '2026-12-29' }), // 7 days -> CRITICAL_NEAR_EXPIRY
        makeBatch({ batchId: BATCH_2, expiryDate: '2026-12-30' }), // 8 days -> EXPIRING_SOON
        makeBatch({ batchId: BATCH_3, expiryDate: '2027-01-21' }), // 30 days -> EXPIRING_SOON
        makeBatch({ batchId: BATCH_4, expiryDate: '2027-01-22' }), // 31 days -> NOT_YET_AT_RISK
      ],
      policy: DEFAULT_POLICY,
    },
    makeOptions(),
  );
  assert.equal(res.ok, true);
  const statuses = res.assessment!.batchAssessments.map((b) => [b.batchId, b.shelfLife.daysUntilExpiry, b.expiryStatus, b.riskSeverity]);
  assert.deepEqual(statuses, [
    [BATCH_1, 7, 'CRITICAL_NEAR_EXPIRY', 'HIGH'],
    [BATCH_2, 8, 'EXPIRING_SOON', 'MEDIUM'],
    [BATCH_3, 30, 'EXPIRING_SOON', 'MEDIUM'],
    [BATCH_4, 31, 'NOT_YET_AT_RISK', 'LOW'],
  ]);
  assert.equal(res.assessment!.overallRiskSeverity, 'HIGH');
  assert.equal(res.assessment!.summary.criticalNearExpiryBatchCount, 1);
  assert.equal(res.assessment!.summary.expiringSoonBatchCount, 2);
  assert.equal(res.assessment!.summary.notYetAtRiskBatchCount, 1);
  assert.equal(res.assessment!.summary.nearExpiryVerifiedQuantity?.scaledInteger, '30000');
  assert.equal(res.assessment!.summary.totalVerifiedQuantity?.scaledInteger, '40000');

  const invalidPolicyRes = evaluateExpiryAndBatchRisk(
    {
      assessmentId: 'exp-bad-pol',
      tenantId: TENANT_A,
      productId: PROD_1,
      warehouseId: WH_1,
      evaluationDate: '2026-12-22',
      batches: [makeBatch()],
      policy: {
        ...DEFAULT_POLICY,
        nearExpiryThresholdDays: 10,
        criticalExpiryThresholdDays: 15,
      },
    },
    makeOptions(),
  );
  assert.equal(invalidPolicyRes.ok, false);
  assert.ok(invalidPolicyRes.findings.some((f) => f.code === ExpiryRiskFindingCode.InvalidPolicy));
});

// ---------------------------------------------------------------------------
// 8. Tenant, Product, Warehouse (MW-GAP-10), Unit & Lifecycle Checks
// ---------------------------------------------------------------------------

test('untrusted tenant, cross-tenant, MW-GAP-10 unavailable grant, and scope mismatches fail closed', () => {
  const untrusted = evaluateExpiryAndBatchRisk(
    {
      assessmentId: 'exp-untrusted',
      tenantId: TENANT_A,
      productId: PROD_1,
      warehouseId: WH_1,
      evaluationDate: '2026-12-22',
      batches: [makeBatch()],
      policy: DEFAULT_POLICY,
    },
    makeOptions({ trustedTenantContext: UNTRUSTED_CTX_A }),
  );
  assert.equal(untrusted.ok, false);
  assert.ok(untrusted.findings.some((f) => f.code === ExpiryRiskFindingCode.UntrustedTenantContext));

  const crossTenantBatch = evaluateExpiryAndBatchRisk(
    {
      assessmentId: 'exp-xtenant',
      tenantId: TENANT_A,
      productId: PROD_1,
      warehouseId: WH_1,
      evaluationDate: '2026-12-22',
      batches: [makeBatch({ tenantId: TENANT_B })],
      policy: DEFAULT_POLICY,
    },
    makeOptions(),
  );
  assert.equal(crossTenantBatch.ok, false);
  assert.ok(crossTenantBatch.findings.some((f) => f.code === ExpiryRiskFindingCode.CrossTenantEvidence));

  const mwGap10 = evaluateExpiryAndBatchRisk(
    {
      assessmentId: 'exp-mwgap10',
      tenantId: TENANT_A,
      productId: PROD_1,
      warehouseId: WH_1,
      evaluationDate: '2026-12-22',
      batches: [makeBatch()],
      policy: DEFAULT_POLICY,
    },
    makeOptions({ warehouseAccessGrant: GRANT_UNAVAILABLE }),
  );
  assert.equal(mwGap10.ok, false);
  assert.ok(mwGap10.findings.some((f) => f.code === ExpiryRiskFindingCode.UnverifiableWarehouseReference));

  const crossGrant = evaluateExpiryAndBatchRisk(
    {
      assessmentId: 'exp-xgrant',
      tenantId: TENANT_A,
      productId: PROD_1,
      warehouseId: WH_1,
      evaluationDate: '2026-12-22',
      batches: [makeBatch()],
      policy: DEFAULT_POLICY,
    },
    makeOptions({ warehouseAccessGrant: GRANT_TENANT_B }),
  );
  assert.equal(crossGrant.ok, false);
  assert.ok(crossGrant.findings.some((f) => f.code === ExpiryRiskFindingCode.CrossTenantEvidence));

  const unauthWh = evaluateExpiryAndBatchRisk(
    {
      assessmentId: 'exp-unauth-wh',
      tenantId: TENANT_A,
      productId: PROD_1,
      warehouseId: WH_2,
      evaluationDate: '2026-12-22',
      batches: [makeBatch({ warehouseId: WH_2 })],
      policy: DEFAULT_POLICY,
    },
    makeOptions(),
  );
  assert.equal(unauthWh.ok, false);
  assert.ok(unauthWh.findings.some((f) => f.code === ExpiryRiskFindingCode.UnauthorizedWarehouseReference));

  const prodMismatch = evaluateExpiryAndBatchRisk(
    {
      assessmentId: 'exp-prod-mis',
      tenantId: TENANT_A,
      productId: PROD_1,
      warehouseId: WH_1,
      evaluationDate: '2026-12-22',
      batches: [makeBatch({ productId: PROD_2 })],
      policy: DEFAULT_POLICY,
    },
    makeOptions(),
  );
  assert.equal(prodMismatch.ok, false);
  assert.ok(prodMismatch.findings.some((f) => f.code === ExpiryRiskFindingCode.ProductMismatch));

  const whMismatch = evaluateExpiryAndBatchRisk(
    {
      assessmentId: 'exp-wh-mis',
      tenantId: TENANT_A,
      productId: PROD_1,
      warehouseId: WH_1,
      evaluationDate: '2026-12-22',
      batches: [makeBatch({ warehouseId: WH_2 })],
      policy: DEFAULT_POLICY,
    },
    makeOptions(),
  );
  assert.equal(whMismatch.ok, false);
  assert.ok(whMismatch.findings.some((f) => f.code === ExpiryRiskFindingCode.WarehouseMismatch));

  const unitMismatch = evaluateExpiryAndBatchRisk(
    {
      assessmentId: 'exp-unit-mis',
      tenantId: TENANT_A,
      productId: PROD_1,
      warehouseId: WH_1,
      baseUnitId: UNIT_L,
      evaluationDate: '2026-12-22',
      batches: [makeBatch({ baseUnitId: UNIT_KG })],
      policy: DEFAULT_POLICY,
    },
    makeOptions(),
  );
  assert.equal(unitMismatch.ok, false);
  assert.ok(unitMismatch.findings.some((f) => f.code === ExpiryRiskFindingCode.UnitMismatch));
});

test('non-active batch lifecycle status emits info finding while invalid lifecycle status fails closed', () => {
  const quarRes = evaluateExpiryAndBatchRisk(
    {
      assessmentId: 'exp-quar',
      tenantId: TENANT_A,
      productId: PROD_1,
      warehouseId: WH_1,
      evaluationDate: '2026-12-22',
      batches: [makeBatch({ lifecycleStatus: BatchLifecycleStatus.Quarantined })],
      policy: DEFAULT_POLICY,
    },
    makeOptions(),
  );
  assert.equal(quarRes.ok, true);
  assert.ok(quarRes.findings.some((f) => f.code === ExpiryRiskFindingCode.BatchNotActiveLifecycle));

  const badLifecycle = evaluateExpiryAndBatchRisk(
    {
      assessmentId: 'exp-bad-lc',
      tenantId: TENANT_A,
      productId: PROD_1,
      warehouseId: WH_1,
      evaluationDate: '2026-12-22',
      batches: [makeBatch({ lifecycleStatus: 'expired' as BatchLifecycleStatus })],
      policy: DEFAULT_POLICY,
    },
    makeOptions(),
  );
  assert.equal(badLifecycle.ok, false);
  assert.ok(badLifecycle.findings.some((f) => f.code === ExpiryRiskFindingCode.InvalidLifecycleStatus));
});

// ---------------------------------------------------------------------------
// 9. Missing, Stale, Incomplete, Conflicting Evidence & P3.8.2 Snapshot Input
// ---------------------------------------------------------------------------

test('stale, conflicting, future-dated, and no-referenceTime evidence downgrade quality accurately', () => {
  const staleRes = evaluateExpiryAndBatchRisk(
    {
      assessmentId: 'exp-stale',
      tenantId: TENANT_A,
      productId: PROD_1,
      warehouseId: WH_1,
      evaluationDate: '2026-12-22',
      batches: [
        makeBatch({
          source: makeSource({ observedAt: '2026-12-22T07:00:00.000Z' }) as BatchExpiryInputItem['source'],
        }),
      ],
      policy: DEFAULT_POLICY,
    },
    makeOptions(),
  );
  assert.equal(staleRes.ok, true);
  assert.equal(staleRes.overallDataQualityStatus, 'STALE');
  assert.equal(staleRes.overallEvidenceConfidence, 'LOW');
  assert.ok(staleRes.findings.some((f) => f.code === ExpiryRiskFindingCode.StaleBatchEvidence));

  const conflictRes = evaluateExpiryAndBatchRisk(
    {
      assessmentId: 'exp-conflict',
      tenantId: TENANT_A,
      productId: PROD_1,
      warehouseId: WH_1,
      evaluationDate: '2026-12-22',
      batches: [
        makeBatch({
          source: makeSource({ condition: EvidenceCondition.Conflicting }) as BatchExpiryInputItem['source'],
        }),
      ],
      policy: DEFAULT_POLICY,
    },
    makeOptions(),
  );
  assert.equal(conflictRes.ok, true);
  assert.equal(conflictRes.overallDataQualityStatus, 'UNRELIABLE_EVIDENCE');
  assert.equal(conflictRes.assessment!.batchAssessments[0].expiryStatus, 'UNRELIABLE_EVIDENCE');
  assert.equal(conflictRes.assessment!.batchAssessments[0].riskSeverity, 'INDETERMINATE');
  assert.ok(conflictRes.findings.some((f) => f.code === ExpiryRiskFindingCode.UnreliableSourceCondition));

  const futureRes = evaluateExpiryAndBatchRisk(
    {
      assessmentId: 'exp-future-obs',
      tenantId: TENANT_A,
      productId: PROD_1,
      warehouseId: WH_1,
      evaluationDate: '2026-12-22',
      batches: [
        makeBatch({
          source: makeSource({ observedAt: '2026-12-22T12:00:00.000Z' }) as BatchExpiryInputItem['source'],
        }),
      ],
      policy: DEFAULT_POLICY,
    },
    makeOptions(),
  );
  assert.equal(futureRes.ok, false);
  assert.ok(futureRes.findings.some((f) => f.code === ExpiryRiskFindingCode.FutureDatedEvidence));

  const noRefRes = evaluateExpiryAndBatchRisk(
    {
      assessmentId: 'exp-noref',
      tenantId: TENANT_A,
      productId: PROD_1,
      warehouseId: WH_1,
      evaluationDate: '2026-12-22',
      batches: [makeBatch()],
      policy: DEFAULT_POLICY,
    },
    makeOptions({ referenceTime: null }),
  );
  assert.equal(noRefRes.ok, true);
  assert.equal(noRefRes.overallDataQualityStatus, 'QUALIFIED');
  assert.equal(noRefRes.overallEvidenceConfidence, 'UNVERIFIED');
  assert.ok(noRefRes.findings.some((f) => f.code === ExpiryRiskFindingCode.FreshnessUnverifiedNoReferenceTime));
});

test('consumes validated P3.8.2 inventoryEvidenceSnapshots carrying batch_expiry entries', () => {
  const snapRes = validateAndNormalizeInventoryEvidenceSnapshot(
    {
      schemaVersion: INVENTORY_EVIDENCE_SCHEMA_VERSION,
      snapshotId: 'snap-p385-001',
      tenantId: TENANT_A,
      productId: PROD_1,
      warehouseId: WH_1,
      isBatchTracked: true,
      generatedAt: '2026-12-22T09:50:00.000Z',
      observationWindow: {
        startDate: '2026-12-01',
        endDate: '2026-12-22',
        timezone: 'UTC',
      },
      entries: [
        {
          category: SupportedEvidenceCategory.AvailableQuantity,
          availability: EvidenceAvailabilityState.Present,
          value: { scaledInteger: '5000', scale: QUANTITY_SCALE },
          source: makeSource({ sourceRefId: 'src-avail', sourceSystem: 'stock_projection' }),
        },
        {
          category: SupportedEvidenceCategory.ReservedQuantity,
          availability: EvidenceAvailabilityState.Present,
          value: { scaledInteger: '0', scale: QUANTITY_SCALE },
          source: makeSource({ sourceRefId: 'src-resv', sourceSystem: 'stock_projection' }),
        },
        {
          category: SupportedEvidenceCategory.BatchExpiry,
          availability: EvidenceAvailabilityState.Present,
          value: {
            batchId: BATCH_2,
            lifecycleStatus: BatchLifecycleStatus.Active,
            expiryDate: '2027-01-05',
          },
          source: makeSource({ sourceRefId: 'src-batch-snap', sourceSystem: 'batch_projection' }),
        },
        {
          category: SupportedEvidenceCategory.WarehouseLocation,
          availability: EvidenceAvailabilityState.Present,
          value: { warehouseId: WH_1, locationId: 'bin-a1' },
          source: makeSource({ sourceRefId: 'src-wh', sourceSystem: 'stock_projection' }),
        },
        {
          category: SupportedEvidenceCategory.SourceFreshness,
          availability: EvidenceAvailabilityState.Present,
          value: {
            declaredRevision: 'rev-1',
            declaredCondition: EvidenceCondition.Verified,
            declaredObservedAt: '2026-12-22T09:30:00.000Z',
          },
          source: makeSource({ sourceRefId: 'src-fresh', sourceSystem: 'stock_projection' }),
        },
      ],
    },
    {
      trustedTenantContext: TRUSTED_CTX_A,
      warehouseAccessGrant: GRANT_WH1,
      referenceTime: REF_TIME,
    },
  );
  assert.equal(snapRes.ok, true);
  assert.ok(snapRes.snapshot);

  const res = evaluateExpiryAndBatchRisk(
    {
      assessmentId: 'exp-from-snap',
      tenantId: TENANT_A,
      productId: PROD_1,
      warehouseId: WH_1,
      baseUnitId: UNIT_L,
      evaluationDate: '2026-12-22',
      inventoryEvidenceSnapshots: [{ snapshot: snapRes.snapshot, quality: snapRes.quality }],
      policy: DEFAULT_POLICY,
    },
    makeOptions(),
  );
  assert.equal(res.ok, true);
  assert.equal(res.assessment!.batchAssessments.length, 1);
  assert.equal(res.assessment!.batchAssessments[0].batchId, BATCH_2);
  assert.equal(res.assessment!.batchAssessments[0].expiryStatus, 'EXPIRING_SOON');
  assert.equal(res.assessment!.batchAssessments[0].shelfLife.daysUntilExpiry, 14);
  assert.equal(res.assessment!.batchAssessments[0].quantityStatus, 'MISSING_QUANTITY');
  assert.equal(res.assessment!.summary.hasUnquantifiedRiskBatches, true);
});

// ---------------------------------------------------------------------------
// 10. Verified vs Unverified vs Missing Batch Quantities
// ---------------------------------------------------------------------------

test('only trusted batch quantity sources contribute to verified totals; missing quantity is never zero', () => {
  const res = evaluateExpiryAndBatchRisk(
    {
      assessmentId: 'exp-qty-prov',
      tenantId: TENANT_A,
      productId: PROD_1,
      warehouseId: WH_1,
      evaluationDate: '2026-12-22',
      batches: [
        makeBatch({
          batchId: BATCH_1,
          expiryDate: '2026-12-20',
          quantityEvidence: {
            scaledInteger: '4000',
            scale: QUANTITY_SCALE,
            source: makeSource({ sourceRefId: 'src-q1', sourceSystem: 'batch_projection' }) as NonNullable<BatchExpiryInputItem['quantityEvidence']>['source'],
          },
        }),
        makeBatch({
          batchId: BATCH_2,
          expiryDate: '2026-12-21',
          quantityEvidence: {
            scaledInteger: '9000',
            scale: QUANTITY_SCALE,
            source: makeSource({ sourceRefId: 'src-q2', sourceSystem: 'manual_guess' }) as NonNullable<BatchExpiryInputItem['quantityEvidence']>['source'],
          },
        }),
        makeBatch({
          batchId: BATCH_3,
          expiryDate: '2026-12-25',
          quantityEvidence: null,
        }),
      ],
      policy: DEFAULT_POLICY,
    },
    makeOptions(),
  );
  assert.equal(res.ok, true);
  const [b1, b2, b3] = res.assessment!.batchAssessments;
  assert.equal(b1.quantityStatus, 'VERIFIED_BATCH_QUANTITY');
  assert.equal(b2.quantityStatus, 'UNVERIFIED_PROVENANCE');
  assert.equal(b2.verifiedQuantity, null);
  assert.equal(b3.quantityStatus, 'MISSING_QUANTITY');
  assert.equal(b3.verifiedQuantity, null);

  assert.equal(res.assessment!.summary.verifiedQuantityBatchCount, 1);
  assert.equal(res.assessment!.summary.missingQuantityBatchCount, 1);
  assert.equal(res.assessment!.summary.expiredVerifiedQuantity?.scaledInteger, '4000');
  assert.equal(res.assessment!.summary.totalVerifiedQuantity?.scaledInteger, '4000');
  assert.equal(res.assessment!.summary.hasUnquantifiedRiskBatches, true);
  assert.ok(res.findings.some((f) => f.code === ExpiryRiskFindingCode.UnverifiedBatchQuantity));
  assert.ok(res.findings.some((f) => f.code === ExpiryRiskFindingCode.MissingBatchQuantity));
});

// ---------------------------------------------------------------------------
// 11. Duplicate Rejection & Deterministic Ordering
// ---------------------------------------------------------------------------

test('duplicate batchId fails closed and ordering is strictly (expiryDate asc nulls last, batchId asc)', () => {
  const dupRes = evaluateExpiryAndBatchRisk(
    {
      assessmentId: 'exp-dup',
      tenantId: TENANT_A,
      productId: PROD_1,
      warehouseId: WH_1,
      evaluationDate: '2026-12-22',
      batches: [
        makeBatch({ batchId: BATCH_1, expiryDate: '2027-01-01' }),
        makeBatch({ batchId: BATCH_1, expiryDate: '2027-02-01' }),
      ],
      policy: DEFAULT_POLICY,
    },
    makeOptions(),
  );
  assert.equal(dupRes.ok, false);
  assert.ok(dupRes.findings.some((f) => f.code === ExpiryRiskFindingCode.DuplicateBatchEvidence));

  const orderRes = evaluateExpiryAndBatchRisk(
    {
      assessmentId: 'exp-order',
      tenantId: TENANT_A,
      productId: PROD_1,
      warehouseId: WH_1,
      evaluationDate: '2026-12-22',
      batches: [
        makeBatch({ batchId: BATCH_4, expiryDate: null }),
        makeBatch({ batchId: BATCH_3, expiryDate: '2027-01-10' }),
        makeBatch({ batchId: BATCH_2, expiryDate: '2027-01-10' }),
        makeBatch({ batchId: BATCH_1, expiryDate: '2026-12-25' }),
      ],
      policy: DEFAULT_POLICY,
    },
    makeOptions(),
  );
  assert.equal(orderRes.ok, true);
  assert.deepEqual(
    orderRes.assessment!.batchAssessments.map((b) => b.batchId),
    [BATCH_1, BATCH_2, BATCH_3, BATCH_4],
  );
});

// ---------------------------------------------------------------------------
// 12. Large BigInt Quantities & Sum Overflow
// ---------------------------------------------------------------------------

test('summed verified batch quantities overflowing MAX_INVENTORY_SCALED_QUANTITY fail closed', () => {
  const maxStr = MAX_INVENTORY_SCALED_QUANTITY.toString();
  const res = evaluateExpiryAndBatchRisk(
    {
      assessmentId: 'exp-overflow',
      tenantId: TENANT_A,
      productId: PROD_1,
      warehouseId: WH_1,
      evaluationDate: '2026-12-22',
      batches: [
        makeBatch({
          batchId: BATCH_1,
          quantityEvidence: {
            scaledInteger: maxStr,
            scale: QUANTITY_SCALE,
            source: makeSource({ sourceRefId: 'src-o1' }) as NonNullable<BatchExpiryInputItem['quantityEvidence']>['source'],
          },
        }),
        makeBatch({
          batchId: BATCH_2,
          quantityEvidence: {
            scaledInteger: '1',
            scale: QUANTITY_SCALE,
            source: makeSource({ sourceRefId: 'src-o2' }) as NonNullable<BatchExpiryInputItem['quantityEvidence']>['source'],
          },
        }),
      ],
      policy: DEFAULT_POLICY,
    },
    makeOptions(),
  );
  assert.equal(res.ok, false);
  assert.ok(res.findings.some((f) => f.code === ExpiryRiskFindingCode.ArithmeticOverflow));
});

// ---------------------------------------------------------------------------
// 13. Unsafe Objects, Immutability, Determinism & JSON Safety
// ---------------------------------------------------------------------------

test('rejects __proto__, getter traps without invoking them, and non-plain objects', () => {
  const protoInput = JSON.parse(
    `{"assessmentId":"exp-p","tenantId":"${TENANT_A}","productId":"${PROD_1}","warehouseId":"${WH_1}","evaluationDate":"2026-12-22","batches":[],"__proto__":{"polluted":true}}`,
  );
  const protoRes = evaluateExpiryAndBatchRisk(protoInput, makeOptions());
  assert.equal(protoRes.ok, false);
  assert.ok(protoRes.findings.some((f) => f.code === ExpiryRiskFindingCode.PrototypePollutionKey));

  let getterInvoked = false;
  const getterObj: Record<string, unknown> = {
    assessmentId: 'exp-getter',
    tenantId: TENANT_A,
    productId: PROD_1,
    warehouseId: WH_1,
    evaluationDate: '2026-12-22',
    batches: [],
  };
  Object.defineProperty(getterObj, 'policy', {
    enumerable: true,
    get() {
      getterInvoked = true;
      return DEFAULT_POLICY;
    },
  });
  const getterRes = evaluateExpiryAndBatchRisk(getterObj, makeOptions());
  assert.equal(getterRes.ok, false);
  assert.equal(getterInvoked, false);
  assert.ok(getterRes.findings.some((f) => f.code === ExpiryRiskFindingCode.UnsafeObjectStructure));

  const dateObj = evaluateExpiryAndBatchRisk(new Date(), makeOptions());
  assert.equal(dateObj.ok, false);
  assert.ok(dateObj.findings.some((f) => f.code === ExpiryRiskFindingCode.MalformedInput));

  const nestedNonPlain = evaluateExpiryAndBatchRisk(
    {
      assessmentId: 'exp-map',
      tenantId: TENANT_A,
      productId: PROD_1,
      warehouseId: WH_1,
      evaluationDate: '2026-12-22',
      batches: [new Map() as unknown as BatchExpiryInputItem],
    },
    makeOptions(),
  );
  assert.equal(nestedNonPlain.ok, false);
  assert.ok(nestedNonPlain.findings.some((f) => f.code === ExpiryRiskFindingCode.UnsafeObjectStructure));
});

test('deeply frozen output, zero caller mutation, repeated determinism, and JSON safety (no raw bigint)', () => {
  const input = Object.freeze({
    assessmentId: 'exp-det-001',
    tenantId: TENANT_A,
    productId: PROD_1,
    warehouseId: WH_1,
    baseUnitId: UNIT_L,
    evaluationDate: '2026-12-22',
    batches: Object.freeze([
      Object.freeze(makeBatch({ batchId: BATCH_2, expiryDate: '2027-01-10' })),
      Object.freeze(makeBatch({ batchId: BATCH_1, expiryDate: '2026-12-25' })),
    ]),
    policy: Object.freeze({ ...DEFAULT_POLICY }),
  });

  const snapshotBefore = JSON.stringify(input);
  const res1 = evaluateExpiryAndBatchRisk(input, makeOptions());
  const res2 = evaluateExpiryAndBatchRisk(input, makeOptions());
  assert.equal(JSON.stringify(input), snapshotBefore);
  assert.equal(res1.ok, true);
  assert.equal(res2.ok, true);
  assert.equal(Object.isFrozen(res1), true);
  assert.equal(Object.isFrozen(res1.assessment), true);
  assert.equal(Object.isFrozen(res1.assessment!.batchAssessments), true);
  assert.equal(Object.isFrozen(res1.assessment!.summary), true);

  const json1 = serializeExpiryRiskAssessmentForJson(res1.assessment!);
  const json2 = serializeExpiryRiskAssessmentForJson(res2.assessment!);
  assert.deepEqual(json1, json2);
  assert.equal(JSON.stringify(json1), JSON.stringify(res1.assessment));
});
