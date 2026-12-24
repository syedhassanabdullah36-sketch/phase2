/**
 * P3.10.2 — Pure, Deterministic, Non-Persistent Cross-Domain Integration Contract.
 *
 * STRICT SCOPE & BOUNDARIES (Path B — Lean Read-Only Cross-Domain Integration):
 * - Provides a canonical, versioned, read-only integration envelope (`p3.10.2.v1`)
 *   referencing existing P3.3–P3.9 outputs without recreating any domain engine.
 * - Reuses existing canonical primitives verbatim:
 *   - `AiAuthorityLevel`, `PAISA_PER_UNIT`, `QUANTITY_SCALE` (`./constants.ts`)
 *   - `validateBatchIdentifierStrict`, `BatchId` (`./batchInventory.ts`)
 *   - `ProductId` (`./catalogue.ts`), `UnitId` (`./catalogueTaxonomy.ts`)
 *   - `MAX_INVENTORY_SCALED_QUANTITY`, `parseInventoryScaledQuantity` (`./inventory.ts`)
 *   - `FORBIDDEN_PROTOTYPE_KEYS`, `FreshnessStatus`, `NormalizedTimestamp`,
 *     `parseStrictIsoTimestamp` (`./inventoryEvidenceContracts.ts`)
 *   - `MAX_COST_PAISA`, `SUPPORTED_COST_CURRENCY`, `SupportedCostCurrency` (`./costEvidenceContracts.ts`)
 *   - `EvidenceCondition` (`./planningContracts.ts`)
 *   - `TenantContext`, `TenantId` (`./security.ts`)
 *   - `WarehouseAccessGrant` (`./securityTenantIsolationContracts.ts`)
 *   - `validateWarehouseId`, `WarehouseId` (`./warehouse.ts`)
 * - Preserves single domain authorities for P3.3, P3.4, P3.5, P3.6, P3.7, P3.8, and P3.9.
 * - Does NOT invent missing fields, infer warehouse scope, coerce missing/unvalued
 *   values to zero, mutate inputs, persist records, expose HTTP routes, or activate
 *   costing policies or posting.
 * - ZERO `Date.now()`, zero `Math.random()`, zero `.localeCompare()`, zero floating-point
 *   monetary/quantity math, zero `process.env`, zero network/fs/DB access.
 */

import {
  AiAuthorityLevel,
  PAISA_PER_UNIT,
  QUANTITY_SCALE,
} from './constants.ts';
import {
  validateBatchIdentifierStrict,
  type BatchId,
} from './batchInventory.ts';
import type { ProductId } from './catalogue.ts';
import type { UnitId } from './catalogueTaxonomy.ts';
import {
  MAX_COST_PAISA,
  SUPPORTED_COST_CURRENCY,
  type SupportedCostCurrency,
} from './costEvidenceContracts.ts';
import {
  MAX_INVENTORY_SCALED_QUANTITY,
  parseInventoryScaledQuantity,
} from './inventory.ts';
import {
  FORBIDDEN_PROTOTYPE_KEYS,
  parseStrictIsoTimestamp,
  type FreshnessStatus,
  type NormalizedTimestamp,
} from './inventoryEvidenceContracts.ts';
import { EvidenceCondition } from './planningContracts.ts';
import type { TenantContext, TenantId } from './security.ts';
import type { WarehouseAccessGrant } from './securityTenantIsolationContracts.ts';
import {
  validateWarehouseId,
  type WarehouseId,
} from './warehouse.ts';

// ---------------------------------------------------------------------------
// 1. Version, Bounds, Non-Claims & Preserved Authority Map
// ---------------------------------------------------------------------------

export const CROSS_DOMAIN_INTEGRATION_CONTRACT_VERSION = 'p3.10.2.v1' as const;

export const MAX_INTEGRATION_COLLECTION_SIZE = 200 as const;
export const MAX_INTEGRATION_NESTING_DEPTH = 10 as const;
export const MAX_INTEGRATION_TOTAL_NODES = 4_000 as const;
export const MAX_INTEGRATION_FINDINGS = 200 as const;
export const MAX_INTEGRATION_TEXT_LENGTH = 512 as const;

export interface CrossDomainIntegrationNonClaims {
  readonly isPersisted: false;
  readonly isInventoryPosted: false;
  readonly isReservationMutated: false;
  readonly isTransferPosted: false;
  readonly isReceivingPosted: false;
  readonly isValuationPosted: false;
  readonly isCostingPolicyActivated: false;
  readonly isFinancialPosting: false;
  readonly replacesUpstreamAuthority: false;
  readonly establishesFinalAuthorization: false;
  readonly claimsLiveDatabaseBacking: false;
  readonly claimsCrossStoreAcidSnapshot: false;
  readonly warehousePostingEnabled: false;
  readonly aiAuthorityLevel: AiAuthorityLevel.AdvisoryOnly;
}

export const CROSS_DOMAIN_INTEGRATION_NON_CLAIMS: CrossDomainIntegrationNonClaims =
  Object.freeze({
    isPersisted: false,
    isInventoryPosted: false,
    isReservationMutated: false,
    isTransferPosted: false,
    isReceivingPosted: false,
    isValuationPosted: false,
    isCostingPolicyActivated: false,
    isFinancialPosting: false,
    replacesUpstreamAuthority: false,
    establishesFinalAuthorization: false,
    claimsLiveDatabaseBacking: false,
    claimsCrossStoreAcidSnapshot: false,
    warehousePostingEnabled: false,
    aiAuthorityLevel: AiAuthorityLevel.AdvisoryOnly,
  });

export const PRESERVED_OPEN_BLOCKERS = Object.freeze([
  'PRODUCTION_BLOCKER_A_NO_SHARED_POSTGRESQL_ACID',
  'PRODUCTION_BLOCKER_B_NO_PERSISTED_IDEMPOTENCY',
  'P3_5_HIGH_01_UNRESOLVED',
  'WAREHOUSE_POSTING_DISABLED',
  'MW_GAP_10_NO_PERSISTED_WAREHOUSE_AUTHORIZATION',
  'P2_4_MIGRATION_RECONCILIATION_HOLD',
  'MASTER_INTEGRATION_I1_I14_HOLD',
  'OD_01_TO_OD_10_UNRESOLVED',
  'P3_10_ORIGINAL_ROADMAP_AUTHORITY_UNVERIFIED',
  'NO_LIVE_DATABASE_BACKING',
  'NO_PERSISTED_AUDIT_SINK',
] as const);

export enum IntegrationSourceDomain {
  P33StockLedger = 'P3_3_STOCK_LEDGER',
  P34BatchFefo = 'P3_4_BATCH_FEFO',
  P35Reservation = 'P3_5_RESERVATION',
  P36Warehouse = 'P3_6_WAREHOUSE',
  P37Distribution = 'P3_7_DISTRIBUTION',
  P38Intelligence = 'P3_8_INTELLIGENCE',
  P39CostIntelligence = 'P3_9_COST_INTELLIGENCE',
}

export const INTEGRATED_DOMAIN_AUTHORITIES: Readonly<
  Record<IntegrationSourceDomain, string>
> = Object.freeze({
  [IntegrationSourceDomain.P33StockLedger]: 'StockLedgerService',
  [IntegrationSourceDomain.P34BatchFefo]: 'batchInventory/fefoAllocation/expiryIntelligence',
  [IntegrationSourceDomain.P35Reservation]: 'reservationAllocation/reservationLifecycleService',
  [IntegrationSourceDomain.P36Warehouse]:
    'WarehouseStockProjectionService/WarehouseAvailabilityPlanningService',
  [IntegrationSourceDomain.P37Distribution]:
    'transferExecutionCustody/transferReceivingInspection/vehicleStockReturnsOffline/distributionReconciliationRecoveryKpi',
  [IntegrationSourceDomain.P38Intelligence]:
    'inventoryEvidenceContracts/demandIntelligence/stockHealthRisk/expiryBatchRisk/deadStockExcessIntelligence/warehouseIntelligence/recommendationEngine/insightLifecycle',
  [IntegrationSourceDomain.P39CostIntelligence]:
    'costEvidenceContracts/landedCostAllocation/costingPolicyArchitecture/costLayerHistory/batchCostTraceability/transferVanCostContinuity/inventoryValuationEngine/cogsGrossMarginEngine/returnsDamageCostReconciliation',
});

/**
 * Honest record of source-contract capabilities that do NOT currently exist
 * and therefore MUST NOT be fabricated by P3.10.2.
 */
export const UNSUPPORTED_SOURCE_FIELDS_AND_GAPS = Object.freeze([
  'P3_5_RESERVATION_IDENTITY_LACKS_FIRST_CLASS_WAREHOUSE_ID',
  'P3_7_12_RECONCILIATION_NOT_HTTP_EXPOSED_OBS_P3713_03',
  'NO_SHARED_CROSS_DOMAIN_MVCC_SNAPSHOT_ID',
  'P3_8_DEMAND_FORECAST_NOT_BACKTESTED_OR_CALIBRATED',
  'P3_9_LIVE_DATABASE_VALUATION_RETURNS_HTTP_501',
  'NO_DURABLE_PURCHASING_GRN_OR_SALES_LEDGER_SOURCE',
] as const);

