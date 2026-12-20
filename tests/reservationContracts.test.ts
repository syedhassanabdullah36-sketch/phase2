/**
 * Focused contract and deterministic validation tests for DISTROVA P3.5.2
 * (`src/shared/inventoryReservation.ts`).
 *
 * Covers identity, allocations, exact BigInt quantity & serialization,
 * lifecycle transitions, operation shapes, all nine unresolved policy gates
 * (bypass prevention & independent read operation), P3.3/P3.4 compatibility
 * preconditions, determinism, and input immutability.
 */

import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ALLOWED_MIN_SHELF_LIFE_DAYS,
  ALLOWED_RESERVATION_TRANSITIONS,
  asBatchId,
  asOrderReferenceId,
  asReservationAllocationId,
  asReservationId,
  buildReservationIdempotencyKey,
  DEFAULT_SMART_WORK_V1_POLICY_CONFIG,
  evaluateReservationIdempotency,
  evaluateReservationPolicyGate,
  ExpiryBoundaryPolicy,
  InventoryReferenceType,
  MAX_INVENTORY_SCALED_QUANTITY,
  OPERATION_REQUIRED_POLICIES,
  QUANTITY_SCALE,
  RESERVATION_EVENT_TYPES,
  RESERVATION_PERMISSIONS,
  RESERVATION_POLICY_IDS,
  RESERVATION_POLICY_REGISTER,
  ReservationAllocationStatus,
  ReservationErrorCode,
  ReservationStatus,
  serializeReservationQuantity,
  TERMINAL_RESERVATION_STATUSES,
  UNVERIFIED_BATCH_PROJECTION_COMPLETENESS,
  validateProjectionCompletenessForReservation,
  validateReservationAllocations,
  validateReservationIdempotencyMeta,
  validateReservationIdentity,
  validateReservationOperationInput,
  validateReservationPolicyConfig,
  validateReservationQuantity,
  validateReservationTransition,
  type ProductId,
  type UnitId,
} from '../src/shared/index.ts';

const TENANT_A = 'tenant-alpha';
const TENANT_B = 'tenant-beta';
const RES_1 = asReservationId('res-001');
const PROD_1 = 'prod-001' as ProductId;
const PROD_2 = 'prod-002' as ProductId;
const UNIT_EA = 'unit-ea' as UnitId;
const UNIT_KG = 'unit-kg' as UnitId;
const ORD_1 = asOrderReferenceId('ord-1001');
const BAT_1 = asBatchId('bat-001');
const BAT_2 = asBatchId('bat-002');
const SHA_A = 'a'.repeat(64);
const SHA_B = 'b'.repeat(64);

function makeValidIdentity() {
  return {
    id: RES_1,
    tenantId: TENANT_A,
    productId: PROD_1,
    baseUnitId: UNIT_EA,
    referenceType: InventoryReferenceType.Order,
    referenceId: ORD_1,
    referenceLineId: 'line-01',
  };
}

function makeValidAllocation(overrides: Record<string, unknown> = {}) {
  return {
    identity: {
      id: asReservationAllocationId('alloc-001'),
      reservationId: RES_1,
      tenantId: TENANT_A,
      productId: PROD_1,
      batchId: BAT_1,
      baseUnitId: UNIT_EA,
      ...(overrides.identity as Record<string, unknown> | undefined),
    },
    allocatedQty: '5000',
    consumedQty: '0',
    releasedQty: '0',
    status: ReservationAllocationStatus.Active,
    version: 1,
    ...Object.fromEntries(Object.entries(overrides).filter(([k]) => k !== 'identity')),
  };
}

