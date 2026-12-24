/**
 * P3.8.12 — End-to-End Cross-Engine, Live `/api/intelligence`, and Dashboard
 * Reconciliation Test Suite.
 *
 * Feeds ACTUAL P3.8.2–P3.8.9 engine outputs through the real P3.8.10 HTTP
 * boundary (`createApiApp()` on ephemeral 127.0.0.1 ports) via
 * `intelligenceClient.ts`, then renders those exact API responses through
 * `<IntelligenceView />` (`renderToStaticMarkup`) and asserts exact value
 * fidelity with ZERO mock response shapes.
 */

import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createApiApp } from '../server/app.ts';
import { loadServerEnv } from '../server/config/env.ts';
import {
  ActorKind,
  BatchLifecycleStatus,
  ExpiryBoundaryPolicy,
  INVENTORY_PERMISSIONS,
  PLANNING_PERMISSIONS,
  QUANTITY_SCALE,
  WAREHOUSE_PERMISSIONS,
  asWarehouseId,
  type AuthPrincipal,
  type BatchId,
  type ProductId,
  type TenantId,
  type UnitId,
} from '../src/shared/index.ts';
import {
  DEMAND_INTELLIGENCE_SCHEMA_VERSION,
  DemandForecastMethod,
  DemandPeriodStatus,
  DemandRoundingMode,
} from '../src/shared/demandIntelligence.ts';
import {
  EvidenceAvailabilityState,
  INVENTORY_EVIDENCE_SCHEMA_VERSION,
  SupportedEvidenceCategory,
} from '../src/shared/inventoryEvidenceContracts.ts';
import { RoundingMode } from '../src/shared/money.ts';
import { EvidenceCondition } from '../src/shared/planningContracts.ts';
import type { P36AvailabilityAuthorityInput } from '../src/shared/stockHealthRisk.ts';
import { WarehouseLifecycleStatus } from '../src/shared/warehouse.ts';
import {
  InsightLifecycleReasonCode,
  type InsightSourceInput,
} from '../src/shared/insightLifecycle.ts';
import {
  IntelligenceApiError,
  deriveInsightIdentityApi,
  evaluateDeadStockExcessApi,
  evaluateDemandForecastApi,
  evaluateDemandProfileApi,
  evaluateExpiryRiskApi,
  evaluateInsightTransitionApi,
  evaluateRecommendationsApi,
  evaluateStockHealthApi,
  evaluateWarehouseIntelligenceApi,
  listInsights,
  listRecommendations,
  validateEvidenceApi,
  type IntelligenceEvaluationEnvelope,
  type IntelligenceResourceState,
} from '../src/services/intelligenceClient.ts';
import {
  formatExactQuantityValue,
  type IntelligencePrincipalSummary,
} from '../src/components/intelligence/intelligenceModel.ts';
import { IntelligenceView } from '../src/components/intelligence/IntelligenceView.tsx';

const TENANT_A = 'tenant-rec-alpha' as TenantId;
const WH_1 = asWarehouseId('wh-rec-north');
const WH_2 = asWarehouseId('wh-rec-south');
const PROD_1 = 'prod-rec-rice-5kg' as ProductId;
const UNIT_KG = 'unit-kg' as UnitId;
const BATCH_1 = 'BATCH-REC-001' as BatchId;
const REF_TIME = '2026-06-15T12:00:00.000Z';
const OBS_TIME = '2026-06-15T11:30:00.000Z';

const ALL_INTEL_PERMS = [
  INVENTORY_PERMISSIONS.READ,
  WAREHOUSE_PERMISSIONS.READ,
  PLANNING_PERMISSIONS.READ_REPLENISHMENT,
] as const;

const HUMAN_PRINCIPAL: AuthPrincipal = {
  actorId: 'user-rec-1',
  actorKind: ActorKind.HumanUser,
  tenantId: TENANT_A,
  roleIds: ['ops_reviewer'],
  permissions: [...ALL_INTEL_PERMS],
};

const AI_PRINCIPAL: AuthPrincipal = {
  actorId: 'agent-rec-1',
  actorKind: ActorKind.AiAgent,
  tenantId: TENANT_A,
  roleIds: ['manager'],
  permissions: [...ALL_INTEL_PERMS],
};

const UI_PRINCIPAL: IntelligencePrincipalSummary = {
  actorId: HUMAN_PRINCIPAL.actorId,
  actorKind: HUMAN_PRINCIPAL.actorKind,
  roleLabel: 'ops_reviewer',
  permissions: [...ALL_INTEL_PERMS],
};

