/**
 * P11.01 — Commercial Intelligence Domain Foundation & Shared Invariants (`p11.01.v1`).
 *
 * Pure, database-agnostic, framework-agnostic, isomorphic TypeScript domain
 * contracts establishing shared tenant-scoped identities, source references,
 * analytical provenance, data quality & attribution classifications, analytical
 * time semantics, versioned domain definitions, and structured error/result
 * envelopes for P11 — Commercial Intelligence.
 *
 * STRICT BOUNDARIES:
 * - Pure contracts only: zero DB schemas, migrations, persistence, HTTP APIs,
 *   UI views, background jobs, event consumers, forecasting, metric registries,
 *   calculation engines, recommendation/AI logic, accounting/financial posting,
 *   snapshot storage, or restatement logic.
 * - Host domain: `DomainId.CommercialIntelligence` (`'commercial-intelligence'`).
 * - P5–P10 remain authoritative for their operational records; P11 consumes
 *   read-only facts and defines zero operational mutation contracts here.
 * - NAMING NOTE: P10 packages (`P10.10`, `P10.18`–`P10.23`) used the label
 *   "P11" for an unresolved Workforce/Employee Identity placeholder. This
 *   package (`p11.01.v1`) does NOT modify P10 and does NOT define workforce or
 *   employee identity contracts.
 * - Deep-import only; `src/shared/index.ts` is intentionally NOT modified.
 * - Preserves `DELIVERY_LOCK_SUB_TIER = '5.75'`.
 */

import { AiAuthorityLevel, DomainId } from './constants.ts';
import {
  DELIVERY_CONTRACT_VERSION,
  DELIVERY_LOCK_SUB_TIER,
} from './deliveryContracts.ts';
import { P10_FOUNDATION_CONTRACT_VERSION } from './fieldSalesFoundationContracts.ts';
import { OUTLET_IDENTITY_CONTRACT_VERSION } from './outletIdentityContracts.ts';
import { PARTY_IDENTITY_CONTRACT_VERSION } from './partyIdentityContracts.ts';
import { PROCUREMENT_CONTRACT_VERSION } from './procurementContracts.ts';
import { SALES_ORDER_CONTRACT_VERSION } from './salesOrderContracts.ts';
import type { ActorId, ActorKind, TenantContext, TenantId } from './security.ts';
import { P10_TERRITORY_ACCEPTANCE_CONTRACT_VERSION } from './territoryAcceptanceContracts.ts';
import { P10_TERRITORY_ANALYTICS_CONTRACT_VERSION } from './territoryAnalyticsContracts.ts';
import { P10_TERRITORY_ECONOMICS_CONTRACT_VERSION } from './territoryEconomicsContracts.ts';
import { P10_TERRITORY_SECURITY_CONTRACT_VERSION } from './territorySecurityContracts.ts';
import { VAN_SALES_CONTRACT_VERSION } from './vanSalesContracts.ts';

// ---------------------------------------------------------------------------
// Version & Safety Bounds
// ---------------------------------------------------------------------------

export const P11_FOUNDATION_CONTRACT_VERSION = 'p11.01.v1' as const;
export const P11_MAX_TEXT_LENGTH = 500 as const;
export const P11_MAX_SOURCE_REFS = 100 as const;
export const P11_MAX_BATCH_IDS = 1_000 as const;
export const P11_MIN_UTC_OFFSET_MINUTES = -720 as const;
export const P11_MAX_UTC_OFFSET_MINUTES = 840 as const;

// ---------------------------------------------------------------------------
// Branded Identifiers & Canonical Prefixes
// ---------------------------------------------------------------------------

declare const p11FactIdBrand: unique symbol;
declare const p11DimensionIdBrand: unique symbol;
declare const p11MetricIdBrand: unique symbol;
declare const p11SnapshotIdBrand: unique symbol;
declare const p11RecommendationIdBrand: unique symbol;
declare const p11SourceRecordIdBrand: unique symbol;
declare const p11DefinitionIdBrand: unique symbol;
declare const p11DefinitionVersionIdBrand: unique symbol;
declare const p11IsoUtcTimestampBrand: unique symbol;
declare const p11FingerprintBrand: unique symbol;

