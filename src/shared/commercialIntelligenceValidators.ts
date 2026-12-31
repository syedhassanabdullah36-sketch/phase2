/**
 * P11.01 — Commercial Intelligence Pure Deterministic Validators (`p11.01.v1`).
 *
 * Database-agnostic, framework-agnostic, isomorphic, non-mutating, zero I/O,
 * zero wall-clock (`Date.now` / `new Date`), zero randomness (`Math.random`),
 * zero float string parsing.
 * Deep-import only; `src/shared/index.ts` is intentionally NOT modified.
 */

import { AiAuthorityLevel, DomainId } from './constants.ts';
import { DELIVERY_LOCK_SUB_TIER } from './deliveryContracts.ts';
import {
  P11_ANALYTICAL_VALUE_STATES,
  P11_ATTRIBUTION_CLASSES,
  P11_DATA_QUALITY_STATUSES,
  P11_DEFINITION_LIFECYCLE_STATUSES,
  P11_ENTITY_ID_PREFIXES,
  P11_FINGERPRINT_PREFIX,
  P11_FOUNDATION_CONTRACT_VERSION,
  P11_MAX_BATCH_IDS,
  P11_MAX_SOURCE_REFS,
  P11_MAX_TEXT_LENGTH,
  P11_MAX_UTC_OFFSET_MINUTES,
  P11_MIN_UTC_OFFSET_MINUTES,
  P11_SOURCE_SYSTEM_IDS,
  P11DomainErrorCode,
  asP11Fingerprint,
  type P11AnalyticalEntityEnvelope,
  type P11AnalyticalTimeMetadata,
  type P11AnalyticalValueState,
  type P11AttributionClass,
  type P11DataQualityStatus,
  type P11DefinitionVersionMetadata,
  type P11DomainError,
  type P11DomainResult,
  type P11EntityKind,
  type P11Fingerprint,
  type P11FoundationNonClaims,
  type P11ProvenanceRecord,
  type P11SourceRef,
  type P11TenantContext,
  type P11TenantScopedRef,
  type P11TimezoneMetadata,
} from './commercialIntelligenceContracts.ts';
import { FORBIDDEN_PROTOTYPE_KEYS } from './inventoryEvidenceContracts.ts';
import { ActorKind, type ActorId, type TenantId } from './security.ts';
import { isValidIsoUtcTimestamp } from './vanSalesValidators.ts';

const MAX_SCAN_DEPTH = 16;
const MAX_SCAN_NODES = 24_000;
const CONTROL_CHAR_REGEX = /[\u0000-\u001f\u007f]/;
const SAFE_ID_BODY_REGEX = /^[A-Za-z0-9._-]{3,120}$/;
const SAFE_ACTOR_REGEX = /^[A-Za-z0-9._:-]{3,128}$/;
const SAFE_VERSION_REGEX = /^[a-z0-9][a-z0-9._-]{1,40}$/;
const SEMVER_REGEX = /^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/;
const IANA_TZ_REGEX = /^(?:UTC|Etc\/UTC|[A-Za-z_]+\/[A-Za-z0-9_+-]+(?:\/[A-Za-z0-9_+-]+)?)$/;
const CIFP_REGEX = /^cifp_[a-f0-9]{16}$/;
const ISO_UTC_PARTS_REGEX =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?Z$/;

const VALID_ENTITY_KINDS: ReadonlySet<string> = new Set(Object.keys(P11_ENTITY_ID_PREFIXES));
const VALID_SOURCE_SYSTEMS: ReadonlySet<string> = new Set(P11_SOURCE_SYSTEM_IDS);
const VALID_QUALITY_STATUSES: ReadonlySet<string> = new Set(P11_DATA_QUALITY_STATUSES);
const VALID_ATTRIBUTION_CLASSES: ReadonlySet<string> = new Set(P11_ATTRIBUTION_CLASSES);
const VALID_VALUE_STATES: ReadonlySet<string> = new Set(P11_ANALYTICAL_VALUE_STATES);
const VALID_DEF_STATUSES: ReadonlySet<string> = new Set(P11_DEFINITION_LIFECYCLE_STATUSES);

// ---------------------------------------------------------------------------
// Internal Pure Helpers (Zero I/O, Zero Wall-Clock, Zero Random)
// ---------------------------------------------------------------------------

function pushError(
  errors: P11DomainError[],
  code: P11DomainErrorCode,
  path: string,
  message: string,
): void {
  errors.push(Object.freeze({ code, path, message }));
}

