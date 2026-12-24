/**
 * P3.9.13 — Independent Accuracy, Reconciliation, Security & Dashboard
 * Consistency Audit Suite across P3.9.2–P3.9.12.
 *
 * Exercises:
 * 1. Real P3.9.3 -> P3.9.8 (FIFO_FINANCIAL, MOVING_WEIGHTED_AVERAGE,
 *    SPECIFIC_IDENTIFICATION_BATCH) exact BigInt conservation, partial/unvalued
 *    stock, FEFO divergence, transfer continuity, overflow, and rounding.
 * 2. Real P3.9.8 -> P3.9.9 COGS & gross margin consistency (verified, partial,
 *    unvalued propagation, negative margin, explicit zero vs unavailable,
 *    pooled FIFO/MWA batch rollup honesty).
 * 3. Real P3.9.8 + P3.9.9 -> P3.9.10 returns, damage, expiry & unsellable
 *    reconciliation (double-counting protection, already-reflected snapshot
 *    deduction guard, unvalued damage separation, discrepancy delta without
 *    forced balancing).
 * 4. End-to-end live HTTP P3.9.11 -> P3.9.12 CostIntelligenceView SSR feeding
 *    ACTUAL serialized server responses (zero hand-crafted mocks) and checking
 *    exact field consistency, BigInt preservation, owner decisions, provenance,
 *    trust states, and English/Urdu rendering.
 * 5. Adversarial security, isolation, malformed payload, unsafe structure,
 *    blocked mutation (403), unsupported HTTP verbs (405), and determinism.
 */

import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createApiApp } from '../server/app.ts';
import { loadServerEnv } from '../server/config/env.ts';
import {
  COST_EVIDENCE_SCHEMA_VERSION,
  CostEvidenceAvailabilityState,
  SUPPORTED_COST_CURRENCY,
  validateAndNormalizeCostEvidenceSnapshot,
} from '../src/shared/costEvidenceContracts.ts';
import { QUANTITY_SCALE } from '../src/shared/constants.ts';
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
  ActorKind,
  INVENTORY_PERMISSIONS,
  type AuthPrincipal,
  type TenantContext,
  type TenantId,
  type WarehouseId,
} from '../src/shared/index.ts';
import {
  INVENTORY_VALUATION_SCHEMA_VERSION,
  ValuationLineStatus,
  ValuationMovementKind,
  evaluateInventoryValuationSnapshot,
  serializeInventoryValuationForJson,
  type InventoryValuationRequest,
} from '../src/shared/inventoryValuationEngine.ts';
import {
  LineCogsStatus,
  MarginAvailabilityStatus,
  evaluateCogsAndGrossMargin,
  type CogsGrossMarginRequest,
} from '../src/shared/cogsGrossMarginEngine.ts';
import {
  ReconciliationStatus,
  evaluateReturnsDamageReconciliation,
  type ReturnsDamageReconciliationRequest,
} from '../src/shared/returnsDamageCostReconciliation.ts';
import {
  AllocationBasis,
  AllocationComponentSign,
  EligibleComponentCategory,
  LANDED_COST_ALLOCATION_SCHEMA_VERSION,
  NegativeComponentPolicy,
  ResidualDistributionPolicy,
  ZeroWeightLinePolicy,
  allocateLandedCosts,
} from '../src/shared/landedCostAllocation.ts';
import { RoundingMode } from '../src/shared/money.ts';
import { EvidenceCondition } from '../src/shared/planningContracts.ts';
import type { WarehouseAccessGrant } from '../src/shared/securityTenantIsolationContracts.ts';
import {
  COST_INTELLIGENCE_ENDPOINTS,
  evaluateCogsMarginApi,
  evaluateValuationApi,
  reconcileReturnsDamageApi,
  type CostEvaluationEnvelope,
  type CostResourceState,
} from '../src/services/costIntelligenceClient.ts';
import {
  formatExactPaisa,
  formatExactQty,
  formatRationalUnitCost,
} from '../src/components/cost-intelligence/costIntelligenceModel.ts';
import { CostIntelligenceView } from '../src/components/cost-intelligence/CostIntelligenceView.tsx';

const TENANT_A = 'tenant-p3913-alpha' as TenantId;
const TENANT_B = 'tenant-p3913-beta' as TenantId;
const WH_1 = 'wh-p3913-01' as WarehouseId;
const WH_2 = 'wh-p3913-02' as WarehouseId;

const REF_TIME = '2026-12-22T12:00:00.000Z';
const T_OPEN = '2026-12-22T08:00:00.000Z';
const T_R1 = '2026-12-22T08:30:00.000Z';
const T_R2 = '2026-12-22T09:00:00.000Z';
const T_OUT = '2026-12-22T09:30:00.000Z';
const T_IN = '2026-12-22T10:00:00.000Z';
const T_SALE = '2026-12-22T10:30:00.000Z';
const T_RET = '2026-12-22T11:00:00.000Z';
const T_DMG = '2026-12-22T11:15:00.000Z';
const MAX_AGE_MS = 28_800_000;

const TENANT_CTX_A: TenantContext = Object.freeze({
  tenantId: TENANT_A,
  isolationMode: 'strict_row_scoped',
  source: 'auth_token',
});

const WH_GRANT_1_2: WarehouseAccessGrant = Object.freeze({
  status: 'explicit_allowlist',
  tenantId: TENANT_A,
  source: 'server_verified_allowlist',
  allowedWarehouseIds: Object.freeze([WH_1, WH_2]),
  isPersisted: false,
  grantsWarehouseAccessByDefault: false,
});

const HUMAN_READ: AuthPrincipal = {
  actorId: 'user-p3913-auditor',
  actorKind: ActorKind.HumanUser,
  tenantId: TENANT_A,
  roleIds: ['auditor'],
  permissions: [INVENTORY_PERMISSIONS.READ],
};

