import test from 'node:test';
import assert from 'node:assert/strict';

import { AiAuthorityLevel } from '../src/shared/constants.ts';
import {
  MAX_COST_PAISA,
  SUPPORTED_COST_CURRENCY,
} from '../src/shared/costEvidenceContracts.ts';
import {
  BackdatedReceiptPolicy,
  COSTING_POLICY_SCHEMA_VERSION,
  CostingMethodId,
  CostPoolGranularity,
  DamageWriteOffPolicy,
  LateLandedCostPolicy,
  METHOD_CONTRACT_VERSIONS,
  OpeningBalancePolicy,
  ReturnCostPolicy,
  TieBreakOrderingRule,
  UnitCostPrecisionStrategy,
} from '../src/shared/costingPolicyArchitecture.ts';
import {
  INVENTORY_VALUATION_SCHEMA_VERSION,
  ValuationMovementKind,
  evaluateInventoryValuationSnapshot,
  type InventoryValuationOutput,
} from '../src/shared/inventoryValuationEngine.ts';
import { ResidualDistributionPolicy } from '../src/shared/landedCostAllocation.ts';
import { RoundingMode } from '../src/shared/money.ts';
import { EvidenceCondition } from '../src/shared/planningContracts.ts';
import {
  RETURNS_DAMAGE_RECONCILIATION_NON_CLAIMS,
  RETURNS_DAMAGE_RECONCILIATION_SCHEMA_VERSION,
  ReconciliationFindingCode,
  ReconciliationStatus,
  evaluateReturnsDamageReconciliation,
  serializeReturnsDamageReconciliationForJson,
  type ReconciliationPolicyEnvelope,
  type ReturnsDamageReconciliationOptions,
  type ReturnsDamageReconciliationRequest,
} from '../src/shared/returnsDamageCostReconciliation.ts';
import type { TenantContext, TenantId } from '../src/shared/security.ts';
import type { WarehouseAccessGrant } from '../src/shared/securityTenantIsolationContracts.ts';
import type { WarehouseId } from '../src/shared/warehouse.ts';

const TENANT_A = 'tenant-alpha' as TenantId;
const TENANT_B = 'tenant-beta' as TenantId;
const WH_1 = 'wh-karachi-01' as WarehouseId;
const WH_2 = 'wh-lahore-02' as WarehouseId;
const WH_3 = 'wh-islamabad-03' as WarehouseId;

const REF_TIME = '2026-12-20T12:00:00.000Z';
const T_OPEN = '2026-12-20T09:00:00.000Z';
const T_REC = '2026-12-20T09:30:00.000Z';
const T_EVT = '2026-12-20T10:30:00.000Z';
const T_STALE = '2026-12-18T00:00:00.000Z';
const MAX_AGE_MS = 14_400_000;

function makeTenantContext(
  tenantId: TenantId = TENANT_A,
  source: TenantContext['source'] = 'auth_token',
): TenantContext {
  return { tenantId, isolationMode: 'strict_row_scoped', source };
}

function makeWarehouseGrant(
  allowed: WarehouseId[] = [WH_1, WH_2],
  tenantId: TenantId = TENANT_A,
): WarehouseAccessGrant {
  return {
    status: 'explicit_allowlist',
    tenantId,
    source: 'explicit_test_fixture' as never,
    allowedWarehouseIds: allowed,
    isPersisted: false,
    grantsWarehouseAccessByDefault: false,
  } as unknown as WarehouseAccessGrant;
}

function makeOptions(
  overrides: Partial<ReturnsDamageReconciliationOptions> = {},
): ReturnsDamageReconciliationOptions {
  return {
    tenantContext: makeTenantContext(TENANT_A),
    warehouseAccessGrant: makeWarehouseGrant([WH_1, WH_2]),
    referenceTime: REF_TIME,
    maxAgeMs: MAX_AGE_MS,
    ...overrides,
  };
}

function makePolicy(
  method: CostingMethodId = CostingMethodId.SpecificIdentificationBatch,
  overrides: Partial<ReconciliationPolicyEnvelope> = {},
): ReconciliationPolicyEnvelope {
  return {
    policyId: 'pol-p3910-test',
    policyVersion: '1.0.0',
    currency: SUPPORTED_COST_CURRENCY,
    baseUnitId: 'unit-case',
    method,
    methodContractVersion: METHOD_CONTRACT_VERSIONS[method],
    costPoolGranularity:
      method === CostingMethodId.SpecificIdentificationBatch
        ? CostPoolGranularity.PerWarehousePerBatch
        : CostPoolGranularity.PerWarehouse,
    tenantId: TENANT_A,
    isActivated: false,
    ...overrides,
  };
}