function makeP36(
  warehouseId: typeof WH_1,
  qty: string,
  overrides: Partial<P36AvailabilityAuthorityInput> = {},
): P36AvailabilityAuthorityInput {
  return {
    ok: true,
    isReadOnly: true,
    executionAuthorized: false,
    mutatedState: false,
    tenantId: TENANT_A,
    warehouseId,
    productId: PROD_1,
    baseUnitId: UNIT_KG,
    availabilityBasis: 'physical_available',
    reservationSubtractedOnce: true,
    totalNetAvailableQty: qty,
    completeness: { isComplete: true, status: 'complete' },
    asOf: OBS_TIME,
    snapshotRefId: `p36-${warehouseId}-001`,
    ...overrides,
  };
}

function addDays(iso: string, offset: number): string {
  const [y, m, d] = iso.split('-').map((n) => Number.parseInt(n, 10));
  return new Date(Date.UTC(y, m - 1, d) + offset * 86_400_000).toISOString().slice(0, 10);
}

function makeDemandEvidencePayload(
  startDate: string,
  scaledValues: readonly (string | null)[],
  shuffle = false,
): Record<string, unknown> {
  const obs = scaledValues.map((val, idx) => {
    const dt = addDays(startDate, idx);
    if (val === null) {
      return {
        observationId: `obs-${idx + 1}`,
        tenantId: TENANT_A,
        productId: PROD_1,
        warehouseId: WH_1,
        baseUnitId: UNIT_KG,
        period: { startDate: dt, endDate: dt, timezone: 'UTC' },
        semanticType: 'caller_supplied_historical_demand',
        status: DemandPeriodStatus.Missing,
        quantity: null,
        source: null,
      };
    }
    return {
      observationId: `obs-${idx + 1}`,
      tenantId: TENANT_A,
      productId: PROD_1,
      warehouseId: WH_1,
      baseUnitId: UNIT_KG,
      period: { startDate: dt, endDate: dt, timezone: 'UTC' },
      semanticType: 'caller_supplied_historical_demand',
      status: val === '0' ? DemandPeriodStatus.ZeroDemand : DemandPeriodStatus.Observed,
      quantity: { scaledInteger: val, scale: QUANTITY_SCALE },
      source: {
        sourceRefId: `src-${idx + 1}`,
        sourceSystem: 'caller_history_export',
        sourceRevision: 'rev-1',
        tenantId: TENANT_A,
        observedAt: OBS_TIME,
        condition: EvidenceCondition.Verified,
      },
    };
  });

  return {
    schemaVersion: DEMAND_INTELLIGENCE_SCHEMA_VERSION,
    p382EvidenceSchemaVersion: INVENTORY_EVIDENCE_SCHEMA_VERSION,
    evidenceId: 'dmd-ev-rec-001',
    tenantId: TENANT_A,
    productId: PROD_1,
    warehouseId: WH_1,
    baseUnitId: UNIT_KG,
    observationWindow: {
      startDate,
      endDate: addDays(startDate, scaledValues.length - 1),
      timezone: 'UTC',
    },
    generatedAt: OBS_TIME,
    observations: shuffle ? [...obs].reverse() : obs,
  };
}

function makeLoadedState(
  endpoint: string,
  data: IntelligenceEvaluationEnvelope,
): IntelligenceResourceState<IntelligenceEvaluationEnvelope> {
  return {
    status: 'loaded',
    data,
    error: null,
    fetchedAt: REF_TIME,
    sourceEndpoint: endpoint,
  };
}

async function startServer() {
  const app = createApiApp(loadServerEnv({ NODE_ENV: 'test', PORT: '3000' }), {
    resolvePrincipal: async (req) => {
      const auth = req.header('authorization');
      if (auth === 'Bearer human') return HUMAN_PRINCIPAL;
      if (auth === 'Bearer ai') return AI_PRINCIPAL;
      return null;
    },
    resolveWarehouseAccess: async () => [WH_1, WH_2],
  });
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');
  return {
    baseUrl: `http://127.0.0.1:${addr.port}`,
    close: () =>
      new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve()))),
  };
}

// ---------------------------------------------------------------------------
// 1. Canonical NormalizedEvidenceQuantity Formatting (DEF-REC-01)
// ---------------------------------------------------------------------------

