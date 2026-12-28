/**
 * DISTROVA — P5.16: Import, External Mapping & Offline-Readiness Validators.
 *
 * Schema Version: `p5.16.v1`
 *
 * PURE, DETERMINISTIC, DATABASE-AGNOSTIC, BROWSER-SAFE:
 * - Zero `node:crypto`, zero `fs`, zero `process.env`, zero `Date.now`,
 *   zero `new Date`, zero `Math.random`, zero `.localeCompare`, zero `fetch`.
 * - Reuses P5.13 `computeCanonicalPayloadSha256Hex` (`P5R-F12` FIPS 180-4 SHA-256)
 *   and P5.2 `DISALLOWED_PARTY_PII_FIELDS` verbatim.
 * - Zero silent last-write-wins overwrite on conflict.
 * - Keeps `P5-OD-05` strictly `UNRESOLVED_POLICY_REQUIRED` and
 *   `rolePermissionMatrixVerified: false`.
 */

import { AiAuthorityLevel, DatabaseRole, DomainId } from './constants.ts';
import {
  SyncConflictPolicy,
  SyncOperationState,
} from './events.ts';
import {
  DISALLOWED_PARTY_PII_FIELDS,
  PARTY_PROVISIONAL_PERMISSIONS,
  type PartyEvidenceVerificationState,
  type PartyExternalIdentifierType,
} from './partyIdentityContracts.ts';
import {
  DIGITAL_OPERATIONS_MANIFEST,
  MAX_IMPORT_BATCH_ROWS,
  MAX_IMPORT_EXTERNAL_REF_LENGTH,
  MAX_IMPORT_ID_LENGTH,
  MAX_IMPORT_NESTING_DEPTH,
  MAX_IMPORT_PRIOR_KEYS,
  MAX_IMPORT_SCANNED_NODES,
  MAX_IMPORT_TEXT_LENGTH,
  PARTY_IMPORT_OFFLINE_CONTRACT_VERSION,
  PARTY_IMPORT_OFFLINE_NON_CLAIMS,
  PartyImportOfflineErrorCode,
  PartyImportOfflineSeverity,
  type ExternalMappingRecord,
  type PartyImportBatchAssessment,
  type PartyImportBatchRequest,
  type PartyImportEntityKind,
  type PartyImportOfflineFinding,
  type PartyImportOfflineNonClaims,
  type PartyImportOfflineResult,
  type PartyImportRowAssessment,
  type PartyImportRowClassification,
  type PartySyncEnvelopeAssessment,
  type PartySyncEnvelopeValidationInput,
  type PartySyncReplayOutcome,
  type PriorIdempotencyRecord,
} from './partyImportOfflineContracts.ts';
import { computeCanonicalPayloadSha256Hex } from './partyRelationshipHistoryValidators.ts';
import { ActorKind, type AuthPrincipal, type PermissionCode, type TenantContext } from './security.ts';

// ---------------------------------------------------------------------------
// Constants & Safe Patterns
// ---------------------------------------------------------------------------

const SAFE_ID_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/;
const SHA256_HEX_PATTERN = /^[0-9a-f]{64}$/;
const ISO_UTC_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;

const FORBIDDEN_PROTO_KEYS: ReadonlySet<string> = new Set([
  '__proto__',
  'constructor',
  'prototype',
]);

// REM-05C (S20-PII-01): case-insensitive normalization matching Session 17
const NORMALIZED_DISALLOWED_PII_KEYS: ReadonlySet<string> = new Set(
  Array.from(DISALLOWED_PARTY_PII_FIELDS, (k) => k.toLowerCase()),
);

const VALID_EXTERNAL_ID_TYPES: ReadonlySet<PartyExternalIdentifierType> = new Set([
  'erp_vendor_code',
  'erp_customer_code',
  'principal_code',
  'legacy_system_code',
  'distributor_internal_ref',
  'ntn_declared',
  'strn_declared',
  'company_reg_declared',
  'other',
]);

const VALID_VERIFICATION_STATES: ReadonlySet<PartyEvidenceVerificationState> = new Set([
  'UNVERIFIED_SUBMITTED',
  'MISSING',
  'NOT_APPLICABLE',
  'PENDING_MANUAL_REVIEW',
  'MANUALLY_REVIEWED_INTERNAL',
  'CONFLICTED',
  'EXPIRED',
  'REJECTED',
]);

const VALID_ENTITY_KINDS: ReadonlySet<PartyImportEntityKind> = new Set([
  'party',
  'external_identifier',
  'contact',
  'contact_association',
  'outlet_ref',
]);

const VALID_CONFLICT_POLICIES: ReadonlySet<SyncConflictPolicy> = new Set([
  SyncConflictPolicy.ServerAuthoritativeReject,
  SyncConflictPolicy.ManualReview,
  SyncConflictPolicy.IdempotentReplay,
]);

// ---------------------------------------------------------------------------
// Pure Helpers
// ---------------------------------------------------------------------------

function makeFinding(
  code: PartyImportOfflineErrorCode,
  severity: PartyImportOfflineSeverity,
  field: string,
  message: string,
): PartyImportOfflineFinding {
  return Object.freeze({ code, severity, field, message });
}

function hasBlockingFinding(findings: readonly PartyImportOfflineFinding[]): boolean {
  return findings.some(
    (f) =>
      f.severity === PartyImportOfflineSeverity.Error ||
      f.severity === PartyImportOfflineSeverity.Critical,
  );
}

function asciiCompare(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function isRecordShape(value: unknown): boolean {
  return isPlainObject(value);
}

function isSafeId(value: unknown, maxLen: number = MAX_IMPORT_ID_LENGTH): value is string {
  return typeof value === 'string' && value.length >= 1 && value.length <= maxLen && SAFE_ID_PATTERN.test(value);
}

function isNonEmptyBoundedText(value: unknown, maxLen: number = MAX_IMPORT_TEXT_LENGTH): value is string {
  return typeof value === 'string' && value.trim().length >= 1 && value.length <= maxLen;
}

function isValidIsoUtc(value: unknown): value is string {
  return typeof value === 'string' && ISO_UTC_PATTERN.test(value);
}

function isValidSha256Hex(value: unknown): value is string {
  return typeof value === 'string' && SHA256_HEX_PATTERN.test(value);
}

function isNonNegativeSafeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function deepFreeze<T>(value: T, seen: Set<unknown> = new Set()): T {
  if (typeof value !== 'object' || value === null || seen.has(value)) {
    return value;
  }
  seen.add(value);
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      deepFreeze(value[i], seen);
    }
    return Object.freeze(value);
  }
  const keys = Object.keys(value);
  for (let i = 0; i < keys.length; i += 1) {
    deepFreeze((value as Record<string, unknown>)[keys[i]], seen);
  }
  return Object.freeze(value);
}