export enum DomainPayloadRefKind {
  P37DistributionReconciliation = 'P3_7_12_DISTRIBUTION_RECONCILIATION',
  P38InventoryEvidence = 'P3_8_2_INVENTORY_EVIDENCE',
  P38StockHealth = 'P3_8_4_STOCK_HEALTH',
  P38ExpiryRisk = 'P3_8_5_EXPIRY_RISK',
  P38DeadStockExcess = 'P3_8_6_DEAD_STOCK_EXCESS',
  P38WarehouseIntelligence = 'P3_8_7_WAREHOUSE_INTELLIGENCE',
  P38Recommendation = 'P3_8_8_RECOMMENDATION',
  P38InsightLifecycle = 'P3_8_9_INSIGHT_LIFECYCLE',
  P39CostEvidence = 'P3_9_2_COST_EVIDENCE',
  P39LandedCostAllocation = 'P3_9_3_LANDED_COST_ALLOCATION',
  P39CostingPolicy = 'P3_9_4_COSTING_POLICY',
  P39CostLayerHistory = 'P3_9_5_COST_LAYER_HISTORY',
  P39BatchCostTraceability = 'P3_9_6_BATCH_COST_TRACEABILITY',
  P39TransferVanContinuity = 'P3_9_7_TRANSFER_VAN_CONTINUITY',
  P39InventoryValuation = 'P3_9_8_INVENTORY_VALUATION',
  P39CogsGrossMargin = 'P3_9_9_COGS_GROSS_MARGIN',
  P39ReturnsDamageReconciliation = 'P3_9_10_RETURNS_DAMAGE_RECONCILIATION',
}

export const PAYLOAD_KIND_EXPECTED_DOMAIN: Readonly<
  Record<DomainPayloadRefKind, IntegrationSourceDomain>
> = Object.freeze({
  [DomainPayloadRefKind.P37DistributionReconciliation]: IntegrationSourceDomain.P37Distribution,
  [DomainPayloadRefKind.P38InventoryEvidence]: IntegrationSourceDomain.P38Intelligence,
  [DomainPayloadRefKind.P38StockHealth]: IntegrationSourceDomain.P38Intelligence,
  [DomainPayloadRefKind.P38ExpiryRisk]: IntegrationSourceDomain.P38Intelligence,
  [DomainPayloadRefKind.P38DeadStockExcess]: IntegrationSourceDomain.P38Intelligence,
  [DomainPayloadRefKind.P38WarehouseIntelligence]: IntegrationSourceDomain.P38Intelligence,
  [DomainPayloadRefKind.P38Recommendation]: IntegrationSourceDomain.P38Intelligence,
  [DomainPayloadRefKind.P38InsightLifecycle]: IntegrationSourceDomain.P38Intelligence,
  [DomainPayloadRefKind.P39CostEvidence]: IntegrationSourceDomain.P39CostIntelligence,
  [DomainPayloadRefKind.P39LandedCostAllocation]: IntegrationSourceDomain.P39CostIntelligence,
  [DomainPayloadRefKind.P39CostingPolicy]: IntegrationSourceDomain.P39CostIntelligence,
  [DomainPayloadRefKind.P39CostLayerHistory]: IntegrationSourceDomain.P39CostIntelligence,
  [DomainPayloadRefKind.P39BatchCostTraceability]: IntegrationSourceDomain.P39CostIntelligence,
  [DomainPayloadRefKind.P39TransferVanContinuity]: IntegrationSourceDomain.P39CostIntelligence,
  [DomainPayloadRefKind.P39InventoryValuation]: IntegrationSourceDomain.P39CostIntelligence,
  [DomainPayloadRefKind.P39CogsGrossMargin]: IntegrationSourceDomain.P39CostIntelligence,
  [DomainPayloadRefKind.P39ReturnsDamageReconciliation]:
    IntegrationSourceDomain.P39CostIntelligence,
});

export const PAYLOAD_KIND_SCHEMA_VERSIONS: Readonly<
  Record<DomainPayloadRefKind, readonly string[]>
> = Object.freeze({
  [DomainPayloadRefKind.P37DistributionReconciliation]: Object.freeze(['p3.7.12.v1']),
  [DomainPayloadRefKind.P38InventoryEvidence]: Object.freeze(['p3.8.2.v1']),
  [DomainPayloadRefKind.P38StockHealth]: Object.freeze(['p3.8.4.v1']),
  [DomainPayloadRefKind.P38ExpiryRisk]: Object.freeze(['p3.8.5.v1']),
  [DomainPayloadRefKind.P38DeadStockExcess]: Object.freeze(['p3.8.6.v1']),
  [DomainPayloadRefKind.P38WarehouseIntelligence]: Object.freeze(['p3.8.7.v1']),
  [DomainPayloadRefKind.P38Recommendation]: Object.freeze(['p3.8.8.v1']),
  [DomainPayloadRefKind.P38InsightLifecycle]: Object.freeze(['p3.8.9.v1']),
  [DomainPayloadRefKind.P39CostEvidence]: Object.freeze(['p3.9.2.v1']),
  [DomainPayloadRefKind.P39LandedCostAllocation]: Object.freeze(['p3.9.3.v1']),
  [DomainPayloadRefKind.P39CostingPolicy]: Object.freeze(['p3.9.4.v1']),
  [DomainPayloadRefKind.P39CostLayerHistory]: Object.freeze(['p3.9.5.v1']),
  [DomainPayloadRefKind.P39BatchCostTraceability]: Object.freeze(['p3.9.6.v1']),
  [DomainPayloadRefKind.P39TransferVanContinuity]: Object.freeze(['p3.9.7.v1']),
  [DomainPayloadRefKind.P39InventoryValuation]: Object.freeze(['p3.9.8.v1']),
  [DomainPayloadRefKind.P39CogsGrossMargin]: Object.freeze(['p3.9.9.v1']),
  [DomainPayloadRefKind.P39ReturnsDamageReconciliation]: Object.freeze(['p3.9.10.v1']),
});

// ---------------------------------------------------------------------------
// 2. Semantic Dimension Types (Zero Conflation)
// ---------------------------------------------------------------------------

export type IntegrationAuthorizationState = 'AUTHORIZED' | 'UNAUTHORIZED' | 'UNVERIFIED';
export type IntegrationPresenceState = 'PRESENT' | 'EXPLICIT_ZERO' | 'MISSING' | 'NOT_APPLICABLE';
export type IntegrationVerificationState = 'VERIFIED' | 'UNVERIFIED' | 'CONFLICTING';
export type IntegrationCompletenessState = 'COMPLETE' | 'PARTIAL' | 'MISSING';
export type IntegrationConsistencyState = 'CONSISTENT' | 'CONFLICTING' | 'UNVERIFIED';
export type IntegrationValuationState =
  | 'VALUED'
  | 'PARTIALLY_VALUED'
  | 'UNVALUED'
  | 'NOT_APPLICABLE';

export interface IntegrationEvidenceDimensions {
  readonly authorization: IntegrationAuthorizationState;
  readonly presence: IntegrationPresenceState;
  readonly verification: IntegrationVerificationState;
  readonly completeness: IntegrationCompletenessState;
  readonly freshness: FreshnessStatus;
  readonly consistency: IntegrationConsistencyState;
  readonly valuation: IntegrationValuationState;
}

export enum CrossDomainIntegrationFindingCode {
  MalformedInput = 'CDINT_MALFORMED_INPUT',
  UnsafeObjectStructure = 'CDINT_UNSAFE_OBJECT_STRUCTURE',
  PrototypePollutionKey = 'CDINT_PROTOTYPE_POLLUTION_KEY',
  StructureLimitExceeded = 'CDINT_STRUCTURE_LIMIT_EXCEEDED',
  CollectionLimitExceeded = 'CDINT_COLLECTION_LIMIT_EXCEEDED',
  UnsupportedContractVersion = 'CDINT_UNSUPPORTED_CONTRACT_VERSION',
  InvalidIdentifier = 'CDINT_INVALID_IDENTIFIER',
  UntrustedTenantContext = 'CDINT_UNTRUSTED_TENANT_CONTEXT',
  MissingTenantContext = 'CDINT_MISSING_TENANT_CONTEXT',
  CrossTenantReference = 'CDINT_CROSS_TENANT_REFERENCE',
  MissingWarehouseScope = 'CDINT_MISSING_WAREHOUSE_SCOPE',
  WarehouseAccessUnavailable = 'CDINT_WAREHOUSE_ACCESS_UNAVAILABLE',
  WarehouseAccessDenied = 'CDINT_WAREHOUSE_ACCESS_DENIED',
  InvalidWarehouseId = 'CDINT_INVALID_WAREHOUSE_ID',
  InvalidBatchId = 'CDINT_INVALID_BATCH_ID',
  UnsupportedSourceDomain = 'CDINT_UNSUPPORTED_SOURCE_DOMAIN',
  MissingSourceReference = 'CDINT_MISSING_SOURCE_REFERENCE',
  DomainPayloadMismatch = 'CDINT_DOMAIN_PAYLOAD_MISMATCH',
  UnsupportedPayloadSchemaVersion = 'CDINT_UNSUPPORTED_PAYLOAD_SCHEMA_VERSION',
  InvalidDigestFormat = 'CDINT_INVALID_DIGEST_FORMAT',
  InvalidTimestamp = 'CDINT_INVALID_TIMESTAMP',
  InconsistentTemporalOrder = 'CDINT_INCONSISTENT_TEMPORAL_ORDER',
  StaleEvidence = 'CDINT_STALE_EVIDENCE',
  FutureDatedEvidence = 'CDINT_FUTURE_DATED_EVIDENCE',
  InvalidQuantityValue = 'CDINT_INVALID_QUANTITY_VALUE',
  InvalidMonetaryValue = 'CDINT_INVALID_MONETARY_VALUE',
  MissingVsZeroViolation = 'CDINT_MISSING_VS_ZERO_VIOLATION',
  UnsupportedCurrency = 'CDINT_UNSUPPORTED_CURRENCY',
  MonetaryOverflow = 'CDINT_MONETARY_OVERFLOW',
  DuplicateEnvelopeId = 'CDINT_DUPLICATE_ENVELOPE_ID',
  ConflictingDuplicateEvidence = 'CDINT_CONFLICTING_DUPLICATE_EVIDENCE',
  InvalidReconciliationRef = 'CDINT_INVALID_RECONCILIATION_REF',
  DimensionContradiction = 'CDINT_DIMENSION_CONTRADICTION',
}

