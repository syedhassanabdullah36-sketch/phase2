/**
 * P3.9.3 — Adversarial & Reconciliation Test Suite for
 * `src/shared/landedCostAllocation.ts`.
 *
 * Tests real P3.9.2 validated snapshots chained directly into P3.9.3 allocation
 * with zero mocked calculation logic.
 */

import assert from 'node:assert/strict';
import test from 'node:test';
import {
  AiAuthorityLevel,
  QUANTITY_SCALE,
  asWarehouseId,
  type TenantContext,
  type TenantId,
} from '../src/shared/index.ts';
import { EvidenceCondition } from '../src/shared/planningContracts.ts';
import type { WarehouseAccessGrant } from '../src/shared/securityTenantIsolationContracts.ts';
import {
  COST_EVIDENCE_SCHEMA_VERSION,
  CostEvidenceAvailabilityState,
  MAX_COST_PAISA,
  SUPPORTED_COST_CURRENCY,
  TaxRecoverabilityStatus,
  validateAndNormalizeCostEvidenceSnapshot,
  type NormalizedCostEvidenceSnapshot,
} from '../src/shared/costEvidenceContracts.ts';
import {
  AllocationBasis,
  AllocationComponentSign,
  EligibleComponentCategory,
  LANDED_COST_ALLOCATION_SCHEMA_VERSION,
  LandedCostFindingCode,
  NegativeComponentPolicy,
  ResidualDistributionPolicy,
  ZeroWeightLinePolicy,
  allocateLandedCosts,
  serializeLandedCostAllocationForJson,
} from '../src/shared/landedCostAllocation.ts';

const TENANT_A = 'tenant-lca-alpha' as TenantId;
const TENANT_B = 'tenant-lca-beta' as TenantId;
const WH_1 = asWarehouseId('wh-lca-north');
const WH_2 = asWarehouseId('wh-lca-south');
const REF_TIME = '2026-12-23T12:00:00.000Z';
const OBS_TIME = '2026-12-23T11:30:00.000Z';
const EFF_TIME = '2026-12-23T10:00:00.000Z';
const REC_TIME = '2026-12-23T11:00:00.000Z';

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

const GRANT_UNAVAILABLE: WarehouseAccessGrant = {
  status: 'unavailable',
  tenantId: TENANT_A,
  source: 'unconfigured',
  allowedWarehouseIds: [],
  isPersisted: false,
  grantsWarehouseAccessByDefault: false,
};

function makeSource(overrides: Record<string, unknown> = {}) {
  return {
    sourceRefId: 'src-lca-001',
    sourceSystem: 'supplier_invoice_import',
    sourceRevision: 'rev-1',
    tenantId: TENANT_A,
    observedAt: OBS_TIME,
    effectiveAt: EFF_TIME,
    recordedAt: REC_TIME,
    condition: EvidenceCondition.Verified,
    ...overrides,
  };
}

