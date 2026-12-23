/**
 * P3.7.10 — Route-Level Integration & 34-Scenario Adversarial Security Threat Tests.
 *
 * Exercises real HTTP requests against `createApiApp()` (NOT isolated helper calls).
 * Clearly separates in-memory HTTP security evidence from real PostgreSQL persistence
 * (`NOT VERIFIED`).
 */

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import test from 'node:test';
import {
  ActorKind,
  ApiErrorCode,
  asBatchId,
  asProductId,
  asWarehouseId,
  CUSTODY_PERMISSIONS,
  ExpiryBoundaryPolicy,
  INVENTORY_PERMISSIONS,
  InventoryErrorCode,
  PLANNING_PERMISSIONS,
  TRANSFER_PERMISSIONS,
  VAN_LOAD_PERMISSIONS,
  type AuthPrincipal,
  type TenantId,
  type WarehouseId,
} from '../src/shared/index.ts';
import { EvidenceCondition } from '../src/shared/planningContracts.ts';
import {
  asOfflinePlanClientId,
} from '../src/shared/vanLoadPlanningContracts.ts';
import { asVehicleRefId } from '../src/shared/custodyContracts.ts';
import { createApiApp } from '../server/app.ts';
import { loadServerEnv } from '../server/config/env.ts';
import {
  DISTRIBUTION_SECURITY_ERROR_CODES,
  type DistributionAuditEvent,
} from '../server/modules/core-distribution/inventory/distributionSecurityRouter.ts';

// ---------------------------------------------------------------------------
// Test Helpers
// ---------------------------------------------------------------------------

const TENANT_A = 'tenant-alpha' as TenantId;
const TENANT_B = 'tenant-beta' as TenantId;
const WH_1 = asWarehouseId('wh-001');
const WH_2 = asWarehouseId('wh-002');
const WH_3 = asWarehouseId('wh-003');
const PROD_A = asProductId('prod-a');
const BATCH_1 = asBatchId('batch-001');
const VEH_1 = asVehicleRefId('veh-001');

const ALL_DIST_PERMS = [
  PLANNING_PERMISSIONS.READ_REPLENISHMENT,
  PLANNING_PERMISSIONS.EVALUATE_REPLENISHMENT,
  PLANNING_PERMISSIONS.READ_TRANSFER_PLAN,
  PLANNING_PERMISSIONS.EVALUATE_TRANSFER_PLAN,
  TRANSFER_PERMISSIONS.READ,
  TRANSFER_PERMISSIONS.DISPATCH,
  TRANSFER_PERMISSIONS.RECEIVE,
  CUSTODY_PERMISSIONS.READ,
  CUSTODY_PERMISSIONS.HANDOVER,
  CUSTODY_PERMISSIONS.INSPECT,
  CUSTODY_PERMISSIONS.QUARANTINE,
  INVENTORY_PERMISSIONS.READ,
  INVENTORY_PERMISSIONS.WRITE,
  VAN_LOAD_PERMISSIONS.READ_VAN_LOAD_PLAN,
  VAN_LOAD_PERMISSIONS.EVALUATE_VAN_LOAD_PLAN,
];

const HUMAN_FULL: AuthPrincipal = {
  actorId: 'user-ops-1',
  actorKind: ActorKind.HumanUser,
  tenantId: TENANT_A,
  roleIds: ['manager'],
  permissions: ALL_DIST_PERMS,
};

const HUMAN_READ_ONLY: AuthPrincipal = {
  actorId: 'user-viewer-1',
  actorKind: ActorKind.HumanUser,
  tenantId: TENANT_A,
  roleIds: ['manager'], // Familiar role name MUST NOT grant missing permissions!
  permissions: [PLANNING_PERMISSIONS.READ_TRANSFER_PLAN, CUSTODY_PERMISSIONS.READ],
};

const AI_ACTOR: AuthPrincipal = {
  actorId: 'agent-ai-1',
  actorKind: ActorKind.AiAgent,
  tenantId: TENANT_A,
  roleIds: ['manager'],
  permissions: ALL_DIST_PERMS,
};

interface TestServer {
  readonly baseUrl: string;
  readonly close: () => Promise<void>;
  readonly audits: DistributionAuditEvent[];
}

