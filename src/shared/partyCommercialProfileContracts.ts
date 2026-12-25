/**
 * DISTROVA — P5.12: Commercial Profile & Term Reference Boundaries.
 *
 * Schema Version: `p5.12.v1`
 * Workstream: WS-C — Commercial & History Boundaries
 *
 * CANONICAL OWNERSHIP & REUSE BOUNDARY:
 * - Pure, deterministic, database-agnostic, browser-safe TypeScript contracts ONLY.
 * - Reuses P5.2 `PartyId`, `CustomerId` (string-assignable), `PartyGovernanceNonClaims`,
 *   `PARTY_GOVERNANCE_NON_CLAIMS`, `PARTY_PROVISIONAL_PERMISSIONS`,
 *   `PartyApprovalEvidenceRecord`, `PartyOwnerDecisionInput`, `PartyProvenanceRecord`,
 *   `PartyIdentityRecord`, `DISALLOWED_PARTY_PII_FIELDS`, and
 *   `PARTY_EVIDENCE_COMPLETENESS_STATES` verbatim.
 * - Reuses P5.3 `SupplierRelationshipId`, `SupplierRelationshipRecord`, and
 *   `PartyHoldRestrictionEvidence` verbatim.
 * - Reuses P5.4/P5.6 `CustomerRelationshipId` and `CustomerRelationshipRecord` verbatim.
 * - Reuses P3.9.2 `SUPPORTED_COST_CURRENCY` (`'PKR'`) verbatim (zero invented currency list).
 * - Reuses P4.2 `CreditTermsEvidence` & `SupplierOfferId` (`./procurementContracts.ts`).
 * - Reuses P4.3 `EffectiveDateWindow` (`./supplierIdentityContracts.ts`) and references
 *   P4.3 commercial child records strictly by ID (`P5R-F09`; zero duplication).
 * - Reuses P4.4 `PriceListId` (`./supplierCommercialOfferContracts.ts`).
 * - Reuses `SupplierId` (`./catalogue.ts`) and exact 4-member `EvidenceCompletenessState`
 *   (`./unifiedDistributorVisibility.ts`).
 * - Deep-import ONLY — do NOT add to `src/shared/index.ts` (`P414-F03`).
 *
 * STRICT SCOPE BOUNDARIES (P5.12):
 * - ZERO computed credit limits, balances, discounts, tax rates, interest, or FX conversion.
 * - Non-PKR currency MUST stay `UNRESOLVED_POLICY_REQUIRED` (`P5-OD-13` / `OD-06`).
 * - Historical term snapshots are strictly immutable (no retroactive in-place mutation).
 * - Missing or unratified policies return `UNRESOLVED_POLICY_REQUIRED` (zero defaults).
 * - ZERO DB schemas, migrations, repositories, HTTP APIs, UI, or durable idempotency claims.
 * - ZERO modification to `p5.2.v1`–`p5.11.v1` or P3/P4 authorities.
 * - Preserves `AiAuthorityLevel.None` (`NO_AI`) on `DomainId.CoreDistribution`.
 */

import type { SupplierId } from './catalogue.ts';
import { AiAuthorityLevel } from './constants.ts';
import { SUPPORTED_COST_CURRENCY } from './costEvidenceContracts.ts';
import type {
  CustomerId,
  PartyApprovalEvidenceRecord,
  PartyGovernanceNonClaims,
  PartyId,
  PartyIdentityRecord,
  PartyOwnerDecisionInput,
  PartyProvenanceRecord,
} from './partyIdentityContracts.ts';
import {
  PARTY_GOVERNANCE_NON_CLAIMS,
  PARTY_PROVISIONAL_PERMISSIONS,
} from './partyIdentityContracts.ts';
import type { CreditTermsEvidence, SupplierOfferId } from './procurementContracts.ts';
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
import type { PriceListId } from './supplierCommercialOfferContracts.ts';
import type { EffectiveDateWindow } from './supplierIdentityContracts.ts';
import type {
  PartyHoldRestrictionEvidence,
  SupplierRelationshipId,
  SupplierRelationshipRecord,
} from './supplierRelationshipContracts.ts';
import type { EvidenceCompletenessState } from './unifiedDistributorVisibility.ts';

// ---------------------------------------------------------------------------
// Schema Version, Bounds & Re-exported Canonical Constants
// ---------------------------------------------------------------------------