test('P3.5.2 identity: valid references, exact preservation, malformed/coerced rejection, and unknown fields', () => {
  const valid = validateReservationIdentity(makeValidIdentity());
  assert.equal(valid.valid, true);
  if (valid.valid) {
    assert.equal(valid.value.id, RES_1);
    assert.equal(valid.value.tenantId, TENANT_A);
    assert.equal(valid.value.referenceId, ORD_1);
    assert.equal(valid.value.referenceLineId, 'line-01');
  }

  // Exact identifier case preservation (no normalization/coercion)
  const mixedCase = validateReservationIdentity({
    ...makeValidIdentity(),
    id: 'Res-AbC_01',
    referenceId: 'ORD-Case-99',
  });
  assert.equal(mixedCase.valid, true);
  if (mixedCase.valid) {
    assert.equal(mixedCase.value.id, 'Res-AbC_01');
    assert.equal(mixedCase.value.referenceId, 'ORD-Case-99');
  }

  // Reject whitespace padding, empty strings, control chars, numeric coercion
  for (const badId of ['', ' res-001', 'res-001 ', 'res\n001', 12345, null, undefined]) {
    const res = validateReservationIdentity({ ...makeValidIdentity(), id: badId });
    assert.equal(res.valid, false);
    if (!res.valid) {
      assert.equal(res.code, ReservationErrorCode.ValidationError);
    }
  }

  // Reject invalid referenceType
  const badRefType = validateReservationIdentity({
    ...makeValidIdentity(),
    referenceType: 'invented_type',
  });
  assert.equal(badRefType.valid, false);

  // Reject unknown/authoritative fields
  const extraField = validateReservationIdentity({
    ...makeValidIdentity(),
    availableQty: '9999',
  });
  assert.equal(extraField.valid, false);
  if (!extraField.valid) {
    assert.equal(extraField.code, ReservationErrorCode.UnknownField);
  }
});

test('P3.5.2 allocations: ownership mismatches, duplicates/conflicts, and quantity/status invariants', () => {
  const parentRes = validateReservationIdentity(makeValidIdentity());
  assert.equal(parentRes.valid, true);
  if (!parentRes.valid) return;
  const parent = parentRes.value;

  const ok = validateReservationAllocations(parent, [
    makeValidAllocation(),
    makeValidAllocation({
      identity: { id: 'alloc-002', batchId: BAT_2 },
      allocatedQty: '3000',
    }),
  ]);
  assert.equal(ok.valid, true);

  // Tenant mismatch
  const badTenant = validateReservationAllocations(parent, [
    makeValidAllocation({ identity: { tenantId: TENANT_B } }),
  ]);
  assert.equal(badTenant.valid, false);
  if (!badTenant.valid) assert.equal(badTenant.code, ReservationErrorCode.TenantMismatch);

  // Product mismatch
  const badProd = validateReservationAllocations(parent, [
    makeValidAllocation({ identity: { productId: PROD_2 } }),
  ]);
  assert.equal(badProd.valid, false);
  if (!badProd.valid) assert.equal(badProd.code, ReservationErrorCode.ProductMismatch);

  // Base unit mismatch
  const badUnit = validateReservationAllocations(parent, [
    makeValidAllocation({ identity: { baseUnitId: UNIT_KG } }),
  ]);
  assert.equal(badUnit.valid, false);
  if (!badUnit.valid) assert.equal(badUnit.code, ReservationErrorCode.BaseUnitMismatch);

  // Parent reservationId mismatch
  const badResId = validateReservationAllocations(parent, [
    makeValidAllocation({ identity: { reservationId: 'res-other' } }),
  ]);
  assert.equal(badResId.valid, false);
  if (!badResId.valid) assert.equal(badResId.code, ReservationErrorCode.ReservationMismatch);

  // Duplicate allocation ID
  const dupAllocId = validateReservationAllocations(parent, [
    makeValidAllocation(),
    makeValidAllocation({ identity: { id: 'alloc-001', batchId: BAT_2 } }),
  ]);
  assert.equal(dupAllocId.valid, false);
  if (!dupAllocId.valid) assert.equal(dupAllocId.code, ReservationErrorCode.DuplicateAllocation);

  // Conflicting duplicate batchId within same reservation
  const dupBatch = validateReservationAllocations(parent, [
    makeValidAllocation(),
    makeValidAllocation({ identity: { id: 'alloc-002', batchId: BAT_1 } }),
  ]);
  assert.equal(dupBatch.valid, false);
  if (!dupBatch.valid) assert.equal(dupBatch.code, ReservationErrorCode.ConflictingAllocation);

  // consumedQty + releasedQty > allocatedQty
  const overConsumed = validateReservationAllocations(parent, [
    makeValidAllocation({ allocatedQty: '5000', consumedQty: '3000', releasedQty: '2001' }),
  ]);
  assert.equal(overConsumed.valid, false);
  if (!overConsumed.valid) assert.equal(overConsumed.code, ReservationErrorCode.QuantityMismatch);

  // Closed with remaining > 0 / Active with remaining == 0
  const badClosed = validateReservationAllocations(parent, [
    makeValidAllocation({
      allocatedQty: '5000',
      consumedQty: '1000',
      releasedQty: '0',
      status: ReservationAllocationStatus.Closed,
    }),
  ]);
  assert.equal(badClosed.valid, false);
  if (!badClosed.valid) assert.equal(badClosed.code, ReservationErrorCode.QuantityMismatch);

  const badActive = validateReservationAllocations(parent, [
    makeValidAllocation({
      allocatedQty: '5000',
      consumedQty: '5000',
      releasedQty: '0',
      status: ReservationAllocationStatus.Active,
    }),
  ]);
  assert.equal(badActive.valid, false);
  if (!badActive.valid) assert.equal(badActive.code, ReservationErrorCode.QuantityMismatch);

  // Reject client-controlled balance/sequence fields on allocation
  const injectedBal = validateReservationAllocations(parent, [
    makeValidAllocation({ availableQty: '10000', lastProcessedSequence: '7' }),
  ]);
  assert.equal(injectedBal.valid, false);
  if (!injectedBal.valid) assert.equal(injectedBal.code, ReservationErrorCode.UnknownField);
});

