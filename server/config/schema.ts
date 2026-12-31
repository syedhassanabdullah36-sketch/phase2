/**
 * DISTROVA F2.06 — Strict Configuration Schema & Validation Engine.
 *
 * Extends F2.05 centralized configuration architecture with deterministic,
 * zero-dependency validation across all five namespaces:
 *   application, runtime, infrastructure, features, environment.
 *
 * Guarantees:
 *   - Distinguishes MISSING, MALFORMED, UNSUPPORTED, and CONFLICT failures.
 *   - Deterministic issue sorting by (namespace, path, category, message).
 *   - Secret/credential/token-safe error reporting (never echoes raw sensitive values).
 *   - Process-role-specific nullability & cross-field consistency.
 *   - Strict unknown-field and prototype-pollution key rejection.
 *   - Explicit extension contract for future F2.07 profiles, F2.08 precedence,
 *     and F2.09 versioning without prematurely implementing them.
 */

import { AiAuthorityLevel } from '../../src/shared/constants.ts';
import type { ProcessRole } from '../runtime/types.ts';
import {
  CONFIGURATION_NAMESPACE_OWNERS,
  CONFIGURATION_SCHEMA_VERSION,
  ConfigurationError,
  createRuntimeConfiguration,
  type ConfigurationNamespaceName,
  type ConfigurationSourceKind,
  type CreateRuntimeConfigurationOptions,
  type RuntimeConfigurationAccessor,
  type RuntimeConfigurationSnapshot,
} from './architecture.ts';

export type SchemaIssueCategory = 'MISSING' | 'MALFORMED' | 'UNSUPPORTED' | 'CONFLICT';

export interface ConfigValidationIssue {
  readonly namespace: ConfigurationNamespaceName | 'root';
  readonly path: string;
  readonly category: SchemaIssueCategory;
  readonly message: string;
  readonly remediation: string;
}

export interface ConfigValidationResult {
  readonly ok: boolean;
  readonly schemaVersion: string;
  readonly issues: readonly ConfigValidationIssue[];
}

export interface ValidateConfigurationOptions {
  readonly expectedRole?: ProcessRole;
}

export interface ConfigurationSchemaExtensionContract {
  readonly schemaVersion: typeof CONFIGURATION_SCHEMA_VERSION;
  readonly supportsProfiles: false;
  readonly supportsPrecedenceLayers: false;
  readonly supportsMigrations: false;
  readonly validate: (
    snapshot: unknown,
    options?: ValidateConfigurationOptions,
  ) => ConfigValidationResult;
}

export class ConfigurationSchemaError extends ConfigurationError {
  readonly schemaVersion: string;
  readonly issues: readonly ConfigValidationIssue[];

  constructor(issues: readonly ConfigValidationIssue[], schemaVersion: string = CONFIGURATION_SCHEMA_VERSION) {
    const sorted = sortIssues(issues);
    const summary = sorted
      .slice(0, 5)
      .map((i) => `[${i.category}] ${i.path}: ${i.message}`)
      .join('; ');
    const overflow = sorted.length > 5 ? ` (+${sorted.length - 5} more)` : '';
    super(
      'CONFIG_INVALID_VALUE',
      'VALIDATION',
      `Configuration schema validation failed (${sorted.length} issue(s)): ${redactSensitiveValue(summary)}${overflow}`,
      {
        namespace: sorted[0]?.namespace === 'root' ? undefined : sorted[0]?.namespace,
        configKey: sorted[0]?.path,
      },
    );
    this.name = 'ConfigurationSchemaError';
    this.schemaVersion = schemaVersion;
    this.issues = sorted;
  }
}

const VALID_ROLES = new Set<string>(['api', 'worker', 'scheduler', 'cli']);
const VALID_NODE_ENVS = new Set<string>(['development', 'test', 'production']);
const VALID_SOURCE_KINDS = new Set<ConfigurationSourceKind>([
  'process_env',
  'provided_env',
  'memory_test',
]);
const DANGEROUS_KEYS = new Set<string>(['__proto__', 'constructor', 'prototype']);
const SERVICE_NAME_PATTERN = /^distrova-(?:api|worker|scheduler|cli)$/;
const CONTROL_CHAR_PATTERN = /[\x00-\x1f\x7f]/;
const WHITESPACE_PATTERN = /\s/;
const MAX_ORIGINS = 50;
const MIN_BOOTSTRAP_TIMEOUT_MS = 100;
const MAX_BOOTSTRAP_TIMEOUT_MS = 300_000;