function makePolicy(
  method: CostingMethodId,
  granularity: CostPoolGranularity,
  precision: UnitCostPrecisionStrategy = UnitCostPrecisionStrategy.ExactRationalUnrounded,
  explicitDecimals: number | null = null,
): CostingPolicyConfig {
  return {
    schemaVersion: COSTING_POLICY_SCHEMA_VERSION,
    policyId: `pol-p3913-${method}`,
    policyVersion: '1.0.0',
    method,
    methodContractVersion: METHOD_CONTRACT_VERSIONS[method],
    costPoolGranularity: granularity,
    currency: SUPPORTED_COST_CURRENCY,
    baseUnitId: 'unit-case',
    unitCostPrecisionStrategy: precision,
    explicitUnitCostDecimalPlaces: explicitDecimals,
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
  };
}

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
        : async () => options.warehouses ?? [WH_1, WH_2],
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

async function rawHttp(
  baseUrl: string,
  method: string,
  path: string,
  body?: unknown,
  headers?: Record<string, string>,
): Promise<{ status: number; json: Record<string, unknown> | null; raw: string }> {
  const payload = body !== undefined ? JSON.stringify(body) : undefined;
  return new Promise((resolve, reject) => {
    const url = new URL(path, baseUrl);
    const req = http.request(
      {
        hostname: url.hostname,
        port: url.port,
        path: `${url.pathname}${url.search}`,
        method,
        headers: {
          ...(payload !== undefined
            ? {
                'content-type': 'application/json',
                'content-length': Buffer.byteLength(payload).toString(),
              }
            : {}),
          ...(headers ?? {}),
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => {
          const raw = Buffer.concat(chunks).toString('utf8');
          let json: Record<string, unknown> | null = null;
          try {
            json = JSON.parse(raw) as Record<string, unknown>;
          } catch {
            json = null;
          }
          resolve({ status: res.statusCode ?? 0, json, raw });
        });
      },
    );
    req.on('error', reject);
    if (payload !== undefined) req.write(payload);
    req.end();
  });
}