function okResult<TValue>(
  value: TValue,
  findings: readonly PartyImportOfflineFinding[] = [],
): PartyImportOfflineResult<TValue> {
  return deepFreeze({
    valid: true,
    value,
    findings: [...findings],
    contractVersion: PARTY_IMPORT_OFFLINE_CONTRACT_VERSION,
    nonClaims: PARTY_IMPORT_OFFLINE_NON_CLAIMS,
  });
}

function failResult<TValue>(
  findings: readonly PartyImportOfflineFinding[],
): PartyImportOfflineResult<TValue> {
  return deepFreeze({
    valid: false,
    value: null,
    findings: [...findings],
    contractVersion: PARTY_IMPORT_OFFLINE_CONTRACT_VERSION,
    nonClaims: PARTY_IMPORT_OFFLINE_NON_CLAIMS,
  });
}

function scanHostileInput(
  root: unknown,
  rootField: string,
  findings: PartyImportOfflineFinding[],
  checkPii: boolean = true,
): void {
  const active = new Set<object>();
  let scanned = 0;

  function visit(node: unknown, path: string, depth: number): void {
    scanned += 1;
    if (scanned > MAX_IMPORT_SCANNED_NODES || depth > MAX_IMPORT_NESTING_DEPTH) {
      findings.push(
        makeFinding(
          PartyImportOfflineErrorCode.DepthOrNodeLimitExceeded,
          PartyImportOfflineSeverity.Critical,
          path,
          'Input exceeds maximum nesting depth or scanned node bound.',
        ),
      );
      return;
    }
    if (typeof node !== 'object' || node === null) {
      return;
    }
    if (active.has(node)) {
      findings.push(
        makeFinding(
          PartyImportOfflineErrorCode.CircularReference,
          PartyImportOfflineSeverity.Critical,
          path,
          'Circular object reference detected.',
        ),
      );
      return;
    }
    active.add(node);
    try {
      if (Array.isArray(node)) {
        for (let i = 0; i < node.length; i += 1) {
          visit(node[i], `${path}[${i}]`, depth + 1);
        }
        return;
      }
      if (!isPlainObject(node)) {
        return;
      }
      const keys = Object.getOwnPropertyNames(node);
      for (let i = 0; i < keys.length; i += 1) {
        const key = keys[i];
        if (FORBIDDEN_PROTO_KEYS.has(key)) {
          findings.push(
            makeFinding(
              PartyImportOfflineErrorCode.PrototypePollutionKey,
              PartyImportOfflineSeverity.Critical,
              `${path}.${key}`,
              `Forbidden prototype-pollution key "${key}".`,
            ),
          );
          continue;
        }
        const desc = Object.getOwnPropertyDescriptor(node, key);
        if (desc && (typeof desc.get === 'function' || typeof desc.set === 'function')) {
          findings.push(
            makeFinding(
              PartyImportOfflineErrorCode.AccessorPropertyForbidden,
              PartyImportOfflineSeverity.Critical,
              `${path}.${key}`,
              `Accessor property "${key}" is forbidden.`,
            ),
          );
          continue;
        }
        if (checkPii && NORMALIZED_DISALLOWED_PII_KEYS.has(key.toLowerCase())) {
          findings.push(
            makeFinding(
              PartyImportOfflineErrorCode.DisallowedPiiField,
              PartyImportOfflineSeverity.Critical,
              `${path}.${key}`,
              `Disallowed PII field "${key}" rejected (P5-OD-02).`,
            ),
          );
          continue;
        }
        visit(desc?.value, `${path}.${key}`, depth + 1);
      }
    } finally {
      active.delete(node);
    }
  }

  visit(root, rootField, 0);
}

function validateNonClaims(
  nonClaims: unknown,
  field: string,
  findings: PartyImportOfflineFinding[],
): void {
  if (!isPlainObject(nonClaims)) {
    findings.push(
      makeFinding(
        PartyImportOfflineErrorCode.InvalidNonClaims,
        PartyImportOfflineSeverity.Critical,
        field,
        'nonClaims object is required.',
      ),
    );
    return;
  }
  const expected = PARTY_IMPORT_OFFLINE_NON_CLAIMS as unknown as Record<string, unknown>;
  const keys = Object.keys(expected) as (keyof PartyImportOfflineNonClaims)[];
  for (let i = 0; i < keys.length; i += 1) {
    const key = keys[i];
    if (nonClaims[key] !== expected[key]) {
      findings.push(
        makeFinding(
          PartyImportOfflineErrorCode.InvalidNonClaims,
          PartyImportOfflineSeverity.Critical,
          `${field}.${String(key)}`,
          `nonClaims.${String(key)} must strictly equal ${String(expected[key])}.`,
        ),
      );
    }
  }
}

function validateAuthAndTenant(
  tenantContext: TenantContext,
  actor: AuthPrincipal,
  requiredPermission: PermissionCode,
  findings: PartyImportOfflineFinding[],
): boolean {
  if (!isRecordShape(tenantContext) || !isSafeId(tenantContext.tenantId)) {
    findings.push(
      makeFinding(
        PartyImportOfflineErrorCode.UntrustedTenantContext,
        PartyImportOfflineSeverity.Critical,
        'tenantContext.tenantId',
        'Valid TenantContext is required.',
      ),
    );
    return false;
  }
  if (tenantContext.source === 'header_unverified') {
    findings.push(
      makeFinding(
        PartyImportOfflineErrorCode.UntrustedTenantContext,
        PartyImportOfflineSeverity.Critical,
        'tenantContext.source',
        'Untrusted header_unverified tenant context denied fail-closed.',
      ),
    );
    return false;
  }
  if (!isRecordShape(actor) || !isSafeId(actor.actorId)) {
    findings.push(
      makeFinding(
        PartyImportOfflineErrorCode.PermissionDenied,
        PartyImportOfflineSeverity.Critical,
        'actor',
        'Valid AuthPrincipal is required.',
      ),
    );
    return false;
  }
  if (actor.actorKind === ActorKind.AiAgent) {
    findings.push(
      makeFinding(
        PartyImportOfflineErrorCode.AiActorDenied,
        PartyImportOfflineSeverity.Critical,
        'actor.actorKind',
        'AI actors are denied under DigitalOperations NO_AI governance.',
      ),
    );
    return false;
  }
  if (actor.tenantId !== tenantContext.tenantId) {
    findings.push(
      makeFinding(
        PartyImportOfflineErrorCode.TenantMismatch,
        PartyImportOfflineSeverity.Critical,
        'actor.tenantId',
        'Actor tenantId does not match verified TenantContext.',
      ),
    );
    return false;
  }
  if (!Array.isArray(actor.permissions) || !actor.permissions.includes(requiredPermission)) {
    findings.push(
      makeFinding(
        PartyImportOfflineErrorCode.PermissionDenied,
        PartyImportOfflineSeverity.Critical,
        'actor.permissions',
        `Missing required provisional permission "${requiredPermission}" (rolePermissionMatrixVerified remains false).`,
      ),
    );
    return false;
  }
  return true;
}

