/**
 * DISTROVA F2.09 — Configuration Versioning, Compatibility & Evolution Contracts.
 *
 * Establishes one authoritative configuration version registry integrating:
 *   - F2.05 schema contract marker (`f2.05.v1`)
 *   - F2.07 environment profile contract marker (`f2.07.v1`)
 *   - F2.08 precedence policy marker (`f2.08.v1`)
 *
 * Enforces deterministic handling for missing, malformed, ambiguous, older,
 * current, and future versions without automatic/silent migrations, speculative
 * migration steps, hot reload, or secrets-provider implementation.
 */

import type { ProcessRole } from '../runtime/types.ts';
import {
  CONFIGURATION_NAMESPACE_OWNERS,
  CONFIGURATION_SCHEMA_VERSION,
  ConfigurationError,
  deepFreeze,
  type ConfigurationNamespaceName,
  type ConfigurationSourceKind,
  type RuntimeConfigurationSnapshot,
} from './architecture.ts';
import {
  assertValidRuntimeConfiguration,
  redactSensitiveValue,
} from './schema.ts';
import {
  ENVIRONMENT_PROFILE_CONTRACT_VERSION,
  ENVIRONMENT_PROFILES,
  isSupportedEnvironmentProfile,
  SUPPORTED_ENVIRONMENT_PROFILES,
  type EnvironmentProfileId,
} from './profiles.ts';
import {
  CONFIGURATION_PRECEDENCE_POLICY_VERSION,
  resolveConfigKeyNamespace,
} from './precedence.ts';

export const CONFIGURATION_VERSION_REGISTRY_VERSION = 'f2.09.v1' as const;

export type ConfigurationLifecycleState = 'active' | 'deprecated' | 'removed';

export type VersionErrorCode =
  | 'CONFIG_VERSION_MISSING'
  | 'CONFIG_VERSION_MALFORMED'
  | 'CONFIG_VERSION_AMBIGUOUS'
  | 'CONFIG_VERSION_UNSUPPORTED_OLDER'
  | 'CONFIG_VERSION_UNSUPPORTED_FUTURE'
  | 'CONFIG_VERSION_INCOMPATIBLE'
  | 'CONFIG_VERSION_REMOVED'
  | 'CONFIG_MIGRATION_NOT_ALLOWED'
  | 'CONFIG_MIGRATION_NOT_FOUND';

export interface ParsedConfigurationVersion {
  readonly raw: string;
  readonly phase: number;
  readonly task: number;
  readonly revision: number;
}

export interface NamespaceVersionEntry {
  readonly namespace: ConfigurationNamespaceName;
  readonly version: typeof CONFIGURATION_SCHEMA_VERSION;
  readonly ownerId: string;
  readonly lifecycleState: ConfigurationLifecycleState;
  readonly minimumCompatibleVersion: typeof CONFIGURATION_SCHEMA_VERSION;
  readonly maximumCompatibleVersion: typeof CONFIGURATION_SCHEMA_VERSION;
}

export interface DeprecationEntry {
  readonly key: string;
  readonly namespace: ConfigurationNamespaceName;
  readonly lifecycleState: Exclude<ConfigurationLifecycleState, 'active'>;
  readonly deprecatedInVersion: string;
  readonly plannedRemovalVersion: string;
  readonly replacement: string | null;
  readonly rationale: string;
}

export interface DeprecationPolicy {
  readonly policyVersion: typeof CONFIGURATION_VERSION_REGISTRY_VERSION;
  readonly minimumNoticeVersions: number;
  readonly requireReplacementOrRationale: true;
  readonly allowSilentRemoval: false;
  readonly allowImplicitUpgrade: false;
  readonly entries: readonly DeprecationEntry[];
}

export interface ConfigurationCompatibilityMatrix {
  readonly schemaVersion: typeof CONFIGURATION_SCHEMA_VERSION;
  readonly minimumSupportedSchemaVersion: typeof CONFIGURATION_SCHEMA_VERSION;
  readonly maximumSupportedSchemaVersion: typeof CONFIGURATION_SCHEMA_VERSION;
  readonly profileContractVersion: typeof ENVIRONMENT_PROFILE_CONTRACT_VERSION;
  readonly precedencePolicyVersion: typeof CONFIGURATION_PRECEDENCE_POLICY_VERSION;
  readonly supportedEnvironmentProfiles: readonly EnvironmentProfileId[];
  readonly supportedRoles: readonly ProcessRole[];
}

