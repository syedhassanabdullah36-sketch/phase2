/**
 * DISTROVA — P4.3: Pure, Deterministic Supplier Identity & Relationship Validators.
 *
 * STRICT INVARIANTS:
 * - Zero database uniqueness, persistent audit sink, or live RBAC enforcement claims.
 * - Supplier-supplied information is treated as UNTRUSTED evidence.
 * - External references are NEVER treated as canonical `SupplierId` identity.
 * - Tax/registration identifiers are NEVER treated as externally verified.
 * - Zero floating-point arithmetic, zero `Date.now()`, zero `Math.random()`,
 *   zero `.localeCompare()`, zero mutation of inputs.
 * - AI actors (`ActorKind.AiAgent`) are permanently denied all mutations/approvals.
 * - Unresolved `OD-01`–`OD-10` remain explicit unresolved inputs.
 */

import { compareIsoDateOnly, validateIsoDateOnly } from './batchInventory.ts';
import { validateIdentifier } from './catalogue.ts';
import {
  FORBIDDEN_PROTOTYPE_KEYS,
  parseStrictIsoTimestamp,
} from './inventoryEvidenceContracts.ts';
import { validateUnresolvedOdPolicyInputs } from './procurementValidators.ts';
import {
  ActorKind,
  evaluateGovernanceGuard,
  type AuthPrincipal,
  type TenantContext,
  type TenantId,
} from './security.ts';
import type { WarehouseAccessGrant } from './securityTenantIsolationContracts.ts';
import {
  DISALLOWED_SUPPLIER_PII_FIELDS,
  MAX_SUPPLIER_ALIASES,
  MAX_SUPPLIER_COLLECTION_SIZE,
  MAX_SUPPLIER_TEXT_LENGTH,
  SUPPLIER_CONTRACT_VERSION,
  SUPPLIER_GOVERNANCE_NON_CLAIMS,
  SUPPLIER_LIFECYCLE_TRANSITIONS,
  SUPPLIER_TERMINAL_STATES,
  SupplierFindingSeverity,
  SupplierGovernanceErrorCode,
  SupplierLifecycleStatus,
  SupplierVerificationStatus,
  type CanonicalSupplierIdentityRef,
  type EffectiveDateWindow,
  type ExternalSupplierReference,
  type SupplierCommercialRelationshipRecord,
  type SupplierEligibilityDecision,
  type SupplierGovernanceFinding,
  type SupplierLifecycleRule,
  type SupplierProcurementProfileRecord,
  type SupplierProductMappingRecord,
  type SupplierValidationResult,
} from './supplierIdentityContracts.ts';
import { validateWarehouseId, type WarehouseId } from './warehouse.ts';

// ---------------------------------------------------------------------------
// Internal Pure Helpers
// ---------------------------------------------------------------------------

function cmpAscii(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function makeFinding(
  code: SupplierGovernanceErrorCode,
  field: string,
  message: string,
  severity: SupplierFindingSeverity = SupplierFindingSeverity.Error,
): SupplierGovernanceFinding {
  return Object.freeze({ code, severity, field, message });
}

function makeSuccess<T>(
  value: T,
  findings: readonly SupplierGovernanceFinding[] = [],
): SupplierValidationResult<T> {
  return Object.freeze({
    valid: true,
    value,
    findings: Object.freeze([...findings]),
    contractVersion: SUPPLIER_CONTRACT_VERSION,
    nonClaims: SUPPLIER_GOVERNANCE_NON_CLAIMS,
  });
}

function makeFailure<T>(
  findings: readonly SupplierGovernanceFinding[],
): SupplierValidationResult<T> {
  return Object.freeze({
    valid: false,
    value: null,
    findings: Object.freeze([...findings]),
    contractVersion: SUPPLIER_CONTRACT_VERSION,
    nonClaims: SUPPLIER_GOVERNANCE_NON_CLAIMS,
  });
}

function isNonEmptyBoundedText(raw: unknown, maxLen: number = MAX_SUPPLIER_TEXT_LENGTH): raw is string {
  return typeof raw === 'string' && raw.trim().length > 0 && raw.length <= maxLen;
}

export function normalizeExternalSupplierCode(raw: string): string {
  return raw.toUpperCase().replace(/[^A-Z0-9]/g, '');
}

/** Deterministic BigInt-safe canonical JSON serializer for replay/equality checks. */
export function serializeSupplierDeterministically(value: unknown): string {
  const canonicalize = (node: unknown): unknown => {
    if (typeof node === 'bigint') return `${node.toString()}n`;
    if (node === null || typeof node !== 'object') return node;
    if (Array.isArray(node)) return node.map(canonicalize);
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(node as Record<string, unknown>).sort(cmpAscii)) {
      sorted[key] = canonicalize((node as Record<string, unknown>)[key]);
    }
    return sorted;
  };
  return JSON.stringify(canonicalize(value));
}

// ---------------------------------------------------------------------------
// 1. Hostile Input, Prototype Pollution & Disallowed PII Guard
// ---------------------------------------------------------------------------