export const COMMERCIAL_PROFILE_CONTRACT_VERSION = 'p5.12.v1' as const;

export const MAX_COMM_PROFILE_COLLECTION_SIZE = 200 as const;
export const MAX_COMM_PROFILE_TEXT_LENGTH = 256 as const;
export const MAX_COMM_PROFILE_REASON_LENGTH = 512 as const;
export const MAX_COMM_PROFILE_ID_LENGTH = 128 as const;
export const MAX_COMM_PROFILE_NESTING_DEPTH = 12 as const;
export const MAX_COMM_PROFILE_SCANNED_NODES = 5_000 as const;
export const MAX_COMM_PROFILE_CURRENCY_LENGTH = 12 as const;

export { SUPPORTED_COST_CURRENCY };

// ---------------------------------------------------------------------------
// Branded Identifiers (ZERO competing PartyId / SupplierId / CustomerId)
// ---------------------------------------------------------------------------

declare const commercialProfileRefIdBrand: unique symbol;
declare const commercialTermSnapshotIdBrand: unique symbol;
declare const customerTermPlaceholderIdBrand: unique symbol;
declare const commercialProfileTransitionEventIdBrand: unique symbol;

export type CommercialProfileRefId = string & {
  readonly [commercialProfileRefIdBrand]: true;
};
export type CommercialTermSnapshotId = string & {
  readonly [commercialTermSnapshotIdBrand]: true;
};
export type CustomerTermPlaceholderId = string & {
  readonly [customerTermPlaceholderIdBrand]: true;
};
export type CommercialProfileTransitionEventId = string & {
  readonly [commercialProfileTransitionEventIdBrand]: true;
};

export const asCommercialProfileRefId = (v: string): CommercialProfileRefId =>
  v as CommercialProfileRefId;
export const asCommercialTermSnapshotId = (v: string): CommercialTermSnapshotId =>
  v as CommercialTermSnapshotId;
export const asCustomerTermPlaceholderId = (v: string): CustomerTermPlaceholderId =>
  v as CustomerTermPlaceholderId;

// ---------------------------------------------------------------------------
// Explicit Non-Claims (`p5.12.v1` extending `p5.2.v1`)
// ---------------------------------------------------------------------------

export interface CommercialProfileNonClaims extends PartyGovernanceNonClaims {
  readonly commercialProfileVersion: typeof COMMERCIAL_PROFILE_CONTRACT_VERSION;
  readonly isCommercialProfilePersisted: false;
  readonly isCreditEngineOrLimitAuthority: false;
  readonly isPricingOrDiscountEngine: false;
  readonly isBalanceOrLedgerAuthority: false;
  readonly isTaxCalculationAuthority: false;
  readonly isFxConversionPerformed: false;
  readonly isSupplierSelectionAuthority: false;
  readonly isOrderExecutionAuthority: false;
  readonly duplicatesP4CommercialAuthority: false;
  readonly isDurableIdempotency: false;
  readonly isDatabaseUnique: false;
  readonly isRuntimeAuthorizationEnforced: false;
  readonly rolePermissionMatrixVerified: false;
  readonly aiAuthorityLevel: AiAuthorityLevel.None;
}

export const COMMERCIAL_PROFILE_NON_CLAIMS: CommercialProfileNonClaims = Object.freeze({
  ...PARTY_GOVERNANCE_NON_CLAIMS,
  commercialProfileVersion: COMMERCIAL_PROFILE_CONTRACT_VERSION,
  isCommercialProfilePersisted: false,
  isCreditEngineOrLimitAuthority: false,
  isPricingOrDiscountEngine: false,
  isBalanceOrLedgerAuthority: false,
  isTaxCalculationAuthority: false,
  isFxConversionPerformed: false,
  isSupplierSelectionAuthority: false,
  isOrderExecutionAuthority: false,
  duplicatesP4CommercialAuthority: false,
  isDurableIdempotency: false,
  isDatabaseUnique: false,
  isRuntimeAuthorizationEnforced: false,
  rolePermissionMatrixVerified: false,
  aiAuthorityLevel: AiAuthorityLevel.None,
});

// ---------------------------------------------------------------------------
// Error Codes, Severity & Validation Result Envelope
// ---------------------------------------------------------------------------