export interface ConfigurationVersionRegistry {
  readonly registryVersion: typeof CONFIGURATION_VERSION_REGISTRY_VERSION;
  readonly currentSchemaVersion: typeof CONFIGURATION_SCHEMA_VERSION;
  readonly profileContractVersion: typeof ENVIRONMENT_PROFILE_CONTRACT_VERSION;
  readonly precedencePolicyVersion: typeof CONFIGURATION_PRECEDENCE_POLICY_VERSION;
  readonly namespaces: Readonly<Record<ConfigurationNamespaceName, NamespaceVersionEntry>>;
  readonly compatibility: ConfigurationCompatibilityMatrix;
  readonly deprecationPolicy: DeprecationPolicy;
  readonly supportsAutomaticMigrations: false;
  readonly registeredMigrationCount: number;
  readonly supportsHotReload: false;
  readonly supportsSecretsManager: false;
}

export interface ConfigurationMigrationStep {
  readonly fromVersion: string;
  readonly toVersion: string;
  readonly namespace: ConfigurationNamespaceName | 'root';
  readonly description: string;
  readonly isLossless: boolean;
  readonly migrate: (input: Readonly<Record<string, unknown>>) => Readonly<Record<string, unknown>>;
}

export interface MigrationTraceEntry {
  readonly fromVersion: string;
  readonly toVersion: string;
  readonly namespace: ConfigurationNamespaceName | 'root';
  readonly description: string;
  readonly isLossless: boolean;
}

export interface ExplicitMigrationResult {
  readonly fromVersion: string;
  readonly toVersion: string;
  readonly sourceId: string;
  readonly sourceKind: ConfigurationSourceKind;
  readonly migratedPayload: Readonly<Record<string, unknown>>;
  readonly appliedSteps: readonly MigrationTraceEntry[];
  readonly automaticMigration: false;
}

export interface CompatibilityCheckInput {
  readonly schemaVersion?: string;
  readonly declaredSchemaVersion?: string;
  readonly profileContractVersion?: string;
  readonly precedencePolicyVersion?: string;
  readonly environmentProfileId?: string;
  readonly role?: ProcessRole;
  readonly namespaceVersions?: Partial<Readonly<Record<ConfigurationNamespaceName, string>>>;
}

export interface VersionCompatibilityReport {
  readonly ok: true;
  readonly registryVersion: typeof CONFIGURATION_VERSION_REGISTRY_VERSION;
  readonly schemaVersion: typeof CONFIGURATION_SCHEMA_VERSION;
  readonly profileContractVersion: typeof ENVIRONMENT_PROFILE_CONTRACT_VERSION;
  readonly precedencePolicyVersion: typeof CONFIGURATION_PRECEDENCE_POLICY_VERSION;
  readonly environmentProfileId?: EnvironmentProfileId;
  readonly role?: ProcessRole;
  readonly direction: 'current';
  readonly deprecationWarnings: readonly string[];
}

export interface VersionedConfigurationAssessment {
  readonly registryVersion: typeof CONFIGURATION_VERSION_REGISTRY_VERSION;
  readonly schemaVersion: typeof CONFIGURATION_SCHEMA_VERSION;
  readonly profileContractVersion: typeof ENVIRONMENT_PROFILE_CONTRACT_VERSION;
  readonly precedencePolicyVersion: typeof CONFIGURATION_PRECEDENCE_POLICY_VERSION;
  readonly environmentProfileId: EnvironmentProfileId;
  readonly role: ProcessRole;
  readonly sourceId: string;
  readonly sourceKind: ConfigurationSourceKind;
  readonly compatibility: VersionCompatibilityReport;
  readonly migrationTrace: readonly MigrationTraceEntry[];
  readonly immutable: true;
}

