/**
 * DISTROVA — P4.3: Pure, Deterministic Supplier Identity & Procurement-Profile Contracts.
 *
 * Schema Version: `p4.3.v1`
 *
 * CANONICAL OWNERSHIP & REUSE BOUNDARY:
 * - Reuses canonical `SupplierId`, `ProductId`, `BrandId`, `CategoryId`, `PrincipalId`
 *   from `./catalogue.ts`. ZERO competing supplier ID authority is created.
 * - Repository evidence establishes `SupplierId` ONLY as an optional branded
 *   reference on `ProductRecord` (`src/shared/catalogue.ts:16,22,93`). NO
 *   authoritative Supplier Master repository/schema exists in this repository.
 * - Reuses P4.2 commercial/policy evidence types (`SupplierOfferId`,
 *   `MoqPackConstraint`, `LeadTimeCommitmentEvidence`, `CreditTermsEvidence`,
 *   `FreightChargeEvidence`, `UnresolvedPolicyInput`, `ApprovalEvidenceRecord`,
 *   `PROCUREMENT_INHERITED_OWNER_DECISIONS`) without duplicating them.
 * - Reuses `UnitId`, `PackagingId` (`./catalogueTaxonomy.ts`), `WarehouseId`
 *   (`./warehouse.ts`), `TenantId`, `ActorId`, `ActorKind`, `PermissionCode`,
 *   `TenantContext`, `AuthPrincipal` (`./security.ts`), `WarehouseAccessGrant`
 *   (`./securityTenantIsolationContracts.ts`), and `AiAuthorityLevel`, `DomainId`
 *   (`./constants.ts`).
 *
 * STRICT SCOPE BOUNDARIES (P4.3):
 * - Pure TypeScript contracts and deterministic governance metadata ONLY.
 * - ZERO database, SQL, ORM, migrations, repositories, HTTP APIs, or UI.
 * - ZERO claims of database uniqueness, persistent audit sink, external tax/legal
 *   verification, or live authorization enforcement.
 * - `rolePermissionMatrixVerified` remains `false`.
 * - `OD-01`–`OD-10` remain explicitly `UNRESOLVED_OWNER_SIGN_OFF_REQUIRED`.
 * - AI actors remain permanently `AdvisoryOnly` and cannot approve or mutate
 *   supplier status or preferred designations.
 */

import type {
  BrandId,
  CategoryId,
  PrincipalId,
  ProductId,
  SupplierId,
} from './catalogue.ts';
import type { PackagingId, UnitId } from './catalogueTaxonomy.ts';
import { AiAuthorityLevel, DomainId } from './constants.ts';
import type { UnresolvedOwnerDecision } from './costingPolicyArchitecture.ts';
import {
  PROCUREMENT_INHERITED_OWNER_DECISIONS,
  type ApprovalEvidenceRecord,
  type CreditTermsEvidence,
  type FreightChargeEvidence,
  type LeadTimeCommitmentEvidence,
  type MoqPackConstraint,
  type ProcurementOwnerDecisionId,
  type SupplierOfferId,
  type UnresolvedPolicyInput,
} from './procurementContracts.ts';
import type { ActorId, PermissionCode, TenantId } from './security.ts';
import type { WarehouseId } from './warehouse.ts';

// ---------------------------------------------------------------------------
// Schema Version, Bounds & Explicit Non-Claims
// ---------------------------------------------------------------------------

export const SUPPLIER_CONTRACT_VERSION = 'p4.3.v1' as const;

export const MAX_SUPPLIER_COLLECTION_SIZE = 500 as const;
export const MAX_SUPPLIER_ALIASES = 20 as const;
export const MAX_SUPPLIER_TEXT_LENGTH = 256 as const;

/**
 * Unnecessary sensitive personal-data fields explicitly excluded from
 * distributor procurement supplier-profile contracts.
 */
export const DISALLOWED_SUPPLIER_PII_FIELDS: ReadonlySet<string> = new Set([
  'cnic',
  'nationalId',
  'ssn',
  'passportNumber',
  'dateOfBirth',
  'dob',
  'homeAddress',
  'personalEmail',
  'personalPhone',
  'bankPassword',
  'bankPin',
]);

