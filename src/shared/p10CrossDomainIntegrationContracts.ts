/**
 * P10.18 — Cross-Domain Integration Contracts.
 *
 * Pure, database-agnostic, isomorphic TypeScript contracts defining safe,
 * explicit ownership and read-only/correlation integration boundaries between
 * P10 (P10.01–P10.17) and P5, P6, P8, P9, and P11.
 *
 * STRICT BOUNDARIES:
 * - Pure contracts only: zero DB schemas, migrations, persistence, HTTP APIs,
 *   event transport, adapters, or background jobs.
 * - Zero creation or posting of P5, P6, P8, P9, or P11 authoritative records.
 * - Does NOT invent missing P11 contracts or a P5 EmployeeId.
 * - Preserves DELIVERY_LOCK_SUB_TIER = '5.75' and all upstream contract versions.
 * - Zero edits to P10.01–P10.17, P5–P9, P11, F6, or `src/shared/index.ts`.
 */

import { P10_CONFLICT_CONTRACT_VERSION } from './assignmentConflictContracts.ts';
import {
  P10_BEAT_MEMBERSHIP_CONTRACT_VERSION,
  type P10BeatMembershipId,
} from './beatCustomerMembershipContracts.ts';
import { P10_BEAT_CONTRACT_VERSION } from './beatDefinitionContracts.ts';
import { P10_RECURRENCE_CONTRACT_VERSION } from './beatRecurrenceContracts.ts';
import { AiAuthorityLevel, DomainId } from './constants.ts';
import {
  P10_CUSTOMER_GEO_CONTRACT_VERSION,
  type P10CustomerLocationId,
  type P10CustomerReference,
} from './customerGeographyContracts.ts';
import { P10_DAILY_PLAN_CONTRACT_VERSION } from './dailyBeatPlanContracts.ts';
import {
  DELIVERY_CONTRACT_VERSION,
  DELIVERY_LOCK_SUB_TIER,
  type DeliveryRouteId,
  type DeliveryTripId,
  type DeliveryTripStopId,
} from './deliveryContracts.ts';
import { P10_FIELD_EXCEPTION_CONTRACT_VERSION } from './fieldExceptionContracts.ts';
import {
  P10_FOUNDATION_CONTRACT_VERSION,
  type P10IsoUtcTimestamp,
  type P10TenantContextSource,
  type P10TraceContext,
} from './fieldSalesFoundationContracts.ts';
import {
  P10_FIELD_VISIT_CONTRACT_VERSION,
  type P10FieldVisitId,
} from './fieldVisitContracts.ts';
import { P10_GPS_EVIDENCE_CONTRACT_VERSION } from './gpsEvidenceContracts.ts';
import { P10_OFFLINE_SYNC_CONTRACT_VERSION } from './offlineSyncContracts.ts';
import { OUTLET_IDENTITY_CONTRACT_VERSION } from './outletIdentityContracts.ts';
import { PARTY_IDENTITY_CONTRACT_VERSION } from './partyIdentityContracts.ts';
import {
  P10_PUBLISHED_PLAN_CONTRACT_VERSION,
  type P10PublishedPlanId,
} from './publishedBeatPlanContracts.ts';
import { P10_ROUTE_INTELLIGENCE_CONTRACT_VERSION } from './routeIntelligenceContracts.ts';
import {
  SALES_ORDER_CONTRACT_VERSION,
  type InvoiceId,
  type SaleId,
  type SalesOrderId,
  type SalesReturnId,
} from './salesOrderContracts.ts';
import type { ActorId, ActorKind, TenantId } from './security.ts';
import {
  P10_ASSIGNMENT_CONTRACT_VERSION,
  type P10EmployeeAssignmentSubject,
} from './territoryAssignmentContracts.ts';
import { P10_GEO_CONTRACT_VERSION } from './territoryGeospatialContracts.ts';
import { P10_TERRITORY_CONTRACT_VERSION } from './territoryHierarchyContracts.ts';
import {
  VAN_SALES_CONTRACT_VERSION,
  type CustomerVisitId,
  type VanDeliveryLinkId,
  type VanReturnRequestId,
  type VanSaleRequestId,
  type VanTripId,
} from './vanSalesContracts.ts';
import { P10_WORKFORCE_CONTRACT_VERSION } from './workforceCapacityContracts.ts';

