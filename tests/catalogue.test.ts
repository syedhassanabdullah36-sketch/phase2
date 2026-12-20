import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ActorKind,
  CATALOGUE_EVENT_TYPES,
  CATALOGUE_PERMISSIONS,
  CatalogueError,
  CatalogueErrorCode,
  DomainId,
  normalizeSku,
  ProductClassification,
  ProductLifecycleStatus,
  type AuthPrincipal,
  type DomainEventEnvelope,
  type ProductAuditEventPayload,
} from '../src/shared/index.ts';
import { DomainEventBus } from '../server/events/eventBus.ts';
import { InMemoryProductRepository } from '../server/modules/core-distribution/catalogue/inMemoryRepository.ts';
import {
  ProductCatalogueService,
  type CatalogueExecutionContext,
} from '../server/modules/core-distribution/catalogue/service.ts';

function makePrincipal(
  tenantId: string,
  actorId: string,
  overrides: Partial<AuthPrincipal> = {},
): AuthPrincipal {
  return {
    actorId,
    actorKind: ActorKind.HumanUser,
    tenantId,
    roleIds: ['catalogue-manager'],
    permissions: [
      CATALOGUE_PERMISSIONS.READ,
      CATALOGUE_PERMISSIONS.WRITE,
      CATALOGUE_PERMISSIONS.LIFECYCLE,
    ],
    ...overrides,
  };
}

function makeCtx(
  principal: AuthPrincipal,
  targetTenantId: string,
  idempotencyKey: string,
  correlationId = 'corr-test-1',
): CatalogueExecutionContext {
  return { principal, targetTenantId, correlationId, idempotencyKey };
}

function createHarness() {
  const repository = new InMemoryProductRepository();
  const eventBus = new DomainEventBus();
  let seq = 0;
  let tick = Date.parse('2026-12-20T00:00:00.000Z');
  const service = new ProductCatalogueService({
    repository,
    eventBus,
    clock: () => {
      tick += 1000;
      return new Date(tick);
    },
    idGenerator: () => `id-${++seq}`,
  });

  const published: DomainEventEnvelope<string, ProductAuditEventPayload>[] = [];
  for (const eventType of Object.values(CATALOGUE_EVENT_TYPES)) {
    eventBus.register<ProductAuditEventPayload>({
      consumerDomain: DomainId.ControlReliability,
      eventType,
      handle: (evt) => {
        published.push(evt);
      },
    });
  }

  return { repository, eventBus, service, published };
}

function assertCatalogueError(err: unknown, expectedCode: CatalogueErrorCode): boolean {
  assert.ok(err instanceof CatalogueError, `Expected CatalogueError, got: ${String(err)}`);
  assert.equal(err.code, expectedCode);
  return true;
}

test('catalogue: creates valid product with bilingual English/Urdu names and emits audit event', async () => {
  const { service, published } = createHarness();
  const principal = makePrincipal('tenant-alpha', 'user-1');

  const created = await service.createProduct(
    makeCtx(principal, 'tenant-alpha', 'idem-create-1', 'corr-101'),
    {
      sku: '  tea pack 250g  ',
      nameEn: 'Black Tea 250g',
      nameUr: 'کالی چائے 250 گرام',
      description: 'Assorted distributor pack',
      classification: ProductClassification.CoreGoods,
      brandId: 'brand-1',
      categoryId: 'cat-beverages',
      principalId: 'principal-1',
      supplierId: 'supplier-9',
    },
  );

  assert.equal(created.tenantId, 'tenant-alpha');
  assert.equal(created.sku, 'TEA-PACK-250G');
  assert.equal(created.nameEn, 'Black Tea 250g');
  assert.equal(created.nameUr, 'کالی چائے 250 گرام');
  assert.equal(created.classification, ProductClassification.CoreGoods);
  assert.equal(created.lifecycleStatus, ProductLifecycleStatus.Draft);
  assert.equal(created.version, 1);
  assert.equal(created.createdBy, 'user-1');
  assert.equal(created.updatedBy, 'user-1');
  assert.equal(created.deactivatedAt, null);

  const fetched = await service.getProduct(
    makeCtx(principal, 'tenant-alpha', 'idem-read-1'),
    created.id,
  );
  assert.deepEqual(fetched, created);

  const history = await service.getProductHistory(
    makeCtx(principal, 'tenant-alpha', 'idem-hist-1'),
    created.id,
  );
  assert.equal(history.length, 1);
  assert.equal(history[0].eventType, CATALOGUE_EVENT_TYPES.CREATED);
  assert.equal(history[0].actorId, 'user-1');
  assert.equal(history[0].correlationId, 'corr-101');

  assert.equal(published.length, 1);
  assert.equal(published[0].eventType, CATALOGUE_EVENT_TYPES.CREATED);
  assert.equal(published[0].tenantId, 'tenant-alpha');
  assert.equal(published[0].actorId, 'user-1');
  assert.equal(published[0].payload.sku, 'TEA-PACK-250G');
});

