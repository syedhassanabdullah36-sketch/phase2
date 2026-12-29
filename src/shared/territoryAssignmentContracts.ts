/**
 * P10.05 — Effective-Dated Territory Assignments Contracts.
 *
 * Pure, database-agnostic, isomorphic TypeScript contracts layered on
 * P10.01 (`fieldSalesFoundationContracts.ts`), P10.02
 * (`territoryHierarchyContracts.ts`), P10.03 (`territoryGeospatialContracts.ts`),
 * P10.04 (`customerGeographyContracts.ts`), and existing P5/security identity
 * references (`PartyId`, `CustomerId`, `OutletId`, `ActorId`).
 *
 * STRICT BOUNDARIES:
 * - Customer identity remains owned by P5.
 * - Employee identity and employment eligibility remain owned by P11 (no
 *   canonical P11 contract or P5 EmployeeId directory exists in this repo
 *   snapshot; employee references reuse security `ActorId` + optional P5
 *   `PartyId` + explicit P11 external reference without inventing EmployeeId).
 * - Does NOT assume every customer or employee must have exactly one territory.
 * - Does NOT treat every overlap as invalid (SECONDARY and TEMPORARY overlaps
 *   are explicitly representable).
 * - Zero assignment conflict-resolution engine (P10.06), zero beat definitions
 *   (P10.07), zero DB schemas/migrations/persistence, zero HTTP/mobile code.
 * - Zero edits to P5/P6/P7/P8/P9/P11, P10.01–P10.04, F6, or `src/shared/index.ts`.
 */

import { AiAuthorityLevel, DomainId } from './constants.ts';
import {
  P10_CUSTOMER_GEO_CONTRACT_VERSION,
  type P10CustomerReference,
} from './customerGeographyContracts.ts';
import {
  P10_FOUNDATION_CONTRACT_VERSION,
  type P10BiTemporalMetadata,
  type P10ConcurrencyMetadata,
  type P10ExternalEntityRef,
  type P10IsoUtcTimestamp,
  type P10TenantContextSource,
  type P10TerritoryId,
  type P10TraceContext,
} from './fieldSalesFoundationContracts.ts';
import type { PartyId } from './partyIdentityContracts.ts';
import type { ActorId, ActorKind, TenantId } from './security.ts';
import { P10_GEO_CONTRACT_VERSION } from './territoryGeospatialContracts.ts';
import { P10_TERRITORY_CONTRACT_VERSION } from './territoryHierarchyContracts.ts';

export const P10_ASSIGNMENT_CONTRACT_VERSION = 'p10.05.v1' as const;

// ---------------------------------------------------------------------------
// Branded P10.05 Identifiers
// ---------------------------------------------------------------------------

declare const p10TerritoryAssignmentIdBrand: unique symbol;
declare const p10TerritoryAssignmentVersionIdBrand: unique symbol;

export type P10TerritoryAssignmentId = string & {
  readonly [p10TerritoryAssignmentIdBrand]: true;
};
export type P10TerritoryAssignmentVersionId = string & {
  readonly [p10TerritoryAssignmentVersionIdBrand]: true;
};

export const P10_ASSIGNMENT_ID_PREFIX = 'tasg_' as const;
export const P10_ASSIGNMENT_VERSION_ID_PREFIX = 'tasv_' as const;

export const asP10TerritoryAssignmentId = (v: string): P10TerritoryAssignmentId =>
  v as P10TerritoryAssignmentId;
export const asP10TerritoryAssignmentVersionId = (v: string): P10TerritoryAssignmentVersionId =>
  v as P10TerritoryAssignmentVersionId;

// ---------------------------------------------------------------------------
// Strict P10.05 Non-Claims
// ---------------------------------------------------------------------------

