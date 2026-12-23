import assert from 'node:assert/strict';
import test from 'node:test';
import {
  BatchLifecycleStatus,
  ExpiryBoundaryPolicy,
  type BatchId,
} from '../src/shared/batchInventory.ts';
import type { ProductId } from '../src/shared/catalogue.ts';
import type { UnitId } from '../src/shared/catalogueTaxonomy.ts';
import { QUANTITY_SCALE } from '../src/shared/constants.ts';
import { evaluateDeadStockAndExcessInventory } from '../src/shared/deadStockExcessIntelligence.ts';
import {
  DemandPeriodStatus,
  DemandRoundingMode,
  DEMAND_INTELLIGENCE_SCHEMA_VERSION,
  validateDemandEvidence,
  buildDemandProfile,
} from '../src/shared/demandIntelligence.ts';
import { evaluateExpiryAndBatchRisk } from '../src/shared/expiryBatchRisk.ts';
import { MAX_INVENTORY_SCALED_QUANTITY } from '../src/shared/inventory.ts';
import {
  EvidenceAvailabilityState,
  INVENTORY_EVIDENCE_SCHEMA_VERSION,
  SupportedEvidenceCategory,
  validateAndNormalizeInventoryEvidenceSnapshot,
} from '../src/shared/inventoryEvidenceContracts.ts';
import { EvidenceCondition } from '../src/shared/planningContracts.ts';
import type { TenantContext, TenantId } from '../src/shared/security.ts';
import type { WarehouseAccessGrant } from '../src/shared/securityTenantIsolationContracts.ts';
import {
  evaluateStockHealthAndRisk,
  type P36AvailabilityAuthorityInput,
} from '../src/shared/stockHealthRisk.ts';
import {
  WarehouseLifecycleStatus,
  type WarehouseId,
} from '../src/shared/warehouse.ts';
import {
  evaluateWarehouseIntelligence,
  serializeWarehouseIntelligenceForJson,
  WAREHOUSE_INTELLIGENCE_ALGORITHM_VERSION,
  WAREHOUSE_INTELLIGENCE_NON_CLAIMS,
  WAREHOUSE_INTELLIGENCE_SCHEMA_VERSION,
  WarehouseRiskFindingCode,
  type WarehouseIntelligencePolicy,
} from '../src/shared/warehouseIntelligence.ts';

const TENANT_A = 'tenant-alpha' as TenantId;
const TENANT_B = 'tenant-beta' as TenantId;
const PROD_1 = 'prod-rice-001' as ProductId;
const PROD_2 = 'prod-oil-002' as ProductId;
const WH_1 = 'wh-karachi-01' as WarehouseId;
const WH_2 = 'wh-lahore-02' as WarehouseId;
const WH_3 = 'wh-islamabad-03' as WarehouseId;
const UNIT_KG = 'unit-kg' as UnitId;
const UNIT_L = 'unit-liter' as UnitId;

const TRUSTED_CTX_A: TenantContext = Object.freeze({
  tenantId: TENANT_A,
  isolationMode: 'strict_row_scoped',
  source: 'auth_token',
});

const UNTRUSTED_CTX_A: TenantContext = Object.freeze({
  tenantId: TENANT_A,
  isolationMode: 'strict_row_scoped',
  source: 'header_unverified',
});

const GRANT_ALL: WarehouseAccessGrant = Object.freeze({
  status: 'explicit_allowlist',
  tenantId: TENANT_A,
  source: 'server_verified_allowlist',
  allowedWarehouseIds: Object.freeze([WH_1, WH_2]),
  isPersisted: false,
  grantsWarehouseAccessByDefault: false,
});

const GRANT_UNAVAILABLE: WarehouseAccessGrant = Object.freeze({
  status: 'unavailable',
  tenantId: TENANT_A,
  source: 'unconfigured',
  allowedWarehouseIds: Object.freeze([] as const),
  isPersisted: false,
  grantsWarehouseAccessByDefault: false,
});

const REF_TIME = '2026-06-15T12:00:00Z';

function makeP36(
  warehouseId: WarehouseId,
  qty: string,
  overrides: Partial<P36AvailabilityAuthorityInput> = {},
): P36AvailabilityAuthorityInput {
  return {
    ok: true,
    isReadOnly: true,
    executionAuthorized: false,
    mutatedState: false,
    tenantId: TENANT_A,
    warehouseId,
    productId: PROD_1,
    baseUnitId: UNIT_KG,
    availabilityBasis: 'physical_available',
    reservationSubtractedOnce: true,
    totalNetAvailableQty: qty,
    completeness: { isComplete: true, status: 'complete' },
    asOf: '2026-06-15T11:30:00Z',
    snapshotRefId: `p36-${warehouseId}-001`,
    ...overrides,
  };
}

const DEFAULT_POLICY: WarehouseIntelligencePolicy = {
  policyId: 'whi-pol-1',
  policyVersion: 'v1',
  maxSingleWarehouseShareBps: 7000, // 70.00%
  maxSnapshotTimeSkewMs: 3_600_000, // 1 hour
  maxEvidenceAgeMs: 86_400_000, // 24 hours
  elevatedRiskProductCountThreshold: 2,
  roundingMode: DemandRoundingMode.HalfUp,
};

