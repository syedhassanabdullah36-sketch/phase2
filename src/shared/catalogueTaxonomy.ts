/**
 * Shared P3.2 Product Taxonomy contracts and pure deterministic validation helpers:
 * - Hierarchical product categories
 * - Dimension-aware measurement units and exact BigInt rational conversions
 * - Product-specific packaging configurations (directly anchored to product base unit)
 * - Packaging-linked barcodes with GS1 Modulo-10 check-digit verification
 *
 * DB-agnostic and isomorphic (safe for browser and Node.js).
 * ZERO floating-point arithmetic. ZERO AI involvement.
 * All BigInt rational values serialize as decimal-integer strings over JSON.
 */

import {
  CATALOGUE_PERMISSIONS,
  validateIdentifier,
  type CategoryId,
  type ProductId,
} from './catalogue.ts';
import { RoundingMode } from './money.ts';
import { asScaledQuantity, type ScaledQuantity } from './quantity.ts';
import type { ActorId, TenantId } from './security.ts';

declare const unitIdBrand: unique symbol;
declare const unitConversionIdBrand: unique symbol;
declare const packagingIdBrand: unique symbol;
declare const barcodeIdBrand: unique symbol;

export type UnitId = string & { readonly [unitIdBrand]: true };
export type UnitConversionId = string & { readonly [unitConversionIdBrand]: true };
export type PackagingId = string & { readonly [packagingIdBrand]: true };
export type BarcodeId = string & { readonly [barcodeIdBrand]: true };

export function asUnitId(value: string): UnitId {
  return value as UnitId;
}

export function asUnitConversionId(value: string): UnitConversionId {
  return value as UnitConversionId;
}

export function asPackagingId(value: string): PackagingId {
  return value as PackagingId;
}

export function asBarcodeId(value: string): BarcodeId {
  return value as BarcodeId;
}

/**
 * Reuse existing catalogue RBAC permissions until original DISTROVA rbac.ts is
 * reconciled. Dedicated admin-level unit/conversion permissions can be layered
 * once P2.4 clears.
 */
export const TAXONOMY_PERMISSIONS = CATALOGUE_PERMISSIONS;

export const TAXONOMY_EVENT_TYPES = {
  CATEGORY_CREATED: 'core.distribution.category.created',
  CATEGORY_UPDATED: 'core.distribution.category.updated',
  CATEGORY_DEACTIVATED: 'core.distribution.category.deactivated',
  UNIT_CREATED: 'core.distribution.unit.created',
  UNIT_UPDATED: 'core.distribution.unit.updated',
  UNIT_DEACTIVATED: 'core.distribution.unit.deactivated',
  UNIT_CONVERSION_CREATED: 'core.distribution.unit_conversion.created',
  UNIT_CONVERSION_DEACTIVATED: 'core.distribution.unit_conversion.deactivated',
  PACKAGING_CREATED: 'core.distribution.packaging.created',
  PACKAGING_UPDATED: 'core.distribution.packaging.updated',
  PACKAGING_DEACTIVATED: 'core.distribution.packaging.deactivated',
  BARCODE_REGISTERED: 'core.distribution.barcode.registered',
  BARCODE_UPDATED: 'core.distribution.barcode.updated',
  BARCODE_DEACTIVATED: 'core.distribution.barcode.deactivated',
} as const;

export type TaxonomyEventType =
  (typeof TAXONOMY_EVENT_TYPES)[keyof typeof TAXONOMY_EVENT_TYPES];

/**
 * Separate error enum & class preserving P3.1 CatalogueErrorCode exhaustiveness
 * while following identical error shape conventions.
 */
export enum TaxonomyErrorCode {
  ValidationError = 'VALIDATION_ERROR',
  TenantMismatch = 'TENANT_MISMATCH',
  NotFound = 'NOT_FOUND',
  DuplicateCode = 'DUPLICATE_CODE',
  DuplicateBarcode = 'DUPLICATE_BARCODE',
  DimensionMismatch = 'DIMENSION_MISMATCH',
  InvalidConversionFactor = 'INVALID_CONVERSION_FACTOR',
  HierarchyCycle = 'HIERARCHY_CYCLE',
  MaxDepthExceeded = 'MAX_DEPTH_EXCEEDED',
  InvalidBarcodeFormat = 'INVALID_BARCODE_FORMAT',
  InvalidCheckDigit = 'INVALID_CHECK_DIGIT',
  ConversionLocked = 'CONVERSION_LOCKED',
  PackagingLocked = 'PACKAGING_LOCKED',
  PrimaryConflict = 'PRIMARY_CONFLICT',
  VersionConflict = 'VERSION_CONFLICT',
  IdempotencyConflict = 'IDEMPOTENCY_KEY_CONFLICT',
  ArchivedReadOnly = 'ARCHIVED_READ_ONLY',
  LifecycleBlocked = 'LIFECYCLE_BLOCKED',
}

export class TaxonomyError extends Error {
  readonly code: TaxonomyErrorCode;
  readonly details?: Readonly<Record<string, string | number | boolean | null>>;

  constructor(
    code: TaxonomyErrorCode,
    message: string,
    details?: Readonly<Record<string, string | number | boolean | null>>,
  ) {
    super(message);
    this.name = 'TaxonomyError';
    this.code = code;
    this.details = details;
  }
}

export const DEFAULT_MAX_HIERARCHY_DEPTH = 8 as const;

// ---------------------------------------------------------------------------
// Exact BigInt rational types (JSON-safe string serialization)
// ---------------------------------------------------------------------------

