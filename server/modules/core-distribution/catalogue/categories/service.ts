/**
 * Product Category domain service for DISTROVA Phase 2 (Core Distribution).
 *
 * Enforces:
 * - Authenticated principal & tenant isolation via evaluateGovernanceGuard
 * - Explicit RBAC permissions (AI actors strictly blocked from mutations)
 * - Deterministic code normalization, bilingual English/Urdu names
 * - Same-tenant active parent checks, cycle prevention, and max depth = 8
 *   (including descendant subtree height when reparenting)
 * - Optimistic concurrency (`expectedVersion`)
 * - Service-level idempotency replay & conflicting-payload rejection
 * - Non-destructive archive blocked when active children or active products exist
 * - Append-only history and DomainEventBus event publication
 *
 * NON-ATOMIC LIMITATION (in-memory adapter):
 * Without a relational database transaction or transactional outbox, if
 * `appendHistory` or `eventBus.publish` throws after the repository write
 * succeeds, the category mutation remains persisted in memory while history,
 * event dispatch, and idempotency caching are incomplete. Callers must treat
 * such failures as partial writes requiring reconciliation before retry.
 */

import crypto from 'node:crypto';
import {
  ProductLifecycleStatus,
  validateIdentifier,
  type CategoryId,
} from '../../../../../src/shared/catalogue.ts';
import {
  assertNoHierarchyCycle,
  DEFAULT_MAX_HIERARCHY_DEPTH,
  normalizeTaxonomyCode,
  TAXONOMY_EVENT_TYPES,
  TAXONOMY_PERMISSIONS,
  TaxonomyError,
  TaxonomyErrorCode,
  TaxonomyLifecycleStatus,
  validateCategoryCreateInput,
  type CategoryCreateInput,
  type CategoryDeactivateInput,
  type CategoryRecord,
  type CategoryUpdateInput,
  type TaxonomyEventType,
  type TaxonomyFieldChange,
  type TaxonomyHistoryEntry,
} from '../../../../../src/shared/catalogueTaxonomy.ts';
import { DomainId } from '../../../../../src/shared/constants.ts';
import type { DomainEventEnvelope } from '../../../../../src/shared/events.ts';
import {
  evaluateGovernanceGuard,
  type AuthPrincipal,
  type PermissionCode,
  type TenantId,
} from '../../../../../src/shared/security.ts';
import type { DomainEventBus } from '../../../../events/eventBus.ts';
import type { ProductRepository } from '../repository.ts';
import type {
  CategoryListFilter,
  CategoryListResult,
  CategoryRepository,
} from './repository.ts';

export interface CategoryExecutionContext {
  readonly principal: AuthPrincipal;
  readonly targetTenantId: TenantId;
  readonly correlationId: string;
  readonly idempotencyKey?: string;
}

export interface CategoryAuditEventPayload {
  readonly categoryId: CategoryId;
  readonly code: string;
  readonly parentId: CategoryId | null;
  readonly lifecycleStatus: TaxonomyLifecycleStatus;
  readonly version: number;
  readonly summary: string;
  readonly changes: readonly TaxonomyFieldChange[];
}

export interface CachedCategoryMutation {
  readonly requestHash: string;
  readonly record: CategoryRecord;
}

/**
 * EXPLICITLY NON-PRODUCTION single-process service-level idempotency cache.
 * Uses unambiguous JSON tuple keys to prevent colon delimiter collisions.
 */
export class InMemoryCategoryIdempotencyStore {
  readonly isNonProductionStore = true as const;
  private readonly entries = new Map<string, CachedCategoryMutation>();
  private readonly maxEntries: number;

  constructor(maxEntries = 5000) {
    this.maxEntries = maxEntries;
  }

  get(scopedKey: string): CachedCategoryMutation | undefined {
    return this.entries.get(scopedKey);
  }

  set(scopedKey: string, value: CachedCategoryMutation): void {
    if (this.entries.size >= this.maxEntries && !this.entries.has(scopedKey)) {
      const oldest = this.entries.keys().next().value;
      if (oldest !== undefined) {
        this.entries.delete(oldest);
      }
    }
    this.entries.set(scopedKey, {
      requestHash: value.requestHash,
      record: Object.freeze({ ...value.record }),
    });
  }
}

export type ActiveProductReferenceChecker = (
  tenantId: TenantId,
  categoryId: CategoryId,
) => Promise<boolean>;

