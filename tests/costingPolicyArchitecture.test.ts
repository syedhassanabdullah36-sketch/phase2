/**
 * P3.9.4 — Adversarial & Architecture Verification Test Suite for
 * `src/shared/costingPolicyArchitecture.ts`.
 *
 * Chains real P3.9.2 validated snapshots and real P3.9.3 landed-cost allocation
 * outputs into P3.9.4 policy compatibility evaluation with zero mocks.
 */

import assert from 'node:assert/strict';
import test from 'node:test';
import {
  AiAuthorityLevel,
  QUANTITY_SCALE,
  RoundingMode,
  asWarehouseId,
  type TenantContext,
  type TenantId,
} from '../src/shared/index.ts';
import { InventoryReferenceType } from '../src/shared/inventory.ts';
import { EvidenceCondition } from '../src/shared/planningContracts.ts';
import type { WarehouseAccessGrant } from '../src/shared/securityTenantIsolationContracts.ts';
import {
  COST_EVIDENCE_SCHEMA_VERSION,
  CostEvidenceAvailabilityState,
  MAX_COST_PAISA,
  SUPPORTED_COST_CURRENCY,
  validateAndNormalizeCostEvidenceSnapshot,
  type NormalizedCostEvidenceSnapshot,
} from '../src/shared/costEvidenceContracts.ts';
import {
  AllocationBasis,
  AllocationComponentSign,
  EligibleComponentCategory,
  LANDED_COST_ALLOCATION_SCHEMA_VERSION,
  NegativeComponentPolicy,
  ResidualDistributionPolicy,
  ZeroWeightLinePolicy,
  allocateLandedCosts,
} from '../src/shared/landedCostAllocation.ts';
import {
  BackdatedReceiptPolicy,
  COSTING_POLICY_OWNER_DECISIONS,
  COSTING_POLICY_SCHEMA_VERSION,
  CostPoolGranularity,
  CostingMethodId,
  CostingPolicyFindingCode,
  DamageWriteOffPolicy,
  FIFO_METHOD_CONTRACT_VERSION,
  LateLandedCostPolicy,
  MWA_METHOD_CONTRACT_VERSION,
  OpeningBalancePolicy,
  PolicyLifecycleState,
  ReturnCostPolicy,
  SPECIFIC_BATCH_METHOD_CONTRACT_VERSION,
  TieBreakOrderingRule,
  UnitCostPrecisionStrategy,
  evaluateCostingPolicyCompatibility,
  serializeCostingPolicyEvaluationForJson,
  validateCostingLifecycleTransition,
} from '../src/shared/costingPolicyArchitecture.ts';

const TENANT_A = 'tenant-cp-alpha' as TenantId;
const TENANT_B = 'tenant-cp-beta' as TenantId;
const WH_1 = asWarehouseId('wh-cp-north');
const WH_2 = asWarehouseId('wh-cp-south');
const REF_TIME = '2026-12-23T12:00:00.000Z';
const OBS_TIME = '2026-12-23T11:30:00.000Z';

const TRUSTED_A: TenantContext = {
  tenantId: TENANT_A,
  isolationMode: 'strict_row_scoped',
  source: 'auth_token',
};

const UNTRUSTED_A: TenantContext = {
  tenantId: TENANT_A,
  isolationMode: 'strict_row_scoped',
  source: 'header_unverified',
};

const GRANT_WH1: WarehouseAccessGrant = {
  status: 'explicit_allowlist',
  tenantId: TENANT_A,
  source: 'server_verified_allowlist',
  allowedWarehouseIds: [WH_1],
  isPersisted: false,
  grantsWarehouseAccessByDefault: false,
};

function makeSource(sourceRefId: string) {
  return {
    sourceRefId,
    sourceSystem: 'supplier_invoice_import',
    sourceRevision: 'rev-1',
    tenantId: TENANT_A,
    observedAt: OBS_TIME,
    effectiveAt: '2026-12-23T10:00:00.000Z',
    recordedAt: '2026-12-23T11:00:00.000Z',
    condition: EvidenceCondition.Verified,
  };
}