test('catalogue: rejects duplicate normalized SKU within the same tenant', async () => {
  const { service } = createHarness();
  const principal = makePrincipal('tenant-alpha', 'user-1');

  await service.createProduct(makeCtx(principal, 'tenant-alpha', 'idem-1'), {
    sku: 'soap bar 100g',
    nameEn: 'Soap Bar 100g',
    nameUr: 'صابن 100 گرام',
  });

  await assert.rejects(
    () =>
      service.createProduct(makeCtx(principal, 'tenant-alpha', 'idem-2'), {
        sku: 'SOAP-BAR-100G',
        nameEn: 'Duplicate Soap',
        nameUr: 'ڈپلیکیٹ صابن',
      }),
    (err) => assertCatalogueError(err, CatalogueErrorCode.DuplicateSku),
  );
});

test('catalogue: allows identical SKU across different tenants with full isolation', async () => {
  const { service } = createHarness();
  const pA = makePrincipal('tenant-alpha', 'user-a');
  const pB = makePrincipal('tenant-beta', 'user-b');

  const prodA = await service.createProduct(makeCtx(pA, 'tenant-alpha', 'idem-a'), {
    sku: 'MILK-1L',
    nameEn: 'Fresh Milk 1L',
    nameUr: 'تازہ دودھ 1 لیٹر',
  });

  const prodB = await service.createProduct(makeCtx(pB, 'tenant-beta', 'idem-b'), {
    sku: '  milk 1l ',
    nameEn: 'UHT Milk 1L',
    nameUr: 'یو ایچ ٹی دودھ 1 لیٹر',
  });

  assert.equal(prodA.sku, 'MILK-1L');
  assert.equal(prodB.sku, 'MILK-1L');
  assert.notEqual(prodA.id, prodB.id);

  const listA = await service.listProducts(makeCtx(pA, 'tenant-alpha', 'idem-list-a'));
  const listB = await service.listProducts(makeCtx(pB, 'tenant-beta', 'idem-list-b'));
  assert.equal(listA.total, 1);
  assert.equal(listB.total, 1);
  assert.equal(listA.items[0].nameEn, 'Fresh Milk 1L');
  assert.equal(listB.items[0].nameEn, 'UHT Milk 1L');
});

test('catalogue: rejects invalid, missing, malformed, and immutable field inputs', async () => {
  const { service } = createHarness();
  const principal = makePrincipal('tenant-alpha', 'user-1');

  assert.equal(normalizeSku('  oil_5l pack '), 'OIL_5L-PACK');
  assert.throws(() => normalizeSku('a'), CatalogueError);
  assert.throws(() => normalizeSku('bad/sku!'), CatalogueError);

  await assert.rejects(
    () =>
      service.createProduct(makeCtx(principal, 'tenant-alpha', 'idem-bad-1'), {
        sku: 'VALID-SKU',
        nameEn: '   ',
        nameUr: 'نام',
      }),
    (err) => assertCatalogueError(err, CatalogueErrorCode.ValidationError),
  );

  await assert.rejects(
    () =>
      service.createProduct(makeCtx(principal, 'tenant-alpha', 'idem-bad-2'), {
        sku: 'VALID-SKU',
        nameEn: 'Valid Name',
        nameUr: '',
      }),
    (err) => assertCatalogueError(err, CatalogueErrorCode.ValidationError),
  );

  await assert.rejects(
    () =>
      service.createProduct(makeCtx(principal, 'tenant-alpha', 'idem-bad-3'), {
        sku: 'VALID-SKU',
        nameEn: 'Valid Name',
        nameUr: 'درست نام',
        brandId: 'invalid id with spaces',
      }),
    (err) => assertCatalogueError(err, CatalogueErrorCode.ValidationError),
  );

  const created = await service.createProduct(makeCtx(principal, 'tenant-alpha', 'idem-ok'), {
    sku: 'RICE-5KG',
    nameEn: 'Basmati Rice 5kg',
    nameUr: 'باسمتی چاول 5 کلو',
  });

  // Attempt to mutate immutable field `createdBy`
  await assert.rejects(
    () =>
      service.updateProduct(
        makeCtx(principal, 'tenant-alpha', 'idem-immut'),
        created.id,
        {
          expectedVersion: 1,
          createdBy: 'spoofed-actor',
        } as unknown as Parameters<typeof service.updateProduct>[2],
      ),
    (err) => assertCatalogueError(err, CatalogueErrorCode.ValidationError),
  );
});