async function startServer(options: {
  readonly principalByToken?: Record<string, AuthPrincipal | null>;
  readonly disablePrincipalResolver?: boolean;
  readonly warehousesByActor?: Record<string, readonly WarehouseId[] | null>;
  readonly disableWarehouseResolver?: boolean;
} = {}): Promise<TestServer> {
  const audits: DistributionAuditEvent[] = [];
  const env = loadServerEnv();
  const app = createApiApp(env, {
    resolvePrincipal: options.disablePrincipalResolver
      ? undefined
      : (req) => {
          const auth = req.header('authorization');
          if (!auth || !auth.startsWith('Bearer ')) return null;
          const token = auth.slice('Bearer '.length).trim();
          const map = options.principalByToken ?? {};
          return Object.prototype.hasOwnProperty.call(map, token) ? map[token] : null;
        },
    resolveWarehouseAccess: options.disableWarehouseResolver
      ? undefined
      : (_req, principal) => {
          const map = options.warehousesByActor ?? {};
          return Object.prototype.hasOwnProperty.call(map, principal.actorId)
            ? map[principal.actorId]
            : null;
        },
    distributionAuditSink: (evt) => {
      audits.push(evt);
    },
    distributionClock: () => '2026-12-22T14:00:00.000Z',
  });

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address() as { port: number };
  return {
    baseUrl: `http://127.0.0.1:${addr.port}`,
    audits,
    close: () =>
      new Promise<void>((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve())),
      ),
  };
}

async function httpJson(
  baseUrl: string,
  method: string,
  path: string,
  opts: {
    readonly token?: string;
    readonly headers?: Record<string, string>;
    readonly rawBody?: string;
    readonly body?: unknown;
  } = {},
): Promise<{ status: number; json: Record<string, unknown>; text: string }> {
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    ...(opts.headers ?? {}),
  };
  if (opts.token) headers.authorization = `Bearer ${opts.token}`;
  const payload =
    opts.rawBody !== undefined
      ? opts.rawBody
      : opts.body !== undefined
        ? JSON.stringify(opts.body)
        : undefined;
  const res = await fetch(`${baseUrl}${path}`, { method, headers, body: payload });
  const text = await res.text();
  let json: Record<string, unknown> = {};
  try {
    json = JSON.parse(text) as Record<string, unknown>;
  } catch {
    json = {};
  }
  return { status: res.status, json, text };
}

function makeOfflineRevalBody(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    warehouseId: WH_1,
    request: {
      operation: {
        operationId: 'off-101',
        kind: 'customer_return',
        tenantId: TENANT_A,
        warehouseId: WH_1,
        vehicleRefId: VEH_1,
        driverCustodianId: 'cust-drv-1',
        productId: PROD_A,
        batchId: BATCH_1,
        quantity: '500',
        localSnapshotRevision: 'snap-1',
        offlineContext: {
          isOfflineProposal: true,
          clientPlanId: asOfflinePlanClientId('off-cli-1'),
          idempotencyEnforced: false,
          sourceEvidenceRevisions: [{ evidenceId: 'stk-1', sourceRevision: 'snap-1', revisionStatus: 'KNOWN' }],
          originalEvaluatedAt: '2026-12-22T12:00:00.000Z',
          clientPlannedAt: '2026-12-22T12:00:00.000Z',
          clientTimestampTrusted: false,
          freshness: EvidenceCondition.Verified,
          revalidationRequired: true,
          conflictRefs: [],
        },
      },
      currentAuthorizedVehicleRefId: VEH_1,
      currentAuthorizedDriverCustodianId: 'cust-drv-1',
      currentAuthoritativeWarehouseId: WH_1,
      currentBatchProductMatch: true,
      currentOnlineSnapshotRevision: 'snap-1',
      knownOnlineOperationIds: [],
      conflictingOnlineClaimRefs: [],
      ...overrides,
    },
  };
}

// ---------------------------------------------------------------------------
// Threats 1–10: Auth, Trusted Tenant Context & Warehouse Isolation
// ---------------------------------------------------------------------------