export type CrossDomainFindingSeverity = 'critical' | 'error' | 'warning' | 'info';

export interface CrossDomainIntegrationFinding {
  readonly code: CrossDomainIntegrationFindingCode;
  readonly severity: CrossDomainFindingSeverity;
  readonly field: string;
  readonly envelopeId: string | null;
  readonly explanation: string;
}

// ---------------------------------------------------------------------------
// 3. Canonical Input & Output Interfaces
// ---------------------------------------------------------------------------

export interface RawIntegrationWarehouseScope {
  readonly status: 'EXPLICIT_SCOPED' | 'NOT_PROVIDED' | 'UNAVAILABLE';
  readonly warehouseIds?: readonly string[] | null;
}

export interface NormalizedIntegrationWarehouseScope {
  readonly status: 'EXPLICIT_SCOPED' | 'NOT_PROVIDED' | 'UNAVAILABLE';
  readonly warehouseIds: readonly WarehouseId[];
}

export interface RawIntegrationSourceReference {
  readonly sourceRefId: string;
  readonly sourceSchemaVersion: string;
  readonly snapshotId?: string | null;
  readonly ledgerSequence?: string | null;
  readonly condition: EvidenceCondition;
}

export interface NormalizedIntegrationSourceReference {
  readonly sourceRefId: string;
  readonly sourceSchemaVersion: string;
  readonly snapshotId: string | null;
  readonly ledgerSequence: string | null;
  readonly condition: EvidenceCondition;
}

export interface RawIntegrationIdentity {
  readonly productId?: string | null;
  readonly baseUnitId?: string | null;
  readonly batchId?: string | null;
}

export interface NormalizedIntegrationIdentity {
  readonly productId: ProductId | null;
  readonly baseUnitId: UnitId | null;
  readonly batchId: BatchId | null;
}

export interface RawIntegrationTemporal {
  readonly effectiveAt?: string | null;
  readonly observedAt?: string | null;
  readonly recordedAt?: string | null;
}

export interface NormalizedIntegrationTemporal {
  readonly effectiveAt: NormalizedTimestamp | null;
  readonly observedAt: NormalizedTimestamp | null;
  readonly recordedAt: NormalizedTimestamp | null;
}

export interface RawIntegrationQuantityRef {
  readonly label: string;
  readonly state: IntegrationPresenceState;
  readonly scaledInteger?: string | null;
  readonly unitId?: string | null;
}

export interface NormalizedIntegrationQuantityRef {
  readonly label: string;
  readonly state: IntegrationPresenceState;
  readonly scaledInteger: string | null;
  readonly scale: typeof QUANTITY_SCALE;
  readonly unitId: UnitId | null;
  readonly isExplicitZero: boolean;
}

export interface RawIntegrationMonetaryRef {
  readonly label: string;
  readonly state: 'PRESENT' | 'EXPLICIT_ZERO' | 'UNVALUED' | 'MISSING' | 'NOT_APPLICABLE';
  readonly paisaInteger?: string | null;
  readonly currency?: string | null;
}

export interface NormalizedIntegrationMonetaryRef {
  readonly label: string;
  readonly state: 'PRESENT' | 'EXPLICIT_ZERO' | 'UNVALUED' | 'MISSING' | 'NOT_APPLICABLE';
  readonly paisaInteger: string | null;
  readonly scale: typeof PAISA_PER_UNIT;
  readonly currency: SupportedCostCurrency | null;
  readonly isExplicitZero: boolean;
}

export interface RawIntegrationReconciliationRef {
  readonly domain: IntegrationSourceDomain;
  readonly refId: string;
  readonly status: 'CONSISTENT' | 'PARTIAL' | 'CONFLICTING' | 'UNAVAILABLE';
  readonly expectedQtyScaled?: string | null;
  readonly observedQtyScaled?: string | null;
  readonly deltaQtyScaled?: string | null;
}

export interface NormalizedIntegrationReconciliationRef {
  readonly domain: IntegrationSourceDomain;
  readonly refId: string;
  readonly status: 'CONSISTENT' | 'PARTIAL' | 'CONFLICTING' | 'UNAVAILABLE';
  readonly expectedQtyScaled: string | null;
  readonly observedQtyScaled: string | null;
  readonly deltaQtyScaled: string | null;
}

export interface RawDomainPayloadRef {
  readonly refKind: DomainPayloadRefKind | string;
  readonly schemaVersion: string;
  readonly payloadRefId: string;
  readonly digestSha256Hex?: string | null;
  readonly isPersisted: false;
}

export interface NormalizedDomainPayloadRef {
  readonly refKind: DomainPayloadRefKind;
  readonly schemaVersion: string;
  readonly payloadRefId: string;
  readonly digestSha256Hex: string | null;
  readonly isPersisted: false;
}

export interface RawCrossDomainIntegrationEnvelope {
  readonly contractVersion: string;
  readonly envelopeId: string;
  readonly tenantId: string;
  readonly warehouseScope: RawIntegrationWarehouseScope;
  readonly sourceDomain: IntegrationSourceDomain | string;
  readonly sourceAuthority: string;
  readonly sourceReference: RawIntegrationSourceReference;
  readonly identity?: RawIntegrationIdentity | null;
  readonly temporal?: RawIntegrationTemporal | null;
  readonly evidenceDimensions: {
    readonly verification: IntegrationVerificationState;
    readonly completeness: IntegrationCompletenessState;
    readonly consistency: IntegrationConsistencyState;
    readonly valuation: IntegrationValuationState;
    readonly presence: IntegrationPresenceState;
  };
  readonly quantities?: readonly RawIntegrationQuantityRef[] | null;
  readonly monetaryAmounts?: readonly RawIntegrationMonetaryRef[] | null;
  readonly reconciliationRefs?: readonly RawIntegrationReconciliationRef[] | null;
  readonly domainPayloadRef: RawDomainPayloadRef;
  readonly limitations?: readonly string[] | null;
}

export interface CrossDomainIntegrationEnvelope {
  readonly contractVersion: typeof CROSS_DOMAIN_INTEGRATION_CONTRACT_VERSION;
  readonly envelopeId: string;
  readonly tenantId: TenantId;
  readonly tenantIdentitySource: 'auth_token';
  readonly warehouseScope: NormalizedIntegrationWarehouseScope;
  readonly sourceDomain: IntegrationSourceDomain;
  readonly sourceAuthority: string;
  readonly sourceReference: NormalizedIntegrationSourceReference;
  readonly identity: NormalizedIntegrationIdentity;
  readonly temporal: NormalizedIntegrationTemporal;
  readonly evidenceDimensions: IntegrationEvidenceDimensions;
  readonly quantities: readonly NormalizedIntegrationQuantityRef[];
  readonly monetaryAmounts: readonly NormalizedIntegrationMonetaryRef[];
  readonly reconciliationRefs: readonly NormalizedIntegrationReconciliationRef[];
  readonly domainPayloadRef: NormalizedDomainPayloadRef;
  readonly limitations: readonly string[];
  readonly unsupportedSourceGaps: readonly string[];
  readonly nonClaims: CrossDomainIntegrationNonClaims;
}

export interface CrossDomainIntegrationValidationOptions {
  readonly tenantContext?: TenantContext | null;
  readonly warehouseAccessGrant?: WarehouseAccessGrant | null;
  readonly referenceTime?: string | null;
  readonly maxAgeMs?: number | null;
  readonly requireExplicitWarehouseScope?: boolean;
}

export interface CrossDomainEnvelopeValidationResult {
  readonly ok: boolean;
  readonly envelope: CrossDomainIntegrationEnvelope | null;
  readonly findings: readonly CrossDomainIntegrationFinding[];
  readonly truncatedFindingCount: number;
  readonly openBlockers: readonly string[];
  readonly nonClaims: CrossDomainIntegrationNonClaims;
}

export interface CrossDomainBatchValidationResult {
  readonly ok: boolean;
  readonly envelopes: readonly CrossDomainIntegrationEnvelope[];
  readonly findings: readonly CrossDomainIntegrationFinding[];
  readonly truncatedFindingCount: number;
  readonly duplicateEnvelopeCount: number;
  readonly conflictCount: number;
  readonly openBlockers: readonly string[];
  readonly nonClaims: CrossDomainIntegrationNonClaims;
}

// ---------------------------------------------------------------------------
// 4. Pure Internal Helpers (Zero Float, Canonical UTF-16 Order, Deep Freeze)
// ---------------------------------------------------------------------------

const SAFE_ID_RE = /^[A-Za-z0-9._:/-]{1,128}$/;
const STRICT_INT_RE = /^-?\d+$/;
const STRICT_NON_NEG_INT_RE = /^\d+$/;
const SHA256_HEX_RE = /^[a-f0-9]{64}$/;
const CTRL_CHAR_RE = /[\u0000-\u001F\u007F]/;

