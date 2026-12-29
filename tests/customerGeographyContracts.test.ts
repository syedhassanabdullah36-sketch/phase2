/**
 * P10.04 — Customer Geography & Location Quality Adversarial Tests.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';

import {
  P10_CUSTOMER_GEO_CONTRACT_VERSION,
  P10_CUSTOMER_GEO_DEFAULT_CRS,
  P10_CUSTOMER_GEO_NON_CLAIMS,
  P10CustomerGeoErrorCode,
  asP10CustomerLocationId,
  asP10CustomerLocationVersionId,
  asP10GeocodingRequestId,
  asP10GeocodingResultId,
  type P10AddressComponents,
  type P10CustomerLocationRecord,
  type P10GeocodingRequest,
  type P10GeocodingResult,
} from '../src/shared/customerGeographyContracts.ts';
import {
  normalizeCustomerAddress,
  validateAddressQuality,
  validateCustomerLocationCorrection,
  validateCustomerLocationRecord,
  validateGeocodingRequest,
  validateGeocodingResult,
  validateLocationVerificationTransition,
} from '../src/shared/customerGeographyValidators.ts';
import {
  P10_FOUNDATION_CONTRACT_VERSION,
  P10SourceDomain,
  asP10CorrelationId,
  asP10IsoUtcTimestamp,
  asP10RecordId,
  asP10VersionToken,
} from '../src/shared/fieldSalesFoundationContracts.ts';
import type { OutletId } from '../src/shared/outletIdentityContracts.ts';
import type { CustomerId, PartyId } from '../src/shared/partyIdentityContracts.ts';
import { ActorKind, type ActorId, type TenantId } from '../src/shared/security.ts';

const TENANT_A: TenantId = 'tenant-alpha-01';
const TENANT_B: TenantId = 'tenant-beta-02';
const ACTOR_OPS: ActorId = 'actor-field-ops-01';
const PARTY_A = 'pty_alpha_001' as PartyId;
const CUST_A = 'cust_alpha_001' as CustomerId;
const OUTLET_A = 'out_alpha_001' as OutletId;

const FULL_ADDRESS: P10AddressComponents = {
  line1: '14 Mall Road',
  line2: 'Suite 3B',
  locality: 'Lahore',
  administrativeArea: 'Punjab',
  postalCode: '54000',
  countryCode: 'PK',
};

function makeLocation(
  suffix: string,
  overrides: Partial<P10CustomerLocationRecord> = {},
): P10CustomerLocationRecord {
  const tenantId = overrides.customerRef?.tenantId ?? TENANT_A;
  const address = overrides.address ?? FULL_ADDRESS;
  const normalizedAddress =
    overrides.normalizedAddress !== undefined
      ? overrides.normalizedAddress
      : normalizeCustomerAddress(address);

  return {
    contractVersion: P10_CUSTOMER_GEO_CONTRACT_VERSION,
    locationId: asP10CustomerLocationId(`cloc_${suffix}`),
    locationVersionId: asP10CustomerLocationVersionId(`clov_${suffix}_v1`),
    customerRef: {
      tenantId,
      tenantSource: 'auth_token',
      partyId: PARTY_A,
      customerId: CUST_A,
      outletId: OUTLET_A,
      p5SourceRef: {
        sourceDomain: P10SourceDomain.P5_PartyIdentity,
        sourceEntityType: 'Customer',
        sourceEntityId: CUST_A,
        tenantId,
        sourceContractVersion: 'p5.2.v1',
        referenceMode: 'read_only_reference',
      },
      ownsCustomerIdentity: false,
      coordinatesEstablishIdentity: false,
    },
    address,
    normalizedAddress,
    addressCompleteness: 'complete',
    locationAvailability: 'present',
    crs: P10_CUSTOMER_GEO_DEFAULT_CRS,
    coordinates: {
      longitude: 74.3436,
      latitude: 31.5497,
      altitudeMeters: null,
      horizontalAccuracyMeters: 5,
    },
    provenance: {
      sourceKind: 'field_survey',
      sourceRef: 'SURVEY-2026-001',
      capturedAtUtc: asP10IsoUtcTimestamp('2026-12-01T08:00:00Z'),
      capturedByActorId: ACTOR_OPS,
      actorKind: ActorKind.HumanUser,
      providerRef: null,
      evidenceNote: 'Verified entrance pin during onboarding',
    },
    confidence: {
      level: 'high',
      score: 0.96,
      precisionClass: 'rooftop',
      hasConflictingCandidates: false,
      conflictDistanceMeters: null,
      conflictNote: null,
    },
    verificationStatus: 'UNVERIFIED',
    verificationEvidenceRef: null,
    verifiedAtUtc: null,
    verifiedByActorId: null,
    correctionReason: null,
    supersedesLocationVersionId: null,
    biTemporal: {
      recordId: asP10RecordId(`prec_cloc_${suffix}_r1`),
      tenantId,
      validTime: {
        validFromUtc: asP10IsoUtcTimestamp('2026-12-01T08:00:00Z'),
        validToUtc: null,
      },
      transactionTime: {
        recordedAtUtc: asP10IsoUtcTimestamp('2026-12-01T08:00:00Z'),
        supersededAtUtc: null,
        isCurrentRevision: true,
      },
      revisionNumber: 1,
      supersedesRecordId: null,
    },
    concurrency: {
      schemaVersion: P10_FOUNDATION_CONTRACT_VERSION,
      aggregateVersion: 1,
      versionToken: asP10VersionToken('v1:c0000001'),
      updatedAtUtc: asP10IsoUtcTimestamp('2026-12-01T08:00:00Z'),
      updatedByActorId: ACTOR_OPS,
      actorKind: ActorKind.HumanUser,
    },
    trace: null,
    preservesHistoricalVisitEvidence: true,
    coordinatesEstablishIdentity: false,
    ...overrides,
  };
}

describe('P10.04 — Customer Geography & Location Quality', () => {
  it('enforces non-claims, valid incomplete locations, cross-tenant customer references, and invalid coordinates', () => {
    assert.equal(P10_CUSTOMER_GEO_NON_CLAIMS.ownsCustomerIdentity, false);
    assert.equal(P10_CUSTOMER_GEO_NON_CLAIMS.isAddressMasterAuthority, false);
    assert.equal(P10_CUSTOMER_GEO_NON_CLAIMS.coordinatesEstablishCustomerIdentity, false);
    assert.equal(P10_CUSTOMER_GEO_NON_CLAIMS.inventsCountryAddressRules, false);
    assert.equal(P10_CUSTOMER_GEO_NON_CLAIMS.performsLiveGeocoding, false);
    assert.equal(P10_CUSTOMER_GEO_NON_CLAIMS.includesTerritoryAssignments, false);
    assert.equal(P10_CUSTOMER_GEO_NON_CLAIMS.includesTerritoryMembership, false);
    assert.equal(P10_CUSTOMER_GEO_NON_CLAIMS.startsP1005OrLater, false);

    // Valid complete customer location
    assert.equal(validateCustomerLocationRecord(makeLocation('ok-01'), TENANT_A).ok, true);

    // Valid incomplete location (missing coordinates & partial address explicitly represented)
    const partialAddress: P10AddressComponents = {
      line1: 'Shop 4 Main Bazaar',
      line2: null,
      locality: 'Multan',
      administrativeArea: null,
      postalCode: null,
      countryCode: null,
    };
    const incomplete = makeLocation('inc-01', {
      address: partialAddress,
      normalizedAddress: normalizeCustomerAddress(partialAddress),
      addressCompleteness: 'partial',
      locationAvailability: 'missing',
      coordinates: null,
      confidence: {
        level: 'unknown',
        score: null,
        precisionClass: 'unknown',
        hasConflictingCandidates: false,
        conflictDistanceMeters: null,
        conflictNote: null,
      },
    });
    assert.equal(validateCustomerLocationRecord(incomplete, TENANT_A).ok, true);

    // Valid explicit unavailable location state with all-missing address
    const emptyAddr: P10AddressComponents = {
      line1: null,
      line2: null,
      locality: null,
      administrativeArea: null,
      postalCode: null,
      countryCode: null,
    };
    const unavailable = makeLocation('unav-01', {
      address: emptyAddr,
      normalizedAddress: null,
      addressCompleteness: 'missing',
      locationAvailability: 'unavailable',
      coordinates: null,
    });
    assert.equal(validateCustomerLocationRecord(unavailable, TENANT_A).ok, true);

    // Cross-tenant customer reference rejected
    const xTenant = makeLocation('xten-01', {
      customerRef: {
        ...makeLocation('tmp').customerRef,
        tenantId: TENANT_B,
        p5SourceRef: {
          ...makeLocation('tmp').customerRef.p5SourceRef,
          tenantId: TENANT_B,
        },
      },
    });
    const xRes = validateCustomerLocationRecord(xTenant, TENANT_A);
    assert.equal(xRes.ok, false);
    if (!xRes.ok) {
      assert.ok(xRes.errors.some((e) => e.code === P10CustomerGeoErrorCode.CrossTenantReference));
    }

    // Attempt to claim coordinates establish identity or own customer identity
    const identityClaim = makeLocation('idcl-01', {
      coordinatesEstablishIdentity: true as unknown as false,
      customerRef: {
        ...makeLocation('tmp').customerRef,
        ownsCustomerIdentity: true as unknown as false,
      },
    });
    const idRes = validateCustomerLocationRecord(identityClaim, TENANT_A);
    assert.equal(idRes.ok, false);
    if (!idRes.ok) {
      assert.ok(
        idRes.errors.some((e) => e.code === P10CustomerGeoErrorCode.IdentityOwnershipClaimForbidden),
      );
    }

    // Invalid coordinates (out of WGS84 range, NaN, negative accuracy)
    const badCoord = makeLocation('crd-01', {
      coordinates: {
        longitude: 185,
        latitude: -95,
        altitudeMeters: Number.NaN,
        horizontalAccuracyMeters: -2,
      },
    });
    const badCoordRes = validateCustomerLocationRecord(badCoord, TENANT_A);
    assert.equal(badCoordRes.ok, false);
    if (!badCoordRes.ok) {
      const codes = new Set(badCoordRes.errors.map((e) => e.code));
      assert.ok(codes.has(P10CustomerGeoErrorCode.CoordinateOutOfRange));
      assert.ok(codes.has(P10CustomerGeoErrorCode.InvalidCoordinate));
    }

    // Non-WGS84 CRS returns status: 'uncertain'
    const nonWgs = makeLocation('crs-01', { crs: 'EPSG:3857' });
    const nonWgsRes = validateCustomerLocationRecord(nonWgs, TENANT_A);
    assert.equal(nonWgsRes.ok, false);
    if (!nonWgsRes.ok) {
      assert.equal(nonWgsRes.status, 'uncertain');
      assert.ok(nonWgsRes.errors.some((e) => e.code === P10CustomerGeoErrorCode.UnsupportedCrsUncertainty));
    }
  });

  it('validates address quality, rejects malformed/missing components, checks reference data only when supplied, and rejects normalization mismatches', () => {
    // Missing required address when caller opts in
    const emptyAddr: P10AddressComponents = {
      line1: null,
      line2: null,
      locality: null,
      administrativeArea: null,
      postalCode: null,
      countryCode: null,
    };
    const missRes = validateAddressQuality(emptyAddr, null, [], { requireMinimumAddress: true });
    assert.equal(missRes.ok, false);
    if (!missRes.ok) {
      assert.ok(missRes.errors.some((e) => e.code === P10CustomerGeoErrorCode.MissingRequiredAddress));
    }

    // Malformed components: whitespace-only line1, lowercase countryCode, invalid postal chars
    const malformedRes = validateAddressQuality({
      line1: '   ',
      line2: 'ok\u0000bad',
      locality: 'Karachi',
      administrativeArea: 'Sindh',
      postalCode: '75500$$',
      countryCode: 'pk',
    });
    assert.equal(malformedRes.ok, false);
    if (!malformedRes.ok) {
      assert.ok(malformedRes.errors.every((e) => e.code === P10CustomerGeoErrorCode.MalformedAddress));
    }

    // Does NOT invent country-specific rules when reference data is omitted
    const noRefRes = validateAddressQuality({
      ...FULL_ADDRESS,
      administrativeArea: 'Custom Province',
      postalCode: 'AB-1234',
    });
    assert.equal(noRefRes.ok, true);
    if (noRefRes.ok) {
      assert.equal(noRefRes.value.adminAreaReferenceChecked, false);
      assert.ok(noRefRes.value.uncertaintyNotes.length > 0);
    }

    // Checks admin area consistency when caller supplies reference data
    const refData = [{ countryCode: 'PK', knownAdministrativeAreas: ['Punjab', 'Sindh', 'KP'] }];
    const badAdmin = validateAddressQuality(
      { ...FULL_ADDRESS, administrativeArea: 'Atlantis' },
      null,
      refData,
    );
    assert.equal(badAdmin.ok, false);
    if (!badAdmin.ok) {
      assert.ok(badAdmin.errors.some((e) => e.code === P10CustomerGeoErrorCode.AdminAreaConsistencyFailed));
    }

    // Mismatched normalized address rejected
    const mismatchRes = validateAddressQuality(FULL_ADDRESS, {
      formattedSingleLine: 'Tampered Line',
      canonicalKey: 'tampered',
      normalizationVersion: 'addr-norm.v1',
    });
    assert.equal(mismatchRes.ok, false);
    if (!mismatchRes.ok) {
      assert.ok(mismatchRes.errors.some((e) => e.code === P10CustomerGeoErrorCode.AddressNormalizationMismatch));
    }
  });

  it('enforces verification lifecycle transitions and blocks silent upgrades, missing provenance, low-confidence auto-verify, and AI actors', () => {
    const unverified = makeLocation('ver-01', { verificationStatus: 'UNVERIFIED' });
    const pending = makeLocation('ver-02', { verificationStatus: 'PENDING_VERIFICATION' });
    const manualReview = makeLocation('ver-03', {
      verificationStatus: 'MANUAL_REVIEW_REQUIRED',
      confidence: {
        level: 'low',
        score: 0.35,
        precisionClass: 'approximate',
        hasConflictingCandidates: true,
        conflictDistanceMeters: 420,
        conflictNote: 'Two geocoding matches 420m apart',
      },
    });
    const superseded = makeLocation('ver-04', { verificationStatus: 'SUPERSEDED' });

    // Valid UNVERIFIED -> PENDING_VERIFICATION
    assert.equal(
      validateLocationVerificationTransition({
        record: unverified,
        targetStatus: 'PENDING_VERIFICATION',
        transitionedAtUtc: asP10IsoUtcTimestamp('2026-12-02T08:00:00Z'),
        transitionedByActorId: ACTOR_OPS,
        actorKind: ActorKind.HumanUser,
        evidenceRef: null,
        reason: null,
        manualOverrideReason: null,
      }).ok,
      true,
    );

    // Invalid silent upgrade UNVERIFIED -> VERIFIED
    const silentUpgrade = validateLocationVerificationTransition({
      record: unverified,
      targetStatus: 'VERIFIED',
      transitionedAtUtc: asP10IsoUtcTimestamp('2026-12-02T08:00:00Z'),
      transitionedByActorId: ACTOR_OPS,
      actorKind: ActorKind.HumanUser,
      evidenceRef: 'EV-001',
      reason: null,
      manualOverrideReason: null,
    });
    assert.equal(silentUpgrade.ok, false);
    if (!silentUpgrade.ok) {
      assert.ok(silentUpgrade.errors.some((e) => e.code === P10CustomerGeoErrorCode.InvalidVerificationTransition));
    }

    // Valid PENDING_VERIFICATION -> VERIFIED with evidence & high confidence
    assert.equal(
      validateLocationVerificationTransition({
        record: pending,
        targetStatus: 'VERIFIED',
        transitionedAtUtc: asP10IsoUtcTimestamp('2026-12-02T08:00:00Z'),
        transitionedByActorId: ACTOR_OPS,
        actorKind: ActorKind.HumanUser,
        evidenceRef: 'FIELD-PHOTO-001',
        reason: null,
        manualOverrideReason: null,
      }).ok,
      true,
    );

    // Low-confidence conflicting location blocked without human manualOverrideReason
    const noOverride = validateLocationVerificationTransition({
      record: manualReview,
      targetStatus: 'VERIFIED',
      transitionedAtUtc: asP10IsoUtcTimestamp('2026-12-02T08:00:00Z'),
      transitionedByActorId: ACTOR_OPS,
      actorKind: ActorKind.HumanUser,
      evidenceRef: 'REVIEW-001',
      reason: null,
      manualOverrideReason: null,
    });
    assert.equal(noOverride.ok, false);
    if (!noOverride.ok) {
      assert.ok(noOverride.errors.some((e) => e.code === P10CustomerGeoErrorCode.UnsupportedVerificationUpgrade));
    }

    // Allowed from MANUAL_REVIEW_REQUIRED with explicit human override reason
    assert.equal(
      validateLocationVerificationTransition({
        record: manualReview,
        targetStatus: 'VERIFIED',
        transitionedAtUtc: asP10IsoUtcTimestamp('2026-12-02T08:00:00Z'),
        transitionedByActorId: ACTOR_OPS,
        actorKind: ActorKind.HumanUser,
        evidenceRef: 'SITE-CONFIRM-001',
        reason: 'Confirmed on site',
        manualOverrideReason: 'Physical storefront matches candidate B',
      }).ok,
      true,
    );

    // AI agent cannot verify & terminal SUPERSEDED cannot transition
    const aiVerify = validateLocationVerificationTransition({
      record: pending,
      targetStatus: 'VERIFIED',
      transitionedAtUtc: asP10IsoUtcTimestamp('2026-12-02T08:00:00Z'),
      transitionedByActorId: 'actor-ai-bot-01',
      actorKind: ActorKind.AiAgent,
      evidenceRef: 'AI-SUGGEST-001',
      reason: null,
      manualOverrideReason: null,
    });
    assert.equal(aiVerify.ok, false);
    if (!aiVerify.ok) {
      assert.ok(aiVerify.errors.some((e) => e.code === P10CustomerGeoErrorCode.AiActorForbidden));
    }

    const fromSup = validateLocationVerificationTransition({
      record: superseded,
      targetStatus: 'PENDING_VERIFICATION',
      transitionedAtUtc: asP10IsoUtcTimestamp('2026-12-02T08:00:00Z'),
      transitionedByActorId: ACTOR_OPS,
      actorKind: ActorKind.HumanUser,
      evidenceRef: null,
      reason: null,
      manualOverrideReason: null,
    });
    assert.equal(fromSup.ok, false);

    // Missing providerRef when sourceKind is geocoded_provider
    const missingProv = makeLocation('prov-01', {
      provenance: {
        ...unverified.provenance,
        sourceKind: 'geocoded_provider',
        providerRef: null,
      },
    });
    const provRes = validateCustomerLocationRecord(missingProv, TENANT_A);
    assert.equal(provRes.ok, false);
    if (!provRes.ok) {
      assert.ok(provRes.errors.some((e) => e.code === P10CustomerGeoErrorCode.MissingProvenance));
    }
  });

  it('enforces correction history integrity, stale version detection, temporal separation, and historical visit evidence preservation', () => {
    const prior = makeLocation('corr-01', { verificationStatus: 'PENDING_VERIFICATION' });
    const validNext: P10CustomerLocationRecord = {
      ...prior,
      locationVersionId: asP10CustomerLocationVersionId('clov_corr-01_v2'),
      supersedesLocationVersionId: prior.locationVersionId,
      coordinates: {
        longitude: 74.3442,
        latitude: 31.5501,
        altitudeMeters: null,
        horizontalAccuracyMeters: 3,
      },
      verificationStatus: 'VERIFIED',
      verificationEvidenceRef: 'FIELD-PIN-002',
      verifiedAtUtc: asP10IsoUtcTimestamp('2026-12-02T09:00:00Z'),
      verifiedByActorId: ACTOR_OPS,
      correctionReason: 'Corrected entrance pin after field survey',
      biTemporal: {
        ...prior.biTemporal,
        recordId: asP10RecordId('prec_cloc_corr-01_r2'),
        revisionNumber: 2,
        supersedesRecordId: prior.biTemporal.recordId,
        validTime: {
          validFromUtc: asP10IsoUtcTimestamp('2026-12-01T12:00:00Z'),
          validToUtc: null,
        },
        transactionTime: {
          recordedAtUtc: asP10IsoUtcTimestamp('2026-12-02T09:00:00Z'),
          supersededAtUtc: null,
          isCurrentRevision: true,
        },
      },
      concurrency: {
        ...prior.concurrency,
        aggregateVersion: 2,
        versionToken: asP10VersionToken('v2:c0000002'),
        updatedAtUtc: asP10IsoUtcTimestamp('2026-12-02T09:00:00Z'),
      },
    };
    assert.equal(validateCustomerLocationCorrection(prior, validNext).ok, true);

    // Silent overwrite, missing reason, stale version, tampered visit evidence
    const badCorrection = {
      ...validNext,
      locationVersionId: prior.locationVersionId,
      supersedesLocationVersionId: null,
      correctionReason: null,
      concurrency: prior.concurrency,
      preservesHistoricalVisitEvidence: false as unknown as true,
    };
    const badRes = validateCustomerLocationCorrection(prior, badCorrection);
    assert.equal(badRes.ok, false);
    if (!badRes.ok) {
      const codes = new Set(badRes.errors.map((e) => e.code));
      assert.ok(codes.has(P10CustomerGeoErrorCode.HistoricalRewriteForbidden));
      assert.ok(codes.has(P10CustomerGeoErrorCode.MissingCorrectionReason));
      assert.ok(codes.has(P10CustomerGeoErrorCode.VersionConflict));
      assert.ok(codes.has(P10CustomerGeoErrorCode.HistoricalVisitEvidenceTampered));
    }

    // Invalid temporal range (validToUtc <= validFromUtc)
    const badTemp = makeLocation('tmp-01', {
      biTemporal: {
        ...prior.biTemporal,
        validTime: {
          validFromUtc: asP10IsoUtcTimestamp('2026-12-10T00:00:00Z'),
          validToUtc: asP10IsoUtcTimestamp('2026-12-01T00:00:00Z'),
        },
      },
    });
    assert.equal(validateCustomerLocationRecord(badTemp, TENANT_A).ok, false);

    // Correction jumping UNVERIFIED -> VERIFIED rejected
    const unvPrior = makeLocation('jmp-01', { verificationStatus: 'UNVERIFIED' });
    const jmpNext: P10CustomerLocationRecord = {
      ...validNext,
      locationId: unvPrior.locationId,
      locationVersionId: asP10CustomerLocationVersionId('clov_jmp-01_v2'),
      supersedesLocationVersionId: unvPrior.locationVersionId,
      biTemporal: {
        ...validNext.biTemporal,
        recordId: asP10RecordId('prec_cloc_jmp-01_r2'),
        supersedesRecordId: unvPrior.biTemporal.recordId,
      },
    };
    const jmpRes = validateCustomerLocationCorrection(unvPrior, jmpNext);
    assert.equal(jmpRes.ok, false);
    if (!jmpRes.ok) {
      assert.ok(jmpRes.errors.some((e) => e.code === P10CustomerGeoErrorCode.InvalidVerificationTransition));
    }
  });

  it('validates provider-independent geocoding contracts, rejects conflicting auto-selection and live calls, guards hostile inputs, purity, and barrel isolation', () => {
    const req: P10GeocodingRequest = {
      contractVersion: P10_CUSTOMER_GEO_CONTRACT_VERSION,
      requestId: asP10GeocodingRequestId('greq_0001'),
      correlationId: asP10CorrelationId('corr-geo-0001'),
      tenantId: TENANT_A,
      tenantSource: 'auth_token',
      customerLocationId: asP10CustomerLocationId('cloc_ok-01'),
      addressQuery: FULL_ADDRESS,
      normalizedQuery: normalizeCustomerAddress(FULL_ADDRESS),
      targetCrs: P10_CUSTOMER_GEO_DEFAULT_CRS,
      requestedAtUtc: asP10IsoUtcTimestamp('2026-12-01T10:00:00Z'),
      requestedByActorId: ACTOR_OPS,
    };
    assert.equal(validateGeocodingRequest(req, TENANT_A).ok, true);

    const candA = {
      providerResultRef: 'RES-A-001',
      coordinates: { longitude: 74.3436, latitude: 31.5497, altitudeMeters: null, horizontalAccuracyMeters: 10 },
      crs: P10_CUSTOMER_GEO_DEFAULT_CRS,
      formattedAddress: '14 Mall Road, Lahore',
      confidence: { level: 'medium' as const, score: 0.72, precisionClass: 'street' as const, hasConflictingCandidates: false, conflictDistanceMeters: null, conflictNote: null },
    };
    const candB = {
      providerResultRef: 'RES-B-002',
      coordinates: { longitude: 74.3511, latitude: 31.5522, altitudeMeters: null, horizontalAccuracyMeters: 15 },
      crs: P10_CUSTOMER_GEO_DEFAULT_CRS,
      formattedAddress: '14 Mall Road Block B, Lahore',
      confidence: { level: 'medium' as const, score: 0.69, precisionClass: 'street' as const, hasConflictingCandidates: false, conflictDistanceMeters: null, conflictNote: null },
    };

    // Valid conflicting result preserves both candidates with selectedCandidate: null
    const conflictingOk: P10GeocodingResult = {
      contractVersion: P10_CUSTOMER_GEO_CONTRACT_VERSION,
      resultId: asP10GeocodingResultId('gres_0001'),
      requestId: req.requestId,
      correlationId: req.correlationId,
      tenantId: TENANT_A,
      providerId: 'mock-provider-01',
      providerResultRef: null,
      status: 'conflicting',
      failureCode: 'AMBIGUOUS_MATCH',
      failureMessage: 'Multiple candidates returned',
      selectedCandidate: null,
      candidates: [candA, candB],
      confidence: {
        level: 'low',
        score: 0.5,
        precisionClass: 'approximate',
        hasConflictingCandidates: true,
        conflictDistanceMeters: 760,
        conflictNote: 'Candidates separated by 760m',
      },
      respondedAtUtc: asP10IsoUtcTimestamp('2026-12-01T10:00:02Z'),
      isLiveProviderCall: false,
    };
    assert.equal(validateGeocodingResult(conflictingOk, TENANT_A, req).ok, true);

    // Conflicting result silently picking winner + live flag + correlation mismatch rejected
    const badConflict = {
      ...conflictingOk,
      correlationId: asP10CorrelationId('corr-wrong-9999'),
      selectedCandidate: candA,
      isLiveProviderCall: true as unknown as false,
    };
    const badGeoRes = validateGeocodingResult(badConflict, TENANT_A, req);
    assert.equal(badGeoRes.ok, false);
    if (!badGeoRes.ok) {
      const codes = new Set(badGeoRes.errors.map((e) => e.code));
      assert.ok(codes.has(P10CustomerGeoErrorCode.ConflictingLocation));
      assert.ok(codes.has(P10CustomerGeoErrorCode.LiveGeocodingForbidden));
      assert.ok(codes.has(P10CustomerGeoErrorCode.GeocodingCorrelationMismatch));
    }

    // Valid timeout & provider_unavailable outcomes
    const timeoutRes: P10GeocodingResult = {
      ...conflictingOk,
      status: 'timeout',
      failureCode: 'TIMEOUT',
      candidates: [],
      confidence: {
        level: 'unknown',
        score: null,
        precisionClass: 'unknown',
        hasConflictingCandidates: false,
        conflictDistanceMeters: null,
        conflictNote: null,
      },
    };
    assert.equal(validateGeocodingResult(timeoutRes, TENANT_A, req).ok, true);

    const unavailableRes: P10GeocodingResult = {
      ...timeoutRes,
      status: 'provider_unavailable',
      failureCode: 'PROVIDER_UNAVAILABLE',
    };
    assert.equal(validateGeocodingResult(unavailableRes, TENANT_A, req).ok, true);

    // Hostile inputs: own __proto__, getter trap (must not fire), circular ref
    const base = makeLocation('hos-01');
    const protoObj = { ...base };
    Object.defineProperty(protoObj, '__proto__', { value: { evil: true }, enumerable: true });
    assert.equal(validateCustomerLocationRecord(protoObj, TENANT_A).ok, false);

    let fired = false;
    const getterObj = { ...base };
    Object.defineProperty(getterObj, 'crs', {
      enumerable: true,
      get() {
        fired = true;
        return P10_CUSTOMER_GEO_DEFAULT_CRS;
      },
    });
    assert.equal(validateCustomerLocationRecord(getterObj, TENANT_A).ok, false);
    assert.equal(fired, false);

    const circ: Record<string, unknown> = { ...base };
    circ.self = circ;
    assert.equal(validateCustomerLocationRecord(circ, TENANT_A).ok, false);

    // Static purity scan & barrel isolation
    const root = process.cwd();
    const contractsSrc = readFileSync(path.join(root, 'src/shared/customerGeographyContracts.ts'), 'utf8');
    const validatorsSrc = readFileSync(path.join(root, 'src/shared/customerGeographyValidators.ts'), 'utf8');
    const barrelSrc = readFileSync(path.join(root, 'src/shared/index.ts'), 'utf8');

    const forbidden: ReadonlyArray<{ label: string; regex: RegExp }> = [
      { label: 'Date.now', regex: /\bDate\.now\s*\(/ },
      { label: 'new Date', regex: /\bnew\s+Date\s*\(/ },
      { label: 'Math.random', regex: /\bMath\.random\s*\(/ },
      { label: 'parseFloat', regex: /\bparseFloat\s*\(/ },
      { label: 'window access', regex: /\b(globalThis\.)?window\s*(\.[A-Za-z_]|\[)/ },
      { label: 'document access', regex: /\b(globalThis\.)?document\s*(\.[A-Za-z_]|\[)/ },
      { label: 'process.env', regex: /\bprocess\.env\b/ },
      { label: 'fetch(', regex: /\bfetch\s*\(/ },
      { label: 'node:fs', regex: /node:fs/ },
    ];

    for (const [label, src] of [
      ['contracts', contractsSrc],
      ['validators', validatorsSrc],
    ] as const) {
      const codeOnly = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
      for (const pat of forbidden) {
        assert.equal(pat.regex.test(codeOnly), false, `${label} must not contain ${pat.label}`);
      }
    }

    assert.equal(barrelSrc.includes('customerGeography'), false);
  });
});
