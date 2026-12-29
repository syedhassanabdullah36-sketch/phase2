import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import type { BatchId } from '../src/shared/batchInventory.ts';
import type { ProductId } from '../src/shared/catalogue.ts';
import { UnitDimension, type UnitId } from '../src/shared/catalogueTaxonomy.ts';
import type { VehicleRefId } from '../src/shared/custodyContracts.ts';
import { asScaledQuantity, type ScaledQuantity } from '../src/shared/quantity.ts';
import { ActorKind, type ActorId, type TenantId } from '../src/shared/security.ts';
import {
  asVanLoadOrderId,
  asVanStockReconciliationId,
  asVanTripId,
} from '../src/shared/vanSalesContracts.ts';
import {
  MAX_RECON_SCALED_QUANTITY,
  VAN_STOCK_RECON_CONTRACT_VERSION,
  VAN_STOCK_RECON_NON_CLAIMS,
  VAN_STOCK_RECON_TERMINAL_STATUSES,
  VanStockReconErrorCode,
  asVanStockReconEvidenceId,
  asVanStockReconLineId,
  asVanStockReconSessionId,
  asVanStockReconSnapshotId,
  asVanStockReconSourceRefId,
  type TransitionVanStockReconRequest,
  type VanStockReconAuthorityAvailability,
  type VanStockReconEvidenceRef,
  type VanStockReconLineInput,
  type VanStockReconSessionRecord,
  type VanStockReconSourceEntry,
} from '../src/shared/vanStockReconciliationContracts.ts';
import {
  assertVanStockReconAuthorityAvailable,
  computeVanStockReconLine,
  validateAndEvaluateVanStockReconSession,
  validateVanStockReconTransition,
} from '../src/shared/vanStockReconciliationValidators.ts';

const TENANT_A = 'tenant-alpha-01' as TenantId;
const TENANT_B = 'tenant-beta-02' as TenantId;
const VEHICLE_1 = 'veh-van-01' as VehicleRefId;
const TRIP_1 = asVanTripId('trip-van-01');
const PROD_A = 'prod-milk-1l' as ProductId;
const PROD_B = 'prod-juice-1l' as ProductId;
const BATCH_1 = 'batch-2026-a' as BatchId;
const BATCH_2 = 'batch-2026-b' as BatchId;
const UNIT_CARTON = 'unit-carton' as UnitId;
const UNIT_KG = 'unit-kg' as UnitId;
const ACTOR_HUMAN = 'actor-verifier-01' as ActorId;
const EXP_1 = '2027-06-30';
const EXP_2 = '2027-12-31';
const T_OPEN = '2026-12-28T06:00:00Z';
const T_MID = '2026-12-28T11:00:00Z';
const T_CLOSE = '2026-12-28T18:00:00Z';
const T_PREV = '2026-12-27T20:00:00Z';
const DIGEST_A = 'a'.repeat(64);
const DIGEST_B = 'b'.repeat(64);

const BASE_CTX = {
  expectedTenantId: TENANT_A,
  expectedVehicleRefId: VEHICLE_1,
  currentAsOfUtc: T_CLOSE,
};

function makeEvidence(
  id: string,
  overrides: Partial<VanStockReconEvidenceRef> = {},
): VanStockReconEvidenceRef {
  return {
    evidenceId: asVanStockReconEvidenceId(id),
    tenantId: TENANT_A,
    kind: 'loading_sheet_ref',
    referenceId: `ref-${id}`,
    digestSha256: DIGEST_A,
    capturedAtUtc: T_MID,
    isVerifiedRef: true,
    ...overrides,
  };
}

function makeSrc(
  id: string,
  sourceKind: VanStockReconSourceEntry['sourceKind'],
  qty: ScaledQuantity,
  overrides: Partial<VanStockReconSourceEntry> = {},
): VanStockReconSourceEntry {
  return {
    sourceRefId: asVanStockReconSourceRefId(id),
    tenantId: TENANT_A,
    vehicleRefId: VEHICLE_1,
    warehouseId: null,
    productId: PROD_A,
    skuCode: 'SKU-MILK-1L',
    batchId: BATCH_1,
    expiryDateIso: EXP_1,
    unitId: UNIT_CARTON,
    unitDimension: UnitDimension.Count,
    conditionBucket: 'sellable',
    sourceKind,
    verificationTier: 'authoritative_confirmed',
    sourceVersion: 1,
    isSuperseded: false,
    isReplayedDuplicate: false,
    quantityScaled: qty,
    observedAtUtc: T_MID,
    evidenceRefs: [makeEvidence(`ev-${id}`)],
    ...overrides,
  };
}

