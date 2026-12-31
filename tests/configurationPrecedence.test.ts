import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { validateConfigurationPrecedence } from '../scripts/verify-configuration-precedence.mjs';
import {
  bootstrapApiProcess,
  CONFIGURATION_PRECEDENCE_POLICY,
  CONFIGURATION_PRECEDENCE_POLICY_VERSION,
  CONFIGURATION_SCHEMA_VERSION,
  ConfigurationPrecedenceError,
  createMemoryConfigSource,
  createProcessEnvSource,
  createProvidedConfigSource,
  ENVIRONMENT_PROFILE_CONTRACT_VERSION,
  EnvironmentProfileError,
  resolveRuntimeConfigurationWithPrecedence,
} from '../server/runtime/index.ts';

const ROOT = process.cwd();

describe('F2.08 configuration precedence & resolution', () => {
  it('passes live validator and catches silent-fallback flag tampering or direct process.env access', () => {
    const live = validateConfigurationPrecedence({ root: ROOT });
    assert.equal(live.ok, true, live.errors.join('\n'));
    assert.equal(live.stats.filesChecked, 1);
    assert.equal(live.stats.exportsVerified, 6);
    assert.equal(live.stats.falseFlagsVerified, 6);
    assert.equal(live.stats.versionOk, true);
    assert.equal(live.stats.noDirectEnv, true);
    assert.equal(live.stats.protoGuardOk, true);
    assert.equal(live.stats.redactionOk, true);
    assert.equal(live.stats.compRootIntegrated, true);
    assert.equal(live.stats.f207Ok, true);
    assert.equal(live.stats.rtEx01Preserved, true);

    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'distrova-f208-'));
    try {
      const filesToCopy = [
        'docs/runtime-architecture-registry.json',
        'docs/module-ownership-registry.json',
        'server.ts',
        'server/events/eventBus.ts',
        'server/config/env.ts',
        'server/config/architecture.ts',
        'server/config/schema.ts',
        'server/config/profiles.ts',
        'server/config/precedence.ts',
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

      const precPath = path.join(tmpRoot, 'server/config/precedence.ts');
      const mutated = fs
        .readFileSync(precPath, 'utf8')
        .replace('allowSilentFallbackOnMalformed: false', 'allowSilentFallbackOnMalformed: true')
        .concat('\nexport const badEnv = () => process.env.PORT;\n');
      fs.writeFileSync(precPath, mutated, 'utf8');

      const failed = validateConfigurationPrecedence({ root: tmpRoot });
      assert.equal(failed.ok, false);
      assert.equal(failed.stats.noDirectEnv, false);
      assert.equal(failed.errors.some((e: string) => e.includes('allowSilentFallbackOnMalformed')), true);
      assert.equal(failed.errors.some((e: string) => e.includes('process.env')), true);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('enforces authoritative priority independent of input array order and produces redacted provenance', () => {
    assert.equal(CONFIGURATION_PRECEDENCE_POLICY_VERSION, 'f2.08.v1');
    assert.equal(CONFIGURATION_PRECEDENCE_POLICY.baseSchemaVersion, CONFIGURATION_SCHEMA_VERSION);
    assert.equal(CONFIGURATION_PRECEDENCE_POLICY.profileContractVersion, ENVIRONMENT_PROFILE_CONTRACT_VERSION);
    assert.equal(CONFIGURATION_PRECEDENCE_POLICY.allowSilentFallbackOnMalformed, false);
    assert.equal(CONFIGURATION_PRECEDENCE_POLICY.allowSilentFallbackOnProhibited, false);
    assert.equal(CONFIGURATION_PRECEDENCE_POLICY.allowSameTierConflict, false);
    assert.equal(Object.isFrozen(CONFIGURATION_PRECEDENCE_POLICY), true);

    const syntheticSecret = ['pw', 'f208', 'topsecret'].join('_');
    const processSrc = createProcessEnvSource(
      { NODE_ENV: 'test', PORT: '3000', POSTGRES_USER: 'base_user', POSTGRES_PASSWORD: syntheticSecret },
      'src-process',
    );
    const providedSrc = createProvidedConfigSource('src-provided', {
      PORT: '4000',
      ALLOWED_ORIGINS: 'http://localhost:4000',
    });
    const memorySrc = createMemoryConfigSource('src-memory', {
      PORT: '5000',
    });

    const bundleA = resolveRuntimeConfigurationWithPrecedence({
      role: 'api',
      sources: [processSrc, providedSrc, memorySrc],
    });
    const bundleB = resolveRuntimeConfigurationWithPrecedence({
      role: 'api',
      sources: [memorySrc, processSrc, providedSrc],
    });

    assert.equal(bundleA.configuration.getApiPort(), 5000);
    assert.equal(bundleB.configuration.getApiPort(), 5000);
    assert.deepEqual(bundleA.diagnostics, bundleB.diagnostics);
    assert.equal(Object.isFrozen(bundleA), true);
    assert.equal(Object.isFrozen(bundleA.diagnostics), true);
    assert.equal(Object.isFrozen(bundleA.provenance), true);
    assert.equal(Object.isFrozen(bundleA.configuration.getSnapshot()), true);

    const portProv = bundleA.provenance.find((p) => p.key === 'PORT');
    assert.equal(portProv?.selectedSourceId, 'src-memory');
    assert.equal(portProv?.selectedPriority, 300);
    assert.equal(portProv?.rejectedSources.length, 2);

    const originsProv = bundleA.provenance.find((p) => p.key === 'ALLOWED_ORIGINS');
    assert.equal(originsProv?.selectedSourceId, 'src-provided');

    // Sensitive values must NEVER appear in provenance or serialized diagnostics
    const pwProv = bundleA.provenance.find((p) => p.key === 'POSTGRES_PASSWORD');
    assert.equal(pwProv?.isSensitive, true);
    assert.equal(pwProv?.valueSummary, '[REDACTED]');
    assert.equal(JSON.stringify(bundleA.diagnostics).includes(syntheticSecret), false);
  });

  it('rejects malformed, explicit-null, empty required, and wildcard higher-priority values without falling back', () => {
    const base = createProcessEnvSource({ NODE_ENV: 'test', PORT: '3000' }, 'base-ok');

    // Malformed higher-priority PORT must NOT fall back to 3000
    assert.throws(
      () =>
        resolveRuntimeConfigurationWithPrecedence({
          role: 'api',
          sources: [base, createMemoryConfigSource('bad-port', { PORT: '99999' })],
        }),
      (err: unknown) =>
        err instanceof ConfigurationPrecedenceError &&
        err.precedenceErrorCode === 'CONFIG_INVALID_HIGHER_PRIORITY',
    );

    // Empty higher-priority required key must NOT fall back
    assert.throws(
      () =>
        resolveRuntimeConfigurationWithPrecedence({
          role: 'api',
          sources: [base, createProvidedConfigSource('empty-port', { PORT: '   ' })],
        }),
      (err: unknown) =>
        err instanceof ConfigurationPrecedenceError &&
        err.precedenceErrorCode === 'CONFIG_INVALID_HIGHER_PRIORITY',
    );

    // Explicit null must fail closed
    const nullSrc = {
      sourceId: 'null-src',
      kind: 'memory_test' as const,
      read: () => ({ PORT: null as unknown as string }),
    };
    assert.throws(
      () =>
        resolveRuntimeConfigurationWithPrecedence({
          role: 'api',
          sources: [base, nullSrc],
        }),
      (err: unknown) =>
        err instanceof ConfigurationPrecedenceError &&
        err.precedenceErrorCode === 'CONFIG_EXPLICIT_NULL_UNSUPPORTED',
    );

    // Wildcard origin override rejected
    assert.throws(
      () =>
        resolveRuntimeConfigurationWithPrecedence({
          role: 'api',
          sources: [base, createMemoryConfigSource('wild-origin', { ALLOWED_ORIGINS: '*' })],
        }),
      (err: unknown) =>
        err instanceof ConfigurationPrecedenceError &&
        err.precedenceErrorCode === 'CONFIG_PROHIBITED_OVERRIDE',
    );

    // Optional empty override is explicitly allowed and recorded
    const emptyOpt = resolveRuntimeConfigurationWithPrecedence({
      role: 'api',
      sources: [
        createProcessEnvSource({ NODE_ENV: 'test', PORT: '3000', ALLOWED_ORIGINS: 'http://localhost:3000' }, 'base-orig'),
        createProvidedConfigSource('clear-orig', { ALLOWED_ORIGINS: '' }),
      ],
    });
    assert.deepEqual(emptyOpt.configuration.getNamespace('application').allowedOrigins, []);
    assert.equal(emptyOpt.provenance.find((p) => p.key === 'ALLOWED_ORIGINS')?.valueState, 'explicit_empty');
  });

  it('rejects same-tier conflicts, cross-source env identity conflicts, empty sources, and version mismatch', () => {
    assert.throws(
      () => resolveRuntimeConfigurationWithPrecedence({ role: 'api', sources: [] }),
      (err: unknown) =>
        err instanceof ConfigurationPrecedenceError &&
        err.precedenceErrorCode === 'CONFIG_PRECEDENCE_EMPTY_SOURCES',
    );

    assert.throws(
      () =>
        resolveRuntimeConfigurationWithPrecedence({
          role: 'api',
          sources: [createProcessEnvSource({ NODE_ENV: 'test' }, 'p1')],
          expectedPolicyVersion: 'f99.00.v1',
        }),
      (err: unknown) =>
        err instanceof ConfigurationPrecedenceError &&
        err.precedenceErrorCode === 'CONFIG_PRECEDENCE_VERSION_MISMATCH',
    );

    // Two same-tier provided_env sources with different PORT -> conflict
    assert.throws(
      () =>
        resolveRuntimeConfigurationWithPrecedence({
          role: 'api',
          sources: [
            createProcessEnvSource({ NODE_ENV: 'test' }, 'base'),
            createProvidedConfigSource('prov-a', { PORT: '4001' }),
            createProvidedConfigSource('prov-b', { PORT: '4002' }),
          ],
        }),
      (err: unknown) =>
        err instanceof ConfigurationPrecedenceError &&
        err.precedenceErrorCode === 'CONFIG_SOURCE_CONFLICT',
    );

    // Identical same-tier values allowed and documented
    const identical = resolveRuntimeConfigurationWithPrecedence({
      role: 'api',
      sources: [
        createProcessEnvSource({ NODE_ENV: 'test' }, 'base'),
        createProvidedConfigSource('prov-a', { PORT: '4001' }),
        createProvidedConfigSource('prov-b', { PORT: '4001' }),
      ],
    });
    assert.equal(identical.configuration.getApiPort(), 4001);
    assert.equal(
      identical.provenance.find((p) => p.key === 'PORT')?.rejectedSources.some((r) => r.reason === 'same_tier_identical'),
      true,
    );

    // Cross-source NODE_ENV conflict rejected before winner selection
    assert.throws(
      () =>
        resolveRuntimeConfigurationWithPrecedence({
          role: 'api',
          sources: [
            createProcessEnvSource({ NODE_ENV: 'test' }, 'base-test'),
            createProvidedConfigSource('override-prod', { NODE_ENV: 'production' }),
          ],
        }),
      (err: unknown) =>
        err instanceof ConfigurationPrecedenceError &&
        err.precedenceErrorCode === 'CONFIG_SOURCE_CONFLICT',
    );
  });

  it('prevents bypassing F2.07 production restrictions and test-to-production isolation via higher-priority overrides', () => {
    // Production rejects memory_test override source
    assert.throws(
      () =>
        resolveRuntimeConfigurationWithPrecedence({
          role: 'api',
          sources: [
            createProcessEnvSource({ NODE_ENV: 'production', PORT: '8080' }, 'prod-base'),
            createMemoryConfigSource('mem-sneaky', { PORT: '9090' }),
          ],
        }),
      (err: unknown) =>
        err instanceof ConfigurationPrecedenceError &&
        err.precedenceErrorCode === 'CONFIG_PROHIBITED_OVERRIDE',
    );

    // Production rejects DEV_BYPASS_AUTH via higher-priority provided_env
    assert.throws(
      () =>
        resolveRuntimeConfigurationWithPrecedence({
          role: 'api',
          sources: [
            createProcessEnvSource({ NODE_ENV: 'production', PORT: '8080' }, 'prod-base'),
            createProvidedConfigSource('prod-override', { DEV_BYPASS_AUTH: 'true' }),
          ],
        }),
      (err: unknown) =>
        err instanceof EnvironmentProfileError &&
        err.profileIssues.some((i) => i.path === 'rawEnv.DEV_BYPASS_AUTH'),
    );

    // Test rejects prod database host injected via higher-priority override
    assert.throws(
      () =>
        resolveRuntimeConfigurationWithPrecedence({
          role: 'api',
          sources: [
            createProcessEnvSource({ NODE_ENV: 'test', PORT: '4000' }, 'test-base'),
            createMemoryConfigSource('test-prod-override', {
              POSTGRES_HOST: 'prod-db.internal',
              POSTGRES_USER: 'reader',
              POSTGRES_PASSWORD: ['pw', 'syn', 'f208'].join('_'),
            }),
          ],
        }),
      (err: unknown) =>
        err instanceof EnvironmentProfileError &&
        err.profileIssues.some((i) => i.path === 'infrastructure.postgres.host'),
    );
  });

  it('integrates with Composition Root bootstrap and isolates concurrent runtime instances', async () => {
    const [bootA, bootB] = await Promise.all([
      bootstrapApiProcess({
        configSources: [
          createProcessEnvSource({ NODE_ENV: 'test', PORT: '4601' }, 'a-base'),
          createMemoryConfigSource('a-mem', { PORT: '4611', ALLOWED_ORIGINS: 'http://localhost:4611' }),
        ],
        logger: () => undefined,
      }),
      bootstrapApiProcess({
        configSources: [
          createProcessEnvSource({ NODE_ENV: 'development', PORT: '4602' }, 'b-base'),
          createProvidedConfigSource('b-prov', { PORT: '4622', ALLOWED_ORIGINS: 'http://localhost:4622' }),
        ],
        logger: () => undefined,
      }),
    ]);

    try {
      assert.equal(bootA.env.port, 4611);
      assert.equal(bootA.environmentProfile.id, 'test');
      assert.equal(bootB.env.port, 4622);
      assert.equal(bootB.environmentProfile.id, 'development');
      assert.deepEqual(bootA.result.initOrder, [
        'rt.svc.config',
        'rt.svc.failure-taxonomy',
        'rt.svc.health',
        'rt.svc.observability',
        'rt.host.composition-root',
      ]);
    } finally {
      await Promise.all([bootA.result.shutdown(), bootB.result.shutdown()]);
    }
  });
});
