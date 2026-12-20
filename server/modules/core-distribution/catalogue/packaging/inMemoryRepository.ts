/**
 * EXPLICITLY NON-PRODUCTION in-memory ProductPackagingRepository adapter.
 *
 * Intended strictly for isolated development and automated testing while
 * PostgreSQL schemas and drivers await main-project reconciliation.
 *
 * LIMITATIONS:
 * - Single-process ephemeral storage only (lost on restart).
 * - Does NOT provide ACID transactions, multi-process uniqueness locking,
 *   partial unique index enforcement, durable outbox guarantees, or RLS.
 */

import type { ProductId } from '../../../../../src/shared/catalogue.ts';
import {
  TaxonomyError,
  TaxonomyErrorCode,
  TaxonomyLifecycleStatus,
  type PackagingId,
  type ProductPackagingRecord,
  type TaxonomyHistoryEntry,
  type UnitId,
} from '../../../../../src/shared/catalogueTaxonomy.ts';
import type { TenantId } from '../../../../../src/shared/security.ts';
import type {
  PackagingListFilter,
  PackagingListResult,
  ProductPackagingRepository,
} from './repository.ts';

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;

function clonePackaging(record: ProductPackagingRecord): ProductPackagingRecord {
  return Object.freeze({
    ...record,
    baseQtyPerPackage: Object.freeze({ ...record.baseQtyPerPackage }),
  });
}

function cloneHistoryEntry(entry: TaxonomyHistoryEntry): TaxonomyHistoryEntry {
  return Object.freeze({
    ...entry,
    changes: Object.freeze(entry.changes.map((c) => Object.freeze({ ...c }))),
  });
}

function productCodeKey(productId: ProductId, code: string): string {
  return JSON.stringify([productId, code]);
}

export class InMemoryProductPackagingRepository implements ProductPackagingRepository {
  readonly isNonProductionAdapter = true as const;

  private readonly byTenant = new Map<TenantId, Map<PackagingId, ProductPackagingRecord>>();
  private readonly codeIndexByTenant = new Map<TenantId, Map<string, PackagingId>>();
  private readonly productBaseUnitByTenant = new Map<TenantId, Map<ProductId, UnitId>>();
  private readonly historyByTenant = new Map<TenantId, Map<PackagingId, TaxonomyHistoryEntry[]>>();

  private getTenantMap(tenantId: TenantId): Map<PackagingId, ProductPackagingRecord> {
    let map = this.byTenant.get(tenantId);
    if (!map) {
      map = new Map<PackagingId, ProductPackagingRecord>();
      this.byTenant.set(tenantId, map);
    }
    return map;
  }

  private getTenantCodeIndex(tenantId: TenantId): Map<string, PackagingId> {
    let map = this.codeIndexByTenant.get(tenantId);
    if (!map) {
      map = new Map<string, PackagingId>();
      this.codeIndexByTenant.set(tenantId, map);
    }
    return map;
  }

  private getTenantBaseUnits(tenantId: TenantId): Map<ProductId, UnitId> {
    let map = this.productBaseUnitByTenant.get(tenantId);
    if (!map) {
      map = new Map<ProductId, UnitId>();
      this.productBaseUnitByTenant.set(tenantId, map);
    }
    return map;
  }

  private getTenantHistory(tenantId: TenantId): Map<PackagingId, TaxonomyHistoryEntry[]> {
    let map = this.historyByTenant.get(tenantId);
    if (!map) {
      map = new Map<PackagingId, TaxonomyHistoryEntry[]>();
      this.historyByTenant.set(tenantId, map);
    }
    return map;
  }