function makeLine(
  id: string,
  sources: VanStockReconSourceEntry[],
  overrides: Partial<VanStockReconLineInput> = {},
): VanStockReconLineInput {
  return {
    lineId: asVanStockReconLineId(id),
    tenantId: TENANT_A,
    vehicleRefId: VEHICLE_1,
    productId: PROD_A,
    skuCode: 'SKU-MILK-1L',
    batchId: BATCH_1,
    batchTraceabilityRequired: true,
    expiryDateIso: EXP_1,
    unitId: UNIT_CARTON,
    unitDimension: UnitDimension.Count,
    conditionBucket: 'sellable',
    sources,
    ...overrides,
  };
}

function makeSession(
  lines: VanStockReconLineInput[],
  overrides: Partial<VanStockReconSessionRecord> = {},
): VanStockReconSessionRecord {
  return {
    contractVersion: VAN_STOCK_RECON_CONTRACT_VERSION,
    sessionId: asVanStockReconSessionId('recon-sess-001'),
    reconciliationId: asVanStockReconId('van-recon-001'),
    tenantId: TENANT_A,
    vanTripId: TRIP_1,
    vehicleRefId: VEHICLE_1,
    warehouseId: null,
    version: 1,
    status: 'IN_PROGRESS',
    previousSnapshotRef: null,
    openingCapturedAtUtc: T_OPEN,
    closingCapturedAtUtc: T_CLOSE,
    preparedByActorId: ACTOR_HUMAN,
    preparedByActorKind: ActorKind.HumanUser,
    lines,
    review: null,
    authorityNonClaims: VAN_STOCK_RECON_NON_CLAIMS,
    ...overrides,
  };
}

function asVanStockReconId(v: string) {
  return asVanStockReconciliationId(v);
}

function hasCode(
  result: { readonly ok: boolean; readonly findings: readonly { readonly code: string }[] },
  code: VanStockReconErrorCode,
): boolean {
  return !result.ok && result.findings.some((f) => f.code === code);
}

test('exact stock match with loading, authoritative sales, verified return, and exact BigInt math', () => {
  // Expected = 10.000 + 20.500 + 2.000 + 1.500 - 1.000 - 8.250 - 0.750 = 24.000
  const line = makeLine('line-001', [
    makeSrc('s-open', 'opening_snapshot', asScaledQuantity(10_000n)),
    makeSrc('s-load', 'warehouse_loading', asScaledQuantity(20_500n)),
    makeSrc('s-rcpt', 'verified_stock_receipt', asScaledQuantity(2_000n)),
    makeSrc('s-ret', 'verified_customer_return', asScaledQuantity(1_500n)),
    makeSrc('s-iss', 'authoritative_stock_issue', asScaledQuantity(1_000n)),
    makeSrc('s-sale', 'authoritative_sales_consumption', asScaledQuantity(8_250n)),
    makeSrc('s-out', 'other_verified_outflow', asScaledQuantity(750n)),
    makeSrc('s-phys', 'physical_count', asScaledQuantity(24_000n)),
  ]);
  const res = validateAndEvaluateVanStockReconSession(makeSession([line]), BASE_CTX);
  assert.equal(res.ok, true);
  if (res.ok) {
    const lr = res.value.lineResults[0];
    assert.equal(lr.expectedClosingQty, 24_000n);
    assert.equal(lr.observedPhysicalClosingQty, 24_000n);
    assert.equal(lr.varianceQty, 0n);
    assert.equal(lr.isBalancedEvidence, true);
    assert.deepEqual(lr.discrepancyClassifications, ['exact_match']);
    assert.equal(lr.mapsToVanStockReconciliationStatus, 'balanced');
    assert.equal(lr.mapsToClassification, 'balanced_evidence');
    assert.equal(lr.postsStockMovements, false);
    assert.equal(res.value.summary.balancedLines, 1);
    assert.equal(res.value.summary.isAuthoritativeStockBalance, false);
    assert.equal(res.value.summary.postsStockMovements, false);
    assert.equal(res.value.summary.authorizesFinancialCharges, false);
  }
});

