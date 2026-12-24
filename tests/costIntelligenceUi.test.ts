/**
 * P3.9.12 — Focused UI, Accessibility, Precision, Security & Live
 * `/api/cost-intelligence` Integration Tests for the Cost Intelligence
 * Management Dashboard & Reports.
 *
 * Uses `renderToStaticMarkup` (matching `tests/intelligenceUi.test.ts`) plus
 * ephemeral live HTTP calls against `createApiApp()` on `127.0.0.1`.
 */

import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createApiApp } from '../server/app.ts';
import { loadServerEnv } from '../server/config/env.ts';
import {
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
  ActorKind,
  ApiErrorCode,
  INVENTORY_PERMISSIONS,
  type AuthPrincipal,
  type TenantId,
  type WarehouseId,
} from '../src/shared/index.ts';
import {
  ValuationMovementKind,
  type InventoryValuationRequest,
} from '../src/shared/inventoryValuationEngine.ts';
import { ResidualDistributionPolicy } from '../src/shared/landedCostAllocation.ts';
import { RoundingMode } from '../src/shared/money.ts';
import { EvidenceCondition } from '../src/shared/planningContracts.ts';
import * as costClient from '../src/services/costIntelligenceClient.ts';
import {
  BLOCKED_COST_MUTATIONS,
  COST_INTELLIGENCE_ENDPOINTS,
  CostIntelligenceApiError,
  classifyCostErrorStatus,
  costStateFromError,
  createLoadingCostState,
  evaluateValuationApi,
  getCostIntelligenceStatus,
  getLiveCogsMargin,
  getLiveReturnsDamage,
  getLiveValuation,
  type CostEvaluationEnvelope,
  type CostResourceState,
  type CostStatusPayload,
} from '../src/services/costIntelligenceClient.ts';
import {
  COST_I18N,
  EMPTY_COST_FILTERS,
  classifyMarginTrust,
  classifyReconciliationTrust,
  classifyValuationTrust,
  extractCostFindings,
  extractCostProvenance,
  formatBasisPointsExact,
  formatExactPaisa,
  formatExactQty,
  formatRationalUnitCost,
  isExplicitZeroValue,
  matchesCostRowFilters,
  parseCallerJsonEnvelope,
  resolveCostUiCapabilities,
  type CostPrincipalSummary,
} from '../src/components/cost-intelligence/costIntelligenceModel.ts';
import { CostIntelligenceView } from '../src/components/cost-intelligence/CostIntelligenceView.tsx';

const TENANT_A = 'tenant-costui-alpha' as TenantId;
const TENANT_B = 'tenant-costui-beta' as TenantId;
const WH_1 = 'wh-costui-01' as WarehouseId;
const WH_2 = 'wh-costui-02' as WarehouseId;

const REF_TIME = '2026-12-20T12:00:00.000Z';
const T_OPEN = '2026-12-20T09:00:00.000Z';
const T_REC = '2026-12-20T09:30:00.000Z';
const MAX_AGE_MS = 14_400_000;

const HUMAN_READ: AuthPrincipal = {
  actorId: 'user-costui-reader',
  actorKind: ActorKind.HumanUser,
  tenantId: TENANT_A,
  roleIds: ['cost_viewer'],
  permissions: [INVENTORY_PERMISSIONS.READ],
};

const HUMAN_UI_READ: CostPrincipalSummary = {
  actorId: 'user-costui-reader',
  actorKind: ActorKind.HumanUser,
  roleLabel: 'cost_viewer',
  permissions: [INVENTORY_PERMISSIONS.READ],
};

async function withServer(
  options: {
    readonly principal?: AuthPrincipal | null;
    readonly warehouses?: readonly WarehouseId[] | null;
  },
  fn: (baseUrl: string) => Promise<void>,
): Promise<void> {
  const env = loadServerEnv();
  const app = createApiApp(env, {
    resolvePrincipal: async () => (options.principal === undefined ? HUMAN_READ : options.principal),
    resolveWarehouseAccess:
      options.warehouses === null
        ? undefined
        : async () => options.warehouses ?? [WH_1],
    costIntelligenceClock: () => REF_TIME,
  });

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  try {
    await fn(baseUrl);
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((err) => (err ? reject(err) : resolve())),
    );
  }
}

