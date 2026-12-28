/**
 * DISTROVA — P5.13: Relationship Timeline, History & Immutable Snapshot Chain
 * Validators.
 *
 * Schema Version: `p5.13.v1`
 * Pure, deterministic, database-agnostic, browser-safe TypeScript validators.
 * Includes a self-contained FIPS 180-4 SHA-256 hex digest helper and canonical
 * ASCII JSON serializer (resolving `P5R-F12` inside P5.13 with zero external or
 * runtime-specific dependencies).
 */

import {
  DISALLOWED_PARTY_PII_FIELDS,
  PARTY_PROVISIONAL_PERMISSIONS,
  type PartyApprovalEvidenceRecord,
  type PartyEvidenceVerificationState,
  type PartyProvenanceRecord,
} from './partyIdentityContracts.ts';
import {
  MAX_HISTORY_CHANGE_SUMMARIES,
  MAX_HISTORY_COLLECTION_SIZE,
  MAX_HISTORY_EVIDENCE_REFS,
  MAX_HISTORY_ID_LENGTH,
  MAX_HISTORY_NESTING_DEPTH,
  MAX_HISTORY_PAYLOAD_BYTES,
  MAX_HISTORY_REASON_LENGTH,
  MAX_HISTORY_SCANNED_NODES,
  MAX_HISTORY_SUBJECT_LENGTH,
  MAX_HISTORY_SUMMARY_LENGTH,
  MAX_HISTORY_TEXT_LENGTH,
  RELATIONSHIP_HISTORY_CONTRACT_VERSION,
  RELATIONSHIP_HISTORY_NON_CLAIMS,
  RelationshipHistoryErrorCode,
  RelationshipHistorySeverity,
  type DeterministicTimelineResult,
  type HistoricalCorrectionEvent,
  type HistoricalCorrectionEventId,
  type HistoricalCorrectionKind,
  type HistoricalCorrectionRecord,
  type HistoricalCorrectionRequest,
  type HistoricalCorrectionStatus,
  type HistoricalCorrectionTargetKind,
  type HistoricalOccurrenceTime,
  type InteractionRecordingState,
  type RelationshipEvidenceAuthorityKind,
  type RelationshipEvidenceRef,
  type RelationshipHistoryFinding,
  type RelationshipHistoryNonClaims,
  type RelationshipHistoryScope,
  type RelationshipHistoryValidationResult,
  type RelationshipInteractionRecord,
  type RelationshipInteractionType,
  type RelationshipTimelineEntry,
  type RelationshipTimelineEntryKind,
  type RelationshipTimelineOrderBasis,
  type RelationshipVersionSnapshotRecord,
  type SnapshotAsOfLookupResult,
  type SnapshotChainCheckResult,
} from './partyRelationshipHistoryContracts.ts';
import { ActorKind, type AuthPrincipal, type TenantContext } from './security.ts';
import type { EvidenceCompletenessState } from './unifiedDistributorVisibility.ts';

// ---------------------------------------------------------------------------
// Constants & Closed Allowlists
// ---------------------------------------------------------------------------

const DEFAULT_LATE_ARRIVAL_THRESHOLD_MS = 86_400_000; // 24 hours

const SAFE_ID_PATTERN = /^[A-Za-z0-9._:-]+$/;
const SHA256_HEX_PATTERN = /^[0-9a-f]{64}$/;
const ISO_UTC_PATTERN =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?Z$/;
const DATE_ONLY_UTC_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

const PROTOTYPE_POLLUTION_KEYS: ReadonlySet<string> = new Set([
  '__proto__',
  'constructor',
  'prototype',
]);

// REM-05C (S20-PII-01): case-insensitive normalization matching Session 17
const NORMALIZED_DISALLOWED_PII_KEYS: ReadonlySet<string> = new Set(
  Array.from(DISALLOWED_PARTY_PII_FIELDS, (k) => k.toLowerCase()),
);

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

const VALID_COMPLETENESS_STATES: ReadonlySet<EvidenceCompletenessState> = new Set([
  'COMPLETE',
  'PARTIAL',
  'MISSING',
  'UNAVAILABLE',
]);

const VALID_EVIDENCE_AUTHORITY_KINDS: ReadonlySet<RelationshipEvidenceAuthorityKind> = new Set([
  'party_identity_evidence',
  'party_verification_record',
  'party_lineage_edge',
  'duplicate_candidate',
  'resolution_proposal',
  'commercial_term_snapshot',
  'external_document_pointer',
]);

const VALID_INTERACTION_TYPES: ReadonlySet<RelationshipInteractionType> = new Set([
  'onboarding_discussion',
  'commercial_terms_review',
  'contact_update_recorded',
  'outlet_visit_logged',
  'document_submission_logged',
  'hold_or_restriction_notice',
  'dispute_or_issue_logged',
  'service_followup_logged',
  'ai_advisory_summary_draft',
  'other_documented_event',
]);

const VALID_RECORDING_STATES: ReadonlySet<InteractionRecordingState> = new Set([
  'explicitly_recorded',
  'missing',
  'unavailable',
  'unverified',
]);

const VALID_CORRECTION_TARGET_KINDS: ReadonlySet<HistoricalCorrectionTargetKind> = new Set([
  'relationship_version_snapshot',
  'relationship_interaction',
  'historical_correction',
]);

const VALID_CORRECTION_KINDS: ReadonlySet<HistoricalCorrectionKind> = new Set([
  'factual_amendment',
  'timestamp_clarification',
  'evidence_link_addition',
  'retraction_preserving_original',
  'scope_clarification',
]);

const VALID_CORRECTION_STATUSES: ReadonlySet<HistoricalCorrectionStatus> = new Set([
  'proposed',
  'approved_recorded',
  'rejected',
]);

const VALID_ACTOR_KINDS: ReadonlySet<ActorKind> = new Set([
  ActorKind.HumanUser,
  ActorKind.ServiceAccount,
  ActorKind.AiAgent,
]);

const FORBIDDEN_CLAIM_TEXT_PATTERNS: readonly RegExp[] = [
  /\bcredit\s*score\b/i,
  /\bcreditworthiness\b/i,
  /\bprofitability\b/i,
  /\bguaranteed\s+roi\b/i,
  /\bauto[-\s]?verified\b/i,
  /\bapproved\s+credit\s+limit\b/i,
  /\brelationship\s+quality\s+score\b/i,
  /\brisk\s+rating\s*[:=]/i,
];

const ENTRY_KIND_RANK: Readonly<Record<RelationshipTimelineEntryKind, number>> = {
  version_snapshot: 0,
  interaction: 1,
  historical_correction: 2,
};

const EVIDENCE_REF_KEYS: ReadonlySet<string> = new Set([
  'linkId',
  'tenantId',
  'partyId',
  'relationshipRoleKind',
  'relationshipId',
  'authorityKind',
  'targetEvidenceId',
  'verificationState',
  'claimedVerifiedByReference',
  'provenance',
  'note',
  'impliesClaimVerified',
  'isExternalAuthorityVerified',
  'isCompetingEvidenceAuthority',
]);

const LINKED_REFS_KEYS: ReadonlySet<string> = new Set([
  'contactId',
  'contactAssociationId',
  'representativeDesignationId',
  'outletId',
  'commercialProfileRefId',
  'commercialTermSnapshotId',
]);

const INTERACTION_KEYS: ReadonlySet<string> = new Set([
  'interactionId',
  'tenantId',
  'partyId',
  'scope',
  'interactionType',
  'recordingState',
  'subject',
  'summary',
  'actorId',
  'actorKind',
  'aiAdvisoryOnly',
  'occurrenceTime',
  'recordedAtIso',
  'version',
  'linkedRefs',
  'evidenceRefs',
  'completeness',
  'provenance',
  'isInferredFromAbsence',
  'isEvidenceVerifiedByAi',
  'isFinancialOrCreditClaim',
  'isPersistedAuditRecord',
  'nonClaims',
]);

const SNAPSHOT_KEYS: ReadonlySet<string> = new Set([
  'relationshipVersionId',
  'tenantId',
  'partyId',
  'scope',
  'version',
  'previousVersionId',
  'payload',
  'payloadHash',
  'changeSummary',
  'changedBy',
  'changedByActorKind',
  'approvedBy',
  'approvalEvidence',
  'reason',
  'effectiveAtIso',
  'recordedAtIso',
  'effectiveWindow',
  'evidenceRefs',
  'completeness',
  'isRetroactiveMutation',
  'isPersistedAuditRecord',
  'isImmutableDatabaseStorage',
  'nonClaims',
]);

const CORRECTION_KEYS: ReadonlySet<string> = new Set([
  'correctionId',
  'tenantId',
  'partyId',
  'scope',
  'targetKind',
  'originalRecordId',
  'expectedTargetVersion',
  'supersedesCorrectionId',
  'correctionKind',
  'status',
  'reason',
  'correctedSummary',
  'correctedOccurrenceTime',
  'correctedPayloadHash',
  'evidenceRefs',
  'submitterActorId',
  'approverActorId',
  'approverActorKind',
  'approvalEvidence',
  'recordedAtIso',
  'preservesOriginalRecord',
  'isSilentOverwrite',
  'isRecordDeleted',
  'isPersistedAuditRecord',
  'isImmutableDatabaseStorage',
  'provenance',
  'nonClaims',
]);

const CORRECTION_REQUEST_KEYS: ReadonlySet<string> = new Set([
  'correction',
  'existingCorrections',
  'partyRecord',
  'partyHoldEvidence',
  'supplierRelationship',
  'customerRelationship',
  'actualTargetVersion',
  'idempotencyKey',
  'priorSubmittedIdempotencyKeys',
  'requiredPermission',
  'referenceTimeIso',
  'actor',
  'tenantContext',
]);

const TIMELINE_INPUT_KEYS: ReadonlySet<string> = new Set([
  'tenantId',
  'partyId',
  'roleKind',
  'relationshipId',
  'snapshots',
  'interactions',
  'corrections',
  'lateArrivalThresholdMs',
]);

const PROVENANCE_KEYS: ReadonlySet<string> = new Set([
  'sourceSystem',
  'sourceRefId',
  'createdBy',
  'createdAtIso',
  'updatedBy',
  'updatedAtIso',
  'isCallerSuppliedUntrusted',
  'isPersistedAuditRecord',
]);

const EFFECTIVE_WINDOW_KEYS: ReadonlySet<string> = new Set([
  'validFrom',
  'validUntil',
]);

const SUPPLIER_SCOPE_KEYS: ReadonlySet<string> = new Set([
  'roleKind',
  'supplierRelationshipId',
  'supplierId',
]);

const CUSTOMER_SCOPE_KEYS: ReadonlySet<string> = new Set([
  'roleKind',
  'customerRelationshipId',
  'customerId',
]);

const APPROVAL_KEYS: ReadonlySet<string> = new Set([
  'approvalId',
  'tenantId',
  'subjectType',
  'subjectId',
  'subjectVersion',
  'status',
  'approverActorId',
  'submitterActorId',
  'approverActorKind',
  'approverPermissionGranted',
  'decisionReason',
  'decidedAtIso',
  'expiresAtIso',
  'payloadHash',
  'isPersistedAuditRecord',
]);

const NON_CLAIMS_KEYS: ReadonlySet<string> = new Set(
  Object.keys(RELATIONSHIP_HISTORY_NON_CLAIMS),
);

// ---------------------------------------------------------------------------
// Deterministic Pure Helpers (Zero Clock / Random / Locale / External APIs)
// ---------------------------------------------------------------------------

function compareAscii(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function makeFinding(
  code: RelationshipHistoryErrorCode,
  severity: RelationshipHistorySeverity,
  field: string,
  message: string,
): RelationshipHistoryFinding {
  return Object.freeze({ code, severity, field, message });
}

function hasError(findings: readonly RelationshipHistoryFinding[]): boolean {
  return findings.some(
    (f) =>
      f.severity === RelationshipHistorySeverity.Error ||
      f.severity === RelationshipHistorySeverity.Critical,
  );
}

function makeResult<TValue>(
  value: TValue | null,
  findings: readonly RelationshipHistoryFinding[],
): RelationshipHistoryValidationResult<TValue> {
  const valid = !hasError(findings) && value !== null;
  return Object.freeze({
    valid,
    value: valid ? deepFreeze(value) : null,
    findings: Object.freeze([...findings]),
    contractVersion: RELATIONSHIP_HISTORY_CONTRACT_VERSION,
    nonClaims: RELATIONSHIP_HISTORY_NON_CLAIMS,
  });
}

function failResult<TValue>(
  findings: readonly RelationshipHistoryFinding[],
): RelationshipHistoryValidationResult<TValue> {
  return Object.freeze({
    valid: false,
    value: null,
    findings: Object.freeze([...findings]),
    contractVersion: RELATIONSHIP_HISTORY_CONTRACT_VERSION,
    nonClaims: RELATIONSHIP_HISTORY_NON_CLAIMS,
  });
}

function parseWindowStartEpochMs(value: unknown): number | null {
  return parseIsoUtcToEpochMs(value) ?? parseDateOnlyUtcToEpochMs(value);
}

function parseWindowEndEpochMs(value: unknown): number | null {
  const isoMs = parseIsoUtcToEpochMs(value);
  if (isoMs !== null) return isoMs;
  const dateMs = parseDateOnlyUtcToEpochMs(value);
  return dateMs !== null ? dateMs + 86_399_999 : null;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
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
  } else {
    const keys = Object.keys(value as Record<string, unknown>);
    for (let i = 0; i < keys.length; i += 1) {
      deepFreeze((value as Record<string, unknown>)[keys[i]], seen);
    }
  }
  return Object.freeze(value);
}

function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

function daysInMonth(year: number, month: number): number {
  switch (month) {
    case 2:
      return isLeapYear(year) ? 29 : 28;
    case 4:
    case 6:
    case 9:
    case 11:
      return 30;
    default:
      return 31;
  }
}

function daysSinceUnixEpoch(year: number, month: number, day: number): number {
  // Howard Hinnant civil-from-days inverse (exact Gregorian calendar math, zero Date API)
  const y = month <= 2 ? year - 1 : year;
  const era = Math.floor(y / 400);
  const yoe = y - era * 400;
  const mp = month > 2 ? month - 3 : month + 9;
  const doy = Math.floor((153 * mp + 2) / 5) + day - 1;
  const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
  return era * 146_097 + doe - 719_468;
}

function parseDateOnlyUtcToEpochMs(input: unknown): number | null {
  if (typeof input !== 'string') return null;
  const m = DATE_ONLY_UTC_PATTERN.exec(input);
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (year < 1900 || year > 9999) return null;
  if (month < 1 || month > 12) return null;
  if (day < 1 || day > daysInMonth(year, month)) return null;
  return daysSinceUnixEpoch(year, month, day) * 86_400_000;
}

function parseIsoUtcToEpochMs(input: unknown): number | null {
  if (typeof input !== 'string') return null;
  const m = ISO_UTC_PATTERN.exec(input);
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const hour = Number(m[4]);
  const minute = Number(m[5]);
  const second = Number(m[6]);
  const msText = m[7] ?? '0';
  const ms = Number(msText.padEnd(3, '0'));
  if (year < 1900 || year > 9999) return null;
  if (month < 1 || month > 12) return null;
  if (day < 1 || day > daysInMonth(year, month)) return null;
  if (hour < 0 || hour > 23) return null;
  if (minute < 0 || minute > 59) return null;
  if (second < 0 || second > 59) return null;
  const days = daysSinceUnixEpoch(year, month, day);
  return ((days * 24 + hour) * 60 + minute) * 60_000 + second * 1_000 + ms;
}

function pad(n: number, width: number): string {
  return String(n).padStart(width, '0');
}

function normalizeIsoUtc(input: string): string | null {
  const m = ISO_UTC_PATTERN.exec(input);
  if (!m || parseIsoUtcToEpochMs(input) === null) return null;
  const ms = (m[7] ?? '0').padEnd(3, '0');
  return `${m[1]}-${m[2]}-${m[3]}T${pad(Number(m[4]), 2)}:${pad(Number(m[5]), 2)}:${pad(Number(m[6]), 2)}.${ms}Z`;
}

function isSafeId(value: unknown, maxLen: number = MAX_HISTORY_ID_LENGTH): value is string {
  return (
    typeof value === 'string' &&
    value.length >= 1 &&
    value.length <= maxLen &&
    SAFE_ID_PATTERN.test(value)
  );
}

function isNonEmptyBoundedText(value: unknown, maxLen: number): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= maxLen;
}

function containsUnsupportedClaimText(text: string): boolean {
  for (let i = 0; i < FORBIDDEN_CLAIM_TEXT_PATTERNS.length; i += 1) {
    if (FORBIDDEN_CLAIM_TEXT_PATTERNS[i].test(text)) {
      return true;
    }
  }
  return false;
}

// ---------------------------------------------------------------------------
// Hostile-Input & PII Guard (Circular / Accessor / Prototype / Depth / PII)
// ---------------------------------------------------------------------------