function buildValidatedSnapshot(overrides: Record<string, unknown> = {}) {
  const raw = {
    schemaVersion: COST_EVIDENCE_SCHEMA_VERSION,
    snapshotId: 'csnap-lca-001',
    tenantId: TENANT_A,
    currency: SUPPORTED_COST_CURRENCY,
    warehouseId: WH_1,
    capturedAt: OBS_TIME,
    supplierInvoices: [
      {
        invoiceRefId: 'inv-001',
        supplierId: 'sup-001',
        invoiceNumber: 'INV-LCA-0001',
        invoiceDate: '2026-12-23',
        currency: 'PKR',
        totalAmount: {
          availability: CostEvidenceAvailabilityState.Present,
          value: { paisaInteger: '100000', currency: 'PKR' },
        },
        warehouseId: WH_1,
        source: makeSource({ sourceRefId: 'src-inv-1' }),
      },
    ],
    purchaseLines: [
      {
        lineId: 'line-B',
        supplierInvoiceRefId: 'inv-001',
        supplierId: 'sup-001',
        linkage: {
          productId: 'prod-oil-1l',
          baseUnitId: 'unit-carton',
          batchId: 'BATCH-OIL-01',
          warehouseId: WH_1,
          inventoryTransactionId: null,
          stockMovementId: null,
        },
        currency: 'PKR',
        paidQuantity: {
          availability: CostEvidenceAvailabilityState.Present,
          value: { scaledInteger: '100000', scale: QUANTITY_SCALE }, // 100.000 cartons
        },
        extendedLineAmount: {
          availability: CostEvidenceAvailabilityState.Present,
          value: { paisaInteger: '30000', currency: 'PKR' }, // 300.00 PKR
        },
        unitCostRate: {
          availability: CostEvidenceAvailabilityState.Present,
          value: '3.00',
        },
        source: makeSource({ sourceRefId: 'src-line-B' }),
      },
      {
        lineId: 'line-A',
        supplierInvoiceRefId: 'inv-001',
        supplierId: 'sup-001',
        linkage: {
          productId: 'prod-rice-5kg',
          baseUnitId: 'unit-carton',
          batchId: 'BATCH-RICE-01',
          warehouseId: WH_1,
          inventoryTransactionId: null,
          stockMovementId: null,
        },
        currency: 'PKR',
        paidQuantity: {
          availability: CostEvidenceAvailabilityState.Present,
          value: { scaledInteger: '100000', scale: QUANTITY_SCALE }, // 100.000 cartons
        },
        extendedLineAmount: {
          availability: CostEvidenceAvailabilityState.Present,
          value: { paisaInteger: '20000', currency: 'PKR' }, // 200.00 PKR
        },
        unitCostRate: {
          availability: CostEvidenceAvailabilityState.Present,
          value: '2.00',
        },
        source: makeSource({ sourceRefId: 'src-line-A' }),
      },
      {
        lineId: 'line-C',
        supplierInvoiceRefId: 'inv-001',
        supplierId: 'sup-001',
        linkage: {
          productId: 'prod-sugar-1kg',
          baseUnitId: 'unit-carton',
          batchId: 'BATCH-SUGAR-01',
          warehouseId: WH_1,
          inventoryTransactionId: null,
          stockMovementId: null,
        },
        currency: 'PKR',
        paidQuantity: {
          availability: CostEvidenceAvailabilityState.Present,
          value: { scaledInteger: '100000', scale: QUANTITY_SCALE }, // 100.000 cartons
        },
        extendedLineAmount: {
          availability: CostEvidenceAvailabilityState.Present,
          value: { paisaInteger: '50000', currency: 'PKR' }, // 500.00 PKR
        },
        unitCostRate: {
          availability: CostEvidenceAvailabilityState.Present,
          value: '5.00',
        },
        source: makeSource({ sourceRefId: 'src-line-C' }),
      },
    ],
    freightHandling: [
      {
        componentId: 'frt-001',
        componentKind: 'freight',
        currency: 'PKR',
        amount: {
          availability: CostEvidenceAvailabilityState.Present,
          value: { paisaInteger: '10000', currency: 'PKR' }, // 100.00 PKR (10000 / 3 = 3333 r 1!)
        },
        linkedInvoiceRefIds: ['inv-001'],
        linkedPurchaseLineIds: [],
        warehouseId: WH_1,
        source: makeSource({ sourceRefId: 'src-frt-1' }),
      },
      {
        componentId: 'hdl-001',
        componentKind: 'handling',
        currency: 'PKR',
        amount: {
          availability: CostEvidenceAvailabilityState.Present,
          value: { paisaInteger: '600', currency: 'PKR' }, // 6.00 PKR (exact 200 each on qty!)
        },
        linkedInvoiceRefIds: ['inv-001'],
        linkedPurchaseLineIds: [],
        warehouseId: WH_1,
        source: makeSource({ sourceRefId: 'src-hdl-1' }),
      },
    ],
    discountsRebates: [
      {
        discountId: 'disc-on-001',
        discountKind: 'on_invoice_trade_discount',
        timing: 'ON_INVOICE',
        currency: 'PKR',
        amount: {
          availability: CostEvidenceAvailabilityState.Present,
          value: { paisaInteger: '900', currency: 'PKR' }, // 9.00 PKR (exact 300 each)
        },
        rateRaw: { availability: CostEvidenceAvailabilityState.NotProvided, value: null },
        linkedInvoiceRefIds: ['inv-001'],
        linkedPurchaseLineIds: [],
        supplierId: 'sup-001',
        warehouseId: WH_1,
        source: makeSource({ sourceRefId: 'src-disc-on-1' }),
      },
      {
        discountId: 'disc-off-001',
        discountKind: 'off_invoice_rebate',
        timing: 'OFF_INVOICE',
        currency: 'PKR',
        amount: {
          availability: CostEvidenceAvailabilityState.Present,
          value: { paisaInteger: '300', currency: 'PKR' },
        },
        rateRaw: { availability: CostEvidenceAvailabilityState.NotProvided, value: null },
        linkedInvoiceRefIds: ['inv-001'],
        linkedPurchaseLineIds: [],
        supplierId: 'sup-001',
        warehouseId: WH_1,
        source: makeSource({ sourceRefId: 'src-disc-off-1' }),
      },
    ],
    freeGoodsSchemes: [
      {
        schemeId: 'sch-001',
        schemeRefCode: 'BONUS-10-1',
        linkage: {
          productId: 'prod-rice-5kg',
          baseUnitId: 'unit-carton',
          batchId: 'BATCH-RICE-01',
          warehouseId: WH_1,
          inventoryTransactionId: null,
          stockMovementId: null,
        },
        freeQuantity: {
          availability: CostEvidenceAvailabilityState.Present,
          value: { scaledInteger: '10000', scale: QUANTITY_SCALE },
        },
        triggerPaidQuantity: {
          availability: CostEvidenceAvailabilityState.Present,
          value: { scaledInteger: '100000', scale: QUANTITY_SCALE },
        },
        linkedPurchaseLineIds: ['line-A'],
        source: makeSource({ sourceRefId: 'src-sch-1' }),
      },
    ],
    taxComponents: [
      {
        taxComponentId: 'tax-nonrec-001',
        taxKind: 'customs_duty',
        currency: 'PKR',
        amount: {
          availability: CostEvidenceAvailabilityState.Present,
          value: { paisaInteger: '1500', currency: 'PKR' }, // 15.00 PKR
        },
        rateRaw: { availability: CostEvidenceAvailabilityState.NotProvided, value: null },
        recoverabilityStatus: TaxRecoverabilityStatus.NonRecoverable,
        authorityOrRuleRef: 'customs-explicit-ref',
        linkedInvoiceRefIds: ['inv-001'],
        linkedPurchaseLineIds: [],
        warehouseId: WH_1,
        source: makeSource({ sourceRefId: 'src-tax-nonrec-1' }),
      },
      {
        taxComponentId: 'tax-rec-001',
        taxKind: 'gst',
        currency: 'PKR',
        amount: {
          availability: CostEvidenceAvailabilityState.Present,
          value: { paisaInteger: '1800', currency: 'PKR' },
        },
        rateRaw: { availability: CostEvidenceAvailabilityState.Present, value: '0.18' },
        recoverabilityStatus: TaxRecoverabilityStatus.Recoverable,
        authorityOrRuleRef: 'gst-explicit-ref',
        linkedInvoiceRefIds: ['inv-001'],
        linkedPurchaseLineIds: [],
        warehouseId: WH_1,
        source: makeSource({ sourceRefId: 'src-tax-rec-1' }),
      },
      {
        taxComponentId: 'tax-unk-001',
        taxKind: 'sales_tax',
        currency: 'PKR',
        amount: {
          availability: CostEvidenceAvailabilityState.Present,
          value: { paisaInteger: '500', currency: 'PKR' },
        },
        rateRaw: { availability: CostEvidenceAvailabilityState.NotProvided, value: null },
        recoverabilityStatus: TaxRecoverabilityStatus.Unknown,
        authorityOrRuleRef: null,
        linkedInvoiceRefIds: ['inv-001'],
        linkedPurchaseLineIds: [],
        warehouseId: WH_1,
        source: makeSource({ sourceRefId: 'src-tax-unk-1' }),
      },
    ],
    ...overrides,
  };

  const res = validateAndNormalizeCostEvidenceSnapshot(raw, {
    trustedTenantContext: TRUSTED_A,
    warehouseAccessGrant: GRANT_WH1,
    referenceTime: REF_TIME,
    maxAgeMs: 3600_000,
  });
  assert.equal(res.ok, true, `Expected P3.9.2 snapshot valid, got ${JSON.stringify(res.findings)}`);
  return res.snapshot as NormalizedCostEvidenceSnapshot;
}

function makeBasePolicy(overrides: Record<string, unknown> = {}) {
  return {
    policyId: 'pol-lca-test',
    policyVersion: 'v1',
    basis: AllocationBasis.Quantity,
    expectedQuantityUnitId: 'unit-carton',
    residualDistribution: ResidualDistributionPolicy.LargestRemainderCanonicalLineId,
    zeroWeightLinePolicy: ZeroWeightLinePolicy.Reject,
    negativeComponentPolicy: NegativeComponentPolicy.Reject,
    allowZeroAmountComponent: false,
    allowTradeDiscounts: false,
    allowExplicitlyNonRecoverableTax: false,
    ...overrides,
  };
}

function hasFinding(res: { findings: readonly { code: LandedCostFindingCode }[] }, code: LandedCostFindingCode) {
  return res.findings.some((f) => f.code === code);
}

