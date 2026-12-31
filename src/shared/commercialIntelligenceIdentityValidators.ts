/**
 * P11.02 — Canonical Analytical Identity & Source Registry Pure Validators (`p11.02.v1`).
 *
 * Database-agnostic, framework-agnostic, isomorphic, non-mutating, zero I/O,
 * zero wall-clock (`Date.now` / `new Date`), zero randomness (`Math.random`),
 * zero float string parsing.
 * Deep-import only; `src/shared/index.ts` is intentionally NOT modified.
 */

import {
  P11_FOUNDATION_CONTRACT_VERSION,
  P11_SOURCE_SYSTEM_IDS,
  type P11SourceRecordId,
} from './commercialIntelligenceContracts.ts';
import {
  P11_ALLOWED_REGISTRATION_TRANSITIONS,
  P11_CANONICAL_ENTITY_KINDS,
  P11_CANONICAL_SOURCE_DOMAIN_OWNERSHIP,
  P11_CANONICAL_SOURCE_DOMAINS,
  P11_CAPABILITY_STATUSES,
  P11_COMMERCIAL_INTELLIGENCE_NAMESPACE,
  P11_DISAMBIGUATED_DOMAIN_KEY,
  P11_IDENTITY_COMPATIBILITY_STATUSES,
  P11_IDENTITY_FINGERPRINT_PREFIX,
  P11_IDENTITY_ID_PREFIXES,
  P11_IDENTITY_MAX_TEXT_LENGTH,
  P11_IDENTITY_REGISTRY_CONTRACT_VERSION,
  P11_MAX_CAPABILITIES_PER_SOURCE,
  P11_MAX_IDENTITY_ALIASES,
  P11_MAX_IDENTITY_BATCH,
  P11_MAX_REGISTRY_ENTRIES,
  P11_MAX_SOURCE_EVENT_REFS,
  P11_SOURCE_AVAILABILITY_STATUSES,
  P11_SOURCE_REGISTRATION_LIFECYCLES,
  P11_SOURCE_TRUST_STATUSES,
  P10_WORKFORCE_PLACEHOLDER_LABEL,
  P11IdentityErrorCode,
  asP11CanonicalIdentityFingerprint,
  type P11CanonicalAnalyticalEntityIdentity,
  type P11CanonicalEntityId,
  type P11CanonicalEntityKind,
  type P11CanonicalIdentityAlias,
  type P11CanonicalIdentityFingerprint,
  type P11CanonicalSourceDomain,
  type P11CanonicalSourceRecordRef,
  type P11DomainCollisionResolution,
  type P11IdentityCompatibilityStatus,
  type P11IdentityEntityKind,
  type P11IdentityError,
  type P11IdentityRegistryNonClaims,
  type P11IdentityResult,
  type P11SourceCapabilityDescriptor,
  type P11SourceEventRef,
  type P11SourceRegistrationEntry,
  type P11SourceRegistrationLifecycle,
  type P11SourceRegistrySnapshot,
  type P11SourceSystemIdentity,
  type P11TenantScopedCanonicalRef,
} from './commercialIntelligenceIdentityContracts.ts';
import {
  validateP11AnalyticalTimeMetadata,
  validateP11DefinitionVersionMetadata,
  validateP11Identifier,
  validateP11ProvenanceRecord,
  validateP11SemanticVersionCompatibility,
  validateP11SourceRef,
  validateP11TenantContext,
} from './commercialIntelligenceValidators.ts';
import { AiAuthorityLevel, DomainId } from './constants.ts';
import { DELIVERY_LOCK_SUB_TIER } from './deliveryContracts.ts';
import { FORBIDDEN_PROTOTYPE_KEYS } from './inventoryEvidenceContracts.ts';
import type { TenantId } from './security.ts';
import { isValidIsoUtcTimestamp } from './vanSalesValidators.ts';

const MAX_SCAN_DEPTH = 16;
const MAX_SCAN_NODES = 24_000;
const CONTROL_CHAR_REGEX = /[\u0000-\u001f\u007f]/;
const SAFE_ID_BODY_REGEX = /^[A-Za-z0-9._-]{3,120}$/;
const SAFE_VERSION_REGEX = /^[a-z0-9][a-z0-9._-]{1,40}$/;
const SEMVER_REGEX = /^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/;
const SAFE_KEY_REGEX = /^[A-Za-z0-9][A-Za-z0-9._:-]{2,180}$/;
const CIIFP_REGEX = /^ciifp_[a-f0-9]{16}$/;
const ISO_UTC_PARTS_REGEX =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?Z$/;

const VALID_ID_KINDS: ReadonlySet<string> = new Set(
  Object.keys(P11_IDENTITY_ID_PREFIXES),
);
const VALID_SOURCE_SYSTEMS: ReadonlySet<string> = new Set(P11_SOURCE_SYSTEM_IDS);
const VALID_SOURCE_DOMAINS: ReadonlySet<string> = new Set(
  P11_CANONICAL_SOURCE_DOMAINS,
);
const VALID_AVAILABILITY: ReadonlySet<string> = new Set(
  P11_SOURCE_AVAILABILITY_STATUSES,
);
const VALID_TRUST: ReadonlySet<string> = new Set(P11_SOURCE_TRUST_STATUSES);
const VALID_CAPABILITY: ReadonlySet<string> = new Set(P11_CAPABILITY_STATUSES);
const VALID_LIFECYCLE: ReadonlySet<string> = new Set(
  P11_SOURCE_REGISTRATION_LIFECYCLES,
);
const VALID_COMPATIBILITY: ReadonlySet<string> = new Set(
  P11_IDENTITY_COMPATIBILITY_STATUSES,
);
const VALID_ENTITY_KINDS: ReadonlySet<string> = new Set(
  P11_CANONICAL_ENTITY_KINDS,
);

// ---------------------------------------------------------------------------
// Internal Pure Helpers
// ---------------------------------------------------------------------------

function pushError(
  errors: P11IdentityError[],
  code: P11IdentityErrorCode,
  path: string,
  message: string,
): void {
  errors.push(Object.freeze({ code, path, message }));
}