export interface SupplierGovernanceNonClaims {
  readonly isSupplierMasterAuthority: false;
  readonly isCanonicalIdentityAuthority: false;
  readonly isPersisted: false;
  readonly isDatabaseUnique: false;
  readonly isTaxOrLegalVerificationPerformed: false;
  readonly isExternalIdentityVerified: false;
  readonly isAuditSinkPersisted: false;
  readonly isAuthorizationEnforced: false;
  readonly rolePermissionMatrixVerified: false;
  readonly isAccountingPolicyRatified: false;
  readonly isProductionReady: false;
  readonly aiAuthorityLevel: AiAuthorityLevel.AdvisoryOnly;
}

export const SUPPLIER_GOVERNANCE_NON_CLAIMS: SupplierGovernanceNonClaims = Object.freeze({
  isSupplierMasterAuthority: false,
  isCanonicalIdentityAuthority: false,
  isPersisted: false,
  isDatabaseUnique: false,
  isTaxOrLegalVerificationPerformed: false,
  isExternalIdentityVerified: false,
  isAuditSinkPersisted: false,
  isAuthorizationEnforced: false,
  rolePermissionMatrixVerified: false,
  isAccountingPolicyRatified: false,
  isProductionReady: false,
  aiAuthorityLevel: AiAuthorityLevel.AdvisoryOnly,
});

export const SUPPLIER_INHERITED_OWNER_DECISIONS: readonly UnresolvedOwnerDecision[] =
  PROCUREMENT_INHERITED_OWNER_DECISIONS;

export const SUPPLIER_OPEN_BLOCKERS = Object.freeze([
  'SUPPLIER_MASTER_AUTHORITY_ABSENT_IN_REPO',
  'PRODUCTION_BLOCKER_A_NO_SHARED_POSTGRESQL_ACID',
  'PRODUCTION_BLOCKER_B_NO_PERSISTED_IDEMPOTENCY',
  'MW_GAP_10_NO_PERSISTED_WAREHOUSE_AUTHORIZATION',
  'P2_4_MIGRATION_RECONCILIATION_HOLD',
  'OD_01_TO_OD_10_UNRESOLVED',
  'ROLE_PERMISSION_MATRIX_UNVERIFIED',
  'NO_PERSISTED_AUDIT_SINK',
] as const);

/**
 * Provisional permission codes for supplier-lifecycle transition contract
 * validation ONLY. Does NOT verify or activate any role-permission matrix.
 */
export const SUPPLIER_PROVISIONAL_PERMISSIONS = {
  READ: `${DomainId.CoreDistribution}:procurement:supplier:read` as PermissionCode,
  WRITE: `${DomainId.CoreDistribution}:procurement:supplier:write` as PermissionCode,
  REVIEW: `${DomainId.CoreDistribution}:procurement:supplier:review` as PermissionCode,
  ACTIVATE: `${DomainId.CoreDistribution}:procurement:supplier:activate` as PermissionCode,
  SUSPEND: `${DomainId.CoreDistribution}:procurement:supplier:suspend` as PermissionCode,
  BLOCK: `${DomainId.CoreDistribution}:procurement:supplier:block` as PermissionCode,
  ARCHIVE: `${DomainId.CoreDistribution}:procurement:supplier:archive` as PermissionCode,
  PREFER: `${DomainId.CoreDistribution}:procurement:supplier:prefer` as PermissionCode,
} as const;

// ---------------------------------------------------------------------------
// Error Codes, Severity & Validation Result Envelope
// ---------------------------------------------------------------------------