test('catalogue: enforces cross-tenant rejection, payload tenant check, and AI mutation denial', async () => {
  const { service } = createHarness();
  const pA = makePrincipal('tenant-alpha', 'user-a');
  const pB = makePrincipal('tenant-beta', 'user-b');
  const aiAgent = makePrincipal('tenant-alpha', 'ai-advisor', {
    actorKind: ActorKind.AiAgent,
  });

  const prodA = await service.createProduct(makeCtx(pA, 'tenant-alpha', 'idem-create'), {
    sku: 'SUGAR-1KG',
    nameEn: 'Refined Sugar 1kg',
    nameUr: 'چینی 1 کلو',
  });

  // Cross-tenant context mismatch
  await assert.rejects(
    () => service.getProduct(makeCtx(pB, 'tenant-alpha', 'idem-x1'), prodA.id),
    (err) => assertCatalogueError(err, CatalogueErrorCode.TenantMismatch),
  );

  // Accessing tenant-alpha product using tenant-beta authorized scope returns NotFound
  await assert.rejects(
    () => service.getProduct(makeCtx(pB, 'tenant-beta', 'idem-x2'), prodA.id),
    (err) => assertCatalogueError(err, CatalogueErrorCode.NotFound),
  );

  // Payload tenantId spoofing rejected
  await assert.rejects(
    () =>
      service.createProduct(makeCtx(pA, 'tenant-alpha', 'idem-spoof'), {
        tenantId: 'tenant-beta',
        sku: 'SALT-1KG',
        nameEn: 'Salt 1kg',
        nameUr: 'نمک 1 کلو',
      }),
    (err) => assertCatalogueError(err, CatalogueErrorCode.TenantMismatch),
  );

  // AI actor blocked from state-mutating write even with WRITE permission
  await assert.rejects(
    () =>
      service.createProduct(makeCtx(aiAgent, 'tenant-alpha', 'idem-ai'), {
        sku: 'FLOUR-10KG',
        nameEn: 'Flour 10kg',
        nameUr: 'آٹا 10 کلو',
      }),
    (err) => assertCatalogueError(err, CatalogueErrorCode.PermissionDenied),
  );

  // Missing idempotencyKey rejected on mutations
  await assert.rejects(
    () =>
      service.createProduct(
        { principal: pA, targetTenantId: 'tenant-alpha', correlationId: 'corr-no-idem' },
        {
          sku: 'NO-IDEM',
          nameEn: 'No Idem',
          nameUr: 'بغیر کلید',
        },
      ),
    (err) => assertCatalogueError(err, CatalogueErrorCode.ValidationError),
  );
});