export type P11FactId = string & { readonly [p11FactIdBrand]: true };
export type P11DimensionId = string & { readonly [p11DimensionIdBrand]: true };
export type P11MetricId = string & { readonly [p11MetricIdBrand]: true };
export type P11SnapshotId = string & { readonly [p11SnapshotIdBrand]: true };
export type P11RecommendationId = string & { readonly [p11RecommendationIdBrand]: true };
export type P11SourceRecordId = string & { readonly [p11SourceRecordIdBrand]: true };
export type P11DefinitionId = string & { readonly [p11DefinitionIdBrand]: true };
export type P11DefinitionVersionId = string & {
  readonly [p11DefinitionVersionIdBrand]: true;
};
export type P11IsoUtcTimestamp = string & {
  readonly [p11IsoUtcTimestampBrand]: true;
};
export type P11Fingerprint = string & { readonly [p11FingerprintBrand]: true };

export type P11EntityKind =
  | 'p11_fact'
  | 'p11_dimension'
  | 'p11_metric'
  | 'p11_snapshot'
  | 'p11_recommendation'
  | 'p11_source_record'
  | 'p11_definition'
  | 'p11_definition_version';

export const P11_ENTITY_ID_PREFIXES: Readonly<Record<P11EntityKind, string>> =
  Object.freeze({
    p11_fact: 'cif_',
    p11_dimension: 'cid_',
    p11_metric: 'cim_',
    p11_snapshot: 'cis_',
    p11_recommendation: 'cir_',
    p11_source_record: 'cisrc_',
    p11_definition: 'cidef_',
    p11_definition_version: 'civer_',
  });

export const P11_FINGERPRINT_PREFIX = 'cifp_' as const;

export const asP11FactId = (v: string): P11FactId => v as P11FactId;
export const asP11DimensionId = (v: string): P11DimensionId => v as P11DimensionId;
export const asP11MetricId = (v: string): P11MetricId => v as P11MetricId;
export const asP11SnapshotId = (v: string): P11SnapshotId => v as P11SnapshotId;
export const asP11RecommendationId = (v: string): P11RecommendationId =>
  v as P11RecommendationId;
export const asP11SourceRecordId = (v: string): P11SourceRecordId =>
  v as P11SourceRecordId;
export const asP11DefinitionId = (v: string): P11DefinitionId => v as P11DefinitionId;
export const asP11DefinitionVersionId = (v: string): P11DefinitionVersionId =>
  v as P11DefinitionVersionId;
export const asP11IsoUtcTimestamp = (v: string): P11IsoUtcTimestamp =>
  v as P11IsoUtcTimestamp;
export const asP11Fingerprint = (v: string): P11Fingerprint => v as P11Fingerprint;

// ---------------------------------------------------------------------------
// Explicit Non-Claims Ledger
// ---------------------------------------------------------------------------

export interface P11FoundationNonClaims {
  readonly contractVersion: typeof P11_FOUNDATION_CONTRACT_VERSION;
  readonly hostDomainId: DomainId.CommercialIntelligence;
  readonly aiAuthorityLevel: AiAuthorityLevel.None;
  readonly p4ProcurementVersion: typeof PROCUREMENT_CONTRACT_VERSION;
  readonly p5PartyIdentityVersion: typeof PARTY_IDENTITY_CONTRACT_VERSION;
  readonly p5OutletIdentityVersion: typeof OUTLET_IDENTITY_CONTRACT_VERSION;
  readonly p6SalesOrderVersion: typeof SALES_ORDER_CONTRACT_VERSION;
  readonly p8DeliveryVersion: typeof DELIVERY_CONTRACT_VERSION;
  readonly p8DeliveryLockSubTier: typeof DELIVERY_LOCK_SUB_TIER;
  readonly p9VanSalesVersion: typeof VAN_SALES_CONTRACT_VERSION;
  readonly p10FoundationVersion: typeof P10_FOUNDATION_CONTRACT_VERSION;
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
  readonly hasForecastingEngine: false;
  readonly hasMetricRegistryOrCalculationEngine: false;
  readonly hasRecommendationOrAiLogic: false;
  readonly hasAccountingOrFinancialPosting: false;
  readonly hasSnapshotStorageOrRestatement: false;
  readonly hasOperationalMutationContracts: false;
  readonly hasP11WorkforceOrEmployeeAuthority: false;
  readonly hasP11RoadmapSpecDocumentInRepo: false;
  readonly hasCryptographicIntegrity: false;
  readonly usesDeterministicNonCryptoFingerprint: true;
  readonly mutatesP5ToP10: false;
  readonly exportsViaSharedBarrel: false;
  readonly performsIo: false;
}

