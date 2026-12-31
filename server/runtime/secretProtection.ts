/**
 * DISTROVA F2.12 — Secret Protection, Access & Redaction.
 *
 * Extends F2.10 runtime security boundaries and F2.11 provider-neutral secrets
 * contracts with:
 *   - Authoritative secret-handling policy & sensitivity classifications.
 *   - Declared-dependency least-privilege access leases with F2.03 disposal ownership.
 *   - Best-effort byte-buffer wiping on disposal with honest Node.js/V8 GC limitations.
 *   - Centralized context-aware deep redaction (logs, exceptions, stacks, validation,
 *     diagnostics, configuration provenance, metrics, tracing, HTTP responses, snapshots).
 *   - Synthetic leakage detection (raw, URL-encoded, base64-encoded variants).
 *   - Guards preventing secret-bearing handles/leases from entering config or persistence.
 *   - Per-runtime session isolation (zero global mutable stores or duplicate registries).
 *
 * Stop boundary:
 *   - Does NOT implement secret rotation, expiry, or automated refresh (F2.13).
 *   - Does NOT implement authentication or tenant authorization (F7).
 *   - Does NOT implement custom cryptography or claim guaranteed RAM zeroization.
 *   - Zero direct `process.env` reads, zero global mutable state, zero `Math.random()`.
 */

import type { DisposalOwnership } from './container.ts';
import type { F1FailureClassification, ProcessRole } from './types.ts';
import { deepFreeze } from '../config/architecture.ts';
import { redactSensitiveValue } from '../config/schema.ts';
import { assertBoundaryInteraction, assertRoleCapability, RUNTIME_SECURITY_CONTRACT_VERSION } from './security.ts';
import {
  assertNoSecretValuesInConfig,
  redactReferenceId,
  SECRETS_PROVIDER_CONTRACT_VERSION,
  type ResolvedSecretHandle,
  type SecretBundle,
} from './secrets.ts';

export const SECRET_PROTECTION_CONTRACT_VERSION = 'f2.12.v1' as const;
const REDACTED = '[REDACTED]' as const;
const REDACTION_FAILED_SAFE = '[REDACTION_FAILED_SAFE]' as const;
const SECRET_HANDLE_BRAND = Symbol('distrova.secret.protected');

export type SecretSensitivityClass =
  | 'restricted_credential'
  | 'confidential_token'
  | 'internal_identifier'
  | 'non_secret_metadata';

export type RedactionContext =
  | 'log' | 'exception' | 'validation' | 'diagnostic'
  | 'provenance' | 'metrics' | 'trace' | 'http' | 'snapshot';

export type SecretProtectionErrorCode =
  | 'SECRET_UNDECLARED_DEPENDENCY'
  | 'SECRET_LEASE_DISPOSED'
  | 'SECRET_SESSION_DISPOSED'
  | 'SECRET_SESSION_MISMATCH'
  | 'SECRET_ACCESS_DENIED'
  | 'SECRET_OBJECT_FORBIDDEN_IN_SINK'
  | 'SECRET_LEAK_DETECTED'
  | 'SECRET_REDACTION_FAILURE';

export interface SecretSensitivityPolicy {
  readonly classification: SecretSensitivityClass;
  readonly allowInLogs: boolean;
  readonly allowInMetricsOrTraces: boolean;
  readonly allowInHttpResponse: boolean;
  readonly allowInConfigOrProvenance: boolean;
  readonly requireDeclaredDependency: boolean;
  readonly requireLeaseDisposal: boolean;
  readonly maskReferences: boolean;
}

export interface SecretProtectionMetadata {
  readonly contractVersion: typeof SECRET_PROTECTION_CONTRACT_VERSION;
  readonly securityContractVersion: typeof RUNTIME_SECURITY_CONTRACT_VERSION;
  readonly secretsContractVersion: typeof SECRETS_PROVIDER_CONTRACT_VERSION;
  readonly implementsSecretRotation: false;
  readonly implementsExpiryManagement: false;
  readonly implementsAutomatedRefresh: false;
  readonly implementsAuthentication: false;
  readonly implementsTenantAuthorization: false;
  readonly implementsCustomCryptography: false;
  readonly guaranteesMemoryZeroization: false;
  readonly preservesSingleAccessBoundary: true;
  readonly reusesF210AndF211: true;
}

