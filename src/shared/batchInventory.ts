/**
 * Shared Batch Identity contracts and deterministic validation engine for
 * DISTROVA Phase 2 (P3.4.2).
 *
 * DB-agnostic and isomorphic (safe for browser and Node.js).
 * Reuses existing `validateIdentifier`, `validatePositiveMovementQuantity`,
 * `ProductId`, `UnitId`, `SupplierId`, `TenantId`, `ActorId`, `DomainId`, and
 * `StockMovementRecord` without modifying P3.1–P3.3 contracts or ledger logic.
 *
 * STRICT SCOPE BOUNDARIES (P3.4.2):
 * - Contracts and pure deterministic validators ONLY.
 * - NO batch ledger posting or movement engine modifications.
 * - NO batch balance projections or FEFO allocation engine.
 * - NO AvailabilityTransfer posting, quarantine/release workflows, or expiry
 *   automation.
 * - NO PostgreSQL migrations or claims of durable DB-level uniqueness.
 * - NO hardcoded business timezone fallback: callers MUST supply an explicit
 *   valid IANA timezone or pre-resolved `YYYY-MM-DD` business date.
 */

import {
  validateIdentifier,
  type ProductId,
  type SupplierId,
} from './catalogue.ts';
import type { UnitId } from './catalogueTaxonomy.ts';
import { DomainId } from './constants.ts';
import {
  validatePositiveMovementQuantity,
  type InventoryTransactionId,
  type StockMovementId,
  type StockMovementRecord,
} from './inventory.ts';
import type { ActorId, PermissionCode, TenantId } from './security.ts';

declare const batchIdBrand: unique symbol;

/** Branded opaque identifier for a tenant- and product-scoped batch/lot record. */
export type BatchId = string & { readonly [batchIdBrand]: true };

export function asBatchId(value: string): BatchId {
  return value as BatchId;
}

/**
 * Provisional RBAC permission codes pending P2.4 reconciliation.
 * AI actors remain strictly denied on ALL mutating permissions via
 * `evaluateGovernanceGuard`.
 */
export const BATCH_PERMISSIONS = {
  READ: `${DomainId.CoreDistribution}:batch:read` as PermissionCode,
  CREATE: `${DomainId.CoreDistribution}:batch:create` as PermissionCode,
  UPDATE_METADATA: `${DomainId.CoreDistribution}:batch:update_metadata` as PermissionCode,
  QUARANTINE: `${DomainId.CoreDistribution}:batch:quarantine` as PermissionCode,
  RELEASE_QUARANTINE: `${DomainId.CoreDistribution}:batch:release_quarantine` as PermissionCode,
  BLOCK: `${DomainId.CoreDistribution}:batch:block` as PermissionCode,
  ARCHIVE: `${DomainId.CoreDistribution}:batch:archive` as PermissionCode,
} as const;

export const BATCH_EVENT_TYPES = {
  BATCH_CREATED: 'core.distribution.batch.created',
  BATCH_METADATA_UPDATED: 'core.distribution.batch.metadata_updated',
  BATCH_STATUS_CHANGED: 'core.distribution.batch.status_changed',
  BATCH_ARCHIVED: 'core.distribution.batch.archived',
} as const;

export type BatchEventType = (typeof BATCH_EVENT_TYPES)[keyof typeof BATCH_EVENT_TYPES];

/**
 * Controlled lifecycle status of a batch record.
 *
 * INVARIANT: `EXPIRED` is intentionally EXCLUDED from this enum because expiry
 * is derived deterministically from `expiryDate` and an authoritative business
 * date/timezone — never treated as an ordinary manually editable status.
 */
export enum BatchLifecycleStatus {
  Active = 'active',
  Quarantined = 'quarantined',
  Blocked = 'blocked',
  Archived = 'archived',
}

/** Pure derived read-only expiry classification. */
export enum ExpiryClassification {
  NoExpiry = 'no_expiry',
  Fresh = 'fresh',
  NearExpiry = 'near_expiry',
  Expired = 'expired',
}

/**
 * Explicit inclusive/exclusive boundary rule for date-only expiry checks.
 * - `on_or_after`: expired when `businessDate >= expiryDate` (safe fail-closed default proposal).
 * - `after`: expired when `businessDate > expiryDate` (valid through end of `expiryDate`).
 *
 * Owner approval is still required before locking production behavior.
 */
export enum ExpiryBoundaryPolicy {
  OnOrAfter = 'on_or_after',
  After = 'after',
}

/**
 * Shared read-only projection dataset completeness contract (P3.4-I4 / M02).
 * Distinguishes verified complete coverage from missing projections for
 * ledger-committed batches and unverified pure-unit invocations.
 */
export type BatchProjectionCompletenessStatus =
  | 'complete'
  | 'incomplete_missing_projection'
  | 'unverified';

export interface UnprojectedCommittedBatchRef {
  readonly batchId: BatchId;
  readonly batchNumber: string;
  readonly committedLegCount: number;
  readonly latestCommittedSequence: string | null;
}

