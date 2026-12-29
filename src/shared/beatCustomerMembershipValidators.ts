/**
 * P10.08 — Pure, Deterministic Beat Customer Membership & Sequencing Validators.
 *
 * DB-agnostic, isomorphic, non-mutating validators layered on P10.01–P10.07.
 * Zero `Date.now`, `new Date`, `Math.random`, `parseFloat`, route optimization,
 * travel-time calculations, DOM, or Node I/O.
 * Deep-import only; `src/shared/index.ts` is intentionally NOT modified.
 */

import {
  P10_BEAT_MEMBERSHIP_CONTRACT_VERSION,
  P10_BEAT_MEMBERSHIP_ID_PREFIX,
  P10_BEAT_MEMBERSHIP_LIFECYCLE_STATUSES,
  P10_BEAT_MEMBERSHIP_LIFECYCLE_TRANSITIONS,
  P10_BEAT_MEMBERSHIP_RELATIONSHIP_TYPES,
  P10_BEAT_MEMBERSHIP_TERMINAL_STATUSES,
  P10_BEAT_MEMBERSHIP_VERSION_ID_PREFIX,
  P10_BEAT_SEQUENCE_HISTORY_ID_PREFIX,
  P10_BEAT_SEQUENCE_MODES,
  P10_MAX_MEMBERSHIP_REASON_LENGTH,
  P10_MAX_SEQUENCE_HISTORY_ENTRIES,
  P10_MAX_SEQUENCE_POSITION,
  P10BeatMembershipErrorCode,
  type P10BeatCustomerMembershipRecord,
  type P10BeatMembershipCompatibleOverlap,
  type P10BeatMembershipError,
  type P10BeatMembershipLifecycleStatus,
  type P10BeatMembershipResult,
  type P10BeatMembershipSetSummary,
  type P10BeatMembershipTransitionInput,
  type P10BeatMembershipValidationContext,
  type P10BeatSequenceHistoryEntry,
} from './beatCustomerMembershipContracts.ts';
import {
  P10_BEAT_VERSION_ID_PREFIX,
  type P10BeatDefinitionRecord,
} from './beatDefinitionContracts.ts';
import { P10SourceDomain } from './fieldSalesFoundationContracts.ts';
import {
  validateP10BiTemporalMetadata,
  validateP10ConcurrencyMetadata,
  validateP10ExternalEntityRef,
  validateP10HistoricalRevisionAppend,
  validateP10Identifier,
  validateP10TenantContext,
  validateP10TraceContext,
} from './fieldSalesFoundationValidators.ts';
import { FORBIDDEN_PROTOTYPE_KEYS } from './inventoryEvidenceContracts.ts';
import { ActorKind } from './security.ts';
import type { P10TerritoryAssignmentRecord } from './territoryAssignmentContracts.ts';
import type { P10TerritoryRecord } from './territoryHierarchyContracts.ts';
import { isValidIsoUtcTimestamp } from './vanSalesValidators.ts';

const MAX_SCAN_DEPTH = 14;
const MAX_SCAN_NODES = 6_000;
const CONTROL_CHAR_REGEX = /[\u0000-\u001f\u007f]/;
const SAFE_ID_BODY_REGEX = /^[A-Za-z0-9._-]{3,120}$/;
const SAFE_EXT_ID_REGEX = /^[A-Za-z0-9._:/-]{3,128}$/;
const SAFE_ACTOR_REGEX = /^[A-Za-z0-9._:-]{3,128}$/;

const VALID_RELATIONSHIPS: ReadonlySet<string> = new Set(P10_BEAT_MEMBERSHIP_RELATIONSHIP_TYPES);
const VALID_STATUSES: ReadonlySet<string> = new Set(P10_BEAT_MEMBERSHIP_LIFECYCLE_STATUSES);
const VALID_SEQUENCE_MODES: ReadonlySet<string> = new Set(P10_BEAT_SEQUENCE_MODES);
const VALID_SOURCE_KINDS: ReadonlySet<string> = new Set([
  'manual_curation',
  'territory_alignment',
  'sequence_amendment',
  'van_sales_projection',
  'external_import',
]);

function pushError(
  errors: P10BeatMembershipError[],
  code: P10BeatMembershipErrorCode,
  path: string,
  message: string,
): void {
  errors.push({ code, path, message });
}