function makeValuationRequest(
  overrides: { readonly tenantId?: string; readonly warehouseId?: string } = {},
): InventoryValuationRequest {
  const tenantId = overrides.tenantId ?? TENANT_A;
  const warehouseId = overrides.warehouseId ?? WH_1;
  return {
    snapshotId: 'val-ui-live-01',
    policyEnvelope: {
      isActivated: false,
      policy: {
        schemaVersion: COSTING_POLICY_SCHEMA_VERSION,
        policyId: 'pol-ui-01',
        policyVersion: '1.0.0',
        method: CostingMethodId.SpecificIdentificationBatch,
        methodContractVersion: METHOD_CONTRACT_VERSIONS[CostingMethodId.SpecificIdentificationBatch],
        costPoolGranularity: CostPoolGranularity.PerWarehousePerBatch,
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
        tenantId,
        fifoConfig: null,
        movingWeightedAverageConfig: null,
        specificBatchConfig: {
          requireMandatoryBatchIdOnAllMovements: true,
          allowUnbatchedFallback: false,
          requireBatchIdMatchWithP34: true,
          allowCrossBatchCostPooling: false,
        },
      },
    },
    openingBalances: [
      {
        openingId: 'op-1',
        tenantId,
        productId: 'sku-tea-01',
        baseUnitId: 'unit-case',
        warehouseId,
        batchId: 'BATCH-01',
        status: 'CONFIRMED_ZERO',
        quantityScaled: '0',
        extendedCostPaisaInteger: '0',
        currency: SUPPORTED_COST_CURRENCY,
        ledgerSequence: 0,
        effectiveAt: T_OPEN,
        recordedAt: T_OPEN,
        sourceRefId: 'src-op-1',
        condition: EvidenceCondition.Verified,
      },
    ],
    movements: [
      {
        eventId: 'ev-r1',
        kind: ValuationMovementKind.PurchaseReceipt,
        tenantId,
        productId: 'sku-tea-01',
        baseUnitId: 'unit-case',
        warehouseId,
        batchId: 'BATCH-01',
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
        tenantId,
        productId: 'sku-tea-01',
        baseUnitId: 'unit-case',
        warehouseId,
        batchId: 'BATCH-01',
        physicalQuantityScaled: '10000',
        condition: EvidenceCondition.Verified,
        sourceRefId: 'cnt-1',
      },
    ],
  };
}

function makeLoadedState<T>(endpoint: string, data: T): CostResourceState<T> {
  return {
    status: 'loaded',
    data,
    error: null,
    fetchedAt: REF_TIME,
    requestId: 'req-test-01',
    sourceEndpoint: endpoint,
  };
}

function makeSampleValuationEnvelope(overrides?: {
  readonly coverageStatus?: 'FULL' | 'PARTIAL' | 'NONE';
  readonly totalValuedValue?: string;
  readonly emptyRows?: boolean;
  readonly findings?: readonly Record<string, unknown>[];
  readonly truncatedFindingCount?: number;
}): CostEvaluationEnvelope {
  const coverageStatus = overrides?.coverageStatus ?? 'FULL';
  const totalPaisa = overrides?.totalValuedValue ?? '999999999999999999999';
  return {
    ok: true,
    truncatedFindingCount: overrides?.truncatedFindingCount ?? 0,
    findings: overrides?.findings ?? [],
    valuation: {
      schemaVersion: 'p3.9.8.v1',
      snapshotId: 'snap-val-1',
      tenantId: TENANT_A,
      tenantIdentitySource: 'auth_token',
      currency: 'PKR',
      evaluatedAt: { raw: REF_TIME, utc: REF_TIME, epochMs: Date.parse(REF_TIME) },
      method: 'SPECIFIC_IDENTIFICATION_BATCH',
      methodContractVersion: 'p3.9.4.specific.v1',
      policyId: 'pol-ui-01',
      policyVersion: '1.0.0',
      poolGranularity: 'PER_WAREHOUSE_PER_BATCH',
      reconciliation: {
        coverageStatus,
        coverageBasisPoints: coverageStatus === 'FULL' ? '10000' : coverageStatus === 'PARTIAL' ? '5000' : '0',
        valuedPoolCount: 1,
        partiallyValuedPoolCount: coverageStatus === 'PARTIAL' ? 1 : 0,
        unvaluedPoolCount: coverageStatus === 'NONE' ? 1 : 0,
        totalValuedQuantity: { scaledInteger: '10000', scale: 1000, decimalString: '10.000', isExplicitZero: false },
        totalUnvaluedQuantity: {
          scaledInteger: coverageStatus === 'FULL' ? '0' : '5000',
          scale: 1000,
          decimalString: coverageStatus === 'FULL' ? '0.000' : '5.000',
          isExplicitZero: coverageStatus === 'FULL',
        },
        totalPhysicalQuantity: { scaledInteger: '10000', scale: 1000, decimalString: '10.000', isExplicitZero: false },
        totalValuedValue: { paisaInteger: totalPaisa, scale: 100, decimals: 2, currency: 'PKR', isExplicitZero: totalPaisa === '0' },
        allPoolsReconcileQuantity: coverageStatus === 'FULL',
        allPoolsReconcileValue: coverageStatus === 'FULL',
        fefoDivergenceCount: 1,
        totalComponentBreakdown: {
          source_purchase: { paisaInteger: totalPaisa, scale: 100, decimals: 2, currency: 'PKR', isExplicitZero: totalPaisa === '0' },
          freight_handling: { paisaInteger: '0', scale: 100, decimals: 2, currency: 'PKR', isExplicitZero: true },
          trade_discount_rebate: { paisaInteger: '0', scale: 100, decimals: 2, currency: 'PKR', isExplicitZero: true },
          non_recoverable_tax: { paisaInteger: '0', scale: 100, decimals: 2, currency: 'PKR', isExplicitZero: true },
          total: { paisaInteger: totalPaisa, scale: 100, decimals: 2, currency: 'PKR', isExplicitZero: totalPaisa === '0' },
          sumMatchesTotal: true,
        },
      },
      productRollups: overrides?.emptyRows
        ? []
        : [
            {
              productId: 'sku-tea-01',
              baseUnitId: 'unit-case',
              status: coverageStatus === 'PARTIAL' ? 'PARTIALLY_VALUED' : 'VALUED',
              valuedQuantity: { scaledInteger: '10000', scale: 1000, decimalString: '10.000', isExplicitZero: false },
              unvaluedQuantity: { scaledInteger: '0', scale: 1000, decimalString: '0.000', isExplicitZero: true },
              valuedAmount: { paisaInteger: totalPaisa, scale: 100, decimals: 2, currency: 'PKR', isExplicitZero: false },
              unitCostRational: {
                reducedNumerator: '2000',
                reducedDenominator: '1',
                currency: 'PKR',
              },
            },
          ],
      warehouseRollups: overrides?.emptyRows
        ? []
        : [
            {
              warehouseId: WH_1,
              attributionLabel: 'Warehouse WH_1',
              status: 'VALUED',
              valuedQuantity: { scaledInteger: '10000', scale: 1000, decimalString: '10.000', isExplicitZero: false },
              unvaluedQuantity: { scaledInteger: '0', scale: 1000, decimalString: '0.000', isExplicitZero: true },
              valuedAmount: { paisaInteger: totalPaisa, scale: 100, decimals: 2, currency: 'PKR', isExplicitZero: false },
            },
          ],
      batchRollups: overrides?.emptyRows
        ? []
        : [
            {
              batchId: 'BATCH-01',
              batchLabel: 'BATCH-01',
              attributionBasis: 'BATCH_SPECIFIC_COST_POOL',
              status: 'VALUED',
              valuedQuantity: { scaledInteger: '10000', scale: 1000, decimalString: '10.000', isExplicitZero: false },
              unvaluedQuantity: { scaledInteger: '0', scale: 1000, decimalString: '0.000', isExplicitZero: true },
              valuedAmount: { paisaInteger: totalPaisa, scale: 100, decimals: 2, currency: 'PKR', isExplicitZero: false },
            },
          ],
      poolValuations: [],
      unresolvedOwnerDecisions: [
        {
          id: 'OD-01',
          topic: 'Primary costing method',
          status: 'UNRESOLVED_OWNER_SIGN_OFF_REQUIRED',
          optionsSummary: 'FIFO_FINANCIAL vs MOVING_WEIGHTED_AVERAGE vs SPECIFIC_IDENTIFICATION_BATCH.',
        },
        {
          id: 'OD-10',
          topic: 'Valuation RBAC & financial-data confidentiality',
          status: 'UNRESOLVED_OWNER_SIGN_OFF_REQUIRED',
          optionsSummary: 'Read/write permissions for unit cost, COGS & margins.',
        },
      ],
      nonClaims: { isPersisted: false, isProductionActivated: false, isFinancialPosting: false },
    },
    apiNonClaims: { isPersisted: false, costingPolicyActivated: false, financialPostingEnabled: false },
  };
}