test('1. tenant, warehouse grant (MW-GAP-10), and unauthorized warehouse guards', () => {
  const untrusted = evaluateWarehouseIntelligence(
    { assessmentId: 'whi-s1', tenantId: TENANT_A, warehouses: [], policy: DEFAULT_POLICY },
    { trustedTenantContext: UNTRUSTED_CTX_A, warehouseAccessGrant: GRANT_ALL, referenceTime: REF_TIME },
  );
  assert.equal(untrusted.ok, false);
  assert.ok(untrusted.findings.some((f) => f.code === WarehouseRiskFindingCode.UntrustedTenantContext));

  const mwGap = evaluateWarehouseIntelligence(
    {
      assessmentId: 'whi-s2',
      tenantId: TENANT_A,
      warehouses: [
        {
          warehouseId: WH_1,
          tenantId: TENANT_A,
          evidenceAvailability: EvidenceAvailabilityState.Present,
          products: [],
        },
      ],
      policy: DEFAULT_POLICY,
    },
    { trustedTenantContext: TRUSTED_CTX_A, warehouseAccessGrant: GRANT_UNAVAILABLE, referenceTime: REF_TIME },
  );
  assert.equal(mwGap.ok, false);
  assert.ok(mwGap.findings.some((f) => f.code === WarehouseRiskFindingCode.UnverifiableWarehouseReference));

  const unauthWh = evaluateWarehouseIntelligence(
    {
      assessmentId: 'whi-s3',
      tenantId: TENANT_A,
      warehouses: [
        {
          warehouseId: WH_3,
          tenantId: TENANT_A,
          evidenceAvailability: EvidenceAvailabilityState.Present,
          products: [],
        },
      ],
      policy: DEFAULT_POLICY,
    },
    { trustedTenantContext: TRUSTED_CTX_A, warehouseAccessGrant: GRANT_ALL, referenceTime: REF_TIME },
  );
  assert.equal(unauthWh.ok, false);
  assert.ok(unauthWh.findings.some((f) => f.code === WarehouseRiskFindingCode.UnauthorizedWarehouseReference));

  const crossTenant = evaluateWarehouseIntelligence(
    {
      assessmentId: 'whi-s4',
      tenantId: TENANT_A,
      warehouses: [
        {
          warehouseId: WH_1,
          tenantId: TENANT_B,
          evidenceAvailability: EvidenceAvailabilityState.Present,
          products: [],
        },
      ],
      policy: DEFAULT_POLICY,
    },
    { trustedTenantContext: TRUSTED_CTX_A, warehouseAccessGrant: GRANT_ALL, referenceTime: REF_TIME },
  );
  assert.equal(crossTenant.ok, false);
  assert.ok(crossTenant.findings.some((f) => f.code === WarehouseRiskFindingCode.CrossTenantEvidence));
});

test('2. non-warehouse aggregate scope and warehouseId/productId mismatches rejected', () => {
  const aggRes = evaluateWarehouseIntelligence(
    {
      assessmentId: 'whi-agg',
      tenantId: TENANT_A,
      warehouses: [
        {
          warehouseId: WH_1,
          tenantId: TENANT_A,
          evidenceAvailability: EvidenceAvailabilityState.Present,
          products: [
            {
              warehouseId: WH_1,
              productId: PROD_1,
              baseUnitId: UNIT_KG,
              scopeLevel: 'tenant_aggregate',
              p36AvailabilitySnapshot: makeP36(WH_1, '10000'),
            },
          ],
        },
      ],
      policy: DEFAULT_POLICY,
    },
    { trustedTenantContext: TRUSTED_CTX_A, warehouseAccessGrant: GRANT_ALL, referenceTime: REF_TIME },
  );
  assert.equal(aggRes.ok, false);
  assert.ok(aggRes.findings.some((f) => f.code === WarehouseRiskFindingCode.NonWarehouseScopeRejected));

  // P3.8.2 tenant-wide snapshot (warehouseId: null) rejected
  const tenantWideSnap = validateAndNormalizeInventoryEvidenceSnapshot(
    {
      schemaVersion: INVENTORY_EVIDENCE_SCHEMA_VERSION,
      snapshotId: 'snap-tw-1',
      tenantId: TENANT_A,
      productId: PROD_1,
      warehouseId: null,
      isBatchTracked: false,
      generatedAt: '2026-06-15T11:00:00Z',
      observationWindow: null,
      entries: [
        {
          category: SupportedEvidenceCategory.AvailableQuantity,
          availability: EvidenceAvailabilityState.Present,
          value: { scaledInteger: '10000', scale: QUANTITY_SCALE },
          source: {
            sourceRefId: 'tw-src-1',
            sourceSystem: 'warehouse_availability_planning',
            sourceRevision: 'r1',
            tenantId: TENANT_A,
            observedAt: '2026-06-15T11:00:00Z',
            condition: EvidenceCondition.Verified,
          },
          note: null,
        },
      ],
    },
    { trustedTenantContext: TRUSTED_CTX_A, verifiedProductIds: [PROD_1], referenceTime: REF_TIME },
  );
  assert.equal(tenantWideSnap.ok, true);
  assert.ok(tenantWideSnap.snapshot);
  const twRes = evaluateWarehouseIntelligence(
    {
      assessmentId: 'whi-tw',
      tenantId: TENANT_A,
      warehouses: [
        {
          warehouseId: WH_1,
          tenantId: TENANT_A,
          evidenceAvailability: EvidenceAvailabilityState.Present,
          products: [
            {
              warehouseId: WH_1,
              productId: PROD_1,
              baseUnitId: UNIT_KG,
              scopeLevel: 'warehouse',
              inventoryEvidence: { snapshot: tenantWideSnap.snapshot, quality: tenantWideSnap.quality },
            },
          ],
        },
      ],
      policy: DEFAULT_POLICY,
    },
    { trustedTenantContext: TRUSTED_CTX_A, warehouseAccessGrant: GRANT_ALL, referenceTime: REF_TIME },
  );
  assert.equal(twRes.ok, false);
  assert.ok(twRes.findings.some((f) => f.code === WarehouseRiskFindingCode.NonWarehouseScopeRejected));

  // Child warehouseId mismatch
  const whMismatch = evaluateWarehouseIntelligence(
    {
      assessmentId: 'whi-wm',
      tenantId: TENANT_A,
      warehouses: [
        {
          warehouseId: WH_1,
          tenantId: TENANT_A,
          evidenceAvailability: EvidenceAvailabilityState.Present,
          products: [
            {
              warehouseId: WH_2,
              productId: PROD_1,
              baseUnitId: UNIT_KG,
              scopeLevel: 'warehouse',
            },
          ],
        },
      ],
      policy: DEFAULT_POLICY,
    },
    { trustedTenantContext: TRUSTED_CTX_A, warehouseAccessGrant: GRANT_ALL, referenceTime: REF_TIME },
  );
  assert.equal(whMismatch.ok, false);
  assert.ok(whMismatch.findings.some((f) => f.code === WarehouseRiskFindingCode.WarehouseMismatch));
});

