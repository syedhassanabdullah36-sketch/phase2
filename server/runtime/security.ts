/**
 * DISTROVA F2.10 — Runtime Security Architecture & Trust Boundaries.
 *
 * Establishes enforceable trust boundaries, least-privilege role capabilities,
 * untrusted-input normalization, runtime-instance integrity verification,
 * redacted security diagnostics (F1.27/F1.28 aligned), threat modeling, and
 * security exception governance (preserving RT-EX-01).
 *
 * Stop boundary:
 *   - Does NOT implement authentication, authorization, or tenant isolation (F7).
 *   - Does NOT implement secrets-provider storage, resolution, or rotation (F2.11–F2.13).
 *   - Does NOT claim regulatory certification or compliance.
 *   - Zero direct `process.env` reads, zero global mutable state, zero `Math.random()`.
 */

import type { F1FailureClassification, ProcessRole } from './types.ts';
import {
  CONFIGURATION_SCHEMA_VERSION,
  deepFreeze,
  type RuntimeConfigurationSnapshot,
} from '../config/architecture.ts';
import {
  assertValidRuntimeConfiguration,
  redactSensitiveValue,
} from '../config/schema.ts';
import {
  ENVIRONMENT_PROFILE_CONTRACT_VERSION,
  resolveAndValidateEnvironmentProfile,
  type EnvironmentProfileId,
  type ResolvedEnvironmentProfile,
} from '../config/profiles.ts';
import { CONFIGURATION_PRECEDENCE_POLICY_VERSION } from '../config/precedence.ts';
import {
  assessVersionedRuntimeConfiguration,
  CONFIGURATION_VERSION_REGISTRY_VERSION,
} from '../config/versioning.ts';

export const RUNTIME_SECURITY_CONTRACT_VERSION = 'f2.10.v1' as const;

export type TrustBoundaryId =
  | 'tb.external-entrypoint'
  | 'tb.internal-components'
  | 'tb.configuration-sources'
  | 'tb.infrastructure-deps'
  | 'tb.background-ipc'
  | 'tb.diagnostics-observability';

export type TrustLevel =
  | 'untrusted'
  | 'sanitized_outbound'
  | 'restricted_adapter'
  | 'isolated_role'
  | 'validated_config'
  | 'validated_runtime'
  | 'trusted_internal';

export type RuntimeCapability =
  | 'http_serving'
  | 'health_endpoint'
  | 'config_read'
  | 'diagnostics_emit'
  | 'worker_execution'
  | 'scheduler_execution'
  | 'cli_execution'
  | 'raw_secret_access_in_business'
  | 'live_db_direct_query'
  | 'profile_switch';

export type RuntimeSecurityErrorCode =
  | 'SEC_BOUNDARY_VIOLATION'
  | 'SEC_PRIVILEGE_ESCALATION'
  | 'SEC_ROLE_ISOLATION_VIOLATION'
  | 'SEC_UNTRUSTED_INPUT_REJECTED'
  | 'SEC_CONFIG_INTEGRITY_VIOLATION'
  | 'SEC_STATE_MUTATION_BLOCKED'
  | 'SEC_EXCEPTION_UNGOVERNED';

export interface TrustBoundaryDefinition {
  readonly id: TrustBoundaryId;
  readonly name: string;
  readonly ingressTrustLevel: TrustLevel;
  readonly egressTrustLevel: TrustLevel;
  readonly ownerId: string;
  readonly description: string;
  readonly requiredControls: readonly string[];
}

export interface BoundaryInteractionRule {
  readonly source: TrustBoundaryId;
  readonly target: TrustBoundaryId;
  readonly permitted: boolean;
  readonly requiredControls: readonly string[];
  readonly rationale: string;
}

export interface RoleSecurityPolicy {
  readonly role: ProcessRole;
  readonly secretAccessBoundary: 'validated_config_only';
  readonly allowedCapabilities: readonly RuntimeCapability[];
  readonly deniedCapabilities: readonly RuntimeCapability[];
  readonly maxNetworkListeners: 0 | 1;
}

