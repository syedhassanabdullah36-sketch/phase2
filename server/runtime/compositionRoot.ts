/**
 * DISTROVA F2.02 / F2.03 — Canonical Per-Process Composition Root & DI Wiring.
 *
 * Single authoritative runtime wiring location per process role:
 *   - Uses a fresh, isolated production DiContainer per runtime instance.
 *   - Reuses F2.01 component IDs, F1.04 module ownership IDs, and F2.02 bootstrap
 *     ordering without creating a second Composition Root or global registry.
 *   - api: registers API-only components, reuses server/app.ts createApiApp,
 *          never registers or starts worker, scheduler, or cli components.
 *   - worker / scheduler / cli: register isolated role contracts only;
 *          execution engines remain deferred to F2.14 / F2.23.
 *
 * Preserves RT-EX-01 (server/events/eventBus.ts singleton) untouched.
 * Zero side effects on module import.
 */

import type { Express } from 'express';
import { createApiApp, type CreateApiAppOptions } from '../app.ts';
import { loadServerEnv, type ServerEnvConfig } from '../config/env.ts';
import {
  createProcessEnvSource,
  createRuntimeConfiguration,
  type ConfigurationSource,
  type RuntimeConfigurationAccessor,
} from '../config/architecture.ts';
import { assertValidRuntimeConfiguration } from '../config/schema.ts';
import {
  resolveAndValidateEnvironmentProfile,
  type EnvironmentProfileId,
  type ResolvedEnvironmentProfile,
} from '../config/profiles.ts';
import { resolveRuntimeConfigurationWithPrecedence } from '../config/precedence.ts';
import {
  assessVersionedRuntimeConfiguration,
  type VersionedConfigurationAssessment,
} from '../config/versioning.ts';
import {
  verifyRuntimeSecurityPosture,
  type RuntimeSecurityPosture,
} from './security.ts';
import {
  assertNoSecretValuesInConfig,
  createSecretsRegistry,
  createSecretsResolver,
  type SecretBundle,
  type SecretReference,
  type SecretsProvider,
  type SecretsRegistry,
  type SecretsResolver,
} from './secrets.ts';
import {
  assertNotSecretBearingObject,
  createProtectedSecretSession,
  type ProtectedSecretSession,
} from './secretProtection.ts';
import {
  createSecretLifecycleCoordinator,
  type SecretClock,
  type SecretLifecycleCoordinator,
  type StaleValuePolicy,
} from './secretLifecycle.ts';
import {
  createApplicationLifecycleStateMachine,
  type ApplicationLifecycleListener,
  type ApplicationLifecycleView,
} from './lifecycle.ts';
import {
  createStartupCoordinator,
  type StartupEventListener,
  type StartupSummary,
} from './startup.ts';
import {
  createBootstrapCoordinator,
  createComponentRegistry,
  type ComponentRegistry,
} from './bootstrap.ts';
import {
  createDiContainer,
  createToken,
  type DiContainer,
} from './container.ts';
import {
  buildRuntimeDependencyGraph,
  type RuntimeDependencyGraph,
} from './dependencyGraph.ts';
import {
  RuntimeBootstrapError,
  type BootstrapLogger,
  type BootstrapResult,
  type ProcessRole,
} from './types.ts';

export interface BaselineContractMarker {
  readonly status: 'contract_baseline';
}

export interface HealthRouteContract {
  readonly route: string;
}

/**
 * Canonical typed DI tokens for F2.03 runtime components (F2.01 IDs preserved).
 */
export const RUNTIME_TOKENS = Object.freeze({
  config: createToken<ServerEnvConfig>('rt.svc.config', 'ServerEnvConfig'),
  runtimeConfiguration: createToken<RuntimeConfigurationAccessor>(
    'rt.svc.config-architecture',
    'RuntimeConfigurationAccessor',
  ),
  environmentProfile: createToken<ResolvedEnvironmentProfile>(
    'rt.svc.environment-profile',
    'ResolvedEnvironmentProfile',
  ),
  configurationVersion: createToken<VersionedConfigurationAssessment>(
    'rt.svc.configuration-version',
    'VersionedConfigurationAssessment',
  ),
  securityPosture: createToken<RuntimeSecurityPosture>(
    'rt.svc.security-posture',
    'RuntimeSecurityPosture',
  ),
  secretsResolver: createToken<SecretsResolver>(
    'rt.svc.secrets',
    'SecretsResolver',
  ),
  failureTaxonomy: createToken<BaselineContractMarker>(
    'rt.svc.failure-taxonomy',
    'BaselineContractMarker',
  ),
  observability: createToken<BaselineContractMarker>(
    'rt.svc.observability',
    'BaselineContractMarker',
  ),
  health: createToken<HealthRouteContract>('rt.svc.health', 'HealthRouteContract'),
  apiApp: createToken<Express>('rt.host.composition-root', 'Express'),
  workerExec: createToken<never>('rt.exec.worker', 'WorkerRuntimeContract'),
  schedulerExec: createToken<never>('rt.exec.scheduler', 'SchedulerRuntimeContract'),
  cliExec: createToken<never>('rt.exec.cli', 'CliRuntimeContract'),
});