test('P3.5.2 quantity & serialization: exact BigInt precision beyond MAX_SAFE_INTEGER, zero floats', () => {
  assert.equal(QUANTITY_SCALE, 1000);

  // Above Number.MAX_SAFE_INTEGER (9007199254740991) round-trips verbatim
  const huge = '9007199254740999123';
  const parsedHuge = validateReservationQuantity(huge, { allowZero: false });
  assert.equal(parsedHuge.valid, true);
  if (parsedHuge.valid) {
    assert.equal(typeof parsedHuge.value, 'bigint');
    assert.equal(serializeReservationQuantity(parsedHuge.value), huge);
  }

  // Max signed 64-bit BIGINT succeeds; +1 overflows
  const maxStr = MAX_INVENTORY_SCALED_QUANTITY.toString();
  assert.equal(validateReservationQuantity(maxStr).valid, true);
  const overflow = validateReservationQuantity((MAX_INVENTORY_SCALED_QUANTITY + 1n).toString());
  assert.equal(overflow.valid, false);
  if (!overflow.valid) assert.equal(overflow.code, ReservationErrorCode.QuantityOverflow);

  // Zero allowed only when allowZero: true
  assert.equal(validateReservationQuantity('0', { allowZero: false }).valid, false);
  assert.equal(validateReservationQuantity('0', { allowZero: true }).valid, true);

  // Reject negative, float, decimal, whitespace, scientific notation, leading '+', JS numbers
  for (const bad of ['-100', '1.5', '1000.0', ' 100', '100 ', '+100', '1e3', 1000, 1.5, NaN, null]) {
    const res = validateReservationQuantity(bad, { allowZero: true });
    assert.equal(res.valid, false);
    if (!res.valid) assert.equal(res.code, ReservationErrorCode.QuantityInvalid);
  }
});

test('P3.5.2 lifecycle transitions: documented rules, terminal-state protection, and policy gating', () => {
  // Structural legality without policy enforcement allows all documented rules.
  for (const rule of ALLOWED_RESERVATION_TRANSITIONS) {
    const structural = validateReservationTransition(rule.from, rule.to, {
      enforcePolicyGates: false,
    });
    assert.equal(structural.valid, true);

    // Under locked Smart-Work V1 policies, only transitions to Expired (P4 = TTL_OFF) stay blocked.
    const gated = validateReservationTransition(rule.from, rule.to);
    if (rule.to === ReservationStatus.Expired) {
      assert.equal(gated.valid, false);
      if (!gated.valid) {
        assert.equal(gated.code, ReservationErrorCode.OperationBlocked);
      }
    } else {
      assert.equal(gated.valid, true);
    }

    // Clarification 1: PartiallyConsumed (dispatching part of an already-reserved hold)
    // is governed by P9 consumption_trigger_event, NOT conflated with P2 partial creation.
    if (rule.to === ReservationStatus.PartiallyConsumed) {
      assert.deepEqual(rule.requiredPolicies, ['consumption_trigger_event']);
    }
  }

  // Terminal states reject all outgoing transitions even when policy enforcement is disabled
  for (const terminal of TERMINAL_RESERVATION_STATUSES) {
    for (const target of Object.values(ReservationStatus)) {
      const res = validateReservationTransition(terminal, target, { enforcePolicyGates: false });
      assert.equal(res.valid, false);
      if (!res.valid) {
        assert.equal(res.code, ReservationErrorCode.TerminalState);
      }
    }
  }

  // Undefined transition active -> active rejected
  const selfActive = validateReservationTransition(
    ReservationStatus.Active,
    ReservationStatus.Active,
    { enforcePolicyGates: false },
  );
  assert.equal(selfActive.valid, false);
  if (!selfActive.valid) {
    assert.equal(selfActive.code, ReservationErrorCode.InvalidTransition);
  }

  // Invalid/unknown statuses
  const badStatus = validateReservationTransition('pending_magic', ReservationStatus.Consumed);
  assert.equal(badStatus.valid, false);
  if (!badStatus.valid) assert.equal(badStatus.code, ReservationErrorCode.InvalidStatus);
});