export class ConfigurationVersionError extends ConfigurationError {
  readonly versionErrorCode: VersionErrorCode;
  readonly registryVersion: typeof CONFIGURATION_VERSION_REGISTRY_VERSION;
  readonly observedVersion?: string;
  readonly expectedVersion?: string;

  constructor(
    versionErrorCode: VersionErrorCode,
    message: string,
    options: {
      readonly namespace?: ConfigurationNamespaceName;
      readonly configKey?: string;
      readonly observedVersion?: string;
      readonly expectedVersion?: string;
    } = {},
  ) {
    const baseCode =
      versionErrorCode === 'CONFIG_VERSION_MISSING'
        ? 'CONFIG_MISSING_REQUIRED'
        : versionErrorCode === 'CONFIG_VERSION_MALFORMED'
          ? 'CONFIG_INVALID_VALUE'
          : 'CONFIG_VERSION_MISMATCH';
    super(baseCode, 'VALIDATION', redactSensitiveValue(message), {
      namespace: options.namespace,
      configKey: options.configKey ?? 'schemaVersion',
    });
    this.name = 'ConfigurationVersionError';
    this.versionErrorCode = versionErrorCode;
    this.registryVersion = CONFIGURATION_VERSION_REGISTRY_VERSION;
    this.observedVersion = options.observedVersion ? redactSensitiveValue(options.observedVersion) : undefined;
    this.expectedVersion = options.expectedVersion;
  }
}

const CANONICAL_VERSION_PATTERN = /^f(\d+)\.(\d{2})\.v([1-9]\d*)$/;
const ALL_NAMESPACES: readonly ConfigurationNamespaceName[] = Object.freeze([
  'application',
  'runtime',
  'infrastructure',
  'features',
  'environment',
]);
const ALL_ROLES: readonly ProcessRole[] = Object.freeze(['api', 'worker', 'scheduler', 'cli']);

/**
 * Explicitly empty migration list: no speculative migrations exist until
 * a real version transition occurs.
 */
export const REGISTERED_CONFIGURATION_MIGRATIONS: readonly ConfigurationMigrationStep[] = Object.freeze([]);

/**
 * Authoritative, deeply frozen configuration deprecation policy.
 */
export const CONFIGURATION_DEPRECATION_POLICY: DeprecationPolicy = deepFreeze({
  policyVersion: CONFIGURATION_VERSION_REGISTRY_VERSION,
  minimumNoticeVersions: 1,
  requireReplacementOrRationale: true,
  allowSilentRemoval: false,
  allowImplicitUpgrade: false,
  entries: [],
});

/**
 * Single authoritative version registry covering all five F2.05 namespaces
 * and integrating F2.05, F2.07, and F2.08 contract markers.
 */