export enum CommercialProfileErrorCode {
  MalformedInput = 'COMM_PROF_MALFORMED_INPUT',
  UnknownField = 'COMM_PROF_UNKNOWN_FIELD',
  PrototypePollutionKey = 'COMM_PROF_PROTOTYPE_POLLUTION_KEY',
  AccessorPropertyForbidden = 'COMM_PROF_ACCESSOR_PROPERTY_FORBIDDEN',
  CircularReference = 'COMM_PROF_CIRCULAR_REFERENCE',
  DepthOrNodeLimitExceeded = 'COMM_PROF_DEPTH_OR_NODE_LIMIT_EXCEEDED',
  CollectionLimitExceeded = 'COMM_PROF_COLLECTION_LIMIT_EXCEEDED',
  TextLimitExceeded = 'COMM_PROF_TEXT_LIMIT_EXCEEDED',
  DisallowedPiiField = 'COMM_PROF_DISALLOWED_PII_FIELD',
  InvalidIdentifier = 'COMM_PROF_INVALID_IDENTIFIER',
  InvalidScope = 'COMM_PROF_INVALID_SCOPE',
  TenantMismatch = 'COMM_PROF_TENANT_MISMATCH',
  TenantContextUnverified = 'COMM_PROF_TENANT_CONTEXT_UNVERIFIED',
  PartyMismatch = 'COMM_PROF_PARTY_MISMATCH',
  RelationshipMismatch = 'COMM_PROF_RELATIONSHIP_MISMATCH',
  InvalidCurrency = 'COMM_PROF_INVALID_CURRENCY',
  NonPkrPolicyUnresolved = 'COMM_PROF_NON_PKR_POLICY_UNRESOLVED',
  PolicyUnresolved = 'COMM_PROF_POLICY_UNRESOLVED',
  ComputedFinancialClaimForbidden = 'COMM_PROF_COMPUTED_FINANCIAL_CLAIM_FORBIDDEN',
  DuplicateP4AuthorityClaimForbidden = 'COMM_PROF_DUPLICATE_P4_AUTHORITY_CLAIM_FORBIDDEN',
  InvalidCreditTermsEvidence = 'COMM_PROF_INVALID_CREDIT_TERMS_EVIDENCE',
  InvalidCustomerPlaceholder = 'COMM_PROF_INVALID_CUSTOMER_PLACEHOLDER',
  InvalidEffectiveDateRange = 'COMM_PROF_INVALID_EFFECTIVE_DATE_RANGE',
  OverlappingEffectiveWindow = 'COMM_PROF_OVERLAPPING_EFFECTIVE_WINDOW',
  DuplicateProfileRef = 'COMM_PROF_DUPLICATE_PROFILE_REF',
  HistoricalSnapshotImmutable = 'COMM_PROF_HISTORICAL_SNAPSHOT_IMMUTABLE',
  InvalidSnapshotChain = 'COMM_PROF_INVALID_SNAPSHOT_CHAIN',
  InvalidLifecycleState = 'COMM_PROF_INVALID_LIFECYCLE_STATE',
  IllegalLifecycleTransition = 'COMM_PROF_ILLEGAL_LIFECYCLE_TRANSITION',
  SelfTransitionRejected = 'COMM_PROF_SELF_TRANSITION_REJECTED',
  TerminalStateLocked = 'COMM_PROF_TERMINAL_STATE_LOCKED',
  PartyHoldRestricted = 'COMM_PROF_PARTY_HOLD_RESTRICTED',
  PartyTerminalOrSuperseded = 'COMM_PROF_PARTY_TERMINAL_OR_SUPERSEDED',
  PermissionDenied = 'COMM_PROF_PERMISSION_DENIED',
  AiAuthorityForbidden = 'COMM_PROF_AI_AUTHORITY_FORBIDDEN',
  SegregationOfDutiesViolation = 'COMM_PROF_SOD_VIOLATION',
  InvalidApprovalEvidence = 'COMM_PROF_INVALID_APPROVAL_EVIDENCE',
  InvalidVersion = 'COMM_PROF_INVALID_VERSION',
  StaleVersion = 'COMM_PROF_STALE_VERSION',
  TimestampRegression = 'COMM_PROF_TIMESTAMP_REGRESSION',
  ReplayedTransition = 'COMM_PROF_REPLAYED_TRANSITION',
  MissingRequiredEvidence = 'COMM_PROF_MISSING_REQUIRED_EVIDENCE',
  InvalidCompletenessState = 'COMM_PROF_INVALID_COMPLETENESS_STATE',
  InvalidProvenance = 'COMM_PROF_INVALID_PROVENANCE',
  InvalidNonClaims = 'COMM_PROF_INVALID_NON_CLAIMS',
}

