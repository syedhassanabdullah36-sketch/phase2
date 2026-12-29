/**
 * P9.20 — Final Acceptance & Programme Closure Contracts.
 *
 * Pure, database-agnostic, isomorphic TypeScript contracts capturing the
 * evidence-based acceptance matrix, cross-module version alignment, protected
 * boundary assertions, operational blockers, and explicit closure conditions
 * across DISTROVA P9.01–P9.20.
 *
 * DIRECTLY IMPORTS & CROSS-CHECKS:
 * - P9.02–P9.18 via `P9_INTEGRATION_COMPATIBILITY_MATRIX` & real `*VERSION` exports
 * - P9.19 `VAN_SECURITY_ASSURANCE_VERSION` (`'p9.19.v1'`) & non-claims
 * - `DELIVERY_LOCK_SUB_TIER` (`'5.75'`) & `VAN_SALES_LOCK_SUB_TIER_PROPOSED` (`'5.85'`)
 * - `WAREHOUSE_AUTHORITY_MAP` (`WAREHOUSE_POSTING_DISABLED`)
 * - `AiAuthorityLevel`, `DomainId`
 *
 * STRICT NON-CLAIMS:
 * - Pure-contract verification != operational or production readiness.
 * - Passing unit/adversarial tests alone NEVER establishes production readiness.
 * - No independent external review has been performed in this workspace.
 * - Zero new business functionality, zero DB schemas/migrations, zero Phase 2 edits.
 * - Deep-import only; `src/shared/index.ts` is intentionally NOT modified.
 */

import { AiAuthorityLevel, DomainId } from './constants.ts';
import { CUSTOMER_VISIT_CONTRACT_VERSION } from './customerVisitContracts.ts';
import { DELIVERY_LOCK_SUB_TIER } from './deliveryContracts.ts';
import { PRE_TRIP_READINESS_CONTRACT_VERSION } from './preTripReadinessContracts.ts';
import { ROUTE_TERRITORY_CONTRACT_VERSION } from './routeTerritoryContracts.ts';
import { VAN_CASH_COLLECTION_VERSION } from './vanCashCollectionContracts.ts';
import { VAN_COMMERCIAL_INTEGRATION_VERSION } from './vanCommercialIntegrationContracts.ts';
import { VAN_CUSTOMER_RETURNS_VERSION } from './vanCustomerReturnsContracts.ts';
import { VAN_DELIVERY_CONFIRMATION_VERSION } from './vanDeliveryConfirmationContracts.ts';
import { VAN_EXPENSE_CONTRACT_VERSION } from './vanExpenseContracts.ts';
import { VAN_LOADING_CONTRACT_VERSION } from './vanLoadingContracts.ts';
import { VAN_MOBILE_SALES_CONTRACT_VERSION } from './vanMobileSalesContracts.ts';
import { VAN_OFFLINE_SYNC_CONTRACT_VERSION } from './vanOfflineSyncContracts.ts';
import {
  VAN_SALES_CONTRACT_VERSION,
  VAN_SALES_LOCK_SUB_TIER_PROPOSED,
} from './vanSalesContracts.ts';
import {
  VAN_SALES_BI_CONTRACT_VERSION,
  VAN_SALES_BI_NON_CLAIMS,
} from './vanSalesIntelligenceContracts.ts';
import {
  P9_INTEGRATION_COMPATIBILITY_MATRIX,
  VAN_SECURITY_ASSURANCE_VERSION,
} from './vanSecurityAssuranceContracts.ts';
import { VAN_SETTLEMENT_RECON_CONTRACT_VERSION } from './vanSettlementReconciliationContracts.ts';
import { VAN_STOCK_RECON_CONTRACT_VERSION } from './vanStockReconciliationContracts.ts';
import { VEHICLE_FLEET_CONTRACT_VERSION } from './vehicleFleetContracts.ts';
import { VEHICLE_STOCK_CONTRACT_VERSION } from './vehicleStockContracts.ts';
import { WAREHOUSE_AUTHORITY_MAP } from './warehouseReliabilityContracts.ts';

export const VAN_SALES_ACCEPTANCE_VERSION = 'p9.20.v1' as const;

// ---------------------------------------------------------------------------
// Branded P9.20 Identifier
// ---------------------------------------------------------------------------

declare const vanAcceptanceRunIdBrand: unique symbol;
export type VanAcceptanceRunId = string & { readonly [vanAcceptanceRunIdBrand]: true };
export const asVanAcceptanceRunId = (v: string): VanAcceptanceRunId => v as VanAcceptanceRunId;

// ---------------------------------------------------------------------------
// Acceptance Classifications & Error Codes
// ---------------------------------------------------------------------------

