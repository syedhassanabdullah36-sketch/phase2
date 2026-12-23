import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DEAD_STOCK_EXCESS_ALGORITHM_VERSION,
  DEAD_STOCK_EXCESS_NON_CLAIMS,
  DEAD_STOCK_EXCESS_SCHEMA_VERSION,
  evaluateDeadStockAndExcessInventory,
  InventoryMovementRiskFindingCode,
  serializeDeadStockExcessAssessmentForJson,
  type DeadStockExcessPolicy,
  type MovementHistoryEvidenceInput,
} from '../src/shared/deadStockExcessIntelligence.ts';
import {
  buildDemandProfile,
  DEMAND_INTELLIGENCE_SCHEMA_VERSION,
  DemandForecastMethod,
  DemandPeriodStatus,
  DemandRoundingMode,
  generateDemandForecast,
  validateDemandEvidence,
} from '../src/shared/demandIntelligence.ts';
import { evaluateExpiryAndBatchRisk } from '../src/shared/expiryBatchRisk.ts';
import {
  BatchLifecycleStatus,
  ExpiryBoundaryPolicy,
  type BatchId,
} from '../src/shared/batchInventory.ts';
import { QUANTITY_SCALE } from '../src/shared/constants.ts';
import {
  EvidenceAvailabilityState,
  INVENTORY_EVIDENCE_SCHEMA_VERSION,
  SupportedEvidenceCategory,
  validateAndNormalizeInventoryEvidenceSnapshot,
} from '../src/shared/inventoryEvidenceContracts.ts';
import { MAX_INVENTORY_SCALED_QUANTITY } from '../src/shared/inventory.ts';
import { EvidenceCondition } from '../src/shared/planningContracts.ts';
import {
  evaluateStockHealthAndRisk,
  type P36AvailabilityAuthorityInput,
} from '../src/shared/stockHealthRisk.ts';
import type { ProductId } from '../src/shared/catalogue.ts';
import type { UnitId } from '../src/shared/catalogueTaxonomy.ts';
import type { TenantContext, TenantId } from '../src/shared/security.ts';
import type { WarehouseAccessGrant } from '../src/shared/securityTenantIsolationContracts.ts';
import type { WarehouseId } from '../src/shared/warehouse.ts';

const TENANT_A = 'tenant-alpha' as TenantId;
const TENANT_B = 'tenant-beta' as TenantId;
const PROD_1 = 'prod-rice-001' as ProductId;
const PROD_2 = 'prod-oil-002' as ProductId;
const WH_1 = 'wh-karachi-01' as WarehouseId;
const WH_2 = 'wh-lahore-02' as WarehouseId;
const UNIT_KG = 'unit-kg' as UnitId;
const UNIT_L = 'unit-liter' as UnitId;

const TRUSTED_CTX_A: TenantContext = Object.freeze({
  tenantId: TENANT_A,
  isolationMode: 'strict_row_scoped',
  source: 'auth_token',
});

const UNTRUSTED_CTX_A: TenantContext = Object.freeze({
  tenantId: TENANT_A,
  isolationMode: 'strict_row_scoped',
  source: 'header_unverified',
});

const GRANT_WH1: WarehouseAccessGrant = Object.freeze({
  status: 'explicit_allowlist',
  tenantId: TENANT_A,
  source: 'server_verified_allowlist',
  allowedWarehouseIds: Object.freeze([WH_1]),
  isPersisted: false,
  grantsWarehouseAccessByDefault: false,
});

const GRANT_UNAVAILABLE: WarehouseAccessGrant = Object.freeze({
  status: 'unavailable',
  tenantId: TENANT_A,
  source: 'unconfigured',
  allowedWarehouseIds: Object.freeze([] as const),
  isPersisted: false,
  grantsWarehouseAccessByDefault: false,
});

const REF_TIME = '2026-06-15T12:00:00Z';
const EVAL_DATE = '2026-06-15';

function makeP36Snapshot(overrides: Partial<P36AvailabilityAuthorityInput> = {}): P36AvailabilityAuthorityInput {
  return {
    ok: true,
    isReadOnly: true,
    executionAuthorized: false,
    mutatedState: false,
    tenantId: TENANT_A,
    warehouseId: WH_1,
    productId: PROD_1,
    baseUnitId: UNIT_KG,
    availabilityBasis: 'physical_available',
    reservationSubtractedOnce: true,
    totalNetAvailableQty: '100000', // 100.000
    completeness: { isComplete: true, status: 'complete' },
    asOf: '2026-06-15T11:30:00Z',
    snapshotRefId: 'p36-snap-001',
    ...overrides,
  };
}

function makeMovementHistory(
  overrides: Partial<MovementHistoryEvidenceInput> = {},
): MovementHistoryEvidenceInput {
  return {
    recordId: 'mov-rec-001',
    tenantId: TENANT_A,
    productId: PROD_1,
    warehouseId: WH_1,
    baseUnitId: UNIT_KG,
    availabilityState: EvidenceAvailabilityState.Present,
    semanticType: 'verified_historical_sales_or_demand',
    observationWindow: {
      startDate: '2026-01-01',
      endDate: '2026-06-15',
      timezone: 'UTC',
    },
    lastMovementDate: '2026-03-01', // 106 days before 2026-06-15
    outboundQuantityInWindow: { scaledInteger: '5000', scale: QUANTITY_SCALE },
    movementCountInWindow: 2,
    hasCompleteHistory: true,
    source: {
      sourceRefId: 'src-mov-001',
      sourceSystem: 'verified_sales_history',
      sourceRevision: 'rev-1',
      tenantId: TENANT_A,
      observedAt: '2026-06-15T11:00:00Z',
      condition: EvidenceCondition.Verified,
    },
    ...overrides,
  };
}

