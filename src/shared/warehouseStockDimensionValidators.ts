/**
 * P7.04 — Pure Deterministic Validators for Stock Dimensions, Packaging,
 * Batch, Expiry & Handling Unit Metadata.
 *
 * Security & Purity Guarantees:
 * - Zero `Date.now`, `new Date`, `Math.random`, `parseFloat`, `.toFixed`,
 *   `.localeCompare`, `process.env`, `localStorage`, filesystem, or network.
 * - Descriptor-first hostile-input scanning (`Reflect.ownKeys`, prototype
 *   pollution keys, getter/setter rejection, active-path cycle detection
 *   permitting shared acyclic DAG objects).
 * - Exact `BigInt` rational conversion scaled by `QUANTITY_SCALE = 1000`.
 *   Non-integral conversions fail closed (never silently rounded).
 * - Reuses P3.2 `normalizePositiveRational` and P3.4 `validateBatchIdentifierStrict`,
 *   `validateBatchNumber`, `validateIsoDateOnly`, `compareIsoDateOnly`, and
 *   `buildBatchUniquenessKey`.
 */

import {
  BatchLifecycleStatus,
  buildBatchUniquenessKey,
  compareIsoDateOnly,
  validateBatchIdentifierStrict,
  validateBatchNumber,
  validateIsoDateOnly,
  type BatchId,
} from './batchInventory.ts';
import type { ProductId } from './catalogue.ts';
import {
  normalizePositiveRational,
  type PackagingId,
  type SerializedRational,
  type UnitId,
} from './catalogueTaxonomy.ts';
import { AiAuthorityLevel, DomainId, QUANTITY_SCALE } from './constants.ts';
import type { TenantId } from './security.ts';
import type { WarehouseId } from './warehouse.ts';
import type { WarehouseLocationId } from './warehouseLocationContracts.ts';
import {
  HandlingUnitStatus,
  HandlingUnitType,
  MAX_CONVERSION_INTEGER_MAGNITUDE,
  MAX_DIMENSION_COLLECTION_SIZE,
  MAX_HANDLING_UNIT_BARCODE_LENGTH,
  MAX_HANDLING_UNIT_CODE_LENGTH,
  MAX_POLICY_REF_LENGTH,
  STOCK_DIMENSIONS_CONTRACT_VERSION,
  StockDimensionErrorCode,
  StockExpiryKind,
  type ExactBaseConversionResult,
  type HandlingUnitId,
  type HandlingUnitRef,
  type StockBatchRef,
  type StockDimensionMetadataRecord,
  type StockDimensionValidationFinding,
  type StockDimensionValidationResult,
  type StockExpiryMetadata,
  type StockPackagingRef,
} from './warehouseStockDimensions.ts';

const CONTROL_CHAR_PATTERN = /[\u0000-\u001f\u007f]/;
const STRICT_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const NORMALIZED_HU_CODE_PATTERN = /^[A-Z0-9][A-Z0-9._-]{0,39}$/;
const PRINTABLE_ASCII_PATTERN = /^[\x21-\x7E](?:[\x20-\x7E]*[\x21-\x7E])?$/;
const UNSIGNED_INT_PATTERN = /^\d+$/;
const FORBIDDEN_KEYS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype']);
const MAX_SCAN_DEPTH = 12;
const MAX_SCAN_NODES = 15_000;

const VALID_HU_TYPES: ReadonlySet<string> = new Set(Object.values(HandlingUnitType));
const VALID_HU_STATUSES: ReadonlySet<string> = new Set(Object.values(HandlingUnitStatus));
const VALID_EXPIRY_KINDS: ReadonlySet<string> = new Set(Object.values(StockExpiryKind));
const VALID_BATCH_STATUSES: ReadonlySet<string> = new Set(Object.values(BatchLifecycleStatus));

const NON_CLAIM_KEYS = [
  'ownsStockQuantities',
  'isInventoryLedger',
  'isReservationAuthority',
  'impliesStockExists',
  'isPersisted',
  'enablesWarehousePosting',
] as const;

const RATIONAL_KEYS = new Set(['numerator', 'denominator']);
const EXPIRY_KEYS = new Set(['kind', 'date', 'manufacturedDate', 'nonExpiringPolicyRef']);
const PACKAGING_KEYS = new Set([
  'packagingId',
  'tenantId',
  'productId',
  'unitId',
  'baseUnitId',
  'baseQtyPerPackage',
  'label',
]);
const BATCH_KEYS = new Set([
  'batchId',
  'tenantId',
  'productId',
  'baseUnitId',
  'batchNumber',
  'normalizedBatchNumber',
  'lifecycleStatus',
  'expiry',
]);
const HU_KEYS = new Set([
  'domainId',
  'aiAuthorityLevel',
  ...NON_CLAIM_KEYS,
  'handlingUnitId',
  'tenantId',
  'code',
  'type',
  'status',
  'warehouseId',
  'locationId',
  'externalBarcode',
]);
const DIMENSION_KEYS = new Set([
  'contractVersion',
  'domainId',
  'aiAuthorityLevel',
  ...NON_CLAIM_KEYS,
  'tenantId',
  'productId',
  'baseUnitId',
  'warehouseId',
  'locationId',
  'packaging',
  'batch',
  'handlingUnit',
  'standaloneExpiry',
]);

