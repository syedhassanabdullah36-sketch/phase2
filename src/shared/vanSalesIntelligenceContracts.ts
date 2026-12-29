/**
 * P9.18 — Van Sales BI, Performance & Intelligence Contracts.
 *
 * Pure, DB-agnostic, isomorphic TypeScript contracts establishing an
 * evidence-aware analytical foundation across sales, route, vehicle/stock,
 * collection/settlement, workforce, and operational intelligence domains.
 *
 * REUSED CANONICAL AUTHORITIES (ZERO DUPLICATION):
 * - Platform Security & Constants: `TenantId`, `ActorId`, `ActorKind`,
 *   `PermissionCode` (`./security.ts`), `AiAuthorityLevel`, `DomainId`,
 *   `MONEY_DECIMALS`, `PAISA_PER_UNIT`, `QUANTITY_DECIMALS`, `QUANTITY_SCALE`
 *   (`./constants.ts`)
 * - Money & Quantity: `PaisaAmount` (`./money.ts`), `ScaledQuantity`
 *   (`./quantity.ts`), `SUPPORTED_COST_CURRENCY` (`'PKR'`),
 *   `SupportedCostCurrency`, `MAX_COST_PAISA` (`./costEvidenceContracts.ts`),
 *   `MAX_INVENTORY_SCALED_QUANTITY` (`./inventory.ts`)
 * - P3 / P5 / P7 / P8 Refs: `ProductId` (`./catalogue.ts`), `UnitDimension`,
 *   `UnitId` (`./catalogueTaxonomy.ts`), `VehicleRefId` (`./custodyContracts.ts`),
 *   `CustomerId`, `PartyId` (`./partyIdentityContracts.ts`),
 *   `DELIVERY_LOCK_SUB_TIER` (`'5.75'`) (`./deliveryContracts.ts`),
 *   `WAREHOUSE_AUTHORITY_MAP` (`./warehouseReliabilityContracts.ts`)
 * - P9.02: `VAN_SALES_LOCK_SUB_TIER_PROPOSED` (`'5.85'`),
 *   `AdapterAvailabilityState`, `VanAnalyticsFreshness`, `VanTripId`
 *
 * VERIFIED INFRASTRUCTURE REALITY (NON-CLAIMS):
 * - NO analytics database, ETL pipeline, live telemetry stream, or external AI
 *   service exists in this repository.
 * - `AiAuthorityLevel.AdvisoryOnly` ONLY — zero autonomous execution authority.
 * - `null` (missing/unavailable) is NEVER coerced to `0`.
 * - `DECLARED`, `ESTIMATED`, `INCOMPLETE`, `UNAVAILABLE`, and `VERIFIED` are
 *   strictly separated and never silently combined.
 * - Deep-import only; `src/shared/index.ts` is intentionally NOT modified.
 */

import type { ProductId } from './catalogue.ts';
import type { UnitDimension, UnitId } from './catalogueTaxonomy.ts';
import {
  AiAuthorityLevel,
  DomainId,
  MONEY_DECIMALS,
  PAISA_PER_UNIT,
  QUANTITY_DECIMALS,
  QUANTITY_SCALE,
} from './constants.ts';
import {
  MAX_COST_PAISA,
  SUPPORTED_COST_CURRENCY,
  type SupportedCostCurrency,
} from './costEvidenceContracts.ts';
import type { VehicleRefId } from './custodyContracts.ts';
import { DELIVERY_LOCK_SUB_TIER } from './deliveryContracts.ts';
import { MAX_INVENTORY_SCALED_QUANTITY } from './inventory.ts';
import type { PaisaAmount } from './money.ts';
import type { CustomerId, PartyId } from './partyIdentityContracts.ts';
import type { ScaledQuantity } from './quantity.ts';
import type { ActorId, PermissionCode, TenantId } from './security.ts';
import {
  VAN_SALES_LOCK_SUB_TIER_PROPOSED,
  type AdapterAvailabilityState,
  type VanAnalyticsFreshness,
  type VanTripId,
} from './vanSalesContracts.ts';
import { WAREHOUSE_AUTHORITY_MAP } from './warehouseReliabilityContracts.ts';

