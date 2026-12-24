import test from 'node:test';
import assert from 'node:assert/strict';

import { AiAuthorityLevel, QUANTITY_SCALE } from '../src/shared/constants.ts';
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
  type CostingPolicyConfig,
} from '../src/shared/costingPolicyArchitecture.ts';
import {
  INVENTORY_VALUATION_NON_CLAIMS,
  INVENTORY_VALUATION_SCHEMA_VERSION,
  InventoryValuationFindingCode,
  ValuationCoverageStatus,
  ValuationLineStatus,
  ValuationMovementKind,
  evaluateInventoryValuationSnapshot,
  serializeInventoryValuationForJson,
  type InventoryValuationOptions,
  type InventoryValuationRequest,
} from '../src/shared/inventoryValuationEngine.ts';
import { ResidualDistributionPolicy } from '../src/shared/landedCostAllocation.ts';
import { RoundingMode } from '../src/shared/money.ts';
import { EvidenceCondition } from '../src/shared/planningContracts.ts';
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
const T_REC_1 = '2026-12-20T09:30:00.000Z';
const T_REC_2 = '2026-12-20T10:00:00.000Z';
const T_ISSUE_1 = '2026-12-20T10:30:00.000Z';
const T_TRANS_1 = '2026-12-20T11:00:00.000Z';
const T_STALE = '2026-12-19T00:00:00.000Z';
const MAX_AGE_MS = 14_400_000; // 4h