test('Threats 1–10: missing/invalid auth, missing/contradictory tenant, cross-tenant ID/nested ref, MW-GAP-10 & source/dest warehouse checks', async () => {
  // 1. Missing auth (no resolver configured) -> 401
  const noAuthSrv = await startServer({ disablePrincipalResolver: true });
  try {
    const r = await httpJson(noAuthSrv.baseUrl, 'GET', '/api/distribution/planning/transfers');
    assert.equal(r.status, 401);
    assert.equal((r.json.error as Record<string, unknown>).code, ApiErrorCode.Unauthorized);
  } finally {
    await noAuthSrv.close();
  }

  const srv = await startServer({
    principalByToken: {
      ops: HUMAN_FULL,
      'missing-tenant': { ...HUMAN_FULL, actorId: 'u-no-tenant', tenantId: '' as TenantId },
      'wh1-only': { ...HUMAN_FULL, actorId: 'u-wh1' },
      viewer: HUMAN_READ_ONLY,
      ai: AI_ACTOR,
    },
    warehousesByActor: {
      'user-ops-1': [WH_1, WH_2],
      'u-wh1': [WH_1],
      'user-viewer-1': [WH_1],
      'agent-ai-1': [WH_1, WH_2],
    },
  });

  try {
    // 2. Invalid authentication token -> 401
    const r2 = await httpJson(srv.baseUrl, 'GET', '/api/distribution/planning/transfers', {
      token: 'bad-token',
    });
    assert.equal(r2.status, 401);

    // 3. Missing trusted tenant context -> 403
    const r3 = await httpJson(srv.baseUrl, 'GET', '/api/distribution/planning/transfers', {
      token: 'missing-tenant',
    });
    assert.equal(r3.status, 403);
    assert.equal(((r3.json.error as Record<string, unknown>).details as Record<string, unknown>).reasonCode, DISTRIBUTION_SECURITY_ERROR_CODES.MISSING_TENANT_CONTEXT);

    // 4. Contradictory x-tenant-id header -> 403
    const r4 = await httpJson(srv.baseUrl, 'GET', '/api/distribution/planning/transfers', {
      token: 'ops',
      headers: { 'x-tenant-id': TENANT_B },
    });
    assert.equal(r4.status, 403);
    assert.equal(((r4.json.error as Record<string, unknown>).details as Record<string, unknown>).reasonCode, DISTRIBUTION_SECURITY_ERROR_CODES.CROSS_TENANT_CONTEXT_MISMATCH);

    // Query ?tenantId= forbidden -> 400
    const rq = await httpJson(srv.baseUrl, 'GET', `/api/distribution/planning/transfers?tenantId=${TENANT_B}`, {
      token: 'ops',
    });
    assert.equal(rq.status, 400);

    // 5 & 6. Cross-tenant body tenantId & nested cross-tenant reference -> 403
    const r5 = await httpJson(srv.baseUrl, 'POST', '/api/distribution/planning/replenishment', {
      token: 'ops',
      body: { tenantId: TENANT_B, warehouseId: WH_1, input: {} },
    });
    assert.equal(r5.status, 403);
    assert.equal(((r5.json.error as Record<string, unknown>).details as Record<string, unknown>).reasonCode, DISTRIBUTION_SECURITY_ERROR_CODES.TENANT_BODY_FORBIDDEN);

    const r6 = await httpJson(srv.baseUrl, 'POST', '/api/distribution/vehicles/offline/revalidate', {
      token: 'ops',
      body: makeOfflineRevalBody({
        operation: {
          ...(makeOfflineRevalBody().request as Record<string, Record<string, unknown>>).operation,
          tenantId: TENANT_B,
        },
      }),
    });
    assert.equal(r6.status, 403);
    assert.equal(((r6.json.error as Record<string, unknown>).details as Record<string, unknown>).reasonCode, DISTRIBUTION_SECURITY_ERROR_CODES.CROSS_TENANT_REFERENCE_REJECTED);

    // 7 & 8. Unauthorized warehouse (source & destination validated independently) -> 403
    const r7 = await httpJson(srv.baseUrl, 'POST', '/api/distribution/planning/replenishment', {
      token: 'wh1-only',
      body: { warehouseId: WH_3, input: {} },
    });
    assert.equal(r7.status, 403);
    assert.equal(((r7.json.error as Record<string, unknown>).details as Record<string, unknown>).reasonCode, DISTRIBUTION_SECURITY_ERROR_CODES.WAREHOUSE_ACCESS_DENIED);

    const r8 = await httpJson(srv.baseUrl, 'POST', '/api/distribution/planning/transfers', {
      token: 'wh1-only',
      body: { sourceWarehouseId: WH_1, destinationWarehouseId: WH_2, input: {} },
    });
    assert.equal(r8.status, 403);
    assert.equal(((r8.json.error as Record<string, unknown>).details as Record<string, unknown>).reasonCode, DISTRIBUTION_SECURITY_ERROR_CODES.WAREHOUSE_ACCESS_DENIED);

    // 9. Unauthorized warehouse grant unavailable (MW-GAP-10) -> 403
    const mwSrv = await startServer({
      principalByToken: { ops: HUMAN_FULL },
      disableWarehouseResolver: true,
    });
    try {
      const rMw = await httpJson(mwSrv.baseUrl, 'GET', `/api/distribution/diagnostics/availability?warehouseId=${WH_1}`, {
        token: 'ops',
      });
      assert.equal(rMw.status, 403);
      assert.equal(((rMw.json.error as Record<string, unknown>).details as Record<string, unknown>).reasonCode, DISTRIBUTION_SECURITY_ERROR_CODES.WAREHOUSE_ACCESS_UNAVAILABLE);
    } finally {
      await mwSrv.close();
    }

    // 10. Audit sink recorded denials WITHOUT leaking bearer token!
    assert.ok(srv.audits.length >= 6);
    assert.ok(srv.audits.every((e) => e.auditPersisted === false && e.isPhysicalOperation === false));
    assert.ok(!JSON.stringify(srv.audits).includes('bad-token'));
    assert.ok(!JSON.stringify(srv.audits).includes('Bearer'));
  } finally {
    await srv.close();
  }
});