export function redactSensitiveValue(raw: string): string {
  return raw
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [REDACTED]')
    .replace(/((?:password|secret|token|api[_-]?key|dsn|credential)\s*[=:]\s*)[^\s,;]+/gi, '$1[REDACTED]')
    .replace(/(:\/\/)[^:@/\s]+:[^@/\s]+@/g, '$1[REDACTED]:[REDACTED]@')
    .slice(0, 500);
}

function sortIssues(issues: readonly ConfigValidationIssue[]): readonly ConfigValidationIssue[] {
  return Object.freeze(
    [...issues]
      .map((i) =>
        Object.freeze({
          namespace: i.namespace,
          path: i.path,
          category: i.category,
          message: redactSensitiveValue(i.message),
          remediation: redactSensitiveValue(i.remediation),
        }),
      )
      .sort(
        (a, b) =>
          a.namespace.localeCompare(b.namespace) ||
          a.path.localeCompare(b.path) ||
          a.category.localeCompare(b.category) ||
          a.message.localeCompare(b.message),
      ),
  );
}

const add = (
  issues: ConfigValidationIssue[],
  namespace: ConfigurationNamespaceName | 'root',
  path: string,
  category: SchemaIssueCategory,
  message: string,
  remediation: string,
): void => {
  issues.push({ namespace, path, category, message, remediation });
};

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function validateExactKeys(
  issues: ConfigValidationIssue[],
  namespace: ConfigurationNamespaceName | 'root',
  basePath: string,
  obj: Record<string, unknown>,
  allowedKeys: readonly string[],
): void {
  const allowed = new Set(allowedKeys);
  for (const key of Object.getOwnPropertyNames(obj)) {
    const fieldPath = basePath ? `${basePath}.${key}` : key;
    if (DANGEROUS_KEYS.has(key)) {
      add(issues, namespace, fieldPath, 'MALFORMED', 'Forbidden prototype-pollution key.', 'Remove reserved prototype keys.');
      continue;
    }
    if (!allowed.has(key)) {
      add(issues, namespace, fieldPath, 'UNSUPPORTED', `Unknown field "${key}".`, `Remove unsupported field "${key}".`);
    }
  }
}

function requireString(
  issues: ConfigValidationIssue[],
  namespace: ConfigurationNamespaceName | 'root',
  fieldPath: string,
  value: unknown,
  c: {
    readonly minLength: number;
    readonly maxLength: number;
    readonly pattern?: RegExp;
    readonly allowEmpty?: boolean;
    readonly forbidWhitespace?: boolean;
    readonly forbidScheme?: boolean;
  },
): string | null {
  if (value === undefined) {
    add(issues, namespace, fieldPath, 'MISSING', 'Required string field is missing.', `Provide a string for "${fieldPath}".`);
    return null;
  }
  if (typeof value !== 'string') {
    add(issues, namespace, fieldPath, 'MALFORMED', `Expected string, received ${value === null ? 'null' : typeof value}.`, `Provide a string for "${fieldPath}".`);
    return null;
  }
  if (CONTROL_CHAR_PATTERN.test(value)) {
    add(issues, namespace, fieldPath, 'MALFORMED', 'String contains control or null characters.', `Remove control characters from "${fieldPath}".`);
    return null;
  }
  if (!c.allowEmpty && value.length === 0) {
    add(issues, namespace, fieldPath, 'MISSING', 'String field must not be empty.', `Provide a non-empty string for "${fieldPath}".`);
    return null;
  }
  if (value.length < c.minLength || value.length > c.maxLength) {
    add(issues, namespace, fieldPath, 'MALFORMED', `Length must be within [${c.minLength}, ${c.maxLength}].`, `Adjust "${fieldPath}" length.`);
    return null;
  }
  if (c.forbidWhitespace && WHITESPACE_PATTERN.test(value)) {
    add(issues, namespace, fieldPath, 'MALFORMED', 'String must not contain whitespace.', `Remove whitespace from "${fieldPath}".`);
    return null;
  }
  if (c.forbidScheme && value.includes('://')) {
    add(issues, namespace, fieldPath, 'MALFORMED', 'Field must not embed a URL scheme or URI.', `Provide a plain value for "${fieldPath}".`);
    return null;
  }
  if (c.pattern && !c.pattern.test(value)) {
    add(issues, namespace, fieldPath, 'MALFORMED', 'Value does not match required format.', `Match the documented format for "${fieldPath}".`);
    return null;
  }
  return value;
}

