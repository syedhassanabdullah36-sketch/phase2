/**
 * DISTROVA — P5.3: Supplier Relationship Contracts & Lifecycle Governance.
 *
 * Schema Version: `p5.3.v1`
 *
 * CANONICAL OWNERSHIP & REUSE BOUNDARY:
 * - Pure, deterministic, database-agnostic, browser-safe TypeScript contracts ONLY.
 * - Reuses `PartyId`, `PartyLifecycleStatus`, `PartyIdentityEvidenceId`,
 *   `PartyApprovalEvidenceRecord`, `PartyOwnerDecisionInput`, `PartyProvenanceRecord`,
 *   `PartyGovernanceNonClaims`, `PARTY_GOVERNANCE_NON_CLAIMS`, `PARTY_OPEN_BLOCKERS`,
 *   and `PARTY_CORE_DOMAIN_AI_LEVEL` from `./partyIdentityContracts.ts` (`p5.2.v1`).
 * - Reuses canonical `SupplierId`, `ProductId`, `BrandId`, `CategoryId`, `PrincipalId`
 *   from `./catalogue.ts` (ZERO competing supplier identity created).
 * - Reuses P4.3 `SupplierClassification`, `SupplierLifecycleStatus`,
 *   `SupplierVerificationStatus`, `SUPPLIER_LIFECYCLE_TRANSITIONS`,
 *   `SUPPLIER_TERMINAL_STATES`, `SUPPLIER_PROVISIONAL_PERMISSIONS`,
 *   `DISALLOWED_SUPPLIER_PII_FIELDS`, and `EffectiveDateWindow` verbatim
 *   from `./supplierIdentityContracts.ts` (ZERO new lifecycle states invented).
 * - References P4.2–P4.12 branded IDs only (zero duplication of commercial,
 *   pricing, purchasing, inspection, invoice-match, or valuation authorities).
 * - Reuses exact 4-member `EvidenceCompletenessState` from
 *   `./unifiedDistributorVisibility.ts`.
 * - Reuses `WarehouseAccessGrant` (`MW-GAP-10`) from
 *   `./securityTenantIsolationContracts.ts`.
 * - Deep-import ONLY — do NOT add to `src/shared/index.ts` (`P414-F03`).
 *
 * STRICT SCOPE BOUNDARIES (P5.3):
 * - ZERO Customer relationship lifecycle engine.
 * - ZERO Contact or Address master modules.
 * - ZERO process-local locks, repositories, DB persistence, HTTP, UI, or
 *   simulated idempotency.
 */

import type { BrandId, CategoryId, PrincipalId, ProductId, SupplierId } from './catalogue.ts';
import { AiAuthorityLevel } from './constants.ts';
import type {
  PartyApprovalEvidenceRecord,
  PartyGovernanceNonClaims,
  PartyId,
  PartyIdentityEvidenceId,
  PartyIdentityRecord,
  PartyLifecycleStatus,
  PartyOwnerDecisionInput,
  PartyProvenanceRecord,
} from './partyIdentityContracts.ts';
import {
  PARTY_CORE_DOMAIN_AI_LEVEL,
  PARTY_GOVERNANCE_NON_CLAIMS,
  PARTY_OPEN_BLOCKERS,
} from './partyIdentityContracts.ts';
import type {
  AcceptanceDecisionId,
  ApprovalId,
  AsnId,
  GoodsReceiptId,
  InspectionId,
  PurchaseOrderId,
  SupplierOfferId,
} from './procurementContracts.ts';
import type { ProcurementCostEvidenceId } from './procurementCostEvidenceContracts.ts';
import type { ActorId, ActorKind, AuthPrincipal, TenantContext, TenantId } from './security.ts';
import type { WarehouseAccessGrant } from './securityTenantIsolationContracts.ts';
import type { PriceListId } from './supplierCommercialOfferContracts.ts';
import type { ShipmentId } from './supplierDispatchAsnContracts.ts';
import {
  DISALLOWED_SUPPLIER_PII_FIELDS,
  SUPPLIER_LIFECYCLE_TRANSITIONS,
  SUPPLIER_PROVISIONAL_PERMISSIONS,
  SUPPLIER_TERMINAL_STATES,
  type EffectiveDateWindow,
  type SupplierClassification,
  type SupplierLifecycleRule,
  type SupplierLifecycleStatus,
  type SupplierVerificationStatus,
} from './supplierIdentityContracts.ts';
import type { InvoiceMatchRunId } from './supplierInvoiceMatchingContracts.ts';
import type { EvidenceCompletenessState } from './unifiedDistributorVisibility.ts';
import type { WarehouseId } from './warehouse.ts';