function deepFreeze<T>(value: T, seen = new WeakSet<object>()): T {
  if (value === null || typeof value !== 'object') return value;
  if (seen.has(value as object)) return value;
  seen.add(value as object);
  for (const key of Reflect.ownKeys(value as object)) {
    const desc = Object.getOwnPropertyDescriptor(value as object, key);
    if (desc && 'value' in desc) {
      deepFreeze(desc.value, seen);
    }
  }
  return Object.freeze(value);
}

function finding(
  code: StockDimensionErrorCode,
  path: string,
  message: string,
): StockDimensionValidationFinding {
  return Object.freeze({ code, path, message });
}

function fail<T>(
  findings: readonly StockDimensionValidationFinding[],
): StockDimensionValidationResult<T> {
  return deepFreeze({ valid: false, value: null, findings });
}

function ok<T>(
  value: T,
  findings: readonly StockDimensionValidationFinding[] = [],
): StockDimensionValidationResult<T> {
  return deepFreeze({ valid: true, value, findings });
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function scanHostileInput(
  root: unknown,
  rootPath: string,
  out: StockDimensionValidationFinding[],
): void {
  const active = new WeakSet<object>();
  let visited = 0;

  const walk = (value: unknown, curPath: string, depth: number): void => {
    if (value === null || typeof value !== 'object') return;
    visited += 1;
    if (visited > MAX_SCAN_NODES || depth > MAX_SCAN_DEPTH) {
      out.push(finding(StockDimensionErrorCode.HostileInput, curPath, 'Input exceeds depth or node bound.'));
      return;
    }
    if (active.has(value as object)) {
      out.push(finding(StockDimensionErrorCode.HostileInput, curPath, 'Circular reference rejected.'));
      return;
    }
    active.add(value as object);
    try {
      const proto = Object.getPrototypeOf(value);
      const isArr = Array.isArray(value);
      if (!isArr && proto !== Object.prototype && proto !== null) {
        out.push(finding(StockDimensionErrorCode.HostileInput, curPath, 'Non-plain prototype rejected.'));
        return;
      }
      for (const key of Reflect.ownKeys(value as object)) {
        if (typeof key === 'symbol') {
          out.push(finding(StockDimensionErrorCode.HostileInput, curPath, 'Symbol keys rejected.'));
          continue;
        }
        if (FORBIDDEN_KEYS.has(key)) {
          out.push(finding(StockDimensionErrorCode.HostileInput, `${curPath}.${key}`, `Forbidden key "${key}" rejected.`));
          continue;
        }
        const desc = Object.getOwnPropertyDescriptor(value as object, key);
        if (!desc || desc.get || desc.set) {
          out.push(finding(StockDimensionErrorCode.HostileInput, `${curPath}.${key}`, 'Accessor property rejected.'));
          continue;
        }
        if (!isArr || (key !== 'length' && UNSIGNED_INT_PATTERN.test(key))) {
          walk(desc.value, `${curPath}.${key}`, depth + 1);
        }
      }
    } finally {
      active.delete(value as object);
    }
  };

  walk(root, rootPath, 0);
}

function rejectUnknownKeys(
  obj: Record<string, unknown>,
  allowed: ReadonlySet<string>,
  basePath: string,
  out: StockDimensionValidationFinding[],
): void {
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) {
      out.push(finding(StockDimensionErrorCode.UnknownField, `${basePath}.${key}`, `Unknown field "${key}" is not allowed.`));
    }
  }
}

function isValidStrictId(raw: unknown): raw is string {
  return typeof raw === 'string' && !CONTROL_CHAR_PATTERN.test(raw) && STRICT_ID_PATTERN.test(raw);
}

function checkNonClaims(
  obj: Record<string, unknown>,
  basePath: string,
  out: StockDimensionValidationFinding[],
): void {
  if (obj.domainId !== DomainId.CoreDistribution) {
    out.push(finding(StockDimensionErrorCode.NonClaimViolated, `${basePath}.domainId`, 'domainId must be core-distribution.'));
  }
  if (obj.aiAuthorityLevel !== AiAuthorityLevel.None) {
    out.push(finding(StockDimensionErrorCode.AiAuthorityForbidden, `${basePath}.aiAuthorityLevel`, 'aiAuthorityLevel must be NO_AI (none).'));
  }
  for (const k of NON_CLAIM_KEYS) {
    if (obj[k] !== false) {
      out.push(finding(StockDimensionErrorCode.NonClaimViolated, `${basePath}.${k}`, `${k} must strictly be false.`));
    }
  }
}

