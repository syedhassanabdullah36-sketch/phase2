import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import type { ProductId } from '../src/shared/catalogue.ts';
import type { PackagingId, UnitId } from '../src/shared/catalogueTaxonomy.ts';
import { MAX_COST_PAISA, SUPPORTED_COST_CURRENCY } from '../src/shared/costEvidenceContracts.ts';
import { RoundingMode, asPaisa, parsePaisaFromMajor } from '../src/shared/money.ts';
import type { CommercialTermSnapshotId } from '../src/shared/partyCommercialProfileContracts.ts';
import { asScaledQuantity, parseScaledQuantity } from '../src/shared/quantity.ts';
import type { CustomerRelationshipId } from '../src/shared/relationshipLifecycleArchitectureContracts.ts';
import type { SalesOrderLineId, SalesPriceSnapshotId } from '../src/shared/salesOrderContracts.ts';
import {
  PricingErrorCode,
  SALES_PRICING_ENGINE_VERSION,
  calculateSalesPricing,
  verifyPricingSnapshot,
  type PricingCalculationRequest,
  type PricingLineInput,
} from '../src/shared/salesPricingEngine.ts';
import { ActorKind } from '../src/shared/security.ts';

function makeLine(overrides: Partial<PricingLineInput> = {}): PricingLineInput {
  return {
    salesOrderLineId: 'line-1' as SalesOrderLineId,
    lineNumber: 1,
    tenantId: 'tenant-1',
    productId: 'prod-1' as ProductId,
    baseUnitId: 'unit-pcs' as UnitId,
    packagingId: null,
    packagingConversionRatio: null,
    orderedQty: parseScaledQuantity('1.000'),
    unitListPricePaisa: parsePaisaFromMajor('100.00'),
    priceWindow: {
      validFromIso: '2026-01-01T00:00:00Z',
      validUntilIso: '2027-01-01T00:00:00Z',
    },
    currency: SUPPORTED_COST_CURRENCY,
    lineDiscounts: [],
    eligibleForOrderDiscount: true,
    ...overrides,
  };
}

function makeRequest(overrides: Partial<PricingCalculationRequest> = {}): PricingCalculationRequest {
  return {
    priceSnapshotId: 'psnap-1' as SalesPriceSnapshotId,
    actor: {
      actorId: 'user-1',
      actorKind: ActorKind.HumanUser,
      tenantId: 'tenant-1',
    },
    customer: {
      tenantId: 'tenant-1',
      customerRelationshipId: 'cust-rel-1' as CustomerRelationshipId,
      currency: SUPPORTED_COST_CURRENCY,
      effectiveAtIso: '2026-06-15T12:00:00Z',
      commercialTermSnapshotId: 'cterm-1' as CommercialTermSnapshotId,
    },
    policyMode: 'explicit_caller_simulation',
    simulationPolicy: {
      roundingMode: RoundingMode.HalfUp,
      discountStackingMode: 'ordered_additive',
      orderDiscountBasis: 'after_line_discounts',
    },
    taxMode: 'defer_null_unresolved_p6_od_04',
    lines: [makeLine()],
    orderDiscount: null,
    ...overrides,
  };
}

test('P6.08-01: Fails closed by default and ignores forged ownerRatificationClaim flags', () => {
  const defaultBlocked = calculateSalesPricing(
    makeRequest({ policyMode: undefined, ownerRatificationClaim: true }),
  );
  assert.equal(defaultBlocked.ok, false);
  assert.equal(defaultBlocked.status, 'BLOCKED_UNRESOLVED_POLICY');
  assert.equal(defaultBlocked.isPolicyRatified, false);
  assert.equal(defaultBlocked.isProductionAuthorized, false);
  assert.deepEqual(defaultBlocked.blockedDecisionIds, ['P6-OD-03']);

  const taxBlocked = calculateSalesPricing(
    makeRequest({ taxMode: 'compute_tax', ownerRatificationClaim: true }),
  );
  assert.equal(taxBlocked.ok, false);
  assert.equal(taxBlocked.status, 'BLOCKED_UNRESOLVED_POLICY');
  assert.deepEqual(taxBlocked.blockedDecisionIds, ['P6-OD-04']);
  assert.equal(taxBlocked.diagnostics[0].code, PricingErrorCode.TaxPolicyUnresolved);

  const simWithClaim = calculateSalesPricing(makeRequest({ ownerRatificationClaim: true }));
  assert.equal(simWithClaim.ok, true);
  if (simWithClaim.ok) {
    assert.equal(simWithClaim.isPolicyRatified, false);
    assert.equal(simWithClaim.isProductionAuthorized, false);
    assert.equal(simWithClaim.snapshot.policyReferences.callerRatificationClaimIgnored, true);
    assert.equal(simWithClaim.totalTaxPaisa, null);
    assert.equal(simWithClaim.grandTotalPaisa, null);
  }
});

