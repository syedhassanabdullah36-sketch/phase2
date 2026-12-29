/**
 * P9.19 — Van Sales Security, Adversarial & Integration Assurance Contracts.
 *
 * Pure, DB-agnostic, isomorphic TypeScript contracts providing machine-checkable
 * cross-module compatibility, authority-boundary ownership, threat classification,
 * and fail-closed assurance evaluation across P9.02–P9.18.
 *
 * DIRECTLY IMPORTS & VERIFIES REAL P9.02–P9.18 CONTRACT VERSIONS:
 * - P9.02 `VAN_SALES_CONTRACT_VERSION` (`'p9.02.v1'`)
 * - P9.03 `VEHICLE_FLEET_CONTRACT_VERSION` (`'p9.03.v1'`)
 * - P9.04 `ROUTE_TERRITORY_CONTRACT_VERSION` (`'p9.04.v1'`)
 * - P9.05 `CUSTOMER_VISIT_CONTRACT_VERSION` (`'p9.05.v1'`)
 * - P9.06 `VAN_LOADING_CONTRACT_VERSION` (`'p9.06.v1'`)
 * - P9.07 `VEHICLE_STOCK_CONTRACT_VERSION` (`'p9.07.v1'`)
 * - P9.08 `PRE_TRIP_READINESS_CONTRACT_VERSION` (`'p9.08.v1'`)
 * - P9.09 `VAN_MOBILE_SALES_CONTRACT_VERSION` (`'p9.09.v1'`)
 * - P9.10 `VAN_COMMERCIAL_INTEGRATION_VERSION` (`'p9.10.v1'`)
 * - P9.11 `VAN_DELIVERY_CONFIRMATION_VERSION` (`'p9.11.v1'`)
 * - P9.12 `VAN_CASH_COLLECTION_VERSION` (`'p9.12.v1'`)
 * - P9.13 `VAN_CUSTOMER_RETURNS_VERSION` (`'p9.13.v1'`)
 * - P9.14 `VAN_EXPENSE_CONTRACT_VERSION` (`'p9.14.v1'`)
 * - P9.15 `VAN_OFFLINE_SYNC_CONTRACT_VERSION` (`'p9.15.v1'`)
 * - P9.16 `VAN_STOCK_RECON_CONTRACT_VERSION` (`'p9.16.v1'`)
 * - P9.17 `VAN_SETTLEMENT_RECON_CONTRACT_VERSION` (`'p9.17.v1'`)
 * - P9.18 `VAN_SALES_BI_CONTRACT_VERSION` (`'p9.18.v1'`)
 *
 * STRICT NON-CLAIMS:
 * - Pure contract assurance != production security certification or live testing.
 * - `operationalCompatibility` is strictly `'not_verified_infra_absent'` while
 *   DB, durable idempotency, auth resolver, queue, and ledger services are absent.
 * - Preserves `DELIVERY_LOCK_SUB_TIER = '5.75'`, `WAREHOUSE_POSTING_DISABLED`,
 *   existing Unit of Work lock order, and `NO_AI` governance.
 * - Deep-import only; `src/shared/index.ts` is intentionally NOT modified.
 */

import { AiAuthorityLevel, DomainId } from './constants.ts';
import { CUSTOMER_VISIT_CONTRACT_VERSION } from './customerVisitContracts.ts';
import { DELIVERY_LOCK_SUB_TIER } from './deliveryContracts.ts';
import { PRE_TRIP_READINESS_CONTRACT_VERSION } from './preTripReadinessContracts.ts';
import { ROUTE_TERRITORY_CONTRACT_VERSION } from './routeTerritoryContracts.ts';
import type { ActorId, ActorKind, TenantId } from './security.ts';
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
import { VAN_SALES_BI_CONTRACT_VERSION } from './vanSalesIntelligenceContracts.ts';
import { VAN_SETTLEMENT_RECON_CONTRACT_VERSION } from './vanSettlementReconciliationContracts.ts';
import { VAN_STOCK_RECON_CONTRACT_VERSION } from './vanStockReconciliationContracts.ts';
import { VEHICLE_FLEET_CONTRACT_VERSION } from './vehicleFleetContracts.ts';
import { VEHICLE_STOCK_CONTRACT_VERSION } from './vehicleStockContracts.ts';
import { WAREHOUSE_AUTHORITY_MAP } from './warehouseReliabilityContracts.ts';