export interface ProcessCompositionOptions {
  readonly role: ProcessRole;
  readonly env?: ServerEnvConfig;
  readonly rawEnv?: NodeJS.ProcessEnv;
  readonly configSource?: ConfigurationSource;
  readonly configSources?: readonly ConfigurationSource[];
  readonly environmentProfile?: EnvironmentProfileId;
  readonly expectedSchemaVersion?: string;
  readonly expectedProfileContractVersion?: string;
  readonly expectedPrecedencePolicyVersion?: string;
  readonly secretsProviders?: readonly SecretsProvider[];
  readonly secretReferences?: readonly SecretReference[];
  readonly secretTimeoutMs?: number;
  readonly secretClock?: SecretClock;
  readonly staleValuePolicy?: StaleValuePolicy;
  readonly apiOptions?: CreateApiAppOptions;
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
  readonly correlationId?: string;
  readonly logger?: BootstrapLogger;
  readonly lifecycleObserver?: ApplicationLifecycleListener;
  readonly startupObserver?: StartupEventListener;
  readonly maxParallelInit?: number;
}

export interface ApiBootstrapOutput {
  readonly env: ServerEnvConfig;
  readonly app: Express;
  readonly configuration: RuntimeConfigurationAccessor;
  readonly environmentProfile: ResolvedEnvironmentProfile;
  readonly versionAssessment: VersionedConfigurationAssessment;
  readonly securityPosture: RuntimeSecurityPosture;
  readonly secretsResolver: SecretsResolver;
  readonly resolvedSecrets: SecretBundle;
  readonly secretProtection: ProtectedSecretSession;
  readonly secretLifecycle: SecretLifecycleCoordinator;
  readonly lifecycle: ApplicationLifecycleView;
  readonly startup: StartupSummary;
  readonly result: BootstrapResult;
}

function buildIsolatedSecretsStack(options: ProcessCompositionOptions): {
  readonly registry: SecretsRegistry;
  readonly resolver: SecretsResolver;
} {
  const registry = createSecretsRegistry();
  for (const provider of options.secretsProviders ?? []) {
    registry.registerProvider(provider);
  }
  for (const ref of options.secretReferences ?? []) {
    registry.registerReference(ref);
  }
  registry.lock();
  return {
    registry,
    resolver: createSecretsResolver(registry, {
      defaultTimeoutMs: options.secretTimeoutMs,
    }),
  };
}

function buildIsolatedSecretsResolver(options: ProcessCompositionOptions): SecretsResolver {
  return buildIsolatedSecretsStack(options).resolver;
}

/**
 * Builds and locks a fresh, strict production DI container containing ONLY
 * the components authorized for the requested process role.
 */
