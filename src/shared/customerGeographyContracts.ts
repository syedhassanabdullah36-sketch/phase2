/**
 * P10.04 — Customer Geography & Location Quality Contracts.
 *
 * Pure, database-agnostic, isomorphic TypeScript contracts layered on
 * P10.01 (`fieldSalesFoundationContracts.ts`), P10.02
 * (`territoryHierarchyContracts.ts`), P10.03 (`territoryGeospatialContracts.ts`),
 * and existing P5 identity references (`PartyId`, `CustomerId`, `OutletId`).
 *
 * STRICT BOUNDARIES:
 * - Authoritative customer identity and customer master records remain owned by P5.
 * - Coordinates NEVER independently establish customer identity.
 * - Does NOT invent country-specific address rules without explicit reference data.
 * - Zero live geocoding APIs, map-provider connections, DB schemas, migrations,
 *   persistence, HTTP APIs, mobile code, territory assignments (P10.05+), or
 *   territory membership.
 * - Zero edits to P5/P6/P7/P8/P9/P11, P10.01–P10.03, F6, or `src/shared/index.ts`.
 */

import { AiAuthorityLevel, DomainId } from './constants.ts';
import {
  P10_FOUNDATION_CONTRACT_VERSION,
  type P10BiTemporalMetadata,
  type P10ConcurrencyMetadata,
  type P10CorrelationId,
  type P10ExternalEntityRef,
  type P10IsoUtcTimestamp,
  type P10TenantContextSource,
  type P10TraceContext,
} from './fieldSalesFoundationContracts.ts';
import type { OutletId } from './outletIdentityContracts.ts';
import type { CustomerId, PartyId } from './partyIdentityContracts.ts';
import type { ActorId, ActorKind, TenantId } from './security.ts';
import {
  P10_GEO_CONTRACT_VERSION,
  P10_SUPPORTED_WGS84_CRS,
} from './territoryGeospatialContracts.ts';
import { P10_TERRITORY_CONTRACT_VERSION } from './territoryHierarchyContracts.ts';

export const P10_CUSTOMER_GEO_CONTRACT_VERSION = 'p10.04.v1' as const;
export const P10_DEFAULT_NORMALIZATION_VERSION = 'addr-norm.v1' as const;
export const P10_CUSTOMER_GEO_DEFAULT_CRS = P10_SUPPORTED_WGS84_CRS;

/** Safety caps preventing unbounded string/candidate payloads. */
export const P10_MAX_ADDRESS_LINE_LENGTH = 240 as const;
export const P10_MAX_ADDRESS_FIELD_LENGTH = 120 as const;
export const P10_MAX_POSTAL_CODE_LENGTH = 32 as const;
export const P10_MAX_GEOCODING_CANDIDATES = 25 as const;

// ---------------------------------------------------------------------------
// Branded P10.04 Identifiers
// ---------------------------------------------------------------------------

declare const p10CustomerLocationIdBrand: unique symbol;
declare const p10CustomerLocationVersionIdBrand: unique symbol;
declare const p10GeocodingRequestIdBrand: unique symbol;
declare const p10GeocodingResultIdBrand: unique symbol;

export type P10CustomerLocationId = string & { readonly [p10CustomerLocationIdBrand]: true };
export type P10CustomerLocationVersionId = string & {
  readonly [p10CustomerLocationVersionIdBrand]: true;
};
export type P10GeocodingRequestId = string & { readonly [p10GeocodingRequestIdBrand]: true };
export type P10GeocodingResultId = string & { readonly [p10GeocodingResultIdBrand]: true };

export const P10_CUSTOMER_LOCATION_ID_PREFIX = 'cloc_' as const;
export const P10_CUSTOMER_LOCATION_VERSION_ID_PREFIX = 'clov_' as const;
export const P10_GEOCODING_REQUEST_ID_PREFIX = 'greq_' as const;
export const P10_GEOCODING_RESULT_ID_PREFIX = 'gres_' as const;

export const asP10CustomerLocationId = (v: string): P10CustomerLocationId =>
  v as P10CustomerLocationId;
export const asP10CustomerLocationVersionId = (v: string): P10CustomerLocationVersionId =>
  v as P10CustomerLocationVersionId;
