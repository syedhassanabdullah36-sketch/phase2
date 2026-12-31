/**
 * P10.23 — Adversarial Testing & Final Acceptance Contracts (`p10.23.v1`).
 *
 * Pure, database-agnostic, isomorphic TypeScript contracts synthesizing and
 * verifying P10.01–P10.22 cross-package compatibility, non-claims integrity,
 * mandatory domain invariants, adversarial scenario tracking, and honest
 * final acceptance maturity classifications.
 *
 * STRICT BOUNDARIES:
 * - Pure contracts only: zero DB schemas, migrations, persistence, HTTP APIs,
 *   UI views, workers, external services, or PostGIS/PostgreSQL integration.
 * - Honest maturity classification ONLY: this package NEVER declares P10
 *   production-ready merely because contract and unit tests pass.
 * - P11 remains unresolved and read-only; no canonical EmployeeId, identity,
 *   or authorization model is invented.
 * - Deterministic fingerprints (`accf_`) use non-cryptographic `fnv1aHex64`
 *   and do NOT claim cryptographic integrity or tamper-proof evidence.
 * - Zero edits to P10.01–P10.22, P5–P9, P11, `src/shared/index.ts`, or
 *   Phase 1 infrastructure.
 * - Preserves `DELIVERY_LOCK_SUB_TIER = '5.75'`.
 */

import {
  P10_CONFLICT_CONTRACT_VERSION,
  P10_CONFLICT_NON_CLAIMS,
} from './assignmentConflictContracts.ts';
import {
  P10_BEAT_MEMBERSHIP_CONTRACT_VERSION,
  P10_BEAT_MEMBERSHIP_NON_CLAIMS,
} from './beatCustomerMembershipContracts.ts';
import {
  P10_BEAT_CONTRACT_VERSION,
  P10_BEAT_NON_CLAIMS,
} from './beatDefinitionContracts.ts';
import {
  P10_RECURRENCE_CONTRACT_VERSION,
  P10_RECURRENCE_NON_CLAIMS,
} from './beatRecurrenceContracts.ts';
import { AiAuthorityLevel, DomainId } from './constants.ts';
import {
  P10_CUSTOMER_GEO_CONTRACT_VERSION,
  P10_CUSTOMER_GEO_NON_CLAIMS,
} from './customerGeographyContracts.ts';
import {
  P10_DAILY_PLAN_CONTRACT_VERSION,
  P10_DAILY_PLAN_NON_CLAIMS,
} from './dailyBeatPlanContracts.ts';
import {
  DELIVERY_CONTRACT_VERSION,
  DELIVERY_LOCK_SUB_TIER,
} from './deliveryContracts.ts';
import {
  P10_FIELD_EXCEPTION_CONTRACT_VERSION,
  P10_FIELD_EXCEPTION_NON_CLAIMS,
} from './fieldExceptionContracts.ts';
import {
  P10_FOUNDATION_CONTRACT_VERSION,
  P10_FOUNDATION_NON_CLAIMS,
  type P10IsoUtcTimestamp,
  type P10TraceContext,
} from './fieldSalesFoundationContracts.ts';
import {
  P10_FIELD_VISIT_CONTRACT_VERSION,
  P10_FIELD_VISIT_NON_CLAIMS,
} from './fieldVisitContracts.ts';
import {
  P10_GPS_EVIDENCE_CONTRACT_VERSION,
  P10_GPS_EVIDENCE_NON_CLAIMS,
} from './gpsEvidenceContracts.ts';
import {
  P10_OFFLINE_SYNC_CONTRACT_VERSION,
  P10_OFFLINE_SYNC_NON_CLAIMS,
} from './offlineSyncContracts.ts';
import { OUTLET_IDENTITY_CONTRACT_VERSION } from './outletIdentityContracts.ts';
import {
  P10_CROSS_DOMAIN_CONTRACT_VERSION,
  P10_CROSS_DOMAIN_NON_CLAIMS,
} from './p10CrossDomainIntegrationContracts.ts';
import { PARTY_IDENTITY_CONTRACT_VERSION } from './partyIdentityContracts.ts';
import {
  P10_PUBLISHED_PLAN_CONTRACT_VERSION,
  P10_PUBLISHED_PLAN_NON_CLAIMS,
} from './publishedBeatPlanContracts.ts';
import {
  P10_ROUTE_INTELLIGENCE_CONTRACT_VERSION,
  P10_ROUTE_INTELLIGENCE_NON_CLAIMS,
} from './routeIntelligenceContracts.ts';
import {
  P10_SALES_ATTRIBUTION_CONTRACT_VERSION,
  P10_SALES_ATTRIBUTION_NON_CLAIMS,
} from './salesAttributionContracts.ts';
import { SALES_ORDER_CONTRACT_VERSION } from './salesOrderContracts.ts';
import type { ActorId, ActorKind, TenantId } from './security.ts';
import {
  P10_TERRITORY_ANALYTICS_CONTRACT_VERSION,
  P10_TERRITORY_ANALYTICS_NON_CLAIMS,
} from './territoryAnalyticsContracts.ts';
import {
  P10_ASSIGNMENT_CONTRACT_VERSION,
  P10_ASSIGNMENT_NON_CLAIMS,
} from './territoryAssignmentContracts.ts';
import {
  P10_TERRITORY_ECONOMICS_CONTRACT_VERSION,
  P10_TERRITORY_ECONOMICS_NON_CLAIMS,
} from './territoryEconomicsContracts.ts';
import {
  P10_GEO_CONTRACT_VERSION,
  P10_GEO_NON_CLAIMS,
} from './territoryGeospatialContracts.ts';
import {
  P10_TERRITORY_CONTRACT_VERSION,
  P10_TERRITORY_NON_CLAIMS,
} from './territoryHierarchyContracts.ts';
import {
  P10_TERRITORY_SECURITY_CONTRACT_VERSION,
  P10_TERRITORY_SECURITY_NON_CLAIMS,
} from './territorySecurityContracts.ts';
import { VAN_SALES_CONTRACT_VERSION } from './vanSalesContracts.ts';
import {
  P10_WORKFORCE_CONTRACT_VERSION,
  P10_WORKFORCE_NON_CLAIMS,
} from './workforceCapacityContracts.ts';