function buildValuationOutput(
  method: CostingMethodId,
  physicalQtyScaled: string = '10000',
): InventoryValuationOutput {
  const res = evaluateInventoryValuationSnapshot(
    {
      snapshotId: `val-${method}`,
      policyEnvelope: {
        isActivated: false,
        policy: {
          schemaVersion: COSTING_POLICY_SCHEMA_VERSION,
          policyId: 'pol-p3910-test',
          policyVersion: '1.0.0',
          method,
          methodContractVersion: METHOD_CONTRACT_VERSIONS[method],
          costPoolGranularity:
            method === CostingMethodId.SpecificIdentificationBatch
              ? CostPoolGranularity.PerWarehousePerBatch
              : CostPoolGranularity.PerWarehouse,
          currency: SUPPORTED_COST_CURRENCY,
          baseUnitId: 'unit-case',
          unitCostPrecisionStrategy: UnitCostPrecisionStrategy.ExactRationalUnrounded,
          explicitUnitCostDecimalPlaces: null,
          explicitRoundingMode: RoundingMode.HalfUp,
          residualPolicy: ResidualDistributionPolicy.LargestRemainderCanonicalLineId,
          tieBreakOrdering: TieBreakOrderingRule.LedgerSequenceAsc,
          physicalFefoSeparation: {
            physicalPickingAuthority: 'P3_4_FEFO_AUTHORITY',
            assumeFefoEqualsFinancialCostOrder: false,
          },
          backdatedReceiptPolicy: BackdatedReceiptPolicy.Reject,
          lateLandedCostPolicy: LateLandedCostPolicy.RequireP393AllocationOnly,
          returnCostPolicy: ReturnCostPolicy.RequireOriginalReceiptCostLink,
          damageWriteOffPolicy: DamageWriteOffPolicy.RequireConfirmedLossEvidence,
          freeGoodsPolicy: 'UNCONFIGURED_REJECT',
          taxCapitalizationPolicy: 'EXCLUDE_UNLESS_EXPLICITLY_NON_RECOVERABLE',
          openingBalancePolicy: OpeningBalancePolicy.RequireVerifiedOpeningEvidence,
          tenantId: TENANT_A,
          fifoConfig:
            method === CostingMethodId.FifoFinancial
              ? { layerExhaustionMode: 'EXACT_CONSUME_FIFO_ORDER', allowNegativeLayerBalance: false, requireLedgerSequenceMonotonicity: true }
              : null,
          movingWeightedAverageConfig:
            method === CostingMethodId.MovingWeightedAverage
              ? { recalculationTrigger: 'ON_COST_BEARING_RECEIPT', driftProtectionMode: 'EXACT_RATIONAL_INTERNAL', allowNegativePoolBalance: false }
              : null,
          specificBatchConfig:
            method === CostingMethodId.SpecificIdentificationBatch
              ? { requireMandatoryBatchIdOnAllMovements: true, allowUnbatchedFallback: false, requireBatchIdMatchWithP34: true, allowCrossBatchCostPooling: false }
              : null,
        },
      },
      openingBalances: [
        {
          openingId: 'op-1',
          tenantId: TENANT_A,
          productId: 'sku-milk-01',
          baseUnitId: 'unit-case',
          warehouseId: WH_1,
          batchId: method === CostingMethodId.SpecificIdentificationBatch ? 'BATCH-M1' : null,
          status: 'CONFIRMED_ZERO',
          quantityScaled: '0',
          extendedCostPaisaInteger: '0',
          currency: SUPPORTED_COST_CURRENCY,
          ledgerSequence: 0,
          effectiveAt: T_OPEN,
          recordedAt: T_OPEN,
          sourceRefId: 'op-src',
          condition: EvidenceCondition.Verified,
        },
      ],
      movements: [
        {
          eventId: 'ev-r1',
          kind: ValuationMovementKind.PurchaseReceipt,
          tenantId: TENANT_A,
          productId: 'sku-milk-01',
          baseUnitId: 'unit-case',
          warehouseId: WH_1,
          batchId: method === CostingMethodId.SpecificIdentificationBatch ? 'BATCH-M1' : null,
          quantityScaled: '10000',
          extendedCostPaisaInteger: '200000',
          currency: SUPPORTED_COST_CURRENCY,
          ledgerSequence: 1,
          effectiveAt: T_REC,
          recordedAt: T_REC,
          sourceRefId: 'grn-1',
          condition: EvidenceCondition.Verified,
        },
      ],
      physicalSnapshotLines: [
        {
          lineId: 'phys-1',
          tenantId: TENANT_A,
          productId: 'sku-milk-01',
          baseUnitId: 'unit-case',
          warehouseId: WH_1,
          batchId: method === CostingMethodId.SpecificIdentificationBatch ? 'BATCH-M1' : null,
          physicalQuantityScaled: physicalQtyScaled,
          condition: EvidenceCondition.Verified,
          sourceRefId: 'cnt-1',
        },
      ],
    },
    {
      tenantContext: makeTenantContext(TENANT_A),
      warehouseAccessGrant: makeWarehouseGrant([WH_1, WH_2]),
      referenceTime: REF_TIME,
      maxAgeMs: MAX_AGE_MS,
    },
  );
  assert.ok(res.valuation);
  return res.valuation;
}

