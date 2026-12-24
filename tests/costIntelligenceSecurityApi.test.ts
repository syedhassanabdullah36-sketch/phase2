/**
 * P3.9.11 — Real-HTTP Adversarial Security & Isolation Tests
 * for `/api/cost-intelligence`.
 *
 * Exercises live HTTP requests against `createApiApp()` on ephemeral 127.0.0.1 ports.
 * Clearly distinguishes verified in-memory HTTP boundary behavior from durable
 * persistence, live DB reads, financial posting, and policy activation (ALL BLOCKED).
 */

import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { createApiApp } from '../server/app.ts';
import { loadServerEnv } from '../server/config/env.ts';
import {
  COST_INTELLIGENCE_SECURITY_ERROR_CODES,
  type CostIntelligenceAuditEvent,
} from '../server/modules/operational-intelligence/costIntelligenceSecurityRouter.ts';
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
  INVENTORY_VALUATION_SCHEMA_VERSION,
  ValuationMovementKind,
  type InventoryValuationRequest,
} from '../src/shared/inventoryValuationEngine.ts';
import { ResidualDistributionPolicy } from '../src/shared/landedCostAllocation.ts';
import { RoundingMode } from '../src/shared/money.ts';
import { EvidenceCondition } from '../src/shared/planningContracts.ts';

const TENANT_A = 'tenant-alpha' as TenantId;
const TENANT_B = 'tenant-beta' as TenantId;
const WH_1 = 'wh-karachi-01' as WarehouseId;
const WH_2 = 'wh-lahore-02' as WarehouseId;

const REF_TIME = '2026-12-20T12:00:00.000Z';
const T_OPEN = '2026-12-20T09:00:00.000Z';
const T_REC = '2026-12-20T09:30:00.000Z';
const T_SALE = '2026-12-20T10:30:00.000Z';
const T_EVT = '2026-12-20T11:00:00.000Z';
const MAX_AGE_MS = 14_400_000;

const HUMAN_FULL: AuthPrincipal = {
  actorId: 'user-cost-analyst',
  actorKind: ActorKind.HumanUser,
  tenantId: TENANT_A,
  roleIds: ['cost_reviewer'],
  permissions: [INVENTORY_PERMISSIONS.READ, INVENTORY_PERMISSIONS.WRITE],
};

const HUMAN_READ_ONLY: AuthPrincipal = {
  actorId: 'user-cost-reader',
  actorKind: ActorKind.HumanUser,
  tenantId: TENANT_A,
  roleIds: ['manager'],
  permissions: [INVENTORY_PERMISSIONS.READ],
};

const HUMAN_NO_PERMS: AuthPrincipal = {
  actorId: 'user-no-perms',
  actorKind: ActorKind.HumanUser,
  tenantId: TENANT_A,
  roleIds: ['super_admin', 'manager'], // Role labels must never grant missing permissions.
  permissions: [],
};

const AI_ACTOR: AuthPrincipal = {
  actorId: 'agent-cost-reader',
  actorKind: ActorKind.AiAgent,
  tenantId: TENANT_A,
  roleIds: ['analyst'],
  permissions: [INVENTORY_PERMISSIONS.READ, INVENTORY_PERMISSIONS.WRITE],
};

interface HttpResult {
  readonly status: number;
  readonly headers: http.IncomingHttpHeaders;
  readonly rawBody: string;
  readonly json: Record<string, unknown> | null;
}