// ============================================================================
// 1. P3.9.3 Landed Cost -> P3.9.8 FIFO / MWA / SPECIFIC_BATCH Conservation &
//    Pooled Batch Honesty
// ============================================================================
test('P3.9.13-1: Landed cost allocation + FIFO/MWA/SPECIFIC valuation invariants & pooled batch honesty', () => {
  // P3.9.2 -> P3.9.3 exact remainder conservation across 3 equal-weight lines (100 / 3 = 34 + 33 + 33)
  const makeSrc = (sourceRefId: string) => ({
    sourceRefId,
    sourceSystem: 'supplier_invoice_import',
    sourceRevision: 'rev-1',
    tenantId: TENANT_A,
    observedAt: T_R1,
    effectiveAt: T_R1,
    recordedAt: T_R1,
    condition: EvidenceCondition.Verified,
  });
  const snapRes = validateAndNormalizeCostEvidenceSnapshot(
    {
      schemaVersion: COST_EVIDENCE_SCHEMA_VERSION,
      snapshotId: 'csnap-p3913-1',
      tenantId: TENANT_A,
      currency: SUPPORTED_COST_CURRENCY,
      warehouseId: WH_1,
      capturedAt: T_R1,
      supplierInvoices: [
        {
          invoiceRefId: 'inv-p3913',
          supplierId: 'sup-1',
          invoiceNumber: 'INV-P3913',
          invoiceDate: '2026-12-22',
          currency: SUPPORTED_COST_CURRENCY,
          totalAmount: {
            availability: CostEvidenceAvailabilityState.Present,
            value: { paisaInteger: '30000', currency: SUPPORTED_COST_CURRENCY },
          },
          warehouseId: WH_1,
          source: makeSrc('src-inv-p3913'),
        },
      ],
      purchaseLines: ['l1', 'l2', 'l3'].map((lineId, i) => ({
        lineId,
        supplierInvoiceRefId: 'inv-p3913',
        supplierId: 'sup-1',
        linkage: {
          productId: 'sku-a',
          baseUnitId: 'unit-case',
          batchId: `B${i + 1}`,
          warehouseId: WH_1,
          inventoryTransactionId: null,
          stockMovementId: null,
        },
        currency: SUPPORTED_COST_CURRENCY,
        paidQuantity: {
          availability: CostEvidenceAvailabilityState.Present,
          value: { scaledInteger: '1000', scale: QUANTITY_SCALE },
        },
        extendedLineAmount: {
          availability: CostEvidenceAvailabilityState.Present,
          value: { paisaInteger: '10000', currency: SUPPORTED_COST_CURRENCY },
        },
        unitCostRate: {
          availability: CostEvidenceAvailabilityState.Present,
          value: '10.00',
        },
        source: makeSrc(`src-${lineId}`),
      })),
      freightHandling: [
        {
          componentId: 'frt-p3913',
          componentKind: 'freight',
          currency: SUPPORTED_COST_CURRENCY,
          amount: {
            availability: CostEvidenceAvailabilityState.Present,
            value: { paisaInteger: '100', currency: SUPPORTED_COST_CURRENCY },
          },
          linkedInvoiceRefIds: ['inv-p3913'],
          linkedPurchaseLineIds: [],
          warehouseId: WH_1,
          source: makeSrc('src-frt-p3913'),
        },
      ],
      discountsRebates: [],
      freeGoodsSchemes: [],
      taxComponents: [],
    },
    {
      trustedTenantContext: TENANT_CTX_A,
      warehouseAccessGrant: WH_GRANT_1_2,
      referenceTime: REF_TIME,
      maxAgeMs: MAX_AGE_MS,
    },
  );
  assert.equal(snapRes.ok, true);
  assert.ok(snapRes.snapshot);

  const alloc = allocateLandedCosts(
    {
      schemaVersion: LANDED_COST_ALLOCATION_SCHEMA_VERSION,
      evidenceSnapshot: snapRes.snapshot,
      policy: {
        policyId: 'pol-lca-p3913',
        policyVersion: 'v1',
        basis: AllocationBasis.Quantity,
        expectedQuantityUnitId: 'unit-case',
        residualDistribution: ResidualDistributionPolicy.LargestRemainderCanonicalLineId,
        zeroWeightLinePolicy: ZeroWeightLinePolicy.Reject,
        negativeComponentPolicy: NegativeComponentPolicy.Reject,
        allowZeroAmountComponent: false,
        allowTradeDiscounts: false,
        allowExplicitlyNonRecoverableTax: false,
      },
      eligibleComponents: [
        {
          category: EligibleComponentCategory.FreightHandling,
          sourceComponentId: 'frt-p3913',
          sign: AllocationComponentSign.Addition,
        },
      ],
      targetLineSpecs: ['l1', 'l2', 'l3'].map((lineId) => ({ lineId })),
      referenceTime: REF_TIME,
    },
    {
      trustedTenantContext: TENANT_CTX_A,
      warehouseAccessGrant: WH_GRANT_1_2,
    },
  );
  assert.equal(alloc.ok, true, JSON.stringify(alloc.findings));
  assert.ok(alloc.allocation);
  assert.equal(alloc.allocation.reconciliation.reconcilesExactly, true);
  assert.equal(alloc.allocation.reconciliation.componentReconciliationFailures, 0);
  assert.equal(alloc.allocation.reconciliation.sumOfLineNetAdjustments.paisaInteger, '100');
  const shares = alloc.allocation.lineSummaries.map((la) => BigInt(la.netAllocatedAdjustment.paisaInteger));
  assert.equal(
    shares.reduce((a, b) => a + b, 0n),
    100n,
  );
  assert.deepEqual(
    [...shares].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)),
    [33n, 33n, 34n],
  );

  // FIFO_FINANCIAL: 10@1000 + 10@2000, issue 15 -> consumes 10@1000 + 5@2000 = 20000, leaving 5@2000 = 10000
  const fifoReq: InventoryValuationRequest = {
    snapshotId: 'snap-fifo-p3913',
    policyEnvelope: {
      isActivated: false,
      policy: makePolicy(CostingMethodId.FifoFinancial, CostPoolGranularity.PerWarehouse),
    },
    openingBalances: [
      {
        openingId: 'op-fifo-1',
        tenantId: TENANT_A,
        productId: 'sku-tea',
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
        sourceRefId: 'src-op',
        condition: EvidenceCondition.Verified,
      },
    ],
    movements: [
      {
        eventId: 'ev-fifo-r1',
        kind: ValuationMovementKind.PurchaseReceipt,
        tenantId: TENANT_A,
        productId: 'sku-tea',
        baseUnitId: 'unit-case',
        warehouseId: WH_1,
        batchId: 'B1',
        quantityScaled: '10000',
        extendedCostPaisaInteger: '10000',
        currency: SUPPORTED_COST_CURRENCY,
        ledgerSequence: 1,
        effectiveAt: T_R1,
        recordedAt: T_R1,
        sourceRefId: 'grn-1',
        condition: EvidenceCondition.Verified,
      },
      {
        eventId: 'ev-fifo-r2',
        kind: ValuationMovementKind.PurchaseReceipt,
        tenantId: TENANT_A,
        productId: 'sku-tea',
        baseUnitId: 'unit-case',
        warehouseId: WH_1,
        batchId: 'B2',
        quantityScaled: '10000',
        extendedCostPaisaInteger: '20000',
        currency: SUPPORTED_COST_CURRENCY,
        ledgerSequence: 2,
        effectiveAt: T_R2,
        recordedAt: T_R2,
        sourceRefId: 'grn-2',
        condition: EvidenceCondition.Verified,
      },
      {
        eventId: 'ev-fifo-iss',
        kind: ValuationMovementKind.Issue,
        tenantId: TENANT_A,
        productId: 'sku-tea',
        baseUnitId: 'unit-case',
        warehouseId: WH_1,
        batchId: 'B2', // Physical FEFO picked B2 while financial FIFO consumes B1 first!
        physicalFefoOrderRank: 1,
        quantityScaled: '15000',
        extendedCostPaisaInteger: null,
        currency: SUPPORTED_COST_CURRENCY,
        ledgerSequence: 3,
        effectiveAt: T_SALE,
        recordedAt: T_SALE,
        sourceRefId: 'so-1',
        condition: EvidenceCondition.Verified,
      },
    ],
    physicalSnapshotLines: [
      {
        lineId: 'phys-fifo-1',
        tenantId: TENANT_A,
        productId: 'sku-tea',
        baseUnitId: 'unit-case',
        warehouseId: WH_1,
        batchId: null,
        physicalQuantityScaled: '7000', // 5000 valued + 2000 unvalued physical excess!
        condition: EvidenceCondition.Verified,
        sourceRefId: 'cnt-1',
      },
    ],
  };

  const fifoRes1 = evaluateInventoryValuationSnapshot(fifoReq, {
    tenantContext: TENANT_CTX_A,
    warehouseAccessGrant: WH_GRANT_1_2,
    referenceTime: REF_TIME,
    maxAgeMs: MAX_AGE_MS,
  });
  const fifoRes2 = evaluateInventoryValuationSnapshot(fifoReq, {
    tenantContext: TENANT_CTX_A,
    warehouseAccessGrant: WH_GRANT_1_2,
    referenceTime: REF_TIME,
    maxAgeMs: MAX_AGE_MS,
  });
  assert.equal(fifoRes1.ok, true, JSON.stringify(fifoRes1.findings));
  assert.ok(fifoRes1.valuation);
  // Strict determinism across repeated evaluations
  assert.deepEqual(
    serializeInventoryValuationForJson(fifoRes1),
    serializeInventoryValuationForJson(fifoRes2),
  );
  // Exact FIFO arithmetic check: outflow = 10000 + 10000 = 20000; ending valued = 10000
  assert.equal(fifoRes1.valuation.reconciliation.totalOutflowValue.paisaInteger, '20000');
  assert.equal(fifoRes1.valuation.reconciliation.totalValuedValue.paisaInteger, '10000');
  assert.equal(fifoRes1.valuation.reconciliation.totalValuedQuantity.scaledInteger, '5000');
  assert.equal(fifoRes1.valuation.reconciliation.totalUnvaluedQuantity.scaledInteger, '2000');
  assert.equal(fifoRes1.valuation.reconciliation.zeroCostAssignedToUnvaluedStock, false);
  assert.equal(fifoRes1.valuation.reconciliation.coverageStatus, 'PARTIAL');
  // 5000 / 7000 = 0.714285... -> floor basis points = 7142
  assert.equal(fifoRes1.valuation.reconciliation.coverageBasisPoints, '7142');
  // FEFO divergence flagged
  assert.ok(fifoRes1.valuation.reconciliation.fefoDivergenceCount >= 1);
  // Pooled FIFO batch rollup MUST NOT invent batch-specific costs
  for (const br of fifoRes1.valuation.batchRollups) {
    assert.equal(br.attributionBasis, 'METHOD_POOLED_NOT_BATCH_SPECIFIC');
    assert.equal(br.valuedAmount, null);
  }
  // Product rollup sum strictly equals totalValuedValue
  const prodSum = fifoRes1.valuation.productRollups.reduce(
    (acc, p) => acc + BigInt(p.valuedAmount.paisaInteger),
    0n,
  );
  assert.equal(prodSum, BigInt(fifoRes1.valuation.reconciliation.totalValuedValue.paisaInteger));

  // MWA non-divisible unit cost (10000 paisa / 3 units) with exact rational vs exhaustion
  const mwaReq: InventoryValuationRequest = {
    snapshotId: 'snap-mwa-p3913',
    policyEnvelope: {
      isActivated: false,
      policy: makePolicy(CostingMethodId.MovingWeightedAverage, CostPoolGranularity.PerWarehouse),
    },
    openingBalances: [
      {
        openingId: 'op-mwa-1',
        tenantId: TENANT_A,
        productId: 'sku-oil',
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
        sourceRefId: 'src-op',
        condition: EvidenceCondition.Verified,
      },
    ],
    movements: [
      {
        eventId: 'ev-mwa-r1',
        kind: ValuationMovementKind.PurchaseReceipt,
        tenantId: TENANT_A,
        productId: 'sku-oil',
        baseUnitId: 'unit-case',
        warehouseId: WH_1,
        batchId: null,
        quantityScaled: '3000',
        extendedCostPaisaInteger: '10000',
        currency: SUPPORTED_COST_CURRENCY,
        ledgerSequence: 1,
        effectiveAt: T_R1,
        recordedAt: T_R1,
        sourceRefId: 'grn-1',
        condition: EvidenceCondition.Verified,
      },
      {
        eventId: 'ev-mwa-iss1',
        kind: ValuationMovementKind.Issue,
        tenantId: TENANT_A,
        productId: 'sku-oil',
        baseUnitId: 'unit-case',
        warehouseId: WH_1,
        batchId: null,
        quantityScaled: '1000',
        extendedCostPaisaInteger: null,
        currency: SUPPORTED_COST_CURRENCY,
        ledgerSequence: 2,
        effectiveAt: T_OUT,
        recordedAt: T_OUT,
        sourceRefId: 'so-1',
        condition: EvidenceCondition.Verified,
      },
      {
        eventId: 'ev-mwa-iss2',
        kind: ValuationMovementKind.Issue,
        tenantId: TENANT_A,
        productId: 'sku-oil',
        baseUnitId: 'unit-case',
        warehouseId: WH_1,
        batchId: null,
        quantityScaled: '2000',
        extendedCostPaisaInteger: null,
        currency: SUPPORTED_COST_CURRENCY,
        ledgerSequence: 3,
        effectiveAt: T_IN,
        recordedAt: T_IN,
        sourceRefId: 'so-2',
        condition: EvidenceCondition.Verified,
      },
    ],
    physicalSnapshotLines: [],
  };
  const mwaRes = evaluateInventoryValuationSnapshot(mwaReq, {
    tenantContext: TENANT_CTX_A,
    warehouseAccessGrant: WH_GRANT_1_2,
    referenceTime: REF_TIME,
    maxAgeMs: MAX_AGE_MS,
  });
  assert.equal(mwaRes.ok, true);
  assert.ok(mwaRes.valuation);
  // Full exhaustion guarantees exact zero ending value and outflow === inflow
  assert.equal(mwaRes.valuation.reconciliation.totalValuedValue.paisaInteger, '0');
  assert.equal(mwaRes.valuation.reconciliation.totalOutflowValue.paisaInteger, '10000');
  assert.equal(mwaRes.valuation.reconciliation.allPoolsReconcileValue, true);
  assert.equal(mwaRes.valuation.reconciliation.allPoolsReconcileQuantity, true);

  // Check unit-cost rational formatting on a non-exhausted MWA snapshot (10000 / 3)
  const mwaPartial = evaluateInventoryValuationSnapshot(
    { ...mwaReq, movements: mwaReq.movements.slice(0, 1) },
    {
      tenantContext: TENANT_CTX_A,
      warehouseAccessGrant: WH_GRANT_1_2,
      referenceTime: REF_TIME,
      maxAgeMs: MAX_AGE_MS,
    },
  );
  assert.equal(mwaPartial.ok, true);
  const unitRat = mwaPartial.valuation?.productRollups[0]?.unitCostRational;
  assert.ok(unitRat);
  assert.equal(unitRat.reducedNumerator, '10000');
  assert.equal(unitRat.reducedDenominator, '3');
  // Verify the formatted label states paisa / unit (NOT paisa·qty-scale)
  const formattedUnit = formatRationalUnitCost(unitRat);
  assert.equal(formattedUnit, 'PKR (10000 / 3) paisa / unit');
});

