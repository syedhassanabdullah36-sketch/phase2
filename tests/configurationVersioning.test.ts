import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { validateConfigurationVersioning } from '../scripts/verify-configuration-versioning.mjs';
import {
  assessVersionedRuntimeConfiguration,
  bootstrapApiProcess,
  buildProcessContainer,
  checkVersionCompatibility,
  compareConfigurationVersions,
  CONFIGURATION_DEPRECATION_POLICY,
  CONFIGURATION_NAMESPACE_OWNERS,
  CONFIGURATION_PRECEDENCE_POLICY_VERSION,
  CONFIGURATION_SCHEMA_VERSION,
  CONFIGURATION_VERSION_REGISTRY,
  CONFIGURATION_VERSION_REGISTRY_VERSION,
  ConfigurationVersionError,
  createMemoryConfigSource,
  createProcessEnvSource,
  createRuntimeConfiguration,
  ENVIRONMENT_PROFILE_CONTRACT_VERSION,
  evaluateFieldDeprecations,
  executeExplicitConfigurationMigration,
  parseConfigurationVersion,
  REGISTERED_CONFIGURATION_MIGRATIONS,
  RUNTIME_TOKENS,
  type ConfigurationMigrationStep,
  type DeprecationPolicy,
} from '../server/runtime/index.ts';

const ROOT = process.cwd();