export enum SupplierGovernanceErrorCode {
  MalformedInput = 'SUP_MALFORMED_INPUT',
  PrototypePollutionKey = 'SUP_PROTOTYPE_POLLUTION_KEY',
  CollectionLimitExceeded = 'SUP_COLLECTION_LIMIT_EXCEEDED',
  DisallowedPiiField = 'SUP_DISALLOWED_PII_FIELD',
  MissingCanonicalIdentity = 'SUP_MISSING_CANONICAL_IDENTITY',
  InvalidCanonicalIdentifier = 'SUP_INVALID_CANONICAL_IDENTIFIER',
  ExternalRefNotCanonical = 'SUP_EXTERNAL_REF_NOT_CANONICAL',
  DuplicateExternalRef = 'SUP_DUPLICATE_EXTERNAL_REF',
  ConflictingExternalRefMapping = 'SUP_CONFLICTING_EXTERNAL_REF_MAPPING',
  MissingRequiredField = 'SUP_MISSING_REQUIRED_FIELD',
  InvalidAlias = 'SUP_INVALID_ALIAS',
  ClaimedExternalVerificationForbidden = 'SUP_CLAIMED_EXTERNAL_VERIFICATION_FORBIDDEN',
  InvalidEffectiveDateRange = 'SUP_INVALID_EFFECTIVE_DATE_RANGE',
  OverlappingValidityWindow = 'SUP_OVERLAPPING_VALIDITY_WINDOW',
  InvalidLifecycleState = 'SUP_INVALID_LIFECYCLE_STATE',
  IllegalLifecycleTransition = 'SUP_ILLEGAL_LIFECYCLE_TRANSITION',
  SelfTransitionRejected = 'SUP_SELF_TRANSITION_REJECTED',
  TerminalStateLocked = 'SUP_TERMINAL_STATE_LOCKED',
  MissingTransitionEvidence = 'SUP_MISSING_TRANSITION_EVIDENCE',
  SupplierIneligible = 'SUP_SUPPLIER_INELIGIBLE',
  TenantMismatch = 'SUP_TENANT_MISMATCH',
  TenantContextUnverified = 'SUP_TENANT_CONTEXT_UNVERIFIED',
  WarehouseMismatch = 'SUP_WAREHOUSE_MISMATCH',
  WarehouseAccessUnavailable = 'SUP_WAREHOUSE_ACCESS_UNAVAILABLE',
  WarehouseAccessDenied = 'SUP_WAREHOUSE_ACCESS_DENIED',
  PermissionDenied = 'SUP_PERMISSION_DENIED',
  AiMutationForbidden = 'SUP_AI_MUTATION_FORBIDDEN',
  SegregationOfDutiesViolation = 'SUP_SOD_VIOLATION',
  DuplicateProductMapping = 'SUP_DUPLICATE_PRODUCT_MAPPING',
  ConflictingSkuMapping = 'SUP_CONFLICTING_SKU_MAPPING',
  ProductMappingInconsistency = 'SUP_PRODUCT_MAPPING_INCONSISTENCY',
  ContradictoryCommercialEvidence = 'SUP_CONTRADICTORY_COMMERCIAL_EVIDENCE',
  InvalidPreferredDesignation = 'SUP_INVALID_PREFERRED_DESIGNATION',
  UnresolvedOwnerDecision = 'SUP_UNRESOLVED_OWNER_DECISION',
}

export enum SupplierFindingSeverity {
  Info = 'INFO',
  Warning = 'WARNING',
  Error = 'ERROR',
  Critical = 'CRITICAL',
}

export interface SupplierGovernanceFinding {
  readonly code: SupplierGovernanceErrorCode;
  readonly severity: SupplierFindingSeverity;
  readonly field: string;
  readonly message: string;
  readonly policyRef?: ProcurementOwnerDecisionId | null;
}

export interface SupplierValidationResult<TValue = true> {
  readonly valid: boolean;
  readonly value: TValue | null;
  readonly findings: readonly SupplierGovernanceFinding[];
  readonly contractVersion: typeof SUPPLIER_CONTRACT_VERSION;
  readonly nonClaims: SupplierGovernanceNonClaims;
}

// ---------------------------------------------------------------------------
// Enums: Classification, Lifecycle, Verification & Eligibility
// ---------------------------------------------------------------------------

export enum SupplierClassification {
  PrincipalDirect = 'principal_direct',
  AuthorizedDistributor = 'authorized_distributor',
  RegionalWholesaler = 'regional_wholesaler',
  Importer = 'importer',
  PackagingVendor = 'packaging_vendor',
  LogisticsService = 'logistics_service',
  Other = 'other',
}

export enum SupplierLifecycleStatus {
  UnverifiedDraft = 'unverified_draft',
  PendingReview = 'pending_review',
  Active = 'active',
  Inactive = 'inactive',
  Suspended = 'suspended',
  Blocked = 'blocked',
  Archived = 'archived',
}

/**
 * Explicitly avoids claiming external/government legal or tax verification.
 */
export enum SupplierVerificationStatus {
  Unverified = 'unverified',
  EvidenceSubmitted = 'evidence_submitted',
  PendingManualReview = 'pending_manual_review',
  Rejected = 'rejected',
}

export type ExternalTaxVerificationState =
  | 'UNVERIFIED_EVIDENCE'
  | 'NOT_PROVIDED'
  | 'NOT_APPLICABLE';

