/**
 * Shared Product Catalogue domain contracts, lifecycle rules, and deterministic
 * validation helpers for DISTROVA Phase 2 (Core Distribution Operations).
 *
 * DB-agnostic and isomorphic (safe for browser and Node.js).
 * Does NOT include inventory, FEFO, warehouse, pricing, or scheme logic.
 */

import { DomainId } from './constants.ts';
import type { ActorId, PermissionCode, TenantId } from './security.ts';

declare const productIdBrand: unique symbol;
declare const brandIdBrand: unique symbol;
declare const categoryIdBrand: unique symbol;
declare const principalIdBrand: unique symbol;
declare const supplierIdBrand: unique symbol;

export type ProductId = string & { readonly [productIdBrand]: true };
export type BrandId = string & { readonly [brandIdBrand]: true };
export type CategoryId = string & { readonly [categoryIdBrand]: true };
export type PrincipalId = string & { readonly [principalIdBrand]: true };
export type SupplierId = string & { readonly [supplierIdBrand]: true };

export enum ProductClassification {
  CoreGoods = 'core_goods',
  Packaging = 'packaging',
  Promotional = 'promotional',
  Other = 'other',
}

export enum ProductLifecycleStatus {
  Draft = 'draft',
  Active = 'active',
  Discontinued = 'discontinued',
  Archived = 'archived',
}

export const CATALOGUE_PERMISSIONS = {
  READ: `${DomainId.CoreDistribution}:catalogue:read` as PermissionCode,
  WRITE: `${DomainId.CoreDistribution}:catalogue:write` as PermissionCode,
  LIFECYCLE: `${DomainId.CoreDistribution}:catalogue:lifecycle` as PermissionCode,
} as const;

export const CATALOGUE_EVENT_TYPES = {
  CREATED: 'core.distribution.product.created',
  UPDATED: 'core.distribution.product.updated',
  LIFECYCLE_CHANGED: 'core.distribution.product.lifecycle_changed',
  DEACTIVATED: 'core.distribution.product.deactivated',
} as const;

export type CatalogueEventType =
  (typeof CATALOGUE_EVENT_TYPES)[keyof typeof CATALOGUE_EVENT_TYPES];

export enum CatalogueErrorCode {
  ValidationError = 'VALIDATION_ERROR',
  DuplicateSku = 'DUPLICATE_SKU',
  NotFound = 'NOT_FOUND',
  InvalidLifecycleTransition = 'INVALID_LIFECYCLE_TRANSITION',
  VersionConflict = 'VERSION_CONFLICT',
  TenantMismatch = 'TENANT_MISMATCH',
  PermissionDenied = 'PERMISSION_DENIED',
  ArchivedReadOnly = 'ARCHIVED_READ_ONLY',
}

export class CatalogueError extends Error {
  readonly code: CatalogueErrorCode;
  readonly details?: Readonly<Record<string, string | number | boolean | null>>;

  constructor(
    code: CatalogueErrorCode,
    message: string,
    details?: Readonly<Record<string, string | number | boolean | null>>,
  ) {
    super(message);
    this.name = 'CatalogueError';
    this.code = code;
    this.details = details;
  }
}

export interface ProductRecord {
  readonly id: ProductId;
  readonly tenantId: TenantId;
  readonly sku: string;
  readonly nameEn: string;
  readonly nameUr: string;
  readonly description: string | null;
  readonly classification: ProductClassification;
  readonly lifecycleStatus: ProductLifecycleStatus;
  readonly brandId: BrandId | null;
  readonly categoryId: CategoryId | null;
  readonly principalId: PrincipalId | null;
  readonly supplierId: SupplierId | null;
  readonly version: number;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly createdBy: ActorId;
  readonly updatedBy: ActorId;
  readonly deactivatedAt: string | null;
  readonly deactivationReason: string | null;
}

export interface ProductFieldChange {
  readonly field: string;
  readonly previousValue: string | number | null;
  readonly nextValue: string | number | null;
}

export interface ProductHistoryEntry {
  readonly id: string;
  readonly tenantId: TenantId;
  readonly productId: ProductId;
  readonly eventType: CatalogueEventType;
  readonly actorId: ActorId;
  readonly occurredAt: string;
  readonly correlationId: string;
  readonly idempotencyKey: string;
  readonly version: number;
  readonly summary: string;
  readonly changes: readonly ProductFieldChange[];
}

export interface ProductAuditEventPayload {
  readonly productId: ProductId;
  readonly sku: string;
  readonly lifecycleStatus: ProductLifecycleStatus;
  readonly version: number;
  readonly summary: string;
  readonly changes: readonly ProductFieldChange[];
}