export enum CommercialProfileSeverity {
  Info = 'INFO',
  Warning = 'WARNING',
  Error = 'ERROR',
  Critical = 'CRITICAL',
}

export interface CommercialProfileFinding {
  readonly code: CommercialProfileErrorCode;
  readonly severity: CommercialProfileSeverity;
  readonly field: string;
  readonly message: string;
}

export interface CommercialProfileValidationResult<TValue = true> {
  readonly valid: boolean;
  readonly value: TValue | null;
  readonly findings: readonly CommercialProfileFinding[];
  readonly contractVersion: typeof COMMERCIAL_PROFILE_CONTRACT_VERSION;
  readonly nonClaims: CommercialProfileNonClaims;
}

// ---------------------------------------------------------------------------
// Scopes, Policy Topics & Lifecycle Transitions
// ---------------------------------------------------------------------------

export type CommercialProfileScope =
  | {
      readonly scopeKind: 'supplier';
      readonly supplierRelationshipId: SupplierRelationshipId;
      readonly supplierId: SupplierId;
    }
  | {
      readonly scopeKind: 'customer';
      readonly customerRelationshipId: CustomerRelationshipId;
      readonly customerId: CustomerId;
    };

export type CommercialProfileLifecycleStatus =
  | 'draft'
  | 'active'
  | 'suspended'
  | 'superseded'
  | 'archived';

export const COMMERCIAL_PROFILE_TERMINAL_STATES: readonly CommercialProfileLifecycleStatus[] =
  Object.freeze(['superseded', 'archived']);

export interface CommercialProfileTransitionRule {
  readonly from: CommercialProfileLifecycleStatus;
  readonly to: CommercialProfileLifecycleStatus;
  readonly requiredPermission: PermissionCode;
  readonly requiresSegregationOfDuties: boolean;
  readonly blocksOnPartyHold: boolean;
  readonly description: string;
}

export const COMMERCIAL_PROFILE_LIFECYCLE_TRANSITIONS: readonly CommercialProfileTransitionRule[] =
  Object.freeze([
    Object.freeze({
      from: 'draft',
      to: 'active',
      requiredPermission: PARTY_PROVISIONAL_PERMISSIONS.ACTIVATE,
      requiresSegregationOfDuties: true,
      blocksOnPartyHold: true,
      description: 'Activate commercial profile reference boundary with SoD.',
    }),
    Object.freeze({
      from: 'draft',
      to: 'archived',
      requiredPermission: PARTY_PROVISIONAL_PERMISSIONS.WRITE,
      requiresSegregationOfDuties: false,
      blocksOnPartyHold: false,
      description: 'Archive unactivated draft commercial profile reference.',
    }),
    Object.freeze({
      from: 'active',
      to: 'suspended',
      requiredPermission: PARTY_PROVISIONAL_PERMISSIONS.WRITE,
      requiresSegregationOfDuties: false,
      blocksOnPartyHold: false,
      description: 'Suspend commercial profile reference without mutating Party or P4.',
    }),
    Object.freeze({
      from: 'active',
      to: 'superseded',
      requiredPermission: PARTY_PROVISIONAL_PERMISSIONS.REVIEW,
      requiresSegregationOfDuties: true,
      blocksOnPartyHold: false,
      description: 'Supersede active commercial profile reference with a newer version.',
    }),
    Object.freeze({
      from: 'active',
      to: 'archived',
      requiredPermission: PARTY_PROVISIONAL_PERMISSIONS.ARCHIVE,
      requiresSegregationOfDuties: true,
      blocksOnPartyHold: false,
      description: 'Archive active commercial profile reference (terminal).',
    }),
    Object.freeze({
      from: 'suspended',
      to: 'active',
      requiredPermission: PARTY_PROVISIONAL_PERMISSIONS.ACTIVATE,
      requiresSegregationOfDuties: true,
      blocksOnPartyHold: true,
      description: 'Reinstate suspended commercial profile reference with SoD.',
    }),
    Object.freeze({
      from: 'suspended',
      to: 'superseded',
      requiredPermission: PARTY_PROVISIONAL_PERMISSIONS.REVIEW,
      requiresSegregationOfDuties: true,
      blocksOnPartyHold: false,
      description: 'Supersede suspended commercial profile reference.',
    }),
    Object.freeze({
      from: 'suspended',
      to: 'archived',
      requiredPermission: PARTY_PROVISIONAL_PERMISSIONS.ARCHIVE,
      requiresSegregationOfDuties: true,
      blocksOnPartyHold: false,
      description: 'Archive suspended commercial profile reference (terminal).',
    }),
  ]);

