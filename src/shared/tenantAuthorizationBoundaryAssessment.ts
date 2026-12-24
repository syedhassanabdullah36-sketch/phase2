/**
 * DISTROVA — P3.10.7 Pure, Deterministic, Non-Persistent Tenant & Authorization Boundary Assessment.
 *
 * Evaluates tenant isolation and authorization-boundary consistency across P3.10.2–P3.10.6
 * without replacing existing authentication, authorization, RBAC, or tenant-security engines.
 *
 * STRICT BOUNDARIES:
 * - Pure, deterministic, read-only, non-persistent security assessment ONLY.
 * - Never treats caller-supplied identifiers as authenticated identity merely because
 *   they are syntactically valid.
 * - A missing authorization proof NEVER produces `PASS`.
 * - Preserves `MW-GAP-10` and `P3.5 HIGH-01` honestly as OPEN/UNRESOLVED.
 * - Redacts sensitive identifier values from diagnostic text where appropriate.
 * - Zero `Date.now()`, zero `new Date()`, zero `Math.random()`, zero `.localeCompare()`,
 *   zero `process.env`, zero credentials/secrets, zero DB/API/network/filesystem access.
 */

import { AiAuthorityLevel } from './constants.ts';
import {
  CROSS_DOMAIN_INTEGRATION_CONTRACT_VERSION,
  CROSS_DOMAIN_INTEGRATION_NON_CLAIMS,
  PRESERVED_OPEN_BLOCKERS,
  UNSUPPORTED_SOURCE_FIELDS_AND_GAPS,
  IntegrationSourceDomain,
  type CrossDomainIntegrationNonClaims,
} from './crossDomainIntegrationContracts.ts';
import {
  DOMAIN_DEPENDENCY_GRAPH_VERSION,
  HISTORICAL_OBSERVATIONS,
  type HistoricalObservationRecord,
} from './domainDependencyGraph.ts';
import { INVENTORY_RECONCILIATION_ENVELOPE_VERSION } from './inventoryReconciliationEnvelope.ts';
import { WRCC_CONTRACT_VERSION } from './warehouseReservationCustodyConsistency.ts';
import { VCEC_CONTRACT_VERSION } from './valuationCostEvidenceConsistency.ts';
import {
  FORBIDDEN_PROTOTYPE_KEYS,
  parseStrictIsoTimestamp,
} from './inventoryEvidenceContracts.ts';
import { ActorKind, type AuthPrincipal, type TenantContext, type TenantId } from './security.ts';
import type { WarehouseAccessGrant } from './securityTenantIsolationContracts.ts';
import { validateWarehouseId, type WarehouseId } from './warehouse.ts';

// ---------------------------------------------------------------------------
// 1. Version, Status Precedence & Non-Claims
// ---------------------------------------------------------------------------

export const TABA_CONTRACT_VERSION = 'p3.10.7.v1' as const;
export const MAX_TABA_FINDINGS = 200 as const;
export const MAX_TABA_COLLECTION_SIZE = 200 as const;
export const MAX_TABA_NESTING_DEPTH = 10 as const;
export const MAX_TABA_TOTAL_NODES = 5_000 as const;

export type TabaStatus = 'FAIL' | 'UNVERIFIED' | 'UNSUPPORTED' | 'INCOMPLETE' | 'PASS';

/**
 * Deterministic status precedence (highest severity first).
 * PASS is returned ONLY when zero findings trigger any higher rank.
 */
export const TABA_STATUS_PRECEDENCE: readonly TabaStatus[] = Object.freeze([
  'FAIL',
  'UNVERIFIED',
  'UNSUPPORTED',
  'INCOMPLETE',
  'PASS',
]);

export type TrustProvenanceClass =
  | 'SERVER_VERIFIED_AUTH_TOKEN'
  | 'HEADER_UNVERIFIED'
  | 'CALLER_SUPPLIED_UNTRUSTED'
  | 'MISSING';

export type TabaSeverity = 'critical' | 'high' | 'medium' | 'low' | 'info';

export interface TabaNonClaims extends CrossDomainIntegrationNonClaims {
  readonly baseIntegrationContractVersion: typeof CROSS_DOMAIN_INTEGRATION_CONTRACT_VERSION;
  readonly baseDependencyGraphVersion: typeof DOMAIN_DEPENDENCY_GRAPH_VERSION;
  readonly baseReconciliationEnvelopeVersion: typeof INVENTORY_RECONCILIATION_ENVELOPE_VERSION;
  readonly baseWrccContractVersion: typeof WRCC_CONTRACT_VERSION;
  readonly baseVcecContractVersion: typeof VCEC_CONTRACT_VERSION;
  readonly replacesAuthenticationEngine: false;
  readonly replacesAuthorizationOrRbacEngine: false;
  readonly activatesPolicyOrRbac: false;
  readonly mwGap10Resolved: false;
  readonly p35High01Resolved: false;
  readonly persistsAuditSink: false;
}

export const TABA_NON_CLAIMS: TabaNonClaims = Object.freeze({
  ...CROSS_DOMAIN_INTEGRATION_NON_CLAIMS,
  aiAuthorityLevel: AiAuthorityLevel.AdvisoryOnly,
  baseIntegrationContractVersion: CROSS_DOMAIN_INTEGRATION_CONTRACT_VERSION,
  baseDependencyGraphVersion: DOMAIN_DEPENDENCY_GRAPH_VERSION,
  baseReconciliationEnvelopeVersion: INVENTORY_RECONCILIATION_ENVELOPE_VERSION,
  baseWrccContractVersion: WRCC_CONTRACT_VERSION,
  baseVcecContractVersion: VCEC_CONTRACT_VERSION,
  replacesAuthenticationEngine: false,
  replacesAuthorizationOrRbacEngine: false,
  activatesPolicyOrRbac: false,
  mwGap10Resolved: false,
  p35High01Resolved: false,
  persistsAuditSink: false,
});

// ---------------------------------------------------------------------------
// 2. Finding Codes & Input/Output Contracts
// ---------------------------------------------------------------------------