test('P6.08-02: Unconditionally rejects AI actors (NO_AI)', () => {
  const res = calculateSalesPricing(
    makeRequest({
      actor: { actorId: 'ai-bot', actorKind: ActorKind.AiAgent, tenantId: 'tenant-1' },
    }),
  );
  assert.equal(res.ok, false);
  assert.equal(res.status, 'INVALID_INPUT');
  assert.equal(res.diagnostics[0].code, PricingErrorCode.AiActorForbidden);
});

test('P6.08-03: Exact BigInt line extensions, fractional quantities, rounding modes & single-round packaging ratio', () => {
  // 101 paisa * 0.500 = 50.5 paisa -> HALF_UP = 51n, FLOOR = 50n, TRUNC = 50n
  const halfUp = calculateSalesPricing(
    makeRequest({
      lines: [makeLine({ unitListPricePaisa: asPaisa(101n), orderedQty: asScaledQuantity(500n) })],
      simulationPolicy: {
        roundingMode: RoundingMode.HalfUp,
        discountStackingMode: 'single_only',
        orderDiscountBasis: 'after_line_discounts',
      },
    }),
  );
  const floor = calculateSalesPricing(
    makeRequest({
      lines: [makeLine({ unitListPricePaisa: asPaisa(101n), orderedQty: asScaledQuantity(500n) })],
      simulationPolicy: {
        roundingMode: RoundingMode.Floor,
        discountStackingMode: 'single_only',
        orderDiscountBasis: 'after_line_discounts',
      },
    }),
  );
  const trunc = calculateSalesPricing(
    makeRequest({
      lines: [makeLine({ unitListPricePaisa: asPaisa(101n), orderedQty: asScaledQuantity(500n) })],
      simulationPolicy: {
        roundingMode: RoundingMode.Trunc,
        discountStackingMode: 'single_only',
        orderDiscountBasis: 'after_line_discounts',
      },
    }),
  );

  assert.equal(halfUp.ok && halfUp.grossSubtotalPaisa, 51n);
  assert.equal(floor.ok && floor.grossSubtotalPaisa, 50n);
  assert.equal(trunc.ok && trunc.grossSubtotalPaisa, 50n);

  // Packaging ratio exact single-round: 100 paisa * 1.000 * (1 / 3) = 33.33 -> 33n;
  // 3.000 * (1 / 3) = EXACT 100n (zero intermediate rounding drift!)
  const exactPack = calculateSalesPricing(
    makeRequest({
      lines: [
        makeLine({
          packagingId: 'pkg-third' as PackagingId,
          packagingConversionRatio: { numerator: '1', denominator: '3' },
          orderedQty: parseScaledQuantity('3.000'),
          unitListPricePaisa: asPaisa(100n),
        }),
      ],
    }),
  );
  assert.equal(exactPack.ok, true);
  if (exactPack.ok) {
    assert.equal(exactPack.grossSubtotalPaisa, 100n);
    assert.equal(verifyPricingSnapshot(exactPack.snapshot).valid, true);
  }
});

