/**
 * P7.03 — Adversarial Test Suite for Warehouse Location Contracts & Validators.
 *
 * Pure deterministic tests covering flat locations, optional grouping,
 * cross-tenant/warehouse isolation, code normalization & uniqueness, status
 * transitions, quarantine/dispatch/group semantics, storage compatibility,
 * capacity bounds vs. unknown, hostile/polluted/circular inputs, DAG reuse,
 * deep-freeze immutability, and static purity hygiene.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import { AiAuthorityLevel, DomainId } from '../src/shared/constants.ts';
import type { ActorId, TenantId } from '../src/shared/security.ts';
import type { WarehouseId } from '../src/shared/warehouse.ts';
import {
  WAREHOUSE_LOCATION_CONTRACT_VERSION,
  WAREHOUSE_LOCATION_NON_CLAIMS,
  WarehouseLocationErrorCode,
  WarehouseLocationStatus,
  WarehouseLocationStorageClass,
  WarehouseLocationType,
  asWarehouseLocationId,
  classifyLocationCapacitySemantics,
  isLocationEligibleForDirectPlacement,
  isLocationEligibleForSaleableStorage,
  type WarehouseLocationCapacity,
  type WarehouseLocationRecord,
} from '../src/shared/warehouseLocationContracts.ts';
import {
  evaluateLocationPlacementEligibility,
  normalizeLocationCodeStrict,
  validateCreateWarehouseLocationDto,
  validateLocationStatusTransition,
  validateWarehouseLocationCapacity,
  validateWarehouseLocationCollection,
  validateWarehouseLocationRecord,
} from '../src/shared/warehouseLocationValidators.ts';

const TENANT_A = 'tenant-alpha' as TenantId;
const TENANT_B = 'tenant-beta' as TenantId;
const WH_1 = 'wh-main' as WarehouseId;
const WH_2 = 'wh-secondary' as WarehouseId;
const ACTOR_1 = 'user-wh-mgr-1' as ActorId;
const TS_1 = '2026-06-15T10:00:00Z';

function makeLocation(overrides: {
  locationId?: string;
  tenantId?: TenantId;
  warehouseId?: WarehouseId;
  code?: string;
  name?: string;
  type?: WarehouseLocationType;
  storageClass?: WarehouseLocationStorageClass;
  parentLocationId?: string | null;
  groupLabel?: string | null;
  status?: WarehouseLocationStatus;
  statusReason?: string | null;
  version?: number;
  capacity?: WarehouseLocationCapacity;
} = {}): WarehouseLocationRecord {
  return {
    contractVersion: WAREHOUSE_LOCATION_CONTRACT_VERSION,
    ...WAREHOUSE_LOCATION_NON_CLAIMS,
    identity: {
      locationId: asWarehouseLocationId(overrides.locationId ?? 'loc-a1'),
      tenantId: overrides.tenantId ?? TENANT_A,
      warehouseId: overrides.warehouseId ?? WH_1,
      code: overrides.code ?? 'A1',
      name: overrides.name ?? 'Main Shelf A1',
      type: overrides.type ?? WarehouseLocationType.Storage,
      storageClass: overrides.storageClass ?? WarehouseLocationStorageClass.DryFood,
      parentLocationId:
        overrides.parentLocationId === undefined
          ? null
          : overrides.parentLocationId === null
            ? null
            : asWarehouseLocationId(overrides.parentLocationId),
      groupLabel: overrides.groupLabel ?? null,
    },
    lifecycle: {
      status: overrides.status ?? WarehouseLocationStatus.Active,
      statusReason: overrides.statusReason ?? null,
      version: overrides.version ?? 1,
      updatedAtIso: TS_1,
      updatedBy: ACTOR_1,
    },
    capacity: overrides.capacity ?? {
      maxUnitsScaled: null,
      maxWeightGrams: null,
      maxCartons: null,
    },
    createdAtIso: TS_1,
    createdBy: ACTOR_1,
  };
}

test('P7.03-01: Valid flat locations work with zero parent/zone hierarchy and preserve non-claims', () => {
  const receiving = makeLocation({ locationId: 'loc-rcv', code: 'RCV-1', name: 'Receiving Bay', type: WarehouseLocationType.Receiving });
  const storage = makeLocation({ locationId: 'loc-st1', code: 'A1', name: 'Shelf A1', type: WarehouseLocationType.Storage });
  const picking = makeLocation({ locationId: 'loc-pk1', code: 'PICK-1', name: 'Fast Pick', type: WarehouseLocationType.Picking });
  const dispatch = makeLocation({ locationId: 'loc-dsp', code: 'DSP-1', name: 'Dispatch Gate', type: WarehouseLocationType.Dispatch });
  const quarantine = makeLocation({ locationId: 'loc-qtn', code: 'QTN-1', name: 'Damaged Hold', type: WarehouseLocationType.Quarantine });

  const col = validateWarehouseLocationCollection(
    [dispatch, quarantine, receiving, picking, storage],
    { expectedTenantId: TENANT_A, expectedWarehouseId: WH_1 },
  );
  assert.equal(col.valid, true);
  assert.equal(col.value?.length, 5);
  // Deterministic sorted order by normalized code
  assert.deepEqual(
    col.value?.map((l) => l.identity.code),
    ['A1', 'DSP-1', 'PICK-1', 'QTN-1', 'RCV-1'],
  );
  assert.equal(col.value?.[0].ownsStockQuantities, false);
  assert.equal(col.value?.[0].isInventoryLedger, false);
  assert.equal(col.value?.[0].impliesStockExistsAtLocation, false);
  assert.equal(col.value?.[0].enablesWarehousePosting, false);
  assert.equal(col.value?.[0].aiAuthorityLevel, AiAuthorityLevel.None);
  assert.equal(col.value?.[0].domainId, DomainId.CoreDistribution);
});

test('P7.03-02: Optional grouping/nesting works and enforces group-only parent & depth limit', () => {
  const zone = makeLocation({ locationId: 'loc-zone', code: 'Z-COOL', name: 'Cool Zone', type: WarehouseLocationType.Group, storageClass: WarehouseLocationStorageClass.Chilled });
  const aisle = makeLocation({ locationId: 'loc-aisle', code: 'AISLE-1', name: 'Aisle 1', type: WarehouseLocationType.Group, parentLocationId: 'loc-zone', storageClass: WarehouseLocationStorageClass.Chilled });
  const bin = makeLocation({ locationId: 'loc-bin', code: 'C1-B1', name: 'Cold Bin 1', type: WarehouseLocationType.Storage, parentLocationId: 'loc-aisle', storageClass: WarehouseLocationStorageClass.Chilled });

  const ok = validateWarehouseLocationCollection([zone, aisle, bin], { expectedTenantId: TENANT_A, expectedWarehouseId: WH_1 });
  assert.equal(ok.valid, true);
  assert.equal(isLocationEligibleForDirectPlacement(zone), false);
  assert.equal(isLocationEligibleForSaleableStorage(zone), false);
  assert.equal(isLocationEligibleForDirectPlacement(bin), true);

  // Non-group parent rejected
  const badParent = makeLocation({ locationId: 'loc-sub', code: 'SUB-1', parentLocationId: 'loc-bin' });
  const badParentRes = validateWarehouseLocationCollection([zone, aisle, bin, badParent]);
  assert.equal(badParentRes.valid, false);
  assert.ok(badParentRes.findings.some((f) => f.code === WarehouseLocationErrorCode.ParentInvalid));

  // Missing parent rejected
  const orphan = makeLocation({ locationId: 'loc-orphan', code: 'ORP-1', parentLocationId: 'loc-missing' });
  const orphanRes = validateWarehouseLocationCollection([orphan]);
  assert.equal(orphanRes.valid, false);
  assert.ok(orphanRes.findings.some((f) => f.code === WarehouseLocationErrorCode.ParentNotFound));

  // Depth limit (>4) rejected
  const g1 = makeLocation({ locationId: 'g1', code: 'G1', type: WarehouseLocationType.Group });
  const g2 = makeLocation({ locationId: 'g2', code: 'G2', type: WarehouseLocationType.Group, parentLocationId: 'g1' });
  const g3 = makeLocation({ locationId: 'g3', code: 'G3', type: WarehouseLocationType.Group, parentLocationId: 'g2' });
  const g4 = makeLocation({ locationId: 'g4', code: 'G4', type: WarehouseLocationType.Group, parentLocationId: 'g3' });
  const g5 = makeLocation({ locationId: 'g5', code: 'G5', type: WarehouseLocationType.Group, parentLocationId: 'g4' });
  const leaf = makeLocation({ locationId: 'leaf', code: 'LEAF', parentLocationId: 'g5' });
  const deepRes = validateWarehouseLocationCollection([g1, g2, g3, g4, g5, leaf]);
  assert.equal(deepRes.valid, false);
  assert.ok(deepRes.findings.some((f) => f.code === WarehouseLocationErrorCode.MaxDepthExceeded));
});

test('P7.03-03: Detects self-parent and indirect parent cycles across group chains', () => {
  const selfRef = makeLocation({ locationId: 'loc-self', code: 'SELF', type: WarehouseLocationType.Group, parentLocationId: 'loc-self' });
  assert.equal(validateWarehouseLocationRecord(selfRef).valid, false);
  assert.ok(
    validateWarehouseLocationRecord(selfRef).findings.some((f) => f.code === WarehouseLocationErrorCode.ParentCycle),
  );

  const a = makeLocation({ locationId: 'ga', code: 'GA', type: WarehouseLocationType.Group, parentLocationId: 'gc' });
  const b = makeLocation({ locationId: 'gb', code: 'GB', type: WarehouseLocationType.Group, parentLocationId: 'ga' });
  const c = makeLocation({ locationId: 'gc', code: 'GC', type: WarehouseLocationType.Group, parentLocationId: 'gb' });
  const cycleRes = validateWarehouseLocationCollection([a, b, c]);
  assert.equal(cycleRes.valid, false);
  assert.ok(cycleRes.findings.some((f) => f.code === WarehouseLocationErrorCode.ParentCycle));
});

test('P7.03-04: Enforces tenant and warehouse isolation including parent references', () => {
  const wrongTenant = makeLocation({ locationId: 'loc-b', tenantId: TENANT_B, code: 'A1' });
  const wtRes = validateWarehouseLocationRecord(wrongTenant, { expectedTenantId: TENANT_A, expectedWarehouseId: WH_1 });
  assert.equal(wtRes.valid, false);
  assert.ok(wtRes.findings.some((f) => f.code === WarehouseLocationErrorCode.TenantMismatch));

  const wrongWh = makeLocation({ locationId: 'loc-w2', warehouseId: WH_2, code: 'A1' });
  const wwRes = validateWarehouseLocationRecord(wrongWh, { expectedTenantId: TENANT_A, expectedWarehouseId: WH_1 });
  assert.equal(wwRes.valid, false);
  assert.ok(wwRes.findings.some((f) => f.code === WarehouseLocationErrorCode.WarehouseMismatch));

  const gOtherTenant = makeLocation({ locationId: 'g-t2', tenantId: TENANT_B, warehouseId: WH_1, code: 'GT2', type: WarehouseLocationType.Group });
  const childT1 = makeLocation({ locationId: 'c-t1', tenantId: TENANT_A, warehouseId: WH_1, code: 'CT1', parentLocationId: 'g-t2' });
  const crossTenantParent = validateWarehouseLocationCollection([gOtherTenant, childT1]);
  assert.equal(crossTenantParent.valid, false);
  assert.ok(crossTenantParent.findings.some((f) => f.code === WarehouseLocationErrorCode.TenantMismatch));

  const gOtherWh = makeLocation({ locationId: 'g-w2', tenantId: TENANT_A, warehouseId: WH_2, code: 'GW2', type: WarehouseLocationType.Group });
  const childW1 = makeLocation({ locationId: 'c-w1', tenantId: TENANT_A, warehouseId: WH_1, code: 'CW1', parentLocationId: 'g-w2' });
  const crossWhParent = validateWarehouseLocationCollection([gOtherWh, childW1]);
  assert.equal(crossWhParent.valid, false);
  assert.ok(crossWhParent.findings.some((f) => f.code === WarehouseLocationErrorCode.WarehouseMismatch));
});

test('P7.03-05: Deterministic code normalization and duplicate ID/code rejection', () => {
  assert.equal(normalizeLocationCodeStrict('  a1-r2  ').value, 'A1-R2');
  assert.equal(normalizeLocationCodeStrict('A1-').valid, false);
  assert.equal(normalizeLocationCodeStrict('A 1').valid, false);
  assert.equal(normalizeLocationCodeStrict('A1\n').valid, false);
  assert.equal(normalizeLocationCodeStrict('').valid, false);
  assert.equal(normalizeLocationCodeStrict('A'.repeat(33)).valid, false);

  // Same code in different warehouses is allowed
  const w1 = makeLocation({ locationId: 'id-1', warehouseId: WH_1, code: 'A1' });
  const w2 = makeLocation({ locationId: 'id-2', warehouseId: WH_2, code: 'A1' });
  assert.equal(validateWarehouseLocationCollection([w1, w2]).valid, true);

  // Duplicate code in same warehouse rejected
  const dupCode = makeLocation({ locationId: 'id-3', warehouseId: WH_1, code: 'A1' });
  const dupCodeRes = validateWarehouseLocationCollection([w1, dupCode]);
  assert.equal(dupCodeRes.valid, false);
  assert.ok(dupCodeRes.findings.some((f) => f.code === WarehouseLocationErrorCode.DuplicateCode));

  // Duplicate ID rejected
  const dupId = makeLocation({ locationId: 'id-1', warehouseId: WH_2, code: 'B2' });
  const dupIdRes = validateWarehouseLocationCollection([w1, dupId]);
  assert.equal(dupIdRes.valid, false);
  assert.ok(dupIdRes.findings.some((f) => f.code === WarehouseLocationErrorCode.DuplicateId));

  // Stored unnormalized code rejected
  const unnorm = makeLocation({ code: 'a1' });
  assert.equal(validateWarehouseLocationRecord(unnorm).valid, false);
});

test('P7.03-06: Lifecycle transitions require reason and reject illegal/self transitions', () => {
  assert.equal(
    validateLocationStatusTransition(WarehouseLocationStatus.Active, WarehouseLocationStatus.Blocked, 'Water leak repair').valid,
    true,
  );
  assert.equal(
    validateLocationStatusTransition(WarehouseLocationStatus.Blocked, WarehouseLocationStatus.Active, 'Repair verified').valid,
    true,
  );
  assert.equal(
    validateLocationStatusTransition(WarehouseLocationStatus.Active, WarehouseLocationStatus.Inactive, 'Shelf removed').valid,
    true,
  );
  assert.equal(
    validateLocationStatusTransition(WarehouseLocationStatus.Inactive, WarehouseLocationStatus.Active, 'Shelf reinstalled').valid,
    true,
  );
  // Missing reason rejected
  assert.equal(
    validateLocationStatusTransition(WarehouseLocationStatus.Active, WarehouseLocationStatus.Blocked, '').valid,
    false,
  );
  // Self transition rejected
  assert.equal(
    validateLocationStatusTransition(WarehouseLocationStatus.Active, WarehouseLocationStatus.Active, 'No-op').valid,
    false,
  );
  // Inactive -> Blocked rejected
  assert.equal(
    validateLocationStatusTransition(WarehouseLocationStatus.Inactive, WarehouseLocationStatus.Blocked, 'Invalid').valid,
    false,
  );
});

test('P7.03-07: Blocked, inactive, quarantine, dispatch, group, and storage-class semantics fail closed', () => {
  const blocked = makeLocation({ status: WarehouseLocationStatus.Blocked, statusReason: 'Maintenance' });
  const inactive = makeLocation({ status: WarehouseLocationStatus.Inactive, statusReason: 'Retired' });
  const quarantine = makeLocation({ type: WarehouseLocationType.Quarantine });
  const dispatch = makeLocation({ type: WarehouseLocationType.Dispatch });
  const group = makeLocation({ type: WarehouseLocationType.Group });
  const unspecified = makeLocation({ storageClass: WarehouseLocationStorageClass.Unspecified });
  const chilled = makeLocation({ storageClass: WarehouseLocationStorageClass.Chilled });

  for (const loc of [blocked, inactive, quarantine, dispatch, group]) {
    assert.equal(isLocationEligibleForSaleableStorage(loc), false);
  }
  assert.equal(
    evaluateLocationPlacementEligibility({ location: blocked, expectedTenantId: TENANT_A, expectedWarehouseId: WH_1, intent: 'storage_putaway' }).eligible,
    false,
  );
  assert.equal(
    evaluateLocationPlacementEligibility({ location: inactive, expectedTenantId: TENANT_A, expectedWarehouseId: WH_1, intent: 'picking' }).eligible,
    false,
  );
  assert.equal(
    evaluateLocationPlacementEligibility({ location: quarantine, expectedTenantId: TENANT_A, expectedWarehouseId: WH_1, intent: 'storage_putaway' }).eligible,
    false,
  );
  assert.equal(
    evaluateLocationPlacementEligibility({ location: quarantine, expectedTenantId: TENANT_A, expectedWarehouseId: WH_1, intent: 'quarantine' }).eligible,
    true,
  );
  assert.equal(
    evaluateLocationPlacementEligibility({ location: dispatch, expectedTenantId: TENANT_A, expectedWarehouseId: WH_1, intent: 'dispatch_staging' }).eligible,
    true,
  );
  assert.equal(
    evaluateLocationPlacementEligibility({ location: dispatch, expectedTenantId: TENANT_A, expectedWarehouseId: WH_1, intent: 'storage_putaway' }).eligible,
    false,
  );
  // Unspecified storage class NEVER assumed compatible with chilled requirement
  const unspecCheck = evaluateLocationPlacementEligibility({
    location: unspecified,
    expectedTenantId: TENANT_A,
    expectedWarehouseId: WH_1,
    intent: 'storage_putaway',
    requiredStorageClass: WarehouseLocationStorageClass.Chilled,
  });
  assert.equal(unspecCheck.eligible, false);
  assert.ok(unspecCheck.reasons.includes('STORAGE_CLASS_UNSPECIFIED_NOT_COMPATIBLE'));
  assert.equal(unspecCheck.impliesStockExistsAtLocation, false);

  const chilledOk = evaluateLocationPlacementEligibility({
    location: chilled,
    expectedTenantId: TENANT_A,
    expectedWarehouseId: WH_1,
    intent: 'storage_putaway',
    requiredStorageClass: WarehouseLocationStorageClass.Chilled,
  });
  assert.equal(chilledOk.eligible, true);
  assert.equal(chilledOk.capacitySemantics, 'unknown');
});

test('P7.03-08: Capacity bounds validate exact BigInt strings and treat missing capacity as unknown', () => {
  const unknown = validateWarehouseLocationCapacity({ maxUnitsScaled: null, maxWeightGrams: null, maxCartons: null });
  assert.equal(unknown.valid, true);
  assert.equal(classifyLocationCapacitySemantics(unknown.value!), 'unknown');

  const partial = validateWarehouseLocationCapacity({ maxUnitsScaled: '50000', maxWeightGrams: null, maxCartons: null });
  assert.equal(partial.valid, true);
  assert.equal(classifyLocationCapacitySemantics(partial.value!), 'partially_bounded');

  const bounded = validateWarehouseLocationCapacity({ maxUnitsScaled: '100000', maxWeightGrams: '500000', maxCartons: 200 });
  assert.equal(bounded.valid, true);
  assert.equal(classifyLocationCapacitySemantics(bounded.value!), 'bounded');

  // Reject floats, zero, negatives, overflow, extra fields
  assert.equal(validateWarehouseLocationCapacity({ maxUnitsScaled: '12.5', maxWeightGrams: null, maxCartons: null }).valid, false);
  assert.equal(validateWarehouseLocationCapacity({ maxUnitsScaled: '0', maxWeightGrams: null, maxCartons: null }).valid, false);
  assert.equal(validateWarehouseLocationCapacity({ maxUnitsScaled: '-5', maxWeightGrams: null, maxCartons: null }).valid, false);
  assert.equal(validateWarehouseLocationCapacity({ maxUnitsScaled: '9'.repeat(19), maxWeightGrams: null, maxCartons: null }).valid, false);
  assert.equal(validateWarehouseLocationCapacity({ maxUnitsScaled: null, maxWeightGrams: null, maxCartons: 1.5 }).valid, false);
  assert.equal(validateWarehouseLocationCapacity({ maxUnitsScaled: null, maxWeightGrams: null, maxCartons: null, unlimited: true }).valid, false);
});

test('P7.03-09: Rejects hostile objects, prototype pollution, accessors, cycles, forged non-claims & allows DAG', () => {
  // Nested __proto__
  const polluted = JSON.parse('{"warehouseId":"wh-main","code":"A1","name":"Shelf","type":"storage","__proto__":{"polluted":true}}');
  assert.equal(validateCreateWarehouseLocationDto(polluted).valid, false);

  // Getter accessor
  const withGetter: Record<string, unknown> = { warehouseId: WH_1, code: 'A1', name: 'Shelf', type: 'storage' };
  Object.defineProperty(withGetter, 'groupLabel', { get: () => 'Evil', enumerable: true });
  assert.equal(validateCreateWarehouseLocationDto(withGetter).valid, false);

  // Circular reference
  const circ: Record<string, unknown> = { warehouseId: WH_1, code: 'A1', name: 'Shelf', type: 'storage' };
  circ.capacity = circ;
  assert.equal(validateCreateWarehouseLocationDto(circ).valid, false);

  // Unknown field (including client-injected tenantId / stockQty on DTO)
  assert.equal(
    validateCreateWarehouseLocationDto({ warehouseId: WH_1, code: 'A1', name: 'Shelf', type: 'storage', tenantId: TENANT_A }).valid,
    false,
  );
  assert.equal(
    validateCreateWarehouseLocationDto({ warehouseId: WH_1, code: 'A1', name: 'Shelf', type: 'storage', stockQty: '1000' }).valid,
    false,
  );

  // Forged non-claims & AI actor rejected
  const forgedStock = { ...makeLocation(), ownsStockQuantities: true };
  assert.equal(validateWarehouseLocationRecord(forgedStock).valid, false);
  const forgedLedger = { ...makeLocation(), isInventoryLedger: true };
  assert.equal(validateWarehouseLocationRecord(forgedLedger).valid, false);
  const forgedAi = { ...makeLocation(), aiAuthorityLevel: AiAuthorityLevel.AdvisoryOnly };
  assert.equal(validateWarehouseLocationRecord(forgedAi).valid, false);

  // Shared acyclic DAG object reused cleanly (capacity shared across two valid records)
  const sharedCap: WarehouseLocationCapacity = { maxUnitsScaled: '10000', maxWeightGrams: null, maxCartons: 10 };
  const l1 = makeLocation({ locationId: 'dag-1', code: 'DAG-1', capacity: sharedCap });
  const l2 = makeLocation({ locationId: 'dag-2', code: 'DAG-2', capacity: sharedCap });
  const dagRes = validateWarehouseLocationCollection([l1, l2]);
  assert.equal(dagRes.valid, true);
  assert.equal(Object.isFrozen(dagRes.value), true);
  assert.equal(Object.isFrozen(dagRes.value?.[0].identity), true);
});

test('P7.03-10: Static purity & hygiene scan across P7.03 contract and validator modules', () => {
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
  for (const rel of ['src/shared/warehouseLocationContracts.ts', 'src/shared/warehouseLocationValidators.ts']) {
    const src = fs.readFileSync(path.resolve(rel), 'utf8');
    const codeLines = src
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => !l.startsWith('*') && !l.startsWith('//') && !l.startsWith('/*'));
    for (const line of codeLines) {
      for (const token of forbidden) {
        assert.equal(line.includes(token), false, `Forbidden token "${token}" found in ${rel}: ${line}`);
      }
    }
  }
});