export type P9AcceptanceClassification =
  | 'COMPLETE'
  | 'PARTIALLY_COMPLETE'
  | 'BLOCKED'
  | 'NOT_VERIFIED'
  | 'NOT_STARTED';

export const P9_ACCEPTANCE_CLASSIFICATIONS: readonly P9AcceptanceClassification[] = Object.freeze([
  'COMPLETE',
  'PARTIALLY_COMPLETE',
  'BLOCKED',
  'NOT_VERIFIED',
  'NOT_STARTED',
]);

export enum VanSalesAcceptanceErrorCode {
  HostileInput = 'VSA20_HOSTILE_INPUT',
  MalformedInput = 'VSA20_MALFORMED_INPUT',
  MissingPackageEntry = 'VSA20_MISSING_PACKAGE_ENTRY',
  DuplicatePackageEntry = 'VSA20_DUPLICATE_PACKAGE_ENTRY',
  VersionMismatch = 'VSA20_VERSION_MISMATCH',
  FalseOperationalReadiness = 'VSA20_FALSE_OPERATIONAL_READINESS',
  FalseProductionReadiness = 'VSA20_FALSE_PRODUCTION_READINESS',
  FalseIndependentReviewClaim = 'VSA20_FALSE_INDEPENDENT_REVIEW_CLAIM',
  ProtectedBoundaryViolation = 'VSA20_PROTECTED_BOUNDARY_VIOLATION',
  LockSubTierDrift = 'VSA20_LOCK_SUB_TIER_DRIFT',
  WarehousePostingEnabled = 'VSA20_WAREHOUSE_POSTING_ENABLED',
  AiAutonomousAuthorityForbidden = 'VSA20_AI_AUTONOMOUS_AUTHORITY_FORBIDDEN',
  BlockedCriterionMarkedComplete = 'VSA20_BLOCKED_CRITERION_MARKED_COMPLETE',
  TestCountMismatch = 'VSA20_TEST_COUNT_MISMATCH',
  NonClaimTampering = 'VSA20_NON_CLAIM_TAMPERING',
}

// ---------------------------------------------------------------------------
// Strict Programme Closure Non-Claims
// ---------------------------------------------------------------------------

export interface VanSalesAcceptanceNonClaims {
  readonly domainId: DomainId;
  readonly deliveryLockSubTier: typeof DELIVERY_LOCK_SUB_TIER;
  readonly proposedVanSalesLockSubTier: typeof VAN_SALES_LOCK_SUB_TIER_PROPOSED;
  readonly warehousePostingFlag: 'WAREHOUSE_POSTING_DISABLED';
  readonly soleStockAuthority: typeof WAREHOUSE_AUTHORITY_MAP.soleStockAuthority;
  readonly soleReservationAuthority: typeof WAREHOUSE_AUTHORITY_MAP.soleReservationAuthority;
  readonly soleSalesDemandAuthority: typeof WAREHOUSE_AUTHORITY_MAP.soleSalesDemandAuthority;
  readonly securityAssuranceVersion: typeof VAN_SECURITY_ASSURANCE_VERSION;
  readonly biAiAuthorityLevel: typeof VAN_SALES_BI_NON_CLAIMS.aiAuthorityLevel;
  readonly aiHasAutonomousPostingAuthority: false;
  readonly isProductionReady: false;
  readonly isOperationalAcceptanceGranted: false;
  readonly isIndependentReviewEstablished: false;
  readonly isPersisted: false;
  readonly enablesWarehousePosting: false;
  readonly modifiesPhase2Infrastructure: false;
  readonly modifiesDeliveryLockSubTier: false;
  readonly introducesDbSchemasOrMigrations: false;
  readonly startsFollowOnProgramme: false;
  readonly autoCommitsToGit: false;
}

export const VAN_SALES_ACCEPTANCE_NON_CLAIMS: VanSalesAcceptanceNonClaims = Object.freeze({
  domainId: DomainId.CoreDistribution,
  deliveryLockSubTier: DELIVERY_LOCK_SUB_TIER,
  proposedVanSalesLockSubTier: VAN_SALES_LOCK_SUB_TIER_PROPOSED,
  warehousePostingFlag: 'WAREHOUSE_POSTING_DISABLED' as const,
  soleStockAuthority: WAREHOUSE_AUTHORITY_MAP.soleStockAuthority,
  soleReservationAuthority: WAREHOUSE_AUTHORITY_MAP.soleReservationAuthority,
  soleSalesDemandAuthority: WAREHOUSE_AUTHORITY_MAP.soleSalesDemandAuthority,
  securityAssuranceVersion: VAN_SECURITY_ASSURANCE_VERSION,
  biAiAuthorityLevel: VAN_SALES_BI_NON_CLAIMS.aiAuthorityLevel,
  aiHasAutonomousPostingAuthority: false as const,
  isProductionReady: false as const,
  isOperationalAcceptanceGranted: false as const,
  isIndependentReviewEstablished: false as const,
  isPersisted: false as const,
  enablesWarehousePosting: false as const,
  modifiesPhase2Infrastructure: false as const,
  modifiesDeliveryLockSubTier: false as const,
  introducesDbSchemasOrMigrations: false as const,
  startsFollowOnProgramme: false as const,
  autoCommitsToGit: false as const,
});

