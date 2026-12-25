/**
 * DISTROVA — P5.11: Verification, Duplicate Detection & Authorized Resolution
 * Governance Contracts.
 *
 * Schema Version: `p5.11.v1`
 * Workstream: WS-B — Core Identity Integrity Boundary
 *
 * CANONICAL OWNERSHIP & REUSE BOUNDARY:
 * - Pure, deterministic, database-agnostic, browser-safe TypeScript contracts ONLY.
 * - Reuses P5.2 `PartyId`, `CustomerId`, `PartyApprovalEvidenceRecord`,
 *   `PartyEvidenceVerificationState` (exact 8 states), `PartyGovernanceNonClaims`,
 *   `PARTY_GOVERNANCE_NON_CLAIMS`, `PARTY_PROVISIONAL_PERMISSIONS`,
 *   `PartyIdentityRecord`, `PartyOwnerDecisionInput`, `PartyProvenanceRecord`,
 *   `DISALLOWED_PARTY_PII_FIELDS`, `PARTY_EVIDENCE_COMPLETENESS_STATES` verbatim.
 * - Reuses P4.3 `SupplierId` (`catalogue.ts`), `ExternalTaxVerificationState`,
 *   `EffectiveDateWindow` verbatim.
 * - Reuses P5.3 `PartyHoldRestrictionEvidence` and P5.10 `OutletId` verbatim.
 * - Reuses `AiAuthorityLevel.None` (`NO_AI`) on `DomainId.CoreDistribution`.
 * - Deep-import ONLY — do NOT add to `src/shared/index.ts` (`P414-F03`).
 *
 * STRICT SCOPE BOUNDARIES (P5.11):
 * - ZERO automatic promotion of unverified/submitted evidence to verified.
 * - ZERO external FBR/SECP/tax/legal verification calls (`P5-OD-07` unresolved).
 * - ZERO automatic merging, silent overwrites, silent reassignment, or hard deletes.
 * - Name, phone, address, tax identifier, or fuzzy similarity NEVER prove identity.
 * - AI may emit advisory duplicate-candidate signals ONLY; AI CANNOT verify
 *   evidence, confirm duplicates, or authorize/execute identity resolution.
 * - Ownership-transfer and archival-disposition policies remain UNRESOLVED (`P5-OD-03`).
 * - Dual-`SupplierId` merge tie-breaking remains UNRESOLVED (`P5-OD-09`).
 * - Pure-TS SHA-256 checksum helper remains open (`P5R-F12`); zero `node:crypto`.
 * - ZERO DB schemas, migrations, repositories, locks, APIs, UI, or durable claims.
 */

import type { SupplierId } from './catalogue.ts';
import { AiAuthorityLevel } from './constants.ts';
import type { OutletId } from './outletIdentityContracts.ts';
import {
  PARTY_GOVERNANCE_NON_CLAIMS,
  PARTY_PROVISIONAL_PERMISSIONS,
  type CustomerId,
  type PartyApprovalEvidenceRecord,
  type PartyApprovalSubjectType,
  type PartyEvidenceVerificationState,
  type PartyGovernanceNonClaims,
  type PartyId,
  type PartyIdentityRecord,
  type PartyOwnerDecisionInput,
  type PartyProvenanceRecord,
} from './partyIdentityContracts.ts';
import type {
  ActorId,
  ActorKind,
  AuthPrincipal,
  PermissionCode,
  TenantContext,
  TenantId,
} from './security.ts';
import type {
  EffectiveDateWindow,
  ExternalTaxVerificationState,
} from './supplierIdentityContracts.ts';
import type { PartyHoldRestrictionEvidence } from './supplierRelationshipContracts.ts';
import type { EvidenceCompletenessState } from './unifiedDistributorVisibility.ts';

// ---------------------------------------------------------------------------
// Schema Version & Bounds
// ---------------------------------------------------------------------------

export const PARTY_RESOLUTION_CONTRACT_VERSION = 'p5.11.v1' as const;

export const MAX_RESOLUTION_COLLECTION_SIZE = 200 as const;
export const MAX_RESOLUTION_SIGNALS = 30 as const;
export const MAX_RESOLUTION_TEXT_LENGTH = 256 as const;
export const MAX_RESOLUTION_REASON_LENGTH = 512 as const;
export const MAX_RESOLUTION_ID_LENGTH = 128 as const;
export const MAX_RESOLUTION_NESTING_DEPTH = 12 as const;
export const MAX_RESOLUTION_SCANNED_NODES = 5_000 as const;

