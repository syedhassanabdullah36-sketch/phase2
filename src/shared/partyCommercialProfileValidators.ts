/**
 * DISTROVA — P5.12: Deterministic Commercial Profile & Term Reference Validators.
 *
 * PURE RUNTIME CONTRACT:
 * - Zero DB, SQL, network, filesystem, `process.env`, `Date.now`, `new Date`,
 *   `Math.random`, `.localeCompare`, `parseFloat`, or `node:crypto` calls.
 * - Reuses P5.2 `validatePartyApprovalEvidence`, `validatePartyOwnerDecisionInput`,
 *   `DISALLOWED_PARTY_PII_FIELDS`, and `PARTY_EVIDENCE_COMPLETENESS_STATES`.
 * - Enforces `AiAuthorityLevel.None` (`NO_AI`) parity on `DomainId.CoreDistribution`.
 * - Never invents credit limits, balances, discounts, tax rates, or FX conversion.
 * - Non-PKR currency stays strictly `UNRESOLVED_POLICY_REQUIRED` (`P5-OD-13` / `OD-06`).
 * - Deep-import ONLY — do NOT add to `src/shared/index.ts`.
 */

import { AiAuthorityLevel, DomainId } from './constants.ts';
import { getDomainManifest } from './domains.ts';
import {
  COMMERCIAL_PROFILE_CONTRACT_VERSION,
  COMMERCIAL_PROFILE_LIFECYCLE_TRANSITIONS,
  COMMERCIAL_PROFILE_NON_CLAIMS,
  COMMERCIAL_PROFILE_TERMINAL_STATES,
  CommercialProfileErrorCode,
  CommercialProfileSeverity,
  MAX_COMM_PROFILE_COLLECTION_SIZE,
  MAX_COMM_PROFILE_CURRENCY_LENGTH,
  MAX_COMM_PROFILE_ID_LENGTH,
  MAX_COMM_PROFILE_NESTING_DEPTH,
  MAX_COMM_PROFILE_REASON_LENGTH,
  MAX_COMM_PROFILE_SCANNED_NODES,
  MAX_COMM_PROFILE_TEXT_LENGTH,
  SUPPORTED_COST_CURRENCY,
  type CommercialProfileFinding,
  type CommercialProfileLifecycleStatus,
  type CommercialProfileOverlapCheckResult,
  type CommercialProfilePolicyEvaluationResult,
  type CommercialProfileRefId,
  type CommercialProfileRefRecord,
  type CommercialProfileTransitionEvent,
  type CommercialProfileTransitionEventId,
  type CommercialProfileTransitionRequest,
  type CommercialProfileUnresolvedTopic,
  type CommercialProfileValidationResult,
  type CommercialTermSnapshotRecord,
} from './partyCommercialProfileContracts.ts';
import {
  DISALLOWED_PARTY_PII_FIELDS,
  PARTY_EVIDENCE_COMPLETENESS_STATES,
} from './partyIdentityContracts.ts';
import {
  validatePartyApprovalEvidence,
  validatePartyOwnerDecisionInput,
} from './partyIdentityValidators.ts';
import type { CustomerRelationshipRecord } from './relationshipLifecycleArchitectureContracts.ts';
import { ActorKind, type TenantId } from './security.ts';
import type { EffectiveDateWindow } from './supplierIdentityContracts.ts';
import type { SupplierRelationshipRecord } from './supplierRelationshipContracts.ts';

// ---------------------------------------------------------------------------
// Constants & Deterministic Helpers
// ---------------------------------------------------------------------------

const SAFE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const ISO_DATE_ONLY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const ISO_DATETIME_PATTERN =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/;
const CURRENCY_CODE_PATTERN = /^[A-Z]{3}$/;
const DECIMAL_RATE_PATTERN = /^-?\d+(?:\.\d+)?$/;
const FORBIDDEN_PROTO_KEYS = new Set<string>(['__proto__', 'constructor', 'prototype']);
const DISALLOWED_PII_LOWER = new Set<string>(
  Array.from(DISALLOWED_PARTY_PII_FIELDS, (k) => k.toLowerCase()),
);
const COMPLETENESS_SET = new Set<string>(PARTY_EVIDENCE_COMPLETENESS_STATES);
const LIFECYCLE_SET = new Set<string>(['draft', 'active', 'suspended', 'superseded', 'archived']);
const TERMINAL_SET = new Set<string>(COMMERCIAL_PROFILE_TERMINAL_STATES);
const SNAPSHOT_STATUS_SET = new Set<string>(['active', 'superseded', 'historical_locked']);
const CURRENCY_POLICY_SET = new Set<string>(['SUPPORTED_PKR', 'UNRESOLVED_POLICY_REQUIRED']);
const POLICY_RESOLUTION_SET = new Set<string>([
  'POLICY_NOT_REQUIRED_REFERENCE_ONLY',
  'UNRESOLVED_POLICY_REQUIRED',
  'OWNER_RATIFIED_POLICY_REF',
]);
const PLACEHOLDER_KINDS = new Set<string>([
  'payment_terms_placeholder',
  'credit_limit_placeholder',
  'discount_tier_placeholder',
  'tax_profile_placeholder',
  'fx_currency_placeholder',
  'scheme_eligibility_placeholder',
]);

const TRANSITION_LOOKUP = new Map(
  COMMERCIAL_PROFILE_LIFECYCLE_TRANSITIONS.map((r) => [`${r.from}->${r.to}`, r]),
);

const PARTY_TERMINAL_STATES = new Set<string>([
  'merged_superseded',
  'split_superseded',
  'archived',
]);

const PROFILE_ALLOWED_KEYS = new Set<string>([
  'profileRefId',
  'tenantId',
  'partyId',
  'scope',
  'lifecycleStatus',
  'currencyCode',
  'currencyPolicyState',
  'policyResolutionState',
  'effectiveWindow',
  'currentSnapshot',
  'creditTermsEvidence',
  'supplierOfferIds',
  'priceListIds',
  'p43ChildRefs',
  'customerTermPlaceholders',
  'completeness',
  'unresolvedPolicyInputs',
  'version',
  'provenance',
  'nonClaims',
]);

const SNAPSHOT_ALLOWED_KEYS = new Set<string>([
  'snapshotId',
  'profileRefId',
  'tenantId',
  'version',
  'snapshotStatus',
  'supersedesSnapshotId',
  'currencyCode',
  'currencyPolicyState',
  'effectiveWindow',
  'creditTermsEvidence',
  'supplierOfferIds',
  'priceListIds',
  'p43ChildRefs',
  'customerTermPlaceholders',
  'isImmutableHistoricalSnapshot',
  'isComputedCreditLimit',
  'isComputedBalance',
  'isComputedDiscount',
  'isComputedTaxRate',
  'isFxConversionPerformed',
  'provenance',
]);

const SUPPLIER_SCOPE_KEYS = new Set<string>([
  'scopeKind',
  'supplierRelationshipId',
  'supplierId',
]);
const CUSTOMER_SCOPE_KEYS = new Set<string>([
  'scopeKind',
  'customerRelationshipId',
  'customerId',
]);
const P43_REFS_KEYS = new Set<string>([
  'productMappingRefs',
  'preferredDesignationRefs',
  'moqPackConstraintRefs',
  'leadTimeCommitmentRefs',
  'freightChargeEvidenceRefs',
  'duplicatesP43Authority',
]);
const PLACEHOLDER_KEYS = new Set<string>([
  'placeholderId',
  'termKind',
  'policyResolutionState',
  'policyInput',
  'note',
  'isComputedOrEnforced',
]);
const CREDIT_TERMS_KEYS = new Set<string>([
  'termsCode',
  'creditDays',
  'earlyPaymentDiscountRate',
  'earlyPaymentDays',
]);
const WINDOW_KEYS = new Set<string>(['validFrom', 'validUntil']);
const PROVENANCE_KEYS = new Set<string>([
  'sourceSystem',
  'sourceRefId',
  'createdBy',
  'createdAtIso',
  'updatedBy',
  'updatedAtIso',
  'isCallerSuppliedUntrusted',
  'isPersistedAuditRecord',
]);
const NON_CLAIMS_KEYS = new Set<string>(Object.keys(COMMERCIAL_PROFILE_NON_CLAIMS));