test('P3.5.2 operations & forbidden client fields: create, retrieve, release, consume', () => {
  const createOk = validateReservationOperationInput({
    kind: 'create',
    productId: PROD_1,
    baseUnitId: UNIT_EA,
    referenceType: InventoryReferenceType.Order,
    referenceId: ORD_1,
    requestedQty: '5000',
    batchAllocations: [
      { batchId: BAT_1, quantity: '2000' },
      { batchId: BAT_2, quantity: '3000' },
    ],
  });
  assert.equal(createOk.valid, true);

  // Sum mismatch in batchAllocations rejected
  const sumMismatch = validateReservationOperationInput({
    kind: 'create',
    productId: PROD_1,
    baseUnitId: UNIT_EA,
    referenceType: InventoryReferenceType.Order,
    referenceId: ORD_1,
    requestedQty: '5000',
    batchAllocations: [{ batchId: BAT_1, quantity: '4000' }],
  });
  assert.equal(sumMismatch.valid, false);
  if (!sumMismatch.valid) assert.equal(sumMismatch.code, ReservationErrorCode.QuantityMismatch);

  // Client cannot forge tenantId, balances, sequence, authorization, or policy bypass
  for (const forbidden of [
    { tenantId: TENANT_B },
    { availableQty: '10000' },
    { onHandQty: '10000' },
    { sequence: '1' },
    { isAuthorized: true },
    { approvedPolicies: [...RESERVATION_POLICY_IDS] },
  ]) {
    const res = validateReservationOperationInput({
      kind: 'create',
      productId: PROD_1,
      baseUnitId: UNIT_EA,
      referenceType: InventoryReferenceType.Order,
      referenceId: ORD_1,
      requestedQty: '1000',
      ...forbidden,
    });
    assert.equal(res.valid, false);
    if (!res.valid) assert.equal(res.code, ReservationErrorCode.UnknownField);
  }

  // Valid retrieve, release, consume shapes
  assert.equal(
    validateReservationOperationInput({ kind: 'retrieve', reservationId: RES_1 }).valid,
    true,
  );
  assert.equal(
    validateReservationOperationInput({
      kind: 'release',
      reservationId: RES_1,
      expectedVersion: 1,
      reason: 'Customer cancelled order',
    }).valid,
    true,
  );
  assert.equal(
    validateReservationOperationInput({
      kind: 'consume',
      reservationId: RES_1,
      expectedVersion: 2,
      consumeQty: '5000',
    }).valid,
    true,
  );

  // Release without reason fails closed
  const missingReason = validateReservationOperationInput({
    kind: 'release',
    reservationId: RES_1,
    expectedVersion: 1,
    reason: '   ',
  });
  assert.equal(missingReason.valid, false);

  // Unsupported kind fails closed
  const unsupported = validateReservationOperationInput({ kind: 'force_override' });
  assert.equal(unsupported.valid, false);
  if (!unsupported.valid) assert.equal(unsupported.code, ReservationErrorCode.OperationBlocked);
});