export function buildProcessContainer(options: ProcessCompositionOptions): DiContainer {
  const {
    role,
    env: providedEnv,
    rawEnv = process.env,
    configSource,
    configSources,
    environmentProfile,
    expectedSchemaVersion,
    expectedProfileContractVersion,
    expectedPrecedencePolicyVersion,
    apiOptions = {},
    timeoutMs = 10_000,
  } = options;
  const resolvedBundle = configSources
    ? resolveRuntimeConfigurationWithPrecedence({
        role,
        sources: configSources,
        environmentProfile,
        bootstrapTimeoutMs: timeoutMs,
      })
    : undefined;
  const activeSource = resolvedBundle
    ? {
        sourceId: resolvedBundle.configuration.getSnapshot().sourceId,
        kind: resolvedBundle.configuration.getSnapshot().sourceKind,
        read: () => resolvedBundle.resolvedEnv,
      }
    : providedEnv
      ? configSource
      : (configSource ?? createProcessEnvSource(rawEnv));
  const container = createDiContainer({ role });

  const registerRoleConfig = (targetRole: ProcessRole): void => {
    container.registerFactory({
      token: RUNTIME_TOKENS.config,
      ownerId: 'mod.server.config',
      allowedRoles: [targetRole],
      lifetime: 'singleton',
      disposalOwnership: 'external',
      dependencies: [],
      useFactory: () => providedEnv ?? loadServerEnv(activeSource!.read()),
    });
    container.registerFactory({
      token: RUNTIME_TOKENS.runtimeConfiguration,
      ownerId: 'mod.server.config',
      allowedRoles: [targetRole],
      lifetime: 'singleton',
      disposalOwnership: 'external',
      dependencies: [RUNTIME_TOKENS.config],
      useFactory: (deps) => {
        const accessor = createRuntimeConfiguration({
          role: targetRole,
          env: deps.get(RUNTIME_TOKENS.config),
          source: activeSource,
          bootstrapTimeoutMs: timeoutMs,
        });
        assertValidRuntimeConfiguration(accessor.getSnapshot(), { expectedRole: targetRole });
        return accessor;
      },
    });
    container.registerFactory({
      token: RUNTIME_TOKENS.environmentProfile,
      ownerId: 'mod.server.config',
      allowedRoles: [targetRole],
      lifetime: 'singleton',
      disposalOwnership: 'external',
      dependencies: [RUNTIME_TOKENS.runtimeConfiguration],
      useFactory: (deps) => {
        const accessor = deps.get(RUNTIME_TOKENS.runtimeConfiguration);
        return resolveAndValidateEnvironmentProfile(accessor.getSnapshot(), {
          explicitProfile: environmentProfile,
          rawEnv: activeSource?.read(),
          expectedRole: targetRole,
        });
      },
    });
    container.registerFactory({
      token: RUNTIME_TOKENS.configurationVersion,
      ownerId: 'mod.server.config',
      allowedRoles: [targetRole],
      lifetime: 'singleton',
      disposalOwnership: 'external',
      dependencies: [RUNTIME_TOKENS.runtimeConfiguration, RUNTIME_TOKENS.environmentProfile],
      useFactory: (deps) => {
        const accessor = deps.get(RUNTIME_TOKENS.runtimeConfiguration);
        const profile = deps.get(RUNTIME_TOKENS.environmentProfile);
        return assessVersionedRuntimeConfiguration(accessor.getSnapshot(), {
          environmentProfileId: profile.id,
          expectedSchemaVersion,
          expectedProfileContractVersion,
          expectedPrecedencePolicyVersion,
          expectedRole: targetRole,
        });
      },
    });
    container.registerFactory({
      token: RUNTIME_TOKENS.securityPosture,
      ownerId: 'mod.server.entry',
      allowedRoles: [targetRole],
      lifetime: 'singleton',
      disposalOwnership: 'external',
      dependencies: [
        RUNTIME_TOKENS.runtimeConfiguration,
        RUNTIME_TOKENS.environmentProfile,
        RUNTIME_TOKENS.configurationVersion,
      ],
      useFactory: (deps) => {
        const accessor = deps.get(RUNTIME_TOKENS.runtimeConfiguration);
        const profile = deps.get(RUNTIME_TOKENS.environmentProfile);
        return verifyRuntimeSecurityPosture({
          snapshot: accessor.getSnapshot(),
          expectedRole: targetRole,
          resolvedProfile: profile,
          rawEnv: activeSource?.read(),
        });
      },
    });
    container.registerFactory({
      token: RUNTIME_TOKENS.secretsResolver,
      ownerId: 'mod.server.config',
      allowedRoles: [targetRole],
      lifetime: 'singleton',
      disposalOwnership: 'external',
      dependencies: [RUNTIME_TOKENS.runtimeConfiguration, RUNTIME_TOKENS.securityPosture],
      useFactory: (deps) => {
        assertNoSecretValuesInConfig(
          deps.get(RUNTIME_TOKENS.runtimeConfiguration).getSnapshot(),
          'runtimeConfiguration',
        );
        return buildIsolatedSecretsResolver(options);
      },
    });
  };

  if (role === 'api') {
    registerRoleConfig('api');

    container.registerValue({
      token: RUNTIME_TOKENS.failureTaxonomy,
      ownerId: 'mod.server.middleware',
      allowedRoles: ['api'],
      lifetime: 'singleton',
      disposalOwnership: 'external',
      useValue: Object.freeze({ status: 'contract_baseline' as const }),
    });

    container.registerValue({
      token: RUNTIME_TOKENS.observability,
      ownerId: 'mod.server.middleware',
      allowedRoles: ['api'],
      lifetime: 'singleton',
      disposalOwnership: 'external',
      useValue: Object.freeze({ status: 'contract_baseline' as const }),
    });

    container.registerFactory({
      token: RUNTIME_TOKENS.health,
      ownerId: 'mod.server.health',
      allowedRoles: ['api'],
      lifetime: 'singleton',
      disposalOwnership: 'external',
      dependencies: [RUNTIME_TOKENS.config],
      useFactory: () => Object.freeze({ route: '/api/health' }),
    });

    container.registerFactory({
      token: RUNTIME_TOKENS.apiApp,
      ownerId: 'mod.server.entry',
      allowedRoles: ['api'],
      lifetime: 'singleton',
      disposalOwnership: 'external',
      dependencies: [
        RUNTIME_TOKENS.config,
        RUNTIME_TOKENS.failureTaxonomy,
        RUNTIME_TOKENS.observability,
        RUNTIME_TOKENS.health,
      ],
      useFactory: (deps) => {
        const cfg = deps.get(RUNTIME_TOKENS.config);
        return createApiApp(cfg, apiOptions);
      },
    });

    return container.lock();
  }

  // Non-API roles stay strictly isolated and honest (not_implemented until F2.14 / F2.23).
  if (role === 'worker') {
    registerRoleConfig('worker');
    container.registerFactory({
      token: RUNTIME_TOKENS.workerExec,
      ownerId: 'mod.server.entry',
      allowedRoles: ['worker'],
      lifetime: 'singleton',
      disposalOwnership: 'external',
      dependencies: [RUNTIME_TOKENS.config],
      useFactory: () => {
        throw new RuntimeBootstrapError(
          'BOOTSTRAP_ROLE_NOT_IMPLEMENTED',
          'BUSINESS_RULE',
          'Worker execution runtime is not implemented yet (deferred to F2.23).',
          { componentId: 'rt.exec.worker' },
        );
      },
    });
    return container.lock();
  }

  if (role === 'scheduler') {
    registerRoleConfig('scheduler');
    container.registerFactory({
      token: RUNTIME_TOKENS.schedulerExec,
      ownerId: 'mod.server.entry',
      allowedRoles: ['scheduler'],
      lifetime: 'singleton',
      disposalOwnership: 'external',
      dependencies: [RUNTIME_TOKENS.config],
      useFactory: () => {
        throw new RuntimeBootstrapError(
          'BOOTSTRAP_ROLE_NOT_IMPLEMENTED',
          'BUSINESS_RULE',
          'Scheduler execution runtime is not implemented yet (deferred to F2.23).',
          { componentId: 'rt.exec.scheduler' },
        );
      },
    });
    return container.lock();
  }

  if (role === 'cli') {
    registerRoleConfig('cli');
    container.registerFactory({
      token: RUNTIME_TOKENS.cliExec,
      ownerId: 'mod.server.entry',
      allowedRoles: ['cli'],
      lifetime: 'singleton',
      disposalOwnership: 'external',
      dependencies: [RUNTIME_TOKENS.config],
      useFactory: () => {
        throw new RuntimeBootstrapError(
          'BOOTSTRAP_ROLE_NOT_IMPLEMENTED',
          'BUSINESS_RULE',
          'CLI administrative runtime is not implemented yet (deferred to F2.14).',
          { componentId: 'rt.exec.cli' },
        );
      },
    });
    return container.lock();
  }

  throw new RuntimeBootstrapError(
    'BOOTSTRAP_INVALID_ROLE',
    'VALIDATION',
    `Unsupported process role: "${String(role)}".`,
  );
}

