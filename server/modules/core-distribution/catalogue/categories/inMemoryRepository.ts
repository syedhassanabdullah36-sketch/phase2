/**
 * EXPLICITLY NON-PRODUCTION in-memory CategoryRepository adapter.
 *
 * Intended strictly for isolated development and automated testing while
 * PostgreSQL schemas and drivers await main-project reconciliation.
 *
 * LIMITATIONS:
 * - Single-process ephemeral storage only (lost on restart).
 * - Does NOT provide ACID transactions, multi-process uniqueness locking,
 *   concurrent hierarchy cycle locking, durable outbox guarantees, or RLS.
 */

import type { CategoryId } from '../../../../../src/shared/catalogue.ts';
import {
  TaxonomyError,
  TaxonomyErrorCode,
  TaxonomyLifecycleStatus,
  type CategoryRecord,
  type TaxonomyHistoryEntry,
} from '../../../../../src/shared/catalogueTaxonomy.ts';
import type { TenantId } from '../../../../../src/shared/security.ts';
import type {
  CategoryListFilter,
  CategoryListResult,
  CategoryRepository,
} from './repository.ts';

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;

function cloneRecord(record: CategoryRecord): CategoryRecord {
  return Object.freeze({ ...record });
}

function cloneHistoryEntry(entry: TaxonomyHistoryEntry): TaxonomyHistoryEntry {
  return Object.freeze({
    ...entry,
    changes: Object.freeze(entry.changes.map((c) => Object.freeze({ ...c }))),
  });
}

export class InMemoryCategoryRepository implements CategoryRepository {
  readonly isNonProductionAdapter = true as const;

  private readonly categoriesByTenant = new Map<TenantId, Map<CategoryId, CategoryRecord>>();
  private readonly codeIndexByTenant = new Map<TenantId, Map<string, CategoryId>>();
  private readonly historyByTenant = new Map<TenantId, Map<CategoryId, TaxonomyHistoryEntry[]>>();

  private getTenantCategories(tenantId: TenantId): Map<CategoryId, CategoryRecord> {
    let map = this.categoriesByTenant.get(tenantId);
    if (!map) {
      map = new Map<CategoryId, CategoryRecord>();
      this.categoriesByTenant.set(tenantId, map);
    }
    return map;
  }

  private getTenantCodeIndex(tenantId: TenantId): Map<string, CategoryId> {
    let map = this.codeIndexByTenant.get(tenantId);
    if (!map) {
      map = new Map<string, CategoryId>();
      this.codeIndexByTenant.set(tenantId, map);
    }
    return map;
  }

  private getTenantHistory(tenantId: TenantId): Map<CategoryId, TaxonomyHistoryEntry[]> {
    let map = this.historyByTenant.get(tenantId);
    if (!map) {
      map = new Map<CategoryId, TaxonomyHistoryEntry[]>();
      this.historyByTenant.set(tenantId, map);
    }
    return map;
  }

  async create(record: CategoryRecord): Promise<CategoryRecord> {
    const categories = this.getTenantCategories(record.tenantId);
    const codeIndex = this.getTenantCodeIndex(record.tenantId);

    if (codeIndex.has(record.code)) {
      throw new TaxonomyError(
        TaxonomyErrorCode.DuplicateCode,
        `Category code "${record.code}" already exists in tenant "${record.tenantId}".`,
        { code: record.code },
      );
    }

    const stored = cloneRecord(record);
    categories.set(stored.id, stored);
    codeIndex.set(stored.code, stored.id);
    return cloneRecord(stored);
  }

  async getById(tenantId: TenantId, id: CategoryId): Promise<CategoryRecord | null> {
    const stored = this.categoriesByTenant.get(tenantId)?.get(id);
    return stored ? cloneRecord(stored) : null;
  }

  async getByCode(tenantId: TenantId, normalizedCode: string): Promise<CategoryRecord | null> {
    const id = this.codeIndexByTenant.get(tenantId)?.get(normalizedCode);
    if (!id) {
      return null;
    }
    return this.getById(tenantId, id);
  }

