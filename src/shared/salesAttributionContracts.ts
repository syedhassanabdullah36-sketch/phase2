/**
 * P10.19 — Sales Attribution & Cross-Domain Consistency Contracts.
 *
 * Pure, database-agnostic, isomorphic TypeScript contracts defining
 * deterministic, auditable sales attribution and cross-domain consistency rules
 * layered on P10.01–P10.18.
 *
 * STRICT BOUNDARIES:
 * - Pure contracts only: zero DB schemas, migrations, persistence, HTTP APIs,
 *   event transport, adapters, background jobs, or provider integrations.
 * - Zero creation, modification, or reinterpretation of authoritative P5, P6,
 *   P8, P9, or P11 records.
 * - Zero AI-generated authoritative attribution or automatic conflict resolution.
 * - Zero silent retroactive rewriting or silent choice between conflicting owners.
 * - Zero edits to P10.01–P10.18, P5–P9, P11, F6, or `src/shared/index.ts`.
 * - Preserves `DELIVERY_LOCK_SUB_TIER = '5.75'` and P11 unresolved status.
 */

import { P10_CONFLICT_CONTRACT_VERSION } from './assignmentConflictContracts.ts';
import {
  P10_BEAT_MEMBERSHIP_CONTRACT_VERSION,
  type P10BeatMembershipId,
} from './beatCustomerMembershipContracts.ts';
import {
  P10_BEAT_CONTRACT_VERSION,
  type P10BeatVersionId,
} from './beatDefinitionContracts.ts';
import { P10_RECURRENCE_CONTRACT_VERSION } from './beatRecurrenceContracts.ts';
import { AiAuthorityLevel, DomainId } from './constants.ts';
import {
  P10_CUSTOMER_GEO_CONTRACT_VERSION,
  type P10CustomerReference,
} from './customerGeographyContracts.ts';
import { P10_DAILY_PLAN_CONTRACT_VERSION } from './dailyBeatPlanContracts.ts';
import {
  DELIVERY_CONTRACT_VERSION,
  DELIVERY_LOCK_SUB_TIER,
} from './deliveryContracts.ts';
import { P10_FIELD_EXCEPTION_CONTRACT_VERSION } from './fieldExceptionContracts.ts';
import {
  P10_FOUNDATION_CONTRACT_VERSION,
  type P10BeatId,
  type P10ConcurrencyMetadata,
  type P10IsoUtcTimestamp,
  type P10TenantContextSource,
  type P10TerritoryId,
  type P10TerritoryVersionId,
  type P10TraceContext,
  type P10ValidTimeRange,
} from './fieldSalesFoundationContracts.ts';
import {
  P10_FIELD_VISIT_CONTRACT_VERSION,
  type P10FieldVisitId,
  type P10FieldVisitStatus,
  type P10FieldVisitVersionId,
} from './fieldVisitContracts.ts';
import { P10_GPS_EVIDENCE_CONTRACT_VERSION } from './gpsEvidenceContracts.ts';
import { P10_OFFLINE_SYNC_CONTRACT_VERSION } from './offlineSyncContracts.ts';
import { OUTLET_IDENTITY_CONTRACT_VERSION } from './outletIdentityContracts.ts';
import {
  P10_CROSS_DOMAIN_CONTRACT_VERSION,
  type P10IntegrationDomainId,
  type P10P11WorkforceIntegrationRef,
  type P10P5CustomerIntegrationRef,
  type P10P6SalesAttributionRef,
  type P10P8DeliveryIntegrationRef,
  type P10P9VanSalesIntegrationRef,
} from './p10CrossDomainIntegrationContracts.ts';
import { PARTY_IDENTITY_CONTRACT_VERSION } from './partyIdentityContracts.ts';
import {
  P10_PUBLISHED_PLAN_CONTRACT_VERSION,
  type P10PublishedPlanId,
  type P10PublishedPlanVersionId,
} from './publishedBeatPlanContracts.ts';
import { P10_ROUTE_INTELLIGENCE_CONTRACT_VERSION } from './routeIntelligenceContracts.ts';
import { SALES_ORDER_CONTRACT_VERSION } from './salesOrderContracts.ts';
import type { ActorId, ActorKind, TenantId } from './security.ts';
import {
  P10_ASSIGNMENT_CONTRACT_VERSION,
  type P10AssignmentClassification,
  type P10AssignmentRole,
  type P10EmployeeAssignmentSubject,
  type P10TerritoryAssignmentId,
  type P10TerritoryAssignmentVersionId,
} from './territoryAssignmentContracts.ts';
import { P10_GEO_CONTRACT_VERSION } from './territoryGeospatialContracts.ts';
import { P10_TERRITORY_CONTRACT_VERSION } from './territoryHierarchyContracts.ts';
import { VAN_SALES_CONTRACT_VERSION } from './vanSalesContracts.ts';
import { P10_WORKFORCE_CONTRACT_VERSION } from './workforceCapacityContracts.ts';

