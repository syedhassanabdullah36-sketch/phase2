/**
 * DISTROVA F2.02 — Per-Instance Component Registry & Deterministic Bootstrap Coordinator.
 *
 * Guarantees:
 *   - No global mutable registry or uncontrolled service locator.
 *   - No import-time runtime side effects.
 *   - Explicit dependency-aware topological ordering (Kahn's algorithm).
 *   - Deterministic rejection of missing, duplicate, self-ref, circular, and
 *     invalid role/owner registrations.
 *   - Single-flight guard preventing duplicate or concurrent bootstrap execution.
 *   - Bounded execution timeout and AbortSignal cancellation propagation.
 *   - Strict LIFO reverse-order cleanup on partial initialization failure.
 *   - Never marks a partially initialized runtime READY.
 */

import crypto from 'node:crypto';
import {
  buildRuntimeDependencyGraph,
  DependencyGraphError,
  getDependencyPath,
  getTransitiveDependents,
  type RuntimeDependencyGraph,
} from './dependencyGraph.ts';
import {
  RuntimeBootstrapError,
  SUPPORTED_PROCESS_ROLES,
  type BootstrapCleanupReport,
  type BootstrapContext,
  type BootstrapFailureDiagnostics,
  type BootstrapLogEvent,
  type BootstrapLogger,
  type BootstrapPhase,
  type BootstrapResult,
  type CleanupFailure,
  type ComponentRegistration,
  type ProcessRole,
} from './types.ts';

const VALID_ROLES = new Set<string>(SUPPORTED_PROCESS_ROLES);

function isValidRole(role: string): role is ProcessRole {
  return VALID_ROLES.has(role);
}

function redactErrorMessage(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  // Defensive redaction matching F1.24/F1.28: strip bearer tokens, key=value secrets, and URL credentials
  return raw
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [REDACTED]')
    .replace(/((?:password|secret|token|api[_-]?key|dsn)\s*[=:]\s*)[^\s,;]+/gi, '$1[REDACTED]')
    .replace(/(:\/\/)[^:@/\s]+:[^@/\s]+@/g, '$1[REDACTED]:[REDACTED]@')
    .slice(0, 300);
}

function defaultBootstrapLogger(event: BootstrapLogEvent): void {
  const line = `${JSON.stringify(event)}\n`;
  if (event.severity === 'ERROR' || event.severity === 'FATAL') {
    process.stderr.write(line);
  } else {
    process.stdout.write(line);
  }
}

export interface ComponentRegistry {
  readonly register: <T>(registration: ComponentRegistration<T>) => ComponentRegistry;
  readonly list: () => readonly ComponentRegistration[];
  readonly buildGraphForRole: (role: ProcessRole) => RuntimeDependencyGraph;
  readonly resolveOrderForRole: (role: ProcessRole) => readonly ComponentRegistration[];
}

/**
 * Creates an isolated, per-process component registry. Never uses global state.
 */
