/**
 * DISTROVA — P5.4: Pure Deterministic Validators for Unified Relationship &
 * Lifecycle Architecture.
 *
 * Schema Version: `p5.4.v1`
 *
 * STRICT PURITY & SECURITY GUARANTEES:
 * - Zero `Date.now`, `new Date`, `Math.random`, `.localeCompare`, `node:crypto`,
 *   `fetch`, DB, ORM, locks, or filesystem calls. Browser-safe isomorphic TS.
 * - Reuses P5.2 `validatePartyGovernanceRequest`, `validatePartyApprovalEvidence`,
 *   `validatePartyIdentityRecord`, `validatePartyOwnerDecisionInput` verbatim.
 * - Reuses P5.3 `validateSupplierRelationshipRecord` verbatim.
 * - Enforces `CoreDistribution` `AiAuthorityLevel.None` (`NO_AI`) parity.
 * - Pure contract-level replay checks only (`isDurableIdempotency: false`).
 * - Zero implicit transitions, cross-role status propagation, or cross-role
 *   evidence auto-verification.
 */

import { PARTY_EVIDENCE_COMPLETENESS_STATES, DISALLOWED_PARTY_PII_FIELDS } from './partyIdentityContracts.ts';
import {
  validatePartyApprovalEvidence,
  validatePartyGovernanceRequest,
  validatePartyIdentityRecord,
  validatePartyOwnerDecisionInput,
} from './partyIdentityValidators.ts';
import { ActorKind, type TenantId } from './security.ts';
import { validateSupplierRelationshipRecord } from './supplierRelationshipValidators.ts';
import {
  CUSTOMER_LIFECYCLE_TRANSITIONS,
  CUSTOMER_TERMINAL_STATES,
  MAX_REL_ARCH_COLLECTION_SIZE,
  MAX_REL_ARCH_ID_LENGTH,
  MAX_REL_ARCH_NESTING_DEPTH,
  MAX_REL_ARCH_REASON_LENGTH,
  MAX_REL_ARCH_SCANNED_NODES,
  MAX_REL_ARCH_TEXT_LENGTH,
  PARTY_LIFECYCLE_TRANSITIONS,
  PARTY_TERMINAL_STATES,
  RELATIONSHIP_LIFECYCLE_ARCH_NON_CLAIMS,
  RELATIONSHIP_LIFECYCLE_ARCH_VERSION,
  RelationshipArchErrorCode,
  RelationshipArchSeverity,
  type CrossRelationshipConstraintInput,
  type CrossRelationshipConstraintResult,
  type CustomerLifecycleStatus,
  type CustomerRelationshipRecord,
  type CustomerRelationshipTransitionEvent,
  type CustomerRelationshipTransitionRequest,
  type PartyLifecycleTransitionEvent,
  type PartyLifecycleTransitionRequest,
  type RelationshipArchFinding,
  type RelationshipArchValidationResult,
  type RelationshipLifecycleArchNonClaims,
  type UnifiedPartyRelationshipSnapshot,
} from './relationshipLifecycleArchitectureContracts.ts';

// ---------------------------------------------------------------------------
// Strict Allowlists & Enum Sets
// ---------------------------------------------------------------------------

const FORBIDDEN_PROTO_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const NORMALIZED_DISALLOWED_PII_KEYS = new Set(
  Array.from(DISALLOWED_PARTY_PII_FIELDS, (k) => k.toLowerCase()),
);

const CUSTOMER_LIFECYCLE_VALUES = new Set<string>([
  'unverified_draft',
  'pending_review',
  'active',
  'inactive',
  'suspended',
  'blocked',
  'archived',
]);
const CUSTOMER_CLASSES = new Set<string>([
  'retailer',
  'sub_distributor',
  'wholesaler',
  'modern_trade',
  'institutional',
  'other',
]);
const COMPLETENESS_STATES = new Set<string>(PARTY_EVIDENCE_COMPLETENESS_STATES);
const PARTY_TERMINAL_SET = new Set<string>(PARTY_TERMINAL_STATES);
const CUSTOMER_TERMINAL_SET = new Set<string>(CUSTOMER_TERMINAL_STATES);

const CUSTOMER_ALLOWED_KEYS = new Set([
  'customerRelationshipId',
  'tenantId',
  'partyId',
  'customerId',
  'customerClass',
  'warehouseScope',
  'lifecycleStatus',
  'verificationEvidenceRefs',
  'customerPolicyStatus',
  'effectiveWindow',
  'completeness',
  'version',
  'provenance',
  'unresolvedPolicyInputs',
  'nonClaims',
]);

const EFFECTIVE_WINDOW_KEYS = new Set(['validFrom', 'validUntil']);
const PROVENANCE_KEYS = new Set([
  'sourceSystem',
  'sourceRefId',
  'createdBy',
  'createdAtIso',
  'updatedBy',
  'updatedAtIso',
  'isCallerSuppliedUntrusted',
  'isPersistedAuditRecord',
]);

const SAFE_ID_PATTERN = /^[a-zA-Z0-9._:/-]{1,128}$/;
const ISO_DATETIME_PATTERN =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/;
const ISO_DATE_ONLY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

// ---------------------------------------------------------------------------
// Internal Pure Helpers
// ---------------------------------------------------------------------------

function makeFinding(
  code: RelationshipArchErrorCode,
  severity: RelationshipArchSeverity,
  field: string,
  message: string,
): RelationshipArchFinding {
  return Object.freeze({ code, severity, field, message });
}

function buildResult<TValue>(
  findings: readonly RelationshipArchFinding[],
  value: TValue | null,
): RelationshipArchValidationResult<TValue> {
  const hasBlocking = findings.some(
    (f) =>
      f.severity === RelationshipArchSeverity.Error ||
      f.severity === RelationshipArchSeverity.Critical,
  );
  return Object.freeze({
    valid: !hasBlocking,
    value: hasBlocking ? null : value,
    findings: Object.freeze([...findings]),
    contractVersion: RELATIONSHIP_LIFECYCLE_ARCH_VERSION,
    nonClaims: RELATIONSHIP_LIFECYCLE_ARCH_NON_CLAIMS,
  });
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function isNonEmptyString(value: unknown, maxLen: number): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= maxLen;
}

