/**
 * DISTROVA — P5.4: Unified Relationship & Lifecycle Architecture Contracts.
 *
 * Schema Version: `p5.4.v1`
 *
 * CANONICAL OWNERSHIP & REUSE BOUNDARY:
 * - Pure, deterministic, database-agnostic, browser-safe TypeScript contracts ONLY.
 * - Reuses P5.2 `PartyId`, `CustomerId` (string-assignable), `PartyLifecycleStatus`,
 *   `PartyApprovalEvidenceRecord`, `PartyApprovalSubjectType`, `PartyOwnerDecisionInput`,
 *   `PartyProvenanceRecord`, `PartyGovernanceNonClaims`, `PARTY_PROVISIONAL_PERMISSIONS`,
 *   `PARTY_GOVERNANCE_NON_CLAIMS`, `PARTY_OPEN_BLOCKERS` verbatim.
 * - Reuses P4.3 `SupplierId` (`catalogue.ts`), `SupplierLifecycleStatus`,
 *   `SUPPLIER_LIFECYCLE_TRANSITIONS` (12 edges), `SUPPLIER_TERMINAL_STATES`,
 *   `SUPPLIER_PROVISIONAL_PERMISSIONS` verbatim. ZERO alternative Supplier lifecycle created.
 * - Reuses P5.3 `SupplierRelationshipId`, `SupplierRelationshipRecord`,
 *   `PartyHoldRestrictionEvidence`, `SUPPLIER_RELATIONSHIP_NON_CLAIMS` verbatim.
 * - Defines formal `PARTY_LIFECYCLE_TRANSITIONS` (resolving `P5R-F01`) using the exact
 *   7 existing `PartyLifecycleStatus` states from `p5.2.v1`.
 * - Defines P5-owned `CustomerLifecycleStatus` & `CustomerRelationshipRecord` boundary
 *   (no existing Customer lifecycle authority exists in repository — verified in S01/S04)
 *   using the exact 7 states from `P5-ENTITY-AND-DATA-INTEGRITY-MODEL.md`.
 * - Preserves `domains.ts` `AiAuthorityLevel.None` (`NO_AI`) parity on `CoreDistribution`.
 * - Preserves exact 4-member `EvidenceCompletenessState` from `unifiedDistributorVisibility.ts`.
 * - Deep-import ONLY — do NOT add to `src/shared/index.ts` (`P414-F03`).
 *
 * STRICT SCOPE BOUNDARIES (P5.4):
 * - ZERO credit limit, pricing, payment, tax, sales-order, or procurement execution engines.
 * - ZERO DB schemas, migrations, repositories, APIs, UI, or durable audit/idempotency claims.
 */

import type { SupplierId } from './catalogue.ts';
import { AiAuthorityLevel, DomainId } from './constants.ts';
import {
  PARTY_GOVERNANCE_NON_CLAIMS,
  PARTY_OPEN_BLOCKERS,
  PARTY_PROVISIONAL_PERMISSIONS,
  type CustomerId,
  type PartyApprovalEvidenceRecord,
  type PartyApprovalSubjectType,
  type PartyGovernanceNonClaims,
  type PartyId,
  type PartyIdentityEvidenceId,
  type PartyIdentityRecord,
  type PartyLifecycleStatus,
  type PartyOwnerDecisionInput,
  type PartyProvenanceRecord,
} from './partyIdentityContracts.ts';
import type { ActorId, ActorKind, AuthPrincipal, PermissionCode, TenantContext, TenantId } from './security.ts';
import type { WarehouseAccessGrant } from './securityTenantIsolationContracts.ts';
import {
  DISALLOWED_SUPPLIER_PII_FIELDS,
  SUPPLIER_LIFECYCLE_TRANSITIONS,
  SUPPLIER_PROVISIONAL_PERMISSIONS,
  SUPPLIER_TERMINAL_STATES,
  type EffectiveDateWindow,
  type SupplierLifecycleStatus,
} from './supplierIdentityContracts.ts';
import type {
  PartyHoldRestrictionEvidence,
  SupplierRelationshipRecord,
} from './supplierRelationshipContracts.ts';
import type { EvidenceCompletenessState } from './unifiedDistributorVisibility.ts';
import type { WarehouseId } from './warehouse.ts';

// ---------------------------------------------------------------------------
// Schema Version, Bounds & Re-exported Authorities
// ---------------------------------------------------------------------------