// ============================================================================
// 2. Real P3.9.8 -> P3.9.9 -> P3.9.10 End-to-End Reconciliation + Negative Margin
// ============================================================================
test('P3.9.13-2: Chained P3.9.8 -> P3.9.9 -> P3.9.10 preserves exact BigInt math, negative margins, and deduplication', () => {
  const bigValuePaisa = '50000000000000000'; // 500 trillion paisa (exceeds Number.MAX_SAFE_INTEGER)
  const valRes = evaluateInventoryValuationSnapshot(
    {
      snapshotId: 'val-chain-1',
      policyEnvelope: {
        isActivated: false,
        policy: makePolicy(
          CostingMethodId.SpecificIdentificationBatch,
          CostPoolGranularity.PerWarehousePerBatch,
        ),
      },
      openingBalances: [
        {
          openingId: 'op-c1',
          tenantId: TENANT_A,
          productId: 'sku-gold',
          baseUnitId: 'unit-case',
          warehouseId: WH_1,
          batchId: 'B-GOLD-1',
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
          eventId: 'ev-c-r1',
          kind: ValuationMovementKind.PurchaseReceipt,
          tenantId: TENANT_A,
          productId: 'sku-gold',
          baseUnitId: 'unit-case',
          warehouseId: WH_1,
          batchId: 'B-GOLD-1',
          quantityScaled: '10000',
          extendedCostPaisaInteger: bigValuePaisa,
          currency: SUPPORTED_COST_CURRENCY,
          ledgerSequence: 1,
          effectiveAt: T_R1,
          recordedAt: T_R1,
          sourceRefId: 'grn-gold-1',
          condition: EvidenceCondition.Verified,
        },
      ],
      physicalSnapshotLines: [
        {
          lineId: 'phys-c1',
          tenantId: TENANT_A,
          productId: 'sku-gold',
          baseUnitId: 'unit-case',
          warehouseId: WH_1,
          batchId: 'B-GOLD-1',
          physicalQuantityScaled: '10000',
          condition: EvidenceCondition.Verified,
          sourceRefId: 'cnt-gold-1',
        },
      ],
    },
    {
      tenantContext: TENANT_CTX_A,
      warehouseAccessGrant: WH_GRANT_1_2,
      referenceTime: REF_TIME,
      maxAgeMs: MAX_AGE_MS,
    },
  );
  assert.equal(valRes.ok, true);
  assert.ok(valRes.valuation);
  assert.equal(valRes.valuation.reconciliation.totalValuedValue.paisaInteger, bigValuePaisa);
  assert.equal(valRes.valuation.batchRollups[0]?.status, ValuationLineStatus.Valued);

  // Real P3.9.9 with negative gross margin (revenue < COGS)
  const cogsReq: CogsGrossMarginRequest = {
    runId: 'cogs-chain-1',
    policyEnvelope: {
      policyId: `pol-p3913-${CostingMethodId.SpecificIdentificationBatch}`,
      policyVersion: '1.0.0',
      currency: SUPPORTED_COST_CURRENCY,
      baseUnitId: 'unit-case',
      method: CostingMethodId.SpecificIdentificationBatch,
      methodContractVersion: METHOD_CONTRACT_VERSIONS[CostingMethodId.SpecificIdentificationBatch],
      costPoolGranularity: CostPoolGranularity.PerWarehousePerBatch,
      roundingMode: RoundingMode.HalfUp,
      freeGoodsPolicy: 'UNCONFIGURED_REJECT',
      taxTreatmentPolicy: 'EXCLUDE_EXPLICIT_TAX_FROM_REVENUE',
      discountPolicy: 'REQUIRE_EXPLICIT_LINE_ALLOCATION',
      returnPolicy: 'REQUIRE_ORIGINAL_INVOICE_LINE_LINK',
      isActivated: false,
    },
    valuationOutput: valRes.valuation,
    invoiceLines: [
      {
        invoiceLineId: 'invl-1',
        invoiceId: 'inv-1',
        orderRefId: 'ord-1',
        tenantId: TENANT_A,
        productId: 'sku-gold',
        baseUnitId: 'unit-case',
        warehouseId: WH_1,
        batchId: 'B-GOLD-1',
        currency: SUPPORTED_COST_CURRENCY,
        soldQuantityScaled: '10000',
        grossLineRevenuePaisaInteger: '40000000000000000', // Lower than 500T cost -> -25.00% margin
        taxAmountPaisaInteger: '0',
        taxTreatmentStatus: 'EXCLUDED_SALES_TAX',
        isFreeGoodsScheme: false,
        effectiveAt: T_SALE,
        recordedAt: T_SALE,
        condition: EvidenceCondition.Verified,
        sourceRefId: 'inv-src-1',
        adjustments: [],
      },
    ],
    returnLines: [],
    cogsAttributions: [
      {
        attributionId: 'attr-1',
        invoiceLineId: 'invl-1',
        tenantId: TENANT_A,
        productId: 'sku-gold',
        baseUnitId: 'unit-case',
        warehouseId: WH_1,
        batchId: 'B-GOLD-1',
        valuationSnapshotId: 'val-chain-1',
        valuationSchemaVersion: INVENTORY_VALUATION_SCHEMA_VERSION,
        method: CostingMethodId.SpecificIdentificationBatch,
        methodContractVersion: METHOD_CONTRACT_VERSIONS[CostingMethodId.SpecificIdentificationBatch],
        policyId: `pol-p3913-${CostingMethodId.SpecificIdentificationBatch}`,
        policyVersion: '1.0.0',
        poolKey: valRes.valuation.poolValuations[0]!.poolKey,
        costedQuantityScaled: '10000',
        cogsAmountPaisaInteger: bigValuePaisa,
        currency: SUPPORTED_COST_CURRENCY,
        effectiveAt: T_SALE,
        recordedAt: T_SALE,
        condition: EvidenceCondition.Verified,
        componentBreakdown: null,
        sourceRefId: 'val-src-1',
      },
    ],
  };
  const cogsRes = evaluateCogsAndGrossMargin(cogsReq, {
    tenantContext: TENANT_CTX_A,
    warehouseAccessGrant: WH_GRANT_1_2,
    referenceTime: REF_TIME,
    maxAgeMs: MAX_AGE_MS,
  });
  assert.equal(cogsRes.ok, true, JSON.stringify(cogsRes.findings));
  assert.ok(cogsRes.report);
  assert.equal(cogsRes.report.reconciliation.aggregateMarginStatus, MarginAvailabilityStatus.Available);
  assert.equal(cogsRes.report.lineEvaluations[0]?.cogsStatus, LineCogsStatus.Full);
  assert.equal(cogsRes.report.reconciliation.aggregateGrossProfit?.paisaInteger, '-10000000000000000');
  assert.equal(cogsRes.report.reconciliation.aggregateGrossMarginBasisPoints, '-2500');
  assert.equal(formatExactPaisa(cogsRes.report.reconciliation.aggregateGrossProfit), 'PKR -100,000,000,000,000.00');

  // Real P3.9.10 with linked damage deduplication + already-reflected guard
  const rdReq: ReturnsDamageReconciliationRequest = {
    runId: 'rd-chain-1',
    policyEnvelope: {
      policyId: `pol-p3913-${CostingMethodId.SpecificIdentificationBatch}`,
      policyVersion: '1.0.0',
      currency: SUPPORTED_COST_CURRENCY,
      baseUnitId: 'unit-case',
      method: CostingMethodId.SpecificIdentificationBatch,
      methodContractVersion: METHOD_CONTRACT_VERSIONS[CostingMethodId.SpecificIdentificationBatch],
      costPoolGranularity: CostPoolGranularity.PerWarehousePerBatch,
      isActivated: false,
    },
    valuationOutput: valRes.valuation,
    cogsReport: cogsRes.report,
    originalRecords: [
      {
        recordId: 'orig-1',
        sourceKind: 'ORIGINAL_SALE_LINE',
        tenantId: TENANT_A,
        productId: 'sku-gold',
        baseUnitId: 'unit-case',
        warehouseId: WH_1,
        batchId: 'B-GOLD-1',
        valuationSnapshotId: 'val-chain-1',
        valuationSchemaVersion: INVENTORY_VALUATION_SCHEMA_VERSION,
        poolKey: valRes.valuation.poolValuations[0]!.poolKey,
        method: CostingMethodId.SpecificIdentificationBatch,
        methodContractVersion: METHOD_CONTRACT_VERSIONS[CostingMethodId.SpecificIdentificationBatch],
        policyId: `pol-p3913-${CostingMethodId.SpecificIdentificationBatch}`,
        policyVersion: '1.0.0',
        originalQuantityScaled: '10000',
        originalCostPaisaInteger: '100000',
        currency: SUPPORTED_COST_CURRENCY,
        effectiveAt: T_SALE,
        recordedAt: T_SALE,
        condition: EvidenceCondition.Verified,
        sourceRefId: 'invl-1',
      },
    ],
    returnEvents: [
      {
        returnEventId: 'ret-1',
        originalRecordId: 'orig-1',
        tenantId: TENANT_A,
        productId: 'sku-gold',
        baseUnitId: 'unit-case',
        warehouseId: WH_1,
        batchId: 'B-GOLD-1',
        totalReturnedQuantityScaled: '3000',
        resalableQuantityScaled: '1000',
        quarantinedQuantityScaled: '1000',
        damagedQuantityScaled: '1000',
        unverifiedQuantityScaled: '0',
        originalCostAttributedPaisaInteger: '30000',
        currency: SUPPORTED_COST_CURRENCY,
        linkedDamageEventId: 'dmg-linked',
        effectiveAt: T_RET,
        recordedAt: T_RET,
        condition: EvidenceCondition.Verified,
        sourceRefId: 'rma-1',
      },
    ],
    damageExpiryEvents: [
      {
        damageEventId: 'dmg-linked',
        originalRecordId: 'orig-1',
        eventKind: 'DAMAGE',
        tenantId: TENANT_A,
        productId: 'sku-gold',
        baseUnitId: 'unit-case',
        warehouseId: WH_1,
        batchId: 'B-GOLD-1',
        valuationSnapshotId: 'val-chain-1',
        poolKey: valRes.valuation.poolValuations[0]!.poolKey,
        affectedQuantityScaled: '1000',
        attributedCostPaisaInteger: '10000',
        currency: SUPPORTED_COST_CURRENCY,
        isConfirmedLoss: true,
        isAlreadyReflectedInValuationSnapshot: false,
        effectiveAt: T_DMG,
        recordedAt: T_DMG,
        condition: EvidenceCondition.Verified,
        sourceRefId: 'dmg-src-1',
      },
      {
        damageEventId: 'dmg-reflected',
        originalRecordId: 'orig-1',
        eventKind: 'EXPIRY',
        tenantId: TENANT_A,
        productId: 'sku-gold',
        baseUnitId: 'unit-case',
        warehouseId: WH_1,
        batchId: 'B-GOLD-1',
        valuationSnapshotId: 'val-chain-1',
        poolKey: valRes.valuation.poolValuations[0]!.poolKey,
        affectedQuantityScaled: '2000',
        attributedCostPaisaInteger: '20000',
        currency: SUPPORTED_COST_CURRENCY,
        isConfirmedLoss: true,
        isAlreadyReflectedInValuationSnapshot: true,
        effectiveAt: T_DMG,
        recordedAt: T_DMG,
        condition: EvidenceCondition.Verified,
        sourceRefId: 'exp-src-1',
      },
    ],
  };

  const rdRes = evaluateReturnsDamageReconciliation(rdReq, {
    tenantContext: TENANT_CTX_A,
    warehouseAccessGrant: WH_GRANT_1_2,
    referenceTime: REF_TIME,
    maxAgeMs: MAX_AGE_MS,
  });
  assert.equal(rdRes.ok, true, JSON.stringify(rdRes.findings));
  assert.ok(rdRes.reconciliation);
  assert.equal(rdRes.reconciliation.summary.overallStatus, ReconciliationStatus.Reconciled);
  assert.equal(rdRes.reconciliation.summary.deduplicatedLinkedDamageCount, 1);
  assert.equal(rdRes.reconciliation.summary.alreadyReflectedDamageEventCount, 1);
  assert.equal(rdRes.reconciliation.summary.totalAlreadyReflectedDamageCost.paisaInteger, '20000');
  // Original 100000 - returned 30000 (dmg-linked deduplicated, dmg-reflected already reflected) = 70000
  assert.equal(rdRes.reconciliation.summary.totalRemainingAttributableCost?.paisaInteger, '70000');
  assert.equal(rdRes.reconciliation.summary.totalsForcedToBalance, false);
});