function makeTenantContext(
  tenantId: TenantId = TENANT_A,
  source: TenantContext['source'] = 'auth_token',
): TenantContext {
  return {
    tenantId,
    isolationMode: 'strict_row_scoped',
    source,
  };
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

function makeBaseOptions(
  overrides: Partial<InventoryValuationOptions> = {},
): InventoryValuationOptions {
  return {
    tenantContext: makeTenantContext(TENANT_A),
    warehouseAccessGrant: makeWarehouseGrant([WH_1, WH_2]),
    referenceTime: REF_TIME,
    maxAgeMs: MAX_AGE_MS,
    ...overrides,
  };
}

function makePolicy(
  method: CostingMethodId,
  overrides: Partial<CostingPolicyConfig> = {},
): CostingPolicyConfig {
  const defaultGranularity =
    method === CostingMethodId.SpecificIdentificationBatch
      ? CostPoolGranularity.PerWarehousePerBatch
      : CostPoolGranularity.PerWarehouse;

  return {
    schemaVersion: COSTING_POLICY_SCHEMA_VERSION,
    policyId: 'pol-p398-test',
    policyVersion: '1.0.0',
    method,
    methodContractVersion: METHOD_CONTRACT_VERSIONS[method],
    costPoolGranularity: defaultGranularity,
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
        ? {
            layerExhaustionMode: 'EXACT_CONSUME_FIFO_ORDER',
            allowNegativeLayerBalance: false,
            requireLedgerSequenceMonotonicity: true,
          }
        : null,
    movingWeightedAverageConfig:
      method === CostingMethodId.MovingWeightedAverage
        ? {
            recalculationTrigger: 'ON_COST_BEARING_RECEIPT',
            driftProtectionMode: 'EXACT_RATIONAL_INTERNAL',
            allowNegativePoolBalance: false,
          }
        : null,
    specificBatchConfig:
      method === CostingMethodId.SpecificIdentificationBatch
        ? {
            requireMandatoryBatchIdOnAllMovements: true,
            allowUnbatchedFallback: false,
            requireBatchIdMatchWithP34: true,
            allowCrossBatchCostPooling: false,
          }
        : null,
    ...overrides,
  };
}

function makeVerifiedOpening(
  overrides: Partial<InventoryValuationRequest['openingBalances'][number]> = {},
): InventoryValuationRequest['openingBalances'][number] {
  return {
    openingId: 'op-1',
    tenantId: TENANT_A,
    productId: 'sku-soap-01',
    baseUnitId: 'unit-case',
    warehouseId: WH_1,
    batchId: null,
    status: 'CONFIRMED_ZERO',
    quantityScaled: '0',
    extendedCostPaisaInteger: '0',
    currency: SUPPORTED_COST_CURRENCY,
    ledgerSequence: 0,
    effectiveAt: T_OPEN,
    recordedAt: T_OPEN,
    sourceRefId: 'src-op-1',
    condition: EvidenceCondition.Verified,
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// 1. FIFO, MWA, and Specific-Batch valuation + product/warehouse/batch rollups
// ---------------------------------------------------------------------------
test('1. Exact FIFO_FINANCIAL valuation with multi-component layers, FEFO divergence advisory & non-claims', () => {
  const req: InventoryValuationRequest = {
    snapshotId: 'snap-fifo-01',
    policyEnvelope: {
      policy: makePolicy(CostingMethodId.FifoFinancial),
      isActivated: false,
    },
    openingBalances: [makeVerifiedOpening()],
    movements: [
      {
        eventId: 'ev-rec-1',
        kind: ValuationMovementKind.PurchaseReceipt,
        tenantId: TENANT_A,
        productId: 'sku-soap-01',
        baseUnitId: 'unit-case',
        warehouseId: WH_1,
        batchId: 'BATCH-LATE-EXP',
        quantityScaled: '10000', // 10 cases
        extendedCostPaisaInteger: '105000', // 1000.00 + 80.00 - 50.00 + 20.00 = 1050.00 PKR
        currency: SUPPORTED_COST_CURRENCY,
        ledgerSequence: 1,
        effectiveAt: T_REC_1,
        recordedAt: T_REC_1,
        sourceRefId: 'grn-1',
        condition: EvidenceCondition.Verified,
        physicalFefoOrderRank: 2,
        components: [
          { componentRefId: 'c1', category: 'source_purchase', amountPaisaInteger: '100000', currency: SUPPORTED_COST_CURRENCY, sourceRefId: 'inv-1' },
          { componentRefId: 'c2', category: 'freight_handling', amountPaisaInteger: '8000', currency: SUPPORTED_COST_CURRENCY, sourceRefId: 'frt-1' },
          { componentRefId: 'c3', category: 'trade_discount_rebate', amountPaisaInteger: '-5000', currency: SUPPORTED_COST_CURRENCY, sourceRefId: 'disc-1' },
          { componentRefId: 'c4', category: 'non_recoverable_tax', amountPaisaInteger: '2000', currency: SUPPORTED_COST_CURRENCY, sourceRefId: 'tax-1' },
        ],
      },
      {
        eventId: 'ev-rec-2',
        kind: ValuationMovementKind.PurchaseReceipt,
        tenantId: TENANT_A,
        productId: 'sku-soap-01',
        baseUnitId: 'unit-case',
        warehouseId: WH_1,
        batchId: 'BATCH-EARLY-EXP',
        quantityScaled: '10000', // 10 cases @ 200.00/case
        extendedCostPaisaInteger: '200000',
        currency: SUPPORTED_COST_CURRENCY,
        ledgerSequence: 2,
        effectiveAt: T_REC_2,
        recordedAt: T_REC_2,
        sourceRefId: 'grn-2',
        condition: EvidenceCondition.Verified,
        physicalFefoOrderRank: 1,
      },
      {
        eventId: 'ev-issue-1',
        kind: ValuationMovementKind.Issue,
        tenantId: TENANT_A,
        productId: 'sku-soap-01',
        baseUnitId: 'unit-case',
        warehouseId: WH_1,
        batchId: 'BATCH-EARLY-EXP', // Physical FEFO picked earlier-expiring batch
        quantityScaled: '12000', // Consumes all 10 from ev-rec-1 (105000) + 2 from ev-rec-2 (40000) = 145000
        extendedCostPaisaInteger: null,
        currency: SUPPORTED_COST_CURRENCY,
        ledgerSequence: 3,
        effectiveAt: T_ISSUE_1,
        recordedAt: T_ISSUE_1,
        sourceRefId: 'ord-1',
        condition: EvidenceCondition.Verified,
        physicalFefoOrderRank: 1,
      },
    ],
    physicalSnapshotLines: [
      {
        lineId: 'phys-1',
        tenantId: TENANT_A,
        productId: 'sku-soap-01',
        baseUnitId: 'unit-case',
        warehouseId: WH_1,
        batchId: 'BATCH-LATE-EXP',
        physicalQuantityScaled: '8000',
        condition: EvidenceCondition.Verified,
        sourceRefId: 'cnt-1',
      },
    ],
  };

  const res = evaluateInventoryValuationSnapshot(req, makeBaseOptions());
  assert.equal(res.ok, true);
  assert.ok(res.valuation);
  assert.equal(res.valuation.schemaVersion, INVENTORY_VALUATION_SCHEMA_VERSION);
  assert.equal(Object.isFrozen(res.valuation), true);
  assert.equal(res.valuation.reconciliation.coverageStatus, ValuationCoverageStatus.Full);
  assert.equal(res.valuation.reconciliation.coverageBasisPoints, '10000');
  assert.equal(res.valuation.reconciliation.totalValuedQuantity.scaledInteger, '8000');
  assert.equal(res.valuation.reconciliation.totalOutflowValue.paisaInteger, '145000');
  assert.equal(res.valuation.reconciliation.totalValuedValue.paisaInteger, '160000');
  assert.equal(res.valuation.reconciliation.allPoolsReconcileQuantity, true);
  assert.equal(res.valuation.reconciliation.allPoolsReconcileValue, true);
  assert.equal(res.valuation.reconciliation.allComponentSumsMatch, true);
  assert.equal(res.valuation.reconciliation.fefoDivergenceCount, 1);
  assert.equal(
    res.findings.some((f) => f.code === InventoryValuationFindingCode.FefoDivergenceAdvisory),
    true,
  );
  // Pooled FIFO batch rollup MUST NOT invent batch-specific valuation
  assert.equal(res.valuation.batchRollups[0].attributionBasis, 'METHOD_POOLED_NOT_BATCH_SPECIFIC');
  assert.equal(res.valuation.batchRollups[0].valuedAmount, null);
  assert.deepEqual(res.nonClaims, INVENTORY_VALUATION_NON_CLAIMS);
  assert.equal(res.nonClaims.aiAuthorityLevel, AiAuthorityLevel.AdvisoryOnly);
  assert.equal(res.nonClaims.isCogsOrMarginCalculation, false);
  assert.equal(res.nonClaims.physicalFefoEqualsFinancialFifo, false);
  assert.equal(res.nonClaims.isZeroAssignedToUnvaluedStock, false);

  // JSON serializability
  const json = serializeInventoryValuationForJson(res);
  assert.equal(typeof JSON.stringify(json), 'string');
});

// ---------------------------------------------------------------------------
// 2. MOVING_WEIGHTED_AVERAGE exact rational & bounded explicit scale drift
// ---------------------------------------------------------------------------
test('2. MOVING_WEIGHTED_AVERAGE exact rational and explicit-scale drift protection exhaust to 0n', () => {
  const reqExact: InventoryValuationRequest = {
    snapshotId: 'snap-mwa-exact',
    policyEnvelope: {
      policy: makePolicy(CostingMethodId.MovingWeightedAverage),
      isActivated: false,
    },
    openingBalances: [makeVerifiedOpening()],
    movements: [
      {
        eventId: 'mwa-r1',
        kind: ValuationMovementKind.PurchaseReceipt,
        tenantId: TENANT_A,
        productId: 'sku-soap-01',
        baseUnitId: 'unit-case',
        warehouseId: WH_1,
        batchId: null,
        quantityScaled: '1000', // 1 case
        extendedCostPaisaInteger: '10000', // 100.00
        currency: SUPPORTED_COST_CURRENCY,
        ledgerSequence: 1,
        effectiveAt: T_REC_1,
        recordedAt: T_REC_1,
        sourceRefId: 'grn-1',
        condition: EvidenceCondition.Verified,
      },
      {
        eventId: 'mwa-r2',
        kind: ValuationMovementKind.PurchaseReceipt,
        tenantId: TENANT_A,
        productId: 'sku-soap-01',
        baseUnitId: 'unit-case',
        warehouseId: WH_1,
        batchId: null,
        quantityScaled: '2000', // 2 cases
        extendedCostPaisaInteger: '20000', // 200.00 -> avg 100.00/case
        currency: SUPPORTED_COST_CURRENCY,
        ledgerSequence: 2,
        effectiveAt: T_REC_2,
        recordedAt: T_REC_2,
        sourceRefId: 'grn-2',
        condition: EvidenceCondition.Verified,
      },
      {
        eventId: 'mwa-i1',
        kind: ValuationMovementKind.Issue,
        tenantId: TENANT_A,
        productId: 'sku-soap-01',
        baseUnitId: 'unit-case',
        warehouseId: WH_1,
        batchId: null,
        quantityScaled: '1500', // 1.5 cases -> 15000
        extendedCostPaisaInteger: null,
        currency: SUPPORTED_COST_CURRENCY,
        ledgerSequence: 3,
        effectiveAt: T_ISSUE_1,
        recordedAt: T_ISSUE_1,
        sourceRefId: 'ord-1',
        condition: EvidenceCondition.Verified,
      },
    ],
  };

  const resExact = evaluateInventoryValuationSnapshot(reqExact, makeBaseOptions());
  assert.equal(resExact.ok, true);
  assert.equal(resExact.valuation?.reconciliation.totalOutflowValue.paisaInteger, '15000');
  assert.equal(resExact.valuation?.reconciliation.totalValuedValue.paisaInteger, '15000');

  // Non-exact 1/3 split with EXACT_ONLY_NO_ROUNDING MUST fail closed
  const reqStrictFail: InventoryValuationRequest = {
    ...reqExact,
    snapshotId: 'snap-mwa-strict-fail',
    policyEnvelope: {
      policy: makePolicy(CostingMethodId.MovingWeightedAverage, {
        residualPolicy: ResidualDistributionPolicy.ExactOnlyNoRounding,
      }),
      isActivated: false,
    },
    movements: [
      {
        eventId: 'mwa-f1',
        kind: ValuationMovementKind.PurchaseReceipt,
        tenantId: TENANT_A,
        productId: 'sku-soap-01',
        baseUnitId: 'unit-case',
        warehouseId: WH_1,
        batchId: null,
        quantityScaled: '3000',
        extendedCostPaisaInteger: '1000', // 10.00 / 3
        currency: SUPPORTED_COST_CURRENCY,
        ledgerSequence: 1,
        effectiveAt: T_REC_1,
        recordedAt: T_REC_1,
        sourceRefId: 'grn-1',
        condition: EvidenceCondition.Verified,
      },
      {
        eventId: 'mwa-fi1',
        kind: ValuationMovementKind.Issue,
        tenantId: TENANT_A,
        productId: 'sku-soap-01',
        baseUnitId: 'unit-case',
        warehouseId: WH_1,
        batchId: null,
        quantityScaled: '1000',
        extendedCostPaisaInteger: null,
        currency: SUPPORTED_COST_CURRENCY,
        ledgerSequence: 2,
        effectiveAt: T_ISSUE_1,
        recordedAt: T_ISSUE_1,
        sourceRefId: 'ord-1',
        condition: EvidenceCondition.Verified,
      },
    ],
  };
  const resStrictFail = evaluateInventoryValuationSnapshot(reqStrictFail, makeBaseOptions());
  assert.equal(resStrictFail.ok, false);
  assert.equal(
    resStrictFail.findings.some(
      (f) => f.code === InventoryValuationFindingCode.RoundingRemainderRejected,
    ),
    true,
  );

  // Full exhaustion under FIXED_SCALE_BIGINT_EXPLICIT guarantees ending value === 0n
  const reqBounded: InventoryValuationRequest = {
    ...reqStrictFail,
    snapshotId: 'snap-mwa-bounded',
    policyEnvelope: {
      policy: makePolicy(CostingMethodId.MovingWeightedAverage, {
        unitCostPrecisionStrategy: UnitCostPrecisionStrategy.FixedScaleBigIntExplicit,
        explicitUnitCostDecimalPlaces: 6,
        explicitRoundingMode: RoundingMode.HalfUp,
        residualPolicy: ResidualDistributionPolicy.LargestRemainderCanonicalLineId,
        movingWeightedAverageConfig: {
          recalculationTrigger: 'ON_COST_BEARING_RECEIPT',
          driftProtectionMode: 'EXPLICIT_SCALE_BOUNDED',
          allowNegativePoolBalance: false,
        },
      }),
      isActivated: false,
    },
    movements: [
      ...reqStrictFail.movements,
      {
        eventId: 'mwa-fi2',
        kind: ValuationMovementKind.Issue,
        tenantId: TENANT_A,
        productId: 'sku-soap-01',
        baseUnitId: 'unit-case',
        warehouseId: WH_1,
        batchId: null,
        quantityScaled: '2000',
        extendedCostPaisaInteger: null,
        currency: SUPPORTED_COST_CURRENCY,
        ledgerSequence: 3,
        effectiveAt: T_TRANS_1,
        recordedAt: T_TRANS_1,
        sourceRefId: 'ord-2',
        condition: EvidenceCondition.Verified,
      },
    ],
  };
  const resBounded = evaluateInventoryValuationSnapshot(reqBounded, makeBaseOptions());
  assert.equal(resBounded.ok, true);
  assert.equal(resBounded.valuation?.reconciliation.totalValuedQuantity.scaledInteger, '0');
  assert.equal(resBounded.valuation?.reconciliation.totalValuedValue.paisaInteger, '0');
});

// ---------------------------------------------------------------------------
// 3. SPECIFIC_IDENTIFICATION_BATCH independent pools & unbatched rejection
// ---------------------------------------------------------------------------
test('3. SPECIFIC_IDENTIFICATION_BATCH isolates batches and rejects unbatched movements', () => {
  const req: InventoryValuationRequest = {
    snapshotId: 'snap-spec-batch-01',
    policyEnvelope: {
      policy: makePolicy(CostingMethodId.SpecificIdentificationBatch),
      isActivated: false,
    },
    openingBalances: [
      makeVerifiedOpening({ openingId: 'op-b1', batchId: 'BATCH-A' }),
      makeVerifiedOpening({ openingId: 'op-b2', batchId: 'BATCH-B' }),
    ],
    movements: [
      {
        eventId: 'sb-r1',
        kind: ValuationMovementKind.PurchaseReceipt,
        tenantId: TENANT_A,
        productId: 'sku-soap-01',
        baseUnitId: 'unit-case',
        warehouseId: WH_1,
        batchId: 'BATCH-A',
        quantityScaled: '5000',
        extendedCostPaisaInteger: '50000',
        currency: SUPPORTED_COST_CURRENCY,
        ledgerSequence: 1,
        effectiveAt: T_REC_1,
        recordedAt: T_REC_1,
        sourceRefId: 'grn-a',
        condition: EvidenceCondition.Verified,
      },
      {
        eventId: 'sb-r2',
        kind: ValuationMovementKind.PurchaseReceipt,
        tenantId: TENANT_A,
        productId: 'sku-soap-01',
        baseUnitId: 'unit-case',
        warehouseId: WH_1,
        batchId: 'BATCH-B',
        quantityScaled: '5000',
        extendedCostPaisaInteger: '90000',
        currency: SUPPORTED_COST_CURRENCY,
        ledgerSequence: 2,
        effectiveAt: T_REC_2,
        recordedAt: T_REC_2,
        sourceRefId: 'grn-b',
        condition: EvidenceCondition.Verified,
      },
      {
        eventId: 'sb-i1',
        kind: ValuationMovementKind.Issue,
        tenantId: TENANT_A,
        productId: 'sku-soap-01',
        baseUnitId: 'unit-case',
        warehouseId: WH_1,
        batchId: 'BATCH-B',
        quantityScaled: '2000',
        extendedCostPaisaInteger: null,
        currency: SUPPORTED_COST_CURRENCY,
        ledgerSequence: 3,
        effectiveAt: T_ISSUE_1,
        recordedAt: T_ISSUE_1,
        sourceRefId: 'ord-b',
        condition: EvidenceCondition.Verified,
      },
    ],
  };

  const res = evaluateInventoryValuationSnapshot(req, makeBaseOptions());
  assert.equal(res.ok, true);
  assert.equal(res.valuation?.batchRollups.length, 2);
  const batchA = res.valuation?.batchRollups.find((b) => b.batchId === 'BATCH-A');
  const batchB = res.valuation?.batchRollups.find((b) => b.batchId === 'BATCH-B');
  assert.equal(batchA?.attributionBasis, 'BATCH_SPECIFIC_COST_POOL');
  assert.equal(batchA?.valuedAmount?.paisaInteger, '50000');
  assert.equal(batchB?.valuedAmount?.paisaInteger, '54000');

  // Unbatched event fails closed
  const badRes = evaluateInventoryValuationSnapshot(
    {
      ...req,
      movements: [
        ...req.movements,
        {
          eventId: 'sb-unbatched',
          kind: ValuationMovementKind.PurchaseReceipt,
          tenantId: TENANT_A,
          productId: 'sku-soap-01',
          baseUnitId: 'unit-case',
          warehouseId: WH_1,
          batchId: null,
          quantityScaled: '1000',
          extendedCostPaisaInteger: '10000',
          currency: SUPPORTED_COST_CURRENCY,
          ledgerSequence: 4,
          effectiveAt: T_TRANS_1,
          recordedAt: T_TRANS_1,
          sourceRefId: 'grn-bad',
          condition: EvidenceCondition.Verified,
        },
      ],
    },
    makeBaseOptions(),
  );
  assert.equal(badRes.ok, false);
  assert.equal(badRes.valuation, null);
  assert.equal(
    badRes.findings.some((f) => f.code === InventoryValuationFindingCode.MissingBatchIdentity),
    true,
  );
});

// ---------------------------------------------------------------------------
// 4. Partial & unvalued stock + UNKNOWN opening balance (never zero-costed!)
// ---------------------------------------------------------------------------
test('4. Reports partial & unvalued physical quantities separately and never invents opening balances', () => {
  const reqPartial: InventoryValuationRequest = {
    snapshotId: 'snap-partial-01',
    policyEnvelope: {
      policy: makePolicy(CostingMethodId.FifoFinancial),
      isActivated: false,
    },
    openingBalances: [makeVerifiedOpening()],
    movements: [
      {
        eventId: 'p-r1',
        kind: ValuationMovementKind.PurchaseReceipt,
        tenantId: TENANT_A,
        productId: 'sku-soap-01',
        baseUnitId: 'unit-case',
        warehouseId: WH_1,
        batchId: null,
        quantityScaled: '4000',
        extendedCostPaisaInteger: '40000',
        currency: SUPPORTED_COST_CURRENCY,
        ledgerSequence: 1,
        effectiveAt: T_REC_1,
        recordedAt: T_REC_1,
        sourceRefId: 'grn-1',
        condition: EvidenceCondition.Verified,
      },
    ],
    physicalSnapshotLines: [
      {
        lineId: 'phys-over',
        tenantId: TENANT_A,
        productId: 'sku-soap-01',
        baseUnitId: 'unit-case',
        warehouseId: WH_1,
        batchId: null,
        physicalQuantityScaled: '10000', // 4000 valued + 6000 unvalued
        condition: EvidenceCondition.Verified,
        sourceRefId: 'cnt-1',
      },
    ],
  };

  const resPartial = evaluateInventoryValuationSnapshot(reqPartial, makeBaseOptions());
  assert.equal(resPartial.ok, true);
  assert.equal(resPartial.valuation?.reconciliation.coverageStatus, ValuationCoverageStatus.Partial);
  assert.equal(resPartial.valuation?.reconciliation.coverageBasisPoints, '4000');
  assert.equal(resPartial.valuation?.reconciliation.totalValuedQuantity.scaledInteger, '4000');
  assert.equal(resPartial.valuation?.reconciliation.totalUnvaluedQuantity.scaledInteger, '6000');
  assert.equal(resPartial.valuation?.poolValuations[0].status, ValuationLineStatus.PartiallyValued);
  assert.equal(resPartial.valuation?.reconciliation.zeroCostAssignedToUnvaluedStock, false);

  // UNKNOWN opening balance fails closed with MissingOpeningBalance
  const resUnknown = evaluateInventoryValuationSnapshot(
    {
      ...reqPartial,
      openingBalances: [
        makeVerifiedOpening({
          status: 'UNKNOWN',
          quantityScaled: null,
          extendedCostPaisaInteger: null,
        }),
      ],
    },
    makeBaseOptions(),
  );
  assert.equal(resUnknown.ok, false);
  assert.equal(
    resUnknown.findings.some((f) => f.code === InventoryValuationFindingCode.MissingOpeningBalance),
    true,
  );
});

// ---------------------------------------------------------------------------
// 5. Transfer cost continuity (warehouse-to-warehouse) & mismatch detection
// ---------------------------------------------------------------------------
test('5. Preserves exact cost & component breakdown across paired warehouse transfers', () => {
  const reqTransfer: InventoryValuationRequest = {
    snapshotId: 'snap-trf-01',
    policyEnvelope: {
      policy: makePolicy(CostingMethodId.FifoFinancial),
      isActivated: false,
    },
    openingBalances: [
      makeVerifiedOpening({ openingId: 'op-w1', warehouseId: WH_1 }),
      makeVerifiedOpening({ openingId: 'op-w2', warehouseId: WH_2 }),
    ],
    movements: [
      {
        eventId: 'trf-rec',
        kind: ValuationMovementKind.PurchaseReceipt,
        tenantId: TENANT_A,
        productId: 'sku-soap-01',
        baseUnitId: 'unit-case',
        warehouseId: WH_1,
        batchId: null,
        quantityScaled: '10000',
        extendedCostPaisaInteger: '110000',
        currency: SUPPORTED_COST_CURRENCY,
        ledgerSequence: 1,
        effectiveAt: T_REC_1,
        recordedAt: T_REC_1,
        sourceRefId: 'grn-1',
        condition: EvidenceCondition.Verified,
        components: [
          { componentRefId: 'tc1', category: 'source_purchase', amountPaisaInteger: '100000', currency: SUPPORTED_COST_CURRENCY, sourceRefId: 'inv-1' },
          { componentRefId: 'tc2', category: 'freight_handling', amountPaisaInteger: '10000', currency: SUPPORTED_COST_CURRENCY, sourceRefId: 'frt-1' },
        ],
      },
      {
        eventId: 'trf-out',
        kind: ValuationMovementKind.TransferOut,
        tenantId: TENANT_A,
        productId: 'sku-soap-01',
        baseUnitId: 'unit-case',
        warehouseId: WH_1,
        batchId: null,
        quantityScaled: '4000',
        extendedCostPaisaInteger: null,
        currency: SUPPORTED_COST_CURRENCY,
        ledgerSequence: 2,
        effectiveAt: T_ISSUE_1,
        recordedAt: T_ISSUE_1,
        sourceRefId: 'trf-doc-1',
        transferContinuityId: 'CONT-001',
        condition: EvidenceCondition.Verified,
      },
      {
        eventId: 'trf-in',
        kind: ValuationMovementKind.TransferIn,
        tenantId: TENANT_A,
        productId: 'sku-soap-01',
        baseUnitId: 'unit-case',
        warehouseId: WH_2,
        batchId: null,
        quantityScaled: '4000',
        extendedCostPaisaInteger: null, // Inherits exact 44000 from CONT-001
        currency: SUPPORTED_COST_CURRENCY,
        ledgerSequence: 3,
        effectiveAt: T_TRANS_1,
        recordedAt: T_TRANS_1,
        sourceRefId: 'trf-doc-1',
        transferContinuityId: 'CONT-001',
        condition: EvidenceCondition.Verified,
      },
    ],
  };

  const res = evaluateInventoryValuationSnapshot(reqTransfer, makeBaseOptions());
  assert.equal(res.ok, true);
  assert.equal(res.valuation?.warehouseRollups.length, 2);
  const w1 = res.valuation?.warehouseRollups.find((w) => w.warehouseId === WH_1);
  const w2 = res.valuation?.warehouseRollups.find((w) => w.warehouseId === WH_2);
  assert.equal(w1?.valuedAmount.paisaInteger, '66000');
  assert.equal(w2?.valuedAmount.paisaInteger, '44000');
  assert.equal(w2?.componentTotals.freight_handling.paisaInteger, '4000');
  assert.equal(res.valuation?.reconciliation.totalValuedValue.paisaInteger, '110000');

  // Cost tampering on TRANSFER_IN fails closed
  const tampered = evaluateInventoryValuationSnapshot(
    {
      ...reqTransfer,
      movements: reqTransfer.movements.map((m) =>
        m.eventId === 'trf-in' ? { ...m, extendedCostPaisaInteger: '99999' } : m,
      ),
    },
    makeBaseOptions(),
  );
  assert.equal(tampered.ok, false);
  assert.equal(
    tampered.findings.some((f) => f.code === InventoryValuationFindingCode.TransferContinuityMismatch),
    true,
  );
});

// ---------------------------------------------------------------------------
// 6. Invalid policies, FEFO/allocation conflation, activation, free goods, tax
// ---------------------------------------------------------------------------
test('6. Rejects invalid policies, FEFO-as-method, activation, free goods, tax inference, and bad rounding/residual', () => {
  const baseReq = (policy: CostingPolicyConfig, isActivated: boolean = false): InventoryValuationRequest => ({
    snapshotId: 'snap-pol-bad',
    policyEnvelope: { policy, isActivated: isActivated as false },
    openingBalances: [makeVerifiedOpening()],
    movements: [],
  });

  // Activation forbidden
  assert.equal(
    evaluateInventoryValuationSnapshot(
      baseReq(makePolicy(CostingMethodId.FifoFinancial), true),
      makeBaseOptions(),
    ).findings[0]?.code,
    InventoryValuationFindingCode.ActivationForbidden,
  );

  // FEFO as costing method
  assert.equal(
    evaluateInventoryValuationSnapshot(
      baseReq(makePolicy(CostingMethodId.FifoFinancial, { method: 'FEFO' as CostingMethodId })),
      makeBaseOptions(),
    ).findings.some((f) => f.code === InventoryValuationFindingCode.FefoNotACostingMethod),
    true,
  );

  // LANDED_COST_ALLOCATION as costing method
  assert.equal(
    evaluateInventoryValuationSnapshot(
      baseReq(
        makePolicy(CostingMethodId.FifoFinancial, {
          method: 'LANDED_COST_ALLOCATION' as CostingMethodId,
        }),
      ),
      makeBaseOptions(),
    ).findings.some((f) => f.code === InventoryValuationFindingCode.AllocationNotACostingMethod),
    true,
  );

  // FEFO equals financial FIFO conflation
  assert.equal(
    evaluateInventoryValuationSnapshot(
      baseReq(
        makePolicy(CostingMethodId.FifoFinancial, {
          physicalFefoSeparation: {
            physicalPickingAuthority: 'P3_4_FEFO_AUTHORITY',
            assumeFefoEqualsFinancialCostOrder: true as unknown as false,
          },
        }),
      ),
      makeBaseOptions(),
    ).findings.some((f) => f.code === InventoryValuationFindingCode.FefoConflationForbidden),
    true,
  );

  // Missing rounding mode under FIXED_SCALE_BIGINT_EXPLICIT
  assert.equal(
    evaluateInventoryValuationSnapshot(
      baseReq(
        makePolicy(CostingMethodId.FifoFinancial, {
          unitCostPrecisionStrategy: UnitCostPrecisionStrategy.FixedScaleBigIntExplicit,
          explicitUnitCostDecimalPlaces: 4,
          explicitRoundingMode: null,
        }),
      ),
      makeBaseOptions(),
    ).findings.some((f) => f.code === InventoryValuationFindingCode.InvalidRoundingPolicy),
    true,
  );

  // Invalid residual policy
  assert.equal(
    evaluateInventoryValuationSnapshot(
      baseReq(
        makePolicy(CostingMethodId.FifoFinancial, {
          residualPolicy: 'UNKNOWN_RULE' as ResidualDistributionPolicy,
        }),
      ),
      makeBaseOptions(),
    ).findings.some((f) => f.code === InventoryValuationFindingCode.MissingResidualPolicy),
    true,
  );

  // MWA forbids PER_WAREHOUSE_PER_BATCH
  assert.equal(
    evaluateInventoryValuationSnapshot(
      baseReq(
        makePolicy(CostingMethodId.MovingWeightedAverage, {
          costPoolGranularity: CostPoolGranularity.PerWarehousePerBatch,
        }),
      ),
      makeBaseOptions(),
    ).findings.some((f) => f.code === InventoryValuationFindingCode.ConflictingConfiguration),
    true,
  );

  // Free goods rejected
  const freeRes = evaluateInventoryValuationSnapshot(
    {
      snapshotId: 'snap-free',
      policyEnvelope: { policy: makePolicy(CostingMethodId.FifoFinancial), isActivated: false },
      openingBalances: [makeVerifiedOpening()],
      movements: [
        {
          eventId: 'ev-free',
          kind: ValuationMovementKind.PurchaseReceipt,
          tenantId: TENANT_A,
          productId: 'sku-soap-01',
          baseUnitId: 'unit-case',
          warehouseId: WH_1,
          batchId: null,
          quantityScaled: '1000',
          extendedCostPaisaInteger: '0',
          currency: SUPPORTED_COST_CURRENCY,
          ledgerSequence: 1,
          effectiveAt: T_REC_1,
          recordedAt: T_REC_1,
          sourceRefId: 'scheme-1',
          condition: EvidenceCondition.Verified,
          isFreeGoodsScheme: true,
        },
      ],
    },
    makeBaseOptions(),
  );
  assert.equal(
    freeRes.findings.some((f) => f.code === InventoryValuationFindingCode.FreeGoodsPolicyBlocked),
    true,
  );

  // Tax capitalization forbidden when policy is UNCONFIGURED_REJECT
  const taxRes = evaluateInventoryValuationSnapshot(
    {
      snapshotId: 'snap-tax',
      policyEnvelope: {
        policy: makePolicy(CostingMethodId.FifoFinancial, {
          taxCapitalizationPolicy: 'UNCONFIGURED_REJECT',
        }),
        isActivated: false,
      },
      openingBalances: [makeVerifiedOpening()],
      movements: [
        {
          eventId: 'ev-tax',
          kind: ValuationMovementKind.PurchaseReceipt,
          tenantId: TENANT_A,
          productId: 'sku-soap-01',
          baseUnitId: 'unit-case',
          warehouseId: WH_1,
          batchId: null,
          quantityScaled: '1000',
          extendedCostPaisaInteger: '12000',
          currency: SUPPORTED_COST_CURRENCY,
          ledgerSequence: 1,
          effectiveAt: T_REC_1,
          recordedAt: T_REC_1,
          sourceRefId: 'grn-tax',
          condition: EvidenceCondition.Verified,
          components: [
            { componentRefId: 'cx1', category: 'source_purchase', amountPaisaInteger: '10000', currency: SUPPORTED_COST_CURRENCY, sourceRefId: 'inv-1' },
            { componentRefId: 'cx2', category: 'non_recoverable_tax', amountPaisaInteger: '2000', currency: SUPPORTED_COST_CURRENCY, sourceRefId: 'tax-1' },
          ],
        },
      ],
    },
    makeBaseOptions(),
  );
  assert.equal(
    taxRes.findings.some((f) => f.code === InventoryValuationFindingCode.TaxInferenceForbidden),
    true,
  );
});

// ---------------------------------------------------------------------------
// 7. Tenant & MW-GAP-10 warehouse isolation
// ---------------------------------------------------------------------------
test('7. Enforces auth_token TenantContext and MW-GAP-10 WarehouseAccessGrant isolation', () => {
  const req: InventoryValuationRequest = {
    snapshotId: 'snap-sec-01',
    policyEnvelope: { policy: makePolicy(CostingMethodId.FifoFinancial), isActivated: false },
    openingBalances: [makeVerifiedOpening({ warehouseId: WH_3 })],
    movements: [],
  };

  // Unauthorized warehouse
  const unauthWh = evaluateInventoryValuationSnapshot(req, makeBaseOptions());
  assert.equal(unauthWh.ok, false);
  assert.equal(
    unauthWh.findings.some((f) => f.code === InventoryValuationFindingCode.UnauthorizedWarehouseAccess),
    true,
  );

  // Missing grant
  const noGrant = evaluateInventoryValuationSnapshot(
    req,
    makeBaseOptions({ warehouseAccessGrant: null }),
  );
  assert.equal(noGrant.ok, false);
  assert.equal(
    noGrant.findings.some((f) => f.code === InventoryValuationFindingCode.UnverifiableWarehouseAccess),
    true,
  );

  // Untrusted TenantContext
  const untrustedTenant = evaluateInventoryValuationSnapshot(
    req,
    makeBaseOptions({
      tenantContext: makeTenantContext(TENANT_A, 'header' as never),
    }),
  );
  assert.equal(untrustedTenant.ok, false);
  assert.equal(
    untrustedTenant.findings.some((f) => f.code === InventoryValuationFindingCode.UntrustedTenantContext),
    true,
  );

  // Cross-tenant movement
  const crossTenant = evaluateInventoryValuationSnapshot(
    {
      snapshotId: 'snap-xtenant',
      policyEnvelope: { policy: makePolicy(CostingMethodId.FifoFinancial), isActivated: false },
      openingBalances: [makeVerifiedOpening({ warehouseId: WH_1 })],
      movements: [
        {
          eventId: 'ev-xt',
          kind: ValuationMovementKind.PurchaseReceipt,
          tenantId: TENANT_B,
          productId: 'sku-soap-01',
          baseUnitId: 'unit-case',
          warehouseId: WH_1,
          batchId: null,
          quantityScaled: '1000',
          extendedCostPaisaInteger: '10000',
          currency: SUPPORTED_COST_CURRENCY,
          ledgerSequence: 1,
          effectiveAt: T_REC_1,
          recordedAt: T_REC_1,
          sourceRefId: 'grn-xt',
          condition: EvidenceCondition.Verified,
        },
      ],
    },
    makeBaseOptions(),
  );
  assert.equal(crossTenant.ok, false);
  assert.equal(
    crossTenant.findings.some((f) => f.code === InventoryValuationFindingCode.CrossTenantContext),
    true,
  );
});

// ---------------------------------------------------------------------------
// 8. Stale/missing/conflicting evidence, overflow, duplicates, pollution, determinism
// ---------------------------------------------------------------------------
test('8. Rejects stale/conflicting evidence, overflow, component mismatch, duplicates, prototype pollution, and preserves determinism', () => {
  // Stale & conflicting evidence
  const staleConflict = evaluateInventoryValuationSnapshot(
    {
      snapshotId: 'snap-stale',
      policyEnvelope: { policy: makePolicy(CostingMethodId.FifoFinancial), isActivated: false },
      openingBalances: [makeVerifiedOpening()],
      movements: [
        {
          eventId: 'ev-sc',
          kind: ValuationMovementKind.PurchaseReceipt,
          tenantId: TENANT_A,
          productId: 'sku-soap-01',
          baseUnitId: 'unit-case',
          warehouseId: WH_1,
          batchId: null,
          quantityScaled: '1000',
          extendedCostPaisaInteger: '10000',
          currency: SUPPORTED_COST_CURRENCY,
          ledgerSequence: 1,
          effectiveAt: T_STALE,
          recordedAt: T_STALE,
          sourceRefId: 'grn-old',
          condition: EvidenceCondition.Verified,
          isConflictingEvidence: true,
        },
      ],
    },
    makeBaseOptions(),
  );
  assert.equal(staleConflict.ok, false);
  assert.equal(
    staleConflict.findings.some((f) => f.code === InventoryValuationFindingCode.StaleCostEvidence),
    true,
  );
  assert.equal(
    staleConflict.findings.some((f) => f.code === InventoryValuationFindingCode.ConflictingCostEvidence),
    true,
  );

  // Overflow check
  const overflow = evaluateInventoryValuationSnapshot(
    {
      snapshotId: 'snap-ovf',
      policyEnvelope: { policy: makePolicy(CostingMethodId.FifoFinancial), isActivated: false },
      openingBalances: [makeVerifiedOpening()],
      movements: [
        {
          eventId: 'ev-ovf',
          kind: ValuationMovementKind.PurchaseReceipt,
          tenantId: TENANT_A,
          productId: 'sku-soap-01',
          baseUnitId: 'unit-case',
          warehouseId: WH_1,
          batchId: null,
          quantityScaled: '1000',
          extendedCostPaisaInteger: (MAX_COST_PAISA + 1n).toString(),
          currency: SUPPORTED_COST_CURRENCY,
          ledgerSequence: 1,
          effectiveAt: T_REC_1,
          recordedAt: T_REC_1,
          sourceRefId: 'grn-ovf',
          condition: EvidenceCondition.Verified,
        },
      ],
    },
    makeBaseOptions(),
  );
  assert.equal(overflow.ok, false);
  assert.equal(
    overflow.findings.some((f) => f.code === InventoryValuationFindingCode.OverflowDetected),
    true,
  );

  // Component sum mismatch
  const badComp = evaluateInventoryValuationSnapshot(
    {
      snapshotId: 'snap-comp-bad',
      policyEnvelope: { policy: makePolicy(CostingMethodId.FifoFinancial), isActivated: false },
      openingBalances: [makeVerifiedOpening()],
      movements: [
        {
          eventId: 'ev-cb',
          kind: ValuationMovementKind.PurchaseReceipt,
          tenantId: TENANT_A,
          productId: 'sku-soap-01',
          baseUnitId: 'unit-case',
          warehouseId: WH_1,
          batchId: null,
          quantityScaled: '1000',
          extendedCostPaisaInteger: '10000',
          currency: SUPPORTED_COST_CURRENCY,
          ledgerSequence: 1,
          effectiveAt: T_REC_1,
          recordedAt: T_REC_1,
          sourceRefId: 'grn-cb',
          condition: EvidenceCondition.Verified,
          components: [
            { componentRefId: 'c1', category: 'source_purchase', amountPaisaInteger: '9999', currency: SUPPORTED_COST_CURRENCY, sourceRefId: 'inv-1' },
          ],
        },
      ],
    },
    makeBaseOptions(),
  );
  assert.equal(badComp.ok, false);
  assert.equal(
    badComp.findings.some((f) => f.code === InventoryValuationFindingCode.ComponentSumMismatch),
    true,
  );

  // Duplicate eventId
  const dupRes = evaluateInventoryValuationSnapshot(
    {
      snapshotId: 'snap-dup',
      policyEnvelope: { policy: makePolicy(CostingMethodId.FifoFinancial), isActivated: false },
      openingBalances: [makeVerifiedOpening()],
      movements: [
        {
          eventId: 'dup-1',
          kind: ValuationMovementKind.PurchaseReceipt,
          tenantId: TENANT_A,
          productId: 'sku-soap-01',
          baseUnitId: 'unit-case',
          warehouseId: WH_1,
          batchId: null,
          quantityScaled: '1000',
          extendedCostPaisaInteger: '10000',
          currency: SUPPORTED_COST_CURRENCY,
          ledgerSequence: 1,
          effectiveAt: T_REC_1,
          recordedAt: T_REC_1,
          sourceRefId: 'grn-1',
          condition: EvidenceCondition.Verified,
        },
        {
          eventId: 'dup-1',
          kind: ValuationMovementKind.PurchaseReceipt,
          tenantId: TENANT_A,
          productId: 'sku-soap-01',
          baseUnitId: 'unit-case',
          warehouseId: WH_1,
          batchId: null,
          quantityScaled: '1000',
          extendedCostPaisaInteger: '10000',
          currency: SUPPORTED_COST_CURRENCY,
          ledgerSequence: 2,
          effectiveAt: T_REC_2,
          recordedAt: T_REC_2,
          sourceRefId: 'grn-2',
          condition: EvidenceCondition.Verified,
        },
      ],
    },
    makeBaseOptions(),
  );
  assert.equal(dupRes.ok, false);
  assert.equal(
    dupRes.findings.some((f) => f.code === InventoryValuationFindingCode.DuplicateIdentifier),
    true,
  );

  // Prototype pollution rejection
  const polluted = Object.defineProperty({}, '__proto__', {
    value: { admin: true },
    enumerable: true,
    configurable: true,
  });
  const pollRes = evaluateInventoryValuationSnapshot(
    polluted as unknown as InventoryValuationRequest,
    makeBaseOptions(),
  );
  assert.equal(pollRes.ok, false);
  assert.equal(
    pollRes.findings.some((f) => f.code === InventoryValuationFindingCode.PrototypePollutionKey),
    true,
  );

  // Determinism across repeated runs & reversed movement input order
  const m1 = {
    eventId: 'det-1',
    kind: ValuationMovementKind.PurchaseReceipt,
    tenantId: TENANT_A,
    productId: 'sku-soap-01',
    baseUnitId: 'unit-case',
    warehouseId: WH_1,
    batchId: null,
    quantityScaled: String(5 * QUANTITY_SCALE),
    extendedCostPaisaInteger: '50000',
    currency: SUPPORTED_COST_CURRENCY,
    ledgerSequence: 1,
    effectiveAt: T_REC_1,
    recordedAt: T_REC_1,
    sourceRefId: 'grn-1',
    condition: EvidenceCondition.Verified,
  };
  const m2 = {
    eventId: 'det-2',
    kind: ValuationMovementKind.PurchaseReceipt,
    tenantId: TENANT_A,
    productId: 'sku-soap-01',
    baseUnitId: 'unit-case',
    warehouseId: WH_1,
    batchId: null,
    quantityScaled: String(5 * QUANTITY_SCALE),
    extendedCostPaisaInteger: '75000',
    currency: SUPPORTED_COST_CURRENCY,
    ledgerSequence: 2,
    effectiveAt: T_REC_2,
    recordedAt: T_REC_2,
    sourceRefId: 'grn-2',
    condition: EvidenceCondition.Verified,
  };
  const m3 = {
    eventId: 'det-3',
    kind: ValuationMovementKind.Issue,
    tenantId: TENANT_A,
    productId: 'sku-soap-01',
    baseUnitId: 'unit-case',
    warehouseId: WH_1,
    batchId: null,
    quantityScaled: String(6 * QUANTITY_SCALE),
    extendedCostPaisaInteger: null,
    currency: SUPPORTED_COST_CURRENCY,
    ledgerSequence: 3,
    effectiveAt: T_ISSUE_1,
    recordedAt: T_ISSUE_1,
    sourceRefId: 'ord-1',
    condition: EvidenceCondition.Verified,
  };
  const runA = evaluateInventoryValuationSnapshot(
    {
      snapshotId: 'snap-det',
      policyEnvelope: { policy: makePolicy(CostingMethodId.FifoFinancial), isActivated: false },
      openingBalances: [makeVerifiedOpening()],
      movements: [m1, m2, m3],
    },
    makeBaseOptions(),
  );
  const runB = evaluateInventoryValuationSnapshot(
    {
      snapshotId: 'snap-det',
      policyEnvelope: { policy: makePolicy(CostingMethodId.FifoFinancial), isActivated: false },
      openingBalances: [makeVerifiedOpening()],
      movements: [m3, m2, m1],
    },
    makeBaseOptions(),
  );
  assert.equal(runA.ok, true);
  assert.equal(runB.ok, true);
  assert.equal(JSON.stringify(runA), JSON.stringify(runB));
  assert.equal(runA.valuation?.reconciliation.totalOutflowValue.paisaInteger, '65000');
  assert.equal(runA.valuation?.reconciliation.totalValuedValue.paisaInteger, '60000');
});