export const P10_SALES_ATTRIBUTION_CONTRACT_VERSION = 'p10.19.v1' as const;
export const P10_SALES_ATTRIBUTION_MAX_TEXT_LENGTH = 500 as const;
export const P10_SALES_ATTRIBUTION_MAX_EVIDENCE_REFS = 100 as const;
export const P10_SALES_ATTRIBUTION_MAX_FINDINGS = 100 as const;
export const P10_SALES_ATTRIBUTION_MAX_CANDIDATES = 50 as const;

// ---------------------------------------------------------------------------
// Branded P10.19 Identifiers
// ---------------------------------------------------------------------------

declare const p10SalesAttributionIdBrand: unique symbol;
declare const p10SalesAttributionVersionIdBrand: unique symbol;
declare const p10ConsistencyFindingIdBrand: unique symbol;
declare const p10AttributionFingerprintBrand: unique symbol;

export type P10SalesAttributionId = string & { readonly [p10SalesAttributionIdBrand]: true };
export type P10SalesAttributionVersionId = string & {
  readonly [p10SalesAttributionVersionIdBrand]: true;
};
export type P10ConsistencyFindingId = string & { readonly [p10ConsistencyFindingIdBrand]: true };
export type P10AttributionFingerprint = string & {
  readonly [p10AttributionFingerprintBrand]: true;
};

export const P10_SALES_ATTRIBUTION_ID_PREFIX = 'attr_' as const;
export const P10_SALES_ATTRIBUTION_VERSION_ID_PREFIX = 'attv_' as const;
export const P10_CONSISTENCY_FINDING_ID_PREFIX = 'cfnd_' as const;
export const P10_ATTRIBUTION_FINGERPRINT_PREFIX = 'atfp_' as const;

export const asP10SalesAttributionId = (v: string): P10SalesAttributionId =>
  v as P10SalesAttributionId;
export const asP10SalesAttributionVersionId = (v: string): P10SalesAttributionVersionId =>
  v as P10SalesAttributionVersionId;
export const asP10ConsistencyFindingId = (v: string): P10ConsistencyFindingId =>
  v as P10ConsistencyFindingId;
export const asP10AttributionFingerprint = (v: string): P10AttributionFingerprint =>
  v as P10AttributionFingerprint;

// ---------------------------------------------------------------------------
// Strict P10.19 Non-Claims
// ---------------------------------------------------------------------------