function buildChainedP392AndP393() {
  const snapRes = validateAndNormalizeCostEvidenceSnapshot(
    {
      schemaVersion: COST_EVIDENCE_SCHEMA_VERSION,
      snapshotId: 'csnap-cp-001',
      tenantId: TENANT_A,
      currency: SUPPORTED_COST_CURRENCY,
      warehouseId: WH_1,
      capturedAt: OBS_TIME,
      supplierInvoices: [
        {
          invoiceRefId: 'inv-1',
          supplierId: 'sup-1',
          invoiceNumber: 'INV-CP-1',
          invoiceDate: '2026-12-23',
          currency: 'PKR',
          totalAmount: {
            availability: CostEvidenceAvailabilityState.Present,
            value: { paisaInteger: '20000', currency: 'PKR' },
          },
          warehouseId: WH_1,
          source: makeSource('src-inv-1'),
        },
      ],
      purchaseLines: [
        {
          lineId: 'line-1',
          supplierInvoiceRefId: 'inv-1',
          supplierId: 'sup-1',
          linkage: {
            productId: 'prod-1',
            baseUnitId: 'unit-carton',
            batchId: 'BATCH-01',
            warehouseId: WH_1,
            inventoryTransactionId: null,
            stockMovementId: null,
          },
          currency: 'PKR',
          paidQuantity: {
            availability: CostEvidenceAvailabilityState.Present,
            value: { scaledInteger: '100000', scale: QUANTITY_SCALE },
          },
          extendedLineAmount: {
            availability: CostEvidenceAvailabilityState.Present,
            value: { paisaInteger: '20000', currency: 'PKR' },
          },
          unitCostRate: {
            availability: CostEvidenceAvailabilityState.Present,
            value: '2.00',
          },
          source: makeSource('src-line-1'),
        },
      ],
      freightHandling: [
        {
          componentId: 'frt-1',
          componentKind: 'freight',
          currency: 'PKR',
          amount: {
            availability: CostEvidenceAvailabilityState.Present,
            value: { paisaInteger: '1500', currency: 'PKR' },
          },
          linkedInvoiceRefIds: ['inv-1'],
          linkedPurchaseLineIds: ['line-1'],
          warehouseId: WH_1,
          source: makeSource('src-frt-1'),
        },
      ],
      discountsRebates: [],
      freeGoodsSchemes: [],
      taxComponents: [],
    },
    {
      trustedTenantContext: TRUSTED_A,
      warehouseAccessGrant: GRANT_WH1,
      referenceTime: REF_TIME,
      maxAgeMs: 3600_000,
    },
  );
  assert.equal(snapRes.ok, true);
  const snapshot = snapRes.snapshot as NormalizedCostEvidenceSnapshot;

  const allocRes = allocateLandedCosts(
    {
      schemaVersion: LANDED_COST_ALLOCATION_SCHEMA_VERSION,
      evidenceSnapshot: snapshot,
      policy: {
        policyId: 'pol-lca-cp',
        policyVersion: 'v1',
        basis: AllocationBasis.Quantity,
        expectedQuantityUnitId: 'unit-carton',
        residualDistribution: ResidualDistributionPolicy.ExactOnlyNoRounding,
        zeroWeightLinePolicy: ZeroWeightLinePolicy.Reject,
        negativeComponentPolicy: NegativeComponentPolicy.Reject,
        allowZeroAmountComponent: false,
        allowTradeDiscounts: false,
        allowExplicitlyNonRecoverableTax: false,
      },
      eligibleComponents: [
        {
          category: EligibleComponentCategory.FreightHandling,
          sourceComponentId: 'frt-1',
          sign: AllocationComponentSign.Addition,
        },
      ],
      targetLineSpecs: [{ lineId: 'line-1' }],
      referenceTime: REF_TIME,
    },
    { trustedTenantContext: TRUSTED_A, warehouseAccessGrant: GRANT_WH1 },
  );
  assert.equal(allocRes.ok, true);
  assert.ok(allocRes.allocation);

  return { snapshot, landedCostAllocation: allocRes.allocation };
}

