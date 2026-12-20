/**
 * Shared Canonical Warehouse Domain Contracts & Pure Structural Validators
 * for DISTROVA Phase 2 (P3.6.2).
 *
 * DB-agnostic and isomorphic (safe for browser and Node.js).
 * Reuses established P3.1–P3.5 primitives without duplicating product, batch,
 * quantity, or authorization logic:
 * - `ProductId` (`catalogue.ts`)
 * - `BatchId`, `validateBatchIdentifierStrict` (`batchInventory.ts`)
 * - `TenantId`, `ActorId`, `PermissionCode` (`security.ts`)
 * - `DomainId` (`constants.ts`)
 *
 * STRICT SCOPE BOUNDARIES (P3.6.2):
 * - Domain contracts and pure structural validators ONLY.
 * - NO repository port, in-memory adapter, API route, database schema,
 *   migration, ledger extension, projection engine, availability calculation,
 *   FEFO execution, reservation mutation, or UI integration.
 * - P3.3 `StockLedgerService` remains the SOLE stock-posting authority.
 * - P3.4 remains the SOLE batch/FEFO eligibility and allocation authority.
 * - P3.5 remains the SOLE reservation lifecycle and commitment authority.
 * - Does NOT modify or retrofit P3.3/P3.4/P3.5 runtime behavior or contracts.
 * - `WarehouseAttributionRef` is a future-facing reference contract ONLY and is
 *   NOT currently enforced by P3.3 `StockLedgerService`.
 *
 * VALIDATION BOUNDARIES:
 * 1. Structural validation (IN SCOPE here):
 *    - Field presence, primitive types, strict identifier structure.
 *    - Supported lifecycle enum values (`active` | `inactive`).
 *    - Explicit discriminated batch/non-batch position consistency.
 *    - Unknown-field rejection on contract objects and request DTOs.
 * 2. Authoritative validation (OUT OF SCOPE — requires future server/DB layer):
 *    - Database existence and uniqueness (including warehouse code uniqueness).
 *    - Real tenant/warehouse ownership verification.
 *    - Product-to-batch relationship and tracking-mode verification.
 *    - Actor authentication, RBAC permissions, warehouse access allowlists,
 *      and AI mutation denial (`evaluateGovernanceGuard`).
 *    - Stock availability, ledger consistency, and DB NULL uniqueness rules.
 *
 * A `{ valid: true }` result from any validator in this module proves
 * structural validity ONLY — NEVER authoritative ownership, existence,
 * uniqueness, authorization, stock availability, or ledger enforcement.
 */

import { validateBatchIdentifierStrict, type BatchId } from './batchInventory.ts';
import type { ProductId } from './catalogue.ts';
import { DomainId } from './constants.ts';
import type { ActorId, PermissionCode, TenantId } from './security.ts';

// ---------------------------------------------------------------------------
// Branded Identifier
// ---------------------------------------------------------------------------

declare const warehouseIdBrand: unique symbol;

/** Branded immutable opaque identifier for a tenant-scoped warehouse. */
export type WarehouseId = string & { readonly [warehouseIdBrand]: true };

export function asWarehouseId(value: string): WarehouseId {
  return value as WarehouseId;
}

// ---------------------------------------------------------------------------
// Provisional RBAC Permissions (No Authorization Executed Here)
// ---------------------------------------------------------------------------

/**
 * Provisional RBAC permission codes pending P2.4/P3.6.8 reconciliation.
 * Structural validators NEVER grant permissions; future server callers enforce
 * `evaluateGovernanceGuard` plus server-side warehouse access checks.
 * AI actors remain permanently denied on all mutating permissions.
 */
export const WAREHOUSE_PERMISSIONS = {
  READ: `${DomainId.CoreDistribution}:warehouse:read` as PermissionCode,
  CREATE: `${DomainId.CoreDistribution}:warehouse:create` as PermissionCode,
  UPDATE: `${DomainId.CoreDistribution}:warehouse:update` as PermissionCode,
  DEACTIVATE: `${DomainId.CoreDistribution}:warehouse:deactivate` as PermissionCode,
} as const;

