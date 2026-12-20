import assert from 'node:assert/strict';
import test from 'node:test';

import {
  ActorKind,
  asWarehouseId,
  WAREHOUSE_PERMISSIONS,
  WarehouseErrorCode,
  WarehouseLifecycleStatus,
  type AuthPrincipal,
  type TenantId,
} from '../src/shared/index.ts';
import { InMemoryWarehouseRepository } from '../server/modules/core-distribution/inventory/inMemoryWarehouseRepository.ts';
import { WarehouseRegistryService } from '../server/modules/core-distribution/inventory/warehouseRegistryService.ts';

const TENANT_A = 'tenant-alpha' as TenantId;
const TENANT_B = 'tenant-beta' as TenantId;
const WH_1 = asWarehouseId('wh-khi-01');
const WH_2 = asWarehouseId('wh-lhr-02');
const TS = '2026-12-20T06:45:00.000Z';

function makePrincipal(
  tenantId: TenantId,
  overrides: Partial<AuthPrincipal> = {},
): AuthPrincipal {
  return {
    actorId: 'user-admin',
    actorKind: ActorKind.HumanUser,
    tenantId,
    roleIds: ['warehouse_manager'],
    permissions: Object.values(WAREHOUSE_PERMISSIONS),
    ...overrides,
  };
}

function makeEnv() {
  const repo = new InMemoryWarehouseRepository();
  const service = new WarehouseRegistryService(repo);
  return { repo, service };
}

test('valid warehouse creation, tenant-scoped retrieval, and deterministic tenant-isolated listing', async () => {
  const { repo, service } = makeEnv();
  assert.equal(repo.isNonProductionAdapter, true);

  const ctxA = { principal: makePrincipal(TENANT_A), targetTenantId: TENANT_A };
  const ctxB = { principal: makePrincipal(TENANT_B), targetTenantId: TENANT_B };

  // Create WH_2 before WH_1 to verify deterministic sorting (identity.id ASC)
  const c2 = await service.createWarehouse(ctxA, {
    warehouseId: WH_2,
    dto: { code: 'LHR-02', nameEn: 'Lahore Depot', nameUr: null },
    initialStatus: WarehouseLifecycleStatus.Active,
    occurredAt: TS,
  });
  assert.equal(c2.ok, true);
  assert.equal(c2.status, 'created');
  assert.equal(c2.warehouse.identity.tenantId, TENANT_A);
  assert.equal(c2.warehouse.lifecycle.status, WarehouseLifecycleStatus.Active);
  assert.equal(c2.warehouse.lifecycle.version, 1);

  const c1 = await service.createWarehouse(ctxA, {
    warehouseId: WH_1,
    dto: { code: 'Khi-01', nameEn: 'Karachi Main', nameUr: 'کراچی مین' },
    initialStatus: WarehouseLifecycleStatus.Active,
    occurredAt: TS,
  });
  assert.equal(c1.ok, true);
  // Verbatim code preserved (no silent normalization)
  assert.equal(c1.warehouse.identity.code, 'Khi-01');

  // Same warehouse ID allowed in a separate tenant (strict tenant-scoped composite identity)
  const cB = await service.createWarehouse(ctxB, {
    warehouseId: WH_1,
    dto: { code: 'Khi-01', nameEn: 'Tenant B Karachi' },
    initialStatus: WarehouseLifecycleStatus.Active,
    occurredAt: TS,
  });
  assert.equal(cB.ok, true);

  // Scoped retrieval returns exact tenant record
  const getA = await service.getWarehouse(ctxA, WH_1);
  assert.equal(getA.ok, true);
  assert.equal(getA.warehouse.identity.nameEn, 'Karachi Main');

  const getB = await service.getWarehouse(ctxB, WH_1);
  assert.equal(getB.ok, true);
  assert.equal(getB.warehouse.identity.nameEn, 'Tenant B Karachi');

  // Deterministic listing strictly isolated per tenant
  const listA = await service.listWarehouses(ctxA);
  assert.equal(listA.ok, true);
  assert.deepEqual(
    listA.items.map((w) => w.identity.id),
    [WH_1, WH_2],
  );

  const listB = await service.listWarehouses(ctxB);
  assert.equal(listB.ok, true);
  assert.deepEqual(
    listB.items.map((w) => w.identity.id),
    [WH_1],
  );
});

