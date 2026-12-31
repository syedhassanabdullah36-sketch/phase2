/**
 * DISTROVA F2.13 — Secret Rotation, Expiry & Failure Governance.
 *
 * Extends F2.10–F2.12 with:
 *   - Explicit 7-state secret lifecycle contract and transition matrix.
 *   - Provider-neutral lifecycle capability & metadata extension contracts.
 *   - Deterministic expiry & revocation evaluation using controlled clock abstractions.
 *   - Explicit security-aware stale-value / provider-outage policy (fail-closed default).
 *   - Concurrency-safe, idempotent, bounded, cancellable rotation coordinator with
 *     controlled consumer re-resolution and safe rollback (never restoring revoked versions).
 *   - Redacted, append-only lifecycle transition history (zero secret values).
 *   - Strict per-runtime-instance and process-role isolation (zero global state).
 *
 * Stop boundary:
 *   - Does NOT introduce a second secrets registry or lifecycle authority.
 *   - Does NOT claim automatic rotation without an explicit capable provider.
 *   - Does NOT implement custom cryptography, secret persistence, authN, or tenant authZ.
 *   - Zero direct `process.env` reads, zero global mutable state, zero `Math.random()`.
 */

import type { F1FailureClassification, ProcessRole } from './types.ts';
import { deepFreeze } from '../config/architecture.ts';
import { redactSensitiveValue } from '../config/schema.ts';
import { assertRoleCapability, RUNTIME_SECURITY_CONTRACT_VERSION } from './security.ts';
import {
  DEFAULT_SECRET_TIMEOUT_MS,
  MAX_SECRET_TIMEOUT_MS,
  redactReferenceId,
  SECRETS_PROVIDER_CONTRACT_VERSION,
  type SecretsProvider,
  type SecretsRegistry,
  type SecretsResolver,
} from './secrets.ts';
import {
  SECRET_PROTECTION_CONTRACT_VERSION,
  type ProtectedSecretSession,
  type SecretSensitivityClass,
} from './secretProtection.ts';

export const SECRET_LIFECYCLE_CONTRACT_VERSION = 'f2.13.v1' as const;

export type SecretLifecycleState =
  | 'active'
  | 'pending_rotation'
  | 'rotated'
  | 'expired'
  | 'revoked'
  | 'unavailable'
  | 'invalid';

export type SecretLifecycleErrorCode =
  | 'SECRET_INVALID_TRANSITION'
  | 'SECRET_EXPIRED'
  | 'SECRET_REVOKED'
  | 'SECRET_UNAVAILABLE_LIFECYCLE'
  | 'SECRET_INVALID_LIFECYCLE'
  | 'SECRET_ROTATION_UNSUPPORTED'
  | 'SECRET_ROTATION_IN_PROGRESS'
  | 'SECRET_ROTATION_TIMEOUT'
  | 'SECRET_ROTATION_CANCELLED'
  | 'SECRET_VERSION_CONFLICT'
  | 'SECRET_REVOKED_VERSION_REJECTED'
  | 'SECRET_EXPIRED_VERSION_REJECTED'
  | 'SECRET_CONSUMER_ADOPTION_FAILED'
  | 'SECRET_LIFECYCLE_NOT_TRACKED';

export interface SecretClock {
  readonly nowMs: () => number;
}

export interface ControlledSecretClock extends SecretClock {
  readonly advanceMs: (deltaMs: number) => number;
  readonly setMs: (epochMs: number) => void;
}

export interface ProviderLifecycleCapabilities {
  readonly supportsVersionDiscovery: boolean;
  readonly supportsRotation: boolean;
  readonly supportsExpiryMetadata: boolean;
  readonly supportsRevocationMetadata: boolean;
}

export interface SecretVersionLifecycleMetadata {
  readonly providerId: string;
  readonly secretKey: string;
  readonly version: string;
  readonly state: SecretLifecycleState;
  readonly expiresAtMs?: number;
  readonly revokedAtMs?: number;
  readonly notBeforeMs?: number;
  readonly reasonCode?: string;
}

export interface LifecycleAwareSecretsProvider extends SecretsProvider {
  readonly capabilities?: ProviderLifecycleCapabilities;
  readonly getLifecycleMetadata?: (request: {
    readonly referenceId: string;
    readonly secretKey: string;
    readonly version: string;
    readonly signal: AbortSignal;
  }) => Promise<SecretVersionLifecycleMetadata | null> | SecretVersionLifecycleMetadata | null;
  readonly discoverCandidateVersions?: (request: {
    readonly referenceId: string;
    readonly secretKey: string;
    readonly currentVersion: string;
    readonly signal: AbortSignal;
  }) => Promise<readonly string[]> | readonly string[];
}

export interface StaleValuePolicy {
  readonly allowExistingConsumerDuringOutage: boolean;
  readonly allowNewUseDuringOutage: boolean;
  readonly maxStaleWindowMs: number;
  readonly allowStaleIfExpired: false;
  readonly allowStaleIfRevoked: false;
  readonly allowStaleIfInvalid: false;
}

export interface SecretExpiryEvaluation {
  readonly contractVersion: typeof SECRET_LIFECYCLE_CONTRACT_VERSION;
  readonly status: 'valid' | 'expiring_soon' | 'expired' | 'revoked' | 'not_yet_valid' | 'metadata_unavailable';
  readonly state: SecretLifecycleState;
  readonly remainingMs?: number;
  readonly allowsNewUse: boolean;
  readonly evaluatedAtMs: number;
  readonly containsSecretValue: false;
}

export interface SecretLifecycleTransitionRecord {
  readonly contractVersion: typeof SECRET_LIFECYCLE_CONTRACT_VERSION;
  readonly sequence: number;
  readonly runtimeId: string;
  readonly role: ProcessRole;
  readonly redactedReferenceId: string;
  readonly providerId: string;
  readonly version: string;
  readonly fromState: SecretLifecycleState | null;
  readonly toState: SecretLifecycleState;
  readonly reasonCode: string;
  readonly atMs: number;
  readonly containsSecretValue: false;
}