  async list(tenantId: TenantId, filter: CategoryListFilter = {}): Promise<CategoryListResult> {
    const tenantMap = this.categoriesByTenant.get(tenantId);
    const allItems = tenantMap ? Array.from(tenantMap.values()) : [];
    const normalizedSearch = filter.search?.trim().toLowerCase() ?? '';

    const filtered = allItems.filter((item) => {
      if (filter.lifecycleStatus && item.lifecycleStatus !== filter.lifecycleStatus) {
        return false;
      }
      if ('parentId' in filter && filter.parentId !== undefined && item.parentId !== filter.parentId) {
        return false;
      }
      if (normalizedSearch.length > 0) {
        const matchesCode = item.code.toLowerCase().includes(normalizedSearch);
        const matchesEn = item.nameEn.toLowerCase().includes(normalizedSearch);
        const matchesUr = item.nameUr.toLowerCase().includes(normalizedSearch);
        if (!matchesCode && !matchesEn && !matchesUr) {
          return false;
        }
      }
      return true;
    });

    filtered.sort((a, b) => a.code.localeCompare(b.code));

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

  async listChildren(
    tenantId: TenantId,
    parentId: CategoryId | null,
  ): Promise<readonly CategoryRecord[]> {
    const tenantMap = this.categoriesByTenant.get(tenantId);
    if (!tenantMap) {
      return [];
    }
    const children: CategoryRecord[] = [];
    for (const item of tenantMap.values()) {
      if (item.parentId === parentId) {
        children.push(cloneRecord(item));
      }
    }
    children.sort((a, b) => a.code.localeCompare(b.code));
    return children;
  }

  async hasActiveChildren(tenantId: TenantId, categoryId: CategoryId): Promise<boolean> {
    const tenantMap = this.categoriesByTenant.get(tenantId);
    if (!tenantMap) {
      return false;
    }
    for (const item of tenantMap.values()) {
      if (
        item.parentId === categoryId &&
        item.lifecycleStatus === TaxonomyLifecycleStatus.Active
      ) {
        return true;
      }
    }
    return false;
  }

  async update(
    tenantId: TenantId,
    id: CategoryId,
    expectedVersion: number,
    nextRecord: CategoryRecord,
  ): Promise<CategoryRecord> {
    if (nextRecord.tenantId !== tenantId || nextRecord.id !== id) {
      throw new TaxonomyError(
        TaxonomyErrorCode.TenantMismatch,
        'Update record identity does not match tenant/category scope.',
      );
    }

    const categories = this.getTenantCategories(tenantId);
    const existing = categories.get(id);
    if (!existing) {
      throw new TaxonomyError(
        TaxonomyErrorCode.NotFound,
        `Category "${id}" was not found in tenant scope.`,
      );
    }

    if (existing.version !== expectedVersion) {
      throw new TaxonomyError(
        TaxonomyErrorCode.VersionConflict,
        `Expected version ${expectedVersion}, but current version is ${existing.version}.`,
        { expectedVersion, currentVersion: existing.version },
      );
    }

    const codeIndex = this.getTenantCodeIndex(tenantId);
    if (nextRecord.code !== existing.code) {
      const collidingId = codeIndex.get(nextRecord.code);
      if (collidingId && collidingId !== id) {
        throw new TaxonomyError(
          TaxonomyErrorCode.DuplicateCode,
          `Category code "${nextRecord.code}" already exists in tenant "${tenantId}".`,
          { code: nextRecord.code },
        );
      }
      codeIndex.delete(existing.code);
      codeIndex.set(nextRecord.code, id);
    }

    const stored = cloneRecord(nextRecord);
    categories.set(id, stored);
    return cloneRecord(stored);
  }

  async archive(
    tenantId: TenantId,
    id: CategoryId,
    expectedVersion: number,
    archivedRecord: CategoryRecord,
  ): Promise<CategoryRecord> {
    // Non-destructive state transition preserving record and full audit history.
    return this.update(tenantId, id, expectedVersion, archivedRecord);
  }

  async appendHistory(entry: TaxonomyHistoryEntry): Promise<TaxonomyHistoryEntry> {
    const tenantHistory = this.getTenantHistory(entry.tenantId);
    const list = tenantHistory.get(entry.entityId as CategoryId) ?? [];
    const stored = cloneHistoryEntry(entry);
    list.push(stored);
    tenantHistory.set(entry.entityId as CategoryId, list);
    return cloneHistoryEntry(stored);
  }

  async getHistory(
    tenantId: TenantId,
    categoryId: CategoryId,
  ): Promise<readonly TaxonomyHistoryEntry[]> {
    const list = this.historyByTenant.get(tenantId)?.get(categoryId) ?? [];
    return list.map(cloneHistoryEntry);
  }
}
