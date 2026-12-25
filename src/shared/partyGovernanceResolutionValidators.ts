/**
 * DISTROVA — P5.11: Pure Deterministic Validators for Verification, Duplicate
 * Detection & Authorized Resolution Governance.
 *
 * Schema Version: `p5.11.v1`
 *
 * STRICT PURITY & SECURITY GUARANTEES:
 * - Zero system clock, random UUIDs, locale-dependent sorting, Node crypto,
 *   network I/O, floating-point coercion, DB, ORM, locks, or filesystem calls.
 * - Browser-safe isomorphic TypeScript.
 * - Reuses P5.2 `DISALLOWED_PARTY_PII_FIELDS`, `PARTY_EVIDENCE_COMPLETENESS_STATES`,
 *   `PARTY_PROVISIONAL_PERMISSIONS`, `validatePartyApprovalEvidence`,
 *   `validatePartyOwnerDecisionInput` verbatim.
 * - Enforces `NO_AI` parity (`ActorKind.AiAgent` denied on all consequential
 *   verification, duplicate confirmation/dismissal, and resolution mutations).
 */

import {
  MAX_RESOLUTION_COLLECTION_SIZE,
  MAX_RESOLUTION_ID_LENGTH,
  MAX_RESOLUTION_NESTING_DEPTH,
  MAX_RESOLUTION_REASON_LENGTH,
  MAX_RESOLUTION_SCANNED_NODES,
  MAX_RESOLUTION_SIGNALS,
  MAX_RESOLUTION_TEXT_LENGTH,
  PARTY_RESOLUTION_CONTRACT_VERSION,
  PARTY_RESOLUTION_NON_CLAIMS,
  PartyResolutionErrorCode,
  PartyResolutionSeverity,
  VERIFICATION_STATE_TRANSITIONS,
  type DuplicateCandidateRecord,
  type DuplicateEntityReference,
  type LineageGraphCheckResult,
  type PartyIdentityLineageEdge,
  type PartyResolutionFinding,
  type PartyResolutionNonClaims,
  type PartyResolutionValidationResult,
  type PartyTaxEvidenceRecord,
  type PartyVerificationRecord,
  type ResolutionExecutionRequest,
  type ResolutionProposalRecord,
  type ResolutionTransitionEvent,
  type ResolutionTransitionEventId,
  type VerificationTransitionEvent,
  type VerificationTransitionEventId,
  type VerificationTransitionRequest,
} from './partyGovernanceResolutionContracts.ts';
import {
  DISALLOWED_PARTY_PII_FIELDS,
  PARTY_EVIDENCE_COMPLETENESS_STATES,
  PARTY_PROVISIONAL_PERMISSIONS,
  type PartyEvidenceVerificationState,
  type PartyId,
} from './partyIdentityContracts.ts';
import {
  validatePartyApprovalEvidence,
  validatePartyOwnerDecisionInput,
} from './partyIdentityValidators.ts';
import { ActorKind, type TenantId } from './security.ts';

// ---------------------------------------------------------------------------
// Constants, Patterns & Strict Allowlists
// ---------------------------------------------------------------------------

const FORBIDDEN_PROTO_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const NORMALIZED_DISALLOWED_PII_KEYS = new Set(
  Array.from(DISALLOWED_PARTY_PII_FIELDS, (k) => k.toLowerCase()),
);

const SAFE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:@/-]{0,127}$/;
const ISO_TIMESTAMP_PATTERN =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/;
const DATE_OR_ISO_PATTERN =
  /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2}))?$/;
const JURISDICTION_CODE_PATTERN = /^[A-Z]{2}(?:-[A-Z0-9]{1,6})?$/;
const UNSAFE_CONTROL_OR_BIDI_PATTERN =
  // eslint-disable-next-line no-control-regex
  /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\u202A-\u202E\u2066-\u2069]/;

const TAX_ID_TYPES = new Set<string>(['NTN', 'STRN', 'COMPANY_REG', 'OTHER']);
const EXT_TAX_STATES = new Set<string>(['UNVERIFIED_EVIDENCE', 'NOT_PROVIDED', 'NOT_APPLICABLE']);
const VERIFICATION_STATES = new Set<string>([
  'UNVERIFIED_SUBMITTED',
  'MISSING',
  'NOT_APPLICABLE',
  'PENDING_MANUAL_REVIEW',
  'MANUALLY_REVIEWED_INTERNAL',
  'CONFLICTED',
  'EXPIRED',
  'REJECTED',
]);
const VERIFICATION_ROLE_SCOPES = new Set<string>(['party', 'supplier', 'customer', 'outlet']);
const VERIFICATION_KINDS = new Set<string>([
  'identity_document_review',
  'tax_declaration_review',
  'business_existence_review',
  'contact_channel_review',
  'outlet_location_review',
]);
const DUP_SCOPE_KINDS = new Set<string>(['party', 'supplier', 'customer', 'outlet']);
const DUP_SIGNAL_TYPES = new Set<string>([
  'name_exact_normalized',
  'name_fuzzy_similarity',
  'phone_shared',
  'email_shared',
  'address_similarity',
  'tax_id_declared_match',
  'external_code_match',
  'ai_advisory_signal',
]);
const CONFIDENCE_BANDS = new Set<string>(['LOW', 'MEDIUM', 'HIGH', 'UNKNOWN']);
const DUP_CASE_STATUSES = new Set<string>([
  'open',
  'under_review',
  'confirmed_duplicate_pending_resolution',
  'dismissed_false_positive',
  'escalated_policy_required',
]);
const RESOLUTION_OUTCOMES = new Set<string>([
  'dismiss_no_action',
  'keep_separate_distinct_entities',
  'merge_superseded',
  'split_superseded',
  'escalate_owner_policy',
  'ownership_transfer_blocked',
  'archival_disposition_blocked',
  'destructive_delete_forbidden',
]);
const RESOLUTION_STATUSES = new Set<string>([
  'proposed',
  'under_review',
  'approved_for_execution',
  'rejected',
  'expired',
  'lineage_recorded',
]);
const DISPOSITION_ACTIONS = new Set<string>([
  'keep_primary',
  'reparent',
  'supersede',
  'preserve_independent',
  'reject_conflict',
]);
const LINEAGE_REL_KINDS = new Set<string>(['merged_into', 'split_into', 'superseded_by']);
const COMPLETENESS_SET = new Set<string>(PARTY_EVIDENCE_COMPLETENESS_STATES);
const PARTY_TERMINAL_STATES = new Set<string>([
  'merged_superseded',
  'split_superseded',
  'archived',
]);

const PROVENANCE_ALLOWED_KEYS = new Set([
  'sourceSystem',
  'sourceRefId',
  'createdBy',
  'createdAtIso',
  'updatedBy',
  'updatedAtIso',
  'isCallerSuppliedUntrusted',
  'isPersistedAuditRecord',
]);
const EFFECTIVE_WINDOW_ALLOWED_KEYS = new Set(['validFrom', 'validUntil']);
const TAX_EVIDENCE_ALLOWED_KEYS = new Set([
  'taxEvidenceId',
  'tenantId',
  'partyId',
  'identifierType',
  'rawIdentifier',
  'jurisdictionCode',
  'verificationState',
  'supersedesTaxEvidenceId',
  'isTaxOrLegalVerificationPerformed',
  'isExternalAuthorityVerified',
  'isCanonicalIdentity',
  'policyInput',
  'provenance',
  'nonClaims',
]);
const VERIFICATION_ALLOWED_KEYS = new Set([
  'verificationRecordId',
  'tenantId',
  'partyId',
  'roleScope',
  'targetEntityId',
  'verificationKind',
  'verificationState',
  'evidenceRefs',
  'conflictNote',
  'isExternalAuthorityVerified',
  'isAutoPromoted',
  'version',
  'completeness',
  'effectiveWindow',
  'provenance',
  'nonClaims',
]);
const DUP_REF_ALLOWED_KEYS = new Set([
  'scopeKind',
  'partyId',
  'supplierId',
  'customerId',
  'outletId',
  'canonicalKey',
]);
const DUP_SIGNAL_ALLOWED_KEYS = new Set([
  'signalType',
  'evidenceRef',
  'note',
  'isSufficientIdentityProof',
]);
const DUP_CANDIDATE_ALLOWED_KEYS = new Set([
  'candidateId',
  'tenantId',
  'sourceRef',
  'candidateRef',
  'signals',
  'confidenceBand',
  'completeness',
  'caseStatus',
  'reviewerActorId',
  'reviewerDecisionNote',
  'aiAdvisoryOnly',
  'detectedByActorKind',
  'isIdentityMerged',
  'autoMergePerformed',
  'version',
  'provenance',
  'nonClaims',
]);
const PROPOSAL_ALLOWED_KEYS = new Set([
  'proposalId',
  'tenantId',
  'duplicateCandidateId',
  'outcomeType',
  'status',
  'sourcePartyIds',
  'targetPartyIds',
  'expectedSourceVersions',
  'dispositions',
  'dualSupplierIdConflict',
  'proposerActorId',
  'reviewerActorId',
  'executorActorId',
  'approvalEvidence',
  'reasonDetail',
  'expiresAtIso',
  'isDestructiveDelete',
  'autoMergePerformed',
  'isOwnershipTransferExecuted',
  'isSilentOverwritePerformed',
  'version',
  'provenance',
  'nonClaims',
]);
const EXPECTED_VERSION_ALLOWED_KEYS = new Set(['partyId', 'expectedVersion']);
const DISPOSITION_ALLOWED_KEYS = new Set(['entityScope', 'entityId', 'action', 'note']);

const NON_CLAIM_KEYS = Object.keys(PARTY_RESOLUTION_NON_CLAIMS) as Array<
  keyof PartyResolutionNonClaims
>;
const NON_CLAIM_ALLOWED_KEYS = new Set<string>(NON_CLAIM_KEYS);

const VERIFICATION_TRANSITION_MAP = new Map<
  string,
  (typeof VERIFICATION_STATE_TRANSITIONS)[number]
>();
for (const rule of VERIFICATION_STATE_TRANSITIONS) {
  VERIFICATION_TRANSITION_MAP.set(`${rule.from}->${rule.to}`, rule);
}

// ---------------------------------------------------------------------------
// Internal Pure Helpers
// ---------------------------------------------------------------------------