function makeFifoPolicy(overrides: Record<string, unknown> = {}) {
  return {
    schemaVersion: COSTING_POLICY_SCHEMA_VERSION,
    policyId: 'pol-fifo-eval',
    policyVersion: 'v1',
    method: CostingMethodId.FifoFinancial,
    methodContractVersion: FIFO_METHOD_CONTRACT_VERSION,
    costPoolGranularity: CostPoolGranularity.PerWarehouse,
    currency: SUPPORTED_COST_CURRENCY,
    baseUnitId: 'unit-carton',
    unitCostPrecisionStrategy: UnitCostPrecisionStrategy.ExactRationalUnrounded,
    explicitUnitCostDecimalPlaces: null,
    explicitRoundingMode: null,
    residualPolicy: ResidualDistributionPolicy.LargestRemainderCanonicalLineId,
    tieBreakOrdering: TieBreakOrderingRule.LedgerSequenceAsc,
    physicalFefoSeparation: {
      physicalPickingAuthority: 'P3_4_FEFO_AUTHORITY',
      assumeFefoEqualsFinancialCostOrder: false,
    },
    backdatedReceiptPolicy: BackdatedReceiptPolicy.Reject,
    lateLandedCostPolicy: LateLandedCostPolicy.RequireP393AllocationOnly,
    returnCostPolicy: ReturnCostPolicy.RequireOriginalReceiptCostLink,
    damageWriteOffPolicy: DamageWriteOffPolicy.RequireConfirmedLossEvidence,
    freeGoodsPolicy: 'UNCONFIGURED_REJECT',
    taxCapitalizationPolicy: 'EXCLUDE_UNLESS_EXPLICITLY_NON_RECOVERABLE',
    openingBalancePolicy: OpeningBalancePolicy.RequireVerifiedOpeningEvidence,
    fifoConfig: {
      layerExhaustionMode: 'EXACT_CONSUME_FIFO_ORDER',
      allowNegativeLayerBalance: false,
      requireLedgerSequenceMonotonicity: true,
    },
    ...overrides,
  };
}

function makeMwaPolicy(overrides: Record<string, unknown> = {}) {
  return {
    ...makeFifoPolicy(),
    policyId: 'pol-mwa-eval',
    method: CostingMethodId.MovingWeightedAverage,
    methodContractVersion: MWA_METHOD_CONTRACT_VERSION,
    unitCostPrecisionStrategy: UnitCostPrecisionStrategy.FixedScaleBigIntExplicit,
    explicitUnitCostDecimalPlaces: 6,
    explicitRoundingMode: RoundingMode.HalfUp,
    fifoConfig: null,
    movingWeightedAverageConfig: {
      recalculationTrigger: 'ON_COST_BEARING_RECEIPT',
      driftProtectionMode: 'EXACT_RATIONAL_INTERNAL',
      allowNegativePoolBalance: false,
    },
    ...overrides,
  };
}

function makeBatchPolicy(overrides: Record<string, unknown> = {}) {
  return {
    ...makeFifoPolicy(),
    policyId: 'pol-batch-eval',
    method: CostingMethodId.SpecificIdentificationBatch,
    methodContractVersion: SPECIFIC_BATCH_METHOD_CONTRACT_VERSION,
    costPoolGranularity: CostPoolGranularity.PerWarehousePerBatch,
    returnCostPolicy: ReturnCostPolicy.RequireExplicitBatchCostLink,
    fifoConfig: null,
    specificBatchConfig: {
      requireMandatoryBatchIdOnAllMovements: true,
      allowUnbatchedFallback: false,
      requireBatchIdMatchWithP34: true,
      allowCrossBatchCostPooling: false,
    },
    ...overrides,
  };
}