export interface ThreatModelEntry {
  readonly id: string;
  readonly title: string;
  readonly boundary: TrustBoundaryId;
  readonly severity: 'high' | 'medium' | 'low';
  readonly attackSurface: string;
  readonly trustAssumption: string;
  readonly mitigations: readonly string[];
  readonly enforcedBy: string;
  readonly residualRisk: string;
}

export interface SecurityExceptionRecord {
  readonly id: string;
  readonly ownerId: string;
  readonly path: string;
  readonly status: 'approved_baseline' | 'pending_review';
  readonly riskLevel: 'low' | 'medium' | 'high';
  readonly rationale: string;
  readonly evidence: string;
  readonly reviewTrigger: string;
}

export interface SafeSecurityDiagnostic {
  readonly contractVersion: typeof RUNTIME_SECURITY_CONTRACT_VERSION;
  readonly eventName: 'runtime.security.violation';
  readonly severity: 'ERROR' | 'WARN';
  readonly errorClassification: F1FailureClassification;
  readonly errorCode: RuntimeSecurityErrorCode;
  readonly boundary?: TrustBoundaryId;
  readonly role?: ProcessRole;
  readonly safeMessage: string;
  readonly containsSensitiveData: false;
}

export interface RuntimeSecurityPosture {
  readonly contractVersion: typeof RUNTIME_SECURITY_CONTRACT_VERSION;
  readonly postureId: string;
  readonly role: ProcessRole;
  readonly environmentProfileId: EnvironmentProfileId;
  readonly schemaVersion: typeof CONFIGURATION_SCHEMA_VERSION;
  readonly profileContractVersion: typeof ENVIRONMENT_PROFILE_CONTRACT_VERSION;
  readonly precedencePolicyVersion: typeof CONFIGURATION_PRECEDENCE_POLICY_VERSION;
  readonly versionRegistryVersion: typeof CONFIGURATION_VERSION_REGISTRY_VERSION;
  readonly secretAccessBoundary: 'validated_config_only';
  readonly allowedCapabilities: readonly RuntimeCapability[];
  readonly configurationFrozen: true;
  readonly roleIsolated: true;
  readonly immutable: true;
}

export interface RuntimeSecurityMetadata {
  readonly contractVersion: typeof RUNTIME_SECURITY_CONTRACT_VERSION;
  readonly implementsAuthentication: false;
  readonly implementsAuthorization: false;
  readonly implementsTenantIsolation: false;
  readonly implementsSecretsProvider: false;
  readonly claimsRegulatoryCompliance: false;
  readonly preservesSingleCompositionRoot: true;
  readonly reusesF1ErrorAndObservability: true;
}

export class RuntimeSecurityError extends Error {
  readonly code: RuntimeSecurityErrorCode;
  readonly classification: F1FailureClassification;
  readonly boundary?: TrustBoundaryId;
  readonly role?: ProcessRole;
  readonly contractVersion: typeof RUNTIME_SECURITY_CONTRACT_VERSION;

  constructor(
    code: RuntimeSecurityErrorCode,
    classification: F1FailureClassification,
    message: string,
    options: {
      readonly boundary?: TrustBoundaryId;
      readonly role?: ProcessRole;
    } = {},
  ) {
    super(redactSensitiveValue(message));
    this.name = 'RuntimeSecurityError';
    this.code = code;
    this.classification = classification;
    this.boundary = options.boundary;
    this.role = options.role;
    this.contractVersion = RUNTIME_SECURITY_CONTRACT_VERSION;
  }
}

export const TRUST_LEVEL_RANKS: Readonly<Record<TrustLevel, number>> = Object.freeze({
  untrusted: 0,
  sanitized_outbound: 1,
  restricted_adapter: 2,
  isolated_role: 2,
  validated_config: 3,
  validated_runtime: 4,
  trusted_internal: 5,
});