// ---------------------------------------------------------------------------
// Minimal Warehouse Lifecycle Status (No Invented Transitions or Policies)
// ---------------------------------------------------------------------------

/**
 * Strictly minimal warehouse lifecycle status.
 * Transition legality, deactivation blockers (stock/reservations/operations),
 * and reactivation rules are intentionally NOT defined in P3.6.2.
 */
export enum WarehouseLifecycleStatus {
  Active = 'active',
  Inactive = 'inactive',
}

// ---------------------------------------------------------------------------
// Error Codes & Structured Validation Envelope
// ---------------------------------------------------------------------------

export enum WarehouseErrorCode {
  ValidationError = 'WAREHOUSE_VALIDATION_ERROR',
  UnknownField = 'WAREHOUSE_UNKNOWN_FIELD',
  InvalidCode = 'WAREHOUSE_INVALID_CODE',
  InvalidStatus = 'WAREHOUSE_INVALID_STATUS',
  InvalidTrackingMode = 'WAREHOUSE_INVALID_TRACKING_MODE',
  BatchIdentityMismatch = 'WAREHOUSE_BATCH_IDENTITY_MISMATCH',
}

export class WarehouseError extends Error {
  readonly code: WarehouseErrorCode;
  readonly details?: Readonly<Record<string, string | number | boolean | null>>;

  constructor(
    code: WarehouseErrorCode,
    message: string,
    details?: Readonly<Record<string, string | number | boolean | null>>,
  ) {
    super(message);
    this.name = 'WarehouseError';
    this.code = code;
    this.details = details;
  }
}

export interface WarehouseValidationFailure {
  readonly valid: false;
  readonly code: WarehouseErrorCode;
  readonly message: string;
  readonly details?: Readonly<Record<string, string | number | boolean | null>>;
}

export type WarehouseValidationResult<TValue = true> =
  | { readonly valid: true; readonly value: TValue }
  | WarehouseValidationFailure;

// ---------------------------------------------------------------------------
// Explicitly Unresolved Decisions (Documented, Never Silently Defaulted)
// ---------------------------------------------------------------------------

export const UNRESOLVED_WAREHOUSE_POLICY_DECISIONS = Object.freeze([
  'warehouse_code_normalization_and_db_uniqueness',
  'default_warehouse_assignment',
  'legacy_inventory_and_reservation_migration',
  'deactivation_restrictions_with_stock_or_commitments',
  'automatic_warehouse_selection',
  'reservation_splitting_and_cross_warehouse_fefo',
  'database_null_uniqueness_semantics',
] as const);

export type UnresolvedWarehousePolicyDecision =
  (typeof UNRESOLVED_WAREHOUSE_POLICY_DECISIONS)[number];

// ---------------------------------------------------------------------------
// A. Warehouse Identity, Lifecycle State, Domain Record & Client Request DTO
// ---------------------------------------------------------------------------

/**
 * Strictly immutable internal/persisted warehouse identity.
 * Preserves `code` verbatim — does NOT invent case-folding or normalization.
 */
export interface WarehouseIdentity {
  readonly id: WarehouseId;
  readonly tenantId: TenantId;
  readonly code: string;
  readonly nameEn: string;
  readonly nameUr: string | null;
}

/**
 * Mutable warehouse lifecycle state kept strictly separate from
 * `WarehouseIdentity` (matching P3.4 `BatchLifecycleState` convention).
 */
export interface WarehouseLifecycleState {
  readonly status: WarehouseLifecycleStatus;
  readonly statusReason: string | null;
  readonly version: number;
  readonly updatedAt: string;
  readonly updatedBy: ActorId;
}