export const asP10GeocodingRequestId = (v: string): P10GeocodingRequestId =>
  v as P10GeocodingRequestId;
export const asP10GeocodingResultId = (v: string): P10GeocodingResultId =>
  v as P10GeocodingResultId;

// ---------------------------------------------------------------------------
// Strict P10.04 Non-Claims
// ---------------------------------------------------------------------------

export interface P10CustomerGeoNonClaims {
  readonly contractVersion: typeof P10_CUSTOMER_GEO_CONTRACT_VERSION;
  readonly foundationVersion: typeof P10_FOUNDATION_CONTRACT_VERSION;
  readonly territoryVersion: typeof P10_TERRITORY_CONTRACT_VERSION;
  readonly geoBoundaryVersion: typeof P10_GEO_CONTRACT_VERSION;
  readonly hostDomainId: DomainId;
  readonly aiAuthorityLevel: AiAuthorityLevel;
  readonly isPersisted: false;
  readonly ownsCustomerIdentity: false;
  readonly isAddressMasterAuthority: false;
  readonly coordinatesEstablishCustomerIdentity: false;
  readonly inventsCountryAddressRules: false;
  readonly performsLiveGeocoding: false;
  readonly includesTerritoryAssignments: false;
  readonly includesTerritoryMembership: false;
  readonly rewritesHistoricalVisitEvidence: false;
  readonly startsP1005OrLater: false;
}

export const P10_CUSTOMER_GEO_NON_CLAIMS: P10CustomerGeoNonClaims = Object.freeze({
  contractVersion: P10_CUSTOMER_GEO_CONTRACT_VERSION,
  foundationVersion: P10_FOUNDATION_CONTRACT_VERSION,
  territoryVersion: P10_TERRITORY_CONTRACT_VERSION,
  geoBoundaryVersion: P10_GEO_CONTRACT_VERSION,
  hostDomainId: DomainId.CoreDistribution,
  aiAuthorityLevel: AiAuthorityLevel.None,
  isPersisted: false as const,
  ownsCustomerIdentity: false as const,
  isAddressMasterAuthority: false as const,
  coordinatesEstablishCustomerIdentity: false as const,
  inventsCountryAddressRules: false as const,
  performsLiveGeocoding: false as const,
  includesTerritoryAssignments: false as const,
  includesTerritoryMembership: false as const,
  rewritesHistoricalVisitEvidence: false as const,
  startsP1005OrLater: false as const,
});

// ---------------------------------------------------------------------------
// Tenant-Scoped P5 Customer Reference (Read-Only Ownership Link)
// ---------------------------------------------------------------------------

export interface P10CustomerReference {
  readonly tenantId: TenantId;
  readonly tenantSource: P10TenantContextSource;
  readonly partyId: PartyId;
  readonly customerId: CustomerId;
  readonly outletId: OutletId | null;
  readonly p5SourceRef: P10ExternalEntityRef;
  readonly ownsCustomerIdentity: false;
  readonly coordinatesEstablishIdentity: false;
}

// ---------------------------------------------------------------------------
// Address Components, Reference Data & Normalized Representation
// ---------------------------------------------------------------------------

export interface P10AddressComponents {
  readonly line1: string | null;
  readonly line2: string | null;
  readonly locality: string | null;
  readonly administrativeArea: string | null;
  readonly postalCode: string | null;
  /** Optional ISO-3166-1 alpha-2 uppercase country code (syntax-checked only). */
  readonly countryCode: string | null;
}

export interface P10NormalizedAddress {
  readonly formattedSingleLine: string;
  readonly canonicalKey: string;
  readonly normalizationVersion: typeof P10_DEFAULT_NORMALIZATION_VERSION;
}

/**
 * Caller-supplied reference entry for country + administrative-area checks.
 * No country-specific rules are invented when reference data is omitted.
 */
export interface P10CountryReferenceEntry {
  readonly countryCode: string;
  readonly knownAdministrativeAreas: readonly string[];
}

export type P10AddressCompletenessClass = 'complete' | 'partial' | 'minimal' | 'missing';

export interface P10AddressQualityEvaluation {
  readonly completeness: P10AddressCompletenessClass;
  readonly normalizedAddress: P10NormalizedAddress | null;
  readonly missingComponents: readonly string[];
  readonly adminAreaReferenceChecked: boolean;
  readonly uncertaintyNotes: readonly string[];
}