export const CONFIGURATION_VERSION_REGISTRY: ConfigurationVersionRegistry = deepFreeze({
  registryVersion: CONFIGURATION_VERSION_REGISTRY_VERSION,
  currentSchemaVersion: CONFIGURATION_SCHEMA_VERSION,
  profileContractVersion: ENVIRONMENT_PROFILE_CONTRACT_VERSION,
  precedencePolicyVersion: CONFIGURATION_PRECEDENCE_POLICY_VERSION,
  namespaces: {
    application: {
      namespace: 'application',
      version: CONFIGURATION_SCHEMA_VERSION,
      ownerId: CONFIGURATION_NAMESPACE_OWNERS.application,
      lifecycleState: 'active',
      minimumCompatibleVersion: CONFIGURATION_SCHEMA_VERSION,
      maximumCompatibleVersion: CONFIGURATION_SCHEMA_VERSION,
    },
    runtime: {
      namespace: 'runtime',
      version: CONFIGURATION_SCHEMA_VERSION,
      ownerId: CONFIGURATION_NAMESPACE_OWNERS.runtime,
      lifecycleState: 'active',
      minimumCompatibleVersion: CONFIGURATION_SCHEMA_VERSION,
      maximumCompatibleVersion: CONFIGURATION_SCHEMA_VERSION,
    },
    infrastructure: {
      namespace: 'infrastructure',
      version: CONFIGURATION_SCHEMA_VERSION,
      ownerId: CONFIGURATION_NAMESPACE_OWNERS.infrastructure,
      lifecycleState: 'active',
      minimumCompatibleVersion: CONFIGURATION_SCHEMA_VERSION,
      maximumCompatibleVersion: CONFIGURATION_SCHEMA_VERSION,
    },
    features: {
      namespace: 'features',
      version: CONFIGURATION_SCHEMA_VERSION,
      ownerId: CONFIGURATION_NAMESPACE_OWNERS.features,
      lifecycleState: 'active',
      minimumCompatibleVersion: CONFIGURATION_SCHEMA_VERSION,
      maximumCompatibleVersion: CONFIGURATION_SCHEMA_VERSION,
    },
    environment: {
      namespace: 'environment',
      version: CONFIGURATION_SCHEMA_VERSION,
      ownerId: CONFIGURATION_NAMESPACE_OWNERS.environment,
      lifecycleState: 'active',
      minimumCompatibleVersion: CONFIGURATION_SCHEMA_VERSION,
      maximumCompatibleVersion: CONFIGURATION_SCHEMA_VERSION,
    },
  },
  compatibility: {
    schemaVersion: CONFIGURATION_SCHEMA_VERSION,
    minimumSupportedSchemaVersion: CONFIGURATION_SCHEMA_VERSION,
    maximumSupportedSchemaVersion: CONFIGURATION_SCHEMA_VERSION,
    profileContractVersion: ENVIRONMENT_PROFILE_CONTRACT_VERSION,
    precedencePolicyVersion: CONFIGURATION_PRECEDENCE_POLICY_VERSION,
    supportedEnvironmentProfiles: [...SUPPORTED_ENVIRONMENT_PROFILES],
    supportedRoles: [...ALL_ROLES],
  },
  deprecationPolicy: CONFIGURATION_DEPRECATION_POLICY,
  supportsAutomaticMigrations: false,
  registeredMigrationCount: 0,
  supportsHotReload: false,
  supportsSecretsManager: false,
});

/**
 * Strictly parses a canonical DISTROVA configuration version (`f<phase>.<task>.v<rev>`).
 */
export function parseConfigurationVersion(raw: unknown, fieldName = 'schemaVersion'): ParsedConfigurationVersion {
  if (raw === undefined || raw === null) {
    throw new ConfigurationVersionError(
      'CONFIG_VERSION_MISSING',
      `Missing required version metadata for "${fieldName}".`,
      { configKey: fieldName },
    );
  }
  if (typeof raw !== 'string') {
    throw new ConfigurationVersionError(
      'CONFIG_VERSION_MALFORMED',
      `Version metadata for "${fieldName}" must be a string.`,
      { configKey: fieldName },
    );
  }
  if (raw.trim().length === 0) {
    throw new ConfigurationVersionError(
      'CONFIG_VERSION_MISSING',
      `Version metadata for "${fieldName}" must not be empty.`,
      { configKey: fieldName },
    );
  }
  const match = CANONICAL_VERSION_PATTERN.exec(raw);
  if (!match) {
    throw new ConfigurationVersionError(
      'CONFIG_VERSION_MALFORMED',
      `Malformed version "${raw}" for "${fieldName}". Expected format "f<phase>.<task>.v<rev>".`,
      { configKey: fieldName, observedVersion: raw },
    );
  }
  return Object.freeze({
    raw,
    phase: Number.parseInt(match[1], 10),
    task: Number.parseInt(match[2], 10),
    revision: Number.parseInt(match[3], 10),
  });
}

/** Numerically compares two canonical configuration versions (-1, 0, or 1). */
export function compareConfigurationVersions(a: string, b: string): -1 | 0 | 1 {
  const pa = parseConfigurationVersion(a, 'versionA');
  const pb = parseConfigurationVersion(b, 'versionB');
  if (pa.phase !== pb.phase) return pa.phase < pb.phase ? -1 : 1;
  if (pa.task !== pb.task) return pa.task < pb.task ? -1 : 1;
  if (pa.revision !== pb.revision) return pa.revision < pb.revision ? -1 : 1;
  return 0;
}

