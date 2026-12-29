/**
 * P10.12 — Pure, Deterministic Published Plans & Controlled Amendments Validators.
 *
 * DB-agnostic, isomorphic, non-mutating publication and amendment engine
 * layered on P10.01–P10.11.
 * Zero `Date.now`, `new Date`, `Math.random`, `parseFloat`, GPS, field visit
 * execution, offline sync, route optimization, DOM, or Node I/O.
 * Deep-import only; `src/shared/index.ts` is intentionally NOT modified.
 */

import { validateBeatCustomerMembershipRecord } from './beatCustomerMembershipValidators.ts';
import type { P10EffectiveDateWindow, P10IsoDate } from './beatRecurrenceContracts.ts';
import { isoDateToDayNumber } from './beatRecurrenceValidators.ts';
import {
  P10_MAX_DAILY_PLAN_STOPS,
  P10_MAX_STOP_SERVICE_MINUTES,
  asP10SourceFingerprint,
  type P10DailyBeatStop,
  type P10SourceFingerprint,
} from './dailyBeatPlanContracts.ts';
import { validateDailyBeatPlanRecord } from './dailyBeatPlanValidators.ts';
import {
  asP10BeatStopId,
  type P10BeatStopId,
} from './fieldSalesFoundationContracts.ts';
import {
  validateP10ConcurrencyMetadata,
  validateP10TenantContext,
  validateP10TraceContext,
} from './fieldSalesFoundationValidators.ts';
import { FORBIDDEN_PROTOTYPE_KEYS } from './inventoryEvidenceContracts.ts';
import {
  P10_MAX_AMENDMENT_REASON_CODE_LENGTH,
  P10_MAX_AMENDMENT_TEXT_LENGTH,
  P10_PLAN_AMENDMENT_STATUSES,
  P10_PLAN_AMENDMENT_TYPES,
  P10_PLAN_AMENDMENT_ID_PREFIX,
  P10_PUBLICATION_HISTORY_ENTRY_ID_PREFIX,
  P10_PUBLISHED_PLAN_CONTRACT_VERSION,
  P10_PUBLISHED_PLAN_ID_PREFIX,
  P10_PUBLISHED_PLAN_STATUSES,
  P10_PUBLISHED_PLAN_TERMINAL_STATUSES,
  P10_PUBLISHED_PLAN_TRANSITIONS,
  P10_PUBLISHED_PLAN_VERSION_ID_PREFIX,
  P10_STATUSES_REQUIRING_REASON,
  P10PublishedPlanErrorCode,
  type P10AmendmentConflict,
  type P10ApplyAmendmentInput,
  type P10ApplyAmendmentOutput,
  type P10PlanAmendmentRecord,
  type P10PlanAmendmentStateSnapshot,
  type P10PublicationHistoryEntry,
  type P10PublishDailyPlanInput,
  type P10PublishedPlanError,
  type P10PublishedPlanRecord,
  type P10PublishedPlanResult,
  type P10PublishedPlanTransitionInput,
} from './publishedBeatPlanContracts.ts';
import { ActorKind } from './security.ts';
import { isValidIsoDateOnly, isValidIsoUtcTimestamp } from './vanSalesValidators.ts';
import {
  asP10WorkforceAssignmentId,
  type P10WorkforceWorkloadEstimate,
} from './workforceCapacityContracts.ts';
import {
  evaluateWorkforceCapacityAllocation,
  validateWorkforceAssignmentRecord,
  validateWorkforceAvailabilitySet,
} from './workforceCapacityValidators.ts';

const MAX_SCAN_DEPTH = 14;
const MAX_SCAN_NODES = 12_000;
const CONTROL_CHAR_REGEX = /[\u0000-\u001f\u007f]/;
const SAFE_ID_BODY_REGEX = /^[A-Za-z0-9._-]{3,120}$/;
const SAFE_ACTOR_REGEX = /^[A-Za-z0-9._:-]{3,128}$/;
const SAFE_REASON_CODE_REGEX = /^[A-Z0-9_]{2,64}$/;
const VERSION_TOKEN_REGEX = /^v[1-9][0-9]*(?::[a-f0-9]{8,64})?$/;
const FINGERPRINT_REGEX = /^sfp_[a-f0-9]{16}$/;

const VALID_STATUSES: ReadonlySet<string> = new Set(P10_PUBLISHED_PLAN_STATUSES);
const VALID_AMENDMENT_STATUSES: ReadonlySet<string> = new Set(P10_PLAN_AMENDMENT_STATUSES);
const VALID_AMENDMENT_TYPES: ReadonlySet<string> = new Set(P10_PLAN_AMENDMENT_TYPES);

function pushError(
  errors: P10PublishedPlanError[],
  code: P10PublishedPlanErrorCode,
  path: string,
  message: string,
): void {
  errors.push({ code, path, message });
}