// ---------------------------------------------------------------------------
// Threats 11–20: RBAC, Role Name Spoofing, AI Actor Denial & Input Hardening
// ---------------------------------------------------------------------------

test('Threats 11–20: receiver/inspector/driver auth, AI approval & physical confirmation denial, role spoofing, mass assignment & quantity hardening', async () => {
  const srv = await startServer({
    principalByToken: {
      ops: HUMAN_FULL,
      viewer: HUMAN_READ_ONLY, // Has roleIds: ['manager'] but lacks write/receive/inspect/handover!
      ai: AI_ACTOR,
    },
    warehousesByActor: {
      'user-ops-1': [WH_1, WH_2],
      'user-viewer-1': [WH_1],
      'agent-ai-1': [WH_1, WH_2],
    },
  });

  try {
    // 11, 12, 13 & 16. Role name alone ('manager') MUST NOT grant missing receive/inspect/handover/dispatch permissions
    for (const [route, payload] of [
      ['/api/distribution/receiving/coordinate', { destinationWarehouseId: WH_1, request: {} }],
      ['/api/distribution/receiving/inspection/coordinate', { destinationWarehouseId: WH_1, request: {} }],
      ['/api/distribution/vehicles/handover/coordinate', { warehouseId: WH_1, request: {} }],
      ['/api/distribution/transfers/coordinate', { sourceWarehouseId: WH_1, destinationWarehouseId: WH_2, request: {} }],
    ] as const) {
      const r = await httpJson(srv.baseUrl, 'POST', route, { token: 'viewer', body: payload });
      assert.equal(r.status, 403, `Expected 403 for viewer on ${route}`);
    }

    // 14 & 15. AI actor permanently denied from approvals, inspections, handover, physical confirmations
    for (const route of [
      '/api/distribution/receiving/inspection/coordinate',
      '/api/distribution/vehicles/handover/coordinate',
      '/api/distribution/transfers/coordinate',
      '/api/distribution/custody/confirm-physical',
      '/api/distribution/quarantine/release',
    ]) {
      const r = await httpJson(srv.baseUrl, 'POST', route, {
        token: 'ai',
        body: { warehouseId: WH_1, destinationWarehouseId: WH_1, sourceWarehouseId: WH_1, request: {} },
      });
      assert.equal(r.status, 403, `Expected 403 for AI on ${route}`);
      assert.equal(((r.json.error as Record<string, unknown>).details as Record<string, unknown>).reasonCode, DISTRIBUTION_SECURITY_ERROR_CODES.AI_EXECUTION_DENIED);
    }

    // 17 & 26. Mass-assignment & unknown privileged field rejection -> 403
    for (const badField of ['roleIds', 'permissions', 'bypassAuth', 'forcePost', 'isAdmin', 'overridePostingDisabled', 'actorKind']) {
      const r = await httpJson(srv.baseUrl, 'POST', '/api/distribution/vehicles/reconcile', {
        token: 'ops',
        body: { warehouseId: WH_1, items: [], [badField]: true },
      });
      assert.equal(r.status, 403, `Expected 403 for privileged field ${badField}`);
      assert.equal(((r.json.error as Record<string, unknown>).details as Record<string, unknown>).reasonCode, DISTRIBUTION_SECURITY_ERROR_CODES.PRIVILEGED_FIELD_FORBIDDEN);
    }

    // 18, 19 & 20. Malformed, negative, and invalid BigInt quantities -> 400
    for (const badQty of ['-500', '12.34', 'abc', '99999999999999999999999999999999']) {
      const r = await httpJson(srv.baseUrl, 'POST', '/api/distribution/vehicles/reconcile', {
        token: 'ops',
        body: {
          warehouseId: WH_1,
          items: [{
            productId: PROD_A,
            batchId: BATCH_1,
            originalHandoverQty: badQty,
            deliveryConfirmedQty: '0',
            customerReturnedQty: '0',
            remainingVehicleUnreturnedQty: '0',
            undeliveredReturnedGoodQty: '0',
            damagedQty: '0',
            quarantinedQty: '0',
            rejectedQty: '0',
            unresolvedDiscrepancyQty: '0',
            excessObservedQty: '0',
          }],
        },
      });
      assert.equal(r.status, 400, `Expected 400 for bad quantity "${badQty}"`);
      assert.equal(((r.json.error as Record<string, unknown>).details as Record<string, unknown>).reasonCode, DISTRIBUTION_SECURITY_ERROR_CODES.INVALID_QUANTITY);
    }
  } finally {
    await srv.close();
  }
});