export interface P10AssignmentNonClaims {
  readonly contractVersion: typeof P10_ASSIGNMENT_CONTRACT_VERSION;
  readonly foundationVersion: typeof P10_FOUNDATION_CONTRACT_VERSION;
  readonly territoryVersion: typeof P10_TERRITORY_CONTRACT_VERSION;
  readonly geoBoundaryVersion: typeof P10_GEO_CONTRACT_VERSION;
  readonly customerGeoVersion: typeof P10_CUSTOMER_GEO_CONTRACT_VERSION;
  readonly hostDomainId: DomainId;
  readonly aiAuthorityLevel: AiAuthorityLevel;
  readonly isPersisted: false;
  readonly ownsCustomerIdentity: false;
  readonly ownsEmployeeIdentity: false;
  readonly verifiesEmploymentEligibility: false;
  readonly hasCanonicalP11ContractInRepo: false;
  readonly hasCanonicalP5EmployeeId: false;
  readonly assumesSingleTerritoryPerSubject: false;
  readonly treatsAllOverlapsInvalid: false;
  readonly includesConflictResolutionEngine: false;
  readonly includesBeatDefinitions: false;
  readonly rewritesHistoricalFacts: false;
  readonly startsP1006OrLater: false;
}

export const P10_ASSIGNMENT_NON_CLAIMS: P10AssignmentNonClaims = Object.freeze({
  contractVersion: P10_ASSIGNMENT_CONTRACT_VERSION,
  foundationVersion: P10_FOUNDATION_CONTRACT_VERSION,
  territoryVersion: P10_TERRITORY_CONTRACT_VERSION,
  geoBoundaryVersion: P10_GEO_CONTRACT_VERSION,
  customerGeoVersion: P10_CUSTOMER_GEO_CONTRACT_VERSION,
  hostDomainId: DomainId.CoreDistribution,
  aiAuthorityLevel: AiAuthorityLevel.None,
  isPersisted: false as const,
  ownsCustomerIdentity: false as const,
  ownsEmployeeIdentity: false as const,
  verifiesEmploymentEligibility: false as const,
  hasCanonicalP11ContractInRepo: false as const,
  hasCanonicalP5EmployeeId: false as const,
  assumesSingleTerritoryPerSubject: false as const,
  treatsAllOverlapsInvalid: false as const,
  includesConflictResolutionEngine: false as const,
  includesBeatDefinitions: false as const,
  rewritesHistoricalFacts: false as const,
  startsP1006OrLater: false as const,
});

// ---------------------------------------------------------------------------
// Subject References (CUSTOMER -> P5; EMPLOYEE -> ActorId + P11 Ref)
// ---------------------------------------------------------------------------

export type P10AssignmentSubjectKind = 'CUSTOMER' | 'EMPLOYEE';

export interface P10CustomerAssignmentSubject {
  readonly kind: 'CUSTOMER';
  readonly customerRef: P10CustomerReference;
}

/**
 * Employee assignment subject reference.
 * Reuses existing security `ActorId` (and optional P5 `PartyId`) paired with
 * an explicit P11 external reference. Never invents a canonical `EmployeeId`.
 */
export interface P10EmployeeAssignmentSubject {
  readonly kind: 'EMPLOYEE';
  readonly tenantId: TenantId;
  readonly tenantSource: P10TenantContextSource;
  readonly actorId: ActorId;
  readonly partyId: PartyId | null;
  readonly p11SourceRef: P10ExternalEntityRef;
  readonly ownsEmployeeIdentity: false;
  readonly verifiesEmploymentEligibility: false;
  readonly hasCanonicalP11ContractInRepo: false;
  readonly hasCanonicalP5EmployeeId: false;
}

export type P10AssignmentSubjectRef =
  | P10CustomerAssignmentSubject
  | P10EmployeeAssignmentSubject;

export interface P10AssignmentTerritoryRef {
  readonly territoryId: P10TerritoryId;
  readonly tenantId: TenantId;
  readonly tenantSource: P10TenantContextSource;
}

// ---------------------------------------------------------------------------
// Roles, Classifications & Lifecycle
// ---------------------------------------------------------------------------

export type P10CustomerAssignmentRole =
  | 'account_coverage'
  | 'delivery_coverage'
  | 'service_coverage'
  | 'key_account_overlay';

export type P10EmployeeAssignmentRole =
  | 'sales_rep'
  | 'territory_manager'
  | 'merchandiser'
  | 'relief_coverage'
  | 'supervisor_overlay';