function isIsoDateOrDateTime(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    (ISO_DATETIME_PATTERN.test(value) || ISO_DATE_ONLY_PATTERN.test(value))
  );
}

function isIsoDateTime(value: unknown): value is string {
  return typeof value === 'string' && ISO_DATETIME_PATTERN.test(value);
}

function compareAscii(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function scanHostileInput(
  value: unknown,
  rootPath: string,
  findings: RelationshipArchFinding[],
  seen = new WeakSet<object>(),
  depth = 0,
  counter = { nodes: 0 },
): void {
  if (depth > MAX_REL_ARCH_NESTING_DEPTH) {
    findings.push(makeFinding(RelationshipArchErrorCode.DepthOrNodeLimitExceeded, RelationshipArchSeverity.Critical, rootPath, `Depth exceeds max (${MAX_REL_ARCH_NESTING_DEPTH}).`));
    return;
  }
  counter.nodes += 1;
  if (counter.nodes > MAX_REL_ARCH_SCANNED_NODES) {
    findings.push(makeFinding(RelationshipArchErrorCode.DepthOrNodeLimitExceeded, RelationshipArchSeverity.Critical, rootPath, `Node count exceeds max (${MAX_REL_ARCH_SCANNED_NODES}).`));
    return;
  }
  if (value === null || typeof value !== 'object') {
    return;
  }
  if (seen.has(value)) {
    findings.push(makeFinding(RelationshipArchErrorCode.CircularReference, RelationshipArchSeverity.Critical, rootPath, 'Circular reference detected.'));
    return;
  }
  seen.add(value);
  try {
    if (Array.isArray(value)) {
      if (value.length > MAX_REL_ARCH_COLLECTION_SIZE) {
        findings.push(makeFinding(RelationshipArchErrorCode.CollectionLimitExceeded, RelationshipArchSeverity.Error, rootPath, `Array exceeds max (${MAX_REL_ARCH_COLLECTION_SIZE}).`));
        return;
      }
      for (let i = 0; i < value.length; i += 1) {
        scanHostileInput(value[i], `${rootPath}[${i}]`, findings, seen, depth + 1, counter);
      }
      return;
    }
    if (!isPlainObject(value)) {
      findings.push(makeFinding(RelationshipArchErrorCode.MalformedInput, RelationshipArchSeverity.Error, rootPath, 'Expected plain object.'));
      return;
    }
    for (const key of Object.getOwnPropertyNames(value)) {
      const p = `${rootPath}.${key}`;
      if (FORBIDDEN_PROTO_KEYS.has(key)) {
        findings.push(makeFinding(RelationshipArchErrorCode.PrototypePollutionKey, RelationshipArchSeverity.Critical, p, 'Forbidden prototype-pollution key.'));
        continue;
      }
      if (NORMALIZED_DISALLOWED_PII_KEYS.has(key.toLowerCase())) {
        findings.push(makeFinding(RelationshipArchErrorCode.DisallowedPiiField, RelationshipArchSeverity.Error, p, 'Disallowed PII field.'));
        continue;
      }
      const desc = Object.getOwnPropertyDescriptor(value, key);
      if (desc && (desc.get !== undefined || desc.set !== undefined)) {
        findings.push(makeFinding(RelationshipArchErrorCode.AccessorPropertyForbidden, RelationshipArchSeverity.Critical, p, 'Getter/setter accessor forbidden.'));
        continue;
      }
      scanHostileInput(value[key], p, findings, seen, depth + 1, counter);
    }
  } finally {
    seen.delete(value);
  }
}

function checkAllowedKeys(
  obj: Record<string, unknown>,
  allowed: ReadonlySet<string>,
  path: string,
  findings: RelationshipArchFinding[],
): void {
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) {
      findings.push(makeFinding(RelationshipArchErrorCode.UnknownField, RelationshipArchSeverity.Error, `${path}.${key}`, `Unknown field "${key}" rejected.`));
    }
  }
}

function validateNonClaims(
  raw: unknown,
  path: string,
  findings: RelationshipArchFinding[],
): void {
  if (!isPlainObject(raw)) {
    findings.push(makeFinding(RelationshipArchErrorCode.InvalidNonClaims, RelationshipArchSeverity.Critical, path, 'nonClaims must be a plain object.'));
    return;
  }
  const allowed = new Set<string>(Object.keys(RELATIONSHIP_LIFECYCLE_ARCH_NON_CLAIMS));
  checkAllowedKeys(raw, allowed, path, findings);
  for (const [key, expected] of Object.entries(RELATIONSHIP_LIFECYCLE_ARCH_NON_CLAIMS) as Array<
    [keyof RelationshipLifecycleArchNonClaims, unknown]
  >) {
    if (raw[key] !== expected) {
      findings.push(makeFinding(RelationshipArchErrorCode.InvalidNonClaims, RelationshipArchSeverity.Critical, `${path}.${String(key)}`, `nonClaims.${String(key)} must equal ${JSON.stringify(expected)}.`));
    }
  }
}

function mapGovernanceError(code: string): RelationshipArchErrorCode {
  if (code === 'PARTY_AI_AUTHORITY_FORBIDDEN') return RelationshipArchErrorCode.AiAuthorityForbidden;
  if (code === 'PARTY_TENANT_MISMATCH') return RelationshipArchErrorCode.TenantMismatch;
  if (code === 'PARTY_TENANT_CONTEXT_UNVERIFIED') return RelationshipArchErrorCode.TenantContextUnverified;
  return RelationshipArchErrorCode.PermissionDenied;
}