export function createComponentRegistry(): ComponentRegistry {
  const entries = new Map<string, ComponentRegistration>();

  const api: ComponentRegistry = {
    register<T>(registration: ComponentRegistration<T>): ComponentRegistry {
      if (!registration || typeof registration.id !== 'string' || !registration.id.trim()) {
        throw new RuntimeBootstrapError(
          'BOOTSTRAP_INVALID_REGISTRATION',
          'VALIDATION',
          'Component registration requires a non-empty string id.',
        );
      }
      if (entries.has(registration.id)) {
        throw new RuntimeBootstrapError(
          'BOOTSTRAP_DUPLICATE_COMPONENT',
          'CONFLICT',
          `Duplicate component registration rejected: "${registration.id}".`,
          { componentId: registration.id },
        );
      }
      if (typeof registration.ownerId !== 'string' || !registration.ownerId.trim()) {
        throw new RuntimeBootstrapError(
          'BOOTSTRAP_INVALID_REGISTRATION',
          'VALIDATION',
          `Component "${registration.id}" must declare a non-empty F1.04 ownerId.`,
          { componentId: registration.id },
        );
      }
      if (!Array.isArray(registration.allowedRoles) || registration.allowedRoles.length === 0) {
        throw new RuntimeBootstrapError(
          'BOOTSTRAP_INVALID_REGISTRATION',
          'VALIDATION',
          `Component "${registration.id}" must declare at least one allowed role.`,
          { componentId: registration.id },
        );
      }
      for (const r of registration.allowedRoles) {
        if (!isValidRole(r)) {
          throw new RuntimeBootstrapError(
            'BOOTSTRAP_INVALID_ROLE',
            'VALIDATION',
            `Component "${registration.id}" declares unsupported role "${String(r)}".`,
            { componentId: registration.id },
          );
        }
      }
      if (typeof registration.init !== 'function') {
        throw new RuntimeBootstrapError(
          'BOOTSTRAP_INVALID_REGISTRATION',
          'VALIDATION',
          `Component "${registration.id}" must provide an init function.`,
          { componentId: registration.id },
        );
      }
      if (!Array.isArray(registration.dependencies)) {
        throw new RuntimeBootstrapError(
          'BOOTSTRAP_INVALID_REGISTRATION',
          'VALIDATION',
          `Component "${registration.id}" must declare a dependencies array.`,
          { componentId: registration.id },
        );
      }
      for (const dep of registration.dependencies) {
        if (dep === registration.id) {
          throw new RuntimeBootstrapError(
            'BOOTSTRAP_CIRCULAR_DEPENDENCY',
            'VALIDATION',
            `Component "${registration.id}" cannot depend on itself.`,
            { componentId: registration.id },
          );
        }
      }

      const stored: ComponentRegistration = {
        id: registration.id,
        ownerId: registration.ownerId,
        allowedRoles: [...registration.allowedRoles],
        dependencies: [...registration.dependencies],
        init: (ctx) => registration.init(ctx),
        ...(registration.start
          ? { start: (instance: unknown, ctx: BootstrapContext) => registration.start!(instance as T, ctx) }
          : {}),
        ...(registration.dispose
          ? { dispose: (instance: unknown, ctx: BootstrapContext) => registration.dispose!(instance as T, ctx) }
          : {}),
      };
      entries.set(registration.id, stored);
      return api;
    },

    list(): readonly ComponentRegistration[] {
      return [...entries.values()];
    },

    buildGraphForRole(role: ProcessRole): RuntimeDependencyGraph {
      try {
        return buildRuntimeDependencyGraph({
          role,
          components: [...entries.values()],
        });
      } catch (err) {
        if (err instanceof DependencyGraphError) {
          const codeMap: Readonly<Record<DependencyGraphError['code'], RuntimeBootstrapError['code']>> = {
            GRAPH_INVALID_ROLE: 'BOOTSTRAP_INVALID_ROLE',
            GRAPH_INVALID_NODE: 'BOOTSTRAP_INVALID_REGISTRATION',
            GRAPH_DUPLICATE_COMPONENT: 'BOOTSTRAP_DUPLICATE_COMPONENT',
            GRAPH_OWNERSHIP_CONFLICT: 'BOOTSTRAP_INVALID_REGISTRATION',
            GRAPH_MISSING_DEPENDENCY: 'BOOTSTRAP_MISSING_DEPENDENCY',
            GRAPH_CIRCULAR_DEPENDENCY: 'BOOTSTRAP_CIRCULAR_DEPENDENCY',
            GRAPH_INVALID_EDGE: 'BOOTSTRAP_MISSING_DEPENDENCY',
            GRAPH_LIFETIME_MISMATCH: 'BOOTSTRAP_INVALID_REGISTRATION',
          };
          throw new RuntimeBootstrapError(
            codeMap[err.code],
            err.classification,
            err.message,
            {
              componentId: err.componentId,
              cause: err,
              ...(err.componentId && err.dependencyPath
                ? {
                    diagnostics: {
                      failedComponentId: err.componentId,
                      failedPhase: 'VALIDATING',
                      dependencyPath: err.dependencyPath,
                      blockedDependents: [],
                      cleanupAttemptedOrder: [],
                      cleanupFailureCount: 0,
                    },
                  }
                : {}),
            },
          );
        }
        throw err;
      }
    },

    resolveOrderForRole(role: ProcessRole): readonly ComponentRegistration[] {
      const graph = api.buildGraphForRole(role);
      return graph.executionOrder.map((id) => entries.get(id)!);
    },
  };

  return api;
}

