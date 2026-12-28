/**
 * DISTROVA — P5.14: Supplier Performance Evidence Bridge (P4.13 Reuse).
 *
 * Schema Version: `p5.14.v1`
 * Workstream: WS-C — Commercial, History & Evidence Boundaries
 * Readiness Authorization: `READY WITH CONDITIONS` (`P5.14-READINESS-AND-DEPENDENCY-RECONCILIATION.md`)
 *
 * CANONICAL OWNERSHIP & REUSE BOUNDARY:
 * - Pure, deterministic, database-agnostic, read-only, browser-safe TypeScript bridge.
 * - Strictly pass-through, unaggregated **per canonical P4.3 `SupplierId`** only.
 * - Reuses P4.13 (`./procurementIntelligenceContracts.ts` & `./procurementIntelligenceValidators.ts`)
 *   `ProcurementIntelligenceReport`, `SupplierEvidenceSummary`, `ProcurementPriceVisibilityAssessment`,
 *   `PROCUREMENT_INTELLIGENCE_CONTRACT_VERSION`, and `evaluateProcurementPriceVisibility` verbatim.
 * - Reuses P5.2 (`./partyIdentityContracts.ts`) `PartyId`, `PartyIdentityRecord`,
 *   `PartyEvidenceVerificationState`, `PartyGovernanceNonClaims`,
 *   `PARTY_GOVERNANCE_NON_CLAIMS`, `PARTY_PROVISIONAL_PERMISSIONS`,
 *   `PartyApprovalEvidenceRecord`, and `DISALLOWED_PARTY_PII_FIELDS` verbatim.
 * - Reuses P5.3 (`./supplierRelationshipContracts.ts`) `SupplierRelationshipId`,
 *   `SupplierRelationshipRecord`, and `PartyHoldRestrictionEvidence` verbatim.
 * - Reuses P5.11 (`./partyGovernanceResolutionContracts.ts` & `Validators.ts`, per `P5R-F04`)
 *   `PartyVerificationRecord`, `PartyIdentityLineageEdge`, `DuplicateCandidateRecord`,
 *   and `validatePartyIdentityLineageAcyclic` verbatim.
 * - Reuses P5.13 (`./partyRelationshipHistoryContracts.ts` & `Validators.ts`)
 *   `RelationshipVersionSnapshotRecord`, `RELATIONSHIP_HISTORY_CONTRACT_VERSION`,
 *   and `lookupSnapshotAsOf` verbatim.
 * - Deep-import ONLY — do NOT add to `src/shared/index.ts` (`P414-F03`).
 *
 * STRICT PROHIBITIONS (UNTIL `P5R-F03` & `P5-OD-09` ARE OWNER-RATIFIED):
 * - ZERO cross-`SupplierId` aggregation (not even a dormant code path).
 * - ZERO merged-`SupplierId` performance totals or combined rankings/scores.
 * - ZERO inferred `SupplierId` equivalence from Party, name, contact, or tax ID.
 * - ZERO aggregation fallback when identifiers are missing.
 * - ZERO silent discard of invalid or incomplete source records.
 * - ZERO recomputation of P4.13 KPIs or formulas.
 * - ZERO DB schemas, migrations, repositories, APIs, UI, or durability claims.
 * - Preserves `rolePermissionMatrixVerified: false` and `AiAuthorityLevel.None` (`NO_AI`)
 *   on bridge authorization/verification while truthfully reporting P4.13's
 *   `sourceP413AiAuthorityLevel: AiAuthorityLevel.AdvisoryOnly`.
 */

import type { SupplierId } from './catalogue.ts';
import { AiAuthorityLevel } from './constants.ts';
import type {
  DuplicateCandidateRecord,
  PartyIdentityLineageEdge,
  PartyVerificationRecord,
} from './partyGovernanceResolutionContracts.ts';
import { validatePartyIdentityLineageAcyclic } from './partyGovernanceResolutionValidators.ts';
import {
  DISALLOWED_PARTY_PII_FIELDS,
  PARTY_GOVERNANCE_NON_CLAIMS,
  PARTY_PROVISIONAL_PERMISSIONS,
  type PartyApprovalEvidenceRecord,
  type PartyEvidenceVerificationState,
  type PartyGovernanceNonClaims,
  type PartyId,
  type PartyIdentityRecord,
} from './partyIdentityContracts.ts';
import {
  RELATIONSHIP_HISTORY_CONTRACT_VERSION,
  type RelationshipVersionSnapshotId,
  type RelationshipVersionSnapshotRecord,
} from './partyRelationshipHistoryContracts.ts';
import { lookupSnapshotAsOf } from './partyRelationshipHistoryValidators.ts';
import {
  PROCUREMENT_INTELLIGENCE_CONTRACT_VERSION,
  type ProcurementIntelligenceReport,
  type ProcurementPriceVisibilityAssessment,
  type SupplierEvidenceSummary,
} from './procurementIntelligenceContracts.ts';
import { evaluateProcurementPriceVisibility } from './procurementIntelligenceValidators.ts';
import {
  ActorKind,
  type AuthPrincipal,
  type PermissionCode,
  type TenantContext,
  type TenantId,
} from './security.ts';
import type {
  PartyHoldRestrictionEvidence,
  SupplierRelationshipId,
  SupplierRelationshipRecord,
} from './supplierRelationshipContracts.ts';

// ---------------------------------------------------------------------------
// Schema Version & Bounds
// ---------------------------------------------------------------------------

export const SUPPLIER_PERFORMANCE_BRIDGE_VERSION = 'p5.14.v1' as const;

export const MAX_BRIDGE_COLLECTION_SIZE = 200 as const;
export const MAX_BRIDGE_ID_LENGTH = 128 as const;
export const MAX_BRIDGE_NESTING_DEPTH = 14 as const;
export const MAX_BRIDGE_SCANNED_NODES = 10_000 as const;

const SAFE_ID_PATTERN = /^[A-Za-z0-9._:-]+$/;
const ISO_UTC_PATTERN =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?Z$/;
const PROTOTYPE_POLLUTION_KEYS: ReadonlySet<string> = new Set([
  '__proto__',
  'constructor',
  'prototype',
]);

// REM-05C (S20-PII-01): case-insensitive normalization matching Session 17
const NORMALIZED_DISALLOWED_PII_KEYS: ReadonlySet<string> = new Set(
  Array.from(DISALLOWED_PARTY_PII_FIELDS, (k) => k.toLowerCase()),
);

const VALID_VERIFICATION_STATES: ReadonlySet<PartyEvidenceVerificationState> = new Set([
  'UNVERIFIED_SUBMITTED',
  'MISSING',
  'NOT_APPLICABLE',
  'PENDING_MANUAL_REVIEW',
  'MANUALLY_REVIEWED_INTERNAL',
  'CONFLICTED',
  'EXPIRED',
  'REJECTED',
]);

// ---------------------------------------------------------------------------
// Explicit Non-Claims (`p5.14.v1` extending `p5.2.v1`)
// ---------------------------------------------------------------------------

export interface SupplierPerformanceBridgeNonClaims extends PartyGovernanceNonClaims {
  readonly supplierPerformanceBridgeVersion: typeof SUPPLIER_PERFORMANCE_BRIDGE_VERSION;
  readonly p413ContractVersion: typeof PROCUREMENT_INTELLIGENCE_CONTRACT_VERSION;
  readonly p513ContractVersion: typeof RELATIONSHIP_HISTORY_CONTRACT_VERSION;
  readonly isReadOnlyPassThroughOnly: true;
  readonly isAggregatedAcrossSupplierIds: false;
  readonly aggregationPolicyStatus: 'UNRESOLVED_POLICY_REQUIRED';
  readonly duplicatesP413Formulas: false;
  readonly isSupplierRankingAutomated: false;
  readonly isAutomaticSupplierSelection: false;
  readonly rankingPolicyStatus: 'UNRESOLVED_POLICY_REQUIRED';
  readonly isInferredSupplierEquivalenceAllowed: false;
  readonly isPersistedAuditRecord: false;
  readonly isImmutableDatabaseStorage: false;
  readonly isAppendOnlyStorageGuaranteed: false;
  readonly isDurableIdempotency: false;
  readonly isDatabaseUnique: false;
  readonly isProductionReady: false;
  readonly rolePermissionMatrixVerified: false;
  readonly aiAuthorityLevel: AiAuthorityLevel.None;
  readonly sourceP413AiAuthorityLevel: AiAuthorityLevel.AdvisoryOnly;
}

export const SUPPLIER_PERFORMANCE_BRIDGE_NON_CLAIMS: SupplierPerformanceBridgeNonClaims =
  Object.freeze({
    ...PARTY_GOVERNANCE_NON_CLAIMS,
    supplierPerformanceBridgeVersion: SUPPLIER_PERFORMANCE_BRIDGE_VERSION,
    p413ContractVersion: PROCUREMENT_INTELLIGENCE_CONTRACT_VERSION,
    p513ContractVersion: RELATIONSHIP_HISTORY_CONTRACT_VERSION,
    isReadOnlyPassThroughOnly: true,
    isAggregatedAcrossSupplierIds: false,
    aggregationPolicyStatus: 'UNRESOLVED_POLICY_REQUIRED',
    duplicatesP413Formulas: false,
    isSupplierRankingAutomated: false,
    isAutomaticSupplierSelection: false,
    rankingPolicyStatus: 'UNRESOLVED_POLICY_REQUIRED',
    isInferredSupplierEquivalenceAllowed: false,
    isPersistedAuditRecord: false,
    isImmutableDatabaseStorage: false,
    isAppendOnlyStorageGuaranteed: false,
    isDurableIdempotency: false,
    isDatabaseUnique: false,
    isProductionReady: false,
    rolePermissionMatrixVerified: false,
    aiAuthorityLevel: AiAuthorityLevel.None,
    sourceP413AiAuthorityLevel: AiAuthorityLevel.AdvisoryOnly,
  });