export const RELATIONSHIP_LIFECYCLE_ARCH_VERSION = 'p5.4.v1' as const;

export const MAX_REL_ARCH_COLLECTION_SIZE = 200 as const;
export const MAX_REL_ARCH_TEXT_LENGTH = 256 as const;
export const MAX_REL_ARCH_REASON_LENGTH = 512 as const;
export const MAX_REL_ARCH_ID_LENGTH = 128 as const;
export const MAX_REL_ARCH_NESTING_DEPTH = 12 as const;
export const MAX_REL_ARCH_SCANNED_NODES = 5_000 as const;

export {
  DISALLOWED_SUPPLIER_PII_FIELDS,
  PARTY_GOVERNANCE_NON_CLAIMS,
  PARTY_OPEN_BLOCKERS,
  PARTY_PROVISIONAL_PERMISSIONS,
  SUPPLIER_LIFECYCLE_TRANSITIONS,
  SUPPLIER_PROVISIONAL_PERMISSIONS,
  SUPPLIER_TERMINAL_STATES,
};

// ---------------------------------------------------------------------------
// Customer Branded IDs (CustomerId reused verbatim from P5.2 — string-assignable)
// ---------------------------------------------------------------------------

declare const customerRelationshipIdBrand: unique symbol;
declare const customerRelationshipHistoryIdBrand: unique symbol;
declare const partyLifecycleHistoryIdBrand: unique symbol;

export type CustomerRelationshipId = string & { readonly [customerRelationshipIdBrand]: true };
export type CustomerRelationshipHistoryId = string & {
  readonly [customerRelationshipHistoryIdBrand]: true;
};
export type PartyLifecycleHistoryId = string & { readonly [partyLifecycleHistoryIdBrand]: true };

// ---------------------------------------------------------------------------
// Explicit Non-Claims & Authority Map (Section 6)
// ---------------------------------------------------------------------------

export interface RelationshipLifecycleArchNonClaims extends PartyGovernanceNonClaims {
  readonly isCustomerAuthorityPersisted: false;
  readonly isDurableIdempotency: false;
  readonly isCrossRelationshipAutoPropagation: false;
  readonly isCrossRelationshipEvidenceAutoVerified: false;
  readonly isCreditOrPricingEngine: false;
  readonly isSalesOrProcurementExecutionEngine: false;
  readonly relationshipLifecycleArchVersion: typeof RELATIONSHIP_LIFECYCLE_ARCH_VERSION;
  readonly aiAuthorityLevel: AiAuthorityLevel.None;
}

export const RELATIONSHIP_LIFECYCLE_ARCH_NON_CLAIMS: RelationshipLifecycleArchNonClaims =
  Object.freeze({
    ...PARTY_GOVERNANCE_NON_CLAIMS,
    isCustomerAuthorityPersisted: false,
    isDurableIdempotency: false,
    isCrossRelationshipAutoPropagation: false,
    isCrossRelationshipEvidenceAutoVerified: false,
    isCreditOrPricingEngine: false,
    isSalesOrProcurementExecutionEngine: false,
    relationshipLifecycleArchVersion: RELATIONSHIP_LIFECYCLE_ARCH_VERSION,
    aiAuthorityLevel: AiAuthorityLevel.None,
  });

export interface AuthorityOwnershipEntry {
  readonly concern: string;
  readonly authority: string;
  readonly verificationBasis: string;
}