export interface BootstrapCoordinatorOptions {
  readonly role: ProcessRole;
  readonly registry: ComponentRegistry;
  readonly environment?: string;
  readonly correlationId?: string;
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
  readonly logger?: BootstrapLogger;
}

export interface BootstrapCoordinator {
  readonly getPhase: () => BootstrapPhase;
  readonly bootstrap: () => Promise<BootstrapResult>;
}

function createAbortRaceError(signal: AbortSignal, phase: BootstrapPhase): RuntimeBootstrapError {
  const reason = signal.reason;
  if (reason instanceof RuntimeBootstrapError) {
    return reason;
  }
  return new RuntimeBootstrapError(
    'BOOTSTRAP_CANCELLED',
    'TIMEOUT',
    `Bootstrap cancelled during phase "${phase}".`,
  );
}

async function runWithAbort<T>(fn: () => T | Promise<T>, signal: AbortSignal, phase: BootstrapPhase): Promise<T> {
  if (signal.aborted) {
    throw createAbortRaceError(signal, phase);
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => {
      reject(createAbortRaceError(signal, phase));
    };
    signal.addEventListener('abort', onAbort, { once: true });
    Promise.resolve()
      .then(fn)
      .then(
        (value) => {
          signal.removeEventListener('abort', onAbort);
          resolve(value);
        },
        (err: unknown) => {
          signal.removeEventListener('abort', onAbort);
          reject(err);
        },
      );
  });
}

/**
 * Creates a deterministic, single-flight bootstrap coordinator for a single
 * runtime instance. Does not execute any startup work until bootstrap() is called.
 */