function parseSerializedPositiveRational(
  raw: unknown,
  path: string,
  out: StockDimensionValidationFinding[],
): SerializedRational | null {
  if (!isPlainObject(raw)) {
    out.push(finding(StockDimensionErrorCode.InvalidConversion, path, 'Rational must be a plain object.'));
    return null;
  }
  rejectUnknownKeys(raw, RATIONAL_KEYS, path, out);
  const { numerator, denominator } = raw;
  if (
    typeof numerator !== 'string' ||
    typeof denominator !== 'string' ||
    !UNSIGNED_INT_PATTERN.test(numerator) ||
    !UNSIGNED_INT_PATTERN.test(denominator) ||
    numerator.length > 18 ||
    denominator.length > 18
  ) {
    out.push(finding(StockDimensionErrorCode.InvalidConversion, path, 'Rational numerator/denominator must be positive integer decimal strings.'));
    return null;
  }
  const num = BigInt(numerator);
  const den = BigInt(denominator);
  if (num <= 0n || den <= 0n || num > MAX_CONVERSION_INTEGER_MAGNITUDE || den > MAX_CONVERSION_INTEGER_MAGNITUDE) {
    out.push(finding(StockDimensionErrorCode.InvalidConversion, path, 'Rational values must be positive and within bounds.'));
    return null;
  }
  const normalized = normalizePositiveRational(num, den);
  return {
    numerator: normalized.numerator.toString(),
    denominator: normalized.denominator.toString(),
  };
}

/**
 * Exact BigInt conversion from a positive integer package count to scaled
 * base-unit quantity (`QUANTITY_SCALE = 1000`). Rejects zero, negative,
 * malformed, overflow, and non-integral scaled results (never rounds silently).
 */
export function convertPackagesToScaledBaseExact(
  packageCountRaw: unknown,
  baseQtyPerPackageRaw: unknown,
): StockDimensionValidationResult<ExactBaseConversionResult> {
  const out: StockDimensionValidationFinding[] = [];
  scanHostileInput(baseQtyPerPackageRaw, 'baseQtyPerPackage', out);
  if (out.length > 0) return fail(out);

  if (
    typeof packageCountRaw !== 'string' ||
    !UNSIGNED_INT_PATTERN.test(packageCountRaw) ||
    packageCountRaw.length > 18
  ) {
    return fail([
      finding(
        StockDimensionErrorCode.InvalidConversion,
        'packageCount',
        'packageCount must be a positive integer decimal string.',
      ),
    ]);
  }
  const count = BigInt(packageCountRaw);
  if (count <= 0n || count > MAX_CONVERSION_INTEGER_MAGNITUDE) {
    return fail([
      finding(
        StockDimensionErrorCode.InvalidConversion,
        'packageCount',
        'packageCount must be > 0 and within bounds.',
      ),
    ]);
  }
  const rational = parseSerializedPositiveRational(baseQtyPerPackageRaw, 'baseQtyPerPackage', out);
  if (out.length > 0 || !rational) return fail(out);

  const num = BigInt(rational.numerator);
  const den = BigInt(rational.denominator);
  const scaledNumerator = count * num * BigInt(QUANTITY_SCALE);
  if (scaledNumerator % den !== 0n) {
    return fail([
      finding(
        StockDimensionErrorCode.NonIntegralConversion,
        'baseQtyPerPackage',
        `Conversion (${count} * ${num}/${den}) is not exactly representable at QUANTITY_SCALE=${QUANTITY_SCALE}.`,
      ),
    ]);
  }
  const baseQtyScaled = scaledNumerator / den;
  const unscaledRem = (count * num) % den;
  return ok({
    packageCount: count.toString(),
    baseQtyPerPackage: rational,
    baseQtyUnscaled: unscaledRem === 0n ? ((count * num) / den).toString() : `${count * num}/${den}`,
    baseQtyScaled: baseQtyScaled.toString(),
    quantityScale: QUANTITY_SCALE,
  });
}

export function normalizeHandlingUnitCodeStrict(
  raw: unknown,
  path = 'code',
): StockDimensionValidationResult<string> {
  if (typeof raw !== 'string' || CONTROL_CHAR_PATTERN.test(raw)) {
    return fail([finding(StockDimensionErrorCode.InvalidCode, path, 'Handling unit code must be printable ASCII.')]);
  }
  const normalized = raw.trim().toUpperCase();
  if (
    normalized.length === 0 ||
    normalized.length > MAX_HANDLING_UNIT_CODE_LENGTH ||
    !NORMALIZED_HU_CODE_PATTERN.test(normalized) ||
    normalized.endsWith('-') ||
    normalized.endsWith('.') ||
    normalized.endsWith('_')
  ) {
    return fail([
      finding(
        StockDimensionErrorCode.InvalidCode,
        path,
        `Handling unit code must normalize to 1-${MAX_HANDLING_UNIT_CODE_LENGTH} chars matching [A-Z0-9][A-Z0-9._-]*.`,
      ),
    ]);
  }
  return ok(normalized);
}

/**
 * Validates optional expiry metadata using P3.4 Gregorian date checks ONLY.
 * Zero clock, timezone, or locale usage. Never infers expiry when absent.
 */