test('cross-tenant lookup non-disclosure and server trust-boundary enforcement', async () => {
  const { service } = makeEnv();
  const ctxA = { principal: makePrincipal(TENANT_A), targetTenantId: TENANT_A };
  const ctxB = { principal: makePrincipal(TENANT_B), targetTenantId: TENANT_B };

  await service.createWarehouse(ctxA, {
    warehouseId: WH_1,
    dto: { code: 'WH-A1', nameEn: 'Tenant A Warehouse' },
    initialStatus: WarehouseLifecycleStatus.Active,
    occurredAt: TS,
  });

  // Valid TENANT_B principal cannot discover TENANT_A's warehouse
  const crossLookup = await service.getWarehouse(ctxB, WH_1);
  assert.equal(crossLookup.ok, false);
  assert.equal(crossLookup.status, 'not_found');
  assert.equal(crossLookup.code, 'WAREHOUSE_NOT_FOUND');

  // Cross-tenant principal targeting TENANT_A denied by evaluateGovernanceGuard
  const spoofedTenant = await service.getWarehouse(
    { principal: makePrincipal(TENANT_B), targetTenantId: TENANT_A },
    WH_1,
  );
  assert.equal(spoofedTenant.ok, false);
  assert.equal(spoofedTenant.status, 'unauthorized');
  assert.equal(spoofedTenant.code, 'AUTHORIZATION_DENIED');

  // Null principal denied
  const nullAuth = await service.listWarehouses({ principal: null, targetTenantId: TENANT_A });
  assert.equal(nullAuth.ok, false);
  assert.equal(nullAuth.status, 'unauthorized');
  assert.equal(nullAuth.code, 'AUTHENTICATION_REQUIRED');

  // AI actor permanently denied mutating warehouse creation
  const aiCreate = await service.createWarehouse(
    {
      principal: makePrincipal(TENANT_A, { actorKind: ActorKind.AiAgent }),
      targetTenantId: TENANT_A,
    },
    {
      warehouseId: WH_2,
      dto: { code: 'AI-WH', nameEn: 'Blocked AI Warehouse' },
      initialStatus: WarehouseLifecycleStatus.Active,
      occurredAt: TS,
    },
  );
  assert.equal(aiCreate.ok, false);
  assert.equal(aiCreate.status, 'unauthorized');
  assert.equal(aiCreate.code, 'AUTHORIZATION_DENIED');
});

test('duplicate warehouse identity rejected; code uniqueness NOT assumed', async () => {
  const { service } = makeEnv();
  const ctxA = { principal: makePrincipal(TENANT_A), targetTenantId: TENANT_A };

  const first = await service.createWarehouse(ctxA, {
    warehouseId: WH_1,
    dto: { code: 'SAME-CODE', nameEn: 'First Warehouse' },
    initialStatus: WarehouseLifecycleStatus.Active,
    occurredAt: TS,
  });
  assert.equal(first.ok, true);

  // Duplicate (tenantId, warehouseId) fails with conflict
  const dupId = await service.createWarehouse(ctxA, {
    warehouseId: WH_1,
    dto: { code: 'DIFF-CODE', nameEn: 'Duplicate ID' },
    initialStatus: WarehouseLifecycleStatus.Active,
    occurredAt: TS,
  });
  assert.equal(dupId.ok, false);
  assert.equal(dupId.status, 'conflict');
  assert.equal(dupId.code, 'DUPLICATE_WAREHOUSE_ID');

  // Distinct warehouseId with identical code is NOT rejected (policy unresolved)
  const sameCode = await service.createWarehouse(ctxA, {
    warehouseId: WH_2,
    dto: { code: 'SAME-CODE', nameEn: 'Second Warehouse' },
    initialStatus: WarehouseLifecycleStatus.Active,
    occurredAt: TS,
  });
  assert.equal(sameCode.ok, true);
});

test('immutable identity, tenant mismatch rejection, no delete/update surface, and defensive copies', async () => {
  const { repo, service } = makeEnv();
  const ctxA = { principal: makePrincipal(TENANT_A), targetTenantId: TENANT_A };

  // Request DTO cannot inject tenantId, id, or status
  const injectedDto = await service.createWarehouse(ctxA, {
    warehouseId: WH_1,
    dto: {
      code: 'WH-01',
      nameEn: 'Main',
      tenantId: TENANT_B,
    } as never,
    initialStatus: WarehouseLifecycleStatus.Active,
    occurredAt: TS,
  });
  assert.equal(injectedDto.ok, false);
  assert.equal(injectedDto.status, 'validation_error');
  assert.equal(injectedDto.code, WarehouseErrorCode.UnknownField);

  // Repository directly rejects tenantId scope mismatch
  const mismatch = await repo.createWarehouse(TENANT_B, {
    identity: {
      id: WH_1,
      tenantId: TENANT_A,
      code: 'WH-01',
      nameEn: 'Main',
      nameUr: null,
    },
    lifecycle: {
      status: WarehouseLifecycleStatus.Active,
      statusReason: null,
      version: 1,
      updatedAt: TS,
      updatedBy: 'user-admin',
    },
    createdAt: TS,
    createdBy: 'user-admin',
  });
  assert.equal(mismatch.ok, false);
  assert.equal(mismatch.status, 'validation_error');
  assert.equal(mismatch.code, 'WAREHOUSE_TENANT_MISMATCH');

  // Defensive isolation: returned records are frozen and distinct copies
  const created = await service.createWarehouse(ctxA, {
    warehouseId: WH_1,
    dto: { code: 'WH-01', nameEn: 'Main' },
    initialStatus: WarehouseLifecycleStatus.Active,
    occurredAt: TS,
  });
  assert.equal(created.ok, true);
  assert.equal(Object.isFrozen(created.warehouse), true);
  assert.equal(Object.isFrozen(created.warehouse.identity), true);
  assert.equal(Object.isFrozen(created.warehouse.lifecycle), true);
  assert.throws(() => {
    (created.warehouse.identity as { code: string }).code = 'MUTATED';
  }, TypeError);

  const fetched = await service.getWarehouse(ctxA, WH_1);
  assert.equal(fetched.ok, true);
  assert.notEqual(fetched.warehouse, created.warehouse);
  assert.equal(fetched.warehouse.identity.code, 'WH-01');

  // Adapter exposes zero hard-delete or unrestricted update methods
  assert.equal('deleteWarehouse' in repo, false);
  assert.equal('updateWarehouse' in repo, false);
});