export function createBootstrapCoordinator(options: BootstrapCoordinatorOptions): BootstrapCoordinator {
  const {
    role,
    registry,
    environment = 'development',
    correlationId = crypto.randomUUID(),
    timeoutMs = 10_000,
    signal: externalSignal,
    logger = defaultBootstrapLogger,
  } = options;

  let phase: BootstrapPhase = 'CREATED';
  let running = false;
  let completed = false;
  let shutdownDone = false;
  let cachedCleanupReport: BootstrapCleanupReport | null = null;

  const completedPhases: BootstrapPhase[] = ['CREATED'];
  const instances = new Map<string, unknown>();
  const initializedEntries: Array<{ reg: ComponentRegistration; instance: unknown }> = [];

  const emit = (
    severity: BootstrapLogEvent['severity'],
    eventName: string,
    extra: Partial<
      Pick<
        BootstrapLogEvent,
        'errorClassification' | 'errorCode' | 'componentId' | 'dependencyPath' | 'blockedDependents'
      >
    > = {},
  ): void => {
    logger({
      timestamp: new Date().toISOString(),
      severity,
      service: `distrova-runtime-${role}`,
      environment,
      eventName,
      correlationId,
      errorClassification: extra.errorClassification ?? null,
      errorCode: extra.errorCode ?? null,
      role,
      phase,
      ...(extra.componentId ? { componentId: extra.componentId } : {}),
      ...(extra.dependencyPath ? { dependencyPath: extra.dependencyPath } : {}),
      ...(extra.blockedDependents ? { blockedDependents: extra.blockedDependents } : {}),
    });
  };

  const transition = (next: BootstrapPhase): void => {
    phase = next;
    if (next !== 'FAILED' && next !== 'STOPPED') {
      completedPhases.push(next);
    }
    emit('INFO', `bootstrap.phase.${next.toLowerCase()}`);
  };

  const makeDisposeContext = (signal: AbortSignal): BootstrapContext => ({
    role,
    correlationId,
    environment,
    signal,
    getInstance<T = unknown>(componentId: string): T {
      if (!instances.has(componentId)) {
        throw new RuntimeBootstrapError(
          'BOOTSTRAP_MISSING_DEPENDENCY',
          'INTERNAL',
          `Instance "${componentId}" is not initialized.`,
          { componentId },
        );
      }
      return instances.get(componentId) as T;
    },
  });

  const disposeReverse = async (signal: AbortSignal): Promise<BootstrapCleanupReport> => {
    if (shutdownDone && cachedCleanupReport) {
      return cachedCleanupReport;
    }
    const attemptedOrder: string[] = [];
    const failures: CleanupFailure[] = [];
    const disposeCtx = makeDisposeContext(signal);

    // Strict LIFO reverse initialization order
    for (let i = initializedEntries.length - 1; i >= 0; i -= 1) {
      const { reg, instance } = initializedEntries[i];
      if (!reg.dispose) continue;
      attemptedOrder.push(reg.id);
      try {
        await reg.dispose(instance, disposeCtx);
        emit('INFO', 'bootstrap.component.disposed', { componentId: reg.id });
      } catch (err) {
        const message = redactErrorMessage(err);
        failures.push({
          componentId: reg.id,
          errorName: err instanceof Error ? err.name : 'UnknownError',
          message,
        });
        emit('WARN', 'bootstrap.component.dispose_failed', {
          componentId: reg.id,
          errorClassification: 'INTERNAL',
          errorCode: 'BOOTSTRAP_INIT_FAILED',
        });
      }
    }

    shutdownDone = true;
    cachedCleanupReport = { attemptedOrder, failures };
    return cachedCleanupReport;
  };

  return {
    getPhase: () => phase,

    async bootstrap(): Promise<BootstrapResult> {
      if (running) {
        throw new RuntimeBootstrapError(
          'BOOTSTRAP_ALREADY_RUNNING',
          'CONFLICT',
          `Bootstrap is already running for role "${role}".`,
        );
      }
      if (completed) {
        throw new RuntimeBootstrapError(
          'BOOTSTRAP_ALREADY_COMPLETED',
          'CONFLICT',
          `Bootstrap has already completed for role "${role}" (phase="${phase}").`,
        );
      }

      running = true;
      const controller = new AbortController();
      let timeoutHandle: ReturnType<typeof setTimeout> | undefined;

      const onExternalAbort = (): void => {
        controller.abort(externalSignal?.reason);
      };
      if (externalSignal) {
        if (externalSignal.aborted) {
          controller.abort(externalSignal.reason);
        } else {
          externalSignal.addEventListener('abort', onExternalAbort, { once: true });
        }
      }

      if (timeoutMs > 0 && Number.isFinite(timeoutMs)) {
        timeoutHandle = setTimeout(() => {
          controller.abort(
            new RuntimeBootstrapError(
              'BOOTSTRAP_TIMEOUT',
              'TIMEOUT',
              `Bootstrap exceeded bounded deadline of ${timeoutMs}ms for role "${role}".`,
            ),
          );
        }, timeoutMs);
      }

      const initOrder: string[] = [];
      const startOrder: string[] = [];
      let activeGraph: RuntimeDependencyGraph | null = null;
      let activeComponentId: string | undefined;

      try {
        // Phase 1: VALIDATING (single authoritative F2.04 dependency graph)
        transition('VALIDATING');
        activeGraph = registry.buildGraphForRole(role);
        const byId = new Map(registry.list().map((r) => [r.id, r]));
        const ordered = activeGraph.executionOrder.map((id) => byId.get(id)!);
        if (controller.signal.aborted) {
          throw createAbortRaceError(controller.signal, 'VALIDATING');
        }

        // Phase 2: INITIALIZING
        transition('INITIALIZING');
        const ctx = makeDisposeContext(controller.signal);
        for (const reg of ordered) {
          activeComponentId = reg.id;
          const instance = await runWithAbort(
            () => reg.init(ctx),
            controller.signal,
            'INITIALIZING',
          );
          instances.set(reg.id, instance);
          initializedEntries.push({ reg, instance });
          initOrder.push(reg.id);
          emit('INFO', 'bootstrap.component.initialized', { componentId: reg.id });
        }

        // Phase 3: STARTING
        transition('STARTING');
        for (const { reg, instance } of initializedEntries) {
          if (!reg.start) continue;
          activeComponentId = reg.id;
          await runWithAbort(
            () => reg.start!(instance, ctx),
            controller.signal,
            'STARTING',
          );
          startOrder.push(reg.id);
          emit('INFO', 'bootstrap.component.started', { componentId: reg.id });
        }
        activeComponentId = undefined;

        // Phase 4: READY (reached ONLY if every component initialized and started cleanly)
        transition('READY');
        completed = true;

        return {
          role,
          phase: 'READY',
          correlationId,
          initOrder,
          startOrder,
          executionLayers: activeGraph.executionLayers,
          completedPhases: [...completedPhases],
          getInstance<T = unknown>(componentId: string): T {
            if (!instances.has(componentId)) {
              throw new RuntimeBootstrapError(
                'BOOTSTRAP_MISSING_DEPENDENCY',
                'NOT_FOUND',
                `Component instance "${componentId}" is not registered for role "${role}".`,
                { componentId },
              );
            }
            return instances.get(componentId) as T;
          },
          async shutdown(): Promise<BootstrapCleanupReport> {
            const report = await disposeReverse(new AbortController().signal);
            phase = 'STOPPED';
            emit('INFO', 'bootstrap.phase.stopped');
            return report;
          },
        };
      } catch (err) {
        const failedPhase = phase;
        const failedCompId =
          err instanceof RuntimeBootstrapError && err.componentId
            ? err.componentId
            : activeComponentId;
        const cleanup = await disposeReverse(new AbortController().signal);
        phase = 'FAILED';
        completed = true;

        const diagnostics: BootstrapFailureDiagnostics | undefined =
          err instanceof RuntimeBootstrapError && err.diagnostics
            ? {
                ...err.diagnostics,
                cleanupAttemptedOrder: cleanup.attemptedOrder,
                cleanupFailureCount: cleanup.failures.length,
              }
            : failedCompId && activeGraph
              ? {
                  failedComponentId: failedCompId,
                  failedPhase,
                  dependencyPath: getDependencyPath(activeGraph, failedCompId),
                  blockedDependents: getTransitiveDependents(activeGraph, failedCompId),
                  cleanupAttemptedOrder: cleanup.attemptedOrder,
                  cleanupFailureCount: cleanup.failures.length,
                }
              : undefined;

        if (err instanceof RuntimeBootstrapError) {
          emit('ERROR', 'bootstrap.failed', {
            errorClassification: err.classification,
            errorCode: err.code,
            componentId: failedCompId,
            ...(diagnostics
              ? {
                  dependencyPath: diagnostics.dependencyPath,
                  blockedDependents: diagnostics.blockedDependents,
                }
              : {}),
          });
          throw new RuntimeBootstrapError(err.code, err.classification, err.message, {
            componentId: failedCompId,
            cleanup,
            diagnostics,
            cause: err,
          });
        }

        const code = failedPhase === 'STARTING' ? 'BOOTSTRAP_START_FAILED' : 'BOOTSTRAP_INIT_FAILED';
        emit('ERROR', 'bootstrap.failed', {
          errorClassification: 'INTERNAL',
          errorCode: code,
          componentId: failedCompId,
          ...(diagnostics
            ? {
                dependencyPath: diagnostics.dependencyPath,
                blockedDependents: diagnostics.blockedDependents,
              }
            : {}),
        });
        throw new RuntimeBootstrapError(
          code,
          'INTERNAL',
          `Bootstrap failed during "${failedPhase}": ${redactErrorMessage(err)}`,
          { componentId: failedCompId, cleanup, diagnostics, cause: err },
        );
      } finally {
        running = false;
        if (timeoutHandle !== undefined) {
          clearTimeout(timeoutHandle);
        }
        if (externalSignal) {
          externalSignal.removeEventListener('abort', onExternalAbort);
        }
      }
    },
  };
}