export function detectSupplierHostileInput(
  value: unknown,
  maxDepth = 12,
): SupplierValidationResult<true> {
  const findings: SupplierGovernanceFinding[] = [];
  const visited = new WeakSet<object>();

  const walk = (node: unknown, path: string, depth: number): void => {
    if (node === null || typeof node !== 'object') return;
    if (depth > maxDepth) {
      findings.push(
        makeFinding(
          SupplierGovernanceErrorCode.MalformedInput,
          path,
          `Nesting depth exceeds maximum (${maxDepth}).`,
        ),
      );
      return;
    }
    if (visited.has(node)) return;
    visited.add(node);

    if (Array.isArray(node)) {
      if (node.length > MAX_SUPPLIER_COLLECTION_SIZE) {
        findings.push(
          makeFinding(
            SupplierGovernanceErrorCode.CollectionLimitExceeded,
            path,
            `Collection length ${node.length} exceeds maximum ${MAX_SUPPLIER_COLLECTION_SIZE}.`,
          ),
        );
        return;
      }
      for (let i = 0; i < node.length; i++) {
        walk(node[i], `${path}[${i}]`, depth + 1);
      }
      return;
    }

    for (const key of Object.getOwnPropertyNames(node)) {
      if (FORBIDDEN_PROTOTYPE_KEYS.has(key)) {
        findings.push(
          makeFinding(
            SupplierGovernanceErrorCode.PrototypePollutionKey,
            `${path}.${key}`,
            `Forbidden prototype key "${key}" rejected.`,
            SupplierFindingSeverity.Critical,
          ),
        );
      }
      if (DISALLOWED_SUPPLIER_PII_FIELDS.has(key)) {
        findings.push(
          makeFinding(
            SupplierGovernanceErrorCode.DisallowedPiiField,
            `${path}.${key}`,
            `Unnecessary personal PII field "${key}" is forbidden in supplier procurement profiles.`,
          ),
        );
      }
    }

    for (const key of Object.keys(node as Record<string, unknown>)) {
      walk((node as Record<string, unknown>)[key], `${path}.${key}`, depth + 1);
    }
  };

  walk(value, '$', 0);
  return findings.length > 0 ? makeFailure(findings) : makeSuccess(true);
}

// ---------------------------------------------------------------------------
// 2. Canonical Identity & External Reference Validators
// ---------------------------------------------------------------------------

export function validateCanonicalSupplierRef(
  ref: CanonicalSupplierIdentityRef | null | undefined,
  expectedTenantId: TenantId,
): SupplierValidationResult<CanonicalSupplierIdentityRef> {
  if (!ref || typeof ref !== 'object') {
    return makeFailure([
      makeFinding(
        SupplierGovernanceErrorCode.MissingCanonicalIdentity,
        'identity',
        'Canonical supplier identity reference is missing.',
      ),
    ]);
  }

  const findings: SupplierGovernanceFinding[] = [];
  if (ref.tenantId !== expectedTenantId) {
    findings.push(
      makeFinding(
        SupplierGovernanceErrorCode.TenantMismatch,
        'identity.tenantId',
        `Supplier reference tenant "${ref.tenantId}" does not match expected "${expectedTenantId}".`,
      ),
    );
  }
  try {
    validateIdentifier(ref.supplierId, 'supplierId');
  } catch {
    findings.push(
      makeFinding(
        SupplierGovernanceErrorCode.InvalidCanonicalIdentifier,
        'identity.supplierId',
        `Invalid canonical SupplierId format: "${String(ref.supplierId)}".`,
      ),
    );
  }
  if (ref.identitySource !== 'canonical_catalogue_ref') {
    findings.push(
      makeFinding(
        SupplierGovernanceErrorCode.ExternalRefNotCanonical,
        'identity.identitySource',
        'Only canonical_catalogue_ref SupplierId is accepted as canonical identity.',
      ),
    );
  }
  if (ref.isSupplierMasterPersisted !== false) {
    findings.push(
      makeFinding(
        SupplierGovernanceErrorCode.MalformedInput,
        'identity.isSupplierMasterPersisted',
        'P4.3 cannot claim persisted supplier master backing.',
      ),
    );
  }

  return findings.length > 0 ? makeFailure(findings) : makeSuccess(ref);
}

/**
 * Validates external supplier references within a supplied validation context.
 * Rejects duplicates and conflicting mappings to different canonical `SupplierId`s.
 * NOTE: Pure in-context check ONLY — does NOT claim database uniqueness.
 */