export type SupplierEligibilityDecision =
  | 'ELIGIBLE_WITH_QUALIFICATIONS'
  | 'INELIGIBLE_MISSING_REFERENCE'
  | 'INELIGIBLE_INACTIVE'
  | 'INELIGIBLE_SUSPENDED'
  | 'INELIGIBLE_BLOCKED'
  | 'INELIGIBLE_UNVERIFIED'
  | 'INELIGIBLE_ARCHIVED'
  | 'INELIGIBLE_EXPIRED_WINDOW'
  | 'INELIGIBLE_TENANT_MISMATCH'
  | 'INELIGIBLE_WAREHOUSE_MISMATCH';

export interface EffectiveDateWindow {
  readonly validFrom: string;
  readonly validUntil: string | null;
}

export interface SuppliedEvidenceProvenance {
  readonly sourceSystem: string;
  readonly sourceRefId: string;
  readonly suppliedAt: string;
  readonly suppliedBy: ActorId;
  readonly isSupplierSuppliedUntrusted: true;
  readonly isPersistedAuditRecord: false;
}

// ---------------------------------------------------------------------------
// 1. Identity Boundary Contracts (Reuses Canonical SupplierId)
// ---------------------------------------------------------------------------

/**
 * Procurement-facing reference to the canonical `SupplierId` exported by
 * `src/shared/catalogue.ts`. Never defines a second supplier identity type.
 */
export interface CanonicalSupplierIdentityRef {
  readonly tenantId: TenantId;
  readonly supplierId: SupplierId;
  readonly identitySource: 'canonical_catalogue_ref';
  readonly isSupplierMasterPersisted: false;
}

/**
 * External identifier (e.g. ERP vendor code, principal account code, legacy
 * spreadsheet code). Strictly NOT a canonical DISTROVA identity.
 */
export interface ExternalSupplierReference {
  readonly tenantId: TenantId;
  readonly supplierId: SupplierId | null;
  readonly namespace: string;
  readonly externalCode: string;
  readonly normalizedExternalCode: string;
  readonly isCanonicalIdentity: false;
  readonly isTrustworthyAuthority: false;
  readonly provenance: SuppliedEvidenceProvenance;
}

// ---------------------------------------------------------------------------
// 2. Supplier Profile Contracts (Minimal Business Data, Zero Unverified Claims)
// ---------------------------------------------------------------------------

/** Reference-only contact pointer (no personal PII). */
export interface SupplierContactRef {
  readonly contactRefId: string;
  readonly departmentLabel: string;
  readonly roleTitle: string;
  readonly businessChannelType: 'business_phone' | 'business_email' | 'portal_ref';
  readonly businessChannelValue: string;
  readonly isPersonalPii: false;
}

/** Business address / dispatch-origin reference pointer. */
export interface SupplierAddressRef {
  readonly addressRefId: string;
  readonly addressKind: 'registered_office' | 'dispatch_depot' | 'billing_office' | 'return_depot';
  readonly city: string;
  readonly region: string;
  readonly countryCode: string;
  readonly postalCode: string | null;
  readonly externalLocationRef: string | null;
}

/**
 * Tax/registration identifier stored strictly as UNVERIFIED caller-supplied
 * evidence — NEVER treated as verified legal or tax status.
 */
export interface SupplierTaxRegistrationEvidence {
  readonly identifierType: 'NTN' | 'STRN' | 'COMPANY_REG' | 'OTHER';
  readonly rawIdentifier: string | null;
  readonly jurisdictionCode: string;
  readonly verificationState: ExternalTaxVerificationState;
  readonly taxPolicyRef: UnresolvedPolicyInput<string>;
}

export interface SupplierProcurementProfileRecord {
  readonly identity: CanonicalSupplierIdentityRef;
  readonly legalName: string;
  readonly displayName: string;
  readonly permittedAliases: readonly string[];
  readonly classification: SupplierClassification;
  readonly coveredCategoryIds: readonly CategoryId[];
  readonly coveredPrincipalIds: readonly PrincipalId[];
  readonly coveredBrandIds: readonly BrandId[];
  readonly contactRefs: readonly SupplierContactRef[];
  readonly addressRefs: readonly SupplierAddressRef[];
  readonly taxRegistrations: readonly SupplierTaxRegistrationEvidence[];
  readonly externalReferences: readonly ExternalSupplierReference[];
  readonly lifecycleStatus: SupplierLifecycleStatus;
  readonly verificationStatus: SupplierVerificationStatus;
  readonly statusReason: string | null;
  readonly effectiveWindow: EffectiveDateWindow;
  readonly provenance: SuppliedEvidenceProvenance;
  readonly isAuthoritativeSupplierMaster: false;
}