export const TRUST_BOUNDARIES: Readonly<Record<TrustBoundaryId, TrustBoundaryDefinition>> = deepFreeze({
  'tb.external-entrypoint': {
    id: 'tb.external-entrypoint',
    name: 'External Inputs & Runtime Entrypoints',
    ingressTrustLevel: 'untrusted',
    egressTrustLevel: 'validated_runtime',
    ownerId: 'mod.server.entry',
    description: 'HTTP requests, CLI arguments, and process launch signals entering the runtime host.',
    requiredControls: ['input_normalization', 'prototype_pollution_guard', 'schema_validation'],
  },
  'tb.internal-components': {
    id: 'tb.internal-components',
    name: 'Internal Application Components',
    ingressTrustLevel: 'validated_runtime',
    egressTrustLevel: 'trusted_internal',
    ownerId: 'mod.server.entry',
    description: 'DI-wired Composition Root components operating within F2.01 layered dependency rules.',
    requiredControls: ['composition_root_only', 'role_capability_check', 'immutable_config'],
  },
  'tb.configuration-sources': {
    id: 'tb.configuration-sources',
    name: 'Configuration Sources & Resolved Configuration',
    ingressTrustLevel: 'untrusted',
    egressTrustLevel: 'validated_config',
    ownerId: 'mod.server.config',
    description: 'Environment snapshots and source adapters feeding the F2.05–F2.09 pipeline.',
    requiredControls: ['f206_schema_validation', 'f207_profile_isolation', 'f208_precedence_lock', 'f209_version_check'],
  },
  'tb.infrastructure-deps': {
    id: 'tb.infrastructure-deps',
    name: 'Infrastructure & External Dependencies',
    ingressTrustLevel: 'restricted_adapter',
    egressTrustLevel: 'restricted_adapter',
    ownerId: 'mod.server.db',
    description: 'Vendor-neutral ports/adapters isolating future databases, brokers, and external providers.',
    requiredControls: ['ports_and_adapters', 'no_direct_business_access', 'env_host_isolation'],
  },
  'tb.background-ipc': {
    id: 'tb.background-ipc',
    name: 'Background Execution & Process Communication',
    ingressTrustLevel: 'isolated_role',
    egressTrustLevel: 'isolated_role',
    ownerId: 'mod.server.entry',
    description: 'Isolated worker, scheduler, and CLI process roles separated from the API runtime.',
    requiredControls: ['single_role_isolation', 'no_api_listener_in_non_api'],
  },
  'tb.diagnostics-observability': {
    id: 'tb.diagnostics-observability',
    name: 'Diagnostic & Observability Outputs',
    ingressTrustLevel: 'sanitized_outbound',
    egressTrustLevel: 'sanitized_outbound',
    ownerId: 'mod.server.middleware',
    description: 'Structured logs, health summaries, and failure diagnostics governed by F1.27/F1.28.',
    requiredControls: ['redaction', 'f127_classification', 'no_stack_or_secret_leak'],
  },
});

export const BOUNDARY_INTERACTION_RULES: readonly BoundaryInteractionRule[] = deepFreeze([
  {
    source: 'tb.external-entrypoint',
    target: 'tb.internal-components',
    permitted: true,
    requiredControls: ['input_normalization', 'prototype_pollution_guard', 'schema_validation'],
    rationale: 'Untrusted external inputs must pass normalization and schema checks before entering internal components.',
  },
  {
    source: 'tb.configuration-sources',
    target: 'tb.internal-components',
    permitted: true,
    requiredControls: ['f206_schema_validation', 'f207_profile_isolation', 'f208_precedence_lock', 'f209_version_check'],
    rationale: 'Internal components consume only validated, immutable, version-compatible configuration snapshots.',
  },
  {
    source: 'tb.internal-components',
    target: 'tb.infrastructure-deps',
    permitted: true,
    requiredControls: ['ports_and_adapters', 'env_host_isolation'],
    rationale: 'Only internal runtime host/service layers invoke infrastructure adapters via explicit ports.',
  },
  {
    source: 'tb.internal-components',
    target: 'tb.diagnostics-observability',
    permitted: true,
    requiredControls: ['redaction', 'f127_classification', 'no_stack_or_secret_leak'],
    rationale: 'All outbound diagnostics must be classified and redacted before leaving the runtime.',
  },
  {
    source: 'tb.background-ipc',
    target: 'tb.diagnostics-observability',
    permitted: true,
    requiredControls: ['redaction', 'f127_classification'],
    rationale: 'Isolated background roles may emit redacted structured diagnostics.',
  },
  {
    source: 'tb.configuration-sources',
    target: 'tb.background-ipc',
    permitted: true,
    requiredControls: ['f206_schema_validation', 'f207_profile_isolation', 'single_role_isolation'],
    rationale: 'Background roles receive role-scoped validated configuration only.',
  },
  {
    source: 'tb.external-entrypoint',
    target: 'tb.infrastructure-deps',
    permitted: false,
    requiredControls: [],
    rationale: 'External inputs must never bypass internal validation to reach infrastructure directly.',
  },
  {
    source: 'tb.external-entrypoint',
    target: 'tb.configuration-sources',
    permitted: false,
    requiredControls: [],
    rationale: 'External inputs must never mutate or inject runtime configuration sources.',
  },
  {
    source: 'tb.diagnostics-observability',
    target: 'tb.internal-components',
    permitted: false,
    requiredControls: [],
    rationale: 'Diagnostic sinks are outbound-only and cannot feed control paths.',
  },
]);