export const RELATIONSHIP_AUTHORITY_MAP: readonly AuthorityOwnershipEntry[] = Object.freeze([
  Object.freeze({
    concern: 'Party identity',
    authority: 'P5.2 (src/shared/partyIdentityContracts.ts)',
    verificationBasis: 'Canonical PartyId, legal/display names, provenance, non-claims.',
  }),
  Object.freeze({
    concern: 'Supplier identity',
    authority: 'P4.3 (src/shared/supplierIdentityContracts.ts) + catalogue.ts:22',
    verificationBasis: 'Canonical SupplierId; zero competing supplier identity created.',
  }),
  Object.freeze({
    concern: 'Supplier relationship',
    authority: 'P5.3 (src/shared/supplierRelationshipContracts.ts)',
    verificationBasis: 'Independent SupplierRelationshipRecord bridging PartyId <-> SupplierId.',
  }),
  Object.freeze({
    concern: 'Customer relationship',
    authority: 'P5.4 (P5-owned contract boundary; owner policies P5-OD-01/03/04 unresolved)',
    verificationBasis: 'Verified zero Customer lifecycle authority in repo (S01/S04 grep).',
  }),
  Object.freeze({
    concern: 'Supplier lifecycle',
    authority: 'P4.3 / P5.3 SUPPLIER_LIFECYCLE_TRANSITIONS (12 edges)',
    verificationBasis: 'Reused verbatim; zero alternative SupplierLifecycleStatus.',
  }),
  Object.freeze({
    concern: 'Customer lifecycle',
    authority: 'P5.4 CUSTOMER_LIFECYCLE_TRANSITIONS (approved P5 design; policy unresolved)',
    verificationBasis: '7-state machine matching P5-ENTITY-AND-DATA-INTEGRITY-MODEL.md.',
  }),
  Object.freeze({
    concern: 'Procurement execution',
    authority: 'P4.2–P4.12 (reference-only IDs)',
    verificationBasis: 'No PO/ASN/GRN/Inspection/Invoice/Cost-Evidence duplication.',
  }),
  Object.freeze({
    concern: 'Inventory and financial posting',
    authority: 'P3.3–P3.9 / P4.10 (WAREHOUSE_POSTING_DISABLED, HIGH-01)',
    verificationBasis: 'No stock, batch, reservation, valuation, or GL execution.',
  }),
  Object.freeze({
    concern: 'Authorization',
    authority: 'src/shared/security.ts + domains.ts (NO_AI) + OD-10/P5-OD-01',
    verificationBasis: 'rolePermissionMatrixVerified remains false.',
  }),
]);

// ---------------------------------------------------------------------------
// Error Codes, Severity & Validation Result
// ---------------------------------------------------------------------------

export enum RelationshipArchErrorCode {
  MalformedInput = 'REL_ARCH_MALFORMED_INPUT',
  UnknownField = 'REL_ARCH_UNKNOWN_FIELD',
  PrototypePollutionKey = 'REL_ARCH_PROTOTYPE_POLLUTION_KEY',
  AccessorPropertyForbidden = 'REL_ARCH_ACCESSOR_PROPERTY_FORBIDDEN',
  CircularReference = 'REL_ARCH_CIRCULAR_REFERENCE',
  DepthOrNodeLimitExceeded = 'REL_ARCH_DEPTH_OR_NODE_LIMIT_EXCEEDED',
  CollectionLimitExceeded = 'REL_ARCH_COLLECTION_LIMIT_EXCEEDED',
  TextLimitExceeded = 'REL_ARCH_TEXT_LIMIT_EXCEEDED',
  DisallowedPiiField = 'REL_ARCH_DISALLOWED_PII_FIELD',
  MissingRequiredField = 'REL_ARCH_MISSING_REQUIRED_FIELD',
  InvalidIdentifier = 'REL_ARCH_INVALID_IDENTIFIER',
  InvalidLifecycleState = 'REL_ARCH_INVALID_LIFECYCLE_STATE',
  IllegalLifecycleTransition = 'REL_ARCH_ILLEGAL_LIFECYCLE_TRANSITION',
  SelfTransitionRejected = 'REL_ARCH_SELF_TRANSITION_REJECTED',
  TerminalStateLocked = 'REL_ARCH_TERMINAL_STATE_LOCKED',
  MissingTransitionEvidence = 'REL_ARCH_MISSING_TRANSITION_EVIDENCE',
  PartyHoldRestricted = 'REL_ARCH_PARTY_HOLD_RESTRICTED',
  PartyTerminalOrSuperseded = 'REL_ARCH_PARTY_TERMINAL_OR_SUPERSEDED',
  CrossRoleEvidenceReuseForbidden = 'REL_ARCH_CROSS_ROLE_EVIDENCE_REUSE_FORBIDDEN',
  CrossRoleMutationForbidden = 'REL_ARCH_CROSS_ROLE_MUTATION_FORBIDDEN',
  TenantMismatch = 'REL_ARCH_TENANT_MISMATCH',
  TenantContextUnverified = 'REL_ARCH_TENANT_CONTEXT_UNVERIFIED',
  WarehouseAccessUnavailable = 'REL_ARCH_WAREHOUSE_ACCESS_UNAVAILABLE',
  WarehouseAccessDenied = 'REL_ARCH_WAREHOUSE_ACCESS_DENIED',
  PermissionDenied = 'REL_ARCH_PERMISSION_DENIED',
  AiAuthorityForbidden = 'REL_ARCH_AI_AUTHORITY_FORBIDDEN',
  SegregationOfDutiesViolation = 'REL_ARCH_SOD_VIOLATION',
  InvalidApprovalEvidence = 'REL_ARCH_INVALID_APPROVAL_EVIDENCE',
  InvalidCompletenessState = 'REL_ARCH_INVALID_COMPLETENESS_STATE',
  InvalidNonClaims = 'REL_ARCH_INVALID_NON_CLAIMS',
  InvalidProvenance = 'REL_ARCH_INVALID_PROVENANCE',
  InvalidEffectiveDateRange = 'REL_ARCH_INVALID_EFFECTIVE_DATE_RANGE',
  InvalidVersion = 'REL_ARCH_INVALID_VERSION',
  StaleVersion = 'REL_ARCH_STALE_VERSION',
  TimestampRegression = 'REL_ARCH_TIMESTAMP_REGRESSION',
  ReplayedOrConflictingTransition = 'REL_ARCH_REPLAYED_OR_CONFLICTING_TRANSITION',
  OpenTransactionsPolicyUnresolved = 'REL_ARCH_OPEN_TRANSACTIONS_POLICY_UNRESOLVED',
  PolicyUnresolved = 'REL_ARCH_POLICY_UNRESOLVED',
}