export function validateStockExpiryMetadata(
  raw: unknown,
  path = 'expiry',
): StockDimensionValidationResult<StockExpiryMetadata> {
  const out: StockDimensionValidationFinding[] = [];
  scanHostileInput(raw, path, out);
  if (out.length > 0) return fail(out);

  if (!isPlainObject(raw)) {
    return fail([finding(StockDimensionErrorCode.InvalidExpiry, path, 'expiry must be a plain object.')]);
  }
  rejectUnknownKeys(raw, EXPIRY_KEYS, path, out);

  if (typeof raw.kind !== 'string' || !VALID_EXPIRY_KINDS.has(raw.kind)) {
    out.push(finding(StockDimensionErrorCode.InvalidExpiry, `${path}.kind`, 'Unsupported expiry kind.'));
  }

  let date: string | null = null;
  if (raw.date !== null) {
    const res = validateIsoDateOnly(raw.date, `${path}.date`);
    if (!res.valid) out.push(finding(StockDimensionErrorCode.InvalidExpiry, `${path}.date`, res.message));
    else date = res.value;
  }

  let manufacturedDate: string | null = null;
  if (raw.manufacturedDate !== null) {
    const res = validateIsoDateOnly(raw.manufacturedDate, `${path}.manufacturedDate`);
    if (!res.valid) out.push(finding(StockDimensionErrorCode.InvalidExpiry, `${path}.manufacturedDate`, res.message));
    else manufacturedDate = res.value;
  }

  const kind = raw.kind as StockExpiryKind;
  if (kind === StockExpiryKind.ExpiryDate || kind === StockExpiryKind.BestBefore) {
    if (date === null) {
      out.push(finding(StockDimensionErrorCode.InvalidExpiry, `${path}.date`, `kind "${kind}" requires a valid YYYY-MM-DD date.`));
    }
    if (raw.nonExpiringPolicyRef !== null) {
      out.push(finding(StockDimensionErrorCode.InvalidExpiry, `${path}.nonExpiringPolicyRef`, 'nonExpiringPolicyRef must be null when an expiry date is set.'));
    }
  } else if (kind === StockExpiryKind.MissingUnknown) {
    if (date !== null) {
      out.push(finding(StockDimensionErrorCode.InvalidExpiry, `${path}.date`, 'missing_unknown cannot carry an expiry date.'));
    }
    if (raw.nonExpiringPolicyRef !== null) {
      out.push(finding(StockDimensionErrorCode.InvalidExpiry, `${path}.nonExpiringPolicyRef`, 'missing_unknown cannot declare nonExpiringPolicyRef.'));
    }
  } else if (kind === StockExpiryKind.ExplicitlyNonExpiringByPolicy) {
    if (date !== null) {
      out.push(finding(StockDimensionErrorCode.InvalidExpiry, `${path}.date`, 'explicitly_non_expiring_by_policy cannot carry an expiry date.'));
    }
    if (
      typeof raw.nonExpiringPolicyRef !== 'string' ||
      raw.nonExpiringPolicyRef.length === 0 ||
      raw.nonExpiringPolicyRef.length > MAX_POLICY_REF_LENGTH ||
      raw.nonExpiringPolicyRef !== raw.nonExpiringPolicyRef.trim() ||
      !PRINTABLE_ASCII_PATTERN.test(raw.nonExpiringPolicyRef)
    ) {
      out.push(
        finding(
          StockDimensionErrorCode.MissingExpiryPolicy,
          `${path}.nonExpiringPolicyRef`,
          'explicitly_non_expiring_by_policy requires a valid non-empty policy reference.',
        ),
      );
    }
  }

  if (date !== null && manufacturedDate !== null && compareIsoDateOnly(date, manufacturedDate) < 0) {
    out.push(finding(StockDimensionErrorCode.InvalidExpiry, `${path}.manufacturedDate`, 'manufacturedDate cannot be after expiry date.'));
  }

  if (out.length > 0) return fail(out);
  return ok({
    kind,
    date,
    manufacturedDate,
    nonExpiringPolicyRef: raw.nonExpiringPolicyRef as string | null,
  });
}

export interface ValidateStockDimensionOptions {
  readonly expectedTenantId?: TenantId;
  readonly expectedProductId?: ProductId;
  readonly expectedBaseUnitId?: UnitId;
  readonly expectedWarehouseId?: WarehouseId;
}

