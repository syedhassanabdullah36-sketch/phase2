/**
 * DISTROVA F2.11 — Secrets Provider Abstraction & Resolution.
 *
 * Establishes a provider-neutral secrets contract, explicit secret references
 * separated from ordinary F2.05 configuration namespaces, per-runtime isolated
 * registry/resolver instances, process-role and component-level access controls,
 * bounded execution with cancellation/timeouts, strict response validation, and
 * redacted traceability without exposing secret values in logs, errors,
 * configuration provenance, or test snapshots.
 *
 * Stop boundary:
 *   - Does NOT implement secret rotation, expiry management, or automated refresh (F2.13).
 *   - Does NOT implement complete secret access auditing beyond redacted resolution traces.
 *   - Does NOT implement authentication or tenant authorization (F7).
 *   - Does NOT embed secret values in ordinary configuration registries.
 *   - Does NOT add vendor-specific secrets SDK dependencies.
 *   - Zero direct `process.env` reads, zero global mutable state, zero `Math.random()`.
 */

import type { F1FailureClassification, ProcessRole } from './types.ts';
import { deepFreeze } from '../config/architecture.ts';
import { redactSensitiveValue } from '../config/schema.ts';
import { assertBoundaryInteraction, assertRoleCapability, RUNTIME_SECURITY_CONTRACT_VERSION } from './security.ts';

export const SECRETS_PROVIDER_CONTRACT_VERSION = 'f2.11.v1' as const;
export const DEFAULT_SECRET_TIMEOUT_MS = 2_000;
export const MAX_SECRET_TIMEOUT_MS = 30_000;

export type SecretsProviderKind = 'in_memory_test' | 'env_snapshot_adapter' | 'external_port';

export type SecretResolutionStatus =
  | 'resolved' | 'missing' | 'invalid_reference' | 'unauthorized'
  | 'provider_unavailable' | 'timeout' | 'cancelled' | 'unsupported_version' | 'malformed_response';

export type SecretsProviderErrorCode =
  | 'SECRET_MISSING' | 'SECRET_INVALID_REFERENCE' | 'SECRET_INVALID_PROVIDER'
  | 'SECRET_DUPLICATE_PROVIDER' | 'SECRET_DUPLICATE_REFERENCE' | 'SECRET_REGISTRY_LOCKED'
  | 'SECRET_UNAUTHORIZED_ACCESS' | 'SECRET_PROVIDER_UNAVAILABLE' | 'SECRET_RESOLUTION_TIMEOUT'
  | 'SECRET_RESOLUTION_CANCELLED' | 'SECRET_UNSUPPORTED_VERSION' | 'SECRET_MALFORMED_RESPONSE'
  | 'SECRET_VALUE_EXPOSURE_BLOCKED';

export interface SecretReference {
  readonly referenceId: string;
  readonly providerId: string;
  readonly secretKey: string;
  readonly version: string;
  readonly ownerId: string;
  readonly allowedRoles: readonly ProcessRole[];
  readonly allowedComponents: readonly string[];
  readonly required: boolean;
  readonly description?: string;
}

export interface SecretLookupRequest {
  readonly referenceId: string;
  readonly redactedReferenceId: string;
  readonly secretKey: string;
  readonly version: string;
  readonly role: ProcessRole;
  readonly componentId: string;
  readonly signal: AbortSignal;
}

export interface SecretProviderResponse {
  readonly providerId: string;
  readonly secretKey: string;
  readonly version: string;
  readonly value: string;
  readonly contentType?: string;
  readonly metadata?: Readonly<Record<string, string | number | boolean>>;
}

export interface SecretsProvider {
  readonly providerId: string;
  readonly providerKind: SecretsProviderKind;
  readonly ownerId: string;
  readonly allowedRoles: readonly ProcessRole[];
  readonly supportedVersions: readonly string[];
  readonly available?: (options?: { readonly signal?: AbortSignal }) => boolean | Promise<boolean>;
  readonly lookup: (
    request: SecretLookupRequest,
  ) => Promise<SecretProviderResponse | null | undefined> | SecretProviderResponse | null | undefined;
}

export interface SecretMetadata {
  readonly contractVersion: typeof SECRETS_PROVIDER_CONTRACT_VERSION;
  readonly referenceId: string;
  readonly redactedReferenceId: string;
  readonly providerId: string;
  readonly version: string;
  readonly ownerId: string;
  readonly contentType?: string;
  readonly available: boolean;
  readonly required: boolean;
  readonly containsSecretValue: false;
}

export interface SecretResolutionTrace {
  readonly contractVersion: typeof SECRETS_PROVIDER_CONTRACT_VERSION;
  readonly traceId: string;
  readonly referenceId: string;
  readonly redactedReferenceId: string;
  readonly providerId: string;
  readonly requestedVersion: string;
  readonly resolvedVersion?: string;
  readonly role: ProcessRole;
  readonly componentId: string;
  readonly status: SecretResolutionStatus;
  readonly durationMs: number;
  readonly containsSecretValue: false;
}

export interface SafeSecretSummary {
  readonly contractVersion: typeof SECRETS_PROVIDER_CONTRACT_VERSION;
  readonly metadata: SecretMetadata;
  readonly trace: SecretResolutionTrace;
  readonly containsSecretValue: false;
}

export interface ResolvedSecretHandle {
  readonly metadata: SecretMetadata;
  readonly trace: SecretResolutionTrace;
  readonly revealValue: (consumerComponentId: string, consumerRole: ProcessRole) => string;
  readonly toSafeSummary: () => SafeSecretSummary;
  readonly toJSON: () => SafeSecretSummary;
  readonly toString: () => string;
}

export interface SafeSecretDiagnostic {
  readonly contractVersion: typeof SECRETS_PROVIDER_CONTRACT_VERSION;
  readonly securityContractVersion: typeof RUNTIME_SECURITY_CONTRACT_VERSION;
  readonly eventName: 'runtime.secrets.diagnostic';
  readonly severity: 'ERROR' | 'WARN';
  readonly errorClassification: F1FailureClassification;
  readonly errorCode: SecretsProviderErrorCode;
  readonly status: SecretResolutionStatus;
  readonly redactedReferenceId?: string;
  readonly providerId?: string;
  readonly role?: ProcessRole;
  readonly componentId?: string;
  readonly safeMessage: string;
  readonly containsSensitiveData: false;
}

