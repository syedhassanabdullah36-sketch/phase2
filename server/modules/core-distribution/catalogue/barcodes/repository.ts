/**
 * Database-independent ProductBarcodeRepository port interface.
 *
 * Future PostgreSQL/Drizzle adapters MUST enforce:
 * - Tenant isolation on every query (plus PostgreSQL RLS once reconciled)
 * - Tenant-wide UNIQUE constraint on (tenant_id, value) across ALL products,
 *   packaging configs, symbologies, and lifecycle states (never recycled)
 * - Composite FKs (tenant_id, product_id) and (tenant_id, packaging_id)
 * - Partial UNIQUE index for at most ONE active primary barcode per
 *   (tenant_id, packaging_id) WHERE lifecycle_status = 'active' AND is_primary = true
 * - Atomic optimistic concurrency via WHERE id = $1 AND tenant_id = $2 AND version = $3
 * - Append-only history storage (no physical delete or identity recycling)
 */

import type { ProductId } from '../../../../../src/shared/catalogue.ts';
import type {
  BarcodeId,
  BarcodeSymbology,
  PackagingId,
  ProductBarcodeRecord,
  TaxonomyHistoryEntry,
  TaxonomyLifecycleStatus,
} from '../../../../../src/shared/catalogueTaxonomy.ts';
import type { TenantId } from '../../../../../src/shared/security.ts';

export interface BarcodeListFilter {
  readonly productId?: ProductId;
  readonly packagingId?: PackagingId;
  readonly symbology?: BarcodeSymbology;
  readonly lifecycleStatus?: TaxonomyLifecycleStatus;
  readonly isPrimary?: boolean;
  readonly search?: string;
  readonly limit?: number;
  readonly offset?: number;
}

export interface BarcodeListResult {
  readonly items: readonly ProductBarcodeRecord[];
  readonly total: number;
  readonly limit: number;
  readonly offset: number;
}

export interface ProductBarcodeRepository {
  create(record: ProductBarcodeRecord): Promise<ProductBarcodeRecord>;
  getById(tenantId: TenantId, id: BarcodeId): Promise<ProductBarcodeRecord | null>;
  /**
   * Tenant-wide canonical barcode lookup across ALL products, packaging
   * configurations, symbologies, and lifecycle states.
   */
  getByCanonicalValue(
    tenantId: TenantId,
    canonicalValue: string,
  ): Promise<ProductBarcodeRecord | null>;
  list(tenantId: TenantId, filter?: BarcodeListFilter): Promise<BarcodeListResult>;
  listByPackaging(
    tenantId: TenantId,
    packagingId: PackagingId,
  ): Promise<readonly ProductBarcodeRecord[]>;
  hasActivePackagingReference(tenantId: TenantId, packagingId: PackagingId): Promise<boolean>;
  update(
    tenantId: TenantId,
    id: BarcodeId,
    expectedVersion: number,
    nextRecord: ProductBarcodeRecord,
  ): Promise<ProductBarcodeRecord>;
  deactivate(
    tenantId: TenantId,
    id: BarcodeId,
    expectedVersion: number,
    deactivatedRecord: ProductBarcodeRecord,
  ): Promise<ProductBarcodeRecord>;
  reactivate(
    tenantId: TenantId,
    id: BarcodeId,
    expectedVersion: number,
    reactivatedRecord: ProductBarcodeRecord,
  ): Promise<ProductBarcodeRecord>;
  appendHistory(entry: TaxonomyHistoryEntry): Promise<TaxonomyHistoryEntry>;
  getHistory(tenantId: TenantId, barcodeId: BarcodeId): Promise<readonly TaxonomyHistoryEntry[]>;
}