export const VAN_SALES_BI_CONTRACT_VERSION = 'p9.18.v1' as const;
export const VAN_SALES_BI_CURRENCY: SupportedCostCurrency = SUPPORTED_COST_CURRENCY;
export const VAN_SALES_BI_MONEY_DECIMALS = MONEY_DECIMALS;
export const VAN_SALES_BI_PAISA_PER_UNIT = PAISA_PER_UNIT;
export const VAN_SALES_BI_QUANTITY_SCALE = QUANTITY_SCALE;
export const VAN_SALES_BI_QUANTITY_DECIMALS = QUANTITY_DECIMALS;
export const MAX_BI_PAISA = MAX_COST_PAISA;
export const MAX_BI_SCALED_QUANTITY = MAX_INVENTORY_SCALED_QUANTITY;
export const MAX_BI_CONFIDENCE_BPS = 10_000n;
export const MAX_BI_TEXT_LENGTH = 512 as const;
export const MAX_BI_SOURCES_PER_METRIC = 100 as const;
export const MAX_BI_COMPARISON_ENTRIES = 200 as const;
export const MAX_BI_EVIDENCE_PER_INSIGHT = 50 as const;

// ---------------------------------------------------------------------------
// Branded P9.18 Identifiers
// ---------------------------------------------------------------------------

declare const vanBiMetricIdBrand: unique symbol;
declare const vanBiSnapshotIdBrand: unique symbol;
declare const vanBiTargetRefIdBrand: unique symbol;
declare const vanBiInsightIdBrand: unique symbol;
declare const vanBiSourceRefIdBrand: unique symbol;
declare const vanBiComparisonIdBrand: unique symbol;

export type VanBiMetricId = string & { readonly [vanBiMetricIdBrand]: true };
export type VanBiSnapshotId = string & { readonly [vanBiSnapshotIdBrand]: true };
export type VanBiTargetRefId = string & { readonly [vanBiTargetRefIdBrand]: true };
export type VanBiInsightId = string & { readonly [vanBiInsightIdBrand]: true };
export type VanBiSourceRefId = string & { readonly [vanBiSourceRefIdBrand]: true };
export type VanBiComparisonId = string & { readonly [vanBiComparisonIdBrand]: true };

export const asVanBiMetricId = (v: string): VanBiMetricId => v as VanBiMetricId;
export const asVanBiSnapshotId = (v: string): VanBiSnapshotId => v as VanBiSnapshotId;
export const asVanBiTargetRefId = (v: string): VanBiTargetRefId => v as VanBiTargetRefId;
export const asVanBiInsightId = (v: string): VanBiInsightId => v as VanBiInsightId;
export const asVanBiSourceRefId = (v: string): VanBiSourceRefId => v as VanBiSourceRefId;
export const asVanBiComparisonId = (v: string): VanBiComparisonId => v as VanBiComparisonId;

// ---------------------------------------------------------------------------
// Explicit Non-Claims & AI Authority Boundaries
// ---------------------------------------------------------------------------

export interface VanSalesBiNonClaims {
  readonly domainId: DomainId;
  readonly aiAuthorityLevel: AiAuthorityLevel.AdvisoryOnly;
  readonly deliveryLockSubTier: typeof DELIVERY_LOCK_SUB_TIER;
  readonly proposedVanSalesLockSubTier: typeof VAN_SALES_LOCK_SUB_TIER_PROPOSED;
  readonly warehousePostingFlag: 'WAREHOUSE_POSTING_DISABLED';
  readonly soleStockAuthority: typeof WAREHOUSE_AUTHORITY_MAP.soleStockAuthority;
  readonly soleReservationAuthority: typeof WAREHOUSE_AUTHORITY_MAP.soleReservationAuthority;
  readonly soleSalesDemandAuthority: typeof WAREHOUSE_AUTHORITY_MAP.soleSalesDemandAuthority;
  readonly canPostStock: false;
  readonly canCreateSalesOrders: false;
  readonly canIssueReceipts: false;
  readonly canApproveCreditOrDiscounts: false;
  readonly canApproveExpenses: false;
  readonly canSettleCash: false;
  readonly canModifyCustomerBalances: false;
  readonly canChangeIdentityOrPermissions: false;
  readonly canAutoPunishOrRankEmployees: false;
  readonly canExecuteAutonomousBusinessActions: false;
  readonly treatsNullAsZero: false;
  readonly isLiveBiData: false;
  readonly isPersisted: false;
  readonly enablesWarehousePosting: false;
}