test('3. missing warehouse evidence vs explicit zero stock', () => {
  const res = evaluateWarehouseIntelligence(
    {
      assessmentId: 'whi-miss-zero',
      tenantId: TENANT_A,
      warehouses: [
        {
          warehouseId: WH_1,
          tenantId: TENANT_A,
          evidenceAvailability: EvidenceAvailabilityState.Missing,
          products: [],
        },
        {
          warehouseId: WH_2,
          tenantId: TENANT_A,
          lifecycleStatus: WarehouseLifecycleStatus.Active,
          evidenceAvailability: EvidenceAvailabilityState.Present,
          asOf: '2026-06-15T11:30:00Z',
          products: [
            {
              warehouseId: WH_2,
              productId: PROD_1,
              baseUnitId: UNIT_KG,
              scopeLevel: 'warehouse',
              p36AvailabilitySnapshot: makeP36(WH_2, '0'),
            },
          ],
        },
      ],
      policy: DEFAULT_POLICY,
    },
    { trustedTenantContext: TRUSTED_CTX_A, warehouseAccessGrant: GRANT_ALL, referenceTime: REF_TIME },
  );
  assert.equal(res.ok, true);
  assert.ok(res.summary);
  assert.equal(res.summary.schemaVersion, WAREHOUSE_INTELLIGENCE_SCHEMA_VERSION);
  assert.equal(res.summary.algorithmVersion, WAREHOUSE_INTELLIGENCE_ALGORITHM_VERSION);
  assert.deepEqual(res.summary.nonClaims, WAREHOUSE_INTELLIGENCE_NON_CLAIMS);

  const wh1 = res.summary.warehouseAssessments.find((w) => w.warehouseId === WH_1);
  const wh2 = res.summary.warehouseAssessments.find((w) => w.warehouseId === WH_2);
  assert.equal(wh1?.healthStatus, 'INSUFFICIENT_DATA');
  assert.equal(wh1?.riskSeverity, 'INDETERMINATE');
  assert.equal(wh1?.isCapacityAssessed, false);
  assert.equal(wh2?.healthStatus, 'NO_STOCK_ON_HAND');
  assert.equal(wh2?.riskSeverity, 'NONE');
  assert.equal(wh2?.explicitZeroProductCount, 1);
  assert.equal(res.summary.missingWarehouseCount, 1);
  assert.equal(res.summary.assessedWarehouseCount, 1);
});