/** Normalized strictly positive rational number: numerator / denominator, gcd = 1n. */
export interface ExactRational {
  readonly numerator: bigint;
  readonly denominator: bigint;
}

/** JSON-transport representation of ExactRational using base-10 integer strings. */
export interface SerializedRational {
  readonly numerator: string;
  readonly denominator: string;
}

// ---------------------------------------------------------------------------
// Shared audit / lifecycle primitives
// ---------------------------------------------------------------------------

export enum TaxonomyLifecycleStatus {
  Active = 'active',
  Archived = 'archived',
}

export interface TaxonomyAuditFields {
  readonly version: number;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly createdBy: ActorId;
  readonly updatedBy: ActorId;
  readonly deactivatedAt: string | null;
  readonly deactivationReason: string | null;
}

export interface TaxonomyFieldChange {
  readonly field: string;
  readonly previousValue: string | number | boolean | null;
  readonly nextValue: string | number | boolean | null;
}

export interface TaxonomyHistoryEntry {
  readonly id: string;
  readonly tenantId: TenantId;
  readonly entityType: 'category' | 'unit' | 'unit_conversion' | 'packaging' | 'barcode';
  readonly entityId: string;
  readonly eventType: TaxonomyEventType;
  readonly actorId: ActorId;
  readonly occurredAt: string;
  readonly correlationId: string;
  readonly idempotencyKey: string;
  readonly version: number;
  readonly summary: string;
  readonly changes: readonly TaxonomyFieldChange[];
}

// ---------------------------------------------------------------------------
// 1. Hierarchical Product Categories
// ---------------------------------------------------------------------------

export interface CategoryRecord extends TaxonomyAuditFields {
  readonly id: CategoryId;
  readonly tenantId: TenantId;
  readonly code: string;
  readonly nameEn: string;
  readonly nameUr: string;
  readonly description: string | null;
  readonly parentId: CategoryId | null;
  readonly lifecycleStatus: TaxonomyLifecycleStatus;
}

export interface CategoryCreateInput {
  readonly tenantId?: TenantId;
  readonly code: string;
  readonly nameEn: string;
  readonly nameUr: string;
  readonly description?: string | null;
  readonly parentId?: string | null;
}

export interface ValidatedCategoryCreateData {
  readonly code: string;
  readonly nameEn: string;
  readonly nameUr: string;
  readonly description: string | null;
  readonly parentId: CategoryId | null;
}

export interface CategoryUpdateInput {
  readonly tenantId?: TenantId;
  readonly expectedVersion: number;
  readonly code?: string;
  readonly nameEn?: string;
  readonly nameUr?: string;
  readonly description?: string | null;
  readonly parentId?: string | null;
}

export interface CategoryDeactivateInput {
  readonly tenantId?: TenantId;
  readonly expectedVersion: number;
  readonly reason: string;
}

// ---------------------------------------------------------------------------
// 2. Dimension-Aware Measurement Units & Exact Conversions
// ---------------------------------------------------------------------------

export enum UnitDimension {
  Count = 'count',
  Mass = 'mass',
  Volume = 'volume',
  Length = 'length',
  Area = 'area',
}

export interface UnitRecord extends TaxonomyAuditFields {
  readonly id: UnitId;
  readonly tenantId: TenantId;
  readonly code: string;
  readonly symbol: string;
  readonly nameEn: string;
  readonly nameUr: string;
  readonly dimension: UnitDimension;
  readonly isBaseUnit: boolean;
  readonly precisionDecimals: 0 | 1 | 2 | 3;
  readonly lifecycleStatus: TaxonomyLifecycleStatus;
}

export interface UnitCreateInput {
  readonly tenantId?: TenantId;
  readonly code: string;
  readonly symbol: string;
  readonly nameEn: string;
  readonly nameUr: string;
  readonly dimension: UnitDimension;
  readonly isBaseUnit?: boolean;
  readonly precisionDecimals?: 0 | 1 | 2 | 3;
}

export interface ValidatedUnitCreateData {
  readonly code: string;
  readonly symbol: string;
  readonly nameEn: string;
  readonly nameUr: string;
  readonly dimension: UnitDimension;
  readonly isBaseUnit: boolean;
  readonly precisionDecimals: 0 | 1 | 2 | 3;
}

export interface UnitUpdateInput {
  readonly tenantId?: TenantId;
  readonly expectedVersion: number;
  readonly symbol?: string;
  readonly nameEn?: string;
  readonly nameUr?: string;
  readonly precisionDecimals?: 0 | 1 | 2 | 3;
}

export interface UnitDeactivateInput {
  readonly tenantId?: TenantId;
  readonly expectedVersion: number;
  readonly reason: string;
}

/**
 * Exact, immutable-once-referenced conversion definition between two units of
 * the exact same UnitDimension:
 *   convertedQty = sourceQty * (factor.numerator / factor.denominator)
 */
export interface UnitConversionRecord extends TaxonomyAuditFields {
  readonly id: UnitConversionId;
  readonly tenantId: TenantId;
  readonly fromUnitId: UnitId;
  readonly toUnitId: UnitId;
  readonly dimension: UnitDimension;
  readonly factor: SerializedRational;
  readonly effectiveFrom: string;
  readonly isLocked: boolean;
  readonly lifecycleStatus: TaxonomyLifecycleStatus;
}

export interface UnitConversionCreateInput {
  readonly tenantId?: TenantId;
  readonly fromUnitId: string;
  readonly toUnitId: string;
  readonly dimension: UnitDimension;
  readonly factor: SerializedRational;
  readonly effectiveFrom: string;
}

