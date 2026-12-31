/**
 * P11.02 — Canonical Analytical Identity & Source Registry Contracts (`p11.02.v1`).
 *
 * Pure, database-agnostic, framework-agnostic, isomorphic TypeScript contracts
 * layered directly atop P11.01 (`commercialIntelligenceContracts.ts`).
 *
 * STRICT BOUNDARIES:
 * - Pure contracts only: zero DB schemas, migrations, persistence, HTTP APIs,
 *   UI views, background jobs, event consumers, or operational mutations.
 * - Reuses P11.01 tenant context, source ref, provenance, analytical time,
 *   version metadata, and non-claims conventions without duplicating ownership.
 * - P11/P10 NAMING COLLISION RESOLUTION:
 *   Uses distinct canonical key `P11_COMMERCIAL_INTELLIGENCE` and namespace
 *   `p11.commercial_intelligence` with `ci*` prefixes. Never modifies P10 and
 *   never claims ownership of P10's unresolved workforce/employee placeholder
 *   (`P10_DOMAIN_OWNERSHIP_MATRIX.P11`).
 * - Missing source capabilities MUST be represented explicitly as unavailable,
 *   unsupported, not implemented, or unknown — never fabricated.
 * - Deep-import only; `src/shared/index.ts` is intentionally NOT modified.
 * - Preserves `DELIVERY_LOCK_SUB_TIER = '5.75'`.
 */

import {
  P11_FOUNDATION_CONTRACT_VERSION,
  type P11AnalyticalTimeMetadata,
  type P11DefinitionVersionMetadata,
  type P11ProvenanceRecord,
  type P11SourceRecordId,
  type P11SourceRef,
  type P11SourceSystemId,
  type P11TenantContext,
  type P11TenantContextSource,
  type P11IsoUtcTimestamp,
} from './commercialIntelligenceContracts.ts';
import { AiAuthorityLevel, DomainId } from './constants.ts';
import {
  DELIVERY_CONTRACT_VERSION,
  DELIVERY_LOCK_SUB_TIER,
} from './deliveryContracts.ts';
import { P10_FOUNDATION_CONTRACT_VERSION } from './fieldSalesFoundationContracts.ts';
import { OUTLET_IDENTITY_CONTRACT_VERSION } from './outletIdentityContracts.ts';
import { P10_CROSS_DOMAIN_CONTRACT_VERSION } from './p10CrossDomainIntegrationContracts.ts';
import { PARTY_IDENTITY_CONTRACT_VERSION } from './partyIdentityContracts.ts';
import { PROCUREMENT_CONTRACT_VERSION } from './procurementContracts.ts';
import { SALES_ORDER_CONTRACT_VERSION } from './salesOrderContracts.ts';
import type { TenantId } from './security.ts';
import { P10_TERRITORY_ACCEPTANCE_CONTRACT_VERSION } from './territoryAcceptanceContracts.ts';
import { P10_TERRITORY_ANALYTICS_CONTRACT_VERSION } from './territoryAnalyticsContracts.ts';
import { P10_TERRITORY_ECONOMICS_CONTRACT_VERSION } from './territoryEconomicsContracts.ts';
import { P10_TERRITORY_SECURITY_CONTRACT_VERSION } from './territorySecurityContracts.ts';
import { VAN_SALES_CONTRACT_VERSION } from './vanSalesContracts.ts';
import { WAREHOUSE_WORKFLOW_CONTRACT_VERSION } from './warehouseWorkflowContracts.ts';

// ---------------------------------------------------------------------------
// Version, Namespace & Safety Bounds
// ---------------------------------------------------------------------------

export const P11_IDENTITY_REGISTRY_CONTRACT_VERSION = 'p11.02.v1' as const;
export const P11_COMMERCIAL_INTELLIGENCE_NAMESPACE =
  'p11.commercial_intelligence' as const;
export const P11_DISAMBIGUATED_DOMAIN_KEY = 'P11_COMMERCIAL_INTELLIGENCE' as const;
export const P10_WORKFORCE_PLACEHOLDER_LABEL =
  'P10_EXTERNAL_WORKFORCE_IDENTITY_PLACEHOLDER' as const;

export const P11_MAX_REGISTRY_ENTRIES = 500 as const;
export const P11_MAX_CAPABILITIES_PER_SOURCE = 64 as const;
export const P11_MAX_SOURCE_EVENT_REFS = 200 as const;
export const P11_MAX_IDENTITY_ALIASES = 25 as const;
export const P11_MAX_IDENTITY_BATCH = 500 as const;
export const P11_IDENTITY_MAX_TEXT_LENGTH = 500 as const;

