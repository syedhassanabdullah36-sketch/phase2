/**
 * DISTROVA — P5.2: Canonical Party Identity & Governance Contracts.
 *
 * Schema Version: `p5.2.v1`
 *
 * CANONICAL OWNERSHIP & REUSE BOUNDARY:
 * - Pure, deterministic, database-agnostic, browser-safe TypeScript contracts ONLY.
 * - Reuses `SupplierId` from `./catalogue.ts` (never duplicates supplier identity).
 * - Reuses `SyncEnvelope`, `SyncConflictPolicy`, `SyncOperationState` from
 *   `./events.ts` (`S01-F01` — NEVER redefines a colliding `SyncEnvelope`).
 * - Reuses exact 4-member `EvidenceCompletenessState` (`COMPLETE | PARTIAL |
 *   MISSING | UNAVAILABLE`) from `./unifiedDistributorVisibility.ts` (`P5R-F07`).
 * - Preserves `domains.ts` `AiAuthorityLevel.None` (`NO_AI`) parity on
 *   `CoreDistribution` (`P5R-F06`).
 * - Resolves `P5R-F02` with narrowly scoped P5-owned `PartyApprovalEvidenceRecord`
 *   and `PartyOwnerDecisionInput` wrappers (zero mutation to `procurementContracts.ts`).
 * - Resolves `P5R-F13` with explicit frozen `PARTY_GOVERNANCE_NON_CLAIMS`.
 * - Keeps `CustomerId` structurally assignable to `string` (`S01-F02`) for
 *   compatibility with `vanLoadPlanningEngine.ts` and `vehicleStockReturnsOffline.ts`.
 * - Deep-import ONLY — do NOT add to `src/shared/index.ts` (`P414-F03`).
 *
 * STRICT SCOPE BOUNDARIES (P5.2):
 * - ZERO Supplier/Customer relationship lifecycle engines.
 * - ZERO Contact/Address management modules.
 * - ZERO duplicate merge/split execution engines.
 * - ZERO DB schemas, migrations, repositories, HTTP routes, UI, or durable audit.
 * - Names, phone numbers, tax IDs, and addresses are NEVER canonical/global PKs.
 */

import type { SupplierId } from './catalogue.ts';
import { AiAuthorityLevel, DatabaseRole, DomainId } from './constants.ts';
import { getDomainManifest } from './domains.ts';
import type {
  SyncConflictPolicy,
  SyncEnvelope,
  SyncOperationState,
} from './events.ts';
import {
  PROCUREMENT_INHERITED_OWNER_DECISIONS,
  type ApprovalLifecycleStatus,
  type PolicyResolutionState,
  type ProcurementOwnerDecisionId,
} from './procurementContracts.ts';
import type { UnresolvedOwnerDecision } from './costingPolicyArchitecture.ts';
import type {
  ActorId,
  ActorKind,
  AuthPrincipal,
  PermissionCode,
  TenantContext,
  TenantId,
} from './security.ts';
import {
  DISALLOWED_SUPPLIER_PII_FIELDS,
  type EffectiveDateWindow,
  type ExternalTaxVerificationState,
  type SuppliedEvidenceProvenance,
} from './supplierIdentityContracts.ts';
import type { EvidenceCompletenessState, VisibilityLocale } from './unifiedDistributorVisibility.ts';

// ---------------------------------------------------------------------------
// Schema Version, Bounds & Reused Constants
// ---------------------------------------------------------------------------

export const PARTY_IDENTITY_CONTRACT_VERSION = 'p5.2.v1' as const;

export const MAX_PARTY_COLLECTION_SIZE = 500 as const;
export const MAX_PARTY_ALIASES = 20 as const;
export const MAX_PARTY_EXTERNAL_IDS = 50 as const;
export const MAX_PARTY_EVIDENCE_ITEMS = 50 as const;
export const MAX_PARTY_ROLE_REFS = 20 as const;
export const MAX_PARTY_TEXT_LENGTH = 256 as const;
export const MAX_PARTY_IDENTIFIER_LENGTH = 128 as const;
export const MAX_PARTY_REASON_LENGTH = 512 as const;
export const MAX_PARTY_NESTING_DEPTH = 12 as const;
export const MAX_PARTY_SCANNED_NODES = 5_000 as const;