export function validateStockPackagingRef(
  raw: unknown,
  options: ValidateStockDimensionOptions = {},
  path = 'packaging',
): StockDimensionValidationResult<StockPackagingRef> {
  const out: StockDimensionValidationFinding[] = [];
  scanHostileInput(raw, path, out);
  if (out.length > 0) return fail(out);

  if (!isPlainObject(raw)) {
    return fail([finding(StockDimensionErrorCode.MalformedInput, path, 'packaging must be a plain object.')]);
  }
  rejectUnknownKeys(raw, PACKAGING_KEYS, path, out);

  if (!isValidStrictId(raw.packagingId)) out.push(finding(StockDimensionErrorCode.InvalidId, `${path}.packagingId`, 'Invalid packagingId.'));
  if (!isValidStrictId(raw.tenantId)) out.push(finding(StockDimensionErrorCode.InvalidId, `${path}.tenantId`, 'Invalid tenantId.'));
  else if (options.expectedTenantId && raw.tenantId !== options.expectedTenantId) {
    out.push(finding(StockDimensionErrorCode.TenantMismatch, `${path}.tenantId`, 'Packaging tenant mismatch.'));
  }
  if (!isValidStrictId(raw.productId)) out.push(finding(StockDimensionErrorCode.InvalidId, `${path}.productId`, 'Invalid productId.'));
  else if (options.expectedProductId && raw.productId !== options.expectedProductId) {
    out.push(finding(StockDimensionErrorCode.ProductMismatch, `${path}.productId`, 'Packaging product mismatch.'));
  }
  if (!isValidStrictId(raw.unitId)) out.push(finding(StockDimensionErrorCode.InvalidId, `${path}.unitId`, 'Invalid unitId.'));
  if (!isValidStrictId(raw.baseUnitId)) out.push(finding(StockDimensionErrorCode.InvalidId, `${path}.baseUnitId`, 'Invalid baseUnitId.'));
  else if (options.expectedBaseUnitId && raw.baseUnitId !== options.expectedBaseUnitId) {
    out.push(finding(StockDimensionErrorCode.BaseUnitMismatch, `${path}.baseUnitId`, 'Packaging baseUnitId mismatch.'));
  }
  if (
    raw.label !== null &&
    (typeof raw.label !== 'string' || raw.label.length === 0 || raw.label.length > 80 || raw.label !== raw.label.trim() || CONTROL_CHAR_PATTERN.test(raw.label))
  ) {
    out.push(finding(StockDimensionErrorCode.MalformedInput, `${path}.label`, 'label must be null or trimmed printable text (1-80 chars).'));
  }
  const rational = parseSerializedPositiveRational(raw.baseQtyPerPackage, `${path}.baseQtyPerPackage`, out);

  if (out.length > 0 || !rational) return fail(out);
  return ok({
    packagingId: raw.packagingId as PackagingId,
    tenantId: raw.tenantId as TenantId,
    productId: raw.productId as ProductId,
    unitId: raw.unitId as UnitId,
    baseUnitId: raw.baseUnitId as UnitId,
    baseQtyPerPackage: rational,
    label: raw.label as string | null,
  });
}

export function validateStockBatchRef(
  raw: unknown,
  options: ValidateStockDimensionOptions = {},
  path = 'batch',
): StockDimensionValidationResult<StockBatchRef> {
  const out: StockDimensionValidationFinding[] = [];
  scanHostileInput(raw, path, out);
  if (out.length > 0) return fail(out);

  if (!isPlainObject(raw)) {
    return fail([finding(StockDimensionErrorCode.InvalidBatch, path, 'batch must be a plain object.')]);
  }
  rejectUnknownKeys(raw, BATCH_KEYS, path, out);

  const idRes = validateBatchIdentifierStrict(raw.batchId, `${path}.batchId`);
  if (!idRes.valid) out.push(finding(StockDimensionErrorCode.InvalidId, `${path}.batchId`, idRes.message));

  if (!isValidStrictId(raw.tenantId)) out.push(finding(StockDimensionErrorCode.InvalidId, `${path}.tenantId`, 'Invalid tenantId.'));
  else if (options.expectedTenantId && raw.tenantId !== options.expectedTenantId) {
    out.push(finding(StockDimensionErrorCode.TenantMismatch, `${path}.tenantId`, 'Batch tenant mismatch.'));
  }
  if (!isValidStrictId(raw.productId)) out.push(finding(StockDimensionErrorCode.InvalidId, `${path}.productId`, 'Invalid productId.'));
  else if (options.expectedProductId && raw.productId !== options.expectedProductId) {
    out.push(finding(StockDimensionErrorCode.ProductMismatch, `${path}.productId`, 'Batch product mismatch.'));
  }
  if (!isValidStrictId(raw.baseUnitId)) out.push(finding(StockDimensionErrorCode.InvalidId, `${path}.baseUnitId`, 'Invalid baseUnitId.'));
  else if (options.expectedBaseUnitId && raw.baseUnitId !== options.expectedBaseUnitId) {
    out.push(finding(StockDimensionErrorCode.BaseUnitMismatch, `${path}.baseUnitId`, 'Batch baseUnitId mismatch.'));
  }

  const bnRes = validateBatchNumber(raw.batchNumber);
  if (!bnRes.valid) {
    out.push(finding(StockDimensionErrorCode.InvalidBatch, `${path}.batchNumber`, bnRes.message));
  } else if (raw.normalizedBatchNumber !== bnRes.value.normalizedBatchNumber) {
    out.push(
      finding(
        StockDimensionErrorCode.InvalidBatch,
        `${path}.normalizedBatchNumber`,
        `normalizedBatchNumber must equal "${bnRes.value.normalizedBatchNumber}".`,
      ),
    );
  }

  if (typeof raw.lifecycleStatus !== 'string' || !VALID_BATCH_STATUSES.has(raw.lifecycleStatus)) {
    out.push(finding(StockDimensionErrorCode.InvalidBatch, `${path}.lifecycleStatus`, 'Unsupported BatchLifecycleStatus.'));
  }

  const expRes = validateStockExpiryMetadata(raw.expiry, `${path}.expiry`);
  if (!expRes.valid) out.push(...expRes.findings);

  if (out.length > 0 || !idRes.valid || !bnRes.valid || !expRes.valid) return fail(out);
  return ok({
    batchId: idRes.value as BatchId,
    tenantId: raw.tenantId as TenantId,
    productId: raw.productId as ProductId,
    baseUnitId: raw.baseUnitId as UnitId,
    batchNumber: bnRes.value.batchNumber,
    normalizedBatchNumber: bnRes.value.normalizedBatchNumber,
    lifecycleStatus: raw.lifecycleStatus as BatchLifecycleStatus,
    expiry: expRes.value,
  });
}