  private assertActiveDefaultsUnique(
    tenantId: TenantId,
    candidate: ProductPackagingRecord,
    excludeId?: PackagingId,
  ): void {
    if (candidate.lifecycleStatus !== TaxonomyLifecycleStatus.Active) {
      return;
    }
    const tenantMap = this.byTenant.get(tenantId);
    if (!tenantMap) {
      return;
    }
    for (const existing of tenantMap.values()) {
      if (
        existing.id === excludeId ||
        existing.productId !== candidate.productId ||
        existing.lifecycleStatus !== TaxonomyLifecycleStatus.Active
      ) {
        continue;
      }
      if (candidate.isDefaultStock && existing.isDefaultStock) {
        throw new TaxonomyError(
          TaxonomyErrorCode.PrimaryConflict,
          `Product "${candidate.productId}" already has active default stock packaging "${existing.code}".`,
          { role: 'stock', existingPackagingId: existing.id },
        );
      }
      if (candidate.isDefaultSales && existing.isDefaultSales) {
        throw new TaxonomyError(
          TaxonomyErrorCode.PrimaryConflict,
          `Product "${candidate.productId}" already has active default sales packaging "${existing.code}".`,
          { role: 'sales', existingPackagingId: existing.id },
        );
      }
      if (candidate.isDefaultPurchase && existing.isDefaultPurchase) {
        throw new TaxonomyError(
          TaxonomyErrorCode.PrimaryConflict,
          `Product "${candidate.productId}" already has active default purchase packaging "${existing.code}".`,
          { role: 'purchase', existingPackagingId: existing.id },
        );
      }
    }
  }

  async create(record: ProductPackagingRecord): Promise<ProductPackagingRecord> {
    const tenantMap = this.getTenantMap(record.tenantId);
    const codeIndex = this.getTenantCodeIndex(record.tenantId);
    const baseUnits = this.getTenantBaseUnits(record.tenantId);

    const codeKey = productCodeKey(record.productId, record.code);
    if (codeIndex.has(codeKey)) {
      throw new TaxonomyError(
        TaxonomyErrorCode.DuplicateCode,
        `Packaging code "${record.code}" already exists for product "${record.productId}".`,
        { productId: record.productId, code: record.code },
      );
    }

    const anchoredBaseUnit = baseUnits.get(record.productId);
    if (anchoredBaseUnit && anchoredBaseUnit !== record.baseUnitId) {
      throw new TaxonomyError(
        TaxonomyErrorCode.PrimaryConflict,
        `Product "${record.productId}" is already anchored to base unit "${anchoredBaseUnit}" and cannot use "${record.baseUnitId}".`,
        {
          productId: record.productId,
          expectedBaseUnitId: anchoredBaseUnit,
          providedBaseUnitId: record.baseUnitId,
        },
      );
    }

    this.assertActiveDefaultsUnique(record.tenantId, record);

    const stored = clonePackaging(record);
    tenantMap.set(stored.id, stored);
    codeIndex.set(codeKey, stored.id);
    if (!anchoredBaseUnit) {
      baseUnits.set(stored.productId, stored.baseUnitId);
    }
    return clonePackaging(stored);
  }

  async getById(tenantId: TenantId, id: PackagingId): Promise<ProductPackagingRecord | null> {
    const stored = this.byTenant.get(tenantId)?.get(id);
    return stored ? clonePackaging(stored) : null;
  }

  async getByProductAndCode(
    tenantId: TenantId,
    productId: ProductId,
    normalizedCode: string,
  ): Promise<ProductPackagingRecord | null> {
    const id = this.codeIndexByTenant.get(tenantId)?.get(productCodeKey(productId, normalizedCode));
    if (!id) {
      return null;
    }
    return this.getById(tenantId, id);
  }

  async getProductBaseUnitId(tenantId: TenantId, productId: ProductId): Promise<UnitId | null> {
    return this.productBaseUnitByTenant.get(tenantId)?.get(productId) ?? null;
  }

