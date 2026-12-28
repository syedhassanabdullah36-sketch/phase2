/**
 * Express application factory for DISTROVA Phase 2 Foundation.
 * Separated from server.ts so routes and middleware can be tested cleanly
 * without starting Vite or binding a fixed port.
 */

import express, { type Express } from 'express';
import { API_BASE_PATH } from '../src/shared/constants.ts';
import type { ServerEnvConfig } from './config/env.ts';
import { domainEventBus } from './events/eventBus.ts';
import { apiNotFoundHandler, globalErrorHandler } from './middleware/errorHandler.ts';
import { attachRequestContext, createCorsMiddleware } from './middleware/requestContext.ts';
import { InMemoryProductBarcodeRepository } from './modules/core-distribution/catalogue/barcodes/inMemoryRepository.ts';
import {
  BarcodeService,
  createBarcodePackagingReferenceChecker,
} from './modules/core-distribution/catalogue/barcodes/service.ts';
import { InMemoryCategoryRepository } from './modules/core-distribution/catalogue/categories/inMemoryRepository.ts';
import {
  CategoryService,
  createProductCategoryReferenceChecker,
} from './modules/core-distribution/catalogue/categories/service.ts';
import { InMemoryProductRepository } from './modules/core-distribution/catalogue/inMemoryRepository.ts';
import { InMemoryProductPackagingRepository } from './modules/core-distribution/catalogue/packaging/inMemoryRepository.ts';
import {
  createPackagingUnitReferenceChecker,
  PackagingService,
} from './modules/core-distribution/catalogue/packaging/service.ts';
import {
  createCatalogueRouter,
  InMemoryIdempotencyStore,
  type PrincipalResolver,
} from './modules/core-distribution/catalogue/router.ts';
import { ProductCatalogueService } from './modules/core-distribution/catalogue/service.ts';
import { createTaxonomyRouter } from './modules/core-distribution/catalogue/taxonomyRouter.ts';
import { InMemoryUnitRepository } from './modules/core-distribution/catalogue/units/inMemoryRepository.ts';
import { UnitService } from './modules/core-distribution/catalogue/units/service.ts';
import { BatchBalanceProjectionService } from './modules/core-distribution/inventory/batchProjectionService.ts';
import type { ProductBatchRepository } from './modules/core-distribution/inventory/batchRepository.ts';
import { InMemoryBatchBalanceProjectionRepository } from './modules/core-distribution/inventory/inMemoryBatchProjectionRepository.ts';
import { InMemoryProductBatchRepository } from './modules/core-distribution/inventory/inMemoryBatchRepository.ts';
import { InMemoryStockBalanceProjectionRepository } from './modules/core-distribution/inventory/inMemoryProjectionRepository.ts';
import { InMemoryStockLedgerRepository } from './modules/core-distribution/inventory/inMemoryRepository.ts';
import { StockBalanceProjectionService } from './modules/core-distribution/inventory/projectionService.ts';
import type { StockLedgerRepository } from './modules/core-distribution/inventory/repository.ts';
import { createInventoryRouter } from './modules/core-distribution/inventory/router.ts';
import { StockLedgerService } from './modules/core-distribution/inventory/service.ts';
import { InMemoryWarehouseRepository } from './modules/core-distribution/inventory/inMemoryWarehouseRepository.ts';
import type { WarehouseAvailabilityPlanningService } from './modules/core-distribution/inventory/warehouseAvailabilityPlanning.ts';
import {
  InMemoryWarehouseStockProjectionStore,
  WarehouseStockProjectionService,
} from './modules/core-distribution/inventory/warehouseProjection.ts';
import { WarehouseRegistryService } from './modules/core-distribution/inventory/warehouseRegistryService.ts';
import type { WarehouseRepository } from './modules/core-distribution/inventory/warehouseRepository.ts';
import {
  createWarehouseRouter,
  type WarehouseAccessResolver,
} from './modules/core-distribution/inventory/warehouseRouter.ts';
import {
  createDistributionSecurityRouter,
  type DistributionAuditSink,
} from './modules/core-distribution/inventory/distributionSecurityRouter.ts';
import {
  createIntelligenceSecurityRouter,
  type IntelligenceAuditSink,
} from './modules/operational-intelligence/intelligenceSecurityRouter.ts';
import {
  createCostIntelligenceSecurityRouter,
  type CostIntelligenceAuditSink,
} from './modules/operational-intelligence/costIntelligenceSecurityRouter.ts';
import type { WarehouseLifecycleStatus } from '../src/shared/warehouse.ts';
import { DOMAIN_MODULES } from './modules/index.ts';
import { createHealthRouter } from './routes/health.ts';
import { createSalesCommandCentreRouter } from './sales/salesCommandCentreRouter.ts';