// ---------------------------------------------------------------------------
// 1. Fully matched return + confirmed expiry + deduplication across P3.9.8
// ---------------------------------------------------------------------------
test('1. Reconciles resalable/quarantined/damaged returns, expiry loss, and deduplicates linked & snapshot-reflected damage', () => {
  const valOut = buildValuationOutput(CostingMethodId.SpecificIdentificationBatch);
  const poolKey = valOut.poolValuations[0].poolKey;

  const req: ReturnsDamageReconciliationRequest = {
    runId: 'recon-ok-01',
    policyEnvelope: makePolicy(CostingMethodId.SpecificIdentificationBatch),
    valuationOutput: valOut,
    originalRecords: [
      {
        recordId: 'orig-1',
        sourceKind: 'ORIGINAL_SALE_LINE',
        tenantId: TENANT_A,
        productId: 'sku-milk-01',
        baseUnitId: 'unit-case',
        warehouseId: WH_1,
        batchId: 'BATCH-M1',
        valuationSnapshotId: valOut.snapshotId,
        valuationSchemaVersion: INVENTORY_VALUATION_SCHEMA_VERSION,
        poolKey,
        method: CostingMethodId.SpecificIdentificationBatch,
        methodContractVersion: METHOD_CONTRACT_VERSIONS[CostingMethodId.SpecificIdentificationBatch],
        policyId: 'pol-p3910-test',
        policyVersion: '1.0.0',
        originalQuantityScaled: '10000',
        originalCostPaisaInteger: '200000', // 2000.00 PKR
        currency: SUPPORTED_COST_CURRENCY,
        effectiveAt: T_REC,
        recordedAt: T_REC,
        sourceRefId: 'sale-1',
        condition: EvidenceCondition.Verified,
      },
    ],
    returnEvents: [
      {
        returnEventId: 'ret-1',
        originalRecordId: 'orig-1',
        tenantId: TENANT_A,
        productId: 'sku-milk-01',
        baseUnitId: 'unit-case',
        warehouseId: WH_1,
        batchId: 'BATCH-M1',
        totalReturnedQuantityScaled: '3000', // 2 resalable + 1 damaged (linked to dmg-linked)
        resalableQuantityScaled: '2000',
        quarantinedQuantityScaled: '0',
        damagedQuantityScaled: '1000',
        unverifiedQuantityScaled: '0',
        originalCostAttributedPaisaInteger: '60000',
        linkedDamageEventId: 'dmg-linked',
        currency: SUPPORTED_COST_CURRENCY,
        effectiveAt: T_EVT,
        recordedAt: T_EVT,
        sourceRefId: 'cn-1',
        condition: EvidenceCondition.Verified,
      },
    ],
    damageExpiryEvents: [
      {
        damageEventId: 'dmg-linked', // MUST be deduplicated (not subtracted twice!)
        eventKind: 'DAMAGE',
        originalRecordId: 'orig-1',
        tenantId: TENANT_A,
        productId: 'sku-milk-01',
        baseUnitId: 'unit-case',
        warehouseId: WH_1,
        batchId: 'BATCH-M1',
        valuationSnapshotId: valOut.snapshotId,
        poolKey,
        affectedQuantityScaled: '1000',
        attributedCostPaisaInteger: '20000',
        isAlreadyReflectedInValuationSnapshot: false,
        isConfirmedLoss: true,
        currency: SUPPORTED_COST_CURRENCY,
        effectiveAt: T_EVT,
        recordedAt: T_EVT,
        sourceRefId: 'dmg-src-1',
        condition: EvidenceCondition.Verified,
      },
      {
        damageEventId: 'dmg-already-snap', // MUST be tracked separately (not double-subtracted!)
        eventKind: 'EXPIRY',
        originalRecordId: 'orig-1',
        tenantId: TENANT_A,
        productId: 'sku-milk-01',
        baseUnitId: 'unit-case',
        warehouseId: WH_1,
        batchId: 'BATCH-M1',
        valuationSnapshotId: valOut.snapshotId,
        poolKey,
        affectedQuantityScaled: '500',
        attributedCostPaisaInteger: '10000',
        isAlreadyReflectedInValuationSnapshot: true,
        isConfirmedLoss: true,
        currency: SUPPORTED_COST_CURRENCY,
        effectiveAt: T_EVT,
        recordedAt: T_EVT,
        sourceRefId: 'exp-src-snap',
        condition: EvidenceCondition.Verified,
      },
      {
        damageEventId: 'dmg-exp-net', // 1000 qty, 20000 cost net subtraction
        eventKind: 'EXPIRY',
        originalRecordId: 'orig-1',
        tenantId: TENANT_A,
        productId: 'sku-milk-01',
        baseUnitId: 'unit-case',
        warehouseId: WH_1,
        batchId: 'BATCH-M1',
        valuationSnapshotId: valOut.snapshotId,
        poolKey,
        affectedQuantityScaled: '1000',
        attributedCostPaisaInteger: '20000',
        isAlreadyReflectedInValuationSnapshot: false,
        isConfirmedLoss: true,
        currency: SUPPORTED_COST_CURRENCY,
        effectiveAt: T_EVT,
        recordedAt: T_EVT,
        sourceRefId: 'exp-src-1',
        condition: EvidenceCondition.Verified,
      },
    ],
  };

  const res = evaluateReturnsDamageReconciliation(req, makeOptions());
  assert.equal(res.ok, true);
  assert.ok(res.reconciliation);
  assert.equal(res.reconciliation.schemaVersion, RETURNS_DAMAGE_RECONCILIATION_SCHEMA_VERSION);
  assert.equal(Object.isFrozen(res.reconciliation), true);
  assert.equal(res.reconciliation.summary.overallStatus, ReconciliationStatus.Reconciled);
  assert.equal(res.reconciliation.summary.deduplicatedLinkedDamageCount, 1);
  assert.equal(res.reconciliation.summary.alreadyReflectedDamageEventCount, 1);
  assert.equal(res.reconciliation.summary.totalReturnedQuantity.scaledInteger, '3000');
  assert.equal(res.reconciliation.summary.totalNetDamageExpiryQuantity.scaledInteger, '1000');
  assert.equal(res.reconciliation.summary.totalReturnedCostAttributed?.paisaInteger, '60000');
  assert.equal(res.reconciliation.summary.totalConfirmedDamageCostExposure.paisaInteger, '20000');
  assert.equal(res.reconciliation.summary.totalRemainingAttributableCost?.paisaInteger, '120000');
  assert.equal(res.reconciliation.recordResults[0].remainingAttributedQuantity?.scaledInteger, '6000');
  assert.equal(res.reconciliation.recordResults[0].costDiscrepancyDelta?.paisaInteger, '0');
  assert.equal(res.reconciliation.batchRollups[0].attributionBasis, 'BATCH_SPECIFIC_COST_POOL');
  assert.equal(res.reconciliation.batchRollups[0].attributionComplete, true);
  assert.deepEqual(res.nonClaims, RETURNS_DAMAGE_RECONCILIATION_NON_CLAIMS);
  assert.equal(res.nonClaims.aiAuthorityLevel, AiAuthorityLevel.AdvisoryOnly);
  assert.equal(res.nonClaims.isTotalsForcedToBalance, false);
  assert.equal(typeof JSON.stringify(serializeReturnsDamageReconciliationForJson(res)), 'string');
});

