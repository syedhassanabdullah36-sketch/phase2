/**
 * DISTROVA — P5.9: Scoped Contacts & Representatives Contracts.
 *
 * Schema Version: `p5.9.v1`
 *
 * CANONICAL OWNERSHIP & REUSE BOUNDARY:
 * - Pure, deterministic, database-agnostic, browser-safe TypeScript contracts ONLY.
 * - Reuses P5.2 `PartyId`, `PartyProvenanceRecord`, `PartyGovernanceNonClaims`,
 *   `PARTY_GOVERNANCE_NON_CLAIMS`, `PARTY_OPEN_BLOCKERS`, `PARTY_PROVISIONAL_PERMISSIONS`,
 *   `PartyEvidenceVerificationState`, `PartyApprovalEvidenceRecord`,
 *   `PartyOwnerDecisionInput`, `DISALLOWED_PARTY_PII_FIELDS`,
 *   `PARTY_EVIDENCE_COMPLETENESS_STATES` verbatim.
 * - Reuses P5.3 `SupplierRelationshipId`, `SupplierRelationshipRecord`,
 *   `PartyHoldRestrictionEvidence` verbatim.
 * - Reuses P5.4/P5.6 `CustomerRelationshipId`, `CustomerRelationshipRecord` verbatim.
 * - Reuses P4.3 `EffectiveDateWindow` verbatim.
 * - ZERO `OutletId`, `PartyLocation`, or `Address` master entities (reserved for Session 10).
 * - Deep-import ONLY — do NOT add to `src/shared/index.ts` (`P414-F03`).
 *
 * STRICT SCOPE BOUNDARIES (P5.9):
 * - ZERO global uniqueness on phone or email (supports shared brokers & recycled phones).
 * - ZERO automatic identity merging or identity inference from phone/email.
 * - ZERO legal delegation, signing, purchase-approval, payment, or financial-data authority
 *   implied by any contact or representative designation.
 * - ZERO personal PII storage (`P5-OD-02` remains unresolved).
 * - ZERO live SMS/OTP/email dispatch, encryption, DB schemas, locks, or APIs.
 */

import { AiAuthorityLevel } from './constants.ts';
import {
  PARTY_GOVERNANCE_NON_CLAIMS,
  type PartyApprovalEvidenceRecord,
  type PartyEvidenceVerificationState,
  type PartyGovernanceNonClaims,
  type PartyId,
  type PartyIdentityRecord,
  type PartyOwnerDecisionInput,
  type PartyProvenanceRecord,
} from './partyIdentityContracts.ts';
import type {
  CustomerRelationshipId,
  CustomerRelationshipRecord,
} from './relationshipLifecycleArchitectureContracts.ts';
import type { ActorId, ActorKind, AuthPrincipal, PermissionCode, TenantContext, TenantId } from './security.ts';
import type { EffectiveDateWindow } from './supplierIdentityContracts.ts';
import type {
  PartyHoldRestrictionEvidence,
  SupplierRelationshipId,
  SupplierRelationshipRecord,
} from './supplierRelationshipContracts.ts';
import type { EvidenceCompletenessState, TextDirection } from './unifiedDistributorVisibility.ts';

// ---------------------------------------------------------------------------
// Schema Version & Bounds
// ---------------------------------------------------------------------------

export const PARTY_CONTACT_CONTRACT_VERSION = 'p5.9.v1' as const;

export const MAX_CONTACT_COLLECTION_SIZE = 200 as const;
export const MAX_CONTACT_CHANNELS = 20 as const;
export const MAX_CONTACT_TEXT_LENGTH = 256 as const;
export const MAX_CONTACT_REASON_LENGTH = 512 as const;
export const MAX_CONTACT_ID_LENGTH = 128 as const;
export const MAX_CONTACT_CHANNEL_VALUE_LENGTH = 160 as const;
export const MAX_CONTACT_NESTING_DEPTH = 12 as const;
export const MAX_CONTACT_SCANNED_NODES = 5_000 as const;

// ---------------------------------------------------------------------------
// Branded Identifiers (Does NOT redefine PartyId, SupplierId, or CustomerId)
// ---------------------------------------------------------------------------