function makeContinuity(overrides: Record<string, unknown> = {}) {
  return {
    hasCompleteReceiptHistory: true,
    hasVerifiedOpeningBalance: true,
    openingBalancePaisaInteger: '50000',
    openingQuantityScaledInteger: '25000',
    hasUnresolvedGapOrBackdatedEvent: false,
    hasConflictingSourceEvidence: false,
    observedCurrency: 'PKR',
    observedBaseUnitId: 'unit-carton',
    physicalFefoActive: true,
    fefoOrderMayDivergeFromReceiptOrder: true,
    ...overrides,
  };
}

function makeEvents(overrides: Record<string, unknown>[] = []) {
  if (overrides.length > 0) return overrides;
  return [
    {
      eventId: 'ev-1',
      eventKind: InventoryReferenceType.Grn,
      direction: 'IN',
      scaledQuantity: '100000',
      ledgerSequence: 1,
      effectiveAt: '2026-12-23T09:00:00.000Z',
      currency: 'PKR',
      baseUnitId: 'unit-carton',
      tenantId: TENANT_A,
      warehouseId: WH_1,
      batchId: 'BATCH-01',
      condition: EvidenceCondition.Verified,
      sourceRefId: 'src-ev-1',
      hasCostEvidence: true,
    },
    {
      eventId: 'ev-2',
      eventKind: InventoryReferenceType.Order,
      direction: 'OUT',
      scaledQuantity: '20000',
      ledgerSequence: 2,
      effectiveAt: '2026-12-23T10:00:00.000Z',
      currency: 'PKR',
      baseUnitId: 'unit-carton',
      tenantId: TENANT_A,
      warehouseId: WH_1,
      batchId: 'BATCH-01',
      condition: EvidenceCondition.Verified,
      sourceRefId: 'src-ev-2',
      hasCostEvidence: false,
    },
  ];
}

function hasCode(res: { findings: readonly { code: CostingPolicyFindingCode }[] }, code: CostingPolicyFindingCode) {
  return res.findings.some((f) => f.code === code);
}

test('1. all 3 isolated method contracts validate cleanly with chained P3.9.2/P3.9.3 evidence & non-claims', () => {
  const { snapshot, landedCostAllocation } = buildChainedP392AndP393();

  for (const policy of [makeFifoPolicy(), makeMwaPolicy(), makeBatchPolicy()]) {
    const res = evaluateCostingPolicyCompatibility(
      {
        schemaVersion: COSTING_POLICY_SCHEMA_VERSION,
        policy,
        historicalContinuity: makeContinuity(),
        sourceSnapshot: snapshot,
        landedCostAllocation,
        events: makeEvents(),
        referenceTime: REF_TIME,
      },
      { trustedTenantContext: TRUSTED_A, warehouseAccessGrant: GRANT_WH1 },
    );

    assert.equal(res.ok, true, `Method ${policy.method} failed: ${JSON.stringify(res.findings)}`);
    assert.equal(res.eligibilityStatus, 'ELIGIBLE_CONTRACT_ONLY_ADVISORY');
    assert.equal(res.comparativeMatrix.length, 3);
    assert.equal(res.reconciliationReadiness?.landedCostNetAdjustmentPaisaInteger, '1500');
    assert.equal(res.reconciliationReadiness?.landedCostReconcilesExactly, true);
    assert.equal(res.reconciliationReadiness?.inventoryValuationComputed, false);
    assert.equal(res.reconciliationReadiness?.cogsComputed, false);

    // Non-claims & owner decisions preserved
    assert.equal(res.nonClaims.isPermanentAccountingPolicySelected, false);
    assert.equal(res.nonClaims.activatedCostingMethod, null);
    assert.equal(res.nonClaims.isCostLayerEngineImplemented, false);
    assert.equal(res.nonClaims.isFefoPhysicalAuthority, false);
    assert.equal(res.nonClaims.isP393AllocationACostingMethod, false);
    assert.equal(res.nonClaims.aiAuthorityLevel, AiAuthorityLevel.AdvisoryOnly);
    assert.equal(COSTING_POLICY_OWNER_DECISIONS.length, 10);
    assert.equal(Object.isFrozen(res), true);
    assert.ok(serializeCostingPolicyEvaluationForJson(res));

    // FIFO emits advisory warning when physical FEFO may diverge
    if (policy.method === CostingMethodId.FifoFinancial) {
      assert.equal(hasCode(res, CostingPolicyFindingCode.FefoDivergenceAdvisory), true);
      const fifoEntry = res.comparativeMatrix.find((m) => m.methodId === CostingMethodId.FifoFinancial);
      assert.equal(fifoEntry?.fefoDivergenceWarning, true);
    }
  }
});