function makeDemandProfile(dailyQtyStrings: readonly string[], startDate = '2026-06-08', endDate = '2026-06-14', condition: EvidenceCondition = EvidenceCondition.Verified) {
  const observations = dailyQtyStrings.map((qty, idx) => {
    const day = 8 + idx;
    const date = `2026-06-${String(day).padStart(2, '0')}`;
    const isZero = qty === '0';
    return {
      observationId: `obs-${idx + 1}`,
      tenantId: TENANT_A,
      productId: PROD_1,
      warehouseId: WH_1,
      baseUnitId: UNIT_KG,
      period: { startDate: date, endDate: date, timezone: 'UTC' },
      semanticType: 'caller_supplied_historical_demand' as const,
      status: isZero ? DemandPeriodStatus.ZeroDemand : DemandPeriodStatus.Observed,
      quantity: { scaledInteger: qty, scale: QUANTITY_SCALE },
      source: {
        sourceRefId: `dmd-src-${idx + 1}`,
        sourceSystem: 'verified_sales_history',
        sourceRevision: 'rev-1',
        tenantId: TENANT_A,
        observedAt: '2026-06-15T10:00:00Z',
        condition,
      },
      exclusionReason: null,
    };
  });

  const validated = validateDemandEvidence(
    {
      schemaVersion: DEMAND_INTELLIGENCE_SCHEMA_VERSION,
      evidenceId: 'dmd-ev-001',
      tenantId: TENANT_A,
      productId: PROD_1,
      warehouseId: WH_1,
      baseUnitId: UNIT_KG,
      observationWindow: { startDate, endDate, timezone: 'UTC' },
      generatedAt: '2026-06-15T10:30:00Z',
      observations,
    },
    {
      trustedTenantContext: TRUSTED_CTX_A,
      warehouseAccessGrant: GRANT_WH1,
      verifiedProductIds: [PROD_1],
      referenceTime: REF_TIME,
    },
  );
  assert.equal(validated.ok, true, JSON.stringify(validated.quality.findings));
  assert.ok(validated.evidence);
  const profileRes = buildDemandProfile(validated.evidence, validated.quality);
  assert.equal(profileRes.ok, true);
  assert.ok(profileRes.profile);
  return { evidence: validated.evidence, quality: validated.quality, profile: profileRes.profile };
}

const FULL_POLICY: DeadStockExcessPolicy = {
  policyId: 'pol-dse-001',
  policyVersion: 'v1',
  deadStockInactivityThresholdDays: 90,
  slowMovingInactivityThresholdDays: 30,
  slowMovingMaxDailyVelocityScaled: '2000', // 2.000/day
  slowMovingMinWindowDays: 7,
  excessCoverageThresholdDaysScaled: '30000', // 30.000 days
  excessQuantityCapScaled: '150000', // 150.000 units
  minDemandCoverageRatioBps: 5000,
  allowNonCalibratedForecastForExcess: false,
  roundingMode: DemandRoundingMode.HalfUp,
  maxEvidenceAgeMs: 86_400_000,
};

test('1. verified historical inactivity vs absent movement history (never infers dead stock from zero demand)', () => {
  const { profile: zeroProfile } = makeDemandProfile(['0', '0', '0', '0', '0', '0', '0']);

  // Zero demand + ABSENT movement history => NOT dead stock!
  const absentRes = evaluateDeadStockAndExcessInventory(
    {
      assessmentId: 'dse-absent-001',
      tenantId: TENANT_A,
      productId: PROD_1,
      warehouseId: WH_1,
      baseUnitId: UNIT_KG,
      evaluationDate: EVAL_DATE,
      p36AvailabilitySnapshot: makeP36Snapshot(),
      demandProfile: zeroProfile,
      policy: FULL_POLICY,
    },
    { trustedTenantContext: TRUSTED_CTX_A, warehouseAccessGrant: GRANT_WH1, referenceTime: REF_TIME },
  );
  assert.equal(absentRes.ok, true);
  assert.ok(absentRes.assessment);
  assert.equal(absentRes.assessment.schemaVersion, DEAD_STOCK_EXCESS_SCHEMA_VERSION);
  assert.equal(absentRes.assessment.algorithmVersion, DEAD_STOCK_EXCESS_ALGORITHM_VERSION);
  assert.equal(absentRes.assessment.deadStock.status, 'ABSENT_MOVEMENT_HISTORY');
  assert.equal(absentRes.assessment.deadStock.isVerifiedInactivity, false);
  assert.equal(absentRes.assessment.deadStock.isAssumedDeadFromZeroDemand, false);
  assert.equal(absentRes.assessment.deadStock.riskSeverity, 'INDETERMINATE');
  assert.ok(
    absentRes.findings.some((f) => f.code === InventoryMovementRiskFindingCode.DemandZeroWithoutMovementHistory),
  );
  assert.deepEqual(absentRes.assessment.nonClaims, DEAD_STOCK_EXCESS_NON_CLAIMS);

  // Verified inactivity (106 days >= 90 days) => POTENTIAL_DEAD_STOCK
  const verifiedRes = evaluateDeadStockAndExcessInventory(
    {
      assessmentId: 'dse-dead-001',
      tenantId: TENANT_A,
      productId: PROD_1,
      warehouseId: WH_1,
      baseUnitId: UNIT_KG,
      evaluationDate: EVAL_DATE,
      p36AvailabilitySnapshot: makeP36Snapshot(),
      movementHistory: makeMovementHistory({ lastMovementDate: '2026-03-01' }),
      policy: FULL_POLICY,
    },
    { trustedTenantContext: TRUSTED_CTX_A, warehouseAccessGrant: GRANT_WH1, referenceTime: REF_TIME },
  );
  assert.equal(verifiedRes.ok, true);
  assert.equal(verifiedRes.assessment?.deadStock.status, 'POTENTIAL_DEAD_STOCK');
  assert.equal(verifiedRes.assessment?.deadStock.isVerifiedInactivity, true);
  assert.equal(verifiedRes.assessment?.deadStock.inactivityBasis, 'verified_last_movement_date');
  assert.equal(verifiedRes.assessment?.deadStock.daysSinceLastMovement, 106);
  assert.equal(verifiedRes.assessment?.deadStock.riskSeverity, 'HIGH');
  assert.equal(verifiedRes.assessment?.slowMoving.status, 'ZERO_MOVEMENT_SEE_DEAD_STOCK');

  // Complete full zero-movement window (100 days >= 90 days) => POTENTIAL_DEAD_STOCK
  const fullWinRes = evaluateDeadStockAndExcessInventory(
    {
      assessmentId: 'dse-dead-win-001',
      tenantId: TENANT_A,
      productId: PROD_1,
      warehouseId: WH_1,
      baseUnitId: UNIT_KG,
      evaluationDate: EVAL_DATE,
      p36AvailabilitySnapshot: makeP36Snapshot(),
      movementHistory: makeMovementHistory({
        lastMovementDate: null,
        observationWindow: { startDate: '2026-03-08', endDate: '2026-06-15', timezone: 'UTC' }, // 100 days
        outboundQuantityInWindow: { scaledInteger: '0', scale: QUANTITY_SCALE },
        movementCountInWindow: 0,
        hasCompleteHistory: true,
      }),
      policy: FULL_POLICY,
    },
    { trustedTenantContext: TRUSTED_CTX_A, warehouseAccessGrant: GRANT_WH1, referenceTime: REF_TIME },
  );
  assert.equal(fullWinRes.ok, true);
  assert.equal(fullWinRes.assessment?.deadStock.status, 'POTENTIAL_DEAD_STOCK');
  assert.equal(fullWinRes.assessment?.deadStock.inactivityBasis, 'verified_zero_movement_full_window');
  assert.equal(fullWinRes.assessment?.deadStock.verifiedInactiveWindowDays, 100);
});