test('P3.5.2 Smart-Work V1 locked policies: exact values, strict config validator, and disabled TTL/override gates', () => {
  assert.equal(RESERVATION_POLICY_IDS.length, 9);
  assert.deepEqual(ALLOWED_MIN_SHELF_LIFE_DAYS, [15, 30, 60]);

  const expectedValues: Record<string, { value: string | boolean; enabled: boolean }> = {
    order_status_trigger: { value: 'CONFIRMED_ONLY', enabled: true },
    partial_reservation_permission: { value: false, enabled: true },
    insufficient_stock_behavior: { value: 'REJECT', enabled: true },
    automatic_expiry_ttl: { value: 'TTL_OFF', enabled: false },
    cancellation_release_behavior: { value: 'IMMEDIATE_RELEASE', enabled: true },
    order_modification_reallocation: { value: 'FULL_RELEASE_RE_FEFO', enabled: true },
    expiry_eligibility_policy: {
      value: 'AFTER_BUSINESS_DATE:30_DAYS_MIN_SHELF_LIFE',
      enabled: true,
    },
    manager_override_authorization: { value: 'OVERRIDE_OFF', enabled: false },
    consumption_trigger_event: { value: 'DISPATCH', enabled: true },
  };

  for (const id of RESERVATION_POLICY_IDS) {
    assert.equal(RESERVATION_POLICY_REGISTER[id].status, 'approved');
    assert.equal(RESERVATION_POLICY_REGISTER[id].approvedValue, expectedValues[id].value);
    assert.equal(RESERVATION_POLICY_REGISTER[id].ownerApprovalRequired, false);
    assert.equal(RESERVATION_POLICY_REGISTER[id].featureEnabled, expectedValues[id].enabled);
  }

  // Independent read & approved active operations pass register-controlled gate checks.
  for (const op of ['retrieve', 'create', 'release', 'consume', 'modify'] as const) {
    const gate = evaluateReservationPolicyGate(op);
    assert.equal(gate.valid, true);
    if (gate.valid) {
      assert.equal(gate.value.blocked, false);
    }
  }
  assert.deepEqual(OPERATION_REQUIRED_POLICIES.retrieve, []);

  // Disabled policies (P4 = TTL_OFF, P8 = OVERRIDE_OFF) fail closed with OperationBlocked.
  for (const op of ['auto_expire', 'override'] as const) {
    const gate = evaluateReservationPolicyGate(op);
    assert.equal(gate.valid, false);
    if (!gate.valid) {
      assert.equal(gate.code, ReservationErrorCode.OperationBlocked);
      assert.equal(gate.details?.operation, op);
    }
  }

  // Config defaults match Smart-Work V1 verbatim.
  const defRes = validateReservationPolicyConfig({});
  assert.equal(defRes.valid, true);
  if (defRes.valid) {
    assert.deepEqual(defRes.value, DEFAULT_SMART_WORK_V1_POLICY_CONFIG);
    assert.equal(defRes.value.orderStatusTrigger, 'CONFIRMED_ONLY');
    assert.equal(defRes.value.partialReservationAllowed, false);
    assert.equal(defRes.value.insufficientStockBehavior, 'REJECT');
    assert.equal(defRes.value.automaticExpiryTtl, 'TTL_OFF');
    assert.equal(defRes.value.cancellationReleaseBehavior, 'IMMEDIATE_RELEASE');
    assert.equal(defRes.value.orderModificationReallocation, 'FULL_RELEASE_RE_FEFO');
    assert.equal(defRes.value.expiryBoundaryPolicy, ExpiryBoundaryPolicy.After);
    assert.equal(defRes.value.minShelfLifeDays, 30);
    assert.equal(defRes.value.managerOverrideAuthorization, 'OVERRIDE_OFF');
    assert.equal(defRes.value.consumptionTriggerEvent, 'DISPATCH');
  }

  // Allowed configurable values succeed (partialReservationAllowed boolean + minShelfLifeDays 15/30/60).
  for (const days of [15, 30, 60] as const) {
    const okCfg = validateReservationPolicyConfig({
      partialReservationAllowed: true,
      minShelfLifeDays: days,
    });
    assert.equal(okCfg.valid, true);
    if (okCfg.valid) {
      assert.equal(okCfg.value.partialReservationAllowed, true);
      assert.equal(okCfg.value.minShelfLifeDays, days);
    }
  }

  // Reject invalid minShelfLifeDays (non-allowlisted, floats, strings, zero, negative, null).
  for (const badDays of [0, 7, 45, 90, -30, 30.5, '30', null, NaN]) {
    const bad = validateReservationPolicyConfig({ minShelfLifeDays: badDays });
    assert.equal(bad.valid, false);
    if (!bad.valid) assert.equal(bad.code, ReservationErrorCode.ValidationError);
  }

  // Reject non-boolean partialReservationAllowed.
  for (const badPartial of ['false', 0, 1, null]) {
    const bad = validateReservationPolicyConfig({ partialReservationAllowed: badPartial });
    assert.equal(bad.valid, false);
    if (!bad.valid) assert.equal(bad.code, ReservationErrorCode.ValidationError);
  }

  // Reject non-plain objects and ANY attempt to override locked P1/P3/P4/P5/P6/P7-boundary/P8/P9 keys.
  assert.equal(validateReservationPolicyConfig(null).valid, false);
  for (const overrideAttempt of [
    { orderStatusTrigger: 'DRAFT' },
    { insufficientStockBehavior: 'BACKORDER' },
    { automaticExpiryTtl: 'TTL_ON' },
    { cancellationReleaseBehavior: 'MANUAL_HOLD' },
    { orderModificationReallocation: 'DELTA' },
    { expiryBoundaryPolicy: ExpiryBoundaryPolicy.OnOrAfter },
    { managerOverrideAuthorization: 'OVERRIDE_ON' },
    { consumptionTriggerEvent: 'INVOICE' },
    { unknownFlag: true },
  ]) {
    const rejected = validateReservationPolicyConfig(overrideAttempt);
    assert.equal(rejected.valid, false);
    if (!rejected.valid) assert.equal(rejected.code, ReservationErrorCode.UnknownField);
  }
});