function scanHostileAndPii(
  root: unknown,
  rootField: string,
  findings: RelationshipHistoryFinding[],
  checkPii: boolean = true,
): boolean {
  const active = new WeakSet<object>();
  let nodes = 0;
  let ok = true;

  function visit(node: unknown, path: string, depth: number): void {
    if (node === null || typeof node !== 'object') {
      return;
    }
    nodes += 1;
    if (nodes > MAX_HISTORY_SCANNED_NODES) {
      findings.push(
        makeFinding(
          RelationshipHistoryErrorCode.DepthOrNodeLimitExceeded,
          RelationshipHistorySeverity.Critical,
          path,
          `Input exceeds maximum scanned node limit (${MAX_HISTORY_SCANNED_NODES}).`,
        ),
      );
      ok = false;
      return;
    }
    if (depth > MAX_HISTORY_NESTING_DEPTH) {
      findings.push(
        makeFinding(
          RelationshipHistoryErrorCode.DepthOrNodeLimitExceeded,
          RelationshipHistorySeverity.Critical,
          path,
          `Input exceeds maximum nesting depth (${MAX_HISTORY_NESTING_DEPTH}).`,
        ),
      );
      ok = false;
      return;
    }
    if (active.has(node)) {
      findings.push(
        makeFinding(
          RelationshipHistoryErrorCode.CircularReference,
          RelationshipHistorySeverity.Critical,
          path,
          'Circular reference detected.',
        ),
      );
      ok = false;
      return;
    }
    if (Array.isArray(node)) {
      if (node.length > MAX_HISTORY_COLLECTION_SIZE) {
        findings.push(
          makeFinding(
            RelationshipHistoryErrorCode.CollectionLimitExceeded,
            RelationshipHistorySeverity.Error,
            path,
            `Array length (${node.length}) exceeds limit (${MAX_HISTORY_COLLECTION_SIZE}).`,
          ),
        );
        ok = false;
        return;
      }
      active.add(node);
      for (let i = 0; i < node.length; i += 1) {
        const desc = Object.getOwnPropertyDescriptor(node, String(i));
        if (desc && (typeof desc.get === 'function' || typeof desc.set === 'function')) {
          findings.push(
            makeFinding(
              RelationshipHistoryErrorCode.AccessorPropertyForbidden,
              RelationshipHistorySeverity.Critical,
              `${path}[${i}]`,
              'Accessor property is forbidden.',
            ),
          );
          ok = false;
          continue;
        }
        visit(node[i], `${path}[${i}]`, depth + 1);
        if (!ok) break;
      }
      active.delete(node);
      return;
    }
    if (!isPlainObject(node)) {
      findings.push(
        makeFinding(
          RelationshipHistoryErrorCode.MalformedInput,
          RelationshipHistorySeverity.Error,
          path,
          'Only plain objects and arrays are permitted.',
        ),
      );
      ok = false;
      return;
    }
    active.add(node);
    const keys = Reflect.ownKeys(node);
    for (let i = 0; i < keys.length; i += 1) {
      const key = keys[i];
      if (typeof key !== 'string') {
        findings.push(
          makeFinding(
            RelationshipHistoryErrorCode.MalformedInput,
            RelationshipHistorySeverity.Error,
            path,
            'Symbol keys are forbidden.',
          ),
        );
        ok = false;
        continue;
      }
      const keyPath = `${path}.${key}`;
      if (PROTOTYPE_POLLUTION_KEYS.has(key)) {
        findings.push(
          makeFinding(
            RelationshipHistoryErrorCode.PrototypePollutionKey,
            RelationshipHistorySeverity.Critical,
            keyPath,
            `Forbidden prototype key "${key}".`,
          ),
        );
        ok = false;
        continue;
      }
      if (checkPii && NORMALIZED_DISALLOWED_PII_KEYS.has(key.toLowerCase())) {
        findings.push(
          makeFinding(
            RelationshipHistoryErrorCode.DisallowedPiiField,
            RelationshipHistorySeverity.Critical,
            keyPath,
            `Disallowed PII field "${key}" is forbidden in relationship history.`,
          ),
        );
        ok = false;
        continue;
      }
      const desc = Object.getOwnPropertyDescriptor(node, key);
      if (desc && (typeof desc.get === 'function' || typeof desc.set === 'function')) {
        findings.push(
          makeFinding(
            RelationshipHistoryErrorCode.AccessorPropertyForbidden,
            RelationshipHistorySeverity.Critical,
            keyPath,
            `Accessor property "${key}" is forbidden.`,
          ),
        );
        ok = false;
        continue;
      }
      visit(node[key], keyPath, depth + 1);
      if (!ok) break;
    }
    active.delete(node);
  }

  visit(root, rootField, 0);
  return ok;
}

function checkAllowedKeys(
  obj: Record<string, unknown>,
  allowed: ReadonlySet<string>,
  field: string,
  findings: RelationshipHistoryFinding[],
): void {
  const keys = Object.keys(obj);
  for (let i = 0; i < keys.length; i += 1) {
    if (!allowed.has(keys[i])) {
      findings.push(
        makeFinding(
          RelationshipHistoryErrorCode.UnknownField,
          RelationshipHistorySeverity.Error,
          `${field}.${keys[i]}`,
          `Unknown or forbidden field "${keys[i]}".`,
        ),
      );
    }
  }
}

// ---------------------------------------------------------------------------
// P5R-F12 Resolution: Pure-TS Canonical ASCII JSON + FIPS 180-4 SHA-256 Hex
// ---------------------------------------------------------------------------

function encodeUtf8Bytes(input: string): Uint8Array {
  const out: number[] = [];
  for (let i = 0; i < input.length; i += 1) {
    let code = input.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < input.length) {
      const next = input.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        code = 0x10000 + ((code - 0xd800) << 10) + (next - 0xdc00);
        i += 1;
      }
    }
    if (code < 0x80) {
      out.push(code);
    } else if (code < 0x800) {
      out.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
    } else if (code < 0x10000) {
      out.push(
        0xe0 | (code >> 12),
        0x80 | ((code >> 6) & 0x3f),
        0x80 | (code & 0x3f),
      );
    } else {
      out.push(
        0xf0 | (code >> 18),
        0x80 | ((code >> 12) & 0x3f),
        0x80 | ((code >> 6) & 0x3f),
        0x80 | (code & 0x3f),
      );
    }
  }
  return Uint8Array.from(out);
}

const SHA256_K: readonly number[] = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
];

function rotr(value: number, bits: number): number {
  return (value >>> bits) | (value << (32 - bits));
}

/**
 * Pure-TS, browser-safe, zero-dependency FIPS 180-4 SHA-256 hex digest.
 * Resolves `P5R-F12` for P5.13 payload hashing.
 */
export function computeSha256Hex(input: string): string {
  const bytes = encodeUtf8Bytes(input);
  const bitLen = bytes.length * 8;
  const paddedLen = Math.ceil((bytes.length + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLen);
  padded.set(bytes);
  padded[bytes.length] = 0x80;

  const view = new DataView(padded.buffer);
  const highBits = Math.floor(bitLen / 0x100000000);
  const lowBits = bitLen >>> 0;
  view.setUint32(paddedLen - 8, highBits, false);
  view.setUint32(paddedLen - 4, lowBits, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;

  const w = new Uint32Array(64);

  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i += 1) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i += 1) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;

    for (let i = 0; i < 64; i += 1) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  return (
    h0.toString(16).padStart(8, '0') +
    h1.toString(16).padStart(8, '0') +
    h2.toString(16).padStart(8, '0') +
    h3.toString(16).padStart(8, '0') +
    h4.toString(16).padStart(8, '0') +
    h5.toString(16).padStart(8, '0') +
    h6.toString(16).padStart(8, '0') +
    h7.toString(16).padStart(8, '0')
  );
}

/**
 * Deterministic canonical ASCII JSON serializer with sorted object keys.
 * Rejects circular refs, accessors, prototype pollution keys, symbols,
 * functions, undefined values, and non-finite numbers.
 */
export function canonicalizeAsciiJson(
  value: unknown,
): { readonly ok: true; readonly json: string } | { readonly ok: false; readonly reason: string } {
  const active = new WeakSet<object>();
  let nodes = 0;

  function serialize(node: unknown, depth: number): string {
    if (depth > MAX_HISTORY_NESTING_DEPTH) {
      throw new Error(`Max nesting depth (${MAX_HISTORY_NESTING_DEPTH}) exceeded.`);
    }
    if (node === null) return 'null';
    if (typeof node === 'boolean') return node ? 'true' : 'false';
    if (typeof node === 'number') {
      if (!Number.isFinite(node)) {
        throw new Error('Non-finite numbers cannot be canonically serialized.');
      }
      return Object.is(node, -0) ? '0' : JSON.stringify(node);
    }
    if (typeof node === 'string') {
      return JSON.stringify(node);
    }
    if (typeof node !== 'object') {
      throw new Error(`Unsupported value type "${typeof node}" in canonical payload.`);
    }
    nodes += 1;
    if (nodes > MAX_HISTORY_SCANNED_NODES) {
      throw new Error(`Max scanned nodes (${MAX_HISTORY_SCANNED_NODES}) exceeded.`);
    }
    if (active.has(node)) {
      throw new Error('Circular reference detected in canonical payload.');
    }
    active.add(node);
    try {
      if (Array.isArray(node)) {
        if (node.length > MAX_HISTORY_COLLECTION_SIZE) {
          throw new Error(`Array length exceeds limit (${MAX_HISTORY_COLLECTION_SIZE}).`);
        }
        const parts: string[] = [];
        for (let i = 0; i < node.length; i += 1) {
          const desc = Object.getOwnPropertyDescriptor(node, String(i));
          if (desc && (typeof desc.get === 'function' || typeof desc.set === 'function')) {
            throw new Error('Accessor property forbidden in canonical payload.');
          }
          parts.push(serialize(node[i], depth + 1));
        }
        return `[${parts.join(',')}]`;
      }
      if (!isPlainObject(node)) {
        throw new Error('Only plain objects and arrays are allowed in canonical payload.');
      }
      const ownKeys = Reflect.ownKeys(node);
      const stringKeys: string[] = [];
      for (let i = 0; i < ownKeys.length; i += 1) {
        const k = ownKeys[i];
        if (typeof k !== 'string') {
          throw new Error('Symbol keys are forbidden in canonical payload.');
        }
        if (PROTOTYPE_POLLUTION_KEYS.has(k)) {
          throw new Error(`Forbidden prototype key "${k}" in canonical payload.`);
        }
        const desc = Object.getOwnPropertyDescriptor(node, k);
        if (desc && (typeof desc.get === 'function' || typeof desc.set === 'function')) {
          throw new Error(`Accessor property "${k}" forbidden in canonical payload.`);
        }
        stringKeys.push(k);
      }
      stringKeys.sort(compareAscii);
      const parts: string[] = [];
      for (let i = 0; i < stringKeys.length; i += 1) {
        const key = stringKeys[i];
        parts.push(`${JSON.stringify(key)}:${serialize(node[key], depth + 1)}`);
      }
      return `{${parts.join(',')}}`;
    } finally {
      active.delete(node);
    }
  }

  try {
    const json = serialize(value, 0);
    return { ok: true, json };
  } catch (err) {
    return { ok: false, reason: err instanceof Error ? err.message : 'Canonicalization failed.' };
  }
}

export function computeCanonicalPayloadSha256Hex(
  payload: unknown,
):
  | { readonly ok: true; readonly hash: string; readonly byteLength: number }
  | { readonly ok: false; readonly reason: string } {
  const canon = canonicalizeAsciiJson(payload);
  if (!canon.ok) {
    return canon;
  }
  const byteLength = encodeUtf8Bytes(canon.json).length;
  if (byteLength > MAX_HISTORY_PAYLOAD_BYTES) {
    return {
      ok: false,
      reason: `Canonical payload (${byteLength} bytes) exceeds maximum (${MAX_HISTORY_PAYLOAD_BYTES} bytes).`,
    };
  }
  return {
    ok: true,
    hash: computeSha256Hex(canon.json),
    byteLength,
  };
}

// ---------------------------------------------------------------------------
// Internal Shared Field Validators
// ---------------------------------------------------------------------------

function validateNonClaims(
  value: unknown,
  field: string,
  findings: RelationshipHistoryFinding[],
): value is RelationshipHistoryNonClaims {
  if (!isPlainObject(value)) {
    findings.push(
      makeFinding(
        RelationshipHistoryErrorCode.InvalidNonClaims,
        RelationshipHistorySeverity.Error,
        field,
        'nonClaims must be a plain object.',
      ),
    );
    return false;
  }
  checkAllowedKeys(value, NON_CLAIMS_KEYS, field, findings);
  const expected = RELATIONSHIP_HISTORY_NON_CLAIMS as unknown as Record<string, unknown>;
  const keys = Object.keys(expected);
  let valid = true;
  for (let i = 0; i < keys.length; i += 1) {
    const k = keys[i];
    if (value[k] !== expected[k]) {
      const code =
        k === 'isImmutableDatabaseStorage' || k === 'isAppendOnlyStorageGuaranteed'
          ? RelationshipHistoryErrorCode.ImmutableStorageClaimForbidden
          : k === 'isCompetingEventBus' ||
              k === 'isCompetingAuditEngine' ||
              k === 'isCompetingApprovalEngine' ||
              k === 'isCompetingEvidenceAuthority'
            ? RelationshipHistoryErrorCode.CompetingAuthorityClaimForbidden
            : RelationshipHistoryErrorCode.InvalidNonClaims;
      findings.push(
        makeFinding(
          code,
          RelationshipHistorySeverity.Critical,
          `${field}.${k}`,
          `nonClaims.${k} must equal ${JSON.stringify(expected[k])}.`,
        ),
      );
      valid = false;
    }
  }
  return valid;
}

function validateProvenance(
  value: unknown,
  field: string,
  findings: RelationshipHistoryFinding[],
): value is PartyProvenanceRecord {
  if (!isPlainObject(value)) {
    findings.push(
      makeFinding(
        RelationshipHistoryErrorCode.InvalidProvenance,
        RelationshipHistorySeverity.Error,
        field,
        'provenance must be a plain object.',
      ),
    );
    return false;
  }
  checkAllowedKeys(value, PROVENANCE_KEYS, field, findings);
  let valid = true;
  if (!isNonEmptyBoundedText(value.sourceSystem, MAX_HISTORY_TEXT_LENGTH)) {
    findings.push(
      makeFinding(
        RelationshipHistoryErrorCode.InvalidProvenance,
        RelationshipHistorySeverity.Error,
        `${field}.sourceSystem`,
        'sourceSystem must be a non-empty bounded string.',
      ),
    );
    valid = false;
  }
  if (!isSafeId(value.sourceRefId)) {
    findings.push(
      makeFinding(
        RelationshipHistoryErrorCode.InvalidProvenance,
        RelationshipHistorySeverity.Error,
        `${field}.sourceRefId`,
        'sourceRefId must be a valid bounded identifier.',
      ),
    );
    valid = false;
  }
  if (!isSafeId(value.createdBy)) {
    findings.push(
      makeFinding(
        RelationshipHistoryErrorCode.InvalidProvenance,
        RelationshipHistorySeverity.Error,
        `${field}.createdBy`,
        'createdBy must be a valid bounded ActorId.',
      ),
    );
    valid = false;
  }
  if (!isSafeId(value.updatedBy)) {
    findings.push(
      makeFinding(
        RelationshipHistoryErrorCode.InvalidProvenance,
        RelationshipHistorySeverity.Error,
        `${field}.updatedBy`,
        'updatedBy must be a valid bounded ActorId.',
      ),
    );
    valid = false;
  }
  const createdMs = parseIsoUtcToEpochMs(value.createdAtIso);
  const updatedMs = parseIsoUtcToEpochMs(value.updatedAtIso);
  if (createdMs === null) {
    findings.push(
      makeFinding(
        RelationshipHistoryErrorCode.InvalidTimestamp,
        RelationshipHistorySeverity.Error,
        `${field}.createdAtIso`,
        'createdAtIso must be a valid ISO-8601 UTC timestamp.',
      ),
    );
    valid = false;
  }
  if (updatedMs === null) {
    findings.push(
      makeFinding(
        RelationshipHistoryErrorCode.InvalidTimestamp,
        RelationshipHistorySeverity.Error,
        `${field}.updatedAtIso`,
        'updatedAtIso must be a valid ISO-8601 UTC timestamp.',
      ),
    );
    valid = false;
  }
  if (createdMs !== null && updatedMs !== null && updatedMs < createdMs) {
    findings.push(
      makeFinding(
        RelationshipHistoryErrorCode.TimestampRegression,
        RelationshipHistorySeverity.Error,
        `${field}.updatedAtIso`,
        'updatedAtIso cannot precede createdAtIso.',
      ),
    );
    valid = false;
  }
  if (typeof value.isCallerSuppliedUntrusted !== 'boolean') {
    findings.push(
      makeFinding(
        RelationshipHistoryErrorCode.InvalidProvenance,
        RelationshipHistorySeverity.Error,
        `${field}.isCallerSuppliedUntrusted`,
        'isCallerSuppliedUntrusted must be a boolean.',
      ),
    );
    valid = false;
  }
  if (value.isPersistedAuditRecord !== false) {
    findings.push(
      makeFinding(
        RelationshipHistoryErrorCode.ImmutableStorageClaimForbidden,
        RelationshipHistorySeverity.Critical,
        `${field}.isPersistedAuditRecord`,
        'isPersistedAuditRecord must be false without persistence infrastructure.',
      ),
    );
    valid = false;
  }
  return valid;
}