/**
 * Helper binding ProductRepository to CategoryService without introducing
 * circular module dependencies. Checks whether any ACTIVE product references
 * the category inside the same tenant scope.
 */
export function createProductCategoryReferenceChecker(
  productRepository: ProductRepository,
): ActiveProductReferenceChecker {
  return async (tenantId, categoryId) => {
    const result = await productRepository.list(tenantId, {
      categoryId,
      lifecycleStatus: ProductLifecycleStatus.Active,
      limit: 1,
      offset: 0,
    });
    return result.total > 0;
  };
}

export interface CategoryServiceOptions {
  readonly repository: CategoryRepository;
  readonly eventBus: DomainEventBus;
  readonly hasActiveProducts?: ActiveProductReferenceChecker;
  readonly idempotencyStore?: InMemoryCategoryIdempotencyStore;
  readonly maxDepth?: number;
  readonly clock?: () => Date;
  readonly idGenerator?: () => string;
}

const COMPARED_FIELDS: readonly (keyof CategoryRecord)[] = [
  'code',
  'nameEn',
  'nameUr',
  'description',
  'parentId',
  'lifecycleStatus',
  'deactivatedAt',
  'deactivationReason',
];

const IMMUTABLE_UPDATE_FIELDS = new Set<string>([
  'id',
  'version',
  'createdAt',
  'updatedAt',
  'createdBy',
  'updatedBy',
  'deactivatedAt',
  'deactivationReason',
  'lifecycleStatus',
]);

const CONTROL_CHAR_PATTERN = /[\u0000-\u001F\u007F]/;

function asCategoryId(value: string): CategoryId {
  return value as CategoryId;
}

function safeValidateId(raw: unknown, fieldName: string): string {
  try {
    return validateIdentifier(raw, fieldName);
  } catch (err) {
    throw new TaxonomyError(
      TaxonomyErrorCode.ValidationError,
      err instanceof Error ? err.message : `Invalid ${fieldName} identifier format.`,
    );
  }
}

function validateRequiredText(raw: unknown, fieldName: string, maxLength: number): string {
  if (typeof raw !== 'string') {
    throw new TaxonomyError(
      TaxonomyErrorCode.ValidationError,
      `${fieldName} is required and must be a string.`,
    );
  }
  if (CONTROL_CHAR_PATTERN.test(raw)) {
    throw new TaxonomyError(
      TaxonomyErrorCode.ValidationError,
      `${fieldName} cannot contain control characters.`,
    );
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    throw new TaxonomyError(TaxonomyErrorCode.ValidationError, `${fieldName} cannot be empty.`);
  }
  if (trimmed.length > maxLength) {
    throw new TaxonomyError(
      TaxonomyErrorCode.ValidationError,
      `${fieldName} exceeds maximum length of ${maxLength} characters.`,
    );
  }
  return trimmed;
}

function validateOptionalDescription(raw: unknown): string | null {
  if (raw === undefined || raw === null) {
    return null;
  }
  if (typeof raw !== 'string') {
    throw new TaxonomyError(
      TaxonomyErrorCode.ValidationError,
      'description must be a string or null.',
    );
  }
  if (raw.includes('\0')) {
    throw new TaxonomyError(
      TaxonomyErrorCode.ValidationError,
      'description cannot contain null bytes.',
    );
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return null;
  }
  if (trimmed.length > 2000) {
    throw new TaxonomyError(
      TaxonomyErrorCode.ValidationError,
      'description exceeds maximum length of 2000 characters.',
    );
  }
  return trimmed;
}

function validateExpectedVersion(raw: unknown): number {
  if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < 1) {
    throw new TaxonomyError(
      TaxonomyErrorCode.ValidationError,
      'expectedVersion must be a positive integer.',
    );
  }
  return raw;
}

function canonicalizeForHash(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonicalizeForHash);
  }
  if (value !== null && typeof value === 'object') {
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      sorted[key] = canonicalizeForHash((value as Record<string, unknown>)[key]);
    }
    return sorted;
  }
  return value;
}

function hashMutationPayload(targetId: string | null, input: unknown): string {
  const canonical = JSON.stringify(canonicalizeForHash({ targetId, input: input ?? null }));
  return crypto.createHash('sha256').update(canonical).digest('hex');
}