// ---------------------------------------------------------------------------
// 1. Cross-Relationship Constraint Evaluator
// ---------------------------------------------------------------------------

/**
 * Deterministic cross-relationship governance check enforcing:
 * - Supplier <-> Customer lifecycle independence
 * - Consistent `PARTY_HOLD` / terminal Party restriction on BOTH roles
 * - Zero cross-role evidence auto-verification
 */
export function evaluateCrossRelationshipConstraint(
  input: CrossRelationshipConstraintInput,
): CrossRelationshipConstraintResult {
  if (
    input.evidenceSourceRoleKind !== null &&
    input.evidenceSourceRoleKind !== input.targetRoleKind
  ) {
    return Object.freeze({
      outcome: 'BLOCKED_CROSS_ROLE_EVIDENCE_REUSE',
      allowed: false,
      supplierStatusMutated: false,
      customerStatusMutated: false,
      partyStatusMutated: false,
      crossRoleEvidenceAutoShared: false,
      reason: `Evidence from "${input.evidenceSourceRoleKind}" cannot automatically verify "${input.targetRoleKind}".`,
    });
  }

  if (PARTY_TERMINAL_SET.has(input.partyLifecycleStatus)) {
    return Object.freeze({
      outcome: 'BLOCKED_PARTY_SUPERSEDED_OR_ARCHIVED',
      allowed: false,
      supplierStatusMutated: false,
      customerStatusMutated: false,
      partyStatusMutated: false,
      crossRoleEvidenceAutoShared: false,
      reason: `Parent Party is terminal/superseded ("${input.partyLifecycleStatus}"); new relationship transitions are blocked while history remains intact.`,
    });
  }

  const holdActive =
    input.partyLifecycleStatus === 'restricted_hold' ||
    input.partyHoldEvidence?.isHoldActive === true;
  if (holdActive && input.nextTargetStatus === 'active') {
    const releaseApproval = input.partyHoldEvidence?.releaseApprovalEvidence ?? null;
    const releaseValid =
      releaseApproval !== null &&
      releaseApproval.subjectType === 'party_hold_release' &&
      releaseApproval.subjectId === input.partyId &&
      releaseApproval.status === 'approved' &&
      validatePartyApprovalEvidence(
        releaseApproval,
        input.tenantId,
        input.referenceTimeIso,
      ).valid;
    if (!releaseValid) {
      return Object.freeze({
        outcome: 'BLOCKED_PARTY_HOLD',
        allowed: false,
        supplierStatusMutated: false,
        customerStatusMutated: false,
        partyStatusMutated: false,
        crossRoleEvidenceAutoShared: false,
        reason: `Parent Party is on restricted_hold; "${input.targetRoleKind}" cannot activate without valid party_hold_release approval.`,
      });
    }
  }

  return Object.freeze({
    outcome: 'ALLOWED_INDEPENDENT',
    allowed: true,
    supplierStatusMutated: false,
    customerStatusMutated: false,
    partyStatusMutated: false,
    crossRoleEvidenceAutoShared: false,
    reason: 'Cross-relationship constraints satisfied; sibling role and Party statuses remain unchanged.',
  });
}

// ---------------------------------------------------------------------------
// 2. Formal Party Lifecycle Transition Validator (Resolves `P5R-F01`)
// ---------------------------------------------------------------------------