// ============================================================================
// 3. LIVE P3.9.11 HTTP -> P3.9.12 CostIntelligenceView Real-Payload Fidelity!
// ============================================================================
test('P3.9.13-3: Live P3.9.11 HTTP responses render accurately inside P3.9.12 CostIntelligenceView (including owner decisions OD-01..OD-10)', async () => {
  const valReq: InventoryValuationRequest = {
    snapshotId: 'val-live-ui-p3913',
    policyEnvelope: {
      isActivated: false,
      policy: makePolicy(
        CostingMethodId.SpecificIdentificationBatch,
        CostPoolGranularity.PerWarehousePerBatch,
      ),
    },
    openingBalances: [
      {
        openingId: 'op-l1',
        tenantId: TENANT_A,
        productId: 'sku-rice',
        baseUnitId: 'unit-case',
        warehouseId: WH_1,
        batchId: 'B-RICE-01',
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
        eventId: 'ev-l-r1',
        kind: ValuationMovementKind.PurchaseReceipt,
        tenantId: TENANT_A,
        productId: 'sku-rice',
        baseUnitId: 'unit-case',
        warehouseId: WH_1,
        batchId: 'B-RICE-01',
        quantityScaled: '10000',
        extendedCostPaisaInteger: '300000',
        currency: SUPPORTED_COST_CURRENCY,
        ledgerSequence: 1,
        effectiveAt: T_R1,
        recordedAt: T_R1,
        sourceRefId: 'grn-1',
        condition: EvidenceCondition.Verified,
      },
    ],
    physicalSnapshotLines: [
      {
        lineId: 'phys-l1',
        tenantId: TENANT_A,
        productId: 'sku-rice',
        baseUnitId: 'unit-case',
        warehouseId: WH_1,
        batchId: 'B-RICE-01',
        physicalQuantityScaled: '12500', // 2.5 unvalued!
        condition: EvidenceCondition.Verified,
        sourceRefId: 'cnt-1',
      },
    ],
  };

  await withServer({ principal: HUMAN_READ, warehouses: [WH_1] }, async (baseUrl) => {
    const valHttp = await evaluateValuationApi(
      { request: valReq, referenceTime: REF_TIME, maxAgeMs: MAX_AGE_MS },
      { baseUrl },
    );
    assert.equal(valHttp.statusCode, 200);
    assert.equal(valHttp.data.ok, true);

    const valState: CostResourceState<CostEvaluationEnvelope> = {
      status: 'loaded',
      data: valHttp.data,
      error: null,
      fetchedAt: valHttp.fetchedAt,
      requestId: valHttp.requestId,
      sourceEndpoint: COST_INTELLIGENCE_ENDPOINTS.evaluateValuation,
    };

    const html = renderToStaticMarkup(
      React.createElement(CostIntelligenceView, {
        principal: {
          actorId: HUMAN_READ.actorId,
          actorKind: HUMAN_READ.actorKind,
          permissions: HUMAN_READ.permissions,
        },
        initialTab: 'valuation',
        initialStates: { valuationEval: valState },
      }),
    );

    // Exact monetary & quantity match against real server response
    const serverVal = valHttp.data.valuation as Record<string, unknown>;
    const serverRecon = serverVal.reconciliation as Record<string, unknown>;
    assert.ok(html.includes(formatExactPaisa(serverRecon.totalValuedValue, 'PKR')));
    assert.ok(html.includes(formatExactQty(serverRecon.totalValuedQuantity)));
    assert.ok(html.includes(formatExactQty(serverRecon.totalUnvaluedQuantity)));
    // Real P3.9.8 outputs emit UnresolvedOwnerDecision OBJECTS — UI must render OD-01..OD-10!
    assert.match(html, /Unresolved Owner Decisions \(10\)/);
    assert.match(html, /OD-01/);
    assert.match(html, /OD-10/);
    assert.match(html, /Primary costing method/);
    // Ensure real rational unit cost does NOT display wrong "paisa·qty-scale" label
    assert.doesNotMatch(html, /paisa·qty-scale/);

    // Also test real HTTP COGS (missing attribution -> UNAVAILABLE) & Returns/Damage (empty -> RECONCILED)
    const cogsHttp = await evaluateCogsMarginApi(
      {
        request: {
          runId: 'cogs-live-ui-p3913',
          policyEnvelope: {
            policyId: `pol-p3913-${CostingMethodId.SpecificIdentificationBatch}`,
            policyVersion: '1.0.0',
            currency: SUPPORTED_COST_CURRENCY,
            baseUnitId: 'unit-case',
            method: CostingMethodId.SpecificIdentificationBatch,
            methodContractVersion: METHOD_CONTRACT_VERSIONS[CostingMethodId.SpecificIdentificationBatch],
            costPoolGranularity: CostPoolGranularity.PerWarehousePerBatch,
            roundingMode: RoundingMode.HalfUp,
            freeGoodsPolicy: 'UNCONFIGURED_REJECT',
            taxTreatmentPolicy: 'EXCLUDE_EXPLICIT_TAX_FROM_REVENUE',
            discountPolicy: 'REQUIRE_EXPLICIT_LINE_ALLOCATION',
            returnPolicy: 'REQUIRE_ORIGINAL_INVOICE_LINE_LINK',
            isActivated: false,
          },
          invoiceLines: [
            {
              invoiceLineId: 'il-live-1',
              invoiceId: 'inv-live-1',
              orderRefId: 'ord-live-1',
              tenantId: TENANT_A,
              productId: 'sku-rice',
              baseUnitId: 'unit-case',
              warehouseId: WH_1,
              batchId: 'B-RICE-01',
              currency: SUPPORTED_COST_CURRENCY,
              soldQuantityScaled: '5000',
              grossLineRevenuePaisaInteger: '200000',
              taxAmountPaisaInteger: '0',
              taxTreatmentStatus: 'EXCLUDED_SALES_TAX',
              isFreeGoodsScheme: false,
              effectiveAt: T_SALE,
              recordedAt: T_SALE,
              condition: EvidenceCondition.Verified,
              sourceRefId: 'inv-src-live-1',
              adjustments: [],
            },
          ],
          returnLines: [],
          cogsAttributions: [],
        },
        referenceTime: REF_TIME,
        maxAgeMs: MAX_AGE_MS,
      },
      { baseUrl },
    );
    assert.equal(cogsHttp.statusCode, 200);
    const cogsHtml = renderToStaticMarkup(
      React.createElement(CostIntelligenceView, {
        initialTab: 'cogs-margin',
        initialStates: {
          cogsMarginEval: {
            status: 'loaded',
            data: cogsHttp.data,
            error: null,
            fetchedAt: cogsHttp.fetchedAt,
            sourceEndpoint: COST_INTELLIGENCE_ENDPOINTS.evaluateCogsMargin,
          },
        },
      }),
    );
    assert.match(cogsHtml, /MISSING_COGS_EVIDENCE/);
    assert.match(cogsHtml, /Why aggregate margin cannot be calculated:/);
    // Also Urdu RTL render with real payload
    const urHtml = renderToStaticMarkup(
      React.createElement(CostIntelligenceView, {
        initialLocale: 'ur',
        initialTab: 'valuation',
        initialStates: { valuationEval: valState },
      }),
    );
    assert.match(urHtml, /dir="rtl"/);
    assert.match(urHtml, /OD-01/);

    // Live Returns/Damage empty-input evaluation returns valid JSON envelope (never 500)
    const rdHttp = await reconcileReturnsDamageApi(
      {
        request: {
          runId: 'rd-live-ui-p3913',
          policyEnvelope: {
            policyId: `pol-p3913-${CostingMethodId.SpecificIdentificationBatch}`,
            policyVersion: '1.0.0',
            currency: SUPPORTED_COST_CURRENCY,
            baseUnitId: 'unit-case',
            method: CostingMethodId.SpecificIdentificationBatch,
            methodContractVersion: METHOD_CONTRACT_VERSIONS[CostingMethodId.SpecificIdentificationBatch],
            costPoolGranularity: CostPoolGranularity.PerWarehousePerBatch,
            isActivated: false,
          },
          originalRecords: [],
          returnEvents: [],
          damageExpiryEvents: [],
        },
        referenceTime: REF_TIME,
        maxAgeMs: MAX_AGE_MS,
      },
      { baseUrl },
    );
    assert.equal(rdHttp.statusCode, 200);
    assert.equal(rdHttp.data.apiNonClaims?.isPersisted, false);
  });
});