const VALID_DOMAINS = new Set<string>(Object.values(IntegrationSourceDomain));
const VALID_PAYLOAD_KINDS = new Set<string>(Object.values(DomainPayloadRefKind));
const VALID_EVIDENCE_CONDITIONS = new Set<string>(Object.values(EvidenceCondition));
const VALID_PRESENCE = new Set<string>(['PRESENT', 'EXPLICIT_ZERO', 'MISSING', 'NOT_APPLICABLE']);
const VALID_MONETARY_STATE = new Set<string>([
  'PRESENT',
  'EXPLICIT_ZERO',
  'UNVALUED',
  'MISSING',
  'NOT_APPLICABLE',
]);
const VALID_VERIFICATION = new Set<string>(['VERIFIED', 'UNVERIFIED', 'CONFLICTING']);
const VALID_COMPLETENESS = new Set<string>(['COMPLETE', 'PARTIAL', 'MISSING']);
const VALID_CONSISTENCY = new Set<string>(['CONSISTENT', 'CONFLICTING', 'UNVERIFIED']);
const VALID_VALUATION = new Set<string>([
  'VALUED',
  'PARTIALLY_VALUED',
  'UNVALUED',
  'NOT_APPLICABLE',
]);
const VALID_RECON_STATUS = new Set<string>(['CONSISTENT', 'PARTIAL', 'CONFLICTING', 'UNAVAILABLE']);

function compareCanonical(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function deepFreeze<T>(value: T, seen = new WeakSet<object>()): T {
  if (value === null || typeof value !== 'object') return value;
  const obj = value as object;
  if (seen.has(obj)) return value;
  seen.add(obj);
  for (const key of Object.keys(obj)) {
    deepFreeze((obj as Record<string, unknown>)[key], seen);
  }
  return Object.freeze(value);
}

class FindingCollector {
  private readonly items: CrossDomainIntegrationFinding[] = [];
  private truncated = 0;

  add(
    code: CrossDomainIntegrationFindingCode,
    severity: CrossDomainFindingSeverity,
    field: string,
    envelopeId: string | null,
    explanation: string,
  ): void {
    if (this.items.length >= MAX_INTEGRATION_FINDINGS) {
      this.truncated++;
      return;
    }
    this.items.push(Object.freeze({ code, severity, field, envelopeId, explanation }));
  }

  hasFatal(): boolean {
    return this.items.some((f) => f.severity === 'critical' || f.severity === 'error');
  }

  all(): readonly CrossDomainIntegrationFinding[] {
    return Object.freeze([...this.items]);
  }

  truncatedCount(): number {
    return this.truncated;
  }
}

function inspectObjectSafety(
  root: unknown,
  collector: FindingCollector,
  envelopeId: string | null,
): boolean {
  let nodeCount = 0;
  const active = new WeakSet<object>();

  const walk = (value: unknown, path: string, depth: number): boolean => {
    nodeCount++;
    if (nodeCount > MAX_INTEGRATION_TOTAL_NODES) {
      collector.add(
        CrossDomainIntegrationFindingCode.StructureLimitExceeded,
        'critical',
        path,
        envelopeId,
        `Total node count exceeds ${MAX_INTEGRATION_TOTAL_NODES}.`,
      );
      return false;
    }
    if (depth > MAX_INTEGRATION_NESTING_DEPTH) {
      collector.add(
        CrossDomainIntegrationFindingCode.StructureLimitExceeded,
        'critical',
        path,
        envelopeId,
        `Nesting depth exceeds ${MAX_INTEGRATION_NESTING_DEPTH}.`,
      );
      return false;
    }
    if (value === null || value === undefined) return true;
    const t = typeof value;
    if (t === 'string' || t === 'boolean') return true;
    if (t === 'number') {
      if (!Number.isFinite(value)) {
        collector.add(
          CrossDomainIntegrationFindingCode.UnsafeObjectStructure,
          'critical',
          path,
          envelopeId,
          'Non-finite number is forbidden.',
        );
        return false;
      }
      return true;
    }
    if (t === 'bigint' || t === 'function' || t === 'symbol') {
      collector.add(
        CrossDomainIntegrationFindingCode.UnsafeObjectStructure,
        'critical',
        path,
        envelopeId,
        `Unsupported value type "${t}" (use exact decimal strings for BigInt).`,
      );
      return false;
    }

    if (active.has(value as object)) {
      collector.add(
        CrossDomainIntegrationFindingCode.UnsafeObjectStructure,
        'critical',
        path,
        envelopeId,
        'Circular object reference detected.',
      );
      return false;
    }

    active.add(value as object);
    try {
      if (Array.isArray(value)) {
        if (value.length > MAX_INTEGRATION_COLLECTION_SIZE) {
          collector.add(
            CrossDomainIntegrationFindingCode.CollectionLimitExceeded,
            'critical',
            path,
            envelopeId,
            `Collection length exceeds ${MAX_INTEGRATION_COLLECTION_SIZE}.`,
          );
          return false;
        }
        for (let i = 0; i < value.length; i++) {
          if (!walk(value[i], `${path}[${i}]`, depth + 1)) return false;
        }
        return true;
      }

      if (!isPlainObject(value)) {
        collector.add(
          CrossDomainIntegrationFindingCode.UnsafeObjectStructure,
          'critical',
          path,
          envelopeId,
          'Non-plain object instance is forbidden.',
        );
        return false;
      }

      for (const key of Object.keys(value)) {
        if (FORBIDDEN_PROTOTYPE_KEYS.has(key)) {
          collector.add(
            CrossDomainIntegrationFindingCode.PrototypePollutionKey,
            'critical',
            `${path}.${key}`,
            envelopeId,
            `Forbidden prototype-pollution key "${key}".`,
          );
          return false;
        }
        const desc = Object.getOwnPropertyDescriptor(value, key);
        if (desc && (desc.get || desc.set)) {
          collector.add(
            CrossDomainIntegrationFindingCode.UnsafeObjectStructure,
            'critical',
            `${path}.${key}`,
            envelopeId,
            'Accessor properties (getters/setters) are forbidden.',
          );
          return false;
        }
        if (!walk(value[key], `${path}.${key}`, depth + 1)) return false;
      }
      return true;
    } finally {
      active.delete(value as object);
    }
  };

  return walk(root, '$', 0);
}

function validateSafeId(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  if (!SAFE_ID_RE.test(raw)) return null;
  return raw;
}

function validateSafeText(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_INTEGRATION_TEXT_LENGTH) return null;
  if (CTRL_CHAR_RE.test(trimmed)) return null;
  return trimmed;
}

// ---------------------------------------------------------------------------
// 5. Single-Envelope Validator (Pure, Fail-Closed, Zero Side Effects)
// ---------------------------------------------------------------------------