export interface SecretResolutionContext {
  readonly role: ProcessRole;
  readonly componentId: string;
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
}

export interface SecretBundleDiagnostics {
  readonly contractVersion: typeof SECRETS_PROVIDER_CONTRACT_VERSION;
  readonly role: ProcessRole;
  readonly componentId: string;
  readonly count: number;
  readonly referenceIds: readonly string[];
  readonly traces: readonly SecretResolutionTrace[];
  readonly containsSecretValue: false;
}

export interface SecretBundle {
  readonly role: ProcessRole;
  readonly componentId: string;
  readonly traces: readonly SecretResolutionTrace[];
  readonly has: (referenceId: string) => boolean;
  readonly get: (referenceId: string) => ResolvedSecretHandle;
  readonly listReferenceIds: () => readonly string[];
  readonly toSafeDiagnostics: () => SecretBundleDiagnostics;
  readonly toJSON: () => SecretBundleDiagnostics;
}

export interface SecretsRegistry {
  readonly registerProvider: (provider: SecretsProvider) => SecretsRegistry;
  readonly registerReference: (reference: SecretReference) => SecretsRegistry;
  readonly getProvider: (providerId: string) => SecretsProvider | undefined;
  readonly getReference: (referenceId: string) => SecretReference | undefined;
  readonly listProviders: () => readonly SecretsProvider[];
  readonly listReferences: () => readonly SecretReference[];
  readonly isLocked: () => boolean;
  readonly lock: () => SecretsRegistry;
}

export interface SecretsResolver {
  readonly contractVersion: typeof SECRETS_PROVIDER_CONTRACT_VERSION;
  readonly checkProviderAvailability: (
    providerId: string,
    options?: { readonly timeoutMs?: number; readonly signal?: AbortSignal },
  ) => Promise<boolean>;
  readonly resolve: (referenceId: string, context: SecretResolutionContext) => Promise<ResolvedSecretHandle>;
  readonly getMetadata: (referenceId: string, context: SecretResolutionContext) => Promise<SecretMetadata>;
  readonly resolveMany: (referenceIds: readonly string[], context: SecretResolutionContext) => Promise<SecretBundle>;
  readonly resolveRequiredForRole: (context: SecretResolutionContext) => Promise<SecretBundle>;
  readonly getTraceLog: () => readonly SecretResolutionTrace[];
  readonly listRegisteredProviderIds: () => readonly string[];
  readonly listRegisteredReferenceIds: () => readonly string[];
}

export interface SecretsProviderMetadata {
  readonly contractVersion: typeof SECRETS_PROVIDER_CONTRACT_VERSION;
  readonly implementsSecretRotation: false;
  readonly implementsExpiryManagement: false;
  readonly implementsAutomatedRefresh: false;
  readonly implementsFullAccessAudit: false;
  readonly implementsAuthentication: false;
  readonly implementsTenantAuthorization: false;
  readonly embedsSecretsInConfig: false;
  readonly usesVendorSdk: false;
  readonly preservesSingleCompositionRoot: true;
  readonly providerNeutral: true;
}

export const SECRETS_PROVIDER_METADATA: SecretsProviderMetadata = Object.freeze({
  contractVersion: SECRETS_PROVIDER_CONTRACT_VERSION,
  implementsSecretRotation: false,
  implementsExpiryManagement: false,
  implementsAutomatedRefresh: false,
  implementsFullAccessAudit: false,
  implementsAuthentication: false,
  implementsTenantAuthorization: false,
  embedsSecretsInConfig: false,
  usesVendorSdk: false,
  preservesSingleCompositionRoot: true,
  providerNeutral: true,
});

const SUPPORTED_ROLES = new Set<ProcessRole>(['api', 'worker', 'scheduler', 'cli']);
const PROVIDER_KINDS = new Set<SecretsProviderKind>(['in_memory_test', 'env_snapshot_adapter', 'external_port']);
const PROVIDER_ID_PATTERN = /^[a-z][a-z0-9._-]{1,63}$/;
const OWNER_ID_PATTERN = /^mod\.[a-z][a-z0-9._-]{1,63}$/;
const REFERENCE_ID_PATTERN = /^sec\.[a-z][a-z0-9_-]{1,31}\.[a-z][a-z0-9_.-]{1,63}$/;
const SECRET_KEY_PATTERN = /^[A-Za-z][A-Za-z0-9_./:-]{0,127}$/;
const SECRET_VERSION_PATTERN = /^v[1-9]\d*$/;
const COMPONENT_ID_PATTERN = /^[a-z][a-z0-9._-]{1,63}$/;
const CONTROL_CHAR_PATTERN = /[\x00-\x1f\x7f]/;
const DANGEROUS_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const DISALLOWED_CONFIG_SECRET_KEY_PATTERN =
  /^(?:secretValue|rawValue|plaintext|password|api[_-]?key|private[_-]?key|access[_-]?token|refresh[_-]?token|client[_-]?secret|bearer[_-]?token|credential|dsn)$/i;

interface ErrorMeta {
  readonly redactedReferenceId?: string;
  readonly providerId?: string;
  readonly role?: ProcessRole;
  readonly componentId?: string;
  readonly secretToScrub?: string;
}

function scrubSecretText(text: string, secretValue?: string): string {
  const sanitized = redactSensitiveValue(text);
  return (secretValue ? sanitized.split(secretValue).join('[REDACTED_SECRET]') : sanitized).slice(0, 320);
}

const ERROR_STATUS_MAP: Readonly<Record<SecretsProviderErrorCode, SecretResolutionStatus>> = Object.freeze({
  SECRET_MISSING: 'missing',
  SECRET_INVALID_REFERENCE: 'invalid_reference',
  SECRET_INVALID_PROVIDER: 'invalid_reference',
  SECRET_DUPLICATE_PROVIDER: 'invalid_reference',
  SECRET_DUPLICATE_REFERENCE: 'invalid_reference',
  SECRET_REGISTRY_LOCKED: 'invalid_reference',
  SECRET_UNAUTHORIZED_ACCESS: 'unauthorized',
  SECRET_VALUE_EXPOSURE_BLOCKED: 'unauthorized',
  SECRET_PROVIDER_UNAVAILABLE: 'provider_unavailable',
  SECRET_RESOLUTION_TIMEOUT: 'timeout',
  SECRET_RESOLUTION_CANCELLED: 'cancelled',
  SECRET_UNSUPPORTED_VERSION: 'unsupported_version',
  SECRET_MALFORMED_RESPONSE: 'malformed_response',
});