/**
 * Exact four-member completeness vocabulary reused verbatim from
 * `src/shared/unifiedDistributorVisibility.ts` (`P5R-F07`).
 */
export const PARTY_EVIDENCE_COMPLETENESS_STATES: readonly EvidenceCompletenessState[] = Object.freeze(
  ['COMPLETE', 'PARTIAL', 'MISSING', 'UNAVAILABLE'] as const satisfies readonly EvidenceCompletenessState[],
);

/**
 * Diagnostic reason codes kept strictly separate from `EvidenceCompletenessState`.
 */
export type PartyCompletenessReasonCode =
  | 'LEGAL_NAME_MISSING'
  | 'IDENTITY_EVIDENCE_MISSING'
  | 'EVIDENCE_UNVERIFIED_ONLY'
  | 'EXTERNAL_ID_CONFLICT'
  | 'EVIDENCE_EXPIRED'
  | 'MISSING_HISTORY'
  | 'POLICY_UNRESOLVED';

/**
 * Extends P4.3 `DISALLOWED_SUPPLIER_PII_FIELDS` across all P5 Party identity
 * contracts without weakening any existing exclusion.
 */
export const DISALLOWED_PARTY_PII_FIELDS: ReadonlySet<string> = new Set([
  ...DISALLOWED_SUPPLIER_PII_FIELDS,
  'motherMaidenName',
  'driversLicense',
  'personalTaxPin',
]);

/**
 * Canonical AI governance parity check against `src/shared/domains.ts` (`P5R-F06`).
 * CoreDistribution MUST remain `AiAuthorityLevel.None` (`NO_AI`).
 */
export const PARTY_CORE_DOMAIN_AI_LEVEL: AiAuthorityLevel = getDomainManifest(
  DomainId.CoreDistribution,
).aiGovernance.level;

// ---------------------------------------------------------------------------
// Explicit Non-Claims (`P5R-F13` + S02-REQ-04)
// ---------------------------------------------------------------------------

export interface PartyGovernanceNonClaims {
  readonly isPartyMasterAuthority: false;
  readonly isCanonicalIdentityAuthority: false;
  readonly isLegalIdentityVerified: false;
  readonly isTaxComplianceVerified: false;
  readonly isCreditApproved: false;
  readonly isFinancialSolvencyVerified: false;
  readonly isPaymentReliabilityVerified: false;
  readonly isAuthorizedToTransact: false;
  readonly isPersisted: false;
  readonly isDatabaseUnique: false;
  readonly isGlobalDuplicateCheckPerformed: false;
  readonly isAuditSinkPersisted: false;
  readonly isAuthorizationEnforced: false;
  readonly rolePermissionMatrixVerified: false;
  readonly isAccountingPolicyRatified: false;
  readonly isProductionReady: false;
  readonly aiAuthorityLevel: AiAuthorityLevel.None;
}

export const PARTY_GOVERNANCE_NON_CLAIMS: PartyGovernanceNonClaims = Object.freeze({
  isPartyMasterAuthority: false,
  isCanonicalIdentityAuthority: false,
  isLegalIdentityVerified: false,
  isTaxComplianceVerified: false,
  isCreditApproved: false,
  isFinancialSolvencyVerified: false,
  isPaymentReliabilityVerified: false,
  isAuthorizedToTransact: false,
  isPersisted: false,
  isDatabaseUnique: false,
  isGlobalDuplicateCheckPerformed: false,
  isAuditSinkPersisted: false,
  isAuthorizationEnforced: false,
  rolePermissionMatrixVerified: false,
  isAccountingPolicyRatified: false,
  isProductionReady: false,
  aiAuthorityLevel: AiAuthorityLevel.None,
});

