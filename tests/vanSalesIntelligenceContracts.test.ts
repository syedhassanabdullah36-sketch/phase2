import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { UnitDimension, type UnitId } from '../src/shared/catalogueTaxonomy.ts';
import { AiAuthorityLevel } from '../src/shared/constants.ts';
import type { VehicleRefId } from '../src/shared/custodyContracts.ts';
import { asPaisa, type PaisaAmount } from '../src/shared/money.ts';
import type { ActorId, TenantId } from '../src/shared/security.ts';
import {
  MAX_BI_PAISA,
  VAN_SALES_BI_CONTRACT_VERSION,
  VAN_SALES_BI_NON_CLAIMS,
  VanSalesBiErrorCode,
  asVanBiComparisonId,
  asVanBiInsightId,
  asVanBiMetricId,
  asVanBiSourceRefId,
  asVanBiTargetRefId,
  type VanBiAdvisoryInsight,
  type VanBiAuthorityAvailability,
  type VanBiComparisonRecord,
  type VanBiMetricRecord,
  type VanBiSourceRef,
} from '../src/shared/vanSalesIntelligenceContracts.ts';
import {
  assertVanBiAuthorityAvailable,
  computeExactRatioBps,
  sumNullablePaisaStrict,
  validateVanBiComparison,
  validateVanBiInsight,
  validateVanBiMetric,
} from '../src/shared/vanSalesIntelligenceValidators.ts';

const TENANT_A = 'tenant-alpha-01' as TenantId;
const TENANT_B = 'tenant-beta-02' as TenantId;
const ACTOR_1 = 'actor-sales-01' as ActorId;
const VEHICLE_1 = 'veh-van-01' as VehicleRefId;
const UNIT_CARTON = 'unit-carton' as UnitId;
const UNIT_KG = 'unit-kg' as UnitId;
const T_START = '2026-12-28T00:00:00Z';
const T_END = '2026-12-28T23:59:59Z';
const T_AS_OF = '2026-12-28T18:00:00Z';
const T_NOW = '2026-12-28T18:15:00Z';
const T_LATER = '2026-12-28T22:00:00Z';
const DIGEST_A = 'a'.repeat(64);

const BASE_CTX = {
  expectedTenantId: TENANT_A,
  currentAsOfUtc: T_NOW,
  rejectStaleData: false,
};

function makeSource(
  id: string,
  overrides: Partial<VanBiSourceRef> = {},
): VanBiSourceRef {
  return {
    sourceRefId: asVanBiSourceRefId(id),
    tenantId: TENANT_A,
    sourceDomain: 'sales',
    sourceKind: 'p6_sales_order_ref',
    referenceId: `ref-${id}`,
    evidenceLevel: 'VERIFIED',
    digestSha256: DIGEST_A,
    capturedAtUtc: T_AS_OF,
    isAuthoritativeReceiptRef: true,
    ...overrides,
  };
}

function makeMetric(
  id: string,
  overrides: Partial<VanBiMetricRecord> = {},
): VanBiMetricRecord {
  return {
    contractVersion: VAN_SALES_BI_CONTRACT_VERSION,
    metricId: asVanBiMetricId(id),
    metricKey: 'sales.confirmed_value_paisa',
    domain: 'sales_performance',
    tenantId: TENANT_A,
    name: 'Confirmed Sales Value',
    description: 'Exact integer-paisa sum of authoritatively confirmed sales.',
    calculationMethod: 'sum(verified_sales_value_paisa)',
    sourceRefs: [makeSource(`src-${id}`)],
    evidenceLevel: 'VERIFIED',
    aggregationPolicy: 'strict_single_level',
    constituentEvidenceLevels: ['VERIFIED'],
    timeWindow: {
      granularity: 'daily',
      startUtc: T_START,
      endUtc: T_END,
      asOfUtc: T_AS_OF,
    },
    dimensions: {
      populationKey: 'region-north-vans',
      vehicleRefId: VEHICLE_1,
      vanTripId: null,
      routeId: 'route-01',
      productId: null,
      categoryCode: null,
      customerId: null,
      actorId: ACTOR_1,
      partyId: null,
    },
    value: {
      kind: 'paisa',
      currency: 'PKR',
      valuePaisa: asPaisa(250_000n),
    },
    freshness: 'fresh',
    maxStalenessMinutes: 60,
    isStale: false,
    completeness: 'complete',
    knownLimitations: 'Read-only contract snapshot; no live ETL.',
    isTargetComparison: false,
    approvedTargetRef: null,
    authorityNonClaims: VAN_SALES_BI_NON_CLAIMS,
    ...overrides,
  };
}