test('2. zero, missing, negative, and unreliable demand evidence', () => {
  const { profile: zeroProfile } = makeDemandProfile(['0', '0', '0', '0', '0', '0', '0']);
  const zeroRes = evaluateDeadStockAndExcessInventory(
    {
      assessmentId: 'dse-zero-dmd',
      tenantId: TENANT_A,
      productId: PROD_1,
      warehouseId: WH_1,
      baseUnitId: UNIT_KG,
      evaluationDate: EVAL_DATE,
      p36AvailabilitySnapshot: makeP36Snapshot(),
      demandProfile: zeroProfile,
      policy: { ...FULL_POLICY, excessQuantityCapScaled: null },
    },
    { trustedTenantContext: TRUSTED_CTX_A, warehouseAccessGrant: GRANT_WH1, referenceTime: REF_TIME },
  );
  assert.equal(zeroRes.ok, true);
  assert.equal(zeroRes.assessment?.excessInventory.status, 'UNAVAILABLE_NO_DEMAND_BASIS');
  assert.equal(zeroRes.assessment?.excessInventory.estimatedDaysOfCoverage, null);
  assert.ok(zeroRes.findings.some((f) => f.code === InventoryMovementRiskFindingCode.ZeroDemandRate));

  // Negative demand rejected
  const negProfile = {
    ...zeroProfile,
    observedDemand: {
      ...zeroProfile.observedDemand,
      averageDailyDemand: {
        scaledInteger: '-1000',
        scale: QUANTITY_SCALE,
        decimalString: '-1.000',
        isExplicitZero: false,
      },
    },
  };
  const negRes = evaluateDeadStockAndExcessInventory(
    {
      assessmentId: 'dse-neg-dmd',
      tenantId: TENANT_A,
      productId: PROD_1,
      warehouseId: WH_1,
      baseUnitId: UNIT_KG,
      evaluationDate: EVAL_DATE,
      p36AvailabilitySnapshot: makeP36Snapshot(),
      demandProfile: negProfile,
      policy: FULL_POLICY,
    },
    { trustedTenantContext: TRUSTED_CTX_A, warehouseAccessGrant: GRANT_WH1, referenceTime: REF_TIME },
  );
  assert.equal(negRes.ok, false);
  assert.ok(negRes.findings.some((f) => f.code === InventoryMovementRiskFindingCode.NegativeDemandForbidden));

  // Unreliable demand profile excluded
  const { profile: unreliableProfile } = makeDemandProfile(
    ['1000', '1000', '1000', '1000', '1000', '1000', '1000'],
    '2026-06-08',
    '2026-06-14',
    EvidenceCondition.Conflicting,
  );
  const unrelRes = evaluateDeadStockAndExcessInventory(
    {
      assessmentId: 'dse-unrel-dmd',
      tenantId: TENANT_A,
      productId: PROD_1,
      warehouseId: WH_1,
      baseUnitId: UNIT_KG,
      evaluationDate: EVAL_DATE,
      p36AvailabilitySnapshot: makeP36Snapshot(),
      demandProfile: unreliableProfile,
      policy: { ...FULL_POLICY, excessQuantityCapScaled: null },
    },
    { trustedTenantContext: TRUSTED_CTX_A, warehouseAccessGrant: GRANT_WH1, referenceTime: REF_TIME },
  );
  assert.equal(unrelRes.ok, true);
  assert.equal(unrelRes.assessment?.excessInventory.status, 'UNRELIABLE_EVIDENCE');
  assert.equal(unrelRes.assessment?.slowMoving.status, 'UNRELIABLE_EVIDENCE');
});