test('lifecycle validation and fail-closed deactivation/reactivation without persistence mutation', async () => {
  const { service } = makeEnv();
  const ctxA = { principal: makePrincipal(TENANT_A), targetTenantId: TENANT_A };

  // Invalid initial lifecycle status rejected
  const badInit = await service.createWarehouse(ctxA, {
    warehouseId: WH_1,
    dto: { code: 'WH-01', nameEn: 'Main' },
    initialStatus: 'draft' as WarehouseLifecycleStatus,
    occurredAt: TS,
  });
  assert.equal(badInit.ok, false);
  assert.equal(badInit.status, 'validation_error');
  assert.equal(badInit.code, WarehouseErrorCode.InvalidStatus);

  // Seed ACTIVE warehouse and INACTIVE warehouse explicitly
  const activeRes = await service.createWarehouse(ctxA, {
    warehouseId: WH_1,
    dto: { code: 'WH-ACT', nameEn: 'Active Depot' },
    initialStatus: WarehouseLifecycleStatus.Active,
    occurredAt: TS,
  });
  assert.equal(activeRes.ok, true);

  const inactiveRes = await service.createWarehouse(ctxA, {
    warehouseId: WH_2,
    dto: { code: 'WH-INA', nameEn: 'Inactive Depot' },
    initialStatus: WarehouseLifecycleStatus.Inactive,
    statusReason: 'Seeded inactive',
    occurredAt: TS,
  });
  assert.equal(inactiveRes.ok, true);

  // Deactivation fails closed even with caller-supplied zero-stock/zero-reservation claims
  const deact = await service.requestLifecycleTransition(ctxA, {
    warehouseId: WH_1,
    targetStatus: WarehouseLifecycleStatus.Inactive,
    expectedVersion: 1,
    reason: 'Closing depot',
    callerSuppliedClearance: { onHandQty: '0', activeReservations: 0, pendingTransfers: 0 },
  });
  assert.equal(deact.ok, false);
  assert.equal(deact.status, 'blocked');
  assert.equal(deact.code, 'DEACTIVATION_CLEARANCE_UNAVAILABLE');
  assert.equal(deact.persisted, false);

  // Reactivation rejected as unapproved policy
  const react = await service.requestLifecycleTransition(ctxA, {
    warehouseId: WH_2,
    targetStatus: WarehouseLifecycleStatus.Active,
    expectedVersion: 1,
    reason: 'Reopening depot',
  });
  assert.equal(react.ok, false);
  assert.equal(react.status, 'unsupported_transition');
  assert.equal(react.code, 'REACTIVATION_POLICY_UNAPPROVED');
  assert.equal(react.persisted, false);

  // Invalid target status rejected
  const invalidTarget = await service.requestLifecycleTransition(ctxA, {
    warehouseId: WH_1,
    targetStatus: 'archived' as WarehouseLifecycleStatus,
    expectedVersion: 1,
    reason: 'Invalid',
  });
  assert.equal(invalidTarget.ok, false);
  assert.equal(invalidTarget.status, 'validation_error');
  assert.equal(invalidTarget.code, WarehouseErrorCode.InvalidStatus);
  assert.equal(invalidTarget.persisted, false);

  // Verify persisted records remained completely unchanged (version 1, original statuses)
  const checkActive = await service.getWarehouse(ctxA, WH_1);
  assert.equal(checkActive.ok, true);
  assert.equal(checkActive.warehouse.lifecycle.status, WarehouseLifecycleStatus.Active);
  assert.equal(checkActive.warehouse.lifecycle.version, 1);

  const checkInactive = await service.getWarehouse(ctxA, WH_2);
  assert.equal(checkInactive.ok, true);
  assert.equal(checkInactive.warehouse.lifecycle.status, WarehouseLifecycleStatus.Inactive);
  assert.equal(checkInactive.warehouse.lifecycle.version, 1);
});