export const ROLE_SECURITY_POLICIES: Readonly<Record<ProcessRole, RoleSecurityPolicy>> = deepFreeze({
  api: {
    role: 'api',
    secretAccessBoundary: 'validated_config_only',
    allowedCapabilities: ['http_serving', 'health_endpoint', 'config_read', 'diagnostics_emit'],
    deniedCapabilities: [
      'worker_execution',
      'scheduler_execution',
      'cli_execution',
      'raw_secret_access_in_business',
      'live_db_direct_query',
      'profile_switch',
    ],
    maxNetworkListeners: 1,
  },
  worker: {
    role: 'worker',
    secretAccessBoundary: 'validated_config_only',
    allowedCapabilities: ['config_read', 'diagnostics_emit'],
    deniedCapabilities: [
      'http_serving',
      'health_endpoint',
      'scheduler_execution',
      'cli_execution',
      'raw_secret_access_in_business',
      'live_db_direct_query',
      'profile_switch',
    ],
    maxNetworkListeners: 0,
  },
  scheduler: {
    role: 'scheduler',
    secretAccessBoundary: 'validated_config_only',
    allowedCapabilities: ['config_read', 'diagnostics_emit'],
    deniedCapabilities: [
      'http_serving',
      'health_endpoint',
      'worker_execution',
      'cli_execution',
      'raw_secret_access_in_business',
      'live_db_direct_query',
      'profile_switch',
    ],
    maxNetworkListeners: 0,
  },
  cli: {
    role: 'cli',
    secretAccessBoundary: 'validated_config_only',
    allowedCapabilities: ['config_read', 'diagnostics_emit'],
    deniedCapabilities: [
      'http_serving',
      'health_endpoint',
      'worker_execution',
      'scheduler_execution',
      'raw_secret_access_in_business',
      'live_db_direct_query',
      'profile_switch',
    ],
    maxNetworkListeners: 0,
  },
});