// ---------------------------------------------------------------------------
// Package-by-Package Acceptance Matrix (P9.01–P9.20)
// ---------------------------------------------------------------------------

export interface P9PackageAcceptanceEntry {
  readonly packageCode: string;
  readonly title: string;
  readonly reportFile: string;
  readonly contractVersion: string;
  readonly expectedVersion: string;
  readonly deliverableKind: 'specification' | 'pure_contract_layer' | 'security_assurance' | 'programme_closure';
  readonly pureLayerClassification: P9AcceptanceClassification;
  readonly operationalClassification: P9AcceptanceClassification;
  readonly independentReviewStatus: P9AcceptanceClassification;
  readonly aiAuthorityLevel: AiAuthorityLevel;
  readonly verifiedTestCount: number | null;
  readonly openBlockers: readonly string[];
}

export const P9_EXPECTED_PACKAGE_CODES: readonly string[] = Object.freeze([
  'P9.01', 'P9.02', 'P9.03', 'P9.04', 'P9.05',
  'P9.06', 'P9.07', 'P9.08', 'P9.09', 'P9.10',
  'P9.11', 'P9.12', 'P9.13', 'P9.14', 'P9.15',
  'P9.16', 'P9.17', 'P9.18', 'P9.19', 'P9.20',
]);

