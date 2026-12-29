/**
 * P10.02 — Pure, Deterministic, Fail-Closed Territory Hierarchy & Lifecycle Validators.
 *
 * Reuses P10.01 validators directly without modifying them:
 * - `validateP10Identifier`
 * - `validateP10TenantContext` / cross-tenant rules
 * - `validateP10BiTemporalMetadata` / `validateP10HistoricalRevisionAppend`
 * - `validateP10ConcurrencyMetadata`
 * - `validateP10TraceContext`
 *
 * Zero `Date.now`, `new Date`, `Math.random`, `parseFloat`, DOM, or Node I/O.
 * Deep-import only; `src/shared/index.ts` is intentionally NOT modified.
 */

import {
  validateP10BiTemporalMetadata,
  validateP10ConcurrencyMetadata,
  validateP10HistoricalRevisionAppend,
  validateP10Identifier,
  validateP10TenantContext,
  validateP10TraceContext,
} from './fieldSalesFoundationValidators.ts';
import { FORBIDDEN_PROTOTYPE_KEYS } from './inventoryEvidenceContracts.ts';
import { ActorKind, type TenantId } from './security.ts';
import {
  P10_TERRITORY_CLASSIFICATIONS,
  P10_TERRITORY_CONTRACT_VERSION,
  P10_TERRITORY_LIFECYCLE_STATUSES,
  P10_TERRITORY_LIFECYCLE_TRANSITIONS,
  P10_TERRITORY_MAX_DESCRIPTION_LENGTH,
  P10_TERRITORY_MAX_HIERARCHY_NODES,
  P10_TERRITORY_MAX_METADATA_KEYS,
  P10_TERRITORY_MAX_TEXT_LENGTH,
  P10_TERRITORY_NON_CLAIMS,
  P10_TERRITORY_TECHNICAL_SAFETY_DEPTH_LIMIT,
  P10_TERRITORY_TERMINAL_STATUSES,
  P10TerritoryErrorCode,
  type P10ChildImpactItem,
  type P10ChildReviewFlag,
  type P10ParentLifecycleImpactReport,
  type P10TerritoryError,
  type P10TerritoryHierarchySummary,
  type P10TerritoryLifecycleStatus,
  type P10TerritoryRecord,
  type P10TerritoryResult,
  type P10TerritoryTransitionOutcome,
  type P10TerritoryTransitionRequest,
} from './territoryHierarchyContracts.ts';
import { isValidIsoUtcTimestamp } from './vanSalesValidators.ts';

const MAX_SCAN_DEPTH = 10;
const MAX_SCAN_NODES = 2_000;
const CONTROL_CHAR_REGEX = /[\u0000-\u001f\u007f]/;
const SAFE_CODE_REGEX = /^[A-Za-z0-9][A-Za-z0-9._-]{1,63}$/;
const SAFE_TYPE_REGEX = /^[A-Za-z][A-Za-z0-9._-]{1,63}$/;
const SAFE_ACTOR_REGEX = /^[A-Za-z0-9._:-]{3,128}$/;
const SAFE_META_KEY_REGEX = /^[a-zA-Z][a-zA-Z0-9._-]{0,63}$/;

const CLASSIFICATION_SET: ReadonlySet<string> = new Set(P10_TERRITORY_CLASSIFICATIONS);
const LIFECYCLE_STATUS_SET: ReadonlySet<string> = new Set(P10_TERRITORY_LIFECYCLE_STATUSES);

function pushError(
  errors: P10TerritoryError[],
  code: P10TerritoryErrorCode,
  path: string,
  message: string,
): void {
  errors.push({ code, path, message });
}