function computeChanges(before: CategoryRecord, after: CategoryRecord): TaxonomyFieldChange[] {
  const changes: TaxonomyFieldChange[] = [];
  for (const field of COMPARED_FIELDS) {
    const prev = before[field];
    const next = after[field];
    if (prev !== next) {
      changes.push({
        field,
        previousValue: prev === undefined ? null : (prev as string | number | boolean | null),
        nextValue: next === undefined ? null : (next as string | number | boolean | null),
      });
    }
  }
  return changes;
}

function buildTenantCategoryMap(items: readonly CategoryRecord[]): Map<CategoryId, CategoryRecord> {
  const map = new Map<CategoryId, CategoryRecord>();
  for (const item of items) {
    map.set(item.id, item);
  }
  return map;
}

export class CategoryService {
  private readonly repository: CategoryRepository;
  private readonly eventBus: DomainEventBus;
  private readonly hasActiveProducts?: ActiveProductReferenceChecker;
  private readonly idempotencyStore: InMemoryCategoryIdempotencyStore;
  private readonly maxDepth: number;
  private readonly clock: () => Date;
  private readonly idGenerator: () => string;

  constructor(options: CategoryServiceOptions) {
    this.repository = options.repository;
    this.eventBus = options.eventBus;
    this.hasActiveProducts = options.hasActiveProducts;
    this.idempotencyStore = options.idempotencyStore ?? new InMemoryCategoryIdempotencyStore();
    this.maxDepth = options.maxDepth ?? DEFAULT_MAX_HIERARCHY_DEPTH;
    this.clock = options.clock ?? (() => new Date());
    this.idGenerator = options.idGenerator ?? (() => crypto.randomUUID());
  }

  private assertAuthorized(
    ctx: CategoryExecutionContext,
    requiredPermission: PermissionCode,
    isStateMutating: boolean,
  ): {
    readonly tenantId: TenantId;
    readonly actorId: string;
    readonly correlationId: string;
    readonly idempotencyKey: string | null;
  } {
    if (!ctx?.principal) {
      throw new TaxonomyError(
        TaxonomyErrorCode.ValidationError,
        'Authenticated principal context is required.',
      );
    }

    const actorId = safeValidateId(ctx.principal.actorId, 'principal.actorId');
    const principalTenantId = safeValidateId(ctx.principal.tenantId, 'principal.tenantId');
    const targetTenantId = safeValidateId(ctx.targetTenantId, 'targetTenantId');
    const correlationId = safeValidateId(ctx.correlationId, 'correlationId');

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
      throw new TaxonomyError(
        isCrossTenant ? TaxonomyErrorCode.TenantMismatch : TaxonomyErrorCode.LifecycleBlocked,
        decision.reason,
        { reason: decision.reason },
      );
    }

    let idempotencyKey: string | null = null;
    if (isStateMutating) {
      idempotencyKey = safeValidateId(ctx.idempotencyKey, 'idempotencyKey');
    }

