/**
 * P10.19 — Pure, Deterministic Sales Attribution & Cross-Domain Consistency Validators.
 *
 * DB-agnostic, isomorphic, non-mutating validators and deterministic evaluator
 * enforcing source-domain ownership, stage separation (no implied visit-to-sale
 * inference), tenant isolation, effective-time validity, historical version
 * consistency, duplicate external-fact prevention, conflict surfacing, and
 * append-only supersession/correction history.
 *
 * Zero wall-clock access, random values, float string parsing, storage I/O,
 * transaction posting, AI authority, DOM, or Node I/O.
 * Deep-import only; `src/shared/index.ts` is intentionally NOT modified.
 */

import {
  DELIVERY_CONTRACT_VERSION,
} from './deliveryContracts.ts';
import {
  validateP10ConcurrencyMetadata,
  validateP10TenantContext,
  validateP10TraceContext,
} from './fieldSalesFoundationValidators.ts';
import { FORBIDDEN_PROTOTYPE_KEYS } from './inventoryEvidenceContracts.ts';
import {
  P10_DOMAIN_OWNERSHIP_MATRIX,
  type P10IntegrationDomainId,
} from './p10CrossDomainIntegrationContracts.ts';
import {
  validateP11WorkforceIntegrationRef,
  validateP5CustomerIntegrationRef,
  validateP6SalesAttributionRef,
  validateP8DeliveryIntegrationRef,
  validateP9VanSalesIntegrationRef,
} from './p10CrossDomainIntegrationValidators.ts';
import {
  P10_ATTRIBUTION_FINGERPRINT_PREFIX,
  P10_ATTRIBUTION_SCENARIO_KINDS,
  P10_ATTRIBUTION_STAGE_AUTHORITY_DOMAINS,
  P10_ATTRIBUTION_STAGE_KINDS,
  P10_COMMERCIAL_OR_FULFILLMENT_STAGES,
  P10_CONSISTENCY_FINDING_ID_PREFIX,
  P10_CONSISTENCY_FINDING_SEVERITIES,
  P10_FIELD_ACTIVITY_STAGES,
  P10_REMEDIATION_CLASSIFICATIONS,
  P10_SALES_ATTRIBUTION_CONTRACT_VERSION,
  P10_SALES_ATTRIBUTION_ID_PREFIX,
  P10_SALES_ATTRIBUTION_MAX_CANDIDATES,
  P10_SALES_ATTRIBUTION_MAX_EVIDENCE_REFS,
  P10_SALES_ATTRIBUTION_MAX_FINDINGS,
  P10_SALES_ATTRIBUTION_MAX_TEXT_LENGTH,
  P10_SALES_ATTRIBUTION_OUTCOMES,
  P10_SALES_ATTRIBUTION_VERSION_ID_PREFIX,
  P10SalesAttributionErrorCode,
  asP10AttributionFingerprint,
  asP10ConsistencyFindingId,
  type P10AttributionFingerprint,
  type P10AttributionStageKind,
  type P10AuthoritativeExternalFactRef,
  type P10ConsistencyFinding,
  type P10ConsistencyFindingCode,
  type P10ConsistencyFindingSeverity,
  type P10DuplicateAttributionCheckResult,
  type P10RemediationClassification,
  type P10SalesAttributionError,
  type P10SalesAttributionEvaluationResult,
  type P10SalesAttributionInput,
  type P10SalesAttributionOutcome,
  type P10SalesAttributionRecord,
  type P10SalesAttributionResult,
} from './salesAttributionContracts.ts';
import { SALES_ORDER_CONTRACT_VERSION } from './salesOrderContracts.ts';
import { ActorKind, type TenantId } from './security.ts';
import { VAN_SALES_CONTRACT_VERSION } from './vanSalesContracts.ts';
import { isValidIsoUtcTimestamp } from './vanSalesValidators.ts';

const MAX_SCAN_DEPTH = 16;
const MAX_SCAN_NODES = 16_000;
const CONTROL_CHAR_REGEX = /[\u0000-\u001f\u007f]/;
const SAFE_ID_BODY_REGEX = /^[A-Za-z0-9._-]{3,120}$/;
const SAFE_ACTOR_REGEX = /^[A-Za-z0-9._:-]{3,128}$/;
const SAFE_PERIOD_KEY_REGEX = /^[0-9]{4}-(?:0[1-9]|1[0-2])(?:-[A-Za-z0-9_-]{1,16})?$/;
const FP_REGEX = /^atfp_[a-f0-9]{16}$/;

const VALID_STAGES: ReadonlySet<string> = new Set(P10_ATTRIBUTION_STAGE_KINDS);
const VALID_SCENARIOS: ReadonlySet<string> = new Set(P10_ATTRIBUTION_SCENARIO_KINDS);
const VALID_OUTCOMES: ReadonlySet<string> = new Set(P10_SALES_ATTRIBUTION_OUTCOMES);
const VALID_SEVERITIES: ReadonlySet<string> = new Set(P10_CONSISTENCY_FINDING_SEVERITIES);
const VALID_REMEDIATIONS: ReadonlySet<string> = new Set(P10_REMEDIATION_CLASSIFICATIONS);
const VALID_FACT_DOMAINS: ReadonlySet<string> = new Set(['P6', 'P8', 'P9']);
const VALID_FACT_KINDS: ReadonlySet<string> = new Set([
  'SALES_ORDER',
  'SALE',
  'INVOICE',
  'SALES_RETURN',
  'DELIVERY_TRIP_STOP',
  'DELIVERY_RETURN',
  'VAN_SALE',
  'VAN_RETURN',
]);
const RETURN_FACT_KINDS: ReadonlySet<string> = new Set([
  'SALES_RETURN',
  'DELIVERY_RETURN',
  'VAN_RETURN',
]);
const VALID_DECISION_STATUSES: ReadonlySet<string> = new Set(['ACTIVE', 'SUPERSEDED', 'REVERSED']);
const VALID_TX_SOURCES: ReadonlySet<string> = new Set([
  'P6_PRE_ORDER',
  'P6_DIRECT_SALE',
  'P6_INVOICE',
  'P6_RETURN',
  'P8_DELIVERY',
  'P8_RETURN',
  'P9_VAN_SALE',
  'P9_VAN_RETURN',
  'NONE_ACTIVITY_ONLY',
]);

const EXPECTED_DOMAIN_VERSION: Readonly<Record<'P6' | 'P8' | 'P9', string>> = Object.freeze({
  P6: SALES_ORDER_CONTRACT_VERSION,
  P8: DELIVERY_CONTRACT_VERSION,
  P9: VAN_SALES_CONTRACT_VERSION,
});

const FACT_KIND_TO_DOMAIN: Readonly<Record<string, 'P6' | 'P8' | 'P9'>> = Object.freeze({
  SALES_ORDER: 'P6',
  SALE: 'P6',
  INVOICE: 'P6',
  SALES_RETURN: 'P6',
  DELIVERY_TRIP_STOP: 'P8',
  DELIVERY_RETURN: 'P8',
  VAN_SALE: 'P9',
  VAN_RETURN: 'P9',
});

const OUTCOME_PRIORITY: Readonly<Record<P10SalesAttributionOutcome, number>> = Object.freeze({
  VALID_ATTRIBUTED: 0,
  UNATTRIBUTED: 1,
  STALE_REFERENCE: 2,
  RECONCILIATION_REQUIRED: 3,
  AMBIGUOUS: 4,
  CONFLICTING: 5,
});

function pushError(
  errors: P10SalesAttributionError[],
  code: P10SalesAttributionErrorCode,
  path: string,
  message: string,
): void {
  errors.push({ code, path, message });
}