function validateScope(
  value: unknown,
  field: string,
  findings: RelationshipHistoryFinding[],
): value is RelationshipHistoryScope {
  if (!isPlainObject(value)) {
    findings.push(
      makeFinding(
        RelationshipHistoryErrorCode.InvalidScope,
        RelationshipHistorySeverity.Error,
        field,
        'scope must be a plain object.',
      ),
    );
    return false;
  }
  if (value.roleKind === 'supplier') {
    checkAllowedKeys(value, SUPPLIER_SCOPE_KEYS, field, findings);
    if (!isSafeId(value.supplierRelationshipId) || !isSafeId(value.supplierId)) {
      findings.push(
        makeFinding(
          RelationshipHistoryErrorCode.InvalidScope,
          RelationshipHistorySeverity.Error,
          field,
          'supplier scope requires valid supplierRelationshipId and supplierId.',
        ),
      );
      return false;
    }
    return true;
  }
  if (value.roleKind === 'customer') {
    checkAllowedKeys(value, CUSTOMER_SCOPE_KEYS, field, findings);
    if (!isSafeId(value.customerRelationshipId) || !isSafeId(value.customerId)) {
      findings.push(
        makeFinding(
          RelationshipHistoryErrorCode.InvalidScope,
          RelationshipHistorySeverity.Error,
          field,
          'customer scope requires valid customerRelationshipId and customerId.',
        ),
      );
      return false;
    }
    return true;
  }
  findings.push(
    makeFinding(
      RelationshipHistoryErrorCode.InvalidScope,
      RelationshipHistorySeverity.Error,
      `${field}.roleKind`,
      'roleKind must be "supplier" or "customer".',
    ),
  );
  return false;
}

function scopeRelationshipId(
  scope: RelationshipHistoryScope,
): RelationshipHistoryScope extends { readonly supplierRelationshipId: infer S }
  ? RelationshipHistoryScope extends { readonly customerRelationshipId: infer C }
    ? S | C
    : S
  : RelationshipTimelineEntry['relationshipId'] {
  return (
    scope.roleKind === 'supplier' ? scope.supplierRelationshipId : scope.customerRelationshipId
  ) as RelationshipTimelineEntry['relationshipId'];
}

function validateOccurrenceTime(
  value: unknown,
  field: string,
  findings: RelationshipHistoryFinding[],
): value is HistoricalOccurrenceTime {
  if (!isPlainObject(value)) {
    findings.push(
      makeFinding(
        RelationshipHistoryErrorCode.InvalidOccurrenceTime,
        RelationshipHistorySeverity.Error,
        field,
        'occurrenceTime must be a plain object.',
      ),
    );
    return false;
  }
  if (value.isInferredOrFabricated !== false) {
    findings.push(
      makeFinding(
        RelationshipHistoryErrorCode.FabricatedTimestampForbidden,
        RelationshipHistorySeverity.Critical,
        `${field}.isInferredOrFabricated`,
        'Fabricated or inferred historical timestamps are forbidden.',
      ),
    );
    return false;
  }
  switch (value.precision) {
    case 'exact_iso_utc':
      checkAllowedKeys(
        value,
        new Set(['precision', 'occurredAtIso', 'isInferredOrFabricated']),
        field,
        findings,
      );
      if (parseIsoUtcToEpochMs(value.occurredAtIso) === null) {
        findings.push(
          makeFinding(
            RelationshipHistoryErrorCode.InvalidTimestamp,
            RelationshipHistorySeverity.Error,
            `${field}.occurredAtIso`,
            'occurredAtIso must be a valid ISO-8601 UTC timestamp.',
          ),
        );
        return false;
      }
      return true;
    case 'date_only_utc':
      checkAllowedKeys(
        value,
        new Set(['precision', 'occurredOnDateUtc', 'isInferredOrFabricated']),
        field,
        findings,
      );
      if (parseDateOnlyUtcToEpochMs(value.occurredOnDateUtc) === null) {
        findings.push(
          makeFinding(
            RelationshipHistoryErrorCode.InvalidTimestamp,
            RelationshipHistorySeverity.Error,
            `${field}.occurredOnDateUtc`,
            'occurredOnDateUtc must be a valid YYYY-MM-DD UTC date.',
          ),
        );
        return false;
      }
      return true;
    case 'bounded_window_utc': {
      checkAllowedKeys(
        value,
        new Set(['precision', 'earliestIso', 'latestIso', 'isInferredOrFabricated']),
        field,
        findings,
      );
      const eMs = parseIsoUtcToEpochMs(value.earliestIso);
      const lMs = parseIsoUtcToEpochMs(value.latestIso);
      if (eMs === null || lMs === null || lMs < eMs) {
        findings.push(
          makeFinding(
            RelationshipHistoryErrorCode.InvalidOccurrenceTime,
            RelationshipHistorySeverity.Error,
            field,
            'bounded_window_utc requires valid earliestIso <= latestIso.',
          ),
        );
        return false;
      }
      return true;
    }
    case 'unknown_date':
      checkAllowedKeys(
        value,
        new Set(['precision', 'uncertaintyReason', 'isInferredOrFabricated']),
        field,
        findings,
      );
      if (!isNonEmptyBoundedText(value.uncertaintyReason, MAX_HISTORY_REASON_LENGTH)) {
        findings.push(
          makeFinding(
            RelationshipHistoryErrorCode.MissingReason,
            RelationshipHistorySeverity.Error,
            `${field}.uncertaintyReason`,
            'unknown_date requires a non-empty bounded uncertaintyReason.',
          ),
        );
        return false;
      }
      return true;
    default:
      findings.push(
        makeFinding(
          RelationshipHistoryErrorCode.InvalidOccurrenceTime,
          RelationshipHistorySeverity.Error,
          `${field}.precision`,
          'precision must be exact_iso_utc, date_only_utc, bounded_window_utc, or unknown_date.',
        ),
      );
      return false;
  }
}

function validateEvidenceRefInternal(
  value: unknown,
  field: string,
  findings: RelationshipHistoryFinding[],
  expected?: {
    readonly tenantId: string;
    readonly partyId: string;
    readonly roleKind: 'supplier' | 'customer';
    readonly relationshipId: string;
  },
): value is RelationshipEvidenceRef {
  if (!isPlainObject(value)) {
    findings.push(
      makeFinding(
        RelationshipHistoryErrorCode.InvalidEvidenceRef,
        RelationshipHistorySeverity.Error,
        field,
        'evidenceRef must be a plain object.',
      ),
    );
    return false;
  }
  checkAllowedKeys(value, EVIDENCE_REF_KEYS, field, findings);
  if (!isSafeId(value.linkId)) {
    findings.push(
      makeFinding(
        RelationshipHistoryErrorCode.InvalidIdentifier,
        RelationshipHistorySeverity.Error,
        `${field}.linkId`,
        'linkId must be a valid bounded identifier.',
      ),
    );
  }
  if (!isSafeId(value.tenantId)) {
    findings.push(
      makeFinding(
        RelationshipHistoryErrorCode.InvalidIdentifier,
        RelationshipHistorySeverity.Error,
        `${field}.tenantId`,
        'tenantId must be a valid bounded identifier.',
      ),
    );
  }
  if (!isSafeId(value.partyId)) {
    findings.push(
      makeFinding(
        RelationshipHistoryErrorCode.InvalidIdentifier,
        RelationshipHistorySeverity.Error,
        `${field}.partyId`,
        'partyId must be a valid bounded identifier.',
      ),
    );
  }
  if (value.relationshipRoleKind !== 'supplier' && value.relationshipRoleKind !== 'customer') {
    findings.push(
      makeFinding(
        RelationshipHistoryErrorCode.InvalidScope,
        RelationshipHistorySeverity.Error,
        `${field}.relationshipRoleKind`,
        'relationshipRoleKind must be "supplier" or "customer".',
      ),
    );
  }
  if (!isSafeId(value.relationshipId)) {
    findings.push(
      makeFinding(
        RelationshipHistoryErrorCode.InvalidIdentifier,
        RelationshipHistorySeverity.Error,
        `${field}.relationshipId`,
        'relationshipId must be a valid bounded identifier.',
      ),
    );
  }
  if (!VALID_EVIDENCE_AUTHORITY_KINDS.has(value.authorityKind as RelationshipEvidenceAuthorityKind)) {
    findings.push(
      makeFinding(
        RelationshipHistoryErrorCode.InvalidEvidenceRef,
        RelationshipHistorySeverity.Error,
        `${field}.authorityKind`,
        'Unsupported evidence authorityKind.',
      ),
    );
  }
  if (!isSafeId(value.targetEvidenceId)) {
    findings.push(
      makeFinding(
        RelationshipHistoryErrorCode.InvalidEvidenceRef,
        RelationshipHistorySeverity.Error,
        `${field}.targetEvidenceId`,
        'targetEvidenceId must be a valid bounded identifier.',
      ),
    );
  }
  if (!VALID_VERIFICATION_STATES.has(value.verificationState as PartyEvidenceVerificationState)) {
    findings.push(
      makeFinding(
        RelationshipHistoryErrorCode.InvalidEvidenceRef,
        RelationshipHistorySeverity.Error,
        `${field}.verificationState`,
        'Invalid PartyEvidenceVerificationState.',
      ),
    );
  }
  if (typeof value.claimedVerifiedByReference !== 'boolean') {
    findings.push(
      makeFinding(
        RelationshipHistoryErrorCode.InvalidEvidenceRef,
        RelationshipHistorySeverity.Error,
        `${field}.claimedVerifiedByReference`,
        'claimedVerifiedByReference must be a boolean.',
      ),
    );
  } else if (value.claimedVerifiedByReference) {
    findings.push(
      makeFinding(
        RelationshipHistoryErrorCode.UnverifiedClaimImpliedVerified,
        RelationshipHistorySeverity.Critical,
        `${field}.claimedVerifiedByReference`,
        'An evidence reference NEVER implies the underlying claim is verified.',
      ),
    );
  }
  if (
    value.authorityKind === 'external_document_pointer' &&
    value.verificationState === 'MANUALLY_REVIEWED_INTERNAL'
  ) {
    findings.push(
      makeFinding(
        RelationshipHistoryErrorCode.ContradictoryEvidenceRef,
        RelationshipHistorySeverity.Error,
        `${field}.verificationState`,
        'external_document_pointer cannot claim MANUALLY_REVIEWED_INTERNAL without an authority record.',
      ),
    );
  }
  if (value.impliesClaimVerified !== false) {
    findings.push(
      makeFinding(
        RelationshipHistoryErrorCode.UnverifiedClaimImpliedVerified,
        RelationshipHistorySeverity.Critical,
        `${field}.impliesClaimVerified`,
        'impliesClaimVerified must be false.',
      ),
    );
  }
  if (value.isExternalAuthorityVerified !== false) {
    findings.push(
      makeFinding(
        RelationshipHistoryErrorCode.UnsupportedClaimForbidden,
        RelationshipHistorySeverity.Critical,
        `${field}.isExternalAuthorityVerified`,
        'isExternalAuthorityVerified must be false.',
      ),
    );
  }
  if (value.isCompetingEvidenceAuthority !== false) {
    findings.push(
      makeFinding(
        RelationshipHistoryErrorCode.CompetingAuthorityClaimForbidden,
        RelationshipHistorySeverity.Critical,
        `${field}.isCompetingEvidenceAuthority`,
        'isCompetingEvidenceAuthority must be false.',
      ),
    );
  }
  if (value.note !== null && !isNonEmptyBoundedText(value.note, MAX_HISTORY_TEXT_LENGTH)) {
    findings.push(
      makeFinding(
        RelationshipHistoryErrorCode.InvalidEvidenceRef,
        RelationshipHistorySeverity.Error,
        `${field}.note`,
        'note must be null or a non-empty bounded string.',
      ),
    );
  }
  validateProvenance(value.provenance, `${field}.provenance`, findings);

  if (expected) {
    if (value.tenantId !== expected.tenantId) {
      findings.push(
        makeFinding(
          RelationshipHistoryErrorCode.TenantMismatch,
          RelationshipHistorySeverity.Critical,
          `${field}.tenantId`,
          'Evidence reference tenantId mismatches parent record tenantId.',
        ),
      );
    }
    if (value.partyId !== expected.partyId) {
      findings.push(
        makeFinding(
          RelationshipHistoryErrorCode.PartyMismatch,
          RelationshipHistorySeverity.Critical,
          `${field}.partyId`,
          'Evidence reference partyId mismatches parent record partyId.',
        ),
      );
    }
    if (
      value.relationshipRoleKind !== expected.roleKind ||
      value.relationshipId !== expected.relationshipId
    ) {
      findings.push(
        makeFinding(
          RelationshipHistoryErrorCode.RelationshipMismatch,
          RelationshipHistorySeverity.Critical,
          `${field}.relationshipId`,
          'Evidence reference relationship scope mismatches parent record.',
        ),
      );
    }
  }
  return !hasError(findings);
}

function validateEvidenceRefList(
  list: unknown,
  field: string,
  findings: RelationshipHistoryFinding[],
  expected: {
    readonly tenantId: string;
    readonly partyId: string;
    readonly roleKind: 'supplier' | 'customer';
    readonly relationshipId: string;
  },
): void {
  if (!Array.isArray(list)) {
    findings.push(
      makeFinding(
        RelationshipHistoryErrorCode.InvalidEvidenceRef,
        RelationshipHistorySeverity.Error,
        field,
        'evidenceRefs must be an array.',
      ),
    );
    return;
  }
  if (list.length > MAX_HISTORY_EVIDENCE_REFS) {
    findings.push(
      makeFinding(
        RelationshipHistoryErrorCode.CollectionLimitExceeded,
        RelationshipHistorySeverity.Error,
        field,
        `evidenceRefs exceeds max length (${MAX_HISTORY_EVIDENCE_REFS}).`,
      ),
    );
    return;
  }
  const seenLinkIds = new Set<string>();
  const stateByTarget = new Map<string, PartyEvidenceVerificationState>();
  for (let i = 0; i < list.length; i += 1) {
    const item = list[i];
    validateEvidenceRefInternal(item, `${field}[${i}]`, findings, expected);
    if (isPlainObject(item) && typeof item.linkId === 'string') {
      if (seenLinkIds.has(item.linkId)) {
        findings.push(
          makeFinding(
            RelationshipHistoryErrorCode.DuplicateEvidenceRef,
            RelationshipHistorySeverity.Error,
            `${field}[${i}].linkId`,
            `Duplicate evidence linkId "${item.linkId}".`,
          ),
        );
      }
      seenLinkIds.add(item.linkId);
      if (
        typeof item.authorityKind === 'string' &&
        typeof item.targetEvidenceId === 'string' &&
        VALID_VERIFICATION_STATES.has(item.verificationState as PartyEvidenceVerificationState)
      ) {
        const key = `${item.authorityKind}::${item.targetEvidenceId}`;
        const prev = stateByTarget.get(key);
        if (prev !== undefined && prev !== item.verificationState) {
          findings.push(
            makeFinding(
              RelationshipHistoryErrorCode.ContradictoryEvidenceRef,
              RelationshipHistorySeverity.Error,
              `${field}[${i}].verificationState`,
              `Contradictory verificationState for ${key} (${prev} vs ${String(item.verificationState)}).`,
            ),
          );
        }
        stateByTarget.set(key, item.verificationState as PartyEvidenceVerificationState);
      }
    }
  }
}