test('3. non-calibrated forecast withheld by default and explicitly marked on opt-in', () => {
  const { evidence, quality } = makeDemandProfile(['2000', '2000', '2000', '2000', '2000', '2000', '2000']);
  const fcRes = generateDemandForecast(evidence, quality, {
    method: DemandForecastMethod.SimpleMovingAverage,
    horizonDays: 10,
    windowSize: 7,
    roundingMode: DemandRoundingMode.HalfUp,
  });
  assert.equal(fcRes.ok, true);
  assert.ok(fcRes.forecast);

  // Denied by default
  const deniedRes = evaluateDeadStockAndExcessInventory(
    {
      assessmentId: 'dse-fc-denied',
      tenantId: TENANT_A,
      productId: PROD_1,
      warehouseId: WH_1,
      baseUnitId: UNIT_KG,
      evaluationDate: EVAL_DATE,
      p36AvailabilitySnapshot: makeP36Snapshot({ totalNetAvailableQty: '100000' }),
      demandForecast: fcRes.forecast,
      policy: { ...FULL_POLICY, excessQuantityCapScaled: null, allowNonCalibratedForecastForExcess: false },
    },
    { trustedTenantContext: TRUSTED_CTX_A, warehouseAccessGrant: GRANT_WH1, referenceTime: REF_TIME },
  );
  assert.equal(deniedRes.ok, true);
  assert.equal(deniedRes.assessment?.excessInventory.status, 'UNAVAILABLE_NO_DEMAND_BASIS');
  assert.ok(deniedRes.findings.some((f) => f.code === InventoryMovementRiskFindingCode.ForecastDisallowedByPolicy));

  // Allowed with explicit opt-in, marked NOT_CALIBRATED & isDemandForecast: true
  const allowedRes = evaluateDeadStockAndExcessInventory(
    {
      assessmentId: 'dse-fc-allowed',
      tenantId: TENANT_A,
      productId: PROD_1,
      warehouseId: WH_1,
      baseUnitId: UNIT_KG,
      evaluationDate: EVAL_DATE,
      p36AvailabilitySnapshot: makeP36Snapshot({ totalNetAvailableQty: '100000' }), // 100 units / 2/day = 50 days > 30 days
      demandForecast: fcRes.forecast,
      policy: { ...FULL_POLICY, excessQuantityCapScaled: null, allowNonCalibratedForecastForExcess: true },
    },
    { trustedTenantContext: TRUSTED_CTX_A, warehouseAccessGrant: GRANT_WH1, referenceTime: REF_TIME },
  );
  assert.equal(allowedRes.ok, true);
  assert.equal(allowedRes.assessment?.excessInventory.status, 'POTENTIAL_EXCESS');
  assert.equal(allowedRes.assessment?.excessInventory.isDemandForecast, true);
  assert.equal(allowedRes.assessment?.excessInventory.isDemandCalibrated, false);
  assert.equal(allowedRes.assessment?.excessInventory.evidenceConfidence, 'MODERATE');
  assert.equal(allowedRes.assessment?.excessInventory.estimatedExcessQuantity?.decimalString, '40.000'); // 100 - 2*30 = 40
  assert.equal(allowedRes.assessment?.sourceProvenance.forecastConfidenceCalibration, 'NOT_CALIBRATED');
  assert.ok(allowedRes.findings.some((f) => f.code === InventoryMovementRiskFindingCode.NonCalibratedForecastUsed));
});

test('4. missing vs explicit zero vs positive available stock', () => {
  // Missing stock
  const missingRes = evaluateDeadStockAndExcessInventory(
    {
      assessmentId: 'dse-miss-stk',
      tenantId: TENANT_A,
      productId: PROD_1,
      warehouseId: WH_1,
      baseUnitId: UNIT_KG,
      evaluationDate: EVAL_DATE,
      movementHistory: makeMovementHistory(),
      policy: FULL_POLICY,
    },
    { trustedTenantContext: TRUSTED_CTX_A, warehouseAccessGrant: GRANT_WH1, referenceTime: REF_TIME },
  );
  assert.equal(missingRes.ok, true);
  assert.equal(missingRes.assessment?.deadStock.status, 'UNAVAILABLE_NO_AVAILABLE_STOCK');
  assert.equal(missingRes.assessment?.slowMoving.status, 'UNAVAILABLE_NO_AVAILABLE_STOCK');
  assert.equal(missingRes.assessment?.excessInventory.status, 'UNAVAILABLE_NO_AVAILABLE_STOCK');
  assert.equal(missingRes.assessment?.deadStock.availableQuantity, null);

  // Explicit zero stock
  const zeroRes = evaluateDeadStockAndExcessInventory(
    {
      assessmentId: 'dse-zero-stk',
      tenantId: TENANT_A,
      productId: PROD_1,
      warehouseId: WH_1,
      baseUnitId: UNIT_KG,
      evaluationDate: EVAL_DATE,
      p36AvailabilitySnapshot: makeP36Snapshot({ totalNetAvailableQty: '0' }),
      movementHistory: makeMovementHistory(),
      policy: FULL_POLICY,
    },
    { trustedTenantContext: TRUSTED_CTX_A, warehouseAccessGrant: GRANT_WH1, referenceTime: REF_TIME },
  );
  assert.equal(zeroRes.ok, true);
  assert.equal(zeroRes.assessment?.deadStock.status, 'NO_STOCK_ON_HAND');
  assert.equal(zeroRes.assessment?.slowMoving.status, 'NO_STOCK_ON_HAND');
  assert.equal(zeroRes.assessment?.excessInventory.status, 'NO_STOCK_ON_HAND');
  assert.equal(zeroRes.assessment?.overallRiskSeverity, 'NONE');
  assert.equal(zeroRes.assessment?.deadStock.availableQuantity?.isExplicitZero, true);
});

