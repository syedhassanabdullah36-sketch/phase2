/**
 * EXPLICITLY NON-PRODUCTION in-memory ProductBarcodeRepository adapter.
 *
 * Intended strictly for isolated development and automated testing while
 * PostgreSQL schemas and drivers await main-project reconciliation.
 *
 * LIMITATIONS:
 * - Single-process ephemeral storage only (lost on restart).
 * - Does NOT provide ACID transactions, multi-process uniqueness locking,
 *   partial unique index enforcement, durable transactional outbox delivery,
 *   or PostgreSQL RLS.
 */

import {
  TaxonomyError,
  TaxonomyErrorCode,
  TaxonomyLifecycleStatus,
  type BarcodeId,
  type PackagingId,
  type ProductBarcodeRecord,
  type TaxonomyHistoryEntry,
} from '../../../../../src/shared/catalogueTaxonomy.ts';
import type { TenantId } from '../../../../../src/shared/security.ts';
import type {
  BarcodeListFilter,
  BarcodeListResult,
  ProductBarcodeRepository,
} from './repository.ts';

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;

function cloneBarcode(record: ProductBarcodeRecord): ProductBarcodeRecord {
  return Object.freeze({ ...record });
}

function cloneHistoryEntry(entry: TaxonomyHistoryEntry): TaxonomyHistoryEntry {
  return Object.freeze({
    ...entry,
    changes: Object.freeze(entry.changes.map((c) => Object.freeze({ ...c }))),
  });
}

export class InMemoryProductBarcodeRepository implements ProductBarcodeRepository {
  readonly isNonProductionAdapter = true as const;

  private readonly byTenant = new Map<TenantId, Map<BarcodeId, ProductBarcodeRecord>>();
  private readonly valueIndexByTenant = new Map<TenantId, Map<string, BarcodeId>>();
  private readonly historyByTenant = new Map<TenantId, Map<BarcodeId, TaxonomyHistoryEntry[]>>();

  private getTenantMap(tenantId: TenantId): Map<BarcodeId, ProductBarcodeRecord> {
    let map = this.byTenant.get(tenantId);
    if (!map) {
      map = new Map<BarcodeId, ProductBarcodeRecord>();
      this.byTenant.set(tenantId, map);
    }
    return map;
  }

  private getTenantValueIndex(tenantId: TenantId): Map<string, BarcodeId> {
    let map = this.valueIndexByTenant.get(tenantId);
    if (!map) {
      map = new Map<string, BarcodeId>();
      this.valueIndexByTenant.set(tenantId, map);
    }
    return map;
  }

  private getTenantHistory(tenantId: TenantId): Map<BarcodeId, TaxonomyHistoryEntry[]> {
    let map = this.historyByTenant.get(tenantId);
    if (!map) {
      map = new Map<BarcodeId, TaxonomyHistoryEntry[]>();
      this.historyByTenant.set(tenantId, map);
    }
    return map;
  }

  private assertActivePrimaryUnique(
    tenantId: TenantId,
    candidate: ProductBarcodeRecord,
    excludeId?: BarcodeId,
  ): void {
    if (
      candidate.lifecycleStatus !== TaxonomyLifecycleStatus.Active ||
      !candidate.isPrimary
    ) {
      return;
    }
    const tenantMap = this.byTenant.get(tenantId);
    if (!tenantMap) {
      return;
    }
    for (const existing of tenantMap.values()) {
      if (
        existing.id === excludeId ||
        existing.packagingId !== candidate.packagingId ||
        existing.lifecycleStatus !== TaxonomyLifecycleStatus.Active ||
        !existing.isPrimary
      ) {
        continue;
      }
      throw new TaxonomyError(
        TaxonomyErrorCode.PrimaryConflict,
        `Packaging "${candidate.packagingId}" already has active primary barcode "${existing.value}".`,
        {
          packagingId: candidate.packagingId,
          existingBarcodeId: existing.id,
          existingValue: existing.value,
        },
      );
    }
  }

