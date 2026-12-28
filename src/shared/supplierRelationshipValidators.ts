/**
 * DISTROVA — P5.3: Pure Deterministic Validators for Supplier Relationship
 * Contracts, Lifecycle Transitions, and Party-Hold Integration.
 *
 * Schema Version: `p5.3.v1`
 *
 * STRICT PURITY & SECURITY GUARANTEES:
 * - Zero `Date.now`, `new Date`, `Math.random`, `.localeCompare`, `node:crypto`,
 *   `fetch`, DB, ORM, locks, or filesystem calls. Browser-safe isomorphic TS.
 * - Reuses P5.2 `validatePartyGovernanceRequest`, `validatePartyApprovalEvidence`,
 *   `validatePartyIdentityRecord`, `validatePartyOwnerDecisionInput` verbatim.
 * - Reuses P4.3 `SUPPLIER_LIFECYCLE_TRANSITIONS`, `SUPPLIER_TERMINAL_STATES`,
 *   `SupplierClassification`, `SupplierLifecycleStatus`, `SupplierVerificationStatus`.
 * - Enforces `CoreDistribution` `AiAuthorityLevel.None` (`NO_AI`) parity.
 * - Does NOT claim persistence, distributed uniqueness, or durable audit storage.
 */

import { AiAuthorityLevel } from './constants.ts';
import {
  DISALLOWED_PARTY_PII_FIELDS,
  PARTY_EVIDENCE_COMPLETENESS_STATES,
} from './partyIdentityContracts.ts';
import {
  validatePartyApprovalEvidence,
  validatePartyGovernanceRequest,
  validatePartyIdentityRecord,
  validatePartyOwnerDecisionInput,
} from './partyIdentityValidators.ts';
import { ActorKind, type TenantId } from './security.ts';
import {
  SupplierClassification,
  SupplierLifecycleStatus,
  SupplierVerificationStatus,
} from './supplierIdentityContracts.ts';
import {
  MAX_SUPPLIER_REL_COLLECTION_SIZE,
  MAX_SUPPLIER_REL_ID_LENGTH,
  MAX_SUPPLIER_REL_NESTING_DEPTH,
  MAX_SUPPLIER_REL_REASON_LENGTH,
  MAX_SUPPLIER_REL_SCANNED_NODES,
  MAX_SUPPLIER_REL_TEXT_LENGTH,
  SUPPLIER_LIFECYCLE_TRANSITIONS,
  SUPPLIER_RELATIONSHIP_CONTRACT_VERSION,
  SUPPLIER_RELATIONSHIP_NON_CLAIMS,
  SUPPLIER_TERMINAL_STATES,
  SupplierRelationshipErrorCode,
  SupplierRelationshipSeverity,
  type SupplierRelationshipFinding,
  type SupplierRelationshipNonClaims,
  type SupplierRelationshipRecord,
  type SupplierRelationshipTransitionEvent,
  type SupplierRelationshipTransitionRequest,
  type SupplierRelationshipUniquenessCheckInput,
  type SupplierRelationshipValidationResult,
} from './supplierRelationshipContracts.ts';

// ---------------------------------------------------------------------------
// Strict Allowlists & Enum Sets
// ---------------------------------------------------------------------------

const FORBIDDEN_PROTO_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const NORMALIZED_DISALLOWED_PII_KEYS = new Set(
  Array.from(DISALLOWED_PARTY_PII_FIELDS, (k) => k.toLowerCase()),
);

const SUPPLIER_CLASSIFICATIONS = new Set<string>(Object.values(SupplierClassification));
const SUPPLIER_LIFECYCLE_VALUES = new Set<string>(Object.values(SupplierLifecycleStatus));
const SUPPLIER_VERIFICATION_VALUES = new Set<string>(Object.values(SupplierVerificationStatus));
const COMPLETENESS_STATES = new Set<string>(PARTY_EVIDENCE_COMPLETENESS_STATES);
const TERMINAL_STATES = new Set<string>(SUPPLIER_TERMINAL_STATES);

const STRATEGIC_TIERS = new Set<string>([
  'standard',
  'preferred',
  'strategic_partner',
  'backup_only',
]);

const COMMERCIAL_STATUSES = new Set<string>([
  'NO_COMMERCIAL_REFS',
  'UNVERIFIED_REFS_ONLY',
  'PENDING_POLICY_RATIFICATION',
]);

const CONTACT_ROLE_SCOPES = new Set<string>([
  'procurement_orders',
  'dispatch_asn',
  'quality_claims',
  'billing_inquiry',
]);

const CONTACT_CHANNEL_TYPES = new Set<string>([
  'business_phone',
  'business_email',
  'portal_ref',
]);

const TRANSITION_REASON_CODES = new Set<string>([
  'SUBMIT_FOR_REVIEW',
  'RETURN_TO_DRAFT',
  'ACTIVATE_AFTER_REVIEW',
  'DEACTIVATE_REQUESTED',
  'REACTIVATE_APPROVED',
  'SUSPEND_FOR_REVIEW',
  'REINSTATE_CLEARED',
  'BLOCK_ESCALATION',
  'UNBLOCK_TO_SUSPENDED',
  'ARCHIVE_FINAL',
]);

const SUP_REL_ALLOWED_KEYS = new Set([
  'supplierRelationshipId',
  'tenantId',
  'partyId',
  'supplierId',
  'classification',
  'coverage',
  'strategicDesignation',
  'lifecycleStatus',
  'verificationStatus',
  'verificationEvidenceRefs',
  'commercialStatus',
  'commercialEvidenceRefs',
  'contactRefs',
  'effectiveWindow',
  'completeness',
  'version',
  'provenance',
  'unresolvedPolicyInputs',
  'nonClaims',
]);

const COVERAGE_ALLOWED_KEYS = new Set([
  'categoryIds',
  'principalIds',
  'brandIds',
  'productIds',
  'warehouseScope',
]);

const DESIGNATION_ALLOWED_KEYS = new Set([
  'tier',
  'rationale',
  'effectiveWindow',
  'approvalEvidence',
  'isAutomatedRanking',
  'isPerformanceProof',
  'isQualityProof',
  'isAuthorizationProof',
]);

const CONTACT_REF_ALLOWED_KEYS = new Set([
  'contactRefId',
  'partyId',
  'roleScope',
  'businessChannelType',
  'isAuthorizedRepresentative',
  'authorizationEvidenceRef',
  'isPersonalPii',
]);

const COMMERCIAL_REFS_ALLOWED_KEYS = new Set([
  'offerRefs',
  'priceListRefs',
  'purchaseOrderRefs',
  'approvalRefs',
  'asnRefs',
  'shipmentRefs',
  'goodsReceiptRefs',
  'inspectionRefs',
  'acceptanceDecisionRefs',
  'invoiceMatchRunRefs',
  'costEvidenceRefs',
  'completeness',
  'verificationStatus',
  'duplicatesP4Authority',
  'isVerifiedByReferenceAlone',
]);

const COMMERCIAL_ARRAY_FIELDS = [
  'offerRefs',
  'priceListRefs',
  'purchaseOrderRefs',
  'approvalRefs',
  'asnRefs',
  'shipmentRefs',
  'goodsReceiptRefs',
  'inspectionRefs',
  'acceptanceDecisionRefs',
  'invoiceMatchRunRefs',
  'costEvidenceRefs',
] as const;

const EFFECTIVE_WINDOW_ALLOWED_KEYS = new Set(['validFrom', 'validUntil']);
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