function makeFinding(
  code: CommercialProfileErrorCode,
  severity: CommercialProfileSeverity,
  field: string,
  message: string,
): CommercialProfileFinding {
  return Object.freeze({ code, severity, field, message });
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function asciiCompare(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function isSafeString(value: unknown, maxLen: number): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= maxLen;
}

function isValidIsoDateOnly(value: unknown): value is string {
  return typeof value === 'string' && ISO_DATE_ONLY_PATTERN.test(value);
}

function isValidIsoDateTime(value: unknown): value is string {
  return typeof value === 'string' && ISO_DATETIME_PATTERN.test(value);
}

function deepFreeze<T>(value: T): T {
  if (typeof value !== 'object' || value === null) return value;
  const seen = new WeakSet<object>();
  const stack: object[] = [value as object];
  while (stack.length > 0) {
    const obj = stack.pop()!;
    if (seen.has(obj)) continue;
    seen.add(obj);
    Object.freeze(obj);
    for (const key of Object.keys(obj)) {
      const desc = Object.getOwnPropertyDescriptor(obj, key);
      if (desc && 'value' in desc && typeof desc.value === 'object' && desc.value !== null) {
        stack.push(desc.value as object);
      }
    }
  }
  return value;
}

function buildResult<T>(
  findings: readonly CommercialProfileFinding[],
  value: T | null,
): CommercialProfileValidationResult<T> {
  const hasBlocking = findings.some(
    (f) =>
      f.severity === CommercialProfileSeverity.Error ||
      f.severity === CommercialProfileSeverity.Critical,
  );
  return Object.freeze({
    valid: !hasBlocking,
    value: hasBlocking ? null : deepFreeze(value),
    findings: Object.freeze([...findings]),
    contractVersion: COMMERCIAL_PROFILE_CONTRACT_VERSION,
    nonClaims: COMMERCIAL_PROFILE_NON_CLAIMS,
  });
}

function scanHostileInput(
  root: unknown,
  rootPath: string,
  findings: CommercialProfileFinding[],
): void {
  const activeAncestors = new WeakSet<object>();
  let visited = 0;

  const walk = (node: unknown, path: string, depth: number): void => {
    if (depth > MAX_COMM_PROFILE_NESTING_DEPTH) {
      findings.push(
        makeFinding(
          CommercialProfileErrorCode.DepthOrNodeLimitExceeded,
          CommercialProfileSeverity.Critical,
          path,
          `Maximum nesting depth (${MAX_COMM_PROFILE_NESTING_DEPTH}) exceeded.`,
        ),
      );
      return;
    }
    if (typeof node !== 'object' || node === null) return;
    visited += 1;
    if (visited > MAX_COMM_PROFILE_SCANNED_NODES) {
      findings.push(
        makeFinding(
          CommercialProfileErrorCode.DepthOrNodeLimitExceeded,
          CommercialProfileSeverity.Critical,
          path,
          `Maximum scanned node limit (${MAX_COMM_PROFILE_SCANNED_NODES}) exceeded.`,
        ),
      );
      return;
    }
    if (activeAncestors.has(node)) {
      findings.push(
        makeFinding(
          CommercialProfileErrorCode.CircularReference,
          CommercialProfileSeverity.Critical,
          path,
          'Circular reference detected in input payload.',
        ),
      );
      return;
    }
    activeAncestors.add(node);
    try {
      if (Array.isArray(node)) {
        if (node.length > MAX_COMM_PROFILE_COLLECTION_SIZE) {
          findings.push(
            makeFinding(
              CommercialProfileErrorCode.CollectionLimitExceeded,
              CommercialProfileSeverity.Error,
              path,
              `Array length exceeds bound (${MAX_COMM_PROFILE_COLLECTION_SIZE}).`,
            ),
          );
          return;
        }
        for (let i = 0; i < node.length; i++) {
          const desc = Object.getOwnPropertyDescriptor(node, String(i));
          if (!desc) continue;
          if (desc.get || desc.set) {
            findings.push(
              makeFinding(
                CommercialProfileErrorCode.AccessorPropertyForbidden,
                CommercialProfileSeverity.Critical,
                `${path}[${i}]`,
                'Accessor properties are forbidden.',
              ),
            );
            continue;
          }
          walk(desc.value, `${path}[${i}]`, depth + 1);
        }
        return;
      }

      const ownKeys = Object.getOwnPropertyNames(node);
      for (const key of ownKeys) {
        if (FORBIDDEN_PROTO_KEYS.has(key)) {
          findings.push(
            makeFinding(
              CommercialProfileErrorCode.PrototypePollutionKey,
              CommercialProfileSeverity.Critical,
              `${path}.${key}`,
              `Forbidden prototype-pollution key "${key}".`,
            ),
          );
          continue;
        }
        if (DISALLOWED_PII_LOWER.has(key.toLowerCase())) {
          findings.push(
            makeFinding(
              CommercialProfileErrorCode.DisallowedPiiField,
              CommercialProfileSeverity.Critical,
              `${path}.${key}`,
              `Disallowed personal PII field "${key}".`,
            ),
          );
        }
        const desc = Object.getOwnPropertyDescriptor(node, key);
        if (!desc) continue;
        if (desc.get || desc.set) {
          findings.push(
            makeFinding(
              CommercialProfileErrorCode.AccessorPropertyForbidden,
              CommercialProfileSeverity.Critical,
              `${path}.${key}`,
              `Accessor property "${key}" is forbidden.`,
            ),
          );
          continue;
        }
        walk(desc.value, `${path}.${key}`, depth + 1);
      }
    } finally {
      activeAncestors.delete(node);
    }
  };

  walk(root, rootPath, 0);
}

function checkAllowedKeys(
  obj: Record<string, unknown>,
  allowed: ReadonlySet<string>,
  path: string,
  findings: CommercialProfileFinding[],
): void {
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) {
      findings.push(
        makeFinding(
          CommercialProfileErrorCode.UnknownField,
          CommercialProfileSeverity.Error,
          `${path}.${key}`,
          `Unexpected field "${key}".`,
        ),
      );
    }
  }
}

function checkNoAiParity(findings: CommercialProfileFinding[]): void {
  const manifest = getDomainManifest(DomainId.CoreDistribution);
  if (manifest.aiGovernance.level !== AiAuthorityLevel.None) {
    findings.push(
      makeFinding(
        CommercialProfileErrorCode.AiAuthorityForbidden,
        CommercialProfileSeverity.Critical,
        'domainManifest.aiGovernance.level',
        'CoreDistribution NO_AI parity violation.',
      ),
    );
  }
}

function validateEffectiveWindow(
  raw: unknown,
  path: string,
  findings: CommercialProfileFinding[],
): void {
  if (!isPlainObject(raw)) {
    findings.push(
      makeFinding(
        CommercialProfileErrorCode.InvalidEffectiveDateRange,
        CommercialProfileSeverity.Error,
        path,
        'effectiveWindow must be a plain object.',
      ),
    );
    return;
  }
  checkAllowedKeys(raw, WINDOW_KEYS, path, findings);
  if (!isValidIsoDateOnly(raw.validFrom)) {
    findings.push(
      makeFinding(
        CommercialProfileErrorCode.InvalidEffectiveDateRange,
        CommercialProfileSeverity.Error,
        `${path}.validFrom`,
        'validFrom must be YYYY-MM-DD.',
      ),
    );
  }
  if (raw.validUntil !== null) {
    if (!isValidIsoDateOnly(raw.validUntil)) {
      findings.push(
        makeFinding(
          CommercialProfileErrorCode.InvalidEffectiveDateRange,
          CommercialProfileSeverity.Error,
          `${path}.validUntil`,
          'validUntil must be null or YYYY-MM-DD.',
        ),
      );
    } else if (
      isValidIsoDateOnly(raw.validFrom) &&
      asciiCompare(raw.validFrom, raw.validUntil) > 0
    ) {
      findings.push(
        makeFinding(
          CommercialProfileErrorCode.InvalidEffectiveDateRange,
          CommercialProfileSeverity.Error,
          path,
          'validFrom cannot follow validUntil.',
        ),
      );
    }
  }
}

function windowsOverlap(a: EffectiveDateWindow, b: EffectiveDateWindow): boolean {
  const aEnd = a.validUntil ?? '9999-12-31';
  const bEnd = b.validUntil ?? '9999-12-31';
  return asciiCompare(a.validFrom, bEnd) <= 0 && asciiCompare(b.validFrom, aEnd) <= 0;
}