export enum RelationshipArchSeverity {
  Info = 'INFO',
  Warning = 'WARNING',
  Error = 'ERROR',
  Critical = 'CRITICAL',
}

export interface RelationshipArchFinding {
  readonly code: RelationshipArchErrorCode;
  readonly severity: RelationshipArchSeverity;
  readonly field: string;
  readonly message: string;
}

export interface RelationshipArchValidationResult<TValue = true> {
  readonly valid: boolean;
  readonly value: TValue | null;
  readonly findings: readonly RelationshipArchFinding[];
  readonly contractVersion: typeof RELATIONSHIP_LIFECYCLE_ARCH_VERSION;
  readonly nonClaims: RelationshipLifecycleArchNonClaims;
}

// ---------------------------------------------------------------------------
// 1. Formal Party Lifecycle Transition Table (Resolves `P5R-F01`)
// ---------------------------------------------------------------------------

export interface PartyLifecycleRule {
  readonly from: PartyLifecycleStatus;
  readonly to: PartyLifecycleStatus;
  readonly requiredPermission: PermissionCode;
  readonly requiresSegregationOfDuties: boolean;
  readonly requiredEvidence: readonly string[];
  readonly approvalSubjectType: PartyApprovalSubjectType | null;
  readonly description: string;
}

export const PARTY_TERMINAL_STATES: readonly PartyLifecycleStatus[] = Object.freeze([
  'merged_superseded',
  'split_superseded',
  'archived',
]);

/**
 * Formal transition matrix over the exact 7 `PartyLifecycleStatus` states
 * declared in `src/shared/partyIdentityContracts.ts` (`p5.2.v1`).
 */
