/**
 * DISTROVA — P5.9: Pure Deterministic Validators for Scoped Contacts &
 * Representatives Contracts.
 *
 * Schema Version: `p5.9.v1`
 *
 * STRICT PURITY & SECURITY GUARANTEES:
 * - Zero `Date.now`, `new Date`, `Math.random`, `.localeCompare`, `node:crypto`,
 *   `fetch`, DB, ORM, locks, messaging, or filesystem calls. Browser-safe isomorphic TS.
 * - Reuses P5.2 `validatePartyIdentityRecord`, `validatePartyApprovalEvidence`,
 *   `validatePartyGovernanceRequest`, `validatePartyOwnerDecisionInput`,
 *   `DISALLOWED_PARTY_PII_FIELDS`, `PARTY_EVIDENCE_COMPLETENESS_STATES` verbatim.
 * - Enforces `NO_AI` parity (`ActorKind.AiAgent` denied unconditionally),
 *   strict key allowlists, active-ancestor cycle detection, prototype-pollution &
 *   accessor rejection, PII minimization, and explicit non-claims.
 * - ZERO global phone/email uniqueness, ZERO auto-merging, ZERO legal authority proof.
 */

import {
  DISALLOWED_PARTY_PII_FIELDS,
  PARTY_EVIDENCE_COMPLETENESS_STATES,
  type PartyIdentityRecord,
} from './partyIdentityContracts.ts';
import {
  validatePartyApprovalEvidence,
  validatePartyGovernanceRequest,
  validatePartyIdentityRecord,
  validatePartyOwnerDecisionInput,
} from './partyIdentityValidators.ts';
import { ActorKind, type TenantId } from './security.ts';
import {
  CONTACT_LIFECYCLE_TRANSITIONS,
  CONTACT_TERMINAL_STATES,
  MAX_CONTACT_CHANNEL_VALUE_LENGTH,
  MAX_CONTACT_CHANNELS,
  MAX_CONTACT_COLLECTION_SIZE,
  MAX_CONTACT_ID_LENGTH,
  MAX_CONTACT_NESTING_DEPTH,
  MAX_CONTACT_REASON_LENGTH,
  MAX_CONTACT_SCANNED_NODES,
  MAX_CONTACT_TEXT_LENGTH,
  PARTY_CONTACT_CONTRACT_VERSION,
  PARTY_CONTACT_NON_CLAIMS,
  PartyContactErrorCode,
  PartyContactSeverity,
  type AssociationLifecycleTransitionRequest,
  type AssociationTransitionEvent,
  type ContactChannelRecord,
  type ContactChannelType,
  type ContactExclusivityResult,
  type ContactLifecycleStatus,
  type ContactLifecycleTransitionRequest,
  type ContactTransitionEvent,
  type PartyContactAssociationId,
  type PartyContactAssociationRecord,
  type PartyContactDisplaySummary,
  type PartyContactFinding,
  type PartyContactNonClaims,
  type PartyContactRecord,
  type PartyContactValidationResult,
  type RepresentativeDesignationRecord,
  type SharedChannelDetectionResult,
} from './partyContactContracts.ts';
import type { EffectiveDateWindow } from './supplierIdentityContracts.ts';

// ---------------------------------------------------------------------------
// Strict Allowlists & Enum Sets
// ---------------------------------------------------------------------------

const FORBIDDEN_PROTO_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const NORMALIZED_DISALLOWED_PII_KEYS = new Set(
  Array.from(DISALLOWED_PARTY_PII_FIELDS, (k) => k.toLowerCase()),
);
const LIFECYCLE_STATES = new Set<string>(['active', 'ended', 'archived']);
const TERMINAL_STATES = new Set<string>(CONTACT_TERMINAL_STATES);
const CHANNEL_TYPES = new Set<string>([
  'business_phone',
  'business_email',
  'whatsapp_business',
  'portal_ref',
]);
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
const IDENTITY_CLAIM_STATUSES = new Set<string>([
  'DECLARED_UNVERIFIED',
  'MANUALLY_REVIEWED_INTERNAL',
]);
const ROLE_SCOPES = new Set<string>([
  'general_party',
  'supplier_procurement',
  'customer_sales',
  'finance_billing',
  'dispatch',
  'executive',
]);
const SCOPE_KINDS = new Set<string>(['party', 'supplier', 'customer']);
const DESIGNATION_TYPES = new Set<string>([
  'primary_contact',
  'procurement_representative',
  'sales_representative',
  'accounts_contact',
  'delivery_coordination_contact',
  'authorized_business_representative',
]);
const AUTH_STATUSES = new Set<string>([
  'DECLARED_NOT_AUTHORIZED',
  'EVIDENCE_PENDING_REVIEW',
  'INTERNALLY_DOCUMENTED',
  'REVOKED',
  'EXPIRED',
]);
const COMPLETENESS_STATES = new Set<string>(PARTY_EVIDENCE_COMPLETENESS_STATES);
const TEXT_DIRECTIONS = new Set<string>(['ltr', 'rtl']);

const CONTACT_ALLOWED_KEYS = new Set([
  'contactId',
  'tenantId',
  'partyId',
  'displayNameEn',
  'displayNameUr',
  'textDirection',
  'departmentLabel',
  'roleTitle',
  'identityClaimStatus',
  'isSeparateLegalParty',
  'isPersonalPii',
  'channels',
  'lifecycleStatus',
  'version',
  'completeness',
  'effectiveWindow',
  'provenance',
  'unresolvedPolicyInputs',
  'nonClaims',
]);
const CHANNEL_ALLOWED_KEYS = new Set([
  'channelId',
  'channelType',
  'rawValue',
  'normalizedValue',
  'countryCode',
  'isRecycledOrSharedRisk',
  'verificationState',
  'verificationEvidenceRef',
  'conflictNote',
  'effectiveWindow',
  'provenance',
  'isExternalVerificationPerformed',
  'isCanonicalIdentity',
  'isPersonalPii',
]);
const ASSOCIATION_ALLOWED_KEYS = new Set([
  'associationId',
  'tenantId',
  'contactId',
  'partyId',
  'scope',
  'partyLocationRef',
  'roleScope',
  'isPrimary',
  'lifecycleStatus',
  'version',
  'effectiveWindow',
  'provenance',
  'grantsRelationshipAuthorizationByDefault',
  'nonClaims',
]);
const SCOPE_ALLOWED_KEYS = new Set([
  'scopeKind',
  'supplierRelationshipId',
  'customerRelationshipId',
]);
const DESIGNATION_ALLOWED_KEYS = new Set([
  'designationId',
  'tenantId',
  'contactId',
  'partyId',
  'associationId',
  'scopeKind',
  'designationType',
  'authorizationStatus',
  'authorizationEvidenceRef',
  'approvalEvidence',
  'effectiveWindow',
  'lifecycleStatus',
  'version',
  'grantsLegalSigningAuthority',
  'grantsPurchaseApprovalAuthority',
  'grantsPaymentAuthority',
  'grantsFinancialDataAccess',
  'grantsRecordModificationAuthority',
  'isExternalDelegationVerified',
  'provenance',
  'nonClaims',
]);
const EFFECTIVE_WINDOW_KEYS = new Set(['validFrom', 'validUntil']);
const PROVENANCE_KEYS = new Set([
  'sourceSystem',
  'sourceRefId',
  'createdBy',
  'createdAtIso',
  'updatedBy',
  'updatedAtIso',
  'isCallerSuppliedUntrusted',
  'isPersistedAuditRecord',
]);

const SAFE_ID_PATTERN = /^[a-zA-Z0-9._:/-]{1,128}$/;
const COUNTRY_CODE_PATTERN = /^\+[1-9]\d{0,3}$/;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const ISO_DATETIME_PATTERN =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/;
const ISO_DATE_ONLY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

// ---------------------------------------------------------------------------
// Internal Pure Helpers
// ---------------------------------------------------------------------------

function makeFinding(
  code: PartyContactErrorCode,
  severity: PartyContactSeverity,
  field: string,
  message: string,
): PartyContactFinding {
  return Object.freeze({ code, severity, field, message });
}