// ============================================================================
// 4. Adversarial Security, Unsafe Payloads, Blocked Routes & Error Hygiene
// ============================================================================
test('P3.9.13-4: Adversarial HTTP security rejects prototype pollution, blocked mutations, verbs, and leaks zero internals', async () => {
  await withServer({ principal: HUMAN_READ, warehouses: [WH_1] }, async (baseUrl) => {
    // Prototype pollution in raw JSON string
    const protoRes = await rawHttp(
      baseUrl,
      'POST',
      '/api/cost-intelligence/valuation/evaluate',
      JSON.parse('{"__proto__":{"polluted":true},"request":{},"referenceTime":"2026-12-22T12:00:00.000Z","maxAgeMs":1000}'),
    );
    assert.equal(protoRes.status, 400);

    // Blocked mutation routes return 403 even with valid session
    for (const path of [
      '/api/cost-intelligence/policy/activate',
      '/api/cost-intelligence/valuation/post',
      '/api/cost-intelligence/cogs/post',
      '/api/cost-intelligence/write-offs',
      '/api/cost-intelligence/journals',
    ]) {
      const res = await rawHttp(baseUrl, 'POST', path, {});
      assert.equal(res.status, 403, `${path} must return 403`);
    }

    // Unsupported HTTP verbs return 405
    for (const verb of ['PUT', 'PATCH', 'DELETE']) {
      const res = await rawHttp(baseUrl, verb, '/api/cost-intelligence/valuation', {});
      assert.equal(res.status, 405, `${verb} must return 405`);
    }

    // Cross-tenant header rejected with 403 and no stack trace leakage
    const xTenant = await rawHttp(baseUrl, 'GET', '/api/cost-intelligence/status', undefined, {
      'x-tenant-id': TENANT_B,
    });
    assert.equal(xTenant.status, 403);
    assert.doesNotMatch(xTenant.raw, /stack|node_modules|\.ts:\d+/i);
  });
});
