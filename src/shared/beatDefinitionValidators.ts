/**
 * P10.07 — Pure, Deterministic Beat Definition & Lifecycle Validators.
 *
 * DB-agnostic, isomorphic, non-mutating validators layered on P10.01–P10.06.
 * Zero `Date.now`, `new Date`, `Math.random`, `parseFloat`, DOM, or Node I/O.
 * Deep-import only; `src/shared/index.ts` is intentionally NOT modified.
 */

import {
  P10_BEAT_CLASSIFICATIONS,
  P10_BEAT_CONTRACT_VERSION,
  P10_BEAT_LIFECYCLE_STATUSES,
  P10_BEAT_LIFECYCLE_TRANSITIONS,
  P10_BEAT_TERMINAL_STATUSES,
  P10_BEAT_VERSION_ID_PREFIX,
  P10_MAX_BEAT_CODE_LENGTH,
  P10_MAX_BEAT_DESCRIPTION_LENGTH,
  P10_MAX_BEAT_NAME_LENGTH,
  P10BeatErrorCode,
  type P10BeatDefinitionRecord,
  type P10BeatError,
  type P10BeatLifecycleStatus,
  type P10BeatResult,
  type P10BeatSetValidationSummary,
  type P10BeatTransitionInput,
} from './beatDefinitionContracts.ts';
import {
  validateP10BiTemporalMetadata,
  validateP10ConcurrencyMetadata,
  validateP10HistoricalRevisionAppend,
  validateP10Identifier,
  validateP10TenantContext,
  validateP10TraceContext,
} from './fieldSalesFoundationValidators.ts';
import { FORBIDDEN_PROTOTYPE_KEYS } from './inventoryEvidenceContracts.ts';
import { ActorKind } from './security.ts';
import type { P10TerritoryRecord } from './territoryHierarchyContracts.ts';
import { isValidIsoUtcTimestamp } from './vanSalesValidators.ts';

const MAX_SCAN_DEPTH = 12;
const MAX_SCAN_NODES = 4_000;
const CONTROL_CHAR_REGEX = /[\u0000-\u001f\u007f]/;
const SAFE_ID_BODY_REGEX = /^[A-Za-z0-9._-]{3,120}$/;
const SAFE_BEAT_CODE_REGEX = /^[A-Za-z0-9][A-Za-z0-9._-]{1,47}$/;
const SAFE_ACTOR_REGEX = /^[A-Za-z0-9._:-]{3,128}$/;

const VALID_CLASSIFICATIONS: ReadonlySet<string> = new Set(P10_BEAT_CLASSIFICATIONS);
const VALID_STATUSES: ReadonlySet<string> = new Set(P10_BEAT_LIFECYCLE_STATUSES);
const VALID_SOURCE_KINDS: ReadonlySet<string> = new Set([
  'manual_design',
  'territory_rollout',
  'amendment_workflow',
  'external_import',
]);

function pushError(
  errors: P10BeatError[],
  code: P10BeatErrorCode,
  path: string,
  message: string,
): void {
  errors.push({ code, path, message });
}