export interface P10SalesAttributionNonClaims {
  readonly contractVersion: typeof P10_SALES_ATTRIBUTION_CONTRACT_VERSION;
  readonly foundationVersion: typeof P10_FOUNDATION_CONTRACT_VERSION;
  readonly territoryVersion: typeof P10_TERRITORY_CONTRACT_VERSION;
  readonly geoBoundaryVersion: typeof P10_GEO_CONTRACT_VERSION;
  readonly customerGeoVersion: typeof P10_CUSTOMER_GEO_CONTRACT_VERSION;
  readonly assignmentVersion: typeof P10_ASSIGNMENT_CONTRACT_VERSION;
  readonly conflictVersion: typeof P10_CONFLICT_CONTRACT_VERSION;
  readonly beatVersion: typeof P10_BEAT_CONTRACT_VERSION;
  readonly beatMembershipVersion: typeof P10_BEAT_MEMBERSHIP_CONTRACT_VERSION;
  readonly recurrenceVersion: typeof P10_RECURRENCE_CONTRACT_VERSION;
  readonly workforceVersion: typeof P10_WORKFORCE_CONTRACT_VERSION;
  readonly dailyPlanVersion: typeof P10_DAILY_PLAN_CONTRACT_VERSION;
  readonly publishedPlanVersion: typeof P10_PUBLISHED_PLAN_CONTRACT_VERSION;
  readonly fieldVisitVersion: typeof P10_FIELD_VISIT_CONTRACT_VERSION;
  readonly gpsEvidenceVersion: typeof P10_GPS_EVIDENCE_CONTRACT_VERSION;
  readonly offlineSyncVersion: typeof P10_OFFLINE_SYNC_CONTRACT_VERSION;
  readonly routeIntelligenceVersion: typeof P10_ROUTE_INTELLIGENCE_CONTRACT_VERSION;
  readonly fieldExceptionVersion: typeof P10_FIELD_EXCEPTION_CONTRACT_VERSION;
  readonly crossDomainVersion: typeof P10_CROSS_DOMAIN_CONTRACT_VERSION;
  readonly p5PartyVersion: typeof PARTY_IDENTITY_CONTRACT_VERSION;
  readonly p5OutletVersion: typeof OUTLET_IDENTITY_CONTRACT_VERSION;
  readonly p6SalesOrderVersion: typeof SALES_ORDER_CONTRACT_VERSION;
  readonly p8DeliveryVersion: typeof DELIVERY_CONTRACT_VERSION;
  readonly p8DeliveryLockSubTier: typeof DELIVERY_LOCK_SUB_TIER;
  readonly p9VanSalesVersion: typeof VAN_SALES_CONTRACT_VERSION;
  readonly p11CanonicalContractInRepo: false;
  readonly hasCanonicalP5EmployeeId: false;
  readonly hostDomainId: DomainId;
  readonly aiAuthorityLevel: AiAuthorityLevel;
  readonly isPersisted: false;
  readonly createsOrPostsTransactions: false;
  readonly modifiesSourceDomainRecords: false;
  readonly autoResolvesConflicts: false;
  readonly silentlyRewritesHistory: false;
  readonly infersSaleFromVisitWithoutEvidence: false;
  readonly modifiesF6: false;
  readonly introducesNewGovernanceSubsystem: false;
  readonly startsP1020OrLater: false;
}

export const P10_SALES_ATTRIBUTION_NON_CLAIMS: P10SalesAttributionNonClaims = Object.freeze({
  contractVersion: P10_SALES_ATTRIBUTION_CONTRACT_VERSION,
  foundationVersion: P10_FOUNDATION_CONTRACT_VERSION,
  territoryVersion: P10_TERRITORY_CONTRACT_VERSION,
  geoBoundaryVersion: P10_GEO_CONTRACT_VERSION,
  customerGeoVersion: P10_CUSTOMER_GEO_CONTRACT_VERSION,
  assignmentVersion: P10_ASSIGNMENT_CONTRACT_VERSION,
  conflictVersion: P10_CONFLICT_CONTRACT_VERSION,
  beatVersion: P10_BEAT_CONTRACT_VERSION,
  beatMembershipVersion: P10_BEAT_MEMBERSHIP_CONTRACT_VERSION,
  recurrenceVersion: P10_RECURRENCE_CONTRACT_VERSION,
  workforceVersion: P10_WORKFORCE_CONTRACT_VERSION,
  dailyPlanVersion: P10_DAILY_PLAN_CONTRACT_VERSION,
  publishedPlanVersion: P10_PUBLISHED_PLAN_CONTRACT_VERSION,
  fieldVisitVersion: P10_FIELD_VISIT_CONTRACT_VERSION,
  gpsEvidenceVersion: P10_GPS_EVIDENCE_CONTRACT_VERSION,
  offlineSyncVersion: P10_OFFLINE_SYNC_CONTRACT_VERSION,
  routeIntelligenceVersion: P10_ROUTE_INTELLIGENCE_CONTRACT_VERSION,
  fieldExceptionVersion: P10_FIELD_EXCEPTION_CONTRACT_VERSION,
  crossDomainVersion: P10_CROSS_DOMAIN_CONTRACT_VERSION,
  p5PartyVersion: PARTY_IDENTITY_CONTRACT_VERSION,
  p5OutletVersion: OUTLET_IDENTITY_CONTRACT_VERSION,
  p6SalesOrderVersion: SALES_ORDER_CONTRACT_VERSION,
  p8DeliveryVersion: DELIVERY_CONTRACT_VERSION,
  p8DeliveryLockSubTier: DELIVERY_LOCK_SUB_TIER,
  p9VanSalesVersion: VAN_SALES_CONTRACT_VERSION,
  p11CanonicalContractInRepo: false as const,
  hasCanonicalP5EmployeeId: false as const,
  hostDomainId: DomainId.CoreDistribution,
  aiAuthorityLevel: AiAuthorityLevel.None,
  isPersisted: false as const,
  createsOrPostsTransactions: false as const,
  modifiesSourceDomainRecords: false as const,
  autoResolvesConflicts: false as const,
  silentlyRewritesHistory: false as const,
  infersSaleFromVisitWithoutEvidence: false as const,
  modifiesF6: false as const,
  introducesNewGovernanceSubsystem: false as const,
  startsP1020OrLater: false as const,
});

