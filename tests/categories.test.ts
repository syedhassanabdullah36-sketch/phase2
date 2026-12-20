import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ActorKind,
  CATALOGUE_PERMISSIONS,
  CatalogueError,
  CatalogueErrorCode,
  DomainId,
  ProductLifecycleStatus,
  TAXONOMY_EVENT_TYPES,
  TaxonomyError,
  TaxonomyErrorCode,
  TaxonomyLifecycleStatus,
  type AuthPrincipal,
  type DomainEventEnvelope,
} from '../src/shared/index.ts';
import { DomainEventBus } from '../server/events/eventBus.ts';
import { InMemoryCategoryRepository } from '../server/modules/core-distribution/catalogue/categories/inMemoryRepository.ts';
import {
  CategoryService,
  createProductCategoryReferenceChecker,
  type CategoryAuditEventPayload,
  type CategoryExecutionContext,
} from '../server/modules/core-distribution/catalogue/categories/service.ts';
import { InMemoryProductRepository } from '../server/modules/core-distribution/catalogue/inMemoryRepository.ts';
import { ProductCatalogueService } from '../server/modules/core-distribution/catalogue/service.ts';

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
  correlationId = 'corr-cat-1',
): CategoryExecutionContext {
  return { principal, targetTenantId, correlationId, idempotencyKey };
}

function createHarness(options: { wireProductChecker?: boolean } = {}) {
  const categoryRepo = new InMemoryCategoryRepository();
  const productRepo = new InMemoryProductRepository();
  const eventBus = new DomainEventBus();
  let seq = 0;
  let tick = Date.parse('2026-12-20T02:00:00.000Z');
  const clock = () => {
    tick += 1000;
    return new Date(tick);
  };
  const idGenerator = () => `id-${++seq}`;

  const categoryService = new CategoryService({
    repository: categoryRepo,
    eventBus,
    clock,
    idGenerator,
    ...(options.wireProductChecker
      ? { hasActiveProducts: createProductCategoryReferenceChecker(productRepo) }
      : {}),
  });

  const productService = new ProductCatalogueService({
    repository: productRepo,
    categoryRepository: categoryRepo,
    eventBus,
    clock,
    idGenerator,
  });

  const published: DomainEventEnvelope<string, CategoryAuditEventPayload>[] = [];
  for (const eventType of [
    TAXONOMY_EVENT_TYPES.CATEGORY_CREATED,
    TAXONOMY_EVENT_TYPES.CATEGORY_UPDATED,
    TAXONOMY_EVENT_TYPES.CATEGORY_DEACTIVATED,
  ]) {
    eventBus.register<CategoryAuditEventPayload>({
      consumerDomain: DomainId.ControlReliability,
      eventType,
      handle: (evt) => {
        published.push(evt);
      },
    });
  }

  return { categoryRepo, productRepo, eventBus, categoryService, productService, published };
}

function assertTaxonomyError(err: unknown, expectedCode: TaxonomyErrorCode): boolean {
  assert.ok(err instanceof TaxonomyError, `Expected TaxonomyError, got: ${String(err)}`);
  assert.equal(err.code, expectedCode);
  return true;
}

function assertCatalogueError(err: unknown, expectedCode: CatalogueErrorCode): boolean {
  assert.ok(err instanceof CatalogueError, `Expected CatalogueError, got: ${String(err)}`);
  assert.equal(err.code, expectedCode);
  return true;
}

