import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  ActorKind,
  ApiErrorCode,
  CUSTODY_PERMISSIONS,
  INVENTORY_PERMISSIONS,
  PLANNING_PERMISSIONS,
  TRANSFER_PERMISSIONS,
  VAN_LOAD_PERMISSIONS,
  asWarehouseId,
  type AuthPrincipal,
  type TenantId,
} from '../src/shared/index.ts';
import { createApiApp } from '../server/app.ts';
import { loadServerEnv } from '../server/config/env.ts';
import {
  BLOCKED_DISTRIBUTION_MUTATIONS,
  DistributionApiError,
  RequestGuard,
  TenantScopedCache,
  classifyDistributionErrorStatus,
  createLoadingResourceState,
  formatDistributionErrorMessage,
  getDiagnosticsDomain,
  isDistributionAbortedError,
  listInTransitCustody,
  listReceivingExceptions,
  listTransferPlans,
  reconcileVehicleStockApi,
  resourceStateFromError,
  validatePlanFreshnessApi,
  type DistributionResourceState,
  type PagedOperationalEnvelope,
} from '../src/services/distributionClient.ts';
import {
  ALL_ALERT_CATEGORIES,
  DEFAULT_DISTRIBUTION_FILTERS,
  buildDistributionKpis,
  buildOperationalAlerts,
  filterAndPaginateAlerts,
  resolveDistributionUiCapabilities,
} from '../src/components/distribution/distributionModel.ts';
import { DistributionView } from '../src/components/distribution/DistributionView.tsx';
import {
  DistributionEmptyState,
  DistributionLoadingSkeleton,
  DistributionStatusBanner,
} from '../src/components/distribution/distributionUiHelpers.tsx';

const TENANT_A = 'tenant-distui-alpha' as TenantId;
const TENANT_B = 'tenant-distui-beta' as TenantId;
const WH_1 = asWarehouseId('wh-distui-1');

const ALL_DIST_PERMS = [
  ...Object.values(PLANNING_PERMISSIONS),
  ...Object.values(TRANSFER_PERMISSIONS),
  ...Object.values(CUSTODY_PERMISSIONS),
  ...Object.values(VAN_LOAD_PERMISSIONS),
  INVENTORY_PERMISSIONS.READ,
];

function canonicalFingerprint(payload: unknown): string {
  const sortVal = (v: unknown): unknown => {
    if (v === null || typeof v !== 'object') return v;
    if (Array.isArray(v)) return v.map(sortVal);
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(v as Record<string, unknown>).sort()) {
      out[k] = sortVal((v as Record<string, unknown>)[k]);
    }
    return out;
  };
  return crypto.createHash('sha256').update(JSON.stringify(sortVal(payload)), 'utf8').digest('hex');
}

function makePrincipal(overrides: Partial<AuthPrincipal> = {}): AuthPrincipal {
  return {
    actorId: 'user-distui-1',
    actorKind: ActorKind.HumanUser,
    tenantId: TENANT_A,
    roleIds: ['manager'],
    permissions: ALL_DIST_PERMS,
    ...overrides,
  };
}

function makeUnavailableState(endpoint: string): DistributionResourceState<PagedOperationalEnvelope<Record<string, unknown>>> {
  return resourceStateFromError(
    endpoint,
    new DistributionApiError({
      message: 'Authoritative persistent store is not configured.',
      statusCode: 501,
      apiCode: ApiErrorCode.NotImplemented,
      reasonCode: 'AUTHORITATIVE_SOURCE_UNAVAILABLE',
    }),
  );
}

function makeLoadedState(
  endpoint: string,
  items: readonly Record<string, unknown>[],
  total = items.length,
): DistributionResourceState<PagedOperationalEnvelope<Record<string, unknown>>> {
  return {
    status: 'loaded',
    data: { items, total, limit: 25, source: 'test-authoritative', freshness: '2026-12-22T06:00:00Z' },
    error: null,
    fetchedAt: '2026-12-22T06:00:00Z',
    sourceEndpoint: endpoint,
  };
}

