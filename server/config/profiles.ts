/**
 * DISTROVA F2.07 — Environment Isolation & Configuration Profiles.
 *
 * Implements explicit, immutable, deterministic environment profiles layered
 * on top of the F2.05 centralized configuration contract (`f2.05.v1`) and
 * F2.06 strict schema validation engine without introducing:
 *   - Configuration precedence engines (reserved for F2.08)
 *   - Schema version migration engines (reserved for F2.09)
 *   - Secrets storage, resolution, or rotation (reserved for F2.11–F2.13)
 *   - Runtime hot reload or global mutable profile state
 *   - Direct `process.env` reads (all inputs pass through explicit parameters)
 */

import type { ProcessRole } from '../runtime/types.ts';
import {
  CONFIGURATION_SCHEMA_VERSION,
  ConfigurationError,
  deepFreeze,
  type ConfigurationSourceKind,
  type RuntimeConfigurationSnapshot,
} from './architecture.ts';
import {
  assertValidRuntimeConfiguration,
  redactSensitiveValue,
  type ConfigValidationIssue,
} from './schema.ts';

export const ENVIRONMENT_PROFILE_CONTRACT_VERSION = 'f2.07.v1' as const;

export const SUPPORTED_ENVIRONMENT_PROFILES = Object.freeze([
  'development',
  'test',
  'staging',
  'production',
] as const);

export type EnvironmentProfileId = (typeof SUPPORTED_ENVIRONMENT_PROFILES)[number];

export type EnvironmentProfileErrorCode =
  | 'ENV_PROFILE_MISSING'
  | 'ENV_PROFILE_UNSUPPORTED'
  | 'ENV_PROFILE_AMBIGUOUS'
  | 'ENV_PROFILE_MISMATCH'
  | 'ENV_PROFILE_VIOLATION'
  | 'ENV_PROFILE_SWITCH_BLOCKED';

export interface EnvironmentProfileDefinition {
  readonly id: EnvironmentProfileId;
  readonly displayName: string;
  readonly profileContractVersion: typeof ENVIRONMENT_PROFILE_CONTRACT_VERSION;
  readonly baseSchemaVersion: typeof CONFIGURATION_SCHEMA_VERSION;
  readonly isProductionLike: boolean;
  readonly allowedNodeEnvs: readonly ('development' | 'test' | 'production')[];
  readonly supportedRoles: readonly ProcessRole[];
  readonly allowedSourceKinds: readonly ConfigurationSourceKind[];
  readonly requireSslWhenPostgresConfigured: boolean;
  readonly allowLocalhostOrigins: boolean;
  readonly allowHttpOrigins: boolean;
  readonly allowDevCapabilities: boolean;
  readonly allowTestOverrides: boolean;
  readonly minBootstrapTimeoutMs: number;
  readonly maxBootstrapTimeoutMs: number;
  readonly forbiddenHostPatterns: readonly string[];
  readonly forbiddenOriginPatterns: readonly string[];
  readonly forbiddenRawFlags: readonly string[];
}

export interface EnvironmentProfileIssue {
  readonly profileId: EnvironmentProfileId | 'unknown';
  readonly path: string;
  readonly code: EnvironmentProfileErrorCode;
  readonly message: string;
  readonly remediation: string;
}

export interface ResolvedEnvironmentProfile {
  readonly id: EnvironmentProfileId;
  readonly displayName: string;
  readonly profileContractVersion: typeof ENVIRONMENT_PROFILE_CONTRACT_VERSION;
  readonly baseSchemaVersion: typeof CONFIGURATION_SCHEMA_VERSION;
  readonly nodeEnv: 'development' | 'test' | 'production';
  readonly role: ProcessRole;
  readonly identitySource: 'explicit_option' | 'distrova_env' | 'node_env';
  readonly isProductionLike: boolean;
  readonly immutable: true;
  readonly definition: EnvironmentProfileDefinition;
}

export interface EnvironmentProfileGuard {
  readonly lockedProfileId: EnvironmentProfileId;
  readonly assertUnchanged: (candidateProfileId: EnvironmentProfileId) => void;
}