export const PARTY_LIFECYCLE_TRANSITIONS: readonly PartyLifecycleRule[] = Object.freeze([
  Object.freeze({
    from: 'unverified_draft',
    to: 'pending_review',
    requiredPermission: PARTY_PROVISIONAL_PERMISSIONS.WRITE,
    requiresSegregationOfDuties: false,
    requiredEvidence: Object.freeze(['identity_profile', 'provenance']),
    approvalSubjectType: null,
    description: 'Submit draft Party profile for manual review.',
  }),
  Object.freeze({
    from: 'unverified_draft',
    to: 'archived',
    requiredPermission: PARTY_PROVISIONAL_PERMISSIONS.ARCHIVE,
    requiresSegregationOfDuties: false,
    requiredEvidence: Object.freeze(['archive_reason']),
    approvalSubjectType: null,
    description: 'Archive abandoned draft Party without deletion.',
  }),
  Object.freeze({
    from: 'pending_review',
    to: 'unverified_draft',
    requiredPermission: PARTY_PROVISIONAL_PERMISSIONS.REVIEW,
    requiresSegregationOfDuties: false,
    requiredEvidence: Object.freeze(['return_reason']),
    approvalSubjectType: null,
    description: 'Return Party profile to draft for additional evidence.',
  }),
  Object.freeze({
    from: 'pending_review',
    to: 'active',
    requiredPermission: PARTY_PROVISIONAL_PERMISSIONS.ACTIVATE,
    requiresSegregationOfDuties: true,
    requiredEvidence: Object.freeze(['manual_review_evidence', 'approval_evidence']),
    approvalSubjectType: 'party_activation',
    description: 'Activate reviewed Party (does NOT auto-activate relationships).',
  }),
  Object.freeze({
    from: 'active',
    to: 'restricted_hold',
    requiredPermission: PARTY_PROVISIONAL_PERMISSIONS.HOLD,
    requiresSegregationOfDuties: false,
    requiredEvidence: Object.freeze(['hold_reason', 'approval_evidence']),
    approvalSubjectType: 'party_hold',
    description: 'Place Party on PARTY_HOLD without mutating/deleting child relationships.',
  }),
  Object.freeze({
    from: 'restricted_hold',
    to: 'active',
    requiredPermission: PARTY_PROVISIONAL_PERMISSIONS.RELEASE_HOLD,
    requiresSegregationOfDuties: true,
    requiredEvidence: Object.freeze(['hold_release_evidence', 'approval_evidence']),
    approvalSubjectType: 'party_hold_release',
    description: 'Release PARTY_HOLD with SoD approval evidence.',
  }),
  Object.freeze({
    from: 'active',
    to: 'merged_superseded',
    requiredPermission: PARTY_PROVISIONAL_PERMISSIONS.MERGE_APPROVE,
    requiresSegregationOfDuties: true,
    requiredEvidence: Object.freeze(['lineage_proposal_ref', 'approval_evidence']),
    approvalSubjectType: 'party_merge',
    description: 'Mark Party merged_superseded via immutable lineage (zero hard delete).',
  }),
  Object.freeze({
    from: 'active',
    to: 'split_superseded',
    requiredPermission: PARTY_PROVISIONAL_PERMISSIONS.SPLIT_APPROVE,
    requiresSegregationOfDuties: true,
    requiredEvidence: Object.freeze(['lineage_proposal_ref', 'approval_evidence']),
    approvalSubjectType: 'party_split',
    description: 'Mark Party split_superseded via immutable lineage (zero hard delete).',
  }),
  Object.freeze({
    from: 'active',
    to: 'archived',
    requiredPermission: PARTY_PROVISIONAL_PERMISSIONS.ARCHIVE,
    requiresSegregationOfDuties: true,
    requiredEvidence: Object.freeze(['archive_reason', 'approval_evidence']),
    approvalSubjectType: 'party_archive',
    description: 'Archive active Party permanently with SoD approval.',
  }),
  Object.freeze({
    from: 'restricted_hold',
    to: 'archived',
    requiredPermission: PARTY_PROVISIONAL_PERMISSIONS.ARCHIVE,
    requiresSegregationOfDuties: true,
    requiredEvidence: Object.freeze(['archive_reason', 'approval_evidence']),
    approvalSubjectType: 'party_archive',
    description: 'Archive held Party permanently with SoD approval.',
  }),
]);

// ---------------------------------------------------------------------------
// 2. P5-Owned Customer Lifecycle Boundary (Zero Existing Authority in Repo)
// ---------------------------------------------------------------------------

/**
 * Exact 7-state lifecycle from `P5-ENTITY-AND-DATA-INTEGRITY-MODEL.md`.
 * Distinct from `PartyLifecycleStatus` and `SupplierLifecycleStatus`.
 */
export type CustomerLifecycleStatus =
  | 'unverified_draft'
  | 'pending_review'
  | 'active'
  | 'inactive'
  | 'suspended'
  | 'blocked'
  | 'archived';

export type CustomerClass =
  | 'retailer'
  | 'sub_distributor'
  | 'wholesaler'
  | 'modern_trade'
  | 'institutional'
  | 'other';

/**
 * Provisional Customer permission codes (`rolePermissionMatrixVerified: false`).
 * Aligned with `P5-RELIABILITY-SECURITY-AND-FAILURE-MODEL.md:90`.
 */