function requireInt(
  issues: ConfigValidationIssue[],
  namespace: ConfigurationNamespaceName,
  fieldPath: string,
  value: unknown,
  min: number,
  max: number,
): number | null {
  if (value === undefined) {
    add(issues, namespace, fieldPath, 'MISSING', 'Required integer field is missing.', `Provide an integer in [${min}, ${max}].`);
    return null;
  }
  if (typeof value !== 'number' || !Number.isFinite(value) || !Number.isInteger(value)) {
    add(issues, namespace, fieldPath, 'MALFORMED', 'Expected a finite integer.', `Provide an integer in [${min}, ${max}].`);
    return null;
  }
  if (value < min || value > max) {
    add(issues, namespace, fieldPath, 'MALFORMED', `Integer must be within [${min}, ${max}].`, `Set "${fieldPath}" within [${min}, ${max}].`);
    return null;
  }
  return value;
}

function requireBool(
  issues: ConfigValidationIssue[],
  namespace: ConfigurationNamespaceName,
  fieldPath: string,
  value: unknown,
): boolean | null {
  if (value === undefined) {
    add(issues, namespace, fieldPath, 'MISSING', 'Required boolean field is missing.', `Provide true or false for "${fieldPath}".`);
    return null;
  }
  if (typeof value !== 'boolean') {
    add(issues, namespace, fieldPath, 'MALFORMED', `Expected boolean, received ${value === null ? 'null' : typeof value}.`, `Provide a boolean for "${fieldPath}".`);
    return null;
  }
  return value;
}

function requireObj(
  issues: ConfigValidationIssue[],
  namespace: ConfigurationNamespaceName | 'root',
  fieldPath: string,
  value: unknown,
): Record<string, unknown> | null {
  if (value === undefined) {
    add(issues, namespace, fieldPath, 'MISSING', 'Required object is missing.', `Provide a plain object for "${fieldPath}".`);
    return null;
  }
  if (!isPlainObject(value)) {
    add(issues, namespace, fieldPath, 'MALFORMED', `Expected plain object, received ${value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value}.`, `Provide a plain object for "${fieldPath}".`);
    return null;
  }
  return value;
}