// ---------------------------------------------------------------------------
// 3. Supplier Procurement Relationship Contracts (Reuses P4.2 Evidence Types)
// ---------------------------------------------------------------------------

/**
 * Maps canonical `ProductId` to a supplier's external SKU code without creating
 * a competing product or pricing authority.
 */
export interface SupplierProductMappingRecord {
  readonly tenantId: TenantId;
  readonly supplierId: SupplierId;
  readonly productId: ProductId;
  readonly supplierSku: string;
  readonly baseUnitId: UnitId;
  readonly packagingId: PackagingId | null;
  readonly productActiveForOrdering: boolean;
  readonly effectiveWindow: EffectiveDateWindow;
  readonly provenance: SuppliedEvidenceProvenance;
}

/**
 * Explicit preferred-supplier designation scoped to tenant + optional
 * warehouse/category/product with required human approval evidence.
 */
export interface PreferredSupplierDesignation {
  readonly tenantId: TenantId;
  readonly supplierId: SupplierId;
  readonly scopeKind: 'tenant_category' | 'tenant_product' | 'warehouse_product';
  readonly warehouseId: WarehouseId | null;
  readonly categoryId: CategoryId | null;
  readonly productId: ProductId | null;
  readonly effectiveWindow: EffectiveDateWindow;
  readonly rationale: string;
  readonly approvalEvidence: ApprovalEvidenceRecord | null;
  readonly isAutomatedAiSelection: false;
}

/**
 * Procurement-specific commercial relationship evidence referencing P4.2
 * authorities verbatim (`SupplierOfferId`, `MoqPackConstraint`,
 * `LeadTimeCommitmentEvidence`, `CreditTermsEvidence`, `FreightChargeEvidence`).
 */
export interface SupplierCommercialRelationshipRecord {
  readonly tenantId: TenantId;
  readonly supplierId: SupplierId;
  readonly warehouseId: WarehouseId | null;
  readonly supportedProductIds: readonly ProductId[];
  readonly productMappings: readonly SupplierProductMappingRecord[];
  readonly offerRefs: readonly SupplierOfferId[];
  readonly priceListRefs: readonly string[];
  readonly moqConstraints: readonly MoqPackConstraint[];
  readonly leadTimeCommitments: readonly LeadTimeCommitmentEvidence[];
  readonly creditTermsRef: CreditTermsEvidence | null;
  readonly freightRefs: readonly FreightChargeEvidence[];
  readonly commercialWindow: EffectiveDateWindow;
  readonly preferredDesignation: PreferredSupplierDesignation | null;
  readonly unresolvedPolicyInputs: readonly UnresolvedPolicyInput[];
  readonly provenance: SuppliedEvidenceProvenance;
  readonly duplicatesP42OfferAuthority: false;
}

// ---------------------------------------------------------------------------
// 4. Declarative Supplier Lifecycle Transition Table
// ---------------------------------------------------------------------------

export interface SupplierLifecycleRule {
  readonly from: SupplierLifecycleStatus;
  readonly to: SupplierLifecycleStatus;
  readonly requiredEvidence: readonly string[];
  readonly requiredPermission: PermissionCode;
  readonly requiresSegregationOfDuties: boolean;
  readonly description: string;
}

export const SUPPLIER_TERMINAL_STATES: readonly SupplierLifecycleStatus[] = Object.freeze([
  SupplierLifecycleStatus.Archived,
]);

