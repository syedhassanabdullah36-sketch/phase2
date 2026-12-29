/**
 * P10.05 — Pure, Deterministic Effective-Dated Territory Assignment Validators.
 *
 * DB-agnostic, isomorphic, non-mutating validators layered on P10.01–P10.04,
 * P5 customer references, and security `ActorId` + explicit P11 external refs.
 *
 * Zero `Date.now`, `new Date`, `Math.random`, `parseFloat`, DOM, or Node I/O.
 * Deep-import only; `src/shared/index.ts` is intentionally NOT modified.
 */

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
import {
  P10_ASSIGNMENT_CLASSIFICATIONS,
  P10_ASSIGNMENT_CONTRACT_VERSION,
  P10_ASSIGNMENT_ID_PREFIX,
  P10_ASSIGNMENT_LIFECYCLE_STATUSES,
  P10_ASSIGNMENT_LIFECYCLE_TRANSITIONS,
  P10_ASSIGNMENT_TERMINAL_STATUSES,
  P10_ASSIGNMENT_VERSION_ID_PREFIX,
  P10_CUSTOMER_ASSIGNMENT_ROLES,
  P10_EMPLOYEE_ASSIGNMENT_ROLES,
  P10AssignmentErrorCode,
  type P10AssignmentError,
  type P10AssignmentLifecycleStatus,
  type P10AssignmentResult,
  type P10AssignmentRole,
  type P10AssignmentSetValidationSummary,
  type P10AssignmentSubjectRef,
  type P10AssignmentTransitionInput,
  type P10CompatibleOverlapSummary,
  type P10TerritoryAssignmentRecord,
} from './territoryAssignmentContracts.ts';
import type { P10TerritoryRecord } from './territoryHierarchyContracts.ts';
import { isValidIsoUtcTimestamp } from './vanSalesValidators.ts';

const MAX_SCAN_DEPTH = 12;
const MAX_SCAN_NODES = 4_000;
const CONTROL_CHAR_REGEX = /[\u0000-\u001f\u007f]/;
const SAFE_ID_BODY_REGEX = /^[A-Za-z0-9._-]{3,120}$/;
const SAFE_ACTOR_REGEX = /^[A-Za-z0-9._:-]{3,128}$/;
const SAFE_EXT_ID_REGEX = /^[A-Za-z0-9._:/-]{3,128}$/;

const VALID_CLASSIFICATIONS: ReadonlySet<string> = new Set(P10_ASSIGNMENT_CLASSIFICATIONS);
const VALID_STATUSES: ReadonlySet<string> = new Set(P10_ASSIGNMENT_LIFECYCLE_STATUSES);
const VALID_SOURCE_KINDS: ReadonlySet<string> = new Set([
  'manual_admin',
  'realignment_batch',
  'onboarding_workflow',
  'relief_request',
  'external_import',
]);

function pushError(
  errors: P10AssignmentError[],
  code: P10AssignmentErrorCode,
  path: string,
  message: string,
): void {
  errors.push({ code, path, message });
}

