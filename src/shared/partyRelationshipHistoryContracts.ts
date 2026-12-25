/**
 * DISTROVA — P5.13: Relationship Timeline, History & Immutable Snapshot Chain
 * Contracts.
 *
 * Schema Version: `p5.13.v1`
 * Workstream: WS-C — Commercial, History & Evidence Boundaries
 *
 * CANONICAL OWNERSHIP & REUSE BOUNDARY:
 * - Pure, deterministic, database-agnostic, browser-safe TypeScript contracts ONLY.
 * - Reuses P5.2 `PartyId`, `CustomerId` (string-assignable), `PartyIdentityEvidenceId`,
 *   `PartyEvidenceVerificationState`, `PartyGovernanceNonClaims`,
 *   `PARTY_GOVERNANCE_NON_CLAIMS`, `PARTY_PROVISIONAL_PERMISSIONS`,
 *   `PartyApprovalEvidenceRecord`, `PartyProvenanceRecord`, `PartyIdentityRecord`,
 *   `DISALLOWED_PARTY_PII_FIELDS`, and `PARTY_EVIDENCE_COMPLETENESS_STATES` verbatim.
 * - Reuses P5.3 `SupplierRelationshipId`, `SupplierRelationshipRecord`, and
 *   `PartyHoldRestrictionEvidence` verbatim.
 * - Reuses P5.4/P5.6 `CustomerRelationshipId` and `CustomerRelationshipRecord` verbatim.
 * - Reuses P5.9 `ContactId`, `PartyContactAssociationId`, `RepresentativeDesignationId`.
 * - Reuses P5.10 `OutletId` verbatim.
 * - Reuses P5.11 `PartyVerificationRecordId`, `PartyIdentityLineageId`,
 *   `DuplicateCandidateId`, `ResolutionProposalId` verbatim.
 * - Reuses P5.12 `CommercialProfileRefId`, `CommercialTermSnapshotId` verbatim.
 * - Reuses `SupplierId` (`./catalogue.ts`), `EffectiveDateWindow`
 *   (`./supplierIdentityContracts.ts`), `EvidenceCompletenessState`
 *   (`./unifiedDistributorVisibility.ts`), and `AiAuthorityLevel.None` (`NO_AI`).
 * - Deep-import ONLY — do NOT add to `src/shared/index.ts` (`P414-F03`).
 *
 * STRICT SCOPE BOUNDARIES (P5.13):
 * - Combines the approved `P5-20-SESSION-ENGINEERING-PLAN.md` Session 13
 *   `RelationshipVersionSnapshot` chain (effective-dated `asOfIso` lookup and
 *   tamper-evident canonical ASCII JSON SHA-256 payload hash — resolving `P5R-F12`
 *   inside P5.13 without `node:crypto`) with traceable relationship interactions,
 *   evidence references, deterministic timeline ordering (occurrence vs recording
 *   time + late-arriving records + uncertain dates), and traceable historical
 *   corrections.
 * - ZERO competing event bus, audit engine, approval engine, or evidence authority.
 * - ZERO DB schemas, migrations, repositories, APIs, UI, or durable claims.
 * - `isPersistedAuditRecord: false`, `isDurableIdempotency: false`,
 *   `isImmutableDatabaseStorage: false`, `rolePermissionMatrixVerified: false`.
 * - An evidence reference NEVER implies the underlying claim is verified.
 * - AI (`ActorKind.AiAgent`) may flag advisory summaries or candidate links ONLY;
 *   AI CANNOT verify evidence, record authoritative snapshots, or authorize corrections.
 * - ZERO financial, commercial, performance, profitability, creditworthiness, or
 *   relationship-quality claims.
 * - ZERO modification to `p5.2.v1`–`p5.12.v1` or P3/P4 authorities.
 */