function finalize<T>(value: T, errors: P10TerritoryError[]): P10TerritoryResult<T> {
  if (errors.length > 0) {
    return Object.freeze({ ok: false as const, errors: Object.freeze([...errors]) });
  }
  const empty: readonly [] = Object.freeze([]);
  return Object.freeze({ ok: true as const, value, errors: empty });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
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

function scanHostileInput(root: unknown, rootPath: string, errors: P10TerritoryError[]): boolean {
  let nodeCount = 0;
  const inStack = new WeakSet<object>();
  let ok = true;

  function visit(node: unknown, path: string, depth: number): void {
    if (!ok) return;
    if (depth > MAX_SCAN_DEPTH) {
      pushError(errors, P10TerritoryErrorCode.HostileInput, path, 'Max nesting depth exceeded.');
      ok = false;
      return;
    }
    if (typeof node === 'symbol' || typeof node === 'function') {
      pushError(errors, P10TerritoryErrorCode.HostileInput, path, `Forbidden value type '${typeof node}'.`);
      ok = false;
      return;
    }
    if (node === null || typeof node !== 'object') return;
    if (inStack.has(node)) {
      pushError(errors, P10TerritoryErrorCode.HostileInput, path, 'Circular reference detected.');
      ok = false;
      return;
    }
    nodeCount += 1;
    if (nodeCount > MAX_SCAN_NODES) {
      pushError(errors, P10TerritoryErrorCode.HostileInput, path, 'Max node count exceeded.');
      ok = false;
      return;
    }
    inStack.add(node);

    if (Object.getOwnPropertySymbols(node).length > 0) {
      pushError(errors, P10TerritoryErrorCode.HostileInput, path, 'Symbol keys are forbidden.');
      ok = false;
      return;
    }

    for (const key of Object.getOwnPropertyNames(node)) {
      if (FORBIDDEN_PROTOTYPE_KEYS.has(key)) {
        pushError(
          errors,
          P10TerritoryErrorCode.HostileInput,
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
          P10TerritoryErrorCode.HostileInput,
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

export function normalizeTerritoryCode(code: string): string {
  return code.trim().toLowerCase();
}

function checkParentLifecycleCompatibility(
  childStatus: P10TerritoryLifecycleStatus,
  parentStatus: P10TerritoryLifecycleStatus,
  path: string,
  errors: P10TerritoryError[],
): void {
  if (parentStatus === 'DRAFT' && childStatus === 'ACTIVE') {
    pushError(
      errors,
      P10TerritoryErrorCode.ParentLifecycleConflict,
      path,
      'Child territory cannot be ACTIVE under a DRAFT parent territory.',
    );
  } else if (parentStatus === 'SUSPENDED' && childStatus === 'ACTIVE') {
    pushError(
      errors,
      P10TerritoryErrorCode.ParentLifecycleConflict,
      path,
      'Child territory cannot be ACTIVE under a SUSPENDED parent territory.',
    );
  } else if (parentStatus === 'RETIRED' && childStatus === 'ACTIVE') {
    pushError(
      errors,
      P10TerritoryErrorCode.ParentLifecycleConflict,
      path,
      'Child territory cannot be ACTIVE under a RETIRED parent territory.',
    );
  }
}

// ---------------------------------------------------------------------------
// 1. Single Territory Record Validator
// ---------------------------------------------------------------------------

export function validateTerritoryRecord(
  record: unknown,
  expectedTenantId: string,
  options: { readonly requireVerifiedTenantSource?: boolean } = {},
): P10TerritoryResult<P10TerritoryRecord> {
  const errors: P10TerritoryError[] = [];
  if (!scanHostileInput(record, 'territory', errors)) {
    return finalize(null as unknown as P10TerritoryRecord, errors);
  }
  if (!isRecord(record)) {
    pushError(errors, P10TerritoryErrorCode.MalformedInput, 'territory', 'Territory record must be an object.');
    return finalize(null as unknown as P10TerritoryRecord, errors);
  }

  if (record.contractVersion !== P10_TERRITORY_CONTRACT_VERSION) {
    pushError(
      errors,
      P10TerritoryErrorCode.UnsupportedContractVersion,
      'territory.contractVersion',
      `contractVersion must equal '${P10_TERRITORY_CONTRACT_VERSION}'.`,
    );
  }

  const terIdRes = validateP10Identifier(record.territoryId, 'p10_territory', 'territory.territoryId');
  if (!terIdRes.ok) {
    pushError(
      errors,
      P10TerritoryErrorCode.FoundationValidationFailed,
      'territory.territoryId',
      terIdRes.errors.map((e) => e.message).join('; '),
    );
  }

  const tenantCtxRes = validateP10TenantContext(
    {
      tenantId: record.tenantId,
      isolationMode: 'strict_row_scoped',
      source: record.tenantSource,
    },
    { requireVerifiedSource: options.requireVerifiedTenantSource ?? true },
  );
  if (!tenantCtxRes.ok) {
    pushError(
      errors,
      P10TerritoryErrorCode.FoundationValidationFailed,
      'territory.tenantId',
      tenantCtxRes.errors.map((e) => e.message).join('; '),
    );
  } else if (record.tenantId !== expectedTenantId) {
    pushError(
      errors,
      P10TerritoryErrorCode.CrossTenantParent,
      'territory.tenantId',
      `Territory tenantId '${String(record.tenantId)}' does not match expected '${expectedTenantId}'.`,
    );
  }

  if (
    typeof record.code !== 'string' ||
    record.code.trim() !== record.code ||
    CONTROL_CHAR_REGEX.test(record.code) ||
    !SAFE_CODE_REGEX.test(record.code)
  ) {
    pushError(
      errors,
      P10TerritoryErrorCode.InvalidCode,
      'territory.code',
      'Territory code must be 2-64 trimmed safe characters ([A-Za-z0-9._-]).',
    );
  }

  if (
    typeof record.name !== 'string' ||
    record.name.trim().length < 2 ||
    record.name.length > P10_TERRITORY_MAX_TEXT_LENGTH ||
    CONTROL_CHAR_REGEX.test(record.name)
  ) {
    pushError(
      errors,
      P10TerritoryErrorCode.InvalidName,
      'territory.name',
      `Territory name must be 2-${P10_TERRITORY_MAX_TEXT_LENGTH} safe characters.`,
    );
  }

  if (
    typeof record.territoryType !== 'string' ||
    record.territoryType.trim() !== record.territoryType ||
    CONTROL_CHAR_REGEX.test(record.territoryType) ||
    !SAFE_TYPE_REGEX.test(record.territoryType)
  ) {
    pushError(
      errors,
      P10TerritoryErrorCode.InvalidTerritoryType,
      'territory.territoryType',
      'territoryType must be a caller-defined label (2-64 safe chars starting with a letter).',
    );
  }

  if (typeof record.classification !== 'string' || !CLASSIFICATION_SET.has(record.classification)) {
    pushError(
      errors,
      P10TerritoryErrorCode.InvalidClassification,
      'territory.classification',
      `Unsupported classification '${String(record.classification)}'.`,
    );
  }

  if (record.parentTerritoryId !== null) {
    const parentIdRes = validateP10Identifier(
      record.parentTerritoryId,
      'p10_territory',
      'territory.parentTerritoryId',
    );
    if (!parentIdRes.ok) {
      pushError(
        errors,
        P10TerritoryErrorCode.FoundationValidationFailed,
        'territory.parentTerritoryId',
        parentIdRes.errors.map((e) => e.message).join('; '),
      );
    } else if (record.parentTerritoryId === record.territoryId) {
      pushError(
        errors,
        P10TerritoryErrorCode.SelfParenting,
        'territory.parentTerritoryId',
        'Territory cannot reference itself as parent.',
      );
    }
    if (record.classification === 'root') {
      pushError(
        errors,
        P10TerritoryErrorCode.RootCannotHaveParent,
        'territory.parentTerritoryId',
        "Territory with classification 'root' must have parentTerritoryId === null.",
      );
    }
    if (record.parentTenantId !== null && record.parentTenantId !== expectedTenantId) {
      pushError(
        errors,
        P10TerritoryErrorCode.CrossTenantParent,
        'territory.parentTenantId',
        `Cross-tenant parent reference rejected ('${String(record.parentTenantId)}' !== '${expectedTenantId}').`,
      );
    }
  } else if (record.parentTenantId !== null) {
    pushError(
      errors,
      P10TerritoryErrorCode.MalformedInput,
      'territory.parentTenantId',
      'parentTenantId must be null when parentTerritoryId is null.',
    );
  }

  if (record.description !== null) {
    if (
      typeof record.description !== 'string' ||
      record.description.length > P10_TERRITORY_MAX_DESCRIPTION_LENGTH ||
      CONTROL_CHAR_REGEX.test(record.description)
    ) {
      pushError(
        errors,
        P10TerritoryErrorCode.MalformedInput,
        'territory.description',
        `description must be null or <= ${P10_TERRITORY_MAX_DESCRIPTION_LENGTH} safe chars.`,
      );
    }
  }

  if (!isRecord(record.metadata)) {
    pushError(errors, P10TerritoryErrorCode.InvalidMetadata, 'territory.metadata', 'metadata must be a flat string map.');
  } else {
    const keys = Object.keys(record.metadata);
    if (keys.length > P10_TERRITORY_MAX_METADATA_KEYS) {
      pushError(
        errors,
        P10TerritoryErrorCode.InvalidMetadata,
        'territory.metadata',
        `metadata exceeds max key count (${P10_TERRITORY_MAX_METADATA_KEYS}).`,
      );
    }
    for (const k of keys) {
      if (!SAFE_META_KEY_REGEX.test(k)) {
        pushError(
          errors,
          P10TerritoryErrorCode.InvalidMetadata,
          `territory.metadata.${k}`,
          `Invalid metadata key '${k}'.`,
        );
      }
      const v = record.metadata[k];
      if (typeof v !== 'string' || v.length > P10_TERRITORY_MAX_TEXT_LENGTH || CONTROL_CHAR_REGEX.test(v)) {
        pushError(
          errors,
          P10TerritoryErrorCode.InvalidMetadata,
          `territory.metadata.${k}`,
          `Metadata value for '${k}' must be a safe string <= ${P10_TERRITORY_MAX_TEXT_LENGTH} chars.`,
        );
      }
    }
  }

  if (typeof record.status !== 'string' || !LIFECYCLE_STATUS_SET.has(record.status)) {
    pushError(
      errors,
      P10TerritoryErrorCode.InvalidLifecycleStatus,
      'territory.status',
      `Unsupported lifecycle status '${String(record.status)}'.`,
    );
  }

  const createdMs = parseIsoUtcEpochMs(record.createdAtUtc);
  if (createdMs === null) {
    pushError(
      errors,
      P10TerritoryErrorCode.HistoricalInvariantViolation,
      'territory.createdAtUtc',
      'createdAtUtc must be a valid ISO-8601 UTC timestamp.',
    );
  }
  if (typeof record.createdByActorId !== 'string' || !SAFE_ACTOR_REGEX.test(record.createdByActorId)) {
    pushError(
      errors,
      P10TerritoryErrorCode.HistoricalInvariantViolation,
      'territory.createdByActorId',
      'createdByActorId must be a valid actor ID.',
    );
  }
  const changedMs = parseIsoUtcEpochMs(record.lifecycleChangedAtUtc);
  if (changedMs === null) {
    pushError(
      errors,
      P10TerritoryErrorCode.HistoricalInvariantViolation,
      'territory.lifecycleChangedAtUtc',
      'lifecycleChangedAtUtc must be a valid ISO-8601 UTC timestamp.',
    );
  } else if (createdMs !== null && changedMs < createdMs) {
    pushError(
      errors,
      P10TerritoryErrorCode.HistoricalInvariantViolation,
      'territory.lifecycleChangedAtUtc',
      'lifecycleChangedAtUtc must not precede createdAtUtc.',
    );
  }
  if (
    typeof record.lifecycleChangedByActorId !== 'string' ||
    !SAFE_ACTOR_REGEX.test(record.lifecycleChangedByActorId)
  ) {
    pushError(
      errors,
      P10TerritoryErrorCode.HistoricalInvariantViolation,
      'territory.lifecycleChangedByActorId',
      'lifecycleChangedByActorId must be a valid actor ID.',
    );
  }
  if (record.lifecycleReason !== null) {
    if (
      typeof record.lifecycleReason !== 'string' ||
      record.lifecycleReason.trim().length < 3 ||
      record.lifecycleReason.length > P10_TERRITORY_MAX_TEXT_LENGTH ||
      CONTROL_CHAR_REGEX.test(record.lifecycleReason)
    ) {
      pushError(
        errors,
        P10TerritoryErrorCode.MissingLifecycleReason,
        'territory.lifecycleReason',
        'lifecycleReason must be null or 3-256 safe chars.',
      );
    }
  }

  const btRes = validateP10BiTemporalMetadata(record.biTemporal, expectedTenantId);
  if (!btRes.ok) {
    pushError(
      errors,
      P10TerritoryErrorCode.FoundationValidationFailed,
      'territory.biTemporal',
      btRes.errors.map((e) => e.message).join('; '),
    );
  }

  const concRes = validateP10ConcurrencyMetadata(record.concurrency);
  if (!concRes.ok) {
    const hasAi = concRes.errors.some((e) => e.code === 'P10_AI_ACTOR_FORBIDDEN');
    pushError(
      errors,
      hasAi
        ? P10TerritoryErrorCode.AiActorForbidden
        : P10TerritoryErrorCode.VersionConflict,
      'territory.concurrency',
      concRes.errors.map((e) => e.message).join('; '),
    );
  }

  if (record.trace !== null) {
    const traceRes = validateP10TraceContext(record.trace);
    if (!traceRes.ok) {
      pushError(
        errors,
        P10TerritoryErrorCode.FoundationValidationFailed,
        'territory.trace',
        traceRes.errors.map((e) => e.message).join('; '),
      );
    }
  }

  return finalize(record as unknown as P10TerritoryRecord, errors);
}

// ---------------------------------------------------------------------------
// 2. Hierarchy Graph Validator
// ---------------------------------------------------------------------------

export interface P10HierarchyValidationOptions {
  /** Optional caller-supplied policy depth limit (no hardcoded business depth). */
  readonly maxHierarchyDepth?: number;
  readonly requireVerifiedTenantSource?: boolean;
}

export function validateTerritoryHierarchy(
  territories: readonly P10TerritoryRecord[],
  expectedTenantId: TenantId,
  options: P10HierarchyValidationOptions = {},
): P10TerritoryResult<P10TerritoryHierarchySummary> {
  const errors: P10TerritoryError[] = [];
  if (!Array.isArray(territories)) {
    pushError(errors, P10TerritoryErrorCode.MalformedInput, 'territories', 'territories must be an array.');
    return finalize(null as unknown as P10TerritoryHierarchySummary, errors);
  }
  if (territories.length > P10_TERRITORY_MAX_HIERARCHY_NODES) {
    pushError(
      errors,
      P10TerritoryErrorCode.MalformedInput,
      'territories',
      `Territory count exceeds safety cap (${P10_TERRITORY_MAX_HIERARCHY_NODES}).`,
    );
    return finalize(null as unknown as P10TerritoryHierarchySummary, errors);
  }

  const effectiveMaxDepth =
    options.maxHierarchyDepth !== undefined
      ? Math.min(options.maxHierarchyDepth, P10_TERRITORY_TECHNICAL_SAFETY_DEPTH_LIMIT)
      : P10_TERRITORY_TECHNICAL_SAFETY_DEPTH_LIMIT;

  if (
    options.maxHierarchyDepth !== undefined &&
    (!Number.isSafeInteger(options.maxHierarchyDepth) || options.maxHierarchyDepth < 0)
  ) {
    pushError(
      errors,
      P10TerritoryErrorCode.MalformedInput,
      'options.maxHierarchyDepth',
      'maxHierarchyDepth must be a non-negative safe integer.',
    );
  }

  const byId = new Map<string, P10TerritoryRecord>();
  const seenCodes = new Map<string, string>();
  const childrenByParentId = new Map<string, P10TerritoryRecord[]>();
  let rootCount = 0;

  for (let i = 0; i < territories.length; i += 1) {
    const t = territories[i];
    const recRes = validateTerritoryRecord(t, expectedTenantId, {
      requireVerifiedTenantSource: options.requireVerifiedTenantSource,
    });
    if (!recRes.ok) {
      for (const e of recRes.errors) {
        pushError(errors, e.code, `territories[${i}].${e.path}`, e.message);
      }
      continue;
    }

    if (byId.has(t.territoryId)) {
      pushError(
        errors,
        P10TerritoryErrorCode.DuplicateTerritoryId,
        `territories[${i}].territoryId`,
        `Duplicate territoryId '${t.territoryId}'.`,
      );
    } else {
      byId.set(t.territoryId, t);
    }

    const normCode = normalizeTerritoryCode(t.code);
    const existingId = seenCodes.get(normCode);
    if (existingId !== undefined) {
      pushError(
        errors,
        P10TerritoryErrorCode.DuplicateTerritoryCode,
        `territories[${i}].code`,
        `Duplicate normalized territory code '${normCode}' (already used by '${existingId}').`,
      );
    } else {
      seenCodes.set(normCode, t.territoryId);
    }

    if (t.parentTerritoryId === null) {
      rootCount += 1;
    } else {
      const list = childrenByParentId.get(t.parentTerritoryId) ?? [];
      list.push(t);
      childrenByParentId.set(t.parentTerritoryId, list);
    }
  }

  // Validate parent existence, cross-tenant safety, leaf rule, and lifecycle compatibility
  for (const t of byId.values()) {
    if (t.parentTerritoryId === null) continue;
    if (t.parentTerritoryId === t.territoryId) {
      pushError(
        errors,
        P10TerritoryErrorCode.SelfParenting,
        `territories.${t.territoryId}.parentTerritoryId`,
        `Territory '${t.territoryId}' cannot parent itself.`,
      );
      continue;
    }
    const parent = byId.get(t.parentTerritoryId);
    if (!parent) {
      pushError(
        errors,
        P10TerritoryErrorCode.MissingParentReference,
        `territories.${t.territoryId}.parentTerritoryId`,
        `Parent territory '${t.parentTerritoryId}' not found within tenant '${expectedTenantId}'.`,
      );
      continue;
    }
    if (parent.tenantId !== t.tenantId) {
      pushError(
        errors,
        P10TerritoryErrorCode.CrossTenantParent,
        `territories.${t.territoryId}.parentTerritoryId`,
        `Cross-tenant parent '${parent.territoryId}' rejected.`,
      );
      continue;
    }
    if (parent.classification === 'leaf') {
      pushError(
        errors,
        P10TerritoryErrorCode.LeafCannotHaveChildren,
        `territories.${t.territoryId}.parentTerritoryId`,
        `Leaf territory '${parent.territoryId}' cannot have child '${t.territoryId}'.`,
      );
    }
    checkParentLifecycleCompatibility(
      t.status,
      parent.status,
      `territories.${t.territoryId}.status`,
      errors,
    );
  }

  // Cycle detection & depth measurement by walking up ancestor chain
  let maxObservedDepth = 0;
  const reportedCycles = new Set<string>();

  for (const t of byId.values()) {
    const visited = new Set<string>([t.territoryId]);
    let curr: P10TerritoryRecord | undefined = t;
    let depth = 0;

    while (curr && curr.parentTerritoryId !== null) {
      if (visited.has(curr.parentTerritoryId)) {
        const cycleKey = [...visited].sort().join('->');
        if (!reportedCycles.has(cycleKey)) {
          reportedCycles.add(cycleKey);
          pushError(
            errors,
            P10TerritoryErrorCode.CircularHierarchy,
            `territories.${t.territoryId}`,
            `Circular territory hierarchy detected involving '${curr.territoryId}' -> '${curr.parentTerritoryId}'.`,
          );
        }
        break;
      }
      const next = byId.get(curr.parentTerritoryId);
      if (!next) break;
      visited.add(next.territoryId);
      depth += 1;
      if (depth > effectiveMaxDepth) {
        pushError(
          errors,
          P10TerritoryErrorCode.HierarchyDepthExceeded,
          `territories.${t.territoryId}`,
          `Territory hierarchy depth exceeded maximum allowed (${effectiveMaxDepth}).`,
        );
        break;
      }
      curr = next;
    }
    if (depth > maxObservedDepth) {
      maxObservedDepth = depth;
    }
  }

  return finalize(
    Object.freeze({
      tenantId: expectedTenantId,
      totalTerritories: byId.size,
      rootCount,
      maxObservedDepth,
      isAcyclic: true as const,
      nonClaims: P10_TERRITORY_NON_CLAIMS,
    }),
    errors,
  );
}

// ---------------------------------------------------------------------------
// 3. Lifecycle Transition Validator
// ---------------------------------------------------------------------------

export function validateTerritoryLifecycleTransition(
  request: unknown,
): P10TerritoryResult<P10TerritoryTransitionOutcome> {
  const errors: P10TerritoryError[] = [];
  if (!scanHostileInput(request, 'transition', errors)) {
    return finalize(null as unknown as P10TerritoryTransitionOutcome, errors);
  }
  if (!isRecord(request)) {
    pushError(errors, P10TerritoryErrorCode.MalformedInput, 'transition', 'Transition request must be an object.');
    return finalize(null as unknown as P10TerritoryTransitionOutcome, errors);
  }

  const req = request as unknown as P10TerritoryTransitionRequest;
  const territory = req.territory;
  const terRes = validateTerritoryRecord(territory, territory?.tenantId);
  if (!terRes.ok) {
    errors.push(...terRes.errors);
    return finalize(null as unknown as P10TerritoryTransitionOutcome, errors);
  }

  if (typeof req.targetStatus !== 'string' || !LIFECYCLE_STATUS_SET.has(req.targetStatus)) {
    pushError(
      errors,
      P10TerritoryErrorCode.InvalidLifecycleStatus,
      'transition.targetStatus',
      `Unsupported targetStatus '${String(req.targetStatus)}'.`,
    );
    return finalize(null as unknown as P10TerritoryTransitionOutcome, errors);
  }

  if (req.actorKind === ActorKind.AiAgent) {
    pushError(
      errors,
      P10TerritoryErrorCode.AiActorForbidden,
      'transition.actorKind',
      'AI agents cannot execute territory lifecycle transitions.',
    );
  } else if (req.actorKind !== ActorKind.HumanUser && req.actorKind !== ActorKind.ServiceAccount) {
    pushError(
      errors,
      P10TerritoryErrorCode.MalformedInput,
      'transition.actorKind',
      `Unsupported actorKind '${String(req.actorKind)}'.`,
    );
  }

  if (typeof req.changedByActorId !== 'string' || !SAFE_ACTOR_REGEX.test(req.changedByActorId)) {
    pushError(
      errors,
      P10TerritoryErrorCode.HistoricalInvariantViolation,
      'transition.changedByActorId',
      'changedByActorId must be a valid actor ID.',
    );
  }

  const changedMs = parseIsoUtcEpochMs(req.changedAtUtc);
  const prevChangedMs = parseIsoUtcEpochMs(territory.lifecycleChangedAtUtc);
  if (changedMs === null) {
    pushError(
      errors,
      P10TerritoryErrorCode.HistoricalInvariantViolation,
      'transition.changedAtUtc',
      'changedAtUtc must be a valid ISO-8601 UTC timestamp.',
    );
  } else if (prevChangedMs !== null && changedMs < prevChangedMs) {
    pushError(
      errors,
      P10TerritoryErrorCode.HistoricalInvariantViolation,
      'transition.changedAtUtc',
      'changedAtUtc must not precede current lifecycleChangedAtUtc.',
    );
  }

  const concRes = validateP10ConcurrencyMetadata(req.nextConcurrency, territory.concurrency);
  if (!concRes.ok) {
    const hasAi = concRes.errors.some((e) => e.code === 'P10_AI_ACTOR_FORBIDDEN');
    pushError(
      errors,
      hasAi ? P10TerritoryErrorCode.AiActorForbidden : P10TerritoryErrorCode.VersionConflict,
      'transition.nextConcurrency',
      concRes.errors.map((e) => e.message).join('; '),
    );
  }

  if (P10_TERRITORY_TERMINAL_STATUSES.has(territory.status)) {
    pushError(
      errors,
      P10TerritoryErrorCode.RetiredReactivationForbidden,
      'transition.targetStatus',
      `Retired territory '${territory.territoryId}' is terminal and cannot transition to '${req.targetStatus}'.`,
    );
  } else if (!P10_TERRITORY_LIFECYCLE_TRANSITIONS[territory.status].includes(req.targetStatus)) {
    pushError(
      errors,
      P10TerritoryErrorCode.InvalidLifecycleTransition,
      'transition.targetStatus',
      `Transition '${territory.status}' -> '${req.targetStatus}' is not permitted.`,
    );
  }

  if (
    (req.targetStatus === 'SUSPENDED' || req.targetStatus === 'RETIRED') &&
    (typeof req.reason !== 'string' || req.reason.trim().length < 3 || CONTROL_CHAR_REGEX.test(req.reason))
  ) {
    pushError(
      errors,
      P10TerritoryErrorCode.MissingLifecycleReason,
      'transition.reason',
      `Lifecycle transition to '${req.targetStatus}' requires an explicit reason (>= 3 safe chars).`,
    );
  }

  if (territory.parentTerritoryId !== null) {
    if (req.parentTerritory === null) {
      if (req.targetStatus === 'ACTIVE') {
        pushError(
          errors,
          P10TerritoryErrorCode.MissingParentReference,
          'transition.parentTerritory',
          'Parent territory record is required to verify activation lifecycle compatibility.',
        );
      }
    } else if (req.parentTerritory.tenantId !== territory.tenantId) {
      pushError(
        errors,
        P10TerritoryErrorCode.CrossTenantParent,
        'transition.parentTerritory.tenantId',
        'Parent territory belongs to a different tenant.',
      );
    } else if (req.parentTerritory.territoryId !== territory.parentTerritoryId) {
      pushError(
        errors,
        P10TerritoryErrorCode.MissingParentReference,
        'transition.parentTerritory.territoryId',
        'Provided parentTerritory does not match territory.parentTerritoryId.',
      );
    } else {
      checkParentLifecycleCompatibility(
        req.targetStatus,
        req.parentTerritory.status,
        'transition.targetStatus',
        errors,
      );
    }
  }

  return finalize(
    Object.freeze({
      territoryId: territory.territoryId,
      fromStatus: territory.status,
      toStatus: req.targetStatus,
      nextAggregateVersion: req.nextConcurrency?.aggregateVersion ?? 0,
      isTerminalTarget: P10_TERRITORY_TERMINAL_STATUSES.has(req.targetStatus),
      silentChildCascadePerformed: false as const,
    }),
    errors,
  );
}

// ---------------------------------------------------------------------------
// 4. Historical Territory Revision Update Validator
// ---------------------------------------------------------------------------

export function validateTerritoryRevisionUpdate(
  prior: P10TerritoryRecord,
  next: P10TerritoryRecord,
): P10TerritoryResult<P10TerritoryRecord> {
  const errors: P10TerritoryError[] = [];
  if (!scanHostileInput(prior, 'prior', errors) || !scanHostileInput(next, 'next', errors)) {
    return finalize(next, errors);
  }
  const priorRes = validateTerritoryRecord(prior, prior.tenantId);
  if (!priorRes.ok) errors.push(...priorRes.errors);
  const nextRes = validateTerritoryRecord(next, prior.tenantId);
  if (!nextRes.ok) errors.push(...nextRes.errors);

  if (next.territoryId !== prior.territoryId) {
    pushError(
      errors,
      P10TerritoryErrorCode.HistoricalInvariantViolation,
      'next.territoryId',
      'Revision update must preserve territoryId.',
    );
  }
  if (next.createdAtUtc !== prior.createdAtUtc || next.createdByActorId !== prior.createdByActorId) {
    pushError(
      errors,
      P10TerritoryErrorCode.CreationMetadataTampered,
      'next.createdAtUtc',
      'Creation metadata (createdAtUtc, createdByActorId) is immutable.',
    );
  }

  const btAppendRes = validateP10HistoricalRevisionAppend(prior.biTemporal, next.biTemporal);
  if (!btAppendRes.ok) {
    pushError(
      errors,
      P10TerritoryErrorCode.HistoricalInvariantViolation,
      'next.biTemporal',
      btAppendRes.errors.map((e) => e.message).join('; '),
    );
  }

  const concRes = validateP10ConcurrencyMetadata(next.concurrency, prior.concurrency);
  if (!concRes.ok) {
    pushError(
      errors,
      P10TerritoryErrorCode.VersionConflict,
      'next.concurrency',
      concRes.errors.map((e) => e.message).join('; '),
    );
  }

  if (prior.status !== next.status) {
    if (P10_TERRITORY_TERMINAL_STATUSES.has(prior.status)) {
      pushError(
        errors,
        P10TerritoryErrorCode.RetiredReactivationForbidden,
        'next.status',
        `Retired territory cannot transition from '${prior.status}' to '${next.status}'.`,
      );
    } else if (!P10_TERRITORY_LIFECYCLE_TRANSITIONS[prior.status].includes(next.status)) {
      pushError(
        errors,
        P10TerritoryErrorCode.InvalidLifecycleTransition,
        'next.status',
        `Invalid status transition '${prior.status}' -> '${next.status}'.`,
      );
    }
  }

  return finalize(next, errors);
}

// ---------------------------------------------------------------------------
// 5. Non-Cascading Parent Lifecycle Impact Assessment
// ---------------------------------------------------------------------------

export function assessParentLifecycleImpact(
  parent: P10TerritoryRecord,
  targetParentStatus: P10TerritoryLifecycleStatus,
  allTerritories: readonly P10TerritoryRecord[],
): P10TerritoryResult<P10ParentLifecycleImpactReport> {
  const errors: P10TerritoryError[] = [];
  if (!scanHostileInput(parent, 'parent', errors)) {
    return finalize(null as unknown as P10ParentLifecycleImpactReport, errors);
  }
  if (!LIFECYCLE_STATUS_SET.has(targetParentStatus)) {
    pushError(
      errors,
      P10TerritoryErrorCode.InvalidLifecycleStatus,
      'targetParentStatus',
      `Unsupported targetParentStatus '${String(targetParentStatus)}'.`,
    );
    return finalize(null as unknown as P10ParentLifecycleImpactReport, errors);
  }

  const impacted: P10ChildImpactItem[] = [];
  for (const t of allTerritories) {
    if (t.tenantId !== parent.tenantId) continue;
    if (t.parentTerritoryId !== parent.territoryId) continue;
    let flag: P10ChildReviewFlag = 'no_impact';
    if (targetParentStatus === 'SUSPENDED' && t.status === 'ACTIVE') {
      flag = 'requires_review_parent_suspended';
    } else if (targetParentStatus === 'RETIRED' && (t.status === 'ACTIVE' || t.status === 'SUSPENDED')) {
      flag = 'requires_review_parent_retired';
    }
    impacted.push(
      Object.freeze({
        childTerritoryId: t.territoryId,
        childStatus: t.status,
        reviewFlag: flag,
        childMutated: false as const,
      }),
    );
  }

  return finalize(
    Object.freeze({
      parentTerritoryId: parent.territoryId,
      targetParentStatus,
      impactedChildren: Object.freeze(impacted),
      totalImpactedCount: impacted.filter((c) => c.reviewFlag !== 'no_impact').length,
      autoCascaded: false as const,
    }),
    errors,
  );
}