export interface ResolveEnvironmentIdentityOptions {
  readonly explicitProfile?: string;
  readonly rawEnv?: Readonly<Record<string, string | undefined>>;
  readonly snapshotNodeEnv?: 'development' | 'test' | 'production';
}

export interface ValidateEnvironmentProfileOptions {
  readonly explicitProfile?: string;
  readonly rawEnv?: Readonly<Record<string, string | undefined>>;
  readonly expectedRole?: ProcessRole;
}

export interface EnvironmentProfileExtensionContract {
  readonly profileContractVersion: typeof ENVIRONMENT_PROFILE_CONTRACT_VERSION;
  readonly baseSchemaVersion: typeof CONFIGURATION_SCHEMA_VERSION;
  readonly supportedProfiles: readonly EnvironmentProfileId[];
  readonly supportsPrecedenceLayers: false;
  readonly supportsMigrations: false;
  readonly supportsHotReload: false;
  readonly supportsSecretsManager: false;
}

export class EnvironmentProfileError extends ConfigurationError {
  readonly profileErrorCode: EnvironmentProfileErrorCode;
  readonly profileId?: EnvironmentProfileId;
  readonly profileContractVersion: typeof ENVIRONMENT_PROFILE_CONTRACT_VERSION;
  readonly profileIssues: readonly EnvironmentProfileIssue[];

  constructor(
    profileErrorCode: EnvironmentProfileErrorCode,
    message: string,
    options: {
      readonly profileId?: EnvironmentProfileId;
      readonly issues?: readonly EnvironmentProfileIssue[];
      readonly baseIssues?: readonly ConfigValidationIssue[];
    } = {},
  ) {
    const baseCode =
      profileErrorCode === 'ENV_PROFILE_MISSING'
        ? 'CONFIG_MISSING_REQUIRED'
        : 'CONFIG_INVALID_VALUE';
    const sortedIssues = sortProfileIssues(options.issues ?? []);
    const redactedMessage = redactSensitiveValue(message);
    super(baseCode, 'VALIDATION', redactedMessage, {
      namespace: 'environment',
      configKey: sortedIssues[0]?.path ?? 'environment.profile',
    });
    this.name = 'EnvironmentProfileError';
    this.profileErrorCode = profileErrorCode;
    this.profileId = options.profileId;
    this.profileContractVersion = ENVIRONMENT_PROFILE_CONTRACT_VERSION;
    this.profileIssues = sortedIssues;
    void options.baseIssues;
  }
}

const VALID_PROFILES = new Set<string>(SUPPORTED_ENVIRONMENT_PROFILES);
const VALID_NODE_ENVS = new Set<string>(['development', 'test', 'production']);

const PROD_HOST_PATTERNS = Object.freeze([
  '(?:^|[.-])prod(?:uction)?(?:[.-]|$)',
  'prod-db',
  'live-db',
]);
const NON_PROD_HOST_PATTERNS = Object.freeze([
  '(?:^|[.-])dev(?:elopment)?(?:[.-]|$)',
  '(?:^|[.-])test(?:ing)?(?:[.-]|$)',
  '(?:^|[.-])staging(?:[.-]|$)',
  '^localhost$',
  '^127\\.0\\.0\\.1$',
]);
const STAGING_HOST_PATTERNS = Object.freeze([
  '(?:^|[.-])prod(?:uction)?(?:[.-]|$)',
  '(?:^|[.-])dev(?:elopment)?(?:[.-]|$)',
  'prod-db',
  'live-db',
]);

const PROD_ORIGIN_PATTERNS = Object.freeze([
  '(?:^|[.-])dev(?:elopment)?(?:[.-]|$)',
  '(?:^|[.-])test(?:ing)?(?:[.-]|$)',
  '(?:^|[.-])staging(?:[.-]|$)',
]);
const DEV_ORIGIN_PATTERNS = Object.freeze([
  '(?:^|[.-])prod(?:uction)?(?:[.-]|$)',
]);
const TEST_ORIGIN_PATTERNS = Object.freeze([
  '(?:^|[.-])prod(?:uction)?(?:[.-]|$)',
  '(?:^|[.-])staging(?:[.-]|$)',
]);