import type { SupplierId } from './catalogue.ts';
import { AiAuthorityLevel } from './constants.ts';
import type { OutletId } from './outletIdentityContracts.ts';
import type {
  CommercialProfileRefId,
  CommercialTermSnapshotId,
} from './partyCommercialProfileContracts.ts';
import type {
  ContactId,
  PartyContactAssociationId,
  RepresentativeDesignationId,
} from './partyContactContracts.ts';
import type {
  DuplicateCandidateId,
  PartyIdentityLineageId,
  PartyVerificationRecordId,
  ResolutionProposalId,
} from './partyGovernanceResolutionContracts.ts';
import {
  PARTY_GOVERNANCE_NON_CLAIMS,
  PARTY_PROVISIONAL_PERMISSIONS,
  type CustomerId,
  type PartyApprovalEvidenceRecord,
  type PartyEvidenceVerificationState,
  type PartyGovernanceNonClaims,
  type PartyId,
  type PartyIdentityEvidenceId,
  type PartyIdentityRecord,
  type PartyProvenanceRecord,
} from './partyIdentityContracts.ts';
import type {
  CustomerRelationshipId,
  CustomerRelationshipRecord,
} from './relationshipLifecycleArchitectureContracts.ts';
import type {
  ActorId,
  ActorKind,
  AuthPrincipal,
  PermissionCode,
  TenantContext,
  TenantId,
} from './security.ts';
import type { EffectiveDateWindow } from './supplierIdentityContracts.ts';
import type {
  PartyHoldRestrictionEvidence,
  SupplierRelationshipId,
  SupplierRelationshipRecord,
} from './supplierRelationshipContracts.ts';
import type { EvidenceCompletenessState } from './unifiedDistributorVisibility.ts';

// ---------------------------------------------------------------------------
// Schema Version & Bounds
// ---------------------------------------------------------------------------

export const RELATIONSHIP_HISTORY_CONTRACT_VERSION = 'p5.13.v1' as const;

export const MAX_HISTORY_COLLECTION_SIZE = 500 as const;
export const MAX_HISTORY_TEXT_LENGTH = 256 as const;
export const MAX_HISTORY_SUBJECT_LENGTH = 200 as const;
export const MAX_HISTORY_SUMMARY_LENGTH = 512 as const;
export const MAX_HISTORY_REASON_LENGTH = 512 as const;
export const MAX_HISTORY_ID_LENGTH = 128 as const;
export const MAX_HISTORY_NESTING_DEPTH = 12 as const;
export const MAX_HISTORY_SCANNED_NODES = 5_000 as const;
export const MAX_HISTORY_EVIDENCE_REFS = 30 as const;
export const MAX_HISTORY_CHANGE_SUMMARIES = 50 as const;
export const MAX_HISTORY_PAYLOAD_BYTES = 32_768 as const;

export { PARTY_PROVISIONAL_PERMISSIONS };

// ---------------------------------------------------------------------------
// Branded Identifiers (ZERO competing PartyId / SupplierId / CustomerId / OutletId)
// ---------------------------------------------------------------------------

declare const relationshipVersionSnapshotIdBrand: unique symbol;
declare const relationshipInteractionIdBrand: unique symbol;
declare const relationshipEvidenceLinkIdBrand: unique symbol;
declare const historicalCorrectionIdBrand: unique symbol;
declare const historicalCorrectionEventIdBrand: unique symbol;

export type RelationshipVersionSnapshotId = string & {
  readonly [relationshipVersionSnapshotIdBrand]: true;
};
export type RelationshipInteractionId = string & {
  readonly [relationshipInteractionIdBrand]: true;
};
export type RelationshipEvidenceLinkId = string & {
  readonly [relationshipEvidenceLinkIdBrand]: true;
};
export type HistoricalCorrectionId = string & {
  readonly [historicalCorrectionIdBrand]: true;
};
export type HistoricalCorrectionEventId = string & {
  readonly [historicalCorrectionEventIdBrand]: true;
};

export const asRelationshipVersionSnapshotId = (v: string): RelationshipVersionSnapshotId =>
  v as RelationshipVersionSnapshotId;
export const asRelationshipInteractionId = (v: string): RelationshipInteractionId =>
  v as RelationshipInteractionId;
export const asRelationshipEvidenceLinkId = (v: string): RelationshipEvidenceLinkId =>
  v as RelationshipEvidenceLinkId;
export const asHistoricalCorrectionId = (v: string): HistoricalCorrectionId =>
  v as HistoricalCorrectionId;

// ---------------------------------------------------------------------------
// Explicit Non-Claims (`p5.13.v1` extending `p5.2.v1`)
// ---------------------------------------------------------------------------