/**
 * Evaluates configuration field keys against a deprecation policy.
 * Rejects `removed` keys fail-closed and returns redacted warnings for `deprecated` keys.
 */
export function evaluateFieldDeprecations(
  keys: readonly string[],
  policy: DeprecationPolicy = CONFIGURATION_DEPRECATION_POLICY,
): readonly string[] {
  const warnings: string[] = [];
  const byKey = new Map<string, DeprecationEntry>();
  for (const entry of policy.entries) {
    byKey.set(entry.key, entry);
  }
  const sortedKeys = [...new Set(keys)].sort();
  for (const key of sortedKeys) {
    const entry = byKey.get(key);
    if (!entry) continue;
    if (entry.lifecycleState === 'removed') {
      throw new ConfigurationVersionError(
        'CONFIG_VERSION_REMOVED',
        `Configuration field "${key}" was removed in "${entry.plannedRemovalVersion}"${entry.replacement ? ` (use "${entry.replacement}")` : ''}.`,
        { namespace: entry.namespace ?? resolveConfigKeyNamespace(key), configKey: key },
      );
    }
    if (entry.lifecycleState === 'deprecated') {
      warnings.push(
        redactSensitiveValue(
          `Field "${key}" is deprecated since ${entry.deprecatedInVersion} (planned removal: ${entry.plannedRemovalVersion})${entry.replacement ? `; use "${entry.replacement}"` : ''}.`,
        ),
      );
    }
  }
  return Object.freeze(warnings);
}

/**
 * Enforces deterministic compatibility rules across schema version, profile contract,
 * precedence policy, environment profile, process role, and all five namespace versions.
 */