test('catalogue: enforces valid and invalid lifecycle transitions and records history', async () => {
  const { service, published } = createHarness();
  const principal = makePrincipal('tenant-alpha', 'user-1');

  const created = await service.createProduct(makeCtx(principal, 'tenant-alpha', 'idem-c'), {
    sku: 'BISCUIT-PK',
    nameEn: 'Digestive Biscuit Pack',
    nameUr: 'بسکٹ پیک',
  });

  // Invalid: draft -> discontinued directly
  await assert.rejects(
    () =>
      service.deactivateProduct(makeCtx(principal, 'tenant-alpha', 'idem-bad-lc'), created.id, {
        expectedVersion: 1,
        reason: 'Too early',
      }),
    (err) => assertCatalogueError(err, CatalogueErrorCode.InvalidLifecycleTransition),
  );

  // Valid: draft -> active
  const activated = await service.updateProduct(
    makeCtx(principal, 'tenant-alpha', 'idem-act'),
    created.id,
    {
      expectedVersion: 1,
      lifecycleStatus: ProductLifecycleStatus.Active,
    },
  );
  assert.equal(activated.lifecycleStatus, ProductLifecycleStatus.Active);
  assert.equal(activated.version, 2);

  // Stale version conflict rejected
  await assert.rejects(
    () =>
      service.updateProduct(makeCtx(principal, 'tenant-alpha', 'idem-stale'), created.id, {
        expectedVersion: 1,
        nameEn: 'Should Fail',
      }),
    (err) => assertCatalogueError(err, CatalogueErrorCode.VersionConflict),
  );

  // Update permitted fields while active
  const updated = await service.updateProduct(
    makeCtx(principal, 'tenant-alpha', 'idem-upd'),
    created.id,
    {
      expectedVersion: 2,
      nameEn: 'Wholegrain Biscuit Pack',
      description: 'Updated bilingual description',
    },
  );
  assert.equal(updated.version, 3);
  assert.equal(updated.nameEn, 'Wholegrain Biscuit Pack');

  // Non-destructive deactivation: active -> discontinued
  const deactivated = await service.deactivateProduct(
    makeCtx(principal, 'tenant-alpha', 'idem-deact'),
    created.id,
    {
      expectedVersion: 3,
      reason: 'Seasonal SKU pause',
    },
  );
  assert.equal(deactivated.lifecycleStatus, ProductLifecycleStatus.Discontinued);
  assert.equal(deactivated.version, 4);
  assert.equal(deactivated.deactivationReason, 'Seasonal SKU pause');
  assert.ok(deactivated.deactivatedAt);

  // Reactivation: discontinued -> active clears deactivation metadata
  const reactivated = await service.updateProduct(
    makeCtx(principal, 'tenant-alpha', 'idem-react'),
    created.id,
    {
      expectedVersion: 4,
      lifecycleStatus: ProductLifecycleStatus.Active,
    },
  );
  assert.equal(reactivated.lifecycleStatus, ProductLifecycleStatus.Active);
  assert.equal(reactivated.deactivatedAt, null);
  assert.equal(reactivated.version, 5);

  // Archive: active -> archived (terminal read-only)
  const archived = await service.deactivateProduct(
    makeCtx(principal, 'tenant-alpha', 'idem-arch'),
    created.id,
    {
      expectedVersion: 5,
      reason: 'End of line',
      targetStatus: ProductLifecycleStatus.Archived,
    },
  );
  assert.equal(archived.lifecycleStatus, ProductLifecycleStatus.Archived);
  assert.equal(archived.version, 6);

  // Attempting to modify archived product is rejected
  await assert.rejects(
    () =>
      service.updateProduct(makeCtx(principal, 'tenant-alpha', 'idem-mod-arch'), created.id, {
        expectedVersion: 6,
        nameEn: 'Blocked Edit',
      }),
    (err) => assertCatalogueError(err, CatalogueErrorCode.ArchivedReadOnly),
  );

  // Full history retained without deletion
  const history = await service.getProductHistory(
    makeCtx(principal, 'tenant-alpha', 'idem-hist'),
    created.id,
  );
  assert.equal(history.length, 6);
  assert.deepEqual(
    history.map((h) => h.eventType),
    [
      CATALOGUE_EVENT_TYPES.CREATED,
      CATALOGUE_EVENT_TYPES.LIFECYCLE_CHANGED,
      CATALOGUE_EVENT_TYPES.UPDATED,
      CATALOGUE_EVENT_TYPES.DEACTIVATED,
      CATALOGUE_EVENT_TYPES.LIFECYCLE_CHANGED,
      CATALOGUE_EVENT_TYPES.DEACTIVATED,
    ],
  );
  assert.equal(published.length, 6);

  // Product still retrievable after deactivation/archiving
  const stillThere = await service.getProduct(
    makeCtx(principal, 'tenant-alpha', 'idem-still'),
    created.id,
  );
  assert.equal(stillThere.lifecycleStatus, ProductLifecycleStatus.Archived);
});

test('catalogue: repository instances are isolated and returned records are immutable copies', async () => {
  const h1 = createHarness();
  const h2 = createHarness();
  const principal = makePrincipal('tenant-alpha', 'user-1');

  const created = await h1.service.createProduct(makeCtx(principal, 'tenant-alpha', 'idem-iso-1'), {
    sku: 'ISO-001',
    nameEn: 'Isolated Item',
    nameUr: 'الگ شے',
  });

  // Separate repository instance must not contain h1's record
  const inH2 = await h2.repository.getById('tenant-alpha', created.id);
  assert.equal(inH2, null);

  // Returned record is frozen so external code cannot mutate repository state
  assert.equal(Object.isFrozen(created), true);
  assert.throws(() => {
    (created as { nameEn: string }).nameEn = 'Corrupted';
  }, TypeError);

  const reRead = await h1.service.getProduct(makeCtx(principal, 'tenant-alpha', 'idem-iso-2'), created.id);
  assert.equal(reRead.nameEn, 'Isolated Item');

  // Search works across English, Urdu, and SKU
  const byUrdu = await h1.service.listProducts(makeCtx(principal, 'tenant-alpha', 'idem-search'), {
    search: 'الگ',
  });
  assert.equal(byUrdu.total, 1);
  assert.equal(byUrdu.items[0].sku, 'ISO-001');
});