// ---------------------------------------------------------------------------
// Preserved Inherited Blockers & P5 Owner Decisions
// ---------------------------------------------------------------------------

export type P5OwnerDecisionId =
  | 'P5-OD-01'
  | 'P5-OD-02'
  | 'P5-OD-03'
  | 'P5-OD-04'
  | 'P5-OD-05'
  | 'P5-OD-06'
  | 'P5-OD-07'
  | 'P5-OD-08';

export type PartyAnyOwnerDecisionId = P5OwnerDecisionId | ProcurementOwnerDecisionId;

export const P5_OWNER_DECISION_IDS: readonly P5OwnerDecisionId[] = Object.freeze([
  'P5-OD-01',
  'P5-OD-02',
  'P5-OD-03',
  'P5-OD-04',
  'P5-OD-05',
  'P5-OD-06',
  'P5-OD-07',
  'P5-OD-08',
]);

export const PARTY_INHERITED_OWNER_DECISIONS: readonly UnresolvedOwnerDecision[] =
  PROCUREMENT_INHERITED_OWNER_DECISIONS;

export const PARTY_OPEN_BLOCKERS = Object.freeze([
  'OD-01',
  'OD-02',
  'OD-03',
  'OD-04',
  'OD-05',
  'OD-06',
  'OD-07',
  'OD-08',
  'OD-09',
  'OD-10',
  'P5-OD-01',
  'P5-OD-02',
  'P5-OD-03',
  'P5-OD-04',
  'P5-OD-05',
  'P5-OD-06',
  'P5-OD-07',
  'P5-OD-08',
  'PRODUCTION_BLOCKER_A_NO_SHARED_POSTGRESQL_ACID',
  'PRODUCTION_BLOCKER_B_NO_PERSISTED_IDEMPOTENCY',
  'P3_5_HIGH_01_UNRESOLVED',
  'WAREHOUSE_POSTING_DISABLED',
  'MW_GAP_10_NO_PERSISTED_WAREHOUSE_AUTHORIZATION',
  'P2_4_MIGRATION_RECONCILIATION_HOLD',
  'MASTER_INTEGRATION_I1_I14_HOLD',
  'ROLE_PERMISSION_MATRIX_UNVERIFIED',
  'OBS-P3713-01',
  'OBS-P3713-02',
  'OBS-P3713-03',
  'SUPPLIER_MASTER_AUTHORITY_ABSENT_IN_REPO',
  'NO_GLOBAL_DUPLICATE_INVOICE_AUTHORITY',
  'NO_PERSISTED_AUDIT_SINK',
  'NO_INVOICE_PERSISTENCE_SCHEMA',
  'NO_COST_EVIDENCE_PERSISTENCE_SCHEMA',
  'NO_AP_OR_GL',
  'NO_TAX_DETERMINATION_ENGINE',
  'NO_SUPPLIER_PAYMENT_AUTHORIZATION',
] as const);

/**
 * Provisional permission codes for Party identity governance contract checks.
 * Does NOT verify or activate any production role-permission matrix (`OD-10`/`P5-OD-01`).
 */
export const PARTY_PROVISIONAL_PERMISSIONS = {
  READ: `${DomainId.CoreDistribution}:party:read` as PermissionCode,
  WRITE: `${DomainId.CoreDistribution}:party:write` as PermissionCode,
  REVIEW: `${DomainId.CoreDistribution}:party:review` as PermissionCode,
  ACTIVATE: `${DomainId.CoreDistribution}:party:activate` as PermissionCode,
  HOLD: `${DomainId.CoreDistribution}:party:hold` as PermissionCode,
  RELEASE_HOLD: `${DomainId.CoreDistribution}:party:release_hold` as PermissionCode,
  VERIFICATION_APPROVE: `${DomainId.CoreDistribution}:party:verification_approve` as PermissionCode,
  MERGE_PROPOSE: `${DomainId.CoreDistribution}:party:merge_propose` as PermissionCode,
  MERGE_APPROVE: `${DomainId.CoreDistribution}:party:merge_approve` as PermissionCode,
  SPLIT_PROPOSE: `${DomainId.CoreDistribution}:party:split_propose` as PermissionCode,
  SPLIT_APPROVE: `${DomainId.CoreDistribution}:party:split_approve` as PermissionCode,
  ARCHIVE: `${DomainId.CoreDistribution}:party:archive` as PermissionCode,
} as const;