declare const contactIdBrand: unique symbol;
declare const partyContactAssociationIdBrand: unique symbol;
declare const contactChannelIdBrand: unique symbol;
declare const representativeDesignationIdBrand: unique symbol;
declare const contactTransitionEventIdBrand: unique symbol;

export type ContactId = string & { readonly [contactIdBrand]: true };
export type PartyContactAssociationId = string & {
  readonly [partyContactAssociationIdBrand]: true;
};
export type ContactChannelId = string & { readonly [contactChannelIdBrand]: true };
export type RepresentativeDesignationId = string & {
  readonly [representativeDesignationIdBrand]: true;
};
export type ContactTransitionEventId = string & {
  readonly [contactTransitionEventIdBrand]: true;
};

// ---------------------------------------------------------------------------
// Explicit Non-Claims (`p5.9.v1`)
// ---------------------------------------------------------------------------

export interface PartyContactNonClaims extends PartyGovernanceNonClaims {
  readonly partyContactVersion: typeof PARTY_CONTACT_CONTRACT_VERSION;
  readonly isContactMasterPersisted: false;
  readonly isPersonalPiiAllowed: false;
  readonly isGlobalPhoneOrEmailUnique: false;
  readonly isAutoMergeEnabled: false;
  readonly isIdentityInferredFromChannel: false;
  readonly isLegalAuthorityProof: false;
  readonly isExternalVerificationPerformed: false;
  readonly isRuntimeEncryptionEnforced: false;
  readonly isRuntimeAuthorizationEnforced: false;
  readonly isDurableIdempotency: false;
  readonly isPersistedAuditRecord: false;
  readonly aiAuthorityLevel: AiAuthorityLevel.None;
}

export const PARTY_CONTACT_NON_CLAIMS: PartyContactNonClaims = Object.freeze({
  ...PARTY_GOVERNANCE_NON_CLAIMS,
  partyContactVersion: PARTY_CONTACT_CONTRACT_VERSION,
  isContactMasterPersisted: false,
  isPersonalPiiAllowed: false,
  isGlobalPhoneOrEmailUnique: false,
  isAutoMergeEnabled: false,
  isIdentityInferredFromChannel: false,
  isLegalAuthorityProof: false,
  isExternalVerificationPerformed: false,
  isRuntimeEncryptionEnforced: false,
  isRuntimeAuthorizationEnforced: false,
  isDurableIdempotency: false,
  isPersistedAuditRecord: false,
  aiAuthorityLevel: AiAuthorityLevel.None,
});

// ---------------------------------------------------------------------------
// Error Codes, Severity & Validation Result
// ---------------------------------------------------------------------------