// ---------------------------------------------------------------------------
// P11 / P10 Naming Collision Disambiguation Contract
// ---------------------------------------------------------------------------

export interface P11DomainCollisionResolution {
  readonly contractVersion: typeof P11_IDENTITY_REGISTRY_CONTRACT_VERSION;
  readonly commercialIntelligenceCanonicalKey: typeof P11_DISAMBIGUATED_DOMAIN_KEY;
  readonly commercialIntelligenceNamespace: typeof P11_COMMERCIAL_INTELLIGENCE_NAMESPACE;
  readonly hostDomainId: DomainId.CommercialIntelligence;
  readonly collidingP10PlaceholderDomainLabel: 'P11';
  readonly collidingP10PlaceholderRef: 'P10_DOMAIN_OWNERSHIP_MATRIX.P11';
  readonly collidingP10PlaceholderEntities: readonly [
    'employee_identity',
    'employment_status',
    'employee_lifecycle',
  ];
  readonly disambiguatedExternalWorkforceKey: typeof P10_WORKFORCE_PLACEHOLDER_LABEL;
  readonly p11ClaimsWorkforceOrEmployeeAuthority: false;
  readonly p10FilesModified: false;
}

export const P11_DOMAIN_COLLISION_RESOLUTION: P11DomainCollisionResolution =
  Object.freeze({
    contractVersion: P11_IDENTITY_REGISTRY_CONTRACT_VERSION,
    commercialIntelligenceCanonicalKey: P11_DISAMBIGUATED_DOMAIN_KEY,
    commercialIntelligenceNamespace: P11_COMMERCIAL_INTELLIGENCE_NAMESPACE,
    hostDomainId: DomainId.CommercialIntelligence,
    collidingP10PlaceholderDomainLabel: 'P11' as const,
    collidingP10PlaceholderRef: 'P10_DOMAIN_OWNERSHIP_MATRIX.P11' as const,
    collidingP10PlaceholderEntities: Object.freeze([
      'employee_identity',
      'employment_status',
      'employee_lifecycle',
    ] as const),
    disambiguatedExternalWorkforceKey: P10_WORKFORCE_PLACEHOLDER_LABEL,
    p11ClaimsWorkforceOrEmployeeAuthority: false as const,
    p10FilesModified: false as const,
  });

// ---------------------------------------------------------------------------
// Branded P11.02 Identifiers (Distinct from P10 & P11.01 Prefixes)
// ---------------------------------------------------------------------------

declare const p11SourceSystemKeyIdBrand: unique symbol;
declare const p11SourceEventRefIdBrand: unique symbol;
declare const p11CanonicalEntityIdBrand: unique symbol;
declare const p11SourceRegistrationIdBrand: unique symbol;
declare const p11SourceCapabilityIdBrand: unique symbol;
declare const p11CanonicalIdentityFingerprintBrand: unique symbol;

export type P11SourceSystemKeyId = string & {
  readonly [p11SourceSystemKeyIdBrand]: true;
};
export type P11SourceEventRefId = string & {
  readonly [p11SourceEventRefIdBrand]: true;
};
export type P11CanonicalEntityId = string & {
  readonly [p11CanonicalEntityIdBrand]: true;
};
export type P11SourceRegistrationId = string & {
  readonly [p11SourceRegistrationIdBrand]: true;
};
export type P11SourceCapabilityId = string & {
  readonly [p11SourceCapabilityIdBrand]: true;
};
export type P11CanonicalIdentityFingerprint = string & {
  readonly [p11CanonicalIdentityFingerprintBrand]: true;
};

export type P11IdentityEntityKind =
  | 'p11_source_system_key'
  | 'p11_source_event_ref'
  | 'p11_canonical_entity'
  | 'p11_source_registration'
  | 'p11_source_capability';

export const P11_IDENTITY_ID_PREFIXES: Readonly<
  Record<P11IdentityEntityKind, string>
> = Object.freeze({
  p11_source_system_key: 'cisys_',
  p11_source_event_ref: 'cievt_',
  p11_canonical_entity: 'cient_',
  p11_source_registration: 'cireg_',
  p11_source_capability: 'cicap_',
});

export const P11_IDENTITY_FINGERPRINT_PREFIX = 'ciifp_' as const;

export const asP11SourceSystemKeyId = (v: string): P11SourceSystemKeyId =>
  v as P11SourceSystemKeyId;