// ---------------------------------------------------------------------------
// Schema Version, Bounds & Re-exported Canonical Constants
// ---------------------------------------------------------------------------

export const SUPPLIER_RELATIONSHIP_CONTRACT_VERSION = 'p5.3.v1' as const;

export const MAX_SUPPLIER_REL_COLLECTION_SIZE = 200 as const;
export const MAX_SUPPLIER_REL_TEXT_LENGTH = 256 as const;
export const MAX_SUPPLIER_REL_REASON_LENGTH = 512 as const;
export const MAX_SUPPLIER_REL_ID_LENGTH = 128 as const;
export const MAX_SUPPLIER_REL_NESTING_DEPTH = 12 as const;
export const MAX_SUPPLIER_REL_SCANNED_NODES = 5_000 as const;

export {
  DISALLOWED_SUPPLIER_PII_FIELDS,
  PARTY_CORE_DOMAIN_AI_LEVEL,
  PARTY_GOVERNANCE_NON_CLAIMS,
  PARTY_OPEN_BLOCKERS,
  SUPPLIER_LIFECYCLE_TRANSITIONS,
  SUPPLIER_PROVISIONAL_PERMISSIONS,
  SUPPLIER_TERMINAL_STATES,
};

// ---------------------------------------------------------------------------
// Branded Identifiers (ZERO competing SupplierId)
// ---------------------------------------------------------------------------

declare const supplierRelationshipIdBrand: unique symbol;
declare const supplierRelationshipHistoryIdBrand: unique symbol;

export type SupplierRelationshipId = string & { readonly [supplierRelationshipIdBrand]: true };
export type SupplierRelationshipHistoryId = string & {
  readonly [supplierRelationshipHistoryIdBrand]: true;
};

// ---------------------------------------------------------------------------
// Error Codes, Severity & Validation Result Envelope
// ---------------------------------------------------------------------------

export enum SupplierRelationshipErrorCode {
  MalformedInput = 'SUP_REL_MALFORMED_INPUT',
  UnknownField = 'SUP_REL_UNKNOWN_FIELD',
  PrototypePollutionKey = 'SUP_REL_PROTOTYPE_POLLUTION_KEY',
  AccessorPropertyForbidden = 'SUP_REL_ACCESSOR_PROPERTY_FORBIDDEN',
  CircularReference = 'SUP_REL_CIRCULAR_REFERENCE',
  DepthOrNodeLimitExceeded = 'SUP_REL_DEPTH_OR_NODE_LIMIT_EXCEEDED',
  CollectionLimitExceeded = 'SUP_REL_COLLECTION_LIMIT_EXCEEDED',
  TextLimitExceeded = 'SUP_REL_TEXT_LIMIT_EXCEEDED',
  DisallowedPiiField = 'SUP_REL_DISALLOWED_PII_FIELD',
  MissingRequiredField = 'SUP_REL_MISSING_REQUIRED_FIELD',
  InvalidIdentifier = 'SUP_REL_INVALID_IDENTIFIER',
  InvalidClassification = 'SUP_REL_INVALID_CLASSIFICATION',
  InvalidDesignation = 'SUP_REL_INVALID_DESIGNATION',
  InvalidLifecycleState = 'SUP_REL_INVALID_LIFECYCLE_STATE',
  IllegalLifecycleTransition = 'SUP_REL_ILLEGAL_LIFECYCLE_TRANSITION',
  SelfTransitionRejected = 'SUP_REL_SELF_TRANSITION_REJECTED',
  TerminalStateLocked = 'SUP_REL_TERMINAL_STATE_LOCKED',
  MissingTransitionEvidence = 'SUP_REL_MISSING_TRANSITION_EVIDENCE',
  PartyHoldRestricted = 'SUP_REL_PARTY_HOLD_RESTRICTED',
  PartyStatusContradiction = 'SUP_REL_PARTY_STATUS_CONTRADICTION',
  DuplicateRelationship = 'SUP_REL_DUPLICATE_RELATIONSHIP',
  DuplicateSupplierBridge = 'SUP_REL_DUPLICATE_SUPPLIER_BRIDGE',
  TenantMismatch = 'SUP_REL_TENANT_MISMATCH',
  TenantContextUnverified = 'SUP_REL_TENANT_CONTEXT_UNVERIFIED',
  WarehouseAccessUnavailable = 'SUP_REL_WAREHOUSE_ACCESS_UNAVAILABLE',
  WarehouseAccessDenied = 'SUP_REL_WAREHOUSE_ACCESS_DENIED',
  PermissionDenied = 'SUP_REL_PERMISSION_DENIED',
  AiAuthorityForbidden = 'SUP_REL_AI_AUTHORITY_FORBIDDEN',
  SegregationOfDutiesViolation = 'SUP_REL_SOD_VIOLATION',
  UnauthorizedContactRep = 'SUP_REL_UNAUTHORIZED_CONTACT_REP',
  InvalidCommercialRef = 'SUP_REL_INVALID_COMMERCIAL_REF',
  InvalidCompletenessState = 'SUP_REL_INVALID_COMPLETENESS_STATE',
  InvalidNonClaims = 'SUP_REL_INVALID_NON_CLAIMS',
  InvalidProvenance = 'SUP_REL_INVALID_PROVENANCE',
  InvalidEffectiveDateRange = 'SUP_REL_INVALID_EFFECTIVE_DATE_RANGE',
  InvalidVersion = 'SUP_REL_INVALID_VERSION',
  StaleVersion = 'SUP_REL_STALE_VERSION',
  TimestampRegression = 'SUP_REL_TIMESTAMP_REGRESSION',
  ReplayedOrConflictingTransition = 'SUP_REL_REPLAYED_OR_CONFLICTING_TRANSITION',
  OpenTransactionsPolicyUnresolved = 'SUP_REL_OPEN_TRANSACTIONS_POLICY_UNRESOLVED',
  InvalidApprovalEvidence = 'SUP_REL_INVALID_APPROVAL_EVIDENCE',
  InvalidHistoryEntry = 'SUP_REL_INVALID_HISTORY_ENTRY',
}