export function validateNoDuplicateExternalSupplierRefs(
  refs: readonly ExternalSupplierReference[],
  expectedTenantId: TenantId,
): SupplierValidationResult<true> {
  const findings: SupplierGovernanceFinding[] = [];
  if (refs.length > MAX_SUPPLIER_COLLECTION_SIZE) {
    return makeFailure([
      makeFinding(
        SupplierGovernanceErrorCode.CollectionLimitExceeded,
        'externalReferences',
        `External reference count ${refs.length} exceeds limit ${MAX_SUPPLIER_COLLECTION_SIZE}.`,
      ),
    ]);
  }

  const seenByKey = new Map<string, string | null>();

  for (let i = 0; i < refs.length; i++) {
    const ref = refs[i];
    if (ref.tenantId !== expectedTenantId) {
      findings.push(
        makeFinding(
          SupplierGovernanceErrorCode.TenantMismatch,
          `externalReferences[${i}].tenantId`,
          `External reference tenant "${ref.tenantId}" does not match "${expectedTenantId}".`,
        ),
      );
    }
    if (ref.isCanonicalIdentity !== false || ref.isTrustworthyAuthority !== false) {
      findings.push(
        makeFinding(
          SupplierGovernanceErrorCode.ExternalRefNotCanonical,
          `externalReferences[${i}]`,
          'External supplier references must not claim canonical identity or trustworthy authority.',
        ),
      );
    }
    if (!isNonEmptyBoundedText(ref.namespace, 64)) {
      findings.push(
        makeFinding(
          SupplierGovernanceErrorCode.MissingRequiredField,
          `externalReferences[${i}].namespace`,
          'External reference namespace is required.',
        ),
      );
      continue;
    }
    const normalized = normalizeExternalSupplierCode(ref.externalCode ?? '');
    if (normalized.length === 0) {
      findings.push(
        makeFinding(
          SupplierGovernanceErrorCode.MalformedInput,
          `externalReferences[${i}].externalCode`,
          'External code must contain at least one alphanumeric character.',
        ),
      );
      continue;
    }
    if (ref.normalizedExternalCode !== normalized) {
      findings.push(
        makeFinding(
          SupplierGovernanceErrorCode.MalformedInput,
          `externalReferences[${i}].normalizedExternalCode`,
          `Expected normalizedExternalCode "${normalized}", got "${ref.normalizedExternalCode}".`,
        ),
      );
    }

    const key = JSON.stringify([ref.tenantId, ref.namespace.trim().toUpperCase(), normalized]);
    if (seenByKey.has(key)) {
      const priorSupplierId = seenByKey.get(key) ?? null;
      if (priorSupplierId !== null && ref.supplierId !== null && priorSupplierId !== ref.supplierId) {
        findings.push(
          makeFinding(
            SupplierGovernanceErrorCode.ConflictingExternalRefMapping,
            `externalReferences[${i}]`,
            `External ref "${ref.namespace}:${normalized}" maps to conflicting SupplierIds ("${priorSupplierId}" vs "${ref.supplierId}").`,
          ),
        );
      } else {
        findings.push(
          makeFinding(
            SupplierGovernanceErrorCode.DuplicateExternalRef,
            `externalReferences[${i}]`,
            `Duplicate external reference "${ref.namespace}:${normalized}" within validation context.`,
          ),
        );
      }
    } else {
      seenByKey.set(key, ref.supplierId);
    }
  }

  return findings.length > 0 ? makeFailure(findings) : makeSuccess(true);
}

// ---------------------------------------------------------------------------
// 3. Effective-Date Window & Overlap Validators
// ---------------------------------------------------------------------------

export function validateEffectiveDateWindow(
  window: EffectiveDateWindow,
  fieldPrefix = 'effectiveWindow',
): SupplierValidationResult<EffectiveDateWindow> {
  const findings: SupplierGovernanceFinding[] = [];
  const fromCheck = validateIsoDateOnly(window.validFrom, `${fieldPrefix}.validFrom`);
  if (!fromCheck.valid) {
    findings.push(
      makeFinding(
        SupplierGovernanceErrorCode.InvalidEffectiveDateRange,
        `${fieldPrefix}.validFrom`,
        fromCheck.message,
      ),
    );
  }
  if (window.validUntil !== null) {
    const untilCheck = validateIsoDateOnly(window.validUntil, `${fieldPrefix}.validUntil`);
    if (!untilCheck.valid) {
      findings.push(
        makeFinding(
          SupplierGovernanceErrorCode.InvalidEffectiveDateRange,
          `${fieldPrefix}.validUntil`,
          untilCheck.message,
        ),
      );
    } else if (fromCheck.valid && compareIsoDateOnly(window.validUntil, window.validFrom) < 0) {
      findings.push(
        makeFinding(
          SupplierGovernanceErrorCode.InvalidEffectiveDateRange,
          `${fieldPrefix}.validUntil`,
          `validUntil (${window.validUntil}) precedes validFrom (${window.validFrom}).`,
        ),
      );
    }
  }
  return findings.length > 0 ? makeFailure(findings) : makeSuccess(window);
}

export interface ScopedValidityEntry {
  readonly scopeKey: string;
  readonly window: EffectiveDateWindow;
}

/**
 * Checks closed/open-ended date windows for overlap within identical `scopeKey`.
 * Overlap is inclusive on boundary dates (same date active for two records conflicts).
 */
export function validateEffectiveDateWindowsNoOverlap(
  entries: readonly ScopedValidityEntry[],
): SupplierValidationResult<true> {
  const findings: SupplierGovernanceFinding[] = [];
  const grouped = new Map<string, { index: number; window: EffectiveDateWindow }[]>();

  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    const check = validateEffectiveDateWindow(entry.window, `entries[${i}].window`);
    if (!check.valid) {
      findings.push(...check.findings);
      continue;
    }
    const list = grouped.get(entry.scopeKey) ?? [];
    list.push({ index: i, window: entry.window });
    grouped.set(entry.scopeKey, list);
  }

  for (const [scopeKey, list] of grouped.entries()) {
    const sorted = [...list].sort((a, b) => cmpAscii(a.window.validFrom, b.window.validFrom));
    for (let i = 1; i < sorted.length; i++) {
      const prev = sorted[i - 1];
      const curr = sorted[i];
      const prevEnd = prev.window.validUntil;
      if (prevEnd === null || compareIsoDateOnly(curr.window.validFrom, prevEnd) <= 0) {
        findings.push(
          makeFinding(
            SupplierGovernanceErrorCode.OverlappingValidityWindow,
            `entries[${curr.index}].window`,
            `Overlapping validity window for scope "${scopeKey}" (${curr.window.validFrom} overlaps previous ending ${prevEnd ?? 'OPEN_ENDED'}).`,
          ),
        );
      }
    }
  }

  return findings.length > 0 ? makeFailure(findings) : makeSuccess(true);
}