test('shortage and surplus variance calculations are exact signed BigInt', () => {
  const shortageLine = makeLine('line-short', [
    makeSrc('sh-open', 'opening_snapshot', asScaledQuantity(10_000n)),
    makeSrc('sh-load', 'warehouse_loading', asScaledQuantity(5_000n)),
    makeSrc('sh-sale', 'authoritative_sales_consumption', asScaledQuantity(4_000n)),
    makeSrc('sh-phys', 'physical_count', asScaledQuantity(9_500n)), // -1.500 shortage
  ]);
  const shRes = computeVanStockReconLine(shortageLine, BASE_CTX);
  assert.equal(shRes.ok, true);
  if (shRes.ok) {
    assert.equal(shRes.value.expectedClosingQty, 11_000n);
    assert.equal(shRes.value.varianceQty, -1_500n);
    assert.equal(shRes.value.isBalancedEvidence, false);
    assert.ok(shRes.value.discrepancyClassifications.includes('shortage'));
    assert.ok(shRes.value.discrepancyClassifications.includes('unresolved_discrepancy'));
    assert.equal(shRes.value.mapsToClassification, 'shortage_unresolved');
  }

  const surplusLine = makeLine('line-surp', [
    makeSrc('sp-open', 'opening_snapshot', asScaledQuantity(10_000n)),
    makeSrc('sp-phys', 'physical_count', asScaledQuantity(12_250n)), // +2.250 surplus
  ]);
  const spRes = computeVanStockReconLine(surplusLine, BASE_CTX);
  assert.equal(spRes.ok, true);
  if (spRes.ok) {
    assert.equal(spRes.value.expectedClosingQty, 10_000n);
    assert.equal(spRes.value.varianceQty, 2_250n);
    assert.ok(spRes.value.discrepancyClassifications.includes('surplus'));
    assert.equal(spRes.value.mapsToClassification, 'overage_unresolved');
  }
});

test('keeps unverified sales/delivery declarations and pending returns strictly separate from expected stock', () => {
  const line = makeLine('line-decl', [
    makeSrc('d-open', 'opening_snapshot', asScaledQuantity(10_000n)),
    makeSrc('d-sale', 'mobile_sale_declaration', asScaledQuantity(3_000n), {
      verificationTier: 'declared',
    }),
    makeSrc('d-dlv', 'delivery_outcome_declaration', asScaledQuantity(2_000n), {
      verificationTier: 'acknowledged',
    }),
    makeSrc('d-ret', 'customer_return_declaration', asScaledQuantity(1_000n), {
      verificationTier: 'declared',
    }),
    makeSrc('d-phys', 'physical_count', asScaledQuantity(10_000n)),
  ]);
  const res = computeVanStockReconLine(line, BASE_CTX);
  assert.equal(res.ok, true);
  if (res.ok) {
    // Unverified declarations MUST NOT alter expectedClosingQty!
    assert.equal(res.value.expectedClosingQty, 10_000n);
    assert.equal(res.value.declaredSalesQty, 3_000n);
    assert.equal(res.value.declaredDeliveryOutcomeQty, 2_000n);
    assert.equal(res.value.pendingCustomerReturnQty, 1_000n);
    assert.equal(res.value.isBalancedEvidence, false);
    assert.ok(res.value.discrepancyClassifications.includes('unverified_movement'));
    assert.ok(res.value.discrepancyClassifications.includes('return_verification_pending'));
  }

  // Attempting to mark a driver declaration as authoritative_confirmed fails closed
  const forged = makeLine('line-forged-decl', [
    makeSrc('fd-open', 'opening_snapshot', asScaledQuantity(10_000n)),
    makeSrc('fd-sale', 'mobile_sale_declaration', asScaledQuantity(2_000n), {
      verificationTier: 'authoritative_confirmed',
    }),
    makeSrc('fd-phys', 'physical_count', asScaledQuantity(8_000n)),
  ]);
  assert.equal(
    hasCode(computeVanStockReconLine(forged, BASE_CTX), VanStockReconErrorCode.UnverifiedAsAuthoritative),
    true,
  );

  // Treating failed delivery outcome as verified physical stock return fails closed
  const badDeliveryReturn = makeLine('line-dlv-fail-ret', [
    makeSrc('dr-open', 'opening_snapshot', asScaledQuantity(10_000n)),
    makeSrc('dr-ret', 'verified_customer_return', asScaledQuantity(2_000n), {
      isDeliveryFailureOutcome: true,
    }),
    makeSrc('dr-phys', 'physical_count', asScaledQuantity(12_000n)),
  ]);
  assert.equal(
    hasCode(
      computeVanStockReconLine(badDeliveryReturn, BASE_CTX),
      VanStockReconErrorCode.DeliveryFailureAsReturnForbidden,
    ),
    true,
  );
});

