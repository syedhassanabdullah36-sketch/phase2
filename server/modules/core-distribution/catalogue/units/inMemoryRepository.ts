/**
 * EXPLICITLY NON-PRODUCTION in-memory UnitRepository adapter.
 *
 * Intended strictly for isolated development and automated testing while
 * PostgreSQL schemas and drivers await main-project reconciliation.
 *
 * LIMITATIONS:
 * - Single-process ephemeral storage only (lost on restart).
 * - Does NOT provide ACID transactions, multi-process uniqueness locking,
 *   partial unique index enforcement across processes, durable outbox, or RLS.
 */

import {
  TaxonomyError,
  TaxonomyErrorCode,
  TaxonomyLifecycleStatus,
  type TaxonomyHistoryEntry,
  type UnitConversionId,
  type UnitConversionRecord,
  type UnitDimension,
  type UnitId,
  type UnitRecord,
} from '../../../../../src/shared/catalogueTaxonomy.ts';
import type { TenantId } from '../../../../../src/shared/security.ts';
import type {
  UnitConversionListFilter,
  UnitConversionListResult,
  UnitListFilter,
  UnitListResult,
  UnitRepository,
} from './repository.ts';

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;

function cloneUnit(record: UnitRecord): UnitRecord {
  return Object.freeze({ ...record });
}

function cloneConversion(record: UnitConversionRecord): UnitConversionRecord {
  return Object.freeze({
    ...record,
    factor: Object.freeze({ ...record.factor }),
  });
}

function cloneHistoryEntry(entry: TaxonomyHistoryEntry): TaxonomyHistoryEntry {
  return Object.freeze({
    ...entry,
    changes: Object.freeze(entry.changes.map((c) => Object.freeze({ ...c }))),
  });
}

export class InMemoryUnitRepository implements UnitRepository {
  readonly isNonProductionAdapter = true as const;

  private readonly unitsByTenant = new Map<TenantId, Map<UnitId, UnitRecord>>();
  private readonly codeIndexByTenant = new Map<TenantId, Map<string, UnitId>>();
  private readonly conversionsByTenant = new Map<
    TenantId,
    Map<UnitConversionId, UnitConversionRecord>
  >();
  private readonly historyByTenant = new Map<TenantId, Map<string, TaxonomyHistoryEntry[]>>();

  private getTenantUnits(tenantId: TenantId): Map<UnitId, UnitRecord> {
    let map = this.unitsByTenant.get(tenantId);
    if (!map) {
      map = new Map<UnitId, UnitRecord>();
      this.unitsByTenant.set(tenantId, map);
    }
    return map;
  }

  private getTenantCodeIndex(tenantId: TenantId): Map<string, UnitId> {
    let map = this.codeIndexByTenant.get(tenantId);
    if (!map) {
      map = new Map<string, UnitId>();
      this.codeIndexByTenant.set(tenantId, map);
    }
    return map;
  }

  private getTenantConversions(
    tenantId: TenantId,
  ): Map<UnitConversionId, UnitConversionRecord> {
    let map = this.conversionsByTenant.get(tenantId);
    if (!map) {
      map = new Map<UnitConversionId, UnitConversionRecord>();
      this.conversionsByTenant.set(tenantId, map);
    }
    return map;
  }

  private getTenantHistory(tenantId: TenantId): Map<string, TaxonomyHistoryEntry[]> {
    let map = this.historyByTenant.get(tenantId);
    if (!map) {
      map = new Map<string, TaxonomyHistoryEntry[]>();
      this.historyByTenant.set(tenantId, map);
    }
    return map;
  }

  async createUnit(record: UnitRecord): Promise<UnitRecord> {
    const units = this.getTenantUnits(record.tenantId);
    const codeIndex = this.getTenantCodeIndex(record.tenantId);

    if (codeIndex.has(record.code)) {
      throw new TaxonomyError(
        TaxonomyErrorCode.DuplicateCode,
        `Unit code "${record.code}" already exists in tenant "${record.tenantId}".`,
        { code: record.code },
      );
    }

    if (
      record.isBaseUnit &&
      record.lifecycleStatus === TaxonomyLifecycleStatus.Active &&
      (await this.getActiveBaseUnit(record.tenantId, record.dimension))
    ) {
      throw new TaxonomyError(
        TaxonomyErrorCode.PrimaryConflict,
        `An active base unit already exists for dimension "${record.dimension}" in tenant "${record.tenantId}".`,
        { dimension: record.dimension },
      );
    }

    const stored = cloneUnit(record);
    units.set(stored.id, stored);
    codeIndex.set(stored.code, stored.id);
    return cloneUnit(stored);
  }