// ---------------------------------------------------------------------------
// 4. Supplier Profile Validator
// ---------------------------------------------------------------------------

export function validateSupplierProcurementProfile(
  profile: SupplierProcurementProfileRecord,
  expectedTenantId: TenantId,
): SupplierValidationResult<SupplierProcurementProfileRecord> {
  const findings: SupplierGovernanceFinding[] = [];

  const hostile = detectSupplierHostileInput(profile);
  if (!hostile.valid) {
    findings.push(...hostile.findings);
  }

  const idCheck = validateCanonicalSupplierRef(profile.identity, expectedTenantId);
  if (!idCheck.valid) {
    findings.push(...idCheck.findings);
  }

  if (profile.isAuthoritativeSupplierMaster !== false) {
    findings.push(
      makeFinding(
        SupplierGovernanceErrorCode.MalformedInput,
        'isAuthoritativeSupplierMaster',
        'Profile contract must not claim authoritative supplier master status.',
      ),
    );
  }

  if (!isNonEmptyBoundedText(profile.legalName)) {
    findings.push(
      makeFinding(SupplierGovernanceErrorCode.MissingRequiredField, 'legalName', 'legalName is required.'),
    );
  }
  if (!isNonEmptyBoundedText(profile.displayName)) {
    findings.push(
      makeFinding(SupplierGovernanceErrorCode.MissingRequiredField, 'displayName', 'displayName is required.'),
    );
  }

  if (profile.permittedAliases.length > MAX_SUPPLIER_ALIASES) {
    findings.push(
      makeFinding(
        SupplierGovernanceErrorCode.CollectionLimitExceeded,
        'permittedAliases',
        `Alias count exceeds limit ${MAX_SUPPLIER_ALIASES}.`,
      ),
    );
  } else {
    const seenAliases = new Set<string>();
    for (let i = 0; i < profile.permittedAliases.length; i++) {
      const alias = profile.permittedAliases[i];
      if (!isNonEmptyBoundedText(alias, 128)) {
        findings.push(
          makeFinding(
            SupplierGovernanceErrorCode.InvalidAlias,
            `permittedAliases[${i}]`,
            'Alias must be a non-empty string <= 128 chars.',
          ),
        );
      } else {
        const key = alias.trim().toUpperCase();
        if (seenAliases.has(key)) {
          findings.push(
            makeFinding(
              SupplierGovernanceErrorCode.InvalidAlias,
              `permittedAliases[${i}]`,
              `Duplicate permitted alias "${alias}".`,
            ),
          );
        }
        seenAliases.add(key);
      }
    }
  }

  // Contacts must stay business-only reference pointers
  for (let i = 0; i < profile.contactRefs.length; i++) {
    const c = profile.contactRefs[i];
    if (c.isPersonalPii !== false) {
      findings.push(
        makeFinding(
          SupplierGovernanceErrorCode.DisallowedPiiField,
          `contactRefs[${i}].isPersonalPii`,
          'Personal PII contacts are excluded from supplier profile contracts.',
        ),
      );
    }
    if (!isNonEmptyBoundedText(c.contactRefId, 64) || !isNonEmptyBoundedText(c.businessChannelValue, 128)) {
      findings.push(
        makeFinding(
          SupplierGovernanceErrorCode.MissingRequiredField,
          `contactRefs[${i}]`,
          'contactRefId and businessChannelValue are required.',
        ),
      );
    }
  }

  // Tax registrations must NEVER claim external verification
  for (let i = 0; i < profile.taxRegistrations.length; i++) {
    const t = profile.taxRegistrations[i];
    const allowedStates = new Set(['UNVERIFIED_EVIDENCE', 'NOT_PROVIDED', 'NOT_APPLICABLE']);
    if (!allowedStates.has(t.verificationState)) {
      findings.push(
        makeFinding(
          SupplierGovernanceErrorCode.ClaimedExternalVerificationForbidden,
          `taxRegistrations[${i}].verificationState`,
          'P4.3 cannot claim externally verified tax/legal status.',
        ),
      );
    }
    if (t.verificationState === 'UNVERIFIED_EVIDENCE' && !isNonEmptyBoundedText(t.rawIdentifier, 64)) {
      findings.push(
        makeFinding(
          SupplierGovernanceErrorCode.MissingRequiredField,
          `taxRegistrations[${i}].rawIdentifier`,
          'rawIdentifier is required when verificationState is UNVERIFIED_EVIDENCE.',
        ),
      );
    }
    const odCheck = validateUnresolvedOdPolicyInputs([t.taxPolicyRef]);
    if (!odCheck.valid) {
      for (const f of odCheck.findings) {
        findings.push(
          makeFinding(
            SupplierGovernanceErrorCode.UnresolvedOwnerDecision,
            `taxRegistrations[${i}].taxPolicyRef`,
            f.message,
          ),
        );
      }
    }
  }

  const extCheck = validateNoDuplicateExternalSupplierRefs(
    profile.externalReferences,
    expectedTenantId,
  );
  if (!extCheck.valid) {
    findings.push(...extCheck.findings);
  }

  const winCheck = validateEffectiveDateWindow(profile.effectiveWindow);
  if (!winCheck.valid) {
    findings.push(...winCheck.findings);
  }

  if (profile.provenance.isSupplierSuppliedUntrusted !== true || profile.provenance.isPersistedAuditRecord !== false) {
    findings.push(
      makeFinding(
        SupplierGovernanceErrorCode.MalformedInput,
        'provenance',
        'Supplier provenance must mark untrusted evidence and non-persisted audit status.',
      ),
    );
  }
  const tsCheck = parseStrictIsoTimestamp(profile.provenance.suppliedAt, 'provenance.suppliedAt');
  if (!tsCheck.valid) {
    findings.push(
      makeFinding(SupplierGovernanceErrorCode.MalformedInput, 'provenance.suppliedAt', tsCheck.explanation),
    );
  }

  return findings.length > 0 ? makeFailure(findings) : makeSuccess(profile);
}

