/**
 * P10.06 — Pure, Deterministic Assignment Conflict Detection & History Validators.
 *
 * DB-agnostic, isomorphic, non-mutating validators layered on P10.01–P10.05.
 * Never modifies assignments, never auto-resolves conflicts, never claims
 * persistence or background conflict processing.
 *
 * Zero `Date.now`, `new Date`, `Math.random`, `parseFloat`, DOM, or Node I/O.
 * Deep-import only; `src/shared/index.ts` is intentionally NOT modified.
 */

import {
  P10_CONFLICT_CLASSIFICATION_RULES,
  P10_CONFLICT_CONTRACT_VERSION,
  P10_CONFLICT_ID_PREFIX,
  P10_CONFLICT_LIFECYCLE_STATUSES,
  P10_CONFLICT_LIFECYCLE_TRANSITIONS,
  P10_CONFLICT_RECOMMENDATION_ACTIONS,
  P10_CONFLICT_VERSION_ID_PREFIX,
  P10ConflictErrorCode,
  asP10ConflictId,
  asP10ConflictVersionId,
  type P10AssignmentConflictRecord,
  type P10ConflictAssignmentRef,
  type P10ConflictDetectionResult,
  type P10ConflictError,
  type P10ConflictKind,
  type P10ConflictLifecycleStatus,
  type P10ConflictOverlapWindow,
  type P10ConflictRecommendation,
  type P10ConflictResult,
  type P10ConflictTransitionInput,
} from './assignmentConflictContracts.ts';
import {
  P10_FOUNDATION_CONTRACT_VERSION,
  asP10IsoUtcTimestamp,
  asP10RecordId,
  asP10VersionToken,
  type P10IsoUtcTimestamp,
  type P10TraceContext,
} from './fieldSalesFoundationContracts.ts';
import {
  validateP10BiTemporalMetadata,
  validateP10ConcurrencyMetadata,
  validateP10HistoricalRevisionAppend,
  validateP10Identifier,
  validateP10TenantContext,
  validateP10TraceContext,
} from './fieldSalesFoundationValidators.ts';
import { FORBIDDEN_PROTOTYPE_KEYS } from './inventoryEvidenceContracts.ts';
import { ActorKind, type ActorId, type TenantId } from './security.ts';
import type {
  P10AssignmentSubjectRef,
  P10TerritoryAssignmentRecord,
} from './territoryAssignmentContracts.ts';
import type { P10TerritoryRecord } from './territoryHierarchyContracts.ts';
import { isValidIsoUtcTimestamp } from './vanSalesValidators.ts';

const MAX_SCAN_DEPTH = 12;
const MAX_SCAN_NODES = 6_000;
const CONTROL_CHAR_REGEX = /[\u0000-\u001f\u007f]/;
const SAFE_ID_BODY_REGEX = /^[A-Za-z0-9._-]{3,120}$/;
const SAFE_ACTOR_REGEX = /^[A-Za-z0-9._:-]{3,128}$/;

const VALID_KINDS: ReadonlySet<string> = new Set(Object.keys(P10_CONFLICT_CLASSIFICATION_RULES));
const VALID_STATUSES: ReadonlySet<string> = new Set(P10_CONFLICT_LIFECYCLE_STATUSES);
const VALID_REC_ACTIONS: ReadonlySet<string> = new Set(P10_CONFLICT_RECOMMENDATION_ACTIONS);

function pushError(
  errors: P10ConflictError[],
  code: P10ConflictErrorCode,
  path: string,
  message: string,
): void {
  errors.push({ code, path, message });
}