export interface SecretLifecycleEvaluation {
  readonly contractVersion: typeof SECRET_LIFECYCLE_CONTRACT_VERSION;
  readonly redactedReferenceId: string;
  readonly providerId: string;
  readonly activeVersion: string;
  readonly state: SecretLifecycleState;
  readonly capabilities: ProviderLifecycleCapabilities;
  readonly expiry: SecretExpiryEvaluation;
  readonly allowsNewUse: boolean;
  readonly containsSecretValue: false;
}

export interface SecretRotationRequest {
  readonly referenceId: string;
  readonly targetVersion?: string;
  readonly expectedCurrentVersion?: string;
  readonly idempotencyKey: string;
  readonly consumerComponentId: string;
  readonly declaredReferenceIds: readonly string[];
  readonly sensitivityClass?: SecretSensitivityClass;
  readonly allowRollbackOnFailure?: boolean;
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
  readonly onConsumerAdopt?: (ctx: {
    readonly referenceId: string;
    readonly redactedReferenceId: string;
    readonly previousVersion: string;
    readonly nextVersion: string;
    readonly providerId: string;
    readonly withSecretBytes: <T>(fn: (bytes: Uint8Array) => T) => T;
  }) => Promise<void> | void;
}

export interface SecretRotationResult {
  readonly contractVersion: typeof SECRET_LIFECYCLE_CONTRACT_VERSION;
  readonly redactedReferenceId: string;
  readonly providerId: string;
  readonly previousVersion: string;
  readonly activeVersion: string;
  readonly retiredVersion: string | null;
  readonly state: SecretLifecycleState;
  readonly idempotencyKey: string;
  readonly idempotentReplay: boolean;
  readonly rolledBack: boolean;
  readonly containsSecretValue: false;
}

export interface OutageDecision {
  readonly allowed: boolean;
  readonly reason: string;
  readonly staleAgeMs?: number;
  readonly state: SecretLifecycleState;
}

export interface SecretLifecycleSnapshotEntry {
  readonly redactedReferenceId: string;
  readonly providerId: string;
  readonly activeVersion: string;
  readonly state: SecretLifecycleState;
  readonly retiredVersions: readonly string[];
  readonly revokedVersions: readonly string[];
  readonly lastVerifiedAtMs: number;
  readonly expiresAtMs?: number;
  readonly containsSecretValue: false;
}

export interface SecretLifecycleMetadata {
  readonly contractVersion: typeof SECRET_LIFECYCLE_CONTRACT_VERSION;
  readonly securityContractVersion: typeof RUNTIME_SECURITY_CONTRACT_VERSION;
  readonly secretsContractVersion: typeof SECRETS_PROVIDER_CONTRACT_VERSION;
  readonly protectionContractVersion: typeof SECRET_PROTECTION_CONTRACT_VERSION;
  readonly implementsAutomaticBackgroundRotation: false;
  readonly implementsSecretPersistence: false;
  readonly implementsCustomCryptography: false;
  readonly implementsAuthentication: false;
  readonly implementsTenantAuthorization: false;
  readonly claimsUniversalProviderRotation: false;
  readonly reusesSingleSecretsRegistry: true;
  readonly reusesF210ToF212: true;
}

export interface SecretLifecycleCoordinator {
  readonly contractVersion: typeof SECRET_LIFECYCLE_CONTRACT_VERSION;
  readonly runtimeId: string;
  readonly role: ProcessRole;
  readonly registerInitialVersion: (entry: {
    readonly referenceId: string;
    readonly providerId: string;
    readonly version: string;
    readonly ownerId: string;
    readonly sensitivityClass: SecretSensitivityClass;
    readonly lifecycleState?: SecretLifecycleState;
    readonly expiresAtMs?: number;
    readonly revokedAtMs?: number;
  }) => void;
  readonly evaluateReference: (
    referenceId: string,
    options?: { readonly warningWindowMs?: number; readonly timeoutMs?: number; readonly signal?: AbortSignal },
  ) => Promise<SecretLifecycleEvaluation>;
  readonly evaluateOutagePolicy: (
    referenceId: string,
    options: { readonly isExistingConsumer: boolean },
  ) => OutageDecision;
  readonly assertUsableForNewAccess: (
    referenceId: string,
    consumerComponentId: string,
    declaredReferenceIds: readonly string[],
  ) => void;
  readonly rotateSecret: (request: SecretRotationRequest) => Promise<SecretRotationResult>;
  readonly revokeVersion: (referenceId: string, version: string, reasonCode: string) => void;
  readonly getTransitionHistory: (referenceId?: string) => readonly SecretLifecycleTransitionRecord[];
  readonly getSnapshot: () => readonly SecretLifecycleSnapshotEntry[];
  readonly toJSON: () => Readonly<Record<string, unknown>>;
}

export const SECRET_LIFECYCLE_METADATA: SecretLifecycleMetadata = Object.freeze({
  contractVersion: SECRET_LIFECYCLE_CONTRACT_VERSION,
  securityContractVersion: RUNTIME_SECURITY_CONTRACT_VERSION,
  secretsContractVersion: SECRETS_PROVIDER_CONTRACT_VERSION,
  protectionContractVersion: SECRET_PROTECTION_CONTRACT_VERSION,
  implementsAutomaticBackgroundRotation: false,
  implementsSecretPersistence: false,
  implementsCustomCryptography: false,
  implementsAuthentication: false,
  implementsTenantAuthorization: false,
  claimsUniversalProviderRotation: false,
  reusesSingleSecretsRegistry: true,
  reusesF210ToF212: true,
});

