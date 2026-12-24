/**
 * P3.9.4 — Pure, Deterministic, Policy-Parameterized Costing Policy & Method Architecture.
 *
 * STRICT SCOPE & BOUNDARIES:
 * - Establishes isolated, versioned method contracts and comparative compatibility
 *   checks for:
 *     1. FIFO financial costing (`FIFO_FINANCIAL`)
 *     2. Moving weighted-average costing (`MOVING_WEIGHTED_AVERAGE`)
 *     3. Specific identification / batch-specific costing (`SPECIFIC_IDENTIFICATION_BATCH`)
 * - Reuses verified P3.9.2 (`costEvidenceContracts.ts`), P3.9.3
 *   (`landedCostAllocation.ts`), `money.ts`, `inventoryEvidenceContracts.ts`,
 *   `planningContracts.ts`, `security.ts`, and `securityTenantIsolationContracts.ts`
 *   without duplicating or modifying any P3.1–P3.8 authority.
 * - Financial FIFO is STRICTLY separated from physical FEFO (`fefoAllocation.ts`).
 * - P3.9.3 landed-cost allocation is STRICTLY separated from accounting costing methods.
 * - NEVER selects, ratifies, or activates a permanent accounting policy.
 * - NEVER implements cost layers, inventory valuation, COGS, gross margin,
 *   opening-balance fabrication, persistence, DB/ORM, APIs, UI, or ledger posting.
 * - ZERO `Date.now()`, zero `Math.random()`, zero `.localeCompare()`, zero
 *   floating-point arithmetic, zero `process.env`, zero network/fs/DB access,
 *   zero mutation of caller inputs.
 */

import {
  AiAuthorityLevel,
  QUANTITY_SCALE,
} from './constants.ts';
import {
  COST_EVIDENCE_SCHEMA_VERSION,
  MAX_COST_EVIDENCE_COLLECTION_SIZE,
  MAX_COST_EVIDENCE_FINDINGS,
  MAX_COST_EVIDENCE_NESTING_DEPTH,
  MAX_COST_EVIDENCE_TOTAL_NODES,
  MAX_COST_PAISA,
  MAX_COST_TEXT_FIELD_LENGTH,
  SUPPORTED_COST_CURRENCY,
  type CostEvidenceQualitySummary,
  type NormalizedCostEvidenceSnapshot,
  type SupportedCostCurrency,
} from './costEvidenceContracts.ts';
import {
  LANDED_COST_ALLOCATION_SCHEMA_VERSION,
  ResidualDistributionPolicy,
  type LandedCostAllocationOutput,
} from './landedCostAllocation.ts';
import {
  FORBIDDEN_PROTOTYPE_KEYS,
  parseStrictIsoTimestamp,
  type NormalizedTimestamp,
} from './inventoryEvidenceContracts.ts';
import {
  InventoryReferenceType,
} from './inventory.ts';
import {
  RoundingMode,
  paisaFromInteger,
  paisaToDecimalString,
  serializePaisa,
} from './money.ts';
import { EvidenceCondition } from './planningContracts.ts';
import { DISPOSITION_BUCKET_KEYS, type DispositionBucketKey } from './custodyContracts.ts';
import type { TenantContext, TenantId } from './security.ts';
import type { WarehouseAccessGrant } from './securityTenantIsolationContracts.ts';
import type { WarehouseId } from './warehouse.ts';

// ---------------------------------------------------------------------------
// Schema Versions, Bounds & Explicit Non-Claims
// ---------------------------------------------------------------------------

export const COSTING_POLICY_SCHEMA_VERSION = 'p3.9.4.v1' as const;
export const FIFO_METHOD_CONTRACT_VERSION = 'p3.9.4.fifo.v1' as const;
export const MWA_METHOD_CONTRACT_VERSION = 'p3.9.4.mwa.v1' as const;
export const SPECIFIC_BATCH_METHOD_CONTRACT_VERSION = 'p3.9.4.specific_batch.v1' as const;

export const MIN_EXPLICIT_UNIT_COST_DECIMALS = 2 as const;
export const MAX_EXPLICIT_UNIT_COST_DECIMALS = 18 as const;

export interface CostingPolicyNonClaims {
  readonly isPermanentAccountingPolicySelected: false;
  readonly activatedCostingMethod: null;
  readonly isProductionActivated: false;
  readonly isCostLayerEngineImplemented: false;
  readonly isInventoryValuation: false;
  readonly isCogsOrMarginCalculation: false;
  readonly isFinancialPosting: false;
  readonly isTaxDeterminationOrAdvice: false;
  readonly isFreeGoodsValued: false;
  readonly isFxConversionPerformed: false;
  readonly isFefoPhysicalAuthority: false;
  readonly isStockPostingAuthority: false;
  readonly isReservationAuthority: false;
  readonly isWarehouseAuthority: false;
  readonly isTransferCustodyAuthority: false;
  readonly isP393AllocationACostingMethod: false;
  readonly isPersisted: false;
  readonly isIdempotencyBacked: false;
  readonly canMutateLedger: false;
  readonly warehousePostingEnabled: false;
  readonly aiAuthorityLevel: AiAuthorityLevel.AdvisoryOnly;
}

export const COSTING_POLICY_NON_CLAIMS: CostingPolicyNonClaims = Object.freeze({
  isPermanentAccountingPolicySelected: false,
  activatedCostingMethod: null,
  isProductionActivated: false,
  isCostLayerEngineImplemented: false,
  isInventoryValuation: false,
  isCogsOrMarginCalculation: false,
  isFinancialPosting: false,
  isTaxDeterminationOrAdvice: false,
  isFreeGoodsValued: false,
  isFxConversionPerformed: false,
  isFefoPhysicalAuthority: false,
  isStockPostingAuthority: false,
  isReservationAuthority: false,
  isWarehouseAuthority: false,
  isTransferCustodyAuthority: false,
  isP393AllocationACostingMethod: false,
  isPersisted: false,
  isIdempotencyBacked: false,
  canMutateLedger: false,
  warehousePostingEnabled: false,
  aiAuthorityLevel: AiAuthorityLevel.AdvisoryOnly,
});

// ---------------------------------------------------------------------------
// Canonical Authority Boundaries & Unresolved Owner Decisions
// ---------------------------------------------------------------------------

export const AUTHORITY_BOUNDARY_MAP = Object.freeze({
  stockPosting: Object.freeze({
    milestone: 'P3.3',
    module: 'server/modules/core-distribution/inventory/service.ts',
    contract: 'src/shared/inventory.ts',
    role: 'Sole stock-posting authority (quantity, sequence, referenceType); excludes valuation/COGS.',
    modifiedByP394: false,
  }),
  batchAndFefo: Object.freeze({
    milestone: 'P3.4',
    module: 'server/modules/core-distribution/inventory/fefoAllocation.ts',
    contract: 'src/shared/batchInventory.ts',
    role: 'Authoritative for batch identity, expiry classification, and physical FEFO picking order.',
    modifiedByP394: false,
  }),
  reservations: Object.freeze({
    milestone: 'P3.5',
    contract: 'src/shared/inventoryReservation.ts',
    role: 'Authoritative for quantity-only reservation commitments (HIGH-01 preserved).',
    modifiedByP394: false,
  }),
  warehouse: Object.freeze({
    milestone: 'P3.6',
    contract: 'src/shared/warehouse.ts',
    role: 'Authoritative for warehouse identity and permissions (WAREHOUSE_POSTING_DISABLED & MW-GAP-10 preserved).',
    modifiedByP394: false,
  }),
  transferCustody: Object.freeze({
    milestone: 'P3.7',
    contract: 'src/shared/transferContracts.ts & src/shared/custodyContracts.ts',
    role: 'Authoritative for transfer legs, receiving discrepancies, and disposition buckets.',
    modifiedByP394: false,
  }),
  intelligence: Object.freeze({
    milestone: 'P3.8',
    contract: 'src/shared/inventoryEvidenceContracts.ts & src/shared/recommendationEngine.ts',
    role: 'Read-only advisory intelligence; P3.8.2 EXCLUDED_EVIDENCE_CATEGORIES preserved untouched.',
    modifiedByP394: false,
  }),
  costEvidence: Object.freeze({
    milestone: 'P3.9.2',
    contract: 'src/shared/costEvidenceContracts.ts',
    role: 'Immutable caller-supplied cost-evidence contracts & neutral exact decimal precision.',
    modifiedByP394: false,
  }),
  landedCostAllocation: Object.freeze({
    milestone: 'P3.9.3',
    contract: 'src/shared/landedCostAllocation.ts',
    role: 'Policy-parameterized landed-cost adjustment allocator (NOT an accounting costing method).',
    modifiedByP394: false,
  }),
});

export interface UnresolvedOwnerDecision {
  readonly id: string;
  readonly topic: string;
  readonly status: 'UNRESOLVED_OWNER_SIGN_OFF_REQUIRED';
  readonly optionsSummary: string;
}

export const COSTING_POLICY_OWNER_DECISIONS: readonly UnresolvedOwnerDecision[] = Object.freeze([
  Object.freeze({ id: 'OD-01', topic: 'Primary costing method', status: 'UNRESOLVED_OWNER_SIGN_OFF_REQUIRED', optionsSummary: 'FIFO_FINANCIAL vs MOVING_WEIGHTED_AVERAGE vs SPECIFIC_IDENTIFICATION_BATCH; SKU/category overrides undecided.' }),
  Object.freeze({ id: 'OD-02', topic: 'Cost-pool granularity', status: 'UNRESOLVED_OWNER_SIGN_OFF_REQUIRED', optionsSummary: 'TENANT_GLOBAL vs PER_WAREHOUSE vs PER_WAREHOUSE_PER_BATCH.' }),
  Object.freeze({ id: 'OD-03', topic: 'Internal unit-cost precision & rounding mode', status: 'UNRESOLVED_OWNER_SIGN_OFF_REQUIRED', optionsSummary: 'Exact rational BigInt vs explicit fixed-decimal scale; HALF_UP vs FLOOR vs TRUNC; remainder rule.' }),
  Object.freeze({ id: 'OD-04', topic: 'Landed-cost capitalization scope & late voucher cutoff', status: 'UNRESOLVED_OWNER_SIGN_OFF_REQUIRED', optionsSummary: 'Allocation basis, capitalization scope, and replay vs period variance for late freight vouchers.' }),
  Object.freeze({ id: 'OD-05', topic: 'Free-goods, bonus-stock & supplier-scheme treatment', status: 'UNRESOLVED_OWNER_SIGN_OFF_REQUIRED', optionsSummary: 'Cost dilution vs separate zero-cost layer vs deferred rebate claim.' }),
  Object.freeze({ id: 'OD-06', topic: 'Tax recoverability & import FX policy', status: 'UNRESOLVED_OWNER_SIGN_OFF_REQUIRED', optionsSummary: 'Jurisdiction tax recoverability matrix and non-PKR import FX policy.' }),
  Object.freeze({ id: 'OD-07', topic: 'Return cost-reversal policy', status: 'UNRESOLVED_OWNER_SIGN_OFF_REQUIRED', optionsSummary: 'Original-receipt cost vs current pool average vs damaged-return NRV write-down.' }),
  Object.freeze({ id: 'OD-08', topic: 'Write-off, expiry, damage & shrinkage accounting', status: 'UNRESOLVED_OWNER_SIGN_OFF_REQUIRED', optionsSummary: 'Cost basis, salvage value recovery, and supplier claim receivable treatment.' }),
  Object.freeze({ id: 'OD-09', topic: 'Historical restatement & period-close lock policy', status: 'UNRESOLVED_OWNER_SIGN_OFF_REQUIRED', optionsSummary: 'Backdated receipts/adjustments replay vs period variance booking.' }),
  Object.freeze({ id: 'OD-10', topic: 'Valuation RBAC & financial-data confidentiality', status: 'UNRESOLVED_OWNER_SIGN_OFF_REQUIRED', optionsSummary: 'Read/write permissions for unit cost, supplier prices, COGS & margins; AI permanently denied posting.' }),
]);

// ---------------------------------------------------------------------------
// Method Identifiers, Policy Enums & Lifecycle Guard
// ---------------------------------------------------------------------------

export enum CostingMethodId {
  FifoFinancial = 'FIFO_FINANCIAL',
  MovingWeightedAverage = 'MOVING_WEIGHTED_AVERAGE',
  SpecificIdentificationBatch = 'SPECIFIC_IDENTIFICATION_BATCH',
}