  async create(record: ProductBarcodeRecord): Promise<ProductBarcodeRecord> {
    const tenantMap = this.getTenantMap(record.tenantId);
    const valueIndex = this.getTenantValueIndex(record.tenantId);

    if (tenantMap.has(record.id)) {
      throw new TaxonomyError(
        TaxonomyErrorCode.DuplicateBarcode,
        `Barcode ID "${record.id}" already exists and cannot be recycled.`,
        { barcodeId: record.id },
      );
    }

    const existingIdForValue = valueIndex.get(record.value);
    if (existingIdForValue !== undefined) {
      const existing = tenantMap.get(existingIdForValue);
      throw new TaxonomyError(
        TaxonomyErrorCode.DuplicateBarcode,
        `Barcode value "${record.value}" is already registered in tenant scope (barcodeId="${existingIdForValue}", status="${existing?.lifecycleStatus ?? 'unknown'}").`,
        {
          value: record.value,
          existingBarcodeId: existingIdForValue,
          existingLifecycleStatus: existing?.lifecycleStatus ?? null,
        },
      );
    }

    this.assertActivePrimaryUnique(record.tenantId, record);

    const stored = cloneBarcode(record);
    tenantMap.set(stored.id, stored);
    valueIndex.set(stored.value, stored.id);
    return cloneBarcode(stored);
  }

  async getById(tenantId: TenantId, id: BarcodeId): Promise<ProductBarcodeRecord | null> {
    const stored = this.byTenant.get(tenantId)?.get(id);
    return stored ? cloneBarcode(stored) : null;
  }

  async getByCanonicalValue(
    tenantId: TenantId,
    canonicalValue: string,
  ): Promise<ProductBarcodeRecord | null> {
    const id = this.valueIndexByTenant.get(tenantId)?.get(canonicalValue);
    if (!id) {
      return null;
    }
    return this.getById(tenantId, id);
  }

  async list(tenantId: TenantId, filter: BarcodeListFilter = {}): Promise<BarcodeListResult> {
    const tenantMap = this.byTenant.get(tenantId);
    const allItems = tenantMap ? Array.from(tenantMap.values()) : [];
    const search = filter.search;

    const filtered = allItems.filter((item) => {
      if (filter.productId && item.productId !== filter.productId) {
        return false;
      }
      if (filter.packagingId && item.packagingId !== filter.packagingId) {
        return false;
      }
      if (filter.symbology && item.symbology !== filter.symbology) {
        return false;
      }
      if (filter.lifecycleStatus && item.lifecycleStatus !== filter.lifecycleStatus) {
        return false;
      }
      if (filter.isPrimary !== undefined && item.isPrimary !== filter.isPrimary) {
        return false;
      }
      if (typeof search === 'string' && search.length > 0) {
        if (!item.value.includes(search)) {
          return false;
        }
      }
      return true;
    });

    filtered.sort((a, b) => a.value.localeCompare(b.value) || a.id.localeCompare(b.id));

    const limit = Math.min(Math.max(1, filter.limit ?? DEFAULT_LIMIT), MAX_LIMIT);
    const offset = Math.max(0, filter.offset ?? 0);
    return {
      items: filtered.slice(offset, offset + limit).map(cloneBarcode),
      total: filtered.length,
      limit,
      offset,
    };
  }

  async listByPackaging(
    tenantId: TenantId,
    packagingId: PackagingId,
  ): Promise<readonly ProductBarcodeRecord[]> {
    const tenantMap = this.byTenant.get(tenantId);
    if (!tenantMap) {
      return [];
    }
    const items: ProductBarcodeRecord[] = [];
    for (const item of tenantMap.values()) {
      if (item.packagingId === packagingId) {
        items.push(cloneBarcode(item));
      }
    }
    items.sort((a, b) => a.value.localeCompare(b.value) || a.id.localeCompare(b.id));
    return items;
  }

  async hasActivePackagingReference(
    tenantId: TenantId,
    packagingId: PackagingId,
  ): Promise<boolean> {
    const tenantMap = this.byTenant.get(tenantId);
    if (!tenantMap) {
      return false;
    }
    for (const item of tenantMap.values()) {
      if (
        item.packagingId === packagingId &&
        item.lifecycleStatus === TaxonomyLifecycleStatus.Active
      ) {
        return true;
      }
    }
    return false;
  }