export const asP11SourceEventRefId = (v: string): P11SourceEventRefId =>
  v as P11SourceEventRefId;
export const asP11CanonicalEntityId = (v: string): P11CanonicalEntityId =>
  v as P11CanonicalEntityId;
export const asP11SourceRegistrationId = (v: string): P11SourceRegistrationId =>
  v as P11SourceRegistrationId;
export const asP11SourceCapabilityId = (v: string): P11SourceCapabilityId =>
  v as P11SourceCapabilityId;
export const asP11CanonicalIdentityFingerprint = (
  v: string,
): P11CanonicalIdentityFingerprint => v as P11CanonicalIdentityFingerprint;

// ---------------------------------------------------------------------------
// Explicit Non-Claims Ledger
// ---------------------------------------------------------------------------

export interface P11IdentityRegistryNonClaims {
  readonly contractVersion: typeof P11_IDENTITY_REGISTRY_CONTRACT_VERSION;
  readonly foundationVersion: typeof P11_FOUNDATION_CONTRACT_VERSION;
  readonly hostDomainId: DomainId.CommercialIntelligence;
  readonly canonicalNamespace: typeof P11_COMMERCIAL_INTELLIGENCE_NAMESPACE;
  readonly disambiguatedDomainKey: typeof P11_DISAMBIGUATED_DOMAIN_KEY;
  readonly aiAuthorityLevel: AiAuthorityLevel.None;
  readonly p4ProcurementVersion: typeof PROCUREMENT_CONTRACT_VERSION;
  readonly p5PartyIdentityVersion: typeof PARTY_IDENTITY_CONTRACT_VERSION;
  readonly p5OutletIdentityVersion: typeof OUTLET_IDENTITY_CONTRACT_VERSION;
  readonly p6SalesOrderVersion: typeof SALES_ORDER_CONTRACT_VERSION;
  readonly p7WarehouseWorkflowVersion: typeof WAREHOUSE_WORKFLOW_CONTRACT_VERSION;
  readonly p8DeliveryVersion: typeof DELIVERY_CONTRACT_VERSION;
  readonly p8DeliveryLockSubTier: typeof DELIVERY_LOCK_SUB_TIER;
  readonly p9VanSalesVersion: typeof VAN_SALES_CONTRACT_VERSION;
  readonly p10FoundationVersion: typeof P10_FOUNDATION_CONTRACT_VERSION;
  readonly p10CrossDomainVersion: typeof P10_CROSS_DOMAIN_CONTRACT_VERSION;
  readonly p10AnalyticsVersion: typeof P10_TERRITORY_ANALYTICS_CONTRACT_VERSION;
  readonly p10EconomicsVersion: typeof P10_TERRITORY_ECONOMICS_CONTRACT_VERSION;
  readonly p10SecurityVersion: typeof P10_TERRITORY_SECURITY_CONTRACT_VERSION;
  readonly p10AcceptanceVersion: typeof P10_TERRITORY_ACCEPTANCE_CONTRACT_VERSION;
  readonly isProductionReady: false;
  readonly isPersisted: false;
  readonly hasHttpApi: false;
  readonly hasUi: false;
  readonly hasBackgroundJobs: false;
  readonly hasEventConsumers: false;
  readonly hasApprovedV11RoadmapSpecInRepo: false;
  readonly inventsComponentOrPackageNames: false;
  readonly ownsP5ToP10Entities: false;
  readonly ownsP10WorkforcePlaceholder: false;
  readonly mutatesOperationalRecords: false;
  readonly mutatesP10Files: false;
  readonly fabricatesMissingCapabilities: false;
  readonly hasCryptographicIntegrity: false;
  readonly usesDeterministicNonCryptoFingerprint: true;
  readonly exportsViaSharedBarrel: false;
  readonly performsIo: false;
}