export enum CostPoolGranularity {
  TenantGlobal = 'TENANT_GLOBAL',
  PerWarehouse = 'PER_WAREHOUSE',
  PerWarehousePerBatch = 'PER_WAREHOUSE_PER_BATCH',
}

export enum UnitCostPrecisionStrategy {
  ExactRationalUnrounded = 'EXACT_RATIONAL_UNROUNDED',
  FixedScaleBigIntExplicit = 'FIXED_SCALE_BIGINT_EXPLICIT',
}

export enum TieBreakOrderingRule {
  LedgerSequenceAsc = 'LEDGER_SEQUENCE_ASC',
  EffectiveAtThenLedgerSequenceAsc = 'EFFECTIVE_AT_THEN_SEQUENCE_ASC',
}

export enum BackdatedReceiptPolicy {
  Reject = 'REJECT',
  RequireOwnerApprovedRestatement = 'REQUIRE_OWNER_APPROVED_RESTATEMENT',
  RouteToVariancePendingPolicy = 'ROUTE_TO_VARIANCE_PENDING_POLICY',
}

export enum LateLandedCostPolicy {
  Reject = 'REJECT',
  RequireP393AllocationOnly = 'REQUIRE_P3_9_3_ALLOCATION_ONLY',
  RouteToVariancePendingPolicy = 'ROUTE_TO_VARIANCE_PENDING_POLICY',
}

export enum ReturnCostPolicy {
  UnconfiguredReject = 'UNCONFIGURED_REJECT',
  RequireOriginalReceiptCostLink = 'REQUIRE_ORIGINAL_RECEIPT_COST_LINK',
  RequireExplicitBatchCostLink = 'REQUIRE_EXPLICIT_BATCH_COST_LINK',
}

export enum DamageWriteOffPolicy {
  UnconfiguredReject = 'UNCONFIGURED_REJECT',
  RequireConfirmedLossEvidence = 'REQUIRE_CONFIRMED_LOSS_EVIDENCE',
}

export enum OpeningBalancePolicy {
  RequireVerifiedOpeningEvidence = 'REQUIRE_VERIFIED_OPENING_EVIDENCE',
  RejectMissingHistory = 'REJECT_MISSING_HISTORY',
}

export enum PolicyLifecycleState {
  DraftUnverified = 'DRAFT_UNVERIFIED',
  ContractValidated = 'CONTRACT_VALIDATED',
  ComparisonReady = 'COMPARISON_READY',
  AwaitingOwnerRatification = 'AWAITING_OWNER_RATIFICATION',
  Rejected = 'REJECTED',
}

export enum CostingPolicyFindingCode {
  MalformedInput = 'COSTING_MALFORMED_INPUT',
  UnsafeObjectStructure = 'COSTING_UNSAFE_OBJECT_STRUCTURE',
  PrototypePollutionKey = 'COSTING_PROTOTYPE_POLLUTION_KEY',
  StructureLimitExceeded = 'COSTING_STRUCTURE_LIMIT_EXCEEDED',
  CollectionLimitExceeded = 'COSTING_COLLECTION_LIMIT_EXCEEDED',
  SchemaVersionMismatch = 'COSTING_SCHEMA_VERSION_MISMATCH',
  MethodContractVersionMismatch = 'COSTING_METHOD_CONTRACT_VERSION_MISMATCH',
  MissingMethodSelection = 'COSTING_MISSING_METHOD_SELECTION',
  UnsupportedMethod = 'COSTING_UNSUPPORTED_METHOD',
  FefoNotACostingMethod = 'COSTING_FEFO_NOT_A_COSTING_METHOD',
  AllocationNotACostingMethod = 'COSTING_ALLOCATION_NOT_A_COSTING_METHOD',
  FefoConflationForbidden = 'COSTING_FEFO_CONFLATION_FORBIDDEN',
  FefoDivergenceAdvisory = 'COSTING_FEFO_DIVERGENCE_ADVISORY',
  ConflictingConfiguration = 'COSTING_CONFLICTING_CONFIGURATION',
  InvalidPolicyField = 'COSTING_INVALID_POLICY_FIELD',
  MissingExplicitPrecisionPolicy = 'COSTING_MISSING_EXPLICIT_PRECISION_POLICY',
  InvalidRoundingPolicy = 'COSTING_INVALID_ROUNDING_POLICY',
  MissingResidualPolicy = 'COSTING_MISSING_RESIDUAL_POLICY',
  FreeGoodsPolicyBlocked = 'COSTING_FREE_GOODS_POLICY_BLOCKED',
  TaxInferenceForbidden = 'COSTING_TAX_INFERENCE_FORBIDDEN',
  UntrustedTenantContext = 'COSTING_UNTRUSTED_TENANT_CONTEXT',
  MissingTenantContext = 'COSTING_MISSING_TENANT_CONTEXT',
  CrossTenantContext = 'COSTING_CROSS_TENANT_CONTEXT',
  UnverifiableWarehouseAccess = 'COSTING_UNVERIFIABLE_WAREHOUSE_ACCESS',
  UnauthorizedWarehouseAccess = 'COSTING_UNAUTHORIZED_WAREHOUSE_ACCESS',
  CurrencyMismatch = 'COSTING_CURRENCY_MISMATCH',
  UnitMismatch = 'COSTING_UNIT_MISMATCH',
  InvalidTimestamp = 'COSTING_INVALID_TIMESTAMP',
  UnverifiedEvidence = 'COSTING_UNVERIFIED_EVIDENCE',
  StaleOrUnusableEvidence = 'COSTING_STALE_OR_UNUSABLE_EVIDENCE',
  ConflictingEvidence = 'COSTING_CONFLICTING_EVIDENCE',
  InsufficientHistoricalEvidence = 'COSTING_INSUFFICIENT_HISTORICAL_EVIDENCE',
  MissingOpeningBalance = 'COSTING_MISSING_OPENING_BALANCE',
  MissingBatchIdentity = 'COSTING_MISSING_BATCH_IDENTITY',
  MissingLedgerSequence = 'COSTING_MISSING_LEDGER_SEQUENCE',
  DuplicateLedgerSequence = 'COSTING_DUPLICATE_LEDGER_SEQUENCE',
  BackdatedEventBlocked = 'COSTING_BACKDATED_EVENT_BLOCKED',
  NegativeRunningQuantity = 'COSTING_NEGATIVE_RUNNING_QUANTITY',
  IncompleteReturnProvenance = 'COSTING_INCOMPLETE_RETURN_PROVENANCE',
  IncompleteDamageLossProvenance = 'COSTING_INCOMPLETE_DAMAGE_LOSS_PROVENANCE',
  OverflowDetected = 'COSTING_OVERFLOW_DETECTED',
  LandedCostAllocationMismatch = 'COSTING_LANDED_COST_ALLOCATION_MISMATCH',
  UnsupportedLifecycleTransition = 'COSTING_UNSUPPORTED_LIFECYCLE_TRANSITION',
}

export type CostingFindingSeverity = 'critical' | 'error' | 'warning' | 'info';

export interface CostingPolicyFinding {
  readonly code: CostingPolicyFindingCode;
  readonly severity: CostingFindingSeverity;
  readonly field: string;
  readonly recordId: string | null;
  readonly explanation: string;
}

// ---------------------------------------------------------------------------
// Declarative Method Contract Specifications (Frozen, Policy-Neutral)
// ---------------------------------------------------------------------------

export interface CostingMethodSpecification {
  readonly methodId: CostingMethodId;
  readonly contractVersion: string;
  readonly selectionStatus: 'CONTRACT_ONLY_NOT_RATIFIED';
  readonly requiredEvidence: readonly string[];
  readonly optionalEvidence: readonly string[];
  readonly eligibilityRules: readonly string[];
  readonly exclusionRules: readonly string[];
  readonly purchaseReceiptTreatment: string;
  readonly discountRebateTreatment: string;
  readonly landedCostTreatment: string;
  readonly returnsTreatment: string;
  readonly damageAndAdjustmentTreatment: string;
  readonly historicalContinuityRequirements: readonly string[];
  readonly deterministicOrderingRule: string;
  readonly precisionAndReconciliationRequirements: readonly string[];
  readonly missingStaleConflictingBehavior: string;
  readonly physicalFefoRelationship:
    | 'DECOUPLED_MAY_DIVERGE'
    | 'AGNOSTIC_SEPARATE_CONCERN'
    | 'ALIGNABLE_IF_100_PCT_BATCH_LINKED';
  readonly financialFefoEqualsPhysicalFefo: false;
  readonly requiredPoolGranularities: readonly CostPoolGranularity[];
  readonly limitations: readonly string[];
  readonly unresolvedOwnerDecisionIds: readonly string[];
}

export const COSTING_METHOD_SPECIFICATIONS: Readonly<
  Record<CostingMethodId, CostingMethodSpecification>