/**
 * Registers only the runtime components authorized for the requested process role.
 * Reuses F2.01 component IDs, F1.04 module ownership IDs, and the F2.03 DI container.
 */
export function buildProcessRegistry(options: ProcessCompositionOptions): ComponentRegistry {
  const { role } = options;
  const container = buildProcessContainer(options);
  const registry = createComponentRegistry();

  if (role === 'api') {
    registry.register<ServerEnvConfig>({
      id: 'rt.svc.config',
      ownerId: 'mod.server.config',
      allowedRoles: ['api'],
      dependencies: [],
      init: () => container.resolve(RUNTIME_TOKENS.config),
      dispose: async () => {
        await container.dispose();
      },
    });

    registry.register<BaselineContractMarker>({
      id: 'rt.svc.failure-taxonomy',
      ownerId: 'mod.server.middleware',
      allowedRoles: ['api'],
      dependencies: [],
      init: () => container.resolve(RUNTIME_TOKENS.failureTaxonomy),
    });

    registry.register<BaselineContractMarker>({
      id: 'rt.svc.observability',
      ownerId: 'mod.server.middleware',
      allowedRoles: ['api'],
      dependencies: [],
      init: () => container.resolve(RUNTIME_TOKENS.observability),
    });

    registry.register<HealthRouteContract>({
      id: 'rt.svc.health',
      ownerId: 'mod.server.health',
      allowedRoles: ['api'],
      dependencies: ['rt.svc.config'],
      init: () => container.resolve(RUNTIME_TOKENS.health),
    });

    registry.register<Express>({
      id: 'rt.host.composition-root',
      ownerId: 'mod.server.entry',
      allowedRoles: ['api'],
      dependencies: [
        'rt.svc.config',
        'rt.svc.failure-taxonomy',
        'rt.svc.observability',
        'rt.svc.health',
      ],
      init: () => container.resolve(RUNTIME_TOKENS.apiApp),
    });

    return registry;
  }

  if (role === 'worker') {
    registry.register<ServerEnvConfig>({
      id: 'rt.svc.config',
      ownerId: 'mod.server.config',
      allowedRoles: ['worker'],
      dependencies: [],
      init: () => container.resolve(RUNTIME_TOKENS.config),
      dispose: async () => {
        await container.dispose();
      },
    });
    registry.register({
      id: 'rt.exec.worker',
      ownerId: 'mod.server.entry',
      allowedRoles: ['worker'],
      dependencies: ['rt.svc.config'],
      init: () => container.resolve(RUNTIME_TOKENS.workerExec),
    });
    return registry;
  }

  if (role === 'scheduler') {
    registry.register<ServerEnvConfig>({
      id: 'rt.svc.config',
      ownerId: 'mod.server.config',
      allowedRoles: ['scheduler'],
      dependencies: [],
      init: () => container.resolve(RUNTIME_TOKENS.config),
      dispose: async () => {
        await container.dispose();
      },
    });
    registry.register({
      id: 'rt.exec.scheduler',
      ownerId: 'mod.server.entry',
      allowedRoles: ['scheduler'],
      dependencies: ['rt.svc.config'],
      init: () => container.resolve(RUNTIME_TOKENS.schedulerExec),
    });
    return registry;
  }

  if (role === 'cli') {
    registry.register<ServerEnvConfig>({
      id: 'rt.svc.config',
      ownerId: 'mod.server.config',
      allowedRoles: ['cli'],
      dependencies: [],
      init: () => container.resolve(RUNTIME_TOKENS.config),
      dispose: async () => {
        await container.dispose();
      },
    });
    registry.register({
      id: 'rt.exec.cli',
      ownerId: 'mod.server.entry',
      allowedRoles: ['cli'],
      dependencies: ['rt.svc.config'],
      init: () => container.resolve(RUNTIME_TOKENS.cliExec),
    });
    return registry;
  }

  throw new RuntimeBootstrapError(
    'BOOTSTRAP_INVALID_ROLE',
    'VALIDATION',
    `Unsupported process role: "${String(role)}".`,
  );
}