test('4. concentration policy boundaries, unit mismatch, time skew, and unconfigured policy', () => {
  // Exact 7000 bps (70.00%) => WITHIN_CONCENTRATION_POLICY
  const exact70 = evaluateWarehouseIntelligence(
    {
      assessmentId: 'whi-70',
      tenantId: TENANT_A,
      warehouses: [
        {
          warehouseId: WH_1,
          tenantId: TENANT_A,
          evidenceAvailability: EvidenceAvailabilityState.Present,
          products: [
            {
              warehouseId: WH_1,
              productId: PROD_1,
              baseUnitId: UNIT_KG,
              scopeLevel: 'warehouse',
              p36AvailabilitySnapshot: makeP36(WH_1, '70000'),
            },
          ],
        },
        {
          warehouseId: WH_2,
          tenantId: TENANT_A,
          evidenceAvailability: EvidenceAvailabilityState.Present,
          products: [
            {
              warehouseId: WH_2,
              productId: PROD_1,
              baseUnitId: UNIT_KG,
              scopeLevel: 'warehouse',
              p36AvailabilitySnapshot: makeP36(WH_2, '30000'),
            },
          ],
        },
      ],
      policy: DEFAULT_POLICY,
    },
    { trustedTenantContext: TRUSTED_CTX_A, warehouseAccessGrant: GRANT_ALL, referenceTime: REF_TIME },
  );
  assert.equal(exact70.ok, true);
  assert.equal(exact70.summary?.distributionAssessments[0].status, 'WITHIN_CONCENTRATION_POLICY');
  assert.equal(exact70.summary?.distributionAssessments[0].maxWarehouseShareBps, 7000);

  // 8000 bps > 7000 bps => HIGH_CONCENTRATION
  const high80 = evaluateWarehouseIntelligence(
    {
      assessmentId: 'whi-80',
      tenantId: TENANT_A,
      warehouses: [
        {
          warehouseId: WH_1,
          tenantId: TENANT_A,
          evidenceAvailability: EvidenceAvailabilityState.Present,
          products: [
            {
              warehouseId: WH_1,
              productId: PROD_1,
              baseUnitId: UNIT_KG,
              scopeLevel: 'warehouse',
              p36AvailabilitySnapshot: makeP36(WH_1, '80000'),
            },
          ],
        },
        {
          warehouseId: WH_2,
          tenantId: TENANT_A,
          evidenceAvailability: EvidenceAvailabilityState.Present,
          products: [
            {
              warehouseId: WH_2,
              productId: PROD_1,
              baseUnitId: UNIT_KG,
              scopeLevel: 'warehouse',
              p36AvailabilitySnapshot: makeP36(WH_2, '20000'),
            },
          ],
        },
      ],
      policy: DEFAULT_POLICY,
    },
    { trustedTenantContext: TRUSTED_CTX_A, warehouseAccessGrant: GRANT_ALL, referenceTime: REF_TIME },
  );
  assert.equal(high80.ok, true);
  assert.equal(high80.summary?.distributionAssessments[0].status, 'HIGH_CONCENTRATION');
  assert.equal(high80.summary?.distributionAssessments[0].dominantWarehouseId, WH_1);
  assert.ok(high80.findings.some((f) => f.code === WarehouseRiskFindingCode.HighWarehouseConcentration));

  // Unit mismatch across warehouses => NOT_COMPARABLE_UNIT_MISMATCH
  const unitDiff = evaluateWarehouseIntelligence(
    {
      assessmentId: 'whi-udiff',
      tenantId: TENANT_A,
      warehouses: [
        {
          warehouseId: WH_1,
          tenantId: TENANT_A,
          evidenceAvailability: EvidenceAvailabilityState.Present,
          products: [
            {
              warehouseId: WH_1,
              productId: PROD_1,
              baseUnitId: UNIT_KG,
              scopeLevel: 'warehouse',
              p36AvailabilitySnapshot: makeP36(WH_1, '50000', { baseUnitId: UNIT_KG }),
            },
          ],
        },
        {
          warehouseId: WH_2,
          tenantId: TENANT_A,
          evidenceAvailability: EvidenceAvailabilityState.Present,
          products: [
            {
              warehouseId: WH_2,
              productId: PROD_1,
              baseUnitId: UNIT_L,
              scopeLevel: 'warehouse',
              p36AvailabilitySnapshot: makeP36(WH_2, '50000', { baseUnitId: UNIT_L }),
            },
          ],
        },
      ],
      policy: DEFAULT_POLICY,
    },
    { trustedTenantContext: TRUSTED_CTX_A, warehouseAccessGrant: GRANT_ALL, referenceTime: REF_TIME },
  );
  assert.equal(unitDiff.ok, true);
  assert.equal(unitDiff.summary?.distributionAssessments[0].status, 'NOT_COMPARABLE_UNIT_MISMATCH');
  assert.equal(unitDiff.summary?.distributionAssessments[0].totalComparableQuantity, null);

  // Time skew exceeded => NOT_COMPARABLE_TIME_SKEW
  const skewRes = evaluateWarehouseIntelligence(
    {
      assessmentId: 'whi-skew',
      tenantId: TENANT_A,
      warehouses: [
        {
          warehouseId: WH_1,
          tenantId: TENANT_A,
          evidenceAvailability: EvidenceAvailabilityState.Present,
          products: [
            {
              warehouseId: WH_1,
              productId: PROD_1,
              baseUnitId: UNIT_KG,
              scopeLevel: 'warehouse',
              p36AvailabilitySnapshot: makeP36(WH_1, '50000', { asOf: '2026-06-15T11:30:00Z' }),
            },
          ],
        },
        {
          warehouseId: WH_2,
          tenantId: TENANT_A,
          evidenceAvailability: EvidenceAvailabilityState.Present,
          products: [
            {
              warehouseId: WH_2,
              productId: PROD_1,
              baseUnitId: UNIT_KG,
              scopeLevel: 'warehouse',
              p36AvailabilitySnapshot: makeP36(WH_2, '50000', { asOf: '2026-06-15T06:00:00Z' }),
            },
          ],
        },
      ],
      policy: DEFAULT_POLICY,
    },
    { trustedTenantContext: TRUSTED_CTX_A, warehouseAccessGrant: GRANT_ALL, referenceTime: REF_TIME },
  );
  assert.equal(skewRes.ok, true);
  assert.equal(skewRes.summary?.distributionAssessments[0].status, 'NOT_COMPARABLE_TIME_SKEW');

  // Unconfigured policy => UNCONFIGURED_POLICY
  const unconf = evaluateWarehouseIntelligence(
    {
      assessmentId: 'whi-unconf',
      tenantId: TENANT_A,
      warehouses: [
        {
          warehouseId: WH_1,
          tenantId: TENANT_A,
          evidenceAvailability: EvidenceAvailabilityState.Present,
          products: [
            {
              warehouseId: WH_1,
              productId: PROD_1,
              baseUnitId: UNIT_KG,
              scopeLevel: 'warehouse',
              p36AvailabilitySnapshot: makeP36(WH_1, '50000'),
            },
          ],
        },
        {
          warehouseId: WH_2,
          tenantId: TENANT_A,
          evidenceAvailability: EvidenceAvailabilityState.Present,
          products: [
            {
              warehouseId: WH_2,
              productId: PROD_1,
              baseUnitId: UNIT_KG,
              scopeLevel: 'warehouse',
              p36AvailabilitySnapshot: makeP36(WH_2, '50000'),
            },
          ],
        },
      ],
      policy: null,
    },
    { trustedTenantContext: TRUSTED_CTX_A, warehouseAccessGrant: GRANT_ALL, referenceTime: REF_TIME },
  );
  assert.equal(unconf.ok, true);
  assert.equal(unconf.summary?.policyStatus, 'UNCONFIGURED');
  assert.equal(unconf.summary?.distributionAssessments[0].status, 'UNCONFIGURED_POLICY');
});