const ALL_ROLES = Object.freeze(['api', 'worker', 'scheduler', 'cli'] as const);

/**
 * Authoritative, deeply frozen definitions for all four supported environment profiles.
 */
export const ENVIRONMENT_PROFILES: Readonly<Record<EnvironmentProfileId, EnvironmentProfileDefinition>> =
  deepFreeze({
    development: {
      id: 'development',
      displayName: 'Development',
      profileContractVersion: ENVIRONMENT_PROFILE_CONTRACT_VERSION,
      baseSchemaVersion: CONFIGURATION_SCHEMA_VERSION,
      isProductionLike: false,
      allowedNodeEnvs: ['development'],
      supportedRoles: [...ALL_ROLES],
      allowedSourceKinds: ['process_env', 'provided_env', 'memory_test'],
      requireSslWhenPostgresConfigured: false,
      allowLocalhostOrigins: true,
      allowHttpOrigins: true,
      allowDevCapabilities: true,
      allowTestOverrides: false,
      minBootstrapTimeoutMs: 100,
      maxBootstrapTimeoutMs: 300_000,
      forbiddenHostPatterns: [...PROD_HOST_PATTERNS],
      forbiddenOriginPatterns: [...DEV_ORIGIN_PATTERNS],
      forbiddenRawFlags: ['DISTROVA_ALLOW_PROD_TARGET'],
    },
    test: {
      id: 'test',
      displayName: 'Test',
      profileContractVersion: ENVIRONMENT_PROFILE_CONTRACT_VERSION,
      baseSchemaVersion: CONFIGURATION_SCHEMA_VERSION,
      isProductionLike: false,
      allowedNodeEnvs: ['test'],
      supportedRoles: [...ALL_ROLES],
      allowedSourceKinds: ['process_env', 'provided_env', 'memory_test'],
      requireSslWhenPostgresConfigured: false,
      allowLocalhostOrigins: true,
      allowHttpOrigins: true,
      allowDevCapabilities: false,
      allowTestOverrides: true,
      minBootstrapTimeoutMs: 100,
      maxBootstrapTimeoutMs: 60_000,
      forbiddenHostPatterns: [
        ...PROD_HOST_PATTERNS,
        '(?:^|[.-])staging(?:[.-]|$)',
      ],
      forbiddenOriginPatterns: [...TEST_ORIGIN_PATTERNS],
      forbiddenRawFlags: ['DISTROVA_ALLOW_PROD_TARGET'],
    },
    staging: {
      id: 'staging',
      displayName: 'Staging',
      profileContractVersion: ENVIRONMENT_PROFILE_CONTRACT_VERSION,
      baseSchemaVersion: CONFIGURATION_SCHEMA_VERSION,
      isProductionLike: true,
      allowedNodeEnvs: ['production'],
      supportedRoles: [...ALL_ROLES],
      allowedSourceKinds: ['process_env', 'provided_env'],
      requireSslWhenPostgresConfigured: true,
      allowLocalhostOrigins: false,
      allowHttpOrigins: false,
      allowDevCapabilities: false,
      allowTestOverrides: false,
      minBootstrapTimeoutMs: 1_000,
      maxBootstrapTimeoutMs: 120_000,
      forbiddenHostPatterns: [...STAGING_HOST_PATTERNS],
      forbiddenOriginPatterns: [...DEV_ORIGIN_PATTERNS],
      forbiddenRawFlags: [
        'TEST_OVERRIDE',
        'DEV_BYPASS_AUTH',
        'ALLOW_INSECURE_TLS',
        'DEBUG_MODE',
        'MOCK_DB',
        'DISTROVA_DEV_TOOLS',
        'DISTROVA_ALLOW_PROD_TARGET',
      ],
    },
    production: {
      id: 'production',
      displayName: 'Production',
      profileContractVersion: ENVIRONMENT_PROFILE_CONTRACT_VERSION,
      baseSchemaVersion: CONFIGURATION_SCHEMA_VERSION,
      isProductionLike: true,
      allowedNodeEnvs: ['production'],
      supportedRoles: [...ALL_ROLES],
      allowedSourceKinds: ['process_env', 'provided_env'],
      requireSslWhenPostgresConfigured: true,
      allowLocalhostOrigins: false,
      allowHttpOrigins: false,
      allowDevCapabilities: false,
      allowTestOverrides: false,
      minBootstrapTimeoutMs: 1_000,
      maxBootstrapTimeoutMs: 60_000,
      forbiddenHostPatterns: [...NON_PROD_HOST_PATTERNS],
      forbiddenOriginPatterns: [...PROD_ORIGIN_PATTERNS],
      forbiddenRawFlags: [
        'TEST_OVERRIDE',
        'DEV_BYPASS_AUTH',
        'ALLOW_INSECURE_TLS',
        'DEBUG_MODE',
        'MOCK_DB',
        'DISTROVA_DEV_TOOLS',
      ],
    },
  });

