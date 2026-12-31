import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { validateConfigurationArchitecture } from '../scripts/verify-configuration-architecture.mjs';
import {
  assertNoSensitiveConfigKeys,
  bootstrapApiProcess,
  buildProcessContainer,
  CONFIGURATION_NAMESPACE_OWNERS,
  CONFIGURATION_SCHEMA_VERSION,
  ConfigurationError,
  createMemoryConfigSource,
  createProcessEnvSource,
  createRuntimeConfiguration,
  RUNTIME_TOKENS,
} from '../server/runtime/index.ts';

const ROOT = process.cwd();

describe('F2.05 centralized configuration architecture', () => {
  it('passes live configuration validator and detects unauthorized process.env & bad ownership', () => {
    const live = validateConfigurationArchitecture({ root: ROOT });
    assert.equal(live.ok, true, live.errors.join('\n'));
    assert.equal(live.stats.filesChecked, 3);
    assert.equal(live.stats.namespacesVerified, 5);
    assert.equal(live.stats.ownersVerified, 5);
    assert.equal(live.stats.versionBoundaryPresent, true);
    assert.equal(live.stats.secretsNonClaimOk, true);
    assert.equal(live.stats.compRootIntegrated, true);
    assert.equal(live.stats.unauthorizedEnvCount, 0);
    assert.equal(live.stats.f204Ok, true);
    assert.equal(live.stats.rtEx01Preserved, true);

    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'distrova-f205-'));
    try {
      const filesToCopy = [
        'docs/runtime-architecture-registry.json',
        'docs/module-ownership-registry.json',
        'server.ts',
        'server/events/eventBus.ts',
        'server/config/env.ts',
        'server/config/architecture.ts',
        'server/runtime/types.ts',
        'server/runtime/bootstrap.ts',
        'server/runtime/container.ts',
        'server/runtime/dependencyGraph.ts',
        'server/runtime/compositionRoot.ts',
        'server/runtime/index.ts',
      ];
      for (const rel of filesToCopy) {
        const dest = path.join(tmpRoot, rel);
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.copyFileSync(path.join(ROOT, rel), dest);
      }

      // Inject unauthorized direct process.env access and invalid namespace owner
      fs.mkdirSync(path.join(tmpRoot, 'server/modules'), { recursive: true });
      fs.writeFileSync(
        path.join(tmpRoot, 'server/modules/sneaky.ts'),
        'export const bad = () => process.env.SECRET_VALUE;\n',
        'utf8',
      );
      const archPath = path.join(tmpRoot, 'server/config/architecture.ts');
      fs.writeFileSync(
        archPath,
        fs.readFileSync(archPath, 'utf8').replace("infrastructure: 'mod.server.db'", "infrastructure: 'mod.server.ghost'"),
        'utf8',
      );

      const failed = validateConfigurationArchitecture({ root: tmpRoot });
      assert.equal(failed.ok, false);
      assert.equal(failed.stats.unauthorizedEnvCount, 1);
      assert.equal(
        failed.errors.some((e: string) => e.includes('server/modules/sneaky.ts')),
        true,
      );
      assert.equal(
        failed.errors.some((e: string) => e.includes('unknown F1.04 ownerId "mod.server.ghost"')),
        true,
      );
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('separates all 5 typed namespaces, enforces deep immutability, and isolates runtime instances', () => {
    const srcA = createMemoryConfigSource('mem-a', {
      NODE_ENV: 'test',
      PORT: '4100',
      ALLOWED_ORIGINS: 'http://localhost:4100',
    });
    const srcB = createMemoryConfigSource('mem-b', {
      NODE_ENV: 'development',
      PORT: '4200',
      ALLOWED_ORIGINS: 'http://localhost:4200',
    });

    const cfgA = createRuntimeConfiguration({ role: 'api', source: srcA });
    const cfgB = createRuntimeConfiguration({ role: 'api', source: srcB });

    assert.equal(cfgA.schemaVersion, CONFIGURATION_SCHEMA_VERSION);
    assert.deepEqual(cfgA.getSnapshot().ownership, CONFIGURATION_NAMESPACE_OWNERS);
    assert.equal(cfgA.getNamespace('runtime').port, 4100);
    assert.equal(cfgB.getNamespace('runtime').port, 4200);
    assert.equal(cfgA.getNamespace('environment').isTest, true);
    assert.equal(cfgB.getNamespace('environment').isDevelopment, true);
    assert.equal(cfgA.getNamespace('features').apiServingEnabled, true);
    assert.equal(cfgA.getNamespace('features').secretsManagerEnabled, false);
    assert.equal(cfgA.getApiPort(), 4100);

    // Deep immutability enforced at every nested level
    const snap = cfgA.getSnapshot();
    assert.equal(Object.isFrozen(snap), true);
    assert.equal(Object.isFrozen(snap.application), true);
    assert.equal(Object.isFrozen(snap.application.allowedOrigins), true);
    assert.equal(Object.isFrozen(snap.runtime), true);
    assert.equal(Object.isFrozen(snap.infrastructure), true);
    assert.equal(Object.isFrozen(snap.infrastructure.postgres), true);
    assert.equal(Object.isFrozen(snap.features), true);
    assert.equal(Object.isFrozen(snap.environment), true);
    assert.throws(() => {
      (snap.application as { serviceName: string }).serviceName = 'mutated';
    }, TypeError);
  });

  it('enforces strict process-role separation and rejects missing/invalid/version-mismatch config', () => {
    const workerCfg = createRuntimeConfiguration({
      role: 'worker',
      source: createMemoryConfigSource('mem-worker', { NODE_ENV: 'test', PORT: '9999' }),
    });
    assert.equal(workerCfg.getNamespace('runtime').role, 'worker');
    assert.equal(workerCfg.getNamespace('runtime').port, null);
    assert.equal(workerCfg.getNamespace('features').apiServingEnabled, false);
    assert.equal(workerCfg.getNamespace('features').workerExecutionEnabled, false);
    assert.throws(
      () => workerCfg.getApiPort(),
      (err: unknown) => err instanceof ConfigurationError && err.code === 'CONFIG_ROLE_MISMATCH',
    );

    assert.throws(
      () => createRuntimeConfiguration({ role: 'api' }),
      (err: unknown) => err instanceof ConfigurationError && err.code === 'CONFIG_MISSING_REQUIRED',
    );
    assert.throws(
      () =>
        createRuntimeConfiguration({
          role: 'api',
          source: createMemoryConfigSource('mem-bad', { NODE_ENV: 'invalid' }),
        }),
      (err: unknown) => err instanceof ConfigurationError && err.code === 'CONFIG_INVALID_VALUE',
    );
    assert.throws(
      () =>
        createRuntimeConfiguration({
          role: 'api',
          source: createMemoryConfigSource('mem-ver', { NODE_ENV: 'test' }),
          expectedSchemaVersion: 'f99.00.v1',
        }),
      (err: unknown) => err instanceof ConfigurationError && err.code === 'CONFIG_VERSION_MISMATCH',
    );
  });

  it('protects sensitive configuration values from exposure in diagnostics and key checks', () => {
    const syntheticPassword = ['pg', 'pw', 'f205', 'synthetic'].join('_');
    const cfg = createRuntimeConfiguration({
      role: 'api',
      source: createMemoryConfigSource('mem-sec', {
        NODE_ENV: 'test',
        POSTGRES_USER: 'app_user',
        POSTGRES_PASSWORD: syntheticPassword,
      }),
    });
    const diag = cfg.toSafeDiagnostics();
    const serialized = JSON.stringify(diag);
    assert.equal(diag.postgresConfigured, true);
    assert.equal(diag.postgresPasswordConfigured, true);
    assert.equal(diag.secretsManagerEnabled, false);
    assert.equal(serialized.includes(syntheticPassword), false);

    assert.throws(
      () => assertNoSensitiveConfigKeys({ postgresPassword: 'redacted' }),
      (err: unknown) =>
        err instanceof ConfigurationError && err.code === 'CONFIG_SENSITIVE_EXPOSURE_BLOCKED',
    );

    // Process env source snapshot does not mutate when caller mutates original object
    const mutableEnv: NodeJS.ProcessEnv = { NODE_ENV: 'test', PORT: '3000' };
    const envSource = createProcessEnvSource(mutableEnv, 'test-env');
    mutableEnv.PORT = '9999';
    assert.equal(envSource.read().PORT, '3000');
  });

  it('integrates with Composition Root, DI container, and F2.02/F2.04 bootstrap without altering initOrder', async () => {
    const memSource = createMemoryConfigSource('mem-boot', {
      NODE_ENV: 'test',
      PORT: '4321',
      ALLOWED_ORIGINS: 'http://localhost:4321',
    });

    const container = buildProcessContainer({ role: 'api', configSource: memSource });
    const resolvedCfg = container.resolve(RUNTIME_TOKENS.runtimeConfiguration);
    assert.equal(resolvedCfg.getApiPort(), 4321);
    assert.equal(resolvedCfg.getSnapshot().sourceKind, 'provided_env');

    const workerContainer = buildProcessContainer({ role: 'worker', configSource: memSource });
    const workerCfg = workerContainer.resolve(RUNTIME_TOKENS.runtimeConfiguration);
    assert.equal(workerCfg.getNamespace('runtime').port, null);

    const { env, configuration, result } = await bootstrapApiProcess({
      configSource: memSource,
      logger: () => undefined,
    });
    assert.equal(env.port, 4321);
    assert.equal(configuration.getApiPort(), 4321);
    assert.equal(result.phase, 'READY');
    assert.deepEqual(result.initOrder, [
      'rt.svc.config',
      'rt.svc.failure-taxonomy',
      'rt.svc.health',
      'rt.svc.observability',
      'rt.host.composition-root',
    ]);
    await result.shutdown();
  });
});