export interface BatchProjectionCompleteness {
  readonly status: BatchProjectionCompletenessStatus;
  readonly isComplete: boolean;
  readonly unprojectedCommittedBatches: readonly UnprojectedCommittedBatchRef[];
  readonly missingProjectionCount: number;
  readonly orphanedLedgerBatchIds: readonly BatchId[];
}

export const UNVERIFIED_BATCH_PROJECTION_COMPLETENESS: BatchProjectionCompleteness = Object.freeze({
  status: 'unverified',
  isComplete: false,
  unprojectedCommittedBatches: Object.freeze([]),
  missingProjectionCount: 0,
  orphanedLedgerBatchIds: Object.freeze([]),
});

export enum BatchErrorCode {
  ValidationError = 'BATCH_VALIDATION_ERROR',
  TenantMismatch = 'BATCH_TENANT_MISMATCH',
  ProductMismatch = 'BATCH_PRODUCT_MISMATCH',
  BaseUnitMismatch = 'BATCH_BASE_UNIT_MISMATCH',
  DuplicateBatchCode = 'DUPLICATE_BATCH_CODE',
  BatchIdentityConflict = 'BATCH_IDENTITY_CONFLICT',
  ImmutableIdentityViolation = 'IMMUTABLE_IDENTITY_VIOLATION',
  InvalidDateFormat = 'INVALID_DATE_FORMAT',
  InvalidCalendarDate = 'INVALID_CALENDAR_DATE',
  InvalidDateRange = 'INVALID_DATE_RANGE',
  ExpiryDateRequired = 'EXPIRY_DATE_REQUIRED',
  TimezoneRequired = 'TIMEZONE_REQUIRED',
  InvalidTimezone = 'INVALID_TIMEZONE',
  PolicyNotConfigured = 'POLICY_NOT_CONFIGURED',
  InvalidLifecycleStatus = 'INVALID_LIFECYCLE_STATUS',
  ReversalBatchMismatch = 'REVERSAL_BATCH_MISMATCH',
}

export class BatchError extends Error {
  readonly code: BatchErrorCode;
  readonly details?: Readonly<Record<string, string | number | boolean | null>>;

  constructor(
    code: BatchErrorCode,
    message: string,
    details?: Readonly<Record<string, string | number | boolean | null>>,
  ) {
    super(message);
    this.name = 'BatchError';
    this.code = code;
    this.details = details;
  }
}

export interface BatchValidationFailure {
  readonly valid: false;
  readonly code: BatchErrorCode;
  readonly message: string;
  readonly details?: Readonly<Record<string, string | number | boolean | null>>;
}

export type BatchValidationResult<TValue = true> =
  | { readonly valid: true; readonly value: TValue }
  | BatchValidationFailure;

// ---------------------------------------------------------------------------
// Policy Gate Contract (P3.4.1 Six Unresolved Business Policies)
// ---------------------------------------------------------------------------

/**
 * Explicit runtime policy contract preserving all six unresolved P3.4.1
 * business decisions as fail-closed defaults without inventing owner approval.
 */
export interface ProductBatchPolicy {
  readonly tenantId: TenantId;
  readonly productId: ProductId;
  /** Policy #1: Which products require batch tracking (default: false until configured). */
  readonly batchTrackingEnabled: boolean;
  /** Policy #1: Fail-closed when batch tracking is enabled — expiryDate required. */
  readonly expiryTrackingRequired: boolean;
  /** Policy #2: Expired stock override disabled pending explicit owner approval. */
  readonly allowExpiredIssueOverride: false;
  /** Policy #3: Threshold days for near-expiry warning (`null` = unconfigured; no magic default). */
  readonly nearExpiryThresholdDays: number | null;
  /** Policy #3: Explicit boundary rule (proposed safe default: `on_or_after`). */
  readonly expiryBoundaryPolicy: ExpiryBoundaryPolicy;
  /** Policy #4: Batch splitting/merging prohibited pending explicit approval. */
  readonly allowBatchSplittingOrMerging: false;
  /**
   * Configured IANA business timezone (e.g. `'Asia/Karachi'`).
   * Explicitly `null` when absent in runtime config — NEVER replaced with UTC
   * or host local timezone.
   */
  readonly businessTimezone: string | null;
}

/** Fail-closed baseline policy template preserving unresolved P3.4.1 decisions. */
export function createDefaultFailClosedBatchPolicy(
  tenantId: TenantId,
  productId: ProductId,
): ProductBatchPolicy {
  return {
    tenantId,
    productId,
    batchTrackingEnabled: false,
    expiryTrackingRequired: true,
    allowExpiredIssueOverride: false,
    nearExpiryThresholdDays: null,
    expiryBoundaryPolicy: ExpiryBoundaryPolicy.OnOrAfter,
    allowBatchSplittingOrMerging: false,
    businessTimezone: null,
  };
}

// ---------------------------------------------------------------------------
// Separated Immutable Identity & Mutable Lifecycle Contracts
// ---------------------------------------------------------------------------