// ---------------------------------------------------------------------------
// Canonical Branded Identifiers (`CustomerId` stays string-assignable: S01-F02)
// ---------------------------------------------------------------------------

declare const partyIdBrand: unique symbol;
declare const partyAliasIdBrand: unique symbol;
declare const partyExternalIdRecordIdBrand: unique symbol;
declare const partyIdentityEvidenceIdBrand: unique symbol;
declare const partyApprovalIdBrand: unique symbol;
declare const partyRoleLinkIdBrand: unique symbol;
declare const customerIdBrand: unique symbol;
declare const partyAuditEventIdBrand: unique symbol;

export type PartyId = string & { readonly [partyIdBrand]: true };
export type PartyAliasId = string & { readonly [partyAliasIdBrand]: true };
export type PartyExternalIdRecordId = string & { readonly [partyExternalIdRecordIdBrand]: true };
export type PartyIdentityEvidenceId = string & { readonly [partyIdentityEvidenceIdBrand]: true };
export type PartyApprovalId = string & { readonly [partyApprovalIdBrand]: true };
export type PartyRoleLinkId = string & { readonly [partyRoleLinkIdBrand]: true };
/**
 * Structurally assignable to `string` (`S01-F02`) for compatibility with
 * existing `vanLoadPlanningEngine.ts` and `vehicleStockReturnsOffline.ts` consumers.
 */
export type CustomerId = string & { readonly [customerIdBrand]: true };
export type PartyAuditEventId = string & { readonly [partyAuditEventIdBrand]: true };

// ---------------------------------------------------------------------------
// Error Codes, Severity & Validation Result Envelope
// ---------------------------------------------------------------------------

export enum PartyIdentityErrorCode {
  MalformedInput = 'PARTY_MALFORMED_INPUT',
  UnknownField = 'PARTY_UNKNOWN_FIELD',
  PrototypePollutionKey = 'PARTY_PROTOTYPE_POLLUTION_KEY',
  AccessorPropertyForbidden = 'PARTY_ACCESSOR_PROPERTY_FORBIDDEN',
  CircularReference = 'PARTY_CIRCULAR_REFERENCE',
  DepthOrNodeLimitExceeded = 'PARTY_DEPTH_OR_NODE_LIMIT_EXCEEDED',
  CollectionLimitExceeded = 'PARTY_COLLECTION_LIMIT_EXCEEDED',
  TextLimitExceeded = 'PARTY_TEXT_LIMIT_EXCEEDED',
  DisallowedPiiField = 'PARTY_DISALLOWED_PII_FIELD',
  MissingRequiredField = 'PARTY_MISSING_REQUIRED_FIELD',
  InvalidIdentifier = 'PARTY_INVALID_IDENTIFIER',
  UnsafeNormalization = 'PARTY_UNSAFE_NORMALIZATION',
  InvalidClassification = 'PARTY_INVALID_CLASSIFICATION',
  InvalidLifecycleState = 'PARTY_INVALID_LIFECYCLE_STATE',
  InvalidCompletenessState = 'PARTY_INVALID_COMPLETENESS_STATE',
  InvalidNonClaims = 'PARTY_INVALID_NON_CLAIMS',
  SelfParentCycle = 'PARTY_SELF_PARENT_CYCLE',
  TenantMismatch = 'PARTY_TENANT_MISMATCH',
  TenantContextUnverified = 'PARTY_TENANT_CONTEXT_UNVERIFIED',
  PermissionDenied = 'PARTY_PERMISSION_DENIED',
  AiAuthorityForbidden = 'PARTY_AI_AUTHORITY_FORBIDDEN',
  SegregationOfDutiesViolation = 'PARTY_SOD_VIOLATION',
  InvalidExternalIdentifier = 'PARTY_INVALID_EXTERNAL_IDENTIFIER',
  ConflictingExternalIdentifier = 'PARTY_CONFLICTING_EXTERNAL_IDENTIFIER',
  DuplicateRoleReference = 'PARTY_DUPLICATE_ROLE_REFERENCE',
  ClaimedExternalVerificationForbidden = 'PARTY_CLAIMED_EXTERNAL_VERIFICATION_FORBIDDEN',
  InvalidVerificationEvidence = 'PARTY_INVALID_VERIFICATION_EVIDENCE',
  EvidenceExpired = 'PARTY_EVIDENCE_EXPIRED',
  InvalidProvenance = 'PARTY_INVALID_PROVENANCE',
  InvalidEffectiveDateRange = 'PARTY_INVALID_EFFECTIVE_DATE_RANGE',
  InvalidVersion = 'PARTY_INVALID_VERSION',
  StaleVersion = 'PARTY_STALE_VERSION',
  TimestampRegression = 'PARTY_TIMESTAMP_REGRESSION',
  InvalidApprovalEvidence = 'PARTY_INVALID_APPROVAL_EVIDENCE',
  InvalidPolicyInput = 'PARTY_INVALID_POLICY_INPUT',
  InvalidSyncEnvelope = 'PARTY_INVALID_SYNC_ENVELOPE',
}