export const P11_FOUNDATION_NON_CLAIMS: P11FoundationNonClaims = Object.freeze({
  contractVersion: P11_FOUNDATION_CONTRACT_VERSION,
  hostDomainId: DomainId.CommercialIntelligence,
  aiAuthorityLevel: AiAuthorityLevel.None,
  p4ProcurementVersion: PROCUREMENT_CONTRACT_VERSION,
  p5PartyIdentityVersion: PARTY_IDENTITY_CONTRACT_VERSION,
  p5OutletIdentityVersion: OUTLET_IDENTITY_CONTRACT_VERSION,
  p6SalesOrderVersion: SALES_ORDER_CONTRACT_VERSION,
  p8DeliveryVersion: DELIVERY_CONTRACT_VERSION,
  p8DeliveryLockSubTier: DELIVERY_LOCK_SUB_TIER,
  p9VanSalesVersion: VAN_SALES_CONTRACT_VERSION,
  p10FoundationVersion: P10_FOUNDATION_CONTRACT_VERSION,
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
  hasForecastingEngine: false as const,
  hasMetricRegistryOrCalculationEngine: false as const,
  hasRecommendationOrAiLogic: false as const,
  hasAccountingOrFinancialPosting: false as const,
  hasSnapshotStorageOrRestatement: false as const,
  hasOperationalMutationContracts: false as const,
  hasP11WorkforceOrEmployeeAuthority: false as const,
  hasP11RoadmapSpecDocumentInRepo: false as const,
  hasCryptographicIntegrity: false as const,
  usesDeterministicNonCryptoFingerprint: true as const,
  mutatesP5ToP10: false as const,
  exportsViaSharedBarrel: false as const,
  performsIo: false as const,
});

// ---------------------------------------------------------------------------
// Tenant Context & Scoped Reference Contracts
// ---------------------------------------------------------------------------

export type P11TenantContextSource = TenantContext['source'];

export interface P11TenantContext extends TenantContext {
  readonly domainId: DomainId.CommercialIntelligence;
}

export interface P11TenantScopedRef<TId extends string = string> {
  readonly tenantId: TenantId;
  readonly tenantSource: P11TenantContextSource;
  readonly entityKind: P11EntityKind;
  readonly id: TId;
}

// ---------------------------------------------------------------------------
// Source System Identity, Ownership Boundary & Provenance Contracts
// ---------------------------------------------------------------------------

export type P11SourceSystemId =
  | 'P5'
  | 'P6'
  | 'P7'
  | 'P8'
  | 'P9'
  | 'P10'
  | 'EXTERNAL_DECLARED';

export const P11_SOURCE_SYSTEM_IDS: readonly P11SourceSystemId[] = Object.freeze([
  'P5',
  'P6',
  'P7',
  'P8',
  'P9',
  'P10',
  'EXTERNAL_DECLARED',
] as const);

export interface P11ExternalDomainOwnershipRule {
  readonly sourceSystem: Exclude<P11SourceSystemId, 'EXTERNAL_DECLARED'>;
  readonly authoritativeScope: string;
  readonly p11AccessMode: 'READ_ONLY_CONSUMER';
  readonly p11MayMutate: false;
}

export const P11_EXTERNAL_DOMAIN_OWNERSHIP_BOUNDARIES: Readonly<
  Record<Exclude<P11SourceSystemId, 'EXTERNAL_DECLARED'>, P11ExternalDomainOwnershipRule>