// ---------------------------------------------------------------------------
// Geographic Coordinates, Quality, Confidence & Provenance
// ---------------------------------------------------------------------------

export interface P10CustomerGeoCoordinates {
  readonly longitude: number;
  readonly latitude: number;
  readonly altitudeMeters: number | null;
  readonly horizontalAccuracyMeters: number | null;
}

export type P10LocationAvailabilityState = 'present' | 'missing' | 'unknown' | 'unavailable';

export type P10LocationSourceKind =
  | 'geocoded_provider'
  | 'manual_entry'
  | 'field_survey'
  | 'customer_declared'
  | 'imported_external'
  | 'unknown';

export type P10LocationConfidenceLevel = 'high' | 'medium' | 'low' | 'unknown';

export type P10LocationPrecisionClass =
  | 'rooftop'
  | 'street'
  | 'locality'
  | 'region'
  | 'approximate'
  | 'unknown';

export interface P10LocationConfidenceMetadata {
  readonly level: P10LocationConfidenceLevel;
  /** Optional normalized confidence score in [0, 1]. */
  readonly score: number | null;
  readonly precisionClass: P10LocationPrecisionClass;
  readonly hasConflictingCandidates: boolean;
  readonly conflictDistanceMeters: number | null;
  readonly conflictNote: string | null;
}

export interface P10GeocodingProviderRef {
  readonly providerId: string;
  readonly providerResultRef: string;
  readonly requestCorrelationId: P10CorrelationId;
  readonly geocodedAtUtc: P10IsoUtcTimestamp;
}

export interface P10LocationProvenance {
  readonly sourceKind: P10LocationSourceKind;
  readonly sourceRef: string;
  readonly capturedAtUtc: P10IsoUtcTimestamp;
  readonly capturedByActorId: ActorId;
  readonly actorKind: ActorKind;
  readonly providerRef: P10GeocodingProviderRef | null;
  readonly evidenceNote: string | null;
}

// ---------------------------------------------------------------------------
// Location Verification Lifecycle
// ---------------------------------------------------------------------------

export type P10LocationVerificationStatus =
  | 'UNVERIFIED'
  | 'PENDING_VERIFICATION'
  | 'VERIFIED'
  | 'VERIFICATION_FAILED'
  | 'MANUAL_REVIEW_REQUIRED'
  | 'SUPERSEDED';

export const P10_LOCATION_VERIFICATION_STATUSES: readonly P10LocationVerificationStatus[] =
  Object.freeze([
    'UNVERIFIED',
    'PENDING_VERIFICATION',
    'VERIFIED',
    'VERIFICATION_FAILED',
    'MANUAL_REVIEW_REQUIRED',
    'SUPERSEDED',
  ] as const);

export const P10_LOCATION_VERIFICATION_TERMINAL_STATUSES: ReadonlySet<P10LocationVerificationStatus> =
  new Set<P10LocationVerificationStatus>(['SUPERSEDED']);

/**
 * Closed-set verification lifecycle transition table.
 * Prevents silent upgrades from UNVERIFIED or VERIFICATION_FAILED directly to VERIFIED.
 */
export const P10_LOCATION_VERIFICATION_TRANSITIONS: Readonly<
  Record<P10LocationVerificationStatus, readonly P10LocationVerificationStatus[]>
> = Object.freeze({
  UNVERIFIED: Object.freeze(['PENDING_VERIFICATION', 'MANUAL_REVIEW_REQUIRED', 'SUPERSEDED'] as const),
  PENDING_VERIFICATION: Object.freeze([
    'VERIFIED',
    'VERIFICATION_FAILED',
    'MANUAL_REVIEW_REQUIRED',
    'SUPERSEDED',
  ] as const),
  VERIFICATION_FAILED: Object.freeze([
    'PENDING_VERIFICATION',
    'MANUAL_REVIEW_REQUIRED',
    'SUPERSEDED',
  ] as const),
  MANUAL_REVIEW_REQUIRED: Object.freeze([
    'PENDING_VERIFICATION',
    'VERIFIED',
    'VERIFICATION_FAILED',
    'SUPERSEDED',
  ] as const),
  VERIFIED: Object.freeze(['MANUAL_REVIEW_REQUIRED', 'SUPERSEDED'] as const),
  SUPERSEDED: Object.freeze([] as const),
});

