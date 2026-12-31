/**
 * DISTROVA F2.08 — Deterministic Configuration Precedence & Resolution Engine.
 *
 * Extends F2.05 configuration source adapters, F2.06 strict schema validation,
 * and F2.07 environment profiles with one authoritative, auditable, deeply
 * immutable precedence policy (`f2.08.v1`).
 *
 * Stop boundary:
 *   - Does NOT implement F2.09 version migrations.
 *   - Does NOT implement F2.11–F2.13 secret storage, provider resolution, or rotation.
 *   - Does NOT implement runtime hot reload.
 *   - Zero direct `process.env` reads, zero global mutable state, zero `Math.random()`.
 */

import type { ProcessRole } from '../runtime/types.ts';
import {
  CONFIGURATION_SCHEMA_VERSION,
  ConfigurationError,
  createRuntimeConfiguration,
  deepFreeze,
  type ConfigurationNamespaceName,
  type ConfigurationSource,
  type ConfigurationSourceKind,
  type RuntimeConfigurationAccessor,
} from './architecture.ts';
import {
  assertValidRuntimeConfiguration,
  redactSensitiveValue,
} from './schema.ts';
import {
  ENVIRONMENT_PROFILE_CONTRACT_VERSION,
  ENVIRONMENT_PROFILES,
  EnvironmentProfileError,
  isSupportedEnvironmentProfile,
  resolveAndValidateEnvironmentProfile,
  resolveEnvironmentIdentity,
  type EnvironmentProfileId,
  type ResolvedEnvironmentProfile,
} from './profiles.ts';

export const CONFIGURATION_PRECEDENCE_POLICY_VERSION = 'f2.08.v1' as const;

export type PrecedenceErrorCode =
  | 'CONFIG_PRECEDENCE_EMPTY_SOURCES'
  | 'CONFIG_PRECEDENCE_VERSION_MISMATCH'
  | 'CONFIG_SOURCE_CONFLICT'
  | 'CONFIG_PROHIBITED_OVERRIDE'
  | 'CONFIG_INVALID_HIGHER_PRIORITY'
  | 'CONFIG_EXPLICIT_NULL_UNSUPPORTED';

export type RejectionReason =
  | 'lower_priority'
  | 'missing'
  | 'same_tier_identical';

export interface SourcePriorityRule {
  readonly kind: ConfigurationSourceKind;
  readonly priority: number;
  readonly description: string;
}

export interface ConfigurationPrecedencePolicy {
  readonly policyVersion: typeof CONFIGURATION_PRECEDENCE_POLICY_VERSION;
  readonly baseSchemaVersion: typeof CONFIGURATION_SCHEMA_VERSION;
  readonly profileContractVersion: typeof ENVIRONMENT_PROFILE_CONTRACT_VERSION;
  readonly sourcePriorities: Readonly<Record<ConfigurationSourceKind, number>>;
  readonly orderedRules: readonly SourcePriorityRule[];
  readonly allowSilentFallbackOnMalformed: false;
  readonly allowSilentFallbackOnProhibited: false;
  readonly allowSameTierConflict: false;
  readonly supportsMigrations: false;
  readonly supportsHotReload: false;
  readonly supportsSecretsManager: false;
}

export interface RejectedSourceRecord {
  readonly sourceId: string;
  readonly sourceKind: ConfigurationSourceKind;
  readonly priority: number;
  readonly reason: RejectionReason;
}

export interface ConfigurationProvenanceEntry {
  readonly key: string;
  readonly namespace: ConfigurationNamespaceName;
  readonly selectedSourceId: string;
  readonly selectedSourceKind: ConfigurationSourceKind;
  readonly selectedPriority: number;
  readonly valueState: 'set' | 'explicit_empty';
  readonly isSensitive: boolean;
  readonly valueSummary: string;
  readonly rejectedSources: readonly RejectedSourceRecord[];
}