export function validatePartyLifecycleTransition(
  request: PartyLifecycleTransitionRequest,
): RelationshipArchValidationResult<PartyLifecycleTransitionEvent> {
  const findings: RelationshipArchFinding[] = [];
  const { currentParty, targetStatus } = request;

  const partyRes = validatePartyIdentityRecord(currentParty, {
    expectedTenantId: currentParty.tenantId,
    referenceTimeIso: request.referenceTimeIso,
  });
  if (!partyRes.valid) {
    findings.push(makeFinding(RelationshipArchErrorCode.MalformedInput, RelationshipArchSeverity.Error, 'currentParty', 'Party identity failed p5.2.v1 validation.'));
  }

  if (request.tenantContext.source !== 'auth_token') {
    findings.push(makeFinding(RelationshipArchErrorCode.TenantContextUnverified, RelationshipArchSeverity.Critical, 'tenantContext.source', 'Untrusted header_unverified tenant context denied.'));
  }
  if (request.actor.actorKind === ActorKind.AiAgent) {
    findings.push(makeFinding(RelationshipArchErrorCode.AiAuthorityForbidden, RelationshipArchSeverity.Critical, 'actor.actorKind', 'AI actors are permanently denied Party lifecycle transitions.'));
  }
  if (!isNonEmptyString(request.idempotencyKey, MAX_REL_ARCH_ID_LENGTH) || !SAFE_ID_PATTERN.test(request.idempotencyKey)) {
    findings.push(makeFinding(RelationshipArchErrorCode.MissingRequiredField, RelationshipArchSeverity.Error, 'idempotencyKey', 'Valid idempotencyKey required.'));
  } else if (request.priorSubmittedIdempotencyKeys.includes(request.idempotencyKey)) {
    findings.push(makeFinding(RelationshipArchErrorCode.ReplayedOrConflictingTransition, RelationshipArchSeverity.Error, 'idempotencyKey', 'Replayed idempotencyKey in caller-supplied history (contract-level check only).'));
  }

  if (!Number.isInteger(request.expectedVersion) || request.expectedVersion !== currentParty.version) {
    findings.push(makeFinding(RelationshipArchErrorCode.StaleVersion, RelationshipArchSeverity.Error, 'expectedVersion', `Stale Party version: expected ${request.expectedVersion}, current ${currentParty.version}.`));
  }
  if (!Number.isInteger(request.nextVersion) || request.nextVersion !== currentParty.version + 1) {
    findings.push(makeFinding(RelationshipArchErrorCode.InvalidVersion, RelationshipArchSeverity.Error, 'nextVersion', `nextVersion must equal ${currentParty.version + 1}.`));
  }
  if (!isIsoDateTime(request.effectiveAtIso)) {
    findings.push(makeFinding(RelationshipArchErrorCode.InvalidProvenance, RelationshipArchSeverity.Error, 'effectiveAtIso', 'Invalid effectiveAtIso.'));
  } else if (compareAscii(request.effectiveAtIso, currentParty.provenance.updatedAtIso) < 0) {
    findings.push(makeFinding(RelationshipArchErrorCode.TimestampRegression, RelationshipArchSeverity.Error, 'effectiveAtIso', 'Timestamp regression detected.'));
  }
  if (!isNonEmptyString(request.reasonDetail, MAX_REL_ARCH_REASON_LENGTH)) {
    findings.push(makeFinding(RelationshipArchErrorCode.MissingTransitionEvidence, RelationshipArchSeverity.Error, 'reasonDetail', 'reasonDetail required.'));
  }

  if (PARTY_TERMINAL_SET.has(currentParty.lifecycleStatus)) {
    findings.push(makeFinding(RelationshipArchErrorCode.TerminalStateLocked, RelationshipArchSeverity.Error, 'targetStatus', `Party status "${currentParty.lifecycleStatus}" is terminal and locked.`));
    return buildResult<PartyLifecycleTransitionEvent>(findings, null);
  }
  if (currentParty.lifecycleStatus === targetStatus) {
    findings.push(makeFinding(RelationshipArchErrorCode.SelfTransitionRejected, RelationshipArchSeverity.Error, 'targetStatus', 'Self-transition rejected.'));
    return buildResult<PartyLifecycleTransitionEvent>(findings, null);
  }

  const rule = PARTY_LIFECYCLE_TRANSITIONS.find(
    (r) => r.from === currentParty.lifecycleStatus && r.to === targetStatus,
  );
  if (!rule) {
    findings.push(makeFinding(RelationshipArchErrorCode.IllegalLifecycleTransition, RelationshipArchSeverity.Error, 'targetStatus', `Illegal Party transition: ${currentParty.lifecycleStatus} -> ${targetStatus}.`));
    return buildResult<PartyLifecycleTransitionEvent>(findings, null);
  }

  const gov = validatePartyGovernanceRequest({
    principal: request.actor,
    tenantContext: request.tenantContext,
    targetTenantId: currentParty.tenantId,
    requiredPermission: rule.requiredPermission,
    actionKind: 'lifecycle',
    isStateMutating: true,
  });
  if (!gov.valid) {
    for (const f of gov.findings) {
      findings.push(makeFinding(mapGovernanceError(f.code), RelationshipArchSeverity.Error, f.field, f.message));
    }
  }

  const evSet = new Set(request.providedEvidence);
  for (const reqEv of rule.requiredEvidence) {
    if (!evSet.has(reqEv)) {
      findings.push(makeFinding(RelationshipArchErrorCode.MissingTransitionEvidence, RelationshipArchSeverity.Error, 'providedEvidence', `Missing required evidence "${reqEv}".`));
    }
  }

  if (rule.requiresSegregationOfDuties && request.actor.actorId === request.submitterActorId) {
    findings.push(makeFinding(RelationshipArchErrorCode.SegregationOfDutiesViolation, RelationshipArchSeverity.Error, 'actor.actorId', 'Approver must differ from submitter (SoD).'));
  }

  if (rule.approvalSubjectType !== null) {
    if (!request.approvalEvidence) {
      findings.push(makeFinding(RelationshipArchErrorCode.InvalidApprovalEvidence, RelationshipArchSeverity.Error, 'approvalEvidence', `Requires approvalEvidence (${rule.approvalSubjectType}).`));
    } else {
      const appr = validatePartyApprovalEvidence(
        request.approvalEvidence,
        currentParty.tenantId,
        request.referenceTimeIso,
      );
      if (!appr.valid) {
        findings.push(makeFinding(RelationshipArchErrorCode.InvalidApprovalEvidence, RelationshipArchSeverity.Error, 'approvalEvidence', 'Approval evidence failed p5.2.v1 validation.'));
      } else if (request.approvalEvidence.subjectType !== rule.approvalSubjectType) {
        findings.push(makeFinding(RelationshipArchErrorCode.InvalidApprovalEvidence, RelationshipArchSeverity.Error, 'approvalEvidence.subjectType', `Expected subjectType "${rule.approvalSubjectType}".`));
      }
    }
  }

  const event: PartyLifecycleTransitionEvent = Object.freeze({
    eventId: `party-hist-${currentParty.partyId}-v${request.nextVersion}` as PartyLifecycleTransitionEvent['eventId'],
    tenantId: currentParty.tenantId,
    partyId: currentParty.partyId,
    previousStatus: currentParty.lifecycleStatus,
    nextStatus: targetStatus,
    previousVersion: currentParty.version,
    nextVersion: request.nextVersion,
    actorId: request.actor.actorId,
    actorKind: request.actor.actorKind,
    reasonDetail: request.reasonDetail,
    evidenceRefs: Object.freeze([...request.providedEvidence]),
    approvalEvidence: request.approvalEvidence,
    idempotencyKey: request.idempotencyKey,
    effectiveAtIso: request.effectiveAtIso,
    childRelationshipsMutated: false,
    isDurableIdempotency: false,
    isPersistedAuditRecord: false,
  });

  return buildResult(findings, event);
}

// ---------------------------------------------------------------------------
// 3. P5-Owned Customer Relationship & Transition Validators
// ---------------------------------------------------------------------------