export interface ProductCreateInput {
  readonly tenantId?: TenantId;
  readonly sku: string;
  readonly nameEn: string;
  readonly nameUr: string;
  readonly description?: string | null;
  readonly classification?: ProductClassification;
  readonly brandId?: string | null;
  readonly categoryId?: string | null;
  readonly principalId?: string | null;
  readonly supplierId?: string | null;
}

export interface ValidatedProductCreateData {
  readonly sku: string;
  readonly nameEn: string;
  readonly nameUr: string;
  readonly description: string | null;
  readonly classification: ProductClassification;
  readonly brandId: BrandId | null;
  readonly categoryId: CategoryId | null;
  readonly principalId: PrincipalId | null;
  readonly supplierId: SupplierId | null;
}

export interface ProductUpdateInput {
  readonly tenantId?: TenantId;
  readonly expectedVersion: number;
  readonly sku?: string;
  readonly nameEn?: string;
  readonly nameUr?: string;
  readonly description?: string | null;
  readonly classification?: ProductClassification;
  readonly lifecycleStatus?: ProductLifecycleStatus;
  readonly brandId?: string | null;
  readonly categoryId?: string | null;
  readonly principalId?: string | null;
  readonly supplierId?: string | null;
}

export interface ValidatedProductUpdateData {
  readonly expectedVersion: number;
  readonly sku?: string;
  readonly nameEn?: string;
  readonly nameUr?: string;
  readonly description?: string | null;
  readonly classification?: ProductClassification;
  readonly lifecycleStatus?: ProductLifecycleStatus;
  readonly brandId?: BrandId | null;
  readonly categoryId?: CategoryId | null;
  readonly principalId?: PrincipalId | null;
  readonly supplierId?: SupplierId | null;
}

export interface ProductDeactivateInput {
  readonly tenantId?: TenantId;
  readonly expectedVersion: number;
  readonly reason: string;
  readonly targetStatus?: ProductLifecycleStatus.Discontinued | ProductLifecycleStatus.Archived;
}

export interface ProductListFilter {
  readonly search?: string;
  readonly lifecycleStatus?: ProductLifecycleStatus;
  readonly classification?: ProductClassification;
  readonly brandId?: BrandId;
  readonly categoryId?: CategoryId;
  readonly principalId?: PrincipalId;
  readonly supplierId?: SupplierId;
  readonly limit?: number;
  readonly offset?: number;
}

export interface ProductListResult {
  readonly items: readonly ProductRecord[];
  readonly total: number;
  readonly limit: number;
  readonly offset: number;
}

const SKU_PATTERN = /^[A-Z0-9][A-Z0-9._-]{1,63}$/;
const SAFE_ID_PATTERN = /^[a-zA-Z0-9._:-]{1,128}$/;
const CONTROL_CHAR_PATTERN = /[\u0000-\u001F\u007F]/;

const ALLOWED_LIFECYCLE_TRANSITIONS: Readonly<
  Record<ProductLifecycleStatus, readonly ProductLifecycleStatus[]>
> = {
  [ProductLifecycleStatus.Draft]: [
    ProductLifecycleStatus.Active,
    ProductLifecycleStatus.Archived,
  ],
  [ProductLifecycleStatus.Active]: [
    ProductLifecycleStatus.Discontinued,
    ProductLifecycleStatus.Archived,
  ],
  [ProductLifecycleStatus.Discontinued]: [
    ProductLifecycleStatus.Active,
    ProductLifecycleStatus.Archived,
  ],
  [ProductLifecycleStatus.Archived]: [],
};

const VALID_CLASSIFICATIONS = new Set<string>(Object.values(ProductClassification));
const VALID_LIFECYCLE_STATUSES = new Set<string>(Object.values(ProductLifecycleStatus));

const IMMUTABLE_UPDATE_FIELDS = new Set<string>([
  'id',
  'createdAt',
  'updatedAt',
  'createdBy',
  'updatedBy',
  'version',
  'deactivatedAt',
  'deactivationReason',
]);

export function asProductId(value: string): ProductId {
  return value as ProductId;
}

export function isValidLifecycleTransition(
  from: ProductLifecycleStatus,
  to: ProductLifecycleStatus,
): boolean {
  if (from === to) {
    return false;
  }
  return ALLOWED_LIFECYCLE_TRANSITIONS[from].includes(to);
}