test('1. quantity allocation with unequal remainder, exact reconciliation, unrounded unit ratio & non-claims', () => {
  const snapshot = buildValidatedSnapshot();
  const res = allocateLandedCosts(
    {
      schemaVersion: LANDED_COST_ALLOCATION_SCHEMA_VERSION,
      evidenceSnapshot: snapshot,
      policy: makeBasePolicy(),
      eligibleComponents: [
        {
          category: EligibleComponentCategory.FreightHandling,
          sourceComponentId: 'frt-001', // 10000 paisa across 3 equal lines => 3334, 3333, 3333
          sign: AllocationComponentSign.Addition,
          expectedAmountPaisaInteger: '10000',
        },
        {
          category: EligibleComponentCategory.FreightHandling,
          sourceComponentId: 'hdl-001', // 600 paisa => 200, 200, 200
          sign: AllocationComponentSign.Addition,
        },
      ],
      targetLineSpecs: [
        { lineId: 'line-C' },
        { lineId: 'line-A' },
        { lineId: 'line-B' },
      ],
      expectedNetTotalPaisaInteger: '10600',
      referenceTime: REF_TIME,
    },
    { trustedTenantContext: TRUSTED_A, warehouseAccessGrant: GRANT_WH1 },
  );

  assert.equal(res.ok, true);
  assert.ok(res.allocation);
  assert.equal(res.allocation.reconciliation.reconcilesExactly, true);
  assert.equal(res.allocation.reconciliation.overallReconciliationDeltaPaisa, '0');
  assert.equal(res.allocation.reconciliation.netComponentTotal.paisaInteger, '10600');

  // Ordered canonically by ascending UTF-16 lineId: line-A, line-B, line-C
  assert.deepEqual(
    res.allocation.lineSummaries.map((l) => l.lineId),
    ['line-A', 'line-B', 'line-C'],
  );
  assert.deepEqual(
    res.allocation.lineSummaries.map((l) => l.netAllocatedAdjustment.paisaInteger),
    ['3534', '3533', '3533'],
  );

  // Exact unrounded rational unit delta for line-A: 3534 paisa / 100 cartons = 1767 / 50 paisa/carton
  const ratioA = res.allocation.lineSummaries[0].exactUnitNetAdjustmentRatio;
  assert.ok(ratioA);
  assert.equal(ratioA.reducedNumerator, '1767');
  assert.equal(ratioA.reducedDenominator, '50');
  assert.equal(ratioA.precisionStatus, 'EXACT_RATIONAL_UNROUNDED_UNIT_DELTA');

  // Verify non-claims and immutability
  assert.equal(res.nonClaims.isAccountingPolicyRatified, false);
  assert.equal(res.nonClaims.costingMethodSelected, null);
  assert.equal(res.nonClaims.isInventoryValuation, false);
  assert.equal(res.nonClaims.isCostLayerCreated, false);
  assert.equal(res.nonClaims.isFreeGoodsValued, false);
  assert.equal(res.nonClaims.isPersisted, false);
  assert.equal(res.nonClaims.aiAuthorityLevel, AiAuthorityLevel.AdvisoryOnly);
  assert.equal(Object.isFrozen(res), true);
  assert.equal(Object.isFrozen(res.allocation), true);

  // JSON roundtrip safety (no raw BigInts)
  const jsonSafe = serializeLandedCostAllocationForJson(res);
  assert.ok(jsonSafe);
});

test('2. extended purchase value allocation with on-invoice discount & explicitly non-recoverable tax', () => {
  const snapshot = buildValidatedSnapshot();
  // Line values: line-A = 20000 (20%), line-B = 30000 (30%), line-C = 50000 (50%); total = 100000
  const res = allocateLandedCosts(
    {
      schemaVersion: LANDED_COST_ALLOCATION_SCHEMA_VERSION,
      evidenceSnapshot: snapshot,
      policy: makeBasePolicy({
        basis: AllocationBasis.ExtendedPurchaseValue,
        expectedQuantityUnitId: null,
        residualDistribution: ResidualDistributionPolicy.ExactOnlyNoRounding,
        allowTradeDiscounts: true,
        allowedDiscountTimings: ['ON_INVOICE'],
        allowExplicitlyNonRecoverableTax: true,
      }),
      eligibleComponents: [
        {
          category: EligibleComponentCategory.FreightHandling,
          sourceComponentId: 'frt-001', // 10000 => 2000, 3000, 5000 (exact!)
          sign: AllocationComponentSign.Addition,
        },
        {
          category: EligibleComponentCategory.TradeDiscountRebate,
          sourceComponentId: 'disc-on-001', // -900 => -180, -270, -450 (exact!)
          sign: AllocationComponentSign.Deduction,
        },
        {
          category: EligibleComponentCategory.NonRecoverableTax,
          sourceComponentId: 'tax-nonrec-001', // 1500 => 300, 450, 750 (exact!)
          sign: AllocationComponentSign.Addition,
        },
      ],
      targetLineSpecs: [{ lineId: 'line-A' }, { lineId: 'line-B' }, { lineId: 'line-C' }],
      expectedNetTotalPaisaInteger: '10600',
      referenceTime: REF_TIME,
    },
    { trustedTenantContext: TRUSTED_A, warehouseAccessGrant: GRANT_WH1 },
  );

  assert.equal(res.ok, true);
  assert.ok(res.allocation);
  assert.equal(res.allocation.reconciliation.totalAdditions.paisaInteger, '11500');
  assert.equal(res.allocation.reconciliation.totalDeductions.paisaInteger, '900');
  assert.equal(res.allocation.reconciliation.netComponentTotal.paisaInteger, '10600');
  assert.deepEqual(
    res.allocation.lineSummaries.map((l) => l.netAllocatedAdjustment.paisaInteger),
    ['2120', '3180', '5300'],
  );
  assert.equal(res.allocation.componentAllocations.every((c) => c.exactDivisionWithoutResidual), true);
});