export const P11_IDENTITY_REGISTRY_NON_CLAIMS: P11IdentityRegistryNonClaims =
  Object.freeze({
    contractVersion: P11_IDENTITY_REGISTRY_CONTRACT_VERSION,
    foundationVersion: P11_FOUNDATION_CONTRACT_VERSION,
    hostDomainId: DomainId.CommercialIntelligence,
    canonicalNamespace: P11_COMMERCIAL_INTELLIGENCE_NAMESPACE,
    disambiguatedDomainKey: P11_DISAMBIGUATED_DOMAIN_KEY,
    aiAuthorityLevel: AiAuthorityLevel.None,
    p4ProcurementVersion: PROCUREMENT_CONTRACT_VERSION,
    p5PartyIdentityVersion: PARTY_IDENTITY_CONTRACT_VERSION,
    p5OutletIdentityVersion: OUTLET_IDENTITY_CONTRACT_VERSION,
    p6SalesOrderVersion: SALES_ORDER_CONTRACT_VERSION,
    p7WarehouseWorkflowVersion: WAREHOUSE_WORKFLOW_CONTRACT_VERSION,
    p8DeliveryVersion: DELIVERY_CONTRACT_VERSION,
    p8DeliveryLockSubTier: DELIVERY_LOCK_SUB_TIER,
    p9VanSalesVersion: VAN_SALES_CONTRACT_VERSION,
    p10FoundationVersion: P10_FOUNDATION_CONTRACT_VERSION,
    p10CrossDomainVersion: P10_CROSS_DOMAIN_CONTRACT_VERSION,
    p10AnalyticsVersion: P10_TERRITORY_ANALYTICS_CONTRACT_VERSION,
    p10EconomicsVersion: P10_TERRITORY_ECONOMICS_CONTRACT_VERSION,
    p10SecurityVersion: P10_TERRITORY_SECURITY_CONTRACT_VERSION,
    p10AcceptanceVersion: P10_TERRITORY_ACCEPTANCE_CONTRACT_VERSION,
    isProductionReady: false as const,
    isPersisted: false as const,
    hasHttpApi: false as const,
    hasUi: false as const,
    hasBackgroundJobs: false as const,
    hasEventConsumers: false as const,
    hasApprovedV11RoadmapSpecInRepo: false as const,
    inventsComponentOrPackageNames: false as const,
    ownsP5ToP10Entities: false as const,
    ownsP10WorkforcePlaceholder: false as const,
    mutatesOperationalRecords: false as const,
    mutatesP10Files: false as const,
    fabricatesMissingCapabilities: false as const,
    hasCryptographicIntegrity: false as const,
    usesDeterministicNonCryptoFingerprint: true as const,
    exportsViaSharedBarrel: false as const,
    performsIo: false as const,
  });

// ---------------------------------------------------------------------------
// Canonical Source Domains & Ownership Registry Metadata
// ---------------------------------------------------------------------------

export type P11CanonicalSourceDomain =
  | 'P5_PARTY_IDENTITY'
  | 'P6_SALES_ORDERS'
  | 'P7_WAREHOUSE_OPERATIONS'
  | 'P8_DELIVERY_EXECUTION'
  | 'P9_VAN_SALES'
  | 'P10_FIELD_SALES_TERRITORY'
  | 'EXTERNAL_APPROVED';

export const P11_CANONICAL_SOURCE_DOMAINS: readonly P11CanonicalSourceDomain[] =
  Object.freeze([
    'P5_PARTY_IDENTITY',
    'P6_SALES_ORDERS',
    'P7_WAREHOUSE_OPERATIONS',
    'P8_DELIVERY_EXECUTION',
    'P9_VAN_SALES',
    'P10_FIELD_SALES_TERRITORY',
    'EXTERNAL_APPROVED',
  ] as const);

export interface P11SourceDomainOwnershipEntry {
  readonly sourceDomain: P11CanonicalSourceDomain;
  readonly sourceSystem: P11SourceSystemId;
  readonly authoritativeScope: string;
  readonly supportedContractVersions: readonly string[];
  readonly hasCanonicalContractInRepo: boolean;
  readonly isInternalPhaseDomain: boolean;
  readonly p11AccessMode: 'READ_ONLY_CONSUMER';
  readonly p11MayMutate: false;
}

export const P11_CANONICAL_SOURCE_DOMAIN_OWNERSHIP: Readonly<
  Record<P11CanonicalSourceDomain, P11SourceDomainOwnershipEntry>
