/**
 * DISTROVA — P5 Original Session 17: Security, Privacy, Audit Envelope & Redaction Validators.
 *
 * Schema Version: `p5.security-privacy.v1`
 *
 * PURE, DETERMINISTIC, DATABASE-AGNOSTIC, BROWSER-SAFE:
 * - Zero `node:*`, zero `fs`, zero `process.env`, zero `Date.now`, zero `new Date`,
 *   zero `Math.random`, zero `.localeCompare`, zero `fetch`, zero hidden mutable state.
 * - Zero mutation of caller inputs or shared contract objects.
 * - Reuses `evaluateGovernanceGuard` (`./security.ts`), P5.13
 *   `computeCanonicalPayloadSha256Hex` (`P5R-F12`), and P5.2/P4.3/P5.4
 *   canonical provisional permission constants verbatim.
 * - Preserves `rolePermissionMatrixVerified: false`, `isAuthorizationEnforced: false`,
 *   `isPersistedAuditRecord: false`, `auditPersistenceRequired: true` fail-closed
 *   contract semantics, and `AiAuthorityLevel.None` (`NO_AI`).
 */

import { AiAuthorityLevel, DomainId } from './constants.ts';
import { computeCanonicalPayloadSha256Hex } from './partyRelationshipHistoryValidators.ts';
import {
  CONTROL_RELIABILITY_MANIFEST,
  CORE_DISTRIBUTION_MANIFEST,
  CUSTOMER_PROVISIONAL_PERMISSIONS,
  DIGITAL_OPERATIONS_MANIFEST,
  DISALLOWED_PARTY_PII_FIELDS,
  MAX_SECURITY_COLLECTION_SIZE,
  MAX_SECURITY_ID_LENGTH,
  MAX_SECURITY_NESTING_DEPTH,
  MAX_SECURITY_SCANNED_NODES,
  MAX_SECURITY_TEXT_LENGTH,
  PARTY_PROVISIONAL_PERMISSIONS,
  PARTY_SECURITY_AUDIT_CONTRACT_VERSION,
  PARTY_SECURITY_AUDIT_NON_CLAIMS,
  PartySecurityAuditErrorCode,
  SUPPLIER_PROVISIONAL_PERMISSIONS,
  type PartyAuditEventAssessment,
  type PartyAuditEventValidationInput,
  type PartyAuditOutcome,
  type PartyAuditScope,
  type PartyProvisionalActionVerb,
  type PartySecurityAuditFinding,
  type PartySecurityAuditResult,
  type PrivacyBoundarySweepOptions,
  type PrivacyBoundarySweepReport,
  type ProvisionalActionRule,
  type ProvisionalRbacEvaluationInput,
  type ProvisionalRbacEvaluationResult,
  type RedactionOptions,
  type RedactionProjectionResult,
} from './partySecurityAuditContracts.ts';
import { ActorKind, evaluateGovernanceGuard } from './security.ts';

// ---------------------------------------------------------------------------
// Constants, Patterns & Normalized Key Sets
// ---------------------------------------------------------------------------

const SAFE_ID_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/;
const SHA256_HEX_PATTERN = /^[0-9a-f]{64}$/;
const ISO_UTC_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;

const FORBIDDEN_PROTO_KEYS: ReadonlySet<string> = new Set([
  '__proto__',
  'constructor',
  'prototype',
]);

// Case-insensitive normalization fixes case-sensitivity gaps found in sweep
const NORMALIZED_DISALLOWED_PII_KEYS: ReadonlySet<string> = new Set(
  Array.from(DISALLOWED_PARTY_PII_FIELDS, (k) => k.toLowerCase()),
);

const SENSITIVE_TAX_CONTACT_SECRET_KEYS: ReadonlySet<string> = new Set([
  'ntn',
  'ntnnumber',
  'ntn_declared',
  'strn',
  'strnnumber',
  'strn_declared',
  'taxid',
  'taxnumber',
  'taxreg',
  'companyreg',
  'companyregdeclared',
  'phone',
  'phonenumber',
  'mobile',
  'mobilenumber',
  'cell',
  'whatsapp',
  'email',
  'emailaddress',
  'password',
  'passcode',
  'secret',
  'apikey',
  'accesstoken',
  'refreshtoken',
  'authorization',
  'bearer',
  'token',
  'rawexternalcode',
  'rawfields',
  'referencekey',
  'bankaccount',
  'iban',
]);

const PRICE_SENSITIVE_KEYS: ReadonlySet<string> = new Set([
  'unitprice',
  'unitpricepaisa',
  'costprice',
  'costpricepaisa',
  'creditlimit',
  'creditlimitpkr',
  'margin',
  'grossmargin',
  'discountrate',
  'supplierprice',
  'invoiceamountpaisa',
]);

const VALID_AUDIT_SCOPES: ReadonlySet<PartyAuditScope> = new Set([
  'party',
  'supplier_relationship',
  'customer_relationship',
  'contact',
  'outlet',
  'duplicate_governance',
  'commercial_profile',
  'import_offline',
  'security_control',
]);

const VALID_AUDIT_OUTCOMES: ReadonlySet<PartyAuditOutcome> = new Set([
  'ALLOWED_CONTRACT_ONLY',
  'DENIED_FAIL_CLOSED',
  'QUARANTINED',
  'ESCALATED_MANUAL_REVIEW',
]);

const VALID_NO_AI_DOMAINS: ReadonlySet<string> = new Set([
  DomainId.CoreDistribution,
  DomainId.DigitalOperations,
  DomainId.ControlReliability,
]);

// Inline pattern matchers (deterministic, bounded, linear-friendly)
const CNIC_PATTERN = /\b\d{5}-\d{7}-\d\b/g;
const EMAIL_PATTERN = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const BEARER_PATTERN = /\bBearer\s+[A-Za-z0-9._~+/-]{4,}=*/gi;
const NTN_PATTERN = /\b\d{7}-\d\b/g;
const LABELED_SECRET_PATTERN =
  /\b(ntn|strn|tax[_\s-]?id|cnic|ssn|passport|pin|password|secret|token|phone|mobile|whatsapp)\s*[:=]\s*["']?([^"',;\s}]{3,})["']?/gi;
const EXTERNAL_REF_MESSAGE_PATTERN = /\b(External reference)\s+"([^"]{2,})"/gi;
const PHONE_CANDIDATE_PATTERN = /(?<![A-Za-z0-9])(?:\+?\d{1,3}[\s.-])?(?:\(?\d{2,4}\)?[\s.-]){1,3}\d{3,7}(?![A-Za-z0-9])/g;
const ISO_DATE_PREFIX_PATTERN = /^\d{4}-\d{2}-\d{2}/;

// ---------------------------------------------------------------------------
// Consolidated Provisional RBAC Matrix (`rolePermissionMatrixVerified: false`)
// Reuses ONLY canonical P5.2, P4.3, and P5.4 provisional permission codes.
// Zero role-to-permission assignments invented (`OD-10` / `P5-OD-01`).
// ---------------------------------------------------------------------------