function finalize<T>(
  value: T,
  errors: readonly P11DomainError[],
): P11DomainResult<T> {
  if (errors.length > 0) {
    return Object.freeze({ ok: false, errors: Object.freeze([...errors]) });
  }
  return Object.freeze({ ok: true, value, errors: Object.freeze([] as const) });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isValidText(value: unknown, maxLen: number = P11_MAX_TEXT_LENGTH): value is string {
  return (
    typeof value === 'string' &&
    value.trim().length > 0 &&
    value.length <= maxLen &&
    !CONTROL_CHAR_REGEX.test(value)
  );
}

function isSafeTenantId(value: unknown): value is TenantId {
  return typeof value === 'string' && SAFE_ID_BODY_REGEX.test(value);
}

function isSafeActorId(value: unknown): value is ActorId {
  return typeof value === 'string' && SAFE_ACTOR_REGEX.test(value);
}

function isValidActorKind(value: unknown): value is ActorKind {
  return (
    value === ActorKind.HumanUser ||
    value === ActorKind.ServiceAccount ||
    value === ActorKind.AiAgent
  );
}

function compareAscii(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function fnv1aHex64(canonical: string): string {
  let h1 = 0x811c9dc5 >>> 0;
  let h2 = 0x01000193 >>> 0;
  for (let i = 0; i < canonical.length; i += 1) {
    const ch = canonical.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193) >>> 0;
    h2 ^= ch ^ ((i + 1) & 0xff);
    h2 = Math.imul(h2, 0x85ebca6b) >>> 0;
  }
  return h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0');
}

/** Pure Howard Hinnant civil-to-days UTC epoch milliseconds conversion (zero wall-clock). */
function isoUtcToEpochMs(value: unknown): number | null {
  if (!isValidIsoUtcTimestamp(value)) return null;
  const match = ISO_UTC_PARTS_REGEX.exec(value);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  const millis = match[7] ? Number(match[7].padEnd(3, '0')) : 0;

  const y = month <= 2 ? year - 1 : year;
  const era = Math.floor(y / 400);
  const yoe = y - era * 400;
  const mPrime = month + (month > 2 ? -3 : 9);
  const doy = Math.floor((153 * mPrime + 2) / 5) + day - 1;
  const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
  const days = era * 146_097 + doe - 719_468;
  return (days * 86_400 + hour * 3_600 + minute * 60 + second) * 1_000 + millis;
}

function scanHostileInput(
  root: unknown,
  rootPath: string,
  errors: P11DomainError[],
): boolean {
  let visited = 0;
  const active = new Set<object>();

  const walk = (node: unknown, path: string, depth: number): boolean => {
    if (node === null || typeof node !== 'object') return true;
    if (depth > MAX_SCAN_DEPTH) {
      pushError(
        errors,
        P11DomainErrorCode.HostileInput,
        path,
        `Input exceeds maximum nesting depth (${MAX_SCAN_DEPTH}).`,
      );
      return false;
    }
    if (active.has(node)) {
      pushError(
        errors,
        P11DomainErrorCode.HostileInput,
        path,
        'Circular reference detected in input.',
      );
      return false;
    }
    visited += 1;
    if (visited > MAX_SCAN_NODES) {
      pushError(
        errors,
        P11DomainErrorCode.LimitExceeded,
        path,
        `Input exceeds maximum node count (${MAX_SCAN_NODES}).`,
      );
      return false;
    }

    active.add(node);
    try {
      if (Array.isArray(node)) {
        for (let i = 0; i < node.length; i += 1) {
          const desc = Object.getOwnPropertyDescriptor(node, String(i));
          if (desc && (typeof desc.get === 'function' || typeof desc.set === 'function')) {
            pushError(errors, P11DomainErrorCode.HostileInput, `${path}[${i}]`, 'Accessor property rejected.');
            return false;
          }
          if (!walk(node[i], `${path}[${i}]`, depth + 1)) return false;
        }
        return true;
      }

      for (const key of Object.getOwnPropertyNames(node)) {
        if (FORBIDDEN_PROTOTYPE_KEYS.has(key)) {
          pushError(
            errors,
            P11DomainErrorCode.HostileInput,
            `${path}.${key}`,
            `Forbidden prototype key "${key}" rejected.`,
          );
          return false;
        }
        const desc = Object.getOwnPropertyDescriptor(node, key);
        if (desc && (typeof desc.get === 'function' || typeof desc.set === 'function')) {
          pushError(errors, P11DomainErrorCode.HostileInput, `${path}.${key}`, 'Accessor property rejected.');
          return false;
        }
        let child: unknown;
        try {
          child = (node as Record<string, unknown>)[key];
        } catch {
          pushError(errors, P11DomainErrorCode.HostileInput, `${path}.${key}`, 'Property getter threw.');
          return false;
        }
        if (!walk(child, `${path}.${key}`, depth + 1)) return false;
      }
      return true;
    } finally {
      active.delete(node);
    }
  };

  return walk(root, rootPath, 0);
}

// ---------------------------------------------------------------------------
// Deterministic Non-Cryptographic Fingerprint (`cifp_`)
// ---------------------------------------------------------------------------

export function computeP11DeterministicFingerprint(input: {
  readonly tenantId: string;
  readonly entityKind: P11EntityKind;
  readonly entityId: string;
  readonly effectiveAtUtc: string;
  readonly recordedAtUtc: string;
  readonly observedAtUtc: string | null;
  readonly originalSourceRecordId: string;
  readonly qualityStatus: P11DataQualityStatus;
  readonly attributionClass: P11AttributionClass;
  readonly valueState: P11AnalyticalValueState;
  readonly definitionVersionId: string;
  readonly semanticVersion: string;
}): P11Fingerprint {
  const canonical = [
    P11_FOUNDATION_CONTRACT_VERSION,
    input.tenantId,
    input.entityKind,
    input.entityId,
    input.effectiveAtUtc,
    input.recordedAtUtc,
    input.observedAtUtc ?? 'null',
    input.originalSourceRecordId,
    input.qualityStatus,
    input.attributionClass,
    input.valueState,
    input.definitionVersionId,
    input.semanticVersion,
  ].join('|');
  return asP11Fingerprint(`${P11_FINGERPRINT_PREFIX}${fnv1aHex64(canonical)}`);
}

// ---------------------------------------------------------------------------
// 1. Identifier Validators
// ---------------------------------------------------------------------------

export function validateP11Identifier<TId extends string = string>(
  value: unknown,
  expectedKind: P11EntityKind,
  path = 'id',
): P11DomainResult<TId> {
  const errors: P11DomainError[] = [];
  if (typeof expectedKind !== 'string' || !VALID_ENTITY_KINDS.has(expectedKind)) {
    pushError(errors, P11DomainErrorCode.InvalidIdentifier, path, `Unknown P11 entity kind "${String(expectedKind)}".`);
    return finalize(null as unknown as TId, errors);
  }
  const prefix = P11_ENTITY_ID_PREFIXES[expectedKind];
  if (typeof value !== 'string' || value.length === 0) {
    pushError(errors, P11DomainErrorCode.InvalidIdentifier, path, 'Identifier must be a non-empty string.');
  } else if (CONTROL_CHAR_REGEX.test(value) || value.trim() !== value) {
    pushError(errors, P11DomainErrorCode.InvalidIdentifier, path, 'Identifier must not contain whitespace or control chars.');
  } else if (!value.startsWith(prefix)) {
    pushError(errors, P11DomainErrorCode.InvalidIdentifier, path, `Identifier for ${expectedKind} must start with "${prefix}".`);
  } else if (!SAFE_ID_BODY_REGEX.test(value.slice(prefix.length))) {
    pushError(errors, P11DomainErrorCode.InvalidIdentifier, path, `Identifier body after "${prefix}" must match ${SAFE_ID_BODY_REGEX.source}.`);
  }
  return finalize(value as TId, errors);
}

export function validateP11UniqueIdentifiers(
  ids: unknown,
  expectedKind: P11EntityKind,
  path = 'ids',
): P11DomainResult<readonly string[]> {
  const errors: P11DomainError[] = [];
  if (!Array.isArray(ids)) {
    pushError(errors, P11DomainErrorCode.MalformedInput, path, 'Identifier list must be an array.');
    return finalize([], errors);
  }
  if (ids.length > P11_MAX_BATCH_IDS) {
    pushError(errors, P11DomainErrorCode.LimitExceeded, path, `Exceeded max batch ID count (${P11_MAX_BATCH_IDS}).`);
    return finalize([], errors);
  }
  const seen = new Set<string>();
  for (let i = 0; i < ids.length; i += 1) {
    const res = validateP11Identifier(ids[i], expectedKind, `${path}[${i}]`);
    if (!res.ok) {
      errors.push(...res.errors);
      continue;
    }
    if (seen.has(res.value)) {
      pushError(errors, P11DomainErrorCode.DuplicateIdentifier, `${path}[${i}]`, `Duplicate identifier "${res.value}".`);
    } else {
      seen.add(res.value);
    }
  }
  return finalize(Object.freeze([...ids] as string[]), errors);
}

// ---------------------------------------------------------------------------
// 2. Tenant Context & Scoped Reference Validators
// ---------------------------------------------------------------------------

export function validateP11TenantContext(
  context: unknown,
  options: { readonly requireVerifiedSource?: boolean } = {},
): P11DomainResult<P11TenantContext> {
  const errors: P11DomainError[] = [];
  if (!scanHostileInput(context, 'tenantContext', errors)) {
    return finalize(null as unknown as P11TenantContext, errors);
  }
  if (!isRecord(context)) {
    pushError(errors, P11DomainErrorCode.MissingTenantContext, 'tenantContext', 'Tenant context must be an object.');
    return finalize(null as unknown as P11TenantContext, errors);
  }
  if (!isSafeTenantId(context.tenantId)) {
    pushError(errors, P11DomainErrorCode.MissingTenantContext, 'tenantContext.tenantId', 'Missing or invalid tenantId.');
  }
  if (context.isolationMode !== 'strict_row_scoped') {
    pushError(errors, P11DomainErrorCode.MalformedInput, 'tenantContext.isolationMode', 'isolationMode must be "strict_row_scoped".');
  }
  if (context.source !== 'auth_token' && context.source !== 'header_unverified') {
    pushError(errors, P11DomainErrorCode.UntrustedTenantSource, 'tenantContext.source', 'Invalid tenant context source.');
  } else if (options.requireVerifiedSource && context.source !== 'auth_token') {
    pushError(errors, P11DomainErrorCode.UntrustedTenantSource, 'tenantContext.source', 'Verified auth_token tenant source required.');
  }
  if (context.domainId !== DomainId.CommercialIntelligence) {
    pushError(
      errors,
      P11DomainErrorCode.InvalidDomainId,
      'tenantContext.domainId',
      `domainId must be "${DomainId.CommercialIntelligence}".`,
    );
  }
  return finalize(context as unknown as P11TenantContext, errors);
}

export function validateP11TenantScopedRef<TId extends string = string>(
  ref: unknown,
  expectedTenantId: TenantId,
  expectedKind: P11EntityKind,
  options: { readonly requireVerifiedSource?: boolean; readonly path?: string } = {},
): P11DomainResult<P11TenantScopedRef<TId>> {
  const basePath = options.path ?? 'entityRef';
  const errors: P11DomainError[] = [];
  if (!scanHostileInput(ref, basePath, errors)) {
    return finalize(null as unknown as P11TenantScopedRef<TId>, errors);
  }
  if (!isRecord(ref)) {
    pushError(errors, P11DomainErrorCode.MalformedInput, basePath, 'Tenant-scoped reference must be an object.');
    return finalize(null as unknown as P11TenantScopedRef<TId>, errors);
  }
  if (!isSafeTenantId(ref.tenantId)) {
    pushError(errors, P11DomainErrorCode.MissingTenantContext, `${basePath}.tenantId`, 'Missing or invalid tenantId.');
  } else if (ref.tenantId !== expectedTenantId) {
    pushError(errors, P11DomainErrorCode.TenantMismatch, `${basePath}.tenantId`, 'Cross-tenant reference rejected.');
  }
  if (ref.tenantSource !== 'auth_token' && ref.tenantSource !== 'header_unverified') {
    pushError(errors, P11DomainErrorCode.UntrustedTenantSource, `${basePath}.tenantSource`, 'Invalid tenantSource.');
  } else if (options.requireVerifiedSource && ref.tenantSource !== 'auth_token') {
    pushError(errors, P11DomainErrorCode.UntrustedTenantSource, `${basePath}.tenantSource`, 'Verified auth_token source required.');
  }
  if (ref.entityKind !== expectedKind) {
    pushError(errors, P11DomainErrorCode.InvalidIdentifier, `${basePath}.entityKind`, `Expected entityKind "${expectedKind}".`);
  }
  const idRes = validateP11Identifier<TId>(ref.id, expectedKind, `${basePath}.id`);
  if (!idRes.ok) errors.push(...idRes.errors);

  return finalize(ref as unknown as P11TenantScopedRef<TId>, errors);
}

// ---------------------------------------------------------------------------
// 3. Analytical Time Semantics Validators
// ---------------------------------------------------------------------------

export function validateP11TimezoneMetadata(
  timezone: unknown,
  path = 'timezone',
): P11DomainResult<P11TimezoneMetadata> {
  const errors: P11DomainError[] = [];
  if (!isRecord(timezone)) {
    pushError(errors, P11DomainErrorCode.InvalidTimezone, path, 'Timezone metadata must be an object.');
    return finalize(null as unknown as P11TimezoneMetadata, errors);
  }
  if (typeof timezone.timeZoneId !== 'string' || !IANA_TZ_REGEX.test(timezone.timeZoneId)) {
    pushError(
      errors,
      P11DomainErrorCode.InvalidTimezone,
      `${path}.timeZoneId`,
      'Expected explicit IANA timezone ID (e.g., "Asia/Karachi", "UTC"); bare abbreviations are rejected.',
    );
  }
  if (
    typeof timezone.utcOffsetMinutes !== 'number' ||
    !Number.isInteger(timezone.utcOffsetMinutes) ||
    timezone.utcOffsetMinutes < P11_MIN_UTC_OFFSET_MINUTES ||
    timezone.utcOffsetMinutes > P11_MAX_UTC_OFFSET_MINUTES
  ) {
    pushError(
      errors,
      P11DomainErrorCode.InvalidTimezone,
      `${path}.utcOffsetMinutes`,
      `utcOffsetMinutes must be an integer in ${P11_MIN_UTC_OFFSET_MINUTES}..${P11_MAX_UTC_OFFSET_MINUTES}.`,
    );
  } else if (
    (timezone.timeZoneId === 'UTC' || timezone.timeZoneId === 'Etc/UTC') &&
    timezone.utcOffsetMinutes !== 0
  ) {
    pushError(
      errors,
      P11DomainErrorCode.InvalidTimezone,
      `${path}.utcOffsetMinutes`,
      'UTC timezone must have utcOffsetMinutes === 0.',
    );
  }
  return finalize(timezone as unknown as P11TimezoneMetadata, errors);
}

export function validateP11AnalyticalTimeMetadata(
  time: unknown,
  path = 'time',
): P11DomainResult<P11AnalyticalTimeMetadata> {
  const errors: P11DomainError[] = [];
  if (!scanHostileInput(time, path, errors)) {
    return finalize(null as unknown as P11AnalyticalTimeMetadata, errors);
  }
  if (!isRecord(time)) {
    pushError(errors, P11DomainErrorCode.MalformedInput, path, 'Analytical time metadata must be an object.');
    return finalize(null as unknown as P11AnalyticalTimeMetadata, errors);
  }

  const effMs = isoUtcToEpochMs(time.effectiveAtUtc);
  const recMs = isoUtcToEpochMs(time.recordedAtUtc);
  const obsMs = time.observedAtUtc === null ? null : isoUtcToEpochMs(time.observedAtUtc);

  if (effMs === null) {
    pushError(errors, P11DomainErrorCode.InvalidTimestamp, `${path}.effectiveAtUtc`, 'Invalid ISO-8601 UTC effectiveAtUtc.');
  }
  if (recMs === null) {
    pushError(errors, P11DomainErrorCode.InvalidTimestamp, `${path}.recordedAtUtc`, 'Invalid ISO-8601 UTC recordedAtUtc.');
  }
  if (time.observedAtUtc !== null && obsMs === null) {
    pushError(errors, P11DomainErrorCode.InvalidTimestamp, `${path}.observedAtUtc`, 'observedAtUtc must be null or valid ISO-8601 UTC.');
  }
  if (typeof time.allowFutureEffectiveAt !== 'boolean') {
    pushError(errors, P11DomainErrorCode.MalformedInput, `${path}.allowFutureEffectiveAt`, 'allowFutureEffectiveAt must be boolean.');
  }

  const tzRes = validateP11TimezoneMetadata(time.timezone, `${path}.timezone`);
  if (!tzRes.ok) errors.push(...tzRes.errors);

  if (obsMs !== null && recMs !== null && obsMs > recMs) {
    pushError(
      errors,
      P11DomainErrorCode.ContradictoryTemporalOrder,
      `${path}.observedAtUtc`,
      'observedAtUtc cannot be later than recordedAtUtc.',
    );
  }
  if (
    effMs !== null &&
    recMs !== null &&
    time.allowFutureEffectiveAt === false &&
    effMs > recMs
  ) {
    pushError(
      errors,
      P11DomainErrorCode.ContradictoryTemporalOrder,
      `${path}.effectiveAtUtc`,
      'effectiveAtUtc cannot be later than recordedAtUtc unless allowFutureEffectiveAt is true.',
    );
  }

  return finalize(time as unknown as P11AnalyticalTimeMetadata, errors);
}

// ---------------------------------------------------------------------------
// 4. Source Reference & Provenance Validators
// ---------------------------------------------------------------------------

export function validateP11SourceRef(
  ref: unknown,
  expectedTenantId: TenantId,
  options: { readonly requireVerifiedSource?: boolean; readonly path?: string } = {},
): P11DomainResult<P11SourceRef> {
  const basePath = options.path ?? 'sourceRef';
  const errors: P11DomainError[] = [];
  if (!scanHostileInput(ref, basePath, errors)) {
    return finalize(null as unknown as P11SourceRef, errors);
  }
  if (!isRecord(ref)) {
    pushError(errors, P11DomainErrorCode.InvalidSourceReference, basePath, 'Source reference must be an object.');
    return finalize(null as unknown as P11SourceRef, errors);
  }
  if (typeof ref.sourceSystem !== 'string' || !VALID_SOURCE_SYSTEMS.has(ref.sourceSystem)) {
    pushError(errors, P11DomainErrorCode.InvalidSourceReference, `${basePath}.sourceSystem`, 'Unsupported sourceSystem.');
  }
  if (typeof ref.sourceContractVersion !== 'string' || !SAFE_VERSION_REGEX.test(ref.sourceContractVersion)) {
    pushError(errors, P11DomainErrorCode.InvalidVersionMetadata, `${basePath}.sourceContractVersion`, 'Invalid sourceContractVersion.');
  }
  const srcIdRes = validateP11Identifier(ref.sourceRecordId, 'p11_source_record', `${basePath}.sourceRecordId`);
  if (!srcIdRes.ok) errors.push(...srcIdRes.errors);

  if (!isSafeTenantId(ref.sourceTenantId)) {
    pushError(errors, P11DomainErrorCode.MissingTenantContext, `${basePath}.sourceTenantId`, 'Missing or invalid sourceTenantId.');
  } else if (ref.sourceTenantId !== expectedTenantId) {
    pushError(errors, P11DomainErrorCode.TenantMismatch, `${basePath}.sourceTenantId`, 'Cross-tenant source reference rejected.');
  }
  if (ref.tenantSource !== 'auth_token' && ref.tenantSource !== 'header_unverified') {
    pushError(errors, P11DomainErrorCode.UntrustedTenantSource, `${basePath}.tenantSource`, 'Invalid tenantSource.');
  } else if (options.requireVerifiedSource && ref.tenantSource !== 'auth_token') {
    pushError(errors, P11DomainErrorCode.UntrustedTenantSource, `${basePath}.tenantSource`, 'Verified auth_token source required.');
  }
  if (!isValidText(ref.externalEntityId, 160)) {
    pushError(errors, P11DomainErrorCode.InvalidSourceReference, `${basePath}.externalEntityId`, 'externalEntityId must be non-empty safe text.');
  }
  if (ref.originalReferencePreserved !== true) {
    pushError(errors, P11DomainErrorCode.ContradictoryProvenance, `${basePath}.originalReferencePreserved`, 'Original source reference must be preserved.');
  }
  if (typeof ref.isAuthoritativeSource !== 'boolean') {
    pushError(errors, P11DomainErrorCode.MalformedInput, `${basePath}.isAuthoritativeSource`, 'isAuthoritativeSource must be boolean.');
  } else if (ref.sourceSystem === 'EXTERNAL_DECLARED' && ref.isAuthoritativeSource === true) {
    pushError(
      errors,
      P11DomainErrorCode.ContradictoryProvenance,
      `${basePath}.isAuthoritativeSource`,
      'EXTERNAL_DECLARED source cannot claim to be an authoritative internal P5-P10 source.',
    );
  }
  return finalize(ref as unknown as P11SourceRef, errors);
}

export function validateP11ProvenanceRecord(
  prov: unknown,
  expectedTenantId: TenantId,
  options: { readonly requireVerifiedSource?: boolean; readonly path?: string } = {},
): P11DomainResult<P11ProvenanceRecord> {
  const basePath = options.path ?? 'provenance';
  const errors: P11DomainError[] = [];
  if (!scanHostileInput(prov, basePath, errors)) {
    return finalize(null as unknown as P11ProvenanceRecord, errors);
  }
  if (!isRecord(prov)) {
    pushError(errors, P11DomainErrorCode.ContradictoryProvenance, basePath, 'Provenance record must be an object.');
    return finalize(null as unknown as P11ProvenanceRecord, errors);
  }
  if (!isSafeTenantId(prov.tenantId)) {
    pushError(errors, P11DomainErrorCode.MissingTenantContext, `${basePath}.tenantId`, 'Missing or invalid tenantId.');
  } else if (prov.tenantId !== expectedTenantId) {
    pushError(errors, P11DomainErrorCode.TenantMismatch, `${basePath}.tenantId`, 'Provenance tenantId mismatch.');
  }
  if (typeof prov.qualityStatus !== 'string' || !VALID_QUALITY_STATUSES.has(prov.qualityStatus)) {
    pushError(errors, P11DomainErrorCode.UnsupportedQualityStatus, `${basePath}.qualityStatus`, 'Unsupported data quality status.');
  }
  if (typeof prov.attributionClass !== 'string' || !VALID_ATTRIBUTION_CLASSES.has(prov.attributionClass)) {
    pushError(errors, P11DomainErrorCode.UnsupportedAttributionClass, `${basePath}.attributionClass`, 'Unsupported attribution classification.');
  }
  if (typeof prov.valueState !== 'string' || !VALID_VALUE_STATES.has(prov.valueState)) {
    pushError(errors, P11DomainErrorCode.UnsupportedValueState, `${basePath}.valueState`, 'Unsupported analytical valueState.');
  }
  if (prov.fabricatedOrUnsupported !== false) {
    pushError(errors, P11DomainErrorCode.ContradictoryProvenance, `${basePath}.fabricatedOrUnsupported`, 'Fabricated or unsupported provenance is forbidden.');
  }
  if (prov.preservesOriginalReference !== true) {
    pushError(errors, P11DomainErrorCode.ContradictoryProvenance, `${basePath}.preservesOriginalReference`, 'Original source reference preservation is mandatory.');
  }
  if (typeof prov.isVerifiedEvidence !== 'boolean') {
    pushError(errors, P11DomainErrorCode.MalformedInput, `${basePath}.isVerifiedEvidence`, 'isVerifiedEvidence must be boolean.');
  }

  const origIdRes = validateP11Identifier(prov.originalSourceRecordId, 'p11_source_record', `${basePath}.originalSourceRecordId`);
  if (!origIdRes.ok) errors.push(...origIdRes.errors);

  if (!Array.isArray(prov.sourceRefs) || prov.sourceRefs.length === 0) {
    pushError(errors, P11DomainErrorCode.ContradictoryProvenance, `${basePath}.sourceRefs`, 'At least one source reference is required.');
  } else if (prov.sourceRefs.length > P11_MAX_SOURCE_REFS) {
    pushError(errors, P11DomainErrorCode.LimitExceeded, `${basePath}.sourceRefs`, `Exceeded max sourceRefs (${P11_MAX_SOURCE_REFS}).`);
  } else {
    const seenSrcIds = new Set<string>();
    let foundOriginal = false;
    for (let i = 0; i < prov.sourceRefs.length; i += 1) {
      const refRes = validateP11SourceRef(prov.sourceRefs[i], expectedTenantId, {
        requireVerifiedSource: options.requireVerifiedSource,
        path: `${basePath}.sourceRefs[${i}]`,
      });
      if (!refRes.ok) {
        errors.push(...refRes.errors);
        continue;
      }
      if (seenSrcIds.has(refRes.value.sourceRecordId)) {
        pushError(
          errors,
          P11DomainErrorCode.DuplicateIdentifier,
          `${basePath}.sourceRefs[${i}].sourceRecordId`,
          `Duplicate sourceRecordId "${refRes.value.sourceRecordId}".`,
        );
      } else {
        seenSrcIds.add(refRes.value.sourceRecordId);
      }
      if (origIdRes.ok && refRes.value.sourceRecordId === origIdRes.value) {
        foundOriginal = true;
      }
    }
    if (origIdRes.ok && !foundOriginal) {
      pushError(
        errors,
        P11DomainErrorCode.ContradictoryProvenance,
        `${basePath}.originalSourceRecordId`,
        'originalSourceRecordId must appear in sourceRefs.',
      );
    }
  }

  // Semantic consistency across quality, attribution, valueState, and verification
  const q = prov.qualityStatus as P11DataQualityStatus;
  const a = prov.attributionClass as P11AttributionClass;
  const vs = prov.valueState as P11AnalyticalValueState;

  if (vs === 'VALUE' && (q === 'UNKNOWN' || q === 'UNAVAILABLE')) {
    pushError(errors, P11DomainErrorCode.ContradictoryProvenance, basePath, 'valueState "VALUE" contradicts UNKNOWN/UNAVAILABLE qualityStatus.');
  }
  if (vs === 'VALUE' && (a === 'UNKNOWN' || a === 'UNAVAILABLE' || a === 'UNALLOCATED')) {
    pushError(errors, P11DomainErrorCode.ContradictoryProvenance, basePath, `valueState "VALUE" contradicts attributionClass "${a}".`);
  }
  if (a === 'UNALLOCATED' && vs === 'VALUE') {
    pushError(errors, P11DomainErrorCode.ContradictoryProvenance, basePath, 'UNALLOCATED attribution cannot assert valueState "VALUE".');
  }
  if (
    prov.isVerifiedEvidence === true &&
    (q !== 'VERIFIED' || a === 'ESTIMATED' || a === 'UNKNOWN' || a === 'UNAVAILABLE' || vs !== 'VALUE')
  ) {
    pushError(
      errors,
      P11DomainErrorCode.ContradictoryProvenance,
      `${basePath}.isVerifiedEvidence`,
      'isVerifiedEvidence=true requires qualityStatus="VERIFIED", non-estimated attribution, and valueState="VALUE".',
    );
  }
  if ((a === 'ALLOCATED' || a === 'ESTIMATED') && !isValidText(prov.supportingBasis)) {
    pushError(
      errors,
      P11DomainErrorCode.ContradictoryProvenance,
      `${basePath}.supportingBasis`,
      `supportingBasis is required when attributionClass is "${a}".`,
    );
  } else if (prov.supportingBasis !== null && !isValidText(prov.supportingBasis)) {
    pushError(errors, P11DomainErrorCode.MalformedInput, `${basePath}.supportingBasis`, 'supportingBasis must be null or valid non-empty text.');
  }

  return finalize(prov as unknown as P11ProvenanceRecord, errors);
}

// ---------------------------------------------------------------------------
// 5. Version Metadata & Semantic Version Compatibility
// ---------------------------------------------------------------------------

export function validateP11DefinitionVersionMetadata(
  meta: unknown,
  expectedTenantId: TenantId,
  path = 'definitionVersion',
): P11DomainResult<P11DefinitionVersionMetadata> {
  const errors: P11DomainError[] = [];
  if (!scanHostileInput(meta, path, errors)) {
    return finalize(null as unknown as P11DefinitionVersionMetadata, errors);
  }
  if (!isRecord(meta)) {
    pushError(errors, P11DomainErrorCode.InvalidVersionMetadata, path, 'Version metadata must be an object.');
    return finalize(null as unknown as P11DefinitionVersionMetadata, errors);
  }
  if (meta.contractVersion !== P11_FOUNDATION_CONTRACT_VERSION) {
    pushError(errors, P11DomainErrorCode.IncompatibleVersion, `${path}.contractVersion`, `Expected "${P11_FOUNDATION_CONTRACT_VERSION}".`);
  }
  if (!isSafeTenantId(meta.tenantId)) {
    pushError(errors, P11DomainErrorCode.MissingTenantContext, `${path}.tenantId`, 'Missing or invalid tenantId.');
  } else if (meta.tenantId !== expectedTenantId) {
    pushError(errors, P11DomainErrorCode.TenantMismatch, `${path}.tenantId`, 'Definition version tenant mismatch.');
  }
  const defIdRes = validateP11Identifier(meta.definitionId, 'p11_definition', `${path}.definitionId`);
  if (!defIdRes.ok) errors.push(...defIdRes.errors);

  const verIdRes = validateP11Identifier(meta.definitionVersionId, 'p11_definition_version', `${path}.definitionVersionId`);
  if (!verIdRes.ok) errors.push(...verIdRes.errors);

  if (typeof meta.semanticVersion !== 'string' || !SEMVER_REGEX.test(meta.semanticVersion)) {
    pushError(errors, P11DomainErrorCode.InvalidVersionMetadata, `${path}.semanticVersion`, 'Expected strict semver "MAJOR.MINOR.PATCH".');
  }
  if (
    typeof meta.revisionNumber !== 'number' ||
    !Number.isInteger(meta.revisionNumber) ||
    meta.revisionNumber < 1
  ) {
    pushError(errors, P11DomainErrorCode.InvalidVersionMetadata, `${path}.revisionNumber`, 'revisionNumber must be a positive integer.');
  } else {
    if (meta.revisionNumber === 1 && meta.supersedesVersionId !== null) {
      pushError(errors, P11DomainErrorCode.InvalidVersionMetadata, `${path}.supersedesVersionId`, 'Revision 1 cannot supersede a prior version.');
    }
    if (meta.revisionNumber > 1 && meta.supersedesVersionId === null) {
      pushError(errors, P11DomainErrorCode.InvalidVersionMetadata, `${path}.supersedesVersionId`, 'Revisions > 1 must reference supersedesVersionId.');
    }
  }
  if (meta.supersedesVersionId !== null) {
    const supRes = validateP11Identifier(meta.supersedesVersionId, 'p11_definition_version', `${path}.supersedesVersionId`);
    if (!supRes.ok) errors.push(...supRes.errors);
    if (verIdRes.ok && meta.supersedesVersionId === verIdRes.value) {
      pushError(errors, P11DomainErrorCode.InvalidVersionMetadata, `${path}.supersedesVersionId`, 'Version cannot supersede itself.');
    }
  }
  if (typeof meta.lifecycleStatus !== 'string' || !VALID_DEF_STATUSES.has(meta.lifecycleStatus)) {
    pushError(errors, P11DomainErrorCode.InvalidVersionMetadata, `${path}.lifecycleStatus`, 'Invalid lifecycleStatus.');
  }
  if (!isRecord(meta.effectiveWindow)) {
    pushError(errors, P11DomainErrorCode.InvalidVersionMetadata, `${path}.effectiveWindow`, 'effectiveWindow must be an object.');
  } else {
    const fromMs = isoUtcToEpochMs(meta.effectiveWindow.validFromUtc);
    const toMs = meta.effectiveWindow.validToUtc === null ? null : isoUtcToEpochMs(meta.effectiveWindow.validToUtc);
    if (fromMs === null) {
      pushError(errors, P11DomainErrorCode.InvalidTimestamp, `${path}.effectiveWindow.validFromUtc`, 'Invalid validFromUtc.');
    }
    if (meta.effectiveWindow.validToUtc !== null && toMs === null) {
      pushError(errors, P11DomainErrorCode.InvalidTimestamp, `${path}.effectiveWindow.validToUtc`, 'Invalid validToUtc.');
    }
    if (fromMs !== null && toMs !== null && toMs <= fromMs) {
      pushError(errors, P11DomainErrorCode.ContradictoryTemporalOrder, `${path}.effectiveWindow`, 'validToUtc must be strictly after validFromUtc.');
    }
  }
  return finalize(meta as unknown as P11DefinitionVersionMetadata, errors);
}

export function validateP11SemanticVersionCompatibility(
  requiredVersion: string,
  actualVersion: string,
): P11DomainResult<{ readonly compatible: true; readonly major: number }> {
  const errors: P11DomainError[] = [];
  if (!SEMVER_REGEX.test(requiredVersion) || !SEMVER_REGEX.test(actualVersion)) {
    pushError(errors, P11DomainErrorCode.InvalidVersionMetadata, 'semanticVersion', 'Both versions must be strict semver "MAJOR.MINOR.PATCH".');
    return finalize(null as unknown as { readonly compatible: true; readonly major: number }, errors);
  }
  const [rMaj, rMin] = requiredVersion.split('.').map(Number);
  const [aMaj, aMin] = actualVersion.split('.').map(Number);
  if (aMaj !== rMaj || aMin < rMin) {
    pushError(
      errors,
      P11DomainErrorCode.IncompatibleVersion,
      'semanticVersion',
      `Version "${actualVersion}" is incompatible with required "${requiredVersion}".`,
    );
    return finalize(null as unknown as { readonly compatible: true; readonly major: number }, errors);
  }
  return finalize(Object.freeze({ compatible: true as const, major: aMaj }), errors);
}

// ---------------------------------------------------------------------------
// 6. Full Analytical Entity Envelope & Non-Claims Validators
// ---------------------------------------------------------------------------

export function validateP11AnalyticalEntityEnvelope<TId extends string = string>(
  envelope: unknown,
  expectedTenantId: TenantId,
  expectedKind: P11EntityKind,
  options: { readonly requireVerifiedSource?: boolean } = {},
): P11DomainResult<P11AnalyticalEntityEnvelope<TId>> {
  const errors: P11DomainError[] = [];
  if (!scanHostileInput(envelope, 'envelope', errors)) {
    return finalize(null as unknown as P11AnalyticalEntityEnvelope<TId>, errors);
  }
  if (!isRecord(envelope)) {
    pushError(errors, P11DomainErrorCode.MalformedInput, 'envelope', 'Analytical entity envelope must be an object.');
    return finalize(null as unknown as P11AnalyticalEntityEnvelope<TId>, errors);
  }
  if (envelope.contractVersion !== P11_FOUNDATION_CONTRACT_VERSION) {
    pushError(errors, P11DomainErrorCode.IncompatibleVersion, 'envelope.contractVersion', `Expected "${P11_FOUNDATION_CONTRACT_VERSION}".`);
  }
  if (envelope.mutatesOperationalRecords !== false) {
    pushError(
      errors,
      P11DomainErrorCode.OperationalMutationForbidden,
      'envelope.mutatesOperationalRecords',
      'P11 analytical entities must never mutate operational records.',
    );
  }
  if (!isSafeActorId(envelope.actorId)) {
    pushError(errors, P11DomainErrorCode.InvalidIdentifier, 'envelope.actorId', 'Invalid actorId.');
  }
  if (!isValidActorKind(envelope.actorKind)) {
    pushError(errors, P11DomainErrorCode.MalformedInput, 'envelope.actorKind', 'Invalid actorKind.');
  }

  const tcRes = validateP11TenantContext(envelope.tenantContext, options);
  if (!tcRes.ok) {
    errors.push(...tcRes.errors);
  } else if (tcRes.value.tenantId !== expectedTenantId) {
    pushError(errors, P11DomainErrorCode.TenantMismatch, 'envelope.tenantContext.tenantId', 'Tenant context mismatch.');
  }

  const refRes = validateP11TenantScopedRef<TId>(envelope.entityRef, expectedTenantId, expectedKind, options);
  if (!refRes.ok) errors.push(...refRes.errors);

  const timeRes = validateP11AnalyticalTimeMetadata(envelope.time, 'envelope.time');
  if (!timeRes.ok) errors.push(...timeRes.errors);

  const provRes = validateP11ProvenanceRecord(envelope.provenance, expectedTenantId, options);
  if (!provRes.ok) errors.push(...provRes.errors);

  const verRes = validateP11DefinitionVersionMetadata(envelope.definitionVersion, expectedTenantId, 'envelope.definitionVersion');
  if (!verRes.ok) errors.push(...verRes.errors);

  if (typeof envelope.deterministicFingerprint !== 'string' || !CIFP_REGEX.test(envelope.deterministicFingerprint)) {
    pushError(errors, P11DomainErrorCode.FingerprintMismatch, 'envelope.deterministicFingerprint', 'Expected cifp_<16-hex> fingerprint.');
  } else if (errors.length === 0 && tcRes.ok && refRes.ok && timeRes.ok && provRes.ok && verRes.ok) {
    const expectedFp = computeP11DeterministicFingerprint({
      tenantId: tcRes.value.tenantId,
      entityKind: refRes.value.entityKind,
      entityId: refRes.value.id,
      effectiveAtUtc: timeRes.value.effectiveAtUtc,
      recordedAtUtc: timeRes.value.recordedAtUtc,
      observedAtUtc: timeRes.value.observedAtUtc,
      originalSourceRecordId: provRes.value.originalSourceRecordId,
      qualityStatus: provRes.value.qualityStatus,
      attributionClass: provRes.value.attributionClass,
      valueState: provRes.value.valueState,
      definitionVersionId: verRes.value.definitionVersionId,
      semanticVersion: verRes.value.semanticVersion,
    });
    if (envelope.deterministicFingerprint !== expectedFp) {
      pushError(
        errors,
        P11DomainErrorCode.FingerprintMismatch,
        'envelope.deterministicFingerprint',
        'Deterministic fingerprint mismatch.',
      );
    }
  }

  return finalize(envelope as unknown as P11AnalyticalEntityEnvelope<TId>, errors);
}

export function validateP11FoundationNonClaims(
  nc: unknown,
): P11DomainResult<P11FoundationNonClaims> {
  const errors: P11DomainError[] = [];
  if (!isRecord(nc)) {
    pushError(errors, P11DomainErrorCode.NonClaimBreach, 'nonClaims', 'Non-claims object required.');
    return finalize(null as unknown as P11FoundationNonClaims, errors);
  }
  if (!Object.isFrozen(nc)) {
    pushError(errors, P11DomainErrorCode.NonClaimBreach, 'nonClaims', 'Non-claims object must be frozen.');
  }
  if (nc.contractVersion !== P11_FOUNDATION_CONTRACT_VERSION) {
    pushError(errors, P11DomainErrorCode.IncompatibleVersion, 'nonClaims.contractVersion', `Expected "${P11_FOUNDATION_CONTRACT_VERSION}".`);
  }
  if (nc.hostDomainId !== DomainId.CommercialIntelligence) {
    pushError(errors, P11DomainErrorCode.InvalidDomainId, 'nonClaims.hostDomainId', 'Host domain must be commercial-intelligence.');
  }
  if (nc.aiAuthorityLevel !== AiAuthorityLevel.None) {
    pushError(errors, P11DomainErrorCode.NonClaimBreach, 'nonClaims.aiAuthorityLevel', 'aiAuthorityLevel must remain None.');
  }
  if (nc.p8DeliveryLockSubTier !== DELIVERY_LOCK_SUB_TIER) {
    pushError(errors, P11DomainErrorCode.NonClaimBreach, 'nonClaims.p8DeliveryLockSubTier', 'P8 delivery lock must remain 5.75.');
  }
  const mustBeFalse = [
    'isProductionReady',
    'isPersisted',
    'hasHttpApi',
    'hasUi',
    'hasBackgroundJobs',
    'hasEventConsumers',
    'hasForecastingEngine',
    'hasMetricRegistryOrCalculationEngine',
    'hasRecommendationOrAiLogic',
    'hasAccountingOrFinancialPosting',
    'hasSnapshotStorageOrRestatement',
    'hasOperationalMutationContracts',
    'hasP11WorkforceOrEmployeeAuthority',
    'hasP11RoadmapSpecDocumentInRepo',
    'hasCryptographicIntegrity',
    'mutatesP5ToP10',
    'exportsViaSharedBarrel',
    'performsIo',
  ] as const;
  for (const flag of mustBeFalse) {
    if (nc[flag] !== false) {
      pushError(errors, P11DomainErrorCode.NonClaimBreach, `nonClaims.${flag}`, `${flag} must remain false.`);
    }
  }
  if (nc.usesDeterministicNonCryptoFingerprint !== true) {
    pushError(errors, P11DomainErrorCode.NonClaimBreach, 'nonClaims.usesDeterministicNonCryptoFingerprint', 'Must remain true.');
  }
  return finalize(nc as unknown as P11FoundationNonClaims, errors);
}

// Re-export sorted helper for test determinism convenience
export function sortP11ErrorsDeterministically(
  errors: readonly P11DomainError[],
): readonly P11DomainError[] {
  return Object.freeze(
    [...errors].sort(
      (a, b) =>
        compareAscii(a.path, b.path) ||
        compareAscii(a.code, b.code) ||
        compareAscii(a.message, b.message),
    ),
  );
}