export const VAN_SECURITY_ASSURANCE_VERSION = 'p9.19.v1' as const;

// ---------------------------------------------------------------------------
// Branded P9.19 Identifiers
// ---------------------------------------------------------------------------

declare const vanAssuranceRunIdBrand: unique symbol;
declare const vanAssuranceFindingIdBrand: unique symbol;

export type VanAssuranceRunId = string & { readonly [vanAssuranceRunIdBrand]: true };
export type VanAssuranceFindingId = string & { readonly [vanAssuranceFindingIdBrand]: true };

export const asVanAssuranceRunId = (v: string): VanAssuranceRunId => v as VanAssuranceRunId;
export const asVanAssuranceFindingId = (v: string): VanAssuranceFindingId =>
  v as VanAssuranceFindingId;

// ---------------------------------------------------------------------------
// Strict Non-Claims
// ---------------------------------------------------------------------------

export interface VanSecurityAssuranceNonClaims {
  readonly domainId: DomainId;
  readonly aiAuthorityLevel: AiAuthorityLevel;
  readonly deliveryLockSubTier: typeof DELIVERY_LOCK_SUB_TIER;
  readonly proposedVanSalesLockSubTier: typeof VAN_SALES_LOCK_SUB_TIER_PROPOSED;
  readonly warehousePostingFlag: 'WAREHOUSE_POSTING_DISABLED';
  readonly soleStockAuthority: typeof WAREHOUSE_AUTHORITY_MAP.soleStockAuthority;
  readonly soleReservationAuthority: typeof WAREHOUSE_AUTHORITY_MAP.soleReservationAuthority;
  readonly soleSalesDemandAuthority: typeof WAREHOUSE_AUTHORITY_MAP.soleSalesDemandAuthority;
  readonly isProductionSecurityCertification: false;
  readonly isLiveIntegrationVerified: false;
  readonly isOperationalCompatibilityVerified: false;
  readonly isPenetrationTestPerformed: false;
  readonly grantsPostingAuthority: false;
  readonly grantsFinancialAuthority: false;
  readonly grantsApprovalAuthority: false;
  readonly enablesWarehousePosting: false;
  readonly isPersisted: false;
}

export const VAN_SECURITY_ASSURANCE_NON_CLAIMS: VanSecurityAssuranceNonClaims = Object.freeze({
  domainId: DomainId.CoreDistribution,
  aiAuthorityLevel: AiAuthorityLevel.None,
  deliveryLockSubTier: DELIVERY_LOCK_SUB_TIER,
  proposedVanSalesLockSubTier: VAN_SALES_LOCK_SUB_TIER_PROPOSED,
  warehousePostingFlag: 'WAREHOUSE_POSTING_DISABLED' as const,
  soleStockAuthority: WAREHOUSE_AUTHORITY_MAP.soleStockAuthority,
  soleReservationAuthority: WAREHOUSE_AUTHORITY_MAP.soleReservationAuthority,
  soleSalesDemandAuthority: WAREHOUSE_AUTHORITY_MAP.soleSalesDemandAuthority,
  isProductionSecurityCertification: false as const,
  isLiveIntegrationVerified: false as const,
  isOperationalCompatibilityVerified: false as const,
  isPenetrationTestPerformed: false as const,
  grantsPostingAuthority: false as const,
  grantsFinancialAuthority: false as const,
  grantsApprovalAuthority: false as const,
  enablesWarehousePosting: false as const,
  isPersisted: false as const,
});

// ---------------------------------------------------------------------------
// Threat Categories, Error Codes & Compatibility Types
// ---------------------------------------------------------------------------

export type VanAssuranceThreatCategory =
  | 'tenant_isolation'
  | 'identity_and_authorization'
  | 'idempotency_and_replay'
  | 'financial_integrity'
  | 'inventory_integrity'
  | 'evidence_integrity'
  | 'ai_and_bi_safety'
  | 'cross_module_compatibility'
  | 'authority_boundary';