function buildResult<TValue>(
  findings: readonly PartyContactFinding[],
  value: TValue | null,
): PartyContactValidationResult<TValue> {
  const hasBlocking = findings.some(
    (f) =>
      f.severity === PartyContactSeverity.Error ||
      f.severity === PartyContactSeverity.Critical,
  );
  return Object.freeze({
    valid: !hasBlocking,
    value: hasBlocking ? null : value,
    findings: Object.freeze([...findings]),
    contractVersion: PARTY_CONTACT_CONTRACT_VERSION,
    nonClaims: PARTY_CONTACT_NON_CLAIMS,
  });
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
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

function windowsOverlap(a: EffectiveDateWindow, b: EffectiveDateWindow): boolean {
  const aEnd = a.validUntil ?? '9999-12-31T23:59:59Z';
  const bEnd = b.validUntil ?? '9999-12-31T23:59:59Z';
  return compareAscii(a.validFrom, bEnd) <= 0 && compareAscii(b.validFrom, aEnd) <= 0;
}

function scanHostileInput(
  value: unknown,
  rootPath: string,
  findings: PartyContactFinding[],
  seen = new WeakSet<object>(),
  depth = 0,
  counter = { nodes: 0 },
): void {
  if (depth > MAX_CONTACT_NESTING_DEPTH) {
    findings.push(makeFinding(PartyContactErrorCode.DepthOrNodeLimitExceeded, PartyContactSeverity.Critical, rootPath, `Depth exceeds max (${MAX_CONTACT_NESTING_DEPTH}).`));
    return;
  }
  counter.nodes += 1;
  if (counter.nodes > MAX_CONTACT_SCANNED_NODES) {
    findings.push(makeFinding(PartyContactErrorCode.DepthOrNodeLimitExceeded, PartyContactSeverity.Critical, rootPath, `Node count exceeds max (${MAX_CONTACT_SCANNED_NODES}).`));
    return;
  }
  if (value === null || typeof value !== 'object') return;
  if (seen.has(value)) {
    findings.push(makeFinding(PartyContactErrorCode.CircularReference, PartyContactSeverity.Critical, rootPath, 'Circular reference detected.'));
    return;
  }
  seen.add(value);
  try {
    if (Array.isArray(value)) {
      if (value.length > MAX_CONTACT_COLLECTION_SIZE) {
        findings.push(makeFinding(PartyContactErrorCode.CollectionLimitExceeded, PartyContactSeverity.Error, rootPath, `Collection exceeds max (${MAX_CONTACT_COLLECTION_SIZE}).`));
        return;
      }
      for (let i = 0; i < value.length; i += 1) {
        scanHostileInput(value[i], `${rootPath}[${i}]`, findings, seen, depth + 1, counter);
      }
      return;
    }
    if (!isPlainObject(value)) {
      findings.push(makeFinding(PartyContactErrorCode.MalformedInput, PartyContactSeverity.Error, rootPath, 'Expected plain object.'));
      return;
    }
    for (const key of Object.getOwnPropertyNames(value)) {
      const p = `${rootPath}.${key}`;
      if (FORBIDDEN_PROTO_KEYS.has(key)) {
        findings.push(makeFinding(PartyContactErrorCode.PrototypePollutionKey, PartyContactSeverity.Critical, p, 'Forbidden prototype-pollution key.'));
        continue;
      }
      if (NORMALIZED_DISALLOWED_PII_KEYS.has(key.toLowerCase())) {
        findings.push(makeFinding(PartyContactErrorCode.DisallowedPiiField, PartyContactSeverity.Error, p, 'Disallowed PII field rejected.'));
        continue;
      }
      const desc = Object.getOwnPropertyDescriptor(value, key);
      if (desc && (desc.get !== undefined || desc.set !== undefined)) {
        findings.push(makeFinding(PartyContactErrorCode.AccessorPropertyForbidden, PartyContactSeverity.Critical, p, 'Getter/setter accessor forbidden.'));
        continue;
      }
      scanHostileInput(value[key], p, findings, seen, depth + 1, counter);
    }
  } finally {
    seen.delete(value);
  }
}

function checkAllowedKeys(
  obj: Record<string, unknown>,
  allowed: ReadonlySet<string>,
  path: string,
  findings: PartyContactFinding[],
): void {
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) {
      findings.push(makeFinding(PartyContactErrorCode.UnknownField, PartyContactSeverity.Error, `${path}.${key}`, `Unknown field "${key}" rejected.`));
    }
  }
}

function validateNonClaims(raw: unknown, path: string, findings: PartyContactFinding[]): void {
  if (!isPlainObject(raw)) {
    findings.push(makeFinding(PartyContactErrorCode.InvalidNonClaims, PartyContactSeverity.Critical, path, 'nonClaims must be a plain object.'));
    return;
  }
  const allowed = new Set<string>(Object.keys(PARTY_CONTACT_NON_CLAIMS));
  checkAllowedKeys(raw, allowed, path, findings);
  for (const [key, expected] of Object.entries(PARTY_CONTACT_NON_CLAIMS) as Array<
    [keyof PartyContactNonClaims, unknown]
  >) {
    if (raw[key] !== expected) {
      findings.push(makeFinding(PartyContactErrorCode.InvalidNonClaims, PartyContactSeverity.Critical, `${path}.${String(key)}`, `nonClaims.${String(key)} must equal ${JSON.stringify(expected)}.`));
    }
  }
}

function validateEffectiveWindow(raw: unknown, path: string, findings: PartyContactFinding[]): void {
  if (!isPlainObject(raw)) {
    findings.push(makeFinding(PartyContactErrorCode.InvalidEffectiveDateRange, PartyContactSeverity.Error, path, 'Invalid effectiveWindow.'));
    return;
  }
  checkAllowedKeys(raw, EFFECTIVE_WINDOW_KEYS, path, findings);
  if (!isIsoDateOrDateTime(raw.validFrom)) {
    findings.push(makeFinding(PartyContactErrorCode.InvalidEffectiveDateRange, PartyContactSeverity.Error, `${path}.validFrom`, 'Invalid validFrom.'));
  }
  if (
    raw.validUntil !== null &&
    (!isIsoDateOrDateTime(raw.validUntil) ||
      (isIsoDateOrDateTime(raw.validFrom) && compareAscii(raw.validUntil, raw.validFrom) < 0))
  ) {
    findings.push(makeFinding(PartyContactErrorCode.InvalidEffectiveDateRange, PartyContactSeverity.Error, `${path}.validUntil`, 'Invalid validUntil.'));
  }
}

function validateProvenance(raw: unknown, path: string, findings: PartyContactFinding[]): void {
  if (!isPlainObject(raw)) {
    findings.push(makeFinding(PartyContactErrorCode.InvalidProvenance, PartyContactSeverity.Error, path, 'Invalid provenance.'));
    return;
  }
  checkAllowedKeys(raw, PROVENANCE_KEYS, path, findings);
  if (
    !isNonEmptyString(raw.sourceSystem, MAX_CONTACT_TEXT_LENGTH) ||
    !isNonEmptyString(raw.sourceRefId, MAX_CONTACT_ID_LENGTH) ||
    !isNonEmptyString(raw.createdBy, MAX_CONTACT_ID_LENGTH) ||
    !isNonEmptyString(raw.updatedBy, MAX_CONTACT_ID_LENGTH)
  ) {
    findings.push(makeFinding(PartyContactErrorCode.InvalidProvenance, PartyContactSeverity.Error, path, 'Required provenance fields missing.'));
  }
  if (!isIsoDateTime(raw.createdAtIso) || !isIsoDateTime(raw.updatedAtIso)) {
    findings.push(makeFinding(PartyContactErrorCode.InvalidProvenance, PartyContactSeverity.Error, path, 'Invalid ISO timestamps in provenance.'));
  } else if (compareAscii(raw.updatedAtIso, raw.createdAtIso) < 0) {
    findings.push(makeFinding(PartyContactErrorCode.TimestampRegression, PartyContactSeverity.Error, `${path}.updatedAtIso`, 'Timestamp regression detected.'));
  }
  if (raw.isPersistedAuditRecord !== false) {
    findings.push(makeFinding(PartyContactErrorCode.InvalidProvenance, PartyContactSeverity.Critical, `${path}.isPersistedAuditRecord`, 'Cannot claim persisted audit record.'));
  }
  if (typeof raw.isCallerSuppliedUntrusted !== 'boolean') {
    findings.push(makeFinding(PartyContactErrorCode.InvalidProvenance, PartyContactSeverity.Error, `${path}.isCallerSuppliedUntrusted`, 'Must be boolean.'));
  }
}

