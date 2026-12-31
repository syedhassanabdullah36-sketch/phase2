/**
 * DISTROVA F2.15 — Startup & Initialization Management.
 *
 * Single authoritative, deterministic, process-role-aware startup coordinator:
 *   - Enforces 7 explicit startup phases in strict order:
 *       1. CONFIG_VALIDATION
 *       2. SECURITY_AND_SECRETS
 *       3. DEPENDENCY_GRAPH_VALIDATION
 *       4. COMPONENT_INITIALIZATION
 *       5. INFRASTRUCTURE_PREPARATION
 *       6. ROLE_STARTUP_HOOKS
 *       7. READINESS_CONFIRMATION
 *   - Reuses F2.04 dependency graph ordering & executionLayers (zero duplicate graph engine).
 *   - Controlled parallel initialization ONLY within independent F2.04 layers.
 *   - Explicit mandatory vs optional component startup policies.
 *   - Reverse LIFO cleanup of initialized components on partial failure.
 *   - Single-flight idempotent execution; rejects concurrent and post-failure retries.
 *   - Bounded timeout & AbortSignal cancellation with referenced timers cleared in finally.
 *   - Strict F2.14 lifecycle integration (never enters RUNNING on failure).
 *   - F1.28-compatible structured, redacted phase events (zero secret exposure).
 *
 * Stop boundaries (explicit non-claims):
 *   - Does NOT implement OS signal handling or graceful shutdown orchestration (F2.16).
 *   - Does NOT implement complete resource cleanup management (F2.17).
 *   - Does NOT introduce external infrastructure dependencies or business logic.
 *   - Zero direct process.env reads, zero global mutable state, zero Math.random().
 */

import type { CleanupFailure, F1FailureClassification, ProcessRole } from './types.ts';
import type { ComponentRegistry } from './bootstrap.ts';
import {
  getDependencyPath,
  getTransitiveDependents,
  type RuntimeDependencyGraph,
} from './dependencyGraph.ts';
import { deepFreeze } from '../config/architecture.ts';
import { redactSensitiveValue } from '../config/schema.ts';
import { assertRoleCapability, RUNTIME_SECURITY_CONTRACT_VERSION } from './security.ts';
import { redactSensitiveValueDeep } from './secretProtection.ts';
import {
  APPLICATION_LIFECYCLE_CONTRACT_VERSION,
  type ApplicationLifecycleController,
  type LifecycleOwnershipToken,
} from './lifecycle.ts';

export const STARTUP_CONTRACT_VERSION = 'f2.15.v1' as const;
export const DEFAULT_STARTUP_TIMEOUT_MS = 15_000 as const;
export const MAX_STARTUP_TIMEOUT_MS = 60_000 as const;
export const DEFAULT_MAX_PARALLEL_INIT = 4 as const;

export type StartupPhaseName =
  | 'CONFIG_VALIDATION'
  | 'SECURITY_AND_SECRETS'
  | 'DEPENDENCY_GRAPH_VALIDATION'
  | 'COMPONENT_INITIALIZATION'
  | 'INFRASTRUCTURE_PREPARATION'
  | 'ROLE_STARTUP_HOOKS'
  | 'READINESS_CONFIRMATION';

export type ComponentStartupCriticality = 'mandatory' | 'optional';

export type StartupErrorCode =
  | 'STARTUP_INVALID_ARGUMENT'
  | 'STARTUP_ALREADY_RUNNING'
  | 'STARTUP_PREVIOUSLY_FAILED'
  | 'STARTUP_ROLE_MISMATCH'
  | 'STARTUP_CONFIG_FAILED'
  | 'STARTUP_SECURITY_OR_SECRET_FAILED'
  | 'STARTUP_GRAPH_FAILED'
  | 'STARTUP_COMPONENT_FAILED'
  | 'STARTUP_INFRA_FAILED'
  | 'STARTUP_HOOK_FAILED'
  | 'STARTUP_READINESS_FAILED'
  | 'STARTUP_TIMEOUT'
  | 'STARTUP_CANCELLED';

export interface StartupPhaseEvent {
  readonly timestamp: string;
  readonly severity: 'DEBUG' | 'INFO' | 'WARN' | 'ERROR' | 'FATAL';
  readonly service: string;
  readonly environment: string;
  readonly eventName: string;
  readonly correlationId: string;
  readonly errorClassification: F1FailureClassification | null;
  readonly errorCode: string | null;
  readonly contractVersion: typeof STARTUP_CONTRACT_VERSION;
  readonly runtimeId: string;
  readonly role: ProcessRole;
  readonly sequence: number;
  readonly phase: StartupPhaseName;
  readonly status: 'started' | 'completed' | 'failed' | 'warning';
  readonly componentId?: string;
  readonly metadata?: Readonly<Record<string, unknown>>;
  readonly containsSecretValue: false;
}

export type StartupEventListener = (event: StartupPhaseEvent) => void;

export interface StartupPhaseDefinition {
  readonly phase: StartupPhaseName;
  readonly order: number;
  readonly entryCondition: string;
  readonly responsibility: string;
  readonly completionCriterion: string;
}