export interface SecretAccessDiagnostic {
  readonly contractVersion: typeof SECRET_PROTECTION_CONTRACT_VERSION;
  readonly sessionId: string;
  readonly providerId: string;
  readonly redactedReferenceId: string;
  readonly role: ProcessRole;
  readonly componentId: string;
  readonly sensitivityClass: SecretSensitivityClass;
  readonly action: 'lease_acquired' | 'access_granted' | 'access_denied' | 'lease_disposed' | 'session_disposed';
  readonly outcome: 'allowed' | 'denied' | 'disposed';
  readonly containsSecretValue: false;
}

export interface SecretLeakScanResult {
  readonly leaked: boolean;
  readonly matchCount: number;
  readonly matchedEncodings: readonly ('raw' | 'url_encoded' | 'base64')[];
  readonly context: string;
  readonly containsSecretValue: false;
}

export interface SafeErrorOutput {
  readonly contractVersion: typeof SECRET_PROTECTION_CONTRACT_VERSION;
  readonly context: RedactionContext;
  readonly name: string;
  readonly message: string;
  readonly code?: string;
  readonly stack?: string;
  readonly cause?: SafeErrorOutput;
  readonly containsSensitiveData: false;
}

export interface SecretAccessLease {
  readonly leaseId: string;
  readonly sessionId: string;
  readonly redactedReferenceId: string;
  readonly providerId: string;
  readonly ownerId: string;
  readonly componentId: string;
  readonly role: ProcessRole;
  readonly sensitivityClass: SecretSensitivityClass;
  readonly disposalOwnership: DisposalOwnership;
  readonly isDisposed: () => boolean;
  readonly withSecretBytes: <T>(
    consumerComponentId: string,
    consumerRole: ProcessRole,
    declaredReferenceIds: readonly string[],
    fn: (bytes: Uint8Array) => T,
  ) => T;
  readonly withSecretString: <T>(
    consumerComponentId: string,
    consumerRole: ProcessRole,
    declaredReferenceIds: readonly string[],
    fn: (value: string) => T,
  ) => T;
  readonly dispose: () => void;
  readonly toSafeDiagnostics: () => SecretAccessDiagnostic;
  readonly toJSON: () => Readonly<Record<string, unknown>>;
  readonly toString: () => string;
}

export interface ProtectedSecretSession {
  readonly contractVersion: typeof SECRET_PROTECTION_CONTRACT_VERSION;
  readonly sessionId: string;
  readonly role: ProcessRole;
  readonly isDisposed: () => boolean;
  readonly assertSessionIsolation: (expectedSessionId: string) => void;
  readonly acquireLease: (options: {
    readonly referenceId: string;
    readonly ownerId: string;
    readonly componentId: string;
    readonly declaredReferenceIds: readonly string[];
    readonly sensitivityClass: SecretSensitivityClass;
    readonly disposalOwnership?: DisposalOwnership;
  }) => SecretAccessLease;
  readonly getActiveLeaseCount: () => number;
  readonly getDiagnostics: () => readonly SecretAccessDiagnostic[];
  readonly dispose: () => Readonly<{ readonly disposedLeases: number; readonly sessionDisposed: true }>;
  readonly toSafeSummary: () => Readonly<Record<string, unknown>>;
  readonly toJSON: () => Readonly<Record<string, unknown>>;
}

export const SECRET_PROTECTION_METADATA: SecretProtectionMetadata = Object.freeze({
  contractVersion: SECRET_PROTECTION_CONTRACT_VERSION,
  securityContractVersion: RUNTIME_SECURITY_CONTRACT_VERSION,
  secretsContractVersion: SECRETS_PROVIDER_CONTRACT_VERSION,
  implementsSecretRotation: false,
  implementsExpiryManagement: false,
  implementsAutomatedRefresh: false,
  implementsAuthentication: false,
  implementsTenantAuthorization: false,
  implementsCustomCryptography: false,
  guaranteesMemoryZeroization: false,
  preservesSingleAccessBoundary: true,
  reusesF210AndF211: true,
});