function mapGovError(code: string): PartyContactErrorCode {
  if (code === 'PARTY_AI_AUTHORITY_FORBIDDEN') return PartyContactErrorCode.AiAuthorityForbidden;
  if (code === 'PARTY_TENANT_MISMATCH') return PartyContactErrorCode.TenantMismatch;
  if (code === 'PARTY_TENANT_CONTEXT_UNVERIFIED') return PartyContactErrorCode.TenantContextUnverified;
  return PartyContactErrorCode.PermissionDenied;
}

// ---------------------------------------------------------------------------
// 1. Safe Channel Normalizer & Display-Safe Redaction Projector
// ---------------------------------------------------------------------------

/**
 * Deterministic normalization preserving raw submitted value separately.
 * Never infers identity or strips explicit `countryCode`.
 */
export function normalizeContactChannelValue(
  channelType: ContactChannelType,
  rawValue: string,
  countryCode: string | null,
): string {
  const trimmed = rawValue.trim();
  if (channelType === 'business_email') {
    return trimmed.toLowerCase();
  }
  if (channelType === 'business_phone' || channelType === 'whatsapp_business') {
    const digits = trimmed.replace(/\D/g, '');
    const prefix = countryCode ? countryCode.replace(/\D/g, '') : '';
    return prefix && !digits.startsWith(prefix) ? `+${prefix}${digits}` : `+${digits}`;
  }
  return trimmed.toLowerCase();
}

export function maskChannelValue(channelType: ContactChannelType, rawValue: string): string {
  const t = rawValue.trim();
  if (channelType === 'business_email') {
    const at = t.indexOf('@');
    if (at <= 0) return '***';
    return `${t[0]}***${t.slice(at)}`;
  }
  if (channelType === 'business_phone' || channelType === 'whatsapp_business') {
    const digits = t.replace(/\D/g, '');
    if (digits.length < 4) return '****';
    return `***${digits.slice(-4)}`;
  }
  return 'portal:[redacted]';
}

export function projectContactDisplaySummary(
  contact: PartyContactRecord,
): PartyContactDisplaySummary {
  return Object.freeze({
    contactId: contact.contactId,
    tenantId: contact.tenantId,
    partyId: contact.partyId,
    displayNameEn: contact.displayNameEn,
    displayNameUr: contact.displayNameUr,
    textDirection: contact.textDirection,
    departmentLabel: contact.departmentLabel,
    roleTitle: contact.roleTitle,
    lifecycleStatus: contact.lifecycleStatus,
    identityClaimStatus: contact.identityClaimStatus,
    completeness: contact.completeness,
    channels: Object.freeze(
      contact.channels.map((ch) =>
        Object.freeze({
          channelId: ch.channelId,
          channelType: ch.channelType,
          maskedLabel: maskChannelValue(ch.channelType, ch.rawValue),
          countryCode: ch.countryCode,
          isRecycledOrSharedRisk: ch.isRecycledOrSharedRisk,
          verificationState: ch.verificationState,
          isSensitiveValueRedacted: true as const,
        }),
      ),
    ),
    containsRawChannelValues: false,
    containsVerificationEvidenceRefs: false,
  });
}

// ---------------------------------------------------------------------------
// 2. Contact Channel Validator
// ---------------------------------------------------------------------------

function validateChannel(
  raw: unknown,
  path: string,
  findings: PartyContactFinding[],
): void {
  if (!isPlainObject(raw)) {
    findings.push(makeFinding(PartyContactErrorCode.MalformedInput, PartyContactSeverity.Error, path, 'Expected plain object.'));
    return;
  }
  checkAllowedKeys(raw, CHANNEL_ALLOWED_KEYS, path, findings);
  if (typeof raw.channelId !== 'string' || !SAFE_ID_PATTERN.test(raw.channelId)) {
    findings.push(makeFinding(PartyContactErrorCode.InvalidIdentifier, PartyContactSeverity.Error, `${path}.channelId`, 'Invalid channelId.'));
  }
  if (typeof raw.channelType !== 'string' || !CHANNEL_TYPES.has(raw.channelType)) {
    findings.push(makeFinding(PartyContactErrorCode.InvalidChannelType, PartyContactSeverity.Error, `${path}.channelType`, 'Invalid channelType.'));
    return;
  }
  const cType = raw.channelType as ContactChannelType;
  let valueValid = true;
  if (!isNonEmptyString(raw.rawValue, MAX_CONTACT_CHANNEL_VALUE_LENGTH)) {
    valueValid = false;
    findings.push(makeFinding(PartyContactErrorCode.InvalidChannelValue, PartyContactSeverity.Error, `${path}.rawValue`, 'Invalid rawValue.'));
  } else if (cType === 'business_email' && !EMAIL_PATTERN.test(raw.rawValue.trim())) {
    valueValid = false;
    findings.push(makeFinding(PartyContactErrorCode.InvalidChannelValue, PartyContactSeverity.Error, `${path}.rawValue`, 'Malformed business_email value.'));
  } else if (cType === 'business_phone' || cType === 'whatsapp_business') {
    const digits = raw.rawValue.replace(/\D/g, '');
    if (digits.length < 7 || digits.length > 15) {
      valueValid = false;
      findings.push(makeFinding(PartyContactErrorCode.InvalidChannelValue, PartyContactSeverity.Error, `${path}.rawValue`, 'Phone channel must have 7–15 digits.'));
    }
  }
  if (raw.countryCode !== null && (typeof raw.countryCode !== 'string' || !COUNTRY_CODE_PATTERN.test(raw.countryCode))) {
    findings.push(makeFinding(PartyContactErrorCode.InvalidCountryCode, PartyContactSeverity.Error, `${path}.countryCode`, 'countryCode must match E.164 prefix (e.g. "+92").'));
  }
  if (!isNonEmptyString(raw.normalizedValue, MAX_CONTACT_CHANNEL_VALUE_LENGTH)) {
    findings.push(makeFinding(PartyContactErrorCode.InvalidChannelValue, PartyContactSeverity.Error, `${path}.normalizedValue`, 'normalizedValue required.'));
  }
  if (typeof raw.isRecycledOrSharedRisk !== 'boolean') {
    findings.push(makeFinding(PartyContactErrorCode.MalformedInput, PartyContactSeverity.Error, `${path}.isRecycledOrSharedRisk`, 'Must be boolean.'));
  } else if (raw.isRecycledOrSharedRisk) {
    findings.push(makeFinding(PartyContactErrorCode.RecycledOrSharedChannelRisk, PartyContactSeverity.Warning, `${path}.isRecycledOrSharedRisk`, 'Channel flagged as recycled/shared risk; manual review required.'));
  }
  if (typeof raw.verificationState !== 'string' || !VERIFICATION_STATES.has(raw.verificationState)) {
    findings.push(makeFinding(PartyContactErrorCode.InvalidVerificationClaim, PartyContactSeverity.Error, `${path}.verificationState`, 'Invalid verificationState.'));
  } else {
    if (!valueValid && raw.verificationState === 'MANUALLY_REVIEWED_INTERNAL') {
      findings.push(makeFinding(PartyContactErrorCode.InvalidVerificationClaim, PartyContactSeverity.Error, `${path}.verificationState`, 'Invalid channel value cannot be marked verified.'));
    }
    if (raw.verificationState === 'MANUALLY_REVIEWED_INTERNAL' && !isNonEmptyString(raw.verificationEvidenceRef, MAX_CONTACT_ID_LENGTH)) {
      findings.push(makeFinding(PartyContactErrorCode.MissingRequiredEvidence, PartyContactSeverity.Error, `${path}.verificationEvidenceRef`, 'Internal verification requires verificationEvidenceRef.'));
    }
    if (raw.verificationState === 'CONFLICTED') {
      findings.push(makeFinding(PartyContactErrorCode.EvidenceConflicted, PartyContactSeverity.Warning, `${path}.verificationState`, 'Channel evidence is conflicted.'));
    }
    if (raw.verificationState === 'EXPIRED') {
      findings.push(makeFinding(PartyContactErrorCode.EvidenceExpired, PartyContactSeverity.Warning, `${path}.verificationState`, 'Channel verification is expired.'));
    }
  }
  if (raw.verificationEvidenceRef !== null && (typeof raw.verificationEvidenceRef !== 'string' || !SAFE_ID_PATTERN.test(raw.verificationEvidenceRef))) {
    findings.push(makeFinding(PartyContactErrorCode.InvalidIdentifier, PartyContactSeverity.Error, `${path}.verificationEvidenceRef`, 'Invalid verificationEvidenceRef.'));
  }
  if (raw.conflictNote !== null && !isNonEmptyString(raw.conflictNote, MAX_CONTACT_TEXT_LENGTH)) {
    findings.push(makeFinding(PartyContactErrorCode.TextLimitExceeded, PartyContactSeverity.Error, `${path}.conflictNote`, 'Invalid conflictNote.'));
  }
  if (raw.isExternalVerificationPerformed !== false || raw.isCanonicalIdentity !== false || raw.isPersonalPii !== false) {
    findings.push(makeFinding(PartyContactErrorCode.InvalidVerificationClaim, PartyContactSeverity.Critical, path, 'Channel cannot claim external verification, canonical identity, or personal PII.'));
  }
  validateEffectiveWindow(raw.effectiveWindow, `${path}.effectiveWindow`, findings);
  validateProvenance(raw.provenance, `${path}.provenance`, findings);
}