// ---------------------------------------------------------------------------
// 5. Supplier Lifecycle Transition Validator
// ---------------------------------------------------------------------------

export interface SupplierTransitionRequest {
  readonly from: SupplierLifecycleStatus;
  readonly to: SupplierLifecycleStatus;
  readonly providedEvidence: readonly string[];
  readonly principal: AuthPrincipal | null | undefined;
  readonly tenantContext: TenantContext | null | undefined;
  readonly targetTenantId: TenantId;
  readonly creatorActorId?: string | null;
}

export function validateSupplierLifecycleTransition(
  request: SupplierTransitionRequest,
): SupplierValidationResult<{
  readonly rule: SupplierLifecycleRule;
  readonly rolePermissionMatrixVerified: false;
}> {
  const validStates = Object.values(SupplierLifecycleStatus);
  if (!validStates.includes(request.from) || !validStates.includes(request.to)) {
    return makeFailure([
      makeFinding(
        SupplierGovernanceErrorCode.InvalidLifecycleState,
        'state',
        `Unknown supplier lifecycle state ("${String(request.from)}" -> "${String(request.to)}").`,
      ),
    ]);
  }
  if (request.from === request.to) {
    return makeFailure([
      makeFinding(
        SupplierGovernanceErrorCode.SelfTransitionRejected,
        'to',
        `Repeated supplier self-transition "${request.from}" -> "${request.to}" is rejected.`,
      ),
    ]);
  }
  if (SUPPLIER_TERMINAL_STATES.includes(request.from)) {
    return makeFailure([
      makeFinding(
        SupplierGovernanceErrorCode.TerminalStateLocked,
        'from',
        `Terminal supplier state "${request.from}" cannot transition.`,
      ),
    ]);
  }

  const rule = SUPPLIER_LIFECYCLE_TRANSITIONS.find(
    (t) => t.from === request.from && t.to === request.to,
  );
  if (!rule) {
    return makeFailure([
      makeFinding(
        SupplierGovernanceErrorCode.IllegalLifecycleTransition,
        'transition',
        `Illegal supplier lifecycle transition "${request.from}" -> "${request.to}".`,
      ),
    ]);
  }

  const findings: SupplierGovernanceFinding[] = [];

  if (!request.tenantContext || request.tenantContext.source !== 'auth_token') {
    findings.push(
      makeFinding(
        SupplierGovernanceErrorCode.TenantContextUnverified,
        'tenantContext',
        'Verified auth_token TenantContext required for supplier lifecycle transitions.',
      ),
    );
  } else if (request.tenantContext.tenantId !== request.targetTenantId) {
    findings.push(
      makeFinding(
        SupplierGovernanceErrorCode.TenantMismatch,
        'targetTenantId',
        'Tenant context does not match target tenant.',
      ),
    );
  }

  if (!request.principal) {
    findings.push(
      makeFinding(
        SupplierGovernanceErrorCode.PermissionDenied,
        'principal',
        'Authenticated principal required.',
      ),
    );
  } else {
    if (request.principal.actorKind === ActorKind.AiAgent) {
      findings.push(
        makeFinding(
          SupplierGovernanceErrorCode.AiMutationForbidden,
          'principal.actorKind',
          'AI actors cannot approve or mutate supplier lifecycle status.',
        ),
      );
    }
    const guard = evaluateGovernanceGuard({
      principal: request.principal,
      targetTenantId: request.targetTenantId,
      requiredPermission: rule.requiredPermission,
      isStateMutating: true,
    });
    if (!guard.allowed && request.principal.actorKind !== ActorKind.AiAgent) {
      findings.push(
        makeFinding(
          request.principal.tenantId !== request.targetTenantId
            ? SupplierGovernanceErrorCode.TenantMismatch
            : SupplierGovernanceErrorCode.PermissionDenied,
          'principal',
          guard.reason,
        ),
      );
    }
  }

  if (rule.requiresSegregationOfDuties) {
    if (!request.creatorActorId || request.creatorActorId.trim().length === 0) {
      findings.push(
        makeFinding(
          SupplierGovernanceErrorCode.SegregationOfDutiesViolation,
          'creatorActorId',
          'creatorActorId required to verify Segregation of Duties.',
        ),
      );
    } else if (request.principal && request.principal.actorId === request.creatorActorId) {
      findings.push(
        makeFinding(
          SupplierGovernanceErrorCode.SegregationOfDutiesViolation,
          'principal.actorId',
          `Actor "${request.principal.actorId}" cannot self-approve supplier transition "${request.from}" -> "${request.to}".`,
        ),
      );
    }
  }

  const provided = new Set(request.providedEvidence);
  const missing = [...rule.requiredEvidence].filter((e) => !provided.has(e)).sort(cmpAscii);
  for (const m of missing) {
    findings.push(
      makeFinding(
        SupplierGovernanceErrorCode.MissingTransitionEvidence,
        `evidence.${m}`,
        `Missing required evidence "${m}" for supplier transition "${request.from}" -> "${request.to}".`,
      ),
    );
  }

  return findings.length > 0
    ? makeFailure(findings)
    : makeSuccess(Object.freeze({ rule, rolePermissionMatrixVerified: false }));
}