export type VanCompatibilityStatus =
  | 'verified_pure_contract'
  | 'not_verified_infra_absent'
  | 'blocked_by_owner_decision';

export enum VanSecurityAssuranceErrorCode {
  HostileInput = 'VSA_HOSTILE_INPUT',
  MalformedInput = 'VSA_MALFORMED_INPUT',
  NonClaimBoundaryBreach = 'VSA_NON_CLAIM_BOUNDARY_BREACH',
  CrossTenantReference = 'VSA_CROSS_TENANT_REFERENCE',
  TenantSubstitution = 'VSA_TENANT_SUBSTITUTION',
  UnverifiedTenantSource = 'VSA_UNVERIFIED_TENANT_SOURCE',
  MissingActorIdentity = 'VSA_MISSING_ACTOR_IDENTITY',
  AiActorForbidden = 'VSA_AI_ACTOR_FORBIDDEN',
  StaleOrRevokedAuthz = 'VSA_STALE_OR_REVOKED_AUTHZ',
  SelfApprovalSodViolation = 'VSA_SELF_APPROVAL_SOD_VIOLATION',
  UnauthorizedRole = 'VSA_UNAUTHORIZED_ROLE',
  UnverifiedEmployeeIdAssumption = 'VSA_UNVERIFIED_EMPLOYEE_ID_ASSUMPTION',
  DuplicateOperationId = 'VSA_DUPLICATE_OPERATION_ID',
  MutatedReplayPayload = 'VSA_MUTATED_REPLAY_PAYLOAD',
  ConcurrentReplayConflict = 'VSA_CONCURRENT_REPLAY_CONFLICT',
  UncertainCommitAsSuccess = 'VSA_UNCERTAIN_COMMIT_AS_SUCCESS',
  DuplicateAcknowledgement = 'VSA_DUPLICATE_ACKNOWLEDGEMENT',
  SupersededOrExpiredReplay = 'VSA_SUPERSEDED_OR_EXPIRED_REPLAY',
  VersionIncompatibility = 'VSA_VERSION_INCOMPATIBILITY',
  InvalidLifecycleChronology = 'VSA_INVALID_LIFECYCLE_CHRONOLOGY',
  MissingEvidence = 'VSA_MISSING_EVIDENCE',
  ConflictingEvidenceVersion = 'VSA_CONFLICTING_EVIDENCE_VERSION',
  EvidenceLevelEscalation = 'VSA_EVIDENCE_LEVEL_ESCALATION',
  UnitOrCurrencyMismatch = 'VSA_UNIT_OR_CURRENCY_MISMATCH',
  BatchMismatch = 'VSA_BATCH_MISMATCH',
  NullCoercedToZero = 'VSA_NULL_COERCED_TO_ZERO',
  UnsafeMonetaryValue = 'VSA_UNSAFE_MONETARY_VALUE',
  UnauthorizedPostingEscalation = 'VSA_UNAUTHORIZED_POSTING_ESCALATION',
  UnverifiedReturnAsStock = 'VSA_UNVERIFIED_RETURN_AS_STOCK',
  UnverifiedCollectionAsReceipt = 'VSA_UNVERIFIED_COLLECTION_AS_RECEIPT',
  UnverifiedExpenseAsApproved = 'VSA_UNVERIFIED_EXPENSE_AS_APPROVED',
  ReadinessAsSettlement = 'VSA_READINESS_AS_SETTLEMENT',
  AiInsightAsAuthorization = 'VSA_AI_INSIGHT_AS_AUTHORIZATION',
  InvalidWorkforceRanking = 'VSA_INVALID_WORKFORCE_RANKING',
  FalseOperationalReadinessClaim = 'VSA_FALSE_OPERATIONAL_READINESS_CLAIM',
  WarehousePostingEnabledForbidden = 'VSA_WAREHOUSE_POSTING_ENABLED_FORBIDDEN',
  LockSubTierDrift = 'VSA_LOCK_SUB_TIER_DRIFT',
}