// ---------------------------------------------------------------------------
// Branded Identifiers (Does NOT redefine PartyId, SupplierId, CustomerId, OutletId)
// ---------------------------------------------------------------------------

declare const partyTaxEvidenceIdBrand: unique symbol;
declare const partyVerificationRecordIdBrand: unique symbol;
declare const verificationTransitionEventIdBrand: unique symbol;
declare const duplicateCandidateIdBrand: unique symbol;
declare const resolutionProposalIdBrand: unique symbol;
declare const partyIdentityLineageIdBrand: unique symbol;
declare const resolutionTransitionEventIdBrand: unique symbol;

export type PartyTaxEvidenceId = string & { readonly [partyTaxEvidenceIdBrand]: true };
export type PartyVerificationRecordId = string & {
  readonly [partyVerificationRecordIdBrand]: true;
};
export type VerificationTransitionEventId = string & {
  readonly [verificationTransitionEventIdBrand]: true;
};
export type DuplicateCandidateId = string & { readonly [duplicateCandidateIdBrand]: true };
export type ResolutionProposalId = string & { readonly [resolutionProposalIdBrand]: true };
export type PartyIdentityLineageId = string & { readonly [partyIdentityLineageIdBrand]: true };
export type ResolutionTransitionEventId = string & {
  readonly [resolutionTransitionEventIdBrand]: true;
};

// ---------------------------------------------------------------------------
// Explicit Non-Claims (`p5.11.v1` extending `p5.2.v1`)
// ---------------------------------------------------------------------------

export interface PartyResolutionNonClaims extends PartyGovernanceNonClaims {
  readonly partyResolutionVersion: typeof PARTY_RESOLUTION_CONTRACT_VERSION;
  readonly isExternalTaxOrLegalVerificationPerformed: false;
  readonly isAutoPromotionToVerifiedAllowed: false;
  readonly isAutoMergeEnabled: false;
  readonly isFuzzyMatchProofOfIdentity: false;
  readonly isDestructiveDeleteAllowed: false;
  readonly isOwnershipTransferApproved: false;
  readonly isArchivalDispositionPolicyRatified: false;
  readonly isDurableIdempotency: false;
  readonly isPersistedAuditRecord: false;
  readonly isRuntimeAuthorizationEnforced: false;
  readonly aiAuthorityLevel: AiAuthorityLevel.None;
}

export const PARTY_RESOLUTION_NON_CLAIMS: PartyResolutionNonClaims = Object.freeze({
  ...PARTY_GOVERNANCE_NON_CLAIMS,
  partyResolutionVersion: PARTY_RESOLUTION_CONTRACT_VERSION,
  isExternalTaxOrLegalVerificationPerformed: false,
  isAutoPromotionToVerifiedAllowed: false,
  isAutoMergeEnabled: false,
  isFuzzyMatchProofOfIdentity: false,
  isDestructiveDeleteAllowed: false,
  isOwnershipTransferApproved: false,
  isArchivalDispositionPolicyRatified: false,
  isDurableIdempotency: false,
  isPersistedAuditRecord: false,
  isRuntimeAuthorizationEnforced: false,
  aiAuthorityLevel: AiAuthorityLevel.None,
});

// ---------------------------------------------------------------------------
// Error Codes, Severity & Validation Result Envelope
// ---------------------------------------------------------------------------