/**
 * Builds and cross-validates the explicit F2.04 runtime dependency graph
 * from the canonical Composition Root's DI container and component registry.
 */
export function buildProcessDependencyGraph(
  options: ProcessCompositionOptions,
): RuntimeDependencyGraph {
  const container = buildProcessContainer(options);
  const registry = buildProcessRegistry(options);
  return buildRuntimeDependencyGraph({
    role: options.role,
    components: registry.list(),
    diSummaries: container.list(),
  });
}

async function bootstrapProcessInternal(options: ProcessCompositionOptions): Promise<{
  readonly result: BootstrapResult;
  readonly secretsResolver: SecretsResolver;
  readonly resolvedSecrets: SecretBundle;
  readonly secretProtection: ProtectedSecretSession;
  readonly secretLifecycle: SecretLifecycleCoordinator;
  readonly lifecycle: ApplicationLifecycleView;
  readonly startup: StartupSummary;
}> {
  const initialRuntimeId = options.correlationId ?? `${options.role}:${options.environmentProfile ?? 'pending'}`;
  const lifecycleBundle = createApplicationLifecycleStateMachine({
    role: options.role,
    runtimeId: initialRuntimeId,
    ownerId: 'mod.server.entry',
    environment: options.environmentProfile ?? 'development',
    correlationId: initialRuntimeId,
    onEvent: options.lifecycleObserver,
  });
  const { ownerToken, controller: lifecycleController, view: lifecycleView } = lifecycleBundle;

  let secretProtection: ProtectedSecretSession | undefined;
  let secretsResolver: SecretsResolver | undefined;
  let resolvedSecrets: SecretBundle | undefined;
  let secretLifecycle: SecretLifecycleCoordinator | undefined;
  let rawResult: BootstrapResult | undefined;
  let preConfigSnapshot: ReturnType<RuntimeConfigurationAccessor['getSnapshot']> | undefined;
  let profile: ResolvedEnvironmentProfile | undefined;
  let activeSource: ConfigurationSource | undefined;

  const registry = buildProcessRegistry(options);

  const recordFailure = (err: unknown, phase: 'initialization' | 'startup' | 'shutdown'): void => {
    const code =
      err && typeof err === 'object' && 'code' in err && typeof (err as { code: unknown }).code === 'string'
        ? (err as { code: string }).code
        : `LIFECYCLE_${phase.toUpperCase()}_FAILED`;
    const classification =
      err &&
      typeof err === 'object' &&
      'classification' in err &&
      typeof (err as { classification: unknown }).classification === 'string'
        ? (err as { classification: 'VALIDATION' | 'AUTHENTICATION' | 'AUTHORIZATION' | 'NOT_FOUND' | 'CONFLICT' | 'BUSINESS_RULE' | 'DEPENDENCY' | 'TIMEOUT' | 'RESOURCE_EXHAUSTION' | 'INTERNAL' }).classification
        : 'INTERNAL';
    const componentId =
      err && typeof err === 'object' && 'componentId' in err && typeof (err as { componentId: unknown }).componentId === 'string'
        ? (err as { componentId: string }).componentId
        : undefined;
    lifecycleController.fail(
      {
        code,
        classification,
        phase,
        componentId,
        message: err instanceof Error ? err.message : String(err),
        idempotentIfFailed: true,
      },
      ownerToken,
    );
  };

  try {
    await lifecycleController.transition('INITIALIZING', {
      ownerToken,
      reasonCode: 'composition_root_init_started',
      timeoutMs: options.timeoutMs,
      signal: options.signal,
    });
    lifecycleController.setReadinessGate('diContainerLocked', true, ownerToken);

    const startupCoordinator = createStartupCoordinator({
      role: options.role,
      runtimeId: initialRuntimeId,
      environment: options.environmentProfile ?? 'development',
      correlationId: initialRuntimeId,
      registry,
      lifecycleController,
      lifecycleOwnerToken: ownerToken,
      maxParallelInit: options.maxParallelInit,
      timeoutMs: options.timeoutMs,
      signal: options.signal,
      onEvent: options.startupObserver,
      validateConfig: () => {
        const resolvedBundle = options.configSources
          ? resolveRuntimeConfigurationWithPrecedence({
              role: options.role,
              sources: options.configSources,
              environmentProfile: options.environmentProfile,
              bootstrapTimeoutMs: options.timeoutMs,
            })
          : undefined;
        activeSource = resolvedBundle
          ? {
              sourceId: resolvedBundle.configuration.getSnapshot().sourceId,
              kind: resolvedBundle.configuration.getSnapshot().sourceKind,
              read: () => resolvedBundle.resolvedEnv,
            }
          : options.env
            ? options.configSource
            : (options.configSource ?? createProcessEnvSource(options.rawEnv ?? process.env));
        const preConfig = resolvedBundle?.configuration ?? createRuntimeConfiguration({
          role: options.role,
          env: options.env,
          source: activeSource,
          bootstrapTimeoutMs: options.timeoutMs,
        });
        preConfigSnapshot = preConfig.getSnapshot();
        assertNoSecretValuesInConfig(preConfigSnapshot, 'runtimeConfiguration');
        assertNotSecretBearingObject(preConfigSnapshot, 'runtimeConfiguration');
        profile = resolvedBundle?.environmentProfile ?? resolveAndValidateEnvironmentProfile(preConfigSnapshot, {
          explicitProfile: options.environmentProfile,
          rawEnv: activeSource?.read(),
          expectedRole: options.role,
        });
        assessVersionedRuntimeConfiguration(preConfigSnapshot, {
          environmentProfileId: profile.id,
          expectedSchemaVersion: options.expectedSchemaVersion,
          expectedProfileContractVersion: options.expectedProfileContractVersion,
          expectedPrecedencePolicyVersion: options.expectedPrecedencePolicyVersion,
          expectedRole: options.role,
        });
        lifecycleController.setReadinessGate('configValidated', true, ownerToken);
      },
      verifySecurityAndSecrets: async () => {
        verifyRuntimeSecurityPosture({
          snapshot: preConfigSnapshot!,
          expectedRole: options.role,
          resolvedProfile: profile!,
          rawEnv: activeSource?.read(),
        });
        lifecycleController.setReadinessGate('securityVerified', true, ownerToken);

        // Resolve required secrets and initialize lifecycle coordinator strictly before component init.
        const { registry: secretsRegistry, resolver: builtResolver } = buildIsolatedSecretsStack(options);
        secretsResolver = builtResolver;
        const componentId = options.role === 'api' ? 'rt.host.composition-root' : `rt.exec.${options.role}`;
        resolvedSecrets = await secretsResolver.resolveRequiredForRole({
          role: options.role,
          componentId,
          timeoutMs: options.secretTimeoutMs ?? options.timeoutMs,
          signal: options.signal,
        });
        const runtimeId = options.correlationId ?? `${options.role}:${profile!.id}`;
        secretProtection = createProtectedSecretSession({
          role: options.role,
          runtimeInstanceId: runtimeId,
          bundle: resolvedSecrets,
        });
        secretLifecycle = createSecretLifecycleCoordinator({
          role: options.role,
          runtimeId,
          registry: secretsRegistry,
          resolver: secretsResolver,
          providers: options.secretsProviders,
          protectionSession: secretProtection,
          clock: options.secretClock,
          staleValuePolicy: options.staleValuePolicy,
        });
        for (const refId of resolvedSecrets.listReferenceIds()) {
          const handle = resolvedSecrets.get(refId);
          secretLifecycle.registerInitialVersion({
            referenceId: refId,
            providerId: handle.metadata.providerId,
            version: handle.metadata.version,
            ownerId: handle.metadata.ownerId,
            sensitivityClass: 'restricted_credential',
          });
          const evaluation = await secretLifecycle.evaluateReference(refId, {
            timeoutMs: options.secretTimeoutMs ?? options.timeoutMs,
            signal: options.signal,
          });
          if (!evaluation.allowsNewUse) {
            secretLifecycle.assertUsableForNewAccess(refId, componentId, resolvedSecrets.listReferenceIds());
          }
        }
        lifecycleController.setReadinessGate('secretsReady', true, ownerToken);
      },
      initializeComponents: async () => {
        const coordinator = createBootstrapCoordinator({
          role: options.role,
          registry,
          environment: profile!.id,
          correlationId: options.correlationId,
          timeoutMs: options.timeoutMs,
          signal: options.signal,
          logger: options.logger,
        });
        rawResult = await coordinator.bootstrap();
        return { initOrder: rawResult.initOrder };
      },
    });

    const startup = await startupCoordinator.execute();
    if (lifecycleView.getState() === 'INITIALIZING') {
      await lifecycleController.transition('INITIALIZED', {
        ownerToken,
        reasonCode: 'composition_root_initialized',
        timeoutMs: options.timeoutMs,
      });
    }
    if (lifecycleView.getState() === 'INITIALIZED') {
      await lifecycleController.transition('STARTING', {
        ownerToken,
        reasonCode: 'composition_root_starting',
        timeoutMs: options.timeoutMs,
      });
    }
    if (lifecycleView.getState() === 'STARTING') {
      lifecycleController.setReadinessGate('startupCompleted', true, ownerToken);
      await lifecycleController.transition('RUNNING', {
        ownerToken,
        reasonCode: 'composition_root_running',
        timeoutMs: options.timeoutMs,
      });
    }

    const activeResult = rawResult!;
    const result: BootstrapResult = Object.freeze({
      ...activeResult,
      shutdown: async () => {
        if (lifecycleView.getState() === 'STOPPED') {
          return activeResult.shutdown();
        }
        let report = { attemptedOrder: [] as readonly string[], failures: [] as readonly { readonly componentId: string; readonly errorName: string; readonly message: string }[] };
        await lifecycleController.stop(
          async () => {
            try {
              report = await activeResult.shutdown();
            } finally {
              if (secretProtection) {
                secretProtection.dispose();
              }
            }
          },
          { ownerToken, reasonCode: 'composition_root_shutdown', timeoutMs: options.timeoutMs },
        );
        return report;
      },
    });
    return {
      result,
      secretsResolver: secretsResolver!,
      resolvedSecrets: resolvedSecrets!,
      secretProtection: secretProtection!,
      secretLifecycle: secretLifecycle!,
      lifecycle: lifecycleView,
      startup,
    };
  } catch (err) {
    recordFailure(err, lifecycleView.getState() === 'STARTING' ? 'startup' : 'initialization');
    if (secretProtection) {
      secretProtection.dispose();
    }
    // Unwrap StartupError when cause is a domain/bootstrap/secret error so F2.02–F2.13 callers receive original typed errors.
    if (err && typeof err === 'object' && 'cause' in err && (err as { cause?: unknown }).cause) {
      const inner = (err as { cause: unknown }).cause;
      if (inner && typeof inner === 'object' && 'name' in inner && (inner as { name: string }).name !== 'StartupError') {
        throw inner;
      }
      if (inner && typeof inner === 'object' && 'cause' in inner && (inner as { cause?: unknown }).cause) {
        throw (inner as { cause: unknown }).cause;
      }
    }
    throw err;
  }
}

