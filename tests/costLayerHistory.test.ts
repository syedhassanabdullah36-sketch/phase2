/**
 * P3.9.5 — Adversarial & Integrity Verification Test Suite for
 * `src/shared/costLayerHistory.ts`.
 *
 * Chains real P3.9.2 validated snapshots and real P3.9.3 landed-cost allocation
 * outputs directly into P3.9.5 cost-layer & history validation with zero mocks.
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
  CostingMethodId,
  FIFO_METHOD_CONTRACT_VERSION,
} from '../src/shared/costingPolicyArchitecture.ts';
import {
  COST_LAYER_HISTORY_SCHEMA_VERSION,
  CostLayerFindingCode,
  CostLayerHistoryEventKind,
  CostLayerLifecycleStatus,
  CostLayerOriginKind,
  evaluateCostLayerHistorySnapshot,
  serializeCostLayerHistoryForJson,
} from '../src/shared/costLayerHistory.ts';

const TENANT_A = 'tenant-clh-alpha' as TenantId;
const TENANT_B = 'tenant-clh-beta' as TenantId;
const WH_1 = asWarehouseId('wh-clh-north');
const WH_2 = asWarehouseId('wh-clh-south');
const REF_TIME = '2026-12-23T12:00:00.000Z';
const EFF_TIME = '2026-12-23T10:00:00.000Z';
const REC_TIME = '2026-12-23T11:30:00.000Z';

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
    observedAt: REC_TIME,
    effectiveAt: EFF_TIME,
    recordedAt: REC_TIME,
    condition: EvidenceCondition.Verified,
  };
}

function buildChainedUpstream() {
  const snapRes = validateAndNormalizeCostEvidenceSnapshot(
    {
      schemaVersion: COST_EVIDENCE_SCHEMA_VERSION,
      snapshotId: 'csnap-clh-001',
      tenantId: TENANT_A,
      currency: SUPPORTED_COST_CURRENCY,
      warehouseId: WH_1,
      capturedAt: REC_TIME,
      supplierInvoices: [
        {
          invoiceRefId: 'inv-1',
          supplierId: 'sup-1',
          invoiceNumber: 'INV-CLH-1',
          invoiceDate: '2026-12-23',
          currency: 'PKR',
          totalAmount: {
            availability: CostEvidenceAvailabilityState.Present,
            value: { paisaInteger: '100000', currency: 'PKR' },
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
            productId: 'prod-oil',
            baseUnitId: 'unit-carton',
            batchId: 'BATCH-OIL-01',
            warehouseId: WH_1,
            inventoryTransactionId: 'itx-1',
            stockMovementId: 'smv-1',
          },
          currency: 'PKR',
          paidQuantity: {
            availability: CostEvidenceAvailabilityState.Present,
            value: { scaledInteger: '100000', scale: QUANTITY_SCALE },
          },
          extendedLineAmount: {
            availability: CostEvidenceAvailabilityState.Present,
            value: { paisaInteger: '100000', currency: 'PKR' },
          },
          unitCostRate: {
            availability: CostEvidenceAvailabilityState.Present,
            value: '12.3456789',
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
            value: { paisaInteger: '2500', currency: 'PKR' },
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
        policyId: 'pol-lca-clh',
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

function makeLayer(overrides: Record<string, unknown> = {}) {
  return {
    layerId: 'lyr-001',
    layerVersion: 1,
    originKind: CostLayerOriginKind.PurchaseReceipt,
    tenantId: TENANT_A,
    productId: 'prod-oil',
    baseUnitId: 'unit-carton',
    batchId: 'BATCH-OIL-01',
    warehouseId: WH_1,
    sourceSnapshotId: 'csnap-clh-001',
    sourcePurchaseLineId: 'line-1',
    sourceInvoiceRefId: 'inv-1',
    inventoryTransactionId: 'itx-1',
    stockMovementId: 'smv-1',
    ledgerSequence: 1,
    policyReference: {
      policyId: 'pol-ref-1',
      policyVersion: 'v1',
      methodContractId: CostingMethodId.FifoFinancial,
      methodContractVersion: FIFO_METHOD_CONTRACT_VERSION,
      isActivated: false,
    },
    currency: 'PKR',
    originalQuantityScaled: '100000',
    remainingQuantityScaled: '75000',
    sourceExtendedCostPaisaInteger: '100000',
    allocatedLandedCostPaisaInteger: '2500',
    totalLayerCostBasisPaisaInteger: '102500',
    sourceUnitCostRateRaw: '12.3456789',
    componentBreakdown: [
      {
        componentRefId: 'src-line-1',
        category: 'source_purchase' as const,
        amountPaisaInteger: '100000',
        currency: 'PKR' as const,
        sourceRefId: 'src-line-1',
      },
      {
        componentRefId: 'frt-1',
        category: 'freight_handling' as const,
        amountPaisaInteger: '2500',
        currency: 'PKR' as const,
        sourceRefId: 'src-frt-1',
      },
    ],
    effectiveAt: EFF_TIME,
    recordedAt: REC_TIME,
    sourceRefId: 'src-lyr-1',
    condition: EvidenceCondition.Verified,
    status: CostLayerLifecycleStatus.PartiallyConsumed,
    supersedesLayerId: null,
    supersededByLayerId: null,
    reversedByEventId: null,
    correctionReasonCode: null,
    ...overrides,
  };
}

function makeEvent(overrides: Record<string, unknown> = {}) {
  return {
    eventId: 'ev-1',
    layerId: 'lyr-001',
    eventSequence: 1,
    eventKind: CostLayerHistoryEventKind.LayerCreated,
    previousEventId: null,
    tenantId: TENANT_A,
    productId: 'prod-oil',
    baseUnitId: 'unit-carton',
    batchId: 'BATCH-OIL-01',
    warehouseId: WH_1,
    currency: 'PKR',
    quantityDeltaScaled: '100000',
    costDeltaPaisaInteger: '102500',
    effectiveAt: EFF_TIME,
    recordedAt: REC_TIME,
    sourceRefId: 'src-ev-1',
    condition: EvidenceCondition.Verified,
    reversalOfEventId: null,
    supersedingLayerId: null,
    ...overrides,
  };
}

function hasCode(res: { findings: readonly { code: CostLayerFindingCode }[] }, code: CostLayerFindingCode) {
  return res.findings.some((f) => f.code === code);
}

test('1. valid chained cost layer & history snapshot preserves exact precision, reconciliation, immutability & non-claims', () => {
  const { snapshot, landedCostAllocation } = buildChainedUpstream();
  const res = evaluateCostLayerHistorySnapshot(
    {
      schemaVersion: COST_LAYER_HISTORY_SCHEMA_VERSION,
      historySnapshotId: 'clh-snap-001',
      layers: [makeLayer()],
      historyEvents: [
        makeEvent(),
        makeEvent({
          eventId: 'ev-2',
          eventSequence: 2,
          eventKind: CostLayerHistoryEventKind.ConsumptionRecorded,
          previousEventId: 'ev-1',
          quantityDeltaScaled: '-25000',
          costDeltaPaisaInteger: '0',
          sourceRefId: 'src-ev-2',
        }),
      ],
      physicalStockComparisons: [
        {
          comparisonId: 'cmp-1',
          tenantId: TENANT_A,
          productId: 'prod-oil',
          baseUnitId: 'unit-carton',
          batchId: 'BATCH-OIL-01',
          warehouseId: WH_1,
          physicalOnHandScaled: '75000',
          sourceRefId: 'src-cmp-1',
          asOfUtc: REC_TIME,
        },
      ],
      costEvidenceSnapshot: snapshot,
      landedCostAllocation,
      referenceTime: REF_TIME,
      maxAgeMs: 3600_000,
    },
    { trustedTenantContext: TRUSTED_A, warehouseAccessGrant: GRANT_WH1 },
  );

  assert.equal(res.ok, true, `Unexpected findings: ${JSON.stringify(res.findings)}`);
  assert.ok(res.snapshot);
  assert.equal(res.snapshot.layers[0].sourceUnitCostRate?.canonicalDecimal, '12.3456789');
  assert.equal(res.snapshot.layers[0].sourceUnitCostRate?.precisionStatus, 'EXACT_RAW_UNROUNDED_SCALE_UNRESOLVED');
  assert.equal(res.snapshot.layers[0].consumedOrReducedQuantity.scaledInteger, '25000');
  assert.equal(res.snapshot.reconciliation.totalActiveSourceCost.paisaInteger, '100000');
  assert.equal(res.snapshot.reconciliation.totalActiveAllocatedLandedCost.paisaInteger, '2500');
  assert.equal(res.snapshot.reconciliation.totalActiveLayerCostBasis.paisaInteger, '102500');
  assert.equal(res.snapshot.reconciliation.allHistoryChainsValid, true);
  assert.equal(res.snapshot.reconciliation.inventoryValuationComputed, false);
  assert.equal(res.snapshot.reconciliation.cogsComputed, false);
  assert.equal(res.snapshot.physicalReconciliations[0].reconcilesExactly, true);
  assert.equal(res.snapshot.physicalReconciliations[0].varianceScaled, '0');
  assert.equal(res.snapshot.physicalReconciliations[0].isAuthoritativeStockBalance, false);

  // Non-claims, freeze & JSON safety
  assert.equal(res.nonClaims.isPersistentCostLayerStore, false);
  assert.equal(res.nonClaims.isCostingMethodExecuted, false);
  assert.equal(res.nonClaims.isFabricatedFromCurrentStock, false);
  assert.equal(res.nonClaims.isStockAuthority, false);
  assert.equal(res.nonClaims.aiAuthorityLevel, AiAuthorityLevel.AdvisoryOnly);
  assert.equal(Object.isFrozen(res), true);
  assert.equal(Object.isFrozen(res.snapshot.layers[0]), true);
  assert.ok(serializeCostLayerHistoryForJson(res));
});

test('2. duplicate identity, fabricated origin, policy activation attempt & broken source linkage fail closed', () => {
  const { snapshot } = buildChainedUpstream();
  const res = evaluateCostLayerHistorySnapshot(
    {
      schemaVersion: COST_LAYER_HISTORY_SCHEMA_VERSION,
      historySnapshotId: 'clh-bad-id',
      layers: [
        makeLayer(),
        makeLayer(), // duplicate layerId
        makeLayer({ layerId: 'lyr-fab', originKind: 'FROM_CURRENT_STOCK_SNAPSHOT' }),
        makeLayer({
          layerId: 'lyr-act',
          policyReference: {
            policyId: 'pol-1',
            policyVersion: 'v1',
            methodContractId: CostingMethodId.FifoFinancial,
            methodContractVersion: FIFO_METHOD_CONTRACT_VERSION,
            isActivated: true,
          },
        }),
        makeLayer({ layerId: 'lyr-brk', sourcePurchaseLineId: 'line-missing' }),
        makeLayer({ layerId: 'lyr-bat', batchId: '  BAD  ' }),
      ],
      historyEvents: [],
      costEvidenceSnapshot: snapshot,
      referenceTime: REF_TIME,
    },
    { trustedTenantContext: TRUSTED_A, warehouseAccessGrant: GRANT_WH1 },
  );

  assert.equal(res.ok, false);
  assert.equal(hasCode(res, CostLayerFindingCode.DuplicateLayerIdentity), true);
  assert.equal(hasCode(res, CostLayerFindingCode.FabricatedHistoryForbidden), true);
  assert.equal(hasCode(res, CostLayerFindingCode.ActivationForbidden), true);
  assert.equal(hasCode(res, CostLayerFindingCode.BrokenSourceLinkage), true);
  assert.equal(hasCode(res, CostLayerFindingCode.InvalidBatchIdentifier), true);
});

test('3. quantity conservation, exact cost-component reconciliation & overflow rejection', () => {
  const res = evaluateCostLayerHistorySnapshot(
    {
      schemaVersion: COST_LAYER_HISTORY_SCHEMA_VERSION,
      historySnapshotId: 'clh-math-err',
      layers: [
        makeLayer({
          layerId: 'lyr-qty',
          originalQuantityScaled: '10000',
          remainingQuantityScaled: '20000', // exceeds original!
        }),
        makeLayer({
          layerId: 'lyr-cost',
          totalLayerCostBasisPaisaInteger: '999999', // != 100000 + 2500!
        }),
        makeLayer({
          layerId: 'lyr-bd',
          componentBreakdown: [
            {
              componentRefId: 'src-1',
              category: 'source_purchase',
              amountPaisaInteger: '99999', // 1 paisa off!
              currency: 'PKR',
              sourceRefId: 'src-1',
            },
            {
              componentRefId: 'frt-1',
              category: 'freight_handling',
              amountPaisaInteger: '2500',
              currency: 'PKR',
              sourceRefId: 'src-frt-1',
            },
          ],
        }),
        makeLayer({
          layerId: 'lyr-ovf',
          sourceExtendedCostPaisaInteger: (MAX_COST_PAISA + 1n).toString(),
        }),
      ],
      historyEvents: [],
      referenceTime: REF_TIME,
    },
    { trustedTenantContext: TRUSTED_A, warehouseAccessGrant: GRANT_WH1 },
  );

  assert.equal(res.ok, false);
  assert.equal(hasCode(res, CostLayerFindingCode.QuantityConservationFailure), true);
  assert.equal(hasCode(res, CostLayerFindingCode.CostReconciliationFailure), true);
  assert.equal(hasCode(res, CostLayerFindingCode.OverflowDetected), true);
});

test('4. history event chain, orphan, duplicate, cross-layer contamination & replay mismatch', () => {
  const res = evaluateCostLayerHistorySnapshot(
    {
      schemaVersion: COST_LAYER_HISTORY_SCHEMA_VERSION,
      historySnapshotId: 'clh-chain-err',
      layers: [makeLayer({ remainingQuantityScaled: '75000' })],
      historyEvents: [
        makeEvent({ eventId: 'ev-1', eventSequence: 1, quantityDeltaScaled: '100000' }),
        makeEvent({ eventId: 'ev-1', eventSequence: 2 }), // duplicate eventId
        makeEvent({ eventId: 'ev-orph', layerId: 'lyr-nope', eventSequence: 1 }), // orphan
        makeEvent({ eventId: 'ev-xcont', batchId: 'BATCH-OTHER', eventSequence: 2, previousEventId: 'ev-1' }), // cross-layer contamination
        makeEvent({ eventId: 'ev-brk', eventSequence: 2, previousEventId: 'wrong-prev', quantityDeltaScaled: '-10000' }), // broken chain + replay mismatch (90000 != 75000)
        makeEvent({ eventId: 'ev-dupseq', eventSequence: 1, previousEventId: 'ev-brk', quantityDeltaScaled: '0' }), // duplicate seq
      ],
      referenceTime: REF_TIME,
    },
    { trustedTenantContext: TRUSTED_A, warehouseAccessGrant: GRANT_WH1 },
  );

  assert.equal(res.ok, false);
  assert.equal(hasCode(res, CostLayerFindingCode.DuplicateHistoryEvent), true);
  assert.equal(hasCode(res, CostLayerFindingCode.OrphanHistoryEvent), true);
  assert.equal(hasCode(res, CostLayerFindingCode.CrossLayerContamination), true);
  assert.equal(hasCode(res, CostLayerFindingCode.BrokenHistoryChain), true);
  assert.equal(hasCode(res, CostLayerFindingCode.DuplicateEventSequence), true);
  assert.equal(hasCode(res, CostLayerFindingCode.HistoryQuantityReplayMismatch), true);
});

test('5. valid symmetric supersession & reversal, plus blocked cycle, asymmetric link, double & self reversal', () => {
  // Valid symmetric supersession pair
  const okSup = evaluateCostLayerHistorySnapshot(
    {
      schemaVersion: COST_LAYER_HISTORY_SCHEMA_VERSION,
      historySnapshotId: 'clh-sup-ok',
      layers: [
        makeLayer({
          layerId: 'lyr-old',
          status: CostLayerLifecycleStatus.Superseded,
          supersededByLayerId: 'lyr-new',
        }),
        makeLayer({
          layerId: 'lyr-new',
          originKind: CostLayerOriginKind.SupersedingCorrection,
          supersedesLayerId: 'lyr-old',
          status: CostLayerLifecycleStatus.Open,
          remainingQuantityScaled: '100000',
        }),
      ],
      historyEvents: [],
      referenceTime: REF_TIME,
    },
    { trustedTenantContext: TRUSTED_A, warehouseAccessGrant: GRANT_WH1 },
  );
  assert.equal(okSup.ok, true, `Expected valid supersession, got ${JSON.stringify(okSup.findings)}`);
  assert.equal(okSup.snapshot?.reconciliation.supersededLayerCount, 1);
  assert.equal(okSup.snapshot?.reconciliation.activeLayerCount, 1);

  // Cycle + double/self reversal + asymmetric link
  const bad = evaluateCostLayerHistorySnapshot(
    {
      schemaVersion: COST_LAYER_HISTORY_SCHEMA_VERSION,
      historySnapshotId: 'clh-sup-bad',
      layers: [
        makeLayer({ layerId: 'lyr-A', status: CostLayerLifecycleStatus.Superseded, supersededByLayerId: 'lyr-B', supersedesLayerId: 'lyr-B' }),
        makeLayer({ layerId: 'lyr-B', originKind: CostLayerOriginKind.SupersedingCorrection, status: CostLayerLifecycleStatus.Superseded, supersededByLayerId: 'lyr-A', supersedesLayerId: 'lyr-A' }),
        makeLayer({ layerId: 'lyr-C', status: CostLayerLifecycleStatus.Open, remainingQuantityScaled: '100000' }),
      ],
      historyEvents: [
        makeEvent({ eventId: 'ev-c1', layerId: 'lyr-C', eventSequence: 1, quantityDeltaScaled: '100000' }),
        makeEvent({ eventId: 'ev-self', layerId: 'lyr-C', eventSequence: 2, previousEventId: 'ev-c1', eventKind: CostLayerHistoryEventKind.LayerReversed, reversalOfEventId: 'ev-self', quantityDeltaScaled: '0' }),
        makeEvent({ eventId: 'ev-r1', layerId: 'lyr-C', eventSequence: 3, previousEventId: 'ev-self', eventKind: CostLayerHistoryEventKind.LayerReversed, reversalOfEventId: 'ev-c1', quantityDeltaScaled: '0' }),
        makeEvent({ eventId: 'ev-r2', layerId: 'lyr-C', eventSequence: 4, previousEventId: 'ev-r1', eventKind: CostLayerHistoryEventKind.LayerReversed, reversalOfEventId: 'ev-c1', quantityDeltaScaled: '0' }),
      ],
      referenceTime: REF_TIME,
    },
    { trustedTenantContext: TRUSTED_A, warehouseAccessGrant: GRANT_WH1 },
  );
  assert.equal(bad.ok, false);
  assert.equal(hasCode(bad, CostLayerFindingCode.SupersessionCycleDetected), true);
  assert.equal(hasCode(bad, CostLayerFindingCode.InvalidReversalReference), true);
  assert.equal(hasCode(bad, CostLayerFindingCode.DuplicateReversalForbidden), true);
});

test('6. stale evidence, physical variance warning, tenant/warehouse auth, determinism & adversarial objects', () => {
  // Stale layer recordedAt + physical variance warning
  const stale = evaluateCostLayerHistorySnapshot(
    {
      schemaVersion: COST_LAYER_HISTORY_SCHEMA_VERSION,
      historySnapshotId: 'clh-stale',
      layers: [makeLayer({ recordedAt: '2026-12-20T00:00:00.000Z' })],
      historyEvents: [],
      physicalStockComparisons: [
        {
          comparisonId: 'cmp-var',
          tenantId: TENANT_A,
          productId: 'prod-oil',
          baseUnitId: 'unit-carton',
          batchId: 'BATCH-OIL-01',
          warehouseId: WH_1,
          physicalOnHandScaled: '50000', // 25000 variance!
          sourceRefId: 'src-cmp',
          asOfUtc: REC_TIME,
        },
      ],
      referenceTime: REF_TIME,
      maxAgeMs: 60_000,
    },
    { trustedTenantContext: TRUSTED_A, warehouseAccessGrant: GRANT_WH1 },
  );
  assert.equal(stale.ok, false);
  assert.equal(hasCode(stale, CostLayerFindingCode.StaleOrUnverifiedEvidence), true);
  assert.equal(hasCode(stale, CostLayerFindingCode.PhysicalStockVariance), true);

  // Untrusted TenantContext, cross-tenant layer & unauthorized warehouse
  const untrusted = evaluateCostLayerHistorySnapshot(
    { schemaVersion: COST_LAYER_HISTORY_SCHEMA_VERSION, historySnapshotId: 's1', layers: [makeLayer()], historyEvents: [], referenceTime: REF_TIME },
    { trustedTenantContext: UNTRUSTED_A, warehouseAccessGrant: GRANT_WH1 },
  );
  assert.equal(untrusted.ok, false);
  assert.equal(hasCode(untrusted, CostLayerFindingCode.UntrustedTenantContext), true);

  const wrongWh: WarehouseAccessGrant = { ...GRANT_WH1, allowedWarehouseIds: [WH_2] };
  const unauthWh = evaluateCostLayerHistorySnapshot(
    { schemaVersion: COST_LAYER_HISTORY_SCHEMA_VERSION, historySnapshotId: 's2', layers: [makeLayer({ tenantId: TENANT_B })], historyEvents: [], referenceTime: REF_TIME },
    { trustedTenantContext: TRUSTED_A, warehouseAccessGrant: wrongWh },
  );
  assert.equal(unauthWh.ok, false);
  assert.equal(hasCode(unauthWh, CostLayerFindingCode.CrossTenantContext), true);

  // Determinism across reversed input order
  const l1 = makeLayer({ layerId: 'lyr-1' });
  const l2 = makeLayer({ layerId: 'lyr-2', status: CostLayerLifecycleStatus.Open, remainingQuantityScaled: '100000' });
  const r1 = evaluateCostLayerHistorySnapshot(
    { schemaVersion: COST_LAYER_HISTORY_SCHEMA_VERSION, historySnapshotId: 'det', layers: [l1, l2], historyEvents: [], referenceTime: REF_TIME },
    { trustedTenantContext: TRUSTED_A, warehouseAccessGrant: GRANT_WH1 },
  );
  const r2 = evaluateCostLayerHistorySnapshot(
    { schemaVersion: COST_LAYER_HISTORY_SCHEMA_VERSION, historySnapshotId: 'det', layers: [l2, l1], historyEvents: [], referenceTime: REF_TIME },
    { trustedTenantContext: TRUSTED_A, warehouseAccessGrant: GRANT_WH1 },
  );
  assert.equal(r1.ok, true);
  assert.equal(JSON.stringify(r1), JSON.stringify(r2));

  // Prototype pollution, circular & oversized layers
  const proto = evaluateCostLayerHistorySnapshot(JSON.parse('{"__proto__":{"polluted":true}}'), { trustedTenantContext: TRUSTED_A });
  assert.equal(proto.ok, false);
  assert.equal(hasCode(proto, CostLayerFindingCode.PrototypePollutionKey), true);

  const cyc: Record<string, unknown> = { schemaVersion: COST_LAYER_HISTORY_SCHEMA_VERSION };
  cyc.self = cyc;
  const cycRes = evaluateCostLayerHistorySnapshot(cyc, { trustedTenantContext: TRUSTED_A });
  assert.equal(cycRes.ok, false);
  assert.equal(hasCode(cycRes, CostLayerFindingCode.UnsafeObjectStructure), true);

  const oversized = Array.from({ length: 205 }, (_, i) => makeLayer({ layerId: `lyr-${i}` }));
  const overRes = evaluateCostLayerHistorySnapshot(
    { schemaVersion: COST_LAYER_HISTORY_SCHEMA_VERSION, historySnapshotId: 'ovr', layers: oversized, historyEvents: [], referenceTime: REF_TIME },
    { trustedTenantContext: TRUSTED_A, warehouseAccessGrant: GRANT_WH1 },
  );
  assert.equal(overRes.ok, false);
  assert.equal(hasCode(overRes, CostLayerFindingCode.CollectionLimitExceeded), true);
});
