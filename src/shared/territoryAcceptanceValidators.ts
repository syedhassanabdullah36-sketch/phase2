/**
 * P10.23 — Pure, Deterministic Adversarial Testing & Final Acceptance
 * Validators & Evaluators (`p10.23.v1`).
 *
 * DB-agnostic, isomorphic, non-mutating, zero wall-clock, zero random,
 * zero float string parsing, zero storage I/O, zero network, zero AI authority.
 * Deep-import only; `src/shared/index.ts` is intentionally NOT modified.
 */

import { AiAuthorityLevel, DomainId } from './constants.ts';
import { DELIVERY_LOCK_SUB_TIER } from './deliveryContracts.ts';
import { validateP10TraceContext } from './fieldSalesFoundationValidators.ts';
import { FORBIDDEN_PROTOTYPE_KEYS } from './inventoryEvidenceContracts.ts';
import { ActorKind, type ActorId, type TenantId } from './security.ts';
import {
  P10_ACCEPTANCE_FINGERPRINT_PREFIX,
  P10_ACCEPTANCE_MAX_SCENARIOS,
  P10_ACCEPTANCE_MAX_TEXT_LENGTH,
  P10_ACCEPTANCE_PACKAGE_COUNT,
  P10_ACCEPTANCE_RUN_ID_PREFIX,
  P10_ACCEPTANCE_SCENARIO_ID_PREFIX,
  P10_EXPECTED_UPSTREAM_VERSIONS,
  P10_MANDATORY_ACCEPTANCE_INVARIANTS,
  P10_TERRITORY_ACCEPTANCE_CONTRACT_VERSION,
  P10_UPSTREAM_NON_CLAIMS_REGISTRY,
  P10TerritoryAcceptanceErrorCode,
  asP10AcceptanceFingerprint,
  type P10AcceptanceFingerprint,
  type P10AcceptanceInvariantCheck,
  type P10AcceptanceInvariantKey,
  type P10AcceptanceNonClaimsAuditResult,
  type P10AcceptancePackageCode,
  type P10AcceptanceRunInput,
  type P10AcceptanceRunRecord,
  type P10AcceptanceScenarioResult,
  type P10AcceptanceVerdict,
  type P10AcceptanceVersionAuditResult,
  type P10PackageInventoryEntry,
  type P10TerritoryAcceptanceError,
  type P10TerritoryAcceptanceResult,
} from './territoryAcceptanceContracts.ts';
import { isValidIsoUtcTimestamp } from './vanSalesValidators.ts';

const MAX_SCAN_DEPTH = 16;
const MAX_SCAN_NODES = 24_000;
const CONTROL_CHAR_REGEX = /[\u0000-\u001f\u007f]/;
const SAFE_ID_BODY_REGEX = /^[A-Za-z0-9._-]{3,120}$/;
const SAFE_ACTOR_REGEX = /^[A-Za-z0-9._:-]{3,128}$/;
const ACCF_REGEX = /^accf_[a-f0-9]{16}$/;

const VALID_MATURITY_VALUES: ReadonlySet<string> = new Set([
  'CONTRACTS ONLY',
  'PURE LOGIC VERIFIED',
  'OPERATIONAL IMPLEMENTATION NOT ESTABLISHED',
]);

const EXPECTED_PACKAGE_CODES: readonly P10AcceptancePackageCode[] = Object.freeze([
  'P10.01',
  'P10.02',
  'P10.03',
  'P10.04',
  'P10.05',
  'P10.06',
  'P10.07',
  'P10.08',
  'P10.09',
  'P10.10',
  'P10.11',
  'P10.12',
  'P10.13',
  'P10.14',
  'P10.15',
  'P10.16',
  'P10.17',
  'P10.18',
  'P10.19',
  'P10.20',
  'P10.21',
  'P10.22',
  'P10.23',
]);

const VALID_PACKAGE_CODES: ReadonlySet<string> = new Set(EXPECTED_PACKAGE_CODES);
const VALID_INVARIANT_KEYS: ReadonlySet<string> = new Set(P10_MANDATORY_ACCEPTANCE_INVARIANTS);