function sortProfileIssues(
  issues: readonly EnvironmentProfileIssue[],
): readonly EnvironmentProfileIssue[] {
  return Object.freeze(
    [...issues]
      .map((i) =>
        Object.freeze({
          profileId: i.profileId,
          path: i.path,
          code: i.code,
          message: redactSensitiveValue(i.message),
          remediation: redactSensitiveValue(i.remediation),
        }),
      )
      .sort(
        (a, b) =>
          a.path.localeCompare(b.path) ||
          a.code.localeCompare(b.code) ||
          a.message.localeCompare(b.message),
      ),
  );
}

export function isSupportedEnvironmentProfile(value: string): value is EnvironmentProfileId {
  return VALID_PROFILES.has(value);
}

export function getEnvironmentProfile(profileId: EnvironmentProfileId): EnvironmentProfileDefinition {
  if (!isSupportedEnvironmentProfile(profileId)) {
    throw new EnvironmentProfileError(
      'ENV_PROFILE_UNSUPPORTED',
      `Unsupported environment profile "${String(profileId)}". Supported profiles: ${SUPPORTED_ENVIRONMENT_PROFILES.join(', ')}.`,
    );
  }
  return ENVIRONMENT_PROFILES[profileId];
}

function isLocalhostHostname(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  return lower === 'localhost' || lower === '127.0.0.1' || lower === '::1' || lower === '[::1]';
}

function isTruthyFlag(raw: string | undefined): boolean {
  if (raw === undefined) return false;
  const normalized = raw.trim().toLowerCase();
  return normalized === 'true' || normalized === '1' || normalized === 'yes';
}

/**
 * Strictly resolves the single authoritative environment identity.
 * Unknown, empty, missing, or conflicting inputs fail closed with no implicit fallback.
 */
