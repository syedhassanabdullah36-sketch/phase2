/**
 * EXPLICITLY NON-PRODUCTION in-memory ProductRepository adapter.
 *
 * Intended strictly for isolated development and automated testing while
 * PostgreSQL schemas and drivers await main-project reconciliation.
 *
 * LIMITATIONS:
 * - Single-process ephemeral storage only (lost on restart).
 * - Does NOT provide database ACID transactions, multi-process uniqueness
 *   locking, durable outbox guarantees, or PostgreSQL RLS enforcement.
 */

import {
  CatalogueError,
  CatalogueErrorCode,
  type ProductHistoryEntry,
  type ProductId,
  type ProductListFilter,
  type ProductListResult,
  type ProductRecord,
} from '../../../../src/shared/catalogue.ts';
import type { TenantId } from '../../../../src/shared/security.ts';
import type { ProductRepository } from './repository.ts';

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;

function cloneRecord(record: ProductRecord): ProductRecord {
  return Object.freeze({ ...record });
}

function cloneHistoryEntry(entry: ProductHistoryEntry): ProductHistoryEntry {
  return Object.freeze({
    ...entry,
    changes: Object.freeze(entry.changes.map((c) => Object.freeze({ ...c }))),
  });
}

export class InMemoryProductRepository implements ProductRepository {
  readonly isNonProductionAdapter = true as const;

  private readonly productsByTenant = new Map<TenantId, Map<ProductId, ProductRecord>>();
  private readonly skuIndexByTenant = new Map<TenantId, Map<string, ProductId>>();
  private readonly historyByTenant = new Map<TenantId, Map<ProductId, ProductHistoryEntry[]>>();

  private getTenantProducts(tenantId: TenantId): Map<ProductId, ProductRecord> {
    let map = this.productsByTenant.get(tenantId);
    if (!map) {
      map = new Map<ProductId, ProductRecord>();
      this.productsByTenant.set(tenantId, map);
    }
    return map;
  }

  private getTenantSkuIndex(tenantId: TenantId): Map<string, ProductId> {
    let map = this.skuIndexByTenant.get(tenantId);
    if (!map) {
      map = new Map<string, ProductId>();
      this.skuIndexByTenant.set(tenantId, map);
    }
    return map;
  }

  private getTenantHistory(tenantId: TenantId): Map<ProductId, ProductHistoryEntry[]> {
    let map = this.historyByTenant.get(tenantId);
    if (!map) {
      map = new Map<ProductId, ProductHistoryEntry[]>();
      this.historyByTenant.set(tenantId, map);
    }
    return map;
  }

  async create(record: ProductRecord): Promise<ProductRecord> {
    const products = this.getTenantProducts(record.tenantId);
    const skuIndex = this.getTenantSkuIndex(record.tenantId);

    if (skuIndex.has(record.sku)) {
      throw new CatalogueError(
        CatalogueErrorCode.DuplicateSku,
        `SKU "${record.sku}" already exists in tenant "${record.tenantId}".`,
        { sku: record.sku },
      );
    }

    const stored = cloneRecord(record);
    products.set(stored.id, stored);
    skuIndex.set(stored.sku, stored.id);
    return cloneRecord(stored);
  }

  async getById(tenantId: TenantId, id: ProductId): Promise<ProductRecord | null> {
    const stored = this.productsByTenant.get(tenantId)?.get(id);
    return stored ? cloneRecord(stored) : null;
  }

  async getBySku(tenantId: TenantId, normalizedSku: string): Promise<ProductRecord | null> {
    const productId = this.skuIndexByTenant.get(tenantId)?.get(normalizedSku);
    if (!productId) {
      return null;
    }
    return this.getById(tenantId, productId);
  }