export enum PartyFindingSeverity {
  Info = 'INFO',
  Warning = 'WARNING',
  Error = 'ERROR',
  Critical = 'CRITICAL',
}

export interface PartyIdentityFinding {
  readonly code: PartyIdentityErrorCode;
  readonly severity: PartyFindingSeverity;
  readonly field: string;
  readonly message: string;
  readonly policyRef?: PartyAnyOwnerDecisionId | null;
}

export interface PartyValidationResult<TValue = true> {
  readonly valid: boolean;
  readonly value: TValue | null;
  readonly findings: readonly PartyIdentityFinding[];
  readonly contractVersion: typeof PARTY_IDENTITY_CONTRACT_VERSION;
  readonly nonClaims: PartyGovernanceNonClaims;
}

// ---------------------------------------------------------------------------
// P5-Owned Approval & Policy Wrappers (`P5R-F02` Resolution)
// ---------------------------------------------------------------------------

export type PartyApprovalSubjectType =
  | 'party_activation'
  | 'party_hold'
  | 'party_hold_release'
  | 'party_verification'
  | 'party_merge'
  | 'party_split'
  | 'party_archive'
  | 'supplier_relationship_lifecycle'
  | 'customer_relationship_lifecycle';

/**
 * P5-owned approval evidence wrapper resolving `P5R-F02` without widening or
 * modifying `src/shared/procurementContracts.ts` `ApprovalEvidenceRecord`.
 */
export interface PartyApprovalEvidenceRecord {
  readonly approvalId: PartyApprovalId;
  readonly tenantId: TenantId;
  readonly subjectType: PartyApprovalSubjectType;
  readonly subjectId: string;
  readonly subjectVersion: number;
  readonly status: ApprovalLifecycleStatus;
  readonly approverActorId: ActorId;
  readonly submitterActorId: ActorId;
  readonly approverActorKind: ActorKind;
  readonly approverPermissionGranted: boolean;
  readonly decisionReason: string;
  readonly decidedAtIso: string;
  readonly expiresAtIso: string | null;
  readonly payloadHash: string;
  readonly isPersistedAuditRecord: false;
}

/**
 * P5-owned unresolved policy input wrapper resolving `P5R-F02` so `P5-OD-01`–`08`
 * and inherited `OD-01`–`10` are represented cleanly without mutating P4.2.
 */
export interface PartyOwnerDecisionInput<TPolicy = unknown> {
  readonly decisionId: PartyAnyOwnerDecisionId;
  readonly resolutionState: PolicyResolutionState;
  readonly value: TPolicy | null;
  readonly signOffEvidenceRef: string | null;
  readonly isRatifiedByOwner: boolean;
}