export function validateHandlingUnitRef(
  raw: unknown,
  options: ValidateStockDimensionOptions = {},
  path = 'handlingUnit',
): StockDimensionValidationResult<HandlingUnitRef> {
  const out: StockDimensionValidationFinding[] = [];
  scanHostileInput(raw, path, out);
  if (out.length > 0) return fail(out);

  if (!isPlainObject(raw)) {
    return fail([finding(StockDimensionErrorCode.InvalidHandlingUnit, path, 'handlingUnit must be a plain object.')]);
  }
  rejectUnknownKeys(raw, HU_KEYS, path, out);
  checkNonClaims(raw, path, out);

  if (!isValidStrictId(raw.handlingUnitId)) out.push(finding(StockDimensionErrorCode.InvalidId, `${path}.handlingUnitId`, 'Invalid handlingUnitId.'));
  if (!isValidStrictId(raw.tenantId)) out.push(finding(StockDimensionErrorCode.InvalidId, `${path}.tenantId`, 'Invalid tenantId.'));
  else if (options.expectedTenantId && raw.tenantId !== options.expectedTenantId) {
    out.push(finding(StockDimensionErrorCode.TenantMismatch, `${path}.tenantId`, 'Handling unit tenant mismatch.'));
  }

  const codeRes = normalizeHandlingUnitCodeStrict(raw.code, `${path}.code`);
  if (!codeRes.valid) out.push(...codeRes.findings);
  else if (codeRes.value !== raw.code) {
    out.push(finding(StockDimensionErrorCode.InvalidCode, `${path}.code`, `Stored handling unit code must be normalized ("${codeRes.value}").`));
  }

  if (typeof raw.type !== 'string' || !VALID_HU_TYPES.has(raw.type)) {
    out.push(finding(StockDimensionErrorCode.InvalidHandlingUnit, `${path}.type`, 'Unsupported HandlingUnitType.'));
  }
  if (typeof raw.status !== 'string' || !VALID_HU_STATUSES.has(raw.status)) {
    out.push(finding(StockDimensionErrorCode.InvalidHandlingUnit, `${path}.status`, 'Unsupported HandlingUnitStatus.'));
  }

  if (raw.warehouseId !== null) {
    if (!isValidStrictId(raw.warehouseId)) out.push(finding(StockDimensionErrorCode.InvalidId, `${path}.warehouseId`, 'Invalid warehouseId.'));
    else if (options.expectedWarehouseId && raw.warehouseId !== options.expectedWarehouseId) {
      out.push(finding(StockDimensionErrorCode.WarehouseMismatch, `${path}.warehouseId`, 'Handling unit warehouse mismatch.'));
    }
  }
  if (raw.locationId !== null) {
    if (!isValidStrictId(raw.locationId)) out.push(finding(StockDimensionErrorCode.InvalidId, `${path}.locationId`, 'Invalid locationId.'));
    if (raw.warehouseId === null) {
      out.push(finding(StockDimensionErrorCode.WarehouseMismatch, `${path}.locationId`, 'locationId requires a non-null warehouseId.'));
    }
  }
  if (
    raw.externalBarcode !== null &&
    (typeof raw.externalBarcode !== 'string' ||
      raw.externalBarcode.length === 0 ||
      raw.externalBarcode.length > MAX_HANDLING_UNIT_BARCODE_LENGTH ||
      !PRINTABLE_ASCII_PATTERN.test(raw.externalBarcode))
  ) {
    out.push(finding(StockDimensionErrorCode.InvalidHandlingUnit, `${path}.externalBarcode`, `externalBarcode must be null or 1-${MAX_HANDLING_UNIT_BARCODE_LENGTH} printable ASCII chars.`));
  }

  if (out.length > 0 || !codeRes.valid) return fail(out);
  return ok({
    domainId: DomainId.CoreDistribution,
    aiAuthorityLevel: AiAuthorityLevel.None,
    ownsStockQuantities: false,
    isInventoryLedger: false,
    isReservationAuthority: false,
    impliesStockExists: false,
    isPersisted: false,
    enablesWarehousePosting: false,
    handlingUnitId: raw.handlingUnitId as HandlingUnitId,
    tenantId: raw.tenantId as TenantId,
    code: codeRes.value,
    type: raw.type as HandlingUnitType,
    status: raw.status as HandlingUnitStatus,
    warehouseId: raw.warehouseId as WarehouseId | null,
    locationId: raw.locationId as WarehouseLocationId | null,
    externalBarcode: raw.externalBarcode as string | null,
  });
}