test('3. weight and volume allocations with exact multi-decimal scaling & unit-mismatch rejection', () => {
  const snapshot = buildValidatedSnapshot();
  // Exact decimal weights: 1.25 kg, 2.5 kg, 1.25 kg => total 5.00 kg => 25%, 50%, 25% of 10000 => 2500, 5000, 2500
  const wtOk = allocateLandedCosts(
    {
      schemaVersion: LANDED_COST_ALLOCATION_SCHEMA_VERSION,
      evidenceSnapshot: snapshot,
      policy: makeBasePolicy({
        basis: AllocationBasis.Weight,
        expectedQuantityUnitId: null,
        expectedWeightUnitId: 'kg',
        residualDistribution: ResidualDistributionPolicy.ExactOnlyNoRounding,
      }),
      eligibleComponents: [
        {
          category: EligibleComponentCategory.FreightHandling,
          sourceComponentId: 'frt-001',
          sign: AllocationComponentSign.Addition,
        },
      ],
      targetLineSpecs: [
        { lineId: 'line-A', weightMeasure: { valueDecimal: '1.25', unitId: 'kg', sourceRefId: 'wt-1', condition: EvidenceCondition.Verified } },
        { lineId: 'line-B', weightMeasure: { valueDecimal: '2.5', unitId: 'kg', sourceRefId: 'wt-2', condition: EvidenceCondition.Verified } },
        { lineId: 'line-C', weightMeasure: { valueDecimal: '1.2500', unitId: 'kg', sourceRefId: 'wt-3', condition: EvidenceCondition.Verified } },
      ],
      referenceTime: REF_TIME,
    },
    { trustedTenantContext: TRUSTED_A, warehouseAccessGrant: GRANT_WH1 },
  );
  assert.equal(wtOk.ok, true);
  assert.deepEqual(
    wtOk.allocation?.lineSummaries.map((l) => l.netAllocatedAdjustment.paisaInteger),
    ['2500', '5000', '2500'],
  );

  // Mixed kg vs g MUST fail closed without implicit conversion
  const wtMixed = allocateLandedCosts(
    {
      schemaVersion: LANDED_COST_ALLOCATION_SCHEMA_VERSION,
      evidenceSnapshot: snapshot,
      policy: makeBasePolicy({
        basis: AllocationBasis.Weight,
        expectedQuantityUnitId: null,
        expectedWeightUnitId: 'kg',
      }),
      eligibleComponents: [
        {
          category: EligibleComponentCategory.FreightHandling,
          sourceComponentId: 'frt-001',
          sign: AllocationComponentSign.Addition,
        },
      ],
      targetLineSpecs: [
        { lineId: 'line-A', weightMeasure: { valueDecimal: '1.25', unitId: 'kg', sourceRefId: 'wt-1', condition: EvidenceCondition.Verified } },
        { lineId: 'line-B', weightMeasure: { valueDecimal: '2500', unitId: 'g', sourceRefId: 'wt-2', condition: EvidenceCondition.Verified } },
        { lineId: 'line-C', weightMeasure: { valueDecimal: '1.25', unitId: 'kg', sourceRefId: 'wt-3', condition: EvidenceCondition.Verified } },
      ],
      referenceTime: REF_TIME,
    },
    { trustedTenantContext: TRUSTED_A, warehouseAccessGrant: GRANT_WH1 },
  );
  assert.equal(wtMixed.ok, false);
  assert.equal(hasFinding(wtMixed, LandedCostFindingCode.UnitMismatch), true);

  // Unverified volume measure MUST fail closed
  const volUnverified = allocateLandedCosts(
    {
      schemaVersion: LANDED_COST_ALLOCATION_SCHEMA_VERSION,
      evidenceSnapshot: snapshot,
      policy: makeBasePolicy({
        basis: AllocationBasis.Volume,
        expectedQuantityUnitId: null,
        expectedVolumeUnitId: 'ltr',
      }),
      eligibleComponents: [
        {
          category: EligibleComponentCategory.FreightHandling,
          sourceComponentId: 'hdl-001',
          sign: AllocationComponentSign.Addition,
        },
      ],
      targetLineSpecs: [
        { lineId: 'line-A', volumeMeasure: { valueDecimal: '10', unitId: 'ltr', sourceRefId: 'vl-1', condition: EvidenceCondition.Unknown } },
        { lineId: 'line-B', volumeMeasure: { valueDecimal: '10', unitId: 'ltr', sourceRefId: 'vl-2', condition: EvidenceCondition.Verified } },
        { lineId: 'line-C', volumeMeasure: { valueDecimal: '10', unitId: 'ltr', sourceRefId: 'vl-3', condition: EvidenceCondition.Verified } },
      ],
      referenceTime: REF_TIME,
    },
    { trustedTenantContext: TRUSTED_A, warehouseAccessGrant: GRANT_WH1 },
  );
  assert.equal(volUnverified.ok, false);
  assert.equal(hasFinding(volUnverified, LandedCostFindingCode.UnverifiedEvidence), true);
});

test('4. residual policy enforcement: missing/invalid/exact-only fail closed & all 4 deterministic policies reconcile', () => {
  const snapshot = buildValidatedSnapshot();

  // Exact-only MUST fail closed when remainder > 0 (10000 / 3)
  const exactFail = allocateLandedCosts(
    {
      schemaVersion: LANDED_COST_ALLOCATION_SCHEMA_VERSION,
      evidenceSnapshot: snapshot,
      policy: makeBasePolicy({
        residualDistribution: ResidualDistributionPolicy.ExactOnlyNoRounding,
      }),
      eligibleComponents: [
        {
          category: EligibleComponentCategory.FreightHandling,
          sourceComponentId: 'frt-001',
          sign: AllocationComponentSign.Addition,
        },
      ],
      targetLineSpecs: [{ lineId: 'line-A' }, { lineId: 'line-B' }, { lineId: 'line-C' }],
      referenceTime: REF_TIME,
    },
    { trustedTenantContext: TRUSTED_A, warehouseAccessGrant: GRANT_WH1 },
  );
  assert.equal(exactFail.ok, false);
  assert.equal(hasFinding(exactFail, LandedCostFindingCode.ResidualPolicyRequiredForExact), true);

  // Missing residual policy fails closed
  const missingPol = allocateLandedCosts(
    {
      schemaVersion: LANDED_COST_ALLOCATION_SCHEMA_VERSION,
      evidenceSnapshot: snapshot,
      policy: makeBasePolicy({ residualDistribution: undefined }),
      eligibleComponents: [
        {
          category: EligibleComponentCategory.FreightHandling,
          sourceComponentId: 'frt-001',
          sign: AllocationComponentSign.Addition,
        },
      ],
      targetLineSpecs: [{ lineId: 'line-A' }],
      referenceTime: REF_TIME,
    },
    { trustedTenantContext: TRUSTED_A, warehouseAccessGrant: GRANT_WH1 },
  );
  assert.equal(missingPol.ok, false);
  assert.equal(hasFinding(missingPol, LandedCostFindingCode.MissingResidualPolicy), true);

  // Invalid residual policy fails closed
  const badPol = allocateLandedCosts(
    {
      schemaVersion: LANDED_COST_ALLOCATION_SCHEMA_VERSION,
      evidenceSnapshot: snapshot,
      policy: makeBasePolicy({ residualDistribution: 'BANKERS_MAGIC' }),
      eligibleComponents: [
        {
          category: EligibleComponentCategory.FreightHandling,
          sourceComponentId: 'frt-001',
          sign: AllocationComponentSign.Addition,
        },
      ],
      targetLineSpecs: [{ lineId: 'line-A' }],
      referenceTime: REF_TIME,
    },
    { trustedTenantContext: TRUSTED_A, warehouseAccessGrant: GRANT_WH1 },
  );
  assert.equal(badPol.ok, false);
  assert.equal(hasFinding(badPol, LandedCostFindingCode.InvalidResidualPolicy), true);

  // Verify FIRST, LAST, and LARGEST_WEIGHT residual rules on 10000 / 3
  const expectedByPolicy: Array<[ResidualDistributionPolicy, string[]]> = [
    [ResidualDistributionPolicy.LargestRemainderCanonicalLineId, ['3334', '3333', '3333']],
    [ResidualDistributionPolicy.RemainderToFirstCanonicalLineId, ['3334', '3333', '3333']],
    [ResidualDistributionPolicy.RemainderToLastCanonicalLineId, ['3333', '3333', '3334']],
    [ResidualDistributionPolicy.RemainderToLargestWeightLineId, ['3334', '3333', '3333']], // tie => ascending lineId
  ];
  for (const [pol, expected] of expectedByPolicy) {
    const r = allocateLandedCosts(
      {
        schemaVersion: LANDED_COST_ALLOCATION_SCHEMA_VERSION,
        evidenceSnapshot: snapshot,
        policy: makeBasePolicy({ residualDistribution: pol }),
        eligibleComponents: [
          {
            category: EligibleComponentCategory.FreightHandling,
            sourceComponentId: 'frt-001',
            sign: AllocationComponentSign.Addition,
          },
        ],
        targetLineSpecs: [{ lineId: 'line-C' }, { lineId: 'line-A' }, { lineId: 'line-B' }],
        referenceTime: REF_TIME,
      },
      { trustedTenantContext: TRUSTED_A, warehouseAccessGrant: GRANT_WH1 },
    );
    assert.equal(r.ok, true, `Policy ${pol} should pass`);
    assert.equal(r.allocation?.reconciliation.overallReconciliationDeltaPaisa, '0');
    assert.deepEqual(
      r.allocation?.lineSummaries.map((l) => l.netAllocatedAdjustment.paisaInteger),
      expected,
    );
  }
});

