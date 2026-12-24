/**
 * P3.9.7 — Adversarial & End-to-End Chained Verification Test Suite for
 * `src/shared/transferVanCostContinuity.ts`.
 *
 * Chains real P3.9.2 -> P3.9.3 -> P3.9.5 -> P3.9.6 snapshots directly into
 * P3.9.7 transfer, van-load, in-transit custody, receiving, and discrepancy
 * cost-continuity validation with zero mocks.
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
import { CustodyStage } from '../src/shared/custodyContracts.ts';
import { EvidenceCondition } from '../src/shared/planningContracts.ts';
import type { WarehouseAccessGrant } from '../src/shared/securityTenantIsolationContracts.ts';
import { TransferLifecycleStatus } from '../src/shared/transferContracts.ts';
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
  BatchTraceProvenanceOrigin,
  evaluateBatchCostTraceability,
} from '../src/shared/batchCostTraceability.ts';
import {
  ContinuityDiscrepancyKind,
  ContinuityFindingCode,
  CostContinuityMovementKind,
  TRANSFER_VAN_COST_CONTINUITY_SCHEMA_VERSION,
  evaluateTransferVanCostContinuity,
  serializeTransferVanCostContinuityForJson,
} from '../src/shared/transferVanCostContinuity.ts';

const TENANT_A = 'tenant-tvcc-alpha' as TenantId;
const TENANT_B = 'tenant-tvcc-beta' as TenantId;
const WH_1 = asWarehouseId('wh-tvcc-origin');
const WH_2 = asWarehouseId('wh-tvcc-dest');
const WH_3 = asWarehouseId('wh-tvcc-unauth');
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

const GRANT_WH12: WarehouseAccessGrant = {
  status: 'explicit_allowlist',
  tenantId: TENANT_A,
  source: 'server_verified_allowlist',
  allowedWarehouseIds: [WH_1, WH_2],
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

function makeBatchRecord(id: string, batchNumber: string): ProductBatchRecord {
  return {
    identity: {
      id: asBatchId(id),
      tenantId: TENANT_A,
      productId: 'prod-oil' as ProductId,
      baseUnitId: 'unit-carton' as UnitId,
      batchNumber,
      normalizedBatchNumber: batchNumber.toUpperCase(),
      supplierBatchRef: 'SUP-LOT-99',
      supplierId: 'sup-1' as SupplierId,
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

function buildChainedUpstream() {
  const snapRes = validateAndNormalizeCostEvidenceSnapshot(
    {
      schemaVersion: COST_EVIDENCE_SCHEMA_VERSION,
      snapshotId: 'csnap-tvcc-001',
      tenantId: TENANT_A,
      currency: SUPPORTED_COST_CURRENCY,
      warehouseId: WH_1,
      capturedAt: REC_TIME,
      supplierInvoices: [
        {
          invoiceRefId: 'inv-1',
          supplierId: 'sup-1',
          invoiceNumber: 'INV-TVCC-1',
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
      warehouseAccessGrant: GRANT_WH12,
      referenceTime: REF_TIME,
      maxAgeMs: 10_800_000,
    },
  );
  assert.equal(snapRes.ok, true);
  const costEvidenceSnapshot = snapRes.snapshot as NormalizedCostEvidenceSnapshot;

  const allocRes = allocateLandedCosts(
    {
      schemaVersion: LANDED_COST_ALLOCATION_SCHEMA_VERSION,
      evidenceSnapshot: costEvidenceSnapshot,
      policy: {
        policyId: 'pol-lca-tvcc',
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
    { trustedTenantContext: TRUSTED_A, warehouseAccessGrant: GRANT_WH12 },
  );
  assert.equal(allocRes.ok, true);
  assert.ok(allocRes.allocation);

  const clhRes = evaluateCostLayerHistorySnapshot(
    {
      schemaVersion: COST_LAYER_HISTORY_SCHEMA_VERSION,
      historySnapshotId: 'clh-tvcc-001',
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
          sourceSnapshotId: 'csnap-tvcc-001',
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
          remainingQuantityScaled: '100000',
          sourceExtendedCostPaisaInteger: '100000',
          allocatedLandedCostPaisaInteger: '2500',
          totalLayerCostBasisPaisaInteger: '102500',
          sourceUnitCostRateRaw: '12.3456789',
          effectiveAt: EFF_TIME,
          recordedAt: REC_TIME,
          sourceRefId: 'src-lyr-1',
          condition: EvidenceCondition.Verified,
          status: CostLayerLifecycleStatus.Open,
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
      ],
      costEvidenceSnapshot,
      landedCostAllocation: allocRes.allocation,
      referenceTime: REF_TIME,
    },
    { trustedTenantContext: TRUSTED_A, warehouseAccessGrant: GRANT_WH12 },
  );
  assert.equal(clhRes.ok, true);
  assert.ok(clhRes.snapshot);

  const bctRes = evaluateBatchCostTraceability(
    {
      schemaVersion: BATCH_COST_TRACEABILITY_SCHEMA_VERSION,
      traceabilitySnapshotId: 'bct-tvcc-001',
      batchRecords: [makeBatchRecord('BATCH-OIL-01', 'LOT-OIL-01')],
      batchTraces: [
        {
          traceId: 'trc-001',
          traceVersion: 1,
          provenanceOrigin: BatchTraceProvenanceOrigin.PurchaseReceiptLinked,
          tenantId: TENANT_A,
          productId: 'prod-oil',
          baseUnitId: 'unit-carton',
          batchId: 'BATCH-OIL-01',
          batchNumber: 'LOT-OIL-01',
          supplierBatchRef: 'SUP-LOT-99',
          warehouseId: WH_1,
          warehouseAttribution: { tenantId: TENANT_A, warehouseId: WH_1 },
          supplierId: 'sup-1',
          sourceSnapshotId: 'csnap-tvcc-001',
          sourceInvoiceRefId: 'inv-1',
          sourcePurchaseLineId: 'line-1',
          costLayerIds: ['lyr-001'],
          costHistoryEventIds: ['cev-1'],
          inventoryTransactionId: 'itx-1',
          stockMovementId: 'smv-1',
          reservationId: null,
          transferId: null,
          dispatchManifestId: null,
          currency: 'PKR',
          attributedQuantityScaled: '100000',
          consumedOrAdjustedQuantityScaled: '0',
          remainingAttributedQuantityScaled: '100000',
          sourceExtendedCostPaisaInteger: '100000',
          allocatedLandedCostPaisaInteger: '2500',
          totalAttributedCostBasisPaisaInteger: '102500',
          sourceUnitCostRateRaw: '12.3456789',
          effectiveAt: EFF_TIME,
          recordedAt: REC_TIME,
          sourceRefId: 'src-trc-1',
          condition: EvidenceCondition.Verified,
          supersedesTraceId: null,
          supersededByTraceId: null,
          reversedByEventId: null,
          correctionReasonCode: null,
        },
      ],
      costEvidenceSnapshot,
      landedCostAllocation: allocRes.allocation,
      costLayerHistory: clhRes.snapshot,
      referenceTime: REF_TIME,
      maxAgeMs: 10_800_000,
    },
    { trustedTenantContext: TRUSTED_A, warehouseAccessGrant: GRANT_WH12 },
  );
  assert.equal(bctRes.ok, true);
  assert.ok(bctRes.traceability);

  return { costLayerHistory: clhRes.snapshot, batchCostTraceability: bctRes.traceability };
}

function makeLine(overrides: Record<string, unknown> = {}) {
  return {
    transferLineId: 'tl-1',
    transferAllocationId: 'ta-1',
    productId: 'prod-oil',
    baseUnitId: 'unit-carton',
    batchId: 'BATCH-OIL-01',
    originWarehouseId: WH_1,
    sourceCostLayerId: 'lyr-001',
    sourceBatchTraceId: 'trc-001',
    sourceSupplierId: 'sup-1',
    sourceInvoiceRefId: 'inv-1',
    sourcePurchaseLineId: 'line-1',
    currency: 'PKR',
    dispatchedQuantityScaled: '100000',
    acceptedReceivedQuantityScaled: '60000',
    inTransitQuantityScaled: '40000',
    pendingInspectionQuantityScaled: '0',
    quarantinedQuantityScaled: '0',
    rejectedPendingReturnQuantityScaled: '0',
    returnedToOriginQuantityScaled: '0',
    damageOrConfirmedLossQuantityScaled: '0',
    shortageQuantityScaled: '0',
    excessQuantityScaled: '0',
    originalSourceExtendedCostPaisaInteger: '100000',
    originalAllocatedLandedCostPaisaInteger: '2500',
    originalTotalCostBasisPaisaInteger: '102500',
    originalUnitCostRateRaw: '12.3456789',
    destinationAttributedCostBasisPaisaInteger: '61500',
    inTransitRetainedCostBasisPaisaInteger: '41000',
    returnedToOriginCostBasisPaisaInteger: '0',
    unallocatedDiscrepancyCostBasisPaisaInteger: '0',
    componentRefs: [
      {
        componentRefId: 'cref-src-1',
        category: 'source_purchase' as const,
        amountPaisaInteger: '100000',
        currency: 'PKR',
        sourceRefId: 'src-line-1',
      },
      {
        componentRefId: 'cref-frt-1',
        category: 'freight_handling' as const,
        amountPaisaInteger: '2500',
        currency: 'PKR',
        sourceRefId: 'src-frt-1',
      },
    ],
    inventoryTransactionId: 'itx-trf-1',
    stockMovementId: 'smv-trf-1',
    sourceRefId: 'src-tl-1',
    condition: EvidenceCondition.Verified,
    ...overrides,
  };
}

function makeRecord(overrides: Record<string, unknown> = {}) {
  return {
    continuityId: 'cnt-001',
    continuityVersion: 1,
    transferId: 'trf-001',
    movementKind: CostContinuityMovementKind.WarehouseToWarehouse,
    transferStatus: TransferLifecycleStatus.PartiallyReceived,
    tenantId: TENANT_A,
    sourceWarehouseAttribution: { tenantId: TENANT_A, warehouseId: WH_1 },
    destinationWarehouseAttribution: { tenantId: TENANT_A, warehouseId: WH_2 },
    originalOriginWarehouseId: WH_1,
    manifestId: 'man-001',
    receiptId: 'rcp-001',
    vanLoadPlanId: null,
    vehicleRefId: null,
    transitRefId: 'trn-001',
    custodyChainId: 'chn-001',
    originalReceiptOrTransferRefId: null,
    lines: [makeLine()],
    custodySteps: [
      {
        custodyRecordId: 'cst-1',
        custodyChainId: 'chn-001',
        transferLineId: 'tl-1',
        custodySequence: 1,
        previousCustodyRecordId: null,
        stage: CustodyStage.StagedAtOrigin,
        tenantId: TENANT_A,
        manifestId: 'man-001',
        custodianRefId: 'cus-wh1',
        vehicleRefId: null,
        transitRefId: null,
        warehouseId: WH_1,
        quantityScaled: '100000',
        carriedCostBasisPaisaInteger: '102500',
        currency: 'PKR',
        occurredAt: EFF_TIME,
        recordedAt: REC_TIME,
        sourceRefId: 'src-cst-1',
        condition: EvidenceCondition.Verified,
      },
      {
        custodyRecordId: 'cst-2',
        custodyChainId: 'chn-001',
        transferLineId: 'tl-1',
        custodySequence: 2,
        previousCustodyRecordId: 'cst-1',
        stage: CustodyStage.InCarrierCustody,
        tenantId: TENANT_A,
        manifestId: 'man-001',
        custodianRefId: 'cus-driver-1',
        vehicleRefId: 'veh-van-1',
        transitRefId: 'trn-001',
        warehouseId: null,
        quantityScaled: '100000',
        carriedCostBasisPaisaInteger: '102500',
        currency: 'PKR',
        occurredAt: EFF_TIME,
        recordedAt: REC_TIME,
        sourceRefId: 'src-cst-2',
        condition: EvidenceCondition.Verified,
      },
      {
        custodyRecordId: 'cst-3',
        custodyChainId: 'chn-001',
        transferLineId: 'tl-1',
        custodySequence: 3,
        previousCustodyRecordId: 'cst-2',
        stage: CustodyStage.AtDestinationReceiving,
        tenantId: TENANT_A,
        manifestId: 'man-001',
        custodianRefId: 'cus-wh2',
        vehicleRefId: null,
        transitRefId: null,
        warehouseId: WH_2,
        quantityScaled: '60000',
        carriedCostBasisPaisaInteger: '102500',
        currency: 'PKR',
        occurredAt: REC_TIME,
        recordedAt: REC_TIME,
        sourceRefId: 'src-cst-3',
        condition: EvidenceCondition.Verified,
      },
    ],
    discrepancies: [],
    supersedesContinuityId: null,
    supersededByContinuityId: null,
    reversalOfContinuityId: null,
    correctionReasonCode: null,
    effectiveAt: EFF_TIME,
    recordedAt: REC_TIME,
    sourceRefId: 'src-cnt-1',
    condition: EvidenceCondition.Verified,
    ...overrides,
  };
}

test('1. Valid chained P3.9.2->P3.9.3->P3.9.5->P3.9.6->P3.9.7 partial multi-batch W2W transfer, custody chain, unrounded rate & non-claims', () => {
  const upstream = buildChainedUpstream();
  const res = evaluateTransferVanCostContinuity(
    {
      schemaVersion: TRANSFER_VAN_COST_CONTINUITY_SCHEMA_VERSION,
      continuitySnapshotId: 'tvcc-snap-001',
      records: [
        makeRecord({
          lines: [
            makeLine(),
            makeLine({
              transferLineId: 'tl-2',
              batchId: 'BATCH-OIL-02',
              sourceCostLayerId: null,
              sourceBatchTraceId: null,
              dispatchedQuantityScaled: '20000',
              acceptedReceivedQuantityScaled: '20000',
              inTransitQuantityScaled: '0',
              originalSourceExtendedCostPaisaInteger: '30000',
              originalAllocatedLandedCostPaisaInteger: '0',
              originalTotalCostBasisPaisaInteger: '30000',
              destinationAttributedCostBasisPaisaInteger: '30000',
              inTransitRetainedCostBasisPaisaInteger: '0',
              componentRefs: [
                {
                  componentRefId: 'cref-src-2',
                  category: 'source_purchase',
                  amountPaisaInteger: '30000',
                  currency: 'PKR',
                  sourceRefId: 'src-line-2',
                },
              ],
            }),
          ],
        }),
      ],
      ...upstream,
      referenceTime: REF_TIME,
      maxAgeMs: 10_800_000,
    },
    { trustedTenantContext: TRUSTED_A, warehouseAccessGrant: GRANT_WH12 },
  );

  assert.equal(res.ok, true);
  assert.ok(res.continuity);
  assert.equal(Object.isFrozen(res), true);
  assert.equal(res.continuity.records[0].lines[0].verifiedAgainstCostLayer, true);
  assert.equal(res.continuity.records[0].lines[0].verifiedAgainstBatchTrace, true);
  assert.equal(res.continuity.records[0].lines[0].originalUnitCostRate?.canonicalDecimal, '12.3456789');
  assert.equal(res.continuity.records[0].lines[0].lossValuationComputed, false);
  assert.equal(res.continuity.records[0].lines[0].writeOffPosted, false);
  assert.equal(res.continuity.reconciliation.totalActiveOriginalCostBasis.paisaInteger, '132500');
  assert.equal(res.continuity.reconciliation.totalActiveDestinationCostBasis.paisaInteger, '91500');
  assert.equal(res.continuity.reconciliation.totalActiveInTransitCostBasis.paisaInteger, '41000');
  assert.equal(res.continuity.reconciliation.allLinesReconcileQuantity, true);
  assert.equal(res.continuity.reconciliation.allLinesReconcileCost, true);
  assert.equal(res.continuity.reconciliation.allCustodyChainsValid, true);
  assert.equal(res.continuity.reconciliation.inventoryValuationComputed, false);
  assert.equal(res.continuity.reconciliation.lossValuationInferred, false);
  assert.equal(res.nonClaims.isLossValuationInferred, false);
  assert.equal(res.nonClaims.isRoundingOrResidualPolicyInvented, false);
  assert.equal(res.nonClaims.canCreateTransfer, false);
  assert.equal(res.nonClaims.canMutateCustody, false);
  assert.equal(res.nonClaims.aiAuthorityLevel, AiAuthorityLevel.AdvisoryOnly);

  const json = serializeTransferVanCostContinuityForJson(res.continuity) as {
    reconciliation: { totalActiveOriginalCostBasis: { paisaInteger: string } };
  };
  assert.equal(json.reconciliation.totalActiveOriginalCostBasis.paisaInteger, '132500');
});

test('2. Warehouse-to-van, van-to-warehouse, in-transit custody handover, return-to-origin & route identity validation', () => {
  const validScenarios = evaluateTransferVanCostContinuity(
    {
      schemaVersion: TRANSFER_VAN_COST_CONTINUITY_SCHEMA_VERSION,
      continuitySnapshotId: 'tvcc-scenarios',
      records: [
        makeRecord({
          continuityId: 'cnt-w2v',
          transferId: 'trf-w2v',
          movementKind: CostContinuityMovementKind.WarehouseToVan,
          destinationWarehouseAttribution: null,
          vanLoadPlanId: 'vlp-001',
          vehicleRefId: 'veh-van-7',
          custodySteps: [],
        }),
        makeRecord({
          continuityId: 'cnt-v2w',
          transferId: 'trf-v2w',
          movementKind: CostContinuityMovementKind.VanToWarehouse,
          sourceWarehouseAttribution: null,
          destinationWarehouseAttribution: { tenantId: TENANT_A, warehouseId: WH_1 },
          vehicleRefId: 'veh-van-7',
          custodySteps: [],
        }),
        makeRecord({
          continuityId: 'cnt-transit',
          transferId: 'trf-transit',
          movementKind: CostContinuityMovementKind.InTransitCustodyTransfer,
          sourceWarehouseAttribution: null,
          destinationWarehouseAttribution: null,
          transitRefId: 'trn-99',
          manifestId: 'man-99',
          custodyChainId: 'chn-99',
          custodySteps: [],
        }),
        makeRecord({
          continuityId: 'cnt-rto',
          transferId: 'trf-rto',
          movementKind: CostContinuityMovementKind.ReturnToOrigin,
          sourceWarehouseAttribution: { tenantId: TENANT_A, warehouseId: WH_2 },
          destinationWarehouseAttribution: { tenantId: TENANT_A, warehouseId: WH_1 },
          originalOriginWarehouseId: WH_1,
          originalReceiptOrTransferRefId: 'trf-001',
          custodySteps: [],
        }),
      ],
      referenceTime: REF_TIME,
    },
    { trustedTenantContext: TRUSTED_A, warehouseAccessGrant: GRANT_WH12 },
  );
  assert.equal(validScenarios.ok, true);
  assert.equal(validScenarios.continuity?.records.length, 4);

  const badRoutes = evaluateTransferVanCostContinuity(
    {
      schemaVersion: TRANSFER_VAN_COST_CONTINUITY_SCHEMA_VERSION,
      continuitySnapshotId: 'tvcc-bad-routes',
      records: [
        makeRecord({
          continuityId: 'cnt-same-wh',
          transferId: 'trf-same',
          destinationWarehouseAttribution: { tenantId: TENANT_A, warehouseId: WH_1 },
          custodySteps: [],
        }),
        makeRecord({
          continuityId: 'cnt-bad-w2v',
          transferId: 'trf-bad-w2v',
          movementKind: CostContinuityMovementKind.WarehouseToVan,
          vanLoadPlanId: null,
          vehicleRefId: null,
          custodySteps: [],
        }),
        makeRecord({
          continuityId: 'cnt-bad-rto',
          transferId: 'trf-bad-rto',
          movementKind: CostContinuityMovementKind.ReturnToOrigin,
          destinationWarehouseAttribution: { tenantId: TENANT_A, warehouseId: WH_2 },
          originalOriginWarehouseId: WH_1,
          originalReceiptOrTransferRefId: null,
          custodySteps: [],
        }),
      ],
      referenceTime: REF_TIME,
    },
    { trustedTenantContext: TRUSTED_A, warehouseAccessGrant: GRANT_WH12 },
  );
  assert.equal(badRoutes.ok, false);
  assert.equal(
    badRoutes.findings.filter((f) => f.code === ContinuityFindingCode.InvalidRouteIdentity).length,
    3,
  );
});

test('3. Shortage, excess (uncosted), damage & rejected quantities distinguish physical vs financial discrepancies', () => {
  const res = evaluateTransferVanCostContinuity(
    {
      schemaVersion: TRANSFER_VAN_COST_CONTINUITY_SCHEMA_VERSION,
      continuitySnapshotId: 'tvcc-disc',
      records: [
        makeRecord({
          lines: [
            makeLine({
              acceptedReceivedQuantityScaled: '70000',
              inTransitQuantityScaled: '0',
              damageOrConfirmedLossQuantityScaled: '10000',
              shortageQuantityScaled: '10000',
              rejectedPendingReturnQuantityScaled: '10000',
              excessQuantityScaled: '5000',
              destinationAttributedCostBasisPaisaInteger: '71750',
              inTransitRetainedCostBasisPaisaInteger: '0',
              returnedToOriginCostBasisPaisaInteger: '0',
              unallocatedDiscrepancyCostBasisPaisaInteger: '30750',
            }),
          ],
          custodySteps: [],
          discrepancies: [
            {
              discrepancyId: 'dsc-short',
              transferLineId: 'tl-1',
              kind: ContinuityDiscrepancyKind.Shortage,
              dispositionBucket: 'in_transit_unreceived',
              tenantId: TENANT_A,
              productId: 'prod-oil',
              baseUnitId: 'unit-carton',
              batchId: 'BATCH-OIL-01',
              quantityScaled: '10000',
              receiptId: 'rcp-001',
              occurredAt: REC_TIME,
              sourceRefId: 'src-dsc-1',
              condition: EvidenceCondition.Verified,
            },
            {
              discrepancyId: 'dsc-dmg',
              transferLineId: 'tl-1',
              kind: ContinuityDiscrepancyKind.DamagedStock,
              dispositionBucket: 'confirmed_loss',
              tenantId: TENANT_A,
              productId: 'prod-oil',
              baseUnitId: 'unit-carton',
              batchId: 'BATCH-OIL-01',
              quantityScaled: '10000',
              receiptId: 'rcp-001',
              occurredAt: REC_TIME,
              sourceRefId: 'src-dsc-2',
              condition: EvidenceCondition.Verified,
            },
          ],
        }),
      ],
      referenceTime: REF_TIME,
    },
    { trustedTenantContext: TRUSTED_A, warehouseAccessGrant: GRANT_WH12 },
  );
  assert.equal(res.ok, true);
  assert.equal(res.continuity?.reconciliation.physicalDiscrepancyLineCount, 1);
  assert.equal(res.continuity?.reconciliation.financialCostDiscrepancyLineCount, 0);
  assert.equal(res.continuity?.records[0].discrepancies.length, 2);
  assert.equal(res.continuity?.records[0].discrepancies[0].isLossValuationInferred, false);
  assert.equal(res.continuity?.records[0].discrepancies[0].isWriteOffPosted, false);
  assert.ok(res.findings.some((f) => f.code === ContinuityFindingCode.PhysicalQuantityDiscrepancy && f.severity === 'warning'));
  assert.ok(res.findings.some((f) => f.code === ContinuityFindingCode.ExcessPhysicalUncosted && f.severity === 'warning'));

  const badDisp = evaluateTransferVanCostContinuity(
    {
      schemaVersion: TRANSFER_VAN_COST_CONTINUITY_SCHEMA_VERSION,
      continuitySnapshotId: 'tvcc-bad-disp',
      records: [
        makeRecord({
          custodySteps: [],
          discrepancies: [
            {
              discrepancyId: 'dsc-bad',
              transferLineId: 'tl-1',
              kind: ContinuityDiscrepancyKind.DamagedStock,
              dispositionBucket: 'accepted',
              tenantId: TENANT_A,
              productId: 'prod-oil',
              baseUnitId: 'unit-carton',
              batchId: 'BATCH-OIL-01',
              quantityScaled: '1000',
              receiptId: 'rcp-001',
              occurredAt: REC_TIME,
              sourceRefId: 'src-dsc-bad',
              condition: EvidenceCondition.Verified,
            },
          ],
        }),
      ],
      referenceTime: REF_TIME,
    },
    { trustedTenantContext: TRUSTED_A, warehouseAccessGrant: GRANT_WH12 },
  );
  assert.equal(badDisp.ok, false);
  assert.ok(badDisp.findings.some((f) => f.code === ContinuityFindingCode.NonConfirmedLossDisposition));
});

test('4. Provenance mutation forbidden, broken layer/trace linkage, custody chain gaps & silent custody cost mutation', () => {
  const upstream = buildChainedUpstream();
  const res = evaluateTransferVanCostContinuity(
    {
      schemaVersion: TRANSFER_VAN_COST_CONTINUITY_SCHEMA_VERSION,
      continuitySnapshotId: 'tvcc-prov-bad',
      records: [
        makeRecord({
          lines: [
            makeLine({
              originalUnitCostRateRaw: '99.99',
            }),
            makeLine({
              transferLineId: 'tl-missing-prov',
              sourceCostLayerId: null,
              sourceBatchTraceId: null,
              sourcePurchaseLineId: null,
              sourceInvoiceRefId: null,
            }),
            makeLine({
              transferLineId: 'tl-broken',
              sourceCostLayerId: 'lyr-none',
              sourceBatchTraceId: 'trc-none',
            }),
          ],
          custodySteps: [
            {
              custodyRecordId: 'cst-a',
              custodyChainId: 'chn-001',
              transferLineId: 'tl-1',
              custodySequence: 1,
              previousCustodyRecordId: null,
              stage: CustodyStage.StagedAtOrigin,
              tenantId: TENANT_A,
              manifestId: 'man-001',
              custodianRefId: 'cus-1',
              vehicleRefId: null,
              transitRefId: null,
              warehouseId: WH_1,
              quantityScaled: '100000',
              carriedCostBasisPaisaInteger: '99999',
              currency: 'PKR',
              occurredAt: EFF_TIME,
              recordedAt: REC_TIME,
              sourceRefId: 'src-a',
              condition: EvidenceCondition.Verified,
            },
            {
              custodyRecordId: 'cst-b',
              custodyChainId: 'chn-001',
              transferLineId: 'tl-1',
              custodySequence: 1,
              previousCustodyRecordId: 'cst-wrong',
              stage: CustodyStage.InCarrierCustody,
              tenantId: TENANT_A,
              manifestId: 'man-001',
              custodianRefId: 'cus-2',
              vehicleRefId: 'veh-1',
              transitRefId: 'trn-1',
              warehouseId: null,
              quantityScaled: '100000',
              carriedCostBasisPaisaInteger: '102500',
              currency: 'PKR',
              occurredAt: EFF_TIME,
              recordedAt: REC_TIME,
              sourceRefId: 'src-b',
              condition: EvidenceCondition.Verified,
            },
          ],
        }),
      ],
      ...upstream,
      referenceTime: REF_TIME,
    },
    { trustedTenantContext: TRUSTED_A, warehouseAccessGrant: GRANT_WH12 },
  );
  assert.equal(res.ok, false);
  const codes = new Set(res.findings.map((f) => f.code));
  assert.ok(codes.has(ContinuityFindingCode.ProvenanceMutationForbidden));
  assert.ok(codes.has(ContinuityFindingCode.MissingSourceProvenance));
  assert.ok(codes.has(ContinuityFindingCode.BrokenCostLayerLinkage));
  assert.ok(codes.has(ContinuityFindingCode.BrokenBatchTraceLinkage));
  assert.ok(codes.has(ContinuityFindingCode.CustodyCostMutationForbidden));
  assert.ok(codes.has(ContinuityFindingCode.DuplicateCustodySequence));
  assert.ok(codes.has(ContinuityFindingCode.CustodyChainGap));
});

test('5. Duplicate transfers, tenant/MW-GAP-10 isolation, qty/cost conservation failure, component mismatch & BigInt overflow', () => {
  const untrusted = evaluateTransferVanCostContinuity(
    {
      schemaVersion: TRANSFER_VAN_COST_CONTINUITY_SCHEMA_VERSION,
      continuitySnapshotId: 'tvcc-untrusted',
      records: [makeRecord()],
      referenceTime: REF_TIME,
    },
    { trustedTenantContext: UNTRUSTED_A, warehouseAccessGrant: GRANT_WH12 },
  );
  assert.equal(untrusted.ok, false);
  assert.ok(untrusted.findings.some((f) => f.code === ContinuityFindingCode.UntrustedTenantContext));

  const bad = evaluateTransferVanCostContinuity(
    {
      schemaVersion: TRANSFER_VAN_COST_CONTINUITY_SCHEMA_VERSION,
      continuitySnapshotId: 'tvcc-math-sec',
      records: [
        makeRecord({ continuityId: 'cnt-dup1', transferId: 'trf-dup', custodySteps: [] }),
        makeRecord({ continuityId: 'cnt-dup2', transferId: 'trf-dup', custodySteps: [] }),
        makeRecord({ continuityId: 'cnt-xtenant', transferId: 'trf-xt', tenantId: TENANT_B, custodySteps: [] }),
        makeRecord({
          continuityId: 'cnt-unauth-wh',
          transferId: 'trf-uw',
          destinationWarehouseAttribution: { tenantId: TENANT_A, warehouseId: WH_3 },
          custodySteps: [],
        }),
        makeRecord({
          continuityId: 'cnt-math',
          transferId: 'trf-math',
          custodySteps: [],
          lines: [
            makeLine({
              transferLineId: 'tl-qty-bad',
              acceptedReceivedQuantityScaled: '50000',
              inTransitQuantityScaled: '40000',
            }),
            makeLine({
              transferLineId: 'tl-cost-bad',
              destinationAttributedCostBasisPaisaInteger: '61501',
              componentRefs: [
                {
                  componentRefId: 'cref-s',
                  category: 'source_purchase',
                  amountPaisaInteger: '99999',
                  currency: 'PKR',
                  sourceRefId: 'src-s',
                },
              ],
            }),
            makeLine({
              transferLineId: 'tl-overflow',
              originalSourceExtendedCostPaisaInteger: (MAX_COST_PAISA + 1n).toString(),
              originalTotalCostBasisPaisaInteger: (MAX_COST_PAISA + 2501n).toString(),
            }),
          ],
        }),
      ],
      referenceTime: REF_TIME,
    },
    { trustedTenantContext: TRUSTED_A, warehouseAccessGrant: GRANT_WH12 },
  );
  assert.equal(bad.ok, false);
  const codes = new Set(bad.findings.map((f) => f.code));
  assert.ok(codes.has(ContinuityFindingCode.DuplicateTransferId));
  assert.ok(codes.has(ContinuityFindingCode.CrossTenantContamination));
  assert.ok(codes.has(ContinuityFindingCode.UnauthorizedWarehouseAccess));
  assert.ok(codes.has(ContinuityFindingCode.QuantityConservationFailure));
  assert.ok(codes.has(ContinuityFindingCode.FinancialCostDiscrepancy));
  assert.ok(codes.has(ContinuityFindingCode.ComponentReconciliationFailure));
  assert.ok(codes.has(ContinuityFindingCode.OverflowDetected));
});

test('6. Supersession/reversal chains, stale/future timestamps, determinism & object/oversized hardening', () => {
  const s1 = makeRecord({
    continuityId: 'cnt-s1',
    supersededByContinuityId: 'cnt-s2',
    custodySteps: [],
  });
  const s2 = makeRecord({
    continuityId: 'cnt-s2',
    continuityVersion: 2,
    supersedesContinuityId: 'cnt-s1',
    correctionReasonCode: 'CORRECTION_RECEIPT_COUNT',
    custodySteps: [],
  });
  const r1 = evaluateTransferVanCostContinuity(
    {
      schemaVersion: TRANSFER_VAN_COST_CONTINUITY_SCHEMA_VERSION,
      continuitySnapshotId: 'tvcc-det',
      records: [s1, s2],
      referenceTime: REF_TIME,
    },
    { trustedTenantContext: TRUSTED_A, warehouseAccessGrant: GRANT_WH12 },
  );
  const r2 = evaluateTransferVanCostContinuity(
    {
      schemaVersion: TRANSFER_VAN_COST_CONTINUITY_SCHEMA_VERSION,
      continuitySnapshotId: 'tvcc-det',
      records: [s2, s1],
      referenceTime: REF_TIME,
    },
    { trustedTenantContext: TRUSTED_A, warehouseAccessGrant: GRANT_WH12 },
  );
  assert.equal(r1.ok, true);
  assert.equal(r2.ok, true);
  assert.equal(JSON.stringify(r1), JSON.stringify(r2));

  const bad = evaluateTransferVanCostContinuity(
    {
      schemaVersion: TRANSFER_VAN_COST_CONTINUITY_SCHEMA_VERSION,
      continuitySnapshotId: 'tvcc-chains-bad',
      records: [
        makeRecord({
          continuityId: 'cnt-cycle',
          transferId: 'trf-c',
          supersedesContinuityId: 'cnt-cycle',
          supersededByContinuityId: 'cnt-cycle',
          reversalOfContinuityId: 'cnt-cycle',
          effectiveAt: STALE_TIME,
          recordedAt: FUTURE_TIME,
          custodySteps: [],
        }),
        makeRecord({
          continuityId: 'cnt-rev-1',
          transferId: 'trf-r1',
          reversalOfContinuityId: 'cnt-target',
          custodySteps: [],
        }),
        makeRecord({
          continuityId: 'cnt-rev-2',
          transferId: 'trf-r2',
          reversalOfContinuityId: 'cnt-target',
          custodySteps: [],
        }),
      ],
      referenceTime: REF_TIME,
      maxAgeMs: 3600_000,
    },
    { trustedTenantContext: TRUSTED_A, warehouseAccessGrant: GRANT_WH12 },
  );
  assert.equal(bad.ok, false);
  const codes = new Set(bad.findings.map((f) => f.code));
  assert.ok(codes.has(ContinuityFindingCode.SupersessionCycleDetected));
  assert.ok(codes.has(ContinuityFindingCode.InvalidReversalReference));
  assert.ok(codes.has(ContinuityFindingCode.DuplicateReversalForbidden));
  assert.ok(codes.has(ContinuityFindingCode.StaleOrUnverifiedEvidence));
  assert.ok(codes.has(ContinuityFindingCode.InvalidTimestamp));

  const polluted = JSON.parse('{"__proto__":{"polluted":true}}') as Record<string, unknown>;
  const pRes = evaluateTransferVanCostContinuity(
    polluted as unknown as Parameters<typeof evaluateTransferVanCostContinuity>[0],
    { trustedTenantContext: TRUSTED_A, warehouseAccessGrant: GRANT_WH12 },
  );
  assert.equal(pRes.ok, false);
  assert.ok(pRes.findings.some((f) => f.code === ContinuityFindingCode.PrototypePollutionKey));

  const circ: Record<string, unknown> = { schemaVersion: TRANSFER_VAN_COST_CONTINUITY_SCHEMA_VERSION };
  circ.self = circ;
  const cRes = evaluateTransferVanCostContinuity(
    circ as unknown as Parameters<typeof evaluateTransferVanCostContinuity>[0],
    { trustedTenantContext: TRUSTED_A, warehouseAccessGrant: GRANT_WH12 },
  );
  assert.equal(cRes.ok, false);
  assert.ok(cRes.findings.some((f) => f.code === ContinuityFindingCode.UnsafeObjectStructure));

  const oversized = Array.from({ length: 205 }, (_, i) =>
    makeRecord({ continuityId: `cnt-${i}`, transferId: `trf-${i}`, custodySteps: [] }),
  );
  const oRes = evaluateTransferVanCostContinuity(
    {
      schemaVersion: TRANSFER_VAN_COST_CONTINUITY_SCHEMA_VERSION,
      continuitySnapshotId: 'tvcc-over',
      records: oversized,
      referenceTime: REF_TIME,
    },
    { trustedTenantContext: TRUSTED_A, warehouseAccessGrant: GRANT_WH12 },
  );
  assert.equal(oRes.ok, false);
  assert.ok(oRes.findings.some((f) => f.code === ContinuityFindingCode.CollectionLimitExceeded));
});