test('P3.5.2 idempotency metadata, P3.4 completeness gate, permissions & determinism/immutability', () => {
  // Permissions & event constants present (no execution implied)
  assert.ok(RESERVATION_PERMISSIONS.READ.includes('reservation_read'));
  assert.ok(RESERVATION_PERMISSIONS.CREATE.includes('reservation_create'));
  assert.equal(RESERVATION_EVENT_TYPES.CREATED, 'core.distribution.inventory.reservation_created');

  // Idempotency key tuple avoids colon collisions & classifies new/replay/conflict
  const k1 = buildReservationIdempotencyKey('a:b', 'create', 'c');
  const k2 = buildReservationIdempotencyKey('a', 'create', 'b:c');
  assert.notEqual(k1, k2);

  const metaA = {
    tenantId: TENANT_A,
    operation: 'create' as const,
    idempotencyKey: 'idem-001',
    requestHash: SHA_A,
  };
  const validMeta = validateReservationIdempotencyMeta(metaA);
  assert.equal(validMeta.valid, true);
  assert.equal(evaluateReservationIdempotency(undefined, metaA), 'new');
  assert.equal(evaluateReservationIdempotency(metaA, metaA), 'replay');
  assert.equal(
    evaluateReservationIdempotency(metaA, { ...metaA, requestHash: SHA_B }),
    'conflict',
  );
  assert.equal(
    validateReservationIdempotencyMeta({ ...metaA, requestHash: 'not-sha256' }).valid,
    false,
  );

  // P3.4 projection completeness gate fails closed for unverified/incomplete
  assert.equal(
    validateProjectionCompletenessForReservation(UNVERIFIED_BATCH_PROJECTION_COMPLETENESS).valid,
    false,
  );
  assert.equal(
    validateProjectionCompletenessForReservation({
      status: 'incomplete_missing_projection',
      isComplete: false,
      unprojectedCommittedBatches: [
        { batchId: BAT_1, batchNumber: 'LOT-1', committedLegCount: 1, latestCommittedSequence: '1' },
      ],
      missingProjectionCount: 1,
      orphanedLedgerBatchIds: [],
    }).valid,
    false,
  );
  assert.equal(
    validateProjectionCompletenessForReservation({
      status: 'complete',
      isComplete: true,
      unprojectedCommittedBatches: [],
      missingProjectionCount: 0,
      orphanedLedgerBatchIds: [],
    }).valid,
    true,
  );

  // Determinism & input immutability
  const input = makeValidIdentity();
  const snapshotBefore = JSON.stringify(input);
  const run1 = validateReservationIdentity(input);
  const run2 = validateReservationIdentity(input);
  assert.deepEqual(run1, run2);
  assert.equal(JSON.stringify(input), snapshotBefore);
});