// ---------------------------------------------------------------------------
// Version & Safety Constants
// ---------------------------------------------------------------------------

export const P10_TERRITORY_ACCEPTANCE_CONTRACT_VERSION = 'p10.23.v1' as const;
export const P10_ACCEPTANCE_PACKAGE_COUNT = 23 as const;
export const P10_ACCEPTANCE_MAX_SCENARIOS = 200 as const;
export const P10_ACCEPTANCE_MAX_TEXT_LENGTH = 500 as const;
export const P10_ACCEPTANCE_MAX_FINDINGS = 200 as const;

// ---------------------------------------------------------------------------
// Branded Identifiers & Prefixes
// ---------------------------------------------------------------------------

declare const p10AcceptanceRunIdBrand: unique symbol;
declare const p10AcceptanceScenarioIdBrand: unique symbol;
declare const p10AcceptanceFingerprintBrand: unique symbol;

export type P10AcceptanceRunId = string & {
  readonly [p10AcceptanceRunIdBrand]: true;
};
export type P10AcceptanceScenarioId = string & {
  readonly [p10AcceptanceScenarioIdBrand]: true;
};
export type P10AcceptanceFingerprint = string & {
  readonly [p10AcceptanceFingerprintBrand]: true;
};

export const P10_ACCEPTANCE_RUN_ID_PREFIX = 'accr_' as const;
export const P10_ACCEPTANCE_SCENARIO_ID_PREFIX = 'accs_' as const;
export const P10_ACCEPTANCE_FINGERPRINT_PREFIX = 'accf_' as const;

export const asP10AcceptanceRunId = (v: string): P10AcceptanceRunId =>
  v as P10AcceptanceRunId;
export const asP10AcceptanceScenarioId = (v: string): P10AcceptanceScenarioId =>
  v as P10AcceptanceScenarioId;
export const asP10AcceptanceFingerprint = (v: string): P10AcceptanceFingerprint =>
  v as P10AcceptanceFingerprint;

// ---------------------------------------------------------------------------
// Maturity Classification, Verdict & Invariant Enums
// ---------------------------------------------------------------------------

export type P10MaturityClassification =
  | 'CONTRACTS ONLY'
  | 'PURE LOGIC VERIFIED'
  | 'OPERATIONAL IMPLEMENTATION NOT ESTABLISHED';

export type P10AcceptanceVerdict =
  | 'ACCEPTED_PURE_CONTRACT_LAYER_ONLY'
  | 'REJECTED';

export type P10AcceptancePackageCode =
  | 'P10.01'
  | 'P10.02'
  | 'P10.03'
  | 'P10.04'
  | 'P10.05'
  | 'P10.06'
  | 'P10.07'
  | 'P10.08'
  | 'P10.09'
  | 'P10.10'
  | 'P10.11'
  | 'P10.12'
  | 'P10.13'
  | 'P10.14'
  | 'P10.15'
  | 'P10.16'
  | 'P10.17'
  | 'P10.18'
  | 'P10.19'
  | 'P10.20'
  | 'P10.21'
  | 'P10.22'
  | 'P10.23';

export type P10AcceptanceInvariantKey =
  | 'DISTINCT_VISIT_STATES'
  | 'GPS_ALONE_NEVER_PROVES_VISIT'
  | 'TERRITORY_BEAT_ROUTE_VISIT_SEPARATE'
  | 'NO_CROSS_DOMAIN_OWNERSHIP_DUPLICATION'
  | 'P11_UNRESOLVED_READ_ONLY'
  | 'PURE_ZERO_IO_NON_MUTATING'
  | 'ESTIMATED_VS_ACTUAL_SEPARATED'
  | 'TENANT_ISOLATION_AND_PROVENANCE_CONSISTENT'
  | 'EXPLICIT_MISSING_DATA_AND_ROUNDING_SEMANTICS';