export class SecretsProviderError extends Error {
  readonly code: SecretsProviderErrorCode;
  readonly classification: F1FailureClassification;
  readonly status: SecretResolutionStatus;
  readonly redactedReferenceId?: string;
  readonly providerId?: string;
  readonly role?: ProcessRole;
  readonly componentId?: string;
  readonly contractVersion: typeof SECRETS_PROVIDER_CONTRACT_VERSION;

  constructor(
    code: SecretsProviderErrorCode,
    classification: F1FailureClassification,
    message: string,
    options: ErrorMeta = {},
  ) {
    super(scrubSecretText(message, options.secretToScrub));
    this.name = 'SecretsProviderError';
    this.code = code;
    this.classification = classification;
    this.status = ERROR_STATUS_MAP[code];
    this.redactedReferenceId = options.redactedReferenceId;
    this.providerId = options.providerId;
    this.role = options.role;
    this.componentId = options.componentId;
    this.contractVersion = SECRETS_PROVIDER_CONTRACT_VERSION;
  }
}

function makeErr(
  code: SecretsProviderErrorCode,
  classification: F1FailureClassification,
  message: string,
  meta: ErrorMeta = {},
): SecretsProviderError {
  return new SecretsProviderError(code, classification, message, meta);
}

/** Deterministically redacts the leaf segment of a secret reference ID. */
export function redactReferenceId(referenceId: string): string {
  if (typeof referenceId !== 'string' || !referenceId.trim()) return 'sec.***';
  const parts = referenceId.trim().split('.');
  if (parts.length < 3 || parts[0] !== 'sec') return 'sec.***';
  const leaf = parts.slice(2).join('.');
  const masked = leaf.length <= 3 ? '***' : `${leaf.slice(0, 1)}***${leaf.slice(-1)}`;
  return `sec.${parts[1]}.${masked}`;
}

/** Guards ordinary configuration objects and metadata maps against raw secret-bearing fields. */
export function assertNoSecretValuesInConfig(payload: unknown, pathPrefix = 'config'): void {
  const seen = new WeakSet<object>();
  const walk = (value: unknown, currentPath: string): void => {
    if (value === null || typeof value !== 'object' || seen.has(value)) return;
    seen.add(value);
    if (Array.isArray(value)) {
      value.forEach((item, i) => walk(item, `${currentPath}[${i}]`));
      return;
    }
    const record = value as Record<string, unknown>;
    for (const key of Object.getOwnPropertyNames(record)) {
      if (DANGEROUS_KEYS.has(key)) {
        throw makeErr('SECRET_VALUE_EXPOSURE_BLOCKED', 'AUTHORIZATION', `Forbidden key "${key}" rejected at "${currentPath}".`);
      }
      if (DISALLOWED_CONFIG_SECRET_KEY_PATTERN.test(key)) {
        throw makeErr('SECRET_VALUE_EXPOSURE_BLOCKED', 'AUTHORIZATION', `Secret-bearing field "${currentPath}.${key}" is prohibited in ordinary configuration or metadata.`);
      }
      walk(record[key], `${currentPath}.${key}`);
    }
  };
  walk(payload, pathPrefix);
}

function normalizeRoles(roles: readonly ProcessRole[], code: SecretsProviderErrorCode, label: string, meta: ErrorMeta): readonly ProcessRole[] {
  if (!Array.isArray(roles) || roles.length === 0) {
    throw makeErr(code, 'VALIDATION', `${label} must declare at least one allowed process role.`, meta);
  }
  const unique = new Set<ProcessRole>();
  for (const role of roles) {
    if (!SUPPORTED_ROLES.has(role)) {
      throw makeErr(code, 'VALIDATION', `Unsupported role "${String(role)}" on ${label}.`, meta);
    }
    unique.add(role);
  }
  return Object.freeze([...unique].sort());
}

/** Validates and freezes a provider-neutral SecretReference without storing secret values. */
export function validateSecretReference(input: SecretReference): SecretReference {
  if (!input || typeof input !== 'object') {
    throw makeErr('SECRET_INVALID_REFERENCE', 'VALIDATION', 'Secret reference must be a plain object.');
  }
  for (const key of Object.getOwnPropertyNames(input)) {
    if (DANGEROUS_KEYS.has(key) || DISALLOWED_CONFIG_SECRET_KEY_PATTERN.test(key)) {
      throw makeErr('SECRET_VALUE_EXPOSURE_BLOCKED', 'AUTHORIZATION', `Disallowed field "${key}" cannot appear in a secret reference definition.`);
    }
  }
  if (typeof input.referenceId !== 'string' || !REFERENCE_ID_PATTERN.test(input.referenceId)) {
    throw makeErr('SECRET_INVALID_REFERENCE', 'VALIDATION', 'Secret referenceId must match "sec.<domain>.<name>".');
  }
  const redacted = redactReferenceId(input.referenceId);
  const meta: ErrorMeta = { redactedReferenceId: redacted, providerId: input.providerId };
  if (typeof input.providerId !== 'string' || !PROVIDER_ID_PATTERN.test(input.providerId)) {
    throw makeErr('SECRET_INVALID_REFERENCE', 'VALIDATION', `Invalid providerId on secret reference "${redacted}".`, { redactedReferenceId: redacted });
  }
  if (typeof input.secretKey !== 'string' || !SECRET_KEY_PATTERN.test(input.secretKey) || CONTROL_CHAR_PATTERN.test(input.secretKey)) {
    throw makeErr('SECRET_INVALID_REFERENCE', 'VALIDATION', `Invalid secretKey format on secret reference "${redacted}".`, meta);
  }
  if (typeof input.version !== 'string' || !SECRET_VERSION_PATTERN.test(input.version)) {
    throw makeErr('SECRET_UNSUPPORTED_VERSION', 'VALIDATION', `Secret reference "${redacted}" must specify an explicit version like "v1".`, meta);
  }
  if (typeof input.ownerId !== 'string' || !OWNER_ID_PATTERN.test(input.ownerId)) {
    throw makeErr('SECRET_INVALID_REFERENCE', 'VALIDATION', `Secret reference "${redacted}" must declare a valid F1.04 ownerId.`, meta);
  }
  const allowedRoles = normalizeRoles(input.allowedRoles, 'SECRET_INVALID_REFERENCE', `secret reference "${redacted}"`, meta);
  if (!Array.isArray(input.allowedComponents) || input.allowedComponents.length === 0) {
    throw makeErr('SECRET_INVALID_REFERENCE', 'VALIDATION', `Secret reference "${redacted}" must declare at least one allowed component ID.`, meta);
  }
  const uniqueComponents = new Set<string>();
  for (const comp of input.allowedComponents) {
    if (typeof comp !== 'string' || !COMPONENT_ID_PATTERN.test(comp)) {
      throw makeErr('SECRET_INVALID_REFERENCE', 'VALIDATION', `Invalid component ID on secret reference "${redacted}".`, meta);
    }
    uniqueComponents.add(comp);
  }
  if (typeof input.required !== 'boolean') {
    throw makeErr('SECRET_INVALID_REFERENCE', 'VALIDATION', `Secret reference "${redacted}" must specify boolean "required".`, meta);
  }
  if (input.description !== undefined && (typeof input.description !== 'string' || input.description.length > 240 || CONTROL_CHAR_PATTERN.test(input.description))) {
    throw makeErr('SECRET_INVALID_REFERENCE', 'VALIDATION', `Invalid description on secret reference "${redacted}".`, meta);
  }
  return deepFreeze({
    referenceId: input.referenceId,
    providerId: input.providerId,
    secretKey: input.secretKey,
    version: input.version,
    ownerId: input.ownerId,
    allowedRoles: [...allowedRoles],
    allowedComponents: [...uniqueComponents].sort(),
    required: input.required,
    ...(input.description !== undefined ? { description: redactSensitiveValue(input.description) } : {}),
  });
}