const HISTORY_ALLOWED_KEYS = new Set([
  'eventId',
  'supplierRelationshipId',
  'tenantId',
  'partyId',
  'supplierId',
  'previousStatus',
  'nextStatus',
  'previousVersion',
  'nextVersion',
  'actorId',
  'actorKind',
  'reasonCode',
  'reasonDetail',
  'evidenceRefs',
  'approvalEvidence',
  'idempotencyKey',
  'effectiveAtIso',
  'isPersistedAuditRecord',
]);

const SAFE_ID_PATTERN = /^[a-zA-Z0-9._:/-]{1,128}$/;
const ISO_DATETIME_PATTERN =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/;
const ISO_DATE_ONLY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

// ---------------------------------------------------------------------------
// Internal Helpers
// ---------------------------------------------------------------------------

function makeFinding(
  code: SupplierRelationshipErrorCode,
  severity: SupplierRelationshipSeverity,
  field: string,
  message: string,
): SupplierRelationshipFinding {
  return Object.freeze({ code, severity, field, message });
}

function buildResult<TValue>(
  findings: readonly SupplierRelationshipFinding[],
  value: TValue | null,
): SupplierRelationshipValidationResult<TValue> {
  const hasBlocking = findings.some(
    (f) =>
      f.severity === SupplierRelationshipSeverity.Error ||
      f.severity === SupplierRelationshipSeverity.Critical,
  );
  return Object.freeze({
    valid: !hasBlocking,
    value: hasBlocking ? null : value,
    findings: Object.freeze([...findings]),
    contractVersion: SUPPLIER_RELATIONSHIP_CONTRACT_VERSION,
    nonClaims: SUPPLIER_RELATIONSHIP_NON_CLAIMS,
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

function scanHostileInput(
  value: unknown,
  rootPath: string,
  findings: SupplierRelationshipFinding[],
  seen = new WeakSet<object>(),
  depth = 0,
  counter = { nodes: 0 },
): void {
  if (depth > MAX_SUPPLIER_REL_NESTING_DEPTH) {
    findings.push(
      makeFinding(
        SupplierRelationshipErrorCode.DepthOrNodeLimitExceeded,
        SupplierRelationshipSeverity.Critical,
        rootPath,
        `Input nesting depth exceeds maximum (${MAX_SUPPLIER_REL_NESTING_DEPTH}).`,
      ),
    );
    return;
  }
  counter.nodes += 1;
  if (counter.nodes > MAX_SUPPLIER_REL_SCANNED_NODES) {
    findings.push(
      makeFinding(
        SupplierRelationshipErrorCode.DepthOrNodeLimitExceeded,
        SupplierRelationshipSeverity.Critical,
        rootPath,
        `Input node count exceeds maximum (${MAX_SUPPLIER_REL_SCANNED_NODES}).`,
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
        SupplierRelationshipErrorCode.CircularReference,
        SupplierRelationshipSeverity.Critical,
        rootPath,
        'Circular reference detected.',
      ),
    );
    return;
  }
  seen.add(value);
  try {
    if (Array.isArray(value)) {
      if (value.length > MAX_SUPPLIER_REL_COLLECTION_SIZE) {
        findings.push(
          makeFinding(
            SupplierRelationshipErrorCode.CollectionLimitExceeded,
            SupplierRelationshipSeverity.Error,
            rootPath,
            `Array length exceeds maximum (${MAX_SUPPLIER_REL_COLLECTION_SIZE}).`,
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
          SupplierRelationshipErrorCode.MalformedInput,
          SupplierRelationshipSeverity.Error,
          rootPath,
          'Expected a plain object.',
        ),
      );
      return;
    }
    for (const key of Object.getOwnPropertyNames(value)) {
      const p = `${rootPath}.${key}`;
      if (FORBIDDEN_PROTO_KEYS.has(key)) {
        findings.push(
          makeFinding(
            SupplierRelationshipErrorCode.PrototypePollutionKey,
            SupplierRelationshipSeverity.Critical,
            p,
            'Forbidden prototype-pollution key detected.',
          ),
        );
        continue;
      }
      if (NORMALIZED_DISALLOWED_PII_KEYS.has(key.toLowerCase())) {
        findings.push(
          makeFinding(
            SupplierRelationshipErrorCode.DisallowedPiiField,
            SupplierRelationshipSeverity.Error,
            p,
            'Disallowed sensitive personal-data field rejected.',
          ),
        );
        continue;
      }
      const desc = Object.getOwnPropertyDescriptor(value, key);
      if (desc && (desc.get !== undefined || desc.set !== undefined)) {
        findings.push(
          makeFinding(
            SupplierRelationshipErrorCode.AccessorPropertyForbidden,
            SupplierRelationshipSeverity.Critical,
            p,
            'Getter/setter accessors are forbidden.',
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
  findings: SupplierRelationshipFinding[],
): void {
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) {
      findings.push(
        makeFinding(
          SupplierRelationshipErrorCode.UnknownField,
          SupplierRelationshipSeverity.Error,
          `${path}.${key}`,
          `Unknown field "${key}" rejected by p5.3.v1 allowlist.`,
        ),
      );
    }
  }
}

function validateStringIdArray(
  raw: unknown,
  path: string,
  findings: SupplierRelationshipFinding[],
): void {
  if (!Array.isArray(raw)) {
    findings.push(
      makeFinding(SupplierRelationshipErrorCode.MalformedInput, SupplierRelationshipSeverity.Error, path, 'Expected array of identifiers.'),
    );
    return;
  }
  if (raw.length > MAX_SUPPLIER_REL_COLLECTION_SIZE) {
    findings.push(
      makeFinding(SupplierRelationshipErrorCode.CollectionLimitExceeded, SupplierRelationshipSeverity.Error, path, `Array exceeds max (${MAX_SUPPLIER_REL_COLLECTION_SIZE}).`),
    );
    return;
  }
  const seen = new Set<string>();
  raw.forEach((item, idx) => {
    if (typeof item !== 'string' || !SAFE_ID_PATTERN.test(item)) {
      findings.push(
        makeFinding(SupplierRelationshipErrorCode.InvalidIdentifier, SupplierRelationshipSeverity.Error, `${path}[${idx}]`, 'Invalid identifier token.'),
      );
    } else if (seen.has(item)) {
      findings.push(
        makeFinding(SupplierRelationshipErrorCode.DuplicateRelationship, SupplierRelationshipSeverity.Warning, `${path}[${idx}]`, 'Duplicate identifier reference.'),
      );
    } else {
      seen.add(item);
    }
  });
}

function validateEffectiveWindow(
  raw: unknown,
  path: string,
  findings: SupplierRelationshipFinding[],
): void {
  if (!isPlainObject(raw)) {
    findings.push(
      makeFinding(SupplierRelationshipErrorCode.InvalidEffectiveDateRange, SupplierRelationshipSeverity.Error, path, 'effectiveWindow must be a plain object.'),
    );
    return;
  }
  checkAllowedKeys(raw, EFFECTIVE_WINDOW_ALLOWED_KEYS, path, findings);
  if (!isIsoDateOrDateTime(raw.validFrom)) {
    findings.push(
      makeFinding(SupplierRelationshipErrorCode.InvalidEffectiveDateRange, SupplierRelationshipSeverity.Error, `${path}.validFrom`, 'validFrom must be an ISO date/datetime.'),
    );
  }
  if (raw.validUntil !== null) {
    if (!isIsoDateOrDateTime(raw.validUntil)) {
      findings.push(
        makeFinding(SupplierRelationshipErrorCode.InvalidEffectiveDateRange, SupplierRelationshipSeverity.Error, `${path}.validUntil`, 'validUntil must be null or ISO date/datetime.'),
      );
    } else if (isIsoDateOrDateTime(raw.validFrom) && compareAscii(raw.validUntil, raw.validFrom) < 0) {
      findings.push(
        makeFinding(SupplierRelationshipErrorCode.InvalidEffectiveDateRange, SupplierRelationshipSeverity.Error, `${path}.validUntil`, 'validUntil precedes validFrom.'),
      );
    }
  }
}

function validateNonClaims(
  raw: unknown,
  path: string,
  findings: SupplierRelationshipFinding[],
): void {
  if (!isPlainObject(raw)) {
    findings.push(
      makeFinding(SupplierRelationshipErrorCode.InvalidNonClaims, SupplierRelationshipSeverity.Critical, path, 'nonClaims must be a plain object.'),
    );
    return;
  }
  const allowed = new Set<string>(Object.keys(SUPPLIER_RELATIONSHIP_NON_CLAIMS));
  checkAllowedKeys(raw, allowed, path, findings);
  for (const [key, expected] of Object.entries(SUPPLIER_RELATIONSHIP_NON_CLAIMS) as Array<
    [keyof SupplierRelationshipNonClaims, unknown]
  >) {
    if (raw[key] !== expected) {
      findings.push(
        makeFinding(
          SupplierRelationshipErrorCode.InvalidNonClaims,
          SupplierRelationshipSeverity.Critical,
          `${path}.${String(key)}`,
          `nonClaims.${String(key)} must strictly equal ${JSON.stringify(expected)}.`,
        ),
      );
    }
  }
}

// ---------------------------------------------------------------------------
// Public Validators
// ---------------------------------------------------------------------------

/**
 * Validates a `SupplierRelationshipRecord` (`p5.3.v1`).
 */
export function validateSupplierRelationshipRecord(
  input: unknown,
  options?: {
    readonly expectedTenantId?: TenantId;
    readonly partyRecord?: unknown;
    readonly referenceTimeIso?: string;
  },
): SupplierRelationshipValidationResult<SupplierRelationshipRecord> {
  const findings: SupplierRelationshipFinding[] = [];
  scanHostileInput(input, 'supplierRelationship', findings);
  if (findings.some((f) => f.severity === SupplierRelationshipSeverity.Critical)) {
    return buildResult<SupplierRelationshipRecord>(findings, null);
  }
  if (!isPlainObject(input)) {
    findings.push(
      makeFinding(SupplierRelationshipErrorCode.MalformedInput, SupplierRelationshipSeverity.Error, 'supplierRelationship', 'Must be a plain object.'),
    );
    return buildResult<SupplierRelationshipRecord>(findings, null);
  }
  checkAllowedKeys(input, SUP_REL_ALLOWED_KEYS, 'supplierRelationship', findings);

  // Core Identifiers & Tenant
  if (typeof input.supplierRelationshipId !== 'string' || !SAFE_ID_PATTERN.test(input.supplierRelationshipId)) {
    findings.push(makeFinding(SupplierRelationshipErrorCode.InvalidIdentifier, SupplierRelationshipSeverity.Error, 'supplierRelationship.supplierRelationshipId', 'Invalid supplierRelationshipId.'));
  }
  if (typeof input.tenantId !== 'string' || !SAFE_ID_PATTERN.test(input.tenantId)) {
    findings.push(makeFinding(SupplierRelationshipErrorCode.InvalidIdentifier, SupplierRelationshipSeverity.Error, 'supplierRelationship.tenantId', 'Invalid tenantId.'));
  } else if (options?.expectedTenantId && input.tenantId !== options.expectedTenantId) {
    findings.push(makeFinding(SupplierRelationshipErrorCode.TenantMismatch, SupplierRelationshipSeverity.Critical, 'supplierRelationship.tenantId', 'Tenant mismatch.'));
  }
  if (typeof input.partyId !== 'string' || !SAFE_ID_PATTERN.test(input.partyId)) {
    findings.push(makeFinding(SupplierRelationshipErrorCode.InvalidIdentifier, SupplierRelationshipSeverity.Error, 'supplierRelationship.partyId', 'Invalid partyId.'));
  }
  if (typeof input.supplierId !== 'string' || !SAFE_ID_PATTERN.test(input.supplierId)) {
    findings.push(makeFinding(SupplierRelationshipErrorCode.InvalidIdentifier, SupplierRelationshipSeverity.Error, 'supplierRelationship.supplierId', 'Invalid canonical SupplierId.'));
  }

  const tenantId = typeof input.tenantId === 'string' ? (input.tenantId as TenantId) : undefined;

  // Cross-check against canonical P5.2 Party record when supplied
  if (options?.partyRecord !== undefined) {
    const partyRes = validatePartyIdentityRecord(options.partyRecord, tenantId ? { expectedTenantId: tenantId } : undefined);
    if (!partyRes.valid || !partyRes.value) {
      findings.push(
        makeFinding(SupplierRelationshipErrorCode.InvalidIdentifier, SupplierRelationshipSeverity.Error, 'partyRecord', 'Referenced Party identity failed p5.2.v1 validation.'),
      );
    } else {
      if (partyRes.value.partyId !== input.partyId) {
        findings.push(
          makeFinding(SupplierRelationshipErrorCode.InvalidIdentifier, SupplierRelationshipSeverity.Error, 'supplierRelationship.partyId', 'partyId does not match referenced Party record.'),
        );
      }
      if (partyRes.value.tenantId !== input.tenantId) {
        findings.push(
          makeFinding(SupplierRelationshipErrorCode.TenantMismatch, SupplierRelationshipSeverity.Critical, 'supplierRelationship.tenantId', 'Supplier relationship tenant does not match Party tenant.'),
        );
      }
    }
  }

  // Classification, Lifecycle, Verification, Completeness, Version
  if (typeof input.classification !== 'string' || !SUPPLIER_CLASSIFICATIONS.has(input.classification)) {
    findings.push(makeFinding(SupplierRelationshipErrorCode.InvalidClassification, SupplierRelationshipSeverity.Error, 'supplierRelationship.classification', 'Invalid SupplierClassification.'));
  }
  if (typeof input.lifecycleStatus !== 'string' || !SUPPLIER_LIFECYCLE_VALUES.has(input.lifecycleStatus)) {
    findings.push(makeFinding(SupplierRelationshipErrorCode.InvalidLifecycleState, SupplierRelationshipSeverity.Error, 'supplierRelationship.lifecycleStatus', 'Invalid SupplierLifecycleStatus.'));
  }
  if (typeof input.verificationStatus !== 'string' || !SUPPLIER_VERIFICATION_VALUES.has(input.verificationStatus)) {
    findings.push(makeFinding(SupplierRelationshipErrorCode.InvalidLifecycleState, SupplierRelationshipSeverity.Error, 'supplierRelationship.verificationStatus', 'Invalid SupplierVerificationStatus.'));
  }
  if (typeof input.commercialStatus !== 'string' || !COMMERCIAL_STATUSES.has(input.commercialStatus)) {
    findings.push(makeFinding(SupplierRelationshipErrorCode.InvalidCommercialRef, SupplierRelationshipSeverity.Error, 'supplierRelationship.commercialStatus', 'Invalid commercialStatus.'));
  }
  if (typeof input.completeness !== 'string' || !COMPLETENESS_STATES.has(input.completeness)) {
    findings.push(makeFinding(SupplierRelationshipErrorCode.InvalidCompletenessState, SupplierRelationshipSeverity.Error, 'supplierRelationship.completeness', 'completeness must be COMPLETE | PARTIAL | MISSING | UNAVAILABLE.'));
  }
  if (typeof input.version !== 'number' || !Number.isInteger(input.version) || input.version < 1) {
    findings.push(makeFinding(SupplierRelationshipErrorCode.InvalidVersion, SupplierRelationshipSeverity.Error, 'supplierRelationship.version', 'version must be a positive integer >= 1.'));
  }

  // Verification evidence refs
  validateStringIdArray(input.verificationEvidenceRefs, 'supplierRelationship.verificationEvidenceRefs', findings);

  // Coverage
  if (!isPlainObject(input.coverage)) {
    findings.push(makeFinding(SupplierRelationshipErrorCode.MalformedInput, SupplierRelationshipSeverity.Error, 'supplierRelationship.coverage', 'coverage must be a plain object.'));
  } else {
    checkAllowedKeys(input.coverage, COVERAGE_ALLOWED_KEYS, 'supplierRelationship.coverage', findings);
    validateStringIdArray(input.coverage.categoryIds, 'supplierRelationship.coverage.categoryIds', findings);
    validateStringIdArray(input.coverage.principalIds, 'supplierRelationship.coverage.principalIds', findings);
    validateStringIdArray(input.coverage.brandIds, 'supplierRelationship.coverage.brandIds', findings);
    validateStringIdArray(input.coverage.productIds, 'supplierRelationship.coverage.productIds', findings);
    if (input.coverage.warehouseScope !== null) {
      validateStringIdArray(input.coverage.warehouseScope, 'supplierRelationship.coverage.warehouseScope', findings);
    }
  }

  // Strategic designation (non-ranking / non-proof)
  if (input.strategicDesignation !== null) {
    const d = input.strategicDesignation;
    if (!isPlainObject(d)) {
      findings.push(makeFinding(SupplierRelationshipErrorCode.InvalidDesignation, SupplierRelationshipSeverity.Error, 'supplierRelationship.strategicDesignation', 'Must be null or plain object.'));
    } else {
      checkAllowedKeys(d, DESIGNATION_ALLOWED_KEYS, 'supplierRelationship.strategicDesignation', findings);
      if (typeof d.tier !== 'string' || !STRATEGIC_TIERS.has(d.tier)) {
        findings.push(makeFinding(SupplierRelationshipErrorCode.InvalidDesignation, SupplierRelationshipSeverity.Error, 'supplierRelationship.strategicDesignation.tier', 'Invalid strategic tier.'));
      }
      if (!isNonEmptyString(d.rationale, MAX_SUPPLIER_REL_REASON_LENGTH)) {
        findings.push(makeFinding(SupplierRelationshipErrorCode.InvalidDesignation, SupplierRelationshipSeverity.Error, 'supplierRelationship.strategicDesignation.rationale', 'rationale is required and bounded.'));
      }
      for (const flag of ['isAutomatedRanking', 'isPerformanceProof', 'isQualityProof', 'isAuthorizationProof'] as const) {
        if (d[flag] !== false) {
          findings.push(makeFinding(SupplierRelationshipErrorCode.InvalidDesignation, SupplierRelationshipSeverity.Critical, `supplierRelationship.strategicDesignation.${flag}`, `${flag} must be strictly false.`));
        }
      }
      validateEffectiveWindow(d.effectiveWindow, 'supplierRelationship.strategicDesignation.effectiveWindow', findings);
      if ((d.tier === 'preferred' || d.tier === 'strategic_partner') && d.approvalEvidence === null) {
        findings.push(makeFinding(SupplierRelationshipErrorCode.InvalidApprovalEvidence, SupplierRelationshipSeverity.Error, 'supplierRelationship.strategicDesignation.approvalEvidence', 'Preferred or strategic_partner designation requires approvalEvidence.'));
      } else if (d.approvalEvidence !== null && tenantId) {
        const appr = validatePartyApprovalEvidence(d.approvalEvidence, tenantId, options?.referenceTimeIso);
        if (!appr.valid) {
          findings.push(makeFinding(SupplierRelationshipErrorCode.InvalidApprovalEvidence, SupplierRelationshipSeverity.Error, 'supplierRelationship.strategicDesignation.approvalEvidence', 'Invalid designation approvalEvidence.'));
        }
      }
    }
  }

  // Commercial evidence refs (reference-only P4 pointers)
  if (!isPlainObject(input.commercialEvidenceRefs)) {
    findings.push(makeFinding(SupplierRelationshipErrorCode.InvalidCommercialRef, SupplierRelationshipSeverity.Error, 'supplierRelationship.commercialEvidenceRefs', 'Must be a plain object.'));
  } else {
    const c = input.commercialEvidenceRefs;
    checkAllowedKeys(c, COMMERCIAL_REFS_ALLOWED_KEYS, 'supplierRelationship.commercialEvidenceRefs', findings);
    let totalRefs = 0;
    for (const field of COMMERCIAL_ARRAY_FIELDS) {
      validateStringIdArray(c[field], `supplierRelationship.commercialEvidenceRefs.${field}`, findings);
      if (Array.isArray(c[field])) {
        totalRefs += c[field].length;
      }
    }
    if (typeof c.completeness !== 'string' || !COMPLETENESS_STATES.has(c.completeness)) {
      findings.push(makeFinding(SupplierRelationshipErrorCode.InvalidCompletenessState, SupplierRelationshipSeverity.Error, 'supplierRelationship.commercialEvidenceRefs.completeness', 'Invalid completeness state.'));
    }
    if (c.verificationStatus !== 'UNVERIFIED_REFERENCE_ONLY' && c.verificationStatus !== 'EVIDENCE_MISSING' && c.verificationStatus !== 'UNAVAILABLE') {
      findings.push(makeFinding(SupplierRelationshipErrorCode.InvalidCommercialRef, SupplierRelationshipSeverity.Error, 'supplierRelationship.commercialEvidenceRefs.verificationStatus', 'Invalid verificationStatus.'));
    }
    if (c.duplicatesP4Authority !== false) {
      findings.push(makeFinding(SupplierRelationshipErrorCode.InvalidCommercialRef, SupplierRelationshipSeverity.Critical, 'supplierRelationship.commercialEvidenceRefs.duplicatesP4Authority', 'duplicatesP4Authority must be false.'));
    }
    if (c.isVerifiedByReferenceAlone !== false) {
      findings.push(makeFinding(SupplierRelationshipErrorCode.InvalidCommercialRef, SupplierRelationshipSeverity.Critical, 'supplierRelationship.commercialEvidenceRefs.isVerifiedByReferenceAlone', 'References alone cannot verify commercial evidence.'));
    }
    if (totalRefs === 0 && c.completeness === 'COMPLETE') {
      findings.push(makeFinding(SupplierRelationshipErrorCode.InvalidCompletenessState, SupplierRelationshipSeverity.Error, 'supplierRelationship.commercialEvidenceRefs.completeness', 'Empty commercial references cannot claim COMPLETE.'));
    }
    if (totalRefs > 0 && input.commercialStatus === 'NO_COMMERCIAL_REFS') {
      findings.push(makeFinding(SupplierRelationshipErrorCode.InvalidCommercialRef, SupplierRelationshipSeverity.Error, 'supplierRelationship.commercialStatus', 'commercialStatus cannot be NO_COMMERCIAL_REFS when references are present.'));
    }
  }

  // Contact references (never auto-authorized)
  if (!Array.isArray(input.contactRefs)) {
    findings.push(makeFinding(SupplierRelationshipErrorCode.MalformedInput, SupplierRelationshipSeverity.Error, 'supplierRelationship.contactRefs', 'contactRefs must be an array.'));
  } else if (input.contactRefs.length > MAX_SUPPLIER_REL_COLLECTION_SIZE) {
    findings.push(makeFinding(SupplierRelationshipErrorCode.CollectionLimitExceeded, SupplierRelationshipSeverity.Error, 'supplierRelationship.contactRefs', 'contactRefs exceeds max size.'));
  } else {
    input.contactRefs.forEach((cr, idx) => {
      const p = `supplierRelationship.contactRefs[${idx}]`;
      if (!isPlainObject(cr)) {
        findings.push(makeFinding(SupplierRelationshipErrorCode.MalformedInput, SupplierRelationshipSeverity.Error, p, 'Contact ref must be plain object.'));
        return;
      }
      checkAllowedKeys(cr, CONTACT_REF_ALLOWED_KEYS, p, findings);
      if (typeof cr.contactRefId !== 'string' || !SAFE_ID_PATTERN.test(cr.contactRefId)) {
        findings.push(makeFinding(SupplierRelationshipErrorCode.InvalidIdentifier, SupplierRelationshipSeverity.Error, `${p}.contactRefId`, 'Invalid contactRefId.'));
      }
      if (cr.partyId !== input.partyId) {
        findings.push(makeFinding(SupplierRelationshipErrorCode.InvalidIdentifier, SupplierRelationshipSeverity.Error, `${p}.partyId`, 'Contact ref partyId must match relationship partyId.'));
      }
      if (typeof cr.roleScope !== 'string' || !CONTACT_ROLE_SCOPES.has(cr.roleScope)) {
        findings.push(makeFinding(SupplierRelationshipErrorCode.InvalidClassification, SupplierRelationshipSeverity.Error, `${p}.roleScope`, 'Invalid contact roleScope.'));
      }
      if (typeof cr.businessChannelType !== 'string' || !CONTACT_CHANNEL_TYPES.has(cr.businessChannelType)) {
        findings.push(makeFinding(SupplierRelationshipErrorCode.InvalidClassification, SupplierRelationshipSeverity.Error, `${p}.businessChannelType`, 'Invalid businessChannelType.'));
      }
      if (cr.isPersonalPii !== false) {
        findings.push(makeFinding(SupplierRelationshipErrorCode.DisallowedPiiField, SupplierRelationshipSeverity.Error, `${p}.isPersonalPii`, 'Personal PII contacts are forbidden.'));
      }
      if (typeof cr.isAuthorizedRepresentative !== 'boolean') {
        findings.push(makeFinding(SupplierRelationshipErrorCode.UnauthorizedContactRep, SupplierRelationshipSeverity.Error, `${p}.isAuthorizedRepresentative`, 'Must be boolean.'));
      } else if (cr.isAuthorizedRepresentative === true && !isNonEmptyString(cr.authorizationEvidenceRef, MAX_SUPPLIER_REL_ID_LENGTH)) {
        findings.push(makeFinding(SupplierRelationshipErrorCode.UnauthorizedContactRep, SupplierRelationshipSeverity.Error, `${p}.authorizationEvidenceRef`, 'Authorized supplier representative requires non-null authorizationEvidenceRef.'));
      }
    });
  }

  // Effective window & provenance
  validateEffectiveWindow(input.effectiveWindow, 'supplierRelationship.effectiveWindow', findings);

  if (!isPlainObject(input.provenance)) {
    findings.push(makeFinding(SupplierRelationshipErrorCode.InvalidProvenance, SupplierRelationshipSeverity.Error, 'supplierRelationship.provenance', 'provenance must be a plain object.'));
  } else {
    checkAllowedKeys(input.provenance, PROVENANCE_ALLOWED_KEYS, 'supplierRelationship.provenance', findings);
    if (!isNonEmptyString(input.provenance.sourceSystem, MAX_SUPPLIER_REL_TEXT_LENGTH)) {
      findings.push(makeFinding(SupplierRelationshipErrorCode.InvalidProvenance, SupplierRelationshipSeverity.Error, 'supplierRelationship.provenance.sourceSystem', 'sourceSystem required.'));
    }
    if (!isNonEmptyString(input.provenance.sourceRefId, MAX_SUPPLIER_REL_ID_LENGTH)) {
      findings.push(makeFinding(SupplierRelationshipErrorCode.InvalidProvenance, SupplierRelationshipSeverity.Error, 'supplierRelationship.provenance.sourceRefId', 'sourceRefId required.'));
    }
    if (typeof input.provenance.createdBy !== 'string' || !SAFE_ID_PATTERN.test(input.provenance.createdBy)) {
      findings.push(makeFinding(SupplierRelationshipErrorCode.InvalidProvenance, SupplierRelationshipSeverity.Error, 'supplierRelationship.provenance.createdBy', 'Invalid createdBy.'));
    }
    if (typeof input.provenance.updatedBy !== 'string' || !SAFE_ID_PATTERN.test(input.provenance.updatedBy)) {
      findings.push(makeFinding(SupplierRelationshipErrorCode.InvalidProvenance, SupplierRelationshipSeverity.Error, 'supplierRelationship.provenance.updatedBy', 'Invalid updatedBy.'));
    }
    if (!isIsoDateTime(input.provenance.createdAtIso) || !isIsoDateTime(input.provenance.updatedAtIso)) {
      findings.push(makeFinding(SupplierRelationshipErrorCode.InvalidProvenance, SupplierRelationshipSeverity.Error, 'supplierRelationship.provenance', 'createdAtIso and updatedAtIso must be ISO-8601 datetimes.'));
    } else if (compareAscii(input.provenance.updatedAtIso, input.provenance.createdAtIso) < 0) {
      findings.push(makeFinding(SupplierRelationshipErrorCode.TimestampRegression, SupplierRelationshipSeverity.Error, 'supplierRelationship.provenance.updatedAtIso', 'updatedAtIso cannot precede createdAtIso.'));
    }
    if (input.provenance.isPersistedAuditRecord !== false) {
      findings.push(makeFinding(SupplierRelationshipErrorCode.InvalidProvenance, SupplierRelationshipSeverity.Error, 'supplierRelationship.provenance.isPersistedAuditRecord', 'Pure contract cannot claim persisted audit.'));
    }
  }

  // Unresolved policy inputs
  if (!Array.isArray(input.unresolvedPolicyInputs)) {
    findings.push(makeFinding(SupplierRelationshipErrorCode.MalformedInput, SupplierRelationshipSeverity.Error, 'supplierRelationship.unresolvedPolicyInputs', 'Must be an array.'));
  } else {
    input.unresolvedPolicyInputs.forEach((pol, idx) => {
      const polRes = validatePartyOwnerDecisionInput(pol, `supplierRelationship.unresolvedPolicyInputs[${idx}]`);
      if (!polRes.valid) {
        findings.push(makeFinding(SupplierRelationshipErrorCode.MalformedInput, SupplierRelationshipSeverity.Error, `supplierRelationship.unresolvedPolicyInputs[${idx}]`, 'Invalid owner decision input wrapper.'));
      }
    });
  }

  // Non-claims
  validateNonClaims(input.nonClaims, 'supplierRelationship.nonClaims', findings);

  return buildResult(findings, input as unknown as SupplierRelationshipRecord);
}

/**
 * Pure local duplicate check (`LOCAL_CALLER_SUPPLIED_ONLY` — zero DB claim).
 */
export function validateSupplierRelationshipUniqueness(
  input: SupplierRelationshipUniquenessCheckInput,
): SupplierRelationshipValidationResult<true> {
  const findings: SupplierRelationshipFinding[] = [];
  const { tenantId, candidate, existingRelationships } = input;
  if (candidate.tenantId !== tenantId) {
    findings.push(makeFinding(SupplierRelationshipErrorCode.TenantMismatch, SupplierRelationshipSeverity.Critical, 'candidate.tenantId', 'Candidate tenant mismatch.'));
  }
  for (const existing of existingRelationships) {
    if (existing.tenantId !== tenantId) {
      continue;
    }
    if (existing.supplierRelationshipId === candidate.supplierRelationshipId) {
      findings.push(makeFinding(SupplierRelationshipErrorCode.DuplicateRelationship, SupplierRelationshipSeverity.Error, 'candidate.supplierRelationshipId', 'Duplicate supplierRelationshipId within tenant (caller-supplied scope).'));
    }
    if (
      existing.partyId === candidate.partyId &&
      existing.supplierId === candidate.supplierId &&
      existing.supplierRelationshipId !== candidate.supplierRelationshipId
    ) {
      findings.push(makeFinding(SupplierRelationshipErrorCode.DuplicateRelationship, SupplierRelationshipSeverity.Error, 'candidate.partyId', 'Duplicate SupplierRelationship for same (tenantId, partyId, supplierId).'));
    }
    if (
      existing.supplierId === candidate.supplierId &&
      existing.partyId !== candidate.partyId &&
      existing.lifecycleStatus !== SupplierLifecycleStatus.Archived
    ) {
      findings.push(makeFinding(SupplierRelationshipErrorCode.DuplicateSupplierBridge, SupplierRelationshipSeverity.Error, 'candidate.supplierId', 'Canonical SupplierId is already bridged to another non-archived Party in this tenant.'));
    }
  }
  return buildResult(findings, true);
}

/**
 * Validates a deterministic SupplierRelationship lifecycle transition reusing
 * P4.3 `SUPPLIER_LIFECYCLE_TRANSITIONS`, P5.2 `PARTY_HOLD`, SoD, `NO_AI`,
 * and `MW-GAP-10` warehouse scope checks.
 */
export function validateSupplierRelationshipTransition(
  request: SupplierRelationshipTransitionRequest,
): SupplierRelationshipValidationResult<SupplierRelationshipTransitionEvent> {
  const findings: SupplierRelationshipFinding[] = [];
  const { currentRecord, partyRecord, partyHoldEvidence, targetStatus } = request;

  // Validate base relationship & party records
  const relRes = validateSupplierRelationshipRecord(currentRecord, {
    expectedTenantId: currentRecord.tenantId,
    partyRecord,
    referenceTimeIso: request.referenceTimeIso,
  });
  findings.push(...relRes.findings);

  if (request.tenantContext.source !== 'auth_token') {
    findings.push(makeFinding(SupplierRelationshipErrorCode.TenantContextUnverified, SupplierRelationshipSeverity.Critical, 'tenantContext.source', 'Untrusted header_unverified tenant context denied.'));
  }

  // AI actor denial (CoreDistribution NO_AI parity)
  if (request.actor.actorKind === ActorKind.AiAgent) {
    findings.push(makeFinding(SupplierRelationshipErrorCode.AiAuthorityForbidden, SupplierRelationshipSeverity.Critical, 'actor.actorKind', 'AI actors are permanently denied supplier relationship lifecycle mutations.'));
  }

  // Replayed idempotency key check (caller-supplied set only; zero persistence claim)
  if (!isNonEmptyString(request.idempotencyKey, MAX_SUPPLIER_REL_ID_LENGTH) || !SAFE_ID_PATTERN.test(request.idempotencyKey)) {
    findings.push(makeFinding(SupplierRelationshipErrorCode.MissingRequiredField, SupplierRelationshipSeverity.Error, 'idempotencyKey', 'Valid idempotencyKey is required.'));
  } else if (request.priorSubmittedIdempotencyKeys.includes(request.idempotencyKey)) {
    findings.push(makeFinding(SupplierRelationshipErrorCode.ReplayedOrConflictingTransition, SupplierRelationshipSeverity.Error, 'idempotencyKey', 'Replayed idempotencyKey detected in caller-supplied history.'));
  }

  // Version & timestamp checks
  if (!Number.isInteger(request.expectedVersion) || request.expectedVersion < 1) {
    findings.push(makeFinding(SupplierRelationshipErrorCode.InvalidVersion, SupplierRelationshipSeverity.Error, 'expectedVersion', 'expectedVersion must be a positive integer.'));
  } else if (request.expectedVersion !== currentRecord.version) {
    findings.push(makeFinding(SupplierRelationshipErrorCode.StaleVersion, SupplierRelationshipSeverity.Error, 'expectedVersion', `Stale version: expected ${request.expectedVersion}, current is ${currentRecord.version}.`));
  }
  if (!Number.isInteger(request.nextVersion) || request.nextVersion !== currentRecord.version + 1) {
    findings.push(makeFinding(SupplierRelationshipErrorCode.InvalidVersion, SupplierRelationshipSeverity.Error, 'nextVersion', `nextVersion must equal ${currentRecord.version + 1}.`));
  }
  if (!isIsoDateTime(request.effectiveAtIso)) {
    findings.push(makeFinding(SupplierRelationshipErrorCode.InvalidProvenance, SupplierRelationshipSeverity.Error, 'effectiveAtIso', 'effectiveAtIso must be ISO-8601 datetime.'));
  } else if (compareAscii(request.effectiveAtIso, currentRecord.provenance.updatedAtIso) < 0) {
    findings.push(makeFinding(SupplierRelationshipErrorCode.TimestampRegression, SupplierRelationshipSeverity.Error, 'effectiveAtIso', 'effectiveAtIso cannot precede current updatedAtIso.'));
  }

  // Reason checks
  if (!TRANSITION_REASON_CODES.has(request.reasonCode)) {
    findings.push(makeFinding(SupplierRelationshipErrorCode.MissingTransitionEvidence, SupplierRelationshipSeverity.Error, 'reasonCode', 'Invalid transition reasonCode.'));
  }
  if (!isNonEmptyString(request.reasonDetail, MAX_SUPPLIER_REL_REASON_LENGTH)) {
    findings.push(makeFinding(SupplierRelationshipErrorCode.MissingTransitionEvidence, SupplierRelationshipSeverity.Error, 'reasonDetail', 'reasonDetail is required and bounded.'));
  }

  // Terminal / self / transition-table checks (reusing P4.3 table verbatim)
  if (TERMINAL_STATES.has(currentRecord.lifecycleStatus)) {
    findings.push(makeFinding(SupplierRelationshipErrorCode.TerminalStateLocked, SupplierRelationshipSeverity.Error, 'targetStatus', `State "${currentRecord.lifecycleStatus}" is terminal and locked.`));
    return buildResult<SupplierRelationshipTransitionEvent>(findings, null);
  }
  if (currentRecord.lifecycleStatus === targetStatus) {
    findings.push(makeFinding(SupplierRelationshipErrorCode.SelfTransitionRejected, SupplierRelationshipSeverity.Error, 'targetStatus', 'Self-transition rejected.'));
    return buildResult<SupplierRelationshipTransitionEvent>(findings, null);
  }

  const rule = SUPPLIER_LIFECYCLE_TRANSITIONS.find(
    (r) => r.from === currentRecord.lifecycleStatus && r.to === targetStatus,
  );
  if (!rule) {
    findings.push(makeFinding(SupplierRelationshipErrorCode.IllegalLifecycleTransition, SupplierRelationshipSeverity.Error, 'targetStatus', `Transition ${currentRecord.lifecycleStatus} -> ${targetStatus} is illegal per P4.3 SUPPLIER_LIFECYCLE_TRANSITIONS.`));
    return buildResult<SupplierRelationshipTransitionEvent>(findings, null);
  }

  // Governance & permission guard (reusing P5.2 NO_AI parity)
  const gov = validatePartyGovernanceRequest({
    principal: request.actor,
    tenantContext: request.tenantContext,
    targetTenantId: currentRecord.tenantId,
    requiredPermission: rule.requiredPermission,
    actionKind: 'lifecycle',
    isStateMutating: true,
  });
  if (!gov.valid) {
    for (const gf of gov.findings) {
      findings.push(
        makeFinding(
          gf.code === 'PARTY_AI_AUTHORITY_FORBIDDEN'
            ? SupplierRelationshipErrorCode.AiAuthorityForbidden
            : gf.code === 'PARTY_TENANT_MISMATCH'
              ? SupplierRelationshipErrorCode.TenantMismatch
              : gf.code === 'PARTY_TENANT_CONTEXT_UNVERIFIED'
                ? SupplierRelationshipErrorCode.TenantContextUnverified
                : SupplierRelationshipErrorCode.PermissionDenied,
          SupplierRelationshipSeverity.Error,
          gf.field,
          gf.message,
        ),
      );
    }
  }

  // Warehouse scope check (MW-GAP-10 fail-closed)
  if (currentRecord.coverage.warehouseScope !== null && currentRecord.coverage.warehouseScope.length > 0) {
    if (!request.warehouseAccessGrant || request.warehouseAccessGrant.status !== 'explicit_allowlist') {
      findings.push(makeFinding(SupplierRelationshipErrorCode.WarehouseAccessUnavailable, SupplierRelationshipSeverity.Error, 'warehouseAccessGrant', 'Warehouse-scoped supplier transition requires explicit server-verified allowlist (MW-GAP-10).'));
    } else if (request.warehouseAccessGrant.tenantId !== currentRecord.tenantId) {
      findings.push(makeFinding(SupplierRelationshipErrorCode.TenantMismatch, SupplierRelationshipSeverity.Critical, 'warehouseAccessGrant.tenantId', 'Warehouse grant tenant mismatch.'));
    } else {
      const allowed = new Set<string>(request.warehouseAccessGrant.allowedWarehouseIds);
      for (const whId of currentRecord.coverage.warehouseScope) {
        if (!allowed.has(whId)) {
          findings.push(makeFinding(SupplierRelationshipErrorCode.WarehouseAccessDenied, SupplierRelationshipSeverity.Error, 'warehouseAccessGrant.allowedWarehouseIds', 'Missing warehouse access grant for supplier scope.'));
          break;
        }
      }
    }
  }

  // Required evidence check
  const providedSet = new Set(request.providedEvidence);
  for (const reqEv of rule.requiredEvidence) {
    if (!providedSet.has(reqEv)) {
      findings.push(makeFinding(SupplierRelationshipErrorCode.MissingTransitionEvidence, SupplierRelationshipSeverity.Error, 'providedEvidence', `Missing required transition evidence: "${reqEv}".`));
    }
  }

  // SoD & approval evidence
  if (rule.requiresSegregationOfDuties) {
    if (request.actor.actorId === request.submitterActorId) {
      findings.push(makeFinding(SupplierRelationshipErrorCode.SegregationOfDutiesViolation, SupplierRelationshipSeverity.Error, 'actor.actorId', 'Approver must differ from submitter (SoD).'));
    }
    if (!request.approvalEvidence) {
      findings.push(makeFinding(SupplierRelationshipErrorCode.InvalidApprovalEvidence, SupplierRelationshipSeverity.Error, 'approvalEvidence', 'Transition requires PartyApprovalEvidenceRecord.'));
    } else {
      const appr = validatePartyApprovalEvidence(
        request.approvalEvidence,
        currentRecord.tenantId,
        request.referenceTimeIso,
      );
      if (!appr.valid) {
        findings.push(makeFinding(SupplierRelationshipErrorCode.InvalidApprovalEvidence, SupplierRelationshipSeverity.Error, 'approvalEvidence', 'Approval evidence failed p5.2.v1 validation.'));
      }
    }
  }

  // Party-hold integration (`S03-REQ-03` — never mutates Party or CustomerRelationship)
  const partyOnHold =
    partyRecord.lifecycleStatus === 'restricted_hold' ||
    partyHoldEvidence?.isHoldActive === true;
  if (partyHoldEvidence) {
    if (partyHoldEvidence.tenantId !== currentRecord.tenantId || partyHoldEvidence.partyId !== currentRecord.partyId) {
      findings.push(makeFinding(SupplierRelationshipErrorCode.TenantMismatch, SupplierRelationshipSeverity.Critical, 'partyHoldEvidence', 'partyHoldEvidence tenant/partyId mismatch.'));
    }
    if (partyHoldEvidence.affectsUnrelatedRelationships !== false) {
      findings.push(makeFinding(SupplierRelationshipErrorCode.PartyStatusContradiction, SupplierRelationshipSeverity.Critical, 'partyHoldEvidence.affectsUnrelatedRelationships', 'Party hold evidence cannot claim automatic mutation of unrelated relationships.'));
    }
    if (
      partyHoldEvidence.isHoldActive === true &&
      partyHoldEvidence.partyLifecycleStatus !== 'restricted_hold'
    ) {
      findings.push(makeFinding(SupplierRelationshipErrorCode.PartyStatusContradiction, SupplierRelationshipSeverity.Error, 'partyHoldEvidence.partyLifecycleStatus', 'Contradictory party hold state vs partyLifecycleStatus.'));
    }
  }

  const isActivationLike = targetStatus === SupplierLifecycleStatus.Active;
  if (partyOnHold && isActivationLike) {
    const releaseValid =
      partyHoldEvidence?.releaseApprovalEvidence !== null &&
      partyHoldEvidence?.releaseApprovalEvidence !== undefined &&
      partyHoldEvidence.releaseApprovalEvidence.subjectType === 'party_hold_release' &&
      partyHoldEvidence.releaseApprovalEvidence.subjectId === currentRecord.partyId &&
      partyHoldEvidence.releaseApprovalEvidence.status === 'approved' &&
      validatePartyApprovalEvidence(
        partyHoldEvidence.releaseApprovalEvidence,
        currentRecord.tenantId,
        request.referenceTimeIso,
      ).valid;
    if (!releaseValid) {
      findings.push(
        makeFinding(
          SupplierRelationshipErrorCode.PartyHoldRestricted,
          SupplierRelationshipSeverity.Error,
          'partyHoldEvidence',
          'Supplier cannot be activated/reinstated while parent Party is on restricted_hold without authorized party_hold_release evidence.',
        ),
      );
    }
  }

  // Open-transaction deactivation/archive gate (`P5-OD-03`)
  if (
    targetStatus === SupplierLifecycleStatus.Inactive ||
    targetStatus === SupplierLifecycleStatus.Archived
  ) {
    if (request.openTransactionEvidence) {
      const ot = request.openTransactionEvidence;
      if (!ot.historyAvailable) {
        findings.push(
          makeFinding(
            SupplierRelationshipErrorCode.OpenTransactionsPolicyUnresolved,
            SupplierRelationshipSeverity.Warning,
            'openTransactionEvidence.historyAvailable',
            'Open transaction history is unavailable; cannot assume zero open POs/GRNs/claims (P5-OD-03 unresolved).',
          ),
        );
      } else {
        const isValidCount = (value: unknown): value is number =>
          typeof value === 'number' && Number.isFinite(value) && value >= 0;
        if (
          !isValidCount(ot.openPoCount) ||
          !isValidCount(ot.openGrnCount) ||
          !isValidCount(ot.openClaimCount)
        ) {
          findings.push(
            makeFinding(
              SupplierRelationshipErrorCode.OpenTransactionsPolicyUnresolved,
              SupplierRelationshipSeverity.Error,
              'openTransactionEvidence',
              'Open transaction counts are missing or invalid while historyAvailable is true; cannot assume zero open POs/GRNs/claims (P5-OD-03 unresolved).',
            ),
          );
        } else {
          const openTotal = ot.openPoCount + ot.openGrnCount + ot.openClaimCount;
          const policyRatified =
            ot.policyInput !== null &&
            ot.policyInput.decisionId === 'P5-OD-03' &&
            ot.policyInput.isRatifiedByOwner === true &&
            ot.policyInput.signOffEvidenceRef !== null;
          if (openTotal > 0 && !policyRatified) {
            findings.push(
              makeFinding(
                SupplierRelationshipErrorCode.OpenTransactionsPolicyUnresolved,
                SupplierRelationshipSeverity.Error,
                'openTransactionEvidence.policyInput',
                'Open POs/GRNs/claims exist while owner policy P5-OD-03 remains unresolved.',
              ),
            );
          }
        }
      }
    }
  }

  const event: SupplierRelationshipTransitionEvent = Object.freeze({
    eventId: `sup-rel-hist-${currentRecord.supplierRelationshipId}-v${request.nextVersion}` as SupplierRelationshipTransitionEvent['eventId'],
    supplierRelationshipId: currentRecord.supplierRelationshipId,
    tenantId: currentRecord.tenantId,
    partyId: currentRecord.partyId,
    supplierId: currentRecord.supplierId,
    previousStatus: currentRecord.lifecycleStatus,
    nextStatus: targetStatus,
    previousVersion: currentRecord.version,
    nextVersion: request.nextVersion,
    actorId: request.actor.actorId,
    actorKind: request.actor.actorKind,
    reasonCode: request.reasonCode,
    reasonDetail: request.reasonDetail,
    evidenceRefs: Object.freeze([...request.providedEvidence]),
    approvalEvidence: request.approvalEvidence,
    idempotencyKey: request.idempotencyKey,
    effectiveAtIso: request.effectiveAtIso,
    isPersistedAuditRecord: false,
  });

  return buildResult(findings, event);
}

/**
 * Validates a standalone immutable `SupplierRelationshipTransitionEvent` history record.
 */
export function validateSupplierRelationshipHistoryEntry(
  input: unknown,
  expectedTenantId?: TenantId,
): SupplierRelationshipValidationResult<SupplierRelationshipTransitionEvent> {
  const findings: SupplierRelationshipFinding[] = [];
  scanHostileInput(input, 'history', findings);
  if (findings.some((f) => f.severity === SupplierRelationshipSeverity.Critical)) {
    return buildResult<SupplierRelationshipTransitionEvent>(findings, null);
  }
  if (!isPlainObject(input)) {
    findings.push(makeFinding(SupplierRelationshipErrorCode.InvalidHistoryEntry, SupplierRelationshipSeverity.Error, 'history', 'Must be a plain object.'));
    return buildResult<SupplierRelationshipTransitionEvent>(findings, null);
  }
  checkAllowedKeys(input, HISTORY_ALLOWED_KEYS, 'history', findings);

  if (expectedTenantId && input.tenantId !== expectedTenantId) {
    findings.push(makeFinding(SupplierRelationshipErrorCode.TenantMismatch, SupplierRelationshipSeverity.Critical, 'history.tenantId', 'History tenant mismatch.'));
  }
  if (input.actorKind === ActorKind.AiAgent) {
    findings.push(makeFinding(SupplierRelationshipErrorCode.AiAuthorityForbidden, SupplierRelationshipSeverity.Critical, 'history.actorKind', 'AI actors cannot author lifecycle transitions.'));
  }
  if (input.isPersistedAuditRecord !== false) {
    findings.push(makeFinding(SupplierRelationshipErrorCode.InvalidProvenance, SupplierRelationshipSeverity.Critical, 'history.isPersistedAuditRecord', 'Pure history contract cannot claim persisted audit storage.'));
  }
  if (
    typeof input.previousVersion !== 'number' ||
    typeof input.nextVersion !== 'number' ||
    !Number.isInteger(input.previousVersion) ||
    !Number.isInteger(input.nextVersion) ||
    input.previousVersion < 1 ||
    input.nextVersion !== input.previousVersion + 1
  ) {
    findings.push(makeFinding(SupplierRelationshipErrorCode.InvalidVersion, SupplierRelationshipSeverity.Error, 'history.nextVersion', 'nextVersion must strictly equal previousVersion + 1.'));
  }
  if (typeof input.previousStatus !== 'string' || !SUPPLIER_LIFECYCLE_VALUES.has(input.previousStatus) || typeof input.nextStatus !== 'string' || !SUPPLIER_LIFECYCLE_VALUES.has(input.nextStatus)) {
    findings.push(makeFinding(SupplierRelationshipErrorCode.InvalidLifecycleState, SupplierRelationshipSeverity.Error, 'history.nextStatus', 'Invalid lifecycle state.'));
  }
  if (!isIsoDateTime(input.effectiveAtIso)) {
    findings.push(makeFinding(SupplierRelationshipErrorCode.InvalidProvenance, SupplierRelationshipSeverity.Error, 'history.effectiveAtIso', 'Invalid effectiveAtIso.'));
  }
  if (!isNonEmptyString(input.idempotencyKey, MAX_SUPPLIER_REL_ID_LENGTH)) {
    findings.push(makeFinding(SupplierRelationshipErrorCode.InvalidHistoryEntry, SupplierRelationshipSeverity.Error, 'history.idempotencyKey', 'idempotencyKey required.'));
  }
  if (!Array.isArray(input.evidenceRefs)) {
    findings.push(makeFinding(SupplierRelationshipErrorCode.InvalidHistoryEntry, SupplierRelationshipSeverity.Error, 'history.evidenceRefs', 'evidenceRefs must be an array.'));
  }

  return buildResult(findings, input as unknown as SupplierRelationshipTransitionEvent);
}

/**
 * Exposes `NO_AI` parity check for callers asserting P5.3 alignment.
 */
export function getSupplierRelationshipAiAuthorityLevel(): AiAuthorityLevel.None {
  return SUPPLIER_RELATIONSHIP_NON_CLAIMS.aiAuthorityLevel;
}