export interface CreateApiAppOptions {
  readonly catalogueService?: ProductCatalogueService;
  readonly categoryService?: CategoryService;
  readonly unitService?: UnitService;
  readonly packagingService?: PackagingService;
  readonly barcodeService?: BarcodeService;
  readonly stockLedgerService?: StockLedgerService;
  readonly stockLedgerRepository?: StockLedgerRepository;
  readonly stockBalanceProjectionService?: StockBalanceProjectionService;
  readonly batchRepository?: ProductBatchRepository;
  readonly batchProjectionService?: BatchBalanceProjectionService;
  readonly warehouseRepository?: WarehouseRepository;
  readonly warehouseRegistryService?: WarehouseRegistryService;
  readonly warehouseProjectionStore?: InMemoryWarehouseStockProjectionStore;
  readonly warehouseProjectionService?: WarehouseStockProjectionService;
  readonly warehouseAvailabilityPlanningService?: WarehouseAvailabilityPlanningService;
  readonly resolvePrincipal?: PrincipalResolver;
  readonly resolveWarehouseAccess?: WarehouseAccessResolver;
  readonly initialWarehouseStatus?: WarehouseLifecycleStatus;
  readonly catalogueIdempotencyStore?: InMemoryIdempotencyStore;
  readonly warehouseIdempotencyStore?: InMemoryIdempotencyStore;
  readonly warehouseClock?: () => string;
  readonly distributionAuditSink?: DistributionAuditSink;
  readonly distributionClock?: () => string;
  readonly intelligenceAuditSink?: IntelligenceAuditSink;
  readonly intelligenceClock?: () => string;
  readonly costIntelligenceAuditSink?: CostIntelligenceAuditSink;
  readonly costIntelligenceClock?: () => string;
}

