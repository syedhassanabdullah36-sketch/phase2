/**
 * DISTROVA F2.05 — Centralized Configuration Architecture.
 *
 * Single authoritative runtime configuration contract, namespace separation,
 * controlled source adapter, deep immutability, safe diagnostics, and F2.09
 * schema-version boundary integrated with the F2.02–F2.04 Composition Root.
 *
 * Stop boundary:
 *   - Does NOT implement F2.06 full schema validation engine.
 *   - Does NOT implement F2.07 environment profiles.
 *   - Does NOT implement F2.08 layered precedence engine.
 *   - Does NOT implement F2.11–F2.13 secrets resolution, storage, or rotation.
 *   - Zero global mutable state, zero import-time side effects.
 */

import { AiAuthorityLevel } from '../../src/shared/constants.ts';
import type { F1FailureClassification, ProcessRole } from '../runtime/types.ts';
import { loadServerEnv, type PostgresEnvConfig, type ServerEnvConfig, type SqliteOfflineEnvConfig } from './env.ts';

export const CONFIGURATION_SCHEMA_VERSION = 'f2.05.v1' as const;

export type ConfigurationNamespaceName =
  | 'application'
  | 'runtime'
  | 'infrastructure'
  | 'features'
  | 'environment';

export type ConfigurationSourceKind =
  | 'process_env'
  | 'provided_env'
  | 'memory_test';

export type ConfigurationErrorCode =
  | 'CONFIG_INVALID_ROLE'
  | 'CONFIG_INVALID_SOURCE'
  | 'CONFIG_MISSING_REQUIRED'
  | 'CONFIG_INVALID_VALUE'
  | 'CONFIG_ROLE_MISMATCH'
  | 'CONFIG_VERSION_MISMATCH'
  | 'CONFIG_SENSITIVE_EXPOSURE_BLOCKED';

export interface ApplicationConfig {
  readonly serviceName: string;
  readonly aiAuthorityMode: AiAuthorityLevel.AdvisoryOnly;
  readonly allowedOrigins: readonly string[];
}

export interface RuntimeProcessConfig {
  readonly role: ProcessRole;
  /** Only populated for the `api` role; strictly `null` for non-API roles. */
  readonly port: number | null;
  readonly bootstrapTimeoutMs: number;
  readonly processIsolation: 'single_role';
}

export interface InfrastructureConfig {
  readonly postgres: PostgresEnvConfig;
  readonly sqliteOffline: SqliteOfflineEnvConfig;
}

export interface FeatureCapabilityConfig {
  readonly apiServingEnabled: boolean;
  readonly workerExecutionEnabled: false;
  readonly schedulerExecutionEnabled: false;
  readonly cliExecutionEnabled: false;
  readonly liveDatabaseConnected: false;
  readonly secretsManagerEnabled: false;
}

export interface EnvironmentConfig {
  readonly nodeEnv: 'development' | 'test' | 'production';
  readonly isProduction: boolean;
  readonly isTest: boolean;
  readonly isDevelopment: boolean;
}

export interface RuntimeConfigurationSnapshot {
  readonly schemaVersion: typeof CONFIGURATION_SCHEMA_VERSION;
  readonly sourceKind: ConfigurationSourceKind;
  readonly sourceId: string;
  readonly application: ApplicationConfig;
  readonly runtime: RuntimeProcessConfig;
  readonly infrastructure: InfrastructureConfig;
  readonly features: FeatureCapabilityConfig;
  readonly environment: EnvironmentConfig;
  readonly ownership: Readonly<Record<ConfigurationNamespaceName, string>>;
}

export interface SafeConfigurationDiagnostics {
  readonly schemaVersion: string;
  readonly sourceKind: ConfigurationSourceKind;
  readonly sourceId: string;
  readonly role: ProcessRole;
  readonly nodeEnv: 'development' | 'test' | 'production';
  readonly port: number | null;
  readonly allowedOriginCount: number;
  readonly postgresConfigured: boolean;
  readonly postgresPasswordConfigured: boolean;
  readonly secretsManagerEnabled: false;
  readonly ownership: Readonly<Record<ConfigurationNamespaceName, string>>;
}