// ---------------------------------------------------------------------------
// Error Codes, Findings & Result Types
// ---------------------------------------------------------------------------

export enum SupplierPerformanceBridgeErrorCode {
  MalformedInput = 'SUP_PERF_BRIDGE_MALFORMED_INPUT',
  UnknownField = 'SUP_PERF_BRIDGE_UNKNOWN_FIELD',
  PrototypePollutionKey = 'SUP_PERF_BRIDGE_PROTOTYPE_POLLUTION_KEY',
  AccessorPropertyForbidden = 'SUP_PERF_BRIDGE_ACCESSOR_PROPERTY_FORBIDDEN',
  CircularReference = 'SUP_PERF_BRIDGE_CIRCULAR_REFERENCE',
  DepthOrNodeLimitExceeded = 'SUP_PERF_BRIDGE_DEPTH_OR_NODE_LIMIT_EXCEEDED',
  CollectionLimitExceeded = 'SUP_PERF_BRIDGE_COLLECTION_LIMIT_EXCEEDED',
  DisallowedPiiField = 'SUP_PERF_BRIDGE_DISALLOWED_PII_FIELD',
  InvalidIdentifier = 'SUP_PERF_BRIDGE_INVALID_IDENTIFIER',
  TenantContextUnverified = 'SUP_PERF_BRIDGE_TENANT_CONTEXT_UNVERIFIED',
  TenantMismatch = 'SUP_PERF_BRIDGE_TENANT_MISMATCH',
  PartyMismatch = 'SUP_PERF_BRIDGE_PARTY_MISMATCH',
  PermissionDenied = 'SUP_PERF_BRIDGE_PERMISSION_DENIED',
  AiAuthorityForbidden = 'SUP_PERF_BRIDGE_AI_AUTHORITY_FORBIDDEN',
  PartyHoldRestricted = 'SUP_PERF_BRIDGE_PARTY_HOLD_RESTRICTED',
  InvalidApprovalEvidence = 'SUP_PERF_BRIDGE_INVALID_APPROVAL_EVIDENCE',
  InvalidSourceVersion = 'SUP_PERF_BRIDGE_INVALID_SOURCE_VERSION',
  StaleSourceSnapshot = 'SUP_PERF_BRIDGE_STALE_SOURCE_SNAPSHOT',
  AggregationForbidden = 'SUP_PERF_BRIDGE_AGGREGATION_FORBIDDEN',
  RankingOrSelectionForbidden = 'SUP_PERF_BRIDGE_RANKING_OR_SELECTION_FORBIDDEN',
  EquivalenceInferenceForbidden = 'SUP_PERF_BRIDGE_EQUIVALENCE_INFERENCE_FORBIDDEN',
  MissingSupplierId = 'SUP_PERF_BRIDGE_MISSING_SUPPLIER_ID',
  DuplicateSupplierRelationship = 'SUP_PERF_BRIDGE_DUPLICATE_SUPPLIER_RELATIONSHIP',
  DuplicateSummaryForSupplierId = 'SUP_PERF_BRIDGE_DUPLICATE_SUMMARY_FOR_SUPPLIER_ID',
  UnmatchedSupplierSummary = 'SUP_PERF_BRIDGE_UNMATCHED_SUPPLIER_SUMMARY',
  MissingSourceSummary = 'SUP_PERF_BRIDGE_MISSING_SOURCE_SUMMARY',
  UnverifiedPromotedAsVerified = 'SUP_PERF_BRIDGE_UNVERIFIED_PROMOTED_AS_VERIFIED',
  ConflictedVerificationEvidence = 'SUP_PERF_BRIDGE_CONFLICTED_VERIFICATION_EVIDENCE',
  LineageCycleDetected = 'SUP_PERF_BRIDGE_LINEAGE_CYCLE_DETECTED',
  LineageMissing = 'SUP_PERF_BRIDGE_LINEAGE_MISSING',
  AmbiguousSplitLineage = 'SUP_PERF_BRIDGE_AMBIGUOUS_SPLIT_LINEAGE',
  SnapshotChainInvalid = 'SUP_PERF_BRIDGE_SNAPSHOT_CHAIN_INVALID',
  SnapshotLookupAmbiguous = 'SUP_PERF_BRIDGE_SNAPSHOT_LOOKUP_AMBIGUOUS',
  InvalidNonClaims = 'SUP_PERF_BRIDGE_INVALID_NON_CLAIMS',
  PriceRedactionMismatch = 'SUP_PERF_BRIDGE_PRICE_REDACTION_MISMATCH',
}

export enum SupplierPerformanceBridgeSeverity {
  Info = 'INFO',
  Warning = 'WARNING',
  Error = 'ERROR',
  Critical = 'CRITICAL',
}

export interface SupplierPerformanceBridgeFinding {
  readonly code: SupplierPerformanceBridgeErrorCode;
  readonly severity: SupplierPerformanceBridgeSeverity;
  readonly field: string;
  readonly message: string;
}

// ---------------------------------------------------------------------------
// Lineage Resolution Contracts (`P5R-F04` / `P5.11` Reuse)
// ---------------------------------------------------------------------------

export type SupplierLineageResolutionState =
  | 'RESOLVED_EXACT'
  | 'RESOLVED_VIA_ACYCLIC_LINEAGE'
  | 'AMBIGUOUS_SPLIT'
  | 'LINEAGE_MISSING'
  | 'CYCLE_DETECTED'
  | 'INVALID_INPUT';

export interface SupplierLineageResolutionInput {
  readonly tenantId: TenantId;
  readonly startPartyId: PartyId;
  readonly edges: readonly PartyIdentityLineageEdge[];
  readonly targetPartyId?: PartyId | null;
  readonly asOfIso?: string | null;
  readonly requireLineage?: boolean;
}

export interface SupplierLineageResolutionResult {
  readonly valid: boolean;
  readonly state: SupplierLineageResolutionState;
  readonly startPartyId: PartyId | null;
  readonly resolvedPartyIds: readonly PartyId[];
  readonly traversedEdges: readonly PartyIdentityLineageEdge[];
  readonly isAcyclic: boolean;
  readonly isCrossSupplierAggregated: false;
  readonly findings: readonly SupplierPerformanceBridgeFinding[];
}

// ---------------------------------------------------------------------------
// Bridge Request & Output DTOs (Per-SupplierId Pass-Through Only)
// ---------------------------------------------------------------------------

export interface SupplierVerificationReferenceSummary {
  readonly verificationRecordId: PartyVerificationRecord['verificationRecordId'];
  readonly targetEntityId: string;
  readonly verificationKind: PartyVerificationRecord['verificationKind'];
  readonly verificationState: PartyEvidenceVerificationState;
  readonly isVerifiedInternalOnly: boolean;
  readonly isExternalAuthorityVerified: false;
  readonly conflictNote: string | null;
  readonly version: number;
}

export interface SupplierDuplicateCaseFlag {
  readonly candidateId: DuplicateCandidateRecord['candidateId'];
  readonly caseStatus: DuplicateCandidateRecord['caseStatus'];
  readonly aiAdvisoryOnly: boolean;
  readonly isIdentityMerged: false;
}

export interface SupplierSnapshotContextRef {
  readonly asOfIso: string | null;
  readonly resolutionState: 'FOUND' | 'NO_EFFECTIVE_SNAPSHOT' | 'NOT_REQUESTED';
  readonly snapshotId: RelationshipVersionSnapshotId | null;
  readonly snapshotVersion: number | null;
  readonly snapshotContractVersion: typeof RELATIONSHIP_HISTORY_CONTRACT_VERSION;
  readonly isPersistedAuditRecord: false;
  readonly isImmutableDatabaseStorage: false;
}

export type BridgeEntryStatus =
  | 'AVAILABLE_READ_ONLY_VERBATIM'
  | 'MISSING_SOURCE_SUMMARY'
  | 'PARTIAL_OR_UNVERIFIED_EVIDENCE'
  | 'CONFLICTED_EVIDENCE';