test('categories: creates bilingual categories, enforces tenant-unique codes, searches, and isolates tenants', async () => {
  const { categoryService, published } = createHarness();
  const pA = makePrincipal('tenant-alpha', 'user-a');
  const pB = makePrincipal('tenant-beta', 'user-b');

  const beverages = await categoryService.createCategory(makeCtx(pA, 'tenant-alpha', 'idem-1'), {
    code: '  hot beverages  ',
    nameEn: 'Hot Beverages',
    nameUr: 'گرم مشروبات',
    description: 'Tea and coffee lines',
  });
  assert.equal(beverages.code, 'HOT-BEVERAGES');
  assert.equal(beverages.lifecycleStatus, TaxonomyLifecycleStatus.Active);
  assert.equal(beverages.parentId, null);
  assert.equal(beverages.version, 1);

  // Duplicate normalized code in same tenant rejected
  await assert.rejects(
    () =>
      categoryService.createCategory(makeCtx(pA, 'tenant-alpha', 'idem-dup'), {
        code: 'HOT-BEVERAGES',
        nameEn: 'Duplicate',
        nameUr: 'ڈپلیکیٹ',
      }),
    (err) => assertTaxonomyError(err, TaxonomyErrorCode.DuplicateCode),
  );

  // Identical code allowed in another tenant
  const betaCat = await categoryService.createCategory(makeCtx(pB, 'tenant-beta', 'idem-b1'), {
    code: 'hot beverages',
    nameEn: 'Beta Drinks',
    nameUr: 'بیٹا مشروبات',
  });
  assert.notEqual(betaCat.id, beverages.id);

  // Cross-tenant read returns NotFound (no existence leak)
  await assert.rejects(
    () => categoryService.getCategory(makeCtx(pB, 'tenant-beta', 'idem-xread'), beverages.id),
    (err) => assertTaxonomyError(err, TaxonomyErrorCode.NotFound),
  );

  // Child category + Urdu search + root filter
  const tea = await categoryService.createCategory(makeCtx(pA, 'tenant-alpha', 'idem-2'), {
    code: 'tea',
    nameEn: 'Tea',
    nameUr: 'چائے',
    parentId: beverages.id,
  });

  const roots = await categoryService.listCategories(makeCtx(pA, 'tenant-alpha', 'idem-l1'), {
    parentId: null,
  });
  assert.equal(roots.total, 1);
  assert.equal(roots.items[0].id, beverages.id);

  const byUrdu = await categoryService.listCategories(makeCtx(pA, 'tenant-alpha', 'idem-l2'), {
    search: 'چائے',
  });
  assert.equal(byUrdu.total, 1);
  assert.equal(byUrdu.items[0].id, tea.id);
  assert.equal(published.length, 3);
});

test('categories: enforces RBAC, tenant mismatch, payload spoofing, AI denial, and required idempotencyKey', async () => {
  const { categoryService } = createHarness();
  const writerOnly = makePrincipal('tenant-alpha', 'writer', {
    permissions: [CATALOGUE_PERMISSIONS.READ, CATALOGUE_PERMISSIONS.WRITE],
  });
  const readerOnly = makePrincipal('tenant-alpha', 'reader', {
    permissions: [CATALOGUE_PERMISSIONS.READ],
  });
  const aiAgent = makePrincipal('tenant-alpha', 'ai-advisor', {
    actorKind: ActorKind.AiAgent,
  });

  const cat = await categoryService.createCategory(makeCtx(writerOnly, 'tenant-alpha', 'idem-w1'), {
    code: 'SNACKS',
    nameEn: 'Snacks',
    nameUr: 'اسنیکس',
  });

  // Read-only cannot create
  await assert.rejects(
    () =>
      categoryService.createCategory(makeCtx(readerOnly, 'tenant-alpha', 'idem-r1'), {
        code: 'NO',
        nameEn: 'No',
        nameUr: 'نہیں',
      }),
    (err) => assertTaxonomyError(err, TaxonomyErrorCode.LifecycleBlocked),
  );

  // Writer without LIFECYCLE cannot archive
  await assert.rejects(
    () =>
      categoryService.archiveCategory(makeCtx(writerOnly, 'tenant-alpha', 'idem-arch-no'), cat.id, {
        expectedVersion: 1,
        reason: 'Missing permission',
      }),
    (err) => assertTaxonomyError(err, TaxonomyErrorCode.LifecycleBlocked),
  );

  // AI agent blocked from state-mutating write even with full permissions
  await assert.rejects(
    () =>
      categoryService.createCategory(makeCtx(aiAgent, 'tenant-alpha', 'idem-ai'), {
        code: 'AI-CAT',
        nameEn: 'AI Category',
        nameUr: 'مصنوعی زمرہ',
      }),
    (err) => assertTaxonomyError(err, TaxonomyErrorCode.LifecycleBlocked),
  );

  // Payload tenantId spoofing denied
  await assert.rejects(
    () =>
      categoryService.createCategory(makeCtx(writerOnly, 'tenant-alpha', 'idem-spoof'), {
        tenantId: 'tenant-beta',
        code: 'SPOOF',
        nameEn: 'Spoof',
        nameUr: 'جعلی',
      }),
    (err) => assertTaxonomyError(err, TaxonomyErrorCode.TenantMismatch),
  );

  // Missing idempotencyKey rejected
  await assert.rejects(
    () =>
      categoryService.createCategory(
        { principal: writerOnly, targetTenantId: 'tenant-alpha', correlationId: 'corr-noidem' },
        { code: 'NOIDEM', nameEn: 'No Idem', nameUr: 'بغیر کلید' },
      ),
    (err) => assertTaxonomyError(err, TaxonomyErrorCode.ValidationError),
  );
});