function makeSampleCogsEnvelope(options?: { readonly unavailable?: boolean }): CostEvaluationEnvelope {
  const unavailable = options?.unavailable === true;
  return {
    ok: true,
    findings: unavailable
      ? [
          {
            code: 'COGS_MISSING_COGS_EVIDENCE',
            severity: 'error',
            field: 'cogsAttributions',
            recordId: 'line-01',
            explanation: 'Missing verified COGS evidence; margin unavailable.',
          },
        ]
      : [],
    truncatedFindingCount: 0,
    report: {
      schemaVersion: 'p3.9.9.v1',
      runId: 'cogs-run-1',
      tenantIdentitySource: 'auth_token',
      currency: 'PKR',
      evaluatedAt: { raw: REF_TIME, utc: REF_TIME },
      method: 'SPECIFIC_IDENTIFICATION_BATCH',
      methodContractVersion: 'p3.9.4.specific.v1',
      policyId: 'pol-ui-01',
      policyVersion: '1.0.0',
      poolGranularity: 'PER_WAREHOUSE_PER_BATCH',
      reconciliation: {
        revenueCoverageBasisPoints: '10000',
        cogsCoverageBasisPoints: unavailable ? '0' : '10000',
        availableRevenueSubtotal: { paisaInteger: '300000', scale: 100, decimals: 2, currency: 'PKR', isExplicitZero: false },
        availableCogsSubtotal: { paisaInteger: unavailable ? '0' : '200000', scale: 100, decimals: 2, currency: 'PKR', isExplicitZero: unavailable },
        aggregateMarginStatus: unavailable ? 'UNAVAILABLE' : 'AVAILABLE',
        aggregateNetRevenue: { paisaInteger: '300000', scale: 100, decimals: 2, currency: 'PKR', isExplicitZero: false },
        aggregateNetCogs: unavailable
          ? null
          : { paisaInteger: '200000', scale: 100, decimals: 2, currency: 'PKR', isExplicitZero: false },
        aggregateGrossProfit: unavailable
          ? null
          : { paisaInteger: '100000', scale: 100, decimals: 2, currency: 'PKR', isExplicitZero: false },
        aggregateGrossMarginBasisPoints: unavailable ? null : '3333',
        aggregateUnavailableReasons: unavailable ? ['MISSING_COGS_EVIDENCE'] : [],
        marginAvailableLineCount: unavailable ? 0 : 1,
        marginUnavailableLineCount: unavailable ? 1 : 0,
        totalUnmatchedSoldQuantity: {
          scaledInteger: unavailable ? '5000' : '0',
          scale: 1000,
          decimalString: unavailable ? '5.000' : '0.000',
          isExplicitZero: !unavailable,
        },
      },
      lineEvaluations: [
        {
          invoiceLineId: 'line-01',
          productId: 'sku-tea-01',
          warehouseId: WH_1,
          cogsStatus: unavailable ? 'UNAVAILABLE' : 'FULL',
          marginStatus: unavailable ? 'UNAVAILABLE' : 'AVAILABLE',
          netRevenue: { paisaInteger: '300000', scale: 100, decimals: 2, currency: 'PKR', isExplicitZero: false },
          netCogs: unavailable
            ? null
            : { paisaInteger: '200000', scale: 100, decimals: 2, currency: 'PKR', isExplicitZero: false },
          grossProfit: unavailable
            ? null
            : { paisaInteger: '100000', scale: 100, decimals: 2, currency: 'PKR', isExplicitZero: false },
          grossMarginBasisPoints: unavailable ? null : '3333',
          marginUnavailableReasons: unavailable ? ['MISSING_COGS_EVIDENCE'] : [],
        },
      ],
      productRollups: [],
      warehouseRollups: [],
      batchRollups: [],
      nonClaims: { isPersisted: false, isProductionActivated: false, isFinancialPosting: false },
    },
  };
}