// ---------------------------------------------------------------------------
// Authority Ownership Registry
// ---------------------------------------------------------------------------

export const P9_AUTHORITY_OWNERSHIP_REGISTRY = Object.freeze({
  stockMovements: 'P3.3_StockLedgerService',
  reservations: 'P3.5_ReservationLifecycleService',
  partyAndCustomerIdentity: 'P5_PartyCustomerIdentity',
  salesAndFinancials: 'P6_SalesAndFinancialAuthority',
  warehouseExecution: 'P7_WarehouseExecutionAuthority',
  deliveryAndReverseLogistics: 'P8_DeliveryAndReverseLogistics',
  vanSalesOrchestration: 'P9_VanSalesOrchestration',
} as const);

// ---------------------------------------------------------------------------
// Machine-Checkable Cross-Module Integration Matrix (P9.02–P9.18)
// ---------------------------------------------------------------------------

export interface P9ModuleCompatibilityEntry {
  readonly moduleCode: string;
  readonly contractFile: string;
  readonly expectedVersion: string;
  readonly actualExportedVersion: string;
  readonly upstreamDependencies: readonly string[];
  readonly authorityBoundary: string;
  readonly contractCompatibility: VanCompatibilityStatus;
  readonly behavioralCompatibility: VanCompatibilityStatus;
  readonly dataCompatibility: VanCompatibilityStatus;
  readonly operationalCompatibility: VanCompatibilityStatus;
  readonly openBlockers: readonly string[];
}

