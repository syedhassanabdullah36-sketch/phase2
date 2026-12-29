/**
 * P10.04 — Pure, Deterministic Customer Geography & Location Quality Validators.
 *
 * DB-agnostic, isomorphic, non-mutating validators layered on P10.01, P10.02,
 * P10.03, and P5 customer identity references.
 *
 * Zero `Date.now`, `new Date`, `Math.random`, `parseFloat`, DOM, live HTTP,
 * geocoding provider SDKs, or Node I/O.
 * Deep-import only; `src/shared/index.ts` is intentionally NOT modified.
 */

import {
  P10_CUSTOMER_GEO_CONTRACT_VERSION,
  P10_CUSTOMER_LOCATION_ID_PREFIX,
  P10_CUSTOMER_LOCATION_VERSION_ID_PREFIX,
  P10_DEFAULT_NORMALIZATION_VERSION,
  P10_GEOCODING_REQUEST_ID_PREFIX,
  P10_GEOCODING_RESULT_ID_PREFIX,
  P10_LOCATION_VERIFICATION_STATUSES,
  P10_LOCATION_VERIFICATION_TERMINAL_STATUSES,
  P10_LOCATION_VERIFICATION_TRANSITIONS,
  P10_MAX_ADDRESS_FIELD_LENGTH,
  P10_MAX_ADDRESS_LINE_LENGTH,
  P10_MAX_GEOCODING_CANDIDATES,
  P10_MAX_POSTAL_CODE_LENGTH,
  P10CustomerGeoErrorCode,
  type P10AddressCompletenessClass,
  type P10AddressComponents,
  type P10AddressQualityEvaluation,
  type P10CountryReferenceEntry,
  type P10CustomerGeoCoordinates,
  type P10CustomerGeoError,
  type P10CustomerGeoResult,
  type P10CustomerLocationRecord,
  type P10CustomerReference,
  type P10GeocodingCandidate,
  type P10GeocodingFailureCode,
  type P10GeocodingRequest,
  type P10GeocodingResult,
  type P10LocationConfidenceMetadata,
  type P10LocationVerificationStatus,
  type P10LocationVerificationTransitionInput,
  type P10NormalizedAddress,
} from './customerGeographyContracts.ts';
import { P10SourceDomain } from './fieldSalesFoundationContracts.ts';
import {
  validateP10BiTemporalMetadata,
  validateP10ConcurrencyMetadata,
  validateP10ExternalEntityRef,
  validateP10HistoricalRevisionAppend,
  validateP10TenantContext,
  validateP10TraceContext,
} from './fieldSalesFoundationValidators.ts';
import { FORBIDDEN_PROTOTYPE_KEYS } from './inventoryEvidenceContracts.ts';
import { ActorKind } from './security.ts';
import { P10_SUPPORTED_WGS84_CRS } from './territoryGeospatialContracts.ts';
import { isValidIsoUtcTimestamp } from './vanSalesValidators.ts';

const MAX_SCAN_DEPTH = 12;
const MAX_SCAN_NODES = 4_000;
const CONTROL_CHAR_REGEX = /[\u0000-\u001f\u007f]/;
const SAFE_ID_BODY_REGEX = /^[A-Za-z0-9._-]{3,120}$/;
const SAFE_ACTOR_REGEX = /^[A-Za-z0-9._:-]{3,128}$/;
const SAFE_EXT_ID_REGEX = /^[A-Za-z0-9._:/-]{3,128}$/;
const SAFE_CRS_REGEX = /^[A-Z0-9]+:[A-Z0-9._-]+$/;
const ISO_COUNTRY_CODE_REGEX = /^[A-Z]{2}$/;
const SAFE_POSTAL_CODE_REGEX = /^[A-Za-z0-9][A-Za-z0-9\s-]{0,31}$/;
const SAFE_TRACE_ID_REGEX = /^[A-Za-z0-9._:-]{8,128}$/;
const SAFE_PROVIDER_ID_REGEX = /^[A-Za-z0-9][A-Za-z0-9._-]{1,63}$/;

const VALID_AVAILABILITY_STATES: ReadonlySet<string> = new Set([
  'present',
  'missing',
  'unknown',
  'unavailable',
]);
const VALID_SOURCE_KINDS: ReadonlySet<string> = new Set([
  'geocoded_provider',
  'manual_entry',
  'field_survey',
  'customer_declared',
  'imported_external',
  'unknown',
]);
const VALID_CONFIDENCE_LEVELS: ReadonlySet<string> = new Set([
  'high',
  'medium',
  'low',
  'unknown',
]);
const VALID_PRECISION_CLASSES: ReadonlySet<string> = new Set([
  'rooftop',
  'street',
  'locality',
  'region',
  'approximate',
  'unknown',
]);
const VALID_VERIFICATION_STATUSES: ReadonlySet<string> = new Set(
  P10_LOCATION_VERIFICATION_STATUSES,
);
const VALID_GEOCODING_STATUSES: ReadonlySet<string> = new Set([
  'matched',
  'conflicting',
  'no_match',
  'failed',
  'timeout',
  'provider_unavailable',
]);
const VALID_FAILURE_CODES: ReadonlySet<P10GeocodingFailureCode> = new Set([
  'INVALID_ADDRESS',
  'NO_MATCH',
  'AMBIGUOUS_MATCH',
  'RATE_LIMITED',
  'TIMEOUT',
  'PROVIDER_UNAVAILABLE',
  'QUOTA_EXCEEDED',
  'AUTH_FAILED',
  'INVALID_RESPONSE',
  'INTERNAL_ERROR',
]);
const UNCERTAIN_CODES: ReadonlySet<P10CustomerGeoErrorCode> = new Set([
  P10CustomerGeoErrorCode.UnsupportedCrsUncertainty,
]);

function pushError(
  errors: P10CustomerGeoError[],
  code: P10CustomerGeoErrorCode,
  path: string,
  message: string,
): void {
  errors.push({ code, path, message });
}