> = Object.freeze({
  [CostingMethodId.FifoFinancial]: Object.freeze({
    methodId: CostingMethodId.FifoFinancial,
    contractVersion: FIFO_METHOD_CONTRACT_VERSION,
    selectionStatus: 'CONTRACT_ONLY_NOT_RATIFIED',
    requiredEvidence: Object.freeze([
      'P3.9.2 validated purchase-line cost evidence (PKR, verified provenance, unitCostRate or extendedLineAmount)',
      'P3.3 authoritative StockMovementRecord ledgerSequence and direction for complete causal ordering',
      'Verified opening balance evidence OR explicit confirmed zero-opening-stock history',
      'Explicit P3.9.4 residualDistribution and unitCostPrecisionStrategy configuration',
    ]),
    optionalEvidence: Object.freeze([
      'P3.9.3 reconciled landed-cost allocation adjustments (explicitly authorized components only)',
      'P3.4 batchId metadata (informational only; physical FEFO remains strictly separate)',
    ]),
    eligibilityRules: Object.freeze([
      'All receipts/issues share matching tenantId (auth_token), currency (PKR), and baseUnitId',
      'Continuous non-negative running quantity across causal ledger sequence',
      'Explicit TENANT_GLOBAL or PER_WAREHOUSE pool granularity',
    ]),
    exclusionRules: Object.freeze([
      'NEVER equates physical FEFO picking order with financial FIFO receipt-layer consumption',
      'NEVER allows negative layer balances or invented opening layers',
      'NEVER treats free-goods schemes without ratified owner decision OD-05',
      'NEVER infers tax recoverability (only explicit NON_RECOVERABLE under opted-in policy)',
    ]),
    purchaseReceiptTreatment: 'Would append a discrete immutable receipt cost layer ordered strictly by (effectiveAt, ledgerSequence) once P3.9.5+ is authorized.',
    discountRebateTreatment: 'Only explicitly authorized ON_INVOICE/permitted discounts with PRESENT PKR paisa amounts reduce layer cost; rate-only or unauthorized rebates excluded.',
    landedCostTreatment: 'Consumes reconciled P3.9.3 adjustments mapped to eligible purchase receipt lines; late vouchers require explicit OD-04 policy (replay vs variance).',
    returnsTreatment: 'Requires explicit returnCostPolicy and linked original receipt reference (or verified disposition); damaged returns require OD-07/OD-08.',
    damageAndAdjustmentTreatment: 'Requires verified P3.3 count/reversal or P3.7 confirmed_loss evidence; oldest-open-layer consumption may diverge from actual expired physical lot.',
    historicalContinuityRequirements: Object.freeze([
      'Unbroken causal ledgerSequence from opening balance through evaluation cutoff',
      'Zero unresolved gaps, missing receipts, or unapproved backdated receipts',
    ]),
    deterministicOrderingRule: 'Ascending (ledgerSequence, eventId) or explicit (effectiveAt.utc, ledgerSequence, eventId); never timestamp-only or localeCompare.',
    precisionAndReconciliationRequirements: Object.freeze([
      'Exact BigInt extended paisa totals conserved across open layers + consumed amounts',
      'Exact rational unrounded unit cost or explicitly declared scale+roundingMode (OD-03)',
      'Exact layer-exhaustion remainder absorption governed by explicit residualDistribution',
    ]),
    missingStaleConflictingBehavior: 'Fails closed with INSUFFICIENT_HISTORY or INELIGIBLE_BLOCKED on missing opening history, stale/unverified provenance, conflicting evidence, or ledger gaps.',
    physicalFefoRelationship: 'DECOUPLED_MAY_DIVERGE',
    financialFefoEqualsPhysicalFefo: false,
    requiredPoolGranularities: Object.freeze([
      CostPoolGranularity.TenantGlobal,
      CostPoolGranularity.PerWarehouse,
    ]),
    limitations: Object.freeze([
      'Diverges from physical FEFO whenever an earlier-expiring lot was received later',
      'Late landed-cost vouchers require cascade replay or variance policy (OD-04)',
      'No durable cost-layer table exists (Production Blocker A/B)',
    ]),
    unresolvedOwnerDecisionIds: Object.freeze(['OD-01', 'OD-02', 'OD-03', 'OD-04', 'OD-05', 'OD-06', 'OD-07', 'OD-08', 'OD-09', 'OD-10']),
  }),

  [CostingMethodId.MovingWeightedAverage]: Object.freeze({
    methodId: CostingMethodId.MovingWeightedAverage,
    contractVersion: MWA_METHOD_CONTRACT_VERSION,
    selectionStatus: 'CONTRACT_ONLY_NOT_RATIFIED',
    requiredEvidence: Object.freeze([
      'P3.9.2 validated purchase-line cost evidence (PKR, verified provenance)',
      'P3.3 authoritative StockMovementRecord ledgerSequence for chronological receipt/issue replay',
      'Verified opening pool balance (quantity + exact extended paisa) OR confirmed zero start',
      'Explicit unitCostPrecisionStrategy and residualDistribution (critical to prevent average drift)',
    ]),
    optionalEvidence: Object.freeze([
      'P3.9.3 reconciled landed-cost allocation adjustments mapped to cost-bearing receipts',
      'P3.4 batchId metadata (optional; MWA pools across batches inside selected granularity)',
    ]),
    eligibilityRules: Object.freeze([
      'Consistent tenantId (auth_token), currency (PKR), and baseUnitId across the pool',
      'Zero negative running pool quantities',
      'Explicit TENANT_GLOBAL or PER_WAREHOUSE pool granularity',
    ]),
    exclusionRules: Object.freeze([
      'NEVER silently rounds running average unit cost to 2-decimal paisa',
      'NEVER permits PER_WAREHOUSE_PER_BATCH granularity (contradicts pooled averaging)',
      'NEVER allows negative pool balance or fabricated opening pool state',
      'NEVER infers tax recoverability or free-goods dilution (OD-05/OD-06)',
    ]),
    purchaseReceiptTreatment: 'Would recompute pool average rate strictly on cost-bearing receipts as exact rational (poolValuePaisa * QTY_SCALE) / poolQtyScaled once authorized.',
    discountRebateTreatment: 'Only explicitly authorized discounts with PRESENT PKR paisa amounts adjust pool value; off-invoice rebates require explicit OD-04/OD-05 policy.',
    landedCostTreatment: 'Consumes reconciled P3.9.3 receipt-level adjustments; late landed-cost vouchers require explicit recalculation vs period variance rule (OD-04).',
    returnsTreatment: 'Requires explicit OD-07 policy distinguishing original-issue-cost reversal vs current pool average re-entry.',
    damageAndAdjustmentTreatment: 'Requires verified count/reversal or confirmed_loss evidence; smooths lot-level expiry variance across the pool.',
    historicalContinuityRequirements: Object.freeze([
      'Complete ordered event history from opening pool state through evaluation cutoff',
      'Deterministic ordering of same-timestamp receipts before issues (via ledgerSequence)',
    ]),
    deterministicOrderingRule: 'Ascending (ledgerSequence, eventId) or explicit (effectiveAt.utc, ledgerSequence, eventId); deterministic drift-free BigInt numerator/denominator.',
    precisionAndReconciliationRequirements: Object.freeze([
      'Zero floating-point math; exact rational or explicitly bounded high-precision BigInt scale',
      'Explicit residual handling on partial issues so exhausted pool balance equals 0n exactly',
    ]),
    missingStaleConflictingBehavior: 'Fails closed on missing opening pool state, unverified/stale/conflicting evidence, negative pool transitions, or unspecified precision strategy.',
    physicalFefoRelationship: 'AGNOSTIC_SEPARATE_CONCERN',
    financialFefoEqualsPhysicalFefo: false,
    requiredPoolGranularities: Object.freeze([
      CostPoolGranularity.TenantGlobal,
      CostPoolGranularity.PerWarehouse,
    ]),
    limitations: Object.freeze([
      'High rounding-drift risk if internal rate precision is prematurely truncated to paisa',
      'Masks batch-specific margin/expiry loss differences across pooled SKUs',
      'Backdated receipts force full downstream pool replay unless routed to variance (OD-09)',
    ]),
    unresolvedOwnerDecisionIds: Object.freeze(['OD-01', 'OD-02', 'OD-03', 'OD-04', 'OD-05', 'OD-06', 'OD-07', 'OD-08', 'OD-09', 'OD-10']),
  }),

  [CostingMethodId.SpecificIdentificationBatch]: Object.freeze({
    methodId: CostingMethodId.SpecificIdentificationBatch,
    contractVersion: SPECIFIC_BATCH_METHOD_CONTRACT_VERSION,
    selectionStatus: 'CONTRACT_ONLY_NOT_RATIFIED',
    requiredEvidence: Object.freeze([
      '100% P3.4 authoritative batchId coverage on EVERY cost-bearing receipt, issue, return, transfer, and adjustment',
      'P3.9.2 validated purchase-line cost evidence linked explicitly to matching batchId',
      'P3.3 authoritative StockMovementRecord ledgerSequence per batch',
      'Explicit PER_WAREHOUSE_PER_BATCH granularity and verified opening balance per batch',
    ]),
    optionalEvidence: Object.freeze([
      'P3.9.3 reconciled landed-cost allocation adjustments linked strictly to matching batch lines',
      'P3.4 ExpiryClassification metadata (for expiry write-off diagnostics only)',
    ]),
    eligibilityRules: Object.freeze([
      'Mandatory verified batchId on every event (zero unbatched fallback permitted)',
      'Zero cross-batch cost pooling permitted',
      'Consistent tenantId (auth_token), currency (PKR), and baseUnitId within each batch pool',
    ]),
    exclusionRules: Object.freeze([
      'NEVER falls back to FIFO or MWA when a movement lacks batchId',
      'NEVER pools cost across distinct batches even for identical SKU/warehouse',
      'NEVER treats physical FEFO as replacing required explicit batch cost linkage',
      'NEVER infers tax recoverability or free-goods batch valuation',
    ]),
    purchaseReceiptTreatment: 'Would bind receipt cost strictly to the exact P3.4 batchId & warehouseId without merging across batches.',
    discountRebateTreatment: 'Only explicitly authorized discounts linked to the specific batch/line adjust that batch cost; unlinked invoice-wide rebates require P3.9.3 allocation first.',
    landedCostTreatment: 'Consumes reconciled P3.9.3 adjustments attributed explicitly to each batch-linked purchase line.',
    returnsTreatment: 'Requires verified batchId and explicit original-batch cost link; missing batchId blocks reversal strictly.',
    damageAndAdjustmentTreatment: 'Attributes exact cost of the specific expired/damaged batch once confirmed_loss or verified count evidence is supplied.',
    historicalContinuityRequirements: Object.freeze([
      'Complete per-batch causal movement history from batch opening balance through cutoff',
      'Cross-warehouse transfers preserve batchId identity (transfer cost policy OD-02/OD-04 still unresolved)',
    ]),
    deterministicOrderingRule: 'Ascending (batchId, ledgerSequence, eventId) using canonical UTF-16 code-unit sorting.',
    precisionAndReconciliationRequirements: Object.freeze([
      'Exact BigInt extended paisa totals conserved per batchId independently',
      'Exact rational unrounded per-unit batch cost or explicitly declared scale+roundingMode',
    ]),
    missingStaleConflictingBehavior: 'Fails closed immediately with MISSING_BATCH_IDENTITY or INSUFFICIENT_HISTORY if ANY movement lacks verified batchId or batch opening cost.',
    physicalFefoRelationship: 'ALIGNABLE_IF_100_PCT_BATCH_LINKED',
    financialFefoEqualsPhysicalFefo: false,
    requiredPoolGranularities: Object.freeze([CostPoolGranularity.PerWarehousePerBatch]),
    limitations: Object.freeze([
      'Strict 100% batch-cost linkage does not exist in current P3.3/P3.4 schemas',
      'Unbatched legacy stock cannot be costed under this method without owner policy',
      'No persisted batch cost sub-ledger exists (Production Blocker A/B)',
    ]),
    unresolvedOwnerDecisionIds: Object.freeze(['OD-01', 'OD-02', 'OD-03', 'OD-04', 'OD-05', 'OD-06', 'OD-07', 'OD-08', 'OD-09', 'OD-10']),
  }),
});

export const METHOD_CONTRACT_VERSIONS: Readonly<Record<CostingMethodId, string>> = Object.freeze({
  [CostingMethodId.FifoFinancial]: FIFO_METHOD_CONTRACT_VERSION,
  [CostingMethodId.MovingWeightedAverage]: MWA_METHOD_CONTRACT_VERSION,
  [CostingMethodId.SpecificIdentificationBatch]: SPECIFIC_BATCH_METHOD_CONTRACT_VERSION,
});

// ---------------------------------------------------------------------------
// Common Policy Interface & Method-Specific Config Blocks
// ---------------------------------------------------------------------------

export interface FifoMethodConfig {
  readonly layerExhaustionMode: 'EXACT_CONSUME_FIFO_ORDER';
  readonly allowNegativeLayerBalance: false;
  readonly requireLedgerSequenceMonotonicity: true;
}

export interface MovingWeightedAverageMethodConfig {
  readonly recalculationTrigger: 'ON_COST_BEARING_RECEIPT';
  readonly driftProtectionMode: 'EXACT_RATIONAL_INTERNAL' | 'EXPLICIT_SCALE_BOUNDED';
  readonly allowNegativePoolBalance: false;
}

export interface SpecificBatchMethodConfig {
  readonly requireMandatoryBatchIdOnAllMovements: true;
  readonly allowUnbatchedFallback: false;
  readonly requireBatchIdMatchWithP34: true;
  readonly allowCrossBatchCostPooling: false;
}

export interface CostingPolicyConfig {
  readonly schemaVersion: typeof COSTING_POLICY_SCHEMA_VERSION;
  readonly policyId: string;
  readonly policyVersion: string;
  readonly method: CostingMethodId;
  readonly methodContractVersion: string;
  readonly costPoolGranularity: CostPoolGranularity;
  readonly currency: SupportedCostCurrency;
  readonly baseUnitId: string;
  readonly unitCostPrecisionStrategy: UnitCostPrecisionStrategy;
  readonly explicitUnitCostDecimalPlaces: number | null;
  readonly explicitRoundingMode: RoundingMode | null;
  readonly residualPolicy: ResidualDistributionPolicy;
  readonly tieBreakOrdering: TieBreakOrderingRule;
  readonly physicalFefoSeparation: {
    readonly physicalPickingAuthority: 'P3_4_FEFO_AUTHORITY';
    readonly assumeFefoEqualsFinancialCostOrder: false;
  };
  readonly backdatedReceiptPolicy: BackdatedReceiptPolicy;
  readonly lateLandedCostPolicy: LateLandedCostPolicy;
  readonly returnCostPolicy: ReturnCostPolicy;
  readonly damageWriteOffPolicy: DamageWriteOffPolicy;
  readonly freeGoodsPolicy: 'UNCONFIGURED_REJECT';
  readonly taxCapitalizationPolicy:
    | 'UNCONFIGURED_REJECT'
    | 'EXCLUDE_UNLESS_EXPLICITLY_NON_RECOVERABLE';
  readonly openingBalancePolicy: OpeningBalancePolicy;
  readonly tenantId?: string | null;
  readonly fifoConfig?: FifoMethodConfig | null;
  readonly movingWeightedAverageConfig?: MovingWeightedAverageMethodConfig | null;
  readonly specificBatchConfig?: SpecificBatchMethodConfig | null;
}

// ---------------------------------------------------------------------------
// Evidence Context & Movement Descriptor Interfaces (Caller-Supplied)
// ---------------------------------------------------------------------------

export type CostingEventKind =
  | InventoryReferenceType.Opening
  | InventoryReferenceType.Grn
  | InventoryReferenceType.Order
  | InventoryReferenceType.Return
  | InventoryReferenceType.Count
  | InventoryReferenceType.Reversal
  | 'transfer'
  | 'damage_loss';

export interface CostingEvidenceEventDescriptor {
  readonly eventId: string;
  readonly eventKind: CostingEventKind;
  readonly direction: 'IN' | 'OUT' | 'ADJUST';
  readonly scaledQuantity: string; // integer string scaled by QUANTITY_SCALE = 1000
  readonly ledgerSequence: number | null;
  readonly effectiveAt: string; // strict ISO-8601
  readonly currency: string;
  readonly baseUnitId: string;
  readonly tenantId: string;
  readonly warehouseId: WarehouseId | null;
  readonly batchId: string | null;
  readonly condition: EvidenceCondition;
  readonly sourceRefId: string;
  readonly originalReceiptRefId?: string | null;
  readonly dispositionBucketKey?: DispositionBucketKey | null;
  readonly hasCostEvidence: boolean;
}