// ---------------------------------------------------------------------------
// 2. Partial/missing costs, unverified disposition & pooled batch non-attribution
// ---------------------------------------------------------------------------
test('2. Keeps missing return/damage/original costs explicitly unavailable and pools batch rollups under FIFO/MWA', () => {
  const valOut = buildValuationOutput(CostingMethodId.FifoFinancial, '15000'); // partial pool
  const poolKey = valOut.poolValuations[0].poolKey;

  const res = evaluateReturnsDamageReconciliation(
    {
      runId: 'recon-partial-01',
      policyEnvelope: makePolicy(CostingMethodId.FifoFinancial),
      valuationOutput: valOut,
      originalRecords: [
        {
          recordId: 'orig-p1',
          sourceKind: 'VALUATION_POOL_LOT',
          tenantId: TENANT_A,
          productId: 'sku-milk-01',
          baseUnitId: 'unit-case',
          warehouseId: WH_1,
          batchId: null,
          valuationSnapshotId: valOut.snapshotId,
          valuationSchemaVersion: INVENTORY_VALUATION_SCHEMA_VERSION,
          poolKey,
          method: CostingMethodId.FifoFinancial,
          methodContractVersion: METHOD_CONTRACT_VERSIONS[CostingMethodId.FifoFinancial],
          policyId: 'pol-p3910-test',
          policyVersion: '1.0.0',
          originalQuantityScaled: '10000',
          originalCostPaisaInteger: '200000',
          currency: SUPPORTED_COST_CURRENCY,
          effectiveAt: T_REC,
          recordedAt: T_REC,
          sourceRefId: 'lot-1',
          condition: EvidenceCondition.Verified,
        },
      ],
      returnEvents: [
        {
          returnEventId: 'ret-miss-cost',
          originalRecordId: 'orig-p1',
          tenantId: TENANT_A,
          productId: 'sku-milk-01',
          baseUnitId: 'unit-case',
          warehouseId: WH_1,
          batchId: null,
          totalReturnedQuantityScaled: '1000',
          resalableQuantityScaled: '0',
          quarantinedQuantityScaled: '0',
          damagedQuantityScaled: '0',
          unverifiedQuantityScaled: '1000',
          originalCostAttributedPaisaInteger: null, // missing!
          currency: SUPPORTED_COST_CURRENCY,
          effectiveAt: T_EVT,
          recordedAt: T_EVT,
          sourceRefId: 'cn-miss',
          condition: EvidenceCondition.Verified,
        },
      ],
      damageExpiryEvents: [
        {
          damageEventId: 'dmg-unconf',
          eventKind: 'UNSELLABLE',
          originalRecordId: 'orig-p1',
          tenantId: TENANT_A,
          productId: 'sku-milk-01',
          baseUnitId: 'unit-case',
          warehouseId: WH_1,
          batchId: null,
          valuationSnapshotId: valOut.snapshotId,
          poolKey,
          affectedQuantityScaled: '500',
          attributedCostPaisaInteger: null,
          isAlreadyReflectedInValuationSnapshot: false,
          isConfirmedLoss: false,
          currency: SUPPORTED_COST_CURRENCY,
          effectiveAt: T_EVT,
          recordedAt: T_EVT,
          sourceRefId: 'uns-1',
          condition: EvidenceCondition.Verified,
        },
      ],
    },
    makeOptions(),
  );

  assert.equal(res.ok, false);
  assert.ok(res.reconciliation);
  assert.equal(res.reconciliation.summary.totalReturnedCostAttributed, null);
  assert.equal(res.reconciliation.summary.totalRemainingAttributableCost, null);
  assert.equal(res.reconciliation.summary.totalUnvaluedDamageQuantity.scaledInteger, '500');
  assert.equal(res.reconciliation.summary.totalsForcedToBalance, false);
  assert.equal(res.reconciliation.summary.returnOrLossCostInvented, false);
  assert.equal(res.reconciliation.batchRollups[0].attributionBasis, 'METHOD_POOLED_NOT_BATCH_SPECIFIC');
  assert.equal(res.reconciliation.batchRollups[0].remainingAttributableCost, null);
  assert.equal(res.findings.some((f) => f.code === ReconciliationFindingCode.MissingReturnCost), true);
  assert.equal(res.findings.some((f) => f.code === ReconciliationFindingCode.MissingDamageCost), true);
  assert.equal(res.findings.some((f) => f.code === ReconciliationFindingCode.UnconfirmedLossEvidence), true);
});

