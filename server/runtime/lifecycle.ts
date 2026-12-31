/**
 * DISTROVA F2.14 — Application Lifecycle State Machine.
 *
 * Authoritative, deterministic, per-runtime-instance lifecycle state machine:
 *   - 9 canonical states: CREATED, INITIALIZING, INITIALIZED, STARTING, RUNNING,
 *     DEGRADED, STOPPING, STOPPED, FAILED.
 *   - Explicit transition matrix, preconditions, guards, and postconditions.
 *   - Atomic, single-flight transition lock preventing concurrent conflicts.
 *   - Strict ownership enforcement via opaque reference-identity owner token
 *     (zero module-level mutable state; read-only view exposed to observers).
 *   - Mandatory readiness gates blocking RUNNING until F2.02–F2.13 checks pass.
 *   - Controlled failure transitions preserving redacted structured diagnostics.
 *   - Deterministic repeated start() / stop() behavior.
 *   - Bounded timeout & AbortSignal cancellation for lifecycle transitions.
 *   - F1.28-compatible structured lifecycle events and immutable history.
 *
 * Stop boundaries (explicit non-claims):
 *   - Does NOT implement detailed startup orchestration (F2.15).
 *   - Does NOT implement OS signal handling or graceful shutdown orchestration (F2.16).
 *   - Does NOT implement complete resource cleanup management (F2.17).
 *   - Zero direct process.env reads, zero global mutable state, zero Math.random().
 */

import type { F1FailureClassification, ProcessRole } from './types.ts';
import { deepFreeze } from '../config/architecture.ts';
import { redactSensitiveValue } from '../config/schema.ts';
import { assertRoleCapability, RUNTIME_SECURITY_CONTRACT_VERSION } from './security.ts';
import { redactSensitiveValueDeep } from './secretProtection.ts';

export const APPLICATION_LIFECYCLE_CONTRACT_VERSION = 'f2.14.v1' as const;

export const DEFAULT_LIFECYCLE_TRANSITION_TIMEOUT_MS = 10_000 as const;
export const MAX_LIFECYCLE_TRANSITION_TIMEOUT_MS = 60_000 as const;

export type ApplicationLifecycleState =
  | 'CREATED'
  | 'INITIALIZING'
  | 'INITIALIZED'
  | 'STARTING'
  | 'RUNNING'
  | 'DEGRADED'
  | 'STOPPING'
  | 'STOPPED'
  | 'FAILED';

export type ApplicationLifecycleErrorCode =
  | 'LIFECYCLE_INVALID_TRANSITION'
  | 'LIFECYCLE_CONCURRENT_TRANSITION'
  | 'LIFECYCLE_PRECONDITION_FAILED'
  | 'LIFECYCLE_GUARD_REJECTED'
  | 'LIFECYCLE_POSTCONDITION_FAILED'
  | 'LIFECYCLE_UNAUTHORIZED_MUTATION'
  | 'LIFECYCLE_TIMEOUT'
  | 'LIFECYCLE_CANCELLED'
  | 'LIFECYCLE_INIT_FAILED'
  | 'LIFECYCLE_START_FAILED'
  | 'LIFECYCLE_STOP_FAILED'
  | 'LIFECYCLE_RUNTIME_FAILED'
  | 'LIFECYCLE_INVALID_ARGUMENT';

export type LifecycleReadinessGate =
  | 'configValidated'
  | 'dependencyGraphValidated'
  | 'diContainerLocked'
  | 'securityVerified'
  | 'secretsReady'
  | 'dependenciesInitialized'
  | 'startupCompleted';

export interface LifecycleReadinessState {
  readonly configValidated: boolean;
  readonly dependencyGraphValidated: boolean;
  readonly diContainerLocked: boolean;
  readonly securityVerified: boolean;
  readonly secretsReady: boolean;
  readonly dependenciesInitialized: boolean;
  readonly startupCompleted: boolean;
}

export interface LifecycleOwnershipToken {
  readonly ownerId: string;
  readonly runtimeId: string;
  readonly issuedBy: typeof APPLICATION_LIFECYCLE_CONTRACT_VERSION;
}

export interface LifecycleFailureRecord {
  readonly contractVersion: typeof APPLICATION_LIFECYCLE_CONTRACT_VERSION;
  readonly code: string;
  readonly classification: F1FailureClassification;
  readonly failedFromState: ApplicationLifecycleState;
  readonly phase: 'initialization' | 'startup' | 'runtime' | 'shutdown';
  readonly componentId?: string;
  readonly message: string;
  readonly atMs: number;
  readonly containsSecretValue: false;
}