export interface RelationshipHistoryNonClaims extends PartyGovernanceNonClaims {
  readonly relationshipHistoryVersion: typeof RELATIONSHIP_HISTORY_CONTRACT_VERSION;
  readonly isPersistedAuditRecord: false;
  readonly isImmutableDatabaseStorage: false;
  readonly isAppendOnlyStorageGuaranteed: false;
  readonly isDurableIdempotency: false;
  readonly isDatabaseUnique: false;
  readonly isCompetingEventBus: false;
  readonly isCompetingAuditEngine: false;
  readonly isCompetingApprovalEngine: false;
  readonly isCompetingEvidenceAuthority: false;
  readonly isExternalVerificationPerformed: false;
  readonly isFinancialOrCreditClaimGenerated: false;
  readonly isPerformanceOrQualityClaimGenerated: false;
  readonly isRuntimeAuthorizationEnforced: false;
  readonly rolePermissionMatrixVerified: false;
  readonly aiAuthorityLevel: AiAuthorityLevel.None;
}

export const RELATIONSHIP_HISTORY_NON_CLAIMS: RelationshipHistoryNonClaims = Object.freeze({
  ...PARTY_GOVERNANCE_NON_CLAIMS,
  relationshipHistoryVersion: RELATIONSHIP_HISTORY_CONTRACT_VERSION,
  isPersistedAuditRecord: false,
  isImmutableDatabaseStorage: false,
  isAppendOnlyStorageGuaranteed: false,
  isDurableIdempotency: false,
  isDatabaseUnique: false,
  isCompetingEventBus: false,
  isCompetingAuditEngine: false,
  isCompetingApprovalEngine: false,
  isCompetingEvidenceAuthority: false,
  isExternalVerificationPerformed: false,
  isFinancialOrCreditClaimGenerated: false,
  isPerformanceOrQualityClaimGenerated: false,
  isRuntimeAuthorizationEnforced: false,
  rolePermissionMatrixVerified: false,
  aiAuthorityLevel: AiAuthorityLevel.None,
});

// ---------------------------------------------------------------------------
// Error Codes, Severity & Validation Result Envelope
// ---------------------------------------------------------------------------