export enum PartyResolutionErrorCode {
  MalformedInput = 'RES_MALFORMED_INPUT',
  UnknownField = 'RES_UNKNOWN_FIELD',
  PrototypePollutionKey = 'RES_PROTOTYPE_POLLUTION_KEY',
  AccessorPropertyForbidden = 'RES_ACCESSOR_PROPERTY_FORBIDDEN',
  CircularReference = 'RES_CIRCULAR_REFERENCE',
  DepthOrNodeLimitExceeded = 'RES_DEPTH_OR_NODE_LIMIT_EXCEEDED',
  CollectionLimitExceeded = 'RES_COLLECTION_LIMIT_EXCEEDED',
  TextLimitExceeded = 'RES_TEXT_LIMIT_EXCEEDED',
  DisallowedPiiField = 'RES_DISALLOWED_PII_FIELD',
  InvalidIdentifier = 'RES_INVALID_IDENTIFIER',
  InvalidTaxEvidence = 'RES_INVALID_TAX_EVIDENCE',
  ExternalVerificationClaimForbidden = 'RES_EXTERNAL_VERIFICATION_CLAIM_FORBIDDEN',
  InvalidVerificationState = 'RES_INVALID_VERIFICATION_STATE',
  IllegalVerificationTransition = 'RES_ILLEGAL_VERIFICATION_TRANSITION',
  AutoPromotionForbidden = 'RES_AUTO_PROMOTION_FORBIDDEN',
  SelfTransitionRejected = 'RES_SELF_TRANSITION_REJECTED',
  EvidenceConflicted = 'RES_EVIDENCE_CONFLICTED',
  EvidenceExpired = 'RES_EVIDENCE_EXPIRED',
  CrossRoleEvidenceReuseForbidden = 'RES_CROSS_ROLE_EVIDENCE_REUSE_FORBIDDEN',
  InvalidDuplicateCandidate = 'RES_INVALID_DUPLICATE_CANDIDATE',
  CanonicalPairOrderViolation = 'RES_CANONICAL_PAIR_ORDER_VIOLATION',
  InsufficientIdentityProofClaim = 'RES_INSUFFICIENT_IDENTITY_PROOF_CLAIM',
  AutoMergeForbidden = 'RES_AUTO_MERGE_FORBIDDEN',
  InvalidResolutionProposal = 'RES_INVALID_RESOLUTION_PROPOSAL',
  UnauthorizedResolutionOutcome = 'RES_UNAUTHORIZED_RESOLUTION_OUTCOME',
  DestructiveDeleteForbidden = 'RES_DESTRUCTIVE_DELETE_FORBIDDEN',
  OwnershipTransferUnresolved = 'RES_OWNERSHIP_TRANSFER_UNRESOLVED',
  ArchivalDispositionUnresolved = 'RES_ARCHIVAL_DISPOSITION_UNRESOLVED',
  DualSupplierConflictUnresolved = 'RES_DUAL_SUPPLIER_CONFLICT_UNRESOLVED',
  LineageCycleDetected = 'RES_LINEAGE_CYCLE_DETECTED',
  InvalidLineageEdge = 'RES_INVALID_LINEAGE_EDGE',
  TenantMismatch = 'RES_TENANT_MISMATCH',
  TenantContextUnverified = 'RES_TENANT_CONTEXT_UNVERIFIED',
  IdentityMismatch = 'RES_IDENTITY_MISMATCH',
  PartyHoldRestricted = 'RES_PARTY_HOLD_RESTRICTED',
  PartyTerminalOrSuperseded = 'RES_PARTY_TERMINAL_OR_SUPERSEDED',
  PermissionDenied = 'RES_PERMISSION_DENIED',
  AiAuthorityForbidden = 'RES_AI_AUTHORITY_FORBIDDEN',
  SegregationOfDutiesViolation = 'RES_SOD_VIOLATION',
  InvalidApprovalEvidence = 'RES_INVALID_APPROVAL_EVIDENCE',
  InvalidVersion = 'RES_INVALID_VERSION',
  StaleVersion = 'RES_STALE_VERSION',
  TimestampRegression = 'RES_TIMESTAMP_REGRESSION',
  ReplayedOperation = 'RES_REPLAYED_OPERATION',
  InvalidEffectiveDateRange = 'RES_INVALID_EFFECTIVE_DATE_RANGE',
  InvalidProvenance = 'RES_INVALID_PROVENANCE',
  InvalidCompletenessState = 'RES_INVALID_COMPLETENESS_STATE',
  InvalidNonClaims = 'RES_INVALID_NON_CLAIMS',
  MissingRequiredEvidence = 'RES_MISSING_REQUIRED_EVIDENCE',
}

export enum PartyResolutionSeverity {
  Info = 'INFO',
  Warning = 'WARNING',
  Error = 'ERROR',
  Critical = 'CRITICAL',
}

export interface PartyResolutionFinding {
  readonly code: PartyResolutionErrorCode;
  readonly severity: PartyResolutionSeverity;
  readonly field: string;
  readonly message: string;
}

export interface PartyResolutionValidationResult<TValue = true> {
  readonly valid: boolean;
  readonly value: TValue | null;
  readonly findings: readonly PartyResolutionFinding[];
  readonly contractVersion: typeof PARTY_RESOLUTION_CONTRACT_VERSION;
  readonly nonClaims: PartyResolutionNonClaims;
}