test('5. exact inactivity and excess threshold boundaries + rounding modes', () => {
  const { profile } = makeDemandProfile(['3000', '3000', '3000', '3000', '3000', '3000', '3000']); // 3.000/day

  // 89 days ago vs 90-day dead threshold => ACTIVE_MOVEMENT, SLOW_MOVING (>= 30 days)
  const b89 = evaluateDeadStockAndExcessInventory(
    {
      assessmentId: 'dse-b89',
      tenantId: TENANT_A,
      productId: PROD_1,
      warehouseId: WH_1,
      baseUnitId: UNIT_KG,
      evaluationDate: EVAL_DATE,
      p36AvailabilitySnapshot: makeP36Snapshot({ totalNetAvailableQty: '90000' }), // 90 units / 3 = exactly 30.000 days
      movementHistory: makeMovementHistory({ lastMovementDate: '2026-03-18' }), // 89 days before 2026-06-15
      demandProfile: profile,
      policy: FULL_POLICY,
    },
    { trustedTenantContext: TRUSTED_CTX_A, warehouseAccessGrant: GRANT_WH1, referenceTime: REF_TIME },
  );
  assert.equal(b89.ok, true);
  assert.equal(b89.assessment?.deadStock.status, 'ACTIVE_MOVEMENT');
  assert.equal(b89.assessment?.slowMoving.status, 'SLOW_MOVING');
  assert.equal(b89.assessment?.excessInventory.status, 'WITHIN_TARGET'); // exact 30.000 == 30.000 threshold
  assert.equal(b89.assessment?.excessInventory.excessQuantityByCoverage?.isExplicitZero, true);

  // 90 days ago => POTENTIAL_DEAD_STOCK; 90.001 units => POTENTIAL_EXCESS (30.001 > 30.000)
  const b90 = evaluateDeadStockAndExcessInventory(
    {
      assessmentId: 'dse-b90',
      tenantId: TENANT_A,
      productId: PROD_1,
      warehouseId: WH_1,
      baseUnitId: UNIT_KG,
      evaluationDate: EVAL_DATE,
      p36AvailabilitySnapshot: makeP36Snapshot({ totalNetAvailableQty: '160000' }), // 160 units > cap 150 AND > 90
      movementHistory: makeMovementHistory({ lastMovementDate: '2026-03-17' }), // 90 days
      demandProfile: profile,
      policy: FULL_POLICY,
    },
    { trustedTenantContext: TRUSTED_CTX_A, warehouseAccessGrant: GRANT_WH1, referenceTime: REF_TIME },
  );
  assert.equal(b90.ok, true);
  assert.equal(b90.assessment?.deadStock.status, 'POTENTIAL_DEAD_STOCK');
  assert.equal(b90.assessment?.excessInventory.status, 'POTENTIAL_EXCESS');
  assert.equal(b90.assessment?.excessInventory.excessBasis, 'both_coverage_and_quantity_cap');
  assert.equal(b90.assessment?.excessInventory.riskSeverity, 'HIGH');
  assert.equal(b90.assessment?.excessInventory.excessQuantityByCoverage?.decimalString, '70.000'); // 160 - 90
  assert.equal(b90.assessment?.excessInventory.excessQuantityByCap?.decimalString, '10.000'); // 160 - 150
  assert.equal(b90.assessment?.excessInventory.estimatedExcessQuantity?.decimalString, '70.000');
});

test('6. unconfigured and invalid policies produce explicit qualified/error outcomes', () => {
  const unconfRes = evaluateDeadStockAndExcessInventory(
    {
      assessmentId: 'dse-unconf',
      tenantId: TENANT_A,
      productId: PROD_1,
      warehouseId: WH_1,
      baseUnitId: UNIT_KG,
      evaluationDate: EVAL_DATE,
      p36AvailabilitySnapshot: makeP36Snapshot(),
      movementHistory: makeMovementHistory(),
      policy: null,
    },
    { trustedTenantContext: TRUSTED_CTX_A, warehouseAccessGrant: GRANT_WH1, referenceTime: REF_TIME },
  );
  assert.equal(unconfRes.ok, true);
  assert.equal(unconfRes.assessment?.policyStatus, 'UNCONFIGURED');
  assert.equal(unconfRes.assessment?.deadStock.status, 'UNCONFIGURED_POLICY');
  assert.equal(unconfRes.assessment?.slowMoving.status, 'UNCONFIGURED_POLICY');
  assert.equal(unconfRes.assessment?.excessInventory.status, 'UNCONFIGURED_POLICY');
  assert.equal(unconfRes.assessment?.appliedPolicyRef, null);

  // slow >= dead rejected
  const badPol = evaluateDeadStockAndExcessInventory(
    {
      assessmentId: 'dse-badpol',
      tenantId: TENANT_A,
      productId: PROD_1,
      warehouseId: WH_1,
      evaluationDate: EVAL_DATE,
      policy: {
        policyId: 'pol-bad',
        policyVersion: 'v1',
        deadStockInactivityThresholdDays: 30,
        slowMovingInactivityThresholdDays: 30,
      },
    },
    { trustedTenantContext: TRUSTED_CTX_A, warehouseAccessGrant: GRANT_WH1, referenceTime: REF_TIME },
  );
  assert.equal(badPol.ok, false);
  assert.ok(badPol.findings.some((f) => f.code === InventoryMovementRiskFindingCode.InvalidPolicy));
});

