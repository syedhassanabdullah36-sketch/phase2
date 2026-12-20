/**
 * Shared Inventory Core domain contracts and pure deterministic validation
 * engine for DISTROVA Phase 2 (P3.3.2).
 *
 * DB-agnostic and isomorphic (safe for browser and Node.js).
 * Reuses existing QUANTITY_SCALE = 1000, ScaledQuantity, RoundingMode,
 * validateIdentifier, and SerializedRational primitives without duplicating
 * quantity, money, unit, or authorization logic.
 *
 * SCOPE BOUNDARIES:
 * - Contracts and pure validators ONLY. No ledger engine, no balance mutation
 *   service, no runInTransaction stub, no persistence adapter, no HTTP/UI.
 * - Explicitly excludes Batch/FEFO/Expiry, Multi-Warehouse, Transfers,
 *   Reservations, Valuation/COGS, Intelligence, and Reports.
 * - Quantity convention: strictly POSITIVE magnitude (`quantity` scaled by
 *   QUANTITY_SCALE = 1000) paired with explicit `direction` (`in` | `out`).
 * - Authorization stays separate from pure validation: callers enforce
 *   `evaluateGovernanceGuard` with `INVENTORY_PERMISSIONS` BEFORE invoking
 *   domain validators/services.
 *
 * FUTURE TRANSACTIONAL & CONCURRENCY CONTRACT (for P3.3.3+):
 * - Atomic single-transaction commit of: idempotency record + immutable
 *   StockTransactionRecord + append-only StockMovementRecord(s) +
 *   StockBalanceRecord upsert + transactional outbox event.
 * - Per-(tenantId, productId) mutation serialization (PostgreSQL row/advisory
 *   lock) plus optimistic `version` check.
 * - Rollback on any partial failure; deterministic movement ordering via
 *   monotonic `sequence` per (tenantId, productId).
 */

import {
  validateIdentifier,
  type ProductId,
  type ProductLifecycleStatus,
} from './catalogue.ts';
import type { SerializedRational, UnitDimension, UnitId } from './catalogueTaxonomy.ts';
import { DomainId } from './constants.ts';
import { RoundingMode } from './money.ts';
import {
  addQuantity,
  asScaledQuantity,
  parseScaledQuantity,
  scaledQuantityFromInteger,
  scaledQuantityToString,
  serializeScaledQuantity,
  subtractQuantity,
  type ScaledQuantity,
} from './quantity.ts';
import type { ActorId, PermissionCode, TenantId } from './security.ts';
import type { WarehouseAttributionRef } from './warehouse.ts';

declare const inventoryTransactionIdBrand: unique symbol;
declare const stockMovementIdBrand: unique symbol;
declare const inventoryPostingIdBrand: unique symbol;

export type InventoryTransactionId = string & { readonly [inventoryTransactionIdBrand]: true };
export type StockMovementId = string & { readonly [stockMovementIdBrand]: true };
export type InventoryPostingId = string & { readonly [inventoryPostingIdBrand]: true };

export function asInventoryTransactionId(value: string): InventoryTransactionId {
  return value as InventoryTransactionId;
}

export function asStockMovementId(value: string): StockMovementId {
  return value as StockMovementId;
}

export function asInventoryPostingId(value: string): InventoryPostingId {
  return value as InventoryPostingId;
}

/**
 * Signed 64-bit PostgreSQL BIGINT max value: 9,223,372,036,854,775,807.
 * Supports up to ~9.22 quadrillion units at QUANTITY_SCALE = 1000 while
 * exceeding Number.MAX_SAFE_INTEGER to guarantee zero floating-point loss.
 */
export const MAX_INVENTORY_SCALED_QUANTITY = 9_223_372_036_854_775_807n;

/**
 * Provisional RBAC permission codes pending P2.4 reconciliation with the
 * original DISTROVA `rbac.ts`. AI actors are strictly denied ALL mutating
 * permissions via `evaluateGovernanceGuard`.
 */
export const INVENTORY_PERMISSIONS = {
  READ: `${DomainId.CoreDistribution}:inventory:read` as PermissionCode,
  WRITE: `${DomainId.CoreDistribution}:inventory:write` as PermissionCode,
  ADJUST: `${DomainId.CoreDistribution}:inventory:adjust` as PermissionCode,
  OPENING: `${DomainId.CoreDistribution}:inventory:opening` as PermissionCode,
  REVERSE: `${DomainId.CoreDistribution}:inventory:reverse` as PermissionCode,
  NEGATIVE_OVERRIDE: `${DomainId.CoreDistribution}:inventory:negative_override` as PermissionCode,
} as const;

export const INVENTORY_EVENT_TYPES = {
  OPENING_STOCK_POSTED: 'core.distribution.inventory.opening_stock_posted',
  RECEIPT_POSTED: 'core.distribution.inventory.receipt_posted',
  ISSUE_POSTED: 'core.distribution.inventory.issue_posted',
  ADJUSTMENT_POSTED: 'core.distribution.inventory.adjustment_posted',
  AVAILABILITY_CHANGED: 'core.distribution.inventory.availability_changed',
  TRANSACTION_REVERSED: 'core.distribution.inventory.transaction_reversed',
} as const;

export type InventoryEventType =
  (typeof INVENTORY_EVENT_TYPES)[keyof typeof INVENTORY_EVENT_TYPES];

export enum InventoryTransactionStatus {
  Draft = 'draft',
  Posted = 'posted',
}

export enum InventoryTransactionType {
  OpeningStock = 'opening_stock',
  Receipt = 'receipt',
  Issue = 'issue',
  Adjustment = 'adjustment',
  AvailabilityTransfer = 'availability_transfer',
  Reversal = 'reversal',
}

export enum StockMovementType {
  OpeningStock = 'opening_stock',
  Receipt = 'receipt',
  Issue = 'issue',
  AdjustmentIn = 'adjustment_in',
  AdjustmentOut = 'adjustment_out',
  AvailabilityOut = 'availability_out',
  AvailabilityIn = 'availability_in',
  Reversal = 'reversal',
}

export enum StockMovementDirection {
  In = 'in',
  Out = 'out',
}

export enum StockBucket {
  Available = 'available',
  Unavailable = 'unavailable',
}

export enum NegativeStockPolicy {
  Deny = 'DENY',
  AllowWithPermission = 'ALLOW_WITH_PERMISSION',
}

/** Fail-closed default: negative stock is prohibited unless explicitly authorized. */
export const DEFAULT_NEGATIVE_STOCK_POLICY = NegativeStockPolicy.Deny;

export enum InventoryReferenceType {
  Opening = 'opening',
  Manual = 'manual',
  Grn = 'grn',
  Order = 'order',
  Return = 'return',
  Count = 'count',
  Reversal = 'reversal',
}

export enum InventoryErrorCode {
  ValidationError = 'VALIDATION_ERROR',
  TenantMismatch = 'TENANT_MISMATCH',
  NotFound = 'NOT_FOUND',
  ProductNotEligible = 'PRODUCT_NOT_ELIGIBLE',
  BaseUnitMismatch = 'BASE_UNIT_MISMATCH',
  BaseUnitUnresolved = 'BASE_UNIT_UNRESOLVED',
  OpeningStockAlreadyPosted = 'OPENING_STOCK_ALREADY_POSTED',
  InsufficientStock = 'INSUFFICIENT_STOCK',
  NegativeStockForbidden = 'NEGATIVE_STOCK_FORBIDDEN',
  InvalidMovementSemantics = 'INVALID_MOVEMENT_SEMANTICS',
  InvalidTransactionState = 'INVALID_TRANSACTION_STATE',
  AlreadyReversed = 'ALREADY_REVERSED',
  ReversalNotAllowed = 'REVERSAL_NOT_ALLOWED',
  ReversalQuantityExceeded = 'REVERSAL_QUANTITY_EXCEEDED',
  PartialReversalNotAllowed = 'PARTIAL_REVERSAL_NOT_ALLOWED',
  QuantityOverflow = 'QUANTITY_OVERFLOW',
  VersionConflict = 'VERSION_CONFLICT',
  IdempotencyConflict = 'IDEMPOTENCY_KEY_CONFLICT',
  InvariantViolation = 'INVARIANT_VIOLATION',
  LifecycleBlocked = 'LIFECYCLE_BLOCKED',
  WarehousePostingDisabled = 'WAREHOUSE_POSTING_DISABLED',
  WarehouseMismatch = 'WAREHOUSE_MISMATCH',
}