function validateProvenance(
  raw: unknown,
  path: string,
  findings: CommercialProfileFinding[],
): void {
  if (!isPlainObject(raw)) {
    findings.push(
      makeFinding(
        CommercialProfileErrorCode.InvalidProvenance,
        CommercialProfileSeverity.Error,
        path,
        'provenance must be a plain object.',
      ),
    );
    return;
  }
  checkAllowedKeys(raw, PROVENANCE_KEYS, path, findings);
  if (!isSafeString(raw.sourceSystem, MAX_COMM_PROFILE_TEXT_LENGTH)) {
    findings.push(
      makeFinding(
        CommercialProfileErrorCode.InvalidProvenance,
        CommercialProfileSeverity.Error,
        `${path}.sourceSystem`,
        'Invalid sourceSystem.',
      ),
    );
  }
  if (!isSafeString(raw.sourceRefId, MAX_COMM_PROFILE_ID_LENGTH)) {
    findings.push(
      makeFinding(
        CommercialProfileErrorCode.InvalidProvenance,
        CommercialProfileSeverity.Error,
        `${path}.sourceRefId`,
        'Invalid sourceRefId.',
      ),
    );
  }
  for (const field of ['createdBy', 'updatedBy'] as const) {
    if (typeof raw[field] !== 'string' || !SAFE_ID_PATTERN.test(raw[field] as string)) {
      findings.push(
        makeFinding(
          CommercialProfileErrorCode.InvalidProvenance,
          CommercialProfileSeverity.Error,
          `${path}.${field}`,
          `Invalid ${field}.`,
        ),
      );
    }
  }
  for (const field of ['createdAtIso', 'updatedAtIso'] as const) {
    if (!isValidIsoDateTime(raw[field])) {
      findings.push(
        makeFinding(
          CommercialProfileErrorCode.InvalidProvenance,
          CommercialProfileSeverity.Error,
          `${path}.${field}`,
          `Invalid ${field}.`,
        ),
      );
    }
  }
  if (raw.isCallerSuppliedUntrusted !== true) {
    findings.push(
      makeFinding(
        CommercialProfileErrorCode.InvalidProvenance,
        CommercialProfileSeverity.Error,
        `${path}.isCallerSuppliedUntrusted`,
        'isCallerSuppliedUntrusted must remain true.',
      ),
    );
  }
  if (raw.isPersistedAuditRecord !== false) {
    findings.push(
      makeFinding(
        CommercialProfileErrorCode.InvalidProvenance,
        CommercialProfileSeverity.Error,
        `${path}.isPersistedAuditRecord`,
        'Pure contract provenance cannot claim isPersistedAuditRecord: true.',
      ),
    );
  }
}

function validateNonClaims(
  raw: unknown,
  path: string,
  findings: CommercialProfileFinding[],
): void {
  if (!isPlainObject(raw)) {
    findings.push(
      makeFinding(
        CommercialProfileErrorCode.InvalidNonClaims,
        CommercialProfileSeverity.Critical,
        path,
        'nonClaims must be a plain object.',
      ),
    );
    return;
  }
  checkAllowedKeys(raw, NON_CLAIMS_KEYS, path, findings);
  for (const [key, expected] of Object.entries(COMMERCIAL_PROFILE_NON_CLAIMS)) {
    if (raw[key] !== expected) {
      findings.push(
        makeFinding(
          CommercialProfileErrorCode.InvalidNonClaims,
          CommercialProfileSeverity.Critical,
          `${path}.${key}`,
          `nonClaims.${key} must strictly equal ${JSON.stringify(expected)}.`,
        ),
      );
    }
  }
}

function validateIdArray(
  raw: unknown,
  path: string,
  findings: CommercialProfileFinding[],
): void {
  if (!Array.isArray(raw)) {
    findings.push(
      makeFinding(
        CommercialProfileErrorCode.InvalidIdentifier,
        CommercialProfileSeverity.Error,
        path,
        'Expected an array of safe identifiers.',
      ),
    );
    return;
  }
  const seen = new Set<string>();
  for (let i = 0; i < raw.length; i++) {
    const item = raw[i];
    if (typeof item !== 'string' || !SAFE_ID_PATTERN.test(item)) {
      findings.push(
        makeFinding(
          CommercialProfileErrorCode.InvalidIdentifier,
          CommercialProfileSeverity.Error,
          `${path}[${i}]`,
          'Invalid identifier.',
        ),
      );
    } else if (seen.has(item)) {
      findings.push(
        makeFinding(
          CommercialProfileErrorCode.InvalidIdentifier,
          CommercialProfileSeverity.Error,
          `${path}[${i}]`,
          `Duplicate identifier "${item}".`,
        ),
      );
    } else {
      seen.add(item);
    }
  }
}

function validateCreditTermsEvidence(
  raw: unknown,
  path: string,
  findings: CommercialProfileFinding[],
): void {
  if (raw === null) return;
  if (!isPlainObject(raw)) {
    findings.push(
      makeFinding(
        CommercialProfileErrorCode.InvalidCreditTermsEvidence,
        CommercialProfileSeverity.Error,
        path,
        'creditTermsEvidence must be null or a plain object.',
      ),
    );
    return;
  }
  checkAllowedKeys(raw, CREDIT_TERMS_KEYS, path, findings);
  if (!isSafeString(raw.termsCode, MAX_COMM_PROFILE_ID_LENGTH)) {
    findings.push(
      makeFinding(
        CommercialProfileErrorCode.InvalidCreditTermsEvidence,
        CommercialProfileSeverity.Error,
        `${path}.termsCode`,
        'termsCode must be a non-empty bounded string.',
      ),
    );
  }
  if (
    typeof raw.creditDays !== 'number' ||
    !Number.isInteger(raw.creditDays) ||
    raw.creditDays < 0
  ) {
    findings.push(
      makeFinding(
        CommercialProfileErrorCode.InvalidCreditTermsEvidence,
        CommercialProfileSeverity.Error,
        `${path}.creditDays`,
        'creditDays must be a non-negative integer.',
      ),
    );
  }
  if (raw.earlyPaymentDays !== null) {
    if (
      typeof raw.earlyPaymentDays !== 'number' ||
      !Number.isInteger(raw.earlyPaymentDays) ||
      raw.earlyPaymentDays < 0 ||
      (typeof raw.creditDays === 'number' && raw.earlyPaymentDays > raw.creditDays)
    ) {
      findings.push(
        makeFinding(
          CommercialProfileErrorCode.InvalidCreditTermsEvidence,
          CommercialProfileSeverity.Error,
          `${path}.earlyPaymentDays`,
          'earlyPaymentDays must be null or an integer in [0, creditDays].',
        ),
      );
    }
  }
  if (raw.earlyPaymentDiscountRate !== null) {
    const rate = raw.earlyPaymentDiscountRate;
    if (
      !isPlainObject(rate) ||
      typeof rate.raw !== 'string' ||
      !DECIMAL_RATE_PATTERN.test(rate.raw) ||
      typeof rate.canonicalDecimal !== 'string' ||
      !DECIMAL_RATE_PATTERN.test(rate.canonicalDecimal) ||
      rate.precisionStatus !== 'EXACT_RAW_UNROUNDED_SCALE_UNRESOLVED'
    ) {
      findings.push(
        makeFinding(
          CommercialProfileErrorCode.InvalidCreditTermsEvidence,
          CommercialProfileSeverity.Error,
          `${path}.earlyPaymentDiscountRate`,
          'earlyPaymentDiscountRate must be null or a valid P3.9.2 NeutralExactDecimalRate object.',
        ),
      );
    }
  }
}

function validateCurrency(
  currencyCode: unknown,
  currencyPolicyState: unknown,
  path: string,
  findings: CommercialProfileFinding[],
): void {
  if (
    typeof currencyCode !== 'string' ||
    currencyCode.length > MAX_COMM_PROFILE_CURRENCY_LENGTH ||
    !CURRENCY_CODE_PATTERN.test(currencyCode)
  ) {
    findings.push(
      makeFinding(
        CommercialProfileErrorCode.InvalidCurrency,
        CommercialProfileSeverity.Error,
        `${path}.currencyCode`,
        'currencyCode must be an uppercase 3-letter ISO currency code.',
      ),
    );
    return;
  }
  if (typeof currencyPolicyState !== 'string' || !CURRENCY_POLICY_SET.has(currencyPolicyState)) {
    findings.push(
      makeFinding(
        CommercialProfileErrorCode.InvalidCurrency,
        CommercialProfileSeverity.Error,
        `${path}.currencyPolicyState`,
        'Invalid currencyPolicyState.',
      ),
    );
    return;
  }
  if (currencyCode === SUPPORTED_COST_CURRENCY) {
    if (currencyPolicyState !== 'SUPPORTED_PKR') {
      findings.push(
        makeFinding(
          CommercialProfileErrorCode.InvalidCurrency,
          CommercialProfileSeverity.Error,
          `${path}.currencyPolicyState`,
          'PKR must declare currencyPolicyState "SUPPORTED_PKR".',
        ),
      );
    }
  } else {
    if (currencyPolicyState !== 'UNRESOLVED_POLICY_REQUIRED') {
      findings.push(
        makeFinding(
          CommercialProfileErrorCode.NonPkrPolicyUnresolved,
          CommercialProfileSeverity.Error,
          `${path}.currencyPolicyState`,
          `Non-PKR currency "${currencyCode}" MUST remain UNRESOLVED_POLICY_REQUIRED (P5-OD-13 / OD-06); zero FX conversion allowed.`,
        ),
      );
    } else {
      findings.push(
        makeFinding(
          CommercialProfileErrorCode.NonPkrPolicyUnresolved,
          CommercialProfileSeverity.Warning,
          `${path}.currencyCode`,
          `Non-PKR currency "${currencyCode}" is unresolved pending owner FX policy (P5-OD-13 / OD-06).`,
        ),
      );
    }
  }
}