test('5. duplicate warehouse/product evidence, conflicting quantities, and BigInt overflow', () => {
  const dupWh = evaluateWarehouseIntelligence(
    {
      assessmentId: 'whi-dup-wh',
      tenantId: TENANT_A,
      warehouses: [
        { warehouseId: WH_1, tenantId: TENANT_A, evidenceAvailability: EvidenceAvailabilityState.Present, products: [] },
        { warehouseId: WH_1, tenantId: TENANT_A, evidenceAvailability: EvidenceAvailabilityState.Present, products: [] },
      ],
      policy: DEFAULT_POLICY,
    },
    { trustedTenantContext: TRUSTED_CTX_A, warehouseAccessGrant: GRANT_ALL, referenceTime: REF_TIME },
  );
  assert.equal(dupWh.ok, false);
  assert.ok(dupWh.findings.some((f) => f.code === WarehouseRiskFindingCode.DuplicateWarehouseEvidence));

  const dupProd = evaluateWarehouseIntelligence(
    {
      assessmentId: 'whi-dup-p',
      tenantId: TENANT_A,
      warehouses: [
        {
          warehouseId: WH_1,
          tenantId: TENANT_A,
          evidenceAvailability: EvidenceAvailabilityState.Present,
          products: [
            { warehouseId: WH_1, productId: PROD_1, baseUnitId: UNIT_KG, scopeLevel: 'warehouse' },
            { warehouseId: WH_1, productId: PROD_1, baseUnitId: UNIT_KG, scopeLevel: 'warehouse' },
          ],
        },
      ],
      policy: DEFAULT_POLICY,
    },
    { trustedTenantContext: TRUSTED_CTX_A, warehouseAccessGrant: GRANT_ALL, referenceTime: REF_TIME },
  );
  assert.equal(dupProd.ok, false);
  assert.ok(dupProd.findings.some((f) => f.code === WarehouseRiskFindingCode.DuplicateProductEvidence));

  // BigInt sum overflow across two warehouses
  const huge = (MAX_INVENTORY_SCALED_QUANTITY / 2n + 10n).toString();
  const ovRes = evaluateWarehouseIntelligence(
    {
      assessmentId: 'whi-ov',
      tenantId: TENANT_A,
      warehouses: [
        {
          warehouseId: WH_1,
          tenantId: TENANT_A,
          evidenceAvailability: EvidenceAvailabilityState.Present,
          products: [
            {
              warehouseId: WH_1,
              productId: PROD_1,
              baseUnitId: UNIT_KG,
              scopeLevel: 'warehouse',
              p36AvailabilitySnapshot: makeP36(WH_1, huge),
            },
          ],
        },
        {
          warehouseId: WH_2,
          tenantId: TENANT_A,
          evidenceAvailability: EvidenceAvailabilityState.Present,
          products: [
            {
              warehouseId: WH_2,
              productId: PROD_1,
              baseUnitId: UNIT_KG,
              scopeLevel: 'warehouse',
              p36AvailabilitySnapshot: makeP36(WH_2, huge),
            },
          ],
        },
      ],
      policy: DEFAULT_POLICY,
    },
    { trustedTenantContext: TRUSTED_CTX_A, warehouseAccessGrant: GRANT_ALL, referenceTime: REF_TIME },
  );
  assert.equal(ovRes.ok, false);
  assert.ok(ovRes.findings.some((f) => f.code === WarehouseRiskFindingCode.ArithmeticOverflow));
});