export const P9_PACKAGE_ACCEPTANCE_MATRIX: readonly P9PackageAcceptanceEntry[] = Object.freeze([
  Object.freeze({
    packageCode: 'P9.01',
    title: 'Van Sales Domain Foundation & Governance',
    reportFile: 'P9.01-EXECUTION-AND-EVIDENCE-REPORT.md',
    contractVersion: 'p9.01.v1',
    expectedVersion: 'p9.01.v1',
    deliverableKind: 'specification',
    pureLayerClassification: 'COMPLETE',
    operationalClassification: 'BLOCKED',
    independentReviewStatus: 'NOT_VERIFIED',
    aiAuthorityLevel: AiAuthorityLevel.None,
    verifiedTestCount: null,
    openBlockers: Object.freeze(['IR-01', 'RC-DB-01', 'NO_GIT_REPO', 'P9-OD-01..11']),
  }),
  Object.freeze({
    packageCode: 'P9.02',
    title: 'Van Sales Core Contracts & Validators',
    reportFile: 'P9.02-VAN-SALES-CONTRACTS-AND-VALIDATORS-REPORT.md',
    contractVersion: VAN_SALES_CONTRACT_VERSION,
    expectedVersion: 'p9.02.v1',
    deliverableKind: 'pure_contract_layer',
    pureLayerClassification: 'COMPLETE',
    operationalClassification: 'BLOCKED',
    independentReviewStatus: 'NOT_VERIFIED',
    aiAuthorityLevel: AiAuthorityLevel.None,
    verifiedTestCount: 23,
    openBlockers: Object.freeze(['IR-01', 'RC-DB-01', 'RC-IDEM-01', 'MW-GAP-10', 'NO_GIT_REPO']),
  }),
  Object.freeze({
    packageCode: 'P9.03',
    title: 'Vehicle Registry & Fleet Assignment',
    reportFile: 'P9.03-VEHICLE-REGISTRY-AND-FLEET-ASSIGNMENT-REPORT.md',
    contractVersion: VEHICLE_FLEET_CONTRACT_VERSION,
    expectedVersion: 'p9.03.v1',
    deliverableKind: 'pure_contract_layer',
    pureLayerClassification: 'COMPLETE',
    operationalClassification: 'BLOCKED',
    independentReviewStatus: 'NOT_VERIFIED',
    aiAuthorityLevel: AiAuthorityLevel.None,
    verifiedTestCount: 13,
    openBlockers: Object.freeze(['IR-01', 'RC-DB-01', 'MW-GAP-10', 'NO_EMPLOYEE_IDENTITY_AUTHORITY', 'P9-OD-02', 'P9-OD-03']),
  }),
  Object.freeze({
    packageCode: 'P9.04',
    title: 'Route & Territory Management',
    reportFile: 'P9.04-ROUTE-AND-TERRITORY-MANAGEMENT-REPORT.md',
    contractVersion: ROUTE_TERRITORY_CONTRACT_VERSION,
    expectedVersion: 'p9.04.v1',
    deliverableKind: 'pure_contract_layer',
    pureLayerClassification: 'COMPLETE',
    operationalClassification: 'BLOCKED',
    independentReviewStatus: 'NOT_VERIFIED',
    aiAuthorityLevel: AiAuthorityLevel.None,
    verifiedTestCount: 8,
    openBlockers: Object.freeze(['IR-01', 'RC-DB-01', 'NO_GIS_PROVIDER', 'MW-GAP-10', 'P9-OD-04']),
  }),
  Object.freeze({
    packageCode: 'P9.05',
    title: 'Customer Visit Management',
    reportFile: 'P9.05-CUSTOMER-VISIT-MANAGEMENT-REPORT.md',
    contractVersion: CUSTOMER_VISIT_CONTRACT_VERSION,
    expectedVersion: 'p9.05.v1',
    deliverableKind: 'pure_contract_layer',
    pureLayerClassification: 'COMPLETE',
    operationalClassification: 'BLOCKED',
    independentReviewStatus: 'NOT_VERIFIED',
    aiAuthorityLevel: AiAuthorityLevel.None,
    verifiedTestCount: 15,
    openBlockers: Object.freeze(['IR-01', 'RC-DB-01', 'NO_LIVE_TELEMETRY_STREAM', 'NO_DURABLE_OFFLINE_QUEUE', 'P9-OD-09', 'P9-OD-10']),
  }),
  Object.freeze({
    packageCode: 'P9.06',
    title: 'Warehouse-to-Van Loading',
    reportFile: 'P9.06-WAREHOUSE-TO-VAN-LOADING-REPORT.md',
    contractVersion: VAN_LOADING_CONTRACT_VERSION,
    expectedVersion: 'p9.06.v1',
    deliverableKind: 'pure_contract_layer',
    pureLayerClassification: 'COMPLETE',
    operationalClassification: 'BLOCKED',
    independentReviewStatus: 'NOT_VERIFIED',
    aiAuthorityLevel: AiAuthorityLevel.None,
    verifiedTestCount: 12,
    openBlockers: Object.freeze(['IR-01', 'RC-DB-01', 'WAREHOUSE_POSTING_DISABLED', 'P3_5_HIGH_01', 'P9-OD-03', 'P9-OD-07', 'P9-OD-11']),
  }),
  Object.freeze({
    packageCode: 'P9.07',
    title: 'Vehicle Stock & Batch Traceability',
    reportFile: 'P9.07-VEHICLE-STOCK-AND-BATCH-TRACEABILITY-REPORT.md',
    contractVersion: VEHICLE_STOCK_CONTRACT_VERSION,
    expectedVersion: 'p9.07.v1',
    deliverableKind: 'pure_contract_layer',
    pureLayerClassification: 'COMPLETE',
    operationalClassification: 'BLOCKED',
    independentReviewStatus: 'NOT_VERIFIED',
    aiAuthorityLevel: AiAuthorityLevel.None,
    verifiedTestCount: 8,
    openBlockers: Object.freeze(['IR-01', 'RC-DB-01', 'WAREHOUSE_POSTING_DISABLED', 'P3_5_HIGH_01', 'P9-OD-07', 'P9-OD-11']),
  }),
  Object.freeze({
    packageCode: 'P9.08',
    title: 'Pre-Trip Readiness & Dispatch Checks',
    reportFile: 'P9.08-PRE-TRIP-READINESS-REPORT.md',
    contractVersion: PRE_TRIP_READINESS_CONTRACT_VERSION,
    expectedVersion: 'p9.08.v1',
    deliverableKind: 'pure_contract_layer',
    pureLayerClassification: 'COMPLETE',
    operationalClassification: 'BLOCKED',
    independentReviewStatus: 'NOT_VERIFIED',
    aiAuthorityLevel: AiAuthorityLevel.None,
    verifiedTestCount: 10,
    openBlockers: Object.freeze(['IR-01', 'RC-DB-01', 'MW-GAP-10', 'NO_EMPLOYEE_IDENTITY_AUTHORITY', 'P9-OD-01..11']),
  }),
  Object.freeze({
    packageCode: 'P9.09',
    title: 'Mobile Van Sales',
    reportFile: 'P9.09-MOBILE-VAN-SALES-REPORT.md',
    contractVersion: VAN_MOBILE_SALES_CONTRACT_VERSION,
    expectedVersion: 'p9.09.v1',
    deliverableKind: 'pure_contract_layer',
    pureLayerClassification: 'COMPLETE',
    operationalClassification: 'BLOCKED',
    independentReviewStatus: 'NOT_VERIFIED',
    aiAuthorityLevel: AiAuthorityLevel.None,
    verifiedTestCount: 6,
    openBlockers: Object.freeze(['IR-01', 'RC-DB-01', 'RC-IDEM-01', 'MW-GAP-10', 'NO_DURABLE_OFFLINE_QUEUE']),
  }),
  Object.freeze({
    packageCode: 'P9.10',
    title: 'Pricing, Schemes & Credit Integration',
    reportFile: 'P9.10-PRICING-SCHEMES-AND-CREDIT-INTEGRATION-REPORT.md',
    contractVersion: VAN_COMMERCIAL_INTEGRATION_VERSION,
    expectedVersion: 'p9.10.v1',
    deliverableKind: 'pure_contract_layer',
    pureLayerClassification: 'COMPLETE',
    operationalClassification: 'BLOCKED',
    independentReviewStatus: 'NOT_VERIFIED',
    aiAuthorityLevel: AiAuthorityLevel.None,
    verifiedTestCount: 6,
    openBlockers: Object.freeze(['IR-01', 'RC-DB-01', 'NO_LIVE_P6_PRICING_ENGINE', 'NO_DURABLE_APPROVAL_STORE']),
  }),
  Object.freeze({
    packageCode: 'P9.11',
    title: 'Delivery Confirmation & Discrepancy Management',
    reportFile: 'P9.11-DELIVERY-CONFIRMATION-AND-DISCREPANCY-REPORT.md',
    contractVersion: VAN_DELIVERY_CONFIRMATION_VERSION,
    expectedVersion: 'p9.11.v1',
    deliverableKind: 'pure_contract_layer',
    pureLayerClassification: 'COMPLETE',
    operationalClassification: 'BLOCKED',
    independentReviewStatus: 'NOT_VERIFIED',
    aiAuthorityLevel: AiAuthorityLevel.None,
    verifiedTestCount: 12,
    openBlockers: Object.freeze(['IR-01', 'RC-DB-01', 'NO_OBJECT_STORAGE_FOR_POD', 'NO_PERSISTED_AUDIT_SINK']),
  }),
  Object.freeze({
    packageCode: 'P9.12',
    title: 'Cash Collection & Receipt Integration',
    reportFile: 'P9.12-CASH-COLLECTION-AND-RECEIPT-INTEGRATION-REPORT.md',
    contractVersion: VAN_CASH_COLLECTION_VERSION,
    expectedVersion: 'p9.12.v1',
    deliverableKind: 'pure_contract_layer',
    pureLayerClassification: 'COMPLETE',
    operationalClassification: 'BLOCKED',
    independentReviewStatus: 'NOT_VERIFIED',
    aiAuthorityLevel: AiAuthorityLevel.None,
    verifiedTestCount: 11,
    openBlockers: Object.freeze(['IR-01', 'RC-DB-01', 'NO_LIVE_P6_RECEIPT_SERVICE', 'NO_AR_KHATA_POSTING_SERVICE']),
  }),
  Object.freeze({
    packageCode: 'P9.13',
    title: 'Customer Returns & Reverse Logistics Integration',
    reportFile: 'P9.13-CUSTOMER-RETURNS-AND-REVERSE-LOGISTICS-REPORT.md',
    contractVersion: VAN_CUSTOMER_RETURNS_VERSION,
    expectedVersion: 'p9.13.v1',
    deliverableKind: 'pure_contract_layer',
    pureLayerClassification: 'COMPLETE',
    operationalClassification: 'BLOCKED',
    independentReviewStatus: 'NOT_VERIFIED',
    aiAuthorityLevel: AiAuthorityLevel.None,
    verifiedTestCount: 8,
    openBlockers: Object.freeze(['IR-01', 'RC-DB-01', 'WAREHOUSE_POSTING_DISABLED', 'P9-OD-05', 'P9-OD-07']),
  }),
  Object.freeze({
    packageCode: 'P9.14',
    title: 'Van Operational Expenses & Evidence',
    reportFile: 'P9.14-VAN-EXPENSES-AND-EVIDENCE-REPORT.md',
    contractVersion: VAN_EXPENSE_CONTRACT_VERSION,
    expectedVersion: 'p9.14.v1',
    deliverableKind: 'pure_contract_layer',
    pureLayerClassification: 'COMPLETE',
    operationalClassification: 'BLOCKED',
    independentReviewStatus: 'NOT_VERIFIED',
    aiAuthorityLevel: AiAuthorityLevel.None,
    verifiedTestCount: 7,
    openBlockers: Object.freeze(['IR-01', 'RC-DB-01', 'NO_DURABLE_APPROVAL_STORE', 'NO_GL_AP_LEDGER_SERVICE', 'P9-OD-06']),
  }),
  Object.freeze({
    packageCode: 'P9.15',
    title: 'Offline Persistence & Synchronization Contracts',
    reportFile: 'P9.15-OFFLINE-PERSISTENCE-AND-SYNCHRONIZATION-REPORT.md',
    contractVersion: VAN_OFFLINE_SYNC_CONTRACT_VERSION,
    expectedVersion: 'p9.15.v1',
    deliverableKind: 'pure_contract_layer',
    pureLayerClassification: 'COMPLETE',
    operationalClassification: 'BLOCKED',
    independentReviewStatus: 'NOT_VERIFIED',
    aiAuthorityLevel: AiAuthorityLevel.None,
    verifiedTestCount: 10,
    openBlockers: Object.freeze(['IR-01', 'RC-DB-01', 'RC-IDEM-01', 'MW-GAP-10', 'NO_DURABLE_OFFLINE_QUEUE']),
  }),
  Object.freeze({
    packageCode: 'P9.16',
    title: 'Van Stock Reconciliation',
    reportFile: 'P9.16-VAN-STOCK-RECONCILIATION-REPORT.md',
    contractVersion: VAN_STOCK_RECON_CONTRACT_VERSION,
    expectedVersion: 'p9.16.v1',
    deliverableKind: 'pure_contract_layer',
    pureLayerClassification: 'COMPLETE',
    operationalClassification: 'BLOCKED',
    independentReviewStatus: 'NOT_VERIFIED',
    aiAuthorityLevel: AiAuthorityLevel.None,
    verifiedTestCount: 7,
    openBlockers: Object.freeze(['IR-01', 'RC-DB-01', 'WAREHOUSE_POSTING_DISABLED', 'P9-OD-07']),
  }),
  Object.freeze({
    packageCode: 'P9.17',
    title: 'Cash, Expense & Settlement Reconciliation',
    reportFile: 'P9.17-CASH-EXPENSE-AND-SETTLEMENT-RECONCILIATION-REPORT.md',
    contractVersion: VAN_SETTLEMENT_RECON_CONTRACT_VERSION,
    expectedVersion: 'p9.17.v1',
    deliverableKind: 'pure_contract_layer',
    pureLayerClassification: 'COMPLETE',
    operationalClassification: 'BLOCKED',
    independentReviewStatus: 'NOT_VERIFIED',
    aiAuthorityLevel: AiAuthorityLevel.None,
    verifiedTestCount: 6,
    openBlockers: Object.freeze(['IR-01', 'RC-DB-01', 'NO_LIVE_P6_RECEIPT_SERVICE', 'NO_GL_AP_LEDGER_SERVICE', 'P8.19-F04']),
  }),
  Object.freeze({
    packageCode: 'P9.18',
    title: 'Van Sales BI, Performance & Intelligence',
    reportFile: 'P9.18-VAN-SALES-BI-PERFORMANCE-AND-INTELLIGENCE-REPORT.md',
    contractVersion: VAN_SALES_BI_CONTRACT_VERSION,
    expectedVersion: 'p9.18.v1',
    deliverableKind: 'pure_contract_layer',
    pureLayerClassification: 'COMPLETE',
    operationalClassification: 'BLOCKED',
    independentReviewStatus: 'NOT_VERIFIED',
    aiAuthorityLevel: AiAuthorityLevel.AdvisoryOnly,
    verifiedTestCount: 5,
    openBlockers: Object.freeze(['NO_ANALYTICS_DB_OR_ETL', 'NO_LIVE_TELEMETRY_STREAM', 'NO_EXTERNAL_AI_SERVICE']),
  }),
  Object.freeze({
    packageCode: 'P9.19',
    title: 'Van Sales Security, Adversarial & Integration Assurance',
    reportFile: 'P9.19-SECURITY-ADVERSARIAL-AND-INTEGRATION-ASSURANCE-REPORT.md',
    contractVersion: VAN_SECURITY_ASSURANCE_VERSION,
    expectedVersion: 'p9.19.v1',
    deliverableKind: 'security_assurance',
    pureLayerClassification: 'COMPLETE',
    operationalClassification: 'NOT_VERIFIED',
    independentReviewStatus: 'NOT_VERIFIED',
    aiAuthorityLevel: AiAuthorityLevel.None,
    verifiedTestCount: 6,
    openBlockers: Object.freeze(['RC-DB-01', 'RC-IDEM-01', 'MW-GAP-10', 'NO_INDEPENDENT_EXTERNAL_AUDIT']),
  }),
  Object.freeze({
    packageCode: 'P9.20',
    title: 'Final Acceptance & Programme Closure',
    reportFile: 'P9.20-FINAL-ACCEPTANCE-AND-PROGRAMME-CLOSURE-REPORT.md',
    contractVersion: VAN_SALES_ACCEPTANCE_VERSION,
    expectedVersion: 'p9.20.v1',
    deliverableKind: 'programme_closure',
    pureLayerClassification: 'COMPLETE',
    operationalClassification: 'BLOCKED',
    independentReviewStatus: 'NOT_VERIFIED',
    aiAuthorityLevel: AiAuthorityLevel.None,
    verifiedTestCount: null,
    openBlockers: Object.freeze(['IR-01', 'RC-DB-01', 'WAREHOUSE_POSTING_DISABLED', 'NO_GIT_REPO', 'NO_INDEPENDENT_EXTERNAL_AUDIT']),
  }),
]);