export interface ValidatedUnitConversionCreateData {
  readonly fromUnitId: UnitId;
  readonly toUnitId: UnitId;
  readonly dimension: UnitDimension;
  readonly factor: SerializedRational;
  readonly effectiveFrom: string;
}

export interface UnitConversionDeactivateInput {
  readonly tenantId?: TenantId;
  readonly expectedVersion: number;
  readonly reason: string;
}

// ---------------------------------------------------------------------------
// 3. Product-Specific Packaging Configurations
// ---------------------------------------------------------------------------

/**
 * Product-specific packaging unit configuration.
 *
 * AUTHORITATIVE CONVERSION INVARIANT:
 * `baseQtyPerPackage` is ALWAYS expressed directly against `baseUnitId`
 * (the product's base unit). The optional `parentPackagingId` field is strictly
 * informational/display hierarchy and MUST NOT become the authoritative
 * conversion path.
 */
export interface ProductPackagingRecord extends TaxonomyAuditFields {
  readonly id: PackagingId;
  readonly tenantId: TenantId;
  readonly productId: ProductId;
  readonly code: string;
  readonly nameEn: string;
  readonly nameUr: string;
  readonly unitId: UnitId;
  readonly baseUnitId: UnitId;
  readonly baseQtyPerPackage: SerializedRational;
  /** Optional display/structural parent packaging; never used for conversion math. */
  readonly parentPackagingId: PackagingId | null;
  readonly isDefaultStock: boolean;
  readonly isDefaultSales: boolean;
  readonly isDefaultPurchase: boolean;
  readonly grossWeightGrams: string | null;
  readonly netWeightGrams: string | null;
  readonly isLocked: boolean;
  readonly lifecycleStatus: TaxonomyLifecycleStatus;
}

export interface ProductPackagingCreateInput {
  readonly tenantId?: TenantId;
  readonly productId: string;
  readonly code: string;
  readonly nameEn: string;
  readonly nameUr: string;
  readonly unitId: string;
  readonly baseUnitId: string;
  readonly baseQtyPerPackage: SerializedRational;
  readonly parentPackagingId?: string | null;
  readonly isDefaultStock?: boolean;
  readonly isDefaultSales?: boolean;
  readonly isDefaultPurchase?: boolean;
  readonly grossWeightGrams?: string | null;
  readonly netWeightGrams?: string | null;
}

export interface ValidatedProductPackagingCreateData {
  readonly productId: ProductId;
  readonly code: string;
  readonly nameEn: string;
  readonly nameUr: string;
  readonly unitId: UnitId;
  readonly baseUnitId: UnitId;
  readonly baseQtyPerPackage: SerializedRational;
  readonly parentPackagingId: PackagingId | null;
  readonly isDefaultStock: boolean;
  readonly isDefaultSales: boolean;
  readonly isDefaultPurchase: boolean;
  readonly grossWeightGrams: string | null;
  readonly netWeightGrams: string | null;
}

export interface ProductPackagingUpdateInput {
  readonly tenantId?: TenantId;
  readonly expectedVersion: number;
  readonly nameEn?: string;
  readonly nameUr?: string;
  readonly parentPackagingId?: string | null;
  readonly isDefaultStock?: boolean;
  readonly isDefaultSales?: boolean;
  readonly isDefaultPurchase?: boolean;
  readonly grossWeightGrams?: string | null;
  readonly netWeightGrams?: string | null;
}

export interface ProductPackagingDeactivateInput {
  readonly tenantId?: TenantId;
  readonly expectedVersion: number;
  readonly reason: string;
}

// ---------------------------------------------------------------------------
// 4. Packaging-Linked Barcodes
// ---------------------------------------------------------------------------

export enum BarcodeSymbology {
  Ean8 = 'EAN8',
  Ean13 = 'EAN13',
  UpcA = 'UPCA',
  Itf14 = 'ITF14',
  Code128 = 'CODE128',
  Gs1_128 = 'GS1_128',
  Internal = 'INTERNAL',
}

export type GtinSymbology =
  | BarcodeSymbology.Ean8
  | BarcodeSymbology.Ean13
  | BarcodeSymbology.UpcA
  | BarcodeSymbology.Itf14;

export interface ProductBarcodeRecord extends TaxonomyAuditFields {
  readonly id: BarcodeId;
  readonly tenantId: TenantId;
  readonly productId: ProductId;
  readonly packagingId: PackagingId;
  readonly symbology: BarcodeSymbology;
  readonly value: string;
  readonly checkDigitVerified: boolean;
  readonly isPrimary: boolean;
  readonly lifecycleStatus: TaxonomyLifecycleStatus;
}

export interface ProductBarcodeCreateInput {
  readonly tenantId?: TenantId;
  readonly productId: string;
  readonly packagingId: string;
  readonly symbology: BarcodeSymbology;
  readonly value: string;
  readonly isPrimary?: boolean;
}

export interface ValidatedProductBarcodeCreateData {
  readonly productId: ProductId;
  readonly packagingId: PackagingId;
  readonly symbology: BarcodeSymbology;
  readonly value: string;
  readonly checkDigitVerified: boolean;
  readonly isPrimary: boolean;
}

export interface ProductBarcodeUpdateInput {
  readonly tenantId?: TenantId;
  readonly expectedVersion: number;
  readonly isPrimary?: boolean;
}

export interface ProductBarcodeDeactivateInput {
  readonly tenantId?: TenantId;
  readonly expectedVersion: number;
  readonly reason: string;
}