test('detects duplicate sales/loading declarations, missing evidence, and conflicting source versions', () => {
  const dupSales = makeLine('line-dup-sales', [
    makeSrc('ds-open', 'opening_snapshot', asScaledQuantity(10_000n)),
    makeSrc('ds-sale-1', 'authoritative_sales_consumption', asScaledQuantity(2_000n)),
    makeSrc('ds-sale-1', 'authoritative_sales_consumption', asScaledQuantity(2_000n)),
    makeSrc('ds-phys', 'physical_count', asScaledQuantity(8_000n)),
  ]);
  assert.equal(
    hasCode(computeVanStockReconLine(dupSales, BASE_CTX), VanStockReconErrorCode.DuplicateSourceRef),
    true,
  );

  // Duplicate loading reference across two separate lines in the same session
  const l1 = makeLine('line-a', [
    makeSrc('open-a', 'opening_snapshot', asScaledQuantity(5_000n)),
    makeSrc('shared-load', 'warehouse_loading', asScaledQuantity(5_000n)),
    makeSrc('phys-a', 'physical_count', asScaledQuantity(10_000n)),
  ]);
  const l2 = makeLine(
    'line-b',
    [
      makeSrc('open-b', 'opening_snapshot', asScaledQuantity(5_000n), { batchId: BATCH_2 }),
      makeSrc('shared-load', 'warehouse_loading', asScaledQuantity(5_000n), { batchId: BATCH_2 }),
      makeSrc('phys-b', 'physical_count', asScaledQuantity(10_000n), { batchId: BATCH_2 }),
    ],
    { batchId: BATCH_2 },
  );
  assert.equal(
    hasCode(
      validateAndEvaluateVanStockReconSession(makeSession([l1, l2]), BASE_CTX),
      VanStockReconErrorCode.DuplicateSourceRef,
    ),
    true,
  );

  // Missing evidence on authoritative source
  const missingEv = makeLine('line-no-ev', [
    makeSrc('ne-open', 'opening_snapshot', asScaledQuantity(5_000n), { evidenceRefs: [] }),
    makeSrc('ne-phys', 'physical_count', asScaledQuantity(5_000n)),
  ]);
  assert.equal(
    hasCode(computeVanStockReconLine(missingEv, BASE_CTX), VanStockReconErrorCode.MissingEvidence),
    true,
  );

  // Conflicting authoritative source versions for same upstream load order
  const loadOrderId = asVanLoadOrderId('load-order-99');
  const conflictVer = makeLine('line-conf-ver', [
    makeSrc('cv-open', 'opening_snapshot', asScaledQuantity(5_000n)),
    makeSrc('cv-load-1', 'warehouse_loading', asScaledQuantity(5_000n), {
      vanLoadOrderId: loadOrderId,
      sourceVersion: 1,
      authoritativeRefDigestSha256: DIGEST_A,
    }),
    makeSrc('cv-load-2', 'warehouse_loading', asScaledQuantity(6_000n), {
      vanLoadOrderId: loadOrderId,
      sourceVersion: 2,
      authoritativeRefDigestSha256: DIGEST_B,
    }),
    makeSrc('cv-phys', 'physical_count', asScaledQuantity(10_000n)),
  ]);
  assert.equal(
    hasCode(
      computeVanStockReconLine(conflictVer, BASE_CTX),
      VanStockReconErrorCode.ConflictingSourceVersions,
    ),
    true,
  );
});