// ---------------------------------------------------------------------------
// Threats 21–29: Batch ID, Stale Fingerprint, Offline Conflicts, Size, Proto Pollution & Safe Errors
// ---------------------------------------------------------------------------

test('Threats 21–29: invalid batch ref, stale fingerprint, duplicate/conflicting offline, oversized payload (413), prototype pollution & sanitized errors', async () => {
  const srv = await startServer({
    principalByToken: { ops: HUMAN_FULL },
    warehousesByActor: { 'user-ops-1': [WH_1, WH_2] },
  });

  try {
    // 21. Invalid batch reference -> 400
    const r21 = await httpJson(srv.baseUrl, 'POST', '/api/distribution/planning/replenishment', {
      token: 'ops',
      body: { warehouseId: WH_1, input: { batchId: '  bad batch  ' } },
    });
    assert.equal(r21.status, 400);
    assert.equal(((r21.json.error as Record<string, unknown>).details as Record<string, unknown>).reasonCode, DISTRIBUTION_SECURITY_ERROR_CODES.INVALID_IDENTIFIER);

    // 22. Stale plan fingerprint & revision -> 409
    const r22 = await httpJson(srv.baseUrl, 'POST', '/api/distribution/planning/freshness/validate', {
      token: 'ops',
      body: {
        warehouseId: WH_1,
        planId: 'plan-1',
        expectedFingerprint: crypto.createHash('sha256').update('orig').digest('hex'),
        currentSnapshotRevision: 'rev-2',
        planSnapshotRevision: 'rev-1',
        planPayload: { qty: '100' },
      },
    });
    assert.equal(r22.status, 409);
    assert.equal(((r22.json.error as Record<string, unknown>).details as Record<string, unknown>).reasonCode, DISTRIBUTION_SECURITY_ERROR_CODES.STALE_PLAN_EVIDENCE);

    // Valid matching freshness check -> 200
    const r22Ok = await httpJson(srv.baseUrl, 'POST', '/api/distribution/planning/freshness/validate', {
      token: 'ops',
      body: {
        warehouseId: WH_1,
        planId: 'plan-1',
        expectedFingerprint: 'fp-match-123',
        currentSnapshotRevision: 'rev-2',
        planSnapshotRevision: 'rev-2',
      },
    });
    assert.equal(r22Ok.status, 200);
    assert.equal((r22Ok.json.data as Record<string, unknown>).fresh, true);

    // 23 & 24. Duplicate & conflicting offline operations -> 409
    const r23 = await httpJson(srv.baseUrl, 'POST', '/api/distribution/vehicles/offline/revalidate', {
      token: 'ops',
      body: makeOfflineRevalBody({ knownOnlineOperationIds: ['off-101'] }),
    });
    assert.equal(r23.status, 409);
    assert.equal((r23.json.data as Record<string, unknown>).outcome, 'duplicate_rejected');

    const r24 = await httpJson(srv.baseUrl, 'POST', '/api/distribution/vehicles/offline/revalidate', {
      token: 'ops',
      body: makeOfflineRevalBody({ conflictingOnlineClaimRefs: ['online-claim-1'] }),
    });
    assert.equal(r24.status, 409);
    assert.equal((r24.json.data as Record<string, unknown>).outcome, 'conflict_requires_review');

    // Valid offline revalidation -> 200 provisional
    const r24Ok = await httpJson(srv.baseUrl, 'POST', '/api/distribution/vehicles/offline/revalidate', {
      token: 'ops',
      body: makeOfflineRevalBody(),
    });
    assert.equal(r24Ok.status, 200);
    assert.equal((r24Ok.json.data as Record<string, unknown>).isProvisionalOffline, true);
    assert.equal((r24Ok.json.data as Record<string, unknown>).overwritesAuthoritativeOnlineState, false);

    // 25. Oversized payload (>100kb) -> sanitized 413
    const huge = JSON.stringify({ warehouseId: WH_1, pad: 'x'.repeat(120_000) });
    const r25 = await httpJson(srv.baseUrl, 'POST', '/api/distribution/vehicles/reconcile', {
      token: 'ops',
      rawBody: huge,
    });
    assert.equal(r25.status, 413);
    assert.ok(!r25.text.includes('node_modules'));
    assert.ok(!r25.text.includes('at '));

    // 27. Prototype-pollution input -> 400 (raw JSON so __proto__ is own property!)
    const r27 = await httpJson(srv.baseUrl, 'POST', '/api/distribution/vehicles/reconcile', {
      token: 'ops',
      rawBody: '{"warehouseId":"wh-001","items":[],"__proto__":{"polluted":true}}',
    });
    assert.equal(r27.status, 400);
    assert.equal(((r27.json.error as Record<string, unknown>).details as Record<string, unknown>).reasonCode, DISTRIBUTION_SECURITY_ERROR_CODES.PROTOTYPE_POLLUTION_REJECTED);
    assert.equal(({} as Record<string, unknown>).polluted, undefined);

    // 28 & 29. Malformed JSON -> sanitized 400 with zero stack trace leakage
    const r28 = await httpJson(srv.baseUrl, 'POST', '/api/distribution/vehicles/reconcile', {
      token: 'ops',
      rawBody: '{bad json',
    });
    assert.equal(r28.status, 400);
    assert.ok(!r28.text.includes('SyntaxError'));
    assert.ok(!r28.text.includes('stack'));
  } finally {
    await srv.close();
  }
});