export const P10_MANDATORY_ACCEPTANCE_INVARIANTS: readonly P10AcceptanceInvariantKey[] =
  Object.freeze([
    'DISTINCT_VISIT_STATES',
    'GPS_ALONE_NEVER_PROVES_VISIT',
    'TERRITORY_BEAT_ROUTE_VISIT_SEPARATE',
    'NO_CROSS_DOMAIN_OWNERSHIP_DUPLICATION',
    'P11_UNRESOLVED_READ_ONLY',
    'PURE_ZERO_IO_NON_MUTATING',
    'ESTIMATED_VS_ACTUAL_SEPARATED',
    'TENANT_ISOLATION_AND_PROVENANCE_CONSISTENT',
    'EXPLICIT_MISSING_DATA_AND_ROUNDING_SEMANTICS',
  ] as const);

// ---------------------------------------------------------------------------
// Explicit Non-Claims Ledger
// ---------------------------------------------------------------------------

export interface P10TerritoryAcceptanceNonClaims {
  readonly contractVersion: typeof P10_TERRITORY_ACCEPTANCE_CONTRACT_VERSION;
  readonly p5PartyIdentityVersion: typeof PARTY_IDENTITY_CONTRACT_VERSION;
  readonly p5OutletIdentityVersion: typeof OUTLET_IDENTITY_CONTRACT_VERSION;
  readonly p6SalesOrderVersion: typeof SALES_ORDER_CONTRACT_VERSION;
  readonly p8DeliveryVersion: typeof DELIVERY_CONTRACT_VERSION;
  readonly p8DeliveryLockSubTier: typeof DELIVERY_LOCK_SUB_TIER;
  readonly p9VanSalesVersion: typeof VAN_SALES_CONTRACT_VERSION;
  readonly hostDomainId: DomainId.CoreDistribution;
  readonly aiAuthorityLevel: AiAuthorityLevel.None;
  readonly isProductionReady: false;
  readonly isPersisted: false;
  readonly hasPostgresOrPostgisOperationalReadiness: false;
  readonly hasHttpApi: false;
  readonly hasUi: false;
  readonly hasBackgroundWorkers: false;
  readonly hasExternalServices: false;
  readonly hasCanonicalP11Integration: false;
  readonly hasCryptographicIntegrity: false;
  readonly hasDurableAuditLog: false;
  readonly usesDeterministicNonCryptoFingerprint: true;
  readonly treatsGpsAloneAsVisitProof: false;
  readonly conflatesEstimatedAndActualMetrics: false;
  readonly conflatesTerritoryBeatRouteVisit: false;
  readonly duplicatesP5P6P8P9P11Ownership: false;
  readonly modifiesExistingFiles: false;
  readonly performsIo: false;
  readonly mutatesOperationalRecords: false;
}

export const P10_TERRITORY_ACCEPTANCE_NON_CLAIMS: P10TerritoryAcceptanceNonClaims =
  Object.freeze({
    contractVersion: P10_TERRITORY_ACCEPTANCE_CONTRACT_VERSION,
    p5PartyIdentityVersion: PARTY_IDENTITY_CONTRACT_VERSION,
    p5OutletIdentityVersion: OUTLET_IDENTITY_CONTRACT_VERSION,
    p6SalesOrderVersion: SALES_ORDER_CONTRACT_VERSION,
    p8DeliveryVersion: DELIVERY_CONTRACT_VERSION,
    p8DeliveryLockSubTier: DELIVERY_LOCK_SUB_TIER,
    p9VanSalesVersion: VAN_SALES_CONTRACT_VERSION,
    hostDomainId: DomainId.CoreDistribution,
    aiAuthorityLevel: AiAuthorityLevel.None,
    isProductionReady: false as const,
    isPersisted: false as const,
    hasPostgresOrPostgisOperationalReadiness: false as const,
    hasHttpApi: false as const,
    hasUi: false as const,
    hasBackgroundWorkers: false as const,
    hasExternalServices: false as const,
    hasCanonicalP11Integration: false as const,
    hasCryptographicIntegrity: false as const,
    hasDurableAuditLog: false as const,
    usesDeterministicNonCryptoFingerprint: true as const,
    treatsGpsAloneAsVisitProof: false as const,
    conflatesEstimatedAndActualMetrics: false as const,
    conflatesTerritoryBeatRouteVisit: false as const,
    duplicatesP5P6P8P9P11Ownership: false as const,
    modifiesExistingFiles: false as const,
    performsIo: false as const,
    mutatesOperationalRecords: false as const,
  });

// ---------------------------------------------------------------------------
// Canonical P10.01–P10.22 Version Pins & Non-Claims Registry
// ---------------------------------------------------------------------------

export const P10_EXPECTED_UPSTREAM_VERSIONS: Readonly<
  Record<Exclude<P10AcceptancePackageCode, 'P10.23'>, string>
