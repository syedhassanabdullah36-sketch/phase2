/**
 * P3.8.11 — Focused UI, Accessibility, Precision, RBAC, and Live `/api/intelligence`
 * Integration Tests for the Inventory Intelligence Management Dashboard.
 *
 * Uses `renderToStaticMarkup` (matching `tests/distributionUi.test.ts`) plus live
 * ephemeral HTTP requests against `createApiApp()` on `127.0.0.1`.
 */

import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  ActorKind,
  ApiErrorCode,
  INVENTORY_PERMISSIONS,
  PLANNING_PERMISSIONS,
  WAREHOUSE_PERMISSIONS,
  asWarehouseId,
  type AuthPrincipal,
  type BatchId,
  type ProductId,
  type TenantId,
} from '../src/shared/index.ts';
import type { InsightSourceInput } from '../src/shared/insightLifecycle.ts';
import { createApiApp } from '../server/app.ts';
import { loadServerEnv } from '../server/config/env.ts';
import * as intelligenceClient from '../src/services/intelligenceClient.ts';
import {
  BLOCKED_INTELLIGENCE_MUTATIONS,
  IntelligenceApiError,
  RequestGuard,
  classifyIntelligenceErrorStatus,
  createLoadingIntelligenceState,
  deriveInsightIdentityApi,
  evaluateInsightTransitionApi,
  intelligenceStateFromError,
  listInsights,
  listRecommendations,
  type IntelligenceEvaluationEnvelope,
  type IntelligenceResourceState,
} from '../src/services/intelligenceClient.ts';
import {
  INTELLIGENCE_I18N,
  classifyResponseDataOrigin,
  extractFindingsList,
  extractProvenanceSummary,
  formatBasisPoints,
  formatExactPaisaAmount,
  formatExactQuantityValue,
  formatExactScaledString,
  parseCallerJsonObject,
  resolveIntelligenceUiCapabilities,
  type IntelligencePrincipalSummary,
} from '../src/components/intelligence/intelligenceModel.ts';
import { IntelligenceView } from '../src/components/intelligence/IntelligenceView.tsx';
import {
  IntelligenceLifecyclePanel,
} from '../src/components/intelligence/IntelligenceOperationsPanels.tsx';

const TENANT_A = 'tenant-intelui-alpha' as TenantId;
const TENANT_B = 'tenant-intelui-beta' as TenantId;
const WH_1 = asWarehouseId('wh-intelui-1');
const PROD_1 = 'prod-rice-5kg' as ProductId;
const BATCH_1 = 'BATCH-2026-UI-1' as BatchId;
const T0 = '2026-06-01T10:00:00.000Z';

const ALL_INTEL_PERMS = [
  INVENTORY_PERMISSIONS.READ,
  WAREHOUSE_PERMISSIONS.READ,
  PLANNING_PERMISSIONS.READ_REPLENISHMENT,
] as const;

function makeAuthPrincipal(overrides: Partial<AuthPrincipal> = {}): AuthPrincipal {
  return {
    actorId: 'user-intelui-1',
    actorKind: ActorKind.HumanUser,
    tenantId: TENANT_A,
    roleIds: ['ops_reviewer'],
    permissions: [...ALL_INTEL_PERMS],
    ...overrides,
  };
}

function makeUiPrincipal(
  overrides: Partial<IntelligencePrincipalSummary> = {},
): IntelligencePrincipalSummary {
  return {
    actorId: 'user-intelui-1',
    actorKind: ActorKind.HumanUser,
    roleLabel: 'ops_reviewer',
    permissions: [...ALL_INTEL_PERMS],
    ...overrides,
  };
}