export class InventoryError extends Error {
  readonly code: InventoryErrorCode;
  readonly details?: Readonly<Record<string, string | number | boolean | null>>;

  constructor(
    code: InventoryErrorCode,
    message: string,
    details?: Readonly<Record<string, string | number | boolean | null>>,
  ) {
    super(message);
    this.name = 'InventoryError';
    this.code = code;
    this.details = details;
  }
}

export interface InventoryValidationFailure {
  readonly valid: false;
  readonly code: InventoryErrorCode;
  readonly message: string;
  readonly details?: Readonly<Record<string, string | number | boolean | null>>;
}

export type InventoryValidationResult<TValue = true> =
  | { readonly valid: true; readonly value: TValue }
  | InventoryValidationFailure;

// ---------------------------------------------------------------------------
// Core Inventory Contracts (JSON-safe string quantities, ZERO floats)
// ---------------------------------------------------------------------------

/**
 * Browser-safe structural match for server-side `PackagingConversionSnapshot`
 * (P3.2.5). Allows inventory movements to carry immutable packaging conversion
 * provenance without importing server modules into `src/shared`.
 */
export interface InventoryPackagingSnapshotRef {
  readonly snapshotSchemaVersion: 1;
  readonly tenantId: TenantId;
  readonly productId: ProductId;
  readonly packagingId: string;
  readonly packagingVersion: number;
  readonly packagingCode: string;
  readonly unitId: UnitId;
  readonly unitCode: string;
  readonly unitSymbol: string;
  readonly unitDimension: UnitDimension;
  readonly baseUnitId: UnitId;
  readonly baseUnitCode: string;
  readonly baseUnitSymbol: string;
  readonly baseUnitDimension: UnitDimension;
  readonly baseQtyPerPackage: SerializedRational;
  readonly capturedAt: string;
}

export interface MovementPackagingTrace {
  readonly enteredPackagingId: string;
  readonly enteredQuantity: string;
  readonly enteredRoundingMode: RoundingMode;
  readonly snapshot: InventoryPackagingSnapshotRef;
}

/**
 * Explicit trusted product/base-unit binding bridging the P3.1 `ProductRecord`
 * gap (`ProductRecord` does not yet carry `baseUnitId`). Inventory operations
 * MUST fail closed if this trusted reference is absent or mismatched.
 */
export interface TrustedProductBaseUnitRef {
  readonly tenantId: TenantId;
  readonly productId: ProductId;
  readonly baseUnitId: UnitId;
  readonly source: 'balance_anchor' | 'packaging_anchor' | 'opening_declaration' | 'product_master';
}

/**
 * Traceable inventory transaction header. Draft and posted states are strictly
 * distinguished: `postingId` and `postedAt` are null in `draft` and required in
 * `posted`.
 */
export interface StockTransactionRecord {
  readonly id: InventoryTransactionId;
  readonly tenantId: TenantId;
  readonly transactionType: InventoryTransactionType;
  readonly status: InventoryTransactionStatus;
  readonly referenceType: InventoryReferenceType;
  readonly referenceId: string | null;
  readonly reason: string | null;
  readonly actorId: ActorId;
  readonly idempotencyKey: string;
  readonly correlationId: string;
  readonly postingId: InventoryPostingId | null;
  readonly occurredAt: string;
  readonly postedAt: string | null;
  readonly reversesTransactionId: InventoryTransactionId | null;
  readonly reversedByTransactionId: InventoryTransactionId | null;
  readonly movementIds: readonly StockMovementId[];
}

/**
 * Immutable stock movement record using strictly POSITIVE magnitude (`quantity`
 * scaled by QUANTITY_SCALE = 1000) paired with explicit `direction` (`in`/`out`).
 */
export interface StockMovementRecord {
  readonly id: StockMovementId;
  readonly tenantId: TenantId;
  readonly transactionId: InventoryTransactionId;
  /** Monotonic BigInt ledger sequence string per (tenantId, productId); null in draft. */
  readonly sequence: string | null;
  readonly productId: ProductId;
  readonly baseUnitId: UnitId;
  readonly movementType: StockMovementType;
  readonly direction: StockMovementDirection;
  /** Strictly positive scaled integer string (QUANTITY_SCALE = 1000). */
  readonly quantity: string;
  readonly bucket: StockBucket;
  readonly balanceBefore: string | null;
  readonly balanceAfter: string | null;
  readonly packagingTrace: MovementPackagingTrace | null;
  readonly reversesMovementId: StockMovementId | null;
  readonly reason: string | null;
  readonly referenceType: InventoryReferenceType;
  readonly referenceId: string | null;
  readonly actorId: ActorId;
  readonly occurredAt: string;
  readonly correlationId: string;
  readonly idempotencyKey: string;
  /**
   * Optional explicit warehouse attribution (P3.6.4).
   * When omitted (`undefined`), the movement is treated as `legacy_unassigned`
   * — never assigned to a default warehouse.
   */
  readonly warehouseAttribution?: MovementWarehouseAttribution;
}

/**
 * Explicit discriminated warehouse attribution on a stock movement (P3.6.4).
 * Distinguishes legacy/unassigned entries from future warehouse-attributed
 * entries without inventing a default warehouse or ambiguous encoding.
 *
 * NOTE: Structural attribution proves neither warehouse existence nor RBAC
 * authorization. Warehouse-attributed stock posting remains disabled in P3.6.4.
 */
export type MovementWarehouseAttribution =
  | { readonly mode: 'legacy_unassigned'; readonly warehouseRef: null }
  | { readonly mode: 'attributed'; readonly warehouseRef: WarehouseAttributionRef };

/**
 * Authoritative stock balance snapshot for a single (tenantId, productId).
 * Invariant: `onHandQty === availableQty + unavailableQty` at all times.
 * Never mutate `onHandQty` independently of `availableQty` / `unavailableQty`.
 */
export interface StockBalanceRecord {
  readonly tenantId: TenantId;
  readonly productId: ProductId;
  readonly baseUnitId: UnitId;
  /** Scaled integer string (QUANTITY_SCALE = 1000). */
  readonly availableQty: string;
  /** Scaled integer string (QUANTITY_SCALE = 1000). */
  readonly unavailableQty: string;
  /** Derived exact sum: availableQty + unavailableQty. */
  readonly onHandQty: string;
  readonly openingStockPosted: boolean;
  readonly openingStockTransactionId: InventoryTransactionId | null;
  readonly lastLedgerSequence: string | null;
  readonly lastTransactionId: InventoryTransactionId | null;
  readonly version: number;
  readonly updatedAt: string;
  readonly updatedBy: ActorId;
}

/** Scope identity enforcing at most one opening stock posting per (tenantId, productId). */
export interface OpeningStockScopeIdentity {
  readonly tenantId: TenantId;
  readonly productId: ProductId;
  readonly baseUnitId: UnitId;
}

/**
 * Tenant-scoped idempotency record contract compatible with `server/db/types.ts`.
 * Durable duplicate prevention requires PostgreSQL UNIQUE constraint on
 * (tenant_id, operation, idempotency_key) inside the mutating ACID transaction.
 */
export interface InventoryIdempotencyEntry {
  readonly tenantId: TenantId;
  readonly operation: string;
  readonly idempotencyKey: string;
  readonly requestHash: string;
}

export interface ReversalValidationRequest {
  readonly targetTenantId: TenantId;
  readonly originalTransaction: StockTransactionRecord | null;
  readonly originalMovement: StockMovementRecord | null;
  readonly existingReversalTransactionId: InventoryTransactionId | null;
  readonly reversalTransactionId: string;
  readonly reversalMovementId: string;
  readonly reversalQuantity: string;
  readonly reversalDirection: StockMovementDirection;
  readonly reversalBucket: StockBucket;
  readonly productId: string;
  readonly baseUnitId: string;
  readonly reason: string | null;
  /** Optional explicit warehouse attribution expected on the reversal movement (P3.6.4). */
  readonly warehouseAttribution?: MovementWarehouseAttribution;
}