export const SECRET_LIFECYCLE_TRANSITIONS: Readonly<Record<SecretLifecycleState, readonly SecretLifecycleState[]>> = deepFreeze({
  active: ['pending_rotation', 'expired', 'revoked', 'unavailable', 'invalid'],
  pending_rotation: ['active', 'rotated', 'expired', 'revoked', 'unavailable', 'invalid'],
  rotated: ['expired', 'revoked', 'unavailable', 'invalid'],
  expired: ['revoked', 'unavailable', 'invalid'],
  revoked: [],
  unavailable: ['active', 'pending_rotation', 'expired', 'revoked', 'invalid'],
  invalid: ['revoked', 'unavailable'],
});

export const DEFAULT_STALE_VALUE_POLICY: StaleValuePolicy = Object.freeze({
  allowExistingConsumerDuringOutage: false,
  allowNewUseDuringOutage: false,
  maxStaleWindowMs: 0,
  allowStaleIfExpired: false,
  allowStaleIfRevoked: false,
  allowStaleIfInvalid: false,
});

const NO_CAPABILITIES: ProviderLifecycleCapabilities = Object.freeze({
  supportsVersionDiscovery: false,
  supportsRotation: false,
  supportsExpiryMetadata: false,
  supportsRevocationMetadata: false,
});

const VERSION_PATTERN = /^v([1-9]\d*)$/;

export class SecretLifecycleError extends Error {
  readonly code: SecretLifecycleErrorCode;
  readonly classification: F1FailureClassification;
  readonly contractVersion: typeof SECRET_LIFECYCLE_CONTRACT_VERSION;
  readonly redactedReferenceId?: string;
  readonly providerId?: string;
  readonly version?: string;

  constructor(
    code: SecretLifecycleErrorCode,
    classification: F1FailureClassification,
    message: string,
    options: { readonly redactedReferenceId?: string; readonly providerId?: string; readonly version?: string } = {},
  ) {
    super(redactSensitiveValue(message).slice(0, 320));
    this.name = 'SecretLifecycleError';
    this.code = code;
    this.classification = classification;
    this.contractVersion = SECRET_LIFECYCLE_CONTRACT_VERSION;
    this.redactedReferenceId = options.redactedReferenceId;
    this.providerId = options.providerId;
    this.version = options.version;
  }
}

export function createSystemClock(): SecretClock {
  return Object.freeze({ nowMs: () => Date.now() });
}

export function createControlledClock(initialMs: number): ControlledSecretClock {
  let current = initialMs;
  return Object.freeze({
    nowMs: () => current,
    advanceMs: (deltaMs: number) => {
      if (!Number.isFinite(deltaMs) || deltaMs < 0) {
        throw new SecretLifecycleError('SECRET_INVALID_LIFECYCLE', 'VALIDATION', 'Clock advance deltaMs must be non-negative.');
      }
      current += deltaMs;
      return current;
    },
    setMs: (epochMs: number) => {
      if (!Number.isFinite(epochMs)) {
        throw new SecretLifecycleError('SECRET_INVALID_LIFECYCLE', 'VALIDATION', 'Clock epochMs must be finite.');
      }
      current = epochMs;
    },
  });
}

export function getProviderLifecycleCapabilities(provider: SecretsProvider): ProviderLifecycleCapabilities {
  const extended = provider as LifecycleAwareSecretsProvider;
  if (!extended.capabilities) return NO_CAPABILITIES;
  return Object.freeze({
    supportsVersionDiscovery: Boolean(extended.capabilities.supportsVersionDiscovery && typeof extended.discoverCandidateVersions === 'function'),
    supportsRotation: Boolean(extended.capabilities.supportsRotation),
    supportsExpiryMetadata: Boolean(extended.capabilities.supportsExpiryMetadata && typeof extended.getLifecycleMetadata === 'function'),
    supportsRevocationMetadata: Boolean(extended.capabilities.supportsRevocationMetadata && typeof extended.getLifecycleMetadata === 'function'),
  });
}

export function assertValidLifecycleTransition(from: SecretLifecycleState, to: SecretLifecycleState): void {
  if (from === to) return;
  const allowed = SECRET_LIFECYCLE_TRANSITIONS[from];
  if (!allowed || !allowed.includes(to)) {
    throw new SecretLifecycleError(
      'SECRET_INVALID_TRANSITION',
      'BUSINESS_RULE',
      `Forbidden secret lifecycle transition "${from}" -> "${to}".`,
    );
  }
}