export interface BarcodeLookupResult {
  readonly barcode: ProductBarcodeRecord;
  readonly productId: ProductId;
  readonly packaging: ProductPackagingRecord;
  /** Direct authoritative conversion from scanned package to product base unit. */
  readonly directBaseQtyPerPackage: SerializedRational;
}

// ---------------------------------------------------------------------------
// Internal validation patterns
// ---------------------------------------------------------------------------

const CODE_PATTERN = /^[A-Z0-9][A-Z0-9._-]{0,63}$/;
const CONTROL_CHAR_PATTERN = /[\u0000-\u001F\u007F]/;
const STRICT_POSITIVE_INT_PATTERN = /^\d+$/;
const DIGITS_ONLY_PATTERN = /^\d+$/;
const PRINTABLE_ASCII_PATTERN = /^[\x20-\x7E]+$/;
const INTERNAL_BARCODE_PATTERN = /^[A-Z0-9][A-Z0-9._-]{2,63}$/;
const ISO_DATETIME_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;

const VALID_DIMENSIONS = new Set<string>(Object.values(UnitDimension));
const VALID_SYMBOLOGIES = new Set<string>(Object.values(BarcodeSymbology));

const GTIN_LENGTHS: Readonly<Record<GtinSymbology, number>> = {
  [BarcodeSymbology.Ean8]: 8,
  [BarcodeSymbology.Ean13]: 13,
  [BarcodeSymbology.UpcA]: 12,
  [BarcodeSymbology.Itf14]: 14,
};

function isGtinSymbology(symbology: BarcodeSymbology): symbology is GtinSymbology {
  return symbology in GTIN_LENGTHS;
}

function validateSafeRef<T extends string>(raw: unknown, fieldName: string): T {
  try {
    return validateIdentifier(raw, fieldName) as T;
  } catch (err) {
    throw new TaxonomyError(
      TaxonomyErrorCode.ValidationError,
      err instanceof Error ? err.message : `Invalid ${fieldName} identifier format.`,
    );
  }
}