// ---------------------------------------------------------------------------
// A. Evidence Verification Governance (Reusing P5.2 & P4.3 States Verbatim)
// ---------------------------------------------------------------------------

export type TaxIdentifierType = 'NTN' | 'STRN' | 'COMPANY_REG' | 'OTHER';

export interface PartyTaxEvidenceRecord {
  readonly taxEvidenceId: PartyTaxEvidenceId;
  readonly tenantId: TenantId;
  readonly partyId: PartyId;
  readonly identifierType: TaxIdentifierType;
  readonly rawIdentifier: string | null;
  readonly jurisdictionCode: string | null;
  readonly verificationState: ExternalTaxVerificationState;
  readonly supersedesTaxEvidenceId: PartyTaxEvidenceId | null;
  readonly isTaxOrLegalVerificationPerformed: false;
  readonly isExternalAuthorityVerified: false;
  readonly isCanonicalIdentity: false;
  readonly policyInput: PartyOwnerDecisionInput;
  readonly provenance: PartyProvenanceRecord;
  readonly nonClaims: PartyResolutionNonClaims;
}

export type VerificationRoleScope = 'party' | 'supplier' | 'customer' | 'outlet';

export interface PartyVerificationRecord {
  readonly verificationRecordId: PartyVerificationRecordId;
  readonly tenantId: TenantId;
  readonly partyId: PartyId;
  readonly roleScope: VerificationRoleScope;
  readonly targetEntityId: string;
  readonly verificationKind:
    | 'identity_document_review'
    | 'tax_declaration_review'
    | 'business_existence_review'
    | 'contact_channel_review'
    | 'outlet_location_review';
  readonly verificationState: PartyEvidenceVerificationState;
  readonly evidenceRefs: readonly string[];
  readonly conflictNote: string | null;
  readonly isExternalAuthorityVerified: false;
  readonly isAutoPromoted: false;
  readonly version: number;
  readonly completeness: EvidenceCompletenessState;
  readonly effectiveWindow: EffectiveDateWindow;
  readonly provenance: PartyProvenanceRecord;
  readonly nonClaims: PartyResolutionNonClaims;
}

export interface VerificationTransitionRule {
  readonly from: PartyEvidenceVerificationState;
  readonly to: PartyEvidenceVerificationState;
  readonly requiredPermission: PermissionCode;
  readonly requiresSegregationOfDuties: boolean;
  readonly requiredApprovalSubjectType: PartyApprovalSubjectType | null;
  readonly requiresReason: true;
  readonly description: string;
}

/**
 * Deterministic verification transition table over P5.2 `PartyEvidenceVerificationState`.
 * NEVER allows automatic promotion (`UNVERIFIED_SUBMITTED -> MANUALLY_REVIEWED_INTERNAL`
 * and `MISSING -> MANUALLY_REVIEWED_INTERNAL` are strictly absent).
 */