function finalize<T>(value: T, errors: P10BeatError[]): P10BeatResult<T> {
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

export function normalizeBeatCode(code: string): string {
  return code.trim().toUpperCase();
}

function scanHostileInput(root: unknown, rootPath: string, errors: P10BeatError[]): boolean {
  let nodeCount = 0;
  const inStack = new WeakSet<object>();
  let ok = true;

  function visit(node: unknown, path: string, depth: number): void {
    if (!ok) return;
    if (depth > MAX_SCAN_DEPTH) {
      pushError(errors, P10BeatErrorCode.HostileInput, path, 'Max scan depth exceeded.');
      ok = false;
      return;
    }
    if (typeof node === 'symbol' || typeof node === 'function') {
      pushError(
        errors,
        P10BeatErrorCode.HostileInput,
        path,
        `Forbidden value type '${typeof node}'.`,
      );
      ok = false;
      return;
    }
    if (node === null || typeof node !== 'object') return;
    if (inStack.has(node)) {
      pushError(errors, P10BeatErrorCode.HostileInput, path, 'Circular reference detected.');
      ok = false;
      return;
    }
    nodeCount += 1;
    if (nodeCount > MAX_SCAN_NODES) {
      pushError(errors, P10BeatErrorCode.HostileInput, path, 'Max scan node count exceeded.');
      ok = false;
      return;
    }
    inStack.add(node);

    if (Object.getOwnPropertySymbols(node).length > 0) {
      pushError(errors, P10BeatErrorCode.HostileInput, path, 'Symbol keys are forbidden.');
      ok = false;
      return;
    }

    for (const key of Object.getOwnPropertyNames(node)) {
      if (FORBIDDEN_PROTOTYPE_KEYS.has(key)) {
        pushError(
          errors,
          P10BeatErrorCode.HostileInput,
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
          P10BeatErrorCode.HostileInput,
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

function validateTerritoryAssociation(
  territoryRef: unknown,
  beatStatus: unknown,
  expectedTenantId: string,
  territory: P10TerritoryRecord | undefined,
  errors: P10BeatError[],
): void {
  if (!isRecord(territoryRef)) {
    pushError(
      errors,
      P10BeatErrorCode.InvalidTerritoryReference,
      'beat.territoryRef',
      'territoryRef object is required.',
    );
    return;
  }
  const tCtx = validateP10TenantContext({
    tenantId: territoryRef.tenantId,
    isolationMode: 'strict_row_scoped',
    source: territoryRef.tenantSource,
  });
  if (!tCtx.ok) {
    pushError(
      errors,
      P10BeatErrorCode.InvalidTerritoryReference,
      'beat.territoryRef.tenantId',
      tCtx.errors.map((e) => e.message).join('; '),
    );
  } else if (territoryRef.tenantId !== expectedTenantId) {
    pushError(
      errors,
      P10BeatErrorCode.CrossTenantReference,
      'beat.territoryRef.tenantId',
      'Cross-tenant territory reference rejected.',
    );
  }
  const terIdRes = validateP10Identifier(
    territoryRef.territoryId,
    'p10_territory',
    'beat.territoryRef.territoryId',
  );
  if (!terIdRes.ok) {
    pushError(
      errors,
      P10BeatErrorCode.InvalidTerritoryReference,
      'beat.territoryRef.territoryId',
      terIdRes.errors.map((e) => e.message).join('; '),
    );
  }
  if (territory === undefined) return;

  if (territory.tenantId !== expectedTenantId) {
    pushError(
      errors,
      P10BeatErrorCode.CrossTenantReference,
      'territory.tenantId',
      'Resolved P10TerritoryRecord belongs to a different tenant.',
    );
  }
  if (territory.territoryId !== territoryRef.territoryId) {
    pushError(
      errors,
      P10BeatErrorCode.InvalidTerritoryReference,
      'beat.territoryRef.territoryId',
      'territoryRef.territoryId does not match provided P10TerritoryRecord.',
    );
  }

  const isRetiredBeat = beatStatus === 'RETIRED';
  if (!isRetiredBeat && territory.status === 'RETIRED') {
    pushError(
      errors,
      P10BeatErrorCode.TerritoryLifecycleIncompatible,
      'beat.territoryRef',
      `Non-retired beat ('${String(beatStatus)}') cannot reference a RETIRED territory.`,
    );
  }
  if (
    (beatStatus === 'PUBLISHED' || beatStatus === 'ACTIVE') &&
    (territory.status === 'DRAFT' || territory.status === 'SUSPENDED')
  ) {
    pushError(
      errors,
      P10BeatErrorCode.TerritoryLifecycleIncompatible,
      'beat.territoryRef',
      `Beat in '${String(beatStatus)}' status cannot associate with '${territory.status}' territory.`,
    );
  }
}

function validateAmendmentMetadata(
  meta: unknown,
  path: string,
  errors: P10BeatError[],
): boolean {
  if (!isRecord(meta)) {
    pushError(
      errors,
      P10BeatErrorCode.MissingAmendmentMetadata,
      path,
      'amendmentMetadata object is required when amending a published or active beat.',
    );
    return false;
  }
  let ok = true;
  if (
    typeof meta.amendmentReason !== 'string' ||
    meta.amendmentReason.trim().length < 3 ||
    CONTROL_CHAR_REGEX.test(meta.amendmentReason)
  ) {
    pushError(
      errors,
      P10BeatErrorCode.MissingAmendmentMetadata,
      `${path}.amendmentReason`,
      'amendmentReason must be a safe non-empty string.',
    );
    ok = false;
  }
  if (typeof meta.amendedAtUtc !== 'string' || !isValidIsoUtcTimestamp(meta.amendedAtUtc)) {
    pushError(
      errors,
      P10BeatErrorCode.MissingAmendmentMetadata,
      `${path}.amendedAtUtc`,
      'amendedAtUtc must be a valid ISO-8601 UTC timestamp.',
    );
    ok = false;
  }
  if (typeof meta.amendedByActorId !== 'string' || !SAFE_ACTOR_REGEX.test(meta.amendedByActorId)) {
    pushError(
      errors,
      P10BeatErrorCode.MissingAmendmentMetadata,
      `${path}.amendedByActorId`,
      'amendedByActorId must be a valid actor identifier.',
    );
    ok = false;
  }
  if (meta.actorKind === ActorKind.AiAgent) {
    pushError(
      errors,
      P10BeatErrorCode.AiActorForbidden,
      `${path}.actorKind`,
      'AI agents cannot author beat amendments.',
    );
    ok = false;
  } else if (
    meta.actorKind !== ActorKind.HumanUser &&
    meta.actorKind !== ActorKind.ServiceAccount
  ) {
    pushError(
      errors,
      P10BeatErrorCode.MissingAmendmentMetadata,
      `${path}.actorKind`,
      'Unsupported amendment actorKind.',
    );
    ok = false;
  }
  if (meta.preservesPriorVersion !== true) {
    pushError(
      errors,
      P10BeatErrorCode.HistoricalRewriteForbidden,
      `${path}.preservesPriorVersion`,
      'preservesPriorVersion must remain strictly true.',
    );
    ok = false;
  }
  return ok;
}

// ---------------------------------------------------------------------------
// 1. Single Beat Definition Record Validator
// ---------------------------------------------------------------------------

export function validateBeatDefinitionRecord(
  record: unknown,
  expectedTenantId: string,
  options: { readonly territory?: P10TerritoryRecord } = {},
): P10BeatResult<P10BeatDefinitionRecord> {
  const errors: P10BeatError[] = [];
  if (!scanHostileInput(record, 'beat', errors)) {
    return finalize(null as unknown as P10BeatDefinitionRecord, errors);
  }
  if (!isRecord(record)) {
    pushError(errors, P10BeatErrorCode.MalformedInput, 'beat', 'Beat definition record must be an object.');
    return finalize(null as unknown as P10BeatDefinitionRecord, errors);
  }
  if (record.contractVersion !== P10_BEAT_CONTRACT_VERSION) {
    pushError(
      errors,
      P10BeatErrorCode.UnsupportedContractVersion,
      'beat.contractVersion',
      `contractVersion must equal '${P10_BEAT_CONTRACT_VERSION}'.`,
    );
  }

  const beatIdRes = validateP10Identifier(record.beatId, 'p10_beat', 'beat.beatId');
  if (!beatIdRes.ok) {
    pushError(
      errors,
      P10BeatErrorCode.InvalidBeatId,
      'beat.beatId',
      beatIdRes.errors.map((e) => e.message).join('; '),
    );
  }
  if (!isPrefixedId(record.beatVersionId, P10_BEAT_VERSION_ID_PREFIX)) {
    pushError(
      errors,
      P10BeatErrorCode.InvalidBeatId,
      'beat.beatVersionId',
      `beatVersionId must start with '${P10_BEAT_VERSION_ID_PREFIX}'.`,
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
      P10BeatErrorCode.FoundationValidationFailed,
      'beat.tenantId',
      tenantRes.errors.map((e) => e.message).join('; '),
    );
  } else if (record.tenantId !== expectedTenantId) {
    pushError(
      errors,
      P10BeatErrorCode.CrossTenantReference,
      'beat.tenantId',
      `Cross-tenant beat rejected ('${String(record.tenantId)}' !== '${expectedTenantId}').`,
    );
  }

  if (
    typeof record.code !== 'string' ||
    record.code.trim() !== record.code ||
    record.code.length > P10_MAX_BEAT_CODE_LENGTH ||
    !SAFE_BEAT_CODE_REGEX.test(record.code)
  ) {
    pushError(
      errors,
      P10BeatErrorCode.InvalidBeatCode,
      'beat.code',
      'Beat code must be 2-48 safe characters without leading/trailing whitespace.',
    );
  }
  if (
    typeof record.name !== 'string' ||
    record.name.trim().length < 2 ||
    record.name.length > P10_MAX_BEAT_NAME_LENGTH ||
    CONTROL_CHAR_REGEX.test(record.name)
  ) {
    pushError(
      errors,
      P10BeatErrorCode.MalformedInput,
      'beat.name',
      `Beat name must be 2-${P10_MAX_BEAT_NAME_LENGTH} safe characters.`,
    );
  }
  if (
    record.description !== null &&
    (typeof record.description !== 'string' ||
      record.description.trim().length === 0 ||
      record.description.length > P10_MAX_BEAT_DESCRIPTION_LENGTH ||
      CONTROL_CHAR_REGEX.test(record.description))
  ) {
    pushError(
      errors,
      P10BeatErrorCode.MalformedInput,
      'beat.description',
      `description must be null or 1-${P10_MAX_BEAT_DESCRIPTION_LENGTH} safe characters.`,
    );
  }
  if (
    typeof record.classification !== 'string' ||
    !VALID_CLASSIFICATIONS.has(record.classification)
  ) {
    pushError(
      errors,
      P10BeatErrorCode.InvalidClassification,
      'beat.classification',
      `Unsupported beat classification '${String(record.classification)}'.`,
    );
  }
  if (typeof record.status !== 'string' || !VALID_STATUSES.has(record.status)) {
    pushError(
      errors,
      P10BeatErrorCode.InvalidLifecycleStatus,
      'beat.status',
      `Unsupported beat status '${String(record.status)}'.`,
    );
  }

  validateTerritoryAssociation(
    record.territoryRef,
    record.status,
    expectedTenantId,
    options.territory,
    errors,
  );

  // Explicit creation & lifecycle metadata
  if (
    typeof record.createdAtUtc !== 'string' ||
    !isValidIsoUtcTimestamp(record.createdAtUtc) ||
    typeof record.createdByActorId !== 'string' ||
    !SAFE_ACTOR_REGEX.test(record.createdByActorId)
  ) {
    pushError(
      errors,
      P10BeatErrorCode.MissingLifecycleMetadata,
      'beat.createdAtUtc',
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
      P10BeatErrorCode.MissingLifecycleMetadata,
      'beat.lifecycleChangedAtUtc',
      'Explicit lifecycleChangedAtUtc and lifecycleChangedByActorId are required.',
    );
  }
  if (
    record.status === 'RETIRED' &&
    (typeof record.lifecycleReason !== 'string' ||
      record.lifecycleReason.trim().length < 3 ||
      CONTROL_CHAR_REGEX.test(record.lifecycleReason))
  ) {
    pushError(
      errors,
      P10BeatErrorCode.MissingLifecycleMetadata,
      'beat.lifecycleReason',
      'RETIRED beat must record an explicit lifecycleReason.',
    );
  }

  // Provenance
  if (!isRecord(record.provenance)) {
    pushError(
      errors,
      P10BeatErrorCode.MissingProvenance,
      'beat.provenance',
      'provenance metadata object is required.',
    );
  } else {
    const prov = record.provenance;
    if (typeof prov.sourceKind !== 'string' || !VALID_SOURCE_KINDS.has(prov.sourceKind)) {
      pushError(
        errors,
        P10BeatErrorCode.MissingProvenance,
        'beat.provenance.sourceKind',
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
        P10BeatErrorCode.MissingProvenance,
        'beat.provenance.sourceRef',
        'provenance.sourceRef must be a safe non-empty string.',
      );
    }
    if (typeof prov.recordedAtUtc !== 'string' || !isValidIsoUtcTimestamp(prov.recordedAtUtc)) {
      pushError(
        errors,
        P10BeatErrorCode.MissingProvenance,
        'beat.provenance.recordedAtUtc',
        'provenance.recordedAtUtc must be a valid ISO-8601 UTC timestamp.',
      );
    }
    if (
      typeof prov.recordedByActorId !== 'string' ||
      !SAFE_ACTOR_REGEX.test(prov.recordedByActorId)
    ) {
      pushError(
        errors,
        P10BeatErrorCode.MissingProvenance,
        'beat.provenance.recordedByActorId',
        'provenance.recordedByActorId must be a valid actor identifier.',
      );
    }
    if (prov.actorKind === ActorKind.AiAgent) {
      pushError(
        errors,
        P10BeatErrorCode.AiActorForbidden,
        'beat.provenance.actorKind',
        'AI agents cannot author beat definitions.',
      );
    } else if (
      prov.actorKind !== ActorKind.HumanUser &&
      prov.actorKind !== ActorKind.ServiceAccount
    ) {
      pushError(
        errors,
        P10BeatErrorCode.MissingProvenance,
        'beat.provenance.actorKind',
        'Unsupported provenance actorKind.',
      );
    }
  }

  if (record.amendmentMetadata !== null) {
    validateAmendmentMetadata(record.amendmentMetadata, 'beat.amendmentMetadata', errors);
  }

  if (
    record.supersedesBeatVersionId !== null &&
    !isPrefixedId(record.supersedesBeatVersionId, P10_BEAT_VERSION_ID_PREFIX)
  ) {
    pushError(
      errors,
      P10BeatErrorCode.InvalidBeatId,
      'beat.supersedesBeatVersionId',
      `supersedesBeatVersionId must be null or start with '${P10_BEAT_VERSION_ID_PREFIX}'.`,
    );
  } else if (record.supersedesBeatVersionId === record.beatVersionId) {
    pushError(
      errors,
      P10BeatErrorCode.HistoricalRewriteForbidden,
      'beat.supersedesBeatVersionId',
      'Beat version cannot supersede itself.',
    );
  }

  const btRes = validateP10BiTemporalMetadata(record.biTemporal, expectedTenantId);
  if (!btRes.ok) {
    const hasTemporal = btRes.errors.some(
      (e) => e.code === 'P10_INVALID_TEMPORAL_RANGE' || e.code === 'P10_INVALID_TIMESTAMP',
    );
    pushError(
      errors,
      hasTemporal
        ? P10BeatErrorCode.InvalidTemporalRange
        : P10BeatErrorCode.FoundationValidationFailed,
      'beat.biTemporal',
      btRes.errors.map((e) => e.message).join('; '),
    );
  }

  const concRes = validateP10ConcurrencyMetadata(record.concurrency);
  if (!concRes.ok) {
    const hasAi = concRes.errors.some((e) => e.code === 'P10_AI_ACTOR_FORBIDDEN');
    pushError(
      errors,
      hasAi ? P10BeatErrorCode.AiActorForbidden : P10BeatErrorCode.VersionConflict,
      'beat.concurrency',
      concRes.errors.map((e) => e.message).join('; '),
    );
  }

  if (record.trace !== null) {
    const traceRes = validateP10TraceContext(record.trace);
    if (!traceRes.ok) {
      pushError(
        errors,
        P10BeatErrorCode.FoundationValidationFailed,
        'beat.trace',
        traceRes.errors.map((e) => e.message).join('; '),
      );
    }
  }

  if (record.preservesHistoricalVersions !== true) {
    pushError(
      errors,
      P10BeatErrorCode.HistoricalRewriteForbidden,
      'beat.preservesHistoricalVersions',
      'preservesHistoricalVersions must remain strictly true.',
    );
  }

  return finalize(record as unknown as P10BeatDefinitionRecord, errors);
}

// ---------------------------------------------------------------------------
// 2. Beat Set Validator (Tenant-Scoped Code Uniqueness)
// ---------------------------------------------------------------------------

export function validateBeatSet(
  beats: readonly P10BeatDefinitionRecord[],
  expectedTenantId: string,
  options: { readonly territoriesById?: ReadonlyMap<string, P10TerritoryRecord> } = {},
): P10BeatResult<P10BeatSetValidationSummary> {
  const errors: P10BeatError[] = [];
  const seenVersionIds = new Set<string>();
  const codeToBeatId = new Map<string, string>();
  const distinctBeatIds = new Set<string>();

  for (let i = 0; i < beats.length; i += 1) {
    const beat = beats[i];
    const territory = options.territoriesById?.get(beat.territoryRef.territoryId);
    const res = validateBeatDefinitionRecord(beat, expectedTenantId, { territory });
    if (!res.ok) {
      errors.push(...res.errors);
      continue;
    }
    distinctBeatIds.add(beat.beatId);
    if (seenVersionIds.has(beat.beatVersionId)) {
      pushError(
        errors,
        P10BeatErrorCode.HistoricalRewriteForbidden,
        `beats[${i}].beatVersionId`,
        `Duplicate beatVersionId '${beat.beatVersionId}'.`,
      );
    } else {
      seenVersionIds.add(beat.beatVersionId);
    }

    const normCode = normalizeBeatCode(beat.code);
    const existingOwner = codeToBeatId.get(normCode);
    if (existingOwner !== undefined && existingOwner !== beat.beatId) {
      pushError(
        errors,
        P10BeatErrorCode.DuplicateBeatCode,
        `beats[${i}].code`,
        `Normalized beat code '${normCode}' is already assigned to beat '${existingOwner}' in tenant '${expectedTenantId}'.`,
      );
    } else if (existingOwner === undefined) {
      codeToBeatId.set(normCode, beat.beatId);
    }
  }

  return finalize(
    Object.freeze({
      totalRecords: beats.length,
      distinctBeatIds: distinctBeatIds.size,
      uniqueNormalizedCodes: codeToBeatId.size,
    }),
    errors,
  );
}

// ---------------------------------------------------------------------------
// 3. Beat Lifecycle Transition Validator
// ---------------------------------------------------------------------------

export function validateBeatLifecycleTransition(
  input: P10BeatTransitionInput,
): P10BeatResult<P10BeatLifecycleStatus> {
  const errors: P10BeatError[] = [];
  if (!scanHostileInput(input, 'transition', errors)) {
    return finalize('DRAFT', errors);
  }
  const from = input.record.status;
  const to = input.targetStatus;

  if (!VALID_STATUSES.has(from) || !VALID_STATUSES.has(to)) {
    pushError(
      errors,
      P10BeatErrorCode.InvalidLifecycleStatus,
      'transition.status',
      `Unsupported lifecycle status transition '${String(from)}' -> '${String(to)}'.`,
    );
    return finalize(to, errors);
  }

  if (input.actorKind === ActorKind.AiAgent) {
    pushError(
      errors,
      P10BeatErrorCode.AiActorForbidden,
      'transition.actorKind',
      'AI agents cannot execute beat lifecycle transitions.',
    );
  } else if (
    input.actorKind !== ActorKind.HumanUser &&
    input.actorKind !== ActorKind.ServiceAccount
  ) {
    pushError(
      errors,
      P10BeatErrorCode.MissingLifecycleMetadata,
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
      P10BeatErrorCode.MissingLifecycleMetadata,
      'transition.transitionedAtUtc',
      'Explicit valid transitionedAtUtc and transitionedByActorId are required.',
    );
  }

  if (P10_BEAT_TERMINAL_STATUSES.has(from)) {
    pushError(
      errors,
      P10BeatErrorCode.RetiredReactivationForbidden,
      'transition.targetStatus',
      `RETIRED beat cannot transition or reactivate to '${to}'.`,
    );
  } else if (to === 'ACTIVE' && from !== 'PUBLISHED') {
    pushError(
      errors,
      P10BeatErrorCode.ActivationWithoutPublication,
      'transition.targetStatus',
      `Beat cannot move directly from '${from}' to 'ACTIVE' without passing through 'PUBLISHED'.`,
    );
  } else if (!P10_BEAT_LIFECYCLE_TRANSITIONS[from].includes(to)) {
    pushError(
      errors,
      P10BeatErrorCode.InvalidLifecycleTransition,
      'transition.targetStatus',
      `Transition '${from}' -> '${to}' is not permitted.`,
    );
  }

  if (
    to === 'RETIRED' &&
    (typeof input.reason !== 'string' ||
      input.reason.trim().length < 3 ||
      CONTROL_CHAR_REGEX.test(input.reason))
  ) {
    pushError(
      errors,
      P10BeatErrorCode.MissingLifecycleMetadata,
      'transition.reason',
      'Transition to RETIRED requires an explicit reason.',
    );
  }

  if (input.territory !== undefined) {
    validateTerritoryAssociation(
      input.record.territoryRef,
      to,
      input.record.tenantId,
      input.territory,
      errors,
    );
  }

  return finalize(to, errors);
}

// ---------------------------------------------------------------------------
// 4. Beat Versioning & Amendment Validator (Protects Published Versions)
// ---------------------------------------------------------------------------

export function validateBeatVersionUpdate(
  prior: P10BeatDefinitionRecord,
  next: P10BeatDefinitionRecord,
  options: { readonly territory?: P10TerritoryRecord } = {},
): P10BeatResult<P10BeatDefinitionRecord> {
  const errors: P10BeatError[] = [];
  const pRes = validateBeatDefinitionRecord(prior, prior.tenantId);
  if (!pRes.ok) errors.push(...pRes.errors);
  const nRes = validateBeatDefinitionRecord(next, prior.tenantId, {
    territory: options.territory,
  });
  if (!nRes.ok) errors.push(...nRes.errors);

  if (next.beatId !== prior.beatId) {
    pushError(
      errors,
      P10BeatErrorCode.HistoricalRewriteForbidden,
      'next.beatId',
      'Beat version update must preserve beatId.',
    );
  }
  if (next.territoryRef.territoryId !== prior.territoryRef.territoryId) {
    pushError(
      errors,
      P10BeatErrorCode.HistoricalRewriteForbidden,
      'next.territoryRef.territoryId',
      'Beat version update must preserve territoryId.',
    );
  }
  if (
    next.createdAtUtc !== prior.createdAtUtc ||
    next.createdByActorId !== prior.createdByActorId
  ) {
    pushError(
      errors,
      P10BeatErrorCode.CreationMetadataTampered,
      'next.createdAtUtc',
      'createdAtUtc and createdByActorId are immutable across beat versions.',
    );
  }
  if (next.beatVersionId === prior.beatVersionId) {
    pushError(
      errors,
      P10BeatErrorCode.PublishedReplacementForbidden,
      'next.beatVersionId',
      'New beat version must use a distinct beatVersionId instead of replacing in place.',
    );
  }
  if (next.supersedesBeatVersionId !== prior.beatVersionId) {
    pushError(
      errors,
      P10BeatErrorCode.HistoricalRewriteForbidden,
      'next.supersedesBeatVersionId',
      `New beat version must explicitly supersede '${prior.beatVersionId}'.`,
    );
  }

  if (P10_BEAT_TERMINAL_STATUSES.has(prior.status)) {
    pushError(
      errors,
      P10BeatErrorCode.RetiredReactivationForbidden,
      'next.status',
      'RETIRED beat cannot be mutated or reactivated.',
    );
  }

  // Published or Active beat amendments require explicit amendmentMetadata
  const isPublishedOrActive = prior.status === 'PUBLISHED' || prior.status === 'ACTIVE';
  const defChanged =
    next.code !== prior.code ||
    next.name !== prior.name ||
    next.description !== prior.description ||
    next.classification !== prior.classification;

  if (isPublishedOrActive && (defChanged || next.status === prior.status)) {
    if (next.amendmentMetadata === null) {
      pushError(
        errors,
        P10BeatErrorCode.PublishedReplacementForbidden,
        'next.amendmentMetadata',
        `Amending a '${prior.status}' beat requires explicit amendmentMetadata (silent replacement is forbidden).`,
      );
    }
  }

  if (prior.status !== next.status) {
    const trRes = validateBeatLifecycleTransition({
      record: prior,
      targetStatus: next.status,
      transitionedAtUtc: next.lifecycleChangedAtUtc,
      transitionedByActorId: next.lifecycleChangedByActorId,
      actorKind: next.concurrency.actorKind,
      reason: next.lifecycleReason,
      territory: options.territory,
    });
    if (!trRes.ok) errors.push(...trRes.errors);
  }

  const btRes = validateP10HistoricalRevisionAppend(prior.biTemporal, next.biTemporal);
  if (!btRes.ok) {
    pushError(
      errors,
      P10BeatErrorCode.HistoricalRewriteForbidden,
      'next.biTemporal',
      btRes.errors.map((e) => e.message).join('; '),
    );
  }

  const concRes = validateP10ConcurrencyMetadata(next.concurrency, prior.concurrency);
  if (!concRes.ok) {
    const hasAi = concRes.errors.some((e) => e.code === 'P10_AI_ACTOR_FORBIDDEN');
    pushError(
      errors,
      hasAi ? P10BeatErrorCode.AiActorForbidden : P10BeatErrorCode.VersionConflict,
      'next.concurrency',
      concRes.errors.map((e) => e.message).join('; '),
    );
  }

  return finalize(next, errors);
}