export const RUNTIME_THREAT_MODEL: readonly ThreatModelEntry[] = deepFreeze([
  {
    id: 'TM-RT-01',
    title: 'Prototype pollution & malformed input injection',
    boundary: 'tb.external-entrypoint',
    severity: 'high',
    attackSurface: 'Untrusted objects entering runtime entrypoints and config sources.',
    trustAssumption: 'All external inputs are untrusted until explicitly normalized and validated.',
    mitigations: ['Object.getOwnPropertyNames() scanning', 'Rejection of __proto__/constructor/prototype', 'Control-char & length caps'],
    enforcedBy: 'validateUntrustedRuntimeInput() & F2.06 validateExactKeys()',
    residualRisk: 'Low within validated runtime boundaries; HTTP route handlers still enforce domain schemas.',
  },
  {
    id: 'TM-RT-02',
    title: 'Cross-role privilege escalation',
    boundary: 'tb.background-ipc',
    severity: 'high',
    attackSurface: 'Non-API roles attempting to bind HTTP listeners or invoke disallowed capabilities.',
    trustAssumption: 'Each process executes strictly one declared role.',
    mitigations: ['ROLE_SECURITY_POLICIES capability deny list', 'Non-API port forced to null', 'Isolated per-role DI container'],
    enforcedBy: 'assertRoleCapability() & Composition Root role registration',
    residualRisk: 'Worker/scheduler/cli execution engines remain deferred (F2.14/F2.23).',
  },
  {
    id: 'TM-RT-03',
    title: 'Configuration poisoning & silent fallback',
    boundary: 'tb.configuration-sources',
    severity: 'high',
    attackSurface: 'Malformed, null, empty, or conflicting higher-priority config values.',
    trustAssumption: 'Higher-priority sources may be misconfigured or hostile.',
    mitigations: ['Fail-closed precedence policy f2.08.v1', 'Same-tier conflict rejection', 'No fallback on malformed/prohibited values'],
    enforcedBy: 'resolveRuntimeConfigurationWithPrecedence()',
    residualRisk: 'Low; runtime hot reload remains disabled.',
  },
  {
    id: 'TM-RT-04',
    title: 'Cross-environment contamination (test targeting production)',
    boundary: 'tb.infrastructure-deps',
    severity: 'high',
    attackSurface: 'Misconfigured DB hosts, origins, or dev/test flags crossing environment tiers.',
    trustAssumption: 'Environment identity must be explicit and immutable per runtime instance.',
    mitigations: ['F2.07 profile host/origin/SSL restrictions', 'memory_test blocked in staging/production', 'DEV_BYPASS_AUTH & TLS disable blocked'],
    enforcedBy: 'resolveAndValidateEnvironmentProfile() & createEnvironmentProfileGuard()',
    residualRisk: 'Host-pattern checks complement (do not replace) network/IAM isolation in cloud deployment.',
  },
  {
    id: 'TM-RT-05',
    title: 'Contract downgrade or incompatible version injection',
    boundary: 'tb.configuration-sources',
    severity: 'medium',
    attackSurface: 'Older, future, or mismatched schema/profile/policy versions entering bootstrap.',
    trustAssumption: 'No automatic or silent migrations are allowed.',
    mitigations: ['F2.09 registry compatibility matrix', 'Fail-closed rejection of older/future/ambiguous versions'],
    enforcedBy: 'assessVersionedRuntimeConfiguration()',
    residualRisk: 'Zero concrete migrations exist until a future version transition occurs.',
  },
  {
    id: 'TM-RT-06',
    title: 'Secret and sensitive-data leakage in diagnostics',
    boundary: 'tb.diagnostics-observability',
    severity: 'high',
    attackSurface: 'Error messages, provenance logs, and exception summaries.',
    trustAssumption: 'Logs and diagnostics are readable by broader operational surfaces.',
    mitigations: ['redactSensitiveValue() across all error/diagnostic paths', 'No raw stack traces or secret values returned'],
    enforcedBy: 'toSafeSecurityDiagnostic() & RuntimeSecurityError',
    residualRisk: 'Full external secret provider & rotation deferred to F2.11–F2.13.',
  },
  {
    id: 'TM-RT-07',
    title: 'Unauthorized runtime state mutation & cross-instance leakage',
    boundary: 'tb.internal-components',
    severity: 'medium',
    attackSurface: 'Consumers mutating shared config snapshots or leaking state across parallel instances.',
    trustAssumption: 'Per-instance DI containers and deeply frozen snapshots isolate runtime state.',
    mitigations: ['Deep Object.freeze verification', 'Per-process DiContainer instantiation', 'Zero global mutable runtime state'],
    enforcedBy: 'verifyRuntimeSecurityPosture()',
    residualRisk: 'RT-EX-01 singleton event bus remains a governed baseline exception.',
  },
  {
    id: 'TM-RT-08',
    title: 'Unauthorized cross-boundary access bypassing Composition Root',
    boundary: 'tb.internal-components',
    severity: 'medium',
    attackSurface: 'Modules skipping validation or invoking infrastructure directly from external inputs.',
    trustAssumption: 'All runtime wiring occurs inside the single Composition Root.',
    mitigations: ['Explicit BOUNDARY_INTERACTION_RULES', 'F2.01/F2.03/F2.05 static architecture validators'],
    enforcedBy: 'assertBoundaryInteraction() & f2:verify:runtime-security-architecture',
    residualRisk: 'Tenant isolation, authN, and authZ are explicitly deferred to F7.',
  },
]);