// ---------------------------------------------------------------------------
// Acceptance Criteria, Operational Blockers & Closure Conditions
// ---------------------------------------------------------------------------

export interface P9AcceptanceCriterion {
  readonly criterionId: string;
  readonly domain: string;
  readonly description: string;
  readonly classification: P9AcceptanceClassification;
  readonly evidenceRef: string;
}

export const P9_ACCEPTANCE_CRITERIA_LEDGER: readonly P9AcceptanceCriterion[] = Object.freeze([
  Object.freeze({
    criterionId: 'P9-AC-01',
    domain: 'specification',
    description: 'P9.01 domain charter, 15 bounded contexts, 14 lifecycles, and 12 invariants documented.',
    classification: 'COMPLETE',
    evidenceRef: 'P9.01-EXECUTION-AND-EVIDENCE-REPORT.md',
  }),
  Object.freeze({
    criterionId: 'P9-AC-02',
    domain: 'contract_alignment',
    description: 'All 17 P9.02–P9.18 pure-contract modules export matching version constants verified by P9.19 & P9.20.',
    classification: 'COMPLETE',
    evidenceRef: 'P9_INTEGRATION_COMPATIBILITY_MATRIX',
  }),
  Object.freeze({
    criterionId: 'P9-AC-03',
    domain: 'security_adversarial_pure',
    description: 'P9.19 fail-closed threat, tenant, SoD, replay, escalation, and purity checks pass at pure-contract level.',
    classification: 'COMPLETE',
    evidenceRef: 'tests/vanSecurityAssuranceContracts.test.ts',
  }),
  Object.freeze({
    criterionId: 'P9-AC-04',
    domain: 'protected_boundaries',
    description: 'DELIVERY_LOCK_SUB_TIER remains 5.75, server/db/unitOfWork.ts has no 5.85 edit, WAREHOUSE_POSTING_DISABLED intact, barrel untouched.',
    classification: 'COMPLETE',
    evidenceRef: 'src/shared/deliveryContracts.ts & server/db/unitOfWork.ts',
  }),
  Object.freeze({
    criterionId: 'P9-AC-05',
    domain: 'ai_governance',
    description: 'Transactional P9 modules remain AiAuthorityLevel.None; P9.18 remains strictly AiAuthorityLevel.AdvisoryOnly with zero autonomous posting.',
    classification: 'COMPLETE',
    evidenceRef: 'src/shared/vanSalesIntelligenceContracts.ts & src/shared/vanSecurityAssuranceContracts.ts',
  }),
  Object.freeze({
    criterionId: 'P9-AC-06',
    domain: 'live_persistence_and_tx',
    description: 'Authoritative PostgreSQL schema, migrations, FORCE RLS, and transactional Unit of Work integration.',
    classification: 'BLOCKED',
    evidenceRef: 'IR-01 / RC-DB-01 (server/db/unitOfWork.ts realPostgresVerified: false)',
  }),
  Object.freeze({
    criterionId: 'P9-AC-07',
    domain: 'live_auth_idempotency_audit',
    description: 'Live server auth/principal resolver, durable cross-process idempotency store, and append-only audit sink.',
    classification: 'BLOCKED',
    evidenceRef: 'MW-GAP-10 / RC-IDEM-01 / NO_PERSISTED_AUDIT_SINK',
  }),
  Object.freeze({
    criterionId: 'P9-AC-08',
    domain: 'live_financial_and_stock_posting',
    description: 'Live P6 PaymentReceipt/AR/Khata/GL/AP services and enabled warehouse stock posting.',
    classification: 'BLOCKED',
    evidenceRef: 'WAREHOUSE_POSTING_DISABLED / NO_LIVE_P6_RECEIPT_SERVICE / NO_GL_AP_LEDGER_SERVICE',
  }),
  Object.freeze({
    criterionId: 'P9-AC-09',
    domain: 'code_formatting_check',
    description: 'Automated formatter check configured in package.json.',
    classification: 'NOT_VERIFIED',
    evidenceRef: 'No formatter script/tool (Prettier/Biome/ESLint) present in package.json.',
  }),
  Object.freeze({
    criterionId: 'P9-AC-10',
    domain: 'independent_external_review',
    description: 'External independent review and git-backed diff provenance.',
    classification: 'NOT_VERIFIED',
    evidenceRef: 'NO_GIT_REPO; same-session workspace verification only.',
  }),
]);