export const P10_CROSS_DOMAIN_CONTRACT_VERSION = 'p10.18.v1' as const;
export const P10_CROSS_DOMAIN_MAX_TEXT_LENGTH = 500 as const;

// ---------------------------------------------------------------------------
// Branded P10.18 Identifiers
// ---------------------------------------------------------------------------

declare const p10IntegrationEventIdBrand: unique symbol;
declare const p10IntegrationLinkIdBrand: unique symbol;
declare const p10IntegrationPayloadFingerprintBrand: unique symbol;
declare const p10SalesAttributionRefIdBrand: unique symbol;

export type P10IntegrationEventId = string & { readonly [p10IntegrationEventIdBrand]: true };
export type P10IntegrationLinkId = string & { readonly [p10IntegrationLinkIdBrand]: true };
export type P10IntegrationPayloadFingerprint = string & {
  readonly [p10IntegrationPayloadFingerprintBrand]: true;
};
export type P10SalesAttributionRefId = string & {
  readonly [p10SalesAttributionRefIdBrand]: true;
};

export const P10_INTEGRATION_EVENT_ID_PREFIX = 'ievt_' as const;
export const P10_INTEGRATION_LINK_ID_PREFIX = 'ilnk_' as const;
export const P10_INTEGRATION_PAYLOAD_FP_PREFIX = 'ifp_' as const;
export const P10_SALES_ATTRIBUTION_REF_ID_PREFIX = 'satr_' as const;

export const asP10IntegrationEventId = (v: string): P10IntegrationEventId =>
  v as P10IntegrationEventId;
export const asP10IntegrationLinkId = (v: string): P10IntegrationLinkId =>
  v as P10IntegrationLinkId;
export const asP10IntegrationPayloadFingerprint = (v: string): P10IntegrationPayloadFingerprint =>
  v as P10IntegrationPayloadFingerprint;
export const asP10SalesAttributionRefId = (v: string): P10SalesAttributionRefId =>
  v as P10SalesAttributionRefId;

// ---------------------------------------------------------------------------
// Strict P10.18 Non-Claims
// ---------------------------------------------------------------------------