function validateProviderContract(provider: SecretsProvider): SecretsProvider {
  if (!provider || typeof provider !== 'object') {
    throw makeErr('SECRET_INVALID_PROVIDER', 'VALIDATION', 'Secrets provider must implement the SecretsProvider contract.');
  }
  if (typeof provider.providerId !== 'string' || !PROVIDER_ID_PATTERN.test(provider.providerId)) {
    throw makeErr('SECRET_INVALID_PROVIDER', 'VALIDATION', 'Secrets providerId must match "^[a-z][a-z0-9._-]{1,63}$".');
  }
  const meta: ErrorMeta = { providerId: provider.providerId };
  if (!PROVIDER_KINDS.has(provider.providerKind)) {
    throw makeErr('SECRET_INVALID_PROVIDER', 'VALIDATION', `Unsupported secrets providerKind for "${provider.providerId}".`, meta);
  }
  if (typeof provider.ownerId !== 'string' || !OWNER_ID_PATTERN.test(provider.ownerId)) {
    throw makeErr('SECRET_INVALID_PROVIDER', 'VALIDATION', `Secrets provider "${provider.providerId}" must declare a valid F1.04 ownerId.`, meta);
  }
  const allowedRoles = normalizeRoles(provider.allowedRoles, 'SECRET_INVALID_PROVIDER', `provider "${provider.providerId}"`, meta);
  if (!Array.isArray(provider.supportedVersions) || provider.supportedVersions.length === 0) {
    throw makeErr('SECRET_INVALID_PROVIDER', 'VALIDATION', `Secrets provider "${provider.providerId}" must declare at least one supported secret version.`, meta);
  }
  const uniqueVersions = new Set<string>();
  for (const v of provider.supportedVersions) {
    if (typeof v !== 'string' || !SECRET_VERSION_PATTERN.test(v)) {
      throw makeErr('SECRET_UNSUPPORTED_VERSION', 'VALIDATION', `Secrets provider "${provider.providerId}" declares invalid version "${String(v)}".`, meta);
    }
    uniqueVersions.add(v);
  }
  if (typeof provider.lookup !== 'function') {
    throw makeErr('SECRET_INVALID_PROVIDER', 'VALIDATION', `Secrets provider "${provider.providerId}" must implement lookup().`, meta);
  }
  if (provider.available !== undefined && typeof provider.available !== 'function') {
    throw makeErr('SECRET_INVALID_PROVIDER', 'VALIDATION', `Secrets provider "${provider.providerId}" available hook must be a function.`, meta);
  }
  return Object.freeze({
    providerId: provider.providerId,
    providerKind: provider.providerKind,
    ownerId: provider.ownerId,
    allowedRoles,
    supportedVersions: Object.freeze([...uniqueVersions].sort()),
    ...(provider.available ? { available: provider.available } : {}),
    lookup: provider.lookup,
  });
}

function validateTimeoutMs(timeoutMs: number): number {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0 || timeoutMs > MAX_SECRET_TIMEOUT_MS) {
    throw makeErr('SECRET_INVALID_REFERENCE', 'VALIDATION', `Secret resolution timeoutMs must be between 1 and ${MAX_SECRET_TIMEOUT_MS}.`);
  }
  return timeoutMs;
}