function makeFinding(
  code: PartyResolutionErrorCode,
  severity: PartyResolutionSeverity,
  field: string,
  message: string,
): PartyResolutionFinding {
  return Object.freeze({ code, severity, field, message });
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function deepFreeze<T>(value: T, seen = new WeakSet<object>()): T {
  if (value === null || typeof value !== 'object') {
    return value;
  }
  const obj = value as object;
  if (seen.has(obj)) {
    return value;
  }
  seen.add(obj);
  for (const key of Object.keys(obj)) {
    const child = (obj as Record<string, unknown>)[key];
    if (child !== null && typeof child === 'object') {
      deepFreeze(child, seen);
    }
  }
  return Object.freeze(value);
}

function buildResult<TValue>(
  findings: PartyResolutionFinding[],
  value: TValue | null,
): PartyResolutionValidationResult<TValue> {
  const hasBlocking = findings.some(
    (f) =>
      f.severity === PartyResolutionSeverity.Error ||
      f.severity === PartyResolutionSeverity.Critical,
  );
  return Object.freeze({
    valid: !hasBlocking,
    value: hasBlocking ? null : value,
    findings: Object.freeze(findings),
    contractVersion: PARTY_RESOLUTION_CONTRACT_VERSION,
    nonClaims: PARTY_RESOLUTION_NON_CLAIMS,
  });
}

function isNonEmptySafeString(value: unknown, maxLen: number): value is string {
  return (
    typeof value === 'string' &&
    value.trim().length > 0 &&
    value.length <= maxLen &&
    !UNSAFE_CONTROL_OR_BIDI_PATTERN.test(value)
  );
}

function isValidIso(value: unknown): value is string {
  return typeof value === 'string' && ISO_TIMESTAMP_PATTERN.test(value);
}

function asciiCompare(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function scanHostileInput(
  value: unknown,
  rootPath: string,
  findings: PartyResolutionFinding[],
  seen: WeakSet<object> = new WeakSet<object>(),
  depth = 0,
  counter: { nodes: number } = { nodes: 0 },
): void {
  counter.nodes += 1;
  if (counter.nodes > MAX_RESOLUTION_SCANNED_NODES) {
    findings.push(
      makeFinding(
        PartyResolutionErrorCode.DepthOrNodeLimitExceeded,
        PartyResolutionSeverity.Critical,
        rootPath,
        `Payload exceeds max scanned nodes (${MAX_RESOLUTION_SCANNED_NODES}).`,
      ),
    );
    return;
  }
  if (depth > MAX_RESOLUTION_NESTING_DEPTH) {
    findings.push(
      makeFinding(
        PartyResolutionErrorCode.DepthOrNodeLimitExceeded,
        PartyResolutionSeverity.Critical,
        rootPath,
        `Payload exceeds max nesting depth (${MAX_RESOLUTION_NESTING_DEPTH}).`,
      ),
    );
    return;
  }
  if (value === null || typeof value !== 'object') {
    return;
  }
  const obj = value as object;
  if (seen.has(obj)) {
    findings.push(
      makeFinding(
        PartyResolutionErrorCode.CircularReference,
        PartyResolutionSeverity.Critical,
        rootPath,
        'Circular object reference detected.',
      ),
    );
    return;
  }
  seen.add(obj);
  try {
    if (Array.isArray(value)) {
      if (value.length > MAX_RESOLUTION_COLLECTION_SIZE) {
        findings.push(
          makeFinding(
            PartyResolutionErrorCode.CollectionLimitExceeded,
            PartyResolutionSeverity.Error,
            rootPath,
            `Collection length (${value.length}) exceeds max (${MAX_RESOLUTION_COLLECTION_SIZE}).`,
          ),
        );
        return;
      }
      for (let i = 0; i < value.length; i++) {
        scanHostileInput(value[i], `${rootPath}[${i}]`, findings, seen, depth + 1, counter);
      }
      return;
    }
    if (!isPlainObject(value)) {
      findings.push(
        makeFinding(
          PartyResolutionErrorCode.MalformedInput,
          PartyResolutionSeverity.Error,
          rootPath,
          'Expected a plain object.',
        ),
      );
      return;
    }
    const ownKeys = Object.getOwnPropertyNames(value);
    for (const key of ownKeys) {
      const fieldPath = `${rootPath}.${key}`;
      if (FORBIDDEN_PROTO_KEYS.has(key)) {
        findings.push(
          makeFinding(
            PartyResolutionErrorCode.PrototypePollutionKey,
            PartyResolutionSeverity.Critical,
            fieldPath,
            'Forbidden prototype-pollution key detected.',
          ),
        );
        continue;
      }
      if (NORMALIZED_DISALLOWED_PII_KEYS.has(key.toLowerCase())) {
        findings.push(
          makeFinding(
            PartyResolutionErrorCode.DisallowedPiiField,
            PartyResolutionSeverity.Error,
            fieldPath,
            'Disallowed personal PII field rejected (P5-OD-02 unresolved).',
          ),
        );
        continue;
      }
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (descriptor && (descriptor.get !== undefined || descriptor.set !== undefined)) {
        findings.push(
          makeFinding(
            PartyResolutionErrorCode.AccessorPropertyForbidden,
            PartyResolutionSeverity.Critical,
            fieldPath,
            'Getter/setter accessor properties are forbidden.',
          ),
        );
        continue;
      }
      scanHostileInput(value[key], fieldPath, findings, seen, depth + 1, counter);
    }
  } finally {
    seen.delete(obj);
  }
}

function checkAllowedKeys(
  obj: Record<string, unknown>,
  allowedKeys: ReadonlySet<string>,
  path: string,
  findings: PartyResolutionFinding[],
): void {
  for (const key of Object.keys(obj)) {
    if (!allowedKeys.has(key)) {
      findings.push(
        makeFinding(
          PartyResolutionErrorCode.UnknownField,
          PartyResolutionSeverity.Error,
          `${path}.${key}`,
          `Unknown field "${key}" is not allowed in p5.11.v1 contract.`,
        ),
      );
    }
  }
}

function validateProvenance(
  input: unknown,
  path: string,
  findings: PartyResolutionFinding[],
): void {
  if (!isPlainObject(input)) {
    findings.push(
      makeFinding(
        PartyResolutionErrorCode.InvalidProvenance,
        PartyResolutionSeverity.Error,
        path,
        'Provenance must be a plain object.',
      ),
    );
    return;
  }
  checkAllowedKeys(input, PROVENANCE_ALLOWED_KEYS, path, findings);
  if (!isNonEmptySafeString(input.sourceSystem, MAX_RESOLUTION_ID_LENGTH)) {
    findings.push(
      makeFinding(
        PartyResolutionErrorCode.InvalidProvenance,
        PartyResolutionSeverity.Error,
        `${path}.sourceSystem`,
        'Invalid provenance sourceSystem.',
      ),
    );
  }
  if (!isNonEmptySafeString(input.sourceRefId, MAX_RESOLUTION_ID_LENGTH)) {
    findings.push(
      makeFinding(
        PartyResolutionErrorCode.InvalidProvenance,
        PartyResolutionSeverity.Error,
        `${path}.sourceRefId`,
        'Invalid provenance sourceRefId.',
      ),
    );
  }
  for (const actorField of ['createdBy', 'updatedBy'] as const) {
    if (typeof input[actorField] !== 'string' || !SAFE_ID_PATTERN.test(input[actorField] as string)) {
      findings.push(
        makeFinding(
          PartyResolutionErrorCode.InvalidProvenance,
          PartyResolutionSeverity.Error,
          `${path}.${actorField}`,
          `Invalid provenance ${actorField}.`,
        ),
      );
    }
  }
  if (!isValidIso(input.createdAtIso)) {
    findings.push(
      makeFinding(
        PartyResolutionErrorCode.InvalidProvenance,
        PartyResolutionSeverity.Error,
        `${path}.createdAtIso`,
        'Invalid createdAtIso.',
      ),
    );
  }
  if (!isValidIso(input.updatedAtIso)) {
    findings.push(
      makeFinding(
        PartyResolutionErrorCode.InvalidProvenance,
        PartyResolutionSeverity.Error,
        `${path}.updatedAtIso`,
        'Invalid updatedAtIso.',
      ),
    );
  } else if (isValidIso(input.createdAtIso) && input.updatedAtIso < input.createdAtIso) {
    findings.push(
      makeFinding(
        PartyResolutionErrorCode.TimestampRegression,
        PartyResolutionSeverity.Error,
        `${path}.updatedAtIso`,
        'updatedAtIso cannot precede createdAtIso.',
      ),
    );
  }
  if (typeof input.isCallerSuppliedUntrusted !== 'boolean') {
    findings.push(
      makeFinding(
        PartyResolutionErrorCode.InvalidProvenance,
        PartyResolutionSeverity.Error,
        `${path}.isCallerSuppliedUntrusted`,
        'Must be boolean.',
      ),
    );
  }
  if (input.isPersistedAuditRecord !== false) {
    findings.push(
      makeFinding(
        PartyResolutionErrorCode.InvalidProvenance,
        PartyResolutionSeverity.Critical,
        `${path}.isPersistedAuditRecord`,
        'Cannot claim persisted audit record.',
      ),
    );
  }
}

function validateEffectiveWindow(
  input: unknown,
  path: string,
  findings: PartyResolutionFinding[],
): void {
  if (!isPlainObject(input)) {
    findings.push(
      makeFinding(
        PartyResolutionErrorCode.InvalidEffectiveDateRange,
        PartyResolutionSeverity.Error,
        path,
        'effectiveWindow must be a plain object.',
      ),
    );
    return;
  }
  checkAllowedKeys(input, EFFECTIVE_WINDOW_ALLOWED_KEYS, path, findings);
  const fromOk = typeof input.validFrom === 'string' && DATE_OR_ISO_PATTERN.test(input.validFrom);
  if (!fromOk) {
    findings.push(
      makeFinding(
        PartyResolutionErrorCode.InvalidEffectiveDateRange,
        PartyResolutionSeverity.Error,
        `${path}.validFrom`,
        'Invalid validFrom date/timestamp.',
      ),
    );
  }
  if (input.validUntil !== null) {
    const untilOk =
      typeof input.validUntil === 'string' && DATE_OR_ISO_PATTERN.test(input.validUntil);
    if (!untilOk) {
      findings.push(
        makeFinding(
          PartyResolutionErrorCode.InvalidEffectiveDateRange,
          PartyResolutionSeverity.Error,
          `${path}.validUntil`,
          'Invalid validUntil date/timestamp.',
        ),
      );
    } else if (fromOk && (input.validUntil as string) < (input.validFrom as string)) {
      findings.push(
        makeFinding(
          PartyResolutionErrorCode.InvalidEffectiveDateRange,
          PartyResolutionSeverity.Error,
          `${path}.validUntil`,
          'validUntil cannot precede validFrom.',
        ),
      );
    }
  }
}

function validateNonClaims(
  input: unknown,
  path: string,
  findings: PartyResolutionFinding[],
): void {
  if (!isPlainObject(input)) {
    findings.push(
      makeFinding(
        PartyResolutionErrorCode.InvalidNonClaims,
        PartyResolutionSeverity.Error,
        path,
        'nonClaims must be a plain object.',
      ),
    );
    return;
  }
  checkAllowedKeys(input, NON_CLAIM_ALLOWED_KEYS, path, findings);
  for (const key of NON_CLAIM_KEYS) {
    if (input[key] !== PARTY_RESOLUTION_NON_CLAIMS[key]) {
      findings.push(
        makeFinding(
          PartyResolutionErrorCode.InvalidNonClaims,
          PartyResolutionSeverity.Critical,
          `${path}.${String(key)}`,
          `nonClaims.${String(key)} must match canonical p5.11.v1 value.`,
        ),
      );
    }
  }
}

// ---------------------------------------------------------------------------
// 1. Tax Evidence Validator (No External FBR/SECP Verification Claim)
// ---------------------------------------------------------------------------

export function validatePartyTaxEvidence(
  input: unknown,
  options?: { readonly expectedTenantId?: TenantId },
): PartyResolutionValidationResult<PartyTaxEvidenceRecord> {
  const findings: PartyResolutionFinding[] = [];
  scanHostileInput(input, 'taxEvidence', findings);
  if (findings.some((f) => f.severity === PartyResolutionSeverity.Critical)) {
    return buildResult<PartyTaxEvidenceRecord>(findings, null);
  }
  if (!isPlainObject(input)) {
    findings.push(
      makeFinding(
        PartyResolutionErrorCode.MalformedInput,
        PartyResolutionSeverity.Error,
        'taxEvidence',
        'Must be a plain object.',
      ),
    );
    return buildResult<PartyTaxEvidenceRecord>(findings, null);
  }
  checkAllowedKeys(input, TAX_EVIDENCE_ALLOWED_KEYS, 'taxEvidence', findings);

  for (const field of ['taxEvidenceId', 'tenantId', 'partyId'] as const) {
    if (typeof input[field] !== 'string' || !SAFE_ID_PATTERN.test(input[field] as string)) {
      findings.push(
        makeFinding(
          PartyResolutionErrorCode.InvalidIdentifier,
          PartyResolutionSeverity.Error,
          `taxEvidence.${field}`,
          `Invalid ${field}.`,
        ),
      );
    }
  }
  if (options?.expectedTenantId && input.tenantId !== options.expectedTenantId) {
    findings.push(
      makeFinding(
        PartyResolutionErrorCode.TenantMismatch,
        PartyResolutionSeverity.Critical,
        'taxEvidence.tenantId',
        'Tenant mismatch.',
      ),
    );
  }
  if (typeof input.identifierType !== 'string' || !TAX_ID_TYPES.has(input.identifierType)) {
    findings.push(
      makeFinding(
        PartyResolutionErrorCode.InvalidTaxEvidence,
        PartyResolutionSeverity.Error,
        'taxEvidence.identifierType',
        'Invalid identifierType.',
      ),
    );
  }
  if (input.rawIdentifier !== null) {
    if (!isNonEmptySafeString(input.rawIdentifier, MAX_RESOLUTION_TEXT_LENGTH)) {
      findings.push(
        makeFinding(
          PartyResolutionErrorCode.InvalidTaxEvidence,
          PartyResolutionSeverity.Error,
          'taxEvidence.rawIdentifier',
          'Invalid rawIdentifier.',
        ),
      );
    }
    if (
      typeof input.jurisdictionCode !== 'string' ||
      !JURISDICTION_CODE_PATTERN.test(input.jurisdictionCode)
    ) {
      findings.push(
        makeFinding(
          PartyResolutionErrorCode.InvalidTaxEvidence,
          PartyResolutionSeverity.Error,
          'taxEvidence.jurisdictionCode',
          'Non-null rawIdentifier requires valid uppercase jurisdictionCode.',
        ),
      );
    }
  } else if (
    input.jurisdictionCode !== null &&
    (typeof input.jurisdictionCode !== 'string' ||
      !JURISDICTION_CODE_PATTERN.test(input.jurisdictionCode))
  ) {
    findings.push(
      makeFinding(
        PartyResolutionErrorCode.InvalidTaxEvidence,
        PartyResolutionSeverity.Error,
        'taxEvidence.jurisdictionCode',
        'Invalid jurisdictionCode.',
      ),
    );
  }

  if (
    typeof input.verificationState !== 'string' ||
    !EXT_TAX_STATES.has(input.verificationState)
  ) {
    findings.push(
      makeFinding(
        PartyResolutionErrorCode.ExternalVerificationClaimForbidden,
        PartyResolutionSeverity.Critical,
        'taxEvidence.verificationState',
        'Tax evidence may only be UNVERIFIED_EVIDENCE | NOT_PROVIDED | NOT_APPLICABLE (P5-OD-07 unresolved).',
      ),
    );
  }
  if (
    input.supersedesTaxEvidenceId !== null &&
    (typeof input.supersedesTaxEvidenceId !== 'string' ||
      !SAFE_ID_PATTERN.test(input.supersedesTaxEvidenceId) ||
      input.supersedesTaxEvidenceId === input.taxEvidenceId)
  ) {
    findings.push(
      makeFinding(
        PartyResolutionErrorCode.InvalidTaxEvidence,
        PartyResolutionSeverity.Error,
        'taxEvidence.supersedesTaxEvidenceId',
        'Invalid or self-referential supersedesTaxEvidenceId.',
      ),
    );
  }
  if (
    input.isTaxOrLegalVerificationPerformed !== false ||
    input.isExternalAuthorityVerified !== false ||
    input.isCanonicalIdentity !== false
  ) {
    findings.push(
      makeFinding(
        PartyResolutionErrorCode.ExternalVerificationClaimForbidden,
        PartyResolutionSeverity.Critical,
        'taxEvidence',
        'External tax/legal verification and canonical identity claims are forbidden.',
      ),
    );
  }

  if (!validatePartyOwnerDecisionInput(input.policyInput).valid) {
    findings.push(
      makeFinding(
        PartyResolutionErrorCode.InvalidTaxEvidence,
        PartyResolutionSeverity.Error,
        'taxEvidence.policyInput',
        'Invalid policyInput.',
      ),
    );
  }
  validateProvenance(input.provenance, 'taxEvidence.provenance', findings);
  validateNonClaims(input.nonClaims, 'taxEvidence.nonClaims', findings);

  return buildResult(findings, input as unknown as PartyTaxEvidenceRecord);
}

// ---------------------------------------------------------------------------
// 2. Evidence Verification Record & Deterministic Transition Validator
// ---------------------------------------------------------------------------

export function validatePartyVerificationRecord(
  input: unknown,
  options?: { readonly expectedTenantId?: TenantId },
): PartyResolutionValidationResult<PartyVerificationRecord> {
  const findings: PartyResolutionFinding[] = [];
  scanHostileInput(input, 'verification', findings);
  if (findings.some((f) => f.severity === PartyResolutionSeverity.Critical)) {
    return buildResult<PartyVerificationRecord>(findings, null);
  }
  if (!isPlainObject(input)) {
    findings.push(
      makeFinding(
        PartyResolutionErrorCode.MalformedInput,
        PartyResolutionSeverity.Error,
        'verification',
        'Must be a plain object.',
      ),
    );
    return buildResult<PartyVerificationRecord>(findings, null);
  }
  checkAllowedKeys(input, VERIFICATION_ALLOWED_KEYS, 'verification', findings);

  for (const field of ['verificationRecordId', 'tenantId', 'partyId', 'targetEntityId'] as const) {
    if (typeof input[field] !== 'string' || !SAFE_ID_PATTERN.test(input[field] as string)) {
      findings.push(
        makeFinding(
          PartyResolutionErrorCode.InvalidIdentifier,
          PartyResolutionSeverity.Error,
          `verification.${field}`,
          `Invalid ${field}.`,
        ),
      );
    }
  }
  if (options?.expectedTenantId && input.tenantId !== options.expectedTenantId) {
    findings.push(
      makeFinding(
        PartyResolutionErrorCode.TenantMismatch,
        PartyResolutionSeverity.Critical,
        'verification.tenantId',
        'Tenant mismatch.',
      ),
    );
  }
  if (typeof input.roleScope !== 'string' || !VERIFICATION_ROLE_SCOPES.has(input.roleScope)) {
    findings.push(
      makeFinding(
        PartyResolutionErrorCode.CrossRoleEvidenceReuseForbidden,
        PartyResolutionSeverity.Error,
        'verification.roleScope',
        'roleScope must be party | supplier | customer | outlet.',
      ),
    );
  }
  if (
    typeof input.verificationKind !== 'string' ||
    !VERIFICATION_KINDS.has(input.verificationKind)
  ) {
    findings.push(
      makeFinding(
        PartyResolutionErrorCode.InvalidVerificationState,
        PartyResolutionSeverity.Error,
        'verification.verificationKind',
        'Invalid verificationKind.',
      ),
    );
  }
  if (
    typeof input.verificationState !== 'string' ||
    !VERIFICATION_STATES.has(input.verificationState)
  ) {
    findings.push(
      makeFinding(
        PartyResolutionErrorCode.InvalidVerificationState,
        PartyResolutionSeverity.Error,
        'verification.verificationState',
        'Invalid PartyEvidenceVerificationState.',
      ),
    );
  } else if (input.verificationState === 'CONFLICTED') {
    findings.push(
      makeFinding(
        PartyResolutionErrorCode.EvidenceConflicted,
        PartyResolutionSeverity.Warning,
        'verification.verificationState',
        'Evidence is conflicted and cannot be treated as verified.',
      ),
    );
    if (!isNonEmptySafeString(input.conflictNote, MAX_RESOLUTION_REASON_LENGTH)) {
      findings.push(
        makeFinding(
          PartyResolutionErrorCode.MissingRequiredEvidence,
          PartyResolutionSeverity.Error,
          'verification.conflictNote',
          'CONFLICTED evidence requires conflictNote.',
        ),
      );
    }
  } else if (input.verificationState === 'EXPIRED') {
    findings.push(
      makeFinding(
        PartyResolutionErrorCode.EvidenceExpired,
        PartyResolutionSeverity.Warning,
        'verification.verificationState',
        'Evidence is expired.',
      ),
    );
  }

  if (!Array.isArray(input.evidenceRefs)) {
    findings.push(
      makeFinding(
        PartyResolutionErrorCode.MalformedInput,
        PartyResolutionSeverity.Error,
        'verification.evidenceRefs',
        'evidenceRefs must be an array.',
      ),
    );
  } else {
    for (let i = 0; i < input.evidenceRefs.length; i++) {
      if (
        typeof input.evidenceRefs[i] !== 'string' ||
        !SAFE_ID_PATTERN.test(input.evidenceRefs[i] as string)
      ) {
        findings.push(
          makeFinding(
            PartyResolutionErrorCode.InvalidIdentifier,
            PartyResolutionSeverity.Error,
            `verification.evidenceRefs[${i}]`,
            'Invalid evidenceRef identifier.',
          ),
        );
      }
    }
  }
  if (
    input.conflictNote !== null &&
    !isNonEmptySafeString(input.conflictNote, MAX_RESOLUTION_REASON_LENGTH)
  ) {
    findings.push(
      makeFinding(
        PartyResolutionErrorCode.TextLimitExceeded,
        PartyResolutionSeverity.Error,
        'verification.conflictNote',
        'Invalid conflictNote.',
      ),
    );
  }
  if (input.isExternalAuthorityVerified !== false) {
    findings.push(
      makeFinding(
        PartyResolutionErrorCode.ExternalVerificationClaimForbidden,
        PartyResolutionSeverity.Critical,
        'verification.isExternalAuthorityVerified',
        'External authority verification cannot be claimed.',
      ),
    );
  }
  if (input.isAutoPromoted !== false) {
    findings.push(
      makeFinding(
        PartyResolutionErrorCode.AutoPromotionForbidden,
        PartyResolutionSeverity.Critical,
        'verification.isAutoPromoted',
        'Automatic promotion of verification evidence is strictly forbidden.',
      ),
    );
  }
  if (typeof input.version !== 'number' || !Number.isInteger(input.version) || input.version < 1) {
    findings.push(
      makeFinding(
        PartyResolutionErrorCode.InvalidVersion,
        PartyResolutionSeverity.Error,
        'verification.version',
        'version must be a positive integer.',
      ),
    );
  }
  if (typeof input.completeness !== 'string' || !COMPLETENESS_SET.has(input.completeness)) {
    findings.push(
      makeFinding(
        PartyResolutionErrorCode.InvalidCompletenessState,
        PartyResolutionSeverity.Error,
        'verification.completeness',
        'Must use exact 4-member EvidenceCompletenessState.',
      ),
    );
  }

  validateEffectiveWindow(input.effectiveWindow, 'verification.effectiveWindow', findings);
  validateProvenance(input.provenance, 'verification.provenance', findings);
  validateNonClaims(input.nonClaims, 'verification.nonClaims', findings);

  return buildResult(findings, input as unknown as PartyVerificationRecord);
}

export function validateVerificationStateTransition(
  request: VerificationTransitionRequest,
): PartyResolutionValidationResult<VerificationTransitionEvent> {
  const findings: PartyResolutionFinding[] = [];
  const {
    currentRecord,
    partyRecord,
    targetState,
    expectedVersion,
    nextVersion,
    idempotencyKey,
    priorSubmittedIdempotencyKeys,
    reasonDetail,
    submitterActorId,
    approvalEvidence,
    requiredPermission,
    effectiveAtIso,
    referenceTimeIso,
    actor,
    tenantContext,
  } = request;

  if (tenantContext.source === 'header_unverified') {
    findings.push(
      makeFinding(
        PartyResolutionErrorCode.TenantContextUnverified,
        PartyResolutionSeverity.Critical,
        'tenantContext.source',
        'Unverified header tenant context cannot authorize verification transition.',
      ),
    );
  }
  if (
    tenantContext.tenantId !== currentRecord.tenantId ||
    actor.tenantId !== currentRecord.tenantId ||
    partyRecord.tenantId !== currentRecord.tenantId
  ) {
    findings.push(
      makeFinding(
        PartyResolutionErrorCode.TenantMismatch,
        PartyResolutionSeverity.Critical,
        'tenantId',
        'Cross-tenant mismatch across verification record, Party, actor, or tenantContext.',
      ),
    );
  }
  if (currentRecord.partyId !== partyRecord.partyId) {
    findings.push(
      makeFinding(
        PartyResolutionErrorCode.IdentityMismatch,
        PartyResolutionSeverity.Critical,
        'currentRecord.partyId',
        'Verification record partyId mismatch.',
      ),
    );
  }
  if (actor.actorKind === ActorKind.AiAgent) {
    findings.push(
      makeFinding(
        PartyResolutionErrorCode.AiAuthorityForbidden,
        PartyResolutionSeverity.Critical,
        'actor.actorKind',
        'AI actors cannot verify evidence or transition verification state under NO_AI.',
      ),
    );
  }

  if (currentRecord.verificationState === targetState) {
    findings.push(
      makeFinding(
        PartyResolutionErrorCode.SelfTransitionRejected,
        PartyResolutionSeverity.Error,
        'targetState',
        `Self-transition "${targetState}" is rejected.`,
      ),
    );
    return buildResult<VerificationTransitionEvent>(findings, null);
  }

  // Explicit guard highlighting automatic promotion attempts
  if (
    (currentRecord.verificationState === 'UNVERIFIED_SUBMITTED' ||
      currentRecord.verificationState === 'MISSING') &&
    targetState === 'MANUALLY_REVIEWED_INTERNAL'
  ) {
    findings.push(
      makeFinding(
        PartyResolutionErrorCode.AutoPromotionForbidden,
        PartyResolutionSeverity.Critical,
        'targetState',
        'Submitted or missing evidence cannot jump directly to MANUALLY_REVIEWED_INTERNAL.',
      ),
    );
    return buildResult<VerificationTransitionEvent>(findings, null);
  }

  const rule = VERIFICATION_TRANSITION_MAP.get(
    `${currentRecord.verificationState}->${targetState}`,
  );
  if (!rule) {
    findings.push(
      makeFinding(
        PartyResolutionErrorCode.IllegalVerificationTransition,
        PartyResolutionSeverity.Error,
        'targetState',
        `Illegal verification transition "${currentRecord.verificationState} -> ${targetState}".`,
      ),
    );
    return buildResult<VerificationTransitionEvent>(findings, null);
  }

  if (
    requiredPermission !== rule.requiredPermission ||
    !actor.permissions.includes(rule.requiredPermission)
  ) {
    findings.push(
      makeFinding(
        PartyResolutionErrorCode.PermissionDenied,
        PartyResolutionSeverity.Error,
        'requiredPermission',
        `Missing required provisional permission "${rule.requiredPermission}".`,
      ),
    );
  }
  if (
    !Number.isInteger(expectedVersion) ||
    expectedVersion < 1 ||
    expectedVersion !== currentRecord.version
  ) {
    findings.push(
      makeFinding(
        PartyResolutionErrorCode.StaleVersion,
        PartyResolutionSeverity.Error,
        'expectedVersion',
        `Stale expectedVersion (${expectedVersion}); current version is ${currentRecord.version}.`,
      ),
    );
  }
  if (!Number.isInteger(nextVersion) || nextVersion !== currentRecord.version + 1) {
    findings.push(
      makeFinding(
        PartyResolutionErrorCode.InvalidVersion,
        PartyResolutionSeverity.Error,
        'nextVersion',
        `nextVersion must equal ${currentRecord.version + 1}.`,
      ),
    );
  }
  if (!isNonEmptySafeString(idempotencyKey, MAX_RESOLUTION_ID_LENGTH)) {
    findings.push(
      makeFinding(
        PartyResolutionErrorCode.InvalidIdentifier,
        PartyResolutionSeverity.Error,
        'idempotencyKey',
        'Invalid idempotencyKey.',
      ),
    );
  } else if (priorSubmittedIdempotencyKeys.includes(idempotencyKey)) {
    findings.push(
      makeFinding(
        PartyResolutionErrorCode.ReplayedOperation,
        PartyResolutionSeverity.Error,
        'idempotencyKey',
        'Replayed idempotencyKey rejected (local caller-supplied check only).',
      ),
    );
  }
  if (!isValidIso(effectiveAtIso)) {
    findings.push(
      makeFinding(
        PartyResolutionErrorCode.InvalidEffectiveDateRange,
        PartyResolutionSeverity.Error,
        'effectiveAtIso',
        'Invalid effectiveAtIso.',
      ),
    );
  } else if (effectiveAtIso < currentRecord.provenance.updatedAtIso) {
    findings.push(
      makeFinding(
        PartyResolutionErrorCode.TimestampRegression,
        PartyResolutionSeverity.Error,
        'effectiveAtIso',
        'effectiveAtIso cannot precede current updatedAtIso.',
      ),
    );
  }
  if (!isNonEmptySafeString(reasonDetail, MAX_RESOLUTION_REASON_LENGTH)) {
    findings.push(
      makeFinding(
        PartyResolutionErrorCode.MissingRequiredEvidence,
        PartyResolutionSeverity.Error,
        'reasonDetail',
        'Transition requires non-empty reasonDetail.',
      ),
    );
  }

  if (rule.requiresSegregationOfDuties) {
    if (submitterActorId === null || submitterActorId === actor.actorId) {
      findings.push(
        makeFinding(
          PartyResolutionErrorCode.SegregationOfDutiesViolation,
          PartyResolutionSeverity.Error,
          'submitterActorId',
          'SoD violation: verifier/approver must differ from submitterActorId.',
        ),
      );
    }
  }
  if (rule.requiredApprovalSubjectType !== null) {
    if (approvalEvidence === null) {
      findings.push(
        makeFinding(
          PartyResolutionErrorCode.InvalidApprovalEvidence,
          PartyResolutionSeverity.Error,
          'approvalEvidence',
          `Transition requires ${rule.requiredApprovalSubjectType} approval evidence.`,
        ),
      );
    } else if (
      approvalEvidence.subjectType !== rule.requiredApprovalSubjectType ||
      approvalEvidence.subjectId !== currentRecord.verificationRecordId ||
      approvalEvidence.approverActorId !== actor.actorId ||
      (submitterActorId !== null && approvalEvidence.submitterActorId !== submitterActorId) ||
      !validatePartyApprovalEvidence(approvalEvidence, currentRecord.tenantId, referenceTimeIso)
        .valid ||
      approvalEvidence.status !== 'approved' ||
      approvalEvidence.approverActorId === approvalEvidence.submitterActorId
    ) {
      findings.push(
        makeFinding(
          PartyResolutionErrorCode.InvalidApprovalEvidence,
          PartyResolutionSeverity.Error,
          'approvalEvidence',
          'Supplied approvalEvidence failed P5.2 validation, subjectType/subjectId/actor binding, approved status, or SoD.',
        ),
      );
    }
  }

  if (
    targetState === 'MANUALLY_REVIEWED_INTERNAL' &&
    currentRecord.evidenceRefs.length === 0
  ) {
    findings.push(
      makeFinding(
        PartyResolutionErrorCode.MissingRequiredEvidence,
        PartyResolutionSeverity.Error,
        'currentRecord.evidenceRefs',
        'Cannot approve manual review with zero evidence references.',
      ),
    );
  }

  const hasBlocking = findings.some(
    (f) =>
      f.severity === PartyResolutionSeverity.Error ||
      f.severity === PartyResolutionSeverity.Critical,
  );
  if (hasBlocking) {
    return buildResult<VerificationTransitionEvent>(findings, null);
  }

  const event: VerificationTransitionEvent = deepFreeze({
    eventId: `ver-evt-${currentRecord.verificationRecordId}-v${nextVersion}` as VerificationTransitionEventId,
    tenantId: currentRecord.tenantId,
    verificationRecordId: currentRecord.verificationRecordId,
    partyId: currentRecord.partyId,
    roleScope: currentRecord.roleScope,
    previousState: currentRecord.verificationState,
    nextState: targetState as PartyEvidenceVerificationState,
    previousVersion: currentRecord.version,
    nextVersion,
    actorId: actor.actorId,
    actorKind: actor.actorKind,
    reasonDetail,
    idempotencyKey,
    effectiveAtIso,
    isExternalAuthorityVerified: false,
    isAutoPromoted: false,
    isDurableIdempotency: false,
    isPersistedAuditRecord: false,
  });

  return buildResult(findings, event);
}

// ---------------------------------------------------------------------------
// 3. Duplicate Candidate Governance Validator
// ---------------------------------------------------------------------------

function validateDuplicateEntityRef(
  input: unknown,
  path: string,
  findings: PartyResolutionFinding[],
): DuplicateEntityReference | null {
  if (!isPlainObject(input)) {
    findings.push(
      makeFinding(
        PartyResolutionErrorCode.InvalidDuplicateCandidate,
        PartyResolutionSeverity.Error,
        path,
        'Entity reference must be a plain object.',
      ),
    );
    return null;
  }
  checkAllowedKeys(input, DUP_REF_ALLOWED_KEYS, path, findings);
  const r = input as Partial<DuplicateEntityReference>;
  if (typeof r.scopeKind !== 'string' || !DUP_SCOPE_KINDS.has(r.scopeKind)) {
    findings.push(
      makeFinding(
        PartyResolutionErrorCode.InvalidDuplicateCandidate,
        PartyResolutionSeverity.Error,
        `${path}.scopeKind`,
        'Invalid scopeKind.',
      ),
    );
  }
  if (typeof r.partyId !== 'string' || !SAFE_ID_PATTERN.test(r.partyId)) {
    findings.push(
      makeFinding(
        PartyResolutionErrorCode.InvalidIdentifier,
        PartyResolutionSeverity.Error,
        `${path}.partyId`,
        'Invalid partyId.',
      ),
    );
  }
  if (!isNonEmptySafeString(r.canonicalKey, MAX_RESOLUTION_ID_LENGTH)) {
    findings.push(
      makeFinding(
        PartyResolutionErrorCode.InvalidIdentifier,
        PartyResolutionSeverity.Error,
        `${path}.canonicalKey`,
        'Invalid canonicalKey.',
      ),
    );
  }
  if (r.scopeKind === 'supplier' && (typeof r.supplierId !== 'string' || !SAFE_ID_PATTERN.test(r.supplierId))) {
    findings.push(
      makeFinding(
        PartyResolutionErrorCode.InvalidDuplicateCandidate,
        PartyResolutionSeverity.Error,
        `${path}.supplierId`,
        'supplier scope requires valid supplierId.',
      ),
    );
  }
  if (r.scopeKind === 'customer' && (typeof r.customerId !== 'string' || !SAFE_ID_PATTERN.test(r.customerId))) {
    findings.push(
      makeFinding(
        PartyResolutionErrorCode.InvalidDuplicateCandidate,
        PartyResolutionSeverity.Error,
        `${path}.customerId`,
        'customer scope requires valid customerId.',
      ),
    );
  }
  if (r.scopeKind === 'outlet' && (typeof r.outletId !== 'string' || !SAFE_ID_PATTERN.test(r.outletId))) {
    findings.push(
      makeFinding(
        PartyResolutionErrorCode.InvalidDuplicateCandidate,
        PartyResolutionSeverity.Error,
        `${path}.outletId`,
        'outlet scope requires valid outletId.',
      ),
    );
  }
  return r as DuplicateEntityReference;
}

export function validateDuplicateCandidate(
  input: unknown,
  options?: { readonly expectedTenantId?: TenantId },
): PartyResolutionValidationResult<DuplicateCandidateRecord> {
  const findings: PartyResolutionFinding[] = [];
  scanHostileInput(input, 'candidate', findings);
  if (findings.some((f) => f.severity === PartyResolutionSeverity.Critical)) {
    return buildResult<DuplicateCandidateRecord>(findings, null);
  }
  if (!isPlainObject(input)) {
    findings.push(
      makeFinding(
        PartyResolutionErrorCode.MalformedInput,
        PartyResolutionSeverity.Error,
        'candidate',
        'Must be a plain object.',
      ),
    );
    return buildResult<DuplicateCandidateRecord>(findings, null);
  }
  checkAllowedKeys(input, DUP_CANDIDATE_ALLOWED_KEYS, 'candidate', findings);

  for (const field of ['candidateId', 'tenantId'] as const) {
    if (typeof input[field] !== 'string' || !SAFE_ID_PATTERN.test(input[field] as string)) {
      findings.push(
        makeFinding(
          PartyResolutionErrorCode.InvalidIdentifier,
          PartyResolutionSeverity.Error,
          `candidate.${field}`,
          `Invalid ${field}.`,
        ),
      );
    }
  }
  if (options?.expectedTenantId && input.tenantId !== options.expectedTenantId) {
    findings.push(
      makeFinding(
        PartyResolutionErrorCode.TenantMismatch,
        PartyResolutionSeverity.Critical,
        'candidate.tenantId',
        'Tenant mismatch.',
      ),
    );
  }

  const sourceRef = validateDuplicateEntityRef(input.sourceRef, 'candidate.sourceRef', findings);
  const candidateRef = validateDuplicateEntityRef(
    input.candidateRef,
    'candidate.candidateRef',
    findings,
  );
  if (sourceRef && candidateRef) {
    if (
      typeof sourceRef.canonicalKey === 'string' &&
      typeof candidateRef.canonicalKey === 'string'
    ) {
      const cmp = asciiCompare(sourceRef.canonicalKey, candidateRef.canonicalKey);
      if (cmp === 0) {
        findings.push(
          makeFinding(
            PartyResolutionErrorCode.InvalidDuplicateCandidate,
            PartyResolutionSeverity.Error,
            'candidate',
            'Self-duplicate candidate pair is invalid.',
          ),
        );
      } else if (cmp > 0) {
        findings.push(
          makeFinding(
            PartyResolutionErrorCode.CanonicalPairOrderViolation,
            PartyResolutionSeverity.Error,
            'candidate',
            'Canonical pair ordering requires sourceRef.canonicalKey < candidateRef.canonicalKey.',
          ),
        );
      }
    }
  }

  if (!Array.isArray(input.signals)) {
    findings.push(
      makeFinding(
        PartyResolutionErrorCode.InvalidDuplicateCandidate,
        PartyResolutionSeverity.Error,
        'candidate.signals',
        'signals must be an array.',
      ),
    );
  } else if (input.signals.length === 0) {
    findings.push(
      makeFinding(
        PartyResolutionErrorCode.MissingRequiredEvidence,
        PartyResolutionSeverity.Error,
        'candidate.signals',
        'At least one match signal is required.',
      ),
    );
  } else if (input.signals.length > MAX_RESOLUTION_SIGNALS) {
    findings.push(
      makeFinding(
        PartyResolutionErrorCode.CollectionLimitExceeded,
        PartyResolutionSeverity.Error,
        'candidate.signals',
        `signals exceeds max (${MAX_RESOLUTION_SIGNALS}).`,
      ),
    );
  } else {
    for (let i = 0; i < input.signals.length; i++) {
      const s = input.signals[i];
      if (!isPlainObject(s)) {
        findings.push(
          makeFinding(
            PartyResolutionErrorCode.InvalidDuplicateCandidate,
            PartyResolutionSeverity.Error,
            `candidate.signals[${i}]`,
            'Signal must be a plain object.',
          ),
        );
        continue;
      }
      checkAllowedKeys(s, DUP_SIGNAL_ALLOWED_KEYS, `candidate.signals[${i}]`, findings);
      if (typeof s.signalType !== 'string' || !DUP_SIGNAL_TYPES.has(s.signalType)) {
        findings.push(
          makeFinding(
            PartyResolutionErrorCode.InvalidDuplicateCandidate,
            PartyResolutionSeverity.Error,
            `candidate.signals[${i}].signalType`,
            'Invalid signalType.',
          ),
        );
      }
      if (s.isSufficientIdentityProof !== false) {
        findings.push(
          makeFinding(
            PartyResolutionErrorCode.InsufficientIdentityProofClaim,
            PartyResolutionSeverity.Critical,
            `candidate.signals[${i}].isSufficientIdentityProof`,
            'No match signal (name, phone, email, address, tax ID, fuzzy) alone proves identity.',
          ),
        );
      }
      if (!isNonEmptySafeString(s.note, MAX_RESOLUTION_TEXT_LENGTH)) {
        findings.push(
          makeFinding(
            PartyResolutionErrorCode.TextLimitExceeded,
            PartyResolutionSeverity.Error,
            `candidate.signals[${i}].note`,
            'Signal note must be a non-empty safe string.',
          ),
        );
      }
    }
  }

  if (typeof input.confidenceBand !== 'string' || !CONFIDENCE_BANDS.has(input.confidenceBand)) {
    findings.push(
      makeFinding(
        PartyResolutionErrorCode.InvalidDuplicateCandidate,
        PartyResolutionSeverity.Error,
        'candidate.confidenceBand',
        'Invalid confidenceBand.',
      ),
    );
  }
  if (typeof input.completeness !== 'string' || !COMPLETENESS_SET.has(input.completeness)) {
    findings.push(
      makeFinding(
        PartyResolutionErrorCode.InvalidCompletenessState,
        PartyResolutionSeverity.Error,
        'candidate.completeness',
        'Must use exact 4-member EvidenceCompletenessState.',
      ),
    );
  }
  if (typeof input.caseStatus !== 'string' || !DUP_CASE_STATUSES.has(input.caseStatus)) {
    findings.push(
      makeFinding(
        PartyResolutionErrorCode.InvalidDuplicateCandidate,
        PartyResolutionSeverity.Error,
        'candidate.caseStatus',
        'Invalid caseStatus.',
      ),
    );
  }

  // AI advisory boundary: AI may ONLY create an `open` advisory candidate!
  if (input.detectedByActorKind === ActorKind.AiAgent) {
    if (input.aiAdvisoryOnly !== true || input.caseStatus !== 'open') {
      findings.push(
        makeFinding(
          PartyResolutionErrorCode.AiAuthorityForbidden,
          PartyResolutionSeverity.Critical,
          'candidate',
          'AI duplicate detection is strictly advisory-only and must remain in open status.',
        ),
      );
    }
  }
  if (
    (input.caseStatus === 'confirmed_duplicate_pending_resolution' ||
      input.caseStatus === 'dismissed_false_positive') &&
    (typeof input.reviewerActorId !== 'string' ||
      !SAFE_ID_PATTERN.test(input.reviewerActorId) ||
      !isNonEmptySafeString(input.reviewerDecisionNote, MAX_RESOLUTION_REASON_LENGTH))
  ) {
    findings.push(
      makeFinding(
        PartyResolutionErrorCode.MissingRequiredEvidence,
        PartyResolutionSeverity.Error,
        'candidate.reviewerActorId',
        'Confirmed or dismissed duplicate cases require human reviewerActorId and reviewerDecisionNote.',
      ),
    );
  }
  if (input.isIdentityMerged !== false || input.autoMergePerformed !== false) {
    findings.push(
      makeFinding(
        PartyResolutionErrorCode.AutoMergeForbidden,
        PartyResolutionSeverity.Critical,
        'candidate',
        'Duplicate candidate cases never merge identities or auto-merge.',
      ),
    );
  }
  if (typeof input.version !== 'number' || !Number.isInteger(input.version) || input.version < 1) {
    findings.push(
      makeFinding(
        PartyResolutionErrorCode.InvalidVersion,
        PartyResolutionSeverity.Error,
        'candidate.version',
        'version must be a positive integer.',
      ),
    );
  }

  validateProvenance(input.provenance, 'candidate.provenance', findings);
  validateNonClaims(input.nonClaims, 'candidate.nonClaims', findings);

  return buildResult(findings, input as unknown as DuplicateCandidateRecord);
}

// ---------------------------------------------------------------------------
// 4. Acyclic Append-Only Lineage DAG Validator
// ---------------------------------------------------------------------------

export function validatePartyIdentityLineageAcyclic(
  tenantId: TenantId,
  edges: readonly PartyIdentityLineageEdge[],
): LineageGraphCheckResult {
  const findings: PartyResolutionFinding[] = [];
  const adj = new Map<PartyId, PartyId[]>();
  const seenEdgeKeys = new Set<string>();

  for (let i = 0; i < edges.length; i++) {
    const e = edges[i];
    if (e.tenantId !== tenantId) {
      findings.push(
        makeFinding(
          PartyResolutionErrorCode.TenantMismatch,
          PartyResolutionSeverity.Critical,
          `edges[${i}].tenantId`,
          'Cross-tenant lineage edge rejected.',
        ),
      );
      continue;
    }
    if (!LINEAGE_REL_KINDS.has(e.relationKind)) {
      findings.push(
        makeFinding(
          PartyResolutionErrorCode.InvalidLineageEdge,
          PartyResolutionSeverity.Error,
          `edges[${i}].relationKind`,
          'Invalid lineage relationKind.',
        ),
      );
    }
    if (e.isDestructiveDelete !== false || e.isPersistedAuditRecord !== false) {
      findings.push(
        makeFinding(
          PartyResolutionErrorCode.DestructiveDeleteForbidden,
          PartyResolutionSeverity.Critical,
          `edges[${i}]`,
          'Lineage edges cannot claim destructive deletes or persisted audit storage.',
        ),
      );
    }
    if (e.sourcePartyId === e.targetPartyId) {
      findings.push(
        makeFinding(
          PartyResolutionErrorCode.LineageCycleDetected,
          PartyResolutionSeverity.Critical,
          `edges[${i}]`,
          `Self-referencing lineage edge on "${e.sourcePartyId}" creates a cycle.`,
        ),
      );
      return Object.freeze({
        valid: false,
        isAcyclic: false,
        cyclePartyIds: Object.freeze([e.sourcePartyId]),
        findings: Object.freeze(findings),
      });
    }
    const edgeKey = `${e.sourcePartyId}->${e.targetPartyId}:${e.relationKind}`;
    if (seenEdgeKeys.has(edgeKey)) {
      findings.push(
        makeFinding(
          PartyResolutionErrorCode.InvalidLineageEdge,
          PartyResolutionSeverity.Error,
          `edges[${i}]`,
          'Duplicate lineage edge detected.',
        ),
      );
    }
    seenEdgeKeys.add(edgeKey);
    const list = adj.get(e.sourcePartyId) ?? [];
    list.push(e.targetPartyId);
    adj.set(e.sourcePartyId, list);
  }

  // Deterministic sorted ASCII DFS active-stack cycle detection
  const WHITE = 0;
  const GRAY = 1;
  const BLACK = 2;
  const color = new Map<PartyId, number>();
  const stack: PartyId[] = [];
  const cyclePartyIds: PartyId[] = [];

  const nodes = Array.from(adj.keys()).sort(asciiCompare);
  const dfs = (u: PartyId): boolean => {
    color.set(u, GRAY);
    stack.push(u);
    const neighbors = (adj.get(u) ?? []).slice().sort(asciiCompare);
    for (const v of neighbors) {
      const c = color.get(v) ?? WHITE;
      if (c === GRAY) {
        const idx = stack.indexOf(v);
        cyclePartyIds.push(...stack.slice(idx));
        return true;
      }
      if (c === WHITE && dfs(v)) {
        return true;
      }
    }
    stack.pop();
    color.set(u, BLACK);
    return false;
  };

  for (const node of nodes) {
    if ((color.get(node) ?? WHITE) === WHITE && dfs(node)) {
      findings.push(
        makeFinding(
          PartyResolutionErrorCode.LineageCycleDetected,
          PartyResolutionSeverity.Critical,
          'edges',
          `Lineage cycle detected: ${cyclePartyIds.join(' -> ')}.`,
        ),
      );
      return Object.freeze({
        valid: false,
        isAcyclic: false,
        cyclePartyIds: Object.freeze(cyclePartyIds),
        findings: Object.freeze(findings),
      });
    }
  }

  const hasBlocking = findings.some(
    (f) =>
      f.severity === PartyResolutionSeverity.Error ||
      f.severity === PartyResolutionSeverity.Critical,
  );
  return Object.freeze({
    valid: !hasBlocking,
    isAcyclic: true,
    cyclePartyIds: Object.freeze([]),
    findings: Object.freeze(findings),
  });
}

// ---------------------------------------------------------------------------
// 5. Resolution Proposal & Execution Validators (`P5R-F08` SoD & Drift)
// ---------------------------------------------------------------------------

export function validateResolutionProposal(
  input: unknown,
  options?: {
    readonly expectedTenantId?: TenantId;
    readonly referenceTimeIso?: string;
  },
): PartyResolutionValidationResult<ResolutionProposalRecord> {
  const findings: PartyResolutionFinding[] = [];
  scanHostileInput(input, 'proposal', findings);
  if (findings.some((f) => f.severity === PartyResolutionSeverity.Critical)) {
    return buildResult<ResolutionProposalRecord>(findings, null);
  }
  if (!isPlainObject(input)) {
    findings.push(
      makeFinding(
        PartyResolutionErrorCode.MalformedInput,
        PartyResolutionSeverity.Error,
        'proposal',
        'Must be a plain object.',
      ),
    );
    return buildResult<ResolutionProposalRecord>(findings, null);
  }
  checkAllowedKeys(input, PROPOSAL_ALLOWED_KEYS, 'proposal', findings);

  for (const field of ['proposalId', 'tenantId', 'proposerActorId'] as const) {
    if (typeof input[field] !== 'string' || !SAFE_ID_PATTERN.test(input[field] as string)) {
      findings.push(
        makeFinding(
          PartyResolutionErrorCode.InvalidIdentifier,
          PartyResolutionSeverity.Error,
          `proposal.${field}`,
          `Invalid ${field}.`,
        ),
      );
    }
  }
  if (options?.expectedTenantId && input.tenantId !== options.expectedTenantId) {
    findings.push(
      makeFinding(
        PartyResolutionErrorCode.TenantMismatch,
        PartyResolutionSeverity.Critical,
        'proposal.tenantId',
        'Tenant mismatch.',
      ),
    );
  }
  if (
    typeof input.outcomeType !== 'string' ||
    !RESOLUTION_OUTCOMES.has(input.outcomeType)
  ) {
    findings.push(
      makeFinding(
        PartyResolutionErrorCode.InvalidResolutionProposal,
        PartyResolutionSeverity.Error,
        'proposal.outcomeType',
        'Invalid outcomeType.',
      ),
    );
  } else {
    if (input.outcomeType === 'destructive_delete_forbidden') {
      findings.push(
        makeFinding(
          PartyResolutionErrorCode.DestructiveDeleteForbidden,
          PartyResolutionSeverity.Critical,
          'proposal.outcomeType',
          'Destructive delete is permanently forbidden.',
        ),
      );
    }
    if (input.outcomeType === 'ownership_transfer_blocked') {
      findings.push(
        makeFinding(
          PartyResolutionErrorCode.OwnershipTransferUnresolved,
          PartyResolutionSeverity.Error,
          'proposal.outcomeType',
          'Ownership transfer policy is unresolved and blocked.',
        ),
      );
    }
    if (input.outcomeType === 'archival_disposition_blocked') {
      findings.push(
        makeFinding(
          PartyResolutionErrorCode.ArchivalDispositionUnresolved,
          PartyResolutionSeverity.Error,
          'proposal.outcomeType',
          'Archival disposition policy is unresolved (P5-OD-03).',
        ),
      );
    }
  }
  if (typeof input.status !== 'string' || !RESOLUTION_STATUSES.has(input.status)) {
    findings.push(
      makeFinding(
        PartyResolutionErrorCode.InvalidResolutionProposal,
        PartyResolutionSeverity.Error,
        'proposal.status',
        'Invalid proposal status.',
      ),
    );
  }
  if (
    input.isDestructiveDelete !== false ||
    input.autoMergePerformed !== false ||
    input.isOwnershipTransferExecuted !== false ||
    input.isSilentOverwritePerformed !== false
  ) {
    findings.push(
      makeFinding(
        PartyResolutionErrorCode.UnauthorizedResolutionOutcome,
        PartyResolutionSeverity.Critical,
        'proposal',
        'Destructive deletes, auto-merges, ownership transfers, and silent overwrites are forbidden.',
      ),
    );
  }
  if (input.dualSupplierIdConflict === true) {
    findings.push(
      makeFinding(
        PartyResolutionErrorCode.DualSupplierConflictUnresolved,
        PartyResolutionSeverity.Error,
        'proposal.dualSupplierIdConflict',
        'Dual active SupplierId merge tie-breaking requires owner policy (P5-OD-09 unresolved).',
      ),
    );
  }
  if (!isNonEmptySafeString(input.reasonDetail, MAX_RESOLUTION_REASON_LENGTH)) {
    findings.push(
      makeFinding(
        PartyResolutionErrorCode.MissingRequiredEvidence,
        PartyResolutionSeverity.Error,
        'proposal.reasonDetail',
        'reasonDetail is required.',
      ),
    );
  }
  const isMergeOrSplit =
    input.outcomeType === 'merge_superseded' || input.outcomeType === 'split_superseded';
  const sourcePartyIdSet = new Set<string>();
  const targetPartyIdSet = new Set<string>();

  if (!Array.isArray(input.sourcePartyIds)) {
    findings.push(
      makeFinding(
        PartyResolutionErrorCode.InvalidResolutionProposal,
        PartyResolutionSeverity.Error,
        'proposal.sourcePartyIds',
        'sourcePartyIds must be an array.',
      ),
    );
  } else {
    if (isMergeOrSplit && input.sourcePartyIds.length === 0) {
      findings.push(
        makeFinding(
          PartyResolutionErrorCode.InvalidResolutionProposal,
          PartyResolutionSeverity.Error,
          'proposal.sourcePartyIds',
          `${input.outcomeType} requires at least one sourcePartyId.`,
        ),
      );
    }
    for (let i = 0; i < input.sourcePartyIds.length; i++) {
      const id = input.sourcePartyIds[i];
      if (typeof id !== 'string' || !SAFE_ID_PATTERN.test(id)) {
        findings.push(
          makeFinding(
            PartyResolutionErrorCode.InvalidIdentifier,
            PartyResolutionSeverity.Error,
            `proposal.sourcePartyIds[${i}]`,
            'Invalid sourcePartyId.',
          ),
        );
      } else if (sourcePartyIdSet.has(id)) {
        findings.push(
          makeFinding(
            PartyResolutionErrorCode.InvalidResolutionProposal,
            PartyResolutionSeverity.Error,
            `proposal.sourcePartyIds[${i}]`,
            `Duplicate sourcePartyId "${id}".`,
          ),
        );
      } else {
        sourcePartyIdSet.add(id);
      }
    }
  }

  if (!Array.isArray(input.targetPartyIds)) {
    findings.push(
      makeFinding(
        PartyResolutionErrorCode.InvalidResolutionProposal,
        PartyResolutionSeverity.Error,
        'proposal.targetPartyIds',
        'targetPartyIds must be an array.',
      ),
    );
  } else {
    if (isMergeOrSplit && input.targetPartyIds.length === 0) {
      findings.push(
        makeFinding(
          PartyResolutionErrorCode.InvalidResolutionProposal,
          PartyResolutionSeverity.Error,
          'proposal.targetPartyIds',
          `${input.outcomeType} requires at least one targetPartyId.`,
        ),
      );
    }
    for (let i = 0; i < input.targetPartyIds.length; i++) {
      const id = input.targetPartyIds[i];
      if (typeof id !== 'string' || !SAFE_ID_PATTERN.test(id)) {
        findings.push(
          makeFinding(
            PartyResolutionErrorCode.InvalidIdentifier,
            PartyResolutionSeverity.Error,
            `proposal.targetPartyIds[${i}]`,
            'Invalid targetPartyId.',
          ),
        );
      } else if (targetPartyIdSet.has(id)) {
        findings.push(
          makeFinding(
            PartyResolutionErrorCode.InvalidResolutionProposal,
            PartyResolutionSeverity.Error,
            `proposal.targetPartyIds[${i}]`,
            `Duplicate targetPartyId "${id}".`,
          ),
        );
      } else {
        targetPartyIdSet.add(id);
        if (isMergeOrSplit && sourcePartyIdSet.has(id)) {
          findings.push(
            makeFinding(
              PartyResolutionErrorCode.LineageCycleDetected,
              PartyResolutionSeverity.Critical,
              `proposal.targetPartyIds[${i}]`,
              `sourcePartyIds and targetPartyIds must be disjoint (overlap on "${id}").`,
            ),
          );
        }
      }
    }
  }

  if (Array.isArray(input.expectedSourceVersions)) {
    const expectedVersionPartyIds = new Set<string>();
    for (let i = 0; i < input.expectedSourceVersions.length; i++) {
      const ref = input.expectedSourceVersions[i];
      if (!isPlainObject(ref)) {
        findings.push(
          makeFinding(
            PartyResolutionErrorCode.InvalidVersion,
            PartyResolutionSeverity.Error,
            `proposal.expectedSourceVersions[${i}]`,
            'Must be a plain object.',
          ),
        );
        continue;
      }
      checkAllowedKeys(
        ref,
        EXPECTED_VERSION_ALLOWED_KEYS,
        `proposal.expectedSourceVersions[${i}]`,
        findings,
      );
      if (typeof ref.partyId !== 'string' || !SAFE_ID_PATTERN.test(ref.partyId)) {
        findings.push(
          makeFinding(
            PartyResolutionErrorCode.InvalidIdentifier,
            PartyResolutionSeverity.Error,
            `proposal.expectedSourceVersions[${i}].partyId`,
            'Invalid partyId in expectedSourceVersions.',
          ),
        );
      } else if (expectedVersionPartyIds.has(ref.partyId)) {
        findings.push(
          makeFinding(
            PartyResolutionErrorCode.InvalidVersion,
            PartyResolutionSeverity.Error,
            `proposal.expectedSourceVersions[${i}].partyId`,
            `Duplicate expectedSourceVersions entry for Party "${ref.partyId}".`,
          ),
        );
      } else {
        expectedVersionPartyIds.add(ref.partyId);
      }
      if (
        typeof ref.expectedVersion !== 'number' ||
        !Number.isInteger(ref.expectedVersion) ||
        ref.expectedVersion < 1
      ) {
        findings.push(
          makeFinding(
            PartyResolutionErrorCode.InvalidVersion,
            PartyResolutionSeverity.Error,
            `proposal.expectedSourceVersions[${i}].expectedVersion`,
            'expectedVersion must be a positive integer.',
          ),
        );
      }
    }
    if (isMergeOrSplit) {
      const requiredIds = new Set<string>([...sourcePartyIdSet, ...targetPartyIdSet]);
      for (const reqId of requiredIds) {
        if (!expectedVersionPartyIds.has(reqId)) {
          findings.push(
            makeFinding(
              PartyResolutionErrorCode.InvalidVersion,
              PartyResolutionSeverity.Error,
              'proposal.expectedSourceVersions',
              `expectedSourceVersions is missing required entry for Party "${reqId}".`,
            ),
          );
        }
      }
    }
  } else {
    findings.push(
      makeFinding(
        PartyResolutionErrorCode.InvalidVersion,
        PartyResolutionSeverity.Error,
        'proposal.expectedSourceVersions',
        'expectedSourceVersions must be an array.',
      ),
    );
  }
  if (Array.isArray(input.dispositions)) {
    for (let i = 0; i < input.dispositions.length; i++) {
      const d = input.dispositions[i];
      if (!isPlainObject(d)) {
        findings.push(
          makeFinding(
            PartyResolutionErrorCode.InvalidResolutionProposal,
            PartyResolutionSeverity.Error,
            `proposal.dispositions[${i}]`,
            'Must be a plain object.',
          ),
        );
        continue;
      }
      checkAllowedKeys(d, DISPOSITION_ALLOWED_KEYS, `proposal.dispositions[${i}]`, findings);
      if (typeof d.action !== 'string' || !DISPOSITION_ACTIONS.has(d.action)) {
        findings.push(
          makeFinding(
            PartyResolutionErrorCode.InvalidResolutionProposal,
            PartyResolutionSeverity.Error,
            `proposal.dispositions[${i}].action`,
            'Invalid disposition action.',
          ),
        );
      }
    }
  }
  if (
    input.status === 'approved_for_execution' &&
    (input.outcomeType === 'merge_superseded' || input.outcomeType === 'split_superseded')
  ) {
    const expectedSubject = input.outcomeType === 'merge_superseded' ? 'party_merge' : 'party_split';
    if (
      typeof input.reviewerActorId !== 'string' ||
      input.reviewerActorId === input.proposerActorId
    ) {
      findings.push(
        makeFinding(
          PartyResolutionErrorCode.SegregationOfDutiesViolation,
          PartyResolutionSeverity.Error,
          'proposal.reviewerActorId',
          'SoD violation: reviewer/approver must differ from proposerActorId.',
        ),
      );
    }
    const tid = typeof input.tenantId === 'string' ? (input.tenantId as TenantId) : undefined;
    const app = input.approvalEvidence as Record<string, unknown> | null;
    if (
      !tid ||
      !app ||
      app.subjectType !== expectedSubject ||
      app.subjectId !== input.proposalId ||
      app.approverActorId !== input.reviewerActorId ||
      app.submitterActorId !== input.proposerActorId ||
      app.status !== 'approved' ||
      !validatePartyApprovalEvidence(app, tid, options?.referenceTimeIso).valid
    ) {
      findings.push(
        makeFinding(
          PartyResolutionErrorCode.InvalidApprovalEvidence,
          PartyResolutionSeverity.Error,
          'proposal.approvalEvidence',
          `approved_for_execution ${input.outcomeType} requires valid approved ${expectedSubject} approvalEvidence bound to proposalId, reviewerActorId, and proposerActorId.`,
        ),
      );
    }
  }
  if (typeof input.version !== 'number' || !Number.isInteger(input.version) || input.version < 1) {
    findings.push(
      makeFinding(
        PartyResolutionErrorCode.InvalidVersion,
        PartyResolutionSeverity.Error,
        'proposal.version',
        'version must be a positive integer.',
      ),
    );
  }
  validateProvenance(input.provenance, 'proposal.provenance', findings);
  validateNonClaims(input.nonClaims, 'proposal.nonClaims', findings);

  return buildResult(findings, input as unknown as ResolutionProposalRecord);
}

export function validateResolutionExecution(
  request: ResolutionExecutionRequest,
): PartyResolutionValidationResult<ResolutionTransitionEvent> {
  const findings: PartyResolutionFinding[] = [];
  const {
    proposal,
    involvedParties,
    partyHoldEvidences,
    existingLineageEdges,
    expectedProposalVersion,
    nextProposalVersion,
    idempotencyKey,
    priorSubmittedIdempotencyKeys,
    reasonDetail,
    requiredPermission,
    effectiveAtIso,
    referenceTimeIso,
    actor,
    tenantContext,
  } = request;

  if (tenantContext.source === 'header_unverified') {
    findings.push(
      makeFinding(
        PartyResolutionErrorCode.TenantContextUnverified,
        PartyResolutionSeverity.Critical,
        'tenantContext.source',
        'Unverified header tenant context cannot execute identity resolution.',
      ),
    );
  }
  if (tenantContext.tenantId !== proposal.tenantId || actor.tenantId !== proposal.tenantId) {
    findings.push(
      makeFinding(
        PartyResolutionErrorCode.TenantMismatch,
        PartyResolutionSeverity.Critical,
        'tenantId',
        'Cross-tenant mismatch on resolution execution.',
      ),
    );
  }
  if (actor.actorKind === ActorKind.AiAgent) {
    findings.push(
      makeFinding(
        PartyResolutionErrorCode.AiAuthorityForbidden,
        PartyResolutionSeverity.Critical,
        'actor.actorKind',
        'AI actors are strictly denied identity resolution execution under NO_AI.',
      ),
    );
  }

  // Re-validate proposal invariants
  const propRes = validateResolutionProposal(proposal, {
    expectedTenantId: proposal.tenantId,
    referenceTimeIso,
  });
  findings.push(...propRes.findings);

  if (proposal.status !== 'approved_for_execution') {
    findings.push(
      makeFinding(
        PartyResolutionErrorCode.UnauthorizedResolutionOutcome,
        PartyResolutionSeverity.Error,
        'proposal.status',
        `Only approved_for_execution proposals can execute (current: "${proposal.status}").`,
      ),
    );
  }
  if (
    proposal.outcomeType !== 'merge_superseded' &&
    proposal.outcomeType !== 'split_superseded'
  ) {
    findings.push(
      makeFinding(
        PartyResolutionErrorCode.UnauthorizedResolutionOutcome,
        PartyResolutionSeverity.Error,
        'proposal.outcomeType',
        `Outcome "${proposal.outcomeType}" is not eligible for lineage execution.`,
      ),
    );
  }

  const expectedPerm =
    proposal.outcomeType === 'merge_superseded'
      ? PARTY_PROVISIONAL_PERMISSIONS.MERGE_APPROVE
      : PARTY_PROVISIONAL_PERMISSIONS.SPLIT_APPROVE;
  if (requiredPermission !== expectedPerm || !actor.permissions.includes(expectedPerm)) {
    findings.push(
      makeFinding(
        PartyResolutionErrorCode.PermissionDenied,
        PartyResolutionSeverity.Error,
        'requiredPermission',
        `Missing required permission "${expectedPerm}".`,
      ),
    );
  }

  // Executor SoD (`P5R-F08` — strict 3-role separation: proposer != reviewer != executor)
  if (
    actor.actorId === proposal.proposerActorId ||
    (proposal.reviewerActorId !== null && actor.actorId === proposal.reviewerActorId)
  ) {
    findings.push(
      makeFinding(
        PartyResolutionErrorCode.SegregationOfDutiesViolation,
        PartyResolutionSeverity.Error,
        'actor.actorId',
        'Executor SoD violation: proposer or reviewer cannot execute the merge/split proposal.',
      ),
    );
  }

  // Expiry check (lexicographic ISO comparison; zero system clock)
  if (proposal.expiresAtIso !== null && isValidIso(effectiveAtIso)) {
    if (effectiveAtIso > proposal.expiresAtIso) {
      findings.push(
        makeFinding(
          PartyResolutionErrorCode.EvidenceExpired,
          PartyResolutionSeverity.Error,
          'proposal.expiresAtIso',
          'Resolution proposal has expired before execution.',
        ),
      );
    }
  }

  // Version & idempotency & timestamp regression
  if (expectedProposalVersion !== proposal.version) {
    findings.push(
      makeFinding(
        PartyResolutionErrorCode.StaleVersion,
        PartyResolutionSeverity.Error,
        'expectedProposalVersion',
        `Stale proposal version (${expectedProposalVersion}); current is ${proposal.version}.`,
      ),
    );
  }
  if (nextProposalVersion !== proposal.version + 1) {
    findings.push(
      makeFinding(
        PartyResolutionErrorCode.InvalidVersion,
        PartyResolutionSeverity.Error,
        'nextProposalVersion',
        `nextProposalVersion must equal ${proposal.version + 1}.`,
      ),
    );
  }
  if (!isNonEmptySafeString(idempotencyKey, MAX_RESOLUTION_ID_LENGTH)) {
    findings.push(
      makeFinding(
        PartyResolutionErrorCode.InvalidIdentifier,
        PartyResolutionSeverity.Error,
        'idempotencyKey',
        'Invalid idempotencyKey.',
      ),
    );
  } else if (priorSubmittedIdempotencyKeys.includes(idempotencyKey)) {
    findings.push(
      makeFinding(
        PartyResolutionErrorCode.ReplayedOperation,
        PartyResolutionSeverity.Error,
        'idempotencyKey',
        'Replayed idempotencyKey rejected (local caller-supplied check only).',
      ),
    );
  }
  if (!isValidIso(effectiveAtIso) || effectiveAtIso < proposal.provenance.updatedAtIso) {
    findings.push(
      makeFinding(
        PartyResolutionErrorCode.TimestampRegression,
        PartyResolutionSeverity.Error,
        'effectiveAtIso',
        'effectiveAtIso invalid or precedes proposal updatedAtIso.',
      ),
    );
  }
  if (!isNonEmptySafeString(reasonDetail, MAX_RESOLUTION_REASON_LENGTH)) {
    findings.push(
      makeFinding(
        PartyResolutionErrorCode.MissingRequiredEvidence,
        PartyResolutionSeverity.Error,
        'reasonDetail',
        'Execution requires non-empty reasonDetail.',
      ),
    );
  }

  // Involved party tenant, version drift, hold, and terminal checks
  const partyMap = new Map<PartyId, (typeof involvedParties)[number]>();
  for (const p of involvedParties) {
    if (p.tenantId !== proposal.tenantId) {
      findings.push(
        makeFinding(
          PartyResolutionErrorCode.TenantMismatch,
          PartyResolutionSeverity.Critical,
          'involvedParties',
          `Involved Party "${p.partyId}" belongs to a different tenant.`,
        ),
      );
    }
    if (partyMap.has(p.partyId)) {
      findings.push(
        makeFinding(
          PartyResolutionErrorCode.InvalidVersion,
          PartyResolutionSeverity.Error,
          'involvedParties',
          `Duplicate Party entry "${p.partyId}" in involvedParties.`,
        ),
      );
    }
    partyMap.set(p.partyId, p);
    if (PARTY_TERMINAL_STATES.has(p.lifecycleStatus)) {
      findings.push(
        makeFinding(
          PartyResolutionErrorCode.PartyTerminalOrSuperseded,
          PartyResolutionSeverity.Error,
          'involvedParties',
          `Involved Party "${p.partyId}" is already terminal/superseded ("${p.lifecycleStatus}").`,
        ),
      );
    }
    const holdActive =
      p.lifecycleStatus === 'restricted_hold' ||
      partyHoldEvidences.some(
        (h) => h.tenantId === proposal.tenantId && h.partyId === p.partyId && h.isHoldActive,
      );
    if (holdActive) {
      findings.push(
        makeFinding(
          PartyResolutionErrorCode.PartyHoldRestricted,
          PartyResolutionSeverity.Error,
          'partyHoldEvidences',
          `Active PARTY_HOLD on "${p.partyId}" blocks resolution execution.`,
        ),
      );
    }
  }
  const expectedVersionMap = new Map<PartyId, number>();
  for (const exp of proposal.expectedSourceVersions) {
    expectedVersionMap.set(exp.partyId, exp.expectedVersion);
    const actual = partyMap.get(exp.partyId);
    if (!actual || actual.version !== exp.expectedVersion) {
      findings.push(
        makeFinding(
          PartyResolutionErrorCode.StaleVersion,
          PartyResolutionSeverity.Error,
          'proposal.expectedSourceVersions',
          `Version drift detected on Party "${exp.partyId}".`,
        ),
      );
    }
  }
  for (const reqId of new Set<PartyId>([
    ...proposal.sourcePartyIds,
    ...proposal.targetPartyIds,
  ])) {
    if (!expectedVersionMap.has(reqId)) {
      findings.push(
        makeFinding(
          PartyResolutionErrorCode.InvalidVersion,
          PartyResolutionSeverity.Error,
          'proposal.expectedSourceVersions',
          `Missing expectedSourceVersions entry for Party "${reqId}".`,
        ),
      );
    }
    if (!partyMap.has(reqId)) {
      findings.push(
        makeFinding(
          PartyResolutionErrorCode.StaleVersion,
          PartyResolutionSeverity.Error,
          'involvedParties',
          `Missing involvedParties snapshot for Party "${reqId}".`,
        ),
      );
    }
  }

  // Acyclic lineage check combining existing + proposed edges (fail closed on empty sets)
  const proposedEdges: PartyIdentityLineageEdge[] = [];
  const relationKind =
    proposal.outcomeType === 'merge_superseded' ? 'merged_into' : 'split_into';
  for (const src of proposal.sourcePartyIds) {
    for (const tgt of proposal.targetPartyIds) {
      proposedEdges.push({
        lineageId: `lin-check-${src}-${tgt}` as PartyIdentityLineageEdge['lineageId'],
        tenantId: proposal.tenantId,
        proposalId: proposal.proposalId,
        sourcePartyId: src,
        targetPartyId: tgt,
        relationKind,
        recordedAtIso: effectiveAtIso,
        isDestructiveDelete: false,
        isPersistedAuditRecord: false,
      });
    }
  }
  if (
    proposal.sourcePartyIds.length === 0 ||
    proposal.targetPartyIds.length === 0 ||
    proposedEdges.length === 0
  ) {
    findings.push(
      makeFinding(
        PartyResolutionErrorCode.InvalidResolutionProposal,
        PartyResolutionSeverity.Error,
        'proposal',
        'merge_superseded/split_superseded execution requires non-empty sourcePartyIds and targetPartyIds to emit lineage edges.',
      ),
    );
  } else {
    const graphRes = validatePartyIdentityLineageAcyclic(proposal.tenantId, [
      ...existingLineageEdges,
      ...proposedEdges,
    ]);
    findings.push(...graphRes.findings);
  }

  const hasBlocking = findings.some(
    (f) =>
      f.severity === PartyResolutionSeverity.Error ||
      f.severity === PartyResolutionSeverity.Critical,
  );
  if (hasBlocking) {
    return buildResult<ResolutionTransitionEvent>(findings, null);
  }

  const event: ResolutionTransitionEvent = deepFreeze({
    eventId: `res-evt-${proposal.proposalId}-v${nextProposalVersion}` as ResolutionTransitionEventId,
    tenantId: proposal.tenantId,
    proposalId: proposal.proposalId,
    outcomeType: proposal.outcomeType,
    previousStatus: proposal.status,
    nextStatus: 'lineage_recorded',
    previousVersion: proposal.version,
    nextVersion: nextProposalVersion,
    actorId: actor.actorId,
    actorKind: actor.actorKind,
    reasonDetail,
    idempotencyKey,
    effectiveAtIso,
    isDestructiveDelete: false,
    autoMergePerformed: false,
    isSilentOverwritePerformed: false,
    isDurableIdempotency: false,
    isPersistedAuditRecord: false,
  });

  return buildResult(findings, event);
}