  async list(tenantId: TenantId, filter: PackagingListFilter = {}): Promise<PackagingListResult> {
    const tenantMap = this.byTenant.get(tenantId);
    const allItems = tenantMap ? Array.from(tenantMap.values()) : [];
    const normalizedSearch = filter.search?.trim().toLowerCase() ?? '';

    const filtered = allItems.filter((item) => {
      if (filter.productId && item.productId !== filter.productId) {
        return false;
      }
      if (filter.unitId && item.unitId !== filter.unitId) {
        return false;
      }
      if (filter.lifecycleStatus && item.lifecycleStatus !== filter.lifecycleStatus) {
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
    return {
      items: filtered.slice(offset, offset + limit).map(clonePackaging),
      total: filtered.length,
      limit,
      offset,
    };
  }

  async listByProduct(
    tenantId: TenantId,
    productId: ProductId,
  ): Promise<readonly ProductPackagingRecord[]> {
    const tenantMap = this.byTenant.get(tenantId);
    if (!tenantMap) {
      return [];
    }
    const items: ProductPackagingRecord[] = [];
    for (const item of tenantMap.values()) {
      if (item.productId === productId) {
        items.push(clonePackaging(item));
      }
    }
    items.sort((a, b) => a.code.localeCompare(b.code));
    return items;
  }

  async hasActiveChildren(tenantId: TenantId, packagingId: PackagingId): Promise<boolean> {
    const tenantMap = this.byTenant.get(tenantId);
    if (!tenantMap) {
      return false;
    }
    for (const item of tenantMap.values()) {
      if (
        item.parentPackagingId === packagingId &&
        item.lifecycleStatus === TaxonomyLifecycleStatus.Active
      ) {
        return true;
      }
    }
    return false;
  }

  async hasActiveUnitReference(tenantId: TenantId, unitId: UnitId): Promise<boolean> {
    const tenantMap = this.byTenant.get(tenantId);
    if (!tenantMap) {
      return false;
    }
    for (const item of tenantMap.values()) {
      if (
        item.lifecycleStatus === TaxonomyLifecycleStatus.Active &&
        (item.unitId === unitId || item.baseUnitId === unitId)
      ) {
        return true;
      }
    }
    return false;
  }

  async update(
    tenantId: TenantId,
    id: PackagingId,
    expectedVersion: number,
    nextRecord: ProductPackagingRecord,
  ): Promise<ProductPackagingRecord> {
    if (
      nextRecord.tenantId !== tenantId ||
      nextRecord.id !== id
    ) {
      throw new TaxonomyError(
        TaxonomyErrorCode.TenantMismatch,
        'Update packaging record identity does not match tenant/packaging scope.',
      );
    }

    const tenantMap = this.getTenantMap(tenantId);
    const existing = tenantMap.get(id);
    if (!existing) {
      throw new TaxonomyError(
        TaxonomyErrorCode.NotFound,
        `Packaging "${id}" was not found in tenant scope.`,
      );
    }

    if (existing.version !== expectedVersion) {
      throw new TaxonomyError(
        TaxonomyErrorCode.VersionConflict,
        `Expected version ${expectedVersion}, but current version is ${existing.version}.`,
        { expectedVersion, currentVersion: existing.version },
      );
    }

    this.assertActiveDefaultsUnique(tenantId, nextRecord, id);

    const stored = clonePackaging(nextRecord);
    tenantMap.set(id, stored);
    return clonePackaging(stored);
  }

  async archive(
    tenantId: TenantId,
    id: PackagingId,
    expectedVersion: number,
    archivedRecord: ProductPackagingRecord,
  ): Promise<ProductPackagingRecord> {
    return this.update(tenantId, id, expectedVersion, archivedRecord);
  }

  async appendHistory(entry: TaxonomyHistoryEntry): Promise<TaxonomyHistoryEntry> {
    const tenantHistory = this.getTenantHistory(entry.tenantId);
    const list = tenantHistory.get(entry.entityId as PackagingId) ?? [];
    const stored = cloneHistoryEntry(entry);
    list.push(stored);
    tenantHistory.set(entry.entityId as PackagingId, list);
    return cloneHistoryEntry(stored);
  }

  async getHistory(
    tenantId: TenantId,
    packagingId: PackagingId,
  ): Promise<readonly TaxonomyHistoryEntry[]> {
    const list = this.historyByTenant.get(tenantId)?.get(packagingId) ?? [];
    return list.map(cloneHistoryEntry);
  }
}