export const PARTY_PROVISIONAL_ACTION_RULES: Readonly<
  Record<PartyProvisionalActionVerb, ProvisionalActionRule>
> = Object.freeze({
  // Party core (`CoreDistribution`, NO_AI)
  'party.read': {
    verb: 'party.read',
    domain: DomainId.CoreDistribution,
    namespace: 'party',
    requiredPermission: PARTY_PROVISIONAL_PERMISSIONS.READ,
    isStateMutating: false,
    requiresSegregationOfDuties: false,
    auditPersistenceRequired: false,
    aiAllowed: false,
  },
  'party.write': {
    verb: 'party.write',
    domain: DomainId.CoreDistribution,
    namespace: 'party',
    requiredPermission: PARTY_PROVISIONAL_PERMISSIONS.WRITE,
    isStateMutating: true,
    requiresSegregationOfDuties: false,
    auditPersistenceRequired: true,
    aiAllowed: false,
  },
  'party.review': {
    verb: 'party.review',
    domain: DomainId.CoreDistribution,
    namespace: 'party',
    requiredPermission: PARTY_PROVISIONAL_PERMISSIONS.REVIEW,
    isStateMutating: true,
    requiresSegregationOfDuties: false,
    auditPersistenceRequired: true,
    aiAllowed: false,
  },
  'party.activate': {
    verb: 'party.activate',
    domain: DomainId.CoreDistribution,
    namespace: 'party',
    requiredPermission: PARTY_PROVISIONAL_PERMISSIONS.ACTIVATE,
    isStateMutating: true,
    requiresSegregationOfDuties: true,
    auditPersistenceRequired: true,
    aiAllowed: false,
  },
  'party.hold': {
    verb: 'party.hold',
    domain: DomainId.CoreDistribution,
    namespace: 'party',
    requiredPermission: PARTY_PROVISIONAL_PERMISSIONS.HOLD,
    isStateMutating: true,
    requiresSegregationOfDuties: false,
    auditPersistenceRequired: true,
    aiAllowed: false,
  },
  'party.release_hold': {
    verb: 'party.release_hold',
    domain: DomainId.CoreDistribution,
    namespace: 'party',
    requiredPermission: PARTY_PROVISIONAL_PERMISSIONS.RELEASE_HOLD,
    isStateMutating: true,
    requiresSegregationOfDuties: true,
    auditPersistenceRequired: true,
    aiAllowed: false,
  },
  'party.verification_approve': {
    verb: 'party.verification_approve',
    domain: DomainId.CoreDistribution,
    namespace: 'party',
    requiredPermission: PARTY_PROVISIONAL_PERMISSIONS.VERIFICATION_APPROVE,
    isStateMutating: true,
    requiresSegregationOfDuties: true,
    auditPersistenceRequired: true,
    aiAllowed: false,
  },
  'party.merge_propose': {
    verb: 'party.merge_propose',
    domain: DomainId.CoreDistribution,
    namespace: 'party',
    requiredPermission: PARTY_PROVISIONAL_PERMISSIONS.MERGE_PROPOSE,
    isStateMutating: true,
    requiresSegregationOfDuties: false,
    auditPersistenceRequired: true,
    aiAllowed: false,
  },
  'party.merge_approve': {
    verb: 'party.merge_approve',
    domain: DomainId.CoreDistribution,
    namespace: 'party',
    requiredPermission: PARTY_PROVISIONAL_PERMISSIONS.MERGE_APPROVE,
    isStateMutating: true,
    requiresSegregationOfDuties: true,
    auditPersistenceRequired: true,
    aiAllowed: false,
  },
  'party.split_propose': {
    verb: 'party.split_propose',
    domain: DomainId.CoreDistribution,
    namespace: 'party',
    requiredPermission: PARTY_PROVISIONAL_PERMISSIONS.SPLIT_PROPOSE,
    isStateMutating: true,
    requiresSegregationOfDuties: false,
    auditPersistenceRequired: true,
    aiAllowed: false,
  },
  'party.split_approve': {
    verb: 'party.split_approve',
    domain: DomainId.CoreDistribution,
    namespace: 'party',
    requiredPermission: PARTY_PROVISIONAL_PERMISSIONS.SPLIT_APPROVE,
    isStateMutating: true,
    requiresSegregationOfDuties: true,
    auditPersistenceRequired: true,
    aiAllowed: false,
  },
  'party.archive': {
    verb: 'party.archive',
    domain: DomainId.CoreDistribution,
    namespace: 'party',
    requiredPermission: PARTY_PROVISIONAL_PERMISSIONS.ARCHIVE,
    isStateMutating: true,
    requiresSegregationOfDuties: true,
    auditPersistenceRequired: true,
    aiAllowed: false,
  },

  // Supplier relationship (`CoreDistribution`, reuses P4.3 verbatim)
  'supplier.read': {
    verb: 'supplier.read',
    domain: DomainId.CoreDistribution,
    namespace: 'supplier',
    requiredPermission: SUPPLIER_PROVISIONAL_PERMISSIONS.READ,
    isStateMutating: false,
    requiresSegregationOfDuties: false,
    auditPersistenceRequired: false,
    aiAllowed: false,
  },
  'supplier.write': {
    verb: 'supplier.write',
    domain: DomainId.CoreDistribution,
    namespace: 'supplier',
    requiredPermission: SUPPLIER_PROVISIONAL_PERMISSIONS.WRITE,
    isStateMutating: true,
    requiresSegregationOfDuties: false,
    auditPersistenceRequired: true,
    aiAllowed: false,
  },
  'supplier.review': {
    verb: 'supplier.review',
    domain: DomainId.CoreDistribution,
    namespace: 'supplier',
    requiredPermission: SUPPLIER_PROVISIONAL_PERMISSIONS.REVIEW,
    isStateMutating: true,
    requiresSegregationOfDuties: false,
    auditPersistenceRequired: true,
    aiAllowed: false,
  },
  'supplier.activate': {
    verb: 'supplier.activate',
    domain: DomainId.CoreDistribution,
    namespace: 'supplier',
    requiredPermission: SUPPLIER_PROVISIONAL_PERMISSIONS.ACTIVATE,
    isStateMutating: true,
    requiresSegregationOfDuties: true,
    auditPersistenceRequired: true,
    aiAllowed: false,
  },
  'supplier.suspend': {
    verb: 'supplier.suspend',
    domain: DomainId.CoreDistribution,
    namespace: 'supplier',
    requiredPermission: SUPPLIER_PROVISIONAL_PERMISSIONS.SUSPEND,
    isStateMutating: true,
    requiresSegregationOfDuties: false,
    auditPersistenceRequired: true,
    aiAllowed: false,
  },
  'supplier.block': {
    verb: 'supplier.block',
    domain: DomainId.CoreDistribution,
    namespace: 'supplier',
    requiredPermission: SUPPLIER_PROVISIONAL_PERMISSIONS.BLOCK,
    isStateMutating: true,
    requiresSegregationOfDuties: true,
    auditPersistenceRequired: true,
    aiAllowed: false,
  },
  'supplier.archive': {
    verb: 'supplier.archive',
    domain: DomainId.CoreDistribution,
    namespace: 'supplier',
    requiredPermission: SUPPLIER_PROVISIONAL_PERMISSIONS.ARCHIVE,
    isStateMutating: true,
    requiresSegregationOfDuties: true,
    auditPersistenceRequired: true,
    aiAllowed: false,
  },
  'supplier.prefer': {
    verb: 'supplier.prefer',
    domain: DomainId.CoreDistribution,
    namespace: 'supplier',
    requiredPermission: SUPPLIER_PROVISIONAL_PERMISSIONS.PREFER,
    isStateMutating: true,
    requiresSegregationOfDuties: true,
    auditPersistenceRequired: true,
    aiAllowed: false,
  },

  // Customer relationship (`CoreDistribution`, reuses P5.4 verbatim)
  'customer.read': {
    verb: 'customer.read',
    domain: DomainId.CoreDistribution,
    namespace: 'customer',
    requiredPermission: CUSTOMER_PROVISIONAL_PERMISSIONS.READ,
    isStateMutating: false,
    requiresSegregationOfDuties: false,
    auditPersistenceRequired: false,
    aiAllowed: false,
  },
  'customer.write': {
    verb: 'customer.write',
    domain: DomainId.CoreDistribution,
    namespace: 'customer',
    requiredPermission: CUSTOMER_PROVISIONAL_PERMISSIONS.WRITE,
    isStateMutating: true,
    requiresSegregationOfDuties: false,
    auditPersistenceRequired: true,
    aiAllowed: false,
  },
  'customer.review': {
    verb: 'customer.review',
    domain: DomainId.CoreDistribution,
    namespace: 'customer',
    requiredPermission: CUSTOMER_PROVISIONAL_PERMISSIONS.REVIEW,
    isStateMutating: true,
    requiresSegregationOfDuties: false,
    auditPersistenceRequired: true,
    aiAllowed: false,
  },
  'customer.activate': {
    verb: 'customer.activate',
    domain: DomainId.CoreDistribution,
    namespace: 'customer',
    requiredPermission: CUSTOMER_PROVISIONAL_PERMISSIONS.ACTIVATE,
    isStateMutating: true,
    requiresSegregationOfDuties: true,
    auditPersistenceRequired: true,
    aiAllowed: false,
  },
  'customer.suspend': {
    verb: 'customer.suspend',
    domain: DomainId.CoreDistribution,
    namespace: 'customer',
    requiredPermission: CUSTOMER_PROVISIONAL_PERMISSIONS.SUSPEND,
    isStateMutating: true,
    requiresSegregationOfDuties: false,
    auditPersistenceRequired: true,
    aiAllowed: false,
  },
  'customer.block': {
    verb: 'customer.block',
    domain: DomainId.CoreDistribution,
    namespace: 'customer',
    requiredPermission: CUSTOMER_PROVISIONAL_PERMISSIONS.BLOCK,
    isStateMutating: true,
    requiresSegregationOfDuties: true,
    auditPersistenceRequired: true,
    aiAllowed: false,
  },
  'customer.archive': {
    verb: 'customer.archive',
    domain: DomainId.CoreDistribution,
    namespace: 'customer',
    requiredPermission: CUSTOMER_PROVISIONAL_PERMISSIONS.ARCHIVE,
    isStateMutating: true,
    requiresSegregationOfDuties: true,
    auditPersistenceRequired: true,
    aiAllowed: false,
  },

  // Import & Offline sync (`DigitalOperations`, NO_AI; reuses P5.16 permissions)
  'import.preview': {
    verb: 'import.preview',
    domain: DomainId.DigitalOperations,
    namespace: 'import',
    requiredPermission: PARTY_PROVISIONAL_PERMISSIONS.READ,
    isStateMutating: false,
    requiresSegregationOfDuties: false,
    auditPersistenceRequired: false,
    aiAllowed: false,
  },
  'import.stage': {
    verb: 'import.stage',
    domain: DomainId.DigitalOperations,
    namespace: 'import',
    requiredPermission: PARTY_PROVISIONAL_PERMISSIONS.WRITE,
    isStateMutating: true,
    requiresSegregationOfDuties: false,
    auditPersistenceRequired: true,
    aiAllowed: false,
  },
  'import.commit': {
    verb: 'import.commit',
    domain: DomainId.DigitalOperations,
    namespace: 'import',
    requiredPermission: PARTY_PROVISIONAL_PERMISSIONS.WRITE,
    isStateMutating: true,
    requiresSegregationOfDuties: true,
    auditPersistenceRequired: true,
    aiAllowed: false,
  },

  // Security & Audit control (`ControlReliability`, NO_AI; reuses P5.2 provisional codes)
  'audit.read': {
    verb: 'audit.read',
    domain: DomainId.ControlReliability,
    namespace: 'audit',
    requiredPermission: PARTY_PROVISIONAL_PERMISSIONS.REVIEW,
    isStateMutating: false,
    requiresSegregationOfDuties: false,
    auditPersistenceRequired: false,
    aiAllowed: false,
  },
  'audit.emit_contract': {
    verb: 'audit.emit_contract',
    domain: DomainId.ControlReliability,
    namespace: 'audit',
    requiredPermission: PARTY_PROVISIONAL_PERMISSIONS.WRITE,
    isStateMutating: true,
    requiresSegregationOfDuties: false,
    auditPersistenceRequired: true,
    aiAllowed: false,
  },
});

