/**
 * Product Catalogue domain service for DISTROVA Phase 2 (Core Distribution).
 *
 * Enforces:
 * - Authenticated principal & tenant isolation via evaluateGovernanceGuard
 * - Explicit RBAC permissions (no invented identities; AI actors blocked on writes)
 * - Deterministic SKU normalization, field validation, and lifecycle transitions
 * - Non-destructive deactivation preserving append-only history
 * - Event publication through the existing DomainEventBus infrastructure
 */

import crypto from 'node:crypto';
import {
  asProductId,
  CATALOGUE_EVENT_TYPES,
  CATALOGUE_PERMISSIONS,
  CatalogueError,
  CatalogueErrorCode,
  isValidLifecycleTransition,
  ProductLifecycleStatus,
  validateIdentifier,
  validateProductCreateInput,
  validateProductDeactivateInput,
  validateProductUpdateInput,
  type CatalogueEventType,
  type ProductAuditEventPayload,
  type ProductCreateInput,
  type ProductDeactivateInput,
  type ProductFieldChange,
  type ProductHistoryEntry,
  type ProductListFilter,
  type ProductListResult,
  type ProductRecord,
  type CategoryId,
  type ProductUpdateInput,
} from '../../../../src/shared/catalogue.ts';
import { TaxonomyLifecycleStatus } from '../../../../src/shared/catalogueTaxonomy.ts';
import { DomainId } from '../../../../src/shared/constants.ts';
import type { DomainEventEnvelope } from '../../../../src/shared/events.ts';
import {
  evaluateGovernanceGuard,
  type AuthPrincipal,
  type PermissionCode,
  type TenantId,
} from '../../../../src/shared/security.ts';
import type { DomainEventBus } from '../../../events/eventBus.ts';
import type { CategoryRepository } from './categories/repository.ts';
import type { ProductRepository } from './repository.ts';

export interface CatalogueExecutionContext {
  readonly principal: AuthPrincipal;
  readonly targetTenantId: TenantId;
  readonly correlationId: string;
  readonly idempotencyKey?: string;
}

export interface ProductCatalogueServiceOptions {
  readonly repository: ProductRepository;
  readonly eventBus: DomainEventBus;
  /**
   * Optional CategoryRepository port. When provided, newly assigned `categoryId`
   * values must exist in the authorized tenant and be active (not archived).
   * Omitted by legacy P3.1 unit harnesses for backwards compatibility.
   */
  readonly categoryRepository?: CategoryRepository;
  readonly clock?: () => Date;
  readonly idGenerator?: () => string;
}

const COMPARED_FIELDS: readonly (keyof ProductRecord)[] = [
  'sku',
  'nameEn',
  'nameUr',
  'description',
  'classification',
  'lifecycleStatus',
  'brandId',
  'categoryId',
  'principalId',
  'supplierId',
  'deactivatedAt',
  'deactivationReason',
];

function computeChanges(before: ProductRecord, after: ProductRecord): ProductFieldChange[] {
  const changes: ProductFieldChange[] = [];
  for (const field of COMPARED_FIELDS) {
    const prev = before[field];
    const next = after[field];
    if (prev !== next) {
      changes.push({
        field,
        previousValue: prev === undefined ? null : (prev as string | number | null),
        nextValue: next === undefined ? null : (next as string | number | null),
      });
    }
  }
  return changes;
}

export class ProductCatalogueService {
  private readonly repository: ProductRepository;
  private readonly eventBus: DomainEventBus;
  private readonly categoryRepository?: CategoryRepository;
  private readonly clock: () => Date;
  private readonly idGenerator: () => string;

  constructor(options: ProductCatalogueServiceOptions) {
    this.repository = options.repository;
    this.eventBus = options.eventBus;
    this.categoryRepository = options.categoryRepository;
    this.clock = options.clock ?? (() => new Date());
    this.idGenerator = options.idGenerator ?? (() => crypto.randomUUID());
  }

  private async assertAssignableCategory(
    tenantId: TenantId,
    categoryId: CategoryId | null,
  ): Promise<void> {
    if (!this.categoryRepository || categoryId === null) {
      return;
    }

    const category = await this.categoryRepository.getById(tenantId, categoryId);
    if (!category) {
      throw new CatalogueError(
        CatalogueErrorCode.ValidationError,
        `Category "${categoryId}" does not exist in tenant scope.`,
        { categoryId },
      );
    }

    if (category.lifecycleStatus === TaxonomyLifecycleStatus.Archived) {
      throw new CatalogueError(
        CatalogueErrorCode.ValidationError,
        `Category "${category.code}" is archived and cannot be assigned to products.`,
        { categoryId, lifecycleStatus: category.lifecycleStatus },
      );
    }
  }