async function executeBounded<T>(
  operation: (signal: AbortSignal) => Promise<T> | T,
  timeoutMs: number,
  externalSignal: AbortSignal | undefined,
  meta: ErrorMeta,
): Promise<T> {
  const target = meta.redactedReferenceId ?? meta.providerId ?? 'unknown';
  if (externalSignal?.aborted) {
    throw makeErr('SECRET_RESOLUTION_CANCELLED', 'TIMEOUT', `Secret resolution cancelled before invocation for "${target}".`, meta);
  }
  const controller = new AbortController();
  let timedOut = false;
  let cancelled = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let rejectAbort: ((err: Error) => void) | undefined;

  const onAbort = (): void => {
    cancelled = true;
    controller.abort();
    rejectAbort?.(makeErr('SECRET_RESOLUTION_CANCELLED', 'TIMEOUT', `Secret resolution cancelled for "${target}".`, meta));
  };
  externalSignal?.addEventListener('abort', onAbort, { once: true });

  const abortPromise = new Promise<never>((_, reject) => {
    rejectAbort = reject;
    // Keep timer referenced while raced; finally{} always clears it on completion.
    timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
      reject(makeErr('SECRET_RESOLUTION_TIMEOUT', 'TIMEOUT', `Secret resolution timed out after ${timeoutMs}ms for "${target}".`, meta));
    }, timeoutMs);
  });

  try {
    return await Promise.race([Promise.resolve().then(() => operation(controller.signal)), abortPromise]);
  } catch (err) {
    if (err instanceof SecretsProviderError) throw err;
    if (cancelled || externalSignal?.aborted) {
      throw makeErr('SECRET_RESOLUTION_CANCELLED', 'TIMEOUT', `Secret resolution cancelled for "${target}".`, meta);
    }
    if (timedOut) {
      throw makeErr('SECRET_RESOLUTION_TIMEOUT', 'TIMEOUT', `Secret resolution timed out after ${timeoutMs}ms for "${target}".`, meta);
    }
    throw makeErr('SECRET_PROVIDER_UNAVAILABLE', 'DEPENDENCY', `Secrets provider "${meta.providerId ?? 'unknown'}" failed: ${err instanceof Error ? err.message : String(err)}`, meta);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    externalSignal?.removeEventListener('abort', onAbort);
  }
}

function validateProviderResponse(
  raw: unknown,
  ref: SecretReference,
  provider: SecretsProvider,
  context: SecretResolutionContext,
): SecretProviderResponse {
  const redacted = redactReferenceId(ref.referenceId);
  const baseMeta: ErrorMeta = { redactedReferenceId: redacted, providerId: provider.providerId, role: context.role, componentId: context.componentId };
  if (raw === null || raw === undefined) {
    throw makeErr('SECRET_MISSING', 'NOT_FOUND', `Secret "${redacted}" (version "${ref.version}") was not found in provider "${provider.providerId}".`, baseMeta);
  }
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw makeErr('SECRET_MALFORMED_RESPONSE', 'DEPENDENCY', `Provider "${provider.providerId}" returned a non-object response for "${redacted}".`, baseMeta);
  }
  const proto = Object.getPrototypeOf(raw);
  if (proto !== Object.prototype && proto !== null) {
    throw makeErr('SECRET_MALFORMED_RESPONSE', 'DEPENDENCY', `Provider "${provider.providerId}" returned a non-plain prototype response for "${redacted}".`, baseMeta);
  }
  const rec = raw as Record<string, unknown>;
  const rawVal = typeof rec.value === 'string' ? rec.value : undefined;
  const meta: ErrorMeta = { ...baseMeta, secretToScrub: rawVal };

  if (rec.providerId !== provider.providerId) {
    throw makeErr('SECRET_MALFORMED_RESPONSE', 'DEPENDENCY', `Provider identity mismatch in response for "${redacted}".`, meta);
  }
  if (rec.secretKey !== ref.secretKey) {
    throw makeErr('SECRET_MALFORMED_RESPONSE', 'DEPENDENCY', `Secret key mismatch in response from "${provider.providerId}" for "${redacted}".`, meta);
  }
  if (typeof rec.version !== 'string' || !SECRET_VERSION_PATTERN.test(rec.version)) {
    throw makeErr('SECRET_MALFORMED_RESPONSE', 'DEPENDENCY', `Provider "${provider.providerId}" returned a malformed version for "${redacted}".`, meta);
  }
  if (rec.version !== ref.version || !provider.supportedVersions.includes(rec.version)) {
    throw makeErr('SECRET_UNSUPPORTED_VERSION', 'VALIDATION', `Unsupported secret version "${rec.version}" returned for "${redacted}" (expected "${ref.version}").`, meta);
  }
  if (typeof rec.value !== 'string' || rec.value.length === 0 || rec.value.includes('\x00')) {
    throw makeErr('SECRET_MALFORMED_RESPONSE', 'DEPENDENCY', `Provider "${provider.providerId}" returned an invalid or empty secret payload for "${redacted}".`, meta);
  }
  let safeContentType: string | undefined;
  if (rec.contentType !== undefined) {
    if (typeof rec.contentType !== 'string' || rec.contentType.length === 0 || rec.contentType.length > 64 || CONTROL_CHAR_PATTERN.test(rec.contentType)) {
      throw makeErr('SECRET_MALFORMED_RESPONSE', 'DEPENDENCY', `Provider "${provider.providerId}" returned malformed contentType for "${redacted}".`, meta);
    }
    safeContentType = rec.contentType;
  }
  let safeMetadata: Readonly<Record<string, string | number | boolean>> | undefined;
  if (rec.metadata !== undefined) {
    if (rec.metadata === null || typeof rec.metadata !== 'object' || Array.isArray(rec.metadata)) {
      throw makeErr('SECRET_MALFORMED_RESPONSE', 'DEPENDENCY', `Provider "${provider.providerId}" returned malformed metadata for "${redacted}".`, meta);
    }
    assertNoSecretValuesInConfig(rec.metadata, `secret.${redacted}.metadata`);
    const cleanedMeta: Record<string, string | number | boolean> = {};
    for (const [k, v] of Object.entries(rec.metadata as Record<string, unknown>)) {
      if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') {
        cleanedMeta[k] = typeof v === 'string' ? scrubSecretText(v, rawVal) : v;
      } else {
        throw makeErr('SECRET_MALFORMED_RESPONSE', 'DEPENDENCY', `Provider "${provider.providerId}" returned non-primitive metadata value for "${redacted}".`, meta);
      }
    }
    safeMetadata = Object.freeze(cleanedMeta);
  }
  return Object.freeze({
    providerId: provider.providerId,
    secretKey: ref.secretKey,
    version: rec.version,
    value: rec.value,
    ...(safeContentType !== undefined ? { contentType: safeContentType } : {}),
    ...(safeMetadata !== undefined ? { metadata: safeMetadata } : {}),
  });
}