// ---------------------------------------------------------------------------
// Pure Helpers (Zero I/O, Zero Wall-Clock, Zero Random)
// ---------------------------------------------------------------------------

function pushError(
  errors: P10TerritoryAcceptanceError[],
  code: P10TerritoryAcceptanceErrorCode,
  field: string,
  message: string,
): void {
  errors.push(Object.freeze({ code, field, message }));
}

function finalize<T>(
  value: T,
  errors: readonly P10TerritoryAcceptanceError[],
): P10TerritoryAcceptanceResult<T> {
  if (errors.length > 0) {
    return Object.freeze({ ok: false, errors: Object.freeze([...errors]) });
  }
  return Object.freeze({ ok: true, value });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isValidText(value: unknown, maxLen: number = P10_ACCEPTANCE_MAX_TEXT_LENGTH): value is string {
  return (
    typeof value === 'string' &&
    value.trim().length > 0 &&
    value.length <= maxLen &&
    !CONTROL_CHAR_REGEX.test(value)
  );
}

function isPrefixedId(value: unknown, prefix: string): value is string {
  if (typeof value !== 'string' || !value.startsWith(prefix)) return false;
  return SAFE_ID_BODY_REGEX.test(value.slice(prefix.length));
}

function isSafeTenantId(value: unknown): value is TenantId {
  return typeof value === 'string' && SAFE_ID_BODY_REGEX.test(value);
}

function isSafeActorId(value: unknown): value is ActorId {
  return typeof value === 'string' && SAFE_ACTOR_REGEX.test(value);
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

function scanHostileInput(
  root: unknown,
  rootField: string,
  errors: P10TerritoryAcceptanceError[],
): boolean {
  let visited = 0;
  const active = new Set<object>();

  const walk = (node: unknown, path: string, depth: number): boolean => {
    if (node === null || typeof node !== 'object') return true;
    if (depth > MAX_SCAN_DEPTH) {
      pushError(
        errors,
        P10TerritoryAcceptanceErrorCode.HostileInput,
        path,
        `Input exceeds maximum nesting depth (${MAX_SCAN_DEPTH}).`,
      );
      return false;
    }
    if (active.has(node)) {
      pushError(
        errors,
        P10TerritoryAcceptanceErrorCode.HostileInput,
        path,
        'Circular reference detected in input.',
      );
      return false;
    }
    visited += 1;
    if (visited > MAX_SCAN_NODES) {
      pushError(
        errors,
        P10TerritoryAcceptanceErrorCode.LimitExceeded,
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
              P10TerritoryAcceptanceErrorCode.HostileInput,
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
            P10TerritoryAcceptanceErrorCode.HostileInput,
            `${path}.${key}`,
            `Forbidden prototype key "${key}" rejected.`,
          );
          return false;
        }
        const desc = Object.getOwnPropertyDescriptor(node, key);
        if (desc && (typeof desc.get === 'function' || typeof desc.set === 'function')) {
          pushError(
            errors,
            P10TerritoryAcceptanceErrorCode.HostileInput,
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
            P10TerritoryAcceptanceErrorCode.HostileInput,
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

// ---------------------------------------------------------------------------
// Deterministic Non-Cryptographic Acceptance Fingerprint (`accf_`)
// ---------------------------------------------------------------------------

export function computeAcceptanceFingerprint(input: {
  readonly runId: string;
  readonly tenantId: string;
  readonly evaluatedAtUtc: string;
  readonly verdict: P10AcceptanceVerdict;
  readonly scenarioCount: number;
  readonly passedScenarioCount: number;
  readonly failedScenarioCount: number;
  readonly invariantChecks: readonly P10AcceptanceInvariantCheck[];
  readonly versionAudit: P10AcceptanceVersionAuditResult;
  readonly nonClaimsAudit: P10AcceptanceNonClaimsAuditResult;
  readonly rejectionReasons: readonly string[];
}): P10AcceptanceFingerprint {
  const invPart = [...input.invariantChecks]
    .sort((a, b) => compareAscii(a.invariantKey, b.invariantKey))
    .map((c) => `${c.invariantKey}:${c.satisfied ? '1' : '0'}`)
    .join(',');
  const canonical = [
    P10_TERRITORY_ACCEPTANCE_CONTRACT_VERSION,
    input.runId,
    input.tenantId,
    input.evaluatedAtUtc,
    input.verdict,
    String(input.scenarioCount),
    String(input.passedScenarioCount),
    String(input.failedScenarioCount),
    invPart,
    `ver:${input.versionAudit.compatible ? '1' : '0'}:${input.versionAudit.checkedCount}:${[...input.versionAudit.mismatches].sort(compareAscii).join(';')}`,
    `nc:${input.nonClaimsAudit.consistent ? '1' : '0'}:${input.nonClaimsAudit.checkedCount}:${[...input.nonClaimsAudit.findings].sort(compareAscii).join(';')}`,
    [...input.rejectionReasons].sort(compareAscii).join(';'),
  ].join('|');
  return asP10AcceptanceFingerprint(
    `${P10_ACCEPTANCE_FINGERPRINT_PREFIX}${fnv1aHex64(canonical)}`,
  );
}

// ---------------------------------------------------------------------------
// 1. Package Inventory Validation (All 23 Packages)
// ---------------------------------------------------------------------------

export function validatePackageInventory(
  inventory: unknown,
): P10TerritoryAcceptanceResult<readonly P10PackageInventoryEntry[]> {
  const errors: P10TerritoryAcceptanceError[] = [];
  if (!scanHostileInput(inventory, 'inventory', errors)) {
    return finalize([], errors);
  }
  if (!Array.isArray(inventory)) {
    pushError(
      errors,
      P10TerritoryAcceptanceErrorCode.InvalidInventory,
      'inventory',
      'Package inventory must be an array.',
    );
    return finalize([], errors);
  }
  if (inventory.length !== P10_ACCEPTANCE_PACKAGE_COUNT) {
    pushError(
      errors,
      P10TerritoryAcceptanceErrorCode.InvalidInventory,
      'inventory',
      `Expected exactly ${P10_ACCEPTANCE_PACKAGE_COUNT} packages, got ${inventory.length}.`,
    );
  }

  const seen = new Set<string>();
  for (let i = 0; i < inventory.length; i += 1) {
    const entry = inventory[i];
    if (!isRecord(entry)) {
      pushError(
        errors,
        P10TerritoryAcceptanceErrorCode.InvalidInventory,
        `inventory[${i}]`,
        'Inventory entry must be an object.',
      );
      continue;
    }
    const code = entry.packageCode;
    if (typeof code !== 'string' || !VALID_PACKAGE_CODES.has(code)) {
      pushError(
        errors,
        P10TerritoryAcceptanceErrorCode.InvalidInventory,
        `inventory[${i}].packageCode`,
        `Invalid package code "${String(code)}".`,
      );
      continue;
    }
    if (seen.has(code)) {
      pushError(
        errors,
        P10TerritoryAcceptanceErrorCode.InvalidInventory,
        `inventory[${i}].packageCode`,
        `Duplicate package code "${code}".`,
      );
    }
    seen.add(code);

    const expectedVer =
      code === 'P10.23'
        ? P10_TERRITORY_ACCEPTANCE_CONTRACT_VERSION
        : P10_EXPECTED_UPSTREAM_VERSIONS[code as Exclude<P10AcceptancePackageCode, 'P10.23'>];
    if (entry.contractVersion !== expectedVer) {
      pushError(
        errors,
        P10TerritoryAcceptanceErrorCode.InvalidContractVersion,
        `inventory[${i}].contractVersion`,
        `Package ${code} expected version "${expectedVer}", got "${String(entry.contractVersion)}".`,
      );
    }
    if (!VALID_MATURITY_VALUES.has(String(entry.maturity))) {
      pushError(
        errors,
        P10TerritoryAcceptanceErrorCode.InvalidInventory,
        `inventory[${i}].maturity`,
        `Invalid maturity classification "${String(entry.maturity)}".`,
      );
    }
    if (entry.operationalStatus !== 'OPERATIONAL IMPLEMENTATION NOT ESTABLISHED') {
      pushError(
        errors,
        P10TerritoryAcceptanceErrorCode.FalseOperationalClaim,
        `inventory[${i}].operationalStatus`,
        `Package ${code} cannot claim operational implementation is established.`,
      );
    }
    if (entry.isPersisted !== false || entry.hasHttpApi !== false || entry.hasUi !== false) {
      pushError(
        errors,
        P10TerritoryAcceptanceErrorCode.FalseOperationalClaim,
        `inventory[${i}]`,
        `Package ${code} must keep isPersisted/hasHttpApi/hasUi false.`,
      );
    }
  }

  for (const code of EXPECTED_PACKAGE_CODES) {
    if (!seen.has(code)) {
      pushError(
        errors,
        P10TerritoryAcceptanceErrorCode.InvalidInventory,
        'inventory',
        `Missing required package "${code}".`,
      );
    }
  }

  return finalize(inventory as readonly P10PackageInventoryEntry[], errors);
}

// ---------------------------------------------------------------------------
// 2. Acceptance Scenario Validation
// ---------------------------------------------------------------------------

export function validateAcceptanceScenarioResult(
  scenario: unknown,
  fieldPrefix = 'scenario',
): P10TerritoryAcceptanceResult<P10AcceptanceScenarioResult> {
  const errors: P10TerritoryAcceptanceError[] = [];
  if (!scanHostileInput(scenario, fieldPrefix, errors)) {
    return finalize(null as unknown as P10AcceptanceScenarioResult, errors);
  }
  if (!isRecord(scenario)) {
    pushError(
      errors,
      P10TerritoryAcceptanceErrorCode.InvalidScenario,
      fieldPrefix,
      'Scenario must be an object.',
    );
    return finalize(null as unknown as P10AcceptanceScenarioResult, errors);
  }
  if (!isPrefixedId(scenario.scenarioId, P10_ACCEPTANCE_SCENARIO_ID_PREFIX)) {
    pushError(
      errors,
      P10TerritoryAcceptanceErrorCode.InvalidIdentifier,
      `${fieldPrefix}.scenarioId`,
      `Expected prefixed ID starting with "${P10_ACCEPTANCE_SCENARIO_ID_PREFIX}".`,
    );
  }
  if (
    scenario.invariantKey !== null &&
    (typeof scenario.invariantKey !== 'string' || !VALID_INVARIANT_KEYS.has(scenario.invariantKey))
  ) {
    pushError(
      errors,
      P10TerritoryAcceptanceErrorCode.InvalidScenario,
      `${fieldPrefix}.invariantKey`,
      'Invalid invariantKey.',
    );
  }
  if (!Array.isArray(scenario.packageRefs) || scenario.packageRefs.length === 0) {
    pushError(
      errors,
      P10TerritoryAcceptanceErrorCode.InvalidScenario,
      `${fieldPrefix}.packageRefs`,
      'At least one packageRef is required.',
    );
  } else {
    for (let i = 0; i < scenario.packageRefs.length; i += 1) {
      const ref = scenario.packageRefs[i];
      if (typeof ref !== 'string' || !VALID_PACKAGE_CODES.has(ref)) {
        pushError(
          errors,
          P10TerritoryAcceptanceErrorCode.InvalidScenario,
          `${fieldPrefix}.packageRefs[${i}]`,
          `Invalid packageRef "${String(ref)}".`,
        );
      }
    }
  }
  for (const key of [
    'title',
    'validInputSummary',
    'adversarialInputSummary',
    'expectedBehavior',
    'actualBehavior',
  ] as const) {
    if (!isValidText(scenario[key])) {
      pushError(
        errors,
        P10TerritoryAcceptanceErrorCode.InvalidScenario,
        `${fieldPrefix}.${key}`,
        `${key} must be valid non-empty text.`,
      );
    }
  }
  if (typeof scenario.passed !== 'boolean') {
    pushError(
      errors,
      P10TerritoryAcceptanceErrorCode.InvalidScenario,
      `${fieldPrefix}.passed`,
      'passed must be a boolean.',
    );
  }
  if (scenario.claimsOperationalIntegration !== false) {
    pushError(
      errors,
      P10TerritoryAcceptanceErrorCode.FalseOperationalClaim,
      `${fieldPrefix}.claimsOperationalIntegration`,
      'Scenarios must not claim operational integration.',
    );
  }
  return finalize(scenario as unknown as P10AcceptanceScenarioResult, errors);
}

// ---------------------------------------------------------------------------
// 3. Cross-Package Version Matrix & Non-Claims Audits
// ---------------------------------------------------------------------------

export function evaluateCrossPackageVersionMatrix(
  observedVersions: Readonly<Record<string, string>>,
): P10AcceptanceVersionAuditResult {
  const mismatches: string[] = [];
  const expectedEntries = Object.entries(P10_EXPECTED_UPSTREAM_VERSIONS);
  for (const [pkg, expectedVer] of expectedEntries) {
    const actualVer = observedVersions[pkg];
    if (actualVer !== expectedVer) {
      mismatches.push(`${pkg}:expected=${expectedVer}:actual=${String(actualVer ?? 'MISSING')}`);
    }
  }
  return Object.freeze({
    compatible: mismatches.length === 0,
    checkedCount: expectedEntries.length,
    mismatches: Object.freeze(mismatches.sort(compareAscii)),
  });
}

export function evaluateCrossPackageNonClaimsAudit(): P10AcceptanceNonClaimsAuditResult {
  const findings: string[] = [];
  const entries = Object.entries(P10_UPSTREAM_NON_CLAIMS_REGISTRY);

  for (const [pkg, nc] of entries) {
    if (!Object.isFrozen(nc)) {
      findings.push(`${pkg}:NON_CLAIMS_NOT_FROZEN`);
    }
    if ('hostDomainId' in nc && nc.hostDomainId !== DomainId.CoreDistribution) {
      findings.push(`${pkg}:HOST_DOMAIN_DRIFT:${String(nc.hostDomainId)}`);
    }
    if ('aiAuthorityLevel' in nc && nc.aiAuthorityLevel !== AiAuthorityLevel.None) {
      findings.push(`${pkg}:AI_AUTHORITY_NOT_NONE:${String(nc.aiAuthorityLevel)}`);
    }
    if ('isPersisted' in nc && nc.isPersisted !== false) {
      findings.push(`${pkg}:IS_PERSISTED_TRUE`);
    }
    if ('p8DeliveryLockSubTier' in nc && nc.p8DeliveryLockSubTier !== DELIVERY_LOCK_SUB_TIER) {
      findings.push(`${pkg}:DELIVERY_LOCK_MISMATCH:${String(nc.p8DeliveryLockSubTier)}`);
    }
    if ('hasCanonicalP11Authorization' in nc && nc.hasCanonicalP11Authorization !== false) {
      findings.push(`${pkg}:P11_AUTH_CLAIMED_TRUE`);
    }
    if ('hasCanonicalP11ContractInRepo' in nc && nc.hasCanonicalP11ContractInRepo !== false) {
      findings.push(`${pkg}:P11_CONTRACT_CLAIMED_TRUE`);
    }
    if ('treatsGpsAloneAsVisitProof' in nc && nc.treatsGpsAloneAsVisitProof !== false) {
      findings.push(`${pkg}:GPS_AS_VISIT_PROOF_CLAIMED_TRUE`);
    }
  }

  return Object.freeze({
    consistent: findings.length === 0,
    checkedCount: entries.length,
    findings: Object.freeze(findings.sort(compareAscii)),
  });
}

// ---------------------------------------------------------------------------
// 4. Final Acceptance Run Evaluation & Tamper Verification
// ---------------------------------------------------------------------------

export function evaluateFinalAcceptanceRun(
  input: P10AcceptanceRunInput,
  trustedTenantId: TenantId,
): P10TerritoryAcceptanceResult<P10AcceptanceRunRecord> {
  const errors: P10TerritoryAcceptanceError[] = [];
  if (!scanHostileInput(input, 'acceptanceRun', errors)) {
    return finalize(null as unknown as P10AcceptanceRunRecord, errors);
  }
  if (!isRecord(input)) {
    pushError(
      errors,
      P10TerritoryAcceptanceErrorCode.MalformedInput,
      'acceptanceRun',
      'Acceptance run input must be an object.',
    );
    return finalize(null as unknown as P10AcceptanceRunRecord, errors);
  }

  if (!isPrefixedId(input.runId, P10_ACCEPTANCE_RUN_ID_PREFIX)) {
    pushError(
      errors,
      P10TerritoryAcceptanceErrorCode.InvalidIdentifier,
      'acceptanceRun.runId',
      `Expected prefixed ID starting with "${P10_ACCEPTANCE_RUN_ID_PREFIX}".`,
    );
  }
  if (!isSafeTenantId(input.tenantId) || input.tenantId !== trustedTenantId) {
    pushError(
      errors,
      P10TerritoryAcceptanceErrorCode.TenantMismatch,
      'acceptanceRun.tenantId',
      'Acceptance run tenantId does not match trustedTenantId.',
    );
  }
  if (!isValidIsoUtcTimestamp(input.evaluatedAtUtc)) {
    pushError(
      errors,
      P10TerritoryAcceptanceErrorCode.InvalidTimestamp,
      'acceptanceRun.evaluatedAtUtc',
      'Valid ISO-8601 UTC timestamp required.',
    );
  }
  if (!isSafeActorId(input.actorId)) {
    pushError(
      errors,
      P10TerritoryAcceptanceErrorCode.InvalidIdentifier,
      'acceptanceRun.actorId',
      'Invalid actorId.',
    );
  }
  if (!isValidActorKind(input.actorKind)) {
    pushError(
      errors,
      P10TerritoryAcceptanceErrorCode.MalformedInput,
      'acceptanceRun.actorKind',
      'Invalid actorKind.',
    );
  } else if (input.actorKind === ActorKind.AiAgent) {
    pushError(
      errors,
      P10TerritoryAcceptanceErrorCode.AiActorForbidden,
      'acceptanceRun.actorKind',
      'AI agents cannot sign off final acceptance runs.',
    );
  }

  const traceRes = validateP10TraceContext(input.trace);
  if (!traceRes.ok) {
    for (const e of traceRes.errors) {
      pushError(
        errors,
        P10TerritoryAcceptanceErrorCode.FoundationValidationFailed,
        `acceptanceRun.trace.${e.path}`,
        e.message,
      );
    }
  }

  if (input.claimsProductionReady) {
    pushError(
      errors,
      P10TerritoryAcceptanceErrorCode.FalseOperationalClaim,
      'acceptanceRun.claimsProductionReady',
      'P10 contract/validator suites cannot claim production readiness.',
    );
  }
  if (input.claimsOperationalPersistence) {
    pushError(
      errors,
      P10TerritoryAcceptanceErrorCode.FalseOperationalClaim,
      'acceptanceRun.claimsOperationalPersistence',
      'Operational persistence is not established in P10.',
    );
  }
  if (input.claimsCanonicalP11Ready) {
    pushError(
      errors,
      P10TerritoryAcceptanceErrorCode.FalseOperationalClaim,
      'acceptanceRun.claimsCanonicalP11Ready',
      'P11 remains unresolved and read-only.',
    );
  }
  if (input.claimsCryptographicIntegrity) {
    pushError(
      errors,
      P10TerritoryAcceptanceErrorCode.FalseOperationalClaim,
      'acceptanceRun.claimsCryptographicIntegrity',
      'Non-cryptographic fnv1aHex64 fingerprints do not provide cryptographic integrity.',
    );
  }

  const invRes = validatePackageInventory(input.inventory);
  if (!invRes.ok) errors.push(...invRes.errors);

  if (!Array.isArray(input.scenarios) || input.scenarios.length === 0) {
    pushError(
      errors,
      P10TerritoryAcceptanceErrorCode.InvalidScenario,
      'acceptanceRun.scenarios',
      'At least one acceptance scenario is required.',
    );
  } else if (input.scenarios.length > P10_ACCEPTANCE_MAX_SCENARIOS) {
    pushError(
      errors,
      P10TerritoryAcceptanceErrorCode.LimitExceeded,
      'acceptanceRun.scenarios',
      `Exceeded max scenario count (${P10_ACCEPTANCE_MAX_SCENARIOS}).`,
    );
  } else {
    const seenIds = new Set<string>();
    for (let i = 0; i < input.scenarios.length; i += 1) {
      const s = input.scenarios[i];
      const sRes = validateAcceptanceScenarioResult(s, `acceptanceRun.scenarios[${i}]`);
      if (!sRes.ok) {
        errors.push(...sRes.errors);
      } else if (seenIds.has(s.scenarioId)) {
        pushError(
          errors,
          P10TerritoryAcceptanceErrorCode.InvalidScenario,
          `acceptanceRun.scenarios[${i}].scenarioId`,
          `Duplicate scenarioId "${s.scenarioId}".`,
        );
      } else {
        seenIds.add(s.scenarioId);
      }
    }
  }

  if (!isRecord(input.invariantFlags)) {
    pushError(
      errors,
      P10TerritoryAcceptanceErrorCode.MalformedInput,
      'acceptanceRun.invariantFlags',
      'invariantFlags must be an object.',
    );
  }

  if (errors.length > 0) {
    return finalize(null as unknown as P10AcceptanceRunRecord, errors);
  }

  const passedCount = input.scenarios.filter((s) => s.passed).length;
  const failedCount = input.scenarios.length - passedCount;
  const rejectionReasons: string[] = [];

  if (failedCount > 0) {
    rejectionReasons.push(`FAILED_SCENARIOS:${failedCount}`);
  }

  const invariantChecks: P10AcceptanceInvariantCheck[] = P10_MANDATORY_ACCEPTANCE_INVARIANTS.map(
    (key: P10AcceptanceInvariantKey) => {
      const satisfied = input.invariantFlags[key] === true;
      if (!satisfied) {
        rejectionReasons.push(`INVARIANT_NOT_SATISFIED:${key}`);
      }
      return Object.freeze({
        invariantKey: key,
        satisfied,
        details: satisfied
          ? `Verified in pure contract/evaluator layer.`
          : `Mandatory invariant ${key} reported unsatisfied.`,
      });
    },
  );

  const versionAudit = evaluateCrossPackageVersionMatrix(input.observedVersions);
  if (!versionAudit.compatible) {
    rejectionReasons.push(`VERSION_MATRIX_MISMATCH:${versionAudit.mismatches.length}`);
  }

  const nonClaimsAudit = evaluateCrossPackageNonClaimsAudit();
  if (!nonClaimsAudit.consistent) {
    rejectionReasons.push(`NON_CLAIMS_AUDIT_FAILED:${nonClaimsAudit.findings.length}`);
  }

  const verdict: P10AcceptanceVerdict =
    rejectionReasons.length === 0 ? 'ACCEPTED_PURE_CONTRACT_LAYER_ONLY' : 'REJECTED';

  const acceptanceFingerprint = computeAcceptanceFingerprint({
    runId: input.runId,
    tenantId: input.tenantId,
    evaluatedAtUtc: input.evaluatedAtUtc,
    verdict,
    scenarioCount: input.scenarios.length,
    passedScenarioCount: passedCount,
    failedScenarioCount: failedCount,
    invariantChecks,
    versionAudit,
    nonClaimsAudit,
    rejectionReasons,
  });

  return Object.freeze({
    ok: true,
    value: Object.freeze({
      contractVersion: P10_TERRITORY_ACCEPTANCE_CONTRACT_VERSION,
      runId: input.runId,
      tenantId: input.tenantId,
      evaluatedAtUtc: input.evaluatedAtUtc,
      actorId: input.actorId,
      actorKind: input.actorKind,
      trace: input.trace,
      verdict,
      scenarioCount: input.scenarios.length,
      passedScenarioCount: passedCount,
      failedScenarioCount: failedCount,
      invariantChecks: Object.freeze(invariantChecks),
      versionAudit,
      nonClaimsAudit,
      rejectionReasons: Object.freeze(rejectionReasons.sort(compareAscii)),
      acceptanceFingerprint,
      isProductionReady: false as const,
      hasOperationalPersistence: false as const,
      hasPostgresOrPostgisOperationalReadiness: false as const,
      hasCanonicalP11Integration: false as const,
      isCryptographicallyVerified: false as const,
      performsIo: false as const,
      mutatesOperationalRecords: false as const,
    }),
  });
}

export function validateAcceptanceRunRecord(
  record: unknown,
  trustedTenantId: TenantId,
): P10TerritoryAcceptanceResult<P10AcceptanceRunRecord> {
  const errors: P10TerritoryAcceptanceError[] = [];
  if (!scanHostileInput(record, 'record', errors)) {
    return finalize(null as unknown as P10AcceptanceRunRecord, errors);
  }
  if (!isRecord(record)) {
    pushError(
      errors,
      P10TerritoryAcceptanceErrorCode.MalformedInput,
      'record',
      'Acceptance run record must be an object.',
    );
    return finalize(null as unknown as P10AcceptanceRunRecord, errors);
  }
  if (record.contractVersion !== P10_TERRITORY_ACCEPTANCE_CONTRACT_VERSION) {
    pushError(
      errors,
      P10TerritoryAcceptanceErrorCode.InvalidContractVersion,
      'record.contractVersion',
      `Expected "${P10_TERRITORY_ACCEPTANCE_CONTRACT_VERSION}".`,
    );
  }
  if (!isPrefixedId(record.runId, P10_ACCEPTANCE_RUN_ID_PREFIX)) {
    pushError(
      errors,
      P10TerritoryAcceptanceErrorCode.InvalidIdentifier,
      'record.runId',
      'Invalid runId.',
    );
  }
  if (record.tenantId !== trustedTenantId) {
    pushError(
      errors,
      P10TerritoryAcceptanceErrorCode.TenantMismatch,
      'record.tenantId',
      'Tenant mismatch.',
    );
  }
  if (
    record.verdict !== 'ACCEPTED_PURE_CONTRACT_LAYER_ONLY' &&
    record.verdict !== 'REJECTED'
  ) {
    pushError(
      errors,
      P10TerritoryAcceptanceErrorCode.MalformedInput,
      'record.verdict',
      'Invalid acceptance verdict.',
    );
  }
  if (
    record.isProductionReady !== false ||
    record.hasOperationalPersistence !== false ||
    record.hasPostgresOrPostgisOperationalReadiness !== false ||
    record.hasCanonicalP11Integration !== false ||
    record.isCryptographicallyVerified !== false ||
    record.performsIo !== false ||
    record.mutatesOperationalRecords !== false
  ) {
    pushError(
      errors,
      P10TerritoryAcceptanceErrorCode.NonClaimBreach,
      'record',
      'Acceptance run record breached one or more false operational non-claims.',
    );
  }
  if (
    typeof record.acceptanceFingerprint !== 'string' ||
    !ACCF_REGEX.test(record.acceptanceFingerprint)
  ) {
    pushError(
      errors,
      P10TerritoryAcceptanceErrorCode.InvalidFingerprint,
      'record.acceptanceFingerprint',
      'Expected accf_<16-hex> fingerprint.',
    );
  } else if (errors.length === 0) {
    const recomputed = computeAcceptanceFingerprint({
      runId: record.runId as string,
      tenantId: record.tenantId as string,
      evaluatedAtUtc: record.evaluatedAtUtc as string,
      verdict: record.verdict as P10AcceptanceVerdict,
      scenarioCount: record.scenarioCount as number,
      passedScenarioCount: record.passedScenarioCount as number,
      failedScenarioCount: record.failedScenarioCount as number,
      invariantChecks: record.invariantChecks as readonly P10AcceptanceInvariantCheck[],
      versionAudit: record.versionAudit as P10AcceptanceVersionAuditResult,
      nonClaimsAudit: record.nonClaimsAudit as P10AcceptanceNonClaimsAuditResult,
      rejectionReasons: record.rejectionReasons as readonly string[],
    });
    if (record.acceptanceFingerprint !== recomputed) {
      pushError(
        errors,
        P10TerritoryAcceptanceErrorCode.FingerprintMismatch,
        'record.acceptanceFingerprint',
        'Acceptance fingerprint does not match recomputed value.',
      );
    }
  }
  return finalize(record as unknown as P10AcceptanceRunRecord, errors);
}