export interface BalanceReconciliationResult {
  readonly ok: boolean;
  readonly availableQty: string;
  readonly unavailableQty: string;
  readonly onHandQty: string;
  readonly movementCount: number;
  readonly discrepancies: readonly string[];
}

// ---------------------------------------------------------------------------
// Internal constants & helpers (no duplicated regex/quantity engines)
// ---------------------------------------------------------------------------

const STRICT_INT_PATTERN = /^-?\d+$/;
const STRICT_NON_NEG_INT_PATTERN = /^\d+$/;
const ISO_DATETIME_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;
const CONTROL_CHAR_PATTERN = /[\u0000-\u001F\u007F]/;

const VALID_TX_TYPES = new Set<string>(Object.values(InventoryTransactionType));
const VALID_TX_STATUSES = new Set<string>(Object.values(InventoryTransactionStatus));
const VALID_MOVEMENT_TYPES = new Set<string>(Object.values(StockMovementType));
const VALID_DIRECTIONS = new Set<string>(Object.values(StockMovementDirection));
const VALID_BUCKETS = new Set<string>(Object.values(StockBucket));
const VALID_REF_TYPES = new Set<string>(Object.values(InventoryReferenceType));
const VALID_ROUNDING_MODES = new Set<string>(Object.values(RoundingMode));

interface MovementSemanticRule {
  readonly allowedTxTypes: readonly InventoryTransactionType[];
  readonly allowedDirections: readonly StockMovementDirection[];
  readonly allowedBuckets: readonly StockBucket[];
}

/**
 * Authoritative matrix forbidding conflicting (transactionType, movementType,
 * direction, bucket) combinations.
 */
const MOVEMENT_SEMANTIC_RULES: Readonly<Record<StockMovementType, MovementSemanticRule>> = {
  [StockMovementType.OpeningStock]: {
    allowedTxTypes: [InventoryTransactionType.OpeningStock],
    allowedDirections: [StockMovementDirection.In],
    allowedBuckets: [StockBucket.Available, StockBucket.Unavailable],
  },
  [StockMovementType.Receipt]: {
    allowedTxTypes: [InventoryTransactionType.Receipt],
    allowedDirections: [StockMovementDirection.In],
    allowedBuckets: [StockBucket.Available, StockBucket.Unavailable],
  },
  [StockMovementType.Issue]: {
    allowedTxTypes: [InventoryTransactionType.Issue],
    allowedDirections: [StockMovementDirection.Out],
    // Issues draw strictly from available stock (never unavailable/quarantined stock).
    allowedBuckets: [StockBucket.Available],
  },
  [StockMovementType.AdjustmentIn]: {
    allowedTxTypes: [InventoryTransactionType.Adjustment],
    allowedDirections: [StockMovementDirection.In],
    allowedBuckets: [StockBucket.Available, StockBucket.Unavailable],
  },
  [StockMovementType.AdjustmentOut]: {
    allowedTxTypes: [InventoryTransactionType.Adjustment],
    allowedDirections: [StockMovementDirection.Out],
    allowedBuckets: [StockBucket.Available, StockBucket.Unavailable],
  },
  [StockMovementType.AvailabilityOut]: {
    allowedTxTypes: [InventoryTransactionType.AvailabilityTransfer],
    allowedDirections: [StockMovementDirection.Out],
    allowedBuckets: [StockBucket.Available, StockBucket.Unavailable],
  },
  [StockMovementType.AvailabilityIn]: {
    allowedTxTypes: [InventoryTransactionType.AvailabilityTransfer],
    allowedDirections: [StockMovementDirection.In],
    allowedBuckets: [StockBucket.Available, StockBucket.Unavailable],
  },
  [StockMovementType.Reversal]: {
    allowedTxTypes: [InventoryTransactionType.Reversal],
    allowedDirections: [StockMovementDirection.In, StockMovementDirection.Out],
    allowedBuckets: [StockBucket.Available, StockBucket.Unavailable],
  },
};

const REASON_REQUIRED_TX_TYPES = new Set<InventoryTransactionType>([
  InventoryTransactionType.OpeningStock,
  InventoryTransactionType.Adjustment,
  InventoryTransactionType.AvailabilityTransfer,
  InventoryTransactionType.Reversal,
]);

function fail(
  code: InventoryErrorCode,
  message: string,
  details?: Readonly<Record<string, string | number | boolean | null>>,
): InventoryValidationFailure {
  return { valid: false, code, message, ...(details ? { details } : {}) };
}

function validateIdStrict(raw: unknown, fieldName: string): InventoryValidationResult<string> {
  try {
    if (typeof raw !== 'string') {
      return fail(InventoryErrorCode.ValidationError, `${fieldName} must be a non-empty string.`);
    }
    if (raw !== raw.trim()) {
      return fail(
        InventoryErrorCode.ValidationError,
        `${fieldName} cannot have leading or trailing whitespace.`,
      );
    }
    return { valid: true, value: validateIdentifier(raw, fieldName) };
  } catch {
    return fail(InventoryErrorCode.ValidationError, `Invalid ${fieldName} identifier format.`);
  }
}

function validateIsoTimestamp(raw: unknown, fieldName: string): InventoryValidationResult<string> {
  if (typeof raw !== 'string' || !ISO_DATETIME_PATTERN.test(raw)) {
    return fail(
      InventoryErrorCode.ValidationError,
      `${fieldName} must be a valid ISO-8601 timestamp string.`,
    );
  }
  return { valid: true, value: raw };
}

function validateOptionalReason(
  raw: unknown,
  required: boolean,
  fieldName = 'reason',
): InventoryValidationResult<string | null> {
  if (raw === undefined || raw === null) {
    if (required) {
      return fail(InventoryErrorCode.ValidationError, `${fieldName} is required.`);
    }
    return { valid: true, value: null };
  }
  if (typeof raw !== 'string') {
    return fail(InventoryErrorCode.ValidationError, `${fieldName} must be a string or null.`);
  }
  if (CONTROL_CHAR_PATTERN.test(raw)) {
    return fail(
      InventoryErrorCode.ValidationError,
      `${fieldName} cannot contain control characters.`,
    );
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    if (required) {
      return fail(InventoryErrorCode.ValidationError, `${fieldName} cannot be empty.`);
    }
    return { valid: true, value: null };
  }
  if (trimmed.length > 500) {
    return fail(
      InventoryErrorCode.ValidationError,
      `${fieldName} exceeds maximum length of 500 characters.`,
    );
  }
  return { valid: true, value: trimmed };
}

// ---------------------------------------------------------------------------
// Exact BigInt Quantity Helpers (reusing src/shared/quantity.ts)
// ---------------------------------------------------------------------------

/**
 * Strictly parse a scaled integer quantity string (QUANTITY_SCALE = 1000) into
 * BigInt `ScaledQuantity`, rejecting floats, whitespace, malformed strings, and
 * signed-BIGINT overflow.
 */
export function parseInventoryScaledQuantity(
  raw: unknown,
  options: { readonly allowNegative?: boolean; readonly fieldName?: string } = {},
): InventoryValidationResult<ScaledQuantity> {
  const fieldName = options.fieldName ?? 'quantity';
  if (typeof raw !== 'string') {
    return fail(
      InventoryErrorCode.ValidationError,
      `${fieldName} must be a base-10 integer string scaled by 1000 (numbers/floats are rejected).`,
    );
  }
  if (!STRICT_INT_PATTERN.test(raw)) {
    return fail(
      InventoryErrorCode.ValidationError,
      `${fieldName} must be a strict base-10 integer string with no decimals, spaces, or signs beyond optional leading "-".`,
    );
  }
  let parsed: ScaledQuantity;
  try {
    parsed = scaledQuantityFromInteger(raw);
  } catch {
    return fail(InventoryErrorCode.ValidationError, `${fieldName} could not be parsed as ScaledQuantity.`);
  }
  if (parsed < 0n && !options.allowNegative) {
    return fail(InventoryErrorCode.NegativeStockForbidden, `${fieldName} cannot be negative.`);
  }
  if (parsed > MAX_INVENTORY_SCALED_QUANTITY || parsed < -MAX_INVENTORY_SCALED_QUANTITY) {
    return fail(
      InventoryErrorCode.QuantityOverflow,
      `${fieldName} exceeds supported 64-bit scaled quantity range.`,
    );
  }
  return { valid: true, value: parsed };
}