  async getUnitById(tenantId: TenantId, id: UnitId): Promise<UnitRecord | null> {
    const stored = this.unitsByTenant.get(tenantId)?.get(id);
    return stored ? cloneUnit(stored) : null;
  }

  async getUnitByCode(tenantId: TenantId, normalizedCode: string): Promise<UnitRecord | null> {
    const id = this.codeIndexByTenant.get(tenantId)?.get(normalizedCode);
    if (!id) {
      return null;
    }
    return this.getUnitById(tenantId, id);
  }

  async getActiveBaseUnit(
    tenantId: TenantId,
    dimension: UnitDimension,
  ): Promise<UnitRecord | null> {
    const units = this.unitsByTenant.get(tenantId);
    if (!units) {
      return null;
    }
    for (const item of units.values()) {
      if (
        item.dimension === dimension &&
        item.isBaseUnit &&
        item.lifecycleStatus === TaxonomyLifecycleStatus.Active
      ) {
        return cloneUnit(item);
      }
    }
    return null;
  }

  async listUnits(tenantId: TenantId, filter: UnitListFilter = {}): Promise<UnitListResult> {
    const tenantMap = this.unitsByTenant.get(tenantId);
    const allItems = tenantMap ? Array.from(tenantMap.values()) : [];
    const normalizedSearch = filter.search?.trim().toLowerCase() ?? '';

    const filtered = allItems.filter((item) => {
      if (filter.dimension && item.dimension !== filter.dimension) {
        return false;
      }
      if (filter.isBaseUnit !== undefined && item.isBaseUnit !== filter.isBaseUnit) {
        return false;
      }
      if (filter.lifecycleStatus && item.lifecycleStatus !== filter.lifecycleStatus) {
        return false;
      }
      if (normalizedSearch.length > 0) {
        const matchesCode = item.code.toLowerCase().includes(normalizedSearch);
        const matchesSymbol = item.symbol.toLowerCase().includes(normalizedSearch);
        const matchesEn = item.nameEn.toLowerCase().includes(normalizedSearch);
        const matchesUr = item.nameUr.toLowerCase().includes(normalizedSearch);
        if (!matchesCode && !matchesSymbol && !matchesEn && !matchesUr) {
          return false;
        }
      }
      return true;
    });

    filtered.sort((a, b) => a.code.localeCompare(b.code));

    const limit = Math.min(Math.max(1, filter.limit ?? DEFAULT_LIMIT), MAX_LIMIT);
    const offset = Math.max(0, filter.offset ?? 0);
    return {
      items: filtered.slice(offset, offset + limit).map(cloneUnit),
      total: filtered.length,
      limit,
      offset,
    };
  }

  async updateUnit(
    tenantId: TenantId,
    id: UnitId,
    expectedVersion: number,
    nextRecord: UnitRecord,
  ): Promise<UnitRecord> {
    if (nextRecord.tenantId !== tenantId || nextRecord.id !== id) {
      throw new TaxonomyError(
        TaxonomyErrorCode.TenantMismatch,
        'Update unit record identity does not match tenant/unit scope.',
      );
    }

    const units = this.getTenantUnits(tenantId);
    const existing = units.get(id);
    if (!existing) {
      throw new TaxonomyError(
        TaxonomyErrorCode.NotFound,
        `Unit "${id}" was not found in tenant scope.`,
      );
    }

    if (existing.version !== expectedVersion) {
      throw new TaxonomyError(
        TaxonomyErrorCode.VersionConflict,
        `Expected version ${expectedVersion}, but current version is ${existing.version}.`,
        { expectedVersion, currentVersion: existing.version },
      );
    }

    const stored = cloneUnit(nextRecord);
    units.set(id, stored);
    return cloneUnit(stored);
  }

  async archiveUnit(
    tenantId: TenantId,
    id: UnitId,
    expectedVersion: number,
    archivedRecord: UnitRecord,
  ): Promise<UnitRecord> {
    return this.updateUnit(tenantId, id, expectedVersion, archivedRecord);
  }

  async createConversion(record: UnitConversionRecord): Promise<UnitConversionRecord> {
    const conversions = this.getTenantConversions(record.tenantId);

    if (record.lifecycleStatus === TaxonomyLifecycleStatus.Active) {
      const existing = await this.getActiveConversion(
        record.tenantId,
        record.fromUnitId,
        record.toUnitId,
      );
      if (existing) {
        throw new TaxonomyError(
          TaxonomyErrorCode.PrimaryConflict,
          `An active conversion from "${record.fromUnitId}" to "${record.toUnitId}" already exists.`,
          { fromUnitId: record.fromUnitId, toUnitId: record.toUnitId },
        );
      }
    }

    const stored = cloneConversion(record);
    conversions.set(stored.id, stored);
    return cloneConversion(stored);
  }