export type CommercialCurrencyPolicyState = 'SUPPORTED_PKR' | 'UNRESOLVED_POLICY_REQUIRED';

export type CommercialPolicyResolutionState =
  | 'POLICY_NOT_REQUIRED_REFERENCE_ONLY'
  | 'UNRESOLVED_POLICY_REQUIRED'
  | 'OWNER_RATIFIED_POLICY_REF';

export const COMMERCIAL_PROFILE_UNRESOLVED_TOPICS = Object.freeze([
  'credit_limit_policy',
  'balance_and_receivable_policy',
  'discount_and_rebate_policy',
  'pricing_tier_policy',
  'tax_rate_and_recoverability_policy',
  'non_pkr_fx_conversion_policy',
  'customer_payment_terms_policy',
  'scheme_stacking_policy',
  'overdue_interest_policy',
] as const);

export type CommercialProfileUnresolvedTopic =
  (typeof COMMERCIAL_PROFILE_UNRESOLVED_TOPICS)[number];

export type CustomerTermPlaceholderKind =
  | 'payment_terms_placeholder'
  | 'credit_limit_placeholder'
  | 'discount_tier_placeholder'
  | 'tax_profile_placeholder'
  | 'fx_currency_placeholder'
  | 'scheme_eligibility_placeholder';

export type CommercialSnapshotStatus = 'active' | 'superseded' | 'historical_locked';

// ---------------------------------------------------------------------------
// Reference-Only Commercial Child Sets & Future Customer Placeholders
// ---------------------------------------------------------------------------

/**
 * Reference-only pointers to P4.3 commercial child entities (`P5R-F09`).
 * Zero duplication of P4.3 records.
 */
export interface P43CommercialChildRefSet {
  readonly productMappingRefs: readonly string[];
  readonly preferredDesignationRefs: readonly string[];
  readonly moqPackConstraintRefs: readonly string[];
  readonly leadTimeCommitmentRefs: readonly string[];
  readonly freightChargeEvidenceRefs: readonly string[];
  readonly duplicatesP43Authority: false;
}

/**
 * Placeholder for future customer commercial terms — NEVER computes, enforces,
 * or invents credit limits, discounts, tax rates, or payment days.
 */
export interface CustomerTermPlaceholderRecord {
  readonly placeholderId: CustomerTermPlaceholderId;
  readonly termKind: CustomerTermPlaceholderKind;
  readonly policyResolutionState: 'UNRESOLVED_POLICY_REQUIRED';
  readonly policyInput: PartyOwnerDecisionInput | null;
  readonly note: string;
  readonly isComputedOrEnforced: false;
}

/**
 * Immutable effective-dated snapshot of commercial term references.
 * Historical or superseded snapshots MUST NEVER be mutated in place.
 */
export interface CommercialTermSnapshotRecord {
  readonly snapshotId: CommercialTermSnapshotId;
  readonly profileRefId: CommercialProfileRefId;
  readonly tenantId: TenantId;
  readonly version: number;
  readonly snapshotStatus: CommercialSnapshotStatus;
  readonly supersedesSnapshotId: CommercialTermSnapshotId | null;
  readonly currencyCode: string;
  readonly currencyPolicyState: CommercialCurrencyPolicyState;
  readonly effectiveWindow: EffectiveDateWindow;
  readonly creditTermsEvidence: CreditTermsEvidence | null;
  readonly supplierOfferIds: readonly SupplierOfferId[];
  readonly priceListIds: readonly PriceListId[];
  readonly p43ChildRefs: P43CommercialChildRefSet;
  readonly customerTermPlaceholders: readonly CustomerTermPlaceholderRecord[];
  readonly isImmutableHistoricalSnapshot: true;
  readonly isComputedCreditLimit: false;
  readonly isComputedBalance: false;
  readonly isComputedDiscount: false;
  readonly isComputedTaxRate: false;
  readonly isFxConversionPerformed: false;
  readonly provenance: PartyProvenanceRecord;
}