// ---------------------------------------------------------------------------
// Core Party Classifications, States & Evidence Semantics
// ---------------------------------------------------------------------------

export type PartyKind =
  | 'legal_entity'
  | 'sole_proprietor'
  | 'individual_trader'
  | 'government_entity'
  | 'branch_placeholder';

export type PartyLifecycleStatus =
  | 'unverified_draft'
  | 'pending_review'
  | 'active'
  | 'restricted_hold'
  | 'merged_superseded'
  | 'split_superseded'
  | 'archived';

export type PartyAliasType =
  | 'trading_name'
  | 'former_legal_name'
  | 'urdu_script'
  | 'abbreviation';

export type PartyExternalIdentifierType =
  | 'erp_vendor_code'
  | 'erp_customer_code'
  | 'principal_code'
  | 'legacy_system_code'
  | 'distributor_internal_ref'
  | 'ntn_declared'
  | 'strn_declared'
  | 'company_reg_declared'
  | 'other';

/**
 * Explicitly distinguishes unverified submissions, missing evidence, and
 * internal manual review from external government/legal verification (absent).
 */
export type PartyEvidenceVerificationState =
  | 'UNVERIFIED_SUBMITTED'
  | 'MISSING'
  | 'NOT_APPLICABLE'
  | 'PENDING_MANUAL_REVIEW'
  | 'MANUALLY_REVIEWED_INTERNAL'
  | 'CONFLICTED'
  | 'EXPIRED'
  | 'REJECTED';

export interface PartyProvenanceRecord {
  readonly sourceSystem: string;
  readonly sourceRefId: string;
  readonly createdBy: ActorId;
  readonly createdAtIso: string;
  readonly updatedBy: ActorId;
  readonly updatedAtIso: string;
  readonly isCallerSuppliedUntrusted: boolean;
  readonly isPersistedAuditRecord: false;
}

export interface PartyAliasRecord {
  readonly partyAliasId: PartyAliasId;
  readonly tenantId: TenantId;
  readonly partyId: PartyId;
  readonly aliasType: PartyAliasType;
  readonly rawValue: string;
  readonly normalizedKey: string | null;
  readonly locale: VisibilityLocale | null;
  readonly effectiveWindow: EffectiveDateWindow;
  readonly isCanonicalIdentity: false;
}

export interface PartyExternalIdentifierRecord {
  readonly recordId: PartyExternalIdRecordId;
  readonly tenantId: TenantId;
  readonly partyId: PartyId;
  readonly identifierType: PartyExternalIdentifierType;
  readonly issuer: string;
  readonly rawValue: string;
  readonly normalizedValue: string | null;
  readonly verificationState: PartyEvidenceVerificationState;
  readonly conflictState: 'none' | 'conflict_detected';
  readonly effectiveWindow: EffectiveDateWindow;
  readonly isCanonicalIdentity: false;
  readonly isGloballyUnique: false;
  readonly isExternalAuthorityVerified: false;
  readonly provenance: SuppliedEvidenceProvenance;
}

export interface PartyIdentityEvidenceRecord {
  readonly evidenceId: PartyIdentityEvidenceId;
  readonly tenantId: TenantId;
  readonly partyId: PartyId;
  readonly evidenceKind:
    | 'business_profile_doc'
    | 'external_id_declaration'
    | 'tax_id_declaration'
    | 'manual_review_note'
    | 'other_unverified';
  readonly issuer: string;
  readonly submittedValue: string | null;
  readonly normalizedValue: string | null;
  readonly evidenceRef: string | null;
  readonly verificationState: PartyEvidenceVerificationState;
  readonly taxVerificationState: ExternalTaxVerificationState | null;
  readonly reviewedByActorId: ActorId | null;
  readonly reviewedAtIso: string | null;
  readonly expiresAtIso: string | null;
  readonly isConflicted: boolean;
  readonly isExternalAuthorityVerified: false;
  readonly isTaxOrLegalVerificationPerformed: false;
  readonly provenance: SuppliedEvidenceProvenance;
}