function validateApprovalRecordBound(
  approval: unknown,
  field: string,
  expected: {
    readonly tenantId: string;
    readonly subjectType: PartyApprovalEvidenceRecord['subjectType'];
    readonly subjectId: string;
    readonly referenceTimeMs: number | null;
    readonly approverActorId?: string;
    readonly submitterActorId?: string;
  },
  findings: RelationshipHistoryFinding[],
): boolean {
  if (!isPlainObject(approval)) {
    findings.push(
      makeFinding(
        RelationshipHistoryErrorCode.InvalidApprovalEvidence,
        RelationshipHistorySeverity.Error,
        field,
        'approvalEvidence must be a plain object.',
      ),
    );
    return false;
  }
  checkAllowedKeys(approval, APPROVAL_KEYS, field, findings);
  if (!isSafeId(approval.approvalId)) {
    findings.push(
      makeFinding(
        RelationshipHistoryErrorCode.InvalidApprovalEvidence,
        RelationshipHistorySeverity.Error,
        `${field}.approvalId`,
        'approvalId must be a valid identifier.',
      ),
    );
  }
  if (approval.tenantId !== expected.tenantId) {
    findings.push(
      makeFinding(
        RelationshipHistoryErrorCode.TenantMismatch,
        RelationshipHistorySeverity.Critical,
        `${field}.tenantId`,
        'approvalEvidence tenantId mismatch.',
      ),
    );
  }
  if (approval.subjectType !== expected.subjectType) {
    findings.push(
      makeFinding(
        RelationshipHistoryErrorCode.InvalidApprovalEvidence,
        RelationshipHistorySeverity.Error,
        `${field}.subjectType`,
        `approvalEvidence subjectType must be "${expected.subjectType}".`,
      ),
    );
  }
  if (approval.subjectId !== expected.subjectId) {
    findings.push(
      makeFinding(
        RelationshipHistoryErrorCode.InvalidApprovalEvidence,
        RelationshipHistorySeverity.Error,
        `${field}.subjectId`,
        'approvalEvidence subjectId does not match bound target.',
      ),
    );
  }
  if (approval.status !== 'approved') {
    findings.push(
      makeFinding(
        RelationshipHistoryErrorCode.InvalidApprovalEvidence,
        RelationshipHistorySeverity.Error,
        `${field}.status`,
        'approvalEvidence status must be "approved".',
      ),
    );
  }
  if (
    typeof approval.subjectVersion !== 'number' ||
    !Number.isInteger(approval.subjectVersion) ||
    approval.subjectVersion < 1
  ) {
    findings.push(
      makeFinding(
        RelationshipHistoryErrorCode.InvalidApprovalEvidence,
        RelationshipHistorySeverity.Error,
        `${field}.subjectVersion`,
        'subjectVersion must be a positive integer.',
      ),
    );
  }
  if (!isSafeId(approval.approverActorId) || !isSafeId(approval.submitterActorId)) {
    findings.push(
      makeFinding(
        RelationshipHistoryErrorCode.InvalidApprovalEvidence,
        RelationshipHistorySeverity.Error,
        field,
        'approverActorId and submitterActorId must be valid identifiers.',
      ),
    );
  } else if (approval.approverActorId === approval.submitterActorId) {
    findings.push(
      makeFinding(
        RelationshipHistoryErrorCode.SegregationOfDutiesViolation,
        RelationshipHistorySeverity.Critical,
        `${field}.approverActorId`,
        'approverActorId cannot equal submitterActorId (SoD).',
      ),
    );
  }
  if (
    expected.approverActorId !== undefined &&
    approval.approverActorId !== expected.approverActorId
  ) {
    findings.push(
      makeFinding(
        RelationshipHistoryErrorCode.InvalidApprovalEvidence,
        RelationshipHistorySeverity.Error,
        `${field}.approverActorId`,
        'approvalEvidence approverActorId mismatches expected approver.',
      ),
    );
  }
  if (
    expected.submitterActorId !== undefined &&
    approval.submitterActorId !== expected.submitterActorId
  ) {
    findings.push(
      makeFinding(
        RelationshipHistoryErrorCode.InvalidApprovalEvidence,
        RelationshipHistorySeverity.Error,
        `${field}.submitterActorId`,
        'approvalEvidence submitterActorId mismatches submitter.',
      ),
    );
  }
  if (approval.approverActorKind === ActorKind.AiAgent) {
    findings.push(
      makeFinding(
        RelationshipHistoryErrorCode.AiAuthorityForbidden,
        RelationshipHistorySeverity.Critical,
        `${field}.approverActorKind`,
        'AI agents cannot approve or authorize records (`NO_AI`).',
      ),
    );
  } else if (approval.approverActorKind !== ActorKind.HumanUser) {
    findings.push(
      makeFinding(
        RelationshipHistoryErrorCode.InvalidApprovalEvidence,
        RelationshipHistorySeverity.Error,
        `${field}.approverActorKind`,
        'approverActorKind must be human_user.',
      ),
    );
  }
  if (approval.approverPermissionGranted !== true) {
    findings.push(
      makeFinding(
        RelationshipHistoryErrorCode.PermissionDenied,
        RelationshipHistorySeverity.Error,
        `${field}.approverPermissionGranted`,
        'approverPermissionGranted must be true.',
      ),
    );
  }
  if (!isNonEmptyBoundedText(approval.decisionReason, MAX_HISTORY_REASON_LENGTH)) {
    findings.push(
      makeFinding(
        RelationshipHistoryErrorCode.MissingReason,
        RelationshipHistorySeverity.Error,
        `${field}.decisionReason`,
        'decisionReason is required.',
      ),
    );
  }
  const decidedMs = parseIsoUtcToEpochMs(approval.decidedAtIso);
  if (decidedMs === null) {
    findings.push(
      makeFinding(
        RelationshipHistoryErrorCode.InvalidTimestamp,
        RelationshipHistorySeverity.Error,
        `${field}.decidedAtIso`,
        'decidedAtIso must be a valid ISO-8601 UTC timestamp.',
      ),
    );
  }
  if (approval.expiresAtIso !== null) {
    const expMs = parseIsoUtcToEpochMs(approval.expiresAtIso);
    if (expMs === null) {
      findings.push(
        makeFinding(
          RelationshipHistoryErrorCode.InvalidTimestamp,
          RelationshipHistorySeverity.Error,
          `${field}.expiresAtIso`,
          'expiresAtIso must be null or a valid ISO-8601 UTC timestamp.',
        ),
      );
    } else if (expected.referenceTimeMs !== null && expMs < expected.referenceTimeMs) {
      findings.push(
        makeFinding(
          RelationshipHistoryErrorCode.InvalidApprovalEvidence,
          RelationshipHistorySeverity.Error,
          `${field}.expiresAtIso`,
          'approvalEvidence is expired relative to referenceTimeIso.',
        ),
      );
    }
  }
  if (
    typeof approval.payloadHash !== 'string' ||
    approval.payloadHash.trim().length === 0 ||
    approval.payloadHash.length > MAX_HISTORY_ID_LENGTH
  ) {
    findings.push(
      makeFinding(
        RelationshipHistoryErrorCode.InvalidPayloadHash,
        RelationshipHistorySeverity.Error,
        `${field}.payloadHash`,
        'payloadHash must be a non-empty bounded hash token.',
      ),
    );
  }
  if (approval.isPersistedAuditRecord !== false) {
    findings.push(
      makeFinding(
        RelationshipHistoryErrorCode.ImmutableStorageClaimForbidden,
        RelationshipHistorySeverity.Critical,
        `${field}.isPersistedAuditRecord`,
        'isPersistedAuditRecord must be false.',
      ),
    );
  }
  return !hasError(findings);
}

// ---------------------------------------------------------------------------
// Public Validator 1: RelationshipEvidenceRef
// ---------------------------------------------------------------------------

export function validateRelationshipEvidenceRef(
  input: unknown,
  expectedContext?: {
    readonly tenantId: string;
    readonly partyId: string;
    readonly roleKind: 'supplier' | 'customer';
    readonly relationshipId: string;
    readonly tenantContext?: TenantContext;
  },
): RelationshipHistoryValidationResult<RelationshipEvidenceRef> {
  const findings: RelationshipHistoryFinding[] = [];
  if (!scanHostileAndPii(input, 'evidenceRef', findings)) {
    return failResult(findings);
  }
  if (expectedContext?.tenantContext) {
    if (expectedContext.tenantContext.source === 'header_unverified') {
      findings.push(
        makeFinding(
          RelationshipHistoryErrorCode.TenantContextUnverified,
          RelationshipHistorySeverity.Critical,
          'tenantContext.source',
          'header_unverified tenant context is denied fail-closed.',
        ),
      );
    } else if (expectedContext.tenantContext.tenantId !== expectedContext.tenantId) {
      findings.push(
        makeFinding(
          RelationshipHistoryErrorCode.TenantMismatch,
          RelationshipHistorySeverity.Critical,
          'tenantContext.tenantId',
          'tenantContext.tenantId mismatches expected tenantId.',
        ),
      );
    }
  }
  validateEvidenceRefInternal(input, 'evidenceRef', findings, expectedContext);
  if (hasError(findings)) {
    return failResult(findings);
  }
  return makeResult(input as RelationshipEvidenceRef, findings);
}

// ---------------------------------------------------------------------------
// Public Validator 2: RelationshipInteractionRecord
// ---------------------------------------------------------------------------

export function validateRelationshipInteraction(
  input: unknown,
  tenantContext?: TenantContext,
): RelationshipHistoryValidationResult<RelationshipInteractionRecord> {
  const findings: RelationshipHistoryFinding[] = [];
  if (!scanHostileAndPii(input, 'interaction', findings)) {
    return failResult(findings);
  }
  if (!isPlainObject(input)) {
    findings.push(
      makeFinding(
        RelationshipHistoryErrorCode.MalformedInput,
        RelationshipHistorySeverity.Error,
        'interaction',
        'interaction must be a plain object.',
      ),
    );
    return failResult(findings);
  }
  checkAllowedKeys(input, INTERACTION_KEYS, 'interaction', findings);

  if (!isSafeId(input.interactionId)) {
    findings.push(
      makeFinding(
        RelationshipHistoryErrorCode.InvalidIdentifier,
        RelationshipHistorySeverity.Error,
        'interaction.interactionId',
        'interactionId must be a valid bounded identifier.',
      ),
    );
  }
  if (!isSafeId(input.tenantId)) {
    findings.push(
      makeFinding(
        RelationshipHistoryErrorCode.InvalidIdentifier,
        RelationshipHistorySeverity.Error,
        'interaction.tenantId',
        'tenantId must be a valid bounded identifier.',
      ),
    );
  }
  if (tenantContext) {
    if (tenantContext.source === 'header_unverified') {
      findings.push(
        makeFinding(
          RelationshipHistoryErrorCode.TenantContextUnverified,
          RelationshipHistorySeverity.Critical,
          'tenantContext.source',
          'header_unverified tenant context is denied fail-closed.',
        ),
      );
    } else if (tenantContext.tenantId !== input.tenantId) {
      findings.push(
        makeFinding(
          RelationshipHistoryErrorCode.TenantMismatch,
          RelationshipHistorySeverity.Critical,
          'interaction.tenantId',
          'interaction tenantId mismatches verified tenantContext.',
        ),
      );
    }
  }
  if (!isSafeId(input.partyId)) {
    findings.push(
      makeFinding(
        RelationshipHistoryErrorCode.InvalidIdentifier,
        RelationshipHistorySeverity.Error,
        'interaction.partyId',
        'partyId must be a valid bounded identifier.',
      ),
    );
  }

  const scopeOk = validateScope(input.scope, 'interaction.scope', findings);

  if (!VALID_INTERACTION_TYPES.has(input.interactionType as RelationshipInteractionType)) {
    findings.push(
      makeFinding(
        RelationshipHistoryErrorCode.InvalidInteraction,
        RelationshipHistorySeverity.Error,
        'interaction.interactionType',
        'Unsupported interactionType.',
      ),
    );
  }
  if (!VALID_RECORDING_STATES.has(input.recordingState as InteractionRecordingState)) {
    findings.push(
      makeFinding(
        RelationshipHistoryErrorCode.InvalidRecordingState,
        RelationshipHistorySeverity.Error,
        'interaction.recordingState',
        'recordingState must be explicitly_recorded, missing, unavailable, or unverified.',
      ),
    );
  }
  if (!isNonEmptyBoundedText(input.subject, MAX_HISTORY_SUBJECT_LENGTH)) {
    findings.push(
      makeFinding(
        RelationshipHistoryErrorCode.InvalidInteraction,
        RelationshipHistorySeverity.Error,
        'interaction.subject',
        'subject must be a non-empty bounded string.',
      ),
    );
  } else if (containsUnsupportedClaimText(input.subject)) {
    findings.push(
      makeFinding(
        RelationshipHistoryErrorCode.UnsupportedClaimForbidden,
        RelationshipHistorySeverity.Critical,
        'interaction.subject',
        'Unsupported financial, creditworthiness, or quality claim text detected.',
      ),
    );
  }
  if (!isNonEmptyBoundedText(input.summary, MAX_HISTORY_SUMMARY_LENGTH)) {
    findings.push(
      makeFinding(
        RelationshipHistoryErrorCode.InvalidInteraction,
        RelationshipHistorySeverity.Error,
        'interaction.summary',
        'summary must be a non-empty bounded string.',
      ),
    );
  } else if (containsUnsupportedClaimText(input.summary)) {
    findings.push(
      makeFinding(
        RelationshipHistoryErrorCode.UnsupportedClaimForbidden,
        RelationshipHistorySeverity.Critical,
        'interaction.summary',
        'Unsupported financial, creditworthiness, or quality claim text detected.',
      ),
    );
  }

  if (!isSafeId(input.actorId)) {
    findings.push(
      makeFinding(
        RelationshipHistoryErrorCode.InvalidIdentifier,
        RelationshipHistorySeverity.Error,
        'interaction.actorId',
        'actorId must be a valid bounded identifier.',
      ),
    );
  }
  if (!VALID_ACTOR_KINDS.has(input.actorKind as ActorKind)) {
    findings.push(
      makeFinding(
        RelationshipHistoryErrorCode.InvalidInteraction,
        RelationshipHistorySeverity.Error,
        'interaction.actorKind',
        'actorKind must be human_user, service_account, or ai_agent.',
      ),
    );
  }
  if (typeof input.aiAdvisoryOnly !== 'boolean') {
    findings.push(
      makeFinding(
        RelationshipHistoryErrorCode.InvalidInteraction,
        RelationshipHistorySeverity.Error,
        'interaction.aiAdvisoryOnly',
        'aiAdvisoryOnly must be a boolean.',
      ),
    );
  }
  // AI may ONLY create advisory draft summaries, NEVER authoritative recorded interactions
  if (input.actorKind === ActorKind.AiAgent) {
    if (
      input.aiAdvisoryOnly !== true ||
      input.interactionType !== 'ai_advisory_summary_draft' ||
      input.recordingState !== 'unverified'
    ) {
      findings.push(
        makeFinding(
          RelationshipHistoryErrorCode.AiAuthorityForbidden,
          RelationshipHistorySeverity.Critical,
          'interaction.actorKind',
          'AI agents may emit unverified ai_advisory_summary_draft records with aiAdvisoryOnly=true only.',
        ),
      );
    }
  }
  if (input.interactionType === 'ai_advisory_summary_draft' && input.aiAdvisoryOnly !== true) {
    findings.push(
      makeFinding(
        RelationshipHistoryErrorCode.AiAuthorityForbidden,
        RelationshipHistorySeverity.Critical,
        'interaction.aiAdvisoryOnly',
        'ai_advisory_summary_draft must set aiAdvisoryOnly=true.',
      ),
    );
  }

  validateOccurrenceTime(input.occurrenceTime, 'interaction.occurrenceTime', findings);
  if (parseIsoUtcToEpochMs(input.recordedAtIso) === null) {
    findings.push(
      makeFinding(
        RelationshipHistoryErrorCode.InvalidTimestamp,
        RelationshipHistorySeverity.Error,
        'interaction.recordedAtIso',
        'recordedAtIso must be a valid ISO-8601 UTC timestamp.',
      ),
    );
  }
  if (
    typeof input.version !== 'number' ||
    !Number.isInteger(input.version) ||
    input.version < 1
  ) {
    findings.push(
      makeFinding(
        RelationshipHistoryErrorCode.InvalidVersion,
        RelationshipHistorySeverity.Error,
        'interaction.version',
        'version must be a positive integer.',
      ),
    );
  }

  // Linked entity references (pointer-only — zero duplication)
  if (!isPlainObject(input.linkedRefs)) {
    findings.push(
      makeFinding(
        RelationshipHistoryErrorCode.MalformedInput,
        RelationshipHistorySeverity.Error,
        'interaction.linkedRefs',
        'linkedRefs must be a plain object.',
      ),
    );
  } else {
    checkAllowedKeys(input.linkedRefs, LINKED_REFS_KEYS, 'interaction.linkedRefs', findings);
    for (const key of LINKED_REFS_KEYS) {
      const val = input.linkedRefs[key];
      if (val !== null && !isSafeId(val)) {
        findings.push(
          makeFinding(
            RelationshipHistoryErrorCode.InvalidIdentifier,
            RelationshipHistorySeverity.Error,
            `interaction.linkedRefs.${key}`,
            `${key} must be null or a valid bounded identifier.`,
          ),
        );
      }
    }
  }

  if (scopeOk && typeof input.tenantId === 'string' && typeof input.partyId === 'string') {
    const scope = input.scope as RelationshipHistoryScope;
    validateEvidenceRefList(input.evidenceRefs, 'interaction.evidenceRefs', findings, {
      tenantId: input.tenantId,
      partyId: input.partyId,
      roleKind: scope.roleKind,
      relationshipId: scopeRelationshipId(scope),
    });
  }

  if (!VALID_COMPLETENESS_STATES.has(input.completeness as EvidenceCompletenessState)) {
    findings.push(
      makeFinding(
        RelationshipHistoryErrorCode.InvalidCompletenessState,
        RelationshipHistorySeverity.Error,
        'interaction.completeness',
        'completeness must be complete, partial, missing, or unavailable.',
      ),
    );
  }

  validateProvenance(input.provenance, 'interaction.provenance', findings);

  if (input.isInferredFromAbsence !== false) {
    findings.push(
      makeFinding(
        RelationshipHistoryErrorCode.InferredInteractionForbidden,
        RelationshipHistorySeverity.Critical,
        'interaction.isInferredFromAbsence',
        'Inferred undocumented interactions are forbidden.',
      ),
    );
  }
  if (input.isEvidenceVerifiedByAi !== false) {
    findings.push(
      makeFinding(
        RelationshipHistoryErrorCode.AiAuthorityForbidden,
        RelationshipHistorySeverity.Critical,
        'interaction.isEvidenceVerifiedByAi',
        'AI cannot verify evidence.',
      ),
    );
  }
  if (input.isFinancialOrCreditClaim !== false) {
    findings.push(
      makeFinding(
        RelationshipHistoryErrorCode.UnsupportedClaimForbidden,
        RelationshipHistorySeverity.Critical,
        'interaction.isFinancialOrCreditClaim',
        'Interactions cannot assert financial or credit claims.',
      ),
    );
  }
  if (input.isPersistedAuditRecord !== false) {
    findings.push(
      makeFinding(
        RelationshipHistoryErrorCode.ImmutableStorageClaimForbidden,
        RelationshipHistorySeverity.Critical,
        'interaction.isPersistedAuditRecord',
        'isPersistedAuditRecord must be false.',
      ),
    );
  }
  validateNonClaims(input.nonClaims, 'interaction.nonClaims', findings);

  if (hasError(findings)) {
    return failResult(findings);
  }
  return makeResult(input as unknown as RelationshipInteractionRecord, findings);
}

