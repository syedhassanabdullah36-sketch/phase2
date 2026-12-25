/**
 * DISTROVA — P5.6: Pure Deterministic Validators for Customer Relationship
 * Profile & Lifecycle Governance.
 *
 * Schema Version: `p5.6.v1`
 *
 * STRICT PURITY & SECURITY GUARANTEES:
 * - Zero `Date.now`, `new Date`, `Math.random`, `.localeCompare`, `node:crypto`,
 *   `fetch`, DB, ORM, locks, or filesystem calls. Browser-safe isomorphic TS.
 * - Reuses P5.2 `validatePartyIdentityRecord`, `validatePartyOwnerDecisionInput`,
 *   `DISALLOWED_PARTY_PII_FIELDS`, `PARTY_EVIDENCE_COMPLETENESS_STATES` verbatim.
 * - Reuses P5.4 `validateCustomerRelationshipRecord`, `validateCustomerRelationshipTransition`,
 *   `evaluateCrossRelationshipConstraint`, `CUSTOMER_LIFECYCLE_TRANSITIONS` verbatim.
 * - Enforces `AiAuthorityLevel.None` (`NO_AI`) parity and explicit
 *   `rolePermissionMatrixVerified: false` non-claims.
 * - Pure contract-level checks ONLY — zero durable idempotency, persistence,
 *   or runtime authorization claims.
 */

import {
  DISALLOWED_PARTY_PII_FIELDS,
  PARTY_EVIDENCE_COMPLETENESS_STATES,
  type PartyIdentityRecord,
} from './partyIdentityContracts.ts';
import {
  validatePartyIdentityRecord,
  validatePartyOwnerDecisionInput,
} from './partyIdentityValidators.ts';
import {
  validateCustomerRelationshipRecord,
  validateCustomerRelationshipTransition,
} from './relationshipLifecycleArchitectureValidators.ts';
import type { TenantId } from './security.ts';
import {
  CUSTOMER_RELATIONSHIP_CONTRACT_VERSION,
  CUSTOMER_RELATIONSHIP_PROFILE_NON_CLAIMS,
  CUSTOMER_SEGMENTS,
  CustomerRelationshipErrorCode,
  CustomerRelationshipSeverity,
  MAX_CUST_COLLECTION_SIZE,
  MAX_CUST_DECLARATIONS,
  MAX_CUST_EVIDENCE_ENTRIES,
  MAX_CUST_ID_LENGTH,
  MAX_CUST_NESTING_DEPTH,
  MAX_CUST_OPERATIONAL_REFS,
  MAX_CUST_SCANNED_NODES,
  MAX_CUST_TEXT_LENGTH,
  type CustomerRelationshipFinding,
  type CustomerRelationshipId,
  type CustomerRelationshipProfileNonClaims,
  type CustomerRelationshipProfileRecord,
  type CustomerRelationshipProfileTransitionOutcome,
  type CustomerRelationshipProfileTransitionRequest,
  type CustomerRelationshipUniquenessCheckInput,
  type CustomerRelationshipUniquenessResult,
  type CustomerRelationshipValidationResult,
  type CustomerSegment,
} from './customerRelationshipContracts.ts';

// ---------------------------------------------------------------------------
// Strict Allowlists & Enum Sets
// ---------------------------------------------------------------------------

const FORBIDDEN_PROTO_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const NORMALIZED_DISALLOWED_PII_KEYS = new Set(
  Array.from(DISALLOWED_PARTY_PII_FIELDS, (k) => k.toLowerCase()),
);
const SEGMENT_SET = new Set<string>(CUSTOMER_SEGMENTS);
const COMPLETENESS_SET = new Set<string>(PARTY_EVIDENCE_COMPLETENESS_STATES);
const EVIDENCE_STATE_SET = new Set<string>([
  'UNVERIFIED_SUBMITTED',
  'MISSING',
  'NOT_APPLICABLE',
  'PENDING_MANUAL_REVIEW',
  'MANUALLY_REVIEWED_INTERNAL',
  'CONFLICTED',
  'EXPIRED',
  'REJECTED',
]);
const EVIDENCE_CATEGORIES = new Set<string>([
  'profile_evidence',
  'manual_review_evidence',
  'reactivation_evidence',
  'clearance_evidence',
  'block_evidence',
  'unblock_review_evidence',
  'archive_evidence',
  'approval_evidence',
]);
const DECLARATION_TYPES = new Set<string>([
  'trade_style',
  'operating_hours_note',
  'service_channel_note',
  'tax_declaration_ref',
  'license_declaration_ref',
  'other',
]);
const TEXT_DIRECTIONS = new Set<string>(['ltr', 'rtl']);