function makeSampleReturnsEnvelope(): CostEvaluationEnvelope {
  return {
    ok: true,
    findings: [
      {
        code: 'RECON_MISSING_DAMAGE_COST',
        severity: 'warning',
        field: 'damageEvents',
        recordId: 'rec-01',
        explanation: 'Unvalued damage quantity kept separate from confirmed exposure.',
      },
    ],
    truncatedFindingCount: 0,
    reconciliation: {
      schemaVersion: 'p3.9.10.v1',
      runId: 'rd-run-1',
      tenantIdentitySource: 'auth_token',
      currency: 'PKR',
      evaluatedAt: { raw: REF_TIME, utc: REF_TIME },
      method: 'SPECIFIC_IDENTIFICATION_BATCH',
      methodContractVersion: 'p3.9.4.specific.v1',
      policyId: 'pol-ui-01',
      policyVersion: '1.0.0',
      poolGranularity: 'PER_WAREHOUSE_PER_BATCH',
      summary: {
        overallStatus: 'DISCREPANT',
        totalOriginalCost: { paisaInteger: '200000', scale: 100, decimals: 2, currency: 'PKR', isExplicitZero: false },
        totalReturnedCostAttributed: { paisaInteger: '50000', scale: 100, decimals: 2, currency: 'PKR', isExplicitZero: false },
        totalConfirmedDamageCostExposure: { paisaInteger: '25000', scale: 100, decimals: 2, currency: 'PKR', isExplicitZero: false },
        totalAlreadyReflectedDamageCost: { paisaInteger: '0', scale: 100, decimals: 2, currency: 'PKR', isExplicitZero: true },
        totalRemainingAttributableCost: null,
        totalUnvaluedDamageQuantity: { scaledInteger: '2000', scale: 1000, decimalString: '2.000', isExplicitZero: false },
        totalNetDamageExpiryQuantity: { scaledInteger: '3000', scale: 1000, decimalString: '3.000', isExplicitZero: false },
        totalResalableReturnedQuantity: { scaledInteger: '4000', scale: 1000, decimalString: '4.000', isExplicitZero: false },
        totalQuarantinedReturnedQuantity: { scaledInteger: '1000', scale: 1000, decimalString: '1.000', isExplicitZero: false },
        totalDamagedReturnedQuantity: { scaledInteger: '1000', scale: 1000, decimalString: '1.000', isExplicitZero: false },
        totalUnverifiedReturnedQuantity: { scaledInteger: '500', scale: 1000, decimalString: '0.500', isExplicitZero: false },
        matchedReturnCount: 2,
        unmatchedReturnCount: 1,
        matchedDamageCount: 1,
        unmatchedDamageCount: 1,
        deduplicatedLinkedDamageCount: 1,
      },
      recordResults: [
        {
          recordId: 'rec-01',
          productId: 'sku-tea-01',
          warehouseId: WH_1,
          status: 'DISCREPANT',
          totalReturnedQuantity: { scaledInteger: '6500', scale: 1000, decimalString: '6.500', isExplicitZero: false },
          confirmedDamageCostExposure: { paisaInteger: '25000', scale: 100, decimals: 2, currency: 'PKR', isExplicitZero: false },
          unvaluedDamageQuantity: { scaledInteger: '2000', scale: 1000, decimalString: '2.000', isExplicitZero: false },
          discrepancyReasons: ['MISSING_DAMAGE_COST', 'UNVERIFIED_RETURN_DISPOSITION'],
        },
      ],
      productRollups: [],
      warehouseRollups: [],
      batchRollups: [],
      nonClaims: { isPersisted: false, isProductionActivated: false, isFinancialPosting: false },
    },
  };
}