/**
 * Strictly immutable identifying attributes of a batch/lot.
 * Never mixes mutable status, quarantine state, or derived expiry flags here.
 */
export interface BatchIdentity {
  readonly id: BatchId;
  readonly tenantId: TenantId;
  readonly productId: ProductId;
  readonly baseUnitId: UnitId;
  /** Exact caller-supplied batch number string (preserved verbatim, never coerced or trimmed). */
  readonly batchNumber: string;
  /** Uppercase-folded key used strictly for logical tenant/product uniqueness checks. */
  readonly normalizedBatchNumber: string;
  /** Optional external supplier lot reference (exact string, never coerced). */
  readonly supplierBatchRef: string | null;
  readonly supplierId: SupplierId | null;
  /** Strict ISO calendar date (`YYYY-MM-DD`) or `null`. */
  readonly manufacturingDate: string | null;
  /** Strict ISO calendar date (`YYYY-MM-DD`) or `null`. */
  readonly expiryDate: string | null;
}

/**
 * Mutable lifecycle/control state kept strictly separate from `BatchIdentity`.
 * Does NOT contain `EXPIRED` (derived purely from expiryDate + businessDate).
 */
export interface BatchLifecycleState {
  readonly status: BatchLifecycleStatus;
  readonly statusReason: string | null;
  /** Earliest posted inflow ISO-8601 UTC timestamp (future FEFO tie-breaker); null before posting. */
  readonly firstReceivedAt: string | null;
  readonly version: number;
  readonly updatedAt: string;
  readonly updatedBy: ActorId;
}

export interface ProductBatchRecord {
  readonly identity: BatchIdentity;
  readonly lifecycle: BatchLifecycleState;
  readonly createdAt: string;
  readonly createdBy: ActorId;
}

export interface BatchFieldChange {
  readonly field: string;
  readonly previousValue: string | number | null;
  readonly nextValue: string | number | null;
}

/** Append-only audit history contract matching P3.1/P3.2 conventions. */
export interface BatchHistoryEntry {
  readonly id: string;
  readonly tenantId: TenantId;
  readonly batchId: BatchId;
  readonly productId: ProductId;
  readonly eventType: BatchEventType;
  readonly actorId: ActorId;
  readonly occurredAt: string;
  readonly correlationId: string;
  readonly idempotencyKey: string;
  readonly version: number;
  readonly reason: string | null;
  readonly changes: readonly BatchFieldChange[];
}

// ---------------------------------------------------------------------------
// Future P3.4.3 Ledger Compatibility Contract (NO posting implemented here)
// ---------------------------------------------------------------------------

/**
 * Planned P3.4.3 link between an existing P3.3 `StockMovementRecord` and a
 * specific `BatchId`. Preserves the existing ledger as the sole source of truth:
 * each batch-allocated leg corresponds 1:1 to a `StockMovementRecord` carrying
 * positive `quantity` and explicit `direction`.
 */
export interface BatchLinkedMovementRef {
  readonly tenantId: TenantId;
  readonly transactionId: InventoryTransactionId;
  readonly movementId: StockMovementId;
  readonly productId: ProductId;
  readonly baseUnitId: UnitId;
  readonly batchId: BatchId;
  /** Strictly positive scaled integer string (QUANTITY_SCALE = 1000). */
  readonly quantity: string;
  readonly direction: StockMovementRecord['direction'];
  readonly bucket: StockMovementRecord['bucket'];
  readonly reversesMovementId: StockMovementId | null;
  readonly reversesBatchId: BatchId | null;
}

// ---------------------------------------------------------------------------
// Internal Strict Patterns (Reuses catalogue.ts validateIdentifier)
// ---------------------------------------------------------------------------

const ISO_DATE_ONLY_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const ISO_DATETIME_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;
const CONTROL_CHAR_PATTERN = /[\u0000-\u001F\u007F]/;
/** Printable ASCII without leading/trailing whitespace, rejecting Unicode lookalikes & zero-width chars. */
const STRICT_PRINTABLE_ASCII_NO_EDGE_WS = /^[\x21-\x7E](?:[\x20-\x7E]*[\x21-\x7E])?$/;
const VALID_BATCH_STATUSES = new Set<string>(Object.values(BatchLifecycleStatus));
const REASON_REQUIRED_STATUSES = new Set<BatchLifecycleStatus>([
  BatchLifecycleStatus.Quarantined,
  BatchLifecycleStatus.Blocked,
  BatchLifecycleStatus.Archived,
]);
const MS_PER_DAY = 86_400_000;
const MAX_BATCH_NUMBER_LENGTH = 64;
const MAX_SUPPLIER_REF_LENGTH = 128;
const MAX_REASON_LENGTH = 500;

function fail(
  code: BatchErrorCode,
  message: string,
  details?: Readonly<Record<string, string | number | boolean | null>>,
): BatchValidationFailure {
  return { valid: false, code, message, ...(details ? { details } : {}) };
}

