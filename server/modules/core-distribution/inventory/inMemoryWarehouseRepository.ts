/**
 * EXPLICITLY NON-PRODUCTION in-memory WarehouseRepository adapter (P3.6.3).
 *
 * LIMITATIONS:
 * - Process-local ephemeral memory ONLY; all data is lost on restart.
 * - Non-durable with zero cross-process coordination or replication.
 * - Does NOT provide PostgreSQL ACID transactions, Row-Level Security (RLS),
 *   durable UNIQUE constraints, or production concurrency guarantees.
 * - Does NOT prove database-level uniqueness or tenant isolation.
 * - Does NOT enforce warehouse-code uniqueness or normalization (unresolved).
 * - Exposes NO hard-delete, NO unrestricted update, and NO lifecycle mutation
 *   methods.
 */

import { validateBatchIdentifierStrict } from '../../../../src/shared/batchInventory.ts';
import type { TenantId } from '../../../../src/shared/security.ts';
import {
  validateWarehouseId,
  validateWarehouseRecord,
  WarehouseErrorCode,
  type WarehouseId,
  type WarehouseRecord,
} from '../../../../src/shared/warehouse.ts';
import type {
  WarehouseRepository,
  WarehouseRepositoryCreateResult,
  WarehouseRepositoryListResult,
  WarehouseRepositoryReadResult,
} from './warehouseRepository.ts';

function cloneFrozenWarehouseRecord(record: WarehouseRecord): WarehouseRecord {
  return Object.freeze({
    identity: Object.freeze({
      id: record.identity.id,
      tenantId: record.identity.tenantId,
      code: record.identity.code,
      nameEn: record.identity.nameEn,
      nameUr: record.identity.nameUr,
    }),
    lifecycle: Object.freeze({
      status: record.lifecycle.status,
      statusReason: record.lifecycle.statusReason,
      version: record.lifecycle.version,
      updatedAt: record.lifecycle.updatedAt,
      updatedBy: record.lifecycle.updatedBy,
    }),
    createdAt: record.createdAt,
    createdBy: record.createdBy,
  });
}

function validateTenantScopeArg(tenantId: unknown): { valid: true; value: TenantId } | {
  valid: false;
  code: string;
  message: string;
} {
  const res = validateBatchIdentifierStrict(tenantId, 'tenantId');
  if (!res.valid) {
    return { valid: false, code: WarehouseErrorCode.ValidationError, message: res.message };
  }
  return { valid: true, value: res.value as TenantId };
}

export class InMemoryWarehouseRepository implements WarehouseRepository {
  /** Explicit safeguard flag marking this adapter strictly non-production. */
  readonly isNonProductionAdapter = true as const;

  private readonly byTenant = new Map<TenantId, Map<WarehouseId, WarehouseRecord>>();

  async createWarehouse(
    tenantId: TenantId,
    record: WarehouseRecord,
  ): Promise<WarehouseRepositoryCreateResult> {
    const tenantRes = validateTenantScopeArg(tenantId);
    if (!tenantRes.valid) {
      return Object.freeze({
        ok: false,
        status: 'validation_error',
        code: tenantRes.code,
        message: tenantRes.message,
      });
    }

    const recordRes = validateWarehouseRecord(record);
    if (!recordRes.valid) {
      return Object.freeze({
        ok: false,
        status: 'validation_error',
        code: recordRes.code,
        message: recordRes.message,
        ...(recordRes.details ? { details: recordRes.details } : {}),
      });
    }

    if (recordRes.value.identity.tenantId !== tenantRes.value) {
      return Object.freeze({
        ok: false,
        status: 'validation_error',
        code: 'WAREHOUSE_TENANT_MISMATCH',
        message: 'Warehouse record tenantId does not match repository tenantId scope.',
      });
    }

    let tenantMap = this.byTenant.get(tenantRes.value);
    if (!tenantMap) {
      tenantMap = new Map();
      this.byTenant.set(tenantRes.value, tenantMap);
    }

    const warehouseId = recordRes.value.identity.id;
    if (tenantMap.has(warehouseId)) {
      return Object.freeze({
        ok: false,
        status: 'conflict',
        code: 'DUPLICATE_WAREHOUSE_ID',
        message: `Warehouse ID "${warehouseId}" already exists in tenant "${tenantRes.value}".`,
      });
    }

    const stored = cloneFrozenWarehouseRecord(recordRes.value);
    tenantMap.set(warehouseId, stored);

    return Object.freeze({
      ok: true,
      status: 'created',
      record: cloneFrozenWarehouseRecord(stored),
    });
  }

  async getWarehouseById(
    tenantId: TenantId,
    warehouseId: WarehouseId,
  ): Promise<WarehouseRepositoryReadResult<WarehouseRecord>> {
    const tenantRes = validateTenantScopeArg(tenantId);
    if (!tenantRes.valid) {
      return Object.freeze({
        ok: false,
        status: 'validation_error',
        code: tenantRes.code,
        message: tenantRes.message,
      });
    }

    const idRes = validateWarehouseId(warehouseId, 'warehouseId');
    if (!idRes.valid) {
      return Object.freeze({
        ok: false,
        status: 'validation_error',
        code: idRes.code,
        message: idRes.message,
      });
    }

    const tenantMap = this.byTenant.get(tenantRes.value);
    const found = tenantMap?.get(idRes.value);
    if (!found) {
      return Object.freeze({
        ok: false,
        status: 'not_found',
        code: 'WAREHOUSE_NOT_FOUND',
        message: `Warehouse "${idRes.value}" was not found in tenant scope.`,
      });
    }

    return Object.freeze({
      ok: true,
      status: 'found',
      data: cloneFrozenWarehouseRecord(found),
    });
  }

  async listWarehousesByTenant(tenantId: TenantId): Promise<WarehouseRepositoryListResult> {
    const tenantRes = validateTenantScopeArg(tenantId);
    if (!tenantRes.valid) {
      return Object.freeze({
        ok: false,
        status: 'validation_error',
        code: tenantRes.code,
        message: tenantRes.message,
      });
    }

    const tenantMap = this.byTenant.get(tenantRes.value);
    if (!tenantMap) {
      return Object.freeze({ ok: true, status: 'ok', items: Object.freeze([]) });
    }

    const items = [...tenantMap.values()]
      .sort((a, b) => (a.identity.id < b.identity.id ? -1 : a.identity.id > b.identity.id ? 1 : 0))
      .map(cloneFrozenWarehouseRecord);

    return Object.freeze({
      ok: true,
      status: 'ok',
      items: Object.freeze(items),
    });
  }
}