export const SECRET_RUNTIME_MEMORY_LIMITATIONS: readonly string[] = Object.freeze([
  'JavaScript strings in V8/Node.js are immutable; copies created by providers or callers remain until garbage collection.',
  'dispose() performs best-effort zeroization of mutable Uint8Array/Buffer backing stores owned by the lease only.',
  'Physical RAM zeroization cannot be guaranteed against OS swap, core dumps, heap snapshots, JIT registers, or GC compaction.',
  'Consumers must avoid persisting resolved secret strings in module variables, closures, logs, or caches.',
]);

export const SECRET_SENSITIVITY_POLICIES: Readonly<Record<SecretSensitivityClass, SecretSensitivityPolicy>> = deepFreeze({
  restricted_credential: {
    classification: 'restricted_credential',
    allowInLogs: false,
    allowInMetricsOrTraces: false,
    allowInHttpResponse: false,
    allowInConfigOrProvenance: false,
    requireDeclaredDependency: true,
    requireLeaseDisposal: true,
    maskReferences: true,
  },
  confidential_token: {
    classification: 'confidential_token',
    allowInLogs: false,
    allowInMetricsOrTraces: false,
    allowInHttpResponse: false,
    allowInConfigOrProvenance: false,
    requireDeclaredDependency: true,
    requireLeaseDisposal: true,
    maskReferences: true,
  },
  internal_identifier: {
    classification: 'internal_identifier',
    allowInLogs: false,
    allowInMetricsOrTraces: false,
    allowInHttpResponse: false,
    allowInConfigOrProvenance: false,
    requireDeclaredDependency: false,
    requireLeaseDisposal: false,
    maskReferences: true,
  },
  non_secret_metadata: {
    classification: 'non_secret_metadata',
    allowInLogs: true,
    allowInMetricsOrTraces: true,
    allowInHttpResponse: true,
    allowInConfigOrProvenance: true,
    requireDeclaredDependency: false,
    requireLeaseDisposal: false,
    maskReferences: false,
  },
});

export const SECRET_HANDLING_POLICY = deepFreeze({
  contractVersion: SECRET_PROTECTION_CONTRACT_VERSION,
  defaultSensitivity: 'restricted_credential' as const,
  failSafeRedactionToken: REDACTION_FAILED_SAFE,
  maxRedactionDepth: 12,
  blockStackInHttpResponses: true,
  blockSecretHandlesInConfigOrPersistence: true,
  requireExplicitComponentDependency: true,
  memoryLimitations: SECRET_RUNTIME_MEMORY_LIMITATIONS,
  sensitivityPolicies: SECRET_SENSITIVITY_POLICIES,
});

const SENSITIVE_FIELD_PATTERN =
  /(?:^|[_-])(?:password|passwd|secret|secretvalue|rawvalue|plaintext|token|apikey|privatekey|authorization|cookie|credential|dsn|bearer)(?:$|[_-])/i;
const SAFE_METADATA_FIELD_PATTERN =
  /^(?:passwordConfigured|secretsManagerEnabled|containsSecretValue|containsSensitiveData|secretAccessBoundary|secretsContractVersion|redactedReferenceId|secretCount)$/i;
const SECRET_REF_IN_TEXT_PATTERN = /sec\.[a-z][a-z0-9_-]{1,31}\.[a-z][a-z0-9_.-]{1,63}/g;

export class SecretProtectionError extends Error {
  readonly code: SecretProtectionErrorCode;
  readonly classification: F1FailureClassification;
  readonly contractVersion: typeof SECRET_PROTECTION_CONTRACT_VERSION;
  readonly redactedReferenceId?: string;
  readonly componentId?: string;
  readonly role?: ProcessRole;

  constructor(
    code: SecretProtectionErrorCode,
    classification: F1FailureClassification,
    message: string,
    options: {
      readonly redactedReferenceId?: string;
      readonly componentId?: string;
      readonly role?: ProcessRole;
    } = {},
  ) {
    super(redactSensitiveValue(message).slice(0, 320));
    this.name = 'SecretProtectionError';
    this.code = code;
    this.classification = classification;
    this.contractVersion = SECRET_PROTECTION_CONTRACT_VERSION;
    this.redactedReferenceId = options.redactedReferenceId;
    this.componentId = options.componentId;
    this.role = options.role;
  }
}

