/**
 * Database-independent ProductPackagingRepository port interface.
 *
 * Future PostgreSQL/Drizzle adapters MUST enforce:
 * - Tenant isolation on every query (plus PostgreSQL RLS once reconciled)
 * - Unique constraint on (tenant_id, product_id, code)
 * - Composite FKs (tenant_id, product_id), (tenant_id, unit_id), (tenant_id, base_unit_id)
 * - Partial unique indexes for active default stock/sales/purchase per (tenant_id, product_id)
 * - Consistent base_unit_id per (tenant_id, product_id)
 * - Atomic optimistic concurrency via WHERE id = $1 AND tenant_id = $2 AND version = $3
 * - Append-only history storage (no destructive delete on archive)
 */

import type { ProductId } from '../../../../../src/shared/catalogue.ts';
import type {
  PackagingId,
  ProductPackagingRecord,
  TaxonomyHistoryEntry,
  TaxonomyLifecycleStatus,
  UnitId,
} from '../../../../../src/shared/catalogueTaxonomy.ts';
import type { TenantId } from '../../../../../src/shared/security.ts';

export interface PackagingListFilter {
  readonly productId?: ProductId;
  readonly unitId?: UnitId;
  readonly lifecycleStatus?: TaxonomyLifecycleStatus;
  readonly search?: string;
  readonly limit?: number;
  readonly offset?: number;
}

export interface PackagingListResult {
  readonly items: readonly ProductPackagingRecord[];
  readonly total: number;
  readonly limit: number;
  readonly offset: number;
}

export interface ProductPackagingRepository {
  create(record: ProductPackagingRecord): Promise<ProductPackagingRecord>;
  getById(tenantId: TenantId, id: PackagingId): Promise<ProductPackagingRecord | null>;
  getByProductAndCode(
    tenantId: TenantId,
    productId: ProductId,
    normalizedCode: string,
  ): Promise<ProductPackagingRecord | null>;
  /** Return the authoritative base unit ID already anchored to a product's packaging history, if any. */
  getProductBaseUnitId(tenantId: TenantId, productId: ProductId): Promise<UnitId | null>;
  list(tenantId: TenantId, filter?: PackagingListFilter): Promise<PackagingListResult>;
  listByProduct(tenantId: TenantId, productId: ProductId): Promise<readonly ProductPackagingRecord[]>;
  hasActiveChildren(tenantId: TenantId, packagingId: PackagingId): Promise<boolean>;
  hasActiveUnitReference(tenantId: TenantId, unitId: UnitId): Promise<boolean>;
  update(
    tenantId: TenantId,
    id: PackagingId,
    expectedVersion: number,
    nextRecord: ProductPackagingRecord,
  ): Promise<ProductPackagingRecord>;
  archive(
    tenantId: TenantId,
    id: PackagingId,
    expectedVersion: number,
    archivedRecord: ProductPackagingRecord,
  ): Promise<ProductPackagingRecord>;
  appendHistory(entry: TaxonomyHistoryEntry): Promise<TaxonomyHistoryEntry>;
  getHistory(tenantId: TenantId, packagingId: PackagingId): Promise<readonly TaxonomyHistoryEntry[]>;
}