export interface SupplierPerformanceBridgeEntry {
  readonly supplierId: SupplierId;
  readonly supplierRelationshipId: SupplierRelationshipId;
  readonly partyId: PartyId;
  readonly tenantId: TenantId;
  readonly entryStatus: BridgeEntryStatus;
  readonly sourceReportId: ProcurementIntelligenceReport['reportId'];
  readonly sourceP413Version: typeof PROCUREMENT_INTELLIGENCE_CONTRACT_VERSION;
  readonly sourcePeriodStartIso: string;
  readonly sourcePeriodEndIso: string;
  readonly relationshipVersion: number;
  /** Verbatim P4.13 `SupplierEvidenceSummary` — ZERO recomputation, ZERO cross-SupplierId math. */
  readonly supplierEvidenceSummary: SupplierEvidenceSummary | null;
  /** Independently re-evaluated P4.13 price visibility assessment (`rolePermissionMatrixVerified: false`). */
  readonly priceVisibility: ProcurementPriceVisibilityAssessment;
  readonly verificationRefs: readonly SupplierVerificationReferenceSummary[];
  readonly duplicateCaseFlags: readonly SupplierDuplicateCaseFlag[];
  readonly lineageResolution: SupplierLineageResolutionResult;
  readonly snapshotContext: SupplierSnapshotContextRef;
  readonly hasUnverifiedOrConflictedEvidence: boolean;
  readonly isExternalAuthorityVerified: false;
  readonly isAggregatedWithOtherSuppliers: false;
  readonly isAutomaticRanking: false;
  readonly isAutomaticSupplierSelection: false;
  readonly rankingPolicyStatus: 'UNRESOLVED_POLICY_REQUIRED';
  readonly aggregationPolicyStatus: 'UNRESOLVED_POLICY_REQUIRED';
  readonly isPersistedAuditRecord: false;
}

export interface SupplierPerformanceBridgeRequest {
  readonly tenantContext: TenantContext;
  readonly actor: AuthPrincipal;
  readonly requiredPermission: PermissionCode;
  readonly expectedP413Version: string;
  readonly partyRecords: readonly PartyIdentityRecord[];
  readonly partyHoldEvidences: readonly PartyHoldRestrictionEvidence[];
  readonly supplierRelationships: readonly SupplierRelationshipRecord[];
  readonly p413Report: ProcurementIntelligenceReport;
  readonly verificationRecords: readonly PartyVerificationRecord[];
  readonly duplicateCandidates: readonly DuplicateCandidateRecord[];
  readonly lineageEdges: readonly PartyIdentityLineageEdge[];
  readonly snapshotsByRelationshipId: Readonly<
    Record<string, readonly RelationshipVersionSnapshotRecord[]>
  >;
  readonly asOfIso: string | null;
  readonly referenceTimeIso: string;
  readonly requireLineage: boolean;
  readonly minExpectedRelationshipVersion?: Readonly<Record<string, number>>;
  /** Explicit guard flags — setting any to `true` fails closed immediately. */
  readonly requestCrossSupplierAggregation?: boolean;
  readonly requestCombinedRanking?: boolean;
  readonly inferEquivalenceFromNameOrTax?: boolean;
  readonly allowMissingIdentifierFallback?: boolean;
}

export interface SupplierPerformanceBridgeReport {
  readonly bridgeVersion: typeof SUPPLIER_PERFORMANCE_BRIDGE_VERSION;
  readonly tenantId: TenantId;
  readonly sourceReportId: ProcurementIntelligenceReport['reportId'];
  readonly sourceP413Version: typeof PROCUREMENT_INTELLIGENCE_CONTRACT_VERSION;
  readonly sourcePeriodStartIso: string;
  readonly sourcePeriodEndIso: string;
  readonly priceVisibility: ProcurementPriceVisibilityAssessment;
  /** Strictly one entry per canonical `(supplierId, supplierRelationshipId)`, sorted ASCII. */
  readonly entries: readonly SupplierPerformanceBridgeEntry[];
  /** Preserved non-discarded source summaries that lacked a matching relationship record. */
  readonly unmatchedSourceSupplierIds: readonly SupplierId[];
  readonly totalSourceSummariesSeen: number;
  readonly isAggregatedAcrossSupplierIds: false;
  readonly aggregationPolicyStatus: 'UNRESOLVED_POLICY_REQUIRED';
  readonly isAutomaticRanking: false;
  readonly isAutomaticSupplierSelection: false;
  readonly rankingPolicyStatus: 'UNRESOLVED_POLICY_REQUIRED';
  readonly isPersistedAuditRecord: false;
  readonly isImmutableDatabaseStorage: false;
  readonly rolePermissionMatrixVerified: false;
  readonly nonClaims: SupplierPerformanceBridgeNonClaims;
}

export interface SupplierPerformanceBridgeResult {
  readonly valid: boolean;
  readonly value: SupplierPerformanceBridgeReport | null;
  readonly findings: readonly SupplierPerformanceBridgeFinding[];
  readonly contractVersion: typeof SUPPLIER_PERFORMANCE_BRIDGE_VERSION;
  readonly nonClaims: SupplierPerformanceBridgeNonClaims;
}

// ---------------------------------------------------------------------------
// Closed Request Key Allowlist
// ---------------------------------------------------------------------------

const REQUEST_KEYS: ReadonlySet<string> = new Set([
  'tenantContext',
  'actor',
  'requiredPermission',
  'expectedP413Version',
  'partyRecords',
  'partyHoldEvidences',
  'supplierRelationships',
  'p413Report',
  'verificationRecords',
  'duplicateCandidates',
  'lineageEdges',
  'snapshotsByRelationshipId',
  'asOfIso',
  'referenceTimeIso',
  'requireLineage',
  'minExpectedRelationshipVersion',
  'requestCrossSupplierAggregation',
  'requestCombinedRanking',
  'inferEquivalenceFromNameOrTax',
  'allowMissingIdentifierFallback',
]);

// ---------------------------------------------------------------------------
// Pure Helpers (Zero Clock / Random / Locale / External APIs)
// ---------------------------------------------------------------------------

function compareAscii(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function makeFinding(
  code: SupplierPerformanceBridgeErrorCode,
  severity: SupplierPerformanceBridgeSeverity,
  field: string,
  message: string,
): SupplierPerformanceBridgeFinding {
  return Object.freeze({ code, severity, field, message });
}

function hasBlockingError(findings: readonly SupplierPerformanceBridgeFinding[]): boolean {
  return findings.some(
    (f) =>
      f.severity === SupplierPerformanceBridgeSeverity.Error ||
      f.severity === SupplierPerformanceBridgeSeverity.Critical,
  );
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function isRecordShape(value: unknown): boolean {
  return isPlainObject(value);
}

function deepFreeze<T>(value: T, seen: Set<unknown> = new Set()): T {
  if (typeof value !== 'object' || value === null || seen.has(value)) {
    return value;
  }
  seen.add(value);
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      deepFreeze(value[i], seen);
    }
  } else {
    const keys = Object.keys(value as Record<string, unknown>);
    for (let i = 0; i < keys.length; i += 1) {
      deepFreeze((value as Record<string, unknown>)[keys[i]], seen);
    }
  }
  return Object.freeze(value);
}

function isSafeId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length >= 1 &&
    value.length <= MAX_BRIDGE_ID_LENGTH &&
    SAFE_ID_PATTERN.test(value)
  );
}

function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

function daysInMonth(year: number, month: number): number {
  switch (month) {
    case 2:
      return isLeapYear(year) ? 29 : 28;
    case 4:
    case 6:
    case 9:
    case 11:
      return 30;
    default:
      return 31;
  }
}

function parseIsoUtcToEpochMs(input: unknown): number | null {
  if (typeof input !== 'string') return null;
  const m = ISO_UTC_PATTERN.exec(input);
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const hour = Number(m[4]);
  const minute = Number(m[5]);
  const second = Number(m[6]);
  const ms = Number((m[7] ?? '0').padEnd(3, '0'));
  if (year < 1900 || year > 9999) return null;
  if (month < 1 || month > 12) return null;
  if (day < 1 || day > daysInMonth(year, month)) return null;
  if (hour < 0 || hour > 23) return null;
  if (minute < 0 || minute > 59) return null;
  if (second < 0 || second > 59) return null;
  const y = month <= 2 ? year - 1 : year;
  const era = Math.floor(y / 400);
  const yoe = y - era * 400;
  const mp = month > 2 ? month - 3 : month + 9;
  const doy = Math.floor((153 * mp + 2) / 5) + day - 1;
  const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
  const days = era * 146_097 + doe - 719_468;
  return ((days * 24 + hour) * 60 + minute) * 60_000 + second * 1_000 + ms;
}

function failResult(
  findings: readonly SupplierPerformanceBridgeFinding[],
): SupplierPerformanceBridgeResult {
  return Object.freeze({
    valid: false,
    value: null,
    findings: Object.freeze([...findings]),
    contractVersion: SUPPLIER_PERFORMANCE_BRIDGE_VERSION,
    nonClaims: SUPPLIER_PERFORMANCE_BRIDGE_NON_CLAIMS,
  });
}