// ---------------------------------------------------------------------------
// 3. Canonical Contact Record Validator
// ---------------------------------------------------------------------------

export function validatePartyContactRecord(
  input: unknown,
  options?: {
    readonly expectedTenantId?: TenantId;
    readonly partyRecord?: PartyIdentityRecord;
  },
): PartyContactValidationResult<PartyContactRecord> {
  const findings: PartyContactFinding[] = [];
  scanHostileInput(input, 'contact', findings);
  if (findings.some((f) => f.severity === PartyContactSeverity.Critical)) {
    return buildResult<PartyContactRecord>(findings, null);
  }
  if (!isPlainObject(input)) {
    findings.push(makeFinding(PartyContactErrorCode.MalformedInput, PartyContactSeverity.Error, 'contact', 'Must be a plain object.'));
    return buildResult<PartyContactRecord>(findings, null);
  }
  checkAllowedKeys(input, CONTACT_ALLOWED_KEYS, 'contact', findings);

  for (const field of ['contactId', 'tenantId', 'partyId'] as const) {
    if (typeof input[field] !== 'string' || !SAFE_ID_PATTERN.test(input[field] as string)) {
      findings.push(makeFinding(PartyContactErrorCode.InvalidIdentifier, PartyContactSeverity.Error, `contact.${field}`, `Invalid ${field}.`));
    }
  }
  if (options?.expectedTenantId && input.tenantId !== options.expectedTenantId) {
    findings.push(makeFinding(PartyContactErrorCode.TenantMismatch, PartyContactSeverity.Critical, 'contact.tenantId', 'Tenant mismatch.'));
  }
  if (options?.partyRecord) {
    const pRes = validatePartyIdentityRecord(options.partyRecord, {
      expectedTenantId: options.expectedTenantId ?? options.partyRecord.tenantId,
    });
    if (!pRes.valid) {
      findings.push(makeFinding(PartyContactErrorCode.MalformedInput, PartyContactSeverity.Error, 'partyRecord', 'Party record invalid.'));
    }
    if (options.partyRecord.tenantId !== input.tenantId) {
      findings.push(makeFinding(PartyContactErrorCode.TenantMismatch, PartyContactSeverity.Critical, 'contact.tenantId', 'Tenant mismatch against Party.'));
    }
    if (options.partyRecord.partyId !== input.partyId) {
      findings.push(makeFinding(PartyContactErrorCode.CrossPartyAssociationForbidden, PartyContactSeverity.Error, 'contact.partyId', 'partyId mismatch against Party.'));
    }
  }

  if (!isNonEmptyString(input.displayNameEn, MAX_CONTACT_TEXT_LENGTH)) {
    findings.push(makeFinding(PartyContactErrorCode.TextLimitExceeded, PartyContactSeverity.Error, 'contact.displayNameEn', 'Valid displayNameEn required.'));
  }
  if (input.displayNameUr !== null && !isNonEmptyString(input.displayNameUr, MAX_CONTACT_TEXT_LENGTH)) {
    findings.push(makeFinding(PartyContactErrorCode.TextLimitExceeded, PartyContactSeverity.Error, 'contact.displayNameUr', 'Invalid displayNameUr.'));
  }
  if (typeof input.textDirection !== 'string' || !TEXT_DIRECTIONS.has(input.textDirection)) {
    findings.push(makeFinding(PartyContactErrorCode.MalformedInput, PartyContactSeverity.Error, 'contact.textDirection', 'textDirection must be "ltr" or "rtl".'));
  }
  if (input.departmentLabel !== null && !isNonEmptyString(input.departmentLabel, MAX_CONTACT_TEXT_LENGTH)) {
    findings.push(makeFinding(PartyContactErrorCode.TextLimitExceeded, PartyContactSeverity.Error, 'contact.departmentLabel', 'Invalid departmentLabel.'));
  }
  if (input.roleTitle !== null && !isNonEmptyString(input.roleTitle, MAX_CONTACT_TEXT_LENGTH)) {
    findings.push(makeFinding(PartyContactErrorCode.TextLimitExceeded, PartyContactSeverity.Error, 'contact.roleTitle', 'Invalid roleTitle.'));
  }
  if (typeof input.identityClaimStatus !== 'string' || !IDENTITY_CLAIM_STATUSES.has(input.identityClaimStatus)) {
    findings.push(makeFinding(PartyContactErrorCode.InvalidVerificationClaim, PartyContactSeverity.Error, 'contact.identityClaimStatus', 'Invalid identityClaimStatus.'));
  }
  if (input.isSeparateLegalParty !== false || input.isPersonalPii !== false) {
    findings.push(makeFinding(PartyContactErrorCode.InvalidNonClaims, PartyContactSeverity.Critical, 'contact', 'Contact cannot claim separate legal party or personal PII.'));
  }
  if (typeof input.lifecycleStatus !== 'string' || !LIFECYCLE_STATES.has(input.lifecycleStatus)) {
    findings.push(makeFinding(PartyContactErrorCode.InvalidLifecycleState, PartyContactSeverity.Error, 'contact.lifecycleStatus', 'Invalid ContactLifecycleStatus.'));
  }
  if (typeof input.version !== 'number' || !Number.isInteger(input.version) || input.version < 1) {
    findings.push(makeFinding(PartyContactErrorCode.InvalidVersion, PartyContactSeverity.Error, 'contact.version', 'version must be a positive integer.'));
  }
  if (typeof input.completeness !== 'string' || !COMPLETENESS_STATES.has(input.completeness)) {
    findings.push(makeFinding(PartyContactErrorCode.InvalidCompletenessState, PartyContactSeverity.Error, 'contact.completeness', 'Must be COMPLETE | PARTIAL | MISSING | UNAVAILABLE.'));
  }

  if (!Array.isArray(input.channels)) {
    findings.push(makeFinding(PartyContactErrorCode.MalformedInput, PartyContactSeverity.Error, 'contact.channels', 'channels must be array.'));
  } else if (input.channels.length > MAX_CONTACT_CHANNELS) {
    findings.push(makeFinding(PartyContactErrorCode.CollectionLimitExceeded, PartyContactSeverity.Error, 'contact.channels', `channels exceeds max (${MAX_CONTACT_CHANNELS}).`));
  } else {
    input.channels.forEach((ch, idx) => validateChannel(ch, `contact.channels[${idx}]`, findings));
  }

  validateEffectiveWindow(input.effectiveWindow, 'contact.effectiveWindow', findings);
  validateProvenance(input.provenance, 'contact.provenance', findings);

  if (!Array.isArray(input.unresolvedPolicyInputs)) {
    findings.push(makeFinding(PartyContactErrorCode.MalformedInput, PartyContactSeverity.Error, 'contact.unresolvedPolicyInputs', 'Must be array.'));
  } else {
    input.unresolvedPolicyInputs.forEach((pol, idx) => {
      if (!validatePartyOwnerDecisionInput(pol, `contact.unresolvedPolicyInputs[${idx}]`).valid) {
        findings.push(makeFinding(PartyContactErrorCode.MalformedInput, PartyContactSeverity.Error, `contact.unresolvedPolicyInputs[${idx}]`, 'Invalid owner decision wrapper.'));
      }
    });
  }

  validateNonClaims(input.nonClaims, 'contact.nonClaims', findings);
  return buildResult(findings, input as unknown as PartyContactRecord);
}

// ---------------------------------------------------------------------------
// 4. Relationship-Scoped Contact Association Validator
// ---------------------------------------------------------------------------

