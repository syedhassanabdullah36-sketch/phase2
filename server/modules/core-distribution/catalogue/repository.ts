/**
 * Database-independent ProductRepository port interface.
 *
 * Future PostgreSQL/Drizzle adapters MUST enforce:
 * - Tenant isolation on every query (plus PostgreSQL RLS once reconciled)
 * - Unique constraint on (tenant_id, sku)
 * - Atomic optimistic concurrency via WHERE id = $1 AND tenant_id = $2 AND version = $3
 * - Append-only history storage (no destructive delete on deactivation)
 */

import type {
  ProductHistoryEntry,
  ProductId,
  ProductListFilter,
  ProductListResult,
  ProductRecord,
} from '../../../../src/shared/catalogue.ts';
import type { TenantId } from '../../../../src/shared/security.ts';

export interface ProductRepository {
  create(record: ProductRecord): Promise<ProductRecord>;
  getById(tenantId: TenantId, id: ProductId): Promise<ProductRecord | null>;
  getBySku(tenantId: TenantId, normalizedSku: string): Promise<ProductRecord | null>;
  list(tenantId: TenantId, filter?: ProductListFilter): Promise<ProductListResult>;
  update(
    tenantId: TenantId,
    id: ProductId,
    expectedVersion: number,
    nextRecord: ProductRecord,
  ): Promise<ProductRecord>;
  deactivate(
    tenantId: TenantId,
    id: ProductId,
    expectedVersion: number,
    deactivatedRecord: ProductRecord,
  ): Promise<ProductRecord>;
  appendHistory(entry: ProductHistoryEntry): Promise<ProductHistoryEntry>;
  getHistory(tenantId: TenantId, productId: ProductId): Promise<readonly ProductHistoryEntry[]>;
}