test('categories: prevents missing/cross-tenant parent, self-parent, cycles, and enforces max depth 8 including subtree reparenting', async () => {
  const { categoryService } = createHarness();
  const pA = makePrincipal('tenant-alpha', 'user-a');
  const pB = makePrincipal('tenant-beta', 'user-b');

  // Missing parent rejected
  await assert.rejects(
    () =>
      categoryService.createCategory(makeCtx(pA, 'tenant-alpha', 'idem-miss'), {
        code: 'ORPHAN',
        nameEn: 'Orphan',
        nameUr: 'یتیم',
        parentId: 'cat-does-not-exist',
      }),
    (err) => assertTaxonomyError(err, TaxonomyErrorCode.NotFound),
  );

  // Cross-tenant parent rejected
  const betaParent = await categoryService.createCategory(makeCtx(pB, 'tenant-beta', 'idem-bp'), {
    code: 'BETA-ROOT',
    nameEn: 'Beta Root',
    nameUr: 'بیٹا اصل',
  });
  await assert.rejects(
    () =>
      categoryService.createCategory(makeCtx(pA, 'tenant-alpha', 'idem-xp'), {
        code: 'CROSS',
        nameEn: 'Cross',
        nameUr: 'مخلوط',
        parentId: betaParent.id,
      }),
    (err) => assertTaxonomyError(err, TaxonomyErrorCode.NotFound),
  );

  // Build chain of depths 0..8 (9 nodes total)
  const chain: string[] = [];
  let prevParent: string | null = null;
  for (let depth = 0; depth <= 8; depth += 1) {
    const created = await categoryService.createCategory(
      makeCtx(pA, 'tenant-alpha', `idem-depth-${depth}`),
      {
        code: `LVL-${depth}`,
        nameEn: `Level ${depth}`,
        nameUr: `سطح ${depth}`,
        parentId: prevParent,
      },
    );
    chain.push(created.id);
    prevParent = created.id;
  }

  // Depth 9 exceeds MAX_DEPTH (8)
  await assert.rejects(
    () =>
      categoryService.createCategory(makeCtx(pA, 'tenant-alpha', 'idem-depth-9'), {
        code: 'LVL-9',
        nameEn: 'Level 9',
        nameUr: 'سطح 9',
        parentId: chain[8],
      }),
    (err) => assertTaxonomyError(err, TaxonomyErrorCode.MaxDepthExceeded),
  );

  // Self-parenting rejected
  await assert.rejects(
    () =>
      categoryService.updateCategory(makeCtx(pA, 'tenant-alpha', 'idem-self'), chain[0], {
        expectedVersion: 1,
        parentId: chain[0],
      }),
    (err) => assertTaxonomyError(err, TaxonomyErrorCode.HierarchyCycle),
  );

  // Direct and indirect ancestor cycles rejected
  await assert.rejects(
    () =>
      categoryService.updateCategory(makeCtx(pA, 'tenant-alpha', 'idem-cyc1'), chain[0], {
        expectedVersion: 1,
        parentId: chain[1],
      }),
    (err) => assertTaxonomyError(err, TaxonomyErrorCode.HierarchyCycle),
  );
  await assert.rejects(
    () =>
      categoryService.updateCategory(makeCtx(pA, 'tenant-alpha', 'idem-cyc2'), chain[0], {
        expectedVersion: 1,
        parentId: chain[4],
      }),
    (err) => assertTaxonomyError(err, TaxonomyErrorCode.HierarchyCycle),
  );

  // Subtree height check: moving chain[2] (subtree height = 6) under a separate branch at depth 2 would reach depth 9
  const sideRoot = await categoryService.createCategory(makeCtx(pA, 'tenant-alpha', 'idem-side-0'), {
    code: 'SIDE-0',
    nameEn: 'Side 0',
    nameUr: 'پہلو 0',
  });
  const sideChild = await categoryService.createCategory(makeCtx(pA, 'tenant-alpha', 'idem-side-1'), {
    code: 'SIDE-1',
    nameEn: 'Side 1',
    nameUr: 'پہلو 1',
    parentId: sideRoot.id,
  });
  const sideGrand = await categoryService.createCategory(makeCtx(pA, 'tenant-alpha', 'idem-side-2'), {
    code: 'SIDE-2',
    nameEn: 'Side 2',
    nameUr: 'پہلو 2',
    parentId: sideChild.id,
  });

  await assert.rejects(
    () =>
      categoryService.updateCategory(makeCtx(pA, 'tenant-alpha', 'idem-sub-over'), chain[2], {
        expectedVersion: 1,
        parentId: sideGrand.id,
      }),
    (err) => assertTaxonomyError(err, TaxonomyErrorCode.MaxDepthExceeded),
  );

  // Valid reparenting within depth limit (moving chain[2] height=6 under sideChild depth=1 -> max depth 8)
  const moved = await categoryService.updateCategory(
    makeCtx(pA, 'tenant-alpha', 'idem-sub-ok'),
    chain[2],
    {
      expectedVersion: 1,
      parentId: sideChild.id,
    },
  );
  assert.equal(moved.parentId, sideChild.id);
  assert.equal(moved.version, 2);
});