export function normalizeSku(raw: unknown): string {
  if (typeof raw !== 'string') {
    throw new CatalogueError(CatalogueErrorCode.ValidationError, 'SKU must be a string.');
  }
  if (CONTROL_CHAR_PATTERN.test(raw)) {
    throw new CatalogueError(
      CatalogueErrorCode.ValidationError,
      'SKU cannot contain control characters.',
    );
  }
  const normalized = raw.trim().replace(/\s+/g, '-').toUpperCase();
  if (!SKU_PATTERN.test(normalized)) {
    throw new CatalogueError(
      CatalogueErrorCode.ValidationError,
      `Invalid SKU format: "${raw}". Must be 2-64 alphanumeric characters (may include ".", "_", "-").`,
    );
  }
  return normalized;
}

export function validateIdentifier(raw: unknown, fieldName: string): string {
  if (typeof raw !== 'string') {
    throw new CatalogueError(
      CatalogueErrorCode.ValidationError,
      `${fieldName} must be a non-empty string.`,
    );
  }
  const trimmed = raw.trim();
  if (!SAFE_ID_PATTERN.test(trimmed)) {
    throw new CatalogueError(
      CatalogueErrorCode.ValidationError,
      `Invalid ${fieldName} identifier format.`,
    );
  }
  return trimmed;
}

function validateOptionalRefId<T extends string>(
  raw: unknown,
  fieldName: string,
): T | null {
  if (raw === undefined || raw === null) {
    return null;
  }
  return validateIdentifier(raw, fieldName) as T;
}

function validateRequiredText(raw: unknown, fieldName: string, maxLength: number): string {
  if (typeof raw !== 'string') {
    throw new CatalogueError(
      CatalogueErrorCode.ValidationError,
      `${fieldName} is required and must be a string.`,
    );
  }
  if (CONTROL_CHAR_PATTERN.test(raw)) {
    throw new CatalogueError(
      CatalogueErrorCode.ValidationError,
      `${fieldName} cannot contain control characters.`,
    );
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    throw new CatalogueError(CatalogueErrorCode.ValidationError, `${fieldName} cannot be empty.`);
  }
  if (trimmed.length > maxLength) {
    throw new CatalogueError(
      CatalogueErrorCode.ValidationError,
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
    throw new CatalogueError(
      CatalogueErrorCode.ValidationError,
      'description must be a string or null.',
    );
  }
  if (raw.includes('\0')) {
    throw new CatalogueError(
      CatalogueErrorCode.ValidationError,
      'description cannot contain null bytes.',
    );
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return null;
  }
  if (trimmed.length > 2000) {
    throw new CatalogueError(
      CatalogueErrorCode.ValidationError,
      'description exceeds maximum length of 2000 characters.',
    );
  }
  return trimmed;
}

function validateClassification(raw: unknown): ProductClassification {
  if (raw === undefined) {
    return ProductClassification.CoreGoods;
  }
  if (typeof raw !== 'string' || !VALID_CLASSIFICATIONS.has(raw)) {
    throw new CatalogueError(
      CatalogueErrorCode.ValidationError,
      `Invalid product classification: "${String(raw)}".`,
    );
  }
  return raw as ProductClassification;
}

function validateExpectedVersion(raw: unknown): number {
  if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < 1) {
    throw new CatalogueError(
      CatalogueErrorCode.ValidationError,
      'expectedVersion must be a positive integer.',
    );
  }
  return raw;
}

function assertTenantPayloadMatches(payload: Record<string, unknown>, targetTenantId: TenantId): void {
  if ('tenantId' in payload && payload.tenantId !== undefined) {
    const provided = validateIdentifier(payload.tenantId, 'tenantId');
    if (provided !== targetTenantId) {
      throw new CatalogueError(
        CatalogueErrorCode.TenantMismatch,
        'Payload tenantId does not match the authorized tenant context.',
      );
    }
  }
}

export function validateProductCreateInput(
  rawInput: unknown,
  targetTenantId: TenantId,
): ValidatedProductCreateData {
  if (typeof rawInput !== 'object' || rawInput === null || Array.isArray(rawInput)) {
    throw new CatalogueError(
      CatalogueErrorCode.ValidationError,
      'Product creation input must be a plain object.',
    );
  }

  const record = rawInput as Record<string, unknown>;
  assertTenantPayloadMatches(record, targetTenantId);

  return {
    sku: normalizeSku(record.sku),
    nameEn: validateRequiredText(record.nameEn, 'nameEn', 200),
    nameUr: validateRequiredText(record.nameUr, 'nameUr', 200),
    description: validateOptionalDescription(record.description),
    classification: validateClassification(record.classification),
    brandId: validateOptionalRefId<BrandId>(record.brandId, 'brandId'),
    categoryId: validateOptionalRefId<CategoryId>(record.categoryId, 'categoryId'),
    principalId: validateOptionalRefId<PrincipalId>(record.principalId, 'principalId'),
    supplierId: validateOptionalRefId<SupplierId>(record.supplierId, 'supplierId'),
  };
}