export interface ApplicationLifecycleEvent {
  readonly timestamp: string;
  readonly severity: 'DEBUG' | 'INFO' | 'WARN' | 'ERROR' | 'FATAL';
  readonly service: string;
  readonly environment: string;
  readonly eventName: string;
  readonly correlationId: string;
  readonly errorClassification: F1FailureClassification | null;
  readonly errorCode: string | null;
  readonly contractVersion: typeof APPLICATION_LIFECYCLE_CONTRACT_VERSION;
  readonly runtimeId: string;
  readonly role: ProcessRole;
  readonly sequence: number;
  readonly fromState: ApplicationLifecycleState | null;
  readonly toState: ApplicationLifecycleState;
  readonly reasonCode: string;
  readonly componentId?: string;
  readonly metadata?: Readonly<Record<string, unknown>>;
  readonly containsSecretValue: false;
}

export type ApplicationLifecycleListener = (event: ApplicationLifecycleEvent) => void;

export interface ApplicationLifecycleTransitionRecord {
  readonly contractVersion: typeof APPLICATION_LIFECYCLE_CONTRACT_VERSION;
  readonly sequence: number;
  readonly runtimeId: string;
  readonly role: ProcessRole;
  readonly ownerId: string;
  readonly fromState: ApplicationLifecycleState | null;
  readonly toState: ApplicationLifecycleState;
  readonly reasonCode: string;
  readonly atMs: number;
  readonly componentId?: string;
  readonly failureCode?: string;
  readonly containsSecretValue: false;
}

export interface ApplicationLifecycleSnapshot {
  readonly contractVersion: typeof APPLICATION_LIFECYCLE_CONTRACT_VERSION;
  readonly runtimeId: string;
  readonly role: ProcessRole;
  readonly ownerId: string;
  readonly environment: string;
  readonly state: ApplicationLifecycleState;
  readonly isTerminal: boolean;
  readonly isRunning: boolean;
  readonly inFlightTransition: boolean;
  readonly transitionCount: number;
  readonly suppressedObserverErrors: number;
  readonly readiness: LifecycleReadinessState;
  readonly failure: LifecycleFailureRecord | null;
  readonly containsSecretValue: false;
}

export interface ApplicationLifecycleMetadata {
  readonly contractVersion: typeof APPLICATION_LIFECYCLE_CONTRACT_VERSION;
  readonly securityContractVersion: typeof RUNTIME_SECURITY_CONTRACT_VERSION;
  readonly implementsDetailedStartupOrchestration: false;
  readonly implementsSignalHandling: false;
  readonly implementsGracefulShutdownOrchestration: false;
  readonly implementsCompleteResourceCleanup: false;
  readonly implementsAutomaticRecoveryLoop: false;
  readonly implementsAuthentication: false;
  readonly implementsTenantAuthorization: false;
  readonly reusesF201ToF213: true;
  readonly oneStateMachinePerRuntimeInstance: true;
}

export interface LifecycleTransitionOptions {
  readonly ownerToken: LifecycleOwnershipToken;
  readonly reasonCode?: string;
  readonly componentId?: string;
  readonly guard?: () => boolean;
  readonly postcondition?: () => boolean;
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
  readonly metadata?: Readonly<Record<string, unknown>>;
  readonly action?: (signal: AbortSignal) => Promise<void> | void;
}

export interface LifecycleStartStopResult {
  readonly outcome: 'transitioned' | 'already_running' | 'already_stopped' | 'already_failed';
  readonly state: ApplicationLifecycleState;
  readonly previousState: ApplicationLifecycleState;
  readonly transitionCount: number;
}

export interface LifecycleFailureInput {
  readonly code: string;
  readonly classification: F1FailureClassification;
  readonly phase: 'initialization' | 'startup' | 'runtime' | 'shutdown';
  readonly message: string;
  readonly componentId?: string;
  readonly idempotentIfFailed?: boolean;
}

export interface ApplicationLifecycleView {
  readonly contractVersion: typeof APPLICATION_LIFECYCLE_CONTRACT_VERSION;
  readonly runtimeId: string;
  readonly role: ProcessRole;
  readonly ownerId: string;
  readonly getState: () => ApplicationLifecycleState;
  readonly isTerminal: () => boolean;
  readonly isRunning: () => boolean;
  readonly isTransitionInFlight: () => boolean;
  readonly getReadiness: () => LifecycleReadinessState;
  readonly getFailure: () => LifecycleFailureRecord | null;
  readonly getHistory: () => readonly ApplicationLifecycleTransitionRecord[];
  readonly getEvents: () => readonly ApplicationLifecycleEvent[];
  readonly getSnapshot: () => ApplicationLifecycleSnapshot;
  readonly subscribe: (listener: ApplicationLifecycleListener) => () => void;
  readonly toJSON: () => ApplicationLifecycleSnapshot;
}

