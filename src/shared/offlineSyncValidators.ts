/**
 * P10.15 — Pure, Deterministic Offline Event Synchronization Validators.
 *
 * DB-agnostic, isomorphic, non-mutating event envelope validator, queue
 * lifecycle transition engine, deterministic idempotency evaluator, sequence
 * analyzer, and visit reconciliation conflict detector layered on P10.01–P10.14.
 * Zero wall-clock access, random values, float parsing, storage I/O, network
 * transport, mobile SDKs, background jobs, DOM, or Node I/O.
 * Deep-import only; `src/shared/index.ts` is intentionally NOT modified.
 */

import {
  validateP10TenantContext,
  validateP10TraceContext,
} from './fieldSalesFoundationValidators.ts';
import {
  P10_FIELD_VISIT_TERMINAL_STATUSES,
  P10_FIELD_VISIT_TRANSITIONS,
  type P10FieldVisitRecord,
} from './fieldVisitContracts.ts';
import { FORBIDDEN_PROTOTYPE_KEYS } from './inventoryEvidenceContracts.ts';
import {
  P10_OFFLINE_EVENT_ID_PREFIX,
  P10_OFFLINE_EVENT_TYPES,
  P10_OFFLINE_MAX_BACKOFF_MS,
  P10_OFFLINE_MAX_BATCH_EVENTS,
  P10_OFFLINE_MAX_RETRY_ATTEMPTS,
  P10_OFFLINE_MAX_TEXT_LENGTH,
  P10_OFFLINE_QUEUE_ITEM_ID_PREFIX,
  P10_OFFLINE_QUEUE_STATUSES,
  P10_OFFLINE_QUEUE_TERMINAL_STATUSES,
  P10_OFFLINE_QUEUE_TRANSITIONS,
  P10_OFFLINE_SYNC_CONTRACT_VERSION,
  P10_PAYLOAD_FINGERPRINT_PREFIX,
  P10_SYNC_CONFLICT_ID_PREFIX,
  P10OfflineSyncErrorCode,
  asP10PayloadFingerprint,
  asP10SyncConflictId,
  type P10IdempotentIngestionResult,
  type P10OfflineFieldEvent,
  type P10OfflineQueueItem,
  type P10OfflineSyncError,
  type P10OfflineSyncResult,
  type P10PayloadFingerprint,
  type P10QueueTransitionInput,
  type P10SequenceAnalysisResult,
  type P10SyncConflict,
} from './offlineSyncContracts.ts';
import { ActorKind } from './security.ts';
import { isValidIsoUtcTimestamp } from './vanSalesValidators.ts';

const MAX_SCAN_DEPTH = 14;
const MAX_SCAN_NODES = 12_000;
const CONTROL_CHAR_REGEX = /[\u0000-\u001f\u007f]/;
const SAFE_ID_BODY_REGEX = /^[A-Za-z0-9._-]{3,120}$/;
const SAFE_ACTOR_REGEX = /^[A-Za-z0-9._:-]{3,128}$/;
const PAYLOAD_FP_REGEX = /^pfp_[a-f0-9]{16}$/;

const VALID_EVENT_TYPES: ReadonlySet<string> = new Set(P10_OFFLINE_EVENT_TYPES);
const VALID_QUEUE_STATUSES: ReadonlySet<string> = new Set(P10_OFFLINE_QUEUE_STATUSES);

function pushError(
  errors: P10OfflineSyncError[],
  code: P10OfflineSyncErrorCode,
  path: string,
  message: string,
): void {
  errors.push({ code, path, message });
}