    return { tenantId: targetTenantId, actorId, correlationId, idempotencyKey };
  }

  private async executeIdempotent(
    tenantId: TenantId,
    operation: 'create' | 'update' | 'archive',
    idempotencyKey: string,
    targetId: string | null,
    rawInput: unknown,
    work: () => Promise<CategoryRecord>,
  ): Promise<CategoryRecord> {
    const scopedKey = JSON.stringify([tenantId, operation, idempotencyKey]);
    const requestHash = hashMutationPayload(targetId, rawInput);
    const cached = this.idempotencyStore.get(scopedKey);

    if (cached) {
      if (cached.requestHash !== requestHash) {
        throw new TaxonomyError(
          TaxonomyErrorCode.IdempotencyConflict,
          'Idempotency key was already used with a different request payload.',
          { operation },
        );
      }
      return Object.freeze({ ...cached.record });
    }

    const result = await work();
    // Cached ONLY after repository write, history append, and event publish succeed.
    this.idempotencyStore.set(scopedKey, { requestHash, record: result });
    return result;
  }

  private async loadAllTenantCategories(tenantId: TenantId): Promise<Map<CategoryId, CategoryRecord>> {
    const all: CategoryRecord[] = [];
    let offset = 0;
    const pageSize = 200;

    while (true) {
      const page = await this.repository.list(tenantId, { limit: pageSize, offset });
      all.push(...page.items);
      offset += page.items.length;
      if (page.items.length === 0 || offset >= page.total) {
        break;
      }
    }
    return buildTenantCategoryMap(all);
  }

  private computeSubtreeHeight(
    rootId: CategoryId,
    tenantCategories: Map<CategoryId, CategoryRecord>,
  ): number {
    const childrenByParent = new Map<CategoryId, CategoryId[]>();
    for (const item of tenantCategories.values()) {
      if (item.parentId !== null) {
        const list = childrenByParent.get(item.parentId) ?? [];
        list.push(item.id);
        childrenByParent.set(item.parentId, list);
      }
    }

    const visiting = new Set<CategoryId>();
    const dfs = (id: CategoryId): number => {
      if (visiting.has(id)) {
        return 0;
      }
      visiting.add(id);
      const children = childrenByParent.get(id) ?? [];
      let maxChildHeight = 0;
      for (const childId of children) {
        const h = 1 + dfs(childId);
        if (h > maxChildHeight) {
          maxChildHeight = h;
        }
      }
      visiting.delete(id);
      return maxChildHeight;
    };

    return dfs(rootId);
  }

  private async assertValidParentForAssignment(
    tenantId: TenantId,
    nodeId: CategoryId,
    proposedParentId: CategoryId | null,
    checkSubtreeHeight: boolean,
  ): Promise<void> {
    if (proposedParentId === null) {
      return;
    }

    if (proposedParentId === nodeId) {
      throw new TaxonomyError(
        TaxonomyErrorCode.HierarchyCycle,
        `Category "${nodeId}" cannot reference itself as parent.`,
        { reason: 'self_reference', nodeId, proposedParentId },
      );
    }

    const parent = await this.repository.getById(tenantId, proposedParentId);
    if (!parent) {
      throw new TaxonomyError(
        TaxonomyErrorCode.NotFound,
        `Parent category "${proposedParentId}" was not found in tenant scope.`,
        { parentId: proposedParentId },
      );
    }

    if (parent.lifecycleStatus !== TaxonomyLifecycleStatus.Active) {
      throw new TaxonomyError(
        TaxonomyErrorCode.ArchivedReadOnly,
        `Parent category "${parent.code}" is archived and cannot accept child categories.`,
        { parentId: parent.id },
      );
    }

    const allCategories = await this.loadAllTenantCategories(tenantId);
    const getParentId = (id: CategoryId): CategoryId | null => allCategories.get(id)?.parentId ?? null;

    const assignedDepth = assertNoHierarchyCycle(
      nodeId,
      proposedParentId,
      getParentId,
      this.maxDepth,
    );

    if (checkSubtreeHeight) {
      const subtreeHeight = this.computeSubtreeHeight(nodeId, allCategories);
      if (assignedDepth + subtreeHeight > this.maxDepth) {
        throw new TaxonomyError(
          TaxonomyErrorCode.MaxDepthExceeded,
          `Reparenting category "${nodeId}" would push descendants to depth ${assignedDepth + subtreeHeight}, exceeding maximum allowed depth of ${this.maxDepth}.`,
          { maxDepth: this.maxDepth, resultingDepth: assignedDepth + subtreeHeight },
        );
      }
    }
  }

  private async recordAudit(params: {
    readonly tenantId: TenantId;
    readonly actorId: string;
    readonly correlationId: string;
    readonly idempotencyKey: string;
    readonly occurredAt: string;
    readonly eventType: TaxonomyEventType;
    readonly category: CategoryRecord;
    readonly summary: string;
    readonly changes: readonly TaxonomyFieldChange[];
  }): Promise<TaxonomyHistoryEntry> {
    const entry: TaxonomyHistoryEntry = {
      id: this.idGenerator(),
      tenantId: params.tenantId,
      entityType: 'category',
      entityId: params.category.id,
      eventType: params.eventType,
      actorId: params.actorId,
      occurredAt: params.occurredAt,
      correlationId: params.correlationId,
      idempotencyKey: params.idempotencyKey,
      version: params.category.version,
      summary: params.summary,
      changes: params.changes,
    };

    const stored = await this.repository.appendHistory(entry);

    const event: DomainEventEnvelope<TaxonomyEventType, CategoryAuditEventPayload> = {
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
        categoryId: params.category.id,
        code: params.category.code,
        parentId: params.category.parentId,
        lifecycleStatus: params.category.lifecycleStatus,
        version: params.category.version,
        summary: params.summary,
        changes: params.changes,
      },
    };

    await this.eventBus.publish(event);
    return stored;
  }

  async createCategory(
    ctx: CategoryExecutionContext,
    rawInput: CategoryCreateInput,
  ): Promise<CategoryRecord> {
    const auth = this.assertAuthorized(ctx, TAXONOMY_PERMISSIONS.WRITE, true);
    const data = validateCategoryCreateInput(rawInput, auth.tenantId);

    return this.executeIdempotent(
      auth.tenantId,
      'create',
      auth.idempotencyKey!,
      null,
      rawInput,
      async () => {
        const existing = await this.repository.getByCode(auth.tenantId, data.code);
        if (existing) {
          throw new TaxonomyError(
            TaxonomyErrorCode.DuplicateCode,
            `Category code "${data.code}" already exists in tenant "${auth.tenantId}".`,
            { code: data.code },
          );
        }

        const newId = asCategoryId(this.idGenerator());
        await this.assertValidParentForAssignment(auth.tenantId, newId, data.parentId, false);

        const now = this.clock().toISOString();
        const record: CategoryRecord = {
          id: newId,
          tenantId: auth.tenantId,
          code: data.code,
          nameEn: data.nameEn,
          nameUr: data.nameUr,
          description: data.description,
          parentId: data.parentId,
          lifecycleStatus: TaxonomyLifecycleStatus.Active,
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
          eventType: TAXONOMY_EVENT_TYPES.CATEGORY_CREATED,
          category: created,
          summary: `Created category ${created.code}.`,
          changes: [
            { field: 'code', previousValue: null, nextValue: created.code },
            { field: 'nameEn', previousValue: null, nextValue: created.nameEn },
            { field: 'nameUr', previousValue: null, nextValue: created.nameUr },
            { field: 'parentId', previousValue: null, nextValue: created.parentId },
            { field: 'lifecycleStatus', previousValue: null, nextValue: created.lifecycleStatus },
          ],
        });

        return created;
      },
    );
  }

  async getCategory(ctx: CategoryExecutionContext, rawCategoryId: string): Promise<CategoryRecord> {
    const auth = this.assertAuthorized(ctx, TAXONOMY_PERMISSIONS.READ, false);
    const categoryId = asCategoryId(safeValidateId(rawCategoryId, 'categoryId'));

    const record = await this.repository.getById(auth.tenantId, categoryId);
    if (!record) {
      throw new TaxonomyError(
        TaxonomyErrorCode.NotFound,
        `Category "${categoryId}" was not found in tenant scope.`,
      );
    }
    return record;
  }

  async listCategories(
    ctx: CategoryExecutionContext,
    filter: CategoryListFilter = {},
  ): Promise<CategoryListResult> {
    const auth = this.assertAuthorized(ctx, TAXONOMY_PERMISSIONS.READ, false);
    return this.repository.list(auth.tenantId, filter);
  }

  async getCategoryHistory(
    ctx: CategoryExecutionContext,
    rawCategoryId: string,
  ): Promise<readonly TaxonomyHistoryEntry[]> {
    const auth = this.assertAuthorized(ctx, TAXONOMY_PERMISSIONS.READ, false);
    const categoryId = asCategoryId(safeValidateId(rawCategoryId, 'categoryId'));

    const existing = await this.repository.getById(auth.tenantId, categoryId);
    if (!existing) {
      throw new TaxonomyError(
        TaxonomyErrorCode.NotFound,
        `Category "${categoryId}" was not found in tenant scope.`,
      );
    }
    return this.repository.getHistory(auth.tenantId, categoryId);
  }

  async updateCategory(
    ctx: CategoryExecutionContext,
    rawCategoryId: string,
    rawInput: CategoryUpdateInput,
  ): Promise<CategoryRecord> {
    const auth = this.assertAuthorized(ctx, TAXONOMY_PERMISSIONS.WRITE, true);
    const categoryId = asCategoryId(safeValidateId(rawCategoryId, 'categoryId'));

    if (typeof rawInput !== 'object' || rawInput === null || Array.isArray(rawInput)) {
      throw new TaxonomyError(
        TaxonomyErrorCode.ValidationError,
        'Category update input must be a plain object.',
      );
    }

    const record = rawInput as unknown as Record<string, unknown>;
    if ('tenantId' in record && record.tenantId !== undefined) {
      const provided = safeValidateId(record.tenantId, 'tenantId');
      if (provided !== auth.tenantId) {
        throw new TaxonomyError(
          TaxonomyErrorCode.TenantMismatch,
          'Payload tenantId does not match the authorized tenant context.',
        );
      }
    }

    for (const key of Object.keys(record)) {
      if (IMMUTABLE_UPDATE_FIELDS.has(key)) {
        throw new TaxonomyError(
          TaxonomyErrorCode.ValidationError,
          `Field "${key}" is immutable and cannot be updated.`,
        );
      }
    }

    const expectedVersion = validateExpectedVersion(record.expectedVersion);

    const patch: {
      code?: string;
      nameEn?: string;
      nameUr?: string;
      description?: string | null;
      parentId?: CategoryId | null;
    } = {};
    let hasField = false;

    if ('code' in record && record.code !== undefined) {
      patch.code = normalizeTaxonomyCode(record.code, 'code');
      hasField = true;
    }
    if ('nameEn' in record && record.nameEn !== undefined) {
      patch.nameEn = validateRequiredText(record.nameEn, 'nameEn', 200);
      hasField = true;
    }
    if ('nameUr' in record && record.nameUr !== undefined) {
      patch.nameUr = validateRequiredText(record.nameUr, 'nameUr', 200);
      hasField = true;
    }
    if ('description' in record) {
      patch.description = validateOptionalDescription(record.description);
      hasField = true;
    }
    if ('parentId' in record && record.parentId !== undefined) {
      patch.parentId =
        record.parentId === null
          ? null
          : asCategoryId(safeValidateId(record.parentId, 'parentId'));
      hasField = true;
    }

    if (!hasField) {
      throw new TaxonomyError(
        TaxonomyErrorCode.ValidationError,
        'At least one permitted mutable field must be provided for category update.',
      );
    }

    return this.executeIdempotent(
      auth.tenantId,
      'update',
      auth.idempotencyKey!,
      categoryId,
      rawInput,
      async () => {
        const existing = await this.repository.getById(auth.tenantId, categoryId);
        if (!existing) {
          throw new TaxonomyError(
            TaxonomyErrorCode.NotFound,
            `Category "${categoryId}" was not found in tenant scope.`,
          );
        }

        if (existing.lifecycleStatus === TaxonomyLifecycleStatus.Archived) {
          throw new TaxonomyError(
            TaxonomyErrorCode.ArchivedReadOnly,
            `Archived category "${existing.code}" is read-only and cannot be modified.`,
          );
        }

        if (existing.version !== expectedVersion) {
          throw new TaxonomyError(
            TaxonomyErrorCode.VersionConflict,
            `Expected version ${expectedVersion}, but current version is ${existing.version}.`,
            { expectedVersion, currentVersion: existing.version },
          );
        }

        const nextCode = patch.code ?? existing.code;
        if (nextCode !== existing.code) {
          const colliding = await this.repository.getByCode(auth.tenantId, nextCode);
          if (colliding && colliding.id !== existing.id) {
            throw new TaxonomyError(
              TaxonomyErrorCode.DuplicateCode,
              `Category code "${nextCode}" already exists in tenant "${auth.tenantId}".`,
              { code: nextCode },
            );
          }
        }

        const nextParentId = 'parentId' in patch ? (patch.parentId ?? null) : existing.parentId;
        if (nextParentId !== existing.parentId) {
          await this.assertValidParentForAssignment(auth.tenantId, categoryId, nextParentId, true);
        }

        const now = this.clock().toISOString();
        const nextRecord: CategoryRecord = {
          ...existing,
          code: nextCode,
          nameEn: patch.nameEn ?? existing.nameEn,
          nameUr: patch.nameUr ?? existing.nameUr,
          description: 'description' in patch ? (patch.description ?? null) : existing.description,
          parentId: nextParentId,
          version: existing.version + 1,
          updatedAt: now,
          updatedBy: auth.actorId,
        };

        const changes = computeChanges(existing, nextRecord);
        if (changes.length === 0) {
          throw new TaxonomyError(
            TaxonomyErrorCode.ValidationError,
            'No effective changes detected for category update.',
          );
        }

        const updated = await this.repository.update(
          auth.tenantId,
          categoryId,
          expectedVersion,
          nextRecord,
        );

        await this.recordAudit({
          tenantId: auth.tenantId,
          actorId: auth.actorId,
          correlationId: auth.correlationId,
          idempotencyKey: auth.idempotencyKey!,
          occurredAt: now,
          eventType: TAXONOMY_EVENT_TYPES.CATEGORY_UPDATED,
          category: updated,
          summary: `Updated category ${updated.code} (${changes.map((c) => c.field).join(', ')}).`,
          changes,
        });

        return updated;
      },
    );
  }

  async archiveCategory(
    ctx: CategoryExecutionContext,
    rawCategoryId: string,
    rawInput: CategoryDeactivateInput,
  ): Promise<CategoryRecord> {
    const auth = this.assertAuthorized(ctx, TAXONOMY_PERMISSIONS.LIFECYCLE, true);
    const categoryId = asCategoryId(safeValidateId(rawCategoryId, 'categoryId'));

    if (typeof rawInput !== 'object' || rawInput === null || Array.isArray(rawInput)) {
      throw new TaxonomyError(
        TaxonomyErrorCode.ValidationError,
        'Category archive input must be a plain object.',
      );
    }

    const record = rawInput as unknown as Record<string, unknown>;
    if ('tenantId' in record && record.tenantId !== undefined) {
      const provided = safeValidateId(record.tenantId, 'tenantId');
      if (provided !== auth.tenantId) {
        throw new TaxonomyError(
          TaxonomyErrorCode.TenantMismatch,
          'Payload tenantId does not match the authorized tenant context.',
        );
      }
    }

    const expectedVersion = validateExpectedVersion(record.expectedVersion);
    const reason = validateRequiredText(record.reason, 'reason', 500);

    return this.executeIdempotent(
      auth.tenantId,
      'archive',
      auth.idempotencyKey!,
      categoryId,
      rawInput,
      async () => {
        const existing = await this.repository.getById(auth.tenantId, categoryId);
        if (!existing) {
          throw new TaxonomyError(
            TaxonomyErrorCode.NotFound,
            `Category "${categoryId}" was not found in tenant scope.`,
          );
        }

        if (existing.lifecycleStatus === TaxonomyLifecycleStatus.Archived) {
          throw new TaxonomyError(
            TaxonomyErrorCode.ArchivedReadOnly,
            `Category "${existing.code}" is already archived and read-only.`,
          );
        }

        if (existing.version !== expectedVersion) {
          throw new TaxonomyError(
            TaxonomyErrorCode.VersionConflict,
            `Expected version ${expectedVersion}, but current version is ${existing.version}.`,
            { expectedVersion, currentVersion: existing.version },
          );
        }

        const hasChildren = await this.repository.hasActiveChildren(auth.tenantId, categoryId);
        if (hasChildren) {
          throw new TaxonomyError(
            TaxonomyErrorCode.LifecycleBlocked,
            `Cannot archive category "${existing.code}" while active child categories exist.`,
            { categoryId, reason: 'active_children' },
          );
        }

        if (this.hasActiveProducts) {
          const hasProducts = await this.hasActiveProducts(auth.tenantId, categoryId);
          if (hasProducts) {
            throw new TaxonomyError(
              TaxonomyErrorCode.LifecycleBlocked,
              `Cannot archive category "${existing.code}" while active products reference it.`,
              { categoryId, reason: 'active_products' },
            );
          }
        }

        const now = this.clock().toISOString();
        const archivedRecord: CategoryRecord = {
          ...existing,
          lifecycleStatus: TaxonomyLifecycleStatus.Archived,
          deactivatedAt: now,
          deactivationReason: reason,
          version: existing.version + 1,
          updatedAt: now,
          updatedBy: auth.actorId,
        };

        const updated = await this.repository.archive(
          auth.tenantId,
          categoryId,
          expectedVersion,
          archivedRecord,
        );

        const changes = computeChanges(existing, updated);

        await this.recordAudit({
          tenantId: auth.tenantId,
          actorId: auth.actorId,
          correlationId: auth.correlationId,
          idempotencyKey: auth.idempotencyKey!,
          occurredAt: now,
          eventType: TAXONOMY_EVENT_TYPES.CATEGORY_DEACTIVATED,
          category: updated,
          summary: `Archived category ${updated.code}: ${reason}`,
          changes,
        });

        return updated;
      },
    );
  }
}