export function checkVersionCompatibility(input: CompatibilityCheckInput): VersionCompatibilityReport {
  const parsedPrimary = parseConfigurationVersion(input.schemaVersion, 'schemaVersion');

  if (input.declaredSchemaVersion !== undefined) {
    const parsedDeclared = parseConfigurationVersion(input.declaredSchemaVersion, 'declaredSchemaVersion');
    if (parsedDeclared.raw !== parsedPrimary.raw) {
      throw new ConfigurationVersionError(
        'CONFIG_VERSION_AMBIGUOUS',
        `Ambiguous schema version: snapshot declares "${parsedPrimary.raw}" while caller declares "${parsedDeclared.raw}".`,
        { observedVersion: parsedDeclared.raw, expectedVersion: parsedPrimary.raw },
      );
    }
  }

  const cmp = compareConfigurationVersions(parsedPrimary.raw, CONFIGURATION_SCHEMA_VERSION);
  if (cmp < 0) {
    throw new ConfigurationVersionError(
      'CONFIG_VERSION_UNSUPPORTED_OLDER',
      `Configuration schema version "${parsedPrimary.raw}" is older than supported minimum "${CONFIGURATION_SCHEMA_VERSION}" (no automatic upgrade).`,
      { observedVersion: parsedPrimary.raw, expectedVersion: CONFIGURATION_SCHEMA_VERSION },
    );
  }
  if (cmp > 0) {
    throw new ConfigurationVersionError(
      'CONFIG_VERSION_UNSUPPORTED_FUTURE',
      `Configuration schema version "${parsedPrimary.raw}" is newer than supported version "${CONFIGURATION_SCHEMA_VERSION}".`,
      { observedVersion: parsedPrimary.raw, expectedVersion: CONFIGURATION_SCHEMA_VERSION },
    );
  }

  if (input.profileContractVersion !== undefined) {
    const parsedProfileVer = parseConfigurationVersion(input.profileContractVersion, 'profileContractVersion');
    if (parsedProfileVer.raw !== ENVIRONMENT_PROFILE_CONTRACT_VERSION) {
      throw new ConfigurationVersionError(
        'CONFIG_VERSION_INCOMPATIBLE',
        `Incompatible profile contract version "${parsedProfileVer.raw}". Expected "${ENVIRONMENT_PROFILE_CONTRACT_VERSION}".`,
        { configKey: 'profileContractVersion', observedVersion: parsedProfileVer.raw, expectedVersion: ENVIRONMENT_PROFILE_CONTRACT_VERSION },
      );
    }
  }

  if (input.precedencePolicyVersion !== undefined) {
    const parsedPolicyVer = parseConfigurationVersion(input.precedencePolicyVersion, 'precedencePolicyVersion');
    if (parsedPolicyVer.raw !== CONFIGURATION_PRECEDENCE_POLICY_VERSION) {
      throw new ConfigurationVersionError(
        'CONFIG_VERSION_INCOMPATIBLE',
        `Incompatible precedence policy version "${parsedPolicyVer.raw}". Expected "${CONFIGURATION_PRECEDENCE_POLICY_VERSION}".`,
        { configKey: 'precedencePolicyVersion', observedVersion: parsedPolicyVer.raw, expectedVersion: CONFIGURATION_PRECEDENCE_POLICY_VERSION },
      );
    }
  }

  if (input.namespaceVersions) {
    for (const ns of ALL_NAMESPACES) {
      const nsVer = input.namespaceVersions[ns];
      if (nsVer === undefined) continue;
      const parsedNs = parseConfigurationVersion(nsVer, `namespace.${ns}`);
      const expected = CONFIGURATION_VERSION_REGISTRY.namespaces[ns].version;
      if (parsedNs.raw !== expected) {
        throw new ConfigurationVersionError(
          'CONFIG_VERSION_INCOMPATIBLE',
          `Namespace "${ns}" version "${parsedNs.raw}" is incompatible with expected "${expected}".`,
          { namespace: ns, configKey: `namespace.${ns}`, observedVersion: parsedNs.raw, expectedVersion: expected },
        );
      }
    }
  }

  let validatedProfileId: EnvironmentProfileId | undefined;
  if (input.environmentProfileId !== undefined) {
    if (!isSupportedEnvironmentProfile(input.environmentProfileId)) {
      throw new ConfigurationVersionError(
        'CONFIG_VERSION_INCOMPATIBLE',
        `Environment profile "${input.environmentProfileId}" is not compatible with registry "${CONFIGURATION_VERSION_REGISTRY_VERSION}".`,
        { namespace: 'environment', configKey: 'environmentProfileId' },
      );
    }
    validatedProfileId = input.environmentProfileId;
  }

  if (input.role !== undefined) {
    if (!ALL_ROLES.includes(input.role)) {
      throw new ConfigurationVersionError(
        'CONFIG_VERSION_INCOMPATIBLE',
        `Process role "${String(input.role)}" is not compatible with registry "${CONFIGURATION_VERSION_REGISTRY_VERSION}".`,
        { namespace: 'runtime', configKey: 'role' },
      );
    }
    if (validatedProfileId && !ENVIRONMENT_PROFILES[validatedProfileId].supportedRoles.includes(input.role)) {
      throw new ConfigurationVersionError(
        'CONFIG_VERSION_INCOMPATIBLE',
        `Process role "${input.role}" is incompatible with environment profile "${validatedProfileId}".`,
        { namespace: 'runtime', configKey: 'role' },
      );
    }
  }

  return deepFreeze({
    ok: true as const,
    registryVersion: CONFIGURATION_VERSION_REGISTRY_VERSION,
    schemaVersion: CONFIGURATION_SCHEMA_VERSION,
    profileContractVersion: ENVIRONMENT_PROFILE_CONTRACT_VERSION,
    precedencePolicyVersion: CONFIGURATION_PRECEDENCE_POLICY_VERSION,
    environmentProfileId: validatedProfileId,
    role: input.role,
    direction: 'current' as const,
    deprecationWarnings: [],
  });
}

/**
 * Controlled explicit-only migration interface.
 * Never executes automatically or silently; requires explicitOptIn=true and
 * a registered migration step matching (fromVersion -> toVersion).
 */