export const VAN_SALES_BI_NON_CLAIMS: VanSalesBiNonClaims = Object.freeze({
  domainId: DomainId.CoreDistribution,
  aiAuthorityLevel: AiAuthorityLevel.AdvisoryOnly,
  deliveryLockSubTier: DELIVERY_LOCK_SUB_TIER,
  proposedVanSalesLockSubTier: VAN_SALES_LOCK_SUB_TIER_PROPOSED,
  warehousePostingFlag: 'WAREHOUSE_POSTING_DISABLED' as const,
  soleStockAuthority: WAREHOUSE_AUTHORITY_MAP.soleStockAuthority,
  soleReservationAuthority: WAREHOUSE_AUTHORITY_MAP.soleReservationAuthority,
  soleSalesDemandAuthority: WAREHOUSE_AUTHORITY_MAP.soleSalesDemandAuthority,
  canPostStock: false as const,
  canCreateSalesOrders: false as const,
  canIssueReceipts: false as const,
  canApproveCreditOrDiscounts: false as const,
  canApproveExpenses: false as const,
  canSettleCash: false as const,
  canModifyCustomerBalances: false as const,
  canChangeIdentityOrPermissions: false as const,
  canAutoPunishOrRankEmployees: false as const,
  canExecuteAutonomousBusinessActions: false as const,
  treatsNullAsZero: false as const,
  isLiveBiData: false as const,
  isPersisted: false as const,
  enablesWarehousePosting: false as const,
});

export const VAN_SALES_BI_PERMISSIONS = Object.freeze({
  VIEW_BI: `${DomainId.CoreDistribution}:van:bi:view` as PermissionCode,
  VIEW_WORKFORCE: `${DomainId.CoreDistribution}:van:bi:workforce:view` as PermissionCode,
  REVIEW_INSIGHT: `${DomainId.CoreDistribution}:van:bi:insight:review` as PermissionCode,
});

// ---------------------------------------------------------------------------
// Analytics Domains, Evidence Levels, Freshness & Completeness
// ---------------------------------------------------------------------------

export const VAN_BI_DOMAINS = Object.freeze([
  'sales_performance',
  'route_performance',
  'vehicle_stock_performance',
  'collection_settlement_performance',
  'workforce_performance',
  'operational_intelligence',
] as const);

export type VanBiDomain = (typeof VAN_BI_DOMAINS)[number];

export const VAN_BI_EVIDENCE_LEVELS = Object.freeze([
  'VERIFIED',
  'DECLARED',
  'ESTIMATED',
  'INCOMPLETE',
  'UNAVAILABLE',
] as const);

export type VanBiEvidenceLevel = (typeof VAN_BI_EVIDENCE_LEVELS)[number];

export type VanBiAggregationPolicy = 'strict_single_level' | 'explicit_mixed_labeled';

export const VAN_BI_COMPLETENESS_STATUSES = Object.freeze([
  'complete',
  'partial',
  'incomplete',
  'unavailable',
] as const);

export type VanBiCompletenessStatus = (typeof VAN_BI_COMPLETENESS_STATUSES)[number];

export const VAN_BI_WINDOW_GRANULARITIES = Object.freeze([
  'daily',
  'weekly',
  'monthly',
  'custom_bounded',
] as const);

export type VanBiWindowGranularity = (typeof VAN_BI_WINDOW_GRANULARITIES)[number];

export const VAN_BI_COMPARISON_KINDS = Object.freeze([
  'route',
  'vehicle',
  'product',
  'customer',
  'workforce',
  'period',
  'target_vs_actual',
] as const);

export type VanBiComparisonKind = (typeof VAN_BI_COMPARISON_KINDS)[number];

export const VAN_BI_INSIGHT_CATEGORIES = Object.freeze([
  'unusual_sales_trend',
  'repeated_stock_discrepancy',
  'route_inefficiency',
  'collection_reconciliation_risk',
  'evidence_completeness_warning',
  'operational_improvement_opportunity',
] as const);

export type VanBiInsightCategory = (typeof VAN_BI_INSIGHT_CATEGORIES)[number];

export type VanBiInsightSeverity = 'info' | 'warning' | 'high';
export type VanBiEvidenceQuality = 'strong' | 'moderate' | 'weak' | 'insufficient';

/** Verified metric keys strictly requiring authoritative upstream evidence. */
export const VERIFIED_ONLY_METRIC_KEYS: ReadonlySet<string> = new Set<string>([
  'sales.confirmed_value_paisa',
  'sales.confirmed_volume_qty',
  'collections.verified_receipts_paisa',
  'expenses.verified_value_paisa',
  'stock.verified_movement_qty',
  'settlement.verified_net_cash_paisa',
]);

