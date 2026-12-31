import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { validateEnvironmentProfiles } from '../scripts/verify-environment-profiles.mjs';
import {
  bootstrapApiProcess,
  buildProcessContainer,
  CONFIGURATION_SCHEMA_VERSION,
  createEnvironmentProfileGuard,
  createMemoryConfigSource,
  createProcessEnvSource,
  createRuntimeConfiguration,
  ENVIRONMENT_PROFILE_CONTRACT_VERSION,
  ENVIRONMENT_PROFILE_EXTENSION,
  ENVIRONMENT_PROFILES,
  EnvironmentProfileError,
  getEnvironmentProfile,
  isSupportedEnvironmentProfile,
  resolveAndValidateEnvironmentProfile,
  resolveEnvironmentIdentity,
  RUNTIME_TOKENS,
  SUPPORTED_ENVIRONMENT_PROFILES,
} from '../server/runtime/index.ts';

const ROOT = process.cwd();

function makeProdLikeEnv(overrides: Record<string, string> = {}): NodeJS.ProcessEnv {
  return {
    NODE_ENV: 'production',
    PORT: '8080',
    ALLOWED_ORIGINS: 'https://app.example.com',
    ...overrides,
  };
}

describe('F2.07 environment isolation & configuration profiles', () => {
  it('passes live validator and catches missing profile guard, direct process.env, or non-claim violations', () => {
    const live = validateEnvironmentProfiles({ root: ROOT });
    assert.equal(live.ok, true, live.errors.join('\n'));
    assert.equal(live.stats.filesChecked, 1);
    assert.equal(live.stats.profilesVerified, 4);
    assert.equal(live.stats.exportsVerified, 10);
    assert.equal(live.stats.nonClaimsVerified, 4);
    assert.equal(live.stats.versionOk, true);
    assert.equal(live.stats.noDirectEnv, true);
    assert.equal(live.stats.guardPresent, true);
    assert.equal(live.stats.compRootIntegrated, true);
    assert.equal(live.stats.f206Ok, true);
    assert.equal(live.stats.rtEx01Preserved, true);

    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'distrova-f207-'));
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

      const profilesPath = path.join(tmpRoot, 'server/config/profiles.ts');
      const mutated = fs
        .readFileSync(profilesPath, 'utf8')
        .replace('supportsPrecedenceLayers: false', 'supportsPrecedenceLayers: true')
        .replace("id: 'staging'", "id: 'custom'")
        .concat('\nexport const leakEnv = () => process.env.NODE_ENV;\n');
      fs.writeFileSync(profilesPath, mutated, 'utf8');

      const failed = validateEnvironmentProfiles({ root: tmpRoot });
      assert.equal(failed.ok, false);
      assert.equal(failed.stats.noDirectEnv, false);
      assert.equal(failed.errors.some((e: string) => e.includes('supportsPrecedenceLayers')), true);
      assert.equal(failed.errors.some((e: string) => e.includes('staging')), true);
      assert.equal(failed.errors.some((e: string) => e.includes('process.env')), true);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('defines all four canonical immutable profiles with honest non-claims and f2.05.v1 compatibility', () => {
    assert.deepEqual(SUPPORTED_ENVIRONMENT_PROFILES, ['development', 'test', 'staging', 'production']);
    assert.equal(ENVIRONMENT_PROFILE_CONTRACT_VERSION, 'f2.07.v1');
    assert.equal(ENVIRONMENT_PROFILE_EXTENSION.baseSchemaVersion, CONFIGURATION_SCHEMA_VERSION);
    assert.equal(ENVIRONMENT_PROFILE_EXTENSION.supportsPrecedenceLayers, false);
    assert.equal(ENVIRONMENT_PROFILE_EXTENSION.supportsMigrations, false);
    assert.equal(ENVIRONMENT_PROFILE_EXTENSION.supportsHotReload, false);
    assert.equal(ENVIRONMENT_PROFILE_EXTENSION.supportsSecretsManager, false);
    assert.equal(Object.isFrozen(ENVIRONMENT_PROFILES), true);
    assert.equal(Object.isFrozen(ENVIRONMENT_PROFILE_EXTENSION), true);

    for (const id of SUPPORTED_ENVIRONMENT_PROFILES) {
      assert.equal(isSupportedEnvironmentProfile(id), true);
      const def = getEnvironmentProfile(id);
      assert.equal(Object.isFrozen(def), true);
      assert.equal(Object.isFrozen(def.allowedNodeEnvs), true);
      assert.equal(Object.isFrozen(def.forbiddenHostPatterns), true);
      assert.equal(def.baseSchemaVersion, CONFIGURATION_SCHEMA_VERSION);
    }

    assert.equal(ENVIRONMENT_PROFILES.development.allowDevCapabilities, true);
    assert.equal(ENVIRONMENT_PROFILES.test.allowTestOverrides, true);
    assert.equal(ENVIRONMENT_PROFILES.staging.allowDevCapabilities, false);
    assert.equal(ENVIRONMENT_PROFILES.staging.allowTestOverrides, false);
    assert.equal(ENVIRONMENT_PROFILES.production.allowDevCapabilities, false);
    assert.equal(ENVIRONMENT_PROFILES.production.allowTestOverrides, false);

    assert.throws(() => {
      (ENVIRONMENT_PROFILES.production as { allowDevCapabilities: boolean }).allowDevCapabilities = true;
    }, TypeError);
    assert.throws(
      () => getEnvironmentProfile('qa' as 'development'),
      (err: unknown) => err instanceof EnvironmentProfileError && err.profileErrorCode === 'ENV_PROFILE_UNSUPPORTED',
    );
  });

  it('fails closed on missing, empty, unknown, ambiguous, and mismatched environment identities', () => {
    assert.throws(
      () => resolveEnvironmentIdentity({}),
      (err: unknown) => err instanceof EnvironmentProfileError && err.profileErrorCode === 'ENV_PROFILE_MISSING',
    );
    assert.throws(
      () => resolveEnvironmentIdentity({ rawEnv: { DISTROVA_ENV: '   ', NODE_ENV: 'test' } }),
      (err: unknown) => err instanceof EnvironmentProfileError && err.profileErrorCode === 'ENV_PROFILE_MISSING',
    );
    assert.throws(
      () => resolveEnvironmentIdentity({ rawEnv: { DISTROVA_ENV: 'qa', NODE_ENV: 'test' } }),
      (err: unknown) => err instanceof EnvironmentProfileError && err.profileErrorCode === 'ENV_PROFILE_UNSUPPORTED',
    );
    assert.throws(
      () =>
        resolveEnvironmentIdentity({
          explicitProfile: 'staging',
          rawEnv: { DISTROVA_ENV: 'production', NODE_ENV: 'production' },
        }),
      (err: unknown) => err instanceof EnvironmentProfileError && err.profileErrorCode === 'ENV_PROFILE_AMBIGUOUS',
    );
    assert.throws(
      () =>
        resolveEnvironmentIdentity({
          rawEnv: { NODE_ENV: 'test' },
          snapshotNodeEnv: 'production',
        }),
      (err: unknown) => err instanceof EnvironmentProfileError && err.profileErrorCode === 'ENV_PROFILE_AMBIGUOUS',
    );
    assert.throws(
      () =>
        resolveEnvironmentIdentity({
          explicitProfile: 'production',
          rawEnv: { NODE_ENV: 'test' },
        }),
      (err: unknown) => err instanceof EnvironmentProfileError && err.profileErrorCode === 'ENV_PROFILE_MISMATCH',
    );
    assert.throws(
      () =>
        resolveEnvironmentIdentity({
          explicitProfile: 'staging',
          rawEnv: { NODE_ENV: 'development' },
        }),
      (err: unknown) => err instanceof EnvironmentProfileError && err.profileErrorCode === 'ENV_PROFILE_MISMATCH',
    );
    assert.throws(
      () =>
        resolveEnvironmentIdentity({
          explicitProfile: 'test',
          rawEnv: { NODE_ENV: 'production' },
        }),
      (err: unknown) => err instanceof EnvironmentProfileError && err.profileErrorCode === 'ENV_PROFILE_MISMATCH',
    );

    const staging = resolveEnvironmentIdentity({
      rawEnv: { DISTROVA_ENV: 'staging', NODE_ENV: 'production' },
    });
    assert.equal(staging.profileId, 'staging');
    assert.equal(staging.nodeEnv, 'production');
    assert.equal(staging.identitySource, 'distrova_env');
  });

  it('enforces strict isolation: blocks test->prod targets and production dev/test capabilities & unsafe defaults', () => {
    // Test process targeting production database must fail
    const testProdDbRaw = {
      NODE_ENV: 'test',
      PORT: '4100',
      POSTGRES_HOST: 'prod-db.internal',
      POSTGRES_USER: 'reader',
      POSTGRES_PASSWORD: ['pw', 'synthetic', 'f207'].join('_'),
    };
    const testCfg = createRuntimeConfiguration({
      role: 'api',
      source: createMemoryConfigSource('mem-test-prod-db', testProdDbRaw),
    });
    assert.throws(
      () => resolveAndValidateEnvironmentProfile(testCfg.getSnapshot(), { rawEnv: testProdDbRaw }),
      (err: unknown) =>
        err instanceof EnvironmentProfileError &&
        err.profileErrorCode === 'ENV_PROFILE_VIOLATION' &&
        err.profileIssues.some((i) => i.path === 'infrastructure.postgres.host'),
    );

    // Development process targeting production origin must fail
    const devProdOriginRaw = {
      NODE_ENV: 'development',
      PORT: '3000',
      ALLOWED_ORIGINS: 'https://api.prod.example.com',
    };
    const devCfg = createRuntimeConfiguration({
      role: 'api',
      source: createMemoryConfigSource('mem-dev-prod', devProdOriginRaw),
    });
    assert.throws(
      () => resolveAndValidateEnvironmentProfile(devCfg.getSnapshot(), { rawEnv: devProdOriginRaw }),
      (err: unknown) =>
        err instanceof EnvironmentProfileError &&
        err.profileIssues.some((i) => i.path === 'application.allowedOrigins[0]'),
    );

    // Production rejects memory_test source override
    const prodMemCfg = createRuntimeConfiguration({
      role: 'api',
      source: createMemoryConfigSource('mem-prod-bad', makeProdLikeEnv()),
    });
    assert.throws(
      () => resolveAndValidateEnvironmentProfile(prodMemCfg.getSnapshot(), { rawEnv: makeProdLikeEnv() }),
      (err: unknown) =>
        err instanceof EnvironmentProfileError &&
        err.profileIssues.some((i) => i.path === 'sourceKind'),
    );

    // Production rejects HTTP origin, localhost origin, missing SSL, dev flag, and disabled TLS
    const unsafeProdRaw = makeProdLikeEnv({
      ALLOWED_ORIGINS: 'http://localhost:3000',
      POSTGRES_HOST: 'db.example.com',
      POSTGRES_USER: 'app_user',
      POSTGRES_PASSWORD: ['pg', 'prod', 'synthetic'].join('_'),
      POSTGRES_SSL: 'false',
      DEV_BYPASS_AUTH: 'true',
      NODE_TLS_REJECT_UNAUTHORIZED: '0',
    });
    const unsafeProdCfg = createRuntimeConfiguration({
      role: 'api',
      source: createProcessEnvSource(unsafeProdRaw, 'prod-unsafe'),
    });
    assert.throws(
      () => resolveAndValidateEnvironmentProfile(unsafeProdCfg.getSnapshot(), { rawEnv: unsafeProdRaw }),
      (err: unknown) =>
        err instanceof EnvironmentProfileError &&
        err.profileIssues.some((i) => i.path === 'application.allowedOrigins[0]') &&
        err.profileIssues.some((i) => i.path === 'infrastructure.postgres.ssl') &&
        err.profileIssues.some((i) => i.path === 'rawEnv.DEV_BYPASS_AUTH') &&
        err.profileIssues.some((i) => i.path === 'rawEnv.NODE_TLS_REJECT_UNAUTHORIZED'),
    );

    // Production rejects staging database host
    const prodStagingDbRaw = makeProdLikeEnv({
      POSTGRES_HOST: 'staging-db.example.com',
      POSTGRES_USER: 'app_user',
      POSTGRES_PASSWORD: ['pg', 'syn', 'f207'].join('_'),
      POSTGRES_SSL: 'true',
    });
    const prodStagingDbCfg = createRuntimeConfiguration({
      role: 'api',
      source: createProcessEnvSource(prodStagingDbRaw, 'prod-staging-db'),
    });
    assert.throws(
      () => resolveAndValidateEnvironmentProfile(prodStagingDbCfg.getSnapshot(), { rawEnv: prodStagingDbRaw }),
      (err: unknown) =>
        err instanceof EnvironmentProfileError &&
        err.profileIssues.some((i) => i.path === 'infrastructure.postgres.host'),
    );
  });

  it('supports independent process roles, concurrent runtime isolation, and blocks runtime profile switching', async () => {
    const devRaw = { NODE_ENV: 'development', PORT: '4401', ALLOWED_ORIGINS: 'http://localhost:4401' };
    const testRaw = { NODE_ENV: 'test', PORT: '4402', ALLOWED_ORIGINS: 'http://localhost:4402' };
    const stagingRaw = makeProdLikeEnv({
      DISTROVA_ENV: 'staging',
      PORT: '4403',
      ALLOWED_ORIGINS: 'https://staging-app.example.com',
    });
    const prodRaw = makeProdLikeEnv({
      DISTROVA_ENV: 'production',
      PORT: '4404',
      ALLOWED_ORIGINS: 'https://app.example.com',
      POSTGRES_HOST: 'db.example.com',
      POSTGRES_USER: 'app_user',
      POSTGRES_PASSWORD: ['pg', 'syn', 'ok'].join('_'),
      POSTGRES_SSL: 'true',
    });

    // All 4 roles resolve cleanly under staging profile with role-scoped port boundaries
    for (const role of ['api', 'worker', 'scheduler', 'cli'] as const) {
      const container = buildProcessContainer({
        role,
        configSource: createProcessEnvSource(stagingRaw, `staging-${role}`),
      });
      const profile = container.resolve(RUNTIME_TOKENS.environmentProfile);
      const cfg = container.resolve(RUNTIME_TOKENS.runtimeConfiguration);
      assert.equal(profile.id, 'staging');
      assert.equal(profile.role, role);
      assert.equal(profile.immutable, true);
      assert.equal(Object.isFrozen(profile), true);
      assert.equal(cfg.getNamespace('runtime').port, role === 'api' ? 4403 : null);
    }

    // Parallel API bootstrap isolation across dev, test, staging, and production
    const [devBoot, testBoot, stagingBoot, prodBoot] = await Promise.all([
      bootstrapApiProcess({ configSource: createProcessEnvSource(devRaw, 'iso-dev'), logger: () => undefined }),
      bootstrapApiProcess({ configSource: createProcessEnvSource(testRaw, 'iso-test'), logger: () => undefined }),
      bootstrapApiProcess({ configSource: createProcessEnvSource(stagingRaw, 'iso-staging'), logger: () => undefined }),
      bootstrapApiProcess({ configSource: createProcessEnvSource(prodRaw, 'iso-prod'), logger: () => undefined }),
    ]);

    try {
      assert.equal(devBoot.environmentProfile.id, 'development');
      assert.equal(testBoot.environmentProfile.id, 'test');
      assert.equal(stagingBoot.environmentProfile.id, 'staging');
      assert.equal(prodBoot.environmentProfile.id, 'production');
      assert.equal(devBoot.env.port, 4401);
      assert.equal(testBoot.env.port, 4402);
      assert.equal(stagingBoot.env.port, 4403);
      assert.equal(prodBoot.env.port, 4404);
      assert.deepEqual(prodBoot.result.initOrder, [
        'rt.svc.config',
        'rt.svc.failure-taxonomy',
        'rt.svc.health',
        'rt.svc.observability',
        'rt.host.composition-root',
      ]);

      // Runtime profile-switch guard
      const guard = createEnvironmentProfileGuard(prodBoot.environmentProfile);
      assert.doesNotThrow(() => guard.assertUnchanged('production'));
      assert.throws(
        () => guard.assertUnchanged('development'),
        (err: unknown) => err instanceof EnvironmentProfileError && err.profileErrorCode === 'ENV_PROFILE_SWITCH_BLOCKED',
      );
    } finally {
      await Promise.all([
        devBoot.result.shutdown(),
        testBoot.result.shutdown(),
        stagingBoot.result.shutdown(),
        prodBoot.result.shutdown(),
      ]);
    }
  });

  it('blocks API bootstrap when an invalid or mismatched profile is selected', async () => {
    await assert.rejects(
      () =>
        bootstrapApiProcess({
          configSource: createProcessEnvSource(
            { NODE_ENV: 'development', PORT: '4500' },
            'bad-profile-boot',
          ),
          environmentProfile: 'production',
          logger: () => undefined,
        }),
      (err: unknown) => err instanceof EnvironmentProfileError && err.profileErrorCode === 'ENV_PROFILE_MISMATCH',
    );
  });
});
