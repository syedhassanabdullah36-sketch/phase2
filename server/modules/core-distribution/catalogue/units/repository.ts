/**
 * Database-independent UnitRepository port interface covering both measurement
 * units and their versioned, direct-to-base-unit conversion definitions.
 *
 * Future PostgreSQL/Drizzle adapters MUST enforce:
 * - Tenant isolation on every query (plus PostgreSQL RLS once reconciled)
 * - Unique constraint on (tenant_id, code) for units
 * - Partial unique constraint ensuring at most ONE active base unit per
 *   (tenant_id, dimension)
 * - Partial unique constraint ensuring at most ONE active conversion per
 *   (tenant_id, from_unit_id, to_unit_id)
 * - Composite FKs (tenant_id, from_unit_id) / (tenant_id, to_unit_id)
 * - Atomic optimistic concurrency via WHERE id = $1 AND tenant_id = $2 AND version = $3
 * - Append-only history storage (no destructive delete on archive)
 */

import type {
  UnitConversionId,
  UnitConversionRecord,
  UnitDimension,
  UnitId,
  UnitRecord,
  TaxonomyHistoryEntry,
  TaxonomyLifecycleStatus,
} from '../../../../../src/shared/catalogueTaxonomy.ts';
import type { TenantId } from '../../../../../src/shared/security.ts';

export interface UnitListFilter {
  readonly search?: string;
  readonly dimension?: UnitDimension;
  readonly isBaseUnit?: boolean;
  readonly lifecycleStatus?: TaxonomyLifecycleStatus;
  readonly limit?: number;
  readonly offset?: number;
}

export interface UnitListResult {
  readonly items: readonly UnitRecord[];
  readonly total: number;
  readonly limit: number;
  readonly offset: number;
}

export interface UnitConversionListFilter {
  readonly dimension?: UnitDimension;
  readonly fromUnitId?: UnitId;
  readonly toUnitId?: UnitId;
  readonly lifecycleStatus?: TaxonomyLifecycleStatus;
  readonly limit?: number;
  readonly offset?: number;
}

export interface UnitConversionListResult {
  readonly items: readonly UnitConversionRecord[];
  readonly total: number;
  readonly limit: number;
  readonly offset: number;
}

export interface UnitRepository {
  // Units
  createUnit(record: UnitRecord): Promise<UnitRecord>;
  getUnitById(tenantId: TenantId, id: UnitId): Promise<UnitRecord | null>;
  getUnitByCode(tenantId: TenantId, normalizedCode: string): Promise<UnitRecord | null>;
  getActiveBaseUnit(tenantId: TenantId, dimension: UnitDimension): Promise<UnitRecord | null>;
  listUnits(tenantId: TenantId, filter?: UnitListFilter): Promise<UnitListResult>;
  updateUnit(
    tenantId: TenantId,
    id: UnitId,
    expectedVersion: number,
    nextRecord: UnitRecord,
  ): Promise<UnitRecord>;
  archiveUnit(
    tenantId: TenantId,
    id: UnitId,
    expectedVersion: number,
    archivedRecord: UnitRecord,
  ): Promise<UnitRecord>;

  // Conversions
  createConversion(record: UnitConversionRecord): Promise<UnitConversionRecord>;
  getConversionById(
    tenantId: TenantId,
    id: UnitConversionId,
  ): Promise<UnitConversionRecord | null>;
  getActiveConversion(
    tenantId: TenantId,
    fromUnitId: UnitId,
    toUnitId: UnitId,
  ): Promise<UnitConversionRecord | null>;
  listConversions(
    tenantId: TenantId,
    filter?: UnitConversionListFilter,
  ): Promise<UnitConversionListResult>;
  hasActiveConversionsForUnit(tenantId: TenantId, unitId: UnitId): Promise<boolean>;
  updateConversion(
    tenantId: TenantId,
    id: UnitConversionId,
    expectedVersion: number,
    nextRecord: UnitConversionRecord,
  ): Promise<UnitConversionRecord>;
  archiveConversion(
    tenantId: TenantId,
    id: UnitConversionId,
    expectedVersion: number,
    archivedRecord: UnitConversionRecord,
  ): Promise<UnitConversionRecord>;

  // Append-only history
  appendHistory(entry: TaxonomyHistoryEntry): Promise<TaxonomyHistoryEntry>;
  getHistory(
    tenantId: TenantId,
    entityType: 'unit' | 'unit_conversion',
    entityId: string,
  ): Promise<readonly TaxonomyHistoryEntry[]>;
}
