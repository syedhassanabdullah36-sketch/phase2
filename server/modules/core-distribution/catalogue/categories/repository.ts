/**
 * Database-independent CategoryRepository port interface.
 *
 * Future PostgreSQL/Drizzle adapters MUST enforce:
 * - Tenant isolation on every query (plus PostgreSQL RLS once reconciled)
 * - Unique constraint on (tenant_id, code)
 * - Composite FK (tenant_id, parent_id) -> (tenant_id, id) preventing cross-tenant parenting
 * - Row/advisory locking against concurrent hierarchy reparenting cycles
 * - Atomic optimistic concurrency via WHERE id = $1 AND tenant_id = $2 AND version = $3
 * - Append-only history storage (no destructive delete on archive)
 */

import type { CategoryId } from '../../../../../src/shared/catalogue.ts';
import type {
  CategoryRecord,
  TaxonomyHistoryEntry,
  TaxonomyLifecycleStatus,
} from '../../../../../src/shared/catalogueTaxonomy.ts';
import type { TenantId } from '../../../../../src/shared/security.ts';

export interface CategoryListFilter {
  readonly search?: string;
  readonly lifecycleStatus?: TaxonomyLifecycleStatus;
  /** Pass `null` to list root categories only; omit/`undefined` for all depths. */
  readonly parentId?: CategoryId | null;
  readonly limit?: number;
  readonly offset?: number;
}

export interface CategoryListResult {
  readonly items: readonly CategoryRecord[];
  readonly total: number;
  readonly limit: number;
  readonly offset: number;
}

export interface CategoryRepository {
  create(record: CategoryRecord): Promise<CategoryRecord>;
  getById(tenantId: TenantId, id: CategoryId): Promise<CategoryRecord | null>;
  getByCode(tenantId: TenantId, normalizedCode: string): Promise<CategoryRecord | null>;
  list(tenantId: TenantId, filter?: CategoryListFilter): Promise<CategoryListResult>;
  listChildren(tenantId: TenantId, parentId: CategoryId | null): Promise<readonly CategoryRecord[]>;
  hasActiveChildren(tenantId: TenantId, categoryId: CategoryId): Promise<boolean>;
  update(
    tenantId: TenantId,
    id: CategoryId,
    expectedVersion: number,
    nextRecord: CategoryRecord,
  ): Promise<CategoryRecord>;
  archive(
    tenantId: TenantId,
    id: CategoryId,
    expectedVersion: number,
    archivedRecord: CategoryRecord,
  ): Promise<CategoryRecord>;
  appendHistory(entry: TaxonomyHistoryEntry): Promise<TaxonomyHistoryEntry>;
  getHistory(tenantId: TenantId, categoryId: CategoryId): Promise<readonly TaxonomyHistoryEntry[]>;
}