export interface ConfigurationResolutionDiagnostics {
  readonly policyVersion: typeof CONFIGURATION_PRECEDENCE_POLICY_VERSION;
  readonly baseSchemaVersion: typeof CONFIGURATION_SCHEMA_VERSION;
  readonly profileContractVersion: typeof ENVIRONMENT_PROFILE_CONTRACT_VERSION;
  readonly environmentProfileId: EnvironmentProfileId;
  readonly role: ProcessRole;
  readonly sourceOrder: readonly {
    readonly sourceId: string;
    readonly kind: ConfigurationSourceKind;
    readonly priority: number;
  }[];
  readonly resolvedKeyCount: number;
  readonly overriddenKeyCount: number;
  readonly sensitiveKeyCount: number;
  readonly provenance: readonly ConfigurationProvenanceEntry[];
}

export interface ResolveWithPrecedenceOptions {
  readonly role: ProcessRole;
  readonly sources: readonly ConfigurationSource[];
  readonly environmentProfile?: EnvironmentProfileId;
  readonly bootstrapTimeoutMs?: number;
  readonly expectedPolicyVersion?: string;
  readonly expectedSchemaVersion?: string;
}

export interface ResolvedConfigurationBundle {
  readonly policyVersion: typeof CONFIGURATION_PRECEDENCE_POLICY_VERSION;
  readonly configuration: RuntimeConfigurationAccessor;
  readonly environmentProfile: ResolvedEnvironmentProfile;
  readonly resolvedEnv: Readonly<Record<string, string | undefined>>;
  readonly provenance: readonly ConfigurationProvenanceEntry[];
  readonly diagnostics: ConfigurationResolutionDiagnostics;
}

export class ConfigurationPrecedenceError extends ConfigurationError {
  readonly precedenceErrorCode: PrecedenceErrorCode;
  readonly policyVersion: typeof CONFIGURATION_PRECEDENCE_POLICY_VERSION;
  readonly sourceIds: readonly string[];

  constructor(
    precedenceErrorCode: PrecedenceErrorCode,
    message: string,
    options: {
      readonly namespace?: ConfigurationNamespaceName;
      readonly configKey?: string;
      readonly sourceIds?: readonly string[];
    } = {},
  ) {
    const baseCode =
      precedenceErrorCode === 'CONFIG_PRECEDENCE_EMPTY_SOURCES'
        ? 'CONFIG_MISSING_REQUIRED'
        : precedenceErrorCode === 'CONFIG_PRECEDENCE_VERSION_MISMATCH'
          ? 'CONFIG_VERSION_MISMATCH'
          : 'CONFIG_INVALID_VALUE';
    super(baseCode, 'VALIDATION', redactSensitiveValue(message), {
      namespace: options.namespace,
      configKey: options.configKey,
    });
    this.name = 'ConfigurationPrecedenceError';
    this.precedenceErrorCode = precedenceErrorCode;
    this.policyVersion = CONFIGURATION_PRECEDENCE_POLICY_VERSION;
    this.sourceIds = Object.freeze([...(options.sourceIds ?? [])].sort());
  }
}

/**
 * Authoritative configuration precedence policy.
 * Higher numeric priority wins regardless of caller array order.
 */
export const CONFIGURATION_PRECEDENCE_POLICY: ConfigurationPrecedencePolicy = deepFreeze({
  policyVersion: CONFIGURATION_PRECEDENCE_POLICY_VERSION,
  baseSchemaVersion: CONFIGURATION_SCHEMA_VERSION,
  profileContractVersion: ENVIRONMENT_PROFILE_CONTRACT_VERSION,
  sourcePriorities: {
    process_env: 100,
    provided_env: 200,
    memory_test: 300,
  },
  orderedRules: [
    {
      kind: 'memory_test',
      priority: 300,
      description: 'Isolated test-only overrides (permitted only in development and test profiles).',
    },
    {
      kind: 'provided_env',
      priority: 200,
      description: 'Explicitly provided configuration snapshot passed to the runtime.',
    },
    {
      kind: 'process_env',
      priority: 100,
      description: 'Baseline process environment snapshot from createProcessEnvSource().',
    },
  ],
  allowSilentFallbackOnMalformed: false,
  allowSilentFallbackOnProhibited: false,
  allowSameTierConflict: false,
  supportsMigrations: false,
  supportsHotReload: false,
  supportsSecretsManager: false,
});