export enum RelationshipHistoryErrorCode {
  MalformedInput = 'REL_HIST_MALFORMED_INPUT',
  UnknownField = 'REL_HIST_UNKNOWN_FIELD',
  PrototypePollutionKey = 'REL_HIST_PROTOTYPE_POLLUTION_KEY',
  AccessorPropertyForbidden = 'REL_HIST_ACCESSOR_PROPERTY_FORBIDDEN',
  CircularReference = 'REL_HIST_CIRCULAR_REFERENCE',
  DepthOrNodeLimitExceeded = 'REL_HIST_DEPTH_OR_NODE_LIMIT_EXCEEDED',
  CollectionLimitExceeded = 'REL_HIST_COLLECTION_LIMIT_EXCEEDED',
  TextLimitExceeded = 'REL_HIST_TEXT_LIMIT_EXCEEDED',
  PayloadLimitExceeded = 'REL_HIST_PAYLOAD_LIMIT_EXCEEDED',
  DisallowedPiiField = 'REL_HIST_DISALLOWED_PII_FIELD',
  InvalidIdentifier = 'REL_HIST_INVALID_IDENTIFIER',
  InvalidTimestamp = 'REL_HIST_INVALID_TIMESTAMP',
  InvalidOccurrenceTime = 'REL_HIST_INVALID_OCCURRENCE_TIME',
  FabricatedTimestampForbidden = 'REL_HIST_FABRICATED_TIMESTAMP_FORBIDDEN',
  InvalidEffectiveWindow = 'REL_HIST_INVALID_EFFECTIVE_WINDOW',
  InvalidScope = 'REL_HIST_INVALID_SCOPE',
  TenantMismatch = 'REL_HIST_TENANT_MISMATCH',
  TenantContextUnverified = 'REL_HIST_TENANT_CONTEXT_UNVERIFIED',
  PartyMismatch = 'REL_HIST_PARTY_MISMATCH',
  RelationshipMismatch = 'REL_HIST_RELATIONSHIP_MISMATCH',
  InvalidInteraction = 'REL_HIST_INVALID_INTERACTION',
  InvalidRecordingState = 'REL_HIST_INVALID_RECORDING_STATE',
  InferredInteractionForbidden = 'REL_HIST_INFERRED_INTERACTION_FORBIDDEN',
  UnsupportedClaimForbidden = 'REL_HIST_UNSUPPORTED_CLAIM_FORBIDDEN',
  InvalidEvidenceRef = 'REL_HIST_INVALID_EVIDENCE_REF',
  UnverifiedClaimImpliedVerified = 'REL_HIST_UNVERIFIED_CLAIM_IMPLIED_VERIFIED',
  ContradictoryEvidenceRef = 'REL_HIST_CONTRADICTORY_EVIDENCE_REF',
  DuplicateEvidenceRef = 'REL_HIST_DUPLICATE_EVIDENCE_REF',
  InvalidPayloadHash = 'REL_HIST_INVALID_PAYLOAD_HASH',
  PayloadHashMismatch = 'REL_HIST_PAYLOAD_HASH_MISMATCH',
  InvalidVersion = 'REL_HIST_INVALID_VERSION',
  VersionGapOrRegression = 'REL_HIST_VERSION_GAP_OR_REGRESSION',
  BrokenPreviousVersionLink = 'REL_HIST_BROKEN_PREVIOUS_VERSION_LINK',
  DuplicateSnapshotId = 'REL_HIST_DUPLICATE_SNAPSHOT_ID',
  DuplicateInteractionId = 'REL_HIST_DUPLICATE_INTERACTION_ID',
  DuplicateCorrectionId = 'REL_HIST_DUPLICATE_CORRECTION_ID',
  TimestampRegression = 'REL_HIST_TIMESTAMP_REGRESSION',
  RetroactiveMutationForbidden = 'REL_HIST_RETROACTIVE_MUTATION_FORBIDDEN',
  InvalidCorrectionTarget = 'REL_HIST_INVALID_CORRECTION_TARGET',
  CorrectionLineageCycle = 'REL_HIST_CORRECTION_LINEAGE_CYCLE',
  ContradictoryCorrection = 'REL_HIST_CONTRADICTORY_CORRECTION',
  StaleExpectedVersion = 'REL_HIST_STALE_EXPECTED_VERSION',
  SilentOverwriteForbidden = 'REL_HIST_SILENT_OVERWRITE_FORBIDDEN',
  DeletionForbidden = 'REL_HIST_DELETION_FORBIDDEN',
  MissingReason = 'REL_HIST_MISSING_REASON',
  MissingRequiredEvidence = 'REL_HIST_MISSING_REQUIRED_EVIDENCE',
  ReplayedRequest = 'REL_HIST_REPLAYED_REQUEST',
  PartyHoldRestricted = 'REL_HIST_PARTY_HOLD_RESTRICTED',
  PermissionDenied = 'REL_HIST_PERMISSION_DENIED',
  AiAuthorityForbidden = 'REL_HIST_AI_AUTHORITY_FORBIDDEN',
  SegregationOfDutiesViolation = 'REL_HIST_SOD_VIOLATION',
  InvalidApprovalEvidence = 'REL_HIST_INVALID_APPROVAL_EVIDENCE',
  InvalidCompletenessState = 'REL_HIST_INVALID_COMPLETENESS_STATE',
  InvalidProvenance = 'REL_HIST_INVALID_PROVENANCE',
  InvalidNonClaims = 'REL_HIST_INVALID_NON_CLAIMS',
  ImmutableStorageClaimForbidden = 'REL_HIST_IMMUTABLE_STORAGE_CLAIM_FORBIDDEN',
  CompetingAuthorityClaimForbidden = 'REL_HIST_COMPETING_AUTHORITY_CLAIM_FORBIDDEN',
}

export enum RelationshipHistorySeverity {
  Info = 'INFO',
  Warning = 'WARNING',
  Error = 'ERROR',
  Critical = 'CRITICAL',
}

export interface RelationshipHistoryFinding {
  readonly code: RelationshipHistoryErrorCode;
  readonly severity: RelationshipHistorySeverity;
  readonly field: string;
  readonly message: string;
}

export interface RelationshipHistoryValidationResult<TValue = true> {
  readonly valid: boolean;
  readonly value: TValue | null;
  readonly findings: readonly RelationshipHistoryFinding[];
  readonly contractVersion: typeof RELATIONSHIP_HISTORY_CONTRACT_VERSION;
  readonly nonClaims: RelationshipHistoryNonClaims;
}

// ---------------------------------------------------------------------------
// Canonical Relationship History Scope (Reuses P5.2 / P5.3 / P5.4 / P5.6)
// ---------------------------------------------------------------------------

export type RelationshipHistoryScope =
  | {
      readonly roleKind: 'supplier';
      readonly supplierRelationshipId: SupplierRelationshipId;
      readonly supplierId: SupplierId;
    }
  | {
      readonly roleKind: 'customer';
      readonly customerRelationshipId: CustomerRelationshipId;
      readonly customerId: CustomerId;
    };