test('6. reuse of P3.8.4–P3.8.6 assessments without duplicate math + low-stock-without-demand safeguard', () => {
  const dmdEv = validateDemandEvidence(
    {
      schemaVersion: DEMAND_INTELLIGENCE_SCHEMA_VERSION,
      evidenceId: 'dmd-wh1-1',
      tenantId: TENANT_A,
      productId: PROD_1,
      warehouseId: WH_1,
      baseUnitId: UNIT_KG,
      observationWindow: { startDate: '2026-06-08', endDate: '2026-06-14', timezone: 'UTC' },
      generatedAt: '2026-06-15T10:00:00Z',
      observations: ['2000', '2000', '2000', '2000', '2000', '2000', '2000'].map((q, i) => ({
        observationId: `o-${i}`,
        tenantId: TENANT_A,
        productId: PROD_1,
        warehouseId: WH_1,
        baseUnitId: UNIT_KG,
        period: { startDate: `2026-06-${String(8 + i).padStart(2, '0')}`, endDate: `2026-06-${String(8 + i).padStart(2, '0')}`, timezone: 'UTC' },
        semanticType: 'caller_supplied_historical_demand' as const,
        status: DemandPeriodStatus.Observed,
        quantity: { scaledInteger: q, scale: QUANTITY_SCALE },
        source: {
          sourceRefId: `ds-${i}`,
          sourceSystem: 'verified_sales_history',
          tenantId: TENANT_A,
          observedAt: '2026-06-15T10:00:00Z',
          condition: EvidenceCondition.Verified,
        },
        exclusionReason: null,
      })),
    },
    { trustedTenantContext: TRUSTED_CTX_A, warehouseAccessGrant: GRANT_ALL, verifiedProductIds: [PROD_1], referenceTime: REF_TIME },
  );
  assert.equal(dmdEv.ok, true);
  const dp = buildDemandProfile(dmdEv.evidence!, dmdEv.quality);
  assert.equal(dp.ok, true);

  const shRes = evaluateStockHealthAndRisk(
    {
      assessmentId: 'sh-wh1-1',
      tenantId: TENANT_A,
      productId: PROD_1,
      warehouseId: WH_1,
      baseUnitId: UNIT_KG,
      p36AvailabilitySnapshot: makeP36(WH_1, '100000'),
      demandProfile: dp.profile!,
      policy: {
        policyId: 'sh-p1',
        policyVersion: 'v1',
        criticalDaysThresholdScaled: '3000',
        lowDaysThresholdScaled: '7000',
        watchDaysThresholdScaled: '14000',
      },
    },
    { trustedTenantContext: TRUSTED_CTX_A, warehouseAccessGrant: GRANT_ALL, referenceTime: REF_TIME },
  );
  assert.equal(shRes.ok, true);

  const expRes = evaluateExpiryAndBatchRisk(
    {
      assessmentId: 'exp-wh1-1',
      tenantId: TENANT_A,
      productId: PROD_1,
      warehouseId: WH_1,
      baseUnitId: UNIT_KG,
      evaluationDate: '2026-06-15',
      batches: [
        {
          batchId: 'b-1' as BatchId,
          tenantId: TENANT_A,
          productId: PROD_1,
          warehouseId: WH_1,
          baseUnitId: UNIT_KG,
          lifecycleStatus: BatchLifecycleStatus.Active,
          expiryDate: '2026-06-10',
          source: {
            sourceRefId: 'es-1',
            sourceSystem: 'batch_projection',
            tenantId: TENANT_A,
            observedAt: '2026-06-15T10:00:00Z',
            condition: EvidenceCondition.Verified,
          },
        },
      ],
      policy: {
        policyId: 'ep-1',
        policyVersion: 'v1',
        expiryBoundaryPolicy: ExpiryBoundaryPolicy.OnOrAfter,
        nearExpiryThresholdDays: 30,
      },
    },
    { trustedTenantContext: TRUSTED_CTX_A, warehouseAccessGrant: GRANT_ALL, referenceTime: REF_TIME },
  );
  assert.equal(expRes.ok, true);

  const dseRes = evaluateDeadStockAndExcessInventory(
    {
      assessmentId: 'dse-wh1-1',
      tenantId: TENANT_A,
      productId: PROD_1,
      warehouseId: WH_1,
      baseUnitId: UNIT_KG,
      evaluationDate: '2026-06-15',
      stockHealthAssessment: shRes.assessment!,
      expiryRiskAssessment: expRes.assessment!,
      policy: {
        policyId: 'dse-p1',
        policyVersion: 'v1',
        deadStockInactivityThresholdDays: 90,
        excessCoverageThresholdDaysScaled: '30000',
      },
    },
    { trustedTenantContext: TRUSTED_CTX_A, warehouseAccessGrant: GRANT_ALL, referenceTime: REF_TIME },
  );
  assert.equal(dseRes.ok, true);

  const combined = evaluateWarehouseIntelligence(
    {
      assessmentId: 'whi-reuse',
      tenantId: TENANT_A,
      warehouses: [
        {
          warehouseId: WH_1,
          tenantId: TENANT_A,
          evidenceAvailability: EvidenceAvailabilityState.Present,
          products: [
            {
              warehouseId: WH_1,
              productId: PROD_1,
              baseUnitId: UNIT_KG,
              scopeLevel: 'warehouse',
              stockHealthAssessment: shRes.assessment!,
              expiryRiskAssessment: expRes.assessment!,
              deadStockExcessAssessment: dseRes.assessment!,
            },
          ],
        },
      ],
      policy: DEFAULT_POLICY,
    },
    { trustedTenantContext: TRUSTED_CTX_A, warehouseAccessGrant: GRANT_ALL, referenceTime: REF_TIME },
  );
  assert.equal(combined.ok, true);
  const w1 = combined.summary!.warehouseAssessments[0];
  assert.equal(w1.healthStatus, 'CRITICAL_RISK'); // from P3.8.5 expired batch
  assert.equal(w1.expiryRiskProductCount, 1);
  assert.equal(w1.excessStockProductCount, 1);
  assert.equal(w1.productSummaries[0].isReusedWithoutRecalculation, true);

  // Low stock without supported demand must NOT label warehouse unhealthy
  const lowNoDemandSh = {
    ...shRes.assessment!,
    healthStatus: 'LOW' as const,
    coverage: { ...shRes.assessment!.coverage, demandBasis: 'none' as const },
  };
  const lowGuard = evaluateWarehouseIntelligence(
    {
      assessmentId: 'whi-low-nodmd',
      tenantId: TENANT_A,
      warehouses: [
        {
          warehouseId: WH_1,
          tenantId: TENANT_A,
          evidenceAvailability: EvidenceAvailabilityState.Present,
          products: [
            {
              warehouseId: WH_1,
              productId: PROD_1,
              baseUnitId: UNIT_KG,
              scopeLevel: 'warehouse',
              stockHealthAssessment: lowNoDemandSh,
            },
          ],
        },
      ],
      policy: DEFAULT_POLICY,
    },
    { trustedTenantContext: TRUSTED_CTX_A, warehouseAccessGrant: GRANT_ALL, referenceTime: REF_TIME },
  );
  assert.equal(lowGuard.ok, true);
  assert.equal(lowGuard.summary?.warehouseAssessments[0].healthStatus, 'WATCH_QUALIFIED');
  assert.equal(lowGuard.summary?.warehouseAssessments[0].lowStockWithoutDemandCount, 1);
  assert.ok(lowGuard.findings.some((f) => f.code === WarehouseRiskFindingCode.LowStockWithoutDemandContext));
});