// ---------------------------------------------------------------------------
// Stable Error Codes
// ---------------------------------------------------------------------------

export enum VanSalesBiErrorCode {
  AuthorityUnavailable = 'VBI_AUTHORITY_UNAVAILABLE',
  MalformedInput = 'VBI_MALFORMED_INPUT',
  HostileInput = 'VBI_HOSTILE_INPUT',
  ExecutionBypassForbidden = 'VBI_EXECUTION_BYPASS_FORBIDDEN',
  NonClaimBoundaryBreach = 'VBI_NON_CLAIM_BOUNDARY_BREACH',
  TenantMismatch = 'VBI_TENANT_MISMATCH',
  InvalidCurrency = 'VBI_INVALID_CURRENCY',
  InvalidUnitDimension = 'VBI_INVALID_UNIT_DIMENSION',
  InvalidNumericType = 'VBI_INVALID_NUMERIC_TYPE',
  NumericOverflow = 'VBI_NUMERIC_OVERFLOW',
  MissingSourceReferences = 'VBI_MISSING_SOURCE_REFERENCES',
  ContradictoryEvidenceLevel = 'VBI_CONTRADICTORY_EVIDENCE_LEVEL',
  DeclaredAsVerified = 'VBI_DECLARED_AS_VERIFIED',
  UnverifiedReceiptInVerifiedMetric = 'VBI_UNVERIFIED_RECEIPT_IN_VERIFIED',
  IncompatibleEvidenceMix = 'VBI_INCOMPATIBLE_EVIDENCE_MIX',
  InvalidTimeWindow = 'VBI_INVALID_TIME_WINDOW',
  MissingFreshnessMetadata = 'VBI_MISSING_FRESHNESS_METADATA',
  StaleDataDetected = 'VBI_STALE_DATA_DETECTED',
  MissingApprovedTarget = 'VBI_MISSING_APPROVED_TARGET',
  TargetMismatch = 'VBI_TARGET_MISMATCH',
  IncompatiblePopulation = 'VBI_INCOMPATIBLE_POPULATION',
  IncompatibleComparisonUnits = 'VBI_INCOMPATIBLE_COMPARISON_UNITS',
  UnsupportedEmployeeRanking = 'VBI_UNSUPPORTED_EMPLOYEE_RANKING',
  InsightWithoutEvidence = 'VBI_INSIGHT_WITHOUT_EVIDENCE',
  InvalidConfidenceValue = 'VBI_INVALID_CONFIDENCE_VALUE',
  RecommendationAsAuthorizedAction = 'VBI_RECOMMENDATION_AS_AUTHORIZED_ACTION',
  NullCoercedToZeroForbidden = 'VBI_NULL_COERCED_TO_ZERO_FORBIDDEN',
}

// ---------------------------------------------------------------------------
// Core Metric, Source, Target, Comparison & Insight Contracts
// ---------------------------------------------------------------------------

export interface VanBiAuthorityAvailability {
  readonly p6SalesAdapter: AdapterAvailabilityState;
  readonly p6ReceiptAdapter: AdapterAvailabilityState;
  readonly p3StockLedgerAdapter: AdapterAvailabilityState;
  readonly p8DeliveryAdapter: AdapterAvailabilityState;
  readonly p9ReconciliationAdapter: AdapterAvailabilityState;
  readonly telemetryAdapter: AdapterAvailabilityState;
  readonly targetRegistryAdapter: AdapterAvailabilityState;
  readonly isLiveBiReady: false;
  readonly reason: string | null;
}

export interface VanBiTimeWindow {
  readonly granularity: VanBiWindowGranularity;
  readonly startUtc: string;
  readonly endUtc: string;
  readonly asOfUtc: string;
}

export interface VanBiSourceRef {
  readonly sourceRefId: VanBiSourceRefId;
  readonly tenantId: TenantId;
  readonly sourceDomain: string;
  readonly sourceKind: string;
  readonly referenceId: string;
  readonly evidenceLevel: VanBiEvidenceLevel;
  readonly digestSha256: string;
  readonly capturedAtUtc: string;
  readonly isAuthoritativeReceiptRef?: boolean;
}

export interface VanBiDimensions {
  readonly populationKey: string;
  readonly vehicleRefId: VehicleRefId | null;
  readonly vanTripId: VanTripId | null;
  readonly routeId: string | null;
  readonly productId: ProductId | null;
  readonly categoryCode: string | null;
  readonly customerId: CustomerId | null;
  readonly actorId: ActorId | null;
  readonly partyId: PartyId | null;
}