export function validateCustomerRelationshipRecord(
  input: unknown,
  options?: {
    readonly expectedTenantId?: TenantId;
    readonly partyRecord?: unknown;
  },
): RelationshipArchValidationResult<CustomerRelationshipRecord> {
  const findings: RelationshipArchFinding[] = [];
  scanHostileInput(input, 'customerRelationship', findings);
  if (findings.some((f) => f.severity === RelationshipArchSeverity.Critical)) {
    return buildResult<CustomerRelationshipRecord>(findings, null);
  }
  if (!isPlainObject(input)) {
    findings.push(makeFinding(RelationshipArchErrorCode.MalformedInput, RelationshipArchSeverity.Error, 'customerRelationship', 'Must be a plain object.'));
    return buildResult<CustomerRelationshipRecord>(findings, null);
  }
  checkAllowedKeys(input, CUSTOMER_ALLOWED_KEYS, 'customerRelationship', findings);

  for (const field of ['customerRelationshipId', 'tenantId', 'partyId', 'customerId'] as const) {
    if (typeof input[field] !== 'string' || !SAFE_ID_PATTERN.test(input[field] as string)) {
      findings.push(makeFinding(RelationshipArchErrorCode.InvalidIdentifier, RelationshipArchSeverity.Error, `customerRelationship.${field}`, `Invalid ${field}.`));
    }
  }
  if (options?.expectedTenantId && input.tenantId !== options.expectedTenantId) {
    findings.push(makeFinding(RelationshipArchErrorCode.TenantMismatch, RelationshipArchSeverity.Critical, 'customerRelationship.tenantId', 'Tenant mismatch.'));
  }

  if (options?.partyRecord !== undefined) {
    const tid = typeof input.tenantId === 'string' ? (input.tenantId as TenantId) : undefined;
    const pRes = validatePartyIdentityRecord(options.partyRecord, tid ? { expectedTenantId: tid } : undefined);
    if (!pRes.valid || !pRes.value) {
      findings.push(makeFinding(RelationshipArchErrorCode.InvalidIdentifier, RelationshipArchSeverity.Error, 'partyRecord', 'Party identity failed p5.2.v1 validation.'));
    } else {
      if (pRes.value.partyId !== input.partyId) {
        findings.push(makeFinding(RelationshipArchErrorCode.InvalidIdentifier, RelationshipArchSeverity.Error, 'customerRelationship.partyId', 'partyId mismatch against Party record.'));
      }
      if (pRes.value.tenantId !== input.tenantId) {
        findings.push(makeFinding(RelationshipArchErrorCode.TenantMismatch, RelationshipArchSeverity.Critical, 'customerRelationship.tenantId', 'Tenant mismatch against Party record.'));
      }
    }
  }

  if (typeof input.customerClass !== 'string' || !CUSTOMER_CLASSES.has(input.customerClass)) {
    findings.push(makeFinding(RelationshipArchErrorCode.MalformedInput, RelationshipArchSeverity.Error, 'customerRelationship.customerClass', 'Invalid customerClass.'));
  }
  if (typeof input.lifecycleStatus !== 'string' || !CUSTOMER_LIFECYCLE_VALUES.has(input.lifecycleStatus)) {
    findings.push(makeFinding(RelationshipArchErrorCode.InvalidLifecycleState, RelationshipArchSeverity.Error, 'customerRelationship.lifecycleStatus', 'Invalid CustomerLifecycleStatus.'));
  }
  if (input.customerPolicyStatus !== 'UNRESOLVED_POLICY_REQUIRED') {
    findings.push(makeFinding(RelationshipArchErrorCode.PolicyUnresolved, RelationshipArchSeverity.Error, 'customerRelationship.customerPolicyStatus', 'Must remain UNRESOLVED_POLICY_REQUIRED until P5-OD-01/03/04 ratification.'));
  }
  if (typeof input.completeness !== 'string' || !COMPLETENESS_STATES.has(input.completeness)) {
    findings.push(makeFinding(RelationshipArchErrorCode.InvalidCompletenessState, RelationshipArchSeverity.Error, 'customerRelationship.completeness', 'completeness must be COMPLETE | PARTIAL | MISSING | UNAVAILABLE.'));
  }
  if (typeof input.version !== 'number' || !Number.isInteger(input.version) || input.version < 1) {
    findings.push(makeFinding(RelationshipArchErrorCode.InvalidVersion, RelationshipArchSeverity.Error, 'customerRelationship.version', 'version must be a positive integer.'));
  }
  if (input.warehouseScope !== null && !Array.isArray(input.warehouseScope)) {
    findings.push(makeFinding(RelationshipArchErrorCode.MalformedInput, RelationshipArchSeverity.Error, 'customerRelationship.warehouseScope', 'warehouseScope must be null or array.'));
  }
  if (!Array.isArray(input.verificationEvidenceRefs)) {
    findings.push(makeFinding(RelationshipArchErrorCode.MalformedInput, RelationshipArchSeverity.Error, 'customerRelationship.verificationEvidenceRefs', 'Must be array.'));
  }

  if (!isPlainObject(input.effectiveWindow)) {
    findings.push(makeFinding(RelationshipArchErrorCode.InvalidEffectiveDateRange, RelationshipArchSeverity.Error, 'customerRelationship.effectiveWindow', 'Invalid effectiveWindow.'));
  } else {
    checkAllowedKeys(input.effectiveWindow, EFFECTIVE_WINDOW_KEYS, 'customerRelationship.effectiveWindow', findings);
    if (!isIsoDateOrDateTime(input.effectiveWindow.validFrom)) {
      findings.push(makeFinding(RelationshipArchErrorCode.InvalidEffectiveDateRange, RelationshipArchSeverity.Error, 'customerRelationship.effectiveWindow.validFrom', 'Invalid validFrom.'));
    }
    if (
      input.effectiveWindow.validUntil !== null &&
      (!isIsoDateOrDateTime(input.effectiveWindow.validUntil) ||
        (isIsoDateOrDateTime(input.effectiveWindow.validFrom) &&
          compareAscii(input.effectiveWindow.validUntil, input.effectiveWindow.validFrom) < 0))
    ) {
      findings.push(makeFinding(RelationshipArchErrorCode.InvalidEffectiveDateRange, RelationshipArchSeverity.Error, 'customerRelationship.effectiveWindow.validUntil', 'Invalid validUntil.'));
    }
  }

  if (!isPlainObject(input.provenance)) {
    findings.push(makeFinding(RelationshipArchErrorCode.InvalidProvenance, RelationshipArchSeverity.Error, 'customerRelationship.provenance', 'Invalid provenance.'));
  } else {
    checkAllowedKeys(input.provenance, PROVENANCE_KEYS, 'customerRelationship.provenance', findings);
    if (!isNonEmptyString(input.provenance.sourceSystem, MAX_REL_ARCH_TEXT_LENGTH) || !isNonEmptyString(input.provenance.sourceRefId, MAX_REL_ARCH_ID_LENGTH)) {
      findings.push(makeFinding(RelationshipArchErrorCode.InvalidProvenance, RelationshipArchSeverity.Error, 'customerRelationship.provenance', 'sourceSystem and sourceRefId required.'));
    }
    if (!isIsoDateTime(input.provenance.createdAtIso) || !isIsoDateTime(input.provenance.updatedAtIso)) {
      findings.push(makeFinding(RelationshipArchErrorCode.InvalidProvenance, RelationshipArchSeverity.Error, 'customerRelationship.provenance', 'Invalid ISO timestamps.'));
    } else if (compareAscii(input.provenance.updatedAtIso, input.provenance.createdAtIso) < 0) {
      findings.push(makeFinding(RelationshipArchErrorCode.TimestampRegression, RelationshipArchSeverity.Error, 'customerRelationship.provenance.updatedAtIso', 'Timestamp regression detected.'));
    }
    if (input.provenance.isPersistedAuditRecord !== false) {
      findings.push(makeFinding(RelationshipArchErrorCode.InvalidProvenance, RelationshipArchSeverity.Critical, 'customerRelationship.provenance.isPersistedAuditRecord', 'Cannot claim persisted audit record.'));
    }
  }

  if (!Array.isArray(input.unresolvedPolicyInputs)) {
    findings.push(makeFinding(RelationshipArchErrorCode.MalformedInput, RelationshipArchSeverity.Error, 'customerRelationship.unresolvedPolicyInputs', 'Must be array.'));
  } else {
    input.unresolvedPolicyInputs.forEach((pol, idx) => {
      if (!validatePartyOwnerDecisionInput(pol, `customerRelationship.unresolvedPolicyInputs[${idx}]`).valid) {
        findings.push(makeFinding(RelationshipArchErrorCode.PolicyUnresolved, RelationshipArchSeverity.Error, `customerRelationship.unresolvedPolicyInputs[${idx}]`, 'Invalid owner decision wrapper.'));
      }
    });
  }

  validateNonClaims(input.nonClaims, 'customerRelationship.nonClaims', findings);

  return buildResult(findings, input as unknown as CustomerRelationshipRecord);
}