test('5. zero/missing allocation bases, zero-weight line policy & all-zero weight rejection', () => {
  const snapshot = buildValidatedSnapshot();

  // Zero-weight line rejected vs excluded
  const wtReject = allocateLandedCosts(
    {
      schemaVersion: LANDED_COST_ALLOCATION_SCHEMA_VERSION,
      evidenceSnapshot: snapshot,
      policy: makeBasePolicy({
        basis: AllocationBasis.Weight,
        expectedQuantityUnitId: null,
        expectedWeightUnitId: 'kg',
        zeroWeightLinePolicy: ZeroWeightLinePolicy.Reject,
      }),
      eligibleComponents: [
        { category: EligibleComponentCategory.FreightHandling, sourceComponentId: 'hdl-001', sign: AllocationComponentSign.Addition },
      ],
      targetLineSpecs: [
        { lineId: 'line-A', weightMeasure: { valueDecimal: '0', unitId: 'kg', sourceRefId: 'w1', condition: EvidenceCondition.Verified } },
        { lineId: 'line-B', weightMeasure: { valueDecimal: '10', unitId: 'kg', sourceRefId: 'w2', condition: EvidenceCondition.Verified } },
      ],
      referenceTime: REF_TIME,
    },
    { trustedTenantContext: TRUSTED_A, warehouseAccessGrant: GRANT_WH1 },
  );
  assert.equal(wtReject.ok, false);
  assert.equal(hasFinding(wtReject, LandedCostFindingCode.ZeroWeightLineRejected), true);

  const wtExclude = allocateLandedCosts(
    {
      schemaVersion: LANDED_COST_ALLOCATION_SCHEMA_VERSION,
      evidenceSnapshot: snapshot,
      policy: makeBasePolicy({
        basis: AllocationBasis.Weight,
        expectedQuantityUnitId: null,
        expectedWeightUnitId: 'kg',
        zeroWeightLinePolicy: ZeroWeightLinePolicy.ExcludeKeepZero,
      }),
      eligibleComponents: [
        { category: EligibleComponentCategory.FreightHandling, sourceComponentId: 'hdl-001', sign: AllocationComponentSign.Addition },
      ],
      targetLineSpecs: [
        { lineId: 'line-A', weightMeasure: { valueDecimal: '0', unitId: 'kg', sourceRefId: 'w1', condition: EvidenceCondition.Verified } },
        { lineId: 'line-B', weightMeasure: { valueDecimal: '10', unitId: 'kg', sourceRefId: 'w2', condition: EvidenceCondition.Verified } },
      ],
      referenceTime: REF_TIME,
    },
    { trustedTenantContext: TRUSTED_A, warehouseAccessGrant: GRANT_WH1 },
  );
  assert.equal(wtExclude.ok, true);
  assert.deepEqual(
    wtExclude.allocation?.lineSummaries.map((l) => l.netAllocatedAdjustment.paisaInteger),
    ['0', '600'],
  );

  // All zero weights => fail closed
  const allZero = allocateLandedCosts(
    {
      schemaVersion: LANDED_COST_ALLOCATION_SCHEMA_VERSION,
      evidenceSnapshot: snapshot,
      policy: makeBasePolicy({
        basis: AllocationBasis.Weight,
        expectedQuantityUnitId: null,
        expectedWeightUnitId: 'kg',
        zeroWeightLinePolicy: ZeroWeightLinePolicy.ExcludeKeepZero,
      }),
      eligibleComponents: [
        { category: EligibleComponentCategory.FreightHandling, sourceComponentId: 'hdl-001', sign: AllocationComponentSign.Addition },
      ],
      targetLineSpecs: [
        { lineId: 'line-A', weightMeasure: { valueDecimal: '0', unitId: 'kg', sourceRefId: 'w1', condition: EvidenceCondition.Verified } },
        { lineId: 'line-B', weightMeasure: { valueDecimal: '0', unitId: 'kg', sourceRefId: 'w2', condition: EvidenceCondition.Verified } },
      ],
      referenceTime: REF_TIME,
    },
    { trustedTenantContext: TRUSTED_A, warehouseAccessGrant: GRANT_WH1 },
  );
  assert.equal(allZero.ok, false);
  assert.equal(hasFinding(allZero, LandedCostFindingCode.ZeroTotalAllocationWeight), true);
});