  private assertAuthorized(
    ctx: CatalogueExecutionContext,
    requiredPermission: PermissionCode,
    isStateMutating: boolean,
  ): {
    readonly tenantId: TenantId;
    readonly actorId: string;
    readonly correlationId: string;
    readonly idempotencyKey: string | null;
  } {
    if (!ctx?.principal) {
      throw new CatalogueError(
        CatalogueErrorCode.PermissionDenied,
        'Authenticated principal context is required.',
      );
    }

    const actorId = validateIdentifier(ctx.principal.actorId, 'principal.actorId');
    const principalTenantId = validateIdentifier(ctx.principal.tenantId, 'principal.tenantId');
    const targetTenantId = validateIdentifier(ctx.targetTenantId, 'targetTenantId');
    const correlationId = validateIdentifier(ctx.correlationId, 'correlationId');

    const decision = evaluateGovernanceGuard({
      principal: {
        ...ctx.principal,
        actorId,
        tenantId: principalTenantId,
      },
      targetTenantId,
      requiredPermission,
      isStateMutating,
    });

    if (!decision.allowed) {
      const isCrossTenant = principalTenantId !== targetTenantId;
      throw new CatalogueError(
        isCrossTenant ? CatalogueErrorCode.TenantMismatch : CatalogueErrorCode.PermissionDenied,
        decision.reason,
      );
    }

    let idempotencyKey: string | null = null;
    if (isStateMutating) {
      idempotencyKey = validateIdentifier(ctx.idempotencyKey, 'idempotencyKey');
    }

    return { tenantId: targetTenantId, actorId, correlationId, idempotencyKey };
  }

  private async recordAudit(
    params: {
      readonly tenantId: TenantId;
      readonly actorId: string;
      readonly correlationId: string;
      readonly idempotencyKey: string;
      readonly occurredAt: string;
      readonly eventType: CatalogueEventType;
      readonly product: ProductRecord;
      readonly summary: string;
      readonly changes: readonly ProductFieldChange[];
    },
  ): Promise<ProductHistoryEntry> {
    const entry: ProductHistoryEntry = {
      id: this.idGenerator(),
      tenantId: params.tenantId,
      productId: params.product.id,
      eventType: params.eventType,
      actorId: params.actorId,
      occurredAt: params.occurredAt,
      correlationId: params.correlationId,
      idempotencyKey: params.idempotencyKey,
      version: params.product.version,
      summary: params.summary,
      changes: params.changes,
    };

    const stored = await this.repository.appendHistory(entry);

    const event: DomainEventEnvelope<CatalogueEventType, ProductAuditEventPayload> = {
      eventId: stored.id,
      eventType: params.eventType,
      schemaVersion: 1,
      sourceDomain: DomainId.CoreDistribution,
      tenantId: params.tenantId,
      actorId: params.actorId,
      occurredAt: params.occurredAt,
      correlationId: params.correlationId,
      idempotencyKey: params.idempotencyKey,
      payload: {
        productId: params.product.id,
        sku: params.product.sku,
        lifecycleStatus: params.product.lifecycleStatus,
        version: params.product.version,
        summary: params.summary,
        changes: params.changes,
      },
    };

    await this.eventBus.publish(event);
    return stored;
  }

  async createProduct(
    ctx: CatalogueExecutionContext,
    rawInput: ProductCreateInput,
  ): Promise<ProductRecord> {
    const auth = this.assertAuthorized(ctx, CATALOGUE_PERMISSIONS.WRITE, true);
    const data = validateProductCreateInput(rawInput, auth.tenantId);

    const existing = await this.repository.getBySku(auth.tenantId, data.sku);
    if (existing) {
      throw new CatalogueError(
        CatalogueErrorCode.DuplicateSku,
        `SKU "${data.sku}" already exists in tenant "${auth.tenantId}".`,
        { sku: data.sku },
      );
    }

    await this.assertAssignableCategory(auth.tenantId, data.categoryId);

    const now = this.clock().toISOString();
    const record: ProductRecord = {
      id: asProductId(this.idGenerator()),
      tenantId: auth.tenantId,
      sku: data.sku,
      nameEn: data.nameEn,
      nameUr: data.nameUr,
      description: data.description,
      classification: data.classification,
      lifecycleStatus: ProductLifecycleStatus.Draft,
      brandId: data.brandId,
      categoryId: data.categoryId,
      principalId: data.principalId,
      supplierId: data.supplierId,
      version: 1,
      createdAt: now,
      updatedAt: now,
      createdBy: auth.actorId,
      updatedBy: auth.actorId,
      deactivatedAt: null,
      deactivationReason: null,
    };

    const created = await this.repository.create(record);

    await this.recordAudit({
      tenantId: auth.tenantId,
      actorId: auth.actorId,
      correlationId: auth.correlationId,
      idempotencyKey: auth.idempotencyKey!,
      occurredAt: now,
      eventType: CATALOGUE_EVENT_TYPES.CREATED,
      product: created,
      summary: `Created product ${created.sku} in draft status.`,
      changes: [
        { field: 'sku', previousValue: null, nextValue: created.sku },
        { field: 'nameEn', previousValue: null, nextValue: created.nameEn },
        { field: 'nameUr', previousValue: null, nextValue: created.nameUr },
        { field: 'classification', previousValue: null, nextValue: created.classification },
        { field: 'lifecycleStatus', previousValue: null, nextValue: created.lifecycleStatus },
      ],
    });

    return created;
  }