export function validatePartyContactAssociation(
  input: unknown,
  options?: {
    readonly expectedTenantId?: TenantId;
    readonly contactRecord?: PartyContactRecord;
    readonly expectedPartyId?: string;
    readonly supplierRelationship?: { readonly tenantId: TenantId; readonly partyId: string; readonly supplierRelationshipId: string } | null;
    readonly customerRelationship?: { readonly tenantId: TenantId; readonly partyId: string; readonly customerRelationshipId: string } | null;
  },
): PartyContactValidationResult<PartyContactAssociationRecord> {
  const findings: PartyContactFinding[] = [];
  scanHostileInput(input, 'association', findings);
  if (findings.some((f) => f.severity === PartyContactSeverity.Critical)) {
    return buildResult<PartyContactAssociationRecord>(findings, null);
  }
  if (!isPlainObject(input)) {
    findings.push(makeFinding(PartyContactErrorCode.MalformedInput, PartyContactSeverity.Error, 'association', 'Must be a plain object.'));
    return buildResult<PartyContactAssociationRecord>(findings, null);
  }
  checkAllowedKeys(input, ASSOCIATION_ALLOWED_KEYS, 'association', findings);

  for (const field of ['associationId', 'tenantId', 'contactId', 'partyId'] as const) {
    if (typeof input[field] !== 'string' || !SAFE_ID_PATTERN.test(input[field] as string)) {
      findings.push(makeFinding(PartyContactErrorCode.InvalidIdentifier, PartyContactSeverity.Error, `association.${field}`, `Invalid ${field}.`));
    }
  }
  if (options?.expectedTenantId && input.tenantId !== options.expectedTenantId) {
    findings.push(makeFinding(PartyContactErrorCode.TenantMismatch, PartyContactSeverity.Critical, 'association.tenantId', 'Tenant mismatch.'));
  }
  if (options?.expectedPartyId && input.partyId !== options.expectedPartyId) {
    findings.push(makeFinding(PartyContactErrorCode.CrossPartyAssociationForbidden, PartyContactSeverity.Error, 'association.partyId', 'Cross-Party association denied.'));
  }
  if (options?.contactRecord) {
    if (options.contactRecord.tenantId !== input.tenantId) {
      findings.push(makeFinding(PartyContactErrorCode.TenantMismatch, PartyContactSeverity.Critical, 'association.tenantId', 'Association tenant does not match Contact.'));
    }
    if (options.contactRecord.contactId !== input.contactId) {
      findings.push(makeFinding(PartyContactErrorCode.InvalidIdentifier, PartyContactSeverity.Error, 'association.contactId', 'contactId mismatch.'));
    }
    if (options.contactRecord.partyId !== input.partyId) {
      findings.push(makeFinding(PartyContactErrorCode.CrossPartyAssociationForbidden, PartyContactSeverity.Error, 'association.partyId', 'Association partyId does not match Contact owner Party.'));
    }
  }

  // Discriminated scope validation (Party / Supplier / Customer)
  if (!isPlainObject(input.scope)) {
    findings.push(makeFinding(PartyContactErrorCode.InvalidScope, PartyContactSeverity.Error, 'association.scope', 'Invalid scope object.'));
  } else {
    const s = input.scope;
    checkAllowedKeys(s, SCOPE_ALLOWED_KEYS, 'association.scope', findings);
    if (typeof s.scopeKind !== 'string' || !SCOPE_KINDS.has(s.scopeKind)) {
      findings.push(makeFinding(PartyContactErrorCode.InvalidScope, PartyContactSeverity.Error, 'association.scope.scopeKind', 'Must be party | supplier | customer.'));
    } else if (s.scopeKind === 'party') {
      if (s.supplierRelationshipId !== null || s.customerRelationshipId !== null) {
        findings.push(makeFinding(PartyContactErrorCode.UnauthorizedScopeExpansion, PartyContactSeverity.Error, 'association.scope', 'Party scope cannot carry supplier/customer relationship IDs.'));
      }
    } else if (s.scopeKind === 'supplier') {
      if (typeof s.supplierRelationshipId !== 'string' || !SAFE_ID_PATTERN.test(s.supplierRelationshipId) || s.customerRelationshipId !== null) {
        findings.push(makeFinding(PartyContactErrorCode.InvalidScope, PartyContactSeverity.Error, 'association.scope', 'Supplier scope requires supplierRelationshipId and null customerRelationshipId.'));
      } else if (options?.supplierRelationship) {
        if (options.supplierRelationship.tenantId !== input.tenantId) {
          findings.push(makeFinding(PartyContactErrorCode.TenantMismatch, PartyContactSeverity.Critical, 'association.scope.supplierRelationshipId', 'Supplier relationship tenant mismatch.'));
        }
        if (options.supplierRelationship.partyId !== input.partyId) {
          findings.push(makeFinding(PartyContactErrorCode.CrossPartyAssociationForbidden, PartyContactSeverity.Error, 'association.scope.supplierRelationshipId', 'Supplier relationship belongs to different Party.'));
        }
        if (options.supplierRelationship.supplierRelationshipId !== s.supplierRelationshipId) {
          findings.push(makeFinding(PartyContactErrorCode.InvalidScope, PartyContactSeverity.Error, 'association.scope.supplierRelationshipId', 'Supplier relationship ID mismatch.'));
        }
      }
    } else if (s.scopeKind === 'customer') {
      if (typeof s.customerRelationshipId !== 'string' || !SAFE_ID_PATTERN.test(s.customerRelationshipId) || s.supplierRelationshipId !== null) {
        findings.push(makeFinding(PartyContactErrorCode.InvalidScope, PartyContactSeverity.Error, 'association.scope', 'Customer scope requires customerRelationshipId and null supplierRelationshipId.'));
      } else if (options?.customerRelationship) {
        if (options.customerRelationship.tenantId !== input.tenantId) {
          findings.push(makeFinding(PartyContactErrorCode.TenantMismatch, PartyContactSeverity.Critical, 'association.scope.customerRelationshipId', 'Customer relationship tenant mismatch.'));
        }
        if (options.customerRelationship.partyId !== input.partyId) {
          findings.push(makeFinding(PartyContactErrorCode.CrossPartyAssociationForbidden, PartyContactSeverity.Error, 'association.scope.customerRelationshipId', 'Customer relationship belongs to different Party.'));
        }
        if (options.customerRelationship.customerRelationshipId !== s.customerRelationshipId) {
          findings.push(makeFinding(PartyContactErrorCode.InvalidScope, PartyContactSeverity.Error, 'association.scope.customerRelationshipId', 'Customer relationship ID mismatch.'));
        }
      }
    }
  }

  if (input.partyLocationRef !== null && (typeof input.partyLocationRef !== 'string' || !SAFE_ID_PATTERN.test(input.partyLocationRef))) {
    findings.push(makeFinding(PartyContactErrorCode.InvalidIdentifier, PartyContactSeverity.Error, 'association.partyLocationRef', 'Invalid partyLocationRef.'));
  }
  if (typeof input.roleScope !== 'string' || !ROLE_SCOPES.has(input.roleScope)) {
    findings.push(makeFinding(PartyContactErrorCode.InvalidScope, PartyContactSeverity.Error, 'association.roleScope', 'Invalid roleScope.'));
  }
  if (typeof input.isPrimary !== 'boolean') {
    findings.push(makeFinding(PartyContactErrorCode.MalformedInput, PartyContactSeverity.Error, 'association.isPrimary', 'Must be boolean.'));
  }
  if (typeof input.lifecycleStatus !== 'string' || !LIFECYCLE_STATES.has(input.lifecycleStatus)) {
    findings.push(makeFinding(PartyContactErrorCode.InvalidLifecycleState, PartyContactSeverity.Error, 'association.lifecycleStatus', 'Invalid lifecycleStatus.'));
  }
  if (typeof input.version !== 'number' || !Number.isInteger(input.version) || input.version < 1) {
    findings.push(makeFinding(PartyContactErrorCode.InvalidVersion, PartyContactSeverity.Error, 'association.version', 'version must be a positive integer.'));
  }
  if (input.grantsRelationshipAuthorizationByDefault !== false) {
    findings.push(makeFinding(PartyContactErrorCode.UnauthorizedScopeExpansion, PartyContactSeverity.Critical, 'association.grantsRelationshipAuthorizationByDefault', 'Contact ownership never implies relationship authorization.'));
  }

  validateEffectiveWindow(input.effectiveWindow, 'association.effectiveWindow', findings);
  validateProvenance(input.provenance, 'association.provenance', findings);
  validateNonClaims(input.nonClaims, 'association.nonClaims', findings);

  return buildResult(findings, input as unknown as PartyContactAssociationRecord);
}