test('6. negative/zero/oversized components, declared total mismatch & overflow protection', () => {
  const baseSnap = buildValidatedSnapshot({
    freightHandling: [
      {
        componentId: 'frt-zero',
        componentKind: 'freight',
        currency: 'PKR',
        amount: {
          availability: CostEvidenceAvailabilityState.Present,
          value: { paisaInteger: '0', currency: 'PKR' },
        },
        linkedInvoiceRefIds: ['inv-001'],
        linkedPurchaseLineIds: [],
        warehouseId: WH_1,
        source: makeSource({ sourceRefId: 'src-frt-zero' }),
      },
      {
        componentId: 'frt-huge',
        componentKind: 'freight',
        currency: 'PKR',
        amount: {
          availability: CostEvidenceAvailabilityState.Present,
          value: { paisaInteger: MAX_COST_PAISA.toString(), currency: 'PKR' },
        },
        linkedInvoiceRefIds: ['inv-001'],
        linkedPurchaseLineIds: [],
        warehouseId: WH_1,
        source: makeSource({ sourceRefId: 'src-frt-huge' }),
      },
    ],
  });
  // P3.9.2 itself forbids negative freight; clone validated snapshot to test P3.9.3 defense-in-depth.
  const cloned = JSON.parse(JSON.stringify(baseSnap)) as Record<string, unknown>;
  const clonedFreight = cloned.freightHandling as Array<Record<string, unknown>>;
  clonedFreight.push({
    ...clonedFreight[0],
    recordId: 'frt-neg-rec',
    componentId: 'frt-neg',
    amount: {
      availability: CostEvidenceAvailabilityState.Present,
      value: {
        paisaInteger: '-600',
        scale: 100,
        decimals: 2,
        currency: 'PKR',
        majorDecimalString: '-6.00',
        isNegative: true,
        isExplicitZero: false,
      },
    },
    source: {
      ...(clonedFreight[0].source as Record<string, unknown>),
      sourceRefId: 'src-frt-neg',
    },
  });
  const snapshot = cloned as unknown as NormalizedCostEvidenceSnapshot;

  // Negative rejected by default policy
  const negFail = allocateLandedCosts(
    {
      schemaVersion: LANDED_COST_ALLOCATION_SCHEMA_VERSION,
      evidenceSnapshot: snapshot,
      policy: makeBasePolicy({ negativeComponentPolicy: NegativeComponentPolicy.Reject }),
      eligibleComponents: [
        { category: EligibleComponentCategory.FreightHandling, sourceComponentId: 'frt-neg', sign: AllocationComponentSign.Addition },
      ],
      targetLineSpecs: [{ lineId: 'line-A' }, { lineId: 'line-B' }, { lineId: 'line-C' }],
      referenceTime: REF_TIME,
    },
    { trustedTenantContext: TRUSTED_A, warehouseAccessGrant: GRANT_WH1 },
  );
  assert.equal(negFail.ok, false);
  assert.equal(hasFinding(negFail, LandedCostFindingCode.NegativeComponentForbidden), true);

  // Negative allowed when explicitly opted in
  const negOk = allocateLandedCosts(
    {
      schemaVersion: LANDED_COST_ALLOCATION_SCHEMA_VERSION,
      evidenceSnapshot: snapshot,
      policy: makeBasePolicy({ negativeComponentPolicy: NegativeComponentPolicy.AllowExplicitSignedComponent }),
      eligibleComponents: [
        { category: EligibleComponentCategory.FreightHandling, sourceComponentId: 'frt-neg', sign: AllocationComponentSign.Addition },
      ],
      targetLineSpecs: [{ lineId: 'line-A' }, { lineId: 'line-B' }, { lineId: 'line-C' }],
      referenceTime: REF_TIME,
    },
    { trustedTenantContext: TRUSTED_A, warehouseAccessGrant: GRANT_WH1 },
  );
  assert.equal(negOk.ok, true);
  assert.equal(negOk.allocation?.reconciliation.netComponentTotal.paisaInteger, '-600');
  assert.deepEqual(
    negOk.allocation?.lineSummaries.map((l) => l.netAllocatedAdjustment.paisaInteger),
    ['-200', '-200', '-200'],
  );

  // Zero component rejected vs allowed
  const zeroFail = allocateLandedCosts(
    {
      schemaVersion: LANDED_COST_ALLOCATION_SCHEMA_VERSION,
      evidenceSnapshot: snapshot,
      policy: makeBasePolicy({ allowZeroAmountComponent: false }),
      eligibleComponents: [
        { category: EligibleComponentCategory.FreightHandling, sourceComponentId: 'frt-zero', sign: AllocationComponentSign.Addition },
      ],
      targetLineSpecs: [{ lineId: 'line-A' }],
      referenceTime: REF_TIME,
    },
    { trustedTenantContext: TRUSTED_A, warehouseAccessGrant: GRANT_WH1 },
  );
  assert.equal(zeroFail.ok, false);
  assert.equal(hasFinding(zeroFail, LandedCostFindingCode.ZeroComponentForbidden), true);

  // Policy magnitude cap & aggregate overflow
  const capFail = allocateLandedCosts(
    {
      schemaVersion: LANDED_COST_ALLOCATION_SCHEMA_VERSION,
      evidenceSnapshot: snapshot,
      policy: makeBasePolicy({ maxComponentMagnitudePaisa: '1000' }),
      eligibleComponents: [
        { category: EligibleComponentCategory.FreightHandling, sourceComponentId: 'frt-huge', sign: AllocationComponentSign.Addition },
      ],
      targetLineSpecs: [{ lineId: 'line-A' }],
      referenceTime: REF_TIME,
    },
    { trustedTenantContext: TRUSTED_A, warehouseAccessGrant: GRANT_WH1 },
  );
  assert.equal(capFail.ok, false);
  assert.equal(hasFinding(capFail, LandedCostFindingCode.OverflowDetected), true);

  // Aggregate sum exceeding MAX_COST_PAISA fails closed
  const aggOverflow = allocateLandedCosts(
    {
      schemaVersion: LANDED_COST_ALLOCATION_SCHEMA_VERSION,
      evidenceSnapshot: snapshot,
      policy: makeBasePolicy({ negativeComponentPolicy: NegativeComponentPolicy.AllowExplicitSignedComponent }),
      eligibleComponents: [
        { category: EligibleComponentCategory.FreightHandling, sourceComponentId: 'frt-huge', sign: AllocationComponentSign.Addition },
        { category: EligibleComponentCategory.FreightHandling, sourceComponentId: 'frt-neg', sign: AllocationComponentSign.Deduction },
      ],
      targetLineSpecs: [{ lineId: 'line-A' }, { lineId: 'line-B' }],
      referenceTime: REF_TIME,
    },
    { trustedTenantContext: TRUSTED_A, warehouseAccessGrant: GRANT_WH1 },
  );
  assert.equal(aggOverflow.ok, false);
  assert.equal(hasFinding(aggOverflow, LandedCostFindingCode.OverflowDetected), true);

  // Mismatched declared expectedNetTotalPaisaInteger fails closed
  const mismatch = allocateLandedCosts(
    {
      schemaVersion: LANDED_COST_ALLOCATION_SCHEMA_VERSION,
      evidenceSnapshot: snapshot,
      policy: makeBasePolicy({ allowZeroAmountComponent: true }),
      eligibleComponents: [
        { category: EligibleComponentCategory.FreightHandling, sourceComponentId: 'frt-zero', sign: AllocationComponentSign.Addition },
      ],
      targetLineSpecs: [{ lineId: 'line-A' }],
      expectedNetTotalPaisaInteger: '999',
      referenceTime: REF_TIME,
    },
    { trustedTenantContext: TRUSTED_A, warehouseAccessGrant: GRANT_WH1 },
  );
  assert.equal(mismatch.ok, false);
  assert.equal(hasFinding(mismatch, LandedCostFindingCode.InconsistentDeclaredTotal), true);
});