export function validateApplicationConfig(value: unknown): readonly ConfigValidationIssue[] {
  const issues: ConfigValidationIssue[] = [];
  const obj = requireObj(issues, 'application', 'application', value);
  if (!obj) return sortIssues(issues);
  validateExactKeys(issues, 'application', 'application', obj, ['serviceName', 'aiAuthorityMode', 'allowedOrigins']);
  requireString(issues, 'application', 'application.serviceName', obj.serviceName, {
    minLength: 10,
    maxLength: 32,
    pattern: SERVICE_NAME_PATTERN,
    forbidWhitespace: true,
  });
  if (obj.aiAuthorityMode === undefined) {
    add(issues, 'application', 'application.aiAuthorityMode', 'MISSING', 'Required aiAuthorityMode is missing.', `Set to "${AiAuthorityLevel.AdvisoryOnly}".`);
  } else if (obj.aiAuthorityMode !== AiAuthorityLevel.AdvisoryOnly) {
    add(issues, 'application', 'application.aiAuthorityMode', 'UNSUPPORTED', 'Unsupported AI authority mode.', `Foundation requires "${AiAuthorityLevel.AdvisoryOnly}".`);
  }
  if (obj.allowedOrigins === undefined) {
    add(issues, 'application', 'application.allowedOrigins', 'MISSING', 'Required allowedOrigins array is missing.', 'Provide an array of valid HTTP/HTTPS origins.');
  } else if (!Array.isArray(obj.allowedOrigins)) {
    add(issues, 'application', 'application.allowedOrigins', 'MALFORMED', 'Expected an array of origins.', 'Provide an array of HTTP/HTTPS origin strings.');
  } else {
    if (obj.allowedOrigins.length > MAX_ORIGINS) {
      add(issues, 'application', 'application.allowedOrigins', 'MALFORMED', `Exceeds max length ${MAX_ORIGINS}.`, `Use at most ${MAX_ORIGINS} origins.`);
    }
    for (let i = 0; i < obj.allowedOrigins.length; i += 1) {
      const originPath = `application.allowedOrigins[${i}]`;
      const entry = obj.allowedOrigins[i];
      if (typeof entry !== 'string' || entry.length === 0 || CONTROL_CHAR_PATTERN.test(entry)) {
        add(issues, 'application', originPath, 'MALFORMED', 'Origin must be a non-empty string without control chars.', 'Provide a valid HTTP/HTTPS origin.');
        continue;
      }
      if (entry === '*') {
        add(issues, 'application', originPath, 'UNSUPPORTED', 'Wildcard "*" origin is forbidden.', 'Specify explicit HTTP/HTTPS origins.');
        continue;
      }
      let parsed: URL;
      try {
        parsed = new URL(entry);
      } catch {
        add(issues, 'application', originPath, 'MALFORMED', 'Origin is not a valid URL.', 'Use an explicit origin like "https://app.example.com".');
        continue;
      }
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        add(issues, 'application', originPath, 'UNSUPPORTED', 'Only http: and https: protocols are supported.', 'Use http: or https:.');
      }
      if (parsed.username !== '' || parsed.password !== '') {
        add(issues, 'application', originPath, 'MALFORMED', 'Embedded URL credentials are forbidden.', 'Remove username/password from origin URL.');
      }
      if (parsed.pathname !== '/' || parsed.search !== '' || parsed.hash !== '') {
        add(issues, 'application', originPath, 'MALFORMED', 'Origin must omit path, query, and hash.', 'Provide scheme, hostname, and optional port only.');
      }
    }
  }
  return sortIssues(issues);
}

export function validateRuntimeConfig(value: unknown): readonly ConfigValidationIssue[] {
  const issues: ConfigValidationIssue[] = [];
  const obj = requireObj(issues, 'runtime', 'runtime', value);
  if (!obj) return sortIssues(issues);
  validateExactKeys(issues, 'runtime', 'runtime', obj, ['role', 'port', 'bootstrapTimeoutMs', 'processIsolation']);

  let validRole: ProcessRole | null = null;
  if (obj.role === undefined) {
    add(issues, 'runtime', 'runtime.role', 'MISSING', 'Required role is missing.', 'Use api, worker, scheduler, or cli.');
  } else if (typeof obj.role !== 'string' || !VALID_ROLES.has(obj.role)) {
    add(issues, 'runtime', 'runtime.role', 'UNSUPPORTED', 'Unsupported process role.', 'Use api, worker, scheduler, or cli.');
  } else {
    validRole = obj.role as ProcessRole;
  }

  if (validRole === 'api') {
    if (obj.port === null) {
      add(issues, 'runtime', 'runtime.port', 'CONFLICT', 'API role requires a TCP port (cannot be null).', 'Provide an integer in [1, 65535].');
    } else {
      requireInt(issues, 'runtime', 'runtime.port', obj.port, 1, 65535);
    }
  } else if (validRole !== null && obj.port !== null) {
    add(issues, 'runtime', 'runtime.port', obj.port === undefined ? 'MISSING' : 'CONFLICT', `Non-API role "${validRole}" must set port to null.`, 'Set runtime.port to null.');
  }

  requireInt(issues, 'runtime', 'runtime.bootstrapTimeoutMs', obj.bootstrapTimeoutMs, MIN_BOOTSTRAP_TIMEOUT_MS, MAX_BOOTSTRAP_TIMEOUT_MS);

  if (obj.processIsolation === undefined) {
    add(issues, 'runtime', 'runtime.processIsolation', 'MISSING', 'Required processIsolation is missing.', 'Set to "single_role".');
  } else if (obj.processIsolation !== 'single_role') {
    add(issues, 'runtime', 'runtime.processIsolation', 'UNSUPPORTED', 'Unsupported processIsolation mode.', 'Set to "single_role".');
  }
  return sortIssues(issues);
}