function validateOptionalRef<T extends string>(raw: unknown, fieldName: string): T | null {
  if (raw === undefined || raw === null) {
    return null;
  }
  return validateSafeRef<T>(raw, fieldName);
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

function validateOptionalWeightGrams(raw: unknown, fieldName: string): string | null {
  if (raw === undefined || raw === null) {
    return null;
  }
  if (typeof raw !== 'string') {
    throw new TaxonomyError(
      TaxonomyErrorCode.ValidationError,
      `${fieldName} must be a positive integer string in grams or null.`,
    );
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return null;
  }
  if (!STRICT_POSITIVE_INT_PATTERN.test(trimmed)) {
    throw new TaxonomyError(
      TaxonomyErrorCode.ValidationError,
      `${fieldName} must contain digits only (non-negative integer grams as string).`,
    );
  }
  const parsed = BigInt(trimmed);
  if (parsed <= 0n) {
    throw new TaxonomyError(
      TaxonomyErrorCode.ValidationError,
      `${fieldName} must be strictly greater than zero grams.`,
    );
  }
  return parsed.toString();
}

function assertPlainObject(rawInput: unknown, label: string): Record<string, unknown> {
  if (typeof rawInput !== 'object' || rawInput === null || Array.isArray(rawInput)) {
    throw new TaxonomyError(
      TaxonomyErrorCode.ValidationError,
      `${label} must be a plain object.`,
    );
  }
  return rawInput as Record<string, unknown>;
}

function assertTenantPayloadMatches(
  payload: Record<string, unknown>,
  targetTenantId: TenantId,
): void {
  if ('tenantId' in payload && payload.tenantId !== undefined) {
    const provided = validateSafeRef<TenantId>(payload.tenantId, 'tenantId');
    if (provided !== targetTenantId) {
      throw new TaxonomyError(
        TaxonomyErrorCode.TenantMismatch,
        'Payload tenantId does not match the authorized tenant context.',
      );
    }
  }
}

export function normalizeTaxonomyCode(raw: unknown, fieldName = 'code'): string {
  if (typeof raw !== 'string') {
    throw new TaxonomyError(
      TaxonomyErrorCode.ValidationError,
      `${fieldName} must be a string.`,
    );
  }
  if (CONTROL_CHAR_PATTERN.test(raw)) {
    throw new TaxonomyError(
      TaxonomyErrorCode.ValidationError,
      `${fieldName} cannot contain control characters.`,
    );
  }
  const normalized = raw.trim().replace(/\s+/g, '-').toUpperCase();
  if (!CODE_PATTERN.test(normalized)) {
    throw new TaxonomyError(
      TaxonomyErrorCode.ValidationError,
      `Invalid ${fieldName} format: "${raw}". Must be 1-64 alphanumeric characters (may include ".", "_", "-").`,
    );
  }
  return normalized;
}

export function assertValidDimension(raw: unknown): UnitDimension {
  if (typeof raw !== 'string' || !VALID_DIMENSIONS.has(raw)) {
    throw new TaxonomyError(
      TaxonomyErrorCode.ValidationError,
      `Invalid unit dimension: "${String(raw)}".`,
    );
  }
  return raw as UnitDimension;
}

export function assertValidSymbology(raw: unknown): BarcodeSymbology {
  if (typeof raw !== 'string' || !VALID_SYMBOLOGIES.has(raw)) {
    throw new TaxonomyError(
      TaxonomyErrorCode.InvalidBarcodeFormat,
      `Invalid barcode symbology: "${String(raw)}".`,
    );
  }
  return raw as BarcodeSymbology;
}

// ---------------------------------------------------------------------------
// Pure deterministic BigInt rational & exact conversion helpers
// ---------------------------------------------------------------------------

/** Euclidean GCD over BigInt values. Always returns a non-negative bigint. */
export function gcdBigInt(a: bigint, b: bigint): bigint {
  let x = a < 0n ? -a : a;
  let y = b < 0n ? -b : b;
  while (y !== 0n) {
    const temp = x % y;
    x = y;
    y = temp;
  }
  return x;
}

/**
 * Normalize a strictly positive BigInt rational number using GCD reduction.
 * Rejects zero or negative numerators/denominators.
 */
export function normalizePositiveRational(numerator: bigint, denominator: bigint): ExactRational {
  if (typeof numerator !== 'bigint' || typeof denominator !== 'bigint') {
    throw new TaxonomyError(
      TaxonomyErrorCode.InvalidConversionFactor,
      'Rational numerator and denominator must be bigint values.',
    );
  }
  if (denominator <= 0n) {
    throw new TaxonomyError(
      TaxonomyErrorCode.InvalidConversionFactor,
      'Rational denominator must be strictly positive.',
    );
  }
  if (numerator <= 0n) {
    throw new TaxonomyError(
      TaxonomyErrorCode.InvalidConversionFactor,
      'Rational numerator must be strictly positive.',
    );
  }
  const divisor = gcdBigInt(numerator, denominator);
  return {
    numerator: numerator / divisor,
    denominator: denominator / divisor,
  };
}

/**
 * Strictly parse a JSON-serialized positive rational ({ numerator, denominator }
 * as base-10 integer strings) into a GCD-reduced ExactRational.
 * Rejects floating-point strings, signs, scientific notation, zero, and negatives.
 */
export function parsePositiveRational(input: unknown): ExactRational {
  const record = assertPlainObject(input, 'Conversion factor');
  const { numerator, denominator } = record;

  if (typeof numerator !== 'string' || !STRICT_POSITIVE_INT_PATTERN.test(numerator)) {
    throw new TaxonomyError(
      TaxonomyErrorCode.InvalidConversionFactor,
      'Rational numerator must be a base-10 positive integer string (no decimals, signs, or whitespace).',
    );
  }
  if (typeof denominator !== 'string' || !STRICT_POSITIVE_INT_PATTERN.test(denominator)) {
    throw new TaxonomyError(
      TaxonomyErrorCode.InvalidConversionFactor,
      'Rational denominator must be a base-10 positive integer string (no decimals, signs, or whitespace).',
    );
  }

  return normalizePositiveRational(BigInt(numerator), BigInt(denominator));
}

/** Serialize an ExactRational to JSON-safe decimal strings after GCD normalization. */
export function serializeRational(rational: ExactRational): SerializedRational {
  const normalized = normalizePositiveRational(rational.numerator, rational.denominator);
  return {
    numerator: normalized.numerator.toString(),
    denominator: normalized.denominator.toString(),
  };
}

/** Multiply two strictly positive rationals with exact GCD reduction. */
export function multiplyRationals(a: ExactRational, b: ExactRational): ExactRational {
  const na = normalizePositiveRational(a.numerator, a.denominator);
  const nb = normalizePositiveRational(b.numerator, b.denominator);
  return normalizePositiveRational(na.numerator * nb.numerator, na.denominator * nb.denominator);
}

/** Compute the exact reciprocal of a strictly positive rational. */
export function invertRational(rational: ExactRational): ExactRational {
  const normalized = normalizePositiveRational(rational.numerator, rational.denominator);
  return normalizePositiveRational(normalized.denominator, normalized.numerator);
}

/** Validate that two units share the exact same physical dimension. */
export function assertDimensionCompatible(
  sourceDimension: UnitDimension,
  targetDimension: UnitDimension,
): void {
  const src = assertValidDimension(sourceDimension);
  const dst = assertValidDimension(targetDimension);
  if (src !== dst) {
    throw new TaxonomyError(
      TaxonomyErrorCode.DimensionMismatch,
      `Incompatible unit dimensions: cannot convert from "${src}" to "${dst}".`,
      { sourceDimension: src, targetDimension: dst },
    );
  }
}

function divideBigIntWithRounding(
  numerator: bigint,
  denominator: bigint,
  mode: RoundingMode,
): bigint {
  if (denominator <= 0n) {
    throw new TaxonomyError(
      TaxonomyErrorCode.InvalidConversionFactor,
      'Denominator must be strictly positive.',
    );
  }

  const quotient = numerator / denominator;
  const remainder = numerator % denominator;
  if (remainder === 0n) {
    return quotient;
  }

  if (mode === RoundingMode.Trunc) {
    return quotient;
  }

  if (mode === RoundingMode.Floor) {
    return numerator < 0n ? quotient - 1n : quotient;
  }

  // HALF_UP: ties round away from zero (matches src/shared/money.ts).
  const absRemainder = remainder < 0n ? -remainder : remainder;
  if (absRemainder * 2n >= denominator) {
    return numerator < 0n ? quotient - 1n : quotient + 1n;
  }
  return quotient;
}

/**
 * Convert a ScaledQuantity (QUANTITY_SCALE = 1000) using an exact positive BigInt
 * rational factor and an explicit RoundingMode. Zero floating-point arithmetic.
 */
export function convertQuantityExact(
  quantity: ScaledQuantity,
  factor: ExactRational,
  mode: RoundingMode = RoundingMode.HalfUp,
): ScaledQuantity {
  if (typeof quantity !== 'bigint') {
    throw new TaxonomyError(
      TaxonomyErrorCode.ValidationError,
      'quantity must be a BigInt ScaledQuantity.',
    );
  }
  const normalized = normalizePositiveRational(factor.numerator, factor.denominator);
  const numerator = quantity * normalized.numerator;
  return asScaledQuantity(divideBigIntWithRounding(numerator, normalized.denominator, mode));
}

/**
 * Convert a ScaledQuantity between two units while enforcing matching dimensions.
 */
export function convertQuantityBetweenUnits(
  quantity: ScaledQuantity,
  sourceDimension: UnitDimension,
  targetDimension: UnitDimension,
  factor: ExactRational,
  mode: RoundingMode = RoundingMode.HalfUp,
): ScaledQuantity {
  assertDimensionCompatible(sourceDimension, targetDimension);
  return convertQuantityExact(quantity, factor, mode);
}

// ---------------------------------------------------------------------------
// Pure deterministic hierarchy cycle & depth validation (categories & packaging)
// ---------------------------------------------------------------------------

export type HierarchyValidationResult<TId extends string> =
  | {
      readonly valid: true;
      readonly depth: number;
    }
  | {
      readonly valid: false;
      readonly reason: 'self_reference' | 'cycle_detected' | 'max_depth_exceeded';
      readonly message: string;
      readonly visitedPath: readonly TId[];
    };

/**
 * Validate that assigning `proposedParentId` to `nodeId` introduces neither a
 * self-reference nor an ancestor cycle, and stays within `maxDepth` (root = 0).
 *
 * Also safely terminates if pre-existing data already contains a corrupted loop.
 */
export function validateNoHierarchyCycle<TId extends string>(
  nodeId: TId,
  proposedParentId: TId | null,
  getParentId: (id: TId) => TId | null,
  maxDepth: number = DEFAULT_MAX_HIERARCHY_DEPTH,
): HierarchyValidationResult<TId> {
  if (!Number.isInteger(maxDepth) || maxDepth < 0) {
    throw new TaxonomyError(
      TaxonomyErrorCode.ValidationError,
      'maxDepth must be a non-negative integer.',
    );
  }

  if (proposedParentId === null) {
    return { valid: true, depth: 0 };
  }

  if (proposedParentId === nodeId) {
    return {
      valid: false,
      reason: 'self_reference',
      message: `Node "${nodeId}" cannot reference itself as parent.`,
      visitedPath: [nodeId, proposedParentId],
    };
  }

  const visited = new Set<TId>([nodeId]);
  const path: TId[] = [nodeId];
  let current: TId | null = proposedParentId;
  let depth = 0;

  while (current !== null) {
    depth += 1;
    path.push(current);

    if (current === nodeId) {
      return {
        valid: false,
        reason: 'cycle_detected',
        message: `Hierarchy cycle detected involving "${nodeId}".`,
        visitedPath: path,
      };
    }

    if (visited.has(current)) {
      return {
        valid: false,
        reason: 'cycle_detected',
        message: `Existing ancestor loop detected at "${current}".`,
        visitedPath: path,
      };
    }

    if (depth > maxDepth) {
      return {
        valid: false,
        reason: 'max_depth_exceeded',
        message: `Hierarchy depth exceeds maximum allowed depth of ${maxDepth}.`,
        visitedPath: path,
      };
    }

    visited.add(current);
    current = getParentId(current);
  }

  return { valid: true, depth };
}

/**
 * Throwing convenience wrapper around `validateNoHierarchyCycle`.
 */
export function assertNoHierarchyCycle<TId extends string>(
  nodeId: TId,
  proposedParentId: TId | null,
  getParentId: (id: TId) => TId | null,
  maxDepth: number = DEFAULT_MAX_HIERARCHY_DEPTH,
): number {
  const result = validateNoHierarchyCycle(nodeId, proposedParentId, getParentId, maxDepth);
  if (!result.valid) {
    const code =
      result.reason === 'max_depth_exceeded'
        ? TaxonomyErrorCode.MaxDepthExceeded
        : TaxonomyErrorCode.HierarchyCycle;
    throw new TaxonomyError(code, result.message, {
      reason: result.reason,
      nodeId,
      proposedParentId,
    });
  }
  return result.depth;
}

// ---------------------------------------------------------------------------
// Pure deterministic GTIN check-digit & barcode validation (preserves leading 0s)
// ---------------------------------------------------------------------------

/**
 * Compute GS1 Modulo-10 check digit for any GTIN payload without its check digit
 * (e.g. 7 digits for EAN-8, 11 for UPC-A, 12 for EAN-13, 13 for ITF-14).
 */
export function computeGtinCheckDigit(dataDigitsWithoutCheck: string): string {
  if (
    typeof dataDigitsWithoutCheck !== 'string' ||
    dataDigitsWithoutCheck.length === 0 ||
    !DIGITS_ONLY_PATTERN.test(dataDigitsWithoutCheck)
  ) {
    throw new TaxonomyError(
      TaxonomyErrorCode.InvalidBarcodeFormat,
      'GTIN payload must be a non-empty string of ASCII digits (0-9).',
    );
  }

  let sum = 0;
  // Starting from the rightmost data digit, alternate weights 3, 1, 3, 1, ...
  for (let i = dataDigitsWithoutCheck.length - 1, pos = 0; i >= 0; i -= 1, pos += 1) {
    const digit = dataDigitsWithoutCheck.charCodeAt(i) - 48;
    const weight = pos % 2 === 0 ? 3 : 1;
    sum += digit * weight;
  }

  const checkDigit = (10 - (sum % 10)) % 10;
  return String(checkDigit);
}

/**
 * Validate length and GS1 Modulo-10 check digit for EAN-8, EAN-13, UPC-A, or ITF-14.
 * Strictly string-based so leading zeros are always preserved.
 */
export function validateGtinCheckDigit(digits: string, symbology: GtinSymbology): boolean {
  const expectedLength = GTIN_LENGTHS[symbology];
  if (typeof digits !== 'string' || digits.length !== expectedLength) {
    return false;
  }
  if (!DIGITS_ONLY_PATTERN.test(digits)) {
    return false;
  }
  const payload = digits.slice(0, -1);
  const actualCheck = digits.slice(-1);
  return computeGtinCheckDigit(payload) === actualCheck;
}

/**
 * Normalize and syntactically validate a barcode string for the given symbology.
 * Preserves leading zeros verbatim (never coerces to number).
 */
export function normalizeBarcodeValue(raw: unknown, symbology: BarcodeSymbology): string {
  const validSymbology = assertValidSymbology(symbology);

  if (typeof raw !== 'string') {
    throw new TaxonomyError(
      TaxonomyErrorCode.InvalidBarcodeFormat,
      'Barcode value must be a string.',
    );
  }
  if (CONTROL_CHAR_PATTERN.test(raw)) {
    throw new TaxonomyError(
      TaxonomyErrorCode.InvalidBarcodeFormat,
      'Barcode value cannot contain control characters.',
    );
  }

  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    throw new TaxonomyError(
      TaxonomyErrorCode.InvalidBarcodeFormat,
      'Barcode value cannot be empty.',
    );
  }

  if (isGtinSymbology(validSymbology)) {
    const expectedLength = GTIN_LENGTHS[validSymbology];
    if (!DIGITS_ONLY_PATTERN.test(trimmed)) {
      throw new TaxonomyError(
        TaxonomyErrorCode.InvalidBarcodeFormat,
        `${validSymbology} barcode must contain digits only (0-9).`,
        { symbology: validSymbology },
      );
    }
    if (trimmed.length !== expectedLength) {
      throw new TaxonomyError(
        TaxonomyErrorCode.InvalidBarcodeFormat,
        `${validSymbology} barcode must be exactly ${expectedLength} digits (received ${trimmed.length}).`,
        { symbology: validSymbology, expectedLength, actualLength: trimmed.length },
      );
    }
    return trimmed;
  }

  if (
    validSymbology === BarcodeSymbology.Code128 ||
    validSymbology === BarcodeSymbology.Gs1_128
  ) {
    if (trimmed.length > 80 || !PRINTABLE_ASCII_PATTERN.test(trimmed)) {
      throw new TaxonomyError(
        TaxonomyErrorCode.InvalidBarcodeFormat,
        `${validSymbology} barcode must be 1-80 printable ASCII characters.`,
        { symbology: validSymbology },
      );
    }
    return trimmed;
  }

  // INTERNAL barcode: uppercase normalized, leading zeros preserved.
  const normalizedInternal = trimmed.toUpperCase();
  if (!INTERNAL_BARCODE_PATTERN.test(normalizedInternal)) {
    throw new TaxonomyError(
      TaxonomyErrorCode.InvalidBarcodeFormat,
      'INTERNAL barcode must be 3-64 alphanumeric characters (may include ".", "_", "-").',
      { symbology: validSymbology },
    );
  }
  return normalizedInternal;
}