// ---------------------------------------------------------------------------
// Occurrence Time & Uncertainty Semantics (Zero Fabricated Timestamps)
// ---------------------------------------------------------------------------

export type HistoricalTimePrecision =
  | 'exact_iso_utc'
  | 'date_only_utc'
  | 'bounded_window_utc'
  | 'unknown_date';

/**
 * Explicitly distinguishes known exact timestamps from date-only, bounded,
 * or missing/uncertain historical dates. NEVER fabricates timestamps.
 */
export type HistoricalOccurrenceTime =
  | {
      readonly precision: 'exact_iso_utc';
      readonly occurredAtIso: string;
      readonly isInferredOrFabricated: false;
    }
  | {
      readonly precision: 'date_only_utc';
      readonly occurredOnDateUtc: string; // YYYY-MM-DD
      readonly isInferredOrFabricated: false;
    }
  | {
      readonly precision: 'bounded_window_utc';
      readonly earliestIso: string;
      readonly latestIso: string;
      readonly isInferredOrFabricated: false;
    }
  | {
      readonly precision: 'unknown_date';
      readonly uncertaintyReason: string;
      readonly isInferredOrFabricated: false;
    };

// ---------------------------------------------------------------------------
// B. Evidence References (Links to Existing Authorities — Zero Verification Promotion)
// ---------------------------------------------------------------------------

export type RelationshipEvidenceAuthorityKind =
  | 'party_identity_evidence' // P5.2 PartyIdentityEvidenceId
  | 'party_verification_record' // P5.11 PartyVerificationRecordId
  | 'party_lineage_edge' // P5.11 PartyIdentityLineageId
  | 'duplicate_candidate' // P5.11 DuplicateCandidateId
  | 'resolution_proposal' // P5.11 ResolutionProposalId
  | 'commercial_term_snapshot' // P5.12 CommercialTermSnapshotId
  | 'external_document_pointer'; // caller-supplied reference only

export interface RelationshipEvidenceRef {
  readonly linkId: RelationshipEvidenceLinkId;
  readonly tenantId: TenantId;
  readonly partyId: PartyId;
  readonly relationshipRoleKind: 'supplier' | 'customer';
  readonly relationshipId: SupplierRelationshipId | CustomerRelationshipId;
  readonly authorityKind: RelationshipEvidenceAuthorityKind;
  readonly targetEvidenceId:
    | PartyIdentityEvidenceId
    | PartyVerificationRecordId
    | PartyIdentityLineageId
    | DuplicateCandidateId
    | ResolutionProposalId
    | CommercialTermSnapshotId
    | string;
  readonly verificationState: PartyEvidenceVerificationState;
  readonly claimedVerifiedByReference: boolean;
  readonly provenance: PartyProvenanceRecord;
  readonly note: string | null;
  readonly impliesClaimVerified: false;
  readonly isExternalAuthorityVerified: false;
  readonly isCompetingEvidenceAuthority: false;
}

// ---------------------------------------------------------------------------
// A. Relationship Interaction Records (Traceable, Non-Inferred)
// ---------------------------------------------------------------------------

export type RelationshipInteractionType =
  | 'onboarding_discussion'
  | 'commercial_terms_review'
  | 'contact_update_recorded'
  | 'outlet_visit_logged'
  | 'document_submission_logged'
  | 'hold_or_restriction_notice'
  | 'dispute_or_issue_logged'
  | 'service_followup_logged'
  | 'ai_advisory_summary_draft'
  | 'other_documented_event';

export type InteractionRecordingState =
  | 'explicitly_recorded'
  | 'missing'
  | 'unavailable'
  | 'unverified';

export interface RelationshipLinkedEntityRefs {
  readonly contactId: ContactId | null;
  readonly contactAssociationId: PartyContactAssociationId | null;
  readonly representativeDesignationId: RepresentativeDesignationId | null;
  readonly outletId: OutletId | null;
  readonly commercialProfileRefId: CommercialProfileRefId | null;
  readonly commercialTermSnapshotId: CommercialTermSnapshotId | null;
}

