/**
 * DISTROVA F2.03 — Explicit Dependency Injection & Component Registration Container.
 *
 * Guarantees:
 *   - Isolated per-runtime container instances (no global mutable registry,
 *     no import-time registration side effects, no uncontrolled service locator).
 *   - Typed, immutable tokens with strict format validation.
 *   - Explicit dependency declaration for values, factories, and class constructors.
 *     Factories/constructors receive a sealed pre-resolved reader containing ONLY
 *     declared dependencies (never the container itself).
 *   - Strict lifetime semantics & captive-dependency prevention:
 *       singleton (rank 3) -> singleton only
 *       scoped    (rank 2) -> singleton or scoped
 *       transient (rank 1) -> singleton, scoped (inside a scope), or transient
 *   - Explicit F1.04 ownership, conflict detection, deterministic cycle detection,
 *     locking, and idempotent LIFO disposal.
 *   - Production containers forbid overrides; test overrides require an explicit
 *     isolated container via createTestDiContainer().
 */

import {
  RuntimeBootstrapError,
  SUPPORTED_PROCESS_ROLES,
  type F1FailureClassification,
  type ProcessRole,
} from './types.ts';

export type ComponentLifetime = 'singleton' | 'scoped' | 'transient';
export type DisposalOwnership = 'container' | 'external';

export type DiErrorCode =
  | 'DI_INVALID_TOKEN'
  | 'DI_INVALID_REGISTRATION'
  | 'DI_INVALID_OWNER'
  | 'DI_INVALID_ROLE'
  | 'DI_INVALID_LIFETIME'
  | 'DI_DUPLICATE_TOKEN'
  | 'DI_OWNERSHIP_CONFLICT'
  | 'DI_MISSING_REGISTRATION'
  | 'DI_UNDECLARED_DEPENDENCY'
  | 'DI_ROLE_MISMATCH'
  | 'DI_CIRCULAR_DEPENDENCY'
  | 'DI_LIFETIME_MISMATCH'
  | 'DI_SCOPE_REQUIRED'
  | 'DI_CONTAINER_LOCKED'
  | 'DI_DISPOSED'
  | 'DI_INVALID_OVERRIDE'
  | 'DI_RESOLUTION_FAILED';

export interface DiToken<T = unknown> {
  readonly id: string;
  readonly contract: string;
  readonly kind: 'DISTROVA_DI_TOKEN';
  readonly __contractType?: () => T;
}

export interface DiDependencyReader {
  readonly get: <V>(token: DiToken<V>) => V;
}

export interface DiDisposalFailure {
  readonly tokenId: string;
  readonly errorName: string;
  readonly message: string;
}

export interface DiDisposalReport {
  readonly attemptedOrder: readonly string[];
  readonly failures: readonly DiDisposalFailure[];
}

export interface DiRegistrationSummary {
  readonly id: string;
  readonly contract: string;
  readonly ownerId: string;
  readonly allowedRoles: readonly ProcessRole[];
  readonly lifetime: ComponentLifetime;
  readonly dependencies: readonly string[];
  readonly disposalOwnership: DisposalOwnership;
  readonly isOverride: boolean;
}

export interface BaseDiRegistration<T> {
  readonly token: DiToken<T>;
  readonly ownerId: string;
  readonly allowedRoles: readonly ProcessRole[];
  readonly lifetime: ComponentLifetime;
  readonly disposalOwnership?: DisposalOwnership;
  readonly dispose?: (instance: T) => void | Promise<void>;
}

export interface ValueRegistration<T> extends BaseDiRegistration<T> {
  readonly useValue: T;
  readonly dependencies?: readonly DiToken<unknown>[];
}

export interface FactoryRegistration<T> extends BaseDiRegistration<T> {
  readonly dependencies: readonly DiToken<unknown>[];
  readonly useFactory: (deps: DiDependencyReader) => T;
}