  async getProduct(ctx: CatalogueExecutionContext, rawProductId: string): Promise<ProductRecord> {
    const auth = this.assertAuthorized(ctx, CATALOGUE_PERMISSIONS.READ, false);
    const productId = asProductId(validateIdentifier(rawProductId, 'productId'));

    const record = await this.repository.getById(auth.tenantId, productId);
    if (!record) {
      throw new CatalogueError(
        CatalogueErrorCode.NotFound,
        `Product "${productId}" was not found in tenant scope.`,
      );
    }
    return record;
  }

  async listProducts(
    ctx: CatalogueExecutionContext,
    filter: ProductListFilter = {},
  ): Promise<ProductListResult> {
    const auth = this.assertAuthorized(ctx, CATALOGUE_PERMISSIONS.READ, false);
    return this.repository.list(auth.tenantId, filter);
  }

  async getProductHistory(
    ctx: CatalogueExecutionContext,
    rawProductId: string,
  ): Promise<readonly ProductHistoryEntry[]> {
    const auth = this.assertAuthorized(ctx, CATALOGUE_PERMISSIONS.READ, false);
    const productId = asProductId(validateIdentifier(rawProductId, 'productId'));

    const existing = await this.repository.getById(auth.tenantId, productId);
    if (!existing) {
      throw new CatalogueError(
        CatalogueErrorCode.NotFound,
        `Product "${productId}" was not found in tenant scope.`,
      );
    }
    return this.repository.getHistory(auth.tenantId, productId);
  }

  async updateProduct(
    ctx: CatalogueExecutionContext,
    rawProductId: string,
    rawInput: ProductUpdateInput,
  ): Promise<ProductRecord> {
    const auth = this.assertAuthorized(ctx, CATALOGUE_PERMISSIONS.WRITE, true);
    const productId = asProductId(validateIdentifier(rawProductId, 'productId'));
    const data = validateProductUpdateInput(rawInput, auth.tenantId);

    const existing = await this.repository.getById(auth.tenantId, productId);
    if (!existing) {
      throw new CatalogueError(
        CatalogueErrorCode.NotFound,
        `Product "${productId}" was not found in tenant scope.`,
      );
    }

    if (existing.lifecycleStatus === ProductLifecycleStatus.Archived) {
      throw new CatalogueError(
        CatalogueErrorCode.ArchivedReadOnly,
        `Archived product "${existing.sku}" is read-only and cannot be modified.`,
      );
    }

    const isLifecycleChange =
      data.lifecycleStatus !== undefined && data.lifecycleStatus !== existing.lifecycleStatus;

    if (isLifecycleChange) {
      // Lifecycle transitions additionally require LIFECYCLE permission.
      this.assertAuthorized(ctx, CATALOGUE_PERMISSIONS.LIFECYCLE, true);

      if (!isValidLifecycleTransition(existing.lifecycleStatus, data.lifecycleStatus!)) {
        throw new CatalogueError(
          CatalogueErrorCode.InvalidLifecycleTransition,
          `Invalid lifecycle transition from "${existing.lifecycleStatus}" to "${data.lifecycleStatus}".`,
          { from: existing.lifecycleStatus, to: data.lifecycleStatus! },
        );
      }
    }

    const nextSku = data.sku ?? existing.sku;
    if (nextSku !== existing.sku) {
      const colliding = await this.repository.getBySku(auth.tenantId, nextSku);
      if (colliding && colliding.id !== existing.id) {
        throw new CatalogueError(
          CatalogueErrorCode.DuplicateSku,
          `SKU "${nextSku}" already exists in tenant "${auth.tenantId}".`,
          { sku: nextSku },
        );
      }
    }

    // Validate only when assigning a new/changed category so existing archived
    // references remain preserved on unrelated product updates.
    if (
      'categoryId' in data &&
      data.categoryId !== undefined &&
      data.categoryId !== existing.categoryId
    ) {
      await this.assertAssignableCategory(auth.tenantId, data.categoryId);
    }

    const now = this.clock().toISOString();
    const nextRecord: ProductRecord = {
      ...existing,
      sku: nextSku,
      nameEn: data.nameEn ?? existing.nameEn,
      nameUr: data.nameUr ?? existing.nameUr,
      description: 'description' in data ? (data.description ?? null) : existing.description,
      classification: data.classification ?? existing.classification,
      lifecycleStatus: data.lifecycleStatus ?? existing.lifecycleStatus,
      brandId: 'brandId' in data ? (data.brandId ?? null) : existing.brandId,
      categoryId: 'categoryId' in data ? (data.categoryId ?? null) : existing.categoryId,
      principalId: 'principalId' in data ? (data.principalId ?? null) : existing.principalId,
      supplierId: 'supplierId' in data ? (data.supplierId ?? null) : existing.supplierId,
      version: existing.version + 1,
      updatedAt: now,
      updatedBy: auth.actorId,
      deactivatedAt:
        isLifecycleChange && data.lifecycleStatus === ProductLifecycleStatus.Active
          ? null
          : existing.deactivatedAt,
      deactivationReason:
        isLifecycleChange && data.lifecycleStatus === ProductLifecycleStatus.Active
          ? null
          : existing.deactivationReason,
    };

    const changes = computeChanges(existing, nextRecord);
    if (changes.length === 0) {
      throw new CatalogueError(
        CatalogueErrorCode.ValidationError,
        'No effective changes detected for product update.',
      );
    }

    const updated = await this.repository.update(
      auth.tenantId,
      productId,
      data.expectedVersion,
      nextRecord,
    );

    const eventType = isLifecycleChange
      ? CATALOGUE_EVENT_TYPES.LIFECYCLE_CHANGED
      : CATALOGUE_EVENT_TYPES.UPDATED;

    await this.recordAudit({
      tenantId: auth.tenantId,
      actorId: auth.actorId,
      correlationId: auth.correlationId,
      idempotencyKey: auth.idempotencyKey!,
      occurredAt: now,
      eventType,
      product: updated,
      summary: isLifecycleChange
        ? `Transitioned ${updated.sku} from ${existing.lifecycleStatus} to ${updated.lifecycleStatus}.`
        : `Updated product ${updated.sku} (${changes.map((c) => c.field).join(', ')}).`,
      changes,
    });

    return updated;
  }