test('7. tenant isolation, MW-GAP-10 warehouse grant, and scope mismatch guards', () => {
  const untrusted = evaluateDeadStockAndExcessInventory(
    {
      assessmentId: 'dse-sec-1',
      tenantId: TENANT_A,
      productId: PROD_1,
      warehouseId: WH_1,
      evaluationDate: EVAL_DATE,
    },
    { trustedTenantContext: UNTRUSTED_CTX_A, warehouseAccessGrant: GRANT_WH1, referenceTime: REF_TIME },
  );
  assert.equal(untrusted.ok, false);
  assert.ok(untrusted.findings.some((f) => f.code === InventoryMovementRiskFindingCode.UntrustedTenantContext));

  const mwGap = evaluateDeadStockAndExcessInventory(
    {
      assessmentId: 'dse-sec-2',
      tenantId: TENANT_A,
      productId: PROD_1,
      warehouseId: WH_1,
      evaluationDate: EVAL_DATE,
    },
    { trustedTenantContext: TRUSTED_CTX_A, warehouseAccessGrant: GRANT_UNAVAILABLE, referenceTime: REF_TIME },
  );
  assert.equal(mwGap.ok, false);
  assert.ok(mwGap.findings.some((f) => f.code === InventoryMovementRiskFindingCode.UnverifiableWarehouseReference));

  const crossTenantMov = evaluateDeadStockAndExcessInventory(
    {
      assessmentId: 'dse-sec-3',
      tenantId: TENANT_A,
      productId: PROD_1,
      warehouseId: WH_1,
      evaluationDate: EVAL_DATE,
      movementHistory: makeMovementHistory({ tenantId: TENANT_B }),
    },
    { trustedTenantContext: TRUSTED_CTX_A, warehouseAccessGrant: GRANT_WH1, referenceTime: REF_TIME },
  );
  assert.equal(crossTenantMov.ok, false);
  assert.ok(crossTenantMov.findings.some((f) => f.code === InventoryMovementRiskFindingCode.CrossTenantEvidence));

  const prodMismatch = evaluateDeadStockAndExcessInventory(
    {
      assessmentId: 'dse-sec-4',
      tenantId: TENANT_A,
      productId: PROD_1,
      warehouseId: WH_1,
      evaluationDate: EVAL_DATE,
      p36AvailabilitySnapshot: makeP36Snapshot({ productId: PROD_2 }),
    },
    { trustedTenantContext: TRUSTED_CTX_A, warehouseAccessGrant: GRANT_WH1, referenceTime: REF_TIME },
  );
  assert.equal(prodMismatch.ok, false);
  assert.ok(prodMismatch.findings.some((f) => f.code === InventoryMovementRiskFindingCode.ProductMismatch));

  const unauthWh = evaluateDeadStockAndExcessInventory(
    {
      assessmentId: 'dse-sec-6',
      tenantId: TENANT_A,
      productId: PROD_1,
      warehouseId: WH_2,
      evaluationDate: EVAL_DATE,
    },
    { trustedTenantContext: TRUSTED_CTX_A, warehouseAccessGrant: GRANT_WH1, referenceTime: REF_TIME },
  );
  assert.equal(unauthWh.ok, false);
  assert.ok(unauthWh.findings.some((f) => f.code === InventoryMovementRiskFindingCode.UnauthorizedWarehouseReference));

  const unitMismatch = evaluateDeadStockAndExcessInventory(
    {
      assessmentId: 'dse-sec-5',
      tenantId: TENANT_A,
      productId: PROD_1,
      warehouseId: WH_1,
      baseUnitId: UNIT_KG,
      evaluationDate: EVAL_DATE,
      p36AvailabilitySnapshot: makeP36Snapshot({ baseUnitId: UNIT_L }),
    },
    { trustedTenantContext: TRUSTED_CTX_A, warehouseAccessGrant: GRANT_WH1, referenceTime: REF_TIME },
  );
  assert.equal(unitMismatch.ok, false);
  assert.ok(unitMismatch.findings.some((f) => f.code === InventoryMovementRiskFindingCode.UnitMismatch));
});

test('8. stale, incomplete, conflicting, and duplicated evidence handling', () => {
  // Stale movement history
  const staleRes = evaluateDeadStockAndExcessInventory(
    {
      assessmentId: 'dse-stale-01',
      tenantId: TENANT_A,
      productId: PROD_1,
      warehouseId: WH_1,
      baseUnitId: UNIT_KG,
      evaluationDate: EVAL_DATE,
      p36AvailabilitySnapshot: makeP36Snapshot(),
      movementHistory: makeMovementHistory({
        source: {
          sourceRefId: 'src-stale-1',
          sourceSystem: 'verified_sales_history',
          tenantId: TENANT_A,
          observedAt: '2026-06-01T00:00:00Z', // 14 days old > 1 day maxEvidenceAgeMs
          condition: EvidenceCondition.Verified,
        },
      }),
      policy: FULL_POLICY,
    },
    { trustedTenantContext: TRUSTED_CTX_A, warehouseAccessGrant: GRANT_WH1, referenceTime: REF_TIME },
  );
  assert.equal(staleRes.ok, true);
  assert.equal(staleRes.assessment?.deadStock.status, 'STALE_EVIDENCE');
  assert.equal(staleRes.assessment?.deadStock.dataQualityStatus, 'STALE');

  // Incomplete movement history (must NOT claim verified inactivity even with old lastMovementDate)
  const incRes = evaluateDeadStockAndExcessInventory(
    {
      assessmentId: 'dse-inc-01',
      tenantId: TENANT_A,
      productId: PROD_1,
      warehouseId: WH_1,
      baseUnitId: UNIT_KG,
      evaluationDate: EVAL_DATE,
      p36AvailabilitySnapshot: makeP36Snapshot(),
      movementHistory: makeMovementHistory({ hasCompleteHistory: false, lastMovementDate: '2025-01-01' }),
      policy: FULL_POLICY,
    },
    { trustedTenantContext: TRUSTED_CTX_A, warehouseAccessGrant: GRANT_WH1, referenceTime: REF_TIME },
  );
  assert.equal(incRes.ok, true);
  assert.equal(incRes.assessment?.deadStock.status, 'INCOMPLETE_MOVEMENT_HISTORY');
  assert.equal(incRes.assessment?.deadStock.isVerifiedInactivity, false);

  // Conflicting P3.6 vs P3.8.2 available quantities
  const p382 = validateAndNormalizeInventoryEvidenceSnapshot(
    {
      schemaVersion: INVENTORY_EVIDENCE_SCHEMA_VERSION,
      snapshotId: 'snap-conflict-1',
      tenantId: TENANT_A,
      productId: PROD_1,
      warehouseId: WH_1,
      isBatchTracked: false,
      generatedAt: '2026-06-15T11:30:00Z',
      observationWindow: null,
      entries: [
        {
          category: SupportedEvidenceCategory.AvailableQuantity,
          availability: EvidenceAvailabilityState.Present,
          value: { scaledInteger: '999000', scale: QUANTITY_SCALE },
          source: {
            sourceRefId: 'p382-src-1',
            sourceSystem: 'warehouse_availability_planning',
            sourceRevision: 'r1',
            tenantId: TENANT_A,
            observedAt: '2026-06-15T11:30:00Z',
            condition: EvidenceCondition.Verified,
          },
          note: null,
        },
      ],
    },
    {
      trustedTenantContext: TRUSTED_CTX_A,
      warehouseAccessGrant: GRANT_WH1,
      verifiedProductIds: [PROD_1],
      referenceTime: REF_TIME,
    },
  );
  assert.equal(p382.ok, true);
  assert.ok(p382.snapshot);
  const conflictQtyRes = evaluateDeadStockAndExcessInventory(
    {
      assessmentId: 'dse-conflict-qty',
      tenantId: TENANT_A,
      productId: PROD_1,
      warehouseId: WH_1,
      baseUnitId: UNIT_KG,
      evaluationDate: EVAL_DATE,
      p36AvailabilitySnapshot: makeP36Snapshot({ totalNetAvailableQty: '100000' }),
      inventoryEvidence: { snapshot: p382.snapshot, quality: p382.quality },
      policy: FULL_POLICY,
    },
    { trustedTenantContext: TRUSTED_CTX_A, warehouseAccessGrant: GRANT_WH1, referenceTime: REF_TIME },
  );
  assert.equal(conflictQtyRes.ok, false);
  assert.ok(conflictQtyRes.findings.some((f) => f.code === InventoryMovementRiskFindingCode.ConflictingInputs));

  // Duplicated identical movement record is warned & deduplicated; conflicting record is flagged unreliable
  const m1 = makeMovementHistory({ recordId: 'mov-dup-1' });
  const dupRes = evaluateDeadStockAndExcessInventory(
    {
      assessmentId: 'dse-dup-01',
      tenantId: TENANT_A,
      productId: PROD_1,
      warehouseId: WH_1,
      baseUnitId: UNIT_KG,
      evaluationDate: EVAL_DATE,
      p36AvailabilitySnapshot: makeP36Snapshot(),
      movementHistoryRecords: [m1, { ...m1 }],
      policy: FULL_POLICY,
    },
    { trustedTenantContext: TRUSTED_CTX_A, warehouseAccessGrant: GRANT_WH1, referenceTime: REF_TIME },
  );
  assert.equal(dupRes.ok, true);
  assert.ok(dupRes.findings.some((f) => f.code === InventoryMovementRiskFindingCode.DuplicateMovementEvidence));
  assert.equal(dupRes.assessment?.deadStock.status, 'POTENTIAL_DEAD_STOCK');

  const confMovRes = evaluateDeadStockAndExcessInventory(
    {
      assessmentId: 'dse-conf-mov',
      tenantId: TENANT_A,
      productId: PROD_1,
      warehouseId: WH_1,
      baseUnitId: UNIT_KG,
      evaluationDate: EVAL_DATE,
      p36AvailabilitySnapshot: makeP36Snapshot(),
      movementHistoryRecords: [m1, { ...m1, lastMovementDate: '2026-06-01' }],
      policy: FULL_POLICY,
    },
    { trustedTenantContext: TRUSTED_CTX_A, warehouseAccessGrant: GRANT_WH1, referenceTime: REF_TIME },
  );
  assert.equal(confMovRes.ok, true);
  assert.equal(confMovRes.assessment?.deadStock.status, 'UNRELIABLE_EVIDENCE');
  assert.ok(confMovRes.findings.some((f) => f.code === InventoryMovementRiskFindingCode.ConflictingMovementEvidence));
});