> = Object.freeze({
  P5_PARTY_IDENTITY: Object.freeze({
    sourceDomain: 'P5_PARTY_IDENTITY' as const,
    sourceSystem: 'P5' as const,
    authoritativeScope:
      'Party, customer, outlet, and supplier identity & relationships',
    supportedContractVersions: Object.freeze([
      PARTY_IDENTITY_CONTRACT_VERSION,
      OUTLET_IDENTITY_CONTRACT_VERSION,
    ]),
    hasCanonicalContractInRepo: true,
    isInternalPhaseDomain: true,
    p11AccessMode: 'READ_ONLY_CONSUMER' as const,
    p11MayMutate: false as const,
  }),
  P6_SALES_ORDERS: Object.freeze({
    sourceDomain: 'P6_SALES_ORDERS' as const,
    sourceSystem: 'P6' as const,
    authoritativeScope:
      'Sales orders, pricing, credit, invoices, returns, and commercial outcomes',
    supportedContractVersions: Object.freeze([SALES_ORDER_CONTRACT_VERSION]),
    hasCanonicalContractInRepo: true,
    isInternalPhaseDomain: true,
    p11AccessMode: 'READ_ONLY_CONSUMER' as const,
    p11MayMutate: false as const,
  }),
  P7_WAREHOUSE_OPERATIONS: Object.freeze({
    sourceDomain: 'P7_WAREHOUSE_OPERATIONS' as const,
    sourceSystem: 'P7' as const,
    authoritativeScope:
      'Warehouse workflows, receiving, putaway, picking, transfers, and stock visibility',
    supportedContractVersions: Object.freeze([
      WAREHOUSE_WORKFLOW_CONTRACT_VERSION,
    ]),
    hasCanonicalContractInRepo: true,
    isInternalPhaseDomain: true,
    p11AccessMode: 'READ_ONLY_CONSUMER' as const,
    p11MayMutate: false as const,
  }),
  P8_DELIVERY_EXECUTION: Object.freeze({
    sourceDomain: 'P8_DELIVERY_EXECUTION' as const,
    sourceSystem: 'P8' as const,
    authoritativeScope:
      'Delivery planning, trips, proof of delivery, returns, and reconciliation (locked 5.75)',
    supportedContractVersions: Object.freeze([DELIVERY_CONTRACT_VERSION]),
    hasCanonicalContractInRepo: true,
    isInternalPhaseDomain: true,
    p11AccessMode: 'READ_ONLY_CONSUMER' as const,
    p11MayMutate: false as const,
  }),
  P9_VAN_SALES: Object.freeze({
    sourceDomain: 'P9_VAN_SALES' as const,
    sourceSystem: 'P9' as const,
    authoritativeScope:
      'Van fleet, loading, mobile sales, cash collection, returns, and settlement',
    supportedContractVersions: Object.freeze([VAN_SALES_CONTRACT_VERSION]),
    hasCanonicalContractInRepo: true,
    isInternalPhaseDomain: true,
    p11AccessMode: 'READ_ONLY_CONSUMER' as const,
    p11MayMutate: false as const,
  }),
  P10_FIELD_SALES_TERRITORY: Object.freeze({
    sourceDomain: 'P10_FIELD_SALES_TERRITORY' as const,
    sourceSystem: 'P10' as const,
    authoritativeScope:
      'Territory hierarchy, beats, daily/published plans, field visits, route intelligence, and field KPIs',
    supportedContractVersions: Object.freeze([
      P10_FOUNDATION_CONTRACT_VERSION,
      P10_CROSS_DOMAIN_CONTRACT_VERSION,
      P10_TERRITORY_ANALYTICS_CONTRACT_VERSION,
      P10_TERRITORY_ECONOMICS_CONTRACT_VERSION,
      P10_TERRITORY_SECURITY_CONTRACT_VERSION,
      P10_TERRITORY_ACCEPTANCE_CONTRACT_VERSION,
    ]),
    hasCanonicalContractInRepo: true,
    isInternalPhaseDomain: true,
    p11AccessMode: 'READ_ONLY_CONSUMER' as const,
    p11MayMutate: false as const,
  }),
  EXTERNAL_APPROVED: Object.freeze({
    sourceDomain: 'EXTERNAL_APPROVED' as const,
    sourceSystem: 'EXTERNAL_DECLARED' as const,
    authoritativeScope:
      'Approved external declared sources (non-authoritative for internal P5-P10 records)',
    supportedContractVersions: Object.freeze([]),
    hasCanonicalContractInRepo: false,
    isInternalPhaseDomain: false,
    p11AccessMode: 'READ_ONLY_CONSUMER' as const,
    p11MayMutate: false as const,
  }),
});

// ---------------------------------------------------------------------------
// Source Availability, Trust, Capability & Lifecycle Enums
// ---------------------------------------------------------------------------

export type P11SourceAvailabilityStatus =
  | 'AVAILABLE'
  | 'DEGRADED'
  | 'UNAVAILABLE'
  | 'MISSING'
  | 'UNKNOWN';