test('7. determinism under shuffled input order, unsafe objects, deep freeze, and JSON safety', () => {
  const wh1Entry = {
    warehouseId: WH_1,
    tenantId: TENANT_A,
    evidenceAvailability: EvidenceAvailabilityState.Present,
    products: [
      { warehouseId: WH_1, productId: PROD_2, baseUnitId: UNIT_KG, scopeLevel: 'warehouse' as const, p36AvailabilitySnapshot: makeP36(WH_1, '40000', { productId: PROD_2 }) },
      { warehouseId: WH_1, productId: PROD_1, baseUnitId: UNIT_KG, scopeLevel: 'warehouse' as const, p36AvailabilitySnapshot: makeP36(WH_1, '60000', { productId: PROD_1 }) },
    ],
  };
  const wh2Entry = {
    warehouseId: WH_2,
    tenantId: TENANT_A,
    evidenceAvailability: EvidenceAvailabilityState.Present,
    products: [
      { warehouseId: WH_2, productId: PROD_1, baseUnitId: UNIT_KG, scopeLevel: 'warehouse' as const, p36AvailabilitySnapshot: makeP36(WH_2, '40000', { productId: PROD_1 }) },
    ],
  };
  const rA = evaluateWarehouseIntelligence(
    { assessmentId: 'whi-det', tenantId: TENANT_A, warehouses: [wh2Entry, wh1Entry], policy: DEFAULT_POLICY },
    { trustedTenantContext: TRUSTED_CTX_A, warehouseAccessGrant: GRANT_ALL, referenceTime: REF_TIME },
  );
  const rB = evaluateWarehouseIntelligence(
    { assessmentId: 'whi-det', tenantId: TENANT_A, warehouses: [wh1Entry, wh2Entry], policy: DEFAULT_POLICY },
    { trustedTenantContext: TRUSTED_CTX_A, warehouseAccessGrant: GRANT_ALL, referenceTime: REF_TIME },
  );
  assert.equal(rA.ok, true);
  assert.equal(rB.ok, true);
  assert.equal(Object.isFrozen(rA.summary), true);
  assert.equal(Object.isFrozen(rA.summary!.warehouseAssessments), true);
  assert.equal(
    JSON.stringify(serializeWarehouseIntelligenceForJson(rA.summary!)),
    JSON.stringify(serializeWarehouseIntelligenceForJson(rB.summary!)),
  );

  // Getter trap (never invoked)
  let called = false;
  const evil: Record<string, unknown> = { assessmentId: 'whi-evil', tenantId: TENANT_A };
  Object.defineProperty(evil, 'warehouses', {
    enumerable: true,
    get() {
      called = true;
      return [];
    },
  });
  const getterRes = evaluateWarehouseIntelligence(evil, {
    trustedTenantContext: TRUSTED_CTX_A,
    warehouseAccessGrant: GRANT_ALL,
    referenceTime: REF_TIME,
  });
  assert.equal(getterRes.ok, false);
  assert.equal(called, false);
  assert.ok(getterRes.findings.some((f) => f.code === WarehouseRiskFindingCode.UnsafeObjectStructure));

  // Prototype pollution key
  const protoInput = JSON.parse(
    `{"__proto__":{"polluted":true},"assessmentId":"whi-proto","tenantId":"${TENANT_A}","warehouses":[]}`,
  );
  const protoRes = evaluateWarehouseIntelligence(protoInput, {
    trustedTenantContext: TRUSTED_CTX_A,
    warehouseAccessGrant: GRANT_ALL,
    referenceTime: REF_TIME,
  });
  assert.equal(protoRes.ok, false);
  assert.ok(protoRes.findings.some((f) => f.code === WarehouseRiskFindingCode.PrototypePollutionKey));
});

