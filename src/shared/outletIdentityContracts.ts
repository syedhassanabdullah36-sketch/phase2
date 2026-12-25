/**
 * DISTROVA — P5.10: Outlet Identity & Customer Location Governance Contracts.
 *
 * Schema Version: `p5.10.v1`
 *
 * CANONICAL OWNERSHIP & REUSE BOUNDARY:
 * - Pure, deterministic, database-agnostic, browser-safe TypeScript contracts ONLY.
 * - Reuses P5.2 `PartyId`, `CustomerId` (string-assignable for P3.7.8/P3.7.9),
 *   `PartyProvenanceRecord`, `PartyGovernanceNonClaims`, `PARTY_GOVERNANCE_NON_CLAIMS`,
 *   `PartyEvidenceVerificationState`, `PartyApprovalEvidenceRecord`,
 *   `PartyOwnerDecisionInput`, `PartyIdentityRecord`, `DISALLOWED_PARTY_PII_FIELDS`,
 *   `PARTY_EVIDENCE_COMPLETENESS_STATES` verbatim.
 * - Reuses P5.4/P5.6 `CustomerLifecycleStatus`, `CustomerRelationshipId`,
 *   `CustomerRelationshipRecord` verbatim.
 * - Reuses P5.9 `ContactId`, `PartyContactAssociationId`,
 *   `PartyContactAssociationRecord`, `RepresentativeDesignationRecord` verbatim.
 * - Reuses P5.3 `PartyHoldRestrictionEvidence` and P4.3 `EffectiveDateWindow` verbatim.
 * - Deep-import ONLY — do NOT add to `src/shared/index.ts` (`P414-F03`).
 *
 * STRICT SCOPE BOUNDARIES (P5.10):
 * - An Outlet is NOT a Party, NOT a Customer, NOT a Warehouse (`WarehouseId`), and
 *   NOT a delivery route.
 * - ZERO competing Address Master entity (`AddressId` master is NOT defined here).
 * - ZERO GPS verification, geocoding, or physical-location verification claims.
 * - ZERO automatic merging of similar outlets; name, phone, and address are NOT unique.
 * - ZERO silent ownership transfer between Customers (unresolved policy / blocked).
 * - ZERO sales segmentation, creditworthiness, profitability rankings, or risk scores.
 * - ZERO commercial, financial, purchasing, or legal signing authority implied by
 *   outlet classification, contacts, or representatives.
 * - ZERO DB schemas, migrations, repositories, locks, APIs, UI, or durable guarantees.
 *
 * NOTE ON `P5-20-SESSION-ENGINEERING-PLAN.md` DELTA:
 * - The earlier roadmap listed Session 10 as *Addresses & Branch Location Contracts*.
 *   Per the authorized Session 10 directive, this module owns **Outlet Identity &
 *   Customer Location Governance** (`p5.10.v1`) while intentionally deferring any
 *   canonical Address Master module rather than duplicating or prematurely locking it.
 */

