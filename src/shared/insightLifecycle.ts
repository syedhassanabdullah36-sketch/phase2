/**
 * Pure, Deterministic Insight Lifecycle Domain Engine
 * for DISTROVA Phase 2 (P3.8.9).
 *
 * DB-agnostic, isomorphic, strictly read-only, non-mutating, advisory-only.
 *
 * Reuses established DISTROVA authorities without duplication:
 * - Foundation Constants (`constants.ts`): `AiAuthorityLevel`, `DomainId`
 * - Foundation Security (`security.ts`): `ActorId`, `ActorKind`, `AuthPrincipal`,
 *   `PermissionCode`, `RbacEvaluationResult`, `TenantContext`, `TenantId`,
 *   `evaluateGovernanceGuard`
 * - P3.7.3-F Security Isolation (`securityTenantIsolationContracts.ts`):
 *   `WarehouseAccessGrant` (`MW-GAP-10` fail-closed)
 * - P3.4 Batch Identity (`batchInventory.ts`):
 *   `validateBatchIdentifierStrict`, `BatchId`
 * - P3.8.2 Evidence Contracts (`inventoryEvidenceContracts.ts`):
 *   `parseStrictIsoTimestamp`, `InventoryDataQualitySeverity`, `NormalizedTimestamp`
 * - P3.8.8 Recommendations (`recommendationEngine.ts`):
 *   `InventoryRecommendation`, `RecommendationActionType`, `RecommendationEvidence`,
 *   `RECOMMENDATION_ENGINE_SCHEMA_VERSION`, `RECOMMENDATION_ENGINE_ALGORITHM_VERSION`
 *
 * STRICT SCOPE BOUNDARIES (P3.8.9):
 * - Defines pure lifecycle identity, deduplication, refresh, state-transition,
 *   expiration, supersession, idempotency-contract, and concurrency-boundary
 *   evaluators for P3.8 intelligence findings and recommendations.
 * - ZERO database tables, migrations, ORM models, persistent repositories,
 *   API routes, UI, schedulers, notifications, or external integrations.
 * - ZERO claims of durable persistence, transactional atomicity, locking,
 *   or race-condition protection across concurrent callers.
 * - Durable insight persistence is explicitly BLOCKED in this workspace
 *   (no SQL/ORM/SQLite driver; empty schema stubs; Blocker A & B active).
 * - ZERO invented insight-specific RBAC roles or permission matrices.
 *   Reuses `evaluateGovernanceGuard` with caller-supplied verified auth context,
 *   or fails closed with `AUTHORIZATION_CONTEXT_UNAVAILABLE`.
 * - NEVER calls `Date.now()`, `Math.random()`, `localeCompare()`, or reads system clock.
 * - Preserves Production Blockers A & B, P3.5 `HIGH-01`, `WAREHOUSE_POSTING_DISABLED`,
 *   `MW-GAP-10`, P2.4 migration reconciliation, and Master Integration I1–I14 HOLD.
 */

import {
  validateBatchIdentifierStrict,
  type BatchId,
} from './batchInventory.ts';
import type { ProductId } from './catalogue.ts';
import { AiAuthorityLevel, DomainId } from './constants.ts';
import {
  parseStrictIsoTimestamp,
  type InventoryDataQualitySeverity,
  type NormalizedTimestamp,
} from './inventoryEvidenceContracts.ts';
import {
  RECOMMENDATION_ENGINE_ALGORITHM_VERSION,
  RECOMMENDATION_ENGINE_SCHEMA_VERSION,
  type InventoryRecommendation,
  type RecommendationActionType,
  type RecommendationDataQualityStatus,
  type RecommendationEvidence,
  type RecommendationEvidenceConfidence,
  type RecommendationPriority,
  type RecommendationSeverity,
  type RecommendationSourceDomain,
} from './recommendationEngine.ts';
import {
  ActorKind,
  evaluateGovernanceGuard,
  type ActorId,
  type AuthPrincipal,
  type PermissionCode,
  type RbacEvaluationResult,
  type TenantContext,
  type TenantId,
} from './security.ts';
import type { WarehouseAccessGrant } from './securityTenantIsolationContracts.ts';
import type { WarehouseId } from './warehouse.ts';

// ---------------------------------------------------------------------------
// Schema, Algorithm, Bounds & Governance Constants
// ---------------------------------------------------------------------------

export const INSIGHT_LIFECYCLE_SCHEMA_VERSION = 'p3.8.9.v1' as const;
export const INSIGHT_LIFECYCLE_ALGORITHM_VERSION = 'insight-lifecycle-engine-v1' as const;

export const MAX_HISTORY_EVENTS = 500 as const;
export const MAX_EVIDENCE_REFS = 100 as const;
export const MAX_BATCH_IDS = 200 as const;
export const MAX_FINDINGS = 200 as const;
export const MAX_LOOKUP_RECORDS = 500 as const;
const MAX_COLLECTION_SIZE_DEFAULT = MAX_HISTORY_EVENTS;
const MAX_NESTING_DEPTH_DEFAULT = 20;
const MAX_TOTAL_NODES_DEFAULT = 15_000;
const MAX_SAFE_STRING_LEN = 256;
const MAX_REASON_LEN = 1024;
const MAX_VALIDITY_DURATION_MS = 10 * 365 * 24 * 60 * 60 * 1000; // 10 years sanity cap
const MAX_EVIDENCE_AGE_MS = 10 * 365 * 24 * 60 * 60 * 1000;

const DANGEROUS_KEYS: ReadonlySet<string> = new Set([
  '__proto__',
  'constructor',
  'prototype',
]);

const VALID_ACTOR_KINDS: ReadonlySet<string> = new Set(Object.values(ActorKind));

const VALID_SOURCE_DOMAINS: ReadonlySet<string> = new Set([
  'p383_demand_forecast',
  'p384_stock_health',
  'p385_expiry_risk',
  'p386_dead_stock_excess',
  'p387_warehouse_intelligence',
  'p388_recommendation',
  'p374_replenishment_plan',
  'p374_transfer_plan',
]);

const VALID_DATA_QUALITY_STATUSES: ReadonlySet<string> = new Set([
  'VALID',
  'QUALIFIED',
  'STALE',
  'INSUFFICIENT_DATA',
  'UNRELIABLE_EVIDENCE',
  'INVALID',
]);

const VALID_CONFIDENCE_LEVELS: ReadonlySet<string> = new Set([
  'HIGH',
  'MODERATE',
  'LOW',
  'UNVERIFIED',
  'INVALID',
]);

const VALID_SEVERITIES: ReadonlySet<string> = new Set([
  'CRITICAL',
  'HIGH',
  'MEDIUM',
  'LOW',
  'INFO',
  'INDETERMINATE',
]);

const VALID_PRIORITIES: ReadonlySet<string> = new Set([
  'P1_CRITICAL',
  'P2_HIGH',
  'P3_MEDIUM',
  'P4_LOW',
  'UNPRIORITIZED_POLICY_REQUIRED',
  'QUALIFIED_REVIEW_ONLY',
]);

const SAFE_PERMISSION_RE = /^[a-z0-9-]+:[A-Za-z0-9_.:-]{1,120}$/;

// ---------------------------------------------------------------------------
// Lifecycle States, Transitions, Outcomes & Reason Codes
// ---------------------------------------------------------------------------

export enum InsightLifecycleState {
  Active = 'ACTIVE',
  Acknowledged = 'ACKNOWLEDGED',
  Resolved = 'RESOLVED',
  Dismissed = 'DISMISSED',
  Expired = 'EXPIRED',
  Superseded = 'SUPERSEDED',
}

export const TERMINAL_LIFECYCLE_STATES: ReadonlySet<InsightLifecycleState> = new Set([
  InsightLifecycleState.Resolved,
  InsightLifecycleState.Dismissed,
  InsightLifecycleState.Expired,
  InsightLifecycleState.Superseded,
]);

export enum InsightTransitionAction {
  Create = 'CREATE',
  Refresh = 'REFRESH',
  Acknowledge = 'ACKNOWLEDGE',
  Resolve = 'RESOLVE',
  Dismiss = 'DISMISS',
  Expire = 'EXPIRE',
  Supersede = 'SUPERSEDE',
}

export type InsightCategory =
  | 'stock_health'
  | 'expiry_risk'
  | 'dead_stock_excess'
  | 'warehouse_intelligence'
  | 'demand_forecast_qualified'
  | 'recommendation';

export type InsightSourceDomain = RecommendationSourceDomain | 'p388_recommendation';

export type InsightTransitionOutcome =
  | 'ACCEPTED'
  | 'REPLAYED'
  | 'CONFLICT'
  | 'REJECTED';

export type InsightEvidenceUpdateDecision =
  | 'NO_CHANGE_DUPLICATE'
  | 'REFRESH_ALLOWED'
  | 'MATERIAL_CHANGE_SUPERSEDE_RECOMMENDED'
  | 'DISTINCT_INSIGHT'
  | 'STALE_EVIDENCE_REJECTED'
  | 'SCOPE_MISMATCH_REJECTED'
  | 'CROSS_TENANT_REJECTED'
  | 'INVALID_INPUT_REJECTED';

export type InsightExpirationCheckStatus =
  | 'EXPIRED_ELIGIBLE'
  | 'ACTIVE_NOT_EXPIRED'
  | 'NOT_APPLICABLE_TERMINAL'
  | 'UNCONFIGURED_POLICY'
  | 'INDETERMINATE';

export enum InsightLifecycleReasonCode {
  // Success / Replay
  Created = 'ILC_CREATED',
  TransitionAccepted = 'ILC_TRANSITION_ACCEPTED',
  EventReplayed = 'ILC_EVENT_REPLAYED',
  DuplicateEvidenceNoChange = 'ILC_DUPLICATE_EVIDENCE_NO_CHANGE',
  RefreshAllowed = 'ILC_REFRESH_ALLOWED',
  MaterialChangeSupersedeRecommended = 'ILC_MATERIAL_CHANGE_SUPERSEDE_RECOMMENDED',
  DistinctInsight = 'ILC_DISTINCT_INSIGHT',
  ExpiredEligible = 'ILC_EXPIRED_ELIGIBLE',
  NotYetExpired = 'ILC_NOT_YET_EXPIRED',
  NotApplicableTerminal = 'ILC_NOT_APPLICABLE_TERMINAL',

  // Structural / Input Safety
  MalformedInput = 'ILC_MALFORMED_INPUT',
  UnsafeObjectStructure = 'ILC_UNSAFE_OBJECT_STRUCTURE',
  PrototypePollutionKey = 'ILC_PROTOTYPE_POLLUTION_KEY',
  StructureLimitExceeded = 'ILC_STRUCTURE_LIMIT_EXCEEDED',
  InvalidIdentifier = 'ILC_INVALID_IDENTIFIER',
  InvalidReasonOrNote = 'ILC_INVALID_REASON_OR_NOTE',
  HistoryLimitExceeded = 'ILC_HISTORY_LIMIT_EXCEEDED',

  // Identity & Isolation
  IdentityInsufficient = 'ILC_IDENTITY_INSUFFICIENT',
  IdentityCollisionConflict = 'ILC_IDENTITY_COLLISION_CONFLICT',
  UntrustedTenantContext = 'ILC_UNTRUSTED_TENANT_CONTEXT',
  UnverifiableTenantIdentity = 'ILC_UNVERIFIABLE_TENANT_IDENTITY',
  CrossTenantScope = 'ILC_CROSS_TENANT_SCOPE',
  UnverifiableWarehouseReference = 'ILC_UNVERIFIABLE_WAREHOUSE_REFERENCE',
  UnauthorizedWarehouseReference = 'ILC_UNAUTHORIZED_WAREHOUSE_REFERENCE',
  ScopeMismatch = 'ILC_SCOPE_MISMATCH',

  // Authorization (fail-closed — no invented roles/permissions)
  AuthorizationContextUnavailable = 'ILC_AUTHORIZATION_CONTEXT_UNAVAILABLE',
  ActorNotAuthorizedAiAgent = 'ILC_ACTOR_NOT_AUTHORIZED_AI_AGENT',
  PermissionDenied = 'ILC_PERMISSION_DENIED',
  InvalidPrincipal = 'ILC_INVALID_PRINCIPAL',

  // State Machine
  InvalidTransition = 'ILC_INVALID_TRANSITION',
  TerminalStateImmutable = 'ILC_TERMINAL_STATE_IMMUTABLE',
  MissingDismissReason = 'ILC_MISSING_DISMISS_REASON',
  MissingResolutionEvidence = 'ILC_MISSING_RESOLUTION_EVIDENCE',
  InsufficientResolutionEvidence = 'ILC_INSUFFICIENT_RESOLUTION_EVIDENCE',
  UnreliableResolutionEvidence = 'ILC_UNRELIABLE_RESOLUTION_EVIDENCE',
  StaleResolutionEvidence = 'ILC_STALE_RESOLUTION_EVIDENCE',
  ConflictingResolutionEvidence = 'ILC_CONFLICTING_RESOLUTION_EVIDENCE',
  ResolutionNotSupportedByEvidence = 'ILC_RESOLUTION_NOT_SUPPORTED_BY_EVIDENCE',
  MissingSupersessionTarget = 'ILC_MISSING_SUPERSESSION_TARGET',
  InvalidSupersessionTarget = 'ILC_INVALID_SUPERSESSION_TARGET',
  MissingReplacementEvidence = 'ILC_MISSING_REPLACEMENT_EVIDENCE',
  InvalidSourceEvidence = 'ILC_INVALID_SOURCE_EVIDENCE',
  StaleEvidenceRejected = 'ILC_STALE_EVIDENCE_REJECTED',

  // Concurrency & Idempotency
  StaleExpectedVersion = 'ILC_STALE_EXPECTED_VERSION',
  StaleExpectedState = 'ILC_STALE_EXPECTED_STATE',
  IdempotencyKeyConflict = 'ILC_IDEMPOTENCY_KEY_CONFLICT',
  ConcurrentModificationConflict = 'ILC_CONCURRENT_MODIFICATION_CONFLICT',

  // Time & Policy
  InvalidTimestamp = 'ILC_INVALID_TIMESTAMP',
  MissingTimestamp = 'ILC_MISSING_TIMESTAMP',
  FutureDatedTimestamp = 'ILC_FUTURE_DATED_TIMESTAMP',
  ChronologyViolation = 'ILC_CHRONOLOGY_VIOLATION',
  ExpirationPolicyUnconfigured = 'ILC_EXPIRATION_POLICY_UNCONFIGURED',
  InvalidExpirationPolicy = 'ILC_INVALID_EXPIRATION_POLICY',
  ExpirationAnchorMissing = 'ILC_EXPIRATION_ANCHOR_MISSING',
  NotFound = 'ILC_NOT_FOUND',
}

// ---------------------------------------------------------------------------
// Non-Claims & Future Persistence Boundary Contract
// ---------------------------------------------------------------------------

export interface InsightLifecycleNonClaims {
  readonly isPersisted: false;
  readonly durablePersistenceStatus: 'BLOCKED';
  readonly isDurableIdempotencyGuaranteed: false;
  readonly isConcurrencySafeAcrossCallers: false;
  readonly isTransactionSafe: false;
  readonly isServerAuthenticated: false;
  readonly isAuthorizationPolicyConfigured: false;
  readonly isRecommendationEngineAuthority: false;
  readonly isStockLedgerMutation: false;
  readonly isFinancialPosting: false;
  readonly isAutonomousExecution: false;
  readonly requiresHumanApprovalForAction: true;
  readonly warehousePostingEnabled: false;
  readonly aiAuthorityLevel: AiAuthorityLevel.AdvisoryOnly;
}

export const INSIGHT_LIFECYCLE_NON_CLAIMS: InsightLifecycleNonClaims = Object.freeze({
  isPersisted: false,
  durablePersistenceStatus: 'BLOCKED',
  isDurableIdempotencyGuaranteed: false,
  isConcurrencySafeAcrossCallers: false,
  isTransactionSafe: false,
  isServerAuthenticated: false,
  isAuthorizationPolicyConfigured: false,
  isRecommendationEngineAuthority: false,
  isStockLedgerMutation: false,
  isFinancialPosting: false,
  isAutonomousExecution: false,
  requiresHumanApprovalForAction: true,
  warehousePostingEnabled: false,
  aiAuthorityLevel: AiAuthorityLevel.AdvisoryOnly,
});

export const INSIGHT_LIFECYCLE_PERSISTENCE_REQUIREMENTS = Object.freeze({
  status: 'BLOCKED' as const,
  blockingDependencies: Object.freeze([
    'Production Blocker A: PostgreSQL ACID persistence absent (0 SQL/ORM/SQLite deps; empty schema stubs)',
    'Production Blocker B: Durable idempotency store absent',
    'P2.4 migration reconciliation incomplete',
    'MW-GAP-10: DB-backed WarehouseAccessGrant allowlist absent',
    'Insight-specific RBAC permission matrix not defined by owner',
    'P3.5 HIGH-01 and WAREHOUSE_POSTING_DISABLED remain active',
    'Master Integration I1–I14 HOLD remains active',
  ]),
  requiredDatabaseGuarantees: Object.freeze([
    'Row-scoped tenant isolation (strict WHERE tenant_id = $verified_tenant_id / PostgreSQL RLS)',
    'Partial UNIQUE index on (tenant_id, canonical_identity_key) WHERE state IN (\'ACTIVE\', \'ACKNOWLEDGED\')',
    'UNIQUE constraint on (tenant_id, insight_id, lifecycle_version)',
    'UNIQUE constraint on (tenant_id, event_id)',
    'UNIQUE constraint on (tenant_id, idempotency_key) with payload fingerprint conflict detection',
    'Optimistic concurrency CAS: UPDATE ... SET state = $next, lifecycle_version = lifecycle_version + 1 WHERE tenant_id = $t AND insight_id = $i AND lifecycle_version = $expected AND state = $expected_state',
    'Append-only lifecycle_events audit table (no UPDATE/DELETE privileges on historical rows)',
    'Server-authoritative UTC clock for persisted event timestamps and expiration sweeps',
    'Atomic single-transaction write of insight state update + event append + idempotency record',
    'Separate storage of immutable source evidence snapshots from mutable lifecycle state metadata',
  ]),
});

// ---------------------------------------------------------------------------
// Explicit Transition Matrix
// ---------------------------------------------------------------------------

export interface InsightTransitionRule {
  readonly action: InsightTransitionAction;
  readonly allowedFromStates: readonly InsightLifecycleState[];
  readonly targetState: InsightLifecycleState | 'SAME_STATE';
  readonly actorRequirement:
    | 'HUMAN_WITH_VERIFIED_AUTH_CONTEXT'
    | 'VERIFIED_NON_AI_ACTOR_WITH_AUTH_CONTEXT'
    | 'TRUSTED_TENANT_POLICY_OR_NON_AI_ACTOR';
  readonly requiresReason: boolean;
  readonly requiresResolutionEvidence: boolean;
  readonly requiresReplacementEvidence: boolean;
  readonly requiresExpirationPolicy: boolean;
  readonly requiresExplicitEvaluationTime: boolean;
  readonly description: string;
}

export const INSIGHT_TRANSITION_MATRIX: Readonly<
  Record<Exclude<InsightTransitionAction, InsightTransitionAction.Create>, InsightTransitionRule>
> = Object.freeze({
  [InsightTransitionAction.Refresh]: Object.freeze({
    action: InsightTransitionAction.Refresh,
    allowedFromStates: Object.freeze([
      InsightLifecycleState.Active,
      InsightLifecycleState.Acknowledged,
    ]),
    targetState: 'SAME_STATE',
    actorRequirement: 'VERIFIED_NON_AI_ACTOR_WITH_AUTH_CONTEXT',
    requiresReason: false,
    requiresResolutionEvidence: false,
    requiresReplacementEvidence: true,
    requiresExpirationPolicy: false,
    requiresExplicitEvaluationTime: true,
    description:
      'Refreshes active/acknowledged insight with newer scope-compatible evidence without changing state or erasing original creation metadata.',
  }),
  [InsightTransitionAction.Acknowledge]: Object.freeze({
    action: InsightTransitionAction.Acknowledge,
    allowedFromStates: Object.freeze([InsightLifecycleState.Active]),
    targetState: InsightLifecycleState.Acknowledged,
    actorRequirement: 'HUMAN_WITH_VERIFIED_AUTH_CONTEXT',
    requiresReason: false,
    requiresResolutionEvidence: false,
    requiresReplacementEvidence: false,
    requiresExpirationPolicy: false,
    requiresExplicitEvaluationTime: true,
    description:
      'Records explicit human review. Acknowledgement NEVER implies resolution or dismissal.',
  }),
  [InsightTransitionAction.Resolve]: Object.freeze({
    action: InsightTransitionAction.Resolve,
    allowedFromStates: Object.freeze([
      InsightLifecycleState.Active,
      InsightLifecycleState.Acknowledged,
    ]),
    targetState: InsightLifecycleState.Resolved,
    actorRequirement: 'VERIFIED_NON_AI_ACTOR_WITH_AUTH_CONTEXT',
    requiresReason: false,
    requiresResolutionEvidence: true,
    requiresReplacementEvidence: false,
    requiresExpirationPolicy: false,
    requiresExplicitEvaluationTime: true,
    description:
      'Marks insight terminal RESOLVED only when fresh, sufficient, non-conflicting evidence explicitly supports resolution.',
  }),
  [InsightTransitionAction.Dismiss]: Object.freeze({
    action: InsightTransitionAction.Dismiss,
    allowedFromStates: Object.freeze([
      InsightLifecycleState.Active,
      InsightLifecycleState.Acknowledged,
    ]),
    targetState: InsightLifecycleState.Dismissed,
    actorRequirement: 'HUMAN_WITH_VERIFIED_AUTH_CONTEXT',
    requiresReason: true,
    requiresResolutionEvidence: false,
    requiresReplacementEvidence: false,
    requiresExpirationPolicy: false,
    requiresExplicitEvaluationTime: true,
    description:
      'Marks insight terminal DISMISSED through authorized human action with mandatory reason. Distinct from RESOLVED.',
  }),
  [InsightTransitionAction.Expire]: Object.freeze({
    action: InsightTransitionAction.Expire,
    allowedFromStates: Object.freeze([
      InsightLifecycleState.Active,
      InsightLifecycleState.Acknowledged,
    ]),
    targetState: InsightLifecycleState.Expired,
    actorRequirement: 'TRUSTED_TENANT_POLICY_OR_NON_AI_ACTOR',
    requiresReason: false,
    requiresResolutionEvidence: false,
    requiresReplacementEvidence: false,
    requiresExpirationPolicy: true,
    requiresExplicitEvaluationTime: true,
    description:
      'Marks insight terminal EXPIRED when explicit evaluationTime >= validated expiresAt under configured policy. Missing evidence never implies expiry.',
  }),
  [InsightTransitionAction.Supersede]: Object.freeze({
    action: InsightTransitionAction.Supersede,
    allowedFromStates: Object.freeze([
      InsightLifecycleState.Active,
      InsightLifecycleState.Acknowledged,
    ]),
    targetState: InsightLifecycleState.Superseded,
    actorRequirement: 'VERIFIED_NON_AI_ACTOR_WITH_AUTH_CONTEXT',
    requiresReason: true,
    requiresResolutionEvidence: false,
    requiresReplacementEvidence: true,
    requiresExpirationPolicy: false,
    requiresExplicitEvaluationTime: true,
    description:
      'Marks insight terminal SUPERSEDED by a newer logical insight ID, preserving full historical identity and lineage.',
  }),
});