export function resolveEnvironmentIdentity(options: ResolveEnvironmentIdentityOptions): {
  readonly profileId: EnvironmentProfileId;
  readonly nodeEnv: 'development' | 'test' | 'production';
  readonly identitySource: 'explicit_option' | 'distrova_env' | 'node_env';
} {
  const { explicitProfile, rawEnv, snapshotNodeEnv } = options;

  let normalizedExplicit: EnvironmentProfileId | undefined;
  if (explicitProfile !== undefined) {
    const trimmed = explicitProfile.trim();
    if (trimmed.length === 0) {
      throw new EnvironmentProfileError(
        'ENV_PROFILE_MISSING',
        'Explicit environment profile option must not be empty.',
      );
    }
    if (!isSupportedEnvironmentProfile(trimmed)) {
      throw new EnvironmentProfileError(
        'ENV_PROFILE_UNSUPPORTED',
        `Unsupported explicit environment profile "${trimmed}". Expected one of: ${SUPPORTED_ENVIRONMENT_PROFILES.join(', ')}.`,
      );
    }
    normalizedExplicit = trimmed;
  }

  let normalizedDistrovaEnv: EnvironmentProfileId | undefined;
  const rawDistrova = rawEnv?.DISTROVA_ENV;
  if (rawDistrova !== undefined) {
    const trimmed = rawDistrova.trim();
    if (trimmed.length === 0) {
      throw new EnvironmentProfileError(
        'ENV_PROFILE_MISSING',
        'DISTROVA_ENV must not be empty when explicitly set.',
      );
    }
    if (!isSupportedEnvironmentProfile(trimmed)) {
      throw new EnvironmentProfileError(
        'ENV_PROFILE_UNSUPPORTED',
        `Unsupported DISTROVA_ENV "${trimmed}". Expected one of: ${SUPPORTED_ENVIRONMENT_PROFILES.join(', ')}.`,
      );
    }
    normalizedDistrovaEnv = trimmed;
  }

  if (normalizedExplicit && normalizedDistrovaEnv && normalizedExplicit !== normalizedDistrovaEnv) {
    throw new EnvironmentProfileError(
      'ENV_PROFILE_AMBIGUOUS',
      `Ambiguous environment identity: explicit option "${normalizedExplicit}" conflicts with DISTROVA_ENV "${normalizedDistrovaEnv}".`,
    );
  }

  let rawNodeEnv: 'development' | 'test' | 'production' | undefined;
  if (rawEnv?.NODE_ENV !== undefined) {
    const trimmed = rawEnv.NODE_ENV.trim();
    if (trimmed.length === 0) {
      throw new EnvironmentProfileError(
        'ENV_PROFILE_MISSING',
        'NODE_ENV must not be empty when explicitly set.',
      );
    }
    if (!VALID_NODE_ENVS.has(trimmed)) {
      throw new EnvironmentProfileError(
        'ENV_PROFILE_UNSUPPORTED',
        `Unsupported NODE_ENV "${trimmed}". Expected development, test, or production.`,
      );
    }
    rawNodeEnv = trimmed as 'development' | 'test' | 'production';
  }

  if (rawNodeEnv && snapshotNodeEnv && rawNodeEnv !== snapshotNodeEnv) {
    throw new EnvironmentProfileError(
      'ENV_PROFILE_AMBIGUOUS',
      `Ambiguous NODE_ENV: raw source declares "${rawNodeEnv}" while snapshot declares "${snapshotNodeEnv}".`,
    );
  }

  const effectiveNodeEnv = rawNodeEnv ?? snapshotNodeEnv;
  const profileId = normalizedExplicit ?? normalizedDistrovaEnv ?? effectiveNodeEnv;
  if (!profileId) {
    throw new EnvironmentProfileError(
      'ENV_PROFILE_MISSING',
      'Missing environment identity: supply explicit profile, DISTROVA_ENV, or NODE_ENV (no implicit fallback).',
    );
  }

  const identitySource = normalizedExplicit
    ? 'explicit_option'
    : normalizedDistrovaEnv
      ? 'distrova_env'
      : 'node_env';

  if (!effectiveNodeEnv) {
    throw new EnvironmentProfileError(
      'ENV_PROFILE_MISSING',
      `Missing NODE_ENV for environment profile "${profileId}".`,
      { profileId },
    );
  }

  const definition = ENVIRONMENT_PROFILES[profileId];
  if (!definition.allowedNodeEnvs.includes(effectiveNodeEnv)) {
    throw new EnvironmentProfileError(
      'ENV_PROFILE_MISMATCH',
      `Environment profile "${profileId}" rejects NODE_ENV="${effectiveNodeEnv}". Allowed NODE_ENV values: ${definition.allowedNodeEnvs.join(', ')}.`,
      { profileId },
    );
  }

  return Object.freeze({
    profileId,
    nodeEnv: effectiveNodeEnv,
    identitySource,
  });
}

/**
 * Validates a complete runtime configuration snapshot against its authoritative
 * F2.06 schema AND its resolved F2.07 environment profile restrictions.
 */