export interface ConfigurationSource {
  readonly sourceId: string;
  readonly kind: ConfigurationSourceKind;
  readonly read: () => Readonly<Record<string, string | undefined>>;
}

export interface RuntimeConfigurationAccessor {
  readonly schemaVersion: typeof CONFIGURATION_SCHEMA_VERSION;
  readonly role: ProcessRole;
  readonly getSnapshot: () => RuntimeConfigurationSnapshot;
  readonly getNamespace: <K extends ConfigurationNamespaceName>(
    name: K,
  ) => RuntimeConfigurationSnapshot[K];
  readonly getApiPort: () => number;
  readonly toSafeDiagnostics: () => SafeConfigurationDiagnostics;
}

export class ConfigurationError extends Error {
  readonly code: ConfigurationErrorCode;
  readonly classification: F1FailureClassification;
  readonly namespace?: ConfigurationNamespaceName;
  readonly configKey?: string;

  constructor(
    code: ConfigurationErrorCode,
    classification: F1FailureClassification,
    message: string,
    options: {
      readonly namespace?: ConfigurationNamespaceName;
      readonly configKey?: string;
      readonly cause?: unknown;
    } = {},
  ) {
    super(message);
    this.name = 'ConfigurationError';
    this.code = code;
    this.classification = classification;
    this.namespace = options.namespace;
    this.configKey = options.configKey;
    if (options.cause !== undefined) {
      this.cause = options.cause;
    }
  }
}

/**
 * Authoritative configuration namespace ownership mapped to existing F1.04 IDs.
 */
export const CONFIGURATION_NAMESPACE_OWNERS: Readonly<Record<ConfigurationNamespaceName, string>> =
  Object.freeze({
    application: 'mod.server.config',
    runtime: 'mod.server.entry',
    infrastructure: 'mod.server.db',
    features: 'mod.server.config',
    environment: 'mod.server.config',
  });

const VALID_ROLES = new Set<ProcessRole>(['api', 'worker', 'scheduler', 'cli']);
const SENSITIVE_KEY_PATTERN = /(?:password|secret|token|api[_-]?key|private[_-]?key|dsn|credential)/i;

function isValidRole(role: string): role is ProcessRole {
  return VALID_ROLES.has(role as ProcessRole);
}

function redactErrorText(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  return raw
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [REDACTED]')
    .replace(/((?:password|secret|token|api[_-]?key|dsn)\s*[=:]\s*)[^\s,;]+/gi, '$1[REDACTED]')
    .replace(/(:\/\/)[^:@/\s]+:[^@/\s]+@/g, '$1[REDACTED]:[REDACTED]@')
    .slice(0, 300);
}

/**
 * Recursively freezes a plain object/array graph so consumers cannot mutate
 * runtime configuration after initialization.
 */
export function deepFreeze<T>(value: T): T {
  if (value === null || typeof value !== 'object') return value;
  if (Object.isFrozen(value)) return value;
  if (Array.isArray(value)) {
    for (const item of value) {
      deepFreeze(item);
    }
    return Object.freeze(value);
  }
  const record = value as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    deepFreeze(record[key]);
  }
  return Object.freeze(value);
}

/**
 * Controlled adapter wrapping a process-environment snapshot.
 * Never mutates the passed env object and exposes no global singleton.
 */
export function createProcessEnvSource(
  env: NodeJS.ProcessEnv = process.env,
  sourceId = 'process-env',
): ConfigurationSource {
  if (typeof sourceId !== 'string' || !sourceId.trim()) {
    throw new ConfigurationError(
      'CONFIG_INVALID_SOURCE',
      'VALIDATION',
      'Configuration sourceId must be a non-empty string.',
    );
  }
  const snapshot: Record<string, string | undefined> = {};
  for (const key of Object.keys(env)) {
    snapshot[key] = env[key];
  }
  const frozen = Object.freeze(snapshot);
  return Object.freeze({
    sourceId: sourceId.trim(),
    kind: 'process_env' as const,
    read: () => frozen,
  });
}

