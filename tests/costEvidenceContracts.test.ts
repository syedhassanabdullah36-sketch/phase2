/**
 * P3.9.2 — Adversarial & Contract Verification Test Suite for
 * `src/shared/costEvidenceContracts.ts`.
 *
 * Tests real contract behavior directly with zero mocks hiding validation logic.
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
  CostEvidenceFindingCode,
  MAX_COST_PAISA,
  MAX_NEUTRAL_DECIMAL_FRACTIONAL_DIGITS,
  MAX_NEUTRAL_DECIMAL_INTEGER_DIGITS,
  SUPPORTED_COST_CURRENCY,
  TaxRecoverabilityStatus,
  normalizeNeutralExactDecimalRate,
  normalizePaisaEvidenceAmount,
  parseNeutralDecimalToBigIntParts,
  parsePaisaFromCostEvidence,
  serializeCostEvidenceForJson,
  validateAndNormalizeCostEvidenceSnapshot,
} from '../src/shared/costEvidenceContracts.ts';

const TENANT_A = 'tenant-cost-alpha' as TenantId;
const TENANT_B = 'tenant-cost-beta' as TenantId;
const WH_1 = asWarehouseId('wh-cost-north');
const WH_2 = asWarehouseId('wh-cost-south');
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
    sourceRefId: 'src-cost-001',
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

function makeBaseSnapshot(overrides: Record<string, unknown> = {}) {
  return {
    schemaVersion: COST_EVIDENCE_SCHEMA_VERSION,
    snapshotId: 'csnap-001',
    tenantId: TENANT_A,
    currency: SUPPORTED_COST_CURRENCY,
    warehouseId: WH_1,
    capturedAt: OBS_TIME,
    supplierInvoices: [
      {
        invoiceRefId: 'inv-001',
        supplierId: 'sup-001',
        invoiceNumber: 'INV-2026-0001',
        invoiceDate: '2026-12-23',
        currency: 'PKR',
        totalAmount: {
          availability: CostEvidenceAvailabilityState.Present,
          value: { paisaInteger: '12345678', currency: 'PKR' },
        },
        warehouseId: WH_1,
        source: makeSource({ sourceRefId: 'src-inv-1' }),
      },
    ],
    purchaseLines: [
      {
        lineId: 'line-001',
        supplierInvoiceRefId: 'inv-001',
        supplierId: 'sup-001',
        linkage: {
          productId: 'prod-rice-5kg',
          baseUnitId: 'unit-bag',
          batchId: 'BATCH-2026-01',
          warehouseId: WH_1,
          inventoryTransactionId: 'itx-001',
          stockMovementId: 'smv-001',
        },
        currency: 'PKR',
        paidQuantity: {
          availability: CostEvidenceAvailabilityState.Present,
          value: { scaledInteger: '100000', scale: QUANTITY_SCALE },
        },
        extendedLineAmount: {
          availability: CostEvidenceAvailabilityState.Present,
          value: { paisaInteger: '12345678', currency: 'PKR' },
        },
        unitCostRate: {
          availability: CostEvidenceAvailabilityState.Present,
          value: '1234.56789012345', // MUST NOT round to paisa!
        },
        source: makeSource({ sourceRefId: 'src-line-1' }),
      },
    ],
    freightHandling: [
      {
        componentId: 'frt-001',
        componentKind: 'freight',
        currency: 'PKR',
        amount: {
          availability: CostEvidenceAvailabilityState.Present,
          value: { paisaInteger: '500000', currency: 'PKR' },
        },
        linkedInvoiceRefIds: ['inv-001'],
        linkedPurchaseLineIds: ['line-001'],
        warehouseId: WH_1,
        source: makeSource({ sourceRefId: 'src-frt-1' }),
      },
    ],
    discountsRebates: [
      {
        discountId: 'disc-001',
        discountKind: 'on_invoice_trade_discount',
        timing: 'ON_INVOICE',
        currency: 'PKR',
        amount: {
          availability: CostEvidenceAvailabilityState.Present,
          value: { paisaInteger: '25000', currency: 'PKR' },
        },
        rateRaw: {
          availability: CostEvidenceAvailabilityState.Present,
          value: '2.5025',
        },
        linkedInvoiceRefIds: ['inv-001'],
        linkedPurchaseLineIds: ['line-001'],
        supplierId: 'sup-001',
        warehouseId: WH_1,
        source: makeSource({ sourceRefId: 'src-disc-1' }),
      },
    ],
    freeGoodsSchemes: [
      {
        schemeId: 'sch-001',
        schemeRefCode: 'BUY-100-GET-10',
        linkage: {
          productId: 'prod-rice-5kg',
          baseUnitId: 'unit-bag',
          batchId: 'BATCH-2026-01',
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
        linkedPurchaseLineIds: ['line-001'],
        source: makeSource({ sourceRefId: 'src-sch-1' }),
      },
    ],
    taxComponents: [
      {
        taxComponentId: 'tax-001',
        taxKind: 'gst',
        currency: 'PKR',
        amount: {
          availability: CostEvidenceAvailabilityState.Present,
          value: { paisaInteger: '180000', currency: 'PKR' },
        },
        rateRaw: {
          availability: CostEvidenceAvailabilityState.Present,
          value: '18',
        },
        recoverabilityStatus: TaxRecoverabilityStatus.Recoverable,
        authorityOrRuleRef: 'caller-rule-gst-18',
        linkedInvoiceRefIds: ['inv-001'],
        linkedPurchaseLineIds: ['line-001'],
        warehouseId: WH_1,
        source: makeSource({ sourceRefId: 'src-tax-1' }),
      },
    ],
    ...overrides,
  };
}

test('1. valid full snapshot preserves exact precision, non-claims, immutability, determinism & JSON safety', () => {
  const raw = makeBaseSnapshot();
  const cloneBefore = JSON.stringify(raw);

  const res = validateAndNormalizeCostEvidenceSnapshot(raw, {
    trustedTenantContext: TRUSTED_A,
    warehouseAccessGrant: GRANT_WH1,
    referenceTime: REF_TIME,
    maxAgeMs: 3_600_000,
  });

  assert.equal(JSON.stringify(raw), cloneBefore, 'Input must never be mutated');
  assert.equal(res.ok, true, JSON.stringify(res.findings));
  assert.ok(res.snapshot);
  assert.equal(res.snapshot.tenantId, TENANT_A);
  assert.equal(res.snapshot.tenantIdentitySource, 'auth_token');
  assert.equal(res.snapshot.currency, 'PKR');
  assert.equal(res.quality.freshness.status, 'FRESH');
  assert.equal(res.quality.status, 'QUALIFIED'); // unconfigured free-goods scheme policy

  // Exact unit cost NEVER rounded to paisa
  const uc = res.snapshot.purchaseLines[0].unitCostRate.value!;
  assert.equal(uc.raw, '1234.56789012345');
  assert.equal(uc.canonicalDecimal, '1234.56789012345');
  assert.equal(uc.fractionalDigitCount, 11);
  assert.equal(uc.precisionStatus, 'EXACT_RAW_UNROUNDED_SCALE_UNRESOLVED');

  // Free goods never selects a cost-treatment policy
  assert.equal(res.snapshot.freeGoodsSchemes[0].costTreatmentPolicyStatus, 'UNCONFIGURED_POLICY');
  assert.equal(res.snapshot.freeGoodsSchemes[0].freeQuantity.value?.scaledInteger, '10000');

  // Non-claims strictly enforced
  assert.equal(res.nonClaims.isAccountingPolicyRatified, false);
  assert.equal(res.nonClaims.costingMethodSelected, null);
  assert.equal(res.nonClaims.unitCostPrecisionScaleSelected, false);
  assert.equal(res.nonClaims.isAllocationPerformed, false);
  assert.equal(res.nonClaims.isRoundingPerformed, false);
  assert.equal(res.nonClaims.isValuationResult, false);
  assert.equal(res.nonClaims.isCogsOrMarginCalculation, false);
  assert.equal(res.nonClaims.isTaxDeterminationOrAdvice, false);
  assert.equal(res.nonClaims.isPersisted, false);
  assert.equal(res.nonClaims.isIdempotencyBacked, false);
  assert.equal(res.nonClaims.isFinancialPosting, false);
  assert.equal(res.nonClaims.warehousePostingEnabled, false);
  assert.equal(res.nonClaims.aiAuthorityLevel, AiAuthorityLevel.AdvisoryOnly);

  // Deep freeze & JSON round-trip
  assert.equal(Object.isFrozen(res.snapshot), true);
  assert.equal(Object.isFrozen(res.snapshot.purchaseLines[0]), true);
  const serialized = JSON.stringify(serializeCostEvidenceForJson(res.snapshot));
  assert.equal(JSON.parse(serialized).purchaseLines[0].unitCostRate.value.raw, '1234.56789012345');
});

test('2. exact precision round-trips, malformed values, unsafe numbers & overflow/bounds', () => {
  // Exact paisa round-trip near signed 64-bit BIGINT max
  const maxStr = MAX_COST_PAISA.toString();
  const pOk = normalizePaisaEvidenceAmount({ paisaInteger: maxStr, currency: 'PKR' });
  assert.equal(pOk.valid, true);
  if (pOk.valid) {
    assert.equal(parsePaisaFromCostEvidence(pOk.value), MAX_COST_PAISA);
  }

  // Overflow by 1n
  const pOver = normalizePaisaEvidenceAmount({
    paisaInteger: (MAX_COST_PAISA + 1n).toString(),
    currency: 'PKR',
  });
  assert.equal(pOver.valid, false);
  if (!pOver.valid) assert.equal(pOver.code, CostEvidenceFindingCode.PaisaOverflow);

  // Unsafe JS numbers, floats, whitespace, negatives, wrong scale
  assert.equal(normalizePaisaEvidenceAmount(12345).valid, false);
  assert.equal(normalizePaisaEvidenceAmount({ paisaInteger: 123.45, currency: 'PKR' }).valid, false);
  assert.equal(normalizePaisaEvidenceAmount({ paisaInteger: '12.34', currency: 'PKR' }).valid, false);
  assert.equal(normalizePaisaEvidenceAmount({ paisaInteger: ' 100', currency: 'PKR' }).valid, false);
  assert.equal(normalizePaisaEvidenceAmount({ paisaInteger: '-100', currency: 'PKR' }).valid, false);
  assert.equal(
    normalizePaisaEvidenceAmount({ paisaInteger: '100', currency: 'PKR', scale: 1000 }).valid,
    false,
  );

  // Neutral decimal rate exact BigInt round-trip (zero rounding to paisa!)
  const rOk = normalizeNeutralExactDecimalRate('0.0000012500');
  assert.equal(rOk.valid, true);
  if (rOk.valid) {
    assert.equal(rOk.value.raw, '0.0000012500');
    assert.equal(rOk.value.canonicalDecimal, '0.00000125');
    const parts = parseNeutralDecimalToBigIntParts(rOk.value);
    assert.equal(parts.scaledBigInt, 125n);
    assert.equal(parts.fractionalDigitCount, 8);
  }

  // Rejects floats, scientific notation, commas, whitespace, negative, and digit bounds
  assert.equal(normalizeNeutralExactDecimalRate(12.34).valid, false);
  assert.equal(normalizeNeutralExactDecimalRate('1e-5').valid, false);
  assert.equal(normalizeNeutralExactDecimalRate('1,000.50').valid, false);
  assert.equal(normalizeNeutralExactDecimalRate(' 1.5').valid, false);
  assert.equal(normalizeNeutralExactDecimalRate('-0.5').valid, false);
  assert.equal(
    normalizeNeutralExactDecimalRate('9'.repeat(MAX_NEUTRAL_DECIMAL_INTEGER_DIGITS + 1)).valid,
    false,
  );
  assert.equal(
    normalizeNeutralExactDecimalRate(`1.${'5'.repeat(MAX_NEUTRAL_DECIMAL_FRACTIONAL_DIGITS + 1)}`).valid,
    false,
  );
});

test('3. currency & unit mismatches fail closed without FX or unit conversion', () => {
  const usdSnap = makeBaseSnapshot({ currency: 'USD' });
  const r1 = validateAndNormalizeCostEvidenceSnapshot(usdSnap, {
    trustedTenantContext: TRUSTED_A,
    warehouseAccessGrant: GRANT_WH1,
    referenceTime: REF_TIME,
  });
  assert.equal(r1.ok, false);
  assert.ok(r1.findings.some((f) => f.code === CostEvidenceFindingCode.UnsupportedCurrency));

  const unitMismatch = makeBaseSnapshot({
    freeGoodsSchemes: [
      {
        schemeId: 'sch-unit-mismatch',
        schemeRefCode: null,
        linkage: {
          productId: 'prod-rice-5kg',
          baseUnitId: 'unit-kg', // conflicts with purchase line unit-bag!
          batchId: null,
          warehouseId: WH_1,
          inventoryTransactionId: null,
          stockMovementId: null,
        },
        freeQuantity: {
          availability: CostEvidenceAvailabilityState.Present,
          value: { scaledInteger: '5000', scale: QUANTITY_SCALE },
        },
        triggerPaidQuantity: {
          availability: CostEvidenceAvailabilityState.NotProvided,
          value: null,
        },
        linkedPurchaseLineIds: ['line-001'],
        source: makeSource({ sourceRefId: 'src-sch-mm' }),
      },
    ],
  });
  const r2 = validateAndNormalizeCostEvidenceSnapshot(unitMismatch, {
    trustedTenantContext: TRUSTED_A,
    warehouseAccessGrant: GRANT_WH1,
    referenceTime: REF_TIME,
  });
  assert.equal(r2.ok, false);
  assert.ok(r2.findings.some((f) => f.code === CostEvidenceFindingCode.UnitMismatch));
});

test('4. tenant spoofing & MW-GAP-10 warehouse grant failures fail closed', () => {
  const raw = makeBaseSnapshot();

  const missingCtx = validateAndNormalizeCostEvidenceSnapshot(raw, {});
  assert.equal(missingCtx.ok, false);
  assert.ok(missingCtx.findings.some((f) => f.code === CostEvidenceFindingCode.MissingTenantContext));

  const untrusted = validateAndNormalizeCostEvidenceSnapshot(raw, {
    trustedTenantContext: UNTRUSTED_A,
    warehouseAccessGrant: GRANT_WH1,
  });
  assert.equal(untrusted.ok, false);
  assert.ok(untrusted.findings.some((f) => f.code === CostEvidenceFindingCode.UntrustedTenantContext));

  const spoofHeader = validateAndNormalizeCostEvidenceSnapshot(
    makeBaseSnapshot({ tenantId: TENANT_B }),
    { trustedTenantContext: TRUSTED_A, warehouseAccessGrant: GRANT_WH1 },
  );
  assert.equal(spoofHeader.ok, false);
  assert.ok(spoofHeader.findings.some((f) => f.code === CostEvidenceFindingCode.CrossTenantEvidence));

  const spoofNested = validateAndNormalizeCostEvidenceSnapshot(
    makeBaseSnapshot({
      freightHandling: [
        {
          componentId: 'frt-spoof',
          componentKind: 'freight',
          currency: 'PKR',
          amount: {
            availability: CostEvidenceAvailabilityState.Present,
            value: { paisaInteger: '100', currency: 'PKR' },
          },
          linkedInvoiceRefIds: [],
          linkedPurchaseLineIds: [],
          warehouseId: WH_1,
          source: makeSource({ sourceRefId: 'src-spoof', tenantId: TENANT_B }),
        },
      ],
    }),
    { trustedTenantContext: TRUSTED_A, warehouseAccessGrant: GRANT_WH1 },
  );
  assert.equal(spoofNested.ok, false);
  assert.ok(spoofNested.findings.some((f) => f.code === CostEvidenceFindingCode.CrossTenantEvidence));

  const noGrant = validateAndNormalizeCostEvidenceSnapshot(raw, {
    trustedTenantContext: TRUSTED_A,
    warehouseAccessGrant: GRANT_UNAVAILABLE,
  });
  assert.equal(noGrant.ok, false);
  assert.ok(
    noGrant.findings.some((f) => f.code === CostEvidenceFindingCode.UnverifiableWarehouseReference),
  );

  const wrongWh = validateAndNormalizeCostEvidenceSnapshot(
    makeBaseSnapshot({ warehouseId: WH_2 }),
    { trustedTenantContext: TRUSTED_A, warehouseAccessGrant: GRANT_WH1 },
  );
  assert.equal(wrongWh.ok, false);
  assert.ok(
    wrongWh.findings.some((f) => f.code === CostEvidenceFindingCode.UnauthorizedWarehouseReference),
  );
});

test('5. stale, future-dated, out-of-order timestamps & unverified provenance', () => {
  const staleRes = validateAndNormalizeCostEvidenceSnapshot(makeBaseSnapshot(), {
    trustedTenantContext: TRUSTED_A,
    warehouseAccessGrant: GRANT_WH1,
    referenceTime: REF_TIME,
    maxAgeMs: 60_000, // OBS_TIME is 30 min older -> STALE
  });
  assert.equal(staleRes.ok, true);
  assert.equal(staleRes.quality.status, 'STALE');
  assert.equal(staleRes.quality.freshness.status, 'STALE');
  assert.ok(staleRes.quality.freshness.staleRecordCount >= 1);

  const futureRes = validateAndNormalizeCostEvidenceSnapshot(
    makeBaseSnapshot({
      freightHandling: [
        {
          componentId: 'frt-future',
          componentKind: 'handling',
          currency: 'PKR',
          amount: {
            availability: CostEvidenceAvailabilityState.Present,
            value: { paisaInteger: '1000', currency: 'PKR' },
          },
          linkedInvoiceRefIds: [],
          linkedPurchaseLineIds: [],
          warehouseId: WH_1,
          source: makeSource({
            sourceRefId: 'src-fut',
            observedAt: '2026-12-23T15:00:00.000Z',
            effectiveAt: '2026-12-23T14:00:00.000Z',
            recordedAt: '2026-12-23T13:00:00.000Z', // precedes effectiveAt
          }),
        },
      ],
    }),
    { trustedTenantContext: TRUSTED_A, warehouseAccessGrant: GRANT_WH1, referenceTime: REF_TIME },
  );
  assert.equal(futureRes.quality.freshness.status, 'FUTURE_DATED');
  assert.ok(futureRes.findings.some((f) => f.code === CostEvidenceFindingCode.TimestampOrderInvalid));
});

test('6. duplicate references vs conflicting evidence (no persistence/idempotency claims)', () => {
  const base = makeBaseSnapshot();
  const inv = base.supplierInvoices[0];

  const dupRes = validateAndNormalizeCostEvidenceSnapshot(
    makeBaseSnapshot({ supplierInvoices: [inv, inv] }),
    {
      trustedTenantContext: TRUSTED_A,
      warehouseAccessGrant: GRANT_WH1,
      referenceTime: REF_TIME,
      maxAgeMs: 3_600_000,
    },
  );
  assert.equal(dupRes.ok, true);
  assert.equal(dupRes.nonClaims.isIdempotencyBacked, false);
  assert.ok(dupRes.findings.some((f) => f.code === CostEvidenceFindingCode.DuplicateReference));

  const conflictInv = { ...inv, invoiceNumber: 'INV-CONFLICT-999' };
  const confRes = validateAndNormalizeCostEvidenceSnapshot(
    makeBaseSnapshot({ supplierInvoices: [inv, conflictInv] }),
    { trustedTenantContext: TRUSTED_A, warehouseAccessGrant: GRANT_WH1, referenceTime: REF_TIME },
  );
  assert.equal(confRes.ok, false);
  assert.equal(confRes.quality.status, 'CONFLICTING');
  assert.ok(confRes.findings.some((f) => f.code === CostEvidenceFindingCode.ConflictingEvidence));

  // Cross-record supplier mismatch between invoice and purchase line
  const line = base.purchaseLines[0];
  const supMismatch = validateAndNormalizeCostEvidenceSnapshot(
    makeBaseSnapshot({ purchaseLines: [{ ...line, supplierId: 'sup-other-999' }] }),
    { trustedTenantContext: TRUSTED_A, warehouseAccessGrant: GRANT_WH1, referenceTime: REF_TIME },
  );
  assert.equal(supMismatch.ok, false);
  assert.ok(supMismatch.findings.some((f) => f.code === CostEvidenceFindingCode.ConflictingEvidence));
});

test('7. explicit zero vs missing/unknown/not-provided/not-applicable & unknown tax recoverability', () => {
  const res = validateAndNormalizeCostEvidenceSnapshot(
    makeBaseSnapshot({
      freightHandling: [
        {
          componentId: 'frt-zero',
          componentKind: 'freight',
          currency: 'PKR',
          amount: {
            availability: CostEvidenceAvailabilityState.Present,
            value: { paisaInteger: '0', currency: 'PKR' }, // explicit zero!
          },
          linkedInvoiceRefIds: ['inv-001'],
          linkedPurchaseLineIds: [],
          warehouseId: WH_1,
          source: makeSource({ sourceRefId: 'src-z' }),
        },
      ],
      discountsRebates: [
        {
          discountId: 'disc-miss',
          discountKind: 'off_invoice_rebate',
          timing: 'UNKNOWN',
          currency: 'PKR',
          amount: { availability: CostEvidenceAvailabilityState.Missing, value: null },
          rateRaw: { availability: CostEvidenceAvailabilityState.Unknown, value: null },
          linkedInvoiceRefIds: [],
          linkedPurchaseLineIds: [],
          supplierId: null,
          warehouseId: null,
          source: makeSource({ sourceRefId: 'src-dm' }),
        },
      ],
      taxComponents: [
        {
          taxComponentId: 'tax-unk',
          taxKind: 'sales_tax',
          currency: 'PKR',
          amount: {
            availability: CostEvidenceAvailabilityState.NotProvided,
            value: null,
          },
          rateRaw: {
            availability: CostEvidenceAvailabilityState.NotApplicable,
            value: null,
          },
          recoverabilityStatus: TaxRecoverabilityStatus.Unknown,
          authorityOrRuleRef: null,
          linkedInvoiceRefIds: ['inv-001'],
          linkedPurchaseLineIds: [],
          warehouseId: null,
          source: makeSource({ sourceRefId: 'src-tunk' }),
        },
      ],
    }),
    {
      trustedTenantContext: TRUSTED_A,
      warehouseAccessGrant: GRANT_WH1,
      referenceTime: REF_TIME,
      maxAgeMs: 3_600_000,
    },
  );
  assert.equal(res.ok, true);
  assert.equal(res.quality.completeness.explicitZeroFieldCount, 1);
  assert.equal(res.quality.completeness.missingFieldCount, 1);
  assert.equal(res.quality.completeness.unknownFieldCount, 1);
  assert.equal(res.quality.completeness.notProvidedFieldCount, 1);
  assert.equal(res.quality.completeness.notApplicableFieldCount, 1);
  assert.equal(res.quality.completeness.unknownTaxRecoverabilityCount, 1);
  assert.equal(res.quality.status, 'INSUFFICIENT_DATA');
  assert.ok(res.findings.some((f) => f.code === CostEvidenceFindingCode.UnknownTaxRecoverability));

  // Reject value supplied when non-PRESENT
  const badNonPresent = validateAndNormalizeCostEvidenceSnapshot(
    makeBaseSnapshot({
      freightHandling: [
        {
          componentId: 'frt-bad',
          componentKind: 'freight',
          currency: 'PKR',
          amount: {
            availability: CostEvidenceAvailabilityState.Missing,
            value: { paisaInteger: '0', currency: 'PKR' },
          },
          linkedInvoiceRefIds: [],
          linkedPurchaseLineIds: [],
          warehouseId: null,
          source: makeSource({ sourceRefId: 'src-bnp' }),
        },
      ],
    }),
    { trustedTenantContext: TRUSTED_A, warehouseAccessGrant: GRANT_WH1 },
  );
  assert.equal(badNonPresent.ok, false);
  assert.ok(
    badNonPresent.findings.some(
      (f) => f.code === CostEvidenceFindingCode.UnexpectedValueForNonPresentState,
    ),
  );
});

test('8. prototype pollution, accessors, circular refs, oversized/deep collections', () => {
  const polluted = JSON.parse('{"__proto__":{"polluted":true}}') as Record<string, unknown>;
  const rProto = validateAndNormalizeCostEvidenceSnapshot(polluted, {
    trustedTenantContext: TRUSTED_A,
  });
  assert.equal(rProto.ok, false);
  assert.ok(rProto.findings.some((f) => f.code === CostEvidenceFindingCode.PrototypePollutionKey));

  const getterObj: Record<string, unknown> = {};
  Object.defineProperty(getterObj, 'schemaVersion', {
    enumerable: true,
    get() {
      throw new Error('getter invoked');
    },
  });
  const rGetter = validateAndNormalizeCostEvidenceSnapshot(getterObj, {
    trustedTenantContext: TRUSTED_A,
  });
  assert.equal(rGetter.ok, false);
  assert.ok(rGetter.findings.some((f) => f.code === CostEvidenceFindingCode.UnsafeObjectStructure));

  const circ: Record<string, unknown> = {};
  circ.self = circ;
  const rCirc = validateAndNormalizeCostEvidenceSnapshot(circ, {
    trustedTenantContext: TRUSTED_A,
  });
  assert.equal(rCirc.ok, false);
  assert.ok(rCirc.findings.some((f) => f.code === CostEvidenceFindingCode.UnsafeObjectStructure));

  const big = makeBaseSnapshot({
    freightHandling: Array.from({ length: 205 }, (_, i) => ({ componentId: `f-${i}` })),
  });
  const rBig = validateAndNormalizeCostEvidenceSnapshot(big, {
    trustedTenantContext: TRUSTED_A,
    warehouseAccessGrant: GRANT_WH1,
  });
  assert.equal(rBig.ok, false);
  assert.ok(rBig.findings.some((f) => f.code === CostEvidenceFindingCode.CollectionLimitExceeded));

  let deep: Record<string, unknown> = { leaf: true };
  for (let i = 0; i < 20; i += 1) deep = { child: deep };
  const rDeep = validateAndNormalizeCostEvidenceSnapshot(deep, {
    trustedTenantContext: TRUSTED_A,
  });
  assert.equal(rDeep.ok, false);
  assert.ok(rDeep.findings.some((f) => f.code === CostEvidenceFindingCode.StructureLimitExceeded));

  const rClass = validateAndNormalizeCostEvidenceSnapshot(new Date(), {
    trustedTenantContext: TRUSTED_A,
  });
  assert.equal(rClass.ok, false);
  assert.ok(rClass.findings.some((f) => f.code === CostEvidenceFindingCode.UnsafeObjectStructure));
});