export function validateStockDimensionMetadata(
  raw: unknown,
  options: ValidateStockDimensionOptions = {},
): StockDimensionValidationResult<StockDimensionMetadataRecord> {
  const out: StockDimensionValidationFinding[] = [];
  scanHostileInput(raw, 'dimension', out);
  if (out.length > 0) return fail(out);

  if (!isPlainObject(raw)) {
    return fail([finding(StockDimensionErrorCode.MalformedInput, 'dimension', 'dimension must be a plain object.')]);
  }
  rejectUnknownKeys(raw, DIMENSION_KEYS, 'dimension', out);
  checkNonClaims(raw, 'dimension', out);

  if (raw.contractVersion !== STOCK_DIMENSIONS_CONTRACT_VERSION) {
    out.push(finding(StockDimensionErrorCode.MalformedInput, 'dimension.contractVersion', `Expected contractVersion "${STOCK_DIMENSIONS_CONTRACT_VERSION}".`));
  }
  if (!isValidStrictId(raw.tenantId)) out.push(finding(StockDimensionErrorCode.InvalidId, 'dimension.tenantId', 'Invalid tenantId.'));
  else if (options.expectedTenantId && raw.tenantId !== options.expectedTenantId) {
    out.push(finding(StockDimensionErrorCode.TenantMismatch, 'dimension.tenantId', 'Dimension tenant mismatch.'));
  }
  if (!isValidStrictId(raw.productId)) out.push(finding(StockDimensionErrorCode.InvalidId, 'dimension.productId', 'Invalid productId.'));
  else if (options.expectedProductId && raw.productId !== options.expectedProductId) {
    out.push(finding(StockDimensionErrorCode.ProductMismatch, 'dimension.productId', 'Dimension product mismatch.'));
  }
  if (!isValidStrictId(raw.baseUnitId)) out.push(finding(StockDimensionErrorCode.InvalidId, 'dimension.baseUnitId', 'Invalid baseUnitId.'));
  else if (options.expectedBaseUnitId && raw.baseUnitId !== options.expectedBaseUnitId) {
    out.push(finding(StockDimensionErrorCode.BaseUnitMismatch, 'dimension.baseUnitId', 'Dimension baseUnitId mismatch.'));
  }
  if (raw.warehouseId !== null) {
    if (!isValidStrictId(raw.warehouseId)) out.push(finding(StockDimensionErrorCode.InvalidId, 'dimension.warehouseId', 'Invalid warehouseId.'));
    else if (options.expectedWarehouseId && raw.warehouseId !== options.expectedWarehouseId) {
      out.push(finding(StockDimensionErrorCode.WarehouseMismatch, 'dimension.warehouseId', 'Dimension warehouse mismatch.'));
    }
  }
  if (raw.locationId !== null) {
    if (!isValidStrictId(raw.locationId)) out.push(finding(StockDimensionErrorCode.InvalidId, 'dimension.locationId', 'Invalid locationId.'));
    if (raw.warehouseId === null) {
      out.push(finding(StockDimensionErrorCode.WarehouseMismatch, 'dimension.locationId', 'locationId requires a non-null warehouseId.'));
    }
  }

  const scoped: ValidateStockDimensionOptions = {
    expectedTenantId: isValidStrictId(raw.tenantId) ? (raw.tenantId as TenantId) : options.expectedTenantId,
    expectedProductId: isValidStrictId(raw.productId) ? (raw.productId as ProductId) : options.expectedProductId,
    expectedBaseUnitId: isValidStrictId(raw.baseUnitId) ? (raw.baseUnitId as UnitId) : options.expectedBaseUnitId,
    expectedWarehouseId: raw.warehouseId !== null && isValidStrictId(raw.warehouseId) ? (raw.warehouseId as WarehouseId) : options.expectedWarehouseId,
  };

  let packaging: StockPackagingRef | null = null;
  if (raw.packaging !== null) {
    const pkgRes = validateStockPackagingRef(raw.packaging, scoped, 'dimension.packaging');
    if (!pkgRes.valid) out.push(...pkgRes.findings);
    else packaging = pkgRes.value;
  }

  let batch: StockBatchRef | null = null;
  if (raw.batch !== null) {
    const bRes = validateStockBatchRef(raw.batch, scoped, 'dimension.batch');
    if (!bRes.valid) out.push(...bRes.findings);
    else batch = bRes.value;
  }

  let handlingUnit: HandlingUnitRef | null = null;
  if (raw.handlingUnit !== null) {
    const huRes = validateHandlingUnitRef(raw.handlingUnit, scoped, 'dimension.handlingUnit');
    if (!huRes.valid) out.push(...huRes.findings);
    else {
      handlingUnit = huRes.value;
      if (raw.locationId !== null && handlingUnit.locationId !== null && handlingUnit.locationId !== raw.locationId) {
        out.push(finding(StockDimensionErrorCode.WarehouseMismatch, 'dimension.handlingUnit.locationId', 'Handling unit locationId conflicts with dimension locationId.'));
      }
    }
  }

  let standaloneExpiry: StockExpiryMetadata | null = null;
  if (raw.standaloneExpiry !== null) {
    if (batch !== null) {
      out.push(finding(StockDimensionErrorCode.InvalidExpiry, 'dimension.standaloneExpiry', 'Cannot provide both batch.expiry and standaloneExpiry (ambiguous expiry source).'));
    } else {
      const eRes = validateStockExpiryMetadata(raw.standaloneExpiry, 'dimension.standaloneExpiry');
      if (!eRes.valid) out.push(...eRes.findings);
      else standaloneExpiry = eRes.value;
    }
  }

  if (out.length > 0) return fail(out);
  return ok({
    contractVersion: STOCK_DIMENSIONS_CONTRACT_VERSION,
    domainId: DomainId.CoreDistribution,
    aiAuthorityLevel: AiAuthorityLevel.None,
    ownsStockQuantities: false,
    isInventoryLedger: false,
    isReservationAuthority: false,
    impliesStockExists: false,
    isPersisted: false,
    enablesWarehousePosting: false,
    tenantId: raw.tenantId as TenantId,
    productId: raw.productId as ProductId,
    baseUnitId: raw.baseUnitId as UnitId,
    warehouseId: raw.warehouseId as WarehouseId | null,
    locationId: raw.locationId as WarehouseLocationId | null,
    packaging,
    batch,
    handlingUnit,
    standaloneExpiry,
  });
}