function scrubString(
  input: string,
  knownSecrets: readonly string[],
  context: RedactionContext,
): string {
  let out = redactSensitiveValue(input);
  for (const secret of knownSecrets) {
    if (!secret) continue;
    out = out.split(secret).join(REDACTED);
    const encoded = encodeURIComponent(secret);
    if (encoded !== secret) {
      out = out.split(encoded).join(REDACTED);
    }
    const b64 = Buffer.from(secret, 'utf8').toString('base64');
    if (b64.length >= 4) {
      out = out.split(b64).join(REDACTED);
    }
  }
  out = out.replace(/((?:authorization|cookie|set-cookie|x-api-key)\s*[:=]\s*)[^\r\n,;]+/gi, `$1${REDACTED}`);
  if (context !== 'provenance' || out.includes('sec.')) {
    out = out.replace(SECRET_REF_IN_TEXT_PATTERN, (match) => redactReferenceId(match));
  }
  return out;
}

function isSensitiveKey(key: string): boolean {
  if (SAFE_METADATA_FIELD_PATTERN.test(key)) return false;
  return SENSITIVE_FIELD_PATTERN.test(key);
}

export interface RedactOptions {
  readonly context?: RedactionContext;
  readonly knownSecrets?: readonly string[];
  readonly maxDepth?: number;
}

/**
 * Centralized, context-aware deep redactor handling nested objects, arrays,
 * Maps, Sets, Errors, stack traces, JSON-encoded strings, cycles, and throwing
 * getters. Fails closed to "[REDACTION_FAILED_SAFE]" if redaction itself throws.
 */
export function redactSensitiveValueDeep(input: unknown, options: RedactOptions = {}): unknown {
  const context = options.context ?? 'diagnostic';
  const knownSecrets = options.knownSecrets ?? [];
  const maxDepth = options.maxDepth ?? SECRET_HANDLING_POLICY.maxRedactionDepth;
  const seen = new WeakSet<object>();

  const walk = (value: unknown, depth: number): unknown => {
    try {
      if (depth > maxDepth) return REDACTION_FAILED_SAFE;
      if (value === null || value === undefined) return value;
      if (typeof value === 'boolean' || typeof value === 'number') return value;
      if (typeof value === 'bigint') return value.toString();
      if (typeof value === 'symbol') return '[Symbol]';
      if (typeof value === 'function') return '[Function]';
      if (typeof value === 'string') {
        const trimmed = value.trim();
        if ((trimmed.startsWith('{') && trimmed.endsWith('}')) || (trimmed.startsWith('[') && trimmed.endsWith(']'))) {
          try {
            const parsed: unknown = JSON.parse(trimmed);
            return JSON.stringify(walk(parsed, depth + 1));
          } catch {
            return scrubString(value, knownSecrets, context);
          }
        }
        return scrubString(value, knownSecrets, context);
      }
      if (typeof value !== 'object') return REDACTION_FAILED_SAFE;
      if (seen.has(value)) return '[Circular]';
      seen.add(value);

      if (value instanceof Uint8Array || Buffer.isBuffer(value)) {
        return REDACTED;
      }
      if (value instanceof Date) return value.toISOString();
      if (value instanceof RegExp) return scrubString(value.toString(), knownSecrets, context);
      if (value instanceof Error) {
        return redactErrorForOutput(value, { context, knownSecrets, maxDepth: maxDepth - depth });
      }
      if (Array.isArray(value)) {
        return value.map((item) => walk(item, depth + 1));
      }
      if (value instanceof Set) {
        return [...value].map((item) => walk(item, depth + 1));
      }
      if (value instanceof Map) {
        const out: Record<string, unknown> = {};
        for (const [k, v] of value.entries()) {
          const safeKey = typeof k === 'string' ? scrubString(k, knownSecrets, context) : String(k);
          out[safeKey] = isSensitiveKey(safeKey) ? REDACTED : walk(v, depth + 1);
        }
        return out;
      }

      // Guard against secret handles/leases leaking through object traversal.
      const rec = value as Record<string | symbol, unknown>;
      if (rec[SECRET_HANDLE_BRAND] === true || typeof rec.revealValue === 'function') {
        return '[ProtectedSecretRedacted]';
      }

      const result: Record<string, unknown> = {};
      for (const key of Object.getOwnPropertyNames(value)) {
        if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
        if (context === 'http' && (key === 'stack' || key === 'internalDetails')) continue;
        if (isSensitiveKey(key)) {
          result[key] = REDACTED;
          continue;
        }
        let propVal: unknown;
        try {
          propVal = rec[key];
        } catch {
          result[key] = REDACTION_FAILED_SAFE;
          continue;
        }
        result[key] = walk(propVal, depth + 1);
      }
      return result;
    } catch {
      return REDACTION_FAILED_SAFE;
    }
  };

  return walk(input, 0);
}