export interface P10LocationVerificationTransitionInput {
  readonly record: P10CustomerLocationRecord;
  readonly targetStatus: P10LocationVerificationStatus;
  readonly transitionedAtUtc: P10IsoUtcTimestamp;
  readonly transitionedByActorId: ActorId;
  readonly actorKind: ActorKind;
  readonly evidenceRef: string | null;
  readonly reason: string | null;
  readonly manualOverrideReason: string | null;
}

// ---------------------------------------------------------------------------
// Customer Location Projection Record (Versioned & Correction-Tracked)
// ---------------------------------------------------------------------------

export interface P10CustomerLocationRecord {
  readonly contractVersion: typeof P10_CUSTOMER_GEO_CONTRACT_VERSION;
  readonly locationId: P10CustomerLocationId;
  readonly locationVersionId: P10CustomerLocationVersionId;
  readonly customerRef: P10CustomerReference;
  readonly address: P10AddressComponents;
  readonly normalizedAddress: P10NormalizedAddress | null;
  readonly addressCompleteness: P10AddressCompletenessClass;
  readonly locationAvailability: P10LocationAvailabilityState;
  readonly crs: string;
  readonly coordinates: P10CustomerGeoCoordinates | null;
  readonly provenance: P10LocationProvenance;
  readonly confidence: P10LocationConfidenceMetadata;
  readonly verificationStatus: P10LocationVerificationStatus;
  readonly verificationEvidenceRef: string | null;
  readonly verifiedAtUtc: P10IsoUtcTimestamp | null;
  readonly verifiedByActorId: ActorId | null;
  readonly correctionReason: string | null;
  readonly supersedesLocationVersionId: P10CustomerLocationVersionId | null;
  readonly biTemporal: P10BiTemporalMetadata;
  readonly concurrency: P10ConcurrencyMetadata;
  readonly trace: P10TraceContext | null;
  readonly preservesHistoricalVisitEvidence: true;
  readonly coordinatesEstablishIdentity: false;
}

// ---------------------------------------------------------------------------
// Provider-Independent Geocoding Request / Result Contracts (No Live Calls)
// ---------------------------------------------------------------------------

export type P10GeocodingFailureCode =
  | 'INVALID_ADDRESS'
  | 'NO_MATCH'
  | 'AMBIGUOUS_MATCH'
  | 'RATE_LIMITED'
  | 'TIMEOUT'
  | 'PROVIDER_UNAVAILABLE'
  | 'QUOTA_EXCEEDED'
  | 'AUTH_FAILED'
  | 'INVALID_RESPONSE'
  | 'INTERNAL_ERROR';

export type P10GeocodingResultStatus =
  | 'matched'
  | 'conflicting'
  | 'no_match'
  | 'failed'
  | 'timeout'
  | 'provider_unavailable';

export interface P10GeocodingRequest {
  readonly contractVersion: typeof P10_CUSTOMER_GEO_CONTRACT_VERSION;
  readonly requestId: P10GeocodingRequestId;
  readonly correlationId: P10CorrelationId;
  readonly tenantId: TenantId;
  readonly tenantSource: P10TenantContextSource;
  readonly customerLocationId: P10CustomerLocationId;
  readonly addressQuery: P10AddressComponents;
  readonly normalizedQuery: P10NormalizedAddress | null;
  readonly targetCrs: string;
  readonly requestedAtUtc: P10IsoUtcTimestamp;
  readonly requestedByActorId: ActorId;
}

export interface P10GeocodingCandidate {
  readonly providerResultRef: string;
  readonly coordinates: P10CustomerGeoCoordinates;
  readonly crs: string;
  readonly formattedAddress: string;
  readonly confidence: P10LocationConfidenceMetadata;
}