test('P3.8.12 DEF-REC-01: formatExactQuantityValue handles real NormalizedEvidenceQuantity without float loss', () => {
  assert.equal(
    formatExactQuantityValue(
      {
        scaledInteger: '9007199254740993125',
        scale: QUANTITY_SCALE,
        decimalString: '9007199254740993.125',
        isExplicitZero: false,
      },
      'kg',
    ),
    '9,007,199,254,740,993.125 kg',
  );
  assert.equal(
    formatExactQuantityValue(
      {
        scaledInteger: '0',
        scale: QUANTITY_SCALE,
        decimalString: '0.000',
        isExplicitZero: true,
      },
      'kg',
    ),
    '0 kg',
  );
  assert.equal(formatExactQuantityValue(null, 'kg'), 'Unavailable');
});

// ---------------------------------------------------------------------------
// 2. Live Cross-Engine → HTTP `/api/intelligence` → SSR UI Reconciliation
// ---------------------------------------------------------------------------

test('P3.8.12 end-to-end live API → real engine shapes → SSR UI reconciliation (DEF-REC-01..09)', async () => {
  const srv = await startServer();
  const opts = { baseUrl: srv.baseUrl, headers: { Authorization: 'Bearer human' } };

  try {
    // --- P3.8.2 Evidence validation (explicit zero vs missing vs not-applicable) ---
    const evRes = await validateEvidenceApi(
      {
        evidence: {
          schemaVersion: INVENTORY_EVIDENCE_SCHEMA_VERSION,
          snapshotId: 'snap-rec-001',
          tenantId: TENANT_A,
          productId: PROD_1,
          warehouseId: WH_1,
          isBatchTracked: false,
          generatedAt: OBS_TIME,
          entries: [
            {
              category: SupportedEvidenceCategory.AvailableQuantity,
              availability: EvidenceAvailabilityState.Present,
              value: { scaledInteger: '0', scale: QUANTITY_SCALE },
              source: {
                sourceRefId: 'src-soh-1',
                sourceSystem: 'stock_projection',
                sourceRevision: 'r1',
                tenantId: TENANT_A,
                observedAt: OBS_TIME,
                condition: EvidenceCondition.Verified,
              },
            },
            {
              category: SupportedEvidenceCategory.ReservedQuantity,
              availability: EvidenceAvailabilityState.Missing,
              value: null,
              source: null,
            },
            {
              category: SupportedEvidenceCategory.BatchExpiry,
              availability: EvidenceAvailabilityState.NotApplicable,
              value: null,
              source: null,
            },
          ],
        },
        referenceTime: REF_TIME,
        maxAgeMs: 3_600_000,
      },
      opts,
    );
    assert.equal(evRes.statusCode, 200);
    assert.equal(evRes.data.nonClaims?.isPersisted, false);
    const evQuality = evRes.data.quality as Record<string, unknown>;
    const evCompleteness = evQuality.completeness as Record<string, unknown>;
    const evFreshness = evQuality.freshness as Record<string, unknown>;
    assert.equal(evCompleteness.presentCount, 1);
    assert.equal(evCompleteness.missingCount, 1);
    assert.equal(typeof evFreshness.status, 'string');
    const evHtml = renderToStaticMarkup(
      React.createElement(IntelligenceView, {
        initialTab: 'overview',
        principal: UI_PRINCIPAL,
        initialStates: {
          evidenceValidate: makeLoadedState('/api/intelligence/evidence/validate', evRes.data),
        },
      }),
    );
    assert.match(evHtml, /Inventory Intelligence/);

    // --- P3.8.3 Demand Profile & Uncalibrated Forecast + Determinism under Shuffle ---
    // Days: 10, 0 (explicit zero), 20, null (missing), 30, 40, 20 => eligible 6 days, sum = 120.000, mean = 20.000
    const dmdPayload = makeDemandEvidencePayload('2026-06-08', [
      '10000',
      '0',
      '20000',
      null,
      '30000',
      '40000',
      '20000',
    ]);
    const dmdShuffled = makeDemandEvidencePayload(
      '2026-06-08',
      ['10000', '0', '20000', null, '30000', '40000', '20000'],
      true,
    );

    const profRes1 = await evaluateDemandProfileApi(
      { evidence: dmdPayload, referenceTime: REF_TIME },
      opts,
    );
    const profRes2 = await evaluateDemandProfileApi(
      { evidence: dmdShuffled, referenceTime: REF_TIME },
      opts,
    );
    assert.equal(profRes1.data.ok, true);
    assert.equal(profRes2.data.ok, true);
    assert.deepEqual(profRes1.data.profile, profRes2.data.profile, 'Demand profile must be identical regardless of observation order');

    const profileObj = profRes1.data.profile as Record<string, unknown>;
    const observedDemand = profileObj.observedDemand as Record<string, unknown>;
    assert.equal(
      (observedDemand.averageDailyDemand as Record<string, unknown>).scaledInteger,
      '20000',
    );
    assert.equal((profileObj.quality as Record<string, unknown>).explicitZeroDemandDays, 1);
    assert.equal((profileObj.quality as Record<string, unknown>).missingDays, 1);

    const demandHtml = renderToStaticMarkup(
      React.createElement(IntelligenceView, {
        initialTab: 'demand',
        principal: UI_PRINCIPAL,
        initialStates: {
          demandProfile: makeLoadedState('/api/intelligence/demand/profile', profRes1.data),
        },
      }),
    );
    assert.match(demandHtml, /20 unit-kg/, 'DEF-REC-02: real DemandProfile mean daily qty must render');
    assert.match(demandHtml, /dmd-ev-rec-001|p3\.8\.3\.v1/);

    const fcRes = await evaluateDemandForecastApi(
      {
        evidence: dmdPayload,
        policy: {
          method: DemandForecastMethod.SimpleMovingAverage,
          horizonDays: 5,
          windowSize: 3,
          minObservations: 3,
          roundingMode: DemandRoundingMode.HalfUp,
        },
        referenceTime: REF_TIME,
      },
      opts,
    );
    assert.equal(fcRes.data.ok, true);
    const fcObj = fcRes.data.forecast as Record<string, unknown>;
    assert.equal(fcObj.isForecast, true);
    assert.equal(fcObj.isStatisticallyValidated, false);
    assert.equal(fcObj.backtestStatus, 'NOT_BACKTESTED');
    assert.equal(fcObj.confidenceCalibration, 'NOT_CALIBRATED');

    // --- Security regression for DEF-REC-10: spoofing nonClaims.isPersisted=true MUST still 403 ---
    await assert.rejects(
      () =>
        evaluateStockHealthApi(
          {
            input: {
              assessmentId: 'sh-spoof-1',
              tenantId: TENANT_A,
              productId: PROD_1,
              warehouseId: WH_1,
              baseUnitId: UNIT_KG,
              p36AvailabilitySnapshot: makeP36(WH_1, '100000'),
              demandProfile: {
                ...(profRes1.data.profile as Record<string, unknown>),
                nonClaims: {
                  ...((profRes1.data.profile as Record<string, unknown>).nonClaims as Record<string, unknown>),
                  isPersisted: true,
                },
              },
            },
            referenceTime: REF_TIME,
          },
          opts,
        ),
      (err: unknown) =>
        err instanceof IntelligenceApiError &&
        err.statusCode === 403 &&
        err.reasonCode === 'PRIVILEGED_FIELD_FORBIDDEN',
    );

    // --- P3.8.4 Stock Health & Stockout Risk (factual zero + exact coverage math) ---
    const shZeroRes = await evaluateStockHealthApi(
      {
        input: {
          assessmentId: 'sh-zero-rec-1',
          tenantId: TENANT_A,
          productId: PROD_1,
          warehouseId: WH_1,
          baseUnitId: UNIT_KG,
          p36AvailabilitySnapshot: makeP36(WH_1, '0'),
          demandProfile: profRes1.data.profile,
          policy: {
            policyId: 'sh-pol-1',
            policyVersion: 'v1',
            criticalDaysThresholdScaled: '3000',
            lowDaysThresholdScaled: '7000',
            watchDaysThresholdScaled: '14000',
            roundingMode: DemandRoundingMode.HalfUp,
            maxAvailabilityAgeMs: 3_600_000,
          },
        },
        referenceTime: REF_TIME,
      },
      opts,
    );
    assert.equal(shZeroRes.data.ok, true);
    const shZeroAssess = shZeroRes.data.assessment as Record<string, unknown>;
    assert.equal(shZeroAssess.healthStatus, 'OUT_OF_STOCK');

    const shRes = await evaluateStockHealthApi(
      {
        input: {
          assessmentId: 'sh-low-rec-1',
          tenantId: TENANT_A,
          productId: PROD_1,
          warehouseId: WH_1,
          baseUnitId: UNIT_KG,
          p36AvailabilitySnapshot: makeP36(WH_1, '100000'), // 100.000 / 20.000 = 5.000 days (LOW)
          demandProfile: profRes1.data.profile,
          policy: {
            policyId: 'sh-pol-1',
            policyVersion: 'v1',
            criticalDaysThresholdScaled: '3000',
            lowDaysThresholdScaled: '7000',
            watchDaysThresholdScaled: '14000',
            roundingMode: DemandRoundingMode.HalfUp,
            maxAvailabilityAgeMs: 3_600_000,
          },
        },
        referenceTime: REF_TIME,
      },
      opts,
    );
    assert.equal(shRes.data.ok, true);
    const shAssess = shRes.data.assessment as Record<string, unknown>;
    assert.equal(
      ((shAssess.coverage as Record<string, unknown>).estimatedDaysOfCoverage as Record<string, unknown>)
        .decimalString,
      '5.000',
    );
    const shHtml = renderToStaticMarkup(
      React.createElement(IntelligenceView, {
        initialTab: 'stock-health',
        principal: UI_PRINCIPAL,
        initialStates: {
          stockHealth: makeLoadedState('/api/intelligence/stock-health/evaluate', shRes.data),
        },
      }),
    );
    assert.match(shHtml, /100 unit-kg/, 'DEF-REC-03: real available qty must render');
    assert.match(shHtml, /5\.000/, 'DEF-REC-03: real estimatedDaysOfCoverage must render');
    assert.match(shHtml, /2026-06-15T11:30:00\.000Z/, 'DEF-REC-08: real availabilityObservedAtUtc must render');

    // --- P3.8.5 Expiry & Batch Risk (same-day OnOrAfter boundary + real UI table) ---
    const expRes = await evaluateExpiryRiskApi(
      {
        input: {
          assessmentId: 'exp-rec-1',
          tenantId: TENANT_A,
          productId: PROD_1,
          warehouseId: WH_1,
          baseUnitId: UNIT_KG,
          evaluationDate: '2026-06-15',
          batches: [
            {
              batchId: BATCH_1,
              tenantId: TENANT_A,
              productId: PROD_1,
              warehouseId: WH_1,
              baseUnitId: UNIT_KG,
              lifecycleStatus: BatchLifecycleStatus.Active,
              expiryDate: '2026-06-15', // Boundary day -> expired under OnOrAfter
              source: {
                sourceRefId: 'src-exp-1',
                sourceSystem: 'batch_projection',
                sourceRevision: 'v1',
                tenantId: TENANT_A,
                observedAt: OBS_TIME,
                condition: EvidenceCondition.Verified,
              },
              quantityEvidence: {
                scaledInteger: '45500',
                scale: QUANTITY_SCALE,
                source: {
                  sourceRefId: 'src-bqty-1',
                  sourceSystem: 'batch_projection',
                  sourceRevision: 'v1',
                  tenantId: TENANT_A,
                  observedAt: OBS_TIME,
                  condition: EvidenceCondition.Verified,
                },
              },
            },
          ],
          policy: {
            policyId: 'exp-pol-rec',
            policyVersion: 'v1',
            expiryBoundaryPolicy: ExpiryBoundaryPolicy.OnOrAfter,
            nearExpiryThresholdDays: 30,
            criticalExpiryThresholdDays: 7,
            maxEvidenceAgeMs: 3_600_000,
          },
        },
        referenceTime: REF_TIME,
      },
      opts,
    );
    assert.equal(expRes.data.ok, true, JSON.stringify(expRes.data.findings));
    const expAssess = expRes.data.assessment as Record<string, unknown>;
    const expBatches = expAssess.batchAssessments as readonly Record<string, unknown>[];
    assert.equal((expBatches[0].shelfLife as Record<string, unknown>).isExpired, true);

    const expHtml = renderToStaticMarkup(
      React.createElement(IntelligenceView, {
        initialTab: 'expiry-risk',
        principal: UI_PRINCIPAL,
        initialStates: {
          expiryRisk: makeLoadedState('/api/intelligence/expiry-risk/evaluate', expRes.data),
        },
      }),
    );
    assert.match(expHtml, /BATCH-REC-001/);
    assert.match(expHtml, /2026-06-15/, 'DEF-REC-04: real shelfLife.expiryDate must render');
    assert.match(expHtml, /45\.5 unit-kg/, 'DEF-REC-04: real verifiedQuantity must render');
    assert.match(expHtml, /EXPIRED/, 'DEF-REC-04: real expiryStatus must render');

    // --- P3.8.6 Dead Stock & Excess (zero demand never inferred as dead stock + excess qty) ---
    const dsRes = await evaluateDeadStockExcessApi(
      {
        input: {
          assessmentId: 'ds-rec-1',
          tenantId: TENANT_A,
          productId: PROD_1,
          warehouseId: WH_1,
          baseUnitId: UNIT_KG,
          evaluationDate: '2026-06-15',
          p36AvailabilitySnapshot: makeP36(WH_1, '500000'), // 500.000 kg vs cap 200.000 => excess 300.000 kg
          demandProfile: profRes1.data.profile,
          policy: {
            policyId: 'ds-pol-rec',
            policyVersion: 'v1',
            deadStockInactivityThresholdDays: 90,
            slowMovingInactivityThresholdDays: 30,
            excessCoverageThresholdDaysScaled: '10000', // 10 days * 20 = 200 => excess 300
            excessQuantityCapScaled: '200000',
            roundingMode: DemandRoundingMode.HalfUp,
            maxEvidenceAgeMs: 3_600_000,
          },
        },
        referenceTime: REF_TIME,
      },
      opts,
    );
    assert.equal(dsRes.data.ok, true, JSON.stringify(dsRes.data.findings));
    const dsAssess = dsRes.data.assessment as Record<string, unknown>;
    assert.equal((dsAssess.deadStock as Record<string, unknown>).isAssumedDeadFromZeroDemand, false);
    assert.equal(
      ((dsAssess.excessInventory as Record<string, unknown>).estimatedExcessQuantity as Record<string, unknown>)
        .scaledInteger,
      '300000',
    );
    const dsHtml = renderToStaticMarkup(
      React.createElement(IntelligenceView, {
        initialTab: 'dead-stock',
        principal: UI_PRINCIPAL,
        initialStates: {
          deadStock: makeLoadedState('/api/intelligence/dead-stock-excess/evaluate', dsRes.data),
        },
      }),
    );
    assert.match(dsHtml, /300 unit-kg/, 'DEF-REC-05: real estimatedExcessQuantity must render');
    assert.match(dsHtml, /Dead · Slow · Excess/, 'DEF-REC-05: must show all 3 independent classifications');

    // --- P3.8.7 Warehouse Intelligence (determinism + real warehouseAssessments/slices UI) ---
    const whInput = (reverse: boolean) => {
      const entries = [
        {
          warehouseId: WH_1,
          tenantId: TENANT_A,
          lifecycleStatus: WarehouseLifecycleStatus.Active,
          evidenceAvailability: EvidenceAvailabilityState.Present,
          asOf: OBS_TIME,
          products: [
            {
              warehouseId: WH_1,
              productId: PROD_1,
              baseUnitId: UNIT_KG,
              scopeLevel: 'warehouse',
              p36AvailabilitySnapshot: makeP36(WH_1, '100000'),
              stockHealthAssessment: shRes.data.assessment,
            },
          ],
        },
        {
          warehouseId: WH_2,
          tenantId: TENANT_A,
          lifecycleStatus: WarehouseLifecycleStatus.Active,
          evidenceAvailability: EvidenceAvailabilityState.Present,
          asOf: OBS_TIME,
          products: [
            {
              warehouseId: WH_2,
              productId: PROD_1,
              baseUnitId: UNIT_KG,
              scopeLevel: 'warehouse',
              p36AvailabilitySnapshot: makeP36(WH_2, '25000'),
            },
          ],
        },
      ];
      return {
        assessmentId: 'whi-rec-1',
        tenantId: TENANT_A,
        warehouses: reverse ? [...entries].reverse() : entries,
        policy: {
          policyId: 'whi-pol-rec',
          policyVersion: 'v1',
          maxSingleWarehouseShareBps: 7000,
          maxSnapshotTimeSkewMs: 3_600_000,
          maxEvidenceAgeMs: 86_400_000,
          elevatedRiskProductCountThreshold: 2,
          roundingMode: DemandRoundingMode.HalfUp,
        },
      };
    };

    const whRes1 = await evaluateWarehouseIntelligenceApi(
      { input: whInput(false), referenceTime: REF_TIME },
      opts,
    );
    const whRes2 = await evaluateWarehouseIntelligenceApi(
      { input: whInput(true), referenceTime: REF_TIME },
      opts,
    );
    assert.equal(whRes1.data.ok, true, JSON.stringify(whRes1.data.findings));
    assert.equal(whRes2.data.ok, true);
    assert.deepEqual(whRes1.data.summary, whRes2.data.summary, 'Warehouse summary must be identical regardless of input order');

    const whSummary = whRes1.data.summary as Record<string, unknown>;
    const whDist = (whSummary.distributionAssessments as readonly Record<string, unknown>[])[0];
    assert.equal(whDist.maxWarehouseShareBps, 8000);
    const sliceSum = (whDist.slices as readonly Record<string, unknown>[]).reduce(
      (acc, s) => acc + Number(s.shareBps),
      0,
    );
    assert.equal(sliceSum, 10000);

    const whHtml = renderToStaticMarkup(
      React.createElement(IntelligenceView, {
        initialTab: 'warehouses',
        principal: UI_PRINCIPAL,
        initialStates: {
          warehouse: makeLoadedState('/api/intelligence/warehouse/evaluate', whRes1.data),
        },
      }),
    );
    assert.match(whHtml, /wh-rec-north/, 'DEF-REC-06: real warehouseAssessments row must render');
    assert.match(whHtml, /80%/, 'DEF-REC-06: real distribution maxWarehouseShareBps must render');
    assert.match(whHtml, /Stock Distribution Slices/, 'DEF-REC-06: real distribution slices must render');
    assert.match(whHtml, /100 unit-kg/);
    assert.match(whHtml, /25 unit-kg/);

    // --- P3.8.8 Recommendations & Verified BigInt Paisa Exposure ---
    const recRes = await evaluateRecommendationsApi(
      {
        input: {
          assessmentId: 'rec-rec-1',
          tenantId: TENANT_A,
          stockHealthAssessments: [shRes.data.assessment],
          expiryRiskAssessments: [expRes.data.assessment],
          verifiedValuations: [
            {
              valuationId: 'val-rec-001',
              tenantId: TENANT_A,
              productId: PROD_1,
              warehouseId: WH_1,
              baseUnitId: UNIT_KG,
              currency: 'PKR',
              valuationBasis: 'unit_cost',
              unitCostPaisa: '25050', // PKR 250.50 / kg
              sourceRefId: 'val-rec-001',
              sourceSystem: 'caller_verified_cost_evidence',
              observedAt: OBS_TIME,
              condition: EvidenceCondition.Verified,
            },
          ],
          policy: {
            policyId: 'rec-pol-rec',
            policyVersion: 'v1',
            allowFinancialImpactCalculation: true,
            allowNonCalibratedForecastRecommendations: false,
            maxEvidenceAgeMs: 86_400_000,
            financialRoundingMode: RoundingMode.HalfUp,
            priorityWeights: {
              criticalSeverityWeight: 80,
              highSeverityWeight: 60,
              mediumSeverityWeight: 40,
              lowSeverityWeight: 20,
              expiryRiskBonus: 20,
              stockoutRiskBonus: 15,
              distributionImbalanceBonus: 10,
              deadOrExcessBonus: 5,
            },
            priorityThresholds: {
              p1CriticalMinScore: 90,
              p2HighMinScore: 70,
              p3MediumMinScore: 45,
            },
          },
        },
        referenceTime: REF_TIME,
      },
      opts,
    );
    assert.equal(recRes.data.ok, true, JSON.stringify(recRes.data.findings));
    const recAssess = recRes.data.assessment as Record<string, unknown>;
    const recs = recAssess.recommendations as readonly Record<string, unknown>[];
    assert.ok(recs.length >= 1);
    for (const r of recs) {
      assert.equal(r.isExecutable, false);
      assert.equal(r.requiresHumanApproval, true);
    }

    const recHtml = renderToStaticMarkup(
      React.createElement(IntelligenceView, {
        initialTab: 'recommendations',
        principal: UI_PRINCIPAL,
        initialStates: {
          recommendations: makeLoadedState('/api/intelligence/recommendations/evaluate', recRes.data),
        },
      }),
    );
    // 45.5 kg * PKR 250.50 = PKR 11,397.75 (expiry batch) or 100 kg * 250.50 = PKR 25,050 (stock health)
    assert.match(recHtml, /PKR\s+(11,397\.75|25,050)/, 'DEF-REC-07: real VERIFIED_EXPOSURE_CALCULATED paisa exposure must render');
    assert.match(recHtml, /(45\.5|100) unit-kg/, 'DEF-REC-07: real impact.operationalImpact.quantityAtRisk must render');

    // --- P3.8.9 Insight Lifecycle Identity & Fail-Closed Transition Dry-Run ---
    const src: InsightSourceInput = {
      sourceDomain: 'p384_stock_health',
      sourceAssessmentId: String(shAssess.assessmentId),
      sourceSchemaVersion: 'p3.8.4.v1',
      sourceAlgorithmVersion: 'stock-health-risk-v1',
      actionType: 'REVIEW_STOCKOUT_RISK',
      category: 'stock_health',
      tenantId: TENANT_A,
      productId: PROD_1,
      warehouseId: WH_1,
      batchIds: [],
      severity: 'HIGH',
      priority: 'P2_HIGH',
      dataQualityStatus: 'VALID',
      evidenceConfidence: 'HIGH',
      isForecastBased: false,
      isForecastCalibrated: false,
      title: 'Low stock coverage',
      rationale: 'Coverage at 5.000 days',
      evidenceRefs: [
        {
          sourceDomain: 'p384_stock_health',
          sourceAssessmentId: String(shAssess.assessmentId),
          sourceSchemaVersion: 'p3.8.4.v1',
          sourceAlgorithmVersion: 'stock-health-risk-v1',
          tenantId: TENANT_A,
          productId: PROD_1,
          warehouseId: WH_1,
          batchId: null,
          sourceFindingCodes: [],
          sourceRefIds: ['p36-wh-rec-north-001'],
          dataQualityStatus: 'VALID',
          evidenceConfidence: 'HIGH',
          isForecastBased: false,
          isForecastCalibrated: false,
          observedAt: OBS_TIME,
        },
      ],
    };
    const id1 = await deriveInsightIdentityApi({ source: src, evaluationTime: REF_TIME }, opts);
    const id2 = await deriveInsightIdentityApi({ source: src, evaluationTime: REF_TIME }, opts);
    assert.equal(id1.data.ok, true);
    assert.equal(id1.data.insightId, id2.data.insightId, 'Identity derivation must be deterministic');

    const lcHtml = renderToStaticMarkup(
      React.createElement(IntelligenceView, {
        initialTab: 'lifecycle',
        principal: UI_PRINCIPAL,
        initialStates: {
          lifecycleIdentity: makeLoadedState('/api/intelligence/lifecycle/identity', id1.data),
        },
      }),
    );
    assert.match(lcHtml, /DERIVED/, 'DEF-REC-09: identity result must display DERIVED rather than Unavailable');

    // Transition dry-run fails closed with ILC_AUTHORIZATION_CONTEXT_UNAVAILABLE for human
    const trHuman = await evaluateInsightTransitionApi(
      { record: {}, request: {}, expirationPolicy: {} },
      opts,
    );
    assert.equal(trHuman.data.ok, false);
    assert.equal(
      trHuman.data.reasonCode === InsightLifecycleReasonCode.MalformedInput ||
        trHuman.data.reasonCode === InsightLifecycleReasonCode.AuthorizationContextUnavailable,
      true,
    );

    // AI actor strictly blocked at HTTP boundary (403 AI_EXECUTION_DENIED)
    await assert.rejects(
      () =>
        evaluateInsightTransitionApi(
          { record: {}, request: {}, expirationPolicy: {} },
          { baseUrl: srv.baseUrl, headers: { Authorization: 'Bearer ai' } },
        ),
      (err: unknown) =>
        err instanceof IntelligenceApiError &&
        err.statusCode === 403 &&
        err.reasonCode === 'AI_EXECUTION_DENIED',
    );

    // Persistent reads remain honestly 501
    await assert.rejects(
      () => listInsights({ limit: 10 }, opts),
      (err: unknown) =>
        err instanceof IntelligenceApiError &&
        err.statusCode === 501 &&
        err.reasonCode === 'AUTHORITATIVE_SOURCE_UNAVAILABLE',
    );
    await assert.rejects(
      () => listRecommendations({ limit: 10 }, opts),
      (err: unknown) =>
        err instanceof IntelligenceApiError &&
        err.statusCode === 501 &&
        err.reasonCode === 'AUTHORITATIVE_SOURCE_UNAVAILABLE',
    );
  } finally {
    await srv.close();
  }
});