export interface RelationshipInteractionRecord {
  readonly interactionId: RelationshipInteractionId;
  readonly tenantId: TenantId;
  readonly partyId: PartyId;
  readonly scope: RelationshipHistoryScope;
  readonly interactionType: RelationshipInteractionType;
  readonly recordingState: InteractionRecordingState;
  readonly subject: string;
  readonly summary: string;
  readonly actorId: ActorId;
  readonly actorKind: ActorKind;
  readonly aiAdvisoryOnly: boolean;
  readonly occurrenceTime: HistoricalOccurrenceTime;
  readonly recordedAtIso: string;
  readonly version: number;
  readonly linkedRefs: RelationshipLinkedEntityRefs;
  readonly evidenceRefs: readonly RelationshipEvidenceRef[];
  readonly completeness: EvidenceCompletenessState;
  readonly provenance: PartyProvenanceRecord;
  readonly isInferredFromAbsence: false;
  readonly isEvidenceVerifiedByAi: false;
  readonly isFinancialOrCreditClaim: false;
  readonly isPersistedAuditRecord: false;
  readonly nonClaims: RelationshipHistoryNonClaims;
}

// ---------------------------------------------------------------------------
// Approved Session 13 Core: Append-Only `RelationshipVersionSnapshot` Chain
// ---------------------------------------------------------------------------

export interface RelationshipVersionSnapshotRecord {
  readonly relationshipVersionId: RelationshipVersionSnapshotId;
  readonly tenantId: TenantId;
  readonly partyId: PartyId;
  readonly scope: RelationshipHistoryScope;
  readonly version: number;
  readonly previousVersionId: RelationshipVersionSnapshotId | null;
  readonly payload: Readonly<Record<string, unknown>>;
  /**
   * Lowercase 64-char SHA-256 hex digest of canonical ASCII JSON serialization
   * of `payload` (pure-TS FIPS 180-4, zero `node:crypto` — resolves `P5R-F12`).
   */
  readonly payloadHash: string;
  readonly changeSummary: readonly string[];
  readonly changedBy: ActorId;
  readonly changedByActorKind: ActorKind;
  readonly approvedBy: ActorId | null;
  readonly approvalEvidence: PartyApprovalEvidenceRecord | null;
  readonly reason: string;
  readonly effectiveAtIso: string;
  readonly recordedAtIso: string;
  readonly effectiveWindow: EffectiveDateWindow;
  readonly evidenceRefs: readonly RelationshipEvidenceRef[];
  readonly completeness: EvidenceCompletenessState;
  readonly isRetroactiveMutation: false;
  readonly isPersistedAuditRecord: false;
  readonly isImmutableDatabaseStorage: false;
  readonly nonClaims: RelationshipHistoryNonClaims;
}

export interface SnapshotChainCheckResult {
  readonly valid: boolean;
  readonly snapshotCount: number;
  readonly headVersionId: RelationshipVersionSnapshotId | null;
  readonly headVersion: number | null;
  readonly isDatabaseUnique: false;
  readonly isPersistedAuditRecord: false;
  readonly findings: readonly RelationshipHistoryFinding[];
}

export interface SnapshotAsOfLookupResult {
  readonly found: boolean;
  readonly asOfIso: string;
  readonly snapshot: RelationshipVersionSnapshotRecord | null;
  readonly resolutionState: 'FOUND' | 'NO_EFFECTIVE_SNAPSHOT' | 'INVALID_INPUT' | 'AMBIGUOUS_OVERLAP';
  readonly findings: readonly RelationshipHistoryFinding[];
}

// ---------------------------------------------------------------------------
// D. Historical Corrections (Traceable Lineage — Zero Silent Overwrite/Delete)
// ---------------------------------------------------------------------------

export type HistoricalCorrectionTargetKind =
  | 'relationship_version_snapshot'
  | 'relationship_interaction'
  | 'historical_correction';

export type HistoricalCorrectionKind =
  | 'factual_amendment'
  | 'timestamp_clarification'
  | 'evidence_link_addition'
  | 'retraction_preserving_original'
  | 'scope_clarification';

export type HistoricalCorrectionStatus = 'proposed' | 'approved_recorded' | 'rejected';

