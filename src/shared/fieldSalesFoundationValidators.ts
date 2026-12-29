/**
 * P10.01 — Pure, Deterministic, Fail-Closed Domain Foundation Validators.
 *
 * DB-agnostic, isomorphic, non-mutating validators enforcing P10 shared
 * invariants over `src/shared/fieldSalesFoundationContracts.ts`:
 * - Hostile-input scanning (prototype pollution, accessor traps without
 *   invoking getters, symbols, functions, circular refs, depth/node caps).
 * - Explicit tenant identity & strict cross-tenant rejection.
 * - Distinct entity-kind prefix enforcement preventing ID confusion across entities.
 * - Pure integer UTC ISO-8601 parsing & bi-temporal validity checks.
 * - Historical immutability guard forbidding silent revision rewrites.
 * - Optimistic concurrency version & token consistency checks (+ non-AI guard).
 * - Upstream external-domain reference validation preserving source & identity.
 * - Correlation, causation, and idempotency identifier validation.
 * - Closed-set lifecycle state & terminal-lock transition validation.
 * - Deterministic pagination & allow-listed filter validation.
 * - Zero `Date.now`, `new Date`, `Math.random`, `parseFloat`, DOM, or Node I/O.
 *
 * Deep-import only; `src/shared/index.ts` is intentionally NOT modified.
 */

import { AiAuthorityLevel } from './constants.ts';
import {
  P10_DEFAULT_LIFECYCLE_TRANSITIONS,
  P10_ENTITY_ID_PREFIXES,
  P10_ENTITY_KINDS,
  P10_FOUNDATION_CONTRACT_VERSION,
  P10_FOUNDATION_LIFECYCLE_STATUSES,
  P10_MAX_FILTER_CRITERIA,
  P10_MAX_FILTER_IN_VALUES,
  P10_MAX_PAGE_LIMIT,
  P10_SOURCE_DOMAINS,
  P10_TERMINAL_LIFECYCLE_STATUSES,
  P10ErrorCode,
  type P10BiTemporalMetadata,
  type P10ConcurrencyMetadata,
  type P10DomainError,
  type P10DomainResult,
  type P10EntityKind,
  type P10ExternalEntityRef,
  type P10FilterCriterion,
  type P10FoundationLifecycleStatus,
  type P10FoundationNonClaims,
  type P10PaginationRequest,
  type P10TenantScopedRef,
  type P10TraceContext,
  type P10ValidTimeRange,
} from './fieldSalesFoundationContracts.ts';
import { FORBIDDEN_PROTOTYPE_KEYS } from './inventoryEvidenceContracts.ts';
import { ActorKind, type TenantContext } from './security.ts';
import { isValidIsoUtcTimestamp } from './vanSalesValidators.ts';

const MAX_SCAN_DEPTH = 10;
const MAX_SCAN_NODES = 2_000;
const CONTROL_CHAR_REGEX = /[\u0000-\u001f\u007f]/;
const SAFE_TENANT_OR_ACTOR_REGEX = /^[A-Za-z0-9._:-]{3,128}$/;
const SAFE_ID_BODY_REGEX = /^[A-Za-z0-9._-]{3,120}$/;
const SAFE_EXTERNAL_TYPE_REGEX = /^[A-Za-z][A-Za-z0-9_.-]{1,63}$/;
const SAFE_EXTERNAL_ID_REGEX = /^[A-Za-z0-9._:/-]{3,128}$/;
const SAFE_VERSION_TOKEN_REGEX = /^v([1-9]\d{0,9})(?::[a-f0-9]{8,64})?$/;
const SAFE_TRACE_ID_REGEX = /^[A-Za-z0-9._:-]{8,128}$/;
const SAFE_CURSOR_REGEX = /^[A-Za-z0-9._=-]{4,256}$/;
const SAFE_CONTRACT_VERSION_REGEX = /^[a-z0-9][a-z0-9._-]{1,31}$/;

const ENTITY_KIND_SET: ReadonlySet<string> = new Set(P10_ENTITY_KINDS);
const SOURCE_DOMAIN_SET: ReadonlySet<string> = new Set(P10_SOURCE_DOMAINS);
const LIFECYCLE_STATUS_SET: ReadonlySet<string> = new Set(P10_FOUNDATION_LIFECYCLE_STATUSES);
const FILTER_OPERATORS: ReadonlySet<string> = new Set(['eq', 'in', 'gte', 'lte']);
const REFERENCE_MODES: ReadonlySet<string> = new Set([
  'read_only_reference',
  'delegated_authority_ref',
]);

function pushError(
  errors: P10DomainError[],
  code: P10ErrorCode,
  path: string,
  message: string,
): void {
  errors.push({ code, path, message });
}