export interface HistoricalContinuitySummary {
  readonly hasCompleteReceiptHistory: boolean;
  /** `null` explicitly means unknown — never treated as verified zero. */
  readonly hasVerifiedOpeningBalance: boolean | null;
  readonly openingBalancePaisaInteger?: string | null;
  readonly openingQuantityScaledInteger?: string | null;
  readonly hasUnresolvedGapOrBackdatedEvent: boolean;
  readonly hasConflictingSourceEvidence: boolean;
  readonly observedCurrency: string;
  readonly observedBaseUnitId: string;
  readonly physicalFefoActive: boolean;
  readonly fefoOrderMayDivergeFromReceiptOrder: boolean;
}

export interface CostingPolicyEvaluationRequest {
  readonly schemaVersion: typeof COSTING_POLICY_SCHEMA_VERSION;
  readonly policy: CostingPolicyConfig;
  readonly historicalContinuity: HistoricalContinuitySummary;
  readonly sourceSnapshot?: NormalizedCostEvidenceSnapshot | null;
  readonly sourceQuality?: CostEvidenceQualitySummary | null;
  readonly landedCostAllocation?: LandedCostAllocationOutput | null;
  readonly events?: readonly CostingEvidenceEventDescriptor[];
  readonly referenceTime: string;
}

export interface CostingPolicyEvaluationOptions {
  readonly trustedTenantContext?: TenantContext | null;
  readonly warehouseAccessGrant?: WarehouseAccessGrant | null;
  readonly maxCollectionSize?: number;
  readonly maxNestingDepth?: number;
  readonly maxTotalNodes?: number;
}

export interface EventEligibilityCheck {
  readonly eventId: string;
  readonly eventKind: CostingEventKind;
  readonly ledgerSequence: number | null;
  readonly eligible: boolean;
  readonly findingCodes: readonly CostingPolicyFindingCode[];
}

export interface MethodCompatibilityComparison {
  readonly methodId: CostingMethodId;
  readonly contractVersion: string;
  readonly compatibleWithSuppliedEvidence: boolean;
  readonly eligibilityStatus:
    | 'ELIGIBLE_CONTRACT_ONLY_ADVISORY'
    | 'INSUFFICIENT_HISTORY'
    | 'INELIGIBLE_BLOCKED';
  readonly physicalFefoRelationship: CostingMethodSpecification['physicalFefoRelationship'];
  readonly fefoDivergenceWarning: boolean;
  readonly blockingCodes: readonly CostingPolicyFindingCode[];
  readonly unresolvedOwnerDecisionIds: readonly string[];
}

export interface ReconciliationReadinessSummary {
  readonly openingBalancePaisaInteger: string | null;
  readonly openingBalanceMajorDecimal: string | null;
  readonly openingQuantityScaledInteger: string | null;
  readonly landedCostNetAdjustmentPaisaInteger: string | null;
  readonly landedCostReconcilesExactly: boolean | null;
  readonly currency: SupportedCostCurrency;
  readonly quantityScale: typeof QUANTITY_SCALE;
  readonly inventoryValuationComputed: false;
  readonly cogsComputed: false;
}

export interface CostingPolicyEvaluationResult {
  readonly ok: boolean;
  readonly eligibilityStatus:
    | 'ELIGIBLE_CONTRACT_ONLY_ADVISORY'
    | 'INSUFFICIENT_HISTORY'
    | 'INELIGIBLE_BLOCKED';
  readonly schemaVersion: typeof COSTING_POLICY_SCHEMA_VERSION;
  readonly evaluationId: string | null;
  readonly evaluatedAt: NormalizedTimestamp | null;
  readonly tenantId: TenantId | null;
  readonly methodSpecification: CostingMethodSpecification | null;
  readonly validatedPolicy: CostingPolicyConfig | null;
  readonly comparativeMatrix: readonly MethodCompatibilityComparison[];
  readonly eventChecks: readonly EventEligibilityCheck[];
  readonly reconciliationReadiness: ReconciliationReadinessSummary | null;
  readonly findings: readonly CostingPolicyFinding[];
  readonly truncatedFindingCount: number;
  readonly authorityBoundaries: typeof AUTHORITY_BOUNDARY_MAP;
  readonly unresolvedOwnerDecisions: readonly UnresolvedOwnerDecision[];
  readonly nonClaims: CostingPolicyNonClaims;
}

// ---------------------------------------------------------------------------
// Internal Pure Helpers (Zero Float, Canonical UTF-16 Sort, Cycle Guard)
// ---------------------------------------------------------------------------

const STRICT_INT_RE = /^-?\d+$/;
const SAFE_ID_RE = /^[A-Za-z0-9._:/-]+$/;
const SAFE_TEXT_CTRL_RE = /[\u0000-\u001F\u007F]/;

const VALID_METHODS = new Set<string>(Object.values(CostingMethodId));
const VALID_GRANULARITIES = new Set<string>(Object.values(CostPoolGranularity));
const VALID_PRECISION_STRATEGIES = new Set<string>(Object.values(UnitCostPrecisionStrategy));
const VALID_ROUNDING_MODES = new Set<string>(Object.values(RoundingMode));
const VALID_RESIDUAL_POLICIES = new Set<string>(Object.values(ResidualDistributionPolicy));
const VALID_TIE_BREAKS = new Set<string>(Object.values(TieBreakOrderingRule));
const VALID_BACKDATED_POLICIES = new Set<string>(Object.values(BackdatedReceiptPolicy));
const VALID_LATE_LANDED_POLICIES = new Set<string>(Object.values(LateLandedCostPolicy));
const VALID_RETURN_POLICIES = new Set<string>(Object.values(ReturnCostPolicy));
const VALID_DAMAGE_POLICIES = new Set<string>(Object.values(DamageWriteOffPolicy));
const VALID_OPENING_POLICIES = new Set<string>(Object.values(OpeningBalancePolicy));
const VALID_DISPOSITIONS = new Set<string>(DISPOSITION_BUCKET_KEYS);
const VALID_EVENT_KINDS = new Set<string>([
  InventoryReferenceType.Opening,
  InventoryReferenceType.Grn,
  InventoryReferenceType.Order,
  InventoryReferenceType.Return,
  InventoryReferenceType.Count,
  InventoryReferenceType.Reversal,
  'transfer',
  'damage_loss',
]);
const UNUSABLE_QUALITY_STATUSES = new Set<string>([
  'INVALID',
  'CONFLICTING',
  'STALE',
  'UNVERIFIED',
  'INSUFFICIENT_DATA',
]);
const FEFO_CONFUSION_TOKENS = new Set<string>(['FEFO', 'PHYSICAL_FEFO', 'EXPIRY_FIRST']);
const ALLOCATION_CONFUSION_TOKENS = new Set<string>([
  'LANDED_COST_ALLOCATION',
  'P3_9_3',
  'ALLOCATION_ONLY',
  'WEIGHTED_ALLOCATION',
]);
const FORBIDDEN_TARGET_LIFECYCLE_STATES = new Set<string>([
  'ACTIVE_PRODUCTION',
  'RATIFIED_WITHOUT_OWNER_SIGN_OFF',
  'POSTING_ENABLED',
  'HISTORICAL_RESTATEMENT_APPLIED',
  'ACTIVE',
  'RATIFIED',
]);
const ALLOWED_LIFECYCLE_TRANSITIONS: Readonly<Record<PolicyLifecycleState, readonly PolicyLifecycleState[]>> =
  Object.freeze({
    [PolicyLifecycleState.DraftUnverified]: Object.freeze([
      PolicyLifecycleState.ContractValidated,
      PolicyLifecycleState.Rejected,
    ]),
    [PolicyLifecycleState.ContractValidated]: Object.freeze([
      PolicyLifecycleState.ComparisonReady,
      PolicyLifecycleState.DraftUnverified,
      PolicyLifecycleState.Rejected,
    ]),
    [PolicyLifecycleState.ComparisonReady]: Object.freeze([
      PolicyLifecycleState.AwaitingOwnerRatification,
      PolicyLifecycleState.DraftUnverified,
      PolicyLifecycleState.Rejected,
    ]),
    [PolicyLifecycleState.AwaitingOwnerRatification]: Object.freeze([
      PolicyLifecycleState.DraftUnverified,
      PolicyLifecycleState.Rejected,
    ]),
    [PolicyLifecycleState.Rejected]: Object.freeze([
      PolicyLifecycleState.DraftUnverified,
    ]),
  });

function compareCanonicalStrings(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function isValidIdentifier(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length >= 1 &&
    value.length <= MAX_COST_TEXT_FIELD_LENGTH &&
    value.trim() === value &&
    !SAFE_TEXT_CTRL_RE.test(value) &&
    SAFE_ID_RE.test(value)
  );
}

function parseStrictBigIntString(raw: unknown): bigint | null {
  if (typeof raw !== 'string') return null;
  if (raw.trim() !== raw || !STRICT_INT_RE.test(raw) || raw.length > 30) return null;
  try {
    return BigInt(raw);
  } catch {
    return null;
  }
}

function deepFreeze<T>(value: T, seen = new WeakSet<object>()): T {
  if (typeof value !== 'object' || value === null) return value;
  const obj = value as unknown as object;
  if (seen.has(obj)) return value;
  seen.add(obj);
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) deepFreeze(value[i], seen);
  } else {
    for (const k of Object.keys(value as Record<string, unknown>)) {
      deepFreeze((value as Record<string, unknown>)[k], seen);
    }
  }
  return Object.freeze(value);
}