export interface ClassRegistration<T, Args extends readonly unknown[]> extends BaseDiRegistration<T> {
  readonly dependencies: readonly DiToken<unknown>[];
  readonly useClass: new (...args: Args) => T;
  readonly createArgs: (deps: DiDependencyReader) => Args;
}

export class DiError extends Error {
  readonly code: DiErrorCode;
  readonly classification: F1FailureClassification;
  readonly tokenId?: string;
  readonly ownerId?: string;

  constructor(
    code: DiErrorCode,
    classification: F1FailureClassification,
    message: string,
    options: { readonly tokenId?: string; readonly ownerId?: string; readonly cause?: unknown } = {},
  ) {
    super(message);
    this.name = 'DiError';
    this.code = code;
    this.classification = classification;
    this.tokenId = options.tokenId;
    this.ownerId = options.ownerId;
    if (options.cause !== undefined) this.cause = options.cause;
  }
}

export const SUPPORTED_COMPONENT_LIFETIMES: readonly ComponentLifetime[] = [
  'singleton',
  'scoped',
  'transient',
];

const LIFETIME_RANK: Readonly<Record<ComponentLifetime, number>> = Object.freeze({
  transient: 1,
  scoped: 2,
  singleton: 3,
});
const TOKEN_ID_PATTERN = /^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$/;
const VALID_ROLES = new Set<string>(SUPPORTED_PROCESS_ROLES);
const VALID_LIFETIMES = new Set<string>(SUPPORTED_COMPONENT_LIFETIMES);

const isValidRole = (role: string): role is ProcessRole => VALID_ROLES.has(role);
const isValidLifetime = (lt: string): lt is ComponentLifetime => VALID_LIFETIMES.has(lt);

function isDiToken(value: unknown): value is DiToken<unknown> {
  if (!value || typeof value !== 'object') return false;
  const c = value as Record<string, unknown>;
  return (
    c.kind === 'DISTROVA_DI_TOKEN' &&
    typeof c.id === 'string' &&
    TOKEN_ID_PATTERN.test(c.id) &&
    typeof c.contract === 'string' &&
    c.contract.trim().length > 0
  );
}

function redactMessage(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  return raw
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [REDACTED]')
    .replace(/((?:password|secret|token|api[_-]?key|dsn)\s*[=:]\s*)[^\s,;]+/gi, '$1[REDACTED]')
    .replace(/(:\/\/)[^:@/\s]+:[^@/\s]+@/g, '$1[REDACTED]:[REDACTED]@')
    .slice(0, 300);
}

function fail(
  code: DiErrorCode,
  classification: F1FailureClassification,
  message: string,
  options?: { readonly tokenId?: string; readonly ownerId?: string; readonly cause?: unknown },
): never {
  throw new DiError(code, classification, message, options);
}

/** Creates a frozen, typed DI registration token. */
export function createToken<T>(id: string, contract: string): DiToken<T> {
  if (typeof id !== 'string' || !TOKEN_ID_PATTERN.test(id)) {
    fail('DI_INVALID_TOKEN', 'VALIDATION', `Invalid DI token id "${String(id)}".`);
  }
  if (typeof contract !== 'string' || !contract.trim()) {
    fail('DI_INVALID_TOKEN', 'VALIDATION', `DI token "${id}" requires a non-empty contract.`, {
      tokenId: id,
    });
  }
  return Object.freeze({ id, contract: contract.trim(), kind: 'DISTROVA_DI_TOKEN' as const });
}

interface InternalEntry {
  readonly id: string;
  readonly contract: string;
  readonly ownerId: string;
  readonly allowedRoles: readonly ProcessRole[];
  readonly lifetime: ComponentLifetime;
  readonly dependencies: readonly DiToken<unknown>[];
  readonly depIds: readonly string[];
  readonly disposalOwnership: DisposalOwnership;
  readonly isOverride: boolean;
  readonly isValue: boolean;
  readonly valueInstance?: unknown;
  readonly instantiate: (reader: DiDependencyReader) => unknown;
  readonly dispose?: (instance: unknown) => void | Promise<void>;
}