export enum PartyContactErrorCode {
  MalformedInput = 'CONTACT_MALFORMED_INPUT',
  UnknownField = 'CONTACT_UNKNOWN_FIELD',
  PrototypePollutionKey = 'CONTACT_PROTOTYPE_POLLUTION_KEY',
  AccessorPropertyForbidden = 'CONTACT_ACCESSOR_PROPERTY_FORBIDDEN',
  CircularReference = 'CONTACT_CIRCULAR_REFERENCE',
  DepthOrNodeLimitExceeded = 'CONTACT_DEPTH_OR_NODE_LIMIT_EXCEEDED',
  CollectionLimitExceeded = 'CONTACT_COLLECTION_LIMIT_EXCEEDED',
  TextLimitExceeded = 'CONTACT_TEXT_LIMIT_EXCEEDED',
  DisallowedPiiField = 'CONTACT_DISALLOWED_PII_FIELD',
  InvalidIdentifier = 'CONTACT_INVALID_IDENTIFIER',
  InvalidChannelType = 'CONTACT_INVALID_CHANNEL_TYPE',
  InvalidChannelValue = 'CONTACT_INVALID_CHANNEL_VALUE',
  InvalidCountryCode = 'CONTACT_INVALID_COUNTRY_CODE',
  RecycledOrSharedChannelRisk = 'CONTACT_RECYCLED_OR_SHARED_CHANNEL_RISK',
  SharedChannelDetected = 'CONTACT_SHARED_CHANNEL_DETECTED',
  InvalidVerificationClaim = 'CONTACT_INVALID_VERIFICATION_CLAIM',
  EvidenceConflicted = 'CONTACT_EVIDENCE_CONFLICTED',
  EvidenceExpired = 'CONTACT_EVIDENCE_EXPIRED',
  InvalidLifecycleState = 'CONTACT_INVALID_LIFECYCLE_STATE',
  IllegalLifecycleTransition = 'CONTACT_ILLEGAL_LIFECYCLE_TRANSITION',
  SelfTransitionRejected = 'CONTACT_SELF_TRANSITION_REJECTED',
  TerminalStateLocked = 'CONTACT_TERMINAL_STATE_LOCKED',
  InvalidScope = 'CONTACT_INVALID_SCOPE',
  UnauthorizedScopeExpansion = 'CONTACT_UNAUTHORIZED_SCOPE_EXPANSION',
  CrossPartyAssociationForbidden = 'CONTACT_CROSS_PARTY_ASSOCIATION_FORBIDDEN',
  CrossRoleContagionForbidden = 'CONTACT_CROSS_ROLE_CONTAGION_FORBIDDEN',
  TenantMismatch = 'CONTACT_TENANT_MISMATCH',
  TenantContextUnverified = 'CONTACT_TENANT_CONTEXT_UNVERIFIED',
  PermissionDenied = 'CONTACT_PERMISSION_DENIED',
  AiAuthorityForbidden = 'CONTACT_AI_AUTHORITY_FORBIDDEN',
  SegregationOfDutiesViolation = 'CONTACT_SOD_VIOLATION',
  InvalidApprovalEvidence = 'CONTACT_INVALID_APPROVAL_EVIDENCE',
  InvalidRepresentativeDesignation = 'CONTACT_INVALID_REPRESENTATIVE_DESIGNATION',
  RepresentativeAuthorityClaimForbidden = 'CONTACT_REPRESENTATIVE_AUTHORITY_CLAIM_FORBIDDEN',
  PrimaryContactConflict = 'CONTACT_PRIMARY_CONTACT_CONFLICT',
  DuplicateAssociation = 'CONTACT_DUPLICATE_ASSOCIATION',
  PartyHoldRestricted = 'CONTACT_PARTY_HOLD_RESTRICTED',
  PartyTerminalOrSuperseded = 'CONTACT_PARTY_TERMINAL_OR_SUPERSEDED',
  InvalidEffectiveDateRange = 'CONTACT_INVALID_EFFECTIVE_DATE_RANGE',
  InvalidVersion = 'CONTACT_INVALID_VERSION',
  StaleVersion = 'CONTACT_STALE_VERSION',
  TimestampRegression = 'CONTACT_TIMESTAMP_REGRESSION',
  ReplayedTransition = 'CONTACT_REPLAYED_TRANSITION',
  InvalidProvenance = 'CONTACT_INVALID_PROVENANCE',
  InvalidCompletenessState = 'CONTACT_INVALID_COMPLETENESS_STATE',
  InvalidNonClaims = 'CONTACT_INVALID_NON_CLAIMS',
  MissingRequiredEvidence = 'CONTACT_MISSING_REQUIRED_EVIDENCE',
}

export enum PartyContactSeverity {
  Info = 'INFO',
  Warning = 'WARNING',
  Error = 'ERROR',
  Critical = 'CRITICAL',
}

export interface PartyContactFinding {
  readonly code: PartyContactErrorCode;
  readonly severity: PartyContactSeverity;
  readonly field: string;
  readonly message: string;
}

export interface PartyContactValidationResult<TValue = true> {
  readonly valid: boolean;
  readonly value: TValue | null;
  readonly findings: readonly PartyContactFinding[];
  readonly contractVersion: typeof PARTY_CONTACT_CONTRACT_VERSION;
  readonly nonClaims: PartyContactNonClaims;
}

// ---------------------------------------------------------------------------
// Controlled Contact & Association Lifecycle (`active → ended → archived`)
// ---------------------------------------------------------------------------

/**
 * Matches `P5-ENTITY-AND-DATA-INTEGRITY-MODEL.md:54`.
 * Strictly independent of Party, Supplier, and Customer lifecycles.
 */