  async list(tenantId: TenantId, filter: ProductListFilter = {}): Promise<ProductListResult> {
    const tenantMap = this.productsByTenant.get(tenantId);
    const allItems = tenantMap ? Array.from(tenantMap.values()) : [];

    const normalizedSearch = filter.search?.trim().toLowerCase() ?? '';

    const filtered = allItems.filter((item) => {
      if (filter.lifecycleStatus && item.lifecycleStatus !== filter.lifecycleStatus) {
        return false;
      }
      if (filter.classification && item.classification !== filter.classification) {
        return false;
      }
      if (filter.brandId && item.brandId !== filter.brandId) {
        return false;
      }
      if (filter.categoryId && item.categoryId !== filter.categoryId) {
        return false;
      }
      if (filter.principalId && item.principalId !== filter.principalId) {
        return false;
      }
      if (filter.supplierId && item.supplierId !== filter.supplierId) {
        return false;
      }
      if (normalizedSearch.length > 0) {
        const matchesSku = item.sku.toLowerCase().includes(normalizedSearch);
        const matchesEn = item.nameEn.toLowerCase().includes(normalizedSearch);
        const matchesUr = item.nameUr.toLowerCase().includes(normalizedSearch);
        if (!matchesSku && !matchesEn && !matchesUr) {
          return false;
        }
      }
      return true;
    });

    filtered.sort((a, b) => a.sku.localeCompare(b.sku));

    const limit = Math.min(Math.max(1, filter.limit ?? DEFAULT_LIMIT), MAX_LIMIT);
    const offset = Math.max(0, filter.offset ?? 0);
    const page = filtered.slice(offset, offset + limit).map(cloneRecord);

    return {
      items: page,
      total: filtered.length,
      limit,
      offset,
    };
  }

  async update(
    tenantId: TenantId,
    id: ProductId,
    expectedVersion: number,
    nextRecord: ProductRecord,
  ): Promise<ProductRecord> {
    if (nextRecord.tenantId !== tenantId || nextRecord.id !== id) {
      throw new CatalogueError(
        CatalogueErrorCode.TenantMismatch,
        'Update record identity does not match tenant/product scope.',
      );
    }

    const products = this.getTenantProducts(tenantId);
    const existing = products.get(id);
    if (!existing) {
      throw new CatalogueError(
        CatalogueErrorCode.NotFound,
        `Product "${id}" was not found in tenant scope.`,
      );
    }

    if (existing.version !== expectedVersion) {
      throw new CatalogueError(
        CatalogueErrorCode.VersionConflict,
        `Expected version ${expectedVersion}, but current version is ${existing.version}.`,
        { expectedVersion, currentVersion: existing.version },
      );
    }

    const skuIndex = this.getTenantSkuIndex(tenantId);
    if (nextRecord.sku !== existing.sku) {
      const collidingId = skuIndex.get(nextRecord.sku);
      if (collidingId && collidingId !== id) {
        throw new CatalogueError(
          CatalogueErrorCode.DuplicateSku,
          `SKU "${nextRecord.sku}" already exists in tenant "${tenantId}".`,
          { sku: nextRecord.sku },
        );
      }
      skuIndex.delete(existing.sku);
      skuIndex.set(nextRecord.sku, id);
    }

    const stored = cloneRecord(nextRecord);
    products.set(id, stored);
    return cloneRecord(stored);
  }

  async deactivate(
    tenantId: TenantId,
    id: ProductId,
    expectedVersion: number,
    deactivatedRecord: ProductRecord,
  ): Promise<ProductRecord> {
    // Non-destructive state update preserving record and full audit history.
    return this.update(tenantId, id, expectedVersion, deactivatedRecord);
  }

  async appendHistory(entry: ProductHistoryEntry): Promise<ProductHistoryEntry> {
    const tenantHistory = this.getTenantHistory(entry.tenantId);
    const list = tenantHistory.get(entry.productId) ?? [];
    const stored = cloneHistoryEntry(entry);
    list.push(stored);
    tenantHistory.set(entry.productId, list);
    return cloneHistoryEntry(stored);
  }

  async getHistory(
    tenantId: TenantId,
    productId: ProductId,
  ): Promise<readonly ProductHistoryEntry[]> {
    const list = this.historyByTenant.get(tenantId)?.get(productId) ?? [];
    return list.map(cloneHistoryEntry);
  }
}