test('categories: enforces non-destructive archive blockers, archived parent denial, read-only state, and product integration', async () => {
  const { categoryService, productService } = createHarness({ wireProductChecker: true });
  const principal = makePrincipal('tenant-alpha', 'mgr');

  const parent = await categoryService.createCategory(makeCtx(principal, 'tenant-alpha', 'idem-p'), {
    code: 'DAIRY',
    nameEn: 'Dairy',
    nameUr: 'ڈیری',
  });
  const child = await categoryService.createCategory(makeCtx(principal, 'tenant-alpha', 'idem-c'), {
    code: 'MILK',
    nameEn: 'Milk',
    nameUr: 'دودھ',
    parentId: parent.id,
  });
  const targetCat = await categoryService.createCategory(makeCtx(principal, 'tenant-alpha', 'idem-t'), {
    code: 'CHILLED',
    nameEn: 'Chilled',
    nameUr: 'ٹھنڈا',
  });

  // Cannot archive parent while active child exists
  await assert.rejects(
    () =>
      categoryService.archiveCategory(makeCtx(principal, 'tenant-alpha', 'idem-arch-p-block'), parent.id, {
        expectedVersion: 1,
        reason: 'Retire parent early',
      }),
    (err) => assertTaxonomyError(err, TaxonomyErrorCode.LifecycleBlocked),
  );

  // Create product referencing nonexistent category -> rejected
  await assert.rejects(
    () =>
      productService.createProduct(makeCtx(principal, 'tenant-alpha', 'idem-prod-badcat'), {
        sku: 'MILK-BAD',
        nameEn: 'Bad Cat Milk',
        nameUr: 'غلط دودھ',
        categoryId: 'cat-missing',
      }),
    (err) => assertCatalogueError(err, CatalogueErrorCode.ValidationError),
  );

  // Create product in child category and activate it
  const product = await productService.createProduct(makeCtx(principal, 'tenant-alpha', 'idem-prod-1'), {
    sku: 'MILK-1L',
    nameEn: 'Fresh Milk 1L',
    nameUr: 'تازہ دودھ 1 لیٹر',
    categoryId: child.id,
  });
  const activeProd = await productService.updateProduct(
    makeCtx(principal, 'tenant-alpha', 'idem-prod-act'),
    product.id,
    { expectedVersion: 1, lifecycleStatus: ProductLifecycleStatus.Active },
  );

  // Cannot archive category while active product references it
  await assert.rejects(
    () =>
      categoryService.archiveCategory(makeCtx(principal, 'tenant-alpha', 'idem-arch-c-block'), child.id, {
        expectedVersion: 1,
        reason: 'Has active product',
      }),
    (err) => assertTaxonomyError(err, TaxonomyErrorCode.LifecycleBlocked),
  );

  // Discontinue product (non-destructive) so historical reference remains
  const discontinued = await productService.deactivateProduct(
    makeCtx(principal, 'tenant-alpha', 'idem-prod-disc'),
    activeProd.id,
    { expectedVersion: 2, reason: 'Line retired' },
  );
  assert.equal(discontinued.categoryId, child.id);

  // Now archiving child succeeds non-destructively (does NOT cascade to parent or product)
  const archivedChild = await categoryService.archiveCategory(
    makeCtx(principal, 'tenant-alpha', 'idem-arch-c-ok'),
    child.id,
    { expectedVersion: 1, reason: 'Retired child category' },
  );
  assert.equal(archivedChild.lifecycleStatus, TaxonomyLifecycleStatus.Archived);
  assert.equal(archivedChild.version, 2);

  // Parent remains active
  const fetchedParent = await categoryService.getCategory(
    makeCtx(principal, 'tenant-alpha', 'idem-get-p'),
    parent.id,
  );
  assert.equal(fetchedParent.lifecycleStatus, TaxonomyLifecycleStatus.Active);

  // Existing discontinued product keeps archived category reference even when other fields update
  const editedProd = await productService.updateProduct(
    makeCtx(principal, 'tenant-alpha', 'idem-prod-keep'),
    discontinued.id,
    { expectedVersion: 3, nameEn: 'Fresh Milk 1L (Legacy)' },
  );
  assert.equal(editedProd.categoryId, child.id);

  // New product assignment to archived category is blocked
  await assert.rejects(
    () =>
      productService.createProduct(makeCtx(principal, 'tenant-alpha', 'idem-prod-archcat'), {
        sku: 'MILK-NEW',
        nameEn: 'New Milk',
        nameUr: 'نیا دودھ',
        categoryId: child.id,
      }),
    (err) => assertCatalogueError(err, CatalogueErrorCode.ValidationError),
  );

  // Creating a child category under archived parent is blocked
  await assert.rejects(
    () =>
      categoryService.createCategory(makeCtx(principal, 'tenant-alpha', 'idem-sub-arch'), {
        code: 'SUB-ARCH',
        nameEn: 'Sub Archived',
        nameUr: 'ذیلی',
        parentId: child.id,
      }),
    (err) => assertTaxonomyError(err, TaxonomyErrorCode.ArchivedReadOnly),
  );

  // Updating archived category is blocked
  await assert.rejects(
    () =>
      categoryService.updateCategory(makeCtx(principal, 'tenant-alpha', 'idem-mod-arch'), child.id, {
        expectedVersion: 2,
        nameEn: 'Blocked Rename',
      }),
    (err) => assertTaxonomyError(err, TaxonomyErrorCode.ArchivedReadOnly),
  );

  // Reassigning product to active targetCat appends history without mutating prior history entries
  const historyBefore = await productService.getProductHistory(
    makeCtx(principal, 'tenant-alpha', 'idem-ph-1'),
    editedProd.id,
  );
  const firstEntrySnapshot = JSON.stringify(historyBefore[0]);

  const reassigned = await productService.updateProduct(
    makeCtx(principal, 'tenant-alpha', 'idem-prod-move'),
    editedProd.id,
    { expectedVersion: 4, categoryId: targetCat.id },
  );
  assert.equal(reassigned.categoryId, targetCat.id);

  const historyAfter = await productService.getProductHistory(
    makeCtx(principal, 'tenant-alpha', 'idem-ph-2'),
    editedProd.id,
  );
  assert.equal(historyAfter.length, historyBefore.length + 1);
  assert.equal(JSON.stringify(historyAfter[0]), firstEntrySnapshot);
  assert.equal(
    historyAfter[historyAfter.length - 1].changes.some(
      (c) => c.field === 'categoryId' && c.previousValue === child.id && c.nextValue === targetCat.id,
    ),
    true,
  );

  // Parent can now be archived cleanly since its only child is archived
  const archivedParent = await categoryService.archiveCategory(
    makeCtx(principal, 'tenant-alpha', 'idem-arch-p-ok'),
    parent.id,
    { expectedVersion: 1, reason: 'No active children remain' },
  );
  assert.equal(archivedParent.lifecycleStatus, TaxonomyLifecycleStatus.Archived);
});