/**
 * Full deterministic barcode normalization + format + GTIN check-digit validation.
 */
export function validateBarcodeFormat(
  raw: unknown,
  symbology: BarcodeSymbology,
): {
  readonly value: string;
  readonly symbology: BarcodeSymbology;
  readonly checkDigitVerified: boolean;
} {
  const validSymbology = assertValidSymbology(symbology);
  const value = normalizeBarcodeValue(raw, validSymbology);

  if (isGtinSymbology(validSymbology)) {
    if (!validateGtinCheckDigit(value, validSymbology)) {
      const expected = computeGtinCheckDigit(value.slice(0, -1));
      throw new TaxonomyError(
        TaxonomyErrorCode.InvalidCheckDigit,
        `Invalid ${validSymbology} check digit for "${value}" (expected trailing digit "${expected}").`,
        { symbology: validSymbology, expectedCheckDigit: expected },
      );
    }
    return { value, symbology: validSymbology, checkDigitVerified: true };
  }

  return { value, symbology: validSymbology, checkDigitVerified: false };
}

// ---------------------------------------------------------------------------
// Deterministic input validators for P3.2 create contracts
// ---------------------------------------------------------------------------

export function validateCategoryCreateInput(
  rawInput: unknown,
  targetTenantId: TenantId,
): ValidatedCategoryCreateData {
  const record = assertPlainObject(rawInput, 'Category creation input');
  assertTenantPayloadMatches(record, targetTenantId);

  return {
    code: normalizeTaxonomyCode(record.code, 'code'),
    nameEn: validateRequiredText(record.nameEn, 'nameEn', 200),
    nameUr: validateRequiredText(record.nameUr, 'nameUr', 200),
    description: validateOptionalDescription(record.description),
    parentId: validateOptionalRef<CategoryId>(record.parentId, 'parentId'),
  };
}