export const SUPPLIER_LIFECYCLE_TRANSITIONS: readonly SupplierLifecycleRule[] = Object.freeze([
  Object.freeze({
    from: SupplierLifecycleStatus.UnverifiedDraft,
    to: SupplierLifecycleStatus.PendingReview,
    requiredEvidence: Object.freeze(['profile_evidence', 'provenance']),
    requiredPermission: SUPPLIER_PROVISIONAL_PERMISSIONS.WRITE,
    requiresSegregationOfDuties: false,
    description: 'Submit supplier profile evidence for manual review.',
  }),
  Object.freeze({
    from: SupplierLifecycleStatus.PendingReview,
    to: SupplierLifecycleStatus.Active,
    requiredEvidence: Object.freeze(['manual_review_evidence', 'approval_evidence']),
    requiredPermission: SUPPLIER_PROVISIONAL_PERMISSIONS.ACTIVATE,
    requiresSegregationOfDuties: true,
    description: 'Activate reviewed supplier profile (SoD enforced; not external legal verification).',
  }),
  Object.freeze({
    from: SupplierLifecycleStatus.PendingReview,
    to: SupplierLifecycleStatus.UnverifiedDraft,
    requiredEvidence: Object.freeze(['return_reason']),
    requiredPermission: SUPPLIER_PROVISIONAL_PERMISSIONS.REVIEW,
    requiresSegregationOfDuties: false,
    description: 'Return profile to draft for additional evidence.',
  }),
  Object.freeze({
    from: SupplierLifecycleStatus.Active,
    to: SupplierLifecycleStatus.Inactive,
    requiredEvidence: Object.freeze(['deactivation_reason']),
    requiredPermission: SUPPLIER_PROVISIONAL_PERMISSIONS.WRITE,
    requiresSegregationOfDuties: false,
    description: 'Mark supplier inactive for new procurement.',
  }),
  Object.freeze({
    from: SupplierLifecycleStatus.Inactive,
    to: SupplierLifecycleStatus.Active,
    requiredEvidence: Object.freeze(['reactivation_reason', 'approval_evidence']),
    requiredPermission: SUPPLIER_PROVISIONAL_PERMISSIONS.ACTIVATE,
    requiresSegregationOfDuties: true,
    description: 'Reactivate inactive supplier with SoD approval.',
  }),
  Object.freeze({
    from: SupplierLifecycleStatus.Active,
    to: SupplierLifecycleStatus.Suspended,
    requiredEvidence: Object.freeze(['suspension_reason']),
    requiredPermission: SUPPLIER_PROVISIONAL_PERMISSIONS.SUSPEND,
    requiresSegregationOfDuties: false,
    description: 'Temporarily suspend supplier pending investigation or compliance review.',
  }),
  Object.freeze({
    from: SupplierLifecycleStatus.Suspended,
    to: SupplierLifecycleStatus.Active,
    requiredEvidence: Object.freeze(['clearance_evidence', 'approval_evidence']),
    requiredPermission: SUPPLIER_PROVISIONAL_PERMISSIONS.ACTIVATE,
    requiresSegregationOfDuties: true,
    description: 'Reinstate suspended supplier after manual clearance with SoD.',
  }),
  Object.freeze({
    from: SupplierLifecycleStatus.Suspended,
    to: SupplierLifecycleStatus.Blocked,
    requiredEvidence: Object.freeze(['block_reason', 'approval_evidence']),
    requiredPermission: SUPPLIER_PROVISIONAL_PERMISSIONS.BLOCK,
    requiresSegregationOfDuties: true,
    description: 'Escalate suspended supplier to blocked status.',
  }),
  Object.freeze({
    from: SupplierLifecycleStatus.Active,
    to: SupplierLifecycleStatus.Blocked,
    requiredEvidence: Object.freeze(['block_reason', 'approval_evidence']),
    requiredPermission: SUPPLIER_PROVISIONAL_PERMISSIONS.BLOCK,
    requiresSegregationOfDuties: true,
    description: 'Block active supplier from all new procurement.',
  }),
  Object.freeze({
    from: SupplierLifecycleStatus.Blocked,
    to: SupplierLifecycleStatus.Suspended,
    requiredEvidence: Object.freeze(['unblock_review_evidence', 'approval_evidence']),
    requiredPermission: SUPPLIER_PROVISIONAL_PERMISSIONS.BLOCK,
    requiresSegregationOfDuties: true,
    description: 'Move blocked supplier to suspended for re-evaluation (never directly to active).',
  }),
  Object.freeze({
    from: SupplierLifecycleStatus.Inactive,
    to: SupplierLifecycleStatus.Archived,
    requiredEvidence: Object.freeze(['archive_reason']),
    requiredPermission: SUPPLIER_PROVISIONAL_PERMISSIONS.ARCHIVE,
    requiresSegregationOfDuties: false,
    description: 'Archive inactive supplier permanently.',
  }),
  Object.freeze({
    from: SupplierLifecycleStatus.Blocked,
    to: SupplierLifecycleStatus.Archived,
    requiredEvidence: Object.freeze(['archive_reason', 'approval_evidence']),
    requiredPermission: SUPPLIER_PROVISIONAL_PERMISSIONS.ARCHIVE,
    requiresSegregationOfDuties: true,
    description: 'Archive blocked supplier permanently with SoD.',
  }),
]);
