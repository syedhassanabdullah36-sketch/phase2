import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { validateConfigurationSchema } from '../scripts/verify-configuration-schema.mjs';
import { AiAuthorityLevel } from '../src/shared/constants.ts';
import {
  assertValidRuntimeConfiguration,
  bootstrapApiProcess,
  CONFIGURATION_NAMESPACE_OWNERS,
  CONFIGURATION_SCHEMA_EXTENSION,
  CONFIGURATION_SCHEMA_VERSION,
  ConfigurationSchemaError,
  createMemoryConfigSource,
  createRuntimeConfiguration,
  createValidatedRuntimeConfiguration,
  redactSensitiveValue,
  validateApplicationConfig,
  validateEnvironmentConfig,
  validateFeatureConfig,
  validateInfrastructureConfig,
  validateRuntimeConfig,
  validateRuntimeConfigurationSnapshot,
} from '../server/runtime/index.ts';

const ROOT = process.cwd();

function cloneSnapshot(role: 'api' | 'worker' | 'scheduler' | 'cli' = 'api'): Record<string, unknown> {
  const cfg = createRuntimeConfiguration({
    role,
    source: createMemoryConfigSource(`mem-${role}`, {
      NODE_ENV: 'test',
      PORT: '4300',
      ALLOWED_ORIGINS: 'http://localhost:4300',
    }),
  });
  return JSON.parse(JSON.stringify(cfg.getSnapshot())) as Record<string, unknown>;
}