export interface P10CrossDomainNonClaims {
  readonly contractVersion: typeof P10_CROSS_DOMAIN_CONTRACT_VERSION;
  readonly foundationVersion: typeof P10_FOUNDATION_CONTRACT_VERSION;
  readonly territoryVersion: typeof P10_TERRITORY_CONTRACT_VERSION;
  readonly geoBoundaryVersion: typeof P10_GEO_CONTRACT_VERSION;
  readonly customerGeoVersion: typeof P10_CUSTOMER_GEO_CONTRACT_VERSION;
  readonly assignmentVersion: typeof P10_ASSIGNMENT_CONTRACT_VERSION;
  readonly conflictVersion: typeof P10_CONFLICT_CONTRACT_VERSION;
  readonly beatVersion: typeof P10_BEAT_CONTRACT_VERSION;
  readonly beatMembershipVersion: typeof P10_BEAT_MEMBERSHIP_CONTRACT_VERSION;
  readonly recurrenceVersion: typeof P10_RECURRENCE_CONTRACT_VERSION;
  readonly workforceVersion: typeof P10_WORKFORCE_CONTRACT_VERSION;
  readonly dailyPlanVersion: typeof P10_DAILY_PLAN_CONTRACT_VERSION;
  readonly publishedPlanVersion: typeof P10_PUBLISHED_PLAN_CONTRACT_VERSION;
  readonly fieldVisitVersion: typeof P10_FIELD_VISIT_CONTRACT_VERSION;
  readonly gpsEvidenceVersion: typeof P10_GPS_EVIDENCE_CONTRACT_VERSION;
  readonly offlineSyncVersion: typeof P10_OFFLINE_SYNC_CONTRACT_VERSION;
  readonly routeIntelligenceVersion: typeof P10_ROUTE_INTELLIGENCE_CONTRACT_VERSION;
  readonly fieldExceptionVersion: typeof P10_FIELD_EXCEPTION_CONTRACT_VERSION;
  readonly p5PartyVersion: typeof PARTY_IDENTITY_CONTRACT_VERSION;
  readonly p5OutletVersion: typeof OUTLET_IDENTITY_CONTRACT_VERSION;
  readonly p6SalesOrderVersion: typeof SALES_ORDER_CONTRACT_VERSION;
  readonly p8DeliveryVersion: typeof DELIVERY_CONTRACT_VERSION;
  readonly p8DeliveryLockSubTier: typeof DELIVERY_LOCK_SUB_TIER;
  readonly p9VanSalesVersion: typeof VAN_SALES_CONTRACT_VERSION;
  readonly p11CanonicalContractInRepo: false;
  readonly hostDomainId: DomainId;
  readonly aiAuthorityLevel: AiAuthorityLevel;
  readonly isPersisted: false;
  readonly includesEventTransport: false;
  readonly includesAdapters: false;
  readonly includesBackgroundJobs: false;
  readonly createsOrModifiesP5CustomerRecords: false;
  readonly createsOrPostsP6Transactions: false;
  readonly createsOrModifiesP8DeliveryRecords: false;
  readonly createsOrModifiesP9VanSalesRecords: false;
  readonly inventsP11EmployeeContracts: false;
  readonly modifiesF6: false;
  readonly introducesNewGovernanceSubsystem: false;
  readonly startsP1019OrLater: false;
}

export const P10_CROSS_DOMAIN_NON_CLAIMS: P10CrossDomainNonClaims = Object.freeze({
  contractVersion: P10_CROSS_DOMAIN_CONTRACT_VERSION,
  foundationVersion: P10_FOUNDATION_CONTRACT_VERSION,
  territoryVersion: P10_TERRITORY_CONTRACT_VERSION,
  geoBoundaryVersion: P10_GEO_CONTRACT_VERSION,
  customerGeoVersion: P10_CUSTOMER_GEO_CONTRACT_VERSION,
  assignmentVersion: P10_ASSIGNMENT_CONTRACT_VERSION,
  conflictVersion: P10_CONFLICT_CONTRACT_VERSION,
  beatVersion: P10_BEAT_CONTRACT_VERSION,
  beatMembershipVersion: P10_BEAT_MEMBERSHIP_CONTRACT_VERSION,
  recurrenceVersion: P10_RECURRENCE_CONTRACT_VERSION,
  workforceVersion: P10_WORKFORCE_CONTRACT_VERSION,
  dailyPlanVersion: P10_DAILY_PLAN_CONTRACT_VERSION,
  publishedPlanVersion: P10_PUBLISHED_PLAN_CONTRACT_VERSION,
  fieldVisitVersion: P10_FIELD_VISIT_CONTRACT_VERSION,
  gpsEvidenceVersion: P10_GPS_EVIDENCE_CONTRACT_VERSION,
  offlineSyncVersion: P10_OFFLINE_SYNC_CONTRACT_VERSION,
  routeIntelligenceVersion: P10_ROUTE_INTELLIGENCE_CONTRACT_VERSION,
  fieldExceptionVersion: P10_FIELD_EXCEPTION_CONTRACT_VERSION,
  p5PartyVersion: PARTY_IDENTITY_CONTRACT_VERSION,
  p5OutletVersion: OUTLET_IDENTITY_CONTRACT_VERSION,
  p6SalesOrderVersion: SALES_ORDER_CONTRACT_VERSION,
  p8DeliveryVersion: DELIVERY_CONTRACT_VERSION,
  p8DeliveryLockSubTier: DELIVERY_LOCK_SUB_TIER,
  p9VanSalesVersion: VAN_SALES_CONTRACT_VERSION,
  p11CanonicalContractInRepo: false as const,
  hostDomainId: DomainId.CoreDistribution,
  aiAuthorityLevel: AiAuthorityLevel.None,
  isPersisted: false as const,
  includesEventTransport: false as const,
  includesAdapters: false as const,
  includesBackgroundJobs: false as const,
  createsOrModifiesP5CustomerRecords: false as const,
  createsOrPostsP6Transactions: false as const,
  createsOrModifiesP8DeliveryRecords: false as const,
  createsOrModifiesP9VanSalesRecords: false as const,
  inventsP11EmployeeContracts: false as const,
  modifiesF6: false as const,
  introducesNewGovernanceSubsystem: false as const,
  startsP1019OrLater: false as const,
});