export type ContactLifecycleStatus = 'active' | 'ended' | 'archived';

export const CONTACT_TERMINAL_STATES: readonly ContactLifecycleStatus[] = Object.freeze([
  'archived',
]);

export interface ContactLifecycleRule {
  readonly from: ContactLifecycleStatus;
  readonly to: ContactLifecycleStatus;
  readonly requiresReason: true;
  readonly description: string;
}

export const CONTACT_LIFECYCLE_TRANSITIONS: readonly ContactLifecycleRule[] = Object.freeze([
  Object.freeze({
    from: 'active',
    to: 'ended',
    requiresReason: true,
    description: 'End active contact or association while preserving historical record.',
  }),
  Object.freeze({
    from: 'ended',
    to: 'active',
    requiresReason: true,
    description: 'Re-activate ended contact or association with explicit reason & review.',
  }),
  Object.freeze({
    from: 'active',
    to: 'archived',
    requiresReason: true,
    description: 'Archive active contact or association permanently without hard delete.',
  }),
  Object.freeze({
    from: 'ended',
    to: 'archived',
    requiresReason: true,
    description: 'Archive ended contact or association permanently without hard delete.',
  }),
]);

// ---------------------------------------------------------------------------
// Channels & Verification Evidence (`P5R-F05` explicit `countryCode`)
// ---------------------------------------------------------------------------

export type ContactChannelType =
  | 'business_phone'
  | 'business_email'
  | 'whatsapp_business'
  | 'portal_ref';

export interface ContactChannelRecord {
  readonly channelId: ContactChannelId;
  readonly channelType: ContactChannelType;
  readonly rawValue: string;
  readonly normalizedValue: string;
  readonly countryCode: string | null;
  readonly isRecycledOrSharedRisk: boolean;
  readonly verificationState: PartyEvidenceVerificationState;
  readonly verificationEvidenceRef: string | null;
  readonly conflictNote: string | null;
  readonly effectiveWindow: EffectiveDateWindow;
  readonly provenance: PartyProvenanceRecord;
  readonly isExternalVerificationPerformed: false;
  readonly isCanonicalIdentity: false;
  readonly isPersonalPii: false;
}

// ---------------------------------------------------------------------------
// Canonical Contact Identity & Redacted Display-Safe Summary
// ---------------------------------------------------------------------------

export type ContactIdentityClaimStatus = 'DECLARED_UNVERIFIED' | 'MANUALLY_REVIEWED_INTERNAL';

export interface PartyContactRecord {
  readonly contactId: ContactId;
  readonly tenantId: TenantId;
  readonly partyId: PartyId;
  readonly displayNameEn: string;
  readonly displayNameUr: string | null;
  readonly textDirection: TextDirection;
  readonly departmentLabel: string | null;
  readonly roleTitle: string | null;
  readonly identityClaimStatus: ContactIdentityClaimStatus;
  readonly isSeparateLegalParty: false;
  readonly isPersonalPii: false;
  readonly channels: readonly ContactChannelRecord[];
  readonly lifecycleStatus: ContactLifecycleStatus;
  readonly version: number;
  readonly completeness: EvidenceCompletenessState;
  readonly effectiveWindow: EffectiveDateWindow;
  readonly provenance: PartyProvenanceRecord;
  readonly unresolvedPolicyInputs: readonly PartyOwnerDecisionInput[];
  readonly nonClaims: PartyContactNonClaims;
}

export interface RedactedChannelSummary {
  readonly channelId: ContactChannelId;
  readonly channelType: ContactChannelType;
  readonly maskedLabel: string;
  readonly countryCode: string | null;
  readonly isRecycledOrSharedRisk: boolean;
  readonly verificationState: PartyEvidenceVerificationState;
  readonly isSensitiveValueRedacted: true;
}

/**
 * Display-safe summary separating sensitive phone/email values and raw
 * verification evidence references from public/summary representations.
 */