export const RUNTIME_SECURITY_EXCEPTIONS: readonly SecurityExceptionRecord[] = deepFreeze([
  {
    id: 'RT-EX-01',
    ownerId: 'mod.server.events',
    path: 'server/events/eventBus.ts',
    status: 'approved_baseline',
    riskLevel: 'low',
    rationale: 'Pre-existing exported domainEventBus singleton retained for backward compatibility with Phase 1–5 event wiring.',
    evidence: 'Verified untouched across F2.01–F2.10 validators; zero secret storage or cross-process side effects.',
    reviewTrigger: 'Replace with per-runtime injected event bus adapter during durable messaging implementation (F2.23+).',
  },
]);

export const RUNTIME_SECURITY_METADATA: RuntimeSecurityMetadata = Object.freeze({
  contractVersion: RUNTIME_SECURITY_CONTRACT_VERSION,
  implementsAuthentication: false,
  implementsAuthorization: false,
  implementsTenantIsolation: false,
  implementsSecretsProvider: false,
  claimsRegulatoryCompliance: false,
  preservesSingleCompositionRoot: true,
  reusesF1ErrorAndObservability: true,
});

const DANGEROUS_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const CONTROL_CHAR_PATTERN = /[\x00-\x1f\x7f]/;

/**
 * Enforces explicit permitted/prohibited cross-boundary interactions.
 */
export function assertBoundaryInteraction(
  source: TrustBoundaryId,
  target: TrustBoundaryId,
  providedControls: readonly string[] = [],
): BoundaryInteractionRule {
  const rule = BOUNDARY_INTERACTION_RULES.find((r) => r.source === source && r.target === target);
  if (!rule || !rule.permitted) {
    throw new RuntimeSecurityError(
      'SEC_BOUNDARY_VIOLATION',
      'AUTHORIZATION',
      `Prohibited trust-boundary interaction from "${source}" to "${target}".`,
      { boundary: target },
    );
  }
  const controlSet = new Set(providedControls);
  for (const required of rule.requiredControls) {
    if (!controlSet.has(required)) {
      throw new RuntimeSecurityError(
        'SEC_BOUNDARY_VIOLATION',
        'VALIDATION',
        `Trust-boundary interaction "${source}" -> "${target}" missing required control "${required}".`,
        { boundary: target },
      );
    }
  }
  return rule;
}

/**
 * Enforces least-privilege capabilities per process role.
 */
export function assertRoleCapability(role: ProcessRole, capability: RuntimeCapability): void {
  const policy = ROLE_SECURITY_POLICIES[role];
  if (!policy) {
    throw new RuntimeSecurityError(
      'SEC_ROLE_ISOLATION_VIOLATION',
      'VALIDATION',
      `Unsupported process role "${String(role)}".`,
      { boundary: 'tb.background-ipc' },
    );
  }
  if (!policy.allowedCapabilities.includes(capability) || policy.deniedCapabilities.includes(capability)) {
    throw new RuntimeSecurityError(
      'SEC_PRIVILEGE_ESCALATION',
      'AUTHORIZATION',
      `Process role "${role}" is denied capability "${capability}".`,
      { boundary: 'tb.background-ipc', role },
    );
  }
}

/**
 * Validates and normalizes untrusted plain-object inputs at runtime boundaries.
 * Rejects prototype-pollution keys, control chars, oversized strings, unknown keys,
 * and functions/symbols without echoing raw sensitive payloads.
 */