function finalize<T>(value: T, errors: P10CustomerGeoError[]): P10CustomerGeoResult<T> {
  if (errors.length === 0) {
    const empty: readonly [] = Object.freeze([]);
    return Object.freeze({ ok: true as const, value, errors: empty });
  }
  const hasHardInvalid = errors.some((e) => !UNCERTAIN_CODES.has(e.code));
  return Object.freeze({
    ok: false as const,
    status: hasHardInvalid ? ('invalid' as const) : ('uncertain' as const),
    errors: Object.freeze([...errors]),
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isPrefixedId(value: unknown, prefix: string): boolean {
  if (typeof value !== 'string' || CONTROL_CHAR_REGEX.test(value) || value.trim() !== value) {
    return false;
  }
  if (!value.startsWith(prefix)) return false;
  return SAFE_ID_BODY_REGEX.test(value.slice(prefix.length));
}

function collapseWhitespace(input: string): string {
  return input.trim().replace(/\s+/g, ' ');
}

function parseIsoUtcEpochMs(iso: unknown): number | null {
  if (typeof iso !== 'string' || !isValidIsoUtcTimestamp(iso)) return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?Z$/.exec(iso);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  const ms = Number((match[7] ?? '0').padEnd(3, '0'));
  const yAdj = month <= 2 ? year - 1 : year;
  const era = Math.floor(yAdj / 400);
  const yoe = yAdj - era * 400;
  const mAdj = month > 2 ? month - 3 : month + 9;
  const doy = Math.floor((153 * mAdj + 2) / 5) + day - 1;
  const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
  const days = era * 146097 + doe - 719468;
  return (days * 86_400 + hour * 3_600 + minute * 60 + second) * 1_000 + ms;
}

function scanHostileInput(root: unknown, rootPath: string, errors: P10CustomerGeoError[]): boolean {
  let nodeCount = 0;
  const inStack = new WeakSet<object>();
  let ok = true;

  function visit(node: unknown, path: string, depth: number): void {
    if (!ok) return;
    if (depth > MAX_SCAN_DEPTH) {
      pushError(errors, P10CustomerGeoErrorCode.HostileInput, path, 'Max scan depth exceeded.');
      ok = false;
      return;
    }
    if (typeof node === 'symbol' || typeof node === 'function') {
      pushError(
        errors,
        P10CustomerGeoErrorCode.HostileInput,
        path,
        `Forbidden value type '${typeof node}'.`,
      );
      ok = false;
      return;
    }
    if (node === null || typeof node !== 'object') return;
    if (inStack.has(node)) {
      pushError(errors, P10CustomerGeoErrorCode.HostileInput, path, 'Circular reference detected.');
      ok = false;
      return;
    }
    nodeCount += 1;
    if (nodeCount > MAX_SCAN_NODES) {
      pushError(errors, P10CustomerGeoErrorCode.HostileInput, path, 'Max scan node count exceeded.');
      ok = false;
      return;
    }
    inStack.add(node);

    if (Object.getOwnPropertySymbols(node).length > 0) {
      pushError(errors, P10CustomerGeoErrorCode.HostileInput, path, 'Symbol keys are forbidden.');
      ok = false;
      return;
    }

    for (const key of Object.getOwnPropertyNames(node)) {
      if (FORBIDDEN_PROTOTYPE_KEYS.has(key)) {
        pushError(
          errors,
          P10CustomerGeoErrorCode.HostileInput,
          `${path}.${key}`,
          `Forbidden prototype pollution key '${key}'.`,
        );
        ok = false;
        return;
      }
      const desc = Object.getOwnPropertyDescriptor(node, key);
      if (!desc) continue;
      if (typeof desc.get === 'function' || typeof desc.set === 'function') {
        pushError(
          errors,
          P10CustomerGeoErrorCode.HostileInput,
          `${path}.${key}`,
          `Accessor property '${key}' is forbidden.`,
        );
        ok = false;
        return;
      }
      if (Array.isArray(node) && key === 'length') continue;
      visit(desc.value, `${path}.${key}`, depth + 1);
      if (!ok) return;
    }
    inStack.delete(node);
  }

  visit(root, rootPath, 0);
  return ok;
}

// ---------------------------------------------------------------------------
// 1. Address Normalization & Quality Validation (No Invented Country Rules)
// ---------------------------------------------------------------------------

export function normalizeCustomerAddress(
  components: P10AddressComponents,
): P10NormalizedAddress | null {
  const parts: string[] = [];
  const rawOrder = [
    components.line1,
    components.line2,
    components.locality,
    components.administrativeArea,
    components.postalCode,
    components.countryCode,
  ];
  for (let i = 0; i < rawOrder.length; i += 1) {
    const raw = rawOrder[i];
    if (typeof raw !== 'string') continue;
    const cleaned = collapseWhitespace(raw);
    if (cleaned.length === 0) continue;
    parts.push(i === 5 ? cleaned.toUpperCase() : cleaned);
  }
  if (parts.length === 0) return null;
  const formattedSingleLine = parts.join(', ');
  const canonicalKey = parts.map((p) => p.toLowerCase()).join('|');
  return Object.freeze({
    formattedSingleLine,
    canonicalKey,
    normalizationVersion: P10_DEFAULT_NORMALIZATION_VERSION,
  });
}

function validateOptionalTextField(
  val: unknown,
  path: string,
  maxLen: number,
  errors: P10CustomerGeoError[],
): string | null {
  if (val === null) return null;
  if (typeof val !== 'string') {
    pushError(errors, P10CustomerGeoErrorCode.MalformedAddress, path, 'Field must be string or null.');
    return null;
  }
  if (CONTROL_CHAR_REGEX.test(val)) {
    pushError(
      errors,
      P10CustomerGeoErrorCode.MalformedAddress,
      path,
      'Address field must not contain control characters.',
    );
    return null;
  }
  const trimmed = val.trim();
  if (trimmed.length === 0) {
    pushError(
      errors,
      P10CustomerGeoErrorCode.MalformedAddress,
      path,
      'Address field must be null rather than empty/whitespace.',
    );
    return null;
  }
  if (trimmed.length > maxLen) {
    pushError(
      errors,
      P10CustomerGeoErrorCode.MalformedAddress,
      path,
      `Address field exceeds max length (${maxLen}).`,
    );
    return null;
  }
  return trimmed;
}

export function validateAddressQuality(
  components: unknown,
  normalizedAddress: unknown = null,
  countryReferenceData: readonly P10CountryReferenceEntry[] = [],
  options: { readonly requireMinimumAddress?: boolean } = {},
): P10CustomerGeoResult<P10AddressQualityEvaluation> {
  const errors: P10CustomerGeoError[] = [];
  if (!scanHostileInput(components, 'address', errors)) {
    return finalize(null as unknown as P10AddressQualityEvaluation, errors);
  }
  if (normalizedAddress !== null && !scanHostileInput(normalizedAddress, 'normalizedAddress', errors)) {
    return finalize(null as unknown as P10AddressQualityEvaluation, errors);
  }
  if (!isRecord(components)) {
    pushError(errors, P10CustomerGeoErrorCode.MalformedAddress, 'address', 'Address object is required.');
    return finalize(null as unknown as P10AddressQualityEvaluation, errors);
  }

  const line1 = validateOptionalTextField(components.line1, 'address.line1', P10_MAX_ADDRESS_LINE_LENGTH, errors);
  const line2 = validateOptionalTextField(components.line2, 'address.line2', P10_MAX_ADDRESS_LINE_LENGTH, errors);
  const locality = validateOptionalTextField(
    components.locality,
    'address.locality',
    P10_MAX_ADDRESS_FIELD_LENGTH,
    errors,
  );
  const administrativeArea = validateOptionalTextField(
    components.administrativeArea,
    'address.administrativeArea',
    P10_MAX_ADDRESS_FIELD_LENGTH,
    errors,
  );

  let postalCode: string | null = null;
  if (components.postalCode !== null) {
    const p = validateOptionalTextField(
      components.postalCode,
      'address.postalCode',
      P10_MAX_POSTAL_CODE_LENGTH,
      errors,
    );
    if (p !== null) {
      if (!SAFE_POSTAL_CODE_REGEX.test(p)) {
        pushError(
          errors,
          P10CustomerGeoErrorCode.MalformedAddress,
          'address.postalCode',
          'Postal code contains disallowed characters (no country-specific format assumed).',
        );
      } else {
        postalCode = p;
      }
    }
  }

  let countryCode: string | null = null;
  if (components.countryCode !== null) {
    const c = validateOptionalTextField(components.countryCode, 'address.countryCode', 2, errors);
    if (c !== null) {
      if (!ISO_COUNTRY_CODE_REGEX.test(c)) {
        pushError(
          errors,
          P10CustomerGeoErrorCode.MalformedAddress,
          'address.countryCode',
          'countryCode must be uppercase ISO-3166-1 alpha-2 format (e.g. PK, US, AE).',
        );
      } else {
        countryCode = c;
      }
    }
  }

  const missingComponents: string[] = [];
  if (!line1) missingComponents.push('line1');
  if (!locality) missingComponents.push('locality');
  if (!administrativeArea) missingComponents.push('administrativeArea');
  if (!postalCode) missingComponents.push('postalCode');
  if (!countryCode) missingComponents.push('countryCode');

  const presentCore = [line1, locality, administrativeArea, postalCode, countryCode].filter(
    (v) => v !== null,
  ).length;

  let completeness: P10AddressCompletenessClass;
  if (presentCore === 0 && !line2) {
    completeness = 'missing';
  } else if (line1 && locality && countryCode) {
    completeness = missingComponents.length === 0 ? 'complete' : 'partial';
  } else if (presentCore >= 2) {
    completeness = 'partial';
  } else {
    completeness = 'minimal';
  }

  if (options.requireMinimumAddress === true && (!line1 || !locality)) {
    pushError(
      errors,
      P10CustomerGeoErrorCode.MissingRequiredAddress,
      'address',
      'Minimum address requires both line1 and locality.',
    );
  }

  // Country & administrative-area consistency ONLY when explicit reference data is provided
  let adminAreaReferenceChecked = false;
  const uncertaintyNotes: string[] = [];
  if (countryCode !== null && administrativeArea !== null) {
    const entry = countryReferenceData.find((e) => e.countryCode === countryCode);
    if (entry && entry.knownAdministrativeAreas.length > 0) {
      adminAreaReferenceChecked = true;
      const targetNorm = collapseWhitespace(administrativeArea).toLowerCase();
      const matched = entry.knownAdministrativeAreas.some(
        (area) => collapseWhitespace(area).toLowerCase() === targetNorm,
      );
      if (!matched) {
        pushError(
          errors,
          P10CustomerGeoErrorCode.AdminAreaConsistencyFailed,
          'address.administrativeArea',
          `administrativeArea '${administrativeArea}' is not in caller-supplied reference list for '${countryCode}'.`,
        );
      }
    } else {
      uncertaintyNotes.push(
        `No reference administrative-area data supplied for '${countryCode}'; skipped country-specific check.`,
      );
    }
  }

  const computedNorm = normalizeCustomerAddress({
    line1,
    line2,
    locality,
    administrativeArea,
    postalCode,
    countryCode,
  });

  if (normalizedAddress !== null) {
    if (!isRecord(normalizedAddress)) {
      pushError(
        errors,
        P10CustomerGeoErrorCode.AddressNormalizationMismatch,
        'normalizedAddress',
        'normalizedAddress must be an object or null.',
      );
    } else if (computedNorm === null) {
      pushError(
        errors,
        P10CustomerGeoErrorCode.AddressNormalizationMismatch,
        'normalizedAddress',
        'normalizedAddress must be null when all address components are missing.',
      );
    } else if (
      normalizedAddress.formattedSingleLine !== computedNorm.formattedSingleLine ||
      normalizedAddress.canonicalKey !== computedNorm.canonicalKey ||
      normalizedAddress.normalizationVersion !== P10_DEFAULT_NORMALIZATION_VERSION
    ) {
      pushError(
        errors,
        P10CustomerGeoErrorCode.AddressNormalizationMismatch,
        'normalizedAddress',
        'normalizedAddress does not match deterministic normalization of address components.',
      );
    }
  }

  return finalize(
    Object.freeze({
      completeness,
      normalizedAddress: computedNorm,
      missingComponents: Object.freeze(missingComponents),
      adminAreaReferenceChecked,
      uncertaintyNotes: Object.freeze(uncertaintyNotes),
    }),
    errors,
  );
}

// ---------------------------------------------------------------------------
// 2. Coordinate, Confidence, Provenance & Customer Reference Helpers
// ---------------------------------------------------------------------------

function validateCoordinates(
  coords: unknown,
  crs: string,
  path: string,
  errors: P10CustomerGeoError[],
): coords is P10CustomerGeoCoordinates {
  if (!isRecord(coords)) {
    pushError(errors, P10CustomerGeoErrorCode.InvalidCoordinate, path, 'Coordinates object is required.');
    return false;
  }
  const { longitude, latitude, altitudeMeters, horizontalAccuracyMeters } = coords;
  if (
    typeof longitude !== 'number' ||
    typeof latitude !== 'number' ||
    !Number.isFinite(longitude) ||
    !Number.isFinite(latitude)
  ) {
    pushError(
      errors,
      P10CustomerGeoErrorCode.InvalidCoordinate,
      path,
      'longitude and latitude must be finite numbers.',
    );
    return false;
  }
  if (crs === P10_SUPPORTED_WGS84_CRS) {
    if (longitude < -180 || longitude > 180 || latitude < -90 || latitude > 90) {
      pushError(
        errors,
        P10CustomerGeoErrorCode.CoordinateOutOfRange,
        path,
        `WGS84 coordinate [${longitude}, ${latitude}] out of bounds (lon [-180,180], lat [-90,90]).`,
      );
    }
  }
  if (
    altitudeMeters !== null &&
    (typeof altitudeMeters !== 'number' || !Number.isFinite(altitudeMeters))
  ) {
    pushError(
      errors,
      P10CustomerGeoErrorCode.InvalidCoordinate,
      `${path}.altitudeMeters`,
      'altitudeMeters must be null or a finite number.',
    );
  }
  if (
    horizontalAccuracyMeters !== null &&
    (typeof horizontalAccuracyMeters !== 'number' ||
      !Number.isFinite(horizontalAccuracyMeters) ||
      horizontalAccuracyMeters < 0)
  ) {
    pushError(
      errors,
      P10CustomerGeoErrorCode.InvalidCoordinate,
      `${path}.horizontalAccuracyMeters`,
      'horizontalAccuracyMeters must be null or a non-negative finite number.',
    );
  }
  return true;
}

function validateConfidenceMetadata(
  conf: unknown,
  path: string,
  errors: P10CustomerGeoError[],
): conf is P10LocationConfidenceMetadata {
  if (!isRecord(conf)) {
    pushError(
      errors,
      P10CustomerGeoErrorCode.InvalidConfidenceMetadata,
      path,
      'confidence metadata object is required.',
    );
    return false;
  }
  if (typeof conf.level !== 'string' || !VALID_CONFIDENCE_LEVELS.has(conf.level)) {
    pushError(
      errors,
      P10CustomerGeoErrorCode.InvalidConfidenceMetadata,
      `${path}.level`,
      `Unsupported confidence level '${String(conf.level)}'.`,
    );
  }
  if (conf.score !== null) {
    if (
      typeof conf.score !== 'number' ||
      !Number.isFinite(conf.score) ||
      conf.score < 0 ||
      conf.score > 1
    ) {
      pushError(
        errors,
        P10CustomerGeoErrorCode.InvalidConfidenceMetadata,
        `${path}.score`,
        'confidence.score must be null or a finite number in [0, 1].',
      );
    }
  }
  if (
    typeof conf.precisionClass !== 'string' ||
    !VALID_PRECISION_CLASSES.has(conf.precisionClass)
  ) {
    pushError(
      errors,
      P10CustomerGeoErrorCode.InvalidConfidenceMetadata,
      `${path}.precisionClass`,
      `Unsupported precisionClass '${String(conf.precisionClass)}'.`,
    );
  }
  if (typeof conf.hasConflictingCandidates !== 'boolean') {
    pushError(
      errors,
      P10CustomerGeoErrorCode.InvalidConfidenceMetadata,
      `${path}.hasConflictingCandidates`,
      'hasConflictingCandidates must be boolean.',
    );
  }
  if (conf.conflictDistanceMeters !== null) {
    if (
      typeof conf.conflictDistanceMeters !== 'number' ||
      !Number.isFinite(conf.conflictDistanceMeters) ||
      conf.conflictDistanceMeters < 0
    ) {
      pushError(
        errors,
        P10CustomerGeoErrorCode.InvalidConfidenceMetadata,
        `${path}.conflictDistanceMeters`,
        'conflictDistanceMeters must be null or non-negative finite number.',
      );
    }
  }
  if (
    conf.conflictNote !== null &&
    (typeof conf.conflictNote !== 'string' ||
      conf.conflictNote.trim().length < 3 ||
      CONTROL_CHAR_REGEX.test(conf.conflictNote))
  ) {
    pushError(
      errors,
      P10CustomerGeoErrorCode.InvalidConfidenceMetadata,
      `${path}.conflictNote`,
      'conflictNote must be null or a safe non-empty string.',
    );
  }
  if (conf.hasConflictingCandidates === true && conf.conflictNote === null) {
    pushError(
      errors,
      P10CustomerGeoErrorCode.ConflictingLocation,
      `${path}.conflictNote`,
      'Conflicting location results must document conflictNote.',
    );
  }
  return true;
}

function validateCustomerReference(
  ref: unknown,
  expectedTenantId: string,
  path: string,
  errors: P10CustomerGeoError[],
): ref is P10CustomerReference {
  if (!isRecord(ref)) {
    pushError(
      errors,
      P10CustomerGeoErrorCode.InvalidCustomerReference,
      path,
      'customerRef object is required.',
    );
    return false;
  }
  const tenantRes = validateP10TenantContext({
    tenantId: ref.tenantId,
    isolationMode: 'strict_row_scoped',
    source: ref.tenantSource,
  });
  if (!tenantRes.ok) {
    pushError(
      errors,
      P10CustomerGeoErrorCode.FoundationValidationFailed,
      `${path}.tenantId`,
      tenantRes.errors.map((e) => e.message).join('; '),
    );
  } else if (ref.tenantId !== expectedTenantId) {
    pushError(
      errors,
      P10CustomerGeoErrorCode.CrossTenantReference,
      `${path}.tenantId`,
      `Cross-tenant customer reference rejected ('${String(ref.tenantId)}' !== '${expectedTenantId}').`,
    );
  }
  if (typeof ref.partyId !== 'string' || !SAFE_EXT_ID_REGEX.test(ref.partyId)) {
    pushError(
      errors,
      P10CustomerGeoErrorCode.InvalidCustomerReference,
      `${path}.partyId`,
      'partyId must be a valid P5 PartyId string.',
    );
  }
  if (typeof ref.customerId !== 'string' || !SAFE_EXT_ID_REGEX.test(ref.customerId)) {
    pushError(
      errors,
      P10CustomerGeoErrorCode.InvalidCustomerReference,
      `${path}.customerId`,
      'customerId must be a valid P5 CustomerId string.',
    );
  }
  if (
    ref.outletId !== null &&
    (typeof ref.outletId !== 'string' || !SAFE_EXT_ID_REGEX.test(ref.outletId))
  ) {
    pushError(
      errors,
      P10CustomerGeoErrorCode.InvalidCustomerReference,
      `${path}.outletId`,
      'outletId must be null or a valid P5 OutletId string.',
    );
  }
  const p5Res = validateP10ExternalEntityRef(ref.p5SourceRef, expectedTenantId);
  if (!p5Res.ok) {
    const hasCross = p5Res.errors.some((e) => e.code === 'P10_CROSS_TENANT_REFERENCE');
    pushError(
      errors,
      hasCross
        ? P10CustomerGeoErrorCode.CrossTenantReference
        : P10CustomerGeoErrorCode.InvalidCustomerReference,
      `${path}.p5SourceRef`,
      p5Res.errors.map((e) => e.message).join('; '),
    );
  } else if (p5Res.value.sourceDomain !== P10SourceDomain.P5_PartyIdentity) {
    pushError(
      errors,
      P10CustomerGeoErrorCode.InvalidCustomerReference,
      `${path}.p5SourceRef.sourceDomain`,
      'Customer reference sourceDomain must be P5_PartyIdentity.',
    );
  } else if (p5Res.value.sourceEntityId !== ref.customerId) {
    pushError(
      errors,
      P10CustomerGeoErrorCode.InvalidCustomerReference,
      `${path}.p5SourceRef.sourceEntityId`,
      'p5SourceRef.sourceEntityId must match customerRef.customerId.',
    );
  }
  if (ref.ownsCustomerIdentity !== false || ref.coordinatesEstablishIdentity !== false) {
    pushError(
      errors,
      P10CustomerGeoErrorCode.IdentityOwnershipClaimForbidden,
      path,
      'Customer geography cannot claim customer identity ownership or establish identity via coordinates.',
    );
  }
  return true;
}

function validateProvenance(
  prov: unknown,
  path: string,
  errors: P10CustomerGeoError[],
): boolean {
  if (!isRecord(prov)) {
    pushError(
      errors,
      P10CustomerGeoErrorCode.MissingProvenance,
      path,
      'provenance metadata object is required.',
    );
    return false;
  }
  if (typeof prov.sourceKind !== 'string' || !VALID_SOURCE_KINDS.has(prov.sourceKind)) {
    pushError(
      errors,
      P10CustomerGeoErrorCode.MissingProvenance,
      `${path}.sourceKind`,
      `Unsupported sourceKind '${String(prov.sourceKind)}'.`,
    );
  }
  if (
    typeof prov.sourceRef !== 'string' ||
    prov.sourceRef.trim().length < 3 ||
    CONTROL_CHAR_REGEX.test(prov.sourceRef)
  ) {
    pushError(
      errors,
      P10CustomerGeoErrorCode.MissingProvenance,
      `${path}.sourceRef`,
      'provenance.sourceRef must be a safe non-empty string.',
    );
  }
  if (
    typeof prov.capturedAtUtc !== 'string' ||
    !isValidIsoUtcTimestamp(prov.capturedAtUtc)
  ) {
    pushError(
      errors,
      P10CustomerGeoErrorCode.MissingProvenance,
      `${path}.capturedAtUtc`,
      'provenance.capturedAtUtc must be a valid ISO-8601 UTC timestamp.',
    );
  }
  if (
    typeof prov.capturedByActorId !== 'string' ||
    !SAFE_ACTOR_REGEX.test(prov.capturedByActorId)
  ) {
    pushError(
      errors,
      P10CustomerGeoErrorCode.MissingProvenance,
      `${path}.capturedByActorId`,
      'provenance.capturedByActorId must be a valid actor identifier.',
    );
  }
  if (
    prov.actorKind !== ActorKind.HumanUser &&
    prov.actorKind !== ActorKind.ServiceAccount &&
    prov.actorKind !== ActorKind.AiAgent
  ) {
    pushError(
      errors,
      P10CustomerGeoErrorCode.MissingProvenance,
      `${path}.actorKind`,
      `Unsupported actorKind '${String(prov.actorKind)}'.`,
    );
  }
  if (prov.providerRef !== null) {
    if (!isRecord(prov.providerRef)) {
      pushError(
        errors,
        P10CustomerGeoErrorCode.MissingProvenance,
        `${path}.providerRef`,
        'providerRef must be an object or null.',
      );
    } else {
      if (
        typeof prov.providerRef.providerId !== 'string' ||
        !SAFE_PROVIDER_ID_REGEX.test(prov.providerRef.providerId)
      ) {
        pushError(
          errors,
          P10CustomerGeoErrorCode.InvalidGeocodingContract,
          `${path}.providerRef.providerId`,
          'Invalid providerId format.',
        );
      }
      if (
        typeof prov.providerRef.providerResultRef !== 'string' ||
        prov.providerRef.providerResultRef.trim().length < 3 ||
        CONTROL_CHAR_REGEX.test(prov.providerRef.providerResultRef)
      ) {
        pushError(
          errors,
          P10CustomerGeoErrorCode.InvalidGeocodingContract,
          `${path}.providerRef.providerResultRef`,
          'Invalid providerResultRef.',
        );
      }
      if (
        typeof prov.providerRef.requestCorrelationId !== 'string' ||
        !SAFE_TRACE_ID_REGEX.test(prov.providerRef.requestCorrelationId)
      ) {
        pushError(
          errors,
          P10CustomerGeoErrorCode.InvalidGeocodingContract,
          `${path}.providerRef.requestCorrelationId`,
          'Invalid requestCorrelationId.',
        );
      }
      if (
        typeof prov.providerRef.geocodedAtUtc !== 'string' ||
        !isValidIsoUtcTimestamp(prov.providerRef.geocodedAtUtc)
      ) {
        pushError(
          errors,
          P10CustomerGeoErrorCode.InvalidGeocodingContract,
          `${path}.providerRef.geocodedAtUtc`,
          'geocodedAtUtc must be a valid ISO-8601 UTC timestamp.',
        );
      }
    }
  } else if (prov.sourceKind === 'geocoded_provider') {
    pushError(
      errors,
      P10CustomerGeoErrorCode.MissingProvenance,
      `${path}.providerRef`,
      "providerRef is required when sourceKind is 'geocoded_provider'.",
    );
  }
  return true;
}

// ---------------------------------------------------------------------------
// 3. Customer Location Projection Record Validator
// ---------------------------------------------------------------------------

export function validateCustomerLocationRecord(
  record: unknown,
  expectedTenantId: string,
  options: {
    readonly countryReferenceData?: readonly P10CountryReferenceEntry[];
    readonly requireMinimumAddress?: boolean;
  } = {},
): P10CustomerGeoResult<P10CustomerLocationRecord> {
  const errors: P10CustomerGeoError[] = [];
  if (!scanHostileInput(record, 'location', errors)) {
    return finalize(null as unknown as P10CustomerLocationRecord, errors);
  }
  if (!isRecord(record)) {
    pushError(
      errors,
      P10CustomerGeoErrorCode.MalformedInput,
      'location',
      'Customer location record must be an object.',
    );
    return finalize(null as unknown as P10CustomerLocationRecord, errors);
  }
  if (record.contractVersion !== P10_CUSTOMER_GEO_CONTRACT_VERSION) {
    pushError(
      errors,
      P10CustomerGeoErrorCode.UnsupportedContractVersion,
      'location.contractVersion',
      `contractVersion must equal '${P10_CUSTOMER_GEO_CONTRACT_VERSION}'.`,
    );
  }
  if (!isPrefixedId(record.locationId, P10_CUSTOMER_LOCATION_ID_PREFIX)) {
    pushError(
      errors,
      P10CustomerGeoErrorCode.InvalidLocationId,
      'location.locationId',
      `locationId must start with '${P10_CUSTOMER_LOCATION_ID_PREFIX}'.`,
    );
  }
  if (!isPrefixedId(record.locationVersionId, P10_CUSTOMER_LOCATION_VERSION_ID_PREFIX)) {
    pushError(
      errors,
      P10CustomerGeoErrorCode.InvalidLocationId,
      'location.locationVersionId',
      `locationVersionId must start with '${P10_CUSTOMER_LOCATION_VERSION_ID_PREFIX}'.`,
    );
  }

  validateCustomerReference(record.customerRef, expectedTenantId, 'location.customerRef', errors);

  const addrRes = validateAddressQuality(
    record.address,
    record.normalizedAddress,
    options.countryReferenceData ?? [],
    { requireMinimumAddress: options.requireMinimumAddress },
  );
  if (!addrRes.ok) {
    errors.push(...addrRes.errors);
  } else if (record.addressCompleteness !== addrRes.value.completeness) {
    pushError(
      errors,
      P10CustomerGeoErrorCode.MalformedAddress,
      'location.addressCompleteness',
      `addressCompleteness '${String(record.addressCompleteness)}' does not match evaluated '${addrRes.value.completeness}'.`,
    );
  }

  if (typeof record.crs !== 'string' || !SAFE_CRS_REGEX.test(record.crs)) {
    pushError(
      errors,
      P10CustomerGeoErrorCode.InvalidCrs,
      'location.crs',
      `Invalid CRS identifier '${String(record.crs)}'.`,
    );
  }

  const avail = record.locationAvailability;
  if (typeof avail !== 'string' || !VALID_AVAILABILITY_STATES.has(avail)) {
    pushError(
      errors,
      P10CustomerGeoErrorCode.LocationAvailabilityMismatch,
      'location.locationAvailability',
      `Unsupported locationAvailability '${String(avail)}'.`,
    );
  } else if (avail === 'present') {
    if (record.coordinates === null) {
      pushError(
        errors,
        P10CustomerGeoErrorCode.LocationAvailabilityMismatch,
        'location.coordinates',
        "coordinates must be provided when locationAvailability is 'present'.",
      );
    } else if (typeof record.crs === 'string' && SAFE_CRS_REGEX.test(record.crs)) {
      validateCoordinates(record.coordinates, record.crs, 'location.coordinates', errors);
      if (record.crs !== P10_SUPPORTED_WGS84_CRS) {
        pushError(
          errors,
          P10CustomerGeoErrorCode.UnsupportedCrsUncertainty,
          'location.crs',
          `CRS '${record.crs}' is non-WGS84; coordinate range validation is uncertain.`,
        );
      }
    }
  } else if (record.coordinates !== null) {
    pushError(
      errors,
      P10CustomerGeoErrorCode.LocationAvailabilityMismatch,
      'location.coordinates',
      `coordinates must be null when locationAvailability is '${avail}'.`,
    );
  }

  validateProvenance(record.provenance, 'location.provenance', errors);
  validateConfidenceMetadata(record.confidence, 'location.confidence', errors);

  if (
    typeof record.verificationStatus !== 'string' ||
    !VALID_VERIFICATION_STATUSES.has(record.verificationStatus)
  ) {
    pushError(
      errors,
      P10CustomerGeoErrorCode.InvalidVerificationStatus,
      'location.verificationStatus',
      `Unsupported verificationStatus '${String(record.verificationStatus)}'.`,
    );
  } else if (record.verificationStatus === 'VERIFIED') {
    if (record.locationAvailability !== 'present' || record.coordinates === null) {
      pushError(
        errors,
        P10CustomerGeoErrorCode.UnsupportedVerificationUpgrade,
        'location.verificationStatus',
        'VERIFIED location requires present, valid coordinates.',
      );
    }
    if (
      isRecord(record.provenance) &&
      record.provenance.sourceKind === 'unknown'
    ) {
      pushError(
        errors,
        P10CustomerGeoErrorCode.UnsupportedVerificationUpgrade,
        'location.verificationStatus',
        "VERIFIED location cannot have provenance.sourceKind === 'unknown'.",
      );
    }
    if (
      typeof record.verifiedAtUtc !== 'string' ||
      !isValidIsoUtcTimestamp(record.verifiedAtUtc) ||
      typeof record.verifiedByActorId !== 'string' ||
      !SAFE_ACTOR_REGEX.test(record.verifiedByActorId) ||
      typeof record.verificationEvidenceRef !== 'string' ||
      record.verificationEvidenceRef.trim().length < 3
    ) {
      pushError(
        errors,
        P10CustomerGeoErrorCode.UnsupportedVerificationUpgrade,
        'location.verifiedAtUtc',
        'VERIFIED location requires verifiedAtUtc, verifiedByActorId, and verificationEvidenceRef.',
      );
    }
  } else {
    if (record.verifiedAtUtc !== null || record.verifiedByActorId !== null) {
      pushError(
        errors,
        P10CustomerGeoErrorCode.UnsupportedVerificationUpgrade,
        'location.verifiedAtUtc',
        `Non-VERIFIED status '${record.verificationStatus}' must not carry verifiedAtUtc/verifiedByActorId stamps.`,
      );
    }
  }

  if (
    record.supersedesLocationVersionId !== null &&
    !isPrefixedId(record.supersedesLocationVersionId, P10_CUSTOMER_LOCATION_VERSION_ID_PREFIX)
  ) {
    pushError(
      errors,
      P10CustomerGeoErrorCode.InvalidLocationId,
      'location.supersedesLocationVersionId',
      `supersedesLocationVersionId must be null or start with '${P10_CUSTOMER_LOCATION_VERSION_ID_PREFIX}'.`,
    );
  } else if (record.supersedesLocationVersionId === record.locationVersionId) {
    pushError(
      errors,
      P10CustomerGeoErrorCode.HistoricalRewriteForbidden,
      'location.supersedesLocationVersionId',
      'Location version cannot supersede itself.',
    );
  }

  const btRes = validateP10BiTemporalMetadata(record.biTemporal, expectedTenantId);
  if (!btRes.ok) {
    pushError(
      errors,
      P10CustomerGeoErrorCode.FoundationValidationFailed,
      'location.biTemporal',
      btRes.errors.map((e) => e.message).join('; '),
    );
  }

  const concRes = validateP10ConcurrencyMetadata(record.concurrency);
  if (!concRes.ok) {
    const hasAi = concRes.errors.some((e) => e.code === 'P10_AI_ACTOR_FORBIDDEN');
    pushError(
      errors,
      hasAi
        ? P10CustomerGeoErrorCode.AiActorForbidden
        : P10CustomerGeoErrorCode.VersionConflict,
      'location.concurrency',
      concRes.errors.map((e) => e.message).join('; '),
    );
  }

  if (record.trace !== null) {
    const traceRes = validateP10TraceContext(record.trace);
    if (!traceRes.ok) {
      pushError(
        errors,
        P10CustomerGeoErrorCode.FoundationValidationFailed,
        'location.trace',
        traceRes.errors.map((e) => e.message).join('; '),
      );
    }
  }

  if (record.preservesHistoricalVisitEvidence !== true) {
    pushError(
      errors,
      P10CustomerGeoErrorCode.HistoricalVisitEvidenceTampered,
      'location.preservesHistoricalVisitEvidence',
      'preservesHistoricalVisitEvidence must remain strictly true.',
    );
  }
  if (record.coordinatesEstablishIdentity !== false) {
    pushError(
      errors,
      P10CustomerGeoErrorCode.IdentityOwnershipClaimForbidden,
      'location.coordinatesEstablishIdentity',
      'coordinatesEstablishIdentity must remain strictly false.',
    );
  }

  return finalize(record as unknown as P10CustomerLocationRecord, errors);
}

// ---------------------------------------------------------------------------
// 4. Location Verification Lifecycle Transition Validator
// ---------------------------------------------------------------------------

export function validateLocationVerificationTransition(
  input: P10LocationVerificationTransitionInput,
): P10CustomerGeoResult<P10LocationVerificationStatus> {
  const errors: P10CustomerGeoError[] = [];
  if (!scanHostileInput(input, 'transition', errors)) {
    return finalize('UNVERIFIED', errors);
  }

  const from = input.record.verificationStatus;
  const to = input.targetStatus;

  if (!VALID_VERIFICATION_STATUSES.has(from)) {
    pushError(
      errors,
      P10CustomerGeoErrorCode.InvalidVerificationStatus,
      'transition.record.verificationStatus',
      `Unsupported source verification status '${String(from)}'.`,
    );
    return finalize(to, errors);
  }
  if (!VALID_VERIFICATION_STATUSES.has(to)) {
    pushError(
      errors,
      P10CustomerGeoErrorCode.InvalidVerificationStatus,
      'transition.targetStatus',
      `Unsupported target verification status '${String(to)}'.`,
    );
    return finalize(to, errors);
  }

  if (input.actorKind === ActorKind.AiAgent) {
    pushError(
      errors,
      P10CustomerGeoErrorCode.AiActorForbidden,
      'transition.actorKind',
      'AI agents cannot execute customer location verification transitions.',
    );
  } else if (
    input.actorKind !== ActorKind.HumanUser &&
    input.actorKind !== ActorKind.ServiceAccount
  ) {
    pushError(
      errors,
      P10CustomerGeoErrorCode.InvalidVerificationTransition,
      'transition.actorKind',
      `Unsupported actorKind '${String(input.actorKind)}'.`,
    );
  }

  if (!isValidIsoUtcTimestamp(input.transitionedAtUtc)) {
    pushError(
      errors,
      P10CustomerGeoErrorCode.MalformedInput,
      'transition.transitionedAtUtc',
      'transitionedAtUtc must be a valid ISO-8601 UTC timestamp.',
    );
  }
  if (!SAFE_ACTOR_REGEX.test(input.transitionedByActorId)) {
    pushError(
      errors,
      P10CustomerGeoErrorCode.MalformedInput,
      'transition.transitionedByActorId',
      'transitionedByActorId must be a valid actor identifier.',
    );
  }

  if (P10_LOCATION_VERIFICATION_TERMINAL_STATUSES.has(from)) {
    pushError(
      errors,
      P10CustomerGeoErrorCode.InvalidVerificationTransition,
      'transition.targetStatus',
      `Terminal verification status '${from}' cannot transition to '${to}'.`,
    );
  } else if (!P10_LOCATION_VERIFICATION_TRANSITIONS[from].includes(to)) {
    pushError(
      errors,
      P10CustomerGeoErrorCode.InvalidVerificationTransition,
      'transition.targetStatus',
      `Verification transition '${from}' -> '${to}' is not permitted.`,
    );
  }

  if (to === 'VERIFIED') {
    if (input.record.locationAvailability !== 'present' || input.record.coordinates === null) {
      pushError(
        errors,
        P10CustomerGeoErrorCode.UnsupportedVerificationUpgrade,
        'transition.record.coordinates',
        'Cannot verify location without present, valid coordinates.',
      );
    }
    if (input.record.provenance.sourceKind === 'unknown') {
      pushError(
        errors,
        P10CustomerGeoErrorCode.UnsupportedVerificationUpgrade,
        'transition.record.provenance.sourceKind',
        "Cannot verify location with 'unknown' provenance.",
      );
    }
    if (
      typeof input.evidenceRef !== 'string' ||
      input.evidenceRef.trim().length < 3 ||
      CONTROL_CHAR_REGEX.test(input.evidenceRef)
    ) {
      pushError(
        errors,
        P10CustomerGeoErrorCode.UnsupportedVerificationUpgrade,
        'transition.evidenceRef',
        'Verification requires explicit non-empty evidenceRef.',
      );
    }
    const conf = input.record.confidence;
    const isWeakOrConflicting =
      conf.hasConflictingCandidates || conf.level === 'low' || conf.level === 'unknown';
    const hasHumanOverride =
      from === 'MANUAL_REVIEW_REQUIRED' &&
      input.actorKind === ActorKind.HumanUser &&
      typeof input.manualOverrideReason === 'string' &&
      input.manualOverrideReason.trim().length >= 3 &&
      !CONTROL_CHAR_REGEX.test(input.manualOverrideReason);

    if (isWeakOrConflicting && !hasHumanOverride) {
      pushError(
        errors,
        P10CustomerGeoErrorCode.UnsupportedVerificationUpgrade,
        'transition.record.confidence',
        'Low-confidence, unknown-confidence, or conflicting location cannot be verified without human manual-review override reason.',
      );
    }
  }

  if (
    (to === 'VERIFICATION_FAILED' || to === 'MANUAL_REVIEW_REQUIRED') &&
    (typeof input.reason !== 'string' ||
      input.reason.trim().length < 3 ||
      CONTROL_CHAR_REGEX.test(input.reason))
  ) {
    pushError(
      errors,
      P10CustomerGeoErrorCode.MalformedInput,
      'transition.reason',
      `Transition to '${to}' requires an explicit reason.`,
    );
  }

  return finalize(to, errors);
}

// ---------------------------------------------------------------------------
// 5. Correction History Validator (Preserves Prior Versions & Visit Evidence)
// ---------------------------------------------------------------------------

export function validateCustomerLocationCorrection(
  prior: P10CustomerLocationRecord,
  next: P10CustomerLocationRecord,
  options: {
    readonly countryReferenceData?: readonly P10CountryReferenceEntry[];
  } = {},
): P10CustomerGeoResult<P10CustomerLocationRecord> {
  const errors: P10CustomerGeoError[] = [];
  const pRes = validateCustomerLocationRecord(prior, prior.customerRef.tenantId, options);
  if (!pRes.ok) errors.push(...pRes.errors);
  const nRes = validateCustomerLocationRecord(next, prior.customerRef.tenantId, options);
  if (!nRes.ok) errors.push(...nRes.errors);

  if (next.locationId !== prior.locationId) {
    pushError(
      errors,
      P10CustomerGeoErrorCode.HistoricalRewriteForbidden,
      'next.locationId',
      'Location correction must preserve locationId.',
    );
  }
  if (
    next.customerRef.partyId !== prior.customerRef.partyId ||
    next.customerRef.customerId !== prior.customerRef.customerId ||
    next.customerRef.outletId !== prior.customerRef.outletId
  ) {
    pushError(
      errors,
      P10CustomerGeoErrorCode.InvalidCustomerReference,
      'next.customerRef',
      'Location correction must preserve P5 partyId, customerId, and outletId.',
    );
  }
  if (next.locationVersionId === prior.locationVersionId) {
    pushError(
      errors,
      P10CustomerGeoErrorCode.HistoricalRewriteForbidden,
      'next.locationVersionId',
      'Correction must create a new locationVersionId instead of overwriting the prior version.',
    );
  }
  if (next.supersedesLocationVersionId !== prior.locationVersionId) {
    pushError(
      errors,
      P10CustomerGeoErrorCode.HistoricalRewriteForbidden,
      'next.supersedesLocationVersionId',
      `Correction must explicitly supersede '${prior.locationVersionId}'.`,
    );
  }
  if (
    typeof next.correctionReason !== 'string' ||
    next.correctionReason.trim().length < 3 ||
    CONTROL_CHAR_REGEX.test(next.correctionReason)
  ) {
    pushError(
      errors,
      P10CustomerGeoErrorCode.MissingCorrectionReason,
      'next.correctionReason',
      'Location correction must document an explicit non-empty correctionReason.',
    );
  }

  // Distinguish business-effective time vs recording time via P10.01 bi-temporal append
  const btRes = validateP10HistoricalRevisionAppend(prior.biTemporal, next.biTemporal);
  if (!btRes.ok) {
    pushError(
      errors,
      P10CustomerGeoErrorCode.HistoricalRewriteForbidden,
      'next.biTemporal',
      btRes.errors.map((e) => e.message).join('; '),
    );
  }

  // Detect stale updates via P10.01 optimistic concurrency check
  const concRes = validateP10ConcurrencyMetadata(next.concurrency, prior.concurrency);
  if (!concRes.ok) {
    const hasAi = concRes.errors.some((e) => e.code === 'P10_AI_ACTOR_FORBIDDEN');
    pushError(
      errors,
      hasAi
        ? P10CustomerGeoErrorCode.AiActorForbidden
        : P10CustomerGeoErrorCode.VersionConflict,
      'next.concurrency',
      concRes.errors.map((e) => e.message).join('; '),
    );
  }

  // Guard silent verification upgrades across corrections
  if (prior.verificationStatus !== next.verificationStatus) {
    const trRes = validateLocationVerificationTransition({
      record: { ...next, verificationStatus: prior.verificationStatus },
      targetStatus: next.verificationStatus,
      transitionedAtUtc: next.verifiedAtUtc ?? next.concurrency.updatedAtUtc,
      transitionedByActorId: next.verifiedByActorId ?? next.concurrency.updatedByActorId,
      actorKind: next.concurrency.actorKind,
      evidenceRef: next.verificationEvidenceRef,
      reason: next.correctionReason,
      manualOverrideReason:
        prior.verificationStatus === 'MANUAL_REVIEW_REQUIRED' ? next.correctionReason : null,
    });
    if (!trRes.ok) {
      errors.push(...trRes.errors);
    }
  }

  return finalize(next, errors);
}

// ---------------------------------------------------------------------------
// 6. Provider-Independent Geocoding Request / Result Validators
// ---------------------------------------------------------------------------

export function validateGeocodingRequest(
  request: unknown,
  expectedTenantId: string,
): P10CustomerGeoResult<P10GeocodingRequest> {
  const errors: P10CustomerGeoError[] = [];
  if (!scanHostileInput(request, 'geocodingRequest', errors)) {
    return finalize(null as unknown as P10GeocodingRequest, errors);
  }
  if (!isRecord(request)) {
    pushError(
      errors,
      P10CustomerGeoErrorCode.InvalidGeocodingContract,
      'geocodingRequest',
      'Geocoding request must be an object.',
    );
    return finalize(null as unknown as P10GeocodingRequest, errors);
  }
  if (request.contractVersion !== P10_CUSTOMER_GEO_CONTRACT_VERSION) {
    pushError(
      errors,
      P10CustomerGeoErrorCode.UnsupportedContractVersion,
      'geocodingRequest.contractVersion',
      `contractVersion must equal '${P10_CUSTOMER_GEO_CONTRACT_VERSION}'.`,
    );
  }
  if (!isPrefixedId(request.requestId, P10_GEOCODING_REQUEST_ID_PREFIX)) {
    pushError(
      errors,
      P10CustomerGeoErrorCode.InvalidGeocodingContract,
      'geocodingRequest.requestId',
      `requestId must start with '${P10_GEOCODING_REQUEST_ID_PREFIX}'.`,
    );
  }
  if (
    typeof request.correlationId !== 'string' ||
    !SAFE_TRACE_ID_REGEX.test(request.correlationId)
  ) {
    pushError(
      errors,
      P10CustomerGeoErrorCode.InvalidGeocodingContract,
      'geocodingRequest.correlationId',
      'correlationId must be 8-128 safe characters.',
    );
  }
  const tRes = validateP10TenantContext({
    tenantId: request.tenantId,
    isolationMode: 'strict_row_scoped',
    source: request.tenantSource,
  });
  if (!tRes.ok) {
    pushError(
      errors,
      P10CustomerGeoErrorCode.FoundationValidationFailed,
      'geocodingRequest.tenantId',
      tRes.errors.map((e) => e.message).join('; '),
    );
  } else if (request.tenantId !== expectedTenantId) {
    pushError(
      errors,
      P10CustomerGeoErrorCode.CrossTenantReference,
      'geocodingRequest.tenantId',
      'Cross-tenant geocoding request rejected.',
    );
  }
  if (!isPrefixedId(request.customerLocationId, P10_CUSTOMER_LOCATION_ID_PREFIX)) {
    pushError(
      errors,
      P10CustomerGeoErrorCode.InvalidLocationId,
      'geocodingRequest.customerLocationId',
      `customerLocationId must start with '${P10_CUSTOMER_LOCATION_ID_PREFIX}'.`,
    );
  }
  const addrRes = validateAddressQuality(request.addressQuery, request.normalizedQuery);
  if (!addrRes.ok) errors.push(...addrRes.errors);
  if (typeof request.targetCrs !== 'string' || !SAFE_CRS_REGEX.test(request.targetCrs)) {
    pushError(
      errors,
      P10CustomerGeoErrorCode.InvalidCrs,
      'geocodingRequest.targetCrs',
      'Invalid targetCrs.',
    );
  }
  if (
    typeof request.requestedAtUtc !== 'string' ||
    !isValidIsoUtcTimestamp(request.requestedAtUtc)
  ) {
    pushError(
      errors,
      P10CustomerGeoErrorCode.InvalidGeocodingContract,
      'geocodingRequest.requestedAtUtc',
      'requestedAtUtc must be a valid ISO-8601 UTC timestamp.',
    );
  }
  if (
    typeof request.requestedByActorId !== 'string' ||
    !SAFE_ACTOR_REGEX.test(request.requestedByActorId)
  ) {
    pushError(
      errors,
      P10CustomerGeoErrorCode.InvalidGeocodingContract,
      'geocodingRequest.requestedByActorId',
      'Invalid requestedByActorId.',
    );
  }

  return finalize(request as unknown as P10GeocodingRequest, errors);
}

export function validateGeocodingResult(
  result: unknown,
  expectedTenantId: string,
  request?: P10GeocodingRequest,
): P10CustomerGeoResult<P10GeocodingResult> {
  const errors: P10CustomerGeoError[] = [];
  if (!scanHostileInput(result, 'geocodingResult', errors)) {
    return finalize(null as unknown as P10GeocodingResult, errors);
  }
  if (!isRecord(result)) {
    pushError(
      errors,
      P10CustomerGeoErrorCode.InvalidGeocodingContract,
      'geocodingResult',
      'Geocoding result must be an object.',
    );
    return finalize(null as unknown as P10GeocodingResult, errors);
  }
  if (result.contractVersion !== P10_CUSTOMER_GEO_CONTRACT_VERSION) {
    pushError(
      errors,
      P10CustomerGeoErrorCode.UnsupportedContractVersion,
      'geocodingResult.contractVersion',
      `contractVersion must equal '${P10_CUSTOMER_GEO_CONTRACT_VERSION}'.`,
    );
  }
  if (result.isLiveProviderCall !== false) {
    pushError(
      errors,
      P10CustomerGeoErrorCode.LiveGeocodingForbidden,
      'geocodingResult.isLiveProviderCall',
      'P10.04 forbids live geocoding provider calls (isLiveProviderCall must be false).',
    );
  }
  if (!isPrefixedId(result.resultId, P10_GEOCODING_RESULT_ID_PREFIX)) {
    pushError(
      errors,
      P10CustomerGeoErrorCode.InvalidGeocodingContract,
      'geocodingResult.resultId',
      `resultId must start with '${P10_GEOCODING_RESULT_ID_PREFIX}'.`,
    );
  }
  if (!isPrefixedId(result.requestId, P10_GEOCODING_REQUEST_ID_PREFIX)) {
    pushError(
      errors,
      P10CustomerGeoErrorCode.InvalidGeocodingContract,
      'geocodingResult.requestId',
      `requestId must start with '${P10_GEOCODING_REQUEST_ID_PREFIX}'.`,
    );
  }
  if (result.tenantId !== expectedTenantId) {
    pushError(
      errors,
      P10CustomerGeoErrorCode.CrossTenantReference,
      'geocodingResult.tenantId',
      'Cross-tenant geocoding result rejected.',
    );
  }
  if (request !== undefined) {
    if (result.requestId !== request.requestId) {
      pushError(
        errors,
        P10CustomerGeoErrorCode.GeocodingCorrelationMismatch,
        'geocodingResult.requestId',
        'result.requestId does not match request.requestId.',
      );
    }
    if (result.correlationId !== request.correlationId) {
      pushError(
        errors,
        P10CustomerGeoErrorCode.GeocodingCorrelationMismatch,
        'geocodingResult.correlationId',
        'result.correlationId does not match request.correlationId.',
      );
    }
    if (result.tenantId !== request.tenantId) {
      pushError(
        errors,
        P10CustomerGeoErrorCode.CrossTenantReference,
        'geocodingResult.tenantId',
        'result.tenantId does not match request.tenantId.',
      );
    }
    const reqMs = parseIsoUtcEpochMs(request.requestedAtUtc);
    const resMs = parseIsoUtcEpochMs(result.respondedAtUtc);
    if (reqMs !== null && resMs !== null && resMs < reqMs) {
      pushError(
        errors,
        P10CustomerGeoErrorCode.InvalidGeocodingContract,
        'geocodingResult.respondedAtUtc',
        'respondedAtUtc must not precede requestedAtUtc.',
      );
    }
  }
  if (
    typeof result.providerId !== 'string' ||
    !SAFE_PROVIDER_ID_REGEX.test(result.providerId)
  ) {
    pushError(
      errors,
      P10CustomerGeoErrorCode.InvalidGeocodingContract,
      'geocodingResult.providerId',
      'Invalid providerId.',
    );
  }
  if (
    typeof result.respondedAtUtc !== 'string' ||
    !isValidIsoUtcTimestamp(result.respondedAtUtc)
  ) {
    pushError(
      errors,
      P10CustomerGeoErrorCode.InvalidGeocodingContract,
      'geocodingResult.respondedAtUtc',
      'respondedAtUtc must be a valid ISO-8601 UTC timestamp.',
    );
  }
  validateConfidenceMetadata(result.confidence, 'geocodingResult.confidence', errors);

  if (!Array.isArray(result.candidates)) {
    pushError(
      errors,
      P10CustomerGeoErrorCode.InvalidGeocodingContract,
      'geocodingResult.candidates',
      'candidates must be an array.',
    );
  } else if (result.candidates.length > P10_MAX_GEOCODING_CANDIDATES) {
    pushError(
      errors,
      P10CustomerGeoErrorCode.InvalidGeocodingContract,
      'geocodingResult.candidates',
      `candidates exceeds max (${P10_MAX_GEOCODING_CANDIDATES}).`,
    );
  } else {
    for (let i = 0; i < result.candidates.length; i += 1) {
      const cand = result.candidates[i] as P10GeocodingCandidate;
      if (!isRecord(cand)) {
        pushError(
          errors,
          P10CustomerGeoErrorCode.InvalidGeocodingContract,
          `geocodingResult.candidates[${i}]`,
          'Candidate must be an object.',
        );
        continue;
      }
      if (typeof cand.crs !== 'string' || !SAFE_CRS_REGEX.test(cand.crs)) {
        pushError(
          errors,
          P10CustomerGeoErrorCode.InvalidCrs,
          `geocodingResult.candidates[${i}].crs`,
          'Invalid candidate CRS.',
        );
      } else {
        validateCoordinates(
          cand.coordinates,
          cand.crs,
          `geocodingResult.candidates[${i}].coordinates`,
          errors,
        );
      }
      validateConfidenceMetadata(
        cand.confidence,
        `geocodingResult.candidates[${i}].confidence`,
        errors,
      );
    }
  }

  const status = result.status;
  if (typeof status !== 'string' || !VALID_GEOCODING_STATUSES.has(status)) {
    pushError(
      errors,
      P10CustomerGeoErrorCode.InvalidGeocodingContract,
      'geocodingResult.status',
      `Unsupported geocoding status '${String(status)}'.`,
    );
  } else if (status === 'matched') {
    if (!isRecord(result.selectedCandidate)) {
      pushError(
        errors,
        P10CustomerGeoErrorCode.InvalidGeocodingContract,
        'geocodingResult.selectedCandidate',
        "selectedCandidate is required when status is 'matched'.",
      );
    } else if (typeof result.selectedCandidate.crs === 'string' && SAFE_CRS_REGEX.test(result.selectedCandidate.crs)) {
      validateCoordinates(
        result.selectedCandidate.coordinates,
        result.selectedCandidate.crs,
        'geocodingResult.selectedCandidate.coordinates',
        errors,
      );
    }
    if (result.failureCode !== null) {
      pushError(
        errors,
        P10CustomerGeoErrorCode.InvalidGeocodingContract,
        'geocodingResult.failureCode',
        "failureCode must be null when status is 'matched'.",
      );
    }
  } else if (status === 'conflicting') {
    if (result.selectedCandidate !== null) {
      pushError(
        errors,
        P10CustomerGeoErrorCode.ConflictingLocation,
        'geocodingResult.selectedCandidate',
        'Conflicting geocoding result must not silently select a winning candidate.',
      );
    }
    if (!Array.isArray(result.candidates) || result.candidates.length < 2) {
      pushError(
        errors,
        P10CustomerGeoErrorCode.ConflictingLocation,
        'geocodingResult.candidates',
        "Conflicting geocoding result must preserve at least 2 candidates.",
      );
    }
    if (isRecord(result.confidence) && result.confidence.hasConflictingCandidates !== true) {
      pushError(
        errors,
        P10CustomerGeoErrorCode.ConflictingLocation,
        'geocodingResult.confidence.hasConflictingCandidates',
        "Conflicting result must set confidence.hasConflictingCandidates = true.",
      );
    }
  } else if (status === 'timeout') {
    if (result.failureCode !== 'TIMEOUT') {
      pushError(
        errors,
        P10CustomerGeoErrorCode.InvalidGeocodingContract,
        'geocodingResult.failureCode',
        "status 'timeout' must specify failureCode 'TIMEOUT'.",
      );
    }
  } else if (status === 'provider_unavailable') {
    if (result.failureCode !== 'PROVIDER_UNAVAILABLE') {
      pushError(
        errors,
        P10CustomerGeoErrorCode.InvalidGeocodingContract,
        'geocodingResult.failureCode',
        "status 'provider_unavailable' must specify failureCode 'PROVIDER_UNAVAILABLE'.",
      );
    }
  } else if (status === 'no_match') {
    if (result.failureCode !== 'NO_MATCH') {
      pushError(
        errors,
        P10CustomerGeoErrorCode.InvalidGeocodingContract,
        'geocodingResult.failureCode',
        "status 'no_match' must specify failureCode 'NO_MATCH'.",
      );
    }
  } else if (status === 'failed') {
    if (
      typeof result.failureCode !== 'string' ||
      !VALID_FAILURE_CODES.has(result.failureCode as P10GeocodingFailureCode)
    ) {
      pushError(
        errors,
        P10CustomerGeoErrorCode.InvalidGeocodingContract,
        'geocodingResult.failureCode',
        "status 'failed' requires an explicit valid failureCode.",
      );
    }
  }

  return finalize(result as unknown as P10GeocodingResult, errors);
}