/**
 * Lightweight pointer demonstrating one canonical `PartyId` supporting future
 * independent Supplier (`SupplierId` from `catalogue.ts`) and Customer
 * (`CustomerId`, string-assignable) roles without duplicating identity.
 * Does NOT implement Supplier/Customer relationship lifecycles.
 */
export type PartyRoleReference =
  | {
      readonly linkId: PartyRoleLinkId;
      readonly tenantId: TenantId;
      readonly partyId: PartyId;
      readonly roleKind: 'supplier';
      readonly supplierId: SupplierId;
      readonly isRelationshipLifecycleAuthority: false;
    }
  | {
      readonly linkId: PartyRoleLinkId;
      readonly tenantId: TenantId;
      readonly partyId: PartyId;
      readonly roleKind: 'customer';
      readonly customerId: CustomerId;
      readonly isRelationshipLifecycleAuthority: false;
    };

/**
 * Canonical Party identity record (`p5.2.v1`).
 * Names, phone numbers, tax IDs, and addresses are NEVER canonical PKs.
 */
export interface PartyIdentityRecord {
  readonly partyId: PartyId;
  readonly tenantId: TenantId;
  readonly partyKind: PartyKind;
  readonly legalName: string | null;
  readonly displayNameEn: string;
  readonly displayNameUr: string | null;
  readonly tradingNameEn: string | null;
  readonly tradingNameUr: string | null;
  readonly parentPartyId: PartyId | null;
  readonly lifecycleStatus: PartyLifecycleStatus;
  readonly version: number;
  readonly aliases: readonly PartyAliasRecord[];
  readonly externalIdentifiers: readonly PartyExternalIdentifierRecord[];
  readonly identityEvidence: readonly PartyIdentityEvidenceRecord[];
  readonly linkedRoleRefs: readonly PartyRoleReference[];
  readonly completeness: EvidenceCompletenessState;
  readonly completenessReasonCode: PartyCompletenessReasonCode | null;
  readonly unresolvedPolicyInputs: readonly PartyOwnerDecisionInput[];
  readonly provenance: PartyProvenanceRecord;
  readonly nonClaims: PartyGovernanceNonClaims;
}

// ---------------------------------------------------------------------------
// Governance, Versioning & Reused SyncEnvelope Contracts
// ---------------------------------------------------------------------------

export interface PartyGovernanceEvaluationRequest {
  readonly principal: AuthPrincipal;
  readonly tenantContext: TenantContext;
  readonly targetTenantId: TenantId;
  readonly requiredPermission: PermissionCode;
  readonly actionKind: 'read' | 'write' | 'review' | 'verify' | 'approve' | 'lifecycle';
  readonly isStateMutating: boolean;
}

export interface PartyVersionTransitionCheckInput {
  readonly tenantId: TenantId;
  readonly partyId: PartyId;
  readonly expectedVersion: number;
  readonly currentRecord: PartyIdentityRecord;
  readonly nextVersion: number;
  readonly updatedAtIso: string;
  readonly actor: AuthPrincipal;
  readonly tenantContext: TenantContext;
  readonly requiredPermission: PermissionCode;
}

/**
 * Reuses `src/shared/events.ts:39` `SyncEnvelope<TPayload>` verbatim (`S01-F01`).
 * Zero competing `SyncEnvelope` definition is created in P5.
 */
export type PartyIdentitySyncEnvelope = SyncEnvelope<PartyIdentityRecord>;

export interface PartySyncEnvelopeBoundaryRef {
  readonly envelope: PartyIdentitySyncEnvelope;
  readonly expectedOriginDatabase: DatabaseRole.Offline;
  readonly expectedTargetDatabase: DatabaseRole.Authoritative;
  readonly supportedConflictPolicies: readonly SyncConflictPolicy[];
  readonly supportedStates: readonly SyncOperationState[];
}