> = Object.freeze({
  P5: Object.freeze({
    sourceSystem: 'P5' as const,
    authoritativeScope: 'Party, customer, outlet, and supplier identity & relationships',
    p11AccessMode: 'READ_ONLY_CONSUMER' as const,
    p11MayMutate: false as const,
  }),
  P6: Object.freeze({
    sourceSystem: 'P6' as const,
    authoritativeScope: 'Sales orders, pricing, credit, and commercial order outcomes',
    p11AccessMode: 'READ_ONLY_CONSUMER' as const,
    p11MayMutate: false as const,
  }),
  P7: Object.freeze({
    sourceSystem: 'P7' as const,
    authoritativeScope: 'Phase 7 authoritative operational records (read-only boundary)',
    p11AccessMode: 'READ_ONLY_CONSUMER' as const,
    p11MayMutate: false as const,
  }),
  P8: Object.freeze({
    sourceSystem: 'P8' as const,
    authoritativeScope: 'Delivery execution, proof of delivery, and reconciliation (locked 5.75)',
    p11AccessMode: 'READ_ONLY_CONSUMER' as const,
    p11MayMutate: false as const,
  }),
  P9: Object.freeze({
    sourceSystem: 'P9' as const,
    authoritativeScope: 'Van sales, loading, mobile sales, cash collection, and settlement',
    p11AccessMode: 'READ_ONLY_CONSUMER' as const,
    p11MayMutate: false as const,
  }),
  P10: Object.freeze({
    sourceSystem: 'P10' as const,
    authoritativeScope: 'Territory, beat, field visits, route intelligence, and field KPIs',
    p11AccessMode: 'READ_ONLY_CONSUMER' as const,
    p11MayMutate: false as const,
  }),
} as unknown as Record<
  Exclude<P11SourceSystemId, 'EXTERNAL_DECLARED'>,
  P11ExternalDomainOwnershipRule
>);

export interface P11SourceRef {
  readonly sourceSystem: P11SourceSystemId;
  readonly sourceContractVersion: string;
  readonly sourceRecordId: P11SourceRecordId;
  readonly sourceTenantId: TenantId;
  readonly tenantSource: P11TenantContextSource;
  readonly externalEntityId: string;
  readonly originalReferencePreserved: true;
  readonly isAuthoritativeSource: boolean;
}

export type P11DataQualityStatus =
  | 'VERIFIED'
  | 'VALIDATED'
  | 'PARTIAL'
  | 'STALE'
  | 'SUSPECT'
  | 'UNKNOWN'
  | 'UNAVAILABLE';

export const P11_DATA_QUALITY_STATUSES: readonly P11DataQualityStatus[] = Object.freeze([
  'VERIFIED',
  'VALIDATED',
  'PARTIAL',
  'STALE',
  'SUSPECT',
  'UNKNOWN',
  'UNAVAILABLE',
] as const);

export type P11AttributionClass =
  | 'DIRECT'
  | 'ALLOCATED'
  | 'ESTIMATED'
  | 'UNALLOCATED'
  | 'UNKNOWN'
  | 'UNAVAILABLE';

export const P11_ATTRIBUTION_CLASSES: readonly P11AttributionClass[] = Object.freeze([
  'DIRECT',
  'ALLOCATED',
  'ESTIMATED',
  'UNALLOCATED',
  'UNKNOWN',
  'UNAVAILABLE',
] as const);

export type P11AnalyticalValueState =
  | 'VALUE'
  | 'UNKNOWN'
  | 'UNAVAILABLE'
  | 'UNALLOCATED';

export const P11_ANALYTICAL_VALUE_STATES: readonly P11AnalyticalValueState[] =
  Object.freeze(['VALUE', 'UNKNOWN', 'UNAVAILABLE', 'UNALLOCATED'] as const);

export interface P11ProvenanceRecord {
  readonly tenantId: TenantId;
  readonly sourceRefs: readonly P11SourceRef[];
  readonly originalSourceRecordId: P11SourceRecordId;
  readonly qualityStatus: P11DataQualityStatus;
  readonly attributionClass: P11AttributionClass;
  readonly valueState: P11AnalyticalValueState;
  readonly supportingBasis: string | null;
  readonly isVerifiedEvidence: boolean;
  readonly fabricatedOrUnsupported: false;
  readonly preservesOriginalReference: true;
}

// ---------------------------------------------------------------------------
// Analytical Time Semantics (No Snapshot Storage or Restatement Logic)
// ---------------------------------------------------------------------------

export interface P11TimezoneMetadata {
  readonly timeZoneId: string;
  readonly utcOffsetMinutes: number;
}

export interface P11AnalyticalTimeMetadata {
  /** When the underlying business fact was valid in the real world (UTC). */
  readonly effectiveAtUtc: P11IsoUtcTimestamp;
  /** When the system recorded the analytical representation (UTC). */
  readonly recordedAtUtc: P11IsoUtcTimestamp;
  /** When the source observation occurred, where applicable (UTC). */
  readonly observedAtUtc: P11IsoUtcTimestamp | null;
  readonly timezone: P11TimezoneMetadata;
  /** Must be explicitly true to allow effectiveAtUtc > recordedAtUtc (e.g., future-dated contracts). */
  readonly allowFutureEffectiveAt: boolean;
}