// ---------------------------------------------------------------------------
// 5. Representative Designation Validator (Zero Legal/Financial Authority)
// ---------------------------------------------------------------------------

export function validateRepresentativeDesignation(
  input: unknown,
  options?: {
    readonly expectedTenantId?: TenantId;
    readonly associationRecord?: PartyContactAssociationRecord;
    readonly referenceTimeIso?: string;
  },
): PartyContactValidationResult<RepresentativeDesignationRecord> {
  const findings: PartyContactFinding[] = [];
  scanHostileInput(input, 'designation', findings);
  if (findings.some((f) => f.severity === PartyContactSeverity.Critical)) {
    return buildResult<RepresentativeDesignationRecord>(findings, null);
  }
  if (!isPlainObject(input)) {
    findings.push(makeFinding(PartyContactErrorCode.MalformedInput, PartyContactSeverity.Error, 'designation', 'Must be a plain object.'));
    return buildResult<RepresentativeDesignationRecord>(findings, null);
  }
  checkAllowedKeys(input, DESIGNATION_ALLOWED_KEYS, 'designation', findings);

  for (const field of ['designationId', 'tenantId', 'contactId', 'partyId', 'associationId'] as const) {
    if (typeof input[field] !== 'string' || !SAFE_ID_PATTERN.test(input[field] as string)) {
      findings.push(makeFinding(PartyContactErrorCode.InvalidIdentifier, PartyContactSeverity.Error, `designation.${field}`, `Invalid ${field}.`));
    }
  }
  if (options?.expectedTenantId && input.tenantId !== options.expectedTenantId) {
    findings.push(makeFinding(PartyContactErrorCode.TenantMismatch, PartyContactSeverity.Critical, 'designation.tenantId', 'Tenant mismatch.'));
  }
  if (options?.associationRecord) {
    const a = options.associationRecord;
    if (a.tenantId !== input.tenantId) {
      findings.push(makeFinding(PartyContactErrorCode.TenantMismatch, PartyContactSeverity.Critical, 'designation.tenantId', 'Association tenant mismatch.'));
    }
    if (a.partyId !== input.partyId || a.contactId !== input.contactId || a.associationId !== input.associationId) {
      findings.push(makeFinding(PartyContactErrorCode.CrossPartyAssociationForbidden, PartyContactSeverity.Error, 'designation', 'Designation must match bound association, contact, and Party.'));
    }
    if (a.scope.scopeKind !== input.scopeKind) {
      findings.push(makeFinding(PartyContactErrorCode.UnauthorizedScopeExpansion, PartyContactSeverity.Error, 'designation.scopeKind', 'Designation scope cannot exceed association scope.'));
    }
  }

  if (typeof input.scopeKind !== 'string' || !SCOPE_KINDS.has(input.scopeKind)) {
    findings.push(makeFinding(PartyContactErrorCode.InvalidScope, PartyContactSeverity.Error, 'designation.scopeKind', 'Invalid scopeKind.'));
  }
  if (typeof input.designationType !== 'string' || !DESIGNATION_TYPES.has(input.designationType)) {
    findings.push(makeFinding(PartyContactErrorCode.InvalidRepresentativeDesignation, PartyContactSeverity.Error, 'designation.designationType', 'Invalid designationType.'));
  }
  if (typeof input.authorizationStatus !== 'string' || !AUTH_STATUSES.has(input.authorizationStatus)) {
    findings.push(makeFinding(PartyContactErrorCode.InvalidRepresentativeDesignation, PartyContactSeverity.Error, 'designation.authorizationStatus', 'Invalid authorizationStatus.'));
  } else if (
    input.authorizationStatus === 'INTERNALLY_DOCUMENTED' &&
    !isNonEmptyString(input.authorizationEvidenceRef, MAX_CONTACT_ID_LENGTH)
  ) {
    findings.push(makeFinding(PartyContactErrorCode.MissingRequiredEvidence, PartyContactSeverity.Error, 'designation.authorizationEvidenceRef', 'INTERNALLY_DOCUMENTED designation requires authorizationEvidenceRef.'));
  }
  if (input.authorizationEvidenceRef !== null && (typeof input.authorizationEvidenceRef !== 'string' || !SAFE_ID_PATTERN.test(input.authorizationEvidenceRef))) {
    findings.push(makeFinding(PartyContactErrorCode.InvalidIdentifier, PartyContactSeverity.Error, 'designation.authorizationEvidenceRef', 'Invalid authorizationEvidenceRef.'));
  }
  if (input.approvalEvidence !== null) {
    const tid = typeof input.tenantId === 'string' ? (input.tenantId as TenantId) : undefined;
    // WSB-V2-OBS-02: Bind optional designation approval to the parent partyId (matching existing P5.9
    // makeApproval & WSB-F01 convention) without widening PartyApprovalSubjectType.
    const evRes = tid
      ? validatePartyApprovalEvidence(input.approvalEvidence, tid, options?.referenceTimeIso)
      : null;
    if (
      !evRes ||
      !evRes.valid ||
      evRes.value === null ||
      evRes.value.status !== 'approved' ||
      evRes.value.subjectId !== input.partyId
    ) {
      findings.push(
        makeFinding(
          PartyContactErrorCode.InvalidApprovalEvidence,
          PartyContactSeverity.Error,
          'designation.approvalEvidence',
          'Invalid approvalEvidence: must be valid, approved, and bound to designation partyId.',
        ),
      );
    }
  }
  if (
    input.grantsLegalSigningAuthority !== false ||
    input.grantsPurchaseApprovalAuthority !== false ||
    input.grantsPaymentAuthority !== false ||
    input.grantsFinancialDataAccess !== false ||
    input.grantsRecordModificationAuthority !== false ||
    input.isExternalDelegationVerified !== false
  ) {
    findings.push(makeFinding(PartyContactErrorCode.RepresentativeAuthorityClaimForbidden, PartyContactSeverity.Critical, 'designation', 'Designation cannot grant legal signing, purchase approval, payment, financial access, or mutation authority.'));
  }
  if (typeof input.lifecycleStatus !== 'string' || !LIFECYCLE_STATES.has(input.lifecycleStatus)) {
    findings.push(makeFinding(PartyContactErrorCode.InvalidLifecycleState, PartyContactSeverity.Error, 'designation.lifecycleStatus', 'Invalid lifecycleStatus.'));
  }
  if (typeof input.version !== 'number' || !Number.isInteger(input.version) || input.version < 1) {
    findings.push(makeFinding(PartyContactErrorCode.InvalidVersion, PartyContactSeverity.Error, 'designation.version', 'version must be positive integer.'));
  }

  validateEffectiveWindow(input.effectiveWindow, 'designation.effectiveWindow', findings);
  validateProvenance(input.provenance, 'designation.provenance', findings);
  validateNonClaims(input.nonClaims, 'designation.nonClaims', findings);

  return buildResult(findings, input as unknown as RepresentativeDesignationRecord);
}

// ---------------------------------------------------------------------------
// 6. Exclusivity (`P5R-F13`) & Shared-Channel Detection (Zero Auto-Merge)
// ---------------------------------------------------------------------------