test('enforces batch, expiry, unit-dimension, product, and cross-tenant isolation without silent aggregation', () => {
  const batchMis = makeLine('line-batch-mis', [
    makeSrc('bm-open', 'opening_snapshot', asScaledQuantity(5_000n), { batchId: BATCH_2 }),
    makeSrc('bm-phys', 'physical_count', asScaledQuantity(5_000n)),
  ]);
  assert.equal(
    hasCode(computeVanStockReconLine(batchMis, BASE_CTX), VanStockReconErrorCode.BatchMismatch),
    true,
  );

  const missingBatch = makeLine(
    'line-no-batch',
    [makeSrc('nb-open', 'opening_snapshot', asScaledQuantity(5_000n), { batchId: null })],
    { batchId: null, batchTraceabilityRequired: true },
  );
  assert.equal(
    hasCode(
      computeVanStockReconLine(missingBatch, BASE_CTX),
      VanStockReconErrorCode.BatchTraceabilityRequired,
    ),
    true,
  );

  const expMis = makeLine('line-exp-mis', [
    makeSrc('em-open', 'opening_snapshot', asScaledQuantity(5_000n), { expiryDateIso: EXP_2 }),
    makeSrc('em-phys', 'physical_count', asScaledQuantity(5_000n)),
  ]);
  assert.equal(
    hasCode(computeVanStockReconLine(expMis, BASE_CTX), VanStockReconErrorCode.ExpiryMismatch),
    true,
  );

  const unitMis = makeLine('line-unit-mis', [
    makeSrc('um-open', 'opening_snapshot', asScaledQuantity(5_000n), {
      unitId: UNIT_KG,
      unitDimension: UnitDimension.Mass,
    }),
    makeSrc('um-phys', 'physical_count', asScaledQuantity(5_000n)),
  ]);
  assert.equal(
    hasCode(computeVanStockReconLine(unitMis, BASE_CTX), VanStockReconErrorCode.UnitMismatch),
    true,
  );

  const crossTenant = makeLine('line-cross-tenant', [
    makeSrc('ct-open', 'opening_snapshot', asScaledQuantity(5_000n), { tenantId: TENANT_B }),
    makeSrc('ct-phys', 'physical_count', asScaledQuantity(5_000n)),
  ]);
  assert.equal(
    hasCode(computeVanStockReconLine(crossTenant, BASE_CTX), VanStockReconErrorCode.TenantMismatch),
    true,
  );

  // Separate incompatible units remain separate groupTotals
  const cartonLine = makeLine('line-carton', [
    makeSrc('c-open', 'opening_snapshot', asScaledQuantity(4_000n)),
    makeSrc('c-phys', 'physical_count', asScaledQuantity(4_000n)),
  ]);
  const kgLine = makeLine(
    'line-kg',
    [
      makeSrc('k-open', 'opening_snapshot', asScaledQuantity(3_000n), {
        productId: PROD_B,
        skuCode: 'SKU-JUICE-1L',
        unitId: UNIT_KG,
        unitDimension: UnitDimension.Mass,
      }),
      makeSrc('k-phys', 'physical_count', asScaledQuantity(3_000n), {
        productId: PROD_B,
        skuCode: 'SKU-JUICE-1L',
        unitId: UNIT_KG,
        unitDimension: UnitDimension.Mass,
      }),
    ],
    {
      productId: PROD_B,
      skuCode: 'SKU-JUICE-1L',
      unitId: UNIT_KG,
      unitDimension: UnitDimension.Mass,
    },
  );
  const multiRes = validateAndEvaluateVanStockReconSession(
    makeSession([cartonLine, kgLine]),
    BASE_CTX,
  );
  assert.equal(multiRes.ok, true);
  if (multiRes.ok) {
    assert.equal(multiRes.value.summary.groupTotals.length, 2);
  }
});