export interface StartupManagementMetadata {
  readonly contractVersion: typeof STARTUP_CONTRACT_VERSION;
  readonly lifecycleContractVersion: typeof APPLICATION_LIFECYCLE_CONTRACT_VERSION;
  readonly securityContractVersion: typeof RUNTIME_SECURITY_CONTRACT_VERSION;
  readonly implementsSignalHandling: false;
  readonly implementsGracefulShutdownOrchestration: false;
  readonly implementsCompleteResourceCleanup: false;
  readonly implementsExternalInfrastructureDependencies: false;
  readonly implementsBusinessDomainLogic: false;
  readonly implementsAuthentication: false;
  readonly implementsTenantAuthorization: false;
  readonly reusesF201ToF214: true;
  readonly reusesF204DependencyGraph: true;
  readonly oneCoordinatorPerRuntimeInstance: true;
}

export interface OptionalComponentFailure {
  readonly componentId: string;
  readonly phase: StartupPhaseName;
  readonly code: string;
  readonly classification: F1FailureClassification;
  readonly message: string;
  readonly containsSecretValue: false;
}

export interface StartupCleanupSummary {
  readonly attemptedOrder: readonly string[];
  readonly failures: readonly CleanupFailure[];
}

export interface StartupFailureSummary {
  readonly contractVersion: typeof STARTUP_CONTRACT_VERSION;
  readonly phase: StartupPhaseName;
  readonly code: StartupErrorCode;
  readonly classification: F1FailureClassification;
  readonly failedComponentId?: string;
  readonly dependencyPath: readonly string[];
  readonly blockedDependents: readonly string[];
  readonly message: string;
  readonly cleanup: StartupCleanupSummary;
  readonly containsSecretValue: false;
}

export interface StartupSummary {
  readonly contractVersion: typeof STARTUP_CONTRACT_VERSION;
  readonly runtimeId: string;
  readonly role: ProcessRole;
  readonly environment: string;
  readonly correlationId: string;
  readonly completedPhases: readonly StartupPhaseName[];
  readonly initOrder: readonly string[];
  readonly executionLayers: readonly (readonly string[])[];
  readonly parallelizedLayers: number;
  readonly maxParallelInit: number;
  readonly optionalFailures: readonly OptionalComponentFailure[];
  readonly hasOptionalDegradation: boolean;
  readonly idempotentReplay: boolean;
  readonly totalDurationMs: number;
  readonly eventCount: number;
  readonly containsSecretValue: false;
}

export interface StartupComponentPlanEntry {
  readonly id: string;
  readonly criticality: ComponentStartupCriticality;
  readonly init: (ctx: {
    readonly role: ProcessRole;
    readonly correlationId: string;
    readonly environment: string;
    readonly signal: AbortSignal;
    readonly getInstance: <T = unknown>(id: string) => T;
  }) => unknown | Promise<unknown>;
  readonly dispose?: (instance: unknown, ctx: {
    readonly role: ProcessRole;
    readonly correlationId: string;
    readonly environment: string;
    readonly signal: AbortSignal;
  }) => void | Promise<void>;
}

export interface StartupHookContext {
  readonly role: ProcessRole;
  readonly runtimeId: string;
  readonly environment: string;
  readonly correlationId: string;
  readonly signal: AbortSignal;
  readonly getInstance: <T = unknown>(componentId: string) => T;
}

export interface StartupHookSpec {
  readonly id: string;
  readonly role: ProcessRole;
  readonly criticality?: ComponentStartupCriticality;
  readonly run: (ctx: StartupHookContext) => void | Promise<void>;
}

export interface StartupCoordinatorOptions {
  readonly role: ProcessRole;
  readonly runtimeId: string;
  readonly environment: string;
  readonly correlationId: string;
  readonly registry: ComponentRegistry;
  readonly lifecycleController?: ApplicationLifecycleController;
  readonly lifecycleOwnerToken?: LifecycleOwnershipToken;
  readonly validateConfig: (signal: AbortSignal) => void | Promise<void>;
  readonly verifySecurityAndSecrets: (signal: AbortSignal) => void | Promise<void>;
  readonly componentPlans?: readonly StartupComponentPlanEntry[];
  readonly initializeComponents?: (
    graph: RuntimeDependencyGraph,
    signal: AbortSignal,
  ) => Promise<{ readonly initOrder: readonly string[] }>;
  readonly infrastructureHooks?: readonly StartupHookSpec[];
  readonly roleStartupHooks?: readonly StartupHookSpec[];
  readonly confirmReadiness?: (signal: AbortSignal) => void | Promise<void>;
  readonly maxParallelInit?: number;
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
  readonly nowMs?: () => number;
  readonly onEvent?: StartupEventListener;
}

export interface StartupCoordinator {
  readonly contractVersion: typeof STARTUP_CONTRACT_VERSION;
  readonly runtimeId: string;
  readonly role: ProcessRole;
  readonly execute: () => Promise<StartupSummary>;
  readonly getStatus: () => 'idle' | 'starting' | 'succeeded' | 'failed';
  readonly getSummary: () => StartupSummary | null;
  readonly getFailure: () => StartupFailureSummary | null;
  readonly getEvents: () => readonly StartupPhaseEvent[];
  readonly cleanupInitialized: (signal?: AbortSignal) => Promise<StartupCleanupSummary>;
}