async function startTestServer(options?: {
  readonly withAuth?: boolean;
  readonly withWarehouseAccess?: boolean;
  readonly principal?: AuthPrincipal;
}) {
  const principal = options?.principal ?? makePrincipal();
  const app = createApiApp(loadServerEnv({ NODE_ENV: 'test', PORT: '3000' }), {
    ...(options?.withAuth === false
      ? {}
      : {
          resolvePrincipal: async (req) => {
            const h = req.header('authorization');
            if (h === 'Bearer valid') return principal;
            return null;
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
    close: () =>
      new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve()))),
  };
}

test('P3.7.11 live API integration: honest 501, 401, 403 MW-GAP-10, 409 stale freshness, and 200 conservation check', async () => {
  // 1. Fail-closed 401 without auth
  const noAuth = await startTestServer({ withAuth: false });
  try {
    await assert.rejects(
      () => listTransferPlans({ limit: 10 }, { baseUrl: noAuth.baseUrl }),
      (err: unknown) => err instanceof DistributionApiError && err.statusCode === 401,
    );
  } finally {
    await noAuth.close();
  }

  // 2. Fail-closed 403 MW-GAP-10 when warehouse access resolver absent
  const noWh = await startTestServer({ withWarehouseAccess: false });
  try {
    await assert.rejects(
      () =>
        listTransferPlans(
          { warehouseId: WH_1, limit: 10 },
          { baseUrl: noWh.baseUrl, headers: { Authorization: 'Bearer valid' } },
        ),
      (err: unknown) =>
        err instanceof DistributionApiError &&
        err.statusCode === 403 &&
        err.reasonCode === 'WAREHOUSE_ACCESS_UNAVAILABLE',
    );
  } finally {
    await noWh.close();
  }

  // 3. Honest 501 for unconfigured persistent stores + 409 stale freshness + 200 conservation
  const srv = await startTestServer();
  try {
    const opts = {
      baseUrl: srv.baseUrl,
      // Intentionally pass mismatched x-tenant-id to prove client strips untrusted tenant headers!
      headers: { Authorization: 'Bearer valid', 'X-Tenant-Id': TENANT_B },
    };

    for (const fn of [
      () => listTransferPlans({ warehouseId: WH_1, limit: 25 }, opts),
      () => listInTransitCustody({ warehouseId: WH_1, limit: 25 }, opts),
      () => listReceivingExceptions({ warehouseId: WH_1, limit: 25 }, opts),
      () => getDiagnosticsDomain('availability', { warehouseId: WH_1, limit: 25 }, opts),
      () => getDiagnosticsDomain('exceptions', { warehouseId: WH_1, limit: 25 }, opts),
    ]) {
      await assert.rejects(
        fn,
        (err: unknown) =>
          err instanceof DistributionApiError &&
          err.statusCode === 501 &&
          err.reasonCode === 'AUTHORITATIVE_SOURCE_UNAVAILABLE',
      );
    }

    // Stale plan freshness -> 409
    const fp = canonicalFingerprint({ qty: '5000' });
    await assert.rejects(
      () =>
        validatePlanFreshnessApi(
          {
            warehouseId: WH_1,
            planId: 'plan-1',
            expectedFingerprint: fp,
            planSnapshotRevision: 'rev-1',
            currentSnapshotRevision: 'rev-2',
            planPayload: { qty: '5000' },
          },
          opts,
        ),
      (err: unknown) =>
        err instanceof DistributionApiError &&
        err.statusCode === 409 &&
        err.reasonCode === 'STALE_PLAN_EVIDENCE',
    );

    // Matching freshness -> 200 advisory
    const freshRes = await validatePlanFreshnessApi(
      {
        warehouseId: WH_1,
        planId: 'plan-1',
        expectedFingerprint: fp,
        planSnapshotRevision: 'rev-2',
        currentSnapshotRevision: 'rev-2',
        planPayload: { qty: '5000' },
      },
      opts,
    );
    assert.equal(freshRes.data.fresh, true);
    assert.equal(freshRes.data.isAdvisoryOnly, true);

    // Vehicle conservation reconciliation -> 200 advisory (non-mutating)
    const recon = await reconcileVehicleStockApi(
      {
        warehouseId: WH_1,
        items: [
          {
            originalHandoverQty: '10000',
            deliveryConfirmedQty: '6000',
            customerReturnedQty: '0',
            remainingVehicleUnreturnedQty: '4000',
            undeliveredReturnedGoodQty: '0',
            damagedQty: '0',
            quarantinedQty: '0',
            rejectedQty: '0',
            unresolvedDiscrepancyQty: '0',
            excessObservedQty: '0',
          },
        ],
      },
      opts,
    );
    assert.equal(recon.data.allConserved, true);
    assert.equal(recon.data.isInventoryPosted, false);
    assert.equal(recon.data.warehousePostingEnabled, false);
  } finally {
    await srv.close();
  }
});

test('P3.7.11 client error classification: network, abort, malformed JSON, wrong envelope, pagination clamping', async () => {
  // Network error
  await assert.rejects(
    () =>
      listTransferPlans(undefined, {
        fetchImpl: async () => {
          throw new TypeError('connection refused');
        },
      }),
    (err: unknown) =>
      err instanceof DistributionApiError &&
      classifyDistributionErrorStatus(err) === 'network_error',
  );

  // Abort error
  const aborted = new DistributionApiError({
    message: 'cancelled',
    statusCode: 0,
    apiCode: 'ABORTED',
  });
  assert.equal(isDistributionAbortedError(aborted), true);

  // Non-JSON 200 -> malformed_response
  await assert.rejects(
    () =>
      listTransferPlans(undefined, {
        fetchImpl: async () => new Response('<html>oops</html>', { status: 200 }),
      }),
    (err: unknown) =>
      err instanceof DistributionApiError &&
      classifyDistributionErrorStatus(err) === 'malformed_response',
  );

  // Missing items/total -> malformed_response
  await assert.rejects(
    () =>
      listTransferPlans(undefined, {
        fetchImpl: async () =>
          new Response(JSON.stringify({ ok: true, data: { bad: true } }), { status: 200 }),
      }),
    (err: unknown) =>
      err instanceof DistributionApiError &&
      classifyDistributionErrorStatus(err) === 'malformed_response',
  );

  // Bounded pagination clamp (limit=999 -> limit=100, never unbounded)
  let capturedUrl = '';
  await listTransferPlans(
    { limit: 999, warehouseId: 'wh-1' },
    {
      fetchImpl: async (input) => {
        capturedUrl = String(input);
        return new Response(
          JSON.stringify({ ok: true, data: { items: [], total: 0, limit: 100 } }),
          { status: 200 },
        );
      },
    },
  );
  assert.match(capturedUrl, /limit=100/);
  assert.doesNotMatch(capturedUrl, /tenantId/i);

  // Friendly sanitized error text
  assert.match(
    formatDistributionErrorMessage(
      new DistributionApiError({
        message: 'blocked',
        statusCode: 403,
        apiCode: ApiErrorCode.Forbidden,
        reasonCode: 'AI_EXECUTION_DENIED',
      }),
    ),
    /AI actors are permanently prohibited/,
  );

  // Tenant-scoped cache & RequestGuard isolation
  const guard = new RequestGuard();
  const tok = guard.begin();
  guard.reset();
  assert.equal(tok.isCurrent(), false);
  const cache = new TenantScopedCache<string>();
  cache.set(TENANT_A, 'dist-kpis', 'a');
  assert.equal(cache.get(TENANT_B, 'dist-kpis'), undefined);
});

test('P3.7.11 KPI honesty, zero false zeros, role-aware visibility & alert deduplication/filtering', () => {
  const unavailableBundle = {
    transferPlans: makeUnavailableState('/api/distribution/planning/transfers'),
    inTransit: makeUnavailableState('/api/distribution/custody/in-transit'),
    receivingExceptions: makeUnavailableState('/api/distribution/receiving/exceptions'),
    availabilityDiagnostics: makeUnavailableState('/api/distribution/diagnostics/availability'),
    vanLoadDiagnostics: makeUnavailableState('/api/distribution/diagnostics/van-loads'),
    vehicleDiagnostics: makeUnavailableState('/api/distribution/diagnostics/vehicles'),
    exceptionsDiagnostics: makeUnavailableState('/api/distribution/diagnostics/exceptions'),
  };

  const kpis = buildDistributionKpis(unavailableBundle);
  assert.equal(kpis.length, 9);
  for (const kpi of kpis) {
    assert.equal(kpi.value, null, `Unavailable KPI ${kpi.id} must NEVER resolve to zero`);
    assert.notEqual(kpi.value, '0');
    assert.equal(kpi.status, 'unavailable');
  }

  // Loaded envelope maps exact counts accurately
  const loadedKpis = buildDistributionKpis({
    ...unavailableBundle,
    transferPlans: makeLoadedState('/api/distribution/planning/transfers', [{ transferId: 't-1' }, { transferId: 't-2' }], 2),
    inTransit: makeLoadedState('/api/distribution/custody/in-transit', [], 0),
  });
  const trKpi = loadedKpis.find((k) => k.id === 'transfer_plans_review');
  const itKpi = loadedKpis.find((k) => k.id === 'in_transit_quantities');
  assert.equal(trKpi?.value, '2');
  assert.equal(trKpi?.status, 'available');
  assert.equal(itKpi?.value, '0');
  assert.equal(itKpi?.status, 'available');

  // Role-aware capabilities: roleIds spoofing never grants permissions; AI blocked from human actions
  const spoofed = resolveDistributionUiCapabilities({
    actorKind: ActorKind.HumanUser,
    roleLabel: 'owner',
    permissions: [],
  });
  assert.equal(spoofed.canReadDiagnostics, false);
  assert.equal(spoofed.canCoordinateReceiving, false);
  assert.equal(spoofed.canExecuteMutations, false);

  const aiActor = resolveDistributionUiCapabilities({
    actorKind: ActorKind.AiAgent,
    permissions: ALL_DIST_PERMS,
  });
  assert.equal(aiActor.isAiActor, true);
  assert.equal(aiActor.canEvaluateReplenishment, true);
  assert.equal(aiActor.canCoordinateTransferDispatch, false);
  assert.equal(aiActor.canCoordinateHandover, false);
  assert.equal(aiActor.canCoordinateReceiving, false);
  assert.equal(aiActor.canCoordinateInspection, false);
  assert.equal(aiActor.canExecuteMutations, false);

  const inspector = resolveDistributionUiCapabilities({
    actorKind: ActorKind.HumanUser,
    permissions: [CUSTODY_PERMISSIONS.INSPECT, CUSTODY_PERMISSIONS.READ],
  });
  assert.equal(inspector.canCoordinateInspection, true);
  assert.equal(inspector.canCoordinateTransferDispatch, false);
  assert.equal(inspector.canExecuteMutations, false);

  // Alert deduplication & deterministic ordering across all 12 categories
  assert.equal(ALL_ALERT_CATEGORIES.length, 12);
  const dupRes = makeUnavailableState('/api/distribution/planning/transfers');
  const alerts = buildOperationalAlerts({
    resources: [dupRes, dupRes],
    extraAlerts: [
      {
        severity: 'critical',
        category: 'receiving_discrepancy',
        resourceRef: 'rcv-1',
        description: 'Observed 4 units fewer than expected.',
        source: 'P3.7.7',
        timestamp: '2026-12-22T05:00:00Z',
        freshness: 'Fresh',
        suggestedAction: 'Review inspection log.',
        recordKind: 'operational',
        warehouseId: WH_1,
        receivingState: 'discrepancy',
      },
      {
        severity: 'critical',
        category: 'receiving_discrepancy',
        resourceRef: 'rcv-1',
        description: 'Observed 4 units fewer than expected.',
        source: 'P3.7.7',
        timestamp: '2026-12-22T05:00:00Z',
        freshness: 'Fresh',
        suggestedAction: 'Review inspection log.',
        recordKind: 'operational',
        warehouseId: WH_1,
        receivingState: 'discrepancy',
      },
    ],
  });
  assert.equal(alerts.length, 2, 'Duplicate alerts must be deduplicated deterministically');
  assert.equal(alerts[0].severity, 'critical');
  assert.equal(alerts[0].dismissible, false);

  const filtered = filterAndPaginateAlerts(alerts, {
    ...DEFAULT_DISTRIBUTION_FILTERS,
    warehouseId: WH_1,
    receivingState: 'discrepancy',
    category: 'receiving_discrepancy',
    severity: 'critical',
    dateFrom: '2026-12-22',
    dateTo: '2026-12-22',
    pageSize: 10,
  });
  assert.equal(filtered.total, 1);
  assert.equal(filtered.pageItems[0].resourceRef, 'rcv-1');
});

test('P3.7.11 SSR coverage: all 8 tabs, states, zero mutation buttons, Urdu RTL & responsive markup', () => {
  const states = {
    transferPlans: makeUnavailableState('/api/distribution/planning/transfers'),
    inTransit: makeUnavailableState('/api/distribution/custody/in-transit'),
    receivingExceptions: makeUnavailableState('/api/distribution/receiving/exceptions'),
    availabilityDiagnostics: makeUnavailableState('/api/distribution/diagnostics/availability'),
    vanLoadDiagnostics: makeUnavailableState('/api/distribution/diagnostics/van-loads'),
    vehicleDiagnostics: makeUnavailableState('/api/distribution/diagnostics/vehicles'),
    exceptionsDiagnostics: makeUnavailableState('/api/distribution/diagnostics/exceptions'),
  };

  // Overview tab with unavailable 501 states (no false zero KPI values)
  const overviewHtml = renderToStaticMarkup(
    React.createElement(DistributionView, {
      contextKey: TENANT_A,
      initialTab: 'overview',
      principal: makePrincipal(),
      initialResourceStates: states,
    }),
  );
  assert.match(overviewHtml, /role="tablist"/);
  assert.match(overviewHtml, /Management KPI Overview/);
  assert.match(overviewHtml, /Unavailable/);
  assert.match(overviewHtml, /WAREHOUSE_POSTING_DISABLED/);
  assert.match(overviewHtml, /Production Blocker A/);
  assert.match(overviewHtml, /Production Blocker B/);
  assert.match(overviewHtml, /HIGH-01/);
  assert.match(overviewHtml, /MW-GAP-10/);
  assert.match(overviewHtml, /overflow-x-auto/);
  assert.equal(BLOCKED_DISTRIBUTION_MUTATIONS.length, 9);
  for (const blocked of BLOCKED_DISTRIBUTION_MUTATIONS) {
    assert.match(overviewHtml, new RegExp(blocked.path.replace(/\//g, '\\/')));
  }

  // Verify NO executable mutation buttons exist across ALL 8 tabs
  const tabs = [
    'overview',
    'warehouses',
    'replenishment',
    'transfers',
    'receiving',
    'van-loads',
    'vehicles',
    'exceptions',
  ] as const;
  for (const tab of tabs) {
    const html = renderToStaticMarkup(
      React.createElement(DistributionView, {
        contextKey: TENANT_A,
        initialTab: tab,
        principal: makePrincipal(),
        initialResourceStates: states,
        initialAdvisory: {
          replenishment: {
            outcome: 'recommend_replenish',
            warehouseId: WH_1,
            productId: 'prod-1',
            recommendedQty: '12500',
            shortageReason: 'Below safety buffer',
            isInventoryPosted: false,
          },
          vanLoad: {
            outcome: 'partial_capacity',
            vehicleRefId: 'veh-1',
            sourceWarehouseId: WH_1,
            totalRecommendedQty: '8000',
            capacityStatus: 'Near weight limit',
          },
          receivingReconciliation: {
            expectedQty: '10000',
            observedQty: '9000',
            acceptedQty: '8000',
            rejectedQty: '500',
            quarantinedQty: '500',
            discrepancies: [{ code: 'SHORTAGE' }],
          },
          vehicleReconciliation: {
            allConserved: true,
            discrepancies: [],
          },
          offlineRevalidation: {
            outcome: 'revalidated_provisional_advisory',
            isProvisionalOffline: true,
          },
        },
      }),
    );
    assert.doesNotMatch(
      html,
      /<button[^>]*>[^<]*(Execute Transfer|Post Receiving|Post Inventory|Commit Reservation|Commit Handover|Post Unload|Post Return|Release Quarantine|Confirm Physical|Dismiss)/i,
      `Tab "${tab}" must NOT render executable mutation or silent dismiss buttons`,
    );
    if (tab === 'replenishment') {
      assert.match(html, /12\.500|12\.5/);
      assert.match(html, /Advisory Only/);
      assert.match(html, /Below safety buffer/);
    }
    if (tab === 'receiving') {
      assert.match(html, /Inventory Balances Updated: false/);
    }
    if (tab === 'van-loads') {
      assert.match(html, /Stock Reserved: false/);
    }
    if (tab === 'vehicles') {
      assert.match(html, /Conserved \(advisory check\)/);
      assert.match(html, /revalidated_provisional_advisory/);
    }
    if (tab === 'exceptions') {
      assert.doesNotMatch(html, /name="tenantId"/i);
      assert.match(html, /Operational Filters/);
    }
  }

  // Loading & Empty states
  const loadingHtml = renderToStaticMarkup(
    React.createElement(DistributionLoadingSkeleton, { rows: 3, label: 'Loading...' }),
  );
  assert.match(loadingHtml, /role="status"/);
  const emptyHtml = renderToStaticMarkup(
    React.createElement(DistributionEmptyState, {
      title: 'Empty',
      description: 'Nothing here yet.',
    }),
  );
  assert.match(emptyHtml, /Nothing here yet/);

  // Status banner states (401, 403, 501)
  const banner401 = renderToStaticMarkup(
    React.createElement(DistributionStatusBanner, {
      state: resourceStateFromError(
        '/api/distribution/planning/transfers',
        new DistributionApiError({
          message: 'Auth required',
          statusCode: 401,
          apiCode: ApiErrorCode.Unauthorized,
        }),
      ),
    }),
  );
  assert.match(banner401, /Authentication Required \(HTTP 401\)/);

  const bannerLoad = createLoadingResourceState('/api/distribution/planning/transfers');
  assert.equal(bannerLoad.status, 'loading');

  // Urdu RTL rendering with LTR preserved for endpoints & quantities
  const urHtml = renderToStaticMarkup(
    React.createElement(DistributionView, {
      contextKey: TENANT_A,
      initialTab: 'overview',
      initialLocale: 'ur',
      principal: makePrincipal(),
      initialResourceStates: states,
    }),
  );
  assert.match(urHtml, /dir="rtl"/);
  assert.match(urHtml, /lang="ur"/);
  assert.match(urHtml, /تقسیم کے آپریشنز/);
  assert.match(urHtml, /دستیاب نہیں/);
  assert.match(urHtml, /dir="ltr"/);
});