// ---------------------------------------------------------------------------
// Activity vs Commercial Stage Taxonomy (No Implied Chaining)
// ---------------------------------------------------------------------------

export type P10AttributionStageKind =
  | 'PLANNED_VISIT'
  | 'ATTEMPTED_VISIT'
  | 'COMPLETED_VISIT'
  | 'CUSTOMER_INTERACTION'
  | 'ORDER_CREATED'
  | 'CONFIRMED_SALE'
  | 'INVOICE_ISSUED'
  | 'DELIVERY_EXECUTED'
  | 'RETURN_RECORDED';

export const P10_ATTRIBUTION_STAGE_KINDS: readonly P10AttributionStageKind[] = Object.freeze([
  'PLANNED_VISIT',
  'ATTEMPTED_VISIT',
  'COMPLETED_VISIT',
  'CUSTOMER_INTERACTION',
  'ORDER_CREATED',
  'CONFIRMED_SALE',
  'INVOICE_ISSUED',
  'DELIVERY_EXECUTED',
  'RETURN_RECORDED',
] as const);

export const P10_FIELD_ACTIVITY_STAGES: ReadonlySet<P10AttributionStageKind> =
  new Set<P10AttributionStageKind>([
    'PLANNED_VISIT',
    'ATTEMPTED_VISIT',
    'COMPLETED_VISIT',
    'CUSTOMER_INTERACTION',
  ]);

export const P10_COMMERCIAL_OR_FULFILLMENT_STAGES: ReadonlySet<P10AttributionStageKind> =
  new Set<P10AttributionStageKind>([
    'ORDER_CREATED',
    'CONFIRMED_SALE',
    'INVOICE_ISSUED',
    'DELIVERY_EXECUTED',
    'RETURN_RECORDED',
  ]);

export const P10_ATTRIBUTION_STAGE_AUTHORITY_DOMAINS: Readonly<
  Record<P10AttributionStageKind, readonly P10IntegrationDomainId[]>
> = Object.freeze({
  PLANNED_VISIT: Object.freeze(['P10'] as const),
  ATTEMPTED_VISIT: Object.freeze(['P10'] as const),
  COMPLETED_VISIT: Object.freeze(['P10'] as const),
  CUSTOMER_INTERACTION: Object.freeze(['P10'] as const),
  ORDER_CREATED: Object.freeze(['P6'] as const),
  CONFIRMED_SALE: Object.freeze(['P6', 'P9'] as const),
  INVOICE_ISSUED: Object.freeze(['P6'] as const),
  DELIVERY_EXECUTED: Object.freeze(['P8'] as const),
  RETURN_RECORDED: Object.freeze(['P6', 'P8', 'P9'] as const),
});

// ---------------------------------------------------------------------------
// Attribution Outcomes, Scenarios & Transaction Sources
// ---------------------------------------------------------------------------

export type P10SalesAttributionOutcome =
  | 'VALID_ATTRIBUTED'
  | 'UNATTRIBUTED'
  | 'AMBIGUOUS'
  | 'CONFLICTING'
  | 'STALE_REFERENCE'
  | 'RECONCILIATION_REQUIRED';

