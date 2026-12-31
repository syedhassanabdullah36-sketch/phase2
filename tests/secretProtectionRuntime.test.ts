import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  assertNoSecretLeak,
  assertNotSecretBearingObject,
  bootstrapApiProcess,
  createInMemorySecretsProvider,
  createMemoryConfigSource,
  createProtectedSecretSession,
  createSecretsRegistry,
  createSecretsResolver,
  createTestSecretFixtures,
  redactErrorForOutput,
  redactForHttpResponse,
  redactForLog,
  redactForMetricsOrTrace,
  redactProvenance,
  redactSensitiveValueDeep,
  scanForSyntheticSecretLeak,
  SECRET_PROTECTION_CONTRACT_VERSION,
  SECRET_PROTECTION_METADATA,
  SECRET_RUNTIME_MEMORY_LIMITATIONS,
  SecretProtectionError,
  type SecretReference,
} from '../server/runtime/index.ts';
import { validateSecretProtectionRuntime } from '../scripts/verify-secret-protection-runtime.mjs';

const TEST_ROOT = process.cwd();

describe('F2.12 — Secret Protection, Access & Redaction', () => {
  it('1. passes live validator, preserves honest non-claims, and rejects negative fixture', () => {
    const live = validateSecretProtectionRuntime({ root: TEST_ROOT });
    assert.equal(live.ok, true, live.errors.join('; '));
    assert.equal(live.stats.versionOk, true);
    assert.equal(live.stats.noDirectEnv, true);
    assert.equal(live.stats.failSafeRedactionOk, true);
    assert.equal(live.stats.memoryLimitationsOk, true);
    assert.equal(live.stats.disposalAndBrandOk, true);
    assert.equal(live.stats.compRootIntegrated, true);
    assert.equal(live.stats.f211Ok, true);
    assert.equal(live.stats.rtEx01Preserved, true);

    assert.equal(SECRET_PROTECTION_CONTRACT_VERSION, 'f2.12.v1');
    assert.equal(SECRET_PROTECTION_METADATA.implementsSecretRotation, false);
    assert.equal(SECRET_PROTECTION_METADATA.implementsExpiryManagement, false);
    assert.equal(SECRET_PROTECTION_METADATA.implementsAutomatedRefresh, false);
    assert.equal(SECRET_PROTECTION_METADATA.implementsAuthentication, false);
    assert.equal(SECRET_PROTECTION_METADATA.implementsTenantAuthorization, false);
    assert.equal(SECRET_PROTECTION_METADATA.implementsCustomCryptography, false);
    assert.equal(SECRET_PROTECTION_METADATA.guaranteesMemoryZeroization, false);
    assert.ok(SECRET_RUNTIME_MEMORY_LIMITATIONS.length >= 3);

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'distrova-f212-neg-'));
    try {
      const bad = validateSecretProtectionRuntime({ root: tmp });
      assert.equal(bad.ok, false);
      assert.ok(bad.errors.some((e) => e.includes('server/runtime/secretProtection.ts')));
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('2. enforces declared-dependency least privilege, role isolation, disposal, and sink guards', async () => {
    const fixtures = createTestSecretFixtures();
    const synthVal = fixtures.syntheticValues['sec.db.auth_entry'];
    const registry = createSecretsRegistry()
      .registerProvider(fixtures.provider)
      .registerReference(fixtures.references[0])
      .registerReference(fixtures.references[1])
      .lock();
    const resolver = createSecretsResolver(registry);
    const bundle = await resolver.resolveRequiredForRole({
      role: 'api',
      componentId: 'rt.host.composition-root',
    });
    const session = createProtectedSecretSession({
      role: 'api',
      runtimeInstanceId: 'f212-lease-test',
      bundle,
    });

    // Undeclared secret dependency is denied even when component otherwise has F2.11 role access.
    assert.throws(
      () =>
        session.acquireLease({
          referenceId: 'sec.db.auth_entry',
          ownerId: 'mod.server.db',
          componentId: 'rt.host.composition-root',
          declaredReferenceIds: [],
          sensitivityClass: 'restricted_credential',
        }),
      (err: unknown) => err instanceof SecretProtectionError && err.code === 'SECRET_UNDECLARED_DEPENDENCY',
    );

    const lease = session.acquireLease({
      referenceId: 'sec.db.auth_entry',
      ownerId: 'mod.server.db',
      componentId: 'rt.host.composition-root',
      declaredReferenceIds: ['sec.db.auth_entry'],
      sensitivityClass: 'restricted_credential',
      disposalOwnership: 'container',
    });
    assert.equal(session.getActiveLeaseCount(), 1);

    let capturedCopy: Uint8Array | undefined;
    const len = lease.withSecretBytes(
      'rt.host.composition-root',
      'api',
      ['sec.db.auth_entry'],
      (bytes) => {
        capturedCopy = bytes;
        assert.equal(Buffer.from(bytes).toString('utf8'), synthVal);
        return bytes.length;
      },
    );
    assert.equal(len, Buffer.byteLength(synthVal, 'utf8'));
    assert.ok(capturedCopy && capturedCopy.every((b) => b === 0));

    // Role and component mismatch rejected on lease read.
    assert.throws(
      () => lease.withSecretString('rt.svc.health', 'api', ['sec.db.auth_entry'], (v) => v),
      (err: unknown) => err instanceof SecretProtectionError && err.code === 'SECRET_ACCESS_DENIED',
    );
    assert.throws(
      () => lease.withSecretString('rt.host.composition-root', 'worker', ['sec.db.auth_entry'], (v) => v),
      (err: unknown) => err instanceof SecretProtectionError && err.code === 'SECRET_ACCESS_DENIED',
    );

    // Non-enumerable branding prevents handles, leases, and sessions entering config/persistence sinks.
    assert.throws(
      () => assertNotSecretBearingObject({ bad: lease }, 'persistence'),
      (err: unknown) => err instanceof SecretProtectionError && err.code === 'SECRET_OBJECT_FORBIDDEN_IN_SINK',
    );
    assert.throws(
      () => assertNotSecretBearingObject({ bad: bundle.get('sec.db.auth_entry') }, 'configuration'),
      (err: unknown) => err instanceof SecretProtectionError && err.code === 'SECRET_OBJECT_FORBIDDEN_IN_SINK',
    );

    // Serialization, toString, and diagnostics never leak the secret value.
    assertNoSecretLeak(JSON.stringify(lease), [synthVal], 'lease-json');
    assertNoSecretLeak(lease.toString(), [synthVal], 'lease-string');
    assertNoSecretLeak(JSON.stringify(session.getDiagnostics()), [synthVal], 'session-diagnostics');

    lease.dispose();
    assert.equal(lease.isDisposed(), true);
    assert.equal(session.getActiveLeaseCount(), 0);
    assert.throws(
      () => lease.withSecretString('rt.host.composition-root', 'api', ['sec.db.auth_entry'], (v) => v),
      (err: unknown) => err instanceof SecretProtectionError && err.code === 'SECRET_LEASE_DISPOSED',
    );

    const disposedReport = session.dispose();
    assert.equal(disposedReport.sessionDisposed, true);
    assert.equal(session.isDisposed(), true);
  });

  it('3. redacts nested objects, arrays, Maps, Sets, JSON strings, raw/URL/base64 encodings, and cycles', () => {
    const synthSecret = ['syn', 'alpha', 'val/42'].join('-');
    const urlEncoded = encodeURIComponent(synthSecret);
    const b64Encoded = Buffer.from(synthSecret, 'utf8').toString('base64');

    const cyclic: Record<string, unknown> = {
      nested: {
        array: [{ authorization: `Bearer ${synthSecret}` }, synthSecret, urlEncoded, b64Encoded],
        encodedJson: JSON.stringify({ inner: synthSecret, ref: 'sec.db.auth_entry' }),
        map: new Map([['custom', synthSecret]]),
        set: new Set([synthSecret]),
        rawBuf: Buffer.from(synthSecret, 'utf8'),
      },
      safeFlag: true,
      passwordConfigured: false,
    };
    cyclic.self = cyclic;

    const redacted = redactSensitiveValueDeep(cyclic, {
      context: 'log',
      knownSecrets: [synthSecret],
    }) as Record<string, unknown>;

    assert.equal(redacted.safeFlag, true);
    assert.equal(redacted.passwordConfigured, false);
    assertNoSecretLeak(redacted, [synthSecret], 'deep-redacted');
    assert.equal(JSON.stringify(redacted).includes('sec.db.auth_entry'), false);
    assert.equal(JSON.stringify(redacted).includes('[Circular]'), true);
    assert.equal(JSON.stringify(redacted).includes('[REDACTED]'), true);
  });

  it('4. protects errors, stacks, HTTP responses, logs, metrics, traces, provenance, and handles throwing getters', () => {
    const synthSecret = ['syn', 'beta', 'err99'].join('-');
    const causeErr = new Error(`upstream failed with ${synthSecret}`);
    const topErr = new Error(`request sec.api.sign_entry failed with ${synthSecret}`, { cause: causeErr });

    const safeExc = redactErrorForOutput(topErr, { context: 'exception', knownSecrets: [synthSecret] });
    assert.equal(safeExc.containsSensitiveData, false);
    assertNoSecretLeak(safeExc, [synthSecret], 'exception-output');
    assert.equal(safeExc.message.includes('sec.api.sign_entry'), false);

    const safeHttp = redactForHttpResponse(
      { error: topErr, stack: topErr.stack, internalDetails: synthSecret, status: 500 },
      [synthSecret],
    ) as Record<string, unknown>;
    assert.equal('stack' in safeHttp, false);
    assert.equal('internalDetails' in safeHttp, false);
    assertNoSecretLeak(safeHttp, [synthSecret], 'http-output');

    const safeLog = redactForLog({ msg: `leaked=${synthSecret}`, ref: 'sec.db.auth_entry' }, [synthSecret]);
    assertNoSecretLeak(safeLog, [synthSecret], 'log-output');

    const safeAttrs = redactForMetricsOrTrace(
      { route: '/api/health', token: synthSecret, ref: 'sec.db.auth_entry', count: 3 },
      [synthSecret],
      'trace',
    );
    assert.equal(safeAttrs.count, 3);
    assert.equal(safeAttrs.token, '[REDACTED]');
    assertNoSecretLeak(safeAttrs, [synthSecret], 'trace-attrs');

    const safeProv = redactProvenance(
      { source: 'sec.db.auth_entry', value: synthSecret, safe: 'ok' },
      [synthSecret],
    );
    assertNoSecretLeak(safeProv, [synthSecret], 'provenance');

    // Throwing getter and depth overflow must fail closed to [REDACTION_FAILED_SAFE].
    const hostile: Record<string, unknown> = {};
    Object.defineProperty(hostile, 'bad', {
      enumerable: true,
      get() {
        throw new Error(synthSecret);
      },
    });
    const safeHostile = redactSensitiveValueDeep(hostile, { knownSecrets: [synthSecret] }) as Record<string, unknown>;
    assert.equal(safeHostile.bad, '[REDACTION_FAILED_SAFE]');
    assertNoSecretLeak(safeHostile, [synthSecret], 'hostile-getter');

    const deepObj = { a: { b: { c: { d: synthSecret } } } };
    const shallowRedacted = redactSensitiveValueDeep(deepObj, { maxDepth: 2, knownSecrets: [synthSecret] });
    assert.equal(JSON.stringify(shallowRedacted).includes('[REDACTION_FAILED_SAFE]'), true);
    assertNoSecretLeak(shallowRedacted, [synthSecret], 'depth-cap');

    // Scanner positively flags raw, URL-encoded, and base64 leaks without echoing the secret.
    const leakCheck = scanForSyntheticSecretLeak(
      `raw=${synthSecret} b64=${Buffer.from(synthSecret, 'utf8').toString('base64')}`,
      [synthSecret],
      'scanner-negative',
    );
    assert.equal(leakCheck.leaked, true);
    assert.equal(leakCheck.containsSecretValue, false);
    assert.equal(JSON.stringify(leakCheck).includes(synthSecret), false);
    assert.throws(
      () => assertNoSecretLeak({ leak: synthSecret }, [synthSecret], 'assert-negative'),
      (err: unknown) => err instanceof SecretProtectionError && err.code === 'SECRET_LEAK_DETECTED',
    );
  });

  it('5. integrates with Composition Root, isolates parallel runtime sessions, and disposes on shutdown', async () => {
    const valA = ['sess', 'a', '100'].join('-');
    const valB = ['sess', 'b', '200'].join('-');
    const makeRef = (providerId: string): SecretReference => ({
      referenceId: 'sec.db.session_key',
      providerId,
      secretKey: 'SESSION_KEY',
      version: 'v1',
      ownerId: 'mod.server.db',
      allowedRoles: ['api'],
      allowedComponents: ['rt.host.composition-root'],
      required: true,
    });
    const provA = createInMemorySecretsProvider({
      providerId: 'f212.prov.a',
      ownerId: 'mod.server.config',
      allowedRoles: ['api'],
      supportedVersions: ['v1'],
      entries: { SESSION_KEY: { v1: valA } },
    });
    const provB = createInMemorySecretsProvider({
      providerId: 'f212.prov.b',
      ownerId: 'mod.server.config',
      allowedRoles: ['api'],
      supportedVersions: ['v1'],
      entries: { SESSION_KEY: { v1: valB } },
    });

    const [bootA, bootB] = await Promise.all([
      bootstrapApiProcess({
        correlationId: 'inst-a',
        configSource: createMemoryConfigSource('f212-a', { NODE_ENV: 'test', PORT: '3201' }),
        secretsProviders: [provA],
        secretReferences: [makeRef('f212.prov.a')],
        logger: () => undefined,
      }),
      bootstrapApiProcess({
        correlationId: 'inst-b',
        configSource: createMemoryConfigSource('f212-b', { NODE_ENV: 'test', PORT: '3202' }),
        secretsProviders: [provB],
        secretReferences: [makeRef('f212.prov.b')],
        logger: () => undefined,
      }),
    ]);

    assert.notEqual(bootA.secretProtection.sessionId, bootB.secretProtection.sessionId);
    assert.throws(
      () => bootA.secretProtection.assertSessionIsolation(bootB.secretProtection.sessionId),
      (err: unknown) => err instanceof SecretProtectionError && err.code === 'SECRET_SESSION_MISMATCH',
    );

    const leaseA = bootA.secretProtection.acquireLease({
      referenceId: 'sec.db.session_key',
      ownerId: 'mod.server.db',
      componentId: 'rt.host.composition-root',
      declaredReferenceIds: ['sec.db.session_key'],
      sensitivityClass: 'restricted_credential',
    });
    const leaseB = bootB.secretProtection.acquireLease({
      referenceId: 'sec.db.session_key',
      ownerId: 'mod.server.db',
      componentId: 'rt.host.composition-root',
      declaredReferenceIds: ['sec.db.session_key'],
      sensitivityClass: 'restricted_credential',
    });

    assert.equal(leaseA.withSecretString('rt.host.composition-root', 'api', ['sec.db.session_key'], (v) => v), valA);
    assert.equal(leaseB.withSecretString('rt.host.composition-root', 'api', ['sec.db.session_key'], (v) => v), valB);

    assertNoSecretLeak(bootA.configuration.getSnapshot(), [valA, valB], 'bootA-config');
    assertNoSecretLeak(bootA.secretProtection.getDiagnostics(), [valA, valB], 'bootA-diags');
    assertNoSecretLeak(bootA.securityPosture, [valA, valB], 'bootA-posture');

    await bootA.result.shutdown();
    assert.equal(bootA.secretProtection.isDisposed(), true);
    assert.equal(leaseA.isDisposed(), true);
    assert.equal(bootB.secretProtection.isDisposed(), false);

    await bootB.result.shutdown();
    assert.equal(bootB.secretProtection.isDisposed(), true);
    assert.equal(leaseB.isDisposed(), true);
  });
});