export const CUSTOMER_PROVISIONAL_PERMISSIONS = {
  READ: `${DomainId.CoreDistribution}:customer:read` as PermissionCode,
  WRITE: `${DomainId.CoreDistribution}:customer:write` as PermissionCode,
  REVIEW: `${DomainId.CoreDistribution}:customer:review` as PermissionCode,
  ACTIVATE: `${DomainId.CoreDistribution}:customer:activate` as PermissionCode,
  SUSPEND: `${DomainId.CoreDistribution}:customer:suspend` as PermissionCode,
  BLOCK: `${DomainId.CoreDistribution}:customer:block` as PermissionCode,
  ARCHIVE: `${DomainId.CoreDistribution}:customer:archive` as PermissionCode,
} as const;

export interface CustomerLifecycleRule {
  readonly from: CustomerLifecycleStatus;
  readonly to: CustomerLifecycleStatus;
  readonly requiredPermission: PermissionCode;
  readonly requiresSegregationOfDuties: boolean;
  readonly requiredEvidence: readonly string[];
  readonly description: string;
}

export const CUSTOMER_TERMINAL_STATES: readonly CustomerLifecycleStatus[] = Object.freeze([
  'archived',
]);

/**
 * 12-edge independent Customer lifecycle mirroring the approved P5 design diagram.
 * Never permits direct `blocked -> active`; `archived` is strictly terminal.
 */
export const CUSTOMER_LIFECYCLE_TRANSITIONS: readonly CustomerLifecycleRule[] = Object.freeze([
  Object.freeze({
    from: 'unverified_draft',
    to: 'pending_review',
    requiredPermission: CUSTOMER_PROVISIONAL_PERMISSIONS.WRITE,
    requiresSegregationOfDuties: false,
    requiredEvidence: Object.freeze(['profile_evidence', 'provenance']),
    description: 'Submit customer profile evidence for manual review.',
  }),
  Object.freeze({
    from: 'pending_review',
    to: 'unverified_draft',
    requiredPermission: CUSTOMER_PROVISIONAL_PERMISSIONS.REVIEW,
    requiresSegregationOfDuties: false,
    requiredEvidence: Object.freeze(['return_reason']),
    description: 'Return customer profile to draft for additional evidence.',
  }),
  Object.freeze({
    from: 'pending_review',
    to: 'active',
    requiredPermission: CUSTOMER_PROVISIONAL_PERMISSIONS.ACTIVATE,
    requiresSegregationOfDuties: true,
    requiredEvidence: Object.freeze(['manual_review_evidence', 'approval_evidence']),
    description: 'Activate reviewed customer relationship (no credit limit approval implied).',
  }),
  Object.freeze({
    from: 'active',
    to: 'inactive',
    requiredPermission: CUSTOMER_PROVISIONAL_PERMISSIONS.WRITE,
    requiresSegregationOfDuties: false,
    requiredEvidence: Object.freeze(['deactivation_reason']),
    description: 'Mark customer inactive for new business.',
  }),
  Object.freeze({
    from: 'inactive',
    to: 'active',
    requiredPermission: CUSTOMER_PROVISIONAL_PERMISSIONS.ACTIVATE,
    requiresSegregationOfDuties: true,
    requiredEvidence: Object.freeze(['reactivation_reason', 'approval_evidence']),
    description: 'Reactivate inactive customer with SoD approval.',
  }),
  Object.freeze({
    from: 'active',
    to: 'suspended',
    requiredPermission: CUSTOMER_PROVISIONAL_PERMISSIONS.SUSPEND,
    requiresSegregationOfDuties: false,
    requiredEvidence: Object.freeze(['suspension_reason']),
    description: 'Temporarily suspend customer pending manual review.',
  }),
  Object.freeze({
    from: 'suspended',
    to: 'active',
    requiredPermission: CUSTOMER_PROVISIONAL_PERMISSIONS.ACTIVATE,
    requiresSegregationOfDuties: true,
    requiredEvidence: Object.freeze(['clearance_evidence', 'approval_evidence']),
    description: 'Reinstate suspended customer after manual clearance with SoD.',
  }),
  Object.freeze({
    from: 'suspended',
    to: 'blocked',
    requiredPermission: CUSTOMER_PROVISIONAL_PERMISSIONS.BLOCK,
    requiresSegregationOfDuties: true,
    requiredEvidence: Object.freeze(['block_reason', 'approval_evidence']),
    description: 'Escalate suspended customer to blocked.',
  }),
  Object.freeze({
    from: 'active',
    to: 'blocked',
    requiredPermission: CUSTOMER_PROVISIONAL_PERMISSIONS.BLOCK,
    requiresSegregationOfDuties: true,
    requiredEvidence: Object.freeze(['block_reason', 'approval_evidence']),
    description: 'Block active customer from new business.',
  }),
  Object.freeze({
    from: 'blocked',
    to: 'suspended',
    requiredPermission: CUSTOMER_PROVISIONAL_PERMISSIONS.BLOCK,
    requiresSegregationOfDuties: true,
    requiredEvidence: Object.freeze(['unblock_review_evidence', 'approval_evidence']),
    description: 'Move blocked customer to suspended for re-evaluation (never directly to active).',
  }),
  Object.freeze({
    from: 'inactive',
    to: 'archived',
    requiredPermission: CUSTOMER_PROVISIONAL_PERMISSIONS.ARCHIVE,
    requiresSegregationOfDuties: false,
    requiredEvidence: Object.freeze(['archive_reason']),
    description: 'Archive inactive customer permanently.',
  }),
  Object.freeze({
    from: 'blocked',
    to: 'archived',
    requiredPermission: CUSTOMER_PROVISIONAL_PERMISSIONS.ARCHIVE,
    requiresSegregationOfDuties: true,
    requiredEvidence: Object.freeze(['archive_reason', 'approval_evidence']),
    description: 'Archive blocked customer permanently with SoD.',
  }),
]);