// ---------------------------------------------------------------------------
// Strict Identifier & Batch Number Validators
// ---------------------------------------------------------------------------

/**
 * Reuses `validateIdentifier` from `src/shared/catalogue.ts` while prohibiting
 * silent trimming, non-string coercion (e.g. numbers), and Unicode edge spaces.
 */
export function validateBatchIdentifierStrict(
  raw: unknown,
  fieldName: string,
): BatchValidationResult<string> {
  if (typeof raw !== 'string') {
    return fail(
      BatchErrorCode.ValidationError,
      `${fieldName} must be a non-empty string (numeric coercion is rejected).`,
    );
  }
  if (raw.length === 0 || raw !== raw.trim()) {
    return fail(
      BatchErrorCode.ValidationError,
      `${fieldName} cannot be empty or contain leading/trailing whitespace.`,
    );
  }
  if (CONTROL_CHAR_PATTERN.test(raw)) {
    return fail(BatchErrorCode.ValidationError, `${fieldName} cannot contain control characters.`);
  }
  try {
    const validated = validateIdentifier(raw, fieldName);
    if (validated !== raw) {
      return fail(BatchErrorCode.ValidationError, `${fieldName} must not require rewriting.`);
    }
    return { valid: true, value: validated };
  } catch {
    return fail(BatchErrorCode.ValidationError, `Invalid ${fieldName} identifier format.`);
  }
}

/**
 * Validate a batch/lot number string without silently trimming or rewriting it.
 * Computes `normalizedBatchNumber` via uppercase folding strictly for logical
 * uniqueness comparisons within `(tenantId, productId)`.
 */
export function validateBatchNumber(
  raw: unknown,
): BatchValidationResult<{ readonly batchNumber: string; readonly normalizedBatchNumber: string }> {
  if (typeof raw !== 'string') {
    return fail(
      BatchErrorCode.ValidationError,
      'batchNumber must be a string (numbers and non-strings are rejected to preserve exact lot identity).',
    );
  }
  if (raw.length === 0 || raw.length > MAX_BATCH_NUMBER_LENGTH) {
    return fail(
      BatchErrorCode.ValidationError,
      `batchNumber must be between 1 and ${MAX_BATCH_NUMBER_LENGTH} characters.`,
    );
  }
  if (CONTROL_CHAR_PATTERN.test(raw)) {
    return fail(BatchErrorCode.ValidationError, 'batchNumber cannot contain control characters.');
  }
  if (raw !== raw.trim()) {
    return fail(
      BatchErrorCode.ValidationError,
      'batchNumber cannot contain leading or trailing whitespace (silent trimming is disabled).',
    );
  }
  if (!STRICT_PRINTABLE_ASCII_NO_EDGE_WS.test(raw)) {
    return fail(
      BatchErrorCode.ValidationError,
      'batchNumber must contain printable ASCII characters only (no non-ASCII/Unicode lookalikes or zero-width spaces).',
    );
  }
  return {
    valid: true,
    value: {
      batchNumber: raw,
      normalizedBatchNumber: raw.toUpperCase(),
    },
  };
}

/** Validate optional external supplier batch reference (exact string, never trimmed/coerced). */
export function validateSupplierBatchRef(
  raw: unknown,
): BatchValidationResult<string | null> {
  if (raw === null || raw === undefined) {
    return { valid: true, value: null };
  }
  if (typeof raw !== 'string') {
    return fail(
      BatchErrorCode.ValidationError,
      'supplierBatchRef must be a string or null (numeric coercion is rejected).',
    );
  }
  if (raw.length === 0 || raw.length > MAX_SUPPLIER_REF_LENGTH) {
    return fail(
      BatchErrorCode.ValidationError,
      `supplierBatchRef must be between 1 and ${MAX_SUPPLIER_REF_LENGTH} characters when provided.`,
    );
  }
  if (CONTROL_CHAR_PATTERN.test(raw)) {
    return fail(
      BatchErrorCode.ValidationError,
      'supplierBatchRef cannot contain control characters.',
    );
  }
  if (raw !== raw.trim()) {
    return fail(
      BatchErrorCode.ValidationError,
      'supplierBatchRef cannot contain leading or trailing whitespace.',
    );
  }
  if (!STRICT_PRINTABLE_ASCII_NO_EDGE_WS.test(raw)) {
    return fail(
      BatchErrorCode.ValidationError,
      'supplierBatchRef must contain printable ASCII characters only.',
    );
  }
  return { valid: true, value: raw };
}

/**
 * Collision-safe logical uniqueness key for `(tenantId, productId, normalizedBatchNumber)`.
 * NOTE: Logical key helper ONLY — durable uniqueness requires a PostgreSQL
 * `UNIQUE (tenant_id, product_id, normalized_batch_code)` constraint.
 */
export function buildBatchUniquenessKey(
  tenantId: TenantId,
  productId: ProductId,
  normalizedBatchNumber: string,
): string {
  return JSON.stringify(['batch_identity', tenantId, productId, normalizedBatchNumber]);
}