function makeInsight(
  id: string,
  overrides: Partial<VanBiAdvisoryInsight> = {},
): VanBiAdvisoryInsight {
  return {
    contractVersion: VAN_SALES_BI_CONTRACT_VERSION,
    insightId: asVanBiInsightId(id),
    tenantId: TENANT_A,
    category: 'repeated_stock_discrepancy',
    severity: 'warning',
    title: 'Repeated shortage pattern detected on route-01',
    explanation: 'Three consecutive reconciliation sessions reported unverified shortages.',
    limitations: 'Based on snapshot evidence only; root cause requires physical review.',
    recommendedHumanReview: 'Supervisor should audit loading handovers and physical counts.',
    evidenceRefs: [makeSource(`ev-${id}`)],
    confidenceBps: 8_250n,
    evidenceQuality: 'moderate',
    freshness: 'fresh',
    detectedAtUtc: T_AS_OF,
    isAuthorizedAction: false,
    requiresHumanReview: true,
    aiAuthorityLevel: AiAuthorityLevel.AdvisoryOnly,
    authorityNonClaims: VAN_SALES_BI_NON_CLAIMS,
    ...overrides,
  };
}

function hasCode(
  res: { readonly ok: boolean; readonly findings: readonly { readonly code: string }[] },
  code: VanSalesBiErrorCode,
): boolean {
  return !res.ok && res.findings.some((f) => f.code === code);
}

test('valid verified sales metric and exact BigInt helpers preserve null-vs-zero fidelity', () => {
  assert.equal(validateVanBiMetric(makeMetric('met-001'), BASE_CTX).ok, true);

  assert.equal(computeExactRatioBps(3n, 4n), 7_500n);
  assert.equal(computeExactRatioBps(3n, 0n), null);
  assert.equal(computeExactRatioBps(null, 4n), null);

  assert.equal(sumNullablePaisaStrict([asPaisa(100n), asPaisa(250n)]), 350n);
  assert.equal(sumNullablePaisaStrict([asPaisa(100n), null]), null);
  assert.equal(sumNullablePaisaStrict([]), null);

  const zeroDenomRatio = makeMetric('met-ratio-bad', {
    metricKey: 'routes.completion_rate',
    domain: 'route_performance',
    value: { kind: 'ratio_bps', numerator: 1n, denominator: 0n, valueBps: 0n },
  });
  assert.equal(
    hasCode(validateVanBiMetric(zeroDenomRatio, BASE_CTX), VanSalesBiErrorCode.NullCoercedToZeroForbidden),
    true,
  );
});

test('separates declared vs verified, rejects unverified receipts, mixed strict levels, and missing source refs', () => {
  const declAsVerified = makeMetric('met-decl-ver', {
    sourceRefs: [makeSource('src-decl', { evidenceLevel: 'DECLARED' })],
  });
  assert.equal(
    hasCode(validateVanBiMetric(declAsVerified, BASE_CTX), VanSalesBiErrorCode.DeclaredAsVerified),
    true,
  );

  const strictMix = makeMetric('met-mix', {
    metricKey: 'sales.declared_total',
    evidenceLevel: 'DECLARED',
    aggregationPolicy: 'strict_single_level',
    sourceRefs: [
      makeSource('src-m1', { evidenceLevel: 'VERIFIED' }),
      makeSource('src-m2', { evidenceLevel: 'ESTIMATED' }),
    ],
  });
  assert.equal(
    hasCode(validateVanBiMetric(strictMix, BASE_CTX), VanSalesBiErrorCode.IncompatibleEvidenceMix),
    true,
  );

  const noSources = makeMetric('met-no-src', { sourceRefs: [] });
  assert.equal(
    hasCode(validateVanBiMetric(noSources, BASE_CTX), VanSalesBiErrorCode.MissingSourceReferences),
    true,
  );

  const unverifiedRcpt = makeMetric('met-rcpt-bad', {
    metricKey: 'collections.verified_receipts_paisa',
    domain: 'collection_settlement_performance',
    sourceRefs: [makeSource('src-unv-r', { isAuthoritativeReceiptRef: false })],
  });
  assert.equal(
    hasCode(validateVanBiMetric(unverifiedRcpt, BASE_CTX), VanSalesBiErrorCode.UnverifiedReceiptInVerifiedMetric),
    true,
  );
});

