/**
 * DISTROVA — P5.6: Customer Relationship Profile & Lifecycle Governance Contracts.
 *
 * Schema Version: `p5.6.v1`
 * Workstream: WS-B — Core Relationship Domain
 *
 * CANONICAL OWNERSHIP & REUSE BOUNDARY:
 * - Pure, deterministic, database-agnostic, browser-safe TypeScript contracts ONLY.
 * - Reuses P5.2 `PartyId`, `CustomerId` (string-assignable for P3.7.8/P3.7.9),
 *   `PartyIdentityEvidenceId`, `PartyApprovalEvidenceRecord`, `PartyOwnerDecisionInput`,
 *   `PartyEvidenceVerificationState`, `DISALLOWED_PARTY_PII_FIELDS`,
 *   `PARTY_EVIDENCE_COMPLETENESS_STATES` verbatim.
 * - Reuses P5.4 `CustomerLifecycleStatus` (7 states), `CustomerClass`,
 *   `CUSTOMER_LIFECYCLE_TRANSITIONS` (exact 12 edges), `CUSTOMER_TERMINAL_STATES`,
 *   `CUSTOMER_PROVISIONAL_PERMISSIONS`, `CustomerRelationshipId`,
 *   `CustomerRelationshipHistoryId`, `CustomerRelationshipRecord`,
 *   `CustomerOpenTransactionEvidence`, `CustomerRelationshipTransitionEvent`,
 *   `CustomerRelationshipTransitionRequest`, `RelationshipLifecycleArchNonClaims` verbatim.
 *   ZERO alternative Customer lifecycle or state names created.
 * - Deep-import ONLY — do NOT add to `src/shared/index.ts` (`P414-F03`).
 *
 * STRICT SCOPE BOUNDARIES (P5.6):
 * - ZERO sales posting, stock allocation, delivery execution, credit engine,
 *   receivables/Khata, payment authority, tax/pricing policy, or inventory valuation.
 * - ZERO contact/address master modules (reserved for later sessions).
 * - ZERO arbitrary scoring, rankings, creditworthiness, or payment reliability proofs.
 * - ZERO DB schemas, migrations, repositories, locks, APIs, UI, or durable idempotency claims.
 */

import type { SupplierId } from './catalogue.ts';
import { AiAuthorityLevel } from './constants.ts';
import type {
  CustomerId,
  PartyApprovalEvidenceRecord,
  PartyEvidenceVerificationState,
  PartyIdentityEvidenceId,
  PartyIdentityRecord,
  PartyOwnerDecisionInput,
  PartyProvenanceRecord,
} from './partyIdentityContracts.ts';
import {
  CUSTOMER_LIFECYCLE_TRANSITIONS,
  CUSTOMER_PROVISIONAL_PERMISSIONS,
  CUSTOMER_TERMINAL_STATES,
  RELATIONSHIP_LIFECYCLE_ARCH_NON_CLAIMS,
  type CustomerClass,
  type CustomerLifecycleRule,
  type CustomerLifecycleStatus,
  type CustomerOpenTransactionEvidence,
  type CustomerRelationshipHistoryId,
  type CustomerRelationshipId,
  type CustomerRelationshipRecord,
  type CustomerRelationshipTransitionEvent,
  type CustomerRelationshipTransitionRequest,
  type RelationshipLifecycleArchNonClaims,
} from './relationshipLifecycleArchitectureContracts.ts';
import type { TenantId } from './security.ts';
import type { PartyHoldRestrictionEvidence, SupplierRelationshipRecord } from './supplierRelationshipContracts.ts';
import type { EvidenceCompletenessState, TextDirection } from './unifiedDistributorVisibility.ts';

// ---------------------------------------------------------------------------
// Schema Version, Bounds & Verbatim Re-exports from P5.4
// ---------------------------------------------------------------------------

export const CUSTOMER_RELATIONSHIP_CONTRACT_VERSION = 'p5.6.v1' as const;

export const MAX_CUST_COLLECTION_SIZE = 200 as const;
export const MAX_CUST_TEXT_LENGTH = 256 as const;
export const MAX_CUST_ID_LENGTH = 128 as const;
export const MAX_CUST_NESTING_DEPTH = 12 as const;
export const MAX_CUST_SCANNED_NODES = 5_000 as const;
export const MAX_CUST_DECLARATIONS = 50 as const;
export const MAX_CUST_EVIDENCE_ENTRIES = 50 as const;
export const MAX_CUST_OPERATIONAL_REFS = 100 as const;