test('2. FEFO vs FIFO separation & P3.9.3 allocation vs costing method enforcement', () => {
  const fefoAsMethod = evaluateCostingPolicyCompatibility(
    {
      schemaVersion: COSTING_POLICY_SCHEMA_VERSION,
      policy: makeFifoPolicy({ method: 'FEFO' }),
      historicalContinuity: makeContinuity(),
      referenceTime: REF_TIME,
    },
    { trustedTenantContext: TRUSTED_A },
  );
  assert.equal(fefoAsMethod.ok, false);
  assert.equal(hasCode(fefoAsMethod, CostingPolicyFindingCode.FefoNotACostingMethod), true);

  const allocAsMethod = evaluateCostingPolicyCompatibility(
    {
      schemaVersion: COSTING_POLICY_SCHEMA_VERSION,
      policy: makeFifoPolicy({ method: 'LANDED_COST_ALLOCATION' }),
      historicalContinuity: makeContinuity(),
      referenceTime: REF_TIME,
    },
    { trustedTenantContext: TRUSTED_A },
  );
  assert.equal(allocAsMethod.ok, false);
  assert.equal(hasCode(allocAsMethod, CostingPolicyFindingCode.AllocationNotACostingMethod), true);

  const conflate = evaluateCostingPolicyCompatibility(
    {
      schemaVersion: COSTING_POLICY_SCHEMA_VERSION,
      policy: makeFifoPolicy({
        physicalFefoSeparation: {
          physicalPickingAuthority: 'P3_4_FEFO_AUTHORITY',
          assumeFefoEqualsFinancialCostOrder: true,
        },
      }),
      historicalContinuity: makeContinuity(),
      referenceTime: REF_TIME,
    },
    { trustedTenantContext: TRUSTED_A },
  );
  assert.equal(conflate.ok, false);
  assert.equal(hasCode(conflate, CostingPolicyFindingCode.FefoConflationForbidden), true);
});

