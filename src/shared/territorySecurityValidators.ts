/**
 * P10.22 — Pure, Deterministic Security, Privacy & Operational Resilience
 * Validators & Evaluators (`p10.22.v1`).
 *
 * DB-agnostic, isomorphic, non-mutating, zero wall-clock, zero random,
 * zero float string parsing, zero storage I/O, zero network, zero AI authority.
 * Deep-import only; `src/shared/index.ts` is intentionally NOT modified.
 */

import { AiAuthorityLevel, DomainId } from './constants.ts';
import {
  validateP10ConcurrencyMetadata,
  validateP10TenantContext,
  validateP10TenantScopedRef,
  validateP10TraceContext,
  validateP10ValidTimeRange,
} from './fieldSalesFoundationValidators.ts';
import { FORBIDDEN_PROTOTYPE_KEYS } from './inventoryEvidenceContracts.ts';
import {
  ActorKind,
  evaluateGovernanceGuard,
  type ActorId,
  type TenantId,
} from './security.ts';
import {
  P10_ALLOWED_LOCATION_PURPOSES,
  P10_LOCATION_PRECISION_ORDER,
  P10_PROHIBITED_LOCATION_PURPOSES,
  P10_RESILIENCE_CASE_ID_PREFIX,
  P10_SECURITY_DECISION_ID_PREFIX,
  P10_SECURITY_FINGERPRINT_PREFIX,
  P10_SECURITY_MAX_BACKOFF_MS,
  P10_SECURITY_MAX_BATCH_SIZE,
  P10_SECURITY_MAX_CLOCK_SKEW_SECONDS,
  P10_SECURITY_MAX_FIELDS,
  P10_SECURITY_MAX_REFS,
  P10_SECURITY_MAX_RETENTION_DAYS,
  P10_SECURITY_MAX_RETRY_ATTEMPTS,
  P10_SECURITY_MAX_SEEN_EVENTS,
  P10_SECURITY_MAX_TEXT_LENGTH,
  P10_SECURITY_POLICY_ID_PREFIX,
  P10_SECURITY_POLICY_TRANSITIONS,
  P10_SECURITY_POLICY_VERSION_ID_PREFIX,
  P10_TERRITORY_SECURITY_CONTRACT_VERSION,
  P10TerritorySecurityErrorCode,
  asP10SecurityFingerprint,
  type P10AuthorizationEvaluationInput,
  type P10AuthorizationEvaluationResult,
  type P10ConcurrencyCheckInput,
  type P10ConcurrencyCheckResult,
  type P10DataMinimizationInput,
  type P10DataMinimizationResult,
  type P10DataSensitivityClass,
  type P10EvidenceProvenanceInput,
  type P10EvidenceProvenanceResult,
  type P10LocationPrecisionLevel,
  type P10LocationPrivacyEvaluationInput,
  type P10LocationPrivacyEvaluationResult,
  type P10LocationPurpose,
  type P10OfflineTrustEvaluationInput,
  type P10OfflineTrustEvaluationResult,
  type P10OperationalFailureInput,
  type P10OperationalFailureResult,
  type P10RecoveryAction,
  type P10ReplayCheckInput,
  type P10ReplayCheckResult,
  type P10RetentionDisposition,
  type P10SecurityDecisionOutcome,
  type P10SecurityDecisionRecord,
  type P10SecurityFingerprint,
  type P10SecurityPolicyLifecycleStatus,
  type P10SecurityPolicyRecord,
  type P10TenantIsolationEvaluationInput,
  type P10TenantIsolationEvaluationResult,
  type P10TerritorySecurityError,
  type P10TerritorySecurityResult,
} from './territorySecurityContracts.ts';
import { isValidIsoUtcTimestamp } from './vanSalesValidators.ts';

const MAX_SCAN_DEPTH = 16;
const MAX_SCAN_NODES = 24_000;
const CONTROL_CHAR_REGEX = /[\u0000-\u001f\u007f]/;
const SAFE_ID_BODY_REGEX = /^[A-Za-z0-9._-]{3,120}$/;
const SAFE_ACTOR_REGEX = /^[A-Za-z0-9._:-]{3,128}$/;
const SAFE_FIELD_REGEX = /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/;
const SECF_REGEX = /^secf_[a-f0-9]{16}$/;
const ISO_UTC_PARTS_REGEX =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,3})?Z$/;

const VALID_POLICY_STATUSES: ReadonlySet<string> = new Set([
  'DRAFT',
  'ACTIVE',
  'DEPRECATED',
  'RETIRED',
]);

const SENSITIVITY_CLASSES: readonly P10DataSensitivityClass[] = Object.freeze([
  'PUBLIC',
  'INTERNAL',
  'CONFIDENTIAL_COMMERCIAL',
  'PERSONAL_IDENTIFIABLE',
  'PRECISE_LOCATION',
  'RESTRICTED_SECURITY',
]);

const VALID_SENSITIVITY_CLASSES: ReadonlySet<string> = new Set(SENSITIVITY_CLASSES);

const VALID_PRECISION_LEVELS: ReadonlySet<string> = new Set(P10_LOCATION_PRECISION_ORDER);

const VALID_INTEGRATION_DOMAINS: ReadonlySet<string> = new Set([
  'P5',
  'P6',
  'P8',
  'P9',
  'P10',
  'P11',
]);

const VALID_DECISION_DOMAINS: ReadonlySet<string> = new Set([
  'TENANT_ISOLATION',
  'AUTHORIZATION',
  'LOCATION_PRIVACY',
  'DATA_MINIMIZATION',
  'EVIDENCE_PROVENANCE',
  'REPLAY_IDEMPOTENCY',
  'OPTIMISTIC_CONCURRENCY',
  'OFFLINE_TRUST_BOUNDARY',
  'OPERATIONAL_FAILURE',
]);

const VALID_DECISION_OUTCOMES: ReadonlySet<string> = new Set([
  'ALLOW',
  'ALLOW_MINIMIZED',
  'DENY',
  'ESCALATE_REVIEW',
]);

const VALID_INTEGRITY_LEVELS: ReadonlySet<string> = new Set([
  'CONTRACT_STRUCTURAL_ONLY',
  'NON_CRYPTO_FINGERPRINT_FNV1A64',
  'EXTERNAL_CRYPTO_DIGEST_DECLARED_UNVERIFIED',
]);

const VALID_FAILURE_CATEGORIES: ReadonlySet<string> = new Set([
  'TRANSIENT_INFRASTRUCTURE',
  'RATE_LIMIT_THROTTLED',
  'OPTIMISTIC_CONCURRENCY_CONFLICT',
  'VALIDATION_CONTRACT_FAILURE',
  'AUTH_OR_TENANT_DENIAL',
  'INTEGRITY_TAMPER_SUSPECTED',
  'PARTIAL_CROSS_DOMAIN_DIVERGENCE',
  'REPLAY_OR_DUPLICATE_CONFLICT',
  'UNRECOVERABLE_POLICY_VIOLATION',
]);

const PRECISION_RANK: Readonly<Record<P10LocationPrecisionLevel, number>> =
  Object.freeze({
    SUPPRESSED: 0,
    TERRITORY_ONLY: 1,
    POSTAL_ZONE: 2,
    ROUNDED_1KM: 3,
    ROUNDED_100M: 4,
    EXACT_COORDINATES: 5,
  });

const SENSITIVITY_RANK: Readonly<Record<P10DataSensitivityClass, number>> =
  Object.freeze({
    PUBLIC: 0,
    INTERNAL: 1,
    CONFIDENTIAL_COMMERCIAL: 2,
    PERSONAL_IDENTIFIABLE: 3,
    PRECISE_LOCATION: 4,
    RESTRICTED_SECURITY: 5,
  });

// ---------------------------------------------------------------------------
// Pure Internal Helpers (Zero I/O, Zero Wall-Clock, Zero Random)
// ---------------------------------------------------------------------------

function pushError(
  errors: P10TerritorySecurityError[],
  code: P10TerritorySecurityErrorCode,
  field: string,
  message: string,
): void {
  errors.push(Object.freeze({ code, field, message }));
}