export function validatePartyContactAssociationExclusivity(
  tenantId: TenantId,
  candidate: PartyContactAssociationRecord,
  existingAssociations: readonly PartyContactAssociationRecord[],
): ContactExclusivityResult {
  const findings: PartyContactFinding[] = [];
  const conflicts: PartyContactAssociationId[] = [];

  for (const ex of existingAssociations) {
    if (ex.tenantId !== tenantId) continue;
    if (ex.associationId === candidate.associationId) {
      conflicts.push(ex.associationId);
      findings.push(makeFinding(PartyContactErrorCode.DuplicateAssociation, PartyContactSeverity.Error, 'associationId', 'Duplicate associationId in caller-supplied scope.'));
      continue;
    }
    if (ex.lifecycleStatus !== 'active' || candidate.lifecycleStatus !== 'active') continue;
    if (!windowsOverlap(ex.effectiveWindow, candidate.effectiveWindow)) continue;

    const sameScope =
      ex.partyId === candidate.partyId &&
      ex.partyLocationRef === candidate.partyLocationRef &&
      ex.scope.scopeKind === candidate.scope.scopeKind &&
      ex.scope.supplierRelationshipId === candidate.scope.supplierRelationshipId &&
      ex.scope.customerRelationshipId === candidate.scope.customerRelationshipId &&
      ex.roleScope === candidate.roleScope;

    if (sameScope && ex.contactId === candidate.contactId) {
      conflicts.push(ex.associationId);
      findings.push(makeFinding(PartyContactErrorCode.DuplicateAssociation, PartyContactSeverity.Error, 'contactId', 'Duplicate active association for same contact, scope, and roleScope.'));
    } else if (sameScope && candidate.isPrimary && ex.isPrimary) {
      conflicts.push(ex.associationId);
      findings.push(makeFinding(PartyContactErrorCode.PrimaryContactConflict, PartyContactSeverity.Error, 'isPrimary', 'Only one active primary contact permitted per (tenant, party, locationRef, scope, roleScope, window) (P5R-F13).'));
    }
  }

  return Object.freeze({
    valid: findings.length === 0,
    uniquenessScope: 'LOCAL_CALLER_SUPPLIED_ONLY',
    isDatabaseUnique: false,
    conflictingAssociationIds: Object.freeze(conflicts),
    findings: Object.freeze(findings),
  });
}

/**
 * Flags matching normalized phone/email values across distinct contacts WITHOUT
 * merging records or inferring identity.
 */
export function detectSharedContactChannelSignals(
  tenantId: TenantId,
  candidateChannel: Pick<ContactChannelRecord, 'channelType' | 'normalizedValue'>,
  existingContacts: readonly PartyContactRecord[],
): SharedChannelDetectionResult {
  const matchingIds: PartyContactRecord['contactId'][] = [];
  const findings: PartyContactFinding[] = [];

  for (const contact of existingContacts) {
    if (contact.tenantId !== tenantId) continue;
    if (
      contact.channels.some(
        (ch) =>
          ch.channelType === candidateChannel.channelType &&
          ch.normalizedValue === candidateChannel.normalizedValue,
      )
    ) {
      matchingIds.push(contact.contactId);
    }
  }

  if (matchingIds.length > 0) {
    findings.push(
      makeFinding(
        PartyContactErrorCode.SharedChannelDetected,
        PartyContactSeverity.Warning,
        'channels',
        `Channel value matches ${matchingIds.length} existing contact(s); no identity merged or inferred.`,
      ),
    );
  }

  return Object.freeze({
    sharedChannelDetected: matchingIds.length > 0,
    matchingContactIds: Object.freeze(matchingIds),
    autoMergePerformed: false,
    identityInferred: false,
    findings: Object.freeze(findings),
  });
}

// ---------------------------------------------------------------------------
// 7. Contact & Association Lifecycle Transition Validators
// ---------------------------------------------------------------------------

function checkPartyRestrictionForActivation(
  partyRecord: PartyIdentityRecord,
  holdEvidence: ContactLifecycleTransitionRequest['partyHoldEvidence'],
  targetStatus: ContactLifecycleStatus,
  referenceTimeIso: string | undefined,
  findings: PartyContactFinding[],
): void {
  if (
    partyRecord.lifecycleStatus === 'merged_superseded' ||
    partyRecord.lifecycleStatus === 'split_superseded' ||
    partyRecord.lifecycleStatus === 'archived'
  ) {
    if (targetStatus === 'active') {
      findings.push(makeFinding(PartyContactErrorCode.PartyTerminalOrSuperseded, PartyContactSeverity.Error, 'partyRecord.lifecycleStatus', `Cannot activate under terminal/superseded Party ("${partyRecord.lifecycleStatus}").`));
    }
    return;
  }
  const holdActive =
    partyRecord.lifecycleStatus === 'restricted_hold' || holdEvidence?.isHoldActive === true;
  if (holdActive && targetStatus === 'active') {
    const release = holdEvidence?.releaseApprovalEvidence ?? null;
    const validRelease =
      release !== null &&
      release.subjectType === 'party_hold_release' &&
      release.subjectId === partyRecord.partyId &&
      release.status === 'approved' &&
      validatePartyApprovalEvidence(release, partyRecord.tenantId, referenceTimeIso).valid;
    if (!validRelease) {
      findings.push(makeFinding(PartyContactErrorCode.PartyHoldRestricted, PartyContactSeverity.Error, 'partyHoldEvidence', 'Cannot activate under PARTY_HOLD without valid approved party_hold_release approval bound to partyId.'));
    }
  }
}

export function validateContactLifecycleTransition(
  request: ContactLifecycleTransitionRequest,
): PartyContactValidationResult<ContactTransitionEvent> {
  const findings: PartyContactFinding[] = [];
  const { currentContact, partyRecord, targetStatus } = request;

  const cRes = validatePartyContactRecord(currentContact, {
    expectedTenantId: currentContact.tenantId,
    partyRecord,
  });
  findings.push(...cRes.findings);

  if (request.tenantContext.source !== 'auth_token') {
    findings.push(makeFinding(PartyContactErrorCode.TenantContextUnverified, PartyContactSeverity.Critical, 'tenantContext.source', 'header_unverified tenant context denied.'));
  }
  if (request.actor.actorKind === ActorKind.AiAgent) {
    findings.push(makeFinding(PartyContactErrorCode.AiAuthorityForbidden, PartyContactSeverity.Critical, 'actor.actorKind', 'AI actors denied contact lifecycle mutations (NO_AI).'));
  }
  if (!isNonEmptyString(request.idempotencyKey, MAX_CONTACT_ID_LENGTH) || !SAFE_ID_PATTERN.test(request.idempotencyKey)) {
    findings.push(makeFinding(PartyContactErrorCode.InvalidIdentifier, PartyContactSeverity.Error, 'idempotencyKey', 'Valid idempotencyKey required.'));
  } else if (request.priorSubmittedIdempotencyKeys.includes(request.idempotencyKey)) {
    findings.push(makeFinding(PartyContactErrorCode.ReplayedTransition, PartyContactSeverity.Error, 'idempotencyKey', 'Replayed idempotencyKey (local check only).'));
  }
  if (!Number.isInteger(request.expectedVersion) || request.expectedVersion !== currentContact.version) {
    findings.push(makeFinding(PartyContactErrorCode.StaleVersion, PartyContactSeverity.Error, 'expectedVersion', `Stale contact version: expected ${request.expectedVersion}, current ${currentContact.version}.`));
  }
  if (!Number.isInteger(request.nextVersion) || request.nextVersion !== currentContact.version + 1) {
    findings.push(makeFinding(PartyContactErrorCode.InvalidVersion, PartyContactSeverity.Error, 'nextVersion', `nextVersion must equal ${currentContact.version + 1}.`));
  }
  if (!isIsoDateTime(request.effectiveAtIso)) {
    findings.push(makeFinding(PartyContactErrorCode.InvalidProvenance, PartyContactSeverity.Error, 'effectiveAtIso', 'Invalid effectiveAtIso.'));
  } else if (compareAscii(request.effectiveAtIso, currentContact.provenance.updatedAtIso) < 0) {
    findings.push(makeFinding(PartyContactErrorCode.TimestampRegression, PartyContactSeverity.Error, 'effectiveAtIso', 'Timestamp regression detected.'));
  }
  if (!isNonEmptyString(request.reasonDetail, MAX_CONTACT_REASON_LENGTH)) {
    findings.push(makeFinding(PartyContactErrorCode.MissingRequiredEvidence, PartyContactSeverity.Error, 'reasonDetail', 'reasonDetail required.'));
  }

  if (TERMINAL_STATES.has(currentContact.lifecycleStatus)) {
    findings.push(makeFinding(PartyContactErrorCode.TerminalStateLocked, PartyContactSeverity.Error, 'targetStatus', `State "${currentContact.lifecycleStatus}" is terminal.`));
    return buildResult<ContactTransitionEvent>(findings, null);
  }
  if (currentContact.lifecycleStatus === targetStatus) {
    findings.push(makeFinding(PartyContactErrorCode.SelfTransitionRejected, PartyContactSeverity.Error, 'targetStatus', 'Self-transition rejected.'));
    return buildResult<ContactTransitionEvent>(findings, null);
  }
  if (!CONTACT_LIFECYCLE_TRANSITIONS.some((r) => r.from === currentContact.lifecycleStatus && r.to === targetStatus)) {
    findings.push(makeFinding(PartyContactErrorCode.IllegalLifecycleTransition, PartyContactSeverity.Error, 'targetStatus', `Illegal contact transition: ${currentContact.lifecycleStatus} -> ${targetStatus}.`));
    return buildResult<ContactTransitionEvent>(findings, null);
  }

  const gov = validatePartyGovernanceRequest({
    principal: request.actor,
    tenantContext: request.tenantContext,
    targetTenantId: currentContact.tenantId,
    requiredPermission: request.requiredPermission,
    actionKind: 'lifecycle',
    isStateMutating: true,
  });
  if (!gov.valid) {
    for (const f of gov.findings) {
      findings.push(makeFinding(mapGovError(f.code), PartyContactSeverity.Error, f.field, f.message));
    }
  }

  checkPartyRestrictionForActivation(
    partyRecord,
    request.partyHoldEvidence,
    targetStatus,
    request.referenceTimeIso,
    findings,
  );

  const event: ContactTransitionEvent = Object.freeze({
    eventId: `contact-evt-${currentContact.contactId}-v${request.nextVersion}` as ContactTransitionEvent['eventId'],
    tenantId: currentContact.tenantId,
    contactId: currentContact.contactId,
    partyId: currentContact.partyId,
    previousStatus: currentContact.lifecycleStatus,
    nextStatus: targetStatus,
    previousVersion: currentContact.version,
    nextVersion: request.nextVersion,
    actorId: request.actor.actorId,
    actorKind: request.actor.actorKind,
    reasonDetail: request.reasonDetail,
    idempotencyKey: request.idempotencyKey,
    effectiveAtIso: request.effectiveAtIso,
    partyStatusMutated: false,
    supplierRelationshipMutated: false,
    customerRelationshipMutated: false,
    isDurableIdempotency: false,
    isPersistedAuditRecord: false,
  });

  return buildResult(findings, event);
}