/**
 * Strictly parse a decimal quantity string (max 3 decimal places) using
 * existing `parseScaledQuantity`, rejecting numbers/floats and overflow.
 */
export function parseInventoryDecimalQuantity(
  raw: unknown,
  fieldName = 'quantity',
): InventoryValidationResult<ScaledQuantity> {
  if (typeof raw !== 'string') {
    return fail(
      InventoryErrorCode.ValidationError,
      `${fieldName} must be a decimal string (max 3 decimal places).`,
    );
  }
  if (raw !== raw.trim() || raw.length === 0) {
    return fail(
      InventoryErrorCode.ValidationError,
      `${fieldName} must be a non-empty decimal string without surrounding whitespace.`,
    );
  }
  let parsed: ScaledQuantity;
  try {
    parsed = parseScaledQuantity(raw);
  } catch {
    return fail(
      InventoryErrorCode.ValidationError,
      `${fieldName} must be a valid decimal string with at most 3 decimal places.`,
    );
  }
  if (parsed > MAX_INVENTORY_SCALED_QUANTITY || parsed < -MAX_INVENTORY_SCALED_QUANTITY) {
    return fail(
      InventoryErrorCode.QuantityOverflow,
      `${fieldName} exceeds supported 64-bit scaled quantity range.`,
    );
  }
  return { valid: true, value: parsed };
}

/** Require a strictly positive (> 0n) movement magnitude within BIGINT range. */
export function validatePositiveMovementQuantity(
  raw: unknown,
  fieldName = 'quantity',
): InventoryValidationResult<ScaledQuantity> {
  const parsed = parseInventoryScaledQuantity(raw, { allowNegative: true, fieldName });
  if (!parsed.valid) {
    return parsed;
  }
  if (parsed.value <= 0n) {
    return fail(
      InventoryErrorCode.ValidationError,
      `${fieldName} must be strictly greater than zero.`,
    );
  }
  return parsed;
}

/** Exact derived total: onHandQty = availableQty + unavailableQty. */
export function computeOnHandQuantity(
  availableQty: ScaledQuantity,
  unavailableQty: ScaledQuantity,
): InventoryValidationResult<ScaledQuantity> {
  const total = addQuantity(availableQty, unavailableQty);
  if (total > MAX_INVENTORY_SCALED_QUANTITY || total < -MAX_INVENTORY_SCALED_QUANTITY) {
    return fail(
      InventoryErrorCode.QuantityOverflow,
      'Computed onHandQty exceeds supported 64-bit scaled quantity range.',
    );
  }
  return { valid: true, value: total };
}

/** Apply a positive magnitude + explicit direction to a bucket balance deterministically. */
export function applyMovementToBalance(params: {
  readonly availableQty: ScaledQuantity;
  readonly unavailableQty: ScaledQuantity;
  readonly bucket: StockBucket;
  readonly direction: StockMovementDirection;
  readonly quantity: ScaledQuantity;
  readonly negativeStockPolicy?: NegativeStockPolicy;
}): InventoryValidationResult<{
  readonly bucketBefore: ScaledQuantity;
  readonly bucketAfter: ScaledQuantity;
  readonly availableAfter: ScaledQuantity;
  readonly unavailableAfter: ScaledQuantity;
  readonly onHandAfter: ScaledQuantity;
}> {
  if (params.quantity <= 0n) {
    return fail(InventoryErrorCode.ValidationError, 'Movement quantity magnitude must be positive.');
  }
  const policy = params.negativeStockPolicy ?? DEFAULT_NEGATIVE_STOCK_POLICY;
  const bucketBefore =
    params.bucket === StockBucket.Available ? params.availableQty : params.unavailableQty;

  const bucketAfter =
    params.direction === StockMovementDirection.In
      ? addQuantity(bucketBefore, params.quantity)
      : subtractQuantity(bucketBefore, params.quantity);

  if (bucketAfter > MAX_INVENTORY_SCALED_QUANTITY || bucketAfter < -MAX_INVENTORY_SCALED_QUANTITY) {
    return fail(
      InventoryErrorCode.QuantityOverflow,
      'Resulting stock balance exceeds supported 64-bit scaled quantity range.',
    );
  }

  if (bucketAfter < 0n && policy === NegativeStockPolicy.Deny) {
    return fail(
      InventoryErrorCode.InsufficientStock,
      `Insufficient ${params.bucket} stock: movement would result in a negative balance.`,
      {
        bucket: params.bucket,
        available: serializeScaledQuantity(params.availableQty),
        unavailable: serializeScaledQuantity(params.unavailableQty),
        requested: serializeScaledQuantity(params.quantity),
      },
    );
  }

  const availableAfter =
    params.bucket === StockBucket.Available ? bucketAfter : params.availableQty;
  const unavailableAfter =
    params.bucket === StockBucket.Unavailable ? bucketAfter : params.unavailableQty;

  const onHandRes = computeOnHandQuantity(availableAfter, unavailableAfter);
  if (!onHandRes.valid) {
    return onHandRes;
  }

  return {
    valid: true,
    value: {
      bucketBefore,
      bucketAfter,
      availableAfter,
      unavailableAfter,
      onHandAfter: onHandRes.value,
    },
  };
}

/** Format a scaled integer string into canonical fixed-3-decimal representation. */
export function formatInventoryQuantityDecimal(scaledIntString: string): string {
  const parsed = parseInventoryScaledQuantity(scaledIntString, { allowNegative: true });
  if (!parsed.valid) {
    throw new InventoryError(parsed.code, parsed.message, parsed.details);
  }
  return scaledQuantityToString(parsed.value);
}

// ---------------------------------------------------------------------------
// Semantics, Ownership & Product/Base-Unit Boundary Validators
// ---------------------------------------------------------------------------

/** Validate (transactionType, movementType, direction, bucket) compatibility. */
export function validateMovementSemantics(
  transactionType: InventoryTransactionType,
  movementType: StockMovementType,
  direction: StockMovementDirection,
  bucket: StockBucket,
): InventoryValidationResult {
  if (!VALID_TX_TYPES.has(transactionType)) {
    return fail(InventoryErrorCode.InvalidMovementSemantics, 'Invalid transactionType.');
  }
  if (!VALID_MOVEMENT_TYPES.has(movementType)) {
    return fail(InventoryErrorCode.InvalidMovementSemantics, 'Invalid movementType.');
  }
  if (!VALID_DIRECTIONS.has(direction)) {
    return fail(InventoryErrorCode.InvalidMovementSemantics, 'Invalid movement direction.');
  }
  if (!VALID_BUCKETS.has(bucket)) {
    return fail(InventoryErrorCode.InvalidMovementSemantics, 'Invalid stock bucket.');
  }

  const rule = MOVEMENT_SEMANTIC_RULES[movementType];
  if (!rule.allowedTxTypes.includes(transactionType)) {
    return fail(
      InventoryErrorCode.InvalidMovementSemantics,
      `Movement type "${movementType}" is not permitted inside transaction type "${transactionType}".`,
      { transactionType, movementType },
    );
  }
  if (!rule.allowedDirections.includes(direction)) {
    return fail(
      InventoryErrorCode.InvalidMovementSemantics,
      `Direction "${direction}" conflicts with movement type "${movementType}".`,
      { movementType, direction },
    );
  }
  if (!rule.allowedBuckets.includes(bucket)) {
    return fail(
      InventoryErrorCode.InvalidMovementSemantics,
      `Bucket "${bucket}" is not permitted for movement type "${movementType}".`,
      { movementType, bucket },
    );
  }

  return { valid: true, value: true };
}

/**
 * Fail-closed boundary validating trusted product -> baseUnitId ownership.
 * Bridges the verified P3.1 `ProductRecord` gap without mutating `ProductRecord`
 * or silently fabricating a default unit.
 */