function validateP43ChildRefs(
  raw: unknown,
  path: string,
  findings: CommercialProfileFinding[],
): void {
  if (!isPlainObject(raw)) {
    findings.push(
      makeFinding(
        CommercialProfileErrorCode.DuplicateP4AuthorityClaimForbidden,
        CommercialProfileSeverity.Error,
        path,
        'p43ChildRefs must be a plain object.',
      ),
    );
    return;
  }
  checkAllowedKeys(raw, P43_REFS_KEYS, path, findings);
  for (const field of [
    'productMappingRefs',
    'preferredDesignationRefs',
    'moqPackConstraintRefs',
    'leadTimeCommitmentRefs',
    'freightChargeEvidenceRefs',
  ] as const) {
    validateIdArray(raw[field], `${path}.${field}`, findings);
  }
  if (raw.duplicatesP43Authority !== false) {
    findings.push(
      makeFinding(
        CommercialProfileErrorCode.DuplicateP4AuthorityClaimForbidden,
        CommercialProfileSeverity.Critical,
        `${path}.duplicatesP43Authority`,
        'P5.12 references P4.3 commercial child records only (duplicatesP43Authority must be false).',
      ),
    );
  }
}

function validateCustomerPlaceholders(
  raw: unknown,
  path: string,
  findings: CommercialProfileFinding[],
): void {
  if (!Array.isArray(raw)) {
    findings.push(
      makeFinding(
        CommercialProfileErrorCode.InvalidCustomerPlaceholder,
        CommercialProfileSeverity.Error,
        path,
        'customerTermPlaceholders must be an array.',
      ),
    );
    return;
  }
  const seen = new Set<string>();
  for (let i = 0; i < raw.length; i++) {
    const p = raw[i];
    const ip = `${path}[${i}]`;
    if (!isPlainObject(p)) {
      findings.push(
        makeFinding(
          CommercialProfileErrorCode.InvalidCustomerPlaceholder,
          CommercialProfileSeverity.Error,
          ip,
          'Placeholder must be a plain object.',
        ),
      );
      continue;
    }
    checkAllowedKeys(p, PLACEHOLDER_KEYS, ip, findings);
    if (typeof p.placeholderId !== 'string' || !SAFE_ID_PATTERN.test(p.placeholderId)) {
      findings.push(
        makeFinding(
          CommercialProfileErrorCode.InvalidIdentifier,
          CommercialProfileSeverity.Error,
          `${ip}.placeholderId`,
          'Invalid placeholderId.',
        ),
      );
    } else if (seen.has(p.placeholderId)) {
      findings.push(
        makeFinding(
          CommercialProfileErrorCode.InvalidCustomerPlaceholder,
          CommercialProfileSeverity.Error,
          `${ip}.placeholderId`,
          `Duplicate placeholderId "${p.placeholderId}".`,
        ),
      );
    } else {
      seen.add(p.placeholderId);
    }
    if (typeof p.termKind !== 'string' || !PLACEHOLDER_KINDS.has(p.termKind)) {
      findings.push(
        makeFinding(
          CommercialProfileErrorCode.InvalidCustomerPlaceholder,
          CommercialProfileSeverity.Error,
          `${ip}.termKind`,
          'Invalid customer term placeholder kind.',
        ),
      );
    }
    if (p.policyResolutionState !== 'UNRESOLVED_POLICY_REQUIRED') {
      findings.push(
        makeFinding(
          CommercialProfileErrorCode.PolicyUnresolved,
          CommercialProfileSeverity.Error,
          `${ip}.policyResolutionState`,
          'Customer term placeholder must stay UNRESOLVED_POLICY_REQUIRED.',
        ),
      );
    }
    if (p.isComputedOrEnforced !== false) {
      findings.push(
        makeFinding(
          CommercialProfileErrorCode.ComputedFinancialClaimForbidden,
          CommercialProfileSeverity.Critical,
          `${ip}.isComputedOrEnforced`,
          'Customer term placeholder cannot be computed or enforced in P5.12.',
        ),
      );
    }
    if (p.policyInput !== null) {
      const piRes = validatePartyOwnerDecisionInput(p.policyInput);
      if (!piRes.valid) {
        findings.push(
          makeFinding(
            CommercialProfileErrorCode.PolicyUnresolved,
            CommercialProfileSeverity.Error,
            `${ip}.policyInput`,
            'Invalid PartyOwnerDecisionInput on placeholder.',
          ),
        );
      }
    }
    if (!isSafeString(p.note, MAX_COMM_PROFILE_TEXT_LENGTH)) {
      findings.push(
        makeFinding(
          CommercialProfileErrorCode.TextLimitExceeded,
          CommercialProfileSeverity.Error,
          `${ip}.note`,
          'Placeholder note must be non-empty and bounded.',
        ),
      );
    }
  }
}

function validateSnapshotInternal(
  raw: unknown,
  path: string,
  findings: CommercialProfileFinding[],
): void {
  if (!isPlainObject(raw)) {
    findings.push(
      makeFinding(
        CommercialProfileErrorCode.InvalidSnapshotChain,
        CommercialProfileSeverity.Error,
        path,
        'Snapshot must be a plain object.',
      ),
    );
    return;
  }
  checkAllowedKeys(raw, SNAPSHOT_ALLOWED_KEYS, path, findings);
  for (const field of ['snapshotId', 'profileRefId', 'tenantId'] as const) {
    if (typeof raw[field] !== 'string' || !SAFE_ID_PATTERN.test(raw[field] as string)) {
      findings.push(
        makeFinding(
          CommercialProfileErrorCode.InvalidIdentifier,
          CommercialProfileSeverity.Error,
          `${path}.${field}`,
          `Invalid ${field}.`,
        ),
      );
    }
  }
  if (typeof raw.version !== 'number' || !Number.isInteger(raw.version) || raw.version < 1) {
    findings.push(
      makeFinding(
        CommercialProfileErrorCode.InvalidVersion,
        CommercialProfileSeverity.Error,
        `${path}.version`,
        'Snapshot version must be a positive integer.',
      ),
    );
  }
  if (typeof raw.snapshotStatus !== 'string' || !SNAPSHOT_STATUS_SET.has(raw.snapshotStatus)) {
    findings.push(
      makeFinding(
        CommercialProfileErrorCode.InvalidSnapshotChain,
        CommercialProfileSeverity.Error,
        `${path}.snapshotStatus`,
        'Invalid snapshotStatus.',
      ),
    );
  }
  if (
    raw.supersedesSnapshotId !== null &&
    (typeof raw.supersedesSnapshotId !== 'string' ||
      !SAFE_ID_PATTERN.test(raw.supersedesSnapshotId) ||
      raw.supersedesSnapshotId === raw.snapshotId)
  ) {
    findings.push(
      makeFinding(
        CommercialProfileErrorCode.InvalidSnapshotChain,
        CommercialProfileSeverity.Error,
        `${path}.supersedesSnapshotId`,
        'Invalid or self-referencing supersedesSnapshotId.',
      ),
    );
  }
  if (raw.isImmutableHistoricalSnapshot !== true) {
    findings.push(
      makeFinding(
        CommercialProfileErrorCode.HistoricalSnapshotImmutable,
        CommercialProfileSeverity.Critical,
        `${path}.isImmutableHistoricalSnapshot`,
        'Historical snapshots must preserve isImmutableHistoricalSnapshot: true.',
      ),
    );
  }
  for (const flag of [
    'isComputedCreditLimit',
    'isComputedBalance',
    'isComputedDiscount',
    'isComputedTaxRate',
    'isFxConversionPerformed',
  ] as const) {
    if (raw[flag] !== false) {
      findings.push(
        makeFinding(
          CommercialProfileErrorCode.ComputedFinancialClaimForbidden,
          CommercialProfileSeverity.Critical,
          `${path}.${flag}`,
          `P5.12 forbids computed financial/FX claims (${flag} must be false).`,
        ),
      );
    }
  }
  validateCurrency(raw.currencyCode, raw.currencyPolicyState, path, findings);
  validateEffectiveWindow(raw.effectiveWindow, `${path}.effectiveWindow`, findings);
  validateCreditTermsEvidence(raw.creditTermsEvidence, `${path}.creditTermsEvidence`, findings);
  validateIdArray(raw.supplierOfferIds, `${path}.supplierOfferIds`, findings);
  validateIdArray(raw.priceListIds, `${path}.priceListIds`, findings);
  validateP43ChildRefs(raw.p43ChildRefs, `${path}.p43ChildRefs`, findings);
  validateCustomerPlaceholders(
    raw.customerTermPlaceholders,
    `${path}.customerTermPlaceholders`,
    findings,
  );
  validateProvenance(raw.provenance, `${path}.provenance`, findings);
}