export function createApiApp(env: ServerEnvConfig, options: CreateApiAppOptions = {}): Express {
  const app = express();

  app.disable('x-powered-by');

  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    next();
  });

  app.use(express.json({ limit: '100kb' }));
  app.use(attachRequestContext);
  app.use('/api', createCorsMiddleware(env.allowedOrigins));

  // Health & foundation contract endpoints
  app.use('/api', createHealthRouter(env));

  // Default explicitly NON-PRODUCTION in-memory repositories wired with cross-domain guards
  const defaultProductRepo = new InMemoryProductRepository();
  const defaultCategoryRepo = new InMemoryCategoryRepository();
  const defaultUnitRepo = new InMemoryUnitRepository();
  const defaultPackagingRepo = new InMemoryProductPackagingRepository();
  const defaultBarcodeRepo = new InMemoryProductBarcodeRepository();

  // P3.1.3 Product Catalogue REST APIs (fails closed with 401 until verified auth is wired)
  const catalogueService =
    options.catalogueService ??
    new ProductCatalogueService({
      repository: defaultProductRepo,
      categoryRepository: defaultCategoryRepo,
      eventBus: domainEventBus,
    });

  // P3.2.7 Taxonomy REST APIs (Categories, Units/Conversions, Packaging, Barcodes)
  const categoryService =
    options.categoryService ??
    new CategoryService({
      repository: defaultCategoryRepo,
      hasActiveProducts: createProductCategoryReferenceChecker(defaultProductRepo),
      eventBus: domainEventBus,
    });
  const unitService =
    options.unitService ??
    new UnitService({
      repository: defaultUnitRepo,
      eventBus: domainEventBus,
      hasActiveReferences: createPackagingUnitReferenceChecker(defaultPackagingRepo),
    });
  const packagingService =
    options.packagingService ??
    new PackagingService({
      repository: defaultPackagingRepo,
      productRepository: defaultProductRepo,
      unitRepository: defaultUnitRepo,
      eventBus: domainEventBus,
      hasActiveReferences: createBarcodePackagingReferenceChecker(defaultBarcodeRepo),
    });
  const barcodeService =
    options.barcodeService ??
    new BarcodeService({
      repository: defaultBarcodeRepo,
      productRepository: defaultProductRepo,
      packagingRepository: defaultPackagingRepo,
      eventBus: domainEventBus,
    });

  app.use(
    '/api/catalogue',
    createCatalogueRouter({
      service: catalogueService,
      resolvePrincipal: options.resolvePrincipal,
      idempotencyStore: options.catalogueIdempotencyStore,
    }),
  );

  app.use(
    '/api/catalogue',
    createTaxonomyRouter({
      categoryService,
      unitService,
      packagingService,
      barcodeService,
      resolvePrincipal: options.resolvePrincipal,
    }),
  );

  // P3.3.5 / P3.4.7 Inventory & Batch Core REST APIs (fails closed with 401 until verified auth is wired)
  const defaultLedgerRepo = new InMemoryStockLedgerRepository();
  const defaultProjectionRepo = new InMemoryStockBalanceProjectionRepository();
  const defaultBatchRepo = new InMemoryProductBatchRepository();
  const defaultBatchProjectionRepo = new InMemoryBatchBalanceProjectionRepository();
  const batchRepository = options.batchRepository ?? defaultBatchRepo;
  const stockLedgerService =
    options.stockLedgerService ??
    new StockLedgerService({
      repository: defaultLedgerRepo,
      productRepository: defaultProductRepo,
      batchRepository,
      baseUnitResolver: {
        async resolveProductBaseUnit(tenantId, productId) {
          const baseUnitId = await defaultPackagingRepo.getProductBaseUnitId(tenantId, productId);
          if (!baseUnitId) return null;
          return {
            tenantId,
            productId,
            baseUnitId,
            source: 'packaging_anchor',
          };
        },
      },
      eventBus: domainEventBus,
    });
  const stockBalanceProjectionService =
    options.stockBalanceProjectionService ??
    new StockBalanceProjectionService({
      ledgerRepository: defaultLedgerRepo,
      projectionRepository: defaultProjectionRepo,
    });
  const batchProjectionService =
    options.batchProjectionService ??
    new BatchBalanceProjectionService({
      ledgerRepository: defaultLedgerRepo,
      projectionRepository: defaultBatchProjectionRepo,
      batchRepository,
      productProjectionRepository: defaultProjectionRepo,
    });

  app.use(
    '/api/inventory',
    createInventoryRouter({
      ledgerService: stockLedgerService,
      projectionService: stockBalanceProjectionService,
      batchRepository,
      batchProjectionService,
      resolvePrincipal: options.resolvePrincipal,
    }),
  );

  // P3.6.7 Warehouse API (fails closed: 401 without verified principal, 403 without warehouse access resolver, 501 without explicit initial status)
  const warehouseLedgerRepo = options.stockLedgerRepository ?? defaultLedgerRepo;
  const warehouseRepository = options.warehouseRepository ?? new InMemoryWarehouseRepository();
  const warehouseRegistryService =
    options.warehouseRegistryService ?? new WarehouseRegistryService(warehouseRepository);
  const warehouseProjectionStore =
    options.warehouseProjectionStore ?? new InMemoryWarehouseStockProjectionStore();
  const warehouseProjectionService =
    options.warehouseProjectionService ??
    new WarehouseStockProjectionService({
      ledgerRepository: warehouseLedgerRepo,
      store: warehouseProjectionStore,
    });

  app.use(
    '/api/warehouses',
    createWarehouseRouter({
      registryService: warehouseRegistryService,
      warehouseRepository,
      projectionStore: warehouseProjectionStore,
      projectionService: warehouseProjectionService,
      ledgerRepository: warehouseLedgerRepo,
      availabilityPlanningService: options.warehouseAvailabilityPlanningService,
      resolvePrincipal: options.resolvePrincipal,
      resolveWarehouseAccess: options.resolveWarehouseAccess,
      initialWarehouseStatus: options.initialWarehouseStatus,
      idempotencyStore: options.warehouseIdempotencyStore,
      clock: options.warehouseClock,
    }),
  );

  // P3.7.10 Secure Distribution API (fails closed: 401 without verified principal, 403 without warehouse access resolver, 403 on blocked mutations)
  app.use(
    '/api/distribution',
    createDistributionSecurityRouter({
      resolvePrincipal: options.resolvePrincipal,
      resolveWarehouseAccess: options.resolveWarehouseAccess,
      auditSink: options.distributionAuditSink,
      clock: options.distributionClock,
    }),
  );

  // P3.8.10 Secure Read-Only Intelligence & Insight Lifecycle API (fails closed: 401 unauth, 403 without MW-GAP-10 resolver, 501 unbacked reads, 403 blocked mutations)
  app.use(
    '/api/intelligence',
    createIntelligenceSecurityRouter({
      resolvePrincipal: options.resolvePrincipal,
      resolveWarehouseAccess: options.resolveWarehouseAccess,
      auditSink: options.intelligenceAuditSink,
      clock: options.intelligenceClock,
    }),
  );

  // P3.9.11 Secure Read-Only Cost Intelligence API (fails closed: 401 unauth, 403 without MW-GAP-10 resolver, 501 unbacked reads, 403 blocked mutations/activation)
  app.use(
    '/api/cost-intelligence',
    createCostIntelligenceSecurityRouter({
      resolvePrincipal: options.resolvePrincipal,
      resolveWarehouseAccess: options.resolveWarehouseAccess,
      auditSink: options.costIntelligenceAuditSink,
      clock: options.costIntelligenceClock,
    }),
  );

  // P6.17 Read-Only Distributor Sales Command Centre API (fails closed: 401 unauth, 403 without ORDER_READ, 501 unbacked live reads, 405 mutating methods)
  app.use(
    '/api/sales-command-centre',
    createSalesCommandCentreRouter({
      resolvePrincipal: options.resolvePrincipal,
    }),
  );

  // Explicit Phase 2 domain boundaries
  for (const mod of DOMAIN_MODULES) {
    app.use(`${API_BASE_PATH}/${mod.manifest.id}`, mod.router);
  }

  // API-scoped 404 envelope
  app.use('/api', apiNotFoundHandler);

  // Centralized sanitized error envelope
  app.use(globalErrorHandler);

  return app;
}