// ---------------------------------------------------------------------------
// Versioned Domain Definitions & Entity Envelope
// ---------------------------------------------------------------------------

export type P11DefinitionLifecycleStatus =
  | 'DRAFT'
  | 'ACTIVE'
  | 'DEPRECATED'
  | 'RETIRED';

export const P11_DEFINITION_LIFECYCLE_STATUSES: readonly P11DefinitionLifecycleStatus[] =
  Object.freeze(['DRAFT', 'ACTIVE', 'DEPRECATED', 'RETIRED'] as const);

export interface P11DefinitionEffectiveWindow {
  readonly validFromUtc: P11IsoUtcTimestamp;
  readonly validToUtc: P11IsoUtcTimestamp | null;
}

export interface P11DefinitionVersionMetadata {
  readonly contractVersion: typeof P11_FOUNDATION_CONTRACT_VERSION;
  readonly tenantId: TenantId;
  readonly definitionId: P11DefinitionId;
  readonly definitionVersionId: P11DefinitionVersionId;
  readonly semanticVersion: string;
  readonly revisionNumber: number;
  readonly supersedesVersionId: P11DefinitionVersionId | null;
  readonly lifecycleStatus: P11DefinitionLifecycleStatus;
  readonly effectiveWindow: P11DefinitionEffectiveWindow;
}

export interface P11AnalyticalEntityEnvelope<TId extends string = string> {
  readonly contractVersion: typeof P11_FOUNDATION_CONTRACT_VERSION;
  readonly tenantContext: P11TenantContext;
  readonly entityRef: P11TenantScopedRef<TId>;
  readonly time: P11AnalyticalTimeMetadata;
  readonly provenance: P11ProvenanceRecord;
  readonly definitionVersion: P11DefinitionVersionMetadata;
  readonly actorId: ActorId;
  readonly actorKind: ActorKind;
  readonly mutatesOperationalRecords: false;
  readonly deterministicFingerprint: P11Fingerprint;
}

// ---------------------------------------------------------------------------
// Validation & Domain Error Result Contracts
// ---------------------------------------------------------------------------

export enum P11DomainErrorCode {
  MalformedInput = 'P11_MALFORMED_INPUT',
  HostileInput = 'P11_HOSTILE_INPUT',
  MissingTenantContext = 'P11_MISSING_TENANT_CONTEXT',
  TenantMismatch = 'P11_TENANT_MISMATCH',
  UntrustedTenantSource = 'P11_UNTRUSTED_TENANT_SOURCE',
  InvalidDomainId = 'P11_INVALID_DOMAIN_ID',
  InvalidIdentifier = 'P11_INVALID_IDENTIFIER',
  DuplicateIdentifier = 'P11_DUPLICATE_IDENTIFIER',
  InvalidTimestamp = 'P11_INVALID_TIMESTAMP',
  InvalidTimezone = 'P11_INVALID_TIMEZONE',
  ContradictoryTemporalOrder = 'P11_CONTRADICTORY_TEMPORAL_ORDER',
  InvalidSourceReference = 'P11_INVALID_SOURCE_REFERENCE',
  ContradictoryProvenance = 'P11_CONTRADICTORY_PROVENANCE',
  UnsupportedQualityStatus = 'P11_UNSUPPORTED_QUALITY_STATUS',
  UnsupportedAttributionClass = 'P11_UNSUPPORTED_ATTRIBUTION_CLASS',
  UnsupportedValueState = 'P11_UNSUPPORTED_VALUE_STATE',
  InvalidVersionMetadata = 'P11_INVALID_VERSION_METADATA',
  IncompatibleVersion = 'P11_INCOMPATIBLE_VERSION',
  OperationalMutationForbidden = 'P11_OPERATIONAL_MUTATION_FORBIDDEN',
  NonClaimBreach = 'P11_NON_CLAIM_BREACH',
  FingerprintMismatch = 'P11_FINGERPRINT_MISMATCH',
  LimitExceeded = 'P11_LIMIT_EXCEEDED',
}

export interface P11DomainError {
  readonly code: P11DomainErrorCode;
  readonly path: string;
  readonly message: string;
}

export type P11DomainResult<T> =
  | { readonly ok: true; readonly value: T; readonly errors: readonly [] }
  | { readonly ok: false; readonly errors: readonly P11DomainError[] };