test('3. method contract version mismatch, conflicting configs & blocked free-goods/tax policies', () => {
  const badVer = evaluateCostingPolicyCompatibility(
    {
      schemaVersion: COSTING_POLICY_SCHEMA_VERSION,
      policy: makeFifoPolicy({ methodContractVersion: MWA_METHOD_CONTRACT_VERSION }),
      historicalContinuity: makeContinuity(),
      referenceTime: REF_TIME,
    },
    { trustedTenantContext: TRUSTED_A },
  );
  assert.equal(badVer.ok, false);
  assert.equal(hasCode(badVer, CostingPolicyFindingCode.MethodContractVersionMismatch), true);

  // Conflicting pool granularity + extra method config + precision conflict
  const conflict = evaluateCostingPolicyCompatibility(
    {
      schemaVersion: COSTING_POLICY_SCHEMA_VERSION,
      policy: makeFifoPolicy({
        costPoolGranularity: CostPoolGranularity.PerWarehousePerBatch,
        explicitUnitCostDecimalPlaces: 4,
        movingWeightedAverageConfig: {
          recalculationTrigger: 'ON_COST_BEARING_RECEIPT',
          driftProtectionMode: 'EXACT_RATIONAL_INTERNAL',
          allowNegativePoolBalance: false,
        },
        freeGoodsPolicy: 'DILUTE_UNIT_COST',
        taxCapitalizationPolicy: 'INFER_BY_NAME',
      }),
      historicalContinuity: makeContinuity(),
      referenceTime: REF_TIME,
    },
    { trustedTenantContext: TRUSTED_A },
  );
  assert.equal(conflict.ok, false);
  assert.equal(hasCode(conflict, CostingPolicyFindingCode.ConflictingConfiguration), true);
  assert.equal(hasCode(conflict, CostingPolicyFindingCode.FreeGoodsPolicyBlocked), true);
  assert.equal(hasCode(conflict, CostingPolicyFindingCode.TaxInferenceForbidden), true);

  // MWA requires explicit decimals & rounding when using fixed scale
  const badMwaPrec = evaluateCostingPolicyCompatibility(
    {
      schemaVersion: COSTING_POLICY_SCHEMA_VERSION,
      policy: makeMwaPolicy({ explicitUnitCostDecimalPlaces: null, explicitRoundingMode: null }),
      historicalContinuity: makeContinuity(),
      referenceTime: REF_TIME,
    },
    { trustedTenantContext: TRUSTED_A },
  );
  assert.equal(badMwaPrec.ok, false);
  assert.equal(hasCode(badMwaPrec, CostingPolicyFindingCode.MissingExplicitPrecisionPolicy), true);
  assert.equal(hasCode(badMwaPrec, CostingPolicyFindingCode.InvalidRoundingPolicy), true);
});

test('4. missing/insufficient history, unknown opening balance & missing batchId under specific identification', () => {
  const noHistory = evaluateCostingPolicyCompatibility(
    {
      schemaVersion: COSTING_POLICY_SCHEMA_VERSION,
      policy: makeFifoPolicy(),
      historicalContinuity: makeContinuity({
        hasCompleteReceiptHistory: false,
        hasVerifiedOpeningBalance: null,
        hasUnresolvedGapOrBackdatedEvent: true,
      }),
      referenceTime: REF_TIME,
    },
    { trustedTenantContext: TRUSTED_A },
  );
  assert.equal(noHistory.ok, false);
  assert.equal(noHistory.eligibilityStatus, 'INSUFFICIENT_HISTORY');
  assert.equal(hasCode(noHistory, CostingPolicyFindingCode.MissingOpeningBalance), true);
  assert.equal(hasCode(noHistory, CostingPolicyFindingCode.InsufficientHistoricalEvidence), true);
  assert.equal(hasCode(noHistory, CostingPolicyFindingCode.BackdatedEventBlocked), true);

  // Specific batch fails closed on missing batchId while FIFO/MWA remain compatible in comparative matrix
  const unbatchedEvents = [
    {
      eventId: 'ev-unb',
      eventKind: InventoryReferenceType.Grn,
      direction: 'IN' as const,
      scaledQuantity: '10000',
      ledgerSequence: 1,
      effectiveAt: '2026-12-23T09:00:00.000Z',
      currency: 'PKR',
      baseUnitId: 'unit-carton',
      tenantId: TENANT_A,
      warehouseId: WH_1,
      batchId: null,
      condition: EvidenceCondition.Verified,
      sourceRefId: 'src-unb',
      hasCostEvidence: true,
    },
  ];
  const batchFail = evaluateCostingPolicyCompatibility(
    {
      schemaVersion: COSTING_POLICY_SCHEMA_VERSION,
      policy: makeBatchPolicy(),
      historicalContinuity: makeContinuity(),
      events: unbatchedEvents,
      referenceTime: REF_TIME,
    },
    { trustedTenantContext: TRUSTED_A, warehouseAccessGrant: GRANT_WH1 },
  );
  assert.equal(batchFail.ok, false);
  assert.equal(hasCode(batchFail, CostingPolicyFindingCode.MissingBatchIdentity), true);
  assert.equal(
    batchFail.comparativeMatrix.find((m) => m.methodId === CostingMethodId.FifoFinancial)?.compatibleWithSuppliedEvidence,
    true,
  );
  assert.equal(
    batchFail.comparativeMatrix.find((m) => m.methodId === CostingMethodId.SpecificIdentificationBatch)?.compatibleWithSuppliedEvidence,
    false,
  );
});