export const P9_INTEGRATION_COMPATIBILITY_MATRIX: readonly P9ModuleCompatibilityEntry[] =
  Object.freeze([
    Object.freeze({
      moduleCode: 'P9.02',
      contractFile: 'src/shared/vanSalesContracts.ts',
      expectedVersion: 'p9.02.v1',
      actualExportedVersion: VAN_SALES_CONTRACT_VERSION,
      upstreamDependencies: Object.freeze(['P3', 'P5', 'P6', 'P7', 'P8']),
      authorityBoundary: P9_AUTHORITY_OWNERSHIP_REGISTRY.vanSalesOrchestration,
      contractCompatibility: 'verified_pure_contract',
      behavioralCompatibility: 'verified_pure_contract',
      dataCompatibility: 'verified_pure_contract',
      operationalCompatibility: 'not_verified_infra_absent',
      openBlockers: Object.freeze(['RC-DB-01', 'RC-IDEM-01', 'MW-GAP-10']),
    }),
    Object.freeze({
      moduleCode: 'P9.03',
      contractFile: 'src/shared/vehicleFleetContracts.ts',
      expectedVersion: 'p9.03.v1',
      actualExportedVersion: VEHICLE_FLEET_CONTRACT_VERSION,
      upstreamDependencies: Object.freeze(['P3.7', 'P5', 'P9.02']),
      authorityBoundary: P9_AUTHORITY_OWNERSHIP_REGISTRY.vanSalesOrchestration,
      contractCompatibility: 'verified_pure_contract',
      behavioralCompatibility: 'verified_pure_contract',
      dataCompatibility: 'verified_pure_contract',
      operationalCompatibility: 'not_verified_infra_absent',
      openBlockers: Object.freeze(['RC-DB-01', 'NO_EMPLOYEE_IDENTITY_AUTHORITY']),
    }),
    Object.freeze({
      moduleCode: 'P9.04',
      contractFile: 'src/shared/routeTerritoryContracts.ts',
      expectedVersion: 'p9.04.v1',
      actualExportedVersion: ROUTE_TERRITORY_CONTRACT_VERSION,
      upstreamDependencies: Object.freeze(['P5', 'P8', 'P9.02']),
      authorityBoundary: P9_AUTHORITY_OWNERSHIP_REGISTRY.vanSalesOrchestration,
      contractCompatibility: 'verified_pure_contract',
      behavioralCompatibility: 'verified_pure_contract',
      dataCompatibility: 'verified_pure_contract',
      operationalCompatibility: 'not_verified_infra_absent',
      openBlockers: Object.freeze(['RC-DB-01', 'NO_GIS_PROVIDER']),
    }),
    Object.freeze({
      moduleCode: 'P9.05',
      contractFile: 'src/shared/customerVisitContracts.ts',
      expectedVersion: 'p9.05.v1',
      actualExportedVersion: CUSTOMER_VISIT_CONTRACT_VERSION,
      upstreamDependencies: Object.freeze(['P5', 'P9.02', 'P9.04']),
      authorityBoundary: P9_AUTHORITY_OWNERSHIP_REGISTRY.partyAndCustomerIdentity,
      contractCompatibility: 'verified_pure_contract',
      behavioralCompatibility: 'verified_pure_contract',
      dataCompatibility: 'verified_pure_contract',
      operationalCompatibility: 'not_verified_infra_absent',
      openBlockers: Object.freeze(['RC-DB-01', 'NO_LIVE_TELEMETRY_STREAM']),
    }),
    Object.freeze({
      moduleCode: 'P9.06',
      contractFile: 'src/shared/vanLoadingContracts.ts',
      expectedVersion: 'p9.06.v1',
      actualExportedVersion: VAN_LOADING_CONTRACT_VERSION,
      upstreamDependencies: Object.freeze(['P3.3', 'P7', 'P9.02', 'P9.03']),
      authorityBoundary: P9_AUTHORITY_OWNERSHIP_REGISTRY.warehouseExecution,
      contractCompatibility: 'verified_pure_contract',
      behavioralCompatibility: 'verified_pure_contract',
      dataCompatibility: 'verified_pure_contract',
      operationalCompatibility: 'not_verified_infra_absent',
      openBlockers: Object.freeze(['RC-DB-01', 'WAREHOUSE_POSTING_DISABLED']),
    }),
    Object.freeze({
      moduleCode: 'P9.07',
      contractFile: 'src/shared/vehicleStockContracts.ts',
      expectedVersion: 'p9.07.v1',
      actualExportedVersion: VEHICLE_STOCK_CONTRACT_VERSION,
      upstreamDependencies: Object.freeze(['P3.3', 'P3.5', 'P7', 'P9.06']),
      authorityBoundary: P9_AUTHORITY_OWNERSHIP_REGISTRY.stockMovements,
      contractCompatibility: 'verified_pure_contract',
      behavioralCompatibility: 'verified_pure_contract',
      dataCompatibility: 'verified_pure_contract',
      operationalCompatibility: 'not_verified_infra_absent',
      openBlockers: Object.freeze(['RC-DB-01', 'WAREHOUSE_POSTING_DISABLED']),
    }),
    Object.freeze({
      moduleCode: 'P9.08',
      contractFile: 'src/shared/preTripReadinessContracts.ts',
      expectedVersion: 'p9.08.v1',
      actualExportedVersion: PRE_TRIP_READINESS_CONTRACT_VERSION,
      upstreamDependencies: Object.freeze(['P9.03', 'P9.04', 'P9.06', 'P9.07']),
      authorityBoundary: P9_AUTHORITY_OWNERSHIP_REGISTRY.vanSalesOrchestration,
      contractCompatibility: 'verified_pure_contract',
      behavioralCompatibility: 'verified_pure_contract',
      dataCompatibility: 'verified_pure_contract',
      operationalCompatibility: 'not_verified_infra_absent',
      openBlockers: Object.freeze(['RC-DB-01', 'NO_EMPLOYEE_IDENTITY_AUTHORITY']),
    }),
    Object.freeze({
      moduleCode: 'P9.09',
      contractFile: 'src/shared/vanMobileSalesContracts.ts',
      expectedVersion: 'p9.09.v1',
      actualExportedVersion: VAN_MOBILE_SALES_CONTRACT_VERSION,
      upstreamDependencies: Object.freeze(['P5', 'P6', 'P9.05', 'P9.08']),
      authorityBoundary: P9_AUTHORITY_OWNERSHIP_REGISTRY.salesAndFinancials,
      contractCompatibility: 'verified_pure_contract',
      behavioralCompatibility: 'verified_pure_contract',
      dataCompatibility: 'verified_pure_contract',
      operationalCompatibility: 'not_verified_infra_absent',
      openBlockers: Object.freeze(['RC-DB-01', 'RC-IDEM-01', 'MW-GAP-10']),
    }),
    Object.freeze({
      moduleCode: 'P9.10',
      contractFile: 'src/shared/vanCommercialIntegrationContracts.ts',
      expectedVersion: 'p9.10.v1',
      actualExportedVersion: VAN_COMMERCIAL_INTEGRATION_VERSION,
      upstreamDependencies: Object.freeze(['P5', 'P6', 'P9.09']),
      authorityBoundary: P9_AUTHORITY_OWNERSHIP_REGISTRY.salesAndFinancials,
      contractCompatibility: 'verified_pure_contract',
      behavioralCompatibility: 'verified_pure_contract',
      dataCompatibility: 'verified_pure_contract',
      operationalCompatibility: 'not_verified_infra_absent',
      openBlockers: Object.freeze(['RC-DB-01', 'NO_LIVE_P6_PRICING_ENGINE']),
    }),
    Object.freeze({
      moduleCode: 'P9.11',
      contractFile: 'src/shared/vanDeliveryConfirmationContracts.ts',
      expectedVersion: 'p9.11.v1',
      actualExportedVersion: VAN_DELIVERY_CONFIRMATION_VERSION,
      upstreamDependencies: Object.freeze(['P8', 'P9.05', 'P9.09']),
      authorityBoundary: P9_AUTHORITY_OWNERSHIP_REGISTRY.deliveryAndReverseLogistics,
      contractCompatibility: 'verified_pure_contract',
      behavioralCompatibility: 'verified_pure_contract',
      dataCompatibility: 'verified_pure_contract',
      operationalCompatibility: 'not_verified_infra_absent',
      openBlockers: Object.freeze(['RC-DB-01', 'NO_OBJECT_STORAGE_FOR_POD']),
    }),
    Object.freeze({
      moduleCode: 'P9.12',
      contractFile: 'src/shared/vanCashCollectionContracts.ts',
      expectedVersion: 'p9.12.v1',
      actualExportedVersion: VAN_CASH_COLLECTION_VERSION,
      upstreamDependencies: Object.freeze(['P5', 'P6', 'P9.09', 'P9.11']),
      authorityBoundary: P9_AUTHORITY_OWNERSHIP_REGISTRY.salesAndFinancials,
      contractCompatibility: 'verified_pure_contract',
      behavioralCompatibility: 'verified_pure_contract',
      dataCompatibility: 'verified_pure_contract',
      operationalCompatibility: 'not_verified_infra_absent',
      openBlockers: Object.freeze(['RC-DB-01', 'NO_LIVE_P6_RECEIPT_SERVICE', 'NO_AR_KHATA_POSTING_SERVICE']),
    }),
    Object.freeze({
      moduleCode: 'P9.13',
      contractFile: 'src/shared/vanCustomerReturnsContracts.ts',
      expectedVersion: 'p9.13.v1',
      actualExportedVersion: VAN_CUSTOMER_RETURNS_VERSION,
      upstreamDependencies: Object.freeze(['P3', 'P6', 'P7', 'P8', 'P9.11']),
      authorityBoundary: P9_AUTHORITY_OWNERSHIP_REGISTRY.deliveryAndReverseLogistics,
      contractCompatibility: 'verified_pure_contract',
      behavioralCompatibility: 'verified_pure_contract',
      dataCompatibility: 'verified_pure_contract',
      operationalCompatibility: 'not_verified_infra_absent',
      openBlockers: Object.freeze(['RC-DB-01', 'WAREHOUSE_POSTING_DISABLED']),
    }),
    Object.freeze({
      moduleCode: 'P9.14',
      contractFile: 'src/shared/vanExpenseContracts.ts',
      expectedVersion: 'p9.14.v1',
      actualExportedVersion: VAN_EXPENSE_CONTRACT_VERSION,
      upstreamDependencies: Object.freeze(['P5', 'P6', 'P8', 'P9.02']),
      authorityBoundary: P9_AUTHORITY_OWNERSHIP_REGISTRY.salesAndFinancials,
      contractCompatibility: 'verified_pure_contract',
      behavioralCompatibility: 'verified_pure_contract',
      dataCompatibility: 'verified_pure_contract',
      operationalCompatibility: 'not_verified_infra_absent',
      openBlockers: Object.freeze(['RC-DB-01', 'NO_DURABLE_APPROVAL_STORE', 'NO_GL_AP_LEDGER_SERVICE']),
    }),
    Object.freeze({
      moduleCode: 'P9.15',
      contractFile: 'src/shared/vanOfflineSyncContracts.ts',
      expectedVersion: 'p9.15.v1',
      actualExportedVersion: VAN_OFFLINE_SYNC_CONTRACT_VERSION,
      upstreamDependencies: Object.freeze(['P0', 'P6.16', 'P7.16', 'P8.16', 'P9.02']),
      authorityBoundary: P9_AUTHORITY_OWNERSHIP_REGISTRY.vanSalesOrchestration,
      contractCompatibility: 'verified_pure_contract',
      behavioralCompatibility: 'verified_pure_contract',
      dataCompatibility: 'verified_pure_contract',
      operationalCompatibility: 'not_verified_infra_absent',
      openBlockers: Object.freeze(['RC-DB-01', 'RC-IDEM-01', 'MW-GAP-10', 'NO_DURABLE_OFFLINE_QUEUE']),
    }),
    Object.freeze({
      moduleCode: 'P9.16',
      contractFile: 'src/shared/vanStockReconciliationContracts.ts',
      expectedVersion: 'p9.16.v1',
      actualExportedVersion: VAN_STOCK_RECON_CONTRACT_VERSION,
      upstreamDependencies: Object.freeze(['P3.3', 'P3.5', 'P7', 'P9.06', 'P9.07', 'P9.11', 'P9.13']),
      authorityBoundary: P9_AUTHORITY_OWNERSHIP_REGISTRY.stockMovements,
      contractCompatibility: 'verified_pure_contract',
      behavioralCompatibility: 'verified_pure_contract',
      dataCompatibility: 'verified_pure_contract',
      operationalCompatibility: 'not_verified_infra_absent',
      openBlockers: Object.freeze(['RC-DB-01', 'WAREHOUSE_POSTING_DISABLED']),
    }),
    Object.freeze({
      moduleCode: 'P9.17',
      contractFile: 'src/shared/vanSettlementReconciliationContracts.ts',
      expectedVersion: 'p9.17.v1',
      actualExportedVersion: VAN_SETTLEMENT_RECON_CONTRACT_VERSION,
      upstreamDependencies: Object.freeze(['P5', 'P6', 'P9.12', 'P9.13', 'P9.14', 'P9.16']),
      authorityBoundary: P9_AUTHORITY_OWNERSHIP_REGISTRY.salesAndFinancials,
      contractCompatibility: 'verified_pure_contract',
      behavioralCompatibility: 'verified_pure_contract',
      dataCompatibility: 'verified_pure_contract',
      operationalCompatibility: 'not_verified_infra_absent',
      openBlockers: Object.freeze(['RC-DB-01', 'NO_LIVE_P6_RECEIPT_SERVICE', 'NO_GL_AP_LEDGER_SERVICE']),
    }),
    Object.freeze({
      moduleCode: 'P9.18',
      contractFile: 'src/shared/vanSalesIntelligenceContracts.ts',
      expectedVersion: 'p9.18.v1',
      actualExportedVersion: VAN_SALES_BI_CONTRACT_VERSION,
      upstreamDependencies: Object.freeze(['P3', 'P5', 'P6', 'P7', 'P8', 'P9.16', 'P9.17']),
      authorityBoundary: P9_AUTHORITY_OWNERSHIP_REGISTRY.vanSalesOrchestration,
      contractCompatibility: 'verified_pure_contract',
      behavioralCompatibility: 'verified_pure_contract',
      dataCompatibility: 'verified_pure_contract',
      operationalCompatibility: 'not_verified_infra_absent',
      openBlockers: Object.freeze(['NO_ANALYTICS_DB_OR_ETL', 'NO_LIVE_TELEMETRY_STREAM', 'NO_EXTERNAL_AI_SERVICE']),
    }),
  ]);