// ---------------------------------------------------------------------------
// Core Public Contracts
// ---------------------------------------------------------------------------

export interface InsightScope {
  readonly tenantId: TenantId;
  readonly productId: ProductId | null;
  readonly warehouseId: WarehouseId | null;
  readonly batchIds: readonly BatchId[];
  /** Explicit logical qualifier when multiple distinct issues share the same object scope. */
  readonly logicalIssueKey: string | null;
}

export interface InsightEvidenceReference {
  readonly sourceDomain: InsightSourceDomain;
  readonly sourceAssessmentId: string;
  readonly sourceSchemaVersion: string;
  readonly sourceAlgorithmVersion: string | null;
  readonly tenantId: TenantId;
  readonly productId: ProductId | null;
  readonly warehouseId: WarehouseId | null;
  readonly batchId: BatchId | null;
  readonly sourceFindingCodes: readonly string[];
  readonly sourceRefIds: readonly string[];
  readonly dataQualityStatus: RecommendationDataQualityStatus;
  readonly evidenceConfidence: RecommendationEvidenceConfidence;
  readonly isForecastBased: boolean;
  readonly isForecastCalibrated: false;
  readonly observedAtUtc: string;
}

export interface InsightSourceSnapshotMetadata {
  readonly sourceDomain: InsightSourceDomain;
  readonly sourceAssessmentId: string;
  readonly sourceSchemaVersion: string;
  readonly sourceAlgorithmVersion: string | null;
  readonly actionType: RecommendationActionType | string;
  readonly category: InsightCategory;
  readonly severity: RecommendationSeverity;
  readonly priority: RecommendationPriority | null;
  readonly dataQualityStatus: RecommendationDataQualityStatus;
  readonly evidenceConfidence: RecommendationEvidenceConfidence;
  readonly isForecastBased: boolean;
  readonly isForecastCalibrated: false;
  readonly evidenceRefs: readonly InsightEvidenceReference[];
  readonly evidenceFingerprint: string;
  readonly latestObservedAtUtc: string;
}

export interface InsightSourceInput {
  readonly sourceDomain: InsightSourceDomain;
  readonly sourceAssessmentId: string;
  readonly sourceSchemaVersion: string;
  readonly sourceAlgorithmVersion?: string | null;
  readonly actionType: RecommendationActionType | string;
  readonly category: InsightCategory;
  readonly tenantId: TenantId;
  readonly productId?: ProductId | null;
  readonly warehouseId?: WarehouseId | null;
  readonly batchIds?: readonly BatchId[];
  readonly logicalIssueKey?: string | null;
  readonly severity: RecommendationSeverity;
  readonly priority?: RecommendationPriority | null;
  readonly dataQualityStatus: RecommendationDataQualityStatus;
  readonly evidenceConfidence: RecommendationEvidenceConfidence;
  readonly isForecastBased?: boolean;
  readonly isForecastCalibrated?: false;
  readonly evidenceRefs: readonly InsightEvidenceReferenceInput[];
  /** Mutable descriptive fields (explicitly EXCLUDED from logical insight identity). */
  readonly title?: string | null;
  readonly rationale?: string | null;
}

export interface InsightEvidenceReferenceInput {
  readonly sourceDomain: InsightSourceDomain;
  readonly sourceAssessmentId: string;
  readonly sourceSchemaVersion: string;
  readonly sourceAlgorithmVersion?: string | null;
  readonly tenantId: TenantId;
  readonly productId?: ProductId | null;
  readonly warehouseId?: WarehouseId | null;
  readonly batchId?: BatchId | null;
  readonly sourceFindingCodes?: readonly string[];
  readonly sourceRefIds: readonly string[];
  readonly dataQualityStatus: RecommendationDataQualityStatus;
  readonly evidenceConfidence: RecommendationEvidenceConfidence;
  readonly isForecastBased?: boolean;
  readonly isForecastCalibrated?: false;
  readonly observedAt: string;
}

export interface InsightResolutionEvidenceInput {
  readonly sourceDomain: InsightSourceDomain;
  readonly sourceAssessmentId: string;
  readonly sourceSchemaVersion: string;
  readonly sourceAlgorithmVersion?: string | null;
  readonly tenantId: TenantId;
  readonly productId?: ProductId | null;
  readonly warehouseId?: WarehouseId | null;
  readonly batchIds?: readonly BatchId[];
  readonly sourceRefIds: readonly string[];
  readonly dataQualityStatus: RecommendationDataQualityStatus;
  readonly evidenceConfidence: RecommendationEvidenceConfidence;
  readonly observedAt: string;
  /** Explicit verified assertion from upstream evidence (never inferred from missing data). */
  readonly supportsResolution: boolean;
  readonly hasConflictingEvidence: boolean;
  readonly summary?: string | null;
}

export interface InsightExpirationPolicy {
  readonly policyId: string;
  readonly policyVersion: string;
  /** Must be explicit; missing/null yields EXPIRATION_POLICY_UNCONFIGURED. */
  readonly maxValidityDurationMs: number | null;
  /** Explicit anchor timestamp selection for validity calculation. */
  readonly validityBasis: 'from_creation' | 'from_last_evidence';
  /** Optional explicit freshness max age for resolution evidence (ms). */
  readonly maxResolutionEvidenceAgeMs?: number | null;
  /** Explicit flag controlling whether material evidence changes recommend supersession vs refresh. */
  readonly supersedeOnMaterialChange?: boolean;
  /** Explicit opt-in flag permitting creation of a new logical record linked via reissuedFromInsightId. */
  readonly allowExplicitReissueFromTerminal?: boolean;
}

/**
 * Caller-supplied authorization context reusing `src/shared/security.ts`.
 * NOTE: No authoritative insight-specific RBAC permission matrix exists yet in
 * this repository. Callers must pass an explicit verified `AuthPrincipal` and
 * `requiredPermission` for `evaluateGovernanceGuard` evaluation.
 */
export interface InsightAuthorizationContext {
  readonly principal: AuthPrincipal;
  readonly requiredPermission: PermissionCode;
}

export interface InsightActorRef {
  readonly actorId: ActorId;
  readonly actorKind: ActorKind;
  readonly tenantId: TenantId;
  readonly roleIds: readonly string[];
  readonly evaluatedPermission: PermissionCode;
}

export interface InsightLifecycleEvent {
  readonly schemaVersion: typeof INSIGHT_LIFECYCLE_SCHEMA_VERSION;
  readonly eventId: string;
  readonly idempotencyKey: string;
  readonly eventFingerprint: string;
  readonly insightId: string;
  readonly tenantId: TenantId;
  readonly action: InsightTransitionAction;
  readonly fromState: InsightLifecycleState | null;
  readonly toState: InsightLifecycleState;
  readonly expectedVersion: number;
  readonly resultingVersion: number;
  readonly eventTimeUtc: string;
  readonly evaluationTimeUtc: string;
  readonly actor: InsightActorRef | null;
  readonly reason: string | null;
  readonly evidenceFingerprint: string | null;
  readonly evidenceSourceRefIds: readonly string[];
  readonly supersededByInsightId: string | null;
  readonly supersedesInsightId: string | null;
  readonly reissuedFromInsightId: string | null;
  readonly policyRef: {
    readonly policyId: string;
    readonly policyVersion: string;
  } | null;
}

export interface InsightLifecycleRecord {
  readonly schemaVersion: typeof INSIGHT_LIFECYCLE_SCHEMA_VERSION;
  readonly algorithmVersion: typeof INSIGHT_LIFECYCLE_ALGORITHM_VERSION;
  readonly insightId: string;
  readonly canonicalIdentityKey: string;
  readonly tenantId: TenantId;
  readonly tenantIdentitySource: 'auth_token';
  readonly scope: InsightScope;
  readonly state: InsightLifecycleState;
  readonly lifecycleVersion: number;
  readonly createdAtUtc: string;
  readonly lastTransitionAtUtc: string;
  readonly acknowledgedAtUtc: string | null;
  readonly resolvedAtUtc: string | null;
  readonly dismissedAtUtc: string | null;
  readonly expiredAtUtc: string | null;
  readonly supersededAtUtc: string | null;
  readonly expiresAtUtc: string | null;
  readonly expiryPolicyRef: {
    readonly policyId: string;
    readonly policyVersion: string;
    readonly maxValidityDurationMs: number;
    readonly validityBasis: 'from_creation' | 'from_last_evidence';
  } | null;
  /** Mutable lifecycle lineage links (historical records preserved separately). */
  readonly supersededByInsightId: string | null;
  readonly supersedesInsightId: string | null;
  readonly reissuedFromInsightId: string | null;
  /** Preserved initial source evidence snapshot (never overwritten by refreshes). */
  readonly initialSource: InsightSourceSnapshotMetadata;
  /** Latest accepted source evidence snapshot metadata (separate from lifecycle metadata). */
  readonly latestSource: InsightSourceSnapshotMetadata;
  /** Immutable historical event log (oldest first; prior objects never mutated). */
  readonly history: readonly InsightLifecycleEvent[];
  /** Preserved non-mutable display snapshot (never part of identity). */
  readonly descriptiveSnapshot: {
    readonly title: string | null;
    readonly rationale: string | null;
  };
  readonly nonClaims: InsightLifecycleNonClaims;
}

export interface InsightLifecycleFinding {
  readonly code: InsightLifecycleReasonCode;
  readonly severity: InventoryDataQualitySeverity;
  readonly field: string;
  readonly explanation: string;
  readonly blocksOperation: boolean;
}

export interface InsightIdentityResult {
  readonly ok: boolean;
  readonly reasonCode: InsightLifecycleReasonCode;
  readonly insightId: string | null;
  readonly canonicalIdentityKey: string | null;
  readonly scope: InsightScope | null;
  readonly findings: readonly InsightLifecycleFinding[];
}

export interface InsightCreationOptions {
  readonly trustedTenantContext?: TenantContext | null;
  readonly warehouseAccessGrant?: WarehouseAccessGrant | null;
  /** Explicit ISO-8601 timestamp when insight lifecycle record is created (never Date.now()). */
  readonly eventTime?: string | null;
  /** Explicit ISO-8601 evaluation timestamp (defaults to eventTime if omitted? No — explicit required!). */
  readonly evaluationTime?: string | null;
  readonly allowedFutureSkewMs?: number;
  readonly idempotencyKey?: string | null;
  readonly expirationPolicy?: InsightExpirationPolicy | null;
  readonly authorizationContext?: InsightAuthorizationContext | null;
  /** Optional explicit link when replacing a prior ACTIVE/ACKNOWLEDGED insight. */
  readonly supersedesInsightId?: string | null;
  /** Optional explicit link when policy allows explicit reissue from a terminal record. */
  readonly reissuedFromRecord?: InsightLifecycleRecord | null;
  readonly maxCollectionSize?: number;
  readonly maxNestingDepth?: number;
  readonly maxTotalNodes?: number;
}

export interface InsightCreationResult {
  readonly ok: boolean;
  readonly outcome: InsightTransitionOutcome;
  readonly reasonCode: InsightLifecycleReasonCode;
  readonly record: InsightLifecycleRecord | null;
  readonly event: InsightLifecycleEvent | null;
  readonly findings: readonly InsightLifecycleFinding[];
  readonly nonClaims: InsightLifecycleNonClaims;
}

export interface InsightEvidenceUpdateOptions {
  readonly trustedTenantContext?: TenantContext | null;
  readonly warehouseAccessGrant?: WarehouseAccessGrant | null;
  readonly evaluationTime?: string | null;
  readonly allowedFutureSkewMs?: number;
  readonly expirationPolicy?: InsightExpirationPolicy | null;
  readonly maxCollectionSize?: number;
  readonly maxNestingDepth?: number;
  readonly maxTotalNodes?: number;
}

export interface InsightEvidenceUpdateClassification {
  readonly decision: InsightEvidenceUpdateDecision;
  readonly reasonCode: InsightLifecycleReasonCode;
  readonly existingInsightId: string | null;
  readonly candidateInsightId: string | null;
  readonly existingEvidenceFingerprint: string | null;
  readonly incomingEvidenceFingerprint: string | null;
  readonly materialChangeReasons: readonly string[];
  readonly findings: readonly InsightLifecycleFinding[];
  readonly nonClaims: InsightLifecycleNonClaims;
}

export interface InsightTransitionRequest {
  readonly action: Exclude<InsightTransitionAction, InsightTransitionAction.Create>;
  readonly expectedVersion: number;
  readonly expectedState: InsightLifecycleState;
  readonly idempotencyKey: string;
  /** Explicit ISO-8601 timestamp when transition occurred (never Date.now()). */
  readonly eventTime: string;
  /** Explicit ISO-8601 evaluation clock instant (never Date.now()). */
  readonly evaluationTime: string;
  readonly reason?: string | null;
  readonly resolutionEvidence?: InsightResolutionEvidenceInput | null;
  readonly replacementSource?: InsightSourceInput | null;
  readonly supersededByInsightId?: string | null;
}

export interface InsightTransitionOptions {
  readonly trustedTenantContext?: TenantContext | null;
  readonly warehouseAccessGrant?: WarehouseAccessGrant | null;
  readonly authorizationContext?: InsightAuthorizationContext | null;
  readonly expirationPolicy?: InsightExpirationPolicy | null;
  readonly allowedFutureSkewMs?: number;
  /** Optional caller-supplied replay ledger (no durable guarantees claimed). */
  readonly knownEvents?: readonly InsightLifecycleEvent[];
  readonly maxCollectionSize?: number;
  readonly maxNestingDepth?: number;
  readonly maxTotalNodes?: number;
}

export interface InsightTransitionResult {
  readonly ok: boolean;
  readonly outcome: InsightTransitionOutcome;
  readonly reasonCode: InsightLifecycleReasonCode;
  readonly nextRecord: InsightLifecycleRecord | null;
  readonly event: InsightLifecycleEvent | null;
  readonly rbacResult: RbacEvaluationResult | null;
  readonly findings: readonly InsightLifecycleFinding[];
  readonly persistenceRequirements: typeof INSIGHT_LIFECYCLE_PERSISTENCE_REQUIREMENTS;
  readonly nonClaims: InsightLifecycleNonClaims;
}

export interface InsightExpirationEvaluationOptions {
  readonly trustedTenantContext?: TenantContext | null;
  readonly evaluationTime?: string | null;
  readonly allowedFutureSkewMs?: number;
}

export interface InsightExpirationEvaluationResult {
  readonly status: InsightExpirationCheckStatus;
  readonly reasonCode: InsightLifecycleReasonCode;
  readonly insightId: string | null;
  readonly state: InsightLifecycleState | null;
  readonly evaluationTimeUtc: string | null;
  readonly expiresAtUtc: string | null;
  readonly remainingMs: number | null;
  readonly findings: readonly InsightLifecycleFinding[];
  readonly nonClaims: InsightLifecycleNonClaims;
}

export interface InsightLookupOptions {
  readonly trustedTenantContext?: TenantContext | null;
  readonly warehouseAccessGrant?: WarehouseAccessGrant | null;
}

export interface InsightLookupResult {
  readonly found: boolean;
  readonly reasonCode: InsightLifecycleReasonCode;
  readonly record: InsightLifecycleRecord | null;
  readonly nonClaims: InsightLifecycleNonClaims;
}

// ---------------------------------------------------------------------------
// Pure Internal Helpers (Zero Date.now(), Math.random(), localeCompare(), Mutation)
// ---------------------------------------------------------------------------

function readOwnDataProp(
  obj: Record<string, unknown>,
  key: string,
): { readonly present: boolean; readonly isAccessor: boolean; readonly value: unknown } {
  const desc = Object.getOwnPropertyDescriptor(obj, key);
  if (!desc) return { present: false, isAccessor: false, value: undefined };
  if ('get' in desc || 'set' in desc) return { present: true, isAccessor: true, value: undefined };
  return { present: true, isAccessor: false, value: desc.value };
}

function isPlainObjectSafe(val: unknown): val is Record<string, unknown> {
  if (val === null || typeof val !== 'object' || Array.isArray(val)) return false;
  const proto = Object.getPrototypeOf(val);
  return proto === Object.prototype || proto === null;
}