test('P6.08-04: Discount stacking (single_only, ordered_additive, ordered_compound) works deterministically', () => {
  const twoRatioDiscounts = [
    {
      kind: 'exact_ratio' as const,
      discountId: 'd-second',
      priority: 20,
      numerator: '10',
      denominator: '100',
      schemeRefId: 'sch-2',
    },
    {
      kind: 'exact_ratio' as const,
      discountId: 'd-first',
      priority: 10,
      numerator: '10',
      denominator: '100',
      schemeRefId: 'sch-1',
    },
  ];

  // single_only rejects >1 discount
  const singleRes = calculateSalesPricing(
    makeRequest({
      simulationPolicy: {
        roundingMode: RoundingMode.HalfUp,
        discountStackingMode: 'single_only',
        orderDiscountBasis: 'after_line_discounts',
      },
      lines: [makeLine({ unitListPricePaisa: asPaisa(1000n), lineDiscounts: twoRatioDiscounts })],
    }),
  );
  assert.equal(singleRes.ok, false);
  assert.equal(singleRes.diagnostics[0].code, PricingErrorCode.InvalidDiscountInput);

  // additive: 10% of 1000 (100) + 10% of 1000 (100) = 200 -> net 800
  const additive = calculateSalesPricing(
    makeRequest({
      simulationPolicy: {
        roundingMode: RoundingMode.HalfUp,
        discountStackingMode: 'ordered_additive',
        orderDiscountBasis: 'after_line_discounts',
      },
      lines: [makeLine({ unitListPricePaisa: asPaisa(1000n), lineDiscounts: twoRatioDiscounts })],
    }),
  );
  assert.equal(additive.ok, true);
  if (additive.ok) {
    assert.equal(additive.totalDiscountPaisa, 200n);
    assert.equal(additive.netBeforeTaxPaisa, 800n);
  }

  // compound: 10% of 1000 (100) -> 900, then 10% of 900 (90) = 190 -> net 810
  const compound = calculateSalesPricing(
    makeRequest({
      simulationPolicy: {
        roundingMode: RoundingMode.HalfUp,
        discountStackingMode: 'ordered_compound',
        orderDiscountBasis: 'after_line_discounts',
      },
      lines: [makeLine({ unitListPricePaisa: asPaisa(1000n), lineDiscounts: twoRatioDiscounts })],
    }),
  );
  assert.equal(compound.ok, true);
  if (compound.ok) {
    assert.equal(compound.totalDiscountPaisa, 190n);
    assert.equal(compound.netBeforeTaxPaisa, 810n);
    assert.equal(compound.snapshot.outputs.lines[0].appliedLineDiscounts[0].discountId, 'd-first');
    assert.equal(compound.snapshot.outputs.lines[0].appliedLineDiscounts[1].discountId, 'd-second');
    assert.equal(verifyPricingSnapshot(compound.snapshot).valid, true);
  }
});

test('P6.08-05: Largest-remainder order-discount allocation conserves exact paisa & skips ineligible lines', () => {
  const res = calculateSalesPricing(
    makeRequest({
      lines: [
        makeLine({
          salesOrderLineId: 'line-c' as SalesOrderLineId,
          lineNumber: 3,
          unitListPricePaisa: asPaisa(1000n),
          eligibleForOrderDiscount: true,
        }),
        makeLine({
          salesOrderLineId: 'line-inelig' as SalesOrderLineId,
          lineNumber: 4,
          unitListPricePaisa: asPaisa(5000n),
          eligibleForOrderDiscount: false,
        }),
        makeLine({
          salesOrderLineId: 'line-a' as SalesOrderLineId,
          lineNumber: 1,
          unitListPricePaisa: asPaisa(1000n),
          eligibleForOrderDiscount: true,
        }),
        makeLine({
          salesOrderLineId: 'line-b' as SalesOrderLineId,
          lineNumber: 2,
          unitListPricePaisa: asPaisa(1000n),
          eligibleForOrderDiscount: true,
        }),
      ],
      orderDiscount: {
        kind: 'fixed_paisa',
        discountId: 'ord-disc-1',
        priority: 1,
        amountPaisa: asPaisa(100n),
        schemeRefId: 'ord-sch-1',
      },
    }),
  );

  assert.equal(res.ok, true);
  if (res.ok) {
    // Sorted canonically by lineNumber 1, 2, 3, 4; ties broken by ascending index -> 34, 33, 33, 0
    assert.deepEqual(
      res.lines.map((l) => l.allocatedOrderDiscountPaisa),
      [34n, 33n, 33n, 0n],
    );
    assert.equal(res.orderDiscountComputedPaisa, 100n);
    assert.equal(res.totalOrderDiscountAllocatedPaisa, 100n);
    assert.equal(res.grossSubtotalPaisa, 8000n);
    assert.equal(res.netBeforeTaxPaisa, 7900n);
    assert.equal(verifyPricingSnapshot(res.snapshot).valid, true);
  }
});