export function validateTrustedProductBaseUnit(params: {
  readonly targetTenantId: TenantId;
  readonly productId: string;
  readonly requestedBaseUnitId: string;
  readonly trustedRef: TrustedProductBaseUnitRef | null;
}): InventoryValidationResult<UnitId> {
  if (!params.trustedRef) {
    return fail(
      InventoryErrorCode.BaseUnitUnresolved,
      'Trusted product baseUnitId could not be resolved; ProductRecord does not yet persist baseUnitId.',
    );
  }
  if (params.trustedRef.tenantId !== params.targetTenantId) {
    return fail(
      InventoryErrorCode.TenantMismatch,
      'Trusted product base-unit reference does not belong to the authorized tenant.',
    );
  }
  if (params.trustedRef.productId !== params.productId) {
    return fail(
      InventoryErrorCode.BaseUnitMismatch,
      'Trusted base-unit reference belongs to a different product.',
    );
  }
  if (params.trustedRef.baseUnitId !== params.requestedBaseUnitId) {
    return fail(
      InventoryErrorCode.BaseUnitMismatch,
      'Requested baseUnitId does not match the product base unit.',
      {
        expectedBaseUnitId: params.trustedRef.baseUnitId,
        receivedBaseUnitId: params.requestedBaseUnitId,
      },
    );
  }
  return { valid: true, value: params.trustedRef.baseUnitId };
}

/** Validate packaging conversion snapshot alignment with a movement's tenant/product/base unit. */
export function validatePackagingSnapshotForMovement(params: {
  readonly targetTenantId: TenantId;
  readonly productId: string;
  readonly baseUnitId: string;
  readonly trace: MovementPackagingTrace;
}): InventoryValidationResult {
  const { snapshot } = params.trace;
  if (snapshot.snapshotSchemaVersion !== 1) {
    return fail(InventoryErrorCode.ValidationError, 'Unsupported packaging snapshot schema version.');
  }
  if (snapshot.tenantId !== params.targetTenantId) {
    return fail(InventoryErrorCode.TenantMismatch, 'Packaging snapshot tenant mismatch.');
  }
  if (snapshot.productId !== params.productId) {
    return fail(InventoryErrorCode.ValidationError, 'Packaging snapshot product mismatch.');
  }
  if (snapshot.baseUnitId !== params.baseUnitId) {
    return fail(InventoryErrorCode.BaseUnitMismatch, 'Packaging snapshot baseUnitId mismatch.');
  }
  if (!VALID_ROUNDING_MODES.has(params.trace.enteredRoundingMode)) {
    return fail(InventoryErrorCode.ValidationError, 'Invalid packaging rounding mode.');
  }
  const enteredQty = validatePositiveMovementQuantity(params.trace.enteredQuantity, 'enteredQuantity');
  if (!enteredQty.valid) {
    return enteredQty;
  }
  return { valid: true, value: true };
}

// ---------------------------------------------------------------------------
// Transaction, Movement, Balance & Opening-Stock Validators
// ---------------------------------------------------------------------------

/** Validate a StockTransactionRecord keeping draft and posted invariants distinct. */
export function validateTransactionRecord(
  tx: StockTransactionRecord,
  targetTenantId: TenantId,
): InventoryValidationResult {
  const idCheck = validateIdStrict(tx.id, 'transaction.id');
  if (!idCheck.valid) return idCheck;
  const tenantCheck = validateIdStrict(tx.tenantId, 'transaction.tenantId');
  if (!tenantCheck.valid) return tenantCheck;
  if (tx.tenantId !== targetTenantId) {
    return fail(InventoryErrorCode.TenantMismatch, 'Transaction tenantId does not match authorized tenant.');
  }
  const actorCheck = validateIdStrict(tx.actorId, 'transaction.actorId');
  if (!actorCheck.valid) return actorCheck;
  const idemCheck = validateIdStrict(tx.idempotencyKey, 'transaction.idempotencyKey');
  if (!idemCheck.valid) return idemCheck;
  const corrCheck = validateIdStrict(tx.correlationId, 'transaction.correlationId');
  if (!corrCheck.valid) return corrCheck;
  const occurredCheck = validateIsoTimestamp(tx.occurredAt, 'transaction.occurredAt');
  if (!occurredCheck.valid) return occurredCheck;

  if (!VALID_TX_TYPES.has(tx.transactionType)) {
    return fail(InventoryErrorCode.ValidationError, 'Invalid transactionType.');
  }
  if (!VALID_TX_STATUSES.has(tx.status)) {
    return fail(InventoryErrorCode.InvalidTransactionState, 'Invalid transaction status.');
  }
  if (!VALID_REF_TYPES.has(tx.referenceType)) {
    return fail(InventoryErrorCode.ValidationError, 'Invalid referenceType.');
  }

  const reasonCheck = validateOptionalReason(
    tx.reason,
    REASON_REQUIRED_TX_TYPES.has(tx.transactionType),
    'transaction.reason',
  );
  if (!reasonCheck.valid) return reasonCheck;

  if (tx.status === InventoryTransactionStatus.Draft) {
    if (tx.postingId !== null || tx.postedAt !== null) {
      return fail(
        InventoryErrorCode.InvalidTransactionState,
        'Draft transactions cannot carry postingId or postedAt.',
      );
    }
    if (tx.reversedByTransactionId !== null) {
      return fail(
        InventoryErrorCode.InvalidTransactionState,
        'Draft transactions cannot be marked as reversed.',
      );
    }
  } else {
    if (tx.postingId === null || tx.postedAt === null) {
      return fail(
        InventoryErrorCode.InvalidTransactionState,
        'Posted transactions require both postingId and postedAt.',
      );
    }
    const postIdCheck = validateIdStrict(tx.postingId, 'transaction.postingId');
    if (!postIdCheck.valid) return postIdCheck;
    const postAtCheck = validateIsoTimestamp(tx.postedAt, 'transaction.postedAt');
    if (!postAtCheck.valid) return postAtCheck;
  }

  if (tx.transactionType === InventoryTransactionType.Reversal) {
    if (!tx.reversesTransactionId) {
      return fail(
        InventoryErrorCode.ReversalNotAllowed,
        'Reversal transaction must reference reversesTransactionId.',
      );
    }
    const revCheck = validateIdStrict(tx.reversesTransactionId, 'transaction.reversesTransactionId');
    if (!revCheck.valid) return revCheck;
    if (tx.reversesTransactionId === tx.id) {
      return fail(
        InventoryErrorCode.ReversalNotAllowed,
        'A transaction cannot reverse itself.',
      );
    }
  } else if (tx.reversesTransactionId !== null) {
    return fail(
      InventoryErrorCode.InvalidMovementSemantics,
      'Only reversal transactions may specify reversesTransactionId.',
    );
  }

  if (tx.movementIds.length === 0) {
    return fail(InventoryErrorCode.ValidationError, 'Transaction must contain at least one movement ID.');
  }
  const seenMovementIds = new Set<string>();
  for (const mId of tx.movementIds) {
    const check = validateIdStrict(mId, 'transaction.movementIds[]');
    if (!check.valid) return check;
    if (seenMovementIds.has(mId)) {
      return fail(InventoryErrorCode.InvariantViolation, 'Duplicate movement ID in transaction.');
    }
    seenMovementIds.add(mId);
  }

  return { valid: true, value: true };
}