function compareStringsOrdinal(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function isPositiveSafeInt(v: unknown): v is number {
  return typeof v === 'number' && Number.isSafeInteger(v) && v > 0;
}

function isNonNegativeSafeInt(v: unknown): v is number {
  return typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
}

function deepFreeze<T>(value: T, seen = new WeakSet<object>()): T {
  if (value === null || typeof value !== 'object') return value;
  const obj = value as unknown as object;
  if (seen.has(obj)) return value;
  seen.add(obj);
  if (Array.isArray(obj)) {
    for (let i = 0; i < obj.length; i++) deepFreeze(obj[i], seen);
  } else {
    for (const key of Object.keys(obj)) {
      const desc = Object.getOwnPropertyDescriptor(obj, key);
      if (desc && 'value' in desc) deepFreeze(desc.value, seen);
    }
  }
  return Object.freeze(value);
}

function validateSafeString(raw: unknown, maxLen = MAX_SAFE_STRING_LEN): string | null {
  if (typeof raw !== 'string') return null;
  if (raw.length === 0 || raw.length > maxLen) return null;
  if (raw !== raw.trim()) return null;
  if (/[\u0000-\u001F\u007F]/.test(raw)) return null;
  return raw;
}

function validateOptionalSafeString(
  raw: unknown,
  field: string,
  maxLen: number,
  findings: InsightLifecycleFinding[],
): string | null {
  if (raw === undefined || raw === null) return null;
  const validated = validateSafeString(raw, maxLen);
  if (validated === null) {
    findings.push({
      code: InsightLifecycleReasonCode.InvalidReasonOrNote,
      severity: 'error',
      field,
      explanation: `${field} must be a non-empty trimmed string without control characters (max ${maxLen} chars).`,
      blocksOperation: true,
    });
    return null;
  }
  return validated;
}

/**
 * Pure, isomorphic 128-bit digest using two independent BigInt FNV-1a 64-bit lanes.
 * Collision-resistant for deterministic logical/event identity without `node:crypto`.
 * Always paired with explicit `canonicalIdentityKey` for collision verification.
 */
function deterministicDigest128Hex(prefix: string, canonicalKey: string): string {
  const mask = 0xffffffffffffffffn;
  const primeA = 0x100000001b3n;
  const primeB = 0x100000001f7n;
  let hashA = 0xcbf29ce484222325n;
  let hashB = 0x84222325cbf29ce4n;

  for (let i = 0; i < canonicalKey.length; i++) {
    const code = BigInt(canonicalKey.charCodeAt(i));
    hashA ^= code;
    hashA = (hashA * primeA) & mask;
    hashB ^= code + BigInt((i % 251) + 1);
    hashB = (hashB * primeB) & mask;
  }

  return `${prefix}-${hashA.toString(16).padStart(16, '0')}${hashB.toString(16).padStart(16, '0')}`;
}

/** Length-prefixed canonical key encoding so delimiters inside values can never collide. */
function encodeCanonicalTuple(parts: readonly (string | null | undefined)[]): string {
  const encoded: string[] = [];
  for (let i = 0; i < parts.length; i++) {
    const v = parts[i];
    if (v === null || v === undefined) {
      encoded.push('N;');
    } else {
      encoded.push(`S${v.length}:${v};`);
    }
  }
  return encoded.join('');
}

function scanObjectSafety(
  root: unknown,
  rootPath: string,
  limits: { maxCollectionSize: number; maxNestingDepth: number; maxTotalNodes: number },
  findings: InsightLifecycleFinding[],
): boolean {
  let nodes = 0;
  const activeStack = new WeakSet<object>();

  function visit(val: unknown, path: string, depth: number): boolean {
    if (val === null || typeof val !== 'object') {
      if (typeof val === 'function' || typeof val === 'symbol') {
        findings.push({
          code: InsightLifecycleReasonCode.UnsafeObjectStructure,
          severity: 'error',
          field: path,
          explanation: `Disallowed value type "${typeof val}" detected.`,
          blocksOperation: true,
        });
        return false;
      }
      return true;
    }

    nodes += 1;
    if (nodes > limits.maxTotalNodes) {
      findings.push({
        code: InsightLifecycleReasonCode.StructureLimitExceeded,
        severity: 'error',
        field: path,
        explanation: `Input node count exceeded maxTotalNodes (${limits.maxTotalNodes}).`,
        blocksOperation: true,
      });
      return false;
    }
    if (depth > limits.maxNestingDepth) {
      findings.push({
        code: InsightLifecycleReasonCode.StructureLimitExceeded,
        severity: 'error',
        field: path,
        explanation: `Nesting depth exceeded maxNestingDepth (${limits.maxNestingDepth}).`,
        blocksOperation: true,
      });
      return false;
    }

    const obj = val as object;
    if (activeStack.has(obj)) {
      findings.push({
        code: InsightLifecycleReasonCode.UnsafeObjectStructure,
        severity: 'error',
        field: path,
        explanation: 'Cyclic object reference detected in input.',
        blocksOperation: true,
      });
      return false;
    }

    activeStack.add(obj);
    try {
      if (Array.isArray(obj)) {
        if (obj.length > limits.maxCollectionSize) {
          findings.push({
            code: InsightLifecycleReasonCode.StructureLimitExceeded,
            severity: 'error',
            field: path,
            explanation: `Array length ${obj.length} exceeds maxCollectionSize (${limits.maxCollectionSize}).`,
            blocksOperation: true,
          });
          return false;
        }
        for (let i = 0; i < obj.length; i++) {
          const desc = Object.getOwnPropertyDescriptor(obj, i);
          if (!desc) continue;
          if ('get' in desc || 'set' in desc) {
            findings.push({
              code: InsightLifecycleReasonCode.UnsafeObjectStructure,
              severity: 'error',
              field: `${path}[${i}]`,
              explanation: 'Accessor/getter property detected on array element without invocation.',
              blocksOperation: true,
            });
            return false;
          }
          if (!visit(desc.value, `${path}[${i}]`, depth + 1)) return false;
        }
        return true;
      }

      if (!isPlainObjectSafe(obj)) {
        findings.push({
          code: InsightLifecycleReasonCode.UnsafeObjectStructure,
          severity: 'error',
          field: path,
          explanation: 'Non-plain object instance (e.g. Date, RegExp, Map, Set, class) rejected.',
          blocksOperation: true,
        });
        return false;
      }

      const keys = Object.getOwnPropertyNames(obj);
      for (const key of keys) {
        if (DANGEROUS_KEYS.has(key)) {
          findings.push({
            code: InsightLifecycleReasonCode.PrototypePollutionKey,
            severity: 'critical',
            field: `${path}.${key}`,
            explanation: `Forbidden prototype-pollution key "${key}" detected.`,
            blocksOperation: true,
          });
          return false;
        }
        const desc = Object.getOwnPropertyDescriptor(obj, key);
        if (!desc) continue;
        if ('get' in desc || 'set' in desc) {
          findings.push({
            code: InsightLifecycleReasonCode.UnsafeObjectStructure,
            severity: 'error',
            field: `${path}.${key}`,
            explanation: `Accessor/getter property "${key}" rejected without invocation.`,
            blocksOperation: true,
          });
          return false;
        }
        if (!visit(desc.value, `${path}.${key}`, depth + 1)) return false;
      }
      return true;
    } finally {
      activeStack.delete(obj);
    }
  }

  return visit(root, rootPath, 0);
}

function getSafeLimits(options: unknown): {
  maxCollectionSize: number;
  maxNestingDepth: number;
  maxTotalNodes: number;
} {
  if (!isPlainObjectSafe(options)) {
    return {
      maxCollectionSize: MAX_COLLECTION_SIZE_DEFAULT,
      maxNestingDepth: MAX_NESTING_DEPTH_DEFAULT,
      maxTotalNodes: MAX_TOTAL_NODES_DEFAULT,
    };
  }
  const mc = readOwnDataProp(options, 'maxCollectionSize').value;
  const md = readOwnDataProp(options, 'maxNestingDepth').value;
  const mn = readOwnDataProp(options, 'maxTotalNodes').value;
  return {
    maxCollectionSize: isPositiveSafeInt(mc) ? Math.min(mc, 1000) : MAX_COLLECTION_SIZE_DEFAULT,
    maxNestingDepth: isPositiveSafeInt(md) ? Math.min(md, 40) : MAX_NESTING_DEPTH_DEFAULT,
    maxTotalNodes: isPositiveSafeInt(mn) ? Math.min(mn, 50_000) : MAX_TOTAL_NODES_DEFAULT,
  };
}

function capFindings(findings: readonly InsightLifecycleFinding[]): readonly InsightLifecycleFinding[] {
  const sorted = findings.slice().sort((a, b) => {
    const s = compareStringsOrdinal(a.severity, b.severity);
    if (s !== 0) return s;
    const c = compareStringsOrdinal(a.code, b.code);
    if (c !== 0) return c;
    return compareStringsOrdinal(a.field, b.field);
  });
  return sorted.length <= MAX_FINDINGS ? sorted : sorted.slice(0, MAX_FINDINGS);
}

function uniqueSortedStrings(values: readonly string[]): string[] {
  return [...new Set(values)].sort(compareStringsOrdinal);
}

function validateTrustedTenant(
  options: Record<string, unknown>,
  findings: InsightLifecycleFinding[],
): TenantId | null {
  const ctx = readOwnDataProp(options, 'trustedTenantContext').value;
  if (!isPlainObjectSafe(ctx)) {
    findings.push({
      code: InsightLifecycleReasonCode.UntrustedTenantContext,
      severity: 'critical',
      field: 'options.trustedTenantContext',
      explanation: 'Trusted auth-derived TenantContext is required.',
      blocksOperation: true,
    });
    return null;
  }
  const source = readOwnDataProp(ctx, 'source').value;
  const tenantRaw = readOwnDataProp(ctx, 'tenantId').value;
  const isolationMode = readOwnDataProp(ctx, 'isolationMode').value;
  if (source !== 'auth_token') {
    findings.push({
      code: InsightLifecycleReasonCode.UntrustedTenantContext,
      severity: 'critical',
      field: 'options.trustedTenantContext.source',
      explanation: `Untrusted tenant context source "${String(source)}"; only "auth_token" is accepted.`,
      blocksOperation: true,
    });
    return null;
  }
  if (isolationMode !== 'strict_row_scoped') {
    findings.push({
      code: InsightLifecycleReasonCode.UntrustedTenantContext,
      severity: 'critical',
      field: 'options.trustedTenantContext.isolationMode',
      explanation: 'TenantContext isolationMode must be "strict_row_scoped".',
      blocksOperation: true,
    });
    return null;
  }
  const tenantRes = validateBatchIdentifierStrict(tenantRaw, 'options.trustedTenantContext.tenantId');
  if (!tenantRes.valid) {
    findings.push({
      code: InsightLifecycleReasonCode.UnverifiableTenantIdentity,
      severity: 'critical',
      field: 'options.trustedTenantContext.tenantId',
      explanation: tenantRes.message,
      blocksOperation: true,
    });
    return null;
  }
  return tenantRes.value as TenantId;
}

function validateWarehouseGrant(
  options: Record<string, unknown>,
  trustedTenantId: TenantId,
  warehouseId: WarehouseId | null,
  field: string,
  findings: InsightLifecycleFinding[],
): boolean {
  if (warehouseId === null) return true;
  const grantRaw = readOwnDataProp(options, 'warehouseAccessGrant').value;
  if (!isPlainObjectSafe(grantRaw)) {
    findings.push({
      code: InsightLifecycleReasonCode.UnverifiableWarehouseReference,
      severity: 'critical',
      field: 'options.warehouseAccessGrant',
      explanation: `Warehouse "${warehouseId}" cannot be verified without an explicit WarehouseAccessGrant (MW-GAP-10).`,
      blocksOperation: true,
    });
    return false;
  }
  const gTenant = readOwnDataProp(grantRaw, 'tenantId').value;
  const gStatus = readOwnDataProp(grantRaw, 'status').value;
  const gSource = readOwnDataProp(grantRaw, 'source').value;
  if (gTenant !== trustedTenantId) {
    findings.push({
      code: InsightLifecycleReasonCode.CrossTenantScope,
      severity: 'critical',
      field: 'options.warehouseAccessGrant.tenantId',
      explanation: 'WarehouseAccessGrant tenantId does not match trustedTenantContext.tenantId.',
      blocksOperation: true,
    });
    return false;
  }
  if (gStatus !== 'explicit_allowlist' || gSource !== 'server_verified_allowlist') {
    findings.push({
      code: InsightLifecycleReasonCode.UnverifiableWarehouseReference,
      severity: 'critical',
      field: 'options.warehouseAccessGrant.status',
      explanation: 'WarehouseAccessGrant is unavailable or unverified (MW-GAP-10 fail-closed).',
      blocksOperation: true,
    });
    return false;
  }
  const allowedIds = readOwnDataProp(grantRaw, 'allowedWarehouseIds').value;
  if (!Array.isArray(allowedIds)) {
    findings.push({
      code: InsightLifecycleReasonCode.UnverifiableWarehouseReference,
      severity: 'critical',
      field: 'options.warehouseAccessGrant.allowedWarehouseIds',
      explanation: 'allowedWarehouseIds must be an array.',
      blocksOperation: true,
    });
    return false;
  }
  if (!allowedIds.includes(warehouseId)) {
    findings.push({
      code: InsightLifecycleReasonCode.UnauthorizedWarehouseReference,
      severity: 'critical',
      field,
      explanation: `Warehouse "${warehouseId}" is not authorized by the caller's WarehouseAccessGrant.`,
      blocksOperation: true,
    });
    return false;
  }
  return true;
}

function validateAuthorizationForTransition(
  options: Record<string, unknown>,
  trustedTenantId: TenantId,
  actorRequirement: InsightTransitionRule['actorRequirement'],
  findings: InsightLifecycleFinding[],
): {
  readonly ok: boolean;
  readonly reasonCode: InsightLifecycleReasonCode;
  readonly actor: InsightActorRef | null;
  readonly rbacResult: RbacEvaluationResult | null;
} {
  const authRaw = readOwnDataProp(options, 'authorizationContext').value;
  if (authRaw === undefined || authRaw === null) {
    if (actorRequirement === 'TRUSTED_TENANT_POLICY_OR_NON_AI_ACTOR') {
      return {
        ok: true,
        reasonCode: InsightLifecycleReasonCode.TransitionAccepted,
        actor: null,
        rbacResult: null,
      };
    }
    findings.push({
      code: InsightLifecycleReasonCode.AuthorizationContextUnavailable,
      severity: 'critical',
      field: 'options.authorizationContext',
      explanation:
        'Caller-supplied verified AuthPrincipal and requiredPermission are unavailable. No insight-specific RBAC matrix is invented in P3.8.9.',
      blocksOperation: true,
    });
    return {
      ok: false,
      reasonCode: InsightLifecycleReasonCode.AuthorizationContextUnavailable,
      actor: null,
      rbacResult: null,
    };
  }

  if (!isPlainObjectSafe(authRaw)) {
    findings.push({
      code: InsightLifecycleReasonCode.InvalidPrincipal,
      severity: 'critical',
      field: 'options.authorizationContext',
      explanation: 'authorizationContext must be a plain object.',
      blocksOperation: true,
    });
    return {
      ok: false,
      reasonCode: InsightLifecycleReasonCode.InvalidPrincipal,
      actor: null,
      rbacResult: null,
    };
  }

  const principalRaw = readOwnDataProp(authRaw, 'principal').value;
  const requiredPermRaw = readOwnDataProp(authRaw, 'requiredPermission').value;
  if (!isPlainObjectSafe(principalRaw)) {
    findings.push({
      code: InsightLifecycleReasonCode.InvalidPrincipal,
      severity: 'critical',
      field: 'options.authorizationContext.principal',
      explanation: 'authorizationContext.principal must be a plain object.',
      blocksOperation: true,
    });
    return {
      ok: false,
      reasonCode: InsightLifecycleReasonCode.InvalidPrincipal,
      actor: null,
      rbacResult: null,
    };
  }

  const actorIdRes = validateBatchIdentifierStrict(
    readOwnDataProp(principalRaw, 'actorId').value,
    'principal.actorId',
  );
  const pTenantRes = validateBatchIdentifierStrict(
    readOwnDataProp(principalRaw, 'tenantId').value,
    'principal.tenantId',
  );
  const actorKindRaw = readOwnDataProp(principalRaw, 'actorKind').value;
  const roleIdsRaw = readOwnDataProp(principalRaw, 'roleIds').value;
  const permissionsRaw = readOwnDataProp(principalRaw, 'permissions').value;

  if (
    !actorIdRes.valid ||
    !pTenantRes.valid ||
    typeof actorKindRaw !== 'string' ||
    !VALID_ACTOR_KINDS.has(actorKindRaw) ||
    !Array.isArray(roleIdsRaw) ||
    !Array.isArray(permissionsRaw)
  ) {
    findings.push({
      code: InsightLifecycleReasonCode.InvalidPrincipal,
      severity: 'critical',
      field: 'options.authorizationContext.principal',
      explanation: 'AuthPrincipal must include valid actorId, actorKind, tenantId, roleIds[], and permissions[].',
      blocksOperation: true,
    });
    return {
      ok: false,
      reasonCode: InsightLifecycleReasonCode.InvalidPrincipal,
      actor: null,
      rbacResult: null,
    };
  }

  if (
    typeof requiredPermRaw !== 'string' ||
    !SAFE_PERMISSION_RE.test(requiredPermRaw) ||
    !requiredPermRaw.startsWith(`${DomainId.OperationalIntelligence}:`)
  ) {
    findings.push({
      code: InsightLifecycleReasonCode.AuthorizationContextUnavailable,
      severity: 'critical',
      field: 'options.authorizationContext.requiredPermission',
      explanation: `requiredPermission must be an explicit "${DomainId.OperationalIntelligence}:<action>" PermissionCode supplied by the caller.`,
      blocksOperation: true,
    });
    return {
      ok: false,
      reasonCode: InsightLifecycleReasonCode.AuthorizationContextUnavailable,
      actor: null,
      rbacResult: null,
    };
  }

  const roleIds: string[] = [];
  for (let i = 0; i < roleIdsRaw.length; i++) {
    const r = validateBatchIdentifierStrict(roleIdsRaw[i], `principal.roleIds[${i}]`);
    if (!r.valid) {
      findings.push({
        code: InsightLifecycleReasonCode.InvalidPrincipal,
        severity: 'error',
        field: `principal.roleIds[${i}]`,
        explanation: r.message,
        blocksOperation: true,
      });
      return {
        ok: false,
        reasonCode: InsightLifecycleReasonCode.InvalidPrincipal,
        actor: null,
        rbacResult: null,
      };
    }
    roleIds.push(r.value);
  }

  const permissions: PermissionCode[] = [];
  for (let i = 0; i < permissionsRaw.length; i++) {
    const p = permissionsRaw[i];
    if (typeof p !== 'string' || !SAFE_PERMISSION_RE.test(p)) {
      findings.push({
        code: InsightLifecycleReasonCode.InvalidPrincipal,
        severity: 'error',
        field: `principal.permissions[${i}]`,
        explanation: 'PermissionCode must be a valid "<domain>:<action>" string.',
        blocksOperation: true,
      });
      return {
        ok: false,
        reasonCode: InsightLifecycleReasonCode.InvalidPrincipal,
        actor: null,
        rbacResult: null,
      };
    }
    permissions.push(p as PermissionCode);
  }

  const principal: AuthPrincipal = {
    actorId: actorIdRes.value,
    actorKind: actorKindRaw as ActorKind,
    tenantId: pTenantRes.value,
    roleIds: uniqueSortedStrings(roleIds),
    permissions: uniqueSortedStrings(permissions) as PermissionCode[],
  };

  // Reuse established DISTROVA governance guard directly (never re-invent RBAC logic).
  const rbacResult = evaluateGovernanceGuard({
    principal,
    targetTenantId: trustedTenantId,
    requiredPermission: requiredPermRaw as PermissionCode,
    isStateMutating: true,
  });

  if (!rbacResult.allowed) {
    let code = InsightLifecycleReasonCode.PermissionDenied;
    if (principal.tenantId !== trustedTenantId) {
      code = InsightLifecycleReasonCode.CrossTenantScope;
    } else if (principal.actorKind === ActorKind.AiAgent) {
      code = InsightLifecycleReasonCode.ActorNotAuthorizedAiAgent;
    }
    findings.push({
      code,
      severity: 'critical',
      field: 'options.authorizationContext',
      explanation: rbacResult.reason,
      blocksOperation: true,
    });
    return { ok: false, reasonCode: code, actor: null, rbacResult };
  }

  if (
    actorRequirement === 'HUMAN_WITH_VERIFIED_AUTH_CONTEXT' &&
    principal.actorKind !== ActorKind.HumanUser
  ) {
    findings.push({
      code: InsightLifecycleReasonCode.PermissionDenied,
      severity: 'critical',
      field: 'options.authorizationContext.principal.actorKind',
      explanation: `Transition requires a human_user actor; received "${principal.actorKind}".`,
      blocksOperation: true,
    });
    return {
      ok: false,
      reasonCode: InsightLifecycleReasonCode.PermissionDenied,
      actor: null,
      rbacResult: {
        allowed: false,
        reason: `Transition requires human_user actor; received "${principal.actorKind}".`,
      },
    };
  }

  return {
    ok: true,
    reasonCode: InsightLifecycleReasonCode.TransitionAccepted,
    actor: Object.freeze({
      actorId: principal.actorId,
      actorKind: principal.actorKind,
      tenantId: principal.tenantId,
      roleIds: Object.freeze([...principal.roleIds]),
      evaluatedPermission: requiredPermRaw as PermissionCode,
    }),
    rbacResult,
  };
}

function validateExpirationPolicy(
  raw: unknown,
  findings: InsightLifecycleFinding[],
): { readonly status: 'VALID'; readonly policy: InsightExpirationPolicy } | { readonly status: 'UNCONFIGURED' | 'INVALID' } {
  if (raw === undefined || raw === null) {
    return { status: 'UNCONFIGURED' };
  }
  if (!isPlainObjectSafe(raw)) {
    findings.push({
      code: InsightLifecycleReasonCode.InvalidExpirationPolicy,
      severity: 'error',
      field: 'expirationPolicy',
      explanation: 'expirationPolicy must be a plain object.',
      blocksOperation: true,
    });
    return { status: 'INVALID' };
  }
  const policyId = validateBatchIdentifierStrict(readOwnDataProp(raw, 'policyId').value, 'expirationPolicy.policyId');
  const policyVersion = validateBatchIdentifierStrict(
    readOwnDataProp(raw, 'policyVersion').value,
    'expirationPolicy.policyVersion',
  );
  if (!policyId.valid || !policyVersion.valid) {
    findings.push({
      code: InsightLifecycleReasonCode.InvalidExpirationPolicy,
      severity: 'error',
      field: 'expirationPolicy',
      explanation: 'expirationPolicy requires valid policyId and policyVersion.',
      blocksOperation: true,
    });
    return { status: 'INVALID' };
  }

  const maxDurRaw = readOwnDataProp(raw, 'maxValidityDurationMs').value;
  if (maxDurRaw !== null && (!isPositiveSafeInt(maxDurRaw) || maxDurRaw > MAX_VALIDITY_DURATION_MS)) {
    findings.push({
      code: InsightLifecycleReasonCode.InvalidExpirationPolicy,
      severity: 'error',
      field: 'expirationPolicy.maxValidityDurationMs',
      explanation: `maxValidityDurationMs must be null or a positive safe integer <= ${MAX_VALIDITY_DURATION_MS}.`,
      blocksOperation: true,
    });
    return { status: 'INVALID' };
  }

  const basisRaw = readOwnDataProp(raw, 'validityBasis').value;
  if (basisRaw !== 'from_creation' && basisRaw !== 'from_last_evidence') {
    findings.push({
      code: InsightLifecycleReasonCode.InvalidExpirationPolicy,
      severity: 'error',
      field: 'expirationPolicy.validityBasis',
      explanation: 'validityBasis must be "from_creation" or "from_last_evidence".',
      blocksOperation: true,
    });
    return { status: 'INVALID' };
  }

  const maxResAgeRaw = readOwnDataProp(raw, 'maxResolutionEvidenceAgeMs').value;
  if (
    maxResAgeRaw !== undefined &&
    maxResAgeRaw !== null &&
    (!isNonNegativeSafeInt(maxResAgeRaw) || maxResAgeRaw > MAX_EVIDENCE_AGE_MS)
  ) {
    findings.push({
      code: InsightLifecycleReasonCode.InvalidExpirationPolicy,
      severity: 'error',
      field: 'expirationPolicy.maxResolutionEvidenceAgeMs',
      explanation: 'maxResolutionEvidenceAgeMs must be null/undefined or a non-negative safe integer within bounds.',
      blocksOperation: true,
    });
    return { status: 'INVALID' };
  }

  const supersedeRaw = readOwnDataProp(raw, 'supersedeOnMaterialChange').value;
  if (supersedeRaw !== undefined && typeof supersedeRaw !== 'boolean') {
    findings.push({
      code: InsightLifecycleReasonCode.InvalidExpirationPolicy,
      severity: 'error',
      field: 'expirationPolicy.supersedeOnMaterialChange',
      explanation: 'supersedeOnMaterialChange must be a boolean if provided.',
      blocksOperation: true,
    });
    return { status: 'INVALID' };
  }

  const reissueRaw = readOwnDataProp(raw, 'allowExplicitReissueFromTerminal').value;
  if (reissueRaw !== undefined && typeof reissueRaw !== 'boolean') {
    findings.push({
      code: InsightLifecycleReasonCode.InvalidExpirationPolicy,
      severity: 'error',
      field: 'expirationPolicy.allowExplicitReissueFromTerminal',
      explanation: 'allowExplicitReissueFromTerminal must be a boolean if provided.',
      blocksOperation: true,
    });
    return { status: 'INVALID' };
  }

  return {
    status: 'VALID',
    policy: Object.freeze({
      policyId: policyId.value,
      policyVersion: policyVersion.value,
      maxValidityDurationMs: maxDurRaw,
      validityBasis: basisRaw,
      maxResolutionEvidenceAgeMs:
        maxResAgeRaw === undefined ? null : (maxResAgeRaw as number | null),
      supersedeOnMaterialChange: supersedeRaw === true,
      allowExplicitReissueFromTerminal: reissueRaw === true,
    }),
  };
}

function parseBatchIdsStrict(
  raw: unknown,
  field: string,
  findings: InsightLifecycleFinding[],
): BatchId[] | null {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) {
    findings.push({
      code: InsightLifecycleReasonCode.InvalidIdentifier,
      severity: 'error',
      field,
      explanation: `${field} must be an array of batch identifiers.`,
      blocksOperation: true,
    });
    return null;
  }
  if (raw.length > MAX_BATCH_IDS) {
    findings.push({
      code: InsightLifecycleReasonCode.StructureLimitExceeded,
      severity: 'error',
      field,
      explanation: `${field} length exceeds MAX_BATCH_IDS (${MAX_BATCH_IDS}).`,
      blocksOperation: true,
    });
    return null;
  }
  const set = new Set<string>();
  for (let i = 0; i < raw.length; i++) {
    const res = validateBatchIdentifierStrict(raw[i], `${field}[${i}]`);
    if (!res.valid) {
      findings.push({
        code: InsightLifecycleReasonCode.InvalidIdentifier,
        severity: 'error',
        field: `${field}[${i}]`,
        explanation: res.message,
        blocksOperation: true,
      });
      return null;
    }
    set.add(res.value);
  }
  return [...set].sort(compareStringsOrdinal) as BatchId[];
}