function finalize<T>(value: T, errors: P10SalesAttributionError[]): P10SalesAttributionResult<T> {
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
 * Pure UTC ISO-8601 (`YYYY-MM-DDTHH:mm:ss(.sss)?Z`) to epoch ms without
 * calling any runtime wall-clock constructor.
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

function scanHostileInput(
  root: unknown,
  rootPath: string,
  errors: P10SalesAttributionError[],
): boolean {
  let nodeCount = 0;
  const inStack = new WeakSet<object>();
  let ok = true;

  function visit(node: unknown, path: string, depth: number): void {
    if (!ok) return;
    if (depth > MAX_SCAN_DEPTH) {
      pushError(errors, P10SalesAttributionErrorCode.HostileInput, path, 'Max scan depth exceeded.');
      ok = false;
      return;
    }
    if (typeof node === 'symbol' || typeof node === 'function') {
      pushError(
        errors,
        P10SalesAttributionErrorCode.HostileInput,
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
        P10SalesAttributionErrorCode.HostileInput,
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
        P10SalesAttributionErrorCode.HostileInput,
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
        P10SalesAttributionErrorCode.HostileInput,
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
          P10SalesAttributionErrorCode.HostileInput,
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
          P10SalesAttributionErrorCode.HostileInput,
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

/** Pure isomorphic dual-lane 32-bit FNV-1a hex digest. */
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

export function buildExternalFactKey(
  fact: Pick<P10AuthoritativeExternalFactRef, 'sourceDomain' | 'factKind' | 'externalFactId'>,
): string {
  return `${fact.sourceDomain}:${fact.factKind}:${fact.externalFactId}`;
}

export function computeAttributionFingerprint(
  record: Pick<
    P10SalesAttributionRecord,
    | 'tenantId'
    | 'attributionId'
    | 'attributionVersionId'
    | 'supersedesAttributionVersionId'
    | 'revisionNumber'
    | 'decisionStatus'
    | 'stageKind'
    | 'scenarioKind'
    | 'outcome'
    | 'externalFact'
    | 'dimensions'
    | 'evidenceRefs'
    | 'evaluatedAtUtc'
    | 'actorId'
  >,
): P10AttributionFingerprint {
  const factKey = record.externalFact ? buildExternalFactKey(record.externalFact) : 'NONE';
  const sortedEvidence = [...record.evidenceRefs].sort().join(',');
  const canonical = [
    P10_SALES_ATTRIBUTION_CONTRACT_VERSION,
    record.tenantId,
    record.attributionId,
    record.attributionVersionId,
    record.supersedesAttributionVersionId ?? 'null',
    String(record.revisionNumber),
    record.decisionStatus,
    record.stageKind,
    record.scenarioKind,
    record.outcome,
    factKey,
    record.dimensions.customerRef.customerId,
    record.dimensions.territoryId ?? 'null',
    record.dimensions.territoryVersionId ?? 'null',
    record.dimensions.beatId ?? 'null',
    record.dimensions.beatVersionId ?? 'null',
    record.dimensions.visitId ?? 'null',
    record.dimensions.transactionSource,
    record.dimensions.effectiveInterval.validFromUtc,
    record.dimensions.effectiveInterval.validToUtc ?? 'null',
    record.dimensions.transactionOccurredAtUtc,
    record.dimensions.transactionPeriodKey,
    record.dimensions.attributionPeriodKey,
    String(record.dimensions.revenueCounted),
    sortedEvidence,
    record.evaluatedAtUtc,
    record.actorId,
  ].join('||');
  return asP10AttributionFingerprint(
    `${P10_ATTRIBUTION_FINGERPRINT_PREFIX}${fnv1aHex64(canonical)}`,
  );
}

function makeFinding(
  tenantId: TenantId,
  findingCode: P10ConsistencyFindingCode,
  severity: P10ConsistencyFindingSeverity,
  remediationClassification: P10RemediationClassification,
  sourceDomains: readonly P10IntegrationDomainId[],
  sourceRefs: readonly string[],
  summary: string,
  detectedAtUtc: P10SalesAttributionInput['evaluatedAtUtc'],
  discriminator: string,
): P10ConsistencyFinding {
  const stableHash = fnv1aHex64(
    `${tenantId}||${findingCode}||${discriminator}||${[...sourceRefs].sort().join(',')}`,
  );
  return Object.freeze({
    findingId: asP10ConsistencyFindingId(`${P10_CONSISTENCY_FINDING_ID_PREFIX}${stableHash}`),
    tenantId,
    findingCode,
    severity,
    remediationClassification,
    sourceDomains: Object.freeze([...sourceDomains]),
    sourceRefs: Object.freeze([...sourceRefs]),
    summary,
    detectedAtUtc,
    mutatesSourceRecords: false as const,
    autoResolvesConflict: false as const,
    concludesFraudOrMisconduct: false as const,
  });
}

function escalateOutcome(
  current: P10SalesAttributionOutcome,
  candidate: P10SalesAttributionOutcome,
): P10SalesAttributionOutcome {
  return OUTCOME_PRIORITY[candidate] > OUTCOME_PRIORITY[current] ? candidate : current;
}

function isTimestampInHalfOpenInterval(
  targetMs: number,
  validFromMs: number,
  validToMs: number | null,
): boolean {
  if (targetMs < validFromMs) return false;
  if (validToMs !== null && targetMs >= validToMs) return false;
  return true;
}

function intervalsOverlapHalfOpen(
  fromAMs: number,
  toAMs: number | null,
  fromBMs: number,
  toBMs: number | null,
): boolean {
  if (toAMs !== null && toAMs <= fromBMs) return false;
  if (toBMs !== null && toBMs <= fromAMs) return false;
  return true;
}

// ---------------------------------------------------------------------------
// 1. Authoritative External Fact Validator
// ---------------------------------------------------------------------------

export function validateExternalFactRef(
  fact: unknown,
  expectedTenantId: string,
  pathPrefix = 'externalFact',
): P10SalesAttributionResult<P10AuthoritativeExternalFactRef> {
  const errors: P10SalesAttributionError[] = [];
  if (!scanHostileInput(fact, pathPrefix, errors)) {
    return finalize(null as unknown as P10AuthoritativeExternalFactRef, errors);
  }
  if (!isRecord(fact)) {
    pushError(errors, P10SalesAttributionErrorCode.MalformedInput, pathPrefix, 'Object required.');
    return finalize(null as unknown as P10AuthoritativeExternalFactRef, errors);
  }
  if (fact.tenantId !== expectedTenantId) {
    pushError(
      errors,
      P10SalesAttributionErrorCode.CrossTenantReference,
      `${pathPrefix}.tenantId`,
      'Cross-tenant external fact reference rejected.',
    );
  }
  if (typeof fact.sourceDomain !== 'string' || !VALID_FACT_DOMAINS.has(fact.sourceDomain)) {
    pushError(
      errors,
      P10SalesAttributionErrorCode.OwnershipViolation,
      `${pathPrefix}.sourceDomain`,
      `sourceDomain must be P6, P8, or P9; got '${String(fact.sourceDomain)}'.`,
    );
  }
  if (typeof fact.factKind !== 'string' || !VALID_FACT_KINDS.has(fact.factKind)) {
    pushError(
      errors,
      P10SalesAttributionErrorCode.MalformedInput,
      `${pathPrefix}.factKind`,
      `Invalid factKind '${String(fact.factKind)}'.`,
    );
  } else if (
    typeof fact.sourceDomain === 'string' &&
    VALID_FACT_DOMAINS.has(fact.sourceDomain) &&
    FACT_KIND_TO_DOMAIN[fact.factKind] !== fact.sourceDomain
  ) {
    pushError(
      errors,
      P10SalesAttributionErrorCode.OwnershipViolation,
      `${pathPrefix}.factKind`,
      `factKind '${fact.factKind}' is not owned by domain '${fact.sourceDomain}'.`,
    );
  }
  if (typeof fact.sourceDomain === 'string' && VALID_FACT_DOMAINS.has(fact.sourceDomain)) {
    const expectedVer = EXPECTED_DOMAIN_VERSION[fact.sourceDomain as 'P6' | 'P8' | 'P9'];
    if (fact.sourceContractVersion !== expectedVer) {
      pushError(
        errors,
        P10SalesAttributionErrorCode.UnsupportedContractVersion,
        `${pathPrefix}.sourceContractVersion`,
        `Expected '${expectedVer}' for domain '${fact.sourceDomain}'.`,
      );
    }
  }
  if (!isSafeText(fact.externalFactId, 3, 128)) {
    pushError(
      errors,
      P10SalesAttributionErrorCode.InvalidIdentifier,
      `${pathPrefix}.externalFactId`,
      'Valid externalFactId required.',
    );
  }
  if (!isSafeText(fact.provenanceSourceRef, 3, 160)) {
    pushError(
      errors,
      P10SalesAttributionErrorCode.MissingProvenance,
      `${pathPrefix}.provenanceSourceRef`,
      'Valid provenanceSourceRef required.',
    );
  }
  if (
    typeof fact.transactionPeriodKey !== 'string' ||
    !SAFE_PERIOD_KEY_REGEX.test(fact.transactionPeriodKey)
  ) {
    pushError(
      errors,
      P10SalesAttributionErrorCode.InvalidEffectiveInterval,
      `${pathPrefix}.transactionPeriodKey`,
      'Valid period key (YYYY-MM or YYYY-MM-suffix) required.',
    );
  }
  const occMs = parseIsoUtcEpochMs(fact.occurredAtUtc);
  const recMs = parseIsoUtcEpochMs(fact.recordedAtUtc);
  if (occMs === null || recMs === null) {
    pushError(
      errors,
      P10SalesAttributionErrorCode.TimestampContradiction,
      `${pathPrefix}.occurredAtUtc`,
      'Valid ISO UTC occurredAtUtc and recordedAtUtc are required.',
    );
  } else if (recMs < occMs) {
    pushError(
      errors,
      P10SalesAttributionErrorCode.TimestampContradiction,
      `${pathPrefix}.recordedAtUtc`,
      'recordedAtUtc cannot precede occurredAtUtc.',
    );
  }
  if (
    typeof fact.factKind === 'string' &&
    RETURN_FACT_KINDS.has(fact.factKind) &&
    !isSafeText(fact.originalExternalFactRef, 3, 128)
  ) {
    pushError(
      errors,
      P10SalesAttributionErrorCode.ReturnMissingOriginalRef,
      `${pathPrefix}.originalExternalFactRef`,
      `Return fact '${fact.factKind}' requires an explicit originalExternalFactRef.`,
    );
  }
  if (fact.p10MutatesSourceFact !== false || fact.p10ReinterpretsSourceFact !== false) {
    pushError(
      errors,
      P10SalesAttributionErrorCode.AuthorityBoundaryViolation,
      pathPrefix,
      'P10 cannot mutate or reinterpret authoritative external facts.',
    );
  }
  return finalize(fact as unknown as P10AuthoritativeExternalFactRef, errors);
}

// ---------------------------------------------------------------------------
// 2. Duplicate Attribution vs Legitimate Multiple Servicing Evaluator
// ---------------------------------------------------------------------------

export function evaluateDuplicateAttribution(
  candidateFact: P10AuthoritativeExternalFactRef,
  candidateRevenueCounted: boolean,
  existingRecords: readonly P10SalesAttributionRecord[],
  expectedTenantId: string,
): P10SalesAttributionResult<P10DuplicateAttributionCheckResult> {
  const errors: P10SalesAttributionError[] = [];
  const factRes = validateExternalFactRef(candidateFact, expectedTenantId);
  if (!factRes.ok) {
    return finalize(null as unknown as P10DuplicateAttributionCheckResult, [...factRes.errors]);
  }
  const candidateKey = buildExternalFactKey(candidateFact);
  let matchedMultipleServicing: P10SalesAttributionRecord | null = null;

  for (const existing of existingRecords) {
    if (existing.tenantId !== expectedTenantId) {
      pushError(
        errors,
        P10SalesAttributionErrorCode.CrossTenantReference,
        'existingRecords',
        'Cross-tenant attribution record encountered in duplicate check.',
      );
      return finalize(null as unknown as P10DuplicateAttributionCheckResult, errors);
    }
    if (existing.decisionStatus !== 'ACTIVE' || !existing.externalFact) continue;
    const existingKey = buildExternalFactKey(existing.externalFact);
    if (existingKey === candidateKey) {
      if (candidateRevenueCounted && existing.dimensions.revenueCounted) {
        return finalize(
          Object.freeze({
            outcome: 'DUPLICATE_REVENUE_ATTRIBUTION' as const,
            matchedAttributionId: existing.attributionId,
            externalFactKey: candidateKey,
            reason: `Duplicate revenue-counted attribution blocked for '${candidateKey}'.`,
          }),
          errors,
        );
      }
      if (!candidateRevenueCounted || !existing.dimensions.revenueCounted) {
        matchedMultipleServicing = existing;
        continue;
      }
      return finalize(
        Object.freeze({
          outcome: 'DUPLICATE_EXTERNAL_FACT' as const,
          matchedAttributionId: existing.attributionId,
          externalFactKey: candidateKey,
          reason: `Duplicate attribution blocked for external fact '${candidateKey}'.`,
        }),
        errors,
      );
    }
    if (
      existing.externalFact.sourceDomain === candidateFact.sourceDomain &&
      existing.externalFact.externalFactId === candidateFact.externalFactId
    ) {
      return finalize(
        Object.freeze({
          outcome: 'DUPLICATE_EXTERNAL_FACT' as const,
          matchedAttributionId: existing.attributionId,
          externalFactKey: candidateKey,
          reason: `External fact '${candidateFact.externalFactId}' from '${candidateFact.sourceDomain}' is already attributed.`,
        }),
        errors,
      );
    }
  }

  if (matchedMultipleServicing) {
    return finalize(
      Object.freeze({
        outcome: 'LEGITIMATE_MULTIPLE_SERVICING' as const,
        matchedAttributionId: matchedMultipleServicing.attributionId,
        externalFactKey: candidateKey,
        reason: 'Non-revenue-counted servicing attribution allowed alongside primary owner.',
      }),
      errors,
    );
  }

  return finalize(
    Object.freeze({
      outcome: 'UNIQUE_EXTERNAL_FACT' as const,
      matchedAttributionId: null,
      externalFactKey: candidateKey,
      reason: 'Unique authoritative external fact eligible for attribution.',
    }),
    errors,
  );
}

// ---------------------------------------------------------------------------
// 3. Deterministic Sales Attribution & Consistency Evaluator
// ---------------------------------------------------------------------------

export function evaluateSalesAttribution(
  input: unknown,
  expectedTenantId: string,
): P10SalesAttributionResult<P10SalesAttributionEvaluationResult> {
  const errors: P10SalesAttributionError[] = [];
  if (!scanHostileInput(input, 'input', errors)) {
    return finalize(null as unknown as P10SalesAttributionEvaluationResult, errors);
  }
  if (!isRecord(input)) {
    pushError(errors, P10SalesAttributionErrorCode.MalformedInput, 'input', 'Object required.');
    return finalize(null as unknown as P10SalesAttributionEvaluationResult, errors);
  }

  if (input.tenantId !== expectedTenantId) {
    pushError(
      errors,
      P10SalesAttributionErrorCode.CrossTenantReference,
      'input.tenantId',
      'Cross-tenant attribution input rejected.',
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
      P10SalesAttributionErrorCode.FoundationValidationFailed,
      'input.tenantId',
      tRes.errors.map((e) => e.message).join('; '),
    );
  }
  if (input.actorKind === ActorKind.AiAgent) {
    pushError(
      errors,
      P10SalesAttributionErrorCode.AiActorForbidden,
      'input.actorKind',
      'AI agents cannot produce authoritative sales attributions.',
    );
  }
  if (!SAFE_ACTOR_REGEX.test(String(input.actorId))) {
    pushError(errors, P10SalesAttributionErrorCode.MissingProvenance, 'input.actorId', 'Invalid actorId.');
  }
  const traceRes = validateP10TraceContext(input.trace);
  if (!traceRes.ok) {
    pushError(
      errors,
      P10SalesAttributionErrorCode.FoundationValidationFailed,
      'input.trace',
      traceRes.errors.map((e) => e.message).join('; '),
    );
  }

  if (typeof input.stageKind !== 'string' || !VALID_STAGES.has(input.stageKind)) {
    pushError(
      errors,
      P10SalesAttributionErrorCode.MalformedInput,
      'input.stageKind',
      `Invalid stageKind '${String(input.stageKind)}'.`,
    );
  }
  if (typeof input.scenarioKind !== 'string' || !VALID_SCENARIOS.has(input.scenarioKind)) {
    pushError(
      errors,
      P10SalesAttributionErrorCode.MalformedInput,
      'input.scenarioKind',
      `Invalid scenarioKind '${String(input.scenarioKind)}'.`,
    );
  }

  const evalMs = parseIsoUtcEpochMs(input.evaluatedAtUtc);
  if (evalMs === null) {
    pushError(
      errors,
      P10SalesAttributionErrorCode.TimestampContradiction,
      'input.evaluatedAtUtc',
      'Valid ISO UTC evaluatedAtUtc required.',
    );
  }

  if (
    typeof input.delayThresholdSeconds !== 'number' ||
    !Number.isInteger(input.delayThresholdSeconds) ||
    input.delayThresholdSeconds < 0
  ) {
    pushError(
      errors,
      P10SalesAttributionErrorCode.MalformedInput,
      'input.delayThresholdSeconds',
      'Non-negative integer delayThresholdSeconds required.',
    );
  }

  if (!Array.isArray(input.evidenceRefs) || input.evidenceRefs.length > P10_SALES_ATTRIBUTION_MAX_EVIDENCE_REFS) {
    pushError(
      errors,
      P10SalesAttributionErrorCode.MalformedInput,
      'input.evidenceRefs',
      'evidenceRefs must be a bounded array.',
    );
  } else {
    for (let i = 0; i < input.evidenceRefs.length; i += 1) {
      if (!isSafeText(input.evidenceRefs[i], 2, 160)) {
        pushError(
          errors,
          P10SalesAttributionErrorCode.MissingProvenance,
          `input.evidenceRefs[${i}]`,
          'Invalid evidenceRef entry.',
        );
      }
    }
  }

  if (
    !Array.isArray(input.territoryCandidates) ||
    input.territoryCandidates.length > P10_SALES_ATTRIBUTION_MAX_CANDIDATES
  ) {
    pushError(
      errors,
      P10SalesAttributionErrorCode.MalformedInput,
      'input.territoryCandidates',
      'territoryCandidates must be a bounded array.',
    );
  }
  if (
    !Array.isArray(input.visitCandidates) ||
    input.visitCandidates.length > P10_SALES_ATTRIBUTION_MAX_CANDIDATES
  ) {
    pushError(
      errors,
      P10SalesAttributionErrorCode.MalformedInput,
      'input.visitCandidates',
      'visitCandidates must be a bounded array.',
    );
  }
  if (
    !Array.isArray(input.claimedPeerExternalFacts) ||
    input.claimedPeerExternalFacts.length > P10_SALES_ATTRIBUTION_MAX_CANDIDATES
  ) {
    pushError(
      errors,
      P10SalesAttributionErrorCode.MalformedInput,
      'input.claimedPeerExternalFacts',
      'claimedPeerExternalFacts must be a bounded array.',
    );
  }

  if (!isRecord(input.dimensions) || !isRecord(input.domainRefs)) {
    pushError(
      errors,
      P10SalesAttributionErrorCode.MalformedInput,
      'input',
      'dimensions and domainRefs objects are required.',
    );
    return finalize(null as unknown as P10SalesAttributionEvaluationResult, errors);
  }

  const dims = input.dimensions;
  const domRefs = input.domainRefs;

  // Validate nested P10.18 domain references
  const p5Res = validateP5CustomerIntegrationRef(domRefs.p5CustomerRef, expectedTenantId);
  if (!p5Res.ok) {
    for (const e of p5Res.errors) {
      pushError(
        errors,
        e.code === 'P10CD_CROSS_TENANT_REFERENCE'
          ? P10SalesAttributionErrorCode.CrossTenantReference
          : e.code === 'P10CD_STALE_OR_RETIRED_REFERENCE'
            ? P10SalesAttributionErrorCode.StaleOrIneligibleReference
            : P10SalesAttributionErrorCode.OwnershipViolation,
        `input.domainRefs.${e.path}`,
        e.message,
      );
    }
  }
  if (domRefs.p6SalesRef !== null) {
    const p6Res = validateP6SalesAttributionRef(domRefs.p6SalesRef, expectedTenantId);
    if (!p6Res.ok) {
      for (const e of p6Res.errors) {
        pushError(
          errors,
          e.code === 'P10CD_CROSS_TENANT_REFERENCE'
            ? P10SalesAttributionErrorCode.CrossTenantReference
            : e.code === 'P10CD_FALSE_SALES_ATTRIBUTION'
              ? P10SalesAttributionErrorCode.FalseStageInference
              : P10SalesAttributionErrorCode.OwnershipViolation,
          `input.domainRefs.${e.path}`,
          e.message,
        );
      }
    }
  }
  if (domRefs.p8DeliveryRef !== null) {
    const p8Res = validateP8DeliveryIntegrationRef(domRefs.p8DeliveryRef, expectedTenantId);
    if (!p8Res.ok) {
      for (const e of p8Res.errors) {
        pushError(
          errors,
          e.code === 'P10CD_CROSS_TENANT_REFERENCE'
            ? P10SalesAttributionErrorCode.CrossTenantReference
            : P10SalesAttributionErrorCode.OwnershipViolation,
          `input.domainRefs.${e.path}`,
          e.message,
        );
      }
    }
  }
  if (domRefs.p9VanSalesRef !== null) {
    const p9Res = validateP9VanSalesIntegrationRef(domRefs.p9VanSalesRef, expectedTenantId);
    if (!p9Res.ok) {
      for (const e of p9Res.errors) {
        pushError(
          errors,
          e.code === 'P10CD_CROSS_TENANT_REFERENCE'
            ? P10SalesAttributionErrorCode.CrossTenantReference
            : P10SalesAttributionErrorCode.OwnershipViolation,
          `input.domainRefs.${e.path}`,
          e.message,
        );
      }
    }
  }
  if (domRefs.p11WorkforceRef !== null) {
    const p11Res = validateP11WorkforceIntegrationRef(domRefs.p11WorkforceRef, expectedTenantId);
    if (!p11Res.ok) {
      for (const e of p11Res.errors) {
        pushError(
          errors,
          e.code === 'P10CD_CROSS_TENANT_REFERENCE'
            ? P10SalesAttributionErrorCode.CrossTenantReference
            : P10SalesAttributionErrorCode.StaleOrIneligibleReference,
          `input.domainRefs.${e.path}`,
          e.message,
        );
      }
    }
  }

  // Validate customer tenant & cross-ref consistency
  if (!isRecord(dims.customerRef) || dims.customerRef.tenantId !== expectedTenantId) {
    pushError(
      errors,
      P10SalesAttributionErrorCode.CrossTenantReference,
      'input.dimensions.customerRef.tenantId',
      'Cross-tenant customer reference in attribution dimensions.',
    );
  }
  if (
    isRecord(dims.responsibleEmployeeRef) &&
    dims.responsibleEmployeeRef.tenantId !== expectedTenantId
  ) {
    pushError(
      errors,
      P10SalesAttributionErrorCode.CrossTenantReference,
      'input.dimensions.responsibleEmployeeRef.tenantId',
      'Cross-tenant employee reference in attribution dimensions.',
    );
  }
  if (
    typeof dims.transactionSource !== 'string' ||
    !VALID_TX_SOURCES.has(dims.transactionSource)
  ) {
    pushError(
      errors,
      P10SalesAttributionErrorCode.MalformedInput,
      'input.dimensions.transactionSource',
      `Invalid transactionSource '${String(dims.transactionSource)}'.`,
    );
  }

  // Validate effective interval & transaction timestamps
  if (!isRecord(dims.effectiveInterval)) {
    pushError(
      errors,
      P10SalesAttributionErrorCode.InvalidEffectiveInterval,
      'input.dimensions.effectiveInterval',
      'effectiveInterval object is required.',
    );
    return finalize(null as unknown as P10SalesAttributionEvaluationResult, errors);
  }
  const validFromMs = parseIsoUtcEpochMs(dims.effectiveInterval.validFromUtc);
  const validToMs =
    dims.effectiveInterval.validToUtc === null
      ? null
      : parseIsoUtcEpochMs(dims.effectiveInterval.validToUtc);
  const txOccMs = parseIsoUtcEpochMs(dims.transactionOccurredAtUtc);
  const txRecMs = parseIsoUtcEpochMs(dims.transactionRecordedAtUtc);

  if (validFromMs === null || (dims.effectiveInterval.validToUtc !== null && validToMs === null)) {
    pushError(
      errors,
      P10SalesAttributionErrorCode.InvalidEffectiveInterval,
      'input.dimensions.effectiveInterval',
      'Valid ISO UTC effective interval bounds required.',
    );
  } else if (validToMs !== null && validToMs <= validFromMs) {
    pushError(
      errors,
      P10SalesAttributionErrorCode.InvalidEffectiveInterval,
      'input.dimensions.effectiveInterval.validToUtc',
      'effectiveInterval validToUtc must be strictly greater than validFromUtc.',
    );
  }
  if (txOccMs === null || txRecMs === null) {
    pushError(
      errors,
      P10SalesAttributionErrorCode.TimestampContradiction,
      'input.dimensions.transactionOccurredAtUtc',
      'Valid ISO UTC transactionOccurredAtUtc and transactionRecordedAtUtc required.',
    );
  } else if (txRecMs < txOccMs) {
    pushError(
      errors,
      P10SalesAttributionErrorCode.TimestampContradiction,
      'input.dimensions.transactionRecordedAtUtc',
      'transactionRecordedAtUtc cannot precede transactionOccurredAtUtc.',
    );
  }

  if (
    typeof dims.transactionPeriodKey !== 'string' ||
    !SAFE_PERIOD_KEY_REGEX.test(dims.transactionPeriodKey) ||
    typeof dims.attributionPeriodKey !== 'string' ||
    !SAFE_PERIOD_KEY_REGEX.test(dims.attributionPeriodKey)
  ) {
    pushError(
      errors,
      P10SalesAttributionErrorCode.InvalidEffectiveInterval,
      'input.dimensions.transactionPeriodKey',
      'Valid period keys (YYYY-MM) required.',
    );
  }

  // Validate external fact & false visit-to-sale inference
  let validatedFact: P10AuthoritativeExternalFactRef | null = null;
  const stageKind = input.stageKind as P10AttributionStageKind;
  if (input.externalFact !== null && input.externalFact !== undefined) {
    const fRes = validateExternalFactRef(input.externalFact, expectedTenantId);
    if (!fRes.ok) {
      errors.push(...fRes.errors);
    } else {
      validatedFact = fRes.value;
    }
  }

  if (
    VALID_STAGES.has(stageKind) &&
    P10_COMMERCIAL_OR_FULFILLMENT_STAGES.has(stageKind) &&
    validatedFact === null
  ) {
    pushError(
      errors,
      P10SalesAttributionErrorCode.FalseStageInference,
      'input.externalFact',
      `Stage '${stageKind}' cannot be asserted or inferred from field activity without an authoritative external fact.`,
    );
  }

  if (
    VALID_STAGES.has(stageKind) &&
    P10_FIELD_ACTIVITY_STAGES.has(stageKind) &&
    dims.transactionSource !== 'NONE_ACTIVITY_ONLY'
  ) {
    pushError(
      errors,
      P10SalesAttributionErrorCode.FalseStageInference,
      'input.dimensions.transactionSource',
      `Activity stage '${stageKind}' cannot carry commercial transactionSource '${String(dims.transactionSource)}'.`,
    );
  }

  if (validatedFact !== null && VALID_STAGES.has(stageKind)) {
    const allowedDomains = P10_ATTRIBUTION_STAGE_AUTHORITY_DOMAINS[stageKind];
    if (!allowedDomains.includes(validatedFact.sourceDomain)) {
      pushError(
        errors,
        P10SalesAttributionErrorCode.OwnershipViolation,
        'input.externalFact.sourceDomain',
        `Stage '${stageKind}' cannot be backed by sourceDomain '${validatedFact.sourceDomain}'.`,
      );
    }
  }

  if (
    VALID_STAGES.has(stageKind) &&
    P10_COMMERCIAL_OR_FULFILLMENT_STAGES.has(stageKind) &&
    dims.revenueCounted === true &&
    validatedFact !== null &&
    validatedFact.factKind === 'DELIVERY_TRIP_STOP'
  ) {
    pushError(
      errors,
      P10SalesAttributionErrorCode.OwnershipViolation,
      'input.dimensions.revenueCounted',
      'P8 delivery proof cannot independently be revenueCounted without an authoritative P6/P9 sale fact.',
    );
  }

  // Validate peer external facts (for P9/P6 ownership conflict checks)
  const peerFacts: P10AuthoritativeExternalFactRef[] = [];
  if (Array.isArray(input.claimedPeerExternalFacts)) {
    for (let i = 0; i < input.claimedPeerExternalFacts.length; i += 1) {
      const pRes = validateExternalFactRef(
        input.claimedPeerExternalFacts[i],
        expectedTenantId,
        `input.claimedPeerExternalFacts[${i}]`,
      );
      if (!pRes.ok) {
        errors.push(...pRes.errors);
      } else {
        peerFacts.push(pRes.value);
      }
    }
  }

  if (errors.length > 0) {
    return finalize(null as unknown as P10SalesAttributionEvaluationResult, errors);
  }

  // Deterministic finding & outcome evaluation (never silently chooses a winner)
  const typedInput = input as unknown as P10SalesAttributionInput;
  const tenantId = typedInput.tenantId;
  const detectedAtUtc = typedInput.evaluatedAtUtc;
  const findings: P10ConsistencyFinding[] = [];
  let outcome: P10SalesAttributionOutcome = 'VALID_ATTRIBUTED';
  let resolvedTerritoryId = typedInput.dimensions.territoryId;
  let resolvedAssignmentId = typedInput.dimensions.territoryAssignmentId;
  let resolvedVisitId = typedInput.dimensions.visitId;

  // Check effective-interval membership
  if (
    validFromMs !== null &&
    txOccMs !== null &&
    !isTimestampInHalfOpenInterval(txOccMs, validFromMs, validToMs)
  ) {
    outcome = escalateOutcome(outcome, 'STALE_REFERENCE');
    findings.push(
      makeFinding(
        tenantId,
        'INVALID_EFFECTIVE_INTERVAL',
        'HIGH',
        'BLOCKED_TENANT_OR_VERSION_MISMATCH',
        ['P10'],
        [typedInput.dimensions.territoryId ?? 'territory_none'],
        'transactionOccurredAtUtc falls outside the effectiveInterval [validFromUtc, validToUtc).',
        detectedAtUtc,
        'effective_interval',
      ),
    );
  }

  // Check historical version consistency for territory & beat
  if (
    typedInput.dimensions.territoryId !== null &&
    typedInput.dimensions.currentTerritoryVersionId !== null &&
    typedInput.dimensions.territoryVersionId !== typedInput.dimensions.currentTerritoryVersionId &&
    !typedInput.isHistoricalSnapshot
  ) {
    outcome = escalateOutcome(outcome, 'STALE_REFERENCE');
    findings.push(
      makeFinding(
        tenantId,
        'STALE_TERRITORY_VERSION',
        'HIGH',
        'BLOCKED_TENANT_OR_VERSION_MISMATCH',
        ['P10'],
        [
          typedInput.dimensions.territoryId,
          typedInput.dimensions.territoryVersionId ?? 'null',
          typedInput.dimensions.currentTerritoryVersionId,
        ],
        'Non-historical attribution references a stale territoryVersionId.',
        detectedAtUtc,
        'stale_territory',
      ),
    );
  }

  if (
    typedInput.dimensions.beatId !== null &&
    typedInput.dimensions.currentBeatVersionId !== null &&
    typedInput.dimensions.beatVersionId !== typedInput.dimensions.currentBeatVersionId &&
    !typedInput.isHistoricalSnapshot
  ) {
    outcome = escalateOutcome(outcome, 'STALE_REFERENCE');
    findings.push(
      makeFinding(
        tenantId,
        'STALE_BEAT_VERSION',
        'MEDIUM',
        'BLOCKED_TENANT_OR_VERSION_MISMATCH',
        ['P10'],
        [
          typedInput.dimensions.beatId,
          typedInput.dimensions.beatVersionId ?? 'null',
          typedInput.dimensions.currentBeatVersionId,
        ],
        'Non-historical attribution references a stale beatVersionId.',
        detectedAtUtc,
        'stale_beat',
      ),
    );
  }

  if (
    typedInput.dimensions.territoryLifecycleStatus === 'RETIRED' ||
    typedInput.dimensions.territoryLifecycleStatus === 'SUPERSEDED' ||
    typedInput.dimensions.territoryLifecycleStatus === 'DRAFT'
  ) {
    if (!typedInput.isHistoricalSnapshot || typedInput.dimensions.territoryLifecycleStatus === 'DRAFT') {
      outcome = escalateOutcome(outcome, 'STALE_REFERENCE');
      findings.push(
        makeFinding(
          tenantId,
          'STALE_TERRITORY_VERSION',
          'HIGH',
          'BLOCKED_TENANT_OR_VERSION_MISMATCH',
          ['P10'],
          [typedInput.dimensions.territoryId ?? 'territory_none'],
          `Territory lifecycle '${typedInput.dimensions.territoryLifecycleStatus}' is not eligible for active attribution.`,
          detectedAtUtc,
          'territory_lifecycle',
        ),
      );
    }
  }

  // Check P11 unresolved external ref transparency
  if (typedInput.domainRefs.p11WorkforceRef !== null) {
    findings.push(
      makeFinding(
        tenantId,
        'UNRESOLVED_P11_EMPLOYEE_REF',
        'INFO',
        'NO_ACTION_INFORMATIONAL',
        ['P11', 'P10'],
        [typedInput.domainRefs.p11WorkforceRef.linkId],
        'P11 has no canonical contract in this repo; employee reference remains unresolved read-only.',
        detectedAtUtc,
        'p11_unresolved',
      ),
    );
  }

  // Check territory reassignment & conflicting PRIMARY owners at transactionOccurredAtUtc
  const activePrimariesAtTx = [];
  for (const cand of typedInput.territoryCandidates) {
    if (cand.tenantId !== expectedTenantId) {
      outcome = escalateOutcome(outcome, 'CONFLICTING');
      findings.push(
        makeFinding(
          tenantId,
          'CROSS_TENANT_REFERENCE',
          'CRITICAL',
          'BLOCKED_TENANT_OR_VERSION_MISMATCH',
          ['P10'],
          [cand.assignmentId],
          'Cross-tenant territory ownership candidate rejected.',
          detectedAtUtc,
          cand.assignmentId,
        ),
      );
      continue;
    }
    const cFrom = parseIsoUtcEpochMs(cand.effectiveInterval.validFromUtc);
    const cTo =
      cand.effectiveInterval.validToUtc === null
        ? null
        : parseIsoUtcEpochMs(cand.effectiveInterval.validToUtc);
    if (cFrom === null || (cand.effectiveInterval.validToUtc !== null && cTo === null) || (cTo !== null && cTo <= cFrom)) {
      outcome = escalateOutcome(outcome, 'STALE_REFERENCE');
      findings.push(
        makeFinding(
          tenantId,
          'INVALID_EFFECTIVE_INTERVAL',
          'HIGH',
          'DATA_CORRECTION_REQUIRED',
          ['P10'],
          [cand.assignmentId],
          'Territory candidate has invalid effectiveInterval.',
          detectedAtUtc,
          `cand_${cand.assignmentId}`,
        ),
      );
      continue;
    }
    if (
      cand.lifecycleStatus === 'ACTIVE' &&
      cand.classification === 'PRIMARY' &&
      txOccMs !== null &&
      isTimestampInHalfOpenInterval(txOccMs, cFrom, cTo)
    ) {
      activePrimariesAtTx.push({ cand, cFrom, cTo });
    }
  }

  if (activePrimariesAtTx.length > 1) {
    // Check if they truly overlap (they all contain txOccMs, so they necessarily overlap)
    let overlaps = false;
    for (let i = 0; i < activePrimariesAtTx.length; i += 1) {
      for (let j = i + 1; j < activePrimariesAtTx.length; j += 1) {
        if (
          intervalsOverlapHalfOpen(
            activePrimariesAtTx[i].cFrom,
            activePrimariesAtTx[i].cTo,
            activePrimariesAtTx[j].cFrom,
            activePrimariesAtTx[j].cTo,
          )
        ) {
          overlaps = true;
        }
      }
    }
    if (overlaps) {
      outcome = escalateOutcome(outcome, 'CONFLICTING');
      resolvedTerritoryId = null;
      resolvedAssignmentId = null;
      findings.push(
        makeFinding(
          tenantId,
          'CONFLICTING_TERRITORY_OWNERSHIP',
          'CRITICAL',
          'BLOCKED_OWNERSHIP_CONFLICT',
          ['P10'],
          activePrimariesAtTx.map((p) => p.cand.assignmentId),
          'Multiple active PRIMARY territory assignments overlap at transactionOccurredAtUtc; P10 never silently chooses a winner.',
          detectedAtUtc,
          'conflicting_primary',
        ),
      );
    }
  } else if (
    typedInput.scenarioKind === 'TERRITORY_REASSIGNMENT' &&
    activePrimariesAtTx.length === 1
  ) {
    const ownerAtTx = activePrimariesAtTx[0].cand;
    if (
      typedInput.dimensions.territoryId !== null &&
      typedInput.dimensions.territoryId !== ownerAtTx.territoryId
    ) {
      outcome = escalateOutcome(outcome, 'RECONCILIATION_REQUIRED');
      findings.push(
        makeFinding(
          tenantId,
          'TERRITORY_REASSIGNMENT_HISTORY',
          'HIGH',
          'MANUAL_RECONCILIATION_REQUIRED',
          ['P10'],
          [typedInput.dimensions.territoryId, ownerAtTx.territoryId, ownerAtTx.assignmentId],
          'Attributed territory differs from active PRIMARY owner at transactionOccurredAtUtc.',
          detectedAtUtc,
          'reassignment_mismatch',
        ),
      );
    }
  } else if (
    typedInput.territoryCandidates.length === 0 &&
    typedInput.dimensions.territoryId === null &&
    validatedFact !== null
  ) {
    outcome = escalateOutcome(outcome, 'UNATTRIBUTED');
  }

  // Check multiple visits ambiguity & missing visit handling
  const matchingVisits = typedInput.visitCandidates.filter(
    (v) => v.tenantId === expectedTenantId && v.customerId === typedInput.dimensions.customerRef.customerId,
  );
  const explicitlyLinkedVisits = matchingVisits.filter((v) => v.explicitlyLinkedToFact);
  if (typedInput.visitCandidates.some((v) => v.tenantId !== expectedTenantId)) {
    outcome = escalateOutcome(outcome, 'CONFLICTING');
    findings.push(
      makeFinding(
        tenantId,
        'CROSS_TENANT_REFERENCE',
        'CRITICAL',
        'BLOCKED_TENANT_OR_VERSION_MISMATCH',
        ['P10'],
        typedInput.visitCandidates
          .filter((v) => v.tenantId !== expectedTenantId)
          .map((v) => v.visitId),
        'Cross-tenant visit candidate detected.',
        detectedAtUtc,
        'visit_cross_tenant',
      ),
    );
  }
  if (explicitlyLinkedVisits.length > 1) {
    outcome = escalateOutcome(outcome, 'AMBIGUOUS');
    resolvedVisitId = null;
    findings.push(
      makeFinding(
        tenantId,
        'AMBIGUOUS_MULTIPLE_VISITS',
        'HIGH',
        'MANUAL_RECONCILIATION_REQUIRED',
        ['P10'],
        explicitlyLinkedVisits.map((v) => v.visitId),
        'Multiple visits are explicitly linked to the same fact; manual disambiguation required.',
        detectedAtUtc,
        'multi_linked_visits',
      ),
    );
  } else if (matchingVisits.length > 1 && explicitlyLinkedVisits.length === 0) {
    outcome = escalateOutcome(outcome, 'AMBIGUOUS');
    resolvedVisitId = null;
    findings.push(
      makeFinding(
        tenantId,
        'AMBIGUOUS_MULTIPLE_VISITS',
        'MEDIUM',
        'MANUAL_RECONCILIATION_REQUIRED',
        ['P10'],
        matchingVisits.map((v) => v.visitId),
        'Multiple candidate visits exist with no explicit link to the external fact; P10 never silently chooses a visit.',
        detectedAtUtc,
        'multi_unlinked_visits',
      ),
    );
  } else if (
    validatedFact !== null &&
    matchingVisits.length === 0 &&
    typedInput.dimensions.visitId === null
  ) {
    outcome = escalateOutcome(
      outcome,
      typedInput.dimensions.territoryId === null ? 'UNATTRIBUTED' : outcome,
    );
    findings.push(
      makeFinding(
        tenantId,
        'MISSING_FIELD_VISIT',
        'LOW',
        'NO_ACTION_INFORMATIONAL',
        ['P10', validatedFact.sourceDomain],
        [validatedFact.externalFactId],
        'Authoritative transaction has no linked field visit; P10 never fabricates a visit.',
        detectedAtUtc,
        'missing_visit',
      ),
    );
  }

  // Check P9 vs P6 ownership conflicts
  if (validatedFact !== null && peerFacts.length > 0) {
    for (const peer of peerFacts) {
      const p9VsP6 =
        (validatedFact.sourceDomain === 'P9' && peer.sourceDomain === 'P6') ||
        (validatedFact.sourceDomain === 'P6' && peer.sourceDomain === 'P9');
      const unlinkedConflict =
        validatedFact.correlatedPeerFactRef !== peer.externalFactId &&
        peer.correlatedPeerFactRef !== validatedFact.externalFactId;
      if (p9VsP6 && unlinkedConflict) {
        outcome = escalateOutcome(outcome, 'CONFLICTING');
        findings.push(
          makeFinding(
            tenantId,
            'P9_P6_OWNERSHIP_CONFLICT',
            'CRITICAL',
            'BLOCKED_OWNERSHIP_CONFLICT',
            ['P6', 'P9', 'P10'],
            [validatedFact.externalFactId, peer.externalFactId],
            'Both P6 and P9 claim ownership of the commercial transaction without an explicit correlation link.',
            detectedAtUtc,
            `p9p6_${peer.externalFactId}`,
          ),
        );
      }
    }
  }

  // Delayed transaction detection
  if (txOccMs !== null && txRecMs !== null) {
    const delaySec = Math.floor((txRecMs - txOccMs) / 1000);
    if (delaySec > typedInput.delayThresholdSeconds) {
      const hasReason = isSafeText(
        typedInput.delayReason,
        3,
        P10_SALES_ATTRIBUTION_MAX_TEXT_LENGTH,
      );
      if (!hasReason) {
        outcome = escalateOutcome(outcome, 'RECONCILIATION_REQUIRED');
      }
      findings.push(
        makeFinding(
          tenantId,
          'DELAYED_TRANSACTION_RECORDING',
          hasReason ? 'LOW' : 'MEDIUM',
          hasReason ? 'NO_ACTION_INFORMATIONAL' : 'MANUAL_RECONCILIATION_REQUIRED',
          validatedFact ? [validatedFact.sourceDomain, 'P10'] : ['P10'],
          [validatedFact ? validatedFact.externalFactId : 'no_fact'],
          `Transaction recording delayed by ${delaySec}s (threshold ${typedInput.delayThresholdSeconds}s).`,
          detectedAtUtc,
          'delayed_tx',
        ),
      );
    }
  }

  // Cross-period transaction handling
  if (typedInput.dimensions.transactionPeriodKey !== typedInput.dimensions.attributionPeriodKey) {
    const isReturn =
      validatedFact !== null && RETURN_FACT_KINDS.has(validatedFact.factKind);
    if (!typedInput.historicalPeriodAdjustmentApproved) {
      outcome = escalateOutcome(outcome, 'RECONCILIATION_REQUIRED');
    }
    findings.push(
      makeFinding(
        tenantId,
        isReturn ? 'RETURN_CROSS_PERIOD' : 'CROSS_PERIOD_TRANSACTION',
        typedInput.historicalPeriodAdjustmentApproved ? 'INFO' : 'HIGH',
        typedInput.historicalPeriodAdjustmentApproved
          ? 'NO_ACTION_INFORMATIONAL'
          : 'MANUAL_RECONCILIATION_REQUIRED',
        validatedFact ? [validatedFact.sourceDomain, 'P10'] : ['P10'],
        [
          typedInput.dimensions.transactionPeriodKey,
          typedInput.dimensions.attributionPeriodKey,
        ],
        `Transaction period '${typedInput.dimensions.transactionPeriodKey}' differs from attribution period '${typedInput.dimensions.attributionPeriodKey}'.`,
        detectedAtUtc,
        'cross_period',
      ),
    );
  }

  // Legitimate multiple servicing transparency note
  if (
    validatedFact !== null &&
    !typedInput.dimensions.revenueCounted &&
    typedInput.dimensions.assignmentClassification !== null &&
    typedInput.dimensions.assignmentClassification !== 'PRIMARY'
  ) {
    findings.push(
      makeFinding(
        tenantId,
        'LEGITIMATE_MULTIPLE_SERVICING',
        'INFO',
        'NO_ACTION_INFORMATIONAL',
        ['P10', validatedFact.sourceDomain],
        [validatedFact.externalFactId, typedInput.dimensions.assignmentClassification],
        'Non-revenue-counted servicing attribution recorded alongside primary owner.',
        detectedAtUtc,
        'multi_servicing',
      ),
    );
  }

  return finalize(
    Object.freeze({
      outcome,
      scenarioKind: typedInput.scenarioKind,
      resolvedTerritoryId,
      resolvedAssignmentId,
      resolvedVisitId,
      findings: Object.freeze(findings),
      autoResolvedConflict: false as const,
      mutatesSourceDomainRecords: false as const,
    }),
    errors,
  );
}

// ---------------------------------------------------------------------------
// 4. Attribution Record & Supersession / Correction History Validators
// ---------------------------------------------------------------------------

export function validateConsistencyFinding(
  finding: unknown,
  expectedTenantId: string,
  pathPrefix = 'finding',
): P10SalesAttributionResult<P10ConsistencyFinding> {
  const errors: P10SalesAttributionError[] = [];
  if (!scanHostileInput(finding, pathPrefix, errors)) {
    return finalize(null as unknown as P10ConsistencyFinding, errors);
  }
  if (!isRecord(finding)) {
    pushError(errors, P10SalesAttributionErrorCode.MalformedInput, pathPrefix, 'Object required.');
    return finalize(null as unknown as P10ConsistencyFinding, errors);
  }
  if (!isPrefixedId(finding.findingId, P10_CONSISTENCY_FINDING_ID_PREFIX)) {
    pushError(
      errors,
      P10SalesAttributionErrorCode.InvalidIdentifier,
      `${pathPrefix}.findingId`,
      `findingId must start with '${P10_CONSISTENCY_FINDING_ID_PREFIX}'.`,
    );
  }
  if (finding.tenantId !== expectedTenantId) {
    pushError(
      errors,
      P10SalesAttributionErrorCode.CrossTenantReference,
      `${pathPrefix}.tenantId`,
      'Cross-tenant consistency finding rejected.',
    );
  }
  if (typeof finding.severity !== 'string' || !VALID_SEVERITIES.has(finding.severity)) {
    pushError(
      errors,
      P10SalesAttributionErrorCode.InvalidFinding,
      `${pathPrefix}.severity`,
      `Invalid severity '${String(finding.severity)}'.`,
    );
  }
  if (
    typeof finding.remediationClassification !== 'string' ||
    !VALID_REMEDIATIONS.has(finding.remediationClassification)
  ) {
    pushError(
      errors,
      P10SalesAttributionErrorCode.InvalidFinding,
      `${pathPrefix}.remediationClassification`,
      `Invalid remediationClassification '${String(finding.remediationClassification)}'.`,
    );
  }
  if (!Array.isArray(finding.sourceDomains) || finding.sourceDomains.length === 0) {
    pushError(
      errors,
      P10SalesAttributionErrorCode.InvalidFinding,
      `${pathPrefix}.sourceDomains`,
      'At least one valid sourceDomain required.',
    );
  } else {
    for (const d of finding.sourceDomains) {
      if (typeof d !== 'string' || !(d in P10_DOMAIN_OWNERSHIP_MATRIX)) {
        pushError(
          errors,
          P10SalesAttributionErrorCode.OwnershipViolation,
          `${pathPrefix}.sourceDomains`,
          `Unknown domain '${String(d)}'.`,
        );
      }
    }
  }
  if (!isSafeText(finding.summary, 3, P10_SALES_ATTRIBUTION_MAX_TEXT_LENGTH)) {
    pushError(
      errors,
      P10SalesAttributionErrorCode.InvalidFinding,
      `${pathPrefix}.summary`,
      'Valid summary text required.',
    );
  }
  if (!isValidIsoUtcTimestamp(finding.detectedAtUtc)) {
    pushError(
      errors,
      P10SalesAttributionErrorCode.TimestampContradiction,
      `${pathPrefix}.detectedAtUtc`,
      'Valid ISO UTC detectedAtUtc required.',
    );
  }
  if (
    finding.mutatesSourceRecords !== false ||
    finding.autoResolvesConflict !== false ||
    finding.concludesFraudOrMisconduct !== false
  ) {
    pushError(
      errors,
      P10SalesAttributionErrorCode.AuthorityBoundaryViolation,
      pathPrefix,
      'Consistency finding boundary flags tampered.',
    );
  }
  return finalize(finding as unknown as P10ConsistencyFinding, errors);
}

export function validateSalesAttributionRecord(
  record: unknown,
  expectedTenantId: string,
): P10SalesAttributionResult<P10SalesAttributionRecord> {
  const errors: P10SalesAttributionError[] = [];
  if (!scanHostileInput(record, 'record', errors)) {
    return finalize(null as unknown as P10SalesAttributionRecord, errors);
  }
  if (!isRecord(record)) {
    pushError(errors, P10SalesAttributionErrorCode.MalformedInput, 'record', 'Object required.');
    return finalize(null as unknown as P10SalesAttributionRecord, errors);
  }
  if (record.contractVersion !== P10_SALES_ATTRIBUTION_CONTRACT_VERSION) {
    pushError(
      errors,
      P10SalesAttributionErrorCode.UnsupportedContractVersion,
      'record.contractVersion',
      `Expected '${P10_SALES_ATTRIBUTION_CONTRACT_VERSION}'.`,
    );
  }
  if (!isPrefixedId(record.attributionId, P10_SALES_ATTRIBUTION_ID_PREFIX)) {
    pushError(
      errors,
      P10SalesAttributionErrorCode.InvalidIdentifier,
      'record.attributionId',
      `attributionId must start with '${P10_SALES_ATTRIBUTION_ID_PREFIX}'.`,
    );
  }
  if (!isPrefixedId(record.attributionVersionId, P10_SALES_ATTRIBUTION_VERSION_ID_PREFIX)) {
    pushError(
      errors,
      P10SalesAttributionErrorCode.InvalidIdentifier,
      'record.attributionVersionId',
      `attributionVersionId must start with '${P10_SALES_ATTRIBUTION_VERSION_ID_PREFIX}'.`,
    );
  }
  if (
    record.supersedesAttributionVersionId !== null &&
    !isPrefixedId(record.supersedesAttributionVersionId, P10_SALES_ATTRIBUTION_VERSION_ID_PREFIX)
  ) {
    pushError(
      errors,
      P10SalesAttributionErrorCode.InvalidSupersession,
      'record.supersedesAttributionVersionId',
      'Invalid supersedesAttributionVersionId.',
    );
  }
  if (
    typeof record.revisionNumber !== 'number' ||
    !Number.isInteger(record.revisionNumber) ||
    record.revisionNumber < 1
  ) {
    pushError(
      errors,
      P10SalesAttributionErrorCode.MalformedInput,
      'record.revisionNumber',
      'revisionNumber must be a positive integer.',
    );
  } else if (record.revisionNumber > 1 && record.supersedesAttributionVersionId === null) {
    pushError(
      errors,
      P10SalesAttributionErrorCode.InvalidSupersession,
      'record.supersedesAttributionVersionId',
      'Revisions > 1 must reference supersedesAttributionVersionId.',
    );
  }
  if (
    typeof record.decisionStatus !== 'string' ||
    !VALID_DECISION_STATUSES.has(record.decisionStatus)
  ) {
    pushError(
      errors,
      P10SalesAttributionErrorCode.MalformedInput,
      'record.decisionStatus',
      `Invalid decisionStatus '${String(record.decisionStatus)}'.`,
    );
  }
  if (record.tenantId !== expectedTenantId) {
    pushError(
      errors,
      P10SalesAttributionErrorCode.CrossTenantReference,
      'record.tenantId',
      'Cross-tenant attribution record rejected.',
    );
  }
  if (typeof record.outcome !== 'string' || !VALID_OUTCOMES.has(record.outcome)) {
    pushError(
      errors,
      P10SalesAttributionErrorCode.MalformedInput,
      'record.outcome',
      `Invalid outcome '${String(record.outcome)}'.`,
    );
  }
  if (record.actorKind === ActorKind.AiAgent) {
    pushError(
      errors,
      P10SalesAttributionErrorCode.AiActorForbidden,
      'record.actorKind',
      'AI agents cannot author sales attribution records.',
    );
  }
  if (
    record.preservesOriginalDecision !== true ||
    record.preservesEvidenceHistory !== true ||
    record.mutatesSourceDomainRecords !== false ||
    record.autoResolvedConflict !== false ||
    record.infersSaleFromVisitWithoutEvidence !== false
  ) {
    pushError(
      errors,
      P10SalesAttributionErrorCode.AuthorityBoundaryViolation,
      'record',
      'Attribution record authority/history boundary flags tampered.',
    );
  }
  const evalMs = parseIsoUtcEpochMs(record.evaluatedAtUtc);
  const recMs = parseIsoUtcEpochMs(record.recordedAtUtc);
  if (evalMs === null || recMs === null || recMs < evalMs) {
    pushError(
      errors,
      P10SalesAttributionErrorCode.TimestampContradiction,
      'record.recordedAtUtc',
      'Valid timestamps with recordedAtUtc >= evaluatedAtUtc are required.',
    );
  }
  if (record.externalFact !== null) {
    const fRes = validateExternalFactRef(record.externalFact, expectedTenantId);
    if (!fRes.ok) errors.push(...fRes.errors);
  } else if (
    typeof record.stageKind === 'string' &&
    P10_COMMERCIAL_OR_FULFILLMENT_STAGES.has(record.stageKind as P10AttributionStageKind)
  ) {
    pushError(
      errors,
      P10SalesAttributionErrorCode.FalseStageInference,
      'record.externalFact',
      `Commercial/fulfillment stage '${record.stageKind}' requires an authoritative externalFact.`,
    );
  }
  if (!Array.isArray(record.findings) || record.findings.length > P10_SALES_ATTRIBUTION_MAX_FINDINGS) {
    pushError(
      errors,
      P10SalesAttributionErrorCode.InvalidFinding,
      'record.findings',
      'findings must be a bounded array.',
    );
  } else {
    for (let i = 0; i < record.findings.length; i += 1) {
      const cfRes = validateConsistencyFinding(
        record.findings[i],
        expectedTenantId,
        `record.findings[${i}]`,
      );
      if (!cfRes.ok) errors.push(...cfRes.errors);
    }
  }
  const concRes = validateP10ConcurrencyMetadata(record.concurrency);
  if (!concRes.ok) {
    pushError(
      errors,
      P10SalesAttributionErrorCode.FoundationValidationFailed,
      'record.concurrency',
      concRes.errors.map((e) => e.message).join('; '),
    );
  }
  const traceRes = validateP10TraceContext(record.trace);
  if (!traceRes.ok) {
    pushError(
      errors,
      P10SalesAttributionErrorCode.FoundationValidationFailed,
      'record.trace',
      traceRes.errors.map((e) => e.message).join('; '),
    );
  }
  if (
    typeof record.decisionFingerprint !== 'string' ||
    !FP_REGEX.test(record.decisionFingerprint)
  ) {
    pushError(
      errors,
      P10SalesAttributionErrorCode.FingerprintMismatch,
      'record.decisionFingerprint',
      'Invalid decisionFingerprint format.',
    );
  } else if (errors.length === 0) {
    const computed = computeAttributionFingerprint(record as unknown as P10SalesAttributionRecord);
    if (record.decisionFingerprint !== computed) {
      pushError(
        errors,
        P10SalesAttributionErrorCode.FingerprintMismatch,
        'record.decisionFingerprint',
        'decisionFingerprint does not match canonical attribution decision payload.',
      );
    }
  }
  return finalize(record as unknown as P10SalesAttributionRecord, errors);
}

export function validateAttributionSupersession(
  prior: P10SalesAttributionRecord,
  replacement: P10SalesAttributionRecord,
  expectedTenantId: string,
): P10SalesAttributionResult<true> {
  const errors: P10SalesAttributionError[] = [];
  const priorRes = validateSalesAttributionRecord(prior, expectedTenantId);
  if (!priorRes.ok) errors.push(...priorRes.errors);
  const repRes = validateSalesAttributionRecord(replacement, expectedTenantId);
  if (!repRes.ok) errors.push(...repRes.errors);
  if (errors.length > 0) return finalize(true, errors);

  if (prior.tenantId !== replacement.tenantId || prior.attributionId !== replacement.attributionId) {
    pushError(
      errors,
      P10SalesAttributionErrorCode.InvalidSupersession,
      'replacement.attributionId',
      'Supersession must preserve tenantId and attributionId.',
    );
  }
  if (prior.decisionStatus === 'SUPERSEDED') {
    pushError(
      errors,
      P10SalesAttributionErrorCode.SilentHistoryRewrite,
      'prior.decisionStatus',
      'Cannot supersede an already SUPERSEDED attribution version.',
    );
  }
  if (
    replacement.attributionVersionId === prior.attributionVersionId ||
    replacement.supersedesAttributionVersionId !== prior.attributionVersionId ||
    replacement.revisionNumber !== prior.revisionNumber + 1
  ) {
    pushError(
      errors,
      P10SalesAttributionErrorCode.InvalidSupersession,
      'replacement.supersedesAttributionVersionId',
      'Replacement must advance revisionNumber by 1, use a new attributionVersionId, and link supersedesAttributionVersionId to prior.',
    );
  }
  if (
    !isSafeText(replacement.correctionReason, 3, P10_SALES_ATTRIBUTION_MAX_TEXT_LENGTH) ||
    !isSafeText(replacement.correctionSourceRef, 3, 160)
  ) {
    pushError(
      errors,
      P10SalesAttributionErrorCode.MissingProvenance,
      'replacement.correctionReason',
      'Supersession requires explicit correctionReason and correctionSourceRef.',
    );
  }
  const priorRecMs = parseIsoUtcEpochMs(prior.recordedAtUtc);
  const repRecMs = parseIsoUtcEpochMs(replacement.recordedAtUtc);
  if (priorRecMs === null || repRecMs === null || repRecMs < priorRecMs) {
    pushError(
      errors,
      P10SalesAttributionErrorCode.TimestampContradiction,
      'replacement.recordedAtUtc',
      'Replacement recordedAtUtc cannot precede prior recordedAtUtc.',
    );
  }
  // Preserve all original evidence refs (append-only evidence history)
  const replacementEvidence = new Set(replacement.evidenceRefs);
  for (const ev of prior.evidenceRefs) {
    if (!replacementEvidence.has(ev)) {
      pushError(
        errors,
        P10SalesAttributionErrorCode.EvidenceLossForbidden,
        'replacement.evidenceRefs',
        `Supersession dropped prior evidence reference '${ev}'.`,
      );
    }
  }
  // Prevent silently rewriting the underlying external fact without reversal
  if (prior.decisionStatus !== 'REVERSED') {
    const priorFactKey = prior.externalFact ? buildExternalFactKey(prior.externalFact) : null;
    const repFactKey = replacement.externalFact
      ? buildExternalFactKey(replacement.externalFact)
      : null;
    if (priorFactKey !== repFactKey) {
      pushError(
        errors,
        P10SalesAttributionErrorCode.SilentHistoryRewrite,
        'replacement.externalFact',
        'Cannot silently swap externalFact in a supersession without explicit reversal.',
      );
    }
    if (
      prior.dimensions.transactionOccurredAtUtc !== replacement.dimensions.transactionOccurredAtUtc
    ) {
      pushError(
        errors,
        P10SalesAttributionErrorCode.SilentHistoryRewrite,
        'replacement.dimensions.transactionOccurredAtUtc',
        'Cannot silently alter transactionOccurredAtUtc during supersession.',
      );
    }
  }

  return finalize(true, errors);
}