> = Object.freeze({
  'P10.01': P10_FOUNDATION_CONTRACT_VERSION,
  'P10.02': P10_TERRITORY_CONTRACT_VERSION,
  'P10.03': P10_GEO_CONTRACT_VERSION,
  'P10.04': P10_CUSTOMER_GEO_CONTRACT_VERSION,
  'P10.05': P10_ASSIGNMENT_CONTRACT_VERSION,
  'P10.06': P10_CONFLICT_CONTRACT_VERSION,
  'P10.07': P10_BEAT_CONTRACT_VERSION,
  'P10.08': P10_BEAT_MEMBERSHIP_CONTRACT_VERSION,
  'P10.09': P10_RECURRENCE_CONTRACT_VERSION,
  'P10.10': P10_WORKFORCE_CONTRACT_VERSION,
  'P10.11': P10_DAILY_PLAN_CONTRACT_VERSION,
  'P10.12': P10_PUBLISHED_PLAN_CONTRACT_VERSION,
  'P10.13': P10_FIELD_VISIT_CONTRACT_VERSION,
  'P10.14': P10_GPS_EVIDENCE_CONTRACT_VERSION,
  'P10.15': P10_OFFLINE_SYNC_CONTRACT_VERSION,
  'P10.16': P10_ROUTE_INTELLIGENCE_CONTRACT_VERSION,
  'P10.17': P10_FIELD_EXCEPTION_CONTRACT_VERSION,
  'P10.18': P10_CROSS_DOMAIN_CONTRACT_VERSION,
  'P10.19': P10_SALES_ATTRIBUTION_CONTRACT_VERSION,
  'P10.20': P10_TERRITORY_ANALYTICS_CONTRACT_VERSION,
  'P10.21': P10_TERRITORY_ECONOMICS_CONTRACT_VERSION,
  'P10.22': P10_TERRITORY_SECURITY_CONTRACT_VERSION,
});

export const P10_UPSTREAM_NON_CLAIMS_REGISTRY: Readonly<
  Record<Exclude<P10AcceptancePackageCode, 'P10.23'>, Readonly<Record<string, unknown>>>
> = Object.freeze({
  'P10.01': P10_FOUNDATION_NON_CLAIMS as unknown as Readonly<Record<string, unknown>>,
  'P10.02': P10_TERRITORY_NON_CLAIMS as unknown as Readonly<Record<string, unknown>>,
  'P10.03': P10_GEO_NON_CLAIMS as unknown as Readonly<Record<string, unknown>>,
  'P10.04': P10_CUSTOMER_GEO_NON_CLAIMS as unknown as Readonly<Record<string, unknown>>,
  'P10.05': P10_ASSIGNMENT_NON_CLAIMS as unknown as Readonly<Record<string, unknown>>,
  'P10.06': P10_CONFLICT_NON_CLAIMS as unknown as Readonly<Record<string, unknown>>,
  'P10.07': P10_BEAT_NON_CLAIMS as unknown as Readonly<Record<string, unknown>>,
  'P10.08': P10_BEAT_MEMBERSHIP_NON_CLAIMS as unknown as Readonly<Record<string, unknown>>,
  'P10.09': P10_RECURRENCE_NON_CLAIMS as unknown as Readonly<Record<string, unknown>>,
  'P10.10': P10_WORKFORCE_NON_CLAIMS as unknown as Readonly<Record<string, unknown>>,
  'P10.11': P10_DAILY_PLAN_NON_CLAIMS as unknown as Readonly<Record<string, unknown>>,
  'P10.12': P10_PUBLISHED_PLAN_NON_CLAIMS as unknown as Readonly<Record<string, unknown>>,
  'P10.13': P10_FIELD_VISIT_NON_CLAIMS as unknown as Readonly<Record<string, unknown>>,
  'P10.14': P10_GPS_EVIDENCE_NON_CLAIMS as unknown as Readonly<Record<string, unknown>>,
  'P10.15': P10_OFFLINE_SYNC_NON_CLAIMS as unknown as Readonly<Record<string, unknown>>,
  'P10.16': P10_ROUTE_INTELLIGENCE_NON_CLAIMS as unknown as Readonly<Record<string, unknown>>,
  'P10.17': P10_FIELD_EXCEPTION_NON_CLAIMS as unknown as Readonly<Record<string, unknown>>,
  'P10.18': P10_CROSS_DOMAIN_NON_CLAIMS as unknown as Readonly<Record<string, unknown>>,
  'P10.19': P10_SALES_ATTRIBUTION_NON_CLAIMS as unknown as Readonly<Record<string, unknown>>,
  'P10.20': P10_TERRITORY_ANALYTICS_NON_CLAIMS as unknown as Readonly<Record<string, unknown>>,
  'P10.21': P10_TERRITORY_ECONOMICS_NON_CLAIMS as unknown as Readonly<Record<string, unknown>>,
  'P10.22': P10_TERRITORY_SECURITY_NON_CLAIMS as unknown as Readonly<Record<string, unknown>>,
});

export interface P10PackageInventoryEntry {
  readonly packageCode: P10AcceptancePackageCode;
  readonly title: string;
  readonly contractVersion: string;
  readonly contractFile: string;
  readonly validatorFile: string;
  readonly testFile: string;
  readonly maturity: P10MaturityClassification;
  readonly operationalStatus: 'OPERATIONAL IMPLEMENTATION NOT ESTABLISHED';
  readonly isPersisted: false;
  readonly hasHttpApi: false;
  readonly hasUi: false;
}