export function validateCustomerRelationshipTransition(
  request: CustomerRelationshipTransitionRequest,
): RelationshipArchValidationResult<CustomerRelationshipTransitionEvent> {
  const findings: RelationshipArchFinding[] = [];
  const { currentRecord, partyRecord, partyHoldEvidence, targetStatus } = request;

  const recRes = validateCustomerRelationshipRecord(currentRecord, {
    expectedTenantId: currentRecord.tenantId,
    partyRecord,
  });
  findings.push(...recRes.findings);

  if (request.tenantContext.source !== 'auth_token') {
    findings.push(makeFinding(RelationshipArchErrorCode.TenantContextUnverified, RelationshipArchSeverity.Critical, 'tenantContext.source', 'header_unverified tenant context denied.'));
  }
  if (request.actor.actorKind === ActorKind.AiAgent) {
    findings.push(makeFinding(RelationshipArchErrorCode.AiAuthorityForbidden, RelationshipArchSeverity.Critical, 'actor.actorKind', 'AI actors denied Customer lifecycle mutations under NO_AI.'));
  }
  if (!isNonEmptyString(request.idempotencyKey, MAX_REL_ARCH_ID_LENGTH) || !SAFE_ID_PATTERN.test(request.idempotencyKey)) {
    findings.push(makeFinding(RelationshipArchErrorCode.MissingRequiredField, RelationshipArchSeverity.Error, 'idempotencyKey', 'Valid idempotencyKey required.'));
  } else if (request.priorSubmittedIdempotencyKeys.includes(request.idempotencyKey)) {
    findings.push(makeFinding(RelationshipArchErrorCode.ReplayedOrConflictingTransition, RelationshipArchSeverity.Error, 'idempotencyKey', 'Replayed idempotencyKey in caller-supplied set (contract-level check only).'));
  }

  if (!Number.isInteger(request.expectedVersion) || request.expectedVersion !== currentRecord.version) {
    findings.push(makeFinding(RelationshipArchErrorCode.StaleVersion, RelationshipArchSeverity.Error, 'expectedVersion', `Stale version: expected ${request.expectedVersion}, current ${currentRecord.version}.`));
  }
  if (!Number.isInteger(request.nextVersion) || request.nextVersion !== currentRecord.version + 1) {
    findings.push(makeFinding(RelationshipArchErrorCode.InvalidVersion, RelationshipArchSeverity.Error, 'nextVersion', `nextVersion must equal ${currentRecord.version + 1}.`));
  }
  if (!isIsoDateTime(request.effectiveAtIso)) {
    findings.push(makeFinding(RelationshipArchErrorCode.InvalidProvenance, RelationshipArchSeverity.Error, 'effectiveAtIso', 'Invalid effectiveAtIso.'));
  } else if (compareAscii(request.effectiveAtIso, currentRecord.provenance.updatedAtIso) < 0) {
    findings.push(makeFinding(RelationshipArchErrorCode.TimestampRegression, RelationshipArchSeverity.Error, 'effectiveAtIso', 'Timestamp regression detected.'));
  }
  if (!isNonEmptyString(request.reasonDetail, MAX_REL_ARCH_REASON_LENGTH)) {
    findings.push(makeFinding(RelationshipArchErrorCode.MissingTransitionEvidence, RelationshipArchSeverity.Error, 'reasonDetail', 'reasonDetail required.'));
  }

  if (CUSTOMER_TERMINAL_SET.has(currentRecord.lifecycleStatus)) {
    findings.push(makeFinding(RelationshipArchErrorCode.TerminalStateLocked, RelationshipArchSeverity.Error, 'targetStatus', `State "${currentRecord.lifecycleStatus}" is terminal.`));
    return buildResult<CustomerRelationshipTransitionEvent>(findings, null);
  }
  if (currentRecord.lifecycleStatus === targetStatus) {
    findings.push(makeFinding(RelationshipArchErrorCode.SelfTransitionRejected, RelationshipArchSeverity.Error, 'targetStatus', 'Self-transition rejected.'));
    return buildResult<CustomerRelationshipTransitionEvent>(findings, null);
  }

  const rule = CUSTOMER_LIFECYCLE_TRANSITIONS.find(
    (r) => r.from === currentRecord.lifecycleStatus && r.to === targetStatus,
  );
  if (!rule) {
    findings.push(makeFinding(RelationshipArchErrorCode.IllegalLifecycleTransition, RelationshipArchSeverity.Error, 'targetStatus', `Illegal Customer transition: ${currentRecord.lifecycleStatus} -> ${targetStatus}.`));
    return buildResult<CustomerRelationshipTransitionEvent>(findings, null);
  }

  const gov = validatePartyGovernanceRequest({
    principal: request.actor,
    tenantContext: request.tenantContext,
    targetTenantId: currentRecord.tenantId,
    requiredPermission: rule.requiredPermission,
    actionKind: 'lifecycle',
    isStateMutating: true,
  });
  if (!gov.valid) {
    for (const f of gov.findings) {
      findings.push(makeFinding(mapGovernanceError(f.code), RelationshipArchSeverity.Error, f.field, f.message));
    }
  }

  if (currentRecord.warehouseScope !== null && currentRecord.warehouseScope.length > 0) {
    if (!request.warehouseAccessGrant || request.warehouseAccessGrant.status !== 'explicit_allowlist') {
      findings.push(makeFinding(RelationshipArchErrorCode.WarehouseAccessUnavailable, RelationshipArchSeverity.Error, 'warehouseAccessGrant', 'Explicit server-verified allowlist required (MW-GAP-10).'));
    } else if (request.warehouseAccessGrant.tenantId !== currentRecord.tenantId) {
      findings.push(makeFinding(RelationshipArchErrorCode.TenantMismatch, RelationshipArchSeverity.Critical, 'warehouseAccessGrant.tenantId', 'Warehouse grant tenant mismatch.'));
    } else {
      const allowed = new Set<string>(request.warehouseAccessGrant.allowedWarehouseIds);
      for (const whId of currentRecord.warehouseScope) {
        if (!allowed.has(whId)) {
          findings.push(makeFinding(RelationshipArchErrorCode.WarehouseAccessDenied, RelationshipArchSeverity.Error, 'warehouseAccessGrant.allowedWarehouseIds', 'Missing warehouse access grant.'));
          break;
        }
      }
    }
  }

  const evSet = new Set(request.providedEvidence);
  for (const reqEv of rule.requiredEvidence) {
    if (!evSet.has(reqEv)) {
      findings.push(makeFinding(RelationshipArchErrorCode.MissingTransitionEvidence, RelationshipArchSeverity.Error, 'providedEvidence', `Missing required evidence "${reqEv}".`));
    }
  }

  if (rule.requiresSegregationOfDuties) {
    if (request.actor.actorId === request.submitterActorId) {
      findings.push(makeFinding(RelationshipArchErrorCode.SegregationOfDutiesViolation, RelationshipArchSeverity.Error, 'actor.actorId', 'Approver must differ from submitter (SoD).'));
    }
    if (!request.approvalEvidence || !validatePartyApprovalEvidence(request.approvalEvidence, currentRecord.tenantId, request.referenceTimeIso).valid) {
      findings.push(makeFinding(RelationshipArchErrorCode.InvalidApprovalEvidence, RelationshipArchSeverity.Error, 'approvalEvidence', 'Valid PartyApprovalEvidenceRecord required.'));
    }
  }

  // Cross-relationship hold & terminal Party check
  const cross = evaluateCrossRelationshipConstraint({
    tenantId: currentRecord.tenantId,
    partyId: currentRecord.partyId,
    partyLifecycleStatus: partyRecord.lifecycleStatus,
    partyHoldEvidence,
    targetRoleKind: 'customer',
    currentTargetStatus: currentRecord.lifecycleStatus,
    nextTargetStatus: targetStatus,
    siblingRoleKind: null,
    siblingCurrentStatus: null,
    evidenceSourceRoleKind: null,
    referenceTimeIso: request.referenceTimeIso,
  });
  if (!cross.allowed) {
    findings.push(
      makeFinding(
        cross.outcome === 'BLOCKED_PARTY_HOLD'
          ? RelationshipArchErrorCode.PartyHoldRestricted
          : RelationshipArchErrorCode.PartyTerminalOrSuperseded,
        RelationshipArchSeverity.Error,
        'partyHoldEvidence',
        cross.reason,
      ),
    );
  }

  // Open-order/claim deactivation/archive check (`P5-OD-03`)
  if (targetStatus === 'inactive' || targetStatus === 'archived') {
    const ot = request.openTransactionEvidence;
    if (ot) {
      if (!ot.historyAvailable) {
        findings.push(makeFinding(RelationshipArchErrorCode.OpenTransactionsPolicyUnresolved, RelationshipArchSeverity.Warning, 'openTransactionEvidence.historyAvailable', 'Open order history unavailable; cannot assume zero open orders (P5-OD-03).'));
      } else {
        const isValidCount = (value: unknown): value is number =>
          typeof value === 'number' && Number.isFinite(value) && value >= 0;
        if (!isValidCount(ot.openOrderCount) || !isValidCount(ot.openClaimCount)) {
          findings.push(
            makeFinding(
              RelationshipArchErrorCode.OpenTransactionsPolicyUnresolved,
              RelationshipArchSeverity.Error,
              'openTransactionEvidence',
              'Open transaction counts are missing or invalid while historyAvailable is true; cannot assume zero open orders/claims (P5-OD-03 unresolved).',
            ),
          );
        } else {
          const total = ot.openOrderCount + ot.openClaimCount;
          const ratified =
            ot.policyInput !== null &&
            ot.policyInput.decisionId === 'P5-OD-03' &&
            ot.policyInput.isRatifiedByOwner === true &&
            ot.policyInput.signOffEvidenceRef !== null;
          if (total > 0 && !ratified) {
            findings.push(makeFinding(RelationshipArchErrorCode.OpenTransactionsPolicyUnresolved, RelationshipArchSeverity.Error, 'openTransactionEvidence.policyInput', 'Open orders/claims exist while P5-OD-03 remains unresolved.'));
          }
        }
      }
    }
  }

  const event: CustomerRelationshipTransitionEvent = Object.freeze({
    eventId: `cust-rel-hist-${currentRecord.customerRelationshipId}-v${request.nextVersion}` as CustomerRelationshipTransitionEvent['eventId'],
    customerRelationshipId: currentRecord.customerRelationshipId,
    tenantId: currentRecord.tenantId,
    partyId: currentRecord.partyId,
    customerId: currentRecord.customerId,
    previousStatus: currentRecord.lifecycleStatus,
    nextStatus: targetStatus,
    previousVersion: currentRecord.version,
    nextVersion: request.nextVersion,
    actorId: request.actor.actorId,
    actorKind: request.actor.actorKind,
    reasonDetail: request.reasonDetail,
    evidenceRefs: Object.freeze([...request.providedEvidence]),
    approvalEvidence: request.approvalEvidence,
    idempotencyKey: request.idempotencyKey,
    effectiveAtIso: request.effectiveAtIso,
    supplierRelationshipMutated: false,
    partyStatusMutated: false,
    isDurableIdempotency: false,
    isPersistedAuditRecord: false,
  });

  return buildResult(findings, event);
}