export function validateUntrustedRuntimeInput(
  input: unknown,
  options: {
    readonly allowedKeys?: readonly string[];
    readonly maxStringLength?: number;
  } = {},
): Readonly<Record<string, string | number | boolean | null>> {
  const maxLen = options.maxStringLength ?? 1024;
  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    throw new RuntimeSecurityError(
      'SEC_UNTRUSTED_INPUT_REJECTED',
      'VALIDATION',
      'Untrusted runtime input must be a plain object.',
      { boundary: 'tb.external-entrypoint' },
    );
  }
  const proto = Object.getPrototypeOf(input);
  if (proto !== Object.prototype && proto !== null) {
    throw new RuntimeSecurityError(
      'SEC_UNTRUSTED_INPUT_REJECTED',
      'VALIDATION',
      'Untrusted runtime input rejected non-plain prototype.',
      { boundary: 'tb.external-entrypoint' },
    );
  }

  const allowed = options.allowedKeys ? new Set(options.allowedKeys) : null;
  const normalized: Record<string, string | number | boolean | null> = {};
  const record = input as Record<string, unknown>;

  for (const key of Object.getOwnPropertyNames(record)) {
    if (DANGEROUS_KEYS.has(key)) {
      throw new RuntimeSecurityError(
        'SEC_UNTRUSTED_INPUT_REJECTED',
        'VALIDATION',
        `Forbidden prototype-pollution key "${key}" rejected at runtime boundary.`,
        { boundary: 'tb.external-entrypoint' },
      );
    }
    if (CONTROL_CHAR_PATTERN.test(key) || key.length === 0 || key.length > 128) {
      throw new RuntimeSecurityError(
        'SEC_UNTRUSTED_INPUT_REJECTED',
        'VALIDATION',
        'Invalid key format rejected at runtime boundary.',
        { boundary: 'tb.external-entrypoint' },
      );
    }
    if (allowed && !allowed.has(key)) {
      throw new RuntimeSecurityError(
        'SEC_UNTRUSTED_INPUT_REJECTED',
        'VALIDATION',
        `Unknown key "${key}" rejected at runtime boundary.`,
        { boundary: 'tb.external-entrypoint' },
      );
    }

    const val = record[key];
    if (typeof val === 'string') {
      if (CONTROL_CHAR_PATTERN.test(val) || val.length > maxLen) {
        throw new RuntimeSecurityError(
          'SEC_UNTRUSTED_INPUT_REJECTED',
          'VALIDATION',
          `String value for "${key}" failed control-char or length (${maxLen}) check.`,
          { boundary: 'tb.external-entrypoint' },
        );
      }
      normalized[key] = val.trim();
    } else if (typeof val === 'number') {
      if (!Number.isFinite(val)) {
        throw new RuntimeSecurityError(
          'SEC_UNTRUSTED_INPUT_REJECTED',
          'VALIDATION',
          `Non-finite number rejected for "${key}".`,
          { boundary: 'tb.external-entrypoint' },
        );
      }
      normalized[key] = val;
    } else if (typeof val === 'boolean' || val === null) {
      normalized[key] = val;
    } else {
      throw new RuntimeSecurityError(
        'SEC_UNTRUSTED_INPUT_REJECTED',
        'VALIDATION',
        `Unsupported value type "${typeof val}" rejected for "${key}".`,
        { boundary: 'tb.external-entrypoint' },
      );
    }
  }

  return Object.freeze(normalized);
}

/** Verifies an exception ID is registered and governed with owner and evidence. */
export function assertExceptionGoverned(exceptionId: string): SecurityExceptionRecord {
  const rec = RUNTIME_SECURITY_EXCEPTIONS.find((e) => e.id === exceptionId);
  if (!rec || !rec.ownerId.trim() || !rec.evidence.trim() || !rec.reviewTrigger.trim()) {
    throw new RuntimeSecurityError(
      'SEC_EXCEPTION_UNGOVERNED',
      'AUTHORIZATION',
      `Security exception "${redactSensitiveValue(exceptionId)}" is not governed by an approved record.`,
      { boundary: 'tb.internal-components' },
    );
  }
  return rec;
}

/**
 * Produces a redacted, F1.27/F1.28-aligned diagnostic payload without stack
 * traces, raw secrets, or internal sensitive state.
 */
export function toSafeSecurityDiagnostic(error: unknown): SafeSecurityDiagnostic {
  if (error instanceof RuntimeSecurityError) {
    return Object.freeze({
      contractVersion: RUNTIME_SECURITY_CONTRACT_VERSION,
      eventName: 'runtime.security.violation' as const,
      severity: 'ERROR' as const,
      errorClassification: error.classification,
      errorCode: error.code,
      boundary: error.boundary,
      role: error.role,
      safeMessage: redactSensitiveValue(error.message),
      containsSensitiveData: false as const,
    });
  }
  return Object.freeze({
    contractVersion: RUNTIME_SECURITY_CONTRACT_VERSION,
    eventName: 'runtime.security.violation' as const,
    severity: 'ERROR' as const,
    errorClassification: 'INTERNAL' as const,
    errorCode: 'SEC_CONFIG_INTEGRITY_VIOLATION' as const,
    safeMessage: 'Runtime security verification failed safely.',
    containsSensitiveData: false as const,
  });
}