test('P6.08-06: Rejects negative, floating-point, oversized, missing, duplicate, cross-tenant & non-PKR inputs', () => {
  // Missing unitListPricePaisa (no implicit zero)
  assert.equal(
    calculateSalesPricing(makeRequest({ lines: [makeLine({ unitListPricePaisa: null })] })).diagnostics[0].code,
    PricingErrorCode.InvalidPrice,
  );
  // Float price
  assert.equal(
    calculateSalesPricing(
      makeRequest({ lines: [makeLine({ unitListPricePaisa: 12.5 as unknown as bigint & typeof asPaisa extends never ? never : ReturnType<typeof asPaisa> })] }),
    ).diagnostics[0].code,
    PricingErrorCode.InvalidPrice,
  );
  // Negative qty
  assert.equal(
    calculateSalesPricing(makeRequest({ lines: [makeLine({ orderedQty: asScaledQuantity(-100n) })] })).diagnostics[0].code,
    PricingErrorCode.InvalidQuantity,
  );
  // Oversized line gross > MAX_COST_PAISA
  const overflowRes = calculateSalesPricing(
    makeRequest({
      lines: [
        makeLine({
          unitListPricePaisa: asPaisa(MAX_COST_PAISA),
          orderedQty: parseScaledQuantity('2.000'),
        }),
      ],
    }),
  );
  assert.equal(overflowRes.ok, false);
  assert.equal(overflowRes.diagnostics[0].code, PricingErrorCode.ArithmeticOverflow);

  // Discount exceeds gross
  const overDisc = calculateSalesPricing(
    makeRequest({
      lines: [
        makeLine({
          unitListPricePaisa: asPaisa(100n),
          lineDiscounts: [
            { kind: 'fixed_paisa', discountId: 'too-big', priority: 1, amountPaisa: asPaisa(101n), schemeRefId: null },
          ],
        }),
      ],
    }),
  );
  assert.equal(overDisc.ok, false);
  assert.equal(overDisc.diagnostics[0].code, PricingErrorCode.DiscountExceedsGross);

  // Non-PKR currency
  const usdRes = calculateSalesPricing(
    makeRequest({
      customer: {
        tenantId: 'tenant-1',
        customerRelationshipId: 'cust-rel-1' as CustomerRelationshipId,
        currency: 'USD' as typeof SUPPORTED_COST_CURRENCY,
        effectiveAtIso: '2026-06-15T12:00:00Z',
        commercialTermSnapshotId: null,
      },
    }),
  );
  assert.equal(usdRes.ok, false);
  assert.equal(usdRes.diagnostics[0].code, PricingErrorCode.InvalidCurrency);

  // Cross-tenant line
  const xtRes = calculateSalesPricing(makeRequest({ lines: [makeLine({ tenantId: 'tenant-other' })] }));
  assert.equal(xtRes.ok, false);
  assert.equal(xtRes.diagnostics[0].code, PricingErrorCode.TenantMismatch);

  // Duplicate line ID
  const dupRes = calculateSalesPricing(
    makeRequest({
      lines: [
        makeLine({ salesOrderLineId: 'dup' as SalesOrderLineId, lineNumber: 1 }),
        makeLine({ salesOrderLineId: 'dup' as SalesOrderLineId, lineNumber: 2 }),
      ],
    }),
  );
  assert.equal(dupRes.ok, false);
  assert.equal(dupRes.diagnostics[0].code, PricingErrorCode.DuplicateLineId);

  // Contradictory packaging ratio without packagingId
  const badPkg = calculateSalesPricing(
    makeRequest({
      lines: [makeLine({ packagingId: null, packagingConversionRatio: { numerator: '12', denominator: '1' } })],
    }),
  );
  assert.equal(badPkg.ok, false);
  assert.equal(badPkg.diagnostics[0].code, PricingErrorCode.InvalidPackagingConversion);

  // Positive order discount with zero eligible lines
  const noElig = calculateSalesPricing(
    makeRequest({
      lines: [makeLine({ eligibleForOrderDiscount: false })],
      orderDiscount: { kind: 'fixed_paisa', discountId: 'od1', priority: 1, amountPaisa: asPaisa(50n), schemeRefId: null },
    }),
  );
  assert.equal(noElig.ok, false);
  assert.equal(noElig.diagnostics[0].code, PricingErrorCode.InvalidDiscountInput);

  // Ambiguous duplicate discount priority in additive mode
  const ambigPrio = calculateSalesPricing(
    makeRequest({
      lines: [
        makeLine({
          lineDiscounts: [
            { kind: 'fixed_paisa', discountId: 'd1', priority: 5, amountPaisa: asPaisa(10n), schemeRefId: null },
            { kind: 'fixed_paisa', discountId: 'd2', priority: 5, amountPaisa: asPaisa(10n), schemeRefId: null },
          ],
        }),
      ],
    }),
  );
  assert.equal(ambigPrio.ok, false);
  assert.equal(ambigPrio.diagnostics[0].code, PricingErrorCode.InvalidDiscountInput);
});