export const STARTUP_PHASES: readonly StartupPhaseName[] = Object.freeze([
  'CONFIG_VALIDATION',
  'SECURITY_AND_SECRETS',
  'DEPENDENCY_GRAPH_VALIDATION',
  'COMPONENT_INITIALIZATION',
  'INFRASTRUCTURE_PREPARATION',
  'ROLE_STARTUP_HOOKS',
  'READINESS_CONFIRMATION',
]);

export const STARTUP_PHASE_DEFINITIONS: readonly StartupPhaseDefinition[] = deepFreeze([
  {
    phase: 'CONFIG_VALIDATION',
    order: 1,
    entryCondition: 'Runtime instance created with explicit process role.',
    responsibility: 'Validate configuration schema, environment profile, precedence, and version contracts.',
    completionCriterion: 'configValidated readiness gate satisfied with zero schema/profile errors.',
  },
  {
    phase: 'SECURITY_AND_SECRETS',
    order: 2,
    entryCondition: 'CONFIG_VALIDATION completed.',
    responsibility: 'Verify runtime security posture and evaluate required secrets before component init.',
    completionCriterion: 'securityVerified and secretsReady readiness gates satisfied.',
  },
  {
    phase: 'DEPENDENCY_GRAPH_VALIDATION',
    order: 3,
    entryCondition: 'SECURITY_AND_SECRETS completed.',
    responsibility: 'Reuse F2.04 buildGraphForRole() to validate DAG integrity and compute executionLayers.',
    completionCriterion: 'dependencyGraphValidated and diContainerLocked gates satisfied.',
  },
  {
    phase: 'COMPONENT_INITIALIZATION',
    order: 4,
    entryCondition: 'DEPENDENCY_GRAPH_VALIDATION completed.',
    responsibility: 'Initialize components layer-by-layer with bounded parallelism inside independent layers.',
    completionCriterion: 'All mandatory components initialized; optional failures recorded explicitly.',
  },
  {
    phase: 'INFRASTRUCTURE_PREPARATION',
    order: 5,
    entryCondition: 'COMPONENT_INITIALIZATION completed.',
    responsibility: 'Run controlled infrastructure/resource preparation hooks for the active process role.',
    completionCriterion: 'All mandatory infrastructure hooks succeeded.',
  },
  {
    phase: 'ROLE_STARTUP_HOOKS',
    order: 6,
    entryCondition: 'INFRASTRUCTURE_PREPARATION completed.',
    responsibility: 'Execute process-role-specific startup hooks strictly isolated to the active role.',
    completionCriterion: 'All mandatory role startup hooks succeeded.',
  },
  {
    phase: 'READINESS_CONFIRMATION',
    order: 7,
    entryCondition: 'ROLE_STARTUP_HOOKS completed.',
    responsibility: 'Confirm final startup readiness and transition F2.14 lifecycle state machine to RUNNING.',
    completionCriterion: 'All mandatory lifecycle gates satisfied and state equals RUNNING.',
  },
]);

export const STARTUP_MANAGEMENT_METADATA: StartupManagementMetadata = Object.freeze({
  contractVersion: STARTUP_CONTRACT_VERSION,
  lifecycleContractVersion: APPLICATION_LIFECYCLE_CONTRACT_VERSION,
  securityContractVersion: RUNTIME_SECURITY_CONTRACT_VERSION,
  implementsSignalHandling: false,
  implementsGracefulShutdownOrchestration: false,
  implementsCompleteResourceCleanup: false,
  implementsExternalInfrastructureDependencies: false,
  implementsBusinessDomainLogic: false,
  implementsAuthentication: false,
  implementsTenantAuthorization: false,
  reusesF201ToF214: true,
  reusesF204DependencyGraph: true,
  oneCoordinatorPerRuntimeInstance: true,
});

export class StartupError extends Error {
  readonly code: StartupErrorCode;
  readonly classification: F1FailureClassification;
  readonly contractVersion: typeof STARTUP_CONTRACT_VERSION;
  readonly phase?: StartupPhaseName;
  readonly componentId?: string;
  readonly failure?: StartupFailureSummary;

  constructor(
    code: StartupErrorCode,
    classification: F1FailureClassification,
    message: string,
    options: {
      readonly phase?: StartupPhaseName;
      readonly componentId?: string;
      readonly failure?: StartupFailureSummary;
      readonly cause?: unknown;
    } = {},
  ) {
    super(redactSensitiveValue(message).slice(0, 320));
    this.name = 'StartupError';
    this.code = code;
    this.classification = classification;
    this.contractVersion = STARTUP_CONTRACT_VERSION;
    this.phase = options.phase;
    this.componentId = options.componentId;
    this.failure = options.failure;
    if (options.cause !== undefined) {
      this.cause = options.cause;
    }
  }
}

function safeMsg(err: unknown): string {
  return redactSensitiveValue(err instanceof Error ? err.message : String(err)).slice(0, 300);
}