export const P10_PACKAGE_INVENTORY: readonly P10PackageInventoryEntry[] = Object.freeze([
  Object.freeze({
    packageCode: 'P10.01',
    title: 'Domain Foundation & Shared Invariants',
    contractVersion: P10_FOUNDATION_CONTRACT_VERSION,
    contractFile: 'src/shared/fieldSalesFoundationContracts.ts',
    validatorFile: 'src/shared/fieldSalesFoundationValidators.ts',
    testFile: 'tests/fieldSalesFoundationContracts.test.ts',
    maturity: 'PURE LOGIC VERIFIED',
    operationalStatus: 'OPERATIONAL IMPLEMENTATION NOT ESTABLISHED',
    isPersisted: false,
    hasHttpApi: false,
    hasUi: false,
  }),
  Object.freeze({
    packageCode: 'P10.02',
    title: 'Territory Hierarchy & Lifecycle',
    contractVersion: P10_TERRITORY_CONTRACT_VERSION,
    contractFile: 'src/shared/territoryHierarchyContracts.ts',
    validatorFile: 'src/shared/territoryHierarchyValidators.ts',
    testFile: 'tests/territoryHierarchyContracts.test.ts',
    maturity: 'PURE LOGIC VERIFIED',
    operationalStatus: 'OPERATIONAL IMPLEMENTATION NOT ESTABLISHED',
    isPersisted: false,
    hasHttpApi: false,
    hasUi: false,
  }),
  Object.freeze({
    packageCode: 'P10.03',
    title: 'Geospatial Boundaries & Topology',
    contractVersion: P10_GEO_CONTRACT_VERSION,
    contractFile: 'src/shared/territoryGeospatialContracts.ts',
    validatorFile: 'src/shared/territoryGeospatialValidators.ts',
    testFile: 'tests/territoryGeospatialContracts.test.ts',
    maturity: 'PURE LOGIC VERIFIED',
    operationalStatus: 'OPERATIONAL IMPLEMENTATION NOT ESTABLISHED',
    isPersisted: false,
    hasHttpApi: false,
    hasUi: false,
  }),
  Object.freeze({
    packageCode: 'P10.04',
    title: 'Customer Geography & Location Quality',
    contractVersion: P10_CUSTOMER_GEO_CONTRACT_VERSION,
    contractFile: 'src/shared/customerGeographyContracts.ts',
    validatorFile: 'src/shared/customerGeographyValidators.ts',
    testFile: 'tests/customerGeographyContracts.test.ts',
    maturity: 'PURE LOGIC VERIFIED',
    operationalStatus: 'OPERATIONAL IMPLEMENTATION NOT ESTABLISHED',
    isPersisted: false,
    hasHttpApi: false,
    hasUi: false,
  }),
  Object.freeze({
    packageCode: 'P10.05',
    title: 'Effective-Dated Territory Assignments',
    contractVersion: P10_ASSIGNMENT_CONTRACT_VERSION,
    contractFile: 'src/shared/territoryAssignmentContracts.ts',
    validatorFile: 'src/shared/territoryAssignmentValidators.ts',
    testFile: 'tests/territoryAssignmentContracts.test.ts',
    maturity: 'PURE LOGIC VERIFIED',
    operationalStatus: 'OPERATIONAL IMPLEMENTATION NOT ESTABLISHED',
    isPersisted: false,
    hasHttpApi: false,
    hasUi: false,
  }),
  Object.freeze({
    packageCode: 'P10.06',
    title: 'Assignment Conflict Detection & History',
    contractVersion: P10_CONFLICT_CONTRACT_VERSION,
    contractFile: 'src/shared/assignmentConflictContracts.ts',
    validatorFile: 'src/shared/assignmentConflictValidators.ts',
    testFile: 'tests/assignmentConflictContracts.test.ts',
    maturity: 'PURE LOGIC VERIFIED',
    operationalStatus: 'OPERATIONAL IMPLEMENTATION NOT ESTABLISHED',
    isPersisted: false,
    hasHttpApi: false,
    hasUi: false,
  }),
  Object.freeze({
    packageCode: 'P10.07',
    title: 'Beat Definitions & Lifecycle',
    contractVersion: P10_BEAT_CONTRACT_VERSION,
    contractFile: 'src/shared/beatDefinitionContracts.ts',
    validatorFile: 'src/shared/beatDefinitionValidators.ts',
    testFile: 'tests/beatDefinitionContracts.test.ts',
    maturity: 'PURE LOGIC VERIFIED',
    operationalStatus: 'OPERATIONAL IMPLEMENTATION NOT ESTABLISHED',
    isPersisted: false,
    hasHttpApi: false,
    hasUi: false,
  }),
  Object.freeze({
    packageCode: 'P10.08',
    title: 'Beat Customer Membership & Sequencing',
    contractVersion: P10_BEAT_MEMBERSHIP_CONTRACT_VERSION,
    contractFile: 'src/shared/beatCustomerMembershipContracts.ts',
    validatorFile: 'src/shared/beatCustomerMembershipValidators.ts',
    testFile: 'tests/beatCustomerMembershipContracts.test.ts',
    maturity: 'PURE LOGIC VERIFIED',
    operationalStatus: 'OPERATIONAL IMPLEMENTATION NOT ESTABLISHED',
    isPersisted: false,
    hasHttpApi: false,
    hasUi: false,
  }),
  Object.freeze({
    packageCode: 'P10.09',
    title: 'Recurrence & Scheduling Engine',
    contractVersion: P10_RECURRENCE_CONTRACT_VERSION,
    contractFile: 'src/shared/beatRecurrenceContracts.ts',
    validatorFile: 'src/shared/beatRecurrenceValidators.ts',
    testFile: 'tests/beatRecurrenceContracts.test.ts',
    maturity: 'PURE LOGIC VERIFIED',
    operationalStatus: 'OPERATIONAL IMPLEMENTATION NOT ESTABLISHED',
    isPersisted: false,
    hasHttpApi: false,
    hasUi: false,
  }),
  Object.freeze({
    packageCode: 'P10.10',
    title: 'Workforce Capacity & Assignment',
    contractVersion: P10_WORKFORCE_CONTRACT_VERSION,
    contractFile: 'src/shared/workforceCapacityContracts.ts',
    validatorFile: 'src/shared/workforceCapacityValidators.ts',
    testFile: 'tests/workforceCapacityContracts.test.ts',
    maturity: 'PURE LOGIC VERIFIED',
    operationalStatus: 'OPERATIONAL IMPLEMENTATION NOT ESTABLISHED',
    isPersisted: false,
    hasHttpApi: false,
    hasUi: false,
  }),
  Object.freeze({
    packageCode: 'P10.11',
    title: 'Daily Beat Planning',
    contractVersion: P10_DAILY_PLAN_CONTRACT_VERSION,
    contractFile: 'src/shared/dailyBeatPlanContracts.ts',
    validatorFile: 'src/shared/dailyBeatPlanValidators.ts',
    testFile: 'tests/dailyBeatPlanContracts.test.ts',
    maturity: 'PURE LOGIC VERIFIED',
    operationalStatus: 'OPERATIONAL IMPLEMENTATION NOT ESTABLISHED',
    isPersisted: false,
    hasHttpApi: false,
    hasUi: false,
  }),
  Object.freeze({
    packageCode: 'P10.12',
    title: 'Published Plans & Controlled Amendments',
    contractVersion: P10_PUBLISHED_PLAN_CONTRACT_VERSION,
    contractFile: 'src/shared/publishedBeatPlanContracts.ts',
    validatorFile: 'src/shared/publishedBeatPlanValidators.ts',
    testFile: 'tests/publishedBeatPlanContracts.test.ts',
    maturity: 'PURE LOGIC VERIFIED',
    operationalStatus: 'OPERATIONAL IMPLEMENTATION NOT ESTABLISHED',
    isPersisted: false,
    hasHttpApi: false,
    hasUi: false,
  }),
  Object.freeze({
    packageCode: 'P10.13',
    title: 'Field Visit Lifecycle',
    contractVersion: P10_FIELD_VISIT_CONTRACT_VERSION,
    contractFile: 'src/shared/fieldVisitContracts.ts',
    validatorFile: 'src/shared/fieldVisitValidators.ts',
    testFile: 'tests/fieldVisitContracts.test.ts',
    maturity: 'PURE LOGIC VERIFIED',
    operationalStatus: 'OPERATIONAL IMPLEMENTATION NOT ESTABLISHED',
    isPersisted: false,
    hasHttpApi: false,
    hasUi: false,
  }),
  Object.freeze({
    packageCode: 'P10.14',
    title: 'GPS Evidence & Verification',
    contractVersion: P10_GPS_EVIDENCE_CONTRACT_VERSION,
    contractFile: 'src/shared/gpsEvidenceContracts.ts',
    validatorFile: 'src/shared/gpsEvidenceValidators.ts',
    testFile: 'tests/gpsEvidenceContracts.test.ts',
    maturity: 'PURE LOGIC VERIFIED',
    operationalStatus: 'OPERATIONAL IMPLEMENTATION NOT ESTABLISHED',
    isPersisted: false,
    hasHttpApi: false,
    hasUi: false,
  }),
  Object.freeze({
    packageCode: 'P10.15',
    title: 'Offline Event Synchronization',
    contractVersion: P10_OFFLINE_SYNC_CONTRACT_VERSION,
    contractFile: 'src/shared/offlineSyncContracts.ts',
    validatorFile: 'src/shared/offlineSyncValidators.ts',
    testFile: 'tests/offlineSyncContracts.test.ts',
    maturity: 'PURE LOGIC VERIFIED',
    operationalStatus: 'OPERATIONAL IMPLEMENTATION NOT ESTABLISHED',
    isPersisted: false,
    hasHttpApi: false,
    hasUi: false,
  }),
  Object.freeze({
    packageCode: 'P10.16',
    title: 'Route Intelligence & Provider Abstraction',
    contractVersion: P10_ROUTE_INTELLIGENCE_CONTRACT_VERSION,
    contractFile: 'src/shared/routeIntelligenceContracts.ts',
    validatorFile: 'src/shared/routeIntelligenceValidators.ts',
    testFile: 'tests/routeIntelligenceContracts.test.ts',
    maturity: 'PURE LOGIC VERIFIED',
    operationalStatus: 'OPERATIONAL IMPLEMENTATION NOT ESTABLISHED',
    isPersisted: false,
    hasHttpApi: false,
    hasUi: false,
  }),
  Object.freeze({
    packageCode: 'P10.17',
    title: 'Field Exceptions & Reconciliation',
    contractVersion: P10_FIELD_EXCEPTION_CONTRACT_VERSION,
    contractFile: 'src/shared/fieldExceptionContracts.ts',
    validatorFile: 'src/shared/fieldExceptionValidators.ts',
    testFile: 'tests/fieldExceptionContracts.test.ts',
    maturity: 'PURE LOGIC VERIFIED',
    operationalStatus: 'OPERATIONAL IMPLEMENTATION NOT ESTABLISHED',
    isPersisted: false,
    hasHttpApi: false,
    hasUi: false,
  }),
  Object.freeze({
    packageCode: 'P10.18',
    title: 'Cross-Domain Integration Contracts',
    contractVersion: P10_CROSS_DOMAIN_CONTRACT_VERSION,
    contractFile: 'src/shared/p10CrossDomainIntegrationContracts.ts',
    validatorFile: 'src/shared/p10CrossDomainIntegrationValidators.ts',
    testFile: 'tests/p10CrossDomainIntegrationContracts.test.ts',
    maturity: 'PURE LOGIC VERIFIED',
    operationalStatus: 'OPERATIONAL IMPLEMENTATION NOT ESTABLISHED',
    isPersisted: false,
    hasHttpApi: false,
    hasUi: false,
  }),
  Object.freeze({
    packageCode: 'P10.19',
    title: 'Sales Attribution & Cross-Domain Consistency',
    contractVersion: P10_SALES_ATTRIBUTION_CONTRACT_VERSION,
    contractFile: 'src/shared/salesAttributionContracts.ts',
    validatorFile: 'src/shared/salesAttributionValidators.ts',
    testFile: 'tests/salesAttributionContracts.test.ts',
    maturity: 'PURE LOGIC VERIFIED',
    operationalStatus: 'OPERATIONAL IMPLEMENTATION NOT ESTABLISHED',
    isPersisted: false,
    hasHttpApi: false,
    hasUi: false,
  }),
  Object.freeze({
    packageCode: 'P10.20',
    title: 'KPI Definitions & Territory Analytics',
    contractVersion: P10_TERRITORY_ANALYTICS_CONTRACT_VERSION,
    contractFile: 'src/shared/territoryAnalyticsContracts.ts',
    validatorFile: 'src/shared/territoryAnalyticsValidators.ts',
    testFile: 'tests/territoryAnalyticsContracts.test.ts',
    maturity: 'PURE LOGIC VERIFIED',
    operationalStatus: 'OPERATIONAL IMPLEMENTATION NOT ESTABLISHED',
    isPersisted: false,
    hasHttpApi: false,
    hasUi: false,
  }),
  Object.freeze({
    packageCode: 'P10.21',
    title: 'Territory Economics & Market Opportunity',
    contractVersion: P10_TERRITORY_ECONOMICS_CONTRACT_VERSION,
    contractFile: 'src/shared/territoryEconomicsContracts.ts',
    validatorFile: 'src/shared/territoryEconomicsValidators.ts',
    testFile: 'tests/territoryEconomicsContracts.test.ts',
    maturity: 'PURE LOGIC VERIFIED',
    operationalStatus: 'OPERATIONAL IMPLEMENTATION NOT ESTABLISHED',
    isPersisted: false,
    hasHttpApi: false,
    hasUi: false,
  }),
  Object.freeze({
    packageCode: 'P10.22',
    title: 'Security, Privacy & Operational Resilience',
    contractVersion: P10_TERRITORY_SECURITY_CONTRACT_VERSION,
    contractFile: 'src/shared/territorySecurityContracts.ts',
    validatorFile: 'src/shared/territorySecurityValidators.ts',
    testFile: 'tests/territorySecurityContracts.test.ts',
    maturity: 'PURE LOGIC VERIFIED',
    operationalStatus: 'OPERATIONAL IMPLEMENTATION NOT ESTABLISHED',
    isPersisted: false,
    hasHttpApi: false,
    hasUi: false,
  }),
  Object.freeze({
    packageCode: 'P10.23',
    title: 'Adversarial Testing & Final Acceptance',
    contractVersion: P10_TERRITORY_ACCEPTANCE_CONTRACT_VERSION,
    contractFile: 'src/shared/territoryAcceptanceContracts.ts',
    validatorFile: 'src/shared/territoryAcceptanceValidators.ts',
    testFile: 'tests/territoryAcceptanceContracts.test.ts',
    maturity: 'PURE LOGIC VERIFIED',
    operationalStatus: 'OPERATIONAL IMPLEMENTATION NOT ESTABLISHED',
    isPersisted: false,
    hasHttpApi: false,
    hasUi: false,
  }),
]);