export interface ApplicationLifecycleController extends ApplicationLifecycleView {
  readonly setReadinessGate: (
    gate: LifecycleReadinessGate,
    satisfied: boolean,
    ownerToken: LifecycleOwnershipToken,
  ) => void;
  readonly transition: (
    toState: ApplicationLifecycleState,
    options: LifecycleTransitionOptions,
  ) => Promise<ApplicationLifecycleTransitionRecord>;
  readonly initialize: (
    action: ((signal: AbortSignal) => Promise<void> | void) | undefined,
    options: Omit<LifecycleTransitionOptions, 'action'>,
  ) => Promise<ApplicationLifecycleSnapshot>;
  readonly start: (
    action: ((signal: AbortSignal) => Promise<void> | void) | undefined,
    options: Omit<LifecycleTransitionOptions, 'action'>,
  ) => Promise<LifecycleStartStopResult>;
  readonly stop: (
    action: ((signal: AbortSignal) => Promise<void> | void) | undefined,
    options: Omit<LifecycleTransitionOptions, 'action'>,
  ) => Promise<LifecycleStartStopResult>;
  readonly markDegraded: (
    reasonCode: string,
    ownerToken: LifecycleOwnershipToken,
    componentId?: string,
  ) => Promise<ApplicationLifecycleTransitionRecord>;
  readonly recoverRunning: (
    reasonCode: string,
    ownerToken: LifecycleOwnershipToken,
    componentId?: string,
  ) => Promise<ApplicationLifecycleTransitionRecord>;
  readonly fail: (
    failure: LifecycleFailureInput,
    ownerToken: LifecycleOwnershipToken,
  ) => LifecycleFailureRecord;
}

export interface ApplicationLifecycleMachineBundle {
  readonly ownerToken: LifecycleOwnershipToken;
  readonly controller: ApplicationLifecycleController;
  readonly view: ApplicationLifecycleView;
}

export const APPLICATION_LIFECYCLE_STATES: readonly ApplicationLifecycleState[] = Object.freeze([
  'CREATED',
  'INITIALIZING',
  'INITIALIZED',
  'STARTING',
  'RUNNING',
  'DEGRADED',
  'STOPPING',
  'STOPPED',
  'FAILED',
]);

export const TERMINAL_APPLICATION_LIFECYCLE_STATES: readonly ApplicationLifecycleState[] = Object.freeze([
  'STOPPED',
  'FAILED',
]);

export const APPLICATION_LIFECYCLE_TRANSITIONS: Readonly<
  Record<ApplicationLifecycleState, readonly ApplicationLifecycleState[]>
> = deepFreeze({
  CREATED: ['INITIALIZING', 'STOPPING', 'FAILED'],
  INITIALIZING: ['INITIALIZED', 'STOPPING', 'FAILED'],
  INITIALIZED: ['STARTING', 'STOPPING', 'FAILED'],
  STARTING: ['RUNNING', 'DEGRADED', 'STOPPING', 'FAILED'],
  RUNNING: ['DEGRADED', 'STOPPING', 'FAILED'],
  DEGRADED: ['RUNNING', 'STOPPING', 'FAILED'],
  STOPPING: ['STOPPED', 'FAILED'],
  STOPPED: [],
  FAILED: [],
});

export const F201_LIFECYCLE_STATE_ALIGNMENT: Readonly<Record<ApplicationLifecycleState, string>> = Object.freeze({
  CREATED: 'CREATED',
  INITIALIZING: 'INITIALIZING',
  INITIALIZED: 'INITIALIZING',
  STARTING: 'STARTING',
  RUNNING: 'READY',
  DEGRADED: 'DEGRADED',
  STOPPING: 'STOPPING',
  STOPPED: 'STOPPED',
  FAILED: 'FAILED',
});

export const APPLICATION_LIFECYCLE_METADATA: ApplicationLifecycleMetadata = Object.freeze({
  contractVersion: APPLICATION_LIFECYCLE_CONTRACT_VERSION,
  securityContractVersion: RUNTIME_SECURITY_CONTRACT_VERSION,
  implementsDetailedStartupOrchestration: false,
  implementsSignalHandling: false,
  implementsGracefulShutdownOrchestration: false,
  implementsCompleteResourceCleanup: false,
  implementsAutomaticRecoveryLoop: false,
  implementsAuthentication: false,
  implementsTenantAuthorization: false,
  reusesF201ToF213: true,
  oneStateMachinePerRuntimeInstance: true,
});

const TERMINAL_STATE_SET = new Set<ApplicationLifecycleState>(TERMINAL_APPLICATION_LIFECYCLE_STATES);

const MANDATORY_RUNNING_GATES: readonly LifecycleReadinessGate[] = Object.freeze([
  'configValidated',
  'dependencyGraphValidated',
  'diContainerLocked',
  'securityVerified',
  'secretsReady',
  'dependenciesInitialized',
  'startupCompleted',
]);

export class ApplicationLifecycleError extends Error {
  readonly code: ApplicationLifecycleErrorCode;
  readonly classification: F1FailureClassification;
  readonly contractVersion: typeof APPLICATION_LIFECYCLE_CONTRACT_VERSION;
  readonly runtimeId?: string;
  readonly role?: ProcessRole;
  readonly currentState?: ApplicationLifecycleState;
  readonly attemptedState?: ApplicationLifecycleState;
  readonly componentId?: string;