  async getConversionById(
    tenantId: TenantId,
    id: UnitConversionId,
  ): Promise<UnitConversionRecord | null> {
    const stored = this.conversionsByTenant.get(tenantId)?.get(id);
    return stored ? cloneConversion(stored) : null;
  }

  async getActiveConversion(
    tenantId: TenantId,
    fromUnitId: UnitId,
    toUnitId: UnitId,
  ): Promise<UnitConversionRecord | null> {
    const conversions = this.conversionsByTenant.get(tenantId);
    if (!conversions) {
      return null;
    }
    for (const item of conversions.values()) {
      if (
        item.fromUnitId === fromUnitId &&
        item.toUnitId === toUnitId &&
        item.lifecycleStatus === TaxonomyLifecycleStatus.Active
      ) {
        return cloneConversion(item);
      }
    }
    return null;
  }

  async listConversions(
    tenantId: TenantId,
    filter: UnitConversionListFilter = {},
  ): Promise<UnitConversionListResult> {
    const conversions = this.conversionsByTenant.get(tenantId);
    const allItems = conversions ? Array.from(conversions.values()) : [];

    const filtered = allItems.filter((item) => {
      if (filter.dimension && item.dimension !== filter.dimension) {
        return false;
      }
      if (filter.fromUnitId && item.fromUnitId !== filter.fromUnitId) {
        return false;
      }
      if (filter.toUnitId && item.toUnitId !== filter.toUnitId) {
        return false;
      }
      if (filter.lifecycleStatus && item.lifecycleStatus !== filter.lifecycleStatus) {
        return false;
      }
      return true;
    });

    filtered.sort((a, b) => a.effectiveFrom.localeCompare(b.effectiveFrom));

    const limit = Math.min(Math.max(1, filter.limit ?? DEFAULT_LIMIT), MAX_LIMIT);
    const offset = Math.max(0, filter.offset ?? 0);
    return {
      items: filtered.slice(offset, offset + limit).map(cloneConversion),
      total: filtered.length,
      limit,
      offset,
    };
  }

  async hasActiveConversionsForUnit(tenantId: TenantId, unitId: UnitId): Promise<boolean> {
    const conversions = this.conversionsByTenant.get(tenantId);
    if (!conversions) {
      return false;
    }
    for (const item of conversions.values()) {
      if (
        item.lifecycleStatus === TaxonomyLifecycleStatus.Active &&
        (item.fromUnitId === unitId || item.toUnitId === unitId)
      ) {
        return true;
      }
    }
    return false;
  }

  async updateConversion(
    tenantId: TenantId,
    id: UnitConversionId,
    expectedVersion: number,
    nextRecord: UnitConversionRecord,
  ): Promise<UnitConversionRecord> {
    if (nextRecord.tenantId !== tenantId || nextRecord.id !== id) {
      throw new TaxonomyError(
        TaxonomyErrorCode.TenantMismatch,
        'Update conversion record identity does not match tenant/conversion scope.',
      );
    }

    const conversions = this.getTenantConversions(tenantId);
    const existing = conversions.get(id);
    if (!existing) {
      throw new TaxonomyError(
        TaxonomyErrorCode.NotFound,
        `Unit conversion "${id}" was not found in tenant scope.`,
      );
    }

    if (existing.version !== expectedVersion) {
      throw new TaxonomyError(
        TaxonomyErrorCode.VersionConflict,
        `Expected version ${expectedVersion}, but current version is ${existing.version}.`,
        { expectedVersion, currentVersion: existing.version },
      );
    }

    const stored = cloneConversion(nextRecord);
    conversions.set(id, stored);
    return cloneConversion(stored);
  }

  async archiveConversion(
    tenantId: TenantId,
    id: UnitConversionId,
    expectedVersion: number,
    archivedRecord: UnitConversionRecord,
  ): Promise<UnitConversionRecord> {
    return this.updateConversion(tenantId, id, expectedVersion, archivedRecord);
  }

  async appendHistory(entry: TaxonomyHistoryEntry): Promise<TaxonomyHistoryEntry> {
    const tenantHistory = this.getTenantHistory(entry.tenantId);
    const key = JSON.stringify([entry.entityType, entry.entityId]);
    const list = tenantHistory.get(key) ?? [];
    const stored = cloneHistoryEntry(entry);
    list.push(stored);
    tenantHistory.set(key, list);
    return cloneHistoryEntry(stored);
  }

  async getHistory(
    tenantId: TenantId,
    entityType: 'unit' | 'unit_conversion',
    entityId: string,
  ): Promise<readonly TaxonomyHistoryEntry[]> {
    const key = JSON.stringify([entityType, entityId]);
    const list = this.historyByTenant.get(tenantId)?.get(key) ?? [];
    return list.map(cloneHistoryEntry);
  }
}