const DANGEROUS_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const SENSITIVE_KEY_PATTERN = /(?:password|secret|token|api[_-]?key|private[_-]?key|dsn|credential)/i;
const STRICT_UINT_PATTERN = /^\d+$/;
const VALID_NODE_ENVS = new Set(['development', 'test', 'production']);
const VALID_ROLES = new Set<ProcessRole>(['api', 'worker', 'scheduler', 'cli']);
const OPTIONAL_EMPTY_KEYS = new Set(['POSTGRES_USER', 'POSTGRES_PASSWORD', 'ALLOWED_ORIGINS']);
const ENVIRONMENT_IDENTITY_KEYS = new Set(['DISTROVA_ENV', 'NODE_ENV']);

const KEY_NAMESPACE_MAP: Readonly<Record<string, ConfigurationNamespaceName>> = Object.freeze({
  NODE_ENV: 'environment',
  DISTROVA_ENV: 'environment',
  PORT: 'runtime',
  ALLOWED_ORIGINS: 'application',
  AI_AUTHORITY_MODE: 'application',
  POSTGRES_HOST: 'infrastructure',
  POSTGRES_PORT: 'infrastructure',
  POSTGRES_DB: 'infrastructure',
  POSTGRES_USER: 'infrastructure',
  POSTGRES_PASSWORD: 'infrastructure',
  POSTGRES_SSL: 'infrastructure',
  SQLITE_OFFLINE_PATH: 'infrastructure',
  TEST_OVERRIDE: 'features',
  DEV_BYPASS_AUTH: 'features',
  ALLOW_INSECURE_TLS: 'features',
  DEBUG_MODE: 'features',
  MOCK_DB: 'features',
  DISTROVA_DEV_TOOLS: 'features',
  DISTROVA_ALLOW_PROD_TARGET: 'features',
  NODE_TLS_REJECT_UNAUTHORIZED: 'runtime',
});

export function resolveConfigKeyNamespace(key: string): ConfigurationNamespaceName {
  return KEY_NAMESPACE_MAP[key] ?? 'application';
}

/**
 * Pure adapter creating a `provided_env` ConfigurationSource compatible with F2.05.
 */
export function createProvidedConfigSource(
  sourceId: string,
  values: Readonly<Record<string, string | undefined>>,
): ConfigurationSource {
  if (typeof sourceId !== 'string' || !sourceId.trim()) {
    throw new ConfigurationError(
      'CONFIG_INVALID_SOURCE',
      'VALIDATION',
      'Provided configuration sourceId must be a non-empty string.',
    );
  }
  const snapshot: Record<string, string | undefined> = {};
  for (const key of Object.getOwnPropertyNames(values)) {
    if (DANGEROUS_KEYS.has(key)) {
      throw new ConfigurationPrecedenceError(
        'CONFIG_INVALID_HIGHER_PRIORITY',
        `Forbidden prototype-pollution key "${key}" rejected in source "${sourceId.trim()}".`,
        { configKey: key, sourceIds: [sourceId.trim()] },
      );
    }
    snapshot[key] = values[key];
  }
  const frozen = Object.freeze(snapshot);
  return Object.freeze({
    sourceId: sourceId.trim(),
    kind: 'provided_env' as const,
    read: () => frozen,
  });
}

function getSourcePriority(kind: ConfigurationSourceKind): number {
  const priority = CONFIGURATION_PRECEDENCE_POLICY.sourcePriorities[kind];
  if (typeof priority !== 'number') {
    throw new ConfigurationError(
      'CONFIG_INVALID_SOURCE',
      'VALIDATION',
      `Unsupported configuration source kind "${String(kind)}".`,
    );
  }
  return priority;
}

function isSensitiveKey(key: string): boolean {
  return SENSITIVE_KEY_PATTERN.test(key);
}

function summarizeValue(key: string, value: string): string {
  if (isSensitiveKey(key)) return '[REDACTED]';
  if (value.length === 0) return '<empty>';
  return redactSensitiveValue(value).slice(0, 120);
}