function finalize<T>(value: T, errors: P10BeatMembershipError[]): P10BeatMembershipResult<T> {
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

/**
 * Pure UTC ISO-8601 (`YYYY-MM-DDTHH:mm:ss(.sss)?Z`) to epoch milliseconds
 * without `Date.now()` or `new Date()`.
 */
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

/**
 * Half-open interval overlap check: `[aFrom, aTo) ∩ [bFrom, bTo) ≠ ∅`.
 * `null` end denotes open-ended (`+∞`). Exact abutment (`aTo === bFrom`) returns `false`.
 */
function validTimesOverlap(
  aFromIso: string,
  aToIso: string | null,
  bFromIso: string,
  bToIso: string | null,
): boolean {
  const aFrom = parseIsoUtcEpochMs(aFromIso);
  const bFrom = parseIsoUtcEpochMs(bFromIso);
  if (aFrom === null || bFrom === null) return false;
  const aTo = aToIso === null ? Number.POSITIVE_INFINITY : parseIsoUtcEpochMs(aToIso);
  const bTo = bToIso === null ? Number.POSITIVE_INFINITY : parseIsoUtcEpochMs(bToIso);
  if (aTo === null || bTo === null) return false;
  return aFrom < bTo && bFrom < aTo;
}

function scanHostileInput(
  root: unknown,
  rootPath: string,
  errors: P10BeatMembershipError[],
): boolean {
  let nodeCount = 0;
  const inStack = new WeakSet<object>();
  let ok = true;

  function visit(node: unknown, path: string, depth: number): void {
    if (!ok) return;
    if (depth > MAX_SCAN_DEPTH) {
      pushError(errors, P10BeatMembershipErrorCode.HostileInput, path, 'Max scan depth exceeded.');
      ok = false;
      return;
    }
    if (typeof node === 'symbol' || typeof node === 'function') {
      pushError(
        errors,
        P10BeatMembershipErrorCode.HostileInput,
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
        P10BeatMembershipErrorCode.HostileInput,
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
        P10BeatMembershipErrorCode.HostileInput,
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
        P10BeatMembershipErrorCode.HostileInput,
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
          P10BeatMembershipErrorCode.HostileInput,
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
          P10BeatMembershipErrorCode.HostileInput,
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

function getCustomerCanonicalKey(rec: P10BeatCustomerMembershipRecord): string {
  const outlet = rec.customerRef.outletId ?? 'none';
  return `${rec.customerRef.partyId}:${rec.customerRef.customerId}:${outlet}`;
}

function getBeatVersionKey(rec: P10BeatCustomerMembershipRecord): string {
  return `${rec.beatRef.beatId}:${rec.beatRef.beatVersionId}`;
}

function validateCustomerRef(
  ref: unknown,
  expectedTenantId: string,
  path: string,
  errors: P10BeatMembershipError[],
): void {
  if (!isRecord(ref)) {
    pushError(
      errors,
      P10BeatMembershipErrorCode.InvalidCustomerReference,
      path,
      'customerRef object is required.',
    );
    return;
  }
  const tRes = validateP10TenantContext({
    tenantId: ref.tenantId,
    isolationMode: 'strict_row_scoped',
    source: ref.tenantSource,
  });
  if (!tRes.ok) {
    pushError(
      errors,
      P10BeatMembershipErrorCode.InvalidCustomerReference,
      `${path}.tenantId`,
      tRes.errors.map((e) => e.message).join('; '),
    );
  } else if (ref.tenantId !== expectedTenantId) {
    pushError(
      errors,
      P10BeatMembershipErrorCode.CrossTenantReference,
      `${path}.tenantId`,
      `Cross-tenant customer reference rejected ('${String(ref.tenantId)}' !== '${expectedTenantId}').`,
    );
  }
  if (typeof ref.partyId !== 'string' || !SAFE_EXT_ID_REGEX.test(ref.partyId)) {
    pushError(
      errors,
      P10BeatMembershipErrorCode.InvalidCustomerReference,
      `${path}.partyId`,
      'Invalid P5 partyId.',
    );
  }
  if (typeof ref.customerId !== 'string' || !SAFE_EXT_ID_REGEX.test(ref.customerId)) {
    pushError(
      errors,
      P10BeatMembershipErrorCode.InvalidCustomerReference,
      `${path}.customerId`,
      'Invalid P5 customerId.',
    );
  }
  if (
    ref.outletId !== null &&
    (typeof ref.outletId !== 'string' || !SAFE_EXT_ID_REGEX.test(ref.outletId))
  ) {
    pushError(
      errors,
      P10BeatMembershipErrorCode.InvalidCustomerReference,
      `${path}.outletId`,
      'Invalid P5 outletId.',
    );
  }
  const p5Res = validateP10ExternalEntityRef(ref.p5SourceRef, expectedTenantId);
  if (!p5Res.ok) {
    const hasCross = p5Res.errors.some((e) => e.code === 'P10_CROSS_TENANT_REFERENCE');
    pushError(
      errors,
      hasCross
        ? P10BeatMembershipErrorCode.CrossTenantReference
        : P10BeatMembershipErrorCode.InvalidCustomerReference,
      `${path}.p5SourceRef`,
      p5Res.errors.map((e) => e.message).join('; '),
    );
  } else if (p5Res.value.sourceDomain !== P10SourceDomain.P5_PartyIdentity) {
    pushError(
      errors,
      P10BeatMembershipErrorCode.InvalidCustomerReference,
      `${path}.p5SourceRef.sourceDomain`,
      'customerRef.p5SourceRef.sourceDomain must be P5_PartyIdentity.',
    );
  } else if (p5Res.value.sourceEntityId !== ref.customerId) {
    pushError(
      errors,
      P10BeatMembershipErrorCode.InvalidCustomerReference,
      `${path}.p5SourceRef.sourceEntityId`,
      'p5SourceRef.sourceEntityId must match customerRef.customerId.',
    );
  }
  if (ref.ownsCustomerIdentity !== false || ref.coordinatesEstablishIdentity !== false) {
    pushError(
      errors,
      P10BeatMembershipErrorCode.IdentityOwnershipClaimForbidden,
      path,
      'Membership cannot claim customer identity ownership or coordinate-based identity.',
    );
  }
}

function validateBeatAndTerritoryAssociation(
  beatRef: unknown,
  membershipStatus: unknown,
  expectedTenantId: string,
  context: P10BeatMembershipValidationContext,
  recordForAssignmentCheck: Record<string, unknown> | null,
  errors: P10BeatMembershipError[],
): void {
  if (!isRecord(beatRef)) {
    pushError(
      errors,
      P10BeatMembershipErrorCode.InvalidBeatReference,
      'membership.beatRef',
      'beatRef object is required.',
    );
    return;
  }

  const tRes = validateP10TenantContext({
    tenantId: beatRef.tenantId,
    isolationMode: 'strict_row_scoped',
    source: beatRef.tenantSource,
  });
  if (!tRes.ok) {
    pushError(
      errors,
      P10BeatMembershipErrorCode.InvalidBeatReference,
      'membership.beatRef.tenantId',
      tRes.errors.map((e) => e.message).join('; '),
    );
  } else if (beatRef.tenantId !== expectedTenantId) {
    pushError(
      errors,
      P10BeatMembershipErrorCode.CrossTenantReference,
      'membership.beatRef.tenantId',
      `Cross-tenant beat reference rejected ('${String(beatRef.tenantId)}' !== '${expectedTenantId}').`,
    );
  }

  const beatIdRes = validateP10Identifier(beatRef.beatId, 'p10_beat', 'membership.beatRef.beatId');
  if (!beatIdRes.ok) {
    pushError(
      errors,
      P10BeatMembershipErrorCode.InvalidBeatReference,
      'membership.beatRef.beatId',
      beatIdRes.errors.map((e) => e.message).join('; '),
    );
  }
  if (!isPrefixedId(beatRef.beatVersionId, P10_BEAT_VERSION_ID_PREFIX)) {
    pushError(
      errors,
      P10BeatMembershipErrorCode.InvalidBeatReference,
      'membership.beatRef.beatVersionId',
      `beatVersionId must start with '${P10_BEAT_VERSION_ID_PREFIX}'.`,
    );
  }
  const terIdRes = validateP10Identifier(
    beatRef.territoryId,
    'p10_territory',
    'membership.beatRef.territoryId',
  );
  if (!terIdRes.ok) {
    pushError(
      errors,
      P10BeatMembershipErrorCode.InvalidBeatReference,
      'membership.beatRef.territoryId',
      terIdRes.errors.map((e) => e.message).join('; '),
    );
  }

  const isHistoricalStatus = membershipStatus === 'SUPERSEDED' || membershipStatus === 'REMOVED';
  const beat: P10BeatDefinitionRecord | undefined = context.beat;
  if (beat !== undefined) {
    if (beat.tenantId !== expectedTenantId) {
      pushError(
        errors,
        P10BeatMembershipErrorCode.CrossTenantReference,
        'context.beat.tenantId',
        'Resolved P10BeatDefinitionRecord belongs to a different tenant.',
      );
    }
    if (beat.beatId !== beatRef.beatId || beat.beatVersionId !== beatRef.beatVersionId) {
      pushError(
        errors,
        P10BeatMembershipErrorCode.InvalidBeatReference,
        'membership.beatRef',
        'beatRef does not match provided P10BeatDefinitionRecord identity/version.',
      );
    }
    if (beat.territoryRef.territoryId !== beatRef.territoryId) {
      pushError(
        errors,
        P10BeatMembershipErrorCode.TerritoryIncompatible,
        'membership.beatRef.territoryId',
        'beatRef.territoryId does not match the Beat territory reference.',
      );
    }
    if (!isHistoricalStatus && beat.status === 'RETIRED') {
      pushError(
        errors,
        P10BeatMembershipErrorCode.BeatLifecycleIncompatible,
        'context.beat.status',
        `Non-historical membership ('${String(membershipStatus)}') cannot attach to a RETIRED beat.`,
      );
    }
    if (
      membershipStatus === 'ACTIVE' &&
      (beat.status === 'DRAFT' || beat.status === 'VALIDATING')
    ) {
      pushError(
        errors,
        P10BeatMembershipErrorCode.BeatLifecycleIncompatible,
        'context.beat.status',
        `ACTIVE membership requires a PUBLISHED or ACTIVE beat (received '${beat.status}').`,
      );
    }
  }

  const territory: P10TerritoryRecord | undefined = context.territory;
  if (territory !== undefined) {
    if (territory.tenantId !== expectedTenantId) {
      pushError(
        errors,
        P10BeatMembershipErrorCode.CrossTenantReference,
        'context.territory.tenantId',
        'Resolved P10TerritoryRecord belongs to a different tenant.',
      );
    }
    if (territory.territoryId !== beatRef.territoryId) {
      pushError(
        errors,
        P10BeatMembershipErrorCode.TerritoryIncompatible,
        'membership.beatRef.territoryId',
        'beatRef.territoryId does not match provided P10TerritoryRecord.',
      );
    }
    if (!isHistoricalStatus && territory.status === 'RETIRED') {
      pushError(
        errors,
        P10BeatMembershipErrorCode.TerritoryLifecycleIncompatible,
        'context.territory.status',
        `Non-historical membership ('${String(membershipStatus)}') cannot reference a RETIRED territory.`,
      );
    }
    if (
      membershipStatus === 'ACTIVE' &&
      (territory.status === 'DRAFT' || territory.status === 'SUSPENDED')
    ) {
      pushError(
        errors,
        P10BeatMembershipErrorCode.TerritoryLifecycleIncompatible,
        'context.territory.status',
        `ACTIVE membership cannot reference a '${territory.status}' territory.`,
      );
    }
  }

  // Optional customer territory-assignment compatibility check
  const assignments: readonly P10TerritoryAssignmentRecord[] | undefined =
    context.customerTerritoryAssignments;
  if (
    assignments !== undefined &&
    membershipStatus === 'ACTIVE' &&
    recordForAssignmentCheck !== null &&
    isRecord(recordForAssignmentCheck.customerRef) &&
    isRecord(recordForAssignmentCheck.biTemporal) &&
    isRecord(recordForAssignmentCheck.biTemporal.validTime)
  ) {
    const cust = recordForAssignmentCheck.customerRef;
    const vt = recordForAssignmentCheck.biTemporal.validTime;
    const mFrom = vt.validFromUtc;
    const mTo = vt.validToUtc;
    if (typeof mFrom === 'string' && (mTo === null || typeof mTo === 'string')) {
      const hasCompatible = assignments.some((a) => {
        if (a.tenantId !== expectedTenantId) return false;
        if (a.status !== 'ACTIVE') return false;
        if (a.subject.kind !== 'CUSTOMER') return false;
        if (
          a.subject.customerRef.partyId !== cust.partyId ||
          a.subject.customerRef.customerId !== cust.customerId ||
          a.subject.customerRef.outletId !== cust.outletId
        ) {
          return false;
        }
        if (a.territoryRef.territoryId !== beatRef.territoryId) return false;
        return validTimesOverlap(
          a.biTemporal.validTime.validFromUtc,
          a.biTemporal.validTime.validToUtc,
          mFrom,
          mTo,
        );
      });
      if (!hasCompatible) {
        pushError(
          errors,
          P10BeatMembershipErrorCode.TerritoryIncompatible,
          'context.customerTerritoryAssignments',
          `ACTIVE membership for customer '${String(cust.customerId)}' has no overlapping ACTIVE territory assignment in '${String(beatRef.territoryId)}'.`,
        );
      }
    }
  }
}

function validateAmendmentMetadata(
  meta: unknown,
  path: string,
  errors: P10BeatMembershipError[],
): boolean {
  if (!isRecord(meta)) {
    pushError(
      errors,
      P10BeatMembershipErrorCode.MissingAmendmentMetadata,
      path,
      'amendmentMetadata object is required.',
    );
    return false;
  }
  let ok = true;
  if (!isSafeText(meta.amendmentReason, 3, P10_MAX_MEMBERSHIP_REASON_LENGTH)) {
    pushError(
      errors,
      P10BeatMembershipErrorCode.MissingAmendmentMetadata,
      `${path}.amendmentReason`,
      'amendmentReason must be a safe non-empty string.',
    );
    ok = false;
  }
  if (typeof meta.amendedAtUtc !== 'string' || !isValidIsoUtcTimestamp(meta.amendedAtUtc)) {
    pushError(
      errors,
      P10BeatMembershipErrorCode.MissingAmendmentMetadata,
      `${path}.amendedAtUtc`,
      'amendedAtUtc must be a valid ISO-8601 UTC timestamp.',
    );
    ok = false;
  }
  if (typeof meta.amendedByActorId !== 'string' || !SAFE_ACTOR_REGEX.test(meta.amendedByActorId)) {
    pushError(
      errors,
      P10BeatMembershipErrorCode.MissingAmendmentMetadata,
      `${path}.amendedByActorId`,
      'amendedByActorId must be a valid actor identifier.',
    );
    ok = false;
  }
  if (meta.actorKind === ActorKind.AiAgent) {
    pushError(
      errors,
      P10BeatMembershipErrorCode.AiActorForbidden,
      `${path}.actorKind`,
      'AI agents cannot author membership or sequence amendments.',
    );
    ok = false;
  } else if (
    meta.actorKind !== ActorKind.HumanUser &&
    meta.actorKind !== ActorKind.ServiceAccount
  ) {
    pushError(
      errors,
      P10BeatMembershipErrorCode.MissingAmendmentMetadata,
      `${path}.actorKind`,
      'Unsupported amendment actorKind.',
    );
    ok = false;
  }
  if (meta.preservesPriorVersion !== true) {
    pushError(
      errors,
      P10BeatMembershipErrorCode.HistoricalRewriteForbidden,
      `${path}.preservesPriorVersion`,
      'preservesPriorVersion must remain strictly true.',
    );
    ok = false;
  }
  return ok;
}

function validateSequencePositionValue(
  mode: unknown,
  position: unknown,
  path: string,
  errors: P10BeatMembershipError[],
): boolean {
  if (mode === 'SEQUENCED') {
    if (
      typeof position !== 'number' ||
      !Number.isInteger(position) ||
      !Number.isSafeInteger(position) ||
      position < 1 ||
      position > P10_MAX_SEQUENCE_POSITION
    ) {
      pushError(
        errors,
        P10BeatMembershipErrorCode.InvalidSequencePosition,
        path,
        `SEQUENCED position must be an integer between 1 and ${P10_MAX_SEQUENCE_POSITION}.`,
      );
      return false;
    }
    return true;
  }
  if (mode === 'UNSEQUENCED') {
    if (position !== null) {
      pushError(
        errors,
        P10BeatMembershipErrorCode.InvalidSequencePosition,
        path,
        'UNSEQUENCED entry must have sequencePosition === null.',
      );
      return false;
    }
    return true;
  }
  pushError(
    errors,
    P10BeatMembershipErrorCode.InvalidSequencePosition,
    path,
    `Unsupported sequenceMode '${String(mode)}'.`,
  );
  return false;
}

function validateSequenceHistoryEntries(
  history: unknown,
  membershipId: unknown,
  beatVersionId: unknown,
  errors: P10BeatMembershipError[],
): void {
  if (!Array.isArray(history)) {
    pushError(
      errors,
      P10BeatMembershipErrorCode.InvalidSequenceHistory,
      'membership.sequenceHistory',
      'sequenceHistory must be an array.',
    );
    return;
  }
  if (history.length > P10_MAX_SEQUENCE_HISTORY_ENTRIES) {
    pushError(
      errors,
      P10BeatMembershipErrorCode.InvalidSequenceHistory,
      'membership.sequenceHistory',
      `sequenceHistory exceeds max length ${P10_MAX_SEQUENCE_HISTORY_ENTRIES}.`,
    );
    return;
  }
  const seenIds = new Set<string>();
  let prevTimeMs = Number.NEGATIVE_INFINITY;
  for (let i = 0; i < history.length; i += 1) {
    const entry = history[i];
    const p = `membership.sequenceHistory[${i}]`;
    if (!isRecord(entry)) {
      pushError(
        errors,
        P10BeatMembershipErrorCode.InvalidSequenceHistory,
        p,
        'Sequence history entry must be an object.',
      );
      continue;
    }
    if (!isPrefixedId(entry.sequenceHistoryId, P10_BEAT_SEQUENCE_HISTORY_ID_PREFIX)) {
      pushError(
        errors,
        P10BeatMembershipErrorCode.InvalidSequenceHistory,
        `${p}.sequenceHistoryId`,
        `sequenceHistoryId must start with '${P10_BEAT_SEQUENCE_HISTORY_ID_PREFIX}'.`,
      );
    } else if (seenIds.has(entry.sequenceHistoryId as string)) {
      pushError(
        errors,
        P10BeatMembershipErrorCode.InvalidSequenceHistory,
        `${p}.sequenceHistoryId`,
        `Duplicate sequenceHistoryId '${String(entry.sequenceHistoryId)}'.`,
      );
    } else {
      seenIds.add(entry.sequenceHistoryId as string);
    }
    if (entry.membershipId !== membershipId) {
      pushError(
        errors,
        P10BeatMembershipErrorCode.InvalidSequenceHistory,
        `${p}.membershipId`,
        'Sequence history entry membershipId does not match record.',
      );
    }
    if (entry.beatVersionId !== beatVersionId) {
      pushError(
        errors,
        P10BeatMembershipErrorCode.InvalidSequenceHistory,
        `${p}.beatVersionId`,
        'Sequence history entry beatVersionId does not match record.',
      );
    }
    validateSequencePositionValue(
      entry.priorSequenceMode,
      entry.priorSequencePosition,
      `${p}.priorSequencePosition`,
      errors,
    );
    validateSequencePositionValue(
      entry.newSequenceMode,
      entry.newSequencePosition,
      `${p}.newSequencePosition`,
      errors,
    );
    if (!isSafeText(entry.reason, 3, P10_MAX_MEMBERSHIP_REASON_LENGTH)) {
      pushError(
        errors,
        P10BeatMembershipErrorCode.InvalidSequenceHistory,
        `${p}.reason`,
        'Sequence history reason must be a safe non-empty string.',
      );
    }
    const tsMs = parseIsoUtcEpochMs(entry.amendedAtUtc);
    if (tsMs === null) {
      pushError(
        errors,
        P10BeatMembershipErrorCode.InvalidSequenceHistory,
        `${p}.amendedAtUtc`,
        'amendedAtUtc must be a valid ISO-8601 UTC timestamp.',
      );
    } else if (tsMs < prevTimeMs) {
      pushError(
        errors,
        P10BeatMembershipErrorCode.InvalidSequenceHistory,
        `${p}.amendedAtUtc`,
        'Sequence history timestamps must be non-decreasing.',
      );
    } else {
      prevTimeMs = tsMs;
    }
    if (
      typeof entry.amendedByActorId !== 'string' ||
      !SAFE_ACTOR_REGEX.test(entry.amendedByActorId)
    ) {
      pushError(
        errors,
        P10BeatMembershipErrorCode.InvalidSequenceHistory,
        `${p}.amendedByActorId`,
        'Invalid amendedByActorId.',
      );
    }
    if (entry.actorKind === ActorKind.AiAgent) {
      pushError(
        errors,
        P10BeatMembershipErrorCode.AiActorForbidden,
        `${p}.actorKind`,
        'AI agents cannot author sequence history entries.',
      );
    } else if (
      entry.actorKind !== ActorKind.HumanUser &&
      entry.actorKind !== ActorKind.ServiceAccount
    ) {
      pushError(
        errors,
        P10BeatMembershipErrorCode.InvalidSequenceHistory,
        `${p}.actorKind`,
        'Unsupported sequence history actorKind.',
      );
    }
  }
}

// ---------------------------------------------------------------------------
// 1. Deterministic Ordering Helper (Zero Route Optimization)
// ---------------------------------------------------------------------------

/**
 * Pure, non-mutating deterministic ordering for Beat memberships.
 * Orders SEQUENCED entries ascending by `sequencePosition`, followed by
 * UNSEQUENCED entries, with deterministic lexicographic tie-breakers.
 * Performs NO route optimization or travel-time calculation.
 */
export function orderBeatMembershipsDeterministically(
  memberships: readonly P10BeatCustomerMembershipRecord[],
): readonly P10BeatCustomerMembershipRecord[] {
  const copy = [...memberships];
  copy.sort((a, b) => {
    const aSeq = a.sequenceMode === 'SEQUENCED' && a.sequencePosition !== null;
    const bSeq = b.sequenceMode === 'SEQUENCED' && b.sequencePosition !== null;
    if (aSeq && !bSeq) return -1;
    if (!aSeq && bSeq) return 1;
    if (aSeq && bSeq && a.sequencePosition !== b.sequencePosition) {
      return (a.sequencePosition as number) - (b.sequencePosition as number);
    }
    const custCmp = a.customerRef.customerId.localeCompare(b.customerRef.customerId);
    if (custCmp !== 0) return custCmp;
    const outletCmp = (a.customerRef.outletId ?? '').localeCompare(
      b.customerRef.outletId ?? '',
    );
    if (outletCmp !== 0) return outletCmp;
    const relCmp = a.relationshipType.localeCompare(b.relationshipType);
    if (relCmp !== 0) return relCmp;
    return a.membershipId.localeCompare(b.membershipId);
  });
  return Object.freeze(copy);
}

// ---------------------------------------------------------------------------
// 2. Single Membership Record Validator
// ---------------------------------------------------------------------------

export function validateBeatCustomerMembershipRecord(
  record: unknown,
  expectedTenantId: string,
  context: P10BeatMembershipValidationContext = {},
): P10BeatMembershipResult<P10BeatCustomerMembershipRecord> {
  const errors: P10BeatMembershipError[] = [];
  if (!scanHostileInput(record, 'membership', errors)) {
    return finalize(null as unknown as P10BeatCustomerMembershipRecord, errors);
  }
  if (!isRecord(record)) {
    pushError(
      errors,
      P10BeatMembershipErrorCode.MalformedInput,
      'membership',
      'Beat customer membership record must be an object.',
    );
    return finalize(null as unknown as P10BeatCustomerMembershipRecord, errors);
  }
  if (record.contractVersion !== P10_BEAT_MEMBERSHIP_CONTRACT_VERSION) {
    pushError(
      errors,
      P10BeatMembershipErrorCode.UnsupportedContractVersion,
      'membership.contractVersion',
      `contractVersion must equal '${P10_BEAT_MEMBERSHIP_CONTRACT_VERSION}'.`,
    );
  }

  if (!isPrefixedId(record.membershipId, P10_BEAT_MEMBERSHIP_ID_PREFIX)) {
    pushError(
      errors,
      P10BeatMembershipErrorCode.InvalidMembershipId,
      'membership.membershipId',
      `membershipId must start with '${P10_BEAT_MEMBERSHIP_ID_PREFIX}'.`,
    );
  }
  if (!isPrefixedId(record.membershipVersionId, P10_BEAT_MEMBERSHIP_VERSION_ID_PREFIX)) {
    pushError(
      errors,
      P10BeatMembershipErrorCode.InvalidMembershipId,
      'membership.membershipVersionId',
      `membershipVersionId must start with '${P10_BEAT_MEMBERSHIP_VERSION_ID_PREFIX}'.`,
    );
  }

  const tenantRes = validateP10TenantContext({
    tenantId: record.tenantId,
    isolationMode: 'strict_row_scoped',
    source: record.tenantSource,
  });
  if (!tenantRes.ok) {
    pushError(
      errors,
      P10BeatMembershipErrorCode.FoundationValidationFailed,
      'membership.tenantId',
      tenantRes.errors.map((e) => e.message).join('; '),
    );
  } else if (record.tenantId !== expectedTenantId) {
    pushError(
      errors,
      P10BeatMembershipErrorCode.CrossTenantReference,
      'membership.tenantId',
      `Cross-tenant membership rejected ('${String(record.tenantId)}' !== '${expectedTenantId}').`,
    );
  }

  validateCustomerRef(record.customerRef, expectedTenantId, 'membership.customerRef', errors);
  validateBeatAndTerritoryAssociation(
    record.beatRef,
    record.status,
    expectedTenantId,
    context,
    record,
    errors,
  );

  // Servicing relationship type & P9 authority preservation
  if (
    typeof record.relationshipType !== 'string' ||
    !VALID_RELATIONSHIPS.has(record.relationshipType)
  ) {
    pushError(
      errors,
      P10BeatMembershipErrorCode.InvalidRelationshipType,
      'membership.relationshipType',
      `Unsupported relationshipType '${String(record.relationshipType)}'.`,
    );
  }

  if (record.relationshipType === 'VAN_SALES_REFERENCE') {
    if (record.p9SourceRef !== null) {
      const p9Res = validateP10ExternalEntityRef(record.p9SourceRef, expectedTenantId);
      if (!p9Res.ok) {
        const hasCross = p9Res.errors.some((e) => e.code === 'P10_CROSS_TENANT_REFERENCE');
        pushError(
          errors,
          hasCross
            ? P10BeatMembershipErrorCode.CrossTenantReference
            : P10BeatMembershipErrorCode.InvalidP9Reference,
          'membership.p9SourceRef',
          p9Res.errors.map((e) => e.message).join('; '),
        );
      } else if (p9Res.value.sourceDomain !== P10SourceDomain.P9_VanSales) {
        pushError(
          errors,
          P10BeatMembershipErrorCode.InvalidP9Reference,
          'membership.p9SourceRef.sourceDomain',
          'VAN_SALES_REFERENCE p9SourceRef.sourceDomain must be P9_VanSales.',
        );
      } else if (p9Res.value.referenceMode !== 'read_only_reference') {
        pushError(
          errors,
          P10BeatMembershipErrorCode.AuthorityBoundaryViolation,
          'membership.p9SourceRef.referenceMode',
          'P9 van-sales reference must be read_only_reference.',
        );
      }
    }
  } else if (record.p9SourceRef !== null) {
    pushError(
      errors,
      P10BeatMembershipErrorCode.InvalidP9Reference,
      'membership.p9SourceRef',
      'p9SourceRef is only permitted for VAN_SALES_REFERENCE memberships.',
    );
  }

  if (record.impliesProofOfActualService !== false) {
    pushError(
      errors,
      P10BeatMembershipErrorCode.AuthorityBoundaryViolation,
      'membership.impliesProofOfActualService',
      'Membership must never claim impliesProofOfActualService: true.',
    );
  }
  if (record.p9TransactionsAuthoritativeInP9 !== true) {
    pushError(
      errors,
      P10BeatMembershipErrorCode.AuthorityBoundaryViolation,
      'membership.p9TransactionsAuthoritativeInP9',
      'p9TransactionsAuthoritativeInP9 must remain strictly true.',
    );
  }

  if (typeof record.status !== 'string' || !VALID_STATUSES.has(record.status)) {
    pushError(
      errors,
      P10BeatMembershipErrorCode.InvalidLifecycleStatus,
      'membership.status',
      `Unsupported membership status '${String(record.status)}'.`,
    );
  }

  // Sequencing
  if (typeof record.sequenceMode !== 'string' || !VALID_SEQUENCE_MODES.has(record.sequenceMode)) {
    pushError(
      errors,
      P10BeatMembershipErrorCode.InvalidSequencePosition,
      'membership.sequenceMode',
      `Unsupported sequenceMode '${String(record.sequenceMode)}'.`,
    );
  } else {
    validateSequencePositionValue(
      record.sequenceMode,
      record.sequencePosition,
      'membership.sequencePosition',
      errors,
    );
    if (record.sequenceMode === 'UNSEQUENCED') {
      if (!isSafeText(record.unsequencedReason, 3, P10_MAX_MEMBERSHIP_REASON_LENGTH)) {
        pushError(
          errors,
          P10BeatMembershipErrorCode.InvalidSequencePosition,
          'membership.unsequencedReason',
          'UNSEQUENCED membership requires an explicit unsequencedReason.',
        );
      }
    } else if (record.unsequencedReason !== null) {
      pushError(
        errors,
        P10BeatMembershipErrorCode.InvalidSequencePosition,
        'membership.unsequencedReason',
        'SEQUENCED membership must have unsequencedReason === null.',
      );
    }
  }

  validateSequenceHistoryEntries(
    record.sequenceHistory,
    record.membershipId,
    isRecord(record.beatRef) ? record.beatRef.beatVersionId : undefined,
    errors,
  );

  // Creation & lifecycle metadata
  if (
    typeof record.createdAtUtc !== 'string' ||
    !isValidIsoUtcTimestamp(record.createdAtUtc) ||
    typeof record.createdByActorId !== 'string' ||
    !SAFE_ACTOR_REGEX.test(record.createdByActorId)
  ) {
    pushError(
      errors,
      P10BeatMembershipErrorCode.MissingLifecycleMetadata,
      'membership.createdAtUtc',
      'Explicit createdAtUtc and createdByActorId are required.',
    );
  }
  if (
    typeof record.lifecycleChangedAtUtc !== 'string' ||
    !isValidIsoUtcTimestamp(record.lifecycleChangedAtUtc) ||
    typeof record.lifecycleChangedByActorId !== 'string' ||
    !SAFE_ACTOR_REGEX.test(record.lifecycleChangedByActorId)
  ) {
    pushError(
      errors,
      P10BeatMembershipErrorCode.MissingLifecycleMetadata,
      'membership.lifecycleChangedAtUtc',
      'Explicit lifecycleChangedAtUtc and lifecycleChangedByActorId are required.',
    );
  }
  if (
    (record.status === 'SUSPENDED' ||
      record.status === 'REMOVED' ||
      record.status === 'SUPERSEDED') &&
    !isSafeText(record.lifecycleReason, 3, P10_MAX_MEMBERSHIP_REASON_LENGTH)
  ) {
    pushError(
      errors,
      P10BeatMembershipErrorCode.MissingLifecycleMetadata,
      'membership.lifecycleReason',
      `Membership in '${String(record.status)}' status requires an explicit lifecycleReason.`,
    );
  }

  // Provenance
  if (!isRecord(record.provenance)) {
    pushError(
      errors,
      P10BeatMembershipErrorCode.MissingProvenance,
      'membership.provenance',
      'provenance metadata object is required.',
    );
  } else {
    const prov = record.provenance;
    if (typeof prov.sourceKind !== 'string' || !VALID_SOURCE_KINDS.has(prov.sourceKind)) {
      pushError(
        errors,
        P10BeatMembershipErrorCode.MissingProvenance,
        'membership.provenance.sourceKind',
        `Unsupported sourceKind '${String(prov.sourceKind)}'.`,
      );
    }
    if (!isSafeText(prov.sourceRef, 3, P10_MAX_MEMBERSHIP_REASON_LENGTH)) {
      pushError(
        errors,
        P10BeatMembershipErrorCode.MissingProvenance,
        'membership.provenance.sourceRef',
        'provenance.sourceRef must be a safe non-empty string.',
      );
    }
    if (typeof prov.recordedAtUtc !== 'string' || !isValidIsoUtcTimestamp(prov.recordedAtUtc)) {
      pushError(
        errors,
        P10BeatMembershipErrorCode.MissingProvenance,
        'membership.provenance.recordedAtUtc',
        'provenance.recordedAtUtc must be a valid ISO-8601 UTC timestamp.',
      );
    }
    if (
      typeof prov.recordedByActorId !== 'string' ||
      !SAFE_ACTOR_REGEX.test(prov.recordedByActorId)
    ) {
      pushError(
        errors,
        P10BeatMembershipErrorCode.MissingProvenance,
        'membership.provenance.recordedByActorId',
        'provenance.recordedByActorId must be a valid actor identifier.',
      );
    }
    if (prov.actorKind === ActorKind.AiAgent) {
      pushError(
        errors,
        P10BeatMembershipErrorCode.AiActorForbidden,
        'membership.provenance.actorKind',
        'AI agents cannot author beat customer memberships.',
      );
    } else if (
      prov.actorKind !== ActorKind.HumanUser &&
      prov.actorKind !== ActorKind.ServiceAccount
    ) {
      pushError(
        errors,
        P10BeatMembershipErrorCode.MissingProvenance,
        'membership.provenance.actorKind',
        'Unsupported provenance actorKind.',
      );
    }
  }

  if (record.amendmentMetadata !== null) {
    validateAmendmentMetadata(record.amendmentMetadata, 'membership.amendmentMetadata', errors);
  }

  if (
    record.supersedesMembershipVersionId !== null &&
    !isPrefixedId(record.supersedesMembershipVersionId, P10_BEAT_MEMBERSHIP_VERSION_ID_PREFIX)
  ) {
    pushError(
      errors,
      P10BeatMembershipErrorCode.InvalidMembershipId,
      'membership.supersedesMembershipVersionId',
      `supersedesMembershipVersionId must be null or start with '${P10_BEAT_MEMBERSHIP_VERSION_ID_PREFIX}'.`,
    );
  } else if (record.supersedesMembershipVersionId === record.membershipVersionId) {
    pushError(
      errors,
      P10BeatMembershipErrorCode.HistoricalRewriteForbidden,
      'membership.supersedesMembershipVersionId',
      'Membership version cannot supersede itself.',
    );
  }

  // Bi-temporal & TEMPORARY_SERVICING boundary
  const btRes = validateP10BiTemporalMetadata(record.biTemporal, expectedTenantId);
  if (!btRes.ok) {
    const hasTemporal = btRes.errors.some(
      (e) => e.code === 'P10_INVALID_TEMPORAL_RANGE' || e.code === 'P10_INVALID_TIMESTAMP',
    );
    pushError(
      errors,
      hasTemporal
        ? P10BeatMembershipErrorCode.InvalidTemporalRange
        : P10BeatMembershipErrorCode.FoundationValidationFailed,
      'membership.biTemporal',
      btRes.errors.map((e) => e.message).join('; '),
    );
  } else if (
    record.relationshipType === 'TEMPORARY_SERVICING' &&
    btRes.value.validTime.validToUtc === null
  ) {
    pushError(
      errors,
      P10BeatMembershipErrorCode.InvalidTemporaryBoundary,
      'membership.biTemporal.validTime.validToUtc',
      'TEMPORARY_SERVICING membership must declare an explicit finite validToUtc boundary.',
    );
  }

  const concRes = validateP10ConcurrencyMetadata(record.concurrency);
  if (!concRes.ok) {
    const hasAi = concRes.errors.some((e) => e.code === 'P10_AI_ACTOR_FORBIDDEN');
    pushError(
      errors,
      hasAi ? P10BeatMembershipErrorCode.AiActorForbidden : P10BeatMembershipErrorCode.VersionConflict,
      'membership.concurrency',
      concRes.errors.map((e) => e.message).join('; '),
    );
  }

  if (record.trace !== null) {
    const traceRes = validateP10TraceContext(record.trace);
    if (!traceRes.ok) {
      pushError(
        errors,
        P10BeatMembershipErrorCode.FoundationValidationFailed,
        'membership.trace',
        traceRes.errors.map((e) => e.message).join('; '),
      );
    }
  }

  if (record.preservesHistoricalRecord !== true) {
    pushError(
      errors,
      P10BeatMembershipErrorCode.HistoricalRewriteForbidden,
      'membership.preservesHistoricalRecord',
      'preservesHistoricalRecord must remain strictly true.',
    );
  }

  return finalize(record as unknown as P10BeatCustomerMembershipRecord, errors);
}

// ---------------------------------------------------------------------------
// 3. Membership Set Validator (Duplicates, Relationships & Sequence Uniqueness)
// ---------------------------------------------------------------------------

export function validateBeatCustomerMembershipSet(
  memberships: readonly P10BeatCustomerMembershipRecord[],
  expectedTenantId: string,
  options: {
    readonly beatsByVersionId?: ReadonlyMap<string, P10BeatDefinitionRecord>;
    readonly territoriesById?: ReadonlyMap<string, P10TerritoryRecord>;
    readonly customerTerritoryAssignments?: readonly P10TerritoryAssignmentRecord[];
  } = {},
): P10BeatMembershipResult<P10BeatMembershipSetSummary> {
  const errors: P10BeatMembershipError[] = [];
  const seenVersionIds = new Set<string>();
  const activeRecords: P10BeatCustomerMembershipRecord[] = [];
  const distinctCustomers = new Set<string>();
  const distinctBeats = new Set<string>();
  const compatibleOverlaps: P10BeatMembershipCompatibleOverlap[] = [];

  for (let i = 0; i < memberships.length; i += 1) {
    const rec = memberships[i];
    const beat = options.beatsByVersionId?.get(rec.beatRef.beatVersionId);
    const territory = options.territoriesById?.get(rec.beatRef.territoryId);
    const res = validateBeatCustomerMembershipRecord(rec, expectedTenantId, {
      beat,
      territory,
      customerTerritoryAssignments: options.customerTerritoryAssignments,
    });
    if (!res.ok) {
      errors.push(...res.errors);
      continue;
    }
    distinctCustomers.add(getCustomerCanonicalKey(rec));
    distinctBeats.add(rec.beatRef.beatId);

    if (seenVersionIds.has(rec.membershipVersionId)) {
      pushError(
        errors,
        P10BeatMembershipErrorCode.DuplicateMembership,
        `memberships[${i}].membershipVersionId`,
        `Duplicate membershipVersionId '${rec.membershipVersionId}'.`,
      );
    } else {
      seenVersionIds.add(rec.membershipVersionId);
    }
    if (rec.status === 'ACTIVE') {
      activeRecords.push(rec);
    }
  }

  // Pairwise overlap checks on ACTIVE memberships only.
  // Historical (SUPERSEDED / REMOVED) records never block new valid memberships.
  for (let i = 0; i < activeRecords.length; i += 1) {
    for (let j = i + 1; j < activeRecords.length; j += 1) {
      const a = activeRecords[i];
      const b = activeRecords[j];

      const overlaps = validTimesOverlap(
        a.biTemporal.validTime.validFromUtc,
        a.biTemporal.validTime.validToUtc,
        b.biTemporal.validTime.validFromUtc,
        b.biTemporal.validTime.validToUtc,
      );
      if (!overlaps) continue;

      // 1) Sequence uniqueness within same Beat version
      if (
        getBeatVersionKey(a) === getBeatVersionKey(b) &&
        a.sequenceMode === 'SEQUENCED' &&
        b.sequenceMode === 'SEQUENCED' &&
        a.sequencePosition !== null &&
        a.sequencePosition === b.sequencePosition
      ) {
        pushError(
          errors,
          P10BeatMembershipErrorCode.DuplicateSequencePosition,
          `memberships[${a.membershipId},${b.membershipId}].sequencePosition`,
          `Duplicate sequencePosition '${a.sequencePosition}' in beat version '${a.beatRef.beatVersionId}'.`,
        );
      }

      // 2) Customer relationship overlap rules
      if (getCustomerCanonicalKey(a) !== getCustomerCanonicalKey(b)) continue;

      if (
        getBeatVersionKey(a) === getBeatVersionKey(b) &&
        a.relationshipType === b.relationshipType
      ) {
        pushError(
          errors,
          P10BeatMembershipErrorCode.DuplicateMembership,
          `memberships[${a.membershipId},${b.membershipId}]`,
          `Duplicate overlapping '${a.relationshipType}' membership for customer '${a.customerRef.customerId}' in beat version '${a.beatRef.beatVersionId}'.`,
        );
      } else if (
        a.relationshipType === 'PRIMARY_SALES' &&
        b.relationshipType === 'PRIMARY_SALES'
      ) {
        pushError(
          errors,
          P10BeatMembershipErrorCode.ConflictingPrimaryRelationship,
          `memberships[${a.membershipId},${b.membershipId}]`,
          `Conflicting overlapping PRIMARY_SALES memberships for customer '${a.customerRef.customerId}'.`,
        );
      } else if (
        a.relationshipType === 'TEMPORARY_SERVICING' ||
        b.relationshipType === 'TEMPORARY_SERVICING'
      ) {
        compatibleOverlaps.push(
          Object.freeze({
            membershipIdA: a.membershipId,
            membershipIdB: b.membershipId,
            overlapKind: 'temporary_overlay' as const,
          }),
        );
      } else if (
        a.relationshipType === 'VAN_SALES_REFERENCE' ||
        b.relationshipType === 'VAN_SALES_REFERENCE'
      ) {
        compatibleOverlaps.push(
          Object.freeze({
            membershipIdA: a.membershipId,
            membershipIdB: b.membershipId,
            overlapKind: 'van_sales_reference_overlay' as const,
          }),
        );
      } else if (
        a.relationshipType === 'SPECIALIST_SERVICING' ||
        b.relationshipType === 'SPECIALIST_SERVICING'
      ) {
        compatibleOverlaps.push(
          Object.freeze({
            membershipIdA: a.membershipId,
            membershipIdB: b.membershipId,
            overlapKind: 'specialist_overlay' as const,
          }),
        );
      } else if (
        (a.relationshipType === 'PRIMARY_SALES' && b.relationshipType === 'SECONDARY_SALES') ||
        (a.relationshipType === 'SECONDARY_SALES' && b.relationshipType === 'PRIMARY_SALES')
      ) {
        compatibleOverlaps.push(
          Object.freeze({
            membershipIdA: a.membershipId,
            membershipIdB: b.membershipId,
            overlapKind: 'primary_with_secondary' as const,
          }),
        );
      } else {
        compatibleOverlaps.push(
          Object.freeze({
            membershipIdA: a.membershipId,
            membershipIdB: b.membershipId,
            overlapKind: 'secondary_with_secondary' as const,
          }),
        );
      }
    }
  }

  const ordered = orderBeatMembershipsDeterministically(activeRecords);
  const sequencedCount = activeRecords.filter((r) => r.sequenceMode === 'SEQUENCED').length;
  const unsequencedCount = activeRecords.length - sequencedCount;

  return finalize(
    Object.freeze({
      totalRecords: memberships.length,
      activeCount: activeRecords.length,
      sequencedCount,
      unsequencedCount,
      distinctCustomers: distinctCustomers.size,
      distinctBeats: distinctBeats.size,
      compatibleOverlaps: Object.freeze(compatibleOverlaps),
      orderedMembershipIds: Object.freeze(ordered.map((r) => r.membershipId)),
      assumesSingleBeatPerCustomer: false as const,
      includesRouteOptimization: false as const,
    }),
    errors,
  );
}

// ---------------------------------------------------------------------------
// 4. Membership Lifecycle Transition Validator
// ---------------------------------------------------------------------------

export function validateBeatMembershipLifecycleTransition(
  input: P10BeatMembershipTransitionInput,
): P10BeatMembershipResult<P10BeatMembershipLifecycleStatus> {
  const errors: P10BeatMembershipError[] = [];
  if (!scanHostileInput(input, 'transition', errors)) {
    return finalize('DRAFT', errors);
  }
  const from = input.record.status;
  const to = input.targetStatus;

  if (!VALID_STATUSES.has(from) || !VALID_STATUSES.has(to)) {
    pushError(
      errors,
      P10BeatMembershipErrorCode.InvalidLifecycleStatus,
      'transition.status',
      `Unsupported membership status transition '${String(from)}' -> '${String(to)}'.`,
    );
    return finalize(to, errors);
  }

  if (input.actorKind === ActorKind.AiAgent) {
    pushError(
      errors,
      P10BeatMembershipErrorCode.AiActorForbidden,
      'transition.actorKind',
      'AI agents cannot execute beat membership lifecycle transitions.',
    );
  } else if (
    input.actorKind !== ActorKind.HumanUser &&
    input.actorKind !== ActorKind.ServiceAccount
  ) {
    pushError(
      errors,
      P10BeatMembershipErrorCode.MissingLifecycleMetadata,
      'transition.actorKind',
      'Unsupported actorKind.',
    );
  }

  if (
    !isValidIsoUtcTimestamp(input.transitionedAtUtc) ||
    !SAFE_ACTOR_REGEX.test(input.transitionedByActorId)
  ) {
    pushError(
      errors,
      P10BeatMembershipErrorCode.MissingLifecycleMetadata,
      'transition.transitionedAtUtc',
      'Explicit valid transitionedAtUtc and transitionedByActorId are required.',
    );
  }

  if (P10_BEAT_MEMBERSHIP_TERMINAL_STATUSES.has(from)) {
    pushError(
      errors,
      P10BeatMembershipErrorCode.HistoricalRewriteForbidden,
      'transition.targetStatus',
      `Terminal membership status '${from}' cannot transition to '${to}'.`,
    );
  } else if (!P10_BEAT_MEMBERSHIP_LIFECYCLE_TRANSITIONS[from].includes(to)) {
    pushError(
      errors,
      P10BeatMembershipErrorCode.InvalidLifecycleTransition,
      'transition.targetStatus',
      `Transition '${from}' -> '${to}' is not permitted.`,
    );
  }

  if (
    (to === 'SUSPENDED' || to === 'SUPERSEDED' || to === 'REMOVED') &&
    !isSafeText(input.reason, 3, P10_MAX_MEMBERSHIP_REASON_LENGTH)
  ) {
    pushError(
      errors,
      P10BeatMembershipErrorCode.MissingLifecycleMetadata,
      'transition.reason',
      `Transition to '${to}' requires an explicit reason.`,
    );
  }

  if (input.beat !== undefined || input.territory !== undefined) {
    validateBeatAndTerritoryAssociation(
      input.record.beatRef,
      to,
      input.record.tenantId,
      { beat: input.beat, territory: input.territory },
      null,
      errors,
    );
  }

  return finalize(to, errors);
}

// ---------------------------------------------------------------------------
// 5. Membership Version & Sequence Amendment Validator
// ---------------------------------------------------------------------------

function sequenceHistoryMatchesPrefix(
  priorHistory: readonly P10BeatSequenceHistoryEntry[],
  nextHistory: readonly P10BeatSequenceHistoryEntry[],
): boolean {
  if (nextHistory.length < priorHistory.length) return false;
  for (let i = 0; i < priorHistory.length; i += 1) {
    const p = priorHistory[i];
    const n = nextHistory[i];
    if (
      p.sequenceHistoryId !== n.sequenceHistoryId ||
      p.membershipId !== n.membershipId ||
      p.beatVersionId !== n.beatVersionId ||
      p.priorSequenceMode !== n.priorSequenceMode ||
      p.priorSequencePosition !== n.priorSequencePosition ||
      p.newSequenceMode !== n.newSequenceMode ||
      p.newSequencePosition !== n.newSequencePosition ||
      p.reason !== n.reason ||
      p.amendedAtUtc !== n.amendedAtUtc ||
      p.amendedByActorId !== n.amendedByActorId ||
      p.actorKind !== n.actorKind
    ) {
      return false;
    }
  }
  return true;
}

export function validateBeatMembershipVersionUpdate(
  prior: P10BeatCustomerMembershipRecord,
  next: P10BeatCustomerMembershipRecord,
  context: P10BeatMembershipValidationContext = {},
): P10BeatMembershipResult<P10BeatCustomerMembershipRecord> {
  const errors: P10BeatMembershipError[] = [];
  const pRes = validateBeatCustomerMembershipRecord(prior, prior.tenantId);
  if (!pRes.ok) errors.push(...pRes.errors);
  const nRes = validateBeatCustomerMembershipRecord(next, prior.tenantId, context);
  if (!nRes.ok) errors.push(...nRes.errors);

  if (next.membershipId !== prior.membershipId) {
    pushError(
      errors,
      P10BeatMembershipErrorCode.HistoricalRewriteForbidden,
      'next.membershipId',
      'Membership version update must preserve membershipId.',
    );
  }
  if (
    next.beatRef.beatId !== prior.beatRef.beatId ||
    next.beatRef.beatVersionId !== prior.beatRef.beatVersionId ||
    next.beatRef.territoryId !== prior.beatRef.territoryId
  ) {
    pushError(
      errors,
      P10BeatMembershipErrorCode.HistoricalRewriteForbidden,
      'next.beatRef',
      'Membership version update must preserve beatId, beatVersionId, and territoryId.',
    );
  }
  if (getCustomerCanonicalKey(next) !== getCustomerCanonicalKey(prior)) {
    pushError(
      errors,
      P10BeatMembershipErrorCode.HistoricalRewriteForbidden,
      'next.customerRef',
      'Membership version update cannot reassign customer identity.',
    );
  }
  if (
    next.createdAtUtc !== prior.createdAtUtc ||
    next.createdByActorId !== prior.createdByActorId
  ) {
    pushError(
      errors,
      P10BeatMembershipErrorCode.CreationMetadataTampered,
      'next.createdAtUtc',
      'createdAtUtc and createdByActorId are immutable across membership versions.',
    );
  }
  if (next.membershipVersionId === prior.membershipVersionId) {
    pushError(
      errors,
      P10BeatMembershipErrorCode.HistoricalRewriteForbidden,
      'next.membershipVersionId',
      'New membership version must use a distinct membershipVersionId.',
    );
  }
  if (next.supersedesMembershipVersionId !== prior.membershipVersionId) {
    pushError(
      errors,
      P10BeatMembershipErrorCode.HistoricalRewriteForbidden,
      'next.supersedesMembershipVersionId',
      `New membership version must explicitly supersede '${prior.membershipVersionId}'.`,
    );
  }

  if (P10_BEAT_MEMBERSHIP_TERMINAL_STATUSES.has(prior.status)) {
    pushError(
      errors,
      P10BeatMembershipErrorCode.HistoricalRewriteForbidden,
      'next.status',
      `Terminal membership status '${prior.status}' cannot be mutated or reactivated.`,
    );
  }

  // Sequence history must be strictly append-only
  if (!sequenceHistoryMatchesPrefix(prior.sequenceHistory, next.sequenceHistory)) {
    pushError(
      errors,
      P10BeatMembershipErrorCode.HistoricalRewriteForbidden,
      'next.sequenceHistory',
      'Prior sequenceHistory entries cannot be removed or mutated.',
    );
  }

  const sequenceChanged =
    next.sequenceMode !== prior.sequenceMode ||
    next.sequencePosition !== prior.sequencePosition;
  if (sequenceChanged) {
    if (next.sequenceHistory.length !== prior.sequenceHistory.length + 1) {
      pushError(
        errors,
        P10BeatMembershipErrorCode.InvalidSequenceHistory,
        'next.sequenceHistory',
        'Changing sequenceMode or sequencePosition requires appending one sequenceHistory entry.',
      );
    } else {
      const latest = next.sequenceHistory[next.sequenceHistory.length - 1];
      if (
        latest.priorSequenceMode !== prior.sequenceMode ||
        latest.priorSequencePosition !== prior.sequencePosition ||
        latest.newSequenceMode !== next.sequenceMode ||
        latest.newSequencePosition !== next.sequencePosition
      ) {
        pushError(
          errors,
          P10BeatMembershipErrorCode.InvalidSequenceHistory,
          'next.sequenceHistory',
          'Appended sequenceHistory entry must match prior and new sequence values.',
        );
      }
    }
  }

  // Prevent silent modification of published/active Beat versions
  const beatIsPublishedOrActive =
    context.beat !== undefined &&
    (context.beat.status === 'PUBLISHED' || context.beat.status === 'ACTIVE');
  const materialChange =
    sequenceChanged ||
    next.relationshipType !== prior.relationshipType ||
    next.unsequencedReason !== prior.unsequencedReason ||
    next.biTemporal.validTime.validFromUtc !== prior.biTemporal.validTime.validFromUtc ||
    next.biTemporal.validTime.validToUtc !== prior.biTemporal.validTime.validToUtc;

  if (beatIsPublishedOrActive && materialChange && next.amendmentMetadata === null) {
    pushError(
      errors,
      P10BeatMembershipErrorCode.PublishedBeatModificationForbidden,
      'next.amendmentMetadata',
      `Modifying membership of a '${context.beat?.status}' beat requires explicit amendmentMetadata.`,
    );
  }

  if (prior.status !== next.status) {
    const trRes = validateBeatMembershipLifecycleTransition({
      record: prior,
      targetStatus: next.status,
      transitionedAtUtc: next.lifecycleChangedAtUtc,
      transitionedByActorId: next.lifecycleChangedByActorId,
      actorKind: next.concurrency.actorKind,
      reason: next.lifecycleReason,
      beat: context.beat,
      territory: context.territory,
    });
    if (!trRes.ok) errors.push(...trRes.errors);
  }

  const btRes = validateP10HistoricalRevisionAppend(prior.biTemporal, next.biTemporal);
  if (!btRes.ok) {
    pushError(
      errors,
      P10BeatMembershipErrorCode.HistoricalRewriteForbidden,
      'next.biTemporal',
      btRes.errors.map((e) => e.message).join('; '),
    );
  }

  const concRes = validateP10ConcurrencyMetadata(next.concurrency, prior.concurrency);
  if (!concRes.ok) {
    const hasAi = concRes.errors.some((e) => e.code === 'P10_AI_ACTOR_FORBIDDEN');
    pushError(
      errors,
      hasAi ? P10BeatMembershipErrorCode.AiActorForbidden : P10BeatMembershipErrorCode.VersionConflict,
      'next.concurrency',
      concRes.errors.map((e) => e.message).join('; '),
    );
  }

  return finalize(next, errors);
}