export function validateInfrastructureConfig(value: unknown): readonly ConfigValidationIssue[] {
  const issues: ConfigValidationIssue[] = [];
  const obj = requireObj(issues, 'infrastructure', 'infrastructure', value);
  if (!obj) return sortIssues(issues);
  validateExactKeys(issues, 'infrastructure', 'infrastructure', obj, ['postgres', 'sqliteOffline']);

  const pg = requireObj(issues, 'infrastructure', 'infrastructure.postgres', obj.postgres);
  if (pg) {
    validateExactKeys(issues, 'infrastructure', 'infrastructure.postgres', pg, [
      'host', 'port', 'database', 'user', 'passwordConfigured', 'ssl', 'isConfigured',
    ]);
    requireString(issues, 'infrastructure', 'infrastructure.postgres.host', pg.host, { minLength: 1, maxLength: 253, forbidWhitespace: true, forbidScheme: true });
    requireInt(issues, 'infrastructure', 'infrastructure.postgres.port', pg.port, 1, 65535);
    const db = requireString(issues, 'infrastructure', 'infrastructure.postgres.database', pg.database, { minLength: 1, maxLength: 63, forbidWhitespace: true, forbidScheme: true });
    const user = requireString(issues, 'infrastructure', 'infrastructure.postgres.user', pg.user, { minLength: 0, maxLength: 63, allowEmpty: true, forbidScheme: true });
    const pwConfigured = requireBool(issues, 'infrastructure', 'infrastructure.postgres.passwordConfigured', pg.passwordConfigured);
    requireBool(issues, 'infrastructure', 'infrastructure.postgres.ssl', pg.ssl);
    const isConfigured = requireBool(issues, 'infrastructure', 'infrastructure.postgres.isConfigured', pg.isConfigured);
    if (isConfigured === true && (user === '' || pwConfigured === false || !db)) {
      add(issues, 'infrastructure', 'infrastructure.postgres.isConfigured', 'CONFLICT', 'isConfigured true conflicts with unset database/user/passwordConfigured.', 'Align credential presence flags.');
    }
    if (isConfigured === false && user !== null && user.length > 0 && pwConfigured === true && db) {
      add(issues, 'infrastructure', 'infrastructure.postgres.isConfigured', 'CONFLICT', 'isConfigured false conflicts with all credential flags set.', 'Align credential presence flags.');
    }
  }

  const sqlite = requireObj(issues, 'infrastructure', 'infrastructure.sqliteOffline', obj.sqliteOffline);
  if (sqlite) {
    validateExactKeys(issues, 'infrastructure', 'infrastructure.sqliteOffline', sqlite, ['filePath']);
    requireString(issues, 'infrastructure', 'infrastructure.sqliteOffline.filePath', sqlite.filePath, { minLength: 1, maxLength: 512, forbidScheme: true });
  }
  return sortIssues(issues);
}

export function validateFeatureConfig(
  value: unknown,
  role?: ProcessRole,
): readonly ConfigValidationIssue[] {
  const issues: ConfigValidationIssue[] = [];
  const obj = requireObj(issues, 'features', 'features', value);
  if (!obj) return sortIssues(issues);
  validateExactKeys(issues, 'features', 'features', obj, [
    'apiServingEnabled', 'workerExecutionEnabled', 'schedulerExecutionEnabled',
    'cliExecutionEnabled', 'liveDatabaseConnected', 'secretsManagerEnabled',
  ]);
  const apiEnabled = requireBool(issues, 'features', 'features.apiServingEnabled', obj.apiServingEnabled);
  if (role && apiEnabled !== null && apiEnabled !== (role === 'api')) {
    add(issues, 'features', 'features.apiServingEnabled', 'CONFLICT', `apiServingEnabled conflicts with role "${role}".`, 'Set true only for the api role.');
  }
  const disabledFlags = [
    'workerExecutionEnabled', 'schedulerExecutionEnabled', 'cliExecutionEnabled',
    'liveDatabaseConnected', 'secretsManagerEnabled',
  ] as const;
  for (const key of disabledFlags) {
    const val = requireBool(issues, 'features', `features.${key}`, obj[key]);
    if (val === true) {
      add(issues, 'features', `features.${key}`, 'UNSUPPORTED', `Capability "${key}" is not implemented.`, `Keep features.${key} set to false.`);
    }
  }
  return sortIssues(issues);
}