function finalize<T>(value: T, errors: P10PublishedPlanError[]): P10PublishedPlanResult<T> {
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

function dateWithinWindow(dayNum: number, win: P10EffectiveDateWindow): boolean {
  const s = isoDateToDayNumber(win.startDate);
  if (s === null || dayNum < s) return false;
  if (win.endDate === null) return true;
  const e = isoDateToDayNumber(win.endDate);
  if (e === null) return false;
  return win.endBoundaryMode === 'INCLUSIVE' ? dayNum <= e : dayNum < e;
}

function scanHostileInput(
  root: unknown,
  rootPath: string,
  errors: P10PublishedPlanError[],
): boolean {
  let nodeCount = 0;
  const inStack = new WeakSet<object>();
  let ok = true;

  function visit(node: unknown, path: string, depth: number): void {
    if (!ok) return;
    if (depth > MAX_SCAN_DEPTH) {
      pushError(errors, P10PublishedPlanErrorCode.HostileInput, path, 'Max scan depth exceeded.');
      ok = false;
      return;
    }
    if (typeof node === 'symbol' || typeof node === 'function') {
      pushError(
        errors,
        P10PublishedPlanErrorCode.HostileInput,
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
        P10PublishedPlanErrorCode.HostileInput,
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
        P10PublishedPlanErrorCode.HostileInput,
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
        P10PublishedPlanErrorCode.HostileInput,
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
          P10PublishedPlanErrorCode.HostileInput,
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
          P10PublishedPlanErrorCode.HostileInput,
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

/** Pure isomorphic dual-lane 32-bit FNV-1a hex fingerprint (no Node `crypto`). */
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

function sortStopsDeterministically(stops: readonly P10DailyBeatStop[]): readonly P10DailyBeatStop[] {
  return Object.freeze(
    [...stops].sort((a, b) => {
      const aSeq = a.sequenceMode === 'SEQUENCED' && a.sequencePosition !== null;
      const bSeq = b.sequenceMode === 'SEQUENCED' && b.sequencePosition !== null;
      if (aSeq && !bSeq) return -1;
      if (!aSeq && bSeq) return 1;
      if (aSeq && bSeq && a.sequencePosition !== b.sequencePosition) {
        return (a.sequencePosition as number) - (b.sequencePosition as number);
      }
      const cc = a.customerRef.customerId.localeCompare(b.customerRef.customerId);
      if (cc !== 0) return cc;
      return a.membershipId.localeCompare(b.membershipId);
    }),
  );
}

export function computePublishedPlanFingerprint(
  tenantId: string,
  planningDate: string,
  originalSourceFingerprint: P10SourceFingerprint,
  employeeActorId: string,
  workforceAssignmentVersionId: string,
  stops: readonly P10DailyBeatStop[],
): P10SourceFingerprint {
  const stopSummary = [...stops]
    .sort((a, b) => a.membershipId.localeCompare(b.membershipId))
    .map(
      (s) =>
        `${s.membershipId}:${s.membershipVersionId}:${s.sequenceMode}:${s.sequencePosition ?? 'none'}:${s.plannedServiceMinutes ?? 'null'}`,
    )
    .join('|');
  const canonical = [
    P10_PUBLISHED_PLAN_CONTRACT_VERSION,
    tenantId,
    planningDate,
    originalSourceFingerprint,
    employeeActorId,
    workforceAssignmentVersionId,
    stopSummary,
  ].join('||');
  return asP10SourceFingerprint(`sfp_${fnv1aHex64(canonical)}`);
}

function makeStateSnapshot(
  pub: Pick<
    P10PublishedPlanRecord,
    | 'tenantId'
    | 'planningDate'
    | 'originalSourceFingerprint'
    | 'employeeRef'
    | 'sourceRefs'
    | 'stops'
    | 'totalPlannedStops'
    | 'totalEstimatedMinutes'
    | 'availableWorkingMinutes'
    | 'currentFingerprint'
  >,
): P10PlanAmendmentStateSnapshot {
  return Object.freeze({
    employeeRef: pub.employeeRef,
    workforceAssignmentId: pub.sourceRefs.workforceAssignmentId,
    workforceAssignmentVersionId: pub.sourceRefs.workforceAssignmentVersionId,
    workforceVersionToken: pub.sourceRefs.workforceVersionToken,
    stops: Object.freeze([...pub.stops]),
    totalPlannedStops: pub.totalPlannedStops,
    totalEstimatedMinutes: pub.totalEstimatedMinutes,
    availableWorkingMinutes: pub.availableWorkingMinutes,
    fingerprint: pub.currentFingerprint,
  });
}

// ---------------------------------------------------------------------------
// 1. Publish Validated P10.11 Daily Plan
// ---------------------------------------------------------------------------

export function publishDailyBeatPlan(
  input: P10PublishDailyPlanInput,
): P10PublishedPlanResult<P10PublishedPlanRecord> {
  const errors: P10PublishedPlanError[] = [];
  if (!scanHostileInput(input, 'publishInput', errors)) {
    return finalize(null as unknown as P10PublishedPlanRecord, errors);
  }

  if (!isPrefixedId(input.publicationId, P10_PUBLISHED_PLAN_ID_PREFIX)) {
    pushError(
      errors,
      P10PublishedPlanErrorCode.InvalidIdentifier,
      'publishInput.publicationId',
      `publicationId must start with '${P10_PUBLISHED_PLAN_ID_PREFIX}'.`,
    );
  }
  if (!isPrefixedId(input.publicationVersionId, P10_PUBLISHED_PLAN_VERSION_ID_PREFIX)) {
    pushError(
      errors,
      P10PublishedPlanErrorCode.InvalidIdentifier,
      'publishInput.publicationVersionId',
      `publicationVersionId must start with '${P10_PUBLISHED_PLAN_VERSION_ID_PREFIX}'.`,
    );
  }
  if (!isPrefixedId(input.historyEntryId, P10_PUBLICATION_HISTORY_ENTRY_ID_PREFIX)) {
    pushError(
      errors,
      P10PublishedPlanErrorCode.InvalidIdentifier,
      'publishInput.historyEntryId',
      `historyEntryId must start with '${P10_PUBLICATION_HISTORY_ENTRY_ID_PREFIX}'.`,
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
      P10PublishedPlanErrorCode.FoundationValidationFailed,
      'publishInput.tenantId',
      tRes.errors.map((e) => e.message).join('; '),
    );
  }

  if (input.actorKind === ActorKind.AiAgent) {
    pushError(
      errors,
      P10PublishedPlanErrorCode.AiActorForbidden,
      'publishInput.actorKind',
      'AI agents cannot publish daily Beat plans.',
    );
  }
  if (
    !isValidIsoUtcTimestamp(input.publishedAtUtc) ||
    !SAFE_ACTOR_REGEX.test(input.publishedByActorId) ||
    !isSafeText(input.provenanceSourceRef, 3, P10_MAX_AMENDMENT_TEXT_LENGTH)
  ) {
    pushError(
      errors,
      P10PublishedPlanErrorCode.MissingProvenance,
      'publishInput',
      'Explicit publishedAtUtc, publishedByActorId, and provenanceSourceRef are required.',
    );
  }

  // Validate P10.11 daily plan
  const planCheck = validateDailyBeatPlanRecord(input.plan, input.tenantId);
  if (!planCheck.ok) {
    const hasCross = planCheck.errors.some((e) => e.code === 'P10DP_CROSS_TENANT_REFERENCE');
    pushError(
      errors,
      hasCross
        ? P10PublishedPlanErrorCode.CrossTenantReference
        : P10PublishedPlanErrorCode.PlanNotValidated,
      'publishInput.plan',
      planCheck.errors.map((e) => e.message).join('; '),
    );
  } else {
    if (input.plan.status !== 'VALIDATED') {
      pushError(
        errors,
        P10PublishedPlanErrorCode.PlanNotValidated,
        'publishInput.plan.status',
        `Only VALIDATED P10.11 daily plans can be published (received '${input.plan.status}').`,
      );
    }
    if (input.plan.sourceFingerprint !== input.currentSourceFingerprint) {
      pushError(
        errors,
        P10PublishedPlanErrorCode.StaleSourceVersion,
        'publishInput.currentSourceFingerprint',
        'Source fingerprint changed since plan validation; re-validate before publishing.',
      );
    }
    if (
      isValidIsoUtcTimestamp(input.publishedAtUtc) &&
      input.publishedAtUtc < input.plan.createdAtUtc
    ) {
      pushError(
        errors,
        P10PublishedPlanErrorCode.RetroactiveAmendmentForbidden,
        'publishInput.publishedAtUtc',
        'publishedAtUtc cannot precede the daily plan createdAtUtc.',
      );
    }
  }

  const concRes = validateP10ConcurrencyMetadata(input.concurrency);
  if (!concRes.ok) {
    const hasAi = concRes.errors.some((e) => e.code === 'P10_AI_ACTOR_FORBIDDEN');
    pushError(
      errors,
      hasAi ? P10PublishedPlanErrorCode.AiActorForbidden : P10PublishedPlanErrorCode.VersionConflict,
      'publishInput.concurrency',
      concRes.errors.map((e) => e.message).join('; '),
    );
  }
  if (input.trace !== null) {
    const traceRes = validateP10TraceContext(input.trace);
    if (!traceRes.ok) {
      pushError(
        errors,
        P10PublishedPlanErrorCode.FoundationValidationFailed,
        'publishInput.trace',
        traceRes.errors.map((e) => e.message).join('; '),
      );
    }
  }

  const initialHistoryEntry: P10PublicationHistoryEntry = Object.freeze({
    entryId: input.historyEntryId,
    publicationId: input.publicationId,
    publicationVersionId: input.publicationVersionId,
    tenantId: input.tenantId,
    eventKind: 'PLAN_PUBLISHED' as const,
    previousStatus: null,
    nextStatus: 'PUBLISHED' as const,
    amendmentId: null,
    reasonCode: 'INITIAL_PUBLICATION',
    reason: null,
    sourceRef: input.provenanceSourceRef,
    recordedAtUtc: input.publishedAtUtc,
    recordedByActorId: input.publishedByActorId,
    actorKind: input.actorKind,
    impliesActualVisitExecuted: false as const,
    impliesCompletedService: false as const,
  });

  const sortedStops = sortStopsDeterministically(input.plan.stops);
  const currentFingerprint = computePublishedPlanFingerprint(
    input.tenantId,
    input.plan.planningDate,
    input.plan.sourceFingerprint,
    input.plan.employeeRef.actorId,
    input.plan.sourceRefs.workforceAssignmentVersionId,
    sortedStops,
  );

  const published: P10PublishedPlanRecord = Object.freeze({
    contractVersion: P10_PUBLISHED_PLAN_CONTRACT_VERSION,
    publicationId: input.publicationId,
    publicationVersionId: input.publicationVersionId,
    supersedesPublicationVersionId: null,
    tenantId: input.tenantId,
    tenantSource: input.tenantSource,
    planId: input.plan.planId,
    originalPlanVersionId: input.plan.planVersionId,
    planningDate: input.plan.planningDate,
    timezone: input.plan.timezone,
    employeeRef: input.plan.employeeRef,
    sourceRefs: input.plan.sourceRefs,
    originalSourceFingerprint: input.plan.sourceFingerprint,
    currentFingerprint,
    status: 'PUBLISHED' as const,
    stops: sortedStops,
    totalPlannedStops: sortedStops.length,
    totalEstimatedMinutes: input.plan.totalEstimatedMinutes,
    availableWorkingMinutes: input.plan.availableWorkingMinutes,
    publishedAtUtc: input.publishedAtUtc,
    publishedByActorId: input.publishedByActorId,
    lifecycleChangedAtUtc: input.publishedAtUtc,
    lifecycleChangedByActorId: input.publishedByActorId,
    lifecycleReason: null,
    actorKind: input.actorKind,
    provenanceSourceRef: input.provenanceSourceRef,
    appliedAmendmentIds: Object.freeze([]),
    history: Object.freeze([initialHistoryEntry]),
    concurrency: input.concurrency,
    trace: input.trace,
    impliesActualVisitExecuted: false as const,
    impliesCompletedService: false as const,
    preservesOriginalPublication: true as const,
    preservesPublicationHistory: true as const,
  });

  return finalize(published, errors);
}

// ---------------------------------------------------------------------------
// 2. Publication Record & Set Validators
// ---------------------------------------------------------------------------

export function validatePublishedPlanRecord(
  record: unknown,
  expectedTenantId: string,
): P10PublishedPlanResult<P10PublishedPlanRecord> {
  const errors: P10PublishedPlanError[] = [];
  if (!scanHostileInput(record, 'publication', errors)) {
    return finalize(null as unknown as P10PublishedPlanRecord, errors);
  }
  if (!isRecord(record)) {
    pushError(errors, P10PublishedPlanErrorCode.MalformedInput, 'publication', 'Object required.');
    return finalize(null as unknown as P10PublishedPlanRecord, errors);
  }
  if (record.contractVersion !== P10_PUBLISHED_PLAN_CONTRACT_VERSION) {
    pushError(
      errors,
      P10PublishedPlanErrorCode.UnsupportedContractVersion,
      'publication.contractVersion',
      `contractVersion must equal '${P10_PUBLISHED_PLAN_CONTRACT_VERSION}'.`,
    );
  }
  if (record.tenantId !== expectedTenantId) {
    pushError(
      errors,
      P10PublishedPlanErrorCode.CrossTenantReference,
      'publication.tenantId',
      'Cross-tenant published plan rejected.',
    );
  }
  if (!isPrefixedId(record.publicationId, P10_PUBLISHED_PLAN_ID_PREFIX)) {
    pushError(
      errors,
      P10PublishedPlanErrorCode.InvalidIdentifier,
      'publication.publicationId',
      'Invalid publicationId.',
    );
  }
  if (!isPrefixedId(record.publicationVersionId, P10_PUBLISHED_PLAN_VERSION_ID_PREFIX)) {
    pushError(
      errors,
      P10PublishedPlanErrorCode.InvalidIdentifier,
      'publication.publicationVersionId',
      'Invalid publicationVersionId.',
    );
  }
  if (typeof record.status !== 'string' || !VALID_STATUSES.has(record.status)) {
    pushError(
      errors,
      P10PublishedPlanErrorCode.InvalidLifecycleStatus,
      'publication.status',
      'Invalid published plan status.',
    );
  }
  if (
    typeof record.originalSourceFingerprint !== 'string' ||
    !FINGERPRINT_REGEX.test(record.originalSourceFingerprint) ||
    typeof record.currentFingerprint !== 'string' ||
    !FINGERPRINT_REGEX.test(record.currentFingerprint)
  ) {
    pushError(
      errors,
      P10PublishedPlanErrorCode.StaleSourceVersion,
      'publication.originalSourceFingerprint',
      'Invalid publication fingerprint format.',
    );
  }
  if (
    record.impliesActualVisitExecuted !== false ||
    record.impliesCompletedService !== false ||
    record.preservesOriginalPublication !== true ||
    record.preservesPublicationHistory !== true
  ) {
    pushError(
      errors,
      P10PublishedPlanErrorCode.AuthorityBoundaryViolation,
      'publication',
      'Publication boundary flags tampered.',
    );
  }
  if (!Array.isArray(record.history) || record.history.length === 0) {
    pushError(
      errors,
      P10PublishedPlanErrorCode.MissingProvenance,
      'publication.history',
      'Publication must retain non-empty append-only history.',
    );
  }
  if (!Array.isArray(record.stops) || record.stops.length === 0) {
    pushError(
      errors,
      P10PublishedPlanErrorCode.InvalidStopChange,
      'publication.stops',
      'Published plan must retain at least one planned stop.',
    );
  }

  return finalize(record as unknown as P10PublishedPlanRecord, errors);
}

export function validatePublishedPlanSet(
  publications: readonly P10PublishedPlanRecord[],
  expectedTenantId: string,
): P10PublishedPlanResult<readonly P10PublishedPlanRecord[]> {
  const errors: P10PublishedPlanError[] = [];
  const seenVersionIds = new Set<string>();
  const seenPlanKeys = new Set<string>();

  for (let i = 0; i < publications.length; i += 1) {
    const p = publications[i];
    const check = validatePublishedPlanRecord(p, expectedTenantId);
    if (!check.ok) {
      errors.push(...check.errors);
      continue;
    }
    if (seenVersionIds.has(p.publicationVersionId)) {
      pushError(
        errors,
        P10PublishedPlanErrorCode.DuplicatePublication,
        `publications[${i}].publicationVersionId`,
        `Duplicate publicationVersionId '${p.publicationVersionId}'.`,
      );
    } else {
      seenVersionIds.add(p.publicationVersionId);
    }
    const planKey = `${p.tenantId}:${p.planningDate}:${p.sourceRefs.beatId}:${p.sourceRefs.beatVersionId}:${p.originalPlanVersionId}`;
    if (seenPlanKeys.has(planKey) && p.supersedesPublicationVersionId === null) {
      pushError(
        errors,
        P10PublishedPlanErrorCode.DuplicatePublication,
        `publications[${i}]`,
        `Duplicate initial publication for plan version '${p.originalPlanVersionId}'.`,
      );
    } else {
      seenPlanKeys.add(planKey);
    }
  }

  return finalize(publications, errors);
}

// ---------------------------------------------------------------------------
// 3. Deterministic Lifecycle Transition (Preserves History & Original Record)
// ---------------------------------------------------------------------------

export function transitionPublishedPlanLifecycle(
  input: P10PublishedPlanTransitionInput,
): P10PublishedPlanResult<P10PublishedPlanRecord> {
  const errors: P10PublishedPlanError[] = [];
  if (!scanHostileInput(input, 'transitionInput', errors)) {
    return finalize(null as unknown as P10PublishedPlanRecord, errors);
  }

  const { publication } = input;
  const recCheck = validatePublishedPlanRecord(publication, publication.tenantId);
  if (!recCheck.ok) {
    errors.push(...recCheck.errors);
    return finalize(null as unknown as P10PublishedPlanRecord, errors);
  }

  if (input.actorKind === ActorKind.AiAgent) {
    pushError(
      errors,
      P10PublishedPlanErrorCode.AiActorForbidden,
      'transitionInput.actorKind',
      'AI agents cannot transition published plan lifecycle states.',
    );
  }
  if (!isPrefixedId(input.newPublicationVersionId, P10_PUBLISHED_PLAN_VERSION_ID_PREFIX)) {
    pushError(
      errors,
      P10PublishedPlanErrorCode.InvalidIdentifier,
      'transitionInput.newPublicationVersionId',
      'Invalid newPublicationVersionId.',
    );
  } else if (input.newPublicationVersionId === publication.publicationVersionId) {
    pushError(
      errors,
      P10PublishedPlanErrorCode.VersionConflict,
      'transitionInput.newPublicationVersionId',
      'Transition must produce a new publicationVersionId.',
    );
  }
  if (!isPrefixedId(input.historyEntryId, P10_PUBLICATION_HISTORY_ENTRY_ID_PREFIX)) {
    pushError(
      errors,
      P10PublishedPlanErrorCode.InvalidIdentifier,
      'transitionInput.historyEntryId',
      'Invalid historyEntryId.',
    );
  }
  if (
    input.expectedAggregateVersion !== publication.concurrency.aggregateVersion ||
    input.expectedVersionToken !== publication.concurrency.versionToken
  ) {
    pushError(
      errors,
      P10PublishedPlanErrorCode.StaleConcurrency,
      'transitionInput.expectedVersionToken',
      'Stale publication version or concurrency token.',
    );
  }
  if (!VERSION_TOKEN_REGEX.test(input.newVersionToken) || input.newVersionToken === publication.concurrency.versionToken) {
    pushError(
      errors,
      P10PublishedPlanErrorCode.VersionConflict,
      'transitionInput.newVersionToken',
      'newVersionToken must be valid and distinct from current versionToken.',
    );
  }
  if (!VALID_STATUSES.has(input.targetStatus)) {
    pushError(
      errors,
      P10PublishedPlanErrorCode.InvalidLifecycleStatus,
      'transitionInput.targetStatus',
      `Invalid target status '${String(input.targetStatus)}'.`,
    );
  } else {
    const allowed = P10_PUBLISHED_PLAN_TRANSITIONS[publication.status];
    if (!allowed.includes(input.targetStatus)) {
      pushError(
        errors,
        P10_PUBLISHED_PLAN_TRANSITIONS[publication.status].length === 0
          ? P10PublishedPlanErrorCode.TerminalPublicationLocked
          : P10PublishedPlanErrorCode.InvalidLifecycleTransition,
        'transitionInput.targetStatus',
        `Illegal lifecycle transition '${publication.status}' -> '${input.targetStatus}'.`,
      );
    }
  }
  if (
    P10_STATUSES_REQUIRING_REASON.has(input.targetStatus) &&
    !isSafeText(input.reason, 3, P10_MAX_AMENDMENT_TEXT_LENGTH)
  ) {
    pushError(
      errors,
      P10PublishedPlanErrorCode.MissingLifecycleReason,
      'transitionInput.reason',
      `Transition to '${input.targetStatus}' requires an explicit reason.`,
    );
  }
  if (
    input.reasonCode !== null &&
    !SAFE_REASON_CODE_REGEX.test(input.reasonCode)
  ) {
    pushError(
      errors,
      P10PublishedPlanErrorCode.MissingProvenance,
      'transitionInput.reasonCode',
      'reasonCode must be uppercase alphanumeric with underscores.',
    );
  }
  if (
    !isValidIsoUtcTimestamp(input.transitionedAtUtc) ||
    !SAFE_ACTOR_REGEX.test(input.transitionedByActorId) ||
    !isSafeText(input.sourceRef, 3, P10_MAX_AMENDMENT_TEXT_LENGTH)
  ) {
    pushError(
      errors,
      P10PublishedPlanErrorCode.MissingProvenance,
      'transitionInput',
      'Explicit transitionedAtUtc, transitionedByActorId, and sourceRef are required.',
    );
  } else if (input.transitionedAtUtc < publication.lifecycleChangedAtUtc) {
    pushError(
      errors,
      P10PublishedPlanErrorCode.RetroactiveAmendmentForbidden,
      'transitionInput.transitionedAtUtc',
      'Lifecycle transition timestamp cannot precede prior lifecycleChangedAtUtc.',
    );
  }

  const entry: P10PublicationHistoryEntry = Object.freeze({
    entryId: input.historyEntryId,
    publicationId: publication.publicationId,
    publicationVersionId: input.newPublicationVersionId,
    tenantId: publication.tenantId,
    eventKind: 'LIFECYCLE_TRANSITION' as const,
    previousStatus: publication.status,
    nextStatus: input.targetStatus,
    amendmentId: null,
    reasonCode: input.reasonCode,
    reason: input.reason,
    sourceRef: input.sourceRef,
    recordedAtUtc: input.transitionedAtUtc,
    recordedByActorId: input.transitionedByActorId,
    actorKind: input.actorKind,
    impliesActualVisitExecuted: false as const,
    impliesCompletedService: false as const,
  });

  const updated: P10PublishedPlanRecord = Object.freeze({
    ...publication,
    publicationVersionId: input.newPublicationVersionId,
    supersedesPublicationVersionId: publication.publicationVersionId,
    status: input.targetStatus,
    lifecycleChangedAtUtc: input.transitionedAtUtc,
    lifecycleChangedByActorId: input.transitionedByActorId,
    lifecycleReason: input.reason,
    history: Object.freeze([...publication.history, entry]),
    concurrency: Object.freeze({
      ...publication.concurrency,
      aggregateVersion: publication.concurrency.aggregateVersion + 1,
      versionToken: input.newVersionToken,
      updatedAtUtc: input.transitionedAtUtc,
      updatedByActorId: input.transitionedByActorId,
      actorKind: input.actorKind,
    }),
  });

  return finalize(updated, errors);
}

// ---------------------------------------------------------------------------
// 4. Controlled Post-Publication Amendments
// ---------------------------------------------------------------------------

export function applyControlledAmendment(
  input: P10ApplyAmendmentInput,
): P10PublishedPlanResult<P10ApplyAmendmentOutput> {
  const errors: P10PublishedPlanError[] = [];
  if (!scanHostileInput(input, 'amendmentInput', errors)) {
    return finalize(null as unknown as P10ApplyAmendmentOutput, errors);
  }

  const { publication, payload } = input;
  const pubCheck = validatePublishedPlanRecord(publication, publication.tenantId);
  if (!pubCheck.ok) {
    errors.push(...pubCheck.errors);
    return finalize(null as unknown as P10ApplyAmendmentOutput, errors);
  }

  // Terminal state lock
  if (P10_PUBLISHED_PLAN_TERMINAL_STATUSES.has(publication.status)) {
    pushError(
      errors,
      P10PublishedPlanErrorCode.TerminalPublicationLocked,
      'amendmentInput.publication.status',
      `Cannot amend terminal publication in status '${publication.status}'.`,
    );
  }

  // Actor & identifiers
  if (input.actorKind === ActorKind.AiAgent) {
    pushError(
      errors,
      P10PublishedPlanErrorCode.AiActorForbidden,
      'amendmentInput.actorKind',
      'AI agents cannot apply controlled plan amendments.',
    );
  }
  if (!isPrefixedId(input.amendmentId, P10_PLAN_AMENDMENT_ID_PREFIX)) {
    pushError(
      errors,
      P10PublishedPlanErrorCode.InvalidIdentifier,
      'amendmentInput.amendmentId',
      `amendmentId must start with '${P10_PLAN_AMENDMENT_ID_PREFIX}'.`,
    );
  }
  if (publication.appliedAmendmentIds.includes(input.amendmentId)) {
    pushError(
      errors,
      P10PublishedPlanErrorCode.DuplicateAmendment,
      'amendmentInput.amendmentId',
      `Amendment '${input.amendmentId}' was already applied to this publication.`,
    );
  }
  if (!isPrefixedId(input.newPublicationVersionId, P10_PUBLISHED_PLAN_VERSION_ID_PREFIX)) {
    pushError(
      errors,
      P10PublishedPlanErrorCode.InvalidIdentifier,
      'amendmentInput.newPublicationVersionId',
      'Invalid newPublicationVersionId.',
    );
  } else if (input.newPublicationVersionId === publication.publicationVersionId) {
    pushError(
      errors,
      P10PublishedPlanErrorCode.VersionConflict,
      'amendmentInput.newPublicationVersionId',
      'Amendment must produce a new publicationVersionId.',
    );
  }
  if (!isPrefixedId(input.historyEntryId, P10_PUBLICATION_HISTORY_ENTRY_ID_PREFIX)) {
    pushError(
      errors,
      P10PublishedPlanErrorCode.InvalidIdentifier,
      'amendmentInput.historyEntryId',
      'Invalid historyEntryId.',
    );
  }

  // Concurrency
  if (
    input.expectedAggregateVersion !== publication.concurrency.aggregateVersion ||
    input.expectedVersionToken !== publication.concurrency.versionToken
  ) {
    pushError(
      errors,
      P10PublishedPlanErrorCode.StaleConcurrency,
      'amendmentInput.expectedVersionToken',
      'Stale publication version or concurrency token.',
    );
  }
  if (
    !VERSION_TOKEN_REGEX.test(input.newVersionToken) ||
    input.newVersionToken === publication.concurrency.versionToken
  ) {
    pushError(
      errors,
      P10PublishedPlanErrorCode.VersionConflict,
      'amendmentInput.newVersionToken',
      'newVersionToken must be valid and distinct from current versionToken.',
    );
  }

  // Provenance & chronology / retroactive rejection
  if (
    !SAFE_REASON_CODE_REGEX.test(input.reasonCode) ||
    input.reasonCode.length > P10_MAX_AMENDMENT_REASON_CODE_LENGTH ||
    !isSafeText(input.reason, 3, P10_MAX_AMENDMENT_TEXT_LENGTH) ||
    !isSafeText(input.sourceRef, 3, P10_MAX_AMENDMENT_TEXT_LENGTH) ||
    !SAFE_ACTOR_REGEX.test(input.actorId) ||
    !isValidIsoUtcTimestamp(input.requestedAtUtc) ||
    !isValidIsoUtcTimestamp(input.appliedAtUtc)
  ) {
    pushError(
      errors,
      P10PublishedPlanErrorCode.MissingProvenance,
      'amendmentInput',
      'Explicit reasonCode, reason, sourceRef, actorId, requestedAtUtc, and appliedAtUtc are required.',
    );
  } else {
    if (input.appliedAtUtc < input.requestedAtUtc) {
      pushError(
        errors,
        P10PublishedPlanErrorCode.RetroactiveAmendmentForbidden,
        'amendmentInput.appliedAtUtc',
        'appliedAtUtc cannot precede requestedAtUtc.',
      );
    }
    if (input.requestedAtUtc < publication.publishedAtUtc) {
      pushError(
        errors,
        P10PublishedPlanErrorCode.RetroactiveAmendmentForbidden,
        'amendmentInput.requestedAtUtc',
        'Amendment cannot be backdated before publication.publishedAtUtc.',
      );
    }
  }

  if (!isValidIsoDateOnly(input.effectiveDate) || input.effectiveDate !== publication.planningDate) {
    pushError(
      errors,
      P10PublishedPlanErrorCode.RetroactiveAmendmentForbidden,
      'amendmentInput.effectiveDate',
      `Amendment effectiveDate must match publication planningDate '${publication.planningDate}'.`,
    );
  }
  if (input.asOfDate !== undefined) {
    if (!isValidIsoDateOnly(input.asOfDate) || input.asOfDate > publication.planningDate) {
      pushError(
        errors,
        P10PublishedPlanErrorCode.RetroactiveAmendmentForbidden,
        'amendmentInput.asOfDate',
        'Retroactive amendment against a past planningDate is forbidden.',
      );
    }
  }

  const beforeState = makeStateSnapshot(publication);
  let nextEmployeeRef = publication.employeeRef;
  let nextSourceRefs = publication.sourceRefs;
  let nextAvailableMinutes = publication.availableWorkingMinutes;
  let nextStops: P10DailyBeatStop[] = [...publication.stops];
  const planDayNum = isoDateToDayNumber(publication.planningDate);

  if (!VALID_AMENDMENT_TYPES.has(payload.kind)) {
    pushError(
      errors,
      P10PublishedPlanErrorCode.InvalidAmendmentType,
      'amendmentInput.payload.kind',
      `Unsupported amendment type '${String((payload as { kind?: unknown }).kind)}'.`,
    );
  } else if (payload.kind === 'STOP_ADD') {
    const { membership, durationEstimate, beat, availability, capacityProfile } = payload;
    if (beat.tenantId !== publication.tenantId || membership.tenantId !== publication.tenantId) {
      pushError(
        errors,
        P10PublishedPlanErrorCode.CrossTenantReference,
        'amendmentInput.payload',
        'Cross-tenant STOP_ADD reference rejected.',
      );
    } else if (
      beat.beatId !== publication.sourceRefs.beatId ||
      beat.beatVersionId !== publication.sourceRefs.beatVersionId
    ) {
      pushError(
        errors,
        P10PublishedPlanErrorCode.InvalidStopChange,
        'amendmentInput.payload.beat',
        'Beat does not match published plan Beat identity/version.',
      );
    } else {
      const mRes = validateBeatCustomerMembershipRecord(membership, publication.tenantId, { beat });
      if (!mRes.ok) {
        pushError(
          errors,
          P10PublishedPlanErrorCode.InvalidStopChange,
          'amendmentInput.payload.membership',
          mRes.errors.map((e) => e.message).join('; '),
        );
      } else {
        if (membership.status !== 'ACTIVE') {
          pushError(
            errors,
            P10PublishedPlanErrorCode.InvalidStopChange,
            'amendmentInput.payload.membership.status',
            `Only ACTIVE memberships may be added (received '${membership.status}').`,
          );
        }
        if (
          membership.beatRef.beatId !== publication.sourceRefs.beatId ||
          membership.beatRef.beatVersionId !== publication.sourceRefs.beatVersionId
        ) {
          pushError(
            errors,
            P10PublishedPlanErrorCode.InvalidStopChange,
            'amendmentInput.payload.membership.beatRef',
            'Membership Beat identity/version does not match published plan.',
          );
        }
        if (planDayNum !== null) {
          const mFrom = isoDateToDayNumber(membership.biTemporal.validTime.validFromUtc.slice(0, 10));
          const mTo =
            membership.biTemporal.validTime.validToUtc === null
              ? null
              : isoDateToDayNumber(membership.biTemporal.validTime.validToUtc.slice(0, 10));
          if (mFrom !== null && (planDayNum < mFrom || (mTo !== null && planDayNum >= mTo))) {
            pushError(
              errors,
              P10PublishedPlanErrorCode.InvalidStopChange,
              'amendmentInput.payload.membership.biTemporal',
              'Membership is not effective on publication planningDate.',
            );
          }
        }
        if (nextStops.some((s) => s.membershipId === membership.membershipId)) {
          pushError(
            errors,
            P10PublishedPlanErrorCode.InvalidStopChange,
            'amendmentInput.payload.membership.membershipId',
            `Membership '${membership.membershipId}' already exists in published plan.`,
          );
        }
        const custKey = `${membership.customerRef.partyId}:${membership.customerRef.customerId}:${membership.customerRef.outletId ?? 'none'}`;
        if (
          nextStops.some(
            (s) =>
              `${s.customerRef.partyId}:${s.customerRef.customerId}:${s.customerRef.outletId ?? 'none'}` ===
              custKey,
          )
        ) {
          pushError(
            errors,
            P10PublishedPlanErrorCode.InvalidStopChange,
            'amendmentInput.payload.membership.customerRef',
            `Customer '${membership.customerRef.customerId}' already exists in published plan.`,
          );
        }
        if (
          membership.sequenceMode === 'SEQUENCED' &&
          (membership.sequencePosition === null ||
            !Number.isInteger(membership.sequencePosition) ||
            membership.sequencePosition < 1 ||
            nextStops.some(
              (s) =>
                s.sequenceMode === 'SEQUENCED' &&
                s.sequencePosition === membership.sequencePosition,
            ))
        ) {
          pushError(
            errors,
            P10PublishedPlanErrorCode.InvalidSequencePosition,
            'amendmentInput.payload.membership.sequencePosition',
            'Invalid or duplicate sequencePosition for added stop.',
          );
        }
      }
    }

    let addMinutes: number | null = null;
    if (durationEstimate !== undefined) {
      if (
        durationEstimate.membershipId !== membership.membershipId ||
        !Number.isInteger(durationEstimate.plannedServiceMinutes) ||
        durationEstimate.plannedServiceMinutes < 0 ||
        durationEstimate.plannedServiceMinutes > P10_MAX_STOP_SERVICE_MINUTES ||
        !isSafeText(durationEstimate.sourceRef, 3, P10_MAX_AMENDMENT_TEXT_LENGTH)
      ) {
        pushError(
          errors,
          P10PublishedPlanErrorCode.InvalidStopChange,
          'amendmentInput.payload.durationEstimate',
          'Invalid durationEstimate for added stop.',
        );
      } else {
        addMinutes = durationEstimate.plannedServiceMinutes;
      }
    }

    if (nextStops.length + 1 > P10_MAX_DAILY_PLAN_STOPS) {
      pushError(
        errors,
        P10PublishedPlanErrorCode.InvalidStopChange,
        'amendmentInput.payload.membership',
        `Plan exceeds max stop limit (${P10_MAX_DAILY_PLAN_STOPS}).`,
      );
    }

    const newStop: P10DailyBeatStop = Object.freeze({
      stopId: asP10BeatStopId(`bstp_${publication.planId}_${membership.membershipId}`) as P10BeatStopId,
      membershipId: membership.membershipId,
      membershipVersionId: membership.membershipVersionId,
      beatId: publication.sourceRefs.beatId,
      beatVersionId: publication.sourceRefs.beatVersionId,
      customerRef: membership.customerRef,
      relationshipType: membership.relationshipType,
      sequenceMode: membership.sequenceMode,
      sequencePosition: membership.sequencePosition,
      plannedServiceMinutes: addMinutes,
      stopKind: 'PLANNED_STOP' as const,
      impliesActualVisitExecuted: false as const,
    });
    nextStops.push(newStop);

    const estMinutes = nextStops.reduce((sum, s) => sum + (s.plannedServiceMinutes ?? 0), 0);
    const workload: P10WorkforceWorkloadEstimate = {
      assignmentId: asP10WorkforceAssignmentId(publication.sourceRefs.workforceAssignmentId),
      tenantId: publication.tenantId,
      employeeActorId: publication.employeeRef.actorId,
      date: publication.planningDate,
      estimatedMinutes: estMinutes,
      estimatedStops: nextStops.length,
      beatId: publication.sourceRefs.beatId,
      workClassification: 'ESTIMATED_PLANNED_LOAD',
      impliesCompletedWork: false,
      sourceRef: input.sourceRef,
    };
    const capRes = evaluateWorkforceCapacityAllocation({
      profile: capacityProfile,
      date: publication.planningDate,
      estimates: [workload],
      availability,
    });
    if (!capRes.ok) {
      const hasCross = capRes.errors.some((e) => e.code === 'P10W_CROSS_TENANT_REFERENCE');
      pushError(
        errors,
        hasCross
          ? P10PublishedPlanErrorCode.CrossTenantReference
          : P10PublishedPlanErrorCode.CapacityOverallocated,
        'amendmentInput.payload.capacityProfile',
        capRes.errors.map((e) => e.message).join('; '),
      );
    }
  } else if (payload.kind === 'STOP_REMOVE') {
    const idx = nextStops.findIndex((s) => s.membershipId === payload.membershipId);
    if (idx === -1) {
      pushError(
        errors,
        P10PublishedPlanErrorCode.InvalidStopChange,
        'amendmentInput.payload.membershipId',
        `Membership '${payload.membershipId}' does not exist in published plan.`,
      );
    } else if (nextStops.length <= 1) {
      pushError(
        errors,
        P10PublishedPlanErrorCode.InvalidStopChange,
        'amendmentInput.payload.membershipId',
        'Cannot remove the last remaining stop; cancel the published plan instead.',
      );
    } else {
      nextStops.splice(idx, 1);
    }
  } else if (payload.kind === 'STOP_RESEQUENCE') {
    const idx = nextStops.findIndex((s) => s.membershipId === payload.membershipId);
    if (idx === -1) {
      pushError(
        errors,
        P10PublishedPlanErrorCode.InvalidStopChange,
        'amendmentInput.payload.membershipId',
        `Membership '${payload.membershipId}' does not exist in published plan.`,
      );
    } else if (payload.newSequenceMode === 'SEQUENCED') {
      if (
        payload.newSequencePosition === null ||
        !Number.isInteger(payload.newSequencePosition) ||
        payload.newSequencePosition < 1
      ) {
        pushError(
          errors,
          P10PublishedPlanErrorCode.InvalidSequencePosition,
          'amendmentInput.payload.newSequencePosition',
          'SEQUENCED stop requires positive integer sequencePosition.',
        );
      } else if (
        nextStops.some(
          (s, i) =>
            i !== idx &&
            s.sequenceMode === 'SEQUENCED' &&
            s.sequencePosition === payload.newSequencePosition,
        )
      ) {
        pushError(
          errors,
          P10PublishedPlanErrorCode.InvalidSequencePosition,
          'amendmentInput.payload.newSequencePosition',
          `Duplicate sequencePosition '${payload.newSequencePosition}'.`,
        );
      } else {
        nextStops[idx] = Object.freeze({
          ...nextStops[idx],
          sequenceMode: 'SEQUENCED' as const,
          sequencePosition: payload.newSequencePosition,
        });
      }
    } else {
      if (payload.newSequencePosition !== null) {
        pushError(
          errors,
          P10PublishedPlanErrorCode.InvalidSequencePosition,
          'amendmentInput.payload.newSequencePosition',
          'UNSEQUENCED stop must have null sequencePosition.',
        );
      } else {
        nextStops[idx] = Object.freeze({
          ...nextStops[idx],
          sequenceMode: 'UNSEQUENCED' as const,
          sequencePosition: null,
        });
      }
    }
  } else if (payload.kind === 'WORKFORCE_REASSIGN') {
    const {
      newWorkforceAssignment,
      beat,
      eligibility,
      territoryAssignment,
      availability,
      capacityProfile,
    } = payload;
    if (newWorkforceAssignment.tenantId !== publication.tenantId || beat.tenantId !== publication.tenantId) {
      pushError(
        errors,
        P10PublishedPlanErrorCode.CrossTenantReference,
        'amendmentInput.payload',
        'Cross-tenant workforce reassignment rejected.',
      );
    } else {
      const wfRes = validateWorkforceAssignmentRecord(newWorkforceAssignment, publication.tenantId, {
        beat,
        eligibility,
        territoryAssignment,
        asOfDate: publication.planningDate as P10IsoDate,
      });
      if (!wfRes.ok) {
        const hasCross = wfRes.errors.some((e) => e.code === 'P10W_CROSS_TENANT_REFERENCE');
        pushError(
          errors,
          hasCross
            ? P10PublishedPlanErrorCode.CrossTenantReference
            : P10PublishedPlanErrorCode.WorkforceIncompatible,
          'amendmentInput.payload.newWorkforceAssignment',
          wfRes.errors.map((e) => e.message).join('; '),
        );
      } else {
        if (newWorkforceAssignment.status !== 'ACTIVE') {
          pushError(
            errors,
            P10PublishedPlanErrorCode.WorkforceIncompatible,
            'amendmentInput.payload.newWorkforceAssignment.status',
            `Workforce assignment must be ACTIVE (received '${newWorkforceAssignment.status}').`,
          );
        }
        if (newWorkforceAssignment.territoryRef.territoryId !== publication.sourceRefs.territoryId) {
          pushError(
            errors,
            P10PublishedPlanErrorCode.WorkforceIncompatible,
            'amendmentInput.payload.newWorkforceAssignment.territoryRef',
            'Reassigned employee territory does not match published plan territory.',
          );
        }
        if (
          newWorkforceAssignment.assignmentScope === 'BEAT' &&
          (newWorkforceAssignment.beatRef?.beatId !== publication.sourceRefs.beatId ||
            newWorkforceAssignment.beatRef?.beatVersionId !== publication.sourceRefs.beatVersionId)
        ) {
          pushError(
            errors,
            P10PublishedPlanErrorCode.WorkforceIncompatible,
            'amendmentInput.payload.newWorkforceAssignment.beatRef',
            'Reassigned employee Beat does not match published plan Beat/version.',
          );
        }
        if (planDayNum !== null && !dateWithinWindow(planDayNum, newWorkforceAssignment.effectiveWindow)) {
          pushError(
            errors,
            P10PublishedPlanErrorCode.WorkforceIncompatible,
            'amendmentInput.payload.newWorkforceAssignment.effectiveWindow',
            'Reassigned workforce assignment is not effective on planningDate.',
          );
        }
      }

      const availRes = validateWorkforceAvailabilitySet(availability, publication.tenantId);
      if (!availRes.ok) {
        const hasCross = availRes.errors.some((e) => e.code === 'P10W_CROSS_TENANT_REFERENCE');
        pushError(
          errors,
          hasCross
            ? P10PublishedPlanErrorCode.CrossTenantReference
            : P10PublishedPlanErrorCode.EmployeeUnavailable,
          'amendmentInput.payload.availability',
          availRes.errors.map((e) => e.message).join('; '),
        );
      } else {
        const dayAvail = availability.filter(
          (a) =>
            a.employeeRef.actorId === newWorkforceAssignment.employeeRef.actorId &&
            a.date === publication.planningDate,
        );
        const workingMin = dayAvail
          .filter((a) => a.availabilityKind === 'WORKING')
          .reduce((sum, a) => sum + (a.endMinuteOfDay - a.startMinuteOfDay), 0);
        if (workingMin <= 0) {
          pushError(
            errors,
            P10PublishedPlanErrorCode.EmployeeUnavailable,
            'amendmentInput.payload.availability',
            `Reassigned employee '${newWorkforceAssignment.employeeRef.actorId}' has no WORKING availability.`,
          );
        } else {
          nextAvailableMinutes = workingMin;
        }
      }

      const estMinutes = nextStops.reduce((sum, s) => sum + (s.plannedServiceMinutes ?? 0), 0);
      const capRes = evaluateWorkforceCapacityAllocation({
        profile: capacityProfile,
        date: publication.planningDate,
        estimates: [
          {
            assignmentId: asP10WorkforceAssignmentId(newWorkforceAssignment.assignmentId),
            tenantId: publication.tenantId,
            employeeActorId: newWorkforceAssignment.employeeRef.actorId,
            date: publication.planningDate,
            estimatedMinutes: estMinutes,
            estimatedStops: nextStops.length,
            beatId: publication.sourceRefs.beatId,
            workClassification: 'ESTIMATED_PLANNED_LOAD',
            impliesCompletedWork: false,
            sourceRef: input.sourceRef,
          },
        ],
        availability,
      });
      if (!capRes.ok) {
        const hasCross = capRes.errors.some((e) => e.code === 'P10W_CROSS_TENANT_REFERENCE');
        pushError(
          errors,
          hasCross
            ? P10PublishedPlanErrorCode.CrossTenantReference
            : P10PublishedPlanErrorCode.CapacityOverallocated,
          'amendmentInput.payload.capacityProfile',
          capRes.errors.map((e) => e.message).join('; '),
        );
      }

      nextEmployeeRef = newWorkforceAssignment.employeeRef;
      nextSourceRefs = Object.freeze({
        ...publication.sourceRefs,
        workforceAssignmentId: newWorkforceAssignment.assignmentId,
        workforceAssignmentVersionId: newWorkforceAssignment.assignmentVersionId,
        workforceVersionToken: newWorkforceAssignment.concurrency.versionToken,
        capacityProfileId: capacityProfile.capacityProfileId,
        capacityProfileVersionToken: capacityProfile.versionToken,
      });
    }
  }

  const orderedStops = sortStopsDeterministically(nextStops);
  const totalEstimatedMinutes = orderedStops.reduce(
    (sum, s) => sum + (s.plannedServiceMinutes ?? 0),
    0,
  );
  const nextFingerprint = computePublishedPlanFingerprint(
    publication.tenantId,
    publication.planningDate,
    publication.originalSourceFingerprint,
    nextEmployeeRef.actorId,
    nextSourceRefs.workforceAssignmentVersionId,
    orderedStops,
  );

  const historyEntry: P10PublicationHistoryEntry = Object.freeze({
    entryId: input.historyEntryId,
    publicationId: publication.publicationId,
    publicationVersionId: input.newPublicationVersionId,
    tenantId: publication.tenantId,
    eventKind: 'AMENDMENT_APPLIED' as const,
    previousStatus: publication.status,
    nextStatus: publication.status,
    amendmentId: input.amendmentId,
    reasonCode: input.reasonCode,
    reason: input.reason,
    sourceRef: input.sourceRef,
    recordedAtUtc: input.appliedAtUtc,
    recordedByActorId: input.actorId,
    actorKind: input.actorKind,
    impliesActualVisitExecuted: false as const,
    impliesCompletedService: false as const,
  });

  const updatedPublication: P10PublishedPlanRecord = Object.freeze({
    ...publication,
    publicationVersionId: input.newPublicationVersionId,
    supersedesPublicationVersionId: publication.publicationVersionId,
    employeeRef: nextEmployeeRef,
    sourceRefs: nextSourceRefs,
    // originalSourceFingerprint & originalPlanVersionId are NEVER overwritten!
    currentFingerprint: nextFingerprint,
    stops: orderedStops,
    totalPlannedStops: orderedStops.length,
    totalEstimatedMinutes,
    availableWorkingMinutes: nextAvailableMinutes,
    appliedAmendmentIds: Object.freeze([...publication.appliedAmendmentIds, input.amendmentId]),
    history: Object.freeze([...publication.history, historyEntry]),
    concurrency: Object.freeze({
      ...publication.concurrency,
      aggregateVersion: publication.concurrency.aggregateVersion + 1,
      versionToken: input.newVersionToken,
      updatedAtUtc: input.appliedAtUtc,
      updatedByActorId: input.actorId,
      actorKind: input.actorKind,
    }),
  });

  const afterState = makeStateSnapshot(updatedPublication);
  const amendmentRecord: P10PlanAmendmentRecord = Object.freeze({
    contractVersion: P10_PUBLISHED_PLAN_CONTRACT_VERSION,
    amendmentId: input.amendmentId,
    publicationId: publication.publicationId,
    basePublicationVersionId: publication.publicationVersionId,
    resultingPublicationVersionId: input.newPublicationVersionId,
    expectedAggregateVersion: input.expectedAggregateVersion,
    expectedVersionToken: input.expectedVersionToken,
    tenantId: publication.tenantId,
    tenantSource: publication.tenantSource,
    amendmentType: payload.kind,
    amendmentStatus: 'APPLIED' as const,
    effectiveDate: input.effectiveDate,
    reasonCode: input.reasonCode,
    reason: input.reason,
    sourceRef: input.sourceRef,
    requestedAtUtc: input.requestedAtUtc,
    requestedByActorId: input.actorId,
    validatedAtUtc: input.appliedAtUtc,
    appliedAtUtc: input.appliedAtUtc,
    rejectionReason: null,
    actorKind: input.actorKind,
    beforeState,
    afterState,
    payload,
    preservesOriginalPublication: true as const,
    preservesHistoricalVersions: true as const,
    impliesActualVisitExecuted: false as const,
    impliesCompletedService: false as const,
  });

  return finalize(
    Object.freeze({ publication: updatedPublication, amendment: amendmentRecord }),
    errors,
  );
}

// ---------------------------------------------------------------------------
// 5. Amendment Record Validator, Conflict Detection & Version Chain Integrity
// ---------------------------------------------------------------------------

export function validateAmendmentRecord(
  amendment: unknown,
  expectedTenantId: string,
): P10PublishedPlanResult<P10PlanAmendmentRecord> {
  const errors: P10PublishedPlanError[] = [];
  if (!scanHostileInput(amendment, 'amendment', errors)) {
    return finalize(null as unknown as P10PlanAmendmentRecord, errors);
  }
  if (!isRecord(amendment)) {
    pushError(errors, P10PublishedPlanErrorCode.MalformedInput, 'amendment', 'Object required.');
    return finalize(null as unknown as P10PlanAmendmentRecord, errors);
  }
  if (amendment.contractVersion !== P10_PUBLISHED_PLAN_CONTRACT_VERSION) {
    pushError(
      errors,
      P10PublishedPlanErrorCode.UnsupportedContractVersion,
      'amendment.contractVersion',
      `contractVersion must equal '${P10_PUBLISHED_PLAN_CONTRACT_VERSION}'.`,
    );
  }
  if (amendment.tenantId !== expectedTenantId) {
    pushError(
      errors,
      P10PublishedPlanErrorCode.CrossTenantReference,
      'amendment.tenantId',
      'Cross-tenant amendment rejected.',
    );
  }
  if (typeof amendment.amendmentStatus !== 'string' || !VALID_AMENDMENT_STATUSES.has(amendment.amendmentStatus)) {
    pushError(
      errors,
      P10PublishedPlanErrorCode.InvalidAmendmentStatus,
      'amendment.amendmentStatus',
      'Invalid amendmentStatus.',
    );
  }
  if (typeof amendment.amendmentType !== 'string' || !VALID_AMENDMENT_TYPES.has(amendment.amendmentType)) {
    pushError(
      errors,
      P10PublishedPlanErrorCode.InvalidAmendmentType,
      'amendment.amendmentType',
      'Invalid amendmentType.',
    );
  }
  if (amendment.amendmentStatus === 'APPLIED' && (amendment.afterState === null || amendment.resultingPublicationVersionId === null)) {
    pushError(
      errors,
      P10PublishedPlanErrorCode.MissingProvenance,
      'amendment.afterState',
      'APPLIED amendment must include explicit afterState and resultingPublicationVersionId.',
    );
  }
  if (amendment.amendmentStatus === 'REJECTED' && !isSafeText(amendment.rejectionReason, 3, P10_MAX_AMENDMENT_TEXT_LENGTH)) {
    pushError(
      errors,
      P10PublishedPlanErrorCode.MissingProvenance,
      'amendment.rejectionReason',
      'REJECTED amendment must include explicit rejectionReason.',
    );
  }
  if (
    amendment.preservesOriginalPublication !== true ||
    amendment.preservesHistoricalVersions !== true ||
    amendment.impliesActualVisitExecuted !== false ||
    amendment.impliesCompletedService !== false
  ) {
    pushError(
      errors,
      P10PublishedPlanErrorCode.AuthorityBoundaryViolation,
      'amendment',
      'Amendment boundary flags tampered.',
    );
  }
  return finalize(amendment as unknown as P10PlanAmendmentRecord, errors);
}

export function detectConflictingAmendments(
  amendments: readonly P10PlanAmendmentRecord[],
): readonly P10AmendmentConflict[] {
  const conflicts: P10AmendmentConflict[] = [];
  for (let i = 0; i < amendments.length; i += 1) {
    const a = amendments[i];
    if (a.amendmentStatus === 'REJECTED') continue;
    for (let j = i + 1; j < amendments.length; j += 1) {
      const b = amendments[j];
      if (b.amendmentStatus === 'REJECTED') continue;
      if (a.publicationId !== b.publicationId || a.basePublicationVersionId !== b.basePublicationVersionId) {
        continue;
      }
      if (a.amendmentId === b.amendmentId) {
        conflicts.push(
          Object.freeze({
            amendmentIdA: a.amendmentId,
            amendmentIdB: b.amendmentId,
            conflictKind: 'DUPLICATE_AMENDMENT_ID' as const,
            message: `Duplicate amendmentId '${a.amendmentId}'.`,
          }),
        );
        continue;
      }
      if (a.payload.kind === 'WORKFORCE_REASSIGN' && b.payload.kind === 'WORKFORCE_REASSIGN') {
        conflicts.push(
          Object.freeze({
            amendmentIdA: a.amendmentId,
            amendmentIdB: b.amendmentId,
            conflictKind: 'CONCURRENT_WORKFORCE_REASSIGN' as const,
            message: 'Conflicting concurrent WORKFORCE_REASSIGN amendments on same publication version.',
          }),
        );
      }
      const mA =
        a.payload.kind === 'STOP_ADD'
          ? a.payload.membership.membershipId
          : a.payload.kind === 'STOP_REMOVE' || a.payload.kind === 'STOP_RESEQUENCE'
            ? a.payload.membershipId
            : null;
      const mB =
        b.payload.kind === 'STOP_ADD'
          ? b.payload.membership.membershipId
          : b.payload.kind === 'STOP_REMOVE' || b.payload.kind === 'STOP_RESEQUENCE'
            ? b.payload.membershipId
            : null;
      if (mA !== null && mB !== null && mA === mB) {
        conflicts.push(
          Object.freeze({
            amendmentIdA: a.amendmentId,
            amendmentIdB: b.amendmentId,
            conflictKind: 'OVERLAPPING_MEMBERSHIP_CHANGE' as const,
            message: `Conflicting amendments targeting membership '${mA}'.`,
          }),
        );
      }
      if (
        a.payload.kind === 'STOP_ADD' &&
        b.payload.kind === 'STOP_ADD' &&
        a.payload.membership.customerRef.customerId === b.payload.membership.customerRef.customerId &&
        a.payload.membership.customerRef.outletId === b.payload.membership.customerRef.outletId
      ) {
        conflicts.push(
          Object.freeze({
            amendmentIdA: a.amendmentId,
            amendmentIdB: b.amendmentId,
            conflictKind: 'DUPLICATE_CUSTOMER_ADD' as const,
            message: `Conflicting STOP_ADD for customer '${a.payload.membership.customerRef.customerId}'.`,
          }),
        );
      }
      const seqA =
        a.payload.kind === 'STOP_ADD' && a.payload.membership.sequenceMode === 'SEQUENCED'
          ? a.payload.membership.sequencePosition
          : a.payload.kind === 'STOP_RESEQUENCE' && a.payload.newSequenceMode === 'SEQUENCED'
            ? a.payload.newSequencePosition
            : null;
      const seqB =
        b.payload.kind === 'STOP_ADD' && b.payload.membership.sequenceMode === 'SEQUENCED'
          ? b.payload.membership.sequencePosition
          : b.payload.kind === 'STOP_RESEQUENCE' && b.payload.newSequenceMode === 'SEQUENCED'
            ? b.payload.newSequencePosition
            : null;
      if (seqA !== null && seqB !== null && seqA === seqB) {
        conflicts.push(
          Object.freeze({
            amendmentIdA: a.amendmentId,
            amendmentIdB: b.amendmentId,
            conflictKind: 'DUPLICATE_TARGET_SEQUENCE' as const,
            message: `Conflicting target sequencePosition '${seqA}'.`,
          }),
        );
      }
    }
  }
  return Object.freeze(conflicts);
}

export function validatePublishedPlanVersionChain(
  versions: readonly P10PublishedPlanRecord[],
  expectedTenantId: string,
): P10PublishedPlanResult<readonly P10PublishedPlanRecord[]> {
  const errors: P10PublishedPlanError[] = [];
  if (versions.length === 0) {
    pushError(
      errors,
      P10PublishedPlanErrorCode.MalformedInput,
      'versions',
      'At least one publication version is required.',
    );
    return finalize(versions, errors);
  }
  const base = versions[0];
  const baseCheck = validatePublishedPlanRecord(base, expectedTenantId);
  if (!baseCheck.ok) {
    errors.push(...baseCheck.errors);
    return finalize(versions, errors);
  }
  if (base.supersedesPublicationVersionId !== null) {
    pushError(
      errors,
      P10PublishedPlanErrorCode.HistoricalMutationForbidden,
      'versions[0].supersedesPublicationVersionId',
      'Initial publication version must have null supersedesPublicationVersionId.',
    );
  }

  for (let i = 1; i < versions.length; i += 1) {
    const prev = versions[i - 1];
    const curr = versions[i];
    const check = validatePublishedPlanRecord(curr, expectedTenantId);
    if (!check.ok) {
      errors.push(...check.errors);
      continue;
    }
    if (curr.publicationId !== base.publicationId) {
      pushError(
        errors,
        P10PublishedPlanErrorCode.HistoricalMutationForbidden,
        `versions[${i}].publicationId`,
        'publicationId mismatch within version chain.',
      );
    }
    if (curr.supersedesPublicationVersionId !== prev.publicationVersionId) {
      pushError(
        errors,
        P10PublishedPlanErrorCode.HistoricalMutationForbidden,
        `versions[${i}].supersedesPublicationVersionId`,
        'Version chain broken: supersedesPublicationVersionId must equal previous version.',
      );
    }
    if (curr.concurrency.aggregateVersion <= prev.concurrency.aggregateVersion) {
      pushError(
        errors,
        P10PublishedPlanErrorCode.VersionConflict,
        `versions[${i}].concurrency.aggregateVersion`,
        'aggregateVersion must strictly increase across publication versions.',
      );
    }
    if (
      curr.originalSourceFingerprint !== base.originalSourceFingerprint ||
      curr.originalPlanVersionId !== base.originalPlanVersionId ||
      curr.publishedAtUtc !== base.publishedAtUtc ||
      curr.publishedByActorId !== base.publishedByActorId
    ) {
      pushError(
        errors,
        P10PublishedPlanErrorCode.HistoricalMutationForbidden,
        `versions[${i}]`,
        'Original publication fingerprint, plan version, or publication provenance mutated.',
      );
    }
    if (curr.history.length < prev.history.length) {
      pushError(
        errors,
        P10PublishedPlanErrorCode.HistoricalMutationForbidden,
        `versions[${i}].history`,
        'Publication history shrunk; append-only history violated.',
      );
    }
    for (let h = 0; h < prev.history.length && h < curr.history.length; h += 1) {
      if (curr.history[h].entryId !== prev.history[h].entryId) {
        pushError(
          errors,
          P10PublishedPlanErrorCode.HistoricalMutationForbidden,
          `versions[${i}].history[${h}]`,
          'Prior publication history entry modified or removed.',
        );
      }
    }
    for (const oldAmd of prev.appliedAmendmentIds) {
      if (!curr.appliedAmendmentIds.includes(oldAmd)) {
        pushError(
          errors,
          P10PublishedPlanErrorCode.HistoricalMutationForbidden,
          `versions[${i}].appliedAmendmentIds`,
          `Previously applied amendment '${oldAmd}' was removed from history.`,
        );
      }
    }
  }

  return finalize(versions, errors);
}