  private applyTransition(
    tenantId: TenantId,
    id: BarcodeId,
    expectedVersion: number,
    nextRecord: ProductBarcodeRecord,
  ): ProductBarcodeRecord {
    if (nextRecord.tenantId !== tenantId || nextRecord.id !== id) {
      throw new TaxonomyError(
        TaxonomyErrorCode.TenantMismatch,
        'Barcode record identity does not match tenant/barcode scope.',
      );
    }

    const tenantMap = this.getTenantMap(tenantId);
    const existing = tenantMap.get(id);
    if (!existing) {
      throw new TaxonomyError(
        TaxonomyErrorCode.NotFound,
        `Barcode "${id}" was not found in tenant scope.`,
      );
    }

    if (
      existing.productId !== nextRecord.productId ||
      existing.packagingId !== nextRecord.packagingId ||
      existing.symbology !== nextRecord.symbology ||
      existing.value !== nextRecord.value ||
      existing.checkDigitVerified !== nextRecord.checkDigitVerified
    ) {
      throw new TaxonomyError(
        TaxonomyErrorCode.ValidationError,
        'Barcode identity fields (productId, packagingId, symbology, value, checkDigitVerified) are immutable.',
      );
    }

    if (existing.version !== expectedVersion) {
      throw new TaxonomyError(
        TaxonomyErrorCode.VersionConflict,
        `Expected version ${expectedVersion}, but current version is ${existing.version}.`,
        { expectedVersion, currentVersion: existing.version },
      );
    }

    // Re-check tenant-wide canonical value ownership (defensive against external corruption).
    const ownerForValue = this.getTenantValueIndex(tenantId).get(nextRecord.value);
    if (ownerForValue !== undefined && ownerForValue !== id) {
      throw new TaxonomyError(
        TaxonomyErrorCode.DuplicateBarcode,
        `Barcode value "${nextRecord.value}" is owned by another record ("${ownerForValue}").`,
        { value: nextRecord.value, existingBarcodeId: ownerForValue },
      );
    }

    this.assertActivePrimaryUnique(tenantId, nextRecord, id);

    const stored = cloneBarcode(nextRecord);
    tenantMap.set(id, stored);
    return cloneBarcode(stored);
  }

  async update(
    tenantId: TenantId,
    id: BarcodeId,
    expectedVersion: number,
    nextRecord: ProductBarcodeRecord,
  ): Promise<ProductBarcodeRecord> {
    return this.applyTransition(tenantId, id, expectedVersion, nextRecord);
  }

  async deactivate(
    tenantId: TenantId,
    id: BarcodeId,
    expectedVersion: number,
    deactivatedRecord: ProductBarcodeRecord,
  ): Promise<ProductBarcodeRecord> {
    return this.applyTransition(tenantId, id, expectedVersion, deactivatedRecord);
  }

  async reactivate(
    tenantId: TenantId,
    id: BarcodeId,
    expectedVersion: number,
    reactivatedRecord: ProductBarcodeRecord,
  ): Promise<ProductBarcodeRecord> {
    return this.applyTransition(tenantId, id, expectedVersion, reactivatedRecord);
  }

  async appendHistory(entry: TaxonomyHistoryEntry): Promise<TaxonomyHistoryEntry> {
    const tenantHistory = this.getTenantHistory(entry.tenantId);
    const list = tenantHistory.get(entry.entityId as BarcodeId) ?? [];
    const stored = cloneHistoryEntry(entry);
    list.push(stored);
    tenantHistory.set(entry.entityId as BarcodeId, list);
    return cloneHistoryEntry(stored);
  }

  async getHistory(
    tenantId: TenantId,
    barcodeId: BarcodeId,
  ): Promise<readonly TaxonomyHistoryEntry[]> {
    const list = this.historyByTenant.get(tenantId)?.get(barcodeId) ?? [];
    return list.map(cloneHistoryEntry);
  }
}