/** Full internal/persisted warehouse domain record. */
export interface WarehouseRecord {
  readonly identity: WarehouseIdentity;
  readonly lifecycle: WarehouseLifecycleState;
  readonly createdAt: string;
  readonly createdBy: ActorId;
}

/**
 * Client-facing creation request DTO.
 * Intentionally excludes server-controlled fields (`id`, `tenantId`, `status`,
 * `version`, `createdAt`, `createdBy`, `updatedAt`, `updatedBy`).
 */
export interface CreateWarehouseRequestDto {
  readonly code: string;
  readonly nameEn: string;
  readonly nameUr?: string | null;
}

// ---------------------------------------------------------------------------
// B. Discriminated Inventory Position Identity (Tenant + Warehouse + Product + Batch)
// ---------------------------------------------------------------------------

/** Explicit tracking discriminator distinguishing batch-tracked vs non-batch positions. */
export type InventoryPositionTrackingMode = 'batch_tracked' | 'non_batch';

/**
 * Logical identity of a batch-tracked inventory position.
 * Reuses existing `TenantId`, `ProductId`, and `BatchId` without creating a
 * parallel identity authority or concatenating composite key strings.
 */
export interface BatchTrackedInventoryPositionIdentity {
  readonly trackingMode: 'batch_tracked';
  readonly tenantId: TenantId;
  readonly warehouseId: WarehouseId;
  readonly productId: ProductId;
  readonly batchId: BatchId;
}

/**
 * Logical identity of a non-batch inventory position.
 * Explicitly sets `batchId: null` without deciding database NULL uniqueness semantics.
 */
export interface NonBatchInventoryPositionIdentity {
  readonly trackingMode: 'non_batch';
  readonly tenantId: TenantId;
  readonly warehouseId: WarehouseId;
  readonly productId: ProductId;
  readonly batchId: null;
}

/**
 * Canonical logical inventory position identity: `Tenant + Warehouse + Product + Batch`.
 * Uses an explicit discriminated union (zero string concatenation, zero implicit coercion).
 */
export type InventoryPositionIdentity =
  | BatchTrackedInventoryPositionIdentity
  | NonBatchInventoryPositionIdentity;

// ---------------------------------------------------------------------------
// C. Minimal Future-Facing Warehouse Attribution Reference
// ---------------------------------------------------------------------------

/**
 * Minimal warehouse attribution reference for future warehouse-scoped stock
 * operations.
 *
 * IMPORTANT:
 * - Separate from authorization and inventory posting.
 * - NOT yet retrofitted onto or enforced by P3.3 `StockLedgerService`.
 * - Structural validity of this object proves neither tenant ownership nor
 *   actor access rights to the referenced warehouse.
 */
export interface WarehouseAttributionRef {
  readonly tenantId: TenantId;
  readonly warehouseId: WarehouseId;
}

// ---------------------------------------------------------------------------
// Internal Structural Helpers
// ---------------------------------------------------------------------------

const CONTROL_CHAR_PATTERN = /[\u0000-\u001F\u007F]/;
const STRICT_PRINTABLE_ASCII_NO_EDGE_WS = /^[\x21-\x7E](?:[\x20-\x7E]*[\x21-\x7E])?$/;
const ISO_DATETIME_PATTERN =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;
const VALID_WAREHOUSE_STATUSES = new Set<string>(Object.values(WarehouseLifecycleStatus));

const MAX_WAREHOUSE_CODE_LENGTH = 64;
const MAX_WAREHOUSE_NAME_LENGTH = 160;
const MAX_REASON_LENGTH = 500;

const ALLOWED_CREATE_DTO_KEYS = new Set(['code', 'nameEn', 'nameUr']);
const ALLOWED_IDENTITY_KEYS = new Set(['id', 'tenantId', 'code', 'nameEn', 'nameUr']);
const ALLOWED_LIFECYCLE_KEYS = new Set([
  'status',
  'statusReason',
  'version',
  'updatedAt',
  'updatedBy',
]);
const ALLOWED_RECORD_KEYS = new Set(['identity', 'lifecycle', 'createdAt', 'createdBy']);
const ALLOWED_POSITION_KEYS = new Set([
  'trackingMode',
  'tenantId',
  'warehouseId',
  'productId',
  'batchId',
]);
const ALLOWED_ATTRIBUTION_KEYS = new Set(['tenantId', 'warehouseId']);