// ============================================================================
// 1. Exact BigInt Monetary / Qty / Basis-Points Formatting & Zero vs Unavailable
// ============================================================================
test('1. BigInt-safe exact formatting preserves large values and distinguishes explicit zero from unavailable', () => {
  // Value far beyond Number.MAX_SAFE_INTEGER (9007199254740991)
  assert.equal(formatExactPaisa('999999999999999999999', 'PKR'), 'PKR 9,999,999,999,999,999,999.99');
  assert.equal(formatExactPaisa('0', 'PKR'), 'PKR 0.00');
  assert.equal(formatExactPaisa('-12345', 'PKR'), 'PKR -123.45');
  assert.equal(formatExactPaisa(null, 'PKR'), 'Unavailable');
  assert.equal(formatExactPaisa(undefined, 'PKR'), 'Unavailable');
  assert.equal(formatExactPaisa('not-a-number', 'PKR'), 'Unavailable');
  assert.equal(formatExactPaisa(123.45 as unknown, 'PKR'), 'Unavailable');

  assert.equal(isExplicitZeroValue({ paisaInteger: '0', isExplicitZero: true }), true);
  assert.equal(isExplicitZeroValue(null), false);
  assert.equal(isExplicitZeroValue(undefined), false);

  assert.equal(formatExactQty({ scaledInteger: '12500', scale: 1000 }, 'CS'), '12.5 CS');
  assert.equal(formatExactQty({ scaledInteger: '0', scale: 1000, isExplicitZero: true }), '0');
  assert.equal(formatExactQty(null), 'Unavailable');

  assert.equal(formatBasisPointsExact('10000'), '100.00%');
  assert.equal(formatBasisPointsExact('-2550'), '-25.50%');
  assert.equal(formatBasisPointsExact('0'), '0.00%');
  assert.equal(formatBasisPointsExact(null), 'Unavailable');
  assert.equal(formatBasisPointsExact(undefined), 'Unavailable');

  assert.equal(
    formatRationalUnitCost({ reducedNumerator: '2000', reducedDenominator: '1', currency: 'PKR' }),
    'PKR 20.00 / unit',
  );
  assert.equal(
    formatRationalUnitCost({ reducedNumerator: '1000', reducedDenominator: '3', currency: 'PKR' }),
    'PKR (1000 / 3) paisa / unit',
  );
  assert.equal(formatRationalUnitCost(null), 'Unavailable');

  assert.equal(classifyValuationTrust('FULL'), 'verified');
  assert.equal(classifyValuationTrust('PARTIAL'), 'partial');
  assert.equal(classifyValuationTrust('NONE'), 'unavailable');
  assert.equal(classifyMarginTrust('AVAILABLE'), 'verified');
  assert.equal(classifyMarginTrust('UNAVAILABLE'), 'unavailable');
  assert.equal(classifyReconciliationTrust('RECONCILED'), 'verified');
  assert.equal(classifyReconciliationTrust('DISCREPANT'), 'conflicting');
  assert.equal(classifyReconciliationTrust('PARTIAL'), 'partial');
});