/** Redacts an Error (message, stack, code, cause) safely for the target output context. */
export function redactErrorForOutput(err: unknown, options: RedactOptions = {}): SafeErrorOutput {
  const context = options.context ?? 'exception';
  const knownSecrets = options.knownSecrets ?? [];
  const maxDepth = options.maxDepth ?? 4;
  try {
    if (err instanceof Error) {
      const code =
        'code' in err && typeof (err as { code?: unknown }).code === 'string'
          ? scrubString((err as { code: string }).code, knownSecrets, context)
          : undefined;
      const safeStack =
        context !== 'http' && typeof err.stack === 'string'
          ? scrubString(err.stack, knownSecrets, context)
          : undefined;
      const safeCause =
        maxDepth > 0 && 'cause' in err && err.cause !== undefined
          ? redactErrorForOutput(err.cause, { context, knownSecrets, maxDepth: maxDepth - 1 })
          : undefined;
      return Object.freeze({
        contractVersion: SECRET_PROTECTION_CONTRACT_VERSION,
        context,
        name: scrubString(err.name || 'Error', knownSecrets, context),
        message: scrubString(err.message || '', knownSecrets, context),
        ...(code !== undefined ? { code } : {}),
        ...(safeStack !== undefined ? { stack: safeStack } : {}),
        ...(safeCause !== undefined ? { cause: safeCause } : {}),
        containsSensitiveData: false as const,
      });
    }
    return Object.freeze({
      contractVersion: SECRET_PROTECTION_CONTRACT_VERSION,
      context,
      name: 'NonErrorValue',
      message: scrubString(String(err), knownSecrets, context),
      containsSensitiveData: false as const,
    });
  } catch {
    return Object.freeze({
      contractVersion: SECRET_PROTECTION_CONTRACT_VERSION,
      context,
      name: 'RedactionFallback',
      message: REDACTION_FAILED_SAFE,
      containsSensitiveData: false as const,
    });
  }
}

export function redactForLog(payload: unknown, knownSecrets: readonly string[] = []): unknown {
  return redactSensitiveValueDeep(payload, { context: 'log', knownSecrets });
}

export function redactForHttpResponse(payload: unknown, knownSecrets: readonly string[] = []): unknown {
  return redactSensitiveValueDeep(payload, { context: 'http', knownSecrets });
}

export function redactProvenance(payload: unknown, knownSecrets: readonly string[] = []): unknown {
  return redactSensitiveValueDeep(payload, { context: 'provenance', knownSecrets });
}

export function redactForMetricsOrTrace(
  attributes: Readonly<Record<string, unknown>>,
  knownSecrets: readonly string[] = [],
  context: 'metrics' | 'trace' = 'trace',
): Readonly<Record<string, string | number | boolean>> {
  const safe: Record<string, string | number | boolean> = {};
  for (const key of Object.getOwnPropertyNames(attributes)) {
    if (isSensitiveKey(key)) {
      safe[key] = REDACTED;
      continue;
    }
    const val = redactSensitiveValueDeep(attributes[key], { context, knownSecrets, maxDepth: 2 });
    if (typeof val === 'string' || typeof val === 'number' || typeof val === 'boolean') {
      safe[key] = val;
    } else if (val !== null && val !== undefined) {
      safe[key] = REDACTED;
    }
  }
  return Object.freeze(safe);
}