export const P11_SOURCE_AVAILABILITY_STATUSES: readonly P11SourceAvailabilityStatus[] =
  Object.freeze([
    'AVAILABLE',
    'DEGRADED',
    'UNAVAILABLE',
    'MISSING',
    'UNKNOWN',
  ] as const);

export type P11SourceTrustStatus =
  | 'TRUSTED_AUTHORITATIVE'
  | 'TRUSTED_VALIDATED'
  | 'UNVERIFIED'
  | 'RESTRICTED'
  | 'UNTRUSTED'
  | 'UNKNOWN';

export const P11_SOURCE_TRUST_STATUSES: readonly P11SourceTrustStatus[] =
  Object.freeze([
    'TRUSTED_AUTHORITATIVE',
    'TRUSTED_VALIDATED',
    'UNVERIFIED',
    'RESTRICTED',
    'UNTRUSTED',
    'UNKNOWN',
  ] as const);

export type P11CapabilityStatus =
  | 'AVAILABLE'
  | 'PARTIAL'
  | 'UNAVAILABLE'
  | 'UNSUPPORTED'
  | 'NOT_IMPLEMENTED'
  | 'UNKNOWN';

export const P11_CAPABILITY_STATUSES: readonly P11CapabilityStatus[] =
  Object.freeze([
    'AVAILABLE',
    'PARTIAL',
    'UNAVAILABLE',
    'UNSUPPORTED',
    'NOT_IMPLEMENTED',
    'UNKNOWN',
  ] as const);

export type P11SourceRegistrationLifecycle =
  | 'DRAFT'
  | 'REGISTERED'
  | 'ACTIVE'
  | 'SUSPENDED'
  | 'DEPRECATED'
  | 'RETIRED';

export const P11_SOURCE_REGISTRATION_LIFECYCLES: readonly P11SourceRegistrationLifecycle[] =
  Object.freeze([
    'DRAFT',
    'REGISTERED',
    'ACTIVE',
    'SUSPENDED',
    'DEPRECATED',
    'RETIRED',
  ] as const);

export const P11_ALLOWED_REGISTRATION_TRANSITIONS: Readonly<
  Record<
    P11SourceRegistrationLifecycle,
    readonly P11SourceRegistrationLifecycle[]
  >
> = Object.freeze({
  DRAFT: Object.freeze(['REGISTERED', 'RETIRED'] as const),
  REGISTERED: Object.freeze([
    'ACTIVE',
    'SUSPENDED',
    'DEPRECATED',
    'RETIRED',
  ] as const),
  ACTIVE: Object.freeze(['SUSPENDED', 'DEPRECATED', 'RETIRED'] as const),
  SUSPENDED: Object.freeze(['ACTIVE', 'DEPRECATED', 'RETIRED'] as const),
  DEPRECATED: Object.freeze(['RETIRED'] as const),
  RETIRED: Object.freeze([] as const),
});

export type P11IdentityCompatibilityStatus =
  | 'COMPATIBLE'
  | 'DEPRECATED_COMPATIBLE'
  | 'INCOMPATIBLE'
  | 'UNKNOWN';

export const P11_IDENTITY_COMPATIBILITY_STATUSES: readonly P11IdentityCompatibilityStatus[] =
  Object.freeze([
    'COMPATIBLE',
    'DEPRECATED_COMPATIBLE',
    'INCOMPATIBLE',
    'UNKNOWN',
  ] as const);

export type P11CanonicalEntityKind =
  | 'ANALYTICAL_PARTY'
  | 'ANALYTICAL_OUTLET'
  | 'ANALYTICAL_CUSTOMER'
  | 'ANALYTICAL_SUPPLIER'
  | 'ANALYTICAL_PRODUCT_REF'
  | 'ANALYTICAL_ORDER'
  | 'ANALYTICAL_DELIVERY'
  | 'ANALYTICAL_VAN_SALE'
  | 'ANALYTICAL_TERRITORY'
  | 'ANALYTICAL_BEAT'
  | 'ANALYTICAL_VISIT'
  | 'ANALYTICAL_METRIC_SUBJECT'
  | 'ANALYTICAL_EXTERNAL_SUBJECT';