export const P10_SALES_ATTRIBUTION_OUTCOMES: readonly P10SalesAttributionOutcome[] = Object.freeze([
  'VALID_ATTRIBUTED',
  'UNATTRIBUTED',
  'AMBIGUOUS',
  'CONFLICTING',
  'STALE_REFERENCE',
  'RECONCILIATION_REQUIRED',
] as const);

export type P10AttributionScenarioKind =
  | 'STANDARD_SINGLE_VISIT'
  | 'MISSING_VISIT'
  | 'MULTIPLE_VISITS'
  | 'DELAYED_TRANSACTION'
  | 'TERRITORY_REASSIGNMENT'
  | 'BEAT_CHANGE'
  | 'RETURN_ATTRIBUTION'
  | 'VAN_SALES'
  | 'CROSS_PERIOD_TRANSACTION';

export const P10_ATTRIBUTION_SCENARIO_KINDS: readonly P10AttributionScenarioKind[] = Object.freeze([
  'STANDARD_SINGLE_VISIT',
  'MISSING_VISIT',
  'MULTIPLE_VISITS',
  'DELAYED_TRANSACTION',
  'TERRITORY_REASSIGNMENT',
  'BEAT_CHANGE',
  'RETURN_ATTRIBUTION',
  'VAN_SALES',
  'CROSS_PERIOD_TRANSACTION',
] as const);

export type P10AttributionTransactionSource =
  | 'P6_PRE_ORDER'
  | 'P6_DIRECT_SALE'
  | 'P6_INVOICE'
  | 'P6_RETURN'
  | 'P8_DELIVERY'
  | 'P8_RETURN'
  | 'P9_VAN_SALE'
  | 'P9_VAN_RETURN'
  | 'NONE_ACTIVITY_ONLY';

export type P10AttributionFactKind =
  | 'SALES_ORDER'
  | 'SALE'
  | 'INVOICE'
  | 'SALES_RETURN'
  | 'DELIVERY_TRIP_STOP'
  | 'DELIVERY_RETURN'
  | 'VAN_SALE'
  | 'VAN_RETURN';

export type P10AttributionDecisionStatus = 'ACTIVE' | 'SUPERSEDED' | 'REVERSED';

export type P10ReferenceLifecycleState = 'DRAFT' | 'ACTIVE' | 'SUPERSEDED' | 'RETIRED';

// ---------------------------------------------------------------------------
// Authoritative External Fact & Cross-Domain References
// ---------------------------------------------------------------------------

export interface P10AuthoritativeExternalFactRef {
  readonly tenantId: TenantId;
  readonly sourceDomain: 'P6' | 'P8' | 'P9';
  readonly factKind: P10AttributionFactKind;
  readonly externalFactId: string;
  readonly sourceContractVersion: string;
  readonly occurredAtUtc: P10IsoUtcTimestamp;
  readonly recordedAtUtc: P10IsoUtcTimestamp;
  readonly transactionPeriodKey: string;
  readonly provenanceSourceRef: string;
  /** Required for SALES_RETURN / DELIVERY_RETURN / VAN_RETURN; preserves original fact separately. */
  readonly originalExternalFactRef: string | null;
  /** Optional explicit cross-domain link when a P9 van sale correlates to a P6 record. */
  readonly correlatedPeerFactRef: string | null;
  readonly p10MutatesSourceFact: false;
  readonly p10ReinterpretsSourceFact: false;
}

export interface P10TerritoryOwnershipCandidate {
  readonly tenantId: TenantId;
  readonly territoryId: P10TerritoryId;
  readonly territoryVersionId: P10TerritoryVersionId;
  readonly assignmentId: P10TerritoryAssignmentId;
  readonly assignmentVersionId: P10TerritoryAssignmentVersionId;
  readonly assignmentRole: P10AssignmentRole;
  readonly classification: P10AssignmentClassification;
  readonly lifecycleStatus: P10ReferenceLifecycleState;
  readonly effectiveInterval: P10ValidTimeRange;
  readonly revenueCounted: boolean;
}

export interface P10VisitCandidateRef {
  readonly tenantId: TenantId;
  readonly visitId: P10FieldVisitId;
  readonly visitVersionId: P10FieldVisitVersionId;
  readonly publicationId: P10PublishedPlanId;
  readonly publicationVersionId: P10PublishedPlanVersionId;
  readonly beatId: P10BeatId;
  readonly beatVersionId: P10BeatVersionId;
  readonly territoryId: P10TerritoryId;
  readonly customerId: string;
  readonly visitStatus: P10FieldVisitStatus;
  readonly explicitlyLinkedToFact: boolean;
}