/**
 * Canonical effective-dated `CommercialProfileRef` boundary record (`p5.12.v1`).
 */
export interface CommercialProfileRefRecord {
  readonly profileRefId: CommercialProfileRefId;
  readonly tenantId: TenantId;
  readonly partyId: PartyId;
  readonly scope: CommercialProfileScope;
  readonly lifecycleStatus: CommercialProfileLifecycleStatus;
  readonly currencyCode: string;
  readonly currencyPolicyState: CommercialCurrencyPolicyState;
  readonly policyResolutionState: CommercialPolicyResolutionState;
  readonly effectiveWindow: EffectiveDateWindow;
  readonly currentSnapshot: CommercialTermSnapshotRecord;
  readonly creditTermsEvidence: CreditTermsEvidence | null;
  readonly supplierOfferIds: readonly SupplierOfferId[];
  readonly priceListIds: readonly PriceListId[];
  readonly p43ChildRefs: P43CommercialChildRefSet;
  readonly customerTermPlaceholders: readonly CustomerTermPlaceholderRecord[];
  readonly completeness: EvidenceCompletenessState;
  readonly unresolvedPolicyInputs: readonly PartyOwnerDecisionInput[];
  readonly version: number;
  readonly provenance: PartyProvenanceRecord;
  readonly nonClaims: CommercialProfileNonClaims;
}

// ---------------------------------------------------------------------------
// Overlap Check, Policy Evaluation, Immutability Check & Lifecycle Requests
// ---------------------------------------------------------------------------

export interface CommercialProfileOverlapCheckResult {
  readonly valid: boolean;
  readonly uniquenessScope: 'LOCAL_CALLER_SUPPLIED_ONLY';
  readonly isDatabaseUnique: false;
  readonly conflictingProfileRefIds: readonly CommercialProfileRefId[];
  readonly findings: readonly CommercialProfileFinding[];
}

export interface CommercialProfilePolicyEvaluationResult {
  readonly status: CommercialPolicyResolutionState;
  readonly currencyPolicyState: CommercialCurrencyPolicyState;
  readonly unresolvedTopics: readonly CommercialProfileUnresolvedTopic[];
  readonly fxConversionAllowed: false;
  readonly inventedDefaultsApplied: false;
  readonly findings: readonly CommercialProfileFinding[];
  readonly nonClaims: CommercialProfileNonClaims;
}

export interface CommercialProfileTransitionRequest {
  readonly currentProfile: CommercialProfileRefRecord;
  readonly partyRecord: PartyIdentityRecord;
  readonly partyHoldEvidence: PartyHoldRestrictionEvidence | null;
  readonly supplierRelationship: SupplierRelationshipRecord | null;
  readonly customerRelationship: CustomerRelationshipRecord | null;
  readonly targetStatus: CommercialProfileLifecycleStatus;
  readonly expectedVersion: number;
  readonly nextVersion: number;
  readonly idempotencyKey: string;
  readonly priorSubmittedIdempotencyKeys: readonly string[];
  readonly reasonDetail: string;
  readonly requiredPermission: PermissionCode;
  readonly submitterActorId: ActorId | null;
  readonly approvalEvidence: PartyApprovalEvidenceRecord | null;
  readonly effectiveAtIso: string;
  readonly referenceTimeIso?: string;
  readonly actor: AuthPrincipal;
  readonly tenantContext: TenantContext;
}

export interface CommercialProfileTransitionEvent {
  readonly eventId: CommercialProfileTransitionEventId;
  readonly tenantId: TenantId;
  readonly profileRefId: CommercialProfileRefId;
  readonly partyId: PartyId;
  readonly scopeKind: 'supplier' | 'customer';
  readonly previousStatus: CommercialProfileLifecycleStatus;
  readonly nextStatus: CommercialProfileLifecycleStatus;
  readonly previousVersion: number;
  readonly nextVersion: number;
  readonly actorId: ActorId;
  readonly actorKind: ActorKind;
  readonly reasonDetail: string;
  readonly idempotencyKey: string;
  readonly effectiveAtIso: string;
  readonly partyStatusMutated: false;
  readonly relationshipStatusMutated: false;
  readonly p4AuthorityMutated: false;
  readonly isDurableIdempotency: false;
  readonly isPersistedAuditRecord: false;
}