async function withServer(
  options: {
    readonly principal?: AuthPrincipal | null;
    readonly resolvePrincipalImpl?: (req: unknown) => Promise<AuthPrincipal | null>;
    readonly warehouses?: readonly WarehouseId[] | null;
    readonly auditEvents?: CostIntelligenceAuditEvent[];
  },
  fn: (baseUrl: string) => Promise<void>,
): Promise<void> {
  const env = loadServerEnv();
  const app = createApiApp(env, {
    resolvePrincipal:
      options.resolvePrincipalImpl ??
      (async () => (options.principal === undefined ? HUMAN_FULL : options.principal)),
    resolveWarehouseAccess:
      options.warehouses === null
        ? undefined
        : async () => options.warehouses ?? [WH_1],
    costIntelligenceAuditSink: options.auditEvents
      ? (evt) => options.auditEvents?.push(evt)
      : undefined,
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

async function sendHttp(
  baseUrl: string,
  method: string,
  path: string,
  options: {
    readonly body?: unknown;
    readonly rawBody?: string;
    readonly headers?: Record<string, string>;
  } = {},
): Promise<HttpResult> {
  const url = new URL(path, baseUrl);
  const payload =
    options.rawBody !== undefined
      ? options.rawBody
      : options.body !== undefined
        ? JSON.stringify(options.body)
        : undefined;

  return new Promise<HttpResult>((resolve, reject) => {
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
          ...(options.headers ?? {}),
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => {
          const rawBody = Buffer.concat(chunks).toString('utf8');
          let json: Record<string, unknown> | null = null;
          try {
            json = JSON.parse(rawBody) as Record<string, unknown>;
          } catch {
            json = null;
          }
          resolve({ status: res.statusCode ?? 0, headers: res.headers, rawBody, json });
        });
      },
    );
    req.on('error', reject);
    if (payload !== undefined) req.write(payload);
    req.end();
  });
}