test('5. returns/damage incomplete provenance, negative running qty, duplicate seq, out-of-order, currency/unit/overflow', () => {
  const badEvents = [
    {
      eventId: 'ev-ret',
      eventKind: InventoryReferenceType.Return,
      direction: 'IN' as const,
      scaledQuantity: '5000',
      ledgerSequence: 2,
      effectiveAt: '2026-12-23T09:00:00.000Z',
      currency: 'USD',
      baseUnitId: 'unit-piece',
      tenantId: TENANT_A,
      warehouseId: WH_1,
      batchId: 'BATCH-01',
      condition: EvidenceCondition.Verified,
      sourceRefId: 'src-ret',
      originalReceiptRefId: null,
      hasCostEvidence: false,
    },
    {
      eventId: 'ev-dmg',
      eventKind: 'damage_loss' as const,
      direction: 'OUT' as const,
      scaledQuantity: '999999999',
      ledgerSequence: 3,
      effectiveAt: '2026-12-23T08:00:00.000Z', // precedes seq 2 timestamp
      currency: 'PKR',
      baseUnitId: 'unit-carton',
      tenantId: TENANT_A,
      warehouseId: WH_1,
      batchId: 'BATCH-01',
      condition: EvidenceCondition.Verified,
      sourceRefId: 'src-dmg',
      dispositionBucketKey: 'quarantined' as const, // NOT confirmed_loss
      hasCostEvidence: false,
    },
    {
      eventId: 'ev-dup',
      eventKind: InventoryReferenceType.Count,
      direction: 'ADJUST' as const,
      scaledQuantity: '0',
      ledgerSequence: 2, // duplicates ev-ret sequence
      effectiveAt: '2026-12-23T09:30:00.000Z',
      currency: 'PKR',
      baseUnitId: 'unit-carton',
      tenantId: TENANT_A,
      warehouseId: WH_1,
      batchId: 'BATCH-01',
      condition: EvidenceCondition.Verified,
      sourceRefId: 'src-dup',
      hasCostEvidence: false,
    },
  ];
  const res = evaluateCostingPolicyCompatibility(
    {
      schemaVersion: COSTING_POLICY_SCHEMA_VERSION,
      policy: makeFifoPolicy(),
      historicalContinuity: makeContinuity({
        openingBalancePaisaInteger: (MAX_COST_PAISA + 1n).toString(),
      }),
      events: badEvents,
      referenceTime: REF_TIME,
    },
    { trustedTenantContext: TRUSTED_A, warehouseAccessGrant: GRANT_WH1 },
  );
  assert.equal(res.ok, false);
  assert.equal(hasCode(res, CostingPolicyFindingCode.IncompleteReturnProvenance), true);
  assert.equal(hasCode(res, CostingPolicyFindingCode.IncompleteDamageLossProvenance), true);
  assert.equal(hasCode(res, CostingPolicyFindingCode.DuplicateLedgerSequence), true);
  assert.equal(hasCode(res, CostingPolicyFindingCode.BackdatedEventBlocked), true);
  assert.equal(hasCode(res, CostingPolicyFindingCode.NegativeRunningQuantity), true);
  assert.equal(hasCode(res, CostingPolicyFindingCode.CurrencyMismatch), true);
  assert.equal(hasCode(res, CostingPolicyFindingCode.UnitMismatch), true);
  assert.equal(hasCode(res, CostingPolicyFindingCode.OverflowDetected), true);
});