// ---------------------------------------------------------------------------
// Threats 30–34 & Route-Level Integration: Blocked Mutations, Honest 501,
// Valid Vehicle Reconciliation & Audit Presence
// ---------------------------------------------------------------------------

test('Threats 30–34 & integration: all 9 blocked mutations return 403 WAREHOUSE_POSTING_DISABLED, honest 501 on unavailable sources & valid reconciliation E2E', async () => {
  const srv = await startServer({
    principalByToken: { ops: HUMAN_FULL },
    warehousesByActor: { 'user-ops-1': [WH_1, WH_2] },
  });

  try {
    // 30, 31, 32 & 33. Every single mutation endpoint is permanently blocked (403, NEVER 200)
    const blockedRoutes = [
      '/api/distribution/transfers/execute',
      '/api/distribution/receiving/post',
      '/api/distribution/inventory/post',
      '/api/distribution/reservations/commit',
      '/api/distribution/vehicles/handover/commit',
      '/api/distribution/vehicles/unload/post',
      '/api/distribution/returns/post',
      '/api/distribution/quarantine/release',
      '/api/distribution/custody/confirm-physical',
    ];
    for (const route of blockedRoutes) {
      const r = await httpJson(srv.baseUrl, 'POST', route, {
        token: 'ops',
        body: { warehouseId: WH_1 },
      });
      assert.equal(r.status, 403, `Blocked mutation route ${route} MUST return 403`);
      const details = (r.json.error as Record<string, unknown>).details as Record<string, unknown>;
      assert.equal(details.reasonCode, DISTRIBUTION_SECURITY_ERROR_CODES.PRODUCTION_MUTATION_BLOCKED);
      assert.equal(details.postingGuard, InventoryErrorCode.WarehousePostingDisabled);
      assert.equal(details.isProductionSafe, false);
    }

    // Honest 501 when persistent sources are unavailable (never fabricates rows!)
    for (const route of [
      `/api/distribution/planning/transfers?warehouseId=${WH_1}&limit=10`,
      `/api/distribution/transfers/tr-1?warehouseId=${WH_1}`,
      `/api/distribution/custody/in-transit?warehouseId=${WH_1}`,
      `/api/distribution/receiving/exceptions?warehouseId=${WH_1}`,
      `/api/distribution/vehicles/${VEH_1}/custody?warehouseId=${WH_1}`,
      `/api/distribution/diagnostics/availability?warehouseId=${WH_1}&limit=25`,
    ]) {
      const r = await httpJson(srv.baseUrl, 'GET', route, { token: 'ops' });
      assert.equal(r.status, 501, `Expected honest 501 for ${route}`);
      assert.equal(((r.json.error as Record<string, unknown>).details as Record<string, unknown>).reasonCode, DISTRIBUTION_SECURITY_ERROR_CODES.AUTHORITATIVE_SOURCE_UNAVAILABLE);
    }

    // Safe pagination bound enforcement (>100 rejected with 400)
    const badPage = await httpJson(srv.baseUrl, 'GET', `/api/distribution/diagnostics/availability?warehouseId=${WH_1}&limit=500`, {
      token: 'ops',
    });
    assert.equal(badPage.status, 400);

    // Unknown diagnostics domain rejected with 400
    const badDom = await httpJson(srv.baseUrl, 'GET', `/api/distribution/diagnostics/secrets?warehouseId=${WH_1}`, {
      token: 'ops',
    });
    assert.equal(badDom.status, 400);

    // Valid end-to-end vehicle conservation reconciliation via HTTP -> 200
    const rec = await httpJson(srv.baseUrl, 'POST', '/api/distribution/vehicles/reconcile', {
      token: 'ops',
      body: {
        warehouseId: WH_1,
        items: [{
          productId: PROD_A,
          batchId: BATCH_1,
          originalHandoverQty: '4000',
          deliveryConfirmedQty: '2500',
          customerReturnedQty: '500',
          remainingVehicleUnreturnedQty: '0',
          undeliveredReturnedGoodQty: '1500',
          damagedQty: '200',
          quarantinedQty: '200',
          rejectedQty: '100',
          unresolvedDiscrepancyQty: '0',
          excessObservedQty: '0',
        }],
      },
    });
    assert.equal(rec.status, 200);
    assert.equal((rec.json.data as Record<string, unknown>).allConserved, true);
    assert.equal((rec.json.data as Record<string, unknown>).isInventoryPosted, false);
    assert.equal((rec.json.data as Record<string, unknown>).warehousePostingEnabled, false);

    // 34. Audit context recorded for all blocked mutations with requestId & correlationId
    const blockedAudits = srv.audits.filter((a) => a.authorizationResult === 'blocked_mutation');
    assert.equal(blockedAudits.length, blockedRoutes.length);
    for (const evt of blockedAudits) {
      assert.ok(evt.requestId && evt.requestId.length > 0);
      assert.ok(evt.correlationId && evt.correlationId.length > 0);
      assert.equal(evt.tenantId, TENANT_A);
      assert.equal(evt.isPhysicalOperation, false);
      assert.equal(evt.auditPersisted, false);
    }

    // Existing API compatibility check (/api/health remains ok, /api/inventory stays 401 without auth)
    const health = await httpJson(srv.baseUrl, 'GET', '/api/health');
    assert.equal(health.status, 200);
    const inv = await httpJson(srv.baseUrl, 'GET', '/api/inventory/balances/prod-a');
    assert.equal(inv.status, 401);
  } finally {
    await srv.close();
  }
});

// Sanity check unused import silence (ExpiryBoundaryPolicy keeps import surface verified)
assert.ok(ExpiryBoundaryPolicy.OnOrAfter);