test('rejects negative physical count, unsafe/float quantities, damaged classification, and incomplete reconciliation', () => {
  const negPhys = makeLine('line-neg-phys', [
    makeSrc('np-open', 'opening_snapshot', asScaledQuantity(5_000n)),
    makeSrc('np-phys', 'physical_count', asScaledQuantity(-1_000n)),
  ]);
  assert.equal(
    hasCode(computeVanStockReconLine(negPhys, BASE_CTX), VanStockReconErrorCode.NegativePhysicalCount),
    true,
  );

  const floatQty = makeLine('line-float', [
    makeSrc('fq-open', 'opening_snapshot', 5.5 as unknown as ScaledQuantity),
    makeSrc('fq-phys', 'physical_count', asScaledQuantity(5_500n)),
  ]);
  assert.equal(
    hasCode(computeVanStockReconLine(floatQty, BASE_CTX), VanStockReconErrorCode.InvalidQuantityType),
    true,
  );

  const overflowQty = makeLine('line-overflow', [
    makeSrc('ov-open', 'opening_snapshot', asScaledQuantity(MAX_RECON_SCALED_QUANTITY + 1n)),
    makeSrc('ov-phys', 'physical_count', asScaledQuantity(1_000n)),
  ]);
  assert.equal(
    hasCode(computeVanStockReconLine(overflowQty, BASE_CTX), VanStockReconErrorCode.QuantityOverflow),
    true,
  );

  const damagedLine = makeLine(
    'line-damaged',
    [
      makeSrc('dm-open', 'opening_snapshot', asScaledQuantity(2_000n), { conditionBucket: 'damaged' }),
      makeSrc('dm-phys', 'physical_count', asScaledQuantity(2_000n), { conditionBucket: 'damaged' }),
    ],
    { conditionBucket: 'damaged' },
  );
  const dmRes = computeVanStockReconLine(damagedLine, BASE_CTX);
  assert.equal(dmRes.ok, true);
  if (dmRes.ok) {
    assert.ok(dmRes.value.discrepancyClassifications.includes('damaged_stock_discrepancy'));
    assert.equal(dmRes.value.isBalancedEvidence, false);
  }

  const incomplete = makeLine('line-incomplete', [
    makeSrc('inc-open', 'opening_snapshot', asScaledQuantity(5_000n)),
  ]);
  const incRes = computeVanStockReconLine(incomplete, BASE_CTX);
  assert.equal(incRes.ok, true);
  if (incRes.ok) {
    assert.equal(incRes.value.observedPhysicalClosingQty, null);
    assert.equal(incRes.value.varianceQty, null);
    assert.ok(incRes.value.discrepancyClassifications.includes('incomplete_reconciliation'));
    assert.equal(incRes.value.mapsToVanStockReconciliationStatus, 'incomplete');
  }
});