describe('F2.09 configuration versioning & compatibility', () => {
  it('passes live validator and catches automatic-migration flag tampering or missing namespace entry', () => {
    const live = validateConfigurationVersioning({ root: ROOT });
    assert.equal(live.ok, true, live.errors.join('\n'));
    assert.equal(live.stats.filesChecked, 1);
    assert.equal(live.stats.namespacesVerified, 5);
    assert.equal(live.stats.exportsVerified, 11);
    assert.equal(live.stats.falseFlagsVerified, 5);
    assert.equal(live.stats.markersIntegrated, true);
    assert.equal(live.stats.noDirectEnv, true);
    assert.equal(live.stats.redactionOk, true);
    assert.equal(live.stats.compRootIntegrated, true);
    assert.equal(live.stats.f208Ok, true);
    assert.equal(live.stats.rtEx01Preserved, true);

    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'distrova-f209-'));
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
        'server/config/versioning.ts',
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

      const verPath = path.join(tmpRoot, 'server/config/versioning.ts');
      const mutated = fs
        .readFileSync(verPath, 'utf8')
        .replace('supportsAutomaticMigrations: false', 'supportsAutomaticMigrations: true')
        .replace("namespace: 'features'", "namespace: 'removed'");
      fs.writeFileSync(verPath, mutated, 'utf8');

      const failed = validateConfigurationVersioning({ root: tmpRoot });
      assert.equal(failed.ok, false);
      assert.equal(failed.errors.some((e: string) => e.includes('supportsAutomaticMigrations')), true);
      assert.equal(failed.errors.some((e: string) => e.includes('features')), true);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('registers all five namespaces with F1.04 owners and integrates f2.05.v1, f2.07.v1, and f2.08.v1 markers immutably', () => {
    assert.equal(CONFIGURATION_VERSION_REGISTRY_VERSION, 'f2.09.v1');
    assert.equal(CONFIGURATION_VERSION_REGISTRY.currentSchemaVersion, CONFIGURATION_SCHEMA_VERSION);
    assert.equal(CONFIGURATION_VERSION_REGISTRY.profileContractVersion, ENVIRONMENT_PROFILE_CONTRACT_VERSION);
    assert.equal(CONFIGURATION_VERSION_REGISTRY.precedencePolicyVersion, CONFIGURATION_PRECEDENCE_POLICY_VERSION);
    assert.equal(CONFIGURATION_VERSION_REGISTRY.supportsAutomaticMigrations, false);
    assert.equal(CONFIGURATION_VERSION_REGISTRY.registeredMigrationCount, 0);
    assert.equal(CONFIGURATION_VERSION_REGISTRY.supportsHotReload, false);
    assert.equal(CONFIGURATION_VERSION_REGISTRY.supportsSecretsManager, false);
    assert.equal(Object.isFrozen(CONFIGURATION_VERSION_REGISTRY), true);
    assert.equal(Object.isFrozen(CONFIGURATION_DEPRECATION_POLICY), true);
    assert.deepEqual(REGISTERED_CONFIGURATION_MIGRATIONS, []);

    for (const ns of ['application', 'runtime', 'infrastructure', 'features', 'environment'] as const) {
      const entry = CONFIGURATION_VERSION_REGISTRY.namespaces[ns];
      assert.equal(entry.version, CONFIGURATION_SCHEMA_VERSION);
      assert.equal(entry.ownerId, CONFIGURATION_NAMESPACE_OWNERS[ns]);
      assert.equal(entry.lifecycleState, 'active');
      assert.equal(Object.isFrozen(entry), true);
    }

    assert.throws(() => {
      (CONFIGURATION_VERSION_REGISTRY as { registeredMigrationCount: number }).registeredMigrationCount = 5;
    }, TypeError);
  });

  it('parses, compares, and rejects missing, malformed, ambiguous, older, future, and incompatible versions', () => {
    const parsed = parseConfigurationVersion('f2.05.v1');
    assert.deepEqual(parsed, { raw: 'f2.05.v1', phase: 2, task: 5, revision: 1 });
    assert.equal(compareConfigurationVersions('f2.04.v1', 'f2.05.v1'), -1);
    assert.equal(compareConfigurationVersions('f2.05.v1', 'f2.05.v1'), 0);
    assert.equal(compareConfigurationVersions('f2.10.v1', 'f2.05.v1'), 1);

    assert.throws(
      () => parseConfigurationVersion(undefined),
      (err: unknown) => err instanceof ConfigurationVersionError && err.versionErrorCode === 'CONFIG_VERSION_MISSING',
    );
    assert.throws(
      () => parseConfigurationVersion('   '),
      (err: unknown) => err instanceof ConfigurationVersionError && err.versionErrorCode === 'CONFIG_VERSION_MISSING',
    );
    assert.throws(
      () => parseConfigurationVersion('2.5.0'),
      (err: unknown) => err instanceof ConfigurationVersionError && err.versionErrorCode === 'CONFIG_VERSION_MALFORMED',
    );
    assert.throws(
      () => parseConfigurationVersion('f2.05.v0'),
      (err: unknown) => err instanceof ConfigurationVersionError && err.versionErrorCode === 'CONFIG_VERSION_MALFORMED',
    );

    // Ambiguous declared vs snapshot version
    assert.throws(
      () =>
        checkVersionCompatibility({
          schemaVersion: 'f2.05.v1',
          declaredSchemaVersion: 'f2.06.v1',
        }),
      (err: unknown) => err instanceof ConfigurationVersionError && err.versionErrorCode === 'CONFIG_VERSION_AMBIGUOUS',
    );

    // Older version rejected (no automatic upgrade)
    assert.throws(
      () => checkVersionCompatibility({ schemaVersion: 'f2.04.v1' }),
      (err: unknown) => err instanceof ConfigurationVersionError && err.versionErrorCode === 'CONFIG_VERSION_UNSUPPORTED_OLDER',
    );

    // Future version rejected
    assert.throws(
      () => checkVersionCompatibility({ schemaVersion: 'f2.10.v1' }),
      (err: unknown) => err instanceof ConfigurationVersionError && err.versionErrorCode === 'CONFIG_VERSION_UNSUPPORTED_FUTURE',
    );

    // Incompatible policy / profile / namespace version / unsupported profile
    assert.throws(
      () =>
        checkVersionCompatibility({
          schemaVersion: 'f2.05.v1',
          precedencePolicyVersion: 'f2.99.v1',
        }),
      (err: unknown) => err instanceof ConfigurationVersionError && err.versionErrorCode === 'CONFIG_VERSION_INCOMPATIBLE',
    );
    assert.throws(
      () =>
        checkVersionCompatibility({
          schemaVersion: 'f2.05.v1',
          profileContractVersion: 'f2.99.v1',
        }),
      (err: unknown) => err instanceof ConfigurationVersionError && err.versionErrorCode === 'CONFIG_VERSION_INCOMPATIBLE',
    );
    assert.throws(
      () =>
        checkVersionCompatibility({
          schemaVersion: 'f2.05.v1',
          namespaceVersions: { runtime: 'f2.04.v1' },
        }),
      (err: unknown) => err instanceof ConfigurationVersionError && err.versionErrorCode === 'CONFIG_VERSION_INCOMPATIBLE',
    );
    assert.throws(
      () =>
        checkVersionCompatibility({
          schemaVersion: 'f2.05.v1',
          environmentProfileId: 'qa',
        }),
      (err: unknown) => err instanceof ConfigurationVersionError && err.versionErrorCode === 'CONFIG_VERSION_INCOMPATIBLE',
    );

    const ok = checkVersionCompatibility({
      schemaVersion: 'f2.05.v1',
      profileContractVersion: 'f2.07.v1',
      precedencePolicyVersion: 'f2.08.v1',
      environmentProfileId: 'staging',
      role: 'worker',
      namespaceVersions: {
        application: 'f2.05.v1',
        runtime: 'f2.05.v1',
        infrastructure: 'f2.05.v1',
        features: 'f2.05.v1',
        environment: 'f2.05.v1',
      },
    });
    assert.equal(ok.ok, true);
    assert.equal(ok.direction, 'current');
  });

  it('enforces deprecation lifecycle states and explicit-only migration interface with redacted provenance', () => {
    // Default live policy has zero deprecations
    assert.deepEqual(evaluateFieldDeprecations(['PORT', 'NODE_ENV']), []);

    const syntheticPolicy: DeprecationPolicy = {
      policyVersion: 'f2.09.v1',
      minimumNoticeVersions: 1,
      requireReplacementOrRationale: true,
      allowSilentRemoval: false,
      allowImplicitUpgrade: false,
      entries: [
        {
          key: 'LEGACY_OPT',
          namespace: 'application',
          lifecycleState: 'deprecated',
          deprecatedInVersion: 'f2.05.v1',
          plannedRemovalVersion: 'f2.10.v1',
          replacement: 'NEW_OPT',
          rationale: 'Synthetic lifecycle test.',
        },
        {
          key: 'DEAD_OPT',
          namespace: 'runtime',
          lifecycleState: 'removed',
          deprecatedInVersion: 'f2.01.v1',
          plannedRemovalVersion: 'f2.05.v1',
          replacement: null,
          rationale: 'Synthetic removal test.',
        },
      ],
    };

    const warnings = evaluateFieldDeprecations(['LEGACY_OPT'], syntheticPolicy);
    assert.equal(warnings.length, 1);
    assert.equal(warnings[0].includes('LEGACY_OPT'), true);
    assert.throws(
      () => evaluateFieldDeprecations(['DEAD_OPT'], syntheticPolicy),
      (err: unknown) => err instanceof ConfigurationVersionError && err.versionErrorCode === 'CONFIG_VERSION_REMOVED',
    );

    // Automatic/silent migration rejected
    assert.throws(
      () =>
        executeExplicitConfigurationMigration({
          payload: { PORT: '3000' },
          sourceId: 'src-old',
          sourceKind: 'provided_env',
          fromVersion: 'f2.05.v1',
          toVersion: 'f2.10.v1',
          explicitOptIn: false,
        }),
      (err: unknown) => err instanceof ConfigurationVersionError && err.versionErrorCode === 'CONFIG_MIGRATION_NOT_ALLOWED',
    );

    // Default empty registry has no speculative migrations
    assert.throws(
      () =>
        executeExplicitConfigurationMigration({
          payload: { PORT: '3000' },
          sourceId: 'src-old',
          sourceKind: 'provided_env',
          fromVersion: 'f2.05.v1',
          toVersion: 'f2.10.v1',
          explicitOptIn: true,
        }),
      (err: unknown) => err instanceof ConfigurationVersionError && err.versionErrorCode === 'CONFIG_MIGRATION_NOT_FOUND',
    );

    // Explicit synthetic step preserves provenance and redacts sensitive text in sourceId
    const fakePw = ['password', 'syn-f209-secret'].join('=');
    const syntheticStep: ConfigurationMigrationStep = {
      fromVersion: 'f2.05.v1',
      toVersion: 'f2.05.v2',
      namespace: 'runtime',
      description: `Synthetic step ${fakePw}`,
      isLossless: true,
      migrate: (input) => ({ ...input, migrated: true }),
    };
    const migrated = executeExplicitConfigurationMigration({
      payload: { PORT: '3000' },
      sourceId: `src-${fakePw}`,
      sourceKind: 'memory_test',
      fromVersion: 'f2.05.v1',
      toVersion: 'f2.05.v2',
      explicitOptIn: true,
      steps: [syntheticStep],
    });
    assert.equal(migrated.automaticMigration, false);
    assert.equal(migrated.appliedSteps.length, 1);
    assert.equal(JSON.stringify(migrated).includes('syn-f209-secret'), false);
    assert.equal(Object.isFrozen(migrated), true);
  });

  it('integrates version compatibility checks into Composition Root before bootstrap proceeds', async () => {
    const src = createProcessEnvSource({ NODE_ENV: 'test', PORT: '4701' }, 'ver-test');
    const container = buildProcessContainer({ role: 'api', configSource: src });
    const versionInfo = container.resolve(RUNTIME_TOKENS.configurationVersion);
    assert.equal(versionInfo.registryVersion, 'f2.09.v1');
    assert.equal(versionInfo.schemaVersion, 'f2.05.v1');
    assert.equal(versionInfo.immutable, true);
    assert.equal(Object.isFrozen(versionInfo), true);

    const cfg = createRuntimeConfiguration({
      role: 'worker',
      source: createMemoryConfigSource('ver-worker', { NODE_ENV: 'test' }),
    });
    const workerAssessment = assessVersionedRuntimeConfiguration(cfg.getSnapshot(), {
      environmentProfileId: 'test',
      expectedRole: 'worker',
    });
    assert.equal(workerAssessment.role, 'worker');
    assert.deepEqual(workerAssessment.migrationTrace, []);

    // Incompatible caller-pinned version blocks bootstrap before components start
    await assert.rejects(
      () =>
        bootstrapApiProcess({
          configSource: src,
          expectedPrecedencePolicyVersion: 'f2.99.v1',
          logger: () => undefined,
        }),
      (err: unknown) => err instanceof ConfigurationVersionError && err.versionErrorCode === 'CONFIG_VERSION_INCOMPATIBLE',
    );

    const { versionAssessment, result } = await bootstrapApiProcess({
      configSource: src,
      logger: () => undefined,
    });
    try {
      assert.equal(versionAssessment.registryVersion, 'f2.09.v1');
      assert.equal(result.phase, 'READY');
      assert.deepEqual(result.initOrder, [
        'rt.svc.config',
        'rt.svc.failure-taxonomy',
        'rt.svc.health',
        'rt.svc.observability',
        'rt.host.composition-root',
      ]);
    } finally {
      await result.shutdown();
    }
  });
});
