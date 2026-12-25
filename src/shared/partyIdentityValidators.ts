/**
 * DISTROVA — P5.2: Deterministic Pure Validators for Canonical Party Identity
 * and Governance Contracts.
 *
 * Schema Version: `p5.2.v1`
 *
 * STRICT PURITY & SECURITY GUARANTEES:
 * - Zero `Date.now`, `new Date`, `Math.random`, `.localeCompare`, `node:crypto`,
 *   `fetch`, DB, ORM, or filesystem calls. Fully browser-safe isomorphic TS.
 * - Strict own-key allowlists reject unknown fields on every contract surface.
 * - Rejects own `__proto__` / `constructor` / `prototype`, getter/setter accessors,
 *   circular references, non-plain objects, oversized collections/strings, and
 *   disallowed personal PII keys recursively.
 * - Enforces `domains.ts` `AiAuthorityLevel.None` (`NO_AI`) parity on
 *   `CoreDistribution` — AI actors are denied ALL Party actions (read/write/verify/approve).
 * - Never claims persistence, DB uniqueness, global duplicate detection, legal/tax
 *   verification, or durable audit storage.
 */

import { AiAuthorityLevel, DatabaseRole, DomainId } from './constants.ts';
import { getDomainManifest } from './domains.ts';
import { SyncConflictPolicy, SyncOperationState } from './events.ts';
import {
  DISALLOWED_PARTY_PII_FIELDS,
  MAX_PARTY_ALIASES,
  MAX_PARTY_COLLECTION_SIZE,
  MAX_PARTY_EVIDENCE_ITEMS,
  MAX_PARTY_EXTERNAL_IDS,
  MAX_PARTY_IDENTIFIER_LENGTH,
  MAX_PARTY_NESTING_DEPTH,
  MAX_PARTY_REASON_LENGTH,
  MAX_PARTY_ROLE_REFS,
  MAX_PARTY_SCANNED_NODES,
  MAX_PARTY_TEXT_LENGTH,
  P5_OWNER_DECISION_IDS,
  PARTY_EVIDENCE_COMPLETENESS_STATES,
  PARTY_GOVERNANCE_NON_CLAIMS,
  PARTY_IDENTITY_CONTRACT_VERSION,
  PARTY_INHERITED_OWNER_DECISIONS,
  PartyFindingSeverity,
  PartyIdentityErrorCode,
  type PartyApprovalEvidenceRecord,
  type PartyGovernanceEvaluationRequest,
  type PartyGovernanceNonClaims,
  type PartyIdentityFinding,
  type PartyIdentityRecord,
  type PartyIdentitySyncEnvelope,
  type PartyOwnerDecisionInput,
  type PartyValidationResult,
  type PartyVersionTransitionCheckInput,
} from './partyIdentityContracts.ts';
import { ApprovalLifecycleStatus } from './procurementContracts.ts';
import {
  ActorKind,
  evaluateGovernanceGuard,
  type TenantId,
} from './security.ts';

// ---------------------------------------------------------------------------
// Strict Key Allowlists & Enumerations
// ---------------------------------------------------------------------------

const FORBIDDEN_PROTO_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

const PARTY_KINDS = new Set<string>([
  'legal_entity',
  'sole_proprietor',
  'individual_trader',
  'government_entity',
  'branch_placeholder',
]);

const PARTY_LIFECYCLE_STATUSES = new Set<string>([
  'unverified_draft',
  'pending_review',
  'active',
  'restricted_hold',
  'merged_superseded',
  'split_superseded',
  'archived',
]);

const PARTY_ALIAS_TYPES = new Set<string>([
  'trading_name',
  'former_legal_name',
  'urdu_script',
  'abbreviation',
]);