export function validateAssociationLifecycleTransition(
  request: AssociationLifecycleTransitionRequest,
): PartyContactValidationResult<AssociationTransitionEvent> {
  const findings: PartyContactFinding[] = [];
  const { currentAssociation, contactRecord, partyRecord, targetStatus } = request;

  const aRes = validatePartyContactAssociation(currentAssociation, {
    expectedTenantId: currentAssociation.tenantId,
    contactRecord,
    expectedPartyId: partyRecord.partyId,
    supplierRelationship: request.supplierRelationship,
    customerRelationship: request.customerRelationship,
  });
  findings.push(...aRes.findings);

  if (request.tenantContext.source !== 'auth_token') {
    findings.push(makeFinding(PartyContactErrorCode.TenantContextUnverified, PartyContactSeverity.Critical, 'tenantContext.source', 'header_unverified tenant context denied.'));
  }
  if (request.actor.actorKind === ActorKind.AiAgent) {
    findings.push(makeFinding(PartyContactErrorCode.AiAuthorityForbidden, PartyContactSeverity.Critical, 'actor.actorKind', 'AI actors denied association mutations (NO_AI).'));
  }
  if (!isNonEmptyString(request.idempotencyKey, MAX_CONTACT_ID_LENGTH) || !SAFE_ID_PATTERN.test(request.idempotencyKey)) {
    findings.push(makeFinding(PartyContactErrorCode.InvalidIdentifier, PartyContactSeverity.Error, 'idempotencyKey', 'Valid idempotencyKey required.'));
  } else if (request.priorSubmittedIdempotencyKeys.includes(request.idempotencyKey)) {
    findings.push(makeFinding(PartyContactErrorCode.ReplayedTransition, PartyContactSeverity.Error, 'idempotencyKey', 'Replayed idempotencyKey (local check only).'));
  }
  if (!Number.isInteger(request.expectedVersion) || request.expectedVersion !== currentAssociation.version) {
    findings.push(makeFinding(PartyContactErrorCode.StaleVersion, PartyContactSeverity.Error, 'expectedVersion', `Stale association version: expected ${request.expectedVersion}, current ${currentAssociation.version}.`));
  }
  if (!Number.isInteger(request.nextVersion) || request.nextVersion !== currentAssociation.version + 1) {
    findings.push(makeFinding(PartyContactErrorCode.InvalidVersion, PartyContactSeverity.Error, 'nextVersion', `nextVersion must equal ${currentAssociation.version + 1}.`));
  }
  if (!isIsoDateTime(request.effectiveAtIso)) {
    findings.push(makeFinding(PartyContactErrorCode.InvalidProvenance, PartyContactSeverity.Error, 'effectiveAtIso', 'Invalid effectiveAtIso.'));
  } else if (compareAscii(request.effectiveAtIso, currentAssociation.provenance.updatedAtIso) < 0) {
    findings.push(makeFinding(PartyContactErrorCode.TimestampRegression, PartyContactSeverity.Error, 'effectiveAtIso', 'Timestamp regression detected.'));
  }
  if (!isNonEmptyString(request.reasonDetail, MAX_CONTACT_REASON_LENGTH)) {
    findings.push(makeFinding(PartyContactErrorCode.MissingRequiredEvidence, PartyContactSeverity.Error, 'reasonDetail', 'reasonDetail required.'));
  }

  if (TERMINAL_STATES.has(currentAssociation.lifecycleStatus)) {
    findings.push(makeFinding(PartyContactErrorCode.TerminalStateLocked, PartyContactSeverity.Error, 'targetStatus', `State "${currentAssociation.lifecycleStatus}" is terminal.`));
    return buildResult<AssociationTransitionEvent>(findings, null);
  }
  if (currentAssociation.lifecycleStatus === targetStatus) {
    findings.push(makeFinding(PartyContactErrorCode.SelfTransitionRejected, PartyContactSeverity.Error, 'targetStatus', 'Self-transition rejected.'));
    return buildResult<AssociationTransitionEvent>(findings, null);
  }
  if (!CONTACT_LIFECYCLE_TRANSITIONS.some((r) => r.from === currentAssociation.lifecycleStatus && r.to === targetStatus)) {
    findings.push(makeFinding(PartyContactErrorCode.IllegalLifecycleTransition, PartyContactSeverity.Error, 'targetStatus', `Illegal association transition: ${currentAssociation.lifecycleStatus} -> ${targetStatus}.`));
    return buildResult<AssociationTransitionEvent>(findings, null);
  }

  const gov = validatePartyGovernanceRequest({
    principal: request.actor,
    tenantContext: request.tenantContext,
    targetTenantId: currentAssociation.tenantId,
    requiredPermission: request.requiredPermission,
    actionKind: 'lifecycle',
    isStateMutating: true,
  });
  if (!gov.valid) {
    for (const f of gov.findings) {
      findings.push(makeFinding(mapGovError(f.code), PartyContactSeverity.Error, f.field, f.message));
    }
  }

  checkPartyRestrictionForActivation(
    partyRecord,
    request.partyHoldEvidence,
    targetStatus,
    request.referenceTimeIso,
    findings,
  );

  // Scoped contact activation requires non-archived contact record
  if (targetStatus === 'active' && contactRecord.lifecycleStatus === 'archived') {
    findings.push(makeFinding(PartyContactErrorCode.TerminalStateLocked, PartyContactSeverity.Error, 'contactRecord.lifecycleStatus', 'Cannot activate association for an archived contact.'));
  }

  const event: AssociationTransitionEvent = Object.freeze({
    eventId: `assoc-evt-${currentAssociation.associationId}-v${request.nextVersion}` as AssociationTransitionEvent['eventId'],
    tenantId: currentAssociation.tenantId,
    associationId: currentAssociation.associationId,
    contactId: currentAssociation.contactId,
    partyId: currentAssociation.partyId,
    scopeKind: currentAssociation.scope.scopeKind,
    previousStatus: currentAssociation.lifecycleStatus,
    nextStatus: targetStatus,
    previousVersion: currentAssociation.version,
    nextVersion: request.nextVersion,
    actorId: request.actor.actorId,
    actorKind: request.actor.actorKind,
    reasonDetail: request.reasonDetail,
    idempotencyKey: request.idempotencyKey,
    effectiveAtIso: request.effectiveAtIso,
    siblingAssociationsMutated: false,
    partyStatusMutated: false,
    supplierRelationshipMutated: false,
    customerRelationshipMutated: false,
    isDurableIdempotency: false,
    isPersistedAuditRecord: false,
  });

  return buildResult(findings, event);
}
