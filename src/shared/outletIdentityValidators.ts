/**
 * DISTROVA — P5.10: Pure Deterministic Validators for Outlet Identity &
 * Customer Location Governance.
 *
 * Schema Version: `p5.10.v1`
 *
 * STRICT PURITY & SECURITY GUARANTEES:
 * - Zero system clock, random UUIDs, locale-dependent sorting, Node crypto,
 *   network I/O, floating-point coercion, DB, ORM, locks, or filesystem calls.
 * - Browser-safe isomorphic TypeScript.
 * - Reuses P5.2 `validatePartyIdentityRecord`, `validatePartyApprovalEvidence`,
 *   `validatePartyOwnerDecisionInput`, `DISALLOWED_PARTY_PII_FIELDS`,
 *   `PARTY_EVIDENCE_COMPLETENESS_STATES` verbatim.
 * - Reuses P5.9 `validatePartyContactAssociation` and
 *   `validateRepresentativeDesignation` verbatim.
 * - Enforces `NO_AI` parity (`ActorKind.AiAgent` denied unconditionally),
 *   strict key allowlists, active-ancestor cycle detection, prototype-pollution &
 *   accessor rejection, PII minimization, and explicit non-claims.
 */

import {
  MAX_LATITUDE_MICRO_DEGREES,
  MAX_LONGITUDE_MICRO_DEGREES,
  MAX_OUTLET_COLLECTION_SIZE,
  MAX_OUTLET_ID_LENGTH,
  MAX_OUTLET_NESTING_DEPTH,
  MAX_OUTLET_REASON_LENGTH,
  MAX_OUTLET_SCANNED_NODES,
  MAX_OUTLET_TEXT_LENGTH,
  MIN_LATITUDE_MICRO_DEGREES,
  MIN_LONGITUDE_MICRO_DEGREES,
  OUTLET_CLASSIFICATIONS,
  OUTLET_IDENTITY_CONTRACT_VERSION,
  OUTLET_IDENTITY_NON_CLAIMS,
  OUTLET_LIFECYCLE_TRANSITIONS,
  OUTLET_TERMINAL_STATES,
  OutletIdentityErrorCode,
  OutletIdentitySeverity,
  type OutletAddressEvidenceRef,
  type OutletContactLinkRecord,
  type OutletContactScopeEvaluationInput,
  type OutletCustomerArchivalDependencyResult,
  type OutletGeographicCoordinatesRef,
  type OutletId,
  type OutletIdentityFinding,
  type OutletIdentityNonClaims,
  type OutletIdentityRecord,
  type OutletIdentityValidationResult,
  type OutletLifecycleTransitionRequest,
  type OutletLocationReferenceRecord,
  type OutletLocationState,
  type OutletOwnershipTransferRequest,
  type OutletTransitionEvent,
  type OutletTransitionEventId,
  type OutletUniquenessCheckResult,
} from './outletIdentityContracts.ts';
import {
  validatePartyContactAssociation,
  validateRepresentativeDesignation,
} from './partyContactValidators.ts';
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
import type { WarehouseId } from './warehouse.ts';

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
const COUNTRY_CODE_PATTERN = /^[A-Z]{2}$/;
const UNSAFE_CONTROL_OR_BIDI_PATTERN =
  // eslint-disable-next-line no-control-regex
  /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\u202A-\u202E\u2066-\u2069]/;