import { AiAuthorityLevel, DomainId } from './constants.ts';
import type {
  ContactId,
  PartyContactAssociationId,
  PartyContactAssociationRecord,
  RepresentativeDesignationRecord,
} from './partyContactContracts.ts';
import {
  PARTY_GOVERNANCE_NON_CLAIMS,
  type CustomerId,
  type PartyApprovalEvidenceRecord,
  type PartyEvidenceVerificationState,
  type PartyGovernanceNonClaims,
  type PartyId,
  type PartyIdentityRecord,
  type PartyOwnerDecisionInput,
  type PartyProvenanceRecord,
} from './partyIdentityContracts.ts';
import type {
  CustomerLifecycleStatus,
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
import type { PartyHoldRestrictionEvidence } from './supplierRelationshipContracts.ts';
import type { EvidenceCompletenessState, TextDirection } from './unifiedDistributorVisibility.ts';
import type { WarehouseId } from './warehouse.ts';

// ---------------------------------------------------------------------------
// Schema Version & Bounds
// ---------------------------------------------------------------------------

export const OUTLET_IDENTITY_CONTRACT_VERSION = 'p5.10.v1' as const;

export const MAX_OUTLET_COLLECTION_SIZE = 200 as const;
export const MAX_OUTLET_TEXT_LENGTH = 256 as const;
export const MAX_OUTLET_REASON_LENGTH = 512 as const;
export const MAX_OUTLET_ID_LENGTH = 128 as const;
export const MAX_OUTLET_NESTING_DEPTH = 12 as const;
export const MAX_OUTLET_SCANNED_NODES = 5_000 as const;
export const MIN_LATITUDE_MICRO_DEGREES = -90_000_000 as const;
export const MAX_LATITUDE_MICRO_DEGREES = 90_000_000 as const;
export const MIN_LONGITUDE_MICRO_DEGREES = -180_000_000 as const;
export const MAX_LONGITUDE_MICRO_DEGREES = 180_000_000 as const;

// ---------------------------------------------------------------------------
// Provisional RBAC Permissions (`rolePermissionMatrixVerified: false`)
// ---------------------------------------------------------------------------

/**
 * Provisional permission codes for Outlet contract checks.
 * Does NOT verify or ratify any production role-permission matrix (`P5-OD-01` / `OD-10`).
 */
export const OUTLET_PROVISIONAL_PERMISSIONS = Object.freeze({
  READ: `${DomainId.CoreDistribution}:outlet:read` as PermissionCode,
  WRITE: `${DomainId.CoreDistribution}:outlet:write` as PermissionCode,
  REVIEW: `${DomainId.CoreDistribution}:outlet:review` as PermissionCode,
  ACTIVATE: `${DomainId.CoreDistribution}:outlet:activate` as PermissionCode,
  SUSPEND: `${DomainId.CoreDistribution}:outlet:suspend` as PermissionCode,
  DEACTIVATE: `${DomainId.CoreDistribution}:outlet:deactivate` as PermissionCode,
  ARCHIVE: `${DomainId.CoreDistribution}:outlet:archive` as PermissionCode,
});

// ---------------------------------------------------------------------------
// Branded Identifiers (Does NOT redefine PartyId, CustomerId, WarehouseId, ContactId)
// ---------------------------------------------------------------------------

declare const outletIdBrand: unique symbol;
declare const outletLocationRefIdBrand: unique symbol;
declare const outletAddressEvidenceIdBrand: unique symbol;
declare const outletContactLinkIdBrand: unique symbol;
declare const outletTransitionEventIdBrand: unique symbol;
declare const outletOwnershipTransferRequestIdBrand: unique symbol;

export type OutletId = string & { readonly [outletIdBrand]: true };
export type OutletLocationRefId = string & { readonly [outletLocationRefIdBrand]: true };
export type OutletAddressEvidenceId = string & { readonly [outletAddressEvidenceIdBrand]: true };
export type OutletContactLinkId = string & { readonly [outletContactLinkIdBrand]: true };
export type OutletTransitionEventId = string & { readonly [outletTransitionEventIdBrand]: true };
export type OutletOwnershipTransferRequestId = string & {
  readonly [outletOwnershipTransferRequestIdBrand]: true;
};

// ---------------------------------------------------------------------------
// Explicit Non-Claims (`p5.10.v1`)
// ---------------------------------------------------------------------------

export interface OutletIdentityNonClaims extends PartyGovernanceNonClaims {
  readonly outletIdentityVersion: typeof OUTLET_IDENTITY_CONTRACT_VERSION;
  readonly isOutletMasterPersisted: false;
  readonly isAddressMasterAuthority: false;
  readonly isWarehouseIdentity: false;
  readonly isDeliveryRouteAuthority: false;
  readonly isGeocodingOrGpsVerified: false;
  readonly isPhysicalLocationVerified: false;
  readonly isOwnershipTransferApproved: false;
  readonly isCommercialPermissionGranted: false;
  readonly isSalesOrCreditSegmentation: false;
  readonly isGlobalNamePhoneOrAddressUnique: false;
  readonly isAutoMergeEnabled: false;
  readonly isDurableIdempotency: false;
  readonly isPersistedAuditRecord: false;
  readonly isRuntimeAuthorizationEnforced: false;
  readonly aiAuthorityLevel: AiAuthorityLevel.None;
}

export const OUTLET_IDENTITY_NON_CLAIMS: OutletIdentityNonClaims = Object.freeze({
  ...PARTY_GOVERNANCE_NON_CLAIMS,
  outletIdentityVersion: OUTLET_IDENTITY_CONTRACT_VERSION,
  isOutletMasterPersisted: false,
  isAddressMasterAuthority: false,
  isWarehouseIdentity: false,
  isDeliveryRouteAuthority: false,
  isGeocodingOrGpsVerified: false,
  isPhysicalLocationVerified: false,
  isOwnershipTransferApproved: false,
  isCommercialPermissionGranted: false,
  isSalesOrCreditSegmentation: false,
  isGlobalNamePhoneOrAddressUnique: false,
  isAutoMergeEnabled: false,
  isDurableIdempotency: false,
  isPersistedAuditRecord: false,
  isRuntimeAuthorizationEnforced: false,
  aiAuthorityLevel: AiAuthorityLevel.None,
});

// ---------------------------------------------------------------------------
// Error Codes, Severity & Validation Result Envelope
// ---------------------------------------------------------------------------

export enum OutletIdentityErrorCode {
  MalformedInput = 'OUTLET_MALFORMED_INPUT',
  UnknownField = 'OUTLET_UNKNOWN_FIELD',
  PrototypePollutionKey = 'OUTLET_PROTOTYPE_POLLUTION_KEY',
  AccessorPropertyForbidden = 'OUTLET_ACCESSOR_PROPERTY_FORBIDDEN',
  CircularReference = 'OUTLET_CIRCULAR_REFERENCE',
  DepthOrNodeLimitExceeded = 'OUTLET_DEPTH_OR_NODE_LIMIT_EXCEEDED',
  CollectionLimitExceeded = 'OUTLET_COLLECTION_LIMIT_EXCEEDED',
  TextLimitExceeded = 'OUTLET_TEXT_LIMIT_EXCEEDED',
  DisallowedPiiField = 'OUTLET_DISALLOWED_PII_FIELD',
  InvalidIdentifier = 'OUTLET_INVALID_IDENTIFIER',
  IdentityCollisionForbidden = 'OUTLET_IDENTITY_COLLISION_FORBIDDEN',
  WarehouseIdentityForbidden = 'OUTLET_WAREHOUSE_IDENTITY_FORBIDDEN',
  InvalidClassification = 'OUTLET_INVALID_CLASSIFICATION',
  CommercialAuthorityClaimForbidden = 'OUTLET_COMMERCIAL_AUTHORITY_CLAIM_FORBIDDEN',
  InvalidLocationState = 'OUTLET_INVALID_LOCATION_STATE',
  LocationEvidenceMissingOrUnverified = 'OUTLET_LOCATION_EVIDENCE_MISSING_OR_UNVERIFIED',
  LocationEvidenceConflicted = 'OUTLET_LOCATION_EVIDENCE_CONFLICTED',
  LocationEvidenceExpired = 'OUTLET_LOCATION_EVIDENCE_EXPIRED',
  AddressMasterClaimForbidden = 'OUTLET_ADDRESS_MASTER_CLAIM_FORBIDDEN',
  GeographicVerificationClaimForbidden = 'OUTLET_GEOGRAPHIC_VERIFICATION_CLAIM_FORBIDDEN',
  InvalidCoordinates = 'OUTLET_INVALID_COORDINATES',
  InvalidCountryCode = 'OUTLET_INVALID_COUNTRY_CODE',
  TenantMismatch = 'OUTLET_TENANT_MISMATCH',
  TenantContextUnverified = 'OUTLET_TENANT_CONTEXT_UNVERIFIED',
  CustomerOwnershipMismatch = 'OUTLET_CUSTOMER_OWNERSHIP_MISMATCH',
  PartyMismatch = 'OUTLET_PARTY_MISMATCH',
  CustomerLifecycleRestricted = 'OUTLET_CUSTOMER_LIFECYCLE_RESTRICTED',
  OwnershipTransferBlocked = 'OUTLET_OWNERSHIP_TRANSFER_BLOCKED',
  DuplicateOutletReference = 'OUTLET_DUPLICATE_REFERENCE',
  SimilarOutletNonMergeNotice = 'OUTLET_SIMILAR_NON_MERGE_NOTICE',
  InvalidLifecycleState = 'OUTLET_INVALID_LIFECYCLE_STATE',
  IllegalLifecycleTransition = 'OUTLET_ILLEGAL_LIFECYCLE_TRANSITION',
  SelfTransitionRejected = 'OUTLET_SELF_TRANSITION_REJECTED',
  TerminalStateLocked = 'OUTLET_TERMINAL_STATE_LOCKED',
  PartyHoldRestricted = 'OUTLET_PARTY_HOLD_RESTRICTED',
  PartyTerminalOrSuperseded = 'OUTLET_PARTY_TERMINAL_OR_SUPERSEDED',
  PermissionDenied = 'OUTLET_PERMISSION_DENIED',
  AiAuthorityForbidden = 'OUTLET_AI_AUTHORITY_FORBIDDEN',
  SegregationOfDutiesViolation = 'OUTLET_SOD_VIOLATION',
  InvalidApprovalEvidence = 'OUTLET_INVALID_APPROVAL_EVIDENCE',
  ContactScopeIsolationViolation = 'OUTLET_CONTACT_SCOPE_ISOLATION_VIOLATION',
  RepresentativeAuthorityClaimForbidden = 'OUTLET_REPRESENTATIVE_AUTHORITY_CLAIM_FORBIDDEN',
  InvalidEffectiveDateRange = 'OUTLET_INVALID_EFFECTIVE_DATE_RANGE',
  InvalidVersion = 'OUTLET_INVALID_VERSION',
  StaleVersion = 'OUTLET_STALE_VERSION',
  TimestampRegression = 'OUTLET_TIMESTAMP_REGRESSION',
  ReplayedTransition = 'OUTLET_REPLAYED_TRANSITION',
  InvalidProvenance = 'OUTLET_INVALID_PROVENANCE',
  InvalidCompletenessState = 'OUTLET_INVALID_COMPLETENESS_STATE',
  InvalidNonClaims = 'OUTLET_INVALID_NON_CLAIMS',
  MissingRequiredEvidence = 'OUTLET_MISSING_REQUIRED_EVIDENCE',
  PolicyUnresolved = 'OUTLET_POLICY_UNRESOLVED',
}

export enum OutletIdentitySeverity {
  Info = 'INFO',
  Warning = 'WARNING',
  Error = 'ERROR',
  Critical = 'CRITICAL',
}

export interface OutletIdentityFinding {
  readonly code: OutletIdentityErrorCode;
  readonly severity: OutletIdentitySeverity;
  readonly field: string;
  readonly message: string;
}

export interface OutletIdentityValidationResult<TValue = true> {
  readonly valid: boolean;
  readonly value: TValue | null;
  readonly findings: readonly OutletIdentityFinding[];
  readonly contractVersion: typeof OUTLET_IDENTITY_CONTRACT_VERSION;
  readonly nonClaims: OutletIdentityNonClaims;
}

// ---------------------------------------------------------------------------
// Non-Financial Outlet Classification (Zero Permissions / Zero Scoring)
// ---------------------------------------------------------------------------

export type OutletClassification =
  | 'retail_outlet'
  | 'wholesale_outlet'
  | 'branch'
  | 'delivery_destination'
  | 'other_approved_location';

export const OUTLET_CLASSIFICATIONS: readonly OutletClassification[] = Object.freeze([
  'retail_outlet',
  'wholesale_outlet',
  'branch',
  'delivery_destination',
  'other_approved_location',
]);

// ---------------------------------------------------------------------------
// Deterministic Outlet Lifecycle (Independent of Customer Lifecycle)
// ---------------------------------------------------------------------------

export type OutletLifecycleStatus =
  | 'draft'
  | 'pending_review'
  | 'active'
  | 'suspended'
  | 'inactive'
  | 'archived';

export const OUTLET_TERMINAL_STATES: readonly OutletLifecycleStatus[] = Object.freeze([
  'archived',
]);

export interface OutletLifecycleRule {
  readonly from: OutletLifecycleStatus;
  readonly to: OutletLifecycleStatus;
  readonly requiredPermission: PermissionCode;
  readonly requiresSegregationOfDuties: boolean;
  readonly requiresReason: true;
  readonly requiredEvidence: readonly string[];
  readonly requiresActiveCustomer: boolean;
  readonly blocksOnPartyHold: boolean;
  readonly description: string;
}

/**
 * Complete deterministic Outlet lifecycle transition table (13 edges).
 * `archived` is strictly terminal. Customer lifecycle suspension/archival
 * NEVER automatically destroys Outlet identity or historical records.
 */
export const OUTLET_LIFECYCLE_TRANSITIONS: readonly OutletLifecycleRule[] = Object.freeze([
  Object.freeze({
    from: 'draft',
    to: 'pending_review',
    requiredPermission: OUTLET_PROVISIONAL_PERMISSIONS.WRITE,
    requiresSegregationOfDuties: false,
    requiresReason: true,
    requiredEvidence: Object.freeze(['outlet_identity', 'provenance']),
    requiresActiveCustomer: false,
    blocksOnPartyHold: false,
    description: 'Submit draft Outlet for internal manual review.',
  }),
  Object.freeze({
    from: 'draft',
    to: 'archived',
    requiredPermission: OUTLET_PROVISIONAL_PERMISSIONS.ARCHIVE,
    requiresSegregationOfDuties: false,
    requiresReason: true,
    requiredEvidence: Object.freeze(['archive_reason']),
    requiresActiveCustomer: false,
    blocksOnPartyHold: false,
    description: 'Archive abandoned draft Outlet without hard delete.',
  }),
  Object.freeze({
    from: 'pending_review',
    to: 'draft',
    requiredPermission: OUTLET_PROVISIONAL_PERMISSIONS.REVIEW,
    requiresSegregationOfDuties: false,
    requiresReason: true,
    requiredEvidence: Object.freeze(['return_reason']),
    requiresActiveCustomer: false,
    blocksOnPartyHold: false,
    description: 'Return Outlet to draft for corrected or additional evidence.',
  }),
  Object.freeze({
    from: 'pending_review',
    to: 'active',
    requiredPermission: OUTLET_PROVISIONAL_PERMISSIONS.ACTIVATE,
    requiresSegregationOfDuties: true,
    requiresReason: true,
    requiredEvidence: Object.freeze(['manual_review_evidence']),
    requiresActiveCustomer: true,
    blocksOnPartyHold: true,
    description: 'Activate reviewed Outlet under an active Customer with no active Party hold.',
  }),
  Object.freeze({
    from: 'pending_review',
    to: 'archived',
    requiredPermission: OUTLET_PROVISIONAL_PERMISSIONS.ARCHIVE,
    requiresSegregationOfDuties: false,
    requiresReason: true,
    requiredEvidence: Object.freeze(['archive_reason']),
    requiresActiveCustomer: false,
    blocksOnPartyHold: false,
    description: 'Archive unactivated Outlet without hard delete.',
  }),
  Object.freeze({
    from: 'active',
    to: 'suspended',
    requiredPermission: OUTLET_PROVISIONAL_PERMISSIONS.SUSPEND,
    requiresSegregationOfDuties: false,
    requiresReason: true,
    requiredEvidence: Object.freeze(['suspension_reason']),
    requiresActiveCustomer: false,
    blocksOnPartyHold: false,
    description: 'Suspend Outlet independently without mutating Customer or Party.',
  }),
  Object.freeze({
    from: 'active',
    to: 'inactive',
    requiredPermission: OUTLET_PROVISIONAL_PERMISSIONS.DEACTIVATE,
    requiresSegregationOfDuties: false,
    requiresReason: true,
    requiredEvidence: Object.freeze(['deactivation_reason']),
    requiresActiveCustomer: false,
    blocksOnPartyHold: false,
    description: 'Deactivate Outlet while preserving identity and historical references.',
  }),
  Object.freeze({
    from: 'active',
    to: 'archived',
    requiredPermission: OUTLET_PROVISIONAL_PERMISSIONS.ARCHIVE,
    requiresSegregationOfDuties: true,
    requiresReason: true,
    requiredEvidence: Object.freeze(['archive_reason']),
    requiresActiveCustomer: false,
    blocksOnPartyHold: false,
    description: 'Archive active Outlet permanently with SoD; zero hard delete.',
  }),
  Object.freeze({
    from: 'suspended',
    to: 'active',
    requiredPermission: OUTLET_PROVISIONAL_PERMISSIONS.ACTIVATE,
    requiresSegregationOfDuties: true,
    requiresReason: true,
    requiredEvidence: Object.freeze(['clearance_evidence']),
    requiresActiveCustomer: true,
    blocksOnPartyHold: true,
    description: 'Reactivate suspended Outlet only when Customer is active and no Party hold blocks.',
  }),
  Object.freeze({
    from: 'suspended',
    to: 'inactive',
    requiredPermission: OUTLET_PROVISIONAL_PERMISSIONS.DEACTIVATE,
    requiresSegregationOfDuties: false,
    requiresReason: true,
    requiredEvidence: Object.freeze(['deactivation_reason']),
    requiresActiveCustomer: false,
    blocksOnPartyHold: false,
    description: 'Move suspended Outlet to inactive without mutating Customer.',
  }),
  Object.freeze({
    from: 'suspended',
    to: 'archived',
    requiredPermission: OUTLET_PROVISIONAL_PERMISSIONS.ARCHIVE,
    requiresSegregationOfDuties: true,
    requiresReason: true,
    requiredEvidence: Object.freeze(['archive_reason']),
    requiresActiveCustomer: false,
    blocksOnPartyHold: false,
    description: 'Archive suspended Outlet permanently with SoD.',
  }),
  Object.freeze({
    from: 'inactive',
    to: 'active',
    requiredPermission: OUTLET_PROVISIONAL_PERMISSIONS.ACTIVATE,
    requiresSegregationOfDuties: true,
    requiresReason: true,
    requiredEvidence: Object.freeze(['reactivation_evidence']),
    requiresActiveCustomer: true,
    blocksOnPartyHold: true,
    description: 'Reactivate inactive Outlet only when Customer is active and no Party hold blocks.',
  }),
  Object.freeze({
    from: 'inactive',
    to: 'archived',
    requiredPermission: OUTLET_PROVISIONAL_PERMISSIONS.ARCHIVE,
    requiresSegregationOfDuties: false,
    requiresReason: true,
    requiredEvidence: Object.freeze(['archive_reason']),
    requiresActiveCustomer: false,
    blocksOnPartyHold: false,
    description: 'Archive inactive Outlet permanently without hard delete.',
  }),
]);

// ---------------------------------------------------------------------------
// Separated Location Identity, Address Evidence & Coordinates (No Address Master)
// ---------------------------------------------------------------------------

export type OutletLocationState =
  | 'MISSING'
  | 'UNVERIFIED'
  | 'MANUALLY_REVIEWED_INTERNAL'
  | 'CONFLICTED'
  | 'EXPIRED'
  | 'REJECTED';

/**
 * Optional caller-declared integer micro-degree coordinates (no floating-point drift).
 * NEVER claims GPS verification, geocoding, or physical-location verification.
 */
export interface OutletGeographicCoordinatesRef {
  readonly latitudeMicroDegrees: number | null;
  readonly longitudeMicroDegrees: number | null;
  readonly coordinateSource: 'caller_declared' | 'not_provided';
  readonly isGpsVerified: false;
  readonly isGeocodingPerformed: false;
  readonly isPhysicalLocationVerified: false;
}

/**
 * Non-authoritative address evidence pointer scoped strictly to an Outlet.
 * Does NOT establish a competing Address Master (`isAuthoritativeAddressMaster: false`).
 */
export interface OutletAddressEvidenceRef {
  readonly addressEvidenceId: OutletAddressEvidenceId;
  readonly externalAddressRef: string | null;
  readonly addressLineText: string | null;
  readonly cityEn: string | null;
  readonly cityUr: string | null;
  readonly region: string | null;
  readonly countryCode: string | null;
  readonly postalCode: string | null;
  readonly verificationState: PartyEvidenceVerificationState;
  readonly isAuthoritativeAddressMaster: false;
  readonly isPersonalHomeAddress: false;
  readonly isPhysicalLocationVerified: false;
  readonly provenance: PartyProvenanceRecord;
}

/**
 * Separated physical-location and delivery-designation reference bound to one Outlet.
 * Explicitly distinct from Warehouse locations (`isWarehouseLocation: false`) and
 * delivery route authorities (`isDeliveryRouteAuthority: false`).
 */
export interface OutletLocationReferenceRecord {
  readonly locationRefId: OutletLocationRefId;
  readonly tenantId: TenantId;
  readonly outletId: OutletId;
  readonly locationState: OutletLocationState;
  readonly isDeliveryDestination: boolean;
  readonly deliveryWindowNote: string | null;
  readonly addressEvidence: OutletAddressEvidenceRef | null;
  readonly coordinates: OutletGeographicCoordinatesRef | null;
  readonly conflictNote: string | null;
  readonly completeness: EvidenceCompletenessState;
  readonly isWarehouseLocation: false;
  readonly isDeliveryRouteAuthority: false;
  readonly isAddressMasterAuthority: false;
  readonly isPhysicalLocationVerified: false;
  readonly provenance: PartyProvenanceRecord;
}

// ---------------------------------------------------------------------------
// Canonical P5-Owned Outlet Identity Record
// ---------------------------------------------------------------------------

/**
 * Canonical tenant-scoped Outlet identity linked to one Customer relationship.
 * Remains strictly separate from Party, Customer, Warehouse, and delivery route.
 */
export interface OutletIdentityRecord {
  readonly outletId: OutletId;
  readonly tenantId: TenantId;
  readonly customerId: CustomerId;
  readonly customerRelationshipId: CustomerRelationshipId;
  readonly partyId: PartyId;
  readonly displayNameEn: string;
  readonly displayNameUr: string | null;
  readonly textDirection: TextDirection;
  readonly outletCodeDeclared: string | null;
  readonly classification: OutletClassification;
  readonly grantsCommercialPermissions: false;
  readonly isCreditOrRiskTier: false;
  readonly isProfitabilityOrSalesRanking: false;
  readonly isSeparateParty: false;
  readonly isSeparateCustomer: false;
  readonly isWarehouseEntity: false;
  readonly isDeliveryRouteEntity: false;
  readonly isNamePhoneAddressUnique: false;
  readonly locationRef: OutletLocationReferenceRecord;
  readonly lifecycleStatus: OutletLifecycleStatus;
  readonly version: number;
  readonly completeness: EvidenceCompletenessState;
  readonly effectiveWindow: EffectiveDateWindow;
  readonly provenance: PartyProvenanceRecord;
  readonly unresolvedPolicyInputs: readonly PartyOwnerDecisionInput[];
  readonly nonClaims: OutletIdentityNonClaims;
}

// ---------------------------------------------------------------------------
// Outlet-Scoped Contact & Representative Integration (Reusing P5.9 Verbatim)
// ---------------------------------------------------------------------------

export interface OutletContactLinkRecord {
  readonly linkId: OutletContactLinkId;
  readonly tenantId: TenantId;
  readonly outletId: OutletId;
  readonly customerId: CustomerId;
  readonly customerRelationshipId: CustomerRelationshipId;
  readonly partyId: PartyId;
  readonly contactId: ContactId;
  readonly associationId: PartyContactAssociationId;
  readonly inheritsFromCustomerLevelRep: false;
  readonly grantsCommercialAuthority: false;
  readonly grantsPurchasingAuthority: false;
  readonly grantsPaymentAuthority: false;
  readonly grantsFinancialDataAccess: false;
  readonly grantsLegalSigningAuthority: false;
  readonly provenance: PartyProvenanceRecord;
  readonly nonClaims: OutletIdentityNonClaims;
}

export interface OutletContactScopeEvaluationInput {
  readonly outlet: OutletIdentityRecord;
  readonly association: PartyContactAssociationRecord;
  readonly designation: RepresentativeDesignationRecord | null;
  readonly link?: OutletContactLinkRecord | null;
  readonly expectedTenantId: TenantId;
  readonly referenceTimeIso?: string;
}

// ---------------------------------------------------------------------------
// Ownership Transfer, Lifecycle Transition & Local Uniqueness Contracts
// ---------------------------------------------------------------------------

export interface OutletOwnershipTransferRequest {
  readonly transferRequestId: OutletOwnershipTransferRequestId;
  readonly tenantId: TenantId;
  readonly outletId: OutletId;
  readonly sourceCustomerId: CustomerId;
  readonly targetCustomerId: CustomerId;
  readonly reasonDetail: string;
  readonly ownerPolicyApproval: PartyOwnerDecisionInput | null;
  readonly actor: AuthPrincipal;
  readonly tenantContext: TenantContext;
}

export interface OutletLifecycleTransitionRequest {
  readonly currentOutlet: OutletIdentityRecord;
  readonly customerRelationship: CustomerRelationshipRecord;
  readonly partyRecord: PartyIdentityRecord;
  readonly partyHoldEvidence: PartyHoldRestrictionEvidence | null;
  readonly targetStatus: OutletLifecycleStatus;
  readonly expectedVersion: number;
  readonly nextVersion: number;
  readonly idempotencyKey: string;
  readonly priorSubmittedIdempotencyKeys: readonly string[];
  readonly reasonDetail: string;
  readonly evidenceRefs: readonly string[];
  readonly requiredPermission: PermissionCode;
  readonly approvalEvidence: PartyApprovalEvidenceRecord | null;
  readonly submitterActorId: ActorId | null;
  readonly effectiveAtIso: string;
  readonly referenceTimeIso?: string;
  readonly knownWarehouseIds?: readonly WarehouseId[];
  readonly actor: AuthPrincipal;
  readonly tenantContext: TenantContext;
}

export interface OutletTransitionEvent {
  readonly eventId: OutletTransitionEventId;
  readonly tenantId: TenantId;
  readonly outletId: OutletId;
  readonly customerId: CustomerId;
  readonly customerRelationshipId: CustomerRelationshipId;
  readonly partyId: PartyId;
  readonly previousStatus: OutletLifecycleStatus;
  readonly nextStatus: OutletLifecycleStatus;
  readonly previousVersion: number;
  readonly nextVersion: number;
  readonly actorId: ActorId;
  readonly actorKind: ActorKind;
  readonly reasonDetail: string;
  readonly idempotencyKey: string;
  readonly effectiveAtIso: string;
  readonly customerStatusBefore: CustomerLifecycleStatus;
  readonly customerStatusMutated: false;
  readonly partyStatusMutated: false;
  readonly warehouseMutated: false;
  readonly isDurableIdempotency: false;
  readonly isPersistedAuditRecord: false;
}

export interface OutletUniquenessCheckResult {
  readonly valid: boolean;
  readonly uniquenessScope: 'LOCAL_CALLER_SUPPLIED_ONLY';
  readonly isDatabaseUnique: false;
  readonly duplicateOutletIds: readonly OutletId[];
  readonly similarNameOrAddressOutletIds: readonly OutletId[];
  readonly autoMergePerformed: false;
  readonly findings: readonly OutletIdentityFinding[];
}

export interface OutletCustomerArchivalDependencyResult {
  readonly outletCount: number;
  readonly activeOutletIds: readonly OutletId[];
  readonly outletIdentityPreserved: true;
  readonly hardDeletePermitted: false;
  readonly policyStatus: 'UNRESOLVED_POLICY_REQUIRED';
  readonly findings: readonly OutletIdentityFinding[];
}