function finalize<T>(
  value: T,
  errors: readonly P10TerritorySecurityError[],
): P10TerritorySecurityResult<T> {
  if (errors.length > 0) {
    return Object.freeze({ ok: false, errors: Object.freeze([...errors]) });
  }
  return Object.freeze({ ok: true, value });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isValidText(value: unknown, maxLen: number = P10_SECURITY_MAX_TEXT_LENGTH): value is string {
  return (
    typeof value === 'string' &&
    value.trim().length > 0 &&
    value.length <= maxLen &&
    !CONTROL_CHAR_REGEX.test(value)
  );
}

function isSafeActorId(value: unknown): value is ActorId {
  return typeof value === 'string' && SAFE_ACTOR_REGEX.test(value);
}

function isPrefixedId(value: unknown, prefix: string): value is string {
  if (typeof value !== 'string' || !value.startsWith(prefix)) return false;
  return SAFE_ID_BODY_REGEX.test(value.slice(prefix.length));
}

function isSafeTenantId(value: unknown): value is TenantId {
  return typeof value === 'string' && SAFE_ID_BODY_REGEX.test(value);
}

function isValidNonNegativeInt(value: unknown, max = Number.MAX_SAFE_INTEGER): value is number {
  return (
    typeof value === 'number' &&
    Number.isInteger(value) &&
    Number.isFinite(value) &&
    value >= 0 &&
    value <= max
  );
}

function isValidPositiveInt(value: unknown, max = Number.MAX_SAFE_INTEGER): value is number {
  return isValidNonNegativeInt(value, max) && value >= 1;
}

function isValidActorKind(value: unknown): value is ActorKind {
  return (
    value === ActorKind.HumanUser ||
    value === ActorKind.ServiceAccount ||
    value === ActorKind.AiAgent
  );
}

function compareAscii(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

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

/** Pure Howard Hinnant civil-to-days UTC epoch seconds conversion (zero wall-clock). */
function isoUtcToEpochSeconds(value: string): number | null {
  if (!isValidIsoUtcTimestamp(value)) return null;
  const match = ISO_UTC_PARTS_REGEX.exec(value);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);

  const y = month <= 2 ? year - 1 : year;
  const era = Math.floor(y / 400);
  const yoe = y - era * 400;
  const mPrime = month + (month > 2 ? -3 : 9);
  const doy = Math.floor((153 * mPrime + 2) / 5) + day - 1;
  const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
  const days = era * 146_097 + doe - 719_468;
  return days * 86_400 + hour * 3_600 + minute * 60 + second;
}

function scanHostileInput(
  root: unknown,
  rootField: string,
  errors: P10TerritorySecurityError[],
): boolean {
  let visited = 0;
  const active = new Set<object>();

  const walk = (node: unknown, path: string, depth: number): boolean => {
    if (node === null || typeof node !== 'object') return true;
    if (depth > MAX_SCAN_DEPTH) {
      pushError(
        errors,
        P10TerritorySecurityErrorCode.HostileInput,
        path,
        `Input exceeds maximum nesting depth (${MAX_SCAN_DEPTH}).`,
      );
      return false;
    }
    if (active.has(node)) {
      pushError(
        errors,
        P10TerritorySecurityErrorCode.HostileInput,
        path,
        'Circular reference detected in input.',
      );
      return false;
    }
    visited += 1;
    if (visited > MAX_SCAN_NODES) {
      pushError(
        errors,
        P10TerritorySecurityErrorCode.LimitExceeded,
        path,
        `Input exceeds maximum node count (${MAX_SCAN_NODES}).`,
      );
      return false;
    }

    active.add(node);
    try {
      if (Array.isArray(node)) {
        for (let i = 0; i < node.length; i += 1) {
          const desc = Object.getOwnPropertyDescriptor(node, String(i));
          if (desc && (typeof desc.get === 'function' || typeof desc.set === 'function')) {
            pushError(
              errors,
              P10TerritorySecurityErrorCode.HostileInput,
              `${path}[${i}]`,
              'Accessor property rejected.',
            );
            return false;
          }
          if (!walk(node[i], `${path}[${i}]`, depth + 1)) return false;
        }
        return true;
      }

      const keys = Object.getOwnPropertyNames(node);
      for (const key of keys) {
        if (FORBIDDEN_PROTOTYPE_KEYS.has(key)) {
          pushError(
            errors,
            P10TerritorySecurityErrorCode.HostileInput,
            `${path}.${key}`,
            `Forbidden prototype key "${key}" rejected.`,
          );
          return false;
        }
        const desc = Object.getOwnPropertyDescriptor(node, key);
        if (desc && (typeof desc.get === 'function' || typeof desc.set === 'function')) {
          pushError(
            errors,
            P10TerritorySecurityErrorCode.HostileInput,
            `${path}.${key}`,
            'Accessor property rejected.',
          );
          return false;
        }
        let child: unknown;
        try {
          child = (node as Record<string, unknown>)[key];
        } catch {
          pushError(
            errors,
            P10TerritorySecurityErrorCode.HostileInput,
            `${path}.${key}`,
            'Property access threw an error.',
          );
          return false;
        }
        if (!walk(child, `${path}.${key}`, depth + 1)) return false;
      }
      return true;
    } finally {
      active.delete(node);
    }
  };

  return walk(root, rootField, 0);
}

function minPrecision(
  a: P10LocationPrecisionLevel,
  b: P10LocationPrecisionLevel,
): P10LocationPrecisionLevel {
  return PRECISION_RANK[a] <= PRECISION_RANK[b] ? a : b;
}

function computeRetentionDisposition(
  ageDays: number,
  maxRetentionDays: number,
  underLegalHold: boolean,
  hasUnresolvedReconciliation: boolean,
): P10RetentionDisposition {
  if (underLegalHold) return 'LEGAL_HOLD';
  if (ageDays < maxRetentionDays) return 'ACTIVE_RETENTION';
  if (hasUnresolvedReconciliation) return 'ARCHIVED_MINIMIZED';
  return 'ELIGIBLE_FOR_DELETION';
}

// ---------------------------------------------------------------------------
// Deterministic Non-Cryptographic Decision Fingerprint (`secf_`)
// ---------------------------------------------------------------------------

export function computeSecurityDecisionFingerprint(input: {
  readonly tenantId: string;
  readonly policyVersionId: string;
  readonly decisionDomain: P10SecurityDecisionRecord['decisionDomain'];
  readonly outcome: P10SecurityDecisionOutcome;
  readonly reasons: readonly string[];
  readonly evaluatedAtUtc: string;
  readonly actorId: string;
  readonly actorKind: ActorKind;
  readonly correlationId: string;
}): P10SecurityFingerprint {
  const canonical = [
    P10_TERRITORY_SECURITY_CONTRACT_VERSION,
    input.tenantId,
    input.policyVersionId,
    input.decisionDomain,
    input.outcome,
    [...input.reasons].sort(compareAscii).join(','),
    input.evaluatedAtUtc,
    input.actorId,
    input.actorKind,
    input.correlationId,
  ].join('|');
  return asP10SecurityFingerprint(`${P10_SECURITY_FINGERPRINT_PREFIX}${fnv1aHex64(canonical)}`);
}

// ---------------------------------------------------------------------------
// 1. Security & Privacy Policy Validation & Lifecycle Governance
// ---------------------------------------------------------------------------

export function validateSecurityPolicyRecord(
  policy: unknown,
  trustedTenantId: TenantId,
): P10TerritorySecurityResult<P10SecurityPolicyRecord> {
  const errors: P10TerritorySecurityError[] = [];
  if (!scanHostileInput(policy, 'policy', errors)) {
    return finalize(null as unknown as P10SecurityPolicyRecord, errors);
  }
  if (!isRecord(policy)) {
    pushError(
      errors,
      P10TerritorySecurityErrorCode.MalformedInput,
      'policy',
      'Security policy must be an object.',
    );
    return finalize(null as unknown as P10SecurityPolicyRecord, errors);
  }

  if (policy.contractVersion !== P10_TERRITORY_SECURITY_CONTRACT_VERSION) {
    pushError(
      errors,
      P10TerritorySecurityErrorCode.InvalidContractVersion,
      'policy.contractVersion',
      `Expected contractVersion "${P10_TERRITORY_SECURITY_CONTRACT_VERSION}".`,
    );
  }
  if (!isPrefixedId(policy.policyId, P10_SECURITY_POLICY_ID_PREFIX)) {
    pushError(
      errors,
      P10TerritorySecurityErrorCode.InvalidIdentifier,
      'policy.policyId',
      `Expected prefixed ID starting with "${P10_SECURITY_POLICY_ID_PREFIX}".`,
    );
  }
  if (!isPrefixedId(policy.policyVersionId, P10_SECURITY_POLICY_VERSION_ID_PREFIX)) {
    pushError(
      errors,
      P10TerritorySecurityErrorCode.InvalidIdentifier,
      'policy.policyVersionId',
      `Expected prefixed ID starting with "${P10_SECURITY_POLICY_VERSION_ID_PREFIX}".`,
    );
  }
  if (
    policy.supersedesPolicyVersionId !== null &&
    !isPrefixedId(policy.supersedesPolicyVersionId, P10_SECURITY_POLICY_VERSION_ID_PREFIX)
  ) {
    pushError(
      errors,
      P10TerritorySecurityErrorCode.InvalidIdentifier,
      'policy.supersedesPolicyVersionId',
      'Supersedes policy version ID must be null or start with secv_.',
    );
  }
  if (
    policy.supersedesPolicyVersionId !== null &&
    policy.supersedesPolicyVersionId === policy.policyVersionId
  ) {
    pushError(
      errors,
      P10TerritorySecurityErrorCode.HistoricalMutationForbidden,
      'policy.supersedesPolicyVersionId',
      'Policy version cannot supersede itself.',
    );
  }
  if (!isValidPositiveInt(policy.revisionNumber)) {
    pushError(
      errors,
      P10TerritorySecurityErrorCode.InvalidPolicy,
      'policy.revisionNumber',
      'revisionNumber must be a positive integer.',
    );
  } else if (policy.revisionNumber > 1 && policy.supersedesPolicyVersionId === null) {
    pushError(
      errors,
      P10TerritorySecurityErrorCode.HistoricalMutationForbidden,
      'policy.supersedesPolicyVersionId',
      'Revisions > 1 must reference supersedesPolicyVersionId.',
    );
  }
  if (policy.revisionNumber === 1 && policy.supersedesPolicyVersionId !== null) {
    pushError(
      errors,
      P10TerritorySecurityErrorCode.HistoricalMutationForbidden,
      'policy.supersedesPolicyVersionId',
      'Revision 1 cannot reference supersedesPolicyVersionId.',
    );
  }

  const tenantRes = validateP10TenantContext(
    {
      tenantId: policy.tenantId,
      isolationMode: 'strict_row_scoped',
      source: policy.tenantSource,
    },
    { requireVerifiedSource: true },
  );
  if (!tenantRes.ok) {
    for (const e of tenantRes.errors) {
      pushError(
        errors,
        P10TerritorySecurityErrorCode.FoundationValidationFailed,
        `policy.${e.path}`,
        e.message,
      );
    }
  }
  if (policy.tenantId !== trustedTenantId) {
    pushError(
      errors,
      P10TerritorySecurityErrorCode.TenantMismatch,
      'policy.tenantId',
      'Policy tenantId does not match trustedTenantId.',
    );
  }
  if (policy.tenantSource !== 'auth_token') {
    pushError(
      errors,
      P10TerritorySecurityErrorCode.UntrustedTenantSource,
      'policy.tenantSource',
      'Security policies require authenticated auth_token tenant source.',
    );
  }

  if (
    typeof policy.lifecycleStatus !== 'string' ||
    !VALID_POLICY_STATUSES.has(policy.lifecycleStatus)
  ) {
    pushError(
      errors,
      P10TerritorySecurityErrorCode.InvalidPolicy,
      'policy.lifecycleStatus',
      'Invalid security policy lifecycleStatus.',
    );
  }

  const windowRes = validateP10ValidTimeRange(policy.effectiveWindow);
  if (!windowRes.ok) {
    for (const e of windowRes.errors) {
      pushError(
        errors,
        P10TerritorySecurityErrorCode.FoundationValidationFailed,
        `policy.effectiveWindow.${e.path}`,
        e.message,
      );
    }
  }

  if (!Array.isArray(policy.allowedLocationPurposes) || policy.allowedLocationPurposes.length === 0) {
    pushError(
      errors,
      P10TerritorySecurityErrorCode.InvalidPurpose,
      'policy.allowedLocationPurposes',
      'allowedLocationPurposes must be a non-empty array.',
    );
  } else {
    const seen = new Set<string>();
    for (let i = 0; i < policy.allowedLocationPurposes.length; i += 1) {
      const p = policy.allowedLocationPurposes[i];
      if (
        typeof p !== 'string' ||
        !P10_ALLOWED_LOCATION_PURPOSES.has(p as P10LocationPurpose) ||
        P10_PROHIBITED_LOCATION_PURPOSES.has(p as P10LocationPurpose)
      ) {
        pushError(
          errors,
          P10TerritorySecurityErrorCode.InvalidPurpose,
          `policy.allowedLocationPurposes[${i}]`,
          `Purpose "${String(p)}" is prohibited or unrecognized.`,
        );
      } else if (seen.has(p)) {
        pushError(
          errors,
          P10TerritorySecurityErrorCode.InvalidPolicy,
          `policy.allowedLocationPurposes[${i}]`,
          `Duplicate location purpose "${p}".`,
        );
      } else {
        seen.add(p);
      }
    }
  }

  if (!isRecord(policy.maxLocationPrecisionByPurpose)) {
    pushError(
      errors,
      P10TerritorySecurityErrorCode.InvalidPrecision,
      'policy.maxLocationPrecisionByPurpose',
      'maxLocationPrecisionByPurpose must be an object.',
    );
  } else {
    for (const [k, v] of Object.entries(policy.maxLocationPrecisionByPurpose)) {
      if (!P10_ALLOWED_LOCATION_PURPOSES.has(k as P10LocationPurpose)) {
        pushError(
          errors,
          P10TerritorySecurityErrorCode.InvalidPurpose,
          `policy.maxLocationPrecisionByPurpose.${k}`,
          `Cannot configure precision ceiling for prohibited/unknown purpose "${k}".`,
        );
      }
      if (typeof v !== 'string' || !VALID_PRECISION_LEVELS.has(v)) {
        pushError(
          errors,
          P10TerritorySecurityErrorCode.InvalidPrecision,
          `policy.maxLocationPrecisionByPurpose.${k}`,
          `Invalid precision level "${String(v)}".`,
        );
      }
    }
  }

  if (!isRecord(policy.maxRetentionDaysByClass)) {
    pushError(
      errors,
      P10TerritorySecurityErrorCode.InvalidPolicy,
      'policy.maxRetentionDaysByClass',
      'maxRetentionDaysByClass must be an object.',
    );
  } else {
    for (const cls of SENSITIVITY_CLASSES) {
      const days = policy.maxRetentionDaysByClass[cls];
      if (!isValidPositiveInt(days, P10_SECURITY_MAX_RETENTION_DAYS)) {
        pushError(
          errors,
          P10TerritorySecurityErrorCode.InvalidPolicy,
          `policy.maxRetentionDaysByClass.${cls}`,
          `Retention days must be an integer in 1..${P10_SECURITY_MAX_RETENTION_DAYS}.`,
        );
      }
    }
  }

  if (policy.allowExactLocationForAiActors !== false) {
    pushError(
      errors,
      P10TerritorySecurityErrorCode.NonClaimBreach,
      'policy.allowExactLocationForAiActors',
      'Exact location access for AI actors must remain false.',
    );
  }
  if (!isValidNonNegativeInt(policy.maxClockSkewPastSeconds, P10_SECURITY_MAX_CLOCK_SKEW_SECONDS)) {
    pushError(
      errors,
      P10TerritorySecurityErrorCode.InvalidPolicy,
      'policy.maxClockSkewPastSeconds',
      `Must be integer 0..${P10_SECURITY_MAX_CLOCK_SKEW_SECONDS}.`,
    );
  }
  if (!isValidNonNegativeInt(policy.maxClockSkewFutureSeconds, P10_SECURITY_MAX_CLOCK_SKEW_SECONDS)) {
    pushError(
      errors,
      P10TerritorySecurityErrorCode.InvalidPolicy,
      'policy.maxClockSkewFutureSeconds',
      `Must be integer 0..${P10_SECURITY_MAX_CLOCK_SKEW_SECONDS}.`,
    );
  }
  if (!isValidPositiveInt(policy.replayWindowSeconds, P10_SECURITY_MAX_CLOCK_SKEW_SECONDS * 7)) {
    pushError(
      errors,
      P10TerritorySecurityErrorCode.InvalidPolicy,
      'policy.replayWindowSeconds',
      'replayWindowSeconds must be a bounded positive integer.',
    );
  }
  if (!isValidPositiveInt(policy.maxOfflineBatchSize, P10_SECURITY_MAX_BATCH_SIZE)) {
    pushError(
      errors,
      P10TerritorySecurityErrorCode.InvalidPolicy,
      'policy.maxOfflineBatchSize',
      `Must be integer 1..${P10_SECURITY_MAX_BATCH_SIZE}.`,
    );
  }
  if (!isValidPositiveInt(policy.maxRetryAttempts, P10_SECURITY_MAX_RETRY_ATTEMPTS)) {
    pushError(
      errors,
      P10TerritorySecurityErrorCode.InvalidPolicy,
      'policy.maxRetryAttempts',
      `Must be integer 1..${P10_SECURITY_MAX_RETRY_ATTEMPTS}.`,
    );
  }
  if (!isValidPositiveInt(policy.baseRetryBackoffMs, P10_SECURITY_MAX_BACKOFF_MS)) {
    pushError(
      errors,
      P10TerritorySecurityErrorCode.InvalidPolicy,
      'policy.baseRetryBackoffMs',
      `Must be integer 1..${P10_SECURITY_MAX_BACKOFF_MS}.`,
    );
  }
  if (
    !isValidPositiveInt(policy.maxRetryBackoffMs, P10_SECURITY_MAX_BACKOFF_MS) ||
    (isValidPositiveInt(policy.baseRetryBackoffMs) &&
      (policy.maxRetryBackoffMs as number) < (policy.baseRetryBackoffMs as number))
  ) {
    pushError(
      errors,
      P10TerritorySecurityErrorCode.InvalidPolicy,
      'policy.maxRetryBackoffMs',
      'maxRetryBackoffMs must be >= baseRetryBackoffMs and within bounds.',
    );
  }

  if (policy.changeReason !== null && !isValidText(policy.changeReason)) {
    pushError(
      errors,
      P10TerritorySecurityErrorCode.MissingChangeReason,
      'policy.changeReason',
      'changeReason must be null or valid non-empty text.',
    );
  }
  if (!isSafeActorId(policy.actorId)) {
    pushError(
      errors,
      P10TerritorySecurityErrorCode.InvalidIdentifier,
      'policy.actorId',
      'Invalid actorId format.',
    );
  }
  if (!isValidActorKind(policy.actorKind)) {
    pushError(
      errors,
      P10TerritorySecurityErrorCode.MalformedInput,
      'policy.actorKind',
      'Invalid actorKind.',
    );
  } else if (policy.actorKind === ActorKind.AiAgent) {
    pushError(
      errors,
      P10TerritorySecurityErrorCode.AiActorForbidden,
      'policy.actorKind',
      'AI agents cannot author or own security policies.',
    );
  }

  const concRes = validateP10ConcurrencyMetadata(policy.concurrency);
  if (!concRes.ok) {
    for (const e of concRes.errors) {
      pushError(
        errors,
        P10TerritorySecurityErrorCode.FoundationValidationFailed,
        `policy.concurrency.${e.path}`,
        e.message,
      );
    }
  }
  const traceRes = validateP10TraceContext(policy.trace);
  if (!traceRes.ok) {
    for (const e of traceRes.errors) {
      pushError(
        errors,
        P10TerritorySecurityErrorCode.FoundationValidationFailed,
        `policy.trace.${e.path}`,
        e.message,
      );
    }
  }

  if (policy.advisoryOnly !== true) {
    pushError(
      errors,
      P10TerritorySecurityErrorCode.NonClaimBreach,
      'policy.advisoryOnly',
      'advisoryOnly must remain true.',
    );
  }
  if (policy.mutatesOperationalRecords !== false) {
    pushError(
      errors,
      P10TerritorySecurityErrorCode.NonClaimBreach,
      'policy.mutatesOperationalRecords',
      'mutatesOperationalRecords must remain false.',
    );
  }
  if (policy.hasCanonicalP11Authorization !== false) {
    pushError(
      errors,
      P10TerritorySecurityErrorCode.NonClaimBreach,
      'policy.hasCanonicalP11Authorization',
      'hasCanonicalP11Authorization must remain false.',
    );
  }

  return finalize(policy as unknown as P10SecurityPolicyRecord, errors);
}

export function transitionSecurityPolicyLifecycle(
  policy: P10SecurityPolicyRecord,
  nextStatus: P10SecurityPolicyLifecycleStatus,
  options: {
    readonly trustedTenantId: TenantId;
    readonly actorId: ActorId;
    readonly actorKind: ActorKind;
    readonly nextPolicyVersionId: string;
    readonly updatedAtUtc: string;
    readonly changeReason: string;
  },
): P10TerritorySecurityResult<P10SecurityPolicyRecord> {
  const errors: P10TerritorySecurityError[] = [];
  const check = validateSecurityPolicyRecord(policy, options.trustedTenantId);
  if (!check.ok) return check;

  if (options.actorKind === ActorKind.AiAgent) {
    pushError(
      errors,
      P10TerritorySecurityErrorCode.AiActorForbidden,
      'options.actorKind',
      'AI agents cannot transition security policy lifecycle.',
    );
  }
  if (!isSafeActorId(options.actorId)) {
    pushError(
      errors,
      P10TerritorySecurityErrorCode.InvalidIdentifier,
      'options.actorId',
      'Invalid actorId.',
    );
  }
  if (
    !isPrefixedId(options.nextPolicyVersionId, P10_SECURITY_POLICY_VERSION_ID_PREFIX) ||
    options.nextPolicyVersionId === policy.policyVersionId
  ) {
    pushError(
      errors,
      P10TerritorySecurityErrorCode.InvalidIdentifier,
      'options.nextPolicyVersionId',
      'New distinct secv_ version ID required.',
    );
  }
  if (!isValidIsoUtcTimestamp(options.updatedAtUtc)) {
    pushError(
      errors,
      P10TerritorySecurityErrorCode.InvalidTimestamp,
      'options.updatedAtUtc',
      'Valid ISO-8601 UTC timestamp required.',
    );
  }
  if (!isValidText(options.changeReason)) {
    pushError(
      errors,
      P10TerritorySecurityErrorCode.MissingChangeReason,
      'options.changeReason',
      'Security policy transitions require a non-empty changeReason.',
    );
  }
  if (!P10_SECURITY_POLICY_TRANSITIONS[policy.lifecycleStatus].includes(nextStatus)) {
    pushError(
      errors,
      P10TerritorySecurityErrorCode.InvalidLifecycleTransition,
      'nextStatus',
      `Illegal policy transition "${policy.lifecycleStatus}" -> "${nextStatus}".`,
    );
  }

  if (errors.length > 0) {
    return finalize(null as unknown as P10SecurityPolicyRecord, errors);
  }

  const nextAggregateVersion = policy.concurrency.aggregateVersion + 1;
  return Object.freeze({
    ok: true,
    value: Object.freeze({
      ...policy,
      policyVersionId: options.nextPolicyVersionId as P10SecurityPolicyRecord['policyVersionId'],
      supersedesPolicyVersionId: policy.policyVersionId,
      revisionNumber: policy.revisionNumber + 1,
      lifecycleStatus: nextStatus,
      changeReason: options.changeReason,
      actorId: options.actorId,
      actorKind: options.actorKind,
      concurrency: Object.freeze({
        ...policy.concurrency,
        aggregateVersion: nextAggregateVersion,
        versionToken: `v${nextAggregateVersion}` as P10SecurityPolicyRecord['concurrency']['versionToken'],
        updatedAtUtc: options.updatedAtUtc as P10SecurityPolicyRecord['concurrency']['updatedAtUtc'],
        updatedByActorId: options.actorId,
        actorKind: options.actorKind,
      }),
    }),
  });
}

// ---------------------------------------------------------------------------
// 2. Tenant Isolation & Tenant-Scoped Reference Evaluation
// ---------------------------------------------------------------------------

export function evaluateTenantIsolation(
  input: P10TenantIsolationEvaluationInput,
): P10TerritorySecurityResult<P10TenantIsolationEvaluationResult> {
  const errors: P10TerritorySecurityError[] = [];
  if (!scanHostileInput(input, 'tenantIsolation', errors)) {
    return finalize(null as unknown as P10TenantIsolationEvaluationResult, errors);
  }
  if (!isRecord(input) || !isSafeTenantId(input.trustedTenantId)) {
    pushError(
      errors,
      P10TerritorySecurityErrorCode.MalformedInput,
      'tenantIsolation.trustedTenantId',
      'Valid trustedTenantId is required.',
    );
    return finalize(null as unknown as P10TenantIsolationEvaluationResult, errors);
  }
  if (
    !Array.isArray(input.referencedEntities) ||
    input.referencedEntities.length > P10_SECURITY_MAX_REFS
  ) {
    pushError(
      errors,
      P10TerritorySecurityErrorCode.LimitExceeded,
      'tenantIsolation.referencedEntities',
      `referencedEntities must be an array with <= ${P10_SECURITY_MAX_REFS} items.`,
    );
    return finalize(null as unknown as P10TenantIsolationEvaluationResult, errors);
  }

  const violations: string[] = [];

  if (input.allowImplicitFallback === true) {
    violations.push('IMPLICIT_TENANT_FALLBACK_FORBIDDEN');
  }
  if (input.contextTenantId === null || !isSafeTenantId(input.contextTenantId)) {
    violations.push('MISSING_OR_INVALID_CONTEXT_TENANT');
  } else if (input.contextTenantId !== input.trustedTenantId) {
    violations.push('CONTEXT_TENANT_MISMATCH');
  }
  if (
    input.contextTenantSource !== 'auth_token' &&
    input.contextTenantSource !== 'header_unverified'
  ) {
    violations.push('MISSING_OR_INVALID_TENANT_SOURCE');
  } else if (
    input.contextTenantSource === 'header_unverified' &&
    (input.isStateMutating || input.involvesSensitiveData)
  ) {
    violations.push('UNVERIFIED_TENANT_SOURCE_FOR_PRIVILEGED_OP');
  }

  for (let i = 0; i < input.referencedEntities.length; i += 1) {
    const ref = input.referencedEntities[i];
    const refRes = validateP10TenantScopedRef(
      ref,
      input.trustedTenantId,
      ref.entityKind,
      {
        requireVerifiedSource: input.isStateMutating || input.involvesSensitiveData,
      },
    );
    if (!refRes.ok) {
      violations.push(`REFERENCED_ENTITY_INVALID_OR_CROSS_TENANT:${i}`);
    }
  }

  const allowed = violations.length === 0;
  return Object.freeze({
    ok: true,
    value: Object.freeze({
      outcome: allowed ? 'ALLOW' : 'DENY',
      allowed,
      violations: Object.freeze(violations),
      allowsCrossTenantFallback: false as const,
    }),
  });
}

// ---------------------------------------------------------------------------
// 3. Authorization Context & Permission Boundary Evaluation (No P11 Invention)
// ---------------------------------------------------------------------------

export function evaluateAuthorizationBoundary(
  input: P10AuthorizationEvaluationInput,
): P10TerritorySecurityResult<P10AuthorizationEvaluationResult> {
  const errors: P10TerritorySecurityError[] = [];
  if (!scanHostileInput(input, 'authorization', errors)) {
    return finalize(null as unknown as P10AuthorizationEvaluationResult, errors);
  }
  if (!isRecord(input)) {
    pushError(
      errors,
      P10TerritorySecurityErrorCode.MalformedInput,
      'authorization',
      'Authorization input must be an object.',
    );
    return finalize(null as unknown as P10AuthorizationEvaluationResult, errors);
  }
  const policyRes = validateSecurityPolicyRecord(input.policy, input.trustedTenantId);
  if (!policyRes.ok) return policyRes;

  if (!isValidIsoUtcTimestamp(input.evaluatedAtUtc)) {
    pushError(
      errors,
      P10TerritorySecurityErrorCode.InvalidTimestamp,
      'authorization.evaluatedAtUtc',
      'Valid ISO-8601 UTC timestamp required.',
    );
  }
  if (
    !isRecord(input.principal) ||
    !isSafeActorId(input.principal.actorId) ||
    !isValidActorKind(input.principal.actorKind) ||
    !isSafeTenantId(input.principal.tenantId) ||
    !Array.isArray(input.principal.permissions)
  ) {
    pushError(
      errors,
      P10TerritorySecurityErrorCode.MalformedInput,
      'authorization.principal',
      'Malformed AuthPrincipal.',
    );
  }
  if (errors.length > 0) {
    return finalize(null as unknown as P10AuthorizationEvaluationResult, errors);
  }

  const reasons: string[] = [];

  if (input.claimsCanonicalP11Verification === true) {
    reasons.push('CANONICAL_P11_AUTHORIZATION_NOT_IN_REPO');
  }
  if (input.policy.lifecycleStatus !== 'ACTIVE') {
    reasons.push('SECURITY_POLICY_NOT_ACTIVE');
  }
  if (input.principal.tenantId !== input.trustedTenantId) {
    reasons.push('PRINCIPAL_TENANT_MISMATCH');
  }
  if (input.targetTenantId !== input.trustedTenantId) {
    reasons.push('TARGET_TENANT_MISMATCH');
  }
  if (
    input.tenantSource !== 'auth_token' &&
    (input.isStateMutating ||
      input.accessesSensitiveData ||
      input.modifiesSecurityPolicy ||
      input.requestsPrivacyOverride)
  ) {
    reasons.push('UNVERIFIED_TENANT_SOURCE');
  }

  const corePrefix = `${DomainId.CoreDistribution}:`;
  if (
    typeof input.requiredPermission !== 'string' ||
    !input.requiredPermission.startsWith(corePrefix)
  ) {
    reasons.push('PERMISSION_OUTSIDE_CORE_DISTRIBUTION_BOUNDARY');
  }

  if (input.principal.actorKind === ActorKind.AiAgent) {
    if (
      input.isStateMutating ||
      input.accessesSensitiveData ||
      input.modifiesSecurityPolicy ||
      input.requestsPrivacyOverride
    ) {
      reasons.push('AI_ACTOR_AUTHORITY_NONE');
    }
  }

  const guard = evaluateGovernanceGuard({
    principal: input.principal,
    targetTenantId: input.targetTenantId,
    requiredPermission: input.requiredPermission,
    isStateMutating:
      input.isStateMutating || input.modifiesSecurityPolicy || input.requestsPrivacyOverride,
  });
  if (!guard.allowed) {
    reasons.push(`RBAC_GUARD_DENIED:${guard.reason}`);
  }

  const allowed = reasons.length === 0;
  return Object.freeze({
    ok: true,
    value: Object.freeze({
      outcome: allowed ? 'ALLOW' : 'DENY',
      allowed,
      reasons: Object.freeze(reasons),
      p11CanonicalAuthorizationVerified: false as const,
      aiAuthorityLevel: AiAuthorityLevel.None,
      advisoryOnly: true as const,
    }),
  });
}

// ---------------------------------------------------------------------------
// 4. GPS / Location Privacy, Precision & Purpose Limitation
// ---------------------------------------------------------------------------

export function evaluateLocationPrivacy(
  input: P10LocationPrivacyEvaluationInput,
): P10TerritorySecurityResult<P10LocationPrivacyEvaluationResult> {
  const errors: P10TerritorySecurityError[] = [];
  if (!scanHostileInput(input, 'locationPrivacy', errors)) {
    return finalize(null as unknown as P10LocationPrivacyEvaluationResult, errors);
  }
  const policyRes = validateSecurityPolicyRecord(input.policy, input.trustedTenantId);
  if (!policyRes.ok) return policyRes;

  if (!isValidIsoUtcTimestamp(input.evaluatedAtUtc)) {
    pushError(
      errors,
      P10TerritorySecurityErrorCode.InvalidTimestamp,
      'locationPrivacy.evaluatedAtUtc',
      'Valid ISO-8601 UTC timestamp required.',
    );
  }
  if (!isValidNonNegativeInt(input.ageDays, P10_SECURITY_MAX_RETENTION_DAYS * 10)) {
    pushError(
      errors,
      P10TerritorySecurityErrorCode.MalformedInput,
      'locationPrivacy.ageDays',
      'ageDays must be a non-negative integer.',
    );
  }
  if (
    typeof input.requestedPrecision !== 'string' ||
    !VALID_PRECISION_LEVELS.has(input.requestedPrecision)
  ) {
    pushError(
      errors,
      P10TerritorySecurityErrorCode.InvalidPrecision,
      'locationPrivacy.requestedPrecision',
      'Invalid requestedPrecision.',
    );
  }
  if (errors.length > 0) {
    return finalize(null as unknown as P10LocationPrivacyEvaluationResult, errors);
  }

  const reasons: string[] = [];
  const maxDays = input.policy.maxRetentionDaysByClass.PRECISE_LOCATION;
  const retentionDisposition = computeRetentionDisposition(
    input.ageDays,
    maxDays,
    input.underLegalHold,
    false,
  );

  if (input.subjectTenantId !== input.trustedTenantId) {
    reasons.push('CROSS_TENANT_LOCATION_ACCESS_DENIED');
  }
  if (input.policy.lifecycleStatus !== 'ACTIVE') {
    reasons.push('SECURITY_POLICY_NOT_ACTIVE');
  }
  if (input.claimsVisitProofFromGpsAlone) {
    reasons.push('GPS_ALONE_NEVER_PROVES_VISIT');
  }
  if (
    P10_PROHIBITED_LOCATION_PURPOSES.has(input.purpose) ||
    !P10_ALLOWED_LOCATION_PURPOSES.has(input.purpose) ||
    !input.policy.allowedLocationPurposes.includes(input.purpose)
  ) {
    reasons.push(`LOCATION_PURPOSE_FORBIDDEN:${input.purpose}`);
  }
  if (!input.hasExplicitOperationalBasis) {
    reasons.push('MISSING_EXPLICIT_OPERATIONAL_BASIS');
  }

  if (reasons.length > 0) {
    return Object.freeze({
      ok: true,
      value: Object.freeze({
        outcome: 'DENY',
        allowed: false,
        grantedPrecision: 'SUPPRESSED',
        retentionDisposition,
        gpsAloneProvesVisit: false as const,
        reasons: Object.freeze(reasons),
        advisoryOnly: true as const,
      }),
    });
  }

  // Deterministic purpose-based precision ceiling
  const defaultCeiling: P10LocationPrecisionLevel =
    input.purpose === 'AGGREGATE_COVERAGE_ANALYTICS'
      ? 'TERRITORY_ONLY'
      : input.purpose === 'TERRITORY_BOUNDARY_AUDIT'
        ? 'ROUNDED_1KM'
        : input.purpose === 'ROUTE_DEVIATION_ANALYSIS'
          ? 'ROUNDED_100M'
          : 'EXACT_COORDINATES';

  const policyCeiling =
    input.policy.maxLocationPrecisionByPurpose[input.purpose] ?? defaultCeiling;
  let granted = minPrecision(input.requestedPrecision, minPrecision(defaultCeiling, policyCeiling));

  if (input.actorKind === ActorKind.AiAgent) {
    granted = minPrecision(granted, 'TERRITORY_ONLY');
    if (PRECISION_RANK[input.requestedPrecision] > PRECISION_RANK.TERRITORY_ONLY) {
      reasons.push('AI_ACTOR_PRECISION_CAPPED_TERRITORY_ONLY');
    }
  }

  if (retentionDisposition === 'ELIGIBLE_FOR_DELETION') {
    granted = minPrecision(granted, 'TERRITORY_ONLY');
    reasons.push('RETENTION_EXPIRED_MINIMIZED_TO_TERRITORY_ONLY');
  }

  const minimized = PRECISION_RANK[granted] < PRECISION_RANK[input.requestedPrecision];
  if (minimized && reasons.length === 0) {
    reasons.push(`PRECISION_DOWNGRADED_TO_${granted}`);
  }

  return Object.freeze({
    ok: true,
    value: Object.freeze({
      outcome: minimized ? 'ALLOW_MINIMIZED' : 'ALLOW',
      allowed: true,
      grantedPrecision: granted,
      retentionDisposition,
      gpsAloneProvesVisit: false as const,
      reasons: Object.freeze(reasons),
      advisoryOnly: true as const,
    }),
  });
}

// ---------------------------------------------------------------------------
// 5. Sensitive-Data Classification, Minimization, Retention & Deletion Policy
// ---------------------------------------------------------------------------

export function evaluateDataMinimization(
  input: P10DataMinimizationInput,
): P10TerritorySecurityResult<P10DataMinimizationResult> {
  const errors: P10TerritorySecurityError[] = [];
  if (!scanHostileInput(input, 'dataMinimization', errors)) {
    return finalize(null as unknown as P10DataMinimizationResult, errors);
  }
  const policyRes = validateSecurityPolicyRecord(input.policy, input.trustedTenantId);
  if (!policyRes.ok) return policyRes;

  if (!VALID_SENSITIVITY_CLASSES.has(input.highestSensitivity)) {
    pushError(
      errors,
      P10TerritorySecurityErrorCode.MalformedInput,
      'dataMinimization.highestSensitivity',
      'Invalid sensitivity class.',
    );
  }
  if (!isValidNonNegativeInt(input.ageDays, P10_SECURITY_MAX_RETENTION_DAYS * 10)) {
    pushError(
      errors,
      P10TerritorySecurityErrorCode.MalformedInput,
      'dataMinimization.ageDays',
      'Invalid ageDays.',
    );
  }
  if (!Array.isArray(input.fields) || input.fields.length > P10_SECURITY_MAX_FIELDS) {
    pushError(
      errors,
      P10TerritorySecurityErrorCode.LimitExceeded,
      'dataMinimization.fields',
      `fields must be an array with <= ${P10_SECURITY_MAX_FIELDS} entries.`,
    );
  }
  if (!isValidIsoUtcTimestamp(input.evaluatedAtUtc)) {
    pushError(
      errors,
      P10TerritorySecurityErrorCode.InvalidTimestamp,
      'dataMinimization.evaluatedAtUtc',
      'Valid ISO-8601 UTC timestamp required.',
    );
  }
  if (errors.length > 0) {
    return finalize(null as unknown as P10DataMinimizationResult, errors);
  }

  const reasons: string[] = [];
  const maxDays = input.policy.maxRetentionDaysByClass[input.highestSensitivity];
  const retentionDisposition = computeRetentionDisposition(
    input.ageDays,
    maxDays,
    input.underLegalHold,
    input.hasUnresolvedReconciliation,
  );

  if (input.subjectTenantId !== input.trustedTenantId) {
    return Object.freeze({
      ok: true,
      value: Object.freeze({
        outcome: 'DENY',
        allowedFields: Object.freeze([]),
        redactedFields: Object.freeze(input.fields.map((f) => f.fieldName)),
        maskedFields: Object.freeze([]),
        retentionDisposition,
        deletionPermitted: false,
        reasons: Object.freeze(['CROSS_TENANT_ACCESS_DENIED']),
        advisoryOnly: true as const,
      }),
    });
  }

  const allowedFields: string[] = [];
  const redactedFields: string[] = [];
  const maskedFields: string[] = [];
  const seenFields = new Set<string>();

  for (const field of input.fields) {
    if (!SAFE_FIELD_REGEX.test(field.fieldName) || seenFields.has(field.fieldName)) {
      redactedFields.push(field.fieldName);
      reasons.push(`FIELD_INVALID_OR_DUPLICATE:${field.fieldName}`);
      continue;
    }
    seenFields.add(field.fieldName);

    const isHighSensitivity =
      SENSITIVITY_RANK[field.sensitivity] >= SENSITIVITY_RANK.PERSONAL_IDENTIFIABLE;

    if (!field.requiredForPurpose && (field.redactWhenMinimized || isHighSensitivity)) {
      redactedFields.push(field.fieldName);
      continue;
    }
    if (
      input.actorKind === ActorKind.AiAgent &&
      SENSITIVITY_RANK[field.sensitivity] >= SENSITIVITY_RANK.PERSONAL_IDENTIFIABLE
    ) {
      redactedFields.push(field.fieldName);
      reasons.push(`AI_ACTOR_REDACTED_SENSITIVE_FIELD:${field.fieldName}`);
      continue;
    }
    if (field.maskWhenExported || (retentionDisposition === 'ARCHIVED_MINIMIZED' && isHighSensitivity)) {
      maskedFields.push(field.fieldName);
      continue;
    }
    allowedFields.push(field.fieldName);
  }

  let deletionPermitted = false;
  if (input.deletionRequested) {
    if (input.underLegalHold) {
      reasons.push('DELETION_BLOCKED_LEGAL_HOLD');
    } else if (input.hasUnresolvedReconciliation) {
      reasons.push('DELETION_BLOCKED_UNRESOLVED_RECONCILIATION');
    } else if (retentionDisposition === 'ACTIVE_RETENTION') {
      reasons.push('DELETION_DEFERRED_ACTIVE_RETENTION');
    } else {
      deletionPermitted = true;
    }
  }

  const outcome: P10SecurityDecisionOutcome =
    redactedFields.length > 0 || maskedFields.length > 0 ? 'ALLOW_MINIMIZED' : 'ALLOW';

  return Object.freeze({
    ok: true,
    value: Object.freeze({
      outcome,
      allowedFields: Object.freeze(allowedFields.sort(compareAscii)),
      redactedFields: Object.freeze(redactedFields.sort(compareAscii)),
      maskedFields: Object.freeze(maskedFields.sort(compareAscii)),
      retentionDisposition,
      deletionPermitted,
      reasons: Object.freeze(reasons),
      advisoryOnly: true as const,
    }),
  });
}

// ---------------------------------------------------------------------------
// 6. Evidence Provenance & Integrity Check (Non-Crypto vs Crypto Distinction)
// ---------------------------------------------------------------------------

export function evaluateEvidenceProvenance(
  input: P10EvidenceProvenanceInput,
): P10TerritorySecurityResult<P10EvidenceProvenanceResult> {
  const errors: P10TerritorySecurityError[] = [];
  if (!scanHostileInput(input, 'evidenceProvenance', errors)) {
    return finalize(null as unknown as P10EvidenceProvenanceResult, errors);
  }
  if (!isRecord(input) || !VALID_INTEGRATION_DOMAINS.has(input.sourceDomain)) {
    pushError(
      errors,
      P10TerritorySecurityErrorCode.MalformedInput,
      'evidenceProvenance.sourceDomain',
      'Valid integration sourceDomain is required.',
    );
  }
  if (!VALID_INTEGRITY_LEVELS.has(input.checkLevel)) {
    pushError(
      errors,
      P10TerritorySecurityErrorCode.MalformedInput,
      'evidenceProvenance.checkLevel',
      'Invalid integrity checkLevel.',
    );
  }
  if (errors.length > 0) {
    return finalize(null as unknown as P10EvidenceProvenanceResult, errors);
  }

  const issues: string[] = [];

  if (input.tenantId !== input.trustedTenantId) {
    issues.push('CROSS_TENANT_EVIDENCE_REFERENCE');
  }
  if (!isValidText(input.sourceRecordId, 160)) {
    issues.push('MISSING_SOURCE_RECORD_ID');
  }
  if (input.capturedAtUtc === null || !isValidIsoUtcTimestamp(input.capturedAtUtc)) {
    issues.push('MISSING_OR_INVALID_CAPTURED_AT_UTC');
  }
  if (input.serverReceivedAtUtc === null || !isValidIsoUtcTimestamp(input.serverReceivedAtUtc)) {
    issues.push('MISSING_OR_INVALID_SERVER_RECEIVED_AT_UTC');
  }
  if (input.claimsCryptographicProof) {
    issues.push('CRYPTOGRAPHIC_VERIFICATION_NOT_IMPLEMENTED_IN_CONTRACT_LAYER');
  }
  if (input.claimsDurableTamperProofLog) {
    issues.push('DURABLE_IMMUTABLE_AUDIT_LOG_NOT_IMPLEMENTED_IN_CONTRACT_LAYER');
  }
  if (input.claimsVisitProofFromGpsAlone) {
    issues.push('GPS_ALONE_NEVER_PROVES_VISIT');
  }

  if (
    input.checkLevel === 'NON_CRYPTO_FINGERPRINT_FNV1A64' &&
    (input.expectedFingerprint === null || input.actualFingerprint === null)
  ) {
    issues.push('MISSING_FINGERPRINT_FOR_COMPARISON');
  }

  if (
    input.expectedFingerprint !== null &&
    input.actualFingerprint !== null &&
    input.expectedFingerprint !== input.actualFingerprint
  ) {
    issues.push('FINGERPRINT_MISMATCH_TAMPER_SUSPECTED');
    return Object.freeze({
      ok: true,
      value: Object.freeze({
        integrityOutcome: 'TAMPER_SUSPECTED',
        accepted: false,
        isCryptographicallyVerified: false as const,
        isTamperProof: false as const,
        hasDurableImmutableAuditLog: false as const,
        gpsAloneProvesVisit: false as const,
        clientEvidenceIsSelfAuthoritative: false as const,
        issues: Object.freeze(issues),
      }),
    });
  }

  if (issues.length > 0) {
    const isExternalUnverified =
      input.checkLevel === 'EXTERNAL_CRYPTO_DIGEST_DECLARED_UNVERIFIED' &&
      input.declaredExternalDigest !== null &&
      issues.every((x) => x === 'CRYPTOGRAPHIC_VERIFICATION_NOT_IMPLEMENTED_IN_CONTRACT_LAYER');
    return Object.freeze({
      ok: true,
      value: Object.freeze({
        integrityOutcome: isExternalUnverified
          ? 'EXTERNAL_DIGEST_UNVERIFIED'
          : 'PROVENANCE_INCOMPLETE',
        accepted: false,
        isCryptographicallyVerified: false as const,
        isTamperProof: false as const,
        hasDurableImmutableAuditLog: false as const,
        gpsAloneProvesVisit: false as const,
        clientEvidenceIsSelfAuthoritative: false as const,
        issues: Object.freeze(issues),
      }),
    });
  }

  const outcome =
    input.checkLevel === 'EXTERNAL_CRYPTO_DIGEST_DECLARED_UNVERIFIED'
      ? 'EXTERNAL_DIGEST_UNVERIFIED'
      : input.checkLevel === 'NON_CRYPTO_FINGERPRINT_FNV1A64'
        ? 'FINGERPRINT_MATCHED_NON_CRYPTO'
        : 'STRUCTURALLY_CONSISTENT';

  return Object.freeze({
    ok: true,
    value: Object.freeze({
      integrityOutcome: outcome,
      accepted: outcome !== 'EXTERNAL_DIGEST_UNVERIFIED',
      isCryptographicallyVerified: false as const,
      isTamperProof: false as const,
      hasDurableImmutableAuditLog: false as const,
      gpsAloneProvesVisit: false as const,
      clientEvidenceIsSelfAuthoritative: false as const,
      issues: Object.freeze(
        outcome === 'EXTERNAL_DIGEST_UNVERIFIED'
          ? ['EXTERNAL_CRYPTO_DIGEST_UNVERIFIED_OFFLINE']
          : [],
      ),
    }),
  });
}

// ---------------------------------------------------------------------------
// 7. Idempotency, Replay Detection & Duplicate-Event Handling
// ---------------------------------------------------------------------------

export function evaluateReplayAndIdempotency(
  input: P10ReplayCheckInput,
): P10TerritorySecurityResult<P10ReplayCheckResult> {
  const errors: P10TerritorySecurityError[] = [];
  if (!scanHostileInput(input, 'replayCheck', errors)) {
    return finalize(null as unknown as P10ReplayCheckResult, errors);
  }
  const policyRes = validateSecurityPolicyRecord(input.policy, input.trustedTenantId);
  if (!policyRes.ok) return policyRes;

  if (!isValidText(input.eventId, 160) || !isValidText(input.idempotencyKey, 160)) {
    pushError(
      errors,
      P10TerritorySecurityErrorCode.InvalidIdentifier,
      'replayCheck',
      'Valid eventId and idempotencyKey are required.',
    );
  }
  if (!isValidText(input.payloadFingerprint, 160)) {
    pushError(
      errors,
      P10TerritorySecurityErrorCode.InvalidFingerprint,
      'replayCheck.payloadFingerprint',
      'Valid payloadFingerprint is required.',
    );
  }
  if (
    !Array.isArray(input.seenEvents) ||
    input.seenEvents.length > P10_SECURITY_MAX_SEEN_EVENTS
  ) {
    pushError(
      errors,
      P10TerritorySecurityErrorCode.LimitExceeded,
      'replayCheck.seenEvents',
      `seenEvents must be an array with <= ${P10_SECURITY_MAX_SEEN_EVENTS} items.`,
    );
  }
  const clientEpoch = isoUtcToEpochSeconds(input.clientCapturedAtUtc);
  const serverEpoch = isoUtcToEpochSeconds(input.serverReceivedAtUtc);
  if (clientEpoch === null || serverEpoch === null) {
    pushError(
      errors,
      P10TerritorySecurityErrorCode.InvalidTimestamp,
      'replayCheck',
      'Valid ISO-8601 UTC timestamps required for clientCapturedAtUtc and serverReceivedAtUtc.',
    );
  }
  if (errors.length > 0 || clientEpoch === null || serverEpoch === null) {
    return finalize(null as unknown as P10ReplayCheckResult, errors);
  }

  const skewSeconds = clientEpoch - serverEpoch;

  if (input.tenantId !== input.trustedTenantId) {
    return Object.freeze({
      ok: true,
      value: Object.freeze({
        outcome: 'TENANT_ISOLATION_VIOLATION',
        shouldProcess: false,
        matchedEventId: null,
        skewSeconds,
        reasons: Object.freeze(['EVENT_TENANT_MISMATCH']),
      }),
    });
  }

  if (skewSeconds > input.policy.maxClockSkewFutureSeconds) {
    return Object.freeze({
      ok: true,
      value: Object.freeze({
        outcome: 'CLOCK_SKEW_REJECTED',
        shouldProcess: false,
        matchedEventId: null,
        skewSeconds,
        reasons: Object.freeze([
          `CLIENT_TIMESTAMP_TOO_FAR_IN_FUTURE:${skewSeconds}s>${input.policy.maxClockSkewFutureSeconds}s`,
        ]),
      }),
    });
  }
  if (-skewSeconds > input.policy.maxClockSkewPastSeconds) {
    return Object.freeze({
      ok: true,
      value: Object.freeze({
        outcome: 'CLOCK_SKEW_REJECTED',
        shouldProcess: false,
        matchedEventId: null,
        skewSeconds,
        reasons: Object.freeze([
          `CLIENT_TIMESTAMP_TOO_STALE:${-skewSeconds}s>${input.policy.maxClockSkewPastSeconds}s`,
        ]),
      }),
    });
  }

  // Only inspect seen events belonging to the SAME trusted tenant (no cross-tenant leakage)
  for (const seen of input.seenEvents) {
    if (seen.tenantId !== input.trustedTenantId) {
      continue;
    }
    const seenEpoch = isoUtcToEpochSeconds(seen.serverReceivedAtUtc);
    const inReplayWindow =
      seenEpoch === null || Math.abs(serverEpoch - seenEpoch) <= input.policy.replayWindowSeconds;

    if (seen.idempotencyKey === input.idempotencyKey) {
      if (seen.payloadFingerprint === input.payloadFingerprint) {
        return Object.freeze({
          ok: true,
          value: Object.freeze({
            outcome: 'DUPLICATE_IDEMPOTENT_NOOP',
            shouldProcess: false,
            matchedEventId: seen.eventId,
            skewSeconds,
            reasons: Object.freeze(['IDEMPOTENT_DUPLICATE_MATCHED']),
          }),
        });
      }
      return Object.freeze({
        ok: true,
        value: Object.freeze({
          outcome: 'IDEMPOTENCY_KEY_CONFLICT',
          shouldProcess: false,
          matchedEventId: seen.eventId,
          skewSeconds,
          reasons: Object.freeze(['IDEMPOTENCY_KEY_REUSED_WITH_DIFFERENT_PAYLOAD']),
        }),
      });
    }

    if (
      inReplayWindow &&
      (seen.eventId === input.eventId ||
        (input.nonce !== null && seen.nonce !== null && seen.nonce === input.nonce))
    ) {
      return Object.freeze({
        ok: true,
        value: Object.freeze({
          outcome: 'REPLAY_REJECTED',
          shouldProcess: false,
          matchedEventId: seen.eventId,
          skewSeconds,
          reasons: Object.freeze([
            seen.eventId === input.eventId ? 'DUPLICATE_EVENT_ID_IN_WINDOW' : 'REUSED_NONCE_IN_WINDOW',
          ]),
        }),
      });
    }
  }

  return Object.freeze({
    ok: true,
    value: Object.freeze({
      outcome: 'ACCEPTED_FIRST_SEEN',
      shouldProcess: true,
      matchedEventId: null,
      skewSeconds,
      reasons: Object.freeze([]),
    }),
  });
}

// ---------------------------------------------------------------------------
// 8. Optimistic Concurrency & Stale-Write Classification
// ---------------------------------------------------------------------------

export function evaluateOptimisticConcurrency(
  input: P10ConcurrencyCheckInput,
): P10TerritorySecurityResult<P10ConcurrencyCheckResult> {
  const errors: P10TerritorySecurityError[] = [];
  if (!scanHostileInput(input, 'concurrencyCheck', errors)) {
    return finalize(null as unknown as P10ConcurrencyCheckResult, errors);
  }
  const metaRes = validateP10ConcurrencyMetadata(input.currentMetadata);
  if (!metaRes.ok) {
    for (const e of metaRes.errors) {
      pushError(
        errors,
        P10TerritorySecurityErrorCode.FoundationValidationFailed,
        `concurrencyCheck.currentMetadata.${e.path}`,
        e.message,
      );
    }
  }
  if (!isValidPositiveInt(input.expectedAggregateVersion) || !isValidPositiveInt(input.currentAggregateVersion)) {
    pushError(
      errors,
      P10TerritorySecurityErrorCode.MalformedInput,
      'concurrencyCheck',
      'expectedAggregateVersion and currentAggregateVersion must be positive integers.',
    );
  }
  if (errors.length > 0) {
    return finalize(null as unknown as P10ConcurrencyCheckResult, errors);
  }

  if (input.recordTenantId !== input.trustedTenantId) {
    return Object.freeze({
      ok: true,
      value: Object.freeze({
        outcome: 'TENANT_ISOLATION_VIOLATION',
        accepted: false,
        requiresReload: false,
        reasons: Object.freeze(['RECORD_TENANT_MISMATCH']),
      }),
    });
  }
  if (input.currentRecordIsTerminalOrSuperseded) {
    return Object.freeze({
      ok: true,
      value: Object.freeze({
        outcome: 'HISTORICAL_REVISION_IMMUTABLE',
        accepted: false,
        requiresReload: true,
        reasons: Object.freeze(['TERMINAL_OR_SUPERSEDED_RECORD_CANNOT_BE_MUTATED']),
      }),
    });
  }
  if (input.expectedAggregateVersion < input.currentAggregateVersion) {
    return Object.freeze({
      ok: true,
      value: Object.freeze({
        outcome: 'STALE_VERSION_CONFLICT',
        accepted: false,
        requiresReload: true,
        reasons: Object.freeze([
          `STALE_WRITE:${input.expectedAggregateVersion}<${input.currentAggregateVersion}`,
        ]),
      }),
    });
  }
  if (input.expectedAggregateVersion > input.currentAggregateVersion) {
    return Object.freeze({
      ok: true,
      value: Object.freeze({
        outcome: 'CONCURRENT_DIVERGENCE',
        accepted: false,
        requiresReload: true,
        reasons: Object.freeze([
          `FUTURE_VERSION_DIVERGENCE:${input.expectedAggregateVersion}>${input.currentAggregateVersion}`,
        ]),
      }),
    });
  }
  if (input.expectedVersionToken !== input.currentVersionToken) {
    return Object.freeze({
      ok: true,
      value: Object.freeze({
        outcome: 'VERSION_TOKEN_MISMATCH',
        accepted: false,
        requiresReload: true,
        reasons: Object.freeze(['VERSION_TOKEN_MISMATCH_AT_SAME_AGGREGATE_VERSION']),
      }),
    });
  }

  return Object.freeze({
    ok: true,
    value: Object.freeze({
      outcome: 'ACCEPTED_CURRENT',
      accepted: true,
      requiresReload: false,
      reasons: Object.freeze([]),
    }),
  });
}

// ---------------------------------------------------------------------------
// 9. Offline Synchronization Trust Boundary Validation
// ---------------------------------------------------------------------------

export function evaluateOfflineTrustBoundary(
  input: P10OfflineTrustEvaluationInput,
): P10TerritorySecurityResult<P10OfflineTrustEvaluationResult> {
  const errors: P10TerritorySecurityError[] = [];
  if (!scanHostileInput(input, 'offlineTrust', errors)) {
    return finalize(null as unknown as P10OfflineTrustEvaluationResult, errors);
  }
  const policyRes = validateSecurityPolicyRecord(input.policy, input.trustedTenantId);
  if (!policyRes.ok) return policyRes;

  const violations: string[] = [];

  if (input.envelopeTenantId !== input.trustedTenantId) {
    violations.push('ENVELOPE_TENANT_MISMATCH');
  }
  if (input.tenantSource !== 'auth_token') {
    violations.push('OFFLINE_SYNC_REQUIRES_AUTHENTICATED_TENANT_SOURCE');
  }
  if (!isValidText(input.deviceId, 128)) {
    violations.push('MISSING_OR_INVALID_DEVICE_ID');
  }
  if (!isValidPositiveInt(input.batchEventCount, input.policy.maxOfflineBatchSize)) {
    violations.push(`BATCH_SIZE_EXCEEDS_POLICY_MAX:${input.policy.maxOfflineBatchSize}`);
  }
  if (!isValidNonNegativeInt(input.sequenceNumber)) {
    violations.push('INVALID_NEGATIVE_OR_NON_INT_SEQUENCE_NUMBER');
  }
  if (!isValidText(input.payloadFingerprint, 160)) {
    violations.push('MISSING_OR_INVALID_PAYLOAD_FINGERPRINT');
  }
  if (input.clientClaimsServerVerified) {
    violations.push('CLIENT_CANNOT_SELF_ASSERT_SERVER_VERIFICATION');
  }
  if (input.clientClaimsVisitVerified) {
    violations.push('CLIENT_CANNOT_SELF_ASSERT_VISIT_VERIFICATION');
  }
  if (input.clientClaimsRoleOverride) {
    violations.push('CLIENT_ROLE_OVERRIDE_FORBIDDEN');
  }
  if (input.clientRequestsTenantBypass) {
    violations.push('CLIENT_TENANT_BYPASS_FORBIDDEN');
  }

  let skewSeconds: number | null = null;
  const clientEpoch = isoUtcToEpochSeconds(input.clientCapturedAtUtc);
  const serverEpoch =
    input.serverReceivedAtUtc === null
      ? null
      : isoUtcToEpochSeconds(input.serverReceivedAtUtc);

  if (clientEpoch === null) {
    violations.push('INVALID_CLIENT_CAPTURED_AT_UTC');
  }
  if (serverEpoch === null) {
    violations.push('MISSING_AUTHORITATIVE_SERVER_RECEIVED_AT_UTC');
  } else if (clientEpoch !== null) {
    skewSeconds = clientEpoch - serverEpoch;
    if (skewSeconds > input.policy.maxClockSkewFutureSeconds) {
      violations.push('CLIENT_CLOCK_TOO_FAR_IN_FUTURE');
    }
    if (-skewSeconds > input.policy.maxClockSkewPastSeconds) {
      violations.push('CLIENT_EVENT_EXCEEDS_PAST_SKEW_LIMIT');
    }
  }

  const accepted = violations.length === 0;
  return Object.freeze({
    ok: true,
    value: Object.freeze({
      outcome: accepted ? 'ALLOW_MINIMIZED' : 'DENY',
      acceptedForQuarantinedIngestion: accepted,
      clientEvidenceIsSelfAuthoritative: false as const,
      gpsAloneProvesVisit: false as const,
      skewSeconds,
      violations: Object.freeze(violations),
    }),
  });
}

// ---------------------------------------------------------------------------
// 10. Operational Failure Classification, Retryability & Reconciliation
// ---------------------------------------------------------------------------

export function evaluateOperationalFailure(
  input: P10OperationalFailureInput,
): P10TerritorySecurityResult<P10OperationalFailureResult> {
  const errors: P10TerritorySecurityError[] = [];
  if (!scanHostileInput(input, 'operationalFailure', errors)) {
    return finalize(null as unknown as P10OperationalFailureResult, errors);
  }
  const policyRes = validateSecurityPolicyRecord(input.policy, input.trustedTenantId);
  if (!policyRes.ok) return policyRes;

  if (!isPrefixedId(input.caseId, P10_RESILIENCE_CASE_ID_PREFIX)) {
    pushError(
      errors,
      P10TerritorySecurityErrorCode.InvalidIdentifier,
      'operationalFailure.caseId',
      `Expected prefixed ID starting with "${P10_RESILIENCE_CASE_ID_PREFIX}".`,
    );
  }
  if (input.tenantId !== input.trustedTenantId) {
    pushError(
      errors,
      P10TerritorySecurityErrorCode.TenantMismatch,
      'operationalFailure.tenantId',
      'Failure record tenant mismatch.',
    );
  }
  if (!VALID_FAILURE_CATEGORIES.has(input.category)) {
    pushError(
      errors,
      P10TerritorySecurityErrorCode.MalformedInput,
      'operationalFailure.category',
      'Unknown operational failure category.',
    );
  }
  if (!isValidNonNegativeInt(input.attemptCount, P10_SECURITY_MAX_RETRY_ATTEMPTS * 5)) {
    pushError(
      errors,
      P10TerritorySecurityErrorCode.MalformedInput,
      'operationalFailure.attemptCount',
      'Invalid attemptCount.',
    );
  }
  if (!VALID_INTEGRATION_DOMAINS.has(input.sourceDomain)) {
    pushError(
      errors,
      P10TerritorySecurityErrorCode.MalformedInput,
      'operationalFailure.sourceDomain',
      'Invalid sourceDomain.',
    );
  }
  if (!isValidText(input.errorSummary)) {
    pushError(
      errors,
      P10TerritorySecurityErrorCode.MalformedInput,
      'operationalFailure.errorSummary',
      'errorSummary must be valid non-empty text.',
    );
  }
  const traceRes = validateP10TraceContext(input.trace);
  if (!traceRes.ok) {
    for (const e of traceRes.errors) {
      pushError(
        errors,
        P10TerritorySecurityErrorCode.FoundationValidationFailed,
        `operationalFailure.trace.${e.path}`,
        e.message,
      );
    }
  }
  if (errors.length > 0) {
    return finalize(null as unknown as P10OperationalFailureResult, errors);
  }

  const remaining = Math.max(0, input.policy.maxRetryAttempts - input.attemptCount);
  const exponent = Math.min(input.attemptCount, 12);
  const rawBackoff = input.policy.baseRetryBackoffMs * 2 ** exponent;
  const cappedBackoff = Math.min(rawBackoff, input.policy.maxRetryBackoffMs);

  let retryable = false;
  let recoveryAction: P10RecoveryAction = 'REJECT_NO_RETRY';
  let recommendedBackoffMs = 0;
  let requiresManualReconciliation = false;
  let requiresSecurityReview = false;
  let deadLetterRecommended = false;
  let preservesEventForReplay = false;
  const reasons: string[] = [];

  switch (input.category) {
    case 'TRANSIENT_INFRASTRUCTURE':
    case 'RATE_LIMIT_THROTTLED':
      if (remaining > 0) {
        retryable = true;
        recoveryAction = 'RETRY_WITH_BACKOFF';
        recommendedBackoffMs =
          input.category === 'RATE_LIMIT_THROTTLED'
            ? Math.min(cappedBackoff * 2, input.policy.maxRetryBackoffMs)
            : cappedBackoff;
        preservesEventForReplay = true;
      } else {
        recoveryAction = 'DEAD_LETTER_AND_ALERT';
        deadLetterRecommended = true;
        preservesEventForReplay = true;
        requiresManualReconciliation = true;
        reasons.push('RETRY_BUDGET_EXHAUSTED');
      }
      break;
    case 'OPTIMISTIC_CONCURRENCY_CONFLICT':
      recoveryAction = 'RELOAD_AND_RECONCILE';
      requiresManualReconciliation = true;
      preservesEventForReplay = true;
      reasons.push('CONCURRENT_WRITE_REQUIRES_FRESH_STATE_RELOAD');
      break;
    case 'PARTIAL_CROSS_DOMAIN_DIVERGENCE':
      recoveryAction = 'MANUAL_RECONCILIATION';
      requiresManualReconciliation = true;
      preservesEventForReplay = true;
      reasons.push('CROSS_DOMAIN_PARTIAL_FAILURE_REQUIRES_RECONCILIATION');
      break;
    case 'INTEGRITY_TAMPER_SUSPECTED':
      recoveryAction = 'ESCALATE_SECURITY_REVIEW';
      requiresSecurityReview = true;
      requiresManualReconciliation = true;
      deadLetterRecommended = true;
      preservesEventForReplay = true;
      reasons.push('NEVER_AUTO_RETRY_SUSPECTED_TAMPER');
      break;
    case 'AUTH_OR_TENANT_DENIAL':
      recoveryAction = 'ESCALATE_SECURITY_REVIEW';
      requiresSecurityReview = true;
      reasons.push('NEVER_AUTO_RETRY_AUTH_OR_TENANT_DENIAL');
      break;
    case 'REPLAY_OR_DUPLICATE_CONFLICT':
      recoveryAction = 'REJECT_NO_RETRY';
      preservesEventForReplay = true;
      requiresManualReconciliation = true;
      reasons.push('DUPLICATE_OR_IDEMPOTENCY_CONFLICT_PRESERVED_FOR_AUDIT');
      break;
    case 'VALIDATION_CONTRACT_FAILURE':
    case 'UNRECOVERABLE_POLICY_VIOLATION':
      recoveryAction = 'REJECT_NO_RETRY';
      deadLetterRecommended = true;
      reasons.push('TERMINAL_CONTRACT_OR_POLICY_VIOLATION');
      break;
  }

  return Object.freeze({
    ok: true,
    value: Object.freeze({
      caseId: input.caseId,
      category: input.category,
      retryable,
      recoveryAction,
      recommendedBackoffMs,
      attemptsRemaining: remaining,
      requiresManualReconciliation,
      requiresSecurityReview,
      deadLetterRecommended,
      preservesEventForReplay,
      advisoryOnly: true as const,
      reasons: Object.freeze(reasons),
    }),
  });
}

// ---------------------------------------------------------------------------
// 11. Immutable Security Decision Record Validation & Fingerprint Check
// ---------------------------------------------------------------------------

export function validateSecurityDecisionRecord(
  record: unknown,
  trustedTenantId: TenantId,
): P10TerritorySecurityResult<P10SecurityDecisionRecord> {
  const errors: P10TerritorySecurityError[] = [];
  if (!scanHostileInput(record, 'decision', errors)) {
    return finalize(null as unknown as P10SecurityDecisionRecord, errors);
  }
  if (!isRecord(record)) {
    pushError(
      errors,
      P10TerritorySecurityErrorCode.MalformedInput,
      'decision',
      'Decision record must be an object.',
    );
    return finalize(null as unknown as P10SecurityDecisionRecord, errors);
  }

  if (record.contractVersion !== P10_TERRITORY_SECURITY_CONTRACT_VERSION) {
    pushError(
      errors,
      P10TerritorySecurityErrorCode.InvalidContractVersion,
      'decision.contractVersion',
      `Expected "${P10_TERRITORY_SECURITY_CONTRACT_VERSION}".`,
    );
  }
  if (!isPrefixedId(record.decisionId, P10_SECURITY_DECISION_ID_PREFIX)) {
    pushError(
      errors,
      P10TerritorySecurityErrorCode.InvalidIdentifier,
      'decision.decisionId',
      `Expected prefixed ID starting with "${P10_SECURITY_DECISION_ID_PREFIX}".`,
    );
  }
  if (
    record.supersedesDecisionId !== null &&
    (!isPrefixedId(record.supersedesDecisionId, P10_SECURITY_DECISION_ID_PREFIX) ||
      record.supersedesDecisionId === record.decisionId)
  ) {
    pushError(
      errors,
      P10TerritorySecurityErrorCode.HistoricalMutationForbidden,
      'decision.supersedesDecisionId',
      'Invalid supersedesDecisionId.',
    );
  }
  if (!isValidPositiveInt(record.revisionNumber)) {
    pushError(
      errors,
      P10TerritorySecurityErrorCode.MalformedInput,
      'decision.revisionNumber',
      'revisionNumber must be a positive integer.',
    );
  }
  if (record.tenantId !== trustedTenantId) {
    pushError(
      errors,
      P10TerritorySecurityErrorCode.TenantMismatch,
      'decision.tenantId',
      'Decision tenantId does not match trustedTenantId.',
    );
  }
  if (record.tenantSource !== 'auth_token' && record.tenantSource !== 'header_unverified') {
    pushError(
      errors,
      P10TerritorySecurityErrorCode.UntrustedTenantSource,
      'decision.tenantSource',
      'Invalid tenantSource.',
    );
  }
  if (!isPrefixedId(record.policyId, P10_SECURITY_POLICY_ID_PREFIX)) {
    pushError(
      errors,
      P10TerritorySecurityErrorCode.InvalidIdentifier,
      'decision.policyId',
      'Invalid policyId.',
    );
  }
  if (!isPrefixedId(record.policyVersionId, P10_SECURITY_POLICY_VERSION_ID_PREFIX)) {
    pushError(
      errors,
      P10TerritorySecurityErrorCode.InvalidIdentifier,
      'decision.policyVersionId',
      'Invalid policyVersionId.',
    );
  }
  if (typeof record.decisionDomain !== 'string' || !VALID_DECISION_DOMAINS.has(record.decisionDomain)) {
    pushError(
      errors,
      P10TerritorySecurityErrorCode.MalformedInput,
      'decision.decisionDomain',
      'Invalid decisionDomain.',
    );
  }
  if (typeof record.outcome !== 'string' || !VALID_DECISION_OUTCOMES.has(record.outcome)) {
    pushError(
      errors,
      P10TerritorySecurityErrorCode.MalformedInput,
      'decision.outcome',
      'Invalid outcome.',
    );
  }
  if (!Array.isArray(record.reasons)) {
    pushError(
      errors,
      P10TerritorySecurityErrorCode.MalformedInput,
      'decision.reasons',
      'reasons must be an array.',
    );
  }
  if (!isValidIsoUtcTimestamp(record.evaluatedAtUtc)) {
    pushError(
      errors,
      P10TerritorySecurityErrorCode.InvalidTimestamp,
      'decision.evaluatedAtUtc',
      'Invalid evaluatedAtUtc.',
    );
  }
  if (!isSafeActorId(record.actorId)) {
    pushError(
      errors,
      P10TerritorySecurityErrorCode.InvalidIdentifier,
      'decision.actorId',
      'Invalid actorId.',
    );
  }
  if (!isValidActorKind(record.actorKind)) {
    pushError(
      errors,
      P10TerritorySecurityErrorCode.MalformedInput,
      'decision.actorKind',
      'Invalid actorKind.',
    );
  }
  const traceRes = validateP10TraceContext(record.trace);
  if (!traceRes.ok) {
    for (const e of traceRes.errors) {
      pushError(
        errors,
        P10TerritorySecurityErrorCode.FoundationValidationFailed,
        `decision.trace.${e.path}`,
        e.message,
      );
    }
  }
  if (record.isCryptographicallyVerified !== false) {
    pushError(
      errors,
      P10TerritorySecurityErrorCode.NonClaimBreach,
      'decision.isCryptographicallyVerified',
      'isCryptographicallyVerified must remain false.',
    );
  }
  if (record.isDurableAuditLog !== false) {
    pushError(
      errors,
      P10TerritorySecurityErrorCode.NonClaimBreach,
      'decision.isDurableAuditLog',
      'isDurableAuditLog must remain false.',
    );
  }
  if (record.p11CanonicalAuthorizationVerified !== false) {
    pushError(
      errors,
      P10TerritorySecurityErrorCode.NonClaimBreach,
      'decision.p11CanonicalAuthorizationVerified',
      'p11CanonicalAuthorizationVerified must remain false.',
    );
  }
  if (record.advisoryOnly !== true) {
    pushError(
      errors,
      P10TerritorySecurityErrorCode.NonClaimBreach,
      'decision.advisoryOnly',
      'advisoryOnly must remain true.',
    );
  }
  if (record.mutatesOperationalRecords !== false) {
    pushError(
      errors,
      P10TerritorySecurityErrorCode.NonClaimBreach,
      'decision.mutatesOperationalRecords',
      'mutatesOperationalRecords must remain false.',
    );
  }
  if (record.preservesDecisionHistory !== true) {
    pushError(
      errors,
      P10TerritorySecurityErrorCode.NonClaimBreach,
      'decision.preservesDecisionHistory',
      'preservesDecisionHistory must remain true.',
    );
  }

  if (
    typeof record.decisionFingerprint !== 'string' ||
    !SECF_REGEX.test(record.decisionFingerprint)
  ) {
    pushError(
      errors,
      P10TerritorySecurityErrorCode.InvalidFingerprint,
      'decision.decisionFingerprint',
      'Expected secf_<16-hex> fingerprint.',
    );
  } else if (errors.length === 0) {
    const expected = computeSecurityDecisionFingerprint({
      tenantId: record.tenantId as string,
      policyVersionId: record.policyVersionId as string,
      decisionDomain: record.decisionDomain as P10SecurityDecisionRecord['decisionDomain'],
      outcome: record.outcome as P10SecurityDecisionOutcome,
      reasons: record.reasons as string[],
      evaluatedAtUtc: record.evaluatedAtUtc as string,
      actorId: record.actorId as string,
      actorKind: record.actorKind as ActorKind,
      correlationId: (record.trace as { correlationId: string }).correlationId,
    });
    if (record.decisionFingerprint !== expected) {
      pushError(
        errors,
        P10TerritorySecurityErrorCode.FingerprintMismatch,
        'decision.decisionFingerprint',
        'Decision fingerprint does not match recomputed deterministic fingerprint.',
      );
    }
  }

  return finalize(record as unknown as P10SecurityDecisionRecord, errors);
}