export function resolveAndValidateEnvironmentProfile(
  snapshot: RuntimeConfigurationSnapshot,
  options: ValidateEnvironmentProfileOptions = {},
): ResolvedEnvironmentProfile {
  assertValidRuntimeConfiguration(snapshot, { expectedRole: options.expectedRole });

  const resolved = resolveEnvironmentIdentity({
    explicitProfile: options.explicitProfile,
    rawEnv: options.rawEnv,
    snapshotNodeEnv: snapshot.environment.nodeEnv,
  });
  const definition = ENVIRONMENT_PROFILES[resolved.profileId];
  const issues: EnvironmentProfileIssue[] = [];

  const push = (
    path: string,
    code: EnvironmentProfileErrorCode,
    message: string,
    remediation: string,
  ): void => {
    issues.push({
      profileId: definition.id,
      path,
      code,
      message,
      remediation,
    });
  };

  if (!definition.supportedRoles.includes(snapshot.runtime.role)) {
    push(
      'runtime.role',
      'ENV_PROFILE_VIOLATION',
      `Process role "${snapshot.runtime.role}" is not allowed in profile "${definition.id}".`,
      'Select a supported process role for this environment profile.',
    );
  }

  if (!definition.allowedSourceKinds.includes(snapshot.sourceKind)) {
    push(
      'sourceKind',
      'ENV_PROFILE_VIOLATION',
      `Configuration sourceKind "${snapshot.sourceKind}" is forbidden in profile "${definition.id}".`,
      `Use one of: ${definition.allowedSourceKinds.join(', ')}.`,
    );
  }

  if (
    snapshot.runtime.bootstrapTimeoutMs < definition.minBootstrapTimeoutMs ||
    snapshot.runtime.bootstrapTimeoutMs > definition.maxBootstrapTimeoutMs
  ) {
    push(
      'runtime.bootstrapTimeoutMs',
      'ENV_PROFILE_VIOLATION',
      `bootstrapTimeoutMs=${snapshot.runtime.bootstrapTimeoutMs} is outside profile "${definition.id}" bounds [${definition.minBootstrapTimeoutMs}, ${definition.maxBootstrapTimeoutMs}].`,
      `Set timeout within [${definition.minBootstrapTimeoutMs}, ${definition.maxBootstrapTimeoutMs}].`,
    );
  }

  // Postgres host and SSL safeguards
  const pg = snapshot.infrastructure.postgres;
  const rawPgHost = options.rawEnv?.POSTGRES_HOST?.trim();
  const hostToCheck = pg.isConfigured ? pg.host : (rawPgHost || '');
  if (hostToCheck.length > 0) {
    for (const pat of definition.forbiddenHostPatterns) {
      if (new RegExp(pat, 'i').test(hostToCheck)) {
        push(
          'infrastructure.postgres.host',
          'ENV_PROFILE_VIOLATION',
          `Postgres host violates environment isolation policy for profile "${definition.id}".`,
          `Use a dedicated "${definition.id}" database host.`,
        );
        break;
      }
    }
  }
  if (definition.requireSslWhenPostgresConfigured && pg.isConfigured && !pg.ssl) {
    push(
      'infrastructure.postgres.ssl',
      'ENV_PROFILE_VIOLATION',
      `Profile "${definition.id}" requires POSTGRES_SSL=true when Postgres is configured.`,
      'Enable SSL for Postgres connections in staging and production.',
    );
  }

  // Allowed origins safeguards
  for (let i = 0; i < snapshot.application.allowedOrigins.length; i += 1) {
    const origin = snapshot.application.allowedOrigins[i];
    const originPath = `application.allowedOrigins[${i}]`;
    let parsed: URL;
    try {
      parsed = new URL(origin);
    } catch {
      continue;
    }
    if (!definition.allowHttpOrigins && parsed.protocol === 'http:') {
      push(
        originPath,
        'ENV_PROFILE_VIOLATION',
        `Profile "${definition.id}" forbids insecure http: origin.`,
        'Use explicit https: origins in staging and production.',
      );
    }
    if (!definition.allowLocalhostOrigins && isLocalhostHostname(parsed.hostname)) {
      push(
        originPath,
        'ENV_PROFILE_VIOLATION',
        `Profile "${definition.id}" forbids localhost origin.`,
        'Remove localhost/loopback origins from staging and production.',
      );
    }
    for (const pat of definition.forbiddenOriginPatterns) {
      if (new RegExp(pat, 'i').test(parsed.hostname)) {
        push(
          originPath,
          'ENV_PROFILE_VIOLATION',
          `Origin hostname violates environment isolation policy for profile "${definition.id}".`,
          `Use only "${definition.id}"-scoped origin hostnames.`,
        );
        break;
      }
    }
  }

  // Raw env dev/test-only overrides and unsafe TLS checks
  if (options.rawEnv) {
    for (const flag of definition.forbiddenRawFlags) {
      if (isTruthyFlag(options.rawEnv[flag])) {
        push(
          `rawEnv.${flag}`,
          'ENV_PROFILE_VIOLATION',
          `Flag "${flag}" is forbidden in profile "${definition.id}".`,
          `Remove or disable "${flag}" before booting "${definition.id}".`,
        );
      }
    }
    if (definition.isProductionLike && options.rawEnv.NODE_TLS_REJECT_UNAUTHORIZED?.trim() === '0') {
      push(
        'rawEnv.NODE_TLS_REJECT_UNAUTHORIZED',
        'ENV_PROFILE_VIOLATION',
        `Disabling TLS certificate verification is forbidden in profile "${definition.id}".`,
        'Unset NODE_TLS_REJECT_UNAUTHORIZED or set it to 1.',
      );
    }
  }

  if (issues.length > 0) {
    const sorted = sortProfileIssues(issues);
    const summary = sorted
      .slice(0, 5)
      .map((i) => `[${i.code}] ${i.path}: ${i.message}`)
      .join('; ');
    throw new EnvironmentProfileError(
      'ENV_PROFILE_VIOLATION',
      `Environment profile "${definition.id}" validation failed (${sorted.length} issue(s)): ${summary}`,
      { profileId: definition.id, issues: sorted },
    );
  }

  return deepFreeze({
    id: definition.id,
    displayName: definition.displayName,
    profileContractVersion: ENVIRONMENT_PROFILE_CONTRACT_VERSION,
    baseSchemaVersion: CONFIGURATION_SCHEMA_VERSION,
    nodeEnv: resolved.nodeEnv,
    role: snapshot.runtime.role,
    identitySource: resolved.identitySource,
    isProductionLike: definition.isProductionLike,
    immutable: true as const,
    definition,
  });
}