function finalize<T>(value: T, errors: P10AssignmentError[]): P10AssignmentResult<T> {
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

function scanHostileInput(root: unknown, rootPath: string, errors: P10AssignmentError[]): boolean {
  let nodeCount = 0;
  const inStack = new WeakSet<object>();
  let ok = true;

  function visit(node: unknown, path: string, depth: number): void {
    if (!ok) return;
    if (depth > MAX_SCAN_DEPTH) {
      pushError(errors, P10AssignmentErrorCode.HostileInput, path, 'Max scan depth exceeded.');
      ok = false;
      return;
    }
    if (typeof node === 'symbol' || typeof node === 'function') {
      pushError(
        errors,
        P10AssignmentErrorCode.HostileInput,
        path,
        `Forbidden value type '${typeof node}'.`,
      );
      ok = false;
      return;
    }
    if (node === null || typeof node !== 'object') return;
    if (inStack.has(node)) {
      pushError(errors, P10AssignmentErrorCode.HostileInput, path, 'Circular reference detected.');
      ok = false;
      return;
    }
    nodeCount += 1;
    if (nodeCount > MAX_SCAN_NODES) {
      pushError(errors, P10AssignmentErrorCode.HostileInput, path, 'Max scan node count exceeded.');
      ok = false;
      return;
    }
    inStack.add(node);

    if (Object.getOwnPropertySymbols(node).length > 0) {
      pushError(errors, P10AssignmentErrorCode.HostileInput, path, 'Symbol keys are forbidden.');
      ok = false;
      return;
    }

    for (const key of Object.getOwnPropertyNames(node)) {
      if (FORBIDDEN_PROTOTYPE_KEYS.has(key)) {
        pushError(
          errors,
          P10AssignmentErrorCode.HostileInput,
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
          P10AssignmentErrorCode.HostileInput,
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

/**
 * Strict half-open interval overlap check: `[startA, endA) ∩ [startB, endB) ≠ ∅`.
 * `null` end timestamp denotes an open-ended interval (`+∞`).
 * Exact abutment (`endA === startB`) returns `false`.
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

// ---------------------------------------------------------------------------
// 1. Single Assignment Record Validator
// ---------------------------------------------------------------------------

function validateSubjectRef(
  subject: unknown,
  expectedTenantId: string,
  path: string,
  errors: P10AssignmentError[],
): 'CUSTOMER' | 'EMPLOYEE' | null {
  if (!isRecord(subject)) {
    pushError(errors, P10AssignmentErrorCode.MalformedInput, path, 'subject object is required.');
    return null;
  }

  if (subject.kind === 'CUSTOMER') {
    const ref = subject.customerRef;
    if (!isRecord(ref)) {
      pushError(
        errors,
        P10AssignmentErrorCode.InvalidCustomerReference,
        `${path}.customerRef`,
        'customerRef object is required for CUSTOMER assignments.',
      );
      return 'CUSTOMER';
    }
    const tRes = validateP10TenantContext({
      tenantId: ref.tenantId,
      isolationMode: 'strict_row_scoped',
      source: ref.tenantSource,
    });
    if (!tRes.ok) {
      pushError(
        errors,
        P10AssignmentErrorCode.FoundationValidationFailed,
        `${path}.customerRef.tenantId`,
        tRes.errors.map((e) => e.message).join('; '),
      );
    } else if (ref.tenantId !== expectedTenantId) {
      pushError(
        errors,
        P10AssignmentErrorCode.CrossTenantReference,
        `${path}.customerRef.tenantId`,
        `Cross-tenant customer reference rejected ('${String(ref.tenantId)}' !== '${expectedTenantId}').`,
      );
    }
    if (typeof ref.partyId !== 'string' || !SAFE_EXT_ID_REGEX.test(ref.partyId)) {
      pushError(
        errors,
        P10AssignmentErrorCode.InvalidCustomerReference,
        `${path}.customerRef.partyId`,
        'Invalid P5 partyId.',
      );
    }
    if (typeof ref.customerId !== 'string' || !SAFE_EXT_ID_REGEX.test(ref.customerId)) {
      pushError(
        errors,
        P10AssignmentErrorCode.InvalidCustomerReference,
        `${path}.customerRef.customerId`,
        'Invalid P5 customerId.',
      );
    }
    if (
      ref.outletId !== null &&
      (typeof ref.outletId !== 'string' || !SAFE_EXT_ID_REGEX.test(ref.outletId))
    ) {
      pushError(
        errors,
        P10AssignmentErrorCode.InvalidCustomerReference,
        `${path}.customerRef.outletId`,
        'Invalid P5 outletId.',
      );
    }
    const p5Res = validateP10ExternalEntityRef(ref.p5SourceRef, expectedTenantId);
    if (!p5Res.ok) {
      const hasCross = p5Res.errors.some((e) => e.code === 'P10_CROSS_TENANT_REFERENCE');
      pushError(
        errors,
        hasCross
          ? P10AssignmentErrorCode.CrossTenantReference
          : P10AssignmentErrorCode.InvalidCustomerReference,
        `${path}.customerRef.p5SourceRef`,
        p5Res.errors.map((e) => e.message).join('; '),
      );
    } else if (p5Res.value.sourceDomain !== P10SourceDomain.P5_PartyIdentity) {
      pushError(
        errors,
        P10AssignmentErrorCode.InvalidCustomerReference,
        `${path}.customerRef.p5SourceRef.sourceDomain`,
        'CUSTOMER p5SourceRef.sourceDomain must be P5_PartyIdentity.',
      );
    } else if (p5Res.value.sourceEntityId !== ref.customerId) {
      pushError(
        errors,
        P10AssignmentErrorCode.InvalidCustomerReference,
        `${path}.customerRef.p5SourceRef.sourceEntityId`,
        'p5SourceRef.sourceEntityId must match customerRef.customerId.',
      );
    }
    if (ref.ownsCustomerIdentity !== false || ref.coordinatesEstablishIdentity !== false) {
      pushError(
        errors,
        P10AssignmentErrorCode.IdentityOwnershipClaimForbidden,
        `${path}.customerRef`,
        'Assignment cannot own customer identity or establish identity via coordinates.',
      );
    }
    return 'CUSTOMER';
  }

  if (subject.kind === 'EMPLOYEE') {
    const tRes = validateP10TenantContext({
      tenantId: subject.tenantId,
      isolationMode: 'strict_row_scoped',
      source: subject.tenantSource,
    });
    if (!tRes.ok) {
      pushError(
        errors,
        P10AssignmentErrorCode.FoundationValidationFailed,
        `${path}.tenantId`,
        tRes.errors.map((e) => e.message).join('; '),
      );
    } else if (subject.tenantId !== expectedTenantId) {
      pushError(
        errors,
        P10AssignmentErrorCode.CrossTenantReference,
        `${path}.tenantId`,
        `Cross-tenant employee reference rejected ('${String(subject.tenantId)}' !== '${expectedTenantId}').`,
      );
    }
    if (typeof subject.actorId !== 'string' || !SAFE_ACTOR_REGEX.test(subject.actorId)) {
      pushError(
        errors,
        P10AssignmentErrorCode.InvalidEmployeeReference,
        `${path}.actorId`,
        'EMPLOYEE assignment requires a valid security ActorId.',
      );
    }
    if (
      subject.partyId !== null &&
      (typeof subject.partyId !== 'string' || !SAFE_EXT_ID_REGEX.test(subject.partyId))
    ) {
      pushError(
        errors,
        P10AssignmentErrorCode.InvalidEmployeeReference,
        `${path}.partyId`,
        'partyId must be null or a valid P5 PartyId.',
      );
    }
    const p11Res = validateP10ExternalEntityRef(subject.p11SourceRef, expectedTenantId);
    if (!p11Res.ok) {
      const hasCross = p11Res.errors.some((e) => e.code === 'P10_CROSS_TENANT_REFERENCE');
      pushError(
        errors,
        hasCross
          ? P10AssignmentErrorCode.CrossTenantReference
          : P10AssignmentErrorCode.InvalidEmployeeReference,
        `${path}.p11SourceRef`,
        p11Res.errors.map((e) => e.message).join('; '),
      );
    } else if (p11Res.value.sourceDomain !== P10SourceDomain.P11_DownstreamOrPeer) {
      pushError(
        errors,
        P10AssignmentErrorCode.InvalidEmployeeReference,
        `${path}.p11SourceRef.sourceDomain`,
        'EMPLOYEE p11SourceRef.sourceDomain must be P11_DownstreamOrPeer.',
      );
    }
    if (
      subject.ownsEmployeeIdentity !== false ||
      subject.verifiesEmploymentEligibility !== false ||
      subject.hasCanonicalP11ContractInRepo !== false ||
      subject.hasCanonicalP5EmployeeId !== false
    ) {
      pushError(
        errors,
        P10AssignmentErrorCode.IdentityOwnershipClaimForbidden,
        path,
        'EMPLOYEE assignment cannot own employee identity, verify employment eligibility, or claim canonical P11/P5 EmployeeId.',
      );
    }
    return 'EMPLOYEE';
  }

  pushError(
    errors,
    P10AssignmentErrorCode.MalformedInput,
    `${path}.kind`,
    `Unsupported subject kind '${String(subject.kind)}' (expected 'CUSTOMER' or 'EMPLOYEE').`,
  );
  return null;
}

export function validateTerritoryAssignmentRecord(
  record: unknown,
  expectedTenantId: string,
  options: { readonly territory?: P10TerritoryRecord } = {},
): P10AssignmentResult<P10TerritoryAssignmentRecord> {
  const errors: P10AssignmentError[] = [];
  if (!scanHostileInput(record, 'assignment', errors)) {
    return finalize(null as unknown as P10TerritoryAssignmentRecord, errors);
  }
  if (!isRecord(record)) {
    pushError(
      errors,
      P10AssignmentErrorCode.MalformedInput,
      'assignment',
      'Assignment record must be an object.',
    );
    return finalize(null as unknown as P10TerritoryAssignmentRecord, errors);
  }
  if (record.contractVersion !== P10_ASSIGNMENT_CONTRACT_VERSION) {
    pushError(
      errors,
      P10AssignmentErrorCode.UnsupportedContractVersion,
      'assignment.contractVersion',
      `contractVersion must equal '${P10_ASSIGNMENT_CONTRACT_VERSION}'.`,
    );
  }
  if (!isPrefixedId(record.assignmentId, P10_ASSIGNMENT_ID_PREFIX)) {
    pushError(
      errors,
      P10AssignmentErrorCode.InvalidAssignmentId,
      'assignment.assignmentId',
      `assignmentId must start with '${P10_ASSIGNMENT_ID_PREFIX}'.`,
    );
  }
  if (!isPrefixedId(record.assignmentVersionId, P10_ASSIGNMENT_VERSION_ID_PREFIX)) {
    pushError(
      errors,
      P10AssignmentErrorCode.InvalidAssignmentId,
      'assignment.assignmentVersionId',
      `assignmentVersionId must start with '${P10_ASSIGNMENT_VERSION_ID_PREFIX}'.`,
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
      P10AssignmentErrorCode.FoundationValidationFailed,
      'assignment.tenantId',
      tenantRes.errors.map((e) => e.message).join('; '),
    );
  } else if (record.tenantId !== expectedTenantId) {
    pushError(
      errors,
      P10AssignmentErrorCode.CrossTenantReference,
      'assignment.tenantId',
      `Cross-tenant assignment rejected ('${String(record.tenantId)}' !== '${expectedTenantId}').`,
    );
  }

  const subjectKind = validateSubjectRef(
    record.subject,
    expectedTenantId,
    'assignment.subject',
    errors,
  );

  // Territory reference & optional P10.02 territory lifecycle compatibility check
  if (!isRecord(record.territoryRef)) {
    pushError(
      errors,
      P10AssignmentErrorCode.InvalidTerritoryReference,
      'assignment.territoryRef',
      'territoryRef object is required.',
    );
  } else {
    const tCtx = validateP10TenantContext({
      tenantId: record.territoryRef.tenantId,
      isolationMode: 'strict_row_scoped',
      source: record.territoryRef.tenantSource,
    });
    if (!tCtx.ok) {
      pushError(
        errors,
        P10AssignmentErrorCode.InvalidTerritoryReference,
        'assignment.territoryRef.tenantId',
        tCtx.errors.map((e) => e.message).join('; '),
      );
    } else if (record.territoryRef.tenantId !== expectedTenantId) {
      pushError(
        errors,
        P10AssignmentErrorCode.CrossTenantReference,
        'assignment.territoryRef.tenantId',
        'Cross-tenant territory reference rejected.',
      );
    }
    const terIdRes = validateP10Identifier(
      record.territoryRef.territoryId,
      'p10_territory',
      'assignment.territoryRef.territoryId',
    );
    if (!terIdRes.ok) {
      pushError(
        errors,
        P10AssignmentErrorCode.InvalidTerritoryReference,
        'assignment.territoryRef.territoryId',
        terIdRes.errors.map((e) => e.message).join('; '),
      );
    }

    if (options.territory !== undefined) {
      if (options.territory.tenantId !== expectedTenantId) {
        pushError(
          errors,
          P10AssignmentErrorCode.CrossTenantReference,
          'territory.tenantId',
          'Resolved P10TerritoryRecord belongs to a different tenant.',
        );
      }
      if (options.territory.territoryId !== record.territoryRef.territoryId) {
        pushError(
          errors,
          P10AssignmentErrorCode.InvalidTerritoryReference,
          'assignment.territoryRef.territoryId',
          'territoryRef.territoryId does not match provided P10TerritoryRecord.',
        );
      }
      const isNonTerminal =
        typeof record.status === 'string' &&
        (record.status === 'DRAFT' || record.status === 'ACTIVE');
      if (isNonTerminal && options.territory.status === 'RETIRED') {
        pushError(
          errors,
          P10AssignmentErrorCode.TerritoryLifecycleIncompatible,
          'assignment.territoryRef',
          `Cannot maintain '${String(record.status)}' assignment on a RETIRED territory.`,
        );
      }
      if (
        record.status === 'ACTIVE' &&
        (options.territory.status === 'DRAFT' || options.territory.status === 'SUSPENDED')
      ) {
        pushError(
          errors,
          P10AssignmentErrorCode.TerritoryLifecycleIncompatible,
          'assignment.territoryRef',
          `Cannot hold ACTIVE assignment on a '${options.territory.status}' territory.`,
        );
      }
    }
  }

  // Role vs subject kind consistency
  const role = record.assignmentRole;
  if (typeof role !== 'string') {
    pushError(
      errors,
      P10AssignmentErrorCode.InvalidAssignmentRole,
      'assignment.assignmentRole',
      'assignmentRole must be a string.',
    );
  } else if (
    subjectKind === 'CUSTOMER' &&
    !P10_CUSTOMER_ASSIGNMENT_ROLES.has(role as P10AssignmentRole)
  ) {
    pushError(
      errors,
      P10AssignmentErrorCode.InvalidAssignmentRole,
      'assignment.assignmentRole',
      `Role '${role}' is not valid for CUSTOMER assignments.`,
    );
  } else if (
    subjectKind === 'EMPLOYEE' &&
    !P10_EMPLOYEE_ASSIGNMENT_ROLES.has(role as P10AssignmentRole)
  ) {
    pushError(
      errors,
      P10AssignmentErrorCode.InvalidAssignmentRole,
      'assignment.assignmentRole',
      `Role '${role}' is not valid for EMPLOYEE assignments.`,
    );
  }

  if (
    typeof record.classification !== 'string' ||
    !VALID_CLASSIFICATIONS.has(record.classification)
  ) {
    pushError(
      errors,
      P10AssignmentErrorCode.InvalidClassification,
      'assignment.classification',
      `Unsupported classification '${String(record.classification)}'.`,
    );
  }

  if (typeof record.status !== 'string' || !VALID_STATUSES.has(record.status)) {
    pushError(
      errors,
      P10AssignmentErrorCode.InvalidLifecycleStatus,
      'assignment.status',
      `Unsupported assignment status '${String(record.status)}'.`,
    );
  }

  if (
    typeof record.assignmentReason !== 'string' ||
    record.assignmentReason.trim().length < 3 ||
    CONTROL_CHAR_REGEX.test(record.assignmentReason)
  ) {
    pushError(
      errors,
      P10AssignmentErrorCode.MissingReason,
      'assignment.assignmentReason',
      'Explicit non-empty assignmentReason is required.',
    );
  }

  // Provenance
  if (!isRecord(record.provenance)) {
    pushError(
      errors,
      P10AssignmentErrorCode.MissingProvenance,
      'assignment.provenance',
      'provenance metadata object is required.',
    );
  } else {
    const prov = record.provenance;
    if (typeof prov.sourceKind !== 'string' || !VALID_SOURCE_KINDS.has(prov.sourceKind)) {
      pushError(
        errors,
        P10AssignmentErrorCode.MissingProvenance,
        'assignment.provenance.sourceKind',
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
        P10AssignmentErrorCode.MissingProvenance,
        'assignment.provenance.sourceRef',
        'provenance.sourceRef must be a safe non-empty string.',
      );
    }
    if (
      typeof prov.recordedAtUtc !== 'string' ||
      !isValidIsoUtcTimestamp(prov.recordedAtUtc)
    ) {
      pushError(
        errors,
        P10AssignmentErrorCode.MissingProvenance,
        'assignment.provenance.recordedAtUtc',
        'provenance.recordedAtUtc must be a valid ISO-8601 UTC timestamp.',
      );
    }
    if (
      typeof prov.recordedByActorId !== 'string' ||
      !SAFE_ACTOR_REGEX.test(prov.recordedByActorId)
    ) {
      pushError(
        errors,
        P10AssignmentErrorCode.MissingProvenance,
        'assignment.provenance.recordedByActorId',
        'provenance.recordedByActorId must be a valid actor identifier.',
      );
    }
    if (prov.actorKind === ActorKind.AiAgent) {
      pushError(
        errors,
        P10AssignmentErrorCode.AiActorForbidden,
        'assignment.provenance.actorKind',
        'AI agents cannot author territory assignments.',
      );
    } else if (
      prov.actorKind !== ActorKind.HumanUser &&
      prov.actorKind !== ActorKind.ServiceAccount
    ) {
      pushError(
        errors,
        P10AssignmentErrorCode.MissingProvenance,
        'assignment.provenance.actorKind',
        `Unsupported actorKind '${String(prov.actorKind)}'.`,
      );
    }
  }

  if (
    record.supersedesAssignmentVersionId !== null &&
    !isPrefixedId(record.supersedesAssignmentVersionId, P10_ASSIGNMENT_VERSION_ID_PREFIX)
  ) {
    pushError(
      errors,
      P10AssignmentErrorCode.InvalidAssignmentId,
      'assignment.supersedesAssignmentVersionId',
      `supersedesAssignmentVersionId must be null or start with '${P10_ASSIGNMENT_VERSION_ID_PREFIX}'.`,
    );
  } else if (record.supersedesAssignmentVersionId === record.assignmentVersionId) {
    pushError(
      errors,
      P10AssignmentErrorCode.HistoricalRewriteForbidden,
      'assignment.supersedesAssignmentVersionId',
      'Assignment version cannot supersede itself.',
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
        ? P10AssignmentErrorCode.InvalidTemporalRange
        : P10AssignmentErrorCode.FoundationValidationFailed,
      'assignment.biTemporal',
      btRes.errors.map((e) => e.message).join('; '),
    );
  }

  const concRes = validateP10ConcurrencyMetadata(record.concurrency);
  if (!concRes.ok) {
    const hasAi = concRes.errors.some((e) => e.code === 'P10_AI_ACTOR_FORBIDDEN');
    pushError(
      errors,
      hasAi
        ? P10AssignmentErrorCode.AiActorForbidden
        : P10AssignmentErrorCode.VersionConflict,
      'assignment.concurrency',
      concRes.errors.map((e) => e.message).join('; '),
    );
  }

  if (record.trace !== null) {
    const traceRes = validateP10TraceContext(record.trace);
    if (!traceRes.ok) {
      pushError(
        errors,
        P10AssignmentErrorCode.FoundationValidationFailed,
        'assignment.trace',
        traceRes.errors.map((e) => e.message).join('; '),
      );
    }
  }

  if (record.preservesHistoricalRecord !== true) {
    pushError(
      errors,
      P10AssignmentErrorCode.HistoricalRewriteForbidden,
      'assignment.preservesHistoricalRecord',
      'preservesHistoricalRecord must remain strictly true.',
    );
  }

  return finalize(record as unknown as P10TerritoryAssignmentRecord, errors);
}

// ---------------------------------------------------------------------------
// 2. Assignment Set Validator (Duplicates & Compatible vs Incompatible Overlaps)
// ---------------------------------------------------------------------------

export function validateAssignmentSet(
  assignments: readonly P10TerritoryAssignmentRecord[],
  expectedTenantId: string,
  options: { readonly territoriesById?: ReadonlyMap<string, P10TerritoryRecord> } = {},
): P10AssignmentResult<P10AssignmentSetValidationSummary> {
  const errors: P10AssignmentError[] = [];
  const seenVersionIds = new Set<string>();
  const activeRecords: P10TerritoryAssignmentRecord[] = [];
  const compatibleOverlaps: P10CompatibleOverlapSummary[] = [];

  for (let i = 0; i < assignments.length; i += 1) {
    const rec = assignments[i];
    const territory = options.territoriesById?.get(rec.territoryRef.territoryId);
    const res = validateTerritoryAssignmentRecord(rec, expectedTenantId, { territory });
    if (!res.ok) {
      errors.push(...res.errors);
      continue;
    }
    if (seenVersionIds.has(rec.assignmentVersionId)) {
      pushError(
        errors,
        P10AssignmentErrorCode.DuplicateAssignment,
        `assignments[${i}].assignmentVersionId`,
        `Duplicate assignmentVersionId '${rec.assignmentVersionId}'.`,
      );
    } else {
      seenVersionIds.add(rec.assignmentVersionId);
    }
    if (rec.status === 'ACTIVE') {
      activeRecords.push(rec);
    }
  }

  // Pairwise effective-date overlap checks on ACTIVE records only.
  // Terminal historical records (SUPERSEDED, CANCELLED, EXPIRED) never block new valid assignments.
  for (let i = 0; i < activeRecords.length; i += 1) {
    for (let j = i + 1; j < activeRecords.length; j += 1) {
      const a = activeRecords[i];
      const b = activeRecords[j];

      const keyA = getSubjectCanonicalKey(a.subject);
      const keyB = getSubjectCanonicalKey(b.subject);
      if (keyA !== keyB) continue;

      const overlaps = validTimesOverlap(
        a.biTemporal.validTime.validFromUtc,
        a.biTemporal.validTime.validToUtc,
        b.biTemporal.validTime.validFromUtc,
        b.biTemporal.validTime.validToUtc,
      );
      if (!overlaps) continue;

      if (a.assignmentRole !== b.assignmentRole) {
        compatibleOverlaps.push(
          Object.freeze({
            assignmentIdA: a.assignmentId,
            assignmentIdB: b.assignmentId,
            overlapKind: 'distinct_role_overlap' as const,
          }),
        );
        continue;
      }

      // Same subject, same role, overlapping effective period
      if (
        a.territoryRef.territoryId === b.territoryRef.territoryId &&
        a.classification === b.classification
      ) {
        pushError(
          errors,
          P10AssignmentErrorCode.DuplicateAssignment,
          `assignments[${a.assignmentId},${b.assignmentId}]`,
          `Overlapping duplicate assignment for same subject, territory '${a.territoryRef.territoryId}', role '${a.assignmentRole}', and classification '${a.classification}'.`,
        );
      } else if (a.classification === 'PRIMARY' && b.classification === 'PRIMARY') {
        pushError(
          errors,
          P10AssignmentErrorCode.ConflictingPrimaryAssignment,
          `assignments[${a.assignmentId},${b.assignmentId}]`,
          `Conflicting overlapping PRIMARY assignments for same subject and role '${a.assignmentRole}' across territories '${a.territoryRef.territoryId}' and '${b.territoryRef.territoryId}'.`,
        );
      } else if (a.classification === 'TEMPORARY' || b.classification === 'TEMPORARY') {
        compatibleOverlaps.push(
          Object.freeze({
            assignmentIdA: a.assignmentId,
            assignmentIdB: b.assignmentId,
            overlapKind: 'temporary_overlay' as const,
          }),
        );
      } else if (
        (a.classification === 'PRIMARY' && b.classification === 'SECONDARY') ||
        (a.classification === 'SECONDARY' && b.classification === 'PRIMARY')
      ) {
        compatibleOverlaps.push(
          Object.freeze({
            assignmentIdA: a.assignmentId,
            assignmentIdB: b.assignmentId,
            overlapKind: 'primary_with_secondary' as const,
          }),
        );
      } else {
        compatibleOverlaps.push(
          Object.freeze({
            assignmentIdA: a.assignmentId,
            assignmentIdB: b.assignmentId,
            overlapKind: 'secondary_with_secondary' as const,
          }),
        );
      }
    }
  }

  return finalize(
    Object.freeze({
      totalAssignments: assignments.length,
      activeCount: activeRecords.length,
      compatibleOverlaps: Object.freeze(compatibleOverlaps),
      assumesSingleTerritoryPerSubject: false as const,
      includesConflictResolutionEngine: false as const,
    }),
    errors,
  );
}

// ---------------------------------------------------------------------------
// 3. Assignment Lifecycle Transition Validator
// ---------------------------------------------------------------------------

export function validateAssignmentLifecycleTransition(
  input: P10AssignmentTransitionInput,
): P10AssignmentResult<P10AssignmentLifecycleStatus> {
  const errors: P10AssignmentError[] = [];
  if (!scanHostileInput(input, 'transition', errors)) {
    return finalize('DRAFT', errors);
  }

  const from = input.record.status;
  const to = input.targetStatus;

  if (!VALID_STATUSES.has(from)) {
    pushError(
      errors,
      P10AssignmentErrorCode.InvalidLifecycleStatus,
      'transition.record.status',
      `Unsupported source status '${String(from)}'.`,
    );
    return finalize(to, errors);
  }
  if (!VALID_STATUSES.has(to)) {
    pushError(
      errors,
      P10AssignmentErrorCode.InvalidLifecycleStatus,
      'transition.targetStatus',
      `Unsupported target status '${String(to)}'.`,
    );
    return finalize(to, errors);
  }

  if (input.actorKind === ActorKind.AiAgent) {
    pushError(
      errors,
      P10AssignmentErrorCode.AiActorForbidden,
      'transition.actorKind',
      'AI agents cannot execute territory assignment lifecycle transitions.',
    );
  } else if (
    input.actorKind !== ActorKind.HumanUser &&
    input.actorKind !== ActorKind.ServiceAccount
  ) {
    pushError(
      errors,
      P10AssignmentErrorCode.InvalidLifecycleTransition,
      'transition.actorKind',
      `Unsupported actorKind '${String(input.actorKind)}'.`,
    );
  }

  const tMs = parseIsoUtcEpochMs(input.transitionedAtUtc);
  if (tMs === null) {
    pushError(
      errors,
      P10AssignmentErrorCode.InvalidTemporalRange,
      'transition.transitionedAtUtc',
      'transitionedAtUtc must be a valid ISO-8601 UTC timestamp.',
    );
  }
  if (!SAFE_ACTOR_REGEX.test(input.transitionedByActorId)) {
    pushError(
      errors,
      P10AssignmentErrorCode.MalformedInput,
      'transition.transitionedByActorId',
      'transitionedByActorId must be a valid actor identifier.',
    );
  }

  if (P10_ASSIGNMENT_TERMINAL_STATUSES.has(from)) {
    pushError(
      errors,
      P10AssignmentErrorCode.InvalidLifecycleTransition,
      'transition.targetStatus',
      `Terminal status '${from}' cannot transition to '${to}'.`,
    );
  } else if (!P10_ASSIGNMENT_LIFECYCLE_TRANSITIONS[from].includes(to)) {
    pushError(
      errors,
      P10AssignmentErrorCode.InvalidLifecycleTransition,
      'transition.targetStatus',
      `Transition '${from}' -> '${to}' is not permitted.`,
    );
  }

  if (
    (to === 'CANCELLED' || to === 'SUPERSEDED') &&
    (typeof input.reason !== 'string' ||
      input.reason.trim().length < 3 ||
      CONTROL_CHAR_REGEX.test(input.reason))
  ) {
    pushError(
      errors,
      P10AssignmentErrorCode.MissingReason,
      'transition.reason',
      `Transition to '${to}' requires an explicit reason.`,
    );
  }

  if (to === 'EXPIRED') {
    const validTo = input.record.biTemporal.validTime.validToUtc;
    if (validTo === null) {
      pushError(
        errors,
        P10AssignmentErrorCode.InvalidLifecycleTransition,
        'transition.targetStatus',
        'Open-ended assignment (validToUtc === null) cannot transition to EXPIRED.',
      );
    } else {
      const endMs = parseIsoUtcEpochMs(validTo);
      if (tMs !== null && endMs !== null && tMs < endMs) {
        pushError(
          errors,
          P10AssignmentErrorCode.InvalidTemporalRange,
          'transition.transitionedAtUtc',
          'Cannot expire assignment before its validToUtc timestamp.',
        );
      }
    }
  }

  return finalize(to, errors);
}

// ---------------------------------------------------------------------------
// 4. Historical Integrity & Version Update Validator
// ---------------------------------------------------------------------------

export function validateAssignmentVersionUpdate(
  prior: P10TerritoryAssignmentRecord,
  next: P10TerritoryAssignmentRecord,
  options: {
    readonly territory?: P10TerritoryRecord;
    readonly allowDocumentedRetroactiveCorrection?: boolean;
  } = {},
): P10AssignmentResult<P10TerritoryAssignmentRecord> {
  const errors: P10AssignmentError[] = [];
  const pRes = validateTerritoryAssignmentRecord(prior, prior.tenantId);
  if (!pRes.ok) errors.push(...pRes.errors);
  const nRes = validateTerritoryAssignmentRecord(next, prior.tenantId, {
    territory: options.territory,
  });
  if (!nRes.ok) errors.push(...nRes.errors);

  if (next.assignmentId !== prior.assignmentId) {
    pushError(
      errors,
      P10AssignmentErrorCode.HistoricalRewriteForbidden,
      'next.assignmentId',
      'Version update must preserve assignmentId.',
    );
  }
  if (getSubjectCanonicalKey(next.subject) !== getSubjectCanonicalKey(prior.subject)) {
    pushError(
      errors,
      P10AssignmentErrorCode.HistoricalRewriteForbidden,
      'next.subject',
      'Version update cannot change assignment subject.',
    );
  }
  if (next.territoryRef.territoryId !== prior.territoryRef.territoryId) {
    pushError(
      errors,
      P10AssignmentErrorCode.HistoricalRewriteForbidden,
      'next.territoryRef.territoryId',
      'Version update must preserve territoryId (use supersede + new assignment for territory change).',
    );
  }
  if (next.assignmentVersionId === prior.assignmentVersionId) {
    pushError(
      errors,
      P10AssignmentErrorCode.HistoricalRewriteForbidden,
      'next.assignmentVersionId',
      'New version must use a distinct assignmentVersionId.',
    );
  }
  if (next.supersedesAssignmentVersionId !== prior.assignmentVersionId) {
    pushError(
      errors,
      P10AssignmentErrorCode.HistoricalRewriteForbidden,
      'next.supersedesAssignmentVersionId',
      `New version must explicitly supersede '${prior.assignmentVersionId}'.`,
    );
  }

  // Prevent silent retroactive rewriting of effective start dates on already-recorded ACTIVE records
  const priorFromMs = parseIsoUtcEpochMs(prior.biTemporal.validTime.validFromUtc);
  const nextFromMs = parseIsoUtcEpochMs(next.biTemporal.validTime.validFromUtc);
  const priorRecMs = parseIsoUtcEpochMs(prior.biTemporal.transactionTime.recordedAtUtc);
  if (
    prior.status === 'ACTIVE' &&
    priorFromMs !== null &&
    nextFromMs !== null &&
    priorRecMs !== null &&
    nextFromMs < priorFromMs &&
    nextFromMs < priorRecMs
  ) {
    const documented =
      options.allowDocumentedRetroactiveCorrection === true &&
      typeof next.transitionReason === 'string' &&
      next.transitionReason.trim().length >= 3;
    if (!documented) {
      pushError(
        errors,
        P10AssignmentErrorCode.RetroactiveRewriteForbidden,
        'next.biTemporal.validTime.validFromUtc',
        'Retroactively backdating validFromUtc on an already-recorded ACTIVE assignment is forbidden without explicit documented correction.',
      );
    }
  }

  const btRes = validateP10HistoricalRevisionAppend(prior.biTemporal, next.biTemporal);
  if (!btRes.ok) {
    pushError(
      errors,
      P10AssignmentErrorCode.HistoricalRewriteForbidden,
      'next.biTemporal',
      btRes.errors.map((e) => e.message).join('; '),
    );
  }

  const concRes = validateP10ConcurrencyMetadata(next.concurrency, prior.concurrency);
  if (!concRes.ok) {
    const hasAi = concRes.errors.some((e) => e.code === 'P10_AI_ACTOR_FORBIDDEN');
    pushError(
      errors,
      hasAi
        ? P10AssignmentErrorCode.AiActorForbidden
        : P10AssignmentErrorCode.VersionConflict,
      'next.concurrency',
      concRes.errors.map((e) => e.message).join('; '),
    );
  }

  if (prior.status !== next.status) {
    const trRes = validateAssignmentLifecycleTransition({
      record: prior,
      targetStatus: next.status,
      transitionedAtUtc: next.transitionedAtUtc ?? next.concurrency.updatedAtUtc,
      transitionedByActorId: next.transitionedByActorId ?? next.concurrency.updatedByActorId,
      actorKind: next.concurrency.actorKind,
      reason: next.transitionReason,
    });
    if (!trRes.ok) errors.push(...trRes.errors);
  } else if (P10_ASSIGNMENT_TERMINAL_STATUSES.has(prior.status)) {
    pushError(
      errors,
      P10AssignmentErrorCode.HistoricalRewriteForbidden,
      'next.status',
      `Terminal historical assignment status '${prior.status}' cannot be mutated.`,
    );
  }

  return finalize(next, errors);
}