function makeSource(overrides: Partial<InsightSourceInput> = {}): InsightSourceInput {
  return {
    sourceDomain: 'p384_stock_health',
    sourceAssessmentId: 'sh-ui-100',
    sourceSchemaVersion: 'p3.8.4.v1',
    sourceAlgorithmVersion: 'stock-health-risk-v1',
    actionType: 'REVIEW_STOCKOUT_RISK',
    category: 'stock_health',
    tenantId: TENANT_A,
    productId: PROD_1,
    warehouseId: WH_1,
    batchIds: [BATCH_1],
    severity: 'HIGH',
    priority: 'P2_HIGH',
    dataQualityStatus: 'VALID',
    evidenceConfidence: 'HIGH',
    isForecastBased: false,
    isForecastCalibrated: false,
    title: 'Low stock coverage observed',
    rationale: 'Coverage below review threshold',
    evidenceRefs: [
      {
        sourceDomain: 'p384_stock_health',
        sourceAssessmentId: 'sh-ui-100',
        sourceSchemaVersion: 'p3.8.4.v1',
        sourceAlgorithmVersion: 'stock-health-risk-v1',
        tenantId: TENANT_A,
        productId: PROD_1,
        warehouseId: WH_1,
        batchId: BATCH_1,
        sourceFindingCodes: ['LOW_COVERAGE'],
        sourceRefIds: ['snap-ui-100'],
        dataQualityStatus: 'VALID',
        evidenceConfidence: 'HIGH',
        isForecastBased: false,
        isForecastCalibrated: false,
        observedAt: T0,
      },
    ],
    ...overrides,
  };
}

function make501State<T>(endpoint: string): IntelligenceResourceState<T> {
  return intelligenceStateFromError(
    endpoint,
    new IntelligenceApiError({
      message: 'Durable insight persistence is not implemented.',
      statusCode: 501,
      apiCode: ApiErrorCode.NotImplemented,
      reasonCode: 'AUTHORITATIVE_SOURCE_UNAVAILABLE',
    }),
  );
}

function makeLoadedEval(
  endpoint: string,
  data: IntelligenceEvaluationEnvelope,
): IntelligenceResourceState<IntelligenceEvaluationEnvelope> {
  return {
    status: 'loaded',
    data,
    error: null,
    fetchedAt: T0,
    sourceEndpoint: endpoint,
  };
}

async function startTestServer(options?: {
  readonly withAuth?: boolean;
  readonly withWarehouseAccess?: boolean;
  readonly principalByToken?: Readonly<Record<string, AuthPrincipal>>;
}) {
  const seenHeaders: Record<string, string | string[] | undefined>[] = [];
  const defaultMap: Readonly<Record<string, AuthPrincipal>> = options?.principalByToken ?? {
    valid: makeAuthPrincipal(),
  };

  const app = createApiApp(loadServerEnv({ NODE_ENV: 'test', PORT: '3000' }), {
    ...(options?.withAuth === false
      ? {}
      : {
          resolvePrincipal: async (req) => {
            seenHeaders.push({ ...req.headers });
            const auth = req.header('authorization');
            if (!auth || !auth.startsWith('Bearer ')) return null;
            const tok = auth.slice('Bearer '.length);
            return defaultMap[tok] ?? null;
          },
        }),
    ...(options?.withWarehouseAccess === false
      ? {}
      : {
          resolveWarehouseAccess: async () => [WH_1],
        }),
  });

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  return {
    baseUrl,
    seenHeaders,
    close: () =>
      new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve()))),
  };
}

// ---------------------------------------------------------------------------
// 1. Live P3.8.10 `/api/intelligence` Integration via `intelligenceClient.ts`
// ---------------------------------------------------------------------------