function checkReplay(
  idempotencyKey: string,
  computedChecksum: string,
  tenantId: string,
  priorKeys: readonly PriorIdempotencyRecord[],
): {
  readonly outcome: PartySyncReplayOutcome;
  readonly crossTenantHit: boolean;
} {
  for (let i = 0; i < priorKeys.length; i += 1) {
    const prior = priorKeys[i];
    if (prior.idempotencyKey === idempotencyKey) {
      if (prior.tenantId !== tenantId) {
        return { outcome: 'REJECTED_INVALID', crossTenantHit: true };
      }
      if (prior.payloadChecksum === computedChecksum) {
        return { outcome: 'REPLAY_NO_OP', crossTenantHit: false };
      }
      return { outcome: 'REPLAY_PAYLOAD_MISMATCH', crossTenantHit: false };
    }
  }
  return { outcome: 'FIRST_SEEN_ACCEPTED', crossTenantHit: false };
}

// ---------------------------------------------------------------------------
// 1. External Mapping Validator
// ---------------------------------------------------------------------------

export function validateExternalMappingRecord(
  input: ExternalMappingRecord,
  tenantContext: TenantContext,
  actor: AuthPrincipal,
  requiredPermission: PermissionCode = PARTY_PROVISIONAL_PERMISSIONS.WRITE,
): PartyImportOfflineResult<ExternalMappingRecord> {
  const findings: PartyImportOfflineFinding[] = [];
  if (!isRecordShape(input)) {
    return failResult([
      makeFinding(
        PartyImportOfflineErrorCode.MalformedInput,
        PartyImportOfflineSeverity.Critical,
        'mapping',
        'ExternalMappingRecord must be a plain object.',
      ),
    ]);
  }
  scanHostileInput(input, 'mapping', findings, true);
  validateAuthAndTenant(tenantContext, actor, requiredPermission, findings);
  if (hasBlockingFinding(findings)) {
    return failResult(findings);
  }

  if (!isSafeId(input.mappingId) || !isSafeId(input.externalIdRecordId) || !isSafeId(input.partyId)) {
    findings.push(
      makeFinding(
        PartyImportOfflineErrorCode.InvalidIdentifier,
        PartyImportOfflineSeverity.Error,
        'mapping',
        'mappingId, externalIdRecordId, and partyId must be valid identifiers.',
      ),
    );
  }
  if (input.tenantId !== tenantContext.tenantId) {
    findings.push(
      makeFinding(
        PartyImportOfflineErrorCode.TenantMismatch,
        PartyImportOfflineSeverity.Critical,
        'mapping.tenantId',
        'External mapping belongs to a different tenant.',
      ),
    );
  }
  if (!isNonEmptyBoundedText(input.sourceSystem, MAX_IMPORT_EXTERNAL_REF_LENGTH)) {
    findings.push(
      makeFinding(
        PartyImportOfflineErrorCode.InvalidIdentifier,
        PartyImportOfflineSeverity.Error,
        'mapping.sourceSystem',
        'sourceSystem must be non-empty bounded text.',
      ),
    );
  }
  if (!VALID_EXTERNAL_ID_TYPES.has(input.identifierType)) {
    findings.push(
      makeFinding(
        PartyImportOfflineErrorCode.InvalidIdentifier,
        PartyImportOfflineSeverity.Error,
        'mapping.identifierType',
        'Unsupported PartyExternalIdentifierType.',
      ),
    );
  }
  if (!isNonEmptyBoundedText(input.rawExternalCode, MAX_IMPORT_EXTERNAL_REF_LENGTH)) {
    findings.push(
      makeFinding(
        PartyImportOfflineErrorCode.TextLimitExceeded,
        PartyImportOfflineSeverity.Error,
        'mapping.rawExternalCode',
        'rawExternalCode must be non-empty bounded text.',
      ),
    );
  }
  if (!VALID_VERIFICATION_STATES.has(input.verificationState)) {
    findings.push(
      makeFinding(
        PartyImportOfflineErrorCode.MalformedInput,
        PartyImportOfflineSeverity.Error,
        'mapping.verificationState',
        'Invalid PartyEvidenceVerificationState.',
      ),
    );
  }
  if (!isValidIsoUtc(input.effectiveFromIso)) {
    findings.push(
      makeFinding(
        PartyImportOfflineErrorCode.InvalidTimestamp,
        PartyImportOfflineSeverity.Error,
        'mapping.effectiveFromIso',
        'effectiveFromIso must be strict ISO-8601 UTC.',
      ),
    );
  }
  if (input.effectiveUntilIso !== null) {
    if (!isValidIsoUtc(input.effectiveUntilIso) || input.effectiveUntilIso < input.effectiveFromIso) {
      findings.push(
        makeFinding(
          PartyImportOfflineErrorCode.InvalidTimestamp,
          PartyImportOfflineSeverity.Error,
          'mapping.effectiveUntilIso',
          'effectiveUntilIso must be strict ISO-8601 UTC and >= effectiveFromIso.',
        ),
      );
    }
  }
  if (
    input.isCanonicalIdentity !== false ||
    input.isGloballyUnique !== false ||
    input.isExternalAuthorityVerified !== false
  ) {
    findings.push(
      makeFinding(
        PartyImportOfflineErrorCode.ExternalAuthorityClaimForbidden,
        PartyImportOfflineSeverity.Critical,
        'mapping',
        'External mappings cannot claim canonical identity, global uniqueness, or external authority verification.',
      ),
    );
  }

  if (hasBlockingFinding(findings)) {
    return failResult(findings);
  }
  return okResult(input, findings);
}