export function validateEnvironmentConfig(value: unknown): readonly ConfigValidationIssue[] {
  const issues: ConfigValidationIssue[] = [];
  const obj = requireObj(issues, 'environment', 'environment', value);
  if (!obj) return sortIssues(issues);
  validateExactKeys(issues, 'environment', 'environment', obj, ['nodeEnv', 'isProduction', 'isTest', 'isDevelopment']);

  let validEnv: 'development' | 'test' | 'production' | null = null;
  if (obj.nodeEnv === undefined) {
    add(issues, 'environment', 'environment.nodeEnv', 'MISSING', 'Required nodeEnv is missing.', 'Use development, test, or production.');
  } else if (typeof obj.nodeEnv !== 'string' || !VALID_NODE_ENVS.has(obj.nodeEnv)) {
    add(issues, 'environment', 'environment.nodeEnv', 'UNSUPPORTED', 'Unsupported NODE_ENV value.', 'Use development, test, or production.');
  } else {
    validEnv = obj.nodeEnv as 'development' | 'test' | 'production';
  }
  const isProd = requireBool(issues, 'environment', 'environment.isProduction', obj.isProduction);
  const isTest = requireBool(issues, 'environment', 'environment.isTest', obj.isTest);
  const isDev = requireBool(issues, 'environment', 'environment.isDevelopment', obj.isDevelopment);
  if (validEnv) {
    if (isProd !== null && isProd !== (validEnv === 'production')) {
      add(issues, 'environment', 'environment.isProduction', 'CONFLICT', `isProduction conflicts with "${validEnv}".`, 'Align boolean flags with nodeEnv.');
    }
    if (isTest !== null && isTest !== (validEnv === 'test')) {
      add(issues, 'environment', 'environment.isTest', 'CONFLICT', `isTest conflicts with "${validEnv}".`, 'Align boolean flags with nodeEnv.');
    }
    if (isDev !== null && isDev !== (validEnv === 'development')) {
      add(issues, 'environment', 'environment.isDevelopment', 'CONFLICT', `isDevelopment conflicts with "${validEnv}".`, 'Align boolean flags with nodeEnv.');
    }
  }
  return sortIssues(issues);
}

/**
 * Validates a complete runtime configuration snapshot across all five namespaces,
 * ownership mappings, schema version, and cross-field rules.
 */