// ---------------------------------------------------------------------------
// Domain Ownership Matrix & Reference Compatibility
// ---------------------------------------------------------------------------

export type P10IntegrationDomainId = 'P5' | 'P6' | 'P8' | 'P9' | 'P10' | 'P11';

export const P10_INTEGRATION_DOMAINS: readonly P10IntegrationDomainId[] = Object.freeze([
  'P5',
  'P6',
  'P8',
  'P9',
  'P10',
  'P11',
] as const);

export type P10DomainAccessDirection =
  | 'AUTHORITATIVE_OWNER'
  | 'READ_ONLY_REFERENCE'
  | 'READ_ONLY_CORRELATION'
  | 'UNRESOLVED_READ_ONLY_REFERENCE';

export interface P10DomainOwnershipEntry {
  readonly domain: P10IntegrationDomainId;
  readonly authoritativeEntities: readonly string[];
  readonly p10AccessDirection: P10DomainAccessDirection;
  readonly p10MayMutate: boolean;
  readonly supportedContractVersions: readonly string[];
  readonly hasCanonicalContractInRepo: boolean;
}

export const P10_DOMAIN_OWNERSHIP_MATRIX: Readonly<
  Record<P10IntegrationDomainId, P10DomainOwnershipEntry>
> = Object.freeze({
  P5: Object.freeze({
    domain: 'P5' as const,
    authoritativeEntities: Object.freeze([
      'party_identity',
      'customer_identity',
      'outlet_identity',
      'customer_status',
    ]),
    p10AccessDirection: 'READ_ONLY_REFERENCE' as const,
    p10MayMutate: false,
    supportedContractVersions: Object.freeze([
      PARTY_IDENTITY_CONTRACT_VERSION,
      OUTLET_IDENTITY_CONTRACT_VERSION,
    ]),
    hasCanonicalContractInRepo: true,
  }),
  P6: Object.freeze({
    domain: 'P6' as const,
    authoritativeEntities: Object.freeze([
      'sales_orders',
      'sales_records',
      'invoices',
      'sales_returns',
      'credit_notes',
      'payment_receipts',
    ]),
    p10AccessDirection: 'READ_ONLY_CORRELATION' as const,
    p10MayMutate: false,
    supportedContractVersions: Object.freeze([SALES_ORDER_CONTRACT_VERSION]),
    hasCanonicalContractInRepo: true,
  }),
  P8: Object.freeze({
    domain: 'P8' as const,
    authoritativeEntities: Object.freeze([
      'delivery_routes',
      'delivery_trips',
      'delivery_proof',
      'delivery_returns',
    ]),
    p10AccessDirection: 'READ_ONLY_CORRELATION' as const,
    p10MayMutate: false,
    supportedContractVersions: Object.freeze([DELIVERY_CONTRACT_VERSION]),
    hasCanonicalContractInRepo: true,
  }),
  P9: Object.freeze({
    domain: 'P9' as const,
    authoritativeEntities: Object.freeze([
      'van_trips',
      'van_sales',
      'van_returns',
      'van_inventory',
      'van_settlement',
    ]),
    p10AccessDirection: 'READ_ONLY_CORRELATION' as const,
    p10MayMutate: false,
    supportedContractVersions: Object.freeze([VAN_SALES_CONTRACT_VERSION]),
    hasCanonicalContractInRepo: true,
  }),
  P10: Object.freeze({
    domain: 'P10' as const,
    authoritativeEntities: Object.freeze([
      'territories',
      'beats',
      'beat_membership',
      'daily_plans',
      'published_plans',
      'field_visits',
      'gps_evidence',
      'field_exceptions',
    ]),
    p10AccessDirection: 'AUTHORITATIVE_OWNER' as const,
    p10MayMutate: true,
    supportedContractVersions: Object.freeze([P10_CROSS_DOMAIN_CONTRACT_VERSION]),
    hasCanonicalContractInRepo: true,
  }),
  P11: Object.freeze({
    domain: 'P11' as const,
    authoritativeEntities: Object.freeze([
      'employee_identity',
      'employment_status',
      'employee_lifecycle',
    ]),
    p10AccessDirection: 'UNRESOLVED_READ_ONLY_REFERENCE' as const,
    p10MayMutate: false,
    supportedContractVersions: Object.freeze([]),
    hasCanonicalContractInRepo: false,
  }),
});

