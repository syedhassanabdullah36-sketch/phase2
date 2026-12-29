/**
 * P10.14 — Pure, Deterministic GPS Evidence & Verification Validators.
 *
 * DB-agnostic, isomorphic, non-mutating constructor, verification transition
 * engine, caller-policy location matcher, duplicate/conflict detector, and
 * version-chain validator layered on P10.01–P10.13.
 * Zero wall-clock access, random values, float parsing, offline sync (P10.15),
 * route optimization, fraud/misconduct detection, DOM, or Node I/O.
 * Deep-import only; `src/shared/index.ts` is intentionally NOT modified.
 */

import type { P10CustomerGeoCoordinates } from './customerGeographyContracts.ts';
import {
  validateP10ConcurrencyMetadata,
  validateP10TenantContext,
  validateP10TraceContext,
} from './fieldSalesFoundationValidators.ts';
import { validateFieldVisitRecord } from './fieldVisitValidators.ts';
import {
  P10_GPS_EVIDENCE_CONTRACT_VERSION,
  P10_GPS_EVIDENCE_ID_PREFIX,
  P10_GPS_EVIDENCE_TYPES,
  P10_GPS_EVIDENCE_VERSION_ID_PREFIX,
  P10_GPS_MAX_ACCURACY_METERS,
  P10_GPS_MAX_ALTITUDE_METERS,
  P10_GPS_MAX_HISTORY_ENTRIES,
  P10_GPS_MAX_TEXT_LENGTH,
  P10_GPS_SUPPORTED_CRS,
  P10_GPS_VERIFICATION_HISTORY_ENTRY_ID_PREFIX,
  P10_GPS_VERIFICATION_STATUSES,
  P10_GPS_VERIFICATION_TRANSITIONS,
  P10GpsEvidenceErrorCode,
  type P10CreateGpsEvidenceInput,
  type P10GpsEvidenceConflict,
  type P10GpsEvidenceError,
  type P10GpsEvidenceRecord,
  type P10GpsEvidenceResult,
  type P10GpsLocationMatchInput,
  type P10GpsLocationMatchResult,
  type P10GpsVerificationHistoryEntry,
  type P10GpsVerificationTransitionInput,
} from './gpsEvidenceContracts.ts';
import { FORBIDDEN_PROTOTYPE_KEYS } from './inventoryEvidenceContracts.ts';
import { ActorKind } from './security.ts';
import { isValidIsoUtcTimestamp } from './vanSalesValidators.ts';

const MAX_SCAN_DEPTH = 14;
const MAX_SCAN_NODES = 12_000;
const EARTH_RADIUS_METERS = 6_371_000;
const DEG_TO_RAD = Math.PI / 180;
const CONTROL_CHAR_REGEX = /[\u0000-\u001f\u007f]/;
const SAFE_ID_BODY_REGEX = /^[A-Za-z0-9._-]{3,120}$/;
const SAFE_ACTOR_REGEX = /^[A-Za-z0-9._:-]{3,128}$/;
const VERSION_TOKEN_REGEX = /^v[1-9][0-9]*(?::[a-f0-9]{8,64})?$/;

const VALID_EVIDENCE_TYPES: ReadonlySet<string> = new Set(P10_GPS_EVIDENCE_TYPES);
const VALID_VERIFICATION_STATUSES: ReadonlySet<string> = new Set(P10_GPS_VERIFICATION_STATUSES);

function pushError(
  errors: P10GpsEvidenceError[],
  code: P10GpsEvidenceErrorCode,
  path: string,
  message: string,
): void {
  errors.push({ code, path, message });
}