// ---------------------------------------------------------------------------
// 1. Canonical CommercialProfileRef Validator
// ---------------------------------------------------------------------------

export function validateCommercialProfileRef(
  input: unknown,
  options?: {
    readonly expectedTenantId?: TenantId;
    readonly supplierRelationship?: SupplierRelationshipRecord | null;
    readonly customerRelationship?: CustomerRelationshipRecord | null;
  },
): CommercialProfileValidationResult<CommercialProfileRefRecord> {
  const findings: CommercialProfileFinding[] = [];
  checkNoAiParity(findings);
  scanHostileInput(input, 'profile', findings);
  if (findings.some((f) => f.severity === CommercialProfileSeverity.Critical)) {
    return buildResult<CommercialProfileRefRecord>(findings, null);
  }
  if (!isPlainObject(input)) {
    findings.push(
      makeFinding(
        CommercialProfileErrorCode.MalformedInput,
        CommercialProfileSeverity.Error,
        'profile',
        'Commercial profile reference must be a plain object.',
      ),
    );
    return buildResult<CommercialProfileRefRecord>(findings, null);
  }
  checkAllowedKeys(input, PROFILE_ALLOWED_KEYS, 'profile', findings);

  for (const field of ['profileRefId', 'tenantId', 'partyId'] as const) {
    if (typeof input[field] !== 'string' || !SAFE_ID_PATTERN.test(input[field] as string)) {
      findings.push(
        makeFinding(
          CommercialProfileErrorCode.InvalidIdentifier,
          CommercialProfileSeverity.Error,
          `profile.${field}`,
          `Invalid ${field}.`,
        ),
      );
    }
  }
  if (options?.expectedTenantId && input.tenantId !== options.expectedTenantId) {
    findings.push(
      makeFinding(
        CommercialProfileErrorCode.TenantMismatch,
        CommercialProfileSeverity.Critical,
        'profile.tenantId',
        'Cross-tenant commercial profile mismatch.',
      ),
    );
  }

  // Scope validation (Supplier vs Customer kept strictly independent)
  if (!isPlainObject(input.scope)) {
    findings.push(
      makeFinding(
        CommercialProfileErrorCode.InvalidScope,
        CommercialProfileSeverity.Error,
        'profile.scope',
        'scope must be a plain object.',
      ),
    );
  } else if (input.scope.scopeKind === 'supplier') {
    checkAllowedKeys(input.scope, SUPPLIER_SCOPE_KEYS, 'profile.scope', findings);
    for (const f of ['supplierRelationshipId', 'supplierId'] as const) {
      if (typeof input.scope[f] !== 'string' || !SAFE_ID_PATTERN.test(input.scope[f] as string)) {
        findings.push(
          makeFinding(
            CommercialProfileErrorCode.InvalidIdentifier,
            CommercialProfileSeverity.Error,
            `profile.scope.${f}`,
            `Invalid ${f}.`,
          ),
        );
      }
    }
    if (options?.supplierRelationship) {
      const sr = options.supplierRelationship;
      if (sr.tenantId !== input.tenantId) {
        findings.push(
          makeFinding(
            CommercialProfileErrorCode.TenantMismatch,
            CommercialProfileSeverity.Critical,
            'profile.tenantId',
            'Supplier relationship tenant mismatch.',
          ),
        );
      }
      if (sr.partyId !== input.partyId) {
        findings.push(
          makeFinding(
            CommercialProfileErrorCode.PartyMismatch,
            CommercialProfileSeverity.Critical,
            'profile.partyId',
            'Supplier relationship partyId mismatch.',
          ),
        );
      }
      if (
        sr.supplierRelationshipId !== input.scope.supplierRelationshipId ||
        sr.supplierId !== input.scope.supplierId
      ) {
        findings.push(
          makeFinding(
            CommercialProfileErrorCode.RelationshipMismatch,
            CommercialProfileSeverity.Error,
            'profile.scope',
            'Scope does not match supplied SupplierRelationshipRecord.',
          ),
        );
      }
    }
  } else if (input.scope.scopeKind === 'customer') {
    checkAllowedKeys(input.scope, CUSTOMER_SCOPE_KEYS, 'profile.scope', findings);
    for (const f of ['customerRelationshipId', 'customerId'] as const) {
      if (typeof input.scope[f] !== 'string' || !SAFE_ID_PATTERN.test(input.scope[f] as string)) {
        findings.push(
          makeFinding(
            CommercialProfileErrorCode.InvalidIdentifier,
            CommercialProfileSeverity.Error,
            `profile.scope.${f}`,
            `Invalid ${f}.`,
          ),
        );
      }
    }
    if (options?.customerRelationship) {
      const cr = options.customerRelationship;
      if (cr.tenantId !== input.tenantId) {
        findings.push(
          makeFinding(
            CommercialProfileErrorCode.TenantMismatch,
            CommercialProfileSeverity.Critical,
            'profile.tenantId',
            'Customer relationship tenant mismatch.',
          ),
        );
      }
      if (cr.partyId !== input.partyId) {
        findings.push(
          makeFinding(
            CommercialProfileErrorCode.PartyMismatch,
            CommercialProfileSeverity.Critical,
            'profile.partyId',
            'Customer relationship partyId mismatch.',
          ),
        );
      }
      if (
        cr.customerRelationshipId !== input.scope.customerRelationshipId ||
        cr.customerId !== input.scope.customerId
      ) {
        findings.push(
          makeFinding(
            CommercialProfileErrorCode.RelationshipMismatch,
            CommercialProfileSeverity.Error,
            'profile.scope',
            'Scope does not match supplied CustomerRelationshipRecord.',
          ),
        );
      }
    }
  } else {
    findings.push(
      makeFinding(
        CommercialProfileErrorCode.InvalidScope,
        CommercialProfileSeverity.Error,
        'profile.scope.scopeKind',
        'scopeKind must be "supplier" or "customer".',
      ),
    );
  }

  if (typeof input.lifecycleStatus !== 'string' || !LIFECYCLE_SET.has(input.lifecycleStatus)) {
    findings.push(
      makeFinding(
        CommercialProfileErrorCode.InvalidLifecycleState,
        CommercialProfileSeverity.Error,
        'profile.lifecycleStatus',
        'Invalid lifecycleStatus.',
      ),
    );
  }
  if (
    typeof input.policyResolutionState !== 'string' ||
    !POLICY_RESOLUTION_SET.has(input.policyResolutionState)
  ) {
    findings.push(
      makeFinding(
        CommercialProfileErrorCode.PolicyUnresolved,
        CommercialProfileSeverity.Error,
        'profile.policyResolutionState',
        'Invalid policyResolutionState.',
      ),
    );
  }
  if (typeof input.completeness !== 'string' || !COMPLETENESS_SET.has(input.completeness)) {
    findings.push(
      makeFinding(
        CommercialProfileErrorCode.InvalidCompletenessState,
        CommercialProfileSeverity.Error,
        'profile.completeness',
        'Invalid EvidenceCompletenessState.',
      ),
    );
  }
  if (typeof input.version !== 'number' || !Number.isInteger(input.version) || input.version < 1) {
    findings.push(
      makeFinding(
        CommercialProfileErrorCode.InvalidVersion,
        CommercialProfileSeverity.Error,
        'profile.version',
        'version must be a positive integer.',
      ),
    );
  }

  validateCurrency(input.currencyCode, input.currencyPolicyState, 'profile', findings);
  validateEffectiveWindow(input.effectiveWindow, 'profile.effectiveWindow', findings);
  validateCreditTermsEvidence(input.creditTermsEvidence, 'profile.creditTermsEvidence', findings);
  validateIdArray(input.supplierOfferIds, 'profile.supplierOfferIds', findings);
  validateIdArray(input.priceListIds, 'profile.priceListIds', findings);
  validateP43ChildRefs(input.p43ChildRefs, 'profile.p43ChildRefs', findings);
  validateCustomerPlaceholders(
    input.customerTermPlaceholders,
    'profile.customerTermPlaceholders',
    findings,
  );
  validateSnapshotInternal(input.currentSnapshot, 'profile.currentSnapshot', findings);

  // Ensure currentSnapshot stays aligned with parent profile identity/version/currency
  if (isPlainObject(input.currentSnapshot)) {
    if (input.currentSnapshot.profileRefId !== input.profileRefId) {
      findings.push(
        makeFinding(
          CommercialProfileErrorCode.InvalidSnapshotChain,
          CommercialProfileSeverity.Error,
          'profile.currentSnapshot.profileRefId',
          'currentSnapshot.profileRefId must match profileRefId.',
        ),
      );
    }
    if (input.currentSnapshot.tenantId !== input.tenantId) {
      findings.push(
        makeFinding(
          CommercialProfileErrorCode.TenantMismatch,
          CommercialProfileSeverity.Critical,
          'profile.currentSnapshot.tenantId',
          'currentSnapshot.tenantId must match tenantId.',
        ),
      );
    }
    if (input.currentSnapshot.version !== input.version) {
      findings.push(
        makeFinding(
          CommercialProfileErrorCode.InvalidVersion,
          CommercialProfileSeverity.Error,
          'profile.currentSnapshot.version',
          'currentSnapshot.version must match profile.version.',
        ),
      );
    }
    if (input.currentSnapshot.currencyCode !== input.currencyCode) {
      findings.push(
        makeFinding(
          CommercialProfileErrorCode.InvalidCurrency,
          CommercialProfileSeverity.Error,
          'profile.currentSnapshot.currencyCode',
          'currentSnapshot.currencyCode must match profile.currencyCode.',
        ),
      );
    }
  }

  // Validate unresolved owner decision wrappers
  if (!Array.isArray(input.unresolvedPolicyInputs)) {
    findings.push(
      makeFinding(
        CommercialProfileErrorCode.PolicyUnresolved,
        CommercialProfileSeverity.Error,
        'profile.unresolvedPolicyInputs',
        'unresolvedPolicyInputs must be an array.',
      ),
    );
  } else {
    for (let i = 0; i < input.unresolvedPolicyInputs.length; i++) {
      const piRes = validatePartyOwnerDecisionInput(input.unresolvedPolicyInputs[i]);
      if (!piRes.valid) {
        findings.push(
          makeFinding(
            CommercialProfileErrorCode.PolicyUnresolved,
            CommercialProfileSeverity.Error,
            `profile.unresolvedPolicyInputs[${i}]`,
            'Invalid PartyOwnerDecisionInput.',
          ),
        );
      }
    }
  }

  // Enforce non-PKR or customer placeholders cannot falsely claim OWNER_RATIFIED without ratified input
  const hasCustomerPlaceholders =
    Array.isArray(input.customerTermPlaceholders) && input.customerTermPlaceholders.length > 0;
  if (
    (input.currencyCode !== SUPPORTED_COST_CURRENCY || hasCustomerPlaceholders) &&
    input.policyResolutionState === 'POLICY_NOT_REQUIRED_REFERENCE_ONLY'
  ) {
    findings.push(
      makeFinding(
        CommercialProfileErrorCode.PolicyUnresolved,
        CommercialProfileSeverity.Error,
        'profile.policyResolutionState',
        'Profiles with non-PKR currency or customer term placeholders cannot claim POLICY_NOT_REQUIRED_REFERENCE_ONLY.',
      ),
    );
  }

  validateProvenance(input.provenance, 'profile.provenance', findings);
  validateNonClaims(input.nonClaims, 'profile.nonClaims', findings);

  return buildResult(findings, input as unknown as CommercialProfileRefRecord);
}