/**
 * Isolated in-memory configuration source for deterministic tests.
 * Prevents leakage across test cases and runtime instances.
 */
export function createMemoryConfigSource(
  sourceId: string,
  values: Readonly<Record<string, string | undefined>>,
): ConfigurationSource {
  if (typeof sourceId !== 'string' || !sourceId.trim()) {
    throw new ConfigurationError(
      'CONFIG_INVALID_SOURCE',
      'VALIDATION',
      'Memory configuration sourceId must be a non-empty string.',
    );
  }
  const snapshot: Record<string, string | undefined> = {};
  for (const key of Object.keys(values)) {
    snapshot[key] = values[key];
  }
  const frozen = Object.freeze(snapshot);
  return Object.freeze({
    sourceId: sourceId.trim(),
    kind: 'memory_test' as const,
    read: () => frozen,
  });
}

export interface CreateRuntimeConfigurationOptions {
  readonly role: ProcessRole;
  readonly env?: ServerEnvConfig;
  readonly source?: ConfigurationSource;
  readonly bootstrapTimeoutMs?: number;
  readonly expectedSchemaVersion?: string;
}

/**
 * Builds an immutable, role-scoped, typed configuration accessor with explicit
 * F1.04 namespace ownership and zero secret leakage.
 */
export function createRuntimeConfiguration(
  options: CreateRuntimeConfigurationOptions,
): RuntimeConfigurationAccessor {
  const {
    role,
    env: providedEnv,
    source,
    bootstrapTimeoutMs = 10_000,
    expectedSchemaVersion = CONFIGURATION_SCHEMA_VERSION,
  } = options;

  if (!isValidRole(role)) {
    throw new ConfigurationError(
      'CONFIG_INVALID_ROLE',
      'VALIDATION',
      `Unsupported process role for configuration: "${String(role)}".`,
      { namespace: 'runtime', configKey: 'role' },
    );
  }

  if (expectedSchemaVersion !== CONFIGURATION_SCHEMA_VERSION) {
    throw new ConfigurationError(
      'CONFIG_VERSION_MISMATCH',
      'VALIDATION',
      `Unsupported configuration schema version "${expectedSchemaVersion}". Expected "${CONFIGURATION_SCHEMA_VERSION}".`,
    );
  }

  if (!Number.isFinite(bootstrapTimeoutMs) || bootstrapTimeoutMs <= 0) {
    throw new ConfigurationError(
      'CONFIG_INVALID_VALUE',
      'VALIDATION',
      `bootstrapTimeoutMs must be a positive finite number (received ${String(bootstrapTimeoutMs)}).`,
      { namespace: 'runtime', configKey: 'bootstrapTimeoutMs' },
    );
  }

  if (!providedEnv && !source) {
    throw new ConfigurationError(
      'CONFIG_MISSING_REQUIRED',
      'VALIDATION',
      `Missing configuration input for role "${role}": supply either env or source.`,
    );
  }

  let loaded: ServerEnvConfig;
  let sourceKind: ConfigurationSourceKind;
  let sourceId: string;

  if (providedEnv) {
    loaded = providedEnv;
    sourceKind = 'provided_env';
    sourceId = source?.sourceId ?? 'provided-env';
  } else {
    const activeSource = source!;
    if (typeof activeSource.read !== 'function' || !activeSource.sourceId.trim()) {
      throw new ConfigurationError(
        'CONFIG_INVALID_SOURCE',
        'VALIDATION',
        'Invalid configuration source: missing sourceId or read().',
      );
    }
    const rawValues = activeSource.read();
    sourceKind = activeSource.kind;
    sourceId = activeSource.sourceId;
    try {
      loaded = loadServerEnv(rawValues);
    } catch (err) {
      throw new ConfigurationError(
        'CONFIG_INVALID_VALUE',
        'VALIDATION',
        `Configuration load failed for role "${role}": ${redactErrorText(err)}`,
        { cause: err },
      );
    }
  }

  const snapshot: RuntimeConfigurationSnapshot = deepFreeze({
    schemaVersion: CONFIGURATION_SCHEMA_VERSION,
    sourceKind,
    sourceId,
    application: {
      serviceName: `distrova-${role}`,
      aiAuthorityMode: loaded.aiAuthorityMode,
      allowedOrigins: [...loaded.allowedOrigins],
    },
    runtime: {
      role,
      // Strict role boundary: only API owns a listening port
      port: role === 'api' ? loaded.port : null,
      bootstrapTimeoutMs,
      processIsolation: 'single_role',
    },
    infrastructure: {
      postgres: {
        host: loaded.postgres.host,
        port: loaded.postgres.port,
        database: loaded.postgres.database,
        user: loaded.postgres.user,
        passwordConfigured: loaded.postgres.passwordConfigured,
        ssl: loaded.postgres.ssl,
        isConfigured: loaded.postgres.isConfigured,
      },
      sqliteOffline: {
        filePath: loaded.sqliteOffline.filePath,
      },
    },
    features: {
      apiServingEnabled: role === 'api',
      workerExecutionEnabled: false,
      schedulerExecutionEnabled: false,
      cliExecutionEnabled: false,
      liveDatabaseConnected: false,
      secretsManagerEnabled: false,
    },
    environment: {
      nodeEnv: loaded.nodeEnv,
      isProduction: loaded.nodeEnv === 'production',
      isTest: loaded.nodeEnv === 'test',
      isDevelopment: loaded.nodeEnv === 'development',
    },
    ownership: { ...CONFIGURATION_NAMESPACE_OWNERS },
  });

  const safeDiagnostics: SafeConfigurationDiagnostics = deepFreeze({
    schemaVersion: snapshot.schemaVersion,
    sourceKind: snapshot.sourceKind,
    sourceId: snapshot.sourceId,
    role: snapshot.runtime.role,
    nodeEnv: snapshot.environment.nodeEnv,
    port: snapshot.runtime.port,
    allowedOriginCount: snapshot.application.allowedOrigins.length,
    postgresConfigured: snapshot.infrastructure.postgres.isConfigured,
    postgresPasswordConfigured: snapshot.infrastructure.postgres.passwordConfigured,
    secretsManagerEnabled: false,
    ownership: { ...CONFIGURATION_NAMESPACE_OWNERS },
  });

  return Object.freeze({
    schemaVersion: CONFIGURATION_SCHEMA_VERSION,
    role,
    getSnapshot: () => snapshot,
    getNamespace: <K extends ConfigurationNamespaceName>(name: K) => snapshot[name],
    getApiPort(): number {
      if (snapshot.runtime.role !== 'api' || snapshot.runtime.port === null) {
        throw new ConfigurationError(
          'CONFIG_ROLE_MISMATCH',
          'AUTHORIZATION',
          `API listening port is unavailable for process role "${snapshot.runtime.role}".`,
          { namespace: 'runtime', configKey: 'port' },
        );
      }
      return snapshot.runtime.port;
    },
    toSafeDiagnostics: () => safeDiagnostics,
  });
}

/**
 * Helper to reject accidental exposure of secret-bearing key names in
 * non-secret configuration diagnostics or log payloads.
 */
export function assertNoSensitiveConfigKeys(
  record: Readonly<Record<string, unknown>>,
): void {
  for (const key of Object.keys(record)) {
    if (SENSITIVE_KEY_PATTERN.test(key)) {
      throw new ConfigurationError(
        'CONFIG_SENSITIVE_EXPOSURE_BLOCKED',
        'AUTHORIZATION',
        `Sensitive configuration key "${key}" is blocked from non-secret exposure.`,
        { configKey: key },
      );
    }
  }
}