/** Produces an F1.27/F1.28-safe diagnostic payload with zero raw secret values or stack traces. */
export function toSafeSecretDiagnostic(error: unknown): SafeSecretDiagnostic {
  if (error instanceof SecretsProviderError) {
    return Object.freeze({
      contractVersion: SECRETS_PROVIDER_CONTRACT_VERSION,
      securityContractVersion: RUNTIME_SECURITY_CONTRACT_VERSION,
      eventName: 'runtime.secrets.diagnostic' as const,
      severity: error.status === 'missing' ? ('WARN' as const) : ('ERROR' as const),
      errorClassification: error.classification,
      errorCode: error.code,
      status: error.status,
      redactedReferenceId: error.redactedReferenceId,
      providerId: error.providerId,
      role: error.role,
      componentId: error.componentId,
      safeMessage: redactSensitiveValue(error.message),
      containsSensitiveData: false as const,
    });
  }
  return Object.freeze({
    contractVersion: SECRETS_PROVIDER_CONTRACT_VERSION,
    securityContractVersion: RUNTIME_SECURITY_CONTRACT_VERSION,
    eventName: 'runtime.secrets.diagnostic' as const,
    severity: 'ERROR' as const,
    errorClassification: 'INTERNAL' as const,
    errorCode: 'SECRET_PROVIDER_UNAVAILABLE' as const,
    status: 'provider_unavailable' as const,
    safeMessage: 'Secrets resolution failed safely.',
    containsSensitiveData: false as const,
  });
}

/** Creates a fresh, isolated per-runtime secrets registry with zero global state. */
export function createSecretsRegistry(): SecretsRegistry {
  const providers = new Map<string, SecretsProvider>();
  const references = new Map<string, SecretReference>();
  let locked = false;
  const ensureUnlocked = (): void => {
    if (locked) throw makeErr('SECRET_REGISTRY_LOCKED', 'CONFLICT', 'Cannot modify a locked secrets registry.');
  };
  const registry: SecretsRegistry = {
    registerProvider(provider) {
      ensureUnlocked();
      const validated = validateProviderContract(provider);
      if (providers.has(validated.providerId)) {
        throw makeErr('SECRET_DUPLICATE_PROVIDER', 'CONFLICT', `Duplicate secrets provider registration "${validated.providerId}".`, { providerId: validated.providerId });
      }
      providers.set(validated.providerId, validated);
      return registry;
    },
    registerReference(reference) {
      ensureUnlocked();
      const validated = validateSecretReference(reference);
      if (references.has(validated.referenceId)) {
        const redacted = redactReferenceId(validated.referenceId);
        throw makeErr('SECRET_DUPLICATE_REFERENCE', 'CONFLICT', `Duplicate secret reference registration "${redacted}".`, { redactedReferenceId: redacted, providerId: validated.providerId });
      }
      references.set(validated.referenceId, validated);
      return registry;
    },
    getProvider: (id) => providers.get(id),
    getReference: (id) => references.get(id),
    listProviders: () => Object.freeze([...providers.values()].sort((a, b) => a.providerId.localeCompare(b.providerId))),
    listReferences: () => Object.freeze([...references.values()].sort((a, b) => a.referenceId.localeCompare(b.referenceId))),
    isLocked: () => locked,
    lock() {
      locked = true;
      return registry;
    },
  };
  return registry;
}