test('7. ineligible/unverified evidence: free goods, off-invoice discount, recoverable/unknown tax & unusable quality', () => {
  const snapshot = buildValidatedSnapshot();

  // Free goods scheme NEVER valued or allocated
  const fg = allocateLandedCosts(
    {
      schemaVersion: LANDED_COST_ALLOCATION_SCHEMA_VERSION,
      evidenceSnapshot: snapshot,
      policy: makeBasePolicy(),
      eligibleComponents: [
        { category: 'free_goods_scheme', sourceComponentId: 'sch-001', sign: AllocationComponentSign.Deduction },
      ],
      targetLineSpecs: [{ lineId: 'line-A' }],
      referenceTime: REF_TIME,
    },
    { trustedTenantContext: TRUSTED_A, warehouseAccessGrant: GRANT_WH1 },
  );
  assert.equal(fg.ok, false);
  assert.equal(hasFinding(fg, LandedCostFindingCode.UnsupportedComponentCategory), true);

  // Off-invoice discount blocked when only ON_INVOICE authorized
  const offDisc = allocateLandedCosts(
    {
      schemaVersion: LANDED_COST_ALLOCATION_SCHEMA_VERSION,
      evidenceSnapshot: snapshot,
      policy: makeBasePolicy({ allowTradeDiscounts: true, allowedDiscountTimings: ['ON_INVOICE'] }),
      eligibleComponents: [
        { category: EligibleComponentCategory.TradeDiscountRebate, sourceComponentId: 'disc-off-001', sign: AllocationComponentSign.Deduction },
      ],
      targetLineSpecs: [{ lineId: 'line-A' }],
      referenceTime: REF_TIME,
    },
    { trustedTenantContext: TRUSTED_A, warehouseAccessGrant: GRANT_WH1 },
  );
  assert.equal(offDisc.ok, false);
  assert.equal(hasFinding(offDisc, LandedCostFindingCode.DiscountTimingNotAuthorized), true);

  // Recoverable and Unknown tax ALWAYS blocked even when non-recoverable tax opted in
  for (const taxId of ['tax-rec-001', 'tax-unk-001']) {
    const tRes = allocateLandedCosts(
      {
        schemaVersion: LANDED_COST_ALLOCATION_SCHEMA_VERSION,
        evidenceSnapshot: snapshot,
        policy: makeBasePolicy({ allowExplicitlyNonRecoverableTax: true }),
        eligibleComponents: [
          { category: EligibleComponentCategory.NonRecoverableTax, sourceComponentId: taxId, sign: AllocationComponentSign.Addition },
        ],
        targetLineSpecs: [{ lineId: 'line-A' }],
        referenceTime: REF_TIME,
      },
      { trustedTenantContext: TRUSTED_A, warehouseAccessGrant: GRANT_WH1 },
    );
    assert.equal(tRes.ok, false);
    assert.equal(hasFinding(tRes, LandedCostFindingCode.TaxRecoverabilityNotAllowed), true);
  }

  // Unusable P3.9.2 quality summary fails closed
  const badQual = allocateLandedCosts(
    {
      schemaVersion: LANDED_COST_ALLOCATION_SCHEMA_VERSION,
      evidenceSnapshot: snapshot,
      evidenceQuality: {
        schemaVersion: COST_EVIDENCE_SCHEMA_VERSION,
        snapshotId: snapshot.snapshotId,
        status: 'STALE',
        severityCounts: { critical: 0, error: 0, warning: 1, info: 0 },
        completeness: {
          totalRecords: 0, supplierInvoiceCount: 0, purchaseLineCount: 0, freightHandlingCount: 0,
          discountRebateCount: 0, freeGoodsSchemeCount: 0, taxComponentCount: 0,
          explicitZeroFieldCount: 0, missingFieldCount: 0, unknownFieldCount: 0,
          notProvidedFieldCount: 0, notApplicableFieldCount: 0, unknownTaxRecoverabilityCount: 0,
        },
        freshness: {
          status: 'STALE', referenceTimeUtc: REF_TIME, maxAgeMs: 1000,
          oldestObservedAtUtc: OBS_TIME, newestObservedAtUtc: OBS_TIME,
          staleRecordCount: 1, futureDatedRecordCount: 0,
        },
        findings: [],
        truncatedFindingCount: 0,
        isUsableDownstream: false,
        nonClaims: snapshot.nonClaims,
      },
      policy: makeBasePolicy(),
      eligibleComponents: [
        { category: EligibleComponentCategory.FreightHandling, sourceComponentId: 'frt-001', sign: AllocationComponentSign.Addition },
      ],
      targetLineSpecs: [{ lineId: 'line-A' }],
      referenceTime: REF_TIME,
    },
    { trustedTenantContext: TRUSTED_A, warehouseAccessGrant: GRANT_WH1 },
  );
  assert.equal(badQual.ok, false);
  assert.equal(hasFinding(badQual, LandedCostFindingCode.SnapshotQualityUnusable), true);
});

test('8. mixed currency, duplicate lines/components, tenant spoofing & MW-GAP-10 warehouse checks', () => {
  const snapshot = buildValidatedSnapshot();

  // Non-PKR expected currency rejected
  const fx = allocateLandedCosts(
    {
      schemaVersion: LANDED_COST_ALLOCATION_SCHEMA_VERSION,
      evidenceSnapshot: snapshot,
      policy: makeBasePolicy(),
      eligibleComponents: [
        {
          category: EligibleComponentCategory.FreightHandling,
          sourceComponentId: 'frt-001',
          sign: AllocationComponentSign.Addition,
          expectedCurrency: 'USD',
        },
      ],
      targetLineSpecs: [{ lineId: 'line-A' }],
      referenceTime: REF_TIME,
    },
    { trustedTenantContext: TRUSTED_A, warehouseAccessGrant: GRANT_WH1 },
  );
  assert.equal(fx.ok, false);
  assert.equal(hasFinding(fx, LandedCostFindingCode.CurrencyMismatch), true);

  // Duplicate target line & duplicate eligible component rejected
  const dup = allocateLandedCosts(
    {
      schemaVersion: LANDED_COST_ALLOCATION_SCHEMA_VERSION,
      evidenceSnapshot: snapshot,
      policy: makeBasePolicy(),
      eligibleComponents: [
        { category: EligibleComponentCategory.FreightHandling, sourceComponentId: 'frt-001', sign: AllocationComponentSign.Addition },
        { category: EligibleComponentCategory.FreightHandling, sourceComponentId: 'frt-001', sign: AllocationComponentSign.Addition },
      ],
      targetLineSpecs: [{ lineId: 'line-A' }, { lineId: 'line-A' }],
      referenceTime: REF_TIME,
    },
    { trustedTenantContext: TRUSTED_A, warehouseAccessGrant: GRANT_WH1 },
  );
  assert.equal(dup.ok, false);
  assert.equal(hasFinding(dup, LandedCostFindingCode.DuplicateTargetLine), true);
  assert.equal(hasFinding(dup, LandedCostFindingCode.DuplicateEligibleComponent), true);

  // Untrusted TenantContext fails closed
  const untrusted = allocateLandedCosts(
    {
      schemaVersion: LANDED_COST_ALLOCATION_SCHEMA_VERSION,
      evidenceSnapshot: snapshot,
      policy: makeBasePolicy(),
      eligibleComponents: [
        { category: EligibleComponentCategory.FreightHandling, sourceComponentId: 'frt-001', sign: AllocationComponentSign.Addition },
      ],
      targetLineSpecs: [{ lineId: 'line-A' }],
      referenceTime: REF_TIME,
    },
    { trustedTenantContext: UNTRUSTED_A, warehouseAccessGrant: GRANT_WH1 },
  );
  assert.equal(untrusted.ok, false);
  assert.equal(hasFinding(untrusted, LandedCostFindingCode.UntrustedTenantContext), true);

  // Cross-tenant policy tenantId rejected
  const xTenant = allocateLandedCosts(
    {
      schemaVersion: LANDED_COST_ALLOCATION_SCHEMA_VERSION,
      evidenceSnapshot: snapshot,
      policy: makeBasePolicy({ tenantId: TENANT_B }),
      eligibleComponents: [
        { category: EligibleComponentCategory.FreightHandling, sourceComponentId: 'frt-001', sign: AllocationComponentSign.Addition },
      ],
      targetLineSpecs: [{ lineId: 'line-A' }],
      referenceTime: REF_TIME,
    },
    { trustedTenantContext: TRUSTED_A, warehouseAccessGrant: GRANT_WH1 },
  );
  assert.equal(xTenant.ok, false);
  assert.equal(hasFinding(xTenant, LandedCostFindingCode.CrossTenantContext), true);

  // MW-GAP-10: Unavailable grant & allowlist excluding WH_1 fail closed
  const unavailWh = allocateLandedCosts(
    {
      schemaVersion: LANDED_COST_ALLOCATION_SCHEMA_VERSION,
      evidenceSnapshot: snapshot,
      policy: makeBasePolicy(),
      eligibleComponents: [
        { category: EligibleComponentCategory.FreightHandling, sourceComponentId: 'frt-001', sign: AllocationComponentSign.Addition },
      ],
      targetLineSpecs: [{ lineId: 'line-A' }],
      referenceTime: REF_TIME,
    },
    { trustedTenantContext: TRUSTED_A, warehouseAccessGrant: GRANT_UNAVAILABLE },
  );
  assert.equal(unavailWh.ok, false);
  assert.equal(hasFinding(unavailWh, LandedCostFindingCode.UnverifiableWarehouseAccess), true);

  const wrongWhGrant: WarehouseAccessGrant = { ...GRANT_WH1, allowedWarehouseIds: [WH_2] };
  const unauthWh = allocateLandedCosts(
    {
      schemaVersion: LANDED_COST_ALLOCATION_SCHEMA_VERSION,
      evidenceSnapshot: snapshot,
      policy: makeBasePolicy(),
      eligibleComponents: [
        { category: EligibleComponentCategory.FreightHandling, sourceComponentId: 'frt-001', sign: AllocationComponentSign.Addition },
      ],
      targetLineSpecs: [{ lineId: 'line-A' }],
      referenceTime: REF_TIME,
    },
    { trustedTenantContext: TRUSTED_A, warehouseAccessGrant: wrongWhGrant },
  );
  assert.equal(unauthWh.ok, false);
  assert.equal(hasFinding(unauthWh, LandedCostFindingCode.UnauthorizedWarehouseAccess), true);
});