const PARTY_EXTERNAL_ID_TYPES = new Set<string>([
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

const PARTY_EVIDENCE_KINDS = new Set<string>([
  'business_profile_doc',
  'external_id_declaration',
  'tax_id_declaration',
  'manual_review_note',
  'other_unverified',
]);

const PARTY_VERIFICATION_STATES = new Set<string>([
  'UNVERIFIED_SUBMITTED',
  'MISSING',
  'NOT_APPLICABLE',
  'PENDING_MANUAL_REVIEW',
  'MANUALLY_REVIEWED_INTERNAL',
  'CONFLICTED',
  'EXPIRED',
  'REJECTED',
]);

const TAX_VERIFICATION_STATES = new Set<string>([
  'UNVERIFIED_EVIDENCE',
  'NOT_PROVIDED',
  'NOT_APPLICABLE',
]);

const COMPLETENESS_STATE_SET = new Set<string>(PARTY_EVIDENCE_COMPLETENESS_STATES);

const COMPLETENESS_REASON_CODES = new Set<string>([
  'LEGAL_NAME_MISSING',
  'IDENTITY_EVIDENCE_MISSING',
  'EVIDENCE_UNVERIFIED_ONLY',
  'EXTERNAL_ID_CONFLICT',
  'EVIDENCE_EXPIRED',
  'MISSING_HISTORY',
  'POLICY_UNRESOLVED',
]);

const APPROVAL_SUBJECT_TYPES = new Set<string>([
  'party_activation',
  'party_hold',
  'party_hold_release',
  'party_verification',
  'party_merge',
  'party_split',
  'party_archive',
  'supplier_relationship_lifecycle',
  'customer_relationship_lifecycle',
]);

const APPROVAL_LIFECYCLE_VALUES = new Set<string>(Object.values(ApprovalLifecycleStatus));

const VALID_DECISION_IDS = new Set<string>([
  ...P5_OWNER_DECISION_IDS,
  ...PARTY_INHERITED_OWNER_DECISIONS.map((d) => d.id),
]);

const VALID_SYNC_CONFLICT_POLICIES = new Set<string>(Object.values(SyncConflictPolicy));
const VALID_SYNC_STATES = new Set<string>(Object.values(SyncOperationState));

const PARTY_ALLOWED_KEYS = new Set([
  'partyId',
  'tenantId',
  'partyKind',
  'legalName',
  'displayNameEn',
  'displayNameUr',
  'tradingNameEn',
  'tradingNameUr',
  'parentPartyId',
  'lifecycleStatus',
  'version',
  'aliases',
  'externalIdentifiers',
  'identityEvidence',
  'linkedRoleRefs',
  'completeness',
  'completenessReasonCode',
  'unresolvedPolicyInputs',
  'provenance',
  'nonClaims',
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

const SUPPLIED_PROVENANCE_ALLOWED_KEYS = new Set([
  'sourceSystem',
  'sourceRefId',
  'suppliedAt',
  'suppliedBy',
  'isSupplierSuppliedUntrusted',
  'isPersistedAuditRecord',
]);

const EFFECTIVE_WINDOW_ALLOWED_KEYS = new Set(['validFrom', 'validUntil']);

const ALIAS_ALLOWED_KEYS = new Set([
  'partyAliasId',
  'tenantId',
  'partyId',
  'aliasType',
  'rawValue',
  'normalizedKey',
  'locale',
  'effectiveWindow',
  'isCanonicalIdentity',
]);

const EXTERNAL_ID_ALLOWED_KEYS = new Set([
  'recordId',
  'tenantId',
  'partyId',
  'identifierType',
  'issuer',
  'rawValue',
  'normalizedValue',
  'verificationState',
  'conflictState',
  'effectiveWindow',
  'isCanonicalIdentity',
  'isGloballyUnique',
  'isExternalAuthorityVerified',
  'provenance',
]);

const EVIDENCE_ALLOWED_KEYS = new Set([
  'evidenceId',
  'tenantId',
  'partyId',
  'evidenceKind',
  'issuer',
  'submittedValue',
  'normalizedValue',
  'evidenceRef',
  'verificationState',
  'taxVerificationState',
  'reviewedByActorId',
  'reviewedAtIso',
  'expiresAtIso',
  'isConflicted',
  'isExternalAuthorityVerified',
  'isTaxOrLegalVerificationPerformed',
  'provenance',
]);

const ROLE_REF_SUPPLIER_KEYS = new Set([
  'linkId',
  'tenantId',
  'partyId',
  'roleKind',
  'supplierId',
  'isRelationshipLifecycleAuthority',
]);

const ROLE_REF_CUSTOMER_KEYS = new Set([
  'linkId',
  'tenantId',
  'partyId',
  'roleKind',
  'customerId',
  'isRelationshipLifecycleAuthority',
]);

const NON_CLAIMS_ALLOWED_KEYS = new Set<keyof PartyGovernanceNonClaims>([
  'isPartyMasterAuthority',
  'isCanonicalIdentityAuthority',
  'isLegalIdentityVerified',
  'isTaxComplianceVerified',
  'isCreditApproved',
  'isFinancialSolvencyVerified',
  'isPaymentReliabilityVerified',
  'isAuthorizedToTransact',
  'isPersisted',
  'isDatabaseUnique',
  'isGlobalDuplicateCheckPerformed',
  'isAuditSinkPersisted',
  'isAuthorizationEnforced',
  'rolePermissionMatrixVerified',
  'isAccountingPolicyRatified',
  'isProductionReady',
  'aiAuthorityLevel',
]);

const APPROVAL_ALLOWED_KEYS = new Set([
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

const POLICY_INPUT_ALLOWED_KEYS = new Set([
  'decisionId',
  'resolutionState',
  'value',
  'signOffEvidenceRef',
  'isRatifiedByOwner',
]);

const SYNC_ENVELOPE_ALLOWED_KEYS = new Set([
  'operationId',
  'idempotencyKey',
  'tenantId',
  'originDatabase',
  'targetDatabase',
  'domain',
  'actionType',
  'baseVersion',
  'clientOccurredAt',
  'payloadChecksum',
  'conflictPolicy',
  'state',
  'payload',
]);

const NORMALIZED_DISALLOWED_PII_KEYS = new Set(
  Array.from(DISALLOWED_PARTY_PII_FIELDS, (k) => k.toLowerCase()),
);

const SAFE_ID_PATTERN = /^[a-zA-Z0-9._:/-]{1,128}$/;
const ISO_DATETIME_PATTERN =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/;
const ISO_DATE_ONLY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const UNSAFE_CONTROL_OR_BIDI_PATTERN =
  // eslint-disable-next-line no-control-regex
  /[\u0000-\u001F\u007F\u200B-\u200F\u202A-\u202E\u2066-\u2069]/;
const HASH_TOKEN_PATTERN = /^[a-zA-Z0-9_-]{8,128}$/;

const ARABIC_URDU_CHAR_MAP: Readonly<Record<string, string>> = Object.freeze({
  'ي': 'ی',
  'ك': 'ک',
  'ة': 'ہ',
  '۰': '0',
  '۱': '1',
  '۲': '2',
  '۳': '3',
  '۴': '4',
  '۵': '5',
  '۶': '6',
  '۷': '7',
  '۸': '8',
  '۹': '9',
  '٠': '0',
  '١': '1',
  '٢': '2',
  '٣': '3',
  '٤': '4',
  '٥': '5',
  '٦': '6',
  '٧': '7',
  '٨': '8',
  '٩': '9',
});

// ---------------------------------------------------------------------------
// Internal Pure Helpers
// ---------------------------------------------------------------------------

function makeFinding(
  code: PartyIdentityErrorCode,
  severity: PartyFindingSeverity,
  field: string,
  message: string,
  policyRef?: PartyOwnerDecisionInput['decisionId'] | null,
): PartyIdentityFinding {
  return Object.freeze({
    code,
    severity,
    field,
    message,
    ...(policyRef !== undefined ? { policyRef } : {}),
  });
}

function buildResult<TValue>(
  findings: readonly PartyIdentityFinding[],
  value: TValue | null,
): PartyValidationResult<TValue> {
  const hasBlocking = findings.some(
    (f) => f.severity === PartyFindingSeverity.Error || f.severity === PartyFindingSeverity.Critical,
  );
  return Object.freeze({
    valid: !hasBlocking,
    value: hasBlocking ? null : value,
    findings: Object.freeze([...findings]),
    contractVersion: PARTY_IDENTITY_CONTRACT_VERSION,
    nonClaims: PARTY_GOVERNANCE_NON_CLAIMS,
  });
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function isNonEmptyString(value: unknown, maxLen: number): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= maxLen;
}

function isIsoDateOrDateTime(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    (ISO_DATETIME_PATTERN.test(value) || ISO_DATE_ONLY_PATTERN.test(value))
  );
}

function isIsoDateTime(value: unknown): value is string {
  return typeof value === 'string' && ISO_DATETIME_PATTERN.test(value);
}

function compareAscii(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

/**
 * Recursive structural defense: prototype-pollution keys, getter/setter
 * accessors, circular refs, depth/node limits, and disallowed PII keys.
 */
function scanHostileInput(
  value: unknown,
  rootPath: string,
  findings: PartyIdentityFinding[],
  seen = new WeakSet<object>(),
  depth = 0,
  counter = { nodes: 0 },
): void {
  if (depth > MAX_PARTY_NESTING_DEPTH) {
    findings.push(
      makeFinding(
        PartyIdentityErrorCode.DepthOrNodeLimitExceeded,
        PartyFindingSeverity.Critical,
        rootPath,
        `Input nesting depth exceeds maximum (${MAX_PARTY_NESTING_DEPTH}).`,
      ),
    );
    return;
  }
  counter.nodes += 1;
  if (counter.nodes > MAX_PARTY_SCANNED_NODES) {
    findings.push(
      makeFinding(
        PartyIdentityErrorCode.DepthOrNodeLimitExceeded,
        PartyFindingSeverity.Critical,
        rootPath,
        `Input node count exceeds maximum (${MAX_PARTY_SCANNED_NODES}).`,
      ),
    );
    return;
  }
  if (value === null || typeof value !== 'object') {
    return;
  }
  if (seen.has(value)) {
    findings.push(
      makeFinding(
        PartyIdentityErrorCode.CircularReference,
        PartyFindingSeverity.Critical,
        rootPath,
        'Circular reference detected in input payload.',
      ),
    );
    return;
  }
  seen.add(value);
  try {
    if (Array.isArray(value)) {
      if (value.length > MAX_PARTY_COLLECTION_SIZE) {
        findings.push(
          makeFinding(
            PartyIdentityErrorCode.CollectionLimitExceeded,
            PartyFindingSeverity.Error,
            rootPath,
            `Array length ${value.length} exceeds maximum (${MAX_PARTY_COLLECTION_SIZE}).`,
          ),
        );
        return;
      }
      for (let i = 0; i < value.length; i += 1) {
        scanHostileInput(value[i], `${rootPath}[${i}]`, findings, seen, depth + 1, counter);
      }
      return;
    }

    if (!isPlainObject(value)) {
      findings.push(
        makeFinding(
          PartyIdentityErrorCode.MalformedInput,
          PartyFindingSeverity.Error,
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
            PartyIdentityErrorCode.PrototypePollutionKey,
            PartyFindingSeverity.Critical,
            fieldPath,
            'Forbidden prototype-pollution key detected.',
          ),
        );
        continue;
      }
      if (NORMALIZED_DISALLOWED_PII_KEYS.has(key.toLowerCase())) {
        findings.push(
          makeFinding(
            PartyIdentityErrorCode.DisallowedPiiField,
            PartyFindingSeverity.Error,
            fieldPath,
            'Disallowed sensitive personal-data field rejected by P5 PII minimization policy.',
            'P5-OD-02',
          ),
        );
        continue;
      }
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (descriptor && (descriptor.get !== undefined || descriptor.set !== undefined)) {
        findings.push(
          makeFinding(
            PartyIdentityErrorCode.AccessorPropertyForbidden,
            PartyFindingSeverity.Critical,
            fieldPath,
            'Getter/setter accessor properties are forbidden on contract payloads.',
          ),
        );
        continue;
      }
      scanHostileInput(value[key], fieldPath, findings, seen, depth + 1, counter);
    }
  } finally {
    seen.delete(value);
  }
}

function checkAllowedKeys(
  obj: Record<string, unknown>,
  allowedKeys: ReadonlySet<string>,
  path: string,
  findings: PartyIdentityFinding[],
): void {
  for (const key of Object.keys(obj)) {
    if (!allowedKeys.has(key)) {
      findings.push(
        makeFinding(
          PartyIdentityErrorCode.UnknownField,
          PartyFindingSeverity.Error,
          `${path}.${key}`,
          `Unknown field "${key}" is not allowed in p5.2.v1 contract.`,
        ),
      );
    }
  }
}

// ---------------------------------------------------------------------------
// Public Pure Helpers
// ---------------------------------------------------------------------------

/**
 * Returns the frozen canonical P5 non-claims constant (`P5R-F13`).
 */
export function createPartyGovernanceNonClaims(): PartyGovernanceNonClaims {
  return PARTY_GOVERNANCE_NON_CLAIMS;
}

/**
 * Deterministic, locale-independent ASCII/Urdu safe identifier normalizer.
 * Rejects control characters, bidirectional spoofing markers, and empty results.
 */
export function normalizePartyIdentifierSafe(
  raw: string,
): { readonly ok: true; readonly normalized: string } | { readonly ok: false; readonly reason: string } {
  if (typeof raw !== 'string') {
    return { ok: false, reason: 'Identifier must be a string.' };
  }
  if (raw.length > MAX_PARTY_IDENTIFIER_LENGTH) {
    return { ok: false, reason: `Identifier exceeds max length (${MAX_PARTY_IDENTIFIER_LENGTH}).` };
  }
  if (UNSAFE_CONTROL_OR_BIDI_PATTERN.test(raw)) {
    return { ok: false, reason: 'Identifier contains unsafe control or bidirectional spoofing characters.' };
  }
  let mapped = '';
  for (const ch of raw) {
    mapped += ARABIC_URDU_CHAR_MAP[ch] ?? ch;
  }
  const collapsed = mapped
    .trim()
    .replace(/[\s-]+/g, '')
    .toUpperCase();
  if (collapsed.length === 0) {
    return { ok: false, reason: 'Identifier is empty after safe normalization.' };
  }
  return { ok: true, normalized: collapsed };
}

/**
 * Deterministic ASCII key-sorted JSON serializer (BigInt-safe, zero `.localeCompare`).
 */
export function serializePartyCanonicalJson(value: unknown): string {
  if (value === null || value === undefined) {
    return 'null';
  }
  if (typeof value === 'bigint') {
    return JSON.stringify(value.toString());
  }
  if (typeof value === 'boolean' || typeof value === 'number' || typeof value === 'string') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => serializePartyCanonicalJson(item)).join(',')}]`;
  }
  if (isPlainObject(value)) {
    const keys = Object.keys(value).sort(compareAscii);
    return `{${keys
      .map((k) => `${JSON.stringify(k)}:${serializePartyCanonicalJson(value[k])}`)
      .join(',')}}`;
  }
  return 'null';
}

// ---------------------------------------------------------------------------
// Internal Sub-Validators
// ---------------------------------------------------------------------------

function validateEffectiveWindow(
  raw: unknown,
  path: string,
  findings: PartyIdentityFinding[],
): void {
  if (!isPlainObject(raw)) {
    findings.push(
      makeFinding(
        PartyIdentityErrorCode.InvalidEffectiveDateRange,
        PartyFindingSeverity.Error,
        path,
        'effectiveWindow must be a plain object.',
      ),
    );
    return;
  }
  checkAllowedKeys(raw, EFFECTIVE_WINDOW_ALLOWED_KEYS, path, findings);
  if (!isIsoDateOrDateTime(raw.validFrom)) {
    findings.push(
      makeFinding(
        PartyIdentityErrorCode.InvalidEffectiveDateRange,
        PartyFindingSeverity.Error,
        `${path}.validFrom`,
        'validFrom must be an ISO-8601 date or datetime string.',
      ),
    );
  }
  if (raw.validUntil !== null) {
    if (!isIsoDateOrDateTime(raw.validUntil)) {
      findings.push(
        makeFinding(
          PartyIdentityErrorCode.InvalidEffectiveDateRange,
          PartyFindingSeverity.Error,
          `${path}.validUntil`,
          'validUntil must be null or an ISO-8601 date/datetime string.',
        ),
      );
    } else if (isIsoDateOrDateTime(raw.validFrom) && compareAscii(raw.validUntil, raw.validFrom) < 0) {
      findings.push(
        makeFinding(
          PartyIdentityErrorCode.InvalidEffectiveDateRange,
          PartyFindingSeverity.Error,
          `${path}.validUntil`,
          'validUntil must not precede validFrom.',
        ),
      );
    }
  }
}

function validateSuppliedProvenance(
  raw: unknown,
  path: string,
  findings: PartyIdentityFinding[],
): string | null {
  if (!isPlainObject(raw)) {
    findings.push(
      makeFinding(
        PartyIdentityErrorCode.InvalidProvenance,
        PartyFindingSeverity.Error,
        path,
        'provenance must be a plain object.',
      ),
    );
    return null;
  }
  checkAllowedKeys(raw, SUPPLIED_PROVENANCE_ALLOWED_KEYS, path, findings);
  if (!isNonEmptyString(raw.sourceSystem, MAX_PARTY_TEXT_LENGTH)) {
    findings.push(
      makeFinding(
        PartyIdentityErrorCode.InvalidProvenance,
        PartyFindingSeverity.Error,
        `${path}.sourceSystem`,
        'sourceSystem must be a non-empty bounded string.',
      ),
    );
  }
  if (!isNonEmptyString(raw.sourceRefId, MAX_PARTY_IDENTIFIER_LENGTH)) {
    findings.push(
      makeFinding(
        PartyIdentityErrorCode.InvalidProvenance,
        PartyFindingSeverity.Error,
        `${path}.sourceRefId`,
        'sourceRefId must be a non-empty bounded string.',
      ),
    );
  }
  if (!isIsoDateTime(raw.suppliedAt)) {
    findings.push(
      makeFinding(
        PartyIdentityErrorCode.InvalidProvenance,
        PartyFindingSeverity.Error,
        `${path}.suppliedAt`,
        'suppliedAt must be an ISO-8601 datetime string.',
      ),
    );
  }
  if (typeof raw.suppliedBy !== 'string' || !SAFE_ID_PATTERN.test(raw.suppliedBy)) {
    findings.push(
      makeFinding(
        PartyIdentityErrorCode.InvalidProvenance,
        PartyFindingSeverity.Error,
        `${path}.suppliedBy`,
        'suppliedBy must be a valid actor identifier.',
      ),
    );
  }
  if (raw.isSupplierSuppliedUntrusted !== true) {
    findings.push(
      makeFinding(
        PartyIdentityErrorCode.InvalidProvenance,
        PartyFindingSeverity.Error,
        `${path}.isSupplierSuppliedUntrusted`,
        'Caller-supplied provenance must preserve isSupplierSuppliedUntrusted: true.',
      ),
    );
  }
  if (raw.isPersistedAuditRecord !== false) {
    findings.push(
      makeFinding(
        PartyIdentityErrorCode.InvalidProvenance,
        PartyFindingSeverity.Error,
        `${path}.isPersistedAuditRecord`,
        'Pure contract provenance cannot claim isPersistedAuditRecord: true.',
      ),
    );
  }
  return typeof raw.suppliedBy === 'string' ? raw.suppliedBy : null;
}

function validateNonClaims(
  raw: unknown,
  path: string,
  findings: PartyIdentityFinding[],
): void {
  if (!isPlainObject(raw)) {
    findings.push(
      makeFinding(
        PartyIdentityErrorCode.InvalidNonClaims,
        PartyFindingSeverity.Critical,
        path,
        'nonClaims must be a plain object.',
      ),
    );
    return;
  }
  checkAllowedKeys(raw, NON_CLAIMS_ALLOWED_KEYS, path, findings);
  for (const [key, expected] of Object.entries(PARTY_GOVERNANCE_NON_CLAIMS)) {
    if (raw[key] !== expected) {
      findings.push(
        makeFinding(
          PartyIdentityErrorCode.InvalidNonClaims,
          PartyFindingSeverity.Critical,
          `${path}.${key}`,
          `nonClaims.${key} must strictly equal ${JSON.stringify(expected)}.`,
        ),
      );
    }
  }
}

// ---------------------------------------------------------------------------
// Public Validators
// ---------------------------------------------------------------------------

/**
 * Validates `NO_AI` parity with `src/shared/domains.ts` (`CoreDistribution`)
 * and denies AI actors unconditionally on ALL Party operations (`P5R-F06`).
 */
export function validatePartyGovernanceRequest(
  request: PartyGovernanceEvaluationRequest,
): PartyValidationResult<true> {
  const findings: PartyIdentityFinding[] = [];
  const coreAiLevel = getDomainManifest(DomainId.CoreDistribution).aiGovernance.level;

  if (coreAiLevel !== AiAuthorityLevel.None) {
    findings.push(
      makeFinding(
        PartyIdentityErrorCode.AiAuthorityForbidden,
        PartyFindingSeverity.Critical,
        'domainManifest.aiGovernance.level',
        'CoreDistribution AI governance parity violation: expected AiAuthorityLevel.None.',
      ),
    );
  }

  if (request.tenantContext.source !== 'auth_token') {
    findings.push(
      makeFinding(
        PartyIdentityErrorCode.TenantContextUnverified,
        PartyFindingSeverity.Critical,
        'tenantContext.source',
        'Untrusted tenant context rejected (header_unverified is fail-closed denied).',
      ),
    );
  }

  if (
    request.tenantContext.tenantId !== request.targetTenantId ||
    request.principal.tenantId !== request.targetTenantId
  ) {
    findings.push(
      makeFinding(
        PartyIdentityErrorCode.TenantMismatch,
        PartyFindingSeverity.Critical,
        'tenantId',
        'Cross-tenant Party access denied.',
      ),
    );
  }

  if (request.principal.actorKind === ActorKind.AiAgent) {
    findings.push(
      makeFinding(
        PartyIdentityErrorCode.AiAuthorityForbidden,
        PartyFindingSeverity.Critical,
        'principal.actorKind',
        'AI actors are permanently denied Party identity actions under CoreDistribution NO_AI governance.',
      ),
    );
    return buildResult<true>(findings, null);
  }

  const guardResult = evaluateGovernanceGuard({
    principal: request.principal,
    targetTenantId: request.targetTenantId,
    requiredPermission: request.requiredPermission,
    isStateMutating: request.isStateMutating,
  });

  if (!guardResult.allowed) {
    findings.push(
      makeFinding(
        request.principal.tenantId !== request.targetTenantId
          ? PartyIdentityErrorCode.TenantMismatch
          : PartyIdentityErrorCode.PermissionDenied,
        PartyFindingSeverity.Error,
        'principal.permissions',
        'Party governance guard denied the requested operation.',
        'P5-OD-01',
      ),
    );
  }

  return buildResult(findings, true);
}

/**
 * Validates P5-owned `PartyApprovalEvidenceRecord` (`P5R-F02`).
 */
export function validatePartyApprovalEvidence(
  input: unknown,
  expectedTenantId: TenantId,
  referenceTimeIso?: string,
): PartyValidationResult<PartyApprovalEvidenceRecord> {
  const findings: PartyIdentityFinding[] = [];
  scanHostileInput(input, 'approval', findings);
  if (findings.some((f) => f.severity === PartyFindingSeverity.Critical)) {
    return buildResult<PartyApprovalEvidenceRecord>(findings, null);
  }
  if (!isPlainObject(input)) {
    findings.push(
      makeFinding(
        PartyIdentityErrorCode.MalformedInput,
        PartyFindingSeverity.Error,
        'approval',
        'Approval evidence must be a plain object.',
      ),
    );
    return buildResult<PartyApprovalEvidenceRecord>(findings, null);
  }
  checkAllowedKeys(input, APPROVAL_ALLOWED_KEYS, 'approval', findings);

  if (typeof input.approvalId !== 'string' || !SAFE_ID_PATTERN.test(input.approvalId)) {
    findings.push(
      makeFinding(PartyIdentityErrorCode.InvalidApprovalEvidence, PartyFindingSeverity.Error, 'approval.approvalId', 'Invalid approvalId.'),
    );
  }
  if (input.tenantId !== expectedTenantId) {
    findings.push(
      makeFinding(PartyIdentityErrorCode.TenantMismatch, PartyFindingSeverity.Critical, 'approval.tenantId', 'Approval tenant does not match target tenant.'),
    );
  }
  if (typeof input.subjectType !== 'string' || !APPROVAL_SUBJECT_TYPES.has(input.subjectType)) {
    findings.push(
      makeFinding(PartyIdentityErrorCode.InvalidApprovalEvidence, PartyFindingSeverity.Error, 'approval.subjectType', 'Unsupported P5 approval subjectType.'),
    );
  }
  if (typeof input.subjectId !== 'string' || !SAFE_ID_PATTERN.test(input.subjectId)) {
    findings.push(
      makeFinding(PartyIdentityErrorCode.InvalidApprovalEvidence, PartyFindingSeverity.Error, 'approval.subjectId', 'Invalid subjectId.'),
    );
  }
  if (typeof input.subjectVersion !== 'number' || !Number.isInteger(input.subjectVersion) || input.subjectVersion < 1) {
    findings.push(
      makeFinding(PartyIdentityErrorCode.InvalidVersion, PartyFindingSeverity.Error, 'approval.subjectVersion', 'subjectVersion must be a positive integer.'),
    );
  }
  if (typeof input.status !== 'string' || !APPROVAL_LIFECYCLE_VALUES.has(input.status)) {
    findings.push(
      makeFinding(PartyIdentityErrorCode.InvalidApprovalEvidence, PartyFindingSeverity.Error, 'approval.status', 'Invalid approval status.'),
    );
  }
  if (input.approverActorKind === ActorKind.AiAgent) {
    findings.push(
      makeFinding(PartyIdentityErrorCode.AiAuthorityForbidden, PartyFindingSeverity.Critical, 'approval.approverActorKind', 'AI actors cannot issue Party approval evidence.'),
    );
  } else if (
    input.approverActorKind !== ActorKind.HumanUser &&
    input.approverActorKind !== ActorKind.ServiceAccount
  ) {
    findings.push(
      makeFinding(PartyIdentityErrorCode.InvalidApprovalEvidence, PartyFindingSeverity.Error, 'approval.approverActorKind', 'Invalid approverActorKind.'),
    );
  }
  if (typeof input.approverActorId !== 'string' || !SAFE_ID_PATTERN.test(input.approverActorId)) {
    findings.push(
      makeFinding(PartyIdentityErrorCode.InvalidApprovalEvidence, PartyFindingSeverity.Error, 'approval.approverActorId', 'Invalid approverActorId.'),
    );
  }
  if (typeof input.submitterActorId !== 'string' || !SAFE_ID_PATTERN.test(input.submitterActorId)) {
    findings.push(
      makeFinding(PartyIdentityErrorCode.InvalidApprovalEvidence, PartyFindingSeverity.Error, 'approval.submitterActorId', 'Invalid submitterActorId.'),
    );
  }
  if (
    typeof input.approverActorId === 'string' &&
    typeof input.submitterActorId === 'string' &&
    input.approverActorId === input.submitterActorId
  ) {
    findings.push(
      makeFinding(PartyIdentityErrorCode.SegregationOfDutiesViolation, PartyFindingSeverity.Error, 'approval.approverActorId', 'Approver must differ from submitter (SoD).'),
    );
  }
  if (input.approverPermissionGranted !== true) {
    findings.push(
      makeFinding(PartyIdentityErrorCode.PermissionDenied, PartyFindingSeverity.Error, 'approval.approverPermissionGranted', 'Approver permission must be granted.'),
    );
  }
  if (!isNonEmptyString(input.decisionReason, MAX_PARTY_REASON_LENGTH)) {
    findings.push(
      makeFinding(PartyIdentityErrorCode.InvalidApprovalEvidence, PartyFindingSeverity.Error, 'approval.decisionReason', 'decisionReason must be non-empty and bounded.'),
    );
  }
  if (!isIsoDateTime(input.decidedAtIso)) {
    findings.push(
      makeFinding(PartyIdentityErrorCode.InvalidApprovalEvidence, PartyFindingSeverity.Error, 'approval.decidedAtIso', 'decidedAtIso must be an ISO-8601 datetime.'),
    );
  }
  if (input.expiresAtIso !== null) {
    if (!isIsoDateTime(input.expiresAtIso)) {
      findings.push(
        makeFinding(PartyIdentityErrorCode.InvalidApprovalEvidence, PartyFindingSeverity.Error, 'approval.expiresAtIso', 'expiresAtIso must be null or ISO-8601 datetime.'),
      );
    } else if (isIsoDateTime(input.decidedAtIso) && compareAscii(input.expiresAtIso, input.decidedAtIso) <= 0) {
      findings.push(
        makeFinding(PartyIdentityErrorCode.InvalidEffectiveDateRange, PartyFindingSeverity.Error, 'approval.expiresAtIso', 'expiresAtIso must be strictly after decidedAtIso.'),
      );
    } else if (referenceTimeIso && isIsoDateTime(referenceTimeIso) && compareAscii(input.expiresAtIso, referenceTimeIso) < 0) {
      findings.push(
        makeFinding(PartyIdentityErrorCode.EvidenceExpired, PartyFindingSeverity.Error, 'approval.expiresAtIso', 'Approval evidence has expired.'),
      );
    }
  }
  if (typeof input.payloadHash !== 'string' || !HASH_TOKEN_PATTERN.test(input.payloadHash)) {
    findings.push(
      makeFinding(PartyIdentityErrorCode.InvalidApprovalEvidence, PartyFindingSeverity.Error, 'approval.payloadHash', 'payloadHash must be a valid bounded hash token.'),
    );
  }
  if (input.isPersistedAuditRecord !== false) {
    findings.push(
      makeFinding(PartyIdentityErrorCode.InvalidApprovalEvidence, PartyFindingSeverity.Error, 'approval.isPersistedAuditRecord', 'Pure contract approval cannot claim durable audit persistence.'),
    );
  }

  return buildResult(findings, input as unknown as PartyApprovalEvidenceRecord);
}

/**
 * Validates P5-owned `PartyOwnerDecisionInput` (`P5R-F02`).
 */
export function validatePartyOwnerDecisionInput(
  input: unknown,
  path = 'policyInput',
): PartyValidationResult<PartyOwnerDecisionInput> {
  const findings: PartyIdentityFinding[] = [];
  scanHostileInput(input, path, findings);
  if (findings.some((f) => f.severity === PartyFindingSeverity.Critical)) {
    return buildResult<PartyOwnerDecisionInput>(findings, null);
  }
  if (!isPlainObject(input)) {
    findings.push(
      makeFinding(PartyIdentityErrorCode.InvalidPolicyInput, PartyFindingSeverity.Error, path, 'Policy input must be a plain object.'),
    );
    return buildResult<PartyOwnerDecisionInput>(findings, null);
  }
  checkAllowedKeys(input, POLICY_INPUT_ALLOWED_KEYS, path, findings);

  if (typeof input.decisionId !== 'string' || !VALID_DECISION_IDS.has(input.decisionId)) {
    findings.push(
      makeFinding(PartyIdentityErrorCode.InvalidPolicyInput, PartyFindingSeverity.Error, `${path}.decisionId`, 'Unknown owner decision ID (expected P5-OD-01..08 or OD-01..10).'),
    );
  }
  if (
    input.resolutionState !== 'UNRESOLVED_OWNER_SIGN_OFF_REQUIRED' &&
    input.resolutionState !== 'EXPLICIT_CALLER_SUPPLIED'
  ) {
    findings.push(
      makeFinding(PartyIdentityErrorCode.InvalidPolicyInput, PartyFindingSeverity.Error, `${path}.resolutionState`, 'Invalid resolutionState.'),
    );
  }
  if (typeof input.isRatifiedByOwner !== 'boolean') {
    findings.push(
      makeFinding(PartyIdentityErrorCode.InvalidPolicyInput, PartyFindingSeverity.Error, `${path}.isRatifiedByOwner`, 'isRatifiedByOwner must be boolean.'),
    );
  }
  if (input.signOffEvidenceRef !== null && !isNonEmptyString(input.signOffEvidenceRef, MAX_PARTY_IDENTIFIER_LENGTH)) {
    findings.push(
      makeFinding(PartyIdentityErrorCode.InvalidPolicyInput, PartyFindingSeverity.Error, `${path}.signOffEvidenceRef`, 'signOffEvidenceRef must be null or bounded non-empty string.'),
    );
  }
  if (input.resolutionState === 'UNRESOLVED_OWNER_SIGN_OFF_REQUIRED' && input.isRatifiedByOwner === true) {
    findings.push(
      makeFinding(PartyIdentityErrorCode.InvalidPolicyInput, PartyFindingSeverity.Error, `${path}.isRatifiedByOwner`, 'Unresolved policy cannot claim isRatifiedByOwner: true.'),
    );
  }
  if (input.isRatifiedByOwner === true && input.signOffEvidenceRef === null) {
    findings.push(
      makeFinding(PartyIdentityErrorCode.InvalidPolicyInput, PartyFindingSeverity.Error, `${path}.signOffEvidenceRef`, 'Ratified policy requires non-null signOffEvidenceRef.'),
    );
  }

  return buildResult(findings, input as unknown as PartyOwnerDecisionInput);
}

/**
 * Validates a canonical `PartyIdentityRecord` (`p5.2.v1`).
 */
export function validatePartyIdentityRecord(
  input: unknown,
  options?: {
    readonly expectedTenantId?: TenantId;
    readonly referenceTimeIso?: string;
  },
): PartyValidationResult<PartyIdentityRecord> {
  const findings: PartyIdentityFinding[] = [];
  scanHostileInput(input, 'party', findings);
  if (findings.some((f) => f.severity === PartyFindingSeverity.Critical)) {
    return buildResult<PartyIdentityRecord>(findings, null);
  }
  if (!isPlainObject(input)) {
    findings.push(
      makeFinding(PartyIdentityErrorCode.MalformedInput, PartyFindingSeverity.Error, 'party', 'Party record must be a plain object.'),
    );
    return buildResult<PartyIdentityRecord>(findings, null);
  }
  checkAllowedKeys(input, PARTY_ALLOWED_KEYS, 'party', findings);

  // Core IDs & Tenant
  if (typeof input.partyId !== 'string' || !SAFE_ID_PATTERN.test(input.partyId)) {
    findings.push(
      makeFinding(PartyIdentityErrorCode.InvalidIdentifier, PartyFindingSeverity.Error, 'party.partyId', 'partyId must be a valid canonical identifier.'),
    );
  }
  if (typeof input.tenantId !== 'string' || !SAFE_ID_PATTERN.test(input.tenantId)) {
    findings.push(
      makeFinding(PartyIdentityErrorCode.InvalidIdentifier, PartyFindingSeverity.Error, 'party.tenantId', 'tenantId must be a valid identifier.'),
    );
  } else if (options?.expectedTenantId && input.tenantId !== options.expectedTenantId) {
    findings.push(
      makeFinding(PartyIdentityErrorCode.TenantMismatch, PartyFindingSeverity.Critical, 'party.tenantId', 'Party tenant does not match expected tenant context.'),
    );
  }
  const partyId = typeof input.partyId === 'string' ? input.partyId : '';
  const tenantId = typeof input.tenantId === 'string' ? input.tenantId : '';

  // Classification, Names & Parent Cycle
  if (typeof input.partyKind !== 'string' || !PARTY_KINDS.has(input.partyKind)) {
    findings.push(
      makeFinding(PartyIdentityErrorCode.InvalidClassification, PartyFindingSeverity.Error, 'party.partyKind', 'Unsupported partyKind.'),
    );
  }
  if (input.legalName !== null && !isNonEmptyString(input.legalName, MAX_PARTY_TEXT_LENGTH)) {
    findings.push(
      makeFinding(PartyIdentityErrorCode.TextLimitExceeded, PartyFindingSeverity.Error, 'party.legalName', 'legalName must be null or a non-empty bounded string.'),
    );
  }
  if (typeof input.displayNameEn === 'string' && input.displayNameEn.length > MAX_PARTY_TEXT_LENGTH) {
    findings.push(
      makeFinding(PartyIdentityErrorCode.TextLimitExceeded, PartyFindingSeverity.Error, 'party.displayNameEn', `displayNameEn exceeds max length (${MAX_PARTY_TEXT_LENGTH}).`),
    );
  } else if (!isNonEmptyString(input.displayNameEn, MAX_PARTY_TEXT_LENGTH)) {
    findings.push(
      makeFinding(PartyIdentityErrorCode.MissingRequiredField, PartyFindingSeverity.Error, 'party.displayNameEn', 'displayNameEn is required and bounded.'),
    );
  }
  for (const field of ['displayNameUr', 'tradingNameEn', 'tradingNameUr'] as const) {
    if (input[field] !== null && !isNonEmptyString(input[field], MAX_PARTY_TEXT_LENGTH)) {
      findings.push(
        makeFinding(PartyIdentityErrorCode.TextLimitExceeded, PartyFindingSeverity.Error, `party.${field}`, `${field} must be null or a non-empty bounded string.`),
      );
    }
  }
  if (input.parentPartyId !== null) {
    if (typeof input.parentPartyId !== 'string' || !SAFE_ID_PATTERN.test(input.parentPartyId)) {
      findings.push(
        makeFinding(PartyIdentityErrorCode.InvalidIdentifier, PartyFindingSeverity.Error, 'party.parentPartyId', 'parentPartyId must be null or a valid identifier.'),
      );
    } else if (partyId && input.parentPartyId === partyId) {
      findings.push(
        makeFinding(PartyIdentityErrorCode.SelfParentCycle, PartyFindingSeverity.Error, 'party.parentPartyId', 'Party cannot reference itself as parentPartyId.'),
      );
    }
  }

  // Lifecycle, Version, Completeness
  if (typeof input.lifecycleStatus !== 'string' || !PARTY_LIFECYCLE_STATUSES.has(input.lifecycleStatus)) {
    findings.push(
      makeFinding(PartyIdentityErrorCode.InvalidLifecycleState, PartyFindingSeverity.Error, 'party.lifecycleStatus', 'Invalid Party lifecycleStatus.'),
    );
  }
  if (typeof input.version !== 'number' || !Number.isInteger(input.version) || input.version < 1) {
    findings.push(
      makeFinding(PartyIdentityErrorCode.InvalidVersion, PartyFindingSeverity.Error, 'party.version', 'version must be a positive integer >= 1.'),
    );
  }
  if (typeof input.completeness !== 'string' || !COMPLETENESS_STATE_SET.has(input.completeness)) {
    findings.push(
      makeFinding(
        PartyIdentityErrorCode.InvalidCompletenessState,
        PartyFindingSeverity.Error,
        'party.completeness',
        'completeness must be one of COMPLETE | PARTIAL | MISSING | UNAVAILABLE.',
      ),
    );
  }
  if (
    input.completenessReasonCode !== null &&
    (typeof input.completenessReasonCode !== 'string' || !COMPLETENESS_REASON_CODES.has(input.completenessReasonCode))
  ) {
    findings.push(
      makeFinding(
        PartyIdentityErrorCode.InvalidCompletenessState,
        PartyFindingSeverity.Error,
        'party.completenessReasonCode',
        'Invalid completenessReasonCode.',
      ),
    );
  }
  if (input.legalName === null && input.completeness === 'COMPLETE') {
    findings.push(
      makeFinding(
        PartyIdentityErrorCode.InvalidCompletenessState,
        PartyFindingSeverity.Error,
        'party.completeness',
        'Party with missing legalName cannot claim completeness COMPLETE.',
      ),
    );
  }

  // Non-Claims & Provenance
  validateNonClaims(input.nonClaims, 'party.nonClaims', findings);

  if (!isPlainObject(input.provenance)) {
    findings.push(
      makeFinding(PartyIdentityErrorCode.InvalidProvenance, PartyFindingSeverity.Error, 'party.provenance', 'provenance must be a plain object.'),
    );
  } else {
    checkAllowedKeys(input.provenance, PROVENANCE_ALLOWED_KEYS, 'party.provenance', findings);
    if (!isNonEmptyString(input.provenance.sourceSystem, MAX_PARTY_TEXT_LENGTH)) {
      findings.push(makeFinding(PartyIdentityErrorCode.InvalidProvenance, PartyFindingSeverity.Error, 'party.provenance.sourceSystem', 'sourceSystem is required.'));
    }
    if (!isNonEmptyString(input.provenance.sourceRefId, MAX_PARTY_IDENTIFIER_LENGTH)) {
      findings.push(makeFinding(PartyIdentityErrorCode.InvalidProvenance, PartyFindingSeverity.Error, 'party.provenance.sourceRefId', 'sourceRefId is required.'));
    }
    if (typeof input.provenance.createdBy !== 'string' || !SAFE_ID_PATTERN.test(input.provenance.createdBy)) {
      findings.push(makeFinding(PartyIdentityErrorCode.InvalidProvenance, PartyFindingSeverity.Error, 'party.provenance.createdBy', 'Invalid createdBy actor.'));
    }
    if (typeof input.provenance.updatedBy !== 'string' || !SAFE_ID_PATTERN.test(input.provenance.updatedBy)) {
      findings.push(makeFinding(PartyIdentityErrorCode.InvalidProvenance, PartyFindingSeverity.Error, 'party.provenance.updatedBy', 'Invalid updatedBy actor.'));
    }
    if (!isIsoDateTime(input.provenance.createdAtIso)) {
      findings.push(makeFinding(PartyIdentityErrorCode.InvalidProvenance, PartyFindingSeverity.Error, 'party.provenance.createdAtIso', 'createdAtIso must be an ISO-8601 datetime.'));
    }
    if (!isIsoDateTime(input.provenance.updatedAtIso)) {
      findings.push(makeFinding(PartyIdentityErrorCode.InvalidProvenance, PartyFindingSeverity.Error, 'party.provenance.updatedAtIso', 'updatedAtIso must be an ISO-8601 datetime.'));
    } else if (
      isIsoDateTime(input.provenance.createdAtIso) &&
      compareAscii(input.provenance.updatedAtIso, input.provenance.createdAtIso) < 0
    ) {
      findings.push(makeFinding(PartyIdentityErrorCode.TimestampRegression, PartyFindingSeverity.Error, 'party.provenance.updatedAtIso', 'updatedAtIso cannot precede createdAtIso.'));
    }
    if (typeof input.provenance.isCallerSuppliedUntrusted !== 'boolean') {
      findings.push(makeFinding(PartyIdentityErrorCode.InvalidProvenance, PartyFindingSeverity.Error, 'party.provenance.isCallerSuppliedUntrusted', 'Must be boolean.'));
    }
    if (input.provenance.isPersistedAuditRecord !== false) {
      findings.push(makeFinding(PartyIdentityErrorCode.InvalidProvenance, PartyFindingSeverity.Error, 'party.provenance.isPersistedAuditRecord', 'Pure contract cannot claim persisted audit storage.'));
    }
  }

  // Aliases
  if (!Array.isArray(input.aliases)) {
    findings.push(makeFinding(PartyIdentityErrorCode.MalformedInput, PartyFindingSeverity.Error, 'party.aliases', 'aliases must be an array.'));
  } else if (input.aliases.length > MAX_PARTY_ALIASES) {
    findings.push(makeFinding(PartyIdentityErrorCode.CollectionLimitExceeded, PartyFindingSeverity.Error, 'party.aliases', `aliases exceeds max (${MAX_PARTY_ALIASES}).`));
  } else {
    input.aliases.forEach((alias, idx) => {
      const p = `party.aliases[${idx}]`;
      if (!isPlainObject(alias)) {
        findings.push(makeFinding(PartyIdentityErrorCode.MalformedInput, PartyFindingSeverity.Error, p, 'Alias must be a plain object.'));
        return;
      }
      checkAllowedKeys(alias, ALIAS_ALLOWED_KEYS, p, findings);
      if (typeof alias.partyAliasId !== 'string' || !SAFE_ID_PATTERN.test(alias.partyAliasId)) {
        findings.push(makeFinding(PartyIdentityErrorCode.InvalidIdentifier, PartyFindingSeverity.Error, `${p}.partyAliasId`, 'Invalid partyAliasId.'));
      }
      if (alias.tenantId !== tenantId) {
        findings.push(makeFinding(PartyIdentityErrorCode.TenantMismatch, PartyFindingSeverity.Critical, `${p}.tenantId`, 'Alias tenantId mismatch.'));
      }
      if (alias.partyId !== partyId) {
        findings.push(makeFinding(PartyIdentityErrorCode.InvalidIdentifier, PartyFindingSeverity.Error, `${p}.partyId`, 'Alias partyId mismatch.'));
      }
      if (typeof alias.aliasType !== 'string' || !PARTY_ALIAS_TYPES.has(alias.aliasType)) {
        findings.push(makeFinding(PartyIdentityErrorCode.InvalidClassification, PartyFindingSeverity.Error, `${p}.aliasType`, 'Invalid aliasType.'));
      }
      if (!isNonEmptyString(alias.rawValue, MAX_PARTY_TEXT_LENGTH)) {
        findings.push(makeFinding(PartyIdentityErrorCode.MissingRequiredField, PartyFindingSeverity.Error, `${p}.rawValue`, 'Alias rawValue is required.'));
      }
      if (alias.normalizedKey !== null && !isNonEmptyString(alias.normalizedKey, MAX_PARTY_TEXT_LENGTH)) {
        findings.push(makeFinding(PartyIdentityErrorCode.UnsafeNormalization, PartyFindingSeverity.Error, `${p}.normalizedKey`, 'Invalid alias normalizedKey.'));
      }
      if (alias.locale !== null && alias.locale !== 'en' && alias.locale !== 'ur') {
        findings.push(makeFinding(PartyIdentityErrorCode.MalformedInput, PartyFindingSeverity.Error, `${p}.locale`, 'Alias locale must be en, ur, or null.'));
      }
      if (alias.isCanonicalIdentity !== false) {
        findings.push(makeFinding(PartyIdentityErrorCode.InvalidNonClaims, PartyFindingSeverity.Error, `${p}.isCanonicalIdentity`, 'Aliases can never claim canonical identity.'));
      }
      validateEffectiveWindow(alias.effectiveWindow, `${p}.effectiveWindow`, findings);
    });
  }

  // External Identifiers & Conflict Detection
  if (!Array.isArray(input.externalIdentifiers)) {
    findings.push(makeFinding(PartyIdentityErrorCode.MalformedInput, PartyFindingSeverity.Error, 'party.externalIdentifiers', 'externalIdentifiers must be an array.'));
  } else if (input.externalIdentifiers.length > MAX_PARTY_EXTERNAL_IDS) {
    findings.push(makeFinding(PartyIdentityErrorCode.CollectionLimitExceeded, PartyFindingSeverity.Error, 'party.externalIdentifiers', `externalIdentifiers exceeds max (${MAX_PARTY_EXTERNAL_IDS}).`));
  } else {
    const seenExternal = new Map<string, string>();
    input.externalIdentifiers.forEach((ext, idx) => {
      const p = `party.externalIdentifiers[${idx}]`;
      if (!isPlainObject(ext)) {
        findings.push(makeFinding(PartyIdentityErrorCode.MalformedInput, PartyFindingSeverity.Error, p, 'External identifier must be a plain object.'));
        return;
      }
      checkAllowedKeys(ext, EXTERNAL_ID_ALLOWED_KEYS, p, findings);
      if (typeof ext.recordId !== 'string' || !SAFE_ID_PATTERN.test(ext.recordId)) {
        findings.push(makeFinding(PartyIdentityErrorCode.InvalidExternalIdentifier, PartyFindingSeverity.Error, `${p}.recordId`, 'Invalid recordId.'));
      }
      if (ext.tenantId !== tenantId) {
        findings.push(makeFinding(PartyIdentityErrorCode.TenantMismatch, PartyFindingSeverity.Critical, `${p}.tenantId`, 'External identifier tenantId mismatch.'));
      }
      if (ext.partyId !== partyId) {
        findings.push(makeFinding(PartyIdentityErrorCode.InvalidIdentifier, PartyFindingSeverity.Error, `${p}.partyId`, 'External identifier partyId mismatch.'));
      }
      if (typeof ext.identifierType !== 'string' || !PARTY_EXTERNAL_ID_TYPES.has(ext.identifierType)) {
        findings.push(makeFinding(PartyIdentityErrorCode.InvalidExternalIdentifier, PartyFindingSeverity.Error, `${p}.identifierType`, 'Invalid identifierType.'));
      }
      if (!isNonEmptyString(ext.issuer, MAX_PARTY_IDENTIFIER_LENGTH)) {
        findings.push(makeFinding(PartyIdentityErrorCode.InvalidExternalIdentifier, PartyFindingSeverity.Error, `${p}.issuer`, 'issuer is required.'));
      }
      if (!isNonEmptyString(ext.rawValue, MAX_PARTY_IDENTIFIER_LENGTH)) {
        findings.push(makeFinding(PartyIdentityErrorCode.InvalidExternalIdentifier, PartyFindingSeverity.Error, `${p}.rawValue`, 'rawValue is required.'));
      } else {
        const normCheck = normalizePartyIdentifierSafe(ext.rawValue);
        if (!normCheck.ok) {
          findings.push(makeFinding(PartyIdentityErrorCode.UnsafeNormalization, PartyFindingSeverity.Error, `${p}.rawValue`, normCheck.reason));
        } else if (ext.normalizedValue !== null && ext.normalizedValue !== normCheck.normalized) {
          findings.push(
            makeFinding(
              PartyIdentityErrorCode.UnsafeNormalization,
              PartyFindingSeverity.Error,
              `${p}.normalizedValue`,
              'normalizedValue does not match deterministic safe normalization of rawValue.',
            ),
          );
        }
        if (normCheck.ok && typeof ext.issuer === 'string' && typeof ext.identifierType === 'string') {
          const key = `${tenantId}|${ext.issuer.toUpperCase()}|${ext.identifierType}|${normCheck.normalized}`;
          const prev = seenExternal.get(key);
          if (prev !== undefined) {
            findings.push(
              makeFinding(
                PartyIdentityErrorCode.ConflictingExternalIdentifier,
                PartyFindingSeverity.Error,
                `${p}.normalizedValue`,
                'Duplicate or conflicting external identifier within same tenant/issuer/type.',
              ),
            );
          } else {
            seenExternal.set(key, ext.rawValue);
          }
        }
      }
      if (typeof ext.verificationState !== 'string' || !PARTY_VERIFICATION_STATES.has(ext.verificationState)) {
        findings.push(makeFinding(PartyIdentityErrorCode.InvalidVerificationEvidence, PartyFindingSeverity.Error, `${p}.verificationState`, 'Invalid verificationState.'));
      }
      if (ext.conflictState !== 'none' && ext.conflictState !== 'conflict_detected') {
        findings.push(makeFinding(PartyIdentityErrorCode.InvalidExternalIdentifier, PartyFindingSeverity.Error, `${p}.conflictState`, 'Invalid conflictState.'));
      }
      if (ext.conflictState === 'conflict_detected') {
        findings.push(
          makeFinding(
            PartyIdentityErrorCode.ConflictingExternalIdentifier,
            PartyFindingSeverity.Error,
            `${p}.conflictState`,
            'External identifier carries unresolved conflict_detected state.',
          ),
        );
      }
      if (ext.isCanonicalIdentity !== false) {
        findings.push(makeFinding(PartyIdentityErrorCode.InvalidNonClaims, PartyFindingSeverity.Critical, `${p}.isCanonicalIdentity`, 'External identifier cannot claim canonical identity.'));
      }
      if (ext.isGloballyUnique !== false) {
        findings.push(makeFinding(PartyIdentityErrorCode.InvalidNonClaims, PartyFindingSeverity.Critical, `${p}.isGloballyUnique`, 'Pure contract cannot claim global DB uniqueness.'));
      }
      if (ext.isExternalAuthorityVerified !== false) {
        findings.push(makeFinding(PartyIdentityErrorCode.ClaimedExternalVerificationForbidden, PartyFindingSeverity.Critical, `${p}.isExternalAuthorityVerified`, 'Claiming external authority verification is forbidden.'));
      }
      validateEffectiveWindow(ext.effectiveWindow, `${p}.effectiveWindow`, findings);
      validateSuppliedProvenance(ext.provenance, `${p}.provenance`, findings);
    });
  }

  // Identity Evidence
  if (!Array.isArray(input.identityEvidence)) {
    findings.push(makeFinding(PartyIdentityErrorCode.MalformedInput, PartyFindingSeverity.Error, 'party.identityEvidence', 'identityEvidence must be an array.'));
  } else if (input.identityEvidence.length > MAX_PARTY_EVIDENCE_ITEMS) {
    findings.push(makeFinding(PartyIdentityErrorCode.CollectionLimitExceeded, PartyFindingSeverity.Error, 'party.identityEvidence', `identityEvidence exceeds max (${MAX_PARTY_EVIDENCE_ITEMS}).`));
  } else {
    input.identityEvidence.forEach((ev, idx) => {
      const p = `party.identityEvidence[${idx}]`;
      if (!isPlainObject(ev)) {
        findings.push(makeFinding(PartyIdentityErrorCode.MalformedInput, PartyFindingSeverity.Error, p, 'Evidence must be a plain object.'));
        return;
      }
      checkAllowedKeys(ev, EVIDENCE_ALLOWED_KEYS, p, findings);
      if (typeof ev.evidenceId !== 'string' || !SAFE_ID_PATTERN.test(ev.evidenceId)) {
        findings.push(makeFinding(PartyIdentityErrorCode.InvalidVerificationEvidence, PartyFindingSeverity.Error, `${p}.evidenceId`, 'Invalid evidenceId.'));
      }
      if (ev.tenantId !== tenantId) {
        findings.push(makeFinding(PartyIdentityErrorCode.TenantMismatch, PartyFindingSeverity.Critical, `${p}.tenantId`, 'Evidence tenantId mismatch.'));
      }
      if (ev.partyId !== partyId) {
        findings.push(makeFinding(PartyIdentityErrorCode.InvalidIdentifier, PartyFindingSeverity.Error, `${p}.partyId`, 'Evidence partyId mismatch.'));
      }
      if (typeof ev.evidenceKind !== 'string' || !PARTY_EVIDENCE_KINDS.has(ev.evidenceKind)) {
        findings.push(makeFinding(PartyIdentityErrorCode.InvalidVerificationEvidence, PartyFindingSeverity.Error, `${p}.evidenceKind`, 'Invalid evidenceKind.'));
      }
      if (!isNonEmptyString(ev.issuer, MAX_PARTY_IDENTIFIER_LENGTH)) {
        findings.push(makeFinding(PartyIdentityErrorCode.InvalidVerificationEvidence, PartyFindingSeverity.Error, `${p}.issuer`, 'issuer is required.'));
      }
      if (typeof ev.verificationState !== 'string' || !PARTY_VERIFICATION_STATES.has(ev.verificationState)) {
        findings.push(makeFinding(PartyIdentityErrorCode.InvalidVerificationEvidence, PartyFindingSeverity.Error, `${p}.verificationState`, 'Invalid verificationState.'));
      }
      if (ev.taxVerificationState !== null && (typeof ev.taxVerificationState !== 'string' || !TAX_VERIFICATION_STATES.has(ev.taxVerificationState))) {
        findings.push(makeFinding(PartyIdentityErrorCode.ClaimedExternalVerificationForbidden, PartyFindingSeverity.Critical, `${p}.taxVerificationState`, 'Invalid or forbidden taxVerificationState.'));
      }
      if (ev.isExternalAuthorityVerified !== false) {
        findings.push(makeFinding(PartyIdentityErrorCode.ClaimedExternalVerificationForbidden, PartyFindingSeverity.Critical, `${p}.isExternalAuthorityVerified`, 'External authority verification is forbidden in P5.2.'));
      }
      if (ev.isTaxOrLegalVerificationPerformed !== false) {
        findings.push(makeFinding(PartyIdentityErrorCode.ClaimedExternalVerificationForbidden, PartyFindingSeverity.Critical, `${p}.isTaxOrLegalVerificationPerformed`, 'Tax/legal verification is forbidden in P5.2.'));
      }
      if (typeof ev.isConflicted !== 'boolean') {
        findings.push(makeFinding(PartyIdentityErrorCode.InvalidVerificationEvidence, PartyFindingSeverity.Error, `${p}.isConflicted`, 'isConflicted must be boolean.'));
      }
      if (ev.isConflicted === true && ev.verificationState === 'MANUALLY_REVIEWED_INTERNAL') {
        findings.push(makeFinding(PartyIdentityErrorCode.InvalidVerificationEvidence, PartyFindingSeverity.Error, `${p}.verificationState`, 'Conflicted evidence cannot be marked MANUALLY_REVIEWED_INTERNAL.'));
      }
      const suppliedBy = validateSuppliedProvenance(ev.provenance, `${p}.provenance`, findings);
      if (ev.verificationState === 'MISSING' || ev.verificationState === 'NOT_APPLICABLE') {
        if (ev.submittedValue !== null) {
          findings.push(makeFinding(PartyIdentityErrorCode.InvalidVerificationEvidence, PartyFindingSeverity.Error, `${p}.submittedValue`, 'MISSING/NOT_APPLICABLE evidence must have null submittedValue.'));
        }
      } else if (!isNonEmptyString(ev.submittedValue, MAX_PARTY_TEXT_LENGTH)) {
        findings.push(makeFinding(PartyIdentityErrorCode.InvalidVerificationEvidence, PartyFindingSeverity.Error, `${p}.submittedValue`, 'Non-missing evidence requires non-empty submittedValue.'));
      } else {
        const normCheck = normalizePartyIdentifierSafe(ev.submittedValue);
        if (ev.normalizedValue !== null && (!normCheck.ok || ev.normalizedValue !== normCheck.normalized)) {
          findings.push(makeFinding(PartyIdentityErrorCode.UnsafeNormalization, PartyFindingSeverity.Error, `${p}.normalizedValue`, 'normalizedValue does not match deterministic safe normalization.'));
        }
      }
      if (ev.verificationState === 'MANUALLY_REVIEWED_INTERNAL') {
        if (typeof ev.reviewedByActorId !== 'string' || !SAFE_ID_PATTERN.test(ev.reviewedByActorId)) {
          findings.push(makeFinding(PartyIdentityErrorCode.InvalidVerificationEvidence, PartyFindingSeverity.Error, `${p}.reviewedByActorId`, 'Manual internal review requires reviewedByActorId.'));
        } else if (suppliedBy && ev.reviewedByActorId === suppliedBy) {
          findings.push(makeFinding(PartyIdentityErrorCode.SegregationOfDutiesViolation, PartyFindingSeverity.Error, `${p}.reviewedByActorId`, 'Reviewer must differ from submitter (SoD).'));
        }
        if (!isIsoDateTime(ev.reviewedAtIso)) {
          findings.push(makeFinding(PartyIdentityErrorCode.InvalidVerificationEvidence, PartyFindingSeverity.Error, `${p}.reviewedAtIso`, 'Manual internal review requires reviewedAtIso.'));
        }
        if (!isNonEmptyString(ev.evidenceRef, MAX_PARTY_IDENTIFIER_LENGTH)) {
          findings.push(makeFinding(PartyIdentityErrorCode.InvalidVerificationEvidence, PartyFindingSeverity.Error, `${p}.evidenceRef`, 'Manual internal review requires evidenceRef.'));
        }
      }
      if (ev.expiresAtIso !== null) {
        if (!isIsoDateTime(ev.expiresAtIso)) {
          findings.push(makeFinding(PartyIdentityErrorCode.InvalidVerificationEvidence, PartyFindingSeverity.Error, `${p}.expiresAtIso`, 'Invalid expiresAtIso.'));
        } else if (
          options?.referenceTimeIso &&
          isIsoDateTime(options.referenceTimeIso) &&
          compareAscii(ev.expiresAtIso, options.referenceTimeIso) < 0 &&
          ev.verificationState !== 'EXPIRED'
        ) {
          findings.push(makeFinding(PartyIdentityErrorCode.EvidenceExpired, PartyFindingSeverity.Warning, `${p}.expiresAtIso`, 'Identity evidence is past expiresAtIso.'));
        }
      }
    });
  }

  // Linked Role References (compatibility pointers for future independent roles)
  if (!Array.isArray(input.linkedRoleRefs)) {
    findings.push(makeFinding(PartyIdentityErrorCode.MalformedInput, PartyFindingSeverity.Error, 'party.linkedRoleRefs', 'linkedRoleRefs must be an array.'));
  } else if (input.linkedRoleRefs.length > MAX_PARTY_ROLE_REFS) {
    findings.push(makeFinding(PartyIdentityErrorCode.CollectionLimitExceeded, PartyFindingSeverity.Error, 'party.linkedRoleRefs', `linkedRoleRefs exceeds max (${MAX_PARTY_ROLE_REFS}).`));
  } else {
    const seenRoles = new Set<string>();
    input.linkedRoleRefs.forEach((ref, idx) => {
      const p = `party.linkedRoleRefs[${idx}]`;
      if (!isPlainObject(ref)) {
        findings.push(makeFinding(PartyIdentityErrorCode.MalformedInput, PartyFindingSeverity.Error, p, 'Role reference must be a plain object.'));
        return;
      }
      if (ref.tenantId !== tenantId) {
        findings.push(makeFinding(PartyIdentityErrorCode.TenantMismatch, PartyFindingSeverity.Critical, `${p}.tenantId`, 'Role reference tenantId mismatch.'));
      }
      if (ref.partyId !== partyId) {
        findings.push(makeFinding(PartyIdentityErrorCode.InvalidIdentifier, PartyFindingSeverity.Error, `${p}.partyId`, 'Role reference partyId mismatch.'));
      }
      if (ref.isRelationshipLifecycleAuthority !== false) {
        findings.push(makeFinding(PartyIdentityErrorCode.InvalidNonClaims, PartyFindingSeverity.Critical, `${p}.isRelationshipLifecycleAuthority`, 'Role reference pointer cannot claim relationship lifecycle authority.'));
      }
      if (ref.roleKind === 'supplier') {
        checkAllowedKeys(ref, ROLE_REF_SUPPLIER_KEYS, p, findings);
        if (typeof ref.supplierId !== 'string' || !SAFE_ID_PATTERN.test(ref.supplierId)) {
          findings.push(makeFinding(PartyIdentityErrorCode.InvalidIdentifier, PartyFindingSeverity.Error, `${p}.supplierId`, 'Invalid supplierId.'));
        } else {
          const roleKey = `supplier:${ref.supplierId}`;
          if (seenRoles.has(roleKey)) {
            findings.push(makeFinding(PartyIdentityErrorCode.DuplicateRoleReference, PartyFindingSeverity.Error, `${p}.supplierId`, 'Duplicate supplier role reference on same Party.'));
          }
          seenRoles.add(roleKey);
        }
      } else if (ref.roleKind === 'customer') {
        checkAllowedKeys(ref, ROLE_REF_CUSTOMER_KEYS, p, findings);
        if (typeof ref.customerId !== 'string' || !SAFE_ID_PATTERN.test(ref.customerId)) {
          findings.push(makeFinding(PartyIdentityErrorCode.InvalidIdentifier, PartyFindingSeverity.Error, `${p}.customerId`, 'Invalid customerId.'));
        } else {
          const roleKey = `customer:${ref.customerId}`;
          if (seenRoles.has(roleKey)) {
            findings.push(makeFinding(PartyIdentityErrorCode.DuplicateRoleReference, PartyFindingSeverity.Error, `${p}.customerId`, 'Duplicate customer role reference on same Party.'));
          }
          seenRoles.add(roleKey);
        }
      } else {
        findings.push(makeFinding(PartyIdentityErrorCode.InvalidClassification, PartyFindingSeverity.Error, `${p}.roleKind`, 'roleKind must be supplier or customer.'));
      }
    });
  }

  // Unresolved Policy Inputs
  if (!Array.isArray(input.unresolvedPolicyInputs)) {
    findings.push(makeFinding(PartyIdentityErrorCode.MalformedInput, PartyFindingSeverity.Error, 'party.unresolvedPolicyInputs', 'unresolvedPolicyInputs must be an array.'));
  } else if (input.unresolvedPolicyInputs.length > MAX_PARTY_COLLECTION_SIZE) {
    findings.push(makeFinding(PartyIdentityErrorCode.CollectionLimitExceeded, PartyFindingSeverity.Error, 'party.unresolvedPolicyInputs', 'unresolvedPolicyInputs exceeds max size.'));
  } else {
    input.unresolvedPolicyInputs.forEach((pol, idx) => {
      const res = validatePartyOwnerDecisionInput(pol, `party.unresolvedPolicyInputs[${idx}]`);
      findings.push(...res.findings);
    });
  }

  return buildResult(findings, input as unknown as PartyIdentityRecord);
}

/**
 * Validates optimistic version and provenance transition rules (`S02-REQ-07`).
 * Does NOT claim concurrent persistence locking or durable audit storage.
 */
export function validatePartyIdentityVersionTransition(
  input: PartyVersionTransitionCheckInput,
): PartyValidationResult<true> {
  const findings: PartyIdentityFinding[] = [];
  const gov = validatePartyGovernanceRequest({
    principal: input.actor,
    tenantContext: input.tenantContext,
    targetTenantId: input.tenantId,
    requiredPermission: input.requiredPermission,
    actionKind: 'write',
    isStateMutating: true,
  });
  findings.push(...gov.findings);

  if (input.currentRecord.tenantId !== input.tenantId) {
    findings.push(makeFinding(PartyIdentityErrorCode.TenantMismatch, PartyFindingSeverity.Critical, 'currentRecord.tenantId', 'Current Party record tenant mismatch.'));
  }
  if (input.currentRecord.partyId !== input.partyId) {
    findings.push(makeFinding(PartyIdentityErrorCode.InvalidIdentifier, PartyFindingSeverity.Error, 'currentRecord.partyId', 'Current Party record partyId mismatch.'));
  }
  if (!Number.isInteger(input.expectedVersion) || input.expectedVersion < 1) {
    findings.push(makeFinding(PartyIdentityErrorCode.InvalidVersion, PartyFindingSeverity.Error, 'expectedVersion', 'expectedVersion must be a positive integer.'));
  } else if (input.expectedVersion !== input.currentRecord.version) {
    findings.push(
      makeFinding(
        PartyIdentityErrorCode.StaleVersion,
        PartyFindingSeverity.Error,
        'expectedVersion',
        `Stale version: expected ${input.expectedVersion}, current is ${input.currentRecord.version}.`,
      ),
    );
  }
  if (!Number.isInteger(input.nextVersion) || input.nextVersion !== input.currentRecord.version + 1) {
    findings.push(
      makeFinding(
        PartyIdentityErrorCode.InvalidVersion,
        PartyFindingSeverity.Error,
        'nextVersion',
        `nextVersion must equal currentVersion + 1 (${input.currentRecord.version + 1}).`,
      ),
    );
  }
  if (!isIsoDateTime(input.updatedAtIso)) {
    findings.push(makeFinding(PartyIdentityErrorCode.InvalidProvenance, PartyFindingSeverity.Error, 'updatedAtIso', 'updatedAtIso must be an ISO-8601 datetime.'));
  } else if (compareAscii(input.updatedAtIso, input.currentRecord.provenance.updatedAtIso) < 0) {
    findings.push(
      makeFinding(
        PartyIdentityErrorCode.TimestampRegression,
        PartyFindingSeverity.Error,
        'updatedAtIso',
        'updatedAtIso cannot regress earlier than current provenance.updatedAtIso.',
      ),
    );
  }

  return buildResult(findings, true);
}

/**
 * Validates the reused `src/shared/events.ts:39` `SyncEnvelope<PartyIdentityRecord>`
 * contract (`S01-F01` — zero competing `SyncEnvelope` definition).
 */
export function validatePartyIdentitySyncEnvelope(
  input: unknown,
  expectedTenantId?: TenantId,
): PartyValidationResult<PartyIdentitySyncEnvelope> {
  const findings: PartyIdentityFinding[] = [];
  scanHostileInput(input, 'syncEnvelope', findings);
  if (findings.some((f) => f.severity === PartyFindingSeverity.Critical)) {
    return buildResult<PartyIdentitySyncEnvelope>(findings, null);
  }
  if (!isPlainObject(input)) {
    findings.push(makeFinding(PartyIdentityErrorCode.InvalidSyncEnvelope, PartyFindingSeverity.Error, 'syncEnvelope', 'SyncEnvelope must be a plain object.'));
    return buildResult<PartyIdentitySyncEnvelope>(findings, null);
  }
  checkAllowedKeys(input, SYNC_ENVELOPE_ALLOWED_KEYS, 'syncEnvelope', findings);

  if (typeof input.operationId !== 'string' || !SAFE_ID_PATTERN.test(input.operationId)) {
    findings.push(makeFinding(PartyIdentityErrorCode.InvalidSyncEnvelope, PartyFindingSeverity.Error, 'syncEnvelope.operationId', 'Invalid operationId.'));
  }
  if (typeof input.idempotencyKey !== 'string' || !SAFE_ID_PATTERN.test(input.idempotencyKey)) {
    findings.push(makeFinding(PartyIdentityErrorCode.InvalidSyncEnvelope, PartyFindingSeverity.Error, 'syncEnvelope.idempotencyKey', 'Invalid idempotencyKey.'));
  }
  if (typeof input.tenantId !== 'string' || !SAFE_ID_PATTERN.test(input.tenantId)) {
    findings.push(makeFinding(PartyIdentityErrorCode.InvalidSyncEnvelope, PartyFindingSeverity.Error, 'syncEnvelope.tenantId', 'Invalid tenantId.'));
  } else if (expectedTenantId && input.tenantId !== expectedTenantId) {
    findings.push(makeFinding(PartyIdentityErrorCode.TenantMismatch, PartyFindingSeverity.Critical, 'syncEnvelope.tenantId', 'SyncEnvelope tenant mismatch.'));
  }
  if (input.originDatabase !== DatabaseRole.Offline) {
    findings.push(makeFinding(PartyIdentityErrorCode.InvalidSyncEnvelope, PartyFindingSeverity.Error, 'syncEnvelope.originDatabase', 'originDatabase must be DatabaseRole.Offline.'));
  }
  if (input.targetDatabase !== DatabaseRole.Authoritative) {
    findings.push(makeFinding(PartyIdentityErrorCode.InvalidSyncEnvelope, PartyFindingSeverity.Error, 'syncEnvelope.targetDatabase', 'targetDatabase must be DatabaseRole.Authoritative.'));
  }
  if (input.domain !== DomainId.CoreDistribution) {
    findings.push(makeFinding(PartyIdentityErrorCode.InvalidSyncEnvelope, PartyFindingSeverity.Error, 'syncEnvelope.domain', 'domain must be DomainId.CoreDistribution.'));
  }
  if (!isNonEmptyString(input.actionType, MAX_PARTY_IDENTIFIER_LENGTH)) {
    findings.push(makeFinding(PartyIdentityErrorCode.InvalidSyncEnvelope, PartyFindingSeverity.Error, 'syncEnvelope.actionType', 'actionType is required.'));
  }
  if (typeof input.baseVersion !== 'number' || !Number.isInteger(input.baseVersion) || input.baseVersion < 0) {
    findings.push(makeFinding(PartyIdentityErrorCode.InvalidVersion, PartyFindingSeverity.Error, 'syncEnvelope.baseVersion', 'baseVersion must be a non-negative integer.'));
  }
  if (!isIsoDateTime(input.clientOccurredAt)) {
    findings.push(makeFinding(PartyIdentityErrorCode.InvalidSyncEnvelope, PartyFindingSeverity.Error, 'syncEnvelope.clientOccurredAt', 'clientOccurredAt must be an ISO-8601 datetime.'));
  }
  if (typeof input.payloadChecksum !== 'string' || !HASH_TOKEN_PATTERN.test(input.payloadChecksum)) {
    findings.push(makeFinding(PartyIdentityErrorCode.InvalidSyncEnvelope, PartyFindingSeverity.Error, 'syncEnvelope.payloadChecksum', 'Invalid payloadChecksum.'));
  }
  if (typeof input.conflictPolicy !== 'string' || !VALID_SYNC_CONFLICT_POLICIES.has(input.conflictPolicy)) {
    findings.push(makeFinding(PartyIdentityErrorCode.InvalidSyncEnvelope, PartyFindingSeverity.Error, 'syncEnvelope.conflictPolicy', 'Invalid conflictPolicy.'));
  }
  if (typeof input.state !== 'string' || !VALID_SYNC_STATES.has(input.state)) {
    findings.push(makeFinding(PartyIdentityErrorCode.InvalidSyncEnvelope, PartyFindingSeverity.Error, 'syncEnvelope.state', 'Invalid sync state.'));
  }

  const payloadTenant = typeof input.tenantId === 'string' ? (input.tenantId as TenantId) : expectedTenantId;
  const payloadRes = validatePartyIdentityRecord(input.payload, payloadTenant ? { expectedTenantId: payloadTenant } : undefined);
  findings.push(...payloadRes.findings);

  return buildResult(findings, input as unknown as PartyIdentitySyncEnvelope);
}