function finalize<T>(value: T, errors: P10GpsEvidenceError[]): P10GpsEvidenceResult<T> {
  if (errors.length > 0) {
    return Object.freeze({ ok: false as const, errors: Object.freeze([...errors]) });
  }
  const empty: readonly [] = Object.freeze([]);
  return Object.freeze({ ok: true as const, value, errors: empty });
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

function isSafeText(value: unknown, minLen: number, maxLen: number): value is string {
  return (
    typeof value === 'string' &&
    value.trim().length >= minLen &&
    value.length <= maxLen &&
    !CONTROL_CHAR_REGEX.test(value)
  );
}

function scanHostileInput(
  root: unknown,
  rootPath: string,
  errors: P10GpsEvidenceError[],
): boolean {
  let nodeCount = 0;
  const inStack = new WeakSet<object>();
  let ok = true;

  function visit(node: unknown, path: string, depth: number): void {
    if (!ok) return;
    if (depth > MAX_SCAN_DEPTH) {
      pushError(errors, P10GpsEvidenceErrorCode.HostileInput, path, 'Max scan depth exceeded.');
      ok = false;
      return;
    }
    if (typeof node === 'symbol' || typeof node === 'function') {
      pushError(
        errors,
        P10GpsEvidenceErrorCode.HostileInput,
        path,
        `Forbidden value type '${typeof node}'.`,
      );
      ok = false;
      return;
    }
    if (node === null || typeof node !== 'object') return;
    if (inStack.has(node)) {
      pushError(
        errors,
        P10GpsEvidenceErrorCode.HostileInput,
        path,
        'Circular reference detected.',
      );
      ok = false;
      return;
    }
    nodeCount += 1;
    if (nodeCount > MAX_SCAN_NODES) {
      pushError(
        errors,
        P10GpsEvidenceErrorCode.HostileInput,
        path,
        'Max scan node count exceeded.',
      );
      ok = false;
      return;
    }
    inStack.add(node);

    if (Object.getOwnPropertySymbols(node).length > 0) {
      pushError(errors, P10GpsEvidenceErrorCode.HostileInput, path, 'Symbol keys are forbidden.');
      ok = false;
      return;
    }

    for (const key of Object.getOwnPropertyNames(node)) {
      if (FORBIDDEN_PROTOTYPE_KEYS.has(key)) {
        pushError(
          errors,
          P10GpsEvidenceErrorCode.HostileInput,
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
          P10GpsEvidenceErrorCode.HostileInput,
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

/** Deterministic spherical Haversine distance in meters (WGS84 mean Earth radius). */
export function computeHaversineDistanceMeters(
  a: Pick<P10CustomerGeoCoordinates, 'latitude' | 'longitude'>,
  b: Pick<P10CustomerGeoCoordinates, 'latitude' | 'longitude'>,
): number {
  const lat1 = a.latitude * DEG_TO_RAD;
  const lat2 = b.latitude * DEG_TO_RAD;
  const dLat = (b.latitude - a.latitude) * DEG_TO_RAD;
  const dLon = (b.longitude - a.longitude) * DEG_TO_RAD;
  const sinDLat = Math.sin(dLat / 2);
  const sinDLon = Math.sin(dLon / 2);
  const h = sinDLat * sinDLat + Math.cos(lat1) * Math.cos(lat2) * sinDLon * sinDLon;
  const clamped = Math.min(1, Math.max(0, h));
  return 2 * EARTH_RADIUS_METERS * Math.asin(Math.sqrt(clamped));
}

function validateCoordinates(
  coords: unknown,
  path: string,
  errors: P10GpsEvidenceError[],
): coords is P10CustomerGeoCoordinates {
  if (!isRecord(coords)) {
    pushError(
      errors,
      P10GpsEvidenceErrorCode.InvalidCoordinates,
      path,
      'Coordinates object required when GPS evidence availability is PRESENT.',
    );
    return false;
  }
  let ok = true;
  if (
    typeof coords.longitude !== 'number' ||
    !Number.isFinite(coords.longitude) ||
    coords.longitude < -180 ||
    coords.longitude > 180
  ) {
    pushError(
      errors,
      P10GpsEvidenceErrorCode.InvalidCoordinates,
      `${path}.longitude`,
      'Longitude must be a finite number in [-180, 180].',
    );
    ok = false;
  }
  if (
    typeof coords.latitude !== 'number' ||
    !Number.isFinite(coords.latitude) ||
    coords.latitude < -90 ||
    coords.latitude > 90
  ) {
    pushError(
      errors,
      P10GpsEvidenceErrorCode.InvalidCoordinates,
      `${path}.latitude`,
      'Latitude must be a finite number in [-90, 90].',
    );
    ok = false;
  }
  if (
    coords.altitudeMeters !== null &&
    (typeof coords.altitudeMeters !== 'number' ||
      !Number.isFinite(coords.altitudeMeters) ||
      coords.altitudeMeters < -P10_GPS_MAX_ALTITUDE_METERS ||
      coords.altitudeMeters > P10_GPS_MAX_ALTITUDE_METERS)
  ) {
    pushError(
      errors,
      P10GpsEvidenceErrorCode.InvalidCoordinates,
      `${path}.altitudeMeters`,
      'altitudeMeters must be null or finite within [-20000, 20000].',
    );
    ok = false;
  }
  if (coords.horizontalAccuracyMeters !== null) {
    if (
      typeof coords.horizontalAccuracyMeters !== 'number' ||
      !Number.isFinite(coords.horizontalAccuracyMeters) ||
      coords.horizontalAccuracyMeters < 0 ||
      coords.horizontalAccuracyMeters > P10_GPS_MAX_ACCURACY_METERS
    ) {
      pushError(
        errors,
        P10GpsEvidenceErrorCode.InvalidAccuracy,
        `${path}.horizontalAccuracyMeters`,
        `horizontalAccuracyMeters must be finite within [0, ${P10_GPS_MAX_ACCURACY_METERS}].`,
      );
      ok = false;
    }
  }
  return ok;
}

// ---------------------------------------------------------------------------
// 1. Create GPS Evidence Record (Initial status: PENDING)
// ---------------------------------------------------------------------------

export function createGpsEvidenceRecord(
  input: P10CreateGpsEvidenceInput,
): P10GpsEvidenceResult<P10GpsEvidenceRecord> {
  const errors: P10GpsEvidenceError[] = [];
  if (!scanHostileInput(input, 'evidenceInput', errors)) {
    return finalize(null as unknown as P10GpsEvidenceRecord, errors);
  }

  if (!isPrefixedId(input.evidenceId, P10_GPS_EVIDENCE_ID_PREFIX)) {
    pushError(
      errors,
      P10GpsEvidenceErrorCode.InvalidIdentifier,
      'evidenceInput.evidenceId',
      `evidenceId must start with '${P10_GPS_EVIDENCE_ID_PREFIX}'.`,
    );
  }
  if (!isPrefixedId(input.evidenceVersionId, P10_GPS_EVIDENCE_VERSION_ID_PREFIX)) {
    pushError(
      errors,
      P10GpsEvidenceErrorCode.InvalidIdentifier,
      'evidenceInput.evidenceVersionId',
      `evidenceVersionId must start with '${P10_GPS_EVIDENCE_VERSION_ID_PREFIX}'.`,
    );
  }
  if (!isPrefixedId(input.initialHistoryEntryId, P10_GPS_VERIFICATION_HISTORY_ENTRY_ID_PREFIX)) {
    pushError(
      errors,
      P10GpsEvidenceErrorCode.InvalidIdentifier,
      'evidenceInput.initialHistoryEntryId',
      `initialHistoryEntryId must start with '${P10_GPS_VERIFICATION_HISTORY_ENTRY_ID_PREFIX}'.`,
    );
  }

  const tRes = validateP10TenantContext({
    tenantId: input.tenantId,
    isolationMode: 'strict_row_scoped',
    source: input.tenantSource,
  });
  if (!tRes.ok) {
    pushError(
      errors,
      P10GpsEvidenceErrorCode.FoundationValidationFailed,
      'evidenceInput.tenantId',
      tRes.errors.map((e) => e.message).join('; '),
    );
  }

  if (input.actorKind === ActorKind.AiAgent) {
    pushError(
      errors,
      P10GpsEvidenceErrorCode.AiActorForbidden,
      'evidenceInput.actorKind',
      'AI agents cannot submit or verify GPS evidence.',
    );
  }
  if (
    !SAFE_ACTOR_REGEX.test(input.actorId) ||
    !isSafeText(input.provenance.sourceRef, 3, P10_GPS_MAX_TEXT_LENGTH)
  ) {
    pushError(
      errors,
      P10GpsEvidenceErrorCode.MissingProvenance,
      'evidenceInput.provenance',
      'Explicit actorId and provenance.sourceRef are required.',
    );
  }
  if (!VALID_EVIDENCE_TYPES.has(input.evidenceType)) {
    pushError(
      errors,
      P10GpsEvidenceErrorCode.InvalidEvidenceType,
      'evidenceInput.evidenceType',
      `Unsupported GPS evidence type '${String(input.evidenceType)}'.`,
    );
  }

  // Visit & customer consistency
  const visitCheck = validateFieldVisitRecord(input.visit, input.tenantId);
  if (!visitCheck.ok) {
    const hasCross = visitCheck.errors.some((e) => e.code === 'P10FV_CROSS_TENANT_REFERENCE');
    pushError(
      errors,
      hasCross
        ? P10GpsEvidenceErrorCode.CrossTenantReference
        : P10GpsEvidenceErrorCode.VisitMismatch,
      'evidenceInput.visit',
      visitCheck.errors.map((e) => e.message).join('; '),
    );
  } else {
    if (
      input.customerRef.tenantId !== input.tenantId ||
      input.customerRef.partyId !== input.visit.customerRef.partyId ||
      input.customerRef.customerId !== input.visit.customerRef.customerId ||
      input.customerRef.outletId !== input.visit.customerRef.outletId
    ) {
      pushError(
        errors,
        input.customerRef.tenantId !== input.tenantId
          ? P10GpsEvidenceErrorCode.CrossTenantReference
          : P10GpsEvidenceErrorCode.CustomerMismatch,
        'evidenceInput.customerRef',
        'GPS evidence customerRef does not match field visit customer.',
      );
    }
  }

  // CRS & availability / coordinates distinction
  if (input.crs !== P10_GPS_SUPPORTED_CRS) {
    pushError(
      errors,
      P10GpsEvidenceErrorCode.UnsupportedCrs,
      'evidenceInput.crs',
      `Only CRS '${P10_GPS_SUPPORTED_CRS}' is supported (received '${String(input.crs)}').`,
    );
  }
  if (input.availability === 'PRESENT') {
    if (input.coordinates === null) {
      pushError(
        errors,
        P10GpsEvidenceErrorCode.InvalidCoordinates,
        'evidenceInput.coordinates',
        'coordinates are required when availability is PRESENT.',
      );
    } else {
      validateCoordinates(input.coordinates, 'evidenceInput.coordinates', errors);
    }
  } else if (input.availability === 'MISSING' || input.availability === 'UNAVAILABLE') {
    if (input.coordinates !== null) {
      pushError(
        errors,
        P10GpsEvidenceErrorCode.InvalidCoordinates,
        'evidenceInput.coordinates',
        `coordinates must be null when availability is '${input.availability}'.`,
      );
    }
    if (!isSafeText(input.missingReason ?? null, 3, P10_GPS_MAX_TEXT_LENGTH)) {
      pushError(
        errors,
        P10GpsEvidenceErrorCode.MissingReasonRequired,
        'evidenceInput.missingReason',
        `Explicit missingReason is required when availability is '${input.availability}'.`,
      );
    }
  } else {
    pushError(
      errors,
      P10GpsEvidenceErrorCode.MalformedInput,
      'evidenceInput.availability',
      `Invalid availability '${String(input.availability)}'.`,
    );
  }

  // Capture time vs recording time validation
  let isDelayed = false;
  if (!isValidIsoUtcTimestamp(input.capturedAtUtc) || !isValidIsoUtcTimestamp(input.recordedAtUtc)) {
    pushError(
      errors,
      P10GpsEvidenceErrorCode.TimestampContradiction,
      'evidenceInput.capturedAtUtc',
      'Valid ISO UTC capturedAtUtc and recordedAtUtc are required.',
    );
  } else {
    if (input.recordedAtUtc < input.capturedAtUtc) {
      pushError(
        errors,
        P10GpsEvidenceErrorCode.TimestampContradiction,
        'evidenceInput.recordedAtUtc',
        'recordedAtUtc cannot precede capturedAtUtc.',
      );
    }
    isDelayed = input.recordedAtUtc > input.capturedAtUtc;
    if (isDelayed && !isSafeText(input.delayReason ?? null, 3, P10_GPS_MAX_TEXT_LENGTH)) {
      pushError(
        errors,
        P10GpsEvidenceErrorCode.MissingDelayReason,
        'evidenceInput.delayReason',
        'Delayed recording (recordedAtUtc > capturedAtUtc) requires an explicit delayReason.',
      );
    }
  }

  const concRes = validateP10ConcurrencyMetadata(input.concurrency);
  if (!concRes.ok) {
    const hasAi = concRes.errors.some((e) => e.code === 'P10_AI_ACTOR_FORBIDDEN');
    pushError(
      errors,
      hasAi ? P10GpsEvidenceErrorCode.AiActorForbidden : P10GpsEvidenceErrorCode.VersionConflict,
      'evidenceInput.concurrency',
      concRes.errors.map((e) => e.message).join('; '),
    );
  }
  if (input.trace !== null) {
    const traceRes = validateP10TraceContext(input.trace);
    if (!traceRes.ok) {
      pushError(
        errors,
        P10GpsEvidenceErrorCode.FoundationValidationFailed,
        'evidenceInput.trace',
        traceRes.errors.map((e) => e.message).join('; '),
      );
    }
  }

  const initialHistory: P10GpsVerificationHistoryEntry = Object.freeze({
    entryId: input.initialHistoryEntryId,
    evidenceId: input.evidenceId,
    evidenceVersionId: input.evidenceVersionId,
    tenantId: input.tenantId,
    previousStatus: null,
    nextStatus: 'PENDING' as const,
    reason: input.missingReason ?? null,
    sourceRef: input.provenance.sourceRef,
    recordedAtUtc: input.recordedAtUtc,
    recordedByActorId: input.actorId,
    actorKind: input.actorKind,
  });

  const record: P10GpsEvidenceRecord = Object.freeze({
    contractVersion: P10_GPS_EVIDENCE_CONTRACT_VERSION,
    evidenceId: input.evidenceId,
    evidenceVersionId: input.evidenceVersionId,
    supersedesEvidenceVersionId: null,
    tenantId: input.tenantId,
    tenantSource: input.tenantSource,
    visitId: input.visit.visitId,
    visitVersionId: input.visit.visitVersionId,
    customerRef: input.customerRef,
    evidenceType: input.evidenceType,
    availability: input.availability,
    crs: input.crs,
    coordinates: input.coordinates ? Object.freeze({ ...input.coordinates }) : null,
    capturedAtUtc: input.capturedAtUtc,
    recordedAtUtc: input.recordedAtUtc,
    isDelayedRecording: isDelayed,
    delayReason: isDelayed ? (input.delayReason ?? null) : null,
    missingReason: input.availability === 'PRESENT' ? null : (input.missingReason ?? null),
    provenance: Object.freeze({ ...input.provenance }),
    verificationStatus: 'PENDING' as const,
    verificationHistory: Object.freeze([initialHistory]),
    concurrency: input.concurrency,
    trace: input.trace,
    infersCustomerIdentityFromCoordinates: false as const,
    declaresMisconductOrFraud: false as const,
    preservesOriginalEvidence: true as const,
    preservesVerificationHistory: true as const,
    includesOfflineSync: false as const,
  });

  return finalize(record, errors);
}

// ---------------------------------------------------------------------------
// 2. Evidence Record Validator & Verification Lifecycle Transitions
// ---------------------------------------------------------------------------

export function validateGpsEvidenceRecord(
  record: unknown,
  expectedTenantId: string,
): P10GpsEvidenceResult<P10GpsEvidenceRecord> {
  const errors: P10GpsEvidenceError[] = [];
  if (!scanHostileInput(record, 'evidence', errors)) {
    return finalize(null as unknown as P10GpsEvidenceRecord, errors);
  }
  if (!isRecord(record)) {
    pushError(errors, P10GpsEvidenceErrorCode.MalformedInput, 'evidence', 'Object required.');
    return finalize(null as unknown as P10GpsEvidenceRecord, errors);
  }
  if (record.contractVersion !== P10_GPS_EVIDENCE_CONTRACT_VERSION) {
    pushError(
      errors,
      P10GpsEvidenceErrorCode.UnsupportedContractVersion,
      'evidence.contractVersion',
      `contractVersion must equal '${P10_GPS_EVIDENCE_CONTRACT_VERSION}'.`,
    );
  }
  if (record.tenantId !== expectedTenantId) {
    pushError(
      errors,
      P10GpsEvidenceErrorCode.CrossTenantReference,
      'evidence.tenantId',
      'Cross-tenant GPS evidence rejected.',
    );
  }
  if (!isPrefixedId(record.evidenceId, P10_GPS_EVIDENCE_ID_PREFIX)) {
    pushError(
      errors,
      P10GpsEvidenceErrorCode.InvalidIdentifier,
      'evidence.evidenceId',
      'Invalid evidenceId.',
    );
  }
  if (!isPrefixedId(record.evidenceVersionId, P10_GPS_EVIDENCE_VERSION_ID_PREFIX)) {
    pushError(
      errors,
      P10GpsEvidenceErrorCode.InvalidIdentifier,
      'evidence.evidenceVersionId',
      'Invalid evidenceVersionId.',
    );
  }
  if (record.crs !== P10_GPS_SUPPORTED_CRS) {
    pushError(
      errors,
      P10GpsEvidenceErrorCode.UnsupportedCrs,
      'evidence.crs',
      `Unsupported CRS '${String(record.crs)}'.`,
    );
  }
  if (record.availability === 'PRESENT') {
    validateCoordinates(record.coordinates, 'evidence.coordinates', errors);
  } else if (record.coordinates !== null) {
    pushError(
      errors,
      P10GpsEvidenceErrorCode.InvalidCoordinates,
      'evidence.coordinates',
      'coordinates must be null when GPS evidence is missing or unavailable.',
    );
  }
  if (
    typeof record.verificationStatus !== 'string' ||
    !VALID_VERIFICATION_STATUSES.has(record.verificationStatus)
  ) {
    pushError(
      errors,
      P10GpsEvidenceErrorCode.InvalidVerificationStatus,
      'evidence.verificationStatus',
      'Invalid verificationStatus.',
    );
  }
  if (
    record.infersCustomerIdentityFromCoordinates !== false ||
    record.declaresMisconductOrFraud !== false ||
    record.preservesOriginalEvidence !== true ||
    record.preservesVerificationHistory !== true ||
    record.includesOfflineSync !== false
  ) {
    pushError(
      errors,
      P10GpsEvidenceErrorCode.AuthorityBoundaryViolation,
      'evidence',
      'GPS evidence boundary flags tampered.',
    );
  }
  if (!Array.isArray(record.verificationHistory) || record.verificationHistory.length === 0) {
    pushError(
      errors,
      P10GpsEvidenceErrorCode.MissingProvenance,
      'evidence.verificationHistory',
      'Non-empty append-only verificationHistory is required.',
    );
  }
  return finalize(record as unknown as P10GpsEvidenceRecord, errors);
}

export function transitionGpsEvidenceVerification(
  input: P10GpsVerificationTransitionInput,
): P10GpsEvidenceResult<P10GpsEvidenceRecord> {
  const errors: P10GpsEvidenceError[] = [];
  if (!scanHostileInput(input, 'transitionInput', errors)) {
    return finalize(null as unknown as P10GpsEvidenceRecord, errors);
  }

  const { evidence } = input;
  const check = validateGpsEvidenceRecord(evidence, evidence.tenantId);
  if (!check.ok) {
    errors.push(...check.errors);
    return finalize(null as unknown as P10GpsEvidenceRecord, errors);
  }

  if (input.actorKind === ActorKind.AiAgent) {
    pushError(
      errors,
      P10GpsEvidenceErrorCode.AiActorForbidden,
      'transitionInput.actorKind',
      'AI-only verification transitions are forbidden.',
    );
  }
  if (!isPrefixedId(input.newEvidenceVersionId, P10_GPS_EVIDENCE_VERSION_ID_PREFIX)) {
    pushError(
      errors,
      P10GpsEvidenceErrorCode.InvalidIdentifier,
      'transitionInput.newEvidenceVersionId',
      'Invalid newEvidenceVersionId.',
    );
  } else if (input.newEvidenceVersionId === evidence.evidenceVersionId) {
    pushError(
      errors,
      P10GpsEvidenceErrorCode.VersionConflict,
      'transitionInput.newEvidenceVersionId',
      'Verification transition must produce a new evidenceVersionId.',
    );
  }
  if (!isPrefixedId(input.historyEntryId, P10_GPS_VERIFICATION_HISTORY_ENTRY_ID_PREFIX)) {
    pushError(
      errors,
      P10GpsEvidenceErrorCode.InvalidIdentifier,
      'transitionInput.historyEntryId',
      'Invalid historyEntryId.',
    );
  }
  if (evidence.verificationHistory.length >= P10_GPS_MAX_HISTORY_ENTRIES) {
    pushError(
      errors,
      P10GpsEvidenceErrorCode.HistoricalMutationForbidden,
      'transitionInput.evidence.verificationHistory',
      `Max verification history length (${P10_GPS_MAX_HISTORY_ENTRIES}) reached.`,
    );
  }
  if (
    input.expectedAggregateVersion !== evidence.concurrency.aggregateVersion ||
    input.expectedVersionToken !== evidence.concurrency.versionToken
  ) {
    pushError(
      errors,
      P10GpsEvidenceErrorCode.StaleConcurrency,
      'transitionInput.expectedVersionToken',
      'Stale evidence aggregateVersion or versionToken.',
    );
  }
  if (
    !VERSION_TOKEN_REGEX.test(input.newVersionToken) ||
    input.newVersionToken === evidence.concurrency.versionToken
  ) {
    pushError(
      errors,
      P10GpsEvidenceErrorCode.VersionConflict,
      'transitionInput.newVersionToken',
      'newVersionToken must be valid and distinct from current versionToken.',
    );
  }
  if (!VALID_VERIFICATION_STATUSES.has(input.targetStatus)) {
    pushError(
      errors,
      P10GpsEvidenceErrorCode.InvalidVerificationStatus,
      'transitionInput.targetStatus',
      `Invalid target verification status '${String(input.targetStatus)}'.`,
    );
  } else {
    const allowed = P10_GPS_VERIFICATION_TRANSITIONS[evidence.verificationStatus];
    if (!allowed.includes(input.targetStatus)) {
      pushError(
        errors,
        P10GpsEvidenceErrorCode.InvalidVerificationTransition,
        'transitionInput.targetStatus',
        `Illegal verification transition '${evidence.verificationStatus}' -> '${input.targetStatus}'.`,
      );
    }
  }

  if (
    (input.targetStatus === 'FAILED' ||
      input.targetStatus === 'MANUAL_REVIEW_REQUIRED' ||
      (evidence.verificationStatus === 'MANUAL_REVIEW_REQUIRED' &&
        input.targetStatus === 'VERIFIED')) &&
    !isSafeText(input.reason, 3, P10_GPS_MAX_TEXT_LENGTH)
  ) {
    pushError(
      errors,
      P10GpsEvidenceErrorCode.MissingVerificationReason,
      'transitionInput.reason',
      `Transition '${evidence.verificationStatus}' -> '${input.targetStatus}' requires an explicit reason.`,
    );
  }
  if (
    !SAFE_ACTOR_REGEX.test(input.actorId) ||
    !isSafeText(input.sourceRef, 3, P10_GPS_MAX_TEXT_LENGTH) ||
    !isValidIsoUtcTimestamp(input.recordedAtUtc)
  ) {
    pushError(
      errors,
      P10GpsEvidenceErrorCode.MissingProvenance,
      'transitionInput',
      'Explicit actorId, sourceRef, and recordedAtUtc are required.',
    );
  } else if (input.recordedAtUtc < evidence.recordedAtUtc) {
    pushError(
      errors,
      P10GpsEvidenceErrorCode.TimestampContradiction,
      'transitionInput.recordedAtUtc',
      'Verification recordedAtUtc cannot precede prior recordedAtUtc.',
    );
  }

  const entry: P10GpsVerificationHistoryEntry = Object.freeze({
    entryId: input.historyEntryId,
    evidenceId: evidence.evidenceId,
    evidenceVersionId: input.newEvidenceVersionId,
    tenantId: evidence.tenantId,
    previousStatus: evidence.verificationStatus,
    nextStatus: input.targetStatus,
    reason: input.reason,
    sourceRef: input.sourceRef,
    recordedAtUtc: input.recordedAtUtc,
    recordedByActorId: input.actorId,
    actorKind: input.actorKind,
  });

  const updated: P10GpsEvidenceRecord = Object.freeze({
    ...evidence,
    evidenceVersionId: input.newEvidenceVersionId,
    supersedesEvidenceVersionId: evidence.evidenceVersionId,
    verificationStatus: input.targetStatus,
    verificationHistory: Object.freeze([...evidence.verificationHistory, entry]),
    concurrency: Object.freeze({
      ...evidence.concurrency,
      aggregateVersion: evidence.concurrency.aggregateVersion + 1,
      versionToken: input.newVersionToken,
      updatedAtUtc: input.recordedAtUtc,
      updatedByActorId: input.actorId,
      actorKind: input.actorKind,
    }),
  });

  return finalize(updated, errors);
}

// ---------------------------------------------------------------------------
// 3. Visit-Location Matching (Strictly Caller-Supplied Policy, No Misconduct Claims)
// ---------------------------------------------------------------------------

export function matchGpsEvidenceToCustomerLocation(
  input: P10GpsLocationMatchInput,
): P10GpsEvidenceResult<P10GpsLocationMatchResult> {
  const errors: P10GpsEvidenceError[] = [];
  if (!scanHostileInput(input, 'matchInput', errors)) {
    return finalize(null as unknown as P10GpsLocationMatchResult, errors);
  }

  const { evidence, customerLocation, distancePolicy } = input;
  if (
    !Number.isFinite(distancePolicy.maxMatchDistanceMeters) ||
    distancePolicy.maxMatchDistanceMeters <= 0 ||
    !Number.isFinite(distancePolicy.maxAcceptableAccuracyMeters) ||
    distancePolicy.maxAcceptableAccuracyMeters <= 0 ||
    !isSafeText(distancePolicy.policySourceRef, 3, P10_GPS_MAX_TEXT_LENGTH)
  ) {
    pushError(
      errors,
      P10GpsEvidenceErrorCode.InvalidDistancePolicy,
      'matchInput.distancePolicy',
      'Caller-supplied positive distance/accuracy thresholds and policySourceRef are required.',
    );
  }
  if (evidence.tenantId !== customerLocation.customerRef.tenantId) {
    pushError(
      errors,
      P10GpsEvidenceErrorCode.CrossTenantReference,
      'matchInput.customerLocation.customerRef.tenantId',
      'Cross-tenant location matching rejected.',
    );
  }
  if (
    evidence.customerRef.partyId !== customerLocation.customerRef.partyId ||
    evidence.customerRef.customerId !== customerLocation.customerRef.customerId ||
    evidence.customerRef.outletId !== customerLocation.customerRef.outletId
  ) {
    pushError(
      errors,
      P10GpsEvidenceErrorCode.CustomerMismatch,
      'matchInput.customerLocation.customerRef',
      'Customer reference mismatch between GPS evidence and customer location.',
    );
  }
  if (evidence.crs !== P10_GPS_SUPPORTED_CRS || customerLocation.crs !== P10_GPS_SUPPORTED_CRS) {
    pushError(
      errors,
      P10GpsEvidenceErrorCode.UnsupportedCrs,
      'matchInput.crs',
      `Both evidence and customer location must use '${P10_GPS_SUPPORTED_CRS}'.`,
    );
  }

  if (errors.length > 0) {
    return finalize(null as unknown as P10GpsLocationMatchResult, errors);
  }

  const base = {
    maxMatchDistanceMeters: distancePolicy.maxMatchDistanceMeters,
    policySourceRef: distancePolicy.policySourceRef,
    declaresMisconductOrFraud: false as const,
    infersCustomerIdentity: false as const,
    usesUniversalThreshold: false as const,
  };

  if (evidence.availability !== 'PRESENT' || evidence.coordinates === null) {
    return finalize(
      Object.freeze({
        ...base,
        verdict: 'UNCERTAIN' as const,
        matchReason: 'MISSING_GPS_EVIDENCE' as const,
        distanceMeters: null,
        combinedUncertaintyMeters: null,
      }),
      errors,
    );
  }

  if (
    customerLocation.coordinates === null ||
    customerLocation.verificationStatus !== 'VERIFIED'
  ) {
    return finalize(
      Object.freeze({
        ...base,
        verdict: 'UNCERTAIN' as const,
        matchReason: 'UNVERIFIED_OR_MISSING_CUSTOMER_LOCATION' as const,
        distanceMeters: null,
        combinedUncertaintyMeters: null,
      }),
      errors,
    );
  }

  const dist = computeHaversineDistanceMeters(evidence.coordinates, customerLocation.coordinates);
  const evAcc = evidence.coordinates.horizontalAccuracyMeters;
  if (evAcc === null || evAcc > distancePolicy.maxAcceptableAccuracyMeters) {
    return finalize(
      Object.freeze({
        ...base,
        verdict: 'UNCERTAIN' as const,
        matchReason: 'INSUFFICIENT_ACCURACY' as const,
        distanceMeters: dist,
        combinedUncertaintyMeters: null,
      }),
      errors,
    );
  }

  const custAcc = customerLocation.coordinates.horizontalAccuracyMeters ?? 0;
  const combinedUncertainty = evAcc + custAcc;

  if (dist + combinedUncertainty <= distancePolicy.maxMatchDistanceMeters) {
    return finalize(
      Object.freeze({
        ...base,
        verdict: 'MATCHED' as const,
        matchReason: 'MATCHED_WITHIN_POLICY' as const,
        distanceMeters: dist,
        combinedUncertaintyMeters: combinedUncertainty,
      }),
      errors,
    );
  }

  if (dist - combinedUncertainty > distancePolicy.maxMatchDistanceMeters) {
    return finalize(
      Object.freeze({
        ...base,
        verdict: 'OUTSIDE_POLICY' as const,
        matchReason: 'OUTSIDE_POLICY_RADIUS' as const,
        distanceMeters: dist,
        combinedUncertaintyMeters: combinedUncertainty,
      }),
      errors,
    );
  }

  return finalize(
    Object.freeze({
      ...base,
      verdict: 'UNCERTAIN' as const,
      matchReason: 'UNCERTAIN_BOUNDARY_OVERLAP' as const,
      distanceMeters: dist,
      combinedUncertaintyMeters: combinedUncertainty,
    }),
    errors,
  );
}

// ---------------------------------------------------------------------------
// 4. Multiple Evidence Ordering, Duplicate & Conflict Detection, Version Chain
// ---------------------------------------------------------------------------

export function orderGpsEvidenceDeterministically(
  records: readonly P10GpsEvidenceRecord[],
): readonly P10GpsEvidenceRecord[] {
  return Object.freeze(
    [...records].sort((a, b) => {
      const c1 = a.capturedAtUtc.localeCompare(b.capturedAtUtc);
      if (c1 !== 0) return c1;
      const c2 = a.recordedAtUtc.localeCompare(b.recordedAtUtc);
      if (c2 !== 0) return c2;
      return a.evidenceId.localeCompare(b.evidenceId);
    }),
  );
}

export function validateGpsEvidenceSet(
  records: readonly P10GpsEvidenceRecord[],
  expectedTenantId: string,
): P10GpsEvidenceResult<readonly P10GpsEvidenceRecord[]> {
  const errors: P10GpsEvidenceError[] = [];
  const seenVersionIds = new Set<string>();
  const seenFingerprints = new Set<string>();

  for (let i = 0; i < records.length; i += 1) {
    const r = records[i];
    const check = validateGpsEvidenceRecord(r, expectedTenantId);
    if (!check.ok) {
      errors.push(...check.errors);
      continue;
    }
    if (seenVersionIds.has(r.evidenceVersionId)) {
      pushError(
        errors,
        P10GpsEvidenceErrorCode.DuplicateEvidence,
        `records[${i}].evidenceVersionId`,
        `Duplicate evidenceVersionId '${r.evidenceVersionId}'.`,
      );
    } else {
      seenVersionIds.add(r.evidenceVersionId);
    }
    const fp = `${r.tenantId}:${r.visitId}:${r.evidenceType}:${r.capturedAtUtc}:${r.coordinates?.longitude ?? 'null'}:${r.coordinates?.latitude ?? 'null'}:${r.provenance.sourceRef}`;
    if (seenFingerprints.has(fp)) {
      pushError(
        errors,
        P10GpsEvidenceErrorCode.DuplicateEvidence,
        `records[${i}]`,
        `Duplicate GPS evidence submission for visit '${r.visitId}'.`,
      );
    } else {
      seenFingerprints.add(fp);
    }
  }

  return finalize(orderGpsEvidenceDeterministically(records), errors);
}

export function detectConflictingGpsEvidence(
  records: readonly P10GpsEvidenceRecord[],
  conflictDistanceMeters: number,
): readonly P10GpsEvidenceConflict[] {
  const conflicts: P10GpsEvidenceConflict[] = [];
  for (let i = 0; i < records.length; i += 1) {
    const a = records[i];
    for (let j = i + 1; j < records.length; j += 1) {
      const b = records[j];
      if (a.tenantId !== b.tenantId || a.visitId !== b.visitId) continue;
      if (a.evidenceId === b.evidenceId) {
        conflicts.push(
          Object.freeze({
            evidenceIdA: a.evidenceId,
            evidenceIdB: b.evidenceId,
            conflictKind: 'DUPLICATE_EVIDENCE' as const,
            distanceMeters: null,
            message: `Duplicate evidenceId '${a.evidenceId}'.`,
            silentlyResolved: false as const,
          }),
        );
        continue;
      }
      if (
        a.evidenceType === b.evidenceType &&
        ((a.verificationStatus === 'VERIFIED' && b.verificationStatus === 'FAILED') ||
          (a.verificationStatus === 'FAILED' && b.verificationStatus === 'VERIFIED'))
      ) {
        conflicts.push(
          Object.freeze({
            evidenceIdA: a.evidenceId,
            evidenceIdB: b.evidenceId,
            conflictKind: 'VERIFICATION_STATUS_CONFLICT' as const,
            distanceMeters: null,
            message: `Conflicting verification statuses (${a.verificationStatus} vs ${b.verificationStatus}) for '${a.evidenceType}'.`,
            silentlyResolved: false as const,
          }),
        );
      }
      if (
        a.evidenceType === b.evidenceType &&
        a.availability === 'PRESENT' &&
        b.availability === 'PRESENT' &&
        a.coordinates !== null &&
        b.coordinates !== null &&
        a.crs === P10_GPS_SUPPORTED_CRS &&
        b.crs === P10_GPS_SUPPORTED_CRS
      ) {
        const dist = computeHaversineDistanceMeters(a.coordinates, b.coordinates);
        if (dist > conflictDistanceMeters) {
          conflicts.push(
            Object.freeze({
              evidenceIdA: a.evidenceId,
              evidenceIdB: b.evidenceId,
              conflictKind: 'COORDINATE_DISCREPANCY' as const,
              distanceMeters: dist,
              message: `GPS fixes for '${a.evidenceType}' disagree by ${Math.round(dist)}m (exceeds caller threshold ${conflictDistanceMeters}m).`,
              silentlyResolved: false as const,
            }),
          );
        }
      }
    }
  }
  return Object.freeze(conflicts);
}

export function validateGpsEvidenceVersionChain(
  versions: readonly P10GpsEvidenceRecord[],
  expectedTenantId: string,
): P10GpsEvidenceResult<readonly P10GpsEvidenceRecord[]> {
  const errors: P10GpsEvidenceError[] = [];
  if (versions.length === 0) {
    pushError(
      errors,
      P10GpsEvidenceErrorCode.MalformedInput,
      'versions',
      'At least one evidence version is required.',
    );
    return finalize(versions, errors);
  }
  const base = versions[0];
  const baseCheck = validateGpsEvidenceRecord(base, expectedTenantId);
  if (!baseCheck.ok) {
    errors.push(...baseCheck.errors);
    return finalize(versions, errors);
  }
  if (base.supersedesEvidenceVersionId !== null) {
    pushError(
      errors,
      P10GpsEvidenceErrorCode.HistoricalMutationForbidden,
      'versions[0].supersedesEvidenceVersionId',
      'Initial evidence version must have null supersedesEvidenceVersionId.',
    );
  }

  for (let i = 1; i < versions.length; i += 1) {
    const prev = versions[i - 1];
    const curr = versions[i];
    const check = validateGpsEvidenceRecord(curr, expectedTenantId);
    if (!check.ok) {
      errors.push(...check.errors);
      continue;
    }
    if (curr.evidenceId !== base.evidenceId) {
      pushError(
        errors,
        P10GpsEvidenceErrorCode.HistoricalMutationForbidden,
        `versions[${i}].evidenceId`,
        'evidenceId mismatch in version chain.',
      );
    }
    if (curr.supersedesEvidenceVersionId !== prev.evidenceVersionId) {
      pushError(
        errors,
        P10GpsEvidenceErrorCode.HistoricalMutationForbidden,
        `versions[${i}].supersedesEvidenceVersionId`,
        'Broken evidence version chain.',
      );
    }
    if (curr.concurrency.aggregateVersion <= prev.concurrency.aggregateVersion) {
      pushError(
        errors,
        P10GpsEvidenceErrorCode.VersionConflict,
        `versions[${i}].concurrency.aggregateVersion`,
        'aggregateVersion must strictly increase.',
      );
    }
    if (
      curr.visitId !== base.visitId ||
      curr.customerRef.customerId !== base.customerRef.customerId ||
      curr.crs !== base.crs ||
      curr.capturedAtUtc !== base.capturedAtUtc ||
      curr.coordinates?.longitude !== base.coordinates?.longitude ||
      curr.coordinates?.latitude !== base.coordinates?.latitude
    ) {
      pushError(
        errors,
        P10GpsEvidenceErrorCode.HistoricalMutationForbidden,
        `versions[${i}]`,
        'Original evidence coordinates, CRS, visit, customer, or capturedAtUtc mutated.',
      );
    }
    if (curr.verificationHistory.length < prev.verificationHistory.length) {
      pushError(
        errors,
        P10GpsEvidenceErrorCode.HistoricalMutationForbidden,
        `versions[${i}].verificationHistory`,
        'Verification history shrunk; append-only history violated.',
      );
    }
    for (
      let h = 0;
      h < prev.verificationHistory.length && h < curr.verificationHistory.length;
      h += 1
    ) {
      if (curr.verificationHistory[h].entryId !== prev.verificationHistory[h].entryId) {
        pushError(
          errors,
          P10GpsEvidenceErrorCode.HistoricalMutationForbidden,
          `versions[${i}].verificationHistory[${h}]`,
          'Prior verification history entry modified or removed.',
        );
      }
    }
  }

  return finalize(versions, errors);
}