export type VanBiMetricValue =
  | {
      readonly kind: 'paisa';
      readonly currency: SupportedCostCurrency;
      readonly valuePaisa: PaisaAmount | null;
    }
  | {
      readonly kind: 'quantity';
      readonly unitId: UnitId;
      readonly unitDimension: UnitDimension;
      readonly valueScaled: ScaledQuantity | null;
    }
  | {
      readonly kind: 'count';
      readonly valueInt: bigint | null;
    }
  | {
      readonly kind: 'ratio_bps';
      readonly numerator: bigint | null;
      readonly denominator: bigint | null;
      readonly valueBps: bigint | null;
    }
  | {
      readonly kind: 'duration_seconds';
      readonly valueSeconds: bigint | null;
    };

export interface VanBiApprovedTargetRef {
  readonly targetRefId: VanBiTargetRefId;
  readonly tenantId: TenantId;
  readonly metricKey: string;
  readonly approvedByActorId: ActorId;
  readonly approvedAtUtc: string;
  readonly windowStartUtc: string;
  readonly windowEndUtc: string;
  readonly isApprovedTarget: true;
  readonly currency: SupportedCostCurrency | null;
  readonly targetPaisa: PaisaAmount | null;
  readonly targetScaledQty: ScaledQuantity | null;
}

export interface VanBiMetricRecord {
  readonly contractVersion: typeof VAN_SALES_BI_CONTRACT_VERSION;
  readonly metricId: VanBiMetricId;
  readonly metricKey: string;
  readonly domain: VanBiDomain;
  readonly tenantId: TenantId;
  readonly name: string;
  readonly description: string;
  readonly calculationMethod: string;
  readonly sourceRefs: readonly VanBiSourceRef[];
  readonly evidenceLevel: VanBiEvidenceLevel;
  readonly aggregationPolicy: VanBiAggregationPolicy;
  readonly constituentEvidenceLevels: readonly VanBiEvidenceLevel[];
  readonly timeWindow: VanBiTimeWindow;
  readonly dimensions: VanBiDimensions;
  readonly value: VanBiMetricValue;
  readonly freshness: VanAnalyticsFreshness;
  readonly maxStalenessMinutes: number;
  readonly isStale: boolean;
  readonly completeness: VanBiCompletenessStatus;
  readonly knownLimitations: string;
  readonly isTargetComparison: boolean;
  readonly approvedTargetRef: VanBiApprovedTargetRef | null;
  readonly authorityNonClaims: VanSalesBiNonClaims;
  readonly metadata?: Readonly<Record<string, unknown>> | null;
}

export interface VanBiComparisonRecord {
  readonly contractVersion: typeof VAN_SALES_BI_CONTRACT_VERSION;
  readonly comparisonId: VanBiComparisonId;
  readonly tenantId: TenantId;
  readonly domain: VanBiDomain;
  readonly comparisonKind: VanBiComparisonKind;
  readonly populationKey: string;
  readonly timeWindow: VanBiTimeWindow;
  readonly entries: readonly VanBiMetricRecord[];
  readonly rankingRequested: boolean;
  readonly authorityNonClaims: VanSalesBiNonClaims;
}

export interface VanBiAdvisoryInsight {
  readonly contractVersion: typeof VAN_SALES_BI_CONTRACT_VERSION;
  readonly insightId: VanBiInsightId;
  readonly tenantId: TenantId;
  readonly category: VanBiInsightCategory;
  readonly severity: VanBiInsightSeverity;
  readonly title: string;
  readonly explanation: string;
  readonly limitations: string;
  readonly recommendedHumanReview: string;
  readonly evidenceRefs: readonly VanBiSourceRef[];
  /** Exact integer basis points in [0n, 10000n] representing 0.00%..100.00%. */
  readonly confidenceBps: bigint;
  readonly evidenceQuality: VanBiEvidenceQuality;
  readonly freshness: VanAnalyticsFreshness;
  readonly detectedAtUtc: string;
  readonly isAuthorizedAction: false;
  readonly requiresHumanReview: true;
  readonly aiAuthorityLevel: AiAuthorityLevel.AdvisoryOnly;
  readonly authorityNonClaims: VanSalesBiNonClaims;
  readonly metadata?: Readonly<Record<string, unknown>> | null;
}
