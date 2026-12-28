/**
 * P7.04 — Adversarial & Contract Tests for Warehouse Stock Dimensions,
 * Packaging, Batch, Expiry & Handling Unit Foundation.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';

import { BatchLifecycleStatus } from '../src/shared/batchInventory.ts';
import { AiAuthorityLevel, DomainId, QUANTITY_SCALE } from '../src/shared/constants.ts';
import {
  EXTERNAL_QUANTITY_TYPES,
  HandlingUnitStatus,
  HandlingUnitType,
  MAX_DIMENSION_COLLECTION_SIZE,
  STOCK_DIMENSION_NON_CLAIMS,
  STOCK_DIMENSIONS_CONTRACT_VERSION,
  STOCK_DIMENSIONS_QUANTITY_SCALE,
  StockDimensionErrorCode,
  StockExpiryKind,
  UNRESOLVED_STOCK_DIMENSION_POLICIES,
  asHandlingUnitId,
} from '../src/shared/warehouseStockDimensions.ts';
import {
  buildCanonicalStockDimensionKey,
  convertPackagesToScaledBaseExact,
  normalizeHandlingUnitCodeStrict,
  validateHandlingUnitCollection,
  validateHandlingUnitRef,
  validateStockBatchCollection,
  validateStockBatchRef,
  validateStockDimensionMetadata,
  validateStockExpiryMetadata,
  validateStockPackagingRef,
} from '../src/shared/warehouseStockDimensionValidators.ts';

function makeNonClaims() {
  return {
    domainId: DomainId.CoreDistribution,
    aiAuthorityLevel: AiAuthorityLevel.None,
    ownsStockQuantities: false as const,
    isInventoryLedger: false as const,
    isReservationAuthority: false as const,
    impliesStockExists: false as const,
    isPersisted: false as const,
    enablesWarehousePosting: false as const,
  };
}

function makeExpiry(overrides: Record<string, unknown> = {}) {
  return {
    kind: StockExpiryKind.ExpiryDate,
    date: '2027-06-30',
    manufacturedDate: '2026-06-30',
    nonExpiringPolicyRef: null,
    ...overrides,
  };
}

function makePackaging(overrides: Record<string, unknown> = {}) {
  return {
    packagingId: 'pkg_ctn_24',
    tenantId: 'tenant_alpha',
    productId: 'prod_cola_330ml',
    unitId: 'unit_carton',
    baseUnitId: 'unit_can',
    baseQtyPerPackage: { numerator: '24', denominator: '1' },
    label: 'Carton of 24',
    ...overrides,
  };
}

function makeBatch(overrides: Record<string, unknown> = {}) {
  return {
    batchId: 'batch_001',
    tenantId: 'tenant_alpha',
    productId: 'prod_cola_330ml',
    baseUnitId: 'unit_can',
    batchNumber: 'LOT-2026-A1',
    normalizedBatchNumber: 'LOT-2026-A1',
    lifecycleStatus: BatchLifecycleStatus.Active,
    expiry: makeExpiry(),
    ...overrides,
  };
}

function makeHandlingUnit(overrides: Record<string, unknown> = {}) {
  return {
    ...makeNonClaims(),
    handlingUnitId: 'hu_pal_001',
    tenantId: 'tenant_alpha',
    code: 'PAL-001',
    type: HandlingUnitType.Pallet,
    status: HandlingUnitStatus.Active,
    warehouseId: 'wh_main',
    locationId: 'loc_a1_b2',
    externalBarcode: null,
    ...overrides,
  };
}

function makeDimension(overrides: Record<string, unknown> = {}) {
  return {
    contractVersion: STOCK_DIMENSIONS_CONTRACT_VERSION,
    ...makeNonClaims(),
    tenantId: 'tenant_alpha',
    productId: 'prod_cola_330ml',
    baseUnitId: 'unit_can',
    warehouseId: 'wh_main',
    locationId: 'loc_a1_b2',
    packaging: null,
    batch: null,
    handlingUnit: null,
    standaloneExpiry: null,
    ...overrides,
  };
}

function hasCode(
  result: { readonly findings: readonly { readonly code: StockDimensionErrorCode }[] },
  code: StockDimensionErrorCode,
): boolean {
  return result.findings.some((f) => f.code === code);
}

describe('P7.04 — Stock Dimensions, Packaging, Batch, Expiry & Handling Unit Foundation', () => {
  describe('Canonical constants & non-claims', () => {
    it('reuses QUANTITY_SCALE and freezes non-claims, external quantity types, and unresolved policies', () => {
      assert.equal(STOCK_DIMENSIONS_QUANTITY_SCALE, QUANTITY_SCALE);
      assert.equal(QUANTITY_SCALE, 1000);
      assert.equal(Object.isFrozen(STOCK_DIMENSION_NON_CLAIMS), true);
      assert.equal(Object.isFrozen(EXTERNAL_QUANTITY_TYPES), true);
      assert.equal(Object.isFrozen(UNRESOLVED_STOCK_DIMENSION_POLICIES), true);
      assert.equal(EXTERNAL_QUANTITY_TYPES.includes('on_hand'), true);
      assert.equal(EXTERNAL_QUANTITY_TYPES.includes('available'), true);
      assert.equal(STOCK_DIMENSION_NON_CLAIMS.ownsStockQuantities, false);
      assert.equal(STOCK_DIMENSION_NON_CLAIMS.isInventoryLedger, false);
      assert.equal(STOCK_DIMENSION_NON_CLAIMS.isReservationAuthority, false);
      assert.equal(STOCK_DIMENSION_NON_CLAIMS.impliesStockExists, false);
      assert.equal(STOCK_DIMENSION_NON_CLAIMS.enablesWarehousePosting, false);
      assert.equal(asHandlingUnitId('hu_1'), 'hu_1');
    });
  });

  describe('Minimal & composite StockDimensionMetadataRecord', () => {
    it('accepts a minimal single-unit product dimension without packaging, batch, HU, or warehouse', () => {
      const res = validateStockDimensionMetadata(
        makeDimension({
          warehouseId: null,
          locationId: null,
        }),
      );
      assert.equal(res.valid, true);
      assert.equal(Object.isFrozen(res.value), true);
      assert.equal(
        buildCanonicalStockDimensionKey(res.value),
        'tenant_alpha|-|-|prod_cola_330ml|unit_can|-|-|-',
      );
    });

    it('accepts a full composite dimension and produces a deterministic canonical key', () => {
      const input = makeDimension({
        packaging: makePackaging(),
        batch: makeBatch(),
        handlingUnit: makeHandlingUnit({ externalBarcode: '003123456789012345' }),
      });
      const res1 = validateStockDimensionMetadata(input);
      const res2 = validateStockDimensionMetadata(input);
      assert.equal(res1.valid, true);
      assert.equal(res2.valid, true);
      assert.equal(
        buildCanonicalStockDimensionKey(res1.value),
        'tenant_alpha|wh_main|loc_a1_b2|prod_cola_330ml|unit_can|pkg_ctn_24|batch_001|hu_pal_001',
      );
      assert.equal(
        buildCanonicalStockDimensionKey(res1.value),
        buildCanonicalStockDimensionKey(res2.value),
      );
      assert.equal(Object.isFrozen(res1.value.packaging), true);
      assert.equal(Object.isFrozen(res1.value.batch?.expiry), true);
      assert.equal(Object.isFrozen(res1.value.handlingUnit), true);
    });

    it('accepts standaloneExpiry when batch is absent and rejects both batch and standaloneExpiry', () => {
      const okRes = validateStockDimensionMetadata(
        makeDimension({ standaloneExpiry: makeExpiry({ kind: StockExpiryKind.BestBefore }) }),
      );
      assert.equal(okRes.valid, true);

      const badRes = validateStockDimensionMetadata(
        makeDimension({
          batch: makeBatch(),
          standaloneExpiry: makeExpiry({ kind: StockExpiryKind.BestBefore }),
        }),
      );
      assert.equal(badRes.valid, false);
      assert.equal(hasCode(badRes, StockDimensionErrorCode.InvalidExpiry), true);
    });

    it('enforces cross-domain tenant, product, baseUnitId, warehouse, and location consistency', () => {
      const crossTenantPkg = validateStockDimensionMetadata(
        makeDimension({ packaging: makePackaging({ tenantId: 'tenant_beta' }) }),
      );
      assert.equal(crossTenantPkg.valid, false);
      assert.equal(hasCode(crossTenantPkg, StockDimensionErrorCode.TenantMismatch), true);

      const crossProductBatch = validateStockDimensionMetadata(
        makeDimension({ batch: makeBatch({ productId: 'prod_other' }) }),
      );
      assert.equal(crossProductBatch.valid, false);
      assert.equal(hasCode(crossProductBatch, StockDimensionErrorCode.ProductMismatch), true);

      const baseUnitMismatch = validateStockDimensionMetadata(
        makeDimension({ packaging: makePackaging({ baseUnitId: 'unit_bottle' }) }),
      );
      assert.equal(baseUnitMismatch.valid, false);
      assert.equal(hasCode(baseUnitMismatch, StockDimensionErrorCode.BaseUnitMismatch), true);

      const huTenantMismatch = validateStockDimensionMetadata(
        makeDimension({ handlingUnit: makeHandlingUnit({ tenantId: 'tenant_beta' }) }),
      );
      assert.equal(huTenantMismatch.valid, false);
      assert.equal(hasCode(huTenantMismatch, StockDimensionErrorCode.TenantMismatch), true);

      const huWarehouseMismatch = validateStockDimensionMetadata(
        makeDimension({ handlingUnit: makeHandlingUnit({ warehouseId: 'wh_other' }) }),
      );
      assert.equal(huWarehouseMismatch.valid, false);
      assert.equal(hasCode(huWarehouseMismatch, StockDimensionErrorCode.WarehouseMismatch), true);

      const huLocationConflict = validateStockDimensionMetadata(
        makeDimension({ handlingUnit: makeHandlingUnit({ locationId: 'loc_other' }) }),
      );
      assert.equal(huLocationConflict.valid, false);
      assert.equal(hasCode(huLocationConflict, StockDimensionErrorCode.WarehouseMismatch), true);

      const locWithoutWh = validateStockDimensionMetadata(
        makeDimension({ warehouseId: null, locationId: 'loc_a1_b2' }),
      );
      assert.equal(locWithoutWh.valid, false);
      assert.equal(hasCode(locWithoutWh, StockDimensionErrorCode.WarehouseMismatch), true);
    });

    it('rejects wrong contractVersion and unknown fields', () => {
      const badVer = validateStockDimensionMetadata(makeDimension({ contractVersion: 'p7.99.v1' }));
      assert.equal(badVer.valid, false);
      assert.equal(hasCode(badVer, StockDimensionErrorCode.MalformedInput), true);

      const extraField = validateStockDimensionMetadata(makeDimension({ onHandQty: 100 }));
      assert.equal(extraField.valid, false);
      assert.equal(hasCode(extraField, StockDimensionErrorCode.UnknownField), true);
    });
  });

  describe('Exact BigInt packaging conversion (convertPackagesToScaledBaseExact)', () => {
    it('converts exact integer ratios (5 * 24/1 = 120000 scaled)', () => {
      const res = convertPackagesToScaledBaseExact('5', { numerator: '24', denominator: '1' });
      assert.equal(res.valid, true);
      assert.equal(res.value.baseQtyUnscaled, '120');
      assert.equal(res.value.baseQtyScaled, '120000');
      assert.equal(res.value.quantityScale, 1000);
      assert.deepEqual(res.value.baseQtyPerPackage, { numerator: '24', denominator: '1' });
    });

    it('normalizes reducible ratios and handles exact fractional results at scale 1000', () => {
      const res = convertPackagesToScaledBaseExact('1', { numerator: '2', denominator: '16' });
      assert.equal(res.valid, true);
      assert.deepEqual(res.value.baseQtyPerPackage, { numerator: '1', denominator: '8' });
      assert.equal(res.value.baseQtyUnscaled, '1/8');
      assert.equal(res.value.baseQtyScaled, '125');
    });

    it('fails closed with NonIntegralConversion instead of rounding (1 * 1/3)', () => {
      const res = convertPackagesToScaledBaseExact('1', { numerator: '1', denominator: '3' });
      assert.equal(res.valid, false);
      assert.equal(hasCode(res, StockDimensionErrorCode.NonIntegralConversion), true);
    });

    it('rejects zero, negative, float, overflow, numeric, and hostile rational inputs', () => {
      assert.equal(convertPackagesToScaledBaseExact('0', { numerator: '1', denominator: '1' }).valid, false);
      assert.equal(convertPackagesToScaledBaseExact('-2', { numerator: '1', denominator: '1' }).valid, false);
      assert.equal(convertPackagesToScaledBaseExact('1.5', { numerator: '2', denominator: '1' }).valid, false);
      assert.equal(convertPackagesToScaledBaseExact(5, { numerator: '2', denominator: '1' }).valid, false);
      assert.equal(
        convertPackagesToScaledBaseExact('1000000000000', { numerator: '1', denominator: '1' }).valid,
        false,
      );
      assert.equal(convertPackagesToScaledBaseExact('1', { numerator: '0', denominator: '1' }).valid, false);
      assert.equal(convertPackagesToScaledBaseExact('1', { numerator: '1', denominator: '0' }).valid, false);
      assert.equal(convertPackagesToScaledBaseExact('1', { numerator: '-1', denominator: '1' }).valid, false);
      assert.equal(
        convertPackagesToScaledBaseExact('1', { numerator: '1', denominator: '1', extra: 'x' }).valid,
        false,
      );
      const hostileRational = JSON.parse('{"numerator":"1","denominator":"1","__proto__":{"polluted":true}}');
      const hostileRes = convertPackagesToScaledBaseExact('1', hostileRational);
      assert.equal(hostileRes.valid, false);
      assert.equal(hasCode(hostileRes, StockDimensionErrorCode.HostileInput), true);
    });

    it('validates packaging ref and rejects untrimmed labels or unknown fields', () => {
      assert.equal(validateStockPackagingRef(makePackaging()).valid, true);
      const badLabel = validateStockPackagingRef(makePackaging({ label: ' Carton ' }));
      assert.equal(badLabel.valid, false);
      assert.equal(hasCode(badLabel, StockDimensionErrorCode.MalformedInput), true);
    });
  });

  describe('Strict Gregorian expiry metadata (validateStockExpiryMetadata)', () => {
    it('accepts valid expiry_date and best_before including leap day 2024-02-29', () => {
      const leap = validateStockExpiryMetadata(
        makeExpiry({ kind: StockExpiryKind.ExpiryDate, date: '2024-02-29', manufacturedDate: '2024-02-29' }),
      );
      assert.equal(leap.valid, true);

      const bestBefore = validateStockExpiryMetadata(
        makeExpiry({ kind: StockExpiryKind.BestBefore, date: '2027-01-15', manufacturedDate: null }),
      );
      assert.equal(bestBefore.valid, true);
    });

    it('rejects non-leap 2026-02-29, invalid calendar dates, timestamps, and expiry < manufacturedDate', () => {
      for (const badDate of ['2026-02-29', '2026-04-31', '2026-06-30T00:00:00Z', '2026/06/30']) {
        const res = validateStockExpiryMetadata(makeExpiry({ date: badDate }));
        assert.equal(res.valid, false, `Expected ${badDate} to fail`);
        assert.equal(hasCode(res, StockDimensionErrorCode.InvalidExpiry), true);
      }
      const inverted = validateStockExpiryMetadata(
        makeExpiry({ date: '2026-05-01', manufacturedDate: '2026-05-02' }),
      );
      assert.equal(inverted.valid, false);
      assert.equal(hasCode(inverted, StockDimensionErrorCode.InvalidExpiry), true);
    });

    it('enforces missing_unknown and explicitly_non_expiring_by_policy semantics', () => {
      const missingOk = validateStockExpiryMetadata({
        kind: StockExpiryKind.MissingUnknown,
        date: null,
        manufacturedDate: null,
        nonExpiringPolicyRef: null,
      });
      assert.equal(missingOk.valid, true);

      const missingWithDate = validateStockExpiryMetadata({
        kind: StockExpiryKind.MissingUnknown,
        date: '2027-01-01',
        manufacturedDate: null,
        nonExpiringPolicyRef: null,
      });
      assert.equal(missingWithDate.valid, false);

      const missingWithPolicy = validateStockExpiryMetadata({
        kind: StockExpiryKind.MissingUnknown,
        date: null,
        manufacturedDate: null,
        nonExpiringPolicyRef: 'POL-NON-EXP-01',
      });
      assert.equal(missingWithPolicy.valid, false);

      const nonExpNoPolicy = validateStockExpiryMetadata({
        kind: StockExpiryKind.ExplicitlyNonExpiringByPolicy,
        date: null,
        manufacturedDate: null,
        nonExpiringPolicyRef: null,
      });
      assert.equal(nonExpNoPolicy.valid, false);
      assert.equal(hasCode(nonExpNoPolicy, StockDimensionErrorCode.MissingExpiryPolicy), true);

      const nonExpBlankPolicy = validateStockExpiryMetadata({
        kind: StockExpiryKind.ExplicitlyNonExpiringByPolicy,
        date: null,
        manufacturedDate: null,
        nonExpiringPolicyRef: '  POL-1  ',
      });
      assert.equal(nonExpBlankPolicy.valid, false);
      assert.equal(hasCode(nonExpBlankPolicy, StockDimensionErrorCode.MissingExpiryPolicy), true);

      const nonExpOk = validateStockExpiryMetadata({
        kind: StockExpiryKind.ExplicitlyNonExpiringByPolicy,
        date: null,
        manufacturedDate: null,
        nonExpiringPolicyRef: 'POL-NON-EXP-HARDWARE-V1',
      });
      assert.equal(nonExpOk.valid, true);
    });
  });

  describe('Batch metadata & collection uniqueness', () => {
    it('validates normalized batch numbers and rejects mismatched normalization', () => {
      assert.equal(validateStockBatchRef(makeBatch()).valid, true);
      const mismatch = validateStockBatchRef(
        makeBatch({ batchNumber: 'lot-2026-a1', normalizedBatchNumber: 'lot-2026-a1' }),
      );
      assert.equal(mismatch.valid, false);
      assert.equal(hasCode(mismatch, StockDimensionErrorCode.InvalidBatch), true);
    });

    it('detects duplicate batchId and case-insensitive duplicate batchNumber within (tenant, product)', () => {
      const dupId = validateStockBatchCollection([
        makeBatch({ batchId: 'b_1', batchNumber: 'LOT-1', normalizedBatchNumber: 'LOT-1' }),
        makeBatch({ batchId: 'b_1', batchNumber: 'LOT-2', normalizedBatchNumber: 'LOT-2' }),
      ]);
      assert.equal(dupId.valid, false);
      assert.equal(hasCode(dupId, StockDimensionErrorCode.DuplicateBatch), true);

      const dupNumber = validateStockBatchCollection([
        makeBatch({ batchId: 'b_1', batchNumber: 'LOT-1', normalizedBatchNumber: 'LOT-1' }),
        makeBatch({ batchId: 'b_2', batchNumber: 'lot-1', normalizedBatchNumber: 'LOT-1' }),
      ]);
      assert.equal(dupNumber.valid, false);
      assert.equal(hasCode(dupNumber, StockDimensionErrorCode.DuplicateBatch), true);

      const crossScopeOk = validateStockBatchCollection([
        makeBatch({ batchId: 'b_1', tenantId: 't_1', productId: 'p_1', batchNumber: 'LOT-1', normalizedBatchNumber: 'LOT-1' }),
        makeBatch({ batchId: 'b_2', tenantId: 't_1', productId: 'p_2', batchNumber: 'LOT-1', normalizedBatchNumber: 'LOT-1' }),
        makeBatch({ batchId: 'b_3', tenantId: 't_2', productId: 'p_1', batchNumber: 'LOT-1', normalizedBatchNumber: 'LOT-1' }),
      ]);
      assert.equal(crossScopeOk.valid, true);
      assert.equal(crossScopeOk.value.length, 3);
    });

    it('rejects oversized batch collections', () => {
      const tooMany = Array.from({ length: MAX_DIMENSION_COLLECTION_SIZE + 1 }, () => makeBatch());
      const res = validateStockBatchCollection(tooMany);
      assert.equal(res.valid, false);
      assert.equal(hasCode(res, StockDimensionErrorCode.CollectionLimitExceeded), true);
    });
  });

  describe('HandlingUnitRef & collection uniqueness', () => {
    it('allows null externalBarcode (no mandatory SSCC) and normalizes codes strictly', () => {
      assert.equal(normalizeHandlingUnitCodeStrict('  pal-001  ').valid, true);
      assert.equal(normalizeHandlingUnitCodeStrict('  pal-001  ').value, 'PAL-001');
      assert.equal(normalizeHandlingUnitCodeStrict('PAL-001-').valid, false);
      assert.equal(normalizeHandlingUnitCodeStrict('PAL\n001').valid, false);

      const huRes = validateHandlingUnitRef(makeHandlingUnit({ externalBarcode: null }));
      assert.equal(huRes.valid, true);

      const nonNorm = validateHandlingUnitRef(makeHandlingUnit({ code: 'pal-001' }));
      assert.equal(nonNorm.valid, false);
      assert.equal(hasCode(nonNorm, StockDimensionErrorCode.InvalidCode), true);
    });

    it('rejects quantity fields on handling units and locationId without warehouseId', () => {
      for (const forbiddenQty of ['qty', 'stockQty', 'onHand']) {
        const res = validateHandlingUnitRef(makeHandlingUnit({ [forbiddenQty]: 10 }));
        assert.equal(res.valid, false, `Expected ${forbiddenQty} to be rejected`);
        assert.equal(hasCode(res, StockDimensionErrorCode.UnknownField), true);
      }

      const locNoWh = validateHandlingUnitRef(makeHandlingUnit({ warehouseId: null, locationId: 'loc_1' }));
      assert.equal(locNoWh.valid, false);
      assert.equal(hasCode(locNoWh, StockDimensionErrorCode.WarehouseMismatch), true);
    });

    it('detects duplicate ID / code per tenant while allowing identical codes across tenants', () => {
      const dupCode = validateHandlingUnitCollection([
        makeHandlingUnit({ handlingUnitId: 'hu_1', code: 'PAL-1' }),
        makeHandlingUnit({ handlingUnitId: 'hu_2', code: 'PAL-1' }),
      ]);
      assert.equal(dupCode.valid, false);
      assert.equal(hasCode(dupCode, StockDimensionErrorCode.DuplicateHandlingUnit), true);

      const dupId = validateHandlingUnitCollection([
        makeHandlingUnit({ handlingUnitId: 'hu_1', code: 'PAL-1' }),
        makeHandlingUnit({ handlingUnitId: 'hu_1', code: 'PAL-2' }),
      ]);
      assert.equal(dupId.valid, false);
      assert.equal(hasCode(dupId, StockDimensionErrorCode.DuplicateHandlingUnit), true);

      const crossTenantOk = validateHandlingUnitCollection([
        makeHandlingUnit({ handlingUnitId: 'hu_1', tenantId: 't_1', code: 'PAL-1' }),
        makeHandlingUnit({ handlingUnitId: 'hu_2', tenantId: 't_2', code: 'PAL-1' }),
      ]);
      assert.equal(crossTenantOk.valid, true);
    });
  });

  describe('Hostile input, non-claim forgery, AI rejection, DAG sharing & deep freeze', () => {
    it('rejects nested __proto__, getter accessors, circular references, and Symbol keys', () => {
      const polluted = makeDimension({
        packaging: JSON.parse(
          '{"packagingId":"p1","tenantId":"tenant_alpha","productId":"prod_cola_330ml","unitId":"u_c","baseUnitId":"unit_can","baseQtyPerPackage":{"numerator":"1","denominator":"1"},"label":null,"__proto__":{"x":1}}',
        ),
      });
      const polRes = validateStockDimensionMetadata(polluted);
      assert.equal(polRes.valid, false);
      assert.equal(hasCode(polRes, StockDimensionErrorCode.HostileInput), true);

      const withGetter = makeDimension();
      Object.defineProperty(withGetter, 'packaging', {
        enumerable: true,
        get() {
          throw new Error('getter invoked!');
        },
      });
      const getRes = validateStockDimensionMetadata(withGetter);
      assert.equal(getRes.valid, false);
      assert.equal(hasCode(getRes, StockDimensionErrorCode.HostileInput), true);

      const circular = makeDimension() as Record<string, unknown>;
      circular.packaging = circular;
      const circRes = validateStockDimensionMetadata(circular);
      assert.equal(circRes.valid, false);
      assert.equal(hasCode(circRes, StockDimensionErrorCode.HostileInput), true);

      const withSym = makeDimension() as Record<PropertyKey, unknown>;
      withSym[Symbol('sneaky')] = true;
      const symRes = validateStockDimensionMetadata(withSym);
      assert.equal(symRes.valid, false);
      assert.equal(hasCode(symRes, StockDimensionErrorCode.HostileInput), true);
    });

    it('rejects forged non-claims and non-NO_AI authority levels', () => {
      for (const flag of [
        'ownsStockQuantities',
        'isInventoryLedger',
        'isReservationAuthority',
        'impliesStockExists',
        'isPersisted',
        'enablesWarehousePosting',
      ] as const) {
        const res = validateStockDimensionMetadata(makeDimension({ [flag]: true }));
        assert.equal(res.valid, false, `Expected forged ${flag} to fail`);
        assert.equal(hasCode(res, StockDimensionErrorCode.NonClaimViolated), true);
      }

      const aiRes = validateStockDimensionMetadata(
        makeDimension({ aiAuthorityLevel: AiAuthorityLevel.AdvisoryOnly }),
      );
      assert.equal(aiRes.valid, false);
      assert.equal(hasCode(aiRes, StockDimensionErrorCode.AiAuthorityForbidden), true);
    });

    it('permits shared acyclic DAG objects and returns deeply frozen outputs', () => {
      const sharedExpiry = makeExpiry();
      const batchA = makeBatch({ batchId: 'b_1', batchNumber: 'LOT-1', normalizedBatchNumber: 'LOT-1', expiry: sharedExpiry });
      const batchB = makeBatch({ batchId: 'b_2', batchNumber: 'LOT-2', normalizedBatchNumber: 'LOT-2', expiry: sharedExpiry });
      const res = validateStockBatchCollection([batchA, batchB]);
      assert.equal(res.valid, true);
      assert.equal(Object.isFrozen(res.value), true);
      assert.equal(Object.isFrozen(res.value[0]), true);
      assert.equal(Object.isFrozen(res.value[0].expiry), true);
    });
  });

  describe('Static purity hygiene scan', () => {
    it('contains zero forbidden runtime APIs in executable lines of P7.04 modules', () => {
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
        'src/shared/warehouseStockDimensions.ts',
        'src/shared/warehouseStockDimensionValidators.ts',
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
            `Forbidden runtime token "${token}" found in executable code of ${rel}`,
          );
        }
      }
    });
  });
});