// ---------------------------------------------------------------------------
// Assurance Input & Result Contracts
// ---------------------------------------------------------------------------

export interface VanCrossModuleLinkCheckInput {
  readonly sourceModule: string;
  readonly targetModule: string;
  readonly sourceTenantId: TenantId;
  readonly targetTenantId: TenantId;
  readonly sourceContractVersion: string;
  readonly expectedSourceVersion: string;
  readonly sourceTimestampUtc: string;
  readonly targetTimestampUtc: string;
  readonly sourceEvidenceLevel: 'VERIFIED' | 'DECLARED' | 'ESTIMATED' | 'INCOMPLETE' | 'UNAVAILABLE';
  readonly targetEvidenceLevel: 'VERIFIED' | 'DECLARED' | 'ESTIMATED' | 'INCOMPLETE' | 'UNAVAILABLE';
  readonly sourceEvidenceVersion: number;
  readonly expectedEvidenceVersion: number;
  readonly hasSupportingEvidence: boolean;
  readonly sourceUnitKey: string | null;
  readonly targetUnitKey: string | null;
  readonly sourceBatchId: string | null;
  readonly targetBatchId: string | null;
}

export interface VanAuthzAndSodCheckInput {
  readonly tenantContextSource: 'auth_token' | 'header_unverified';
  readonly expectedTenantId: TenantId;
  readonly actualTenantId: TenantId;
  readonly initiatorActorId: ActorId | null;
  readonly approverActorId: ActorId | null;
  readonly actorKind: ActorKind;
  readonly actorRole: string;
  readonly allowedRoles: readonly string[];
  readonly sessionRevoked: boolean;
  readonly authExpiresAtUtc: string;
  readonly evaluatedAtUtc: string;
  readonly usesUnverifiedEmployeeId: boolean;
}

