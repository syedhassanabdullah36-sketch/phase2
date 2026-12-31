import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  assertNoSecretValuesInConfig,
  bootstrapApiProcess,
  bootstrapProcess,
  buildProcessContainer,
  createEnvSnapshotSecretsProvider,
  createInMemorySecretsProvider,
  createMemoryConfigSource,
  createSecretsRegistry,
  createSecretsResolver,
  createTestSecretFixtures,
  redactReferenceId,
  RUNTIME_TOKENS,
  SECRETS_PROVIDER_CONTRACT_VERSION,
  SECRETS_PROVIDER_METADATA,
  SecretsProviderError,
  toSafeSecretDiagnostic,
  validateSecretReference,
  type SecretLookupRequest,
  type SecretReference,
} from '../server/runtime/index.ts';
import { validateSecretsProvider } from '../scripts/verify-secrets-provider.mjs';

const TEST_ROOT = process.cwd();

describe('F2.11 — Secrets Provider Abstraction & Resolution', () => {
  it('1. passes live validator and rejects tampered negative fixture', () => {
    const live = validateSecretsProvider({ root: TEST_ROOT });
    assert.equal(live.ok, true, live.errors.join('; '));
    assert.equal(live.stats.versionOk, true);
    assert.equal(live.stats.noDirectEnv, true);
    assert.equal(live.stats.redactionOk, true);
    assert.equal(live.stats.boundedCancelOk, true);
    assert.equal(live.stats.closureEncapsulationOk, true);
    assert.equal(live.stats.compRootIntegrated, true);
    assert.equal(live.stats.f210Ok, true);
    assert.equal(live.stats.rtEx01Preserved, true);
    assert.equal(SECRETS_PROVIDER_CONTRACT_VERSION, 'f2.11.v1');
    assert.equal(SECRETS_PROVIDER_METADATA.implementsSecretRotation, false);
    assert.equal(SECRETS_PROVIDER_METADATA.implementsExpiryManagement, false);
    assert.equal(SECRETS_PROVIDER_METADATA.implementsAutomatedRefresh, false);
    assert.equal(SECRETS_PROVIDER_METADATA.implementsFullAccessAudit, false);
    assert.equal(SECRETS_PROVIDER_METADATA.implementsAuthentication, false);
    assert.equal(SECRETS_PROVIDER_METADATA.implementsTenantAuthorization, false);
    assert.equal(SECRETS_PROVIDER_METADATA.embedsSecretsInConfig, false);
    assert.equal(SECRETS_PROVIDER_METADATA.usesVendorSdk, false);

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'distrova-f211-neg-'));
    try {
      const bad = validateSecretsProvider({ root: tmp });
      assert.equal(bad.ok, false);
      assert.ok(bad.errors.some((e) => e.includes('server/runtime/secrets.ts')));
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('2. enforces provider registration, ownership, duplicate rejection, lock, and reference validation', () => {
    const fixtures = createTestSecretFixtures();
    const registry = createSecretsRegistry();
    registry.registerProvider(fixtures.provider);
    registry.registerReference(fixtures.references[0]);

    assert.throws(
      () => registry.registerProvider(fixtures.provider),
      (err: unknown) => err instanceof SecretsProviderError && err.code === 'SECRET_DUPLICATE_PROVIDER',
    );
    assert.throws(
      () => registry.registerReference(fixtures.references[0]),
      (err: unknown) => err instanceof SecretsProviderError && err.code === 'SECRET_DUPLICATE_REFERENCE',
    );

    assert.throws(
      () =>
        validateSecretReference({
          ...fixtures.references[0],
          referenceId: 'bad-ref-format',
        }),
      (err: unknown) => err instanceof SecretsProviderError && err.code === 'SECRET_INVALID_REFERENCE',
    );
    assert.throws(
      () =>
        validateSecretReference({
          ...fixtures.references[0],
          version: 'latest',
        }),
      (err: unknown) => err instanceof SecretsProviderError && err.code === 'SECRET_UNSUPPORTED_VERSION',
    );
    assert.throws(
      () =>
        validateSecretReference({
          ...fixtures.references[0],
          ownerId: 'invalid.owner',
        }),
      (err: unknown) => err instanceof SecretsProviderError && err.code === 'SECRET_INVALID_REFERENCE',
    );
    assert.throws(
      () =>
        validateSecretReference({
          ...fixtures.references[0],
          allowedRoles: [],
        }),
      (err: unknown) => err instanceof SecretsProviderError && err.code === 'SECRET_INVALID_REFERENCE',
    );
    assert.throws(
      () =>
        validateSecretReference({
          ...fixtures.references[0],
          allowedComponents: [],
        }),
      (err: unknown) => err instanceof SecretsProviderError && err.code === 'SECRET_INVALID_REFERENCE',
    );
    assert.throws(
      () =>
        validateSecretReference({
          ...fixtures.references[0],
          ...({ password: ['no', 'embed'].join('-') } as Record<string, unknown>),
        } as SecretReference),
      (err: unknown) => err instanceof SecretsProviderError && err.code === 'SECRET_VALUE_EXPOSURE_BLOCKED',
    );

    registry.lock();
    assert.equal(registry.isLocked(), true);
    assert.throws(
      () => registry.registerReference(fixtures.references[1]),
      (err: unknown) => err instanceof SecretsProviderError && err.code === 'SECRET_REGISTRY_LOCKED',
    );
  });

  it('3. resolves deterministically, supports multiple providers, and encapsulates values from logs/JSON/traces', async () => {
    const fixtures = createTestSecretFixtures();
    const snapVal = ['snap', 'fixture', '999'].join('-');
    const envProvider = createEnvSnapshotSecretsProvider({
      providerId: 'test.env.snapshot',
      ownerId: 'mod.server.config',
      allowedRoles: ['api'],
      version: 'v1',
      snapshot: { SNAP_ENTRY: snapVal },
    });
    const snapRef: SecretReference = {
      referenceId: 'sec.ext.snap_entry',
      providerId: 'test.env.snapshot',
      secretKey: 'SNAP_ENTRY',
      version: 'v1',
      ownerId: 'mod.server.config',
      allowedRoles: ['api'],
      allowedComponents: ['rt.host.composition-root'],
      required: false,
    };

    const registry = createSecretsRegistry()
      .registerProvider(fixtures.provider)
      .registerProvider(envProvider)
      .registerReference(fixtures.references[0])
      .registerReference(fixtures.references[1])
      .registerReference(snapRef)
      .lock();

    const resolver = createSecretsResolver(registry);
    // Reverse input order — bundle must resolve deterministically in sorted referenceId order.
    const bundle = await resolver.resolveMany(
      ['sec.ext.snap_entry', 'sec.db.auth_entry', 'sec.api.sign_entry'],
      { role: 'api', componentId: 'rt.host.composition-root' },
    );

    assert.deepEqual(bundle.listReferenceIds(), [
      'sec.api.sign_entry',
      'sec.db.auth_entry',
      'sec.ext.snap_entry',
    ]);
    assert.equal(
      bundle.get('sec.db.auth_entry').revealValue('rt.host.composition-root', 'api'),
      fixtures.syntheticValues['sec.db.auth_entry'],
    );
    assert.equal(
      bundle.get('sec.ext.snap_entry').revealValue('rt.host.composition-root', 'api'),
      snapVal,
    );

    const metadata = await resolver.getMetadata('sec.db.auth_entry', {
      role: 'api',
      componentId: 'rt.host.composition-root',
    });
    assert.equal(metadata.containsSecretValue, false);
    assert.equal(metadata.redactedReferenceId, redactReferenceId('sec.db.auth_entry'));

    const serializedBundle = JSON.stringify(bundle);
    const serializedHandle = JSON.stringify(bundle.get('sec.db.auth_entry'));
    const stringifiedHandle = bundle.get('sec.db.auth_entry').toString();
    const serializedTrace = JSON.stringify(resolver.getTraceLog());

    for (const secretVal of [
      fixtures.syntheticValues['sec.db.auth_entry'],
      fixtures.syntheticValues['sec.api.sign_entry'],
      snapVal,
    ]) {
      assert.equal(serializedBundle.includes(secretVal), false);
      assert.equal(serializedHandle.includes(secretVal), false);
      assert.equal(stringifiedHandle.includes(secretVal), false);
      assert.equal(serializedTrace.includes(secretVal), false);
    }
  });

  it('4. handles missing, invalid, malformed, unsupported version, unavailable, timeout, and cancellation safely', async () => {
    const leakedCandidate = ['sensitive', 'val', 'xyz'].join('-');
    const registry = createSecretsRegistry()
      .registerProvider(
        createInMemorySecretsProvider({
          providerId: 'test.mem.missing',
          ownerId: 'mod.server.config',
          allowedRoles: ['api'],
          supportedVersions: ['v1'],
          entries: {},
        }),
      )
      .registerProvider(
        createInMemorySecretsProvider({
          providerId: 'test.mem.malformed',
          ownerId: 'mod.server.config',
          allowedRoles: ['api'],
          supportedVersions: ['v1'],
          entries: {},
          rawResponseOverride: () => ({
            providerId: 'wrong.provider',
            secretKey: 'MALFORMED',
            version: 'v1',
            value: leakedCandidate,
          }),
        }),
      )
      .registerProvider(
        createInMemorySecretsProvider({
          providerId: 'test.mem.badver',
          ownerId: 'mod.server.config',
          allowedRoles: ['api'],
          supportedVersions: ['v1'],
          entries: {},
          rawResponseOverride: (req: SecretLookupRequest) => ({
            providerId: 'test.mem.badver',
            secretKey: req.secretKey,
            version: 'v2',
            value: leakedCandidate,
          }),
        }),
      )
      .registerProvider(
        createInMemorySecretsProvider({
          providerId: 'test.mem.down',
          ownerId: 'mod.server.config',
          allowedRoles: ['api'],
          supportedVersions: ['v1'],
          entries: {},
          isAvailable: false,
        }),
      )
      .registerProvider(
        createInMemorySecretsProvider({
          providerId: 'test.mem.slow',
          ownerId: 'mod.server.config',
          allowedRoles: ['api'],
          supportedVersions: ['v1'],
          entries: { SLOW_KEY: { v1: ['slow', 'entry', '001'].join('-') } },
          delayMs: 250,
        }),
      )
      .registerProvider(
        createInMemorySecretsProvider({
          providerId: 'test.mem.throw',
          ownerId: 'mod.server.config',
          allowedRoles: ['api'],
          supportedVersions: ['v1'],
          entries: {},
          simulateFailureMessage: `boom password=${leakedCandidate}`,
        }),
      )
      .registerReference({
        referenceId: 'sec.test.missing',
        providerId: 'test.mem.missing',
        secretKey: 'ABSENT',
        version: 'v1',
        ownerId: 'mod.server.config',
        allowedRoles: ['api'],
        allowedComponents: ['rt.host.composition-root'],
        required: false,
      })
      .registerReference({
        referenceId: 'sec.test.malformed',
        providerId: 'test.mem.malformed',
        secretKey: 'MALFORMED',
        version: 'v1',
        ownerId: 'mod.server.config',
        allowedRoles: ['api'],
        allowedComponents: ['rt.host.composition-root'],
        required: false,
      })
      .registerReference({
        referenceId: 'sec.test.badver',
        providerId: 'test.mem.badver',
        secretKey: 'BADVER',
        version: 'v1',
        ownerId: 'mod.server.config',
        allowedRoles: ['api'],
        allowedComponents: ['rt.host.composition-root'],
        required: false,
      })
      .registerReference({
        referenceId: 'sec.test.down',
        providerId: 'test.mem.down',
        secretKey: 'DOWN',
        version: 'v1',
        ownerId: 'mod.server.config',
        allowedRoles: ['api'],
        allowedComponents: ['rt.host.composition-root'],
        required: false,
      })
      .registerReference({
        referenceId: 'sec.test.slow',
        providerId: 'test.mem.slow',
        secretKey: 'SLOW_KEY',
        version: 'v1',
        ownerId: 'mod.server.config',
        allowedRoles: ['api'],
        allowedComponents: ['rt.host.composition-root'],
        required: false,
      })
      .registerReference({
        referenceId: 'sec.test.throw',
        providerId: 'test.mem.throw',
        secretKey: 'THROW_KEY',
        version: 'v1',
        ownerId: 'mod.server.config',
        allowedRoles: ['api'],
        allowedComponents: ['rt.host.composition-root'],
        required: false,
      })
      .lock();

    const resolver = createSecretsResolver(registry, { defaultTimeoutMs: 500 });
    const ctx = { role: 'api' as const, componentId: 'rt.host.composition-root' };

    assert.equal(await resolver.checkProviderAvailability('test.mem.down'), false);
    assert.equal(await resolver.checkProviderAvailability('test.mem.missing'), true);

    await assert.rejects(
      () => resolver.resolve('not-valid', ctx),
      (err: unknown) => err instanceof SecretsProviderError && err.code === 'SECRET_INVALID_REFERENCE',
    );
    await assert.rejects(
      () => resolver.resolve('sec.test.missing', ctx),
      (err: unknown) => err instanceof SecretsProviderError && err.code === 'SECRET_MISSING',
    );
    await assert.rejects(
      () => resolver.resolve('sec.test.malformed', ctx),
      (err: unknown) => {
        if (!(err instanceof SecretsProviderError)) return false;
        const diag = toSafeSecretDiagnostic(err);
        return (
          err.code === 'SECRET_MALFORMED_RESPONSE' &&
          diag.containsSensitiveData === false &&
          !diag.safeMessage.includes(leakedCandidate)
        );
      },
    );
    await assert.rejects(
      () => resolver.resolve('sec.test.badver', ctx),
      (err: unknown) => err instanceof SecretsProviderError && err.code === 'SECRET_UNSUPPORTED_VERSION',
    );
    await assert.rejects(
      () => resolver.resolve('sec.test.down', ctx),
      (err: unknown) => err instanceof SecretsProviderError && err.code === 'SECRET_PROVIDER_UNAVAILABLE',
    );
    await assert.rejects(
      () => resolver.resolve('sec.test.throw', ctx),
      (err: unknown) => {
        if (!(err instanceof SecretsProviderError)) return false;
        const diag = toSafeSecretDiagnostic(err);
        return (
          err.code === 'SECRET_PROVIDER_UNAVAILABLE' &&
          !err.message.includes(leakedCandidate) &&
          !diag.safeMessage.includes(leakedCandidate)
        );
      },
    );
    await assert.rejects(
      () => resolver.resolve('sec.test.slow', { ...ctx, timeoutMs: 25 }),
      (err: unknown) => err instanceof SecretsProviderError && err.code === 'SECRET_RESOLUTION_TIMEOUT',
    );

    const preAborted = new AbortController();
    preAborted.abort();
    await assert.rejects(
      () => resolver.resolve('sec.test.slow', { ...ctx, signal: preAborted.signal }),
      (err: unknown) => err instanceof SecretsProviderError && err.code === 'SECRET_RESOLUTION_CANCELLED',
    );

    const midFlight = new AbortController();
    const cancelPromise = resolver.resolve('sec.test.slow', { ...ctx, signal: midFlight.signal });
    setTimeout(() => midFlight.abort(), 20);
    await assert.rejects(
      () => cancelPromise,
      (err: unknown) => err instanceof SecretsProviderError && err.code === 'SECRET_RESOLUTION_CANCELLED',
    );
  });

  it('5. enforces role/component access boundaries and blocks secret keys in ordinary config', async () => {
    const fixtures = createTestSecretFixtures();
    const registry = createSecretsRegistry()
      .registerProvider(fixtures.provider)
      .registerReference(fixtures.references[0])
      .registerReference(fixtures.references[1])
      .lock();
    const resolver = createSecretsResolver(registry);

    await assert.rejects(
      () => resolver.resolve('sec.api.sign_entry', { role: 'worker', componentId: 'rt.host.composition-root' }),
      (err: unknown) => err instanceof SecretsProviderError && err.code === 'SECRET_UNAUTHORIZED_ACCESS',
    );
    await assert.rejects(
      () => resolver.resolve('sec.db.auth_entry', { role: 'api', componentId: 'rt.svc.health' }),
      (err: unknown) => err instanceof SecretsProviderError && err.code === 'SECRET_UNAUTHORIZED_ACCESS',
    );

    const handle = await resolver.resolve('sec.db.auth_entry', {
      role: 'api',
      componentId: 'rt.host.composition-root',
    });
    assert.throws(
      () => handle.revealValue('rt.svc.health', 'api'),
      (err: unknown) => err instanceof SecretsProviderError && err.code === 'SECRET_UNAUTHORIZED_ACCESS',
    );
    assert.throws(
      () => handle.revealValue('rt.host.composition-root', 'cli'),
      (err: unknown) => err instanceof SecretsProviderError && err.code === 'SECRET_UNAUTHORIZED_ACCESS',
    );

    assert.throws(
      () => assertNoSecretValuesInConfig({ nested: { secretValue: ['x', 'y'].join('-') } }),
      (err: unknown) => err instanceof SecretsProviderError && err.code === 'SECRET_VALUE_EXPOSURE_BLOCKED',
    );
    assert.doesNotThrow(() =>
      assertNoSecretValuesInConfig({
        infrastructure: { postgres: { passwordConfigured: false } },
      }),
    );
  });

  it('6. resolves required secrets strictly before Composition Root init and isolates parallel instances', async () => {
    const eventsA: string[] = [];
    const valA = ['inst', 'a', '001'].join('-');
    const valB = ['inst', 'b', '002'].join('-');
    let lookupsA = 0;

    const providerA = createInMemorySecretsProvider({
      providerId: 'inst.mem.a',
      ownerId: 'mod.server.config',
      allowedRoles: ['api'],
      supportedVersions: ['v1'],
      entries: {},
      rawResponseOverride: (req) => {
        lookupsA += 1;
        eventsA.push(`secret:${req.redactedReferenceId}`);
        return {
          providerId: 'inst.mem.a',
          secretKey: req.secretKey,
          version: req.version,
          value: valA,
        };
      },
    });
    const providerB = createInMemorySecretsProvider({
      providerId: 'inst.mem.b',
      ownerId: 'mod.server.config',
      allowedRoles: ['api'],
      supportedVersions: ['v1'],
      entries: { SHARED_KEY: { v1: valB } },
    });

    const refA: SecretReference = {
      referenceId: 'sec.db.instance_key',
      providerId: 'inst.mem.a',
      secretKey: 'SHARED_KEY',
      version: 'v1',
      ownerId: 'mod.server.db',
      allowedRoles: ['api'],
      allowedComponents: ['rt.host.composition-root'],
      required: true,
    };
    const refB: SecretReference = {
      ...refA,
      providerId: 'inst.mem.b',
    };

    const [bootA, bootB] = await Promise.all([
      bootstrapApiProcess({
        configSource: createMemoryConfigSource('mem-a', { NODE_ENV: 'test', PORT: '3101' }),
        secretsProviders: [providerA],
        secretReferences: [refA],
        logger: (ev) => {
          if (ev.phase === 'INITIALIZING') eventsA.push(`boot:${ev.componentId ?? ev.eventName}`);
        },
      }),
      bootstrapApiProcess({
        configSource: createMemoryConfigSource('mem-b', { NODE_ENV: 'test', PORT: '3102' }),
        secretsProviders: [providerB],
        secretReferences: [refB],
        logger: () => undefined,
      }),
    ]);

    assert.equal(lookupsA, 1);
    assert.ok(eventsA.length > 0 && eventsA[0].startsWith('secret:'));
    assert.equal(
      bootA.resolvedSecrets.get('sec.db.instance_key').revealValue('rt.host.composition-root', 'api'),
      valA,
    );
    assert.equal(
      bootB.resolvedSecrets.get('sec.db.instance_key').revealValue('rt.host.composition-root', 'api'),
      valB,
    );
    assert.equal(JSON.stringify(bootA.resolvedSecrets).includes(valA), false);
    assert.equal(JSON.stringify(bootA.configuration.getSnapshot()).includes(valA), false);

    // Worker container resolves its own isolated SecretsResolver without touching API secrets.
    const workerContainer = buildProcessContainer({
      role: 'worker',
      configSource: createMemoryConfigSource('mem-worker', { NODE_ENV: 'test' }),
      secretsProviders: [providerB],
      secretReferences: [refB],
    });
    const workerResolver = workerContainer.resolve(RUNTIME_TOKENS.secretsResolver);
    assert.ok(workerResolver.contractVersion === SECRETS_PROVIDER_CONTRACT_VERSION);
    await assert.rejects(
      () =>
        workerResolver.resolve('sec.db.instance_key', {
          role: 'worker',
          componentId: 'rt.exec.worker',
        }),
      (err: unknown) => err instanceof SecretsProviderError && err.code === 'SECRET_UNAUTHORIZED_ACCESS',
    );

    // Missing required secret aborts bootstrapProcess before initializing components.
    const emptyProvider = createInMemorySecretsProvider({
      providerId: 'inst.mem.a',
      ownerId: 'mod.server.config',
      allowedRoles: ['api'],
      supportedVersions: ['v1'],
      entries: {},
    });
    await assert.rejects(
      () =>
        bootstrapProcess({
          role: 'api',
          configSource: createMemoryConfigSource('mem-fail', { NODE_ENV: 'test', PORT: '3103' }),
          secretsProviders: [emptyProvider],
          secretReferences: [refA],
          logger: () => undefined,
        }),
      (err: unknown) => err instanceof SecretsProviderError && err.code === 'SECRET_MISSING',
    );

    await bootA.result.shutdown();
    await bootB.result.shutdown();
  });
});