const PROFILE_ALLOWED_KEYS = new Set([
  'relationship',
  'segment',
  'metadata',
  'businessDeclarations',
  'evidenceEntries',
  'operationalRefs',
  'policyInputs',
  'nonClaims',
]);
const METADATA_ALLOWED_KEYS = new Set([
  'displayLabelEn',
  'displayLabelUr',
  'textDirection',
  'territoryCodeRef',
  'routeCodeRef',
  'onboardingChannelRef',
  'isAutomatedSegmentation',
  'isCreditTier',
  'isPaymentRiskTier',
]);
const DECLARATION_ALLOWED_KEYS = new Set([
  'declarationId',
  'declarationType',
  'declaredValue',
  'verificationState',
  'provenance',
  'isExternalAuthorityVerified',
  'isIdentityInferenceSource',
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
const EVIDENCE_ENTRY_ALLOWED_KEYS = new Set([
  'evidenceId',
  'evidenceCategory',
  'roleScope',
  'verificationState',
  'submittedAtIso',
  'expiresAtIso',
  'isCrossRoleShared',
  'isExternalAuthorityVerified',
]);
const OPERATIONAL_REF_ALLOWED_KEYS = new Set([
  'salesOrderRefs',
  'vanLoadRefs',
  'deliveryOutcomeRefs',
  'returnRefs',
  'claimRefs',
  'activityRefs',
  'crmInteractionRefs',
  'outletRefs',
  'completeness',
  'verificationStatus',
  'duplicatesSalesOrCreditAuthority',
  'duplicatesDeliveryOrStockAuthority',
  'isVerifiedByReferenceAlone',
]);
const OPERATIONAL_REF_LIST_KEYS = [
  'salesOrderRefs',
  'vanLoadRefs',
  'deliveryOutcomeRefs',
  'returnRefs',
  'claimRefs',
  'activityRefs',
  'crmInteractionRefs',
  'outletRefs',
] as const;

const SAFE_ID_PATTERN = /^[a-zA-Z0-9._:/-]{1,128}$/;
const ISO_DATETIME_PATTERN =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/;

// ---------------------------------------------------------------------------
// Internal Pure Helpers
// ---------------------------------------------------------------------------

function makeFinding(
  code: CustomerRelationshipErrorCode,
  severity: CustomerRelationshipSeverity,
  field: string,
  message: string,
): CustomerRelationshipFinding {
  return Object.freeze({ code, severity, field, message });
}

function buildResult<TValue>(
  findings: readonly CustomerRelationshipFinding[],
  value: TValue | null,
): CustomerRelationshipValidationResult<TValue> {
  const hasBlocking = findings.some(
    (f) =>
      f.severity === CustomerRelationshipSeverity.Error ||
      f.severity === CustomerRelationshipSeverity.Critical,
  );
  return Object.freeze({
    valid: !hasBlocking,
    value: hasBlocking ? null : value,
    findings: Object.freeze([...findings]),
    contractVersion: CUSTOMER_RELATIONSHIP_CONTRACT_VERSION,
    nonClaims: CUSTOMER_RELATIONSHIP_PROFILE_NON_CLAIMS,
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

function isIsoDateTime(value: unknown): value is string {
  return typeof value === 'string' && ISO_DATETIME_PATTERN.test(value);
}

function compareAscii(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function scanHostileInput(
  value: unknown,
  rootPath: string,
  findings: CustomerRelationshipFinding[],
  seen = new WeakSet<object>(),
  depth = 0,
  counter = { nodes: 0 },
): void {
  if (depth > MAX_CUST_NESTING_DEPTH) {
    findings.push(
      makeFinding(
        CustomerRelationshipErrorCode.DepthOrNodeLimitExceeded,
        CustomerRelationshipSeverity.Critical,
        rootPath,
        `Nesting depth exceeds max (${MAX_CUST_NESTING_DEPTH}).`,
      ),
    );
    return;
  }
  counter.nodes += 1;
  if (counter.nodes > MAX_CUST_SCANNED_NODES) {
    findings.push(
      makeFinding(
        CustomerRelationshipErrorCode.DepthOrNodeLimitExceeded,
        CustomerRelationshipSeverity.Critical,
        rootPath,
        `Scanned node count exceeds max (${MAX_CUST_SCANNED_NODES}).`,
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
        CustomerRelationshipErrorCode.CircularReference,
        CustomerRelationshipSeverity.Critical,
        rootPath,
        'Circular reference detected.',
      ),
    );
    return;
  }
  seen.add(value);
  try {
    if (Array.isArray(value)) {
      if (value.length > MAX_CUST_COLLECTION_SIZE) {
        findings.push(
          makeFinding(
            CustomerRelationshipErrorCode.CollectionLimitExceeded,
            CustomerRelationshipSeverity.Error,
            rootPath,
            `Collection length exceeds max (${MAX_CUST_COLLECTION_SIZE}).`,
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
          CustomerRelationshipErrorCode.MalformedInput,
          CustomerRelationshipSeverity.Error,
          rootPath,
          'Expected plain object.',
        ),
      );
      return;
    }
    for (const key of Object.getOwnPropertyNames(value)) {
      const p = `${rootPath}.${key}`;
      if (FORBIDDEN_PROTO_KEYS.has(key)) {
        findings.push(
          makeFinding(
            CustomerRelationshipErrorCode.PrototypePollutionKey,
            CustomerRelationshipSeverity.Critical,
            p,
            'Forbidden prototype-pollution key.',
          ),
        );
        continue;
      }
      if (NORMALIZED_DISALLOWED_PII_KEYS.has(key.toLowerCase())) {
        findings.push(
          makeFinding(
            CustomerRelationshipErrorCode.DisallowedPiiField,
            CustomerRelationshipSeverity.Error,
            p,
            'Disallowed PII field rejected.',
          ),
        );
        continue;
      }
      const desc = Object.getOwnPropertyDescriptor(value, key);
      if (desc && (desc.get !== undefined || desc.set !== undefined)) {
        findings.push(
          makeFinding(
            CustomerRelationshipErrorCode.AccessorPropertyForbidden,
            CustomerRelationshipSeverity.Critical,
            p,
            'Getter/setter accessor property forbidden.',
          ),
        );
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
  findings: CustomerRelationshipFinding[],
): void {
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) {
      findings.push(
        makeFinding(
          CustomerRelationshipErrorCode.UnknownField,
          CustomerRelationshipSeverity.Error,
          `${path}.${key}`,
          `Unknown field "${key}" rejected.`,
        ),
      );
    }
  }
}

function validateNonClaims(
  raw: unknown,
  path: string,
  findings: CustomerRelationshipFinding[],
): void {
  if (!isPlainObject(raw)) {
    findings.push(
      makeFinding(
        CustomerRelationshipErrorCode.InvalidNonClaims,
        CustomerRelationshipSeverity.Critical,
        path,
        'nonClaims must be a plain object.',
      ),
    );
    return;
  }
  const allowed = new Set<string>(Object.keys(CUSTOMER_RELATIONSHIP_PROFILE_NON_CLAIMS));
  checkAllowedKeys(raw, allowed, path, findings);
  for (const [key, expected] of Object.entries(CUSTOMER_RELATIONSHIP_PROFILE_NON_CLAIMS) as Array<
    [keyof CustomerRelationshipProfileNonClaims, unknown]
  >) {
    if (raw[key] !== expected) {
      findings.push(
        makeFinding(
          CustomerRelationshipErrorCode.InvalidNonClaims,
          CustomerRelationshipSeverity.Critical,
          `${path}.${String(key)}`,
          `nonClaims.${String(key)} must equal ${JSON.stringify(expected)}.`,
        ),
      );
    }
  }
}

function validateProvenance(
  raw: unknown,
  path: string,
  findings: CustomerRelationshipFinding[],
): void {
  if (!isPlainObject(raw)) {
    findings.push(
      makeFinding(
        CustomerRelationshipErrorCode.InvalidProvenance,
        CustomerRelationshipSeverity.Error,
        path,
        'provenance must be a plain object.',
      ),
    );
    return;
  }
  checkAllowedKeys(raw, PROVENANCE_ALLOWED_KEYS, path, findings);
  if (
    !isNonEmptyString(raw.sourceSystem, MAX_CUST_TEXT_LENGTH) ||
    !isNonEmptyString(raw.sourceRefId, MAX_CUST_ID_LENGTH) ||
    !isNonEmptyString(raw.createdBy, MAX_CUST_ID_LENGTH) ||
    !isNonEmptyString(raw.updatedBy, MAX_CUST_ID_LENGTH)
  ) {
    findings.push(
      makeFinding(
        CustomerRelationshipErrorCode.InvalidProvenance,
        CustomerRelationshipSeverity.Error,
        path,
        'sourceSystem, sourceRefId, createdBy, and updatedBy are required.',
      ),
    );
  }
  if (!isIsoDateTime(raw.createdAtIso) || !isIsoDateTime(raw.updatedAtIso)) {
    findings.push(
      makeFinding(
        CustomerRelationshipErrorCode.InvalidProvenance,
        CustomerRelationshipSeverity.Error,
        path,
        'Invalid ISO timestamps in provenance.',
      ),
    );
  } else if (compareAscii(raw.updatedAtIso, raw.createdAtIso) < 0) {
    findings.push(
      makeFinding(
        CustomerRelationshipErrorCode.InvalidProvenance,
        CustomerRelationshipSeverity.Error,
        `${path}.updatedAtIso`,
        'Timestamp regression detected in provenance.',
      ),
    );
  }
  if (raw.isPersistedAuditRecord !== false) {
    findings.push(
      makeFinding(
        CustomerRelationshipErrorCode.InvalidProvenance,
        CustomerRelationshipSeverity.Critical,
        `${path}.isPersistedAuditRecord`,
        'Cannot claim persisted audit record.',
      ),
    );
  }
  if (typeof raw.isCallerSuppliedUntrusted !== 'boolean') {
    findings.push(
      makeFinding(
        CustomerRelationshipErrorCode.InvalidProvenance,
        CustomerRelationshipSeverity.Error,
        `${path}.isCallerSuppliedUntrusted`,
        'Must be boolean.',
      ),
    );
  }
}

// ---------------------------------------------------------------------------
// 1. Customer Segment Helper
// ---------------------------------------------------------------------------

export function isValidCustomerSegment(segment: string): segment is CustomerSegment {
  return SEGMENT_SET.has(segment);
}

// ---------------------------------------------------------------------------
// 2. Customer Relationship Profile Validator (`p5.6.v1`)
// ---------------------------------------------------------------------------

export function validateCustomerRelationshipProfile(
  input: unknown,
  options?: {
    readonly expectedTenantId?: TenantId;
    readonly partyRecord?: PartyIdentityRecord;
    readonly referenceTimeIso?: string;
  },
): CustomerRelationshipValidationResult<CustomerRelationshipProfileRecord> {
  const findings: CustomerRelationshipFinding[] = [];
  scanHostileInput(input, 'profile', findings);
  if (findings.some((f) => f.severity === CustomerRelationshipSeverity.Critical)) {
    return buildResult<CustomerRelationshipProfileRecord>(findings, null);
  }
  if (!isPlainObject(input)) {
    findings.push(
      makeFinding(
        CustomerRelationshipErrorCode.MalformedInput,
        CustomerRelationshipSeverity.Error,
        'profile',
        'Profile must be a plain object.',
      ),
    );
    return buildResult<CustomerRelationshipProfileRecord>(findings, null);
  }

  checkAllowedKeys(input, PROFILE_ALLOWED_KEYS, 'profile', findings);

  // Delegate core Customer relationship validation verbatim to P5.4
  const relRes = validateCustomerRelationshipRecord(input.relationship, {
    expectedTenantId: options?.expectedTenantId,
    partyRecord: options?.partyRecord,
  });
  if (!relRes.valid || !relRes.value) {
    for (const f of relRes.findings) {
      findings.push(
        makeFinding(
          f.code === 'REL_ARCH_TENANT_MISMATCH'
            ? CustomerRelationshipErrorCode.TenantMismatch
            : f.code === 'REL_ARCH_DISALLOWED_PII_FIELD'
              ? CustomerRelationshipErrorCode.DisallowedPiiField
              : f.code === 'REL_ARCH_POLICY_UNRESOLVED'
                ? CustomerRelationshipErrorCode.PolicyUnresolved
                : CustomerRelationshipErrorCode.MalformedInput,
          f.severity === 'CRITICAL'
            ? CustomerRelationshipSeverity.Critical
            : f.severity === 'WARNING'
              ? CustomerRelationshipSeverity.Warning
              : CustomerRelationshipSeverity.Error,
          `profile.${f.field}`,
          f.message,
        ),
      );
    }
  }

  if (options?.partyRecord) {
    const pRes = validatePartyIdentityRecord(options.partyRecord, {
      expectedTenantId: options.expectedTenantId ?? options.partyRecord.tenantId,
    });
    if (!pRes.valid) {
      findings.push(
        makeFinding(
          CustomerRelationshipErrorCode.PartyMismatch,
          CustomerRelationshipSeverity.Error,
          'partyRecord',
          'Canonical Party record failed p5.2.v1 validation.',
        ),
      );
    }
  }

  if (typeof input.segment !== 'string' || !SEGMENT_SET.has(input.segment)) {
    findings.push(
      makeFinding(
        CustomerRelationshipErrorCode.InvalidClassificationOrSegment,
        CustomerRelationshipSeverity.Error,
        'profile.segment',
        'Invalid CustomerSegment value.',
      ),
    );
  }

  // Metadata
  if (!isPlainObject(input.metadata)) {
    findings.push(
      makeFinding(
        CustomerRelationshipErrorCode.MalformedInput,
        CustomerRelationshipSeverity.Error,
        'profile.metadata',
        'metadata must be a plain object.',
      ),
    );
  } else {
    const m = input.metadata;
    checkAllowedKeys(m, METADATA_ALLOWED_KEYS, 'profile.metadata', findings);
    if (!isNonEmptyString(m.displayLabelEn, MAX_CUST_TEXT_LENGTH)) {
      findings.push(
        makeFinding(
          CustomerRelationshipErrorCode.TextLimitExceeded,
          CustomerRelationshipSeverity.Error,
          'profile.metadata.displayLabelEn',
          'Non-empty displayLabelEn within max length required.',
        ),
      );
    }
    if (m.displayLabelUr !== null && !isNonEmptyString(m.displayLabelUr, MAX_CUST_TEXT_LENGTH)) {
      findings.push(
        makeFinding(
          CustomerRelationshipErrorCode.TextLimitExceeded,
          CustomerRelationshipSeverity.Error,
          'profile.metadata.displayLabelUr',
          'displayLabelUr must be null or non-empty string within max length.',
        ),
      );
    }
    if (typeof m.textDirection !== 'string' || !TEXT_DIRECTIONS.has(m.textDirection)) {
      findings.push(
        makeFinding(
          CustomerRelationshipErrorCode.MalformedInput,
          CustomerRelationshipSeverity.Error,
          'profile.metadata.textDirection',
          'textDirection must be "ltr" or "rtl".',
        ),
      );
    }
    for (const refKey of ['territoryCodeRef', 'routeCodeRef', 'onboardingChannelRef'] as const) {
      if (m[refKey] !== null && (typeof m[refKey] !== 'string' || !SAFE_ID_PATTERN.test(m[refKey] as string))) {
        findings.push(
          makeFinding(
            CustomerRelationshipErrorCode.InvalidIdentifier,
            CustomerRelationshipSeverity.Error,
            `profile.metadata.${refKey}`,
            `Invalid ${refKey}.`,
          ),
        );
      }
    }
    if (
      m.isAutomatedSegmentation !== false ||
      m.isCreditTier !== false ||
      m.isPaymentRiskTier !== false
    ) {
      findings.push(
        makeFinding(
          CustomerRelationshipErrorCode.AuthorityBoundaryViolation,
          CustomerRelationshipSeverity.Critical,
          'profile.metadata',
          'Metadata cannot claim automated segmentation, credit tier, or payment risk tier.',
        ),
      );
    }
  }

  // Business Declarations (strictly unverified / non-inference)
  if (!Array.isArray(input.businessDeclarations)) {
    findings.push(
      makeFinding(
        CustomerRelationshipErrorCode.MalformedInput,
        CustomerRelationshipSeverity.Error,
        'profile.businessDeclarations',
        'businessDeclarations must be an array.',
      ),
    );
  } else if (input.businessDeclarations.length > MAX_CUST_DECLARATIONS) {
    findings.push(
      makeFinding(
        CustomerRelationshipErrorCode.CollectionLimitExceeded,
        CustomerRelationshipSeverity.Error,
        'profile.businessDeclarations',
        `businessDeclarations exceeds max (${MAX_CUST_DECLARATIONS}).`,
      ),
    );
  } else {
    input.businessDeclarations.forEach((rawDecl, idx) => {
      const p = `profile.businessDeclarations[${idx}]`;
      if (!isPlainObject(rawDecl)) {
        findings.push(
          makeFinding(CustomerRelationshipErrorCode.MalformedInput, CustomerRelationshipSeverity.Error, p, 'Expected plain object.'),
        );
        return;
      }
      checkAllowedKeys(rawDecl, DECLARATION_ALLOWED_KEYS, p, findings);
      if (typeof rawDecl.declarationId !== 'string' || !SAFE_ID_PATTERN.test(rawDecl.declarationId)) {
        findings.push(makeFinding(CustomerRelationshipErrorCode.InvalidIdentifier, CustomerRelationshipSeverity.Error, `${p}.declarationId`, 'Invalid declarationId.'));
      }
      if (typeof rawDecl.declarationType !== 'string' || !DECLARATION_TYPES.has(rawDecl.declarationType)) {
        findings.push(makeFinding(CustomerRelationshipErrorCode.MalformedInput, CustomerRelationshipSeverity.Error, `${p}.declarationType`, 'Invalid declarationType.'));
      }
      if (!isNonEmptyString(rawDecl.declaredValue, MAX_CUST_TEXT_LENGTH)) {
        findings.push(makeFinding(CustomerRelationshipErrorCode.TextLimitExceeded, CustomerRelationshipSeverity.Error, `${p}.declaredValue`, 'Invalid declaredValue.'));
      }
      if (typeof rawDecl.verificationState !== 'string' || !EVIDENCE_STATE_SET.has(rawDecl.verificationState)) {
        findings.push(makeFinding(CustomerRelationshipErrorCode.InvalidEvidenceState, CustomerRelationshipSeverity.Error, `${p}.verificationState`, 'Invalid PartyEvidenceVerificationState.'));
      } else if (rawDecl.verificationState === 'CONFLICTED') {
        findings.push(makeFinding(CustomerRelationshipErrorCode.EvidenceConflicted, CustomerRelationshipSeverity.Warning, `${p}.verificationState`, 'Declaration is conflicted and requires manual review.'));
      } else if (rawDecl.verificationState === 'EXPIRED') {
        findings.push(makeFinding(CustomerRelationshipErrorCode.EvidenceExpired, CustomerRelationshipSeverity.Warning, `${p}.verificationState`, 'Declaration is expired.'));
      }
      if (rawDecl.isExternalAuthorityVerified !== false || rawDecl.isIdentityInferenceSource !== false) {
        findings.push(makeFinding(CustomerRelationshipErrorCode.AuthorityBoundaryViolation, CustomerRelationshipSeverity.Critical, p, 'Declarations cannot claim external verification or identity inference.'));
      }
      validateProvenance(rawDecl.provenance, `${p}.provenance`, findings);
    });
  }

  // Evidence Entries (customer role-scoped)
  if (!Array.isArray(input.evidenceEntries)) {
    findings.push(
      makeFinding(
        CustomerRelationshipErrorCode.MalformedInput,
        CustomerRelationshipSeverity.Error,
        'profile.evidenceEntries',
        'evidenceEntries must be an array.',
      ),
    );
  } else if (input.evidenceEntries.length > MAX_CUST_EVIDENCE_ENTRIES) {
    findings.push(
      makeFinding(
        CustomerRelationshipErrorCode.CollectionLimitExceeded,
        CustomerRelationshipSeverity.Error,
        'profile.evidenceEntries',
        `evidenceEntries exceeds max (${MAX_CUST_EVIDENCE_ENTRIES}).`,
      ),
    );
  } else {
    input.evidenceEntries.forEach((rawEv, idx) => {
      const p = `profile.evidenceEntries[${idx}]`;
      if (!isPlainObject(rawEv)) {
        findings.push(makeFinding(CustomerRelationshipErrorCode.MalformedInput, CustomerRelationshipSeverity.Error, p, 'Expected plain object.'));
        return;
      }
      checkAllowedKeys(rawEv, EVIDENCE_ENTRY_ALLOWED_KEYS, p, findings);
      if (typeof rawEv.evidenceId !== 'string' || !SAFE_ID_PATTERN.test(rawEv.evidenceId)) {
        findings.push(makeFinding(CustomerRelationshipErrorCode.InvalidIdentifier, CustomerRelationshipSeverity.Error, `${p}.evidenceId`, 'Invalid evidenceId.'));
      }
      if (typeof rawEv.evidenceCategory !== 'string' || !EVIDENCE_CATEGORIES.has(rawEv.evidenceCategory)) {
        findings.push(makeFinding(CustomerRelationshipErrorCode.MalformedInput, CustomerRelationshipSeverity.Error, `${p}.evidenceCategory`, 'Invalid evidenceCategory.'));
      }
      if (rawEv.roleScope !== 'customer' || rawEv.isCrossRoleShared !== false) {
        findings.push(makeFinding(CustomerRelationshipErrorCode.CrossRoleEvidenceForbidden, CustomerRelationshipSeverity.Error, p, 'Evidence must be strictly customer-scoped and never cross-role shared.'));
      }
      if (rawEv.isExternalAuthorityVerified !== false) {
        findings.push(makeFinding(CustomerRelationshipErrorCode.AuthorityBoundaryViolation, CustomerRelationshipSeverity.Critical, `${p}.isExternalAuthorityVerified`, 'Cannot claim external authority verification.'));
      }
      if (typeof rawEv.verificationState !== 'string' || !EVIDENCE_STATE_SET.has(rawEv.verificationState)) {
        findings.push(makeFinding(CustomerRelationshipErrorCode.InvalidEvidenceState, CustomerRelationshipSeverity.Error, `${p}.verificationState`, 'Invalid verificationState.'));
      } else if (rawEv.verificationState === 'CONFLICTED') {
        findings.push(makeFinding(CustomerRelationshipErrorCode.EvidenceConflicted, CustomerRelationshipSeverity.Warning, `${p}.verificationState`, 'Customer evidence is conflicted.'));
      } else if (rawEv.verificationState === 'EXPIRED') {
        findings.push(makeFinding(CustomerRelationshipErrorCode.EvidenceExpired, CustomerRelationshipSeverity.Warning, `${p}.verificationState`, 'Customer evidence is expired.'));
      }
      if (!isIsoDateTime(rawEv.submittedAtIso)) {
        findings.push(makeFinding(CustomerRelationshipErrorCode.InvalidProvenance, CustomerRelationshipSeverity.Error, `${p}.submittedAtIso`, 'Invalid submittedAtIso.'));
      }
      if (rawEv.expiresAtIso !== null) {
        if (!isIsoDateTime(rawEv.expiresAtIso)) {
          findings.push(makeFinding(CustomerRelationshipErrorCode.InvalidProvenance, CustomerRelationshipSeverity.Error, `${p}.expiresAtIso`, 'Invalid expiresAtIso.'));
        } else if (
          options?.referenceTimeIso &&
          isIsoDateTime(options.referenceTimeIso) &&
          compareAscii(rawEv.expiresAtIso, options.referenceTimeIso) < 0
        ) {
          findings.push(makeFinding(CustomerRelationshipErrorCode.EvidenceExpired, CustomerRelationshipSeverity.Warning, `${p}.expiresAtIso`, 'Evidence is expired relative to referenceTimeIso.'));
        }
      }
    });
  }

  // Operational References (reference-only boundary)
  if (!isPlainObject(input.operationalRefs)) {
    findings.push(
      makeFinding(
        CustomerRelationshipErrorCode.MalformedInput,
        CustomerRelationshipSeverity.Error,
        'profile.operationalRefs',
        'operationalRefs must be a plain object.',
      ),
    );
  } else {
    const ops = input.operationalRefs;
    checkAllowedKeys(ops, OPERATIONAL_REF_ALLOWED_KEYS, 'profile.operationalRefs', findings);
    for (const listKey of OPERATIONAL_REF_LIST_KEYS) {
      const val = ops[listKey];
      if (!Array.isArray(val)) {
        findings.push(makeFinding(CustomerRelationshipErrorCode.MalformedInput, CustomerRelationshipSeverity.Error, `profile.operationalRefs.${listKey}`, `${listKey} must be an array.`));
      } else if (val.length > MAX_CUST_OPERATIONAL_REFS) {
        findings.push(makeFinding(CustomerRelationshipErrorCode.CollectionLimitExceeded, CustomerRelationshipSeverity.Error, `profile.operationalRefs.${listKey}`, `${listKey} exceeds max (${MAX_CUST_OPERATIONAL_REFS}).`));
      } else {
        val.forEach((ref, i) => {
          if (typeof ref !== 'string' || !SAFE_ID_PATTERN.test(ref)) {
            findings.push(makeFinding(CustomerRelationshipErrorCode.InvalidIdentifier, CustomerRelationshipSeverity.Error, `profile.operationalRefs.${listKey}[${i}]`, 'Invalid reference ID.'));
          }
        });
      }
    }
    if (typeof ops.completeness !== 'string' || !COMPLETENESS_SET.has(ops.completeness)) {
      findings.push(makeFinding(CustomerRelationshipErrorCode.InvalidCompletenessState, CustomerRelationshipSeverity.Error, 'profile.operationalRefs.completeness', 'Must be COMPLETE | PARTIAL | MISSING | UNAVAILABLE.'));
    }
    if (ops.verificationStatus !== 'UNVERIFIED_REFERENCE_ONLY') {
      findings.push(makeFinding(CustomerRelationshipErrorCode.AuthorityBoundaryViolation, CustomerRelationshipSeverity.Critical, 'profile.operationalRefs.verificationStatus', 'Operational references must remain UNVERIFIED_REFERENCE_ONLY.'));
    }
    if (
      ops.duplicatesSalesOrCreditAuthority !== false ||
      ops.duplicatesDeliveryOrStockAuthority !== false ||
      ops.isVerifiedByReferenceAlone !== false
    ) {
      findings.push(makeFinding(CustomerRelationshipErrorCode.AuthorityBoundaryViolation, CustomerRelationshipSeverity.Critical, 'profile.operationalRefs', 'Cannot claim sales/credit/delivery/stock authority or verification by reference alone.'));
    }
  }

  // Policy Inputs
  if (!Array.isArray(input.policyInputs)) {
    findings.push(
      makeFinding(
        CustomerRelationshipErrorCode.MalformedInput,
        CustomerRelationshipSeverity.Error,
        'profile.policyInputs',
        'policyInputs must be an array.',
      ),
    );
  } else {
    input.policyInputs.forEach((pol, idx) => {
      if (!validatePartyOwnerDecisionInput(pol, `profile.policyInputs[${idx}]`).valid) {
        findings.push(
          makeFinding(
            CustomerRelationshipErrorCode.PolicyUnresolved,
            CustomerRelationshipSeverity.Error,
            `profile.policyInputs[${idx}]`,
            'Invalid owner decision wrapper.',
          ),
        );
      }
    });
  }

  validateNonClaims(input.nonClaims, 'profile.nonClaims', findings);

  return buildResult(findings, input as unknown as CustomerRelationshipProfileRecord);
}

// ---------------------------------------------------------------------------
// 3. Local Caller-Supplied Uniqueness Check (NOT Database Uniqueness)
// ---------------------------------------------------------------------------

export function validateCustomerRelationshipUniqueness(
  input: CustomerRelationshipUniquenessCheckInput,
): CustomerRelationshipUniquenessResult {
  const findings: CustomerRelationshipFinding[] = [];
  const conflicts: CustomerRelationshipId[] = [];
  const { tenantId, candidate, existingRelationships } = input;

  if (candidate.tenantId !== tenantId) {
    findings.push(
      makeFinding(
        CustomerRelationshipErrorCode.TenantMismatch,
        CustomerRelationshipSeverity.Critical,
        'candidate.tenantId',
        'Candidate relationship tenant does not match requested tenantId.',
      ),
    );
  }

  for (const existing of existingRelationships) {
    if (existing.customerRelationshipId === candidate.customerRelationshipId) {
      conflicts.push(existing.customerRelationshipId);
      findings.push(
        makeFinding(
          CustomerRelationshipErrorCode.CustomerIdentityConflict,
          CustomerRelationshipSeverity.Error,
          'candidate.customerRelationshipId',
          'Duplicate customerRelationshipId within caller-supplied scope.',
        ),
      );
      continue;
    }
    if (existing.tenantId !== tenantId) {
      continue;
    }
    if (existing.lifecycleStatus === 'archived' || candidate.lifecycleStatus === 'archived') {
      continue;
    }
    if (existing.customerId === candidate.customerId) {
      conflicts.push(existing.customerRelationshipId);
      findings.push(
        makeFinding(
          CustomerRelationshipErrorCode.CustomerIdentityConflict,
          CustomerRelationshipSeverity.Error,
          'candidate.customerId',
          'Active CustomerId is already bound to another CustomerRelationship in caller-supplied scope.',
        ),
      );
    }
  }

  return Object.freeze({
    valid: findings.length === 0,
    uniquenessScope: 'LOCAL_CALLER_SUPPLIED_ONLY',
    isDatabaseUnique: false,
    conflictingRelationshipIds: Object.freeze(conflicts),
    findings: Object.freeze(findings),
  });
}

// ---------------------------------------------------------------------------
// 4. Profile-Aware Lifecycle Transition Validator (Delegates to P5.4 Verbatim)
// ---------------------------------------------------------------------------

export function validateCustomerRelationshipProfileTransition(
  request: CustomerRelationshipProfileTransitionRequest,
): CustomerRelationshipValidationResult<CustomerRelationshipProfileTransitionOutcome> {
  const findings: CustomerRelationshipFinding[] = [];
  const { currentProfile, transitionRequest, siblingSupplierRelationship } = request;
  const partyBefore = transitionRequest.partyRecord.lifecycleStatus;
  const supplierBefore = siblingSupplierRelationship?.lifecycleStatus ?? null;

  const profileRes = validateCustomerRelationshipProfile(currentProfile, {
    expectedTenantId: transitionRequest.currentRecord.tenantId,
    partyRecord: transitionRequest.partyRecord,
    referenceTimeIso: transitionRequest.referenceTimeIso,
  });
  findings.push(...profileRes.findings);

  // Verify the wrapped P5.4 record matches the transition request target record
  if (
    currentProfile.relationship.customerRelationshipId !==
      transitionRequest.currentRecord.customerRelationshipId ||
    currentProfile.relationship.partyId !== transitionRequest.currentRecord.partyId ||
    currentProfile.relationship.customerId !== transitionRequest.currentRecord.customerId
  ) {
    findings.push(
      makeFinding(
        CustomerRelationshipErrorCode.PartyMismatch,
        CustomerRelationshipSeverity.Critical,
        'transitionRequest.currentRecord',
        'Profile relationship identity does not match transition request record.',
      ),
    );
  }

  // Sibling Supplier tenant/party consistency check (never mutated)
  if (siblingSupplierRelationship) {
    if (siblingSupplierRelationship.tenantId !== currentProfile.relationship.tenantId) {
      findings.push(
        makeFinding(
          CustomerRelationshipErrorCode.TenantMismatch,
          CustomerRelationshipSeverity.Critical,
          'siblingSupplierRelationship.tenantId',
          'Sibling Supplier relationship belongs to a different tenant.',
        ),
      );
    }
    if (siblingSupplierRelationship.partyId !== currentProfile.relationship.partyId) {
      findings.push(
        makeFinding(
          CustomerRelationshipErrorCode.PartyMismatch,
          CustomerRelationshipSeverity.Error,
          'siblingSupplierRelationship.partyId',
          'Sibling Supplier relationship belongs to a different Party.',
        ),
      );
    }
  }

  // Guard against conflicted or expired customer evidence blocking activation
  if (transitionRequest.targetStatus === 'active') {
    for (const ev of currentProfile.evidenceEntries) {
      if (ev.verificationState === 'CONFLICTED') {
        findings.push(
          makeFinding(
            CustomerRelationshipErrorCode.EvidenceConflicted,
            CustomerRelationshipSeverity.Error,
            'currentProfile.evidenceEntries',
            'Cannot activate Customer while supporting evidence is CONFLICTED.',
          ),
        );
        break;
      }
      if (
        ev.verificationState === 'EXPIRED' ||
        (ev.expiresAtIso !== null &&
          transitionRequest.referenceTimeIso !== undefined &&
          isIsoDateTime(transitionRequest.referenceTimeIso) &&
          compareAscii(ev.expiresAtIso, transitionRequest.referenceTimeIso) < 0)
      ) {
        findings.push(
          makeFinding(
            CustomerRelationshipErrorCode.EvidenceExpired,
            CustomerRelationshipSeverity.Error,
            'currentProfile.evidenceEntries',
            'Cannot activate Customer with EXPIRED supporting evidence.',
          ),
        );
        break;
      }
    }
  }

  // Enforce strict approval subjectType for Customer lifecycle approvals
  if (
    transitionRequest.approvalEvidence !== null &&
    transitionRequest.approvalEvidence.subjectType !== 'customer_relationship_lifecycle'
  ) {
    findings.push(
      makeFinding(
        CustomerRelationshipErrorCode.ApprovalSubjectMismatch,
        CustomerRelationshipSeverity.Error,
        'transitionRequest.approvalEvidence.subjectType',
        'Customer lifecycle approvals must use subjectType "customer_relationship_lifecycle".',
      ),
    );
  }

  // Delegate exact 7-state / 12-edge lifecycle validation to P5.4 verbatim
  const txRes = validateCustomerRelationshipTransition(
    request.partyHoldEvidenceOverride !== undefined
      ? { ...transitionRequest, partyHoldEvidence: request.partyHoldEvidenceOverride }
      : transitionRequest,
  );
  if (!txRes.valid || !txRes.value) {
    for (const f of txRes.findings) {
      findings.push(
        makeFinding(
          CustomerRelationshipErrorCode.LifecycleTransitionRejected,
          f.severity === 'CRITICAL'
            ? CustomerRelationshipSeverity.Critical
            : f.severity === 'WARNING'
              ? CustomerRelationshipSeverity.Warning
              : CustomerRelationshipSeverity.Error,
          f.field,
          `[P5.4] ${f.message}`,
        ),
      );
    }
    return buildResult<CustomerRelationshipProfileTransitionOutcome>(findings, null);
  }

  const outcome: CustomerRelationshipProfileTransitionOutcome = Object.freeze({
    event: txRes.value,
    supplierRelationshipMutated: false,
    partyStatusMutated: false,
    siblingSupplierStatusBefore: supplierBefore,
    siblingSupplierStatusAfter: siblingSupplierRelationship?.lifecycleStatus ?? null,
    partyLifecycleStatusBefore: partyBefore,
    partyLifecycleStatusAfter: transitionRequest.partyRecord.lifecycleStatus,
    isDurableIdempotency: false,
    isPersistedAuditRecord: false,
    isRuntimeAuthorizationEnforced: false,
  });

  return buildResult(findings, outcome);
}