  constructor(
    code: ApplicationLifecycleErrorCode,
    classification: F1FailureClassification,
    message: string,
    options: {
      readonly runtimeId?: string;
      readonly role?: ProcessRole;
      readonly currentState?: ApplicationLifecycleState;
      readonly attemptedState?: ApplicationLifecycleState;
      readonly componentId?: string;
      readonly cause?: unknown;
    } = {},
  ) {
    super(redactSensitiveValue(message).slice(0, 320));
    this.name = 'ApplicationLifecycleError';
    this.code = code;
    this.classification = classification;
    this.contractVersion = APPLICATION_LIFECYCLE_CONTRACT_VERSION;
    this.runtimeId = options.runtimeId;
    this.role = options.role;
    this.currentState = options.currentState;
    this.attemptedState = options.attemptedState;
    this.componentId = options.componentId;
    if (options.cause !== undefined) {
      this.cause = options.cause;
    }
  }
}

export function assertValidApplicationTransition(
  from: ApplicationLifecycleState,
  to: ApplicationLifecycleState,
  context: { readonly runtimeId?: string; readonly role?: ProcessRole } = {},
): void {
  const allowed = APPLICATION_LIFECYCLE_TRANSITIONS[from];
  if (!allowed || !allowed.includes(to)) {
    throw new ApplicationLifecycleError(
      'LIFECYCLE_INVALID_TRANSITION',
      TERMINAL_STATE_SET.has(from) ? 'CONFLICT' : 'BUSINESS_RULE',
      `Forbidden application lifecycle transition "${from}" -> "${to}".`,
      {
        runtimeId: context.runtimeId,
        role: context.role,
        currentState: from,
        attemptedState: to,
      },
    );
  }
}

function createOpaqueOwnerToken(ownerId: string, runtimeId: string): LifecycleOwnershipToken {
  return Object.freeze({
    ownerId,
    runtimeId,
    issuedBy: APPLICATION_LIFECYCLE_CONTRACT_VERSION,
  });
}

function clampTimeout(timeoutMs: number | undefined): number {
  const raw = timeoutMs ?? DEFAULT_LIFECYCLE_TRANSITION_TIMEOUT_MS;
  if (!Number.isFinite(raw) || raw <= 0 || raw > MAX_LIFECYCLE_TRANSITION_TIMEOUT_MS) {
    throw new ApplicationLifecycleError(
      'LIFECYCLE_INVALID_ARGUMENT',
      'VALIDATION',
      `Lifecycle timeoutMs must be between 1 and ${MAX_LIFECYCLE_TRANSITION_TIMEOUT_MS}.`,
    );
  }
  return raw;
}

function safeMessage(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  return redactSensitiveValue(raw).slice(0, 320);
}

function safeReasonCode(raw: string | undefined, fallback: string): string {
  const clean = typeof raw === 'string' && raw.trim().length > 0 ? raw.trim() : fallback;
  return redactSensitiveValue(clean).slice(0, 80);
}

function safeMetadata(raw: Readonly<Record<string, unknown>> | undefined): Readonly<Record<string, unknown>> | undefined {
  if (!raw) return undefined;
  return deepFreeze(redactSensitiveValueDeep(raw, { context: 'diagnostic' }) as Record<string, unknown>);
}

async function runBoundedLifecycleAction(
  action: (signal: AbortSignal) => Promise<void> | void,
  timeoutMs: number,
  externalSignal: AbortSignal | undefined,
  meta: {
    readonly runtimeId: string;
    readonly role: ProcessRole;
    readonly currentState: ApplicationLifecycleState;
    readonly attemptedState: ApplicationLifecycleState;
    readonly componentId?: string;
  },
): Promise<void> {
  if (externalSignal?.aborted) {
    throw new ApplicationLifecycleError(
      'LIFECYCLE_CANCELLED',
      'TIMEOUT',
      `Lifecycle operation cancelled before entering "${meta.attemptedState}".`,
      meta,
    );
  }
  const controller = new AbortController();
  let timedOut = false;
  let cancelled = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let rejectAbort: ((err: Error) => void) | undefined;

  const onAbort = (): void => {
    cancelled = true;
    controller.abort();
    rejectAbort?.(new ApplicationLifecycleError('LIFECYCLE_CANCELLED', 'TIMEOUT', `Lifecycle operation cancelled during "${meta.attemptedState}".`, meta));
  };
  externalSignal?.addEventListener('abort', onAbort, { once: true });

  const abortPromise = new Promise<never>((_, reject) => {
    rejectAbort = reject;
    timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
      reject(new ApplicationLifecycleError('LIFECYCLE_TIMEOUT', 'TIMEOUT', `Lifecycle operation timed out after ${timeoutMs}ms during "${meta.attemptedState}".`, meta));
    }, timeoutMs);
  });

  try {
    await Promise.race([Promise.resolve().then(() => action(controller.signal)), abortPromise]);
  } catch (err) {
    if (err instanceof ApplicationLifecycleError) throw err;
    if (cancelled || externalSignal?.aborted) {
      throw new ApplicationLifecycleError('LIFECYCLE_CANCELLED', 'TIMEOUT', `Lifecycle operation cancelled during "${meta.attemptedState}".`, { ...meta, cause: err });
    }
    if (timedOut) {
      throw new ApplicationLifecycleError('LIFECYCLE_TIMEOUT', 'TIMEOUT', `Lifecycle operation timed out after ${timeoutMs}ms during "${meta.attemptedState}".`, { ...meta, cause: err });
    }
    throw err;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    externalSignal?.removeEventListener('abort', onAbort);
  }
}