test('9. exact BigInt arithmetic and overflow guard', () => {
  const huge = (MAX_INVENTORY_SCALED_QUANTITY / 2n).toString();
  const { profile } = makeDemandProfile(['1', '1', '1', '1', '1', '1', '1']); // 0.001/day
  const ovRes = evaluateDeadStockAndExcessInventory(
    {
      assessmentId: 'dse-ov-01',
      tenantId: TENANT_A,
      productId: PROD_1,
      warehouseId: WH_1,
      baseUnitId: UNIT_KG,
      evaluationDate: EVAL_DATE,
      p36AvailabilitySnapshot: makeP36Snapshot({ totalNetAvailableQty: huge }),
      demandProfile: profile,
      policy: { ...FULL_POLICY, excessQuantityCapScaled: null },
    },
    { trustedTenantContext: TRUSTED_CTX_A, warehouseAccessGrant: GRANT_WH1, referenceTime: REF_TIME },
  );
  assert.equal(ovRes.ok, false);
  assert.ok(ovRes.findings.some((f) => f.code === InventoryMovementRiskFindingCode.ArithmeticOverflow));
});

test('10. reuse of P3.8.4 StockHealthAssessment and P3.8.5 ExpiryRiskAssessment without duplicate math', () => {
  const { profile } = makeDemandProfile(['2000', '2000', '2000', '2000', '2000', '2000', '2000']);
  const shRes = evaluateStockHealthAndRisk(
    {
      assessmentId: 'sh-reuse-01',
      tenantId: TENANT_A,
      productId: PROD_1,
      warehouseId: WH_1,
      baseUnitId: UNIT_KG,
      p36AvailabilitySnapshot: makeP36Snapshot({ totalNetAvailableQty: '100000' }), // 50 days coverage
      demandProfile: profile,
      policy: {
        policyId: 'sh-pol-1',
        policyVersion: 'v1',
        criticalDaysThresholdScaled: '3000',
        lowDaysThresholdScaled: '7000',
        watchDaysThresholdScaled: '14000',
      },
    },
    { trustedTenantContext: TRUSTED_CTX_A, warehouseAccessGrant: GRANT_WH1, referenceTime: REF_TIME },
  );
  assert.equal(shRes.ok, true);
  assert.ok(shRes.assessment);

  const expRes = evaluateExpiryAndBatchRisk(
    {
      assessmentId: 'exp-reuse-01',
      tenantId: TENANT_A,
      productId: PROD_1,
      warehouseId: WH_1,
      baseUnitId: UNIT_KG,
      evaluationDate: EVAL_DATE,
      batches: [
        {
          batchId: 'batch-exp-1' as BatchId,
          tenantId: TENANT_A,
          productId: PROD_1,
          warehouseId: WH_1,
          baseUnitId: UNIT_KG,
          lifecycleStatus: BatchLifecycleStatus.Active,
          expiryDate: '2026-06-10', // already expired
          source: {
            sourceRefId: 'exp-src-1',
            sourceSystem: 'batch_projection',
            tenantId: TENANT_A,
            observedAt: '2026-06-15T11:00:00Z',
            condition: EvidenceCondition.Verified,
          },
        },
      ],
      policy: {
        policyId: 'exp-pol-1',
        policyVersion: 'v1',
        expiryBoundaryPolicy: ExpiryBoundaryPolicy.OnOrAfter,
        nearExpiryThresholdDays: 30,
      },
    },
    { trustedTenantContext: TRUSTED_CTX_A, warehouseAccessGrant: GRANT_WH1, referenceTime: REF_TIME },
  );
  assert.equal(expRes.ok, true);
  assert.ok(expRes.assessment);

  const combined = evaluateDeadStockAndExcessInventory(
    {
      assessmentId: 'dse-reuse-01',
      tenantId: TENANT_A,
      productId: PROD_1,
      warehouseId: WH_1,
      baseUnitId: UNIT_KG,
      evaluationDate: EVAL_DATE,
      stockHealthAssessment: shRes.assessment,
      expiryRiskAssessment: expRes.assessment,
      movementHistory: makeMovementHistory(),
      policy: FULL_POLICY,
    },
    { trustedTenantContext: TRUSTED_CTX_A, warehouseAccessGrant: GRANT_WH1, referenceTime: REF_TIME },
  );
  assert.equal(combined.ok, true);
  assert.equal(combined.assessment?.excessInventory.availabilityBasis, 'p384_stock_health_assessment');
  assert.equal(combined.assessment?.excessInventory.demandBasis, 'p384_stock_health_coverage');
  assert.equal(combined.assessment?.excessInventory.estimatedDaysOfCoverage?.decimalString, '50.000');
  assert.equal(combined.assessment?.expiryReference.status, 'ATTACHED');
  assert.equal(combined.assessment?.expiryReference.isReusedWithoutRecalculation, true);
  assert.equal(combined.assessment?.expiryReference.expiredBatchCount, 1);
  assert.equal(combined.assessment?.expiryReference.overallRiskSeverity, 'CRITICAL');

  // Scope-mismatched expiry reference is quarantined (NOT attached)
  const mismatchExp = evaluateDeadStockAndExcessInventory(
    {
      assessmentId: 'dse-reuse-mismatch',
      tenantId: TENANT_A,
      productId: PROD_2,
      warehouseId: WH_1,
      evaluationDate: EVAL_DATE,
      expiryRiskAssessment: expRes.assessment,
      policy: FULL_POLICY,
    },
    { trustedTenantContext: TRUSTED_CTX_A, warehouseAccessGrant: GRANT_WH1, referenceTime: REF_TIME },
  );
  assert.equal(mismatchExp.ok, true);
  assert.equal(mismatchExp.assessment?.expiryReference.status, 'SCOPE_MISMATCH');
  assert.ok(mismatchExp.findings.some((f) => f.code === InventoryMovementRiskFindingCode.ExpiryReferenceScopeMismatch));
});