export enum SupplierRelationshipSeverity {
  Info = 'INFO',
  Warning = 'WARNING',
  Error = 'ERROR',
  Critical = 'CRITICAL',
}

export interface SupplierRelationshipFinding {
  readonly code: SupplierRelationshipErrorCode;
  readonly severity: SupplierRelationshipSeverity;
  readonly field: string;
  readonly message: string;
}

export interface SupplierRelationshipNonClaims extends PartyGovernanceNonClaims {
  readonly isCustomerRelationshipAuthority: false;
  readonly isContactOrAddressMaster: false;
  readonly duplicatesP4CommercialAuthority: false;
  readonly isAutomaticSupplierRanking: false;
  readonly isPersistedIdempotency: false;
  readonly partyRelationshipIndependencePreserved: true;
  readonly supplierRelationshipVersion: typeof SUPPLIER_RELATIONSHIP_CONTRACT_VERSION;
  readonly aiAuthorityLevel: AiAuthorityLevel.None;
}

export const SUPPLIER_RELATIONSHIP_NON_CLAIMS: SupplierRelationshipNonClaims = Object.freeze({
  ...PARTY_GOVERNANCE_NON_CLAIMS,
  isCustomerRelationshipAuthority: false,
  isContactOrAddressMaster: false,
  duplicatesP4CommercialAuthority: false,
  isAutomaticSupplierRanking: false,
  isPersistedIdempotency: false,
  partyRelationshipIndependencePreserved: true,
  supplierRelationshipVersion: SUPPLIER_RELATIONSHIP_CONTRACT_VERSION,
  aiAuthorityLevel: AiAuthorityLevel.None,
});

export interface SupplierRelationshipValidationResult<TValue = true> {
  readonly valid: boolean;
  readonly value: TValue | null;
  readonly findings: readonly SupplierRelationshipFinding[];
  readonly contractVersion: typeof SUPPLIER_RELATIONSHIP_CONTRACT_VERSION;
  readonly nonClaims: SupplierRelationshipNonClaims;
}

// ---------------------------------------------------------------------------
// Classification, Coverage, Contact Refs & Commercial Evidence Refs
// ---------------------------------------------------------------------------

export interface SupplierCoverageScope {
  readonly categoryIds: readonly CategoryId[];
  readonly principalIds: readonly PrincipalId[];
  readonly brandIds: readonly BrandId[];
  readonly productIds: readonly ProductId[];
  readonly warehouseScope: readonly WarehouseId[] | null;
}