// ---------------------------------------------------------------------------
// Public Validator 3: RelationshipVersionSnapshot & Chain Integrity
// ---------------------------------------------------------------------------

function validateSnapshotInternal(
  input: unknown,
  field: string,
  findings: RelationshipHistoryFinding[],
): input is RelationshipVersionSnapshotRecord {
  if (!isPlainObject(input)) {
    findings.push(
      makeFinding(
        RelationshipHistoryErrorCode.MalformedInput,
        RelationshipHistorySeverity.Error,
        field,
        'Snapshot must be a plain object.',
      ),
    );
    return false;
  }
  checkAllowedKeys(input, SNAPSHOT_KEYS, field, findings);

  if (!isSafeId(input.relationshipVersionId)) {
    findings.push(
      makeFinding(
        RelationshipHistoryErrorCode.InvalidIdentifier,
        RelationshipHistorySeverity.Error,
        `${field}.relationshipVersionId`,
        'relationshipVersionId must be a valid bounded identifier.',
      ),
    );
  }
  if (!isSafeId(input.tenantId)) {
    findings.push(
      makeFinding(
        RelationshipHistoryErrorCode.InvalidIdentifier,
        RelationshipHistorySeverity.Error,
        `${field}.tenantId`,
        'tenantId must be a valid bounded identifier.',
      ),
    );
  }
  if (!isSafeId(input.partyId)) {
    findings.push(
      makeFinding(
        RelationshipHistoryErrorCode.InvalidIdentifier,
        RelationshipHistorySeverity.Error,
        `${field}.partyId`,
        'partyId must be a valid bounded identifier.',
      ),
    );
  }
  const scopeOk = validateScope(input.scope, `${field}.scope`, findings);

  if (
    typeof input.version !== 'number' ||
    !Number.isInteger(input.version) ||
    input.version < 1
  ) {
    findings.push(
      makeFinding(
        RelationshipHistoryErrorCode.InvalidVersion,
        RelationshipHistorySeverity.Error,
        `${field}.version`,
        'version must be a positive integer.',
      ),
    );
  }
  if (input.version === 1 && input.previousVersionId !== null) {
    findings.push(
      makeFinding(
        RelationshipHistoryErrorCode.BrokenPreviousVersionLink,
        RelationshipHistorySeverity.Error,
        `${field}.previousVersionId`,
        'Version 1 snapshot must have previousVersionId = null.',
      ),
    );
  } else if (
    typeof input.version === 'number' &&
    input.version > 1 &&
    !isSafeId(input.previousVersionId)
  ) {
    findings.push(
      makeFinding(
        RelationshipHistoryErrorCode.BrokenPreviousVersionLink,
        RelationshipHistorySeverity.Error,
        `${field}.previousVersionId`,
        'Snapshot with version > 1 requires a valid previousVersionId.',
      ),
    );
  }

  if (!isPlainObject(input.payload)) {
    findings.push(
      makeFinding(
        RelationshipHistoryErrorCode.MalformedInput,
        RelationshipHistorySeverity.Error,
        `${field}.payload`,
        'payload must be a plain object.',
      ),
    );
  } else if (typeof input.payloadHash !== 'string' || !SHA256_HEX_PATTERN.test(input.payloadHash)) {
    findings.push(
      makeFinding(
        RelationshipHistoryErrorCode.InvalidPayloadHash,
        RelationshipHistorySeverity.Error,
        `${field}.payloadHash`,
        'payloadHash must be a lowercase 64-character SHA-256 hex digest.',
      ),
    );
  } else {
    const computed = computeCanonicalPayloadSha256Hex(input.payload);
    if (!computed.ok) {
      findings.push(
        makeFinding(
          RelationshipHistoryErrorCode.PayloadLimitExceeded,
          RelationshipHistorySeverity.Error,
          `${field}.payload`,
          computed.reason,
        ),
      );
    } else if (computed.hash !== input.payloadHash) {
      findings.push(
        makeFinding(
          RelationshipHistoryErrorCode.PayloadHashMismatch,
          RelationshipHistorySeverity.Critical,
          `${field}.payloadHash`,
          'payloadHash does not match canonical ASCII JSON SHA-256 digest of payload.',
        ),
      );
    }
  }

  if (!Array.isArray(input.changeSummary) || input.changeSummary.length === 0) {
    findings.push(
      makeFinding(
        RelationshipHistoryErrorCode.MissingRequiredEvidence,
        RelationshipHistorySeverity.Error,
        `${field}.changeSummary`,
        'changeSummary must be a non-empty array of bounded strings.',
      ),
    );
  } else if (input.changeSummary.length > MAX_HISTORY_CHANGE_SUMMARIES) {
    findings.push(
      makeFinding(
        RelationshipHistoryErrorCode.CollectionLimitExceeded,
        RelationshipHistorySeverity.Error,
        `${field}.changeSummary`,
        `changeSummary exceeds limit (${MAX_HISTORY_CHANGE_SUMMARIES}).`,
      ),
    );
  } else {
    for (let i = 0; i < input.changeSummary.length; i += 1) {
      if (!isNonEmptyBoundedText(input.changeSummary[i], MAX_HISTORY_TEXT_LENGTH)) {
        findings.push(
          makeFinding(
            RelationshipHistoryErrorCode.TextLimitExceeded,
            RelationshipHistorySeverity.Error,
            `${field}.changeSummary[${i}]`,
            'Each changeSummary entry must be a non-empty bounded string.',
          ),
        );
      }
    }
  }

  if (!isSafeId(input.changedBy)) {
    findings.push(
      makeFinding(
        RelationshipHistoryErrorCode.InvalidIdentifier,
        RelationshipHistorySeverity.Error,
        `${field}.changedBy`,
        'changedBy must be a valid ActorId.',
      ),
    );
  }
  if (input.changedByActorKind === ActorKind.AiAgent) {
    findings.push(
      makeFinding(
        RelationshipHistoryErrorCode.AiAuthorityForbidden,
        RelationshipHistorySeverity.Critical,
        `${field}.changedByActorKind`,
        'AI agents cannot record authoritative relationship version snapshots (`NO_AI`).',
      ),
    );
  } else if (!VALID_ACTOR_KINDS.has(input.changedByActorKind as ActorKind)) {
    findings.push(
      makeFinding(
        RelationshipHistoryErrorCode.InvalidInteraction,
        RelationshipHistorySeverity.Error,
        `${field}.changedByActorKind`,
        'changedByActorKind must be human_user or service_account.',
      ),
    );
  }

  const effMs = parseIsoUtcToEpochMs(input.effectiveAtIso);
  const recMs = parseIsoUtcToEpochMs(input.recordedAtIso);
  if (effMs === null) {
    findings.push(
      makeFinding(
        RelationshipHistoryErrorCode.InvalidTimestamp,
        RelationshipHistorySeverity.Error,
        `${field}.effectiveAtIso`,
        'effectiveAtIso must be a valid ISO-8601 UTC timestamp.',
      ),
    );
  }
  if (recMs === null) {
    findings.push(
      makeFinding(
        RelationshipHistoryErrorCode.InvalidTimestamp,
        RelationshipHistorySeverity.Error,
        `${field}.recordedAtIso`,
        'recordedAtIso must be a valid ISO-8601 UTC timestamp.',
      ),
    );
  }

  if (input.approvedBy !== null && !isSafeId(input.approvedBy)) {
    findings.push(
      makeFinding(
        RelationshipHistoryErrorCode.InvalidIdentifier,
        RelationshipHistorySeverity.Error,
        `${field}.approvedBy`,
        'approvedBy must be null or a valid ActorId.',
      ),
    );
  }
  if (input.approvedBy !== null && input.approvedBy === input.changedBy) {
    findings.push(
      makeFinding(
        RelationshipHistoryErrorCode.SegregationOfDutiesViolation,
        RelationshipHistorySeverity.Critical,
        `${field}.approvedBy`,
        'approvedBy cannot equal changedBy (SoD).',
      ),
    );
  }
  if (input.approvalEvidence !== null && scopeOk && typeof input.tenantId === 'string') {
    const scope = input.scope as RelationshipHistoryScope;
    const expectedSubject =
      scope.roleKind === 'supplier'
        ? 'supplier_relationship_lifecycle'
        : 'customer_relationship_lifecycle';
    validateApprovalRecordBound(
      input.approvalEvidence,
      `${field}.approvalEvidence`,
      {
        tenantId: input.tenantId,
        subjectType: expectedSubject,
        subjectId: scopeRelationshipId(scope),
        referenceTimeMs: recMs,
        approverActorId: typeof input.approvedBy === 'string' ? input.approvedBy : undefined,
        submitterActorId: typeof input.changedBy === 'string' ? input.changedBy : undefined,
      },
      findings,
    );
  }

  if (!isNonEmptyBoundedText(input.reason, MAX_HISTORY_REASON_LENGTH)) {
    findings.push(
      makeFinding(
        RelationshipHistoryErrorCode.MissingReason,
        RelationshipHistorySeverity.Error,
        `${field}.reason`,
        'reason is required.',
      ),
    );
  }

  if (!isPlainObject(input.effectiveWindow)) {
    findings.push(
      makeFinding(
        RelationshipHistoryErrorCode.InvalidEffectiveWindow,
        RelationshipHistorySeverity.Error,
        `${field}.effectiveWindow`,
        'effectiveWindow must be a plain object.',
      ),
    );
  } else {
    checkAllowedKeys(input.effectiveWindow, EFFECTIVE_WINDOW_KEYS, `${field}.effectiveWindow`, findings);
    const fromMs = parseWindowStartEpochMs(input.effectiveWindow.validFrom);
    const toRaw = input.effectiveWindow.validUntil;
    const toMs = toRaw === null ? null : parseWindowEndEpochMs(toRaw);
    if (fromMs === null || (toRaw !== null && toMs === null)) {
      findings.push(
        makeFinding(
          RelationshipHistoryErrorCode.InvalidEffectiveWindow,
          RelationshipHistorySeverity.Error,
          `${field}.effectiveWindow`,
          'effectiveWindow validFrom/validUntil must be valid ISO-8601 UTC or YYYY-MM-DD strings (or null for validUntil).',
        ),
      );
    } else if (toMs !== null && toMs < fromMs) {
      findings.push(
        makeFinding(
          RelationshipHistoryErrorCode.InvalidEffectiveWindow,
          RelationshipHistorySeverity.Error,
          `${field}.effectiveWindow.validUntil`,
          'validUntil cannot precede validFrom.',
        ),
      );
    }
  }

  if (scopeOk && typeof input.tenantId === 'string' && typeof input.partyId === 'string') {
    const scope = input.scope as RelationshipHistoryScope;
    validateEvidenceRefList(input.evidenceRefs, `${field}.evidenceRefs`, findings, {
      tenantId: input.tenantId,
      partyId: input.partyId,
      roleKind: scope.roleKind,
      relationshipId: scopeRelationshipId(scope),
    });
  }

  if (!VALID_COMPLETENESS_STATES.has(input.completeness as EvidenceCompletenessState)) {
    findings.push(
      makeFinding(
        RelationshipHistoryErrorCode.InvalidCompletenessState,
        RelationshipHistorySeverity.Error,
        `${field}.completeness`,
        'Invalid completeness state.',
      ),
    );
  }
  if (input.isRetroactiveMutation !== false) {
    findings.push(
      makeFinding(
        RelationshipHistoryErrorCode.RetroactiveMutationForbidden,
        RelationshipHistorySeverity.Critical,
        `${field}.isRetroactiveMutation`,
        'Retroactive in-place mutation of historical snapshots is forbidden.',
      ),
    );
  }
  if (input.isPersistedAuditRecord !== false) {
    findings.push(
      makeFinding(
        RelationshipHistoryErrorCode.ImmutableStorageClaimForbidden,
        RelationshipHistorySeverity.Critical,
        `${field}.isPersistedAuditRecord`,
        'isPersistedAuditRecord must be false without DB persistence.',
      ),
    );
  }
  if (input.isImmutableDatabaseStorage !== false) {
    findings.push(
      makeFinding(
        RelationshipHistoryErrorCode.ImmutableStorageClaimForbidden,
        RelationshipHistorySeverity.Critical,
        `${field}.isImmutableDatabaseStorage`,
        'isImmutableDatabaseStorage must be false without immutable DB storage.',
      ),
    );
  }
  validateNonClaims(input.nonClaims, `${field}.nonClaims`, findings);

  return !hasError(findings);
}

export function validateRelationshipVersionSnapshot(
  input: unknown,
): RelationshipHistoryValidationResult<RelationshipVersionSnapshotRecord> {
  const findings: RelationshipHistoryFinding[] = [];
  if (!scanHostileAndPii(input, 'snapshot', findings)) {
    return failResult(findings);
  }
  validateSnapshotInternal(input, 'snapshot', findings);
  if (hasError(findings)) {
    return failResult(findings);
  }
  return makeResult(input as RelationshipVersionSnapshotRecord, findings);
}