test('11. unsafe objects, prototype pollution, getter trap, deep freeze, determinism, and JSON safety', () => {
  let getterCalled = false;
  const evil: Record<string, unknown> = {
    assessmentId: 'dse-evil',
    tenantId: TENANT_A,
    productId: PROD_1,
    warehouseId: WH_1,
    evaluationDate: EVAL_DATE,
  };
  Object.defineProperty(evil, 'p36AvailabilitySnapshot', {
    enumerable: true,
    get() {
      getterCalled = true;
      return makeP36Snapshot();
    },
  });
  const getterRes = evaluateDeadStockAndExcessInventory(evil, {
    trustedTenantContext: TRUSTED_CTX_A,
    warehouseAccessGrant: GRANT_WH1,
    referenceTime: REF_TIME,
  });
  assert.equal(getterRes.ok, false);
  assert.equal(getterCalled, false);
  assert.ok(getterRes.findings.some((f) => f.code === InventoryMovementRiskFindingCode.UnsafeObjectStructure));

  const protoInput = JSON.parse(
    `{"__proto__":{"polluted":true},"assessmentId":"dse-proto","tenantId":"${TENANT_A}","productId":"${PROD_1}","warehouseId":"${WH_1}","evaluationDate":"${EVAL_DATE}"}`,
  );
  const protoRes = evaluateDeadStockAndExcessInventory(protoInput, {
    trustedTenantContext: TRUSTED_CTX_A,
    warehouseAccessGrant: GRANT_WH1,
    referenceTime: REF_TIME,
  });
  assert.equal(protoRes.ok, false);
  assert.ok(protoRes.findings.some((f) => f.code === InventoryMovementRiskFindingCode.PrototypePollutionKey));

  // Non-plain Date rejected
  const dateRes = evaluateDeadStockAndExcessInventory(new Date(), {
    trustedTenantContext: TRUSTED_CTX_A,
    warehouseAccessGrant: GRANT_WH1,
    referenceTime: REF_TIME,
  });
  assert.equal(dateRes.ok, false);

  // Determinism, deep freeze, mutation resistance, and JSON serialization safety
  const input = {
    assessmentId: 'dse-det-01',
    tenantId: TENANT_A,
    productId: PROD_1,
    warehouseId: WH_1,
    baseUnitId: UNIT_KG,
    evaluationDate: EVAL_DATE,
    p36AvailabilitySnapshot: makeP36Snapshot(),
    movementHistory: makeMovementHistory(),
    policy: FULL_POLICY,
  };
  const before = JSON.stringify(input);
  const r1 = evaluateDeadStockAndExcessInventory(input, {
    trustedTenantContext: TRUSTED_CTX_A,
    warehouseAccessGrant: GRANT_WH1,
    referenceTime: REF_TIME,
  });
  const r2 = evaluateDeadStockAndExcessInventory(input, {
    trustedTenantContext: TRUSTED_CTX_A,
    warehouseAccessGrant: GRANT_WH1,
    referenceTime: REF_TIME,
  });
  assert.equal(JSON.stringify(input), before);
  assert.equal(r1.ok, true);
  assert.ok(r1.assessment && r2.assessment);
  assert.equal(Object.isFrozen(r1.assessment), true);
  assert.equal(Object.isFrozen(r1.assessment.deadStock), true);
  assert.equal(Object.isFrozen(r1.assessment.findings), true);
  const j1 = serializeDeadStockExcessAssessmentForJson(r1.assessment);
  const j2 = serializeDeadStockExcessAssessmentForJson(r2.assessment);
  assert.equal(JSON.stringify(j1), JSON.stringify(j2));
});