export function evaluateSecretExpiry(
  metadata: SecretVersionLifecycleMetadata | null | undefined,
  clock: SecretClock,
  options: { readonly warningWindowMs?: number } = {},
): SecretExpiryEvaluation {
  const now = clock.nowMs();
  if (!metadata) {
    return Object.freeze({
      contractVersion: SECRET_LIFECYCLE_CONTRACT_VERSION,
      status: 'metadata_unavailable' as const,
      state: 'active' as const,
      allowsNewUse: true,
      evaluatedAtMs: now,
      containsSecretValue: false as const,
    });
  }
  if (metadata.state === 'revoked' || (metadata.revokedAtMs !== undefined && now >= metadata.revokedAtMs)) {
    return Object.freeze({
      contractVersion: SECRET_LIFECYCLE_CONTRACT_VERSION,
      status: 'revoked' as const,
      state: 'revoked' as const,
      allowsNewUse: false,
      evaluatedAtMs: now,
      containsSecretValue: false as const,
    });
  }
  if (metadata.state === 'expired' || (metadata.expiresAtMs !== undefined && now >= metadata.expiresAtMs)) {
    return Object.freeze({
      contractVersion: SECRET_LIFECYCLE_CONTRACT_VERSION,
      status: 'expired' as const,
      state: 'expired' as const,
      remainingMs: metadata.expiresAtMs !== undefined ? Math.min(0, metadata.expiresAtMs - now) : 0,
      allowsNewUse: false,
      evaluatedAtMs: now,
      containsSecretValue: false as const,
    });
  }
  if (metadata.notBeforeMs !== undefined && now < metadata.notBeforeMs) {
    return Object.freeze({
      contractVersion: SECRET_LIFECYCLE_CONTRACT_VERSION,
      status: 'not_yet_valid' as const,
      state: 'invalid' as const,
      allowsNewUse: false,
      evaluatedAtMs: now,
      containsSecretValue: false as const,
    });
  }
  if (metadata.state === 'invalid') {
    return Object.freeze({
      contractVersion: SECRET_LIFECYCLE_CONTRACT_VERSION,
      status: 'metadata_unavailable' as const,
      state: 'invalid' as const,
      allowsNewUse: false,
      evaluatedAtMs: now,
      containsSecretValue: false as const,
    });
  }
  if (metadata.expiresAtMs !== undefined) {
    const remainingMs = metadata.expiresAtMs - now;
    const warnMs = options.warningWindowMs ?? 0;
    const expiringSoon = warnMs > 0 && remainingMs <= warnMs;
    return Object.freeze({
      contractVersion: SECRET_LIFECYCLE_CONTRACT_VERSION,
      status: expiringSoon ? ('expiring_soon' as const) : ('valid' as const),
      state: metadata.state,
      remainingMs,
      allowsNewUse: metadata.state !== 'unavailable',
      evaluatedAtMs: now,
      containsSecretValue: false as const,
    });
  }
  return Object.freeze({
    contractVersion: SECRET_LIFECYCLE_CONTRACT_VERSION,
    status: 'valid' as const,
    state: metadata.state,
    allowsNewUse: metadata.state !== 'unavailable',
    evaluatedAtMs: now,
    containsSecretValue: false as const,
  });
}

function parseVersionNum(version: string): number {
  const m = VERSION_PATTERN.exec(version);
  return m ? Number(m[1]) : -1;
}

async function runBounded<T>(
  op: (signal: AbortSignal) => Promise<T> | T,
  timeoutMs: number,
  externalSignal: AbortSignal | undefined,
  redactedReferenceId: string,
  providerId: string,
): Promise<T> {
  if (externalSignal?.aborted) {
    throw new SecretLifecycleError('SECRET_ROTATION_CANCELLED', 'TIMEOUT', `Secret lifecycle operation cancelled for "${redactedReferenceId}".`, { redactedReferenceId, providerId });
  }
  const controller = new AbortController();
  let timedOut = false;
  let cancelled = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let rejectAbort: ((err: Error) => void) | undefined;

  const onAbort = (): void => {
    cancelled = true;
    controller.abort();
    rejectAbort?.(new SecretLifecycleError('SECRET_ROTATION_CANCELLED', 'TIMEOUT', `Secret lifecycle operation cancelled for "${redactedReferenceId}".`, { redactedReferenceId, providerId }));
  };
  externalSignal?.addEventListener('abort', onAbort, { once: true });

  const abortPromise = new Promise<never>((_, reject) => {
    rejectAbort = reject;
    timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
      reject(new SecretLifecycleError('SECRET_ROTATION_TIMEOUT', 'TIMEOUT', `Secret lifecycle operation timed out after ${timeoutMs}ms for "${redactedReferenceId}".`, { redactedReferenceId, providerId }));
    }, timeoutMs);
  });

  try {
    return await Promise.race([Promise.resolve().then(() => op(controller.signal)), abortPromise]);
  } catch (err) {
    if (err instanceof SecretLifecycleError) throw err;
    if (cancelled || externalSignal?.aborted) {
      throw new SecretLifecycleError('SECRET_ROTATION_CANCELLED', 'TIMEOUT', `Secret lifecycle operation cancelled for "${redactedReferenceId}".`, { redactedReferenceId, providerId });
    }
    if (timedOut) {
      throw new SecretLifecycleError('SECRET_ROTATION_TIMEOUT', 'TIMEOUT', `Secret lifecycle operation timed out after ${timeoutMs}ms for "${redactedReferenceId}".`, { redactedReferenceId, providerId });
    }
    throw new SecretLifecycleError('SECRET_UNAVAILABLE_LIFECYCLE', 'DEPENDENCY', `Lifecycle provider call failed for "${redactedReferenceId}".`, { redactedReferenceId, providerId });
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    externalSignal?.removeEventListener('abort', onAbort);
  }
}

interface TrackedEntry {
  referenceId: string;
  providerId: string;
  activeVersion: string;
  ownerId: string;
  sensitivityClass: SecretSensitivityClass;
  state: SecretLifecycleState;
  retiredVersions: Set<string>;
  revokedVersions: Set<string>;
  lastVerifiedAtMs: number;
  expiresAtMs?: number;
  revokedAtMs?: number;
}

/**
 * Creates a fresh, per-runtime secret lifecycle coordinator reusing the single
 * F2.11 SecretsRegistry/Resolver and F2.12 ProtectedSecretSession.
 */