// Re-export exact P5.4 Customer lifecycle authority verbatim (zero duplication)
export {
  CUSTOMER_LIFECYCLE_TRANSITIONS,
  CUSTOMER_PROVISIONAL_PERMISSIONS,
  CUSTOMER_TERMINAL_STATES,
  type CustomerClass,
  type CustomerLifecycleRule,
  type CustomerLifecycleStatus,
  type CustomerOpenTransactionEvidence,
  type CustomerRelationshipHistoryId,
  type CustomerRelationshipId,
  type CustomerRelationshipRecord,
  type CustomerRelationshipTransitionEvent,
  type CustomerRelationshipTransitionRequest,
};

// ---------------------------------------------------------------------------
// Explicit Non-Claims (`p5.6.v1` extending `p5.4.v1` / `p5.2.v1`)
// ---------------------------------------------------------------------------

export interface CustomerRelationshipProfileNonClaims extends RelationshipLifecycleArchNonClaims {
  readonly customerRelationshipVersion: typeof CUSTOMER_RELATIONSHIP_CONTRACT_VERSION;
  readonly isCreditworthinessScore: false;
  readonly isPaymentReliabilityProof: false;
  readonly isFinancialRiskRating: false;
  readonly isKhataOrReceivableAuthority: false;
  readonly isSalesOrderAuthority: false;
  readonly isDeliveryExecutionAuthority: false;
  readonly isStockAllocationAuthority: false;
  readonly isPricingOrTaxAuthority: false;
  readonly isInventoryValuationAuthority: false;
  readonly isContactOrAddressMaster: false;
  readonly isAutoMergeEnabled: false;
  readonly isIdentityInferredFromAttributes: false;
  readonly isRuntimeAuthorizationEnforced: false;
  readonly aiAuthorityLevel: AiAuthorityLevel.None;
}

export const CUSTOMER_RELATIONSHIP_PROFILE_NON_CLAIMS: CustomerRelationshipProfileNonClaims =
  Object.freeze({
    ...RELATIONSHIP_LIFECYCLE_ARCH_NON_CLAIMS,
    customerRelationshipVersion: CUSTOMER_RELATIONSHIP_CONTRACT_VERSION,
    isCreditworthinessScore: false,
    isPaymentReliabilityProof: false,
    isFinancialRiskRating: false,
    isKhataOrReceivableAuthority: false,
    isSalesOrderAuthority: false,
    isDeliveryExecutionAuthority: false,
    isStockAllocationAuthority: false,
    isPricingOrTaxAuthority: false,
    isInventoryValuationAuthority: false,
    isContactOrAddressMaster: false,
    isAutoMergeEnabled: false,
    isIdentityInferredFromAttributes: false,
    isRuntimeAuthorizationEnforced: false,
    aiAuthorityLevel: AiAuthorityLevel.None,
  });

// ---------------------------------------------------------------------------
// Error Codes, Severity & Validation Result
// ---------------------------------------------------------------------------

export enum CustomerRelationshipErrorCode {
  MalformedInput = 'CUST_REL_MALFORMED_INPUT',
  UnknownField = 'CUST_REL_UNKNOWN_FIELD',
  PrototypePollutionKey = 'CUST_REL_PROTOTYPE_POLLUTION_KEY',
  AccessorPropertyForbidden = 'CUST_REL_ACCESSOR_PROPERTY_FORBIDDEN',
  CircularReference = 'CUST_REL_CIRCULAR_REFERENCE',
  DepthOrNodeLimitExceeded = 'CUST_REL_DEPTH_OR_NODE_LIMIT_EXCEEDED',
  CollectionLimitExceeded = 'CUST_REL_COLLECTION_LIMIT_EXCEEDED',
  TextLimitExceeded = 'CUST_REL_TEXT_LIMIT_EXCEEDED',
  DisallowedPiiField = 'CUST_REL_DISALLOWED_PII_FIELD',
  InvalidIdentifier = 'CUST_REL_INVALID_IDENTIFIER',
  InvalidClassificationOrSegment = 'CUST_REL_INVALID_CLASSIFICATION_OR_SEGMENT',
  InvalidNonClaims = 'CUST_REL_INVALID_NON_CLAIMS',
  InvalidProvenance = 'CUST_REL_INVALID_PROVENANCE',
  InvalidCompletenessState = 'CUST_REL_INVALID_COMPLETENESS_STATE',
  InvalidEvidenceState = 'CUST_REL_INVALID_EVIDENCE_STATE',
  EvidenceConflicted = 'CUST_REL_EVIDENCE_CONFLICTED',
  EvidenceExpired = 'CUST_REL_EVIDENCE_EXPIRED',
  CrossRoleEvidenceForbidden = 'CUST_REL_CROSS_ROLE_EVIDENCE_FORBIDDEN',
  CrossRoleMutationForbidden = 'CUST_REL_CROSS_ROLE_MUTATION_FORBIDDEN',
  TenantMismatch = 'CUST_REL_TENANT_MISMATCH',
  PartyMismatch = 'CUST_REL_PARTY_MISMATCH',
  CustomerIdentityConflict = 'CUST_REL_IDENTITY_CONFLICT',
  ApprovalSubjectMismatch = 'CUST_REL_APPROVAL_SUBJECT_MISMATCH',
  LifecycleTransitionRejected = 'CUST_REL_LIFECYCLE_TRANSITION_REJECTED',
  PolicyUnresolved = 'CUST_REL_POLICY_UNRESOLVED',
  AuthorityBoundaryViolation = 'CUST_REL_AUTHORITY_BOUNDARY_VIOLATION',
}