export interface P10SalesAttributionDimensions {
  readonly customerRef: P10CustomerReference;
  readonly territoryId: P10TerritoryId | null;
  readonly territoryVersionId: P10TerritoryVersionId | null;
  readonly territoryAssignmentId: P10TerritoryAssignmentId | null;
  readonly territoryAssignmentVersionId: P10TerritoryAssignmentVersionId | null;
  readonly territoryLifecycleStatus: P10ReferenceLifecycleState | null;
  readonly currentTerritoryVersionId: P10TerritoryVersionId | null;
  readonly beatId: P10BeatId | null;
  readonly beatVersionId: P10BeatVersionId | null;
  readonly beatLifecycleStatus: P10ReferenceLifecycleState | null;
  readonly currentBeatVersionId: P10BeatVersionId | null;
  readonly beatMembershipId: P10BeatMembershipId | null;
  readonly responsibleEmployeeRef: P10EmployeeAssignmentSubject | null;
  readonly assignmentClassification: P10AssignmentClassification | null;
  readonly visitId: P10FieldVisitId | null;
  readonly visitVersionId: P10FieldVisitVersionId | null;
  readonly visitStatusAtAttribution: P10FieldVisitStatus | null;
  readonly publicationId: P10PublishedPlanId | null;
  readonly publicationVersionId: P10PublishedPlanVersionId | null;
  readonly transactionSource: P10AttributionTransactionSource;
  readonly effectiveInterval: P10ValidTimeRange;
  readonly transactionOccurredAtUtc: P10IsoUtcTimestamp;
  readonly transactionRecordedAtUtc: P10IsoUtcTimestamp;
  readonly transactionPeriodKey: string;
  readonly attributionPeriodKey: string;
  readonly revenueCounted: boolean;
}

export interface P10SalesAttributionDomainRefs {
  readonly p5CustomerRef: P10P5CustomerIntegrationRef;
  readonly p6SalesRef: P10P6SalesAttributionRef | null;
  readonly p8DeliveryRef: P10P8DeliveryIntegrationRef | null;
  readonly p9VanSalesRef: P10P9VanSalesIntegrationRef | null;
  readonly p11WorkforceRef: P10P11WorkforceIntegrationRef | null;
}

// ---------------------------------------------------------------------------
// Consistency Findings (Non-Mutating, Stable IDs, Remediation Class)
// ---------------------------------------------------------------------------

export type P10ConsistencyFindingSeverity = 'INFO' | 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';

export const P10_CONSISTENCY_FINDING_SEVERITIES: readonly P10ConsistencyFindingSeverity[] =
  Object.freeze(['INFO', 'LOW', 'MEDIUM', 'HIGH', 'CRITICAL'] as const);

export type P10RemediationClassification =
  | 'NO_ACTION_INFORMATIONAL'
  | 'DATA_CORRECTION_REQUIRED'
  | 'MANUAL_RECONCILIATION_REQUIRED'
  | 'SOURCE_DOMAIN_REVIEW_REQUIRED'
  | 'BLOCKED_OWNERSHIP_CONFLICT'
  | 'BLOCKED_TENANT_OR_VERSION_MISMATCH';

export const P10_REMEDIATION_CLASSIFICATIONS: readonly P10RemediationClassification[] =
  Object.freeze([
    'NO_ACTION_INFORMATIONAL',
    'DATA_CORRECTION_REQUIRED',
    'MANUAL_RECONCILIATION_REQUIRED',
    'SOURCE_DOMAIN_REVIEW_REQUIRED',
    'BLOCKED_OWNERSHIP_CONFLICT',
    'BLOCKED_TENANT_OR_VERSION_MISMATCH',
  ] as const);

