/**
 * DISTROVA F2.02 — Runtime Bootstrap & Composition Root Contracts.
 *
 * Pure types, enums, and error classes with zero runtime side effects on import.
 * Reuses F2.01 process roles, lifecycle state names, and F1.27/F1.28 failure &
 * observability classifications without implementing the full F2.14 lifecycle
 * manager or F2.23 worker execution engine.
 */

export type ProcessRole = 'api' | 'worker' | 'scheduler' | 'cli';

export type BootstrapPhase =
  | 'CREATED'
  | 'VALIDATING'
  | 'INITIALIZING'
  | 'STARTING'
  | 'READY'
  | 'FAILED'
  | 'STOPPED';

export type F1FailureClassification =
  | 'VALIDATION'
  | 'AUTHENTICATION'
  | 'AUTHORIZATION'
  | 'NOT_FOUND'
  | 'CONFLICT'
  | 'BUSINESS_RULE'
  | 'DEPENDENCY'
  | 'TIMEOUT'
  | 'RESOURCE_EXHAUSTION'
  | 'INTERNAL';

export type BootstrapErrorCode =
  | 'BOOTSTRAP_INVALID_ROLE'
  | 'BOOTSTRAP_DUPLICATE_COMPONENT'
  | 'BOOTSTRAP_MISSING_DEPENDENCY'
  | 'BOOTSTRAP_CIRCULAR_DEPENDENCY'
  | 'BOOTSTRAP_INVALID_REGISTRATION'
  | 'BOOTSTRAP_ALREADY_RUNNING'
  | 'BOOTSTRAP_ALREADY_COMPLETED'
  | 'BOOTSTRAP_TIMEOUT'
  | 'BOOTSTRAP_CANCELLED'
  | 'BOOTSTRAP_INIT_FAILED'
  | 'BOOTSTRAP_START_FAILED'
  | 'BOOTSTRAP_ROLE_NOT_IMPLEMENTED';

export interface BootstrapLogEvent {
  readonly timestamp: string;
  readonly severity: 'DEBUG' | 'INFO' | 'WARN' | 'ERROR' | 'FATAL';
  readonly service: string;
  readonly environment: string;
  readonly eventName: string;
  readonly correlationId: string;
  readonly errorClassification: F1FailureClassification | null;
  readonly errorCode: BootstrapErrorCode | null;
  readonly role: ProcessRole;
  readonly phase: BootstrapPhase;
  readonly componentId?: string;
  readonly dependencyPath?: readonly string[];
  readonly blockedDependents?: readonly string[];
}

export type BootstrapLogger = (event: BootstrapLogEvent) => void;

export interface BootstrapContext {
  readonly role: ProcessRole;
  readonly correlationId: string;
  readonly environment: string;
  readonly signal: AbortSignal;
  readonly getInstance: <T = unknown>(componentId: string) => T;
}

export interface ComponentRegistration<T = unknown> {
  readonly id: string;
  readonly ownerId: string;
  readonly allowedRoles: readonly ProcessRole[];
  readonly dependencies: readonly string[];
  readonly init: (ctx: BootstrapContext) => T | Promise<T>;
  readonly start?: (instance: T, ctx: BootstrapContext) => void | Promise<void>;
  readonly dispose?: (instance: T, ctx: BootstrapContext) => void | Promise<void>;
}

export interface CleanupFailure {
  readonly componentId: string;
  readonly errorName: string;
  readonly message: string;
}

export interface BootstrapCleanupReport {
  readonly attemptedOrder: readonly string[];
  readonly failures: readonly CleanupFailure[];
}

export interface BootstrapFailureDiagnostics {
  readonly failedComponentId: string;
  readonly failedPhase: BootstrapPhase;
  readonly dependencyPath: readonly string[];
  readonly blockedDependents: readonly string[];
  readonly cleanupAttemptedOrder: readonly string[];
  readonly cleanupFailureCount: number;
}

export interface BootstrapResult {
  readonly role: ProcessRole;
  readonly phase: 'READY';
  readonly correlationId: string;
  readonly initOrder: readonly string[];
  readonly startOrder: readonly string[];
  readonly executionLayers?: readonly (readonly string[])[];
  readonly completedPhases: readonly BootstrapPhase[];
  readonly getInstance: <T = unknown>(componentId: string) => T;
  readonly shutdown: () => Promise<BootstrapCleanupReport>;
}

export class RuntimeBootstrapError extends Error {
  readonly code: BootstrapErrorCode;
  readonly classification: F1FailureClassification;
  readonly componentId?: string;
  readonly cleanup?: BootstrapCleanupReport;
  readonly diagnostics?: BootstrapFailureDiagnostics;

  constructor(
    code: BootstrapErrorCode,
    classification: F1FailureClassification,
    message: string,
    options: {
      readonly componentId?: string;
      readonly cleanup?: BootstrapCleanupReport;
      readonly diagnostics?: BootstrapFailureDiagnostics;
      readonly cause?: unknown;
    } = {},
  ) {
    super(message);
    this.name = 'RuntimeBootstrapError';
    this.code = code;
    this.classification = classification;
    this.componentId = options.componentId;
    this.cleanup = options.cleanup;
    this.diagnostics = options.diagnostics;
    if (options.cause !== undefined) {
      this.cause = options.cause;
    }
  }
}

export const SUPPORTED_PROCESS_ROLES: readonly ProcessRole[] = [
  'api',
  'worker',
  'scheduler',
  'cli',
];

export const CANONICAL_BOOTSTRAP_PHASES: readonly BootstrapPhase[] = [
  'CREATED',
  'VALIDATING',
  'INITIALIZING',
  'STARTING',
  'READY',
];