/** Creates a deterministic, bounded secrets resolver bound to the supplied per-runtime registry. */
export function createSecretsResolver(
  registry: SecretsRegistry,
  options: { readonly defaultTimeoutMs?: number } = {},
): SecretsResolver {
  const defaultTimeoutMs = validateTimeoutMs(options.defaultTimeoutMs ?? DEFAULT_SECRET_TIMEOUT_MS);
  const traceLog: SecretResolutionTrace[] = [];

  const pushTrace = (
    referenceId: string,
    redactedReferenceId: string,
    providerId: string,
    requestedVersion: string,
    resolvedVersion: string | undefined,
    context: SecretResolutionContext,
    status: SecretResolutionStatus,
    startMs: number,
  ): SecretResolutionTrace => {
    const entry = Object.freeze({
      contractVersion: SECRETS_PROVIDER_CONTRACT_VERSION,
      traceId: `sec-trace:${context.role}:${context.componentId}:${redactedReferenceId}:${providerId}:${resolvedVersion ?? requestedVersion}:${status}`,
      referenceId,
      redactedReferenceId,
      providerId,
      requestedVersion,
      ...(resolvedVersion !== undefined ? { resolvedVersion } : {}),
      role: context.role,
      componentId: context.componentId,
      status,
      durationMs: Math.max(0, Date.now() - startMs),
      containsSecretValue: false as const,
    });
    traceLog.push(entry);
    return entry;
  };

  const authorize = (ref: SecretReference, provider: SecretsProvider, context: SecretResolutionContext, meta: ErrorMeta): void => {
    assertRoleCapability(context.role, 'config_read');
    assertBoundaryInteraction('tb.internal-components', 'tb.infrastructure-deps', ['ports_and_adapters', 'env_host_isolation']);
    if (!provider.allowedRoles.includes(context.role)) {
      throw makeErr('SECRET_UNAUTHORIZED_ACCESS', 'AUTHORIZATION', `Process role "${context.role}" is not authorized to use provider "${provider.providerId}".`, meta);
    }
    if (!ref.allowedRoles.includes(context.role)) {
      throw makeErr('SECRET_UNAUTHORIZED_ACCESS', 'AUTHORIZATION', `Process role "${context.role}" is not authorized to access "${meta.redactedReferenceId}".`, meta);
    }
    if (!ref.allowedComponents.includes(context.componentId)) {
      throw makeErr('SECRET_UNAUTHORIZED_ACCESS', 'AUTHORIZATION', `Component "${context.componentId}" is not authorized to access "${meta.redactedReferenceId}".`, meta);
    }
  };

  const resolveSingle = async (referenceId: string, context: SecretResolutionContext): Promise<ResolvedSecretHandle> => {
    const startMs = Date.now();
    const redacted = redactReferenceId(referenceId);
    if (!REFERENCE_ID_PATTERN.test(referenceId)) {
      const err = makeErr('SECRET_INVALID_REFERENCE', 'VALIDATION', `Invalid secret reference ID "${redacted}".`, { redactedReferenceId: redacted, role: context.role, componentId: context.componentId });
      pushTrace(referenceId, redacted, 'unregistered', 'none', undefined, context, err.status, startMs);
      throw err;
    }
    const ref = registry.getReference(referenceId);
    if (!ref) {
      const err = makeErr('SECRET_MISSING', 'NOT_FOUND', `Secret reference "${redacted}" is not registered.`, { redactedReferenceId: redacted, role: context.role, componentId: context.componentId });
      pushTrace(referenceId, redacted, 'unregistered', 'none', undefined, context, err.status, startMs);
      throw err;
    }
    const provider = registry.getProvider(ref.providerId);
    const meta: ErrorMeta = { redactedReferenceId: redacted, providerId: ref.providerId, role: context.role, componentId: context.componentId };
    if (!provider) {
      const err = makeErr('SECRET_PROVIDER_UNAVAILABLE', 'DEPENDENCY', `Secrets provider "${ref.providerId}" for "${redacted}" is not registered.`, meta);
      pushTrace(ref.referenceId, redacted, ref.providerId, ref.version, undefined, context, err.status, startMs);
      throw err;
    }
    try {
      authorize(ref, provider, context, meta);
      if (!provider.supportedVersions.includes(ref.version)) {
        throw makeErr('SECRET_UNSUPPORTED_VERSION', 'VALIDATION', `Provider "${provider.providerId}" does not support version "${ref.version}" for "${redacted}".`, meta);
      }
      const timeoutMs = validateTimeoutMs(context.timeoutMs ?? defaultTimeoutMs);
      if (provider.available) {
        const ok = await executeBounded((signal) => provider.available!({ signal }), timeoutMs, context.signal, meta);
        if (!ok) {
          throw makeErr('SECRET_PROVIDER_UNAVAILABLE', 'DEPENDENCY', `Secrets provider "${provider.providerId}" reported unavailable for "${redacted}".`, meta);
        }
      }
      const rawResponse = await executeBounded(
        (signal) => provider.lookup({
          referenceId: ref.referenceId,
          redactedReferenceId: redacted,
          secretKey: ref.secretKey,
          version: ref.version,
          role: context.role,
          componentId: context.componentId,
          signal,
        }),
        timeoutMs,
        context.signal,
        meta,
      );
      const validated = validateProviderResponse(rawResponse, ref, provider, context);
      const trace = pushTrace(ref.referenceId, redacted, provider.providerId, ref.version, validated.version, context, 'resolved', startMs);
      const metadata: SecretMetadata = Object.freeze({
        contractVersion: SECRETS_PROVIDER_CONTRACT_VERSION,
        referenceId: ref.referenceId,
        redactedReferenceId: redacted,
        providerId: provider.providerId,
        version: validated.version,
        ownerId: ref.ownerId,
        ...(validated.contentType !== undefined ? { contentType: validated.contentType } : {}),
        available: true,
        required: ref.required,
        containsSecretValue: false as const,
      });
      const safeSummary: SafeSecretSummary = deepFreeze({
        contractVersion: SECRETS_PROVIDER_CONTRACT_VERSION,
        metadata,
        trace,
        containsSecretValue: false as const,
      });
      // Secret material stays confined strictly inside this closure — never enumerable or JSON-serialized.
      const encapsulatedValue = validated.value;
      const revealValue = (consumerComponentId: string, consumerRole: ProcessRole): string => {
        if (
          !provider.allowedRoles.includes(consumerRole) ||
          !ref.allowedRoles.includes(consumerRole) ||
          !ref.allowedComponents.includes(consumerComponentId)
        ) {
          throw makeErr('SECRET_UNAUTHORIZED_ACCESS', 'AUTHORIZATION', `Unauthorized read attempt by role "${consumerRole}" / component "${consumerComponentId}" for "${redacted}".`, {
            redactedReferenceId: redacted,
            providerId: provider.providerId,
            role: consumerRole,
            componentId: consumerComponentId,
          });
        }
        return encapsulatedValue;
      };
      return Object.freeze({
        metadata,
        trace,
        revealValue,
        toSafeSummary: () => safeSummary,
        toJSON: () => safeSummary,
        toString: () => `[ResolvedSecretHandle ref=${redacted} provider=${provider.providerId} version=${validated.version} status=resolved]`,
      });
    } catch (err) {
      const secErr = err instanceof SecretsProviderError
        ? err
        : makeErr('SECRET_PROVIDER_UNAVAILABLE', 'DEPENDENCY', `Secret resolution failed for "${redacted}".`, meta);
      pushTrace(ref.referenceId, redacted, provider.providerId, ref.version, undefined, context, secErr.status, startMs);
      throw secErr;
    }
  };

  const resolveList = async (ids: readonly string[], context: SecretResolutionContext): Promise<SecretBundle> => {
    const sortedIds = [...new Set(ids)].sort();
    const handles = new Map<string, ResolvedSecretHandle>();
    const traces: SecretResolutionTrace[] = [];
    for (const id of sortedIds) {
      const handle = await resolveSingle(id, context);
      handles.set(id, handle);
      traces.push(handle.trace);
    }
    const frozenIds = Object.freeze(sortedIds);
    const frozenTraces = Object.freeze(traces);
    const diagnostics: SecretBundleDiagnostics = deepFreeze({
      contractVersion: SECRETS_PROVIDER_CONTRACT_VERSION,
      role: context.role,
      componentId: context.componentId,
      count: frozenIds.length,
      referenceIds: frozenIds,
      traces: frozenTraces,
      containsSecretValue: false as const,
    });
    return Object.freeze({
      role: context.role,
      componentId: context.componentId,
      traces: frozenTraces,
      has: (id: string) => handles.has(id),
      get: (id: string) => {
        const handle = handles.get(id);
        if (!handle) {
          throw makeErr('SECRET_MISSING', 'NOT_FOUND', `Secret "${redactReferenceId(id)}" is not present in resolved bundle.`, { redactedReferenceId: redactReferenceId(id), role: context.role, componentId: context.componentId });
        }
        return handle;
      },
      listReferenceIds: () => frozenIds,
      toSafeDiagnostics: () => diagnostics,
      toJSON: () => diagnostics,
    });
  };

  return Object.freeze({
    contractVersion: SECRETS_PROVIDER_CONTRACT_VERSION,
    async checkProviderAvailability(providerId: string, opts: { readonly timeoutMs?: number; readonly signal?: AbortSignal } = {}) {
      const provider = registry.getProvider(providerId);
      if (!provider) return false;
      if (!provider.available) return true;
      try {
        return Boolean(await executeBounded((signal) => provider.available!({ signal }), validateTimeoutMs(opts.timeoutMs ?? defaultTimeoutMs), opts.signal, { providerId }));
      } catch {
        return false;
      }
    },
    resolve: resolveSingle,
    async getMetadata(referenceId: string, context: SecretResolutionContext) {
      return (await resolveSingle(referenceId, context)).metadata;
    },
    resolveMany: resolveList,
    resolveRequiredForRole: (context: SecretResolutionContext) =>
      resolveList(
        registry
          .listReferences()
          .filter((r) => r.required && r.allowedRoles.includes(context.role) && r.allowedComponents.includes(context.componentId))
          .map((r) => r.referenceId),
        context,
      ),
    getTraceLog: () => Object.freeze([...traceLog]),
    listRegisteredProviderIds: () => Object.freeze(registry.listProviders().map((p) => p.providerId)),
    listRegisteredReferenceIds: () => Object.freeze(registry.listReferences().map((r) => r.referenceId)),
  });
}

