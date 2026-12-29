/**
 * P10.13 — Pure, Deterministic Field Visit Lifecycle Validators & Engine.
 *
 * DB-agnostic, isomorphic, non-mutating visit lifecycle constructor,
 * transition engine, outcome validator, plan reconciler, and version-chain
 * validator layered on P10.01–P10.12.
 * Zero wall-clock access, random values, float parsing, GPS evidence (P10.14),
 * offline sync (P10.15), route optimization, DOM, or Node I/O.
 * Deep-import only; `src/shared/index.ts` is intentionally NOT modified.
 */

import {
  P10_FIELD_VISIT_CONTRACT_VERSION,
  P10_FIELD_VISIT_ID_PREFIX,
  P10_FIELD_VISIT_STATUSES,
  P10_FIELD_VISIT_TERMINAL_STATUSES,
  P10_FIELD_VISIT_TRANSITIONS,
  P10_FIELD_VISIT_VERSION_ID_PREFIX,
  P10_MAX_VISIT_EVENTS,
  P10_MAX_VISIT_REASON_CODE_LENGTH,
  P10_MAX_VISIT_TEXT_LENGTH,
  P10_VISIT_EVENT_ID_PREFIX,
  P10_VISIT_OUTCOME_CATEGORIES,
  P10_VISIT_OUTCOME_ID_PREFIX,
  P10_VISIT_STATUSES_REQUIRING_REASON,
  P10FieldVisitErrorCode,
  type P10CreateFieldVisitInput,
  type P10FieldVisitError,
  type P10FieldVisitRecord,
  type P10FieldVisitResult,
  type P10FieldVisitTransitionInput,
  type P10VisitLifecycleEvent,
  type P10VisitOutcomeRecord,
  type P10VisitPlanReconciliationResult,
  type P10VisitReconciliationContext,
} from './fieldVisitContracts.ts';
import {
  validateP10ConcurrencyMetadata,
  validateP10TenantContext,
  validateP10TraceContext,
} from './fieldSalesFoundationValidators.ts';
import { FORBIDDEN_PROTOTYPE_KEYS } from './inventoryEvidenceContracts.ts';
import { type P10PublishedPlanRecord } from './publishedBeatPlanContracts.ts';
import { validatePublishedPlanRecord } from './publishedBeatPlanValidators.ts';
import { ActorKind } from './security.ts';
import { isValidIsoUtcTimestamp } from './vanSalesValidators.ts';

const MAX_SCAN_DEPTH = 14;
const MAX_SCAN_NODES = 12_000;
const CONTROL_CHAR_REGEX = /[\u0000-\u001f\u007f]/;
const SAFE_ID_BODY_REGEX = /^[A-Za-z0-9._-]{3,120}$/;
const SAFE_ACTOR_REGEX = /^[A-Za-z0-9._:-]{3,128}$/;
const SAFE_REASON_CODE_REGEX = /^[A-Z0-9_]{2,64}$/;
const VERSION_TOKEN_REGEX = /^v[1-9][0-9]*(?::[a-f0-9]{8,64})?$/;
const IANA_TZ_REGEX = /^(?:UTC|[A-Z][A-Za-z0-9_+-]+\/[A-Za-z0-9_+-]+(?:\/[A-Za-z0-9_+-]+)?)$/;

const VALID_STATUSES: ReadonlySet<string> = new Set(P10_FIELD_VISIT_STATUSES);
const VALID_OUTCOMES: ReadonlySet<string> = new Set(P10_VISIT_OUTCOME_CATEGORIES);

function pushError(
  errors: P10FieldVisitError[],
  code: P10FieldVisitErrorCode,
  path: string,
  message: string,
): void {
  errors.push({ code, path, message });
}