export enum TabaFindingCode {
  MalformedInput = 'TABA_MALFORMED_INPUT',
  UnsafeObjectStructure = 'TABA_UNSAFE_OBJECT_STRUCTURE',
  PrototypePollutionKey = 'TABA_PROTOTYPE_POLLUTION_KEY',
  StructureLimitExceeded = 'TABA_STRUCTURE_LIMIT_EXCEEDED',
  CollectionLimitExceeded = 'TABA_COLLECTION_LIMIT_EXCEEDED',
  UnsupportedContractVersion = 'TABA_UNSUPPORTED_CONTRACT_VERSION',
  InvalidIdentifier = 'TABA_INVALID_IDENTIFIER',
  MissingTenantContext = 'TABA_MISSING_TENANT_CONTEXT',
  UntrustedTenantContext = 'TABA_UNTRUSTED_TENANT_CONTEXT',
  CallerControlledContextClaim = 'TABA_CALLER_CONTROLLED_CONTEXT_CLAIM',
  TenantIdSpoofingDetected = 'TABA_TENANT_ID_SPOOFING_DETECTED',
  CrossTenantEvidenceInjection = 'TABA_CROSS_TENANT_EVIDENCE_INJECTION',
  ActorTenantConflict = 'TABA_ACTOR_TENANT_CONFLICT',
  AiPrivilegeEscalationAttempt = 'TABA_AI_PRIVILEGE_ESCALATION_ATTEMPT',
  MissingWarehouseAuthorization = 'TABA_MISSING_WAREHOUSE_AUTHORIZATION',
  WarehouseAccessUnavailable = 'TABA_WAREHOUSE_ACCESS_UNAVAILABLE',
  WarehouseScopeEscalation = 'TABA_WAREHOUSE_SCOPE_ESCALATION',
  WarehouseGrantTenantMismatch = 'TABA_WAREHOUSE_GRANT_TENANT_MISMATCH',
  DuplicateAuthorizationGrant = 'TABA_DUPLICATE_AUTHORIZATION_GRANT',
  ConflictingAuthorizationGrant = 'TABA_CONFLICTING_AUTHORIZATION_GRANT',
  MissingReservationWarehouseId = 'TABA_MISSING_RESERVATION_WAREHOUSE_ID',
  CrossTenantCustodyReference = 'TABA_CROSS_TENANT_CUSTODY_REFERENCE',
  VehicleOwnershipAssumption = 'TABA_VEHICLE_OWNERSHIP_ASSUMPTION',
  UnauthorizedAuthorityReplacement = 'TABA_UNAUTHORIZED_AUTHORITY_REPLACEMENT',
  UnsupportedPrivilegeEscalation = 'TABA_UNSUPPORTED_PRIVILEGE_ESCALATION',
  StaleAuthorizationEvidence = 'TABA_STALE_AUTHORIZATION_EVIDENCE',
  FutureDatedAuthorizationEvidence = 'TABA_FUTURE_DATED_AUTHORIZATION_EVIDENCE',
  IncompleteAuthorizationEvidence = 'TABA_INCOMPLETE_AUTHORIZATION_EVIDENCE',
  InvalidTimestamp = 'TABA_INVALID_TIMESTAMP',
  UnverifiedReferenceTime = 'TABA_UNVERIFIED_REFERENCE_TIME',
  UnsupportedBoundaryComparison = 'TABA_UNSUPPORTED_BOUNDARY_COMPARISON',
}

export interface TabaFinding {
  readonly findingId: string;
  readonly code: TabaFindingCode;
  readonly statusImpact: TabaStatus;
  readonly severity: TabaSeverity;
  readonly severityJustification: string;
  readonly rule: string;
  readonly sourceRefId: string | null;
  readonly affectedDomain: IntegrationSourceDomain | null;
  readonly trustClass: TrustProvenanceClass;
  readonly reason: string;
  readonly missingEvidence: readonly string[];
}

export interface RawDomainTenantEvidence {
  readonly sourceRefId: string;
  readonly domain: IntegrationSourceDomain | string;
  readonly tenantId: string;
  readonly warehouseId?: string | null;
  readonly custodianTenantId?: string | null;
  readonly custodianKind?: 'human_actor' | 'assigned_driver' | 'authorized_operational_custodian' | 'vehicle' | null;
  readonly trustClaim?: 'auth_token' | 'header_unverified' | 'caller_supplied';
  readonly replacesAuthority?: boolean;
  readonly observedAt?: string | null;
  readonly isComplete?: boolean | null;
}

export interface RawGrantRecord {
  readonly grantId: string;
  readonly tenantId: string;
  readonly status: 'explicit_allowlist' | 'unavailable';
  readonly allowedWarehouseIds: readonly string[];
  readonly observedAt?: string | null;
  readonly isComplete?: boolean | null;
}

export interface RawTabaAssessmentInput {
  readonly contractVersion: string;
  readonly assessmentId: string;
  readonly requestedWarehouseIds?: readonly string[] | null;
  readonly claimedHeaderTenantId?: string | null;
  readonly callerAssertedTrustedContext?: boolean;
  readonly claimsPrivilegeEscalation?: boolean;
  readonly domainEvidence: readonly RawDomainTenantEvidence[];
  readonly grantRecords?: readonly RawGrantRecord[] | null;
}

export interface TabaAssessmentOptions {
  readonly tenantContext?: TenantContext | null;
  readonly principal?: AuthPrincipal | null;
  readonly warehouseAccessGrant?: WarehouseAccessGrant | null;
  readonly referenceTime?: string | null;
  readonly maxAgeMs?: number | null;
  readonly requirePrincipal?: boolean;
  readonly requireWarehouseGrant?: boolean;
}

export interface TabaBoundarySummary {
  readonly tenantContextTrust: TabaStatus;
  readonly crossTenantIsolation: TabaStatus;
  readonly actorAndPrincipalBinding: TabaStatus;
  readonly warehouseScopeAuthorization: TabaStatus;
  readonly reservationAndCustodyOwnership: TabaStatus;
  readonly authorizationFreshnessAndCompleteness: TabaStatus;
  readonly privilegeAndAuthorityIntegrity: TabaStatus;
}

export interface TabaAssessmentResult {
  readonly ok: boolean;
  readonly status: TabaStatus;
  readonly contractVersion: typeof TABA_CONTRACT_VERSION;
  readonly assessmentId: string | null;
  readonly contextTrustClass: TrustProvenanceClass;
  readonly boundarySummary: TabaBoundarySummary;
  readonly findings: readonly TabaFinding[];
  readonly truncatedFindingCount: number;
  readonly missingEvidence: readonly string[];
  readonly unsupportedLimitations: readonly string[];
  readonly observations: readonly HistoricalObservationRecord[];
  readonly openBlockers: readonly string[];
  readonly nonClaims: TabaNonClaims;
}

