/**
 * Database-independent WarehouseRepository port interface (P3.6.3).
 *
 * SCOPE BOUNDARIES:
 * - Stores validated P3.6.2 `WarehouseRecord` aggregates strictly within
 *   explicit `tenantId` scope.
 * - Every lookup includes `tenantId` in the repository query boundary — never
 *   fetches globally and filters afterward.
 * - Warehouse `id` and `tenantId` ownership are strictly immutable.
 * - NO unrestricted update methods, NO hard-delete methods, and NO unapproved
 *   lifecycle mutation methods (deactivation clearance and reactivation policy
 *   remain unapproved/unavailable in P3.6.3).
 * - Does NOT enforce warehouse-code uniqueness or code normalization (policy
 *   unresolved per P3.6.1/P3.6.2).
 * - Does NOT post inventory movements, alter stock balances, manage batches,
 *   or touch reservations.
 *
 * FUTURE POSTGRESQL/DRIZZLE ADAPTER REQUIREMENTS:
 * - PRIMARY KEY (tenant_id, id) on warehouses.
 * - Enforce PostgreSQL Row-Level Security (RLS) using verified tenant claims.
 * - Add tenant-scoped code uniqueness constraint ONLY after owner approves
 *   exact code normalization/uniqueness policy.
 * - Add ACID lifecycle transitions ONLY after owner approves deactivation
 *   clearance and reactivation policies.
 */

import type { TenantId } from '../../../../src/shared/security.ts';
import type { WarehouseId, WarehouseRecord } from '../../../../src/shared/warehouse.ts';

export type WarehouseRepositoryConflictCode = 'DUPLICATE_WAREHOUSE_ID';

export type WarehouseRepositoryCreateResult =
  | {
      readonly ok: true;
      readonly status: 'created';
      readonly record: WarehouseRecord;
    }
  | {
      readonly ok: false;
      readonly status: 'conflict';
      readonly code: WarehouseRepositoryConflictCode;
      readonly message: string;
    }
  | {
      readonly ok: false;
      readonly status: 'validation_error';
      readonly code: string;
      readonly message: string;
      readonly details?: Readonly<Record<string, string | number | boolean | null>>;
    };

export type WarehouseRepositoryReadResult<TData> =
  | {
      readonly ok: true;
      readonly status: 'found';
      readonly data: TData;
    }
  | {
      readonly ok: false;
      readonly status: 'not_found';
      readonly code: 'WAREHOUSE_NOT_FOUND';
      readonly message: string;
    }
  | {
      readonly ok: false;
      readonly status: 'validation_error';
      readonly code: string;
      readonly message: string;
    };

export type WarehouseRepositoryListResult =
  | {
      readonly ok: true;
      readonly status: 'ok';
      readonly items: readonly WarehouseRecord[];
    }
  | {
      readonly ok: false;
      readonly status: 'validation_error';
      readonly code: string;
      readonly message: string;
    };

export interface WarehouseRepository {
  /**
   * Validate and store a new immutable-identity warehouse record strictly
   * within `tenantId` scope. Rejects duplicate `(tenantId, identity.id)` and
   * rejects any mismatch between `tenantId` and `record.identity.tenantId`.
   *
   * Intentionally does NOT enforce warehouse code uniqueness/normalization.
   */
  createWarehouse(
    tenantId: TenantId,
    record: WarehouseRecord,
  ): Promise<WarehouseRepositoryCreateResult>;

  /**
   * Retrieve a warehouse strictly within `(tenantId, warehouseId)` scope.
   * Cross-tenant lookups return `not_found` without revealing existence.
   */
  getWarehouseById(
    tenantId: TenantId,
    warehouseId: WarehouseId,
  ): Promise<WarehouseRepositoryReadResult<WarehouseRecord>>;

  /**
   * List all warehouses strictly within `tenantId` scope in deterministic
   * order (`identity.id ASC`).
   */
  listWarehousesByTenant(tenantId: TenantId): Promise<WarehouseRepositoryListResult>;
}