export enum CustomerRelationshipSeverity {
  Info = 'INFO',
  Warning = 'WARNING',
  Error = 'ERROR',
  Critical = 'CRITICAL',
}

export interface CustomerRelationshipFinding {
  readonly code: CustomerRelationshipErrorCode;
  readonly severity: CustomerRelationshipSeverity;
  readonly field: string;
  readonly message: string;
}

export interface CustomerRelationshipValidationResult<TValue = true> {
  readonly valid: boolean;
  readonly value: TValue | null;
  readonly findings: readonly CustomerRelationshipFinding[];
  readonly contractVersion: typeof CUSTOMER_RELATIONSHIP_CONTRACT_VERSION;
  readonly nonClaims: CustomerRelationshipProfileNonClaims;
}

// ---------------------------------------------------------------------------
// Customer Profile Sections (Classification, Segment, Metadata, Declarations)
// ---------------------------------------------------------------------------

/**
 * Operational distribution segment — strictly distinct from `CustomerClass`
 * and carrying ZERO credit, payment, or risk scoring semantics.
 */
export type CustomerSegment =
  | 'general_trade'
  | 'modern_trade'
  | 'wholesale_hub'
  | 'institutional_horeca'
  | 'e_commerce'
  | 'sub_distribution'
  | 'seasonal_rural'
  | 'unassigned';

export const CUSTOMER_SEGMENTS: readonly CustomerSegment[] = Object.freeze([
  'general_trade',
  'modern_trade',
  'wholesale_hub',
  'institutional_horeca',
  'e_commerce',
  'sub_distribution',
  'seasonal_rural',
  'unassigned',
]);

export type CustomerBusinessDeclarationType =
  | 'trade_style'
  | 'operating_hours_note'
  | 'service_channel_note'
  | 'tax_declaration_ref'
  | 'license_declaration_ref'
  | 'other';

/**
 * Relationship-scoped descriptive metadata only.
 * Does NOT define contact/address master records or credit/pricing rules.
 */
export interface CustomerRelationshipMetadata {
  readonly displayLabelEn: string;
  readonly displayLabelUr: string | null;
  readonly textDirection: TextDirection;
  readonly territoryCodeRef: string | null;
  readonly routeCodeRef: string | null;
  readonly onboardingChannelRef: string | null;
  readonly isAutomatedSegmentation: false;
  readonly isCreditTier: false;
  readonly isPaymentRiskTier: false;
}

/**
 * Unverified caller/business declarations kept strictly separated from
 * verified evidence and canonical Party identity.
 */
export interface CustomerBusinessDeclaration {
  readonly declarationId: string;
  readonly declarationType: CustomerBusinessDeclarationType;
  readonly declaredValue: string;
  readonly verificationState: PartyEvidenceVerificationState;
  readonly provenance: PartyProvenanceRecord;
  readonly isExternalAuthorityVerified: false;
  readonly isIdentityInferenceSource: false;
}

/**
 * Role-scoped evidence link reusing P5.2 `PartyEvidenceVerificationState`
 * (`UNVERIFIED_SUBMITTED | MISSING | NOT_APPLICABLE | PENDING_MANUAL_REVIEW |
 * MANUALLY_REVIEWED_INTERNAL | CONFLICTED | EXPIRED | REJECTED`).
 */