const NAMESPACE_PREFIXES: Readonly<Record<ProvisionalActionRule['namespace'], string>> =
  Object.freeze({
    party: `${DomainId.CoreDistribution}:party:`,
    supplier: `${DomainId.CoreDistribution}:procurement:supplier:`,
    customer: `${DomainId.CoreDistribution}:customer:`,
    import: `${DomainId.CoreDistribution}:party:`,
    audit: `${DomainId.CoreDistribution}:party:`,
  });

// ---------------------------------------------------------------------------
// Pure Internal Helpers
// ---------------------------------------------------------------------------

function makeFinding(
  code: PartySecurityAuditErrorCode,
  severity: PartySecurityAuditFinding['severity'],
  field: string,
  message: string,
): PartySecurityAuditFinding {
  return Object.freeze({ code, severity, field, message });
}

function hasBlocking(findings: readonly PartySecurityAuditFinding[]): boolean {
  return findings.some((f) => f.severity === 'ERROR' || f.severity === 'CRITICAL');
}

function isPlainObject(value: unknown): boolean {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function hasOwnAccessor(obj: unknown, keys: readonly string[]): boolean {
  if (!isPlainObject(obj)) {
    return false;
  }
  const rec = obj as Record<string, unknown>;
  for (let i = 0; i < keys.length; i += 1) {
    const desc = Object.getOwnPropertyDescriptor(rec, keys[i]);
    if (desc && (typeof desc.get === 'function' || typeof desc.set === 'function')) {
      return true;
    }
  }
  return false;
}

function isSafeId(value: unknown, maxLen: number = MAX_SECURITY_ID_LENGTH): value is string {
  return typeof value === 'string' && value.length >= 1 && value.length <= maxLen && SAFE_ID_PATTERN.test(value);
}

function isValidIsoUtc(value: unknown): value is string {
  return typeof value === 'string' && ISO_UTC_PATTERN.test(value);
}

function isValidSha256Hex(value: unknown): value is string {
  return typeof value === 'string' && SHA256_HEX_PATTERN.test(value);
}

function defineSafeProp<T>(target: Record<string, T>, key: string, value: T): void {
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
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
  const keys = Object.getOwnPropertyNames(value);
  for (let i = 0; i < keys.length; i += 1) {
    const desc = Object.getOwnPropertyDescriptor(value, keys[i]);
    if (desc && 'value' in desc) {
      deepFreeze(desc.value, seen);
    }
  }
  return Object.freeze(value);
}

function okResult<TValue>(
  value: TValue,
  findings: readonly PartySecurityAuditFinding[] = [],
): PartySecurityAuditResult<TValue> {
  return deepFreeze({
    valid: true,
    value,
    findings: [...findings],
    contractVersion: PARTY_SECURITY_AUDIT_CONTRACT_VERSION,
    nonClaims: PARTY_SECURITY_AUDIT_NON_CLAIMS,
  });
}

function failResult<TValue>(
  findings: readonly PartySecurityAuditFinding[],
): PartySecurityAuditResult<TValue> {
  return deepFreeze({
    valid: false,
    value: null,
    findings: [...findings],
    contractVersion: PARTY_SECURITY_AUDIT_CONTRACT_VERSION,
    nonClaims: PARTY_SECURITY_AUDIT_NON_CLAIMS,
  });
}

function countDigits(s: string): number {
  let n = 0;
  for (let i = 0; i < s.length; i += 1) {
    const c = s.charCodeAt(i);
    if (c >= 48 && c <= 57) n += 1;
  }
  return n;
}

function scrubText(
  input: string,
  foreignIds: readonly string[],
  literalSecrets: readonly string[],
): {
  readonly text: string;
  readonly patternCount: number;
  readonly foreignRefCount: number;
} {
  let text = input;
  let patternCount = 0;
  let foreignRefCount = 0;

  // 1. Scrub explicit foreign tenant/party/record IDs first (exact, deterministic)
  for (let i = 0; i < foreignIds.length; i += 1) {
    const fid = foreignIds[i];
    if (typeof fid === 'string' && fid.length >= 2 && text.includes(fid)) {
      const parts = text.split(fid);
      foreignRefCount += parts.length - 1;
      text = parts.join('[REDACTED_FOREIGN_REF]');
    }
  }

  // 2. Scrub explicit caller-provided raw sensitive literals
  for (let i = 0; i < literalSecrets.length; i += 1) {
    const secret = literalSecrets[i];
    if (typeof secret === 'string' && secret.length >= 2 && text.includes(secret)) {
      const parts = text.split(secret);
      patternCount += parts.length - 1;
      text = parts.join('[REDACTED_VALUE]');
    }
  }

  // 3. Bearer tokens
  text = text.replace(BEARER_PATTERN, () => {
    patternCount += 1;
    return 'Bearer [REDACTED_TOKEN]';
  });

  // 4. Labeled tax/ID/secret/contact fields & quoted external references in messages (idempotent)
  text = text.replace(LABELED_SECRET_PATTERN, (full, label: string, val: string) => {
    if (val.startsWith('[REDACTED')) {
      return full;
    }
    patternCount += 1;
    return `${label}=[REDACTED]`;
  });
  text = text.replace(EXTERNAL_REF_MESSAGE_PATTERN, (full, label: string, val: string) => {
    if (val.startsWith('[REDACTED')) {
      return full;
    }
    patternCount += 1;
    return `${label} "[REDACTED_EXTERNAL_REF]"`;
  });

  // 5. Pakistani CNIC (#####-#######-#)
  text = text.replace(CNIC_PATTERN, () => {
    patternCount += 1;
    return '[REDACTED_CNIC]';
  });

  // 6. Email addresses
  text = text.replace(EMAIL_PATTERN, () => {
    patternCount += 1;
    return '[REDACTED_EMAIL]';
  });

  // 7. NTN format (#######-#)
  text = text.replace(NTN_PATTERN, () => {
    patternCount += 1;
    return '[REDACTED_TAX_ID]';
  });

  // 8. Phone number candidates (skip ISO dates & short digit runs)
  text = text.replace(PHONE_CANDIDATE_PATTERN, (match) => {
    if (ISO_DATE_PREFIX_PATTERN.test(match)) {
      return match;
    }
    const digits = countDigits(match);
    if (digits < 10 || digits > 15) {
      return match;
    }
    patternCount += 1;
    return '[REDACTED_PHONE]';
  });

  return { text, patternCount, foreignRefCount };
}

function validateNonClaims(
  nonClaims: unknown,
  field: string,
  findings: PartySecurityAuditFinding[],
): void {
  if (!isPlainObject(nonClaims)) {
    findings.push(
      makeFinding(
        PartySecurityAuditErrorCode.InvalidNonClaims,
        'CRITICAL',
        field,
        'nonClaims plain object is required.',
      ),
    );
    return;
  }
  const nc = nonClaims as Record<string, unknown>;
  const expected = PARTY_SECURITY_AUDIT_NON_CLAIMS as unknown as Record<string, unknown>;
  const keys = Object.keys(expected);
  for (let i = 0; i < keys.length; i += 1) {
    const key = keys[i];
    if (key === 'inheritedBlockers') {
      const actualArr = nc[key];
      const expectedArr = expected[key] as readonly string[];
      if (
        !Array.isArray(actualArr) ||
        actualArr.length !== expectedArr.length ||
        expectedArr.some((item, idx) => actualArr[idx] !== item)
      ) {
        findings.push(
          makeFinding(
            PartySecurityAuditErrorCode.InvalidNonClaims,
            'CRITICAL',
            `${field}.${key}`,
            'nonClaims.inheritedBlockers must preserve all canonical blockers.',
          ),
        );
      }
      continue;
    }
    if (nc[key] !== expected[key]) {
      findings.push(
        makeFinding(
          PartySecurityAuditErrorCode.InvalidNonClaims,
          'CRITICAL',
          `${field}.${key}`,
          `nonClaims.${key} must strictly equal ${String(expected[key])}.`,
        ),
      );
    }
  }
}

// ---------------------------------------------------------------------------
// 1. Redaction Projector (Safe Error, Log & Preview Payloads)
// ---------------------------------------------------------------------------

/**
 * Pure deterministic redaction projector.
 * Produces safe, deep-frozen log/error/preview payloads without echoing raw
 * PII, tax IDs, phone numbers, emails, secrets, price fields (unless opted in),
 * or cross-tenant identifiers. Never executes getter accessors and blocks
 * prototype-pollution keys safely.
 */
export function redactSensitivePayload<TOutput = unknown>(
  input: unknown,
  options: RedactionOptions = {},
): RedactionProjectionResult<TOutput> {
  const extraKeys = new Set<string>(
    Array.isArray(options.additionalSensitiveKeys)
      ? options.additionalSensitiveKeys.map((k) => k.toLowerCase())
      : [],
  );
  const foreignIds = Array.isArray(options.forbiddenForeignIds)
    ? options.forbiddenForeignIds
    : [];
  const literalSecrets = Array.isArray(options.sensitiveLiteralValues)
    ? options.sensitiveLiteralValues
    : [];
  const allowPriceFields = options.allowPriceFields === true;

  let redactedKeyCount = 0;
  let redactedPatternCount = 0;
  let redactedForeignRefCount = 0;
  let blockedPrototypeKeyCount = 0;
  let blockedAccessorCount = 0;
  let truncatedForSafety = false;
  let scanned = 0;
  const active = new Set<object>();

  function isSensitiveKey(key: string): boolean {
    const lower = key.toLowerCase();
    if (NORMALIZED_DISALLOWED_PII_KEYS.has(lower)) return true;
    if (SENSITIVE_TAX_CONTACT_SECRET_KEYS.has(lower)) return true;
    if (!allowPriceFields && PRICE_SENSITIVE_KEYS.has(lower)) return true;
    if (extraKeys.has(lower)) return true;
    return false;
  }

  function project(node: unknown, depth: number): unknown {
    scanned += 1;
    if (scanned > MAX_SECURITY_SCANNED_NODES || depth > MAX_SECURITY_NESTING_DEPTH) {
      truncatedForSafety = true;
      return '[TRUNCATED_DEPTH_OR_NODE_LIMIT]';
    }
    if (typeof node === 'string') {
      const scrubbed = scrubText(node, foreignIds, literalSecrets);
      redactedPatternCount += scrubbed.patternCount;
      redactedForeignRefCount += scrubbed.foreignRefCount;
      return scrubbed.text;
    }
    if (
      typeof node === 'number' ||
      typeof node === 'boolean' ||
      node === null ||
      node === undefined
    ) {
      return node;
    }
    if (typeof node === 'bigint') {
      return node.toString();
    }
    if (typeof node !== 'object') {
      return '[UNSUPPORTED_VALUE_TYPE]';
    }
    if (active.has(node)) {
      truncatedForSafety = true;
      return '[CIRCULAR_REFERENCE]';
    }
    active.add(node);
    try {
      if (Array.isArray(node)) {
        const cap = Math.min(node.length, MAX_SECURITY_COLLECTION_SIZE);
        if (node.length > cap) {
          truncatedForSafety = true;
        }
        const out: unknown[] = [];
        for (let i = 0; i < cap; i += 1) {
          out.push(project(node[i], depth + 1));
        }
        return out;
      }
      if (!isPlainObject(node)) {
        return '[NON_PLAIN_OBJECT]';
      }
      const record = node as Record<string, unknown>;
      const keys = Object.getOwnPropertyNames(record);
      const out: Record<string, unknown> = {};
      for (let i = 0; i < keys.length; i += 1) {
        const key = keys[i];
        if (FORBIDDEN_PROTO_KEYS.has(key)) {
          blockedPrototypeKeyCount += 1;
          defineSafeProp(out, `[BLOCKED_KEY_${i}]`, '[BLOCKED_PROTOTYPE_KEY]');
          continue;
        }
        const desc = Object.getOwnPropertyDescriptor(record, key);
        if (desc && (typeof desc.get === 'function' || typeof desc.set === 'function')) {
          blockedAccessorCount += 1;
          defineSafeProp(out, key, '[BLOCKED_ACCESSOR_PROPERTY]');
          continue;
        }
        if (isSensitiveKey(key)) {
          redactedKeyCount += 1;
          defineSafeProp(out, key, '[REDACTED]');
          continue;
        }
        defineSafeProp(out, key, project(desc?.value, depth + 1));
      }
      return out;
    } finally {
      active.delete(node);
    }
  }

  const projected = project(input, 0) as TOutput;

  return deepFreeze({
    projected,
    redactedKeyCount,
    redactedPatternCount,
    redactedForeignRefCount,
    blockedPrototypeKeyCount,
    blockedAccessorCount,
    truncatedForSafety,
  });
}

/**
 * Convenience redactor for free-form diagnostic or error message strings.
 */
export function redactDiagnosticMessage(
  message: string,
  options: RedactionOptions = {},
): string {
  if (typeof message !== 'string') {
    return '[NON_STRING_MESSAGE]';
  }
  const scrubbed = scrubText(
    message,
    Array.isArray(options.forbiddenForeignIds) ? options.forbiddenForeignIds : [],
    Array.isArray(options.sensitiveLiteralValues) ? options.sensitiveLiteralValues : [],
  );
  return scrubbed.text;
}

// ---------------------------------------------------------------------------
// 2. Privacy-Boundary Sweep Helper (Case-Insensitive, Zero Raw Value Echo)
// ---------------------------------------------------------------------------

/**
 * Recursively inspects any P5 payload, preview output, or diagnostic structure
 * for disallowed PII keys (case-insensitive), sensitive inline patterns,
 * foreign identifier leaks, prototype-pollution keys, and accessor traps.
 * NEVER echoes raw PII or foreign identifiers in findings.
 */
export function auditPrivacyBoundaryFields(
  input: unknown,
  options: PrivacyBoundarySweepOptions = {},
): PrivacyBoundarySweepReport {
  const findings: PartySecurityAuditFinding[] = [];
  const foreignIds = Array.isArray(options.forbiddenForeignIds)
    ? options.forbiddenForeignIds
    : [];
  const rootField = options.rootField ?? 'root';
  const active = new Set<object>();

  let scannedNodeCount = 0;
  let disallowedPiiKeyCount = 0;
  let sensitivePatternCount = 0;
  let foreignLeakCount = 0;
  let prototypeKeyCount = 0;
  let accessorCount = 0;

  function visit(node: unknown, path: string, depth: number): void {
    scannedNodeCount += 1;
    if (scannedNodeCount > MAX_SECURITY_SCANNED_NODES || depth > MAX_SECURITY_NESTING_DEPTH) {
      findings.push(
        makeFinding(
          PartySecurityAuditErrorCode.DepthOrNodeLimitExceeded,
          'CRITICAL',
          path,
          'Input exceeded security inspection depth or node cap.',
        ),
      );
      return;
    }
    if (typeof node === 'string') {
      const scrubbed = scrubText(node, foreignIds, []);
      if (scrubbed.foreignRefCount > 0) {
        foreignLeakCount += scrubbed.foreignRefCount;
        findings.push(
          makeFinding(
            PartySecurityAuditErrorCode.ForeignIdentifierLeakDetected,
            'CRITICAL',
            path,
            'Potential foreign tenant or entity identifier detected in output (value suppressed).',
          ),
        );
      }
      if (scrubbed.patternCount > 0) {
        sensitivePatternCount += scrubbed.patternCount;
        findings.push(
          makeFinding(
            PartySecurityAuditErrorCode.SensitiveInlinePatternDetected,
            'ERROR',
            path,
            'Sensitive inline PII, tax, phone, email, or secret pattern detected (value suppressed).',
          ),
        );
      }
      return;
    }
    if (typeof node !== 'object' || node === null) {
      return;
    }
    if (active.has(node)) {
      findings.push(
        makeFinding(
          PartySecurityAuditErrorCode.CircularReference,
          'CRITICAL',
          path,
          'Circular reference detected during privacy sweep.',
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
      const record = node as Record<string, unknown>;
      const keys = Object.getOwnPropertyNames(record);
      for (let i = 0; i < keys.length; i += 1) {
        const key = keys[i];
        if (FORBIDDEN_PROTO_KEYS.has(key)) {
          prototypeKeyCount += 1;
          findings.push(
            makeFinding(
              PartySecurityAuditErrorCode.PrototypePollutionKey,
              'CRITICAL',
              `${path}.${key}`,
              `Forbidden prototype-pollution key "${key}" detected.`,
            ),
          );
          continue;
        }
        const desc = Object.getOwnPropertyDescriptor(record, key);
        if (desc && (typeof desc.get === 'function' || typeof desc.set === 'function')) {
          accessorCount += 1;
          findings.push(
            makeFinding(
              PartySecurityAuditErrorCode.AccessorPropertyForbidden,
              'CRITICAL',
              `${path}.${key}`,
              'Accessor property rejected without invoking getter.',
            ),
          );
          continue;
        }
        if (NORMALIZED_DISALLOWED_PII_KEYS.has(key.toLowerCase())) {
          disallowedPiiKeyCount += 1;
          findings.push(
            makeFinding(
              PartySecurityAuditErrorCode.DisallowedPiiField,
              'CRITICAL',
              `${path}.${key}`,
              `Disallowed PII field "${key}" detected (P5-OD-02; value suppressed).`,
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

  visit(input, rootField, 0);

  return deepFreeze({
    clean: !hasBlocking(findings),
    findings,
    scannedNodeCount,
    disallowedPiiKeyCount,
    sensitivePatternCount,
    foreignLeakCount,
    prototypeKeyCount,
    accessorCount,
  });
}

// ---------------------------------------------------------------------------
// 3. Provisional RBAC Matrix Evaluator (`rolePermissionMatrixVerified: false`)
// ---------------------------------------------------------------------------

/**
 * Evaluates a P5 action verb against canonical provisional permissions,
 * verified TenantContext, NO_AI domain governance, SoD, and fail-closed
 * `auditPersistenceRequired` rules.
 *
 * Does NOT verify any production role-permission matrix (`OD-10` / `P5-OD-01`).
 * `canExecuteLiveMutation` is ALWAYS `false` until durable audit & DB RLS exist.
 */
export function evaluateProvisionalPartyRbac(
  input: ProvisionalRbacEvaluationInput,
): ProvisionalRbacEvaluationResult {
  const findings: PartySecurityAuditFinding[] = [];
  const denialCodes: PartySecurityAuditErrorCode[] = [];

  const deny = (
    code: PartySecurityAuditErrorCode,
    field: string,
    message: string,
    rule: ProvisionalActionRule | null = null,
  ): ProvisionalRbacEvaluationResult => {
    denialCodes.push(code);
    findings.push(makeFinding(code, 'CRITICAL', field, message));
    return deepFreeze({
      allowedContractOnly: false,
      canExecuteLiveMutation: false,
      verb: input?.verb,
      requiredPermission: rule?.requiredPermission ?? null,
      namespace: rule?.namespace ?? null,
      auditPersistenceRequired: rule?.auditPersistenceRequired ?? true,
      rolePermissionMatrixVerified: false,
      isAuthorizationEnforced: false,
      denialCodes,
      findings,
      nonClaims: PARTY_SECURITY_AUDIT_NON_CLAIMS,
    });
  };

  if (!isPlainObject(input) || hasOwnAccessor(input, ['verb', 'tenantContext', 'principal', 'targetTenantId', 'submitterActorId', 'hasVerifiedAuditSink'])) {
    return deny(
      PartySecurityAuditErrorCode.MalformedInput,
      'input',
      'RBAC evaluation input must be a plain data object without accessor properties.',
    );
  }

  const rule = PARTY_PROVISIONAL_ACTION_RULES[input.verb];
  if (!rule) {
    return deny(
      PartySecurityAuditErrorCode.UnknownActionVerb,
      'verb',
      'Unsupported P5 action verb.',
    );
  }

  // Domain NO_AI manifest parity verification
  const manifest =
    rule.domain === DomainId.CoreDistribution
      ? CORE_DISTRIBUTION_MANIFEST
      : rule.domain === DomainId.DigitalOperations
        ? DIGITAL_OPERATIONS_MANIFEST
        : CONTROL_RELIABILITY_MANIFEST;
  if (manifest.aiGovernance.level !== AiAuthorityLevel.None) {
    return deny(
      PartySecurityAuditErrorCode.InvalidDomainGovernance,
      'domain',
      'Domain AI governance manifest does not enforce AiAuthorityLevel.None.',
      rule,
    );
  }

  // Fail-closed tenant context check (header_unverified unconditionally denied)
  if (
    !isPlainObject(input.tenantContext) ||
    hasOwnAccessor(input.tenantContext, ['tenantId', 'source', 'isolationMode']) ||
    !isSafeId(input.tenantContext.tenantId) ||
    input.tenantContext.source !== 'auth_token'
  ) {
    return deny(
      PartySecurityAuditErrorCode.UntrustedTenantContext,
      'tenantContext',
      'Untrusted or invalid tenant context denied fail-closed.',
      rule,
    );
  }

  if (
    !isPlainObject(input.principal) ||
    hasOwnAccessor(input.principal, ['actorId', 'actorKind', 'tenantId', 'roleIds', 'permissions']) ||
    !isSafeId(input.principal.actorId) ||
    !Array.isArray(input.principal.permissions)
  ) {
    return deny(
      PartySecurityAuditErrorCode.PermissionDenied,
      'principal',
      'Valid AuthPrincipal with an array of permissions is required.',
      rule,
    );
  }

  // Cross-tenant check — zero foreign tenant identifier echoed!
  if (
    !isSafeId(input.targetTenantId) ||
    input.principal.tenantId !== input.tenantContext.tenantId ||
    input.targetTenantId !== input.tenantContext.tenantId
  ) {
    return deny(
      PartySecurityAuditErrorCode.TenantMismatch,
      'tenantId',
      'Cross-tenant access denied by tenant-isolation boundary.',
      rule,
    );
  }

  // NO_AI enforcement across ALL P5 verbs (reads & mutations in NO_AI domains)
  if (input.principal.actorKind === ActorKind.AiAgent) {
    return deny(
      PartySecurityAuditErrorCode.AiAuthorityForbidden,
      'principal.actorKind',
      'AI actors are unconditionally denied under NO_AI domain governance.',
      rule,
    );
  }

  // Reuse canonical `evaluateGovernanceGuard` from `src/shared/security.ts`
  const guardRes = evaluateGovernanceGuard({
    principal: input.principal,
    targetTenantId: input.targetTenantId,
    requiredPermission: rule.requiredPermission,
    isStateMutating: rule.isStateMutating,
  });

  if (!guardRes.allowed) {
    // Detect cross-namespace privilege escalation attempt explicitly
    const expectedPrefix = NAMESPACE_PREFIXES[rule.namespace];
    const hasForeignNamespacePerm =
      Array.isArray(input.principal.permissions) &&
      input.principal.permissions.some(
        (p) => typeof p === 'string' && !p.startsWith(expectedPrefix),
      );
    const code = hasForeignNamespacePerm
      ? PartySecurityAuditErrorCode.CrossNamespaceEscalation
      : PartySecurityAuditErrorCode.PermissionDenied;
    return deny(
      code,
      'principal.permissions',
      `Missing required provisional permission "${rule.requiredPermission}" (rolePermissionMatrixVerified remains false).`,
      rule,
    );
  }

  // Segregation of duties (SoD) for consequential actions
  if (rule.requiresSegregationOfDuties) {
    if (
      !isSafeId(input.submitterActorId) ||
      input.submitterActorId === input.principal.actorId
    ) {
      return deny(
        PartySecurityAuditErrorCode.SegregationOfDutiesViolation,
        'submitterActorId',
        'Segregation of duties requires a distinct, valid submitterActorId.',
        rule,
      );
    }
  }

  // Fail-closed audit sink check for mutating verbs
  if (rule.auditPersistenceRequired && input.hasVerifiedAuditSink !== true) {
    findings.push(
      makeFinding(
        PartySecurityAuditErrorCode.AuditPersistenceRequiredFailClosed,
        'WARNING',
        'auditPersistenceRequired',
        'Live mutation execution is blocked until a durable append-only audit sink commits (NO_PERSISTED_AUDIT_SINK).',
      ),
    );
  }

  return deepFreeze({
    allowedContractOnly: true,
    canExecuteLiveMutation: false,
    verb: rule.verb,
    requiredPermission: rule.requiredPermission,
    namespace: rule.namespace,
    auditPersistenceRequired: rule.auditPersistenceRequired,
    rolePermissionMatrixVerified: false,
    isAuthorizationEnforced: false,
    denialCodes,
    findings,
    nonClaims: PARTY_SECURITY_AUDIT_NON_CLAIMS,
  });
}

// ---------------------------------------------------------------------------
// 4. Consolidated PartyAuditEventEnvelope Validator
// ---------------------------------------------------------------------------

/**
 * Validates a consolidated `PartyAuditEventEnvelope` reusing P5R-F12 SHA-256
 * checksums, case-insensitive PII sweeping, strict tenant/auth checks, and
 * fail-closed `auditPersistenceRequired` semantics.
 */
export function validatePartyAuditEventEnvelope(
  input: PartyAuditEventValidationInput,
): PartySecurityAuditResult<PartyAuditEventAssessment> {
  const findings: PartySecurityAuditFinding[] = [];
  if (!isPlainObject(input) || !isPlainObject(input.envelope)) {
    return failResult([
      makeFinding(
        PartySecurityAuditErrorCode.MalformedInput,
        'CRITICAL',
        'envelope',
        'PartyAuditEventValidationInput and envelope must be plain objects.',
      ),
    ]);
  }

  const env = input.envelope;
  const foreignIds = Array.isArray(input.forbiddenForeignIds)
    ? input.forbiddenForeignIds
    : [];

  // Fail-closed tenant context & principal validation
  if (
    !isPlainObject(input.tenantContext) ||
    !isSafeId(input.tenantContext.tenantId) ||
    input.tenantContext.source !== 'auth_token'
  ) {
    findings.push(
      makeFinding(
        PartySecurityAuditErrorCode.UntrustedTenantContext,
        'CRITICAL',
        'tenantContext',
        'Untrusted or invalid tenant context denied fail-closed.',
      ),
    );
    return failResult(findings);
  }
  if (!isPlainObject(input.actor) || !isSafeId(input.actor.actorId)) {
    findings.push(
      makeFinding(
        PartySecurityAuditErrorCode.PermissionDenied,
        'CRITICAL',
        'actor',
        'Valid AuthPrincipal is required.',
      ),
    );
    return failResult(findings);
  }
  if (
    input.actor.tenantId !== input.tenantContext.tenantId ||
    env.tenantId !== input.tenantContext.tenantId
  ) {
    findings.push(
      makeFinding(
        PartySecurityAuditErrorCode.TenantMismatch,
        'CRITICAL',
        'envelope.tenantId',
        'Audit envelope tenant scope mismatch (foreign details suppressed).',
      ),
    );
    return failResult(findings);
  }

  // Domain NO_AI governance parity
  if (!VALID_NO_AI_DOMAINS.has(env.domain)) {
    findings.push(
      makeFinding(
        PartySecurityAuditErrorCode.InvalidDomainGovernance,
        'CRITICAL',
        'envelope.domain',
        'Audit envelope domain must be a NO_AI governance domain.',
      ),
    );
  }

  const actionRule = PARTY_PROVISIONAL_ACTION_RULES[env.actionVerb];
  const effectiveIsMutating = env.isStateMutating || (actionRule?.isStateMutating === true);
  if (effectiveIsMutating && (env.actorKind === ActorKind.AiAgent || input.actor.actorKind === ActorKind.AiAgent)) {
    findings.push(
      makeFinding(
        PartySecurityAuditErrorCode.AiAuthorityForbidden,
        'CRITICAL',
        'envelope.actorKind',
        'AI actors are forbidden from executing mutating audit events (NO_AI).',
      ),
    );
  }
  if (actionRule && actionRule.isStateMutating && env.isStateMutating !== true) {
    findings.push(
      makeFinding(
        PartySecurityAuditErrorCode.MalformedInput,
        'CRITICAL',
        'envelope.isStateMutating',
        'Audit envelope cannot declare isStateMutating: false for a mutating actionVerb.',
      ),
    );
  }

  if (
    !isSafeId(env.eventId) ||
    !isSafeId(env.subjectEntityId) ||
    !isSafeId(env.correlationId) ||
    !isSafeId(env.actorId) ||
    (env.subjectPartyId !== null && !isSafeId(env.subjectPartyId)) ||
    (env.idempotencyKey !== null && !isSafeId(env.idempotencyKey))
  ) {
    findings.push(
      makeFinding(
        PartySecurityAuditErrorCode.InvalidIdentifier,
        'ERROR',
        'envelope',
        'Audit envelope identifier fields must be valid bounded identifiers.',
      ),
    );
  }

  if (!VALID_AUDIT_SCOPES.has(env.scope)) {
    findings.push(
      makeFinding(
        PartySecurityAuditErrorCode.MalformedInput,
        'ERROR',
        'envelope.scope',
        'Unsupported PartyAuditScope.',
      ),
    );
  }
  if (!VALID_AUDIT_OUTCOMES.has(env.outcome)) {
    findings.push(
      makeFinding(
        PartySecurityAuditErrorCode.MalformedInput,
        'ERROR',
        'envelope.outcome',
        'Unsupported PartyAuditOutcome.',
      ),
    );
  }
  if (!PARTY_PROVISIONAL_ACTION_RULES[env.actionVerb]) {
    findings.push(
      makeFinding(
        PartySecurityAuditErrorCode.UnknownActionVerb,
        'ERROR',
        'envelope.actionVerb',
        'Unsupported PartyProvisionalActionVerb.',
      ),
    );
  }
  if (!isValidIsoUtc(env.occurredAtIso)) {
    findings.push(
      makeFinding(
        PartySecurityAuditErrorCode.InvalidTimestamp,
        'ERROR',
        'envelope.occurredAtIso',
        'occurredAtIso must be strict ISO-8601 UTC.',
      ),
    );
  }
  if (
    typeof env.reasonCode !== 'string' ||
    env.reasonCode.trim().length === 0 ||
    env.reasonCode.length > MAX_SECURITY_ID_LENGTH
  ) {
    findings.push(
      makeFinding(
        PartySecurityAuditErrorCode.MalformedInput,
        'ERROR',
        'envelope.reasonCode',
        'reasonCode must be a non-empty bounded string.',
      ),
    );
  }
  if (
    typeof env.redactedSummary !== 'string' ||
    env.redactedSummary.trim().length === 0 ||
    env.redactedSummary.length > MAX_SECURITY_TEXT_LENGTH
  ) {
    findings.push(
      makeFinding(
        PartySecurityAuditErrorCode.TextLimitExceeded,
        'ERROR',
        'envelope.redactedSummary',
        'redactedSummary must be a non-empty bounded string.',
      ),
    );
  }

  // Contract-only audit honesty checks
  if (env.isPersistedAuditRecord !== false) {
    findings.push(
      makeFinding(
        PartySecurityAuditErrorCode.ClaimedPersistedAuditForbidden,
        'CRITICAL',
        'envelope.isPersistedAuditRecord',
        'Pure audit envelope cannot claim isPersistedAuditRecord: true (NO_PERSISTED_AUDIT_SINK).',
      ),
    );
  }
  if (env.deliveryStatus !== 'EMITTED_CONTRACT_ONLY') {
    findings.push(
      makeFinding(
        PartySecurityAuditErrorCode.InvalidDeliveryStatus,
        'CRITICAL',
        'envelope.deliveryStatus',
        'Pure audit envelope deliveryStatus must be EMITTED_CONTRACT_ONLY.',
      ),
    );
  }
  if ((env.isStateMutating || actionRule?.auditPersistenceRequired === true) && env.auditPersistenceRequired !== true) {
    findings.push(
      makeFinding(
        PartySecurityAuditErrorCode.AuditPersistenceRequiredFailClosed,
        'CRITICAL',
        'envelope.auditPersistenceRequired',
        'Mutating audit envelopes must set auditPersistenceRequired: true (fail-closed contract flag).',
      ),
    );
  }

  validateNonClaims(env.nonClaims, 'envelope.nonClaims', findings);

  // Privacy-boundary sweep on redactedSummary & metadata (blocks PII, raw patterns & foreign IDs)
  const summarySweep = auditPrivacyBoundaryFields(env.redactedSummary, {
    forbiddenForeignIds: foreignIds,
    rootField: 'envelope.redactedSummary',
  });
  findings.push(...summarySweep.findings);

  const metaSweep = auditPrivacyBoundaryFields(env.metadata, {
    forbiddenForeignIds: foreignIds,
    rootField: 'envelope.metadata',
  });
  findings.push(...metaSweep.findings);

  if (!isPlainObject(env.metadata)) {
    findings.push(
      makeFinding(
        PartySecurityAuditErrorCode.MalformedInput,
        'ERROR',
        'envelope.metadata',
        'envelope.metadata must be a plain object.',
      ),
    );
  }

  if (!isValidSha256Hex(env.payloadChecksum)) {
    findings.push(
      makeFinding(
        PartySecurityAuditErrorCode.InvalidChecksum,
        'CRITICAL',
        'envelope.payloadChecksum',
        'payloadChecksum must be a lowercase 64-char SHA-256 hex digest.',
      ),
    );
  }

  if (hasBlocking(findings)) {
    return failResult(findings);
  }

  const fingerprint = {
    eventId: env.eventId,
    tenantId: env.tenantId,
    domain: env.domain,
    scope: env.scope,
    actionVerb: env.actionVerb,
    subjectPartyId: env.subjectPartyId,
    subjectEntityId: env.subjectEntityId,
    correlationId: env.correlationId,
    idempotencyKey: env.idempotencyKey,
    actorId: env.actorId,
    actorKind: env.actorKind,
    occurredAtIso: env.occurredAtIso,
    isStateMutating: env.isStateMutating,
    outcome: env.outcome,
    reasonCode: env.reasonCode,
    redactedSummary: env.redactedSummary,
    metadata: env.metadata,
  };
  const hashRes = computeCanonicalPayloadSha256Hex(fingerprint);
  if (!hashRes.ok) {
    findings.push(
      makeFinding(
        PartySecurityAuditErrorCode.InvalidChecksum,
        'CRITICAL',
        'envelope',
        `Canonical SHA-256 hashing failed: ${hashRes.reason}`,
      ),
    );
    return failResult(findings);
  }
  if (hashRes.hash !== env.payloadChecksum) {
    findings.push(
      makeFinding(
        PartySecurityAuditErrorCode.ChecksumMismatch,
        'CRITICAL',
        'envelope.payloadChecksum',
        'payloadChecksum does not match canonical ASCII JSON SHA-256 digest of audit envelope.',
      ),
    );
    return failResult(findings);
  }

  if (env.auditPersistenceRequired && input.hasVerifiedAuditSink !== true) {
    findings.push(
      makeFinding(
        PartySecurityAuditErrorCode.AuditPersistenceRequiredFailClosed,
        'WARNING',
        'envelope.auditPersistenceRequired',
        'Contract validated, but live execution remains blocked pending a durable audit sink (NO_PERSISTED_AUDIT_SINK).',
      ),
    );
  }

  return okResult<PartyAuditEventAssessment>(
    {
      eventId: env.eventId,
      tenantId: env.tenantId,
      computedChecksum: hashRes.hash,
      canExecuteLiveMutation: false,
      auditPersistenceRequired: env.auditPersistenceRequired,
      deliveryStatus: env.deliveryStatus,
      isPersistedAuditRecord: false,
      redactionApplied: true,
    },
    findings,
  );
}