export function validateRelationshipSnapshotChain(
  snapshots: unknown,
): RelationshipHistoryValidationResult<SnapshotChainCheckResult> {
  const findings: RelationshipHistoryFinding[] = [];
  if (!scanHostileAndPii(snapshots, 'snapshots', findings)) {
    return failResult(findings);
  }
  if (!Array.isArray(snapshots)) {
    findings.push(
      makeFinding(
        RelationshipHistoryErrorCode.MalformedInput,
        RelationshipHistorySeverity.Error,
        'snapshots',
        'snapshots must be an array.',
      ),
    );
    return failResult(findings);
  }
  if (snapshots.length === 0) {
    return makeResult(
      {
        valid: true,
        snapshotCount: 0,
        headVersionId: null,
        headVersion: null,
        isDatabaseUnique: false,
        isPersistedAuditRecord: false,
        findings: [],
      },
      findings,
    );
  }

  for (let i = 0; i < snapshots.length; i += 1) {
    validateSnapshotInternal(snapshots[i], `snapshots[${i}]`, findings);
  }
  if (hasError(findings)) {
    return failResult(findings);
  }

  const typed = snapshots as RelationshipVersionSnapshotRecord[];
  const baseTenant = typed[0].tenantId;
  const baseParty = typed[0].partyId;
  const baseRole = typed[0].scope.roleKind;
  const baseRelId = scopeRelationshipId(typed[0].scope);

  const seenIds = new Set<string>();
  const seenVersions = new Set<number>();

  for (let i = 0; i < typed.length; i += 1) {
    const snap = typed[i];
    if (seenIds.has(snap.relationshipVersionId)) {
      findings.push(
        makeFinding(
          RelationshipHistoryErrorCode.DuplicateSnapshotId,
          RelationshipHistorySeverity.Critical,
          `snapshots[${i}].relationshipVersionId`,
          `Duplicate relationshipVersionId "${snap.relationshipVersionId}".`,
        ),
      );
    }
    seenIds.add(snap.relationshipVersionId);

    if (seenVersions.has(snap.version)) {
      findings.push(
        makeFinding(
          RelationshipHistoryErrorCode.VersionGapOrRegression,
          RelationshipHistorySeverity.Critical,
          `snapshots[${i}].version`,
          `Duplicate version number ${snap.version} in snapshot chain.`,
        ),
      );
    }
    seenVersions.add(snap.version);

    if (snap.tenantId !== baseTenant) {
      findings.push(
        makeFinding(
          RelationshipHistoryErrorCode.TenantMismatch,
          RelationshipHistorySeverity.Critical,
          `snapshots[${i}].tenantId`,
          'Snapshot chain mixes tenantIds.',
        ),
      );
    }
    if (snap.partyId !== baseParty) {
      findings.push(
        makeFinding(
          RelationshipHistoryErrorCode.PartyMismatch,
          RelationshipHistorySeverity.Critical,
          `snapshots[${i}].partyId`,
          'Snapshot chain mixes partyIds.',
        ),
      );
    }
    if (snap.scope.roleKind !== baseRole || scopeRelationshipId(snap.scope) !== baseRelId) {
      findings.push(
        makeFinding(
          RelationshipHistoryErrorCode.RelationshipMismatch,
          RelationshipHistorySeverity.Critical,
          `snapshots[${i}].scope`,
          'Snapshot chain mixes relationship scopes.',
        ),
      );
    }

    if (i === 0) {
      if (snap.version !== 1) {
        findings.push(
          makeFinding(
            RelationshipHistoryErrorCode.VersionGapOrRegression,
            RelationshipHistorySeverity.Error,
            `snapshots[0].version`,
            `First snapshot version must be 1 (got ${snap.version}).`,
          ),
        );
      }
      if (snap.previousVersionId !== null) {
        findings.push(
          makeFinding(
            RelationshipHistoryErrorCode.BrokenPreviousVersionLink,
            RelationshipHistorySeverity.Error,
            `snapshots[0].previousVersionId`,
            'First snapshot previousVersionId must be null.',
          ),
        );
      }
    } else {
      const prev = typed[i - 1];
      if (snap.version !== prev.version + 1) {
        findings.push(
          makeFinding(
            RelationshipHistoryErrorCode.VersionGapOrRegression,
            RelationshipHistorySeverity.Critical,
            `snapshots[${i}].version`,
            `Expected sequential version ${prev.version + 1}, got ${snap.version}.`,
          ),
        );
      }
      if (snap.previousVersionId !== prev.relationshipVersionId) {
        findings.push(
          makeFinding(
            RelationshipHistoryErrorCode.BrokenPreviousVersionLink,
            RelationshipHistorySeverity.Critical,
            `snapshots[${i}].previousVersionId`,
            `previousVersionId must match preceding snapshot "${prev.relationshipVersionId}".`,
          ),
        );
      }
      const prevEffMs = parseIsoUtcToEpochMs(prev.effectiveAtIso) ?? 0;
      const curEffMs = parseIsoUtcToEpochMs(snap.effectiveAtIso) ?? 0;
      if (curEffMs < prevEffMs) {
        findings.push(
          makeFinding(
            RelationshipHistoryErrorCode.TimestampRegression,
            RelationshipHistorySeverity.Critical,
            `snapshots[${i}].effectiveAtIso`,
            'effectiveAtIso regressed relative to preceding snapshot.',
          ),
        );
      }
      const prevRecMs = parseIsoUtcToEpochMs(prev.recordedAtIso) ?? 0;
      const curRecMs = parseIsoUtcToEpochMs(snap.recordedAtIso) ?? 0;
      if (curRecMs < prevRecMs) {
        findings.push(
          makeFinding(
            RelationshipHistoryErrorCode.TimestampRegression,
            RelationshipHistorySeverity.Critical,
            `snapshots[${i}].recordedAtIso`,
            'recordedAtIso regressed relative to preceding snapshot.',
          ),
        );
      }
    }
  }

  if (hasError(findings)) {
    return failResult(findings);
  }
  const head = typed[typed.length - 1];
  return makeResult(
    {
      valid: true,
      snapshotCount: typed.length,
      headVersionId: head.relationshipVersionId,
      headVersion: head.version,
      isDatabaseUnique: false,
      isPersistedAuditRecord: false,
      findings: [],
    },
    findings,
  );
}

export function lookupSnapshotAsOf(
  snapshots: unknown,
  asOfIso: unknown,
): RelationshipHistoryValidationResult<SnapshotAsOfLookupResult> {
  const findings: RelationshipHistoryFinding[] = [];
  const asOfMs = parseIsoUtcToEpochMs(asOfIso);
  if (asOfMs === null || typeof asOfIso !== 'string') {
    findings.push(
      makeFinding(
        RelationshipHistoryErrorCode.InvalidTimestamp,
        RelationshipHistorySeverity.Error,
        'asOfIso',
        'asOfIso must be a valid ISO-8601 UTC timestamp.',
      ),
    );
    return failResult(findings);
  }
  const chainCheck = validateRelationshipSnapshotChain(snapshots);
  if (!chainCheck.valid) {
    return failResult(chainCheck.findings);
  }
  const typed = snapshots as RelationshipVersionSnapshotRecord[];
  const matches: RelationshipVersionSnapshotRecord[] = [];
  for (let i = 0; i < typed.length; i += 1) {
    const snap = typed[i];
    const fromMs = parseWindowStartEpochMs(snap.effectiveWindow.validFrom);
    const toMs =
      snap.effectiveWindow.validUntil === null
        ? null
        : parseWindowEndEpochMs(snap.effectiveWindow.validUntil);
    if (fromMs !== null && fromMs <= asOfMs && (toMs === null || asOfMs <= toMs)) {
      matches.push(snap);
    }
  }
  if (matches.length === 0) {
    return makeResult(
      {
        found: false,
        asOfIso,
        snapshot: null,
        resolutionState: 'NO_EFFECTIVE_SNAPSHOT',
        findings: [],
      },
      findings,
    );
  }
  if (matches.length > 1) {
    findings.push(
      makeFinding(
        RelationshipHistoryErrorCode.InvalidEffectiveWindow,
        RelationshipHistorySeverity.Critical,
        'snapshots',
        `Multiple (${matches.length}) snapshots match asOfIso "${asOfIso}" — ambiguous overlap.`,
      ),
    );
    return failResult(findings);
  }
  return makeResult(
    {
      found: true,
      asOfIso,
      snapshot: matches[0],
      resolutionState: 'FOUND',
      findings: [],
    },
    findings,
  );
}

// ---------------------------------------------------------------------------
// Public Validator 4: Historical Corrections & Cycle Detection
// ---------------------------------------------------------------------------

function detectCorrectionCycle(
  records: readonly HistoricalCorrectionRecord[],
): string | null {
  const byId = new Map<string, HistoricalCorrectionRecord>();
  for (let i = 0; i < records.length; i += 1) {
    byId.set(records[i].correctionId, records[i]);
  }
  for (let i = 0; i < records.length; i += 1) {
    const visited = new Set<string>();
    let current: HistoricalCorrectionRecord | undefined = records[i];
    while (current) {
      if (visited.has(current.correctionId)) {
        return current.correctionId;
      }
      visited.add(current.correctionId);
      if (
        current.targetKind === 'historical_correction' &&
        current.originalRecordId === current.correctionId
      ) {
        return current.correctionId;
      }
      if (current.supersedesCorrectionId !== null) {
        current = byId.get(current.supersedesCorrectionId);
      } else if (current.targetKind === 'historical_correction') {
        current = byId.get(current.originalRecordId);
      } else {
        break;
      }
    }
  }
  return null;
}

function validateCorrectionRecordInternal(
  input: unknown,
  field: string,
  findings: RelationshipHistoryFinding[],
): input is HistoricalCorrectionRecord {
  if (!isPlainObject(input)) {
    findings.push(
      makeFinding(
        RelationshipHistoryErrorCode.MalformedInput,
        RelationshipHistorySeverity.Error,
        field,
        'correction must be a plain object.',
      ),
    );
    return false;
  }
  checkAllowedKeys(input, CORRECTION_KEYS, field, findings);

  if (!isSafeId(input.correctionId)) {
    findings.push(
      makeFinding(
        RelationshipHistoryErrorCode.InvalidIdentifier,
        RelationshipHistorySeverity.Error,
        `${field}.correctionId`,
        'correctionId must be a valid bounded identifier.',
      ),
    );
  }
  if (!isSafeId(input.tenantId)) {
    findings.push(
      makeFinding(
        RelationshipHistoryErrorCode.InvalidIdentifier,
        RelationshipHistorySeverity.Error,
        `${field}.tenantId`,
        'tenantId must be a valid bounded identifier.',
      ),
    );
  }
  if (!isSafeId(input.partyId)) {
    findings.push(
      makeFinding(
        RelationshipHistoryErrorCode.InvalidIdentifier,
        RelationshipHistorySeverity.Error,
        `${field}.partyId`,
        'partyId must be a valid bounded identifier.',
      ),
    );
  }
  const scopeOk = validateScope(input.scope, `${field}.scope`, findings);

  if (!VALID_CORRECTION_TARGET_KINDS.has(input.targetKind as HistoricalCorrectionTargetKind)) {
    findings.push(
      makeFinding(
        RelationshipHistoryErrorCode.InvalidCorrectionTarget,
        RelationshipHistorySeverity.Error,
        `${field}.targetKind`,
        'Invalid targetKind.',
      ),
    );
  }
  if (!isSafeId(input.originalRecordId)) {
    findings.push(
      makeFinding(
        RelationshipHistoryErrorCode.InvalidCorrectionTarget,
        RelationshipHistorySeverity.Error,
        `${field}.originalRecordId`,
        'originalRecordId must be a valid bounded identifier.',
      ),
    );
  }
  if (
    typeof input.originalRecordId === 'string' &&
    typeof input.correctionId === 'string' &&
    input.originalRecordId === input.correctionId
  ) {
    findings.push(
      makeFinding(
        RelationshipHistoryErrorCode.CorrectionLineageCycle,
        RelationshipHistorySeverity.Critical,
        `${field}.originalRecordId`,
        'Correction cannot reference itself as originalRecordId.',
      ),
    );
  }
  if (
    typeof input.supersedesCorrectionId === 'string' &&
    typeof input.correctionId === 'string' &&
    input.supersedesCorrectionId === input.correctionId
  ) {
    findings.push(
      makeFinding(
        RelationshipHistoryErrorCode.CorrectionLineageCycle,
        RelationshipHistorySeverity.Critical,
        `${field}.supersedesCorrectionId`,
        'Correction cannot supersede itself.',
      ),
    );
  } else if (input.supersedesCorrectionId !== null && !isSafeId(input.supersedesCorrectionId)) {
    findings.push(
      makeFinding(
        RelationshipHistoryErrorCode.InvalidCorrectionTarget,
        RelationshipHistorySeverity.Error,
        `${field}.supersedesCorrectionId`,
        'supersedesCorrectionId must be null or a valid bounded identifier.',
      ),
    );
  }

  if (
    typeof input.expectedTargetVersion !== 'number' ||
    !Number.isInteger(input.expectedTargetVersion) ||
    input.expectedTargetVersion < 1
  ) {
    findings.push(
      makeFinding(
        RelationshipHistoryErrorCode.InvalidVersion,
        RelationshipHistorySeverity.Error,
        `${field}.expectedTargetVersion`,
        'expectedTargetVersion must be a positive integer.',
      ),
    );
  }
  if (!VALID_CORRECTION_KINDS.has(input.correctionKind as HistoricalCorrectionKind)) {
    findings.push(
      makeFinding(
        RelationshipHistoryErrorCode.MalformedInput,
        RelationshipHistorySeverity.Error,
        `${field}.correctionKind`,
        'Invalid correctionKind.',
      ),
    );
  }
  if (!VALID_CORRECTION_STATUSES.has(input.status as HistoricalCorrectionStatus)) {
    findings.push(
      makeFinding(
        RelationshipHistoryErrorCode.MalformedInput,
        RelationshipHistorySeverity.Error,
        `${field}.status`,
        'Invalid correction status.',
      ),
    );
  }
  if (!isNonEmptyBoundedText(input.reason, MAX_HISTORY_REASON_LENGTH)) {
    findings.push(
      makeFinding(
        RelationshipHistoryErrorCode.MissingReason,
        RelationshipHistorySeverity.Error,
        `${field}.reason`,
        'reason is required for historical corrections.',
      ),
    );
  }
  if (!isNonEmptyBoundedText(input.correctedSummary, MAX_HISTORY_SUMMARY_LENGTH)) {
    findings.push(
      makeFinding(
        RelationshipHistoryErrorCode.TextLimitExceeded,
        RelationshipHistorySeverity.Error,
        `${field}.correctedSummary`,
        'correctedSummary must be a non-empty bounded string.',
      ),
    );
  } else if (containsUnsupportedClaimText(input.correctedSummary)) {
    findings.push(
      makeFinding(
        RelationshipHistoryErrorCode.UnsupportedClaimForbidden,
        RelationshipHistorySeverity.Critical,
        `${field}.correctedSummary`,
        'Unsupported financial, creditworthiness, or quality claim text detected.',
      ),
    );
  }

  if (input.correctedOccurrenceTime !== null) {
    validateOccurrenceTime(
      input.correctedOccurrenceTime,
      `${field}.correctedOccurrenceTime`,
      findings,
    );
  }
  if (
    input.correctedPayloadHash !== null &&
    (typeof input.correctedPayloadHash !== 'string' ||
      !SHA256_HEX_PATTERN.test(input.correctedPayloadHash))
  ) {
    findings.push(
      makeFinding(
        RelationshipHistoryErrorCode.InvalidPayloadHash,
        RelationshipHistorySeverity.Error,
        `${field}.correctedPayloadHash`,
        'correctedPayloadHash must be null or a lowercase 64-char SHA-256 hex digest.',
      ),
    );
  }

  if (scopeOk && typeof input.tenantId === 'string' && typeof input.partyId === 'string') {
    const scope = input.scope as RelationshipHistoryScope;
    validateEvidenceRefList(input.evidenceRefs, `${field}.evidenceRefs`, findings, {
      tenantId: input.tenantId,
      partyId: input.partyId,
      roleKind: scope.roleKind,
      relationshipId: scopeRelationshipId(scope),
    });
  }
  if (
    input.correctionKind === 'evidence_link_addition' &&
    Array.isArray(input.evidenceRefs) &&
    input.evidenceRefs.length === 0
  ) {
    findings.push(
      makeFinding(
        RelationshipHistoryErrorCode.MissingRequiredEvidence,
        RelationshipHistorySeverity.Error,
        `${field}.evidenceRefs`,
        'evidence_link_addition corrections require at least one evidenceRef.',
      ),
    );
  }

  if (!isSafeId(input.submitterActorId)) {
    findings.push(
      makeFinding(
        RelationshipHistoryErrorCode.InvalidIdentifier,
        RelationshipHistorySeverity.Error,
        `${field}.submitterActorId`,
        'submitterActorId must be a valid ActorId.',
      ),
    );
  }
  const recMs = parseIsoUtcToEpochMs(input.recordedAtIso);
  if (recMs === null) {
    findings.push(
      makeFinding(
        RelationshipHistoryErrorCode.InvalidTimestamp,
        RelationshipHistorySeverity.Error,
        `${field}.recordedAtIso`,
        'recordedAtIso must be a valid ISO-8601 UTC timestamp.',
      ),
    );
  }

  if (input.approverActorKind === ActorKind.AiAgent) {
    findings.push(
      makeFinding(
        RelationshipHistoryErrorCode.AiAuthorityForbidden,
        RelationshipHistorySeverity.Critical,
        `${field}.approverActorKind`,
        'AI agents cannot approve historical corrections (`NO_AI`).',
      ),
    );
  }
  if (
    input.approverActorId !== null &&
    input.approverActorId === input.submitterActorId
  ) {
    findings.push(
      makeFinding(
        RelationshipHistoryErrorCode.SegregationOfDutiesViolation,
        RelationshipHistorySeverity.Critical,
        `${field}.approverActorId`,
        'approverActorId cannot equal submitterActorId (SoD).',
      ),
    );
  }

  if (input.status === 'approved_recorded') {
    if (!isSafeId(input.approverActorId) || input.approverActorKind !== ActorKind.HumanUser) {
      findings.push(
        makeFinding(
          RelationshipHistoryErrorCode.InvalidApprovalEvidence,
          RelationshipHistorySeverity.Error,
          `${field}.approverActorId`,
          'approved_recorded corrections require a human_user approverActorId.',
        ),
      );
    }
    if (input.approvalEvidence === null) {
      findings.push(
        makeFinding(
          RelationshipHistoryErrorCode.InvalidApprovalEvidence,
          RelationshipHistorySeverity.Error,
          `${field}.approvalEvidence`,
          'approved_recorded corrections require bound approvalEvidence.',
        ),
      );
    } else if (scopeOk && typeof input.tenantId === 'string') {
      const scope = input.scope as RelationshipHistoryScope;
      const expectedSubject =
        scope.roleKind === 'supplier'
          ? 'supplier_relationship_lifecycle'
          : 'customer_relationship_lifecycle';
      validateApprovalRecordBound(
        input.approvalEvidence,
        `${field}.approvalEvidence`,
        {
          tenantId: input.tenantId,
          subjectType: expectedSubject,
          subjectId: scopeRelationshipId(scope),
          referenceTimeMs: recMs,
          approverActorId:
            typeof input.approverActorId === 'string' ? input.approverActorId : undefined,
          submitterActorId:
            typeof input.submitterActorId === 'string' ? input.submitterActorId : undefined,
        },
        findings,
      );
    }
  }

  if (input.preservesOriginalRecord !== true) {
    findings.push(
      makeFinding(
        RelationshipHistoryErrorCode.SilentOverwriteForbidden,
        RelationshipHistorySeverity.Critical,
        `${field}.preservesOriginalRecord`,
        'preservesOriginalRecord must be true.',
      ),
    );
  }
  if (input.isSilentOverwrite !== false) {
    findings.push(
      makeFinding(
        RelationshipHistoryErrorCode.SilentOverwriteForbidden,
        RelationshipHistorySeverity.Critical,
        `${field}.isSilentOverwrite`,
        'Silent overwrite of historical records is forbidden.',
      ),
    );
  }
  if (input.isRecordDeleted !== false) {
    findings.push(
      makeFinding(
        RelationshipHistoryErrorCode.DeletionForbidden,
        RelationshipHistorySeverity.Critical,
        `${field}.isRecordDeleted`,
        'Deletion of historical records is forbidden.',
      ),
    );
  }
  if (input.isPersistedAuditRecord !== false) {
    findings.push(
      makeFinding(
        RelationshipHistoryErrorCode.ImmutableStorageClaimForbidden,
        RelationshipHistorySeverity.Critical,
        `${field}.isPersistedAuditRecord`,
        'isPersistedAuditRecord must be false without DB persistence.',
      ),
    );
  }
  if (input.isImmutableDatabaseStorage !== false) {
    findings.push(
      makeFinding(
        RelationshipHistoryErrorCode.ImmutableStorageClaimForbidden,
        RelationshipHistorySeverity.Critical,
        `${field}.isImmutableDatabaseStorage`,
        'isImmutableDatabaseStorage must be false without immutable DB storage.',
      ),
    );
  }
  validateProvenance(input.provenance, `${field}.provenance`, findings);
  validateNonClaims(input.nonClaims, `${field}.nonClaims`, findings);

  return !hasError(findings);
}