  async deactivateProduct(
    ctx: CatalogueExecutionContext,
    rawProductId: string,
    rawInput: ProductDeactivateInput,
  ): Promise<ProductRecord> {
    const auth = this.assertAuthorized(ctx, CATALOGUE_PERMISSIONS.LIFECYCLE, true);
    const productId = asProductId(validateIdentifier(rawProductId, 'productId'));
    const data = validateProductDeactivateInput(rawInput, auth.tenantId);

    const existing = await this.repository.getById(auth.tenantId, productId);
    if (!existing) {
      throw new CatalogueError(
        CatalogueErrorCode.NotFound,
        `Product "${productId}" was not found in tenant scope.`,
      );
    }

    if (existing.lifecycleStatus === ProductLifecycleStatus.Archived) {
      throw new CatalogueError(
        CatalogueErrorCode.ArchivedReadOnly,
        `Archived product "${existing.sku}" is already archived and read-only.`,
      );
    }

    if (!isValidLifecycleTransition(existing.lifecycleStatus, data.targetStatus)) {
      throw new CatalogueError(
        CatalogueErrorCode.InvalidLifecycleTransition,
        `Cannot deactivate product from "${existing.lifecycleStatus}" to "${data.targetStatus}".`,
        { from: existing.lifecycleStatus, to: data.targetStatus },
      );
    }

    const now = this.clock().toISOString();
    const deactivatedRecord: ProductRecord = {
      ...existing,
      lifecycleStatus: data.targetStatus,
      deactivatedAt: now,
      deactivationReason: data.reason,
      version: existing.version + 1,
      updatedAt: now,
      updatedBy: auth.actorId,
    };

    const updated = await this.repository.deactivate(
      auth.tenantId,
      productId,
      data.expectedVersion,
      deactivatedRecord,
    );

    const changes = computeChanges(existing, updated);

    await this.recordAudit({
      tenantId: auth.tenantId,
      actorId: auth.actorId,
      correlationId: auth.correlationId,
      idempotencyKey: auth.idempotencyKey!,
      occurredAt: now,
      eventType: CATALOGUE_EVENT_TYPES.DEACTIVATED,
      product: updated,
      summary: `Deactivated product ${updated.sku} to ${updated.lifecycleStatus}: ${data.reason}`,
      changes,
    });

    return updated;
  }
}