/**
 * Verifies complete runtime security posture across configuration immutability,
 * F2.06 schema validity, F2.07 profile isolation, F2.09 version compatibility,
 * and least-privilege role capabilities before bootstrap proceeds.
 */
export function verifyRuntimeSecurityPosture(options: {
  readonly snapshot: RuntimeConfigurationSnapshot;
  readonly expectedRole: ProcessRole;
  readonly resolvedProfile?: ResolvedEnvironmentProfile;
  readonly rawEnv?: Readonly<Record<string, string | undefined>>;
}): RuntimeSecurityPosture {
  const { snapshot, expectedRole, resolvedProfile, rawEnv } = options;

  // 1. Immutability / anti-mutation invariant
  const requiredFrozen = [
    snapshot,
    snapshot.application,
    snapshot.runtime,
    snapshot.infrastructure,
    snapshot.features,
    snapshot.environment,
    snapshot.ownership,
  ];
  for (const part of requiredFrozen) {
    if (!Object.isFrozen(part)) {
      throw new RuntimeSecurityError(
        'SEC_STATE_MUTATION_BLOCKED',
        'AUTHORIZATION',
        'Mutable runtime configuration snapshot rejected by security posture check.',
        { boundary: 'tb.configuration-sources', role: expectedRole },
      );
    }
  }

  // 2. Role isolation invariant
  if (snapshot.runtime.role !== expectedRole || snapshot.runtime.processIsolation !== 'single_role') {
    throw new RuntimeSecurityError(
      'SEC_ROLE_ISOLATION_VIOLATION',
      'AUTHORIZATION',
      `Runtime role isolation mismatch: expected "${expectedRole}", observed "${snapshot.runtime.role}".`,
      { boundary: 'tb.background-ipc', role: expectedRole },
    );
  }

  // 3. F2.06 + F2.07 + F2.09 trust-boundary checks
  assertValidRuntimeConfiguration(snapshot, { expectedRole });
  const profile =
    resolvedProfile ??
    resolveAndValidateEnvironmentProfile(snapshot, {
      rawEnv,
      expectedRole,
    });
  assessVersionedRuntimeConfiguration(snapshot, {
    environmentProfileId: profile.id,
    expectedRole,
  });

  // 4. Enforce permitted configuration->internal interaction explicitly
  assertBoundaryInteraction('tb.configuration-sources', 'tb.internal-components', [
    'f206_schema_validation',
    'f207_profile_isolation',
    'f208_precedence_lock',
    'f209_version_check',
  ]);

  // 5. Enforce least-privilege capability checks
  const policy = ROLE_SECURITY_POLICIES[expectedRole];
  if (expectedRole === 'api') {
    assertRoleCapability('api', 'http_serving');
  } else if (snapshot.features.apiServingEnabled || snapshot.runtime.port !== null) {
    throw new RuntimeSecurityError(
      'SEC_PRIVILEGE_ESCALATION',
      'AUTHORIZATION',
      `Non-API role "${expectedRole}" cannot enable HTTP serving or listen on a TCP port.`,
      { boundary: 'tb.background-ipc', role: expectedRole },
    );
  }

  return deepFreeze({
    contractVersion: RUNTIME_SECURITY_CONTRACT_VERSION,
    postureId: redactSensitiveValue(`sec:${profile.id}:${expectedRole}:${snapshot.sourceId}`),
    role: expectedRole,
    environmentProfileId: profile.id,
    schemaVersion: CONFIGURATION_SCHEMA_VERSION,
    profileContractVersion: ENVIRONMENT_PROFILE_CONTRACT_VERSION,
    precedencePolicyVersion: CONFIGURATION_PRECEDENCE_POLICY_VERSION,
    versionRegistryVersion: CONFIGURATION_VERSION_REGISTRY_VERSION,
    secretAccessBoundary: policy.secretAccessBoundary,
    allowedCapabilities: [...policy.allowedCapabilities],
    configurationFrozen: true as const,
    roleIsolated: true as const,
    immutable: true as const,
  });
}