function scanHostileAndPii(
  root: unknown,
  rootField: string,
  findings: SupplierPerformanceBridgeFinding[],
): boolean {
  const active = new WeakSet<object>();
  let nodes = 0;
  let ok = true;

  function visit(node: unknown, path: string, depth: number): void {
    if (node === null || typeof node !== 'object') return;
    nodes += 1;
    if (nodes > MAX_BRIDGE_SCANNED_NODES) {
      findings.push(
        makeFinding(
          SupplierPerformanceBridgeErrorCode.DepthOrNodeLimitExceeded,
          SupplierPerformanceBridgeSeverity.Critical,
          path,
          `Input exceeds max scanned node limit (${MAX_BRIDGE_SCANNED_NODES}).`,
        ),
      );
      ok = false;
      return;
    }
    if (depth > MAX_BRIDGE_NESTING_DEPTH) {
      findings.push(
        makeFinding(
          SupplierPerformanceBridgeErrorCode.DepthOrNodeLimitExceeded,
          SupplierPerformanceBridgeSeverity.Critical,
          path,
          `Input exceeds max nesting depth (${MAX_BRIDGE_NESTING_DEPTH}).`,
        ),
      );
      ok = false;
      return;
    }
    if (active.has(node)) {
      findings.push(
        makeFinding(
          SupplierPerformanceBridgeErrorCode.CircularReference,
          SupplierPerformanceBridgeSeverity.Critical,
          path,
          'Circular reference detected.',
        ),
      );
      ok = false;
      return;
    }
    if (Array.isArray(node)) {
      if (node.length > MAX_BRIDGE_COLLECTION_SIZE) {
        findings.push(
          makeFinding(
            SupplierPerformanceBridgeErrorCode.CollectionLimitExceeded,
            SupplierPerformanceBridgeSeverity.Error,
            path,
            `Array exceeds max collection limit (${MAX_BRIDGE_COLLECTION_SIZE}).`,
          ),
        );
        ok = false;
        return;
      }
      active.add(node);
      for (let i = 0; i < node.length; i += 1) {
        const desc = Object.getOwnPropertyDescriptor(node, String(i));
        if (desc && (typeof desc.get === 'function' || typeof desc.set === 'function')) {
          findings.push(
            makeFinding(
              SupplierPerformanceBridgeErrorCode.AccessorPropertyForbidden,
              SupplierPerformanceBridgeSeverity.Critical,
              `${path}[${i}]`,
              'Accessor property is forbidden.',
            ),
          );
          ok = false;
          continue;
        }
        visit(node[i], `${path}[${i}]`, depth + 1);
        if (!ok) break;
      }
      active.delete(node);
      return;
    }
    if (!isPlainObject(node)) {
      findings.push(
        makeFinding(
          SupplierPerformanceBridgeErrorCode.MalformedInput,
          SupplierPerformanceBridgeSeverity.Error,
          path,
          'Only plain objects and arrays are permitted.',
        ),
      );
      ok = false;
      return;
    }
    active.add(node);
    const keys = Reflect.ownKeys(node);
    for (let i = 0; i < keys.length; i += 1) {
      const k = keys[i];
      if (typeof k !== 'string') {
        findings.push(
          makeFinding(
            SupplierPerformanceBridgeErrorCode.MalformedInput,
            SupplierPerformanceBridgeSeverity.Error,
            path,
            'Symbol keys are forbidden.',
          ),
        );
        ok = false;
        continue;
      }
      const keyPath = `${path}.${k}`;
      if (PROTOTYPE_POLLUTION_KEYS.has(k)) {
        findings.push(
          makeFinding(
            SupplierPerformanceBridgeErrorCode.PrototypePollutionKey,
            SupplierPerformanceBridgeSeverity.Critical,
            keyPath,
            `Forbidden prototype key "${k}".`,
          ),
        );
        ok = false;
        continue;
      }
      if (NORMALIZED_DISALLOWED_PII_KEYS.has(k.toLowerCase())) {
        findings.push(
          makeFinding(
            SupplierPerformanceBridgeErrorCode.DisallowedPiiField,
            SupplierPerformanceBridgeSeverity.Critical,
            keyPath,
            `Disallowed PII field "${k}" is forbidden.`,
          ),
        );
        ok = false;
        continue;
      }
      const desc = Object.getOwnPropertyDescriptor(node, k);
      if (desc && (typeof desc.get === 'function' || typeof desc.set === 'function')) {
        findings.push(
          makeFinding(
            SupplierPerformanceBridgeErrorCode.AccessorPropertyForbidden,
            SupplierPerformanceBridgeSeverity.Critical,
            keyPath,
            `Accessor property "${k}" is forbidden.`,
          ),
        );
        ok = false;
        continue;
      }
      visit(node[k], keyPath, depth + 1);
      if (!ok) break;
    }
    active.delete(node);
  }

  visit(root, rootField, 0);
  return ok;
}

function validateHoldReleaseApproval(
  release: PartyApprovalEvidenceRecord,
  tenantId: TenantId,
  partyId: PartyId,
  referenceTimeMs: number | null,
  field: string,
  findings: SupplierPerformanceBridgeFinding[],
): boolean {
  if (!isPlainObject(release)) {
    findings.push(
      makeFinding(
        SupplierPerformanceBridgeErrorCode.InvalidApprovalEvidence,
        SupplierPerformanceBridgeSeverity.Critical,
        field,
        'party_hold_release approvalEvidence must be a plain object.',
      ),
    );
    return false;
  }
  let ok = true;
  if (release.tenantId !== tenantId) {
    findings.push(
      makeFinding(
        SupplierPerformanceBridgeErrorCode.TenantMismatch,
        SupplierPerformanceBridgeSeverity.Critical,
        `${field}.tenantId`,
        'party_hold_release approvalEvidence tenantId mismatch.',
      ),
    );
    ok = false;
  }
  if (release.subjectType !== 'party_hold_release' || release.subjectId !== partyId) {
    findings.push(
      makeFinding(
        SupplierPerformanceBridgeErrorCode.InvalidApprovalEvidence,
        SupplierPerformanceBridgeSeverity.Critical,
        `${field}.subjectId`,
        'party_hold_release must bind subjectType="party_hold_release" and subjectId=partyId.',
      ),
    );
    ok = false;
  }
  if (release.status !== 'approved') {
    findings.push(
      makeFinding(
        SupplierPerformanceBridgeErrorCode.InvalidApprovalEvidence,
        SupplierPerformanceBridgeSeverity.Critical,
        `${field}.status`,
        'party_hold_release approvalEvidence status must be "approved".',
      ),
    );
    ok = false;
  }
  if (release.approverActorKind === ActorKind.AiAgent) {
    findings.push(
      makeFinding(
        SupplierPerformanceBridgeErrorCode.AiAuthorityForbidden,
        SupplierPerformanceBridgeSeverity.Critical,
        `${field}.approverActorKind`,
        'AI agents cannot approve party_hold_release (`NO_AI`).',
      ),
    );
    ok = false;
  } else if (release.approverActorKind !== ActorKind.HumanUser) {
    findings.push(
      makeFinding(
        SupplierPerformanceBridgeErrorCode.InvalidApprovalEvidence,
        SupplierPerformanceBridgeSeverity.Critical,
        `${field}.approverActorKind`,
        'party_hold_release approverActorKind must be human_user.',
      ),
    );
    ok = false;
  }
  if (release.approverActorId === release.submitterActorId) {
    findings.push(
      makeFinding(
        SupplierPerformanceBridgeErrorCode.InvalidApprovalEvidence,
        SupplierPerformanceBridgeSeverity.Critical,
        `${field}.approverActorId`,
        'party_hold_release violates SoD (approverActorId === submitterActorId).',
      ),
    );
    ok = false;
  }
  if (release.approverPermissionGranted !== true || release.isPersistedAuditRecord !== false) {
    findings.push(
      makeFinding(
        SupplierPerformanceBridgeErrorCode.InvalidApprovalEvidence,
        SupplierPerformanceBridgeSeverity.Critical,
        field,
        'party_hold_release requires approverPermissionGranted=true and isPersistedAuditRecord=false.',
      ),
    );
    ok = false;
  }
  if (release.expiresAtIso !== null && referenceTimeMs !== null) {
    const expMs = parseIsoUtcToEpochMs(release.expiresAtIso);
    if (expMs === null || expMs < referenceTimeMs) {
      findings.push(
        makeFinding(
          SupplierPerformanceBridgeErrorCode.InvalidApprovalEvidence,
          SupplierPerformanceBridgeSeverity.Critical,
          `${field}.expiresAtIso`,
          'party_hold_release approvalEvidence is expired or invalid.',
        ),
      );
      ok = false;
    }
  }
  return ok;
}

// ---------------------------------------------------------------------------
// Public Helper 1: Read-Only Acyclic Party Lineage Resolver (P5.11 Reuse)
// ---------------------------------------------------------------------------

/**
 * Deterministically walks P5.11 `PartyIdentityLineageEdge` records starting at
 * `startPartyId` after running canonical `validatePartyIdentityLineageAcyclic`.
 * Returns `AMBIGUOUS_SPLIT` when a `1 -> N` split lacks disambiguating context.
 * NEVER aggregates or merges `SupplierId`s.
 */