test('8. stale, incomplete, conflicting P3.6 vs P3.8.2, untrusted provenance, and non-plain Date rejection', () => {
  // Stale P3.6 snapshot (> 24h older than REF_TIME)
  const staleRes = evaluateWarehouseIntelligence(
    {
      assessmentId: 'whi-stale',
      tenantId: TENANT_A,
      warehouses: [
        {
          warehouseId: WH_1,
          tenantId: TENANT_A,
          evidenceAvailability: EvidenceAvailabilityState.Present,
          products: [
            {
              warehouseId: WH_1,
              productId: PROD_1,
              baseUnitId: UNIT_KG,
              scopeLevel: 'warehouse',
              p36AvailabilitySnapshot: makeP36(WH_1, '50000', { asOf: '2026-06-13T10:00:00Z' }),
            },
          ],
        },
      ],
      policy: DEFAULT_POLICY,
    },
    { trustedTenantContext: TRUSTED_CTX_A, warehouseAccessGrant: GRANT_ALL, referenceTime: REF_TIME },
  );
  assert.equal(staleRes.ok, true);
  assert.ok(staleRes.findings.some((f) => f.code === WarehouseRiskFindingCode.StaleWarehouseEvidence));
  assert.equal(staleRes.summary?.warehouseAssessments[0].dataQualityStatus, 'STALE');

  // Incomplete P3.6 snapshot
  const incompleteRes = evaluateWarehouseIntelligence(
    {
      assessmentId: 'whi-incomplete',
      tenantId: TENANT_A,
      warehouses: [
        {
          warehouseId: WH_1,
          tenantId: TENANT_A,
          evidenceAvailability: EvidenceAvailabilityState.Present,
          products: [
            {
              warehouseId: WH_1,
              productId: PROD_1,
              baseUnitId: UNIT_KG,
              scopeLevel: 'warehouse',
              p36AvailabilitySnapshot: makeP36(WH_1, '50000', {
                completeness: { isComplete: false, status: 'partial' },
              }),
            },
          ],
        },
      ],
      policy: DEFAULT_POLICY,
    },
    { trustedTenantContext: TRUSTED_CTX_A, warehouseAccessGrant: GRANT_ALL, referenceTime: REF_TIME },
  );
  assert.equal(incompleteRes.ok, true);
  assert.ok(incompleteRes.findings.some((f) => f.code === WarehouseRiskFindingCode.IncompleteWarehouseEvidence));

  // Conflicting P3.6 vs P3.8.2 warehouse-scoped snapshots
  const p382Good = validateAndNormalizeInventoryEvidenceSnapshot(
    {
      schemaVersion: INVENTORY_EVIDENCE_SCHEMA_VERSION,
      snapshotId: 'snap-wh1-conflict',
      tenantId: TENANT_A,
      productId: PROD_1,
      warehouseId: WH_1,
      isBatchTracked: false,
      generatedAt: '2026-06-15T11:30:00Z',
      observationWindow: null,
      entries: [
        {
          category: SupportedEvidenceCategory.AvailableQuantity,
          availability: EvidenceAvailabilityState.Present,
          value: { scaledInteger: '90000', scale: QUANTITY_SCALE },
          source: {
            sourceRefId: 'wh1-src-conf',
            sourceSystem: 'warehouse_availability_planning',
            sourceRevision: 'r1',
            tenantId: TENANT_A,
            observedAt: '2026-06-15T11:30:00Z',
            condition: EvidenceCondition.Verified,
          },
          note: null,
        },
      ],
    },
    {
      trustedTenantContext: TRUSTED_CTX_A,
      verifiedProductIds: [PROD_1],
      warehouseAccessGrant: GRANT_ALL,
      referenceTime: REF_TIME,
    },
  );
  assert.equal(p382Good.ok, true);
  assert.ok(p382Good.snapshot);

  const conflictRes = evaluateWarehouseIntelligence(
    {
      assessmentId: 'whi-conflict',
      tenantId: TENANT_A,
      warehouses: [
        {
          warehouseId: WH_1,
          tenantId: TENANT_A,
          evidenceAvailability: EvidenceAvailabilityState.Present,
          products: [
            {
              warehouseId: WH_1,
              productId: PROD_1,
              baseUnitId: UNIT_KG,
              scopeLevel: 'warehouse',
              p36AvailabilitySnapshot: makeP36(WH_1, '50000'),
              inventoryEvidence: { snapshot: p382Good.snapshot, quality: p382Good.quality },
            },
          ],
        },
      ],
      policy: DEFAULT_POLICY,
    },
    { trustedTenantContext: TRUSTED_CTX_A, warehouseAccessGrant: GRANT_ALL, referenceTime: REF_TIME },
  );
  assert.equal(conflictRes.ok, false);
  assert.ok(conflictRes.findings.some((f) => f.code === WarehouseRiskFindingCode.ConflictingEvidence));

  // Untrusted provenance (manual_guess) in P3.8.2 evidence
  const p382Untrusted = validateAndNormalizeInventoryEvidenceSnapshot(
    {
      schemaVersion: INVENTORY_EVIDENCE_SCHEMA_VERSION,
      snapshotId: 'snap-wh1-untrusted',
      tenantId: TENANT_A,
      productId: PROD_1,
      warehouseId: WH_1,
      isBatchTracked: false,
      generatedAt: '2026-06-15T11:30:00Z',
      observationWindow: null,
      entries: [
        {
          category: SupportedEvidenceCategory.AvailableQuantity,
          availability: EvidenceAvailabilityState.Present,
          value: { scaledInteger: '50000', scale: QUANTITY_SCALE },
          source: {
            sourceRefId: 'wh1-src-guess',
            sourceSystem: 'manual_guess',
            sourceRevision: 'r1',
            tenantId: TENANT_A,
            observedAt: '2026-06-15T11:30:00Z',
            condition: EvidenceCondition.Verified,
          },
          note: null,
        },
      ],
    },
    {
      trustedTenantContext: TRUSTED_CTX_A,
      verifiedProductIds: [PROD_1],
      warehouseAccessGrant: GRANT_ALL,
      referenceTime: REF_TIME,
    },
  );
  assert.equal(p382Untrusted.ok, true);
  assert.ok(p382Untrusted.snapshot);

  const untrustedProvRes = evaluateWarehouseIntelligence(
    {
      assessmentId: 'whi-untrusted-prov',
      tenantId: TENANT_A,
      warehouses: [
        {
          warehouseId: WH_1,
          tenantId: TENANT_A,
          evidenceAvailability: EvidenceAvailabilityState.Present,
          products: [
            {
              warehouseId: WH_1,
              productId: PROD_1,
              baseUnitId: UNIT_KG,
              scopeLevel: 'warehouse',
              inventoryEvidence: { snapshot: p382Untrusted.snapshot, quality: p382Untrusted.quality },
            },
          ],
        },
      ],
      policy: DEFAULT_POLICY,
    },
    { trustedTenantContext: TRUSTED_CTX_A, warehouseAccessGrant: GRANT_ALL, referenceTime: REF_TIME },
  );
  assert.equal(untrustedProvRes.ok, false);
  assert.ok(
    untrustedProvRes.findings.some((f) => f.code === WarehouseRiskFindingCode.UntrustedAvailabilityProvenance),
  );

  // Non-plain Date object inside input rejected safely
  const dateObjRes = evaluateWarehouseIntelligence(
    {
      assessmentId: 'whi-date',
      tenantId: TENANT_A,
      warehouses: [
        {
          warehouseId: WH_1,
          tenantId: TENANT_A,
          evidenceAvailability: EvidenceAvailabilityState.Present,
          asOf: new Date('2026-06-15T11:30:00Z') as unknown as string,
          products: [],
        },
      ],
      policy: DEFAULT_POLICY,
    },
    { trustedTenantContext: TRUSTED_CTX_A, warehouseAccessGrant: GRANT_ALL, referenceTime: REF_TIME },
  );
  assert.equal(dateObjRes.ok, false);
  assert.ok(dateObjRes.findings.some((f) => f.code === WarehouseRiskFindingCode.UnsafeObjectStructure));
});