export function validateStockBatchCollection(
  batches: unknown,
  options: ValidateStockDimensionOptions = {},
): StockDimensionValidationResult<readonly StockBatchRef[]> {
  if (!Array.isArray(batches)) {
    return fail([finding(StockDimensionErrorCode.MalformedInput, 'batches', 'batches must be an array.')]);
  }
  if (batches.length > MAX_DIMENSION_COLLECTION_SIZE) {
    return fail([finding(StockDimensionErrorCode.CollectionLimitExceeded, 'batches', `Exceeds max collection size ${MAX_DIMENSION_COLLECTION_SIZE}.`)]);
  }
  const out: StockDimensionValidationFinding[] = [];
  const validated: StockBatchRef[] = [];
  const seenIds = new Set<string>();
  const seenKeys = new Set<string>();

  for (let i = 0; i < batches.length; i += 1) {
    const res = validateStockBatchRef(batches[i], options, `batches[${i}]`);
    if (!res.valid) {
      out.push(...res.findings);
      continue;
    }
    const b = res.value;
    if (seenIds.has(b.batchId)) {
      out.push(finding(StockDimensionErrorCode.DuplicateBatch, `batches[${i}].batchId`, `Duplicate batchId "${b.batchId}".`));
      continue;
    }
    seenIds.add(b.batchId);
    const uniq = buildBatchUniquenessKey(b.tenantId, b.productId, b.normalizedBatchNumber);
    if (seenKeys.has(uniq)) {
      out.push(finding(StockDimensionErrorCode.DuplicateBatch, `batches[${i}].batchNumber`, `Duplicate batchNumber "${b.batchNumber}" for product "${b.productId}".`));
      continue;
    }
    seenKeys.add(uniq);
    validated.push(b);
  }
  if (out.length > 0) return fail(out);
  return ok(validated);
}

export function validateHandlingUnitCollection(
  units: unknown,
  options: ValidateStockDimensionOptions = {},
): StockDimensionValidationResult<readonly HandlingUnitRef[]> {
  if (!Array.isArray(units)) {
    return fail([finding(StockDimensionErrorCode.MalformedInput, 'handlingUnits', 'handlingUnits must be an array.')]);
  }
  if (units.length > MAX_DIMENSION_COLLECTION_SIZE) {
    return fail([finding(StockDimensionErrorCode.CollectionLimitExceeded, 'handlingUnits', `Exceeds max collection size ${MAX_DIMENSION_COLLECTION_SIZE}.`)]);
  }
  const out: StockDimensionValidationFinding[] = [];
  const validated: HandlingUnitRef[] = [];
  const seenIds = new Set<string>();
  const seenCodes = new Set<string>();

  for (let i = 0; i < units.length; i += 1) {
    const res = validateHandlingUnitRef(units[i], options, `handlingUnits[${i}]`);
    if (!res.valid) {
      out.push(...res.findings);
      continue;
    }
    const hu = res.value;
    if (seenIds.has(hu.handlingUnitId)) {
      out.push(finding(StockDimensionErrorCode.DuplicateHandlingUnit, `handlingUnits[${i}].handlingUnitId`, `Duplicate handlingUnitId "${hu.handlingUnitId}".`));
      continue;
    }
    seenIds.add(hu.handlingUnitId);
    const codeKey = `${hu.tenantId}\0${hu.code}`;
    if (seenCodes.has(codeKey)) {
      out.push(finding(StockDimensionErrorCode.DuplicateHandlingUnit, `handlingUnits[${i}].code`, `Duplicate handling unit code "${hu.code}".`));
      continue;
    }
    seenCodes.add(codeKey);
    validated.push(hu);
  }
  if (out.length > 0) return fail(out);
  return ok(validated);
}

/** Deterministic metadata key (NEVER implies stock exists at this key). */
export function buildCanonicalStockDimensionKey(record: StockDimensionMetadataRecord): string {
  return [
    record.tenantId,
    record.warehouseId ?? '-',
    record.locationId ?? '-',
    record.productId,
    record.baseUnitId,
    record.packaging?.packagingId ?? '-',
    record.batch?.batchId ?? '-',
    record.handlingUnit?.handlingUnitId ?? '-',
  ].join('|');
}
