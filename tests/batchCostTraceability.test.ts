/**
 * P3.9.6 — Adversarial & Integrity Verification Test Suite for
 * `src/shared/batchCostTraceability.ts`.
 *
 * Chains real P3.9.2 validated snapshots, real P3.9.3 landed-cost allocations,
 * real P3.9.5 cost-layer/history outputs, and valid P3.4 `ProductBatchRecord`
 * + P3.6 `WarehouseAttributionRef` contracts directly into P3.9.6 with zero mocks.
 */

import assert from 'node:assert/strict';
import test from 'node:test';
import {
  AiAuthorityLevel,
  QUANTITY_SCALE,
  asWarehouseId,
  type ActorId,
  type ProductId,
  type SupplierId,
  type TenantContext,
  type TenantId,
  type UnitId,
} from '../src/shared/index.ts';
import {
  BatchLifecycleStatus,
  asBatchId,
  type ProductBatchRecord,
} from '../src/shared/batchInventory.ts';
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
  CostingMethodId,
  FIFO_METHOD_CONTRACT_VERSION,
} from '../src/shared/costingPolicyArchitecture.ts';
import {
  COST_LAYER_HISTORY_SCHEMA_VERSION,
  CostLayerHistoryEventKind,
  CostLayerLifecycleStatus,
  CostLayerOriginKind,
  evaluateCostLayerHistorySnapshot,
} from '../src/shared/costLayerHistory.ts';
import {
  BATCH_COST_TRACEABILITY_SCHEMA_VERSION,
  BatchAdjustmentEvidenceKind,
  BatchTraceEventKind,
  BatchTraceFindingCode,
  BatchTraceProvenanceOrigin,
  BatchTraceStatus,
  evaluateBatchCostTraceability,
  serializeBatchCostTraceabilityForJson,
} from '../src/shared/batchCostTraceability.ts';

const TENANT_A = 'tenant-bct-alpha' as TenantId;
const TENANT_B = 'tenant-bct-beta' as TenantId;
const WH_1 = asWarehouseId('wh-bct-north');
const WH_2 = asWarehouseId('wh-bct-south');
const REF_TIME = '2026-12-23T12:00:00.000Z';
const EFF_TIME = '2026-12-23T10:00:00.000Z';
const REC_TIME = '2026-12-23T11:30:00.000Z';
const STALE_TIME = '2026-12-20T08:00:00.000Z';
const FUTURE_TIME = '2026-12-23T14:00:00.000Z';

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

function makeBatchRecord(
  id = 'BATCH-OIL-01',
  productId = 'prod-oil',
  baseUnitId = 'unit-carton',
  batchNumber = 'LOT-OIL-2026-01',
  supplierBatchRef: string | null = 'SUP-LOT-99',
  supplierId: string | null = 'sup-1',
  tenantId: TenantId = TENANT_A,
): ProductBatchRecord {
  return {
    identity: {
      id: asBatchId(id),
      tenantId,
      productId: productId as ProductId,
      baseUnitId: baseUnitId as UnitId,
      batchNumber,
      normalizedBatchNumber: batchNumber.toUpperCase(),
      supplierBatchRef,
      supplierId: supplierId as SupplierId | null,
      manufacturingDate: '2026-11-01',
      expiryDate: '2027-11-01',
    },
    lifecycle: {
      status: BatchLifecycleStatus.Active,
      statusReason: null,
      firstReceivedAt: REC_TIME,
      version: 1,
      updatedAt: REC_TIME,
      updatedBy: 'actor-wh' as ActorId,
    },
    createdAt: REC_TIME,
    createdBy: 'actor-wh' as ActorId,
  };
}