/** Scans serialized output for raw, URL-encoded, or base64-encoded synthetic secrets. */
export function scanForSyntheticSecretLeak(
  output: unknown,
  syntheticSecrets: readonly string[],
  context = 'output',
): SecretLeakScanResult {
  let serialized: string;
  try {
    serialized = typeof output === 'string' ? output : JSON.stringify(output) ?? String(output);
  } catch {
    serialized = String(output);
  }
  let matchCount = 0;
  const encodings = new Set<'raw' | 'url_encoded' | 'base64'>();
  for (const secret of syntheticSecrets) {
    if (!secret) continue;
    if (serialized.includes(secret)) {
      matchCount += 1;
      encodings.add('raw');
    }
    const encoded = encodeURIComponent(secret);
    if (encoded !== secret && serialized.includes(encoded)) {
      matchCount += 1;
      encodings.add('url_encoded');
    }
    const b64 = Buffer.from(secret, 'utf8').toString('base64');
    if (b64.length >= 4 && serialized.includes(b64)) {
      matchCount += 1;
      encodings.add('base64');
    }
  }
  return Object.freeze({
    leaked: matchCount > 0,
    matchCount,
    matchedEncodings: Object.freeze([...encodings]),
    context,
    containsSecretValue: false as const,
  });
}

export function assertNoSecretLeak(
  output: unknown,
  syntheticSecrets: readonly string[],
  context = 'output',
): void {
  const result = scanForSyntheticSecretLeak(output, syntheticSecrets, context);
  if (result.leaked) {
    throw new SecretProtectionError(
      'SECRET_LEAK_DETECTED',
      'AUTHORIZATION',
      `Detected ${result.matchCount} secret leak(s) in "${context}" (${result.matchedEncodings.join(',')}).`,
    );
  }
}

/** Rejects secret handles, leases, or raw secret fields entering config or persistence sinks. */
export function assertNotSecretBearingObject(payload: unknown, sinkLabel = 'configuration'): void {
  assertNoSecretValuesInConfig(payload, sinkLabel);
  const seen = new WeakSet<object>();
  const walk = (value: unknown, pathLabel: string): void => {
    if (value === null || typeof value !== 'object' || seen.has(value)) return;
    seen.add(value);
    if (Array.isArray(value)) {
      value.forEach((item, i) => walk(item, `${pathLabel}[${i}]`));
      return;
    }
    const rec = value as Record<string | symbol, unknown>;
    if (rec[SECRET_HANDLE_BRAND] === true || typeof rec.revealValue === 'function' || typeof rec.withSecretBytes === 'function') {
      throw new SecretProtectionError(
        'SECRET_OBJECT_FORBIDDEN_IN_SINK',
        'AUTHORIZATION',
        `Secret-bearing object rejected from "${pathLabel}".`,
      );
    }
    for (const key of Object.getOwnPropertyNames(value)) {
      walk(rec[key], `${pathLabel}.${key}`);
    }
  };
  walk(payload, sinkLabel);
}

/**
 * Creates a fresh, isolated per-runtime protected secret session layered directly
 * over an F2.11 SecretBundle. Zero global state and zero duplicate secret registry.
 */