// ---------------------------------------------------------------------------
// Acceptance Scenario & Final Run Contracts
// ---------------------------------------------------------------------------

export interface P10AcceptanceScenarioResult {
  readonly scenarioId: P10AcceptanceScenarioId;
  readonly invariantKey: P10AcceptanceInvariantKey | null;
  readonly packageRefs: readonly P10AcceptancePackageCode[];
  readonly title: string;
  readonly validInputSummary: string;
  readonly adversarialInputSummary: string;
  readonly expectedBehavior: string;
  readonly actualBehavior: string;
  readonly passed: boolean;
  readonly claimsOperationalIntegration: false;
}

export interface P10AcceptanceInvariantCheck {
  readonly invariantKey: P10AcceptanceInvariantKey;
  readonly satisfied: boolean;
  readonly details: string;
}

export interface P10AcceptanceVersionAuditResult {
  readonly compatible: boolean;
  readonly checkedCount: number;
  readonly mismatches: readonly string[];
}

export interface P10AcceptanceNonClaimsAuditResult {
  readonly consistent: boolean;
  readonly checkedCount: number;
  readonly findings: readonly string[];
}

export interface P10AcceptanceRunInput {
  readonly runId: P10AcceptanceRunId;
  readonly tenantId: TenantId;
  readonly evaluatedAtUtc: P10IsoUtcTimestamp;
  readonly actorId: ActorId;
  readonly actorKind: ActorKind;
  readonly trace: P10TraceContext;
  readonly scenarios: readonly P10AcceptanceScenarioResult[];
  readonly invariantFlags: Readonly<Record<P10AcceptanceInvariantKey, boolean>>;
  readonly observedVersions: Readonly<
    Record<Exclude<P10AcceptancePackageCode, 'P10.23'>, string>
  >;
  readonly inventory: readonly P10PackageInventoryEntry[];
  readonly claimsProductionReady: boolean;
  readonly claimsOperationalPersistence: boolean;
  readonly claimsCanonicalP11Ready: boolean;
  readonly claimsCryptographicIntegrity: boolean;
}