export function createSecretLifecycleCoordinator(options: {
  readonly role: ProcessRole;
  readonly runtimeId: string;
  readonly registry: SecretsRegistry;
  readonly resolver: SecretsResolver;
  readonly providers?: readonly SecretsProvider[];
  readonly protectionSession?: ProtectedSecretSession;
  readonly clock?: SecretClock;
  readonly staleValuePolicy?: StaleValuePolicy;
}): SecretLifecycleCoordinator {
  const { role, runtimeId, registry, protectionSession } = options;
  assertRoleCapability(role, 'config_read');
  const clock = options.clock ?? createSystemClock();
  const stalePolicy = options.staleValuePolicy ?? DEFAULT_STALE_VALUE_POLICY;
  const safeRuntimeId = redactSensitiveValue(runtimeId).slice(0, 64);

  const lifecycleProviders = new Map<string, SecretsProvider>();
  for (const p of options.providers ?? []) {
    if (registry.getProvider(p.providerId)) {
      lifecycleProviders.set(p.providerId, p);
    }
  }
  const getEffectiveProvider = (providerId: string): SecretsProvider | undefined => {
    const registered = registry.getProvider(providerId);
    if (!registered) return undefined;
    return lifecycleProviders.get(providerId) ?? registered;
  };

  const tracked = new Map<string, TrackedEntry>();
  const inFlight = new Set<string>();
  const idempotencyResults = new Map<string, SecretRotationResult>();
  const history: SecretLifecycleTransitionRecord[] = [];

  const recordTransition = (
    entry: TrackedEntry,
    version: string,
    fromState: SecretLifecycleState | null,
    toState: SecretLifecycleState,
    reasonCode: string,
  ): void => {
    const rec: SecretLifecycleTransitionRecord = Object.freeze({
      contractVersion: SECRET_LIFECYCLE_CONTRACT_VERSION,
      sequence: history.length + 1,
      runtimeId: safeRuntimeId,
      role,
      redactedReferenceId: redactReferenceId(entry.referenceId),
      providerId: entry.providerId,
      version,
      fromState,
      toState,
      reasonCode: redactSensitiveValue(reasonCode).slice(0, 64),
      atMs: clock.nowMs(),
      containsSecretValue: false as const,
    });
    history.push(rec);
  };

  const transitionState = (entry: TrackedEntry, toState: SecretLifecycleState, reasonCode: string): void => {
    if (entry.state === toState) return;
    assertValidLifecycleTransition(entry.state, toState);
    const prev = entry.state;
    entry.state = toState;
    recordTransition(entry, entry.activeVersion, prev, toState, reasonCode);
  };

  const getTrackedOrThrow = (referenceId: string): TrackedEntry => {
    const entry = tracked.get(referenceId);
    if (!entry) {
      throw new SecretLifecycleError('SECRET_LIFECYCLE_NOT_TRACKED', 'NOT_FOUND', `Secret reference "${redactReferenceId(referenceId)}" is not tracked by lifecycle coordinator.`, { redactedReferenceId: redactReferenceId(referenceId) });
    }
    return entry;
  };

  const evaluateOutagePolicy = (referenceId: string, opts: { readonly isExistingConsumer: boolean }): OutageDecision => {
    const entry = getTrackedOrThrow(referenceId);
    if (entry.state === 'revoked' || entry.revokedVersions.has(entry.activeVersion)) {
      return Object.freeze({ allowed: false, reason: 'REVOKED_NEVER_STALE', state: 'revoked' as const });
    }
    if (entry.state === 'expired') {
      return Object.freeze({ allowed: false, reason: 'EXPIRED_NEVER_STALE', state: 'expired' as const });
    }
    if (entry.state === 'invalid') {
      return Object.freeze({ allowed: false, reason: 'INVALID_NEVER_STALE', state: 'invalid' as const });
    }
    const age = Math.max(0, clock.nowMs() - entry.lastVerifiedAtMs);
    if (!opts.isExistingConsumer) {
      return Object.freeze({ allowed: Boolean(stalePolicy.allowNewUseDuringOutage), reason: stalePolicy.allowNewUseDuringOutage ? 'NEW_USE_EXPLICITLY_ALLOWED' : 'NEW_USE_DENIED_DURING_OUTAGE', staleAgeMs: age, state: entry.state });
    }
    if (!stalePolicy.allowExistingConsumerDuringOutage || stalePolicy.maxStaleWindowMs <= 0) {
      return Object.freeze({ allowed: false, reason: 'OUTAGE_STALE_DISALLOWED_BY_POLICY', staleAgeMs: age, state: entry.state });
    }
    if (age > stalePolicy.maxStaleWindowMs) {
      return Object.freeze({ allowed: false, reason: 'OUTAGE_STALE_WINDOW_EXCEEDED', staleAgeMs: age, state: entry.state });
    }
    return Object.freeze({ allowed: true, reason: 'EXISTING_CONSUMER_WITHIN_STALE_WINDOW', staleAgeMs: age, state: entry.state });
  };

  const snapshotEntries = (): readonly SecretLifecycleSnapshotEntry[] =>
    Object.freeze(
      [...tracked.values()]
        .sort((a, b) => a.referenceId.localeCompare(b.referenceId))
        .map((e) =>
          Object.freeze({
            redactedReferenceId: redactReferenceId(e.referenceId),
            providerId: e.providerId,
            activeVersion: e.activeVersion,
            state: e.state,
            retiredVersions: Object.freeze([...e.retiredVersions].sort()),
            revokedVersions: Object.freeze([...e.revokedVersions].sort()),
            lastVerifiedAtMs: e.lastVerifiedAtMs,
            ...(e.expiresAtMs !== undefined ? { expiresAtMs: e.expiresAtMs } : {}),
            containsSecretValue: false as const,
          }),
        ),
    );

  return Object.freeze({
    contractVersion: SECRET_LIFECYCLE_CONTRACT_VERSION,
    runtimeId: safeRuntimeId,
    role,
    registerInitialVersion(input: Parameters<SecretLifecycleCoordinator['registerInitialVersion']>[0]) {
      const state = input.lifecycleState ?? 'active';
      const entry: TrackedEntry = {
        referenceId: input.referenceId,
        providerId: input.providerId,
        activeVersion: input.version,
        ownerId: input.ownerId,
        sensitivityClass: input.sensitivityClass,
        state,
        retiredVersions: new Set(),
        revokedVersions: state === 'revoked' ? new Set([input.version]) : new Set(),
        lastVerifiedAtMs: clock.nowMs(),
        expiresAtMs: input.expiresAtMs,
        revokedAtMs: input.revokedAtMs,
      };
      tracked.set(input.referenceId, entry);
      recordTransition(entry, input.version, null, state, 'initial_registration');
    },

    async evaluateReference(
      referenceId: string,
      evalOpts: { readonly warningWindowMs?: number; readonly timeoutMs?: number; readonly signal?: AbortSignal } = {},
    ) {
      const entry = getTrackedOrThrow(referenceId);
      const redacted = redactReferenceId(referenceId);
      const provider = getEffectiveProvider(entry.providerId);
      const capabilities = provider ? getProviderLifecycleCapabilities(provider) : NO_CAPABILITIES;
      const extended = provider as LifecycleAwareSecretsProvider | undefined;
      const timeoutMs = Math.min(Math.max(1, evalOpts.timeoutMs ?? DEFAULT_SECRET_TIMEOUT_MS), MAX_SECRET_TIMEOUT_MS);

      let meta: SecretVersionLifecycleMetadata | null = null;
      if (entry.revokedVersions.has(entry.activeVersion)) {
        meta = { providerId: entry.providerId, secretKey: redacted, version: entry.activeVersion, state: 'revoked', revokedAtMs: entry.revokedAtMs ?? clock.nowMs() };
      } else if (extended?.getLifecycleMetadata && (capabilities.supportsExpiryMetadata || capabilities.supportsRevocationMetadata)) {
        const ref = registry.getReference(referenceId);
        try {
          meta = await runBounded(
            (signal) => extended.getLifecycleMetadata!({ referenceId, secretKey: ref?.secretKey ?? '', version: entry.activeVersion, signal }),
            timeoutMs,
            evalOpts.signal,
            redacted,
            entry.providerId,
          );
          if (meta) {
            entry.expiresAtMs = meta.expiresAtMs;
            entry.revokedAtMs = meta.revokedAtMs;
          }
        } catch {
          transitionState(entry, 'unavailable', 'provider_metadata_outage');
          return Object.freeze({
            contractVersion: SECRET_LIFECYCLE_CONTRACT_VERSION,
            redactedReferenceId: redacted,
            providerId: entry.providerId,
            activeVersion: entry.activeVersion,
            state: entry.state,
            capabilities,
            expiry: Object.freeze({ contractVersion: SECRET_LIFECYCLE_CONTRACT_VERSION, status: 'metadata_unavailable' as const, state: 'unavailable' as const, allowsNewUse: false, evaluatedAtMs: clock.nowMs(), containsSecretValue: false as const }),
            allowsNewUse: false,
            containsSecretValue: false as const,
          });
        }
      } else if (entry.expiresAtMs !== undefined || entry.revokedAtMs !== undefined || entry.state !== 'active') {
        meta = { providerId: entry.providerId, secretKey: redacted, version: entry.activeVersion, state: entry.state, expiresAtMs: entry.expiresAtMs, revokedAtMs: entry.revokedAtMs };
      }

      const expiry = evaluateSecretExpiry(meta, clock, { warningWindowMs: evalOpts.warningWindowMs });
      if (expiry.state === 'revoked') {
        entry.revokedVersions.add(entry.activeVersion);
        transitionState(entry, 'revoked', 'revocation_detected');
      } else if (expiry.state === 'expired') {
        transitionState(entry, 'expired', 'expiry_detected');
      } else if (expiry.state === 'invalid') {
        transitionState(entry, 'invalid', 'invalid_metadata');
      } else if (entry.state === 'unavailable' && meta && expiry.allowsNewUse) {
        transitionState(entry, 'active', 'provider_recovered');
        entry.lastVerifiedAtMs = clock.nowMs();
      } else if (expiry.allowsNewUse && entry.state === 'active') {
        entry.lastVerifiedAtMs = clock.nowMs();
      }

      return Object.freeze({
        contractVersion: SECRET_LIFECYCLE_CONTRACT_VERSION,
        redactedReferenceId: redacted,
        providerId: entry.providerId,
        activeVersion: entry.activeVersion,
        state: entry.state,
        capabilities,
        expiry,
        allowsNewUse: expiry.allowsNewUse && entry.state === 'active',
        containsSecretValue: false as const,
      });
    },

    evaluateOutagePolicy,

    assertUsableForNewAccess(referenceId: string, consumerComponentId: string, declaredReferenceIds: readonly string[]) {
      const entry = getTrackedOrThrow(referenceId);
      const redacted = redactReferenceId(referenceId);
      if (!declaredReferenceIds.includes(referenceId)) {
        throw new SecretLifecycleError('SECRET_INVALID_LIFECYCLE', 'AUTHORIZATION', `Component "${consumerComponentId}" did not declare secret "${redacted}".`, { redactedReferenceId: redacted, providerId: entry.providerId });
      }
      if (entry.state === 'revoked' || entry.revokedVersions.has(entry.activeVersion)) {
        throw new SecretLifecycleError('SECRET_REVOKED', 'AUTHORIZATION', `Secret "${redacted}" is revoked and cannot be used.`, { redactedReferenceId: redacted, providerId: entry.providerId, version: entry.activeVersion });
      }
      if (entry.state === 'expired' || (entry.expiresAtMs !== undefined && clock.nowMs() >= entry.expiresAtMs)) {
        if (entry.state !== 'expired') transitionState(entry, 'expired', 'expiry_enforced_on_access');
        throw new SecretLifecycleError('SECRET_EXPIRED', 'AUTHORIZATION', `Secret "${redacted}" is expired and cannot be used.`, { redactedReferenceId: redacted, providerId: entry.providerId, version: entry.activeVersion });
      }
      if (entry.state === 'unavailable') {
        throw new SecretLifecycleError('SECRET_UNAVAILABLE_LIFECYCLE', 'DEPENDENCY', `Secret "${redacted}" is unavailable for new access.`, { redactedReferenceId: redacted, providerId: entry.providerId, version: entry.activeVersion });
      }
      if (entry.state === 'invalid') {
        throw new SecretLifecycleError('SECRET_INVALID_LIFECYCLE', 'VALIDATION', `Secret "${redacted}" is invalid and cannot be used.`, { redactedReferenceId: redacted, providerId: entry.providerId, version: entry.activeVersion });
      }
    },

    async rotateSecret(request: SecretRotationRequest) {
      const entry = getTrackedOrThrow(request.referenceId);
      const redacted = redactReferenceId(request.referenceId);
      const idemKey = `${request.referenceId}::${request.idempotencyKey}`;
      const priorResult = idempotencyResults.get(idemKey);
      if (priorResult) {
        return Object.freeze({ ...priorResult, idempotentReplay: true });
      }
      if (inFlight.has(request.referenceId)) {
        throw new SecretLifecycleError('SECRET_ROTATION_IN_PROGRESS', 'CONFLICT', `Rotation already in progress for "${redacted}".`, { redactedReferenceId: redacted, providerId: entry.providerId });
      }
      if (request.expectedCurrentVersion && request.expectedCurrentVersion !== entry.activeVersion) {
        throw new SecretLifecycleError('SECRET_VERSION_CONFLICT', 'CONFLICT', `Expected current version "${request.expectedCurrentVersion}", observed "${entry.activeVersion}" for "${redacted}".`, { redactedReferenceId: redacted, providerId: entry.providerId });
      }
      const provider = getEffectiveProvider(entry.providerId);
      const ref = registry.getReference(request.referenceId);
      if (!provider || !ref) {
        throw new SecretLifecycleError('SECRET_UNAVAILABLE_LIFECYCLE', 'DEPENDENCY', `Provider or reference missing for "${redacted}".`, { redactedReferenceId: redacted, providerId: entry.providerId });
      }
      const caps = getProviderLifecycleCapabilities(provider);
      if (!caps.supportsRotation) {
        throw new SecretLifecycleError('SECRET_ROTATION_UNSUPPORTED', 'BUSINESS_RULE', `Provider "${entry.providerId}" does not declare rotation capability for "${redacted}".`, { redactedReferenceId: redacted, providerId: entry.providerId });
      }
      if (!request.declaredReferenceIds.includes(request.referenceId)) {
        throw new SecretLifecycleError('SECRET_INVALID_LIFECYCLE', 'AUTHORIZATION', `Consumer "${request.consumerComponentId}" did not declare secret "${redacted}".`, { redactedReferenceId: redacted, providerId: entry.providerId });
      }

      const timeoutMs = Math.min(Math.max(1, request.timeoutMs ?? DEFAULT_SECRET_TIMEOUT_MS), MAX_SECRET_TIMEOUT_MS);
      const extended = provider as LifecycleAwareSecretsProvider;
      inFlight.add(request.referenceId);
      const previousVersion = entry.activeVersion;
      const previousState = entry.state;

      try {
        let targetVersion = request.targetVersion;
        if (!targetVersion) {
          if (!caps.supportsVersionDiscovery || !extended.discoverCandidateVersions) {
            throw new SecretLifecycleError('SECRET_ROTATION_UNSUPPORTED', 'BUSINESS_RULE', `Provider "${entry.providerId}" does not support version discovery for "${redacted}".`, { redactedReferenceId: redacted, providerId: entry.providerId });
          }
          const candidates = await runBounded(
            (signal) => extended.discoverCandidateVersions!({ referenceId: ref.referenceId, secretKey: ref.secretKey, currentVersion: previousVersion, signal }),
            timeoutMs,
            request.signal,
            redacted,
            entry.providerId,
          );
          const ranked = [...new Set(candidates)]
            .filter((v) => parseVersionNum(v) > 0 && v !== previousVersion && !entry.revokedVersions.has(v))
            .sort((a, b) => parseVersionNum(b) - parseVersionNum(a));
          targetVersion = ranked[0];
          if (!targetVersion) {
            throw new SecretLifecycleError('SECRET_VERSION_CONFLICT', 'CONFLICT', `No valid newer candidate version discovered for "${redacted}".`, { redactedReferenceId: redacted, providerId: entry.providerId });
          }
        }
        if (parseVersionNum(targetVersion) <= 0) {
          throw new SecretLifecycleError('SECRET_INVALID_LIFECYCLE', 'VALIDATION', `Malformed target secret version "${targetVersion}" for "${redacted}".`, { redactedReferenceId: redacted, providerId: entry.providerId });
        }
        if (entry.revokedVersions.has(targetVersion)) {
          throw new SecretLifecycleError('SECRET_REVOKED_VERSION_REJECTED', 'AUTHORIZATION', `Target version "${targetVersion}" for "${redacted}" is revoked.`, { redactedReferenceId: redacted, providerId: entry.providerId, version: targetVersion });
        }
        if (targetVersion === previousVersion && entry.state === 'active') {
          const sameResult: SecretRotationResult = Object.freeze({
            contractVersion: SECRET_LIFECYCLE_CONTRACT_VERSION,
            redactedReferenceId: redacted,
            providerId: entry.providerId,
            previousVersion,
            activeVersion: previousVersion,
            retiredVersion: null,
            state: 'active',
            idempotencyKey: request.idempotencyKey,
            idempotentReplay: false,
            rolledBack: false,
            containsSecretValue: false,
          });
          idempotencyResults.set(idemKey, sameResult);
          return sameResult;
        }

        if (entry.state === 'active' || entry.state === 'unavailable') {
          transitionState(entry, 'pending_rotation', 'rotation_started');
        }

        // Validate target version metadata if provider exposes it.
        if (extended.getLifecycleMetadata && (caps.supportsExpiryMetadata || caps.supportsRevocationMetadata)) {
          const candMeta = await runBounded(
            (signal) => extended.getLifecycleMetadata!({ referenceId: ref.referenceId, secretKey: ref.secretKey, version: targetVersion!, signal }),
            timeoutMs,
            request.signal,
            redacted,
            entry.providerId,
          );
          const candExpiry = evaluateSecretExpiry(candMeta, clock);
          if (candExpiry.state === 'revoked') {
            entry.revokedVersions.add(targetVersion);
            throw new SecretLifecycleError('SECRET_REVOKED_VERSION_REJECTED', 'AUTHORIZATION', `Candidate version "${targetVersion}" is revoked.`, { redactedReferenceId: redacted, providerId: entry.providerId, version: targetVersion });
          }
          if (candExpiry.state === 'expired') {
            throw new SecretLifecycleError('SECRET_EXPIRED_VERSION_REJECTED', 'AUTHORIZATION', `Candidate version "${targetVersion}" is expired.`, { redactedReferenceId: redacted, providerId: entry.providerId, version: targetVersion });
          }
          if (candMeta?.expiresAtMs !== undefined) entry.expiresAtMs = candMeta.expiresAtMs;
        }

        // Fetch candidate payload through bounded lookup without leaking secret values.
        const rawCandidate = await runBounded(
          (signal) => provider.lookup({ referenceId: ref.referenceId, redactedReferenceId: redacted, secretKey: ref.secretKey, version: targetVersion!, role, componentId: request.consumerComponentId, signal }),
          timeoutMs,
          request.signal,
          redacted,
          entry.providerId,
        );
        if (!rawCandidate || typeof rawCandidate.value !== 'string' || rawCandidate.value.length === 0 || rawCandidate.version !== targetVersion) {
          throw new SecretLifecycleError('SECRET_INVALID_LIFECYCLE', 'DEPENDENCY', `Candidate version "${targetVersion}" payload validation failed for "${redacted}".`, { redactedReferenceId: redacted, providerId: entry.providerId, version: targetVersion });
        }

        // Controlled consumer adoption with scoped buffer cleared in finally.
        const candidateBytes = Buffer.from(rawCandidate.value, 'utf8');
        try {
          if (request.onConsumerAdopt) {
            await request.onConsumerAdopt({
              referenceId: ref.referenceId,
              redactedReferenceId: redacted,
              previousVersion,
              nextVersion: targetVersion,
              providerId: entry.providerId,
              withSecretBytes<T>(fn: (bytes: Uint8Array) => T): T {
                const slice = Uint8Array.from(candidateBytes);
                try {
                  return fn(slice);
                } finally {
                  slice.fill(0);
                }
              },
            });
          }
        } catch {
          throw new SecretLifecycleError('SECRET_CONSUMER_ADOPTION_FAILED', 'DEPENDENCY', `Consumer adoption failed for "${redacted}" version "${targetVersion}".`, { redactedReferenceId: redacted, providerId: entry.providerId, version: targetVersion });
        } finally {
          candidateBytes.fill(0);
        }

        // Verify F2.12 session wasn't disposed during async rotation if provided.
        if (protectionSession?.isDisposed()) {
          throw new SecretLifecycleError('SECRET_UNAVAILABLE_LIFECYCLE', 'CONFLICT', `Secret protection session disposed during rotation of "${redacted}".`, { redactedReferenceId: redacted, providerId: entry.providerId });
        }

        // Retire old version and adopt new version atomically.
        entry.retiredVersions.add(previousVersion);
        recordTransition(entry, previousVersion, entry.state, 'rotated', 'old_version_retired');
        entry.activeVersion = targetVersion;
        entry.lastVerifiedAtMs = clock.nowMs();
        transitionState(entry, 'active', 'new_version_adopted');

        const result: SecretRotationResult = Object.freeze({
          contractVersion: SECRET_LIFECYCLE_CONTRACT_VERSION,
          redactedReferenceId: redacted,
          providerId: entry.providerId,
          previousVersion,
          activeVersion: targetVersion,
          retiredVersion: previousVersion,
          state: entry.state,
          idempotencyKey: request.idempotencyKey,
          idempotentReplay: false,
          rolledBack: false,
          containsSecretValue: false,
        });
        idempotencyResults.set(idemKey, result);
        return result;
      } catch (err) {
        // Explicit rollback semantics: never silently restore revoked, expired, or invalid versions.
        const canRollback =
          request.allowRollbackOnFailure !== false &&
          previousState === 'active' &&
          !entry.revokedVersions.has(previousVersion) &&
          entry.state === 'pending_rotation';
        if (canRollback) {
          transitionState(entry, 'active', 'rotation_failed_rollback_previous');
        } else if (entry.state === 'pending_rotation') {
          transitionState(entry, 'unavailable', 'rotation_failed_no_rollback');
        }
        if (err instanceof SecretLifecycleError) throw err;
        throw new SecretLifecycleError('SECRET_UNAVAILABLE_LIFECYCLE', 'DEPENDENCY', `Rotation failed for "${redacted}".`, { redactedReferenceId: redacted, providerId: entry.providerId });
      } finally {
        inFlight.delete(request.referenceId);
      }
    },

    revokeVersion(referenceId: string, version: string, reasonCode: string) {
      const entry = getTrackedOrThrow(referenceId);
      entry.revokedVersions.add(version);
      if (entry.activeVersion === version) {
        entry.revokedAtMs = clock.nowMs();
        transitionState(entry, 'revoked', reasonCode || 'manual_revocation');
      } else {
        recordTransition(entry, version, 'rotated', 'revoked', reasonCode || 'retired_version_revoked');
      }
    },

    getTransitionHistory(referenceId?: string) {
      if (!referenceId) return Object.freeze([...history]);
      const redacted = redactReferenceId(referenceId);
      return Object.freeze(history.filter((h) => h.redactedReferenceId === redacted));
    },

    getSnapshot: snapshotEntries,
    toJSON: () => Object.freeze({
      contractVersion: SECRET_LIFECYCLE_CONTRACT_VERSION,
      runtimeId: safeRuntimeId,
      role,
      entries: snapshotEntries(),
      transitionCount: history.length,
      containsSecretValue: false as const,
    }),
  });
}