function finalize<T>(value: T, errors: P10DomainError[]): P10DomainResult<T> {
  if (errors.length > 0) {
    return Object.freeze({ ok: false as const, errors: Object.freeze([...errors]) });
  }
  const empty: readonly [] = Object.freeze([]);
  return Object.freeze({ ok: true as const, value, errors: empty });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Pure UTC ISO-8601 (`YYYY-MM-DDTHH:mm:ss(.sss)?Z`) to epoch milliseconds
 * without `Date.now()` or `new Date()`.
 */
function parseIsoUtcEpochMs(iso: unknown): number | null {
  if (typeof iso !== 'string' || !isValidIsoUtcTimestamp(iso)) return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?Z$/.exec(iso);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  const ms = Number((match[7] ?? '0').padEnd(3, '0'));
  const yAdj = month <= 2 ? year - 1 : year;
  const era = Math.floor(yAdj / 400);
  const yoe = yAdj - era * 400;
  const mAdj = month > 2 ? month - 3 : month + 9;
  const doy = Math.floor((153 * mAdj + 2) / 5) + day - 1;
  const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
  const days = era * 146097 + doe - 719468;
  return (days * 86_400 + hour * 3_600 + minute * 60 + second) * 1_000 + ms;
}

/**
 * Recursion-stack hostile-input scanner rejecting prototype pollution, accessor
 * traps (without invoking getters), symbols, functions, circular refs, and
 * depth/node overflows. Shared immutable DAG references are allowed.
 */
function scanHostileInput(root: unknown, rootPath: string, errors: P10DomainError[]): boolean {
  let nodeCount = 0;
  const inStack = new WeakSet<object>();
  let ok = true;

  function visit(node: unknown, path: string, depth: number): void {
    if (!ok) return;
    if (depth > MAX_SCAN_DEPTH) {
      pushError(errors, P10ErrorCode.HostileInput, path, 'Maximum input nesting depth exceeded.');
      ok = false;
      return;
    }
    if (typeof node === 'symbol' || typeof node === 'function') {
      pushError(errors, P10ErrorCode.HostileInput, path, `Forbidden value type '${typeof node}'.`);
      ok = false;
      return;
    }
    if (node === null || typeof node !== 'object') return;
    if (inStack.has(node)) {
      pushError(errors, P10ErrorCode.HostileInput, path, 'Circular reference detected.');
      ok = false;
      return;
    }
    nodeCount += 1;
    if (nodeCount > MAX_SCAN_NODES) {
      pushError(errors, P10ErrorCode.HostileInput, path, 'Maximum input node count exceeded.');
      ok = false;
      return;
    }
    inStack.add(node);

    if (Object.getOwnPropertySymbols(node).length > 0) {
      pushError(errors, P10ErrorCode.HostileInput, path, 'Symbol property keys are forbidden.');
      ok = false;
      return;
    }

    for (const key of Object.getOwnPropertyNames(node)) {
      if (FORBIDDEN_PROTOTYPE_KEYS.has(key)) {
        pushError(
          errors,
          P10ErrorCode.HostileInput,
          `${path}.${key}`,
          `Forbidden prototype pollution key '${key}'.`,
        );
        ok = false;
        return;
      }
      const desc = Object.getOwnPropertyDescriptor(node, key);
      if (!desc) continue;
      if (typeof desc.get === 'function' || typeof desc.set === 'function') {
        pushError(
          errors,
          P10ErrorCode.HostileInput,
          `${path}.${key}`,
          `Accessor property '${key}' is forbidden.`,
        );
        ok = false;
        return;
      }
      if (Array.isArray(node) && key === 'length') continue;
      visit(desc.value, `${path}.${key}`, depth + 1);
      if (!ok) return;
    }
    inStack.delete(node);
  }

  visit(root, rootPath, 0);
  return ok;
}

function checkTenantId(value: unknown, path: string, errors: P10DomainError[]): boolean {
  if (
    typeof value !== 'string' ||
    CONTROL_CHAR_REGEX.test(value) ||
    !SAFE_TENANT_OR_ACTOR_REGEX.test(value)
  ) {
    pushError(
      errors,
      P10ErrorCode.MissingTenantContext,
      path,
      'Explicit valid tenantId (3-128 safe characters) is required.',
    );
    return false;
  }
  return true;
}

// ---------------------------------------------------------------------------
// 1. Entity Identifier Validator (prefix + safe-format enforcement)
// ---------------------------------------------------------------------------

export function validateP10Identifier(
  value: unknown,
  expectedKind: unknown,
  path: string = 'id',
): P10DomainResult<string> {
  const errors: P10DomainError[] = [];
  if (typeof expectedKind !== 'string' || !ENTITY_KIND_SET.has(expectedKind)) {
    pushError(
      errors,
      P10ErrorCode.InvalidEntityKind,
      `${path}.entityKind`,
      `Unsupported P10 entity kind '${String(expectedKind)}'.`,
    );
    return finalize('', errors);
  }
  const kind = expectedKind as P10EntityKind;
  if (typeof value !== 'string' || value.length === 0 || CONTROL_CHAR_REGEX.test(value)) {
    pushError(
      errors,
      P10ErrorCode.InvalidIdentifier,
      path,
      `Identifier for '${kind}' must be a non-empty string without control characters.`,
    );
    return finalize('', errors);
  }
  if (value.trim() !== value) {
    pushError(
      errors,
      P10ErrorCode.InvalidIdentifier,
      path,
      'Identifier must not contain leading or trailing whitespace.',
    );
    return finalize('', errors);
  }
  const prefix = P10_ENTITY_ID_PREFIXES[kind];
  if (!value.startsWith(prefix)) {
    pushError(
      errors,
      P10ErrorCode.EntityKindPrefixMismatch,
      path,
      `Identifier '${value}' does not match required prefix '${prefix}' for '${kind}'.`,
    );
    return finalize('', errors);
  }
  const body = value.slice(prefix.length);
  if (!SAFE_ID_BODY_REGEX.test(body)) {
    pushError(
      errors,
      P10ErrorCode.InvalidIdentifier,
      path,
      `Identifier body for '${kind}' must be 3-120 safe characters ([A-Za-z0-9._-]).`,
    );
    return finalize('', errors);
  }
  return finalize(value, errors);
}

// ---------------------------------------------------------------------------
// 2. Tenant Context & Tenant-Scoped Reference Validators
// ---------------------------------------------------------------------------

export function validateP10TenantContext(
  ctx: unknown,
  options: { readonly requireVerifiedSource?: boolean } = {},
): P10DomainResult<TenantContext> {
  const errors: P10DomainError[] = [];
  if (!scanHostileInput(ctx, 'tenantContext', errors)) {
    return finalize(null as unknown as TenantContext, errors);
  }
  if (!isRecord(ctx)) {
    pushError(errors, P10ErrorCode.MissingTenantContext, 'tenantContext', 'TenantContext object is required.');
    return finalize(null as unknown as TenantContext, errors);
  }
  checkTenantId(ctx.tenantId, 'tenantContext.tenantId', errors);
  if (ctx.isolationMode !== 'strict_row_scoped') {
    pushError(
      errors,
      P10ErrorCode.UnsupportedValue,
      'tenantContext.isolationMode',
      "isolationMode must be strictly 'strict_row_scoped'.",
    );
  }
  if (ctx.source !== 'auth_token' && ctx.source !== 'header_unverified') {
    pushError(
      errors,
      P10ErrorCode.UnsupportedValue,
      'tenantContext.source',
      "tenantContext.source must be 'auth_token' or 'header_unverified'.",
    );
  } else if (options.requireVerifiedSource !== false && ctx.source !== 'auth_token') {
    pushError(
      errors,
      P10ErrorCode.UnverifiedTenantSource,
      'tenantContext.source',
      "Tenant context must come from verified 'auth_token', never 'header_unverified'.",
    );
  }
  return finalize(ctx as unknown as TenantContext, errors);
}

export function validateP10TenantScopedRef<TId extends string = string>(
  ref: unknown,
  expectedTenantId: string,
  expectedKind: P10EntityKind,
  options: { readonly requireVerifiedSource?: boolean } = {},
): P10DomainResult<P10TenantScopedRef<TId>> {
  const errors: P10DomainError[] = [];
  if (!scanHostileInput(ref, 'ref', errors)) {
    return finalize(null as unknown as P10TenantScopedRef<TId>, errors);
  }
  const hasExpectedTenant = checkTenantId(expectedTenantId, 'expectedTenantId', errors);
  if (!isRecord(ref)) {
    pushError(errors, P10ErrorCode.MalformedInput, 'ref', 'Tenant-scoped reference must be an object.');
    return finalize(null as unknown as P10TenantScopedRef<TId>, errors);
  }
  const hasRefTenant = checkTenantId(ref.tenantId, 'ref.tenantId', errors);
  if (hasExpectedTenant && hasRefTenant && ref.tenantId !== expectedTenantId) {
    pushError(
      errors,
      P10ErrorCode.CrossTenantReference,
      'ref.tenantId',
      `Cross-tenant reference rejected ('${String(ref.tenantId)}' !== '${expectedTenantId}').`,
    );
  }
  if (ref.tenantSource !== 'auth_token' && ref.tenantSource !== 'header_unverified') {
    pushError(
      errors,
      P10ErrorCode.UnsupportedValue,
      'ref.tenantSource',
      "tenantSource must be 'auth_token' or 'header_unverified'.",
    );
  } else if (options.requireVerifiedSource !== false && ref.tenantSource !== 'auth_token') {
    pushError(
      errors,
      P10ErrorCode.UnverifiedTenantSource,
      'ref.tenantSource',
      "Reference tenantSource must be verified 'auth_token'.",
    );
  }
  if (ref.entityKind !== expectedKind) {
    pushError(
      errors,
      P10ErrorCode.InvalidEntityKind,
      'ref.entityKind',
      `Expected entityKind '${expectedKind}', received '${String(ref.entityKind)}'.`,
    );
  }
  const idRes = validateP10Identifier(ref.id, expectedKind, 'ref.id');
  if (!idRes.ok) {
    errors.push(...idRes.errors);
  }
  return finalize(ref as unknown as P10TenantScopedRef<TId>, errors);
}

// ---------------------------------------------------------------------------
// 3. Temporal & Bi-Temporal Validators
// ---------------------------------------------------------------------------

export function validateP10ValidTimeRange(range: unknown): P10DomainResult<P10ValidTimeRange> {
  const errors: P10DomainError[] = [];
  if (!scanHostileInput(range, 'validTime', errors)) {
    return finalize(null as unknown as P10ValidTimeRange, errors);
  }
  if (!isRecord(range)) {
    pushError(errors, P10ErrorCode.MalformedInput, 'validTime', 'ValidTimeRange must be an object.');
    return finalize(null as unknown as P10ValidTimeRange, errors);
  }
  const fromMs = parseIsoUtcEpochMs(range.validFromUtc);
  if (fromMs === null) {
    pushError(
      errors,
      P10ErrorCode.InvalidTimestamp,
      'validTime.validFromUtc',
      'validFromUtc must be a valid ISO-8601 UTC timestamp.',
    );
  }
  if (range.validToUtc !== null) {
    const toMs = parseIsoUtcEpochMs(range.validToUtc);
    if (toMs === null) {
      pushError(
        errors,
        P10ErrorCode.InvalidTimestamp,
        'validTime.validToUtc',
        'validToUtc must be null or a valid ISO-8601 UTC timestamp.',
      );
    } else if (fromMs !== null && toMs <= fromMs) {
      pushError(
        errors,
        P10ErrorCode.InvalidTemporalRange,
        'validTime',
        'validToUtc must be strictly greater than validFromUtc (half-open interval).',
      );
    }
  }
  return finalize(range as unknown as P10ValidTimeRange, errors);
}

export function validateP10BiTemporalMetadata(
  meta: unknown,
  expectedTenantId: string,
): P10DomainResult<P10BiTemporalMetadata> {
  const errors: P10DomainError[] = [];
  if (!scanHostileInput(meta, 'biTemporal', errors)) {
    return finalize(null as unknown as P10BiTemporalMetadata, errors);
  }
  const hasExpectedTenant = checkTenantId(expectedTenantId, 'expectedTenantId', errors);
  if (!isRecord(meta)) {
    pushError(errors, P10ErrorCode.MalformedInput, 'biTemporal', 'BiTemporal metadata must be an object.');
    return finalize(null as unknown as P10BiTemporalMetadata, errors);
  }
  const recIdRes = validateP10Identifier(meta.recordId, 'p10_record', 'biTemporal.recordId');
  if (!recIdRes.ok) errors.push(...recIdRes.errors);

  const hasTenant = checkTenantId(meta.tenantId, 'biTemporal.tenantId', errors);
  if (hasExpectedTenant && hasTenant && meta.tenantId !== expectedTenantId) {
    pushError(
      errors,
      P10ErrorCode.CrossTenantReference,
      'biTemporal.tenantId',
      'Bi-temporal record tenantId does not match expected tenantId.',
    );
  }

  const validTimeRes = validateP10ValidTimeRange(meta.validTime);
  if (!validTimeRes.ok) errors.push(...validTimeRes.errors);

  if (!isRecord(meta.transactionTime)) {
    pushError(
      errors,
      P10ErrorCode.MalformedInput,
      'biTemporal.transactionTime',
      'transactionTime metadata object is required.',
    );
  } else {
    const recMs = parseIsoUtcEpochMs(meta.transactionTime.recordedAtUtc);
    if (recMs === null) {
      pushError(
        errors,
        P10ErrorCode.InvalidTimestamp,
        'biTemporal.transactionTime.recordedAtUtc',
        'recordedAtUtc must be a valid ISO-8601 UTC timestamp.',
      );
    }
    const supVal = meta.transactionTime.supersededAtUtc;
    if (supVal !== null) {
      const supMs = parseIsoUtcEpochMs(supVal);
      if (supMs === null) {
        pushError(
          errors,
          P10ErrorCode.InvalidTimestamp,
          'biTemporal.transactionTime.supersededAtUtc',
          'supersededAtUtc must be null or a valid ISO-8601 UTC timestamp.',
        );
      } else if (recMs !== null && supMs < recMs) {
        pushError(
          errors,
          P10ErrorCode.InvalidTemporalRange,
          'biTemporal.transactionTime',
          'supersededAtUtc must not precede recordedAtUtc.',
        );
      }
    }
    if (typeof meta.transactionTime.isCurrentRevision !== 'boolean') {
      pushError(
        errors,
        P10ErrorCode.MalformedInput,
        'biTemporal.transactionTime.isCurrentRevision',
        'isCurrentRevision must be an explicit boolean.',
      );
    } else if (meta.transactionTime.isCurrentRevision && supVal !== null) {
      pushError(
        errors,
        P10ErrorCode.HistoricalRewriteForbidden,
        'biTemporal.transactionTime.isCurrentRevision',
        'Superseded revision cannot be marked isCurrentRevision === true.',
      );
    } else if (!meta.transactionTime.isCurrentRevision && supVal === null) {
      pushError(
        errors,
        P10ErrorCode.HistoricalRewriteForbidden,
        'biTemporal.transactionTime.isCurrentRevision',
        'Non-current revision must record supersededAtUtc.',
      );
    }
  }

  if (
    typeof meta.revisionNumber !== 'number' ||
    !Number.isSafeInteger(meta.revisionNumber) ||
    meta.revisionNumber < 1
  ) {
    pushError(
      errors,
      P10ErrorCode.InvalidAggregateVersion,
      'biTemporal.revisionNumber',
      'revisionNumber must be a positive safe integer (>= 1).',
    );
  } else {
    if (meta.revisionNumber === 1 && meta.supersedesRecordId !== null) {
      pushError(
        errors,
        P10ErrorCode.HistoricalRewriteForbidden,
        'biTemporal.supersedesRecordId',
        'Initial revision (revisionNumber === 1) must have supersedesRecordId === null.',
      );
    }
    if (meta.revisionNumber > 1) {
      const supIdRes = validateP10Identifier(
        meta.supersedesRecordId,
        'p10_record',
        'biTemporal.supersedesRecordId',
      );
      if (!supIdRes.ok) {
        errors.push(...supIdRes.errors);
      } else if (meta.supersedesRecordId === meta.recordId) {
        pushError(
          errors,
          P10ErrorCode.HistoricalRewriteForbidden,
          'biTemporal.supersedesRecordId',
          'Revision cannot supersede itself.',
        );
      }
    }
  }

  return finalize(meta as unknown as P10BiTemporalMetadata, errors);
}

/**
 * Ensures appending a new revision never silently rewrites an existing
 * historical record in place.
 */
export function validateP10HistoricalRevisionAppend(
  prior: P10BiTemporalMetadata,
  next: P10BiTemporalMetadata,
): P10DomainResult<P10BiTemporalMetadata> {
  const errors: P10DomainError[] = [];
  if (!scanHostileInput(prior, 'prior', errors) || !scanHostileInput(next, 'next', errors)) {
    return finalize(next, errors);
  }
  const priorRes = validateP10BiTemporalMetadata(prior, prior.tenantId);
  if (!priorRes.ok) errors.push(...priorRes.errors);
  const nextRes = validateP10BiTemporalMetadata(next, prior.tenantId);
  if (!nextRes.ok) errors.push(...nextRes.errors);

  if (next.recordId === prior.recordId) {
    pushError(
      errors,
      P10ErrorCode.HistoricalRewriteForbidden,
      'next.recordId',
      'New revision must use a new recordId instead of overwriting the historical record.',
    );
  }
  if (next.revisionNumber !== prior.revisionNumber + 1) {
    pushError(
      errors,
      P10ErrorCode.VersionRegression,
      'next.revisionNumber',
      `Expected next revisionNumber ${prior.revisionNumber + 1}, received ${next.revisionNumber}.`,
    );
  }
  if (next.supersedesRecordId !== prior.recordId) {
    pushError(
      errors,
      P10ErrorCode.HistoricalRewriteForbidden,
      'next.supersedesRecordId',
      `Next revision must explicitly supersede '${prior.recordId}'.`,
    );
  }
  const priorRecMs = parseIsoUtcEpochMs(prior.transactionTime.recordedAtUtc);
  const nextRecMs = parseIsoUtcEpochMs(next.transactionTime.recordedAtUtc);
  if (priorRecMs !== null && nextRecMs !== null && nextRecMs < priorRecMs) {
    pushError(
      errors,
      P10ErrorCode.InvalidTemporalRange,
      'next.transactionTime.recordedAtUtc',
      'New revision recordedAtUtc must not precede prior revision recordedAtUtc.',
    );
  }
  return finalize(next, errors);
}

// ---------------------------------------------------------------------------
// 4. Concurrency / Version Metadata Validator
// ---------------------------------------------------------------------------

export function validateP10ConcurrencyMetadata(
  meta: unknown,
  prior?: P10ConcurrencyMetadata,
): P10DomainResult<P10ConcurrencyMetadata> {
  const errors: P10DomainError[] = [];
  if (!scanHostileInput(meta, 'concurrency', errors)) {
    return finalize(null as unknown as P10ConcurrencyMetadata, errors);
  }
  if (!isRecord(meta)) {
    pushError(errors, P10ErrorCode.MalformedInput, 'concurrency', 'Concurrency metadata must be an object.');
    return finalize(null as unknown as P10ConcurrencyMetadata, errors);
  }
  if (meta.schemaVersion !== P10_FOUNDATION_CONTRACT_VERSION) {
    pushError(
      errors,
      P10ErrorCode.UnsupportedValue,
      'concurrency.schemaVersion',
      `schemaVersion must equal '${P10_FOUNDATION_CONTRACT_VERSION}'.`,
    );
  }
  const validAggVer =
    typeof meta.aggregateVersion === 'number' &&
    Number.isSafeInteger(meta.aggregateVersion) &&
    meta.aggregateVersion >= 1;
  if (!validAggVer) {
    pushError(
      errors,
      P10ErrorCode.InvalidAggregateVersion,
      'concurrency.aggregateVersion',
      'aggregateVersion must be a positive safe integer (>= 1).',
    );
  }

  let tokenVersion: number | null = null;
  if (typeof meta.versionToken !== 'string') {
    pushError(
      errors,
      P10ErrorCode.InvalidVersionToken,
      'concurrency.versionToken',
      'versionToken must be a string matching v<n> or v<n>:<hex>.',
    );
  } else {
    const match = SAFE_VERSION_TOKEN_REGEX.exec(meta.versionToken);
    if (!match) {
      pushError(
        errors,
        P10ErrorCode.InvalidVersionToken,
        'concurrency.versionToken',
        `Malformed versionToken '${meta.versionToken}' (expected v<n> or v<n>:<8-64 hex>).`,
      );
    } else {
      tokenVersion = Number(match[1]);
    }
  }

  if (validAggVer && tokenVersion !== null && tokenVersion !== meta.aggregateVersion) {
    pushError(
      errors,
      P10ErrorCode.InvalidVersionToken,
      'concurrency.versionToken',
      `versionToken version (${tokenVersion}) must match aggregateVersion (${meta.aggregateVersion}).`,
    );
  }

  const updatedMs = parseIsoUtcEpochMs(meta.updatedAtUtc);
  if (updatedMs === null) {
    pushError(
      errors,
      P10ErrorCode.InvalidTimestamp,
      'concurrency.updatedAtUtc',
      'updatedAtUtc must be a valid ISO-8601 UTC timestamp.',
    );
  }

  if (
    typeof meta.updatedByActorId !== 'string' ||
    !SAFE_TENANT_OR_ACTOR_REGEX.test(meta.updatedByActorId)
  ) {
    pushError(
      errors,
      P10ErrorCode.InvalidIdentifier,
      'concurrency.updatedByActorId',
      'updatedByActorId must be a valid actor identifier.',
    );
  }

  if (meta.actorKind === ActorKind.AiAgent) {
    pushError(
      errors,
      P10ErrorCode.AiActorForbidden,
      'concurrency.actorKind',
      'AI agents cannot author mutating P10 concurrency stamps.',
    );
  } else if (
    meta.actorKind !== ActorKind.HumanUser &&
    meta.actorKind !== ActorKind.ServiceAccount
  ) {
    pushError(
      errors,
      P10ErrorCode.UnsupportedValue,
      'concurrency.actorKind',
      `Unsupported actorKind '${String(meta.actorKind)}'.`,
    );
  }

  if (prior !== undefined) {
    if (validAggVer && (meta.aggregateVersion as number) <= prior.aggregateVersion) {
      pushError(
        errors,
        P10ErrorCode.VersionRegression,
        'concurrency.aggregateVersion',
        `aggregateVersion (${meta.aggregateVersion}) must strictly exceed prior (${prior.aggregateVersion}).`,
      );
    }
    const priorMs = parseIsoUtcEpochMs(prior.updatedAtUtc);
    if (priorMs !== null && updatedMs !== null && updatedMs < priorMs) {
      pushError(
        errors,
        P10ErrorCode.InvalidTemporalRange,
        'concurrency.updatedAtUtc',
        'updatedAtUtc must not precede prior concurrency updatedAtUtc.',
      );
    }
  }

  return finalize(meta as unknown as P10ConcurrencyMetadata, errors);
}

// ---------------------------------------------------------------------------
// 5. External Source-Domain Reference Validator
// ---------------------------------------------------------------------------

export function validateP10ExternalEntityRef(
  ref: unknown,
  expectedTenantId: string,
): P10DomainResult<P10ExternalEntityRef> {
  const errors: P10DomainError[] = [];
  if (!scanHostileInput(ref, 'sourceRef', errors)) {
    return finalize(null as unknown as P10ExternalEntityRef, errors);
  }
  const hasExpectedTenant = checkTenantId(expectedTenantId, 'expectedTenantId', errors);
  if (!isRecord(ref)) {
    pushError(
      errors,
      P10ErrorCode.MissingSourceReference,
      'sourceRef',
      'External entity reference object is required.',
    );
    return finalize(null as unknown as P10ExternalEntityRef, errors);
  }
  if (typeof ref.sourceDomain !== 'string' || !SOURCE_DOMAIN_SET.has(ref.sourceDomain)) {
    pushError(
      errors,
      P10ErrorCode.InvalidSourceDomain,
      'sourceRef.sourceDomain',
      `Unsupported external sourceDomain '${String(ref.sourceDomain)}'.`,
    );
  }
  if (
    typeof ref.sourceEntityType !== 'string' ||
    !SAFE_EXTERNAL_TYPE_REGEX.test(ref.sourceEntityType)
  ) {
    pushError(
      errors,
      P10ErrorCode.MissingSourceReference,
      'sourceRef.sourceEntityType',
      'sourceEntityType must be a valid non-empty identifier.',
    );
  }
  if (
    typeof ref.sourceEntityId !== 'string' ||
    CONTROL_CHAR_REGEX.test(ref.sourceEntityId) ||
    !SAFE_EXTERNAL_ID_REGEX.test(ref.sourceEntityId)
  ) {
    pushError(
      errors,
      P10ErrorCode.MissingSourceReference,
      'sourceRef.sourceEntityId',
      'sourceEntityId must be a valid non-empty identifier (3-128 safe chars).',
    );
  }
  const hasTenant = checkTenantId(ref.tenantId, 'sourceRef.tenantId', errors);
  if (hasExpectedTenant && hasTenant && ref.tenantId !== expectedTenantId) {
    pushError(
      errors,
      P10ErrorCode.CrossTenantReference,
      'sourceRef.tenantId',
      `Cross-tenant external reference rejected ('${String(ref.tenantId)}' !== '${expectedTenantId}').`,
    );
  }
  if (
    ref.sourceContractVersion !== null &&
    (typeof ref.sourceContractVersion !== 'string' ||
      !SAFE_CONTRACT_VERSION_REGEX.test(ref.sourceContractVersion))
  ) {
    pushError(
      errors,
      P10ErrorCode.MalformedInput,
      'sourceRef.sourceContractVersion',
      'sourceContractVersion must be null or a valid contract version string.',
    );
  }
  if (typeof ref.referenceMode !== 'string' || !REFERENCE_MODES.has(ref.referenceMode)) {
    pushError(
      errors,
      P10ErrorCode.UnsupportedValue,
      'sourceRef.referenceMode',
      `Unsupported referenceMode '${String(ref.referenceMode)}'.`,
    );
  }
  return finalize(ref as unknown as P10ExternalEntityRef, errors);
}

// ---------------------------------------------------------------------------
// 6. Traceability Context Validator (correlation / causation / idempotency)
// ---------------------------------------------------------------------------

export function validateP10TraceContext(
  trace: unknown,
  options: { readonly requireIdempotencyKey?: boolean } = {},
): P10DomainResult<P10TraceContext> {
  const errors: P10DomainError[] = [];
  if (!scanHostileInput(trace, 'trace', errors)) {
    return finalize(null as unknown as P10TraceContext, errors);
  }
  if (!isRecord(trace)) {
    pushError(errors, P10ErrorCode.MalformedInput, 'trace', 'TraceContext object is required.');
    return finalize(null as unknown as P10TraceContext, errors);
  }
  const validCorr =
    typeof trace.correlationId === 'string' &&
    !CONTROL_CHAR_REGEX.test(trace.correlationId) &&
    SAFE_TRACE_ID_REGEX.test(trace.correlationId);
  if (!validCorr) {
    pushError(
      errors,
      P10ErrorCode.InvalidCorrelationId,
      'trace.correlationId',
      'correlationId must be 8-128 safe characters ([A-Za-z0-9._:-]).',
    );
  }
  if (trace.causationId !== null) {
    const validCause =
      typeof trace.causationId === 'string' &&
      !CONTROL_CHAR_REGEX.test(trace.causationId) &&
      SAFE_TRACE_ID_REGEX.test(trace.causationId);
    if (!validCause) {
      pushError(
        errors,
        P10ErrorCode.InvalidCausationId,
        'trace.causationId',
        'causationId must be null or 8-128 safe characters ([A-Za-z0-9._:-]).',
      );
    } else if (validCorr && trace.causationId === trace.correlationId) {
      pushError(
        errors,
        P10ErrorCode.InvalidCausationId,
        'trace.causationId',
        'causationId must not equal correlationId (self-loop).',
      );
    }
  }
  if (trace.idempotencyKey === null) {
    if (options.requireIdempotencyKey === true) {
      pushError(
        errors,
        P10ErrorCode.InvalidIdempotencyKey,
        'trace.idempotencyKey',
        'idempotencyKey is required for this operation.',
      );
    }
  } else if (
    typeof trace.idempotencyKey !== 'string' ||
    CONTROL_CHAR_REGEX.test(trace.idempotencyKey) ||
    !SAFE_TRACE_ID_REGEX.test(trace.idempotencyKey)
  ) {
    pushError(
      errors,
      P10ErrorCode.InvalidIdempotencyKey,
      'trace.idempotencyKey',
      'idempotencyKey must be null or 8-128 safe characters ([A-Za-z0-9._:-]).',
    );
  }
  return finalize(trace as unknown as P10TraceContext, errors);
}

// ---------------------------------------------------------------------------
// 7. Lifecycle Transition Validator
// ---------------------------------------------------------------------------

export function validateP10LifecycleTransition(
  from: unknown,
  to: unknown,
): P10DomainResult<{ readonly from: P10FoundationLifecycleStatus; readonly to: P10FoundationLifecycleStatus }> {
  const errors: P10DomainError[] = [];
  const validFrom = typeof from === 'string' && LIFECYCLE_STATUS_SET.has(from);
  const validTo = typeof to === 'string' && LIFECYCLE_STATUS_SET.has(to);

  if (!validFrom) {
    pushError(
      errors,
      P10ErrorCode.InvalidLifecycleStatus,
      'lifecycle.from',
      `Unsupported lifecycle status '${String(from)}'.`,
    );
  }
  if (!validTo) {
    pushError(
      errors,
      P10ErrorCode.InvalidLifecycleStatus,
      'lifecycle.to',
      `Unsupported lifecycle status '${String(to)}'.`,
    );
  }
  if (validFrom && validTo) {
    const f = from as P10FoundationLifecycleStatus;
    const t = to as P10FoundationLifecycleStatus;
    if (P10_TERMINAL_LIFECYCLE_STATUSES.has(f)) {
      pushError(
        errors,
        P10ErrorCode.InvalidLifecycleTransition,
        'lifecycle',
        `Terminal status '${f}' cannot transition to '${t}'.`,
      );
    } else if (!P10_DEFAULT_LIFECYCLE_TRANSITIONS[f].includes(t)) {
      pushError(
        errors,
        P10ErrorCode.InvalidLifecycleTransition,
        'lifecycle',
        `Transition '${f}' -> '${t}' is not permitted.`,
      );
    }
  }
  return finalize(
    {
      from: from as P10FoundationLifecycleStatus,
      to: to as P10FoundationLifecycleStatus,
    },
    errors,
  );
}

// ---------------------------------------------------------------------------
// 8. Pagination & Filtering Validators
// ---------------------------------------------------------------------------

export function validateP10PaginationRequest(req: unknown): P10DomainResult<P10PaginationRequest> {
  const errors: P10DomainError[] = [];
  if (!scanHostileInput(req, 'pagination', errors)) {
    return finalize(null as unknown as P10PaginationRequest, errors);
  }
  if (!isRecord(req)) {
    pushError(errors, P10ErrorCode.InvalidPagination, 'pagination', 'Pagination request must be an object.');
    return finalize(null as unknown as P10PaginationRequest, errors);
  }
  if (
    typeof req.limit !== 'number' ||
    !Number.isSafeInteger(req.limit) ||
    req.limit < 1 ||
    req.limit > P10_MAX_PAGE_LIMIT
  ) {
    pushError(
      errors,
      P10ErrorCode.InvalidPagination,
      'pagination.limit',
      `limit must be an integer between 1 and ${P10_MAX_PAGE_LIMIT}.`,
    );
  }
  if (
    req.cursor !== null &&
    (typeof req.cursor !== 'string' || !SAFE_CURSOR_REGEX.test(req.cursor))
  ) {
    pushError(
      errors,
      P10ErrorCode.InvalidPagination,
      'pagination.cursor',
      'cursor must be null or a valid opaque token (4-256 safe chars).',
    );
  }
  if (req.sortDirection !== 'asc' && req.sortDirection !== 'desc') {
    pushError(
      errors,
      P10ErrorCode.InvalidPagination,
      'pagination.sortDirection',
      "sortDirection must be 'asc' or 'desc'.",
    );
  }
  return finalize(req as unknown as P10PaginationRequest, errors);
}

export function validateP10FilterCriteria(
  criteria: unknown,
  allowedFields: ReadonlySet<string>,
): P10DomainResult<readonly P10FilterCriterion[]> {
  const errors: P10DomainError[] = [];
  if (!scanHostileInput(criteria, 'filters', errors)) {
    return finalize([], errors);
  }
  if (!Array.isArray(criteria)) {
    pushError(errors, P10ErrorCode.InvalidFilterSpec, 'filters', 'filters must be an array.');
    return finalize([], errors);
  }
  if (criteria.length > P10_MAX_FILTER_CRITERIA) {
    pushError(
      errors,
      P10ErrorCode.InvalidFilterSpec,
      'filters',
      `Filter criteria count exceeds maximum (${P10_MAX_FILTER_CRITERIA}).`,
    );
    return finalize([], errors);
  }
  for (let i = 0; i < criteria.length; i += 1) {
    const item = criteria[i];
    const base = `filters[${i}]`;
    if (!isRecord(item)) {
      pushError(errors, P10ErrorCode.InvalidFilterSpec, base, 'Filter criterion must be an object.');
      continue;
    }
    if (typeof item.field !== 'string' || !allowedFields.has(item.field)) {
      pushError(
        errors,
        P10ErrorCode.InvalidFilterSpec,
        `${base}.field`,
        `Filter field '${String(item.field)}' is not allow-listed.`,
      );
    }
    if (typeof item.operator !== 'string' || !FILTER_OPERATORS.has(item.operator)) {
      pushError(
        errors,
        P10ErrorCode.InvalidFilterSpec,
        `${base}.operator`,
        `Unsupported filter operator '${String(item.operator)}'.`,
      );
    }
    if (!Array.isArray(item.values) || item.values.length === 0) {
      pushError(
        errors,
        P10ErrorCode.InvalidFilterSpec,
        `${base}.values`,
        'Filter values must be a non-empty array of strings.',
      );
      continue;
    }
    if (item.operator === 'in') {
      if (item.values.length > P10_MAX_FILTER_IN_VALUES) {
        pushError(
          errors,
          P10ErrorCode.InvalidFilterSpec,
          `${base}.values`,
          `'in' filter exceeds max values (${P10_MAX_FILTER_IN_VALUES}).`,
        );
      }
    } else if (item.values.length !== 1) {
      pushError(
        errors,
        P10ErrorCode.InvalidFilterSpec,
        `${base}.values`,
        `Operator '${String(item.operator)}' requires exactly 1 value.`,
      );
    }
    for (let j = 0; j < item.values.length; j += 1) {
      const v = item.values[j];
      if (typeof v !== 'string' || v.trim().length === 0 || CONTROL_CHAR_REGEX.test(v)) {
        pushError(
          errors,
          P10ErrorCode.InvalidFilterSpec,
          `${base}.values[${j}]`,
          'Filter value must be a non-empty string without control characters.',
        );
      }
    }
  }
  return finalize(criteria as readonly P10FilterCriterion[], errors);
}

// ---------------------------------------------------------------------------
// 9. Foundation Non-Claims Guard
// ---------------------------------------------------------------------------

export function validateP10FoundationNonClaims(
  nonClaims: unknown,
): P10DomainResult<P10FoundationNonClaims> {
  const errors: P10DomainError[] = [];
  if (!scanHostileInput(nonClaims, 'nonClaims', errors)) {
    return finalize(null as unknown as P10FoundationNonClaims, errors);
  }
  if (!isRecord(nonClaims)) {
    pushError(errors, P10ErrorCode.NonClaimBreach, 'nonClaims', 'nonClaims object is required.');
    return finalize(null as unknown as P10FoundationNonClaims, errors);
  }
  if (nonClaims.contractVersion !== P10_FOUNDATION_CONTRACT_VERSION) {
    pushError(
      errors,
      P10ErrorCode.NonClaimBreach,
      'nonClaims.contractVersion',
      `contractVersion must equal '${P10_FOUNDATION_CONTRACT_VERSION}'.`,
    );
  }
  if (nonClaims.aiAuthorityLevel !== AiAuthorityLevel.None) {
    pushError(
      errors,
      P10ErrorCode.AiActorForbidden,
      'nonClaims.aiAuthorityLevel',
      'P10.01 foundation must remain AiAuthorityLevel.None.',
    );
  }
  const falseKeys = [
    'architectureV2DocPresentInRepo',
    'p11ContractsPresentInRepo',
    'isPersisted',
    'grantsPostingAuthority',
    'duplicatesUpstreamAuthority',
    'providesLiveAuthOrRls',
    'providesDurableIdempotency',
    'startsP1002OrLater',
    'introducesNewGovernanceSubsystem',
  ] as const;
  for (const key of falseKeys) {
    if (nonClaims[key] !== false) {
      pushError(
        errors,
        P10ErrorCode.NonClaimBreach,
        `nonClaims.${key}`,
        `Foundation non-claim '${key}' must remain strictly false.`,
      );
    }
  }
  return finalize(nonClaims as unknown as P10FoundationNonClaims, errors);
}