export interface CustomerOpenTransactionEvidence {
  readonly historyAvailable: boolean;
  readonly openOrderCount: number | null;
  readonly openClaimCount: number | null;
  readonly policyInput: PartyOwnerDecisionInput | null;
}

/**
 * P5-owned Customer relationship boundary contract.
 * `customerId` reuses P5.2 `CustomerId` (structurally assignable to `string`).
 * Contains ZERO credit limits, pricing tiers, or live sales-order execution.
 */
export interface CustomerRelationshipRecord {
  readonly customerRelationshipId: CustomerRelationshipId;
  readonly tenantId: TenantId;
  readonly partyId: PartyId;
  readonly customerId: CustomerId;
  readonly customerClass: CustomerClass;
  readonly warehouseScope: readonly WarehouseId[] | null;
  readonly lifecycleStatus: CustomerLifecycleStatus;
  readonly verificationEvidenceRefs: readonly PartyIdentityEvidenceId[];
  readonly customerPolicyStatus: 'UNRESOLVED_POLICY_REQUIRED';
  readonly effectiveWindow: EffectiveDateWindow;
  readonly completeness: EvidenceCompletenessState;
  readonly version: number;
  readonly provenance: PartyProvenanceRecord;
  readonly unresolvedPolicyInputs: readonly PartyOwnerDecisionInput[];
  readonly nonClaims: RelationshipLifecycleArchNonClaims;
}

// ---------------------------------------------------------------------------
// 3. Cross-Relationship Constraint & Transition Contracts
// ---------------------------------------------------------------------------

export type RelationshipRoleKind = 'supplier' | 'customer';

export type CrossRelationshipOutcome =
  | 'ALLOWED_INDEPENDENT'
  | 'BLOCKED_PARTY_HOLD'
  | 'BLOCKED_PARTY_SUPERSEDED_OR_ARCHIVED'
  | 'BLOCKED_CROSS_ROLE_EVIDENCE_REUSE';

export interface CrossRelationshipConstraintInput {
  readonly tenantId: TenantId;
  readonly partyId: PartyId;
  readonly partyLifecycleStatus: PartyLifecycleStatus;
  readonly partyHoldEvidence: PartyHoldRestrictionEvidence | null;
  readonly targetRoleKind: RelationshipRoleKind;
  readonly currentTargetStatus: SupplierLifecycleStatus | CustomerLifecycleStatus;
  readonly nextTargetStatus: SupplierLifecycleStatus | CustomerLifecycleStatus;
  readonly siblingRoleKind: RelationshipRoleKind | null;
  readonly siblingCurrentStatus: SupplierLifecycleStatus | CustomerLifecycleStatus | null;
  readonly evidenceSourceRoleKind: RelationshipRoleKind | null;
  readonly referenceTimeIso?: string;
}