function fnv1aHex(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

interface FindingCollector {
  readonly findings: CostingPolicyFinding[];
  readonly truncatedCount: number;
  add: (
    code: CostingPolicyFindingCode,
    severity: CostingFindingSeverity,
    field: string,
    recordId: string | null,
    explanation: string,
  ) => void;
  hasBlocking: () => boolean;
}

function createFindingCollector(): FindingCollector {
  const findings: CostingPolicyFinding[] = [];
  let truncatedCount = 0;
  return {
    findings,
    get truncatedCount() {
      return truncatedCount;
    },
    add(code, severity, field, recordId, explanation) {
      if (findings.length >= MAX_COST_EVIDENCE_FINDINGS) {
        truncatedCount += 1;
        return;
      }
      findings.push({ code, severity, field, recordId, explanation });
    },
    hasBlocking() {
      return findings.some((f) => f.severity === 'critical' || f.severity === 'error');
    },
  };
}

function sortFindings(findings: readonly CostingPolicyFinding[]): CostingPolicyFinding[] {
  return [...findings].sort((a, b) => {
    const c1 = compareCanonicalStrings(a.code, b.code);
    if (c1 !== 0) return c1;
    const c2 = compareCanonicalStrings(a.field, b.field);
    if (c2 !== 0) return c2;
    return compareCanonicalStrings(a.recordId ?? '', b.recordId ?? '');
  });
}

function inspectObjectGraph(
  root: unknown,
  path: string,
  maxDepth: number,
  maxNodes: number,
  collector: FindingCollector,
): boolean {
  let visitedNodes = 0;
  const activeStack = new WeakSet<object>();

  function walk(node: unknown, currentPath: string, depth: number): boolean {
    if (node === null || typeof node !== 'object') return true;
    visitedNodes += 1;
    if (visitedNodes > maxNodes) {
      collector.add(
        CostingPolicyFindingCode.StructureLimitExceeded,
        'critical',
        currentPath,
        null,
        `Input exceeded max node count (${maxNodes}).`,
      );
      return false;
    }
    if (depth > maxDepth) {
      collector.add(
        CostingPolicyFindingCode.StructureLimitExceeded,
        'critical',
        currentPath,
        null,
        `Input exceeded max nesting depth (${maxDepth}).`,
      );
      return false;
    }

    const obj = node as object;
    if (activeStack.has(obj)) {
      collector.add(
        CostingPolicyFindingCode.UnsafeObjectStructure,
        'critical',
        currentPath,
        null,
        'Circular reference detected in input.',
      );
      return false;
    }

    if (Array.isArray(node)) {
      activeStack.add(obj);
      for (let i = 0; i < node.length; i++) {
        if (!walk(node[i], `${currentPath}[${i}]`, depth + 1)) {
          activeStack.delete(obj);
          return false;
        }
      }
      activeStack.delete(obj);
      return true;
    }

    if (!isPlainObject(node)) {
      collector.add(
        CostingPolicyFindingCode.UnsafeObjectStructure,
        'critical',
        currentPath,
        null,
        'Non-plain object / class instance detected in input.',
      );
      return false;
    }

    activeStack.add(obj);
    for (const key of Object.getOwnPropertyNames(node)) {
      if (FORBIDDEN_PROTOTYPE_KEYS.has(key)) {
        collector.add(
          CostingPolicyFindingCode.PrototypePollutionKey,
          'critical',
          `${currentPath}.${key}`,
          null,
          `Forbidden prototype-pollution key "${key}" detected.`,
        );
        activeStack.delete(obj);
        return false;
      }
      const desc = Object.getOwnPropertyDescriptor(node, key);
      if (!desc || desc.get || desc.set) {
        collector.add(
          CostingPolicyFindingCode.UnsafeObjectStructure,
          'critical',
          `${currentPath}.${key}`,
          null,
          `Accessor getter/setter property "${key}" is forbidden.`,
        );
        activeStack.delete(obj);
        return false;
      }
      if (!walk(desc.value, `${currentPath}.${key}`, depth + 1)) {
        activeStack.delete(obj);
        return false;
      }
    }
    activeStack.delete(obj);
    return true;
  }

  return walk(root, path, 0);
}

function validateWarehouseAuthorization(
  warehouses: readonly WarehouseId[],
  tenantId: TenantId,
  grant: WarehouseAccessGrant | null | undefined,
  collector: FindingCollector,
): void {
  if (warehouses.length === 0) return;
  if (!grant || !isPlainObject(grant)) {
    collector.add(
      CostingPolicyFindingCode.UnverifiableWarehouseAccess,
      'critical',
      'options.warehouseAccessGrant',
      null,
      'MW-GAP-10: Explicit warehouseAccessGrant required whenever warehouseId is referenced.',
    );
    return;
  }
  if (grant.status !== 'explicit_allowlist' || grant.source !== 'server_verified_allowlist') {
    collector.add(
      CostingPolicyFindingCode.UnverifiableWarehouseAccess,
      'critical',
      'options.warehouseAccessGrant',
      null,
      `MW-GAP-10: Warehouse grant status "${String(grant.status)}" / source "${String(grant.source)}" is not authorized.`,
    );
    return;
  }
  if (grant.tenantId !== tenantId) {
    collector.add(
      CostingPolicyFindingCode.CrossTenantContext,
      'critical',
      'options.warehouseAccessGrant.tenantId',
      null,
      'Warehouse grant tenantId does not match verified auth_token tenantId.',
    );
    return;
  }
  const allowSet = new Set<string>(
    Array.isArray(grant.allowedWarehouseIds) ? grant.allowedWarehouseIds : [],
  );
  for (const wh of [...new Set(warehouses)].sort(compareCanonicalStrings)) {
    if (!allowSet.has(wh)) {
      collector.add(
        CostingPolicyFindingCode.UnauthorizedWarehouseAccess,
        'critical',
        'warehouseId',
        wh,
        `Warehouse "${wh}" is not authorized in verified allowlist (MW-GAP-10).`,
      );
    }
  }
}

// ---------------------------------------------------------------------------
// Side-by-Side Comparative Matrix Builder (Policy-Neutral)
// ---------------------------------------------------------------------------

export function compareCostingMethodsSideBySide(
  historicalContinuity: HistoricalContinuitySummary,
  events: readonly CostingEvidenceEventDescriptor[],
): readonly MethodCompatibilityComparison[] {
  const methods: readonly CostingMethodId[] = [
    CostingMethodId.FifoFinancial,
    CostingMethodId.MovingWeightedAverage,
    CostingMethodId.SpecificIdentificationBatch,
  ];
  const results: MethodCompatibilityComparison[] = [];

  for (const methodId of methods) {
    const spec = COSTING_METHOD_SPECIFICATIONS[methodId];
    const codes = new Set<CostingPolicyFindingCode>();

    if (historicalContinuity.observedCurrency !== SUPPORTED_COST_CURRENCY) {
      codes.add(CostingPolicyFindingCode.CurrencyMismatch);
    }
    if (historicalContinuity.hasVerifiedOpeningBalance !== true) {
      codes.add(CostingPolicyFindingCode.MissingOpeningBalance);
    }
    if (!historicalContinuity.hasCompleteReceiptHistory) {
      codes.add(CostingPolicyFindingCode.InsufficientHistoricalEvidence);
    }
    if (historicalContinuity.hasUnresolvedGapOrBackdatedEvent) {
      codes.add(CostingPolicyFindingCode.BackdatedEventBlocked);
    }
    if (historicalContinuity.hasConflictingSourceEvidence) {
      codes.add(CostingPolicyFindingCode.ConflictingEvidence);
    }

    for (const ev of events) {
      if (ev.condition !== EvidenceCondition.Verified) {
        codes.add(CostingPolicyFindingCode.UnverifiedEvidence);
      }
      if (ev.ledgerSequence === null || !Number.isSafeInteger(ev.ledgerSequence)) {
        codes.add(CostingPolicyFindingCode.MissingLedgerSequence);
      }
      if (
        methodId === CostingMethodId.SpecificIdentificationBatch &&
        (!ev.batchId || ev.batchId.trim().length === 0)
      ) {
        codes.add(CostingPolicyFindingCode.MissingBatchIdentity);
      }
      if (
        ev.eventKind === InventoryReferenceType.Return &&
        (!ev.originalReceiptRefId ||
          (methodId === CostingMethodId.SpecificIdentificationBatch && !ev.batchId))
      ) {
        codes.add(CostingPolicyFindingCode.IncompleteReturnProvenance);
      }
    }

    const sortedCodes = [...codes].sort(compareCanonicalStrings);
    const hasHistoryIssue =
      sortedCodes.includes(CostingPolicyFindingCode.MissingOpeningBalance) ||
      sortedCodes.includes(CostingPolicyFindingCode.InsufficientHistoricalEvidence) ||
      sortedCodes.includes(CostingPolicyFindingCode.MissingBatchIdentity);
    const compatible = sortedCodes.length === 0;

    results.push({
      methodId,
      contractVersion: spec.contractVersion,
      compatibleWithSuppliedEvidence: compatible,
      eligibilityStatus: compatible
        ? 'ELIGIBLE_CONTRACT_ONLY_ADVISORY'
        : hasHistoryIssue
          ? 'INSUFFICIENT_HISTORY'
          : 'INELIGIBLE_BLOCKED',
      physicalFefoRelationship: spec.physicalFefoRelationship,
      fefoDivergenceWarning:
        methodId === CostingMethodId.FifoFinancial &&
        historicalContinuity.physicalFefoActive &&
        historicalContinuity.fefoOrderMayDivergeFromReceiptOrder,
      blockingCodes: sortedCodes,
      unresolvedOwnerDecisionIds: spec.unresolvedOwnerDecisionIds,
    });
  }

  return deepFreeze(results);
}

// ---------------------------------------------------------------------------
// Policy Lifecycle Transition Guard (Blocks Unauthorized Production Activation)
// ---------------------------------------------------------------------------

export interface PolicyLifecycleTransitionResult {
  readonly ok: boolean;
  readonly fromState: string;
  readonly toState: string;
  readonly allowed: boolean;
  readonly finding: CostingPolicyFinding | null;
  readonly nonClaims: CostingPolicyNonClaims;
}

export function validateCostingLifecycleTransition(
  fromState: unknown,
  toState: unknown,
): PolicyLifecycleTransitionResult {
  if (typeof toState === 'string' && FORBIDDEN_TARGET_LIFECYCLE_STATES.has(toState.toUpperCase())) {
    return deepFreeze({
      ok: false,
      fromState: String(fromState),
      toState,
      allowed: false,
      finding: {
        code: CostingPolicyFindingCode.UnsupportedLifecycleTransition,
        severity: 'critical',
        field: 'lifecycle.toState',
        recordId: null,
        explanation: `Transition to "${toState}" is permanently blocked in P3.9.4; no costing policy can be ratified or activated without authorized owner sign-off and cleared production blockers.`,
      },
      nonClaims: COSTING_POLICY_NON_CLAIMS,
    });
  }

  const allowedTargets =
    typeof fromState === 'string'
      ? ALLOWED_LIFECYCLE_TRANSITIONS[fromState as PolicyLifecycleState]
      : undefined;
  if (!allowedTargets || typeof toState !== 'string' || !allowedTargets.includes(toState as PolicyLifecycleState)) {
    return deepFreeze({
      ok: false,
      fromState: String(fromState),
      toState: String(toState),
      allowed: false,
      finding: {
        code: CostingPolicyFindingCode.UnsupportedLifecycleTransition,
        severity: 'error',
        field: 'lifecycle',
        recordId: null,
        explanation: `Lifecycle transition "${String(fromState)}" -> "${String(toState)}" is not allowed.`,
      },
      nonClaims: COSTING_POLICY_NON_CLAIMS,
    });
  }

  return deepFreeze({
    ok: true,
    fromState: fromState as string,
    toState,
    allowed: true,
    finding: null,
    nonClaims: COSTING_POLICY_NON_CLAIMS,
  });
}

// ---------------------------------------------------------------------------
// Public Entry Point: Policy & Evidence Compatibility Evaluation
// ---------------------------------------------------------------------------

function failEvaluation(
  collector: FindingCollector,
  extra: Partial<{
    evaluatedAt: NormalizedTimestamp | null;
    tenantId: TenantId | null;
    methodSpecification: CostingMethodSpecification | null;
    comparativeMatrix: readonly MethodCompatibilityComparison[];
    eventChecks: readonly EventEligibilityCheck[];
    reconciliationReadiness: ReconciliationReadinessSummary | null;
  }> = {},
): CostingPolicyEvaluationResult {
  const sorted = sortFindings(collector.findings);
  const hasHistoryBlock = sorted.some(
    (f) =>
      f.code === CostingPolicyFindingCode.MissingOpeningBalance ||
      f.code === CostingPolicyFindingCode.InsufficientHistoricalEvidence ||
      f.code === CostingPolicyFindingCode.MissingBatchIdentity,
  );
  return deepFreeze({
    ok: false,
    eligibilityStatus: hasHistoryBlock ? 'INSUFFICIENT_HISTORY' : 'INELIGIBLE_BLOCKED',
    schemaVersion: COSTING_POLICY_SCHEMA_VERSION,
    evaluationId: null,
    evaluatedAt: extra.evaluatedAt ?? null,
    tenantId: extra.tenantId ?? null,
    methodSpecification: extra.methodSpecification ?? null,
    validatedPolicy: null,
    comparativeMatrix: extra.comparativeMatrix ?? [],
    eventChecks: extra.eventChecks ?? [],
    reconciliationReadiness: extra.reconciliationReadiness ?? null,
    findings: sorted,
    truncatedFindingCount: collector.truncatedCount,
    authorityBoundaries: AUTHORITY_BOUNDARY_MAP,
    unresolvedOwnerDecisions: COSTING_POLICY_OWNER_DECISIONS,
    nonClaims: COSTING_POLICY_NON_CLAIMS,
  });
}

export function evaluateCostingPolicyCompatibility(
  request: unknown,
  options: CostingPolicyEvaluationOptions = {},
): CostingPolicyEvaluationResult {
  const collector = createFindingCollector();

  const maxCollectionSize =
    typeof options.maxCollectionSize === 'number' &&
    Number.isSafeInteger(options.maxCollectionSize) &&
    options.maxCollectionSize > 0 &&
    options.maxCollectionSize <= MAX_COST_EVIDENCE_COLLECTION_SIZE
      ? options.maxCollectionSize
      : MAX_COST_EVIDENCE_COLLECTION_SIZE;
  const maxNestingDepth =
    typeof options.maxNestingDepth === 'number' &&
    Number.isSafeInteger(options.maxNestingDepth) &&
    options.maxNestingDepth > 0 &&
    options.maxNestingDepth <= MAX_COST_EVIDENCE_NESTING_DEPTH
      ? options.maxNestingDepth
      : MAX_COST_EVIDENCE_NESTING_DEPTH;
  const maxTotalNodes =
    typeof options.maxTotalNodes === 'number' &&
    Number.isSafeInteger(options.maxTotalNodes) &&
    options.maxTotalNodes > 0 &&
    options.maxTotalNodes <= MAX_COST_EVIDENCE_TOTAL_NODES
      ? options.maxTotalNodes
      : MAX_COST_EVIDENCE_TOTAL_NODES;

  // 1. Hardening & graph validation.
  if (!isPlainObject(request)) {
    collector.add(
      CostingPolicyFindingCode.MalformedInput,
      'critical',
      'request',
      null,
      'Evaluation request must be a plain object.',
    );
    return failEvaluation(collector);
  }
  if (!inspectObjectGraph(request, 'request', maxNestingDepth, maxTotalNodes, collector)) {
    return failEvaluation(collector);
  }

  const req = request as unknown as CostingPolicyEvaluationRequest;

  if (req.schemaVersion !== COSTING_POLICY_SCHEMA_VERSION) {
    collector.add(
      CostingPolicyFindingCode.SchemaVersionMismatch,
      'critical',
      'request.schemaVersion',
      null,
      `Expected schemaVersion "${COSTING_POLICY_SCHEMA_VERSION}".`,
    );
    return failEvaluation(collector);
  }

  // 2. Verified auth_token TenantContext.
  const ctx = options.trustedTenantContext;
  if (!ctx || !isPlainObject(ctx)) {
    collector.add(
      CostingPolicyFindingCode.MissingTenantContext,
      'critical',
      'options.trustedTenantContext',
      null,
      'Verified TenantContext (source: auth_token) is required.',
    );
    return failEvaluation(collector);
  }
  if (ctx.source !== 'auth_token' || !isValidIdentifier(ctx.tenantId)) {
    collector.add(
      CostingPolicyFindingCode.UntrustedTenantContext,
      'critical',
      'options.trustedTenantContext',
      null,
      `TenantContext must originate from "auth_token", received "${String(ctx.source)}".`,
    );
    return failEvaluation(collector);
  }
  const trustedTenantId = ctx.tenantId as TenantId;

  // 3. Explicit referenceTime (zero Date.now()).
  const refParsed = parseStrictIsoTimestamp(req.referenceTime, 'request.referenceTime');
  if (!refParsed.valid) {
    collector.add(
      CostingPolicyFindingCode.InvalidTimestamp,
      'error',
      'request.referenceTime',
      null,
      refParsed.explanation,
    );
    return failEvaluation(collector, { tenantId: trustedTenantId });
  }
  const evaluatedAt = refParsed.value;

  // 4. Validate common policy interface (zero silent defaults).
  const policy = req.policy;
  if (!isPlainObject(policy)) {
    collector.add(
      CostingPolicyFindingCode.MalformedInput,
      'critical',
      'request.policy',
      null,
      'An explicit CostingPolicyConfig plain object is required.',
    );
    return failEvaluation(collector, { evaluatedAt, tenantId: trustedTenantId });
  }

  if (policy.schemaVersion !== COSTING_POLICY_SCHEMA_VERSION) {
    collector.add(
      CostingPolicyFindingCode.SchemaVersionMismatch,
      'critical',
      'policy.schemaVersion',
      null,
      `Expected policy.schemaVersion "${COSTING_POLICY_SCHEMA_VERSION}".`,
    );
  }
  if (!isValidIdentifier(policy.policyId) || !isValidIdentifier(policy.policyVersion)) {
    collector.add(
      CostingPolicyFindingCode.InvalidPolicyField,
      'error',
      'policy.policyId',
      null,
      'policyId and policyVersion must be valid non-empty identifiers.',
    );
  }
  if (policy.tenantId !== undefined && policy.tenantId !== null && policy.tenantId !== trustedTenantId) {
    collector.add(
      CostingPolicyFindingCode.CrossTenantContext,
      'critical',
      'policy.tenantId',
      null,
      'Policy tenantId does not match verified auth_token tenantId.',
    );
  }

  // Method selection & critical distinction checks (FEFO / P3.9.3 allocation).
  if (policy.method === undefined || policy.method === null || policy.method === ('' as CostingMethodId)) {
    collector.add(
      CostingPolicyFindingCode.MissingMethodSelection,
      'critical',
      'policy.method',
      null,
      'Explicit costing method selection is required; no default accounting method exists.',
    );
    return failEvaluation(collector, { evaluatedAt, tenantId: trustedTenantId });
  }
  const rawMethodUpper = String(policy.method).toUpperCase();
  if (FEFO_CONFUSION_TOKENS.has(rawMethodUpper)) {
    collector.add(
      CostingPolicyFindingCode.FefoNotACostingMethod,
      'critical',
      'policy.method',
      null,
      'Physical FEFO (P3.4) is an expiry-picking rule, NEVER a financial costing method.',
    );
    return failEvaluation(collector, { evaluatedAt, tenantId: trustedTenantId });
  }
  if (ALLOCATION_CONFUSION_TOKENS.has(rawMethodUpper)) {
    collector.add(
      CostingPolicyFindingCode.AllocationNotACostingMethod,
      'critical',
      'policy.method',
      null,
      'P3.9.3 landed-cost allocation is an adjustment allocator, NEVER an accounting costing method.',
    );
    return failEvaluation(collector, { evaluatedAt, tenantId: trustedTenantId });
  }
  if (!VALID_METHODS.has(String(policy.method))) {
    collector.add(
      CostingPolicyFindingCode.UnsupportedMethod,
      'critical',
      'policy.method',
      null,
      `Unsupported costing method "${String(policy.method)}".`,
    );
    return failEvaluation(collector, { evaluatedAt, tenantId: trustedTenantId });
  }

  const methodSpec = COSTING_METHOD_SPECIFICATIONS[policy.method];
  if (policy.methodContractVersion !== METHOD_CONTRACT_VERSIONS[policy.method]) {
    collector.add(
      CostingPolicyFindingCode.MethodContractVersionMismatch,
      'critical',
      'policy.methodContractVersion',
      null,
      `Expected methodContractVersion "${METHOD_CONTRACT_VERSIONS[policy.method]}" for method "${policy.method}".`,
    );
  }

  // Currency & unit checks.
  if (policy.currency !== SUPPORTED_COST_CURRENCY) {
    collector.add(
      CostingPolicyFindingCode.CurrencyMismatch,
      'critical',
      'policy.currency',
      null,
      `Only "${SUPPORTED_COST_CURRENCY}" is supported without FX conversion; received "${String(policy.currency)}".`,
    );
  }
  if (!isValidIdentifier(policy.baseUnitId)) {
    collector.add(
      CostingPolicyFindingCode.UnitMismatch,
      'error',
      'policy.baseUnitId',
      null,
      'Explicit baseUnitId is required.',
    );
  }

  // Pool granularity vs method compatibility checks.
  if (!VALID_GRANULARITIES.has(String(policy.costPoolGranularity))) {
    collector.add(
      CostingPolicyFindingCode.InvalidPolicyField,
      'critical',
      'policy.costPoolGranularity',
      null,
      `Invalid or missing costPoolGranularity "${String(policy.costPoolGranularity)}".`,
    );
  } else if (!methodSpec.requiredPoolGranularities.includes(policy.costPoolGranularity)) {
    collector.add(
      CostingPolicyFindingCode.ConflictingConfiguration,
      'critical',
      'policy.costPoolGranularity',
      null,
      `Pool granularity "${policy.costPoolGranularity}" conflicts with method "${policy.method}" (allowed: ${methodSpec.requiredPoolGranularities.join(', ')}).`,
    );
  }

  // Precision & rounding checks (zero silent rounding).
  if (!VALID_PRECISION_STRATEGIES.has(String(policy.unitCostPrecisionStrategy))) {
    collector.add(
      CostingPolicyFindingCode.MissingExplicitPrecisionPolicy,
      'critical',
      'policy.unitCostPrecisionStrategy',
      null,
      'Explicit unitCostPrecisionStrategy is required.',
    );
  } else if (policy.unitCostPrecisionStrategy === UnitCostPrecisionStrategy.ExactRationalUnrounded) {
    if (policy.explicitUnitCostDecimalPlaces !== null || policy.explicitRoundingMode !== null) {
      collector.add(
        CostingPolicyFindingCode.ConflictingConfiguration,
        'error',
        'policy.unitCostPrecisionStrategy',
        null,
        'EXACT_RATIONAL_UNROUNDED must set explicitUnitCostDecimalPlaces=null and explicitRoundingMode=null.',
      );
    }
  } else {
    if (
      typeof policy.explicitUnitCostDecimalPlaces !== 'number' ||
      !Number.isSafeInteger(policy.explicitUnitCostDecimalPlaces) ||
      policy.explicitUnitCostDecimalPlaces < MIN_EXPLICIT_UNIT_COST_DECIMALS ||
      policy.explicitUnitCostDecimalPlaces > MAX_EXPLICIT_UNIT_COST_DECIMALS
    ) {
      collector.add(
        CostingPolicyFindingCode.MissingExplicitPrecisionPolicy,
        'critical',
        'policy.explicitUnitCostDecimalPlaces',
        null,
        `FIXED_SCALE_BIGINT_EXPLICIT requires integer decimal places in [${MIN_EXPLICIT_UNIT_COST_DECIMALS}, ${MAX_EXPLICIT_UNIT_COST_DECIMALS}].`,
      );
    }
    if (!VALID_ROUNDING_MODES.has(String(policy.explicitRoundingMode))) {
      collector.add(
        CostingPolicyFindingCode.InvalidRoundingPolicy,
        'critical',
        'policy.explicitRoundingMode',
        null,
        'FIXED_SCALE_BIGINT_EXPLICIT requires an explicit RoundingMode (HALF_UP, FLOOR, or TRUNC).',
      );
    }
  }

  if (!VALID_RESIDUAL_POLICIES.has(String(policy.residualPolicy))) {
    collector.add(
      CostingPolicyFindingCode.MissingResidualPolicy,
      'critical',
      'policy.residualPolicy',
      null,
      'Explicit P3.9.3 residualPolicy is required.',
    );
  }
  if (!VALID_TIE_BREAKS.has(String(policy.tieBreakOrdering))) {
    collector.add(
      CostingPolicyFindingCode.InvalidPolicyField,
      'critical',
      'policy.tieBreakOrdering',
      null,
      'Explicit tieBreakOrdering rule is required.',
    );
  }

  // Physical FEFO separation assertion.
  if (
    !isPlainObject(policy.physicalFefoSeparation) ||
    policy.physicalFefoSeparation.physicalPickingAuthority !== 'P3_4_FEFO_AUTHORITY' ||
    policy.physicalFefoSeparation.assumeFefoEqualsFinancialCostOrder !== false
  ) {
    collector.add(
      CostingPolicyFindingCode.FefoConflationForbidden,
      'critical',
      'policy.physicalFefoSeparation',
      null,
      'Must explicitly declare physicalPickingAuthority="P3_4_FEFO_AUTHORITY" and assumeFefoEqualsFinancialCostOrder=false.',
    );
  }

  // Policy gates for backdated, late landed cost, returns, damage, free goods, tax, opening balance.
  if (!VALID_BACKDATED_POLICIES.has(String(policy.backdatedReceiptPolicy))) {
    collector.add(CostingPolicyFindingCode.InvalidPolicyField, 'error', 'policy.backdatedReceiptPolicy', null, 'Explicit backdatedReceiptPolicy required.');
  }
  if (!VALID_LATE_LANDED_POLICIES.has(String(policy.lateLandedCostPolicy))) {
    collector.add(CostingPolicyFindingCode.InvalidPolicyField, 'error', 'policy.lateLandedCostPolicy', null, 'Explicit lateLandedCostPolicy required.');
  }
  if (!VALID_RETURN_POLICIES.has(String(policy.returnCostPolicy))) {
    collector.add(CostingPolicyFindingCode.InvalidPolicyField, 'error', 'policy.returnCostPolicy', null, 'Explicit returnCostPolicy required.');
  }
  if (!VALID_DAMAGE_POLICIES.has(String(policy.damageWriteOffPolicy))) {
    collector.add(CostingPolicyFindingCode.InvalidPolicyField, 'error', 'policy.damageWriteOffPolicy', null, 'Explicit damageWriteOffPolicy required.');
  }
  if (policy.freeGoodsPolicy !== 'UNCONFIGURED_REJECT') {
    collector.add(
      CostingPolicyFindingCode.FreeGoodsPolicyBlocked,
      'critical',
      'policy.freeGoodsPolicy',
      null,
      'Free-goods valuation/dilution is blocked until owner decision OD-05 is ratified.',
    );
  }
  if (
    policy.taxCapitalizationPolicy !== 'UNCONFIGURED_REJECT' &&
    policy.taxCapitalizationPolicy !== 'EXCLUDE_UNLESS_EXPLICITLY_NON_RECOVERABLE'
  ) {
    collector.add(
      CostingPolicyFindingCode.TaxInferenceForbidden,
      'critical',
      'policy.taxCapitalizationPolicy',
      null,
      'Tax capitalization cannot infer recoverability; must be UNCONFIGURED_REJECT or EXCLUDE_UNLESS_EXPLICITLY_NON_RECOVERABLE.',
    );
  }
  if (!VALID_OPENING_POLICIES.has(String(policy.openingBalancePolicy))) {
    collector.add(CostingPolicyFindingCode.InvalidPolicyField, 'error', 'policy.openingBalancePolicy', null, 'Explicit openingBalancePolicy required.');
  }

  // Method-specific config blocks & cross-method conflict guards.
  const hasFifo = policy.fifoConfig !== undefined && policy.fifoConfig !== null;
  const hasMwa = policy.movingWeightedAverageConfig !== undefined && policy.movingWeightedAverageConfig !== null;
  const hasBatch = policy.specificBatchConfig !== undefined && policy.specificBatchConfig !== null;

  if (policy.method === CostingMethodId.FifoFinancial) {
    if (hasMwa || hasBatch) {
      collector.add(CostingPolicyFindingCode.ConflictingConfiguration, 'critical', 'policy', null, 'FIFO_FINANCIAL cannot include movingWeightedAverageConfig or specificBatchConfig.');
    }
    if (
      !hasFifo ||
      !isPlainObject(policy.fifoConfig) ||
      policy.fifoConfig.layerExhaustionMode !== 'EXACT_CONSUME_FIFO_ORDER' ||
      policy.fifoConfig.allowNegativeLayerBalance !== false ||
      policy.fifoConfig.requireLedgerSequenceMonotonicity !== true
    ) {
      collector.add(CostingPolicyFindingCode.ConflictingConfiguration, 'critical', 'policy.fifoConfig', null, 'FIFO_FINANCIAL requires valid fifoConfig with allowNegativeLayerBalance=false and requireLedgerSequenceMonotonicity=true.');
    }
  } else if (policy.method === CostingMethodId.MovingWeightedAverage) {
    if (hasFifo || hasBatch) {
      collector.add(CostingPolicyFindingCode.ConflictingConfiguration, 'critical', 'policy', null, 'MOVING_WEIGHTED_AVERAGE cannot include fifoConfig or specificBatchConfig.');
    }
    if (
      !hasMwa ||
      !isPlainObject(policy.movingWeightedAverageConfig) ||
      policy.movingWeightedAverageConfig.recalculationTrigger !== 'ON_COST_BEARING_RECEIPT' ||
      (policy.movingWeightedAverageConfig.driftProtectionMode !== 'EXACT_RATIONAL_INTERNAL' &&
        policy.movingWeightedAverageConfig.driftProtectionMode !== 'EXPLICIT_SCALE_BOUNDED') ||
      policy.movingWeightedAverageConfig.allowNegativePoolBalance !== false
    ) {
      collector.add(CostingPolicyFindingCode.ConflictingConfiguration, 'critical', 'policy.movingWeightedAverageConfig', null, 'MOVING_WEIGHTED_AVERAGE requires valid movingWeightedAverageConfig with allowNegativePoolBalance=false.');
    }
  } else if (policy.method === CostingMethodId.SpecificIdentificationBatch) {
    if (hasFifo || hasMwa) {
      collector.add(CostingPolicyFindingCode.ConflictingConfiguration, 'critical', 'policy', null, 'SPECIFIC_IDENTIFICATION_BATCH cannot include fifoConfig or movingWeightedAverageConfig.');
    }
    if (
      !hasBatch ||
      !isPlainObject(policy.specificBatchConfig) ||
      policy.specificBatchConfig.requireMandatoryBatchIdOnAllMovements !== true ||
      policy.specificBatchConfig.allowUnbatchedFallback !== false ||
      policy.specificBatchConfig.requireBatchIdMatchWithP34 !== true ||
      policy.specificBatchConfig.allowCrossBatchCostPooling !== false
    ) {
      collector.add(CostingPolicyFindingCode.ConflictingConfiguration, 'critical', 'policy.specificBatchConfig', null, 'SPECIFIC_IDENTIFICATION_BATCH requires strict batch-only config with zero unbatched fallback and zero cross-batch pooling.');
    }
  }

  // 5. Validate historicalContinuity & optional P3.9.2/P3.9.3 inputs.
  const hc = req.historicalContinuity;
  if (!isPlainObject(hc)) {
    collector.add(CostingPolicyFindingCode.MalformedInput, 'critical', 'request.historicalContinuity', null, 'Explicit historicalContinuity summary is required.');
    return failEvaluation(collector, { evaluatedAt, tenantId: trustedTenantId, methodSpecification: methodSpec });
  }

  if (hc.observedCurrency !== SUPPORTED_COST_CURRENCY || (isValidIdentifier(policy.baseUnitId) && hc.observedCurrency !== policy.currency)) {
    collector.add(
      CostingPolicyFindingCode.CurrencyMismatch,
      'critical',
      'historicalContinuity.observedCurrency',
      null,
      `Observed currency "${String(hc.observedCurrency)}" does not match policy/supported currency "${SUPPORTED_COST_CURRENCY}".`,
    );
  }
  if (isValidIdentifier(policy.baseUnitId) && hc.observedBaseUnitId !== policy.baseUnitId) {
    collector.add(
      CostingPolicyFindingCode.UnitMismatch,
      'error',
      'historicalContinuity.observedBaseUnitId',
      null,
      `Observed unit "${String(hc.observedBaseUnitId)}" does not match policy.baseUnitId "${policy.baseUnitId}".`,
    );
  }
  if (hc.hasVerifiedOpeningBalance !== true) {
    collector.add(
      CostingPolicyFindingCode.MissingOpeningBalance,
      'error',
      'historicalContinuity.hasVerifiedOpeningBalance',
      null,
      'Verified opening balance is missing or unknown; opening cost layers are NEVER invented.',
    );
  }
  if (!hc.hasCompleteReceiptHistory) {
    collector.add(
      CostingPolicyFindingCode.InsufficientHistoricalEvidence,
      'error',
      'historicalContinuity.hasCompleteReceiptHistory',
      null,
      'Complete historical receipt evidence is required before evaluating costing method eligibility.',
    );
  }
  if (hc.hasUnresolvedGapOrBackdatedEvent) {
    collector.add(
      CostingPolicyFindingCode.BackdatedEventBlocked,
      'error',
      'historicalContinuity.hasUnresolvedGapOrBackdatedEvent',
      null,
      'Unresolved historical gap or backdated event blocks automatic evaluation.',
    );
  }
  if (hc.hasConflictingSourceEvidence) {
    collector.add(
      CostingPolicyFindingCode.ConflictingEvidence,
      'critical',
      'historicalContinuity.hasConflictingSourceEvidence',
      null,
      'Conflicting source evidence detected.',
    );
  }

  let openingBalanceBigInt: bigint | null = null;
  let openingQtyBigInt: bigint | null = null;
  if (hc.openingBalancePaisaInteger !== undefined && hc.openingBalancePaisaInteger !== null) {
    openingBalanceBigInt = parseStrictBigIntString(hc.openingBalancePaisaInteger);
    if (openingBalanceBigInt === null || openingBalanceBigInt < 0n || openingBalanceBigInt > MAX_COST_PAISA) {
      collector.add(
        CostingPolicyFindingCode.OverflowDetected,
        'critical',
        'historicalContinuity.openingBalancePaisaInteger',
        null,
        'openingBalancePaisaInteger must be a non-negative integer paisa string within MAX_COST_PAISA.',
      );
      openingBalanceBigInt = null;
    }
  }
  if (hc.openingQuantityScaledInteger !== undefined && hc.openingQuantityScaledInteger !== null) {
    openingQtyBigInt = parseStrictBigIntString(hc.openingQuantityScaledInteger);
    if (openingQtyBigInt === null || openingQtyBigInt < 0n || openingQtyBigInt > MAX_COST_PAISA) {
      collector.add(
        CostingPolicyFindingCode.OverflowDetected,
        'critical',
        'historicalContinuity.openingQuantityScaledInteger',
        null,
        'openingQuantityScaledInteger must be a non-negative integer scaled quantity within MAX_COST_PAISA.',
      );
      openingQtyBigInt = null;
    }
  }

  const referencedWarehouses: WarehouseId[] = [];

  // Optional P3.9.2 snapshot check.
  if (req.sourceSnapshot !== undefined && req.sourceSnapshot !== null) {
    if (!isPlainObject(req.sourceSnapshot)) {
      collector.add(CostingPolicyFindingCode.MalformedInput, 'error', 'request.sourceSnapshot', null, 'sourceSnapshot must be a plain object.');
    } else {
      if (req.sourceSnapshot.schemaVersion !== COST_EVIDENCE_SCHEMA_VERSION) {
        collector.add(CostingPolicyFindingCode.SchemaVersionMismatch, 'critical', 'sourceSnapshot.schemaVersion', null, `Expected "${COST_EVIDENCE_SCHEMA_VERSION}".`);
      }
      if (req.sourceSnapshot.tenantIdentitySource !== 'auth_token' || req.sourceSnapshot.tenantId !== trustedTenantId) {
        collector.add(CostingPolicyFindingCode.CrossTenantContext, 'critical', 'sourceSnapshot.tenantId', null, 'sourceSnapshot tenant mismatch.');
      }
      if (req.sourceSnapshot.currency !== SUPPORTED_COST_CURRENCY) {
        collector.add(CostingPolicyFindingCode.CurrencyMismatch, 'critical', 'sourceSnapshot.currency', null, `Unsupported snapshot currency "${String(req.sourceSnapshot.currency)}".`);
      }
      if (req.sourceSnapshot.warehouseId) {
        referencedWarehouses.push(req.sourceSnapshot.warehouseId);
      }
    }
  }

  // Optional P3.9.2 quality summary check.
  if (req.sourceQuality !== undefined && req.sourceQuality !== null) {
    if (
      !isPlainObject(req.sourceQuality) ||
      req.sourceQuality.isUsableDownstream !== true ||
      UNUSABLE_QUALITY_STATUSES.has(String(req.sourceQuality.status))
    ) {
      collector.add(
        CostingPolicyFindingCode.StaleOrUnusableEvidence,
        'error',
        'request.sourceQuality',
        null,
        `Evidence quality "${String(req.sourceQuality?.status)}" is not usable.`,
      );
    }
  }

  // Optional P3.9.3 landed-cost allocation cross-check.
  let landedCostNetStr: string | null = null;
  let landedCostReconciles: boolean | null = null;
  if (req.landedCostAllocation !== undefined && req.landedCostAllocation !== null) {
    const lca = req.landedCostAllocation;
    if (!isPlainObject(lca) || lca.schemaVersion !== LANDED_COST_ALLOCATION_SCHEMA_VERSION) {
      collector.add(
        CostingPolicyFindingCode.SchemaVersionMismatch,
        'critical',
        'request.landedCostAllocation.schemaVersion',
        null,
        `Expected landedCostAllocation schemaVersion "${LANDED_COST_ALLOCATION_SCHEMA_VERSION}".`,
      );
    } else if (lca.tenantId !== trustedTenantId || lca.tenantIdentitySource !== 'auth_token') {
      collector.add(
        CostingPolicyFindingCode.CrossTenantContext,
        'critical',
        'request.landedCostAllocation.tenantId',
        null,
        'landedCostAllocation tenantId does not match verified auth_token tenantId.',
      );
    } else if (lca.currency !== SUPPORTED_COST_CURRENCY) {
      collector.add(
        CostingPolicyFindingCode.CurrencyMismatch,
        'critical',
        'request.landedCostAllocation.currency',
        null,
        'landedCostAllocation currency mismatch.',
      );
    } else if (lca.reconciliation?.reconcilesExactly !== true || lca.reconciliation?.overallReconciliationDeltaPaisa !== '0') {
      collector.add(
        CostingPolicyFindingCode.LandedCostAllocationMismatch,
        'critical',
        'request.landedCostAllocation.reconciliation',
        null,
        'P3.9.3 landed-cost allocation does not reconcile exactly to zero delta.',
      );
      landedCostReconciles = false;
    } else {
      landedCostNetStr = lca.reconciliation.netComponentTotal.paisaInteger;
      landedCostReconciles = true;
    }
  }

  // 6. Validate movement/event descriptors (causal sequence, running qty, batch, returns, damage).
  const rawEvents = req.events ?? [];
  if (!Array.isArray(rawEvents)) {
    collector.add(CostingPolicyFindingCode.MalformedInput, 'error', 'request.events', null, 'events must be an array.');
    return failEvaluation(collector, { evaluatedAt, tenantId: trustedTenantId, methodSpecification: methodSpec });
  }
  if (rawEvents.length > maxCollectionSize) {
    collector.add(CostingPolicyFindingCode.CollectionLimitExceeded, 'critical', 'request.events', null, `events exceeded max collection size (${maxCollectionSize}).`);
    return failEvaluation(collector, { evaluatedAt, tenantId: trustedTenantId, methodSpecification: methodSpec });
  }

  const orderedEvents = [...rawEvents].sort((a, b) => {
    const seqA = typeof a?.ledgerSequence === 'number' && Number.isSafeInteger(a.ledgerSequence) ? a.ledgerSequence : Number.MAX_SAFE_INTEGER;
    const seqB = typeof b?.ledgerSequence === 'number' && Number.isSafeInteger(b.ledgerSequence) ? b.ledgerSequence : Number.MAX_SAFE_INTEGER;
    if (seqA !== seqB) return seqA - seqB;
    return compareCanonicalStrings(String(a?.eventId ?? ''), String(b?.eventId ?? ''));
  });

  const seenSequences = new Set<number>();
  const eventChecks: EventEligibilityCheck[] = [];
  let runningQty = openingQtyBigInt ?? 0n;
  let lastEffectiveMs: number | null = null;

  for (let i = 0; i < orderedEvents.length; i++) {
    const rawEv = orderedEvents[i];
    const evCodes: CostingPolicyFindingCode[] = [];
    if (!isPlainObject(rawEv) || !isValidIdentifier(rawEv.eventId)) {
      collector.add(CostingPolicyFindingCode.MalformedInput, 'error', `events[${i}]`, null, 'Invalid event descriptor.');
      continue;
    }
    const ev = rawEv as unknown as CostingEvidenceEventDescriptor;

    if (ev.tenantId !== trustedTenantId) {
      evCodes.push(CostingPolicyFindingCode.CrossTenantContext);
      collector.add(CostingPolicyFindingCode.CrossTenantContext, 'critical', `events.${ev.eventId}.tenantId`, ev.eventId, 'Event tenantId does not match auth_token tenantId.');
    }
    if (ev.warehouseId) {
      referencedWarehouses.push(ev.warehouseId);
    }
    if (!VALID_EVENT_KINDS.has(String(ev.eventKind))) {
      evCodes.push(CostingPolicyFindingCode.MalformedInput);
      collector.add(CostingPolicyFindingCode.MalformedInput, 'error', `events.${ev.eventId}.eventKind`, ev.eventId, `Unsupported eventKind "${String(ev.eventKind)}".`);
    }
    if (ev.currency !== SUPPORTED_COST_CURRENCY) {
      evCodes.push(CostingPolicyFindingCode.CurrencyMismatch);
      collector.add(CostingPolicyFindingCode.CurrencyMismatch, 'critical', `events.${ev.eventId}.currency`, ev.eventId, `Event currency "${String(ev.currency)}" does not match "${SUPPORTED_COST_CURRENCY}".`);
    }
    if (isValidIdentifier(policy.baseUnitId) && ev.baseUnitId !== policy.baseUnitId) {
      evCodes.push(CostingPolicyFindingCode.UnitMismatch);
      collector.add(CostingPolicyFindingCode.UnitMismatch, 'error', `events.${ev.eventId}.baseUnitId`, ev.eventId, `Event unit "${String(ev.baseUnitId)}" does not match "${policy.baseUnitId}".`);
    }
    if (ev.condition !== EvidenceCondition.Verified) {
      evCodes.push(CostingPolicyFindingCode.UnverifiedEvidence);
      collector.add(CostingPolicyFindingCode.UnverifiedEvidence, 'error', `events.${ev.eventId}.condition`, ev.eventId, `Event condition must be VERIFIED, received "${String(ev.condition)}".`);
    }
    if (ev.ledgerSequence === null || !Number.isSafeInteger(ev.ledgerSequence) || ev.ledgerSequence < 0) {
      evCodes.push(CostingPolicyFindingCode.MissingLedgerSequence);
      collector.add(CostingPolicyFindingCode.MissingLedgerSequence, 'error', `events.${ev.eventId}.ledgerSequence`, ev.eventId, 'Missing or invalid P3.3 ledgerSequence.');
    } else if (seenSequences.has(ev.ledgerSequence)) {
      evCodes.push(CostingPolicyFindingCode.DuplicateLedgerSequence);
      collector.add(CostingPolicyFindingCode.DuplicateLedgerSequence, 'critical', `events.${ev.eventId}.ledgerSequence`, ev.eventId, `Duplicate ledgerSequence ${ev.ledgerSequence}.`);
    } else {
      seenSequences.add(ev.ledgerSequence);
    }

    const effParsed = parseStrictIsoTimestamp(ev.effectiveAt, `events.${ev.eventId}.effectiveAt`);
    if (!effParsed.valid) {
      evCodes.push(CostingPolicyFindingCode.InvalidTimestamp);
      collector.add(CostingPolicyFindingCode.InvalidTimestamp, 'error', `events.${ev.eventId}.effectiveAt`, ev.eventId, effParsed.explanation);
    } else if (lastEffectiveMs !== null && effParsed.value.epochMs < lastEffectiveMs) {
      evCodes.push(CostingPolicyFindingCode.BackdatedEventBlocked);
      collector.add(CostingPolicyFindingCode.BackdatedEventBlocked, 'error', `events.${ev.eventId}.effectiveAt`, ev.eventId, 'Event effectiveAt precedes prior ledgerSequence timestamp (out-of-order / backdated).');
    } else {
      lastEffectiveMs = effParsed.value.epochMs;
    }

    const qtyBig = parseStrictBigIntString(ev.scaledQuantity);
    if (qtyBig === null || qtyBig < 0n || qtyBig > MAX_COST_PAISA) {
      evCodes.push(CostingPolicyFindingCode.OverflowDetected);
      collector.add(CostingPolicyFindingCode.OverflowDetected, 'critical', `events.${ev.eventId}.scaledQuantity`, ev.eventId, 'Event scaledQuantity invalid or exceeds MAX_COST_PAISA.');
    } else if (ev.eventKind !== InventoryReferenceType.Opening) {
      if (ev.direction === 'IN') runningQty += qtyBig;
      else if (ev.direction === 'OUT') {
        runningQty -= qtyBig;
        if (runningQty < 0n) {
          evCodes.push(CostingPolicyFindingCode.NegativeRunningQuantity);
          collector.add(CostingPolicyFindingCode.NegativeRunningQuantity, 'critical', `events.${ev.eventId}.scaledQuantity`, ev.eventId, 'Running quantity fell below zero (negative balance/layer forbidden).');
        }
      }
    }

    if (
      policy.method === CostingMethodId.SpecificIdentificationBatch &&
      (!ev.batchId || typeof ev.batchId !== 'string' || ev.batchId.trim().length === 0)
    ) {
      evCodes.push(CostingPolicyFindingCode.MissingBatchIdentity);
      collector.add(CostingPolicyFindingCode.MissingBatchIdentity, 'critical', `events.${ev.eventId}.batchId`, ev.eventId, 'SPECIFIC_IDENTIFICATION_BATCH requires verified batchId on every event (zero unbatched fallback).');
    }

    if (ev.eventKind === InventoryReferenceType.Return) {
      if (
        policy.returnCostPolicy === ReturnCostPolicy.UnconfiguredReject ||
        !ev.originalReceiptRefId ||
        (policy.returnCostPolicy === ReturnCostPolicy.RequireExplicitBatchCostLink && !ev.batchId)
      ) {
        evCodes.push(CostingPolicyFindingCode.IncompleteReturnProvenance);
        collector.add(CostingPolicyFindingCode.IncompleteReturnProvenance, 'error', `events.${ev.eventId}.originalReceiptRefId`, ev.eventId, 'Return event lacks required returnCostPolicy authorization or original receipt/batch provenance.');
      }
    }

    if (ev.eventKind === 'damage_loss') {
      const validDisp = ev.dispositionBucketKey && VALID_DISPOSITIONS.has(ev.dispositionBucketKey);
      if (
        policy.damageWriteOffPolicy === DamageWriteOffPolicy.UnconfiguredReject ||
        !validDisp ||
        ev.dispositionBucketKey !== 'confirmed_loss'
      ) {
        evCodes.push(CostingPolicyFindingCode.IncompleteDamageLossProvenance);
        collector.add(CostingPolicyFindingCode.IncompleteDamageLossProvenance, 'error', `events.${ev.eventId}.dispositionBucketKey`, ev.eventId, 'Damage/loss event requires explicit policy and confirmed_loss disposition evidence.');
      }
    }

    eventChecks.push({
      eventId: ev.eventId,
      eventKind: ev.eventKind,
      ledgerSequence: ev.ledgerSequence,
      eligible: evCodes.length === 0,
      findingCodes: [...new Set(evCodes)].sort(compareCanonicalStrings),
    });
  }

  // 7. MW-GAP-10 Warehouse access check.
  validateWarehouseAuthorization(
    referencedWarehouses,
    trustedTenantId,
    options.warehouseAccessGrant,
    collector,
  );

  // 8. Build side-by-side matrix & reconciliation readiness (zero valuation/COGS).
  const comparativeMatrix = compareCostingMethodsSideBySide(hc, orderedEvents);
  const reconciliationReadiness: ReconciliationReadinessSummary = {
    openingBalancePaisaInteger: openingBalanceBigInt !== null ? serializePaisa(paisaFromInteger(openingBalanceBigInt)) : null,
    openingBalanceMajorDecimal: openingBalanceBigInt !== null ? paisaToDecimalString(paisaFromInteger(openingBalanceBigInt)) : null,
    openingQuantityScaledInteger: openingQtyBigInt !== null ? openingQtyBigInt.toString() : null,
    landedCostNetAdjustmentPaisaInteger: landedCostNetStr,
    landedCostReconcilesExactly: landedCostReconciles,
    currency: SUPPORTED_COST_CURRENCY,
    quantityScale: QUANTITY_SCALE,
    inventoryValuationComputed: false,
    cogsComputed: false,
  };

  if (collector.hasBlocking()) {
    return failEvaluation(collector, {
      evaluatedAt,
      tenantId: trustedTenantId,
      methodSpecification: methodSpec,
      comparativeMatrix,
      eventChecks,
      reconciliationReadiness,
    });
  }

  // Optional non-blocking FEFO divergence warning for FIFO_FINANCIAL.
  if (
    policy.method === CostingMethodId.FifoFinancial &&
    hc.physicalFefoActive &&
    hc.fefoOrderMayDivergeFromReceiptOrder
  ) {
    collector.add(
      CostingPolicyFindingCode.FefoDivergenceAdvisory,
      'warning',
      'policy.physicalFefoSeparation',
      null,
      'Physical FEFO picking order may diverge from financial FIFO receipt order; P3.4 remains authoritative for physical picking.',
    );
  }

  const evalSeed = [
    COSTING_POLICY_SCHEMA_VERSION,
    trustedTenantId,
    policy.policyId,
    policy.policyVersion,
    policy.method,
    policy.methodContractVersion,
    policy.costPoolGranularity,
    evaluatedAt.utc,
    orderedEvents.map((e) => `${e.ledgerSequence}:${e.eventId}`).join(','),
  ].join('|');
  const evaluationId = `cpe-${fnv1aHex(evalSeed)}${fnv1aHex(evalSeed.split('').reverse().join(''))}`;

  return deepFreeze({
    ok: true,
    eligibilityStatus: 'ELIGIBLE_CONTRACT_ONLY_ADVISORY',
    schemaVersion: COSTING_POLICY_SCHEMA_VERSION,
    evaluationId,
    evaluatedAt,
    tenantId: trustedTenantId,
    methodSpecification: methodSpec,
    validatedPolicy: { ...policy },
    comparativeMatrix,
    eventChecks,
    reconciliationReadiness,
    findings: sortFindings(collector.findings),
    truncatedFindingCount: collector.truncatedCount,
    authorityBoundaries: AUTHORITY_BOUNDARY_MAP,
    unresolvedOwnerDecisions: COSTING_POLICY_OWNER_DECISIONS,
    nonClaims: COSTING_POLICY_NON_CLAIMS,
  });
}

/** Strict JSON-safe serialization helper (zero raw BigInt values). */
export function serializeCostingPolicyEvaluationForJson(value: unknown): unknown {
  return JSON.parse(JSON.stringify(value));
}