// ---------------------------------------------------------------------------
// 6. Supplier Procurement Eligibility Evaluator
// ---------------------------------------------------------------------------

export interface SupplierEligibilityRequest {
  readonly profile: SupplierProcurementProfileRecord | null | undefined;
  readonly expectedTenantId: TenantId;
  readonly targetWarehouseId?: WarehouseId | null;
  readonly warehouseAccessGrant?: WarehouseAccessGrant | null;
  readonly businessDate: string;
}

export function evaluateSupplierProcurementEligibility(
  request: SupplierEligibilityRequest,
): SupplierValidationResult<{ readonly decision: SupplierEligibilityDecision }> {
  if (!request.profile) {
    return makeFailure([
      makeFinding(
        SupplierGovernanceErrorCode.SupplierIneligible,
        'profile',
        'Supplier reference is missing or unresolved (INELIGIBLE_MISSING_REFERENCE).',
      ),
    ]);
  }

  const p = request.profile;
  if (p.identity.tenantId !== request.expectedTenantId) {
    return makeFailure([
      makeFinding(
        SupplierGovernanceErrorCode.TenantMismatch,
        'profile.identity.tenantId',
        'Supplier belongs to a different tenant (INELIGIBLE_TENANT_MISMATCH).',
      ),
    ]);
  }

  const findings: SupplierGovernanceFinding[] = [];
  if (request.targetWarehouseId) {
    const whCheck = validateWarehouseId(request.targetWarehouseId, 'targetWarehouseId');
    if (!whCheck.valid) {
      findings.push(
        makeFinding(
          SupplierGovernanceErrorCode.WarehouseMismatch,
          'targetWarehouseId',
          whCheck.message,
        ),
      );
    }
    if (request.warehouseAccessGrant !== undefined) {
      if (
        !request.warehouseAccessGrant ||
        request.warehouseAccessGrant.status === 'unavailable'
      ) {
        findings.push(
          makeFinding(
            SupplierGovernanceErrorCode.WarehouseAccessUnavailable,
            'warehouseAccessGrant',
            'Warehouse access grant unavailable (fail-closed per MW-GAP-10).',
          ),
        );
      } else if (request.warehouseAccessGrant.tenantId !== request.expectedTenantId) {
        findings.push(
          makeFinding(
            SupplierGovernanceErrorCode.TenantMismatch,
            'warehouseAccessGrant.tenantId',
            'WarehouseAccessGrant tenant mismatch.',
          ),
        );
      } else if (!request.warehouseAccessGrant.allowedWarehouseIds.includes(request.targetWarehouseId)) {
        findings.push(
          makeFinding(
            SupplierGovernanceErrorCode.WarehouseAccessDenied,
            'warehouseAccessGrant.allowedWarehouseIds',
            `Warehouse "${request.targetWarehouseId}" not permitted by grant.`,
          ),
        );
      }
    }
  }

  if (p.lifecycleStatus === SupplierLifecycleStatus.Blocked) {
    findings.push(
      makeFinding(SupplierGovernanceErrorCode.SupplierIneligible, 'lifecycleStatus', 'INELIGIBLE_BLOCKED'),
    );
  } else if (p.lifecycleStatus === SupplierLifecycleStatus.Suspended) {
    findings.push(
      makeFinding(SupplierGovernanceErrorCode.SupplierIneligible, 'lifecycleStatus', 'INELIGIBLE_SUSPENDED'),
    );
  } else if (p.lifecycleStatus === SupplierLifecycleStatus.Inactive) {
    findings.push(
      makeFinding(SupplierGovernanceErrorCode.SupplierIneligible, 'lifecycleStatus', 'INELIGIBLE_INACTIVE'),
    );
  } else if (p.lifecycleStatus === SupplierLifecycleStatus.Archived) {
    findings.push(
      makeFinding(SupplierGovernanceErrorCode.SupplierIneligible, 'lifecycleStatus', 'INELIGIBLE_ARCHIVED'),
    );
  } else if (p.lifecycleStatus !== SupplierLifecycleStatus.Active) {
    findings.push(
      makeFinding(SupplierGovernanceErrorCode.SupplierIneligible, 'lifecycleStatus', 'INELIGIBLE_UNVERIFIED'),
    );
  }

  if (
    p.verificationStatus === SupplierVerificationStatus.Unverified ||
    p.verificationStatus === SupplierVerificationStatus.Rejected
  ) {
    findings.push(
      makeFinding(
        SupplierGovernanceErrorCode.SupplierIneligible,
        'verificationStatus',
        'Supplier verification evidence is unverified or rejected (INELIGIBLE_UNVERIFIED).',
      ),
    );
  }

  const bizCheck = validateIsoDateOnly(request.businessDate, 'businessDate');
  if (!bizCheck.valid) {
    findings.push(
      makeFinding(SupplierGovernanceErrorCode.InvalidEffectiveDateRange, 'businessDate', bizCheck.message),
    );
  } else {
    const winCheck = validateEffectiveDateWindow(p.effectiveWindow);
    if (!winCheck.valid) {
      findings.push(...winCheck.findings);
    } else if (
      compareIsoDateOnly(request.businessDate, p.effectiveWindow.validFrom) < 0 ||
      (p.effectiveWindow.validUntil !== null &&
        compareIsoDateOnly(request.businessDate, p.effectiveWindow.validUntil) > 0)
    ) {
      findings.push(
        makeFinding(
          SupplierGovernanceErrorCode.SupplierIneligible,
          'effectiveWindow',
          `Supplier profile effective window (${p.effectiveWindow.validFrom}..${p.effectiveWindow.validUntil ?? 'OPEN'}) does not cover ${request.businessDate} (INELIGIBLE_EXPIRED_WINDOW).`,
        ),
      );
    }
  }

  return findings.length > 0
    ? makeFailure(findings)
    : makeSuccess(Object.freeze({ decision: 'ELIGIBLE_WITH_QUALIFICATIONS' }));
}

