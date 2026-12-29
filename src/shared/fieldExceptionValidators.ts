/**
 * P10.17 — Pure, Deterministic Field Exceptions & Reconciliation Validators.
 *
 * DB-agnostic, isomorphic, non-mutating validators for field exception records,
 * lifecycle transitions, append-only version chains, duplicate/conflict detection,
 * cross-domain P10.11–P10.16 consistency checks, and controlled manual
 * reconciliation cases/proposals.
 *
 * Zero wall-clock access, random values, float string parsing, storage I/O,
 * network calls, background jobs, fraud conclusions, DOM, or Node I/O.
 * Deep-import only; `src/shared/index.ts` is intentionally NOT modified.
 */

import {
  P10_EXCEPTION_FINGERPRINT_PREFIX,
  P10_EXCEPTION_HISTORY_ENTRY_ID_PREFIX,
  P10_EXCEPTION_STATUSES_REQUIRING_REASON,
  P10_FIELD_EXCEPTION_CATEGORIES,
  P10_FIELD_EXCEPTION_CONTRACT_VERSION,
  P10_FIELD_EXCEPTION_DETECTION_SOURCES,
  P10_FIELD_EXCEPTION_ID_PREFIX,
  P10_FIELD_EXCEPTION_MAX_EVIDENCE_REFS,
  P10_FIELD_EXCEPTION_MAX_HISTORY_ENTRIES,
  P10_FIELD_EXCEPTION_MAX_TEXT_LENGTH,
  P10_FIELD_EXCEPTION_SEVERITIES,
  P10_FIELD_EXCEPTION_STATUSES,
  P10_FIELD_EXCEPTION_TRANSITIONS,
  P10_FIELD_EXCEPTION_VERSION_ID_PREFIX,
  P10_PLANNED_VS_ACTUAL_BASES,
  P10_RECONCILIATION_CASE_ID_PREFIX,
  P10_RECONCILIATION_PROPOSAL_ID_PREFIX,
  P10_RECONCILIATION_PROPOSAL_STATUSES,
  P10_RECONCILIATION_TRANSITIONS,
  P10FieldExceptionErrorCode,
  asP10ExceptionFingerprint,
  type P10CreateFieldExceptionInput,
  type P10ExceptionDuplicateCheckResult,
  type P10ExceptionFingerprint,
  type P10ExceptionHistoryEntry,
  type P10FieldExceptionError,
  type P10FieldExceptionRecord,
  type P10FieldExceptionResult,
  type P10FieldExceptionSourceRefs,
  type P10ReconciliationCase,
  type P10ReconciliationProposal,
  type P10ReconciliationProposalStatus,
  type P10TransitionFieldExceptionInput,
} from './fieldExceptionContracts.ts';
import {
  validateP10TenantContext,
  validateP10TraceContext,
} from './fieldSalesFoundationValidators.ts';
import type { P10ConcurrencyMetadata, P10IsoUtcTimestamp, P10TraceContext } from './fieldSalesFoundationContracts.ts';
import type { P10FieldVisitRecord } from './fieldVisitContracts.ts';
import type { P10GpsEvidenceRecord } from './gpsEvidenceContracts.ts';
import { FORBIDDEN_PROTOTYPE_KEYS } from './inventoryEvidenceContracts.ts';
import type { P10OfflineFieldEvent } from './offlineSyncContracts.ts';
import type { P10PublishedPlanRecord } from './publishedBeatPlanContracts.ts';
import type { P10RouteIntelligenceRequest } from './routeIntelligenceContracts.ts';
import { ActorKind, type ActorId, type TenantId } from './security.ts';
import { isValidIsoUtcTimestamp } from './vanSalesValidators.ts';

const MAX_SCAN_DEPTH = 14;
const MAX_SCAN_NODES = 12_000;
const CONTROL_CHAR_REGEX = /[\u0000-\u001f\u007f]/;
const SAFE_ID_BODY_REGEX = /^[A-Za-z0-9._-]{3,120}$/;
const SAFE_ACTOR_REGEX = /^[A-Za-z0-9._:-]{3,128}$/;
const FP_REGEX = /^fxfp_[a-f0-9]{16}$/;
const VERSION_TOKEN_REGEX = /^v[1-9]\d*:[a-f0-9]{8,64}$/;

const VALID_CATEGORIES: ReadonlySet<string> = new Set(P10_FIELD_EXCEPTION_CATEGORIES);
const VALID_SEVERITIES: ReadonlySet<string> = new Set(P10_FIELD_EXCEPTION_SEVERITIES);
const VALID_SOURCES: ReadonlySet<string> = new Set(P10_FIELD_EXCEPTION_DETECTION_SOURCES);
const VALID_STATUSES: ReadonlySet<string> = new Set(P10_FIELD_EXCEPTION_STATUSES);
const VALID_BASES: ReadonlySet<string> = new Set(P10_PLANNED_VS_ACTUAL_BASES);
const VALID_PROP_STATUSES: ReadonlySet<string> = new Set(P10_RECONCILIATION_PROPOSAL_STATUSES);

function pushError(
  errors: P10FieldExceptionError[],
  code: P10FieldExceptionErrorCode,
  path: string,
  message: string,
): void {
  errors.push({ code, path, message });
}

