/**
 * P3.8.2 — Adversarial Tests for Inventory Evidence Contracts & Data Quality.
 *
 * Covers all 19 required adversarial areas and verifies all 12 contract
 * invariants strictly in-memory with zero DB/network/filesystem side effects.
 */

import assert from 'node:assert/strict';
import test from 'node:test';

import { BatchLifecycleStatus } from '../src/shared/batchInventory.ts';
import { QUANTITY_SCALE } from '../src/shared/constants.ts';
import {
  EvidenceAvailabilityState,
  INVENTORY_EVIDENCE_SCHEMA_VERSION,
  InventoryEvidenceFindingCode,
  normalizeEvidenceQuantity,
  parseScaledQuantityFromEvidence,
  parseStrictIsoTimestamp,
  serializeEvidenceSnapshotForJson,
  SupportedEvidenceCategory,
  validateAndNormalizeInventoryEvidenceSnapshot,
  validateObservationWindow,
  type InventoryEvidenceValidationOptions,
} from '../src/shared/inventoryEvidenceContracts.ts';
import { EvidenceCondition } from '../src/shared/planningContracts.ts';
import type { TenantContext, TenantId } from '../src/shared/security.ts';
import type { WarehouseAccessGrant } from '../src/shared/securityTenantIsolationContracts.ts';
import { asWarehouseId } from '../src/shared/warehouse.ts';

// ---------------------------------------------------------------------------
// Shared Fixtures
// ---------------------------------------------------------------------------

const TENANT_A = 'tenant-p382-a' as TenantId;
const TENANT_B = 'tenant-p382-b' as TenantId;
const WH_1 = asWarehouseId('wh-001');
const WH_2 = asWarehouseId('wh-002');
const PROD_1 = 'prod-rice-10kg';
const BATCH_1 = 'BATCH-2026-01';

const TRUSTED_CTX_A: TenantContext = {
  tenantId: TENANT_A,
  isolationMode: 'strict_row_scoped',
  source: 'auth_token',
};

const UNTRUSTED_CTX_A: TenantContext = {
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

function makeSource(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    sourceRefId: 'src-1',
    sourceSystem: 'stock_projection',
    sourceRevision: 'rev-10',
    tenantId: TENANT_A,
    observedAt: '2026-12-22T10:00:00+05:00',
    condition: EvidenceCondition.Verified,
    ...overrides,
  };
}

function makeCompletePayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    schemaVersion: INVENTORY_EVIDENCE_SCHEMA_VERSION,
    snapshotId: 'snap-p382-001',
    tenantId: TENANT_A,
    productId: PROD_1,
    warehouseId: WH_1,
    isBatchTracked: true,
    generatedAt: '2026-12-22T05:05:00.000Z',
    observationWindow: {
      startDate: '2026-12-01',
      endDate: '2026-12-22',
      timezone: 'UTC',
    },
    entries: [
      {
        category: SupportedEvidenceCategory.AvailableQuantity,
        availability: EvidenceAvailabilityState.Present,
        value: { scaledInteger: '5000', scale: QUANTITY_SCALE },
        source: makeSource({ sourceRefId: 'src-avail' }),
      },
      {
        category: SupportedEvidenceCategory.ReservedQuantity,
        availability: EvidenceAvailabilityState.Present,
        value: { scaledInteger: '0', scale: QUANTITY_SCALE },
        source: makeSource({ sourceRefId: 'src-resv' }),
      },
      {
        category: SupportedEvidenceCategory.BatchExpiry,
        availability: EvidenceAvailabilityState.Present,
        value: {
          batchId: BATCH_1,
          lifecycleStatus: BatchLifecycleStatus.Active,
          expiryDate: '2027-06-30',
        },
        source: makeSource({ sourceRefId: 'src-batch' }),
      },
      {
        category: SupportedEvidenceCategory.WarehouseLocation,
        availability: EvidenceAvailabilityState.Present,
        value: { warehouseId: WH_1, locationId: 'bin-a1' },
        source: makeSource({ sourceRefId: 'src-wh' }),
      },
      {
        category: SupportedEvidenceCategory.SourceFreshness,
        availability: EvidenceAvailabilityState.Present,
        value: {
          declaredRevision: 'rev-10',
          declaredCondition: EvidenceCondition.Verified,
          declaredObservedAt: '2026-12-22T05:00:00Z',
        },
        source: makeSource({ sourceRefId: 'src-fresh' }),
      },
    ],
    ...overrides,
  };
}