test('categories: enforces optimistic concurrency, idempotency replay/conflict, and documents partial-failure behavior', async () => {
  const { categoryRepo, categoryService, eventBus, published } = createHarness();
  const principal = makePrincipal('tenant-alpha', 'mgr');

  // Create with idempotency replay (reordered object keys -> same canonical hash)
  const first = await categoryService.createCategory(makeCtx(principal, 'tenant-alpha', 'idem-rep'), {
    code: 'GRAINS',
    nameEn: 'Grains',
    nameUr: 'اناج',
  });
  const replay = await categoryService.createCategory(makeCtx(principal, 'tenant-alpha', 'idem-rep'), {
    nameUr: 'اناج',
    nameEn: 'Grains',
    code: 'GRAINS',
  });
  assert.equal(replay.id, first.id);
  assert.equal(published.length, 1);

  // Reuse same key with different payload -> IDEMPOTENCY_KEY_CONFLICT
  await assert.rejects(
    () =>
      categoryService.createCategory(makeCtx(principal, 'tenant-alpha', 'idem-rep'), {
        code: 'SPICES',
        nameEn: 'Spices',
        nameUr: 'مصالحہ جات',
      }),
    (err) => assertTaxonomyError(err, TaxonomyErrorCode.IdempotencyConflict),
  );

  // Update v1 -> v2, then stale expectedVersion=1 throws VERSION_CONFLICT
  const updated = await categoryService.updateCategory(
    makeCtx(principal, 'tenant-alpha', 'idem-u1'),
    first.id,
    { expectedVersion: 1, nameEn: 'Whole Grains' },
  );
  assert.equal(updated.version, 2);

  await assert.rejects(
    () =>
      categoryService.updateCategory(makeCtx(principal, 'tenant-alpha', 'idem-u-stale'), first.id, {
        expectedVersion: 1,
        nameEn: 'Stale Rename',
      }),
    (err) => assertTaxonomyError(err, TaxonomyErrorCode.VersionConflict),
  );

  // Immutable field rejected
  await assert.rejects(
    () =>
      categoryService.updateCategory(
        makeCtx(principal, 'tenant-alpha', 'idem-immut'),
        first.id,
        { expectedVersion: 2, createdBy: 'spoofed' } as unknown as Parameters<
          typeof categoryService.updateCategory
        >[2],
      ),
    (err) => assertTaxonomyError(err, TaxonomyErrorCode.ValidationError),
  );

  // Partial-failure behavior: when eventBus.publish throws after repo write, mutation remains
  // persisted in non-atomic memory while the failed request is NOT cached for idempotent replay.
  const failingBus = new DomainEventBus();
  failingBus.register({
    consumerDomain: DomainId.ControlReliability,
    eventType: TAXONOMY_EVENT_TYPES.CATEGORY_CREATED,
    handle: () => {
      throw new Error('simulated subscriber outage');
    },
  });
  const failingService = new CategoryService({
    repository: categoryRepo,
    eventBus: failingBus,
  });

  await assert.rejects(
    () =>
      failingService.createCategory(makeCtx(principal, 'tenant-alpha', 'idem-fail-evt'), {
        code: 'PARTIAL',
        nameEn: 'Partial',
        nameUr: 'جزوی',
      }),
    /simulated subscriber outage/,
  );

  // State was persisted before the event bus threw (non-atomic in-memory write)
  const persistedAfterFailure = await categoryRepo.getByCode('tenant-alpha', 'PARTIAL');
  assert.ok(persistedAfterFailure);
  assert.equal(persistedAfterFailure.code, 'PARTIAL');

  // History was appended before the event bus threw
  const histAfterFailure = await categoryRepo.getHistory('tenant-alpha', persistedAfterFailure.id);
  assert.equal(histAfterFailure.length, 1);

  // Retry is NOT silently replayed as success because cache entry was withheld on failure
  await assert.rejects(
    () =>
      failingService.createCategory(makeCtx(principal, 'tenant-alpha', 'idem-fail-evt'), {
        code: 'PARTIAL',
        nameEn: 'Partial',
        nameUr: 'جزوی',
      }),
    (err) => assertTaxonomyError(err, TaxonomyErrorCode.DuplicateCode),
  );

  // Also verify appendHistory failure propagates loudly without caching
  const failingRepo = new InMemoryCategoryRepository();
  failingRepo.appendHistory = async () => {
    throw new Error('simulated history write failure');
  };
  const failingHistoryService = new CategoryService({
    repository: failingRepo,
    eventBus,
  });
  await assert.rejects(
    () =>
      failingHistoryService.createCategory(makeCtx(principal, 'tenant-alpha', 'idem-fail-hist'), {
        code: 'HISTFAIL',
        nameEn: 'Hist Fail',
        nameUr: 'تاریخ ناکام',
      }),
    /simulated history write failure/,
  );
  const persistedOnHistFail = await failingRepo.getByCode('tenant-alpha', 'HISTFAIL');
  assert.ok(persistedOnHistFail);
});