export const VERIFICATION_STATE_TRANSITIONS: readonly VerificationTransitionRule[] = Object.freeze([
  Object.freeze({
    from: 'MISSING',
    to: 'UNVERIFIED_SUBMITTED',
    requiredPermission: PARTY_PROVISIONAL_PERMISSIONS.WRITE,
    requiresSegregationOfDuties: false,
    requiredApprovalSubjectType: null,
    requiresReason: true,
    description: 'Record submitted evidence (remains unverified).',
  }),
  Object.freeze({
    from: 'UNVERIFIED_SUBMITTED',
    to: 'PENDING_MANUAL_REVIEW',
    requiredPermission: PARTY_PROVISIONAL_PERMISSIONS.REVIEW,
    requiresSegregationOfDuties: false,
    requiredApprovalSubjectType: null,
    requiresReason: true,
    description: 'Queue submitted evidence for human review.',
  }),
  Object.freeze({
    from: 'UNVERIFIED_SUBMITTED',
    to: 'CONFLICTED',
    requiredPermission: PARTY_PROVISIONAL_PERMISSIONS.REVIEW,
    requiresSegregationOfDuties: false,
    requiredApprovalSubjectType: null,
    requiresReason: true,
    description: 'Flag conflicting submitted evidence.',
  }),
  Object.freeze({
    from: 'UNVERIFIED_SUBMITTED',
    to: 'REJECTED',
    requiredPermission: PARTY_PROVISIONAL_PERMISSIONS.REVIEW,
    requiresSegregationOfDuties: false,
    requiredApprovalSubjectType: null,
    requiresReason: true,
    description: 'Reject invalid or unusable submitted evidence.',
  }),
  Object.freeze({
    from: 'PENDING_MANUAL_REVIEW',
    to: 'MANUALLY_REVIEWED_INTERNAL',
    requiredPermission: PARTY_PROVISIONAL_PERMISSIONS.VERIFICATION_APPROVE,
    requiresSegregationOfDuties: true,
    requiredApprovalSubjectType: 'party_verification',
    requiresReason: true,
    description: 'Approve internal manual review with SoD (NOT external verification).',
  }),
  Object.freeze({
    from: 'PENDING_MANUAL_REVIEW',
    to: 'CONFLICTED',
    requiredPermission: PARTY_PROVISIONAL_PERMISSIONS.REVIEW,
    requiresSegregationOfDuties: false,
    requiredApprovalSubjectType: null,
    requiresReason: true,
    description: 'Mark evidence conflicted during manual review.',
  }),
  Object.freeze({
    from: 'PENDING_MANUAL_REVIEW',
    to: 'REJECTED',
    requiredPermission: PARTY_PROVISIONAL_PERMISSIONS.REVIEW,
    requiresSegregationOfDuties: false,
    requiredApprovalSubjectType: null,
    requiresReason: true,
    description: 'Reject evidence during manual review.',
  }),
  Object.freeze({
    from: 'PENDING_MANUAL_REVIEW',
    to: 'EXPIRED',
    requiredPermission: PARTY_PROVISIONAL_PERMISSIONS.REVIEW,
    requiresSegregationOfDuties: false,
    requiredApprovalSubjectType: null,
    requiresReason: true,
    description: 'Expire evidence pending review.',
  }),
  Object.freeze({
    from: 'MANUALLY_REVIEWED_INTERNAL',
    to: 'CONFLICTED',
    requiredPermission: PARTY_PROVISIONAL_PERMISSIONS.REVIEW,
    requiresSegregationOfDuties: false,
    requiredApprovalSubjectType: null,
    requiresReason: true,
    description: 'Re-open internally reviewed evidence when contradiction emerges.',
  }),
  Object.freeze({
    from: 'MANUALLY_REVIEWED_INTERNAL',
    to: 'EXPIRED',
    requiredPermission: PARTY_PROVISIONAL_PERMISSIONS.REVIEW,
    requiresSegregationOfDuties: false,
    requiredApprovalSubjectType: null,
    requiresReason: true,
    description: 'Mark internally reviewed evidence as expired.',
  }),
  Object.freeze({
    from: 'CONFLICTED',
    to: 'PENDING_MANUAL_REVIEW',
    requiredPermission: PARTY_PROVISIONAL_PERMISSIONS.REVIEW,
    requiresSegregationOfDuties: false,
    requiredApprovalSubjectType: null,
    requiresReason: true,
    description: 'Return conflicted evidence for fresh human reconciliation.',
  }),
  Object.freeze({
    from: 'CONFLICTED',
    to: 'REJECTED',
    requiredPermission: PARTY_PROVISIONAL_PERMISSIONS.REVIEW,
    requiresSegregationOfDuties: false,
    requiredApprovalSubjectType: null,
    requiresReason: true,
    description: 'Reject unresolved conflicted evidence.',
  }),
  Object.freeze({
    from: 'EXPIRED',
    to: 'UNVERIFIED_SUBMITTED',
    requiredPermission: PARTY_PROVISIONAL_PERMISSIONS.WRITE,
    requiresSegregationOfDuties: false,
    requiredApprovalSubjectType: null,
    requiresReason: true,
    description: 'Accept replacement submission for expired evidence (unverified).',
  }),
  Object.freeze({
    from: 'REJECTED',
    to: 'UNVERIFIED_SUBMITTED',
    requiredPermission: PARTY_PROVISIONAL_PERMISSIONS.WRITE,
    requiresSegregationOfDuties: false,
    requiredApprovalSubjectType: null,
    requiresReason: true,
    description: 'Accept replacement submission after rejection (unverified).',
  }),
]);