// ---------------------------------------------------------------------------
// 2. SyncEnvelope Validator (DigitalOperations Manifest + P5R-F12 SHA-256)
// ---------------------------------------------------------------------------

export function validatePartySyncEnvelope(
  input: PartySyncEnvelopeValidationInput,
): PartyImportOfflineResult<PartySyncEnvelopeAssessment> {
  const findings: PartyImportOfflineFinding[] = [];
  if (!isRecordShape(input) || !isRecordShape(input.envelope)) {
    return failResult([
      makeFinding(
        PartyImportOfflineErrorCode.MalformedInput,
        PartyImportOfflineSeverity.Critical,
        'envelope',
        'SyncEnvelope input must be a plain object.',
      ),
    ]);
  }
  scanHostileInput(input, 'input', findings, true);

  const requiredPermission = input.requiredPermission ?? PARTY_PROVISIONAL_PERMISSIONS.WRITE;
  validateAuthAndTenant(input.tenantContext, input.actor, requiredPermission, findings);
  if (hasBlockingFinding(findings)) {
    return failResult(findings);
  }

  if (!Array.isArray(input.priorKeys) || input.priorKeys.length > MAX_IMPORT_PRIOR_KEYS) {
    findings.push(
      makeFinding(
        PartyImportOfflineErrorCode.CollectionLimitExceeded,
        PartyImportOfflineSeverity.Error,
        'priorKeys',
        `priorKeys must be an array of <= ${MAX_IMPORT_PRIOR_KEYS} records.`,
      ),
    );
    return failResult(findings);
  }

  const env = input.envelope;
  if (env.tenantId !== input.tenantContext.tenantId) {
    findings.push(
      makeFinding(
        PartyImportOfflineErrorCode.TenantMismatch,
        PartyImportOfflineSeverity.Critical,
        'envelope.tenantId',
        'SyncEnvelope tenantId does not match verified TenantContext.',
      ),
    );
  }
  if (
    env.domain !== DomainId.DigitalOperations ||
    DIGITAL_OPERATIONS_MANIFEST.offlineSyncSupport !== 'queued_idempotent' ||
    DIGITAL_OPERATIONS_MANIFEST.aiGovernance.level !== AiAuthorityLevel.None ||
    env.originDatabase !== DatabaseRole.Offline ||
    env.targetDatabase !== DatabaseRole.Authoritative
  ) {
    findings.push(
      makeFinding(
        PartyImportOfflineErrorCode.InvalidDomainOrDatabaseRole,
        PartyImportOfflineSeverity.Critical,
        'envelope',
        'SyncEnvelope must target DigitalOperations offline->authoritative with NO_AI manifest parity.',
      ),
    );
  }
  if (!isSafeId(env.operationId) || !isSafeId(env.idempotencyKey)) {
    findings.push(
      makeFinding(
        PartyImportOfflineErrorCode.InvalidIdentifier,
        PartyImportOfflineSeverity.Error,
        'envelope',
        'operationId and idempotencyKey must be valid bounded identifiers.',
      ),
    );
  }
  if (!isNonEmptyBoundedText(env.actionType, MAX_IMPORT_ID_LENGTH)) {
    findings.push(
      makeFinding(
        PartyImportOfflineErrorCode.InvalidIdentifier,
        PartyImportOfflineSeverity.Error,
        'envelope.actionType',
        'actionType must be non-empty bounded text.',
      ),
    );
  }
  if (!isValidIsoUtc(env.clientOccurredAt)) {
    findings.push(
      makeFinding(
        PartyImportOfflineErrorCode.InvalidTimestamp,
        PartyImportOfflineSeverity.Error,
        'envelope.clientOccurredAt',
        'clientOccurredAt must be strict ISO-8601 UTC.',
      ),
    );
  }
  if (!isNonNegativeSafeInt(env.baseVersion)) {
    findings.push(
      makeFinding(
        PartyImportOfflineErrorCode.MalformedInput,
        PartyImportOfflineSeverity.Error,
        'envelope.baseVersion',
        'baseVersion must be a non-negative safe integer.',
      ),
    );
  }
  if (!VALID_CONFLICT_POLICIES.has(env.conflictPolicy)) {
    findings.push(
      makeFinding(
        PartyImportOfflineErrorCode.SilentOverwriteForbidden,
        PartyImportOfflineSeverity.Critical,
        'envelope.conflictPolicy',
        'Unsupported conflictPolicy — silent overwrite is forbidden.',
      ),
    );
  }
  if (input.claimsSilentOverwrite === true) {
    findings.push(
      makeFinding(
        PartyImportOfflineErrorCode.SilentOverwriteForbidden,
        PartyImportOfflineSeverity.Critical,
        'claimsSilentOverwrite',
        'Silent last-write-wins overwrite on conflict is strictly forbidden.',
      ),
    );
  }
  if (!isRecordShape(env.payload)) {
    findings.push(
      makeFinding(
        PartyImportOfflineErrorCode.MalformedInput,
        PartyImportOfflineSeverity.Error,
        'envelope.payload',
        'SyncEnvelope payload must be a plain object.',
      ),
    );
    return failResult(findings);
  }
  if ((env.payload.entityKind as string) === 'address_master') {
    findings.push(
      makeFinding(
        PartyImportOfflineErrorCode.AddressMasterScopeDeferred,
        PartyImportOfflineSeverity.Critical,
        'envelope.payload.entityKind',
        'Canonical Address Master remains deferred (WSB-F05).',
      ),
    );
  } else if (!VALID_ENTITY_KINDS.has(env.payload.entityKind)) {
    findings.push(
      makeFinding(
        PartyImportOfflineErrorCode.MalformedInput,
        PartyImportOfflineSeverity.Error,
        'envelope.payload.entityKind',
        'Unsupported PartyImportEntityKind.',
      ),
    );
  }
  if (!isValidSha256Hex(env.payloadChecksum)) {
    findings.push(
      makeFinding(
        PartyImportOfflineErrorCode.InvalidChecksum,
        PartyImportOfflineSeverity.Critical,
        'envelope.payloadChecksum',
        'payloadChecksum must be a lowercase 64-char SHA-256 hex digest.',
      ),
    );
  }

  const hashRes = computeCanonicalPayloadSha256Hex(env.payload);
  if (!hashRes.ok) {
    findings.push(
      makeFinding(
        PartyImportOfflineErrorCode.InvalidChecksum,
        PartyImportOfflineSeverity.Critical,
        'envelope.payload',
        `Canonical SHA-256 hashing failed: ${hashRes.reason}`,
      ),
    );
    return failResult(findings);
  }
  if (isValidSha256Hex(env.payloadChecksum) && hashRes.hash !== env.payloadChecksum) {
    findings.push(
      makeFinding(
        PartyImportOfflineErrorCode.ChecksumMismatch,
        PartyImportOfflineSeverity.Critical,
        'envelope.payloadChecksum',
        'payloadChecksum does not match canonical ASCII JSON SHA-256 digest of payload.',
      ),
    );
  }

  if (hasBlockingFinding(findings)) {
    return failResult(findings);
  }

  // Deterministic replay check (same key + same checksum vs mismatch)
  const replay = checkReplay(
    env.idempotencyKey,
    hashRes.hash,
    input.tenantContext.tenantId,
    input.priorKeys,
  );
  if (replay.crossTenantHit) {
    findings.push(
      makeFinding(
        PartyImportOfflineErrorCode.TenantMismatch,
        PartyImportOfflineSeverity.Critical,
        'envelope.idempotencyKey',
        'Idempotency key collides with a different tenant scope (zero cross-tenant detail leaked).',
      ),
    );
    return failResult(findings);
  }
  if (replay.outcome === 'REPLAY_PAYLOAD_MISMATCH') {
    findings.push(
      makeFinding(
        PartyImportOfflineErrorCode.ReplayPayloadMismatch,
        PartyImportOfflineSeverity.Critical,
        'envelope.idempotencyKey',
        'Replayed idempotencyKey has a different canonical payload checksum.',
      ),
    );
    return failResult(findings);
  }
  if (replay.outcome === 'REPLAY_NO_OP') {
    return okResult({
      operationId: env.operationId,
      idempotencyKey: env.idempotencyKey,
      tenantId: env.tenantId,
      replayOutcome: 'REPLAY_NO_OP',
      resultingState: SyncOperationState.AppliedAuthoritative,
      conflictPolicy: env.conflictPolicy,
      computedChecksum: hashRes.hash,
      isSilentOverwritePerformed: false,
      isDurableIdempotency: false,
      isPersistedQueue: false,
      isPersistedAuditRecord: false,
    });
  }

  // Conflict detection: stale baseVersion or existing conflict escalates to manual review
  const versionConflict =
    input.currentAuthoritativeVersion !== null &&
    env.baseVersion !== input.currentAuthoritativeVersion;
  if (input.hasExistingConflict || versionConflict) {
    findings.push(
      makeFinding(
        PartyImportOfflineErrorCode.VersionConflictManualReview,
        PartyImportOfflineSeverity.Warning,
        'envelope.baseVersion',
        'Conflict or stale baseVersion detected — escalated to manual review (zero silent overwrite).',
      ),
    );
    return okResult(
      {
        operationId: env.operationId,
        idempotencyKey: env.idempotencyKey,
        tenantId: env.tenantId,
        replayOutcome: 'CONFLICT_ESCALATED_MANUAL_REVIEW',
        resultingState: SyncOperationState.ConflictManualReview,
        conflictPolicy: env.conflictPolicy,
        computedChecksum: hashRes.hash,
        isSilentOverwritePerformed: false,
        isDurableIdempotency: false,
        isPersistedQueue: false,
        isPersistedAuditRecord: false,
      },
      findings,
    );
  }

  return okResult({
    operationId: env.operationId,
    idempotencyKey: env.idempotencyKey,
    tenantId: env.tenantId,
    replayOutcome: 'FIRST_SEEN_ACCEPTED',
    resultingState: SyncOperationState.QueuedForUpload,
    conflictPolicy: env.conflictPolicy,
    computedChecksum: hashRes.hash,
    isSilentOverwritePerformed: false,
    isDurableIdempotency: false,
    isPersistedQueue: false,
    isPersistedAuditRecord: false,
  });
}