function validateKnownKeyValue(key: string, value: string, sourceId: string): void {
  const ns = resolveConfigKeyNamespace(key);
  if (value.trim().length === 0 && !OPTIONAL_EMPTY_KEYS.has(key)) {
    throw new ConfigurationPrecedenceError(
      'CONFIG_INVALID_HIGHER_PRIORITY',
      `Empty value for "${key}" from source "${sourceId}" cannot silently fall back.`,
      { namespace: ns, configKey: key, sourceIds: [sourceId] },
    );
  }
  if (/[\x00-\x1f\x7f]/.test(value)) {
    throw new ConfigurationPrecedenceError(
      'CONFIG_INVALID_HIGHER_PRIORITY',
      `Control characters rejected for "${key}" from source "${sourceId}".`,
      { namespace: ns, configKey: key, sourceIds: [sourceId] },
    );
  }
  if (key === 'NODE_ENV' && !VALID_NODE_ENVS.has(value.trim())) {
    throw new ConfigurationPrecedenceError(
      'CONFIG_INVALID_HIGHER_PRIORITY',
      `Malformed NODE_ENV value from source "${sourceId}".`,
      { namespace: 'environment', configKey: key, sourceIds: [sourceId] },
    );
  }
  if (key === 'DISTROVA_ENV' && !isSupportedEnvironmentProfile(value.trim())) {
    throw new ConfigurationPrecedenceError(
      'CONFIG_INVALID_HIGHER_PRIORITY',
      `Unsupported DISTROVA_ENV value from source "${sourceId}".`,
      { namespace: 'environment', configKey: key, sourceIds: [sourceId] },
    );
  }
  if (key === 'PORT' || key === 'POSTGRES_PORT') {
    const trimmed = value.trim();
    const num = Number.parseInt(trimmed, 10);
    if (!STRICT_UINT_PATTERN.test(trimmed) || !Number.isInteger(num) || num < 1 || num > 65535) {
      throw new ConfigurationPrecedenceError(
        'CONFIG_INVALID_HIGHER_PRIORITY',
        `Malformed port value for "${key}" from source "${sourceId}" (must be integer 1..65535).`,
        { namespace: ns, configKey: key, sourceIds: [sourceId] },
      );
    }
  }
  if (key === 'POSTGRES_SSL') {
    const norm = value.trim().toLowerCase();
    if (norm !== 'true' && norm !== 'false' && norm !== '1' && norm !== '0') {
      throw new ConfigurationPrecedenceError(
        'CONFIG_INVALID_HIGHER_PRIORITY',
        `Malformed boolean value for "${key}" from source "${sourceId}".`,
        { namespace: 'infrastructure', configKey: key, sourceIds: [sourceId] },
      );
    }
  }
  if (key === 'POSTGRES_HOST' && (/\s/.test(value.trim()) || value.includes('://'))) {
    throw new ConfigurationPrecedenceError(
      'CONFIG_INVALID_HIGHER_PRIORITY',
      `Malformed POSTGRES_HOST value from source "${sourceId}" (must omit whitespace and URL schemes).`,
      { namespace: 'infrastructure', configKey: key, sourceIds: [sourceId] },
    );
  }
  if (key === 'SQLITE_OFFLINE_PATH' && value.includes('://')) {
    throw new ConfigurationPrecedenceError(
      'CONFIG_INVALID_HIGHER_PRIORITY',
      `Malformed SQLITE_OFFLINE_PATH value from source "${sourceId}" (must omit URL schemes).`,
      { namespace: 'infrastructure', configKey: key, sourceIds: [sourceId] },
    );
  }
  if (key === 'ALLOWED_ORIGINS' && value.trim().length > 0) {
    for (const part of value.split(',')) {
      const trimmed = part.trim();
      if (trimmed === '*') {
        throw new ConfigurationPrecedenceError(
          'CONFIG_PROHIBITED_OVERRIDE',
          `Wildcard "*" ALLOWED_ORIGINS override rejected from source "${sourceId}".`,
          { namespace: 'application', configKey: key, sourceIds: [sourceId] },
        );
      }
      if (trimmed.length === 0) continue;
      let parsed: URL;
      try {
        parsed = new URL(trimmed);
      } catch {
        throw new ConfigurationPrecedenceError(
          'CONFIG_INVALID_HIGHER_PRIORITY',
          `Malformed ALLOWED_ORIGINS entry from source "${sourceId}".`,
          { namespace: 'application', configKey: key, sourceIds: [sourceId] },
        );
      }
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        throw new ConfigurationPrecedenceError(
          'CONFIG_INVALID_HIGHER_PRIORITY',
          `Unsupported ALLOWED_ORIGINS protocol from source "${sourceId}".`,
          { namespace: 'application', configKey: key, sourceIds: [sourceId] },
        );
      }
    }
  }
}