interface TrackedInstance {
  readonly instanceId: number;
  readonly tokenId: string;
  readonly instance: unknown;
  readonly dispose: (instance: unknown) => void | Promise<void>;
}

interface ScopeState {
  readonly scopeId: string;
  readonly scopedInstances: Map<string, unknown>;
  readonly tracked: TrackedInstance[];
  disposed: boolean;
}

export interface DiScope {
  readonly scopeId: string;
  readonly role: ProcessRole;
  readonly isDisposed: () => boolean;
  readonly resolve: <T>(token: DiToken<T>) => T;
  readonly dispose: () => Promise<DiDisposalReport>;
}

export interface DiContainer {
  readonly role: ProcessRole;
  readonly mode: 'production' | 'test';
  readonly isLocked: () => boolean;
  readonly isDisposed: () => boolean;
  readonly registerValue: <T>(registration: ValueRegistration<T>) => DiContainer;
  readonly registerFactory: <T>(registration: FactoryRegistration<T>) => DiContainer;
  readonly registerClass: <T, Args extends readonly unknown[]>(
    registration: ClassRegistration<T, Args>,
  ) => DiContainer;
  readonly overrideValue: <T>(registration: ValueRegistration<T>) => DiContainer;
  readonly overrideFactory: <T>(registration: FactoryRegistration<T>) => DiContainer;
  readonly has: (token: DiToken<unknown>) => boolean;
  readonly list: () => readonly DiRegistrationSummary[];
  readonly validate: () => readonly string[];
  readonly lock: () => DiContainer;
  readonly resolve: <T>(token: DiToken<T>) => T;
  readonly createScope: (scopeId: string) => DiScope;
  readonly dispose: () => Promise<DiDisposalReport>;
}

export interface DiContainerOptions {
  readonly role: ProcessRole;
  readonly allowedOwners?: ReadonlySet<string>;
}

function buildDependencyReader(
  ownerTokenId: string,
  declaredMap: ReadonlyMap<string, unknown>,
): DiDependencyReader {
  return Object.freeze({
    get<V>(token: DiToken<V>): V {
      if (!isDiToken(token)) {
        fail('DI_INVALID_TOKEN', 'VALIDATION', `"${ownerTokenId}" read an invalid DI token.`, {
          tokenId: ownerTokenId,
        });
      }
      if (!declaredMap.has(token.id)) {
        fail(
          'DI_UNDECLARED_DEPENDENCY',
          'VALIDATION',
          `Component "${ownerTokenId}" attempted to read undeclared dependency "${token.id}".`,
          { tokenId: ownerTokenId },
        );
      }
      return declaredMap.get(token.id) as V;
    },
  });
}