export type SupplierStrategicTier =
  | 'standard'
  | 'preferred'
  | 'strategic_partner'
  | 'backup_only';

/**
 * Explicitly non-ranking, non-performance, non-quality designation (`S03-REQ-04`).
 */
export interface SupplierStrategicDesignation {
  readonly tier: SupplierStrategicTier;
  readonly rationale: string;
  readonly effectiveWindow: EffectiveDateWindow;
  readonly approvalEvidence: PartyApprovalEvidenceRecord | null;
  readonly isAutomatedRanking: false;
  readonly isPerformanceProof: false;
  readonly isQualityProof: false;
  readonly isAuthorizationProof: false;
}

export type SupplierCommercialStatus =
  | 'NO_COMMERCIAL_REFS'
  | 'UNVERIFIED_REFS_ONLY'
  | 'PENDING_POLICY_RATIFICATION';

/**
 * Reference-only contact pointer scoped to a supplier relationship (`S03-REQ-05`).
 * NEVER implies the Party contact is automatically an authorized supplier rep.
 */
export interface SupplierRelationshipContactRef {
  readonly contactRefId: string;
  readonly partyId: PartyId;
  readonly roleScope: 'procurement_orders' | 'dispatch_asn' | 'quality_claims' | 'billing_inquiry';
  readonly businessChannelType: 'business_phone' | 'business_email' | 'portal_ref';
  readonly isAuthorizedRepresentative: boolean;
  readonly authorizationEvidenceRef: string | null;
  readonly isPersonalPii: false;
}

/**
 * Reference-only pointer bag to existing P4.2–P4.12 authorities (`S03-REQ-06`).
 * NEVER duplicates pricing, purchasing, inspection, invoice, or valuation logic.
 */
export interface SupplierCommercialEvidenceRefs {
  readonly offerRefs: readonly SupplierOfferId[];
  readonly priceListRefs: readonly PriceListId[];
  readonly purchaseOrderRefs: readonly PurchaseOrderId[];
  readonly approvalRefs: readonly ApprovalId[];
  readonly asnRefs: readonly AsnId[];
  readonly shipmentRefs: readonly ShipmentId[];
  readonly goodsReceiptRefs: readonly GoodsReceiptId[];
  readonly inspectionRefs: readonly InspectionId[];
  readonly acceptanceDecisionRefs: readonly AcceptanceDecisionId[];
  readonly invoiceMatchRunRefs: readonly InvoiceMatchRunId[];
  readonly costEvidenceRefs: readonly ProcurementCostEvidenceId[];
  readonly completeness: EvidenceCompletenessState;
  readonly verificationStatus: 'UNVERIFIED_REFERENCE_ONLY' | 'EVIDENCE_MISSING' | 'UNAVAILABLE';
  readonly duplicatesP4Authority: false;
  readonly isVerifiedByReferenceAlone: false;
}

// ---------------------------------------------------------------------------
// Party-Hold & Open-Transaction Evidence Contracts (`S03-REQ-03`)
// ---------------------------------------------------------------------------

export interface PartyHoldRestrictionEvidence {
  readonly partyId: PartyId;
  readonly tenantId: TenantId;
  readonly partyLifecycleStatus: PartyLifecycleStatus;
  readonly isHoldActive: boolean;
  readonly holdReason: string | null;
  readonly holdApprovalEvidence: PartyApprovalEvidenceRecord | null;
  readonly releaseApprovalEvidence: PartyApprovalEvidenceRecord | null;
  readonly commercialRestrictionPolicy: PartyOwnerDecisionInput | null;
  readonly affectsUnrelatedRelationships: false;
}

export interface SupplierOpenTransactionEvidence {
  readonly historyAvailable: boolean;
  readonly openPoCount: number | null;
  readonly openGrnCount: number | null;
  readonly openClaimCount: number | null;
  readonly policyInput: PartyOwnerDecisionInput | null;
}

// ---------------------------------------------------------------------------
// Core Supplier Relationship Record (`S03-REQ-01`)
// ---------------------------------------------------------------------------

/**
 * Independent Supplier relationship bridging canonical P5.2 `PartyId` and
 * canonical P4.3 / `catalogue.ts` `SupplierId`.
 * Lifecycle uses P4.3 `SupplierLifecycleStatus` verbatim (distinct from `PartyLifecycleStatus`).
 */
