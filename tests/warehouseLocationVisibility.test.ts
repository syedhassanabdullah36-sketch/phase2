/**
 * P7.09 — Focused Adversarial & Contract Tests for Read-Only Location-Level
 * Inventory Visibility & Deterministic Reconciliation.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';

import {
  WAREHOUSE_PROJECTION_NAME,
  WAREHOUSE_PROJECTION_SCHEMA_VERSION,
  type ProjectedWarehousePositionRecord,
} from '../server/modules/core-distribution/inventory/warehouseProjection.ts';
import {
  buildLocationInventoryVisibilityAndReconciliation,
  evaluateSnapshotFreshness,
  inspectLocationVisibilityReadiness,
} from '../server/warehouse/locationInventoryVisibility.ts';
import { BatchLifecycleStatus, asBatchId } from '../src/shared/batchInventory.ts';
import { asProductId } from '../src/shared/catalogue.ts';
import { asPackagingId, asUnitId } from '../src/shared/catalogueTaxonomy.ts';
import { AiAuthorityLevel, DomainId } from '../src/shared/constants.ts';
import { asReceivingSessionId } from '../src/shared/goodsReceiptReceivingContracts.ts';
import {
  INVENTORY_PERMISSIONS,
  InventoryReferenceType,
  InventoryTransactionStatus,
  InventoryTransactionType,
  StockBucket,
  StockMovementDirection,
  StockMovementType,
  asInventoryPostingId,
  asInventoryTransactionId,
  asStockMovementId,
  type StockBalanceRecord,
  type StockMovementRecord,
  type StockTransactionRecord,
} from '../src/shared/inventory.ts';
import { ActorKind, type AuthPrincipal, type TenantContext } from '../src/shared/security.ts';
import type { WarehouseAccessGrant } from '../src/shared/securityTenantIsolationContracts.ts';
import { WAREHOUSE_PERMISSIONS, asWarehouseId } from '../src/shared/warehouse.ts';
import {
  WarehouseLocationStatus,
  WarehouseLocationStorageClass,
  WarehouseLocationType,
  asWarehouseLocationId,
  type WarehouseLocationRecord,
} from '../src/shared/warehouseLocationContracts.ts';
import {
  LocationVisibilityErrorCode,
  type AuthoritativeP33StockSnapshot,
  type LocationVisibilityQueryRequest,
} from '../src/shared/warehouseLocationVisibilityContracts.ts';
import {
  WAREHOUSE_PUTAWAY_CONTRACT_VERSION,
  asStockPlacementId,
  type StockPlacementRecord,
} from '../src/shared/warehousePutawayContracts.ts';
import {
  StockExpiryKind,
  asHandlingUnitId,
  type StockBatchRef,
  type StockPackagingRef,
} from '../src/shared/warehouseStockDimensions.ts';
import { asPutawayWorkflowId } from '../src/shared/warehouseWorkflowContracts.ts';

const TENANT_A: TenantContext = Object.freeze({
  tenantId: 'tenant-alpha',
  isolationMode: 'strict_row_scoped',
  source: 'auth_token',
});

const WH_MAIN = asWarehouseId('wh-main');
const WH_ANNEX = asWarehouseId('wh-annex');
const LOC_STR = asWarehouseLocationId('loc-str-1');
const PROD_COLA = asProductId('prod-cola-330');
const PROD_JUICE = asProductId('prod-juice-500');
const UNIT_CAN = asUnitId('unit-can');
const UNIT_BOTTLE = asUnitId('unit-bottle');
const UNIT_CTN = asUnitId('unit-carton');
const PKG_CTN24 = asPackagingId('pkg-ctn-24');
const BATCH_A1 = asBatchId('batch-a1');
const HU_1 = asHandlingUnitId('hu-pal-1');
const TX_1 = asInventoryTransactionId('tx-1');
const MV_1 = asStockMovementId('mv-1');
const MV_2 = asStockMovementId('mv-2');

const READER: AuthPrincipal = Object.freeze({
  actorId: 'user-read-1',
  actorKind: ActorKind.HumanUser,
  tenantId: 'tenant-alpha',
  roleIds: Object.freeze(['warehouse_viewer']),
  permissions: Object.freeze([INVENTORY_PERMISSIONS.READ, WAREHOUSE_PERMISSIONS.READ]),
});

const NO_PERM: AuthPrincipal = Object.freeze({
  actorId: 'user-none-1',
  actorKind: ActorKind.HumanUser,
  tenantId: 'tenant-alpha',
  roleIds: Object.freeze(['guest']),
  permissions: Object.freeze([]),
});

const GRANT_MAIN: WarehouseAccessGrant = Object.freeze({
  status: 'explicit_allowlist',
  tenantId: 'tenant-alpha',
  source: 'server_verified_allowlist',
  allowedWarehouseIds: Object.freeze([WH_MAIN]),
  isPersisted: false,
  grantsWarehouseAccessByDefault: false,
});

const LOC_RECORD: WarehouseLocationRecord = Object.freeze({
  contractVersion: 'p7.03.v1',
  domainId: DomainId.CoreDistribution,
  aiAuthorityLevel: AiAuthorityLevel.None,
  ownsStockQuantities: false,
  isInventoryLedger: false,
  impliesStockExistsAtLocation: false,
  isPersisted: false,
  enablesWarehousePosting: false,
  identity: Object.freeze({
    locationId: LOC_STR,
    tenantId: 'tenant-alpha',
    warehouseId: WH_MAIN,
    code: 'STR-01',
    name: 'Storage Bin 1',
    type: WarehouseLocationType.Storage,
    storageClass: WarehouseLocationStorageClass.DryFood,
    parentLocationId: null,
    groupLabel: null,
  }),
  lifecycle: Object.freeze({
    status: WarehouseLocationStatus.Active,
    statusReason: null,
    version: 1,
    updatedAtIso: '2026-12-01T00:00:00Z',
    updatedBy: 'user-mgr',
  }),
  capacity: Object.freeze({ maxUnitsScaled: '500000', maxWeightGrams: null, maxCartons: null }),
  createdAtIso: '2026-12-01T00:00:00Z',
  createdBy: 'user-mgr',
});

const BATCH_REF: StockBatchRef = Object.freeze({
  batchId: BATCH_A1,
  tenantId: 'tenant-alpha',
  productId: PROD_COLA,
  baseUnitId: UNIT_CAN,
  batchNumber: 'LOT-2026-A1',
  normalizedBatchNumber: 'LOT-2026-A1',
  lifecycleStatus: BatchLifecycleStatus.Active,
  expiry: Object.freeze({
    kind: StockExpiryKind.ExpiryDate,
    date: '2027-06-30',
    manufacturedDate: '2026-12-01',
    nonExpiringPolicyRef: null,
  }),
});

const PKG_REF: StockPackagingRef = Object.freeze({
  packagingId: PKG_CTN24,
  tenantId: 'tenant-alpha',
  productId: PROD_COLA,
  unitId: UNIT_CTN,
  baseUnitId: UNIT_CAN,
  baseQtyPerPackage: Object.freeze({ numerator: '24', denominator: '1' }),
  label: 'Carton of 24',
});

function makePlacement(overrides: Partial<StockPlacementRecord> = {}): StockPlacementRecord {
  return {
    contractVersion: WAREHOUSE_PUTAWAY_CONTRACT_VERSION,
    domainId: DomainId.CoreDistribution,
    aiAuthorityLevel: AiAuthorityLevel.None,
    ownsStockQuantities: false,
    isInventoryLedger: false,
    isReservationAuthority: false,
    impliesStockExistsAtLocation: false,
    isAvailableInventory: false,
    isInventoryPosted: false,
    isPersisted: false,
    enablesWarehousePosting: false,
    soleStockAuthority: 'P3.3_StockLedgerService',
    placementId: asStockPlacementId('plc-1'),
    status: 'confirmed_physical_unposted',
    tenantId: 'tenant-alpha',
    warehouseId: WH_MAIN,
    locationId: LOC_STR,
    productId: PROD_COLA,
    baseUnitId: UNIT_CAN,
    packagingId: PKG_CTN24,
    batchId: BATCH_A1,
    handlingUnitId: HU_1,
    putawayId: asPutawayWorkflowId('put-1'),
    receivingSessionId: asReceivingSessionId('grn-1'),
    p33ReconciliationRef: {
      transactionId: TX_1,
      movementId: MV_1,
      expectedWarehouseAttributionMode: 'attributed',
    },
    plannedByActorId: 'user-wh-1',
    confirmedByActorId: 'user-sup-2',
    confirmationApprovalRefId: 'appr-1',
    placementScanRef: 'scan-str-01',
    version: 2,
    createdAtUtc: '2026-12-27T01:00:00Z',
    updatedAtUtc: '2026-12-27T01:05:00Z',
    ...overrides,
  };
}

function makeTx(id = TX_1, tenantId = 'tenant-alpha'): StockTransactionRecord {
  return {
    id,
    tenantId,
    transactionType: InventoryTransactionType.Receipt,
    status: InventoryTransactionStatus.Posted,
    referenceType: InventoryReferenceType.Grn,
    referenceId: 'grn-1',
    reason: null,
    actorId: 'user-wh-1',
    idempotencyKey: `idem-${id}`,
    correlationId: `corr-${id}`,
    postingId: asInventoryPostingId('post-1'),
    occurredAt: '2026-12-27T01:00:00Z',
    postedAt: '2026-12-27T01:00:05Z',
    reversesTransactionId: null,
    reversedByTransactionId: null,
    movementIds: [MV_1],
  };
}

function makeMv(overrides: Partial<StockMovementRecord> = {}): StockMovementRecord {
  return {
    id: MV_1,
    tenantId: 'tenant-alpha',
    transactionId: TX_1,
    sequence: '1',
    productId: PROD_COLA,
    baseUnitId: UNIT_CAN,
    movementType: StockMovementType.Receipt,
    direction: StockMovementDirection.In,
    quantity: '120000',
    bucket: StockBucket.Available,
    balanceBefore: '0',
    balanceAfter: '120000',
    packagingTrace: null,
    reversesMovementId: null,
    reason: null,
    referenceType: InventoryReferenceType.Grn,
    referenceId: 'grn-1',
    actorId: 'user-wh-1',
    occurredAt: '2026-12-27T01:00:00Z',
    correlationId: 'corr-tx-1',
    idempotencyKey: 'idem-tx-1',
    warehouseAttribution: {
      mode: 'attributed',
      warehouseRef: { tenantId: 'tenant-alpha', warehouseId: WH_MAIN },
    },
    ...overrides,
  };
}

function makeBalance(overrides: Partial<StockBalanceRecord> = {}): StockBalanceRecord {
  return {
    tenantId: 'tenant-alpha',
    productId: PROD_COLA,
    baseUnitId: UNIT_CAN,
    availableQty: '120000',
    unavailableQty: '0',
    onHandQty: '120000',
    openingStockPosted: false,
    openingStockTransactionId: null,
    lastLedgerSequence: '1',
    lastTransactionId: TX_1,
    version: 1,
    updatedAt: '2026-12-27T01:00:05Z',
    updatedBy: 'user-wh-1',
    ...overrides,
  };
}

function makeProjection(overrides: Partial<ProjectedWarehousePositionRecord> = {}): ProjectedWarehousePositionRecord {
  return {
    positionKey: 'wh-main:prod-cola-330:batch-a1',
    projectionName: WAREHOUSE_PROJECTION_NAME,
    projectionSchemaVersion: WAREHOUSE_PROJECTION_SCHEMA_VERSION,
    identity: {
      warehouseScope: 'attributed',
      position: {
        trackingMode: 'batch_tracked',
        tenantId: 'tenant-alpha',
        warehouseId: WH_MAIN,
        productId: PROD_COLA,
        batchId: BATCH_A1,
      },
    },
    baseUnitId: UNIT_CAN,
    availableQty: '120000',
    unavailableQty: '0',
    onHandQty: '120000',
    lastProcessedMovementId: MV_1,
    lastProcessedSequence: '1',
    processedMovementCount: 1,
    processedSequences: ['1'],
    lastRebuildId: null,
    version: 1,
    updatedAt: '2026-12-27T01:00:05Z',
    ...overrides,
  };
}

function makeSource(overrides: Partial<AuthoritativeP33StockSnapshot> = {}): AuthoritativeP33StockSnapshot {
  return {
    sourceKind: 'p3_3_combined',
    tenantId: 'tenant-alpha',
    sourceVersion: 1,
    asOfUtc: '2026-12-27T01:05:00Z',
    completeness: 'complete',
    balances: [makeBalance()],
    projections: [makeProjection()],
    transactions: [makeTx()],
    movements: [makeMv()],
    isPersistedLiveDb: false,
    ...overrides,
  };
}

function makeReq(overrides: Partial<LocationVisibilityQueryRequest> = {}): LocationVisibilityQueryRequest {
  return {
    tenantContext: TENANT_A,
    principal: READER,
    warehouseAccessGrant: GRANT_MAIN,
    targetTenantId: 'tenant-alpha',
    warehouseId: WH_MAIN,
    evaluationTimeUtc: '2026-12-27T01:10:00Z',
    maxFreshnessAgeSecondsPolicy: 600,
    locations: [LOC_RECORD],
    placements: [makePlacement()],
    batches: [BATCH_REF],
    packagingRefs: [PKG_REF],
    authoritativeStockSource: makeSource(),
    ...overrides,
  };
}

describe('P7.09 — Location-Level Inventory Visibility & Read-Only Reconciliation', () => {
  describe('Matching read models & strict separation of quantity vs placement metadata', () => {
    it('builds deterministic matched visibility keeping confirmed, planned, batch/expiry, packaging, and P3.3 qty distinct', () => {
      const planned = makePlacement({
        placementId: asStockPlacementId('plc-planned-1'),
        status: 'planned',
        confirmedByActorId: null,
        confirmationApprovalRefId: null,
        placementScanRef: null,
        handlingUnitId: null,
        p33ReconciliationRef: null,
      });

      const res = buildLocationInventoryVisibilityAndReconciliation(
        makeReq({ placements: [planned, makePlacement()] }),
      );
      assert.equal(res.ok, true);
      assert.equal(res.reconciliationStatus, 'matched');
      assert.equal(res.sourceFreshness, 'fresh');
      assert.equal(res.sourceCompleteness, 'complete');
      assert.equal(res.hasConflicts, false);
      assert.equal(res.hasUnavailableData, false);
      assert.equal(res.placementDefinesQuantity, false);
      assert.equal(res.coercesMissingDataToZero, false);
      assert.equal(res.autoCorrected, false);
      assert.equal(res.modifiesStockLedger, false);
      assert.equal(res.invokesStockLedgerService, false);
      assert.equal(res.liveDatabaseReconciliationVerified, false);
      assert.equal(res.warehousePostingEnabled, false);
      assert.equal(Object.isFrozen(res), true);

      assert.equal(res.entries.length, 1);
      const entry = res.entries[0];
      assert.equal(entry.locationCode, 'STR-01');
      assert.equal(entry.authoritativeStock.state, 'available_from_p3_3');
      assert.equal(entry.authoritativeStock.onHandQtyScaled, '120000');
      assert.equal(entry.authoritativeStock.inferredFromPlacement, false);
      assert.equal(entry.confirmedPlacements.length, 1);
      assert.equal(entry.plannedUnconfirmedPlacements.length, 1);
      assert.equal(entry.batchExpiry?.normalizedBatchNumber, 'LOT-2026-A1');
      assert.equal(entry.packagingRef?.packagingId, PKG_CTN24);
      assert.equal(entry.inferredQuantityFromPlacement, false);

      const readiness = inspectLocationVisibilityReadiness();
      assert.equal(readiness.nonClaims.liveDatabaseReconciliationVerified, false);
      assert.equal(readiness.nonClaims.enablesWarehousePosting, false);
    });
  });

  describe('Missing, unavailable, stale, incomplete & ambiguous evidence', () => {
    it('keeps missing authoritative source explicitly unavailable with null quantities (NEVER zero)', () => {
      const res = buildLocationInventoryVisibilityAndReconciliation(
        makeReq({ authoritativeStockSource: null }),
      );
      assert.equal(res.ok, true);
      assert.equal(res.reconciliationStatus, 'source_unavailable');
      assert.equal(res.sourceFreshness, 'unavailable');
      assert.equal(res.sourceCompleteness, 'unavailable');
      assert.equal(res.hasUnavailableData, true);
      assert.equal(res.entries[0].authoritativeStock.state, 'unavailable');
      assert.equal(res.entries[0].authoritativeStock.onHandQtyScaled, null);
      assert.equal(res.entries[0].authoritativeStock.availableQtyScaled, null);
    });

    it('detects missing placement metadata and placement without stock evidence', () => {
      const missingPlacement = buildLocationInventoryVisibilityAndReconciliation(
        makeReq({
          placements: [],
          authoritativeStockSource: makeSource({ movements: [makeMv({ id: MV_2 })] }),
        }),
      );
      assert.equal(missingPlacement.reconciliationStatus, 'missing_placement_metadata');
      assert.deepEqual(missingPlacement.unmatchedP33MovementIds, [MV_2]);

      const noStockEv = buildLocationInventoryVisibilityAndReconciliation(
        makeReq({
          authoritativeStockSource: makeSource({ balances: [], projections: [], movements: [] }),
        }),
      );
      assert.equal(noStockEv.reconciliationStatus, 'placement_without_stock_evidence');
      assert.equal(noStockEv.entries[0].authoritativeStock.state, 'unknown');
      assert.equal(noStockEv.entries[0].authoritativeStock.onHandQtyScaled, null);
    });

    it('detects stale snapshots, unknown freshness (null policy), incomplete source, and ambiguous conflicting versions', () => {
      assert.equal(
        evaluateSnapshotFreshness({
          asOfUtc: '2026-12-27T01:00:00Z',
          evaluationTimeUtc: '2026-12-27T01:10:00Z',
          maxFreshnessAgeSecondsPolicy: null,
        }),
        'unknown',
      );
      assert.equal(
        evaluateSnapshotFreshness({
          asOfUtc: '2026-12-27T01:00:00Z',
          evaluationTimeUtc: '2026-12-27T02:00:00Z',
          maxFreshnessAgeSecondsPolicy: 600,
        }),
        'stale',
      );

      const staleIncomplete = buildLocationInventoryVisibilityAndReconciliation(
        makeReq({
          evaluationTimeUtc: '2026-12-27T02:00:00Z',
          authoritativeStockSource: makeSource({ completeness: 'incomplete' }),
        }),
      );
      assert.equal(staleIncomplete.sourceFreshness, 'stale');
      assert.equal(staleIncomplete.sourceCompleteness, 'incomplete');
      assert.equal(staleIncomplete.reconciliationStatus, 'incomplete_source');

      const ambiguous = buildLocationInventoryVisibilityAndReconciliation(
        makeReq({
          authoritativeStockSource: makeSource({
            balances: [makeBalance({ onHandQty: '120000' })],
            projections: [
              makeProjection({
                identity: {
                  warehouseScope: 'legacy_unassigned',
                  trackingMode: 'non_batch',
                  tenantId: 'tenant-alpha',
                  warehouseId: null,
                  productId: PROD_COLA,
                  batchId: null,
                },
                onHandQty: '999000',
              }),
            ],
          }),
        }),
      );
      assert.equal(ambiguous.reconciliationStatus, 'ambiguous_source_version');
      assert.equal(ambiguous.entries[0].authoritativeStock.state, 'ambiguous_version');
      assert.equal(ambiguous.entries[0].authoritativeStock.onHandQtyScaled, null);
    });
  });

  describe('Duplicate, cross-warehouse, batch/product mismatch & security boundaries', () => {
    it('detects duplicate placementId, duplicate confirmed HU, cross-warehouse mismatch, and batch/product/baseUnit mismatch', () => {
      const dupId = buildLocationInventoryVisibilityAndReconciliation(
        makeReq({ placements: [makePlacement(), makePlacement()] }),
      );
      assert.equal(dupId.reconciliationStatus, 'duplicate_placement_ref');
      assert.deepEqual(dupId.duplicatePlacementIds, [asStockPlacementId('plc-1')]);

      const dupHu = buildLocationInventoryVisibilityAndReconciliation(
        makeReq({
          placements: [
            makePlacement({ placementId: asStockPlacementId('plc-1') }),
            makePlacement({ placementId: asStockPlacementId('plc-2') }),
          ],
        }),
      );
      assert.equal(dupHu.reconciliationStatus, 'duplicate_placement_ref');

      const crossWh = buildLocationInventoryVisibilityAndReconciliation(
        makeReq({ placements: [makePlacement({ warehouseId: WH_ANNEX })] }),
      );
      assert.equal(crossWh.reconciliationStatus, 'cross_warehouse_mismatch');

      const batchProductMismatch = buildLocationInventoryVisibilityAndReconciliation(
        makeReq({
          batches: [{ ...BATCH_REF, productId: PROD_JUICE, baseUnitId: UNIT_BOTTLE }],
        }),
      );
      assert.ok(batchProductMismatch.findings.some((f) => f.code === 'product_mismatch'));
      assert.ok(batchProductMismatch.findings.some((f) => f.code === 'base_unit_mismatch'));
    });

    it('fails closed on cross-tenant data, missing permissions, forged client authority, and hostile inputs', () => {
      const crossTenantSrc = buildLocationInventoryVisibilityAndReconciliation(
        makeReq({ authoritativeStockSource: makeSource({ tenantId: 'tenant-beta' }) }),
      );
      assert.equal(crossTenantSrc.ok, false);
      assert.equal(crossTenantSrc.code, LocationVisibilityErrorCode.CrossTenantDenied);

      const crossTenantPlc = buildLocationInventoryVisibilityAndReconciliation(
        makeReq({ placements: [makePlacement({ tenantId: 'tenant-beta' })] }),
      );
      assert.equal(crossTenantPlc.ok, false);
      assert.equal(crossTenantPlc.code, LocationVisibilityErrorCode.CrossTenantDenied);

      const noPerm = buildLocationInventoryVisibilityAndReconciliation(makeReq({ principal: NO_PERM }));
      assert.equal(noPerm.ok, false);
      assert.equal(noPerm.code, LocationVisibilityErrorCode.PermissionDenied);

      const forged = buildLocationInventoryVisibilityAndReconciliation(
        makeReq({ callerMetadata: { autoCorrect: true } }),
      );
      assert.equal(forged.ok, false);
      assert.equal(forged.code, LocationVisibilityErrorCode.ForgedClientClaim);

      const hostile = buildLocationInventoryVisibilityAndReconciliation(
        makeReq({ callerMetadata: JSON.parse('{"__proto__":{"x":1}}') }),
      );
      assert.equal(hostile.ok, false);
      assert.equal(hostile.code, LocationVisibilityErrorCode.HostileInput);
    });

    it('passes static purity, security & hygiene scan with zero forbidden runtime APIs', () => {
      const forbidden = [
        'process.env',
        'localStorage',
        'sessionStorage',
        'eval(',
        'new Function',
        'Date.now',
        'new Date',
        'Math.random',
        '.localeCompare',
        'parseFloat',
        '.toFixed',
      ];
      for (const rel of [
        'src/shared/warehouseLocationVisibilityContracts.ts',
        'server/warehouse/locationInventoryVisibility.ts',
      ]) {
        const content = fs.readFileSync(path.resolve(process.cwd(), rel), 'utf8');
        const executable = content
          .replace(/\/\*[\s\S]*?\*\//g, '')
          .split('\n')
          .filter((line) => !line.trimStart().startsWith('//'))
          .join('\n');
        for (const token of forbidden) {
          assert.equal(
            executable.includes(token),
            false,
            `Forbidden token "${token}" found in ${rel}`,
          );
        }
      }
    });
  });
});