/** Validate an individual StockMovementRecord against its parent transaction context. */
export function validateMovementRecord(
  movement: StockMovementRecord,
  parentTx: StockTransactionRecord,
  targetTenantId: TenantId,
): InventoryValidationResult {
  const idCheck = validateIdStrict(movement.id, 'movement.id');
  if (!idCheck.valid) return idCheck;
  const tenantCheck = validateIdStrict(movement.tenantId, 'movement.tenantId');
  if (!tenantCheck.valid) return tenantCheck;
  if (movement.tenantId !== targetTenantId || movement.tenantId !== parentTx.tenantId) {
    return fail(InventoryErrorCode.TenantMismatch, 'Movement tenantId mismatch.');
  }
  if (movement.transactionId !== parentTx.id) {
    return fail(
      InventoryErrorCode.InvariantViolation,
      'Movement transactionId does not match parent transaction.',
    );
  }
  const prodCheck = validateIdStrict(movement.productId, 'movement.productId');
  if (!prodCheck.valid) return prodCheck;
  const unitCheck = validateIdStrict(movement.baseUnitId, 'movement.baseUnitId');
  if (!unitCheck.valid) return unitCheck;

  const qtyCheck = validatePositiveMovementQuantity(movement.quantity, 'movement.quantity');
  if (!qtyCheck.valid) return qtyCheck;

  const semCheck = validateMovementSemantics(
    parentTx.transactionType,
    movement.movementType,
    movement.direction,
    movement.bucket,
  );
  if (!semCheck.valid) return semCheck;

  if (parentTx.status === InventoryTransactionStatus.Draft) {
    if (
      movement.sequence !== null ||
      movement.balanceBefore !== null ||
      movement.balanceAfter !== null
    ) {
      return fail(
        InventoryErrorCode.InvalidTransactionState,
        'Draft movements cannot carry posted sequence or balance snapshots.',
      );
    }
  } else {
    if (
      movement.sequence === null ||
      !STRICT_NON_NEG_INT_PATTERN.test(movement.sequence) ||
      BigInt(movement.sequence) <= 0n
    ) {
      return fail(
        InventoryErrorCode.InvariantViolation,
        'Posted movements require a strictly positive integer sequence string.',
      );
    }
    if (movement.balanceBefore === null || movement.balanceAfter === null) {
      return fail(
        InventoryErrorCode.InvariantViolation,
        'Posted movements require balanceBefore and balanceAfter.',
      );
    }
    const beforeCheck = parseInventoryScaledQuantity(movement.balanceBefore, {
      allowNegative: true,
      fieldName: 'movement.balanceBefore',
    });
    if (!beforeCheck.valid) return beforeCheck;
    const afterCheck = parseInventoryScaledQuantity(movement.balanceAfter, {
      allowNegative: true,
      fieldName: 'movement.balanceAfter',
    });
    if (!afterCheck.valid) return afterCheck;
    const expectedAfter =
      movement.direction === StockMovementDirection.In
        ? addQuantity(beforeCheck.value, qtyCheck.value)
        : subtractQuantity(beforeCheck.value, qtyCheck.value);
    if (expectedAfter !== afterCheck.value) {
      return fail(
        InventoryErrorCode.InvariantViolation,
        'Movement balanceAfter does not equal balanceBefore applied with direction and quantity.',
      );
    }
  }

  if (movement.movementType === StockMovementType.Reversal) {
    if (!movement.reversesMovementId) {
      return fail(
        InventoryErrorCode.ReversalNotAllowed,
        'Reversal movement must reference reversesMovementId.',
      );
    }
    if (movement.reversesMovementId === movement.id) {
      return fail(InventoryErrorCode.ReversalNotAllowed, 'A movement cannot reverse itself.');
    }
  } else if (movement.reversesMovementId !== null) {
    return fail(
      InventoryErrorCode.InvalidMovementSemantics,
      'Only reversal movements may reference reversesMovementId.',
    );
  }

  if (movement.packagingTrace !== null) {
    const pkgCheck = validatePackagingSnapshotForMovement({
      targetTenantId,
      productId: movement.productId,
      baseUnitId: movement.baseUnitId,
      trace: movement.packagingTrace,
    });
    if (!pkgCheck.valid) return pkgCheck;
  }

  if (movement.warehouseAttribution !== undefined) {
    const whCheck = validateMovementWarehouseAttribution(
      movement.warehouseAttribution,
      targetTenantId,
      'movement.warehouseAttribution',
    );
    if (!whCheck.valid) return whCheck;
  }

  return { valid: true, value: true };
}

/**
 * Validate explicit `MovementWarehouseAttribution` structurally (P3.6.4).
 * Proves structural consistency and tenant match ONLY — never warehouse
 * existence, database uniqueness, or actor warehouse authorization.
 */
export function validateMovementWarehouseAttribution(
  raw: unknown,
  targetTenantId: TenantId,
  fieldName = 'warehouseAttribution',
): InventoryValidationResult<MovementWarehouseAttribution> {
  if (
    raw === null ||
    typeof raw !== 'object' ||
    Array.isArray(raw) ||
    (Object.getPrototypeOf(raw) !== Object.prototype && Object.getPrototypeOf(raw) !== null)
  ) {
    return fail(
      InventoryErrorCode.ValidationError,
      `${fieldName} must be a plain object.`,
    );
  }
  const obj = raw as Record<string, unknown>;
  for (const key of Object.keys(obj)) {
    if (key !== 'mode' && key !== 'warehouseRef') {
      return fail(
        InventoryErrorCode.ValidationError,
        `Unexpected field "${key}" in ${fieldName}.`,
      );
    }
  }
  if (obj.mode === 'legacy_unassigned') {
    if (obj.warehouseRef !== null) {
      return fail(
        InventoryErrorCode.ValidationError,
        `${fieldName}.warehouseRef must be null when mode is "legacy_unassigned".`,
      );
    }
    return {
      valid: true,
      value: Object.freeze({ mode: 'legacy_unassigned', warehouseRef: null }),
    };
  }
  if (obj.mode === 'attributed') {
    const ref = obj.warehouseRef;
    if (
      ref === null ||
      typeof ref !== 'object' ||
      Array.isArray(ref) ||
      (Object.getPrototypeOf(ref) !== Object.prototype && Object.getPrototypeOf(ref) !== null)
    ) {
      return fail(
        InventoryErrorCode.ValidationError,
        `${fieldName}.warehouseRef must be a plain object when mode is "attributed".`,
      );
    }
    const refObj = ref as Record<string, unknown>;
    for (const key of Object.keys(refObj)) {
      if (key !== 'tenantId' && key !== 'warehouseId') {
        return fail(
          InventoryErrorCode.ValidationError,
          `Unexpected field "${key}" in ${fieldName}.warehouseRef.`,
        );
      }
    }
    const refTenant = validateIdStrict(refObj.tenantId, `${fieldName}.warehouseRef.tenantId`);
    if (!refTenant.valid) return refTenant;
    const refWh = validateIdStrict(refObj.warehouseId, `${fieldName}.warehouseRef.warehouseId`);
    if (!refWh.valid) return refWh;
    if (refTenant.value !== targetTenantId) {
      return fail(
        InventoryErrorCode.TenantMismatch,
        `${fieldName}.warehouseRef.tenantId does not match target tenantId.`,
      );
    }
    return {
      valid: true,
      value: Object.freeze({
        mode: 'attributed',
        warehouseRef: Object.freeze({
          tenantId: refTenant.value as TenantId,
          warehouseId: refWh.value as WarehouseAttributionRef['warehouseId'],
        }),
      }),
    };
  }
  return fail(
    InventoryErrorCode.ValidationError,
    `${fieldName}.mode must be "legacy_unassigned" or "attributed".`,
  );
}

/**
 * Resolve a movement's attribution without ever inventing a default warehouse.
 * Legacy movements omitting `warehouseAttribution` resolve explicitly to
 * `{ mode: 'legacy_unassigned', warehouseRef: null }`.
 */
export function resolveMovementWarehouseAttribution(
  movement: Pick<StockMovementRecord, 'warehouseAttribution'>,
): MovementWarehouseAttribution {
  if (movement.warehouseAttribution === undefined) {
    return Object.freeze({ mode: 'legacy_unassigned', warehouseRef: null });
  }
  return movement.warehouseAttribution;
}

/** Strict equality comparison between two movement warehouse attributions. */
export function areWarehouseAttributionsEqual(
  a: MovementWarehouseAttribution | undefined,
  b: MovementWarehouseAttribution | undefined,
): boolean {
  const normA = a ?? { mode: 'legacy_unassigned' as const, warehouseRef: null };
  const normB = b ?? { mode: 'legacy_unassigned' as const, warehouseRef: null };
  if (normA.mode !== normB.mode) return false;
  if (normA.mode === 'legacy_unassigned') return true;
  return (
    normB.mode === 'attributed' &&
    normA.warehouseRef.tenantId === normB.warehouseRef.tenantId &&
    normA.warehouseRef.warehouseId === normB.warehouseRef.warehouseId
  );
}