// ---------------------------------------------------------------------------
// 7. Product Mapping & Commercial Relationship Validators
// ---------------------------------------------------------------------------

export function validateSupplierProductMappings(
  mappings: readonly SupplierProductMappingRecord[],
  expectedTenantId: TenantId,
  expectedSupplierId: string,
): SupplierValidationResult<true> {
  const findings: SupplierGovernanceFinding[] = [];
  const seenPairs = new Set<string>();
  const skuToProduct = new Map<string, string>();
  const windowEntries: ScopedValidityEntry[] = [];

  for (let i = 0; i < mappings.length; i++) {
    const m = mappings[i];
    if (m.tenantId !== expectedTenantId) {
      findings.push(
        makeFinding(
          SupplierGovernanceErrorCode.TenantMismatch,
          `productMappings[${i}].tenantId`,
          'Product mapping tenant mismatch.',
        ),
      );
    }
    if (m.supplierId !== expectedSupplierId) {
      findings.push(
        makeFinding(
          SupplierGovernanceErrorCode.ProductMappingInconsistency,
          `productMappings[${i}].supplierId`,
          'Product mapping supplierId does not match parent relationship.',
        ),
      );
    }
    if (!isNonEmptyBoundedText(m.supplierSku, 64)) {
      findings.push(
        makeFinding(
          SupplierGovernanceErrorCode.MissingRequiredField,
          `productMappings[${i}].supplierSku`,
          'supplierSku is required.',
        ),
      );
      continue;
    }

    const normSku = m.supplierSku.trim().toUpperCase();
    const pairKey = JSON.stringify([m.tenantId, m.supplierId, m.productId, normSku]);
    if (seenPairs.has(pairKey)) {
      findings.push(
        makeFinding(
          SupplierGovernanceErrorCode.DuplicateProductMapping,
          `productMappings[${i}]`,
          `Duplicate mapping for product "${m.productId}" and supplierSku "${normSku}".`,
        ),
      );
    } else {
      seenPairs.add(pairKey);
    }

    const priorProd = skuToProduct.get(normSku);
    if (priorProd && priorProd !== m.productId) {
      findings.push(
        makeFinding(
          SupplierGovernanceErrorCode.ConflictingSkuMapping,
          `productMappings[${i}].supplierSku`,
          `supplierSku "${normSku}" maps to conflicting ProductIds ("${priorProd}" vs "${m.productId}").`,
        ),
      );
    } else {
      skuToProduct.set(normSku, m.productId);
    }

    windowEntries.push({
      scopeKey: `${m.tenantId}:${m.supplierId}:${m.productId}:${normSku}`,
      window: m.effectiveWindow,
    });
  }

  // Only check overlap across distinct entries sharing exact scope when not already flagged duplicate
  if (seenPairs.size === mappings.length) {
    const overlapCheck = validateEffectiveDateWindowsNoOverlap(windowEntries);
    if (!overlapCheck.valid) {
      findings.push(...overlapCheck.findings);
    }
  }

  return findings.length > 0 ? makeFailure(findings) : makeSuccess(true);
}