// ---------------------------------------------------------------------------
// 3. PartyImportBatch Evaluator (Partial Failure Isolation + Quarantine)
// ---------------------------------------------------------------------------

export function evaluatePartyImportBatch(
  request: PartyImportBatchRequest,
): PartyImportOfflineResult<PartyImportBatchAssessment> {
  const findings: PartyImportOfflineFinding[] = [];
  if (!isRecordShape(request) || !isRecordShape(request.batch)) {
    return failResult([
      makeFinding(
        PartyImportOfflineErrorCode.MalformedInput,
        PartyImportOfflineSeverity.Critical,
        'request',
        'PartyImportBatchRequest and batch must be plain objects.',
      ),
    ]);
  }

  const requiredPermission = request.requiredPermission ?? PARTY_PROVISIONAL_PERMISSIONS.WRITE;
  validateAuthAndTenant(request.tenantContext, request.actor, requiredPermission, findings);
  if (hasBlockingFinding(findings)) {
    return failResult(findings);
  }

  const batch = request.batch;
  validateNonClaims(batch.nonClaims, 'batch.nonClaims', findings);

  if (batch.tenantId !== request.tenantContext.tenantId) {
    findings.push(
      makeFinding(
        PartyImportOfflineErrorCode.TenantMismatch,
        PartyImportOfflineSeverity.Critical,
        'batch.tenantId',
        'Batch tenantId does not match verified TenantContext.',
      ),
    );
  }
  if (batch.submittedByActorKind === ActorKind.AiAgent) {
    findings.push(
      makeFinding(
        PartyImportOfflineErrorCode.AiActorDenied,
        PartyImportOfflineSeverity.Critical,
        'batch.submittedByActorKind',
        'AI actors cannot submit Party import batches (NO_AI).',
      ),
    );
  }
  if (batch.claimsCommitPolicyRatified === true) {
    findings.push(
      makeFinding(
        PartyImportOfflineErrorCode.PolicyUnresolved,
        PartyImportOfflineSeverity.Critical,
        'batch.claimsCommitPolicyRatified',
        'P5-OD-05 (partial-import commit mode) remains UNRESOLVED_POLICY_REQUIRED.',
      ),
    );
  }
  if (
    !isSafeId(batch.batchId) ||
    !isSafeId(batch.idempotencyKey) ||
    !isSafeId(batch.submittedByActorId)
  ) {
    findings.push(
      makeFinding(
        PartyImportOfflineErrorCode.InvalidIdentifier,
        PartyImportOfflineSeverity.Error,
        'batch',
        'batchId, idempotencyKey, and submittedByActorId must be valid identifiers.',
      ),
    );
  }
  if (!isNonEmptyBoundedText(batch.sourceSystem, MAX_IMPORT_EXTERNAL_REF_LENGTH)) {
    findings.push(
      makeFinding(
        PartyImportOfflineErrorCode.InvalidIdentifier,
        PartyImportOfflineSeverity.Error,
        'batch.sourceSystem',
        'sourceSystem must be non-empty bounded text.',
      ),
    );
  }
  if (!isValidIsoUtc(batch.submittedAtIso)) {
    findings.push(
      makeFinding(
        PartyImportOfflineErrorCode.InvalidTimestamp,
        PartyImportOfflineSeverity.Error,
        'batch.submittedAtIso',
        'submittedAtIso must be strict ISO-8601 UTC.',
      ),
    );
  }
  if (!Array.isArray(batch.rows) || batch.rows.length === 0) {
    findings.push(
      makeFinding(
        PartyImportOfflineErrorCode.MalformedInput,
        PartyImportOfflineSeverity.Error,
        'batch.rows',
        'batch.rows must be a non-empty array.',
      ),
    );
    return failResult(findings);
  }
  if (batch.rows.length > MAX_IMPORT_BATCH_ROWS) {
    findings.push(
      makeFinding(
        PartyImportOfflineErrorCode.CollectionLimitExceeded,
        PartyImportOfflineSeverity.Critical,
        'batch.rows',
        `Batch exceeds maximum row cap (${MAX_IMPORT_BATCH_ROWS}).`,
      ),
    );
    return failResult(findings);
  }
  if (
    !Array.isArray(request.priorBatchKeys) ||
    request.priorBatchKeys.length > MAX_IMPORT_PRIOR_KEYS ||
    !Array.isArray(request.existingRowIdempotencyKeys) ||
    request.existingRowIdempotencyKeys.length > MAX_IMPORT_PRIOR_KEYS ||
    !Array.isArray(request.existingExternalRefKeys) ||
    request.existingExternalRefKeys.length > MAX_IMPORT_PRIOR_KEYS
  ) {
    findings.push(
      makeFinding(
        PartyImportOfflineErrorCode.CollectionLimitExceeded,
        PartyImportOfflineSeverity.Error,
        'request',
        `Reference key collections must be arrays of <= ${MAX_IMPORT_PRIOR_KEYS} entries.`,
      ),
    );
    return failResult(findings);
  }
  if (!isValidSha256Hex(batch.batchChecksum)) {
    findings.push(
      makeFinding(
        PartyImportOfflineErrorCode.InvalidChecksum,
        PartyImportOfflineSeverity.Critical,
        'batch.batchChecksum',
        'batchChecksum must be a lowercase 64-char SHA-256 hex digest.',
      ),
    );
  }
  if (hasBlockingFinding(findings)) {
    return failResult(findings);
  }

  // Canonical batch checksum across deterministic row fingerprints
  const batchFingerprint = {
    batchId: batch.batchId,
    tenantId: batch.tenantId,
    sourceSystem: batch.sourceSystem,
    idempotencyKey: batch.idempotencyKey,
    rowChecksums: batch.rows.map((r) => ({
      rowId: isRecordShape(r) ? r.rowId : null,
      rowIndex: isRecordShape(r) ? r.rowIndex : null,
      idempotencyKey: isRecordShape(r) ? r.idempotencyKey : null,
      payloadChecksum: isRecordShape(r) ? r.payloadChecksum : null,
    })),
  };
  const batchHashRes = computeCanonicalPayloadSha256Hex(batchFingerprint);
  if (!batchHashRes.ok) {
    findings.push(
      makeFinding(
        PartyImportOfflineErrorCode.InvalidChecksum,
        PartyImportOfflineSeverity.Critical,
        'batch',
        `Canonical batch checksum failed: ${batchHashRes.reason}`,
      ),
    );
    return failResult(findings);
  }
  if (batchHashRes.hash !== batch.batchChecksum) {
    findings.push(
      makeFinding(
        PartyImportOfflineErrorCode.ChecksumMismatch,
        PartyImportOfflineSeverity.Critical,
        'batch.batchChecksum',
        'batchChecksum does not match canonical SHA-256 digest of batch rows.',
      ),
    );
    return failResult(findings);
  }

  // Batch-level idempotency replay check
  const batchReplay = checkReplay(
    batch.idempotencyKey,
    batchHashRes.hash,
    request.tenantContext.tenantId,
    request.priorBatchKeys,
  );
  if (batchReplay.crossTenantHit) {
    findings.push(
      makeFinding(
        PartyImportOfflineErrorCode.TenantMismatch,
        PartyImportOfflineSeverity.Critical,
        'batch.idempotencyKey',
        'Batch idempotencyKey collides with another tenant scope (no foreign data leaked).',
      ),
    );
    return failResult(findings);
  }
  if (batchReplay.outcome === 'REPLAY_PAYLOAD_MISMATCH') {
    findings.push(
      makeFinding(
        PartyImportOfflineErrorCode.ReplayPayloadMismatch,
        PartyImportOfflineSeverity.Critical,
        'batch.idempotencyKey',
        'Replayed batch idempotencyKey carries a different canonical batchChecksum.',
      ),
    );
    return failResult(findings);
  }
  if (batchReplay.outcome === 'REPLAY_NO_OP') {
    return okResult({
      batchId: batch.batchId,
      tenantId: batch.tenantId,
      batchReplayOutcome: 'REPLAY_NO_OP',
      computedBatchChecksum: batchHashRes.hash,
      totalRows: batch.rows.length,
      validCandidateCount: 0,
      invalidQuarantinedCount: 0,
      duplicateQuarantinedCount: 0,
      conflictManualReviewCount: 0,
      crossTenantRejectedCount: 0,
      commitPolicyStatus: 'UNRESOLVED_POLICY_REQUIRED',
      effectiveCommitAuthorized: false,
      isSilentOverwritePerformed: false,
      isDurableIdempotency: false,
      isPersistedQueue: false,
      rowAssessments: [],
    });
  }

  // Deterministic row-by-row isolation & quarantine (never drop rows silently)
  const seenRowIds = new Set<string>();
  const seenRowKeys = new Set<string>();
  const seenExternalRefs = new Set<string>(request.existingExternalRefKeys);
  const rowAssessments: PartyImportRowAssessment[] = [];

  let validCandidateCount = 0;
  let invalidQuarantinedCount = 0;
  let duplicateQuarantinedCount = 0;
  let conflictManualReviewCount = 0;
  let crossTenantRejectedCount = 0;

  // Sort copy by (rowIndex, rowId ASCII) for deterministic processing order
  const indexedRows = batch.rows.map((row, idx) => ({ row, idx }));
  indexedRows.sort((a, b) => {
    const ai = isRecordShape(a.row) && typeof a.row.rowIndex === 'number' ? a.row.rowIndex : a.idx;
    const bi = isRecordShape(b.row) && typeof b.row.rowIndex === 'number' ? b.row.rowIndex : b.idx;
    if (ai !== bi) return ai - bi;
    const ar = isRecordShape(a.row) && typeof a.row.rowId === 'string' ? a.row.rowId : '';
    const br = isRecordShape(b.row) && typeof b.row.rowId === 'string' ? b.row.rowId : '';
    return asciiCompare(ar, br);
  });

  for (let i = 0; i < indexedRows.length; i += 1) {
    const row = indexedRows[i].row;
    const rowFindings: PartyImportOfflineFinding[] = [];
    const fieldPrefix = `batch.rows[${indexedRows[i].idx}]`;

    if (!isRecordShape(row)) {
      invalidQuarantinedCount += 1;
      rowFindings.push(
        makeFinding(
          PartyImportOfflineErrorCode.MalformedInput,
          PartyImportOfflineSeverity.Error,
          fieldPrefix,
          'Import row must be a plain object.',
        ),
      );
      rowAssessments.push({
        rowId: `invalid-row-${indexedRows[i].idx}` as PartyImportBatchRequest['batch']['rows'][number]['rowId'],
        rowIndex: indexedRows[i].idx,
        entityKind: 'party',
        classification: 'INVALID_QUARANTINED',
        replayOutcome: 'REJECTED_INVALID',
        computedChecksum: null,
        duplicateReason: null,
        conflictReason: null,
        findings: rowFindings,
      });
      continue;
    }

    // 1. Cross-tenant isolation (zero foreign data echoed)
    if (row.tenantId !== request.tenantContext.tenantId) {
      crossTenantRejectedCount += 1;
      rowFindings.push(
        makeFinding(
          PartyImportOfflineErrorCode.TenantMismatch,
          PartyImportOfflineSeverity.Critical,
          `${fieldPrefix}.tenantId`,
          'Row belongs to a different tenant (rejected without leaking foreign details).',
        ),
      );
      rowAssessments.push({
        rowId: row.rowId,
        rowIndex: row.rowIndex,
        entityKind: row.entityKind,
        classification: 'CROSS_TENANT_REJECTED',
        replayOutcome: 'REJECTED_INVALID',
        computedChecksum: null,
        duplicateReason: null,
        conflictReason: null,
        findings: rowFindings,
      });
      continue;
    }

    // 2. Hostile-input & PII scan per row (isolates bad row without crashing batch)
    scanHostileInput(row, fieldPrefix, rowFindings, true);

    if ((row.entityKind as string) === 'address_master') {
      rowFindings.push(
        makeFinding(
          PartyImportOfflineErrorCode.AddressMasterScopeDeferred,
          PartyImportOfflineSeverity.Critical,
          `${fieldPrefix}.entityKind`,
          'Canonical Address Master remains deferred (WSB-F05).',
        ),
      );
    } else if (!VALID_ENTITY_KINDS.has(row.entityKind)) {
      rowFindings.push(
        makeFinding(
          PartyImportOfflineErrorCode.MalformedInput,
          PartyImportOfflineSeverity.Error,
          `${fieldPrefix}.entityKind`,
          'Unsupported PartyImportEntityKind.',
        ),
      );
    }
    if (!isSafeId(row.rowId) || !isSafeId(row.idempotencyKey)) {
      rowFindings.push(
        makeFinding(
          PartyImportOfflineErrorCode.InvalidIdentifier,
          PartyImportOfflineSeverity.Error,
          fieldPrefix,
          'rowId and idempotencyKey must be valid bounded identifiers.',
        ),
      );
    }
    if (!isNonNegativeSafeInt(row.baseVersion)) {
      rowFindings.push(
        makeFinding(
          PartyImportOfflineErrorCode.MalformedInput,
          PartyImportOfflineSeverity.Error,
          `${fieldPrefix}.baseVersion`,
          'baseVersion must be a non-negative safe integer.',
        ),
      );
    }
    if (!isValidSha256Hex(row.payloadChecksum)) {
      rowFindings.push(
        makeFinding(
          PartyImportOfflineErrorCode.InvalidChecksum,
          PartyImportOfflineSeverity.Error,
          `${fieldPrefix}.payloadChecksum`,
          'payloadChecksum must be a lowercase 64-char SHA-256 hex digest.',
        ),
      );
    }

    let computedChecksum: string | null = null;
    if (isRecordShape(row.payload)) {
      const rowHashRes = computeCanonicalPayloadSha256Hex(row.payload);
      if (!rowHashRes.ok) {
        rowFindings.push(
          makeFinding(
            PartyImportOfflineErrorCode.InvalidChecksum,
            PartyImportOfflineSeverity.Error,
            `${fieldPrefix}.payload`,
            `Canonical row SHA-256 hashing failed: ${rowHashRes.reason}`,
          ),
        );
      } else {
        computedChecksum = rowHashRes.hash;
        if (isValidSha256Hex(row.payloadChecksum) && rowHashRes.hash !== row.payloadChecksum) {
          rowFindings.push(
            makeFinding(
              PartyImportOfflineErrorCode.ChecksumMismatch,
              PartyImportOfflineSeverity.Error,
              `${fieldPrefix}.payloadChecksum`,
              'Row payloadChecksum does not match canonical SHA-256 digest.',
            ),
          );
        }
      }
    } else {
      rowFindings.push(
        makeFinding(
          PartyImportOfflineErrorCode.MalformedInput,
          PartyImportOfflineSeverity.Error,
          `${fieldPrefix}.payload`,
          'Row payload must be a plain object.',
        ),
      );
    }

    if (hasBlockingFinding(rowFindings) || computedChecksum === null) {
      invalidQuarantinedCount += 1;
      rowAssessments.push({
        rowId: row.rowId,
        rowIndex: row.rowIndex,
        entityKind: row.entityKind,
        classification: 'INVALID_QUARANTINED',
        replayOutcome: 'REJECTED_INVALID',
        computedChecksum,
        duplicateReason: null,
        conflictReason: null,
        findings: rowFindings,
      });
      continue;
    }

    // 3. Prior row-level idempotency replay check
    const rowReplay = checkReplay(
      row.idempotencyKey,
      computedChecksum,
      request.tenantContext.tenantId,
      request.existingRowIdempotencyKeys,
    );
    if (rowReplay.crossTenantHit) {
      crossTenantRejectedCount += 1;
      rowFindings.push(
        makeFinding(
          PartyImportOfflineErrorCode.TenantMismatch,
          PartyImportOfflineSeverity.Critical,
          `${fieldPrefix}.idempotencyKey`,
          'Row idempotencyKey collides with another tenant scope.',
        ),
      );
      rowAssessments.push({
        rowId: row.rowId,
        rowIndex: row.rowIndex,
        entityKind: row.entityKind,
        classification: 'CROSS_TENANT_REJECTED',
        replayOutcome: 'REJECTED_INVALID',
        computedChecksum,
        duplicateReason: null,
        conflictReason: null,
        findings: rowFindings,
      });
      continue;
    }
    if (rowReplay.outcome === 'REPLAY_PAYLOAD_MISMATCH') {
      conflictManualReviewCount += 1;
      rowFindings.push(
        makeFinding(
          PartyImportOfflineErrorCode.ReplayPayloadMismatch,
          PartyImportOfflineSeverity.Warning,
          `${fieldPrefix}.idempotencyKey`,
          'Replayed row idempotencyKey has a mismatched canonical payload checksum.',
        ),
      );
      rowAssessments.push({
        rowId: row.rowId,
        rowIndex: row.rowIndex,
        entityKind: row.entityKind,
        classification: 'CONFLICT_MANUAL_REVIEW',
        replayOutcome: 'REPLAY_PAYLOAD_MISMATCH',
        computedChecksum,
        duplicateReason: null,
        conflictReason: 'IDEMPOTENCY_REPLAY_PAYLOAD_MISMATCH',
        findings: rowFindings,
      });
      continue;
    }
    if (rowReplay.outcome === 'REPLAY_NO_OP') {
      duplicateQuarantinedCount += 1;
      rowAssessments.push({
        rowId: row.rowId,
        rowIndex: row.rowIndex,
        entityKind: row.entityKind,
        classification: 'DUPLICATE_QUARANTINED',
        replayOutcome: 'REPLAY_NO_OP',
        computedChecksum,
        duplicateReason: 'PRIOR_IDEMPOTENCY_KEY_SAME_CHECKSUM',
        conflictReason: null,
        findings: rowFindings,
      });
      continue;
    }

    // 4. Intra-batch duplicate & P5.11 duplicate-candidate quarantine
    let duplicateReason: string | null = null;
    if (seenRowIds.has(row.rowId)) {
      duplicateReason = 'DUPLICATE_ROW_ID_IN_BATCH';
    } else if (seenRowKeys.has(row.idempotencyKey)) {
      duplicateReason = 'DUPLICATE_IDEMPOTENCY_KEY_IN_BATCH';
    } else if (row.existingDuplicateCandidateId !== null) {
      duplicateReason = 'LINKED_P511_DUPLICATE_CANDIDATE';
    } else if (
      row.existingExternalRefKey !== null &&
      seenExternalRefs.has(row.existingExternalRefKey)
    ) {
      duplicateReason = 'DUPLICATE_EXTERNAL_REF_KEY';
    }

    seenRowIds.add(row.rowId);
    seenRowKeys.add(row.idempotencyKey);
    if (row.existingExternalRefKey !== null) {
      seenExternalRefs.add(row.existingExternalRefKey);
    }

    if (duplicateReason !== null) {
      duplicateQuarantinedCount += 1;
      rowFindings.push(
        makeFinding(
          PartyImportOfflineErrorCode.DuplicateRowQuarantined,
          PartyImportOfflineSeverity.Warning,
          fieldPrefix,
          `Duplicate row quarantined (${duplicateReason}); zero auto-merge performed.`,
        ),
      );
      rowAssessments.push({
        rowId: row.rowId,
        rowIndex: row.rowIndex,
        entityKind: row.entityKind,
        classification: 'DUPLICATE_QUARANTINED',
        replayOutcome: 'FIRST_SEEN_ACCEPTED',
        computedChecksum,
        duplicateReason,
        conflictReason: null,
        findings: rowFindings,
      });
      continue;
    }

    // 5. Optimistic-version conflict escalation (zero silent overwrite)
    let classification: PartyImportRowClassification = 'VALID_CANDIDATE';
    let replayOutcome: PartySyncReplayOutcome = 'FIRST_SEEN_ACCEPTED';
    let conflictReason: string | null = null;
    if (
      row.currentAuthoritativeVersion !== null &&
      row.baseVersion !== row.currentAuthoritativeVersion
    ) {
      classification = 'CONFLICT_MANUAL_REVIEW';
      replayOutcome = 'CONFLICT_ESCALATED_MANUAL_REVIEW';
      conflictReason = 'STALE_BASE_VERSION';
      conflictManualReviewCount += 1;
      rowFindings.push(
        makeFinding(
          PartyImportOfflineErrorCode.VersionConflictManualReview,
          PartyImportOfflineSeverity.Warning,
          `${fieldPrefix}.baseVersion`,
          'Stale baseVersion escalated to manual review (zero silent overwrite).',
        ),
      );
    } else {
      validCandidateCount += 1;
    }

    rowAssessments.push({
      rowId: row.rowId,
      rowIndex: row.rowIndex,
      entityKind: row.entityKind,
      classification,
      replayOutcome,
      computedChecksum,
      duplicateReason: null,
      conflictReason,
      findings: rowFindings,
    });
  }

  return okResult(
    {
      batchId: batch.batchId,
      tenantId: batch.tenantId,
      batchReplayOutcome: 'FIRST_SEEN_ACCEPTED',
      computedBatchChecksum: batchHashRes.hash,
      totalRows: batch.rows.length,
      validCandidateCount,
      invalidQuarantinedCount,
      duplicateQuarantinedCount,
      conflictManualReviewCount,
      crossTenantRejectedCount,
      commitPolicyStatus: 'UNRESOLVED_POLICY_REQUIRED',
      effectiveCommitAuthorized: false,
      isSilentOverwritePerformed: false,
      isDurableIdempotency: false,
      isPersistedQueue: false,
      rowAssessments,
    },
    findings,
  );
}