/** Validate a transaction together with its complete ordered movement legs. */
export function validateTransactionWithMovements(
  tx: StockTransactionRecord,
  movements: readonly StockMovementRecord[],
  targetTenantId: TenantId,
): InventoryValidationResult {
  const txCheck = validateTransactionRecord(tx, targetTenantId);
  if (!txCheck.valid) return txCheck;

  if (movements.length !== tx.movementIds.length) {
    return fail(
      InventoryErrorCode.InvariantViolation,
      'Movement count does not match transaction.movementIds.',
    );
  }

  const expectedIds = new Set<string>(tx.movementIds);
  for (const mv of movements) {
    if (!expectedIds.has(mv.id)) {
      return fail(
        InventoryErrorCode.InvariantViolation,
        'Movement ID is missing from parent transaction.movementIds.',
      );
    }
    const mvCheck = validateMovementRecord(mv, tx, targetTenantId);
    if (!mvCheck.valid) return mvCheck;
  }

  if (tx.transactionType === InventoryTransactionType.AvailabilityTransfer) {
    if (movements.length !== 2) {
      return fail(
        InventoryErrorCode.InvalidMovementSemantics,
        'Availability transfer must contain exactly 2 paired movements (out and in).',
      );
    }
    const [a, b] = movements;
    if (a.productId !== b.productId || a.baseUnitId !== b.baseUnitId) {
      return fail(
        InventoryErrorCode.BaseUnitMismatch,
        'Availability transfer legs must share the exact same productId and baseUnitId.',
      );
    }
    if (a.direction === b.direction) {
      return fail(
        InventoryErrorCode.InvalidMovementSemantics,
        'Availability transfer legs must have opposite directions (one out, one in).',
      );
    }
    if (a.bucket === b.bucket) {
      return fail(
        InventoryErrorCode.InvalidMovementSemantics,
        'Availability transfer legs must affect different stock buckets.',
      );
    }
    if (BigInt(a.quantity) !== BigInt(b.quantity)) {
      return fail(
        InventoryErrorCode.InvariantViolation,
        'Availability transfer legs must have identical quantity magnitude (net onHand change = 0).',
      );
    }
  } else if (
    tx.transactionType === InventoryTransactionType.OpeningStock ||
    tx.transactionType === InventoryTransactionType.Receipt ||
    tx.transactionType === InventoryTransactionType.Issue ||
    tx.transactionType === InventoryTransactionType.Adjustment
  ) {
    if (movements.length !== 1) {
      return fail(
        InventoryErrorCode.InvalidMovementSemantics,
        `Transaction type "${tx.transactionType}" must contain exactly 1 movement leg.`,
      );
    }
  }

  return { valid: true, value: true };
}

/** Validate StockBalanceRecord invariants including exact `onHandQty = availableQty + unavailableQty`. */
export function validateStockBalanceRecord(
  balance: StockBalanceRecord,
  targetTenantId: TenantId,
  negativeStockPolicy: NegativeStockPolicy = DEFAULT_NEGATIVE_STOCK_POLICY,
): InventoryValidationResult {
  const tenantCheck = validateIdStrict(balance.tenantId, 'balance.tenantId');
  if (!tenantCheck.valid) return tenantCheck;
  if (balance.tenantId !== targetTenantId) {
    return fail(InventoryErrorCode.TenantMismatch, 'Balance tenantId mismatch.');
  }
  const prodCheck = validateIdStrict(balance.productId, 'balance.productId');
  if (!prodCheck.valid) return prodCheck;
  const unitCheck = validateIdStrict(balance.baseUnitId, 'balance.baseUnitId');
  if (!unitCheck.valid) return unitCheck;

  const allowNegative = negativeStockPolicy === NegativeStockPolicy.AllowWithPermission;
  const avail = parseInventoryScaledQuantity(balance.availableQty, {
    allowNegative,
    fieldName: 'balance.availableQty',
  });
  if (!avail.valid) return avail;
  const unavail = parseInventoryScaledQuantity(balance.unavailableQty, {
    allowNegative,
    fieldName: 'balance.unavailableQty',
  });
  if (!unavail.valid) return unavail;
  const onHand = parseInventoryScaledQuantity(balance.onHandQty, {
    allowNegative,
    fieldName: 'balance.onHandQty',
  });
  if (!onHand.valid) return onHand;

  const expected = computeOnHandQuantity(avail.value, unavail.value);
  if (!expected.valid) return expected;
  if (onHand.value !== expected.value) {
    return fail(
      InventoryErrorCode.InvariantViolation,
      'Stock balance invariant violated: onHandQty must equal availableQty + unavailableQty.',
      {
        availableQty: balance.availableQty,
        unavailableQty: balance.unavailableQty,
        onHandQty: balance.onHandQty,
      },
    );
  }

  if (!Number.isInteger(balance.version) || balance.version < 1) {
    return fail(InventoryErrorCode.ValidationError, 'Balance version must be a positive integer.');
  }
  if (balance.openingStockPosted && balance.openingStockTransactionId === null) {
    return fail(
      InventoryErrorCode.InvariantViolation,
      'openingStockTransactionId is required when openingStockPosted is true.',
    );
  }
  if (!balance.openingStockPosted && balance.openingStockTransactionId !== null) {
    return fail(
      InventoryErrorCode.InvariantViolation,
      'openingStockTransactionId must be null when openingStockPosted is false.',
    );
  }

  return { valid: true, value: true };
}

/** Deterministic scope key for unique opening stock enforcement per (tenantId, productId). */
export function buildOpeningStockScopeKey(scope: OpeningStockScopeIdentity): string {
  return JSON.stringify(['opening_stock', scope.tenantId, scope.productId]);
}

/**
 * Validate opening-stock uniqueness and product eligibility boundary.
 * Does NOT execute opening stock or invent a migration cutover policy.
 */
export function validateOpeningStockEligibility(params: {
  readonly scope: OpeningStockScopeIdentity;
  readonly targetTenantId: TenantId;
  readonly existingOpeningScopeKeys: ReadonlySet<string>;
  readonly productHasPriorMovements: boolean;
  readonly productLifecycleStatus: ProductLifecycleStatus;
  readonly allowedStatuses: readonly ProductLifecycleStatus[];
}): InventoryValidationResult<string> {
  if (params.scope.tenantId !== params.targetTenantId) {
    return fail(InventoryErrorCode.TenantMismatch, 'Opening stock tenantId mismatch.');
  }
  const prodCheck = validateIdStrict(params.scope.productId, 'opening.productId');
  if (!prodCheck.valid) return prodCheck;
  const unitCheck = validateIdStrict(params.scope.baseUnitId, 'opening.baseUnitId');
  if (!unitCheck.valid) return unitCheck;

  if (!params.allowedStatuses.includes(params.productLifecycleStatus)) {
    return fail(
      InventoryErrorCode.ProductNotEligible,
      `Opening stock is not allowed for product lifecycle status "${params.productLifecycleStatus}".`,
    );
  }

  const key = buildOpeningStockScopeKey(params.scope);
  if (params.existingOpeningScopeKeys.has(key) || params.productHasPriorMovements) {
    return fail(
      InventoryErrorCode.OpeningStockAlreadyPosted,
      'Opening stock has already been posted or prior inventory movements exist for this product.',
    );
  }
  return { valid: true, value: key };
}

/**
 * Validate a non-destructive reversal request.
 *
 * UNRESOLVED BUSINESS DECISION (from P3.3.1):
 * Partial reversals were NOT explicitly authorized in P3.3.1. This validator
 * therefore fails closed by enforcing FULL exact reversals only:
 * - `reversalQuantity > originalQuantity` -> REVERSAL_QUANTITY_EXCEEDED
 * - `reversalQuantity < originalQuantity` -> PARTIAL_REVERSAL_NOT_ALLOWED
 */