test('9. strict determinism across input ordering & adversarial object hardening (proto/getter/cycle/empty/deep/oversized)', () => {
  const snapshot = buildValidatedSnapshot();

  const order1 = allocateLandedCosts(
    {
      schemaVersion: LANDED_COST_ALLOCATION_SCHEMA_VERSION,
      evidenceSnapshot: snapshot,
      policy: makeBasePolicy({
        allowTradeDiscounts: true,
        allowedDiscountTimings: ['ON_INVOICE'],
        allowExplicitlyNonRecoverableTax: true,
      }),
      eligibleComponents: [
        { category: EligibleComponentCategory.FreightHandling, sourceComponentId: 'hdl-001', sign: AllocationComponentSign.Addition },
        { category: EligibleComponentCategory.NonRecoverableTax, sourceComponentId: 'tax-nonrec-001', sign: AllocationComponentSign.Addition },
        { category: EligibleComponentCategory.FreightHandling, sourceComponentId: 'frt-001', sign: AllocationComponentSign.Addition },
        { category: EligibleComponentCategory.TradeDiscountRebate, sourceComponentId: 'disc-on-001', sign: AllocationComponentSign.Deduction },
      ],
      targetLineSpecs: [{ lineId: 'line-B' }, { lineId: 'line-C' }, { lineId: 'line-A' }],
      referenceTime: REF_TIME,
    },
    { trustedTenantContext: TRUSTED_A, warehouseAccessGrant: GRANT_WH1 },
  );

  const order2 = allocateLandedCosts(
    {
      schemaVersion: LANDED_COST_ALLOCATION_SCHEMA_VERSION,
      evidenceSnapshot: snapshot,
      policy: makeBasePolicy({
        allowTradeDiscounts: true,
        allowedDiscountTimings: ['ON_INVOICE'],
        allowExplicitlyNonRecoverableTax: true,
      }),
      eligibleComponents: [
        { category: EligibleComponentCategory.TradeDiscountRebate, sourceComponentId: 'disc-on-001', sign: AllocationComponentSign.Deduction },
        { category: EligibleComponentCategory.FreightHandling, sourceComponentId: 'frt-001', sign: AllocationComponentSign.Addition },
        { category: EligibleComponentCategory.NonRecoverableTax, sourceComponentId: 'tax-nonrec-001', sign: AllocationComponentSign.Addition },
        { category: EligibleComponentCategory.FreightHandling, sourceComponentId: 'hdl-001', sign: AllocationComponentSign.Addition },
      ],
      targetLineSpecs: [{ lineId: 'line-C' }, { lineId: 'line-A' }, { lineId: 'line-B' }],
      referenceTime: REF_TIME,
    },
    { trustedTenantContext: TRUSTED_A, warehouseAccessGrant: GRANT_WH1 },
  );

  assert.equal(order1.ok, true);
  assert.equal(order2.ok, true);
  assert.equal(JSON.stringify(order1), JSON.stringify(order2));

  // Prototype pollution
  const polluted = JSON.parse('{"__proto__":{"polluted":true}}');
  const protoRes = allocateLandedCosts(polluted, { trustedTenantContext: TRUSTED_A });
  assert.equal(protoRes.ok, false);
  assert.equal(hasFinding(protoRes, LandedCostFindingCode.PrototypePollutionKey), true);

  // Accessor getter
  const withGetter: Record<string, unknown> = {};
  Object.defineProperty(withGetter, 'schemaVersion', { get: () => LANDED_COST_ALLOCATION_SCHEMA_VERSION, enumerable: true });
  const getterRes = allocateLandedCosts(withGetter, { trustedTenantContext: TRUSTED_A });
  assert.equal(getterRes.ok, false);
  assert.equal(hasFinding(getterRes, LandedCostFindingCode.UnsafeObjectStructure), true);

  // Circular reference
  const cyc: Record<string, unknown> = { schemaVersion: LANDED_COST_ALLOCATION_SCHEMA_VERSION };
  cyc.self = cyc;
  const cycRes = allocateLandedCosts(cyc, { trustedTenantContext: TRUSTED_A });
  assert.equal(cycRes.ok, false);
  assert.equal(hasFinding(cycRes, LandedCostFindingCode.UnsafeObjectStructure), true);

  // Class instance
  class EvilClass {}
  const clsRes = allocateLandedCosts(new EvilClass(), { trustedTenantContext: TRUSTED_A });
  assert.equal(clsRes.ok, false);
  assert.equal(hasFinding(clsRes, LandedCostFindingCode.MalformedInput), true);

  // Empty target lines & empty eligible components
  const emptyRes = allocateLandedCosts(
    {
      schemaVersion: LANDED_COST_ALLOCATION_SCHEMA_VERSION,
      evidenceSnapshot: snapshot,
      policy: makeBasePolicy(),
      eligibleComponents: [],
      targetLineSpecs: [],
      referenceTime: REF_TIME,
    },
    { trustedTenantContext: TRUSTED_A, warehouseAccessGrant: GRANT_WH1 },
  );
  assert.equal(emptyRes.ok, false);
  assert.equal(hasFinding(emptyRes, LandedCostFindingCode.EmptyTargetLines), true);

  // Deeply nested object
  let deep: Record<string, unknown> = { leaf: 1 };
  for (let i = 0; i < 20; i++) deep = { nested: deep };
  const deepRes = allocateLandedCosts(deep, { trustedTenantContext: TRUSTED_A });
  assert.equal(deepRes.ok, false);
  assert.equal(hasFinding(deepRes, LandedCostFindingCode.StructureLimitExceeded), true);

  // Oversized target collection
  const oversizedTargets = Array.from({ length: 205 }, (_, i) => ({ lineId: `line-${i}` }));
  const overRes = allocateLandedCosts(
    {
      schemaVersion: LANDED_COST_ALLOCATION_SCHEMA_VERSION,
      evidenceSnapshot: snapshot,
      policy: makeBasePolicy(),
      eligibleComponents: [
        { category: EligibleComponentCategory.FreightHandling, sourceComponentId: 'frt-001', sign: AllocationComponentSign.Addition },
      ],
      targetLineSpecs: oversizedTargets,
      referenceTime: REF_TIME,
    },
    { trustedTenantContext: TRUSTED_A, warehouseAccessGrant: GRANT_WH1 },
  );
  assert.equal(overRes.ok, false);
  assert.equal(hasFinding(overRes, LandedCostFindingCode.CollectionLimitExceeded), true);
});