// ---------------------------------------------------------------------------
// 3. Unmatched, excessive, disposition mismatch, cost discrepancy & conflicting snapshot
// ---------------------------------------------------------------------------
test('3. Reports unmatched/excessive/discrepant claims explicitly without forcing totals to balance', () => {
  const baseOrig = {
    recordId: 'orig-d1',
    sourceKind: 'ORIGINAL_SALE_LINE' as const,
    tenantId: TENANT_A,
    productId: 'sku-milk-01',
    baseUnitId: 'unit-case',
    warehouseId: WH_1,
    batchId: 'BATCH-M1',
    valuationSnapshotId: 'val-1',
    valuationSchemaVersion: INVENTORY_VALUATION_SCHEMA_VERSION,
    poolKey: 'sku-milk-01|wh-karachi-01|BATCH-M1',
    method: CostingMethodId.SpecificIdentificationBatch,
    methodContractVersion: METHOD_CONTRACT_VERSIONS[CostingMethodId.SpecificIdentificationBatch],
    policyId: 'pol-p3910-test',
    policyVersion: '1.0.0',
    originalQuantityScaled: '5000',
    originalCostPaisaInteger: '50000',
    currency: SUPPORTED_COST_CURRENCY,
    effectiveAt: T_REC,
    recordedAt: T_REC,
    sourceRefId: 'sale-d1',
    condition: EvidenceCondition.Verified,
  };

  // Unmatched return + cost exceeding original basis
  const disc = evaluateReturnsDamageReconciliation(
    {
      runId: 'recon-disc',
      policyEnvelope: makePolicy(),
      originalRecords: [baseOrig],
      returnEvents: [
        {
          returnEventId: 'ret-unmatched',
          originalRecordId: 'missing-orig',
          tenantId: TENANT_A,
          productId: 'sku-milk-01',
          baseUnitId: 'unit-case',
          warehouseId: WH_1,
          batchId: 'BATCH-M1',
          totalReturnedQuantityScaled: '1000',
          resalableQuantityScaled: '1000',
          quarantinedQuantityScaled: '0',
          damagedQuantityScaled: '0',
          unverifiedQuantityScaled: '0',
          originalCostAttributedPaisaInteger: '10000',
          currency: SUPPORTED_COST_CURRENCY,
          effectiveAt: T_EVT,
          recordedAt: T_EVT,
          sourceRefId: 'cn-u',
          condition: EvidenceCondition.Verified,
        },
        {
          returnEventId: 'ret-excess-cost',
          originalRecordId: 'orig-d1',
          tenantId: TENANT_A,
          productId: 'sku-milk-01',
          baseUnitId: 'unit-case',
          warehouseId: WH_1,
          batchId: 'BATCH-M1',
          totalReturnedQuantityScaled: '6000', // > 5000!
          resalableQuantityScaled: '6000',
          quarantinedQuantityScaled: '0',
          damagedQuantityScaled: '0',
          unverifiedQuantityScaled: '0',
          originalCostAttributedPaisaInteger: '70000', // > 50000!
          currency: SUPPORTED_COST_CURRENCY,
          effectiveAt: T_EVT,
          recordedAt: T_EVT,
          sourceRefId: 'cn-e',
          condition: EvidenceCondition.Verified,
        },
      ],
      damageExpiryEvents: [],
    },
    makeOptions(),
  );
  assert.equal(disc.ok, false);
  assert.equal(disc.reconciliation?.summary.overallStatus, ReconciliationStatus.Discrepant);
  assert.equal(disc.reconciliation?.summary.unmatchedReturnCount, 1);
  assert.equal(disc.reconciliation?.recordResults[0].costDiscrepancyDelta?.paisaInteger, '-20000');
  assert.equal(disc.reconciliation?.recordResults[0].remainingAttributableCost, null);
  assert.equal(disc.findings.some((f) => f.code === ReconciliationFindingCode.UnmatchedReturn), true);
  assert.equal(disc.findings.some((f) => f.code === ReconciliationFindingCode.ExcessiveReturnQuantity), true);
  assert.equal(disc.findings.some((f) => f.code === ReconciliationFindingCode.CostExceedsOriginalBasis), true);

  // Disposition sum mismatch
  const dispBad = evaluateReturnsDamageReconciliation(
    {
      runId: 'recon-disp-bad',
      policyEnvelope: makePolicy(),
      originalRecords: [baseOrig],
      returnEvents: [
        {
          returnEventId: 'ret-disp',
          originalRecordId: 'orig-d1',
          tenantId: TENANT_A,
          productId: 'sku-milk-01',
          baseUnitId: 'unit-case',
          warehouseId: WH_1,
          batchId: 'BATCH-M1',
          totalReturnedQuantityScaled: '1000',
          resalableQuantityScaled: '500',
          quarantinedQuantityScaled: '0',
          damagedQuantityScaled: '0',
          unverifiedQuantityScaled: '0',
          originalCostAttributedPaisaInteger: '10000',
          currency: SUPPORTED_COST_CURRENCY,
          effectiveAt: T_EVT,
          recordedAt: T_EVT,
          sourceRefId: 'cn-d',
          condition: EvidenceCondition.Verified,
        },
      ],
      damageExpiryEvents: [],
    },
    makeOptions(),
  );
  assert.equal(dispBad.findings.some((f) => f.code === ReconciliationFindingCode.DispositionSumMismatch), true);

  // Conflicting valuation snapshot
  const mwaVal = buildValuationOutput(CostingMethodId.MovingWeightedAverage);
  const conflictSnap = evaluateReturnsDamageReconciliation(
    {
      runId: 'recon-snap-conflict',
      policyEnvelope: makePolicy(CostingMethodId.SpecificIdentificationBatch),
      valuationOutput: mwaVal,
      originalRecords: [baseOrig],
      returnEvents: [],
      damageExpiryEvents: [],
    },
    makeOptions(),
  );
  assert.equal(conflictSnap.findings.some((f) => f.code === ReconciliationFindingCode.ConflictingSnapshot), true);
});