export function validateHistoricalCorrectionRecord(
  input: unknown,
): RelationshipHistoryValidationResult<HistoricalCorrectionRecord> {
  const findings: RelationshipHistoryFinding[] = [];
  if (!scanHostileAndPii(input, 'correction', findings)) {
    return failResult(findings);
  }
  validateCorrectionRecordInternal(input, 'correction', findings);
  if (hasError(findings)) {
    return failResult(findings);
  }
  return makeResult(input as HistoricalCorrectionRecord, findings);
}

export function validateHistoricalCorrectionRequest(
  input: unknown,
): RelationshipHistoryValidationResult<HistoricalCorrectionEvent> {
  const findings: RelationshipHistoryFinding[] = [];
  if (!scanHostileAndPii(input, 'request', findings)) {
    return failResult(findings);
  }
  if (!isPlainObject(input)) {
    findings.push(
      makeFinding(
        RelationshipHistoryErrorCode.MalformedInput,
        RelationshipHistorySeverity.Error,
        'request',
        'request must be a plain object.',
      ),
    );
    return failResult(findings);
  }
  checkAllowedKeys(input, CORRECTION_REQUEST_KEYS, 'request', findings);

  const req = input as unknown as HistoricalCorrectionRequest;
  const corrOk = validateCorrectionRecordInternal(req.correction, 'request.correction', findings);
  if (!corrOk) {
    return failResult(findings);
  }

  // Tenant context gate
  if (!isPlainObject(req.tenantContext)) {
    findings.push(
      makeFinding(
        RelationshipHistoryErrorCode.TenantContextUnverified,
        RelationshipHistorySeverity.Critical,
        'request.tenantContext',
        'tenantContext is required.',
      ),
    );
  } else if (req.tenantContext.source === 'header_unverified') {
    findings.push(
      makeFinding(
        RelationshipHistoryErrorCode.TenantContextUnverified,
        RelationshipHistorySeverity.Critical,
        'request.tenantContext.source',
        'header_unverified tenant context is denied fail-closed.',
      ),
    );
  } else if (req.tenantContext.tenantId !== req.correction.tenantId) {
    findings.push(
      makeFinding(
        RelationshipHistoryErrorCode.TenantMismatch,
        RelationshipHistorySeverity.Critical,
        'request.tenantContext.tenantId',
        'tenantContext.tenantId mismatches correction.tenantId.',
      ),
    );
  }

  // Actor, NO_AI, permission & SoD gate
  const actor = req.actor as AuthPrincipal | undefined;
  if (!isPlainObject(actor)) {
    findings.push(
      makeFinding(
        RelationshipHistoryErrorCode.PermissionDenied,
        RelationshipHistorySeverity.Critical,
        'request.actor',
        'actor is required.',
      ),
    );
  } else {
    if (actor.actorKind === ActorKind.AiAgent) {
      findings.push(
        makeFinding(
          RelationshipHistoryErrorCode.AiAuthorityForbidden,
          RelationshipHistorySeverity.Critical,
          'request.actor.actorKind',
          'AI agents cannot authorize or execute historical corrections (`NO_AI`).',
        ),
      );
    }
    if (actor.tenantId !== req.correction.tenantId) {
      findings.push(
        makeFinding(
          RelationshipHistoryErrorCode.TenantMismatch,
          RelationshipHistorySeverity.Critical,
          'request.actor.tenantId',
          'actor tenantId mismatches correction tenantId.',
        ),
      );
    }
    const perms = Array.isArray(actor.permissions) ? actor.permissions : [];
    const reqPerm = req.requiredPermission ?? PARTY_PROVISIONAL_PERMISSIONS.REVIEW;
    if (!perms.includes(reqPerm) || reqPerm !== PARTY_PROVISIONAL_PERMISSIONS.REVIEW) {
      findings.push(
        makeFinding(
          RelationshipHistoryErrorCode.PermissionDenied,
          RelationshipHistorySeverity.Critical,
          'request.requiredPermission',
          `Actor lacks required canonical permission (${PARTY_PROVISIONAL_PERMISSIONS.REVIEW}).`,
        ),
      );
    }
    if (actor.actorId === req.correction.submitterActorId) {
      findings.push(
        makeFinding(
          RelationshipHistoryErrorCode.SegregationOfDutiesViolation,
          RelationshipHistorySeverity.Critical,
          'request.actor.actorId',
          'Executing/approving actor cannot equal submitterActorId (SoD).',
        ),
      );
    }
  }

  // Party & relationship scope binding
  if (!isPlainObject(req.partyRecord)) {
    findings.push(
      makeFinding(
        RelationshipHistoryErrorCode.PartyMismatch,
        RelationshipHistorySeverity.Error,
        'request.partyRecord',
        'partyRecord is required.',
      ),
    );
  } else {
    if (req.partyRecord.tenantId !== req.correction.tenantId) {
      findings.push(
        makeFinding(
          RelationshipHistoryErrorCode.TenantMismatch,
          RelationshipHistorySeverity.Critical,
          'request.partyRecord.tenantId',
          'partyRecord tenantId mismatch.',
        ),
      );
    }
    if (req.partyRecord.partyId !== req.correction.partyId) {
      findings.push(
        makeFinding(
          RelationshipHistoryErrorCode.PartyMismatch,
          RelationshipHistorySeverity.Critical,
          'request.partyRecord.partyId',
          'partyRecord partyId mismatch.',
        ),
      );
    }
  }

  if (req.correction.scope.roleKind === 'supplier') {
    if (
      !isPlainObject(req.supplierRelationship) ||
      req.supplierRelationship.supplierRelationshipId !== req.correction.scope.supplierRelationshipId ||
      req.supplierRelationship.supplierId !== req.correction.scope.supplierId ||
      req.supplierRelationship.tenantId !== req.correction.tenantId ||
      req.supplierRelationship.partyId !== req.correction.partyId
    ) {
      findings.push(
        makeFinding(
          RelationshipHistoryErrorCode.RelationshipMismatch,
          RelationshipHistorySeverity.Critical,
          'request.supplierRelationship',
          'supplierRelationship does not match correction scope/tenant/party.',
        ),
      );
    }
  } else {
    if (
      !isPlainObject(req.customerRelationship) ||
      req.customerRelationship.customerRelationshipId !== req.correction.scope.customerRelationshipId ||
      req.customerRelationship.customerId !== req.correction.scope.customerId ||
      req.customerRelationship.tenantId !== req.correction.tenantId ||
      req.customerRelationship.partyId !== req.correction.partyId
    ) {
      findings.push(
        makeFinding(
          RelationshipHistoryErrorCode.RelationshipMismatch,
          RelationshipHistorySeverity.Critical,
          'request.customerRelationship',
          'customerRelationship does not match correction scope/tenant/party.',
        ),
      );
    }
  }

  // Strict PARTY_HOLD enforcement (including WSB-V2-OBS-01 binding parity: status + subjectId)
  const refMs = parseIsoUtcToEpochMs(req.referenceTimeIso);
  if (refMs === null) {
    findings.push(
      makeFinding(
        RelationshipHistoryErrorCode.InvalidTimestamp,
        RelationshipHistorySeverity.Error,
        'request.referenceTimeIso',
        'referenceTimeIso must be a valid ISO-8601 UTC timestamp.',
      ),
    );
  }
  const partyOnHold =
    (isPlainObject(req.partyRecord) && req.partyRecord.lifecycleStatus === 'restricted_hold') ||
    (isPlainObject(req.partyHoldEvidence) && req.partyHoldEvidence.isHoldActive === true);
  if (partyOnHold) {
    const rel = isPlainObject(req.partyHoldEvidence)
      ? req.partyHoldEvidence.releaseApprovalEvidence
      : null;
    if (rel === null) {
      findings.push(
        makeFinding(
          RelationshipHistoryErrorCode.PartyHoldRestricted,
          RelationshipHistorySeverity.Critical,
          'request.partyHoldEvidence.releaseApprovalEvidence',
          'PARTY_HOLD blocks correction execution until valid party_hold_release approval is provided.',
        ),
      );
    } else {
      validateApprovalRecordBound(
        rel,
        'request.partyHoldEvidence.releaseApprovalEvidence',
        {
          tenantId: req.correction.tenantId,
          subjectType: 'party_hold_release',
          subjectId: req.correction.partyId,
          referenceTimeMs: refMs,
        },
        findings,
      );
    }
  }

  // Optimistic version check
  if (
    typeof req.actualTargetVersion !== 'number' ||
    !Number.isInteger(req.actualTargetVersion) ||
    req.actualTargetVersion !== req.correction.expectedTargetVersion
  ) {
    findings.push(
      makeFinding(
        RelationshipHistoryErrorCode.StaleExpectedVersion,
        RelationshipHistorySeverity.Critical,
        'request.actualTargetVersion',
        `expectedTargetVersion (${req.correction.expectedTargetVersion}) mismatches actualTargetVersion (${String(req.actualTargetVersion)}).`,
      ),
    );
  }

  // Contract-level replay/idempotency check (`isDurableIdempotency: false`)
  if (!isSafeId(req.idempotencyKey)) {
    findings.push(
      makeFinding(
        RelationshipHistoryErrorCode.InvalidIdentifier,
        RelationshipHistorySeverity.Error,
        'request.idempotencyKey',
        'idempotencyKey must be a valid bounded identifier.',
      ),
    );
  } else if (
    Array.isArray(req.priorSubmittedIdempotencyKeys) &&
    req.priorSubmittedIdempotencyKeys.includes(req.idempotencyKey)
  ) {
    findings.push(
      makeFinding(
        RelationshipHistoryErrorCode.ReplayedRequest,
        RelationshipHistorySeverity.Critical,
        'request.idempotencyKey',
        'Duplicate/replayed correction request rejected at contract level (isDurableIdempotency: false).',
      ),
    );
  }

  // Lineage, duplicate & contradiction checks against existingCorrections
  if (!Array.isArray(req.existingCorrections)) {
    findings.push(
      makeFinding(
        RelationshipHistoryErrorCode.MalformedInput,
        RelationshipHistorySeverity.Error,
        'request.existingCorrections',
        'existingCorrections must be an array.',
      ),
    );
  } else {
    const validExisting: HistoricalCorrectionRecord[] = [];
    for (let i = 0; i < req.existingCorrections.length; i += 1) {
      const item = req.existingCorrections[i];
      validateCorrectionRecordInternal(item, `request.existingCorrections[${i}]`, findings);
      if (isPlainObject(item)) {
        const rec = item as unknown as HistoricalCorrectionRecord;
        validExisting.push(rec);
        if (rec.correctionId === req.correction.correctionId) {
          findings.push(
            makeFinding(
              RelationshipHistoryErrorCode.DuplicateCorrectionId,
              RelationshipHistorySeverity.Critical,
              'request.correction.correctionId',
              `Duplicate correctionId "${req.correction.correctionId}".`,
            ),
          );
        }
        if (
          rec.originalRecordId === req.correction.originalRecordId &&
          rec.expectedTargetVersion === req.correction.expectedTargetVersion &&
          rec.status === 'approved_recorded' &&
          req.correction.supersedesCorrectionId !== rec.correctionId
        ) {
          findings.push(
            makeFinding(
              RelationshipHistoryErrorCode.ContradictoryCorrection,
              RelationshipHistorySeverity.Critical,
              'request.correction.supersedesCorrectionId',
              `Contradictory correction for "${req.correction.originalRecordId}" must explicitly supersede "${rec.correctionId}".`,
            ),
          );
        }
      }
    }
    if (
      req.correction.supersedesCorrectionId !== null &&
      !validExisting.some((c) => c.correctionId === req.correction.supersedesCorrectionId)
    ) {
      findings.push(
        makeFinding(
          RelationshipHistoryErrorCode.InvalidCorrectionTarget,
          RelationshipHistorySeverity.Error,
          'request.correction.supersedesCorrectionId',
          `supersedesCorrectionId "${req.correction.supersedesCorrectionId}" not found in existingCorrections.`,
        ),
      );
    }
    const cycleId = detectCorrectionCycle([...validExisting, req.correction]);
    if (cycleId !== null) {
      findings.push(
        makeFinding(
          RelationshipHistoryErrorCode.CorrectionLineageCycle,
          RelationshipHistorySeverity.Critical,
          'request.correction',
          `Correction lineage cycle detected involving "${cycleId}".`,
        ),
      );
    }
  }

  // Bound approvalEvidence validation if not already validated inside approved_recorded
  if (req.correction.status === 'proposed') {
    findings.push(
      makeFinding(
        RelationshipHistoryErrorCode.InvalidApprovalEvidence,
        RelationshipHistorySeverity.Error,
        'request.correction.status',
        'Correction execution requires status "approved_recorded" with bound approvalEvidence.',
      ),
    );
  }

  if (hasError(findings)) {
    return failResult(findings);
  }

  const event: HistoricalCorrectionEvent = {
    eventId: `hcev_${req.correction.correctionId}` as HistoricalCorrectionEventId,
    tenantId: req.correction.tenantId,
    correctionId: req.correction.correctionId,
    partyId: req.correction.partyId,
    originalRecordId: req.correction.originalRecordId,
    expectedTargetVersion: req.correction.expectedTargetVersion,
    actorId: req.actor.actorId,
    actorKind: req.actor.actorKind,
    reason: req.correction.reason,
    idempotencyKey: req.idempotencyKey,
    recordedAtIso: req.correction.recordedAtIso,
    preservesOriginalRecord: true,
    isSilentOverwrite: false,
    isRecordDeleted: false,
    isDurableIdempotency: false,
    isPersistedAuditRecord: false,
  };
  return makeResult(event, findings);
}

// ---------------------------------------------------------------------------
// Public Validator 5: Deterministic Timeline Builder (Zero Chronology Rewrite)
// ---------------------------------------------------------------------------

function resolveOrderKey(
  occ: HistoricalOccurrenceTime,
  recordedAtIso: string,
): {
  readonly orderBasis: RelationshipTimelineOrderBasis;
  readonly sortOccurrenceKey: string;
  readonly occurrenceEpochMs: number;
  readonly isDateUncertain: boolean;
} {
  if (occ.precision === 'exact_iso_utc') {
    const norm = normalizeIsoUtc(occ.occurredAtIso) ?? occ.occurredAtIso;
    return {
      orderBasis: 'exact_occurrence_iso',
      sortOccurrenceKey: norm,
      occurrenceEpochMs: parseIsoUtcToEpochMs(occ.occurredAtIso) ?? 0,
      isDateUncertain: false,
    };
  }
  if (occ.precision === 'date_only_utc') {
    return {
      orderBasis: 'date_only_utc',
      sortOccurrenceKey: `${occ.occurredOnDateUtc}T00:00:00.000Z`,
      occurrenceEpochMs: parseDateOnlyUtcToEpochMs(occ.occurredOnDateUtc) ?? 0,
      isDateUncertain: true,
    };
  }
  if (occ.precision === 'bounded_window_utc') {
    const norm = normalizeIsoUtc(occ.earliestIso) ?? occ.earliestIso;
    return {
      orderBasis: 'bounded_window_earliest_iso',
      sortOccurrenceKey: norm,
      occurrenceEpochMs: parseIsoUtcToEpochMs(occ.earliestIso) ?? 0,
      isDateUncertain: true,
    };
  }
  const normRec = normalizeIsoUtc(recordedAtIso) ?? recordedAtIso;
  return {
    orderBasis: 'unknown_date_recorded_fallback',
    sortOccurrenceKey: normRec,
    occurrenceEpochMs: parseIsoUtcToEpochMs(recordedAtIso) ?? 0,
    isDateUncertain: true,
  };
}