export function validateReversalRequest(
  req: ReversalValidationRequest,
): InventoryValidationResult {
  if (!req.originalTransaction || !req.originalMovement) {
    return fail(
      InventoryErrorCode.NotFound,
      'Original posted transaction and movement are required for reversal.',
    );
  }
  if (
    req.originalTransaction.tenantId !== req.targetTenantId ||
    req.originalMovement.tenantId !== req.targetTenantId
  ) {
    return fail(InventoryErrorCode.TenantMismatch, 'Reversal tenant mismatch.');
  }
  if (req.originalTransaction.status !== InventoryTransactionStatus.Posted) {
    return fail(
      InventoryErrorCode.ReversalNotAllowed,
      'Only posted transactions can be reversed.',
    );
  }
  if (req.originalTransaction.transactionType === InventoryTransactionType.Reversal) {
    return fail(
      InventoryErrorCode.ReversalNotAllowed,
      'A reversal transaction cannot itself be reversed.',
    );
  }
  if (
    req.originalTransaction.reversedByTransactionId !== null ||
    req.existingReversalTransactionId !== null
  ) {
    return fail(
      InventoryErrorCode.AlreadyReversed,
      'Original transaction has already been reversed.',
    );
  }
  if (req.originalMovement.transactionId !== req.originalTransaction.id) {
    return fail(
      InventoryErrorCode.InvariantViolation,
      'Original movement does not belong to the specified original transaction.',
    );
  }
  if (req.reversalTransactionId === req.originalTransaction.id) {
    return fail(InventoryErrorCode.ReversalNotAllowed, 'Reversal transaction ID must be distinct.');
  }
  if (req.reversalMovementId === req.originalMovement.id) {
    return fail(InventoryErrorCode.ReversalNotAllowed, 'Reversal movement ID must be distinct.');
  }
  const reasonCheck = validateOptionalReason(req.reason, true, 'reversal.reason');
  if (!reasonCheck.valid) return reasonCheck;

  if (req.productId !== req.originalMovement.productId) {
    return fail(InventoryErrorCode.ValidationError, 'Reversal productId does not match original.');
  }
  if (req.baseUnitId !== req.originalMovement.baseUnitId) {
    return fail(InventoryErrorCode.BaseUnitMismatch, 'Reversal baseUnitId does not match original.');
  }
  if (req.reversalBucket !== req.originalMovement.bucket) {
    return fail(
      InventoryErrorCode.InvalidMovementSemantics,
      'Reversal bucket must match the original movement bucket.',
    );
  }
  const expectedDirection =
    req.originalMovement.direction === StockMovementDirection.In
      ? StockMovementDirection.Out
      : StockMovementDirection.In;
  if (req.reversalDirection !== expectedDirection) {
    return fail(
      InventoryErrorCode.InvalidMovementSemantics,
      `Reversal direction must be "${expectedDirection}" to mirror original movement.`,
    );
  }

  const origQty = validatePositiveMovementQuantity(req.originalMovement.quantity, 'original.quantity');
  if (!origQty.valid) return origQty;
  const revQty = validatePositiveMovementQuantity(req.reversalQuantity, 'reversalQuantity');
  if (!revQty.valid) return revQty;

  if (revQty.value > origQty.value) {
    return fail(
      InventoryErrorCode.ReversalQuantityExceeded,
      'Reversal quantity cannot exceed the original movement quantity.',
    );
  }
  if (revQty.value < origQty.value) {
    return fail(
      InventoryErrorCode.PartialReversalNotAllowed,
      'Partial reversals are not enabled; reversal quantity must match the original movement exactly.',
    );
  }

  if (req.warehouseAttribution !== undefined) {
    const whCheck = validateMovementWarehouseAttribution(
      req.warehouseAttribution,
      req.targetTenantId,
      'reversal.warehouseAttribution',
    );
    if (!whCheck.valid) return whCheck;
  }
  if (req.originalMovement.warehouseAttribution !== undefined) {
    const origWhCheck = validateMovementWarehouseAttribution(
      req.originalMovement.warehouseAttribution,
      req.targetTenantId,
      'originalMovement.warehouseAttribution',
    );
    if (!origWhCheck.valid) return origWhCheck;
  }
  if (
    !areWarehouseAttributionsEqual(
      req.originalMovement.warehouseAttribution,
      req.warehouseAttribution,
    )
  ) {
    return fail(
      InventoryErrorCode.WarehouseMismatch,
      'Reversal warehouse attribution must match the original movement exactly; reversals cannot add, drop, or reassign warehouses.',
    );
  }

  return { valid: true, value: true };
}

// ---------------------------------------------------------------------------
// Idempotency Identity & Replay/Conflict Semantics (Contract Only)
// ---------------------------------------------------------------------------

/** Unambiguous JSON-tuple idempotency key preventing delimiter collisions. */
export function buildInventoryIdempotencyKey(
  tenantId: TenantId,
  operation: string,
  idempotencyKey: string,
): string {
  return JSON.stringify([tenantId, operation, idempotencyKey]);
}

/**
 * Pure classification distinguishing new requests, idempotent replays, and
 * conflicting key reuse. Durable prevention across retries/processes requires
 * database UNIQUE constraints inside an ACID transaction.
 */
export function evaluateInventoryIdempotency(
  existing: InventoryIdempotencyEntry | undefined,
  incoming: InventoryIdempotencyEntry,
): 'new' | 'replay' | 'conflict' {
  if (!existing) {
    return 'new';
  }
  if (
    existing.tenantId === incoming.tenantId &&
    existing.operation === incoming.operation &&
    existing.idempotencyKey === incoming.idempotencyKey &&
    existing.requestHash === incoming.requestHash
  ) {
    return 'replay';
  }
  return 'conflict';
}

// ---------------------------------------------------------------------------
// Deterministic Ledger-to-Balance Reconciliation Helper (Pure Read)
// ---------------------------------------------------------------------------

/**
 * Rebuild and verify a product's stock balance deterministically from an
 * ordered sequence of posted movements. Does not mutate any state.
 */
export function reconcileBalanceFromMovements(
  movements: readonly StockMovementRecord[],
  expectedBalance?: StockBalanceRecord,
  negativeStockPolicy: NegativeStockPolicy = DEFAULT_NEGATIVE_STOCK_POLICY,
): BalanceReconciliationResult {
  const discrepancies: string[] = [];
  let available = asScaledQuantity(0n);
  let unavailable = asScaledQuantity(0n);

  const ordered = [...movements].sort((a, b) => {
    const sa = a.sequence ? BigInt(a.sequence) : 0n;
    const sb = b.sequence ? BigInt(b.sequence) : 0n;
    return sa < sb ? -1 : sa > sb ? 1 : 0;
  });

  for (const mv of ordered) {
    const qty = validatePositiveMovementQuantity(mv.quantity, `movement(${mv.id}).quantity`);
    if (!qty.valid) {
      discrepancies.push(qty.message);
      continue;
    }
    const applied = applyMovementToBalance({
      availableQty: available,
      unavailableQty: unavailable,
      bucket: mv.bucket,
      direction: mv.direction,
      quantity: qty.value,
      negativeStockPolicy,
    });
    if (!applied.valid) {
      discrepancies.push(`movement(${mv.id}): ${applied.message}`);
      continue;
    }
    available = applied.value.availableAfter;
    unavailable = applied.value.unavailableAfter;
  }

  const onHandRes = computeOnHandQuantity(available, unavailable);
  const onHand = onHandRes.valid ? onHandRes.value : asScaledQuantity(0n);
  if (!onHandRes.valid) {
    discrepancies.push(onHandRes.message);
  }

  const availStr = serializeScaledQuantity(available);
  const unavailStr = serializeScaledQuantity(unavailable);
  const onHandStr = serializeScaledQuantity(onHand);

  if (expectedBalance) {
    if (expectedBalance.availableQty !== availStr) {
      discrepancies.push(
        `availableQty mismatch: balance=${expectedBalance.availableQty}, ledger=${availStr}`,
      );
    }
    if (expectedBalance.unavailableQty !== unavailStr) {
      discrepancies.push(
        `unavailableQty mismatch: balance=${expectedBalance.unavailableQty}, ledger=${unavailStr}`,
      );
    }
    if (expectedBalance.onHandQty !== onHandStr) {
      discrepancies.push(
        `onHandQty mismatch: balance=${expectedBalance.onHandQty}, ledger=${onHandStr}`,
      );
    }
  }

  return {
    ok: discrepancies.length === 0,
    availableQty: availStr,
    unavailableQty: unavailStr,
    onHandQty: onHandStr,
    movementCount: ordered.length,
    discrepancies,
  };
}