export interface CustomerRelationshipEvidenceEntry {
  readonly evidenceId: PartyIdentityEvidenceId;
  readonly evidenceCategory:
    | 'profile_evidence'
    | 'manual_review_evidence'
    | 'reactivation_evidence'
    | 'clearance_evidence'
    | 'block_evidence'
    | 'unblock_review_evidence'
    | 'archive_evidence'
    | 'approval_evidence';
  readonly roleScope: 'customer';
  readonly verificationState: PartyEvidenceVerificationState;
  readonly submittedAtIso: string;
  readonly expiresAtIso: string | null;
  readonly isCrossRoleShared: false;
  readonly isExternalAuthorityVerified: false;
}

/**
 * Reference-only operational & future CRM pointers.
 * ZERO mutation authority over Sales, Delivery, Stock, Returns, or Khata/AR.
 */
export interface CustomerOperationalReferenceSet {
  readonly salesOrderRefs: readonly string[];
  readonly vanLoadRefs: readonly string[];
  readonly deliveryOutcomeRefs: readonly string[];
  readonly returnRefs: readonly string[];
  readonly claimRefs: readonly string[];
  readonly activityRefs: readonly string[];
  readonly crmInteractionRefs: readonly string[];
  readonly outletRefs: readonly string[];
  readonly completeness: EvidenceCompletenessState;
  readonly verificationStatus: 'UNVERIFIED_REFERENCE_ONLY';
  readonly duplicatesSalesOrCreditAuthority: false;
  readonly duplicatesDeliveryOrStockAuthority: false;
  readonly isVerifiedByReferenceAlone: false;
}

// ---------------------------------------------------------------------------
// Complete P5.6 Customer Relationship Profile Aggregate (Non-Persistent)
// ---------------------------------------------------------------------------

/**
 * Full WS-B Customer Relationship Profile wrapping the canonical P5.4
 * `CustomerRelationshipRecord` without duplicating Party identity or
 * Supplier authority.
 */
export interface CustomerRelationshipProfileRecord {
  readonly relationship: CustomerRelationshipRecord;
  readonly segment: CustomerSegment;
  readonly metadata: CustomerRelationshipMetadata;
  readonly businessDeclarations: readonly CustomerBusinessDeclaration[];
  readonly evidenceEntries: readonly CustomerRelationshipEvidenceEntry[];
  readonly operationalRefs: CustomerOperationalReferenceSet;
  readonly policyInputs: readonly PartyOwnerDecisionInput[];
  readonly nonClaims: CustomerRelationshipProfileNonClaims;
}

// ---------------------------------------------------------------------------
// Local Uniqueness & Profile Transition Request/Result Contracts
// ---------------------------------------------------------------------------

export interface CustomerRelationshipUniquenessCheckInput {
  readonly tenantId: TenantId;
  readonly candidate: CustomerRelationshipRecord;
  readonly existingRelationships: readonly CustomerRelationshipRecord[];
}

export interface CustomerRelationshipUniquenessResult {
  readonly valid: boolean;
  readonly uniquenessScope: 'LOCAL_CALLER_SUPPLIED_ONLY';
  readonly isDatabaseUnique: false;
  readonly conflictingRelationshipIds: readonly CustomerRelationshipId[];
  readonly findings: readonly CustomerRelationshipFinding[];
}

export interface CustomerRelationshipProfileTransitionRequest {
  readonly currentProfile: CustomerRelationshipProfileRecord;
  readonly transitionRequest: CustomerRelationshipTransitionRequest;
  readonly siblingSupplierRelationship?: SupplierRelationshipRecord | null;
  readonly expectedSupplierId?: SupplierId | null;
  readonly partyHoldEvidenceOverride?: PartyHoldRestrictionEvidence | null;
}

export interface CustomerRelationshipProfileTransitionOutcome {
  readonly event: CustomerRelationshipTransitionEvent;
  readonly supplierRelationshipMutated: false;
  readonly partyStatusMutated: false;
  readonly siblingSupplierStatusBefore: SupplierRelationshipRecord['lifecycleStatus'] | null;
  readonly siblingSupplierStatusAfter: SupplierRelationshipRecord['lifecycleStatus'] | null;
  readonly partyLifecycleStatusBefore: PartyIdentityRecord['lifecycleStatus'];
  readonly partyLifecycleStatusAfter: PartyIdentityRecord['lifecycleStatus'];
  readonly isDurableIdempotency: false;
  readonly isPersistedAuditRecord: false;
  readonly isRuntimeAuthorizationEnforced: false;
}

// Convenience re-export type guard helper for external consumers verifying CustomerId string assignability
export type CustomerIdStringCompatible = CustomerId extends string ? true : false;
export type CustomerApprovalEvidence = PartyApprovalEvidenceRecord;