export interface P10AcceptanceRunRecord {
  readonly contractVersion: typeof P10_TERRITORY_ACCEPTANCE_CONTRACT_VERSION;
  readonly runId: P10AcceptanceRunId;
  readonly tenantId: TenantId;
  readonly evaluatedAtUtc: P10IsoUtcTimestamp;
  readonly actorId: ActorId;
  readonly actorKind: ActorKind;
  readonly trace: P10TraceContext;
  readonly verdict: P10AcceptanceVerdict;
  readonly scenarioCount: number;
  readonly passedScenarioCount: number;
  readonly failedScenarioCount: number;
  readonly invariantChecks: readonly P10AcceptanceInvariantCheck[];
  readonly versionAudit: P10AcceptanceVersionAuditResult;
  readonly nonClaimsAudit: P10AcceptanceNonClaimsAuditResult;
  readonly rejectionReasons: readonly string[];
  readonly acceptanceFingerprint: P10AcceptanceFingerprint;
  readonly isProductionReady: false;
  readonly hasOperationalPersistence: false;
  readonly hasPostgresOrPostgisOperationalReadiness: false;
  readonly hasCanonicalP11Integration: false;
  readonly isCryptographicallyVerified: false;
  readonly performsIo: false;
  readonly mutatesOperationalRecords: false;
}