export function validateSupplierCommercialRelationship(
  rel: SupplierCommercialRelationshipRecord,
  profile: SupplierProcurementProfileRecord,
  businessDate: string,
): SupplierValidationResult<true> {
  const findings: SupplierGovernanceFinding[] = [];

  if (rel.duplicatesP42OfferAuthority !== false) {
    findings.push(
      makeFinding(
        SupplierGovernanceErrorCode.ContradictoryCommercialEvidence,
        'duplicatesP42OfferAuthority',
        'Relationship contract must reference P4.2 offer authorities, not duplicate them.',
      ),
    );
  }

  if (rel.tenantId !== profile.identity.tenantId) {
    findings.push(
      makeFinding(
        SupplierGovernanceErrorCode.TenantMismatch,
        'tenantId',
        'Commercial relationship tenant does not match supplier profile tenant.',
      ),
    );
  }
  if (rel.supplierId !== profile.identity.supplierId) {
    findings.push(
      makeFinding(
        SupplierGovernanceErrorCode.ContradictoryCommercialEvidence,
        'supplierId',
        'Commercial relationship supplierId does not match supplier profile supplierId.',
      ),
    );
  }

  const winCheck = validateEffectiveDateWindow(rel.commercialWindow, 'commercialWindow');
  if (!winCheck.valid) {
    findings.push(...winCheck.findings);
  }

  const mapCheck = validateSupplierProductMappings(
    rel.productMappings,
    rel.tenantId,
    rel.supplierId,
  );
  if (!mapCheck.valid) {
    findings.push(...mapCheck.findings);
  }

  const supportedSet = new Set<string>(rel.supportedProductIds);
  for (let i = 0; i < rel.productMappings.length; i++) {
    const pm = rel.productMappings[i];
    if (!supportedSet.has(pm.productId)) {
      findings.push(
        makeFinding(
          SupplierGovernanceErrorCode.ProductMappingInconsistency,
          `productMappings[${i}].productId`,
          `Mapped product "${pm.productId}" is absent from supportedProductIds.`,
        ),
      );
    }
  }

  for (let i = 0; i < rel.moqConstraints.length; i++) {
    const c = rel.moqConstraints[i];
    if (!supportedSet.has(c.productId)) {
      findings.push(
        makeFinding(
          SupplierGovernanceErrorCode.ContradictoryCommercialEvidence,
          `moqConstraints[${i}].productId`,
          `MOQ constraint product "${c.productId}" is not in supportedProductIds.`,
        ),
      );
    }
  }

  for (let i = 0; i < rel.leadTimeCommitments.length; i++) {
    const lt = rel.leadTimeCommitments[i];
    if (lt.supplierId !== rel.supplierId) {
      findings.push(
        makeFinding(
          SupplierGovernanceErrorCode.ContradictoryCommercialEvidence,
          `leadTimeCommitments[${i}].supplierId`,
          'Lead-time commitment supplierId mismatch.',
        ),
      );
    }
    if (!Number.isInteger(lt.committedLeadTimeDays) || lt.committedLeadTimeDays < 0) {
      findings.push(
        makeFinding(
          SupplierGovernanceErrorCode.ContradictoryCommercialEvidence,
          `leadTimeCommitments[${i}].committedLeadTimeDays`,
          'committedLeadTimeDays must be a non-negative integer.',
        ),
      );
    }
  }

  if (rel.creditTermsRef && (!Number.isInteger(rel.creditTermsRef.creditDays) || rel.creditTermsRef.creditDays < 0)) {
    findings.push(
      makeFinding(
        SupplierGovernanceErrorCode.ContradictoryCommercialEvidence,
        'creditTermsRef.creditDays',
        'creditDays must be a non-negative integer.',
      ),
    );
  }

  if (rel.preferredDesignation) {
    const pref = rel.preferredDesignation;
    if (pref.tenantId !== rel.tenantId || pref.supplierId !== rel.supplierId) {
      findings.push(
        makeFinding(
          SupplierGovernanceErrorCode.InvalidPreferredDesignation,
          'preferredDesignation',
          'Preferred designation tenant/supplier mismatch.',
        ),
      );
    }
    if (pref.isAutomatedAiSelection !== false) {
      findings.push(
        makeFinding(
          SupplierGovernanceErrorCode.AiMutationForbidden,
          'preferredDesignation.isAutomatedAiSelection',
          'Preferred-supplier designation cannot be set by automated AI selection.',
        ),
      );
    }
    if (!pref.approvalEvidence || pref.approvalEvidence.approverActorKind === ActorKind.AiAgent) {
      findings.push(
        makeFinding(
          SupplierGovernanceErrorCode.InvalidPreferredDesignation,
          'preferredDesignation.approvalEvidence',
          'Preferred designation requires explicit non-AI approval evidence.',
        ),
      );
    }
    if (!isNonEmptyBoundedText(pref.rationale)) {
      findings.push(
        makeFinding(
          SupplierGovernanceErrorCode.InvalidPreferredDesignation,
          'preferredDesignation.rationale',
          'Preferred designation requires explicit rationale.',
        ),
      );
    }
    const eligCheck = evaluateSupplierProcurementEligibility({
      profile,
      expectedTenantId: rel.tenantId,
      targetWarehouseId: pref.warehouseId,
      businessDate,
    });
    if (!eligCheck.valid) {
      findings.push(
        makeFinding(
          SupplierGovernanceErrorCode.InvalidPreferredDesignation,
          'preferredDesignation',
          'Ineligible supplier cannot hold an active preferred designation.',
        ),
      );
    }
  }

  const odCheck = validateUnresolvedOdPolicyInputs(rel.unresolvedPolicyInputs);
  if (!odCheck.valid) {
    for (const f of odCheck.findings) {
      findings.push(
        makeFinding(
          SupplierGovernanceErrorCode.UnresolvedOwnerDecision,
          f.field,
          f.message,
        ),
      );
    }
  }

  return findings.length > 0 ? makeFailure(findings) : makeSuccess(true);
}