export interface HistoricalCorrectionRecord {
  readonly correctionId: HistoricalCorrectionId;
  readonly tenantId: TenantId;
  readonly partyId: PartyId;
  readonly scope: RelationshipHistoryScope;
  readonly targetKind: HistoricalCorrectionTargetKind;
  readonly originalRecordId: string;
  readonly expectedTargetVersion: number;
  readonly supersedesCorrectionId: HistoricalCorrectionId | null;
  readonly correctionKind: HistoricalCorrectionKind;
  readonly status: HistoricalCorrectionStatus;
  readonly reason: string;
  readonly correctedSummary: string;
  readonly correctedOccurrenceTime: HistoricalOccurrenceTime | null;
  readonly correctedPayloadHash: string | null;
  readonly evidenceRefs: readonly RelationshipEvidenceRef[];
  readonly submitterActorId: ActorId;
  readonly approverActorId: ActorId | null;
  readonly approverActorKind: ActorKind | null;
  readonly approvalEvidence: PartyApprovalEvidenceRecord | null;
  readonly recordedAtIso: string;
  readonly preservesOriginalRecord: true;
  readonly isSilentOverwrite: false;
  readonly isRecordDeleted: false;
  readonly isPersistedAuditRecord: false;
  readonly isImmutableDatabaseStorage: false;
  readonly provenance: PartyProvenanceRecord;
  readonly nonClaims: RelationshipHistoryNonClaims;
}

export interface HistoricalCorrectionRequest {
  readonly correction: HistoricalCorrectionRecord;
  readonly existingCorrections: readonly HistoricalCorrectionRecord[];
  readonly partyRecord: PartyIdentityRecord;
  readonly partyHoldEvidence: PartyHoldRestrictionEvidence | null;
  readonly supplierRelationship: SupplierRelationshipRecord | null;
  readonly customerRelationship: CustomerRelationshipRecord | null;
  readonly actualTargetVersion: number;
  readonly idempotencyKey: string;
  readonly priorSubmittedIdempotencyKeys: readonly string[];
  readonly requiredPermission: PermissionCode;
  readonly referenceTimeIso: string;
  readonly actor: AuthPrincipal;
  readonly tenantContext: TenantContext;
}

export interface HistoricalCorrectionEvent {
  readonly eventId: HistoricalCorrectionEventId;
  readonly tenantId: TenantId;
  readonly correctionId: HistoricalCorrectionId;
  readonly partyId: PartyId;
  readonly originalRecordId: string;
  readonly expectedTargetVersion: number;
  readonly actorId: ActorId;
  readonly actorKind: ActorKind;
  readonly reason: string;
  readonly idempotencyKey: string;
  readonly recordedAtIso: string;
  readonly preservesOriginalRecord: true;
  readonly isSilentOverwrite: false;
  readonly isRecordDeleted: false;
  readonly isDurableIdempotency: false;
  readonly isPersistedAuditRecord: false;
}

// ---------------------------------------------------------------------------
// C. Deterministic Timeline Entry & Assembly Result
// ---------------------------------------------------------------------------

export type RelationshipTimelineEntryKind =
  | 'version_snapshot'
  | 'interaction'
  | 'historical_correction';

export type RelationshipTimelineOrderBasis =
  | 'exact_occurrence_iso'
  | 'date_only_utc'
  | 'bounded_window_earliest_iso'
  | 'unknown_date_recorded_fallback';

export interface RelationshipTimelineEntry {
  readonly entryKind: RelationshipTimelineEntryKind;
  readonly entryId: string;
  readonly tenantId: TenantId;
  readonly partyId: PartyId;
  readonly roleKind: 'supplier' | 'customer';
  readonly relationshipId: SupplierRelationshipId | CustomerRelationshipId;
  readonly orderBasis: RelationshipTimelineOrderBasis;
  readonly sortOccurrenceKey: string;
  readonly recordedAtIso: string;
  readonly isLateArriving: boolean;
  readonly lateArrivalLagMs: number | null;
  readonly isDateUncertain: boolean;
  readonly originalRecordVersion: number | null;
  readonly aiAdvisoryOnly: boolean;
  readonly referencesOriginalId: string | null;
  readonly evidenceCount: number;
  readonly hasUnverifiedEvidenceOnly: boolean;
  readonly isPersistedAuditRecord: false;
}

export interface DeterministicTimelineResult {
  readonly valid: boolean;
  readonly orderingMode: 'occurrence_then_recorded_then_kind_then_id_ascii';
  readonly lateArrivalThresholdMs: number;
  readonly entries: readonly RelationshipTimelineEntry[];
  readonly lateArrivingEntryIds: readonly string[];
  readonly uncertainDateEntryIds: readonly string[];
  readonly isChronologyRewritten: false;
  readonly isPersistedAuditRecord: false;
  readonly findings: readonly RelationshipHistoryFinding[];
}