export type P10AssignmentRole = P10CustomerAssignmentRole | P10EmployeeAssignmentRole;

export const P10_CUSTOMER_ASSIGNMENT_ROLES: ReadonlySet<P10AssignmentRole> =
  new Set<P10AssignmentRole>([
    'account_coverage',
    'delivery_coverage',
    'service_coverage',
    'key_account_overlay',
  ]);

export const P10_EMPLOYEE_ASSIGNMENT_ROLES: ReadonlySet<P10AssignmentRole> =
  new Set<P10AssignmentRole>([
    'sales_rep',
    'territory_manager',
    'merchandiser',
    'relief_coverage',
    'supervisor_overlay',
  ]);

export type P10AssignmentClassification = 'PRIMARY' | 'SECONDARY' | 'TEMPORARY';

export const P10_ASSIGNMENT_CLASSIFICATIONS: readonly P10AssignmentClassification[] =
  Object.freeze(['PRIMARY', 'SECONDARY', 'TEMPORARY'] as const);

export type P10AssignmentLifecycleStatus =
  | 'DRAFT'
  | 'ACTIVE'
  | 'SUPERSEDED'
  | 'CANCELLED'
  | 'EXPIRED';

export const P10_ASSIGNMENT_LIFECYCLE_STATUSES: readonly P10AssignmentLifecycleStatus[] =
  Object.freeze(['DRAFT', 'ACTIVE', 'SUPERSEDED', 'CANCELLED', 'EXPIRED'] as const);

export const P10_ASSIGNMENT_TERMINAL_STATUSES: ReadonlySet<P10AssignmentLifecycleStatus> =
  new Set<P10AssignmentLifecycleStatus>(['SUPERSEDED', 'CANCELLED', 'EXPIRED']);

export const P10_ASSIGNMENT_LIFECYCLE_TRANSITIONS: Readonly<
  Record<P10AssignmentLifecycleStatus, readonly P10AssignmentLifecycleStatus[]>
> = Object.freeze({
  DRAFT: Object.freeze(['ACTIVE', 'CANCELLED'] as const),
  ACTIVE: Object.freeze(['SUPERSEDED', 'CANCELLED', 'EXPIRED'] as const),
  SUPERSEDED: Object.freeze([] as const),
  CANCELLED: Object.freeze([] as const),
  EXPIRED: Object.freeze([] as const),
});

export type P10AssignmentSourceKind =
  | 'manual_admin'
  | 'realignment_batch'
  | 'onboarding_workflow'
  | 'relief_request'
  | 'external_import';

export interface P10AssignmentProvenance {
  readonly sourceKind: P10AssignmentSourceKind;
  readonly sourceRef: string;
  readonly recordedAtUtc: P10IsoUtcTimestamp;
  readonly recordedByActorId: ActorId;
  readonly actorKind: ActorKind;
  readonly note: string | null;
}

// ---------------------------------------------------------------------------
// Territory Assignment Record & Transition / Overlap Summary Contracts
// ---------------------------------------------------------------------------

export interface P10TerritoryAssignmentRecord {
  readonly contractVersion: typeof P10_ASSIGNMENT_CONTRACT_VERSION;
  readonly assignmentId: P10TerritoryAssignmentId;
  readonly assignmentVersionId: P10TerritoryAssignmentVersionId;
  readonly tenantId: TenantId;
  readonly tenantSource: P10TenantContextSource;
  readonly subject: P10AssignmentSubjectRef;
  readonly territoryRef: P10AssignmentTerritoryRef;
  readonly assignmentRole: P10AssignmentRole;
  readonly classification: P10AssignmentClassification;
  readonly status: P10AssignmentLifecycleStatus;
  readonly assignmentReason: string;
  readonly provenance: P10AssignmentProvenance;
  readonly supersedesAssignmentVersionId: P10TerritoryAssignmentVersionId | null;
  readonly biTemporal: P10BiTemporalMetadata;
  readonly concurrency: P10ConcurrencyMetadata;
  readonly trace: P10TraceContext | null;
  readonly transitionReason: string | null;
  readonly transitionedAtUtc: P10IsoUtcTimestamp | null;
  readonly transitionedByActorId: ActorId | null;
  readonly preservesHistoricalRecord: true;
}