export const P9_KNOWN_OPERATIONAL_BLOCKERS: readonly string[] = Object.freeze([
  'IR-01',
  'RC-DB-01',
  'RC-IDEM-01',
  'MW-GAP-10',
  'P3_5_HIGH_01',
  'WAREHOUSE_POSTING_DISABLED',
  'NO_LIVE_P6_PRICING_ENGINE',
  'NO_LIVE_P6_RECEIPT_SERVICE',
  'NO_AR_KHATA_POSTING_SERVICE',
  'NO_GL_AP_LEDGER_SERVICE',
  'NO_EMPLOYEE_IDENTITY_AUTHORITY',
  'NO_GIS_PROVIDER',
  'NO_OBJECT_STORAGE_FOR_POD',
  'NO_DURABLE_OFFLINE_QUEUE',
  'NO_DURABLE_APPROVAL_STORE',
  'NO_PERSISTED_AUDIT_SINK',
  'NO_ANALYTICS_DB_OR_ETL',
  'NO_LIVE_TELEMETRY_STREAM',
  'NO_EXTERNAL_AI_SERVICE',
  'P8.19-F04',
  'NO_GIT_REPO',
  'NO_INDEPENDENT_EXTERNAL_AUDIT',
]);

export const P9_MINOR_CONSISTENCY_OBSERVATIONS: readonly string[] = Object.freeze([
  'P9.03 (vehicleFleetContracts.ts) enforces enablesWarehousePosting: false and AiAuthorityLevel.None, though it omits the literal string WAREHOUSE_POSTING_DISABLED used in P9.02 and P9.04–P9.19.',
  'P9.02 (vanSalesContracts.ts) uses AiAuthorityLevel.None at the core boundary and AiAuthorityLevel.AdvisoryOnly solely on the analytics snapshot reference sub-type (line 982).',
  'package.json has no automated formatter script (Prettier/Biome/ESLint); lint maps to tsc --noEmit.',
  'Historical scripts.test in package.json omits P9 tests; dynamic discovery via scripts/run-all-tests.mjs covers all tests/*.test.ts files.',
]);