export const P11_CANONICAL_ENTITY_KINDS: readonly P11CanonicalEntityKind[] =
  Object.freeze([
    'ANALYTICAL_PARTY',
    'ANALYTICAL_OUTLET',
    'ANALYTICAL_CUSTOMER',
    'ANALYTICAL_SUPPLIER',
    'ANALYTICAL_PRODUCT_REF',
    'ANALYTICAL_ORDER',
    'ANALYTICAL_DELIVERY',
    'ANALYTICAL_VAN_SALE',
    'ANALYTICAL_TERRITORY',
    'ANALYTICAL_BEAT',
    'ANALYTICAL_VISIT',
    'ANALYTICAL_METRIC_SUBJECT',
    'ANALYTICAL_EXTERNAL_SUBJECT',
  ] as const);

// ---------------------------------------------------------------------------
// Canonical Analytical Identity Contracts
// ---------------------------------------------------------------------------

export interface P11SourceSystemIdentity {
  readonly sourceSystemKeyId: P11SourceSystemKeyId;
  readonly sourceSystem: P11SourceSystemId;
  readonly sourceDomain: P11CanonicalSourceDomain;
  readonly namespace: typeof P11_COMMERCIAL_INTELLIGENCE_NAMESPACE;
  readonly ownerDomainLabel: string;
  readonly isInternalPhaseDomain: boolean;
  readonly isWorkforcePlaceholder: false;
  readonly p11AccessMode: 'READ_ONLY_CONSUMER';
  readonly p11MayMutate: false;
}

export interface P11CanonicalSourceRecordRef {
  readonly sourceRef: P11SourceRef;
  readonly sourceSystemKeyId: P11SourceSystemKeyId;
  readonly sourceEntityKind: string;
  readonly sourceRecordVersion: string;
  readonly effectiveAtUtc: P11IsoUtcTimestamp;
  readonly recordedAtUtc: P11IsoUtcTimestamp;
  readonly availabilityStatus: P11SourceAvailabilityStatus;
}

export interface P11SourceEventRef {
  readonly sourceEventRefId: P11SourceEventRefId;
  readonly tenantId: TenantId;
  readonly tenantSource: P11TenantContextSource;
  readonly sourceSystemKeyId: P11SourceSystemKeyId;
  readonly sourceSystem: P11SourceSystemId;
  readonly sourceDomain: P11CanonicalSourceDomain;
  readonly externalEventId: string;
  readonly eventNamespace: string;
  readonly eventName: string;
  readonly eventContractVersion: string;
  readonly occurredAtUtc: P11IsoUtcTimestamp;
  readonly recordedAtUtc: P11IsoUtcTimestamp;
  readonly causationRefId: P11SourceEventRefId | null;
  readonly correlationId: string | null;
  readonly availabilityStatus: P11SourceAvailabilityStatus;
  readonly p11MayMutate: false;
}

export interface P11TenantScopedCanonicalRef {
  readonly tenantId: TenantId;
  readonly tenantSource: P11TenantContextSource;
  readonly namespace: typeof P11_COMMERCIAL_INTELLIGENCE_NAMESPACE;
  readonly entityKind: P11CanonicalEntityKind;
  readonly canonicalEntityId: P11CanonicalEntityId;
}

export interface P11CanonicalIdentityAlias {
  readonly sourceSystemKeyId: P11SourceSystemKeyId;
  readonly sourceSystem: P11SourceSystemId;
  readonly sourceRecordId: P11SourceRecordId;
  readonly externalEntityId: string;
  readonly isPrimary: boolean;
  readonly effectiveFromUtc: P11IsoUtcTimestamp;
  readonly effectiveToUtc: P11IsoUtcTimestamp | null;
}

export interface P11CanonicalAnalyticalEntityIdentity {
  readonly contractVersion: typeof P11_IDENTITY_REGISTRY_CONTRACT_VERSION;
  readonly tenantContext: P11TenantContext;
  readonly canonicalRef: P11TenantScopedCanonicalRef;
  readonly sourceRecordRef: P11CanonicalSourceRecordRef;
  readonly sourceEventRefs: readonly P11SourceEventRef[];
  readonly aliases: readonly P11CanonicalIdentityAlias[];
  readonly provenance: P11ProvenanceRecord;
  readonly definitionVersion: P11DefinitionVersionMetadata;
  readonly time: P11AnalyticalTimeMetadata;
  readonly uniquenessKey: string;
  readonly compatibilityStatus: P11IdentityCompatibilityStatus;
  readonly mutatesOperationalRecords: false;
  readonly identityFingerprint: P11CanonicalIdentityFingerprint;
}

// ---------------------------------------------------------------------------
// Source Registry Contracts
// ---------------------------------------------------------------------------