/**
 * Creates a per-runtime guard that prevents uncontrolled profile switching
 * once an environment profile has been bound to a runtime instance.
 */
export function createEnvironmentProfileGuard(
  profile: ResolvedEnvironmentProfile,
): EnvironmentProfileGuard {
  const lockedProfileId = profile.id;
  return Object.freeze({
    lockedProfileId,
    assertUnchanged(candidateProfileId: EnvironmentProfileId): void {
      if (candidateProfileId !== lockedProfileId) {
        throw new EnvironmentProfileError(
          'ENV_PROFILE_SWITCH_BLOCKED',
          `Runtime environment profile switch blocked: locked to "${lockedProfileId}", rejected "${String(candidateProfileId)}".`,
          { profileId: lockedProfileId },
        );
      }
    },
  });
}

/** Extension contract declaring explicit non-claims for F2.08, F2.09, and F2.11–F2.13. */
export const ENVIRONMENT_PROFILE_EXTENSION: EnvironmentProfileExtensionContract = Object.freeze({
  profileContractVersion: ENVIRONMENT_PROFILE_CONTRACT_VERSION,
  baseSchemaVersion: CONFIGURATION_SCHEMA_VERSION,
  supportedProfiles: SUPPORTED_ENVIRONMENT_PROFILES,
  supportsPrecedenceLayers: false,
  supportsMigrations: false,
  supportsHotReload: false,
  supportsSecretsManager: false,
});