export interface CrossRelationshipConstraintResult {
  readonly outcome: CrossRelationshipOutcome;
  readonly allowed: boolean;
  readonly supplierStatusMutated: false;
  readonly customerStatusMutated: false;
  readonly partyStatusMutated: false;
  readonly crossRoleEvidenceAutoShared: false;
  readonly reason: string;
}

export interface PartyLifecycleTransitionEvent {
  readonly eventId: PartyLifecycleHistoryId;
  readonly tenantId: TenantId;
  readonly partyId: PartyId;
  readonly previousStatus: PartyLifecycleStatus;
  readonly nextStatus: PartyLifecycleStatus;
  readonly previousVersion: number;
  readonly nextVersion: number;
  readonly actorId: ActorId;
  readonly actorKind: ActorKind;
  readonly reasonDetail: string;
  readonly evidenceRefs: readonly string[];
  readonly approvalEvidence: PartyApprovalEvidenceRecord | null;
  readonly idempotencyKey: string;
  readonly effectiveAtIso: string;
  readonly childRelationshipsMutated: false;
  readonly isDurableIdempotency: false;
  readonly isPersistedAuditRecord: false;
}

export interface PartyLifecycleTransitionRequest {
  readonly currentParty: PartyIdentityRecord;
  readonly targetStatus: PartyLifecycleStatus;
  readonly expectedVersion: number;
  readonly nextVersion: number;
  readonly idempotencyKey: string;
  readonly priorSubmittedIdempotencyKeys: readonly string[];
  readonly reasonDetail: string;
  readonly providedEvidence: readonly string[];
  readonly approvalEvidence: PartyApprovalEvidenceRecord | null;
  readonly effectiveAtIso: string;
  readonly referenceTimeIso?: string;
  readonly actor: AuthPrincipal;
  readonly submitterActorId: ActorId;
  readonly tenantContext: TenantContext;
}

export interface CustomerRelationshipTransitionEvent {
  readonly eventId: CustomerRelationshipHistoryId;
  readonly customerRelationshipId: CustomerRelationshipId;
  readonly tenantId: TenantId;
  readonly partyId: PartyId;
  readonly customerId: CustomerId;
  readonly previousStatus: CustomerLifecycleStatus;
  readonly nextStatus: CustomerLifecycleStatus;
  readonly previousVersion: number;
  readonly nextVersion: number;
  readonly actorId: ActorId;
  readonly actorKind: ActorKind;
  readonly reasonDetail: string;
  readonly evidenceRefs: readonly string[];
  readonly approvalEvidence: PartyApprovalEvidenceRecord | null;
  readonly idempotencyKey: string;
  readonly effectiveAtIso: string;
  readonly supplierRelationshipMutated: false;
  readonly partyStatusMutated: false;
  readonly isDurableIdempotency: false;
  readonly isPersistedAuditRecord: false;
}

export interface CustomerRelationshipTransitionRequest {
  readonly currentRecord: CustomerRelationshipRecord;
  readonly partyRecord: PartyIdentityRecord;
  readonly partyHoldEvidence: PartyHoldRestrictionEvidence | null;
  readonly targetStatus: CustomerLifecycleStatus;
  readonly expectedVersion: number;
  readonly nextVersion: number;
  readonly idempotencyKey: string;
  readonly priorSubmittedIdempotencyKeys: readonly string[];
  readonly reasonDetail: string;
  readonly providedEvidence: readonly string[];
  readonly approvalEvidence: PartyApprovalEvidenceRecord | null;
  readonly openTransactionEvidence: CustomerOpenTransactionEvidence | null;
  readonly effectiveAtIso: string;
  readonly referenceTimeIso?: string;
  readonly actor: AuthPrincipal;
  readonly submitterActorId: ActorId;
  readonly tenantContext: TenantContext;
  readonly warehouseAccessGrant: WarehouseAccessGrant | null | undefined;
}

/**
 * Snapshot uniting one canonical Party with optional independent Supplier &
 * Customer relationships to verify cross-role isolation and evidence separation.
 */
export interface UnifiedPartyRelationshipSnapshot {
  readonly tenantId: TenantId;
  readonly party: PartyIdentityRecord;
  readonly supplierRelationship: SupplierRelationshipRecord | null;
  readonly customerRelationship: CustomerRelationshipRecord | null;
  readonly expectedSupplierId?: SupplierId | null;
  readonly nonClaims: RelationshipLifecycleArchNonClaims;
}