// ---------------------------------------------------------------------------
// Deterministic Date-Only (`YYYY-MM-DD`) & Timezone Helpers
// ---------------------------------------------------------------------------

export function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

function daysInCalendarMonth(year: number, month: number): number {
  switch (month) {
    case 2:
      return isLeapYear(year) ? 29 : 28;
    case 4:
    case 6:
    case 9:
    case 11:
      return 30;
    default:
      return 31;
  }
}

/**
 * Strictly validate an ISO date-only string (`YYYY-MM-DD`) with real Gregorian
 * calendar & leap-year verification. Performs ZERO UTC/local Date parsing.
 */
export function validateIsoDateOnly(
  raw: unknown,
  fieldName: string,
): BatchValidationResult<string> {
  if (typeof raw !== 'string') {
    return fail(
      BatchErrorCode.InvalidDateFormat,
      `${fieldName} must be a strict YYYY-MM-DD string.`,
    );
  }
  const match = ISO_DATE_ONLY_PATTERN.exec(raw);
  if (!match) {
    return fail(
      BatchErrorCode.InvalidDateFormat,
      `${fieldName} must match strict date-only format YYYY-MM-DD (no timestamps, timezones, or whitespace).`,
    );
  }
  const year = Number.parseInt(match[1], 10);
  const month = Number.parseInt(match[2], 10);
  const day = Number.parseInt(match[3], 10);

  if (year < 1 || month < 1 || month > 12 || day < 1 || day > daysInCalendarMonth(year, month)) {
    return fail(
      BatchErrorCode.InvalidCalendarDate,
      `${fieldName} "${raw}" is not a valid Gregorian calendar date.`,
    );
  }
  return { valid: true, value: raw };
}