export interface P10AssignmentTransitionInput {
  readonly record: P10TerritoryAssignmentRecord;
  readonly targetStatus: P10AssignmentLifecycleStatus;
  readonly transitionedAtUtc: P10IsoUtcTimestamp;
  readonly transitionedByActorId: ActorId;
  readonly actorKind: ActorKind;
  readonly reason: string | null;
}

export interface P10CompatibleOverlapSummary {
  readonly assignmentIdA: P10TerritoryAssignmentId;
  readonly assignmentIdB: P10TerritoryAssignmentId;
  readonly overlapKind:
    | 'primary_with_secondary'
    | 'secondary_with_secondary'
    | 'temporary_overlay'
    | 'distinct_role_overlap';
}

export interface P10AssignmentSetValidationSummary {
  readonly totalAssignments: number;
  readonly activeCount: number;
  readonly compatibleOverlaps: readonly P10CompatibleOverlapSummary[];
  readonly assumesSingleTerritoryPerSubject: false;
  readonly includesConflictResolutionEngine: false;
}

// ---------------------------------------------------------------------------
// Error & Result Contracts
// ---------------------------------------------------------------------------

export enum P10AssignmentErrorCode {
  HostileInput = 'P10A_HOSTILE_INPUT',
  MalformedInput = 'P10A_MALFORMED_INPUT',
  UnsupportedContractVersion = 'P10A_UNSUPPORTED_CONTRACT_VERSION',
  InvalidAssignmentId = 'P10A_INVALID_ASSIGNMENT_ID',
  CrossTenantReference = 'P10A_CROSS_TENANT_REFERENCE',
  InvalidCustomerReference = 'P10A_INVALID_CUSTOMER_REFERENCE',
  InvalidEmployeeReference = 'P10A_INVALID_EMPLOYEE_REFERENCE',
  IdentityOwnershipClaimForbidden = 'P10A_IDENTITY_OWNERSHIP_CLAIM_FORBIDDEN',
  InvalidTerritoryReference = 'P10A_INVALID_TERRITORY_REFERENCE',
  TerritoryLifecycleIncompatible = 'P10A_TERRITORY_LIFECYCLE_INCOMPATIBLE',
  InvalidAssignmentRole = 'P10A_INVALID_ASSIGNMENT_ROLE',
  InvalidClassification = 'P10A_INVALID_CLASSIFICATION',
  InvalidLifecycleStatus = 'P10A_INVALID_LIFECYCLE_STATUS',
  InvalidLifecycleTransition = 'P10A_INVALID_LIFECYCLE_TRANSITION',
  MissingReason = 'P10A_MISSING_REASON',
  MissingProvenance = 'P10A_MISSING_PROVENANCE',
  DuplicateAssignment = 'P10A_DUPLICATE_ASSIGNMENT',
  ConflictingPrimaryAssignment = 'P10A_CONFLICTING_PRIMARY_ASSIGNMENT',
  HistoricalRewriteForbidden = 'P10A_HISTORICAL_REWRITE_FORBIDDEN',
  RetroactiveRewriteForbidden = 'P10A_RETROACTIVE_REWRITE_FORBIDDEN',
  VersionConflict = 'P10A_VERSION_CONFLICT',
  AiActorForbidden = 'P10A_AI_ACTOR_FORBIDDEN',
  InvalidTemporalRange = 'P10A_INVALID_TEMPORAL_RANGE',
  FoundationValidationFailed = 'P10A_FOUNDATION_VALIDATION_FAILED',
}

export interface P10AssignmentError {
  readonly code: P10AssignmentErrorCode;
  readonly path: string;
  readonly message: string;
}

export type P10AssignmentResult<T> =
  | { readonly ok: true; readonly value: T; readonly errors: readonly [] }
  | { readonly ok: false; readonly errors: readonly P10AssignmentError[] };