export interface CreateApplicationLifecycleOptions {
  readonly role: ProcessRole;
  readonly runtimeId: string;
  readonly ownerId: string;
  readonly environment: string;
  readonly correlationId: string;
  readonly nowMs?: () => number;
  readonly onEvent?: ApplicationLifecycleListener;
}

/**
 * Creates a single, isolated, owner-controlled application lifecycle state machine.
 * Returns both the owner-only `controller` (requiring `ownerToken`) and the
 * immutable read-only `view` safe to expose to other components.
 */
export function createApplicationLifecycleStateMachine(
  options: CreateApplicationLifecycleOptions,
): ApplicationLifecycleMachineBundle {
  const { role, runtimeId, ownerId, environment, correlationId, onEvent } = options;
  assertRoleCapability(role, 'config_read');

  if (!runtimeId || !runtimeId.trim()) {
    throw new ApplicationLifecycleError(
      'LIFECYCLE_INVALID_ARGUMENT',
      'VALIDATION',
      'Application lifecycle state machine requires a non-empty runtimeId.',
    );
  }
  if (!ownerId || !ownerId.trim()) {
    throw new ApplicationLifecycleError(
      'LIFECYCLE_INVALID_ARGUMENT',
      'VALIDATION',
      'Application lifecycle state machine requires a non-empty ownerId.',
    );
  }

  const safeRuntimeId = redactSensitiveValue(runtimeId.trim()).slice(0, 80);
  const safeOwnerId = redactSensitiveValue(ownerId.trim()).slice(0, 80);
  const safeEnvironment = redactSensitiveValue(environment.trim() || 'development').slice(0, 48);
  const safeCorrelationId = redactSensitiveValue(correlationId.trim() || safeRuntimeId).slice(0, 80);
  const nowMs = options.nowMs ?? (() => Date.now());
  const ownerToken = createOpaqueOwnerToken(safeOwnerId, safeRuntimeId);

  let state: ApplicationLifecycleState = 'CREATED';
  let inFlight = false;
  let failure: LifecycleFailureRecord | null = null;
  let suppressedObserverErrors = 0;
  const readiness: Record<LifecycleReadinessGate, boolean> = {
    configValidated: false,
    dependencyGraphValidated: false,
    diContainerLocked: false,
    securityVerified: false,
    secretsReady: false,
    dependenciesInitialized: false,
    startupCompleted: false,
  };

  const history: ApplicationLifecycleTransitionRecord[] = [];
  const events: ApplicationLifecycleEvent[] = [];
  const listeners = new Set<ApplicationLifecycleListener>();
  if (onEvent) listeners.add(onEvent);

  const notifyListeners = (event: ApplicationLifecycleEvent): void => {
    for (const listener of [...listeners]) {
      try {
        listener(event);
      } catch {
        suppressedObserverErrors += 1;
      }
    }
  };

  const recordEventAndHistory = (
    fromState: ApplicationLifecycleState | null,
    toState: ApplicationLifecycleState,
    reasonCode: string,
    extra: {
      readonly severity?: ApplicationLifecycleEvent['severity'];
      readonly errorClassification?: F1FailureClassification | null;
      readonly errorCode?: string | null;
      readonly componentId?: string;
      readonly metadata?: Readonly<Record<string, unknown>>;
    } = {},
  ): ApplicationLifecycleTransitionRecord => {
    const atMs = nowMs();
    const sequence = history.length + 1;
    const cleanReason = safeReasonCode(reasonCode, `lifecycle.${toState.toLowerCase()}`);
    const cleanComp = extra.componentId ? redactSensitiveValue(extra.componentId).slice(0, 80) : undefined;
    const cleanMeta = safeMetadata(extra.metadata);

    const record: ApplicationLifecycleTransitionRecord = Object.freeze({
      contractVersion: APPLICATION_LIFECYCLE_CONTRACT_VERSION,
      sequence,
      runtimeId: safeRuntimeId,
      role,
      ownerId: safeOwnerId,
      fromState,
      toState,
      reasonCode: cleanReason,
      atMs,
      ...(cleanComp ? { componentId: cleanComp } : {}),
      ...(extra.errorCode ? { failureCode: extra.errorCode } : {}),
      containsSecretValue: false,
    });
    history.push(record);

    const event: ApplicationLifecycleEvent = Object.freeze({
      timestamp: new Date(atMs).toISOString(),
      severity: extra.severity ?? (toState === 'FAILED' ? 'ERROR' : toState === 'DEGRADED' ? 'WARN' : 'INFO'),
      service: `distrova-runtime-${role}`,
      environment: safeEnvironment,
      eventName: `lifecycle.state.${toState.toLowerCase()}`,
      correlationId: safeCorrelationId,
      errorClassification: extra.errorClassification ?? null,
      errorCode: extra.errorCode ?? null,
      contractVersion: APPLICATION_LIFECYCLE_CONTRACT_VERSION,
      runtimeId: safeRuntimeId,
      role,
      sequence,
      fromState,
      toState,
      reasonCode: cleanReason,
      ...(cleanComp ? { componentId: cleanComp } : {}),
      ...(cleanMeta ? { metadata: cleanMeta } : {}),
      containsSecretValue: false,
    });
    events.push(event);
    notifyListeners(event);
    return record;
  };

  // Emit initial CREATED record deterministically upon construction.
  recordEventAndHistory(null, 'CREATED', 'runtime_created');

  const assertOwner = (candidate: LifecycleOwnershipToken, action: string): void => {
    if (candidate !== ownerToken) {
      throw new ApplicationLifecycleError(
        'LIFECYCLE_UNAUTHORIZED_MUTATION',
        'AUTHORIZATION',
        `Unauthorized lifecycle mutation attempt for "${action}" on runtime "${safeRuntimeId}".`,
        { runtimeId: safeRuntimeId, role, currentState: state },
      );
    }
  };

  const getMissingRunningGates = (): LifecycleReadinessGate[] =>
    MANDATORY_RUNNING_GATES.filter((gate) => !readiness[gate]);

  const assertRunningPreconditions = (): void => {
    const missing = getMissingRunningGates();
    if (missing.length > 0) {
      throw new ApplicationLifecycleError(
        'LIFECYCLE_PRECONDITION_FAILED',
        'BUSINESS_RULE',
        `Cannot enter RUNNING; missing mandatory gates: ${missing.join(', ')}.`,
        { runtimeId: safeRuntimeId, role, currentState: state, attemptedState: 'RUNNING' },
      );
    }
  };

  const snapshotReadiness = (): LifecycleReadinessState => Object.freeze({ ...readiness });

  const buildSnapshot = (): ApplicationLifecycleSnapshot =>
    Object.freeze({
      contractVersion: APPLICATION_LIFECYCLE_CONTRACT_VERSION,
      runtimeId: safeRuntimeId,
      role,
      ownerId: safeOwnerId,
      environment: safeEnvironment,
      state,
      isTerminal: TERMINAL_STATE_SET.has(state),
      isRunning: state === 'RUNNING',
      inFlightTransition: inFlight,
      transitionCount: history.length,
      suppressedObserverErrors,
      readiness: snapshotReadiness(),
      failure,
      containsSecretValue: false,
    });

  const commitFailure = (input: LifecycleFailureInput): LifecycleFailureRecord => {
    if (state === 'FAILED') {
      if (input.idempotentIfFailed && failure) return failure;
      throw new ApplicationLifecycleError(
        'LIFECYCLE_INVALID_TRANSITION',
        'CONFLICT',
        `Runtime "${safeRuntimeId}" is already in terminal FAILED state.`,
        { runtimeId: safeRuntimeId, role, currentState: state, attemptedState: 'FAILED' },
      );
    }
    assertValidApplicationTransition(state, 'FAILED', { runtimeId: safeRuntimeId, role });
    const prev = state;
    const cleanCode = redactSensitiveValue(input.code).slice(0, 80);
    const cleanMsg = redactSensitiveValue(input.message).slice(0, 320);
    const cleanComp = input.componentId ? redactSensitiveValue(input.componentId).slice(0, 80) : undefined;
    const atMs = nowMs();

    failure = Object.freeze({
      contractVersion: APPLICATION_LIFECYCLE_CONTRACT_VERSION,
      code: cleanCode,
      classification: input.classification,
      failedFromState: prev,
      phase: input.phase,
      ...(cleanComp ? { componentId: cleanComp } : {}),
      message: cleanMsg,
      atMs,
      containsSecretValue: false,
    });
    state = 'FAILED';
    recordEventAndHistory(prev, 'FAILED', `${input.phase}_failed`, {
      severity: 'ERROR',
      errorClassification: input.classification,
      errorCode: cleanCode,
      componentId: cleanComp,
      metadata: { failedFromState: prev, phase: input.phase },
    });
    return failure;
  };

  const executeTransition = async (
    toState: ApplicationLifecycleState,
    txOpts: LifecycleTransitionOptions,
  ): Promise<ApplicationLifecycleTransitionRecord> => {
    assertOwner(txOpts.ownerToken, `transition:${toState}`);
    if (inFlight) {
      throw new ApplicationLifecycleError(
        'LIFECYCLE_CONCURRENT_TRANSITION',
        'CONFLICT',
        `Concurrent lifecycle transition rejected while state="${state}" for runtime "${safeRuntimeId}".`,
        { runtimeId: safeRuntimeId, role, currentState: state, attemptedState: toState },
      );
    }
    assertValidApplicationTransition(state, toState, { runtimeId: safeRuntimeId, role });
    if (toState === 'RUNNING') {
      assertRunningPreconditions();
    }
    if (txOpts.guard && !txOpts.guard()) {
      throw new ApplicationLifecycleError(
        'LIFECYCLE_GUARD_REJECTED',
        'BUSINESS_RULE',
        `Transition guard rejected "${state}" -> "${toState}".`,
        { runtimeId: safeRuntimeId, role, currentState: state, attemptedState: toState, componentId: txOpts.componentId },
      );
    }

    const timeoutMs = clampTimeout(txOpts.timeoutMs);
    const fromState = state;
    inFlight = true;
    try {
      if (txOpts.action) {
        await runBoundedLifecycleAction(txOpts.action, timeoutMs, txOpts.signal, {
          runtimeId: safeRuntimeId,
          role,
          currentState: fromState,
          attemptedState: toState,
          componentId: txOpts.componentId,
        });
      } else if (txOpts.signal?.aborted) {
        throw new ApplicationLifecycleError(
          'LIFECYCLE_CANCELLED',
          'TIMEOUT',
          `Lifecycle transition "${fromState}" -> "${toState}" cancelled.`,
          { runtimeId: safeRuntimeId, role, currentState: fromState, attemptedState: toState },
        );
      }

      if (txOpts.postcondition && !txOpts.postcondition()) {
        throw new ApplicationLifecycleError(
          'LIFECYCLE_POSTCONDITION_FAILED',
          'INTERNAL',
          `Transition postcondition failed for "${fromState}" -> "${toState}".`,
          { runtimeId: safeRuntimeId, role, currentState: fromState, attemptedState: toState, componentId: txOpts.componentId },
        );
      }

      state = toState;
      return recordEventAndHistory(fromState, toState, txOpts.reasonCode ?? `enter_${toState.toLowerCase()}`, {
        componentId: txOpts.componentId,
        metadata: txOpts.metadata,
      });
    } catch (err) {
      if (
        !TERMINAL_STATE_SET.has(state) &&
        (toState === 'INITIALIZING' || toState === 'INITIALIZED' || toState === 'STARTING' || toState === 'RUNNING' || toState === 'STOPPING' || toState === 'STOPPED')
      ) {
        const phase: LifecycleFailureRecord['phase'] =
          toState === 'INITIALIZING' || toState === 'INITIALIZED'
            ? 'initialization'
            : toState === 'STARTING' || toState === 'RUNNING'
              ? 'startup'
              : 'shutdown';
        const code =
          err instanceof ApplicationLifecycleError
            ? err.code
            : phase === 'initialization'
              ? 'LIFECYCLE_INIT_FAILED'
              : phase === 'startup'
                ? 'LIFECYCLE_START_FAILED'
                : 'LIFECYCLE_STOP_FAILED';
        const classification: F1FailureClassification =
          err instanceof ApplicationLifecycleError ? err.classification : 'INTERNAL';
        commitFailure({
          code,
          classification,
          phase,
          componentId: txOpts.componentId,
          message: safeMessage(err),
          idempotentIfFailed: true,
        });
      }
      throw err;
    } finally {
      inFlight = false;
    }
  };

  const view: ApplicationLifecycleView = Object.freeze({
    contractVersion: APPLICATION_LIFECYCLE_CONTRACT_VERSION,
    runtimeId: safeRuntimeId,
    role,
    ownerId: safeOwnerId,
    getState: () => state,
    isTerminal: () => TERMINAL_STATE_SET.has(state),
    isRunning: () => state === 'RUNNING',
    isTransitionInFlight: () => inFlight,
    getReadiness: snapshotReadiness,
    getFailure: () => failure,
    getHistory: () => Object.freeze([...history]),
    getEvents: () => Object.freeze([...events]),
    getSnapshot: buildSnapshot,
    subscribe(listener: ApplicationLifecycleListener): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    toJSON: buildSnapshot,
  });

  const controller: ApplicationLifecycleController = Object.freeze({
    ...view,

    setReadinessGate(gate: LifecycleReadinessGate, satisfied: boolean, token: LifecycleOwnershipToken): void {
      assertOwner(token, `setReadinessGate:${gate}`);
      readiness[gate] = Boolean(satisfied);
    },

    transition: executeTransition,

    async initialize(
      action: ((signal: AbortSignal) => Promise<void> | void) | undefined,
      initOpts: Omit<LifecycleTransitionOptions, 'action'>,
    ): Promise<ApplicationLifecycleSnapshot> {
      assertOwner(initOpts.ownerToken, 'initialize');
      if (state !== 'CREATED') {
        throw new ApplicationLifecycleError(
          'LIFECYCLE_INVALID_TRANSITION',
          'CONFLICT',
          `Cannot initialize runtime "${safeRuntimeId}" from state "${state}".`,
          { runtimeId: safeRuntimeId, role, currentState: state, attemptedState: 'INITIALIZING' },
        );
      }
      await executeTransition('INITIALIZING', {
        ...initOpts,
        reasonCode: initOpts.reasonCode ?? 'initialization_started',
        action,
      });
      await executeTransition('INITIALIZED', {
        ownerToken: initOpts.ownerToken,
        reasonCode: 'initialization_completed',
        componentId: initOpts.componentId,
        timeoutMs: initOpts.timeoutMs,
        signal: initOpts.signal,
      });
      return buildSnapshot();
    },

    async start(
      action: ((signal: AbortSignal) => Promise<void> | void) | undefined,
      startOpts: Omit<LifecycleTransitionOptions, 'action'>,
    ): Promise<LifecycleStartStopResult> {
      assertOwner(startOpts.ownerToken, 'start');
      if (inFlight) {
        throw new ApplicationLifecycleError(
          'LIFECYCLE_CONCURRENT_TRANSITION',
          'CONFLICT',
          `Concurrent start rejected while transition in flight for "${safeRuntimeId}".`,
          { runtimeId: safeRuntimeId, role, currentState: state, attemptedState: 'STARTING' },
        );
      }
      if (state === 'RUNNING') {
        return Object.freeze({
          outcome: 'already_running' as const,
          state,
          previousState: state,
          transitionCount: history.length,
        });
      }
      if (state === 'CREATED') {
        throw new ApplicationLifecycleError(
          'LIFECYCLE_PRECONDITION_FAILED',
          'BUSINESS_RULE',
          `Runtime "${safeRuntimeId}" must complete initialization before start().`,
          { runtimeId: safeRuntimeId, role, currentState: state, attemptedState: 'STARTING' },
        );
      }
      const prev = state;
      await executeTransition('STARTING', {
        ...startOpts,
        reasonCode: startOpts.reasonCode ?? 'startup_started',
        action,
      });
      await executeTransition('RUNNING', {
        ownerToken: startOpts.ownerToken,
        reasonCode: 'startup_completed',
        componentId: startOpts.componentId,
        timeoutMs: startOpts.timeoutMs,
        signal: startOpts.signal,
      });
      return Object.freeze({
        outcome: 'transitioned' as const,
        state,
        previousState: prev,
        transitionCount: history.length,
      });
    },

    async stop(
      action: ((signal: AbortSignal) => Promise<void> | void) | undefined,
      stopOpts: Omit<LifecycleTransitionOptions, 'action'>,
    ): Promise<LifecycleStartStopResult> {
      assertOwner(stopOpts.ownerToken, 'stop');
      if (inFlight) {
        throw new ApplicationLifecycleError(
          'LIFECYCLE_CONCURRENT_TRANSITION',
          'CONFLICT',
          `Concurrent stop rejected while transition in flight for "${safeRuntimeId}".`,
          { runtimeId: safeRuntimeId, role, currentState: state, attemptedState: 'STOPPING' },
        );
      }
      if (state === 'STOPPED') {
        return Object.freeze({
          outcome: 'already_stopped' as const,
          state,
          previousState: state,
          transitionCount: history.length,
        });
      }
      if (state === 'FAILED') {
        return Object.freeze({
          outcome: 'already_failed' as const,
          state,
          previousState: state,
          transitionCount: history.length,
        });
      }
      const prev = state;
      await executeTransition('STOPPING', {
        ...stopOpts,
        reasonCode: stopOpts.reasonCode ?? 'shutdown_started',
        action,
      });
      await executeTransition('STOPPED', {
        ownerToken: stopOpts.ownerToken,
        reasonCode: 'shutdown_completed',
        componentId: stopOpts.componentId,
        timeoutMs: stopOpts.timeoutMs,
        signal: stopOpts.signal,
      });
      return Object.freeze({
        outcome: 'transitioned' as const,
        state,
        previousState: prev,
        transitionCount: history.length,
      });
    },

    markDegraded(
      reasonCode: string,
      token: LifecycleOwnershipToken,
      componentId?: string,
    ): Promise<ApplicationLifecycleTransitionRecord> {
      return executeTransition('DEGRADED', { ownerToken: token, reasonCode, componentId });
    },

    recoverRunning(
      reasonCode: string,
      token: LifecycleOwnershipToken,
      componentId?: string,
    ): Promise<ApplicationLifecycleTransitionRecord> {
      return executeTransition('RUNNING', { ownerToken: token, reasonCode, componentId });
    },

    fail(input: LifecycleFailureInput, token: LifecycleOwnershipToken): LifecycleFailureRecord {
      assertOwner(token, 'fail');
      return commitFailure(input);
    },
  });

  return Object.freeze({
    ownerToken,
    controller,
    view,
  });
}