function finalize<T>(value: T, errors: P10FieldExceptionError[]): P10FieldExceptionResult<T> {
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
  errors: P10FieldExceptionError[],
): boolean {
  let nodeCount = 0;
  const inStack = new WeakSet<object>();
  let ok = true;

  function visit(node: unknown, path: string, depth: number): void {
    if (!ok) return;
    if (depth > MAX_SCAN_DEPTH) {
      pushError(errors, P10FieldExceptionErrorCode.HostileInput, path, 'Max scan depth exceeded.');
      ok = false;
      return;
    }
    if (typeof node === 'symbol' || typeof node === 'function') {
      pushError(
        errors,
        P10FieldExceptionErrorCode.HostileInput,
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
        P10FieldExceptionErrorCode.HostileInput,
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
        P10FieldExceptionErrorCode.HostileInput,
        path,
        'Max scan node count exceeded.',
      );
      ok = false;
      return;
    }
    inStack.add(node);

    if (Object.getOwnPropertySymbols(node).length > 0) {
      pushError(
        errors,
        P10FieldExceptionErrorCode.HostileInput,
        path,
        'Symbol keys are forbidden.',
      );
      ok = false;
      return;
    }

    for (const key of Object.getOwnPropertyNames(node)) {
      if (FORBIDDEN_PROTOTYPE_KEYS.has(key)) {
        pushError(
          errors,
          P10FieldExceptionErrorCode.HostileInput,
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
          P10FieldExceptionErrorCode.HostileInput,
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

/** Pure isomorphic dual-lane 32-bit FNV-1a hex digest (no Node runtime APIs). */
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

export function computeFieldExceptionFingerprint(
  input: Pick<
    P10FieldExceptionRecord,
    'tenantId' | 'category' | 'detectionSource' | 'detectedAtUtc' | 'refs'
  >,
): P10ExceptionFingerprint {
  const sortedEvidence = [...input.refs.sourceEvidenceRefs].sort();
  const canonical = [
    P10_FIELD_EXCEPTION_CONTRACT_VERSION,
    input.tenantId,
    input.category,
    input.detectionSource,
    input.detectedAtUtc,
    input.refs.publicationId ?? 'null',
    input.refs.publicationVersionId ?? 'null',
    input.refs.stopId ?? 'null',
    input.refs.visitId ?? 'null',
    input.refs.gpsEvidenceId ?? 'null',
    input.refs.offlineEventId ?? 'null',
    input.refs.syncConflictId ?? 'null',
    input.refs.routeRequestId ?? 'null',
    input.refs.customerRef?.customerId ?? 'null',
    input.refs.employeeRef?.actorId ?? 'null',
    input.refs.plannedVsActualBasis,
    sortedEvidence.join(','),
  ].join('||');
  return asP10ExceptionFingerprint(`${P10_EXCEPTION_FINGERPRINT_PREFIX}${fnv1aHex64(canonical)}`);
}

function validateSourceRefs(
  refs: unknown,
  expectedTenantId: string,
  path: string,
  errors: P10FieldExceptionError[],
): refs is P10FieldExceptionSourceRefs {
  if (!isRecord(refs)) {
    pushError(errors, P10FieldExceptionErrorCode.MalformedInput, path, 'refs object required.');
    return false;
  }
  if (
    refs.p5CustomerIdentityAuthoritative !== true ||
    refs.p6P8P9TransactionsAuthoritative !== true
  ) {
    pushError(
      errors,
      P10FieldExceptionErrorCode.AuthorityBoundaryViolation,
      path,
      'P5 customer identity and P6/P8/P9 transaction authority flags must be true.',
    );
  }
  if (
    typeof refs.plannedVsActualBasis !== 'string' ||
    !VALID_BASES.has(refs.plannedVsActualBasis)
  ) {
    pushError(
      errors,
      P10FieldExceptionErrorCode.UnsupportedFactAssertion,
      `${path}.plannedVsActualBasis`,
      `Invalid plannedVsActualBasis '${String(refs.plannedVsActualBasis)}'.`,
    );
  }
  if (
    !Array.isArray(refs.sourceEvidenceRefs) ||
    refs.sourceEvidenceRefs.length === 0 ||
    refs.sourceEvidenceRefs.length > P10_FIELD_EXCEPTION_MAX_EVIDENCE_REFS ||
    refs.sourceEvidenceRefs.some((r) => !isSafeText(r, 2, 160))
  ) {
    pushError(
      errors,
      P10FieldExceptionErrorCode.UnsupportedFactAssertion,
      `${path}.sourceEvidenceRefs`,
      'At least one valid sourceEvidenceRef is required so exceptions cannot assert unsupported facts.',
    );
  }
  if (
    (refs.plannedVsActualBasis === 'ACTUAL_VISIT_EVIDENCE' ||
      refs.plannedVsActualBasis === 'BOTH_PLANNED_AND_ACTUAL') &&
    (typeof refs.visitId !== 'string' || refs.visitId.length === 0)
  ) {
    pushError(
      errors,
      P10FieldExceptionErrorCode.UnsupportedFactAssertion,
      `${path}.visitId`,
      'ACTUAL_VISIT_EVIDENCE basis requires an explicit visitId reference.',
    );
  }
  if (isRecord(refs.customerRef) && refs.customerRef.tenantId !== expectedTenantId) {
    pushError(
      errors,
      P10FieldExceptionErrorCode.CrossTenantReference,
      `${path}.customerRef.tenantId`,
      'Cross-tenant customer reference inside exception.',
    );
  }
  if (isRecord(refs.employeeRef) && refs.employeeRef.tenantId !== expectedTenantId) {
    pushError(
      errors,
      P10FieldExceptionErrorCode.CrossTenantReference,
      `${path}.employeeRef.tenantId`,
      'Cross-tenant employee reference inside exception.',
    );
  }
  return true;
}

// ---------------------------------------------------------------------------
// 1. Create & Validate Field Exception Record
// ---------------------------------------------------------------------------

export function createFieldExceptionRecord(
  input: P10CreateFieldExceptionInput,
): P10FieldExceptionResult<P10FieldExceptionRecord> {
  const errors: P10FieldExceptionError[] = [];
  if (!scanHostileInput(input, 'input', errors)) {
    return finalize(null as unknown as P10FieldExceptionRecord, errors);
  }
  if (!isPrefixedId(input.exceptionId, P10_FIELD_EXCEPTION_ID_PREFIX)) {
    pushError(
      errors,
      P10FieldExceptionErrorCode.InvalidIdentifier,
      'input.exceptionId',
      `exceptionId must start with '${P10_FIELD_EXCEPTION_ID_PREFIX}'.`,
    );
  }
  if (!isPrefixedId(input.exceptionVersionId, P10_FIELD_EXCEPTION_VERSION_ID_PREFIX)) {
    pushError(
      errors,
      P10FieldExceptionErrorCode.InvalidIdentifier,
      'input.exceptionVersionId',
      `exceptionVersionId must start with '${P10_FIELD_EXCEPTION_VERSION_ID_PREFIX}'.`,
    );
  }
  if (!isPrefixedId(input.initialHistoryEntryId, P10_EXCEPTION_HISTORY_ENTRY_ID_PREFIX)) {
    pushError(
      errors,
      P10FieldExceptionErrorCode.InvalidIdentifier,
      'input.initialHistoryEntryId',
      `initialHistoryEntryId must start with '${P10_EXCEPTION_HISTORY_ENTRY_ID_PREFIX}'.`,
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
      P10FieldExceptionErrorCode.FoundationValidationFailed,
      'input.tenantId',
      tRes.errors.map((e) => e.message).join('; '),
    );
  }
  if (!VALID_CATEGORIES.has(input.category)) {
    pushError(
      errors,
      P10FieldExceptionErrorCode.InvalidCategory,
      'input.category',
      `Unsupported exception category '${String(input.category)}'.`,
    );
  }
  if (
    input.category === 'OTHER_OPERATIONAL_EXCEPTION' &&
    !isSafeText(input.otherClassificationNote ?? null, 3, P10_FIELD_EXCEPTION_MAX_TEXT_LENGTH)
  ) {
    pushError(
      errors,
      P10FieldExceptionErrorCode.MissingClassificationNote,
      'input.otherClassificationNote',
      'OTHER_OPERATIONAL_EXCEPTION requires explicit otherClassificationNote.',
    );
  }
  if (!VALID_SEVERITIES.has(input.severity)) {
    pushError(
      errors,
      P10FieldExceptionErrorCode.InvalidSeverity,
      'input.severity',
      `Unsupported severity '${String(input.severity)}'.`,
    );
  }
  if (!VALID_SOURCES.has(input.detectionSource)) {
    pushError(
      errors,
      P10FieldExceptionErrorCode.InvalidDetectionSource,
      'input.detectionSource',
      `Unsupported detectionSource '${String(input.detectionSource)}'.`,
    );
  }
  if (!isSafeText(input.summary, 3, P10_FIELD_EXCEPTION_MAX_TEXT_LENGTH)) {
    pushError(
      errors,
      P10FieldExceptionErrorCode.MalformedInput,
      'input.summary',
      'Non-empty safe summary is required.',
    );
  }
  if (!isSafeText(input.sourceRef, 2, 160)) {
    pushError(
      errors,
      P10FieldExceptionErrorCode.MissingProvenance,
      'input.sourceRef',
      'Valid sourceRef is required.',
    );
  }
  if (input.actorKind === ActorKind.AiAgent) {
    pushError(
      errors,
      P10FieldExceptionErrorCode.AiActorForbidden,
      'input.actorKind',
      'AI agents cannot create authoritative field exception records.',
    );
  }
  if (!SAFE_ACTOR_REGEX.test(String(input.actorId))) {
    pushError(
      errors,
      P10FieldExceptionErrorCode.MissingProvenance,
      'input.actorId',
      'Invalid actorId.',
    );
  }
  if (
    !isValidIsoUtcTimestamp(input.detectedAtUtc) ||
    !isValidIsoUtcTimestamp(input.recordedAtUtc)
  ) {
    pushError(
      errors,
      P10FieldExceptionErrorCode.TimestampContradiction,
      'input.detectedAtUtc',
      'Valid ISO UTC detectedAtUtc and recordedAtUtc are required.',
    );
  } else if (input.recordedAtUtc < input.detectedAtUtc) {
    pushError(
      errors,
      P10FieldExceptionErrorCode.TimestampContradiction,
      'input.recordedAtUtc',
      'recordedAtUtc cannot precede detectedAtUtc.',
    );
  }
  if (
    !isRecord(input.concurrency) ||
    input.concurrency.aggregateVersion !== 1 ||
    !VERSION_TOKEN_REGEX.test(String(input.concurrency.versionToken))
  ) {
    pushError(
      errors,
      P10FieldExceptionErrorCode.StaleConcurrency,
      'input.concurrency',
      'Initial exception record requires aggregateVersion === 1 and valid hex versionToken.',
    );
  }

  validateSourceRefs(input.refs, input.tenantId, 'input.refs', errors);

  const traceRes = validateP10TraceContext(input.trace);
  if (!traceRes.ok) {
    pushError(
      errors,
      P10FieldExceptionErrorCode.FoundationValidationFailed,
      'input.trace',
      traceRes.errors.map((e) => e.message).join('; '),
    );
  }

  if (errors.length > 0) {
    return finalize(null as unknown as P10FieldExceptionRecord, errors);
  }

  const fingerprint = computeFieldExceptionFingerprint({
    tenantId: input.tenantId,
    category: input.category,
    detectionSource: input.detectionSource,
    detectedAtUtc: input.detectedAtUtc,
    refs: input.refs,
  });

  const initialEntry: P10ExceptionHistoryEntry = Object.freeze({
    historyEntryId: input.initialHistoryEntryId,
    exceptionId: input.exceptionId,
    exceptionVersionId: input.exceptionVersionId,
    tenantId: input.tenantId,
    eventKind: 'EXCEPTION_CREATED' as const,
    previousStatus: null,
    nextStatus: 'OPEN' as const,
    reasonCode: null,
    reason: null,
    sourceRef: input.sourceRef,
    recordedAtUtc: input.recordedAtUtc,
    actorId: input.actorId,
    actorKind: input.actorKind,
    preservesOriginalFacts: true as const,
  });

  const record: P10FieldExceptionRecord = Object.freeze({
    contractVersion: P10_FIELD_EXCEPTION_CONTRACT_VERSION,
    exceptionId: input.exceptionId,
    exceptionVersionId: input.exceptionVersionId,
    supersedesExceptionVersionId: null,
    tenantId: input.tenantId,
    tenantSource: input.tenantSource,
    category: input.category,
    otherClassificationNote: input.otherClassificationNote ?? null,
    severity: input.severity,
    detectionSource: input.detectionSource,
    status: 'OPEN' as const,
    summary: input.summary,
    fingerprint,
    refs: Object.freeze({
      ...input.refs,
      sourceEvidenceRefs: Object.freeze([...input.refs.sourceEvidenceRefs]),
    }),
    detectedAtUtc: input.detectedAtUtc,
    recordedAtUtc: input.recordedAtUtc,
    closedAtUtc: null,
    concludesFraudOrMisconduct: false as const,
    autoResolved: false as const,
    assertsUnsupportedFacts: false as const,
    preservesAppendOnlyHistory: true as const,
    history: Object.freeze([initialEntry]),
    concurrency: Object.freeze({ ...input.concurrency }),
    trace: Object.freeze({ ...input.trace }),
  });

  return finalize(record, errors);
}

export function validateFieldExceptionRecord(
  record: unknown,
  expectedTenantId: string,
): P10FieldExceptionResult<P10FieldExceptionRecord> {
  const errors: P10FieldExceptionError[] = [];
  if (!scanHostileInput(record, 'exception', errors)) {
    return finalize(null as unknown as P10FieldExceptionRecord, errors);
  }
  if (!isRecord(record)) {
    pushError(errors, P10FieldExceptionErrorCode.MalformedInput, 'exception', 'Object required.');
    return finalize(null as unknown as P10FieldExceptionRecord, errors);
  }
  if (record.contractVersion !== P10_FIELD_EXCEPTION_CONTRACT_VERSION) {
    pushError(
      errors,
      P10FieldExceptionErrorCode.UnsupportedContractVersion,
      'exception.contractVersion',
      `contractVersion must equal '${P10_FIELD_EXCEPTION_CONTRACT_VERSION}'.`,
    );
  }
  if (!isPrefixedId(record.exceptionId, P10_FIELD_EXCEPTION_ID_PREFIX)) {
    pushError(
      errors,
      P10FieldExceptionErrorCode.InvalidIdentifier,
      'exception.exceptionId',
      `exceptionId must start with '${P10_FIELD_EXCEPTION_ID_PREFIX}'.`,
    );
  }
  if (!isPrefixedId(record.exceptionVersionId, P10_FIELD_EXCEPTION_VERSION_ID_PREFIX)) {
    pushError(
      errors,
      P10FieldExceptionErrorCode.InvalidIdentifier,
      'exception.exceptionVersionId',
      `exceptionVersionId must start with '${P10_FIELD_EXCEPTION_VERSION_ID_PREFIX}'.`,
    );
  }
  if (record.tenantId !== expectedTenantId) {
    pushError(
      errors,
      P10FieldExceptionErrorCode.CrossTenantReference,
      'exception.tenantId',
      'Cross-tenant field exception rejected.',
    );
  }
  if (typeof record.category !== 'string' || !VALID_CATEGORIES.has(record.category)) {
    pushError(
      errors,
      P10FieldExceptionErrorCode.InvalidCategory,
      'exception.category',
      `Invalid category '${String(record.category)}'.`,
    );
  }
  if (typeof record.severity !== 'string' || !VALID_SEVERITIES.has(record.severity)) {
    pushError(
      errors,
      P10FieldExceptionErrorCode.InvalidSeverity,
      'exception.severity',
      `Invalid severity '${String(record.severity)}'.`,
    );
  }
  if (typeof record.detectionSource !== 'string' || !VALID_SOURCES.has(record.detectionSource)) {
    pushError(
      errors,
      P10FieldExceptionErrorCode.InvalidDetectionSource,
      'exception.detectionSource',
      `Invalid detectionSource '${String(record.detectionSource)}'.`,
    );
  }
  if (typeof record.status !== 'string' || !VALID_STATUSES.has(record.status)) {
    pushError(
      errors,
      P10FieldExceptionErrorCode.InvalidStatus,
      'exception.status',
      `Invalid status '${String(record.status)}'.`,
    );
  }
  if (
    record.concludesFraudOrMisconduct !== false ||
    record.autoResolved !== false ||
    record.assertsUnsupportedFacts !== false ||
    record.preservesAppendOnlyHistory !== true
  ) {
    pushError(
      errors,
      P10FieldExceptionErrorCode.AuthorityBoundaryViolation,
      'exception',
      'Field exception boundary flags tampered.',
    );
  }
  if (
    !Array.isArray(record.history) ||
    record.history.length === 0 ||
    record.history.length > P10_FIELD_EXCEPTION_MAX_HISTORY_ENTRIES
  ) {
    pushError(
      errors,
      P10FieldExceptionErrorCode.MissingProvenance,
      'exception.history',
      'Non-empty append-only history is required.',
    );
  }
  if (
    !isValidIsoUtcTimestamp(record.detectedAtUtc) ||
    !isValidIsoUtcTimestamp(record.recordedAtUtc) ||
    record.recordedAtUtc < record.detectedAtUtc
  ) {
    pushError(
      errors,
      P10FieldExceptionErrorCode.TimestampContradiction,
      'exception.detectedAtUtc',
      'Invalid or contradictory exception timestamps.',
    );
  }

  validateSourceRefs(record.refs, expectedTenantId, 'exception.refs', errors);

  const traceRes = validateP10TraceContext(record.trace);
  if (!traceRes.ok) {
    pushError(
      errors,
      P10FieldExceptionErrorCode.FoundationValidationFailed,
      'exception.trace',
      traceRes.errors.map((e) => e.message).join('; '),
    );
  }

  if (typeof record.fingerprint !== 'string' || !FP_REGEX.test(record.fingerprint)) {
    pushError(
      errors,
      P10FieldExceptionErrorCode.FingerprintMismatch,
      'exception.fingerprint',
      'Invalid fingerprint format.',
    );
  } else if (errors.length === 0) {
    const computed = computeFieldExceptionFingerprint(
      record as unknown as P10FieldExceptionRecord,
    );
    if (record.fingerprint !== computed) {
      pushError(
        errors,
        P10FieldExceptionErrorCode.FingerprintMismatch,
        'exception.fingerprint',
        'fingerprint does not match canonical exception facts.',
      );
    }
  }

  return finalize(record as unknown as P10FieldExceptionRecord, errors);
}

// ---------------------------------------------------------------------------
// 2. Lifecycle Transition & Append-Only Version Chain Validation
// ---------------------------------------------------------------------------

export function transitionFieldException(
  input: P10TransitionFieldExceptionInput,
): P10FieldExceptionResult<P10FieldExceptionRecord> {
  const errors: P10FieldExceptionError[] = [];
  if (!scanHostileInput(input, 'transition', errors)) {
    return finalize(null as unknown as P10FieldExceptionRecord, errors);
  }

  const prevCheck = validateFieldExceptionRecord(input.exception, input.exception.tenantId);
  if (!prevCheck.ok) {
    return finalize(null as unknown as P10FieldExceptionRecord, [...prevCheck.errors]);
  }
  const ex = prevCheck.value;

  if (!isPrefixedId(input.newExceptionVersionId, P10_FIELD_EXCEPTION_VERSION_ID_PREFIX)) {
    pushError(
      errors,
      P10FieldExceptionErrorCode.InvalidIdentifier,
      'transition.newExceptionVersionId',
      'Invalid newExceptionVersionId.',
    );
  } else if (input.newExceptionVersionId === ex.exceptionVersionId) {
    pushError(
      errors,
      P10FieldExceptionErrorCode.HistoricalMutationForbidden,
      'transition.newExceptionVersionId',
      'Transition must produce a new exceptionVersionId.',
    );
  }
  if (!isPrefixedId(input.historyEntryId, P10_EXCEPTION_HISTORY_ENTRY_ID_PREFIX)) {
    pushError(
      errors,
      P10FieldExceptionErrorCode.InvalidIdentifier,
      'transition.historyEntryId',
      'Invalid historyEntryId.',
    );
  }
  if (input.actorKind === ActorKind.AiAgent) {
    pushError(
      errors,
      P10FieldExceptionErrorCode.AiActorForbidden,
      'transition.actorKind',
      'AI agents cannot transition or close field exceptions.',
    );
  }
  if (!SAFE_ACTOR_REGEX.test(String(input.actorId))) {
    pushError(
      errors,
      P10FieldExceptionErrorCode.MissingProvenance,
      'transition.actorId',
      'Invalid actorId.',
    );
  }
  if (
    input.expectedAggregateVersion !== ex.concurrency.aggregateVersion ||
    input.expectedVersionToken !== ex.concurrency.versionToken
  ) {
    pushError(
      errors,
      P10FieldExceptionErrorCode.StaleConcurrency,
      'transition.expectedAggregateVersion',
      'Stale aggregateVersion or versionToken.',
    );
  }
  if (!VERSION_TOKEN_REGEX.test(String(input.newVersionToken))) {
    pushError(
      errors,
      P10FieldExceptionErrorCode.StaleConcurrency,
      'transition.newVersionToken',
      'Malformed newVersionToken.',
    );
  }
  if (!VALID_STATUSES.has(input.targetStatus)) {
    pushError(
      errors,
      P10FieldExceptionErrorCode.InvalidStatus,
      'transition.targetStatus',
      `Invalid targetStatus '${String(input.targetStatus)}'.`,
    );
  } else if (!P10_FIELD_EXCEPTION_TRANSITIONS[ex.status].includes(input.targetStatus)) {
    pushError(
      errors,
      P10FieldExceptionErrorCode.InvalidTransition,
      'transition.targetStatus',
      `Illegal exception transition '${ex.status}' -> '${input.targetStatus}'.`,
    );
  }
  if (
    P10_EXCEPTION_STATUSES_REQUIRING_REASON.has(input.targetStatus) &&
    !isSafeText(input.reason ?? null, 3, P10_FIELD_EXCEPTION_MAX_TEXT_LENGTH)
  ) {
    pushError(
      errors,
      P10FieldExceptionErrorCode.MissingReason,
      'transition.reason',
      `Status '${input.targetStatus}' requires an explicit reason.`,
    );
  }
  if (!isSafeText(input.sourceRef, 2, 160)) {
    pushError(
      errors,
      P10FieldExceptionErrorCode.MissingProvenance,
      'transition.sourceRef',
      'Valid sourceRef is required.',
    );
  }
  if (!isValidIsoUtcTimestamp(input.recordedAtUtc)) {
    pushError(
      errors,
      P10FieldExceptionErrorCode.TimestampContradiction,
      'transition.recordedAtUtc',
      'Valid ISO UTC recordedAtUtc is required.',
    );
  } else if (input.recordedAtUtc < ex.concurrency.updatedAtUtc) {
    pushError(
      errors,
      P10FieldExceptionErrorCode.TimestampContradiction,
      'transition.recordedAtUtc',
      'recordedAtUtc cannot precede previous update timestamp.',
    );
  }

  if (errors.length > 0) {
    return finalize(null as unknown as P10FieldExceptionRecord, errors);
  }

  const nextEntry: P10ExceptionHistoryEntry = Object.freeze({
    historyEntryId: input.historyEntryId,
    exceptionId: ex.exceptionId,
    exceptionVersionId: input.newExceptionVersionId,
    tenantId: ex.tenantId,
    eventKind: 'STATUS_TRANSITION' as const,
    previousStatus: ex.status,
    nextStatus: input.targetStatus,
    reasonCode: input.reasonCode,
    reason: input.reason,
    sourceRef: input.sourceRef,
    recordedAtUtc: input.recordedAtUtc,
    actorId: input.actorId,
    actorKind: input.actorKind,
    preservesOriginalFacts: true as const,
  });

  const closedAtUtc =
    input.targetStatus === 'RESOLVED' || input.targetStatus === 'REJECTED'
      ? input.recordedAtUtc
      : input.targetStatus === 'REOPENED'
        ? null
        : ex.closedAtUtc;

  const updated: P10FieldExceptionRecord = Object.freeze({
    ...ex,
    exceptionVersionId: input.newExceptionVersionId,
    supersedesExceptionVersionId: ex.exceptionVersionId,
    status: input.targetStatus,
    closedAtUtc,
    history: Object.freeze([...ex.history, nextEntry]),
    concurrency: Object.freeze({
      ...ex.concurrency,
      aggregateVersion: ex.concurrency.aggregateVersion + 1,
      versionToken: input.newVersionToken,
      updatedAtUtc: input.recordedAtUtc,
      updatedByActorId: input.actorId,
      actorKind: input.actorKind,
    }),
  });

  return finalize(updated, errors);
}

export function validateFieldExceptionVersionChain(
  chain: readonly P10FieldExceptionRecord[],
  expectedTenantId: string,
): P10FieldExceptionResult<readonly P10FieldExceptionRecord[]> {
  const errors: P10FieldExceptionError[] = [];
  if (chain.length === 0) {
    pushError(
      errors,
      P10FieldExceptionErrorCode.MalformedInput,
      'chain',
      'Non-empty version chain required.',
    );
    return finalize(chain, errors);
  }

  for (let i = 0; i < chain.length; i += 1) {
    const cur = chain[i];
    const check = validateFieldExceptionRecord(cur, expectedTenantId);
    if (!check.ok) {
      errors.push(...check.errors);
      continue;
    }
    if (i === 0) continue;
    const prev = chain[i - 1];
    if (
      cur.exceptionId !== prev.exceptionId ||
      cur.supersedesExceptionVersionId !== prev.exceptionVersionId ||
      cur.concurrency.aggregateVersion !== prev.concurrency.aggregateVersion + 1
    ) {
      pushError(
        errors,
        P10FieldExceptionErrorCode.StaleConcurrency,
        `chain[${i}]`,
        'Broken version lineage or non-contiguous aggregateVersion.',
      );
    }
    if (
      cur.category !== prev.category ||
      cur.detectionSource !== prev.detectionSource ||
      cur.detectedAtUtc !== prev.detectedAtUtc ||
      cur.fingerprint !== prev.fingerprint
    ) {
      pushError(
        errors,
        P10FieldExceptionErrorCode.HistoricalMutationForbidden,
        `chain[${i}]`,
        'Historical exception facts (category, detectionSource, detectedAtUtc, fingerprint) cannot be rewritten.',
      );
    }
    if (cur.history.length <= prev.history.length) {
      pushError(
        errors,
        P10FieldExceptionErrorCode.HistoricalMutationForbidden,
        `chain[${i}].history`,
        'History must be strictly append-only across versions.',
      );
    } else {
      for (let h = 0; h < prev.history.length; h += 1) {
        if (
          cur.history[h].historyEntryId !== prev.history[h].historyEntryId ||
          cur.history[h].nextStatus !== prev.history[h].nextStatus ||
          cur.history[h].recordedAtUtc !== prev.history[h].recordedAtUtc
        ) {
          pushError(
            errors,
            P10FieldExceptionErrorCode.HistoricalMutationForbidden,
            `chain[${i}].history[${h}]`,
            'Prior append-only history entry was altered.',
          );
          break;
        }
      }
    }
  }

  return finalize(chain, errors);
}

// ---------------------------------------------------------------------------
// 3. Duplicate & Conflicting Evidence Detection
// ---------------------------------------------------------------------------

export function checkExceptionDuplicateOrConflict(
  incoming: P10FieldExceptionRecord,
  existing: readonly P10FieldExceptionRecord[],
  expectedTenantId: string,
): P10FieldExceptionResult<P10ExceptionDuplicateCheckResult> {
  const errors: P10FieldExceptionError[] = [];
  const check = validateFieldExceptionRecord(incoming, expectedTenantId);
  if (!check.ok) {
    return finalize(null as unknown as P10ExceptionDuplicateCheckResult, [...check.errors]);
  }

  for (const prev of existing) {
    if (prev.tenantId !== expectedTenantId) {
      pushError(
        errors,
        P10FieldExceptionErrorCode.CrossTenantReference,
        'existing',
        'Cross-tenant exception found in duplicate-check ledger.',
      );
      return finalize(null as unknown as P10ExceptionDuplicateCheckResult, errors);
    }
    if (prev.fingerprint === incoming.fingerprint) {
      if (
        (incoming.refs.offlineEventId !== null &&
          prev.refs.offlineEventId === incoming.refs.offlineEventId) ||
        prev.trace.correlationId === incoming.trace.correlationId
      ) {
        return finalize(
          Object.freeze({
            outcome: 'OFFLINE_RETRY_CORRELATED' as const,
            matchedExceptionId: prev.exceptionId,
            reason: `Offline retry correlated to existing exception '${prev.exceptionId}'.`,
          }),
          errors,
        );
      }
      return finalize(
        Object.freeze({
          outcome: 'EXACT_DUPLICATE_FINGERPRINT' as const,
          matchedExceptionId: prev.exceptionId,
          reason: `Duplicate exception fingerprint matches '${prev.exceptionId}'.`,
        }),
        errors,
      );
    }
    const sameSubject =
      incoming.category === prev.category &&
      incoming.refs.visitId !== null &&
      prev.refs.visitId === incoming.refs.visitId;
    if (sameSubject) {
      return finalize(
        Object.freeze({
          outcome: 'CONFLICTING_EVIDENCE_SAME_SUBJECT' as const,
          matchedExceptionId: prev.exceptionId,
          reason: `Conflicting exception evidence reported for same visit '${incoming.refs.visitId}' and category '${incoming.category}'.`,
        }),
        errors,
      );
    }
  }

  return finalize(
    Object.freeze({
      outcome: 'UNIQUE' as const,
      matchedExceptionId: null,
      reason: 'No duplicate or conflicting exception detected.',
    }),
    errors,
  );
}

// ---------------------------------------------------------------------------
// 4. Cross-Domain Consistency Validator (P10.11–P10.16)
// ---------------------------------------------------------------------------

export interface P10ExceptionCrossDomainContext {
  readonly publication?: P10PublishedPlanRecord;
  readonly visit?: P10FieldVisitRecord;
  readonly gpsEvidence?: P10GpsEvidenceRecord;
  readonly offlineEvent?: P10OfflineFieldEvent;
  readonly routeRequest?: P10RouteIntelligenceRequest;
}

export function validateExceptionCrossDomainConsistency(
  exception: P10FieldExceptionRecord,
  context: P10ExceptionCrossDomainContext,
): P10FieldExceptionResult<true> {
  const errors: P10FieldExceptionError[] = [];
  const check = validateFieldExceptionRecord(exception, exception.tenantId);
  if (!check.ok) {
    return finalize(true, [...check.errors]);
  }
  const { refs } = exception;

  if (context.publication) {
    if (context.publication.tenantId !== exception.tenantId) {
      pushError(
        errors,
        P10FieldExceptionErrorCode.CrossTenantReference,
        'context.publication.tenantId',
        'Cross-tenant publication reference.',
      );
    } else if (
      (refs.publicationId !== null && refs.publicationId !== context.publication.publicationId) ||
      (refs.publicationVersionId !== null &&
        refs.publicationVersionId !== context.publication.publicationVersionId)
    ) {
      pushError(
        errors,
        P10FieldExceptionErrorCode.CrossDomainMismatch,
        'refs.publicationId',
        'Exception publication reference does not match supplied P10.12 publication.',
      );
    }
  }

  if (context.visit) {
    if (context.visit.tenantId !== exception.tenantId) {
      pushError(
        errors,
        P10FieldExceptionErrorCode.CrossTenantReference,
        'context.visit.tenantId',
        'Cross-tenant visit reference.',
      );
    } else {
      if (refs.visitId !== null && refs.visitId !== context.visit.visitId) {
        pushError(
          errors,
          P10FieldExceptionErrorCode.CrossDomainMismatch,
          'refs.visitId',
          'Exception visitId does not match supplied P10.13 visit.',
        );
      }
      if (
        exception.category === 'MISSED_PLANNED_STOP' &&
        context.visit.status === 'COMPLETED'
      ) {
        pushError(
          errors,
          P10FieldExceptionErrorCode.UnsupportedFactAssertion,
          'exception.category',
          'Cannot assert MISSED_PLANNED_STOP against a COMPLETED authoritative field visit.',
        );
      }
    }
  }

  if (context.gpsEvidence) {
    if (context.gpsEvidence.tenantId !== exception.tenantId) {
      pushError(
        errors,
        P10FieldExceptionErrorCode.CrossTenantReference,
        'context.gpsEvidence.tenantId',
        'Cross-tenant GPS evidence reference.',
      );
    } else if (
      refs.gpsEvidenceId !== null &&
      refs.gpsEvidenceId !== context.gpsEvidence.evidenceId
    ) {
      pushError(
        errors,
        P10FieldExceptionErrorCode.CrossDomainMismatch,
        'refs.gpsEvidenceId',
        'Exception gpsEvidenceId does not match supplied P10.14 GPS evidence.',
      );
    }
  }

  if (context.offlineEvent) {
    if (context.offlineEvent.tenantId !== exception.tenantId) {
      pushError(
        errors,
        P10FieldExceptionErrorCode.CrossTenantReference,
        'context.offlineEvent.tenantId',
        'Cross-tenant offline event reference.',
      );
    } else if (
      refs.offlineEventId !== null &&
      refs.offlineEventId !== context.offlineEvent.eventId
    ) {
      pushError(
        errors,
        P10FieldExceptionErrorCode.CrossDomainMismatch,
        'refs.offlineEventId',
        'Exception offlineEventId does not match supplied P10.15 offline event.',
      );
    }
  }

  if (context.routeRequest) {
    if (context.routeRequest.tenantId !== exception.tenantId) {
      pushError(
        errors,
        P10FieldExceptionErrorCode.CrossTenantReference,
        'context.routeRequest.tenantId',
        'Cross-tenant route request reference.',
      );
    } else if (
      refs.routeRequestId !== null &&
      refs.routeRequestId !== context.routeRequest.requestId
    ) {
      pushError(
        errors,
        P10FieldExceptionErrorCode.CrossDomainMismatch,
        'refs.routeRequestId',
        'Exception routeRequestId does not match supplied P10.16 route request.',
      );
    }
  }

  return finalize(true, errors);
}

// ---------------------------------------------------------------------------
// 5. Controlled Reconciliation Case & Proposal Workflow
// ---------------------------------------------------------------------------

export interface P10CreateReconciliationCaseInput {
  readonly caseId: P10ReconciliationCase['caseId'];
  readonly exception: P10FieldExceptionRecord;
  readonly originalFactSummary: string;
  readonly conflictingEvidenceRefs: readonly string[];
  readonly createdAtUtc: P10IsoUtcTimestamp;
  readonly concurrency: P10ConcurrencyMetadata;
  readonly trace: P10TraceContext;
}

export function createReconciliationCase(
  input: P10CreateReconciliationCaseInput,
): P10FieldExceptionResult<P10ReconciliationCase> {
  const errors: P10FieldExceptionError[] = [];
  if (!isPrefixedId(input.caseId, P10_RECONCILIATION_CASE_ID_PREFIX)) {
    pushError(
      errors,
      P10FieldExceptionErrorCode.InvalidIdentifier,
      'case.caseId',
      `caseId must start with '${P10_RECONCILIATION_CASE_ID_PREFIX}'.`,
    );
  }
  const exCheck = validateFieldExceptionRecord(input.exception, input.exception.tenantId);
  if (!exCheck.ok) {
    errors.push(...exCheck.errors);
  }
  if (!isSafeText(input.originalFactSummary, 3, P10_FIELD_EXCEPTION_MAX_TEXT_LENGTH)) {
    pushError(
      errors,
      P10FieldExceptionErrorCode.MalformedInput,
      'case.originalFactSummary',
      'originalFactSummary required to preserve original facts.',
    );
  }
  if (!isValidIsoUtcTimestamp(input.createdAtUtc)) {
    pushError(
      errors,
      P10FieldExceptionErrorCode.TimestampContradiction,
      'case.createdAtUtc',
      'Valid ISO UTC createdAtUtc required.',
    );
  }
  if (errors.length > 0) {
    return finalize(null as unknown as P10ReconciliationCase, errors);
  }
  return finalize(
    Object.freeze({
      contractVersion: P10_FIELD_EXCEPTION_CONTRACT_VERSION,
      caseId: input.caseId,
      tenantId: input.exception.tenantId,
      exceptionId: input.exception.exceptionId,
      originalFactSummary: input.originalFactSummary,
      conflictingEvidenceRefs: Object.freeze([...input.conflictingEvidenceRefs]),
      sourceRefs: input.exception.refs,
      proposals: Object.freeze([]),
      activeProposalId: null,
      preservesOriginalFacts: true as const,
      preservesConflictingEvidence: true as const,
      autoResolved: false as const,
      autoOverwritesAuthoritativeRecords: false as const,
      createdAtUtc: input.createdAtUtc,
      updatedAtUtc: input.createdAtUtc,
      concurrency: Object.freeze({ ...input.concurrency }),
      trace: Object.freeze({ ...input.trace }),
    }),
    errors,
  );
}

export interface P10TransitionReconciliationProposalInput {
  readonly proposal: P10ReconciliationProposal;
  readonly targetStatus: P10ReconciliationProposalStatus;
  readonly expectedTenantId: TenantId;
  readonly updatedAtUtc: P10IsoUtcTimestamp;
  readonly manualResolutionRef?: string | null;
  readonly reason: string | null;
  readonly actorId: ActorId;
  readonly actorKind: ActorKind;
}

export function transitionReconciliationProposal(
  input: P10TransitionReconciliationProposalInput,
): P10FieldExceptionResult<P10ReconciliationProposal> {
  const errors: P10FieldExceptionError[] = [];
  const { proposal, targetStatus } = input;

  if (!isPrefixedId(proposal.proposalId, P10_RECONCILIATION_PROPOSAL_ID_PREFIX)) {
    pushError(
      errors,
      P10FieldExceptionErrorCode.InvalidIdentifier,
      'proposal.proposalId',
      `proposalId must start with '${P10_RECONCILIATION_PROPOSAL_ID_PREFIX}'.`,
    );
  }
  if (proposal.tenantId !== input.expectedTenantId) {
    pushError(
      errors,
      P10FieldExceptionErrorCode.CrossTenantReference,
      'proposal.tenantId',
      'Cross-tenant reconciliation proposal rejected.',
    );
  }
  if (
    proposal.preservesOriginalFacts !== true ||
    proposal.preservesConflictingEvidence !== true ||
    proposal.autoOverwritesAuthoritativeRecords !== false ||
    proposal.concludesFraudOrMisconduct !== false
  ) {
    pushError(
      errors,
      P10FieldExceptionErrorCode.AuthorityBoundaryViolation,
      'proposal',
      'Reconciliation proposal boundary flags tampered.',
    );
  }
  if (
    !Array.isArray(proposal.supportingEvidenceRefs) ||
    proposal.supportingEvidenceRefs.length === 0
  ) {
    pushError(
      errors,
      P10FieldExceptionErrorCode.UnsupportedFactAssertion,
      'proposal.supportingEvidenceRefs',
      'At least one supportingEvidenceRef is required.',
    );
  }
  if (
    !VALID_PROP_STATUSES.has(proposal.status) ||
    !VALID_PROP_STATUSES.has(targetStatus) ||
    !P10_RECONCILIATION_TRANSITIONS[proposal.status].includes(targetStatus)
  ) {
    pushError(
      errors,
      P10FieldExceptionErrorCode.InvalidReconciliationTransition,
      'proposal.targetStatus',
      `Illegal reconciliation proposal transition '${proposal.status}' -> '${targetStatus}'.`,
    );
  }
  if (input.actorKind === ActorKind.AiAgent) {
    pushError(
      errors,
      P10FieldExceptionErrorCode.AiActorForbidden,
      'proposal.actorKind',
      'AI agents cannot validate, accept, or reject reconciliation proposals.',
    );
  }
  if (
    targetStatus === 'ACCEPTED' &&
    !isSafeText(input.manualResolutionRef ?? proposal.manualResolutionRef, 3, 160)
  ) {
    pushError(
      errors,
      P10FieldExceptionErrorCode.MissingManualResolutionRef,
      'proposal.manualResolutionRef',
      'ACCEPTED reconciliation proposal requires an explicit manualResolutionRef.',
    );
  }
  if (targetStatus === 'REJECTED' && !isSafeText(input.reason ?? null, 3, P10_FIELD_EXCEPTION_MAX_TEXT_LENGTH)) {
    pushError(
      errors,
      P10FieldExceptionErrorCode.MissingReason,
      'proposal.reason',
      'REJECTED reconciliation proposal requires an explicit reason.',
    );
  }
  if (!isValidIsoUtcTimestamp(input.updatedAtUtc) || input.updatedAtUtc < proposal.updatedAtUtc) {
    pushError(
      errors,
      P10FieldExceptionErrorCode.TimestampContradiction,
      'proposal.updatedAtUtc',
      'updatedAtUtc must be a valid ISO UTC timestamp >= prior updatedAtUtc.',
    );
  }

  if (errors.length > 0) {
    return finalize(null as unknown as P10ReconciliationProposal, errors);
  }

  return finalize(
    Object.freeze({
      ...proposal,
      status: targetStatus,
      manualResolutionRef: input.manualResolutionRef ?? proposal.manualResolutionRef,
      updatedAtUtc: input.updatedAtUtc,
      actorId: input.actorId,
      actorKind: input.actorKind,
      reason: input.reason ?? proposal.reason,
    }),
    errors,
  );
}