export type P10ConsistencyFindingCode =
  | 'CROSS_TENANT_REFERENCE'
  | 'CONFLICTING_TERRITORY_OWNERSHIP'
  | 'AMBIGUOUS_MULTIPLE_VISITS'
  | 'MISSING_FIELD_VISIT'
  | 'FALSE_STAGE_INFERENCE'
  | 'DUPLICATE_EXTERNAL_FACT'
  | 'DUPLICATE_REVENUE_ATTRIBUTION'
  | 'P9_P6_OWNERSHIP_CONFLICT'
  | 'STALE_TERRITORY_VERSION'
  | 'STALE_BEAT_VERSION'
  | 'STALE_CUSTOMER_REFERENCE'
  | 'UNRESOLVED_P11_EMPLOYEE_REF'
  | 'INVALID_EFFECTIVE_INTERVAL'
  | 'DELAYED_TRANSACTION_RECORDING'
  | 'CROSS_PERIOD_TRANSACTION'
  | 'RETURN_MISSING_ORIGINAL_REF'
  | 'RETURN_CROSS_PERIOD'
  | 'TERRITORY_REASSIGNMENT_HISTORY'
  | 'LEGITIMATE_MULTIPLE_SERVICING';

export interface P10ConsistencyFinding {
  readonly findingId: P10ConsistencyFindingId;
  readonly tenantId: TenantId;
  readonly findingCode: P10ConsistencyFindingCode;
  readonly severity: P10ConsistencyFindingSeverity;
  readonly remediationClassification: P10RemediationClassification;
  readonly sourceDomains: readonly P10IntegrationDomainId[];
  readonly sourceRefs: readonly string[];
  readonly summary: string;
  readonly detectedAtUtc: P10IsoUtcTimestamp;
  readonly mutatesSourceRecords: false;
  readonly autoResolvesConflict: false;
  readonly concludesFraudOrMisconduct: false;
}

// ---------------------------------------------------------------------------
// Attribution Evaluation Input & Record Contracts
// ---------------------------------------------------------------------------

export interface P10SalesAttributionInput {
  readonly tenantId: TenantId;
  readonly tenantSource: P10TenantContextSource;
  readonly stageKind: P10AttributionStageKind;
  readonly scenarioKind: P10AttributionScenarioKind;
  readonly isHistoricalSnapshot: boolean;
  readonly historicalPeriodAdjustmentApproved: boolean;
  readonly delayThresholdSeconds: number;
  readonly delayReason: string | null;
  readonly externalFact: P10AuthoritativeExternalFactRef | null;
  readonly claimedPeerExternalFacts: readonly P10AuthoritativeExternalFactRef[];
  readonly dimensions: P10SalesAttributionDimensions;
  readonly domainRefs: P10SalesAttributionDomainRefs;
  readonly territoryCandidates: readonly P10TerritoryOwnershipCandidate[];
  readonly visitCandidates: readonly P10VisitCandidateRef[];
  readonly evidenceRefs: readonly string[];
  readonly evaluatedAtUtc: P10IsoUtcTimestamp;
  readonly actorId: ActorId;
  readonly actorKind: ActorKind;
  readonly trace: P10TraceContext;
}

export interface P10SalesAttributionEvaluationResult {
  readonly outcome: P10SalesAttributionOutcome;
  readonly scenarioKind: P10AttributionScenarioKind;
  readonly resolvedTerritoryId: P10TerritoryId | null;
  readonly resolvedAssignmentId: P10TerritoryAssignmentId | null;
  readonly resolvedVisitId: P10FieldVisitId | null;
  readonly findings: readonly P10ConsistencyFinding[];
  readonly autoResolvedConflict: false;
  readonly mutatesSourceDomainRecords: false;
}