export interface VerificationTransitionRequest {
  readonly currentRecord: PartyVerificationRecord;
  readonly partyRecord: PartyIdentityRecord;
  readonly targetState: PartyEvidenceVerificationState;
  readonly expectedVersion: number;
  readonly nextVersion: number;
  readonly idempotencyKey: string;
  readonly priorSubmittedIdempotencyKeys: readonly string[];
  readonly reasonDetail: string;
  readonly submitterActorId: ActorId | null;
  readonly approvalEvidence: PartyApprovalEvidenceRecord | null;
  readonly requiredPermission: PermissionCode;
  readonly effectiveAtIso: string;
  readonly referenceTimeIso?: string;
  readonly actor: AuthPrincipal;
  readonly tenantContext: TenantContext;
}

export interface VerificationTransitionEvent {
  readonly eventId: VerificationTransitionEventId;
  readonly tenantId: TenantId;
  readonly verificationRecordId: PartyVerificationRecordId;
  readonly partyId: PartyId;
  readonly roleScope: VerificationRoleScope;
  readonly previousState: PartyEvidenceVerificationState;
  readonly nextState: PartyEvidenceVerificationState;
  readonly previousVersion: number;
  readonly nextVersion: number;
  readonly actorId: ActorId;
  readonly actorKind: ActorKind;
  readonly reasonDetail: string;
  readonly idempotencyKey: string;
  readonly effectiveAtIso: string;
  readonly isExternalAuthorityVerified: false;
  readonly isAutoPromoted: false;
  readonly isDurableIdempotency: false;
  readonly isPersistedAuditRecord: false;
}

// ---------------------------------------------------------------------------
// B. Duplicate Candidate Case Governance (Separate from Canonical Identity)
// ---------------------------------------------------------------------------

export type DuplicateEntityScopeKind = 'party' | 'supplier' | 'customer' | 'outlet';

export interface DuplicateEntityReference {
  readonly scopeKind: DuplicateEntityScopeKind;
  readonly partyId: PartyId;
  readonly supplierId: SupplierId | null;
  readonly customerId: CustomerId | null;
  readonly outletId: OutletId | null;
  readonly canonicalKey: string;
}

export type DuplicateMatchSignalType =
  | 'name_exact_normalized'
  | 'name_fuzzy_similarity'
  | 'phone_shared'
  | 'email_shared'
  | 'address_similarity'
  | 'tax_id_declared_match'
  | 'external_code_match'
  | 'ai_advisory_signal';

export interface DuplicateMatchSignal {
  readonly signalType: DuplicateMatchSignalType;
  readonly evidenceRef: string | null;
  readonly note: string;
  readonly isSufficientIdentityProof: false;
}

export type DuplicateConfidenceBand = 'LOW' | 'MEDIUM' | 'HIGH' | 'UNKNOWN';

export type DuplicateCaseStatus =
  | 'open'
  | 'under_review'
  | 'confirmed_duplicate_pending_resolution'
  | 'dismissed_false_positive'
  | 'escalated_policy_required';

export interface DuplicateCandidateRecord {
  readonly candidateId: DuplicateCandidateId;
  readonly tenantId: TenantId;
  readonly sourceRef: DuplicateEntityReference;
  readonly candidateRef: DuplicateEntityReference;
  readonly signals: readonly DuplicateMatchSignal[];
  readonly confidenceBand: DuplicateConfidenceBand;
  readonly completeness: EvidenceCompletenessState;
  readonly caseStatus: DuplicateCaseStatus;
  readonly reviewerActorId: ActorId | null;
  readonly reviewerDecisionNote: string | null;
  readonly aiAdvisoryOnly: boolean;
  readonly detectedByActorKind: ActorKind;
  readonly isIdentityMerged: false;
  readonly autoMergePerformed: false;
  readonly version: number;
  readonly provenance: PartyProvenanceRecord;
  readonly nonClaims: PartyResolutionNonClaims;
}

// ---------------------------------------------------------------------------
// C. Authorized Resolution (`MergeSplitProposal`) & Acyclic Lineage DAG
// ---------------------------------------------------------------------------

export type ResolutionOutcomeType =
  | 'dismiss_no_action'
  | 'keep_separate_distinct_entities'
  | 'merge_superseded'
  | 'split_superseded'
  | 'escalate_owner_policy'
  | 'ownership_transfer_blocked'
  | 'archival_disposition_blocked'
  | 'destructive_delete_forbidden';