// ---------------------------------------------------------------------------
// 2. Overlapping Active Effective Window Check (Local Caller-Supplied Only)
// ---------------------------------------------------------------------------

function scopeIdentityKey(profile: CommercialProfileRefRecord): string {
  if (profile.scope.scopeKind === 'supplier') {
    return `supplier:${profile.scope.supplierRelationshipId}:${profile.scope.supplierId}`;
  }
  return `customer:${profile.scope.customerRelationshipId}:${profile.scope.customerId}`;
}

export function validateCommercialProfileEffectiveWindowOverlap(
  tenantId: TenantId,
  candidate: CommercialProfileRefRecord,
  existingProfiles: readonly CommercialProfileRefRecord[],
): CommercialProfileOverlapCheckResult {
  const findings: CommercialProfileFinding[] = [];
  const conflicts: CommercialProfileRefId[] = [];
  const candidateScopeKey = scopeIdentityKey(candidate);

  for (const existing of existingProfiles) {
    if (existing.tenantId !== tenantId) continue;
    if (existing.profileRefId === candidate.profileRefId) {
      conflicts.push(existing.profileRefId);
      findings.push(
        makeFinding(
          CommercialProfileErrorCode.DuplicateProfileRef,
          CommercialProfileSeverity.Error,
          'profileRefId',
          `Duplicate profileRefId "${candidate.profileRefId}" in caller-supplied scope.`,
        ),
      );
      continue;
    }
    if (existing.lifecycleStatus !== 'active' || candidate.lifecycleStatus !== 'active') continue;
    if (existing.partyId !== candidate.partyId) continue;
    if (scopeIdentityKey(existing) !== candidateScopeKey) continue;
    if (windowsOverlap(existing.effectiveWindow, candidate.effectiveWindow)) {
      conflicts.push(existing.profileRefId);
      findings.push(
        makeFinding(
          CommercialProfileErrorCode.OverlappingEffectiveWindow,
          CommercialProfileSeverity.Error,
          'effectiveWindow',
          `Active effective window overlaps with existing profile "${existing.profileRefId}".`,
        ),
      );
    }
  }

  return Object.freeze({
    valid: findings.length === 0,
    uniquenessScope: 'LOCAL_CALLER_SUPPLIED_ONLY',
    isDatabaseUnique: false,
    conflictingProfileRefIds: Object.freeze(conflicts),
    findings: Object.freeze(findings),
  });
}

// ---------------------------------------------------------------------------
// 3. Immutable Historical Term Snapshot Guard
// ---------------------------------------------------------------------------

function snapshotContentKey(s: CommercialTermSnapshotRecord): string {
  return JSON.stringify({
    currencyCode: s.currencyCode,
    currencyPolicyState: s.currencyPolicyState,
    validFrom: s.effectiveWindow.validFrom,
    validUntil: s.effectiveWindow.validUntil,
    creditTermsEvidence: s.creditTermsEvidence,
    supplierOfferIds: s.supplierOfferIds,
    priceListIds: s.priceListIds,
    p43ChildRefs: s.p43ChildRefs,
    customerTermPlaceholders: s.customerTermPlaceholders,
  });
}