function arraysEqual(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function computeEvidenceFingerprint(refs: readonly InsightEvidenceReference[]): string {
  const canonicalEntries = refs
    .map((e) =>
      encodeCanonicalTuple([
        e.sourceDomain,
        e.sourceAssessmentId,
        e.sourceSchemaVersion,
        e.sourceAlgorithmVersion,
        e.tenantId,
        e.productId,
        e.warehouseId,
        e.batchId,
        uniqueSortedStrings(e.sourceFindingCodes).join(','),
        uniqueSortedStrings(e.sourceRefIds).join(','),
        e.dataQualityStatus,
        e.evidenceConfidence,
        e.observedAtUtc,
        String(e.isForecastBased),
        String(e.isForecastCalibrated),
      ]),
    )
    .sort(compareStringsOrdinal);
  return deterministicDigest128Hex('evf', encodeCanonicalTuple(canonicalEntries));
}

function computeCanonicalIdentity(params: {
  readonly tenantId: TenantId;
  readonly category: InsightCategory;
  readonly sourceDomain: InsightSourceDomain;
  readonly actionType: string;
  readonly productId: ProductId | null;
  readonly warehouseId: WarehouseId | null;
  readonly batchIds: readonly BatchId[];
  readonly logicalIssueKey: string | null;
}): { readonly canonicalIdentityKey: string; readonly insightId: string } {
  const canonicalIdentityKey = encodeCanonicalTuple([
    'p389-id-v1',
    params.tenantId,
    params.category,
    params.sourceDomain,
    params.actionType,
    params.productId,
    params.warehouseId,
    params.batchIds.length > 0 ? params.batchIds.join('\u001f') : null,
    params.logicalIssueKey,
  ]);
  return {
    canonicalIdentityKey,
    insightId: deterministicDigest128Hex('ins', canonicalIdentityKey),
  };
}

function computeEventFingerprint(params: {
  readonly tenantId: TenantId;
  readonly insightId: string;
  readonly action: InsightTransitionAction;
  readonly fromState: InsightLifecycleState | null;
  readonly toState: InsightLifecycleState;
  readonly expectedVersion: number;
  readonly eventTimeUtc: string;
  readonly actorId: string | null;
  readonly evidenceFingerprint: string | null;
  readonly reason: string | null;
  readonly supersededByInsightId: string | null;
  readonly supersedesInsightId: string | null;
  readonly reissuedFromInsightId: string | null;
}): string {
  const canonical = encodeCanonicalTuple([
    'p389-ev-v1',
    params.tenantId,
    params.insightId,
    params.action,
    params.fromState,
    params.toState,
    String(params.expectedVersion),
    params.eventTimeUtc,
    params.actorId,
    params.evidenceFingerprint,
    params.reason,
    params.supersededByInsightId,
    params.supersedesInsightId,
    params.reissuedFromInsightId,
  ]);
  return deterministicDigest128Hex('efp', canonical);
}

function computeDeterministicEventId(
  tenantId: TenantId,
  insightId: string,
  idempotencyKey: string,
  eventFingerprint: string,
): string {
  const canonical = encodeCanonicalTuple([
    'p389-evid-v1',
    tenantId,
    insightId,
    idempotencyKey,
    eventFingerprint,
  ]);
  return deterministicDigest128Hex('iev', canonical);
}

function computeExpiresAtUtc(
  createdAtMs: number,
  latestEvidenceMs: number,
  policy: InsightExpirationPolicy,
): { readonly utc: string | null; readonly epochMs: number | null; readonly reason: InsightLifecycleReasonCode | null } {
  if (policy.maxValidityDurationMs === null) {
    return {
      utc: null,
      epochMs: null,
      reason: InsightLifecycleReasonCode.ExpirationPolicyUnconfigured,
    };
  }
  const anchorMs = policy.validityBasis === 'from_creation' ? createdAtMs : latestEvidenceMs;
  if (!Number.isFinite(anchorMs)) {
    return {
      utc: null,
      epochMs: null,
      reason: InsightLifecycleReasonCode.ExpirationAnchorMissing,
    };
  }
  const expiresAtMs = anchorMs + policy.maxValidityDurationMs;
  if (!Number.isFinite(expiresAtMs)) {
    return {
      utc: null,
      epochMs: null,
      reason: InsightLifecycleReasonCode.InvalidExpirationPolicy,
    };
  }
  return {
    utc: new Date(expiresAtMs).toISOString(),
    epochMs: expiresAtMs,
    reason: null,
  };
}

function validateAndNormalizeSourceInput(
  rawSource: unknown,
  trustedTenantId: TenantId,
  options: Record<string, unknown>,
  evalTime: NormalizedTimestamp | null,
  allowedFutureSkewMs: number,
  findings: InsightLifecycleFinding[],
): {
  readonly ok: boolean;
  readonly reasonCode: InsightLifecycleReasonCode;
  readonly scope: InsightScope | null;
  readonly canonicalIdentityKey: string | null;
  readonly insightId: string | null;
  readonly metadata: InsightSourceSnapshotMetadata | null;
  readonly title: string | null;
  readonly rationale: string | null;
} {
  const fail = (reasonCode: InsightLifecycleReasonCode) => ({
    ok: false as const,
    reasonCode,
    scope: null,
    canonicalIdentityKey: null,
    insightId: null,
    metadata: null,
    title: null,
    rationale: null,
  });

  if (!isPlainObjectSafe(rawSource)) {
    findings.push({
      code: InsightLifecycleReasonCode.MalformedInput,
      severity: 'error',
      field: 'source',
      explanation: 'Insight source input must be a plain object.',
      blocksOperation: true,
    });
    return fail(InsightLifecycleReasonCode.MalformedInput);
  }

  const tenantRaw = readOwnDataProp(rawSource, 'tenantId').value;
  const tenantRes = validateBatchIdentifierStrict(tenantRaw, 'source.tenantId');
  if (!tenantRes.valid) {
    findings.push({
      code: InsightLifecycleReasonCode.UnverifiableTenantIdentity,
      severity: 'critical',
      field: 'source.tenantId',
      explanation: tenantRes.message,
      blocksOperation: true,
    });
    return fail(InsightLifecycleReasonCode.UnverifiableTenantIdentity);
  }
  if (tenantRes.value !== trustedTenantId) {
    findings.push({
      code: InsightLifecycleReasonCode.CrossTenantScope,
      severity: 'critical',
      field: 'source.tenantId',
      explanation: 'Source tenantId does not match trustedTenantContext.tenantId.',
      blocksOperation: true,
    });
    return fail(InsightLifecycleReasonCode.CrossTenantScope);
  }

  const sourceDomainRaw = readOwnDataProp(rawSource, 'sourceDomain').value;
  if (typeof sourceDomainRaw !== 'string' || !VALID_SOURCE_DOMAINS.has(sourceDomainRaw)) {
    findings.push({
      code: InsightLifecycleReasonCode.IdentityInsufficient,
      severity: 'error',
      field: 'source.sourceDomain',
      explanation: 'Valid sourceDomain from verified P3.7.4/P3.8 contracts is required for identity.',
      blocksOperation: true,
    });
    return fail(InsightLifecycleReasonCode.IdentityInsufficient);
  }
  const sourceDomain = sourceDomainRaw as InsightSourceDomain;

  const assessmentIdRes = validateBatchIdentifierStrict(
    readOwnDataProp(rawSource, 'sourceAssessmentId').value,
    'source.sourceAssessmentId',
  );
  const schemaVersionRes = validateBatchIdentifierStrict(
    readOwnDataProp(rawSource, 'sourceSchemaVersion').value,
    'source.sourceSchemaVersion',
  );
  const actionTypeRes = validateBatchIdentifierStrict(
    readOwnDataProp(rawSource, 'actionType').value,
    'source.actionType',
  );
  if (!assessmentIdRes.valid || !schemaVersionRes.valid || !actionTypeRes.valid) {
    findings.push({
      code: InsightLifecycleReasonCode.IdentityInsufficient,
      severity: 'error',
      field: 'source',
      explanation: 'sourceAssessmentId, sourceSchemaVersion, and actionType are required for stable identity.',
      blocksOperation: true,
    });
    return fail(InsightLifecycleReasonCode.IdentityInsufficient);
  }

  const categoryRaw = readOwnDataProp(rawSource, 'category').value;
  const validCategories: ReadonlySet<string> = new Set([
    'stock_health',
    'expiry_risk',
    'dead_stock_excess',
    'warehouse_intelligence',
    'demand_forecast_qualified',
    'recommendation',
  ]);
  if (typeof categoryRaw !== 'string' || !validCategories.has(categoryRaw)) {
    findings.push({
      code: InsightLifecycleReasonCode.IdentityInsufficient,
      severity: 'error',
      field: 'source.category',
      explanation: 'Valid insight category is required.',
      blocksOperation: true,
    });
    return fail(InsightLifecycleReasonCode.IdentityInsufficient);
  }
  const category = categoryRaw as InsightCategory;

  const algoRaw = readOwnDataProp(rawSource, 'sourceAlgorithmVersion').value;
  let sourceAlgorithmVersion: string | null = null;
  if (algoRaw !== undefined && algoRaw !== null) {
    const algoRes = validateBatchIdentifierStrict(algoRaw, 'source.sourceAlgorithmVersion');
    if (!algoRes.valid) {
      findings.push({
        code: InsightLifecycleReasonCode.InvalidIdentifier,
        severity: 'error',
        field: 'source.sourceAlgorithmVersion',
        explanation: algoRes.message,
        blocksOperation: true,
      });
      return fail(InsightLifecycleReasonCode.InvalidIdentifier);
    }
    sourceAlgorithmVersion = algoRes.value;
  }

  const prodRaw = readOwnDataProp(rawSource, 'productId').value;
  let productId: ProductId | null = null;
  if (prodRaw !== undefined && prodRaw !== null) {
    const prodRes = validateBatchIdentifierStrict(prodRaw, 'source.productId');
    if (!prodRes.valid) {
      findings.push({
        code: InsightLifecycleReasonCode.InvalidIdentifier,
        severity: 'error',
        field: 'source.productId',
        explanation: prodRes.message,
        blocksOperation: true,
      });
      return fail(InsightLifecycleReasonCode.InvalidIdentifier);
    }
    productId = prodRes.value as ProductId;
  }

  const whRaw = readOwnDataProp(rawSource, 'warehouseId').value;
  let warehouseId: WarehouseId | null = null;
  if (whRaw !== undefined && whRaw !== null) {
    const whRes = validateBatchIdentifierStrict(whRaw, 'source.warehouseId');
    if (!whRes.valid) {
      findings.push({
        code: InsightLifecycleReasonCode.InvalidIdentifier,
        severity: 'error',
        field: 'source.warehouseId',
        explanation: whRes.message,
        blocksOperation: true,
      });
      return fail(InsightLifecycleReasonCode.InvalidIdentifier);
    }
    warehouseId = whRes.value as WarehouseId;
  }

  if (!validateWarehouseGrant(options, trustedTenantId, warehouseId, 'source.warehouseId', findings)) {
    const code = findings[findings.length - 1]?.code ?? InsightLifecycleReasonCode.UnverifiableWarehouseReference;
    return fail(code);
  }

  const batchIds = parseBatchIdsStrict(
    readOwnDataProp(rawSource, 'batchIds').value,
    'source.batchIds',
    findings,
  );
  if (batchIds === null) {
    return fail(findings[findings.length - 1]?.code ?? InsightLifecycleReasonCode.InvalidIdentifier);
  }

  const logicalIssueKeyRaw = readOwnDataProp(rawSource, 'logicalIssueKey').value;
  let logicalIssueKey: string | null = null;
  if (logicalIssueKeyRaw !== undefined && logicalIssueKeyRaw !== null) {
    const keyRes = validateSafeString(logicalIssueKeyRaw, MAX_SAFE_STRING_LEN);
    if (keyRes === null) {
      findings.push({
        code: InsightLifecycleReasonCode.InvalidIdentifier,
        severity: 'error',
        field: 'source.logicalIssueKey',
        explanation: 'logicalIssueKey must be a non-empty trimmed string without control characters.',
        blocksOperation: true,
      });
      return fail(InsightLifecycleReasonCode.InvalidIdentifier);
    }
    logicalIssueKey = keyRes;
  }

  // Require at least one business-object identifier or explicit logicalIssueKey so mutable text can never be sole identity.
  if (productId === null && warehouseId === null && batchIds.length === 0 && logicalIssueKey === null) {
    findings.push({
      code: InsightLifecycleReasonCode.IdentityInsufficient,
      severity: 'error',
      field: 'source',
      explanation:
        'At least one of productId, warehouseId, batchIds, or logicalIssueKey is required for stable logical insight identity.',
      blocksOperation: true,
    });
    return fail(InsightLifecycleReasonCode.IdentityInsufficient);
  }

  const severityRaw = readOwnDataProp(rawSource, 'severity').value;
  if (typeof severityRaw !== 'string' || !VALID_SEVERITIES.has(severityRaw)) {
    findings.push({
      code: InsightLifecycleReasonCode.InvalidSourceEvidence,
      severity: 'error',
      field: 'source.severity',
      explanation: 'Invalid source severity.',
      blocksOperation: true,
    });
    return fail(InsightLifecycleReasonCode.InvalidSourceEvidence);
  }
  const priorityRaw = readOwnDataProp(rawSource, 'priority').value;
  let priority: RecommendationPriority | null = null;
  if (priorityRaw !== undefined && priorityRaw !== null) {
    if (typeof priorityRaw !== 'string' || !VALID_PRIORITIES.has(priorityRaw)) {
      findings.push({
        code: InsightLifecycleReasonCode.InvalidSourceEvidence,
        severity: 'error',
        field: 'source.priority',
        explanation: 'Invalid source priority.',
        blocksOperation: true,
      });
      return fail(InsightLifecycleReasonCode.InvalidSourceEvidence);
    }
    priority = priorityRaw as RecommendationPriority;
  }

  const dqRaw = readOwnDataProp(rawSource, 'dataQualityStatus').value;
  const confRaw = readOwnDataProp(rawSource, 'evidenceConfidence').value;
  if (
    typeof dqRaw !== 'string' ||
    !VALID_DATA_QUALITY_STATUSES.has(dqRaw) ||
    typeof confRaw !== 'string' ||
    !VALID_CONFIDENCE_LEVELS.has(confRaw)
  ) {
    findings.push({
      code: InsightLifecycleReasonCode.InvalidSourceEvidence,
      severity: 'error',
      field: 'source.dataQualityStatus',
      explanation: 'Valid dataQualityStatus and evidenceConfidence are required.',
      blocksOperation: true,
    });
    return fail(InsightLifecycleReasonCode.InvalidSourceEvidence);
  }

  const isForecastBasedRaw = readOwnDataProp(rawSource, 'isForecastBased').value;
  if (isForecastBasedRaw !== undefined && typeof isForecastBasedRaw !== 'boolean') {
    findings.push({
      code: InsightLifecycleReasonCode.InvalidSourceEvidence,
      severity: 'error',
      field: 'source.isForecastBased',
      explanation: 'isForecastBased must be a boolean if provided.',
      blocksOperation: true,
    });
    return fail(InsightLifecycleReasonCode.InvalidSourceEvidence);
  }
  const isForecastCalRaw = readOwnDataProp(rawSource, 'isForecastCalibrated').value;
  if (isForecastCalRaw !== undefined && isForecastCalRaw !== false) {
    findings.push({
      code: InsightLifecycleReasonCode.InvalidSourceEvidence,
      severity: 'critical',
      field: 'source.isForecastCalibrated',
      explanation: 'Forecast calibration is strictly false in P3.8; calibrated forecasts are not supported.',
      blocksOperation: true,
    });
    return fail(InsightLifecycleReasonCode.InvalidSourceEvidence);
  }

  const rawRefs = readOwnDataProp(rawSource, 'evidenceRefs').value;
  if (!Array.isArray(rawRefs) || rawRefs.length === 0) {
    findings.push({
      code: InsightLifecycleReasonCode.InvalidSourceEvidence,
      severity: 'error',
      field: 'source.evidenceRefs',
      explanation: 'At least one immutable source evidence reference is required.',
      blocksOperation: true,
    });
    return fail(InsightLifecycleReasonCode.InvalidSourceEvidence);
  }
  if (rawRefs.length > MAX_EVIDENCE_REFS) {
    findings.push({
      code: InsightLifecycleReasonCode.StructureLimitExceeded,
      severity: 'error',
      field: 'source.evidenceRefs',
      explanation: `evidenceRefs length exceeds MAX_EVIDENCE_REFS (${MAX_EVIDENCE_REFS}).`,
      blocksOperation: true,
    });
    return fail(InsightLifecycleReasonCode.StructureLimitExceeded);
  }

  const normalizedRefs: InsightEvidenceReference[] = [];
  let latestObsMs = -Infinity;
  let latestObsUtc = '';
  const batchSet = new Set<string>(batchIds);

  for (let i = 0; i < rawRefs.length; i++) {
    const refRaw = rawRefs[i];
    const p = `source.evidenceRefs[${i}]`;
    if (!isPlainObjectSafe(refRaw)) {
      findings.push({
        code: InsightLifecycleReasonCode.InvalidSourceEvidence,
        severity: 'error',
        field: p,
        explanation: 'Evidence reference must be a plain object.',
        blocksOperation: true,
      });
      return fail(InsightLifecycleReasonCode.InvalidSourceEvidence);
    }

    const rTenant = readOwnDataProp(refRaw, 'tenantId').value;
    if (rTenant !== trustedTenantId) {
      findings.push({
        code: InsightLifecycleReasonCode.CrossTenantScope,
        severity: 'critical',
        field: `${p}.tenantId`,
        explanation: 'Evidence reference tenantId does not match trustedTenantContext.tenantId.',
        blocksOperation: true,
      });
      return fail(InsightLifecycleReasonCode.CrossTenantScope);
    }

    const rDomain = readOwnDataProp(refRaw, 'sourceDomain').value;
    const rAssId = validateBatchIdentifierStrict(
      readOwnDataProp(refRaw, 'sourceAssessmentId').value,
      `${p}.sourceAssessmentId`,
    );
    const rSchema = validateBatchIdentifierStrict(
      readOwnDataProp(refRaw, 'sourceSchemaVersion').value,
      `${p}.sourceSchemaVersion`,
    );
    if (typeof rDomain !== 'string' || !VALID_SOURCE_DOMAINS.has(rDomain) || !rAssId.valid || !rSchema.valid) {
      findings.push({
        code: InsightLifecycleReasonCode.InvalidSourceEvidence,
        severity: 'error',
        field: p,
        explanation: 'Evidence reference requires valid sourceDomain, sourceAssessmentId, and sourceSchemaVersion.',
        blocksOperation: true,
      });
      return fail(InsightLifecycleReasonCode.InvalidSourceEvidence);
    }

    const rProdRaw = readOwnDataProp(refRaw, 'productId').value;
    const rProd =
      rProdRaw === undefined || rProdRaw === null
        ? null
        : validateBatchIdentifierStrict(rProdRaw, `${p}.productId`);
    if (rProd !== null && !rProd.valid) {
      findings.push({
        code: InsightLifecycleReasonCode.InvalidIdentifier,
        severity: 'error',
        field: `${p}.productId`,
        explanation: rProd.message,
        blocksOperation: true,
      });
      return fail(InsightLifecycleReasonCode.InvalidIdentifier);
    }
    const refProductId = rProd ? (rProd.value as ProductId) : null;
    if (productId !== null && refProductId !== null && refProductId !== productId) {
      findings.push({
        code: InsightLifecycleReasonCode.ScopeMismatch,
        severity: 'error',
        field: `${p}.productId`,
        explanation: `Evidence productId "${refProductId}" mismatches insight productId "${productId}".`,
        blocksOperation: true,
      });
      return fail(InsightLifecycleReasonCode.ScopeMismatch);
    }

    const rWhRaw = readOwnDataProp(refRaw, 'warehouseId').value;
    const rWh =
      rWhRaw === undefined || rWhRaw === null
        ? null
        : validateBatchIdentifierStrict(rWhRaw, `${p}.warehouseId`);
    if (rWh !== null && !rWh.valid) {
      findings.push({
        code: InsightLifecycleReasonCode.InvalidIdentifier,
        severity: 'error',
        field: `${p}.warehouseId`,
        explanation: rWh.message,
        blocksOperation: true,
      });
      return fail(InsightLifecycleReasonCode.InvalidIdentifier);
    }
    const refWarehouseId = rWh ? (rWh.value as WarehouseId) : null;
    if (warehouseId !== null && refWarehouseId !== null && refWarehouseId !== warehouseId) {
      findings.push({
        code: InsightLifecycleReasonCode.ScopeMismatch,
        severity: 'error',
        field: `${p}.warehouseId`,
        explanation: `Evidence warehouseId "${refWarehouseId}" mismatches insight warehouseId "${warehouseId}".`,
        blocksOperation: true,
      });
      return fail(InsightLifecycleReasonCode.ScopeMismatch);
    }
    if (refWarehouseId !== null) {
      if (!validateWarehouseGrant(options, trustedTenantId, refWarehouseId, `${p}.warehouseId`, findings)) {
        return fail(findings[findings.length - 1]?.code ?? InsightLifecycleReasonCode.UnauthorizedWarehouseReference);
      }
    }

    const rBatchRaw = readOwnDataProp(refRaw, 'batchId').value;
    const rBatch =
      rBatchRaw === undefined || rBatchRaw === null
        ? null
        : validateBatchIdentifierStrict(rBatchRaw, `${p}.batchId`);
    if (rBatch !== null && !rBatch.valid) {
      findings.push({
        code: InsightLifecycleReasonCode.InvalidIdentifier,
        severity: 'error',
        field: `${p}.batchId`,
        explanation: rBatch.message,
        blocksOperation: true,
      });
      return fail(InsightLifecycleReasonCode.InvalidIdentifier);
    }
    const refBatchId = rBatch ? (rBatch.value as BatchId) : null;
    if (batchSet.size > 0 && refBatchId !== null && !batchSet.has(refBatchId)) {
      findings.push({
        code: InsightLifecycleReasonCode.ScopeMismatch,
        severity: 'error',
        field: `${p}.batchId`,
        explanation: `Evidence batchId "${refBatchId}" is outside insight scope batchIds.`,
        blocksOperation: true,
      });
      return fail(InsightLifecycleReasonCode.ScopeMismatch);
    }

    const rSrcRefsRaw = readOwnDataProp(refRaw, 'sourceRefIds').value;
    if (!Array.isArray(rSrcRefsRaw) || rSrcRefsRaw.length === 0) {
      findings.push({
        code: InsightLifecycleReasonCode.InvalidSourceEvidence,
        severity: 'error',
        field: `${p}.sourceRefIds`,
        explanation: 'Evidence reference requires non-empty sourceRefIds.',
        blocksOperation: true,
      });
      return fail(InsightLifecycleReasonCode.InvalidSourceEvidence);
    }
    const validatedSrcRefs: string[] = [];
    for (let j = 0; j < rSrcRefsRaw.length; j++) {
      const s = validateBatchIdentifierStrict(rSrcRefsRaw[j], `${p}.sourceRefIds[${j}]`);
      if (!s.valid) {
        findings.push({
          code: InsightLifecycleReasonCode.InvalidSourceEvidence,
          severity: 'error',
          field: `${p}.sourceRefIds[${j}]`,
          explanation: s.message,
          blocksOperation: true,
        });
        return fail(InsightLifecycleReasonCode.InvalidSourceEvidence);
      }
      validatedSrcRefs.push(s.value);
    }

    const rFindingCodesRaw = readOwnDataProp(refRaw, 'sourceFindingCodes').value;
    const validatedFindingCodes: string[] = [];
    if (rFindingCodesRaw !== undefined && rFindingCodesRaw !== null) {
      if (!Array.isArray(rFindingCodesRaw)) {
        findings.push({
          code: InsightLifecycleReasonCode.InvalidSourceEvidence,
          severity: 'error',
          field: `${p}.sourceFindingCodes`,
          explanation: 'sourceFindingCodes must be an array.',
          blocksOperation: true,
        });
        return fail(InsightLifecycleReasonCode.InvalidSourceEvidence);
      }
      for (let j = 0; j < rFindingCodesRaw.length; j++) {
        const fc = validateSafeString(rFindingCodesRaw[j], 128);
        if (fc === null) {
          findings.push({
            code: InsightLifecycleReasonCode.InvalidSourceEvidence,
            severity: 'error',
            field: `${p}.sourceFindingCodes[${j}]`,
            explanation: 'Finding code must be a valid non-empty string.',
            blocksOperation: true,
          });
          return fail(InsightLifecycleReasonCode.InvalidSourceEvidence);
        }
        validatedFindingCodes.push(fc);
      }
    }

    const rDq = readOwnDataProp(refRaw, 'dataQualityStatus').value;
    const rConf = readOwnDataProp(refRaw, 'evidenceConfidence').value;
    if (
      typeof rDq !== 'string' ||
      !VALID_DATA_QUALITY_STATUSES.has(rDq) ||
      typeof rConf !== 'string' ||
      !VALID_CONFIDENCE_LEVELS.has(rConf)
    ) {
      findings.push({
        code: InsightLifecycleReasonCode.InvalidSourceEvidence,
        severity: 'error',
        field: `${p}.dataQualityStatus`,
        explanation: 'Evidence reference requires valid dataQualityStatus and evidenceConfidence.',
        blocksOperation: true,
      });
      return fail(InsightLifecycleReasonCode.InvalidSourceEvidence);
    }

    const rObsRaw = readOwnDataProp(refRaw, 'observedAt').value;
    const parsedObs = parseStrictIsoTimestamp(rObsRaw, `${p}.observedAt`);
    if (!parsedObs.valid) {
      findings.push({
        code: InsightLifecycleReasonCode.InvalidTimestamp,
        severity: 'error',
        field: `${p}.observedAt`,
        explanation: parsedObs.explanation,
        blocksOperation: true,
      });
      return fail(InsightLifecycleReasonCode.InvalidTimestamp);
    }
    if (evalTime !== null && parsedObs.value.epochMs > evalTime.epochMs + allowedFutureSkewMs) {
      findings.push({
        code: InsightLifecycleReasonCode.FutureDatedTimestamp,
        severity: 'error',
        field: `${p}.observedAt`,
        explanation: `Evidence observedAt (${parsedObs.value.utc}) exceeds evaluationTime (${evalTime.utc}).`,
        blocksOperation: true,
      });
      return fail(InsightLifecycleReasonCode.FutureDatedTimestamp);
    }
    if (parsedObs.value.epochMs > latestObsMs) {
      latestObsMs = parsedObs.value.epochMs;
      latestObsUtc = parsedObs.value.utc;
    }

    const rAlgoRaw = readOwnDataProp(refRaw, 'sourceAlgorithmVersion').value;
    let refAlgo: string | null = null;
    if (rAlgoRaw !== undefined && rAlgoRaw !== null) {
      const ra = validateBatchIdentifierStrict(rAlgoRaw, `${p}.sourceAlgorithmVersion`);
      if (!ra.valid) {
        findings.push({
          code: InsightLifecycleReasonCode.InvalidIdentifier,
          severity: 'error',
          field: `${p}.sourceAlgorithmVersion`,
          explanation: ra.message,
          blocksOperation: true,
        });
        return fail(InsightLifecycleReasonCode.InvalidIdentifier);
      }
      refAlgo = ra.value;
    }

    const rFcBased = readOwnDataProp(refRaw, 'isForecastBased').value;
    const rFcCal = readOwnDataProp(refRaw, 'isForecastCalibrated').value;
    if (rFcCal !== undefined && rFcCal !== false) {
      findings.push({
        code: InsightLifecycleReasonCode.InvalidSourceEvidence,
        severity: 'critical',
        field: `${p}.isForecastCalibrated`,
        explanation: 'Forecast calibration flag must be false.',
        blocksOperation: true,
      });
      return fail(InsightLifecycleReasonCode.InvalidSourceEvidence);
    }

    normalizedRefs.push({
      sourceDomain: rDomain as InsightSourceDomain,
      sourceAssessmentId: rAssId.value,
      sourceSchemaVersion: rSchema.value,
      sourceAlgorithmVersion: refAlgo,
      tenantId: trustedTenantId,
      productId: refProductId,
      warehouseId: refWarehouseId,
      batchId: refBatchId,
      sourceFindingCodes: uniqueSortedStrings(validatedFindingCodes),
      sourceRefIds: uniqueSortedStrings(validatedSrcRefs),
      dataQualityStatus: rDq as RecommendationDataQualityStatus,
      evidenceConfidence: rConf as RecommendationEvidenceConfidence,
      isForecastBased: rFcBased === true,
      isForecastCalibrated: false,
      observedAtUtc: parsedObs.value.utc,
    });
  }

  normalizedRefs.sort((a, b) =>
    compareStringsOrdinal(
      encodeCanonicalTuple([a.sourceDomain, a.sourceAssessmentId, a.observedAtUtc, a.sourceRefIds.join(',')]),
      encodeCanonicalTuple([b.sourceDomain, b.sourceAssessmentId, b.observedAtUtc, b.sourceRefIds.join(',')]),
    ),
  );

  const scope: InsightScope = {
    tenantId: trustedTenantId,
    productId,
    warehouseId,
    batchIds,
    logicalIssueKey,
  };

  const { canonicalIdentityKey, insightId } = computeCanonicalIdentity({
    tenantId: trustedTenantId,
    category,
    sourceDomain,
    actionType: actionTypeRes.value,
    productId,
    warehouseId,
    batchIds,
    logicalIssueKey,
  });

  const title = validateOptionalSafeString(
    readOwnDataProp(rawSource, 'title').value,
    'source.title',
    MAX_SAFE_STRING_LEN,
    findings,
  );
  const rationale = validateOptionalSafeString(
    readOwnDataProp(rawSource, 'rationale').value,
    'source.rationale',
    MAX_REASON_LEN,
    findings,
  );
  if (findings.some((f) => f.blocksOperation)) {
    return fail(findings[findings.length - 1]?.code ?? InsightLifecycleReasonCode.InvalidReasonOrNote);
  }

  const evidenceFingerprint = computeEvidenceFingerprint(normalizedRefs);
  return {
    ok: true,
    reasonCode: InsightLifecycleReasonCode.Created,
    scope,
    canonicalIdentityKey,
    insightId,
    metadata: {
      sourceDomain,
      sourceAssessmentId: assessmentIdRes.value,
      sourceSchemaVersion: schemaVersionRes.value,
      sourceAlgorithmVersion,
      actionType: actionTypeRes.value,
      category,
      severity: severityRaw as RecommendationSeverity,
      priority,
      dataQualityStatus: dqRaw as RecommendationDataQualityStatus,
      evidenceConfidence: confRaw as RecommendationEvidenceConfidence,
      isForecastBased: isForecastBasedRaw === true,
      isForecastCalibrated: false,
      evidenceRefs: normalizedRefs,
      evidenceFingerprint,
      latestObservedAtUtc: latestObsUtc,
    },
    title,
    rationale,
  };
}

function validateExistingRecordBasic(
  raw: unknown,
  trustedTenantId: TenantId,
  findings: InsightLifecycleFinding[],
): InsightLifecycleRecord | null {
  if (!isPlainObjectSafe(raw)) {
    findings.push({
      code: InsightLifecycleReasonCode.MalformedInput,
      severity: 'error',
      field: 'record',
      explanation: 'Insight lifecycle record must be a plain object.',
      blocksOperation: true,
    });
    return null;
  }
  const schemaVersion = readOwnDataProp(raw, 'schemaVersion').value;
  if (schemaVersion !== INSIGHT_LIFECYCLE_SCHEMA_VERSION) {
    findings.push({
      code: InsightLifecycleReasonCode.MalformedInput,
      severity: 'error',
      field: 'record.schemaVersion',
      explanation: `Expected schemaVersion "${INSIGHT_LIFECYCLE_SCHEMA_VERSION}".`,
      blocksOperation: true,
    });
    return null;
  }
  const recordTenant = readOwnDataProp(raw, 'tenantId').value;
  if (recordTenant !== trustedTenantId) {
    findings.push({
      code: InsightLifecycleReasonCode.CrossTenantScope,
      severity: 'critical',
      field: 'record.tenantId',
      explanation: 'Record tenantId does not match trustedTenantContext.tenantId.',
      blocksOperation: true,
    });
    return null;
  }
  const state = readOwnDataProp(raw, 'state').value;
  const validStates = new Set<string>(Object.values(InsightLifecycleState));
  if (typeof state !== 'string' || !validStates.has(state)) {
    findings.push({
      code: InsightLifecycleReasonCode.MalformedInput,
      severity: 'error',
      field: 'record.state',
      explanation: 'Record state is not a valid InsightLifecycleState.',
      blocksOperation: true,
    });
    return null;
  }
  const version = readOwnDataProp(raw, 'lifecycleVersion').value;
  if (!isPositiveSafeInt(version)) {
    findings.push({
      code: InsightLifecycleReasonCode.MalformedInput,
      severity: 'error',
      field: 'record.lifecycleVersion',
      explanation: 'Record lifecycleVersion must be a positive safe integer.',
      blocksOperation: true,
    });
    return null;
  }
  const history = readOwnDataProp(raw, 'history').value;
  if (!Array.isArray(history)) {
    findings.push({
      code: InsightLifecycleReasonCode.MalformedInput,
      severity: 'error',
      field: 'record.history',
      explanation: 'Record history must be an array.',
      blocksOperation: true,
    });
    return null;
  }
  return raw as unknown as InsightLifecycleRecord;
}

// ---------------------------------------------------------------------------
// Public Adapter: P3.8.8 InventoryRecommendation → InsightSourceInput
// ---------------------------------------------------------------------------

/**
 * Pure read-only mapper from a P3.8.8 `InventoryRecommendation` to `InsightSourceInput`.
 * Does NOT copy mutable `title`/`rationale` into identity fields and NEVER escalates
 * forecast calibration or execution authority.
 */
export function deriveInsightSourceFromRecommendation(
  rec: InventoryRecommendation,
  sourceAssessmentId: string,
): InsightSourceInput | null {
  if (!isPlainObjectSafe(rec) || !Array.isArray(rec.evidence) || rec.evidence.length === 0) {
    return null;
  }
  const evidenceRefs: InsightEvidenceReferenceInput[] = [];
  for (let i = 0; i < rec.evidence.length; i++) {
    const e: RecommendationEvidence = rec.evidence[i];
    if (!e || typeof e.observedAtUtc !== 'string' || e.observedAtUtc.length === 0) {
      return null;
    }
    evidenceRefs.push({
      sourceDomain: e.sourceDomain,
      sourceAssessmentId: e.sourceAssessmentId,
      sourceSchemaVersion: e.sourceSchemaVersion,
      sourceAlgorithmVersion: e.sourceAlgorithmVersion,
      tenantId: e.tenantId,
      productId: e.productId,
      warehouseId: e.warehouseId,
      batchId: e.batchId,
      sourceFindingCodes: [...e.sourceFindingCodes],
      sourceRefIds: [...e.sourceRefIds],
      dataQualityStatus: rec.dataQualityStatus,
      evidenceConfidence: rec.confidence,
      isForecastBased: e.isForecastBased,
      isForecastCalibrated: false,
      observedAt: e.observedAtUtc,
    });
  }
  return {
    sourceDomain: 'p388_recommendation',
    sourceAssessmentId,
    sourceSchemaVersion: RECOMMENDATION_ENGINE_SCHEMA_VERSION,
    sourceAlgorithmVersion: RECOMMENDATION_ENGINE_ALGORITHM_VERSION,
    actionType: rec.actionType,
    category: 'recommendation',
    tenantId: rec.tenantId,
    productId: rec.productId,
    warehouseId: rec.warehouseId,
    batchIds: [...rec.batchIds],
    logicalIssueKey: rec.recommendationId,
    severity: rec.severity,
    priority: rec.priority,
    dataQualityStatus: rec.dataQualityStatus,
    evidenceConfidence: rec.confidence,
    isForecastBased: rec.isForecastBased,
    isForecastCalibrated: false,
    evidenceRefs,
    title: rec.title,
    rationale: rec.rationale,
  };
}

// ---------------------------------------------------------------------------
// Public Pure Engine Functions
// ---------------------------------------------------------------------------

/**
 * Deterministically derive logical insight identity (`insightId` + `canonicalIdentityKey`).
 * Never uses mutable descriptive text (`title`/`rationale`) as identity basis.
 * Fails closed with `IDENTITY_INSUFFICIENT` if verified tenant or object scope is absent.
 */
export function deriveInsightIdentity(
  source: unknown,
  options: {
    readonly trustedTenantContext?: TenantContext | null;
    readonly warehouseAccessGrant?: WarehouseAccessGrant | null;
    readonly evaluationTime?: string | null;
    readonly allowedFutureSkewMs?: number;
  } = {},
): InsightIdentityResult {
  const findings: InsightLifecycleFinding[] = [];
  const limits = getSafeLimits(options);
  if (!isPlainObjectSafe(options) || !scanObjectSafety(source, 'source', limits, findings)) {
    return deepFreeze({
      ok: false,
      reasonCode: findings[0]?.code ?? InsightLifecycleReasonCode.MalformedInput,
      insightId: null,
      canonicalIdentityKey: null,
      scope: null,
      findings: capFindings(findings),
    });
  }
  const optObj = options as Record<string, unknown>;
  if (!scanObjectSafety(optObj, 'options', limits, findings)) {
    return deepFreeze({
      ok: false,
      reasonCode: findings[0]?.code ?? InsightLifecycleReasonCode.MalformedInput,
      insightId: null,
      canonicalIdentityKey: null,
      scope: null,
      findings: capFindings(findings),
    });
  }
  const trustedTenantId = validateTrustedTenant(optObj, findings);
  if (!trustedTenantId) {
    return deepFreeze({
      ok: false,
      reasonCode: findings[0]?.code ?? InsightLifecycleReasonCode.UntrustedTenantContext,
      insightId: null,
      canonicalIdentityKey: null,
      scope: null,
      findings: capFindings(findings),
    });
  }
  let evalTime: NormalizedTimestamp | null = null;
  const evalRaw = readOwnDataProp(optObj, 'evaluationTime').value;
  if (evalRaw !== undefined && evalRaw !== null) {
    const parsed = parseStrictIsoTimestamp(evalRaw, 'options.evaluationTime');
    if (!parsed.valid) {
      findings.push({
        code: InsightLifecycleReasonCode.InvalidTimestamp,
        severity: 'error',
        field: 'options.evaluationTime',
        explanation: parsed.explanation,
        blocksOperation: true,
      });
      return deepFreeze({
        ok: false,
        reasonCode: InsightLifecycleReasonCode.InvalidTimestamp,
        insightId: null,
        canonicalIdentityKey: null,
        scope: null,
        findings: capFindings(findings),
      });
    }
    evalTime = parsed.value;
  }
  const skewRaw = readOwnDataProp(optObj, 'allowedFutureSkewMs').value;
  const skew = isNonNegativeSafeInt(skewRaw) ? skewRaw : 0;

  const validated = validateAndNormalizeSourceInput(
    source,
    trustedTenantId,
    optObj,
    evalTime,
    skew,
    findings,
  );
  if (!validated.ok) {
    return deepFreeze({
      ok: false,
      reasonCode: validated.reasonCode,
      insightId: null,
      canonicalIdentityKey: null,
      scope: null,
      findings: capFindings(findings),
    });
  }
  return deepFreeze({
    ok: true,
    reasonCode: InsightLifecycleReasonCode.Created,
    insightId: validated.insightId,
    canonicalIdentityKey: validated.canonicalIdentityKey,
    scope: validated.scope,
    findings: capFindings(findings),
  });
}

/**
 * Create the initial immutable `ACTIVE` `InsightLifecycleRecord` (version 1).
 * Never claims durable persistence or uniqueness across concurrent callers.
 */
export function createInitialInsightRecord(
  source: unknown,
  options: InsightCreationOptions = {},
): InsightCreationResult {
  const findings: InsightLifecycleFinding[] = [];
  const fail = (
    reasonCode: InsightLifecycleReasonCode,
    outcome: InsightTransitionOutcome = 'REJECTED',
  ): InsightCreationResult =>
    deepFreeze({
      ok: false,
      outcome,
      reasonCode,
      record: null,
      event: null,
      findings: capFindings(findings),
      nonClaims: INSIGHT_LIFECYCLE_NON_CLAIMS,
    });

  const limits = getSafeLimits(options);
  if (!isPlainObjectSafe(options)) {
    findings.push({
      code: InsightLifecycleReasonCode.MalformedInput,
      severity: 'error',
      field: 'options',
      explanation: 'Options must be a plain object.',
      blocksOperation: true,
    });
    return fail(InsightLifecycleReasonCode.MalformedInput);
  }
  const optObj = options as Record<string, unknown>;
  if (!scanObjectSafety(source, 'source', limits, findings)) {
    return fail(findings[0]?.code ?? InsightLifecycleReasonCode.UnsafeObjectStructure);
  }
  if (!scanObjectSafety(optObj, 'options', limits, findings)) {
    return fail(findings[0]?.code ?? InsightLifecycleReasonCode.UnsafeObjectStructure);
  }

  const trustedTenantId = validateTrustedTenant(optObj, findings);
  if (!trustedTenantId) {
    return fail(findings[0]?.code ?? InsightLifecycleReasonCode.UntrustedTenantContext);
  }

  const eventTimeRes = parseStrictIsoTimestamp(
    readOwnDataProp(optObj, 'eventTime').value,
    'options.eventTime',
  );
  if (!eventTimeRes.valid) {
    findings.push({
      code:
        readOwnDataProp(optObj, 'eventTime').value === undefined ||
        readOwnDataProp(optObj, 'eventTime').value === null
          ? InsightLifecycleReasonCode.MissingTimestamp
          : InsightLifecycleReasonCode.InvalidTimestamp,
      severity: 'error',
      field: 'options.eventTime',
      explanation: eventTimeRes.explanation,
      blocksOperation: true,
    });
    return fail(findings[findings.length - 1].code);
  }

  const evalTimeRaw = readOwnDataProp(optObj, 'evaluationTime').value;
  const evalTimeRes = parseStrictIsoTimestamp(evalTimeRaw, 'options.evaluationTime');
  if (!evalTimeRes.valid) {
    findings.push({
      code:
        evalTimeRaw === undefined || evalTimeRaw === null
          ? InsightLifecycleReasonCode.MissingTimestamp
          : InsightLifecycleReasonCode.InvalidTimestamp,
      severity: 'error',
      field: 'options.evaluationTime',
      explanation: evalTimeRes.explanation,
      blocksOperation: true,
    });
    return fail(findings[findings.length - 1].code);
  }

  const skewRaw = readOwnDataProp(optObj, 'allowedFutureSkewMs').value;
  const skew = isNonNegativeSafeInt(skewRaw) ? skewRaw : 0;
  if (eventTimeRes.value.epochMs > evalTimeRes.value.epochMs + skew) {
    findings.push({
      code: InsightLifecycleReasonCode.FutureDatedTimestamp,
      severity: 'error',
      field: 'options.eventTime',
      explanation: `eventTime (${eventTimeRes.value.utc}) exceeds evaluationTime (${evalTimeRes.value.utc}).`,
      blocksOperation: true,
    });
    return fail(InsightLifecycleReasonCode.FutureDatedTimestamp);
  }

  const policyCheck = validateExpirationPolicy(
    readOwnDataProp(optObj, 'expirationPolicy').value,
    findings,
  );
  if (policyCheck.status === 'INVALID') {
    return fail(InsightLifecycleReasonCode.InvalidExpirationPolicy);
  }
  const policy = policyCheck.status === 'VALID' ? policyCheck.policy : null;

  const validated = validateAndNormalizeSourceInput(
    source,
    trustedTenantId,
    optObj,
    evalTimeRes.value,
    skew,
    findings,
  );
  if (!validated.ok || !validated.scope || !validated.metadata || !validated.insightId || !validated.canonicalIdentityKey) {
    return fail(validated.reasonCode);
  }

  // Optional authorization check if caller supplied authorizationContext
  let actor: InsightActorRef | null = null;
  if (readOwnDataProp(optObj, 'authorizationContext').value !== undefined &&
      readOwnDataProp(optObj, 'authorizationContext').value !== null) {
    const authRes = validateAuthorizationForTransition(
      optObj,
      trustedTenantId,
      'VERIFIED_NON_AI_ACTOR_WITH_AUTH_CONTEXT',
      findings,
    );
    if (!authRes.ok) {
      return fail(authRes.reasonCode);
    }
    actor = authRes.actor;
  }

  // Optional explicit supersession linkage
  let supersedesInsightId: string | null = null;
  const supersedesRaw = readOwnDataProp(optObj, 'supersedesInsightId').value;
  if (supersedesRaw !== undefined && supersedesRaw !== null) {
    const sRes = validateBatchIdentifierStrict(supersedesRaw, 'options.supersedesInsightId');
    if (!sRes.valid) {
      findings.push({
        code: InsightLifecycleReasonCode.InvalidSupersessionTarget,
        severity: 'error',
        field: 'options.supersedesInsightId',
        explanation: sRes.message,
        blocksOperation: true,
      });
      return fail(InsightLifecycleReasonCode.InvalidSupersessionTarget);
    }
    if (sRes.value === validated.insightId) {
      findings.push({
        code: InsightLifecycleReasonCode.InvalidSupersessionTarget,
        severity: 'error',
        field: 'options.supersedesInsightId',
        explanation: 'An insight cannot supersede itself.',
        blocksOperation: true,
      });
      return fail(InsightLifecycleReasonCode.InvalidSupersessionTarget);
    }
    supersedesInsightId = sRes.value;
  }

  // Optional explicit reissue from a terminal record (requires explicit policy opt-in)
  let reissuedFromInsightId: string | null = null;
  const reissueRaw = readOwnDataProp(optObj, 'reissuedFromRecord').value;
  if (reissueRaw !== undefined && reissueRaw !== null) {
    const prior = validateExistingRecordBasic(reissueRaw, trustedTenantId, findings);
    if (!prior) {
      return fail(findings[findings.length - 1]?.code ?? InsightLifecycleReasonCode.MalformedInput);
    }
    if (!TERMINAL_LIFECYCLE_STATES.has(prior.state)) {
      findings.push({
        code: InsightLifecycleReasonCode.InvalidTransition,
        severity: 'error',
        field: 'options.reissuedFromRecord.state',
        explanation: 'Explicit reissue is only allowed from a terminal lifecycle state.',
        blocksOperation: true,
      });
      return fail(InsightLifecycleReasonCode.InvalidTransition);
    }
    if (!policy || policy.allowExplicitReissueFromTerminal !== true) {
      findings.push({
        code: InsightLifecycleReasonCode.TerminalStateImmutable,
        severity: 'error',
        field: 'options.expirationPolicy.allowExplicitReissueFromTerminal',
        explanation: 'Reissuing from a terminal insight requires explicit policy.allowExplicitReissueFromTerminal = true.',
        blocksOperation: true,
      });
      return fail(InsightLifecycleReasonCode.TerminalStateImmutable);
    }
    reissuedFromInsightId = prior.insightId;
  }

  const idemRaw = readOwnDataProp(optObj, 'idempotencyKey').value;
  let idempotencyKey: string;
  if (idemRaw === undefined || idemRaw === null) {
    idempotencyKey = deterministicDigest128Hex(
      'ik',
      encodeCanonicalTuple([
        trustedTenantId,
        validated.insightId,
        InsightTransitionAction.Create,
        validated.metadata.evidenceFingerprint,
        eventTimeRes.value.utc,
      ]),
    );
  } else {
    const ikRes = validateSafeString(idemRaw, MAX_SAFE_STRING_LEN);
    if (ikRes === null) {
      findings.push({
        code: InsightLifecycleReasonCode.InvalidIdentifier,
        severity: 'error',
        field: 'options.idempotencyKey',
        explanation: 'idempotencyKey must be a non-empty trimmed string without control characters.',
        blocksOperation: true,
      });
      return fail(InsightLifecycleReasonCode.InvalidIdentifier);
    }
    idempotencyKey = ikRes;
  }

  const latestObsParsed = parseStrictIsoTimestamp(validated.metadata.latestObservedAtUtc, 'latestObservedAtUtc');
  let expiresAtUtc: string | null = null;
  let expiryPolicyRef: InsightLifecycleRecord['expiryPolicyRef'] = null;
  if (policy && policy.maxValidityDurationMs !== null && latestObsParsed.valid) {
    const exp = computeExpiresAtUtc(
      eventTimeRes.value.epochMs,
      latestObsParsed.value.epochMs,
      policy,
    );
    if (exp.utc !== null) {
      expiresAtUtc = exp.utc;
      expiryPolicyRef = {
        policyId: policy.policyId,
        policyVersion: policy.policyVersion,
        maxValidityDurationMs: policy.maxValidityDurationMs,
        validityBasis: policy.validityBasis,
      };
    }
  }

  const eventFingerprint = computeEventFingerprint({
    tenantId: trustedTenantId,
    insightId: validated.insightId,
    action: InsightTransitionAction.Create,
    fromState: null,
    toState: InsightLifecycleState.Active,
    expectedVersion: 0,
    eventTimeUtc: eventTimeRes.value.utc,
    actorId: actor?.actorId ?? null,
    evidenceFingerprint: validated.metadata.evidenceFingerprint,
    reason: null,
    supersededByInsightId: null,
    supersedesInsightId,
    reissuedFromInsightId,
  });

  const eventId = computeDeterministicEventId(
    trustedTenantId,
    validated.insightId,
    idempotencyKey,
    eventFingerprint,
  );

  const sourceRefIds = uniqueSortedStrings(
    validated.metadata.evidenceRefs.flatMap((e) => e.sourceRefIds),
  );

  const event: InsightLifecycleEvent = {
    schemaVersion: INSIGHT_LIFECYCLE_SCHEMA_VERSION,
    eventId,
    idempotencyKey,
    eventFingerprint,
    insightId: validated.insightId,
    tenantId: trustedTenantId,
    action: InsightTransitionAction.Create,
    fromState: null,
    toState: InsightLifecycleState.Active,
    expectedVersion: 0,
    resultingVersion: 1,
    eventTimeUtc: eventTimeRes.value.utc,
    evaluationTimeUtc: evalTimeRes.value.utc,
    actor,
    reason: null,
    evidenceFingerprint: validated.metadata.evidenceFingerprint,
    evidenceSourceRefIds: sourceRefIds,
    supersededByInsightId: null,
    supersedesInsightId,
    reissuedFromInsightId,
    policyRef: policy
      ? { policyId: policy.policyId, policyVersion: policy.policyVersion }
      : null,
  };

  const record: InsightLifecycleRecord = {
    schemaVersion: INSIGHT_LIFECYCLE_SCHEMA_VERSION,
    algorithmVersion: INSIGHT_LIFECYCLE_ALGORITHM_VERSION,
    insightId: validated.insightId,
    canonicalIdentityKey: validated.canonicalIdentityKey,
    tenantId: trustedTenantId,
    tenantIdentitySource: 'auth_token',
    scope: validated.scope,
    state: InsightLifecycleState.Active,
    lifecycleVersion: 1,
    createdAtUtc: eventTimeRes.value.utc,
    lastTransitionAtUtc: eventTimeRes.value.utc,
    acknowledgedAtUtc: null,
    resolvedAtUtc: null,
    dismissedAtUtc: null,
    expiredAtUtc: null,
    supersededAtUtc: null,
    expiresAtUtc,
    expiryPolicyRef,
    supersededByInsightId: null,
    supersedesInsightId,
    reissuedFromInsightId,
    initialSource: validated.metadata,
    latestSource: validated.metadata,
    history: [event],
    descriptiveSnapshot: {
      title: validated.title,
      rationale: validated.rationale,
    },
    nonClaims: INSIGHT_LIFECYCLE_NON_CLAIMS,
  };

  return deepFreeze({
    ok: true,
    outcome: 'ACCEPTED',
    reasonCode: InsightLifecycleReasonCode.Created,
    record,
    event,
    findings: capFindings(findings),
    nonClaims: INSIGHT_LIFECYCLE_NON_CLAIMS,
  });
}

/**
 * Pure deduplication, refresh, material-change, and supersession classifier.
 * Never merges insights across tenants or incompatible business-object scopes.
 */
export function classifyInsightEvidenceUpdate(
  existingRecord: unknown,
  incomingSource: unknown,
  options: InsightEvidenceUpdateOptions = {},
): InsightEvidenceUpdateClassification {
  const findings: InsightLifecycleFinding[] = [];
  const makeResult = (
    decision: InsightEvidenceUpdateDecision,
    reasonCode: InsightLifecycleReasonCode,
    extra: Partial<{
      existingInsightId: string | null;
      candidateInsightId: string | null;
      existingEvidenceFingerprint: string | null;
      incomingEvidenceFingerprint: string | null;
      materialChangeReasons: readonly string[];
    }> = {},
  ): InsightEvidenceUpdateClassification =>
    deepFreeze({
      decision,
      reasonCode,
      existingInsightId: extra.existingInsightId ?? null,
      candidateInsightId: extra.candidateInsightId ?? null,
      existingEvidenceFingerprint: extra.existingEvidenceFingerprint ?? null,
      incomingEvidenceFingerprint: extra.incomingEvidenceFingerprint ?? null,
      materialChangeReasons: extra.materialChangeReasons ?? [],
      findings: capFindings(findings),
      nonClaims: INSIGHT_LIFECYCLE_NON_CLAIMS,
    });

  const limits = getSafeLimits(options);
  if (!isPlainObjectSafe(options)) {
    findings.push({
      code: InsightLifecycleReasonCode.MalformedInput,
      severity: 'error',
      field: 'options',
      explanation: 'Options must be a plain object.',
      blocksOperation: true,
    });
    return makeResult('INVALID_INPUT_REJECTED', InsightLifecycleReasonCode.MalformedInput);
  }
  const optObj = options as Record<string, unknown>;
  if (
    !scanObjectSafety(existingRecord, 'existingRecord', limits, findings) ||
    !scanObjectSafety(incomingSource, 'incomingSource', limits, findings) ||
    !scanObjectSafety(optObj, 'options', limits, findings)
  ) {
    return makeResult('INVALID_INPUT_REJECTED', findings[0]?.code ?? InsightLifecycleReasonCode.UnsafeObjectStructure);
  }

  const trustedTenantId = validateTrustedTenant(optObj, findings);
  if (!trustedTenantId) {
    return makeResult('CROSS_TENANT_REJECTED', findings[0]?.code ?? InsightLifecycleReasonCode.UntrustedTenantContext);
  }

  const existing = validateExistingRecordBasic(existingRecord, trustedTenantId, findings);
  if (!existing) {
    const code = findings[findings.length - 1]?.code ?? InsightLifecycleReasonCode.MalformedInput;
    return makeResult(
      code === InsightLifecycleReasonCode.CrossTenantScope ? 'CROSS_TENANT_REJECTED' : 'INVALID_INPUT_REJECTED',
      code,
    );
  }

  let evalTime: NormalizedTimestamp | null = null;
  const evalRaw = readOwnDataProp(optObj, 'evaluationTime').value;
  if (evalRaw !== undefined && evalRaw !== null) {
    const parsed = parseStrictIsoTimestamp(evalRaw, 'options.evaluationTime');
    if (!parsed.valid) {
      findings.push({
        code: InsightLifecycleReasonCode.InvalidTimestamp,
        severity: 'error',
        field: 'options.evaluationTime',
        explanation: parsed.explanation,
        blocksOperation: true,
      });
      return makeResult('INVALID_INPUT_REJECTED', InsightLifecycleReasonCode.InvalidTimestamp, {
        existingInsightId: existing.insightId,
      });
    }
    evalTime = parsed.value;
  }
  const skewRaw = readOwnDataProp(optObj, 'allowedFutureSkewMs').value;
  const skew = isNonNegativeSafeInt(skewRaw) ? skewRaw : 0;

  const policyCheck = validateExpirationPolicy(
    readOwnDataProp(optObj, 'expirationPolicy').value,
    findings,
  );
  if (policyCheck.status === 'INVALID') {
    return makeResult('INVALID_INPUT_REJECTED', InsightLifecycleReasonCode.InvalidExpirationPolicy, {
      existingInsightId: existing.insightId,
    });
  }
  const policy = policyCheck.status === 'VALID' ? policyCheck.policy : null;

  const incoming = validateAndNormalizeSourceInput(
    incomingSource,
    trustedTenantId,
    optObj,
    evalTime,
    skew,
    findings,
  );
  if (!incoming.ok || !incoming.scope || !incoming.metadata || !incoming.insightId || !incoming.canonicalIdentityKey) {
    const decision: InsightEvidenceUpdateDecision =
      incoming.reasonCode === InsightLifecycleReasonCode.CrossTenantScope
        ? 'CROSS_TENANT_REJECTED'
        : incoming.reasonCode === InsightLifecycleReasonCode.ScopeMismatch
          ? 'SCOPE_MISMATCH_REJECTED'
          : 'INVALID_INPUT_REJECTED';
    return makeResult(decision, incoming.reasonCode, {
      existingInsightId: existing.insightId,
    });
  }

  // Collision check: same digest with different canonical key must conflict, never merge!
  if (
    incoming.insightId === existing.insightId &&
    incoming.canonicalIdentityKey !== existing.canonicalIdentityKey
  ) {
    findings.push({
      code: InsightLifecycleReasonCode.IdentityCollisionConflict,
      severity: 'critical',
      field: 'canonicalIdentityKey',
      explanation: 'Hash collision detected between distinct canonical identity keys.',
      blocksOperation: true,
    });
    return makeResult('INVALID_INPUT_REJECTED', InsightLifecycleReasonCode.IdentityCollisionConflict, {
      existingInsightId: existing.insightId,
      candidateInsightId: incoming.insightId,
    });
  }

  // Distinct logical insight (different action/category/domain/object scope)
  if (incoming.insightId !== existing.insightId) {
    return makeResult('DISTINCT_INSIGHT', InsightLifecycleReasonCode.DistinctInsight, {
      existingInsightId: existing.insightId,
      candidateInsightId: incoming.insightId,
      existingEvidenceFingerprint: existing.latestSource.evidenceFingerprint,
      incomingEvidenceFingerprint: incoming.metadata.evidenceFingerprint,
    });
  }

  // Identical evidence fingerprint -> duplicate (never create duplicate insight)
  if (incoming.metadata.evidenceFingerprint === existing.latestSource.evidenceFingerprint) {
    return makeResult(
      'NO_CHANGE_DUPLICATE',
      InsightLifecycleReasonCode.DuplicateEvidenceNoChange,
      {
        existingInsightId: existing.insightId,
        candidateInsightId: incoming.insightId,
        existingEvidenceFingerprint: existing.latestSource.evidenceFingerprint,
        incomingEvidenceFingerprint: incoming.metadata.evidenceFingerprint,
      },
    );
  }

  const prevObs = parseStrictIsoTimestamp(existing.latestSource.latestObservedAtUtc, 'existing.latestObservedAtUtc');
  const nextObs = parseStrictIsoTimestamp(incoming.metadata.latestObservedAtUtc, 'incoming.latestObservedAtUtc');
  if (prevObs.valid && nextObs.valid && nextObs.value.epochMs < prevObs.value.epochMs) {
    findings.push({
      code: InsightLifecycleReasonCode.StaleEvidenceRejected,
      severity: 'warning',
      field: 'incomingSource.evidenceRefs.observedAt',
      explanation: `Incoming evidence (${nextObs.value.utc}) is older than latest recorded evidence (${prevObs.value.utc}).`,
      blocksOperation: true,
    });
    return makeResult('STALE_EVIDENCE_REJECTED', InsightLifecycleReasonCode.StaleEvidenceRejected, {
      existingInsightId: existing.insightId,
      candidateInsightId: incoming.insightId,
      existingEvidenceFingerprint: existing.latestSource.evidenceFingerprint,
      incomingEvidenceFingerprint: incoming.metadata.evidenceFingerprint,
    });
  }

  const materialChangeReasons: string[] = [];
  if (incoming.metadata.severity !== existing.latestSource.severity) {
    materialChangeReasons.push(
      `severity changed from ${existing.latestSource.severity} to ${incoming.metadata.severity}`,
    );
  }
  if (incoming.metadata.priority !== existing.latestSource.priority) {
    materialChangeReasons.push(
      `priority changed from ${String(existing.latestSource.priority)} to ${String(incoming.metadata.priority)}`,
    );
  }
  if (incoming.metadata.sourceSchemaVersion !== existing.latestSource.sourceSchemaVersion) {
    materialChangeReasons.push(
      `sourceSchemaVersion changed from ${existing.latestSource.sourceSchemaVersion} to ${incoming.metadata.sourceSchemaVersion}`,
    );
  }
  if (incoming.metadata.sourceAlgorithmVersion !== existing.latestSource.sourceAlgorithmVersion) {
    materialChangeReasons.push(
      `sourceAlgorithmVersion changed from ${String(existing.latestSource.sourceAlgorithmVersion)} to ${String(incoming.metadata.sourceAlgorithmVersion)}`,
    );
  }
  if (incoming.metadata.dataQualityStatus !== existing.latestSource.dataQualityStatus) {
    materialChangeReasons.push(
      `dataQualityStatus changed from ${existing.latestSource.dataQualityStatus} to ${incoming.metadata.dataQualityStatus}`,
    );
  }
  if (incoming.metadata.isForecastBased !== existing.latestSource.isForecastBased) {
    materialChangeReasons.push(
      `isForecastBased changed from ${String(existing.latestSource.isForecastBased)} to ${String(incoming.metadata.isForecastBased)}`,
    );
  }

  if (
    materialChangeReasons.length > 0 &&
    policy?.supersedeOnMaterialChange === true
  ) {
    return makeResult(
      'MATERIAL_CHANGE_SUPERSEDE_RECOMMENDED',
      InsightLifecycleReasonCode.MaterialChangeSupersedeRecommended,
      {
        existingInsightId: existing.insightId,
        candidateInsightId: incoming.insightId,
        existingEvidenceFingerprint: existing.latestSource.evidenceFingerprint,
        incomingEvidenceFingerprint: incoming.metadata.evidenceFingerprint,
        materialChangeReasons,
      },
    );
  }

  return makeResult('REFRESH_ALLOWED', InsightLifecycleReasonCode.RefreshAllowed, {
    existingInsightId: existing.insightId,
    candidateInsightId: incoming.insightId,
    existingEvidenceFingerprint: existing.latestSource.evidenceFingerprint,
    incomingEvidenceFingerprint: incoming.metadata.evidenceFingerprint,
    materialChangeReasons,
  });
}

/**
 * Pure read-only expiration evaluator using explicit `evaluationTime` and `policy`.
 * Exact boundary: `evaluationTime >= expiresAt` => EXPIRED_ELIGIBLE.
 * Missing policy => UNCONFIGURED_POLICY. Missing evidence NEVER implies expiration.
 */
export function evaluateInsightExpiration(
  recordInput: unknown,
  policyInput: unknown,
  options: InsightExpirationEvaluationOptions = {},
): InsightExpirationEvaluationResult {
  const findings: InsightLifecycleFinding[] = [];
  const makeOut = (
    status: InsightExpirationCheckStatus,
    reasonCode: InsightLifecycleReasonCode,
    extra: Partial<{
      insightId: string | null;
      state: InsightLifecycleState | null;
      evaluationTimeUtc: string | null;
      expiresAtUtc: string | null;
      remainingMs: number | null;
    }> = {},
  ): InsightExpirationEvaluationResult =>
    deepFreeze({
      status,
      reasonCode,
      insightId: extra.insightId ?? null,
      state: extra.state ?? null,
      evaluationTimeUtc: extra.evaluationTimeUtc ?? null,
      expiresAtUtc: extra.expiresAtUtc ?? null,
      remainingMs: extra.remainingMs ?? null,
      findings: capFindings(findings),
      nonClaims: INSIGHT_LIFECYCLE_NON_CLAIMS,
    });

  const limits = getSafeLimits(options);
  if (
    !isPlainObjectSafe(options) ||
    !scanObjectSafety(recordInput, 'record', limits, findings) ||
    !scanObjectSafety(policyInput, 'policy', limits, findings) ||
    !scanObjectSafety(options, 'options', limits, findings)
  ) {
    return makeOut('INDETERMINATE', findings[0]?.code ?? InsightLifecycleReasonCode.MalformedInput);
  }

  const optObj = options as Record<string, unknown>;
  const trustedTenantId = validateTrustedTenant(optObj, findings);
  if (!trustedTenantId) {
    return makeOut('INDETERMINATE', findings[0]?.code ?? InsightLifecycleReasonCode.UntrustedTenantContext);
  }

  const record = validateExistingRecordBasic(recordInput, trustedTenantId, findings);
  if (!record) {
    return makeOut('INDETERMINATE', findings[findings.length - 1]?.code ?? InsightLifecycleReasonCode.MalformedInput);
  }

  const evalRaw = readOwnDataProp(optObj, 'evaluationTime').value;
  const evalParsed = parseStrictIsoTimestamp(evalRaw, 'options.evaluationTime');
  if (!evalParsed.valid) {
    const code =
      evalRaw === undefined || evalRaw === null
        ? InsightLifecycleReasonCode.MissingTimestamp
        : InsightLifecycleReasonCode.InvalidTimestamp;
    findings.push({
      code,
      severity: 'error',
      field: 'options.evaluationTime',
      explanation: evalParsed.explanation,
      blocksOperation: true,
    });
    return makeOut('INDETERMINATE', code, {
      insightId: record.insightId,
      state: record.state,
    });
  }

  if (TERMINAL_LIFECYCLE_STATES.has(record.state)) {
    return makeOut('NOT_APPLICABLE_TERMINAL', InsightLifecycleReasonCode.NotApplicableTerminal, {
      insightId: record.insightId,
      state: record.state,
      evaluationTimeUtc: evalParsed.value.utc,
      expiresAtUtc: record.expiresAtUtc,
    });
  }

  const policyCheck = validateExpirationPolicy(policyInput, findings);
  if (policyCheck.status === 'INVALID') {
    return makeOut('INDETERMINATE', InsightLifecycleReasonCode.InvalidExpirationPolicy, {
      insightId: record.insightId,
      state: record.state,
      evaluationTimeUtc: evalParsed.value.utc,
    });
  }
  if (policyCheck.status !== 'VALID' || policyCheck.policy.maxValidityDurationMs === null) {
    return makeOut('UNCONFIGURED_POLICY', InsightLifecycleReasonCode.ExpirationPolicyUnconfigured, {
      insightId: record.insightId,
      state: record.state,
      evaluationTimeUtc: evalParsed.value.utc,
    });
  }

  const createdParsed = parseStrictIsoTimestamp(record.createdAtUtc, 'record.createdAtUtc');
  const evidenceParsed = parseStrictIsoTimestamp(
    record.latestSource?.latestObservedAtUtc,
    'record.latestSource.latestObservedAtUtc',
  );
  const anchorOk =
    policyCheck.policy.validityBasis === 'from_creation' ? createdParsed.valid : evidenceParsed.valid;
  if (!anchorOk) {
    return makeOut('INDETERMINATE', InsightLifecycleReasonCode.ExpirationAnchorMissing, {
      insightId: record.insightId,
      state: record.state,
      evaluationTimeUtc: evalParsed.value.utc,
    });
  }

  const exp = computeExpiresAtUtc(
    createdParsed.valid ? createdParsed.value.epochMs : NaN,
    evidenceParsed.valid ? evidenceParsed.value.epochMs : NaN,
    policyCheck.policy,
  );
  if (exp.utc === null || exp.epochMs === null) {
    return makeOut(
      'UNCONFIGURED_POLICY',
      exp.reason ?? InsightLifecycleReasonCode.ExpirationPolicyUnconfigured,
      {
        insightId: record.insightId,
        state: record.state,
        evaluationTimeUtc: evalParsed.value.utc,
      },
    );
  }

  const remainingMs = exp.epochMs - evalParsed.value.epochMs;
  if (evalParsed.value.epochMs >= exp.epochMs) {
    return makeOut('EXPIRED_ELIGIBLE', InsightLifecycleReasonCode.ExpiredEligible, {
      insightId: record.insightId,
      state: record.state,
      evaluationTimeUtc: evalParsed.value.utc,
      expiresAtUtc: exp.utc,
      remainingMs,
    });
  }

  return makeOut('ACTIVE_NOT_EXPIRED', InsightLifecycleReasonCode.NotYetExpired, {
    insightId: record.insightId,
    state: record.state,
    evaluationTimeUtc: evalParsed.value.utc,
    expiresAtUtc: exp.utc,
    remainingMs,
  });
}

/**
 * Pure, deterministic state-transition evaluator with idempotency replay and
 * expected-state/version conflict detection.
 *
 * NOTE: Does NOT provide durable uniqueness, locking, or multi-caller race
 * protection. Callers must enforce `INSIGHT_LIFECYCLE_PERSISTENCE_REQUIREMENTS`
 * in a real database transaction once persistence is unblocked.
 */
export function evaluateInsightTransition(
  recordInput: unknown,
  requestInput: unknown,
  options: InsightTransitionOptions = {},
): InsightTransitionResult {
  const findings: InsightLifecycleFinding[] = [];
  const finish = (
    ok: boolean,
    outcome: InsightTransitionOutcome,
    reasonCode: InsightLifecycleReasonCode,
    nextRecord: InsightLifecycleRecord | null,
    event: InsightLifecycleEvent | null,
    rbacResult: RbacEvaluationResult | null = null,
  ): InsightTransitionResult =>
    deepFreeze({
      ok,
      outcome,
      reasonCode,
      nextRecord,
      event,
      rbacResult,
      findings: capFindings(findings),
      persistenceRequirements: INSIGHT_LIFECYCLE_PERSISTENCE_REQUIREMENTS,
      nonClaims: INSIGHT_LIFECYCLE_NON_CLAIMS,
    });

  const limits = getSafeLimits(options);
  if (!isPlainObjectSafe(options)) {
    findings.push({
      code: InsightLifecycleReasonCode.MalformedInput,
      severity: 'error',
      field: 'options',
      explanation: 'Options must be a plain object.',
      blocksOperation: true,
    });
    return finish(false, 'REJECTED', InsightLifecycleReasonCode.MalformedInput, null, null);
  }
  const optObj = options as Record<string, unknown>;
  if (
    !scanObjectSafety(recordInput, 'record', limits, findings) ||
    !scanObjectSafety(requestInput, 'request', limits, findings) ||
    !scanObjectSafety(optObj, 'options', limits, findings)
  ) {
    return finish(
      false,
      'REJECTED',
      findings[0]?.code ?? InsightLifecycleReasonCode.UnsafeObjectStructure,
      null,
      null,
    );
  }

  const trustedTenantId = validateTrustedTenant(optObj, findings);
  if (!trustedTenantId) {
    return finish(
      false,
      'REJECTED',
      findings[0]?.code ?? InsightLifecycleReasonCode.UntrustedTenantContext,
      null,
      null,
    );
  }

  const record = validateExistingRecordBasic(recordInput, trustedTenantId, findings);
  if (!record) {
    return finish(
      false,
      'REJECTED',
      findings[findings.length - 1]?.code ?? InsightLifecycleReasonCode.MalformedInput,
      null,
      null,
    );
  }

  // Enforce warehouse access grant (MW-GAP-10) for warehouse-scoped insights
  if (
    !validateWarehouseGrant(
      optObj,
      trustedTenantId,
      record.scope.warehouseId,
      'record.scope.warehouseId',
      findings,
    )
  ) {
    return finish(
      false,
      'REJECTED',
      findings[findings.length - 1]?.code ?? InsightLifecycleReasonCode.UnverifiableWarehouseReference,
      null,
      null,
    );
  }

  if (!isPlainObjectSafe(requestInput)) {
    findings.push({
      code: InsightLifecycleReasonCode.MalformedInput,
      severity: 'error',
      field: 'request',
      explanation: 'Transition request must be a plain object.',
      blocksOperation: true,
    });
    return finish(false, 'REJECTED', InsightLifecycleReasonCode.MalformedInput, null, null);
  }

  const actionRaw = readOwnDataProp(requestInput, 'action').value;
  if (
    typeof actionRaw !== 'string' ||
    !(actionRaw in INSIGHT_TRANSITION_MATRIX)
  ) {
    findings.push({
      code: InsightLifecycleReasonCode.InvalidTransition,
      severity: 'error',
      field: 'request.action',
      explanation: `Unsupported lifecycle transition action "${String(actionRaw)}".`,
      blocksOperation: true,
    });
    return finish(false, 'REJECTED', InsightLifecycleReasonCode.InvalidTransition, null, null);
  }
  const action = actionRaw as Exclude<InsightTransitionAction, InsightTransitionAction.Create>;
  const rule = INSIGHT_TRANSITION_MATRIX[action];

  const idempotencyKey = validateSafeString(
    readOwnDataProp(requestInput, 'idempotencyKey').value,
    MAX_SAFE_STRING_LEN,
  );
  if (idempotencyKey === null) {
    findings.push({
      code: InsightLifecycleReasonCode.InvalidIdentifier,
      severity: 'error',
      field: 'request.idempotencyKey',
      explanation: 'Transition requires a valid non-empty idempotencyKey.',
      blocksOperation: true,
    });
    return finish(false, 'REJECTED', InsightLifecycleReasonCode.InvalidIdentifier, null, null);
  }

  const expectedVersionRaw = readOwnDataProp(requestInput, 'expectedVersion').value;
  const expectedStateRaw = readOwnDataProp(requestInput, 'expectedState').value;
  if (!isPositiveSafeInt(expectedVersionRaw) || typeof expectedStateRaw !== 'string') {
    findings.push({
      code: InsightLifecycleReasonCode.MalformedInput,
      severity: 'error',
      field: 'request.expectedVersion',
      explanation: 'expectedVersion (positive safe integer) and expectedState are required.',
      blocksOperation: true,
    });
    return finish(false, 'REJECTED', InsightLifecycleReasonCode.MalformedInput, null, null);
  }

  const eventTimeRes = parseStrictIsoTimestamp(
    readOwnDataProp(requestInput, 'eventTime').value,
    'request.eventTime',
  );
  if (!eventTimeRes.valid) {
    findings.push({
      code: InsightLifecycleReasonCode.InvalidTimestamp,
      severity: 'error',
      field: 'request.eventTime',
      explanation: eventTimeRes.explanation,
      blocksOperation: true,
    });
    return finish(false, 'REJECTED', InsightLifecycleReasonCode.InvalidTimestamp, null, null);
  }

  const evalTimeRes = parseStrictIsoTimestamp(
    readOwnDataProp(requestInput, 'evaluationTime').value,
    'request.evaluationTime',
  );
  if (!evalTimeRes.valid) {
    findings.push({
      code: InsightLifecycleReasonCode.InvalidTimestamp,
      severity: 'error',
      field: 'request.evaluationTime',
      explanation: evalTimeRes.explanation,
      blocksOperation: true,
    });
    return finish(false, 'REJECTED', InsightLifecycleReasonCode.InvalidTimestamp, null, null);
  }

  const skewRaw = readOwnDataProp(optObj, 'allowedFutureSkewMs').value;
  const skew = isNonNegativeSafeInt(skewRaw) ? skewRaw : 0;
  if (eventTimeRes.value.epochMs > evalTimeRes.value.epochMs + skew) {
    findings.push({
      code: InsightLifecycleReasonCode.FutureDatedTimestamp,
      severity: 'error',
      field: 'request.eventTime',
      explanation: `eventTime (${eventTimeRes.value.utc}) exceeds evaluationTime (${evalTimeRes.value.utc}).`,
      blocksOperation: true,
    });
    return finish(false, 'REJECTED', InsightLifecycleReasonCode.FutureDatedTimestamp, null, null);
  }

  // Validate authorization before checking mutation semantics (except replay check uses tenant-verified known events).
  const authRes = validateAuthorizationForTransition(
    optObj,
    trustedTenantId,
    rule.actorRequirement,
    findings,
  );
  if (!authRes.ok) {
    return finish(false, 'REJECTED', authRes.reasonCode, null, null, authRes.rbacResult);
  }

  const reason = validateOptionalSafeString(
    readOwnDataProp(requestInput, 'reason').value,
    'request.reason',
    MAX_REASON_LEN,
    findings,
  );
  if (findings.some((f) => f.blocksOperation)) {
    return finish(false, 'REJECTED', InsightLifecycleReasonCode.InvalidReasonOrNote, null, null, authRes.rbacResult);
  }

  // Check policy if present
  const policyCheck = validateExpirationPolicy(
    readOwnDataProp(optObj, 'expirationPolicy').value,
    findings,
  );
  if (policyCheck.status === 'INVALID') {
    return finish(false, 'REJECTED', InsightLifecycleReasonCode.InvalidExpirationPolicy, null, null, authRes.rbacResult);
  }
  const policy = policyCheck.status === 'VALID' ? policyCheck.policy : null;

  const targetState =
    rule.targetState === 'SAME_STATE'
      ? (expectedStateRaw as InsightLifecycleState)
      : rule.targetState;

  // Build candidate fingerprint parts for replay / idempotency conflict detection BEFORE version rejection.
  // (A valid retry of an already-applied event still carries its original expectedVersion.)
  const knownEventsRaw = readOwnDataProp(optObj, 'knownEvents').value;
  const knownEvents: InsightLifecycleEvent[] = [...record.history];
  if (Array.isArray(knownEventsRaw)) {
    for (let i = 0; i < knownEventsRaw.length; i++) {
      const ke = knownEventsRaw[i] as InsightLifecycleEvent;
      if (isPlainObjectSafe(ke) && ke.tenantId === trustedTenantId && ke.insightId === record.insightId) {
        knownEvents.push(ke);
      }
    }
  }

  // Pre-compute tentative evidence fingerprint & supersession ID for replay comparison
  const resEvRaw = readOwnDataProp(requestInput, 'resolutionEvidence').value;
  const repSrcRaw = readOwnDataProp(requestInput, 'replacementSource').value;
  const supByRaw = readOwnDataProp(requestInput, 'supersededByInsightId').value;
  let tentativeSupersededBy: string | null = null;
  if (typeof supByRaw === 'string' && supByRaw.length > 0) {
    tentativeSupersededBy = supByRaw;
  }

  // Pre-check idempotency replay against existing tenant-scoped events
  const existingByKey = knownEvents.find((e) => e.idempotencyKey === idempotencyKey && e.tenantId === trustedTenantId);
  if (existingByKey) {
    // Recompute fingerprint only if compatible with existing event's recorded metadata
    let replayEvidenceFp: string | null = null;
    if (resEvRaw !== undefined && resEvRaw !== null && isPlainObjectSafe(resEvRaw)) {
      const obs = parseStrictIsoTimestamp(readOwnDataProp(resEvRaw, 'observedAt').value, 'observedAt');
      const srcRefIds = readOwnDataProp(resEvRaw, 'sourceRefIds').value;
      if (obs.valid && Array.isArray(srcRefIds)) {
        replayEvidenceFp = deterministicDigest128Hex(
          'res',
          encodeCanonicalTuple([
            trustedTenantId,
            String(readOwnDataProp(resEvRaw, 'sourceDomain').value ?? ''),
            String(readOwnDataProp(resEvRaw, 'sourceAssessmentId').value ?? ''),
            String(readOwnDataProp(resEvRaw, 'sourceSchemaVersion').value ?? ''),
            uniqueSortedStrings(srcRefIds.filter((s): s is string => typeof s === 'string')).join(','),
            obs.value.utc,
            String(readOwnDataProp(resEvRaw, 'supportsResolution').value === true),
          ]),
        );
      }
    } else if (repSrcRaw !== undefined && repSrcRaw !== null && isPlainObjectSafe(repSrcRaw)) {
      const tempFindings: InsightLifecycleFinding[] = [];
      const tempValidated = validateAndNormalizeSourceInput(
        repSrcRaw,
        trustedTenantId,
        optObj,
        evalTimeRes.value,
        skew,
        tempFindings,
      );
      if (tempValidated.ok && tempValidated.metadata) {
        replayEvidenceFp = tempValidated.metadata.evidenceFingerprint;
      }
    }

    const replayFp = computeEventFingerprint({
      tenantId: trustedTenantId,
      insightId: record.insightId,
      action,
      fromState: existingByKey.fromState,
      toState: targetState,
      expectedVersion: expectedVersionRaw,
      eventTimeUtc: eventTimeRes.value.utc,
      actorId: authRes.actor?.actorId ?? null,
      evidenceFingerprint: replayEvidenceFp,
      reason,
      supersededByInsightId: tentativeSupersededBy,
      supersedesInsightId: null,
      reissuedFromInsightId: null,
    });

    if (
      existingByKey.action === action &&
      existingByKey.eventFingerprint === replayFp &&
      existingByKey.expectedVersion === expectedVersionRaw
    ) {
      return finish(
        true,
        'REPLAYED',
        InsightLifecycleReasonCode.EventReplayed,
        record,
        existingByKey,
        authRes.rbacResult,
      );
    }

    findings.push({
      code: InsightLifecycleReasonCode.IdempotencyKeyConflict,
      severity: 'critical',
      field: 'request.idempotencyKey',
      explanation: `idempotencyKey "${idempotencyKey}" was already used for a different lifecycle event payload.`,
      blocksOperation: true,
    });
    return finish(
      false,
      'CONFLICT',
      InsightLifecycleReasonCode.IdempotencyKeyConflict,
      null,
      null,
      authRes.rbacResult,
    );
  }

  // Concurrency / expected-version & expected-state checks
  if (expectedVersionRaw !== record.lifecycleVersion) {
    const code =
      expectedVersionRaw < record.lifecycleVersion
        ? InsightLifecycleReasonCode.StaleExpectedVersion
        : InsightLifecycleReasonCode.ConcurrentModificationConflict;
    findings.push({
      code,
      severity: 'error',
      field: 'request.expectedVersion',
      explanation: `Expected lifecycleVersion ${expectedVersionRaw}, actual is ${record.lifecycleVersion}.`,
      blocksOperation: true,
    });
    return finish(false, 'CONFLICT', code, null, null, authRes.rbacResult);
  }

  if (expectedStateRaw !== record.state) {
    findings.push({
      code: InsightLifecycleReasonCode.StaleExpectedState,
      severity: 'error',
      field: 'request.expectedState',
      explanation: `Expected state "${expectedStateRaw}", actual state is "${record.state}".`,
      blocksOperation: true,
    });
    return finish(
      false,
      'CONFLICT',
      InsightLifecycleReasonCode.StaleExpectedState,
      null,
      null,
      authRes.rbacResult,
    );
  }

  // History bound guard
  if (record.history.length >= MAX_HISTORY_EVENTS) {
    findings.push({
      code: InsightLifecycleReasonCode.HistoryLimitExceeded,
      severity: 'error',
      field: 'record.history',
      explanation: `History length reached MAX_HISTORY_EVENTS (${MAX_HISTORY_EVENTS}).`,
      blocksOperation: true,
    });
    return finish(
      false,
      'REJECTED',
      InsightLifecycleReasonCode.HistoryLimitExceeded,
      null,
      null,
      authRes.rbacResult,
    );
  }

  // Chronology check against last transition time
  const lastTransRes = parseStrictIsoTimestamp(record.lastTransitionAtUtc, 'record.lastTransitionAtUtc');
  if (!lastTransRes.valid) {
    findings.push({
      code: InsightLifecycleReasonCode.InvalidTimestamp,
      severity: 'error',
      field: 'record.lastTransitionAtUtc',
      explanation: lastTransRes.explanation,
      blocksOperation: true,
    });
    return finish(false, 'REJECTED', InsightLifecycleReasonCode.InvalidTimestamp, null, null, authRes.rbacResult);
  }
  if (eventTimeRes.value.epochMs < lastTransRes.value.epochMs) {
    findings.push({
      code: InsightLifecycleReasonCode.ChronologyViolation,
      severity: 'error',
      field: 'request.eventTime',
      explanation: `eventTime (${eventTimeRes.value.utc}) precedes lastTransitionAtUtc (${lastTransRes.value.utc}).`,
      blocksOperation: true,
    });
    return finish(false, 'REJECTED', InsightLifecycleReasonCode.ChronologyViolation, null, null, authRes.rbacResult);
  }

  // Terminal-state immutability guard
  if (TERMINAL_LIFECYCLE_STATES.has(record.state)) {
    findings.push({
      code: InsightLifecycleReasonCode.TerminalStateImmutable,
      severity: 'error',
      field: 'record.state',
      explanation: `Terminal state "${record.state}" cannot transition via "${action}". Use an explicit new record if policy permits reissue.`,
      blocksOperation: true,
    });
    return finish(
      false,
      'REJECTED',
      InsightLifecycleReasonCode.TerminalStateImmutable,
      null,
      null,
      authRes.rbacResult,
    );
  }

  // Explicit state-machine transition check
  if (!rule.allowedFromStates.includes(record.state)) {
    findings.push({
      code: InsightLifecycleReasonCode.InvalidTransition,
      severity: 'error',
      field: 'request.action',
      explanation: `Transition "${action}" is not permitted from state "${record.state}".`,
      blocksOperation: true,
    });
    return finish(false, 'REJECTED', InsightLifecycleReasonCode.InvalidTransition, null, null, authRes.rbacResult);
  }

  // Mandatory reason check (DISMISS, SUPERSEDE)
  if (rule.requiresReason && (!reason || reason.length === 0)) {
    const code =
      action === InsightTransitionAction.Dismiss
        ? InsightLifecycleReasonCode.MissingDismissReason
        : InsightLifecycleReasonCode.InvalidReasonOrNote;
    findings.push({
      code,
      severity: 'error',
      field: 'request.reason',
      explanation: `Transition "${action}" requires a non-empty reason.`,
      blocksOperation: true,
    });
    return finish(false, 'REJECTED', code, null, null, authRes.rbacResult);
  }

  // Action-specific evidence / policy checks
  let evidenceFingerprint: string | null = null;
  let evidenceSourceRefIds: string[] = [];
  let updatedLatestSource: InsightSourceSnapshotMetadata = record.latestSource;
  let supersededByInsightId: string | null = null;
  let updatedExpiresAtUtc: string | null = record.expiresAtUtc;
  let updatedExpiryPolicyRef = record.expiryPolicyRef;

  if (action === InsightTransitionAction.Resolve) {
    if (!isPlainObjectSafe(resEvRaw)) {
      findings.push({
        code: InsightLifecycleReasonCode.MissingResolutionEvidence,
        severity: 'error',
        field: 'request.resolutionEvidence',
        explanation: 'RESOLVE requires fresh, sufficient, non-conflicting resolutionEvidence; missing evidence never implies resolution.',
        blocksOperation: true,
      });
      return finish(false, 'REJECTED', InsightLifecycleReasonCode.MissingResolutionEvidence, null, null, authRes.rbacResult);
    }
    const rTenant = readOwnDataProp(resEvRaw, 'tenantId').value;
    if (rTenant !== trustedTenantId) {
      findings.push({
        code: InsightLifecycleReasonCode.CrossTenantScope,
        severity: 'critical',
        field: 'request.resolutionEvidence.tenantId',
        explanation: 'Resolution evidence tenantId does not match trustedTenantContext.tenantId.',
        blocksOperation: true,
      });
      return finish(false, 'REJECTED', InsightLifecycleReasonCode.CrossTenantScope, null, null, authRes.rbacResult);
    }
    const rProdRaw = readOwnDataProp(resEvRaw, 'productId').value;
    const rProd = rProdRaw === undefined ? null : rProdRaw;
    const rWhRaw = readOwnDataProp(resEvRaw, 'warehouseId').value;
    const rWh = rWhRaw === undefined ? null : rWhRaw;
    const rBatches = parseBatchIdsStrict(
      readOwnDataProp(resEvRaw, 'batchIds').value,
      'request.resolutionEvidence.batchIds',
      findings,
    );
    if (rBatches === null) {
      return finish(false, 'REJECTED', InsightLifecycleReasonCode.InvalidIdentifier, null, null, authRes.rbacResult);
    }
    if (
      rProd !== record.scope.productId ||
      rWh !== record.scope.warehouseId ||
      !arraysEqual(rBatches, record.scope.batchIds)
    ) {
      findings.push({
        code: InsightLifecycleReasonCode.ScopeMismatch,
        severity: 'error',
        field: 'request.resolutionEvidence',
        explanation: 'Resolution evidence business-object scope does not match the insight scope.',
        blocksOperation: true,
      });
      return finish(false, 'REJECTED', InsightLifecycleReasonCode.ScopeMismatch, null, null, authRes.rbacResult);
    }

    const rDomain = readOwnDataProp(resEvRaw, 'sourceDomain').value;
    const rAssId = validateBatchIdentifierStrict(
      readOwnDataProp(resEvRaw, 'sourceAssessmentId').value,
      'request.resolutionEvidence.sourceAssessmentId',
    );
    const rSchema = validateBatchIdentifierStrict(
      readOwnDataProp(resEvRaw, 'sourceSchemaVersion').value,
      'request.resolutionEvidence.sourceSchemaVersion',
    );
    const rRefsRaw = readOwnDataProp(resEvRaw, 'sourceRefIds').value;
    if (
      typeof rDomain !== 'string' ||
      !VALID_SOURCE_DOMAINS.has(rDomain) ||
      !rAssId.valid ||
      !rSchema.valid ||
      !Array.isArray(rRefsRaw) ||
      rRefsRaw.length === 0
    ) {
      findings.push({
        code: InsightLifecycleReasonCode.MissingResolutionEvidence,
        severity: 'error',
        field: 'request.resolutionEvidence',
        explanation: 'Resolution evidence requires valid sourceDomain, sourceAssessmentId, sourceSchemaVersion, and non-empty sourceRefIds.',
        blocksOperation: true,
      });
      return finish(false, 'REJECTED', InsightLifecycleReasonCode.MissingResolutionEvidence, null, null, authRes.rbacResult);
    }
    const rRefs: string[] = [];
    for (let i = 0; i < rRefsRaw.length; i++) {
      const sr = validateBatchIdentifierStrict(rRefsRaw[i], `request.resolutionEvidence.sourceRefIds[${i}]`);
      if (!sr.valid) {
        findings.push({
          code: InsightLifecycleReasonCode.InvalidSourceEvidence,
          severity: 'error',
          field: `request.resolutionEvidence.sourceRefIds[${i}]`,
          explanation: sr.message,
          blocksOperation: true,
        });
        return finish(false, 'REJECTED', InsightLifecycleReasonCode.InvalidSourceEvidence, null, null, authRes.rbacResult);
      }
      rRefs.push(sr.value);
    }

    const rObs = parseStrictIsoTimestamp(
      readOwnDataProp(resEvRaw, 'observedAt').value,
      'request.resolutionEvidence.observedAt',
    );
    if (!rObs.valid) {
      findings.push({
        code: InsightLifecycleReasonCode.InvalidTimestamp,
        severity: 'error',
        field: 'request.resolutionEvidence.observedAt',
        explanation: rObs.explanation,
        blocksOperation: true,
      });
      return finish(false, 'REJECTED', InsightLifecycleReasonCode.InvalidTimestamp, null, null, authRes.rbacResult);
    }
    if (rObs.value.epochMs > evalTimeRes.value.epochMs + skew) {
      findings.push({
        code: InsightLifecycleReasonCode.FutureDatedTimestamp,
        severity: 'error',
        field: 'request.resolutionEvidence.observedAt',
        explanation: 'Resolution evidence observedAt cannot be in the future relative to evaluationTime.',
        blocksOperation: true,
      });
      return finish(false, 'REJECTED', InsightLifecycleReasonCode.FutureDatedTimestamp, null, null, authRes.rbacResult);
    }
    const latestRecObs = parseStrictIsoTimestamp(record.latestSource.latestObservedAtUtc, 'record.latestSource.latestObservedAtUtc');
    if (latestRecObs.valid && rObs.value.epochMs < latestRecObs.value.epochMs) {
      findings.push({
        code: InsightLifecycleReasonCode.StaleResolutionEvidence,
        severity: 'error',
        field: 'request.resolutionEvidence.observedAt',
        explanation: 'Resolution evidence is older than the insight’s latest recorded evidence.',
        blocksOperation: true,
      });
      return finish(false, 'REJECTED', InsightLifecycleReasonCode.StaleResolutionEvidence, null, null, authRes.rbacResult);
    }
    if (
      policy &&
      policy.maxResolutionEvidenceAgeMs !== null &&
      policy.maxResolutionEvidenceAgeMs !== undefined &&
      evalTimeRes.value.epochMs - rObs.value.epochMs > policy.maxResolutionEvidenceAgeMs
    ) {
      findings.push({
        code: InsightLifecycleReasonCode.StaleResolutionEvidence,
        severity: 'error',
        field: 'request.resolutionEvidence.observedAt',
        explanation: 'Resolution evidence exceeds policy.maxResolutionEvidenceAgeMs.',
        blocksOperation: true,
      });
      return finish(false, 'REJECTED', InsightLifecycleReasonCode.StaleResolutionEvidence, null, null, authRes.rbacResult);
    }

    const rDq = readOwnDataProp(resEvRaw, 'dataQualityStatus').value;
    const rConf = readOwnDataProp(resEvRaw, 'evidenceConfidence').value;
    if (rDq === 'STALE') {
      findings.push({
        code: InsightLifecycleReasonCode.StaleResolutionEvidence,
        severity: 'error',
        field: 'request.resolutionEvidence.dataQualityStatus',
        explanation: 'Stale evidence cannot support RESOLVED.',
        blocksOperation: true,
      });
      return finish(false, 'REJECTED', InsightLifecycleReasonCode.StaleResolutionEvidence, null, null, authRes.rbacResult);
    }
    if (rDq === 'INSUFFICIENT_DATA') {
      findings.push({
        code: InsightLifecycleReasonCode.InsufficientResolutionEvidence,
        severity: 'error',
        field: 'request.resolutionEvidence.dataQualityStatus',
        explanation: 'Insufficient evidence cannot support RESOLVED.',
        blocksOperation: true,
      });
      return finish(false, 'REJECTED', InsightLifecycleReasonCode.InsufficientResolutionEvidence, null, null, authRes.rbacResult);
    }
    if (
      rDq === 'UNRELIABLE_EVIDENCE' ||
      rDq === 'INVALID' ||
      (rDq !== 'VALID' && rDq !== 'QUALIFIED') ||
      rConf === 'UNVERIFIED' ||
      rConf === 'INVALID'
    ) {
      findings.push({
        code: InsightLifecycleReasonCode.UnreliableResolutionEvidence,
        severity: 'error',
        field: 'request.resolutionEvidence.dataQualityStatus',
        explanation: 'Unreliable, invalid, or unverified evidence cannot support RESOLVED.',
        blocksOperation: true,
      });
      return finish(false, 'REJECTED', InsightLifecycleReasonCode.UnreliableResolutionEvidence, null, null, authRes.rbacResult);
    }

    if (readOwnDataProp(resEvRaw, 'hasConflictingEvidence').value === true) {
      findings.push({
        code: InsightLifecycleReasonCode.ConflictingResolutionEvidence,
        severity: 'error',
        field: 'request.resolutionEvidence.hasConflictingEvidence',
        explanation: 'Conflicting evidence cannot support RESOLVED.',
        blocksOperation: true,
      });
      return finish(false, 'REJECTED', InsightLifecycleReasonCode.ConflictingResolutionEvidence, null, null, authRes.rbacResult);
    }

    if (readOwnDataProp(resEvRaw, 'supportsResolution').value !== true) {
      findings.push({
        code: InsightLifecycleReasonCode.ResolutionNotSupportedByEvidence,
        severity: 'error',
        field: 'request.resolutionEvidence.supportsResolution',
        explanation: 'Resolution evidence must explicitly assert supportsResolution === true.',
        blocksOperation: true,
      });
      return finish(false, 'REJECTED', InsightLifecycleReasonCode.ResolutionNotSupportedByEvidence, null, null, authRes.rbacResult);
    }

    evidenceSourceRefIds = uniqueSortedStrings(rRefs);
    evidenceFingerprint = deterministicDigest128Hex(
      'res',
      encodeCanonicalTuple([
        trustedTenantId,
        rDomain,
        rAssId.value,
        rSchema.value,
        evidenceSourceRefIds.join(','),
        rObs.value.utc,
        'true',
      ]),
    );
  }

  if (action === InsightTransitionAction.Expire) {
    const expCheck = evaluateInsightExpiration(record, policy, {
      trustedTenantContext: optObj.trustedTenantContext as TenantContext,
      evaluationTime: evalTimeRes.value.utc,
      allowedFutureSkewMs: skew,
    });
    if (expCheck.status !== 'EXPIRED_ELIGIBLE') {
      findings.push({
        code: expCheck.reasonCode,
        severity: 'error',
        field: 'expirationPolicy',
        explanation: `Insight is not eligible for expiration (status: ${expCheck.status}).`,
        blocksOperation: true,
      });
      return finish(false, 'REJECTED', expCheck.reasonCode, null, null, authRes.rbacResult);
    }
    updatedExpiresAtUtc = expCheck.expiresAtUtc;
    if (policy && policy.maxValidityDurationMs !== null) {
      updatedExpiryPolicyRef = {
        policyId: policy.policyId,
        policyVersion: policy.policyVersion,
        maxValidityDurationMs: policy.maxValidityDurationMs,
        validityBasis: policy.validityBasis,
      };
    }
  }

  if (action === InsightTransitionAction.Refresh) {
    if (!isPlainObjectSafe(repSrcRaw)) {
      findings.push({
        code: InsightLifecycleReasonCode.MissingReplacementEvidence,
        severity: 'error',
        field: 'request.replacementSource',
        explanation: 'REFRESH requires a valid replacementSource.',
        blocksOperation: true,
      });
      return finish(false, 'REJECTED', InsightLifecycleReasonCode.MissingReplacementEvidence, null, null, authRes.rbacResult);
    }
    const updateClass = classifyInsightEvidenceUpdate(record, repSrcRaw, {
      trustedTenantContext: optObj.trustedTenantContext as TenantContext,
      warehouseAccessGrant: optObj.warehouseAccessGrant as WarehouseAccessGrant | null,
      evaluationTime: evalTimeRes.value.utc,
      allowedFutureSkewMs: skew,
      expirationPolicy: policy,
    });
    if (
      updateClass.decision === 'CROSS_TENANT_REJECTED' ||
      updateClass.decision === 'SCOPE_MISMATCH_REJECTED' ||
      updateClass.decision === 'STALE_EVIDENCE_REJECTED' ||
      updateClass.decision === 'INVALID_INPUT_REJECTED' ||
      updateClass.decision === 'DISTINCT_INSIGHT'
    ) {
      for (const f of updateClass.findings) findings.push(f);
      return finish(false, 'REJECTED', updateClass.reasonCode, null, null, authRes.rbacResult);
    }
    if (updateClass.decision === 'NO_CHANGE_DUPLICATE') {
      return finish(
        true,
        'REPLAYED',
        InsightLifecycleReasonCode.DuplicateEvidenceNoChange,
        record,
        null,
        authRes.rbacResult,
      );
    }
    const validatedRep = validateAndNormalizeSourceInput(
      repSrcRaw,
      trustedTenantId,
      optObj,
      evalTimeRes.value,
      skew,
      findings,
    );
    if (!validatedRep.ok || !validatedRep.metadata) {
      return finish(false, 'REJECTED', validatedRep.reasonCode, null, null, authRes.rbacResult);
    }
    updatedLatestSource = validatedRep.metadata;
    evidenceFingerprint = validatedRep.metadata.evidenceFingerprint;
    evidenceSourceRefIds = uniqueSortedStrings(
      validatedRep.metadata.evidenceRefs.flatMap((e) => e.sourceRefIds),
    );
    if (policy && policy.maxValidityDurationMs !== null) {
      const createdP = parseStrictIsoTimestamp(record.createdAtUtc, 'record.createdAtUtc');
      const latestP = parseStrictIsoTimestamp(updatedLatestSource.latestObservedAtUtc, 'latestObservedAtUtc');
      if (createdP.valid && latestP.valid) {
        const exp = computeExpiresAtUtc(createdP.value.epochMs, latestP.value.epochMs, policy);
        if (exp.utc !== null) {
          updatedExpiresAtUtc = exp.utc;
          updatedExpiryPolicyRef = {
            policyId: policy.policyId,
            policyVersion: policy.policyVersion,
            maxValidityDurationMs: policy.maxValidityDurationMs,
            validityBasis: policy.validityBasis,
          };
        }
      }
    }
  }

  if (action === InsightTransitionAction.Supersede) {
    const supIdRes = validateBatchIdentifierStrict(supByRaw, 'request.supersededByInsightId');
    if (!supIdRes.valid) {
      findings.push({
        code: InsightLifecycleReasonCode.MissingSupersessionTarget,
        severity: 'error',
        field: 'request.supersededByInsightId',
        explanation: 'SUPERSEDE requires a valid supersededByInsightId.',
        blocksOperation: true,
      });
      return finish(false, 'REJECTED', InsightLifecycleReasonCode.MissingSupersessionTarget, null, null, authRes.rbacResult);
    }
    if (supIdRes.value === record.insightId) {
      findings.push({
        code: InsightLifecycleReasonCode.InvalidSupersessionTarget,
        severity: 'error',
        field: 'request.supersededByInsightId',
        explanation: 'An insight cannot supersede itself.',
        blocksOperation: true,
      });
      return finish(false, 'REJECTED', InsightLifecycleReasonCode.InvalidSupersessionTarget, null, null, authRes.rbacResult);
    }
    if (!isPlainObjectSafe(repSrcRaw)) {
      findings.push({
        code: InsightLifecycleReasonCode.MissingReplacementEvidence,
        severity: 'error',
        field: 'request.replacementSource',
        explanation: 'SUPERSEDE requires validated replacementSource evidence.',
        blocksOperation: true,
      });
      return finish(false, 'REJECTED', InsightLifecycleReasonCode.MissingReplacementEvidence, null, null, authRes.rbacResult);
    }
    const validatedRep = validateAndNormalizeSourceInput(
      repSrcRaw,
      trustedTenantId,
      optObj,
      evalTimeRes.value,
      skew,
      findings,
    );
    if (!validatedRep.ok || !validatedRep.metadata || !validatedRep.scope || !validatedRep.insightId) {
      return finish(false, 'REJECTED', validatedRep.reasonCode, null, null, authRes.rbacResult);
    }
    if (validatedRep.insightId !== supIdRes.value) {
      findings.push({
        code: InsightLifecycleReasonCode.InvalidSupersessionTarget,
        severity: 'error',
        field: 'request.supersededByInsightId',
        explanation: `supersededByInsightId "${supIdRes.value}" does not match derived replacement insightId "${validatedRep.insightId}".`,
        blocksOperation: true,
      });
      return finish(false, 'REJECTED', InsightLifecycleReasonCode.InvalidSupersessionTarget, null, null, authRes.rbacResult);
    }
    if (
      validatedRep.scope.productId !== record.scope.productId ||
      validatedRep.scope.warehouseId !== record.scope.warehouseId
    ) {
      findings.push({
        code: InsightLifecycleReasonCode.ScopeMismatch,
        severity: 'error',
        field: 'request.replacementSource',
        explanation: 'Superseding insight must share the same tenant, product, and warehouse scope.',
        blocksOperation: true,
      });
      return finish(false, 'REJECTED', InsightLifecycleReasonCode.ScopeMismatch, null, null, authRes.rbacResult);
    }
    supersededByInsightId = supIdRes.value;
    evidenceFingerprint = validatedRep.metadata.evidenceFingerprint;
    evidenceSourceRefIds = uniqueSortedStrings(
      validatedRep.metadata.evidenceRefs.flatMap((e) => e.sourceRefIds),
    );
  }

  const nextState = rule.targetState === 'SAME_STATE' ? record.state : rule.targetState;
  const resultingVersion = record.lifecycleVersion + 1;

  const eventFingerprint = computeEventFingerprint({
    tenantId: trustedTenantId,
    insightId: record.insightId,
    action,
    fromState: record.state,
    toState: nextState,
    expectedVersion: record.lifecycleVersion,
    eventTimeUtc: eventTimeRes.value.utc,
    actorId: authRes.actor?.actorId ?? null,
    evidenceFingerprint,
    reason,
    supersededByInsightId,
    supersedesInsightId: null,
    reissuedFromInsightId: null,
  });

  const eventId = computeDeterministicEventId(
    trustedTenantId,
    record.insightId,
    idempotencyKey,
    eventFingerprint,
  );

  // Also detect duplicate deterministic eventId in known history (different idempotencyKey? impossible unless collision)
  const dupEvent = knownEvents.find((e) => e.eventId === eventId && e.tenantId === trustedTenantId);
  if (dupEvent) {
    return finish(true, 'REPLAYED', InsightLifecycleReasonCode.EventReplayed, record, dupEvent, authRes.rbacResult);
  }

  const event: InsightLifecycleEvent = {
    schemaVersion: INSIGHT_LIFECYCLE_SCHEMA_VERSION,
    eventId,
    idempotencyKey,
    eventFingerprint,
    insightId: record.insightId,
    tenantId: trustedTenantId,
    action,
    fromState: record.state,
    toState: nextState,
    expectedVersion: record.lifecycleVersion,
    resultingVersion,
    eventTimeUtc: eventTimeRes.value.utc,
    evaluationTimeUtc: evalTimeRes.value.utc,
    actor: authRes.actor,
    reason,
    evidenceFingerprint,
    evidenceSourceRefIds,
    supersededByInsightId,
    supersedesInsightId: null,
    reissuedFromInsightId: null,
    policyRef: policy
      ? { policyId: policy.policyId, policyVersion: policy.policyVersion }
      : null,
  };

  // Preserve original record and all prior history objects without mutation.
  const nextRecord: InsightLifecycleRecord = {
    ...record,
    state: nextState,
    lifecycleVersion: resultingVersion,
    lastTransitionAtUtc: eventTimeRes.value.utc,
    acknowledgedAtUtc:
      nextState === InsightLifecycleState.Acknowledged
        ? record.acknowledgedAtUtc ?? eventTimeRes.value.utc
        : record.acknowledgedAtUtc,
    resolvedAtUtc:
      nextState === InsightLifecycleState.Resolved ? eventTimeRes.value.utc : record.resolvedAtUtc,
    dismissedAtUtc:
      nextState === InsightLifecycleState.Dismissed ? eventTimeRes.value.utc : record.dismissedAtUtc,
    expiredAtUtc:
      nextState === InsightLifecycleState.Expired ? eventTimeRes.value.utc : record.expiredAtUtc,
    supersededAtUtc:
      nextState === InsightLifecycleState.Superseded ? eventTimeRes.value.utc : record.supersededAtUtc,
    expiresAtUtc: updatedExpiresAtUtc,
    expiryPolicyRef: updatedExpiryPolicyRef,
    supersededByInsightId: supersededByInsightId ?? record.supersededByInsightId,
    initialSource: record.initialSource,
    latestSource: updatedLatestSource,
    history: [...record.history, event],
    nonClaims: INSIGHT_LIFECYCLE_NON_CLAIMS,
  };

  return finish(
    true,
    'ACCEPTED',
    InsightLifecycleReasonCode.TransitionAccepted,
    nextRecord,
    event,
    authRes.rbacResult,
  );
}

/**
 * Tenant-isolated pure lookup helper.
 * Never reveals whether an insight ID exists under another tenant (returns NOT_FOUND).
 */
export function evaluateInsightLookup(
  records: readonly unknown[],
  targetInsightId: unknown,
  options: InsightLookupOptions = {},
): InsightLookupResult {
  const findings: InsightLifecycleFinding[] = [];
  if (!isPlainObjectSafe(options)) {
    return deepFreeze({
      found: false,
      reasonCode: InsightLifecycleReasonCode.UntrustedTenantContext,
      record: null,
      nonClaims: INSIGHT_LIFECYCLE_NON_CLAIMS,
    });
  }
  const optObj = options as Record<string, unknown>;
  const trustedTenantId = validateTrustedTenant(optObj, findings);
  if (!trustedTenantId) {
    return deepFreeze({
      found: false,
      reasonCode: InsightLifecycleReasonCode.UntrustedTenantContext,
      record: null,
      nonClaims: INSIGHT_LIFECYCLE_NON_CLAIMS,
    });
  }
  const idRes = validateBatchIdentifierStrict(targetInsightId, 'targetInsightId');
  if (!idRes.valid || !Array.isArray(records) || records.length > MAX_LOOKUP_RECORDS) {
    return deepFreeze({
      found: false,
      reasonCode: InsightLifecycleReasonCode.NotFound,
      record: null,
      nonClaims: INSIGHT_LIFECYCLE_NON_CLAIMS,
    });
  }
  for (let i = 0; i < records.length; i++) {
    const candidate = records[i];
    if (!isPlainObjectSafe(candidate)) continue;
    const cTenant = readOwnDataProp(candidate, 'tenantId').value;
    const cId = readOwnDataProp(candidate, 'insightId').value;
    // Strict tenant isolation: never inspect or leak another tenant's record.
    if (cTenant !== trustedTenantId || cId !== idRes.value) continue;
    const scope = readOwnDataProp(candidate, 'scope').value;
    const whId = isPlainObjectSafe(scope)
      ? (readOwnDataProp(scope, 'warehouseId').value as WarehouseId | null)
      : null;
    const whFindings: InsightLifecycleFinding[] = [];
    if (!validateWarehouseGrant(optObj, trustedTenantId, whId, 'scope.warehouseId', whFindings)) {
      return deepFreeze({
        found: false,
        reasonCode: whFindings[0]?.code ?? InsightLifecycleReasonCode.UnauthorizedWarehouseReference,
        record: null,
        nonClaims: INSIGHT_LIFECYCLE_NON_CLAIMS,
      });
    }
    return deepFreeze({
      found: true,
      reasonCode: InsightLifecycleReasonCode.Created,
      record: candidate as unknown as InsightLifecycleRecord,
      nonClaims: INSIGHT_LIFECYCLE_NON_CLAIMS,
    });
  }
  return deepFreeze({
    found: false,
    reasonCode: InsightLifecycleReasonCode.NotFound,
    record: null,
    nonClaims: INSIGHT_LIFECYCLE_NON_CLAIMS,
  });
}

/**
 * Produce a strictly JSON-safe plain snapshot of an `InsightLifecycleRecord`
 * (zero raw BigInt values, zero prototype surprises).
 */
export function serializeInsightLifecycleRecordForJson(
  record: InsightLifecycleRecord,
): Record<string, unknown> {
  return JSON.parse(JSON.stringify(record)) as Record<string, unknown>;
}