function makeValuationRequest(
  overrides: {
    readonly tenantId?: string;
    readonly warehouseId?: string;
    readonly isActivated?: boolean;
  } = {},
): InventoryValuationRequest {
  const tenantId = overrides.tenantId ?? TENANT_A;
  const warehouseId = overrides.warehouseId ?? WH_1;
  return {
    snapshotId: 'val-http-01',
    policyEnvelope: {
      isActivated: (overrides.isActivated ?? false) as false,
      policy: {
        schemaVersion: COSTING_POLICY_SCHEMA_VERSION,
        policyId: 'pol-http-01',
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

// ---------------------------------------------------------------------------
// 1. Fail-closed Authentication (401)
// ---------------------------------------------------------------------------
test('1. Unauthenticated requests fail closed with 401 across all endpoints', async () => {
  const auditEvents: CostIntelligenceAuditEvent[] = [];
  await withServer({ principal: null, auditEvents }, async (baseUrl) => {
    const cases: Array<[string, string, unknown?]> = [
      ['GET', '/api/cost-intelligence/status'],
      ['GET', '/api/cost-intelligence/valuation'],
      ['GET', '/api/cost-intelligence/cogs-margin'],
      ['GET', '/api/cost-intelligence/returns-damage'],
      ['POST', '/api/cost-intelligence/valuation/evaluate', { request: {}, referenceTime: REF_TIME, maxAgeMs: MAX_AGE_MS }],
      ['POST', '/api/cost-intelligence/cogs-margin/evaluate', { request: {}, referenceTime: REF_TIME, maxAgeMs: MAX_AGE_MS }],
      ['POST', '/api/cost-intelligence/returns-damage/reconcile', { request: {}, referenceTime: REF_TIME, maxAgeMs: MAX_AGE_MS }],
      ['POST', '/api/cost-intelligence/policy/activate', {}],
      ['POST', '/api/cost-intelligence/valuation/post', {}],
      ['PUT', '/api/cost-intelligence/valuation', {}],
      ['DELETE', '/api/cost-intelligence/journals'],
    ];
    for (const [method, path, body] of cases) {
      const res = await sendHttp(baseUrl, method, path, { body });
      assert.equal(res.status, 401, `${method} ${path} should return 401`);
      assert.equal((res.json?.error as Record<string, unknown>)?.code, ApiErrorCode.Unauthorized);
    }
    assert.ok(auditEvents.length >= cases.length);
    for (const evt of auditEvents) {
      assert.equal(evt.auditPersisted, false);
      assert.equal(evt.isPersisted, false);
      assert.equal(evt.isFinancialPosting, false);
      assert.equal(evt.actorId, null);
    }
  });
});

// ---------------------------------------------------------------------------
// 2. Tenant Spoofing, Cross-Tenant Access & RBAC Enforcement
// ---------------------------------------------------------------------------
test('2. Rejects tenant header/query/body spoofing, nested cross-tenant refs, privileged keys, and missing RBAC', async () => {
  await withServer({ principal: HUMAN_READ_ONLY }, async (baseUrl) => {
    // x-tenant-id header mismatch
    const rHeader = await sendHttp(baseUrl, 'GET', '/api/cost-intelligence/status', {
      headers: { 'x-tenant-id': TENANT_B },
    });
    assert.equal(rHeader.status, 403);
    assert.equal(
      ((rHeader.json?.error as Record<string, unknown>)?.details as Record<string, unknown>)?.reasonCode,
      COST_INTELLIGENCE_SECURITY_ERROR_CODES.CROSS_TENANT_CONTEXT_MISMATCH,
    );

    // Tenant query parameter forbidden
    const rQuery = await sendHttp(baseUrl, 'GET', `/api/cost-intelligence/valuation?tenantId=${TENANT_B}`);
    assert.equal(rQuery.status, 400);
    assert.equal(
      ((rQuery.json?.error as Record<string, unknown>)?.details as Record<string, unknown>)?.reasonCode,
      COST_INTELLIGENCE_SECURITY_ERROR_CODES.TENANT_QUERY_FORBIDDEN,
    );

    // Top-level body tenantId forbidden
    const rBodyTenant = await sendHttp(baseUrl, 'POST', '/api/cost-intelligence/valuation/evaluate', {
      body: { tenantId: TENANT_B, request: makeValuationRequest(), referenceTime: REF_TIME, maxAgeMs: MAX_AGE_MS },
    });
    assert.equal(rBodyTenant.status, 403);
    assert.equal(
      ((rBodyTenant.json?.error as Record<string, unknown>)?.details as Record<string, unknown>)?.reasonCode,
      COST_INTELLIGENCE_SECURITY_ERROR_CODES.TENANT_BODY_FORBIDDEN,
    );

    // Nested cross-tenant tenantId inside evidence rejected
    const rNestedTenant = await sendHttp(baseUrl, 'POST', '/api/cost-intelligence/valuation/evaluate', {
      body: {
        request: makeValuationRequest({ tenantId: TENANT_B }),
        referenceTime: REF_TIME,
        maxAgeMs: MAX_AGE_MS,
      },
    });
    assert.equal(rNestedTenant.status, 403);
    assert.equal(
      ((rNestedTenant.json?.error as Record<string, unknown>)?.details as Record<string, unknown>)?.reasonCode,
      COST_INTELLIGENCE_SECURITY_ERROR_CODES.CROSS_TENANT_REFERENCE_REJECTED,
    );

    // Policy activation flag set to true rejected
    const rActivateFlag = await sendHttp(baseUrl, 'POST', '/api/cost-intelligence/valuation/evaluate', {
      body: {
        request: makeValuationRequest({ isActivated: true }),
        referenceTime: REF_TIME,
        maxAgeMs: MAX_AGE_MS,
      },
    });
    assert.equal(rActivateFlag.status, 403);
    assert.equal(
      ((rActivateFlag.json?.error as Record<string, unknown>)?.details as Record<string, unknown>)?.reasonCode,
      COST_INTELLIGENCE_SECURITY_ERROR_CODES.POLICY_ACTIVATION_BLOCKED,
    );

    // Privileged mass-assignment key rejected
    const rPriv = await sendHttp(baseUrl, 'POST', '/api/cost-intelligence/valuation/evaluate', {
      body: {
        allowLegacyUnassignedAccess: true,
        request: makeValuationRequest(),
        referenceTime: REF_TIME,
        maxAgeMs: MAX_AGE_MS,
      },
    });
    assert.equal(rPriv.status, 403);
    assert.equal(
      ((rPriv.json?.error as Record<string, unknown>)?.details as Record<string, unknown>)?.reasonCode,
      COST_INTELLIGENCE_SECURITY_ERROR_CODES.PRIVILEGED_FIELD_FORBIDDEN,
    );
  });

  // Role labels without INVENTORY_PERMISSIONS.READ must still fail closed
  await withServer({ principal: HUMAN_NO_PERMS }, async (baseUrl) => {
    const res = await sendHttp(baseUrl, 'GET', '/api/cost-intelligence/status');
    assert.equal(res.status, 403);
    assert.equal(
      ((res.json?.error as Record<string, unknown>)?.details as Record<string, unknown>)?.reasonCode,
      COST_INTELLIGENCE_SECURITY_ERROR_CODES.PERMISSION_DENIED,
    );
  });
});

// ---------------------------------------------------------------------------
// 3. MW-GAP-10 Warehouse Access Control
// ---------------------------------------------------------------------------
test('3. Fails closed when warehouse resolver is missing or referenced warehouse is unauthorized', async () => {
  await withServer({ principal: HUMAN_READ_ONLY, warehouses: null }, async (baseUrl) => {
    const res = await sendHttp(baseUrl, 'POST', '/api/cost-intelligence/valuation/evaluate', {
      body: {
        request: makeValuationRequest({ warehouseId: WH_1 }),
        referenceTime: REF_TIME,
        maxAgeMs: MAX_AGE_MS,
      },
    });
    assert.equal(res.status, 403);
    assert.equal(
      ((res.json?.error as Record<string, unknown>)?.details as Record<string, unknown>)?.reasonCode,
      COST_INTELLIGENCE_SECURITY_ERROR_CODES.WAREHOUSE_ACCESS_UNAVAILABLE,
    );
  });

  await withServer({ principal: HUMAN_READ_ONLY, warehouses: [WH_1] }, async (baseUrl) => {
    const rBody = await sendHttp(baseUrl, 'POST', '/api/cost-intelligence/valuation/evaluate', {
      body: {
        request: makeValuationRequest({ warehouseId: WH_2 }),
        referenceTime: REF_TIME,
        maxAgeMs: MAX_AGE_MS,
      },
    });
    assert.equal(rBody.status, 403);
    assert.equal(
      ((rBody.json?.error as Record<string, unknown>)?.details as Record<string, unknown>)?.reasonCode,
      COST_INTELLIGENCE_SECURITY_ERROR_CODES.WAREHOUSE_ACCESS_DENIED,
    );

    const rQuery = await sendHttp(baseUrl, 'GET', `/api/cost-intelligence/valuation?warehouseId=${WH_2}`);
    assert.equal(rQuery.status, 403);
    assert.equal(
      ((rQuery.json?.error as Record<string, unknown>)?.details as Record<string, unknown>)?.reasonCode,
      COST_INTELLIGENCE_SECURITY_ERROR_CODES.WAREHOUSE_ACCESS_DENIED,
    );
  });
});

// ---------------------------------------------------------------------------
// 4. End-to-End Read-Only Valuation, COGS/Margin, Returns/Damage & Determinism
// ---------------------------------------------------------------------------
test('4. Authorized evaluations return exact BigInt strings, rollups, non-claims, and deterministic output', async () => {
  await withServer({ principal: HUMAN_READ_ONLY, warehouses: [WH_1] }, async (baseUrl) => {
    // Status manifest
    const statusRes = await sendHttp(baseUrl, 'GET', '/api/cost-intelligence/status');
    assert.equal(statusRes.status, 200);
    const statusData = statusRes.json?.data as Record<string, unknown>;
    assert.equal((statusData.nonClaims as Record<string, unknown>).liveDatabaseBacked, false);
    assert.equal((statusData.nonClaims as Record<string, unknown>).costingPolicyActivated, false);
    assert.equal((statusData.nonClaims as Record<string, unknown>).financialPostingEnabled, false);
    assert.ok(Array.isArray(statusData.openBlockers));

    // P3.9.8 Valuation evaluate (twice for determinism)
    const valPayload = {
      request: makeValuationRequest(),
      referenceTime: REF_TIME,
      maxAgeMs: MAX_AGE_MS,
    };
    const valRes1 = await sendHttp(baseUrl, 'POST', '/api/cost-intelligence/valuation/evaluate', { body: valPayload });
    const valRes2 = await sendHttp(baseUrl, 'POST', '/api/cost-intelligence/valuation/evaluate', { body: valPayload });
    assert.equal(valRes1.status, 200);
    assert.equal(valRes2.status, 200);
    assert.deepEqual(valRes1.json?.data, valRes2.json?.data);

    const valData = valRes1.json?.data as Record<string, unknown>;
    assert.equal(valData.ok, true);
    assert.equal((valData.apiNonClaims as Record<string, unknown>).isPersisted, false);
    const valuation = valData.valuation as Record<string, unknown>;
    assert.equal(valuation.schemaVersion, INVENTORY_VALUATION_SCHEMA_VERSION);
    assert.equal(valuation.tenantId, TENANT_A);
    const pools = valuation.poolValuations as Array<Record<string, unknown>>;
    assert.equal(pools.length, 1);
    const poolKey = String(pools[0].poolKey);
    assert.ok(Array.isArray(valuation.productRollups));
    assert.ok(Array.isArray(valuation.warehouseRollups));
    assert.ok(Array.isArray(valuation.batchRollups));

    // P3.9.9 COGS & Gross Margin evaluate passing serialized P3.9.8 output (shared DAG nodes safe!)
    const cogsRes = await sendHttp(baseUrl, 'POST', '/api/cost-intelligence/cogs-margin/evaluate', {
      body: {
        referenceTime: REF_TIME,
        maxAgeMs: MAX_AGE_MS,
        request: {
          runId: 'cogs-http-01',
          policyEnvelope: {
            policyId: 'pol-http-01',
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
            tenantId: TENANT_A,
            isActivated: false,
          },
          valuationOutput: valuation,
          invoiceLines: [
            {
              invoiceLineId: 'invl-1',
              invoiceId: 'inv-1',
              orderRefId: 'ord-1',
              tenantId: TENANT_A,
              productId: 'sku-tea-01',
              baseUnitId: 'unit-case',
              warehouseId: WH_1,
              batchId: 'BATCH-01',
              soldQuantityScaled: '4000',
              grossLineRevenuePaisaInteger: '100000',
              currency: SUPPORTED_COST_CURRENCY,
              effectiveAt: T_SALE,
              recordedAt: T_SALE,
              sourceRefId: 'sales-1',
              condition: EvidenceCondition.Verified,
            },
            {
              // Missing cost provenance — MUST stay unvalued, never zero-costed!
              invoiceLineId: 'invl-unvalued',
              invoiceId: 'inv-1',
              orderRefId: 'ord-1',
              tenantId: TENANT_A,
              productId: 'sku-tea-01',
              baseUnitId: 'unit-case',
              warehouseId: WH_1,
              batchId: 'BATCH-01',
              soldQuantityScaled: '2000',
              grossLineRevenuePaisaInteger: '50000',
              currency: SUPPORTED_COST_CURRENCY,
              effectiveAt: T_SALE,
              recordedAt: T_SALE,
              sourceRefId: 'sales-2',
              condition: EvidenceCondition.Verified,
            },
          ],
          cogsAttributions: [
            {
              attributionId: 'attr-1',
              invoiceLineId: 'invl-1',
              valuationSnapshotId: valuation.snapshotId,
              valuationSchemaVersion: INVENTORY_VALUATION_SCHEMA_VERSION,
              method: CostingMethodId.SpecificIdentificationBatch,
              methodContractVersion: METHOD_CONTRACT_VERSIONS[CostingMethodId.SpecificIdentificationBatch],
              policyId: 'pol-http-01',
              policyVersion: '1.0.0',
              poolKey,
              tenantId: TENANT_A,
              productId: 'sku-tea-01',
              baseUnitId: 'unit-case',
              warehouseId: WH_1,
              batchId: 'BATCH-01',
              costedQuantityScaled: '4000',
              cogsAmountPaisaInteger: '80000',
              currency: SUPPORTED_COST_CURRENCY,
              effectiveAt: T_SALE,
              recordedAt: T_SALE,
              sourceRefId: 'val-link-1',
              condition: EvidenceCondition.Verified,
            },
          ],
        },
      },
    });
    assert.equal(cogsRes.status, 200);
    const cogsData = cogsRes.json?.data as Record<string, unknown>;
    assert.equal(cogsData.ok, true);
    const report = cogsData.report as Record<string, unknown>;
    const recon = report.reconciliation as Record<string, unknown>;
    assert.equal(recon.aggregateMarginStatus, 'UNAVAILABLE');
    assert.equal((recon.totalUnmatchedSoldQuantity as Record<string, unknown>).scaledInteger, '2000');
    assert.equal((recon.availableCogsSubtotal as Record<string, unknown>).paisaInteger, '80000');

    // P3.9.10 Returns, Damage & Cost Reconciliation passing serialized P3.9.8 output
    const reconRes = await sendHttp(baseUrl, 'POST', '/api/cost-intelligence/returns-damage/reconcile', {
      body: {
        referenceTime: REF_TIME,
        maxAgeMs: MAX_AGE_MS,
        request: {
          runId: 'recon-http-01',
          policyEnvelope: {
            policyId: 'pol-http-01',
            policyVersion: '1.0.0',
            currency: SUPPORTED_COST_CURRENCY,
            baseUnitId: 'unit-case',
            method: CostingMethodId.SpecificIdentificationBatch,
            methodContractVersion: METHOD_CONTRACT_VERSIONS[CostingMethodId.SpecificIdentificationBatch],
            costPoolGranularity: CostPoolGranularity.PerWarehousePerBatch,
            tenantId: TENANT_A,
            isActivated: false,
          },
          valuationOutput: valuation,
          originalRecords: [
            {
              recordId: 'orig-1',
              sourceKind: 'ORIGINAL_SALE_LINE',
              tenantId: TENANT_A,
              productId: 'sku-tea-01',
              baseUnitId: 'unit-case',
              warehouseId: WH_1,
              batchId: 'BATCH-01',
              valuationSnapshotId: valuation.snapshotId,
              valuationSchemaVersion: INVENTORY_VALUATION_SCHEMA_VERSION,
              poolKey,
              method: CostingMethodId.SpecificIdentificationBatch,
              methodContractVersion: METHOD_CONTRACT_VERSIONS[CostingMethodId.SpecificIdentificationBatch],
              policyId: 'pol-http-01',
              policyVersion: '1.0.0',
              originalQuantityScaled: '4000',
              originalCostPaisaInteger: '80000',
              currency: SUPPORTED_COST_CURRENCY,
              effectiveAt: T_SALE,
              recordedAt: T_SALE,
              sourceRefId: 'sale-1',
              condition: EvidenceCondition.Verified,
            },
          ],
          returnEvents: [
            {
              returnEventId: 'ret-1',
              originalRecordId: 'orig-1',
              tenantId: TENANT_A,
              productId: 'sku-tea-01',
              baseUnitId: 'unit-case',
              warehouseId: WH_1,
              batchId: 'BATCH-01',
              totalReturnedQuantityScaled: '1000',
              resalableQuantityScaled: '1000',
              quarantinedQuantityScaled: '0',
              damagedQuantityScaled: '0',
              unverifiedQuantityScaled: '0',
              originalCostAttributedPaisaInteger: '20000',
              currency: SUPPORTED_COST_CURRENCY,
              effectiveAt: T_EVT,
              recordedAt: T_EVT,
              sourceRefId: 'cn-1',
              condition: EvidenceCondition.Verified,
            },
          ],
          damageExpiryEvents: [],
        },
      },
    });
    assert.equal(reconRes.status, 200);
    const reconData = reconRes.json?.data as Record<string, unknown>;
    assert.equal(reconData.ok, true);
    const summary = (reconData.reconciliation as Record<string, unknown>).summary as Record<string, unknown>;
    assert.equal((summary.totalResalableReturnedQuantity as Record<string, unknown>).scaledInteger, '1000');
    assert.equal((reconData.apiNonClaims as Record<string, unknown>).financialPostingEnabled, false);
  });
});

// ---------------------------------------------------------------------------
// 5. Malformed, Prototype-Polluted, Duplicate & Missing Timestamp Payloads
// ---------------------------------------------------------------------------
test('5. Rejects prototype pollution, missing referenceTime, invalid maxAgeMs, oversized bodies, and reports duplicate evidence', async () => {
  await withServer({ principal: HUMAN_READ_ONLY, warehouses: [WH_1] }, async (baseUrl) => {
    // Raw __proto__ pollution key
    const rProto = await sendHttp(baseUrl, 'POST', '/api/cost-intelligence/valuation/evaluate', {
      rawBody: '{"__proto__":{"polluted":true},"request":{},"referenceTime":"2026-12-20T12:00:00.000Z","maxAgeMs":1000}',
    });
    assert.equal(rProto.status, 400);
    assert.equal(
      ((rProto.json?.error as Record<string, unknown>)?.details as Record<string, unknown>)?.reasonCode,
      COST_INTELLIGENCE_SECURITY_ERROR_CODES.PROTOTYPE_POLLUTION_REJECTED,
    );

    // Missing referenceTime
    const rNoTime = await sendHttp(baseUrl, 'POST', '/api/cost-intelligence/valuation/evaluate', {
      body: { request: makeValuationRequest(), maxAgeMs: MAX_AGE_MS },
    });
    assert.equal(rNoTime.status, 400);
    assert.equal(
      ((rNoTime.json?.error as Record<string, unknown>)?.details as Record<string, unknown>)?.reasonCode,
      COST_INTELLIGENCE_SECURITY_ERROR_CODES.INVALID_TIMESTAMP,
    );

    // Negative maxAgeMs
    const rNegAge = await sendHttp(baseUrl, 'POST', '/api/cost-intelligence/valuation/evaluate', {
      body: { request: makeValuationRequest(), referenceTime: REF_TIME, maxAgeMs: -1 },
    });
    assert.equal(rNegAge.status, 400);
    assert.equal(
      ((rNegAge.json?.error as Record<string, unknown>)?.details as Record<string, unknown>)?.reasonCode,
      COST_INTELLIGENCE_SECURITY_ERROR_CODES.INVALID_NUMERIC_VALUE,
    );

    // Oversized body (> 100kb Express limit)
    const rBig = await sendHttp(baseUrl, 'POST', '/api/cost-intelligence/valuation/evaluate', {
      body: {
        referenceTime: REF_TIME,
        maxAgeMs: MAX_AGE_MS,
        request: { blob: 'x'.repeat(120_000) },
      },
    });
    assert.ok(rBig.status === 413 || rBig.status === 400, `expected 413/400, got ${rBig.status}`);

    // Duplicate movement event IDs surface cleanly via engine findings
    const dupReq = makeValuationRequest();
    const rDup = await sendHttp(baseUrl, 'POST', '/api/cost-intelligence/valuation/evaluate', {
      body: {
        referenceTime: REF_TIME,
        maxAgeMs: MAX_AGE_MS,
        request: {
          ...dupReq,
          movements: [...dupReq.movements, dupReq.movements[0]],
        },
      },
    });
    assert.equal(rDup.status, 200);
    const dupData = rDup.json?.data as Record<string, unknown>;
    assert.equal(dupData.ok, false);
    assert.equal(dupData.valuation, null);
    assert.ok((dupData.findings as unknown[]).length > 0);
  });
});

// ---------------------------------------------------------------------------
// 6. Honest 501 Unbacked Live Reads, Blocked Mutations (403), AI & 405
// ---------------------------------------------------------------------------
test('6. Returns 501 for unbacked live reads, 403 for blocked mutations/AI writes, and 405 for mutating verbs', async () => {
  await withServer({ principal: HUMAN_FULL, warehouses: [WH_1] }, async (baseUrl) => {
    for (const path of [
      '/api/cost-intelligence/valuation',
      '/api/cost-intelligence/cogs-margin',
      '/api/cost-intelligence/returns-damage',
    ]) {
      const res = await sendHttp(baseUrl, 'GET', `${path}?warehouseId=${WH_1}`);
      assert.equal(res.status, 501, `${path} should return 501`);
      const details = (res.json?.error as Record<string, unknown>)?.details as Record<string, unknown>;
      assert.equal(details.reasonCode, COST_INTELLIGENCE_SECURITY_ERROR_CODES.AUTHORITATIVE_SOURCE_UNAVAILABLE);
      assert.equal(details.liveDatabaseBacked, false);
      assert.equal(details.isPersisted, false);
    }

    for (const path of [
      '/api/cost-intelligence/policy/activate',
      '/api/cost-intelligence/valuation/post',
      '/api/cost-intelligence/cogs/post',
      '/api/cost-intelligence/write-offs',
      '/api/cost-intelligence/journals',
    ]) {
      const res = await sendHttp(baseUrl, 'POST', path, { body: { reason: 'attempt' } });
      assert.equal(res.status, 403, `${path} should return 403`);
      const details = (res.json?.error as Record<string, unknown>)?.details as Record<string, unknown>;
      assert.equal(details.reasonCode, COST_INTELLIGENCE_SECURITY_ERROR_CODES.PRODUCTION_MUTATION_BLOCKED);
      assert.equal(details.costingPolicyActivated, false);
      assert.equal(details.isFinancialPosting, false);
    }

    for (const method of ['PUT', 'PATCH', 'DELETE']) {
      const res = await sendHttp(baseUrl, method, '/api/cost-intelligence/valuation', { body: {} });
      assert.equal(res.status, 405, `${method} should return 405`);
      assert.equal(res.headers.allow, 'GET, POST');
    }
  });

  // AI actors blocked on mutation/activation routes
  await withServer({ principal: AI_ACTOR, warehouses: [WH_1] }, async (baseUrl) => {
    const res = await sendHttp(baseUrl, 'POST', '/api/cost-intelligence/policy/activate', { body: {} });
    assert.equal(res.status, 403);
    assert.equal(
      ((res.json?.error as Record<string, unknown>)?.details as Record<string, unknown>)?.reasonCode,
      COST_INTELLIGENCE_SECURITY_ERROR_CODES.AI_EXECUTION_DENIED,
    );
  });
});

// ---------------------------------------------------------------------------
// 7. Sanitized Error Responses (Zero Secret / Stack Trace Leakage)
// ---------------------------------------------------------------------------
test('7. Internal resolver exceptions return sanitized 500 without leaking secrets or stack traces', async () => {
  await withServer(
    {
      resolvePrincipalImpl: async () => {
        throw new Error('SECRET_DB_PASSWORD=top-secret-value at /srv/internal/auth.ts:42');
      },
    },
    async (baseUrl) => {
      const res = await sendHttp(baseUrl, 'GET', '/api/cost-intelligence/status');
      assert.equal(res.status, 500);
      assert.equal((res.json?.error as Record<string, unknown>)?.code, ApiErrorCode.InternalError);
      assert.equal(res.rawBody.includes('SECRET_DB_PASSWORD'), false);
      assert.equal(res.rawBody.includes('top-secret-value'), false);
      assert.equal(res.rawBody.includes('auth.ts'), false);
      assert.equal(res.rawBody.includes('stack'), false);
    },
  );
});