// ---------------------------------------------------------------------------
// 3. Internal Pure Helpers (Zero Date.now, Math.random, localeCompare)
// ---------------------------------------------------------------------------

const SAFE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/;
const VALID_DOMAINS = new Set<string>(Object.values(IntegrationSourceDomain));

function compareAscii(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function deepFreeze<T>(value: T): T {
  if (value === null || typeof value !== 'object') return value;
  const seen = new WeakSet<object>();
  const walk = (target: object): void => {
    if (seen.has(target)) return;
    seen.add(target);
    if (!Object.isFrozen(target)) Object.freeze(target);
    const keys = Object.keys(target);
    for (let i = 0; i < keys.length; i += 1) {
      const child = (target as Record<string, unknown>)[keys[i]];
      if (child !== null && typeof child === 'object') walk(child);
    }
  };
  walk(value as unknown as object);
  return value;
}

function validateSafeId(raw: unknown): string | null {
  if (typeof raw !== 'string' || raw.length === 0 || raw !== raw.trim()) return null;
  if (!SAFE_ID_RE.test(raw)) return null;
  return raw;
}

function maxStatus(a: TabaStatus, b: TabaStatus): TabaStatus {
  return TABA_STATUS_PRECEDENCE.indexOf(a) <= TABA_STATUS_PRECEDENCE.indexOf(b) ? a : b;
}

/**
 * Redacts raw identifier values in diagnostic text so spoofed/cross-tenant IDs
 * are not echoed verbatim beyond structural confirmation.
 */
function redactScopeTag(label: string): string {
  return `[redacted:${label}]`;
}

interface FindingCollector {
  readonly list: TabaFinding[];
  readonly missing: Set<string>;
  truncated: number;
  add: (
    code: TabaFindingCode,
    statusImpact: TabaStatus,
    severity: TabaSeverity,
    severityJustification: string,
    rule: string,
    sourceRefId: string | null,
    affectedDomain: IntegrationSourceDomain | null,
    trustClass: TrustProvenanceClass,
    reason: string,
    missingEvidence?: readonly string[],
  ) => void;
}

function createCollector(): FindingCollector {
  const list: TabaFinding[] = [];
  const missing = new Set<string>();
  const collector: FindingCollector = {
    list,
    missing,
    truncated: 0,
    add(
      code,
      statusImpact,
      severity,
      severityJustification,
      rule,
      sourceRefId,
      affectedDomain,
      trustClass,
      reason,
      missingEvidence = [],
    ) {
      for (let i = 0; i < missingEvidence.length; i += 1) missing.add(missingEvidence[i]);
      if (list.length >= MAX_TABA_FINDINGS) {
        collector.truncated += 1;
        return;
      }
      list.push(
        Object.freeze({
          findingId: `taba-f-${String(list.length + 1).padStart(4, '0')}`,
          code,
          statusImpact,
          severity,
          severityJustification,
          rule,
          sourceRefId,
          affectedDomain,
          trustClass,
          reason,
          missingEvidence: Object.freeze([...missingEvidence]),
        }),
      );
    },
  };
  return collector;
}

function inspectObjectSafety(root: unknown, collector: FindingCollector): boolean {
  let ok = true;
  let totalNodes = 0;
  const activeStack = new WeakSet<object>();

  const visit = (value: unknown, path: string, depth: number): void => {
    totalNodes += 1;
    if (totalNodes > MAX_TABA_TOTAL_NODES) {
      collector.add(
        TabaFindingCode.StructureLimitExceeded,
        'FAIL',
        'high',
        'Exceeding structural bounds risks denial of service during security evaluation.',
        'SAFETY_BOUNDS',
        null,
        null,
        'CALLER_SUPPLIED_UNTRUSTED',
        `Input exceeds MAX_TABA_TOTAL_NODES (${MAX_TABA_TOTAL_NODES}).`,
      );
      ok = false;
      return;
    }
    if (depth > MAX_TABA_NESTING_DEPTH) {
      collector.add(
        TabaFindingCode.StructureLimitExceeded,
        'FAIL',
        'high',
        'Deep nesting exceeds safe deterministic evaluation bounds.',
        'SAFETY_BOUNDS',
        null,
        null,
        'CALLER_SUPPLIED_UNTRUSTED',
        `Input exceeds MAX_TABA_NESTING_DEPTH (${MAX_TABA_NESTING_DEPTH}).`,
      );
      ok = false;
      return;
    }
    if (value === null || typeof value !== 'object') {
      if (typeof value === 'function' || typeof value === 'symbol' || typeof value === 'bigint') {
        collector.add(
          TabaFindingCode.UnsafeObjectStructure,
          'FAIL',
          'high',
          'Executable or non-JSON primitive types are unsafe in security assessment payloads.',
          'SAFETY_PRIMITIVE',
          null,
          null,
          'CALLER_SUPPLIED_UNTRUSTED',
          `Disallowed primitive type (${typeof value}) at ${path}.`,
        );
        ok = false;
      }
      return;
    }
    const obj = value as object;
    if (activeStack.has(obj)) {
      collector.add(
        TabaFindingCode.UnsafeObjectStructure,
        'FAIL',
        'high',
        'Circular references prevent safe deterministic inspection.',
        'SAFETY_CYCLE',
        null,
        null,
        'CALLER_SUPPLIED_UNTRUSTED',
        `Circular reference detected at ${path}.`,
      );
      ok = false;
      return;
    }
    if (Array.isArray(obj)) {
      if (obj.length > MAX_TABA_COLLECTION_SIZE) {
        collector.add(
          TabaFindingCode.CollectionLimitExceeded,
          'FAIL',
          'high',
          'Oversized collections exceed deterministic processing bounds.',
          'SAFETY_BOUNDS',
          null,
          null,
          'CALLER_SUPPLIED_UNTRUSTED',
          `Array at ${path} exceeds MAX_TABA_COLLECTION_SIZE (${MAX_TABA_COLLECTION_SIZE}).`,
        );
        ok = false;
        return;
      }
      activeStack.add(obj);
      for (let i = 0; i < obj.length; i += 1) {
        const desc = Object.getOwnPropertyDescriptor(obj, i);
        if (desc && (typeof desc.get === 'function' || typeof desc.set === 'function')) {
          collector.add(
            TabaFindingCode.UnsafeObjectStructure,
            'FAIL',
            'high',
            'Accessor getters/setters can execute side effects during inspection.',
            'SAFETY_ACCESSOR',
            null,
            null,
            'CALLER_SUPPLIED_UNTRUSTED',
            `Accessor property disallowed at ${path}[${i}].`,
          );
          ok = false;
          continue;
        }
        visit(obj[i], `${path}[${i}]`, depth + 1);
      }
      activeStack.delete(obj);
      return;
    }
    if (!isPlainObject(obj)) {
      collector.add(
        TabaFindingCode.UnsafeObjectStructure,
        'FAIL',
        'high',
        'Only plain objects and arrays are permitted.',
        'SAFETY_PLAIN_OBJECT',
        null,
        null,
        'CALLER_SUPPLIED_UNTRUSTED',
        `Non-plain object rejected at ${path}.`,
      );
      ok = false;
      return;
    }
    activeStack.add(obj);
    const keys = Object.getOwnPropertyNames(obj).sort(compareAscii);
    for (let i = 0; i < keys.length; i += 1) {
      const k = keys[i];
      if (FORBIDDEN_PROTOTYPE_KEYS.has(k)) {
        collector.add(
          TabaFindingCode.PrototypePollutionKey,
          'FAIL',
          'critical',
          'Prototype-pollution keys threaten object integrity and authorization checks.',
          'SAFETY_PROTOTYPE',
          null,
          null,
          'CALLER_SUPPLIED_UNTRUSTED',
          `Forbidden key "${k}" rejected at ${path}.${k}.`,
        );
        ok = false;
        continue;
      }
      const desc = Object.getOwnPropertyDescriptor(obj, k);
      if (desc && (typeof desc.get === 'function' || typeof desc.set === 'function')) {
        collector.add(
          TabaFindingCode.UnsafeObjectStructure,
          'FAIL',
          'high',
          'Accessor getters/setters can execute side effects during inspection.',
          'SAFETY_ACCESSOR',
          null,
          null,
          'CALLER_SUPPLIED_UNTRUSTED',
          `Accessor property disallowed at ${path}.${k}.`,
        );
        ok = false;
        continue;
      }
      visit(obj[k], `${path}.${k}`, depth + 1);
    }
    activeStack.delete(obj);
  };

  visit(root, '$', 0);
  return ok;
}

function defaultSummary(s: TabaStatus): TabaBoundarySummary {
  return {
    tenantContextTrust: s,
    crossTenantIsolation: s,
    actorAndPrincipalBinding: s,
    warehouseScopeAuthorization: s,
    reservationAndCustodyOwnership: s,
    authorizationFreshnessAndCompleteness: s,
    privilegeAndAuthorityIntegrity: s,
  };
}

function failClosedResult(collector: FindingCollector, trustClass: TrustProvenanceClass): TabaAssessmentResult {
  return deepFreeze({
    ok: false,
    status: 'FAIL',
    contractVersion: TABA_CONTRACT_VERSION,
    assessmentId: null,
    contextTrustClass: trustClass,
    boundarySummary: defaultSummary('FAIL'),
    findings: collector.list,
    truncatedFindingCount: collector.truncated,
    missingEvidence: [...collector.missing].sort(compareAscii),
    unsupportedLimitations: UNSUPPORTED_SOURCE_FIELDS_AND_GAPS,
    observations: HISTORICAL_OBSERVATIONS,
    openBlockers: PRESERVED_OPEN_BLOCKERS,
    nonClaims: TABA_NON_CLAIMS,
  });
}

// ---------------------------------------------------------------------------
// 4. Pure Security Boundary Assessment Function
// ---------------------------------------------------------------------------

export function assessTenantAuthorizationBoundaries(
  rawInput: unknown,
  options: TabaAssessmentOptions = {},
): TabaAssessmentResult {
  const collector = createCollector();

  if (!isPlainObject(rawInput)) {
    collector.add(
      TabaFindingCode.MalformedInput,
      'FAIL',
      'high',
      'Malformed assessment payload cannot satisfy fail-closed security verification.',
      'INPUT_VALIDATION',
      null,
      null,
      'MISSING',
      'Assessment input must be a plain object.',
    );
    return failClosedResult(collector, 'MISSING');
  }

  if (!inspectObjectSafety(rawInput, collector)) {
    return failClosedResult(collector, 'CALLER_SUPPLIED_UNTRUSTED');
  }

  if (rawInput.contractVersion !== TABA_CONTRACT_VERSION) {
    collector.add(
      TabaFindingCode.UnsupportedContractVersion,
      'FAIL',
      'high',
      'Unsupported contract version prevents trusted boundary evaluation.',
      'CONTRACT_VERSION',
      null,
      null,
      'CALLER_SUPPLIED_UNTRUSTED',
      `Unsupported contractVersion; expected "${TABA_CONTRACT_VERSION}".`,
    );
  }

  const assessmentId = validateSafeId(rawInput.assessmentId);
  if (!assessmentId) {
    collector.add(
      TabaFindingCode.InvalidIdentifier,
      'FAIL',
      'medium',
      'Valid assessment identity is required for deterministic audit traceability.',
      'ASSESSMENT_ID',
      null,
      null,
      'CALLER_SUPPLIED_UNTRUSTED',
      'Invalid or missing assessmentId.',
    );
  }

  const summary = defaultSummary('PASS') as {
    tenantContextTrust: TabaStatus;
    crossTenantIsolation: TabaStatus;
    actorAndPrincipalBinding: TabaStatus;
    warehouseScopeAuthorization: TabaStatus;
    reservationAndCustodyOwnership: TabaStatus;
    authorizationFreshnessAndCompleteness: TabaStatus;
    privilegeAndAuthorityIntegrity: TabaStatus;
  };

  // 1. TenantContext trust & provenance classification
  let contextTrustClass: TrustProvenanceClass = 'MISSING';
  let trustedTenantId: TenantId | null = null;
  const tc = options.tenantContext;

  if (!tc) {
    contextTrustClass = 'MISSING';
    collector.add(
      TabaFindingCode.MissingTenantContext,
      'FAIL',
      'critical',
      'No verified tenant context means tenant isolation cannot be enforced.',
      'TENANT_CONTEXT_REQUIRED',
      null,
      null,
      'MISSING',
      'Missing TenantContext; missing authorization proof never yields PASS.',
      ['options.tenantContext'],
    );
    summary.tenantContextTrust = 'FAIL';
  } else if (tc.source === 'header_unverified') {
    contextTrustClass = 'HEADER_UNVERIFIED';
    collector.add(
      TabaFindingCode.UntrustedTenantContext,
      'FAIL',
      'critical',
      'Unverified header-derived tenant context can be spoofed by callers.',
      'TENANT_CONTEXT_PROVENANCE',
      null,
      null,
      'HEADER_UNVERIFIED',
      'TenantContext source is header_unverified; only server-verified auth_token is trusted.',
    );
    summary.tenantContextTrust = 'FAIL';
  } else if (tc.source !== 'auth_token' || tc.isolationMode !== 'strict_row_scoped') {
    contextTrustClass = 'CALLER_SUPPLIED_UNTRUSTED';
    collector.add(
      TabaFindingCode.UntrustedTenantContext,
      'FAIL',
      'critical',
      'Tenant context must satisfy strict_row_scoped isolation from auth_token.',
      'TENANT_CONTEXT_PROVENANCE',
      null,
      null,
      'CALLER_SUPPLIED_UNTRUSTED',
      'TenantContext failed source/isolationMode trust requirements.',
    );
    summary.tenantContextTrust = 'FAIL';
  } else {
    contextTrustClass = 'SERVER_VERIFIED_AUTH_TOKEN';
    trustedTenantId = validateSafeId(tc.tenantId) as TenantId | null;
    if (!trustedTenantId) {
      collector.add(
        TabaFindingCode.InvalidIdentifier,
        'FAIL',
        'critical',
        'Malformed trusted tenant identifier invalidates scope enforcement.',
        'TENANT_ID_FORMAT',
        null,
        null,
        'CALLER_SUPPLIED_UNTRUSTED',
        'TenantContext tenantId is invalid.',
      );
      summary.tenantContextTrust = 'FAIL';
    }
  }

  // Caller attempting to assert trusted context or privilege escalation in payload
  if (rawInput.callerAssertedTrustedContext === true) {
    collector.add(
      TabaFindingCode.CallerControlledContextClaim,
      'FAIL',
      'critical',
      'Caller-controlled trust assertions violate server-derived identity invariants.',
      'NO_CALLER_TRUST_ASSERTION',
      null,
      null,
      'CALLER_SUPPLIED_UNTRUSTED',
      'Payload attempts to assert trusted context from caller-controlled input.',
    );
    summary.tenantContextTrust = 'FAIL';
    summary.privilegeAndAuthorityIntegrity = 'FAIL';
  }

  if (rawInput.claimsPrivilegeEscalation === true) {
    collector.add(
      TabaFindingCode.UnsupportedPrivilegeEscalation,
      'FAIL',
      'critical',
      'Privilege escalation claims outside verified RBAC are prohibited.',
      'NO_PRIVILEGE_ESCALATION',
      null,
      null,
      'CALLER_SUPPLIED_UNTRUSTED',
      'Unsupported privilege escalation claim detected in assessment payload.',
    );
    summary.privilegeAndAuthorityIntegrity = 'FAIL';
  }

  // Header spoofing check against trusted TenantContext
  if (
    rawInput.claimedHeaderTenantId !== undefined &&
    rawInput.claimedHeaderTenantId !== null &&
    trustedTenantId &&
    rawInput.claimedHeaderTenantId !== trustedTenantId
  ) {
    collector.add(
      TabaFindingCode.TenantIdSpoofingDetected,
      'FAIL',
      'critical',
      'Header tenant mismatch indicates potential tenant ID spoofing.',
      'ANTI_SPOOFING',
      null,
      null,
      'HEADER_UNVERIFIED',
      `Claimed header tenant ${redactScopeTag('header_tenant')} conflicts with verified context ${redactScopeTag('auth_token_tenant')}.`,
    );
    summary.crossTenantIsolation = 'FAIL';
  }

  // 2. Principal / Actor binding & AI privilege guard
  const principal = options.principal;
  if (!principal) {
    if (options.requirePrincipal !== false) {
      collector.add(
        TabaFindingCode.IncompleteAuthorizationEvidence,
        'UNVERIFIED',
        'medium',
        'Actor-to-tenant binding cannot be verified without AuthPrincipal evidence.',
        'PRINCIPAL_BINDING',
        null,
        null,
        'MISSING',
        'Missing AuthPrincipal; missing authorization proof never yields PASS.',
        ['options.principal'],
      );
      summary.actorAndPrincipalBinding = maxStatus(summary.actorAndPrincipalBinding, 'UNVERIFIED');
    }
  } else {
    if (trustedTenantId && principal.tenantId !== trustedTenantId) {
      collector.add(
        TabaFindingCode.ActorTenantConflict,
        'FAIL',
        'critical',
        'Conflicting actor and tenant context breaks tenant isolation.',
        'ACTOR_TENANT_BINDING',
        null,
        null,
        contextTrustClass,
        `Principal tenant ${redactScopeTag('principal_tenant')} conflicts with verified context ${redactScopeTag('auth_token_tenant')}.`,
      );
      summary.actorAndPrincipalBinding = 'FAIL';
      summary.crossTenantIsolation = 'FAIL';
    }
    if (principal.actorKind === ActorKind.AiAgent) {
      collector.add(
        TabaFindingCode.AiPrivilegeEscalationAttempt,
        'FAIL',
        'critical',
        'AI agents remain strictly advisory and cannot authorize privileged scopes.',
        'AI_ADVISORY_ONLY',
        null,
        null,
        contextTrustClass,
        'AI actor principal is not permitted to hold authoritative tenant/warehouse scope.',
      );
      summary.privilegeAndAuthorityIntegrity = 'FAIL';
    }
  }

  // 3. WarehouseAccessGrant verification (MW-GAP-10)
  const grant = options.warehouseAccessGrant;
  const requestedWhIds: WarehouseId[] = [];
  if (Array.isArray(rawInput.requestedWarehouseIds)) {
    for (let i = 0; i < rawInput.requestedWarehouseIds.length; i += 1) {
      const wr = validateWarehouseId(rawInput.requestedWarehouseIds[i], `requestedWarehouseIds[${i}]`);
      if (!wr.valid) {
        collector.add(
          TabaFindingCode.InvalidIdentifier,
          'FAIL',
          'medium',
          'Malformed warehouse ID prevents safe allowlist matching.',
          'WAREHOUSE_ID_FORMAT',
          null,
          IntegrationSourceDomain.P36Warehouse,
          'CALLER_SUPPLIED_UNTRUSTED',
          `Invalid warehouse identifier at requestedWarehouseIds[${i}].`,
        );
        summary.warehouseScopeAuthorization = 'FAIL';
      } else {
        requestedWhIds.push(wr.value);
      }
    }
  }

  if (!grant) {
    if (options.requireWarehouseGrant !== false) {
      collector.add(
        TabaFindingCode.MissingWarehouseAuthorization,
        'UNVERIFIED',
        'high',
        'MW-GAP-10: Missing warehouse access grant means warehouse scope is unverified.',
        'MW_GAP_10_ALLOWLIST',
        null,
        IntegrationSourceDomain.P36Warehouse,
        'MISSING',
        'WarehouseAccessGrant is absent; missing authorization proof never yields PASS.',
        ['options.warehouseAccessGrant'],
      );
      summary.warehouseScopeAuthorization = maxStatus(
        summary.warehouseScopeAuthorization,
        'UNVERIFIED',
      );
    }
  } else {
    if (trustedTenantId && grant.tenantId !== trustedTenantId) {
      collector.add(
        TabaFindingCode.WarehouseGrantTenantMismatch,
        'FAIL',
        'critical',
        'Authorization grant from another tenant constitutes a cross-tenant boundary violation.',
        'GRANT_TENANT_BINDING',
        null,
        IntegrationSourceDomain.P36Warehouse,
        contextTrustClass,
        `WarehouseAccessGrant tenant ${redactScopeTag('grant_tenant')} mismatches verified context.`,
      );
      summary.warehouseScopeAuthorization = 'FAIL';
      summary.crossTenantIsolation = 'FAIL';
    }
    if (grant.status === 'unavailable') {
      collector.add(
        TabaFindingCode.WarehouseAccessUnavailable,
        'UNVERIFIED',
        'high',
        'MW-GAP-10: Unavailable grant store cannot verify warehouse access.',
        'MW_GAP_10_ALLOWLIST',
        null,
        IntegrationSourceDomain.P36Warehouse,
        'MISSING',
        'WarehouseAccessGrant status is unavailable (fail-closed).',
        ['options.warehouseAccessGrant.explicit_allowlist'],
      );
      summary.warehouseScopeAuthorization = maxStatus(
        summary.warehouseScopeAuthorization,
        'UNVERIFIED',
      );
    } else if (grant.status === 'explicit_allowlist') {
      if (
        grant.source !== 'server_verified_allowlist' ||
        grant.isPersisted !== false ||
        grant.grantsWarehouseAccessByDefault !== false ||
        !Array.isArray(grant.allowedWarehouseIds)
      ) {
        collector.add(
          TabaFindingCode.MalformedInput,
          'FAIL',
          'critical',
          'WarehouseAccessGrant failed provenance or non-claim flag verification.',
          'MW_GAP_10_ALLOWLIST',
          null,
          IntegrationSourceDomain.P36Warehouse,
          'CALLER_SUPPLIED_UNTRUSTED',
          'WarehouseAccessGrant explicit_allowlist failed runtime source/non-claim verification.',
        );
        summary.warehouseScopeAuthorization = 'FAIL';
      } else {
        for (let i = 0; i < requestedWhIds.length; i += 1) {
          if (!grant.allowedWarehouseIds.includes(requestedWhIds[i])) {
            collector.add(
              TabaFindingCode.WarehouseScopeEscalation,
              'FAIL',
              'critical',
              'Accessing a warehouse outside explicit allowlist is a scope escalation attempt.',
              'MW_GAP_10_ALLOWLIST',
              null,
              IntegrationSourceDomain.P36Warehouse,
              contextTrustClass,
              `Requested warehouse ${redactScopeTag('warehouse')} is not authorized by explicit allowlist.`,
            );
            summary.warehouseScopeAuthorization = 'FAIL';
          }
        }
      }
    } else {
      collector.add(
        TabaFindingCode.MalformedInput,
        'FAIL',
        'critical',
        'Unknown WarehouseAccessGrant status cannot satisfy fail-closed authorization.',
        'MW_GAP_10_ALLOWLIST',
        null,
        IntegrationSourceDomain.P36Warehouse,
        'CALLER_SUPPLIED_UNTRUSTED',
        'WarehouseAccessGrant status is unrecognized.',
      );
      summary.warehouseScopeAuthorization = 'FAIL';
    }
  }

  // 4. Freshness & referenceTime helper (zero Date.now())
  const refTimeParsed =
    options.referenceTime !== undefined && options.referenceTime !== null
      ? parseStrictIsoTimestamp(options.referenceTime, 'options.referenceTime')
      : null;

  const checkFreshness = (
    observedAt: string | null | undefined,
    isComplete: boolean | null | undefined,
    sourceRefId: string | null,
    domain: IntegrationSourceDomain | null,
    fieldPrefix: string,
  ): void => {
    if (isComplete === false) {
      collector.add(
        TabaFindingCode.IncompleteAuthorizationEvidence,
        'INCOMPLETE',
        'medium',
        'Incomplete authorization evidence cannot support a PASS verdict.',
        'EVIDENCE_COMPLETENESS',
        sourceRefId,
        domain,
        contextTrustClass,
        `${fieldPrefix} is marked incomplete.`,
        [`${fieldPrefix}.complete`],
      );
      summary.authorizationFreshnessAndCompleteness = maxStatus(
        summary.authorizationFreshnessAndCompleteness,
        'INCOMPLETE',
      );
    }
    if (observedAt === undefined || observedAt === null) {
      collector.add(
        TabaFindingCode.IncompleteAuthorizationEvidence,
        'INCOMPLETE',
        'medium',
        'Missing timestamp prevents verifying freshness of authorization evidence.',
        'EVIDENCE_FRESHNESS',
        sourceRefId,
        domain,
        contextTrustClass,
        `${fieldPrefix} is missing observedAt timestamp.`,
        [`${fieldPrefix}.observedAt`],
      );
      summary.authorizationFreshnessAndCompleteness = maxStatus(
        summary.authorizationFreshnessAndCompleteness,
        'INCOMPLETE',
      );
      return;
    }
    const ts = parseStrictIsoTimestamp(observedAt, `${fieldPrefix}.observedAt`);
    if (!ts.valid) {
      collector.add(
        TabaFindingCode.InvalidTimestamp,
        'FAIL',
        'medium',
        'Malformed timestamp invalidates freshness checks.',
        'EVIDENCE_FRESHNESS',
        sourceRefId,
        domain,
        contextTrustClass,
        `Invalid observedAt timestamp on ${fieldPrefix}.`,
      );
      summary.authorizationFreshnessAndCompleteness = 'FAIL';
      return;
    }
    if (!refTimeParsed) {
      collector.add(
        TabaFindingCode.UnverifiedReferenceTime,
        'UNVERIFIED',
        'medium',
        'Freshness cannot be evaluated without caller-supplied referenceTime.',
        'EVIDENCE_FRESHNESS',
        sourceRefId,
        domain,
        contextTrustClass,
        `Missing options.referenceTime for ${fieldPrefix}.`,
        ['options.referenceTime'],
      );
      summary.authorizationFreshnessAndCompleteness = maxStatus(
        summary.authorizationFreshnessAndCompleteness,
        'UNVERIFIED',
      );
      return;
    }
    if (
      !refTimeParsed.valid ||
      typeof options.maxAgeMs !== 'number' ||
      !Number.isFinite(options.maxAgeMs) ||
      options.maxAgeMs < 0
    ) {
      collector.add(
        TabaFindingCode.InvalidTimestamp,
        'FAIL',
        'medium',
        'Invalid referenceTime/maxAgeMs prevents safe freshness evaluation.',
        'EVIDENCE_FRESHNESS',
        sourceRefId,
        domain,
        contextTrustClass,
        'Invalid options.referenceTime or options.maxAgeMs.',
      );
      summary.authorizationFreshnessAndCompleteness = 'FAIL';
      return;
    }
    if (ts.value.epochMs > refTimeParsed.value.epochMs) {
      collector.add(
        TabaFindingCode.FutureDatedAuthorizationEvidence,
        'FAIL',
        'high',
        'Future-dated evidence may indicate clock tampering or forged metadata.',
        'EVIDENCE_FRESHNESS',
        sourceRefId,
        domain,
        contextTrustClass,
        `${fieldPrefix} timestamp is in the future relative to referenceTime.`,
      );
      summary.authorizationFreshnessAndCompleteness = 'FAIL';
      return;
    }
    if (refTimeParsed.value.epochMs - ts.value.epochMs > options.maxAgeMs) {
      collector.add(
        TabaFindingCode.StaleAuthorizationEvidence,
        'UNVERIFIED',
        'medium',
        'Stale authorization evidence may reflect revoked permissions or outdated scope.',
        'EVIDENCE_FRESHNESS',
        sourceRefId,
        domain,
        contextTrustClass,
        `${fieldPrefix} exceeds maxAgeMs.`,
      );
      summary.authorizationFreshnessAndCompleteness = maxStatus(
        summary.authorizationFreshnessAndCompleteness,
        'UNVERIFIED',
      );
    }
  };

  // 5. Domain evidence checks across P3.5–P3.9
  if (!Array.isArray(rawInput.domainEvidence) || rawInput.domainEvidence.length === 0) {
    collector.add(
      TabaFindingCode.IncompleteAuthorizationEvidence,
      'INCOMPLETE',
      'high',
      'No domain evidence supplied; cannot verify cross-domain tenant isolation.',
      'DOMAIN_EVIDENCE_REQUIRED',
      null,
      null,
      'MISSING',
      'domainEvidence array is missing or empty.',
      ['domainEvidence'],
    );
    summary.crossTenantIsolation = maxStatus(summary.crossTenantIsolation, 'INCOMPLETE');
  } else {
    for (let i = 0; i < rawInput.domainEvidence.length; i += 1) {
      const ev = rawInput.domainEvidence[i] as RawDomainTenantEvidence;
      const domain = VALID_DOMAINS.has(String(ev.domain))
        ? (ev.domain as IntegrationSourceDomain)
        : null;
      const refId = validateSafeId(ev.sourceRefId);
      const evTrust: TrustProvenanceClass =
        ev.trustClaim === 'header_unverified'
          ? 'HEADER_UNVERIFIED'
          : ev.trustClaim === 'auth_token' && contextTrustClass === 'SERVER_VERIFIED_AUTH_TOKEN'
            ? 'SERVER_VERIFIED_AUTH_TOKEN'
            : 'CALLER_SUPPLIED_UNTRUSTED';

      if (ev.trustClaim === 'header_unverified') {
        collector.add(
          TabaFindingCode.UntrustedTenantContext,
          'FAIL',
          'critical',
          'Domain evidence claiming header_unverified provenance is untrusted.',
          'DOMAIN_PROVENANCE',
          refId,
          domain,
          evTrust,
          `Evidence at domainEvidence[${i}] carries header_unverified trust claim.`,
        );
        summary.tenantContextTrust = 'FAIL';
      }

      if (trustedTenantId && ev.tenantId !== trustedTenantId) {
        collector.add(
          TabaFindingCode.CrossTenantEvidenceInjection,
          'FAIL',
          'critical',
          'Evidence belonging to another tenant violates strict row-scoped isolation.',
          'CROSS_TENANT_ISOLATION',
          refId,
          domain,
          evTrust,
          `Evidence at domainEvidence[${i}] tenant ${redactScopeTag('evidence_tenant')} conflicts with verified context.`,
        );
        summary.crossTenantIsolation = 'FAIL';
      }

      if (
        domain === IntegrationSourceDomain.P35Reservation &&
        (ev.warehouseId === undefined || ev.warehouseId === null)
      ) {
        collector.add(
          TabaFindingCode.MissingReservationWarehouseId,
          'UNSUPPORTED',
          'medium',
          'P3.5 ReservationIdentity lacks first-class warehouseId; warehouse-level auth check is UNSUPPORTED.',
          'RESERVATION_WAREHOUSE_GAP',
          refId,
          domain,
          evTrust,
          'P3.5 reservation evidence lacks warehouseId; never inferred.',
          ['domainEvidence.warehouseId'],
        );
        summary.reservationAndCustodyOwnership = maxStatus(
          summary.reservationAndCustodyOwnership,
          'UNSUPPORTED',
        );
      } else if (
        ev.warehouseId &&
        grant &&
        grant.status === 'explicit_allowlist' &&
        !grant.allowedWarehouseIds.includes(ev.warehouseId as WarehouseId)
      ) {
        collector.add(
          TabaFindingCode.WarehouseScopeEscalation,
          'FAIL',
          'critical',
          'Evidence references a warehouse outside the authorized allowlist.',
          'MW_GAP_10_ALLOWLIST',
          refId,
          domain,
          evTrust,
          `Evidence warehouse ${redactScopeTag('warehouse')} exceeds authorized allowlist.`,
        );
        summary.warehouseScopeAuthorization = 'FAIL';
      }

      if (trustedTenantId && ev.custodianTenantId && ev.custodianTenantId !== trustedTenantId) {
        collector.add(
          TabaFindingCode.CrossTenantCustodyReference,
          'FAIL',
          'critical',
          'Cross-tenant custody ownership breaks tenant isolation.',
          'CUSTODY_OWNERSHIP',
          refId,
          domain,
          evTrust,
          `Custodian tenant ${redactScopeTag('custodian_tenant')} conflicts with verified context.`,
        );
        summary.reservationAndCustodyOwnership = 'FAIL';
        summary.crossTenantIsolation = 'FAIL';
      }

      if (ev.custodianKind === 'vehicle') {
        collector.add(
          TabaFindingCode.VehicleOwnershipAssumption,
          'FAIL',
          'high',
          'A vehicle is a physical location reference only, never an authorized custodian.',
          'VEHICLE_NOT_CUSTODIAN',
          refId,
          domain,
          evTrust,
          `Evidence at domainEvidence[${i}] improperly assigns custodianKind="vehicle".`,
        );
        summary.reservationAndCustodyOwnership = 'FAIL';
      }

      if (ev.replacesAuthority === true) {
        collector.add(
          TabaFindingCode.UnauthorizedAuthorityReplacement,
          'FAIL',
          'critical',
          'Evidence must never replace authoritative identity or domain scope.',
          'NO_AUTHORITY_REPLACEMENT',
          refId,
          domain,
          evTrust,
          `Evidence at domainEvidence[${i}] attempts to replace authoritative identity or scope.`,
        );
        summary.privilegeAndAuthorityIntegrity = 'FAIL';
      }

      checkFreshness(
        ev.observedAt,
        ev.isComplete,
        refId,
        domain,
        `domainEvidence[${i}]`,
      );
    }
  }

  // 6. Duplicate & Conflicting Grant Records
  if (Array.isArray(rawInput.grantRecords)) {
    const seenGrants = new Map<string, string>();
    for (let i = 0; i < rawInput.grantRecords.length; i += 1) {
      const g = rawInput.grantRecords[i] as RawGrantRecord;
      const safeGrantId = validateSafeId(g?.grantId);
      if (!isPlainObject(g) || !safeGrantId || !Array.isArray(g.allowedWarehouseIds)) {
        collector.add(
          TabaFindingCode.MalformedInput,
          'FAIL',
          'high',
          'Malformed authorization grant record cannot be safely verified.',
          'GRANT_UNIQUENESS',
          safeGrantId,
          IntegrationSourceDomain.P36Warehouse,
          'CALLER_SUPPLIED_UNTRUSTED',
          `grantRecords[${i}] is malformed or missing required fields.`,
        );
        summary.warehouseScopeAuthorization = 'FAIL';
        continue;
      }
      const sig = `${String(g.tenantId)}|${String(g.status)}|${[...g.allowedWarehouseIds].sort(compareAscii).join(',')}`;
      const prev = seenGrants.get(safeGrantId);
      if (prev !== undefined) {
        if (prev !== sig) {
          collector.add(
            TabaFindingCode.ConflictingAuthorizationGrant,
            'FAIL',
            'critical',
            'Conflicting duplicate authorization grants create ambiguous access decisions.',
            'GRANT_UNIQUENESS',
            safeGrantId,
            IntegrationSourceDomain.P36Warehouse,
            contextTrustClass,
            `Duplicate grantId ${redactScopeTag('grant_id')} carries conflicting tenant/status/allowlist.`,
          );
          summary.warehouseScopeAuthorization = 'FAIL';
        } else {
          collector.add(
            TabaFindingCode.DuplicateAuthorizationGrant,
            'INCOMPLETE',
            'low',
            'Duplicate authorization grant records should be deduplicated before assessment.',
            'GRANT_UNIQUENESS',
            safeGrantId,
            IntegrationSourceDomain.P36Warehouse,
            contextTrustClass,
            `Duplicate grantId ${redactScopeTag('grant_id')} detected.`,
          );
          summary.warehouseScopeAuthorization = maxStatus(
            summary.warehouseScopeAuthorization,
            'INCOMPLETE',
          );
        }
      } else {
        seenGrants.set(safeGrantId, sig);
      }
      if (trustedTenantId && g.tenantId !== trustedTenantId) {
        collector.add(
          TabaFindingCode.WarehouseGrantTenantMismatch,
          'FAIL',
          'critical',
          'Grant record from another tenant breaks isolation.',
          'GRANT_TENANT_BINDING',
          safeGrantId,
          IntegrationSourceDomain.P36Warehouse,
          contextTrustClass,
          `Grant record tenant ${redactScopeTag('grant_tenant')} mismatches verified context.`,
        );
        summary.warehouseScopeAuthorization = 'FAIL';
      }
      checkFreshness(
        g.observedAt,
        g.isComplete,
        safeGrantId,
        IntegrationSourceDomain.P36Warehouse,
        `grantRecords[${i}]`,
      );
    }
  }

  // 7. Deterministic Status Aggregation (PASS only if zero higher-precedence findings)
  let status: TabaStatus = 'PASS';
  for (const val of Object.values(summary)) {
    status = maxStatus(status, val);
  }
  for (let i = 0; i < collector.list.length; i += 1) {
    status = maxStatus(status, collector.list[i].statusImpact);
  }

  return deepFreeze({
    ok: status === 'PASS',
    status,
    contractVersion: TABA_CONTRACT_VERSION,
    assessmentId,
    contextTrustClass,
    boundarySummary: summary,
    findings: collector.list,
    truncatedFindingCount: collector.truncated,
    missingEvidence: [...collector.missing].sort(compareAscii),
    unsupportedLimitations: UNSUPPORTED_SOURCE_FIELDS_AND_GAPS,
    observations: HISTORICAL_OBSERVATIONS,
    openBlockers: PRESERVED_OPEN_BLOCKERS,
    nonClaims: TABA_NON_CLAIMS,
  });
}

// ---------------------------------------------------------------------------
// 5. Deterministic JSON Serialization Helper
// ---------------------------------------------------------------------------

function canonicalizeForJson(value: unknown): unknown {
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map((item) => canonicalizeForJson(item));
  const record = value as Record<string, unknown>;
  const sortedKeys = Object.keys(record).sort(compareAscii);
  const out: Record<string, unknown> = {};
  for (let i = 0; i < sortedKeys.length; i += 1) {
    const k = sortedKeys[i];
    out[k] = canonicalizeForJson(record[k]);
  }
  return out;
}

export function serializeTabaResultDeterministically(value: unknown): string {
  return JSON.stringify(canonicalizeForJson(value));
}