export interface SupplierRelationshipRecord {
  readonly supplierRelationshipId: SupplierRelationshipId;
  readonly tenantId: TenantId;
  readonly partyId: PartyId;
  readonly supplierId: SupplierId;
  readonly classification: SupplierClassification;
  readonly coverage: SupplierCoverageScope;
  readonly strategicDesignation: SupplierStrategicDesignation | null;
  readonly lifecycleStatus: SupplierLifecycleStatus;
  readonly verificationStatus: SupplierVerificationStatus;
  readonly verificationEvidenceRefs: readonly PartyIdentityEvidenceId[];
  readonly commercialStatus: SupplierCommercialStatus;
  readonly commercialEvidenceRefs: SupplierCommercialEvidenceRefs;
  readonly contactRefs: readonly SupplierRelationshipContactRef[];
  readonly effectiveWindow: EffectiveDateWindow;
  readonly completeness: EvidenceCompletenessState;
  readonly version: number;
  readonly provenance: PartyProvenanceRecord;
  readonly unresolvedPolicyInputs: readonly PartyOwnerDecisionInput[];
  readonly nonClaims: SupplierRelationshipNonClaims;
}

// ---------------------------------------------------------------------------
// Relationship Transition & History Contracts (`S03-REQ-02`, `S03-REQ-07`)
// ---------------------------------------------------------------------------

export type SupplierTransitionReasonCode =
  | 'SUBMIT_FOR_REVIEW'
  | 'RETURN_TO_DRAFT'
  | 'ACTIVATE_AFTER_REVIEW'
  | 'DEACTIVATE_REQUESTED'
  | 'REACTIVATE_APPROVED'
  | 'SUSPEND_FOR_REVIEW'
  | 'REINSTATE_CLEARED'
  | 'BLOCK_ESCALATION'
  | 'UNBLOCK_TO_SUSPENDED'
  | 'ARCHIVE_FINAL';

export interface SupplierRelationshipTransitionEvent {
  readonly eventId: SupplierRelationshipHistoryId;
  readonly supplierRelationshipId: SupplierRelationshipId;
  readonly tenantId: TenantId;
  readonly partyId: PartyId;
  readonly supplierId: SupplierId;
  readonly previousStatus: SupplierLifecycleStatus;
  readonly nextStatus: SupplierLifecycleStatus;
  readonly previousVersion: number;
  readonly nextVersion: number;
  readonly actorId: ActorId;
  readonly actorKind: ActorKind;
  readonly reasonCode: SupplierTransitionReasonCode;
  readonly reasonDetail: string;
  readonly evidenceRefs: readonly string[];
  readonly approvalEvidence: PartyApprovalEvidenceRecord | null;
  readonly idempotencyKey: string;
  readonly effectiveAtIso: string;
  readonly isPersistedAuditRecord: false;
}

export interface SupplierRelationshipTransitionRequest {
  readonly currentRecord: SupplierRelationshipRecord;
  readonly partyRecord: PartyIdentityRecord;
  readonly partyHoldEvidence: PartyHoldRestrictionEvidence | null;
  readonly targetStatus: SupplierLifecycleStatus;
  readonly expectedVersion: number;
  readonly nextVersion: number;
  readonly idempotencyKey: string;
  readonly priorSubmittedIdempotencyKeys: readonly string[];
  readonly reasonCode: SupplierTransitionReasonCode;
  readonly reasonDetail: string;
  readonly providedEvidence: readonly string[];
  readonly approvalEvidence: PartyApprovalEvidenceRecord | null;
  readonly openTransactionEvidence: SupplierOpenTransactionEvidence | null;
  readonly effectiveAtIso: string;
  readonly referenceTimeIso?: string;
  readonly actor: AuthPrincipal;
  readonly submitterActorId: ActorId;
  readonly tenantContext: TenantContext;
  readonly warehouseAccessGrant: WarehouseAccessGrant | null | undefined;
}

export interface SupplierRelationshipTransitionRuleRef {
  readonly rule: SupplierLifecycleRule;
  readonly relationshipStatusDistinctFromParty: true;
}

export interface SupplierRelationshipUniquenessCheckInput {
  readonly tenantId: TenantId;
  readonly candidate: SupplierRelationshipRecord;
  readonly existingRelationships: readonly SupplierRelationshipRecord[];
}