function classifyError(err: unknown): F1FailureClassification {
  if (err && typeof err === 'object' && 'classification' in err) {
    const c = (err as { classification: unknown }).classification;
    if (
      c === 'VALIDATION' || c === 'AUTHENTICATION' || c === 'AUTHORIZATION' ||
      c === 'NOT_FOUND' || c === 'CONFLICT' || c === 'BUSINESS_RULE' ||
      c === 'DEPENDENCY' || c === 'TIMEOUT' || c === 'RESOURCE_EXHAUSTION' || c === 'INTERNAL'
    ) {
      return c;
    }
  }
  return 'INTERNAL';
}

function safeCode(err: unknown, fallback: string): string {
  if (err && typeof err === 'object' && 'code' in err && typeof (err as { code: unknown }).code === 'string') {
    return redactSensitiveValue((err as { code: string }).code).slice(0, 80);
  }
  return fallback;
}

async function runBounded<T>(
  op: (signal: AbortSignal) => Promise<T> | T,
  signal: AbortSignal,
  timeoutMs: number,
  phase: StartupPhaseName,
  componentId?: string,
): Promise<T> {
  if (signal.aborted) {
    const reason = signal.reason;
    if (reason instanceof StartupError) throw reason;
    throw new StartupError('STARTUP_CANCELLED', 'TIMEOUT', `Startup cancelled during "${phase}".`, { phase, componentId });
  }
  let timedOut = false;
  let cancelled = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let rejectAbort: ((err: Error) => void) | undefined;
  const localController = new AbortController();

  const onAbort = (): void => {
    cancelled = true;
    localController.abort(signal.reason);
    const reason = signal.reason;
    rejectAbort?.(
      reason instanceof StartupError
        ? reason
        : new StartupError('STARTUP_CANCELLED', 'TIMEOUT', `Startup cancelled during "${phase}".`, { phase, componentId }),
    );
  };
  signal.addEventListener('abort', onAbort, { once: true });

  const abortPromise = new Promise<never>((_, reject) => {
    rejectAbort = reject;
    timer = setTimeout(() => {
      timedOut = true;
      localController.abort();
      reject(new StartupError('STARTUP_TIMEOUT', 'TIMEOUT', `Startup exceeded ${timeoutMs}ms during "${phase}".`, { phase, componentId }));
    }, timeoutMs);
  });

  try {
    return await Promise.race([Promise.resolve().then(() => op(localController.signal)), abortPromise]);
  } catch (err) {
    if (err instanceof StartupError) throw err;
    if (cancelled || signal.aborted) {
      throw new StartupError('STARTUP_CANCELLED', 'TIMEOUT', `Startup cancelled during "${phase}".`, { phase, componentId, cause: err });
    }
    if (timedOut) {
      throw new StartupError('STARTUP_TIMEOUT', 'TIMEOUT', `Startup exceeded ${timeoutMs}ms during "${phase}".`, { phase, componentId, cause: err });
    }
    throw err;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    signal.removeEventListener('abort', onAbort);
  }
}

/**
 * Executes a batch of independent tasks with strict bounded concurrency.
 * Deterministic completion order; stops scheduling new work on first mandatory failure.
 */
async function runLayerWithBoundedParallelism<T>(
  items: readonly T[],
  maxConcurrency: number,
  worker: (item: T) => Promise<void>,
): Promise<void> {
  if (items.length === 0) return;
  const limit = Math.max(1, Math.min(maxConcurrency, items.length));
  let nextIndex = 0;
  let firstError: unknown;
  let hasError = false;

  const runSlot = async (): Promise<void> => {
    while (nextIndex < items.length && !hasError) {
      const current = items[nextIndex];
      nextIndex += 1;
      try {
        await worker(current);
      } catch (err) {
        if (!hasError) {
          hasError = true;
          firstError = err;
        }
        return;
      }
    }
  };

  await Promise.all(Array.from({ length: limit }, () => runSlot()));
  if (hasError) throw firstError;
}

/**
 * Creates a single, isolated, deterministic startup coordinator for a runtime instance.
 */