export function executeExplicitConfigurationMigration(options: {
  readonly payload: Readonly<Record<string, unknown>>;
  readonly sourceId: string;
  readonly sourceKind: ConfigurationSourceKind;
  readonly fromVersion: string;
  readonly toVersion: string;
  readonly explicitOptIn: boolean;
  readonly steps?: readonly ConfigurationMigrationStep[];
}): ExplicitMigrationResult {
  const from = parseConfigurationVersion(options.fromVersion, 'fromVersion');
  const to = parseConfigurationVersion(options.toVersion, 'toVersion');

  if (!options.explicitOptIn) {
    throw new ConfigurationVersionError(
      'CONFIG_MIGRATION_NOT_ALLOWED',
      `Automatic or silent migration from "${from.raw}" to "${to.raw}" is prohibited (explicitOptIn=true required).`,
      { observedVersion: from.raw, expectedVersion: to.raw },
    );
  }
  if (from.raw === to.raw) {
    throw new ConfigurationVersionError(
      'CONFIG_MIGRATION_NOT_FOUND',
      `No migration needed when source and target versions are identical ("${from.raw}").`,
      { observedVersion: from.raw, expectedVersion: to.raw },
    );
  }

  const registry = options.steps ?? REGISTERED_CONFIGURATION_MIGRATIONS;
  const step = registry.find((s) => s.fromVersion === from.raw && s.toVersion === to.raw);
  if (!step) {
    throw new ConfigurationVersionError(
      'CONFIG_MIGRATION_NOT_FOUND',
      `No registered migration step exists from "${from.raw}" to "${to.raw}".`,
      { observedVersion: from.raw, expectedVersion: to.raw },
    );
  }

  const migrated = step.migrate(deepFreeze({ ...options.payload }));
  return deepFreeze({
    fromVersion: from.raw,
    toVersion: to.raw,
    sourceId: redactSensitiveValue(options.sourceId),
    sourceKind: options.sourceKind,
    migratedPayload: migrated,
    appliedSteps: [
      {
        fromVersion: step.fromVersion,
        toVersion: step.toVersion,
        namespace: step.namespace,
        description: redactSensitiveValue(step.description),
        isLossless: step.isLossless,
      },
    ],
    automaticMigration: false as const,
  });
}

/**
 * Validates version compatibility, F2.06 schema validity, and source provenance
 * for a resolved runtime configuration snapshot before bootstrap proceeds.
 */
export function assessVersionedRuntimeConfiguration(
  snapshot: RuntimeConfigurationSnapshot,
  options: {
    readonly environmentProfileId: EnvironmentProfileId;
    readonly expectedSchemaVersion?: string;
    readonly expectedProfileContractVersion?: string;
    readonly expectedPrecedencePolicyVersion?: string;
    readonly expectedRole?: ProcessRole;
  },
): VersionedConfigurationAssessment {
  const compatibility = checkVersionCompatibility({
    schemaVersion: snapshot.schemaVersion,
    declaredSchemaVersion: options.expectedSchemaVersion,
    profileContractVersion: options.expectedProfileContractVersion ?? ENVIRONMENT_PROFILE_CONTRACT_VERSION,
    precedencePolicyVersion: options.expectedPrecedencePolicyVersion ?? CONFIGURATION_PRECEDENCE_POLICY_VERSION,
    environmentProfileId: options.environmentProfileId,
    role: options.expectedRole ?? snapshot.runtime.role,
  });

  assertValidRuntimeConfiguration(snapshot, { expectedRole: options.expectedRole ?? snapshot.runtime.role });

  return deepFreeze({
    registryVersion: CONFIGURATION_VERSION_REGISTRY_VERSION,
    schemaVersion: CONFIGURATION_SCHEMA_VERSION,
    profileContractVersion: ENVIRONMENT_PROFILE_CONTRACT_VERSION,
    precedencePolicyVersion: CONFIGURATION_PRECEDENCE_POLICY_VERSION,
    environmentProfileId: options.environmentProfileId,
    role: options.expectedRole ?? snapshot.runtime.role,
    sourceId: redactSensitiveValue(snapshot.sourceId),
    sourceKind: snapshot.sourceKind,
    compatibility,
    migrationTrace: [],
    immutable: true as const,
  });
}