export interface P11SourceCapabilityDescriptor {
  readonly capabilityId: P11SourceCapabilityId;
  readonly capabilityKey: string;
  readonly capabilityStatus: P11CapabilityStatus;
  readonly contractVersion: string | null;
  readonly requiresExternalDependency: boolean;
  readonly missingReason: string | null;
  readonly fabricated: false;
}

export interface P11SourceRegistrationEntry {
  readonly contractVersion: typeof P11_IDENTITY_REGISTRY_CONTRACT_VERSION;
  readonly registrationId: P11SourceRegistrationId;
  readonly tenantContext: P11TenantContext;
  readonly sourceSystemIdentity: P11SourceSystemIdentity;
  readonly sourceContractVersion: string;
  readonly schemaVersion: string;
  readonly minCompatibleVersion: string;
  readonly availabilityStatus: P11SourceAvailabilityStatus;
  readonly trustStatus: P11SourceTrustStatus;
  readonly lifecycleStatus: P11SourceRegistrationLifecycle;
  readonly capabilities: readonly P11SourceCapabilityDescriptor[];
  readonly registeredAtUtc: P11IsoUtcTimestamp;
  readonly effectiveFromUtc: P11IsoUtcTimestamp;
  readonly effectiveToUtc: P11IsoUtcTimestamp | null;
  readonly revisionNumber: number;
  readonly supersedesRegistrationId: P11SourceRegistrationId | null;
  readonly p11MayMutateSource: false;
  readonly usesDeterministicNonCryptoFingerprint: true;
}

/** Pure in-memory contract snapshot for deterministic registry conflict checking (no storage). */
export interface P11SourceRegistrySnapshot {
  readonly contractVersion: typeof P11_IDENTITY_REGISTRY_CONTRACT_VERSION;
  readonly tenantContext: P11TenantContext;
  readonly entries: readonly P11SourceRegistrationEntry[];
  readonly capturedAtUtc: P11IsoUtcTimestamp;
}

// ---------------------------------------------------------------------------
// Error & Result Contracts
// ---------------------------------------------------------------------------

export enum P11IdentityErrorCode {
  MalformedInput = 'P11_ID_MALFORMED_INPUT',
  HostileInput = 'P11_ID_HOSTILE_INPUT',
  MissingTenantContext = 'P11_ID_MISSING_TENANT_CONTEXT',
  TenantMismatch = 'P11_ID_TENANT_MISMATCH',
  UntrustedTenantSource = 'P11_ID_UNTRUSTED_TENANT_SOURCE',
  InvalidDomainOrNamespace = 'P11_ID_INVALID_DOMAIN_OR_NAMESPACE',
  CollisionBoundaryBreach = 'P11_ID_COLLISION_BOUNDARY_BREACH',
  InvalidIdentifier = 'P11_ID_INVALID_IDENTIFIER',
  DuplicateIdentifier = 'P11_ID_DUPLICATE_IDENTIFIER',
  ConflictingSourceIdentity = 'P11_ID_CONFLICTING_SOURCE_IDENTITY',
  UnsupportedSourceOwnership = 'P11_ID_UNSUPPORTED_SOURCE_OWNERSHIP',
  MissingSource = 'P11_ID_MISSING_SOURCE',
  UnavailableCapability = 'P11_ID_UNAVAILABLE_CAPABILITY',
  FabricatedCapability = 'P11_ID_FABRICATED_CAPABILITY',
  InvalidLifecycleTransition = 'P11_ID_INVALID_LIFECYCLE_TRANSITION',
  SchemaVersionIncompatible = 'P11_ID_SCHEMA_VERSION_INCOMPATIBLE',
  InvalidTimestamp = 'P11_ID_INVALID_TIMESTAMP',
  ContradictoryTemporalOrder = 'P11_ID_CONTRADICTORY_TEMPORAL_ORDER',
  OperationalMutationForbidden = 'P11_ID_OPERATIONAL_MUTATION_FORBIDDEN',
  InvalidProvenance = 'P11_ID_INVALID_PROVENANCE',
  FingerprintMismatch = 'P11_ID_FINGERPRINT_MISMATCH',
  NonClaimBreach = 'P11_ID_NON_CLAIM_BREACH',
  LimitExceeded = 'P11_ID_LIMIT_EXCEEDED',
}

export interface P11IdentityError {
  readonly code: P11IdentityErrorCode;
  readonly path: string;
  readonly message: string;
}

export type P11IdentityResult<T> =
  | { readonly ok: true; readonly value: T; readonly errors: readonly [] }
  | { readonly ok: false; readonly errors: readonly P11IdentityError[] };
