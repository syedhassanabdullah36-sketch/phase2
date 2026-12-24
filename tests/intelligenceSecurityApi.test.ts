/**
 * P3.8.10 — Real-HTTP Adversarial Security & Tenant Isolation Tests
 * for `/api/intelligence`.
 *
 * Exercises live HTTP requests against `createApiApp()` on ephemeral 127.0.0.1 ports.
 * Clearly distinguishes in-memory HTTP boundary verification from durable persistence
 * (`BLOCKED` — zero SQL/ORM/SQLite driver, no durable insight repository).
 */

import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { createApiApp } from '../server/app.ts';
import { loadServerEnv } from '../server/config/env.ts';
import {
  INTELLIGENCE_SECURITY_ERROR_CODES,
  type IntelligenceAuditEvent,
} from '../server/modules/operational-intelligence/intelligenceSecurityRouter.ts';
import {
  ActorKind,
  ApiErrorCode,
  INVENTORY_PERMISSIONS,
  InventoryErrorCode,
  PLANNING_PERMISSIONS,
  WAREHOUSE_PERMISSIONS,
  type AuthPrincipal,
  type BatchId,
  type ProductId,
  type TenantId,
  type WarehouseId,
} from '../src/shared/index.ts';
import {
  createInitialInsightRecord,
  InsightLifecycleReasonCode,
  InsightLifecycleState,
  InsightTransitionAction,
  type InsightAuthorizationContext,
  type InsightExpirationPolicy,
  type InsightSourceInput,
} from '../src/shared/insightLifecycle.ts';

const TENANT_A = 'tenant-alpha' as TenantId;
const TENANT_B = 'tenant-beta' as TenantId;
const WH_1 = 'wh-north' as WarehouseId;
const WH_2 = 'wh-south' as WarehouseId;
const PROD_1 = 'prod-rice-5kg' as ProductId;
const BATCH_A = 'BATCH-2026-A' as BatchId;

const T0 = '2026-06-01T10:00:00.000Z';
const T1 = '2026-06-01T11:00:00.000Z';
const T2 = '2026-06-03T10:00:00.000Z';

const ALL_INTEL_PERMS = [
  INVENTORY_PERMISSIONS.READ,
  INVENTORY_PERMISSIONS.WRITE,
  WAREHOUSE_PERMISSIONS.READ,
  PLANNING_PERMISSIONS.READ_REPLENISHMENT,
];

const HUMAN_FULL: AuthPrincipal = {
  actorId: 'user-ops-intel',
  actorKind: ActorKind.HumanUser,
  tenantId: TENANT_A,
  roleIds: ['ops_reviewer'],
  permissions: ALL_INTEL_PERMS,
};

const HUMAN_INV_READ_ONLY: AuthPrincipal = {
  actorId: 'user-inv-reader',
  actorKind: ActorKind.HumanUser,
  tenantId: TENANT_A,
  roleIds: ['manager', 'admin'], // Role labels MUST NOT grant missing permissions.
  permissions: [INVENTORY_PERMISSIONS.READ],
};

const HUMAN_NO_PERMS: AuthPrincipal = {
  actorId: 'user-no-perms',
  actorKind: ActorKind.HumanUser,
  tenantId: TENANT_A,
  roleIds: ['manager', 'super_admin'],
  permissions: [],
};

const AI_ACTOR: AuthPrincipal = {
  actorId: 'agent-intel-1',
  actorKind: ActorKind.AiAgent,
  tenantId: TENANT_A,
  roleIds: ['manager'],
  permissions: ALL_INTEL_PERMS,
};