export function validateCrossDomainIntegrationEnvelope(
  rawInput: unknown,
  options: CrossDomainIntegrationValidationOptions = {},
): CrossDomainEnvelopeValidationResult {
  const collector = new FindingCollector();

  const preliminaryId =
    isPlainObject(rawInput) && typeof rawInput.envelopeId === 'string'
      ? rawInput.envelopeId.slice(0, 128)
      : null;

  if (!inspectObjectSafety(rawInput, collector, preliminaryId)) {
    return deepFreeze({
      ok: false,
      envelope: null,
      findings: collector.all(),
      truncatedFindingCount: collector.truncatedCount(),
      openBlockers: PRESERVED_OPEN_BLOCKERS,
      nonClaims: CROSS_DOMAIN_INTEGRATION_NON_CLAIMS,
    });
  }

  if (!isPlainObject(rawInput)) {
    collector.add(
      CrossDomainIntegrationFindingCode.MalformedInput,
      'critical',
      '$',
      null,
      'Integration envelope must be a plain object.',
    );
    return deepFreeze({
      ok: false,
      envelope: null,
      findings: collector.all(),
      truncatedFindingCount: collector.truncatedCount(),
      openBlockers: PRESERVED_OPEN_BLOCKERS,
      nonClaims: CROSS_DOMAIN_INTEGRATION_NON_CLAIMS,
    });
  }

  // 1. Contract version (strict)
  if (rawInput.contractVersion !== CROSS_DOMAIN_INTEGRATION_CONTRACT_VERSION) {
    collector.add(
      CrossDomainIntegrationFindingCode.UnsupportedContractVersion,
      'critical',
      'contractVersion',
      preliminaryId,
      `Unsupported contractVersion; expected "${CROSS_DOMAIN_INTEGRATION_CONTRACT_VERSION}".`,
    );
  }

  // 2. Envelope ID
  const envelopeId = validateSafeId(rawInput.envelopeId);
  if (!envelopeId) {
    collector.add(
      CrossDomainIntegrationFindingCode.InvalidIdentifier,
      'critical',
      'envelopeId',
      preliminaryId,
      'envelopeId must match strict safe identifier rules.',
    );
  }

  // 3. Trusted tenant context (fail closed)
  const tenantCtx = options.tenantContext ?? null;
  let verifiedTenantId: TenantId | null = null;
  if (!tenantCtx || typeof tenantCtx !== 'object') {
    collector.add(
      CrossDomainIntegrationFindingCode.MissingTenantContext,
      'critical',
      'options.tenantContext',
      envelopeId,
      'Verified auth_token TenantContext is required.',
    );
  } else if (
    tenantCtx.source !== 'auth_token' ||
    tenantCtx.isolationMode !== 'strict_row_scoped' ||
    !validateSafeId(tenantCtx.tenantId)
  ) {
    collector.add(
      CrossDomainIntegrationFindingCode.UntrustedTenantContext,
      'critical',
      'options.tenantContext',
      envelopeId,
      'TenantContext must come from auth_token with strict_row_scoped isolation.',
    );
  } else {
    verifiedTenantId = tenantCtx.tenantId;
  }

  const rawTenantId = validateSafeId(rawInput.tenantId);
  if (!rawTenantId) {
    collector.add(
      CrossDomainIntegrationFindingCode.InvalidIdentifier,
      'critical',
      'tenantId',
      envelopeId,
      'Envelope tenantId is required and must be a valid identifier.',
    );
  } else if (verifiedTenantId && rawTenantId !== verifiedTenantId) {
    collector.add(
      CrossDomainIntegrationFindingCode.CrossTenantReference,
      'critical',
      'tenantId',
      envelopeId,
      'Envelope tenantId does not match verified auth_token TenantContext.',
    );
  }

  // 4. Warehouse scope & MW-GAP-10 allowlist enforcement (never inferred)
  const requireWh = options.requireExplicitWarehouseScope !== false;
  let authorizationState: IntegrationAuthorizationState = 'UNVERIFIED';
  const rawWhScope = rawInput.warehouseScope;
  let normalizedWhScope: NormalizedIntegrationWarehouseScope = {
    status: 'NOT_PROVIDED',
    warehouseIds: [],
  };

  if (!isPlainObject(rawWhScope)) {
    collector.add(
      CrossDomainIntegrationFindingCode.MissingWarehouseScope,
      'critical',
      'warehouseScope',
      envelopeId,
      'warehouseScope object is required; warehouse scope is never inferred.',
    );
    authorizationState = 'UNAUTHORIZED';
  } else {
    const scopeStatus = rawWhScope.status;
    if (scopeStatus === 'NOT_PROVIDED' || scopeStatus === 'UNAVAILABLE') {
      normalizedWhScope = { status: scopeStatus, warehouseIds: [] };
      if (requireWh) {
        collector.add(
          CrossDomainIntegrationFindingCode.MissingWarehouseScope,
          'critical',
          'warehouseScope',
          envelopeId,
          `Warehouse scope is ${scopeStatus}; refusing to infer default or allow-all warehouse access.`,
        );
        authorizationState = 'UNAUTHORIZED';
      }
    } else if (scopeStatus === 'EXPLICIT_SCOPED') {
      const rawIds = rawWhScope.warehouseIds;
      if (!Array.isArray(rawIds) || rawIds.length === 0) {
        collector.add(
          CrossDomainIntegrationFindingCode.MissingWarehouseScope,
          'critical',
          'warehouseScope.warehouseIds',
          envelopeId,
          'EXPLICIT_SCOPED requires a non-empty warehouseIds array.',
        );
        authorizationState = 'UNAUTHORIZED';
      } else {
        const validWhIds: WarehouseId[] = [];
        const seenWh = new Set<string>();
        for (let i = 0; i < rawIds.length; i++) {
          const whCheck = validateWarehouseId(rawIds[i], `warehouseScope.warehouseIds[${i}]`);
          if (!whCheck.valid) {
            collector.add(
              CrossDomainIntegrationFindingCode.InvalidWarehouseId,
              'critical',
              `warehouseScope.warehouseIds[${i}]`,
              envelopeId,
              'Invalid WarehouseId.',
            );
          } else if (!seenWh.has(whCheck.value)) {
            seenWh.add(whCheck.value);
            validWhIds.push(whCheck.value);
          }
        }
        validWhIds.sort(compareCanonical);
        normalizedWhScope = { status: 'EXPLICIT_SCOPED', warehouseIds: validWhIds };

        // MW-GAP-10 allowlist verification
        const grant = options.warehouseAccessGrant ?? null;
        if (!grant || grant.status !== 'explicit_allowlist' || grant.source !== 'server_verified_allowlist') {
          collector.add(
            CrossDomainIntegrationFindingCode.WarehouseAccessUnavailable,
            'critical',
            'options.warehouseAccessGrant',
            envelopeId,
            'Server-verified MW-GAP-10 WarehouseAccessGrant allowlist is unavailable.',
          );
          authorizationState = 'UNAUTHORIZED';
        } else if (verifiedTenantId && grant.tenantId !== verifiedTenantId) {
          collector.add(
            CrossDomainIntegrationFindingCode.CrossTenantReference,
            'critical',
            'options.warehouseAccessGrant.tenantId',
            envelopeId,
            'WarehouseAccessGrant tenantId does not match verified TenantContext.',
          );
          authorizationState = 'UNAUTHORIZED';
        } else {
          const allowed = new Set<string>(grant.allowedWarehouseIds);
          let allAllowed = true;
          for (const whId of validWhIds) {
            if (!allowed.has(whId)) {
              allAllowed = false;
              collector.add(
                CrossDomainIntegrationFindingCode.WarehouseAccessDenied,
                'critical',
                'warehouseScope.warehouseIds',
                envelopeId,
                `Warehouse "${whId}" is not in the server-verified allowlist.`,
              );
            }
          }
          authorizationState = allAllowed && !collector.hasFatal() ? 'AUTHORIZED' : 'UNAUTHORIZED';
        }
      }
    } else {
      collector.add(
        CrossDomainIntegrationFindingCode.MalformedInput,
        'critical',
        'warehouseScope.status',
        envelopeId,
        'warehouseScope.status must be EXPLICIT_SCOPED, NOT_PROVIDED, or UNAVAILABLE.',
      );
      authorizationState = 'UNAUTHORIZED';
    }
  }

  // 5. Source domain & authority
  const rawDomain = rawInput.sourceDomain;
  const sourceDomain =
    typeof rawDomain === 'string' && VALID_DOMAINS.has(rawDomain)
      ? (rawDomain as IntegrationSourceDomain)
      : null;
  if (!sourceDomain) {
    collector.add(
      CrossDomainIntegrationFindingCode.UnsupportedSourceDomain,
      'critical',
      'sourceDomain',
      envelopeId,
      'Unsupported sourceDomain.',
    );
  }
  const sourceAuthority = validateSafeText(rawInput.sourceAuthority);
  if (!sourceAuthority) {
    collector.add(
      CrossDomainIntegrationFindingCode.MalformedInput,
      'error',
      'sourceAuthority',
      envelopeId,
      'sourceAuthority is required.',
    );
  }

  // 6. Source reference
  const rawRef = rawInput.sourceReference;
  let sourceReference: NormalizedIntegrationSourceReference | null = null;
  if (!isPlainObject(rawRef)) {
    collector.add(
      CrossDomainIntegrationFindingCode.MissingSourceReference,
      'critical',
      'sourceReference',
      envelopeId,
      'sourceReference object is required.',
    );
  } else {
    const sourceRefId = validateSafeId(rawRef.sourceRefId);
    const sourceSchemaVersion = validateSafeId(rawRef.sourceSchemaVersion);
    const snapshotId =
      rawRef.snapshotId === undefined || rawRef.snapshotId === null
        ? null
        : validateSafeId(rawRef.snapshotId);
    const ledgerSequence =
      rawRef.ledgerSequence === undefined || rawRef.ledgerSequence === null
        ? null
        : typeof rawRef.ledgerSequence === 'string' && STRICT_NON_NEG_INT_RE.test(rawRef.ledgerSequence)
          ? rawRef.ledgerSequence
          : null;
    const condition =
      typeof rawRef.condition === 'string' && VALID_EVIDENCE_CONDITIONS.has(rawRef.condition)
        ? (rawRef.condition as EvidenceCondition)
        : null;

    if (!sourceRefId) {
      collector.add(
        CrossDomainIntegrationFindingCode.MissingSourceReference,
        'critical',
        'sourceReference.sourceRefId',
        envelopeId,
        'sourceReference.sourceRefId must be a valid identifier.',
      );
    }
    if (!sourceSchemaVersion) {
      collector.add(
        CrossDomainIntegrationFindingCode.MissingSourceReference,
        'critical',
        'sourceReference.sourceSchemaVersion',
        envelopeId,
        'sourceReference.sourceSchemaVersion is required.',
      );
    }
    if (
      rawRef.ledgerSequence !== undefined &&
      rawRef.ledgerSequence !== null &&
      ledgerSequence === null
    ) {
      collector.add(
        CrossDomainIntegrationFindingCode.InvalidQuantityValue,
        'error',
        'sourceReference.ledgerSequence',
        envelopeId,
        'ledgerSequence must be a non-negative integer string.',
      );
    }
    if (!condition) {
      collector.add(
        CrossDomainIntegrationFindingCode.MalformedInput,
        'error',
        'sourceReference.condition',
        envelopeId,
        'sourceReference.condition must be a valid EvidenceCondition.',
      );
    }
    if (sourceRefId && sourceSchemaVersion && condition) {
      sourceReference = {
        sourceRefId,
        sourceSchemaVersion,
        snapshotId,
        ledgerSequence,
        condition,
      };
    }
  }

  // 7. Identity (optional fields; never invented)
  const rawId = rawInput.identity;
  let identity: NormalizedIntegrationIdentity = {
    productId: null,
    baseUnitId: null,
    batchId: null,
  };
  if (rawId !== undefined && rawId !== null) {
    if (!isPlainObject(rawId)) {
      collector.add(
        CrossDomainIntegrationFindingCode.MalformedInput,
        'error',
        'identity',
        envelopeId,
        'identity must be a plain object when provided.',
      );
    } else {
      const productId =
        rawId.productId === undefined || rawId.productId === null
          ? null
          : (validateSafeId(rawId.productId) as ProductId | null);
      if (rawId.productId !== undefined && rawId.productId !== null && !productId) {
        collector.add(
          CrossDomainIntegrationFindingCode.InvalidIdentifier,
          'error',
          'identity.productId',
          envelopeId,
          'Invalid productId.',
        );
      }
      const baseUnitId =
        rawId.baseUnitId === undefined || rawId.baseUnitId === null
          ? null
          : (validateSafeId(rawId.baseUnitId) as UnitId | null);
      if (rawId.baseUnitId !== undefined && rawId.baseUnitId !== null && !baseUnitId) {
        collector.add(
          CrossDomainIntegrationFindingCode.InvalidIdentifier,
          'error',
          'identity.baseUnitId',
          envelopeId,
          'Invalid baseUnitId.',
        );
      }
      let batchId: BatchId | null = null;
      if (rawId.batchId !== undefined && rawId.batchId !== null) {
        const bRes = validateBatchIdentifierStrict(rawId.batchId, 'identity.batchId');
        if (!bRes.valid) {
          collector.add(
            CrossDomainIntegrationFindingCode.InvalidBatchId,
            'error',
            'identity.batchId',
            envelopeId,
            'Invalid batchId.',
          );
        } else {
          batchId = bRes.value as BatchId;
        }
      }
      identity = { productId, baseUnitId, batchId };
    }
  }

  // 8. Temporal & freshness (zero Date.now())
  const rawTemp = rawInput.temporal;
  let effectiveAt: NormalizedTimestamp | null = null;
  let observedAt: NormalizedTimestamp | null = null;
  let recordedAt: NormalizedTimestamp | null = null;

  const parseOptTs = (val: unknown, field: string): NormalizedTimestamp | null => {
    if (val === undefined || val === null) return null;
    if (typeof val !== 'string') {
      collector.add(
        CrossDomainIntegrationFindingCode.InvalidTimestamp,
        'error',
        field,
        envelopeId,
        `${field} must be an ISO-8601 UTC timestamp string.`,
      );
      return null;
    }
    const parsed = parseStrictIsoTimestamp(val, field);
    if (!parsed.valid) {
      collector.add(
        CrossDomainIntegrationFindingCode.InvalidTimestamp,
        'error',
        field,
        envelopeId,
        `Invalid ISO-8601 timestamp for ${field}.`,
      );
      return null;
    }
    return parsed.value;
  };

  if (rawTemp !== undefined && rawTemp !== null) {
    if (!isPlainObject(rawTemp)) {
      collector.add(
        CrossDomainIntegrationFindingCode.MalformedInput,
        'error',
        'temporal',
        envelopeId,
        'temporal must be a plain object when provided.',
      );
    } else {
      effectiveAt = parseOptTs(rawTemp.effectiveAt, 'temporal.effectiveAt');
      observedAt = parseOptTs(rawTemp.observedAt, 'temporal.observedAt');
      recordedAt = parseOptTs(rawTemp.recordedAt, 'temporal.recordedAt');
    }
  }

  if (effectiveAt && observedAt && effectiveAt.epochMs > observedAt.epochMs) {
    collector.add(
      CrossDomainIntegrationFindingCode.InconsistentTemporalOrder,
      'error',
      'temporal',
      envelopeId,
      'effectiveAt cannot be later than observedAt.',
    );
  }
  if (observedAt && recordedAt && observedAt.epochMs > recordedAt.epochMs) {
    collector.add(
      CrossDomainIntegrationFindingCode.InconsistentTemporalOrder,
      'error',
      'temporal',
      envelopeId,
      'observedAt cannot be later than recordedAt.',
    );
  }

  const targetTs = observedAt ?? recordedAt ?? effectiveAt;
  let freshness: FreshnessStatus = 'MISSING_TIMESTAMP';
  if (targetTs) {
    if (options.referenceTime === undefined || options.referenceTime === null) {
      freshness = 'UNVERIFIED_NO_REFERENCE_TIME';
    } else {
      const refParsed = parseStrictIsoTimestamp(options.referenceTime, 'options.referenceTime');
      const maxAge = options.maxAgeMs;
      if (!refParsed.valid || typeof maxAge !== 'number' || !Number.isFinite(maxAge) || maxAge < 0) {
        collector.add(
          CrossDomainIntegrationFindingCode.InvalidTimestamp,
          'error',
          'options.referenceTime',
          envelopeId,
          'Invalid referenceTime or maxAgeMs.',
        );
        freshness = 'UNVERIFIED_NO_REFERENCE_TIME';
      } else if (targetTs.epochMs > refParsed.value.epochMs) {
        freshness = 'FUTURE_DATED';
        collector.add(
          CrossDomainIntegrationFindingCode.FutureDatedEvidence,
          'warning',
          'temporal',
          envelopeId,
          'Evidence timestamp is in the future relative to referenceTime.',
        );
      } else if (refParsed.value.epochMs - targetTs.epochMs > maxAge) {
        freshness = 'STALE';
        collector.add(
          CrossDomainIntegrationFindingCode.StaleEvidence,
          'warning',
          'temporal',
          envelopeId,
          'Evidence timestamp exceeds maxAgeMs relative to referenceTime.',
        );
      } else {
        freshness = 'FRESH';
      }
    }
  }

  // 9. Exact semantic dimensions
  const rawDims = rawInput.evidenceDimensions;
  let presence: IntegrationPresenceState = 'MISSING';
  let verification: IntegrationVerificationState = 'UNVERIFIED';
  let completeness: IntegrationCompletenessState = 'MISSING';
  let consistency: IntegrationConsistencyState = 'UNVERIFIED';
  let valuation: IntegrationValuationState = 'NOT_APPLICABLE';

  if (!isPlainObject(rawDims)) {
    collector.add(
      CrossDomainIntegrationFindingCode.MalformedInput,
      'critical',
      'evidenceDimensions',
      envelopeId,
      'evidenceDimensions object is required.',
    );
  } else {
    if (typeof rawDims.presence === 'string' && VALID_PRESENCE.has(rawDims.presence)) {
      presence = rawDims.presence as IntegrationPresenceState;
    } else {
      collector.add(
        CrossDomainIntegrationFindingCode.MalformedInput,
        'error',
        'evidenceDimensions.presence',
        envelopeId,
        'Invalid presence state.',
      );
    }
    if (typeof rawDims.verification === 'string' && VALID_VERIFICATION.has(rawDims.verification)) {
      verification = rawDims.verification as IntegrationVerificationState;
    } else {
      collector.add(
        CrossDomainIntegrationFindingCode.MalformedInput,
        'error',
        'evidenceDimensions.verification',
        envelopeId,
        'Invalid verification state.',
      );
    }
    if (typeof rawDims.completeness === 'string' && VALID_COMPLETENESS.has(rawDims.completeness)) {
      completeness = rawDims.completeness as IntegrationCompletenessState;
    } else {
      collector.add(
        CrossDomainIntegrationFindingCode.MalformedInput,
        'error',
        'evidenceDimensions.completeness',
        envelopeId,
        'Invalid completeness state.',
      );
    }
    if (typeof rawDims.consistency === 'string' && VALID_CONSISTENCY.has(rawDims.consistency)) {
      consistency = rawDims.consistency as IntegrationConsistencyState;
    } else {
      collector.add(
        CrossDomainIntegrationFindingCode.MalformedInput,
        'error',
        'evidenceDimensions.consistency',
        envelopeId,
        'Invalid consistency state.',
      );
    }
    if (typeof rawDims.valuation === 'string' && VALID_VALUATION.has(rawDims.valuation)) {
      valuation = rawDims.valuation as IntegrationValuationState;
    } else {
      collector.add(
        CrossDomainIntegrationFindingCode.MalformedInput,
        'error',
        'evidenceDimensions.valuation',
        envelopeId,
        'Invalid valuation state.',
      );
    }

    if (verification === 'VERIFIED' && consistency === 'CONFLICTING') {
      collector.add(
        CrossDomainIntegrationFindingCode.DimensionContradiction,
        'error',
        'evidenceDimensions',
        envelopeId,
        'Conflicting evidence cannot simultaneously be marked VERIFIED.',
      );
    }
    if (presence === 'MISSING' && completeness === 'COMPLETE') {
      collector.add(
        CrossDomainIntegrationFindingCode.DimensionContradiction,
        'error',
        'evidenceDimensions',
        envelopeId,
        'MISSING evidence cannot simultaneously be marked COMPLETE.',
      );
    }
  }

  // 10. Exact BigInt quantities (missing vs explicit zero strictly separated)
  const quantities: NormalizedIntegrationQuantityRef[] = [];
  if (rawInput.quantities !== undefined && rawInput.quantities !== null) {
    if (!Array.isArray(rawInput.quantities)) {
      collector.add(
        CrossDomainIntegrationFindingCode.MalformedInput,
        'error',
        'quantities',
        envelopeId,
        'quantities must be an array.',
      );
    } else {
      for (let i = 0; i < rawInput.quantities.length; i++) {
        const q = rawInput.quantities[i];
        const fp = `quantities[${i}]`;
        if (!isPlainObject(q)) {
          collector.add(
            CrossDomainIntegrationFindingCode.MalformedInput,
            'error',
            fp,
            envelopeId,
            'Quantity reference must be a plain object.',
          );
          continue;
        }
        const label = validateSafeText(q.label);
        const state =
          typeof q.state === 'string' && VALID_PRESENCE.has(q.state)
            ? (q.state as IntegrationPresenceState)
            : null;
        if (!label || !state) {
          collector.add(
            CrossDomainIntegrationFindingCode.InvalidQuantityValue,
            'error',
            fp,
            envelopeId,
            'Quantity reference requires valid label and state.',
          );
          continue;
        }
        const unitId =
          q.unitId === undefined || q.unitId === null
            ? null
            : (validateSafeId(q.unitId) as UnitId | null);
        if (state === 'MISSING' || state === 'NOT_APPLICABLE') {
          if (q.scaledInteger !== undefined && q.scaledInteger !== null) {
            collector.add(
              CrossDomainIntegrationFindingCode.MissingVsZeroViolation,
              'error',
              fp,
              envelopeId,
              `${state} quantity must have scaledInteger: null (never coerced to zero).`,
            );
            continue;
          }
          quantities.push({
            label,
            state,
            scaledInteger: null,
            scale: QUANTITY_SCALE,
            unitId,
            isExplicitZero: false,
          });
        } else {
          if (typeof q.scaledInteger !== 'string' || !STRICT_INT_RE.test(q.scaledInteger)) {
            collector.add(
              CrossDomainIntegrationFindingCode.InvalidQuantityValue,
              'error',
              `${fp}.scaledInteger`,
              envelopeId,
              'scaledInteger must be an exact integer string.',
            );
            continue;
          }
          const bi = BigInt(q.scaledInteger);
          if (bi > MAX_INVENTORY_SCALED_QUANTITY || bi < -MAX_INVENTORY_SCALED_QUANTITY) {
            collector.add(
              CrossDomainIntegrationFindingCode.InvalidQuantityValue,
              'error',
              `${fp}.scaledInteger`,
              envelopeId,
              'Quantity exceeds MAX_INVENTORY_SCALED_QUANTITY.',
            );
            continue;
          }
          if (state === 'EXPLICIT_ZERO' && bi !== 0n) {
            collector.add(
              CrossDomainIntegrationFindingCode.MissingVsZeroViolation,
              'error',
              `${fp}.scaledInteger`,
              envelopeId,
              'EXPLICIT_ZERO quantity must equal "0".',
            );
            continue;
          }
          quantities.push({
            label,
            state,
            scaledInteger: bi.toString(),
            scale: QUANTITY_SCALE,
            unitId,
            isExplicitZero: bi === 0n && state === 'EXPLICIT_ZERO',
          });
        }
      }
      quantities.sort((a, b) => compareCanonical(a.label, b.label));
    }
  }

  // 11. Exact BigInt monetary amounts (unvalued/missing vs explicit zero separated)
  const monetaryAmounts: NormalizedIntegrationMonetaryRef[] = [];
  if (rawInput.monetaryAmounts !== undefined && rawInput.monetaryAmounts !== null) {
    if (!Array.isArray(rawInput.monetaryAmounts)) {
      collector.add(
        CrossDomainIntegrationFindingCode.MalformedInput,
        'error',
        'monetaryAmounts',
        envelopeId,
        'monetaryAmounts must be an array.',
      );
    } else {
      for (let i = 0; i < rawInput.monetaryAmounts.length; i++) {
        const m = rawInput.monetaryAmounts[i];
        const fp = `monetaryAmounts[${i}]`;
        if (!isPlainObject(m)) {
          collector.add(
            CrossDomainIntegrationFindingCode.MalformedInput,
            'error',
            fp,
            envelopeId,
            'Monetary reference must be a plain object.',
          );
          continue;
        }
        const label = validateSafeText(m.label);
        const state =
          typeof m.state === 'string' && VALID_MONETARY_STATE.has(m.state)
            ? (m.state as NormalizedIntegrationMonetaryRef['state'])
            : null;
        if (!label || !state) {
          collector.add(
            CrossDomainIntegrationFindingCode.InvalidMonetaryValue,
            'error',
            fp,
            envelopeId,
            'Monetary reference requires valid label and state.',
          );
          continue;
        }
        if (state === 'MISSING' || state === 'UNVALUED' || state === 'NOT_APPLICABLE') {
          if (m.paisaInteger !== undefined && m.paisaInteger !== null) {
            collector.add(
              CrossDomainIntegrationFindingCode.MissingVsZeroViolation,
              'error',
              fp,
              envelopeId,
              `${state} monetary amount must have paisaInteger: null (never substituted with zero).`,
            );
            continue;
          }
          monetaryAmounts.push({
            label,
            state,
            paisaInteger: null,
            scale: PAISA_PER_UNIT,
            currency:
              m.currency === SUPPORTED_COST_CURRENCY ? SUPPORTED_COST_CURRENCY : null,
            isExplicitZero: false,
          });
        } else {
          if (m.currency !== SUPPORTED_COST_CURRENCY) {
            collector.add(
              CrossDomainIntegrationFindingCode.UnsupportedCurrency,
              'error',
              `${fp}.currency`,
              envelopeId,
              `Only "${SUPPORTED_COST_CURRENCY}" is currently supported.`,
            );
            continue;
          }
          if (typeof m.paisaInteger !== 'string' || !STRICT_INT_RE.test(m.paisaInteger)) {
            collector.add(
              CrossDomainIntegrationFindingCode.InvalidMonetaryValue,
              'error',
              `${fp}.paisaInteger`,
              envelopeId,
              'paisaInteger must be an exact integer string.',
            );
            continue;
          }
          const bi = BigInt(m.paisaInteger);
          if (bi > MAX_COST_PAISA || bi < -MAX_COST_PAISA) {
            collector.add(
              CrossDomainIntegrationFindingCode.MonetaryOverflow,
              'error',
              `${fp}.paisaInteger`,
              envelopeId,
              'Monetary value exceeds MAX_COST_PAISA.',
            );
            continue;
          }
          if (state === 'EXPLICIT_ZERO' && bi !== 0n) {
            collector.add(
              CrossDomainIntegrationFindingCode.MissingVsZeroViolation,
              'error',
              `${fp}.paisaInteger`,
              envelopeId,
              'EXPLICIT_ZERO monetary amount must equal "0".',
            );
            continue;
          }
          monetaryAmounts.push({
            label,
            state,
            paisaInteger: bi.toString(),
            scale: PAISA_PER_UNIT,
            currency: SUPPORTED_COST_CURRENCY,
            isExplicitZero: bi === 0n && state === 'EXPLICIT_ZERO',
          });
        }
      }
      monetaryAmounts.sort((a, b) => compareCanonical(a.label, b.label));
    }
  }

  // 12. Reconciliation refs (pointers only — zero recomputation)
  const reconciliationRefs: NormalizedIntegrationReconciliationRef[] = [];
  if (rawInput.reconciliationRefs !== undefined && rawInput.reconciliationRefs !== null) {
    if (!Array.isArray(rawInput.reconciliationRefs)) {
      collector.add(
        CrossDomainIntegrationFindingCode.InvalidReconciliationRef,
        'error',
        'reconciliationRefs',
        envelopeId,
        'reconciliationRefs must be an array.',
      );
    } else {
      for (let i = 0; i < rawInput.reconciliationRefs.length; i++) {
        const r = rawInput.reconciliationRefs[i];
        const fp = `reconciliationRefs[${i}]`;
        if (!isPlainObject(r)) {
          collector.add(
            CrossDomainIntegrationFindingCode.InvalidReconciliationRef,
            'error',
            fp,
            envelopeId,
            'Reconciliation ref must be a plain object.',
          );
          continue;
        }
        const dom =
          typeof r.domain === 'string' && VALID_DOMAINS.has(r.domain)
            ? (r.domain as IntegrationSourceDomain)
            : null;
        const refId = validateSafeId(r.refId);
        const status =
          typeof r.status === 'string' && VALID_RECON_STATUS.has(r.status)
            ? (r.status as NormalizedIntegrationReconciliationRef['status'])
            : null;
        if (!dom || !refId || !status) {
          collector.add(
            CrossDomainIntegrationFindingCode.InvalidReconciliationRef,
            'error',
            fp,
            envelopeId,
            'Reconciliation ref requires valid domain, refId, and status.',
          );
          continue;
        }
        const checkOptQty = (v: unknown, fName: string): string | null => {
          if (v === undefined || v === null) return null;
          if (typeof v !== 'string') {
            collector.add(
              CrossDomainIntegrationFindingCode.InvalidQuantityValue,
              'error',
              fName,
              envelopeId,
              `${fName} must be an integer string.`,
            );
            return null;
          }
          if (STRICT_INT_RE.test(v)) return BigInt(v).toString();
          const parsed = parseInventoryScaledQuantity(v);
          if (!parsed.valid) {
            collector.add(
              CrossDomainIntegrationFindingCode.InvalidQuantityValue,
              'error',
              fName,
              envelopeId,
              `Invalid scaled quantity for ${fName}.`,
            );
            return null;
          }
          return parsed.value.toString();
        };
        reconciliationRefs.push({
          domain: dom,
          refId,
          status,
          expectedQtyScaled: checkOptQty(r.expectedQtyScaled, `${fp}.expectedQtyScaled`),
          observedQtyScaled: checkOptQty(r.observedQtyScaled, `${fp}.observedQtyScaled`),
          deltaQtyScaled: checkOptQty(r.deltaQtyScaled, `${fp}.deltaQtyScaled`),
        });
      }
      reconciliationRefs.sort((a, b) => compareCanonical(`${a.domain}:${a.refId}`, `${b.domain}:${b.refId}`));
    }
  }

  // 13. Domain-specific payload ref & schema version check
  const rawPayloadRef = rawInput.domainPayloadRef;
  let domainPayloadRef: NormalizedDomainPayloadRef | null = null;
  if (!isPlainObject(rawPayloadRef)) {
    collector.add(
      CrossDomainIntegrationFindingCode.DomainPayloadMismatch,
      'critical',
      'domainPayloadRef',
      envelopeId,
      'domainPayloadRef is required.',
    );
  } else {
    const refKind =
      typeof rawPayloadRef.refKind === 'string' && VALID_PAYLOAD_KINDS.has(rawPayloadRef.refKind)
        ? (rawPayloadRef.refKind as DomainPayloadRefKind)
        : null;
    const schemaVersion = validateSafeId(rawPayloadRef.schemaVersion);
    const payloadRefId = validateSafeId(rawPayloadRef.payloadRefId);
    const isPersisted = rawPayloadRef.isPersisted;

    if (!refKind) {
      collector.add(
        CrossDomainIntegrationFindingCode.DomainPayloadMismatch,
        'critical',
        'domainPayloadRef.refKind',
        envelopeId,
        'Unsupported domainPayloadRef.refKind.',
      );
    } else if (sourceDomain && PAYLOAD_KIND_EXPECTED_DOMAIN[refKind] !== sourceDomain) {
      collector.add(
        CrossDomainIntegrationFindingCode.DomainPayloadMismatch,
        'critical',
        'domainPayloadRef.refKind',
        envelopeId,
        `Payload refKind "${refKind}" belongs to "${PAYLOAD_KIND_EXPECTED_DOMAIN[refKind]}", not "${sourceDomain}".`,
      );
    }

    if (!schemaVersion || (refKind && !PAYLOAD_KIND_SCHEMA_VERSIONS[refKind].includes(schemaVersion))) {
      collector.add(
        CrossDomainIntegrationFindingCode.UnsupportedPayloadSchemaVersion,
        'critical',
        'domainPayloadRef.schemaVersion',
        envelopeId,
        `Unsupported payload schemaVersion "${String(rawPayloadRef.schemaVersion)}" for refKind "${String(rawPayloadRef.refKind)}".`,
      );
    }
    if (!payloadRefId) {
      collector.add(
        CrossDomainIntegrationFindingCode.InvalidIdentifier,
        'error',
        'domainPayloadRef.payloadRefId',
        envelopeId,
        'domainPayloadRef.payloadRefId is required.',
      );
    }
    if (isPersisted !== false) {
      collector.add(
        CrossDomainIntegrationFindingCode.MalformedInput,
        'critical',
        'domainPayloadRef.isPersisted',
        envelopeId,
        'domainPayloadRef.isPersisted must be strictly false in P3.10.2 non-persistent contracts.',
      );
    }

    let digestSha256Hex: string | null = null;
    if (rawPayloadRef.digestSha256Hex !== undefined && rawPayloadRef.digestSha256Hex !== null) {
      if (
        typeof rawPayloadRef.digestSha256Hex !== 'string' ||
        !SHA256_HEX_RE.test(rawPayloadRef.digestSha256Hex)
      ) {
        collector.add(
          CrossDomainIntegrationFindingCode.InvalidDigestFormat,
          'error',
          'domainPayloadRef.digestSha256Hex',
          envelopeId,
          'digestSha256Hex must be 64 lowercase hexadecimal characters.',
        );
      } else {
        digestSha256Hex = rawPayloadRef.digestSha256Hex;
      }
    }

    if (refKind && schemaVersion && payloadRefId && isPersisted === false) {
      domainPayloadRef = {
        refKind,
        schemaVersion,
        payloadRefId,
        digestSha256Hex,
        isPersisted: false,
      };
    }
  }

  // 14. Limitations (preserve source caveats cleanly)
  const limitations: string[] = [];
  if (Array.isArray(rawInput.limitations)) {
    const seen = new Set<string>();
    for (const item of rawInput.limitations) {
      const text = validateSafeText(item);
      if (text && !seen.has(text)) {
        seen.add(text);
        limitations.push(text);
      }
    }
    limitations.sort(compareCanonical);
  }

  if (
    collector.hasFatal() ||
    !envelopeId ||
    !verifiedTenantId ||
    !sourceDomain ||
    !sourceAuthority ||
    !sourceReference ||
    !domainPayloadRef
  ) {
    return deepFreeze({
      ok: false,
      envelope: null,
      findings: collector.all(),
      truncatedFindingCount: collector.truncatedCount(),
      openBlockers: PRESERVED_OPEN_BLOCKERS,
      nonClaims: CROSS_DOMAIN_INTEGRATION_NON_CLAIMS,
    });
  }

  const normalized: CrossDomainIntegrationEnvelope = {
    contractVersion: CROSS_DOMAIN_INTEGRATION_CONTRACT_VERSION,
    envelopeId,
    tenantId: verifiedTenantId,
    tenantIdentitySource: 'auth_token',
    warehouseScope: normalizedWhScope,
    sourceDomain,
    sourceAuthority,
    sourceReference,
    identity,
    temporal: { effectiveAt, observedAt, recordedAt },
    evidenceDimensions: {
      authorization: authorizationState,
      presence,
      verification,
      completeness,
      freshness,
      consistency,
      valuation,
    },
    quantities,
    monetaryAmounts,
    reconciliationRefs,
    domainPayloadRef,
    limitations,
    unsupportedSourceGaps: UNSUPPORTED_SOURCE_FIELDS_AND_GAPS,
    nonClaims: CROSS_DOMAIN_INTEGRATION_NON_CLAIMS,
  };

  return deepFreeze({
    ok: true,
    envelope: normalized,
    findings: collector.all(),
    truncatedFindingCount: collector.truncatedCount(),
    openBlockers: PRESERVED_OPEN_BLOCKERS,
    nonClaims: CROSS_DOMAIN_INTEGRATION_NON_CLAIMS,
  });
}