export function validateProductUpdateInput(
  rawInput: unknown,
  targetTenantId: TenantId,
): ValidatedProductUpdateData {
  if (typeof rawInput !== 'object' || rawInput === null || Array.isArray(rawInput)) {
    throw new CatalogueError(
      CatalogueErrorCode.ValidationError,
      'Product update input must be a plain object.',
    );
  }

  const record = rawInput as Record<string, unknown>;
  assertTenantPayloadMatches(record, targetTenantId);

  for (const key of Object.keys(record)) {
    if (IMMUTABLE_UPDATE_FIELDS.has(key)) {
      throw new CatalogueError(
        CatalogueErrorCode.ValidationError,
        `Field "${key}" is immutable and cannot be updated.`,
      );
    }
  }

  const expectedVersion = validateExpectedVersion(record.expectedVersion);

  const patch: {
    expectedVersion: number;
    sku?: string;
    nameEn?: string;
    nameUr?: string;
    description?: string | null;
    classification?: ProductClassification;
    lifecycleStatus?: ProductLifecycleStatus;
    brandId?: BrandId | null;
    categoryId?: CategoryId | null;
    principalId?: PrincipalId | null;
    supplierId?: SupplierId | null;
  } = { expectedVersion };

  let hasChange = false;

  if ('sku' in record && record.sku !== undefined) {
    patch.sku = normalizeSku(record.sku);
    hasChange = true;
  }
  if ('nameEn' in record && record.nameEn !== undefined) {
    patch.nameEn = validateRequiredText(record.nameEn, 'nameEn', 200);
    hasChange = true;
  }
  if ('nameUr' in record && record.nameUr !== undefined) {
    patch.nameUr = validateRequiredText(record.nameUr, 'nameUr', 200);
    hasChange = true;
  }
  if ('description' in record) {
    patch.description = validateOptionalDescription(record.description);
    hasChange = true;
  }
  if ('classification' in record && record.classification !== undefined) {
    patch.classification = validateClassification(record.classification);
    hasChange = true;
  }
  if ('lifecycleStatus' in record && record.lifecycleStatus !== undefined) {
    if (
      typeof record.lifecycleStatus !== 'string' ||
      !VALID_LIFECYCLE_STATUSES.has(record.lifecycleStatus)
    ) {
      throw new CatalogueError(
        CatalogueErrorCode.ValidationError,
        `Invalid lifecycleStatus: "${String(record.lifecycleStatus)}".`,
      );
    }
    patch.lifecycleStatus = record.lifecycleStatus as ProductLifecycleStatus;
    hasChange = true;
  }
  if ('brandId' in record) {
    patch.brandId = validateOptionalRefId<BrandId>(record.brandId, 'brandId');
    hasChange = true;
  }
  if ('categoryId' in record) {
    patch.categoryId = validateOptionalRefId<CategoryId>(record.categoryId, 'categoryId');
    hasChange = true;
  }
  if ('principalId' in record) {
    patch.principalId = validateOptionalRefId<PrincipalId>(record.principalId, 'principalId');
    hasChange = true;
  }
  if ('supplierId' in record) {
    patch.supplierId = validateOptionalRefId<SupplierId>(record.supplierId, 'supplierId');
    hasChange = true;
  }

  if (!hasChange) {
    throw new CatalogueError(
      CatalogueErrorCode.ValidationError,
      'At least one permitted mutable field must be provided for update.',
    );
  }

  return patch;
}

export function validateProductDeactivateInput(
  rawInput: unknown,
  targetTenantId: TenantId,
): {
  readonly expectedVersion: number;
  readonly reason: string;
  readonly targetStatus: ProductLifecycleStatus.Discontinued | ProductLifecycleStatus.Archived;
} {
  if (typeof rawInput !== 'object' || rawInput === null || Array.isArray(rawInput)) {
    throw new CatalogueError(
      CatalogueErrorCode.ValidationError,
      'Product deactivation input must be a plain object.',
    );
  }

  const record = rawInput as Record<string, unknown>;
  assertTenantPayloadMatches(record, targetTenantId);

  const expectedVersion = validateExpectedVersion(record.expectedVersion);
  const reason = validateRequiredText(record.reason, 'reason', 500);

  const targetStatus = record.targetStatus ?? ProductLifecycleStatus.Discontinued;
  if (
    targetStatus !== ProductLifecycleStatus.Discontinued &&
    targetStatus !== ProductLifecycleStatus.Archived
  ) {
    throw new CatalogueError(
      CatalogueErrorCode.ValidationError,
      'Deactivation targetStatus must be "discontinued" or "archived".',
    );
  }

  return { expectedVersion, reason, targetStatus };
}