function makeSource(overrides: Partial<InsightSourceInput> = {}): InsightSourceInput {
  return {
    sourceDomain: 'p384_stock_health',
    sourceAssessmentId: 'sh-assess-100',
    sourceSchemaVersion: 'p3.8.4.v1',
    sourceAlgorithmVersion: 'stock-health-risk-v1',
    actionType: 'REVIEW_STOCKOUT_RISK',
    category: 'stock_health',
    tenantId: TENANT_A,
    productId: PROD_1,
    warehouseId: WH_1,
    batchIds: [BATCH_A],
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
        sourceAssessmentId: 'sh-assess-100',
        sourceSchemaVersion: 'p3.8.4.v1',
        sourceAlgorithmVersion: 'stock-health-risk-v1',
        tenantId: TENANT_A,
        productId: PROD_1,
        warehouseId: WH_1,
        batchId: BATCH_A,
        sourceFindingCodes: ['LOW_COVERAGE'],
        sourceRefIds: ['snap-100'],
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

function makeActiveRecord() {
  const authCtx: InsightAuthorizationContext = {
    principal: {
      actorId: 'user-seed',
      actorKind: ActorKind.HumanUser,
      tenantId: TENANT_A,
      roleIds: ['ops_reviewer'],
      permissions: [PLANNING_PERMISSIONS.EVALUATE_REPLENISHMENT],
    },
    requiredPermission: PLANNING_PERMISSIONS.EVALUATE_REPLENISHMENT,
  };
  const policy: InsightExpirationPolicy = {
    policyId: 'exp-pol-1',
    policyVersion: 'v1',
    maxValidityDurationMs: 24 * 60 * 60 * 1000,
    validityBasis: 'from_creation',
    maxResolutionEvidenceAgeMs: 48 * 60 * 60 * 1000,
  };
  const created = createInitialInsightRecord(makeSource(), {
    eventTime: T0,
    evaluationTime: T0,
    idempotencyKey: 'evt-init-100',
    trustedTenantContext: {
      tenantId: TENANT_A,
      isolationMode: 'strict_row_scoped',
      source: 'auth_token',
    },
    warehouseAccessGrant: {
      status: 'explicit_allowlist',
      tenantId: TENANT_A,
      source: 'server_verified_allowlist',
      allowedWarehouseIds: [WH_1],
      isPersisted: false,
      grantsWarehouseAccessByDefault: false,
    },
    authorizationContext: authCtx,
    expirationPolicy: policy,
  });
  assert.equal(created.ok, true);
  assert.ok(created.record);
  return { record: created.record, policy };
}

interface TestServer {
  readonly baseUrl: string;
  readonly audits: IntelligenceAuditEvent[];
  readonly close: () => Promise<void>;
}

async function startServer(options: {
  readonly principalByToken?: Record<string, AuthPrincipal | null>;
  readonly disablePrincipalResolver?: boolean;
  readonly warehousesByActor?: Record<string, readonly WarehouseId[] | null>;
  readonly disableWarehouseResolver?: boolean;
} = {}): Promise<TestServer> {
  const audits: IntelligenceAuditEvent[] = [];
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
    intelligenceAuditSink: (evt) => {
      audits.push(evt);
    },
    intelligenceClock: () => '2026-12-23T00:00:00.000Z',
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

function assertErrorReason(
  res: { status: number; json: Record<string, unknown> },
  expectedStatus: number,
  expectedApiCode: ApiErrorCode,
  expectedReason: string,
): void {
  assert.equal(res.status, expectedStatus);
  const err = res.json.error as Record<string, unknown>;
  assert.equal(err.code, expectedApiCode);
  const details = err.details as Record<string, unknown>;
  assert.equal(details.reasonCode, expectedReason);
}

// ---------------------------------------------------------------------------
// 1. Authentication, Tenant Spoofing & Cross-Tenant IDOR
// ---------------------------------------------------------------------------

test('P3.8.10 auth & tenant isolation: missing/invalid auth, missing tenant, header/query/body/nested spoofing', async () => {
  const noAuthSrv = await startServer({ disablePrincipalResolver: true });
  try {
    const r = await httpJson(noAuthSrv.baseUrl, 'GET', '/api/intelligence/insights');
    assertErrorReason(r, 401, ApiErrorCode.Unauthorized, INTELLIGENCE_SECURITY_ERROR_CODES.AUTHENTICATION_REQUIRED);

    const p = await httpJson(noAuthSrv.baseUrl, 'POST', '/api/intelligence/evidence/validate', {
      body: { evidence: {} },
    });
    assertErrorReason(p, 401, ApiErrorCode.Unauthorized, INTELLIGENCE_SECURITY_ERROR_CODES.AUTHENTICATION_REQUIRED);
  } finally {
    await noAuthSrv.close();
  }

  const srv = await startServer({
    principalByToken: {
      full: HUMAN_FULL,
      'secret-bearer-token-xyz': HUMAN_FULL,
      'no-tenant': { ...HUMAN_FULL, actorId: 'u-no-tenant', tenantId: '' as TenantId },
    },
    warehousesByActor: {
      'user-ops-intel': [WH_1],
    },
  });

  try {
    // Missing/unknown bearer token -> 401
    assertErrorReason(
      await httpJson(srv.baseUrl, 'POST', '/api/intelligence/lifecycle/identity', {
        body: { source: makeSource() },
      }),
      401,
      ApiErrorCode.Unauthorized,
      INTELLIGENCE_SECURITY_ERROR_CODES.AUTHENTICATION_REQUIRED,
    );
    assertErrorReason(
      await httpJson(srv.baseUrl, 'POST', '/api/intelligence/lifecycle/identity', {
        token: 'bogus-token',
        body: { source: makeSource() },
      }),
      401,
      ApiErrorCode.Unauthorized,
      INTELLIGENCE_SECURITY_ERROR_CODES.AUTHENTICATION_REQUIRED,
    );

    // Verified principal with empty tenantId -> 403
    assertErrorReason(
      await httpJson(srv.baseUrl, 'GET', '/api/intelligence/insights', { token: 'no-tenant' }),
      403,
      ApiErrorCode.Forbidden,
      INTELLIGENCE_SECURITY_ERROR_CODES.MISSING_TENANT_CONTEXT,
    );

    // x-tenant-id header mismatch -> 403
    assertErrorReason(
      await httpJson(srv.baseUrl, 'GET', '/api/intelligence/insights', {
        token: 'full',
        headers: { 'x-tenant-id': TENANT_B },
      }),
      403,
      ApiErrorCode.Forbidden,
      INTELLIGENCE_SECURITY_ERROR_CODES.CROSS_TENANT_CONTEXT_MISMATCH,
    );

    // ?tenantId= and ?targetTenantId= query injection -> 400
    assertErrorReason(
      await httpJson(srv.baseUrl, 'GET', `/api/intelligence/insights?tenantId=${TENANT_B}`, { token: 'full' }),
      400,
      ApiErrorCode.BadRequest,
      INTELLIGENCE_SECURITY_ERROR_CODES.TENANT_QUERY_FORBIDDEN,
    );
    assertErrorReason(
      await httpJson(srv.baseUrl, 'POST', `/api/intelligence/lifecycle/identity?targetTenantId=${TENANT_B}`, {
        token: 'full',
        body: { source: makeSource() },
      }),
      400,
      ApiErrorCode.BadRequest,
      INTELLIGENCE_SECURITY_ERROR_CODES.TENANT_QUERY_FORBIDDEN,
    );

    // Root body tenantId spoofing -> 403
    assertErrorReason(
      await httpJson(srv.baseUrl, 'POST', '/api/intelligence/lifecycle/identity', {
        token: 'full',
        body: { tenantId: TENANT_B, source: makeSource() },
      }),
      403,
      ApiErrorCode.Forbidden,
      INTELLIGENCE_SECURITY_ERROR_CODES.TENANT_BODY_FORBIDDEN,
    );

    // Nested cross-tenant reference (IDOR) in source & evidenceRefs -> 403
    assertErrorReason(
      await httpJson(srv.baseUrl, 'POST', '/api/intelligence/lifecycle/identity', {
        token: 'full',
        body: { source: makeSource({ tenantId: TENANT_B }) },
      }),
      403,
      ApiErrorCode.Forbidden,
      INTELLIGENCE_SECURITY_ERROR_CODES.CROSS_TENANT_REFERENCE_REJECTED,
    );
    const badRefSource = makeSource({
      evidenceRefs: [
        { ...makeSource().evidenceRefs[0], tenantId: TENANT_B },
      ],
    });
    assertErrorReason(
      await httpJson(srv.baseUrl, 'POST', '/api/intelligence/lifecycle/identity', {
        token: 'full',
        body: { source: badRefSource },
      }),
      403,
      ApiErrorCode.Forbidden,
      INTELLIGENCE_SECURITY_ERROR_CODES.CROSS_TENANT_REFERENCE_REJECTED,
    );

    // Cross-tenant nested reference in stock-health / recommendations -> 403
    assertErrorReason(
      await httpJson(srv.baseUrl, 'POST', '/api/intelligence/recommendations/evaluate', {
        token: 'full',
        body: { input: { tenantId: TENANT_B } },
      }),
      403,
      ApiErrorCode.Forbidden,
      INTELLIGENCE_SECURITY_ERROR_CODES.CROSS_TENANT_REFERENCE_REJECTED,
    );

    // Deterministic error responses & zero bearer-token leakage in audit sink
    const r1 = await httpJson(srv.baseUrl, 'GET', '/api/intelligence/insights', {
      token: 'secret-bearer-token-xyz',
      headers: { 'x-tenant-id': TENANT_B },
    });
    const r2 = await httpJson(srv.baseUrl, 'GET', '/api/intelligence/insights', {
      token: 'secret-bearer-token-xyz',
      headers: { 'x-tenant-id': TENANT_B },
    });
    assert.deepEqual(r1.json.error, r2.json.error);
    assert.ok(!r1.text.includes('secret-bearer-token-xyz'));
    assert.ok(!r1.text.includes('at ')); // No stack trace leak
    const serializedAudits = JSON.stringify(srv.audits);
    assert.ok(!serializedAudits.includes('secret-bearer-token-xyz'));
    assert.ok(srv.audits.every((e) => e.auditPersisted === false && e.isPersisted === false && e.isPhysicalOperation === false));
  } finally {
    await srv.close();
  }
});

// ---------------------------------------------------------------------------
// 2. RBAC, Role Spoofing, AI Actor Guard & MW-GAP-10 Warehouse Scope
// ---------------------------------------------------------------------------

test('P3.8.10 RBAC, AI guard & MW-GAP-10: permissions enforced, role names ignored, warehouse allowlist fail-closed', async () => {
  // Missing warehouse resolver -> 403 WAREHOUSE_ACCESS_UNAVAILABLE
  const noWhSrv = await startServer({
    principalByToken: { full: HUMAN_FULL },
    disableWarehouseResolver: true,
  });
  try {
    assertErrorReason(
      await httpJson(noWhSrv.baseUrl, 'POST', '/api/intelligence/lifecycle/identity', {
        token: 'full',
        body: { source: makeSource() },
      }),
      403,
      ApiErrorCode.Forbidden,
      INTELLIGENCE_SECURITY_ERROR_CODES.WAREHOUSE_ACCESS_UNAVAILABLE,
    );
    assertErrorReason(
      await httpJson(noWhSrv.baseUrl, 'GET', '/api/intelligence/insights', { token: 'full' }),
      403,
      ApiErrorCode.Forbidden,
      INTELLIGENCE_SECURITY_ERROR_CODES.WAREHOUSE_ACCESS_UNAVAILABLE,
    );
  } finally {
    await noWhSrv.close();
  }

  const srv = await startServer({
    principalByToken: {
      full: HUMAN_FULL,
      invOnly: HUMAN_INV_READ_ONLY,
      none: HUMAN_NO_PERMS,
      ai: AI_ACTOR,
    },
    warehousesByActor: {
      'user-ops-intel': [WH_1],
      'user-inv-reader': [WH_1],
      'user-no-perms': [WH_1],
      'agent-intel-1': [WH_1],
    },
  });

  try {
    // Role name spoofing with empty permissions -> 403 PERMISSION_DENIED
    assertErrorReason(
      await httpJson(srv.baseUrl, 'POST', '/api/intelligence/lifecycle/identity', {
        token: 'none',
        body: { source: makeSource() },
      }),
      403,
      ApiErrorCode.Forbidden,
      INTELLIGENCE_SECURITY_ERROR_CODES.PERMISSION_DENIED,
    );

    // INVENTORY.READ alone cannot access WAREHOUSE.READ or PLANNING.READ_REPLENISHMENT routes
    assertErrorReason(
      await httpJson(srv.baseUrl, 'POST', '/api/intelligence/warehouse/evaluate', {
        token: 'invOnly',
        body: { input: {} },
      }),
      403,
      ApiErrorCode.Forbidden,
      INTELLIGENCE_SECURITY_ERROR_CODES.PERMISSION_DENIED,
    );
    assertErrorReason(
      await httpJson(srv.baseUrl, 'POST', '/api/intelligence/recommendations/evaluate', {
        token: 'invOnly',
        body: { input: {} },
      }),
      403,
      ApiErrorCode.Forbidden,
      INTELLIGENCE_SECURITY_ERROR_CODES.PERMISSION_DENIED,
    );
    assertErrorReason(
      await httpJson(srv.baseUrl, 'POST', '/api/intelligence/insights', {
        token: 'invOnly',
        body: {},
      }),
      403,
      ApiErrorCode.Forbidden,
      INTELLIGENCE_SECURITY_ERROR_CODES.PERMISSION_DENIED,
    );

    // AI actor permitted on pure read-only advisory routes
    const aiId = await httpJson(srv.baseUrl, 'POST', '/api/intelligence/lifecycle/identity', {
      token: 'ai',
      body: { source: makeSource(), evaluationTime: T1 },
    });
    assert.equal(aiId.status, 200);
    assert.equal((aiId.json.data as Record<string, unknown>).ok, true);

    // AI actor DENIED on lifecycle transition evaluation & blocked mutation routes
    assertErrorReason(
      await httpJson(srv.baseUrl, 'POST', '/api/intelligence/lifecycle/transition/evaluate', {
        token: 'ai',
        body: { record: {}, request: {} },
      }),
      403,
      ApiErrorCode.Forbidden,
      INTELLIGENCE_SECURITY_ERROR_CODES.AI_EXECUTION_DENIED,
    );
    assertErrorReason(
      await httpJson(srv.baseUrl, 'POST', '/api/intelligence/approvals/execute', {
        token: 'ai',
        body: {},
      }),
      403,
      ApiErrorCode.Forbidden,
      INTELLIGENCE_SECURITY_ERROR_CODES.AI_EXECUTION_DENIED,
    );

    // Unauthorized warehouse reference (WH_2) inside nested source or query -> 403 WAREHOUSE_ACCESS_DENIED
    assertErrorReason(
      await httpJson(srv.baseUrl, 'POST', '/api/intelligence/lifecycle/identity', {
        token: 'full',
        body: { source: makeSource({ warehouseId: WH_2 }) },
      }),
      403,
      ApiErrorCode.Forbidden,
      INTELLIGENCE_SECURITY_ERROR_CODES.WAREHOUSE_ACCESS_DENIED,
    );
    assertErrorReason(
      await httpJson(srv.baseUrl, 'POST', '/api/intelligence/lifecycle/identity', {
        token: 'full',
        body: {
          source: makeSource({
            evidenceRefs: [{ ...makeSource().evidenceRefs[0], warehouseId: WH_2 }],
          }),
        },
      }),
      403,
      ApiErrorCode.Forbidden,
      INTELLIGENCE_SECURITY_ERROR_CODES.WAREHOUSE_ACCESS_DENIED,
    );
    assertErrorReason(
      await httpJson(srv.baseUrl, 'GET', `/api/intelligence/insights?warehouseId=${WH_2}`, {
        token: 'full',
      }),
      403,
      ApiErrorCode.Forbidden,
      INTELLIGENCE_SECURITY_ERROR_CODES.WAREHOUSE_ACCESS_DENIED,
    );
  } finally {
    await srv.close();
  }
});

// ---------------------------------------------------------------------------
// 3. Input Hardening: Prototype Pollution, Oversized/Deep/Excessive, Mass Assignment
// ---------------------------------------------------------------------------

test('P3.8.10 input hardening: proto pollution, oversized/malformed/deep/excessive payloads, privileged fields', async () => {
  const srv = await startServer({
    principalByToken: { full: HUMAN_FULL },
    warehousesByActor: { 'user-ops-intel': [WH_1] },
  });

  try {
    // Malformed JSON -> 400
    const badJson = await httpJson(srv.baseUrl, 'POST', '/api/intelligence/evidence/validate', {
      token: 'full',
      rawBody: '{ invalid json',
    });
    assert.equal(badJson.status, 400);

    // Oversized body (>100kb) -> 413
    const huge = await httpJson(srv.baseUrl, 'POST', '/api/intelligence/evidence/validate', {
      token: 'full',
      rawBody: JSON.stringify({ evidence: { pad: 'x'.repeat(120_000) } }),
    });
    assert.equal(huge.status, 413);

    // Prototype pollution via raw JSON -> 400 (and verify global Object.prototype is clean)
    for (const key of ['__proto__', 'constructor', 'prototype']) {
      const r = await httpJson(srv.baseUrl, 'POST', '/api/intelligence/evidence/validate', {
        token: 'full',
        rawBody: `{"evidence":{"${key}":{"polluted":true}}}`,
      });
      assertErrorReason(
        r,
        400,
        ApiErrorCode.BadRequest,
        INTELLIGENCE_SECURITY_ERROR_CODES.PROTOTYPE_POLLUTION_REJECTED,
      );
    }
    assert.equal(({} as Record<string, unknown>).polluted, undefined);

    // Nesting depth > 12 -> 400
    let deep: unknown = { leaf: 1 };
    for (let i = 0; i < 14; i += 1) deep = { nest: deep };
    assertErrorReason(
      await httpJson(srv.baseUrl, 'POST', '/api/intelligence/stock-health/evaluate', {
        token: 'full',
        body: { input: deep },
      }),
      400,
      ApiErrorCode.BadRequest,
      INTELLIGENCE_SECURITY_ERROR_CODES.PAYLOAD_DEPTH_EXCEEDED,
    );

    // Excessive array length (> 200) -> 400
    assertErrorReason(
      await httpJson(srv.baseUrl, 'POST', '/api/intelligence/stock-health/evaluate', {
        token: 'full',
        body: { input: { items: Array.from({ length: 205 }, (_, i) => i) } },
      }),
      400,
      ApiErrorCode.BadRequest,
      INTELLIGENCE_SECURITY_ERROR_CODES.COLLECTION_LIMIT_EXCEEDED,
    );

    // Oversized string field (> 2048 chars) -> 400
    assertErrorReason(
      await httpJson(srv.baseUrl, 'POST', '/api/intelligence/stock-health/evaluate', {
        token: 'full',
        body: { input: { note: 'a'.repeat(2100) } },
      }),
      400,
      ApiErrorCode.BadRequest,
      INTELLIGENCE_SECURITY_ERROR_CODES.COLLECTION_LIMIT_EXCEEDED,
    );

    // Unknown body key -> 400
    assertErrorReason(
      await httpJson(srv.baseUrl, 'POST', '/api/intelligence/evidence/validate', {
        token: 'full',
        body: { evidence: {}, unexpectedKey: true },
      }),
      400,
      ApiErrorCode.BadRequest,
      INTELLIGENCE_SECURITY_ERROR_CODES.UNKNOWN_FIELD,
    );

    // Privileged mass-assignment keys at root and nested -> 403
    for (const priv of [
      'principal',
      'roleIds',
      'permissions',
      'trustedTenantContext',
      'warehouseAccessGrant',
      'authorizationContext',
      'bypassAuth',
      'isPersisted',
      'isProductionSafe',
    ]) {
      assertErrorReason(
        await httpJson(srv.baseUrl, 'POST', '/api/intelligence/evidence/validate', {
          token: 'full',
          body: { evidence: {}, [priv]: true },
        }),
        403,
        ApiErrorCode.Forbidden,
        INTELLIGENCE_SECURITY_ERROR_CODES.PRIVILEGED_FIELD_FORBIDDEN,
      );
      assertErrorReason(
        await httpJson(srv.baseUrl, 'POST', '/api/intelligence/evidence/validate', {
          token: 'full',
          body: { evidence: { nested: { [priv]: true } } },
        }),
        403,
        ApiErrorCode.Forbidden,
        INTELLIGENCE_SECURITY_ERROR_CODES.PRIVILEGED_FIELD_FORBIDDEN,
      );
    }

    // Invalid batchId delimiter injection -> 400
    assertErrorReason(
      await httpJson(srv.baseUrl, 'POST', '/api/intelligence/evidence/validate', {
        token: 'full',
        body: { evidence: { batchId: 'BATCH|SPOOF' } },
      }),
      400,
      ApiErrorCode.BadRequest,
      INTELLIGENCE_SECURITY_ERROR_CODES.INVALID_IDENTIFIER,
    );

    // Invalid timestamp, negative numeric option & JSON overflow to Infinity -> 400
    assertErrorReason(
      await httpJson(srv.baseUrl, 'POST', '/api/intelligence/evidence/validate', {
        token: 'full',
        rawBody: '{"evidence":{"qty":1e309}}',
      }),
      400,
      ApiErrorCode.BadRequest,
      INTELLIGENCE_SECURITY_ERROR_CODES.INVALID_NUMERIC_VALUE,
    );
    assertErrorReason(
      await httpJson(srv.baseUrl, 'POST', '/api/intelligence/evidence/validate', {
        token: 'full',
        body: { evidence: {}, referenceTime: 'not-a-timestamp' },
      }),
      400,
      ApiErrorCode.BadRequest,
      INTELLIGENCE_SECURITY_ERROR_CODES.INVALID_TIMESTAMP,
    );
    assertErrorReason(
      await httpJson(srv.baseUrl, 'POST', '/api/intelligence/evidence/validate', {
        token: 'full',
        body: { evidence: {}, maxAgeMs: -10 },
      }),
      400,
      ApiErrorCode.BadRequest,
      INTELLIGENCE_SECURITY_ERROR_CODES.INVALID_NUMERIC_VALUE,
    );

    // HTTP parameter pollution (duplicate warehouseId array) & excessive pagination -> 400
    assertErrorReason(
      await httpJson(srv.baseUrl, 'GET', `/api/intelligence/insights?warehouseId=${WH_1}&warehouseId=${WH_2}`, {
        token: 'full',
      }),
      400,
      ApiErrorCode.BadRequest,
      INTELLIGENCE_SECURITY_ERROR_CODES.INVALID_IDENTIFIER,
    );
    assertErrorReason(
      await httpJson(srv.baseUrl, 'GET', '/api/intelligence/insights?limit=500', { token: 'full' }),
      400,
      ApiErrorCode.BadRequest,
      INTELLIGENCE_SECURITY_ERROR_CODES.COLLECTION_LIMIT_EXCEEDED,
    );
    assertErrorReason(
      await httpJson(srv.baseUrl, 'GET', '/api/intelligence/insights?state=BOGUS_STATE', { token: 'full' }),
      400,
      ApiErrorCode.BadRequest,
      INTELLIGENCE_SECURITY_ERROR_CODES.UNKNOWN_FIELD,
    );
  } finally {
    await srv.close();
  }
});

// ---------------------------------------------------------------------------
// 4. End-to-End Read-Only Evaluations, Honest Missing Evidence, 501 Reads & 403 Blocked Mutations
// ---------------------------------------------------------------------------

test('P3.8.10 valid evaluations, missing/stale evidence, unratified transition fail-closed, 501 reads & 403 blocked mutations', async () => {
  const srv = await startServer({
    principalByToken: { full: HUMAN_FULL },
    warehousesByActor: { 'user-ops-intel': [WH_1] },
  });

  try {
    // 1. Valid lifecycle identity derivation via HTTP -> 200 with strict nonClaims
    const idRes = await httpJson(srv.baseUrl, 'POST', '/api/intelligence/lifecycle/identity', {
      token: 'full',
      body: { source: makeSource(), evaluationTime: T1 },
    });
    assert.equal(idRes.status, 200);
    const idData = idRes.json.data as Record<string, unknown>;
    assert.equal(idData.ok, true);
    assert.ok(typeof idData.insightId === 'string' && idData.insightId.startsWith('ins-'));
    const nc = idData.nonClaims as Record<string, unknown>;
    assert.equal(nc.isReadOnlyEvaluation, true);
    assert.equal(nc.isPersisted, false);
    assert.equal(nc.durablePersistenceStatus, 'BLOCKED');
    assert.equal(nc.warehousePostingEnabled, false);
    assert.equal(nc.insightSpecificRbacRatified, false);
    assert.equal(nc.forecastBacktestStatus, 'NOT_BACKTESTED');

    // 2. Valid classify-update (duplicate evidence -> NO_CHANGE_DUPLICATE)
    const { record, policy } = makeActiveRecord();
    const clsRes = await httpJson(srv.baseUrl, 'POST', '/api/intelligence/lifecycle/classify-update', {
      token: 'full',
      body: { existingRecord: record, incomingSource: makeSource(), evaluationTime: T1, expirationPolicy: policy },
    });
    assert.equal(clsRes.status, 200);
    assert.equal((clsRes.json.data as Record<string, unknown>).decision, 'NO_CHANGE_DUPLICATE');

    // 3. Valid expiration evaluation (T2 > T0 + 24h -> EXPIRED_ELIGIBLE)
    const expRes = await httpJson(srv.baseUrl, 'POST', '/api/intelligence/lifecycle/expiration/evaluate', {
      token: 'full',
      body: { record, policy, evaluationTime: T2 },
    });
    assert.equal(expRes.status, 200);
    assert.equal((expRes.json.data as Record<string, unknown>).status, 'EXPIRED_ELIGIBLE');

    // 4. Transition evaluation for ACKNOWLEDGE honestly fails closed (no invented insight RBAC permission)
    const trRes = await httpJson(srv.baseUrl, 'POST', '/api/intelligence/lifecycle/transition/evaluate', {
      token: 'full',
      body: {
        record,
        request: {
          idempotencyKey: 'evt-ack-1',
          action: InsightTransitionAction.Acknowledge,
          expectedVersion: record.lifecycleVersion,
          expectedState: InsightLifecycleState.Active,
          eventTime: T1,
          evaluationTime: T1,
          reason: 'Reviewed in ops triage',
        },
        expirationPolicy: policy,
      },
    });
    assert.equal(trRes.status, 200);
    const trData = trRes.json.data as Record<string, unknown>;
    assert.equal(trData.ok, false);
    assert.equal(trData.reasonCode, InsightLifecycleReasonCode.AuthorizationContextUnavailable);
    assert.equal((trData.nonClaims as Record<string, unknown>).isPersisted, false);

    // 5. Missing/empty evidence across P3.8.2–P3.8.8 routes never fabricates zeros or VALID
    for (const [route, payload] of [
      ['/api/intelligence/evidence/validate', { evidence: {}, referenceTime: T1 }],
      ['/api/intelligence/demand/profile', { evidence: {}, referenceTime: T1 }],
      ['/api/intelligence/demand/forecast', { evidence: {}, policy: { method: 'simple_moving_average', horizonDays: 7, windowSize: 7 }, referenceTime: T1 }],
      ['/api/intelligence/stock-health/evaluate', { input: {}, referenceTime: T1 }],
      ['/api/intelligence/expiry-risk/evaluate', { input: {}, referenceTime: T1 }],
      ['/api/intelligence/dead-stock-excess/evaluate', { input: {}, referenceTime: T1 }],
      ['/api/intelligence/warehouse/evaluate', { input: {}, referenceTime: T1 }],
      ['/api/intelligence/recommendations/evaluate', { input: {}, referenceTime: T1 }],
    ] as const) {
      const r = await httpJson(srv.baseUrl, 'POST', route, { token: 'full', body: payload });
      assert.equal(r.status, 200, `Expected qualified JSON envelope for ${route}`);
      const d = r.json.data as Record<string, unknown>;
      assert.equal(d.ok, false, `Empty evidence on ${route} MUST NOT return ok: true`);
      assert.equal((d.nonClaims as Record<string, unknown>).isPersisted, false);
    }

    // 6. All 4 unbacked GET routes return honest 501 (never fabricate persisted rows)
    for (const route of [
      `/api/intelligence/insights?warehouseId=${WH_1}&limit=10`,
      `/api/intelligence/insights/${idData.insightId}?warehouseId=${WH_1}`,
      `/api/intelligence/insights/${idData.insightId}/history?warehouseId=${WH_1}&limit=10`,
      `/api/intelligence/recommendations?warehouseId=${WH_1}&limit=10`,
    ]) {
      const r = await httpJson(srv.baseUrl, 'GET', route, { token: 'full' });
      assertErrorReason(
        r,
        501,
        ApiErrorCode.NotImplemented,
        INTELLIGENCE_SECURITY_ERROR_CODES.AUTHORITATIVE_SOURCE_UNAVAILABLE,
      );
      const details = (r.json.error as Record<string, unknown>).details as Record<string, unknown>;
      assert.equal(details.isPersisted, false);
      assert.equal(details.persistenceStatus, INTELLIGENCE_SECURITY_ERROR_CODES.DURABLE_PERSISTENCE_BLOCKED);
    }

    // 7. All 7 blocked mutation / persistence / execution POST routes return 403
    const blockedRoutes = [
      '/api/intelligence/insights',
      '/api/intelligence/insights/ins-1/acknowledge',
      '/api/intelligence/insights/ins-1/resolve',
      '/api/intelligence/insights/ins-1/dismiss',
      '/api/intelligence/insights/ins-1/supersede',
      '/api/intelligence/recommendations/execute',
      '/api/intelligence/approvals/execute',
    ];
    for (const route of blockedRoutes) {
      const r = await httpJson(srv.baseUrl, 'POST', route, { token: 'full', body: {} });
      assertErrorReason(
        r,
        403,
        ApiErrorCode.Forbidden,
        INTELLIGENCE_SECURITY_ERROR_CODES.PRODUCTION_MUTATION_BLOCKED,
      );
      const details = (r.json.error as Record<string, unknown>).details as Record<string, unknown>;
      assert.equal(details.postingGuard, InventoryErrorCode.WarehousePostingDisabled);
      assert.equal(details.persistenceStatus, INTELLIGENCE_SECURITY_ERROR_CODES.DURABLE_PERSISTENCE_BLOCKED);
      assert.equal(details.isPersisted, false);
      assert.equal(details.isProductionSafe, false);
    }

    const blockedAudits = srv.audits.filter((e) => e.authorizationResult === 'blocked_mutation');
    assert.equal(blockedAudits.length, blockedRoutes.length);
    for (const evt of blockedAudits) {
      assert.equal(evt.tenantId, TENANT_A);
      assert.equal(evt.isPhysicalOperation, false);
      assert.equal(evt.isPersisted, false);
      assert.equal(evt.auditPersisted, false);
    }

    // 8. Existing API routes unaffected
    assert.equal((await httpJson(srv.baseUrl, 'GET', '/api/health')).status, 200);
    assert.equal((await httpJson(srv.baseUrl, 'GET', '/api/v1/core-distribution/orders')).status, 501);
    assert.equal((await httpJson(srv.baseUrl, 'GET', '/api/distribution/planning/transfers')).status, 401);
  } finally {
    await srv.close();
  }
});