// ---------------------------------------------------------------------------
// 6. Batch Envelope Validator (Duplicate & Conflict Detection, Deterministic)
// ---------------------------------------------------------------------------

function evidenceConflictKey(env: CrossDomainIntegrationEnvelope): string {
  return [
    env.tenantId,
    env.sourceDomain,
    env.sourceReference.sourceRefId,
    env.domainPayloadRef.refKind,
    env.identity.productId ?? '',
    env.identity.batchId ?? '',
    env.warehouseScope.warehouseIds.join(','),
  ].join('|');
}

function evidenceValueSignature(env: CrossDomainIntegrationEnvelope): string {
  return JSON.stringify({
    quantities: env.quantities.map((q) => [q.label, q.state, q.scaledInteger]),
    monetary: env.monetaryAmounts.map((m) => [m.label, m.state, m.paisaInteger, m.currency]),
    observedAt: env.temporal.observedAt?.utc ?? null,
    digest: env.domainPayloadRef.digestSha256Hex,
  });
}

export function validateCrossDomainIntegrationEnvelopes(
  rawEnvelopes: unknown,
  options: CrossDomainIntegrationValidationOptions = {},
): CrossDomainBatchValidationResult {
  const collector = new FindingCollector();

  if (!Array.isArray(rawEnvelopes)) {
    collector.add(
      CrossDomainIntegrationFindingCode.MalformedInput,
      'critical',
      '$',
      null,
      'Expected an array of integration envelopes.',
    );
    return deepFreeze({
      ok: false,
      envelopes: [],
      findings: collector.all(),
      truncatedFindingCount: collector.truncatedCount(),
      duplicateEnvelopeCount: 0,
      conflictCount: 0,
      openBlockers: PRESERVED_OPEN_BLOCKERS,
      nonClaims: CROSS_DOMAIN_INTEGRATION_NON_CLAIMS,
    });
  }

  if (rawEnvelopes.length > MAX_INTEGRATION_COLLECTION_SIZE) {
    collector.add(
      CrossDomainIntegrationFindingCode.CollectionLimitExceeded,
      'critical',
      '$',
      null,
      `Envelope batch exceeds ${MAX_INTEGRATION_COLLECTION_SIZE} items.`,
    );
    return deepFreeze({
      ok: false,
      envelopes: [],
      findings: collector.all(),
      truncatedFindingCount: collector.truncatedCount(),
      duplicateEnvelopeCount: 0,
      conflictCount: 0,
      openBlockers: PRESERVED_OPEN_BLOCKERS,
      nonClaims: CROSS_DOMAIN_INTEGRATION_NON_CLAIMS,
    });
  }

  const valid: CrossDomainIntegrationEnvelope[] = [];
  let truncated = 0;

  for (let i = 0; i < rawEnvelopes.length; i++) {
    const res = validateCrossDomainIntegrationEnvelope(rawEnvelopes[i], options);
    truncated += res.truncatedFindingCount;
    for (const f of res.findings) {
      collector.add(f.code, f.severity, `envelopes[${i}].${f.field}`, f.envelopeId, f.explanation);
    }
    if (res.envelope) valid.push(res.envelope);
  }

  valid.sort((a, b) => compareCanonical(a.envelopeId, b.envelopeId));

  let duplicateEnvelopeCount = 0;
  let conflictCount = 0;
  const seenIds = new Set<string>();
  const byKey = new Map<string, string>();

  for (const env of valid) {
    if (seenIds.has(env.envelopeId)) {
      duplicateEnvelopeCount++;
      collector.add(
        CrossDomainIntegrationFindingCode.DuplicateEnvelopeId,
        'error',
        'envelopeId',
        env.envelopeId,
        `Duplicate envelopeId "${env.envelopeId}".`,
      );
    } else {
      seenIds.add(env.envelopeId);
    }

    const key = evidenceConflictKey(env);
    const sig = evidenceValueSignature(env);
    const prev = byKey.get(key);
    if (prev !== undefined && prev !== sig) {
      conflictCount++;
      collector.add(
        CrossDomainIntegrationFindingCode.ConflictingDuplicateEvidence,
        'error',
        'sourceReference',
        env.envelopeId,
        `Conflicting evidence detected for source key "${env.sourceDomain}:${env.sourceReference.sourceRefId}".`,
      );
    } else if (prev === undefined) {
      byKey.set(key, sig);
    }
  }

  return deepFreeze({
    ok: !collector.hasFatal(),
    envelopes: valid,
    findings: collector.all(),
    truncatedFindingCount: truncated + collector.truncatedCount(),
    duplicateEnvelopeCount,
    conflictCount,
    openBlockers: PRESERVED_OPEN_BLOCKERS,
    nonClaims: CROSS_DOMAIN_INTEGRATION_NON_CLAIMS,
  });
}

export function serializeCrossDomainIntegrationForJson(value: unknown): unknown {
  return JSON.parse(JSON.stringify(value));
}