function finalize<T>(value: T, errors: P10ConflictError[]): P10ConflictResult<T> {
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

function scanHostileInput(root: unknown, rootPath: string, errors: P10ConflictError[]): boolean {
  let nodeCount = 0;
  const inStack = new WeakSet<object>();
  let ok = true;

  function visit(node: unknown, path: string, depth: number): void {
    if (!ok) return;
    if (depth > MAX_SCAN_DEPTH) {
      pushError(errors, P10ConflictErrorCode.HostileInput, path, 'Max scan depth exceeded.');
      ok = false;
      return;
    }
    if (typeof node === 'symbol' || typeof node === 'function') {
      pushError(
        errors,
        P10ConflictErrorCode.HostileInput,
        path,
        `Forbidden value type '${typeof node}'.`,
      );
      ok = false;
      return;
    }
    if (node === null || typeof node !== 'object') return;
    if (inStack.has(node)) {
      pushError(errors, P10ConflictErrorCode.HostileInput, path, 'Circular reference detected.');
      ok = false;
      return;
    }
    nodeCount += 1;
    if (nodeCount > MAX_SCAN_NODES) {
      pushError(errors, P10ConflictErrorCode.HostileInput, path, 'Max scan node count exceeded.');
      ok = false;
      return;
    }
    inStack.add(node);

    if (Object.getOwnPropertySymbols(node).length > 0) {
      pushError(errors, P10ConflictErrorCode.HostileInput, path, 'Symbol keys are forbidden.');
      ok = false;
      return;
    }

    for (const key of Object.getOwnPropertyNames(node)) {
      if (FORBIDDEN_PROTOTYPE_KEYS.has(key)) {
        pushError(
          errors,
          P10ConflictErrorCode.HostileInput,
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
          P10ConflictErrorCode.HostileInput,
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

function getSubjectCanonicalKey(subject: P10AssignmentSubjectRef): string {
  if (subject.kind === 'CUSTOMER') {
    const out = subject.customerRef.outletId ?? 'none';
    return `CUSTOMER:${subject.customerRef.partyId}:${subject.customerRef.customerId}:${out}`;
  }
  return `EMPLOYEE:${subject.actorId}`;
}

function computeOverlapWindow(
  aFromIso: string,
  aToIso: string | null,
  bFromIso: string,
  bToIso: string | null,
): P10ConflictOverlapWindow | null {
  const aFrom = parseIsoUtcEpochMs(aFromIso);
  const bFrom = parseIsoUtcEpochMs(bFromIso);
  if (aFrom === null || bFrom === null) return null;
  const aTo = aToIso === null ? Number.POSITIVE_INFINITY : parseIsoUtcEpochMs(aToIso);
  const bTo = bToIso === null ? Number.POSITIVE_INFINITY : parseIsoUtcEpochMs(bToIso);
  if (aTo === null || bTo === null) return null;
  const startMs = Math.max(aFrom, bFrom);
  const endMs = Math.min(aTo, bTo);
  if (startMs >= endMs) return null;
  const overlapStartUtc = asP10IsoUtcTimestamp(startMs === aFrom ? aFromIso : bFromIso);
  const overlapEndUtc =
    endMs === Number.POSITIVE_INFINITY
      ? null
      : asP10IsoUtcTimestamp(endMs === aTo ? (aToIso as string) : (bToIso as string));
  return Object.freeze({ overlapStartUtc, overlapEndUtc });
}

export function buildConflictFingerprint(
  tenantId: string,
  kind: P10ConflictKind,
  assignmentRefs: readonly P10ConflictAssignmentRef[],
  overlapWindow: P10ConflictOverlapWindow | null,
): string {
  const refsPart = assignmentRefs
    .map((r) => `${r.assignmentId}@${r.assignmentVersionId}`)
    .sort()
    .join(',');
  const winPart =
    overlapWindow === null
      ? 'none'
      : `${overlapWindow.overlapStartUtc}..${overlapWindow.overlapEndUtc ?? 'open'}`;
  return `${tenantId}|${kind}|${refsPart}|${winPart}`;
}

function toAssignmentRef(rec: P10TerritoryAssignmentRecord): P10ConflictAssignmentRef {
  return Object.freeze({
    assignmentId: rec.assignmentId,
    assignmentVersionId: rec.assignmentVersionId,
    aggregateVersion: rec.concurrency.aggregateVersion,
    tenantId: rec.tenantId,
    territoryId: rec.territoryRef.territoryId,
    assignmentRole: rec.assignmentRole,
  });
}

function buildRecommendations(kind: P10ConflictKind): readonly P10ConflictRecommendation[] {
  const rule = P10_CONFLICT_CLASSIFICATION_RULES[kind];
  const actions = [rule.primaryRecommendation, ...rule.alternativeRecommendations];
  return Object.freeze(
    actions.map((action, idx) =>
      Object.freeze({
        action,
        rationale:
          idx === 0
            ? `Primary advisory action for '${kind}'.`
            : `Alternative advisory action for '${kind}'.`,
        isAdvisoryOnly: true as const,
        autoAppliesMutation: false as const,
      }),
    ),
  );
}

function shortStableHash(input: string): string {
  let h = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

// ---------------------------------------------------------------------------
// 1. Deterministic Conflict Detection (Pure, Advisory, Deduplicating)
// ---------------------------------------------------------------------------

export interface P10DetectConflictsOptions {
  readonly expectedTenantId: TenantId;
  readonly detectedAtUtc: P10IsoUtcTimestamp;
  readonly detectedByActorId: ActorId;
  readonly actorKind: ActorKind;
  readonly sourceRef: string;
  readonly territoriesById?: ReadonlyMap<string, P10TerritoryRecord>;
  readonly latestVersionByAssignmentId?: ReadonlyMap<string, number>;
  readonly existingConflicts?: readonly P10AssignmentConflictRecord[];
  readonly includeInformationalOverlaps?: boolean;
  readonly trace?: P10TraceContext | null;
}

export function detectAssignmentConflicts(
  assignments: readonly P10TerritoryAssignmentRecord[],
  options: P10DetectConflictsOptions,
): P10ConflictResult<P10ConflictDetectionResult> {
  const errors: P10ConflictError[] = [];
  if (!isValidIsoUtcTimestamp(options.detectedAtUtc)) {
    pushError(
      errors,
      P10ConflictErrorCode.InvalidTemporalWindow,
      'options.detectedAtUtc',
      'detectedAtUtc must be a valid ISO-8601 UTC timestamp.',
    );
  }
  if (!SAFE_ACTOR_REGEX.test(options.detectedByActorId)) {
    pushError(
      errors,
      P10ConflictErrorCode.MissingProvenance,
      'options.detectedByActorId',
      'detectedByActorId must be a valid actor identifier.',
    );
  }
  if (options.actorKind === ActorKind.AiAgent) {
    pushError(
      errors,
      P10ConflictErrorCode.AiActorForbidden,
      'options.actorKind',
      'AI agents cannot author authoritative conflict detection snapshots.',
    );
  }
  if (
    typeof options.sourceRef !== 'string' ||
    options.sourceRef.trim().length < 3 ||
    CONTROL_CHAR_REGEX.test(options.sourceRef)
  ) {
    pushError(
      errors,
      P10ConflictErrorCode.MissingProvenance,
      'options.sourceRef',
      'sourceRef must be a safe non-empty string.',
    );
  }
  if (errors.length > 0) {
    return finalize(null as unknown as P10ConflictDetectionResult, errors);
  }

  const existingFingerprints = new Map<string, P10AssignmentConflictRecord['conflictId']>();
  for (const existing of options.existingConflicts ?? []) {
    existingFingerprints.set(existing.conflictFingerprint, existing.conflictId);
  }

  const detectedConflicts: P10AssignmentConflictRecord[] = [];
  const deduplicatedExistingIds: P10AssignmentConflictRecord['conflictId'][] = [];
  const seenInRun = new Set<string>();

  function emit(
    kind: P10ConflictKind,
    refs: readonly P10ConflictAssignmentRef[],
    overlapWindow: P10ConflictOverlapWindow | null,
    description: string,
  ): void {
    const fingerprint = buildConflictFingerprint(
      options.expectedTenantId,
      kind,
      refs,
      overlapWindow,
    );
    if (seenInRun.has(fingerprint)) return;
    seenInRun.add(fingerprint);
    const priorId = existingFingerprints.get(fingerprint);
    if (priorId !== undefined) {
      deduplicatedExistingIds.push(priorId);
      return;
    }

    const rule = P10_CONFLICT_CLASSIFICATION_RULES[kind];
    const hash = shortStableHash(fingerprint);
    const conflictId = asP10ConflictId(`${P10_CONFLICT_ID_PREFIX}${hash}`);
    const conflictVersionId = asP10ConflictVersionId(`${P10_CONFLICT_VERSION_ID_PREFIX}${hash}_v1`);
    const roles = Array.from(new Set(refs.map((r) => r.assignmentRole)));

    detectedConflicts.push(
      Object.freeze({
        contractVersion: P10_CONFLICT_CONTRACT_VERSION,
        conflictId,
        conflictVersionId,
        conflictFingerprint: fingerprint,
        tenantId: options.expectedTenantId,
        tenantSource: 'auth_token',
        kind,
        category: rule.category,
        severity: rule.severity,
        detectedAtUtc: options.detectedAtUtc,
        assignmentRefs: Object.freeze([...refs]),
        overlapWindow,
        conflictingRoles: Object.freeze(roles),
        description,
        recommendations: buildRecommendations(kind),
        status: 'OPEN',
        resolution: null,
        reopenReason: null,
        provenance: Object.freeze({
          detectorVersion: P10_CONFLICT_CONTRACT_VERSION,
          sourceRef: options.sourceRef,
          detectedByActorId: options.detectedByActorId,
          actorKind: options.actorKind,
          detectedAtUtc: options.detectedAtUtc,
        }),
        supersedesConflictVersionId: null,
        biTemporal: Object.freeze({
          recordId: asP10RecordId(`prec_cnf_${hash}_r1`),
          tenantId: options.expectedTenantId,
          validTime: Object.freeze({
            validFromUtc: options.detectedAtUtc,
            validToUtc: null,
          }),
          transactionTime: Object.freeze({
            recordedAtUtc: options.detectedAtUtc,
            supersededAtUtc: null,
            isCurrentRevision: true,
          }),
          revisionNumber: 1,
          supersedesRecordId: null,
        }),
        concurrency: Object.freeze({
          schemaVersion: P10_FOUNDATION_CONTRACT_VERSION,
          aggregateVersion: 1,
          versionToken: asP10VersionToken(`v1:${hash}`),
          updatedAtUtc: options.detectedAtUtc,
          updatedByActorId: options.detectedByActorId,
          actorKind: options.actorKind,
        }),
        trace: options.trace ?? null,
        preservesOriginalEvidence: true as const,
        autoAppliesMutation: false as const,
      }),
    );
  }

  // Single-record checks
  const eligibleActive: P10TerritoryAssignmentRecord[] = [];
  for (const rec of assignments) {
    const ref = toAssignmentRef(rec);
    const subjectTenant =
      rec.subject.kind === 'CUSTOMER' ? rec.subject.customerRef.tenantId : rec.subject.tenantId;

    if (
      rec.tenantId !== options.expectedTenantId ||
      subjectTenant !== options.expectedTenantId ||
      rec.territoryRef.tenantId !== options.expectedTenantId
    ) {
      emit(
        'cross_tenant_reference',
        [ref],
        null,
        `Cross-tenant reference mismatch detected on assignment '${rec.assignmentId}'.`,
      );
      continue;
    }

    // Invalid effective dates
    const fromMs = parseIsoUtcEpochMs(rec.biTemporal.validTime.validFromUtc);
    const toVal = rec.biTemporal.validTime.validToUtc;
    const toMs = toVal === null ? null : parseIsoUtcEpochMs(toVal);
    if (fromMs === null || (toVal !== null && (toMs === null || toMs <= fromMs))) {
      emit(
        'invalid_effective_dates',
        [ref],
        null,
        `Assignment '${rec.assignmentId}' has invalid effective-date bounds.`,
      );
    }

    // Stale assignment version check
    const latestVer = options.latestVersionByAssignmentId?.get(rec.assignmentId);
    if (latestVer !== undefined && rec.concurrency.aggregateVersion < latestVer) {
      emit(
        'stale_assignment_version',
        [ref],
        null,
        `Assignment '${rec.assignmentId}' version ${rec.concurrency.aggregateVersion} is older than latest ${latestVer}.`,
      );
    }

    // Territory lifecycle compatibility check
    const territory = options.territoriesById?.get(rec.territoryRef.territoryId);
    if (territory !== undefined) {
      if (territory.tenantId !== options.expectedTenantId) {
        emit(
          'cross_tenant_reference',
          [ref],
          null,
          `Territory '${territory.territoryId}' belongs to a different tenant.`,
        );
      } else if (
        (rec.status === 'ACTIVE' || rec.status === 'DRAFT') &&
        territory.status === 'RETIRED'
      ) {
        emit(
          'invalid_territory_lifecycle',
          [ref],
          null,
          `Assignment '${rec.assignmentId}' (${rec.status}) references RETIRED territory '${territory.territoryId}'.`,
        );
      } else if (
        rec.status === 'ACTIVE' &&
        (territory.status === 'DRAFT' || territory.status === 'SUSPENDED')
      ) {
        emit(
          'invalid_territory_lifecycle',
          [ref],
          null,
          `ACTIVE assignment '${rec.assignmentId}' references '${territory.status}' territory '${territory.territoryId}'.`,
        );
      }
    }

    if (rec.status === 'ACTIVE') {
      eligibleActive.push(rec);
    }
  }

  // Pairwise overlap checks on ACTIVE same-tenant assignments using strict half-open intervals
  for (let i = 0; i < eligibleActive.length; i += 1) {
    for (let j = i + 1; j < eligibleActive.length; j += 1) {
      const a = eligibleActive[i];
      const b = eligibleActive[j];
      const overlap = computeOverlapWindow(
        a.biTemporal.validTime.validFromUtc,
        a.biTemporal.validTime.validToUtc,
        b.biTemporal.validTime.validFromUtc,
        b.biTemporal.validTime.validToUtc,
      );
      if (overlap === null) continue;

      const refs = [toAssignmentRef(a), toAssignmentRef(b)];
      const sameSubject = getSubjectCanonicalKey(a.subject) === getSubjectCanonicalKey(b.subject);

      // Two DIFFERENT employees claiming overlapping PRIMARY ownership of same territory + same role
      if (
        !sameSubject &&
        a.subject.kind === 'EMPLOYEE' &&
        b.subject.kind === 'EMPLOYEE' &&
        a.territoryRef.territoryId === b.territoryRef.territoryId &&
        a.assignmentRole === b.assignmentRole &&
        a.classification === 'PRIMARY' &&
        b.classification === 'PRIMARY'
      ) {
        emit(
          'conflicting_responsibility_ownership',
          refs,
          overlap,
          `Conflicting PRIMARY employee ownership for territory '${a.territoryRef.territoryId}' and role '${a.assignmentRole}'.`,
        );
        continue;
      }

      if (!sameSubject) continue;
      if (a.assignmentRole !== b.assignmentRole) continue;

      // Same subject + same role + overlapping valid time
      if (
        a.territoryRef.territoryId === b.territoryRef.territoryId &&
        a.classification === b.classification
      ) {
        emit(
          'duplicate_assignment',
          refs,
          overlap,
          `Duplicate overlapping '${a.classification}' assignment for role '${a.assignmentRole}' on territory '${a.territoryRef.territoryId}'.`,
        );
      } else if (a.classification === 'PRIMARY' && b.classification === 'PRIMARY') {
        emit(
          'overlapping_primary',
          refs,
          overlap,
          `Conflicting overlapping PRIMARY assignments for role '${a.assignmentRole}' across '${a.territoryRef.territoryId}' and '${b.territoryRef.territoryId}'.`,
        );
      } else if (a.classification === 'TEMPORARY' && b.classification === 'TEMPORARY') {
        emit(
          'conflicting_temporary',
          refs,
          overlap,
          `Multiple overlapping TEMPORARY assignments for role '${a.assignmentRole}' across '${a.territoryRef.territoryId}' and '${b.territoryRef.territoryId}' warrant review.`,
        );
      } else if (
        options.includeInformationalOverlaps === true &&
        (a.classification === 'SECONDARY' || b.classification === 'SECONDARY')
      ) {
        emit(
          'secondary_overlap_info',
          refs,
          overlap,
          `Legitimate overlapping SECONDARY assignment noted for role '${a.assignmentRole}'.`,
        );
      }
    }
  }

  return finalize(
    Object.freeze({
      detectedConflicts: Object.freeze(detectedConflicts),
      deduplicatedExistingIds: Object.freeze(deduplicatedExistingIds),
      totalEvaluatedAssignments: assignments.length,
      autoAppliedChanges: 0 as const,
    }),
    errors,
  );
}

// ---------------------------------------------------------------------------
// 2. Conflict Record Validator
// ---------------------------------------------------------------------------

export function validateAssignmentConflictRecord(
  record: unknown,
  expectedTenantId: string,
): P10ConflictResult<P10AssignmentConflictRecord> {
  const errors: P10ConflictError[] = [];
  if (!scanHostileInput(record, 'conflict', errors)) {
    return finalize(null as unknown as P10AssignmentConflictRecord, errors);
  }
  if (!isRecord(record)) {
    pushError(
      errors,
      P10ConflictErrorCode.MalformedInput,
      'conflict',
      'Conflict record must be an object.',
    );
    return finalize(null as unknown as P10AssignmentConflictRecord, errors);
  }
  if (record.contractVersion !== P10_CONFLICT_CONTRACT_VERSION) {
    pushError(
      errors,
      P10ConflictErrorCode.UnsupportedContractVersion,
      'conflict.contractVersion',
      `contractVersion must equal '${P10_CONFLICT_CONTRACT_VERSION}'.`,
    );
  }
  if (!isPrefixedId(record.conflictId, P10_CONFLICT_ID_PREFIX)) {
    pushError(
      errors,
      P10ConflictErrorCode.InvalidConflictId,
      'conflict.conflictId',
      `conflictId must start with '${P10_CONFLICT_ID_PREFIX}'.`,
    );
  }
  if (!isPrefixedId(record.conflictVersionId, P10_CONFLICT_VERSION_ID_PREFIX)) {
    pushError(
      errors,
      P10ConflictErrorCode.InvalidConflictId,
      'conflict.conflictVersionId',
      `conflictVersionId must start with '${P10_CONFLICT_VERSION_ID_PREFIX}'.`,
    );
  }
  if (
    typeof record.conflictFingerprint !== 'string' ||
    record.conflictFingerprint.trim().length < 5
  ) {
    pushError(
      errors,
      P10ConflictErrorCode.MalformedInput,
      'conflict.conflictFingerprint',
      'conflictFingerprint must be a non-empty deterministic key.',
    );
  }

  const tRes = validateP10TenantContext({
    tenantId: record.tenantId,
    isolationMode: 'strict_row_scoped',
    source: record.tenantSource,
  });
  if (!tRes.ok) {
    pushError(
      errors,
      P10ConflictErrorCode.FoundationValidationFailed,
      'conflict.tenantId',
      tRes.errors.map((e) => e.message).join('; '),
    );
  } else if (record.tenantId !== expectedTenantId) {
    pushError(
      errors,
      P10ConflictErrorCode.CrossTenantReference,
      'conflict.tenantId',
      'Cross-tenant conflict record rejected.',
    );
  }

  if (typeof record.kind !== 'string' || !VALID_KINDS.has(record.kind)) {
    pushError(
      errors,
      P10ConflictErrorCode.ClassificationMismatch,
      'conflict.kind',
      `Unsupported conflict kind '${String(record.kind)}'.`,
    );
  } else {
    const rule = P10_CONFLICT_CLASSIFICATION_RULES[record.kind as P10ConflictKind];
    if (record.category !== rule.category || record.severity !== rule.severity) {
      pushError(
        errors,
        P10ConflictErrorCode.ClassificationMismatch,
        'conflict.category',
        `Conflict kind '${record.kind}' requires category '${rule.category}' and severity '${rule.severity}'.`,
      );
    }
  }

  if (typeof record.detectedAtUtc !== 'string' || !isValidIsoUtcTimestamp(record.detectedAtUtc)) {
    pushError(
      errors,
      P10ConflictErrorCode.InvalidTemporalWindow,
      'conflict.detectedAtUtc',
      'detectedAtUtc must be a valid ISO-8601 UTC timestamp.',
    );
  }

  if (!Array.isArray(record.assignmentRefs) || record.assignmentRefs.length === 0) {
    pushError(
      errors,
      P10ConflictErrorCode.MalformedInput,
      'conflict.assignmentRefs',
      'assignmentRefs must contain at least one assignment reference.',
    );
  } else {
    for (let i = 0; i < record.assignmentRefs.length; i += 1) {
      const ref = record.assignmentRefs[i];
      if (!isRecord(ref)) {
        pushError(
          errors,
          P10ConflictErrorCode.MalformedInput,
          `conflict.assignmentRefs[${i}]`,
          'Assignment ref must be an object.',
        );
        continue;
      }
      const terRes = validateP10Identifier(
        ref.territoryId,
        'p10_territory',
        `conflict.assignmentRefs[${i}].territoryId`,
      );
      if (!terRes.ok) {
        pushError(
          errors,
          P10ConflictErrorCode.MalformedInput,
          `conflict.assignmentRefs[${i}].territoryId`,
          'Invalid territoryId in assignment ref.',
        );
      }
      if (
        typeof ref.aggregateVersion !== 'number' ||
        !Number.isSafeInteger(ref.aggregateVersion) ||
        ref.aggregateVersion < 1
      ) {
        pushError(
          errors,
          P10ConflictErrorCode.VersionConflict,
          `conflict.assignmentRefs[${i}].aggregateVersion`,
          'aggregateVersion must be a positive safe integer.',
        );
      }
    }
  }

  if (record.overlapWindow !== null) {
    if (!isRecord(record.overlapWindow)) {
      pushError(
        errors,
        P10ConflictErrorCode.InvalidTemporalWindow,
        'conflict.overlapWindow',
        'overlapWindow must be an object or null.',
      );
    } else {
      const sMs = parseIsoUtcEpochMs(record.overlapWindow.overlapStartUtc);
      const eVal = record.overlapWindow.overlapEndUtc;
      if (sMs === null) {
        pushError(
          errors,
          P10ConflictErrorCode.InvalidTemporalWindow,
          'conflict.overlapWindow.overlapStartUtc',
          'overlapStartUtc must be a valid ISO-8601 UTC timestamp.',
        );
      }
      if (eVal !== null) {
        const eMs = parseIsoUtcEpochMs(eVal);
        if (eMs === null || (sMs !== null && eMs <= sMs)) {
          pushError(
            errors,
            P10ConflictErrorCode.InvalidTemporalWindow,
            'conflict.overlapWindow.overlapEndUtc',
            'overlapEndUtc must be null or strictly greater than overlapStartUtc.',
          );
        }
      }
    }
  }

  if (!Array.isArray(record.recommendations)) {
    pushError(
      errors,
      P10ConflictErrorCode.InvalidRecommendation,
      'conflict.recommendations',
      'recommendations must be an array.',
    );
  } else {
    for (let i = 0; i < record.recommendations.length; i += 1) {
      const rec = record.recommendations[i];
      if (!isRecord(rec)) {
        pushError(
          errors,
          P10ConflictErrorCode.InvalidRecommendation,
          `conflict.recommendations[${i}]`,
          'Recommendation must be an object.',
        );
        continue;
      }
      if (typeof rec.action !== 'string' || !VALID_REC_ACTIONS.has(rec.action)) {
        pushError(
          errors,
          P10ConflictErrorCode.InvalidRecommendation,
          `conflict.recommendations[${i}].action`,
          `Unsupported recommendation action '${String(rec.action)}'.`,
        );
      }
      if (rec.isAdvisoryOnly !== true || rec.autoAppliesMutation !== false) {
        pushError(
          errors,
          P10ConflictErrorCode.AutoResolutionForbidden,
          `conflict.recommendations[${i}]`,
          'Recommendations must remain strictly advisory (isAdvisoryOnly: true, autoAppliesMutation: false).',
        );
      }
    }
  }

  if (typeof record.status !== 'string' || !VALID_STATUSES.has(record.status)) {
    pushError(
      errors,
      P10ConflictErrorCode.InvalidLifecycleStatus,
      'conflict.status',
      `Unsupported conflict status '${String(record.status)}'.`,
    );
  } else if (record.status === 'RESOLVED' || record.status === 'DISMISSED') {
    validateResolutionMetadata(record.resolution, 'conflict.resolution', errors);
  } else if (record.status === 'REOPENED') {
    if (
      typeof record.reopenReason !== 'string' ||
      record.reopenReason.trim().length < 3 ||
      CONTROL_CHAR_REGEX.test(record.reopenReason)
    ) {
      pushError(
        errors,
        P10ConflictErrorCode.MissingReopenReason,
        'conflict.reopenReason',
        'REOPENED conflict requires an explicit reopenReason.',
      );
    }
  }

  if (!isRecord(record.provenance)) {
    pushError(
      errors,
      P10ConflictErrorCode.MissingProvenance,
      'conflict.provenance',
      'provenance metadata object is required.',
    );
  } else if (
    typeof record.provenance.sourceRef !== 'string' ||
    record.provenance.sourceRef.trim().length < 3 ||
    typeof record.provenance.detectedByActorId !== 'string' ||
    !SAFE_ACTOR_REGEX.test(record.provenance.detectedByActorId) ||
    typeof record.provenance.detectedAtUtc !== 'string' ||
    !isValidIsoUtcTimestamp(record.provenance.detectedAtUtc)
  ) {
    pushError(
      errors,
      P10ConflictErrorCode.MissingProvenance,
      'conflict.provenance',
      'Invalid provenance fields on conflict record.',
    );
  }

  const btRes = validateP10BiTemporalMetadata(record.biTemporal, expectedTenantId);
  if (!btRes.ok) {
    pushError(
      errors,
      P10ConflictErrorCode.FoundationValidationFailed,
      'conflict.biTemporal',
      btRes.errors.map((e) => e.message).join('; '),
    );
  }

  const concRes = validateP10ConcurrencyMetadata(record.concurrency);
  if (!concRes.ok) {
    const hasAi = concRes.errors.some((e) => e.code === 'P10_AI_ACTOR_FORBIDDEN');
    pushError(
      errors,
      hasAi ? P10ConflictErrorCode.AiActorForbidden : P10ConflictErrorCode.VersionConflict,
      'conflict.concurrency',
      concRes.errors.map((e) => e.message).join('; '),
    );
  }

  if (record.trace !== null) {
    const traceRes = validateP10TraceContext(record.trace);
    if (!traceRes.ok) {
      pushError(
        errors,
        P10ConflictErrorCode.FoundationValidationFailed,
        'conflict.trace',
        traceRes.errors.map((e) => e.message).join('; '),
      );
    }
  }

  if (record.preservesOriginalEvidence !== true) {
    pushError(
      errors,
      P10ConflictErrorCode.HistoricalEvidenceTampered,
      'conflict.preservesOriginalEvidence',
      'preservesOriginalEvidence must remain strictly true.',
    );
  }
  if (record.autoAppliesMutation !== false) {
    pushError(
      errors,
      P10ConflictErrorCode.AutoResolutionForbidden,
      'conflict.autoAppliesMutation',
      'Conflict records cannot claim automatic assignment mutation.',
    );
  }

  return finalize(record as unknown as P10AssignmentConflictRecord, errors);
}

function validateResolutionMetadata(
  res: unknown,
  path: string,
  errors: P10ConflictError[],
): void {
  if (!isRecord(res)) {
    pushError(
      errors,
      P10ConflictErrorCode.InvalidResolutionMetadata,
      path,
      'resolution metadata object is required for RESOLVED/DISMISSED status.',
    );
    return;
  }
  if (
    typeof res.selectedRecommendation !== 'string' ||
    !VALID_REC_ACTIONS.has(res.selectedRecommendation)
  ) {
    pushError(
      errors,
      P10ConflictErrorCode.InvalidRecommendation,
      `${path}.selectedRecommendation`,
      'Invalid selectedRecommendation.',
    );
  }
  if (
    typeof res.resolutionReason !== 'string' ||
    res.resolutionReason.trim().length < 3 ||
    CONTROL_CHAR_REGEX.test(res.resolutionReason)
  ) {
    pushError(
      errors,
      P10ConflictErrorCode.InvalidResolutionMetadata,
      `${path}.resolutionReason`,
      'resolutionReason must be a safe non-empty string.',
    );
  }
  if (
    typeof res.evidenceRef !== 'string' ||
    res.evidenceRef.trim().length < 3 ||
    CONTROL_CHAR_REGEX.test(res.evidenceRef)
  ) {
    pushError(
      errors,
      P10ConflictErrorCode.InvalidResolutionMetadata,
      `${path}.evidenceRef`,
      'evidenceRef must be a safe non-empty string.',
    );
  }
  if (typeof res.resolvedAtUtc !== 'string' || !isValidIsoUtcTimestamp(res.resolvedAtUtc)) {
    pushError(
      errors,
      P10ConflictErrorCode.InvalidResolutionMetadata,
      `${path}.resolvedAtUtc`,
      'resolvedAtUtc must be a valid ISO-8601 UTC timestamp.',
    );
  }
  if (typeof res.resolvedByActorId !== 'string' || !SAFE_ACTOR_REGEX.test(res.resolvedByActorId)) {
    pushError(
      errors,
      P10ConflictErrorCode.InvalidResolutionMetadata,
      `${path}.resolvedByActorId`,
      'Invalid resolvedByActorId.',
    );
  }
  if (res.actorKind === ActorKind.AiAgent) {
    pushError(
      errors,
      P10ConflictErrorCode.AiActorForbidden,
      `${path}.actorKind`,
      'AI agents cannot resolve or dismiss conflicts.',
    );
  } else if (
    res.actorKind !== ActorKind.HumanUser &&
    res.actorKind !== ActorKind.ServiceAccount
  ) {
    pushError(
      errors,
      P10ConflictErrorCode.InvalidResolutionMetadata,
      `${path}.actorKind`,
      'Unsupported resolution actorKind.',
    );
  }
  if (res.autoApplied !== false) {
    pushError(
      errors,
      P10ConflictErrorCode.AutoResolutionForbidden,
      `${path}.autoApplied`,
      'Automatic conflict resolution is strictly forbidden (autoApplied must be false).',
    );
  }
}

// ---------------------------------------------------------------------------
// 3. Conflict Lifecycle Transition Validator
// ---------------------------------------------------------------------------

export function validateConflictLifecycleTransition(
  input: P10ConflictTransitionInput,
): P10ConflictResult<P10ConflictLifecycleStatus> {
  const errors: P10ConflictError[] = [];
  if (!scanHostileInput(input, 'transition', errors)) {
    return finalize('OPEN', errors);
  }
  const from = input.record.status;
  const to = input.targetStatus;

  if (!VALID_STATUSES.has(from) || !VALID_STATUSES.has(to)) {
    pushError(
      errors,
      P10ConflictErrorCode.InvalidLifecycleStatus,
      'transition.status',
      `Unsupported lifecycle transition '${String(from)}' -> '${String(to)}'.`,
    );
    return finalize(to, errors);
  }
  if (input.actorKind === ActorKind.AiAgent) {
    pushError(
      errors,
      P10ConflictErrorCode.AiActorForbidden,
      'transition.actorKind',
      'AI agents cannot execute conflict lifecycle transitions.',
    );
  }
  if (!isValidIsoUtcTimestamp(input.transitionedAtUtc)) {
    pushError(
      errors,
      P10ConflictErrorCode.InvalidTemporalWindow,
      'transition.transitionedAtUtc',
      'transitionedAtUtc must be a valid ISO-8601 UTC timestamp.',
    );
  }
  if (!SAFE_ACTOR_REGEX.test(input.transitionedByActorId)) {
    pushError(
      errors,
      P10ConflictErrorCode.MalformedInput,
      'transition.transitionedByActorId',
      'Invalid transitionedByActorId.',
    );
  }
  if (!P10_CONFLICT_LIFECYCLE_TRANSITIONS[from].includes(to)) {
    pushError(
      errors,
      P10ConflictErrorCode.InvalidLifecycleTransition,
      'transition.targetStatus',
      `Transition '${from}' -> '${to}' is not permitted.`,
    );
  }
  if (to === 'RESOLVED' || to === 'DISMISSED') {
    validateResolutionMetadata(input.resolution, 'transition.resolution', errors);
  }
  if (
    to === 'REOPENED' &&
    (typeof input.reopenReason !== 'string' ||
      input.reopenReason.trim().length < 3 ||
      CONTROL_CHAR_REGEX.test(input.reopenReason))
  ) {
    pushError(
      errors,
      P10ConflictErrorCode.MissingReopenReason,
      'transition.reopenReason',
      'Reopening a conflict requires an explicit reopenReason.',
    );
  }

  return finalize(to, errors);
}

// ---------------------------------------------------------------------------
// 4. Conflict History Integrity Validator (Immutable Original Evidence)
// ---------------------------------------------------------------------------

export function validateConflictVersionUpdate(
  prior: P10AssignmentConflictRecord,
  next: P10AssignmentConflictRecord,
): P10ConflictResult<P10AssignmentConflictRecord> {
  const errors: P10ConflictError[] = [];
  const pRes = validateAssignmentConflictRecord(prior, prior.tenantId);
  if (!pRes.ok) errors.push(...pRes.errors);
  const nRes = validateAssignmentConflictRecord(next, prior.tenantId);
  if (!nRes.ok) errors.push(...nRes.errors);

  if (next.conflictId !== prior.conflictId) {
    pushError(
      errors,
      P10ConflictErrorCode.HistoricalRewriteForbidden,
      'next.conflictId',
      'Version update must preserve conflictId.',
    );
  }
  if (
    next.conflictFingerprint !== prior.conflictFingerprint ||
    next.kind !== prior.kind ||
    next.category !== prior.category ||
    next.severity !== prior.severity ||
    next.detectedAtUtc !== prior.detectedAtUtc ||
    JSON.stringify(next.assignmentRefs) !== JSON.stringify(prior.assignmentRefs) ||
    JSON.stringify(next.overlapWindow) !== JSON.stringify(prior.overlapWindow)
  ) {
    pushError(
      errors,
      P10ConflictErrorCode.HistoricalEvidenceTampered,
      'next',
      'Original conflict evidence (fingerprint, kind, category, severity, detectedAtUtc, assignmentRefs, overlapWindow) is immutable.',
    );
  }
  if (next.conflictVersionId === prior.conflictVersionId) {
    pushError(
      errors,
      P10ConflictErrorCode.HistoricalRewriteForbidden,
      'next.conflictVersionId',
      'New conflict version must use a distinct conflictVersionId.',
    );
  }
  if (next.supersedesConflictVersionId !== prior.conflictVersionId) {
    pushError(
      errors,
      P10ConflictErrorCode.HistoricalRewriteForbidden,
      'next.supersedesConflictVersionId',
      `New conflict version must explicitly supersede '${prior.conflictVersionId}'.`,
    );
  }

  const btRes = validateP10HistoricalRevisionAppend(prior.biTemporal, next.biTemporal);
  if (!btRes.ok) {
    pushError(
      errors,
      P10ConflictErrorCode.HistoricalRewriteForbidden,
      'next.biTemporal',
      btRes.errors.map((e) => e.message).join('; '),
    );
  }

  const concRes = validateP10ConcurrencyMetadata(next.concurrency, prior.concurrency);
  if (!concRes.ok) {
    const hasAi = concRes.errors.some((e) => e.code === 'P10_AI_ACTOR_FORBIDDEN');
    pushError(
      errors,
      hasAi ? P10ConflictErrorCode.AiActorForbidden : P10ConflictErrorCode.VersionConflict,
      'next.concurrency',
      concRes.errors.map((e) => e.message).join('; '),
    );
  }

  if (prior.status !== next.status) {
    const trRes = validateConflictLifecycleTransition({
      record: prior,
      targetStatus: next.status,
      transitionedAtUtc: next.concurrency.updatedAtUtc,
      transitionedByActorId: next.concurrency.updatedByActorId,
      actorKind: next.concurrency.actorKind,
      resolution: next.resolution,
      reopenReason: next.reopenReason,
    });
    if (!trRes.ok) errors.push(...trRes.errors);
  }

  return finalize(next, errors);
}