export function validateUnitCreateInput(
  rawInput: unknown,
  targetTenantId: TenantId,
): ValidatedUnitCreateData {
  const record = assertPlainObject(rawInput, 'Unit creation input');
  assertTenantPayloadMatches(record, targetTenantId);

  const precision = record.precisionDecimals ?? 3;
  if (precision !== 0 && precision !== 1 && precision !== 2 && precision !== 3) {
    throw new TaxonomyError(
      TaxonomyErrorCode.ValidationError,
      'precisionDecimals must be an integer between 0 and 3.',
    );
  }

  if (record.isBaseUnit !== undefined && typeof record.isBaseUnit !== 'boolean') {
    throw new TaxonomyError(
      TaxonomyErrorCode.ValidationError,
      'isBaseUnit must be a boolean.',
    );
  }

  return {
    code: normalizeTaxonomyCode(record.code, 'code'),
    symbol: validateRequiredText(record.symbol, 'symbol', 16),
    nameEn: validateRequiredText(record.nameEn, 'nameEn', 120),
    nameUr: validateRequiredText(record.nameUr, 'nameUr', 120),
    dimension: assertValidDimension(record.dimension),
    isBaseUnit: record.isBaseUnit ?? false,
    precisionDecimals: precision,
  };
}

export function validateUnitConversionCreateInput(
  rawInput: unknown,
  targetTenantId: TenantId,
): ValidatedUnitConversionCreateData {
  const record = assertPlainObject(rawInput, 'Unit conversion creation input');
  assertTenantPayloadMatches(record, targetTenantId);

  const fromUnitId = validateSafeRef<UnitId>(record.fromUnitId, 'fromUnitId');
  const toUnitId = validateSafeRef<UnitId>(record.toUnitId, 'toUnitId');
  if (fromUnitId === toUnitId) {
    throw new TaxonomyError(
      TaxonomyErrorCode.InvalidConversionFactor,
      'Source and target units must differ for a unit conversion.',
    );
  }

  if (typeof record.effectiveFrom !== 'string' || !ISO_DATETIME_PATTERN.test(record.effectiveFrom)) {
    throw new TaxonomyError(
      TaxonomyErrorCode.ValidationError,
      'effectiveFrom must be a valid ISO-8601 timestamp string.',
    );
  }

  const parsedFactor = parsePositiveRational(record.factor);

  return {
    fromUnitId,
    toUnitId,
    dimension: assertValidDimension(record.dimension),
    factor: serializeRational(parsedFactor),
    effectiveFrom: record.effectiveFrom,
  };
}