describe('F2.06 configuration schema & validation', () => {
  it('passes live schema validator and catches missing composition root guard or premature extension flags', () => {
    const live = validateConfigurationSchema({ root: ROOT });
    assert.equal(live.ok, true, live.errors.join('\n'));
    assert.equal(live.stats.filesChecked, 2);
    assert.equal(live.stats.exportsVerified, 11);
    assert.equal(live.stats.nonClaimsVerified, 3);
    assert.equal(live.stats.protoGuardOk, true);
    assert.equal(live.stats.exactKeysOk, true);
    assert.equal(live.stats.redactionOk, true);
    assert.equal(live.stats.compRootIntegrated, true);
    assert.equal(live.stats.f205Ok, true);
    assert.equal(live.stats.rtEx01Preserved, true);

    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'distrova-f206-'));
    try {
      const filesToCopy = [
        'docs/runtime-architecture-registry.json',
        'docs/module-ownership-registry.json',
        'server.ts',
        'server/events/eventBus.ts',
        'server/config/env.ts',
        'server/config/architecture.ts',
        'server/config/schema.ts',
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

      const schemaPath = path.join(tmpRoot, 'server/config/schema.ts');
      fs.writeFileSync(
        schemaPath,
        fs.readFileSync(schemaPath, 'utf8').replace('supportsProfiles: false', 'supportsProfiles: true'),
        'utf8',
      );
      const compPath = path.join(tmpRoot, 'server/runtime/compositionRoot.ts');
      fs.writeFileSync(
        compPath,
        fs.readFileSync(compPath, 'utf8').replace(/assertValidRuntimeConfiguration/g, 'skippedValidation'),
        'utf8',
      );

      const failed = validateConfigurationSchema({ root: tmpRoot });
      assert.equal(failed.ok, false);
      assert.equal(failed.stats.compRootIntegrated, false);
      assert.equal(
        failed.errors.some((e: string) => e.includes('supportsProfiles')),
        true,
      );
      assert.equal(
        failed.errors.some((e: string) => e.includes('assertValidRuntimeConfiguration')),
        true,
      );
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('validates all five namespace schemas and enforces exact types, lengths, formats, and bounds', () => {
    const valid = cloneSnapshot('api');
    const result = validateRuntimeConfigurationSnapshot(valid, { expectedRole: 'api' });
    assert.equal(result.ok, true);
    assert.equal(result.schemaVersion, CONFIGURATION_SCHEMA_VERSION);
    assert.deepEqual(result.issues, []);

    // Application schema checks
    assert.deepEqual(validateApplicationConfig(valid.application), []);
    const credentialedOrigin = ['https://', 'u', ':', 'p', '@', 'app.example.com'].join('');
    const badApp = validateApplicationConfig({
      serviceName: 'bad name',
      aiAuthorityMode: 'autonomous',
      allowedOrigins: ['*', 'ftp://example.com', 'https://app.example.com/path', credentialedOrigin],
    });
    assert.equal(badApp.some((i) => i.path === 'application.serviceName' && i.category === 'MALFORMED'), true);
    assert.equal(badApp.some((i) => i.path === 'application.aiAuthorityMode' && i.category === 'UNSUPPORTED'), true);
    assert.equal(badApp.some((i) => i.path === 'application.allowedOrigins[0]' && i.category === 'UNSUPPORTED'), true);
    assert.equal(badApp.some((i) => i.path === 'application.allowedOrigins[1]' && i.category === 'UNSUPPORTED'), true);
    assert.equal(badApp.some((i) => i.path === 'application.allowedOrigins[2]' && i.category === 'MALFORMED'), true);
    assert.equal(badApp.some((i) => i.path === 'application.allowedOrigins[3]' && i.category === 'MALFORMED'), true);

    // Runtime schema checks
    assert.deepEqual(validateRuntimeConfig(valid.runtime), []);
    const badRt = validateRuntimeConfig({
      role: 'api',
      port: 70000,
      bootstrapTimeoutMs: 50,
      processIsolation: 'shared',
    });
    assert.equal(badRt.some((i) => i.path === 'runtime.port' && i.category === 'MALFORMED'), true);
    assert.equal(badRt.some((i) => i.path === 'runtime.bootstrapTimeoutMs' && i.category === 'MALFORMED'), true);
    assert.equal(badRt.some((i) => i.path === 'runtime.processIsolation' && i.category === 'UNSUPPORTED'), true);

    // Infrastructure schema checks
    assert.deepEqual(validateInfrastructureConfig(valid.infrastructure), []);
    const badInfra = validateInfrastructureConfig({
      postgres: {
        host: 'postgres://db.local',
        port: 0,
        database: 'distrova',
        user: '',
        passwordConfigured: false,
        ssl: true,
        isConfigured: true,
      },
      sqliteOffline: { filePath: '' },
    });
    assert.equal(badInfra.some((i) => i.path === 'infrastructure.postgres.host' && i.category === 'MALFORMED'), true);
    assert.equal(badInfra.some((i) => i.path === 'infrastructure.postgres.port' && i.category === 'MALFORMED'), true);
    assert.equal(badInfra.some((i) => i.path === 'infrastructure.postgres.isConfigured' && i.category === 'CONFLICT'), true);
    assert.equal(badInfra.some((i) => i.path === 'infrastructure.sqliteOffline.filePath' && i.category === 'MISSING'), true);

    // Features schema checks
    assert.deepEqual(validateFeatureConfig(valid.features, 'api'), []);
    const badFeatures = validateFeatureConfig(
      {
        apiServingEnabled: false,
        workerExecutionEnabled: true,
        schedulerExecutionEnabled: false,
        cliExecutionEnabled: false,
        liveDatabaseConnected: true,
        secretsManagerEnabled: true,
      },
      'api',
    );
    assert.equal(badFeatures.some((i) => i.path === 'features.apiServingEnabled' && i.category === 'CONFLICT'), true);
    assert.equal(badFeatures.some((i) => i.path === 'features.workerExecutionEnabled' && i.category === 'UNSUPPORTED'), true);
    assert.equal(badFeatures.some((i) => i.path === 'features.liveDatabaseConnected' && i.category === 'UNSUPPORTED'), true);
    assert.equal(badFeatures.some((i) => i.path === 'features.secretsManagerEnabled' && i.category === 'UNSUPPORTED'), true);

    // Environment schema checks
    assert.deepEqual(validateEnvironmentConfig(valid.environment), []);
    const badEnv = validateEnvironmentConfig({
      nodeEnv: 'production',
      isProduction: false,
      isTest: true,
      isDevelopment: false,
    });
    assert.equal(badEnv.some((i) => i.path === 'environment.isProduction' && i.category === 'CONFLICT'), true);
    assert.equal(badEnv.some((i) => i.path === 'environment.isTest' && i.category === 'CONFLICT'), true);

    // Non-positive/reverse cross-field check for postgres.isConfigured === false
    const badInfraFalse = validateInfrastructureConfig({
      postgres: {
        host: '127.0.0.1',
        port: 5432,
        database: 'distrova',
        user: 'app_user',
        passwordConfigured: true,
        ssl: false,
        isConfigured: false,
      },
      sqliteOffline: { filePath: './data/offline.sqlite' },
    });
    assert.equal(badInfraFalse.some((i) => i.path === 'infrastructure.postgres.isConfigured' && i.category === 'CONFLICT'), true);
  });

  it('enforces process-role nullability, cross-field consistency, and ownership checks', () => {
    for (const role of ['worker', 'scheduler', 'cli'] as const) {
      const snap = cloneSnapshot(role);
      const okRes = validateRuntimeConfigurationSnapshot(snap, { expectedRole: role });
      assert.equal(okRes.ok, true, okRes.issues.map((i) => i.message).join('; '));

      const rt = snap.runtime as Record<string, unknown>;
      rt.port = 3000;
      const conflictRes = validateRuntimeConfigurationSnapshot(snap, { expectedRole: role });
      assert.equal(conflictRes.ok, false);
      assert.equal(
        conflictRes.issues.some((i) => i.path === 'runtime.port' && i.category === 'CONFLICT'),
        true,
      );
    }

    const apiSnap = cloneSnapshot('api');
    (apiSnap.runtime as Record<string, unknown>).port = null;
    (apiSnap.application as Record<string, unknown>).serviceName = 'distrova-worker';
    (apiSnap.ownership as Record<string, unknown>).runtime = 'mod.server.ghost';
    const res = validateRuntimeConfigurationSnapshot(apiSnap, { expectedRole: 'worker' });
    assert.equal(res.ok, false);
    assert.equal(res.issues.some((i) => i.path === 'runtime.port' && i.category === 'CONFLICT'), true);
    assert.equal(res.issues.some((i) => i.path === 'runtime.role' && i.category === 'CONFLICT'), true);
    assert.equal(res.issues.some((i) => i.path === 'application.serviceName' && i.category === 'CONFLICT'), true);
    assert.equal(res.issues.some((i) => i.path === 'ownership.runtime' && i.category === 'CONFLICT'), true);

    assert.equal(
      validateRuntimeConfigurationSnapshot({
        ...cloneSnapshot('api'),
        ownership: CONFIGURATION_NAMESPACE_OWNERS,
      }).ok,
      true,
    );
  });

  it('rejects unknown fields, missing required fields, and prototype-pollution keys deterministically', () => {
    const snap = cloneSnapshot('api');
    snap.extraUnknownField = true;
    const pollutedApp: Record<string, unknown> = {
      serviceName: 'distrova-api',
      aiAuthorityMode: AiAuthorityLevel.AdvisoryOnly,
      allowedOrigins: ['http://localhost:4300'],
    };
    Object.defineProperty(pollutedApp, '__proto__', { value: { polluted: true }, enumerable: true });
    Object.defineProperty(pollutedApp, 'constructor', { value: 'bad', enumerable: true });
    snap.application = pollutedApp;
    delete snap.sourceId;

    const resA = validateRuntimeConfigurationSnapshot(snap);
    const resB = validateRuntimeConfigurationSnapshot(snap);
    assert.equal(resA.ok, false);
    assert.deepEqual(resA.issues, resB.issues);
    assert.equal(resA.issues.some((i) => i.path === 'sourceId' && i.category === 'MISSING'), true);
    assert.equal(resA.issues.some((i) => i.path === 'extraUnknownField' && i.category === 'UNSUPPORTED'), true);
    assert.equal(resA.issues.some((i) => i.path === 'application.__proto__' && i.category === 'MALFORMED'), true);
    assert.equal(resA.issues.some((i) => i.path === 'application.constructor' && i.category === 'MALFORMED'), true);
  });

  it('redacts sensitive values from error messages and diagnostics', () => {
    const fakeBearer = ['Bearer', 'eyJhbGciOiJIUzI1NiJ9.synthetic.sig'].join(' ');
    const fakePw = ['password', 'sup3r-secret-f206'].join('=');
    const fakeUrl = ['https://', 'admin', ':', 'topsecret', '@', 'localhost:5432/app'].join('');
    const redacted = redactSensitiveValue(`${fakeBearer} ${fakePw} ${fakeUrl}`);
    assert.equal(redacted.includes('eyJhbGciOiJIUzI1NiJ9'), false);
    assert.equal(redacted.includes('sup3r-secret-f206'), false);
    assert.equal(redacted.includes('topsecret'), false);
    assert.equal(redacted.includes('[REDACTED]'), true);

    const err = new ConfigurationSchemaError([
      {
        namespace: 'infrastructure',
        path: 'infrastructure.postgres.host',
        category: 'MALFORMED',
        message: `Rejected ${fakeUrl} with ${fakePw} and ${fakeBearer}`,
        remediation: `Remove ${fakePw}`,
      },
    ]);
    assert.equal(err.code, 'CONFIG_INVALID_VALUE');
    assert.equal(err.classification, 'VALIDATION');
    assert.equal(err.schemaVersion, CONFIGURATION_SCHEMA_VERSION);
    const serialized = JSON.stringify({ message: err.message, issues: err.issues });
    assert.equal(serialized.includes('topsecret'), false);
    assert.equal(serialized.includes('sup3r-secret-f206'), false);
    assert.equal(serialized.includes('eyJhbGciOiJIUzI1NiJ9'), false);
  });

  it('blocks bootstrap on invalid config, preserves immutability, and keeps F2.07–F2.09 flags false', async () => {
    assert.equal(CONFIGURATION_SCHEMA_EXTENSION.schemaVersion, CONFIGURATION_SCHEMA_VERSION);
    assert.equal(CONFIGURATION_SCHEMA_EXTENSION.supportsProfiles, false);
    assert.equal(CONFIGURATION_SCHEMA_EXTENSION.supportsPrecedenceLayers, false);
    assert.equal(CONFIGURATION_SCHEMA_EXTENSION.supportsMigrations, false);
    assert.equal(Object.isFrozen(CONFIGURATION_SCHEMA_EXTENSION), true);

    const validSource = createMemoryConfigSource('mem-f206-ok', {
      NODE_ENV: 'test',
      PORT: '4399',
      ALLOWED_ORIGINS: 'http://localhost:4399',
    });
    const validated = createValidatedRuntimeConfiguration({ role: 'api', source: validSource });
    assert.equal(Object.isFrozen(validated.getSnapshot()), true);
    assert.equal(Object.isFrozen(validated.getSnapshot().runtime), true);
    assertValidRuntimeConfiguration(validated.getSnapshot(), { expectedRole: 'api' });

    const invalidSource = createMemoryConfigSource('mem-f206-bad', {
      NODE_ENV: 'test',
      PORT: '3000',
      POSTGRES_HOST: 'postgres://db.local',
    });
    await assert.rejects(
      () =>
        bootstrapApiProcess({
          configSource: invalidSource,
          logger: () => undefined,
        }),
      (err: unknown) =>
        err instanceof ConfigurationSchemaError &&
        err.issues.some((i) => i.path === 'infrastructure.postgres.host' && i.category === 'MALFORMED'),
    );

    const { result } = await bootstrapApiProcess({
      configSource: validSource,
      logger: () => undefined,
    });
    assert.equal(result.phase, 'READY');
    await result.shutdown();
  });
});