// ---------------------------------------------------------------------------
// 4. Unified Snapshot Independence Validator
// ---------------------------------------------------------------------------

/**
 * Validates that a Party and its optional Supplier/Customer relationships
 * share consistent tenant & canonical PartyId while keeping lifecycle states
 * and verification evidence strictly separate.
 */
export function validateUnifiedRelationshipSnapshot(
  snapshot: UnifiedPartyRelationshipSnapshot,
): RelationshipArchValidationResult<true> {
  const findings: RelationshipArchFinding[] = [];
  const partyRes = validatePartyIdentityRecord(snapshot.party, {
    expectedTenantId: snapshot.tenantId,
  });
  if (!partyRes.valid) {
    findings.push(makeFinding(RelationshipArchErrorCode.MalformedInput, RelationshipArchSeverity.Error, 'party', 'Party record invalid.'));
  }

  validateNonClaims(snapshot.nonClaims, 'nonClaims', findings);

  let supEvSet = new Set<string>();
  if (snapshot.supplierRelationship) {
    const s = snapshot.supplierRelationship;
    const sRes = validateSupplierRelationshipRecord(s, {
      expectedTenantId: snapshot.tenantId,
      partyRecord: snapshot.party,
    });
    if (!sRes.valid) {
      findings.push(makeFinding(RelationshipArchErrorCode.MalformedInput, RelationshipArchSeverity.Error, 'supplierRelationship', 'Supplier relationship invalid.'));
    }
    if (s.tenantId !== snapshot.tenantId || s.partyId !== snapshot.party.partyId) {
      findings.push(makeFinding(RelationshipArchErrorCode.TenantMismatch, RelationshipArchSeverity.Critical, 'supplierRelationship', 'Supplier relationship tenant/partyId mismatch.'));
    }
    supEvSet = new Set<string>(s.verificationEvidenceRefs);
  }

  if (snapshot.customerRelationship) {
    const c = snapshot.customerRelationship;
    const cRes = validateCustomerRelationshipRecord(c, {
      expectedTenantId: snapshot.tenantId,
      partyRecord: snapshot.party,
    });
    if (!cRes.valid) {
      findings.push(makeFinding(RelationshipArchErrorCode.MalformedInput, RelationshipArchSeverity.Error, 'customerRelationship', 'Customer relationship invalid.'));
    }
    if (c.tenantId !== snapshot.tenantId || c.partyId !== snapshot.party.partyId) {
      findings.push(makeFinding(RelationshipArchErrorCode.TenantMismatch, RelationshipArchSeverity.Critical, 'customerRelationship', 'Customer relationship tenant/partyId mismatch.'));
    }
    // Check that relationship-specific verification evidence isn't silently conflated
    for (const ref of c.verificationEvidenceRefs) {
      if (supEvSet.has(ref)) {
        findings.push(
          makeFinding(
            RelationshipArchErrorCode.CrossRoleEvidenceReuseForbidden,
            RelationshipArchSeverity.Warning,
            'customerRelationship.verificationEvidenceRefs',
            `Evidence ref "${ref}" appears on both Supplier and Customer; separate relationship-scoped review is required.`,
          ),
        );
      }
    }
  }

  return buildResult(findings, true);
}

export function isValidCustomerLifecycleStatus(status: string): status is CustomerLifecycleStatus {
  return CUSTOMER_LIFECYCLE_VALUES.has(status);
}
