import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import {
  ActorKind,
  addPaisa,
  addQuantity,
  AiAuthorityLevel,
  allocatePaisaByWeights,
  DOMAIN_MANIFESTS,
  DomainId,
  evaluateGovernanceGuard,
  multiplyPaisaByScaledQuantity,
  paisaFromInteger,
  paisaToDecimalString,
  parsePaisaFromMajor,
  parseScaledQuantity,
  QUANTITY_SCALE,
  RoundingMode,
  scaledQuantityToString,
  sumPaisa,
} from '../src/shared/index.ts';
import { loadServerEnv } from '../server/config/env.ts';
import { createApiApp } from '../server/app.ts';
import { DomainEventBus } from '../server/events/eventBus.ts';

test('money: parses decimal strings to exact BigInt paisa and rejects precision overflow', () => {
  assert.equal(parsePaisaFromMajor('125.50'), 12550n);
  assert.equal(parsePaisaFromMajor('0.01'), 1n);
  assert.equal(parsePaisaFromMajor('-10.5'), -1050n);
  assert.equal(paisaToDecimalString(addPaisa(parsePaisaFromMajor('0.10'), parsePaisaFromMajor('0.20'))), '0.30');
  assert.throws(() => parsePaisaFromMajor('1.999'), RangeError);
  assert.throws(() => paisaFromInteger(1.5), RangeError);
});

test('quantity: enforces QUANTITY_SCALE = 1000', () => {
  assert.equal(QUANTITY_SCALE, 1000);
  const a = parseScaledQuantity('2.5');
  const b = parseScaledQuantity('1.250');
  assert.equal(a, 2500n);
  assert.equal(b, 1250n);
  assert.equal(scaledQuantityToString(addQuantity(a, b)), '3.750');
  assert.throws(() => parseScaledQuantity('1.2345'), RangeError);
});

test('money: multiplies paisa by scaled quantity with deterministic rounding modes', () => {
  const unitPrice = parsePaisaFromMajor('10.00'); // 1000n paisa
  const qty = parseScaledQuantity('0.333'); // 333n
  assert.equal(multiplyPaisaByScaledQuantity(unitPrice, qty, RoundingMode.HalfUp), 333n);

  const oddPrice = paisaFromInteger(101n);
  const halfQty = parseScaledQuantity('0.500'); // 500n -> 50.5 paisa
  assert.equal(multiplyPaisaByScaledQuantity(oddPrice, halfQty, RoundingMode.HalfUp), 51n);
  assert.equal(multiplyPaisaByScaledQuantity(oddPrice, halfQty, RoundingMode.Floor), 50n);
  assert.equal(multiplyPaisaByScaledQuantity(oddPrice, halfQty, RoundingMode.Trunc), 50n);
});

test('money: largest-remainder allocation preserves exact paisa sum', () => {
  const total = paisaFromInteger(100n);
  const shares = allocatePaisaByWeights(total, [1n, 1n, 1n]);
  assert.deepEqual(shares, [34n, 33n, 33n]);
  assert.equal(sumPaisa(shares), total);
});

test('domains: defines five unique boundaries with no unrestricted AI write authority', () => {
  assert.equal(DOMAIN_MANIFESTS.length, 5);
  const ids = new Set(DOMAIN_MANIFESTS.map((d) => d.id));
  const prefixes = new Set(DOMAIN_MANIFESTS.map((d) => d.routePrefix));
  const namespaces = new Set(DOMAIN_MANIFESTS.map((d) => d.eventNamespace));
  assert.equal(ids.size, 5);
  assert.equal(prefixes.size, 5);
  assert.equal(namespaces.size, 5);
  for (const manifest of DOMAIN_MANIFESTS) {
    assert.equal(manifest.aiGovernance.canMutateLedger, false);
    assert.equal(manifest.aiGovernance.canBypassApproval, false);
  }
});

test('security: denies cross-tenant access and mutating AI actor requests', () => {
  const basePrincipal = {
    actorId: 'agent-1',
    actorKind: ActorKind.AiAgent,
    tenantId: 'tenant-a',
    roleIds: ['advisor'],
    permissions: [`${DomainId.CoreDistribution}:orders:write` as const],
  };

  assert.equal(
    evaluateGovernanceGuard({
      principal: basePrincipal,
      targetTenantId: 'tenant-b',
      requiredPermission: `${DomainId.CoreDistribution}:orders:write`,
      isStateMutating: false,
    }).allowed,
    false,
  );

  assert.equal(
    evaluateGovernanceGuard({
      principal: basePrincipal,
      targetTenantId: 'tenant-a',
      requiredPermission: `${DomainId.CoreDistribution}:orders:write`,
      isStateMutating: true,
    }).allowed,
    false,
  );

  assert.equal(
    evaluateGovernanceGuard({
      principal: { ...basePrincipal, actorKind: ActorKind.HumanUser },
      targetTenantId: 'tenant-a',
      requiredPermission: `${DomainId.CoreDistribution}:orders:write`,
      isStateMutating: true,
    }).allowed,
    true,
  );
});