function finalize<T>(value: T, errors: P10FieldVisitError[]): P10FieldVisitResult<T> {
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
  errors: P10FieldVisitError[],
): boolean {
  let nodeCount = 0;
  const inStack = new WeakSet<object>();
  let ok = true;

  function visit(node: unknown, path: string, depth: number): void {
    if (!ok) return;
    if (depth > MAX_SCAN_DEPTH) {
      pushError(errors, P10FieldVisitErrorCode.HostileInput, path, 'Max scan depth exceeded.');
      ok = false;
      return;
    }
    if (typeof node === 'symbol' || typeof node === 'function') {
      pushError(
        errors,
        P10FieldVisitErrorCode.HostileInput,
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
        P10FieldVisitErrorCode.HostileInput,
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
        P10FieldVisitErrorCode.HostileInput,
        path,
        'Max scan node count exceeded.',
      );
      ok = false;
      return;
    }
    inStack.add(node);

    if (Object.getOwnPropertySymbols(node).length > 0) {
      pushError(errors, P10FieldVisitErrorCode.HostileInput, path, 'Symbol keys are forbidden.');
      ok = false;
      return;
    }

    for (const key of Object.getOwnPropertyNames(node)) {
      if (FORBIDDEN_PROTOTYPE_KEYS.has(key)) {
        pushError(
          errors,
          P10FieldVisitErrorCode.HostileInput,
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
          P10FieldVisitErrorCode.HostileInput,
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

function validateOutcomeInternal(
  outcome: unknown,
  path: string,
  errors: P10FieldVisitError[],
): outcome is P10VisitOutcomeRecord {
  if (!isRecord(outcome)) {
    pushError(errors, P10FieldVisitErrorCode.InvalidOutcome, path, 'Outcome object required.');
    return false;
  }
  let ok = true;
  if (!isPrefixedId(outcome.outcomeId, P10_VISIT_OUTCOME_ID_PREFIX)) {
    pushError(
      errors,
      P10FieldVisitErrorCode.InvalidIdentifier,
      `${path}.outcomeId`,
      `outcomeId must start with '${P10_VISIT_OUTCOME_ID_PREFIX}'.`,
    );
    ok = false;
  }
  if (typeof outcome.category !== 'string' || !VALID_OUTCOMES.has(outcome.category)) {
    pushError(
      errors,
      P10FieldVisitErrorCode.InvalidOutcome,
      `${path}.category`,
      `Unsupported visit outcome category '${String(outcome.category)}'.`,
    );
    ok = false;
  } else {
    const expectedOrderPlaced = outcome.category === 'SERVICED_ORDER_PLACED';
    if (outcome.impliesOrderPlaced !== expectedOrderPlaced) {
      pushError(
        errors,
        P10FieldVisitErrorCode.InvalidOutcome,
        `${path}.impliesOrderPlaced`,
        `Outcome '${outcome.category}' must have impliesOrderPlaced === ${String(expectedOrderPlaced)}.`,
      );
      ok = false;
    }
    if (
      outcome.category === 'OTHER_DOCUMENTED' &&
      !isSafeText(outcome.notes, 3, P10_MAX_VISIT_TEXT_LENGTH)
    ) {
      pushError(
        errors,
        P10FieldVisitErrorCode.InvalidOutcome,
        `${path}.notes`,
        'OTHER_DOCUMENTED outcome requires explicit notes.',
      );
      ok = false;
    }
  }
  if (outcome.createsP6Order !== false || outcome.createsP9Transaction !== false) {
    pushError(
      errors,
      P10FieldVisitErrorCode.AuthorityBoundaryViolation,
      path,
      'Field visit outcomes never create P6 orders or P9 transactions.',
    );
    ok = false;
  }
  if (outcome.actorKind === ActorKind.AiAgent) {
    pushError(
      errors,
      P10FieldVisitErrorCode.AiActorForbidden,
      `${path}.actorKind`,
      'AI agents cannot record field visit outcomes.',
    );
    ok = false;
  }
  if (
    !isValidIsoUtcTimestamp(outcome.recordedAtUtc) ||
    !SAFE_ACTOR_REGEX.test(String(outcome.recordedByActorId)) ||
    !isSafeText(outcome.sourceRef, 3, P10_MAX_VISIT_TEXT_LENGTH)
  ) {
    pushError(
      errors,
      P10FieldVisitErrorCode.MissingProvenance,
      path,
      'Explicit recordedAtUtc, recordedByActorId, and sourceRef are required on outcome.',
    );
    ok = false;
  }
  if (
    outcome.externalOrderRef !== null &&
    !isSafeText(outcome.externalOrderRef, 3, P10_MAX_VISIT_TEXT_LENGTH)
  ) {
    pushError(
      errors,
      P10FieldVisitErrorCode.InvalidOutcome,
      `${path}.externalOrderRef`,
      'externalOrderRef must be null or valid non-empty text.',
    );
    ok = false;
  }
  if (
    outcome.reasonCode !== null &&
    (typeof outcome.reasonCode !== 'string' || !SAFE_REASON_CODE_REGEX.test(outcome.reasonCode))
  ) {
    pushError(
      errors,
      P10FieldVisitErrorCode.InvalidOutcome,
      `${path}.reasonCode`,
      'reasonCode must be uppercase alphanumeric with underscores.',
    );
    ok = false;
  }
  return ok;
}

// ---------------------------------------------------------------------------
// 1. Create PLANNED Field Visit Against a Published P10.12 Plan
// ---------------------------------------------------------------------------

export function createPlannedFieldVisit(
  input: P10CreateFieldVisitInput,
): P10FieldVisitResult<P10FieldVisitRecord> {
  const errors: P10FieldVisitError[] = [];
  if (!scanHostileInput(input, 'visitInput', errors)) {
    return finalize(null as unknown as P10FieldVisitRecord, errors);
  }

  if (!isPrefixedId(input.visitId, P10_FIELD_VISIT_ID_PREFIX)) {
    pushError(
      errors,
      P10FieldVisitErrorCode.InvalidIdentifier,
      'visitInput.visitId',
      `visitId must start with '${P10_FIELD_VISIT_ID_PREFIX}'.`,
    );
  }
  if (!isPrefixedId(input.visitVersionId, P10_FIELD_VISIT_VERSION_ID_PREFIX)) {
    pushError(
      errors,
      P10FieldVisitErrorCode.InvalidIdentifier,
      'visitInput.visitVersionId',
      `visitVersionId must start with '${P10_FIELD_VISIT_VERSION_ID_PREFIX}'.`,
    );
  }
  if (!isPrefixedId(input.initialEventId, P10_VISIT_EVENT_ID_PREFIX)) {
    pushError(
      errors,
      P10FieldVisitErrorCode.InvalidIdentifier,
      'visitInput.initialEventId',
      `initialEventId must start with '${P10_VISIT_EVENT_ID_PREFIX}'.`,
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
      P10FieldVisitErrorCode.FoundationValidationFailed,
      'visitInput.tenantId',
      tRes.errors.map((e) => e.message).join('; '),
    );
  }

  if (input.actorKind === ActorKind.AiAgent) {
    pushError(
      errors,
      P10FieldVisitErrorCode.AiActorForbidden,
      'visitInput.actorKind',
      'AI agents cannot create field visits.',
    );
  }
  if (
    !SAFE_ACTOR_REGEX.test(input.actorId) ||
    !isSafeText(input.provenanceSourceRef, 3, P10_MAX_VISIT_TEXT_LENGTH)
  ) {
    pushError(
      errors,
      P10FieldVisitErrorCode.MissingProvenance,
      'visitInput',
      'Explicit actorId and provenanceSourceRef are required.',
    );
  }

  // Validate published plan
  const { publication } = input;
  const pubCheck = validatePublishedPlanRecord(publication, input.tenantId);
  if (!pubCheck.ok) {
    const hasCross = pubCheck.errors.some((e) => e.code === 'P10PP_CROSS_TENANT_REFERENCE');
    pushError(
      errors,
      hasCross
        ? P10FieldVisitErrorCode.CrossTenantReference
        : P10FieldVisitErrorCode.InvalidPlanReference,
      'visitInput.publication',
      pubCheck.errors.map((e) => e.message).join('; '),
    );
  } else if (publication.status === 'CANCELLED' || publication.status === 'EXPIRED') {
    pushError(
      errors,
      P10FieldVisitErrorCode.UnpublishedPlan,
      'visitInput.publication.status',
      `Cannot create field visits against '${publication.status}' publication.`,
    );
  }

  // Timezone validation
  if (
    !IANA_TZ_REGEX.test(publication.timezone.timeZoneId) ||
    !Number.isInteger(publication.timezone.utcOffsetMinutes) ||
    publication.timezone.utcOffsetMinutes < -720 ||
    publication.timezone.utcOffsetMinutes > 840 ||
    (publication.timezone.timeZoneId === 'UTC' && publication.timezone.utcOffsetMinutes !== 0)
  ) {
    pushError(
      errors,
      P10FieldVisitErrorCode.InvalidTimezoneContext,
      'visitInput.publication.timezone',
      'Invalid timezone context.',
    );
  }

  // Stop & customer & employee consistency
  const stop = publication.stops.find((s) => s.stopId === input.stopId);
  if (!stop) {
    pushError(
      errors,
      P10FieldVisitErrorCode.StopNotFound,
      'visitInput.stopId',
      `Stop '${input.stopId}' does not exist in publication '${publication.publicationId}'.`,
    );
  } else {
    if (
      input.customerRef.tenantId !== input.tenantId ||
      input.customerRef.partyId !== stop.customerRef.partyId ||
      input.customerRef.customerId !== stop.customerRef.customerId ||
      input.customerRef.outletId !== stop.customerRef.outletId
    ) {
      pushError(
        errors,
        input.customerRef.tenantId !== input.tenantId
          ? P10FieldVisitErrorCode.CrossTenantReference
          : P10FieldVisitErrorCode.CustomerMismatch,
        'visitInput.customerRef',
        'Visit customerRef does not match planned stop customer.',
      );
    }
    if (stop.beatId !== publication.sourceRefs.beatId || stop.beatVersionId !== publication.sourceRefs.beatVersionId) {
      pushError(
        errors,
        P10FieldVisitErrorCode.BeatMismatch,
        'visitInput.stopId',
        'Stop Beat identity/version does not match publication.',
      );
    }
  }

  if (input.employeeRef.tenantId !== input.tenantId) {
    pushError(
      errors,
      P10FieldVisitErrorCode.CrossTenantReference,
      'visitInput.employeeRef.tenantId',
      'Cross-tenant employee reference rejected.',
    );
  } else if (input.employeeRef.actorId !== publication.employeeRef.actorId) {
    pushError(
      errors,
      P10FieldVisitErrorCode.EmployeeMismatch,
      'visitInput.employeeRef.actorId',
      `Visit employee '${input.employeeRef.actorId}' does not match published plan employee '${publication.employeeRef.actorId}'.`,
    );
  }

  // Event time vs recording time validation
  let isDelayed = false;
  if (!isValidIsoUtcTimestamp(input.eventOccurredAtUtc) || !isValidIsoUtcTimestamp(input.recordedAtUtc)) {
    pushError(
      errors,
      P10FieldVisitErrorCode.TimestampContradiction,
      'visitInput.eventOccurredAtUtc',
      'Valid ISO UTC eventOccurredAtUtc and recordedAtUtc are required.',
    );
  } else {
    if (input.recordedAtUtc < input.eventOccurredAtUtc) {
      pushError(
        errors,
        P10FieldVisitErrorCode.TimestampContradiction,
        'visitInput.recordedAtUtc',
        'recordedAtUtc cannot precede eventOccurredAtUtc.',
      );
    }
    if (input.eventOccurredAtUtc < publication.publishedAtUtc) {
      pushError(
        errors,
        P10FieldVisitErrorCode.TimestampContradiction,
        'visitInput.eventOccurredAtUtc',
        'Visit event cannot precede publication publishedAtUtc.',
      );
    }
    isDelayed = input.recordedAtUtc > input.eventOccurredAtUtc;
    if (isDelayed && !isSafeText(input.delayReason ?? null, 3, P10_MAX_VISIT_TEXT_LENGTH)) {
      pushError(
        errors,
        P10FieldVisitErrorCode.MissingDelayReason,
        'visitInput.delayReason',
        'Delayed recording (recordedAtUtc > eventOccurredAtUtc) requires an explicit delayReason.',
      );
    }
  }

  const concRes = validateP10ConcurrencyMetadata(input.concurrency);
  if (!concRes.ok) {
    const hasAi = concRes.errors.some((e) => e.code === 'P10_AI_ACTOR_FORBIDDEN');
    pushError(
      errors,
      hasAi ? P10FieldVisitErrorCode.AiActorForbidden : P10FieldVisitErrorCode.VersionConflict,
      'visitInput.concurrency',
      concRes.errors.map((e) => e.message).join('; '),
    );
  }
  if (input.trace !== null) {
    const traceRes = validateP10TraceContext(input.trace);
    if (!traceRes.ok) {
      pushError(
        errors,
        P10FieldVisitErrorCode.FoundationValidationFailed,
        'visitInput.trace',
        traceRes.errors.map((e) => e.message).join('; '),
      );
    }
  }

  const initialEvent: P10VisitLifecycleEvent = Object.freeze({
    eventId: input.initialEventId,
    visitId: input.visitId,
    visitVersionId: input.visitVersionId,
    tenantId: input.tenantId,
    previousStatus: null,
    nextStatus: 'PLANNED' as const,
    eventOccurredAtUtc: input.eventOccurredAtUtc,
    recordedAtUtc: input.recordedAtUtc,
    isDelayedRecording: isDelayed,
    delayReason: isDelayed ? (input.delayReason ?? null) : null,
    timezone: publication.timezone,
    reasonCode: 'VISIT_INITIALIZED',
    reason: null,
    sourceRef: input.provenanceSourceRef,
    recordedByActorId: input.actorId,
    actorKind: input.actorKind,
    outcomeId: null,
  });

  const visit: P10FieldVisitRecord = Object.freeze({
    contractVersion: P10_FIELD_VISIT_CONTRACT_VERSION,
    visitId: input.visitId,
    visitVersionId: input.visitVersionId,
    supersedesVisitVersionId: null,
    tenantId: input.tenantId,
    tenantSource: input.tenantSource,
    planRef: Object.freeze({
      publicationId: publication.publicationId,
      publicationVersionId: publication.publicationVersionId,
      planId: publication.planId,
      originalPlanVersionId: publication.originalPlanVersionId,
      originalSourceFingerprint: publication.originalSourceFingerprint,
      stopId: input.stopId,
      membershipId: stop ? stop.membershipId : ('' as P10FieldVisitRecord['planRef']['membershipId']),
      beatId: publication.sourceRefs.beatId,
      beatVersionId: publication.sourceRefs.beatVersionId,
      territoryId: publication.sourceRefs.territoryId,
      planningDate: publication.planningDate,
      sequenceModeAtCapture: stop ? stop.sequenceMode : 'UNSEQUENCED',
      sequencePositionAtCapture: stop ? stop.sequencePosition : null,
      workforceAssignmentId: publication.sourceRefs.workforceAssignmentId,
      workforceAssignmentVersionId: publication.sourceRefs.workforceAssignmentVersionId,
    }),
    customerRef: input.customerRef,
    employeeRef: input.employeeRef,
    timezone: publication.timezone,
    status: 'PLANNED' as const,
    outcome: null,
    arrivalEventAtUtc: null,
    serviceStartedAtUtc: null,
    outcomeRecordedAtUtc: null,
    completedAtUtc: null,
    createdAtUtc: input.recordedAtUtc,
    createdByActorId: input.actorId,
    lastEventOccurredAtUtc: input.eventOccurredAtUtc,
    lastRecordedAtUtc: input.recordedAtUtc,
    actorKind: input.actorKind,
    provenanceSourceRef: input.provenanceSourceRef,
    events: Object.freeze([initialEvent]),
    concurrency: input.concurrency,
    trace: input.trace,
    createsP6Order: false as const,
    createsP9Transaction: false as const,
    preservesPlanProvenance: true as const,
    preservesLifecycleHistory: true as const,
    includesGpsEvidence: false as const,
    includesOfflineSync: false as const,
  });

  return finalize(visit, errors);
}

// ---------------------------------------------------------------------------
// 2. Deterministic Visit Lifecycle Transition Engine
// ---------------------------------------------------------------------------

export function applyFieldVisitTransition(
  input: P10FieldVisitTransitionInput,
): P10FieldVisitResult<P10FieldVisitRecord> {
  const errors: P10FieldVisitError[] = [];
  if (!scanHostileInput(input, 'transitionInput', errors)) {
    return finalize(null as unknown as P10FieldVisitRecord, errors);
  }

  const { visit } = input;
  const vCheck = validateFieldVisitRecord(visit, visit.tenantId);
  if (!vCheck.ok) {
    errors.push(...vCheck.errors);
    return finalize(null as unknown as P10FieldVisitRecord, errors);
  }

  if (input.actorKind === ActorKind.AiAgent) {
    pushError(
      errors,
      P10FieldVisitErrorCode.AiActorForbidden,
      'transitionInput.actorKind',
      'AI agents cannot transition field visits.',
    );
  }
  if (!isPrefixedId(input.newVisitVersionId, P10_FIELD_VISIT_VERSION_ID_PREFIX)) {
    pushError(
      errors,
      P10FieldVisitErrorCode.InvalidIdentifier,
      'transitionInput.newVisitVersionId',
      'Invalid newVisitVersionId.',
    );
  } else if (input.newVisitVersionId === visit.visitVersionId) {
    pushError(
      errors,
      P10FieldVisitErrorCode.VersionConflict,
      'transitionInput.newVisitVersionId',
      'Transition must produce a new visitVersionId.',
    );
  }
  if (!isPrefixedId(input.eventId, P10_VISIT_EVENT_ID_PREFIX)) {
    pushError(
      errors,
      P10FieldVisitErrorCode.InvalidIdentifier,
      'transitionInput.eventId',
      'Invalid eventId.',
    );
  } else if (visit.events.some((e) => e.eventId === input.eventId)) {
    pushError(
      errors,
      P10FieldVisitErrorCode.DuplicateEvent,
      'transitionInput.eventId',
      `Event '${input.eventId}' was already applied to this visit.`,
    );
  }
  if (visit.events.length >= P10_MAX_VISIT_EVENTS) {
    pushError(
      errors,
      P10FieldVisitErrorCode.HistoricalMutationForbidden,
      'transitionInput.visit.events',
      `Max visit event limit (${P10_MAX_VISIT_EVENTS}) reached.`,
    );
  }

  // Concurrency
  if (
    input.expectedAggregateVersion !== visit.concurrency.aggregateVersion ||
    input.expectedVersionToken !== visit.concurrency.versionToken
  ) {
    pushError(
      errors,
      P10FieldVisitErrorCode.StaleConcurrency,
      'transitionInput.expectedVersionToken',
      'Stale visit aggregateVersion or versionToken.',
    );
  }
  if (
    !VERSION_TOKEN_REGEX.test(input.newVersionToken) ||
    input.newVersionToken === visit.concurrency.versionToken
  ) {
    pushError(
      errors,
      P10FieldVisitErrorCode.VersionConflict,
      'transitionInput.newVersionToken',
      'newVersionToken must be valid and distinct from current versionToken.',
    );
  }

  // Legal transitions
  if (!VALID_STATUSES.has(input.targetStatus)) {
    pushError(
      errors,
      P10FieldVisitErrorCode.InvalidLifecycleStatus,
      'transitionInput.targetStatus',
      `Invalid target status '${String(input.targetStatus)}'.`,
    );
  } else {
    const allowed = P10_FIELD_VISIT_TRANSITIONS[visit.status];
    if (!allowed.includes(input.targetStatus)) {
      pushError(
        errors,
        P10_FIELD_VISIT_TERMINAL_STATUSES.has(visit.status)
          ? P10FieldVisitErrorCode.TerminalVisitLocked
          : P10FieldVisitErrorCode.InvalidLifecycleTransition,
        'transitionInput.targetStatus',
        `Illegal visit transition '${visit.status}' -> '${input.targetStatus}'.`,
      );
    }
  }

  // Reason & provenance checks
  if (
    P10_VISIT_STATUSES_REQUIRING_REASON.has(input.targetStatus) &&
    !isSafeText(input.reason, 3, P10_MAX_VISIT_TEXT_LENGTH)
  ) {
    pushError(
      errors,
      P10FieldVisitErrorCode.MissingLifecycleReason,
      'transitionInput.reason',
      `Transition to '${input.targetStatus}' requires an explicit reason.`,
    );
  }
  if (
    input.reasonCode !== null &&
    (input.reasonCode.length > P10_MAX_VISIT_REASON_CODE_LENGTH ||
      !SAFE_REASON_CODE_REGEX.test(input.reasonCode))
  ) {
    pushError(
      errors,
      P10FieldVisitErrorCode.MissingProvenance,
      'transitionInput.reasonCode',
      'reasonCode must be uppercase alphanumeric with underscores.',
    );
  }
  if (
    !SAFE_ACTOR_REGEX.test(input.actorId) ||
    !isSafeText(input.sourceRef, 3, P10_MAX_VISIT_TEXT_LENGTH)
  ) {
    pushError(
      errors,
      P10FieldVisitErrorCode.MissingProvenance,
      'transitionInput',
      'Explicit actorId and sourceRef are required.',
    );
  }

  // Timing & delayed recording checks
  let isDelayed = false;
  if (!isValidIsoUtcTimestamp(input.eventOccurredAtUtc) || !isValidIsoUtcTimestamp(input.recordedAtUtc)) {
    pushError(
      errors,
      P10FieldVisitErrorCode.TimestampContradiction,
      'transitionInput.eventOccurredAtUtc',
      'Valid ISO UTC eventOccurredAtUtc and recordedAtUtc are required.',
    );
  } else {
    if (input.recordedAtUtc < input.eventOccurredAtUtc) {
      pushError(
        errors,
        P10FieldVisitErrorCode.TimestampContradiction,
        'transitionInput.recordedAtUtc',
        'recordedAtUtc cannot precede eventOccurredAtUtc.',
      );
    }
    if (input.eventOccurredAtUtc < visit.lastEventOccurredAtUtc) {
      pushError(
        errors,
        P10FieldVisitErrorCode.TimestampContradiction,
        'transitionInput.eventOccurredAtUtc',
        'eventOccurredAtUtc cannot precede prior visit eventOccurredAtUtc.',
      );
    }
    if (input.recordedAtUtc < visit.lastRecordedAtUtc) {
      pushError(
        errors,
        P10FieldVisitErrorCode.TimestampContradiction,
        'transitionInput.recordedAtUtc',
        'recordedAtUtc cannot precede prior visit recordedAtUtc.',
      );
    }
    isDelayed = input.recordedAtUtc > input.eventOccurredAtUtc;
    if (isDelayed && !isSafeText(input.delayReason ?? null, 3, P10_MAX_VISIT_TEXT_LENGTH)) {
      pushError(
        errors,
        P10FieldVisitErrorCode.MissingDelayReason,
        'transitionInput.delayReason',
        'Delayed recording (recordedAtUtc > eventOccurredAtUtc) requires an explicit delayReason.',
      );
    }
  }

  // Outcome prerequisites (never silently convert missing evidence to success)
  let nextOutcome = visit.outcome;
  if (input.targetStatus === 'OUTCOME_RECORDED') {
    if (input.outcome === undefined) {
      pushError(
        errors,
        P10FieldVisitErrorCode.MissingOutcome,
        'transitionInput.outcome',
        'Transition to OUTCOME_RECORDED requires an explicit outcome record.',
      );
    } else if (validateOutcomeInternal(input.outcome, 'transitionInput.outcome', errors)) {
      nextOutcome = input.outcome;
    }
  } else if (input.outcome !== undefined) {
    if (validateOutcomeInternal(input.outcome, 'transitionInput.outcome', errors)) {
      nextOutcome = input.outcome;
    }
  }

  if (input.targetStatus === 'COMPLETED' && nextOutcome === null) {
    pushError(
      errors,
      P10FieldVisitErrorCode.MissingOutcome,
      'transitionInput.outcome',
      'Cannot mark visit COMPLETED without an explicit recorded outcome.',
    );
  }

  const event: P10VisitLifecycleEvent = Object.freeze({
    eventId: input.eventId,
    visitId: visit.visitId,
    visitVersionId: input.newVisitVersionId,
    tenantId: visit.tenantId,
    previousStatus: visit.status,
    nextStatus: input.targetStatus,
    eventOccurredAtUtc: input.eventOccurredAtUtc,
    recordedAtUtc: input.recordedAtUtc,
    isDelayedRecording: isDelayed,
    delayReason: isDelayed ? (input.delayReason ?? null) : null,
    timezone: visit.timezone,
    reasonCode: input.reasonCode,
    reason: input.reason,
    sourceRef: input.sourceRef,
    recordedByActorId: input.actorId,
    actorKind: input.actorKind,
    outcomeId: nextOutcome ? nextOutcome.outcomeId : null,
  });

  const updated: P10FieldVisitRecord = Object.freeze({
    ...visit,
    visitVersionId: input.newVisitVersionId,
    supersedesVisitVersionId: visit.visitVersionId,
    status: input.targetStatus,
    outcome: nextOutcome,
    arrivalEventAtUtc:
      input.targetStatus === 'ARRIVAL_RECORDED' ? input.eventOccurredAtUtc : visit.arrivalEventAtUtc,
    serviceStartedAtUtc:
      input.targetStatus === 'IN_PROGRESS' ? input.eventOccurredAtUtc : visit.serviceStartedAtUtc,
    outcomeRecordedAtUtc:
      input.targetStatus === 'OUTCOME_RECORDED' ? input.eventOccurredAtUtc : visit.outcomeRecordedAtUtc,
    completedAtUtc:
      input.targetStatus === 'COMPLETED' ? input.eventOccurredAtUtc : visit.completedAtUtc,
    lastEventOccurredAtUtc: input.eventOccurredAtUtc,
    lastRecordedAtUtc: input.recordedAtUtc,
    events: Object.freeze([...visit.events, event]),
    concurrency: Object.freeze({
      ...visit.concurrency,
      aggregateVersion: visit.concurrency.aggregateVersion + 1,
      versionToken: input.newVersionToken,
      updatedAtUtc: input.recordedAtUtc,
      updatedByActorId: input.actorId,
      actorKind: input.actorKind,
    }),
  });

  return finalize(updated, errors);
}

// ---------------------------------------------------------------------------
// 3. Visit Record, Set & Version-Chain Validators
// ---------------------------------------------------------------------------

export function validateFieldVisitRecord(
  visit: unknown,
  expectedTenantId: string,
): P10FieldVisitResult<P10FieldVisitRecord> {
  const errors: P10FieldVisitError[] = [];
  if (!scanHostileInput(visit, 'visit', errors)) {
    return finalize(null as unknown as P10FieldVisitRecord, errors);
  }
  if (!isRecord(visit)) {
    pushError(errors, P10FieldVisitErrorCode.MalformedInput, 'visit', 'Object required.');
    return finalize(null as unknown as P10FieldVisitRecord, errors);
  }
  if (visit.contractVersion !== P10_FIELD_VISIT_CONTRACT_VERSION) {
    pushError(
      errors,
      P10FieldVisitErrorCode.UnsupportedContractVersion,
      'visit.contractVersion',
      `contractVersion must equal '${P10_FIELD_VISIT_CONTRACT_VERSION}'.`,
    );
  }
  if (visit.tenantId !== expectedTenantId) {
    pushError(
      errors,
      P10FieldVisitErrorCode.CrossTenantReference,
      'visit.tenantId',
      'Cross-tenant field visit rejected.',
    );
  }
  if (!isPrefixedId(visit.visitId, P10_FIELD_VISIT_ID_PREFIX)) {
    pushError(errors, P10FieldVisitErrorCode.InvalidIdentifier, 'visit.visitId', 'Invalid visitId.');
  }
  if (!isPrefixedId(visit.visitVersionId, P10_FIELD_VISIT_VERSION_ID_PREFIX)) {
    pushError(
      errors,
      P10FieldVisitErrorCode.InvalidIdentifier,
      'visit.visitVersionId',
      'Invalid visitVersionId.',
    );
  }
  if (typeof visit.status !== 'string' || !VALID_STATUSES.has(visit.status)) {
    pushError(
      errors,
      P10FieldVisitErrorCode.InvalidLifecycleStatus,
      'visit.status',
      'Invalid field visit status.',
    );
  }
  if (
    visit.createsP6Order !== false ||
    visit.createsP9Transaction !== false ||
    visit.preservesPlanProvenance !== true ||
    visit.preservesLifecycleHistory !== true ||
    visit.includesGpsEvidence !== false ||
    visit.includesOfflineSync !== false
  ) {
    pushError(
      errors,
      P10FieldVisitErrorCode.AuthorityBoundaryViolation,
      'visit',
      'Visit boundary flags tampered.',
    );
  }
  if (visit.outcome !== null) {
    validateOutcomeInternal(visit.outcome, 'visit.outcome', errors);
  } else if (visit.status === 'OUTCOME_RECORDED' || visit.status === 'COMPLETED') {
    pushError(
      errors,
      P10FieldVisitErrorCode.MissingOutcome,
      'visit.outcome',
      `Visit in status '${String(visit.status)}' must include an explicit outcome.`,
    );
  }
  if (!Array.isArray(visit.events) || visit.events.length === 0) {
    pushError(
      errors,
      P10FieldVisitErrorCode.MissingProvenance,
      'visit.events',
      'Visit must preserve non-empty append-only events.',
    );
  } else {
    const seenEventIds = new Set<string>();
    for (let i = 0; i < visit.events.length; i += 1) {
      const e = visit.events[i];
      if (!isRecord(e)) {
        pushError(errors, P10FieldVisitErrorCode.MalformedInput, `visit.events[${i}]`, 'Object required.');
        continue;
      }
      if (seenEventIds.has(String(e.eventId))) {
        pushError(
          errors,
          P10FieldVisitErrorCode.DuplicateEvent,
          `visit.events[${i}].eventId`,
          `Duplicate eventId '${String(e.eventId)}'.`,
        );
      } else {
        seenEventIds.add(String(e.eventId));
      }
    }
  }
  return finalize(visit as unknown as P10FieldVisitRecord, errors);
}

export function validateFieldVisitSet(
  visits: readonly P10FieldVisitRecord[],
  expectedTenantId: string,
): P10FieldVisitResult<readonly P10FieldVisitRecord[]> {
  const errors: P10FieldVisitError[] = [];
  const seenVersionIds = new Set<string>();
  const seenActiveStopKeys = new Set<string>();

  for (let i = 0; i < visits.length; i += 1) {
    const v = visits[i];
    const check = validateFieldVisitRecord(v, expectedTenantId);
    if (!check.ok) {
      errors.push(...check.errors);
      continue;
    }
    if (seenVersionIds.has(v.visitVersionId)) {
      pushError(
        errors,
        P10FieldVisitErrorCode.DuplicateVisit,
        `visits[${i}].visitVersionId`,
        `Duplicate visitVersionId '${v.visitVersionId}'.`,
      );
    } else {
      seenVersionIds.add(v.visitVersionId);
    }
    if (v.status !== 'CANCELLED') {
      const key = `${v.tenantId}:${v.planRef.publicationId}:${v.planRef.stopId}:${v.customerRef.customerId}:${v.customerRef.outletId ?? 'none'}`;
      if (seenActiveStopKeys.has(key)) {
        pushError(
          errors,
          P10FieldVisitErrorCode.DuplicateVisit,
          `visits[${i}]`,
          `Duplicate non-cancelled visit for stop '${v.planRef.stopId}' on publication '${v.planRef.publicationId}'.`,
        );
      } else {
        seenActiveStopKeys.add(key);
      }
    }
  }

  return finalize(visits, errors);
}

export function validateFieldVisitVersionChain(
  versions: readonly P10FieldVisitRecord[],
  expectedTenantId: string,
): P10FieldVisitResult<readonly P10FieldVisitRecord[]> {
  const errors: P10FieldVisitError[] = [];
  if (versions.length === 0) {
    pushError(
      errors,
      P10FieldVisitErrorCode.MalformedInput,
      'versions',
      'At least one visit version is required.',
    );
    return finalize(versions, errors);
  }
  const base = versions[0];
  const baseCheck = validateFieldVisitRecord(base, expectedTenantId);
  if (!baseCheck.ok) {
    errors.push(...baseCheck.errors);
    return finalize(versions, errors);
  }
  if (base.supersedesVisitVersionId !== null) {
    pushError(
      errors,
      P10FieldVisitErrorCode.HistoricalMutationForbidden,
      'versions[0].supersedesVisitVersionId',
      'Initial visit version must have null supersedesVisitVersionId.',
    );
  }

  for (let i = 1; i < versions.length; i += 1) {
    const prev = versions[i - 1];
    const curr = versions[i];
    const check = validateFieldVisitRecord(curr, expectedTenantId);
    if (!check.ok) {
      errors.push(...check.errors);
      continue;
    }
    if (curr.visitId !== base.visitId) {
      pushError(
        errors,
        P10FieldVisitErrorCode.HistoricalMutationForbidden,
        `versions[${i}].visitId`,
        'visitId mismatch within version chain.',
      );
    }
    if (curr.supersedesVisitVersionId !== prev.visitVersionId) {
      pushError(
        errors,
        P10FieldVisitErrorCode.HistoricalMutationForbidden,
        `versions[${i}].supersedesVisitVersionId`,
        'Broken visit version chain.',
      );
    }
    if (curr.concurrency.aggregateVersion <= prev.concurrency.aggregateVersion) {
      pushError(
        errors,
        P10FieldVisitErrorCode.VersionConflict,
        `versions[${i}].concurrency.aggregateVersion`,
        'aggregateVersion must strictly increase across visit versions.',
      );
    }
    if (
      curr.planRef.publicationId !== base.planRef.publicationId ||
      curr.planRef.originalSourceFingerprint !== base.planRef.originalSourceFingerprint ||
      curr.planRef.stopId !== base.planRef.stopId ||
      curr.customerRef.customerId !== base.customerRef.customerId ||
      curr.employeeRef.actorId !== base.employeeRef.actorId ||
      curr.createdAtUtc !== base.createdAtUtc
    ) {
      pushError(
        errors,
        P10FieldVisitErrorCode.HistoricalMutationForbidden,
        `versions[${i}]`,
        'Immutable visit plan provenance, customer, employee, or createdAtUtc mutated.',
      );
    }
    if (curr.events.length < prev.events.length) {
      pushError(
        errors,
        P10FieldVisitErrorCode.HistoricalMutationForbidden,
        `versions[${i}].events`,
        'Visit event history shrunk; append-only history violated.',
      );
    }
    for (let e = 0; e < prev.events.length && e < curr.events.length; e += 1) {
      if (
        curr.events[e].eventId !== prev.events[e].eventId ||
        curr.events[e].eventOccurredAtUtc !== prev.events[e].eventOccurredAtUtc ||
        curr.events[e].recordedAtUtc !== prev.events[e].recordedAtUtc
      ) {
        pushError(
          errors,
          P10FieldVisitErrorCode.HistoricalMutationForbidden,
          `versions[${i}].events[${e}]`,
          'Prior visit event modified or removed.',
        );
      }
    }
  }

  return finalize(versions, errors);
}

// ---------------------------------------------------------------------------
// 4. Plan Reconciliation (Handles Removed, Reassigned & Resequenced Stops)
// ---------------------------------------------------------------------------

export function reconcileVisitWithPublishedPlan(
  visit: P10FieldVisitRecord,
  publication: P10PublishedPlanRecord,
  context: P10VisitReconciliationContext = {},
): P10FieldVisitResult<P10VisitPlanReconciliationResult> {
  const errors: P10FieldVisitError[] = [];
  if (visit.tenantId !== publication.tenantId) {
    pushError(
      errors,
      P10FieldVisitErrorCode.CrossTenantReference,
      'publication.tenantId',
      'Cross-tenant reconciliation rejected.',
    );
  }
  if (visit.planRef.publicationId !== publication.publicationId) {
    pushError(
      errors,
      P10FieldVisitErrorCode.InvalidPlanReference,
      'visit.planRef.publicationId',
      'Visit publicationId does not match target publication.',
    );
  }
  if (
    visit.planRef.beatId !== publication.sourceRefs.beatId ||
    visit.planRef.beatVersionId !== publication.sourceRefs.beatVersionId
  ) {
    pushError(
      errors,
      P10FieldVisitErrorCode.BeatMismatch,
      'visit.planRef.beatId',
      'Visit Beat identity/version does not match publication.',
    );
  }
  if (visit.planRef.originalSourceFingerprint !== publication.originalSourceFingerprint) {
    pushError(
      errors,
      P10FieldVisitErrorCode.InvalidPlanReference,
      'visit.planRef.originalSourceFingerprint',
      'Visit originalSourceFingerprint does not match publication.',
    );
  }

  if (errors.length > 0) {
    return finalize(null as unknown as P10VisitPlanReconciliationResult, errors);
  }

  const currentStop = publication.stops.find((s) => s.stopId === visit.planRef.stopId);
  if (!currentStop) {
    const removedByAmendment =
      (context.amendments ?? []).some(
        (a) =>
          a.amendmentType === 'STOP_REMOVE' &&
          a.amendmentStatus === 'APPLIED' &&
          a.beforeState.stops.some((s) => s.stopId === visit.planRef.stopId),
      ) ||
      (context.priorPublications ?? []).some((p) =>
        p.stops.some((s) => s.stopId === visit.planRef.stopId),
      );

    if (removedByAmendment) {
      return finalize(
        Object.freeze({
          compatible: false,
          reconciliationStatus: 'STOP_REMOVED_BY_AMENDMENT' as const,
          visitId: visit.visitId,
          publicationId: publication.publicationId,
          stopId: visit.planRef.stopId,
          currentPublicationVersionId: publication.publicationVersionId,
          notes: 'Stop existed in prior publication version and was removed by a controlled amendment.',
        }),
        errors,
      );
    }
    return finalize(
      Object.freeze({
        compatible: false,
        reconciliationStatus: 'UNKNOWN_STOP_REFERENCE' as const,
        visitId: visit.visitId,
        publicationId: publication.publicationId,
        stopId: visit.planRef.stopId,
        currentPublicationVersionId: publication.publicationVersionId,
        notes: 'Stop was not found in current publication or supplied amendment history.',
      }),
      errors,
    );
  }

  if (publication.employeeRef.actorId !== visit.employeeRef.actorId) {
    return finalize(
      Object.freeze({
        compatible: false,
        reconciliationStatus: 'EMPLOYEE_REASSIGNED_BY_AMENDMENT' as const,
        visitId: visit.visitId,
        publicationId: publication.publicationId,
        stopId: visit.planRef.stopId,
        currentPublicationVersionId: publication.publicationVersionId,
        notes: `Employee reassigned from '${visit.employeeRef.actorId}' to '${publication.employeeRef.actorId}'.`,
      }),
      errors,
    );
  }

  if (
    currentStop.sequenceMode !== visit.planRef.sequenceModeAtCapture ||
    currentStop.sequencePosition !== visit.planRef.sequencePositionAtCapture
  ) {
    return finalize(
      Object.freeze({
        compatible: true,
        reconciliationStatus: 'STOP_RESEQUENCED_BY_AMENDMENT' as const,
        visitId: visit.visitId,
        publicationId: publication.publicationId,
        stopId: visit.planRef.stopId,
        currentPublicationVersionId: publication.publicationVersionId,
        notes: 'Stop remains active in publication with an amended sequence position.',
      }),
      errors,
    );
  }

  return finalize(
    Object.freeze({
      compatible: true,
      reconciliationStatus: 'MATCHED_CURRENT_STOP' as const,
      visitId: visit.visitId,
      publicationId: publication.publicationId,
      stopId: visit.planRef.stopId,
      currentPublicationVersionId: publication.publicationVersionId,
      notes: 'Visit matches current published stop and assigned employee.',
    }),
    errors,
  );
}