function fail(
  code: WarehouseErrorCode,
  message: string,
  details?: Readonly<Record<string, string | number | boolean | null>>,
): WarehouseValidationFailure {
  return { valid: false, code, message, ...(details ? { details } : {}) };
}

function isPlainObject(raw: unknown): raw is Record<string, unknown> {
  return (
    raw !== null &&
    typeof raw === 'object' &&
    !Array.isArray(raw) &&
    (Object.getPrototypeOf(raw) === Object.prototype || Object.getPrototypeOf(raw) === null)
  );
}

function assertAllowedKeys(
  obj: Record<string, unknown>,
  allowed: ReadonlySet<string>,
  context: string,
): WarehouseValidationFailure | null {
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) {
      return fail(
        WarehouseErrorCode.UnknownField,
        `Unexpected field "${key}" in ${context}.`,
        { field: key, context },
      );
    }
  }
  return null;
}

function validateStrictId(raw: unknown, fieldName: string): WarehouseValidationResult<string> {
  const res = validateBatchIdentifierStrict(raw, fieldName);
  if (!res.valid) {
    return fail(WarehouseErrorCode.ValidationError, res.message, { field: fieldName });
  }
  return { valid: true, value: res.value };
}

function validateDisplayText(
  raw: unknown,
  fieldName: string,
  maxLength: number,
): WarehouseValidationResult<string> {
  if (typeof raw !== 'string') {
    return fail(WarehouseErrorCode.ValidationError, `${fieldName} must be a non-empty string.`, {
      field: fieldName,
    });
  }
  if (raw.length === 0 || raw !== raw.trim()) {
    return fail(
      WarehouseErrorCode.ValidationError,
      `${fieldName} cannot be empty or contain leading/trailing whitespace.`,
      { field: fieldName },
    );
  }
  if (CONTROL_CHAR_PATTERN.test(raw)) {
    return fail(
      WarehouseErrorCode.ValidationError,
      `${fieldName} cannot contain control characters.`,
      { field: fieldName },
    );
  }
  if (raw.length > maxLength) {
    return fail(
      WarehouseErrorCode.ValidationError,
      `${fieldName} exceeds maximum length of ${maxLength}.`,
      { field: fieldName, maxLength },
    );
  }
  return { valid: true, value: raw };
}

function validateIsoTimestamp(raw: unknown, fieldName: string): WarehouseValidationResult<string> {
  if (typeof raw !== 'string' || !ISO_DATETIME_PATTERN.test(raw) || Number.isNaN(Date.parse(raw))) {
    return fail(
      WarehouseErrorCode.ValidationError,
      `${fieldName} must be a valid ISO-8601 timestamp with timezone offset or Z.`,
      { field: fieldName },
    );
  }
  return { valid: true, value: raw };
}

// ---------------------------------------------------------------------------
// Public Pure Structural Validators
// ---------------------------------------------------------------------------

/** Validate a branded `WarehouseId` string structurally. */
export function validateWarehouseId(raw: unknown, fieldName = 'warehouseId'): WarehouseValidationResult<WarehouseId> {
  const res = validateStrictId(raw, fieldName);
  if (!res.valid) return res;
  return { valid: true, value: asWarehouseId(res.value) };
}

/**
 * Validate a warehouse code structurally while preserving it verbatim.
 * Intentionally does NOT normalize, trim, or case-fold (policy unresolved).
 */