export type P10ReferenceState =
  | 'ACTIVE'
  | 'STALE'
  | 'RETIRED'
  | 'MISSING'
  | 'UNSUPPORTED'
  | 'UNRESOLVED_EXTERNAL_REF';

// ---------------------------------------------------------------------------
// 1. P5 — Customer & Party Integration Reference
// ---------------------------------------------------------------------------

export interface P10P5CustomerIntegrationRef {
  readonly linkId: P10IntegrationLinkId;
  readonly tenantId: TenantId;
  readonly customerRef: P10CustomerReference;
  readonly locationId: P10CustomerLocationId | null;
  readonly customerStatusSnapshot: string | null;
  readonly referenceState: Exclude<P10ReferenceState, 'UNRESOLVED_EXTERNAL_REF'>;
  readonly p5PartyContractVersion: typeof PARTY_IDENTITY_CONTRACT_VERSION;
  readonly p5OutletContractVersion: typeof OUTLET_IDENTITY_CONTRACT_VERSION | null;
  readonly p5IsSoleCustomerAuthority: true;
  readonly p10CreatesOrModifiesCustomer: false;
}

// ---------------------------------------------------------------------------
// 2. P6 — Sales & Order Attribution Reference
// ---------------------------------------------------------------------------

export type P10FieldActivityAttributionKind = 'PLANNED_VISIT' | 'COMPLETED_VISIT';
export type P10P6CommercialOutcomeKind = 'NONE' | 'ORDER' | 'SALE' | 'INVOICE' | 'RETURN';

export interface P10P6SalesAttributionRef {
  readonly attributionRefId: P10SalesAttributionRefId;
  readonly tenantId: TenantId;
  readonly publicationId: P10PublishedPlanId;
  readonly visitId: P10FieldVisitId;
  readonly customerRef: P10CustomerReference;
  readonly fieldActivityKind: P10FieldActivityAttributionKind;
  readonly commercialOutcomeKind: P10P6CommercialOutcomeKind;
  readonly salesOrderId: SalesOrderId | null;
  readonly saleId: SaleId | null;
  readonly invoiceId: InvoiceId | null;
  readonly salesReturnId: SalesReturnId | null;
  readonly correlationId: P10TraceContext['correlationId'];
  readonly p6ContractVersion: typeof SALES_ORDER_CONTRACT_VERSION;
  readonly p6Authoritative: true;
  readonly p10CreatesOrPostsP6Transaction: false;
  readonly visitImpliesOrderOrSale: false;
}

// ---------------------------------------------------------------------------
// 3. P8 — Delivery & Returns Integration Reference
// ---------------------------------------------------------------------------

export type P10DeliveryEvidenceDistinction = 'FIELD_VISIT_EVIDENCE' | 'DELIVERY_PROOF';