export function resolveSupplierPartyLineage(
  input: unknown,
): SupplierLineageResolutionResult {
  const findings: SupplierPerformanceBridgeFinding[] = [];
  if (!isPlainObject(input)) {
    findings.push(
      makeFinding(
        SupplierPerformanceBridgeErrorCode.MalformedInput,
        SupplierPerformanceBridgeSeverity.Error,
        'lineage',
        'Lineage resolution input must be a plain object.',
      ),
    );
    return deepFreeze({
      valid: false,
      state: 'INVALID_INPUT',
      startPartyId: null,
      resolvedPartyIds: [],
      traversedEdges: [],
      isAcyclic: false,
      isCrossSupplierAggregated: false,
      findings,
    });
  }
  const tenantId = input.tenantId;
  const startPartyId = input.startPartyId;
  const edges = input.edges;
  const targetPartyId = input.targetPartyId ?? null;
  const asOfIso = input.asOfIso ?? null;
  const requireLineage = input.requireLineage === true;

  if (!isSafeId(tenantId) || !isSafeId(startPartyId) || !Array.isArray(edges)) {
    findings.push(
      makeFinding(
        SupplierPerformanceBridgeErrorCode.InvalidIdentifier,
        SupplierPerformanceBridgeSeverity.Error,
        'lineage',
        'tenantId, startPartyId, and edges array are required.',
      ),
    );
    return deepFreeze({
      valid: false,
      state: 'INVALID_INPUT',
      startPartyId: isSafeId(startPartyId) ? (startPartyId as PartyId) : null,
      resolvedPartyIds: [],
      traversedEdges: [],
      isAcyclic: false,
      isCrossSupplierAggregated: false,
      findings,
    });
  }

  const asOfMs = asOfIso === null ? null : parseIsoUtcToEpochMs(asOfIso);
  if (asOfIso !== null && asOfMs === null) {
    findings.push(
      makeFinding(
        SupplierPerformanceBridgeErrorCode.MalformedInput,
        SupplierPerformanceBridgeSeverity.Error,
        'lineage.asOfIso',
        'asOfIso must be null or a valid ISO-8601 UTC timestamp.',
      ),
    );
    return deepFreeze({
      valid: false,
      state: 'INVALID_INPUT',
      startPartyId: startPartyId as PartyId,
      resolvedPartyIds: [],
      traversedEdges: [],
      isAcyclic: false,
      isCrossSupplierAggregated: false,
      findings,
    });
  }

  const typedEdges = edges as readonly PartyIdentityLineageEdge[];
  const dagCheck = validatePartyIdentityLineageAcyclic(tenantId as TenantId, typedEdges);
  if (!dagCheck.isAcyclic) {
    findings.push(
      makeFinding(
        SupplierPerformanceBridgeErrorCode.LineageCycleDetected,
        SupplierPerformanceBridgeSeverity.Critical,
        'lineage.edges',
        `Party identity lineage contains a cycle (${dagCheck.cyclePartyIds.join(' -> ')}).`,
      ),
    );
    return deepFreeze({
      valid: false,
      state: 'CYCLE_DETECTED',
      startPartyId: startPartyId as PartyId,
      resolvedPartyIds: [],
      traversedEdges: [],
      isAcyclic: false,
      isCrossSupplierAggregated: false,
      findings,
    });
  }
  if (!dagCheck.valid) {
    for (let i = 0; i < dagCheck.findings.length; i += 1) {
      findings.push(
        makeFinding(
          SupplierPerformanceBridgeErrorCode.TenantMismatch,
          SupplierPerformanceBridgeSeverity.Critical,
          dagCheck.findings[i].field,
          dagCheck.findings[i].message,
        ),
      );
    }
    return deepFreeze({
      valid: false,
      state: 'INVALID_INPUT',
      startPartyId: startPartyId as PartyId,
      resolvedPartyIds: [],
      traversedEdges: [],
      isAcyclic: true,
      isCrossSupplierAggregated: false,
      findings,
    });
  }

  const eligibleEdges = typedEdges.filter((e) => {
    if (asOfMs === null) return true;
    const recMs = parseIsoUtcToEpochMs(e.recordedAtIso);
    return recMs !== null && recMs <= asOfMs;
  });

  const outgoing = new Map<PartyId, PartyIdentityLineageEdge[]>();
  for (let i = 0; i < eligibleEdges.length; i += 1) {
    const e = eligibleEdges[i];
    const bucket = outgoing.get(e.sourcePartyId) ?? [];
    bucket.push(e);
    outgoing.set(e.sourcePartyId, bucket);
  }
  for (const bucket of outgoing.values()) {
    bucket.sort((a, b) => compareAscii(a.lineageId, b.lineageId));
  }

  const visited: PartyId[] = [startPartyId as PartyId];
  const traversed: PartyIdentityLineageEdge[] = [];
  let cursor = startPartyId as PartyId;
  let guard = 0;

  while (guard < MAX_BRIDGE_COLLECTION_SIZE) {
    guard += 1;
    const nextEdges = outgoing.get(cursor) ?? [];
    if (nextEdges.length === 0) break;

    if (nextEdges.length > 1) {
      const splitEdges = nextEdges.filter((e) => e.relationKind === 'split_into');
      if (targetPartyId !== null) {
        const directMatch = nextEdges.filter((e) => e.targetPartyId === targetPartyId);
        if (directMatch.length === 1) {
          traversed.push(directMatch[0]);
          cursor = directMatch[0].targetPartyId;
          visited.push(cursor);
          continue;
        }
      }
      if (splitEdges.length > 1 || nextEdges.length > 1) {
        findings.push(
          makeFinding(
            SupplierPerformanceBridgeErrorCode.AmbiguousSplitLineage,
            SupplierPerformanceBridgeSeverity.Error,
            'lineage.edges',
            `Ambiguous 1->N lineage split at partyId "${cursor}" without disambiguating context.`,
          ),
        );
        return deepFreeze({
          valid: false,
          state: 'AMBIGUOUS_SPLIT',
          startPartyId: startPartyId as PartyId,
          resolvedPartyIds: visited,
          traversedEdges: traversed,
          isAcyclic: true,
          isCrossSupplierAggregated: false,
          findings,
        });
      }
    }

    const edge = nextEdges[0];
    traversed.push(edge);
    cursor = edge.targetPartyId;
    visited.push(cursor);
    if (targetPartyId !== null && cursor === targetPartyId) {
      break;
    }
  }

  if (traversed.length === 0 && requireLineage) {
    findings.push(
      makeFinding(
        SupplierPerformanceBridgeErrorCode.LineageMissing,
        SupplierPerformanceBridgeSeverity.Error,
        'lineage.edges',
        `Mandatory lineage is missing for partyId "${startPartyId}".`,
      ),
    );
    return deepFreeze({
      valid: false,
      state: 'LINEAGE_MISSING',
      startPartyId: startPartyId as PartyId,
      resolvedPartyIds: visited,
      traversedEdges: [],
      isAcyclic: true,
      isCrossSupplierAggregated: false,
      findings,
    });
  }

  return deepFreeze({
    valid: true,
    state: traversed.length > 0 ? 'RESOLVED_VIA_ACYCLIC_LINEAGE' : 'RESOLVED_EXACT',
    startPartyId: startPartyId as PartyId,
    resolvedPartyIds: visited,
    traversedEdges: traversed,
    isAcyclic: true,
    isCrossSupplierAggregated: false,
    findings,
  });
}

// ---------------------------------------------------------------------------
// Public Helper 2: Per-SupplierId Read-Only Performance Evidence Bridge
// ---------------------------------------------------------------------------

/**
 * Pure, deterministic, read-only pass-through bridge exposing verbatim P4.13
 * `SupplierEvidenceSummary` per canonical P4.3 `SupplierId`.
 * ZERO cross-`SupplierId` aggregation, ZERO recomputation, ZERO auto-ranking.
 */