export interface InMemorySecretsProviderOptions {
  readonly providerId: string;
  readonly ownerId: string;
  readonly allowedRoles: readonly ProcessRole[];
  readonly supportedVersions: readonly string[];
  readonly entries: Readonly<Record<string, Readonly<Record<string, string>>>>;
  readonly isAvailable?: boolean;
  readonly delayMs?: number;
  readonly simulateFailureMessage?: string;
  readonly rawResponseOverride?: (request: SecretLookupRequest) => unknown;
}

/** Deterministic in-memory secrets provider strictly for tests and isolated local verification. */
export function createInMemorySecretsProvider(options: InMemorySecretsProviderOptions): SecretsProvider {
  const store = new Map<string, Map<string, string>>();
  for (const [key, versionMap] of Object.entries(options.entries)) {
    store.set(key, new Map(Object.entries(versionMap)));
  }
  const availableFlag = options.isAvailable ?? true;
  const delayMs = options.delayMs ?? 0;

  return Object.freeze({
    providerId: options.providerId,
    providerKind: 'in_memory_test' as const,
    ownerId: options.ownerId,
    allowedRoles: Object.freeze([...options.allowedRoles]),
    supportedVersions: Object.freeze([...options.supportedVersions]),
    available: async () => availableFlag,
    lookup: async (request: SecretLookupRequest) => {
      if (delayMs > 0) {
        await new Promise<void>((resolve, reject) => {
          const onAbort = (): void => {
            clearTimeout(timer);
            reject(new Error('lookup aborted'));
          };
          const timer = setTimeout(() => {
            request.signal.removeEventListener('abort', onAbort);
            resolve();
          }, delayMs);
          request.signal.addEventListener('abort', onAbort, { once: true });
        });
      }
      if (options.simulateFailureMessage) throw new Error(options.simulateFailureMessage);
      if (options.rawResponseOverride) return options.rawResponseOverride(request) as SecretProviderResponse;
      const val = store.get(request.secretKey)?.get(request.version);
      return val === undefined ? null : { providerId: options.providerId, secretKey: request.secretKey, version: request.version, value: val, contentType: 'text/plain' };
    },
  });
}

/** Provider-neutral adapter over a captured environment snapshot (zero direct process.env reads). */
export function createEnvSnapshotSecretsProvider(options: {
  readonly providerId: string;
  readonly ownerId: string;
  readonly allowedRoles: readonly ProcessRole[];
  readonly version: string;
  readonly snapshot: Readonly<Record<string, string | undefined>>;
}): SecretsProvider {
  const captured = new Map<string, string>();
  for (const key of Object.keys(options.snapshot)) {
    const val = options.snapshot[key];
    if (typeof val === 'string' && val.length > 0) captured.set(key, val);
  }
  return Object.freeze({
    providerId: options.providerId,
    providerKind: 'env_snapshot_adapter' as const,
    ownerId: options.ownerId,
    allowedRoles: Object.freeze([...options.allowedRoles]),
    supportedVersions: Object.freeze([options.version]),
    available: () => true,
    lookup: (request: SecretLookupRequest) => {
      const val = captured.get(request.secretKey);
      return val === undefined ? null : { providerId: options.providerId, secretKey: request.secretKey, version: options.version, value: val, contentType: 'text/plain' };
    },
  });
}

/** Generates deterministic, non-real synthetic test fixtures for secrets provider tests. */
export function createTestSecretFixtures(): Readonly<{
  readonly provider: SecretsProvider;
  readonly references: readonly SecretReference[];
  readonly syntheticValues: Readonly<Record<string, string>>;
}> {
  const dbVal = ['fixture', 'db', 'entry', '001'].join('-');
  const apiVal = ['fixture', 'api', 'entry', '002'].join('-');
  const provider = createInMemorySecretsProvider({
    providerId: 'test.mem.primary',
    ownerId: 'mod.server.config',
    allowedRoles: ['api', 'worker', 'scheduler', 'cli'],
    supportedVersions: ['v1', 'v2'],
    entries: {
      DB_AUTH_ENTRY: { v1: dbVal, v2: ['fixture', 'db', 'entry', '002'].join('-') },
      API_SIGN_ENTRY: { v1: apiVal },
    },
  });
  const references: readonly SecretReference[] = deepFreeze([
    {
      referenceId: 'sec.db.auth_entry',
      providerId: 'test.mem.primary',
      secretKey: 'DB_AUTH_ENTRY',
      version: 'v1',
      ownerId: 'mod.server.db',
      allowedRoles: ['api', 'worker'],
      allowedComponents: ['rt.host.composition-root', 'rt.svc.config'],
      required: true,
      description: 'Synthetic database entry fixture for F2.11 tests.',
    },
    {
      referenceId: 'sec.api.sign_entry',
      providerId: 'test.mem.primary',
      secretKey: 'API_SIGN_ENTRY',
      version: 'v1',
      ownerId: 'mod.server.config',
      allowedRoles: ['api'],
      allowedComponents: ['rt.host.composition-root'],
      required: false,
      description: 'Synthetic API signing entry fixture for F2.11 tests.',
    },
  ]);
  return Object.freeze({
    provider,
    references,
    syntheticValues: Object.freeze({ 'sec.db.auth_entry': dbVal, 'sec.api.sign_entry': apiVal }),
  });
}