function buildFullUpstream() {
  const snapRes = validateAndNormalizeCostEvidenceSnapshot(
    {
      schemaVersion: COST_EVIDENCE_SCHEMA_VERSION,
      snapshotId: 'csnap-bct-001',
      tenantId: TENANT_A,
      currency: SUPPORTED_COST_CURRENCY,
      warehouseId: WH_1,
      capturedAt: REC_TIME,
      supplierInvoices: [
        {
          invoiceRefId: 'inv-1',
          supplierId: 'sup-1',
          invoiceNumber: 'INV-BCT-1',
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
  const costEvidenceSnapshot = snapRes.snapshot as NormalizedCostEvidenceSnapshot;

  const allocRes = allocateLandedCosts(
    {
      schemaVersion: LANDED_COST_ALLOCATION_SCHEMA_VERSION,
      evidenceSnapshot: costEvidenceSnapshot,
      policy: {
        policyId: 'pol-lca-bct',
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

  const clhRes = evaluateCostLayerHistorySnapshot(
    {
      schemaVersion: COST_LAYER_HISTORY_SCHEMA_VERSION,
      historySnapshotId: 'clh-bct-001',
      layers: [
        {
          layerId: 'lyr-001',
          layerVersion: 1,
          originKind: CostLayerOriginKind.PurchaseReceipt,
          tenantId: TENANT_A,
          productId: 'prod-oil',
          baseUnitId: 'unit-carton',
          batchId: 'BATCH-OIL-01',
          warehouseId: WH_1,
          sourceSnapshotId: 'csnap-bct-001',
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
              category: 'source_purchase',
              amountPaisaInteger: '100000',
              currency: 'PKR',
              sourceRefId: 'src-line-1',
            },
            {
              componentRefId: 'frt-1',
              category: 'freight_handling',
              amountPaisaInteger: '2500',
              currency: 'PKR',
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
        },
      ],
      historyEvents: [
        {
          eventId: 'cev-1',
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
          sourceRefId: 'src-cev-1',
          condition: EvidenceCondition.Verified,
          reversalOfEventId: null,
          supersedingLayerId: null,
        },
        {
          eventId: 'cev-2',
          layerId: 'lyr-001',
          eventSequence: 2,
          eventKind: CostLayerHistoryEventKind.ConsumptionRecorded,
          previousEventId: 'cev-1',
          tenantId: TENANT_A,
          productId: 'prod-oil',
          baseUnitId: 'unit-carton',
          batchId: 'BATCH-OIL-01',
          warehouseId: WH_1,
          currency: 'PKR',
          quantityDeltaScaled: '-25000',
          costDeltaPaisaInteger: '0',
          effectiveAt: EFF_TIME,
          recordedAt: REC_TIME,
          sourceRefId: 'src-cev-2',
          condition: EvidenceCondition.Verified,
          reversalOfEventId: null,
          supersedingLayerId: null,
        },
      ],
      costEvidenceSnapshot,
      landedCostAllocation: allocRes.allocation,
      referenceTime: REF_TIME,
    },
    { trustedTenantContext: TRUSTED_A, warehouseAccessGrant: GRANT_WH1 },
  );
  assert.equal(clhRes.ok, true);
  assert.ok(clhRes.snapshot);

  return {
    costEvidenceSnapshot,
    costEvidenceQuality: snapRes.quality,
    landedCostAllocation: allocRes.allocation,
    costLayerHistory: clhRes.snapshot,
  };
}

function makeTrace(overrides: Record<string, unknown> = {}) {
  return {
    traceId: 'trc-001',
    traceVersion: 1,
    provenanceOrigin: BatchTraceProvenanceOrigin.PurchaseReceiptLinked,
    tenantId: TENANT_A,
    productId: 'prod-oil',
    baseUnitId: 'unit-carton',
    batchId: 'BATCH-OIL-01',
    batchNumber: 'LOT-OIL-2026-01',
    supplierBatchRef: 'SUP-LOT-99',
    warehouseId: WH_1,
    warehouseAttribution: { tenantId: TENANT_A, warehouseId: WH_1 },
    supplierId: 'sup-1',
    sourceSnapshotId: 'csnap-bct-001',
    sourceInvoiceRefId: 'inv-1',
    sourcePurchaseLineId: 'line-1',
    costLayerIds: ['lyr-001'],
    costHistoryEventIds: ['cev-1', 'cev-2'],
    inventoryTransactionId: 'itx-1',
    stockMovementId: 'smv-1',
    reservationId: 'res-1',
    transferId: null,
    dispatchManifestId: null,
    currency: 'PKR',
    attributedQuantityScaled: '100000',
    consumedOrAdjustedQuantityScaled: '25000',
    remainingAttributedQuantityScaled: '75000',
    sourceExtendedCostPaisaInteger: '100000',
    allocatedLandedCostPaisaInteger: '2500',
    totalAttributedCostBasisPaisaInteger: '102500',
    sourceUnitCostRateRaw: '12.3456789',
    componentRefs: [
      {
        componentRefId: 'cref-src-1',
        category: 'source_purchase' as const,
        amountPaisaInteger: '100000',
        currency: 'PKR',
        sourceRefId: 'src-line-1',
        sourceComponentId: null,
      },
      {
        componentRefId: 'cref-frt-1',
        category: 'freight_handling' as const,
        amountPaisaInteger: '2500',
        currency: 'PKR',
        sourceRefId: 'src-frt-1',
        sourceComponentId: 'frt-1',
      },
    ],
    physicalFefoRef: {
      fefoRank: 1,
      expiryClassificationRef: 'fresh',
      usedAsCostBasis: false,
    },
    effectiveAt: EFF_TIME,
    recordedAt: REC_TIME,
    sourceRefId: 'src-trc-1',
    condition: EvidenceCondition.Verified,
    supersedesTraceId: null,
    supersededByTraceId: null,
    reversedByEventId: null,
    correctionReasonCode: null,
    ...overrides,
  };
}

function makeAdjustment(overrides: Record<string, unknown> = {}) {
  return {
    adjustmentId: 'adj-dmg-1',
    traceId: 'trc-001',
    adjustmentKind: BatchAdjustmentEvidenceKind.DamageLoss,
    tenantId: TENANT_A,
    productId: 'prod-oil',
    baseUnitId: 'unit-carton',
    batchId: 'BATCH-OIL-01',
    warehouseId: WH_1,
    inventoryReferenceType: InventoryReferenceType.Count,
    dispositionBucket: 'confirmed_loss',
    originalReceiptOrInvoiceRefId: 'inv-1',
    inventoryTransactionId: 'itx-dmg-1',
    stockMovementId: 'smv-dmg-1',
    quantityScaled: '5000',
    currency: 'PKR',
    declaredCostBasisPaisaInteger: null,
    effectiveAt: EFF_TIME,
    recordedAt: REC_TIME,
    sourceRefId: 'src-adj-dmg-1',
    condition: EvidenceCondition.Verified,
    ...overrides,
  };
}

function makeEvent(overrides: Record<string, unknown> = {}) {
  return {
    eventId: 'bev-1',
    traceId: 'trc-001',
    eventSequence: 1,
    eventKind: BatchTraceEventKind.BatchCostLinked,
    previousEventId: null,
    tenantId: TENANT_A,
    productId: 'prod-oil',
    baseUnitId: 'unit-carton',
    batchId: 'BATCH-OIL-01',
    warehouseId: WH_1,
    currency: 'PKR',
    quantityDeltaScaled: '100000',
    costDeltaPaisaInteger: '102500',
    linkedCostLayerId: 'lyr-001',
    linkedCostHistoryEventId: 'cev-1',
    linkedAdjustmentId: null,
    reversalOfEventId: null,
    supersedingTraceId: null,
    effectiveAt: EFF_TIME,
    recordedAt: REC_TIME,
    sourceRefId: 'src-bev-1',
    condition: EvidenceCondition.Verified,
    ...overrides,
  };
}

test('1. Valid end-to-end chained P3.9.2->P3.9.3->P3.9.5->P3.9.6 batch traceability, unrounded rate, non-claims, freeze & JSON safety', () => {
  const upstream = buildFullUpstream();
  const res = evaluateBatchCostTraceability(
    {
      schemaVersion: BATCH_COST_TRACEABILITY_SCHEMA_VERSION,
      traceabilitySnapshotId: 'bct-snap-001',
      batchRecords: [makeBatchRecord()],
      batchTraces: [makeTrace()],
      adjustmentEvidence: [
        makeAdjustment(),
        makeAdjustment({
          adjustmentId: 'adj-ret-1',
          adjustmentKind: BatchAdjustmentEvidenceKind.ReturnFromCustomer,
          inventoryReferenceType: InventoryReferenceType.Return,
          dispositionBucket: 'returned_verified_origin',
          originalReceiptOrInvoiceRefId: 'inv-1',
          quantityScaled: '2000',
          declaredCostBasisPaisaInteger: '2050',
        }),
      ],
      traceabilityEvents: [
        makeEvent(),
        makeEvent({
          eventId: 'bev-2',
          eventSequence: 2,
          eventKind: BatchTraceEventKind.DamageEvidenceLinked,
          previousEventId: 'bev-1',
          quantityDeltaScaled: '-25000',
          costDeltaPaisaInteger: '0',
          linkedCostHistoryEventId: 'cev-2',
          linkedAdjustmentId: 'adj-dmg-1',
        }),
      ],
      batchQuantityComparisons: [
        {
          comparisonId: 'cmp-bct-1',
          tenantId: TENANT_A,
          productId: 'prod-oil',
          baseUnitId: 'unit-carton',
          batchId: 'BATCH-OIL-01',
          warehouseId: WH_1,
          physicalBatchOnHandScaled: '75000',
          sourceRefId: 'src-phys-1',
          asOfUtc: REC_TIME,
        },
      ],
      ...upstream,
      referenceTime: REF_TIME,
      maxAgeMs: 10_800_000,
    },
    { trustedTenantContext: TRUSTED_A, warehouseAccessGrant: GRANT_WH1 },
  );

  assert.equal(res.ok, true);
  assert.ok(res.traceability);
  assert.equal(Object.isFrozen(res), true);
  assert.equal(Object.isFrozen(res.traceability), true);
  assert.equal(res.traceability.traces[0].traceStatus, BatchTraceStatus.VerifiedComplete);
  assert.equal(res.traceability.traces[0].sourceUnitCostRate?.canonicalDecimal, '12.3456789');
  assert.equal(res.traceability.traces[0].sourceUnitCostRate?.precisionStatus, 'EXACT_RAW_UNROUNDED_SCALE_UNRESOLVED');
  assert.equal(res.traceability.traces[0].componentRefs[0].verifiedAgainstAllocation, true);
  assert.equal(res.traceability.traces[0].physicalFefoRef?.usedAsCostBasis, false);
  assert.equal(res.traceability.traces[0].isAuthoritativeBatchRecord, false);
  assert.equal(res.traceability.traces[0].isAuthoritativeStockBalance, false);
  assert.equal(res.traceability.adjustmentEvidence[0].isPostedFinancialAdjustment, false);
  assert.equal(res.traceability.reconciliation.totalActiveAttributedCostBasis.paisaInteger, '102500');
  assert.equal(res.traceability.reconciliation.totalActiveRemainingQuantityScaled, '75000');
  assert.equal(res.traceability.reconciliation.inventoryValuationComputed, false);
  assert.equal(res.traceability.reconciliation.cogsComputed, false);
  assert.equal(res.traceability.reconciliation.grossMarginComputed, false);
  assert.equal(res.traceability.batchQuantityReconciliations[0].reconcilesExactly, true);
  assert.equal(res.traceability.batchQuantityReconciliations[0].isAuthoritativeStockBalance, false);
  assert.equal(res.nonClaims.isPersistentTraceStore, false);
  assert.equal(res.nonClaims.isCostInferredFromCurrentStock, false);
  assert.equal(res.nonClaims.isCostInferredFromFefoOrder, false);
  assert.equal(res.nonClaims.physicalFefoEqualsFinancialCosting, false);
  assert.equal(res.nonClaims.canMutateCostLayers, false);
  assert.equal(res.nonClaims.canMutateLedger, false);
  assert.equal(res.nonClaims.aiAuthorityLevel, AiAuthorityLevel.AdvisoryOnly);
  assert.ok(res.findings.some((f) => f.code === BatchTraceFindingCode.FefoSeparationNotice));

  const jsonRoundtrip = serializeBatchCostTraceabilityForJson(res.traceability) as {
    reconciliation: { totalActiveAttributedCostBasis: { paisaInteger: string } };
  };
  assert.equal(jsonRoundtrip.reconciliation.totalActiveAttributedCostBasis.paisaInteger, '102500');
});

test('2. Batch/product/unit/supplier mismatch, unverified batch & duplicate/conflicting batch references', () => {
  const upstream = buildFullUpstream();

  const badIdentity = evaluateBatchCostTraceability(
    {
      schemaVersion: BATCH_COST_TRACEABILITY_SCHEMA_VERSION,
      traceabilitySnapshotId: 'bct-bad-id',
      batchRecords: [makeBatchRecord(), makeBatchRecord()],
      batchTraces: [
        makeTrace({ traceId: 'trc-dup' }),
        makeTrace({ traceId: 'trc-dup' }),
        makeTrace({ traceId: 'trc-unverified', batchId: 'BATCH-MISSING' }),
        makeTrace({ traceId: 'trc-bad-prod', productId: 'prod-other' }),
        makeTrace({ traceId: 'trc-bad-unit', baseUnitId: 'unit-box' }),
        makeTrace({ traceId: 'trc-bad-sup', supplierId: 'sup-other' }),
      ],
      ...upstream,
      referenceTime: REF_TIME,
    },
    { trustedTenantContext: TRUSTED_A, warehouseAccessGrant: GRANT_WH1 },
  );
  assert.equal(badIdentity.ok, false);
  const codes = new Set(badIdentity.findings.map((f) => f.code));
  assert.ok(codes.has(BatchTraceFindingCode.DuplicateBatchRecord));
  assert.ok(codes.has(BatchTraceFindingCode.DuplicateTraceId));
  assert.ok(codes.has(BatchTraceFindingCode.UnverifiedBatchReference));
  assert.ok(codes.has(BatchTraceFindingCode.BatchProductMismatch));
  assert.ok(codes.has(BatchTraceFindingCode.BatchUnitMismatch));
  assert.ok(codes.has(BatchTraceFindingCode.BatchSupplierMismatch));

  const conflict = evaluateBatchCostTraceability(
    {
      schemaVersion: BATCH_COST_TRACEABILITY_SCHEMA_VERSION,
      traceabilitySnapshotId: 'bct-conflict',
      batchRecords: [makeBatchRecord()],
      batchTraces: [
        makeTrace({ traceId: 'trc-a' }),
        makeTrace({ traceId: 'trc-b' }),
      ],
      ...upstream,
      referenceTime: REF_TIME,
    },
    { trustedTenantContext: TRUSTED_A, warehouseAccessGrant: GRANT_WH1 },
  );
  assert.equal(conflict.ok, false);
  assert.ok(conflict.findings.some((f) => f.code === BatchTraceFindingCode.ConflictingBatchReference));
});

test('3. Supplier/purchase/cost-layer/history/landed-cost linkage integrity & FEFO/current-stock cost inference rejection', () => {
  const upstream = buildFullUpstream();
  const res = evaluateBatchCostTraceability(
    {
      schemaVersion: BATCH_COST_TRACEABILITY_SCHEMA_VERSION,
      traceabilitySnapshotId: 'bct-links',
      batchRecords: [makeBatchRecord()],
      batchTraces: [
        makeTrace({
          traceId: 'trc-missing-sup',
          supplierId: null,
          sourceInvoiceRefId: null,
          sourcePurchaseLineId: null,
        }),
        makeTrace({
          traceId: 'trc-broken-links',
          sourcePurchaseLineId: 'line-missing',
          sourceInvoiceRefId: 'inv-missing',
          costLayerIds: ['lyr-missing'],
          costHistoryEventIds: ['cev-missing'],
          componentRefs: [
            {
              componentRefId: 'cref-s',
              category: 'source_purchase',
              amountPaisaInteger: '100000',
              currency: 'PKR',
              sourceRefId: 'src-line-1',
              sourceComponentId: null,
            },
            {
              componentRefId: 'cref-f',
              category: 'freight_handling',
              amountPaisaInteger: '2500',
              currency: 'PKR',
              sourceRefId: 'src-frt-1',
              sourceComponentId: 'frt-missing',
            },
          ],
        }),
        makeTrace({
          traceId: 'trc-infer-stock',
          provenanceOrigin: 'INFERRED_FROM_CURRENT_STOCK',
        }),
        makeTrace({
          traceId: 'trc-fefo-conflate',
          physicalFefoRef: {
            fefoRank: 1,
            expiryClassificationRef: 'near_expiry',
            usedAsCostBasis: true,
          },
        }),
      ],
      ...upstream,
      referenceTime: REF_TIME,
    },
    { trustedTenantContext: TRUSTED_A, warehouseAccessGrant: GRANT_WH1 },
  );

  assert.equal(res.ok, false);
  const codes = new Set(res.findings.map((f) => f.code));
  assert.ok(codes.has(BatchTraceFindingCode.MissingSupplierProvenance));
  assert.ok(codes.has(BatchTraceFindingCode.BrokenPurchaseLinkage));
  assert.ok(codes.has(BatchTraceFindingCode.BrokenCostLayerLinkage));
  assert.ok(codes.has(BatchTraceFindingCode.BrokenHistoryLinkage));
  assert.ok(codes.has(BatchTraceFindingCode.BrokenLandedCostLinkage));
  assert.ok(codes.has(BatchTraceFindingCode.CostInferenceForbidden));
  assert.ok(codes.has(BatchTraceFindingCode.FefoCostConflationForbidden));
});

test('4. Tenant & MW-GAP-10 warehouse isolation, cross-warehouse contamination & invalid attribution', () => {
  const upstream = buildFullUpstream();

  const untrusted = evaluateBatchCostTraceability(
    {
      schemaVersion: BATCH_COST_TRACEABILITY_SCHEMA_VERSION,
      traceabilitySnapshotId: 'bct-untrusted',
      batchRecords: [makeBatchRecord()],
      batchTraces: [makeTrace()],
      referenceTime: REF_TIME,
    },
    { trustedTenantContext: UNTRUSTED_A, warehouseAccessGrant: GRANT_WH1 },
  );
  assert.equal(untrusted.ok, false);
  assert.ok(untrusted.findings.some((f) => f.code === BatchTraceFindingCode.UntrustedTenantContext));

  const crossTenantAndWh = evaluateBatchCostTraceability(
    {
      schemaVersion: BATCH_COST_TRACEABILITY_SCHEMA_VERSION,
      traceabilitySnapshotId: 'bct-cross',
      batchRecords: [makeBatchRecord()],
      batchTraces: [
        makeTrace({ traceId: 'trc-xtenant', tenantId: TENANT_B }),
        makeTrace({
          traceId: 'trc-xwh',
          warehouseId: WH_2,
          warehouseAttribution: { tenantId: TENANT_A, warehouseId: WH_1 },
        }),
        makeTrace({
          traceId: 'trc-unauth-wh',
          warehouseId: WH_2,
          warehouseAttribution: { tenantId: TENANT_A, warehouseId: WH_2 },
        }),
      ],
      ...upstream,
      referenceTime: REF_TIME,
    },
    { trustedTenantContext: TRUSTED_A, warehouseAccessGrant: GRANT_WH1 },
  );
  assert.equal(crossTenantAndWh.ok, false);
  const codes = new Set(crossTenantAndWh.findings.map((f) => f.code));
  assert.ok(codes.has(BatchTraceFindingCode.CrossTenantContamination));
  assert.ok(codes.has(BatchTraceFindingCode.CrossWarehouseContamination));
  assert.ok(codes.has(BatchTraceFindingCode.UnauthorizedWarehouseAccess));
});

test('5. Exact BigInt quantity conservation, component reconciliation, overflow, return/damage provenance & physical variance warning', () => {
  const res = evaluateBatchCostTraceability(
    {
      schemaVersion: BATCH_COST_TRACEABILITY_SCHEMA_VERSION,
      traceabilitySnapshotId: 'bct-math-adj',
      batchRecords: [makeBatchRecord()],
      batchTraces: [
        makeTrace({
          traceId: 'trc-qty-bad',
          consumedOrAdjustedQuantityScaled: '30000',
          remainingAttributedQuantityScaled: '75000',
        }),
        makeTrace({
          traceId: 'trc-cost-bad',
          totalAttributedCostBasisPaisaInteger: '102501',
        }),
        makeTrace({
          traceId: 'trc-overflow',
          sourceExtendedCostPaisaInteger: (MAX_COST_PAISA + 1n).toString(),
          totalAttributedCostBasisPaisaInteger: (MAX_COST_PAISA + 2501n).toString(),
        }),
      ],
      adjustmentEvidence: [
        makeAdjustment({
          adjustmentId: 'adj-bad-ret',
          traceId: 'trc-qty-bad',
          adjustmentKind: BatchAdjustmentEvidenceKind.ReturnToSupplier,
          inventoryReferenceType: InventoryReferenceType.Return,
          dispositionBucket: 'rejected_pending_return',
          originalReceiptOrInvoiceRefId: null,
        }),
        makeAdjustment({
          adjustmentId: 'adj-bad-loss',
          traceId: 'trc-qty-bad',
          adjustmentKind: BatchAdjustmentEvidenceKind.DamageLoss,
          dispositionBucket: 'quarantined',
        }),
        makeAdjustment({
          adjustmentId: 'adj-xbatch',
          traceId: 'trc-qty-bad',
          batchId: 'BATCH-OTHER',
        }),
      ],
      referenceTime: REF_TIME,
    },
    { trustedTenantContext: TRUSTED_A, warehouseAccessGrant: GRANT_WH1 },
  );

  assert.equal(res.ok, false);
  const codes = new Set(res.findings.map((f) => f.code));
  assert.ok(codes.has(BatchTraceFindingCode.QuantityConservationFailure));
  assert.ok(codes.has(BatchTraceFindingCode.CostReconciliationFailure));
  assert.ok(codes.has(BatchTraceFindingCode.OverflowDetected));
  assert.ok(codes.has(BatchTraceFindingCode.MissingAdjustmentProvenance));
  assert.ok(codes.has(BatchTraceFindingCode.NonConfirmedLossDisposition));
  assert.ok(codes.has(BatchTraceFindingCode.CrossTraceContamination));

  const varRes = evaluateBatchCostTraceability(
    {
      schemaVersion: BATCH_COST_TRACEABILITY_SCHEMA_VERSION,
      traceabilitySnapshotId: 'bct-var',
      batchRecords: [makeBatchRecord()],
      batchTraces: [makeTrace()],
      batchQuantityComparisons: [
        {
          comparisonId: 'cmp-var',
          tenantId: TENANT_A,
          productId: 'prod-oil',
          baseUnitId: 'unit-carton',
          batchId: 'BATCH-OIL-01',
          warehouseId: WH_1,
          physicalBatchOnHandScaled: '70000',
          sourceRefId: 'src-phys-var',
          asOfUtc: REC_TIME,
        },
      ],
      referenceTime: REF_TIME,
    },
    { trustedTenantContext: TRUSTED_A, warehouseAccessGrant: GRANT_WH1 },
  );
  assert.equal(varRes.ok, true);
  assert.equal(varRes.traceability?.batchQuantityReconciliations[0].varianceScaled, '5000');
  assert.ok(varRes.findings.some((f) => f.code === BatchTraceFindingCode.PhysicalBatchQuantityVariance && f.severity === 'warning'));
});

test('6. Immutable event chains, reversal locality, supersession cycles, stale/future timestamps, determinism & object hardening', () => {
  // Valid symmetric supersession pair + reversed input order determinism check.
  const supA = makeTrace({
    traceId: 'trc-s1',
    supersededByTraceId: 'trc-s2',
    costLayerIds: ['lyr-s1'],
  });
  const supB = makeTrace({
    traceId: 'trc-s2',
    traceVersion: 2,
    provenanceOrigin: BatchTraceProvenanceOrigin.SupersedingCorrection,
    supersedesTraceId: 'trc-s1',
    costLayerIds: ['lyr-s2'],
    correctionReasonCode: 'SUPPLIER_RATE_REVISION',
  });
  const r1 = evaluateBatchCostTraceability(
    {
      schemaVersion: BATCH_COST_TRACEABILITY_SCHEMA_VERSION,
      traceabilitySnapshotId: 'bct-det',
      batchRecords: [makeBatchRecord()],
      batchTraces: [supA, supB],
      referenceTime: REF_TIME,
    },
    { trustedTenantContext: TRUSTED_A, warehouseAccessGrant: GRANT_WH1 },
  );
  const r2 = evaluateBatchCostTraceability(
    {
      schemaVersion: BATCH_COST_TRACEABILITY_SCHEMA_VERSION,
      traceabilitySnapshotId: 'bct-det',
      batchRecords: [makeBatchRecord()],
      batchTraces: [supB, supA],
      referenceTime: REF_TIME,
    },
    { trustedTenantContext: TRUSTED_A, warehouseAccessGrant: GRANT_WH1 },
  );
  assert.equal(r1.ok, true);
  assert.equal(r2.ok, true);
  assert.equal(JSON.stringify(r1), JSON.stringify(r2));

  // Broken event chain, duplicate event/seq, orphan, self/double reversal, supersession cycle & stale/future timestamps.
  const badChain = evaluateBatchCostTraceability(
    {
      schemaVersion: BATCH_COST_TRACEABILITY_SCHEMA_VERSION,
      traceabilitySnapshotId: 'bct-chain-bad',
      batchRecords: [makeBatchRecord()],
      batchTraces: [
        makeTrace({
          traceId: 'trc-1',
          effectiveAt: STALE_TIME,
          recordedAt: FUTURE_TIME,
          supersedesTraceId: 'trc-1',
          supersededByTraceId: 'trc-1',
        }),
      ],
      traceabilityEvents: [
        makeEvent({ eventId: 'ev-1', traceId: 'trc-1', eventSequence: 1 }),
        makeEvent({ eventId: 'ev-1', traceId: 'trc-1', eventSequence: 2 }),
        makeEvent({ eventId: 'ev-orphan', traceId: 'trc-none', eventSequence: 1 }),
        makeEvent({
          eventId: 'ev-seq-dup',
          traceId: 'trc-1',
          eventSequence: 1,
          previousEventId: 'ev-1',
          quantityDeltaScaled: '-200000',
        }),
        makeEvent({
          eventId: 'ev-rev-self',
          traceId: 'trc-1',
          eventSequence: 2,
          eventKind: BatchTraceEventKind.TraceReversed,
          previousEventId: 'ev-wrong',
          reversalOfEventId: 'ev-rev-self',
          quantityDeltaScaled: '0',
        }),
        makeEvent({
          eventId: 'ev-rev-1',
          traceId: 'trc-1',
          eventSequence: 3,
          eventKind: BatchTraceEventKind.TraceReversed,
          previousEventId: 'ev-rev-self',
          reversalOfEventId: 'ev-1',
          quantityDeltaScaled: '0',
        }),
        makeEvent({
          eventId: 'ev-rev-2',
          traceId: 'trc-1',
          eventSequence: 4,
          eventKind: BatchTraceEventKind.TraceReversed,
          previousEventId: 'ev-rev-1',
          reversalOfEventId: 'ev-1',
          quantityDeltaScaled: '0',
        }),
      ],
      referenceTime: REF_TIME,
      maxAgeMs: 3600_000,
    },
    { trustedTenantContext: TRUSTED_A, warehouseAccessGrant: GRANT_WH1 },
  );
  assert.equal(badChain.ok, false);
  const codes = new Set(badChain.findings.map((f) => f.code));
  assert.ok(codes.has(BatchTraceFindingCode.StaleOrUnverifiedEvidence));
  assert.ok(codes.has(BatchTraceFindingCode.InvalidTimestamp));
  assert.ok(codes.has(BatchTraceFindingCode.SupersessionCycleDetected));
  assert.ok(codes.has(BatchTraceFindingCode.DuplicateTraceEvent));
  assert.ok(codes.has(BatchTraceFindingCode.OrphanTraceEvent));
  assert.ok(codes.has(BatchTraceFindingCode.DuplicateEventSequence));
  assert.ok(codes.has(BatchTraceFindingCode.BrokenTraceEventChain));
  assert.ok(codes.has(BatchTraceFindingCode.InvalidReversalReference));
  assert.ok(codes.has(BatchTraceFindingCode.DuplicateReversalForbidden));
  assert.ok(codes.has(BatchTraceFindingCode.EventQuantityReplayMismatch));

  // Prototype pollution, circular reference & oversized collection guards.
  const polluted = JSON.parse('{"__proto__":{"x":1}}') as Record<string, unknown>;
  const pollRes = evaluateBatchCostTraceability(
    polluted as unknown as Parameters<typeof evaluateBatchCostTraceability>[0],
    { trustedTenantContext: TRUSTED_A, warehouseAccessGrant: GRANT_WH1 },
  );
  assert.equal(pollRes.ok, false);
  assert.ok(pollRes.findings.some((f) => f.code === BatchTraceFindingCode.PrototypePollutionKey));

  const circ: Record<string, unknown> = { schemaVersion: BATCH_COST_TRACEABILITY_SCHEMA_VERSION };
  circ.self = circ;
  const circRes = evaluateBatchCostTraceability(
    circ as unknown as Parameters<typeof evaluateBatchCostTraceability>[0],
    { trustedTenantContext: TRUSTED_A, warehouseAccessGrant: GRANT_WH1 },
  );
  assert.equal(circRes.ok, false);
  assert.ok(circRes.findings.some((f) => f.code === BatchTraceFindingCode.UnsafeObjectStructure));

  const oversized = Array.from({ length: 205 }, (_, i) => makeTrace({ traceId: `trc-${i}` }));
  const overRes = evaluateBatchCostTraceability(
    {
      schemaVersion: BATCH_COST_TRACEABILITY_SCHEMA_VERSION,
      traceabilitySnapshotId: 'bct-oversized',
      batchRecords: [makeBatchRecord()],
      batchTraces: oversized,
      referenceTime: REF_TIME,
    },
    { trustedTenantContext: TRUSTED_A, warehouseAccessGrant: GRANT_WH1 },
  );
  assert.equal(overRes.ok, false);
  assert.ok(overRes.findings.some((f) => f.code === BatchTraceFindingCode.CollectionLimitExceeded));
});