// ============================================================================
// 2. Client Security Invariants: Zero Blocked Mutation Helpers & Header Stripping
// ============================================================================
test('2. Client exports zero mutation/posting helpers and blocks untrusted tenant headers', async () => {
  const exportedKeys = Object.keys(costClient);
  for (const forbidden of [
    'activatePolicy',
    'postValuation',
    'postCogs',
    'postWriteOff',
    'createJournal',
    'deleteValuation',
    'updateValuation',
  ]) {
    assert.equal(exportedKeys.includes(forbidden), false, `Client must not export ${forbidden}`);
  }
  assert.equal(BLOCKED_COST_MUTATIONS.length, 5);

  // Ensure client strips accidental x-tenant-id header before calling fetch
  let capturedHeaders: Record<string, string> = {};
  const fakeFetch: typeof fetch = async (_input, init) => {
    capturedHeaders = { ...(init?.headers as Record<string, string>) };
    return new Response(
      JSON.stringify({ ok: true, data: { nonClaims: { isPersisted: false }, openBlockers: [] } }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  };
  await getCostIntelligenceStatus({
    fetchImpl: fakeFetch,
    headers: { 'x-tenant-id': TENANT_B, authorization: 'Bearer test-token' },
  });
  assert.equal(capturedHeaders['x-tenant-id'], undefined);
  assert.equal(capturedHeaders.authorization, 'Bearer test-token');

  // Role names alone must never grant missing permissions
  const fakeAdmin = resolveCostUiCapabilities({
    actorId: 'u1',
    actorKind: ActorKind.HumanUser,
    roleLabel: 'super_admin',
    permissions: [],
  });
  assert.equal(fakeAdmin.canReadCostIntelligence, false);
  assert.equal(fakeAdmin.canActivatePolicy, false);
  assert.equal(fakeAdmin.canPostFinancials, false);
  assert.equal(fakeAdmin.canExecuteWriteOffs, false);
  assert.equal(fakeAdmin.financialRbacRatified, false);
});

// ============================================================================
// 3. Error Classification (401, 403, 501, 400, 500, Malformed, Network)
// ============================================================================
test('3. Client classifies HTTP 501, 403, 401, 400, 500, malformed JSON, and network errors honestly', async () => {
  assert.equal(
    classifyCostErrorStatus(new CostIntelligenceApiError({ message: 'x', statusCode: 501, apiCode: ApiErrorCode.NotImplemented })),
    'unavailable_501',
  );
  assert.equal(
    classifyCostErrorStatus(new CostIntelligenceApiError({ message: 'x', statusCode: 401, apiCode: ApiErrorCode.Unauthorized })),
    'auth_required_401',
  );
  assert.equal(
    classifyCostErrorStatus(new CostIntelligenceApiError({ message: 'x', statusCode: 403, apiCode: ApiErrorCode.Forbidden })),
    'forbidden_403',
  );
  assert.equal(
    classifyCostErrorStatus(new CostIntelligenceApiError({ message: 'x', statusCode: 400, apiCode: ApiErrorCode.BadRequest })),
    'validation_400',
  );
  assert.equal(
    classifyCostErrorStatus(new CostIntelligenceApiError({ message: 'x', statusCode: 500, apiCode: ApiErrorCode.InternalError })),
    'server_error',
  );
  assert.equal(
    classifyCostErrorStatus(new CostIntelligenceApiError({ message: 'x', statusCode: 200, apiCode: 'MALFORMED_RESPONSE' })),
    'malformed_response',
  );

  // Malformed JSON envelope fails closed without throwing unhandled syntax error
  const malformedFetch: typeof fetch = async () =>
    new Response('{not-valid-json', { status: 200, headers: { 'content-type': 'application/json' } });
  await assert.rejects(
    () => getCostIntelligenceStatus({ fetchImpl: malformedFetch }),
    (err: unknown) => err instanceof CostIntelligenceApiError && err.apiCode === 'MALFORMED_RESPONSE',
  );

  // Partial envelope fails closed
  const partialFetch: typeof fetch = async () =>
    new Response(JSON.stringify({ ok: true, data: { unexpected: 123 } }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  await assert.rejects(
    () => evaluateValuationApi({}, { fetchImpl: partialFetch }),
    (err: unknown) => err instanceof CostIntelligenceApiError && err.apiCode === 'MALFORMED_RESPONSE',
  );

  // Invalid JSON input composer check
  assert.equal(parseCallerJsonEnvelope('').ok, false);
  assert.equal(parseCallerJsonEnvelope('[1,2]').ok, false);
  assert.equal(parseCallerJsonEnvelope('{bad').ok, false);
  assert.equal(parseCallerJsonEnvelope('{"request":{}}').ok, true);
});

// ============================================================================
// 4. SSR Rendering: Overview, Verified/Partial/Unavailable/Conflicting, RTL & A11y
// ============================================================================
test('4. Renders accessible Overview, Valuation, COGS, Returns/Damage, and Exceptions panels across all trust states', () => {
  const statusPayload: CostStatusPayload = {
    nonClaims: {
      liveDatabaseBacked: false,
      costingPolicyActivated: false,
      financialPostingEnabled: false,
      financialRbacRatified: false,
    },
    openBlockers: ['PRODUCTION_BLOCKER_A_NO_SHARED_POSTGRESQL_ACID', 'MW_GAP_10_NO_PERSISTED_WAREHOUSE_AUTHORIZATION'],
  };

  // Overview with 501 live reads and no evaluations yet -> zero fabricated KPIs
  const overviewIdle = renderToStaticMarkup(
    React.createElement(CostIntelligenceView, {
      principal: HUMAN_UI_READ,
      initialTab: 'overview',
      initialStates: {
        apiStatus: makeLoadedState(COST_INTELLIGENCE_ENDPOINTS.status, statusPayload),
        liveValuation: costStateFromError<Record<string, unknown>>(
          COST_INTELLIGENCE_ENDPOINTS.liveValuation,
          new CostIntelligenceApiError({
            message: 'Live reads unavailable.',
            statusCode: 501,
            apiCode: ApiErrorCode.NotImplemented,
            reasonCode: 'AUTHORITATIVE_SOURCE_UNAVAILABLE',
          }),
        ),
        liveCogsMargin: costStateFromError<Record<string, unknown>>(
          COST_INTELLIGENCE_ENDPOINTS.liveCogsMargin,
          new CostIntelligenceApiError({
            message: 'Live reads unavailable.',
            statusCode: 501,
            apiCode: ApiErrorCode.NotImplemented,
            reasonCode: 'AUTHORITATIVE_SOURCE_UNAVAILABLE',
          }),
        ),
        liveReturnsDamage: costStateFromError<Record<string, unknown>>(
          COST_INTELLIGENCE_ENDPOINTS.liveReturnsDamage,
          new CostIntelligenceApiError({
            message: 'Live reads unavailable.',
            statusCode: 501,
            apiCode: ApiErrorCode.NotImplemented,
            reasonCode: 'AUTHORITATIVE_SOURCE_UNAVAILABLE',
          }),
        ),
      },
    }),
  );
  assert.match(overviewIdle, /role="tablist"/);
  assert.match(overviewIdle, /role="tab"/);
  assert.match(overviewIdle, /role="tabpanel"/);
  assert.match(overviewIdle, /HTTP 501/);
  assert.match(overviewIdle, /Unavailable/);
  assert.match(overviewIdle, /PRODUCTION_BLOCKER_A_NO_SHARED_POSTGRESQL_ACID/);
  assert.doesNotMatch(overviewIdle, /PKR 0\.00/);

  // Overview with large BigInt valuation + unavailable COGS + discrepant Returns/Damage
  const overviewMixed = renderToStaticMarkup(
    React.createElement(CostIntelligenceView, {
      principal: HUMAN_UI_READ,
      initialTab: 'overview',
      initialStates: {
        apiStatus: makeLoadedState(COST_INTELLIGENCE_ENDPOINTS.status, statusPayload),
        valuationEval: makeLoadedState(
          COST_INTELLIGENCE_ENDPOINTS.evaluateValuation,
          makeSampleValuationEnvelope({ coverageStatus: 'FULL' }),
        ),
        cogsMarginEval: makeLoadedState(
          COST_INTELLIGENCE_ENDPOINTS.evaluateCogsMargin,
          makeSampleCogsEnvelope({ unavailable: true }),
        ),
        returnsDamageEval: makeLoadedState(
          COST_INTELLIGENCE_ENDPOINTS.reconcileReturnsDamage,
          makeSampleReturnsEnvelope(),
        ),
      },
    }),
  );
  assert.match(overviewMixed, /PKR 9,999,999,999,999,999,999\.99/);
  assert.match(overviewMixed, /MISSING_COGS_EVIDENCE/);
  assert.match(overviewMixed, /DISCREPANT/);
  assert.match(overviewMixed, /Conflicting \/ Discrepant/);

  // Valuation report with partial coverage + empty rows + truncated findings
  const valPartialHtml = renderToStaticMarkup(
    React.createElement(CostIntelligenceView, {
      principal: HUMAN_UI_READ,
      initialTab: 'valuation',
      initialStates: {
        valuationEval: makeLoadedState(
          COST_INTELLIGENCE_ENDPOINTS.evaluateValuation,
          makeSampleValuationEnvelope({
            coverageStatus: 'PARTIAL',
            emptyRows: true,
            truncatedFindingCount: 4,
            findings: [
              {
                code: 'VALUATION_UNVALUED_PHYSICAL_STOCK',
                severity: 'warning',
                field: 'physicalSnapshotLines',
                recordId: 'phys-2',
                explanation: 'Unvalued stock detected.',
              },
            ],
          }),
        ),
      },
    }),
  );
  assert.match(valPartialHtml, /PARTIAL \(50\.00%\)/);
  assert.match(valPartialHtml, /Empty Dataset/);
  assert.match(valPartialHtml, /Truncated findings omitted by server cap: 4/);
  assert.match(valPartialHtml, /VALUATION_UNVALUED_PHYSICAL_STOCK/);

  // COGS report unavailable state explicitly explains why margin cannot be calculated
  const cogsHtml = renderToStaticMarkup(
    React.createElement(CostIntelligenceView, {
      principal: HUMAN_UI_READ,
      initialTab: 'cogs-margin',
      initialStates: {
        cogsMarginEval: makeLoadedState(
          COST_INTELLIGENCE_ENDPOINTS.evaluateCogsMargin,
          makeSampleCogsEnvelope({ unavailable: true }),
        ),
      },
    }),
  );
  assert.match(cogsHtml, /Why aggregate margin cannot be calculated:/);
  assert.match(cogsHtml, /MISSING_COGS_EVIDENCE/);

  // Returns & Damage report shows disposition breakdown and discrepancy reasons
  const rdHtml = renderToStaticMarkup(
    React.createElement(CostIntelligenceView, {
      principal: HUMAN_UI_READ,
      initialTab: 'returns-damage',
      initialStates: {
        returnsDamageEval: makeLoadedState(
          COST_INTELLIGENCE_ENDPOINTS.reconcileReturnsDamage,
          makeSampleReturnsEnvelope(),
        ),
      },
    }),
  );
  assert.match(rdHtml, /Return Disposition Breakdown/);
  assert.match(rdHtml, /Resalable/);
  assert.match(rdHtml, /Quarantined/);
  assert.match(rdHtml, /MISSING_DAMAGE_COST/);
  assert.match(rdHtml, /Totals forced to balance: No/);

  // Exceptions panel aggregates findings from all loaded reports
  const excHtml = renderToStaticMarkup(
    React.createElement(CostIntelligenceView, {
      principal: HUMAN_UI_READ,
      initialTab: 'exceptions',
      initialStates: {
        apiStatus: makeLoadedState(COST_INTELLIGENCE_ENDPOINTS.status, statusPayload),
        cogsMarginEval: makeLoadedState(
          COST_INTELLIGENCE_ENDPOINTS.evaluateCogsMargin,
          makeSampleCogsEnvelope({ unavailable: true }),
        ),
        returnsDamageEval: makeLoadedState(
          COST_INTELLIGENCE_ENDPOINTS.reconcileReturnsDamage,
          makeSampleReturnsEnvelope(),
        ),
      },
    }),
  );
  assert.match(excHtml, /COGS_MISSING_COGS_EVIDENCE/);
  assert.match(excHtml, /RECON_MISSING_DAMAGE_COST/);

  // Urdu RTL layout & 401/403/500/loading states
  const rtlHtml = renderToStaticMarkup(
    React.createElement(CostIntelligenceView, {
      principal: HUMAN_UI_READ,
      initialLocale: 'ur',
      initialTab: 'overview',
      initialStates: {
        apiStatus: createLoadingCostState<CostStatusPayload>(COST_INTELLIGENCE_ENDPOINTS.status),
        liveValuation: costStateFromError<Record<string, unknown>>(
          COST_INTELLIGENCE_ENDPOINTS.liveValuation,
          new CostIntelligenceApiError({ message: 'Auth required.', statusCode: 401, apiCode: ApiErrorCode.Unauthorized }),
        ),
        liveCogsMargin: costStateFromError<Record<string, unknown>>(
          COST_INTELLIGENCE_ENDPOINTS.liveCogsMargin,
          new CostIntelligenceApiError({
            message: 'Warehouse denied.',
            statusCode: 403,
            apiCode: ApiErrorCode.Forbidden,
            reasonCode: 'WAREHOUSE_ACCESS_DENIED',
          }),
        ),
        liveReturnsDamage: costStateFromError<Record<string, unknown>>(
          COST_INTELLIGENCE_ENDPOINTS.liveReturnsDamage,
          new CostIntelligenceApiError({ message: 'Server error.', statusCode: 500, apiCode: ApiErrorCode.InternalError }),
        ),
      },
    }),
  );
  assert.match(rtlHtml, /dir="rtl"/);
  assert.ok(rtlHtml.includes(COST_I18N.ur.pageTitle));
  assert.match(rtlHtml, /HTTP 401/);
  assert.match(rtlHtml, /HTTP 403/);
  assert.match(rtlHtml, /HTTP 500/);
  assert.match(rtlHtml, /role="alert"/);
});

// ============================================================================
// 5. Display Filters, Provenance & No Duplicate Aggregation
// ============================================================================
test('5. Row filters narrow rows cleanly without mutating provenance or findings extraction', () => {
  const rows = [
    { productId: 'sku-a', warehouseId: WH_1, batchId: 'B1', status: 'VALUED' },
    { productId: 'sku-b', warehouseId: WH_2, batchId: 'B2', status: 'UNVALUED' },
  ];
  assert.equal(rows.filter((r) => matchesCostRowFilters(r, EMPTY_COST_FILTERS)).length, 2);
  assert.equal(
    rows.filter((r) => matchesCostRowFilters(r, { ...EMPTY_COST_FILTERS, productId: 'sku-a' })).length,
    1,
  );
  assert.equal(
    rows.filter((r) => matchesCostRowFilters(r, { ...EMPTY_COST_FILTERS, warehouseId: WH_2 })).length,
    1,
  );
  assert.equal(
    rows.filter((r) => matchesCostRowFilters(r, { ...EMPTY_COST_FILTERS, status: 'UNVALUED' })).length,
    1,
  );

  const env = makeSampleValuationEnvelope();
  const prov = extractCostProvenance(env, 'valuation');
  assert.ok(prov);
  assert.equal(prov.schemaVersion, 'p3.9.8.v1');
  assert.equal(prov.isPersisted, false);
  assert.equal(prov.isProductionActivated, false);
  assert.equal(prov.isFinancialPosting, false);
  assert.equal(extractCostFindings('valuation', env).length, 0);
});

// ============================================================================
// 6. Live HTTP Integration Against Real P3.9.11 `/api/cost-intelligence`
// ============================================================================
test('6. Live client integrates with P3.9.11 router: 200 status/evaluate, 501 live reads, 401 unauth, 403 tenant/warehouse denial', async () => {
  // Authorized principal with WH_1 only
  await withServer({ principal: HUMAN_READ, warehouses: [WH_1] }, async (baseUrl) => {
    const statusRes = await getCostIntelligenceStatus({ baseUrl });
    assert.equal(statusRes.statusCode, 200);
    assert.equal(statusRes.data.nonClaims?.liveDatabaseBacked, false);
    assert.equal(statusRes.data.nonClaims?.costingPolicyActivated, false);

    // Honest 501 live reads
    for (const fn of [getLiveValuation, getLiveCogsMargin, getLiveReturnsDamage]) {
      await assert.rejects(
        () => fn({ warehouseId: WH_1 }, { baseUrl }),
        (err: unknown) => err instanceof CostIntelligenceApiError && err.statusCode === 501,
      );
    }

    // Valid P3.9.8 evaluation succeeds
    const evalRes = await evaluateValuationApi(
      { request: makeValuationRequest({ warehouseId: WH_1 }), referenceTime: REF_TIME, maxAgeMs: MAX_AGE_MS },
      { baseUrl },
    );
    assert.equal(evalRes.statusCode, 200);
    assert.equal(evalRes.data.ok, true);
    assert.equal(evalRes.data.apiNonClaims?.isPersisted, false);

    // Unauthorized warehouse rejected with 403
    await assert.rejects(
      () =>
        evaluateValuationApi(
          { request: makeValuationRequest({ warehouseId: WH_2 }), referenceTime: REF_TIME, maxAgeMs: MAX_AGE_MS },
          { baseUrl },
        ),
      (err: unknown) =>
        err instanceof CostIntelligenceApiError &&
        err.statusCode === 403 &&
        err.reasonCode === 'WAREHOUSE_ACCESS_DENIED',
    );

    // Cross-tenant nested reference rejected with 403
    await assert.rejects(
      () =>
        evaluateValuationApi(
          {
            request: makeValuationRequest({ tenantId: TENANT_B, warehouseId: WH_1 }),
            referenceTime: REF_TIME,
            maxAgeMs: MAX_AGE_MS,
          },
          { baseUrl },
        ),
      (err: unknown) =>
        err instanceof CostIntelligenceApiError &&
        err.statusCode === 403 &&
        err.reasonCode === 'CROSS_TENANT_REFERENCE_REJECTED',
    );
  });

  // Missing warehouse resolver fails closed with 403 (MW-GAP-10)
  await withServer({ principal: HUMAN_READ, warehouses: null }, async (baseUrl) => {
    await assert.rejects(
      () => getCostIntelligenceStatus({ baseUrl }),
      (err: unknown) =>
        err instanceof CostIntelligenceApiError &&
        err.statusCode === 403 &&
        err.reasonCode === 'WAREHOUSE_ACCESS_UNAVAILABLE',
    );
  });

  // Unauthenticated fails closed with 401
  await withServer({ principal: null }, async (baseUrl) => {
    await assert.rejects(
      () => getCostIntelligenceStatus({ baseUrl }),
      (err: unknown) => err instanceof CostIntelligenceApiError && err.statusCode === 401,
    );
  });
});