export interface VanReplayThreatInput {
  readonly operationId: string;
  readonly priorOperationIds: readonly string[];
  readonly tenantId: TenantId;
  readonly priorTenantId: TenantId;
  readonly payloadDigestSha256: string;
  readonly priorPayloadDigestSha256: string;
  readonly isConcurrentInFlight: boolean;
  readonly isUncertainCommitOutcome: boolean;
  readonly treatedAsSuccess: boolean;
  readonly isDuplicateAck: boolean;
  readonly isSuperseded: boolean;
  readonly isExpired: boolean;
}

export type VanForbiddenEscalationAction =
  | 'post_stock'
  | 'create_authoritative_reservation'
  | 'issue_authoritative_receipt'
  | 'post_khata_ar_or_gl'
  | 'approve_credit_discount_or_expense'
  | 'authorize_refund'
  | 'convert_delivery_to_verified_stock'
  | 'treat_driver_statement_as_authority'
  | 'treat_unverified_return_as_stock'
  | 'treat_unverified_collection_as_receipt'
  | 'treat_expense_declaration_as_approved'
  | 'treat_readiness_as_settlement'
  | 'execute_ai_insight_as_authorization'
  | 'coerce_null_money_to_zero'
  | 'enable_warehouse_posting'
  | 'rank_employees_without_verified_data';

export interface VanBoundaryEscalationRequest {
  readonly action: VanForbiddenEscalationAction;
  readonly sourceModule: string;
  readonly attemptedAmountPaisa?: unknown;
  readonly authorityNonClaims: VanSecurityAssuranceNonClaims;
}

export interface VanAssuranceSummaryReport {
  readonly contractVersion: typeof VAN_SECURITY_ASSURANCE_VERSION;
  readonly runId: VanAssuranceRunId;
  readonly modulesChecked: number;
  readonly allVersionsMatch: boolean;
  readonly deliveryLockSubTierPreserved: boolean;
  readonly warehousePostingDisabledPreserved: boolean;
  readonly operationalCompatibilityVerified: false;
  readonly isProductionSecurityCertification: false;
  readonly isLiveIntegrationVerified: false;
  readonly findingCount: number;
  readonly authorityNonClaims: VanSecurityAssuranceNonClaims;
}