export function createProtectedSecretSession(options: {
  readonly role: ProcessRole;
  readonly runtimeInstanceId: string;
  readonly bundle: SecretBundle;
}): ProtectedSecretSession {
  const { role, runtimeInstanceId, bundle } = options;
  assertRoleCapability(role, 'config_read');
  const sessionId = `sec-session:${role}:${redactSensitiveValue(runtimeInstanceId).slice(0, 64)}`;
  const diagnostics: SecretAccessDiagnostic[] = [];
  const activeLeases = new Set<() => void>();
  let leaseCounter = 0;
  let sessionDisposed = false;

  const pushDiag = (entry: Omit<SecretAccessDiagnostic, 'contractVersion' | 'sessionId' | 'containsSecretValue'>): SecretAccessDiagnostic => {
    const frozen = Object.freeze({
      contractVersion: SECRET_PROTECTION_CONTRACT_VERSION,
      sessionId,
      ...entry,
      containsSecretValue: false as const,
    });
    diagnostics.push(frozen);
    return frozen;
  };

  const sessionObj: ProtectedSecretSession = {
    contractVersion: SECRET_PROTECTION_CONTRACT_VERSION,
    sessionId,
    role,
    isDisposed: () => sessionDisposed,
    assertSessionIsolation(expectedSessionId: string): void {
      if (expectedSessionId !== sessionId) {
        throw new SecretProtectionError(
          'SECRET_SESSION_MISMATCH',
          'AUTHORIZATION',
          'Cross-runtime secret session access rejected.',
          { role },
        );
      }
    },
    acquireLease(leaseOpts: {
      readonly referenceId: string;
      readonly ownerId: string;
      readonly componentId: string;
      readonly declaredReferenceIds: readonly string[];
      readonly sensitivityClass: SecretSensitivityClass;
      readonly disposalOwnership?: DisposalOwnership;
    }): SecretAccessLease {
      if (sessionDisposed) {
        throw new SecretProtectionError('SECRET_SESSION_DISPOSED', 'CONFLICT', 'Cannot acquire secret lease from a disposed session.', { role, componentId: leaseOpts.componentId });
      }
      assertBoundaryInteraction('tb.internal-components', 'tb.infrastructure-deps', ['ports_and_adapters', 'env_host_isolation']);
      const redacted = redactReferenceId(leaseOpts.referenceId);
      const policy = SECRET_SENSITIVITY_POLICIES[leaseOpts.sensitivityClass];
      if (policy.requireDeclaredDependency && !leaseOpts.declaredReferenceIds.includes(leaseOpts.referenceId)) {
        pushDiag({
          providerId: 'unverified',
          redactedReferenceId: redacted,
          role,
          componentId: leaseOpts.componentId,
          sensitivityClass: leaseOpts.sensitivityClass,
          action: 'access_denied',
          outcome: 'denied',
        });
        throw new SecretProtectionError(
          'SECRET_UNDECLARED_DEPENDENCY',
          'AUTHORIZATION',
          `Component "${leaseOpts.componentId}" did not declare secret dependency "${redacted}".`,
          { redactedReferenceId: redacted, componentId: leaseOpts.componentId, role },
        );
      }

      const handle: ResolvedSecretHandle = bundle.get(leaseOpts.referenceId);
      // Delegate authorization to F2.11 single access boundary before copying bytes.
      const revealed = handle.revealValue(leaseOpts.componentId, role);
      const byteStore = Buffer.from(revealed, 'utf8');
      leaseCounter += 1;
      const leaseId = `${sessionId}:lease-${leaseCounter}`;
      const disposalOwnership = leaseOpts.disposalOwnership ?? 'container';
      let disposed = false;

      const disposeLease = (): void => {
        if (disposed) return;
        disposed = true;
        // Best-effort wipe of lease-owned mutable byte buffer (V8 string copies remain GC-managed).
        byteStore.fill(0);
        activeLeases.delete(disposeLease);
        pushDiag({
          providerId: handle.metadata.providerId,
          redactedReferenceId: redacted,
          role,
          componentId: leaseOpts.componentId,
          sensitivityClass: leaseOpts.sensitivityClass,
          action: 'lease_disposed',
          outcome: 'disposed',
        });
      };

      activeLeases.add(disposeLease);
      const acquiredDiag = pushDiag({
        providerId: handle.metadata.providerId,
        redactedReferenceId: redacted,
        role,
        componentId: leaseOpts.componentId,
        sensitivityClass: leaseOpts.sensitivityClass,
        action: 'lease_acquired',
        outcome: 'allowed',
      });

      const verifyConsumer = (consumerComponentId: string, consumerRole: ProcessRole, declared: readonly string[]): void => {
        if (sessionDisposed || disposed) {
          throw new SecretProtectionError('SECRET_LEASE_DISPOSED', 'CONFLICT', `Secret lease "${leaseId}" has already been disposed.`, { redactedReferenceId: redacted, componentId: consumerComponentId, role: consumerRole });
        }
        if (consumerRole !== role || consumerComponentId !== leaseOpts.componentId || !declared.includes(leaseOpts.referenceId)) {
          pushDiag({
            providerId: handle.metadata.providerId,
            redactedReferenceId: redacted,
            role: consumerRole,
            componentId: consumerComponentId,
            sensitivityClass: leaseOpts.sensitivityClass,
            action: 'access_denied',
            outcome: 'denied',
          });
          throw new SecretProtectionError(
            'SECRET_ACCESS_DENIED',
            'AUTHORIZATION',
            `Unauthorized lease read for "${redacted}" by role "${consumerRole}" / component "${consumerComponentId}".`,
            { redactedReferenceId: redacted, componentId: consumerComponentId, role: consumerRole },
          );
        }
        pushDiag({
          providerId: handle.metadata.providerId,
          redactedReferenceId: redacted,
          role: consumerRole,
          componentId: consumerComponentId,
          sensitivityClass: leaseOpts.sensitivityClass,
          action: 'access_granted',
          outcome: 'allowed',
        });
      };

      const safeJson = () => Object.freeze({
        contractVersion: SECRET_PROTECTION_CONTRACT_VERSION,
        leaseId,
        sessionId,
        redactedReferenceId: redacted,
        providerId: handle.metadata.providerId,
        ownerId: leaseOpts.ownerId,
        componentId: leaseOpts.componentId,
        role,
        sensitivityClass: leaseOpts.sensitivityClass,
        disposalOwnership,
        disposed,
        containsSecretValue: false as const,
      });

      const leaseObj: SecretAccessLease = {
        leaseId,
        sessionId,
        redactedReferenceId: redacted,
        providerId: handle.metadata.providerId,
        ownerId: leaseOpts.ownerId,
        componentId: leaseOpts.componentId,
        role,
        sensitivityClass: leaseOpts.sensitivityClass,
        disposalOwnership,
        isDisposed: () => disposed,
        withSecretBytes<T>(
          consumerComponentId: string,
          consumerRole: ProcessRole,
          declaredReferenceIds: readonly string[],
          fn: (bytes: Uint8Array) => T,
        ): T {
          verifyConsumer(consumerComponentId, consumerRole, declaredReferenceIds);
          const slice = Uint8Array.from(byteStore);
          try {
            return fn(slice);
          } finally {
            slice.fill(0);
          }
        },
        withSecretString<T>(
          consumerComponentId: string,
          consumerRole: ProcessRole,
          declaredReferenceIds: readonly string[],
          fn: (value: string) => T,
        ): T {
          verifyConsumer(consumerComponentId, consumerRole, declaredReferenceIds);
          return fn(byteStore.toString('utf8'));
        },
        dispose: disposeLease,
        toSafeDiagnostics: () => acquiredDiag,
        toJSON: safeJson,
        toString: () => `[SecretAccessLease ref=${redacted} provider=${handle.metadata.providerId} disposed=${disposed}]`,
      };
      Object.defineProperty(leaseObj, SECRET_HANDLE_BRAND, { value: true, enumerable: false });
      return Object.freeze(leaseObj);
    },
    getActiveLeaseCount: () => activeLeases.size,
    getDiagnostics: () => Object.freeze([...diagnostics]),
    dispose() {
      const count = activeLeases.size;
      for (const fn of [...activeLeases]) fn();
      sessionDisposed = true;
      pushDiag({
        providerId: 'session',
        redactedReferenceId: 'sec.***',
        role,
        componentId: 'rt.svc.secret-protection',
        sensitivityClass: 'non_secret_metadata',
        action: 'session_disposed',
        outcome: 'disposed',
      });
      return Object.freeze({ disposedLeases: count, sessionDisposed: true as const });
    },
    toSafeSummary: () => Object.freeze({
      contractVersion: SECRET_PROTECTION_CONTRACT_VERSION,
      sessionId,
      role,
      activeLeaseCount: activeLeases.size,
      disposed: sessionDisposed,
      containsSecretValue: false as const,
    }),
    toJSON: () => Object.freeze({
      contractVersion: SECRET_PROTECTION_CONTRACT_VERSION,
      sessionId,
      role,
      activeLeaseCount: activeLeases.size,
      disposed: sessionDisposed,
      containsSecretValue: false as const,
    }),
  };

  Object.defineProperty(sessionObj, SECRET_HANDLE_BRAND, { value: true, enumerable: false });
  return Object.freeze(sessionObj);
}