test('P6.08-07: Enforces strict effective-date window bounds (exact validUntil is expired)', () => {
  const atStart = calculateSalesPricing(
    makeRequest({
      customer: {
        tenantId: 'tenant-1',
        customerRelationshipId: 'cust-rel-1' as CustomerRelationshipId,
        currency: SUPPORTED_COST_CURRENCY,
        effectiveAtIso: '2026-01-01T00:00:00Z',
        commercialTermSnapshotId: null,
      },
    }),
  );
  assert.equal(atStart.ok, true);

  const atExactEnd = calculateSalesPricing(
    makeRequest({
      customer: {
        tenantId: 'tenant-1',
        customerRelationshipId: 'cust-rel-1' as CustomerRelationshipId,
        currency: SUPPORTED_COST_CURRENCY,
        effectiveAtIso: '2027-01-01T00:00:00Z',
        commercialTermSnapshotId: null,
      },
    }),
  );
  assert.equal(atExactEnd.ok, false);
  assert.equal(atExactEnd.diagnostics[0].code, PricingErrorCode.PriceWindowInvalidOrExpired);

  // Invalid non-leap calendar date rejected
  const invalidLeap = calculateSalesPricing(
    makeRequest({
      customer: {
        tenantId: 'tenant-1',
        customerRelationshipId: 'cust-rel-1' as CustomerRelationshipId,
        currency: SUPPORTED_COST_CURRENCY,
        effectiveAtIso: '2026-02-29T00:00:00Z',
        commercialTermSnapshotId: null,
      },
    }),
  );
  assert.equal(invalidLeap.ok, false);
  assert.equal(invalidLeap.diagnostics[0].code, PricingErrorCode.PriceWindowInvalidOrExpired);
});

test('P6.08-08: Rejects hostile prototype-pollution, accessor getter, and circular inputs', () => {
  const polluted = JSON.parse('{"__proto__":{"polluted":true}}') as PricingCalculationRequest;
  const pRes = calculateSalesPricing(polluted);
  assert.equal(pRes.ok, false);
  assert.equal(pRes.diagnostics[0].code, PricingErrorCode.UnsafeObjectStructure);

  const withGetter = makeRequest() as unknown as Record<string, unknown>;
  Object.defineProperty(withGetter, 'taxMode', {
    enumerable: true,
    get() {
      throw new Error('boom');
    },
  });
  const gRes = calculateSalesPricing(withGetter as unknown as PricingCalculationRequest);
  assert.equal(gRes.ok, false);
  assert.equal(gRes.diagnostics[0].code, PricingErrorCode.UnsafeObjectStructure);

  const circular = makeRequest() as unknown as Record<string, unknown>;
  circular.self = circular;
  const cRes = calculateSalesPricing(circular as unknown as PricingCalculationRequest);
  assert.equal(cRes.ok, false);
  assert.equal(cRes.diagnostics[0].code, PricingErrorCode.UnsafeObjectStructure);
});