test('env: enforces advisory_only AI authority, strips wildcard CORS, and fails closed on invalid inputs', () => {
  const env = loadServerEnv({
    NODE_ENV: 'test',
    PORT: '3000',
    ALLOWED_ORIGINS: '*, https://example.com',
    AI_AUTHORITY_MODE: AiAuthorityLevel.AdvisoryOnly,
  });
  assert.deepEqual(env.allowedOrigins, ['https://example.com']);
  assert.equal(env.aiAuthorityMode, AiAuthorityLevel.AdvisoryOnly);

  // Fail-closed checks
  assert.throws(() => loadServerEnv({ AI_AUTHORITY_MODE: 'autonomous' }));
  assert.throws(() => loadServerEnv({ AI_AUTHORITY_MODE: '' }));
  assert.throws(() => loadServerEnv({ NODE_ENV: 'staging' }));
  assert.throws(() => loadServerEnv({ PORT: '3000abc' }));
  assert.throws(() => loadServerEnv({ PORT: '0' }));
  assert.throws(() => loadServerEnv({ PORT: '70000' }));
  assert.throws(() => loadServerEnv({ POSTGRES_PORT: '5432x' }));
  assert.throws(() => loadServerEnv({ POSTGRES_SSL: 'yes' }));
  assert.throws(() => loadServerEnv({ ALLOWED_ORIGINS: 'not-a-url' }));
  assert.throws(() => loadServerEnv({ ALLOWED_ORIGINS: 'https://example.com/path' }));
  assert.throws(() => loadServerEnv({ ALLOWED_ORIGINS: 'javascript:alert(1)' }));
  assert.throws(() => loadServerEnv({ SQLITE_OFFLINE_PATH: '   ' }));
  assert.throws(() => loadServerEnv({ SQLITE_OFFLINE_PATH: './data/bad\0.sqlite' }));
});

test('eventBus: deduplicates repeated tenant idempotency keys', async () => {
  const bus = new DomainEventBus();
  let calls = 0;
  bus.register({
    consumerDomain: DomainId.ControlReliability,
    eventType: 'core.distribution.test',
    handle: () => {
      calls += 1;
    },
  });

  const event = {
    eventId: 'evt-1',
    eventType: 'core.distribution.test',
    schemaVersion: 1,
    sourceDomain: DomainId.CoreDistribution,
    tenantId: 'tenant-a',
    actorId: 'user-1',
    occurredAt: new Date().toISOString(),
    correlationId: 'corr-1',
    idempotencyKey: 'idem-1',
    payload: { value: 'ok' },
  };

  const first = await bus.publish(event);
  const second = await bus.publish(event);
  assert.equal(first.deduplicated, false);
  assert.equal(first.dispatchedCount, 1);
  assert.equal(second.deduplicated, true);
  assert.equal(second.dispatchedCount, 0);
  assert.equal(calls, 1);
});

test('express: serves honest health, live foundation dependency metadata, and 501 domain boundaries', async () => {
  const env = loadServerEnv({ NODE_ENV: 'test', PORT: '3000' });
  const app = createApiApp(env);
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));

  try {
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    const baseUrl = `http://127.0.0.1:${address.port}`;

    const healthRes = await fetch(`${baseUrl}/api/health`);
    assert.equal(healthRes.status, 200);
    assert.ok(healthRes.headers.get('x-request-id'));
    assert.equal(healthRes.headers.get('access-control-allow-origin'), null);
    assert.equal(healthRes.headers.get('x-content-type-options'), 'nosniff');

    const healthJson = (await healthRes.json()) as {
      ok: boolean;
      data: {
        precision: { quantityScale: number };
        databases: { connectionStatus: string }[];
      };
    };
    assert.equal(healthJson.ok, true);
    assert.equal(healthJson.data.precision.quantityScale, 1000);
    assert.ok(
      healthJson.data.databases.every(
        (db) => db.connectionStatus === 'not_connected_unverified',
      ),
    );

    const foundationRes = await fetch(`${baseUrl}/api/v1/foundation`);
    assert.equal(foundationRes.status, 200);
    const foundationJson = (await foundationRes.json()) as {
      ok: boolean;
      data: {
        dependencies: { name: string; declaredRange: string; installedVersion: string | null }[];
        uninstalledDatabasePackages: string[];
      };
    };
    assert.equal(foundationJson.ok, true);
    const reactEntry = foundationJson.data.dependencies.find((d) => d.name === 'react');
    assert.ok(reactEntry);
    assert.equal(typeof reactEntry.installedVersion, 'string');
    assert.ok(foundationJson.data.uninstalledDatabasePackages.includes('drizzle-orm'));
    assert.ok(foundationJson.data.uninstalledDatabasePackages.includes('pg'));

    const placeholderRes = await fetch(`${baseUrl}/api/v1/core-distribution/orders`);
    assert.equal(placeholderRes.status, 501);
    const placeholderJson = (await placeholderRes.json()) as {
      ok: boolean;
      error: { code: string };
    };
    assert.equal(placeholderJson.ok, false);
    assert.equal(placeholderJson.error.code, 'NOT_IMPLEMENTED');

    const notFoundRes = await fetch(`${baseUrl}/api/v1/unknown-route`);
    assert.equal(notFoundRes.status, 404);
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((err) => (err ? reject(err) : resolve())),
    );
  }
});