interface NormalizedSource {
  readonly sourceId: string;
  readonly kind: ConfigurationSourceKind;
  readonly priority: number;
  readonly values: Readonly<Record<string, string | undefined>>;
}

function normalizeAndValidateSources(
  sources: readonly ConfigurationSource[],
): readonly NormalizedSource[] {
  if (!Array.isArray(sources) || sources.length === 0) {
    throw new ConfigurationPrecedenceError(
      'CONFIG_PRECEDENCE_EMPTY_SOURCES',
      'At least one configuration source is required for precedence resolution.',
    );
  }

  const seenIds = new Set<string>();
  const normalized: NormalizedSource[] = [];

  for (const src of sources) {
    if (!src || typeof src.sourceId !== 'string' || !src.sourceId.trim() || typeof src.read !== 'function') {
      throw new ConfigurationError(
        'CONFIG_INVALID_SOURCE',
        'VALIDATION',
        'Invalid configuration source: missing sourceId or read().',
      );
    }
    const id = src.sourceId.trim();
    if (seenIds.has(id)) {
      throw new ConfigurationPrecedenceError(
        'CONFIG_SOURCE_CONFLICT',
        `Duplicate configuration sourceId "${id}" rejected.`,
        { sourceIds: [id] },
      );
    }
    seenIds.add(id);

    const priority = getSourcePriority(src.kind);
    const raw = src.read();
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new ConfigurationError(
        'CONFIG_INVALID_SOURCE',
        'VALIDATION',
        `Configuration source "${id}" must return a plain object.`,
      );
    }

    const copied: Record<string, string | undefined> = {};
    for (const key of Object.getOwnPropertyNames(raw)) {
      if (DANGEROUS_KEYS.has(key)) {
        throw new ConfigurationPrecedenceError(
          'CONFIG_INVALID_HIGHER_PRIORITY',
          `Forbidden prototype-pollution key "${key}" rejected in source "${id}".`,
          { configKey: key, sourceIds: [id] },
        );
      }
      const val = (raw as Readonly<Record<string, unknown>>)[key];
      if (val === null) {
        throw new ConfigurationPrecedenceError(
          'CONFIG_EXPLICIT_NULL_UNSUPPORTED',
          `Explicit null value for "${key}" from source "${id}" is unsupported (no silent fallback).`,
          { namespace: resolveConfigKeyNamespace(key), configKey: key, sourceIds: [id] },
        );
      }
      if (val !== undefined && typeof val !== 'string') {
        throw new ConfigurationPrecedenceError(
          'CONFIG_INVALID_HIGHER_PRIORITY',
          `Non-string value for "${key}" from source "${id}" is malformed.`,
          { namespace: resolveConfigKeyNamespace(key), configKey: key, sourceIds: [id] },
        );
      }
      if (val !== undefined) {
        validateKnownKeyValue(key, val, id);
      }
      copied[key] = val;
    }

    normalized.push({
      sourceId: id,
      kind: src.kind,
      priority,
      values: Object.freeze(copied),
    });
  }

  // Deterministic order: highest priority first, then lexicographical sourceId
  normalized.sort((a, b) => b.priority - a.priority || a.sourceId.localeCompare(b.sourceId));
  return Object.freeze(normalized);
}

/**
 * Resolves configuration deterministically across supported F2.05 sources,
 * enforces F2.06 schema validation and F2.07 environment profile isolation,
 * and returns redacted source provenance plus a deeply frozen bundle.
 */