// ---------------------------------------------------------------------------
// Error Codes & Result Envelope
// ---------------------------------------------------------------------------

export enum P10TerritoryAcceptanceErrorCode {
  MalformedInput = 'P10TA_MALFORMED_INPUT',
  HostileInput = 'P10TA_HOSTILE_INPUT',
  FoundationValidationFailed = 'P10TA_FOUNDATION_VALIDATION_FAILED',
  TenantMismatch = 'P10TA_TENANT_MISMATCH',
  AiActorForbidden = 'P10TA_AI_ACTOR_FORBIDDEN',
  InvalidContractVersion = 'P10TA_INVALID_CONTRACT_VERSION',
  InvalidIdentifier = 'P10TA_INVALID_IDENTIFIER',
  InvalidTimestamp = 'P10TA_INVALID_TIMESTAMP',
  InvalidInventory = 'P10TA_INVALID_INVENTORY',
  InvalidScenario = 'P10TA_INVALID_SCENARIO',
  InvalidFingerprint = 'P10TA_INVALID_FINGERPRINT',
  FingerprintMismatch = 'P10TA_FINGERPRINT_MISMATCH',
  FalseOperationalClaim = 'P10TA_FALSE_OPERATIONAL_CLAIM',
  NonClaimBreach = 'P10TA_NON_CLAIM_BREACH',
  LimitExceeded = 'P10TA_LIMIT_EXCEEDED',
}

export interface P10TerritoryAcceptanceError {
  readonly code: P10TerritoryAcceptanceErrorCode;
  readonly field: string;
  readonly message: string;
}

export type P10TerritoryAcceptanceResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly errors: readonly P10TerritoryAcceptanceError[] };