test('6. tenant/warehouse auth boundaries, determinism across event ordering & unsupported lifecycle transitions', () => {
  // Untrusted TenantContext & unauthorized warehouse
  const untrusted = evaluateCostingPolicyCompatibility(
    {
      schemaVersion: COSTING_POLICY_SCHEMA_VERSION,
      policy: makeFifoPolicy(),
      historicalContinuity: makeContinuity(),
      referenceTime: REF_TIME,
    },
    { trustedTenantContext: UNTRUSTED_A },
  );
  assert.equal(untrusted.ok, false);
  assert.equal(hasCode(untrusted, CostingPolicyFindingCode.UntrustedTenantContext), true);

  const wrongWhGrant: WarehouseAccessGrant = { ...GRANT_WH1, allowedWarehouseIds: [WH_2] };
  const unauthWh = evaluateCostingPolicyCompatibility(
    {
      schemaVersion: COSTING_POLICY_SCHEMA_VERSION,
      policy: makeFifoPolicy({ tenantId: TENANT_A }),
      historicalContinuity: makeContinuity(),
      events: makeEvents(),
      referenceTime: REF_TIME,
    },
    { trustedTenantContext: TRUSTED_A, warehouseAccessGrant: wrongWhGrant },
  );
  assert.equal(unauthWh.ok, false);
  assert.equal(hasCode(unauthWh, CostingPolicyFindingCode.UnauthorizedWarehouseAccess), true);

  // Determinism across reversed event ordering
  const evs = makeEvents();
  const r1 = evaluateCostingPolicyCompatibility(
    {
      schemaVersion: COSTING_POLICY_SCHEMA_VERSION,
      policy: makeFifoPolicy(),
      historicalContinuity: makeContinuity(),
      events: evs,
      referenceTime: REF_TIME,
    },
    { trustedTenantContext: TRUSTED_A, warehouseAccessGrant: GRANT_WH1 },
  );
  const r2 = evaluateCostingPolicyCompatibility(
    {
      schemaVersion: COSTING_POLICY_SCHEMA_VERSION,
      policy: makeFifoPolicy(),
      historicalContinuity: makeContinuity(),
      events: [...evs].reverse(),
      referenceTime: REF_TIME,
    },
    { trustedTenantContext: TRUSTED_A, warehouseAccessGrant: GRANT_WH1 },
  );
  assert.equal(r1.ok, true);
  assert.equal(JSON.stringify(r1), JSON.stringify(r2));

  // Cross-tenant snapshot check
  const cross = evaluateCostingPolicyCompatibility(
    {
      schemaVersion: COSTING_POLICY_SCHEMA_VERSION,
      policy: makeFifoPolicy({ tenantId: TENANT_B }),
      historicalContinuity: makeContinuity(),
      referenceTime: REF_TIME,
    },
    { trustedTenantContext: TRUSTED_A },
  );
  assert.equal(cross.ok, false);
  assert.equal(hasCode(cross, CostingPolicyFindingCode.CrossTenantContext), true);

  // Lifecycle transition guard permanently blocks production activation
  const okTrans = validateCostingLifecycleTransition(
    PolicyLifecycleState.DraftUnverified,
    PolicyLifecycleState.ContractValidated,
  );
  assert.equal(okTrans.ok, true);

  for (const forbidden of [
    'ACTIVE_PRODUCTION',
    'POSTING_ENABLED',
    'RATIFIED_WITHOUT_OWNER_SIGN_OFF',
    'ACTIVE',
  ]) {
    const blocked = validateCostingLifecycleTransition(
      PolicyLifecycleState.AwaitingOwnerRatification,
      forbidden,
    );
    assert.equal(blocked.ok, false);
    assert.equal(blocked.finding?.code, CostingPolicyFindingCode.UnsupportedLifecycleTransition);
  }

  // Prototype pollution & malformed input
  const proto = evaluateCostingPolicyCompatibility(
    JSON.parse('{"__proto__":{"polluted":true}}'),
    { trustedTenantContext: TRUSTED_A },
  );
  assert.equal(proto.ok, false);
  assert.equal(hasCode(proto, CostingPolicyFindingCode.PrototypePollutionKey), true);
});