function finalize<T>(value: T, errors: P10OfflineSyncError[]): P10OfflineSyncResult<T> {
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
  errors: P10OfflineSyncError[],
): boolean {
  let nodeCount = 0;
  const inStack = new WeakSet<object>();
  let ok = true;

  function visit(node: unknown, path: string, depth: number): void {
    if (!ok) return;
    if (depth > MAX_SCAN_DEPTH) {
      pushError(errors, P10OfflineSyncErrorCode.HostileInput, path, 'Max scan depth exceeded.');
      ok = false;
      return;
    }
    if (typeof node === 'symbol' || typeof node === 'function') {
      pushError(
        errors,
        P10OfflineSyncErrorCode.HostileInput,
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
        P10OfflineSyncErrorCode.HostileInput,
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
        P10OfflineSyncErrorCode.HostileInput,
        path,
        'Max scan node count exceeded.',
      );
      ok = false;
      return;
    }
    inStack.add(node);

    if (Object.getOwnPropertySymbols(node).length > 0) {
      pushError(errors, P10OfflineSyncErrorCode.HostileInput, path, 'Symbol keys are forbidden.');
      ok = false;
      return;
    }

    for (const key of Object.getOwnPropertyNames(node)) {
      if (FORBIDDEN_PROTOTYPE_KEYS.has(key)) {
        pushError(
          errors,
          P10OfflineSyncErrorCode.HostileInput,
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
          P10OfflineSyncErrorCode.HostileInput,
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

/** Pure isomorphic dual-lane 32-bit FNV-1a hex payload fingerprint (zero Node crypto). */
function fnv1aHex64(canonical: string): string {
  let h1 = 0x811c9dc5 >>> 0;
  let h2 = 0x01000193 >>> 0;
  for (let i = 0; i < canonical.length; i += 1) {
    const ch = canonical.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193) >>> 0;
    h2 ^= ch ^ ((i + 1) & 0xff);
    h2 = Math.imul(h2, 0x85ebca6b) >>> 0;
  }
  return h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0');
}

export function computeOfflineEventPayloadFingerprint(
  event: Pick<
    P10OfflineFieldEvent,
    | 'tenantId'
    | 'eventType'
    | 'clientSequenceNumber'
    | 'refs'
    | 'payloadSummary'
    | 'eventOccurredAtUtc'
    | 'capturedAtUtc'
    | 'actorId'
  >,
): P10PayloadFingerprint {
  const canonical = [
    P10_OFFLINE_SYNC_CONTRACT_VERSION,
    event.tenantId,
    event.eventType,
    String(event.clientSequenceNumber),
    event.refs.publicationId,
    event.refs.publicationVersionId,
    event.refs.visitId,
    event.refs.visitVersionId ?? 'null',
    event.refs.visitEventId ?? 'null',
    event.refs.targetVisitStatus ?? 'null',
    event.refs.gpsEvidenceId ?? 'null',
    event.refs.gpsEvidenceVersionId ?? 'null',
    event.refs.customerRef.customerId,
    event.refs.customerRef.outletId ?? 'null',
    event.refs.employeeRef.actorId,
    event.payloadSummary,
    event.eventOccurredAtUtc,
    event.capturedAtUtc,
    event.actorId,
  ].join('||');
  return asP10PayloadFingerprint(`${P10_PAYLOAD_FINGERPRINT_PREFIX}${fnv1aHex64(canonical)}`);
}

// ---------------------------------------------------------------------------
// 1. Offline Event Envelope Validator
// ---------------------------------------------------------------------------

export function validateOfflineFieldEvent(
  event: unknown,
  expectedTenantId: string,
): P10OfflineSyncResult<P10OfflineFieldEvent> {
  const errors: P10OfflineSyncError[] = [];
  if (!scanHostileInput(event, 'event', errors)) {
    return finalize(null as unknown as P10OfflineFieldEvent, errors);
  }
  if (!isRecord(event)) {
    pushError(errors, P10OfflineSyncErrorCode.MalformedInput, 'event', 'Object required.');
    return finalize(null as unknown as P10OfflineFieldEvent, errors);
  }
  if (
    event.contractVersion !== P10_OFFLINE_SYNC_CONTRACT_VERSION ||
    event.schemaVersion !== P10_OFFLINE_SYNC_CONTRACT_VERSION
  ) {
    pushError(
      errors,
      P10OfflineSyncErrorCode.UnsupportedContractVersion,
      'event.contractVersion',
      `contractVersion/schemaVersion must equal '${P10_OFFLINE_SYNC_CONTRACT_VERSION}'.`,
    );
  }
  if (!isPrefixedId(event.eventId, P10_OFFLINE_EVENT_ID_PREFIX)) {
    pushError(
      errors,
      P10OfflineSyncErrorCode.InvalidIdentifier,
      'event.eventId',
      `eventId must start with '${P10_OFFLINE_EVENT_ID_PREFIX}'.`,
    );
  }
  if (event.tenantId !== expectedTenantId) {
    pushError(
      errors,
      P10OfflineSyncErrorCode.CrossTenantReference,
      'event.tenantId',
      'Cross-tenant offline event rejected.',
    );
  }

  const tRes = validateP10TenantContext({
    tenantId: event.tenantId,
    isolationMode: 'strict_row_scoped',
    source: event.tenantSource,
  });
  if (!tRes.ok) {
    pushError(
      errors,
      P10OfflineSyncErrorCode.FoundationValidationFailed,
      'event.tenantId',
      tRes.errors.map((e) => e.message).join('; '),
    );
  }

  if (typeof event.eventType !== 'string' || !VALID_EVENT_TYPES.has(event.eventType)) {
    pushError(
      errors,
      P10OfflineSyncErrorCode.InvalidEventType,
      'event.eventType',
      `Unsupported offline event type '${String(event.eventType)}'.`,
    );
  }
  if (
    typeof event.clientSequenceNumber !== 'number' ||
    !Number.isInteger(event.clientSequenceNumber) ||
    event.clientSequenceNumber < 1
  ) {
    pushError(
      errors,
      P10OfflineSyncErrorCode.InvalidSequenceNumber,
      'event.clientSequenceNumber',
      'clientSequenceNumber must be a positive integer >= 1.',
    );
  }
  if (event.actorKind === ActorKind.AiAgent) {
    pushError(
      errors,
      P10OfflineSyncErrorCode.AiActorForbidden,
      'event.actorKind',
      'AI agents cannot emit offline field events.',
    );
  }
  if (!SAFE_ACTOR_REGEX.test(String(event.actorId))) {
    pushError(errors, P10OfflineSyncErrorCode.MissingProvenance, 'event.actorId', 'Invalid actorId.');
  }
  if (!isSafeText(event.payloadSummary, 1, P10_OFFLINE_MAX_TEXT_LENGTH)) {
    pushError(
      errors,
      P10OfflineSyncErrorCode.MalformedInput,
      'event.payloadSummary',
      'payloadSummary must be non-empty safe text.',
    );
  }
  if (
    !isRecord(event.deviceProvenance) ||
    !isSafeText(event.deviceProvenance.deviceRef, 3, P10_OFFLINE_MAX_TEXT_LENGTH)
  ) {
    pushError(
      errors,
      P10OfflineSyncErrorCode.MissingProvenance,
      'event.deviceProvenance',
      'Valid deviceProvenance.deviceRef is required.',
    );
  }

  // Nested cross-tenant ref check
  if (isRecord(event.refs)) {
    const cust = event.refs.customerRef;
    const emp = event.refs.employeeRef;
    if (
      (isRecord(cust) && cust.tenantId !== expectedTenantId) ||
      (isRecord(emp) && emp.tenantId !== expectedTenantId)
    ) {
      pushError(
        errors,
        P10OfflineSyncErrorCode.CrossTenantReference,
        'event.refs',
        'Cross-tenant customer or employee reference inside offline event.',
      );
    }
  } else {
    pushError(errors, P10OfflineSyncErrorCode.MalformedInput, 'event.refs', 'Object required.');
  }

  // Timestamps: eventOccurredAtUtc <= capturedAtUtc <= ingestedAtUtc (when present)
  if (!isValidIsoUtcTimestamp(event.eventOccurredAtUtc) || !isValidIsoUtcTimestamp(event.capturedAtUtc)) {
    pushError(
      errors,
      P10OfflineSyncErrorCode.TimestampContradiction,
      'event.eventOccurredAtUtc',
      'Valid ISO UTC eventOccurredAtUtc and capturedAtUtc are required.',
    );
  } else {
    if (event.capturedAtUtc < event.eventOccurredAtUtc) {
      pushError(
        errors,
        P10OfflineSyncErrorCode.TimestampContradiction,
        'event.capturedAtUtc',
        'capturedAtUtc cannot precede eventOccurredAtUtc.',
      );
    }
    if (event.ingestedAtUtc !== null) {
      if (!isValidIsoUtcTimestamp(event.ingestedAtUtc)) {
        pushError(
          errors,
          P10OfflineSyncErrorCode.TimestampContradiction,
          'event.ingestedAtUtc',
          'ingestedAtUtc must be null or valid ISO UTC timestamp.',
        );
      } else if (event.ingestedAtUtc < event.capturedAtUtc) {
        pushError(
          errors,
          P10OfflineSyncErrorCode.TimestampContradiction,
          'event.ingestedAtUtc',
          'ingestedAtUtc cannot precede capturedAtUtc.',
        );
      }
    }
  }

  if (
    event.preservesOriginalPayload !== true ||
    event.claimsDurableStorage !== false
  ) {
    pushError(
      errors,
      P10OfflineSyncErrorCode.AuthorityBoundaryViolation,
      'event',
      'Offline event boundary flags tampered.',
    );
  }

  const traceRes = validateP10TraceContext(event.trace);
  if (!traceRes.ok) {
    pushError(
      errors,
      P10OfflineSyncErrorCode.FoundationValidationFailed,
      'event.trace',
      traceRes.errors.map((e) => e.message).join('; '),
    );
  }

  if (
    typeof event.payloadFingerprint !== 'string' ||
    !PAYLOAD_FP_REGEX.test(event.payloadFingerprint)
  ) {
    pushError(
      errors,
      P10OfflineSyncErrorCode.PayloadFingerprintMismatch,
      'event.payloadFingerprint',
      'Invalid payloadFingerprint format.',
    );
  } else if (errors.length === 0) {
    const computed = computeOfflineEventPayloadFingerprint(event as unknown as P10OfflineFieldEvent);
    if (event.payloadFingerprint !== computed) {
      pushError(
        errors,
        P10OfflineSyncErrorCode.PayloadFingerprintMismatch,
        'event.payloadFingerprint',
        'payloadFingerprint does not match canonical event payload.',
      );
    }
  }

  return finalize(event as unknown as P10OfflineFieldEvent, errors);
}

// ---------------------------------------------------------------------------
// 2. Durable Queue Lifecycle & Bounded Retry Engine
// ---------------------------------------------------------------------------

export function transitionOfflineQueueItem(
  input: P10QueueTransitionInput,
): P10OfflineSyncResult<P10OfflineQueueItem> {
  const errors: P10OfflineSyncError[] = [];
  if (!scanHostileInput(input, 'queueInput', errors)) {
    return finalize(null as unknown as P10OfflineQueueItem, errors);
  }

  const { item, targetStatus } = input;
  if (!isPrefixedId(item.queueItemId, P10_OFFLINE_QUEUE_ITEM_ID_PREFIX)) {
    pushError(
      errors,
      P10OfflineSyncErrorCode.InvalidIdentifier,
      'queueInput.item.queueItemId',
      `queueItemId must start with '${P10_OFFLINE_QUEUE_ITEM_ID_PREFIX}'.`,
    );
  }
  const evCheck = validateOfflineFieldEvent(item.event, item.tenantId);
  if (!evCheck.ok) {
    errors.push(...evCheck.errors);
  }
  if (!VALID_QUEUE_STATUSES.has(item.status) || !VALID_QUEUE_STATUSES.has(targetStatus)) {
    pushError(
      errors,
      P10OfflineSyncErrorCode.InvalidQueueStatus,
      'queueInput.targetStatus',
      `Invalid queue status '${String(targetStatus)}'.`,
    );
  } else {
    const allowed = P10_OFFLINE_QUEUE_TRANSITIONS[item.status];
    if (!allowed.includes(targetStatus)) {
      pushError(
        errors,
        P10_OFFLINE_QUEUE_TERMINAL_STATUSES.has(item.status)
          ? P10OfflineSyncErrorCode.TerminalQueueItemLocked
          : P10OfflineSyncErrorCode.InvalidQueueTransition,
        'queueInput.targetStatus',
        `Illegal queue transition '${item.status}' -> '${targetStatus}'.`,
      );
    }
  }

  if (
    item.retry.maxAttempts < 1 ||
    item.retry.maxAttempts > P10_OFFLINE_MAX_RETRY_ATTEMPTS ||
    item.retry.attemptCount < 0 ||
    item.retry.backoffBaseMs < 0 ||
    item.retry.backoffMaxMs < item.retry.backoffBaseMs ||
    item.retry.backoffMaxMs > P10_OFFLINE_MAX_BACKOFF_MS
  ) {
    pushError(
      errors,
      P10OfflineSyncErrorCode.InvalidRetryMetadata,
      'queueInput.item.retry',
      'Invalid retry metadata bounds.',
    );
  }

  if (!isValidIsoUtcTimestamp(input.transitionedAtUtc)) {
    pushError(
      errors,
      P10OfflineSyncErrorCode.TimestampContradiction,
      'queueInput.transitionedAtUtc',
      'Valid ISO UTC transitionedAtUtc is required.',
    );
  } else if (input.transitionedAtUtc < item.lastTransitionAtUtc) {
    pushError(
      errors,
      P10OfflineSyncErrorCode.TimestampContradiction,
      'queueInput.transitionedAtUtc',
      'transitionedAtUtc cannot precede lastTransitionAtUtc.',
    );
  }

  let nextAttemptCount = item.retry.attemptCount;
  let nextRetryEligibleAtUtc = item.retry.nextRetryEligibleAtUtc;
  let lastFailureKind = item.retry.lastFailureKind;
  let lastFailureCode = item.retry.lastFailureCode;
  let lastFailureReason = item.retry.lastFailureReason;
  let requiresDeadLetter = item.retry.requiresDeadLetter;
  let requiresManualReconciliation = item.retry.requiresManualReconciliation;
  let acknowledgedAtUtc = item.acknowledgedAtUtc;

  if (targetStatus === 'SUBMITTED') {
    if (item.retry.attemptCount >= item.retry.maxAttempts) {
      pushError(
        errors,
        P10OfflineSyncErrorCode.RetryExhausted,
        'queueInput.item.retry.attemptCount',
        `Retry budget exhausted (${item.retry.attemptCount}/${item.retry.maxAttempts}); transition to TERMINAL_FAILURE required.`,
      );
    }
    nextAttemptCount += 1;
  } else if (targetStatus === 'RETRYABLE_FAILURE') {
    if (item.retry.attemptCount >= item.retry.maxAttempts) {
      pushError(
        errors,
        P10OfflineSyncErrorCode.RetryExhausted,
        'queueInput.targetStatus',
        `Cannot mark RETRYABLE_FAILURE at max attempts (${item.retry.maxAttempts}); transition to TERMINAL_FAILURE.`,
      );
    }
    if (!isSafeText(input.failureReason ?? null, 3, P10_OFFLINE_MAX_TEXT_LENGTH)) {
      pushError(
        errors,
        P10OfflineSyncErrorCode.MissingFailureDetails,
        'queueInput.failureReason',
        'RETRYABLE_FAILURE requires explicit failureReason.',
      );
    }
    if (!isValidIsoUtcTimestamp(input.nextRetryEligibleAtUtc ?? null)) {
      pushError(
        errors,
        P10OfflineSyncErrorCode.InvalidRetryMetadata,
        'queueInput.nextRetryEligibleAtUtc',
        'RETRYABLE_FAILURE requires explicit nextRetryEligibleAtUtc.',
      );
    }
    nextRetryEligibleAtUtc = input.nextRetryEligibleAtUtc ?? null;
    lastFailureKind = 'RETRYABLE';
    lastFailureCode = input.failureCode ?? null;
    lastFailureReason = input.failureReason ?? null;
  } else if (targetStatus === 'TERMINAL_FAILURE') {
    if (!isSafeText(input.failureReason ?? null, 3, P10_OFFLINE_MAX_TEXT_LENGTH)) {
      pushError(
        errors,
        P10OfflineSyncErrorCode.MissingFailureDetails,
        'queueInput.failureReason',
        'TERMINAL_FAILURE requires explicit failureReason.',
      );
    }
    nextRetryEligibleAtUtc = null;
    lastFailureKind = 'TERMINAL';
    lastFailureCode = input.failureCode ?? null;
    lastFailureReason = input.failureReason ?? null;
    requiresDeadLetter = true;
    requiresManualReconciliation = true;
  } else if (targetStatus === 'ACKNOWLEDGED') {
    nextRetryEligibleAtUtc = null;
    acknowledgedAtUtc = input.transitionedAtUtc;
  }

  const nextEvent: P10OfflineFieldEvent =
    targetStatus === 'ACKNOWLEDGED' && item.event.ingestedAtUtc === null
      ? Object.freeze({ ...item.event, ingestedAtUtc: input.transitionedAtUtc })
      : item.event;

  const updated: P10OfflineQueueItem = Object.freeze({
    ...item,
    event: nextEvent,
    status: targetStatus,
    lastTransitionAtUtc: input.transitionedAtUtc,
    acknowledgedAtUtc,
    retry: Object.freeze({
      ...item.retry,
      attemptCount: nextAttemptCount,
      nextRetryEligibleAtUtc,
      lastFailureKind,
      lastFailureCode,
      lastFailureReason,
      requiresDeadLetter,
      requiresManualReconciliation,
    }),
    preservesEventAcrossRetries: true as const,
    claimsDurableStorage: false as const,
  });

  return finalize(updated, errors);
}

// ---------------------------------------------------------------------------
// 3. Idempotent Ingestion Evaluator
// ---------------------------------------------------------------------------

export function evaluateIdempotentIngestion(
  incoming: P10OfflineFieldEvent,
  existingEvents: readonly P10OfflineFieldEvent[],
  expectedTenantId: string,
): P10OfflineSyncResult<P10IdempotentIngestionResult> {
  const errors: P10OfflineSyncError[] = [];
  const check = validateOfflineFieldEvent(incoming, expectedTenantId);
  if (!check.ok) {
    return finalize(null as unknown as P10IdempotentIngestionResult, [...check.errors]);
  }

  for (const prev of existingEvents) {
    if (prev.tenantId !== expectedTenantId) {
      pushError(
        errors,
        P10OfflineSyncErrorCode.CrossTenantReference,
        'existingEvents',
        'Cross-tenant event found in ingestion ledger.',
      );
      return finalize(null as unknown as P10IdempotentIngestionResult, errors);
    }
    if (prev.eventId === incoming.eventId) {
      if (prev.payloadFingerprint === incoming.payloadFingerprint) {
        return finalize(
          Object.freeze({
            outcome: 'EXACT_DUPLICATE_NOOP' as const,
            shouldApply: false,
            eventId: incoming.eventId,
            existingEventId: prev.eventId,
            reason: 'Exact duplicate retry detected by eventId and payloadFingerprint.',
          }),
          errors,
        );
      }
      return finalize(
        Object.freeze({
          outcome: 'CONFLICTING_PAYLOAD_REUSE' as const,
          shouldApply: false,
          eventId: incoming.eventId,
          existingEventId: prev.eventId,
          reason: 'eventId reused with a conflicting payloadFingerprint.',
        }),
        errors,
      );
    }
    if (
      incoming.refs.visitEventId !== null &&
      prev.refs.visitEventId === incoming.refs.visitEventId
    ) {
      return finalize(
        Object.freeze({
          outcome: 'DUPLICATE_VISIT_TRANSITION' as const,
          shouldApply: false,
          eventId: incoming.eventId,
          existingEventId: prev.eventId,
          reason: `visitEventId '${incoming.refs.visitEventId}' already ingested under '${prev.eventId}'.`,
        }),
        errors,
      );
    }
    if (
      incoming.eventType === 'GPS_EVIDENCE_SUBMITTED' &&
      incoming.refs.gpsEvidenceId !== null &&
      prev.eventType === 'GPS_EVIDENCE_SUBMITTED' &&
      prev.refs.gpsEvidenceId === incoming.refs.gpsEvidenceId
    ) {
      return finalize(
        Object.freeze({
          outcome: 'DUPLICATE_GPS_EVIDENCE' as const,
          shouldApply: false,
          eventId: incoming.eventId,
          existingEventId: prev.eventId,
          reason: `gpsEvidenceId '${incoming.refs.gpsEvidenceId}' already ingested under '${prev.eventId}'.`,
        }),
        errors,
      );
    }
  }

  return finalize(
    Object.freeze({
      outcome: 'ACCEPTED_NEW' as const,
      shouldApply: true,
      eventId: incoming.eventId,
      existingEventId: null,
      reason: 'New unique offline event accepted for reconciliation.',
    }),
    errors,
  );
}

// ---------------------------------------------------------------------------
// 4. Deterministic Ordering, Gap Detection & Visit Reconciliation
// ---------------------------------------------------------------------------

export function analyzeOfflineEventSequence(
  arrivalOrderEvents: readonly P10OfflineFieldEvent[],
): P10OfflineSyncResult<P10SequenceAnalysisResult> {
  const errors: P10OfflineSyncError[] = [];
  if (arrivalOrderEvents.length > P10_OFFLINE_MAX_BATCH_EVENTS) {
    pushError(
      errors,
      P10OfflineSyncErrorCode.MalformedInput,
      'events',
      `Batch exceeds max limit (${P10_OFFLINE_MAX_BATCH_EVENTS}).`,
    );
    return finalize(null as unknown as P10SequenceAnalysisResult, errors);
  }

  const outOfOrderIds: P10OfflineFieldEvent['eventId'][] = [];
  let maxSeenSeq = 0;
  for (const e of arrivalOrderEvents) {
    if (e.clientSequenceNumber < maxSeenSeq) {
      outOfOrderIds.push(e.eventId);
    } else if (e.clientSequenceNumber > maxSeenSeq) {
      maxSeenSeq = e.clientSequenceNumber;
    }
  }

  const ordered = [...arrivalOrderEvents].sort((a, b) => {
    if (a.clientSequenceNumber !== b.clientSequenceNumber) {
      return a.clientSequenceNumber - b.clientSequenceNumber;
    }
    const c1 = a.eventOccurredAtUtc.localeCompare(b.eventOccurredAtUtc);
    if (c1 !== 0) return c1;
    const c2 = a.capturedAtUtc.localeCompare(b.capturedAtUtc);
    if (c2 !== 0) return c2;
    return a.eventId.localeCompare(b.eventId);
  });

  const seqCounts = new Map<number, number>();
  for (const e of ordered) {
    seqCounts.set(e.clientSequenceNumber, (seqCounts.get(e.clientSequenceNumber) ?? 0) + 1);
  }
  const duplicateSeqs: number[] = [];
  for (const [seq, count] of seqCounts.entries()) {
    if (count > 1) duplicateSeqs.push(seq);
  }

  const missingSeqs: number[] = [];
  const presentSeqs = [...seqCounts.keys()].sort((a, b) => a - b);
  if (presentSeqs.length > 0) {
    const start = presentSeqs[0];
    const end = presentSeqs[presentSeqs.length - 1];
    for (let s = start; s <= end; s += 1) {
      if (!seqCounts.has(s)) missingSeqs.push(s);
    }
  }

  const nonMonotonicIds: P10OfflineFieldEvent['eventId'][] = [];
  for (let i = 1; i < ordered.length; i += 1) {
    if (
      ordered[i].clientSequenceNumber > ordered[i - 1].clientSequenceNumber &&
      ordered[i].eventOccurredAtUtc < ordered[i - 1].eventOccurredAtUtc
    ) {
      nonMonotonicIds.push(ordered[i].eventId);
    }
  }

  return finalize(
    Object.freeze({
      orderedEvents: Object.freeze(ordered),
      detectedOutOfOrderEventIds: Object.freeze(outOfOrderIds),
      missingSequenceNumbers: Object.freeze(missingSeqs),
      duplicateSequenceNumbers: Object.freeze(duplicateSeqs),
      nonMonotonicTimestampEventIds: Object.freeze(nonMonotonicIds),
    }),
    errors,
  );
}

export function reconcileOfflineEventWithVisit(
  event: P10OfflineFieldEvent,
  visit: P10FieldVisitRecord,
  detectedAtUtc: P10OfflineFieldEvent['capturedAtUtc'],
  conflictIdSeed = '0001',
): readonly P10SyncConflict[] {
  const conflicts: P10SyncConflict[] = [];
  const mkConflict = (
    conflictKind: P10SyncConflict['conflictKind'],
    message: string,
    suffix: string,
  ): P10SyncConflict =>
    Object.freeze({
      conflictId: asP10SyncConflictId(`${P10_SYNC_CONFLICT_ID_PREFIX}${conflictIdSeed}_${suffix}`),
      tenantId: event.tenantId,
      eventId: event.eventId,
      visitId: visit.visitId,
      conflictKind,
      resolutionStatus: 'OPEN' as const,
      autoResolved: false as const,
      detectedAtUtc,
      message,
    });

  if (
    event.tenantId !== visit.tenantId ||
    event.refs.visitId !== visit.visitId ||
    event.refs.publicationId !== visit.planRef.publicationId
  ) {
    conflicts.push(
      mkConflict(
        'INCOMPATIBLE_LIFECYCLE_TRANSITION',
        'Offline event tenant, visitId, or publicationId does not match authoritative visit.',
        'ref',
      ),
    );
    return Object.freeze(conflicts);
  }

  if (
    event.refs.visitEventId !== null &&
    visit.events.some((e) => e.eventId === event.refs.visitEventId)
  ) {
    conflicts.push(
      mkConflict(
        'DUPLICATE_VISIT_TRANSITION',
        `visitEventId '${event.refs.visitEventId}' already exists in authoritative visit history.`,
        'dup',
      ),
    );
  }

  if (
    event.expectedVisitAggregateVersion !== null &&
    event.expectedVisitAggregateVersion < visit.concurrency.aggregateVersion
  ) {
    conflicts.push(
      mkConflict(
        'STALE_VISIT_VERSION',
        `Expected visit version ${event.expectedVisitAggregateVersion} is older than authoritative version ${visit.concurrency.aggregateVersion}.`,
        'ver',
      ),
    );
  } else if (
    event.expectedVisitVersionToken !== null &&
    event.expectedVisitVersionToken !== visit.concurrency.versionToken
  ) {
    conflicts.push(
      mkConflict(
        'STALE_VISIT_VERSION',
        'Expected visit versionToken does not match authoritative visit versionToken.',
        'tok',
      ),
    );
  }

  if (
    event.eventType === 'VISIT_TRANSITION' &&
    event.refs.targetVisitStatus !== null
  ) {
    if (P10_FIELD_VISIT_TERMINAL_STATUSES.has(visit.status)) {
      conflicts.push(
        mkConflict(
          'TERMINAL_VISIT_CONFLICT',
          `Authoritative visit is already in terminal state '${visit.status}'.`,
          'term',
        ),
      );
    } else if (!P10_FIELD_VISIT_TRANSITIONS[visit.status].includes(event.refs.targetVisitStatus)) {
      conflicts.push(
        mkConflict(
          'INCOMPATIBLE_LIFECYCLE_TRANSITION',
          `Transition '${visit.status}' -> '${event.refs.targetVisitStatus}' is illegal.`,
          'tr',
        ),
      );
    }
  }

  return Object.freeze(conflicts);
}