export interface P10SalesAttributionRecord {
  readonly contractVersion: typeof P10_SALES_ATTRIBUTION_CONTRACT_VERSION;
  readonly attributionId: P10SalesAttributionId;
  readonly attributionVersionId: P10SalesAttributionVersionId;
  readonly supersedesAttributionVersionId: P10SalesAttributionVersionId | null;
  readonly revisionNumber: number;
  readonly decisionStatus: P10AttributionDecisionStatus;
  readonly tenantId: TenantId;
  readonly tenantSource: P10TenantContextSource;
  readonly stageKind: P10AttributionStageKind;
  readonly scenarioKind: P10AttributionScenarioKind;
  readonly outcome: P10SalesAttributionOutcome;
  readonly externalFact: P10AuthoritativeExternalFactRef | null;
  readonly dimensions: P10SalesAttributionDimensions;
  readonly domainRefs: P10SalesAttributionDomainRefs;
  readonly findings: readonly P10ConsistencyFinding[];
  readonly evidenceRefs: readonly string[];
  readonly correctionReason: string | null;
  readonly correctionSourceRef: string | null;
  readonly decisionFingerprint: P10AttributionFingerprint;
  readonly evaluatedAtUtc: P10IsoUtcTimestamp;
  readonly recordedAtUtc: P10IsoUtcTimestamp;
  readonly actorId: ActorId;
  readonly actorKind: ActorKind;
  readonly concurrency: P10ConcurrencyMetadata;
  readonly trace: P10TraceContext;
  readonly preservesOriginalDecision: true;
  readonly preservesEvidenceHistory: true;
  readonly mutatesSourceDomainRecords: false;
  readonly autoResolvedConflict: false;
  readonly infersSaleFromVisitWithoutEvidence: false;
}

export type P10DuplicateAttributionOutcome =
  | 'UNIQUE_EXTERNAL_FACT'
  | 'LEGITIMATE_MULTIPLE_SERVICING'
  | 'DUPLICATE_EXTERNAL_FACT'
  | 'DUPLICATE_REVENUE_ATTRIBUTION';

export interface P10DuplicateAttributionCheckResult {
  readonly outcome: P10DuplicateAttributionOutcome;
  readonly matchedAttributionId: P10SalesAttributionId | null;
  readonly externalFactKey: string;
  readonly reason: string;
}

// ---------------------------------------------------------------------------
// Error & Result Contracts
// ---------------------------------------------------------------------------

export enum P10SalesAttributionErrorCode {
  HostileInput = 'P10SA_HOSTILE_INPUT',
  MalformedInput = 'P10SA_MALFORMED_INPUT',
  UnsupportedContractVersion = 'P10SA_UNSUPPORTED_CONTRACT_VERSION',
  InvalidIdentifier = 'P10SA_INVALID_IDENTIFIER',
  CrossTenantReference = 'P10SA_CROSS_TENANT_REFERENCE',
  OwnershipViolation = 'P10SA_OWNERSHIP_VIOLATION',
  FalseStageInference = 'P10SA_FALSE_STAGE_INFERENCE',
  InvalidEffectiveInterval = 'P10SA_INVALID_EFFECTIVE_INTERVAL',
  TimestampContradiction = 'P10SA_TIMESTAMP_CONTRADICTION',
  StaleOrIneligibleReference = 'P10SA_STALE_OR_INELIGIBLE_REFERENCE',
  ConflictingTerritoryOwnership = 'P10SA_CONFLICTING_TERRITORY_OWNERSHIP',
  P9P6OwnershipConflict = 'P10SA_P9_P6_OWNERSHIP_CONFLICT',
  DuplicateExternalFact = 'P10SA_DUPLICATE_EXTERNAL_FACT',
  DuplicateRevenueAttribution = 'P10SA_DUPLICATE_REVENUE_ATTRIBUTION',
  ReturnMissingOriginalRef = 'P10SA_RETURN_MISSING_ORIGINAL_REF',
  MissingProvenance = 'P10SA_MISSING_PROVENANCE',
  InvalidSupersession = 'P10SA_INVALID_SUPERSESSION',
  SilentHistoryRewrite = 'P10SA_SILENT_HISTORY_REWRITE',
  EvidenceLossForbidden = 'P10SA_EVIDENCE_LOSS_FORBIDDEN',
  FingerprintMismatch = 'P10SA_FINGERPRINT_MISMATCH',
  InvalidFinding = 'P10SA_INVALID_FINDING',
  AuthorityBoundaryViolation = 'P10SA_AUTHORITY_BOUNDARY_VIOLATION',
  AiActorForbidden = 'P10SA_AI_ACTOR_FORBIDDEN',
  FoundationValidationFailed = 'P10SA_FOUNDATION_VALIDATION_FAILED',
}

export interface P10SalesAttributionError {
  readonly code: P10SalesAttributionErrorCode;
  readonly path: string;
  readonly message: string;
}

export type P10SalesAttributionResult<T> =
  | { readonly ok: true; readonly value: T; readonly errors: readonly [] }
  | { readonly ok: false; readonly errors: readonly P10SalesAttributionError[] };