export function validateWarehouseCode(raw: unknown, fieldName = 'code'): WarehouseValidationResult<string> {
  if (typeof raw !== 'string') {
    return fail(
      WarehouseErrorCode.InvalidCode,
      `${fieldName} must be a non-empty string (numeric coercion is rejected).`,
      { field: fieldName },
    );
  }
  if (
    raw.length === 0 ||
    raw.length > MAX_WAREHOUSE_CODE_LENGTH ||
    !STRICT_PRINTABLE_ASCII_NO_EDGE_WS.test(raw)
  ) {
    return fail(
      WarehouseErrorCode.InvalidCode,
      `${fieldName} must be 1–${MAX_WAREHOUSE_CODE_LENGTH} printable ASCII characters without leading/trailing whitespace or control characters.`,
      { field: fieldName, maxLength: MAX_WAREHOUSE_CODE_LENGTH },
    );
  }
  return { valid: true, value: raw };
}

/** Validate a `WarehouseLifecycleStatus` enum value (`active` | `inactive`). */
export function validateWarehouseLifecycleStatus(
  raw: unknown,
  fieldName = 'status',
): WarehouseValidationResult<WarehouseLifecycleStatus> {
  if (typeof raw !== 'string' || !VALID_WAREHOUSE_STATUSES.has(raw)) {
    return fail(
      WarehouseErrorCode.InvalidStatus,
      `${fieldName} must be one of: ${[...VALID_WAREHOUSE_STATUSES].join(', ')}.`,
      { field: fieldName },
    );
  }
  return { valid: true, value: raw as WarehouseLifecycleStatus };
}

/**
 * Structurally validate a client-facing `CreateWarehouseRequestDto`.
 * Rejects server-controlled fields (`tenantId`, `id`, `status`, `version`, etc.).
 */
export function validateCreateWarehouseRequestDto(
  raw: unknown,
): WarehouseValidationResult<CreateWarehouseRequestDto> {
  if (!isPlainObject(raw)) {
    return fail(
      WarehouseErrorCode.ValidationError,
      'CreateWarehouseRequestDto must be a plain object.',
    );
  }
  const unknownErr = assertAllowedKeys(raw, ALLOWED_CREATE_DTO_KEYS, 'CreateWarehouseRequestDto');
  if (unknownErr) return unknownErr;

  const codeRes = validateWarehouseCode(raw.code, 'code');
  if (!codeRes.valid) return codeRes;

  const nameEnRes = validateDisplayText(raw.nameEn, 'nameEn', MAX_WAREHOUSE_NAME_LENGTH);
  if (!nameEnRes.valid) return nameEnRes;

  let nameUr: string | null = null;
  if (raw.nameUr !== undefined && raw.nameUr !== null) {
    const nameUrRes = validateDisplayText(raw.nameUr, 'nameUr', MAX_WAREHOUSE_NAME_LENGTH);
    if (!nameUrRes.valid) return nameUrRes;
    nameUr = nameUrRes.value;
  }

  return {
    valid: true,
    value: Object.freeze({
      code: codeRes.value,
      nameEn: nameEnRes.value,
      nameUr,
    }),
  };
}

/** Structurally validate an internal/persisted `WarehouseIdentity`. */
export function validateWarehouseIdentity(
  raw: unknown,
): WarehouseValidationResult<WarehouseIdentity> {
  if (!isPlainObject(raw)) {
    return fail(WarehouseErrorCode.ValidationError, 'WarehouseIdentity must be a plain object.');
  }
  const unknownErr = assertAllowedKeys(raw, ALLOWED_IDENTITY_KEYS, 'WarehouseIdentity');
  if (unknownErr) return unknownErr;

  const idRes = validateWarehouseId(raw.id, 'id');
  if (!idRes.valid) return idRes;

  const tenantRes = validateStrictId(raw.tenantId, 'tenantId');
  if (!tenantRes.valid) return tenantRes;

  const codeRes = validateWarehouseCode(raw.code, 'code');
  if (!codeRes.valid) return codeRes;

  const nameEnRes = validateDisplayText(raw.nameEn, 'nameEn', MAX_WAREHOUSE_NAME_LENGTH);
  if (!nameEnRes.valid) return nameEnRes;

  let nameUr: string | null;
  if (raw.nameUr === null) {
    nameUr = null;
  } else {
    const nameUrRes = validateDisplayText(raw.nameUr, 'nameUr', MAX_WAREHOUSE_NAME_LENGTH);
    if (!nameUrRes.valid) return nameUrRes;
    nameUr = nameUrRes.value;
  }

  return {
    valid: true,
    value: Object.freeze({
      id: idRes.value,
      tenantId: tenantRes.value as TenantId,
      code: codeRes.value,
      nameEn: nameEnRes.value,
      nameUr,
    }),
  };
}