export function validatePackagingCreateInput(
  rawInput: unknown,
  targetTenantId: TenantId,
): ValidatedProductPackagingCreateData {
  const record = assertPlainObject(rawInput, 'Product packaging creation input');
  assertTenantPayloadMatches(record, targetTenantId);

  const checkBool = (val: unknown, field: string): boolean => {
    if (val === undefined) {
      return false;
    }
    if (typeof val !== 'boolean') {
      throw new TaxonomyError(TaxonomyErrorCode.ValidationError, `${field} must be a boolean.`);
    }
    return val;
  };

  const grossWeightGrams = validateOptionalWeightGrams(record.grossWeightGrams, 'grossWeightGrams');
  const netWeightGrams = validateOptionalWeightGrams(record.netWeightGrams, 'netWeightGrams');
  if (
    grossWeightGrams !== null &&
    netWeightGrams !== null &&
    BigInt(netWeightGrams) > BigInt(grossWeightGrams)
  ) {
    throw new TaxonomyError(
      TaxonomyErrorCode.ValidationError,
      'netWeightGrams cannot exceed grossWeightGrams.',
    );
  }

  const parsedFactor = parsePositiveRational(record.baseQtyPerPackage);

  return {
    productId: validateSafeRef<ProductId>(record.productId, 'productId'),
    code: normalizeTaxonomyCode(record.code, 'code'),
    nameEn: validateRequiredText(record.nameEn, 'nameEn', 160),
    nameUr: validateRequiredText(record.nameUr, 'nameUr', 160),
    unitId: validateSafeRef<UnitId>(record.unitId, 'unitId'),
    baseUnitId: validateSafeRef<UnitId>(record.baseUnitId, 'baseUnitId'),
    baseQtyPerPackage: serializeRational(parsedFactor),
    parentPackagingId: validateOptionalRef<PackagingId>(
      record.parentPackagingId,
      'parentPackagingId',
    ),
    isDefaultStock: checkBool(record.isDefaultStock, 'isDefaultStock'),
    isDefaultSales: checkBool(record.isDefaultSales, 'isDefaultSales'),
    isDefaultPurchase: checkBool(record.isDefaultPurchase, 'isDefaultPurchase'),
    grossWeightGrams,
    netWeightGrams,
  };
}

export function validateBarcodeCreateInput(
  rawInput: unknown,
  targetTenantId: TenantId,
): ValidatedProductBarcodeCreateData {
  const record = assertPlainObject(rawInput, 'Barcode registration input');
  assertTenantPayloadMatches(record, targetTenantId);

  if (record.isPrimary !== undefined && typeof record.isPrimary !== 'boolean') {
    throw new TaxonomyError(TaxonomyErrorCode.ValidationError, 'isPrimary must be a boolean.');
  }

  const validated = validateBarcodeFormat(record.value, record.symbology as BarcodeSymbology);

  return {
    productId: validateSafeRef<ProductId>(record.productId, 'productId'),
    packagingId: validateSafeRef<PackagingId>(record.packagingId, 'packagingId'),
    symbology: validated.symbology,
    value: validated.value,
    checkDigitVerified: validated.checkDigitVerified,
    isPrimary: record.isPrimary ?? false,
  };
}