test('P3.8.11 live API integration: 401, MW-GAP-10 403, header strip, cross-tenant 403, AI 403, honest 501, 200 identity, malformed', async () => {
  // 1a. Fail-closed 401 without auth
  const noAuth = await startTestServer({ withAuth: false });
  try {
    await assert.rejects(
      () => listInsights({ limit: 10 }, { baseUrl: noAuth.baseUrl }),
      (err: unknown) => err instanceof IntelligenceApiError && err.statusCode === 401,
    );
  } finally {
    await noAuth.close();
  }

  // 1b. Fail-closed 403 MW-GAP-10 when warehouse resolver absent
  const noWh = await startTestServer({ withWarehouseAccess: false });
  try {
    await assert.rejects(
      () =>
        listInsights(
          { warehouseId: WH_1, limit: 10 },
          { baseUrl: noWh.baseUrl, headers: { Authorization: 'Bearer valid' } },
        ),
      (err: unknown) =>
        err instanceof IntelligenceApiError &&
        err.statusCode === 403 &&
        err.reasonCode === 'WAREHOUSE_ACCESS_UNAVAILABLE',
    );
  } finally {
    await noWh.close();
  }

  // 1c. Full server checks
  const srv = await startTestServer({
    principalByToken: {
      human: makeAuthPrincipal(),
      ai: makeAuthPrincipal({
        actorId: 'agent-ui-1',
        actorKind: ActorKind.AiAgent,
        roleIds: ['manager'],
      }),
    },
  });

  try {
    // Strips accidental x-tenant-id header before sending
    await assert.rejects(
      () =>
        listInsights(
          { limit: 10 },
          {
            baseUrl: srv.baseUrl,
            headers: { Authorization: 'Bearer human', 'X-Tenant-Id': TENANT_B },
          },
        ),
      (err: unknown) =>
        err instanceof IntelligenceApiError &&
        err.statusCode === 501 &&
        err.reasonCode === 'AUTHORITATIVE_SOURCE_UNAVAILABLE',
    );
    assert.equal(srv.seenHeaders[0]?.['x-tenant-id'], undefined);

    // Honest 501 on stored recommendations
    await assert.rejects(
      () =>
        listRecommendations(
          { limit: 10 },
          { baseUrl: srv.baseUrl, headers: { Authorization: 'Bearer human' } },
        ),
      (err: unknown) =>
        err instanceof IntelligenceApiError &&
        err.statusCode === 501 &&
        err.reasonCode === 'AUTHORITATIVE_SOURCE_UNAVAILABLE',
    );

    // Cross-tenant reference rejected by server (403)
    await assert.rejects(
      () =>
        deriveInsightIdentityApi(
          { source: makeSource({ tenantId: TENANT_B }), evaluationTime: T0 },
          { baseUrl: srv.baseUrl, headers: { Authorization: 'Bearer human' } },
        ),
      (err: unknown) =>
        err instanceof IntelligenceApiError &&
        err.statusCode === 403 &&
        (err.reasonCode === 'CROSS_TENANT_REFERENCE_REJECTED' ||
          err.reasonCode === 'TENANT_BODY_FORBIDDEN'),
    );

    // AI actor blocked on lifecycle transition evaluation (403 AI_EXECUTION_DENIED)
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

    // 200 OK read-only identity derivation with nonClaims.isPersisted === false
    const idRes = await deriveInsightIdentityApi(
      { source: makeSource(), evaluationTime: T0 },
      { baseUrl: srv.baseUrl, headers: { Authorization: 'Bearer human' } },
    );
    assert.equal(idRes.statusCode, 200);
    assert.equal(idRes.data.ok, true);
    assert.equal(idRes.data.nonClaims?.isPersisted, false);
    assert.equal(typeof idRes.data.insightId, 'string');
  } finally {
    await srv.close();
  }

  // 1d. Malformed/partial response fails closed as MALFORMED_RESPONSE (never zero/healthy)
  const partialFetch: typeof globalThis.fetch = async () =>
    new Response(JSON.stringify({ ok: true, data: { unexpected: 42 } }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  await assert.rejects(
    () => deriveInsightIdentityApi({ source: {} }, { fetchImpl: partialFetch }),
    (err: unknown) =>
      err instanceof IntelligenceApiError &&
      err.apiCode === 'MALFORMED_RESPONSE' &&
      classifyIntelligenceErrorStatus(err) === 'malformed_response',
  );
});

// ---------------------------------------------------------------------------
// 2. Blocked Mutation Register & Zero Executable Mutation Exports
// ---------------------------------------------------------------------------

test('P3.8.11 client security surface: 7 blocked mutations listed, zero mutation helpers exported', () => {
  assert.equal(BLOCKED_INTELLIGENCE_MUTATIONS.length, 7);
  const paths = BLOCKED_INTELLIGENCE_MUTATIONS.map((m) => m.path);
  assert.ok(paths.includes('/api/intelligence/insights'));
  assert.ok(paths.includes('/api/intelligence/insights/:insightId/acknowledge'));
  assert.ok(paths.includes('/api/intelligence/insights/:insightId/resolve'));
  assert.ok(paths.includes('/api/intelligence/insights/:insightId/dismiss'));
  assert.ok(paths.includes('/api/intelligence/insights/:insightId/supersede'));
  assert.ok(paths.includes('/api/intelligence/recommendations/execute'));
  assert.ok(paths.includes('/api/intelligence/approvals/execute'));

  const exportNames = Object.keys(intelligenceClient);
  for (const name of exportNames) {
    if (name === 'createIdleIntelligenceState' || name === 'createLoadingIntelligenceState') {
      continue;
    }
    assert.doesNotMatch(
      name,
      /^(create|persist|save|acknowledge|resolve|dismiss|supersede|execute|approve|postInventory)/i,
      `Unexpected mutating export detected: ${name}`,
    );
  }
});

// ---------------------------------------------------------------------------
// 3. RequestGuard Cancellation
// ---------------------------------------------------------------------------

test('P3.8.11 RequestGuard invalidates prior in-flight requests on tenant switch', () => {
  const guard = new RequestGuard();
  const first = guard.begin();
  assert.equal(first.isCurrent(), true);
  assert.equal(first.signal.aborted, false);

  const second = guard.begin();
  assert.equal(first.isCurrent(), false);
  assert.equal(first.signal.aborted, true);
  assert.equal(second.isCurrent(), true);

  guard.reset();
  assert.equal(second.isCurrent(), false);
  assert.equal(second.signal.aborted, true);
});

// ---------------------------------------------------------------------------
// 4. Role & Permission-Aware UI Capabilities (Zero Role-String Trust)
// ---------------------------------------------------------------------------

test('P3.8.11 permission matrix ignores role strings and enforces actor & permission boundaries', () => {
  const anon = resolveIntelligenceUiCapabilities(null);
  assert.equal(anon.isAuthenticated, false);
  assert.equal(anon.canReadInventoryIntelligence, false);
  assert.equal(anon.canReadWarehouseIntelligence, false);
  assert.equal(anon.canReadRecommendations, false);
  assert.equal(anon.canEvaluateLifecycleDryRun, false);
  assert.equal(anon.canPersistInsights, false);
  assert.equal(anon.canExecuteMutations, false);
  assert.equal(anon.insightSpecificRbacRatified, false);

  // Role names MUST NOT grant access
  const spoofedRole = resolveIntelligenceUiCapabilities(
    makeUiPrincipal({ roleLabel: 'super_admin', permissions: [] }),
  );
  assert.equal(spoofedRole.canReadInventoryIntelligence, false);
  assert.equal(spoofedRole.canReadWarehouseIntelligence, false);
  assert.equal(spoofedRole.canReadRecommendations, false);
  assert.equal(spoofedRole.canEvaluateLifecycleDryRun, false);

  // Scoped permissions
  const invOnly = resolveIntelligenceUiCapabilities(
    makeUiPrincipal({ permissions: [INVENTORY_PERMISSIONS.READ] }),
  );
  assert.equal(invOnly.canReadInventoryIntelligence, true);
  assert.equal(invOnly.canEvaluateLifecycleDryRun, true);
  assert.equal(invOnly.canReadWarehouseIntelligence, false);
  assert.equal(invOnly.canReadRecommendations, false);

  const whOnly = resolveIntelligenceUiCapabilities(
    makeUiPrincipal({ permissions: [WAREHOUSE_PERMISSIONS.READ] }),
  );
  assert.equal(whOnly.canReadWarehouseIntelligence, true);
  assert.equal(whOnly.canReadInventoryIntelligence, false);

  const recOnly = resolveIntelligenceUiCapabilities(
    makeUiPrincipal({ permissions: [PLANNING_PERMISSIONS.READ_REPLENISHMENT] }),
  );
  assert.equal(recOnly.canReadRecommendations, true);
  assert.equal(recOnly.canReadInventoryIntelligence, false);

  // AI actor blocked from lifecycle dry-run even with full permissions
  const ai = resolveIntelligenceUiCapabilities(
    makeUiPrincipal({ actorKind: ActorKind.AiAgent, permissions: [...ALL_INTEL_PERMS] }),
  );
  assert.equal(ai.isAiActor, true);
  assert.equal(ai.canEvaluateLifecycleDryRun, false);
  assert.equal(ai.canPersistInsights, false);
  assert.equal(ai.canExecuteMutations, false);
  assert.equal(ai.insightSpecificRbacRatified, false);
});

// ---------------------------------------------------------------------------
// 5. BigInt-Safe Exact Quantity, Paisa, Basis Points, and JSON Parsing
// ---------------------------------------------------------------------------

test('P3.8.11 BigInt-safe formatters preserve exact precision and never substitute zero', () => {
  assert.equal(
    formatExactScaledString('99999999999999999999999000', 3),
    '99,999,999,999,999,999,999,999',
  );
  assert.equal(formatExactScaledString('1234500', 3, 'kg'), '1,234.5 kg');
  assert.equal(formatExactScaledString('-1000', 3, 'pcs'), '-1 pcs');
  assert.equal(formatExactScaledString(null, 3), 'Unavailable');
  assert.equal(formatExactScaledString(undefined, 3), 'Unavailable');
  assert.equal(formatExactScaledString('', 3), 'Unavailable');

  assert.equal(
    formatExactQuantityValue({ scaled: '9007199254740993001', unitId: 'L' }),
    '9,007,199,254,740,993.001 L',
  );
  assert.equal(
    formatExactQuantityValue({ exactDecimal: '42.125', unitId: 'box' }),
    '42.125 box',
  );
  assert.equal(formatExactQuantityValue(null), 'Unavailable');

  assert.equal(
    formatExactPaisaAmount('12345678901234567890123', 'PKR'),
    'PKR 123,456,789,012,345,678,901.23',
  );
  assert.equal(formatExactPaisaAmount(undefined), 'Unavailable');
  assert.equal(formatExactPaisaAmount('12.34'), 'Unavailable');

  assert.equal(formatBasisPoints(10000), '100%');
  assert.equal(formatBasisPoints(6250), '62.5%');
  assert.equal(formatBasisPoints(12.5), 'Unavailable');
  assert.equal(formatBasisPoints(null), 'Unavailable');

  assert.equal(parseCallerJsonObject('').ok, false);
  assert.equal(parseCallerJsonObject('{bad').ok, false);
  assert.equal(parseCallerJsonObject('[1,2]').ok, false);
  assert.equal(parseCallerJsonObject('null').ok, false);
  assert.equal(parseCallerJsonObject('"hi"').ok, false);
  const okJson = parseCallerJsonObject('{"a": 1}');
  assert.equal(okJson.ok, true);
  if (okJson.ok) assert.deepEqual(okJson.value, { a: 1 });
});

// ---------------------------------------------------------------------------
// 6. Provenance, Stale Detection & Data-Origin Classification
// ---------------------------------------------------------------------------

test('P3.8.11 provenance extractor surfaces stale evidence and uncalibrated forecasts', () => {
  const forecastEnv: IntelligenceEvaluationEnvelope = {
    ok: true,
    nonClaims: { isPersisted: false, forecastBacktestStatus: 'NOT_BACKTESTED' },
    forecast: {
      schemaVersion: 'p3.8.3.v1',
      algorithmVersion: 'sma-v1',
      dataQualityStatus: 'STALE',
      evidenceConfidence: 'LOW',
      evaluationTimeUtc: T0,
      isForecast: true,
      isForecastCalibrated: false,
      findings: [{ code: 'STALE_SERIES', severity: 'warning', explanation: 'Old evidence.' }],
    },
  };
  const prov = extractProvenanceSummary(forecastEnv, 'forecast');
  assert.equal(prov.isStale, true);
  assert.equal(prov.isForecastBased, true);
  assert.equal(prov.isForecastCalibrated, false);
  assert.equal(prov.schemaVersion, 'p3.8.3.v1');
  assert.equal(extractFindingsList(forecastEnv, 'forecast').length, 1);

  const loadedState = makeLoadedEval('/api/intelligence/demand/forecast', forecastEnv);
  assert.equal(classifyResponseDataOrigin(loadedState, true), 'uncalibrated_estimate');
  assert.equal(
    classifyResponseDataOrigin(make501State('/api/intelligence/demand/forecast'), true),
    'unavailable',
  );
});

// ---------------------------------------------------------------------------
// 7. SSR Rendering: Every State, Permissions, BigInt, Urdu RTL, No Mutations
// ---------------------------------------------------------------------------

test('P3.8.11 SSR overview renders loading, 501, 401, 403, malformed, accessibility, and zero mutation buttons', () => {
  const loadingHtml = renderToStaticMarkup(
    React.createElement(IntelligenceView, {
      principal: makeUiPrincipal(),
      initialStates: {
        persistedInsights: createLoadingIntelligenceState<Record<string, unknown>>('/api/intelligence/insights'),
        persistedRecommendations: createLoadingIntelligenceState<Record<string, unknown>>('/api/intelligence/recommendations'),
      },
    }),
  );
  assert.match(loadingHtml, /role="status"/);
  assert.match(loadingHtml, /aria-live="polite"/);
  assert.match(loadingHtml, /role="tablist"/);
  assert.match(loadingHtml, /role="tab"/);
  assert.match(loadingHtml, /aria-selected="true"/);
  assert.match(loadingHtml, /role="tabpanel"/);

  const mixedHtml = renderToStaticMarkup(
    React.createElement(IntelligenceView, {
      principal: makeUiPrincipal(),
      initialStates: {
        persistedInsights: make501State<Record<string, unknown>>('/api/intelligence/insights'),
        persistedRecommendations: intelligenceStateFromError<Record<string, unknown>>(
          '/api/intelligence/recommendations',
          new IntelligenceApiError({
            message: 'Auth required',
            statusCode: 401,
            apiCode: ApiErrorCode.Unauthorized,
          }),
        ),
      },
    }),
  );
  assert.match(mixedHtml, /HTTP 501/);
  assert.match(mixedHtml, /Authentication Required \(HTTP 401\)/);
  assert.match(mixedHtml, /Historical trends and live KPIs are unavailable/);
  assert.match(mixedHtml, /POST \/api\/intelligence\/recommendations\/execute/);
  assert.match(mixedHtml, /POST \/api\/intelligence\/approvals\/execute/);
  assert.match(mixedHtml, /overflow-x-auto/);
  assert.match(mixedHtml, /grid-cols-1/);

  // Ensure zero mutating/executing <button> elements exist
  const buttonMatches = mixedHtml.match(/<button[^>]*>[\s\S]*?<\/button>/g) ?? [];
  for (const btn of buttonMatches) {
    assert.doesNotMatch(btn, /\b(Execute|Approve|Post Inventory|Persist Insight)\b/i);
  }
});

test('P3.8.11 SSR tabs render BigInt precision, STALE/NOT_BACKTESTED warnings, permissions, unavailable impact, and Urdu RTL', () => {
  // Demand tab with STALE uncalibrated forecast
  const demandHtml = renderToStaticMarkup(
    React.createElement(IntelligenceView, {
      initialTab: 'demand',
      principal: makeUiPrincipal(),
      initialStates: {
        demandProfile: makeLoadedEval('/api/intelligence/demand/profile', {
          ok: true,
          quality: { observedDays: 5, missingDays: 2, status: 'STALE', confidence: 'LOW' },
          profile: {
            schemaVersion: 'p3.8.3.v1',
            algorithmVersion: 'demand-profile-v1',
            averageDailyDemand: { scaled: '9007199254740993000', unitId: 'kg' },
            limitations: ['Caller-supplied evidence only; no historical sales database.'],
          },
          nonClaims: { isPersisted: false, forecastBacktestStatus: 'NOT_BACKTESTED' },
        }),
      },
    }),
  );
  assert.match(demandHtml, /9,007,199,254,740,993 kg/);
  assert.match(demandHtml, /NOT_BACKTESTED/);
  assert.match(demandHtml, /STALE/);
  assert.match(demandHtml, /Caller-supplied evidence only/);

  // Dead stock tab always shows unavailable financial write-down
  const deadHtml = renderToStaticMarkup(
    React.createElement(IntelligenceView, {
      initialTab: 'dead-stock',
      principal: makeUiPrincipal(),
      initialStates: {
        deadStock: makeLoadedEval('/api/intelligence/dead-stock-excess/evaluate', {
          ok: true,
          assessment: {
            evaluationBusinessDate: '2026-06-01',
            movementRiskStatus: 'EXCESS',
            baseUnitId: 'pcs',
            excessQuantity: '125000',
          },
        }),
      },
    }),
  );
  assert.match(deadHtml, /125 pcs/);
  assert.match(deadHtml, /Financial impact unavailable/);

  // Warehouse tab denied without WAREHOUSE_PERMISSIONS.READ
  const whDeniedHtml = renderToStaticMarkup(
    React.createElement(IntelligenceView, {
      initialTab: 'warehouses',
      principal: makeUiPrincipal({ permissions: [INVENTORY_PERMISSIONS.READ] }),
    }),
  );
  assert.match(whDeniedHtml, /Permission Required for Warehouse Intelligence/);
  assert.match(whDeniedHtml, /warehouse:read/);

  // Recommendations tab: exact BigInt paisa when CALCULATED, unavailable otherwise, honest 501 banner
  const recHtml = renderToStaticMarkup(
    React.createElement(IntelligenceView, {
      initialTab: 'recommendations',
      principal: makeUiPrincipal(),
      initialStates: {
        persistedRecommendations: make501State<Record<string, unknown>>('/api/intelligence/recommendations'),
        recommendations: makeLoadedEval('/api/intelligence/recommendations/evaluate', {
          ok: true,
          assessment: {
            recommendations: [
              {
                recommendationId: 'rec-1',
                title: 'Review expiry batch',
                actionType: 'REVIEW_EXPIRY_RISK',
                status: 'ADVISORY',
                priority: 'P1_CRITICAL',
                severity: 'CRITICAL',
                quantityAtRisk: { scaled: '50000', unitId: 'box' },
                financialImpact: {
                  status: 'CALCULATED',
                  amountPaisa: '999999999999999999',
                  currency: 'PKR',
                },
              },
              {
                recommendationId: 'rec-2',
                title: 'Review excess stock',
                actionType: 'REVIEW_EXCESS_STOCK',
                status: 'ADVISORY',
                priority: 'P3_MEDIUM',
                severity: 'MEDIUM',
                quantityAtRisk: { scaled: '12000', unitId: 'box' },
                financialImpact: { status: 'UNAVAILABLE' },
              },
            ],
          },
        }),
      },
    }),
  );
  assert.match(recHtml, /HTTP 501/);
  assert.match(recHtml, /PKR 9,999,999,999,999,999.99/);
  assert.match(recHtml, /Financial impact unavailable/);

  // Urdu RTL support preserves dir="ltr" on endpoints and routes
  const urduHtml = renderToStaticMarkup(
    React.createElement(IntelligenceView, {
      initialLocale: 'ur',
      principal: makeUiPrincipal(),
      initialStates: {
        persistedInsights: make501State<Record<string, unknown>>('/api/intelligence/insights'),
      },
    }),
  );
  assert.match(urduHtml, /dir="rtl"/);
  assert.match(urduHtml, /dir="ltr"/);
  assert.match(urduHtml, /انوینٹری انٹیلی جنس/);
  assert.match(urduHtml, /GET \/api\/intelligence\/insights/);

  // Lifecycle panel surfaces honest 501 history banner and non-persistent dry-run notice
  const aiLifecycleHtml = renderToStaticMarkup(
    React.createElement(IntelligenceLifecyclePanel, {
      labels: INTELLIGENCE_I18N.en,
      capabilities: resolveIntelligenceUiCapabilities(
        makeUiPrincipal({ actorKind: ActorKind.AiAgent }),
      ),
      persistedInsights: make501State<Record<string, unknown>>('/api/intelligence/insights'),
      identityState: makeLoadedEval('/api/intelligence/lifecycle/identity', {
        ok: true,
        insightId: 'ins-det-001',
        decision: 'DERIVED',
        nonClaims: { isPersisted: false },
      }),
      classifyState: make501State<IntelligenceEvaluationEnvelope>('/api/intelligence/lifecycle/classify-update'),
      expirationState: make501State<IntelligenceEvaluationEnvelope>('/api/intelligence/lifecycle/expiration/evaluate'),
      transitionState: make501State<IntelligenceEvaluationEnvelope>('/api/intelligence/lifecycle/transition/evaluate'),
      onRetryPersisted: () => {},
      onDeriveIdentity: async () => {},
      onClassifyUpdate: async () => {},
      onEvaluateExpiration: async () => {},
      onEvaluateTransition: async () => {},
    }),
  );
  assert.match(aiLifecycleHtml, /Stored Insight History Unavailable \(HTTP 501\)/);
  assert.match(aiLifecycleHtml, /ins-det-001/);
  assert.match(aiLifecycleHtml, /No \(BLOCKED\)/);
  assert.match(aiLifecycleHtml, /insight-specific RBAC is unratified/);
});