/** Chronological comparison of two validated `YYYY-MM-DD` strings (`-1 | 0 | 1`). */
export function compareIsoDateOnly(a: string, b: string): -1 | 0 | 1 {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Exact integer calendar-day difference (`toDate - fromDate`), immune to DST
 * transitions via pure UTC calendar-day epochs.
 */
export function diffIsoDateDays(fromDate: string, toDate: string): number {
  const fromRes = validateIsoDateOnly(fromDate, 'fromDate');
  if (!fromRes.valid) {
    throw new BatchError(fromRes.code, fromRes.message);
  }
  const toRes = validateIsoDateOnly(toDate, 'toDate');
  if (!toRes.valid) {
    throw new BatchError(toRes.code, toRes.message);
  }
  const [fy, fm, fd] = fromDate.split('-').map((p) => Number.parseInt(p, 10));
  const [ty, tm, td] = toDate.split('-').map((p) => Number.parseInt(p, 10));
  const fromUtc = Date.UTC(fy, fm - 1, fd);
  const toUtc = Date.UTC(ty, tm - 1, td);
  return Math.round((toUtc - fromUtc) / MS_PER_DAY);
}

/** Validate optional manufacturing & expiry date pair against explicit policy. */
export function validateBatchDatePair(
  manufacturingDate: unknown,
  expiryDate: unknown,
  policy: Pick<ProductBatchPolicy, 'expiryTrackingRequired'>,
): BatchValidationResult<{ readonly manufacturingDate: string | null; readonly expiryDate: string | null }> {
  let mfg: string | null = null;
  if (manufacturingDate !== null && manufacturingDate !== undefined) {
    const res = validateIsoDateOnly(manufacturingDate, 'manufacturingDate');
    if (!res.valid) return res;
    mfg = res.value;
  }

  let exp: string | null = null;
  if (expiryDate !== null && expiryDate !== undefined) {
    const res = validateIsoDateOnly(expiryDate, 'expiryDate');
    if (!res.valid) return res;
    exp = res.value;
  }

  if (policy.expiryTrackingRequired && exp === null) {
    return fail(
      BatchErrorCode.ExpiryDateRequired,
      'expiryDate is required under the product batch tracking policy (fail-closed).',
    );
  }

  if (mfg !== null && exp !== null && compareIsoDateOnly(mfg, exp) > 0) {
    return fail(
      BatchErrorCode.InvalidDateRange,
      `manufacturingDate (${mfg}) cannot be later than expiryDate (${exp}).`,
    );
  }

  return { valid: true, value: { manufacturingDate: mfg, expiryDate: exp } };
}

/**
 * Resolve an explicit ISO-8601 instant into a `YYYY-MM-DD` business date inside
 * an explicitly configured IANA timezone.
 *
 * Fails closed with `TIMEZONE_REQUIRED` when timezone is absent/null — NEVER
 * falls back to UTC or the Node.js host local timezone.
 */
export function resolveBusinessDateForTimezone(
  instantIso: unknown,
  timezone: unknown,
): BatchValidationResult<string> {
  if (typeof timezone !== 'string' || timezone.trim().length === 0) {
    return fail(
      BatchErrorCode.TimezoneRequired,
      'An explicit IANA business timezone is required (no hardcoded UTC/local fallback is permitted).',
    );
  }
  if (timezone !== timezone.trim() || CONTROL_CHAR_PATTERN.test(timezone)) {
    return fail(BatchErrorCode.InvalidTimezone, 'Invalid timezone identifier format.');
  }
  if (typeof instantIso !== 'string' || !ISO_DATETIME_PATTERN.test(instantIso)) {
    return fail(
      BatchErrorCode.InvalidDateFormat,
      'instantIso must be a valid ISO-8601 timestamp with explicit timezone offset or Z.',
    );
  }
  const instantMs = Date.parse(instantIso);
  if (Number.isNaN(instantMs)) {
    return fail(BatchErrorCode.InvalidDateFormat, `instantIso "${instantIso}" could not be parsed.`);
  }

  let formatter: Intl.DateTimeFormat;
  try {
    formatter = new Intl.DateTimeFormat('en-CA', {
      timeZone: timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    });
  } catch {
    return fail(
      BatchErrorCode.InvalidTimezone,
      `Timezone "${timezone}" is not a recognized IANA timezone identifier.`,
    );
  }

  const parts = formatter.formatToParts(new Date(instantMs));
  const year = parts.find((p) => p.type === 'year')?.value;
  const month = parts.find((p) => p.type === 'month')?.value;
  const day = parts.find((p) => p.type === 'day')?.value;
  if (!year || !month || !day) {
    return fail(BatchErrorCode.InvalidTimezone, 'Failed to resolve calendar date for timezone.');
  }
  return validateIsoDateOnly(`${year}-${month}-${day}`, 'businessDate');
}

/**
 * Pure read-only expiry classification against an explicit `businessDate`.
 * Never mutates batch lifecycle state. Fails closed if `nearExpiryThresholdDays`
 * is requested while unconfigured (`null`).
 */
export function deriveExpiryClassification(params: {
  readonly expiryDate: string | null;
  readonly businessDate: string;
  readonly boundaryPolicy: ExpiryBoundaryPolicy;
  readonly nearExpiryThresholdDays: number | null;
}): BatchValidationResult<{
  readonly classification: ExpiryClassification;
  readonly daysUntilExpiry: number | null;
  readonly isExpired: boolean;
}> {
  const bDate = validateIsoDateOnly(params.businessDate, 'businessDate');
  if (!bDate.valid) return bDate;

  if (params.expiryDate === null) {
    return {
      valid: true,
      value: {
        classification: ExpiryClassification.NoExpiry,
        daysUntilExpiry: null,
        isExpired: false,
      },
    };
  }

  const eDate = validateIsoDateOnly(params.expiryDate, 'expiryDate');
  if (!eDate.valid) return eDate;

  if (
    params.boundaryPolicy !== ExpiryBoundaryPolicy.OnOrAfter &&
    params.boundaryPolicy !== ExpiryBoundaryPolicy.After
  ) {
    return fail(
      BatchErrorCode.ValidationError,
      `Invalid expiry boundary policy: "${String(params.boundaryPolicy)}".`,
    );
  }

  const daysUntilExpiry = diffIsoDateDays(bDate.value, eDate.value);
  const isExpired =
    params.boundaryPolicy === ExpiryBoundaryPolicy.OnOrAfter
      ? daysUntilExpiry <= 0
      : daysUntilExpiry < 0;

  if (isExpired) {
    return {
      valid: true,
      value: { classification: ExpiryClassification.Expired, daysUntilExpiry, isExpired: true },
    };
  }

  if (params.nearExpiryThresholdDays === null) {
    return fail(
      BatchErrorCode.PolicyNotConfigured,
      'nearExpiryThresholdDays must be explicitly configured before classifying fresh vs near_expiry.',
    );
  }
  if (!Number.isInteger(params.nearExpiryThresholdDays) || params.nearExpiryThresholdDays < 0) {
    return fail(
      BatchErrorCode.ValidationError,
      'nearExpiryThresholdDays must be a non-negative integer.',
    );
  }

  const classification =
    daysUntilExpiry <= params.nearExpiryThresholdDays
      ? ExpiryClassification.NearExpiry
      : ExpiryClassification.Fresh;

  return {
    valid: true,
    value: { classification, daysUntilExpiry, isExpired: false },
  };
}

// ---------------------------------------------------------------------------
// Record, Immutability, Duplicate & Lifecycle Separation Validators
// ---------------------------------------------------------------------------

export function validateBatchIdentityRecord(
  identity: BatchIdentity,
  targetTenantId: TenantId,
  policy: Pick<ProductBatchPolicy, 'expiryTrackingRequired'>,
): BatchValidationResult<BatchIdentity> {
  const idRes = validateBatchIdentifierStrict(identity.id, 'identity.id');
  if (!idRes.valid) return idRes;
  const tenantRes = validateBatchIdentifierStrict(identity.tenantId, 'identity.tenantId');
  if (!tenantRes.valid) return tenantRes;
  if (tenantRes.value !== targetTenantId) {
    return fail(BatchErrorCode.TenantMismatch, 'Batch tenantId does not match target tenant scope.');
  }
  const prodRes = validateBatchIdentifierStrict(identity.productId, 'identity.productId');
  if (!prodRes.valid) return prodRes;
  const unitRes = validateBatchIdentifierStrict(identity.baseUnitId, 'identity.baseUnitId');
  if (!unitRes.valid) return unitRes;

  const numRes = validateBatchNumber(identity.batchNumber);
  if (!numRes.valid) return numRes;
  if (identity.normalizedBatchNumber !== numRes.value.normalizedBatchNumber) {
    return fail(
      BatchErrorCode.ValidationError,
      'normalizedBatchNumber does not match canonical uppercase folding of batchNumber.',
    );
  }

  const supRefRes = validateSupplierBatchRef(identity.supplierBatchRef);
  if (!supRefRes.valid) return supRefRes;

  if (identity.supplierId !== null) {
    const supIdRes = validateBatchIdentifierStrict(identity.supplierId, 'identity.supplierId');
    if (!supIdRes.valid) return supIdRes;
  }

  const datesRes = validateBatchDatePair(identity.manufacturingDate, identity.expiryDate, policy);
  if (!datesRes.valid) return datesRes;

  return { valid: true, value: identity };
}

export function validateBatchLifecycleState(
  lifecycle: BatchLifecycleState,
): BatchValidationResult<BatchLifecycleState> {
  if (!VALID_BATCH_STATUSES.has(lifecycle.status)) {
    return fail(
      BatchErrorCode.InvalidLifecycleStatus,
      `Invalid batch lifecycle status "${String(lifecycle.status)}". Note: EXPIRED is derived from expiryDate and cannot be stored as a manual lifecycle status.`,
    );
  }

  if (REASON_REQUIRED_STATUSES.has(lifecycle.status)) {
    if (typeof lifecycle.statusReason !== 'string' || lifecycle.statusReason.trim().length === 0) {
      return fail(
        BatchErrorCode.ValidationError,
        `statusReason is required when batch status is "${lifecycle.status}".`,
      );
    }
  }
  if (lifecycle.statusReason !== null) {
    if (
      typeof lifecycle.statusReason !== 'string' ||
      CONTROL_CHAR_PATTERN.test(lifecycle.statusReason) ||
      lifecycle.statusReason.length > MAX_REASON_LENGTH
    ) {
      return fail(BatchErrorCode.ValidationError, 'Invalid batch statusReason format.');
    }
  }

  if (lifecycle.firstReceivedAt !== null && !ISO_DATETIME_PATTERN.test(lifecycle.firstReceivedAt)) {
    return fail(
      BatchErrorCode.InvalidDateFormat,
      'firstReceivedAt must be a valid ISO-8601 timestamp or null.',
    );
  }
  if (!Number.isInteger(lifecycle.version) || lifecycle.version < 1) {
    return fail(BatchErrorCode.ValidationError, 'Batch lifecycle version must be an integer >= 1.');
  }
  if (!ISO_DATETIME_PATTERN.test(lifecycle.updatedAt)) {
    return fail(
      BatchErrorCode.InvalidDateFormat,
      'lifecycle.updatedAt must be a valid ISO-8601 timestamp.',
    );
  }
  const actorRes = validateBatchIdentifierStrict(lifecycle.updatedBy, 'lifecycle.updatedBy');
  if (!actorRes.valid) return actorRes;

  return { valid: true, value: lifecycle };
}

export function validateProductBatchRecord(
  record: ProductBatchRecord,
  targetTenantId: TenantId,
  policy: Pick<ProductBatchPolicy, 'expiryTrackingRequired'>,
): BatchValidationResult<ProductBatchRecord> {
  const idRes = validateBatchIdentityRecord(record.identity, targetTenantId, policy);
  if (!idRes.valid) return idRes;
  const lcRes = validateBatchLifecycleState(record.lifecycle);
  if (!lcRes.valid) return lcRes;
  if (!ISO_DATETIME_PATTERN.test(record.createdAt)) {
    return fail(BatchErrorCode.InvalidDateFormat, 'createdAt must be a valid ISO-8601 timestamp.');
  }
  const createdByRes = validateBatchIdentifierStrict(record.createdBy, 'createdBy');
  if (!createdByRes.valid) return createdByRes;
  return { valid: true, value: record };
}

/**
 * Enforce immutability of identifying attributes across updates or historical
 * reuse attempts.
 */
export function validateImmutableIdentityUnchanged(
  existing: BatchIdentity,
  candidate: BatchIdentity,
): BatchValidationResult<true> {
  const immutableFields: ReadonlyArray<keyof BatchIdentity> = [
    'id',
    'tenantId',
    'productId',
    'baseUnitId',
    'batchNumber',
    'normalizedBatchNumber',
    'manufacturingDate',
    'expiryDate',
  ];
  for (const field of immutableFields) {
    if (existing[field] !== candidate[field]) {
      return fail(
        BatchErrorCode.ImmutableIdentityViolation,
        `Immutable batch identity field "${field}" cannot be altered.`,
        { field },
      );
    }
  }
  return { valid: true, value: true };
}

/**
 * Classify a duplicate batch creation/registration attempt within the same
 * `(tenantId, productId)` scope without merging or reusing historical IDs.
 */
export function validateNoDuplicateBatchIdentity(
  existing: BatchIdentity,
  candidate: Pick<
    BatchIdentity,
    'tenantId' | 'productId' | 'baseUnitId' | 'batchNumber' | 'normalizedBatchNumber' | 'manufacturingDate' | 'expiryDate'
  >,
): BatchValidationResult<true> {
  const existingKey = buildBatchUniquenessKey(
    existing.tenantId,
    existing.productId,
    existing.normalizedBatchNumber,
  );
  const candidateKey = buildBatchUniquenessKey(
    candidate.tenantId,
    candidate.productId,
    candidate.normalizedBatchNumber,
  );
  if (existingKey !== candidateKey) {
    return { valid: true, value: true };
  }
  if (
    existing.baseUnitId !== candidate.baseUnitId ||
    existing.manufacturingDate !== candidate.manufacturingDate ||
    existing.expiryDate !== candidate.expiryDate
  ) {
    return fail(
      BatchErrorCode.BatchIdentityConflict,
      'Batch number already exists with conflicting baseUnitId, manufacturingDate, or expiryDate.',
    );
  }
  return fail(
    BatchErrorCode.DuplicateBatchCode,
    `Batch number "${existing.batchNumber}" already exists for this tenant and product (case-insensitive uniqueness).`,
  );
}

// ---------------------------------------------------------------------------
// Future P3.4.3 Batch-Ledger Compatibility Validator (NO posting performed)
// ---------------------------------------------------------------------------

/**
 * Pure compatibility check verifying that a future P3.4.3 batch-linked movement
 * reference aligns exactly with an existing P3.3 `StockMovementRecord` and a
 * tenant/product-matched `BatchIdentity`.
 */
export function validateBatchLinkedMovementCompat(
  movement: Pick<
    StockMovementRecord,
    'id' | 'tenantId' | 'transactionId' | 'productId' | 'baseUnitId' | 'direction' | 'bucket' | 'quantity' | 'reversesMovementId'
  >,
  batchIdentity: BatchIdentity,
  ref: BatchLinkedMovementRef,
  targetTenantId: TenantId,
): BatchValidationResult<BatchLinkedMovementRef> {
  if (
    movement.tenantId !== targetTenantId ||
    batchIdentity.tenantId !== targetTenantId ||
    ref.tenantId !== targetTenantId
  ) {
    return fail(
      BatchErrorCode.TenantMismatch,
      'Movement, batch, and reference tenantId must all match targetTenantId.',
    );
  }
  if (movement.productId !== batchIdentity.productId || ref.productId !== batchIdentity.productId) {
    return fail(
      BatchErrorCode.ProductMismatch,
      'Batch productId must match the linked stock movement productId.',
    );
  }
  if (
    movement.baseUnitId !== batchIdentity.baseUnitId ||
    ref.baseUnitId !== batchIdentity.baseUnitId
  ) {
    return fail(
      BatchErrorCode.BaseUnitMismatch,
      'Batch baseUnitId must match the linked stock movement baseUnitId.',
    );
  }
  if (ref.movementId !== movement.id || ref.transactionId !== movement.transactionId) {
    return fail(
      BatchErrorCode.ValidationError,
      'Batch link movementId/transactionId must match the source StockMovementRecord.',
    );
  }
  if (ref.batchId !== batchIdentity.id) {
    return fail(BatchErrorCode.ValidationError, 'Batch link batchId must match BatchIdentity.id.');
  }
  if (ref.direction !== movement.direction || ref.bucket !== movement.bucket) {
    return fail(
      BatchErrorCode.ValidationError,
      'Batch link direction and bucket must match the source StockMovementRecord.',
    );
  }
  if (ref.quantity !== movement.quantity) {
    return fail(
      BatchErrorCode.ValidationError,
      'Batch link quantity must match the source StockMovementRecord magnitude exactly.',
    );
  }
  const qtyRes = validatePositiveMovementQuantity(ref.quantity, 'batchLink.quantity');
  if (!qtyRes.valid) {
    return fail(BatchErrorCode.ValidationError, qtyRes.message);
  }
  if (movement.reversesMovementId !== null) {
    if (ref.reversesMovementId !== movement.reversesMovementId || ref.reversesBatchId !== ref.batchId) {
      return fail(
        BatchErrorCode.ReversalBatchMismatch,
        'Reversal movement must preserve the exact original reversesMovementId and reversesBatchId.',
      );
    }
  } else if (ref.reversesMovementId !== null || ref.reversesBatchId !== null) {
    return fail(
      BatchErrorCode.ReversalBatchMismatch,
      'Non-reversal movement cannot specify reversesMovementId or reversesBatchId.',
    );
  }

  return { valid: true, value: ref };
}
