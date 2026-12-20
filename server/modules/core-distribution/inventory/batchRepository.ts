/**
 * Database-independent ProductBatchRepository port interface (P3.4.3).
 *
 * SCOPE BOUNDARIES:
 * - Stores tenant- and product-scoped batch identity/lifecycle records for
 *   authoritative ledger verification and historical traceability.
 * - Intentionally does NOT implement stock balances, FEFO allocation,
 *   expiry automation, quarantine/release workflows, or a second stock ledger.
 *
 * FUTURE POSTGRESQL/DRIZZLE ADAPTER REQUIREMENTS:
 * - UNIQUE (tenant_id, product_id, normalized_batch_code)
 * - COMPOSITE FK from batch-linked ledger legs:
 *     (tenant_id, product_id, batch_id) REFERENCES product_batches(tenant_id, product_id, id)
 * - CHECK (manufacturing_date IS NULL OR expiry_date IS NULL OR manufacturing_date <= expiry_date)
 * - Enforce PostgreSQL Row-Level Security (RLS) using verified tenant claims.
 */

import type { ProductId } from '../../../../src/shared/catalogue.ts';
import type {
  BatchId,
  BatchLifecycleStatus,
  ProductBatchRecord,
} from '../../../../src/shared/batchInventory.ts';
import type { TenantId } from '../../../../src/shared/security.ts';

export interface ProductBatchRepository {
  /** Register a new batch record (fails on duplicate normalized code or invalid identity). */
  registerBatch(record: ProductBatchRecord): Promise<ProductBatchRecord>;

  /** Read a batch strictly within `tenantId` scope (returns null for cross-tenant lookups). */
  getBatchById(tenantId: TenantId, batchId: BatchId): Promise<ProductBatchRecord | null>;

  /** Read a batch by normalized code strictly within `(tenantId, productId)`. */
  getBatchByNormalizedCode(
    tenantId: TenantId,
    productId: ProductId,
    normalizedBatchNumber: string,
  ): Promise<ProductBatchRecord | null>;

  /** List all batches for a product strictly within `tenantId`. */
  listBatchesByProduct(
    tenantId: TenantId,
    productId: ProductId,
  ): Promise<readonly ProductBatchRecord[]>;

  /**
   * Update mutable lifecycle state ONLY (identity fields are strictly immutable
   * and rejected if altered). Retained strictly for authorized lifecycle tests
   * confirming historical movement preservation — NOT a quarantine/release workflow.
   */
  updateLifecycleStatusOnly(params: {
    readonly tenantId: TenantId;
    readonly batchId: BatchId;
    readonly nextStatus: BatchLifecycleStatus;
    readonly reason: string | null;
    readonly updatedAt: string;
    readonly updatedBy: string;
  }): Promise<ProductBatchRecord>;
}