test('detects stale data, invalid windows, cross-tenant refs, missing approved targets, unsafe numbers, and invalid units', () => {
  const staleRes = validateVanBiMetric(makeMetric('met-stale', { maxStalenessMinutes: 30 }), {
    expectedTenantId: TENANT_A,
    currentAsOfUtc: T_LATER,
    rejectStaleData: true,
  });
  assert.equal(hasCode(staleRes, VanSalesBiErrorCode.StaleDataDetected), true);

  const badWindow = makeMetric('met-bad-win', {
    timeWindow: { granularity: 'daily', startUtc: T_END, endUtc: T_START, asOfUtc: T_AS_OF },
  });
  assert.equal(hasCode(validateVanBiMetric(badWindow, BASE_CTX), VanSalesBiErrorCode.InvalidTimeWindow), true);

  const crossTenant = makeMetric('met-ct', {
    sourceRefs: [makeSource('src-ct', { tenantId: TENANT_B })],
  });
  assert.equal(hasCode(validateVanBiMetric(crossTenant, BASE_CTX), VanSalesBiErrorCode.TenantMismatch), true);

  const missingTarget = makeMetric('met-no-tgt', { isTargetComparison: true, approvedTargetRef: null });
  assert.equal(hasCode(validateVanBiMetric(missingTarget, BASE_CTX), VanSalesBiErrorCode.MissingApprovedTarget), true);

  const wrongTarget = makeMetric('met-bad-tgt', {
    isTargetComparison: true,
    approvedTargetRef: {
      targetRefId: asVanBiTargetRefId('tgt-001'),
      tenantId: TENANT_A,
      metricKey: 'other.metric',
      approvedByActorId: ACTOR_1,
      approvedAtUtc: T_START,
      windowStartUtc: T_START,
      windowEndUtc: T_END,
      isApprovedTarget: true,
      currency: 'PKR',
      targetPaisa: asPaisa(300_000n),
      targetScaledQty: null,
    },
  });
  assert.equal(hasCode(validateVanBiMetric(wrongTarget, BASE_CTX), VanSalesBiErrorCode.TargetMismatch), true);

  const floatVal = makeMetric('met-float', {
    value: { kind: 'paisa', currency: 'PKR', valuePaisa: 12.5 as unknown as PaisaAmount },
  });
  assert.equal(hasCode(validateVanBiMetric(floatVal, BASE_CTX), VanSalesBiErrorCode.InvalidNumericType), true);

  const overflowVal = makeMetric('met-ov', {
    value: { kind: 'paisa', currency: 'PKR', valuePaisa: asPaisa(MAX_BI_PAISA + 1n) },
  });
  assert.equal(hasCode(validateVanBiMetric(overflowVal, BASE_CTX), VanSalesBiErrorCode.NumericOverflow), true);

  const badUnit = makeMetric('met-bad-unit', {
    metricKey: 'stock.verified_movement_qty',
    value: {
      kind: 'quantity',
      unitId: UNIT_CARTON,
      unitDimension: 'invalid_dim' as unknown as UnitDimension,
      valueScaled: null,
    },
  });
  assert.equal(hasCode(validateVanBiMetric(badUnit, BASE_CTX), VanSalesBiErrorCode.InvalidUnitDimension), true);
});

test('blocks incompatible populations/units and unsupported employee rankings', () => {
  const m1 = makeMetric('cmp-m1');
  const mWrongPop = makeMetric('cmp-m2', {
    dimensions: { ...m1.dimensions, populationKey: 'region-south-vans' },
  });
  const badPop: VanBiComparisonRecord = {
    contractVersion: VAN_SALES_BI_CONTRACT_VERSION,
    comparisonId: asVanBiComparisonId('cmp-001'),
    tenantId: TENANT_A,
    domain: 'sales_performance',
    comparisonKind: 'route',
    populationKey: 'region-north-vans',
    timeWindow: m1.timeWindow,
    entries: [m1, mWrongPop],
    rankingRequested: false,
    authorityNonClaims: VAN_SALES_BI_NON_CLAIMS,
  };
  assert.equal(hasCode(validateVanBiComparison(badPop, BASE_CTX), VanSalesBiErrorCode.IncompatiblePopulation), true);

  const mQty1 = makeMetric('cmp-q1', {
    metricKey: 'stock.verified_movement_qty',
    value: { kind: 'quantity', unitId: UNIT_CARTON, unitDimension: UnitDimension.Count, valueScaled: null },
  });
  const mQty2 = makeMetric('cmp-q2', {
    metricKey: 'stock.verified_movement_qty',
    value: { kind: 'quantity', unitId: UNIT_KG, unitDimension: UnitDimension.Mass, valueScaled: null },
  });
  assert.equal(
    hasCode(
      validateVanBiComparison({ ...badPop, entries: [mQty1, mQty2] }, BASE_CTX),
      VanSalesBiErrorCode.IncompatibleComparisonUnits,
    ),
    true,
  );

  const incompleteEmp = makeMetric('emp-inc', {
    metricKey: 'workforce.sales_productivity',
    domain: 'workforce_performance',
    evidenceLevel: 'DECLARED',
    completeness: 'partial',
    sourceRefs: [makeSource('src-emp', { evidenceLevel: 'DECLARED' })],
  });
  assert.equal(
    hasCode(
      validateVanBiComparison(
        {
          ...badPop,
          domain: 'workforce_performance',
          comparisonKind: 'workforce',
          rankingRequested: true,
          entries: [incompleteEmp],
        },
        BASE_CTX,
      ),
      VanSalesBiErrorCode.UnsupportedEmployeeRanking,
    ),
    true,
  );
});