function hasOnlyUnverifiedEvidence(refs: readonly RelationshipEvidenceRef[]): boolean {
  if (refs.length === 0) return false;
  return refs.every((r) => r.verificationState !== 'MANUALLY_REVIEWED_INTERNAL');
}

export function buildDeterministicRelationshipTimeline(
  input: unknown,
): RelationshipHistoryValidationResult<DeterministicTimelineResult> {
  const findings: RelationshipHistoryFinding[] = [];
  if (!scanHostileAndPii(input, 'timeline', findings)) {
    return failResult(findings);
  }
  if (!isPlainObject(input)) {
    findings.push(
      makeFinding(
        RelationshipHistoryErrorCode.MalformedInput,
        RelationshipHistorySeverity.Error,
        'timeline',
        'timeline input must be a plain object.',
      ),
    );
    return failResult(findings);
  }
  checkAllowedKeys(input, TIMELINE_INPUT_KEYS, 'timeline', findings);

  if (!isSafeId(input.tenantId) || !isSafeId(input.partyId) || !isSafeId(input.relationshipId)) {
    findings.push(
      makeFinding(
        RelationshipHistoryErrorCode.InvalidIdentifier,
        RelationshipHistorySeverity.Error,
        'timeline',
        'tenantId, partyId, and relationshipId must be valid identifiers.',
      ),
    );
  }
  if (input.roleKind !== 'supplier' && input.roleKind !== 'customer') {
    findings.push(
      makeFinding(
        RelationshipHistoryErrorCode.InvalidScope,
        RelationshipHistorySeverity.Error,
        'timeline.roleKind',
        'roleKind must be "supplier" or "customer".',
      ),
    );
  }
  const thresholdMs =
    input.lateArrivalThresholdMs === undefined
      ? DEFAULT_LATE_ARRIVAL_THRESHOLD_MS
      : input.lateArrivalThresholdMs;
  if (
    typeof thresholdMs !== 'number' ||
    !Number.isInteger(thresholdMs) ||
    thresholdMs < 0
  ) {
    findings.push(
      makeFinding(
        RelationshipHistoryErrorCode.MalformedInput,
        RelationshipHistorySeverity.Error,
        'timeline.lateArrivalThresholdMs',
        'lateArrivalThresholdMs must be a non-negative integer.',
      ),
    );
  }

  const snapList = Array.isArray(input.snapshots) ? input.snapshots : null;
  const intList = Array.isArray(input.interactions) ? input.interactions : null;
  const corrList = Array.isArray(input.corrections) ? input.corrections : null;
  if (!snapList || !intList || !corrList) {
    findings.push(
      makeFinding(
        RelationshipHistoryErrorCode.MalformedInput,
        RelationshipHistorySeverity.Error,
        'timeline',
        'snapshots, interactions, and corrections must all be arrays.',
      ),
    );
    return failResult(findings);
  }

  if (snapList.length > 0) {
    const chainRes = validateRelationshipSnapshotChain(snapList);
    if (!chainRes.valid) {
      findings.push(...chainRes.findings);
    }
  }
  for (let i = 0; i < intList.length; i += 1) {
    const res = validateRelationshipInteraction(intList[i]);
    if (!res.valid) {
      findings.push(...res.findings);
    }
  }
  for (let i = 0; i < corrList.length; i += 1) {
    const res = validateHistoricalCorrectionRecord(corrList[i]);
    if (!res.valid) {
      findings.push(...res.findings);
    }
  }
  if (hasError(findings)) {
    return failResult(findings);
  }

  const tenantId = input.tenantId as string;
  const partyId = input.partyId as string;
  const roleKind = input.roleKind as 'supplier' | 'customer';
  const relationshipId = input.relationshipId as string;

  const snaps = snapList as RelationshipVersionSnapshotRecord[];
  const ints = intList as RelationshipInteractionRecord[];
  const corrs = corrList as HistoricalCorrectionRecord[];

  const knownSnapIds = new Set<string>();
  const knownIntIds = new Set<string>();
  const knownCorrIds = new Set<string>();

  for (let i = 0; i < snaps.length; i += 1) {
    const s = snaps[i];
    if (s.tenantId !== tenantId) {
      findings.push(
        makeFinding(
          RelationshipHistoryErrorCode.TenantMismatch,
          RelationshipHistorySeverity.Critical,
          `timeline.snapshots[${i}].tenantId`,
          'Snapshot tenantId mismatches timeline tenantId.',
        ),
      );
    }
    if (s.partyId !== partyId) {
      findings.push(
        makeFinding(
          RelationshipHistoryErrorCode.PartyMismatch,
          RelationshipHistorySeverity.Critical,
          `timeline.snapshots[${i}].partyId`,
          'Snapshot partyId mismatches timeline partyId.',
        ),
      );
    }
    if (s.scope.roleKind !== roleKind || scopeRelationshipId(s.scope) !== relationshipId) {
      findings.push(
        makeFinding(
          RelationshipHistoryErrorCode.RelationshipMismatch,
          RelationshipHistorySeverity.Critical,
          `timeline.snapshots[${i}].scope`,
          'Snapshot relationship scope mismatches timeline scope.',
        ),
      );
    }
    knownSnapIds.add(s.relationshipVersionId);
  }

  for (let i = 0; i < ints.length; i += 1) {
    const it = ints[i];
    if (knownIntIds.has(it.interactionId)) {
      findings.push(
        makeFinding(
          RelationshipHistoryErrorCode.DuplicateInteractionId,
          RelationshipHistorySeverity.Critical,
          `timeline.interactions[${i}].interactionId`,
          `Duplicate interactionId "${it.interactionId}".`,
        ),
      );
    }
    if (it.tenantId !== tenantId) {
      findings.push(
        makeFinding(
          RelationshipHistoryErrorCode.TenantMismatch,
          RelationshipHistorySeverity.Critical,
          `timeline.interactions[${i}].tenantId`,
          'Interaction tenantId mismatches timeline tenantId.',
        ),
      );
    }
    if (it.partyId !== partyId) {
      findings.push(
        makeFinding(
          RelationshipHistoryErrorCode.PartyMismatch,
          RelationshipHistorySeverity.Critical,
          `timeline.interactions[${i}].partyId`,
          'Interaction partyId mismatches timeline partyId.',
        ),
      );
    }
    if (it.scope.roleKind !== roleKind || scopeRelationshipId(it.scope) !== relationshipId) {
      findings.push(
        makeFinding(
          RelationshipHistoryErrorCode.RelationshipMismatch,
          RelationshipHistorySeverity.Critical,
          `timeline.interactions[${i}].scope`,
          'Interaction relationship scope mismatches timeline scope.',
        ),
      );
    }
    knownIntIds.add(it.interactionId);
  }

  for (let i = 0; i < corrs.length; i += 1) {
    const c = corrs[i];
    if (knownCorrIds.has(c.correctionId)) {
      findings.push(
        makeFinding(
          RelationshipHistoryErrorCode.DuplicateCorrectionId,
          RelationshipHistorySeverity.Critical,
          `timeline.corrections[${i}].correctionId`,
          `Duplicate correctionId "${c.correctionId}".`,
        ),
      );
    }
    if (c.tenantId !== tenantId) {
      findings.push(
        makeFinding(
          RelationshipHistoryErrorCode.TenantMismatch,
          RelationshipHistorySeverity.Critical,
          `timeline.corrections[${i}].tenantId`,
          'Correction tenantId mismatches timeline tenantId.',
        ),
      );
    }
    if (c.partyId !== partyId) {
      findings.push(
        makeFinding(
          RelationshipHistoryErrorCode.PartyMismatch,
          RelationshipHistorySeverity.Critical,
          `timeline.corrections[${i}].partyId`,
          'Correction partyId mismatches timeline partyId.',
        ),
      );
    }
    if (c.scope.roleKind !== roleKind || scopeRelationshipId(c.scope) !== relationshipId) {
      findings.push(
        makeFinding(
          RelationshipHistoryErrorCode.RelationshipMismatch,
          RelationshipHistorySeverity.Critical,
          `timeline.corrections[${i}].scope`,
          'Correction relationship scope mismatches timeline scope.',
        ),
      );
    }
    knownCorrIds.add(c.correctionId);
  }

  for (let i = 0; i < corrs.length; i += 1) {
    const c = corrs[i];
    const targetExists =
      c.targetKind === 'relationship_version_snapshot'
        ? knownSnapIds.has(c.originalRecordId)
        : c.targetKind === 'relationship_interaction'
          ? knownIntIds.has(c.originalRecordId)
          : knownCorrIds.has(c.originalRecordId);
    if (!targetExists) {
      findings.push(
        makeFinding(
          RelationshipHistoryErrorCode.InvalidCorrectionTarget,
          RelationshipHistorySeverity.Critical,
          `timeline.corrections[${i}].originalRecordId`,
          `Correction "${c.correctionId}" targets missing ${c.targetKind} "${c.originalRecordId}".`,
        ),
      );
    }
    if (c.supersedesCorrectionId !== null && !knownCorrIds.has(c.supersedesCorrectionId)) {
      findings.push(
        makeFinding(
          RelationshipHistoryErrorCode.InvalidCorrectionTarget,
          RelationshipHistorySeverity.Critical,
          `timeline.corrections[${i}].supersedesCorrectionId`,
          `Correction "${c.correctionId}" supersedes missing "${c.supersedesCorrectionId}".`,
        ),
      );
    }
  }

  const cycleId = detectCorrectionCycle(corrs);
  if (cycleId !== null) {
    findings.push(
      makeFinding(
        RelationshipHistoryErrorCode.CorrectionLineageCycle,
        RelationshipHistorySeverity.Critical,
        'timeline.corrections',
        `Correction lineage cycle detected involving "${cycleId}".`,
      ),
    );
  }

  if (hasError(findings)) {
    return failResult(findings);
  }

  interface SortableEntry {
    readonly entry: RelationshipTimelineEntry;
    readonly occurrenceMs: number;
    readonly recordedMs: number;
  }

  const sortable: SortableEntry[] = [];
  const thr = thresholdMs as number;

  for (let i = 0; i < snaps.length; i += 1) {
    const s = snaps[i];
    const occMs = parseIsoUtcToEpochMs(s.effectiveAtIso) ?? 0;
    const recMs = parseIsoUtcToEpochMs(s.recordedAtIso) ?? 0;
    const lag = recMs - occMs;
    const isLate = lag > thr;
    sortable.push({
      occurrenceMs: occMs,
      recordedMs: recMs,
      entry: {
        entryKind: 'version_snapshot',
        entryId: s.relationshipVersionId,
        tenantId: s.tenantId,
        partyId: s.partyId,
        roleKind: s.scope.roleKind,
        relationshipId: scopeRelationshipId(s.scope),
        orderBasis: 'exact_occurrence_iso',
        sortOccurrenceKey: normalizeIsoUtc(s.effectiveAtIso) ?? s.effectiveAtIso,
        recordedAtIso: normalizeIsoUtc(s.recordedAtIso) ?? s.recordedAtIso,
        isLateArriving: isLate,
        lateArrivalLagMs: lag > 0 ? lag : 0,
        isDateUncertain: false,
        originalRecordVersion: s.version,
        aiAdvisoryOnly: false,
        referencesOriginalId: s.previousVersionId,
        evidenceCount: s.evidenceRefs.length,
        hasUnverifiedEvidenceOnly: hasOnlyUnverifiedEvidence(s.evidenceRefs),
        isPersistedAuditRecord: false,
      },
    });
  }

  for (let i = 0; i < ints.length; i += 1) {
    const it = ints[i];
    const resolved = resolveOrderKey(it.occurrenceTime, it.recordedAtIso);
    const recMs = parseIsoUtcToEpochMs(it.recordedAtIso) ?? 0;
    const isUnknown = it.occurrenceTime.precision === 'unknown_date';
    const lag = isUnknown ? null : recMs - resolved.occurrenceEpochMs;
    const isLate = lag !== null && lag > thr;
    sortable.push({
      occurrenceMs: resolved.occurrenceEpochMs,
      recordedMs: recMs,
      entry: {
        entryKind: 'interaction',
        entryId: it.interactionId,
        tenantId: it.tenantId,
        partyId: it.partyId,
        roleKind: it.scope.roleKind,
        relationshipId: scopeRelationshipId(it.scope),
        orderBasis: resolved.orderBasis,
        sortOccurrenceKey: resolved.sortOccurrenceKey,
        recordedAtIso: normalizeIsoUtc(it.recordedAtIso) ?? it.recordedAtIso,
        isLateArriving: isLate,
        lateArrivalLagMs: lag !== null && lag > 0 ? lag : isUnknown ? null : 0,
        isDateUncertain: resolved.isDateUncertain,
        originalRecordVersion: it.version,
        aiAdvisoryOnly: it.aiAdvisoryOnly,
        referencesOriginalId: null,
        evidenceCount: it.evidenceRefs.length,
        hasUnverifiedEvidenceOnly: hasOnlyUnverifiedEvidence(it.evidenceRefs),
        isPersistedAuditRecord: false,
      },
    });
  }

  for (let i = 0; i < corrs.length; i += 1) {
    const c = corrs[i];
    const occSource = c.correctedOccurrenceTime;
    const resolved = occSource
      ? resolveOrderKey(occSource, c.recordedAtIso)
      : {
          orderBasis: 'exact_occurrence_iso' as RelationshipTimelineOrderBasis,
          sortOccurrenceKey: normalizeIsoUtc(c.recordedAtIso) ?? c.recordedAtIso,
          occurrenceEpochMs: parseIsoUtcToEpochMs(c.recordedAtIso) ?? 0,
          isDateUncertain: false,
        };
    const recMs = parseIsoUtcToEpochMs(c.recordedAtIso) ?? 0;
    const isUnknown = occSource?.precision === 'unknown_date';
    const lag = occSource && !isUnknown ? recMs - resolved.occurrenceEpochMs : null;
    const isLate = lag !== null && lag > thr;
    sortable.push({
      occurrenceMs: resolved.occurrenceEpochMs,
      recordedMs: recMs,
      entry: {
        entryKind: 'historical_correction',
        entryId: c.correctionId,
        tenantId: c.tenantId,
        partyId: c.partyId,
        roleKind: c.scope.roleKind,
        relationshipId: scopeRelationshipId(c.scope),
        orderBasis: resolved.orderBasis,
        sortOccurrenceKey: resolved.sortOccurrenceKey,
        recordedAtIso: normalizeIsoUtc(c.recordedAtIso) ?? c.recordedAtIso,
        isLateArriving: isLate,
        lateArrivalLagMs: lag !== null && lag > 0 ? lag : null,
        isDateUncertain: resolved.isDateUncertain,
        originalRecordVersion: c.expectedTargetVersion,
        aiAdvisoryOnly: false,
        referencesOriginalId: c.originalRecordId,
        evidenceCount: c.evidenceRefs.length,
        hasUnverifiedEvidenceOnly: hasOnlyUnverifiedEvidence(c.evidenceRefs),
        isPersistedAuditRecord: false,
      },
    });
  }

  sortable.sort((a, b) => {
    if (a.occurrenceMs !== b.occurrenceMs) {
      return a.occurrenceMs - b.occurrenceMs;
    }
    if (a.recordedMs !== b.recordedMs) {
      return a.recordedMs - b.recordedMs;
    }
    const rankDiff = ENTRY_KIND_RANK[a.entry.entryKind] - ENTRY_KIND_RANK[b.entry.entryKind];
    if (rankDiff !== 0) {
      return rankDiff;
    }
    return compareAscii(a.entry.entryId, b.entry.entryId);
  });

  const entries = sortable.map((s) => s.entry);
  const lateArrivingEntryIds = entries.filter((e) => e.isLateArriving).map((e) => e.entryId);
  const uncertainDateEntryIds = entries.filter((e) => e.isDateUncertain).map((e) => e.entryId);

  return makeResult(
    {
      valid: true,
      orderingMode: 'occurrence_then_recorded_then_kind_then_id_ascii',
      lateArrivalThresholdMs: thr,
      entries,
      lateArrivingEntryIds,
      uncertainDateEntryIds,
      isChronologyRewritten: false,
      isPersistedAuditRecord: false,
      findings: [],
    },
    findings,
  );
}