export function validateCommercialTermSnapshotImmutability(
  previousSnapshot: CommercialTermSnapshotRecord,
  nextSnapshot: CommercialTermSnapshotRecord,
): CommercialProfileValidationResult<true> {
  const findings: CommercialProfileFinding[] = [];

  if (
    previousSnapshot.tenantId !== nextSnapshot.tenantId ||
    previousSnapshot.profileRefId !== nextSnapshot.profileRefId
  ) {
    findings.push(
      makeFinding(
        CommercialProfileErrorCode.InvalidSnapshotChain,
        CommercialProfileSeverity.Critical,
        'nextSnapshot',
        'Snapshot tenantId or profileRefId mismatch.',
      ),
    );
  }

  const sameContent = snapshotContentKey(previousSnapshot) === snapshotContentKey(nextSnapshot);

  // Superseded or historical_locked snapshots cannot be modified at all
  if (
    (previousSnapshot.snapshotStatus === 'superseded' ||
      previousSnapshot.snapshotStatus === 'historical_locked') &&
    nextSnapshot.snapshotId === previousSnapshot.snapshotId &&
    (!sameContent || nextSnapshot.version !== previousSnapshot.version)
  ) {
    findings.push(
      makeFinding(
        CommercialProfileErrorCode.HistoricalSnapshotImmutable,
        CommercialProfileSeverity.Critical,
        'nextSnapshot',
        `Historical snapshot "${previousSnapshot.snapshotId}" (${previousSnapshot.snapshotStatus}) is strictly immutable.`,
      ),
    );
  } else if (nextSnapshot.snapshotId === previousSnapshot.snapshotId && !sameContent) {
    findings.push(
      makeFinding(
        CommercialProfileErrorCode.HistoricalSnapshotImmutable,
        CommercialProfileSeverity.Critical,
        'nextSnapshot.snapshotId',
        'Modifying term snapshot in place is forbidden; create a new snapshotId with supersedesSnapshotId.',
      ),
    );
  } else if (nextSnapshot.snapshotId !== previousSnapshot.snapshotId) {
    if (nextSnapshot.supersedesSnapshotId !== previousSnapshot.snapshotId) {
      findings.push(
        makeFinding(
          CommercialProfileErrorCode.InvalidSnapshotChain,
          CommercialProfileSeverity.Error,
          'nextSnapshot.supersedesSnapshotId',
          `New snapshot must declare supersedesSnapshotId "${previousSnapshot.snapshotId}".`,
        ),
      );
    }
    if (nextSnapshot.version !== previousSnapshot.version + 1) {
      findings.push(
        makeFinding(
          CommercialProfileErrorCode.InvalidVersion,
          CommercialProfileSeverity.Error,
          'nextSnapshot.version',
          `nextSnapshot.version must equal ${previousSnapshot.version + 1}.`,
        ),
      );
    }
  }

  return buildResult(findings, true);
}

// ---------------------------------------------------------------------------
// 4. Policy Status Evaluator (Never Invents Credit/Pricing/Tax/FX Policies)
// ---------------------------------------------------------------------------

export function evaluateCommercialProfilePolicyStatus(
  profile: CommercialProfileRefRecord,
): CommercialProfilePolicyEvaluationResult {
  const findings: CommercialProfileFinding[] = [];
  const unresolvedTopics: CommercialProfileUnresolvedTopic[] = [];

  if (profile.currencyCode !== SUPPORTED_COST_CURRENCY) {
    unresolvedTopics.push('non_pkr_fx_conversion_policy');
    findings.push(
      makeFinding(
        CommercialProfileErrorCode.NonPkrPolicyUnresolved,
        CommercialProfileSeverity.Warning,
        'currencyCode',
        `Currency "${profile.currencyCode}" requires owner FX policy (P5-OD-13 / OD-06).`,
      ),
    );
  }

  for (const placeholder of profile.customerTermPlaceholders) {
    if (placeholder.termKind === 'payment_terms_placeholder') {
      unresolvedTopics.push('customer_payment_terms_policy');
    } else if (placeholder.termKind === 'credit_limit_placeholder') {
      unresolvedTopics.push('credit_limit_policy');
    } else if (placeholder.termKind === 'discount_tier_placeholder') {
      unresolvedTopics.push('discount_and_rebate_policy');
    } else if (placeholder.termKind === 'tax_profile_placeholder') {
      unresolvedTopics.push('tax_rate_and_recoverability_policy');
    } else if (placeholder.termKind === 'fx_currency_placeholder') {
      unresolvedTopics.push('non_pkr_fx_conversion_policy');
    } else if (placeholder.termKind === 'scheme_eligibility_placeholder') {
      unresolvedTopics.push('scheme_stacking_policy');
    }
  }

  const hasUnratifiedDecision = profile.unresolvedPolicyInputs.some(
    (d) => !d.isRatifiedByOwner || d.resolutionState !== 'EXPLICIT_CALLER_SUPPLIED',
  );
  const uniqueTopics = Array.from(new Set(unresolvedTopics)).sort(asciiCompare);

  const status =
    uniqueTopics.length > 0 ||
    hasUnratifiedDecision ||
    profile.policyResolutionState === 'UNRESOLVED_POLICY_REQUIRED'
      ? 'UNRESOLVED_POLICY_REQUIRED'
      : profile.policyResolutionState;

  return Object.freeze({
    status,
    currencyPolicyState:
      profile.currencyCode === SUPPORTED_COST_CURRENCY
        ? 'SUPPORTED_PKR'
        : 'UNRESOLVED_POLICY_REQUIRED',
    unresolvedTopics: Object.freeze(uniqueTopics),
    fxConversionAllowed: false,
    inventedDefaultsApplied: false,
    findings: Object.freeze(findings),
    nonClaims: COMMERCIAL_PROFILE_NON_CLAIMS,
  });
}

// ---------------------------------------------------------------------------
// 5. Deterministic Lifecycle Transition Validator
// ---------------------------------------------------------------------------