const CLASSIFICATION_SET = new Set<string>(OUTLET_CLASSIFICATIONS);
const LIFECYCLE_SET = new Set<string>([
  'draft',
  'pending_review',
  'active',
  'suspended',
  'inactive',
  'archived',
]);
const TERMINAL_SET = new Set<string>(OUTLET_TERMINAL_STATES);
const COMPLETENESS_SET = new Set<string>(PARTY_EVIDENCE_COMPLETENESS_STATES);
const TEXT_DIRECTION_SET = new Set<string>(['ltr', 'rtl']);
const LOCATION_STATE_SET = new Set<string>([
  'MISSING',
  'UNVERIFIED',
  'MANUALLY_REVIEWED_INTERNAL',
  'CONFLICTED',
  'EXPIRED',
  'REJECTED',
]);
const EVIDENCE_VERIFICATION_STATES = new Set<string>([
  'UNVERIFIED_SUBMITTED',
  'MISSING',
  'NOT_APPLICABLE',
  'PENDING_MANUAL_REVIEW',
  'MANUALLY_REVIEWED_INTERNAL',
  'CONFLICTED',
  'EXPIRED',
  'REJECTED',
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

const COORDINATES_ALLOWED_KEYS = new Set([
  'latitudeMicroDegrees',
  'longitudeMicroDegrees',
  'coordinateSource',
  'isGpsVerified',
  'isGeocodingPerformed',
  'isPhysicalLocationVerified',
]);

const ADDRESS_EVIDENCE_ALLOWED_KEYS = new Set([
  'addressEvidenceId',
  'externalAddressRef',
  'addressLineText',
  'cityEn',
  'cityUr',
  'region',
  'countryCode',
  'postalCode',
  'verificationState',
  'isAuthoritativeAddressMaster',
  'isPersonalHomeAddress',
  'isPhysicalLocationVerified',
  'provenance',
]);

const LOCATION_REF_ALLOWED_KEYS = new Set([
  'locationRefId',
  'tenantId',
  'outletId',
  'locationState',
  'isDeliveryDestination',
  'deliveryWindowNote',
  'addressEvidence',
  'coordinates',
  'conflictNote',
  'completeness',
  'isWarehouseLocation',
  'isDeliveryRouteAuthority',
  'isAddressMasterAuthority',
  'isPhysicalLocationVerified',
  'provenance',
]);

const OUTLET_ALLOWED_KEYS = new Set([
  'outletId',
  'tenantId',
  'customerId',
  'customerRelationshipId',
  'partyId',
  'displayNameEn',
  'displayNameUr',
  'textDirection',
  'outletCodeDeclared',
  'classification',
  'grantsCommercialPermissions',
  'isCreditOrRiskTier',
  'isProfitabilityOrSalesRanking',
  'isSeparateParty',
  'isSeparateCustomer',
  'isWarehouseEntity',
  'isDeliveryRouteEntity',
  'isNamePhoneAddressUnique',
  'locationRef',
  'lifecycleStatus',
  'version',
  'completeness',
  'effectiveWindow',
  'provenance',
  'unresolvedPolicyInputs',
  'nonClaims',
]);

const CONTACT_LINK_ALLOWED_KEYS = new Set([
  'linkId',
  'tenantId',
  'outletId',
  'customerId',
  'customerRelationshipId',
  'partyId',
  'contactId',
  'associationId',
  'inheritsFromCustomerLevelRep',
  'grantsCommercialAuthority',
  'grantsPurchasingAuthority',
  'grantsPaymentAuthority',
  'grantsFinancialDataAccess',
  'grantsLegalSigningAuthority',
  'provenance',
  'nonClaims',
]);

const NON_CLAIM_KEYS = Object.keys(OUTLET_IDENTITY_NON_CLAIMS) as Array<
  keyof OutletIdentityNonClaims
>;
const NON_CLAIM_ALLOWED_KEYS = new Set<string>(NON_CLAIM_KEYS);

const PARTY_TERMINAL_STATES = new Set<string>([
  'merged_superseded',
  'split_superseded',
  'archived',
]);

const TRANSITION_LOOKUP = new Map<string, (typeof OUTLET_LIFECYCLE_TRANSITIONS)[number]>();
for (const rule of OUTLET_LIFECYCLE_TRANSITIONS) {
  TRANSITION_LOOKUP.set(`${rule.from}->${rule.to}`, rule);
}

// ---------------------------------------------------------------------------
// Pure Internal Helpers
// ---------------------------------------------------------------------------

function makeFinding(
  code: OutletIdentityErrorCode,
  severity: OutletIdentitySeverity,
  field: string,
  message: string,
): OutletIdentityFinding {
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
  findings: OutletIdentityFinding[],
  value: TValue | null,
): OutletIdentityValidationResult<TValue> {
  const hasBlocking = findings.some(
    (f) =>
      f.severity === OutletIdentitySeverity.Error ||
      f.severity === OutletIdentitySeverity.Critical,
  );
  return Object.freeze({
    valid: !hasBlocking,
    value: hasBlocking ? null : value,
    findings: Object.freeze(findings),
    contractVersion: OUTLET_IDENTITY_CONTRACT_VERSION,
    nonClaims: OUTLET_IDENTITY_NON_CLAIMS,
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

function scanHostileInput(
  value: unknown,
  rootPath: string,
  findings: OutletIdentityFinding[],
  seen: WeakSet<object> = new WeakSet<object>(),
  depth = 0,
  counter: { nodes: number } = { nodes: 0 },
): void {
  counter.nodes += 1;
  if (counter.nodes > MAX_OUTLET_SCANNED_NODES) {
    findings.push(
      makeFinding(
        OutletIdentityErrorCode.DepthOrNodeLimitExceeded,
        OutletIdentitySeverity.Critical,
        rootPath,
        `Payload exceeds max scanned nodes (${MAX_OUTLET_SCANNED_NODES}).`,
      ),
    );
    return;
  }
  if (depth > MAX_OUTLET_NESTING_DEPTH) {
    findings.push(
      makeFinding(
        OutletIdentityErrorCode.DepthOrNodeLimitExceeded,
        OutletIdentitySeverity.Critical,
        rootPath,
        `Payload exceeds max nesting depth (${MAX_OUTLET_NESTING_DEPTH}).`,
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
        OutletIdentityErrorCode.CircularReference,
        OutletIdentitySeverity.Critical,
        rootPath,
        'Circular object reference detected.',
      ),
    );
    return;
  }
  seen.add(obj);
  try {
    if (Array.isArray(value)) {
      if (value.length > MAX_OUTLET_COLLECTION_SIZE) {
        findings.push(
          makeFinding(
            OutletIdentityErrorCode.CollectionLimitExceeded,
            OutletIdentitySeverity.Error,
            rootPath,
            `Collection length (${value.length}) exceeds max (${MAX_OUTLET_COLLECTION_SIZE}).`,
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
          OutletIdentityErrorCode.MalformedInput,
          OutletIdentitySeverity.Error,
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
            OutletIdentityErrorCode.PrototypePollutionKey,
            OutletIdentitySeverity.Critical,
            fieldPath,
            'Forbidden prototype-pollution key detected.',
          ),
        );
        continue;
      }
      if (NORMALIZED_DISALLOWED_PII_KEYS.has(key.toLowerCase())) {
        findings.push(
          makeFinding(
            OutletIdentityErrorCode.DisallowedPiiField,
            OutletIdentitySeverity.Error,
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
            OutletIdentityErrorCode.AccessorPropertyForbidden,
            OutletIdentitySeverity.Critical,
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
  findings: OutletIdentityFinding[],
): void {
  for (const key of Object.keys(obj)) {
    if (!allowedKeys.has(key)) {
      findings.push(
        makeFinding(
          OutletIdentityErrorCode.UnknownField,
          OutletIdentitySeverity.Error,
          `${path}.${key}`,
          `Unknown field "${key}" is not allowed in p5.10.v1 contract.`,
        ),
      );
    }
  }
}

function validateProvenance(
  input: unknown,
  path: string,
  findings: OutletIdentityFinding[],
): void {
  if (!isPlainObject(input)) {
    findings.push(
      makeFinding(
        OutletIdentityErrorCode.InvalidProvenance,
        OutletIdentitySeverity.Error,
        path,
        'Provenance must be a plain object.',
      ),
    );
    return;
  }
  checkAllowedKeys(input, PROVENANCE_ALLOWED_KEYS, path, findings);
  if (!isNonEmptySafeString(input.sourceSystem, MAX_OUTLET_ID_LENGTH)) {
    findings.push(
      makeFinding(
        OutletIdentityErrorCode.InvalidProvenance,
        OutletIdentitySeverity.Error,
        `${path}.sourceSystem`,
        'Invalid provenance sourceSystem.',
      ),
    );
  }
  if (!isNonEmptySafeString(input.sourceRefId, MAX_OUTLET_ID_LENGTH)) {
    findings.push(
      makeFinding(
        OutletIdentityErrorCode.InvalidProvenance,
        OutletIdentitySeverity.Error,
        `${path}.sourceRefId`,
        'Invalid provenance sourceRefId.',
      ),
    );
  }
  if (typeof input.createdBy !== 'string' || !SAFE_ID_PATTERN.test(input.createdBy)) {
    findings.push(
      makeFinding(
        OutletIdentityErrorCode.InvalidProvenance,
        OutletIdentitySeverity.Error,
        `${path}.createdBy`,
        'Invalid provenance createdBy.',
      ),
    );
  }
  if (typeof input.updatedBy !== 'string' || !SAFE_ID_PATTERN.test(input.updatedBy)) {
    findings.push(
      makeFinding(
        OutletIdentityErrorCode.InvalidProvenance,
        OutletIdentitySeverity.Error,
        `${path}.updatedBy`,
        'Invalid provenance updatedBy.',
      ),
    );
  }
  if (!isValidIso(input.createdAtIso)) {
    findings.push(
      makeFinding(
        OutletIdentityErrorCode.InvalidProvenance,
        OutletIdentitySeverity.Error,
        `${path}.createdAtIso`,
        'Invalid createdAtIso timestamp.',
      ),
    );
  }
  if (!isValidIso(input.updatedAtIso)) {
    findings.push(
      makeFinding(
        OutletIdentityErrorCode.InvalidProvenance,
        OutletIdentitySeverity.Error,
        `${path}.updatedAtIso`,
        'Invalid updatedAtIso timestamp.',
      ),
    );
  } else if (isValidIso(input.createdAtIso) && input.updatedAtIso < input.createdAtIso) {
    findings.push(
      makeFinding(
        OutletIdentityErrorCode.TimestampRegression,
        OutletIdentitySeverity.Error,
        `${path}.updatedAtIso`,
        'updatedAtIso cannot precede createdAtIso.',
      ),
    );
  }
  if (typeof input.isCallerSuppliedUntrusted !== 'boolean') {
    findings.push(
      makeFinding(
        OutletIdentityErrorCode.InvalidProvenance,
        OutletIdentitySeverity.Error,
        `${path}.isCallerSuppliedUntrusted`,
        'Must be boolean.',
      ),
    );
  }
  if (input.isPersistedAuditRecord !== false) {
    findings.push(
      makeFinding(
        OutletIdentityErrorCode.InvalidProvenance,
        OutletIdentitySeverity.Critical,
        `${path}.isPersistedAuditRecord`,
        'Cannot claim persisted audit record in pure contract layer.',
      ),
    );
  }
}

const DATE_OR_ISO_PATTERN =
  /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2}))?$/;

function validateEffectiveWindow(
  input: unknown,
  path: string,
  findings: OutletIdentityFinding[],
): void {
  if (!isPlainObject(input)) {
    findings.push(
      makeFinding(
        OutletIdentityErrorCode.InvalidEffectiveDateRange,
        OutletIdentitySeverity.Error,
        path,
        'effectiveWindow must be a plain object.',
      ),
    );
    return;
  }
  checkAllowedKeys(input, EFFECTIVE_WINDOW_ALLOWED_KEYS, path, findings);
  const validFromOk = typeof input.validFrom === 'string' && DATE_OR_ISO_PATTERN.test(input.validFrom);
  if (!validFromOk) {
    findings.push(
      makeFinding(
        OutletIdentityErrorCode.InvalidEffectiveDateRange,
        OutletIdentitySeverity.Error,
        `${path}.validFrom`,
        'Invalid validFrom date/timestamp.',
      ),
    );
  }
  if (input.validUntil !== null) {
    const validUntilOk =
      typeof input.validUntil === 'string' && DATE_OR_ISO_PATTERN.test(input.validUntil);
    if (!validUntilOk) {
      findings.push(
        makeFinding(
          OutletIdentityErrorCode.InvalidEffectiveDateRange,
          OutletIdentitySeverity.Error,
          `${path}.validUntil`,
          'Invalid validUntil date/timestamp.',
        ),
      );
    } else if (validFromOk && (input.validUntil as string) < (input.validFrom as string)) {
      findings.push(
        makeFinding(
          OutletIdentityErrorCode.InvalidEffectiveDateRange,
          OutletIdentitySeverity.Error,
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
  findings: OutletIdentityFinding[],
): void {
  if (!isPlainObject(input)) {
    findings.push(
      makeFinding(
        OutletIdentityErrorCode.InvalidNonClaims,
        OutletIdentitySeverity.Error,
        path,
        'nonClaims must be a plain object.',
      ),
    );
    return;
  }
  checkAllowedKeys(input, NON_CLAIM_ALLOWED_KEYS, path, findings);
  for (const key of NON_CLAIM_KEYS) {
    if (input[key] !== OUTLET_IDENTITY_NON_CLAIMS[key]) {
      findings.push(
        makeFinding(
          OutletIdentityErrorCode.InvalidNonClaims,
          OutletIdentitySeverity.Critical,
          `${path}.${String(key)}`,
          `nonClaims.${String(key)} must match canonical p5.10.v1 value.`,
        ),
      );
    }
  }
}

function normalizeSimpleAsciiKey(raw: string | null | undefined): string {
  if (typeof raw !== 'string') {
    return '';
  }
  return raw.trim().replace(/\s+/g, ' ').toUpperCase();
}

function validateCoordinates(
  input: unknown,
  path: string,
  findings: OutletIdentityFinding[],
): void {
  if (!isPlainObject(input)) {
    findings.push(
      makeFinding(
        OutletIdentityErrorCode.InvalidCoordinates,
        OutletIdentitySeverity.Error,
        path,
        'coordinates must be a plain object or null.',
      ),
    );
    return;
  }
  checkAllowedKeys(input, COORDINATES_ALLOWED_KEYS, path, findings);
  const c = input as Partial<OutletGeographicCoordinatesRef>;
  if (
    c.isGpsVerified !== false ||
    c.isGeocodingPerformed !== false ||
    c.isPhysicalLocationVerified !== false
  ) {
    findings.push(
      makeFinding(
        OutletIdentityErrorCode.GeographicVerificationClaimForbidden,
        OutletIdentitySeverity.Critical,
        path,
        'GPS verification, geocoding, and physical-location verification cannot be claimed.',
      ),
    );
  }
  if (c.coordinateSource !== 'caller_declared' && c.coordinateSource !== 'not_provided') {
    findings.push(
      makeFinding(
        OutletIdentityErrorCode.InvalidCoordinates,
        OutletIdentitySeverity.Error,
        `${path}.coordinateSource`,
        'coordinateSource must be caller_declared | not_provided.',
      ),
    );
  }
  const hasLat = c.latitudeMicroDegrees !== null;
  const hasLng = c.longitudeMicroDegrees !== null;
  if (hasLat !== hasLng) {
    findings.push(
      makeFinding(
        OutletIdentityErrorCode.InvalidCoordinates,
        OutletIdentitySeverity.Error,
        path,
        'Latitude and longitude must both be provided or both be null.',
      ),
    );
  }
  if (c.coordinateSource === 'not_provided' && (hasLat || hasLng)) {
    findings.push(
      makeFinding(
        OutletIdentityErrorCode.InvalidCoordinates,
        OutletIdentitySeverity.Error,
        path,
        'not_provided coordinateSource cannot carry coordinates.',
      ),
    );
  }
  if (hasLat) {
    if (
      typeof c.latitudeMicroDegrees !== 'number' ||
      !Number.isInteger(c.latitudeMicroDegrees) ||
      c.latitudeMicroDegrees < MIN_LATITUDE_MICRO_DEGREES ||
      c.latitudeMicroDegrees > MAX_LATITUDE_MICRO_DEGREES
    ) {
      findings.push(
        makeFinding(
          OutletIdentityErrorCode.InvalidCoordinates,
          OutletIdentitySeverity.Error,
          `${path}.latitudeMicroDegrees`,
          'latitudeMicroDegrees must be an integer within [-90000000, 90000000].',
        ),
      );
    }
  }
  if (hasLng) {
    if (
      typeof c.longitudeMicroDegrees !== 'number' ||
      !Number.isInteger(c.longitudeMicroDegrees) ||
      c.longitudeMicroDegrees < MIN_LONGITUDE_MICRO_DEGREES ||
      c.longitudeMicroDegrees > MAX_LONGITUDE_MICRO_DEGREES
    ) {
      findings.push(
        makeFinding(
          OutletIdentityErrorCode.InvalidCoordinates,
          OutletIdentitySeverity.Error,
          `${path}.longitudeMicroDegrees`,
          'longitudeMicroDegrees must be an integer within [-180000000, 180000000].',
        ),
      );
    }
  }
}

function validateAddressEvidence(
  input: unknown,
  path: string,
  findings: OutletIdentityFinding[],
): void {
  if (!isPlainObject(input)) {
    findings.push(
      makeFinding(
        OutletIdentityErrorCode.MalformedInput,
        OutletIdentitySeverity.Error,
        path,
        'addressEvidence must be a plain object or null.',
      ),
    );
    return;
  }
  checkAllowedKeys(input, ADDRESS_EVIDENCE_ALLOWED_KEYS, path, findings);
  const a = input as Partial<OutletAddressEvidenceRef>;
  if (typeof a.addressEvidenceId !== 'string' || !SAFE_ID_PATTERN.test(a.addressEvidenceId)) {
    findings.push(
      makeFinding(
        OutletIdentityErrorCode.InvalidIdentifier,
        OutletIdentitySeverity.Error,
        `${path}.addressEvidenceId`,
        'Invalid addressEvidenceId.',
      ),
    );
  }
  if (
    a.externalAddressRef !== null &&
    (typeof a.externalAddressRef !== 'string' || !SAFE_ID_PATTERN.test(a.externalAddressRef))
  ) {
    findings.push(
      makeFinding(
        OutletIdentityErrorCode.InvalidIdentifier,
        OutletIdentitySeverity.Error,
        `${path}.externalAddressRef`,
        'Invalid externalAddressRef.',
      ),
    );
  }
  for (const field of ['addressLineText', 'cityEn', 'cityUr', 'region', 'postalCode'] as const) {
    const val = a[field];
    if (val !== null && !isNonEmptySafeString(val, MAX_OUTLET_TEXT_LENGTH)) {
      findings.push(
        makeFinding(
          OutletIdentityErrorCode.TextLimitExceeded,
          OutletIdentitySeverity.Error,
          `${path}.${field}`,
          `Invalid ${field}.`,
        ),
      );
    }
  }
  if (
    a.countryCode !== null &&
    (typeof a.countryCode !== 'string' || !COUNTRY_CODE_PATTERN.test(a.countryCode))
  ) {
    findings.push(
      makeFinding(
        OutletIdentityErrorCode.InvalidCountryCode,
        OutletIdentitySeverity.Error,
        `${path}.countryCode`,
        'countryCode must be uppercase ISO-3166-1 alpha-2 or null.',
      ),
    );
  }
  if (
    typeof a.verificationState !== 'string' ||
    !EVIDENCE_VERIFICATION_STATES.has(a.verificationState)
  ) {
    findings.push(
      makeFinding(
        OutletIdentityErrorCode.InvalidLocationState,
        OutletIdentitySeverity.Error,
        `${path}.verificationState`,
        'Invalid address evidence verificationState.',
      ),
    );
  }
  if (a.isAuthoritativeAddressMaster !== false) {
    findings.push(
      makeFinding(
        OutletIdentityErrorCode.AddressMasterClaimForbidden,
        OutletIdentitySeverity.Critical,
        `${path}.isAuthoritativeAddressMaster`,
        'Outlet address evidence cannot claim Address Master authority.',
      ),
    );
  }
  if (a.isPersonalHomeAddress !== false) {
    findings.push(
      makeFinding(
        OutletIdentityErrorCode.DisallowedPiiField,
        OutletIdentitySeverity.Error,
        `${path}.isPersonalHomeAddress`,
        'Personal home address storage is forbidden (P5-OD-02 unresolved).',
      ),
    );
  }
  if (a.isPhysicalLocationVerified !== false) {
    findings.push(
      makeFinding(
        OutletIdentityErrorCode.GeographicVerificationClaimForbidden,
        OutletIdentitySeverity.Critical,
        `${path}.isPhysicalLocationVerified`,
        'Physical location verification cannot be claimed.',
      ),
    );
  }
  validateProvenance(input.provenance, `${path}.provenance`, findings);
}

// ---------------------------------------------------------------------------
// 1. Separated Location Reference Validator
// ---------------------------------------------------------------------------

export function validateOutletLocationReference(
  input: unknown,
  options?: {
    readonly expectedTenantId?: TenantId;
    readonly expectedOutletId?: OutletId;
    readonly knownWarehouseIds?: readonly WarehouseId[];
  },
): OutletIdentityValidationResult<OutletLocationReferenceRecord> {
  const findings: OutletIdentityFinding[] = [];
  scanHostileInput(input, 'locationRef', findings);
  if (findings.some((f) => f.severity === OutletIdentitySeverity.Critical)) {
    return buildResult<OutletLocationReferenceRecord>(findings, null);
  }
  if (!isPlainObject(input)) {
    findings.push(
      makeFinding(
        OutletIdentityErrorCode.MalformedInput,
        OutletIdentitySeverity.Error,
        'locationRef',
        'Must be a plain object.',
      ),
    );
    return buildResult<OutletLocationReferenceRecord>(findings, null);
  }
  checkAllowedKeys(input, LOCATION_REF_ALLOWED_KEYS, 'locationRef', findings);

  for (const field of ['locationRefId', 'tenantId', 'outletId'] as const) {
    if (typeof input[field] !== 'string' || !SAFE_ID_PATTERN.test(input[field] as string)) {
      findings.push(
        makeFinding(
          OutletIdentityErrorCode.InvalidIdentifier,
          OutletIdentitySeverity.Error,
          `locationRef.${field}`,
          `Invalid ${field}.`,
        ),
      );
    }
  }
  if (options?.expectedTenantId && input.tenantId !== options.expectedTenantId) {
    findings.push(
      makeFinding(
        OutletIdentityErrorCode.TenantMismatch,
        OutletIdentitySeverity.Critical,
        'locationRef.tenantId',
        'Location reference tenant mismatch.',
      ),
    );
  }
  if (options?.expectedOutletId && input.outletId !== options.expectedOutletId) {
    findings.push(
      makeFinding(
        OutletIdentityErrorCode.InvalidIdentifier,
        OutletIdentitySeverity.Error,
        'locationRef.outletId',
        'Location reference outletId mismatch.',
      ),
    );
  }
  if (
    options?.knownWarehouseIds &&
    typeof input.locationRefId === 'string' &&
    (options.knownWarehouseIds as readonly string[]).includes(input.locationRefId)
  ) {
    findings.push(
      makeFinding(
        OutletIdentityErrorCode.WarehouseIdentityForbidden,
        OutletIdentitySeverity.Critical,
        'locationRef.locationRefId',
        'Warehouse location cannot be treated as a Customer Outlet location.',
      ),
    );
  }

  if (typeof input.locationState !== 'string' || !LOCATION_STATE_SET.has(input.locationState)) {
    findings.push(
      makeFinding(
        OutletIdentityErrorCode.InvalidLocationState,
        OutletIdentitySeverity.Error,
        'locationRef.locationState',
        'Invalid locationState.',
      ),
    );
  } else {
    const ls = input.locationState as OutletLocationState;
    if (ls === 'MISSING' && input.addressEvidence !== null) {
      findings.push(
        makeFinding(
          OutletIdentityErrorCode.InvalidLocationState,
          OutletIdentitySeverity.Error,
          'locationRef.addressEvidence',
          'MISSING location state cannot carry addressEvidence.',
        ),
      );
    }
    if (ls === 'UNVERIFIED') {
      findings.push(
        makeFinding(
          OutletIdentityErrorCode.LocationEvidenceMissingOrUnverified,
          OutletIdentitySeverity.Warning,
          'locationRef.locationState',
          'Location evidence is unverified caller-supplied information.',
        ),
      );
    }
    if (ls === 'MISSING') {
      findings.push(
        makeFinding(
          OutletIdentityErrorCode.LocationEvidenceMissingOrUnverified,
          OutletIdentitySeverity.Warning,
          'locationRef.locationState',
          'Location evidence is missing.',
        ),
      );
    }
    if (ls === 'CONFLICTED') {
      findings.push(
        makeFinding(
          OutletIdentityErrorCode.LocationEvidenceConflicted,
          OutletIdentitySeverity.Warning,
          'locationRef.locationState',
          'Location evidence is conflicted and requires manual review.',
        ),
      );
      if (!isNonEmptySafeString(input.conflictNote, MAX_OUTLET_REASON_LENGTH)) {
        findings.push(
          makeFinding(
            OutletIdentityErrorCode.MissingRequiredEvidence,
            OutletIdentitySeverity.Error,
            'locationRef.conflictNote',
            'CONFLICTED location state requires conflictNote.',
          ),
        );
      }
    }
    if (ls === 'EXPIRED') {
      findings.push(
        makeFinding(
          OutletIdentityErrorCode.LocationEvidenceExpired,
          OutletIdentitySeverity.Warning,
          'locationRef.locationState',
          'Location evidence is expired.',
        ),
      );
    }
    if (ls === 'MANUALLY_REVIEWED_INTERNAL' && input.addressEvidence === null) {
      findings.push(
        makeFinding(
          OutletIdentityErrorCode.MissingRequiredEvidence,
          OutletIdentitySeverity.Error,
          'locationRef.addressEvidence',
          'MANUALLY_REVIEWED_INTERNAL location state requires addressEvidence.',
        ),
      );
    }
  }

  if (typeof input.isDeliveryDestination !== 'boolean') {
    findings.push(
      makeFinding(
        OutletIdentityErrorCode.MalformedInput,
        OutletIdentitySeverity.Error,
        'locationRef.isDeliveryDestination',
        'Must be boolean.',
      ),
    );
  }
  if (
    input.deliveryWindowNote !== null &&
    !isNonEmptySafeString(input.deliveryWindowNote, MAX_OUTLET_TEXT_LENGTH)
  ) {
    findings.push(
      makeFinding(
        OutletIdentityErrorCode.TextLimitExceeded,
        OutletIdentitySeverity.Error,
        'locationRef.deliveryWindowNote',
        'Invalid deliveryWindowNote.',
      ),
    );
  }
  if (input.addressEvidence !== null) {
    validateAddressEvidence(input.addressEvidence, 'locationRef.addressEvidence', findings);
  }
  if (input.coordinates !== null) {
    validateCoordinates(input.coordinates, 'locationRef.coordinates', findings);
  }
  if (
    input.conflictNote !== null &&
    !isNonEmptySafeString(input.conflictNote, MAX_OUTLET_REASON_LENGTH)
  ) {
    findings.push(
      makeFinding(
        OutletIdentityErrorCode.TextLimitExceeded,
        OutletIdentitySeverity.Error,
        'locationRef.conflictNote',
        'Invalid conflictNote.',
      ),
    );
  }
  if (typeof input.completeness !== 'string' || !COMPLETENESS_SET.has(input.completeness)) {
    findings.push(
      makeFinding(
        OutletIdentityErrorCode.InvalidCompletenessState,
        OutletIdentitySeverity.Error,
        'locationRef.completeness',
        'Must use exact 4-member EvidenceCompletenessState.',
      ),
    );
  }
  if (input.isWarehouseLocation !== false) {
    findings.push(
      makeFinding(
        OutletIdentityErrorCode.WarehouseIdentityForbidden,
        OutletIdentitySeverity.Critical,
        'locationRef.isWarehouseLocation',
        'Outlet location cannot claim to be a Warehouse location.',
      ),
    );
  }
  if (input.isDeliveryRouteAuthority !== false) {
    findings.push(
      makeFinding(
        OutletIdentityErrorCode.CommercialAuthorityClaimForbidden,
        OutletIdentitySeverity.Critical,
        'locationRef.isDeliveryRouteAuthority',
        'Outlet location cannot claim delivery route authority.',
      ),
    );
  }
  if (input.isAddressMasterAuthority !== false) {
    findings.push(
      makeFinding(
        OutletIdentityErrorCode.AddressMasterClaimForbidden,
        OutletIdentitySeverity.Critical,
        'locationRef.isAddressMasterAuthority',
        'Outlet location cannot claim Address Master authority.',
      ),
    );
  }
  if (input.isPhysicalLocationVerified !== false) {
    findings.push(
      makeFinding(
        OutletIdentityErrorCode.GeographicVerificationClaimForbidden,
        OutletIdentitySeverity.Critical,
        'locationRef.isPhysicalLocationVerified',
        'Outlet location cannot claim physical location verification.',
      ),
    );
  }

  validateProvenance(input.provenance, 'locationRef.provenance', findings);

  return buildResult(findings, input as unknown as OutletLocationReferenceRecord);
}

// ---------------------------------------------------------------------------
// 2. Canonical Outlet Identity Validator
// ---------------------------------------------------------------------------

export function validateOutletIdentityRecord(
  input: unknown,
  options?: {
    readonly expectedTenantId?: TenantId;
    readonly customerRelationship?: CustomerRelationshipRecord | null;
    readonly knownWarehouseIds?: readonly WarehouseId[];
  },
): OutletIdentityValidationResult<OutletIdentityRecord> {
  const findings: OutletIdentityFinding[] = [];
  scanHostileInput(input, 'outlet', findings);
  if (findings.some((f) => f.severity === OutletIdentitySeverity.Critical)) {
    return buildResult<OutletIdentityRecord>(findings, null);
  }
  if (!isPlainObject(input)) {
    findings.push(
      makeFinding(
        OutletIdentityErrorCode.MalformedInput,
        OutletIdentitySeverity.Error,
        'outlet',
        'Must be a plain object.',
      ),
    );
    return buildResult<OutletIdentityRecord>(findings, null);
  }
  checkAllowedKeys(input, OUTLET_ALLOWED_KEYS, 'outlet', findings);

  for (const field of [
    'outletId',
    'tenantId',
    'customerId',
    'customerRelationshipId',
    'partyId',
  ] as const) {
    if (typeof input[field] !== 'string' || !SAFE_ID_PATTERN.test(input[field] as string)) {
      findings.push(
        makeFinding(
          OutletIdentityErrorCode.InvalidIdentifier,
          OutletIdentitySeverity.Error,
          `outlet.${field}`,
          `Invalid ${field}.`,
        ),
      );
    }
  }

  // Distinctness: Outlet identity must never reuse PartyId, CustomerId, or WarehouseId
  if (
    typeof input.outletId === 'string' &&
    (input.outletId === input.partyId || input.outletId === input.customerId)
  ) {
    findings.push(
      makeFinding(
        OutletIdentityErrorCode.IdentityCollisionForbidden,
        OutletIdentitySeverity.Critical,
        'outlet.outletId',
        'OutletId must remain distinct from PartyId and CustomerId.',
      ),
    );
  }
  if (
    options?.knownWarehouseIds &&
    typeof input.outletId === 'string' &&
    (options.knownWarehouseIds as readonly string[]).includes(input.outletId)
  ) {
    findings.push(
      makeFinding(
        OutletIdentityErrorCode.WarehouseIdentityForbidden,
        OutletIdentitySeverity.Critical,
        'outlet.outletId',
        'OutletId cannot collide with a WarehouseId.',
      ),
    );
  }

  if (options?.expectedTenantId && input.tenantId !== options.expectedTenantId) {
    findings.push(
      makeFinding(
        OutletIdentityErrorCode.TenantMismatch,
        OutletIdentitySeverity.Critical,
        'outlet.tenantId',
        'Outlet tenant mismatch.',
      ),
    );
  }

  if (options?.customerRelationship) {
    const cr = options.customerRelationship;
    if (cr.tenantId !== input.tenantId) {
      findings.push(
        makeFinding(
          OutletIdentityErrorCode.TenantMismatch,
          OutletIdentitySeverity.Critical,
          'outlet.tenantId',
          'Outlet tenant does not match owning Customer relationship.',
        ),
      );
    }
    if (cr.customerId !== input.customerId) {
      findings.push(
        makeFinding(
          OutletIdentityErrorCode.CustomerOwnershipMismatch,
          OutletIdentitySeverity.Critical,
          'outlet.customerId',
          'Outlet customerId does not match owning Customer relationship.',
        ),
      );
    }
    if (cr.customerRelationshipId !== input.customerRelationshipId) {
      findings.push(
        makeFinding(
          OutletIdentityErrorCode.CustomerOwnershipMismatch,
          OutletIdentitySeverity.Critical,
          'outlet.customerRelationshipId',
          'Outlet customerRelationshipId does not match owning Customer relationship.',
        ),
      );
    }
    if (cr.partyId !== input.partyId) {
      findings.push(
        makeFinding(
          OutletIdentityErrorCode.PartyMismatch,
          OutletIdentitySeverity.Critical,
          'outlet.partyId',
          'Outlet partyId does not match Customer owning PartyId.',
        ),
      );
    }
  }

  if (!isNonEmptySafeString(input.displayNameEn, MAX_OUTLET_TEXT_LENGTH)) {
    findings.push(
      makeFinding(
        OutletIdentityErrorCode.TextLimitExceeded,
        OutletIdentitySeverity.Error,
        'outlet.displayNameEn',
        'displayNameEn must be a non-empty safe string.',
      ),
    );
  }
  if (
    input.displayNameUr !== null &&
    !isNonEmptySafeString(input.displayNameUr, MAX_OUTLET_TEXT_LENGTH)
  ) {
    findings.push(
      makeFinding(
        OutletIdentityErrorCode.TextLimitExceeded,
        OutletIdentitySeverity.Error,
        'outlet.displayNameUr',
        'Invalid displayNameUr.',
      ),
    );
  }
  if (typeof input.textDirection !== 'string' || !TEXT_DIRECTION_SET.has(input.textDirection)) {
    findings.push(
      makeFinding(
        OutletIdentityErrorCode.MalformedInput,
        OutletIdentitySeverity.Error,
        'outlet.textDirection',
        'textDirection must be ltr | rtl.',
      ),
    );
  }
  if (
    input.outletCodeDeclared !== null &&
    !isNonEmptySafeString(input.outletCodeDeclared, MAX_OUTLET_ID_LENGTH)
  ) {
    findings.push(
      makeFinding(
        OutletIdentityErrorCode.InvalidIdentifier,
        OutletIdentitySeverity.Error,
        'outlet.outletCodeDeclared',
        'Invalid outletCodeDeclared.',
      ),
    );
  }
  if (typeof input.classification !== 'string' || !CLASSIFICATION_SET.has(input.classification)) {
    findings.push(
      makeFinding(
        OutletIdentityErrorCode.InvalidClassification,
        OutletIdentitySeverity.Error,
        'outlet.classification',
        'Invalid non-financial Outlet classification.',
      ),
    );
  }
  if (
    input.grantsCommercialPermissions !== false ||
    input.isCreditOrRiskTier !== false ||
    input.isProfitabilityOrSalesRanking !== false ||
    input.isDeliveryRouteEntity !== false ||
    input.isNamePhoneAddressUnique !== false
  ) {
    findings.push(
      makeFinding(
        OutletIdentityErrorCode.CommercialAuthorityClaimForbidden,
        OutletIdentitySeverity.Critical,
        'outlet',
        'Outlet cannot grant commercial permissions, credit/risk scores, route authority, or uniqueness claims.',
      ),
    );
  }
  if (input.isSeparateParty !== false || input.isSeparateCustomer !== false) {
    findings.push(
      makeFinding(
        OutletIdentityErrorCode.IdentityCollisionForbidden,
        OutletIdentitySeverity.Critical,
        'outlet',
        'Outlet is not a separate Party or Customer entity.',
      ),
    );
  }
  if (input.isWarehouseEntity !== false) {
    findings.push(
      makeFinding(
        OutletIdentityErrorCode.WarehouseIdentityForbidden,
        OutletIdentitySeverity.Critical,
        'outlet.isWarehouseEntity',
        'Outlet cannot claim to be a Warehouse entity.',
      ),
    );
  }

  const locRes = validateOutletLocationReference(input.locationRef, {
    expectedTenantId:
      typeof input.tenantId === 'string' ? (input.tenantId as TenantId) : undefined,
    expectedOutletId:
      typeof input.outletId === 'string' ? (input.outletId as OutletId) : undefined,
    knownWarehouseIds: options?.knownWarehouseIds,
  });
  findings.push(...locRes.findings);

  if (typeof input.lifecycleStatus !== 'string' || !LIFECYCLE_SET.has(input.lifecycleStatus)) {
    findings.push(
      makeFinding(
        OutletIdentityErrorCode.InvalidLifecycleState,
        OutletIdentitySeverity.Error,
        'outlet.lifecycleStatus',
        'Invalid lifecycleStatus.',
      ),
    );
  }
  if (typeof input.version !== 'number' || !Number.isInteger(input.version) || input.version < 1) {
    findings.push(
      makeFinding(
        OutletIdentityErrorCode.InvalidVersion,
        OutletIdentitySeverity.Error,
        'outlet.version',
        'version must be a positive integer.',
      ),
    );
  }
  if (typeof input.completeness !== 'string' || !COMPLETENESS_SET.has(input.completeness)) {
    findings.push(
      makeFinding(
        OutletIdentityErrorCode.InvalidCompletenessState,
        OutletIdentitySeverity.Error,
        'outlet.completeness',
        'Must use exact 4-member EvidenceCompletenessState.',
      ),
    );
  }

  if (!Array.isArray(input.unresolvedPolicyInputs)) {
    findings.push(
      makeFinding(
        OutletIdentityErrorCode.MalformedInput,
        OutletIdentitySeverity.Error,
        'outlet.unresolvedPolicyInputs',
        'unresolvedPolicyInputs must be an array.',
      ),
    );
  } else {
    for (let i = 0; i < input.unresolvedPolicyInputs.length; i++) {
      const pRes = validatePartyOwnerDecisionInput(input.unresolvedPolicyInputs[i]);
      if (!pRes.valid) {
        findings.push(
          makeFinding(
            OutletIdentityErrorCode.PolicyUnresolved,
            OutletIdentitySeverity.Error,
            `outlet.unresolvedPolicyInputs[${i}]`,
            'Invalid owner decision policy input.',
          ),
        );
      }
    }
  }

  validateEffectiveWindow(input.effectiveWindow, 'outlet.effectiveWindow', findings);
  validateProvenance(input.provenance, 'outlet.provenance', findings);
  validateNonClaims(input.nonClaims, 'outlet.nonClaims', findings);

  return buildResult(findings, input as unknown as OutletIdentityRecord);
}

// ---------------------------------------------------------------------------
// 3. Local Uniqueness & Similar-Outlet Non-Merge Check
// ---------------------------------------------------------------------------

export function validateOutletUniqueness(
  tenantId: TenantId,
  candidate: OutletIdentityRecord,
  existingOutlets: readonly OutletIdentityRecord[],
): OutletUniquenessCheckResult {
  const findings: OutletIdentityFinding[] = [];
  const duplicateOutletIds: OutletId[] = [];
  const similarIds: OutletId[] = [];

  if (candidate.tenantId !== tenantId) {
    findings.push(
      makeFinding(
        OutletIdentityErrorCode.TenantMismatch,
        OutletIdentitySeverity.Critical,
        'candidate.tenantId',
        'Candidate Outlet tenant mismatch.',
      ),
    );
  }

  const candName = normalizeSimpleAsciiKey(candidate.displayNameEn);
  const candAddr = normalizeSimpleAsciiKey(candidate.locationRef.addressEvidence?.addressLineText);
  const candCity = normalizeSimpleAsciiKey(candidate.locationRef.addressEvidence?.cityEn);

  for (const existing of existingOutlets) {
    if (existing.tenantId !== tenantId) {
      continue;
    }
    if (existing.outletId === candidate.outletId) {
      duplicateOutletIds.push(existing.outletId);
      findings.push(
        makeFinding(
          OutletIdentityErrorCode.DuplicateOutletReference,
          OutletIdentitySeverity.Error,
          'candidate.outletId',
          `Duplicate OutletId "${candidate.outletId}" within caller-supplied tenant set.`,
        ),
      );
      continue;
    }
    const existName = normalizeSimpleAsciiKey(existing.displayNameEn);
    const existAddr = normalizeSimpleAsciiKey(existing.locationRef.addressEvidence?.addressLineText);
    const existCity = normalizeSimpleAsciiKey(existing.locationRef.addressEvidence?.cityEn);

    const sameNameAndCity = candName.length > 0 && candName === existName && candCity === existCity;
    const sameAddress = candAddr.length > 0 && candAddr === existAddr && candCity === existCity;
    if (sameNameAndCity || sameAddress) {
      similarIds.push(existing.outletId);
      findings.push(
        makeFinding(
          OutletIdentityErrorCode.SimilarOutletNonMergeNotice,
          OutletIdentitySeverity.Warning,
          'candidate',
          `Similar Outlet "${existing.outletId}" detected (name/address are NOT unique; zero auto-merge performed).`,
        ),
      );
    }
  }

  return Object.freeze({
    valid: duplicateOutletIds.length === 0 && candidate.tenantId === tenantId,
    uniquenessScope: 'LOCAL_CALLER_SUPPLIED_ONLY',
    isDatabaseUnique: false,
    duplicateOutletIds: Object.freeze(duplicateOutletIds),
    similarNameOrAddressOutletIds: Object.freeze(similarIds),
    autoMergePerformed: false,
    findings: Object.freeze(findings),
  });
}

// ---------------------------------------------------------------------------
// 4. Customer Archival Dependency Check & Ownership Transfer Gate
// ---------------------------------------------------------------------------

export function evaluateCustomerArchivalOutletDependencies(
  customerRelationship: CustomerRelationshipRecord,
  outlets: readonly OutletIdentityRecord[],
): OutletCustomerArchivalDependencyResult {
  const findings: OutletIdentityFinding[] = [];
  const activeOutletIds: OutletId[] = [];
  let outletCount = 0;

  for (const outlet of outlets) {
    if (
      outlet.tenantId === customerRelationship.tenantId &&
      outlet.customerRelationshipId === customerRelationship.customerRelationshipId
    ) {
      outletCount += 1;
      if (outlet.lifecycleStatus === 'active') {
        activeOutletIds.push(outlet.outletId);
      }
    }
  }

  if (activeOutletIds.length > 0) {
    findings.push(
      makeFinding(
        OutletIdentityErrorCode.CustomerLifecycleRestricted,
        OutletIdentitySeverity.Warning,
        'customerRelationship',
        `Customer has ${activeOutletIds.length} active Outlet(s); Outlet identities and history are preserved (archival disposition policy unresolved).`,
      ),
    );
  }

  return Object.freeze({
    outletCount,
    activeOutletIds: Object.freeze(activeOutletIds),
    outletIdentityPreserved: true,
    hardDeletePermitted: false,
    policyStatus: 'UNRESOLVED_POLICY_REQUIRED',
    findings: Object.freeze(findings),
  });
}

export function evaluateOutletOwnershipTransfer(
  request: OutletOwnershipTransferRequest,
): OutletIdentityValidationResult<never> {
  const findings: OutletIdentityFinding[] = [];
  scanHostileInput(request, 'transferRequest', findings);
  if (findings.some((f) => f.severity === OutletIdentitySeverity.Critical)) {
    return buildResult<never>(findings, null);
  }

  if (request.tenantContext.source === 'header_unverified') {
    findings.push(
      makeFinding(
        OutletIdentityErrorCode.TenantContextUnverified,
        OutletIdentitySeverity.Critical,
        'transferRequest.tenantContext.source',
        'Unverified header tenant context cannot authorize ownership transfer.',
      ),
    );
  }
  if (
    request.tenantContext.tenantId !== request.tenantId ||
    request.actor.tenantId !== request.tenantId
  ) {
    findings.push(
      makeFinding(
        OutletIdentityErrorCode.TenantMismatch,
        OutletIdentitySeverity.Critical,
        'transferRequest.tenantId',
        'Ownership transfer tenant mismatch.',
      ),
    );
  }
  if (request.actor.actorKind === ActorKind.AiAgent) {
    findings.push(
      makeFinding(
        OutletIdentityErrorCode.AiAuthorityForbidden,
        OutletIdentitySeverity.Critical,
        'transferRequest.actor.actorKind',
        'AI actors are denied Outlet ownership transfer under NO_AI.',
      ),
    );
  }
  if (request.sourceCustomerId === request.targetCustomerId) {
    findings.push(
      makeFinding(
        OutletIdentityErrorCode.CustomerOwnershipMismatch,
        OutletIdentitySeverity.Error,
        'transferRequest.targetCustomerId',
        'Source and target Customer must differ.',
      ),
    );
  }

  // Ownership transfer requires explicit ratified owner policy; always blocked until approved.
  findings.push(
    makeFinding(
      OutletIdentityErrorCode.OwnershipTransferBlocked,
      OutletIdentitySeverity.Error,
      'transferRequest',
      'Outlet cannot silently transfer between Customers; ownership transfer policy requires explicit owner approval (UNRESOLVED_POLICY_REQUIRED).',
    ),
  );

  return buildResult<never>(findings, null);
}

// ---------------------------------------------------------------------------
// 5. P5.9 Contact & Representative Scope Isolation Check
// ---------------------------------------------------------------------------

export function validateOutletContactScope(
  input: OutletContactScopeEvaluationInput,
): OutletIdentityValidationResult<true> {
  const findings: OutletIdentityFinding[] = [];
  const { outlet, association, designation, link, expectedTenantId, referenceTimeIso } = input;

  if (outlet.tenantId !== expectedTenantId) {
    findings.push(
      makeFinding(
        OutletIdentityErrorCode.TenantMismatch,
        OutletIdentitySeverity.Critical,
        'outlet.tenantId',
        'Outlet tenant mismatch.',
      ),
    );
  }

  // Reuse P5.9 association validator verbatim
  const assocRes = validatePartyContactAssociation(association, {
    expectedTenantId,
    expectedPartyId: outlet.partyId,
    customerRelationship: {
      tenantId: outlet.tenantId,
      partyId: outlet.partyId,
      customerRelationshipId: outlet.customerRelationshipId,
    },
  });
  if (!assocRes.valid) {
    findings.push(
      makeFinding(
        OutletIdentityErrorCode.ContactScopeIsolationViolation,
        OutletIdentitySeverity.Error,
        'association',
        'P5.9 contact association failed validation for Outlet scope.',
      ),
    );
  }

  if (association.scope.scopeKind !== 'customer') {
    findings.push(
      makeFinding(
        OutletIdentityErrorCode.ContactScopeIsolationViolation,
        OutletIdentitySeverity.Error,
        'association.scope.scopeKind',
        'Outlet contact association must be scoped to customer relationship (not party or supplier).',
      ),
    );
  } else if (association.scope.customerRelationshipId !== outlet.customerRelationshipId) {
    findings.push(
      makeFinding(
        OutletIdentityErrorCode.CustomerOwnershipMismatch,
        OutletIdentitySeverity.Critical,
        'association.scope.customerRelationshipId',
        'Contact association belongs to a different Customer relationship.',
      ),
    );
  }

  // CRITICAL: Customer-level representative (partyLocationRef === null) does NOT
  // automatically gain authority over every Outlet.
  if (association.partyLocationRef === null || association.partyLocationRef !== outlet.outletId) {
    findings.push(
      makeFinding(
        OutletIdentityErrorCode.ContactScopeIsolationViolation,
        OutletIdentitySeverity.Error,
        'association.partyLocationRef',
        'Contact association must explicitly bind to this outletId; Customer-level reps do not inherit Outlet authority.',
      ),
    );
  }

  if (designation !== null) {
    const desRes = validateRepresentativeDesignation(designation, {
      expectedTenantId,
      associationRecord: association,
      referenceTimeIso,
    });
    if (!desRes.valid) {
      findings.push(
        makeFinding(
          OutletIdentityErrorCode.RepresentativeAuthorityClaimForbidden,
          OutletIdentitySeverity.Error,
          'designation',
          'P5.9 representative designation failed validation for Outlet scope.',
        ),
      );
    }
    if (designation.scopeKind !== 'customer') {
      findings.push(
        makeFinding(
          OutletIdentityErrorCode.ContactScopeIsolationViolation,
          OutletIdentitySeverity.Error,
          'designation.scopeKind',
          'Outlet representative designation must remain customer-scoped.',
        ),
      );
    }
    if (
      designation.grantsLegalSigningAuthority !== false ||
      designation.grantsPurchaseApprovalAuthority !== false ||
      designation.grantsPaymentAuthority !== false ||
      designation.grantsFinancialDataAccess !== false ||
      designation.grantsRecordModificationAuthority !== false ||
      designation.isExternalDelegationVerified !== false
    ) {
      findings.push(
        makeFinding(
          OutletIdentityErrorCode.RepresentativeAuthorityClaimForbidden,
          OutletIdentitySeverity.Critical,
          'designation',
          'Outlet representative cannot claim legal, purchasing, payment, financial, or modification authority.',
        ),
      );
    }
  }

  if (link !== undefined && link !== null) {
    scanHostileInput(link, 'link', findings);
    if (isPlainObject(link)) {
      checkAllowedKeys(link, CONTACT_LINK_ALLOWED_KEYS, 'link', findings);
      const l = link as Partial<OutletContactLinkRecord>;
      if (
        l.tenantId !== outlet.tenantId ||
        l.outletId !== outlet.outletId ||
        l.customerId !== outlet.customerId ||
        l.customerRelationshipId !== outlet.customerRelationshipId ||
        l.partyId !== outlet.partyId ||
        l.contactId !== association.contactId ||
        l.associationId !== association.associationId
      ) {
        findings.push(
          makeFinding(
            OutletIdentityErrorCode.ContactScopeIsolationViolation,
            OutletIdentitySeverity.Critical,
            'link',
            'OutletContactLinkRecord identifiers must match Outlet and P5.9 association exactly.',
          ),
        );
      }
      if (
        l.inheritsFromCustomerLevelRep !== false ||
        l.grantsCommercialAuthority !== false ||
        l.grantsPurchasingAuthority !== false ||
        l.grantsPaymentAuthority !== false ||
        l.grantsFinancialDataAccess !== false ||
        l.grantsLegalSigningAuthority !== false
      ) {
        findings.push(
          makeFinding(
            OutletIdentityErrorCode.RepresentativeAuthorityClaimForbidden,
            OutletIdentitySeverity.Critical,
            'link',
            'Outlet contact link cannot inherit Customer-level authority or grant commercial/legal authority.',
          ),
        );
      }
      validateProvenance(link.provenance, 'link.provenance', findings);
      validateNonClaims(link.nonClaims, 'link.nonClaims', findings);
    }
  }

  return buildResult(findings, true);
}

// ---------------------------------------------------------------------------
// 6. Deterministic Outlet Lifecycle Transition Validator
// ---------------------------------------------------------------------------

export function validateOutletLifecycleTransition(
  request: OutletLifecycleTransitionRequest,
): OutletIdentityValidationResult<OutletTransitionEvent> {
  const findings: OutletIdentityFinding[] = [];
  const {
    currentOutlet,
    customerRelationship,
    partyRecord,
    partyHoldEvidence,
    targetStatus,
    expectedVersion,
    nextVersion,
    idempotencyKey,
    priorSubmittedIdempotencyKeys,
    reasonDetail,
    evidenceRefs,
    requiredPermission,
    approvalEvidence,
    submitterActorId,
    effectiveAtIso,
    referenceTimeIso,
    knownWarehouseIds,
    actor,
    tenantContext,
  } = request;

  // Fail closed on unverified tenant context and cross-tenant mismatch
  if (tenantContext.source === 'header_unverified') {
    findings.push(
      makeFinding(
        OutletIdentityErrorCode.TenantContextUnverified,
        OutletIdentitySeverity.Critical,
        'tenantContext.source',
        'Unverified header tenant context cannot authorize Outlet transition.',
      ),
    );
  }
  if (
    tenantContext.tenantId !== currentOutlet.tenantId ||
    actor.tenantId !== currentOutlet.tenantId ||
    customerRelationship.tenantId !== currentOutlet.tenantId ||
    partyRecord.tenantId !== currentOutlet.tenantId
  ) {
    findings.push(
      makeFinding(
        OutletIdentityErrorCode.TenantMismatch,
        OutletIdentitySeverity.Critical,
        'tenantId',
        'Cross-tenant mismatch across Outlet, Customer, Party, actor, or tenantContext.',
      ),
    );
  }

  // NO_AI parity enforcement
  if (actor.actorKind === ActorKind.AiAgent) {
    findings.push(
      makeFinding(
        OutletIdentityErrorCode.AiAuthorityForbidden,
        OutletIdentitySeverity.Critical,
        'actor.actorKind',
        'AI actors are strictly denied Outlet lifecycle mutations under NO_AI.',
      ),
    );
  }

  // Ownership and distinctness verification
  if (
    currentOutlet.customerId !== customerRelationship.customerId ||
    currentOutlet.customerRelationshipId !== customerRelationship.customerRelationshipId
  ) {
    findings.push(
      makeFinding(
        OutletIdentityErrorCode.CustomerOwnershipMismatch,
        OutletIdentitySeverity.Critical,
        'currentOutlet.customerId',
        'Outlet does not belong to supplied Customer relationship.',
      ),
    );
  }
  if (
    currentOutlet.partyId !== customerRelationship.partyId ||
    currentOutlet.partyId !== partyRecord.partyId
  ) {
    findings.push(
      makeFinding(
        OutletIdentityErrorCode.PartyMismatch,
        OutletIdentitySeverity.Critical,
        'currentOutlet.partyId',
        'Outlet partyId does not match Customer/Party record.',
      ),
    );
  }
  if (
    knownWarehouseIds &&
    (knownWarehouseIds as readonly string[]).includes(currentOutlet.outletId)
  ) {
    findings.push(
      makeFinding(
        OutletIdentityErrorCode.WarehouseIdentityForbidden,
        OutletIdentitySeverity.Critical,
        'currentOutlet.outletId',
        'OutletId cannot collide with a WarehouseId.',
      ),
    );
  }

  // Lifecycle state, self-transition, terminal lock, and rule lookup
  if (!LIFECYCLE_SET.has(currentOutlet.lifecycleStatus) || !LIFECYCLE_SET.has(targetStatus)) {
    findings.push(
      makeFinding(
        OutletIdentityErrorCode.InvalidLifecycleState,
        OutletIdentitySeverity.Error,
        'targetStatus',
        'Invalid lifecycle status.',
      ),
    );
    return buildResult<OutletTransitionEvent>(findings, null);
  }
  if (currentOutlet.lifecycleStatus === targetStatus) {
    findings.push(
      makeFinding(
        OutletIdentityErrorCode.SelfTransitionRejected,
        OutletIdentitySeverity.Error,
        'targetStatus',
        `Self-transition "${currentOutlet.lifecycleStatus} -> ${targetStatus}" is rejected.`,
      ),
    );
    return buildResult<OutletTransitionEvent>(findings, null);
  }
  if (TERMINAL_SET.has(currentOutlet.lifecycleStatus)) {
    findings.push(
      makeFinding(
        OutletIdentityErrorCode.TerminalStateLocked,
        OutletIdentitySeverity.Error,
        'currentOutlet.lifecycleStatus',
        `Terminal state "${currentOutlet.lifecycleStatus}" permits zero outgoing transitions.`,
      ),
    );
    return buildResult<OutletTransitionEvent>(findings, null);
  }

  const rule = TRANSITION_LOOKUP.get(`${currentOutlet.lifecycleStatus}->${targetStatus}`);
  if (!rule) {
    findings.push(
      makeFinding(
        OutletIdentityErrorCode.IllegalLifecycleTransition,
        OutletIdentitySeverity.Error,
        'targetStatus',
        `Transition "${currentOutlet.lifecycleStatus} -> ${targetStatus}" is not permitted.`,
      ),
    );
    return buildResult<OutletTransitionEvent>(findings, null);
  }

  // Permission check (provisional namespace; rolePermissionMatrixVerified stays false)
  if (requiredPermission !== rule.requiredPermission) {
    findings.push(
      makeFinding(
        OutletIdentityErrorCode.PermissionDenied,
        OutletIdentitySeverity.Error,
        'requiredPermission',
        `Expected permission "${rule.requiredPermission}".`,
      ),
    );
  }
  if (!actor.permissions.includes(rule.requiredPermission)) {
    findings.push(
      makeFinding(
        OutletIdentityErrorCode.PermissionDenied,
        OutletIdentitySeverity.Error,
        'actor.permissions',
        `Actor lacks required provisional permission "${rule.requiredPermission}".`,
      ),
    );
  }

  // Version & idempotency & timestamp regression checks
  if (
    !Number.isInteger(expectedVersion) ||
    expectedVersion < 1 ||
    expectedVersion !== currentOutlet.version
  ) {
    findings.push(
      makeFinding(
        OutletIdentityErrorCode.StaleVersion,
        OutletIdentitySeverity.Error,
        'expectedVersion',
        `Stale expectedVersion (${expectedVersion}); current version is ${currentOutlet.version}.`,
      ),
    );
  }
  if (!Number.isInteger(nextVersion) || nextVersion !== currentOutlet.version + 1) {
    findings.push(
      makeFinding(
        OutletIdentityErrorCode.InvalidVersion,
        OutletIdentitySeverity.Error,
        'nextVersion',
        `nextVersion must equal currentOutlet.version + 1 (${currentOutlet.version + 1}).`,
      ),
    );
  }
  if (!isNonEmptySafeString(idempotencyKey, MAX_OUTLET_ID_LENGTH)) {
    findings.push(
      makeFinding(
        OutletIdentityErrorCode.InvalidIdentifier,
        OutletIdentitySeverity.Error,
        'idempotencyKey',
        'Invalid idempotencyKey.',
      ),
    );
  } else if (priorSubmittedIdempotencyKeys.includes(idempotencyKey)) {
    findings.push(
      makeFinding(
        OutletIdentityErrorCode.ReplayedTransition,
        OutletIdentitySeverity.Error,
        'idempotencyKey',
        `Replayed idempotencyKey "${idempotencyKey}" rejected (local caller-supplied check only).`,
      ),
    );
  }
  if (!isValidIso(effectiveAtIso)) {
    findings.push(
      makeFinding(
        OutletIdentityErrorCode.InvalidEffectiveDateRange,
        OutletIdentitySeverity.Error,
        'effectiveAtIso',
        'Invalid effectiveAtIso timestamp.',
      ),
    );
  } else if (effectiveAtIso < currentOutlet.provenance.updatedAtIso) {
    findings.push(
      makeFinding(
        OutletIdentityErrorCode.TimestampRegression,
        OutletIdentitySeverity.Error,
        'effectiveAtIso',
        'effectiveAtIso cannot precede current Outlet updatedAtIso.',
      ),
    );
  }

  // Reason & evidence refs
  if (!isNonEmptySafeString(reasonDetail, MAX_OUTLET_REASON_LENGTH)) {
    findings.push(
      makeFinding(
        OutletIdentityErrorCode.MissingRequiredEvidence,
        OutletIdentitySeverity.Error,
        'reasonDetail',
        'Transition requires non-empty reasonDetail.',
      ),
    );
  }
  if (!Array.isArray(evidenceRefs) || evidenceRefs.length === 0) {
    findings.push(
      makeFinding(
        OutletIdentityErrorCode.MissingRequiredEvidence,
        OutletIdentitySeverity.Error,
        'evidenceRefs',
        `Transition requires evidence (${rule.requiredEvidence.join(', ')}).`,
      ),
    );
  }

  // Segregation of duties
  if (rule.requiresSegregationOfDuties) {
    if (submitterActorId === null || submitterActorId === actor.actorId) {
      findings.push(
        makeFinding(
          OutletIdentityErrorCode.SegregationOfDutiesViolation,
          OutletIdentitySeverity.Error,
          'submitterActorId',
          'SoD violation: approver must differ from submitterActorId.',
        ),
      );
    }
  }

  // Optional/required P5.2 approval evidence validation
  if (approvalEvidence !== null) {
    const appRes = validatePartyApprovalEvidence(
      approvalEvidence,
      currentOutlet.tenantId,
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
          OutletIdentityErrorCode.InvalidApprovalEvidence,
          OutletIdentitySeverity.Error,
          'approvalEvidence',
          'Supplied PartyApprovalEvidenceRecord failed P5.2 validation, approved status check, or subjectId binding.',
        ),
      );
    }
  }

  // Customer lifecycle restriction & Party-hold propagation
  if (rule.requiresActiveCustomer && customerRelationship.lifecycleStatus !== 'active') {
    findings.push(
      makeFinding(
        OutletIdentityErrorCode.CustomerLifecycleRestricted,
        OutletIdentitySeverity.Error,
        'customerRelationship.lifecycleStatus',
        `Cannot transition Outlet to "${targetStatus}" while Customer is "${customerRelationship.lifecycleStatus}".`,
      ),
    );
  }
  if (PARTY_TERMINAL_STATES.has(partyRecord.lifecycleStatus)) {
    if (rule.blocksOnPartyHold) {
      findings.push(
        makeFinding(
          OutletIdentityErrorCode.PartyTerminalOrSuperseded,
          OutletIdentitySeverity.Error,
          'partyRecord.lifecycleStatus',
          `Cannot activate Outlet while owning Party is "${partyRecord.lifecycleStatus}".`,
        ),
      );
    }
  }
  const holdActive =
    partyRecord.lifecycleStatus === 'restricted_hold' ||
    (partyHoldEvidence !== null &&
      partyHoldEvidence.tenantId === currentOutlet.tenantId &&
      partyHoldEvidence.partyId === currentOutlet.partyId &&
      partyHoldEvidence.isHoldActive);
  if (rule.blocksOnPartyHold && holdActive) {
    const hasValidHoldRelease =
      approvalEvidence !== null &&
      approvalEvidence.subjectType === 'party_hold_release' &&
      approvalEvidence.subjectId === partyRecord.partyId &&
      approvalEvidence.tenantId === currentOutlet.tenantId &&
      approvalEvidence.status === 'approved' &&
      approvalEvidence.approverActorId !== approvalEvidence.submitterActorId &&
      approvalEvidence.approverActorKind !== ActorKind.AiAgent &&
      validatePartyApprovalEvidence(approvalEvidence, currentOutlet.tenantId, referenceTimeIso)
        .valid;
    if (!hasValidHoldRelease) {
      findings.push(
        makeFinding(
          OutletIdentityErrorCode.PartyHoldRestricted,
          OutletIdentitySeverity.Error,
          'partyHoldEvidence',
          'Active PARTY_HOLD blocks Outlet activation unless valid approved party_hold_release SoD approval bound to partyId exists.',
        ),
      );
    }
  }

  const hasBlocking = findings.some(
    (f) =>
      f.severity === OutletIdentitySeverity.Error ||
      f.severity === OutletIdentitySeverity.Critical,
  );
  if (hasBlocking) {
    return buildResult<OutletTransitionEvent>(findings, null);
  }

  const event: OutletTransitionEvent = deepFreeze({
    eventId: `outlet-evt-${currentOutlet.outletId}-v${nextVersion}` as OutletTransitionEventId,
    tenantId: currentOutlet.tenantId,
    outletId: currentOutlet.outletId,
    customerId: currentOutlet.customerId,
    customerRelationshipId: currentOutlet.customerRelationshipId,
    partyId: currentOutlet.partyId,
    previousStatus: currentOutlet.lifecycleStatus,
    nextStatus: targetStatus,
    previousVersion: currentOutlet.version,
    nextVersion,
    actorId: actor.actorId,
    actorKind: actor.actorKind,
    reasonDetail,
    idempotencyKey,
    effectiveAtIso,
    customerStatusBefore: customerRelationship.lifecycleStatus,
    customerStatusMutated: false,
    partyStatusMutated: false,
    warehouseMutated: false,
    isDurableIdempotency: false,
    isPersistedAuditRecord: false,
  });

  return buildResult(findings, event);
}