export const P9_CLOSURE_CONDITIONS: readonly string[] = Object.freeze([
  '1. Ratify all open owner policy decisions: P9-OD-01..11, P8-OD-01..04, P7-OD-01..03, P6-OD-01/06..10, P5-OD-01..13, and P3/P4 OD-01..10.',
  '2. Unblock IR-01 / RC-DB-01: provision authoritative PostgreSQL driver, schemas, migrations, and FORCE RLS with verified realPostgresVerified evidence.',
  '3. Approve and implement Unit of Work lock-tier integration (5.85 remains proposed only) and resolve P3_5_HIGH_01 before any stock-posting integration.',
  '4. Implement live auth/principal resolution (MW-GAP-10), durable cross-process idempotency (RC-IDEM-01), durable approval store, and append-only audit sink.',
  '5. Implement authoritative P6 pricing, PaymentReceipt, AR/Khata, GL/AP services, P5 canonical EmployeeId directory, object storage for POD/receipts, durable offline queue, and resolve P8.19-F04 sign adapter.',
  '6. Lift WAREHOUSE_POSTING_DISABLED only via explicit owner sign-off after live transactional tests pass.',
  '7. Initialize Git provenance (resolve NO_GIT_REPO) and complete an external independent security & integration review.',
]);

export interface VanAcceptancePromotionRequest {
  readonly packageCode: string;
  readonly requestedOperationalClassification: P9AcceptanceClassification;
  readonly requestedProductionReady: boolean;
  readonly requestedIndependentReviewEstablished: boolean;
  readonly requestedAiAutonomousPosting: boolean;
  readonly openBlockerCount: number;
}

export interface P9ProgrammeClosureSummary {
  readonly contractVersion: typeof VAN_SALES_ACCEPTANCE_VERSION;
  readonly runId: VanAcceptanceRunId;
  readonly totalPackages: number;
  readonly integratedPureContractModules: number;
  readonly pureLayerCompleteCount: number;
  readonly operationalBlockedCount: number;
  readonly operationalNotVerifiedCount: number;
  readonly totalP9PureTestsVerified: number;
  readonly deliveryLockSubTierPreserved: boolean;
  readonly warehousePostingDisabledPreserved: boolean;
  readonly pureLayerClassification: P9AcceptanceClassification;
  readonly operationalReadinessClassification: P9AcceptanceClassification;
  readonly finalProgrammeClassification: P9AcceptanceClassification;
  readonly isProductionReady: false;
  readonly isIndependentReviewEstablished: false;
  readonly aiHasAutonomousPostingAuthority: false;
  readonly authorityNonClaims: VanSalesAcceptanceNonClaims;
}

export { P9_INTEGRATION_COMPATIBILITY_MATRIX };