export interface P10P8DeliveryIntegrationRef {
  readonly linkId: P10IntegrationLinkId;
  readonly tenantId: TenantId;
  readonly visitId: P10FieldVisitId;
  readonly customerRef: P10CustomerReference;
  readonly deliveryRouteId: DeliveryRouteId | null;
  readonly deliveryTripId: DeliveryTripId | null;
  readonly deliveryTripStopId: DeliveryTripStopId | null;
  readonly deliveryOutcomeRef: string | null;
  readonly evidenceDistinction: P10DeliveryEvidenceDistinction;
  readonly p8ContractVersion: typeof DELIVERY_CONTRACT_VERSION;
  readonly preservedLockSubTier: typeof DELIVERY_LOCK_SUB_TIER;
  readonly p8Authoritative: true;
  readonly p10CreatesOrModifiesDeliveryOrReturn: false;
  readonly fieldVisitEqualsDeliveryProof: false;
}

// ---------------------------------------------------------------------------
// 4. P9 — Van Sales Integration Reference
// ---------------------------------------------------------------------------

export type P10VanSalesDistinction =
  | 'SERVICING_MEMBERSHIP_ONLY'
  | 'ACTUAL_VAN_SALES_REFERENCE';

export interface P10P9VanSalesIntegrationRef {
  readonly linkId: P10IntegrationLinkId;
  readonly tenantId: TenantId;
  readonly membershipId: P10BeatMembershipId;
  readonly visitId: P10FieldVisitId | null;
  readonly customerRef: P10CustomerReference;
  readonly vanTripId: VanTripId | null;
  readonly vanCustomerVisitId: CustomerVisitId | null;
  readonly vanSaleRequestId: VanSaleRequestId | null;
  readonly vanReturnRequestId: VanReturnRequestId | null;
  readonly vanDeliveryLinkId: VanDeliveryLinkId | null;
  readonly distinction: P10VanSalesDistinction;
  readonly p9ContractVersion: typeof VAN_SALES_CONTRACT_VERSION;
  readonly p9Authoritative: true;
  readonly p10CreatesVanTransactionOrInventoryFact: false;
  readonly membershipImpliesVanService: false;
}

// ---------------------------------------------------------------------------
// 5. P11 — Workforce Integration Reference (Unresolved Upstream Contract)
// ---------------------------------------------------------------------------

export interface P10P11WorkforceIntegrationRef {
  readonly linkId: P10IntegrationLinkId;
  readonly tenantId: TenantId;
  readonly employeeRef: P10EmployeeAssignmentSubject;
  readonly referenceState: 'UNRESOLVED_EXTERNAL_REF' | 'STALE' | 'RETIRED' | 'MISSING';
  readonly p11Authoritative: true;
  readonly hasCanonicalP11ContractInRepo: false;
  readonly hasCanonicalP5EmployeeId: false;
  readonly p10InventsEmployeeAttributes: false;
}

// ---------------------------------------------------------------------------
// 6. Versioned Inbound / Outbound Integration Event Envelope
// ---------------------------------------------------------------------------

export type P10IntegrationEventDirection = 'INBOUND_TO_P10' | 'OUTBOUND_FROM_P10';

export type P10IntegrationProcessingStatus =
  | 'OCCURRED_UNPROCESSED'
  | 'PROCESSED'
  | 'RETRYABLE_FAILURE'
  | 'TERMINAL_FAILURE'
  | 'RECONCILIATION_REQUIRED';

export type P10IntegrationFailureKind = 'RETRYABLE' | 'TERMINAL' | 'RECONCILIATION_REQUIRED';

export interface P10IntegrationEventEnvelope {
  readonly contractVersion: typeof P10_CROSS_DOMAIN_CONTRACT_VERSION;
  readonly schemaVersion: typeof P10_CROSS_DOMAIN_CONTRACT_VERSION;
  readonly eventId: P10IntegrationEventId;
  readonly direction: P10IntegrationEventDirection;
  readonly sourceDomain: P10IntegrationDomainId;
  readonly targetDomain: P10IntegrationDomainId;
  readonly sourceContractVersion: string | null;
  readonly eventType: string;
  readonly tenantId: TenantId;
  readonly tenantSource: P10TenantContextSource;
  readonly occurredAtUtc: P10IsoUtcTimestamp;
  readonly recordedAtUtc: P10IsoUtcTimestamp;
  readonly processedAtUtc: P10IsoUtcTimestamp | null;
  readonly processingStatus: P10IntegrationProcessingStatus;
  readonly failureKind: P10IntegrationFailureKind | null;
  readonly failureReason: string | null;
  readonly payloadSummary: string;
  readonly payloadFingerprint: P10IntegrationPayloadFingerprint;
  readonly provenanceSourceRef: string;
  readonly actorId: ActorId;
  readonly actorKind: ActorKind;
  readonly trace: P10TraceContext;
  readonly mutatesSourceDomainAuthority: false;
  readonly silentlyDropped: false;
}