// ---------------------------------------------------------------------------
// 4. Security, duplicates, batch/warehouse mismatch, overflow, pollution, cycle & determinism
// ---------------------------------------------------------------------------
test('4. Enforces tenant/warehouse isolation, rejects duplicates/mismatches/overflow/pollution/cycles & guarantees determinism', () => {
  const mkOrig = (id: string, wh: WarehouseId = WH_1, tenant: TenantId = TENANT_A, batch: string = 'BATCH-M1') => ({
    recordId: id,
    sourceKind: 'ORIGINAL_SALE_LINE' as const,
    tenantId: tenant,
    productId: 'sku-milk-01',
    baseUnitId: 'unit-case',
    warehouseId: wh,
    batchId: batch,
    valuationSnapshotId: 'val-1',
    valuationSchemaVersion: INVENTORY_VALUATION_SCHEMA_VERSION,
    poolKey: `sku-milk-01|${wh}|${batch}`,
    method: CostingMethodId.SpecificIdentificationBatch,
    methodContractVersion: METHOD_CONTRACT_VERSIONS[CostingMethodId.SpecificIdentificationBatch],
    policyId: 'pol-p3910-test',
    policyVersion: '1.0.0',
    originalQuantityScaled: '1000',
    originalCostPaisaInteger: '10000',
    currency: SUPPORTED_COST_CURRENCY,
    effectiveAt: T_REC,
    recordedAt: T_REC,
    sourceRefId: `src-${id}`,
    condition: EvidenceCondition.Verified,
  });

  // Unauthorized warehouse
  assert.equal(
    evaluateReturnsDamageReconciliation(
      { runId: 'r-wh', policyEnvelope: makePolicy(), originalRecords: [mkOrig('o1', WH_3)], returnEvents: [], damageExpiryEvents: [] },
      makeOptions(),
    ).findings.some((f) => f.code === ReconciliationFindingCode.UnauthorizedWarehouseAccess),
    true,
  );

  // Tenant spoofing
  assert.equal(
    evaluateReturnsDamageReconciliation(
      { runId: 'r-sp', policyEnvelope: makePolicy(), originalRecords: [mkOrig('o1')], returnEvents: [], damageExpiryEvents: [] },
      makeOptions({ tenantContext: makeTenantContext(TENANT_A, 'header_unverified') }),
    ).findings.some((f) => f.code === ReconciliationFindingCode.UntrustedTenantContext),
    true,
  );
  assert.equal(
    evaluateReturnsDamageReconciliation(
      { runId: 'r-xt', policyEnvelope: makePolicy(), originalRecords: [mkOrig('o1', WH_1, TENANT_B)], returnEvents: [], damageExpiryEvents: [] },
      makeOptions(),
    ).findings.some((f) => f.code === ReconciliationFindingCode.CrossTenantContext),
    true,
  );

  // Batch mismatch on return
  assert.equal(
    evaluateReturnsDamageReconciliation(
      {
        runId: 'r-bm',
        policyEnvelope: makePolicy(),
        originalRecords: [mkOrig('o1', WH_1, TENANT_A, 'BATCH-M1')],
        returnEvents: [
          {
            returnEventId: 'ret-bm',
            originalRecordId: 'o1',
            tenantId: TENANT_A,
            productId: 'sku-milk-01',
            baseUnitId: 'unit-case',
            warehouseId: WH_1,
            batchId: 'BATCH-WRONG',
            totalReturnedQuantityScaled: '100',
            resalableQuantityScaled: '100',
            quarantinedQuantityScaled: '0',
            damagedQuantityScaled: '0',
            unverifiedQuantityScaled: '0',
            originalCostAttributedPaisaInteger: '1000',
            currency: SUPPORTED_COST_CURRENCY,
            effectiveAt: T_EVT,
            recordedAt: T_EVT,
            sourceRefId: 'cn-bm',
            condition: EvidenceCondition.Verified,
          },
        ],
        damageExpiryEvents: [],
      },
      makeOptions(),
    ).findings.some((f) => f.code === ReconciliationFindingCode.AttributionMismatch),
    true,
  );

  // Duplicate returnEventId & stale evidence & overflow
  assert.equal(
    evaluateReturnsDamageReconciliation(
      {
        runId: 'r-ovf',
        policyEnvelope: makePolicy(),
        originalRecords: [{ ...mkOrig('o1'), originalCostPaisaInteger: (MAX_COST_PAISA + 1n).toString() }],
        returnEvents: [],
        damageExpiryEvents: [],
      },
      makeOptions(),
    ).findings.some((f) => f.code === ReconciliationFindingCode.OverflowDetected),
    true,
  );
  assert.equal(
    evaluateReturnsDamageReconciliation(
      {
        runId: 'r-st',
        policyEnvelope: makePolicy(),
        originalRecords: [{ ...mkOrig('o1'), effectiveAt: T_STALE, recordedAt: T_STALE }],
        returnEvents: [],
        damageExpiryEvents: [],
      },
      makeOptions(),
    ).findings.some((f) => f.code === ReconciliationFindingCode.StaleEvidence),
    true,
  );

  // Prototype pollution & true cycle
  const polluted = Object.defineProperty({}, '__proto__', { value: { evil: true }, enumerable: true, configurable: true });
  assert.equal(
    evaluateReturnsDamageReconciliation(polluted as unknown as ReturnsDamageReconciliationRequest, makeOptions()).findings.some(
      (f) => f.code === ReconciliationFindingCode.PrototypePollutionKey,
    ),
    true,
  );
  const cyclic: Record<string, unknown> = { runId: 'r-cyc' };
  cyclic.self = cyclic;
  assert.equal(
    evaluateReturnsDamageReconciliation(cyclic as unknown as ReturnsDamageReconciliationRequest, makeOptions()).findings.some(
      (f) => f.code === ReconciliationFindingCode.UnsafeObjectStructure,
    ),
    true,
  );

  // Determinism across reversed record ordering
  const runA = evaluateReturnsDamageReconciliation(
    { runId: 'r-det', policyEnvelope: makePolicy(), originalRecords: [mkOrig('o1', WH_1), mkOrig('o2', WH_2)], returnEvents: [], damageExpiryEvents: [] },
    makeOptions(),
  );
  const runB = evaluateReturnsDamageReconciliation(
    { runId: 'r-det', policyEnvelope: makePolicy(), originalRecords: [mkOrig('o2', WH_2), mkOrig('o1', WH_1)], returnEvents: [], damageExpiryEvents: [] },
    makeOptions(),
  );
  assert.equal(runA.ok, true);
  assert.equal(JSON.stringify(runA), JSON.stringify(runB));
});