export function validateCommercialProfileTransition(
  request: CommercialProfileTransitionRequest,
): CommercialProfileValidationResult<CommercialProfileTransitionEvent> {
  const findings: CommercialProfileFinding[] = [];
  checkNoAiParity(findings);

  const {
    currentProfile,
    partyRecord,
    partyHoldEvidence,
    supplierRelationship,
    customerRelationship,
    targetStatus,
    expectedVersion,
    nextVersion,
    idempotencyKey,
    priorSubmittedIdempotencyKeys,
    reasonDetail,
    requiredPermission,
    submitterActorId,
    approvalEvidence,
    effectiveAtIso,
    referenceTimeIso,
    actor,
    tenantContext,
  } = request;

  if (tenantContext.source === 'header_unverified') {
    findings.push(
      makeFinding(
        CommercialProfileErrorCode.TenantContextUnverified,
        CommercialProfileSeverity.Critical,
        'tenantContext.source',
        'header_unverified tenant context denied.',
      ),
    );
  }
  if (
    tenantContext.tenantId !== currentProfile.tenantId ||
    actor.tenantId !== currentProfile.tenantId ||
    partyRecord.tenantId !== currentProfile.tenantId
  ) {
    findings.push(
      makeFinding(
        CommercialProfileErrorCode.TenantMismatch,
        CommercialProfileSeverity.Critical,
        'tenantId',
        'Cross-tenant mismatch across profile, Party, actor, or tenantContext.',
      ),
    );
  }
  if (currentProfile.partyId !== partyRecord.partyId) {
    findings.push(
      makeFinding(
        CommercialProfileErrorCode.PartyMismatch,
        CommercialProfileSeverity.Critical,
        'currentProfile.partyId',
        'Profile partyId does not match supplied Party record.',
      ),
    );
  }
  if (currentProfile.scope.scopeKind === 'supplier' && supplierRelationship !== null) {
    if (
      supplierRelationship.tenantId !== currentProfile.tenantId ||
      supplierRelationship.partyId !== currentProfile.partyId ||
      supplierRelationship.supplierRelationshipId !== currentProfile.scope.supplierRelationshipId ||
      supplierRelationship.supplierId !== currentProfile.scope.supplierId
    ) {
      findings.push(
        makeFinding(
          CommercialProfileErrorCode.RelationshipMismatch,
          CommercialProfileSeverity.Error,
          'supplierRelationship',
          'Supplied supplierRelationship does not match profile scope.',
        ),
      );
    }
  }
  if (currentProfile.scope.scopeKind === 'customer' && customerRelationship !== null) {
    if (
      customerRelationship.tenantId !== currentProfile.tenantId ||
      customerRelationship.partyId !== currentProfile.partyId ||
      customerRelationship.customerRelationshipId !== currentProfile.scope.customerRelationshipId ||
      customerRelationship.customerId !== currentProfile.scope.customerId
    ) {
      findings.push(
        makeFinding(
          CommercialProfileErrorCode.RelationshipMismatch,
          CommercialProfileSeverity.Error,
          'customerRelationship',
          'Supplied customerRelationship does not match profile scope.',
        ),
      );
    }
  }
  if (actor.actorKind === ActorKind.AiAgent) {
    findings.push(
      makeFinding(
        CommercialProfileErrorCode.AiAuthorityForbidden,
        CommercialProfileSeverity.Critical,
        'actor.actorKind',
        'AI actors are denied commercial profile mutations under NO_AI.',
      ),
    );
  }
  if (
    !LIFECYCLE_SET.has(currentProfile.lifecycleStatus) ||
    !LIFECYCLE_SET.has(targetStatus)
  ) {
    findings.push(
      makeFinding(
        CommercialProfileErrorCode.InvalidLifecycleState,
        CommercialProfileSeverity.Error,
        'targetStatus',
        'Invalid lifecycle status.',
      ),
    );
    return buildResult<CommercialProfileTransitionEvent>(findings, null);
  }
  if (currentProfile.lifecycleStatus === targetStatus) {
    findings.push(
      makeFinding(
        CommercialProfileErrorCode.SelfTransitionRejected,
        CommercialProfileSeverity.Error,
        'targetStatus',
        `Self-transition "${targetStatus}" is rejected.`,
      ),
    );
    return buildResult<CommercialProfileTransitionEvent>(findings, null);
  }
  if (TERMINAL_SET.has(currentProfile.lifecycleStatus)) {
    findings.push(
      makeFinding(
        CommercialProfileErrorCode.TerminalStateLocked,
        CommercialProfileSeverity.Error,
        'currentProfile.lifecycleStatus',
        `Terminal state "${currentProfile.lifecycleStatus}" permits zero outgoing transitions.`,
      ),
    );
    return buildResult<CommercialProfileTransitionEvent>(findings, null);
  }

  const rule = TRANSITION_LOOKUP.get(`${currentProfile.lifecycleStatus}->${targetStatus}`);
  if (!rule) {
    findings.push(
      makeFinding(
        CommercialProfileErrorCode.IllegalLifecycleTransition,
        CommercialProfileSeverity.Error,
        'targetStatus',
        `Illegal transition "${currentProfile.lifecycleStatus} -> ${targetStatus}".`,
      ),
    );
    return buildResult<CommercialProfileTransitionEvent>(findings, null);
  }

  if (
    requiredPermission !== rule.requiredPermission ||
    !actor.permissions.includes(rule.requiredPermission)
  ) {
    findings.push(
      makeFinding(
        CommercialProfileErrorCode.PermissionDenied,
        CommercialProfileSeverity.Error,
        'requiredPermission',
        `Missing required provisional permission "${rule.requiredPermission}".`,
      ),
    );
  }
  if (rule.requiresSegregationOfDuties) {
    if (submitterActorId === null || submitterActorId === actor.actorId) {
      findings.push(
        makeFinding(
          CommercialProfileErrorCode.SegregationOfDutiesViolation,
          CommercialProfileSeverity.Error,
          'submitterActorId',
          'SoD violation: approver must differ from submitterActorId.',
        ),
      );
    }
  }
  if (
    !Number.isInteger(expectedVersion) ||
    expectedVersion < 1 ||
    expectedVersion !== currentProfile.version
  ) {
    findings.push(
      makeFinding(
        CommercialProfileErrorCode.StaleVersion,
        CommercialProfileSeverity.Error,
        'expectedVersion',
        `Stale expectedVersion (${expectedVersion}); current is ${currentProfile.version}.`,
      ),
    );
  }
  if (!Number.isInteger(nextVersion) || nextVersion !== currentProfile.version + 1) {
    findings.push(
      makeFinding(
        CommercialProfileErrorCode.InvalidVersion,
        CommercialProfileSeverity.Error,
        'nextVersion',
        `nextVersion must equal ${currentProfile.version + 1}.`,
      ),
    );
  }
  if (!isSafeString(idempotencyKey, MAX_COMM_PROFILE_ID_LENGTH) || !SAFE_ID_PATTERN.test(idempotencyKey)) {
    findings.push(
      makeFinding(
        CommercialProfileErrorCode.InvalidIdentifier,
        CommercialProfileSeverity.Error,
        'idempotencyKey',
        'Invalid idempotencyKey.',
      ),
    );
  } else if (priorSubmittedIdempotencyKeys.includes(idempotencyKey)) {
    findings.push(
      makeFinding(
        CommercialProfileErrorCode.ReplayedTransition,
        CommercialProfileSeverity.Error,
        'idempotencyKey',
        'Replayed idempotencyKey rejected (local check only).',
      ),
    );
  }
  if (!isValidIsoDateTime(effectiveAtIso)) {
    findings.push(
      makeFinding(
        CommercialProfileErrorCode.InvalidEffectiveDateRange,
        CommercialProfileSeverity.Error,
        'effectiveAtIso',
        'Invalid effectiveAtIso.',
      ),
    );
  } else if (asciiCompare(effectiveAtIso, currentProfile.provenance.updatedAtIso) < 0) {
    findings.push(
      makeFinding(
        CommercialProfileErrorCode.TimestampRegression,
        CommercialProfileSeverity.Error,
        'effectiveAtIso',
        'effectiveAtIso cannot precede current profile updatedAtIso.',
      ),
    );
  }
  if (!isSafeString(reasonDetail, MAX_COMM_PROFILE_REASON_LENGTH)) {
    findings.push(
      makeFinding(
        CommercialProfileErrorCode.MissingRequiredEvidence,
        CommercialProfileSeverity.Error,
        'reasonDetail',
        'Transition requires non-empty reasonDetail.',
      ),
    );
  }

  // Enforce strict approval status & subjectId bindings when approvalEvidence is supplied
  if (approvalEvidence !== null) {
    const appRes = validatePartyApprovalEvidence(
      approvalEvidence,
      currentProfile.tenantId,
      referenceTimeIso,
    );
    if (
      !appRes.valid ||
      approvalEvidence.status !== 'approved' ||
      (approvalEvidence.subjectType === 'party_hold_release' &&
        approvalEvidence.subjectId !== partyRecord.partyId)
    ) {
      findings.push(
        makeFinding(
          CommercialProfileErrorCode.InvalidApprovalEvidence,
          CommercialProfileSeverity.Error,
          'approvalEvidence',
          'Supplied approvalEvidence failed P5.2 validation, approved status check, or subjectId binding.',
        ),
      );
    }
  }

  if (PARTY_TERMINAL_STATES.has(partyRecord.lifecycleStatus) && rule.blocksOnPartyHold) {
    findings.push(
      makeFinding(
        CommercialProfileErrorCode.PartyTerminalOrSuperseded,
        CommercialProfileSeverity.Error,
        'partyRecord.lifecycleStatus',
        `Cannot activate profile while owning Party is "${partyRecord.lifecycleStatus}".`,
      ),
    );
  }

  const holdActive =
    partyRecord.lifecycleStatus === 'restricted_hold' ||
    (partyHoldEvidence !== null &&
      partyHoldEvidence.tenantId === currentProfile.tenantId &&
      partyHoldEvidence.partyId === currentProfile.partyId &&
      partyHoldEvidence.isHoldActive);
  if (rule.blocksOnPartyHold && holdActive) {
    const validRelease =
      approvalEvidence !== null &&
      approvalEvidence.subjectType === 'party_hold_release' &&
      approvalEvidence.subjectId === partyRecord.partyId &&
      approvalEvidence.tenantId === currentProfile.tenantId &&
      approvalEvidence.status === 'approved' &&
      approvalEvidence.approverActorId !== approvalEvidence.submitterActorId &&
      approvalEvidence.approverActorKind !== ActorKind.AiAgent &&
      validatePartyApprovalEvidence(approvalEvidence, currentProfile.tenantId, referenceTimeIso)
        .valid;
    if (!validRelease) {
      findings.push(
        makeFinding(
          CommercialProfileErrorCode.PartyHoldRestricted,
          CommercialProfileSeverity.Error,
          'partyHoldEvidence',
          'Active PARTY_HOLD blocks profile activation without approved party_hold_release SoD approval bound to partyId.',
        ),
      );
    }
  }

  const hasBlocking = findings.some(
    (f) =>
      f.severity === CommercialProfileSeverity.Error ||
      f.severity === CommercialProfileSeverity.Critical,
  );
  if (hasBlocking) {
    return buildResult<CommercialProfileTransitionEvent>(findings, null);
  }

  const event: CommercialProfileTransitionEvent = deepFreeze({
    eventId: `comm-prof-evt-${currentProfile.profileRefId}-v${nextVersion}` as CommercialProfileTransitionEventId,
    tenantId: currentProfile.tenantId,
    profileRefId: currentProfile.profileRefId,
    partyId: currentProfile.partyId,
    scopeKind: currentProfile.scope.scopeKind,
    previousStatus: currentProfile.lifecycleStatus,
    nextStatus: targetStatus as CommercialProfileLifecycleStatus,
    previousVersion: currentProfile.version,
    nextVersion,
    actorId: actor.actorId,
    actorKind: actor.actorKind,
    reasonDetail,
    idempotencyKey,
    effectiveAtIso,
    partyStatusMutated: false,
    relationshipStatusMutated: false,
    p4AuthorityMutated: false,
    isDurableIdempotency: false,
    isPersistedAuditRecord: false,
  });

  return buildResult(findings, event);
}