export function buildSupplierPerformanceEvidenceBridge(
  input: unknown,
): SupplierPerformanceBridgeResult {
  const findings: SupplierPerformanceBridgeFinding[] = [];
  if (!scanHostileAndPii(input, 'request', findings)) {
    return failResult(findings);
  }
  if (!isPlainObject(input)) {
    findings.push(
      makeFinding(
        SupplierPerformanceBridgeErrorCode.MalformedInput,
        SupplierPerformanceBridgeSeverity.Error,
        'request',
        'Bridge request must be a plain object.',
      ),
    );
    return failResult(findings);
  }

  // Exact key allowlist check
  const reqKeys = Object.keys(input);
  for (let i = 0; i < reqKeys.length; i += 1) {
    if (!REQUEST_KEYS.has(reqKeys[i])) {
      findings.push(
        makeFinding(
          SupplierPerformanceBridgeErrorCode.UnknownField,
          SupplierPerformanceBridgeSeverity.Error,
          `request.${reqKeys[i]}`,
          `Unknown or forbidden field "${reqKeys[i]}".`,
        ),
      );
    }
  }

  const req = input as unknown as SupplierPerformanceBridgeRequest;

  // Hard anti-aggregation / anti-ranking / anti-inference gates (no dormant path)
  if (req.requestCrossSupplierAggregation === true) {
    findings.push(
      makeFinding(
        SupplierPerformanceBridgeErrorCode.AggregationForbidden,
        SupplierPerformanceBridgeSeverity.Critical,
        'request.requestCrossSupplierAggregation',
        'Cross-SupplierId aggregation is strictly forbidden until P5R-F03 and P5-OD-09 are owner-ratified.',
      ),
    );
  }
  if (req.requestCombinedRanking === true) {
    findings.push(
      makeFinding(
        SupplierPerformanceBridgeErrorCode.RankingOrSelectionForbidden,
        SupplierPerformanceBridgeSeverity.Critical,
        'request.requestCombinedRanking',
        'Combined supplier ranking or scoring is strictly forbidden (`UNRESOLVED_POLICY_REQUIRED`).',
      ),
    );
  }
  if (req.inferEquivalenceFromNameOrTax === true) {
    findings.push(
      makeFinding(
        SupplierPerformanceBridgeErrorCode.EquivalenceInferenceForbidden,
        SupplierPerformanceBridgeSeverity.Critical,
        'request.inferEquivalenceFromNameOrTax',
        'Inferring SupplierId equivalence from Party, name, contact, or tax identifiers is forbidden.',
      ),
    );
  }
  if (req.allowMissingIdentifierFallback === true) {
    findings.push(
      makeFinding(
        SupplierPerformanceBridgeErrorCode.MissingSupplierId,
        SupplierPerformanceBridgeSeverity.Critical,
        'request.allowMissingIdentifierFallback',
        'Fallback grouping on missing SupplierId is strictly forbidden.',
      ),
    );
  }

  // Tenant context gate
  if (!isPlainObject(req.tenantContext) || !isSafeId(req.tenantContext.tenantId)) {
    findings.push(
      makeFinding(
        SupplierPerformanceBridgeErrorCode.TenantContextUnverified,
        SupplierPerformanceBridgeSeverity.Critical,
        'request.tenantContext',
        'Valid tenantContext is required.',
      ),
    );
    return failResult(findings);
  }
  if (req.tenantContext.source === 'header_unverified') {
    findings.push(
      makeFinding(
        SupplierPerformanceBridgeErrorCode.TenantContextUnverified,
        SupplierPerformanceBridgeSeverity.Critical,
        'request.tenantContext.source',
        'header_unverified tenant context is denied fail-closed.',
      ),
    );
  }

  const tenantId = req.tenantContext.tenantId;

  // Actor, permission & NO_AI gate
  if (!isPlainObject(req.actor) || !isSafeId(req.actor.actorId)) {
    findings.push(
      makeFinding(
        SupplierPerformanceBridgeErrorCode.PermissionDenied,
        SupplierPerformanceBridgeSeverity.Critical,
        'request.actor',
        'Authenticated actor is required.',
      ),
    );
    return failResult(findings);
  }
  if (req.actor.actorKind === ActorKind.AiAgent) {
    findings.push(
      makeFinding(
        SupplierPerformanceBridgeErrorCode.AiAuthorityForbidden,
        SupplierPerformanceBridgeSeverity.Critical,
        'request.actor.actorKind',
        'AI agents cannot authorize or verify Supplier performance bridge access (`NO_AI`).',
      ),
    );
  }
  if (req.actor.tenantId !== tenantId) {
    findings.push(
      makeFinding(
        SupplierPerformanceBridgeErrorCode.TenantMismatch,
        SupplierPerformanceBridgeSeverity.Critical,
        'request.actor.tenantId',
        'Actor tenantId mismatches tenantContext.tenantId.',
      ),
    );
  }
  const perms = Array.isArray(req.actor.permissions) ? req.actor.permissions : [];
  if (
    req.requiredPermission !== PARTY_PROVISIONAL_PERMISSIONS.READ ||
    !perms.includes(req.requiredPermission)
  ) {
    findings.push(
      makeFinding(
        SupplierPerformanceBridgeErrorCode.PermissionDenied,
        SupplierPerformanceBridgeSeverity.Critical,
        'request.requiredPermission',
        `Actor lacks required provisional permission (${PARTY_PROVISIONAL_PERMISSIONS.READ}).`,
      ),
    );
  }

  // Reference time & asOfIso checks
  const refTimeMs = parseIsoUtcToEpochMs(req.referenceTimeIso);
  if (refTimeMs === null) {
    findings.push(
      makeFinding(
        SupplierPerformanceBridgeErrorCode.MalformedInput,
        SupplierPerformanceBridgeSeverity.Error,
        'request.referenceTimeIso',
        'referenceTimeIso must be a valid ISO-8601 UTC timestamp.',
      ),
    );
  }
  if (req.asOfIso !== null && parseIsoUtcToEpochMs(req.asOfIso) === null) {
    findings.push(
      makeFinding(
        SupplierPerformanceBridgeErrorCode.MalformedInput,
        SupplierPerformanceBridgeSeverity.Error,
        'request.asOfIso',
        'asOfIso must be null or a valid ISO-8601 UTC timestamp.',
      ),
    );
  }

  // P4.13 report version & non-claims check
  if (
    req.expectedP413Version !== PROCUREMENT_INTELLIGENCE_CONTRACT_VERSION ||
    !isPlainObject(req.p413Report) ||
    req.p413Report.contractVersion !== PROCUREMENT_INTELLIGENCE_CONTRACT_VERSION
  ) {
    findings.push(
      makeFinding(
        SupplierPerformanceBridgeErrorCode.InvalidSourceVersion,
        SupplierPerformanceBridgeSeverity.Critical,
        'request.p413Report.contractVersion',
        `Source P4.13 report must match canonical version "${PROCUREMENT_INTELLIGENCE_CONTRACT_VERSION}".`,
      ),
    );
    return failResult(findings);
  }
  if (req.p413Report.tenantId !== tenantId) {
    findings.push(
      makeFinding(
        SupplierPerformanceBridgeErrorCode.TenantMismatch,
        SupplierPerformanceBridgeSeverity.Critical,
        'request.p413Report.tenantId',
        'P4.13 report tenantId mismatches tenantContext.tenantId.',
      ),
    );
  }
  if (
    !isPlainObject(req.p413Report.nonClaims) ||
    req.p413Report.nonClaims.isSupplierRankingAutomated !== false ||
    req.p413Report.nonClaims.isSupplierSelectionAutomated !== false ||
    req.p413Report.nonClaims.rolePermissionMatrixVerified !== false ||
    req.p413Report.nonClaims.isPersisted !== false
  ) {
    findings.push(
      makeFinding(
        SupplierPerformanceBridgeErrorCode.InvalidNonClaims,
        SupplierPerformanceBridgeSeverity.Critical,
        'request.p413Report.nonClaims',
        'P4.13 report nonClaims must preserve non-automated, non-persisted, unverified-RBAC invariants.',
      ),
    );
  }

  // Independently re-evaluate P4.13 price visibility verbatim (zero trust of caller flag)
  const priceVisibility = evaluateProcurementPriceVisibility(req.actor, req.tenantContext);
  if (!priceVisibility.priceFieldsVisible && req.p413Report.priceVisibility.priceFieldsVisible) {
    findings.push(
      makeFinding(
        SupplierPerformanceBridgeErrorCode.PriceRedactionMismatch,
        SupplierPerformanceBridgeSeverity.Critical,
        'request.p413Report.priceVisibility',
        'Caller-supplied P4.13 report exposes price fields while actor is unauthorized.',
      ),
    );
  }

  // Array type validation
  if (
    !Array.isArray(req.partyRecords) ||
    !Array.isArray(req.partyHoldEvidences) ||
    !Array.isArray(req.supplierRelationships) ||
    !Array.isArray(req.p413Report.supplierSummaries) ||
    !Array.isArray(req.verificationRecords) ||
    !Array.isArray(req.duplicateCandidates) ||
    !Array.isArray(req.lineageEdges) ||
    !isPlainObject(req.snapshotsByRelationshipId)
  ) {
    findings.push(
      makeFinding(
        SupplierPerformanceBridgeErrorCode.MalformedInput,
        SupplierPerformanceBridgeSeverity.Error,
        'request',
        'Required collections must be arrays and snapshotsByRelationshipId must be a plain object.',
      ),
    );
    return failResult(findings);
  }

  // Index Parties & Hold evidences (fail closed on cross-tenant)
  const partyMap = new Map<PartyId, PartyIdentityRecord>();
  for (let i = 0; i < req.partyRecords.length; i += 1) {
    const p = req.partyRecords[i];
    if (!isRecordShape(p) || !isSafeId(p.partyId)) {
      findings.push(
        makeFinding(
          SupplierPerformanceBridgeErrorCode.InvalidIdentifier,
          SupplierPerformanceBridgeSeverity.Error,
          `request.partyRecords[${i}]`,
          'Invalid PartyIdentityRecord.',
        ),
      );
      continue;
    }
    if (p.tenantId !== tenantId) {
      findings.push(
        makeFinding(
          SupplierPerformanceBridgeErrorCode.TenantMismatch,
          SupplierPerformanceBridgeSeverity.Critical,
          `request.partyRecords[${i}].tenantId`,
          'Party record belongs to a different tenant.',
        ),
      );
      continue;
    }
    partyMap.set(p.partyId, p);
  }

  const holdByParty = new Map<PartyId, PartyHoldRestrictionEvidence>();
  for (let i = 0; i < req.partyHoldEvidences.length; i += 1) {
    const h = req.partyHoldEvidences[i];
    if (h.tenantId !== tenantId) {
      findings.push(
        makeFinding(
          SupplierPerformanceBridgeErrorCode.TenantMismatch,
          SupplierPerformanceBridgeSeverity.Critical,
          `request.partyHoldEvidences[${i}].tenantId`,
          'PartyHoldRestrictionEvidence belongs to a different tenant.',
        ),
      );
      continue;
    }
    holdByParty.set(h.partyId, h);
  }

  // Index source P4.13 summaries strictly by canonical SupplierId (zero merging)
  const summaryBySupplierId = new Map<SupplierId, SupplierEvidenceSummary>();
  const seenSourceSupplierIds: SupplierId[] = [];
  for (let i = 0; i < req.p413Report.supplierSummaries.length; i += 1) {
    const s = req.p413Report.supplierSummaries[i];
    if (!isRecordShape(s) || !isSafeId(s.supplierId)) {
      findings.push(
        makeFinding(
          SupplierPerformanceBridgeErrorCode.MissingSupplierId,
          SupplierPerformanceBridgeSeverity.Critical,
          `request.p413Report.supplierSummaries[${i}].supplierId`,
          'P4.13 SupplierEvidenceSummary is missing a valid canonical SupplierId.',
        ),
      );
      continue;
    }
    if (
      s.isAutomaticRanking !== false ||
      s.isAutomaticSupplierSelection !== false ||
      s.rankingPolicyStatus !== 'UNRESOLVED_POLICY_REQUIRED'
    ) {
      findings.push(
        makeFinding(
          SupplierPerformanceBridgeErrorCode.RankingOrSelectionForbidden,
          SupplierPerformanceBridgeSeverity.Critical,
          `request.p413Report.supplierSummaries[${i}]`,
          'P4.13 summary must preserve non-ranking/non-selection invariants.',
        ),
      );
    }
    if (
      !priceVisibility.priceFieldsVisible &&
      (s.financiallyMatchedEvidence.comparableMatchedAmountPaisa !== null ||
        s.financiallyMatchedEvidence.comparablePriceVariancePaisa !== null)
    ) {
      findings.push(
        makeFinding(
          SupplierPerformanceBridgeErrorCode.PriceRedactionMismatch,
          SupplierPerformanceBridgeSeverity.Critical,
          `request.p413Report.supplierSummaries[${i}].financiallyMatchedEvidence`,
          'Sensitive paisa amounts must remain null when price visibility is redacted.',
        ),
      );
    }
    if (summaryBySupplierId.has(s.supplierId)) {
      findings.push(
        makeFinding(
          SupplierPerformanceBridgeErrorCode.DuplicateSummaryForSupplierId,
          SupplierPerformanceBridgeSeverity.Critical,
          `request.p413Report.supplierSummaries[${i}].supplierId`,
          `Duplicate P4.13 summary for SupplierId "${s.supplierId}" (cannot silently combine or deduplicate).`,
        ),
      );
      continue;
    }
    summaryBySupplierId.set(s.supplierId, s);
    seenSourceSupplierIds.push(s.supplierId);
  }

  // Validate P5.11 verification & duplicate candidates (tenant isolation + zero false promotion)
  const verifByParty = new Map<PartyId, PartyVerificationRecord[]>();
  for (let i = 0; i < req.verificationRecords.length; i += 1) {
    const v = req.verificationRecords[i];
    if (v.tenantId !== tenantId) {
      findings.push(
        makeFinding(
          SupplierPerformanceBridgeErrorCode.TenantMismatch,
          SupplierPerformanceBridgeSeverity.Critical,
          `request.verificationRecords[${i}].tenantId`,
          'P5.11 verification record belongs to a different tenant.',
        ),
      );
      continue;
    }
    if (!VALID_VERIFICATION_STATES.has(v.verificationState)) {
      findings.push(
        makeFinding(
          SupplierPerformanceBridgeErrorCode.MalformedInput,
          SupplierPerformanceBridgeSeverity.Error,
          `request.verificationRecords[${i}].verificationState`,
          'Invalid PartyEvidenceVerificationState.',
        ),
      );
      continue;
    }
    if (v.isExternalAuthorityVerified !== false || v.isAutoPromoted !== false) {
      findings.push(
        makeFinding(
          SupplierPerformanceBridgeErrorCode.UnverifiedPromotedAsVerified,
          SupplierPerformanceBridgeSeverity.Critical,
          `request.verificationRecords[${i}]`,
          'Unverified evidence cannot claim external verification or auto-promotion.',
        ),
      );
    }
    const list = verifByParty.get(v.partyId) ?? [];
    list.push(v);
    verifByParty.set(v.partyId, list);
  }

  const dupByParty = new Map<PartyId, DuplicateCandidateRecord[]>();
  for (let i = 0; i < req.duplicateCandidates.length; i += 1) {
    const d = req.duplicateCandidates[i];
    if (d.tenantId !== tenantId) {
      findings.push(
        makeFinding(
          SupplierPerformanceBridgeErrorCode.TenantMismatch,
          SupplierPerformanceBridgeSeverity.Critical,
          `request.duplicateCandidates[${i}].tenantId`,
          'Duplicate candidate record belongs to a different tenant.',
        ),
      );
      continue;
    }
    if (d.isIdentityMerged !== false || d.autoMergePerformed !== false) {
      findings.push(
        makeFinding(
          SupplierPerformanceBridgeErrorCode.EquivalenceInferenceForbidden,
          SupplierPerformanceBridgeSeverity.Critical,
          `request.duplicateCandidates[${i}]`,
          'Duplicate candidates cannot assert merged identity or auto-merge.',
        ),
      );
    }
    const sList = dupByParty.get(d.sourceRef.partyId) ?? [];
    sList.push(d);
    dupByParty.set(d.sourceRef.partyId, sList);
    if (d.candidateRef.partyId !== d.sourceRef.partyId) {
      const cList = dupByParty.get(d.candidateRef.partyId) ?? [];
      cList.push(d);
      dupByParty.set(d.candidateRef.partyId, cList);
    }
  }

  // Validate P5.11 lineage DAG upfront
  if (req.lineageEdges.length > 0) {
    const dag = validatePartyIdentityLineageAcyclic(tenantId, req.lineageEdges);
    if (!dag.valid || !dag.isAcyclic) {
      findings.push(
        makeFinding(
          dag.isAcyclic
            ? SupplierPerformanceBridgeErrorCode.TenantMismatch
            : SupplierPerformanceBridgeErrorCode.LineageCycleDetected,
          SupplierPerformanceBridgeSeverity.Critical,
          'request.lineageEdges',
          `P5.11 lineage graph validation failed (${dag.isAcyclic ? 'cross-tenant/invalid edge' : 'cycle detected'}).`,
        ),
      );
    }
  }

  // Build strictly isolated per-(SupplierId, SupplierRelationshipId) entries
  const seenRelIds = new Set<string>();
  const matchedSourceSupplierIds = new Set<SupplierId>();
  const entries: SupplierPerformanceBridgeEntry[] = [];

  for (let i = 0; i < req.supplierRelationships.length; i += 1) {
    const rel = req.supplierRelationships[i];
    if (!isRecordShape(rel) || !isSafeId(rel.supplierId) || !isSafeId(rel.supplierRelationshipId)) {
      findings.push(
        makeFinding(
          SupplierPerformanceBridgeErrorCode.MissingSupplierId,
          SupplierPerformanceBridgeSeverity.Critical,
          `request.supplierRelationships[${i}]`,
          'SupplierRelationshipRecord requires valid supplierId and supplierRelationshipId.',
        ),
      );
      continue;
    }
    if (seenRelIds.has(rel.supplierRelationshipId)) {
      findings.push(
        makeFinding(
          SupplierPerformanceBridgeErrorCode.DuplicateSupplierRelationship,
          SupplierPerformanceBridgeSeverity.Critical,
          `request.supplierRelationships[${i}].supplierRelationshipId`,
          `Duplicate supplierRelationshipId "${rel.supplierRelationshipId}".`,
        ),
      );
      continue;
    }
    seenRelIds.add(rel.supplierRelationshipId);

    if (rel.tenantId !== tenantId) {
      findings.push(
        makeFinding(
          SupplierPerformanceBridgeErrorCode.TenantMismatch,
          SupplierPerformanceBridgeSeverity.Critical,
          `request.supplierRelationships[${i}].tenantId`,
          `Supplier relationship "${rel.supplierRelationshipId}" belongs to a different tenant.`,
        ),
      );
      continue;
    }

    const party = partyMap.get(rel.partyId);
    if (!party) {
      findings.push(
        makeFinding(
          SupplierPerformanceBridgeErrorCode.PartyMismatch,
          SupplierPerformanceBridgeSeverity.Critical,
          `request.supplierRelationships[${i}].partyId`,
          `Referenced PartyId "${rel.partyId}" missing from tenant-scoped partyRecords.`,
        ),
      );
      continue;
    }

    // Stale relationship version check
    const minVer = req.minExpectedRelationshipVersion?.[rel.supplierRelationshipId];
    if (minVer !== undefined && rel.version < minVer) {
      findings.push(
        makeFinding(
          SupplierPerformanceBridgeErrorCode.StaleSourceSnapshot,
          SupplierPerformanceBridgeSeverity.Critical,
          `request.supplierRelationships[${i}].version`,
          `Relationship "${rel.supplierRelationshipId}" version (${rel.version}) is stale (< ${minVer}).`,
        ),
      );
    }

    // Strict PARTY_HOLD check (`WSB-V2-OBS-01` binding parity: status + subjectId)
    const holdEv = holdByParty.get(rel.partyId);
    const onHold =
      party.lifecycleStatus === 'restricted_hold' || (holdEv !== undefined && holdEv.isHoldActive);
    if (onHold) {
      if (!holdEv || holdEv.releaseApprovalEvidence === null) {
        findings.push(
          makeFinding(
            SupplierPerformanceBridgeErrorCode.PartyHoldRestricted,
            SupplierPerformanceBridgeSeverity.Critical,
            `request.supplierRelationships[${i}]`,
            `PARTY_HOLD blocks bridge access for partyId "${rel.partyId}" without valid party_hold_release approval.`,
          ),
        );
      } else {
        validateHoldReleaseApproval(
          holdEv.releaseApprovalEvidence,
          tenantId,
          rel.partyId,
          refTimeMs,
          `request.partyHoldEvidences[${rel.partyId}].releaseApprovalEvidence`,
          findings,
        );
      }
    }

    // P5.11 lineage resolution per Party (never combining SupplierIds)
    const lineageRes = resolveSupplierPartyLineage({
      tenantId,
      startPartyId: rel.partyId,
      edges: req.lineageEdges,
      asOfIso: req.asOfIso,
      requireLineage: req.requireLineage,
    });
    if (!lineageRes.valid) {
      findings.push(...lineageRes.findings);
    }

    // P5.13 historical snapshot lookup (non-persistent, pure chain)
    let snapshotContext: SupplierSnapshotContextRef = {
      asOfIso: req.asOfIso,
      resolutionState: 'NOT_REQUESTED',
      snapshotId: null,
      snapshotVersion: null,
      snapshotContractVersion: RELATIONSHIP_HISTORY_CONTRACT_VERSION,
      isPersistedAuditRecord: false,
      isImmutableDatabaseStorage: false,
    };
    const relSnapshots = req.snapshotsByRelationshipId[rel.supplierRelationshipId];
    if (req.asOfIso !== null && Array.isArray(relSnapshots)) {
      const lookupRes = lookupSnapshotAsOf(relSnapshots, req.asOfIso);
      if (!lookupRes.valid || lookupRes.value === null) {
        const isAmbig = lookupRes.findings.some((f) => f.message.includes('ambiguous'));
        findings.push(
          makeFinding(
            isAmbig
              ? SupplierPerformanceBridgeErrorCode.SnapshotLookupAmbiguous
              : SupplierPerformanceBridgeErrorCode.SnapshotChainInvalid,
            SupplierPerformanceBridgeSeverity.Critical,
            `request.snapshotsByRelationshipId.${rel.supplierRelationshipId}`,
            `P5.13 snapshot lookup failed for "${rel.supplierRelationshipId}".`,
          ),
        );
      } else {
        snapshotContext = {
          asOfIso: req.asOfIso,
          resolutionState:
            lookupRes.value.resolutionState === 'FOUND' ? 'FOUND' : 'NO_EFFECTIVE_SNAPSHOT',
          snapshotId: lookupRes.value.snapshot?.relationshipVersionId ?? null,
          snapshotVersion: lookupRes.value.snapshot?.version ?? null,
          snapshotContractVersion: RELATIONSHIP_HISTORY_CONTRACT_VERSION,
          isPersistedAuditRecord: false,
          isImmutableDatabaseStorage: false,
        };
      }
    }

    // P5.11 verification & duplicate flags scoped to this Party (sorted ASCII)
    const partyVerifs = (verifByParty.get(rel.partyId) ?? [])
      .filter((v) => v.roleScope === 'supplier' || v.roleScope === 'party')
      .sort((a, b) => compareAscii(a.verificationRecordId, b.verificationRecordId));

    const verificationRefs: SupplierVerificationReferenceSummary[] = partyVerifs.map((v) => ({
      verificationRecordId: v.verificationRecordId,
      targetEntityId: v.targetEntityId,
      verificationKind: v.verificationKind,
      verificationState: v.verificationState,
      isVerifiedInternalOnly: v.verificationState === 'MANUALLY_REVIEWED_INTERNAL',
      isExternalAuthorityVerified: false,
      conflictNote: v.conflictNote,
      version: v.version,
    }));

    const hasConflicted = verificationRefs.some((v) => v.verificationState === 'CONFLICTED');
    const hasUnverified =
      verificationRefs.length === 0 ||
      verificationRefs.some((v) => v.verificationState !== 'MANUALLY_REVIEWED_INTERNAL');
    if (hasConflicted) {
      findings.push(
        makeFinding(
          SupplierPerformanceBridgeErrorCode.ConflictedVerificationEvidence,
          SupplierPerformanceBridgeSeverity.Warning,
          `request.supplierRelationships[${i}].verificationRefs`,
          `Supplier "${rel.supplierId}" carries CONFLICTED P5.11 verification evidence.`,
        ),
      );
    }

    const duplicateCaseFlags: SupplierDuplicateCaseFlag[] = (dupByParty.get(rel.partyId) ?? [])
      .sort((a, b) => compareAscii(a.candidateId, b.candidateId))
      .map((d) => ({
        candidateId: d.candidateId,
        caseStatus: d.caseStatus,
        aiAdvisoryOnly: d.aiAdvisoryOnly,
        isIdentityMerged: false,
      }));

    // Verbatim pass-through lookup by exact canonical SupplierId (zero aggregation)
    const summary = summaryBySupplierId.get(rel.supplierId) ?? null;
    if (summary !== null) {
      matchedSourceSupplierIds.add(rel.supplierId);
    } else {
      findings.push(
        makeFinding(
          SupplierPerformanceBridgeErrorCode.MissingSourceSummary,
          SupplierPerformanceBridgeSeverity.Warning,
          `request.supplierRelationships[${i}].supplierId`,
          `No P4.13 SupplierEvidenceSummary present for canonical SupplierId "${rel.supplierId}".`,
        ),
      );
    }

    const entryStatus: BridgeEntryStatus =
      summary === null
        ? 'MISSING_SOURCE_SUMMARY'
        : hasConflicted
          ? 'CONFLICTED_EVIDENCE'
          : hasUnverified
            ? 'PARTIAL_OR_UNVERIFIED_EVIDENCE'
            : 'AVAILABLE_READ_ONLY_VERBATIM';

    entries.push({
      supplierId: rel.supplierId,
      supplierRelationshipId: rel.supplierRelationshipId,
      partyId: rel.partyId,
      tenantId,
      entryStatus,
      sourceReportId: req.p413Report.reportId,
      sourceP413Version: PROCUREMENT_INTELLIGENCE_CONTRACT_VERSION,
      sourcePeriodStartIso: req.p413Report.period.periodStartIso,
      sourcePeriodEndIso: req.p413Report.period.periodEndIso,
      relationshipVersion: rel.version,
      supplierEvidenceSummary: summary,
      priceVisibility,
      verificationRefs,
      duplicateCaseFlags,
      lineageResolution: lineageRes,
      snapshotContext,
      hasUnverifiedOrConflictedEvidence: hasConflicted || hasUnverified,
      isExternalAuthorityVerified: false,
      isAggregatedWithOtherSuppliers: false,
      isAutomaticRanking: false,
      isAutomaticSupplierSelection: false,
      rankingPolicyStatus: 'UNRESOLVED_POLICY_REQUIRED',
      aggregationPolicyStatus: 'UNRESOLVED_POLICY_REQUIRED',
      isPersistedAuditRecord: false,
    });
  }

  // Deterministic ASCII ordering: supplierId -> supplierRelationshipId
  entries.sort((a, b) => {
    const supDiff = compareAscii(a.supplierId, b.supplierId);
    if (supDiff !== 0) return supDiff;
    return compareAscii(a.supplierRelationshipId, b.supplierRelationshipId);
  });

  // Never silently discard P4.13 summaries lacking a matching relationship record
  const unmatchedSourceSupplierIds = seenSourceSupplierIds
    .filter((id) => !matchedSourceSupplierIds.has(id))
    .sort(compareAscii);
  if (unmatchedSourceSupplierIds.length > 0) {
    findings.push(
      makeFinding(
        SupplierPerformanceBridgeErrorCode.UnmatchedSupplierSummary,
        SupplierPerformanceBridgeSeverity.Warning,
        'request.p413Report.supplierSummaries',
        `Preserved ${unmatchedSourceSupplierIds.length} unmatched P4.13 SupplierEvidenceSummary ID(s) without silent discard.`,
      ),
    );
  }

  if (hasBlockingError(findings)) {
    return failResult(findings);
  }

  const report: SupplierPerformanceBridgeReport = {
    bridgeVersion: SUPPLIER_PERFORMANCE_BRIDGE_VERSION,
    tenantId,
    sourceReportId: req.p413Report.reportId,
    sourceP413Version: PROCUREMENT_INTELLIGENCE_CONTRACT_VERSION,
    sourcePeriodStartIso: req.p413Report.period.periodStartIso,
    sourcePeriodEndIso: req.p413Report.period.periodEndIso,
    priceVisibility,
    entries,
    unmatchedSourceSupplierIds,
    totalSourceSummariesSeen: seenSourceSupplierIds.length,
    isAggregatedAcrossSupplierIds: false,
    aggregationPolicyStatus: 'UNRESOLVED_POLICY_REQUIRED',
    isAutomaticRanking: false,
    isAutomaticSupplierSelection: false,
    rankingPolicyStatus: 'UNRESOLVED_POLICY_REQUIRED',
    isPersistedAuditRecord: false,
    isImmutableDatabaseStorage: false,
    rolePermissionMatrixVerified: false,
    nonClaims: SUPPLIER_PERFORMANCE_BRIDGE_NON_CLAIMS,
  };

  return Object.freeze({
    valid: true,
    value: deepFreeze(report),
    findings: Object.freeze([...findings]),
    contractVersion: SUPPLIER_PERFORMANCE_BRIDGE_VERSION,
    nonClaims: SUPPLIER_PERFORMANCE_BRIDGE_NON_CLAIMS,
  });
}