/**
 * Bootstraps the requested process role deterministically through the canonical Composition Root.
 */
export async function bootstrapProcess(options: ProcessCompositionOptions): Promise<BootstrapResult> {
  const { result } = await bootstrapProcessInternal(options);
  return result;
}

/**
 * Canonical API bootstrap entrypoint. Never binds a listening socket directly
 * so callers (server.ts or tests) retain explicit listener ownership.
 */
export async function bootstrapApiProcess(
  options: Omit<ProcessCompositionOptions, 'role'> = {},
): Promise<ApiBootstrapOutput> {
  const { result, secretsResolver, resolvedSecrets, secretProtection, secretLifecycle, lifecycle, startup } = await bootstrapProcessInternal({
    ...options,
    role: 'api',
  });
  const env = result.getInstance<ServerEnvConfig>('rt.svc.config');
  const resolvedBundle = options.configSources
    ? resolveRuntimeConfigurationWithPrecedence({
        role: 'api',
        sources: options.configSources,
        environmentProfile: options.environmentProfile,
        bootstrapTimeoutMs: options.timeoutMs,
      })
    : undefined;
  const activeSource = resolvedBundle
    ? {
        sourceId: resolvedBundle.configuration.getSnapshot().sourceId,
        kind: resolvedBundle.configuration.getSnapshot().sourceKind,
        read: () => resolvedBundle.resolvedEnv,
      }
    : options.env
      ? options.configSource
      : (options.configSource ?? createProcessEnvSource(options.rawEnv ?? process.env));
  const configuration = resolvedBundle?.configuration ?? createRuntimeConfiguration({
    role: 'api',
    env,
    source: activeSource,
    bootstrapTimeoutMs: options.timeoutMs,
  });
  assertValidRuntimeConfiguration(configuration.getSnapshot(), { expectedRole: 'api' });
  const environmentProfile = resolvedBundle?.environmentProfile ?? resolveAndValidateEnvironmentProfile(configuration.getSnapshot(), {
    explicitProfile: options.environmentProfile,
    rawEnv: activeSource?.read(),
    expectedRole: 'api',
  });
  const versionAssessment = assessVersionedRuntimeConfiguration(configuration.getSnapshot(), {
    environmentProfileId: environmentProfile.id,
    expectedSchemaVersion: options.expectedSchemaVersion,
    expectedProfileContractVersion: options.expectedProfileContractVersion,
    expectedPrecedencePolicyVersion: options.expectedPrecedencePolicyVersion,
    expectedRole: 'api',
  });
  const securityPosture = verifyRuntimeSecurityPosture({
    snapshot: configuration.getSnapshot(),
    expectedRole: 'api',
    resolvedProfile: environmentProfile,
    rawEnv: activeSource?.read(),
  });
  return {
    env,
    app: result.getInstance<Express>('rt.host.composition-root'),
    configuration,
    environmentProfile,
    versionAssessment,
    securityPosture,
    secretsResolver,
    resolvedSecrets,
    secretProtection,
    secretLifecycle,
    lifecycle,
    startup,
    result,
  };
}