/** Structurally validate a mutable `WarehouseLifecycleState`. */
export function validateWarehouseLifecycleState(
  raw: unknown,
): WarehouseValidationResult<WarehouseLifecycleState> {
  if (!isPlainObject(raw)) {
    return fail(
      WarehouseErrorCode.ValidationError,
      'WarehouseLifecycleState must be a plain object.',
    );
  }
  const unknownErr = assertAllowedKeys(raw, ALLOWED_LIFECYCLE_KEYS, 'WarehouseLifecycleState');
  if (unknownErr) return unknownErr;

  const statusRes = validateWarehouseLifecycleStatus(raw.status, 'status');
  if (!statusRes.valid) return statusRes;

  let statusReason: string | null;
  if (raw.statusReason === null) {
    statusReason = null;
  } else {
    const reasonRes = validateDisplayText(raw.statusReason, 'statusReason', MAX_REASON_LENGTH);
    if (!reasonRes.valid) return reasonRes;
    statusReason = reasonRes.value;
  }

  if (typeof raw.version !== 'number' || !Number.isInteger(raw.version) || raw.version < 1) {
    return fail(
      WarehouseErrorCode.ValidationError,
      'version must be a positive safe integer (>= 1).',
      { field: 'version' },
    );
  }

  const updatedAtRes = validateIsoTimestamp(raw.updatedAt, 'updatedAt');
  if (!updatedAtRes.valid) return updatedAtRes;

  const updatedByRes = validateStrictId(raw.updatedBy, 'updatedBy');
  if (!updatedByRes.valid) return updatedByRes;

  return {
    valid: true,
    value: Object.freeze({
      status: statusRes.value,
      statusReason,
      version: raw.version,
      updatedAt: updatedAtRes.value,
      updatedBy: updatedByRes.value as ActorId,
    }),
  };
}

/** Structurally validate a complete internal `WarehouseRecord`. */
export function validateWarehouseRecord(raw: unknown): WarehouseValidationResult<WarehouseRecord> {
  if (!isPlainObject(raw)) {
    return fail(WarehouseErrorCode.ValidationError, 'WarehouseRecord must be a plain object.');
  }
  const unknownErr = assertAllowedKeys(raw, ALLOWED_RECORD_KEYS, 'WarehouseRecord');
  if (unknownErr) return unknownErr;

  const identityRes = validateWarehouseIdentity(raw.identity);
  if (!identityRes.valid) return identityRes;

  const lifecycleRes = validateWarehouseLifecycleState(raw.lifecycle);
  if (!lifecycleRes.valid) return lifecycleRes;

  const createdAtRes = validateIsoTimestamp(raw.createdAt, 'createdAt');
  if (!createdAtRes.valid) return createdAtRes;

  const createdByRes = validateStrictId(raw.createdBy, 'createdBy');
  if (!createdByRes.valid) return createdByRes;

  return {
    valid: true,
    value: Object.freeze({
      identity: identityRes.value,
      lifecycle: lifecycleRes.value,
      createdAt: createdAtRes.value,
      createdBy: createdByRes.value as ActorId,
    }),
  };
}