export type ResolutionProposalStatus =
  | 'proposed'
  | 'under_review'
  | 'approved_for_execution'
  | 'rejected'
  | 'expired'
  | 'lineage_recorded';

export type EntityDispositionAction =
  | 'keep_primary'
  | 'reparent'
  | 'supersede'
  | 'preserve_independent'
  | 'reject_conflict';

export interface ResolutionExpectedVersionRef {
  readonly partyId: PartyId;
  readonly expectedVersion: number;
}

export interface ResolutionEntityDisposition {
  readonly entityScope: DuplicateEntityScopeKind;
  readonly entityId: string;
  readonly action: EntityDispositionAction;
  readonly note: string;
}

export interface ResolutionProposalRecord {
  readonly proposalId: ResolutionProposalId;
  readonly tenantId: TenantId;
  readonly duplicateCandidateId: DuplicateCandidateId | null;
  readonly outcomeType: ResolutionOutcomeType;
  readonly status: ResolutionProposalStatus;
  readonly sourcePartyIds: readonly PartyId[];
  readonly targetPartyIds: readonly PartyId[];
  readonly expectedSourceVersions: readonly ResolutionExpectedVersionRef[];
  readonly dispositions: readonly ResolutionEntityDisposition[];
  readonly dualSupplierIdConflict: boolean;
  readonly proposerActorId: ActorId;
  readonly reviewerActorId: ActorId | null;
  readonly executorActorId: ActorId | null;
  readonly approvalEvidence: PartyApprovalEvidenceRecord | null;
  readonly reasonDetail: string;
  readonly expiresAtIso: string | null;
  readonly isDestructiveDelete: false;
  readonly autoMergePerformed: false;
  readonly isOwnershipTransferExecuted: false;
  readonly isSilentOverwritePerformed: false;
  readonly version: number;
  readonly provenance: PartyProvenanceRecord;
  readonly nonClaims: PartyResolutionNonClaims;
}

export interface ResolutionExecutionRequest {
  readonly proposal: ResolutionProposalRecord;
  readonly involvedParties: readonly PartyIdentityRecord[];
  readonly partyHoldEvidences: readonly PartyHoldRestrictionEvidence[];
  readonly existingLineageEdges: readonly PartyIdentityLineageEdge[];
  readonly expectedProposalVersion: number;
  readonly nextProposalVersion: number;
  readonly idempotencyKey: string;
  readonly priorSubmittedIdempotencyKeys: readonly string[];
  readonly reasonDetail: string;
  readonly requiredPermission: PermissionCode;
  readonly effectiveAtIso: string;
  readonly referenceTimeIso?: string;
  readonly actor: AuthPrincipal;
  readonly tenantContext: TenantContext;
}

export interface ResolutionTransitionEvent {
  readonly eventId: ResolutionTransitionEventId;
  readonly tenantId: TenantId;
  readonly proposalId: ResolutionProposalId;
  readonly outcomeType: ResolutionOutcomeType;
  readonly previousStatus: ResolutionProposalStatus;
  readonly nextStatus: ResolutionProposalStatus;
  readonly previousVersion: number;
  readonly nextVersion: number;
  readonly actorId: ActorId;
  readonly actorKind: ActorKind;
  readonly reasonDetail: string;
  readonly idempotencyKey: string;
  readonly effectiveAtIso: string;
  readonly isDestructiveDelete: false;
  readonly autoMergePerformed: false;
  readonly isSilentOverwritePerformed: false;
  readonly isDurableIdempotency: false;
  readonly isPersistedAuditRecord: false;
}

/**
 * Append-only directed acyclic lineage edge (`Party -> Party`).
 * Zero hard deletes; supports compensating split lineage history.
 */
export interface PartyIdentityLineageEdge {
  readonly lineageId: PartyIdentityLineageId;
  readonly tenantId: TenantId;
  readonly proposalId: ResolutionProposalId;
  readonly sourcePartyId: PartyId;
  readonly targetPartyId: PartyId;
  readonly relationKind: 'merged_into' | 'split_into' | 'superseded_by';
  readonly recordedAtIso: string;
  readonly isDestructiveDelete: false;
  readonly isPersistedAuditRecord: false;
}

export interface LineageGraphCheckResult {
  readonly valid: boolean;
  readonly isAcyclic: boolean;
  readonly cyclePartyIds: readonly PartyId[];
  readonly findings: readonly PartyResolutionFinding[];
}