export interface P10GeocodingResult {
  readonly contractVersion: typeof P10_CUSTOMER_GEO_CONTRACT_VERSION;
  readonly resultId: P10GeocodingResultId;
  readonly requestId: P10GeocodingRequestId;
  readonly correlationId: P10CorrelationId;
  readonly tenantId: TenantId;
  readonly providerId: string;
  readonly providerResultRef: string | null;
  readonly status: P10GeocodingResultStatus;
  readonly failureCode: P10GeocodingFailureCode | null;
  readonly failureMessage: string | null;
  readonly selectedCandidate: P10GeocodingCandidate | null;
  readonly candidates: readonly P10GeocodingCandidate[];
  readonly confidence: P10LocationConfidenceMetadata;
  readonly respondedAtUtc: P10IsoUtcTimestamp;
  readonly isLiveProviderCall: false;
}

// ---------------------------------------------------------------------------
// Error & Result Contracts
// ---------------------------------------------------------------------------

export enum P10CustomerGeoErrorCode {
  HostileInput = 'P10CG_HOSTILE_INPUT',
  MalformedInput = 'P10CG_MALFORMED_INPUT',
  UnsupportedContractVersion = 'P10CG_UNSUPPORTED_CONTRACT_VERSION',
  InvalidLocationId = 'P10CG_INVALID_LOCATION_ID',
  CrossTenantReference = 'P10CG_CROSS_TENANT_REFERENCE',
  InvalidCustomerReference = 'P10CG_INVALID_CUSTOMER_REFERENCE',
  IdentityOwnershipClaimForbidden = 'P10CG_IDENTITY_OWNERSHIP_CLAIM_FORBIDDEN',
  MalformedAddress = 'P10CG_MALFORMED_ADDRESS',
  AddressNormalizationMismatch = 'P10CG_ADDRESS_NORMALIZATION_MISMATCH',
  AdminAreaConsistencyFailed = 'P10CG_ADMIN_AREA_CONSISTENCY_FAILED',
  MissingRequiredAddress = 'P10CG_MISSING_REQUIRED_ADDRESS',
  InvalidCrs = 'P10CG_INVALID_CRS',
  UnsupportedCrsUncertainty = 'P10CG_UNSUPPORTED_CRS_UNCERTAINTY',
  InvalidCoordinate = 'P10CG_INVALID_COORDINATE',
  CoordinateOutOfRange = 'P10CG_COORDINATE_OUT_OF_RANGE',
  LocationAvailabilityMismatch = 'P10CG_LOCATION_AVAILABILITY_MISMATCH',
  InvalidConfidenceMetadata = 'P10CG_INVALID_CONFIDENCE_METADATA',
  ConflictingLocation = 'P10CG_CONFLICTING_LOCATION',
  MissingProvenance = 'P10CG_MISSING_PROVENANCE',
  InvalidVerificationStatus = 'P10CG_INVALID_VERIFICATION_STATUS',
  InvalidVerificationTransition = 'P10CG_INVALID_VERIFICATION_TRANSITION',
  UnsupportedVerificationUpgrade = 'P10CG_UNSUPPORTED_VERIFICATION_UPGRADE',
  AiActorForbidden = 'P10CG_AI_ACTOR_FORBIDDEN',
  HistoricalRewriteForbidden = 'P10CG_HISTORICAL_REWRITE_FORBIDDEN',
  HistoricalVisitEvidenceTampered = 'P10CG_HISTORICAL_VISIT_EVIDENCE_TAMPERED',
  MissingCorrectionReason = 'P10CG_MISSING_CORRECTION_REASON',
  VersionConflict = 'P10CG_VERSION_CONFLICT',
  InvalidGeocodingContract = 'P10CG_INVALID_GEOCODING_CONTRACT',
  GeocodingCorrelationMismatch = 'P10CG_GEOCODING_CORRELATION_MISMATCH',
  LiveGeocodingForbidden = 'P10CG_LIVE_GEOCODING_FORBIDDEN',
  FoundationValidationFailed = 'P10CG_FOUNDATION_VALIDATION_FAILED',
}

export interface P10CustomerGeoError {
  readonly code: P10CustomerGeoErrorCode;
  readonly path: string;
  readonly message: string;
}

export type P10CustomerGeoResult<T> =
  | { readonly ok: true; readonly value: T; readonly errors: readonly [] }
  | {
      readonly ok: false;
      readonly status: 'invalid' | 'uncertain';
      readonly errors: readonly P10CustomerGeoError[];
    };