export function validateRuntimeConfigurationSnapshot(
  snapshot: unknown,
  options: ValidateConfigurationOptions = {},
): ConfigValidationResult {
  const issues: ConfigValidationIssue[] = [];
  const root = requireObj(issues, 'root', '', snapshot);
  if (!root) {
    return Object.freeze({ ok: false, schemaVersion: CONFIGURATION_SCHEMA_VERSION, issues: sortIssues(issues) });
  }
  validateExactKeys(issues, 'root', '', root, [
    'schemaVersion', 'sourceKind', 'sourceId', 'application',
    'runtime', 'infrastructure', 'features', 'environment', 'ownership',
  ]);
  if (root.schemaVersion === undefined) {
    add(issues, 'root', 'schemaVersion', 'MISSING', 'Required schemaVersion is missing.', `Set to "${CONFIGURATION_SCHEMA_VERSION}".`);
  } else if (root.schemaVersion !== CONFIGURATION_SCHEMA_VERSION) {
    add(issues, 'root', 'schemaVersion', 'UNSUPPORTED', 'Unsupported schemaVersion.', `Use "${CONFIGURATION_SCHEMA_VERSION}".`);
  }
  if (root.sourceKind === undefined) {
    add(issues, 'root', 'sourceKind', 'MISSING', 'Required sourceKind is missing.', 'Use process_env, provided_env, or memory_test.');
  } else if (typeof root.sourceKind !== 'string' || !VALID_SOURCE_KINDS.has(root.sourceKind as ConfigurationSourceKind)) {
    add(issues, 'root', 'sourceKind', 'UNSUPPORTED', 'Unsupported sourceKind.', 'Use process_env, provided_env, or memory_test.');
  }
  requireString(issues, 'root', 'sourceId', root.sourceId, { minLength: 1, maxLength: 128 });

  const runtimeObj = isPlainObject(root.runtime) ? root.runtime : null;
  const declaredRole =
    runtimeObj && typeof runtimeObj.role === 'string' && VALID_ROLES.has(runtimeObj.role)
      ? (runtimeObj.role as ProcessRole)
      : undefined;
  if (options.expectedRole && declaredRole && declaredRole !== options.expectedRole) {
    add(issues, 'runtime', 'runtime.role', 'CONFLICT', `Role "${declaredRole}" conflicts with expected "${options.expectedRole}".`, 'Supply role-matched configuration.');
  }

  issues.push(...validateApplicationConfig(root.application));
  issues.push(...validateRuntimeConfig(root.runtime));
  issues.push(...validateInfrastructureConfig(root.infrastructure));
  issues.push(...validateFeatureConfig(root.features, declaredRole));
  issues.push(...validateEnvironmentConfig(root.environment));

  const appObj = isPlainObject(root.application) ? root.application : null;
  if (declaredRole && appObj && typeof appObj.serviceName === 'string' && appObj.serviceName !== `distrova-${declaredRole}`) {
    add(issues, 'application', 'application.serviceName', 'CONFLICT', `serviceName conflicts with role "${declaredRole}".`, `Set to "distrova-${declaredRole}".`);
  }

  const ownObj = requireObj(issues, 'root', 'ownership', root.ownership);
  if (ownObj) {
    const keys = Object.keys(CONFIGURATION_NAMESPACE_OWNERS) as ConfigurationNamespaceName[];
    validateExactKeys(issues, 'root', 'ownership', ownObj, keys);
    for (const key of keys) {
      if (ownObj[key] === undefined) {
        add(issues, 'root', `ownership.${key}`, 'MISSING', `Missing ownership for "${key}".`, `Set to "${CONFIGURATION_NAMESPACE_OWNERS[key]}".`);
      } else if (ownObj[key] !== CONFIGURATION_NAMESPACE_OWNERS[key]) {
        add(issues, 'root', `ownership.${key}`, 'CONFLICT', `Ownership mismatch for "${key}".`, `Set to "${CONFIGURATION_NAMESPACE_OWNERS[key]}".`);
      }
    }
  }

  const sorted = sortIssues(issues);
  return Object.freeze({ ok: sorted.length === 0, schemaVersion: CONFIGURATION_SCHEMA_VERSION, issues: sorted });
}

export function assertValidRuntimeConfiguration(
  snapshot: unknown,
  options: ValidateConfigurationOptions = {},
): asserts snapshot is RuntimeConfigurationSnapshot {
  const result = validateRuntimeConfigurationSnapshot(snapshot, options);
  if (!result.ok) throw new ConfigurationSchemaError(result.issues, result.schemaVersion);
}

/**
 * Creates a F2.05 RuntimeConfigurationAccessor and immediately validates its
 * snapshot against all F2.06 schemas before returning it to callers.
 */
export function createValidatedRuntimeConfiguration(
  options: CreateRuntimeConfigurationOptions,
): RuntimeConfigurationAccessor {
  const accessor = createRuntimeConfiguration(options);
  assertValidRuntimeConfiguration(accessor.getSnapshot(), { expectedRole: options.role });
  return accessor;
}

/** Extension contract for future F2.07 profiles, F2.08 precedence, and F2.09 versioning. */
export const CONFIGURATION_SCHEMA_EXTENSION: ConfigurationSchemaExtensionContract = Object.freeze({
  schemaVersion: CONFIGURATION_SCHEMA_VERSION,
  supportsProfiles: false,
  supportsPrecedenceLayers: false,
  supportsMigrations: false,
  validate: validateRuntimeConfigurationSnapshot,
});
