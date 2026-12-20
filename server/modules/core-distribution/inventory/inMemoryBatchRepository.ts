/**
 * EXPLICITLY NON-PRODUCTION in-memory ProductBatchRepository adapter (P3.4.3).
 *
 * LIMITATIONS:
 * - Ephemeral single-process memory only; lost on restart.
 * - Logical uniqueness key (`buildBatchUniquenessKey`) is enforced ONLY inside
 *   this single Node.js process — does NOT claim durable PostgreSQL UNIQUE
 *   constraints, composite foreign keys, or RLS.
 * - Deep-freezes stored and returned records so callers cannot mutate
 *   historical batch identity in place.
 */

import type { ProductId } from '../../../../src/shared/catalogue.ts';
import {
  BatchError,
  BatchErrorCode,
  buildBatchUniquenessKey,
  createDefaultFailClosedBatchPolicy,
  validateBatchLifecycleState,
  validateNoDuplicateBatchIdentity,
  validateProductBatchRecord,
  type BatchId,
  type BatchLifecycleStatus,
  type ProductBatchPolicy,
  type ProductBatchRecord,
} from '../../../../src/shared/batchInventory.ts';
import type { TenantId } from '../../../../src/shared/security.ts';
import type { ProductBatchRepository } from './batchRepository.ts';

function freezeBatchRecord(record: ProductBatchRecord): ProductBatchRecord {
  return Object.freeze({
    ...record,
    identity: Object.freeze({ ...record.identity }),
    lifecycle: Object.freeze({ ...record.lifecycle }),
  });
}

interface TenantBatchState {
  readonly byId: Map<BatchId, ProductBatchRecord>;
  readonly byUniquenessKey: Map<string, BatchId>;
  readonly idsByProduct: Map<ProductId, BatchId[]>;
}

function createTenantBatchState(): TenantBatchState {
  return {
    byId: new Map(),
    byUniquenessKey: new Map(),
    idsByProduct: new Map(),
  };
}

export class InMemoryProductBatchRepository implements ProductBatchRepository {
  /** Explicit safeguard flag identifying this as a non-production test adapter. */
  readonly isNonProductionAdapter = true as const;

  private readonly byTenant = new Map<TenantId, TenantBatchState>();
  private readonly policyResolver?: (
    tenantId: TenantId,
    productId: ProductId,
  ) => Pick<ProductBatchPolicy, 'expiryTrackingRequired'>;

  constructor(
    options: {
      readonly policyResolver?: (
        tenantId: TenantId,
        productId: ProductId,
      ) => Pick<ProductBatchPolicy, 'expiryTrackingRequired'>;
    } = {},
  ) {
    this.policyResolver = options.policyResolver;
  }

  private getTenantState(tenantId: TenantId): TenantBatchState {
    let state = this.byTenant.get(tenantId);
    if (!state) {
      state = createTenantBatchState();
      this.byTenant.set(tenantId, state);
    }
    return state;
  }

  async registerBatch(record: ProductBatchRecord): Promise<ProductBatchRecord> {
    const policy =
      this.policyResolver?.(record.identity.tenantId, record.identity.productId) ??
      createDefaultFailClosedBatchPolicy(record.identity.tenantId, record.identity.productId);
    const validRes = validateProductBatchRecord(record, record.identity.tenantId, policy);
    if (!validRes.valid) {
      throw new BatchError(validRes.code, validRes.message, validRes.details);
    }

    const state = this.getTenantState(record.identity.tenantId);
    if (state.byId.has(record.identity.id)) {
      throw new BatchError(
        BatchErrorCode.ImmutableIdentityViolation,
        `Batch ID "${record.identity.id}" already exists; historical batch IDs cannot be overwritten or reused.`,
      );
    }

    const uniqKey = buildBatchUniquenessKey(
      record.identity.tenantId,
      record.identity.productId,
      record.identity.normalizedBatchNumber,
    );
    const existingId = state.byUniquenessKey.get(uniqKey);
    if (existingId) {
      const existing = state.byId.get(existingId)!;
      const dupRes = validateNoDuplicateBatchIdentity(existing.identity, record.identity);
      if (!dupRes.valid) {
        throw new BatchError(dupRes.code, dupRes.message, dupRes.details);
      }
    }

    const frozen = freezeBatchRecord(record);
    state.byId.set(frozen.identity.id, frozen);
    state.byUniquenessKey.set(uniqKey, frozen.identity.id);
    let prodList = state.idsByProduct.get(frozen.identity.productId);
    if (!prodList) {
      prodList = [];
      state.idsByProduct.set(frozen.identity.productId, prodList);
    }
    prodList.push(frozen.identity.id);
    return frozen;
  }

  async getBatchById(tenantId: TenantId, batchId: BatchId): Promise<ProductBatchRecord | null> {
    const rec = this.byTenant.get(tenantId)?.byId.get(batchId);
    return rec ? freezeBatchRecord(rec) : null;
  }

  async getBatchByNormalizedCode(
    tenantId: TenantId,
    productId: ProductId,
    normalizedBatchNumber: string,
  ): Promise<ProductBatchRecord | null> {
    const state = this.byTenant.get(tenantId);
    if (!state) return null;
    const uniqKey = buildBatchUniquenessKey(tenantId, productId, normalizedBatchNumber);
    const id = state.byUniquenessKey.get(uniqKey);
    if (!id) return null;
    const rec = state.byId.get(id);
    return rec ? freezeBatchRecord(rec) : null;
  }

  async listBatchesByProduct(
    tenantId: TenantId,
    productId: ProductId,
  ): Promise<readonly ProductBatchRecord[]> {
    const state = this.byTenant.get(tenantId);
    const ids = state?.idsByProduct.get(productId);
    if (!state || !ids) return [];
    const results: ProductBatchRecord[] = [];
    for (const id of ids) {
      const rec = state.byId.get(id);
      if (rec) results.push(freezeBatchRecord(rec));
    }
    return results;
  }

  async updateLifecycleStatusOnly(params: {
    readonly tenantId: TenantId;
    readonly batchId: BatchId;
    readonly nextStatus: BatchLifecycleStatus;
    readonly reason: string | null;
    readonly updatedAt: string;
    readonly updatedBy: string;
  }): Promise<ProductBatchRecord> {
    const state = this.byTenant.get(params.tenantId);
    const existing = state?.byId.get(params.batchId);
    if (!state || !existing) {
      throw new BatchError(
        BatchErrorCode.ValidationError,
        `Batch "${params.batchId}" was not found in tenant scope.`,
      );
    }

    const nextLifecycle = {
      ...existing.lifecycle,
      status: params.nextStatus,
      statusReason: params.reason,
      version: existing.lifecycle.version + 1,
      updatedAt: params.updatedAt,
      updatedBy: params.updatedBy,
    };
    const lcRes = validateBatchLifecycleState(nextLifecycle);
    if (!lcRes.valid) {
      throw new BatchError(lcRes.code, lcRes.message, lcRes.details);
    }

    const updated = freezeBatchRecord({
      ...existing,
      identity: existing.identity, // strictly unchanged immutable identity
      lifecycle: nextLifecycle,
    });
    state.byId.set(params.batchId, updated);
    return updated;
  }
}