test('P6.08-09: Snapshot round-trips through JSON and catches digest tampering, output forgery & policy elevation', () => {
  const res = calculateSalesPricing(makeRequest());
  assert.equal(res.ok, true);
  if (!res.ok) return;

  // JSON round-trip passes full verification
  const roundTripped = JSON.parse(JSON.stringify(res.snapshot));
  const okCheck = verifyPricingSnapshot(roundTripped);
  assert.equal(okCheck.valid, true);
  assert.equal(okCheck.calculationVersion, SALES_PRICING_ENGINE_VERSION);

  // Tamper output by 1 paisa -> catches both digest & recomputation mismatch
  const tamperedOut = JSON.parse(JSON.stringify(res.snapshot));
  tamperedOut.outputs.netBeforeTaxPaisa = '9999';
  const badCheck = verifyPricingSnapshot(tamperedOut);
  assert.equal(badCheck.valid, false);
  assert.equal(
    badCheck.diagnostics.some((d) => d.code === PricingErrorCode.SnapshotIntegrityMismatch),
    true,
  );
  assert.equal(
    badCheck.diagnostics.some((d) => d.code === PricingErrorCode.SnapshotRecomputationMismatch),
    true,
  );

  // Tamper isPolicyRatified / totalTaxPaisa / version / isImmutable
  const forgedRatified = { ...JSON.parse(JSON.stringify(res.snapshot)), isPolicyRatified: true };
  assert.equal(verifyPricingSnapshot(forgedRatified).valid, false);

  const forgedTax = JSON.parse(JSON.stringify(res.snapshot));
  forgedTax.outputs.totalTaxPaisa = '0';
  assert.equal(
    verifyPricingSnapshot(forgedTax).diagnostics.some((d) => d.code === PricingErrorCode.TaxPolicyUnresolved),
    true,
  );

  const badVersion = { ...JSON.parse(JSON.stringify(res.snapshot)), calculationVersion: 'p6.99.v9' };
  assert.equal(
    verifyPricingSnapshot(badVersion).diagnostics[0].code,
    PricingErrorCode.SnapshotVersionUnsupported,
  );

  const mutableFlag = { ...JSON.parse(JSON.stringify(res.snapshot)), isImmutable: false };
  assert.equal(
    verifyPricingSnapshot(mutableFlag).diagnostics.some((d) => d.code === PricingErrorCode.SnapshotNotImmutable),
    true,
  );
});

test('P6.08-10: Never mutates caller inputs, deep-freezes outputs, and produces deterministic identical digests', () => {
  const input1 = makeRequest({
    lines: [
      makeLine({ salesOrderLineId: 'l2' as SalesOrderLineId, lineNumber: 2, unitListPricePaisa: asPaisa(500n) }),
      makeLine({ salesOrderLineId: 'l1' as SalesOrderLineId, lineNumber: 1, unitListPricePaisa: asPaisa(700n) }),
    ],
  });
  const input1Copy = {
    linesOrder: input1.lines.map((l) => l.salesOrderLineId),
  };

  const input2 = makeRequest({
    lines: [
      makeLine({ salesOrderLineId: 'l1' as SalesOrderLineId, lineNumber: 1, unitListPricePaisa: asPaisa(700n) }),
      makeLine({ salesOrderLineId: 'l2' as SalesOrderLineId, lineNumber: 2, unitListPricePaisa: asPaisa(500n) }),
    ],
  });

  const r1 = calculateSalesPricing(input1);
  const r2 = calculateSalesPricing(input2);
  assert.equal(r1.ok, true);
  assert.equal(r2.ok, true);
  if (r1.ok && r2.ok) {
    // Caller array untouched
    assert.deepEqual(input1.lines.map((l) => l.salesOrderLineId), input1Copy.linesOrder);
    // Reversed input order yields byte-identical snapshot & digest
    assert.equal(r1.snapshot.integrityDigest, r2.snapshot.integrityDigest);
    assert.equal(JSON.stringify(r1.snapshot), JSON.stringify(r2.snapshot));
    // Deep-frozen output
    assert.equal(Object.isFrozen(r1), true);
    assert.equal(Object.isFrozen(r1.snapshot), true);
    assert.equal(Object.isFrozen(r1.snapshot.outputs), true);
    assert.equal(Object.isFrozen(r1.snapshot.outputs.lines[0]), true);
  }
});

test('P6.08-11: Runtime purity scan on salesPricingEngine.ts finds zero forbidden APIs', () => {
  const src = fs.readFileSync(path.resolve('src/shared/salesPricingEngine.ts'), 'utf8');
  // Strip comments before checking executable code
  const executable = src
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/.*$/gm, '');
  for (const banned of [
    'Date.now(',
    'new Date(',
    'Date.parse(',
    'Math.random(',
    'Math.round(',
    'Math.floor(',
    'Math.ceil(',
    'parseFloat(',
    '.toFixed(',
    '.localeCompare(',
    'process.env',
    'localStorage',
    'sessionStorage',
    'indexedDB',
    'node:',
    'express',
    'fetch(',
  ]) {
    assert.equal(executable.includes(banned), false, `Forbidden token found: ${banned}`);
  }
});