/**
 * Structurally validate a canonical `InventoryPositionIdentity`
 * (`Tenant + Warehouse + Product + Batch`).
 *
 * Strictly enforces the explicit `trackingMode` discriminator:
 * - `'batch_tracked'` requires a valid non-null `batchId`.
 * - `'non_batch'` requires `batchId === null`.
 */
export function validateInventoryPositionIdentity(
  raw: unknown,
): WarehouseValidationResult<InventoryPositionIdentity> {
  if (!isPlainObject(raw)) {
    return fail(
      WarehouseErrorCode.ValidationError,
      'InventoryPositionIdentity must be a plain object.',
    );
  }
  const unknownErr = assertAllowedKeys(raw, ALLOWED_POSITION_KEYS, 'InventoryPositionIdentity');
  if (unknownErr) return unknownErr;

  const mode = raw.trackingMode;
  if (mode !== 'batch_tracked' && mode !== 'non_batch') {
    return fail(
      WarehouseErrorCode.InvalidTrackingMode,
      'trackingMode must be "batch_tracked" or "non_batch".',
      { field: 'trackingMode' },
    );
  }

  const tenantRes = validateStrictId(raw.tenantId, 'tenantId');
  if (!tenantRes.valid) return tenantRes;

  const warehouseRes = validateWarehouseId(raw.warehouseId, 'warehouseId');
  if (!warehouseRes.valid) return warehouseRes;

  const productRes = validateStrictId(raw.productId, 'productId');
  if (!productRes.valid) return productRes;

  if (mode === 'batch_tracked') {
    if (raw.batchId === null || raw.batchId === undefined) {
      return fail(
        WarehouseErrorCode.BatchIdentityMismatch,
        'batch_tracked inventory position requires a non-null batchId.',
        { trackingMode: mode, field: 'batchId' },
      );
    }
    const batchRes = validateStrictId(raw.batchId, 'batchId');
    if (!batchRes.valid) return batchRes;

    return {
      valid: true,
      value: Object.freeze({
        trackingMode: 'batch_tracked',
        tenantId: tenantRes.value as TenantId,
        warehouseId: warehouseRes.value,
        productId: productRes.value as ProductId,
        batchId: batchRes.value as BatchId,
      }),
    };
  }

  if (raw.batchId !== null) {
    return fail(
      WarehouseErrorCode.BatchIdentityMismatch,
      'non_batch inventory position requires batchId to be explicitly null.',
      { trackingMode: mode, field: 'batchId' },
    );
  }

  return {
    valid: true,
    value: Object.freeze({
      trackingMode: 'non_batch',
      tenantId: tenantRes.value as TenantId,
      warehouseId: warehouseRes.value,
      productId: productRes.value as ProductId,
      batchId: null,
    }),
  };
}

/**
 * Structurally validate a future-facing `WarehouseAttributionRef`.
 * Proves structural shape ONLY — does NOT verify authorization, ownership,
 * existence, or P3.3 ledger enforcement.
 */
export function validateWarehouseAttributionRef(
  raw: unknown,
): WarehouseValidationResult<WarehouseAttributionRef> {
  if (!isPlainObject(raw)) {
    return fail(
      WarehouseErrorCode.ValidationError,
      'WarehouseAttributionRef must be a plain object.',
    );
  }
  const unknownErr = assertAllowedKeys(raw, ALLOWED_ATTRIBUTION_KEYS, 'WarehouseAttributionRef');
  if (unknownErr) return unknownErr;

  const tenantRes = validateStrictId(raw.tenantId, 'tenantId');
  if (!tenantRes.valid) return tenantRes;

  const warehouseRes = validateWarehouseId(raw.warehouseId, 'warehouseId');
  if (!warehouseRes.valid) return warehouseRes;

  return {
    valid: true,
    value: Object.freeze({
      tenantId: tenantRes.value as TenantId,
      warehouseId: warehouseRes.value,
    }),
  };
}