test('enforces evidence-backed advisory insights, confidence bounds, execution separation, purity, and barrel isolation', () => {
  assert.equal(validateVanBiInsight(makeInsight('ins-001'), BASE_CTX).ok, true);

  assert.equal(
    hasCode(validateVanBiInsight(makeInsight('ins-no-ev', { evidenceRefs: [] }), BASE_CTX), VanSalesBiErrorCode.InsightWithoutEvidence),
    true,
  );
  assert.equal(
    hasCode(validateVanBiInsight(makeInsight('ins-bad-conf', { confidenceBps: 10_001n }), BASE_CTX), VanSalesBiErrorCode.InvalidConfidenceValue),
    true,
  );
  assert.equal(
    hasCode(
      validateVanBiInsight(makeInsight('ins-auth', { isAuthorizedAction: true as unknown as false }), BASE_CTX),
      VanSalesBiErrorCode.RecommendationAsAuthorizedAction,
    ),
    true,
  );

  const forgedAvail: VanBiAuthorityAvailability = {
    p6SalesAdapter: 'available',
    p6ReceiptAdapter: 'available',
    p3StockLedgerAdapter: 'available',
    p8DeliveryAdapter: 'available',
    p9ReconciliationAdapter: 'available',
    telemetryAdapter: 'available',
    targetRegistryAdapter: 'available',
    isLiveBiReady: true as unknown as false,
    reason: null,
  };
  assert.equal(
    hasCode(assertVanBiAuthorityAvailable(forgedAvail), VanSalesBiErrorCode.NonClaimBoundaryBreach),
    true,
  );

  // Hostile inputs
  const protoIns: Record<string, unknown> = { ...makeInsight('ins-proto') };
  Object.defineProperty(protoIns, '__proto__', { value: { admin: true }, enumerable: true, configurable: true });
  assert.equal(hasCode(validateVanBiInsight(protoIns, BASE_CTX), VanSalesBiErrorCode.HostileInput), true);

  for (const key of ['postStock', 'settleCash', 'autoPunishEmployee', 'executeAction']) {
    assert.equal(
      hasCode(
        validateVanBiInsight(makeInsight('ins-byp', { metadata: { [key]: true } }), BASE_CTX),
        VanSalesBiErrorCode.ExecutionBypassForbidden,
      ),
      true,
      `Expected bypass key '${key}' to be rejected`,
    );
  }

  // Static purity scan & barrel isolation
  const repoRoot = process.cwd();
  const files = [
    path.join(repoRoot, 'src/shared/vanSalesIntelligenceContracts.ts'),
    path.join(repoRoot, 'src/shared/vanSalesIntelligenceValidators.ts'),
  ];
  const rules: ReadonlyArray<{ readonly label: string; readonly regex: RegExp }> = [
    { label: 'Date.now', regex: /\bDate\.now\s*\(/ },
    { label: 'new Date', regex: /\bnew\s+Date\s*\(/ },
    { label: 'Math.random', regex: /\bMath\.random\s*\(/ },
    { label: 'parseFloat', regex: /\bparseFloat\s*\(/ },
    { label: 'window access', regex: /\b(globalThis\.)?window\s*(\.[A-Za-z_]|\[)/ },
    { label: 'document access', regex: /\b(globalThis\.)?document\s*(\.[A-Za-z_]|\[)/ },
    { label: 'process.env', regex: /\bprocess\.env\b/ },
    { label: 'fetch call', regex: /\bfetch\s*\(/ },
    { label: 'node:fs import', regex: /from\s+['"]node:fs['"]/ },
  ];
  for (const file of files) {
    const codeOnly = fs
      .readFileSync(file, 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/^\s*\/\/.*$/gm, '');
    for (const rule of rules) {
      assert.equal(rule.regex.test(codeOnly), false, `Found '${rule.label}' in ${path.basename(file)}`);
    }
  }
  const indexContent = fs.readFileSync(path.join(repoRoot, 'src/shared/index.ts'), 'utf8');
  assert.equal(indexContent.includes('vanSalesIntelligence'), false);
});
