import test from 'node:test';
import assert from 'node:assert/strict';

import { AiAuthorityLevel } from '../src/shared/constants.ts';
import {
  COGS_GROSS_MARGIN_NON_CLAIMS,
  COGS_GROSS_MARGIN_SCHEMA_VERSION,
  CogsMarginFindingCode,
  LineCogsStatus,
  LineRevenueStatus,
  MarginAvailabilityStatus,
  evaluateCogsAndGrossMargin,
  serializeCogsGrossMarginForJson,
  type CogsGrossMarginOptions,
  type CogsGrossMarginRequest,
  type CogsMarginPolicyEnvelope,
} from '../src/shared/cogsGrossMarginEngine.ts';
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
const T_SALE = '2026-12-20T10:30:00.000Z';
const T_RET = '2026-12-20T11:00:00.000Z';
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
  overrides: Partial<CogsGrossMarginOptions> = {},
): CogsGrossMarginOptions {
  return {
    tenantContext: makeTenantContext(TENANT_A),
    warehouseAccessGrant: makeWarehouseGrant([WH_1, WH_2]),
    referenceTime: REF_TIME,
    maxAgeMs: MAX_AGE_MS,
    ...overrides,
  };
}

function makePolicyEnvelope(
  method: CostingMethodId = CostingMethodId.FifoFinancial,
  overrides: Partial<CogsMarginPolicyEnvelope> = {},
): CogsMarginPolicyEnvelope {
  return {
    policyId: 'pol-p399-test',
    policyVersion: '1.0.0',
    currency: SUPPORTED_COST_CURRENCY,
    baseUnitId: 'unit-case',
    method,
    methodContractVersion: METHOD_CONTRACT_VERSIONS[method],
    costPoolGranularity:
      method === CostingMethodId.SpecificIdentificationBatch
        ? CostPoolGranularity.PerWarehousePerBatch
        : CostPoolGranularity.PerWarehouse,
    roundingMode: RoundingMode.HalfUp,
    freeGoodsPolicy: 'UNCONFIGURED_REJECT',
    taxTreatmentPolicy: 'EXCLUDE_EXPLICIT_TAX_FROM_REVENUE',
    discountPolicy: 'REQUIRE_EXPLICIT_LINE_ALLOCATION',
    returnPolicy: 'REQUIRE_ORIGINAL_INVOICE_LINE_LINK',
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
          policyId: 'pol-p399-test',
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
        },
      },
      openingBalances: [
        {
          openingId: 'op-1',
          tenantId: TENANT_A,
          productId: 'sku-tea-01',
          baseUnitId: 'unit-case',
          warehouseId: WH_1,
          batchId:
            method === CostingMethodId.SpecificIdentificationBatch ? 'BATCH-01' : null,
          status: 'CONFIRMED_ZERO',
          quantityScaled: '0',
          extendedCostPaisaInteger: '0',
          currency: SUPPORTED_COST_CURRENCY,
          ledgerSequence: 0,
          effectiveAt: T_OPEN,
          recordedAt: T_OPEN,
          sourceRefId: 'src-op',
          condition: EvidenceCondition.Verified,
        },
      ],
      movements: [
        {
          eventId: 'ev-r1',
          kind: ValuationMovementKind.PurchaseReceipt,
          tenantId: TENANT_A,
          productId: 'sku-tea-01',
          baseUnitId: 'unit-case',
          warehouseId: WH_1,
          batchId:
            method === CostingMethodId.SpecificIdentificationBatch ? 'BATCH-01' : null,
          quantityScaled: '10000',
          extendedCostPaisaInteger: '150000',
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
          productId: 'sku-tea-01',
          baseUnitId: 'unit-case',
          warehouseId: WH_1,
          batchId:
            method === CostingMethodId.SpecificIdentificationBatch ? 'BATCH-01' : null,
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
// 1. Valid complete COGS & gross margin across ALL THREE P3.9.8 methods
// ---------------------------------------------------------------------------
test('1. Complete COGS & gross margin calculation across FIFO, MWA, and Specific Batch + non-claims', () => {
  for (const method of [
    CostingMethodId.FifoFinancial,
    CostingMethodId.MovingWeightedAverage,
    CostingMethodId.SpecificIdentificationBatch,
  ]) {
    const valOut = buildValuationOutput(method);
    const isBatch = method === CostingMethodId.SpecificIdentificationBatch;
    const batchId = isBatch ? 'BATCH-01' : null;
    const poolKey = valOut.poolValuations[0].poolKey;

    const req: CogsGrossMarginRequest = {
      runId: `run-${method}`,
      policyEnvelope: makePolicyEnvelope(method),
      valuationOutput: valOut,
      invoiceLines: [
        {
          invoiceLineId: 'invl-1',
          invoiceId: 'inv-100',
          orderRefId: 'ord-100',
          tenantId: TENANT_A,
          productId: 'sku-tea-01',
          baseUnitId: 'unit-case',
          warehouseId: WH_1,
          batchId,
          soldQuantityScaled: '4000', // 4 cases
          grossLineRevenuePaisaInteger: '105000', // 1050.00
          currency: SUPPORTED_COST_CURRENCY,
          effectiveAt: T_SALE,
          recordedAt: T_SALE,
          sourceRefId: 'sales-doc-100',
          condition: EvidenceCondition.Verified,
          taxAmountPaisaInteger: '18000',
          taxTreatmentStatus: 'EXCLUDED_SALES_TAX',
          adjustments: [
            {
              adjustmentId: 'adj-disc-1',
              kind: 'TRADE_DISCOUNT',
              amountPaisaInteger: '-5000', // -50.00 -> net revenue 1000.00
              currency: SUPPORTED_COST_CURRENCY,
              sourceRefId: 'disc-doc-1',
              condition: EvidenceCondition.Verified,
              isAuthorizedByPolicy: true,
            },
          ],
        },
      ],
      cogsAttributions: [
        {
          attributionId: 'attr-1',
          invoiceLineId: 'invl-1',
          valuationSnapshotId: valOut.snapshotId,
          valuationSchemaVersion: INVENTORY_VALUATION_SCHEMA_VERSION,
          method,
          methodContractVersion: METHOD_CONTRACT_VERSIONS[method],
          policyId: 'pol-p399-test',
          policyVersion: '1.0.0',
          poolKey,
          tenantId: TENANT_A,
          productId: 'sku-tea-01',
          baseUnitId: 'unit-case',
          warehouseId: WH_1,
          batchId,
          costedQuantityScaled: '4000',
          cogsAmountPaisaInteger: '60000', // 600.00 -> GP 400.00, GM 4000 bps (40.00%)
          currency: SUPPORTED_COST_CURRENCY,
          effectiveAt: T_SALE,
          recordedAt: T_SALE,
          sourceRefId: 'val-link-1',
          condition: EvidenceCondition.Verified,
          componentBreakdown: {
            source_purchase: '55000',
            freight_handling: '5000',
          },
        },
      ],
    };

    const res = evaluateCogsAndGrossMargin(req, makeOptions());
    assert.equal(res.ok, true);
    assert.ok(res.report);
    assert.equal(res.report.schemaVersion, COGS_GROSS_MARGIN_SCHEMA_VERSION);
    assert.equal(Object.isFrozen(res.report), true);
    assert.equal(res.report.reconciliation.valuationSnapshotVerified, true);
    assert.equal(res.report.reconciliation.aggregateMarginStatus, MarginAvailabilityStatus.Available);
    assert.equal(res.report.reconciliation.aggregateNetRevenue?.paisaInteger, '100000');
    assert.equal(res.report.reconciliation.aggregateNetCogs?.paisaInteger, '60000');
    assert.equal(res.report.reconciliation.aggregateGrossProfit?.paisaInteger, '40000');
    assert.equal(res.report.reconciliation.aggregateGrossMarginBasisPoints, '4000');
    assert.equal(res.report.reconciliation.cogsCoverageBasisPoints, '10000');
    assert.equal(res.report.reconciliation.revenueCoverageBasisPoints, '10000');

    // Batch rollup strictly respects method attribution!
    const br = res.report.batchRollups[0];
    if (isBatch) {
      assert.equal(br.attributionBasis, 'BATCH_SPECIFIC_COST_POOL');
      assert.equal(br.marginStatus, MarginAvailabilityStatus.Available);
      assert.equal(br.grossMarginBasisPoints, '4000');
    } else {
      assert.equal(br.attributionBasis, 'METHOD_POOLED_NOT_BATCH_SPECIFIC');
      assert.equal(br.marginStatus, MarginAvailabilityStatus.Unavailable);
      assert.equal(br.grossProfit, null);
      assert.equal(br.grossMarginBasisPoints, null);
    }

    assert.deepEqual(res.nonClaims, COGS_GROSS_MARGIN_NON_CLAIMS);
    assert.equal(res.nonClaims.aiAuthorityLevel, AiAuthorityLevel.AdvisoryOnly);
    assert.equal(res.nonClaims.isZeroAssignedToMissingRevenueOrCost, false);
    assert.equal(typeof JSON.stringify(serializeCogsGrossMarginForJson(res)), 'string');
  }
});

// ---------------------------------------------------------------------------
// 2. Partial COGS, unvalued inventory pool & explicitly unavailable margin
// ---------------------------------------------------------------------------
test('2. Partial COGS & unvalued inventory keep gross profit/margin explicitly unavailable (never zero-costed)', () => {
  const partialVal = buildValuationOutput(CostingMethodId.FifoFinancial, '15000'); // 10k valued, 5k unvalued
  const res = evaluateCogsAndGrossMargin(
    {
      runId: 'run-partial',
      policyEnvelope: makePolicyEnvelope(CostingMethodId.FifoFinancial),
      valuationOutput: partialVal,
      invoiceLines: [
        {
          invoiceLineId: 'invl-p1',
          invoiceId: 'inv-p1',
          orderRefId: 'ord-p1',
          tenantId: TENANT_A,
          productId: 'sku-tea-01',
          baseUnitId: 'unit-case',
          warehouseId: WH_1,
          batchId: null,
          soldQuantityScaled: '5000',
          grossLineRevenuePaisaInteger: '100000',
          currency: SUPPORTED_COST_CURRENCY,
          effectiveAt: T_SALE,
          recordedAt: T_SALE,
          sourceRefId: 'sales-p1',
          condition: EvidenceCondition.Verified,
        },
        {
          invoiceLineId: 'invl-p2',
          invoiceId: 'inv-p2',
          orderRefId: 'ord-p2',
          tenantId: TENANT_A,
          productId: 'sku-tea-01',
          baseUnitId: 'unit-case',
          warehouseId: WH_1,
          batchId: null,
          soldQuantityScaled: '2000',
          grossLineRevenuePaisaInteger: null, // missing revenue
          currency: SUPPORTED_COST_CURRENCY,
          effectiveAt: T_SALE,
          recordedAt: T_SALE,
          sourceRefId: 'sales-p2',
          condition: EvidenceCondition.Verified,
        },
      ],
      cogsAttributions: [
        {
          attributionId: 'attr-p1',
          invoiceLineId: 'invl-p1',
          valuationSnapshotId: partialVal.snapshotId,
          valuationSchemaVersion: INVENTORY_VALUATION_SCHEMA_VERSION,
          method: CostingMethodId.FifoFinancial,
          methodContractVersion: METHOD_CONTRACT_VERSIONS[CostingMethodId.FifoFinancial],
          policyId: 'pol-p399-test',
          policyVersion: '1.0.0',
          poolKey: partialVal.poolValuations[0].poolKey,
          tenantId: TENANT_A,
          productId: 'sku-tea-01',
          baseUnitId: 'unit-case',
          warehouseId: WH_1,
          batchId: null,
          costedQuantityScaled: '3000', // 2000 unmatched!
          cogsAmountPaisaInteger: '45000',
          currency: SUPPORTED_COST_CURRENCY,
          effectiveAt: T_SALE,
          recordedAt: T_SALE,
          sourceRefId: 'val-p1',
          condition: EvidenceCondition.Verified,
        },
      ],
    },
    makeOptions(),
  );

  assert.equal(res.ok, false);
  assert.ok(res.report);
  const l1 = res.report.lineEvaluations.find((l) => l.invoiceLineId === 'invl-p1')!;
  const l2 = res.report.lineEvaluations.find((l) => l.invoiceLineId === 'invl-p2')!;
  assert.equal(l1.cogsStatus, LineCogsStatus.Partial);
  assert.equal(l1.unmatchedSoldQuantity.scaledInteger, '2000');
  assert.equal(l1.marginStatus, MarginAvailabilityStatus.Unavailable);
  assert.equal(l1.grossProfit, null);
  assert.equal(l1.grossMarginBasisPoints, null);
  assert.equal(l2.revenueStatus, LineRevenueStatus.Unavailable);
  assert.equal(l2.cogsStatus, LineCogsStatus.Unavailable);
  assert.equal(res.report.reconciliation.aggregateMarginStatus, MarginAvailabilityStatus.Unavailable);
  assert.equal(res.report.reconciliation.aggregateGrossProfit, null);
  assert.equal(res.report.reconciliation.missingValuesTreatedAsZero, false);
  assert.equal(res.report.reconciliation.allQuantityAccountingReconciles, true);
  assert.equal(res.report.reconciliation.totalUnmatchedSoldQuantity.scaledInteger, '4000');
});

// ---------------------------------------------------------------------------
// 3. Returns, discounts, schemes, free goods & tax ambiguity
// ---------------------------------------------------------------------------
test('3. Handles verified returns accurately and blocks ambiguous tax, free goods, unauthorized discounts & double-counting', () => {
  const baseLine = {
    invoiceLineId: 'invl-r1',
    invoiceId: 'inv-r1',
    orderRefId: 'ord-r1',
    tenantId: TENANT_A,
    productId: 'sku-tea-01',
    baseUnitId: 'unit-case',
    warehouseId: WH_1,
    batchId: null,
    soldQuantityScaled: '10000',
    grossLineRevenuePaisaInteger: '200000', // 2000.00
    currency: SUPPORTED_COST_CURRENCY,
    effectiveAt: T_SALE,
    recordedAt: T_SALE,
    sourceRefId: 'sales-r1',
    condition: EvidenceCondition.Verified,
  };
  const baseAttr = {
    attributionId: 'attr-r1',
    invoiceLineId: 'invl-r1',
    valuationSnapshotId: 'val-1',
    valuationSchemaVersion: INVENTORY_VALUATION_SCHEMA_VERSION,
    method: CostingMethodId.FifoFinancial,
    methodContractVersion: METHOD_CONTRACT_VERSIONS[CostingMethodId.FifoFinancial],
    policyId: 'pol-p399-test',
    policyVersion: '1.0.0',
    poolKey: 'sku-tea-01|wh-karachi-01',
    tenantId: TENANT_A,
    productId: 'sku-tea-01',
    baseUnitId: 'unit-case',
    warehouseId: WH_1,
    batchId: null,
    costedQuantityScaled: '10000',
    cogsAmountPaisaInteger: '120000', // 1200.00
    currency: SUPPORTED_COST_CURRENCY,
    effectiveAt: T_SALE,
    recordedAt: T_SALE,
    sourceRefId: 'val-r1',
    condition: EvidenceCondition.Verified,
  };

  // Valid partial return: 2000 returned (rev -40000, cogs -24000) -> netRev 160000, netCogs 96000, GP 64000, GM 4000 bps
  const validRet = evaluateCogsAndGrossMargin(
    {
      runId: 'run-ret-ok',
      policyEnvelope: makePolicyEnvelope(),
      invoiceLines: [baseLine],
      cogsAttributions: [baseAttr],
      returnLines: [
        {
          returnLineId: 'ret-1',
          originalInvoiceLineId: 'invl-r1',
          tenantId: TENANT_A,
          productId: 'sku-tea-01',
          baseUnitId: 'unit-case',
          warehouseId: WH_1,
          batchId: null,
          returnedQuantityScaled: '2000',
          revenueReversalPaisaInteger: '40000',
          cogsReversalPaisaInteger: '24000',
          currency: SUPPORTED_COST_CURRENCY,
          effectiveAt: T_RET,
          recordedAt: T_RET,
          sourceRefId: 'cn-1',
          condition: EvidenceCondition.Verified,
        },
      ],
    },
    makeOptions(),
  );
  assert.equal(validRet.ok, true);
  assert.equal(validRet.report?.reconciliation.aggregateNetRevenue?.paisaInteger, '160000');
  assert.equal(validRet.report?.reconciliation.aggregateNetCogs?.paisaInteger, '96000');
  assert.equal(validRet.report?.reconciliation.aggregateGrossProfit?.paisaInteger, '64000');
  assert.equal(validRet.report?.reconciliation.aggregateGrossMarginBasisPoints, '4000');

  // Return exceeding sold quantity fails closed
  const overRet = evaluateCogsAndGrossMargin(
    {
      runId: 'run-ret-over',
      policyEnvelope: makePolicyEnvelope(),
      invoiceLines: [baseLine],
      cogsAttributions: [baseAttr],
      returnLines: [
        {
          returnLineId: 'ret-over',
          originalInvoiceLineId: 'invl-r1',
          tenantId: TENANT_A,
          productId: 'sku-tea-01',
          baseUnitId: 'unit-case',
          warehouseId: WH_1,
          batchId: null,
          returnedQuantityScaled: '12000',
          revenueReversalPaisaInteger: '240000',
          cogsReversalPaisaInteger: '144000',
          currency: SUPPORTED_COST_CURRENCY,
          effectiveAt: T_RET,
          recordedAt: T_RET,
          sourceRefId: 'cn-over',
          condition: EvidenceCondition.Verified,
        },
      ],
    },
    makeOptions(),
  );
  assert.equal(overRet.ok, false);
  assert.equal(
    overRet.findings.some((f) => f.code === CogsMarginFindingCode.ReturnQuantityExceeded),
    true,
  );

  // Ambiguous tax (INCLUDED_SALES_TAX) marks margin unavailable
  const taxAmb = evaluateCogsAndGrossMargin(
    {
      runId: 'run-tax-amb',
      policyEnvelope: makePolicyEnvelope(),
      invoiceLines: [{ ...baseLine, taxAmountPaisaInteger: '18000', taxTreatmentStatus: 'INCLUDED_SALES_TAX' }],
      cogsAttributions: [baseAttr],
    },
    makeOptions(),
  );
  assert.equal(taxAmb.ok, false);
  assert.equal(
    taxAmb.findings.some((f) => f.code === CogsMarginFindingCode.TaxTreatmentAmbiguous),
    true,
  );
  assert.equal(taxAmb.report?.reconciliation.aggregateMarginStatus, MarginAvailabilityStatus.Unavailable);

  // Free goods rejected
  const freeRes = evaluateCogsAndGrossMargin(
    {
      runId: 'run-free',
      policyEnvelope: makePolicyEnvelope(),
      invoiceLines: [{ ...baseLine, isFreeGoodsScheme: true }],
      cogsAttributions: [baseAttr],
    },
    makeOptions(),
  );
  assert.equal(freeRes.ok, false);
  assert.equal(
    freeRes.findings.some((f) => f.code === CogsMarginFindingCode.FreeGoodsPolicyBlocked),
    true,
  );

  // Duplicate adjustment rejected (double-counting prevention)
  const dupAdj = evaluateCogsAndGrossMargin(
    {
      runId: 'run-dup-adj',
      policyEnvelope: makePolicyEnvelope(),
      invoiceLines: [
        {
          ...baseLine,
          adjustments: [
            { adjustmentId: 'adj-same', kind: 'TRADE_DISCOUNT', amountPaisaInteger: '-1000', currency: SUPPORTED_COST_CURRENCY, sourceRefId: 's1', condition: EvidenceCondition.Verified, isAuthorizedByPolicy: true },
            { adjustmentId: 'adj-same', kind: 'TRADE_DISCOUNT', amountPaisaInteger: '-1000', currency: SUPPORTED_COST_CURRENCY, sourceRefId: 's2', condition: EvidenceCondition.Verified, isAuthorizedByPolicy: true },
          ],
        },
      ],
      cogsAttributions: [baseAttr],
    },
    makeOptions(),
  );
  assert.equal(dupAdj.ok, false);
  assert.equal(
    dupAdj.findings.some((f) => f.code === CogsMarginFindingCode.DuplicateAdjustment),
    true,
  );
});

// ---------------------------------------------------------------------------
// 4. Tenant spoofing, MW-GAP-10 warehouse isolation, stale/conflicting, overflow & determinism
// ---------------------------------------------------------------------------
test('4. Enforces tenant/warehouse isolation, rejects stale/conflicting/duplicate/overflow/polluted inputs & guarantees determinism', () => {
  const mkInv = (id: string, wh: WarehouseId = WH_1, tenant: TenantId = TENANT_A) => ({
    invoiceLineId: id,
    invoiceId: `inv-${id}`,
    orderRefId: `ord-${id}`,
    tenantId: tenant,
    productId: 'sku-tea-01',
    baseUnitId: 'unit-case',
    warehouseId: wh,
    batchId: null,
    soldQuantityScaled: '1000',
    grossLineRevenuePaisaInteger: '10000',
    currency: SUPPORTED_COST_CURRENCY,
    effectiveAt: T_SALE,
    recordedAt: T_SALE,
    sourceRefId: `src-${id}`,
    condition: EvidenceCondition.Verified,
  });
  const mkAttr = (id: string, invId: string, wh: WarehouseId = WH_1) => ({
    attributionId: id,
    invoiceLineId: invId,
    valuationSnapshotId: 'val-1',
    valuationSchemaVersion: INVENTORY_VALUATION_SCHEMA_VERSION,
    method: CostingMethodId.FifoFinancial,
    methodContractVersion: METHOD_CONTRACT_VERSIONS[CostingMethodId.FifoFinancial],
    policyId: 'pol-p399-test',
    policyVersion: '1.0.0',
    poolKey: `sku-tea-01|${wh}`,
    tenantId: TENANT_A,
    productId: 'sku-tea-01',
    baseUnitId: 'unit-case',
    warehouseId: wh,
    batchId: null,
    costedQuantityScaled: '1000',
    cogsAmountPaisaInteger: '6000',
    currency: SUPPORTED_COST_CURRENCY,
    effectiveAt: T_SALE,
    recordedAt: T_SALE,
    sourceRefId: `v-${id}`,
    condition: EvidenceCondition.Verified,
  });

  // Unauthorized warehouse
  const unauthWh = evaluateCogsAndGrossMargin(
    { runId: 'r-wh', policyEnvelope: makePolicyEnvelope(), invoiceLines: [mkInv('i1', WH_3)], cogsAttributions: [mkAttr('a1', 'i1', WH_3)] },
    makeOptions(),
  );
  assert.equal(unauthWh.ok, false);
  assert.equal(unauthWh.findings.some((f) => f.code === CogsMarginFindingCode.UnauthorizedWarehouseAccess), true);

  // Tenant spoofing (header_unverified & cross-tenant row)
  const spoof = evaluateCogsAndGrossMargin(
    { runId: 'r-sp', policyEnvelope: makePolicyEnvelope(), invoiceLines: [mkInv('i1')], cogsAttributions: [mkAttr('a1', 'i1')] },
    makeOptions({ tenantContext: makeTenantContext(TENANT_A, 'header_unverified') }),
  );
  assert.equal(spoof.findings.some((f) => f.code === CogsMarginFindingCode.UntrustedTenantContext), true);

  const crossT = evaluateCogsAndGrossMargin(
    { runId: 'r-xt', policyEnvelope: makePolicyEnvelope(), invoiceLines: [mkInv('i1', WH_1, TENANT_B)], cogsAttributions: [mkAttr('a1', 'i1')] },
    makeOptions(),
  );
  assert.equal(crossT.findings.some((f) => f.code === CogsMarginFindingCode.CrossTenantContext), true);

  // Policy activation forbidden
  const act = evaluateCogsAndGrossMargin(
    { runId: 'r-act', policyEnvelope: { ...makePolicyEnvelope(), isActivated: true as unknown as false }, invoiceLines: [mkInv('i1')], cogsAttributions: [mkAttr('a1', 'i1')] },
    makeOptions(),
  );
  assert.equal(act.findings.some((f) => f.code === CogsMarginFindingCode.ActivationForbidden), true);

  // Stale & conflicting evidence
  const stale = evaluateCogsAndGrossMargin(
    {
      runId: 'r-st',
      policyEnvelope: makePolicyEnvelope(),
      invoiceLines: [{ ...mkInv('i1'), effectiveAt: T_STALE, recordedAt: T_STALE, isConflictingEvidence: true }],
      cogsAttributions: [mkAttr('a1', 'i1')],
    },
    makeOptions(),
  );
  assert.equal(stale.ok, false);
  assert.equal(stale.findings.some((f) => f.code === CogsMarginFindingCode.StaleEvidence), true);
  assert.equal(stale.findings.some((f) => f.code === CogsMarginFindingCode.ConflictingEvidence), true);

  // Overflow
  const ovf = evaluateCogsAndGrossMargin(
    {
      runId: 'r-ovf',
      policyEnvelope: makePolicyEnvelope(),
      invoiceLines: [{ ...mkInv('i1'), grossLineRevenuePaisaInteger: (MAX_COST_PAISA + 1n).toString() }],
      cogsAttributions: [mkAttr('a1', 'i1')],
    },
    makeOptions(),
  );
  assert.equal(ovf.findings.some((f) => f.code === CogsMarginFindingCode.OverflowDetected), true);

  // Prototype pollution
  const polluted = Object.defineProperty({}, '__proto__', { value: { evil: true }, enumerable: true, configurable: true });
  const polRes = evaluateCogsAndGrossMargin(polluted as unknown as CogsGrossMarginRequest, makeOptions());
  assert.equal(polRes.findings.some((f) => f.code === CogsMarginFindingCode.PrototypePollutionKey), true);

  // Quantity mismatch (costed > sold)
  const qMismatch = evaluateCogsAndGrossMargin(
    {
      runId: 'r-qm',
      policyEnvelope: makePolicyEnvelope(),
      invoiceLines: [mkInv('i1')],
      cogsAttributions: [{ ...mkAttr('a1', 'i1'), costedQuantityScaled: '9000' }],
    },
    makeOptions(),
  );
  assert.equal(qMismatch.findings.some((f) => f.code === CogsMarginFindingCode.QuantityMismatch), true);

  // Determinism across repeated runs and reversed input order
  const runA = evaluateCogsAndGrossMargin(
    {
      runId: 'r-det',
      policyEnvelope: makePolicyEnvelope(),
      invoiceLines: [mkInv('i1', WH_1), mkInv('i2', WH_2)],
      cogsAttributions: [mkAttr('a1', 'i1', WH_1), mkAttr('a2', 'i2', WH_2)],
    },
    makeOptions(),
  );
  const runB = evaluateCogsAndGrossMargin(
    {
      runId: 'r-det',
      policyEnvelope: makePolicyEnvelope(),
      invoiceLines: [mkInv('i2', WH_2), mkInv('i1', WH_1)],
      cogsAttributions: [mkAttr('a2', 'i2', WH_2), mkAttr('a1', 'i1', WH_1)],
    },
    makeOptions(),
  );
  assert.equal(runA.ok, true);
  assert.equal(runB.ok, true);
  assert.equal(JSON.stringify(runA), JSON.stringify(runB));
  assert.equal(runA.report?.warehouseRollups.length, 2);
  assert.equal(runA.report?.productRollups.length, 1);
  assert.equal(runA.report?.reconciliation.aggregateGrossMarginBasisPoints, '4000');
});