function finalize<T>(
  value: T,
  errors: readonly P11IdentityError[],
): P11IdentityResult<T> {
  if (errors.length > 0) {
    return Object.freeze({ ok: false, errors: Object.freeze([...errors]) });
  }
  return Object.freeze({ ok: true, value, errors: Object.freeze([] as const) });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isValidText(
  value: unknown,
  maxLen: number = P11_IDENTITY_MAX_TEXT_LENGTH,
): value is string {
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
  errors: P11IdentityError[],
): boolean {
  let visited = 0;
  const active = new Set<object>();

  const walk = (node: unknown, path: string, depth: number): boolean => {
    if (node === null || typeof node !== 'object') return true;
    if (depth > MAX_SCAN_DEPTH) {
      pushError(
        errors,
        P11IdentityErrorCode.HostileInput,
        path,
        `Input exceeds max nesting depth (${MAX_SCAN_DEPTH}).`,
      );
      return false;
    }
    if (active.has(node)) {
      pushError(
        errors,
        P11IdentityErrorCode.HostileInput,
        path,
        'Circular reference detected.',
      );
      return false;
    }
    visited += 1;
    if (visited > MAX_SCAN_NODES) {
      pushError(
        errors,
        P11IdentityErrorCode.LimitExceeded,
        path,
        `Input exceeds max node count (${MAX_SCAN_NODES}).`,
      );
      return false;
    }
    active.add(node);
    try {
      if (Array.isArray(node)) {
        for (let i = 0; i < node.length; i += 1) {
          const desc = Object.getOwnPropertyDescriptor(node, String(i));
          if (desc && (typeof desc.get === 'function' || typeof desc.set === 'function')) {
            pushError(errors, P11IdentityErrorCode.HostileInput, `${path}[${i}]`, 'Accessor property rejected.');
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
            P11IdentityErrorCode.HostileInput,
            `${path}.${key}`,
            `Forbidden prototype key "${key}" rejected.`,
          );
          return false;
        }
        const desc = Object.getOwnPropertyDescriptor(node, key);
        if (desc && (typeof desc.get === 'function' || typeof desc.set === 'function')) {
          pushError(errors, P11IdentityErrorCode.HostileInput, `${path}.${key}`, 'Accessor property rejected.');
          return false;
        }
        let child: unknown;
        try {
          child = (node as Record<string, unknown>)[key];
        } catch {
          pushError(errors, P11IdentityErrorCode.HostileInput, `${path}.${key}`, 'Property getter threw.');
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
// Deterministic Non-Cryptographic Identity Fingerprint (`ciifp_`)
// ---------------------------------------------------------------------------

export function computeP11CanonicalIdentityFingerprint(input: {
  readonly tenantId: string;
  readonly canonicalEntityId: string;
  readonly entityKind: P11CanonicalEntityKind;
  readonly uniquenessKey: string;
  readonly sourceSystemKeyId: string;
  readonly sourceSystem: string;
  readonly sourceRecordId: string;
  readonly externalEntityId: string;
  readonly definitionVersionId: string;
  readonly compatibilityStatus: P11IdentityCompatibilityStatus;
}): P11CanonicalIdentityFingerprint {
  const canonical = [
    P11_IDENTITY_REGISTRY_CONTRACT_VERSION,
    P11_COMMERCIAL_INTELLIGENCE_NAMESPACE,
    input.tenantId,
    input.canonicalEntityId,
    input.entityKind,
    input.uniquenessKey,
    input.sourceSystemKeyId,
    input.sourceSystem,
    input.sourceRecordId,
    input.externalEntityId,
    input.definitionVersionId,
    input.compatibilityStatus,
  ].join('|');
  return asP11CanonicalIdentityFingerprint(
    `${P11_IDENTITY_FINGERPRINT_PREFIX}${fnv1aHex64(canonical)}`,
  );
}

// ---------------------------------------------------------------------------
// 1. Identifier & Collision Resolution Validators
// ---------------------------------------------------------------------------

export function validateP11IdentityIdentifier<TId extends string = string>(
  value: unknown,
  expectedKind: P11IdentityEntityKind,
  path = 'id',
): P11IdentityResult<TId> {
  const errors: P11IdentityError[] = [];
  if (typeof expectedKind !== 'string' || !VALID_ID_KINDS.has(expectedKind)) {
    pushError(errors, P11IdentityErrorCode.InvalidIdentifier, path, `Unknown P11.02 ID kind "${String(expectedKind)}".`);
    return finalize(null as unknown as TId, errors);
  }
  const prefix = P11_IDENTITY_ID_PREFIXES[expectedKind];
  if (typeof value !== 'string' || value.length === 0) {
    pushError(errors, P11IdentityErrorCode.InvalidIdentifier, path, 'Identifier must be a non-empty string.');
  } else if (CONTROL_CHAR_REGEX.test(value) || value.trim() !== value) {
    pushError(errors, P11IdentityErrorCode.InvalidIdentifier, path, 'Identifier must not contain whitespace or control chars.');
  } else if (!value.startsWith(prefix)) {
    pushError(errors, P11IdentityErrorCode.InvalidIdentifier, path, `Identifier for ${expectedKind} must start with "${prefix}".`);
  } else if (!SAFE_ID_BODY_REGEX.test(value.slice(prefix.length))) {
    pushError(errors, P11IdentityErrorCode.InvalidIdentifier, path, `Identifier body after "${prefix}" is invalid.`);
  }
  return finalize(value as TId, errors);
}

export function validateP11DomainCollisionResolution(
  value: unknown,
): P11IdentityResult<P11DomainCollisionResolution> {
  const errors: P11IdentityError[] = [];
  if (!isRecord(value)) {
    pushError(errors, P11IdentityErrorCode.CollisionBoundaryBreach, 'collision', 'Collision resolution record required.');
    return finalize(null as unknown as P11DomainCollisionResolution, errors);
  }
  if (!Object.isFrozen(value)) {
    pushError(errors, P11IdentityErrorCode.CollisionBoundaryBreach, 'collision', 'Collision resolution record must be frozen.');
  }
  if (value.contractVersion !== P11_IDENTITY_REGISTRY_CONTRACT_VERSION) {
    pushError(errors, P11IdentityErrorCode.SchemaVersionIncompatible, 'collision.contractVersion', `Expected "${P11_IDENTITY_REGISTRY_CONTRACT_VERSION}".`);
  }
  if (value.commercialIntelligenceCanonicalKey !== P11_DISAMBIGUATED_DOMAIN_KEY) {
    pushError(errors, P11IdentityErrorCode.InvalidDomainOrNamespace, 'collision.commercialIntelligenceCanonicalKey', `Expected "${P11_DISAMBIGUATED_DOMAIN_KEY}".`);
  }
  if (value.commercialIntelligenceNamespace !== P11_COMMERCIAL_INTELLIGENCE_NAMESPACE) {
    pushError(errors, P11IdentityErrorCode.InvalidDomainOrNamespace, 'collision.commercialIntelligenceNamespace', `Expected "${P11_COMMERCIAL_INTELLIGENCE_NAMESPACE}".`);
  }
  if (value.hostDomainId !== DomainId.CommercialIntelligence) {
    pushError(errors, P11IdentityErrorCode.InvalidDomainOrNamespace, 'collision.hostDomainId', 'Expected DomainId.CommercialIntelligence.');
  }
  if (value.collidingP10PlaceholderDomainLabel !== 'P11') {
    pushError(errors, P11IdentityErrorCode.CollisionBoundaryBreach, 'collision.collidingP10PlaceholderDomainLabel', 'Expected documented colliding P10 label "P11".');
  }
  if (value.disambiguatedExternalWorkforceKey !== P10_WORKFORCE_PLACEHOLDER_LABEL) {
    pushError(errors, P11IdentityErrorCode.CollisionBoundaryBreach, 'collision.disambiguatedExternalWorkforceKey', `Expected "${P10_WORKFORCE_PLACEHOLDER_LABEL}".`);
  }
  if (value.p11ClaimsWorkforceOrEmployeeAuthority !== false) {
    pushError(errors, P11IdentityErrorCode.CollisionBoundaryBreach, 'collision.p11ClaimsWorkforceOrEmployeeAuthority', 'P11 Commercial Intelligence must never claim workforce/employee authority.');
  }
  if (value.p10FilesModified !== false) {
    pushError(errors, P11IdentityErrorCode.OperationalMutationForbidden, 'collision.p10FilesModified', 'P10 files must never be modified by P11.02.');
  }
  return finalize(value as unknown as P11DomainCollisionResolution, errors);
}

// ---------------------------------------------------------------------------
// 2. Source System Identity, Record Ref & Event Ref Validators
// ---------------------------------------------------------------------------

export function validateP11SourceSystemIdentity(
  sys: unknown,
  path = 'sourceSystemIdentity',
): P11IdentityResult<P11SourceSystemIdentity> {
  const errors: P11IdentityError[] = [];
  if (!scanHostileInput(sys, path, errors)) {
    return finalize(null as unknown as P11SourceSystemIdentity, errors);
  }
  if (!isRecord(sys)) {
    pushError(errors, P11IdentityErrorCode.MalformedInput, path, 'Source system identity must be an object.');
    return finalize(null as unknown as P11SourceSystemIdentity, errors);
  }
  const keyRes = validateP11IdentityIdentifier(sys.sourceSystemKeyId, 'p11_source_system_key', `${path}.sourceSystemKeyId`);
  if (!keyRes.ok) errors.push(...keyRes.errors);

  if (sys.namespace !== P11_COMMERCIAL_INTELLIGENCE_NAMESPACE) {
    pushError(errors, P11IdentityErrorCode.InvalidDomainOrNamespace, `${path}.namespace`, `Namespace must be "${P11_COMMERCIAL_INTELLIGENCE_NAMESPACE}".`);
  }
  if (sys.isWorkforcePlaceholder !== false) {
    pushError(errors, P11IdentityErrorCode.CollisionBoundaryBreach, `${path}.isWorkforcePlaceholder`, 'P10 workforce placeholder cannot be registered as a P11 Commercial Intelligence source system.');
  }
  if (sys.p11AccessMode !== 'READ_ONLY_CONSUMER') {
    pushError(errors, P11IdentityErrorCode.OperationalMutationForbidden, `${path}.p11AccessMode`, 'P11 access mode must be READ_ONLY_CONSUMER.');
  }
  if (sys.p11MayMutate !== false) {
    pushError(errors, P11IdentityErrorCode.OperationalMutationForbidden, `${path}.p11MayMutate`, 'P11 must never mutate source domains.');
  }
  if (!isValidText(sys.ownerDomainLabel, 120)) {
    pushError(errors, P11IdentityErrorCode.UnsupportedSourceOwnership, `${path}.ownerDomainLabel`, 'Valid ownerDomainLabel is required.');
  }
  const validDomain = typeof sys.sourceDomain === 'string' && VALID_SOURCE_DOMAINS.has(sys.sourceDomain);
  if (!validDomain) {
    pushError(errors, P11IdentityErrorCode.UnsupportedSourceOwnership, `${path}.sourceDomain`, 'Unsupported sourceDomain.');
  } else {
    const ownership = P11_CANONICAL_SOURCE_DOMAIN_OWNERSHIP[sys.sourceDomain as P11CanonicalSourceDomain];
    if (sys.sourceSystem !== ownership.sourceSystem) {
      pushError(
        errors,
        P11IdentityErrorCode.UnsupportedSourceOwnership,
        `${path}.sourceSystem`,
        `sourceDomain "${sys.sourceDomain}" requires sourceSystem "${ownership.sourceSystem}".`,
      );
    }
    if (sys.isInternalPhaseDomain !== ownership.isInternalPhaseDomain) {
      pushError(
        errors,
        P11IdentityErrorCode.UnsupportedSourceOwnership,
        `${path}.isInternalPhaseDomain`,
        `sourceDomain "${sys.sourceDomain}" requires isInternalPhaseDomain=${String(ownership.isInternalPhaseDomain)}.`,
      );
    }
  }
  if (typeof sys.sourceSystem !== 'string' || !VALID_SOURCE_SYSTEMS.has(sys.sourceSystem)) {
    pushError(errors, P11IdentityErrorCode.UnsupportedSourceOwnership, `${path}.sourceSystem`, 'Unsupported sourceSystem.');
  }
  return finalize(sys as unknown as P11SourceSystemIdentity, errors);
}

export function validateP11CanonicalSourceRecordRef(
  ref: unknown,
  expectedTenantId: TenantId,
  options: { readonly requireVerifiedSource?: boolean; readonly path?: string } = {},
): P11IdentityResult<P11CanonicalSourceRecordRef> {
  const basePath = options.path ?? 'sourceRecordRef';
  const errors: P11IdentityError[] = [];
  if (!scanHostileInput(ref, basePath, errors)) {
    return finalize(null as unknown as P11CanonicalSourceRecordRef, errors);
  }
  if (!isRecord(ref)) {
    pushError(errors, P11IdentityErrorCode.MalformedInput, basePath, 'Canonical source record ref must be an object.');
    return finalize(null as unknown as P11CanonicalSourceRecordRef, errors);
  }
  const srcRes = validateP11SourceRef(ref.sourceRef, expectedTenantId, {
    requireVerifiedSource: options.requireVerifiedSource,
    path: `${basePath}.sourceRef`,
  });
  if (!srcRes.ok) {
    for (const e of srcRes.errors) {
      pushError(
        errors,
        e.code === 'P11_TENANT_MISMATCH'
          ? P11IdentityErrorCode.TenantMismatch
          : e.code === 'P11_UNTRUSTED_TENANT_SOURCE'
            ? P11IdentityErrorCode.UntrustedTenantSource
            : P11IdentityErrorCode.InvalidProvenance,
        e.path,
        e.message,
      );
    }
  }
  const keyRes = validateP11IdentityIdentifier(ref.sourceSystemKeyId, 'p11_source_system_key', `${basePath}.sourceSystemKeyId`);
  if (!keyRes.ok) errors.push(...keyRes.errors);

  if (!isValidText(ref.sourceEntityKind, 120)) {
    pushError(errors, P11IdentityErrorCode.MalformedInput, `${basePath}.sourceEntityKind`, 'sourceEntityKind must be non-empty safe text.');
  }
  if (typeof ref.sourceRecordVersion !== 'string' || !SAFE_VERSION_REGEX.test(ref.sourceRecordVersion)) {
    pushError(errors, P11IdentityErrorCode.SchemaVersionIncompatible, `${basePath}.sourceRecordVersion`, 'Invalid sourceRecordVersion.');
  }
  if (typeof ref.availabilityStatus !== 'string' || !VALID_AVAILABILITY.has(ref.availabilityStatus)) {
    pushError(errors, P11IdentityErrorCode.MissingSource, `${basePath}.availabilityStatus`, 'Invalid availabilityStatus.');
  }
  const effMs = isoUtcToEpochMs(ref.effectiveAtUtc);
  const recMs = isoUtcToEpochMs(ref.recordedAtUtc);
  if (effMs === null) {
    pushError(errors, P11IdentityErrorCode.InvalidTimestamp, `${basePath}.effectiveAtUtc`, 'Invalid effectiveAtUtc.');
  }
  if (recMs === null) {
    pushError(errors, P11IdentityErrorCode.InvalidTimestamp, `${basePath}.recordedAtUtc`, 'Invalid recordedAtUtc.');
  }
  if (effMs !== null && recMs !== null && effMs > recMs) {
    pushError(errors, P11IdentityErrorCode.ContradictoryTemporalOrder, `${basePath}.effectiveAtUtc`, 'effectiveAtUtc cannot exceed recordedAtUtc.');
  }
  return finalize(ref as unknown as P11CanonicalSourceRecordRef, errors);
}

export function validateP11SourceEventRef(
  evt: unknown,
  expectedTenantId: TenantId,
  options: { readonly requireVerifiedSource?: boolean; readonly path?: string } = {},
): P11IdentityResult<P11SourceEventRef> {
  const basePath = options.path ?? 'sourceEventRef';
  const errors: P11IdentityError[] = [];
  if (!scanHostileInput(evt, basePath, errors)) {
    return finalize(null as unknown as P11SourceEventRef, errors);
  }
  if (!isRecord(evt)) {
    pushError(errors, P11IdentityErrorCode.MalformedInput, basePath, 'Source event ref must be an object.');
    return finalize(null as unknown as P11SourceEventRef, errors);
  }
  const idRes = validateP11IdentityIdentifier(evt.sourceEventRefId, 'p11_source_event_ref', `${basePath}.sourceEventRefId`);
  if (!idRes.ok) errors.push(...idRes.errors);

  const keyRes = validateP11IdentityIdentifier(evt.sourceSystemKeyId, 'p11_source_system_key', `${basePath}.sourceSystemKeyId`);
  if (!keyRes.ok) errors.push(...keyRes.errors);

  if (!isSafeTenantId(evt.tenantId)) {
    pushError(errors, P11IdentityErrorCode.MissingTenantContext, `${basePath}.tenantId`, 'Missing or invalid tenantId.');
  } else if (evt.tenantId !== expectedTenantId) {
    pushError(errors, P11IdentityErrorCode.TenantMismatch, `${basePath}.tenantId`, 'Cross-tenant event reference rejected.');
  }
  if (evt.tenantSource !== 'auth_token' && evt.tenantSource !== 'header_unverified') {
    pushError(errors, P11IdentityErrorCode.UntrustedTenantSource, `${basePath}.tenantSource`, 'Invalid tenantSource.');
  } else if (options.requireVerifiedSource && evt.tenantSource !== 'auth_token') {
    pushError(errors, P11IdentityErrorCode.UntrustedTenantSource, `${basePath}.tenantSource`, 'Verified auth_token source required.');
  }
  if (typeof evt.sourceDomain !== 'string' || !VALID_SOURCE_DOMAINS.has(evt.sourceDomain)) {
    pushError(errors, P11IdentityErrorCode.UnsupportedSourceOwnership, `${basePath}.sourceDomain`, 'Unsupported sourceDomain.');
  } else {
    const ownership = P11_CANONICAL_SOURCE_DOMAIN_OWNERSHIP[evt.sourceDomain as P11CanonicalSourceDomain];
    if (evt.sourceSystem !== ownership.sourceSystem) {
      pushError(errors, P11IdentityErrorCode.UnsupportedSourceOwnership, `${basePath}.sourceSystem`, 'sourceSystem does not match sourceDomain ownership.');
    }
  }
  if (!isValidText(evt.externalEventId, 160)) {
    pushError(errors, P11IdentityErrorCode.InvalidIdentifier, `${basePath}.externalEventId`, 'Invalid externalEventId.');
  }
  if (typeof evt.eventNamespace !== 'string' || !SAFE_KEY_REGEX.test(evt.eventNamespace)) {
    pushError(errors, P11IdentityErrorCode.InvalidDomainOrNamespace, `${basePath}.eventNamespace`, 'Invalid eventNamespace.');
  }
  if (typeof evt.eventName !== 'string' || !SAFE_KEY_REGEX.test(evt.eventName)) {
    pushError(errors, P11IdentityErrorCode.MalformedInput, `${basePath}.eventName`, 'Invalid eventName.');
  }
  if (typeof evt.eventContractVersion !== 'string' || !SAFE_VERSION_REGEX.test(evt.eventContractVersion)) {
    pushError(errors, P11IdentityErrorCode.SchemaVersionIncompatible, `${basePath}.eventContractVersion`, 'Invalid eventContractVersion.');
  }
  const occMs = isoUtcToEpochMs(evt.occurredAtUtc);
  const recMs = isoUtcToEpochMs(evt.recordedAtUtc);
  if (occMs === null) {
    pushError(errors, P11IdentityErrorCode.InvalidTimestamp, `${basePath}.occurredAtUtc`, 'Invalid occurredAtUtc.');
  }
  if (recMs === null) {
    pushError(errors, P11IdentityErrorCode.InvalidTimestamp, `${basePath}.recordedAtUtc`, 'Invalid recordedAtUtc.');
  }
  if (occMs !== null && recMs !== null && occMs > recMs) {
    pushError(errors, P11IdentityErrorCode.ContradictoryTemporalOrder, `${basePath}.occurredAtUtc`, 'occurredAtUtc cannot exceed recordedAtUtc.');
  }
  if (evt.causationRefId !== null) {
    const causRes = validateP11IdentityIdentifier(evt.causationRefId, 'p11_source_event_ref', `${basePath}.causationRefId`);
    if (!causRes.ok) errors.push(...causRes.errors);
    if (idRes.ok && evt.causationRefId === idRes.value) {
      pushError(errors, P11IdentityErrorCode.ConflictingSourceIdentity, `${basePath}.causationRefId`, 'Event cannot cause itself.');
    }
  }
  if (evt.correlationId !== null && !isValidText(evt.correlationId, 160)) {
    pushError(errors, P11IdentityErrorCode.InvalidIdentifier, `${basePath}.correlationId`, 'Invalid correlationId.');
  }
  if (typeof evt.availabilityStatus !== 'string' || !VALID_AVAILABILITY.has(evt.availabilityStatus)) {
    pushError(errors, P11IdentityErrorCode.MissingSource, `${basePath}.availabilityStatus`, 'Invalid availabilityStatus.');
  }
  if (evt.p11MayMutate !== false) {
    pushError(errors, P11IdentityErrorCode.OperationalMutationForbidden, `${basePath}.p11MayMutate`, 'Source event references are strictly read-only.');
  }
  return finalize(evt as unknown as P11SourceEventRef, errors);
}

// ---------------------------------------------------------------------------
// 3. Tenant-Scoped Canonical Ref, Alias & Full Entity Identity Validators
// ---------------------------------------------------------------------------

export function validateP11TenantScopedCanonicalRef(
  ref: unknown,
  expectedTenantId: TenantId,
  options: { readonly requireVerifiedSource?: boolean; readonly path?: string } = {},
): P11IdentityResult<P11TenantScopedCanonicalRef> {
  const basePath = options.path ?? 'canonicalRef';
  const errors: P11IdentityError[] = [];
  if (!scanHostileInput(ref, basePath, errors)) {
    return finalize(null as unknown as P11TenantScopedCanonicalRef, errors);
  }
  if (!isRecord(ref)) {
    pushError(errors, P11IdentityErrorCode.MalformedInput, basePath, 'Canonical ref must be an object.');
    return finalize(null as unknown as P11TenantScopedCanonicalRef, errors);
  }
  if (!isSafeTenantId(ref.tenantId)) {
    pushError(errors, P11IdentityErrorCode.MissingTenantContext, `${basePath}.tenantId`, 'Missing or invalid tenantId.');
  } else if (ref.tenantId !== expectedTenantId) {
    pushError(errors, P11IdentityErrorCode.TenantMismatch, `${basePath}.tenantId`, 'Cross-tenant canonical ref rejected.');
  }
  if (ref.tenantSource !== 'auth_token' && ref.tenantSource !== 'header_unverified') {
    pushError(errors, P11IdentityErrorCode.UntrustedTenantSource, `${basePath}.tenantSource`, 'Invalid tenantSource.');
  } else if (options.requireVerifiedSource && ref.tenantSource !== 'auth_token') {
    pushError(errors, P11IdentityErrorCode.UntrustedTenantSource, `${basePath}.tenantSource`, 'Verified auth_token source required.');
  }
  if (ref.namespace !== P11_COMMERCIAL_INTELLIGENCE_NAMESPACE) {
    pushError(errors, P11IdentityErrorCode.InvalidDomainOrNamespace, `${basePath}.namespace`, `Expected "${P11_COMMERCIAL_INTELLIGENCE_NAMESPACE}".`);
  }
  if (typeof ref.entityKind !== 'string' || !VALID_ENTITY_KINDS.has(ref.entityKind)) {
    pushError(errors, P11IdentityErrorCode.InvalidIdentifier, `${basePath}.entityKind`, 'Unsupported canonical entityKind.');
  }
  const idRes = validateP11IdentityIdentifier<P11CanonicalEntityId>(ref.canonicalEntityId, 'p11_canonical_entity', `${basePath}.canonicalEntityId`);
  if (!idRes.ok) errors.push(...idRes.errors);

  return finalize(ref as unknown as P11TenantScopedCanonicalRef, errors);
}

function validateAlias(
  alias: unknown,
  path: string,
): P11IdentityResult<P11CanonicalIdentityAlias> {
  const errors: P11IdentityError[] = [];
  if (!isRecord(alias)) {
    pushError(errors, P11IdentityErrorCode.MalformedInput, path, 'Alias must be an object.');
    return finalize(null as unknown as P11CanonicalIdentityAlias, errors);
  }
  const keyRes = validateP11IdentityIdentifier(alias.sourceSystemKeyId, 'p11_source_system_key', `${path}.sourceSystemKeyId`);
  if (!keyRes.ok) errors.push(...keyRes.errors);

  if (typeof alias.sourceSystem !== 'string' || !VALID_SOURCE_SYSTEMS.has(alias.sourceSystem)) {
    pushError(errors, P11IdentityErrorCode.UnsupportedSourceOwnership, `${path}.sourceSystem`, 'Unsupported sourceSystem.');
  }
  const srcIdRes = validateP11Identifier<P11SourceRecordId>(alias.sourceRecordId, 'p11_source_record', `${path}.sourceRecordId`);
  if (!srcIdRes.ok) {
    pushError(errors, P11IdentityErrorCode.InvalidIdentifier, `${path}.sourceRecordId`, 'Invalid alias sourceRecordId.');
  }
  if (!isValidText(alias.externalEntityId, 160)) {
    pushError(errors, P11IdentityErrorCode.InvalidIdentifier, `${path}.externalEntityId`, 'Invalid alias externalEntityId.');
  }
  if (typeof alias.isPrimary !== 'boolean') {
    pushError(errors, P11IdentityErrorCode.MalformedInput, `${path}.isPrimary`, 'isPrimary must be boolean.');
  }
  const fromMs = isoUtcToEpochMs(alias.effectiveFromUtc);
  const toMs = alias.effectiveToUtc === null ? null : isoUtcToEpochMs(alias.effectiveToUtc);
  if (fromMs === null) {
    pushError(errors, P11IdentityErrorCode.InvalidTimestamp, `${path}.effectiveFromUtc`, 'Invalid effectiveFromUtc.');
  }
  if (alias.effectiveToUtc !== null && toMs === null) {
    pushError(errors, P11IdentityErrorCode.InvalidTimestamp, `${path}.effectiveToUtc`, 'Invalid effectiveToUtc.');
  }
  if (fromMs !== null && toMs !== null && toMs <= fromMs) {
    pushError(errors, P11IdentityErrorCode.ContradictoryTemporalOrder, `${path}.effectiveToUtc`, 'effectiveToUtc must exceed effectiveFromUtc.');
  }
  return finalize(alias as unknown as P11CanonicalIdentityAlias, errors);
}

export function validateP11CanonicalAnalyticalEntityIdentity(
  entity: unknown,
  expectedTenantId: TenantId,
  options: { readonly requireVerifiedSource?: boolean; readonly path?: string } = {},
): P11IdentityResult<P11CanonicalAnalyticalEntityIdentity> {
  const basePath = options.path ?? 'identity';
  const errors: P11IdentityError[] = [];
  if (!scanHostileInput(entity, basePath, errors)) {
    return finalize(null as unknown as P11CanonicalAnalyticalEntityIdentity, errors);
  }
  if (!isRecord(entity)) {
    pushError(errors, P11IdentityErrorCode.MalformedInput, basePath, 'Canonical analytical entity identity must be an object.');
    return finalize(null as unknown as P11CanonicalAnalyticalEntityIdentity, errors);
  }
  if (entity.contractVersion !== P11_IDENTITY_REGISTRY_CONTRACT_VERSION) {
    pushError(errors, P11IdentityErrorCode.SchemaVersionIncompatible, `${basePath}.contractVersion`, `Expected "${P11_IDENTITY_REGISTRY_CONTRACT_VERSION}".`);
  }
  if (entity.mutatesOperationalRecords !== false) {
    pushError(errors, P11IdentityErrorCode.OperationalMutationForbidden, `${basePath}.mutatesOperationalRecords`, 'Canonical identity must never mutate operational records.');
  }
  if (typeof entity.uniquenessKey !== 'string' || !SAFE_KEY_REGEX.test(entity.uniquenessKey)) {
    pushError(errors, P11IdentityErrorCode.InvalidIdentifier, `${basePath}.uniquenessKey`, 'Invalid uniquenessKey.');
  }
  if (typeof entity.compatibilityStatus !== 'string' || !VALID_COMPATIBILITY.has(entity.compatibilityStatus)) {
    pushError(errors, P11IdentityErrorCode.SchemaVersionIncompatible, `${basePath}.compatibilityStatus`, 'Invalid compatibilityStatus.');
  }

  const tcRes = validateP11TenantContext(entity.tenantContext, options);
  if (!tcRes.ok) {
    for (const e of tcRes.errors) {
      pushError(errors, P11IdentityErrorCode.MissingTenantContext, `${basePath}.${e.path}`, e.message);
    }
  } else if (tcRes.value.tenantId !== expectedTenantId) {
    pushError(errors, P11IdentityErrorCode.TenantMismatch, `${basePath}.tenantContext.tenantId`, 'Tenant context mismatch.');
  }

  const refRes = validateP11TenantScopedCanonicalRef(entity.canonicalRef, expectedTenantId, {
    ...options,
    path: `${basePath}.canonicalRef`,
  });
  if (!refRes.ok) errors.push(...refRes.errors);

  const srcRes = validateP11CanonicalSourceRecordRef(entity.sourceRecordRef, expectedTenantId, {
    ...options,
    path: `${basePath}.sourceRecordRef`,
  });
  if (!srcRes.ok) errors.push(...srcRes.errors);

  const provRes = validateP11ProvenanceRecord(entity.provenance, expectedTenantId, {
    ...options,
    path: `${basePath}.provenance`,
  });
  if (!provRes.ok) {
    for (const e of provRes.errors) {
      pushError(
        errors,
        e.code === 'P11_TENANT_MISMATCH'
          ? P11IdentityErrorCode.TenantMismatch
          : P11IdentityErrorCode.InvalidProvenance,
        e.path,
        e.message,
      );
    }
  }

  const verRes = validateP11DefinitionVersionMetadata(entity.definitionVersion, expectedTenantId, `${basePath}.definitionVersion`);
  if (!verRes.ok) {
    for (const e of verRes.errors) {
      pushError(
        errors,
        e.code === 'P11_TENANT_MISMATCH'
          ? P11IdentityErrorCode.TenantMismatch
          : P11IdentityErrorCode.SchemaVersionIncompatible,
        e.path,
        e.message,
      );
    }
  }

  const timeRes = validateP11AnalyticalTimeMetadata(entity.time, `${basePath}.time`);
  if (!timeRes.ok) {
    for (const e of timeRes.errors) {
      pushError(errors, P11IdentityErrorCode.ContradictoryTemporalOrder, e.path, e.message);
    }
  }

  // Source events
  if (!Array.isArray(entity.sourceEventRefs)) {
    pushError(errors, P11IdentityErrorCode.MalformedInput, `${basePath}.sourceEventRefs`, 'sourceEventRefs must be an array.');
  } else if (entity.sourceEventRefs.length > P11_MAX_SOURCE_EVENT_REFS) {
    pushError(errors, P11IdentityErrorCode.LimitExceeded, `${basePath}.sourceEventRefs`, `Exceeded max sourceEventRefs (${P11_MAX_SOURCE_EVENT_REFS}).`);
  } else {
    const seenEvents = new Set<string>();
    for (let i = 0; i < entity.sourceEventRefs.length; i += 1) {
      const evtRes = validateP11SourceEventRef(entity.sourceEventRefs[i], expectedTenantId, {
        ...options,
        path: `${basePath}.sourceEventRefs[${i}]`,
      });
      if (!evtRes.ok) {
        errors.push(...evtRes.errors);
        continue;
      }
      if (seenEvents.has(evtRes.value.sourceEventRefId)) {
        pushError(errors, P11IdentityErrorCode.DuplicateIdentifier, `${basePath}.sourceEventRefs[${i}].sourceEventRefId`, 'Duplicate sourceEventRefId.');
      } else {
        seenEvents.add(evtRes.value.sourceEventRefId);
      }
    }
  }

  // Aliases
  if (!Array.isArray(entity.aliases)) {
    pushError(errors, P11IdentityErrorCode.MalformedInput, `${basePath}.aliases`, 'aliases must be an array.');
  } else if (entity.aliases.length > P11_MAX_IDENTITY_ALIASES) {
    pushError(errors, P11IdentityErrorCode.LimitExceeded, `${basePath}.aliases`, `Exceeded max aliases (${P11_MAX_IDENTITY_ALIASES}).`);
  } else {
    const seenAliasKeys = new Set<string>();
    let primaryCount = 0;
    for (let i = 0; i < entity.aliases.length; i += 1) {
      const aRes = validateAlias(entity.aliases[i], `${basePath}.aliases[${i}]`);
      if (!aRes.ok) {
        errors.push(...aRes.errors);
        continue;
      }
      const key = `${aRes.value.sourceSystem}|${aRes.value.sourceRecordId}|${aRes.value.externalEntityId}`;
      if (seenAliasKeys.has(key)) {
        pushError(errors, P11IdentityErrorCode.DuplicateIdentifier, `${basePath}.aliases[${i}]`, 'Duplicate alias binding.');
      } else {
        seenAliasKeys.add(key);
      }
      if (aRes.value.isPrimary) primaryCount += 1;
    }
    if (primaryCount > 1) {
      pushError(errors, P11IdentityErrorCode.ConflictingSourceIdentity, `${basePath}.aliases`, 'At most one primary alias is permitted per canonical entity.');
    }
  }

  // Fingerprint check
  if (typeof entity.identityFingerprint !== 'string' || !CIIFP_REGEX.test(entity.identityFingerprint)) {
    pushError(errors, P11IdentityErrorCode.FingerprintMismatch, `${basePath}.identityFingerprint`, 'Expected ciifp_<16-hex> fingerprint.');
  } else if (errors.length === 0 && tcRes.ok && refRes.ok && srcRes.ok && verRes.ok) {
    const expectedFp = computeP11CanonicalIdentityFingerprint({
      tenantId: tcRes.value.tenantId,
      canonicalEntityId: refRes.value.canonicalEntityId,
      entityKind: refRes.value.entityKind,
      uniquenessKey: entity.uniquenessKey as string,
      sourceSystemKeyId: srcRes.value.sourceSystemKeyId,
      sourceSystem: srcRes.value.sourceRef.sourceSystem,
      sourceRecordId: srcRes.value.sourceRef.sourceRecordId,
      externalEntityId: srcRes.value.sourceRef.externalEntityId,
      definitionVersionId: verRes.value.definitionVersionId,
      compatibilityStatus: entity.compatibilityStatus as P11IdentityCompatibilityStatus,
    });
    if (entity.identityFingerprint !== expectedFp) {
      pushError(errors, P11IdentityErrorCode.FingerprintMismatch, `${basePath}.identityFingerprint`, 'Canonical identity fingerprint mismatch.');
    }
  }

  return finalize(entity as unknown as P11CanonicalAnalyticalEntityIdentity, errors);
}

export function validateP11CanonicalIdentityUniquenessSet(
  entities: unknown,
  expectedTenantId: TenantId,
  options: { readonly requireVerifiedSource?: boolean } = {},
): P11IdentityResult<readonly P11CanonicalAnalyticalEntityIdentity[]> {
  const errors: P11IdentityError[] = [];
  if (!Array.isArray(entities)) {
    pushError(errors, P11IdentityErrorCode.MalformedInput, 'entities', 'entities must be an array.');
    return finalize([], errors);
  }
  if (entities.length > P11_MAX_IDENTITY_BATCH) {
    pushError(errors, P11IdentityErrorCode.LimitExceeded, 'entities', `Exceeded max identity batch (${P11_MAX_IDENTITY_BATCH}).`);
    return finalize([], errors);
  }
  const seenIds = new Set<string>();
  const seenKeys = new Set<string>();
  const sourceRecordOwner = new Map<string, string>();
  const externalEntityOwner = new Map<string, string>();

  for (let i = 0; i < entities.length; i += 1) {
    const res = validateP11CanonicalAnalyticalEntityIdentity(entities[i], expectedTenantId, {
      ...options,
      path: `entities[${i}]`,
    });
    if (!res.ok) {
      errors.push(...res.errors);
      continue;
    }
    const e = res.value;
    const cid = e.canonicalRef.canonicalEntityId;
    if (seenIds.has(cid)) {
      pushError(errors, P11IdentityErrorCode.DuplicateIdentifier, `entities[${i}].canonicalRef.canonicalEntityId`, `Duplicate canonicalEntityId "${cid}".`);
    } else {
      seenIds.add(cid);
    }
    if (seenKeys.has(e.uniquenessKey)) {
      pushError(errors, P11IdentityErrorCode.DuplicateIdentifier, `entities[${i}].uniquenessKey`, `Duplicate uniquenessKey "${e.uniquenessKey}".`);
    } else {
      seenKeys.add(e.uniquenessKey);
    }
    const srcKey = `${e.sourceRecordRef.sourceRef.sourceSystem}|${e.sourceRecordRef.sourceRef.sourceRecordId}`;
    const prevSrcOwner = sourceRecordOwner.get(srcKey);
    if (prevSrcOwner && prevSrcOwner !== cid) {
      pushError(errors, P11IdentityErrorCode.ConflictingSourceIdentity, `entities[${i}].sourceRecordRef`, `Source record "${srcKey}" already mapped to "${prevSrcOwner}".`);
    } else {
      sourceRecordOwner.set(srcKey, cid);
    }
    const extKey = `${e.sourceRecordRef.sourceRef.sourceSystem}|${e.sourceRecordRef.sourceRef.externalEntityId}`;
    const prevExtOwner = externalEntityOwner.get(extKey);
    if (prevExtOwner && prevExtOwner !== cid) {
      pushError(errors, P11IdentityErrorCode.ConflictingSourceIdentity, `entities[${i}].sourceRecordRef.sourceRef.externalEntityId`, `External entity "${extKey}" already mapped to "${prevExtOwner}".`);
    } else {
      externalEntityOwner.set(extKey, cid);
    }
  }
  return finalize(Object.freeze([...entities] as P11CanonicalAnalyticalEntityIdentity[]), errors);
}

// ---------------------------------------------------------------------------
// 4. Source Registry, Capability, Lifecycle & Compatibility Validators
// ---------------------------------------------------------------------------

export function validateP11SourceCapabilityDescriptor(
  cap: unknown,
  path = 'capability',
): P11IdentityResult<P11SourceCapabilityDescriptor> {
  const errors: P11IdentityError[] = [];
  if (!isRecord(cap)) {
    pushError(errors, P11IdentityErrorCode.MalformedInput, path, 'Capability descriptor must be an object.');
    return finalize(null as unknown as P11SourceCapabilityDescriptor, errors);
  }
  const idRes = validateP11IdentityIdentifier(cap.capabilityId, 'p11_source_capability', `${path}.capabilityId`);
  if (!idRes.ok) errors.push(...idRes.errors);

  if (typeof cap.capabilityKey !== 'string' || !SAFE_KEY_REGEX.test(cap.capabilityKey)) {
    pushError(errors, P11IdentityErrorCode.InvalidIdentifier, `${path}.capabilityKey`, 'Invalid capabilityKey.');
  }
  if (typeof cap.capabilityStatus !== 'string' || !VALID_CAPABILITY.has(cap.capabilityStatus)) {
    pushError(errors, P11IdentityErrorCode.UnavailableCapability, `${path}.capabilityStatus`, 'Invalid capabilityStatus.');
  }
  if (typeof cap.requiresExternalDependency !== 'boolean') {
    pushError(errors, P11IdentityErrorCode.MalformedInput, `${path}.requiresExternalDependency`, 'requiresExternalDependency must be boolean.');
  }
  if (cap.fabricated !== false) {
    pushError(errors, P11IdentityErrorCode.FabricatedCapability, `${path}.fabricated`, 'Missing or unsupported capabilities must never be fabricated.');
  }
  const status = cap.capabilityStatus;
  if (status === 'AVAILABLE' || status === 'PARTIAL') {
    if (typeof cap.contractVersion !== 'string' || !SAFE_VERSION_REGEX.test(cap.contractVersion)) {
      pushError(errors, P11IdentityErrorCode.FabricatedCapability, `${path}.contractVersion`, 'AVAILABLE/PARTIAL capability requires a valid contractVersion.');
    }
    if (cap.missingReason !== null && !isValidText(cap.missingReason)) {
      pushError(errors, P11IdentityErrorCode.MalformedInput, `${path}.missingReason`, 'missingReason must be null or valid safe text.');
    }
  } else if (
    status === 'UNAVAILABLE' ||
    status === 'UNSUPPORTED' ||
    status === 'NOT_IMPLEMENTED' ||
    status === 'UNKNOWN'
  ) {
    if (!isValidText(cap.missingReason)) {
      pushError(errors, P11IdentityErrorCode.UnavailableCapability, `${path}.missingReason`, `Explicit missingReason is required when capabilityStatus is "${status}".`);
    }
    if (cap.contractVersion !== null && (typeof cap.contractVersion !== 'string' || !SAFE_VERSION_REGEX.test(cap.contractVersion))) {
      pushError(errors, P11IdentityErrorCode.SchemaVersionIncompatible, `${path}.contractVersion`, 'contractVersion must be null or valid version string.');
    }
  }
  return finalize(cap as unknown as P11SourceCapabilityDescriptor, errors);
}

export function validateP11RegistrationLifecycleTransition(
  from: unknown,
  to: unknown,
  path = 'lifecycleStatus',
): P11IdentityResult<{ readonly from: P11SourceRegistrationLifecycle; readonly to: P11SourceRegistrationLifecycle }> {
  const errors: P11IdentityError[] = [];
  if (typeof from !== 'string' || !VALID_LIFECYCLE.has(from)) {
    pushError(errors, P11IdentityErrorCode.InvalidLifecycleTransition, `${path}.from`, 'Invalid source lifecycle state.');
  }
  if (typeof to !== 'string' || !VALID_LIFECYCLE.has(to)) {
    pushError(errors, P11IdentityErrorCode.InvalidLifecycleTransition, `${path}.to`, 'Invalid target lifecycle state.');
  }
  if (errors.length === 0) {
    const allowed = P11_ALLOWED_REGISTRATION_TRANSITIONS[from as P11SourceRegistrationLifecycle];
    if (!allowed.includes(to as P11SourceRegistrationLifecycle)) {
      pushError(
        errors,
        P11IdentityErrorCode.InvalidLifecycleTransition,
        path,
        `Lifecycle transition "${from}" -> "${to}" is not permitted.`,
      );
    }
  }
  return finalize(
    { from: from as P11SourceRegistrationLifecycle, to: to as P11SourceRegistrationLifecycle },
    errors,
  );
}

export function validateP11SourceSchemaCompatibility(
  minCompatibleVersion: string,
  schemaVersion: string,
  actualSchemaVersion?: string,
  path = 'schemaVersion',
): P11IdentityResult<{ readonly compatible: true }> {
  const errors: P11IdentityError[] = [];
  if (!SEMVER_REGEX.test(minCompatibleVersion) || !SEMVER_REGEX.test(schemaVersion)) {
    pushError(errors, P11IdentityErrorCode.SchemaVersionIncompatible, path, 'Schema versions must be strict semver "MAJOR.MINOR.PATCH".');
    return finalize(null as unknown as { readonly compatible: true }, errors);
  }
  const baseRes = validateP11SemanticVersionCompatibility(minCompatibleVersion, schemaVersion);
  if (!baseRes.ok) {
    pushError(errors, P11IdentityErrorCode.SchemaVersionIncompatible, path, `schemaVersion "${schemaVersion}" is incompatible with minCompatibleVersion "${minCompatibleVersion}".`);
  }
  if (actualSchemaVersion !== undefined) {
    if (!SEMVER_REGEX.test(actualSchemaVersion)) {
      pushError(errors, P11IdentityErrorCode.SchemaVersionIncompatible, path, 'actualSchemaVersion must be strict semver.');
    } else {
      const actualRes = validateP11SemanticVersionCompatibility(minCompatibleVersion, actualSchemaVersion);
      if (!actualRes.ok) {
        pushError(errors, P11IdentityErrorCode.SchemaVersionIncompatible, path, `actualSchemaVersion "${actualSchemaVersion}" is incompatible with minCompatibleVersion "${minCompatibleVersion}".`);
      }
    }
  }
  return finalize(Object.freeze({ compatible: true as const }), errors);
}

export function validateP11SourceRegistrationEntry(
  entry: unknown,
  expectedTenantId: TenantId,
  options: { readonly requireVerifiedSource?: boolean; readonly path?: string } = {},
): P11IdentityResult<P11SourceRegistrationEntry> {
  const basePath = options.path ?? 'registration';
  const errors: P11IdentityError[] = [];
  if (!scanHostileInput(entry, basePath, errors)) {
    return finalize(null as unknown as P11SourceRegistrationEntry, errors);
  }
  if (!isRecord(entry)) {
    pushError(errors, P11IdentityErrorCode.MalformedInput, basePath, 'Source registration entry must be an object.');
    return finalize(null as unknown as P11SourceRegistrationEntry, errors);
  }
  if (entry.contractVersion !== P11_IDENTITY_REGISTRY_CONTRACT_VERSION) {
    pushError(errors, P11IdentityErrorCode.SchemaVersionIncompatible, `${basePath}.contractVersion`, `Expected "${P11_IDENTITY_REGISTRY_CONTRACT_VERSION}".`);
  }
  const regIdRes = validateP11IdentityIdentifier(entry.registrationId, 'p11_source_registration', `${basePath}.registrationId`);
  if (!regIdRes.ok) errors.push(...regIdRes.errors);

  const tcRes = validateP11TenantContext(entry.tenantContext, options);
  if (!tcRes.ok) {
    for (const e of tcRes.errors) {
      pushError(errors, P11IdentityErrorCode.MissingTenantContext, `${basePath}.${e.path}`, e.message);
    }
  } else if (tcRes.value.tenantId !== expectedTenantId) {
    pushError(errors, P11IdentityErrorCode.TenantMismatch, `${basePath}.tenantContext.tenantId`, 'Registration tenant mismatch.');
  }

  const sysRes = validateP11SourceSystemIdentity(entry.sourceSystemIdentity, `${basePath}.sourceSystemIdentity`);
  if (!sysRes.ok) errors.push(...sysRes.errors);

  if (typeof entry.sourceContractVersion !== 'string' || !SAFE_VERSION_REGEX.test(entry.sourceContractVersion)) {
    pushError(errors, P11IdentityErrorCode.SchemaVersionIncompatible, `${basePath}.sourceContractVersion`, 'Invalid sourceContractVersion.');
  } else if (sysRes.ok) {
    const ownership = P11_CANONICAL_SOURCE_DOMAIN_OWNERSHIP[sysRes.value.sourceDomain];
    if (
      ownership.isInternalPhaseDomain &&
      !ownership.supportedContractVersions.includes(entry.sourceContractVersion)
    ) {
      pushError(
        errors,
        P11IdentityErrorCode.SchemaVersionIncompatible,
        `${basePath}.sourceContractVersion`,
        `Unsupported contract version "${entry.sourceContractVersion}" for ${sysRes.value.sourceDomain}.`,
      );
    }
  }

  const schemaRes = validateP11SourceSchemaCompatibility(
    String(entry.minCompatibleVersion ?? ''),
    String(entry.schemaVersion ?? ''),
    undefined,
    `${basePath}.schemaVersion`,
  );
  if (!schemaRes.ok) errors.push(...schemaRes.errors);

  if (typeof entry.availabilityStatus !== 'string' || !VALID_AVAILABILITY.has(entry.availabilityStatus)) {
    pushError(errors, P11IdentityErrorCode.MissingSource, `${basePath}.availabilityStatus`, 'Invalid availabilityStatus.');
  }
  if (typeof entry.trustStatus !== 'string' || !VALID_TRUST.has(entry.trustStatus)) {
    pushError(errors, P11IdentityErrorCode.UnsupportedSourceOwnership, `${basePath}.trustStatus`, 'Invalid trustStatus.');
  }
  if (typeof entry.lifecycleStatus !== 'string' || !VALID_LIFECYCLE.has(entry.lifecycleStatus)) {
    pushError(errors, P11IdentityErrorCode.InvalidLifecycleTransition, `${basePath}.lifecycleStatus`, 'Invalid lifecycleStatus.');
  }

  if (entry.availabilityStatus === 'MISSING') {
    if (entry.lifecycleStatus === 'ACTIVE') {
      pushError(errors, P11IdentityErrorCode.MissingSource, `${basePath}.lifecycleStatus`, 'MISSING source cannot be ACTIVE.');
    }
    if (entry.trustStatus === 'TRUSTED_AUTHORITATIVE') {
      pushError(errors, P11IdentityErrorCode.MissingSource, `${basePath}.trustStatus`, 'MISSING source cannot be TRUSTED_AUTHORITATIVE.');
    }
  }
  if (entry.availabilityStatus === 'UNAVAILABLE' && entry.lifecycleStatus === 'ACTIVE') {
    pushError(errors, P11IdentityErrorCode.UnavailableCapability, `${basePath}.lifecycleStatus`, 'UNAVAILABLE source cannot claim ACTIVE lifecycle.');
  }
  if (sysRes.ok && sysRes.value.sourceDomain === 'EXTERNAL_APPROVED' && entry.trustStatus === 'TRUSTED_AUTHORITATIVE') {
    pushError(errors, P11IdentityErrorCode.UnsupportedSourceOwnership, `${basePath}.trustStatus`, 'EXTERNAL_APPROVED source cannot claim TRUSTED_AUTHORITATIVE status.');
  }

  if (entry.p11MayMutateSource !== false) {
    pushError(errors, P11IdentityErrorCode.OperationalMutationForbidden, `${basePath}.p11MayMutateSource`, 'Source registry entries must be strictly read-only.');
  }
  if (entry.usesDeterministicNonCryptoFingerprint !== true) {
    pushError(errors, P11IdentityErrorCode.NonClaimBreach, `${basePath}.usesDeterministicNonCryptoFingerprint`, 'Must remain true.');
  }

  // Timestamps & revisions
  const regMs = isoUtcToEpochMs(entry.registeredAtUtc);
  const fromMs = isoUtcToEpochMs(entry.effectiveFromUtc);
  const toMs = entry.effectiveToUtc === null ? null : isoUtcToEpochMs(entry.effectiveToUtc);
  if (regMs === null) pushError(errors, P11IdentityErrorCode.InvalidTimestamp, `${basePath}.registeredAtUtc`, 'Invalid registeredAtUtc.');
  if (fromMs === null) pushError(errors, P11IdentityErrorCode.InvalidTimestamp, `${basePath}.effectiveFromUtc`, 'Invalid effectiveFromUtc.');
  if (entry.effectiveToUtc !== null && toMs === null) pushError(errors, P11IdentityErrorCode.InvalidTimestamp, `${basePath}.effectiveToUtc`, 'Invalid effectiveToUtc.');
  if (fromMs !== null && toMs !== null && toMs <= fromMs) {
    pushError(errors, P11IdentityErrorCode.ContradictoryTemporalOrder, `${basePath}.effectiveToUtc`, 'effectiveToUtc must exceed effectiveFromUtc.');
  }

  if (typeof entry.revisionNumber !== 'number' || !Number.isInteger(entry.revisionNumber) || entry.revisionNumber < 1) {
    pushError(errors, P11IdentityErrorCode.SchemaVersionIncompatible, `${basePath}.revisionNumber`, 'revisionNumber must be a positive integer.');
  } else {
    if (entry.revisionNumber === 1 && entry.supersedesRegistrationId !== null) {
      pushError(errors, P11IdentityErrorCode.SchemaVersionIncompatible, `${basePath}.supersedesRegistrationId`, 'Revision 1 cannot supersede a prior registration.');
    }
    if (entry.revisionNumber > 1 && entry.supersedesRegistrationId === null) {
      pushError(errors, P11IdentityErrorCode.SchemaVersionIncompatible, `${basePath}.supersedesRegistrationId`, 'Revisions > 1 require supersedesRegistrationId.');
    }
  }
  if (entry.supersedesRegistrationId !== null) {
    const supRes = validateP11IdentityIdentifier(entry.supersedesRegistrationId, 'p11_source_registration', `${basePath}.supersedesRegistrationId`);
    if (!supRes.ok) errors.push(...supRes.errors);
    if (regIdRes.ok && entry.supersedesRegistrationId === regIdRes.value) {
      pushError(errors, P11IdentityErrorCode.ConflictingSourceIdentity, `${basePath}.supersedesRegistrationId`, 'Registration cannot supersede itself.');
    }
  }

  // Capabilities
  if (!Array.isArray(entry.capabilities)) {
    pushError(errors, P11IdentityErrorCode.MalformedInput, `${basePath}.capabilities`, 'capabilities must be an array.');
  } else if (entry.capabilities.length > P11_MAX_CAPABILITIES_PER_SOURCE) {
    pushError(errors, P11IdentityErrorCode.LimitExceeded, `${basePath}.capabilities`, `Exceeded max capabilities (${P11_MAX_CAPABILITIES_PER_SOURCE}).`);
  } else {
    const seenCapIds = new Set<string>();
    const seenCapKeys = new Set<string>();
    for (let i = 0; i < entry.capabilities.length; i += 1) {
      const capRes = validateP11SourceCapabilityDescriptor(entry.capabilities[i], `${basePath}.capabilities[${i}]`);
      if (!capRes.ok) {
        errors.push(...capRes.errors);
        continue;
      }
      if (seenCapIds.has(capRes.value.capabilityId)) {
        pushError(errors, P11IdentityErrorCode.DuplicateIdentifier, `${basePath}.capabilities[${i}].capabilityId`, 'Duplicate capabilityId.');
      } else {
        seenCapIds.add(capRes.value.capabilityId);
      }
      if (seenCapKeys.has(capRes.value.capabilityKey)) {
        pushError(errors, P11IdentityErrorCode.DuplicateIdentifier, `${basePath}.capabilities[${i}].capabilityKey`, 'Duplicate capabilityKey.');
      } else {
        seenCapKeys.add(capRes.value.capabilityKey);
      }
    }
  }

  return finalize(entry as unknown as P11SourceRegistrationEntry, errors);
}

export function validateP11SourceRegistrySnapshot(
  snapshot: unknown,
  expectedTenantId: TenantId,
  options: { readonly requireVerifiedSource?: boolean } = {},
): P11IdentityResult<P11SourceRegistrySnapshot> {
  const errors: P11IdentityError[] = [];
  if (!scanHostileInput(snapshot, 'snapshot', errors)) {
    return finalize(null as unknown as P11SourceRegistrySnapshot, errors);
  }
  if (!isRecord(snapshot)) {
    pushError(errors, P11IdentityErrorCode.MalformedInput, 'snapshot', 'Registry snapshot must be an object.');
    return finalize(null as unknown as P11SourceRegistrySnapshot, errors);
  }
  if (snapshot.contractVersion !== P11_IDENTITY_REGISTRY_CONTRACT_VERSION) {
    pushError(errors, P11IdentityErrorCode.SchemaVersionIncompatible, 'snapshot.contractVersion', `Expected "${P11_IDENTITY_REGISTRY_CONTRACT_VERSION}".`);
  }
  if (isoUtcToEpochMs(snapshot.capturedAtUtc) === null) {
    pushError(errors, P11IdentityErrorCode.InvalidTimestamp, 'snapshot.capturedAtUtc', 'Invalid capturedAtUtc.');
  }
  const tcRes = validateP11TenantContext(snapshot.tenantContext, options);
  if (!tcRes.ok) {
    for (const e of tcRes.errors) {
      pushError(errors, P11IdentityErrorCode.MissingTenantContext, `snapshot.${e.path}`, e.message);
    }
  } else if (tcRes.value.tenantId !== expectedTenantId) {
    pushError(errors, P11IdentityErrorCode.TenantMismatch, 'snapshot.tenantContext.tenantId', 'Snapshot tenant mismatch.');
  }

  if (!Array.isArray(snapshot.entries)) {
    pushError(errors, P11IdentityErrorCode.MalformedInput, 'snapshot.entries', 'entries must be an array.');
  } else if (snapshot.entries.length > P11_MAX_REGISTRY_ENTRIES) {
    pushError(errors, P11IdentityErrorCode.LimitExceeded, 'snapshot.entries', `Exceeded max registry entries (${P11_MAX_REGISTRY_ENTRIES}).`);
  } else {
    const seenIds = new Set<string>();
    const activeByDomain = new Map<string, string>();
    for (let i = 0; i < snapshot.entries.length; i += 1) {
      const eRes = validateP11SourceRegistrationEntry(snapshot.entries[i], expectedTenantId, {
        ...options,
        path: `snapshot.entries[${i}]`,
      });
      if (!eRes.ok) {
        errors.push(...eRes.errors);
        continue;
      }
      const entry = eRes.value;
      if (seenIds.has(entry.registrationId)) {
        pushError(errors, P11IdentityErrorCode.DuplicateIdentifier, `snapshot.entries[${i}].registrationId`, `Duplicate registrationId "${entry.registrationId}".`);
      } else {
        seenIds.add(entry.registrationId);
      }
      if (entry.lifecycleStatus === 'ACTIVE') {
        const key = `${entry.sourceSystemIdentity.sourceSystem}|${entry.sourceSystemIdentity.sourceDomain}`;
        const prev = activeByDomain.get(key);
        if (prev) {
          pushError(
            errors,
            P11IdentityErrorCode.ConflictingSourceIdentity,
            `snapshot.entries[${i}]`,
            `Multiple ACTIVE registrations for "${key}" ("${prev}" and "${entry.registrationId}").`,
          );
        } else {
          activeByDomain.set(key, entry.registrationId);
        }
      }
    }
  }

  return finalize(snapshot as unknown as P11SourceRegistrySnapshot, errors);
}

// ---------------------------------------------------------------------------
// 5. Non-Claims & Deterministic Error Sorter
// ---------------------------------------------------------------------------

export function validateP11IdentityRegistryNonClaims(
  nc: unknown,
): P11IdentityResult<P11IdentityRegistryNonClaims> {
  const errors: P11IdentityError[] = [];
  if (!isRecord(nc)) {
    pushError(errors, P11IdentityErrorCode.NonClaimBreach, 'nonClaims', 'Non-claims object required.');
    return finalize(null as unknown as P11IdentityRegistryNonClaims, errors);
  }
  if (!Object.isFrozen(nc)) {
    pushError(errors, P11IdentityErrorCode.NonClaimBreach, 'nonClaims', 'Non-claims object must be frozen.');
  }
  if (nc.contractVersion !== P11_IDENTITY_REGISTRY_CONTRACT_VERSION) {
    pushError(errors, P11IdentityErrorCode.SchemaVersionIncompatible, 'nonClaims.contractVersion', `Expected "${P11_IDENTITY_REGISTRY_CONTRACT_VERSION}".`);
  }
  if (nc.foundationVersion !== P11_FOUNDATION_CONTRACT_VERSION) {
    pushError(errors, P11IdentityErrorCode.SchemaVersionIncompatible, 'nonClaims.foundationVersion', `Expected "${P11_FOUNDATION_CONTRACT_VERSION}".`);
  }
  if (nc.hostDomainId !== DomainId.CommercialIntelligence) {
    pushError(errors, P11IdentityErrorCode.InvalidDomainOrNamespace, 'nonClaims.hostDomainId', 'Host domain must be commercial-intelligence.');
  }
  if (nc.canonicalNamespace !== P11_COMMERCIAL_INTELLIGENCE_NAMESPACE) {
    pushError(errors, P11IdentityErrorCode.InvalidDomainOrNamespace, 'nonClaims.canonicalNamespace', `Expected "${P11_COMMERCIAL_INTELLIGENCE_NAMESPACE}".`);
  }
  if (nc.disambiguatedDomainKey !== P11_DISAMBIGUATED_DOMAIN_KEY) {
    pushError(errors, P11IdentityErrorCode.InvalidDomainOrNamespace, 'nonClaims.disambiguatedDomainKey', `Expected "${P11_DISAMBIGUATED_DOMAIN_KEY}".`);
  }
  if (nc.aiAuthorityLevel !== AiAuthorityLevel.None) {
    pushError(errors, P11IdentityErrorCode.NonClaimBreach, 'nonClaims.aiAuthorityLevel', 'aiAuthorityLevel must remain None.');
  }
  if (nc.p8DeliveryLockSubTier !== DELIVERY_LOCK_SUB_TIER) {
    pushError(errors, P11IdentityErrorCode.NonClaimBreach, 'nonClaims.p8DeliveryLockSubTier', 'P8 delivery lock must remain 5.75.');
  }
  const mustBeFalse = [
    'isProductionReady',
    'isPersisted',
    'hasHttpApi',
    'hasUi',
    'hasBackgroundJobs',
    'hasEventConsumers',
    'hasApprovedV11RoadmapSpecInRepo',
    'inventsComponentOrPackageNames',
    'ownsP5ToP10Entities',
    'ownsP10WorkforcePlaceholder',
    'mutatesOperationalRecords',
    'mutatesP10Files',
    'fabricatesMissingCapabilities',
    'hasCryptographicIntegrity',
    'exportsViaSharedBarrel',
    'performsIo',
  ] as const;
  for (const flag of mustBeFalse) {
    if (nc[flag] !== false) {
      pushError(errors, P11IdentityErrorCode.NonClaimBreach, `nonClaims.${flag}`, `${flag} must remain false.`);
    }
  }
  if (nc.usesDeterministicNonCryptoFingerprint !== true) {
    pushError(errors, P11IdentityErrorCode.NonClaimBreach, 'nonClaims.usesDeterministicNonCryptoFingerprint', 'Must remain true.');
  }
  return finalize(nc as unknown as P11IdentityRegistryNonClaims, errors);
}

export function sortP11IdentityErrorsDeterministically(
  errors: readonly P11IdentityError[],
): readonly P11IdentityError[] {
  return Object.freeze(
    [...errors].sort(
      (a, b) =>
        compareAscii(a.path, b.path) ||
        compareAscii(a.code, b.code) ||
        compareAscii(a.message, b.message),
    ),
  );
}