export function resolveRuntimeConfigurationWithPrecedence(
  options: ResolveWithPrecedenceOptions,
): ResolvedConfigurationBundle {
  const {
    role,
    sources,
    environmentProfile: explicitProfile,
    bootstrapTimeoutMs = 10_000,
    expectedPolicyVersion = CONFIGURATION_PRECEDENCE_POLICY_VERSION,
    expectedSchemaVersion = CONFIGURATION_SCHEMA_VERSION,
  } = options;

  if (!VALID_ROLES.has(role)) {
    throw new ConfigurationError(
      'CONFIG_INVALID_ROLE',
      'VALIDATION',
      `Unsupported process role "${String(role)}".`,
      { namespace: 'runtime', configKey: 'role' },
    );
  }
  if (expectedPolicyVersion !== CONFIGURATION_PRECEDENCE_POLICY_VERSION) {
    throw new ConfigurationPrecedenceError(
      'CONFIG_PRECEDENCE_VERSION_MISMATCH',
      `Unsupported precedence policy version "${expectedPolicyVersion}". Expected "${CONFIGURATION_PRECEDENCE_POLICY_VERSION}".`,
    );
  }
  if (expectedSchemaVersion !== CONFIGURATION_SCHEMA_VERSION) {
    throw new ConfigurationError(
      'CONFIG_VERSION_MISMATCH',
      'VALIDATION',
      `Unsupported configuration schema version "${expectedSchemaVersion}". Expected "${CONFIGURATION_SCHEMA_VERSION}".`,
    );
  }

  const orderedSources = normalizeAndValidateSources(sources);

  // Collect union of all defined keys in deterministic sorted order
  const keySet = new Set<string>();
  for (const src of orderedSources) {
    for (const key of Object.keys(src.values)) {
      if (src.values[key] !== undefined) keySet.add(key);
    }
  }
  const allKeys = [...keySet].sort();

  // Check cross-source conflicts on environment identity keys BEFORE picking winner
  for (const idKey of ENVIRONMENT_IDENTITY_KEYS) {
    const distinct = new Map<string, string>();
    for (const src of orderedSources) {
      const val = src.values[idKey];
      if (val !== undefined) {
        const trimmed = val.trim();
        if (!distinct.has(trimmed)) {
          distinct.set(trimmed, src.sourceId);
        }
      }
    }
    if (distinct.size > 1) {
      throw new ConfigurationPrecedenceError(
        'CONFIG_SOURCE_CONFLICT',
        `Conflicting "${idKey}" values across configuration sources cannot be overridden silently.`,
        {
          namespace: 'environment',
          configKey: idKey,
          sourceIds: [...distinct.values()],
        },
      );
    }
  }

  const mergedRaw: Record<string, string | undefined> = {};
  const provenance: ConfigurationProvenanceEntry[] = [];
  let overriddenKeyCount = 0;
  let sensitiveKeyCount = 0;

  for (const key of allKeys) {
    const present = orderedSources.filter((s) => s.values[key] !== undefined);
    const highestPriority = present[0].priority;
    const sameTopTier = present.filter((s) => s.priority === highestPriority);

    if (sameTopTier.length > 1) {
      const firstVal = sameTopTier[0].values[key]!;
      const conflict = sameTopTier.find((s) => s.values[key] !== firstVal);
      if (conflict) {
        throw new ConfigurationPrecedenceError(
          'CONFIG_SOURCE_CONFLICT',
          `Same-priority conflict for "${key}" between sources "${sameTopTier[0].sourceId}" and "${conflict.sourceId}".`,
          {
            namespace: resolveConfigKeyNamespace(key),
            configKey: key,
            sourceIds: sameTopTier.map((s) => s.sourceId),
          },
        );
      }
    }

    const winner = present[0];
    const value = winner.values[key]!;
    mergedRaw[key] = value;

    const rejected: RejectedSourceRecord[] = [];
    for (const src of orderedSources) {
      if (src.sourceId === winner.sourceId) continue;
      if (src.values[key] === undefined) {
        rejected.push({
          sourceId: src.sourceId,
          sourceKind: src.kind,
          priority: src.priority,
          reason: 'missing',
        });
      } else if (src.priority === winner.priority) {
        rejected.push({
          sourceId: src.sourceId,
          sourceKind: src.kind,
          priority: src.priority,
          reason: 'same_tier_identical',
        });
      } else {
        rejected.push({
          sourceId: src.sourceId,
          sourceKind: src.kind,
          priority: src.priority,
          reason: 'lower_priority',
        });
      }
    }

    const hasLowerOverride = rejected.some((r) => r.reason === 'lower_priority');
    if (hasLowerOverride) overriddenKeyCount += 1;
    const sensitive = isSensitiveKey(key);
    if (sensitive) sensitiveKeyCount += 1;

    provenance.push({
      key,
      namespace: resolveConfigKeyNamespace(key),
      selectedSourceId: winner.sourceId,
      selectedSourceKind: winner.kind,
      selectedPriority: winner.priority,
      valueState: value.length === 0 ? 'explicit_empty' : 'set',
      isSensitive: sensitive,
      valueSummary: summarizeValue(key, value),
      rejectedSources: rejected,
    });
  }

  // Enforce strict environment identity resolution (no silent fallback)
  const identity = resolveEnvironmentIdentity({
    explicitProfile,
    rawEnv: mergedRaw,
  });
  const profileDef = ENVIRONMENT_PROFILES[identity.profileId];

  // Block prohibited source kinds (e.g., memory_test in staging/production) before creating accessor
  for (const src of orderedSources) {
    if (!profileDef.allowedSourceKinds.includes(src.kind)) {
      throw new ConfigurationPrecedenceError(
        'CONFIG_PROHIBITED_OVERRIDE',
        `Configuration source "${src.sourceId}" of kind "${src.kind}" is forbidden in profile "${identity.profileId}".`,
        {
          namespace: 'environment',
          configKey: 'sourceKind',
          sourceIds: [src.sourceId],
        },
      );
    }
  }

  const combinedSourceId = `precedence:${orderedSources.map((s) => s.sourceId).join('>')}`;
  const mergedSource: ConfigurationSource = Object.freeze({
    sourceId: combinedSourceId,
    kind: orderedSources[0].kind,
    read: () => Object.freeze({ ...mergedRaw }),
  });

  const configuration = createRuntimeConfiguration({
    role,
    source: mergedSource,
    bootstrapTimeoutMs,
    expectedSchemaVersion,
  });

  // F2.06 strict schema validation
  assertValidRuntimeConfiguration(configuration.getSnapshot(), { expectedRole: role });

  // F2.07 strict environment profile isolation validation
  let resolvedProfile: ResolvedEnvironmentProfile;
  try {
    resolvedProfile = resolveAndValidateEnvironmentProfile(configuration.getSnapshot(), {
      explicitProfile: identity.profileId,
      rawEnv: mergedRaw,
      expectedRole: role,
    });
  } catch (err) {
    if (err instanceof EnvironmentProfileError) {
      throw err;
    }
    throw err;
  }

  const diagnostics: ConfigurationResolutionDiagnostics = deepFreeze({
    policyVersion: CONFIGURATION_PRECEDENCE_POLICY_VERSION,
    baseSchemaVersion: CONFIGURATION_SCHEMA_VERSION,
    profileContractVersion: ENVIRONMENT_PROFILE_CONTRACT_VERSION,
    environmentProfileId: resolvedProfile.id,
    role,
    sourceOrder: orderedSources.map((s) => ({
      sourceId: s.sourceId,
      kind: s.kind,
      priority: s.priority,
    })),
    resolvedKeyCount: provenance.length,
    overriddenKeyCount,
    sensitiveKeyCount,
    provenance,
  });

  return Object.freeze({
    policyVersion: CONFIGURATION_PRECEDENCE_POLICY_VERSION,
    configuration,
    environmentProfile: resolvedProfile,
    resolvedEnv: Object.freeze({ ...mergedRaw }),
    provenance: diagnostics.provenance,
    diagnostics,
  });
}