export interface PartyContactDisplaySummary {
  readonly contactId: ContactId;
  readonly tenantId: TenantId;
  readonly partyId: PartyId;
  readonly displayNameEn: string;
  readonly displayNameUr: string | null;
  readonly textDirection: TextDirection;
  readonly departmentLabel: string | null;
  readonly roleTitle: string | null;
  readonly lifecycleStatus: ContactLifecycleStatus;
  readonly identityClaimStatus: ContactIdentityClaimStatus;
  readonly completeness: EvidenceCompletenessState;
  readonly channels: readonly RedactedChannelSummary[];
  readonly containsRawChannelValues: false;
  readonly containsVerificationEvidenceRefs: false;
}

// ---------------------------------------------------------------------------
// Relationship-Scoped Contact Associations (`N:M`, Party / Supplier / Customer)
// ---------------------------------------------------------------------------

export type ContactScopeKind = 'party' | 'supplier' | 'customer';

export type ContactRoleScope =
  | 'general_party'
  | 'supplier_procurement'
  | 'customer_sales'
  | 'finance_billing'
  | 'dispatch'
  | 'executive';

export type ContactAssociationScope =
  | {
      readonly scopeKind: 'party';
      readonly supplierRelationshipId: null;
      readonly customerRelationshipId: null;
    }
  | {
      readonly scopeKind: 'supplier';
      readonly supplierRelationshipId: SupplierRelationshipId;
      readonly customerRelationshipId: null;
    }
  | {
      readonly scopeKind: 'customer';
      readonly supplierRelationshipId: null;
      readonly customerRelationshipId: CustomerRelationshipId;
    };

/**
 * Explicit relationship-scoped binding. Never infers authorization from
 * contact ownership alone. Uses optional `partyLocationRef: string | null`
 * until Session 10 introduces canonical `PartyLocationId` / `OutletId`.
 */
export interface PartyContactAssociationRecord {
  readonly associationId: PartyContactAssociationId;
  readonly tenantId: TenantId;
  readonly contactId: ContactId;
  readonly partyId: PartyId;
  readonly scope: ContactAssociationScope;
  readonly partyLocationRef: string | null;
  readonly roleScope: ContactRoleScope;
  readonly isPrimary: boolean;
  readonly lifecycleStatus: ContactLifecycleStatus;
  readonly version: number;
  readonly effectiveWindow: EffectiveDateWindow;
  readonly provenance: PartyProvenanceRecord;
  readonly grantsRelationshipAuthorizationByDefault: false;
  readonly nonClaims: PartyContactNonClaims;
}

// ---------------------------------------------------------------------------
// Representative Authority Designations (Separate from Contact Identity)
// ---------------------------------------------------------------------------

export type RepresentativeDesignationType =
  | 'primary_contact'
  | 'procurement_representative'
  | 'sales_representative'
  | 'accounts_contact'
  | 'delivery_coordination_contact'
  | 'authorized_business_representative';

export type RepresentativeAuthorizationStatus =
  | 'DECLARED_NOT_AUTHORIZED'
  | 'EVIDENCE_PENDING_REVIEW'
  | 'INTERNALLY_DOCUMENTED'
  | 'REVOKED'
  | 'EXPIRED';

/**
 * Classification / designation ONLY — never proof of legal signing authority,
 * purchase approval, payment authority, financial data access, or mutation right.
 */
export interface RepresentativeDesignationRecord {
  readonly designationId: RepresentativeDesignationId;
  readonly tenantId: TenantId;
  readonly contactId: ContactId;
  readonly partyId: PartyId;
  readonly associationId: PartyContactAssociationId;
  readonly scopeKind: ContactScopeKind;
  readonly designationType: RepresentativeDesignationType;
  readonly authorizationStatus: RepresentativeAuthorizationStatus;
  readonly authorizationEvidenceRef: string | null;
  readonly approvalEvidence: PartyApprovalEvidenceRecord | null;
  readonly effectiveWindow: EffectiveDateWindow;
  readonly lifecycleStatus: ContactLifecycleStatus;
  readonly version: number;
  readonly grantsLegalSigningAuthority: false;
  readonly grantsPurchaseApprovalAuthority: false;
  readonly grantsPaymentAuthority: false;
  readonly grantsFinancialDataAccess: false;
  readonly grantsRecordModificationAuthority: false;
  readonly isExternalDelegationVerified: false;
  readonly provenance: PartyProvenanceRecord;
  readonly nonClaims: PartyContactNonClaims;
}