function createContainerInternal(
  options: DiContainerOptions & { readonly mode: 'production' | 'test' },
): DiContainer {
  const { role, allowedOwners, mode } = options;
  if (!isValidRole(role)) {
    fail('DI_INVALID_ROLE', 'VALIDATION', `Unsupported process role: "${String(role)}".`);
  }

  const entries = new Map<string, InternalEntry>();
  const singletons = new Map<string, unknown>();
  const containerTracked: TrackedInstance[] = [];
  const activeScopes: Array<{
    readonly scopeId: string;
    readonly isDisposed: () => boolean;
    readonly disposeInternal: () => Promise<DiDisposalReport>;
  }> = [];
  const disposedInstanceIds = new Set<number>();

  let instanceSeq = 0;
  let locked = false;
  let disposed = false;
  let cachedDisposeReport: DiDisposalReport | null = null;
  let disposeInFlight: Promise<DiDisposalReport> | null = null;

  const ensureNotDisposed = (): void => {
    if (disposed) fail('DI_DISPOSED', 'CONFLICT', `DI container for "${role}" is disposed.`);
  };

  const ensureMutable = (tokenId?: string): void => {
    ensureNotDisposed();
    if (locked) {
      fail('DI_CONTAINER_LOCKED', 'CONFLICT', `DI container for "${role}" is locked.`, { tokenId });
    }
  };

  const assertDependencyEdge = (consumer: InternalEntry, depId: string): InternalEntry => {
    const dep = entries.get(depId);
    if (!dep) {
      fail(
        'DI_MISSING_REGISTRATION',
        'NOT_FOUND',
        `Component "${consumer.id}" depends on unregistered token "${depId}".`,
        { tokenId: consumer.id, ownerId: consumer.ownerId },
      );
    }
    if (!dep.allowedRoles.includes(role)) {
      fail(
        'DI_ROLE_MISMATCH',
        'AUTHORIZATION',
        `Component "${consumer.id}" (role "${role}") depends on "${depId}" (not allowed for "${role}").`,
        { tokenId: consumer.id, ownerId: consumer.ownerId },
      );
    }
    if (LIFETIME_RANK[dep.lifetime] < LIFETIME_RANK[consumer.lifetime]) {
      fail(
        'DI_LIFETIME_MISMATCH',
        'VALIDATION',
        `Captive dependency rejected: "${consumer.id}" (${consumer.lifetime}) cannot depend on shorter-lived "${depId}" (${dep.lifetime}).`,
        { tokenId: consumer.id, ownerId: consumer.ownerId },
      );
    }
    return dep;
  };

  const validateBase = <T>(
    reg: BaseDiRegistration<T>,
    deps: readonly DiToken<unknown>[],
    isOverride: boolean,
  ): { readonly depIds: readonly string[]; readonly disposalOwnership: DisposalOwnership } => {
    if (!reg || !isDiToken(reg.token)) {
      fail('DI_INVALID_TOKEN', 'VALIDATION', 'Registration requires a valid DI token.');
    }
    const tokenId = reg.token.id;
    ensureMutable(tokenId);

    if (typeof reg.ownerId !== 'string' || !reg.ownerId.trim()) {
      fail('DI_INVALID_OWNER', 'VALIDATION', `Registration "${tokenId}" requires ownerId.`, {
        tokenId,
      });
    }
    if (allowedOwners && !allowedOwners.has(reg.ownerId)) {
      fail(
        'DI_INVALID_OWNER',
        'VALIDATION',
        `Registration "${tokenId}" declares unknown ownerId "${reg.ownerId}".`,
        { tokenId, ownerId: reg.ownerId },
      );
    }
    if (!Array.isArray(reg.allowedRoles) || reg.allowedRoles.length === 0) {
      fail('DI_INVALID_ROLE', 'VALIDATION', `Registration "${tokenId}" requires allowedRoles.`, {
        tokenId,
        ownerId: reg.ownerId,
      });
    }
    for (const r of reg.allowedRoles) {
      if (!isValidRole(r)) {
        fail('DI_INVALID_ROLE', 'VALIDATION', `Unsupported role "${String(r)}" on "${tokenId}".`, {
          tokenId,
          ownerId: reg.ownerId,
        });
      }
    }
    if (!isValidLifetime(reg.lifetime)) {
      fail(
        'DI_INVALID_LIFETIME',
        'VALIDATION',
        `Unsupported lifetime "${String(reg.lifetime)}" on "${tokenId}".`,
        { tokenId, ownerId: reg.ownerId },
      );
    }
    if (!Array.isArray(deps)) {
      fail('DI_INVALID_REGISTRATION', 'VALIDATION', `"${tokenId}" requires dependencies array.`, {
        tokenId,
        ownerId: reg.ownerId,
      });
    }

    const disposalOwnership: DisposalOwnership =
      reg.disposalOwnership ?? (reg.dispose ? 'container' : 'external');
    if (disposalOwnership !== 'container' && disposalOwnership !== 'external') {
      fail(
        'DI_INVALID_REGISTRATION',
        'VALIDATION',
        `Invalid disposalOwnership "${String(disposalOwnership)}" on "${tokenId}".`,
        { tokenId, ownerId: reg.ownerId },
      );
    }
    if (disposalOwnership === 'external' && reg.dispose) {
      fail(
        'DI_INVALID_REGISTRATION',
        'VALIDATION',
        `"${tokenId}" cannot supply dispose when disposalOwnership is "external".`,
        { tokenId, ownerId: reg.ownerId },
      );
    }
    if (reg.dispose !== undefined && typeof reg.dispose !== 'function') {
      fail('DI_INVALID_REGISTRATION', 'VALIDATION', `"${tokenId}" dispose must be a function.`, {
        tokenId,
        ownerId: reg.ownerId,
      });
    }

    const depIds: string[] = [];
    const seenDeps = new Set<string>();
    for (const dep of deps) {
      if (!isDiToken(dep)) {
        fail('DI_INVALID_TOKEN', 'VALIDATION', `"${tokenId}" declares an invalid dependency.`, {
          tokenId,
          ownerId: reg.ownerId,
        });
      }
      if (dep.id === tokenId) {
        fail('DI_CIRCULAR_DEPENDENCY', 'VALIDATION', `"${tokenId}" cannot depend on itself.`, {
          tokenId,
          ownerId: reg.ownerId,
        });
      }
      if (!seenDeps.has(dep.id)) {
        seenDeps.add(dep.id);
        depIds.push(dep.id);
      }
    }

    const existing = entries.get(tokenId);
    if (!isOverride && existing) {
      if (existing.ownerId !== reg.ownerId) {
        fail(
          'DI_OWNERSHIP_CONFLICT',
          'CONFLICT',
          `Ownership conflict for "${tokenId}": owned by "${existing.ownerId}", rejected "${reg.ownerId}".`,
          { tokenId, ownerId: reg.ownerId },
        );
      }
      fail('DI_DUPLICATE_TOKEN', 'CONFLICT', `Duplicate DI token rejected: "${tokenId}".`, {
        tokenId,
        ownerId: reg.ownerId,
      });
    }
    if (isOverride) {
      if (mode !== 'test') {
        fail('DI_INVALID_OVERRIDE', 'CONFLICT', `Overrides forbidden in production ("${tokenId}").`, {
          tokenId,
          ownerId: reg.ownerId,
        });
      }
      if (!existing) {
        fail('DI_INVALID_OVERRIDE', 'NOT_FOUND', `Cannot override unregistered token "${tokenId}".`, {
          tokenId,
          ownerId: reg.ownerId,
        });
      }
      if (existing.ownerId !== reg.ownerId) {
        fail(
          'DI_OWNERSHIP_CONFLICT',
          'CONFLICT',
          `Override ownership mismatch for "${tokenId}": expected "${existing.ownerId}".`,
          { tokenId, ownerId: reg.ownerId },
        );
      }
    }

    return { depIds, disposalOwnership };
  };

  const validateGraph = (): readonly string[] => {
    ensureNotDisposed();
    const activeIds = [...entries.values()]
      .filter((e) => e.allowedRoles.includes(role))
      .map((e) => e.id)
      .sort();

    for (const id of activeIds) {
      const entry = entries.get(id)!;
      for (const depId of entry.depIds) {
        assertDependencyEdge(entry, depId);
      }
    }

    const visiting = new Set<string>();
    const visited = new Set<string>();
    const order: string[] = [];

    const visit = (id: string, trail: string[]): void => {
      if (visited.has(id)) return;
      if (visiting.has(id)) {
        const cyclePath = [...trail.slice(trail.indexOf(id)), id].join(' -> ');
        fail('DI_CIRCULAR_DEPENDENCY', 'VALIDATION', `Circular DI dependency: ${cyclePath}.`, {
          tokenId: id,
        });
      }
      visiting.add(id);
      trail.push(id);
      for (const depId of [...entries.get(id)!.depIds].sort()) visit(depId, trail);
      trail.pop();
      visiting.delete(id);
      visited.add(id);
      order.push(id);
    };

    for (const id of activeIds) visit(id, []);
    return order;
  };

  const trackInstance = (target: TrackedInstance[], entry: InternalEntry, inst: unknown): void => {
    if (entry.disposalOwnership !== 'container' || !entry.dispose) return;
    instanceSeq += 1;
    target.push({ instanceId: instanceSeq, tokenId: entry.id, instance: inst, dispose: entry.dispose });
  };

  const disposeTrackedList = async (list: readonly TrackedInstance[]): Promise<DiDisposalReport> => {
    const attemptedOrder: string[] = [];
    const failures: DiDisposalFailure[] = [];
    for (let i = list.length - 1; i >= 0; i -= 1) {
      const record = list[i];
      if (disposedInstanceIds.has(record.instanceId)) continue;
      disposedInstanceIds.add(record.instanceId);
      attemptedOrder.push(record.tokenId);
      try {
        await record.dispose(record.instance);
      } catch (err) {
        failures.push({
          tokenId: record.tokenId,
          errorName: err instanceof Error ? err.name : 'UnknownError',
          message: redactMessage(err),
        });
      }
    }
    return { attemptedOrder, failures };
  };

  const storeAndTrack = (
    entry: InternalEntry,
    value: unknown,
    scopeState: ScopeState | null,
  ): void => {
    if (entry.lifetime === 'singleton') {
      singletons.set(entry.id, value);
      trackInstance(containerTracked, entry, value);
    } else if (entry.lifetime === 'scoped' && scopeState) {
      scopeState.scopedInstances.set(entry.id, value);
      trackInstance(scopeState.tracked, entry, value);
    } else {
      trackInstance(scopeState ? scopeState.tracked : containerTracked, entry, value);
    }
  };

  const resolveInternal = <T>(
    token: DiToken<T>,
    scopeState: ScopeState | null,
    stack: string[],
  ): T => {
    ensureNotDisposed();
    if (scopeState?.disposed) {
      fail('DI_DISPOSED', 'CONFLICT', `DI scope "${scopeState.scopeId}" is disposed.`);
    }
    if (!isDiToken(token)) fail('DI_INVALID_TOKEN', 'VALIDATION', 'Invalid DI token.');

    const entry = entries.get(token.id);
    if (!entry) {
      fail('DI_MISSING_REGISTRATION', 'NOT_FOUND', `Token "${token.id}" is not registered.`, {
        tokenId: token.id,
      });
    }
    if (!entry.allowedRoles.includes(role)) {
      fail('DI_ROLE_MISMATCH', 'AUTHORIZATION', `Token "${token.id}" forbidden for "${role}".`, {
        tokenId: token.id,
        ownerId: entry.ownerId,
      });
    }
    if (entry.lifetime === 'scoped' && !scopeState) {
      fail(
        'DI_SCOPE_REQUIRED',
        'VALIDATION',
        `Scoped token "${token.id}" requires an explicit scope via createScope().`,
        { tokenId: token.id, ownerId: entry.ownerId },
      );
    }
    if (stack.includes(entry.id)) {
      const cyclePath = [...stack.slice(stack.indexOf(entry.id)), entry.id].join(' -> ');
      fail('DI_CIRCULAR_DEPENDENCY', 'VALIDATION', `Circular DI dependency: ${cyclePath}.`, {
        tokenId: entry.id,
        ownerId: entry.ownerId,
      });
    }

    if (entry.lifetime === 'singleton' && singletons.has(entry.id)) {
      return singletons.get(entry.id) as T;
    }
    if (entry.lifetime === 'scoped' && scopeState?.scopedInstances.has(entry.id)) {
      return scopeState.scopedInstances.get(entry.id) as T;
    }
    if (entry.isValue) {
      storeAndTrack(entry, entry.valueInstance, scopeState);
      return entry.valueInstance as T;
    }

    const nextStack = [...stack, entry.id];
    const declaredMap = new Map<string, unknown>();
    for (const depToken of entry.dependencies) {
      const depEntry = assertDependencyEdge(entry, depToken.id);
      const depScope = depEntry.lifetime === 'singleton' ? null : scopeState;
      declaredMap.set(depToken.id, resolveInternal(depToken, depScope, nextStack));
    }

    const reader = buildDependencyReader(entry.id, declaredMap);
    let created: unknown;
    try {
      created = entry.instantiate(reader);
    } catch (err) {
      if (err instanceof DiError || err instanceof RuntimeBootstrapError) throw err;
      fail(
        'DI_RESOLUTION_FAILED',
        'INTERNAL',
        `Failed to instantiate "${entry.id}": ${redactMessage(err)}`,
        { tokenId: entry.id, ownerId: entry.ownerId, cause: err },
      );
    }
    storeAndTrack(entry, created, scopeState);
    return created as T;
  };

  const registerValueImpl = <T>(reg: ValueRegistration<T>, isOverride: boolean): DiContainer => {
    const deps = reg.dependencies ?? [];
    const { depIds, disposalOwnership } = validateBase(reg, deps, isOverride);
    if (reg.lifetime !== 'singleton' && reg.lifetime !== 'scoped') {
      fail(
        'DI_INVALID_LIFETIME',
        'VALIDATION',
        `Value "${reg.token.id}" only supports "singleton" or "scoped" lifetime.`,
        { tokenId: reg.token.id, ownerId: reg.ownerId },
      );
    }
    entries.set(reg.token.id, {
      id: reg.token.id,
      contract: reg.token.contract,
      ownerId: reg.ownerId,
      allowedRoles: [...reg.allowedRoles],
      lifetime: reg.lifetime,
      dependencies: [...deps],
      depIds,
      disposalOwnership,
      isOverride,
      isValue: true,
      valueInstance: reg.useValue,
      instantiate: () => reg.useValue,
      ...(reg.dispose ? { dispose: (inst: unknown) => reg.dispose!(inst as T) } : {}),
    });
    return api;
  };

  const registerFactoryImpl = <T>(reg: FactoryRegistration<T>, isOverride: boolean): DiContainer => {
    if (typeof reg.useFactory !== 'function') {
      fail('DI_INVALID_REGISTRATION', 'VALIDATION', 'Factory registration requires useFactory.');
    }
    const { depIds, disposalOwnership } = validateBase(reg, reg.dependencies, isOverride);
    entries.set(reg.token.id, {
      id: reg.token.id,
      contract: reg.token.contract,
      ownerId: reg.ownerId,
      allowedRoles: [...reg.allowedRoles],
      lifetime: reg.lifetime,
      dependencies: [...reg.dependencies],
      depIds,
      disposalOwnership,
      isOverride,
      isValue: false,
      instantiate: (reader) => reg.useFactory(reader),
      ...(reg.dispose ? { dispose: (inst: unknown) => reg.dispose!(inst as T) } : {}),
    });
    return api;
  };

  const api: DiContainer = {
    role,
    mode,
    isLocked: () => locked,
    isDisposed: () => disposed,
    registerValue: <T>(reg: ValueRegistration<T>) => registerValueImpl(reg, false),
    registerFactory: <T>(reg: FactoryRegistration<T>) => registerFactoryImpl(reg, false),
    registerClass<T, Args extends readonly unknown[]>(reg: ClassRegistration<T, Args>): DiContainer {
      if (typeof reg.useClass !== 'function' || typeof reg.createArgs !== 'function') {
        fail('DI_INVALID_REGISTRATION', 'VALIDATION', 'Class registration requires useClass & createArgs.');
      }
      const { depIds, disposalOwnership } = validateBase(reg, reg.dependencies, false);
      const Ctor = reg.useClass;
      const buildArgs = reg.createArgs;
      entries.set(reg.token.id, {
        id: reg.token.id,
        contract: reg.token.contract,
        ownerId: reg.ownerId,
        allowedRoles: [...reg.allowedRoles],
        lifetime: reg.lifetime,
        dependencies: [...reg.dependencies],
        depIds,
        disposalOwnership,
        isOverride: false,
        isValue: false,
        instantiate: (reader) => new Ctor(...buildArgs(reader)),
        ...(reg.dispose ? { dispose: (inst: unknown) => reg.dispose!(inst as T) } : {}),
      });
      return api;
    },
    overrideValue: <T>(reg: ValueRegistration<T>) => registerValueImpl(reg, true),
    overrideFactory: <T>(reg: FactoryRegistration<T>) => registerFactoryImpl(reg, true),
    has: (token) => isDiToken(token) && entries.has(token.id),
    list: () =>
      [...entries.values()]
        .map((e) => ({
          id: e.id,
          contract: e.contract,
          ownerId: e.ownerId,
          allowedRoles: [...e.allowedRoles],
          lifetime: e.lifetime,
          dependencies: [...e.depIds],
          disposalOwnership: e.disposalOwnership,
          isOverride: e.isOverride,
        }))
        .sort((a, b) => a.id.localeCompare(b.id)),
    validate: () => validateGraph(),
    lock(): DiContainer {
      validateGraph();
      locked = true;
      return api;
    },
    resolve<T>(token: DiToken<T>): T {
      ensureNotDisposed();
      if (!locked) {
        validateGraph();
        locked = true;
      }
      return resolveInternal(token, null, []);
    },
    createScope(scopeId: string): DiScope {
      ensureNotDisposed();
      if (typeof scopeId !== 'string' || !scopeId.trim()) {
        fail('DI_INVALID_REGISTRATION', 'VALIDATION', 'Scope requires a non-empty scopeId.');
      }
      if (!locked) {
        validateGraph();
        locked = true;
      }
      const state: ScopeState = {
        scopeId: scopeId.trim(),
        scopedInstances: new Map<string, unknown>(),
        tracked: [],
        disposed: false,
      };
      let scopeDisposeInFlight: Promise<DiDisposalReport> | null = null;
      let cachedScopeReport: DiDisposalReport | null = null;
      const disposeInternal = async (): Promise<DiDisposalReport> => {
        if (cachedScopeReport) return cachedScopeReport;
        if (scopeDisposeInFlight) return scopeDisposeInFlight;
        scopeDisposeInFlight = (async () => {
          state.disposed = true;
          const report = await disposeTrackedList(state.tracked);
          state.scopedInstances.clear();
          cachedScopeReport = report;
          return report;
        })();
        return scopeDisposeInFlight;
      };
      activeScopes.push({ scopeId: state.scopeId, isDisposed: () => state.disposed, disposeInternal });
      return Object.freeze({
        scopeId: state.scopeId,
        role,
        isDisposed: () => state.disposed || disposed,
        resolve: <T>(token: DiToken<T>): T => resolveInternal(token, state, []),
        dispose: disposeInternal,
      });
    },
    async dispose(): Promise<DiDisposalReport> {
      if (cachedDisposeReport) return cachedDisposeReport;
      if (disposeInFlight) return disposeInFlight;
      disposeInFlight = (async () => {
        const attemptedOrder: string[] = [];
        const failures: DiDisposalFailure[] = [];
        for (let i = activeScopes.length - 1; i >= 0; i -= 1) {
          if (activeScopes[i].isDisposed()) continue;
          const scopeReport = await activeScopes[i].disposeInternal();
          attemptedOrder.push(...scopeReport.attemptedOrder);
          failures.push(...scopeReport.failures);
        }
        const rootReport = await disposeTrackedList(containerTracked);
        attemptedOrder.push(...rootReport.attemptedOrder);
        failures.push(...rootReport.failures);
        singletons.clear();
        disposed = true;
        cachedDisposeReport = { attemptedOrder, failures };
        return cachedDisposeReport;
      })();
      return disposeInFlight;
    },
  };

  return api;
}

/** Creates a strict production DI container (overrides permanently forbidden). */
export function createDiContainer(options: DiContainerOptions): DiContainer {
  return createContainerInternal({ ...options, mode: 'production' });
}

/** Creates an isolated test DI container allowing explicit token overrides. */
export function createTestDiContainer(options: DiContainerOptions): DiContainer {
  return createContainerInternal({ ...options, mode: 'test' });
}