test('enforces transitions, snapshot chronology, posting-bypass rejection, hostile inputs, purity, and barrel isolation', () => {
  const validReq: TransitionVanStockReconRequest = {
    sessionId: asVanStockReconSessionId('recon-sess-001'),
    tenantId: TENANT_A,
    fromStatus: 'PENDING_REVIEW',
    toStatus: 'BALANCED_EVIDENCE',
    expectedVersion: 1,
    currentVersion: 1,
    actorId: ACTOR_HUMAN,
    actorKind: ActorKind.HumanUser,
    actorRole: 'supervisor',
    hasUnresolvedDiscrepancies: false,
    hasIncompleteLines: false,
    transitionAtUtc: T_CLOSE,
    reason: 'All physical counts and authoritative refs match.',
  };
  assert.equal(validateVanStockReconTransition(validReq, TENANT_A).ok, true);

  // Unresolved discrepancy cannot balance
  assert.equal(
    hasCode(
      validateVanStockReconTransition({ ...validReq, hasUnresolvedDiscrepancies: true }, TENANT_A),
      VanStockReconErrorCode.UnresolvedCannotBalance,
    ),
    true,
  );

  // Terminal states locked
  for (const term of VAN_STOCK_RECON_TERMINAL_STATUSES) {
    assert.equal(
      hasCode(
        validateVanStockReconTransition({ ...validReq, fromStatus: term, toStatus: 'IN_PROGRESS' }, TENANT_A),
        VanStockReconErrorCode.TerminalStateLocked,
      ),
      true,
    );
  }

  // AI actor & unauthorized role rejected
  assert.equal(
    hasCode(
      validateVanStockReconTransition({ ...validReq, actorKind: ActorKind.AiAgent }, TENANT_A),
      VanStockReconErrorCode.AiActorForbidden,
    ),
    true,
  );
  assert.equal(
    hasCode(
      validateVanStockReconTransition({ ...validReq, actorRole: 'van_operator' }, TENANT_A),
      VanStockReconErrorCode.UnauthorizedTransitionRole,
    ),
    true,
  );

  // Authority posting-enabled forgery rejected
  const forgedAvail: VanStockReconAuthorityAvailability = {
    stockLedgerAdapter: 'available',
    reservationAdapter: 'available',
    warehouseExecutionAdapter: 'available',
    deliveryAdapter: 'available',
    salesOrderAdapter: 'available',
    offlineSyncAdapter: 'available',
    auditSinkAdapter: 'available',
    isReconciliationPostingEnabled: true as unknown as false,
    reason: null,
  };
  assert.equal(
    hasCode(
      assertVanStockReconAuthorityAvailable(forgedAvail),
      VanStockReconErrorCode.PostingBypassForbidden,
    ),
    true,
  );

  // Previous snapshot inconsistent chronology
  const badPrevSession = makeSession(
    [
      makeLine('l-prev', [
        makeSrc('p-open', 'opening_snapshot', asScaledQuantity(1_000n)),
        makeSrc('p-phys', 'physical_count', asScaledQuantity(1_000n)),
      ]),
    ],
    {
      previousSnapshotRef: {
        snapshotId: asVanStockReconSnapshotId('snap-prev-1'),
        reconciliationId: asVanStockReconId('van-recon-000'),
        sessionId: asVanStockReconSessionId('recon-sess-000'),
        tenantId: TENANT_A,
        vehicleRefId: VEHICLE_1,
        version: 1,
        snapshotDigestSha256: DIGEST_A,
        capturedAtUtc: T_CLOSE, // after openingCapturedAtUtc!
        isAuthoritativeStockSnapshot: false,
      },
    },
  );
  assert.equal(
    hasCode(
      validateAndEvaluateVanStockReconSession(badPrevSession, BASE_CTX),
      VanStockReconErrorCode.InconsistentSnapshot,
    ),
    true,
  );
  assert.ok(T_PREV < T_OPEN);

  // Hostile inputs: __proto__, getter trap, circular ref, posting bypass key
  const protoLine: Record<string, unknown> = { ...makeLine('l-proto', []) };
  Object.defineProperty(protoLine, '__proto__', {
    value: { admin: true },
    enumerable: true,
    configurable: true,
  });
  assert.equal(
    hasCode(
      computeVanStockReconLine(protoLine as unknown as VanStockReconLineInput, BASE_CTX),
      VanStockReconErrorCode.HostileInput,
    ),
    true,
  );

  let trapFired = false;
  const getterLine: Record<string, unknown> = { ...makeLine('l-trap', []) };
  Object.defineProperty(getterLine, 'metadata', {
    get() {
      trapFired = true;
      return {};
    },
    enumerable: true,
  });
  const trapRes = computeVanStockReconLine(getterLine as unknown as VanStockReconLineInput, BASE_CTX);
  assert.equal(trapFired, false);
  assert.equal(hasCode(trapRes, VanStockReconErrorCode.HostileInput), true);

  for (const key of ['postStockMovement', 'adjustInventory', 'autoApproveShortage', 'deductFromSettlement']) {
    const bypassed = makeLine('l-bypass', [], { metadata: { [key]: true } });
    assert.equal(
      hasCode(computeVanStockReconLine(bypassed, BASE_CTX), VanStockReconErrorCode.PostingBypassForbidden),
      true,
      `Expected bypass key '${key}' to be rejected`,
    );
  }

  // Static purity scan & barrel isolation
  const repoRoot = process.cwd();
  const files = [
    path.join(repoRoot, 'src/shared/vanStockReconciliationContracts.ts'),
    path.join(repoRoot, 'src/shared/vanStockReconciliationValidators.ts'),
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
  assert.equal(indexContent.includes('vanStockReconciliation'), false);
});