// ---------------------------------------------------------------------------
// Transition, Exclusivity & Shared-Channel Check Contracts
// ---------------------------------------------------------------------------

export interface ContactLifecycleTransitionRequest {
  readonly currentContact: PartyContactRecord;
  readonly partyRecord: PartyIdentityRecord;
  readonly partyHoldEvidence: PartyHoldRestrictionEvidence | null;
  readonly targetStatus: ContactLifecycleStatus;
  readonly expectedVersion: number;
  readonly nextVersion: number;
  readonly idempotencyKey: string;
  readonly priorSubmittedIdempotencyKeys: readonly string[];
  readonly reasonDetail: string;
  readonly requiredPermission: PermissionCode;
  readonly effectiveAtIso: string;
  readonly referenceTimeIso?: string;
  readonly actor: AuthPrincipal;
  readonly tenantContext: TenantContext;
}

export interface ContactTransitionEvent {
  readonly eventId: ContactTransitionEventId;
  readonly tenantId: TenantId;
  readonly contactId: ContactId;
  readonly partyId: PartyId;
  readonly previousStatus: ContactLifecycleStatus;
  readonly nextStatus: ContactLifecycleStatus;
  readonly previousVersion: number;
  readonly nextVersion: number;
  readonly actorId: ActorId;
  readonly actorKind: ActorKind;
  readonly reasonDetail: string;
  readonly idempotencyKey: string;
  readonly effectiveAtIso: string;
  readonly partyStatusMutated: false;
  readonly supplierRelationshipMutated: false;
  readonly customerRelationshipMutated: false;
  readonly isDurableIdempotency: false;
  readonly isPersistedAuditRecord: false;
}

export interface AssociationLifecycleTransitionRequest {
  readonly currentAssociation: PartyContactAssociationRecord;
  readonly contactRecord: PartyContactRecord;
  readonly partyRecord: PartyIdentityRecord;
  readonly partyHoldEvidence: PartyHoldRestrictionEvidence | null;
  readonly supplierRelationship: SupplierRelationshipRecord | null;
  readonly customerRelationship: CustomerRelationshipRecord | null;
  readonly targetStatus: ContactLifecycleStatus;
  readonly expectedVersion: number;
  readonly nextVersion: number;
  readonly idempotencyKey: string;
  readonly priorSubmittedIdempotencyKeys: readonly string[];
  readonly reasonDetail: string;
  readonly requiredPermission: PermissionCode;
  readonly effectiveAtIso: string;
  readonly referenceTimeIso?: string;
  readonly actor: AuthPrincipal;
  readonly tenantContext: TenantContext;
}

export interface AssociationTransitionEvent {
  readonly eventId: ContactTransitionEventId;
  readonly tenantId: TenantId;
  readonly associationId: PartyContactAssociationId;
  readonly contactId: ContactId;
  readonly partyId: PartyId;
  readonly scopeKind: ContactScopeKind;
  readonly previousStatus: ContactLifecycleStatus;
  readonly nextStatus: ContactLifecycleStatus;
  readonly previousVersion: number;
  readonly nextVersion: number;
  readonly actorId: ActorId;
  readonly actorKind: ActorKind;
  readonly reasonDetail: string;
  readonly idempotencyKey: string;
  readonly effectiveAtIso: string;
  readonly siblingAssociationsMutated: false;
  readonly partyStatusMutated: false;
  readonly supplierRelationshipMutated: false;
  readonly customerRelationshipMutated: false;
  readonly isDurableIdempotency: false;
  readonly isPersistedAuditRecord: false;
}

export interface ContactExclusivityResult {
  readonly valid: boolean;
  readonly uniquenessScope: 'LOCAL_CALLER_SUPPLIED_ONLY';
  readonly isDatabaseUnique: false;
  readonly conflictingAssociationIds: readonly PartyContactAssociationId[];
  readonly findings: readonly PartyContactFinding[];
}

export interface SharedChannelDetectionResult {
  readonly sharedChannelDetected: boolean;
  readonly matchingContactIds: readonly ContactId[];
  readonly autoMergePerformed: false;
  readonly identityInferred: false;
  readonly findings: readonly PartyContactFinding[];
}