function makeBaseOptions(
  overrides: Partial<InventoryEvidenceValidationOptions> = {},
): InventoryEvidenceValidationOptions {
  return {
    trustedTenantContext: TRUSTED_CTX_A,
    warehouseAccessGrant: GRANT_WH1,
    verifiedProductIds: [PROD_1],
    verifiedBatchIds: [BATCH_1],
    referenceTime: '2026-12-22T05:10:00.000Z',
    maxAgeMs: 3_600_000,
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// 1, 2 & 3: Complete, Partial, Explicit Zero vs Missing/Unknown/NotProvided
// ---------------------------------------------------------------------------

test('1, 2 & 3: valid complete snapshot, partial snapshot & explicit zero vs missing/unknown/not_provided', () => {
  // 1. Valid complete snapshot with explicit zero reserved quantity
  const payload = makeCompletePayload();
  const res = validateAndNormalizeInventoryEvidenceSnapshot(payload, makeBaseOptions());
  assert.equal(res.ok, true);
  assert.equal(res.quality.status, 'VALID');
  assert.equal(res.quality.completeness.isComplete, true);
  assert.equal(res.quality.completeness.presentCount, 5);
  assert.equal(res.quality.completeness.explicitZeroCount, 1);
  assert.equal(res.quality.freshness.status, 'FRESH');
  assert.equal(res.quality.freshness.isCallerTimestampTrustedProof, false);
  assert.equal(res.quality.confidenceBasis, 'trusted_boundary_complete');
  assert.equal(res.snapshot?.nonClaims.isInventoryAuthority, false);
  assert.equal(res.snapshot?.nonClaims.isForecast, false);
  assert.equal(res.snapshot?.nonClaims.isFinancialValuation, false);
  assert.equal(res.snapshot?.nonClaims.canMutateLedger, false);
  assert.equal(res.snapshot?.nonClaims.warehousePostingEnabled, false);

  // Original raw timestamp preserved alongside UTC normalization (+05:00 -> 05:00:00.000Z)
  const availEntry = res.snapshot?.entries.find(
    (e) => e.category === SupportedEvidenceCategory.AvailableQuantity,
  );
  assert.equal(availEntry?.source?.observedAt.raw, '2026-12-22T10:00:00+05:00');
  assert.equal(availEntry?.source?.observedAt.utc, '2026-12-22T05:00:00.000Z');

  // 2. Valid partial snapshot -> INSUFFICIENT_DATA (never implies complete knowledge)
  const partial = validateAndNormalizeInventoryEvidenceSnapshot(
    makeCompletePayload({
      entries: [
        {
          category: SupportedEvidenceCategory.AvailableQuantity,
          availability: EvidenceAvailabilityState.Present,
          value: { scaledInteger: '1000', scale: QUANTITY_SCALE },
          source: makeSource({ sourceRefId: 'src-avail' }),
        },
        {
          category: SupportedEvidenceCategory.ReservedQuantity,
          availability: EvidenceAvailabilityState.Missing,
          value: null,
          source: null,
        },
        {
          category: SupportedEvidenceCategory.BatchExpiry,
          availability: EvidenceAvailabilityState.Unknown,
          value: null,
          source: null,
        },
        {
          category: SupportedEvidenceCategory.WarehouseLocation,
          availability: EvidenceAvailabilityState.NotProvided,
          value: null,
          source: null,
        },
      ],
    }),
    makeBaseOptions(),
  );
  assert.equal(partial.quality.status, 'INSUFFICIENT_DATA');
  assert.equal(partial.quality.completeness.isComplete, false);
  assert.equal(partial.quality.completeness.missingCount, 1);
  assert.equal(partial.quality.completeness.unknownCount, 1);
  assert.equal(partial.quality.completeness.notProvidedCount, 2); // 1 explicit + 1 omitted category
  assert.equal(partial.quality.completeness.explicitZeroCount, 0);

  // 3. Value carried on MISSING/UNKNOWN/NOT_PROVIDED must be rejected (missing ≠ zero!)
  const missingWithZero = validateAndNormalizeInventoryEvidenceSnapshot(
    makeCompletePayload({
      entries: [
        {
          category: SupportedEvidenceCategory.ReservedQuantity,
          availability: EvidenceAvailabilityState.Missing,
          value: { scaledInteger: '0', scale: QUANTITY_SCALE },
          source: null,
        },
      ],
    }),
    makeBaseOptions(),
  );
  assert.equal(missingWithZero.ok, false);
  assert.equal(missingWithZero.quality.status, 'INVALID');
  assert.ok(
    missingWithZero.quality.findings.some(
      (f) => f.code === InventoryEvidenceFindingCode.ValueProvidedForUnavailable,
    ),
  );
});

// ---------------------------------------------------------------------------
// 4 & 5: Source Provenance Missing, Duplicate & Conflicting
// ---------------------------------------------------------------------------

test('4 & 5: missing provenance, duplicate source reference & conflicting source provenance', () => {
  const baseEntries = makeCompletePayload().entries as Record<string, unknown>[];

  // Missing source on PRESENT
  const missingSrc = validateAndNormalizeInventoryEvidenceSnapshot(
    makeCompletePayload({
      entries: [{ ...baseEntries[0], source: null }, ...baseEntries.slice(1)],
    }),
    makeBaseOptions(),
  );
  assert.equal(missingSrc.ok, false);
  assert.ok(
    missingSrc.quality.findings.some(
      (f) => f.code === InventoryEvidenceFindingCode.MissingSourceProvenance,
    ),
  );

  // Duplicate identical sourceRefId -> warning
  const dupSrc = validateAndNormalizeInventoryEvidenceSnapshot(
    makeCompletePayload({
      entries: [
        { ...baseEntries[0], source: makeSource({ sourceRefId: 'src-shared' }) },
        { ...baseEntries[1], source: makeSource({ sourceRefId: 'src-shared' }) },
        ...baseEntries.slice(2),
      ],
    }),
    makeBaseOptions(),
  );
  assert.ok(
    dupSrc.quality.findings.some(
      (f) => f.code === InventoryEvidenceFindingCode.DuplicateSourceReference,
    ),
  );
  assert.equal(dupSrc.quality.status, 'QUALIFIED');

  // Conflicting metadata on same sourceRefId -> critical INVALID
  const confSrc = validateAndNormalizeInventoryEvidenceSnapshot(
    makeCompletePayload({
      entries: [
        { ...baseEntries[0], source: makeSource({ sourceRefId: 'src-shared', sourceRevision: 'rev-1' }) },
        { ...baseEntries[1], source: makeSource({ sourceRefId: 'src-shared', sourceRevision: 'rev-2' }) },
        ...baseEntries.slice(2),
      ],
    }),
    makeBaseOptions(),
  );
  assert.equal(confSrc.ok, false);
  assert.equal(confSrc.quality.status, 'INVALID');
  assert.ok(
    confSrc.quality.findings.some(
      (f) => f.code === InventoryEvidenceFindingCode.ConflictingSourceProvenance,
    ),
  );
});

// ---------------------------------------------------------------------------
// 6, 7 & 8: Tenant Trust, Cross-Tenant, Unverifiable Refs & Unsupported Categories
// ---------------------------------------------------------------------------

test('6, 7 & 8: untrusted/missing tenant, cross-tenant, unverifiable warehouse/product/batch & unsupported categories', () => {
  // Missing trustedTenantContext
  const noCtx = validateAndNormalizeInventoryEvidenceSnapshot(
    makeCompletePayload(),
    makeBaseOptions({ trustedTenantContext: null }),
  );
  assert.equal(noCtx.ok, false);
  assert.equal(noCtx.quality.status, 'INVALID');
  assert.ok(
    noCtx.quality.findings.some(
      (f) => f.code === InventoryEvidenceFindingCode.UnverifiableTenantIdentity,
    ),
  );

  // Untrusted header_unverified tenant context
  const hdrCtx = validateAndNormalizeInventoryEvidenceSnapshot(
    makeCompletePayload(),
    makeBaseOptions({ trustedTenantContext: UNTRUSTED_CTX_A }),
  );
  assert.equal(hdrCtx.ok, false);
  assert.ok(
    hdrCtx.quality.findings.some(
      (f) => f.code === InventoryEvidenceFindingCode.UntrustedTenantContext,
    ),
  );

  // Cross-tenant payload & source provenance
  const cross = validateAndNormalizeInventoryEvidenceSnapshot(
    makeCompletePayload({ tenantId: TENANT_B }),
    makeBaseOptions(),
  );
  assert.equal(cross.ok, false);
  assert.ok(
    cross.quality.findings.some(
      (f) => f.code === InventoryEvidenceFindingCode.CrossTenantEvidence,
    ),
  );

  // MW-GAP-10 unavailable warehouse grant & unauthorized warehouse
  const unavailWh = validateAndNormalizeInventoryEvidenceSnapshot(
    makeCompletePayload(),
    makeBaseOptions({ warehouseAccessGrant: GRANT_UNAVAILABLE }),
  );
  assert.equal(unavailWh.ok, false);
  assert.ok(
    unavailWh.quality.findings.some(
      (f) => f.code === InventoryEvidenceFindingCode.UnverifiableWarehouseReference,
    ),
  );

  const unauthWh = validateAndNormalizeInventoryEvidenceSnapshot(
    makeCompletePayload({ warehouseId: WH_2 }),
    makeBaseOptions({ warehouseAccessGrant: GRANT_WH1 }),
  );
  assert.equal(unauthWh.ok, false);
  assert.ok(
    unauthWh.quality.findings.some(
      (f) => f.code === InventoryEvidenceFindingCode.UnauthorizedWarehouseReference,
    ),
  );

  // Unverifiable product / batch allowlists
  const badProd = validateAndNormalizeInventoryEvidenceSnapshot(
    makeCompletePayload(),
    makeBaseOptions({ verifiedProductIds: ['other-prod'] }),
  );
  assert.equal(badProd.ok, false);
  assert.ok(
    badProd.quality.findings.some(
      (f) => f.code === InventoryEvidenceFindingCode.UnverifiableProductReference,
    ),
  );

  const badBatch = validateAndNormalizeInventoryEvidenceSnapshot(
    makeCompletePayload(),
    makeBaseOptions({ verifiedBatchIds: ['OTHER-BATCH'] }),
  );
  assert.equal(badBatch.ok, false);
  assert.ok(
    badBatch.quality.findings.some(
      (f) => f.code === InventoryEvidenceFindingCode.UnverifiableBatchReference,
    ),
  );

  // Unsupported categories (sales, purchase, invoice, cost, valuation, lead_time, demand_forecast)
  for (const cat of ['sales', 'purchase_order', 'invoice', 'unit_cost', 'valuation', 'supplier_lead_time', 'demand_forecast']) {
    const unsup = validateAndNormalizeInventoryEvidenceSnapshot(
      makeCompletePayload({
        entries: [{ category: cat, availability: EvidenceAvailabilityState.Present, value: {}, source: makeSource() }],
      }),
      makeBaseOptions(),
    );
    assert.equal(unsup.ok, false, `must reject ${cat}`);
    assert.ok(
      unsup.quality.findings.some(
        (f) => f.code === InventoryEvidenceFindingCode.UnsupportedEvidenceCategory,
      ),
    );
  }
});

// ---------------------------------------------------------------------------
// 9, 10 & 19: Quantity Precision, Scale, Overflow, Negative & Serialization
// ---------------------------------------------------------------------------

test('9, 10 & 19: exact BigInt quantity, scale, overflow, unsafe numbers, negatives & JSON serialization roundtrip', () => {
  // Valid BigInt > Number.MAX_SAFE_INTEGER within MAX_INVENTORY_SCALED_QUANTITY
  const bigOk = normalizeEvidenceQuantity({
    scaledInteger: '9007199254740995001',
    scale: QUANTITY_SCALE,
  });
  assert.equal(bigOk.valid, true);
  if (bigOk.valid) {
    assert.equal(bigOk.value.scaledInteger, '9007199254740995001');
    assert.equal(bigOk.value.decimalString, '9007199254740995.001');
    assert.equal(bigOk.value.isExplicitZero, false);
    assert.equal(parseScaledQuantityFromEvidence(bigOk.value), 9007199254740995001n);
  }

  // Wrong scale
  const wrongScale = normalizeEvidenceQuantity({ scaledInteger: '1000', scale: 100 });
  assert.equal(wrongScale.valid, false);
  if (!wrongScale.valid) {
    assert.equal(wrongScale.code, InventoryEvidenceFindingCode.InvalidQuantityScale);
  }

  // Overflow (> MAX_INVENTORY_SCALED_QUANTITY)
  const overflow = normalizeEvidenceQuantity({ scaledInteger: '99999999999999999999', scale: QUANTITY_SCALE });
  assert.equal(overflow.valid, false);
  if (!overflow.valid) {
    assert.equal(overflow.code, InventoryEvidenceFindingCode.QuantityOverflow);
  }

  // Negative forbidden
  const neg = normalizeEvidenceQuantity({ scaledInteger: '-100', scale: QUANTITY_SCALE });
  assert.equal(neg.valid, false);
  if (!neg.valid) {
    assert.equal(neg.code, InventoryEvidenceFindingCode.NegativeQuantityForbidden);
  }

  // Unsafe numeric / float / whitespace coercion rejected
  for (const bad of [
    100,
    1.5,
    { scaledInteger: 1000, scale: QUANTITY_SCALE },
    { scaledInteger: '10.5', scale: QUANTITY_SCALE },
    { scaledInteger: ' 1000 ', scale: QUANTITY_SCALE },
    { scaledInteger: '1e5', scale: QUANTITY_SCALE },
  ]) {
    const res = normalizeEvidenceQuantity(bad);
    assert.equal(res.valid, false, `must reject ${JSON.stringify(bad)}`);
  }

  // JSON serialization boundary contains zero raw bigint values
  const validated = validateAndNormalizeInventoryEvidenceSnapshot(makeCompletePayload(), makeBaseOptions());
  assert.equal(validated.ok, true);
  assert.ok(validated.snapshot);
  const jsonSafe = serializeEvidenceSnapshotForJson(validated.snapshot!);
  assert.equal(typeof JSON.stringify(jsonSafe), 'string');
  assert.equal((jsonSafe as { snapshotId: string }).snapshotId, 'snap-p382-001');
});

// ---------------------------------------------------------------------------
// 11, 12 & 13: Timestamps, Timezone Offsets, Observation Windows & Staleness
// ---------------------------------------------------------------------------

test('11, 12 & 13: invalid timestamps, timezone offsets, future dates, reversed windows & stale evidence', () => {
  // Invalid timestamps & offsets
  for (const badTs of [
    '2026-02-30T10:00:00Z',
    '2026-12-22T25:00:00Z',
    '2026-12-22T10:00:00+15:00',
    '2026-12-22T10:00:00',
    'not-a-date',
    ' 2026-12-22T10:00:00Z',
  ]) {
    const ts = parseStrictIsoTimestamp(badTs);
    assert.equal(ts.valid, false, `must reject timestamp "${badTs}"`);
  }

  // Reversed & impossible observation window
  assert.equal(
    validateObservationWindow({ startDate: '2026-12-25', endDate: '2026-12-01', timezone: 'UTC' }).valid,
    false,
  );
  assert.equal(
    validateObservationWindow({ startDate: '2026-02-30', endDate: '2026-03-01', timezone: 'UTC' }).valid,
    false,
  );

  // Future-dated evidence rejected relative to explicit referenceTime
  const future = validateAndNormalizeInventoryEvidenceSnapshot(
    makeCompletePayload(),
    makeBaseOptions({ referenceTime: '2026-12-22T04:00:00.000Z' }),
  );
  assert.equal(future.ok, false);
  assert.equal(future.quality.freshness.status, 'FUTURE_DATED');
  assert.ok(
    future.quality.findings.some((f) => f.code === InventoryEvidenceFindingCode.FutureDatedEvidence),
  );

  // Stale evidence cannot silently become fresh
  const stale = validateAndNormalizeInventoryEvidenceSnapshot(
    makeCompletePayload(),
    makeBaseOptions({ referenceTime: '2026-12-23T12:00:00.000Z', maxAgeMs: 3_600_000 }),
  );
  assert.equal(stale.ok, false);
  assert.equal(stale.quality.status, 'STALE');
  assert.equal(stale.quality.freshness.status, 'STALE');

  // Missing referenceTime yields UNVERIFIED_NO_REFERENCE_TIME / QUALIFIED (never FRESH)
  const noRef = validateAndNormalizeInventoryEvidenceSnapshot(
    makeCompletePayload(),
    makeBaseOptions({ referenceTime: null }),
  );
  assert.equal(noRef.quality.freshness.status, 'UNVERIFIED_NO_REFERENCE_TIME');
  assert.equal(noRef.quality.status, 'QUALIFIED');
});

// ---------------------------------------------------------------------------
// 14, 15, 16, 17 & 18: Safety Guards, Bounds, Determinism & Immutability
// ---------------------------------------------------------------------------

test('14, 15, 16, 17 & 18: malformed objects, prototype pollution, getters, size/depth bounds, determinism & no mutation', () => {
  // 14. Malformed top-level inputs
  for (const bad of [null, undefined, [], 'str', 42, new Date(), new Map()]) {
    const r = validateAndNormalizeInventoryEvidenceSnapshot(bad, makeBaseOptions());
    assert.equal(r.ok, false);
    assert.equal(r.quality.status, 'INVALID');
  }

  // 15. Prototype-pollution key rejected
  const protoPayload = JSON.parse('{"schemaVersion":"p3.8.2.v1","__proto__":{"polluted":true}}');
  const protoRes = validateAndNormalizeInventoryEvidenceSnapshot(protoPayload, makeBaseOptions());
  assert.equal(protoRes.ok, false);
  assert.ok(
    protoRes.quality.findings.some(
      (f) => f.code === InventoryEvidenceFindingCode.PrototypePollutionKey,
    ),
  );

  // Getter accessor rejected without invoking it
  let getterInvoked = false;
  const getterObj: Record<string, unknown> = { ...makeCompletePayload() };
  Object.defineProperty(getterObj, 'snapshotId', {
    enumerable: true,
    get() {
      getterInvoked = true;
      return 'evil';
    },
  });
  const getterRes = validateAndNormalizeInventoryEvidenceSnapshot(getterObj, makeBaseOptions());
  assert.equal(getterRes.ok, false);
  assert.equal(getterInvoked, false);
  assert.ok(
    getterRes.quality.findings.some(
      (f) => f.code === InventoryEvidenceFindingCode.UnsafeObjectStructure,
    ),
  );

  // Cyclic object rejected safely
  const cyclic: Record<string, unknown> = { ...makeCompletePayload() };
  cyclic.self = cyclic;
  const cycRes = validateAndNormalizeInventoryEvidenceSnapshot(cyclic, makeBaseOptions());
  assert.equal(cycRes.ok, false);
  assert.ok(
    cycRes.quality.findings.some(
      (f) => f.code === InventoryEvidenceFindingCode.UnsafeObjectStructure,
    ),
  );

  // 16. Excessive nesting depth & collection size rejected deterministically
  let deep: Record<string, unknown> = { leaf: true };
  for (let i = 0; i < 15; i++) deep = { next: deep };
  const deepRes = validateAndNormalizeInventoryEvidenceSnapshot(
    { ...makeCompletePayload(), extra: deep },
    makeBaseOptions({ maxNestingDepth: 8 }),
  );
  assert.equal(deepRes.ok, false);
  assert.ok(
    deepRes.quality.findings.some(
      (f) => f.code === InventoryEvidenceFindingCode.StructureLimitExceeded,
    ),
  );

  const hugeEntries = Array.from({ length: 205 }, (_, i) => ({
    category: SupportedEvidenceCategory.AvailableQuantity,
    availability: EvidenceAvailabilityState.Missing,
    value: null,
    source: null,
    note: `n-${i}`,
  }));
  const bigRes = validateAndNormalizeInventoryEvidenceSnapshot(
    makeCompletePayload({ entries: hugeEntries }),
    makeBaseOptions(),
  );
  assert.equal(bigRes.ok, false);
  assert.ok(
    bigRes.quality.findings.some(
      (f) => f.code === InventoryEvidenceFindingCode.StructureLimitExceeded,
    ),
  );

  // 17 & 18. Determinism, finding ordering & zero caller-input mutation
  const input = makeCompletePayload();
  const inputCopy = JSON.stringify(input);
  const opts = makeBaseOptions();
  const r1 = validateAndNormalizeInventoryEvidenceSnapshot(input, opts);
  const r2 = validateAndNormalizeInventoryEvidenceSnapshot(input, opts);
  assert.deepEqual(r1, r2);
  assert.equal(JSON.stringify(input), inputCopy, 'caller input must never be mutated');
  assert.equal(Object.isFrozen(r1.snapshot), true);
  assert.equal(Object.isFrozen(r1.quality), true);
  assert.equal(Object.isFrozen(r1.quality.findings), true);
});