export type P10IntegrationIdempotencyOutcome =
  | 'ACCEPTED_NEW'
  | 'EXACT_DUPLICATE_NOOP'
  | 'CONFLICTING_PAYLOAD_REUSE'
  | 'DUPLICATE_DELIVERY_OR_RETURN_FACT'
  | 'DUPLICATE_VAN_SALES_FACT';

export interface P10IntegrationIdempotencyResult {
  readonly outcome: P10IntegrationIdempotencyOutcome;
  readonly shouldApply: boolean;
  readonly eventId: string;
  readonly matchedId: string | null;
  readonly reason: string;
}

// ---------------------------------------------------------------------------
// Error & Result Contracts
// ---------------------------------------------------------------------------

export enum P10CrossDomainErrorCode {
  HostileInput = 'P10CD_HOSTILE_INPUT',
  MalformedInput = 'P10CD_MALFORMED_INPUT',
  UnsupportedContractVersion = 'P10CD_UNSUPPORTED_CONTRACT_VERSION',
  InvalidIdentifier = 'P10CD_INVALID_IDENTIFIER',
  CrossTenantReference = 'P10CD_CROSS_TENANT_REFERENCE',
  WrongSourceDomain = 'P10CD_WRONG_SOURCE_DOMAIN',
  InvalidDirection = 'P10CD_INVALID_DIRECTION',
  OwnershipViolation = 'P10CD_OWNERSHIP_VIOLATION',
  FalseSalesAttribution = 'P10CD_FALSE_SALES_ATTRIBUTION',
  DeliveryVisitConfusion = 'P10CD_DELIVERY_VISIT_CONFUSION',
  VanMembershipConfusion = 'P10CD_VAN_MEMBERSHIP_CONFUSION',
  UnsupportedP11Contract = 'P10CD_UNSUPPORTED_P11_CONTRACT',
  StaleOrRetiredReference = 'P10CD_STALE_OR_RETIRED_REFERENCE',
  DuplicateEvent = 'P10CD_DUPLICATE_EVENT',
  ConflictingPayloadReuse = 'P10CD_CONFLICTING_PAYLOAD_REUSE',
  DuplicateExternalFact = 'P10CD_DUPLICATE_EXTERNAL_FACT',
  PayloadFingerprintMismatch = 'P10CD_PAYLOAD_FINGERPRINT_MISMATCH',
  TimestampContradiction = 'P10CD_TIMESTAMP_CONTRADICTION',
  InvalidProcessingState = 'P10CD_INVALID_PROCESSING_STATE',
  MissingFailureDetails = 'P10CD_MISSING_FAILURE_DETAILS',
  MissingProvenance = 'P10CD_MISSING_PROVENANCE',
  AuthorityBoundaryViolation = 'P10CD_AUTHORITY_BOUNDARY_VIOLATION',
  AiActorForbidden = 'P10CD_AI_ACTOR_FORBIDDEN',
  FoundationValidationFailed = 'P10CD_FOUNDATION_VALIDATION_FAILED',
}

export interface P10CrossDomainError {
  readonly code: P10CrossDomainErrorCode;
  readonly path: string;
  readonly message: string;
}

export type P10CrossDomainResult<T> =
  | { readonly ok: true; readonly value: T; readonly errors: readonly [] }
  | { readonly ok: false; readonly errors: readonly P10CrossDomainError[] };