export function createStartupCoordinator(options: StartupCoordinatorOptions): StartupCoordinator {
  const {
    role,
    runtimeId,
    environment,
    correlationId,
    registry,
    lifecycleController,
    lifecycleOwnerToken,
    validateConfig,
    verifySecurityAndSecrets,
    componentPlans,
    infrastructureHooks = [],
    roleStartupHooks = [],
    confirmReadiness,
    signal: externalSignal,
    onEvent,
  } = options;
  assertRoleCapability(role, 'config_read');

  if (!runtimeId || !runtimeId.trim()) {
    throw new StartupError('STARTUP_INVALID_ARGUMENT', 'VALIDATION', 'Startup coordinator requires a non-empty runtimeId.');
  }
  const maxParallelInit = options.maxParallelInit ?? DEFAULT_MAX_PARALLEL_INIT;
  if (!Number.isInteger(maxParallelInit) || maxParallelInit < 1 || maxParallelInit > 32) {
    throw new StartupError('STARTUP_INVALID_ARGUMENT', 'VALIDATION', 'maxParallelInit must be an integer between 1 and 32.');
  }
  const timeoutMs = options.timeoutMs ?? DEFAULT_STARTUP_TIMEOUT_MS;
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0 || timeoutMs > MAX_STARTUP_TIMEOUT_MS) {
    throw new StartupError('STARTUP_INVALID_ARGUMENT', 'VALIDATION', `timeoutMs must be between 1 and ${MAX_STARTUP_TIMEOUT_MS}.`);
  }

  const safeRuntimeId = redactSensitiveValue(runtimeId.trim()).slice(0, 80);
  const safeEnvironment = redactSensitiveValue(environment.trim() || 'development').slice(0, 48);
  const safeCorrelationId = redactSensitiveValue(correlationId.trim() || safeRuntimeId).slice(0, 80);
  const nowMs = options.nowMs ?? (() => Date.now());

  let status: 'idle' | 'starting' | 'succeeded' | 'failed' = 'idle';
  let cachedSummary: StartupSummary | null = null;
  let cachedFailure: StartupFailureSummary | null = null;
  let cleanupDone = false;
  let cachedCleanup: StartupCleanupSummary | null = null;

  const events: StartupPhaseEvent[] = [];
  const instances = new Map<string, unknown>();
  const initializedOrder: Array<{
    readonly id: string;
    readonly instance: unknown;
    readonly dispose?: StartupComponentPlanEntry['dispose'];
  }> = [];

  const emit = (
    phase: StartupPhaseName,
    evStatus: StartupPhaseEvent['status'],
    eventName: string,
    extra: {
      readonly severity?: StartupPhaseEvent['severity'];
      readonly errorClassification?: F1FailureClassification | null;
      readonly errorCode?: string | null;
      readonly componentId?: string;
      readonly metadata?: Readonly<Record<string, unknown>>;
    } = {},
  ): void => {
    const cleanMeta = extra.metadata
      ? (deepFreeze(redactSensitiveValueDeep(extra.metadata, { context: 'diagnostic' }) as Record<string, unknown>))
      : undefined;
    const event: StartupPhaseEvent = Object.freeze({
      timestamp: new Date(nowMs()).toISOString(),
      severity: extra.severity ?? (evStatus === 'failed' ? 'ERROR' : evStatus === 'warning' ? 'WARN' : 'INFO'),
      service: `distrova-runtime-${role}`,
      environment: safeEnvironment,
      eventName,
      correlationId: safeCorrelationId,
      errorClassification: extra.errorClassification ?? null,
      errorCode: extra.errorCode ?? null,
      contractVersion: STARTUP_CONTRACT_VERSION,
      runtimeId: safeRuntimeId,
      role,
      sequence: events.length + 1,
      phase,
      status: evStatus,
      ...(extra.componentId ? { componentId: redactSensitiveValue(extra.componentId).slice(0, 80) } : {}),
      ...(cleanMeta ? { metadata: cleanMeta } : {}),
      containsSecretValue: false,
    });
    events.push(event);
    onEvent?.(event);
  };

  const getInstance = <T = unknown>(componentId: string): T => {
    if (!instances.has(componentId)) {
      throw new StartupError('STARTUP_COMPONENT_FAILED', 'NOT_FOUND', `Component "${componentId}" is not initialized.`, {
        phase: 'COMPONENT_INITIALIZATION',
        componentId,
      });
    }
    return instances.get(componentId) as T;
  };

  const cleanupInitialized = async (cleanupSignal?: AbortSignal): Promise<StartupCleanupSummary> => {
    if (cleanupDone && cachedCleanup) return cachedCleanup;
    const attemptedOrder: string[] = [];
    const failures: CleanupFailure[] = [];
    const sig = cleanupSignal ?? new AbortController().signal;

    // Strict LIFO reverse initialization order.
    for (let i = initializedOrder.length - 1; i >= 0; i -= 1) {
      const entry = initializedOrder[i];
      if (!entry.dispose) continue;
      attemptedOrder.push(entry.id);
      try {
        await entry.dispose(entry.instance, {
          role,
          correlationId: safeCorrelationId,
          environment: safeEnvironment,
          signal: sig,
        });
      } catch (err) {
        failures.push(
          Object.freeze({
            componentId: entry.id,
            errorName: err instanceof Error ? err.name : 'UnknownError',
            message: safeMsg(err),
          }),
        );
      }
    }
    cleanupDone = true;
    cachedCleanup = Object.freeze({
      attemptedOrder: Object.freeze(attemptedOrder),
      failures: Object.freeze(failures),
    });
    return cachedCleanup;
  };

  const setGate = (gate: Parameters<ApplicationLifecycleController['setReadinessGate']>[0]): void => {
    if (lifecycleController && lifecycleOwnerToken) {
      lifecycleController.setReadinessGate(gate, true, lifecycleOwnerToken);
    }
  };

  const runHookSet = async (
    phase: 'INFRASTRUCTURE_PREPARATION' | 'ROLE_STARTUP_HOOKS',
    hooks: readonly StartupHookSpec[],
    signal: AbortSignal,
    optionalFailures: OptionalComponentFailure[],
    ctx: StartupHookContext,
  ): Promise<void> => {
    emit(phase, 'started', `startup.phase.${phase.toLowerCase()}.started`, { metadata: { hookCount: hooks.length } });
    for (const hook of hooks) {
      if (hook.role !== role) {
        throw new StartupError(
          'STARTUP_ROLE_MISMATCH',
          'AUTHORIZATION',
          `Hook "${hook.id}" targets role "${hook.role}" but active runtime role is "${role}".`,
          { phase, componentId: hook.id },
        );
      }
      const criticality = hook.criticality ?? 'mandatory';
      try {
        await runBounded(() => hook.run(ctx), signal, timeoutMs, phase, hook.id);
        emit(phase, 'completed', `startup.hook.completed`, { componentId: hook.id });
      } catch (err) {
        if (criticality === 'optional') {
          const rec: OptionalComponentFailure = Object.freeze({
            componentId: hook.id,
            phase,
            code: safeCode(err, phase === 'INFRASTRUCTURE_PREPARATION' ? 'STARTUP_INFRA_FAILED' : 'STARTUP_HOOK_FAILED'),
            classification: classifyError(err),
            message: safeMsg(err),
            containsSecretValue: false,
          });
          optionalFailures.push(rec);
          emit(phase, 'warning', 'startup.hook.optional_failed', {
            componentId: hook.id,
            severity: 'WARN',
            errorClassification: rec.classification,
            errorCode: rec.code,
          });
        } else {
          const code: StartupErrorCode =
            err instanceof StartupError
              ? err.code
              : phase === 'INFRASTRUCTURE_PREPARATION'
                ? 'STARTUP_INFRA_FAILED'
                : 'STARTUP_HOOK_FAILED';
          throw new StartupError(code, classifyError(err), safeMsg(err), { phase, componentId: hook.id, cause: err });
        }
      }
    }
    emit(phase, 'completed', `startup.phase.${phase.toLowerCase()}.completed`);
  };

  return Object.freeze({
    contractVersion: STARTUP_CONTRACT_VERSION,
    runtimeId: safeRuntimeId,
    role,
    getStatus: () => status,
    getSummary: () => cachedSummary,
    getFailure: () => cachedFailure,
    getEvents: () => Object.freeze([...events]),
    cleanupInitialized,

    async execute(): Promise<StartupSummary> {
      if (status === 'starting') {
        throw new StartupError('STARTUP_ALREADY_RUNNING', 'CONFLICT', `Startup already executing for runtime "${safeRuntimeId}".`);
      }
      if (status === 'succeeded' && cachedSummary) {
        return Object.freeze({ ...cachedSummary, idempotentReplay: true });
      }
      if (status === 'failed' && cachedFailure) {
        throw new StartupError(
          'STARTUP_PREVIOUSLY_FAILED',
          'CONFLICT',
          `Runtime "${safeRuntimeId}" previously failed during startup phase "${cachedFailure.phase}".`,
          { phase: cachedFailure.phase, componentId: cachedFailure.failedComponentId, failure: cachedFailure },
        );
      }

      status = 'starting';
      const startedAt = nowMs();
      const completedPhases: StartupPhaseName[] = [];
      const optionalFailures: OptionalComponentFailure[] = [];
      const initOrder: string[] = [];
      let activePhase: StartupPhaseName = 'CONFIG_VALIDATION';
      let activeComponentId: string | undefined;
      let activeGraph: RuntimeDependencyGraph | null = null;
      let parallelizedLayers = 0;

      const controller = new AbortController();
      const onExternalAbort = (): void => {
        controller.abort(externalSignal?.reason);
      };
      if (externalSignal) {
        if (externalSignal.aborted) controller.abort(externalSignal.reason);
        else externalSignal.addEventListener('abort', onExternalAbort, { once: true });
      }
      const timer = setTimeout(() => {
        controller.abort(new StartupError('STARTUP_TIMEOUT', 'TIMEOUT', `Startup exceeded ${timeoutMs}ms deadline for "${safeRuntimeId}".`, { phase: activePhase }));
      }, timeoutMs);

      try {
        if (lifecycleController && lifecycleOwnerToken && lifecycleController.getState() === 'CREATED') {
          await lifecycleController.transition('INITIALIZING', {
            ownerToken: lifecycleOwnerToken,
            reasonCode: 'startup_coordinator_started',
            timeoutMs,
            signal: controller.signal,
          });
        }

        // Phase 1: CONFIG_VALIDATION
        activePhase = 'CONFIG_VALIDATION';
        emit(activePhase, 'started', 'startup.phase.config_validation.started');
        await runBounded(validateConfig, controller.signal, timeoutMs, activePhase);
        setGate('configValidated');
        completedPhases.push(activePhase);
        emit(activePhase, 'completed', 'startup.phase.config_validation.completed');

        // Phase 2: SECURITY_AND_SECRETS
        activePhase = 'SECURITY_AND_SECRETS';
        emit(activePhase, 'started', 'startup.phase.security_and_secrets.started');
        await runBounded(verifySecurityAndSecrets, controller.signal, timeoutMs, activePhase);
        setGate('securityVerified');
        setGate('secretsReady');
        completedPhases.push(activePhase);
        emit(activePhase, 'completed', 'startup.phase.security_and_secrets.completed');

        // Phase 3: DEPENDENCY_GRAPH_VALIDATION (reuse F2.04 buildGraphForRole)
        activePhase = 'DEPENDENCY_GRAPH_VALIDATION';
        emit(activePhase, 'started', 'startup.phase.dependency_graph_validation.started');
        activeGraph = registry.buildGraphForRole(role);
        setGate('dependencyGraphValidated');
        setGate('diContainerLocked');
        completedPhases.push(activePhase);
        emit(activePhase, 'completed', 'startup.phase.dependency_graph_validation.completed', {
          metadata: { nodeCount: activeGraph.nodes.length, layerCount: activeGraph.executionLayers.length },
        });

        // Phase 4: COMPONENT_INITIALIZATION (controlled parallelism per F2.04 execution layer)
        activePhase = 'COMPONENT_INITIALIZATION';
        emit(activePhase, 'started', 'startup.phase.component_initialization.started', {
          metadata: { layerCount: activeGraph.executionLayers.length, maxParallelInit },
        });
        if (options.initializeComponents) {
          const delegated = await runBounded(
            (sig) => options.initializeComponents!(activeGraph!, sig),
            controller.signal,
            timeoutMs,
            activePhase,
          );
          for (const id of delegated.initOrder) {
            initOrder.push(id);
          }
        } else {
          const planById = new Map<string, StartupComponentPlanEntry>();
          for (const p of componentPlans ?? []) {
            planById.set(p.id, p);
          }
          const regById = new Map(registry.list().map((r) => [r.id, r]));

          for (const layer of activeGraph.executionLayers) {
            if (layer.length > 1 && maxParallelInit > 1) parallelizedLayers += 1;
            const layerResults: Array<{ readonly id: string; readonly instance: unknown; readonly dispose?: StartupComponentPlanEntry['dispose'] }> = [];
            try {
              await runLayerWithBoundedParallelism(layer, maxParallelInit, async (id) => {
                const plan = planById.get(id);
                const reg = regById.get(id);
                if (!plan && !reg) {
                  throw new StartupError('STARTUP_GRAPH_FAILED', 'NOT_FOUND', `Missing component plan/registration for "${id}".`, { phase: activePhase, componentId: id });
                }
                const criticality: ComponentStartupCriticality = plan?.criticality ?? 'mandatory';
                const initFn = plan
                  ? plan.init
                  : (ctx: Parameters<StartupComponentPlanEntry['init']>[0]) => reg!.init({ ...ctx, getInstance });
                const disposeFn = plan?.dispose ?? (reg?.dispose ? (inst: unknown, ctx: Parameters<NonNullable<StartupComponentPlanEntry['dispose']>>[1]) => reg.dispose!(inst, { ...ctx, getInstance }) : undefined);

                try {
                  const instance = await runBounded(
                    (sig) => initFn({ role, correlationId: safeCorrelationId, environment: safeEnvironment, signal: sig, getInstance }),
                    controller.signal,
                    timeoutMs,
                    activePhase,
                    id,
                  );
                  layerResults.push({ id, instance, dispose: disposeFn });
                  emit(activePhase, 'completed', 'startup.component.initialized', { componentId: id, metadata: { criticality } });
                } catch (err) {
                  if (criticality === 'optional') {
                    const rec: OptionalComponentFailure = Object.freeze({
                      componentId: id,
                      phase: activePhase,
                      code: safeCode(err, 'STARTUP_COMPONENT_FAILED'),
                      classification: classifyError(err),
                      message: safeMsg(err),
                      containsSecretValue: false,
                    });
                    optionalFailures.push(rec);
                    emit(activePhase, 'warning', 'startup.component.optional_failed', {
                      componentId: id,
                      severity: 'WARN',
                      errorClassification: rec.classification,
                      errorCode: rec.code,
                    });
                  } else {
                    activeComponentId = id;
                    const code: StartupErrorCode = err instanceof StartupError ? err.code : 'STARTUP_COMPONENT_FAILED';
                    throw new StartupError(code, classifyError(err), safeMsg(err), { phase: activePhase, componentId: id, cause: err });
                  }
                }
              });
            } finally {
              // Commit completed layer results in deterministic F2.04 order so even partial waves clean up LIFO.
              const orderedIds = new Map(layerResults.map((r) => [r.id, r]));
              for (const id of layer) {
                const committed = orderedIds.get(id);
                if (!committed) continue;
                instances.set(committed.id, committed.instance);
                initializedOrder.push(committed);
                initOrder.push(committed.id);
              }
            }
          }
        }
        setGate('dependenciesInitialized');
        completedPhases.push(activePhase);
        emit(activePhase, 'completed', 'startup.phase.component_initialization.completed', {
          metadata: { initializedCount: initOrder.length, optionalFailureCount: optionalFailures.length },
        });

        const hookCtx: StartupHookContext = Object.freeze({
          role,
          runtimeId: safeRuntimeId,
          environment: safeEnvironment,
          correlationId: safeCorrelationId,
          signal: controller.signal,
          getInstance,
        });

        // Phase 5: INFRASTRUCTURE_PREPARATION
        activePhase = 'INFRASTRUCTURE_PREPARATION';
        await runHookSet(activePhase, infrastructureHooks, controller.signal, optionalFailures, hookCtx);
        completedPhases.push(activePhase);

        if (lifecycleController && lifecycleOwnerToken && lifecycleController.getState() === 'INITIALIZING') {
          await lifecycleController.transition('INITIALIZED', {
            ownerToken: lifecycleOwnerToken,
            reasonCode: 'startup_components_initialized',
            timeoutMs,
            signal: controller.signal,
          });
          await lifecycleController.transition('STARTING', {
            ownerToken: lifecycleOwnerToken,
            reasonCode: 'startup_role_hooks_started',
            timeoutMs,
            signal: controller.signal,
          });
        }

        // Phase 6: ROLE_STARTUP_HOOKS
        activePhase = 'ROLE_STARTUP_HOOKS';
        await runHookSet(activePhase, roleStartupHooks, controller.signal, optionalFailures, hookCtx);
        completedPhases.push(activePhase);

        // Phase 7: READINESS_CONFIRMATION
        activePhase = 'READINESS_CONFIRMATION';
        emit(activePhase, 'started', 'startup.phase.readiness_confirmation.started');
        if (confirmReadiness) {
          await runBounded(confirmReadiness, controller.signal, timeoutMs, activePhase);
        }
        setGate('startupCompleted');
        if (lifecycleController && lifecycleOwnerToken && lifecycleController.getState() === 'STARTING') {
          await lifecycleController.transition('RUNNING', {
            ownerToken: lifecycleOwnerToken,
            reasonCode: optionalFailures.length > 0 ? 'startup_running_with_optional_degradation' : 'startup_running',
            timeoutMs,
            signal: controller.signal,
          });
        }
        completedPhases.push(activePhase);
        emit(activePhase, 'completed', 'startup.phase.readiness_confirmation.completed', {
          metadata: { optionalFailureCount: optionalFailures.length },
        });

        status = 'succeeded';
        cachedSummary = Object.freeze({
          contractVersion: STARTUP_CONTRACT_VERSION,
          runtimeId: safeRuntimeId,
          role,
          environment: safeEnvironment,
          correlationId: safeCorrelationId,
          completedPhases: Object.freeze(completedPhases),
          initOrder: Object.freeze(initOrder),
          executionLayers: activeGraph.executionLayers,
          parallelizedLayers,
          maxParallelInit,
          optionalFailures: Object.freeze(optionalFailures),
          hasOptionalDegradation: optionalFailures.length > 0,
          idempotentReplay: false,
          totalDurationMs: Math.max(0, nowMs() - startedAt),
          eventCount: events.length,
          containsSecretValue: false,
        });
        return cachedSummary;
      } catch (err) {
        const cleanup = await cleanupInitialized();
        const failedComp =
          err instanceof StartupError && err.componentId ? err.componentId : activeComponentId;
        const code: StartupErrorCode =
          err instanceof StartupError
            ? err.code
            : activePhase === 'CONFIG_VALIDATION'
              ? 'STARTUP_CONFIG_FAILED'
              : activePhase === 'SECURITY_AND_SECRETS'
                ? 'STARTUP_SECURITY_OR_SECRET_FAILED'
                : activePhase === 'DEPENDENCY_GRAPH_VALIDATION'
                  ? 'STARTUP_GRAPH_FAILED'
                  : activePhase === 'COMPONENT_INITIALIZATION'
                    ? 'STARTUP_COMPONENT_FAILED'
                    : activePhase === 'INFRASTRUCTURE_PREPARATION'
                      ? 'STARTUP_INFRA_FAILED'
                      : activePhase === 'ROLE_STARTUP_HOOKS'
                        ? 'STARTUP_HOOK_FAILED'
                        : 'STARTUP_READINESS_FAILED';
        const classification = classifyError(err);
        const failureSummary: StartupFailureSummary = Object.freeze({
          contractVersion: STARTUP_CONTRACT_VERSION,
          phase: activePhase,
          code,
          classification,
          ...(failedComp ? { failedComponentId: failedComp } : {}),
          dependencyPath: failedComp && activeGraph ? getDependencyPath(activeGraph, failedComp) : Object.freeze([]),
          blockedDependents: failedComp && activeGraph ? getTransitiveDependents(activeGraph, failedComp) : Object.freeze([]),
          message: safeMsg(err),
          cleanup,
          containsSecretValue: false,
        });
        cachedFailure = failureSummary;
        status = 'failed';
        emit(activePhase, 'failed', 'startup.failed', {
          severity: 'ERROR',
          errorClassification: classification,
          errorCode: code,
          componentId: failedComp,
          metadata: { cleanupAttemptedCount: cleanup.attemptedOrder.length, cleanupFailureCount: cleanup.failures.length },
        });
        if (lifecycleController && lifecycleOwnerToken && !lifecycleController.isTerminal()) {
          lifecycleController.fail(
            {
              code,
              classification,
              phase: activePhase === 'ROLE_STARTUP_HOOKS' || activePhase === 'READINESS_CONFIRMATION' ? 'startup' : 'initialization',
              componentId: failedComp,
              message: failureSummary.message,
              idempotentIfFailed: true,
            },
            lifecycleOwnerToken,
          );
        }
        if (err instanceof StartupError) {
          throw new StartupError(err.code, err.classification, err.message, {
            phase: activePhase,
            componentId: failedComp,
            failure: failureSummary,
            cause: err,
          });
        }
        throw new StartupError(code, classification, failureSummary.message, {
          phase: activePhase,
          componentId: failedComp,
          failure: failureSummary,
          cause: err,
        });
      } finally {
        clearTimeout(timer);
        if (externalSignal) externalSignal.removeEventListener('abort', onExternalAbort);
      }
    },
  });
}
