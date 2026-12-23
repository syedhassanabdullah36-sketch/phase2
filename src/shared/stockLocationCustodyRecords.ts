/**
 * Shared Canonical Stock-Location & Custody-Record Contracts
 * for DISTROVA Phase 2 (P3.7.3-C).
 *
 * DB-agnostic, isomorphic, strictly pure, deterministic, and non-mutating.
 *
 * Reuses existing canonical authorities without duplicating them:
 * - P3.7.3-A (`locationContracts.ts`):
 *   `LocationId`, `LocationType`, `LocationHierarchyNode`,
 *   `LocationHierarchySnapshot`, `LocationErrorCode`, `getOwningWarehouseId`,
 *   `validateLocationNode`, `validateLocationHierarchy`
 * - P3.7.3-B (`custodyAssignmentContracts.ts`):
 *   `CustodyAssignmentId`, `CustodyAssignmentRecord`,
 *   `CustodyAssignmentContextSnapshot`, `buildCustodyIdentityKey`,
 *   `deriveAllowedLocationTypesForCustodyStage`, `validateCustodyAssignment`,
 *   `validateCustodyAssignmentContext`
 * - P3.7.2-B (`custodyContracts.ts`):
 *   `CustodyRecordId`, `CustodyChainId`, `CustodyEvidenceRef`,
 *   `CustodyPositionRef`, `CustodyStage`, `DISPOSITION_BUCKET_KEYS`,
 *   `DispositionBucketKey`, `ResponsibleCustodian`, `VehicleCustodyReference`,
 *   `CustodyErrorCode`, `validateCustodyEvidenceRef`,
 *   `validateCustodyPositionRef`, `validateResponsibleCustodian`,
 *   `validateVehicleCustodyReference`
 * - P3.7.2-A (`transferContracts.ts`): `TransferId`, `DispatchManifestId`
 * - P3.6 (`warehouse.ts`):
 *   `InventoryPositionIdentity`, `validateInventoryPositionIdentity`
 * - P3.6.4 / P3.3 (`inventory.ts`):
 *   `MovementWarehouseAttribution`, `MAX_INVENTORY_SCALED_QUANTITY`,
 *   `InventoryErrorCode`, `parseInventoryScaledQuantity`,
 *   `validateMovementWarehouseAttribution`
 * - P3.4 (`batchInventory.ts`):
 *   `BatchId`, `validateBatchIdentifierStrict`, `validateIsoDateOnly`
 * - P3.1/P3.2 (`catalogue.ts`, `catalogueTaxonomy.ts`): `ProductId`, `UnitId`
 * - Foundation (`quantity.ts`, `security.ts`):
 *   `addQuantity`, `serializeScaledQuantity`, `ActorId`, `TenantId`
 *
 * STRICT SCOPE BOUNDARIES (P3.7.3-C):
 * - Pure stock-location and custody-record contracts, traceability linking, and
 *   deterministic context validation ONLY.
 * - Does NOT create a second `StockLedgerService`, location hierarchy,
 *   custody state machine, custodian identity engine, FEFO engine, or
 *   reservation authority.
 * - Does NOT perform DB, schema, migration, API, UI, RBAC, or posting work.
 * - Structural/context validity NEVER proves persistence, ledger posting,
 *   cryptographic immutability, RBAC access, physical handover, or sellable
 *   stock availability.
 * - Does NOT invent owner-policy defaults (legacy mapping, default locations,
 *   mandatory custody per location type, or sellable availability rules).
 */

import {
  validateBatchIdentifierStrict,
  validateIsoDateOnly,
  type BatchId,
} from './batchInventory.ts';
import type { ProductId } from './catalogue.ts';
import type { UnitId } from './catalogueTaxonomy.ts';
import {
  deriveAllowedLocationTypesForCustodyStage,
  validateCustodyAssignment,
  validateCustodyAssignmentContext,
  buildCustodyIdentityKey,
  type CustodyAssignmentContextSnapshot,
  type CustodyAssignmentId,
  type CustodyAssignmentRecord,
} from './custodyAssignmentContracts.ts';
import {
  CustodyErrorCode,
  CustodyStage,
  DISPOSITION_BUCKET_KEYS,
  validateCustodyEvidenceRef,
  validateCustodyPositionRef,
  validateResponsibleCustodian,
  validateVehicleCustodyReference,
  type CustodyChainId,
  type CustodyEvidenceRef,
  type CustodyPositionRef,
  type CustodyRecordId,
  type DispositionBucketKey,
  type ResponsibleCustodian,
  type VehicleCustodyReference,
} from './custodyContracts.ts';
import {
  InventoryErrorCode,
  MAX_INVENTORY_SCALED_QUANTITY,
  parseInventoryScaledQuantity,
  validateMovementWarehouseAttribution,
  type MovementWarehouseAttribution,
} from './inventory.ts';
import {
  getOwningWarehouseId,
  LocationErrorCode,
  LocationType,
  validateLocationHierarchy,
  validateLocationNode,
  type LocationHierarchyNode,
  type LocationHierarchySnapshot,
  type LocationId,
} from './locationContracts.ts';
import { addQuantity, serializeScaledQuantity, type ScaledQuantity } from './quantity.ts';
import type { ActorId, TenantId } from './security.ts';
import type { DispatchManifestId, TransferId } from './transferContracts.ts';
import {
  validateInventoryPositionIdentity,
  type InventoryPositionIdentity,
} from './warehouse.ts';

// ---------------------------------------------------------------------------
// Branded Identifier
// ---------------------------------------------------------------------------

declare const stockLocationCustodyRecordIdBrand: unique symbol;

/** Branded opaque identifier for a tenant-scoped stock-location custody record. */
export type StockLocationCustodyRecordId = string & {
  readonly [stockLocationCustodyRecordIdBrand]: true;
};

export function asStockLocationCustodyRecordId(value: string): StockLocationCustodyRecordId {
  return value as StockLocationCustodyRecordId;
}

// ---------------------------------------------------------------------------
// Explicitly Unresolved Policies (Documented, Never Silently Defaulted)
// ---------------------------------------------------------------------------

export const UNRESOLVED_STOCK_LOCATION_CUSTODY_POLICY_DECISIONS = Object.freeze([
  'mandatory_custody_link_by_location_type',
  'default_location_assignment',
  'legacy_unassigned_custody_mapping',
  'sellable_status_by_location_and_disposition',
  'zero_quantity_record_retention_policy',
  'custody_record_correction_and_adjustment_policy',
  'cross_location_stock_split_policy',
  'vehicle_code_charset_policy',
  'warehouse_posting_activation',
] as const);

export type UnresolvedStockLocationCustodyPolicyDecision =
  (typeof UNRESOLVED_STOCK_LOCATION_CUSTODY_POLICY_DECISIONS)[number];

// ---------------------------------------------------------------------------
// Non-Claim Flags (All Strictly False in Pure Contract Layer)
// ---------------------------------------------------------------------------

export interface StockLocationCustodyNonClaims {
  readonly isPersisted: false;
  readonly isInventoryPosted: false;
  readonly isCryptographicallyImmutable: false;
  readonly grantsAccess: false;
  readonly establishesPhysicalHandover: false;
  readonly establishesSellableAvailability: false;
}

// ---------------------------------------------------------------------------
// Stable Error Codes & Validation Envelopes
// ---------------------------------------------------------------------------

export enum StockLocationCustodyErrorCode {
  ValidationError = 'STOCK_LOC_CUSTODY_VALIDATION_ERROR',
  UnknownField = 'STOCK_LOC_CUSTODY_UNKNOWN_FIELD',
  InvalidIdentity = 'STOCK_LOC_CUSTODY_INVALID_IDENTITY',
  InvalidQuantity = 'STOCK_LOC_CUSTODY_INVALID_QUANTITY',
  QuantityOverflow = 'STOCK_LOC_CUSTODY_QUANTITY_OVERFLOW',
  InvalidTimestamp = 'STOCK_LOC_CUSTODY_INVALID_TIMESTAMP',
  InvalidPosition = 'STOCK_LOC_CUSTODY_INVALID_POSITION',
  PositionConflict = 'STOCK_LOC_CUSTODY_POSITION_CONFLICT',
  InvalidLocation = 'STOCK_LOC_CUSTODY_INVALID_LOCATION',
  MissingLocationReference = 'STOCK_LOC_CUSTODY_MISSING_LOCATION_REFERENCE',
  LegacyIsolationViolation = 'STOCK_LOC_CUSTODY_LEGACY_ISOLATION_VIOLATION',
  TenantMismatch = 'STOCK_LOC_CUSTODY_TENANT_MISMATCH',
  WarehouseMismatch = 'STOCK_LOC_CUSTODY_WAREHOUSE_MISMATCH',
  InvalidCustodyLink = 'STOCK_LOC_CUSTODY_INVALID_CUSTODY_LINK',
  MissingCustodyReference = 'STOCK_LOC_CUSTODY_MISSING_CUSTODY_REFERENCE',
  CustodyAssignmentMismatch = 'STOCK_LOC_CUSTODY_ASSIGNMENT_MISMATCH',
  VehicleIdentityConfusion = 'STOCK_LOC_CUSTODY_VEHICLE_IDENTITY_CONFUSION',
  UnsupportedCombination = 'STOCK_LOC_CUSTODY_UNSUPPORTED_COMBINATION',
  DuplicateEvidenceId = 'STOCK_LOC_CUSTODY_DUPLICATE_EVIDENCE_ID',
  DuplicateRecordId = 'STOCK_LOC_CUSTODY_DUPLICATE_RECORD_ID',
  DuplicateRecord = 'STOCK_LOC_CUSTODY_DUPLICATE_RECORD',
  MissingRecordReference = 'STOCK_LOC_CUSTODY_MISSING_RECORD_REFERENCE',
  RecordConflict = 'STOCK_LOC_CUSTODY_RECORD_CONFLICT',
  RecordCycle = 'STOCK_LOC_CUSTODY_RECORD_CYCLE',
  AuthorityViolation = 'STOCK_LOC_CUSTODY_AUTHORITY_VIOLATION',
}

export interface StockLocationCustodyValidationFailure {
  readonly valid: false;
  readonly code: StockLocationCustodyErrorCode;
  readonly message: string;
  readonly details?: Readonly<Record<string, string | number | boolean | null>>;
}

export type StockLocationCustodyValidationResult<TValue = true> =
  | { readonly valid: true; readonly value: TValue }
  | StockLocationCustodyValidationFailure;

// ---------------------------------------------------------------------------
// Core Pure Contracts
// ---------------------------------------------------------------------------

/** Discriminated batch-tracked stock position reference reusing P3.1/P3.2/P3.4 IDs. */
export interface BatchTrackedStockPositionRef {
  readonly trackingMode: 'batch_tracked';
  readonly tenantId: TenantId;
  readonly productId: ProductId;
  readonly baseUnitId: UnitId;
  readonly batchId: BatchId;
  /** Strict calendar-validated `YYYY-MM-DD` expiry date or `null`. */
  readonly expiryDate: string | null;
}

/** Discriminated non-batch stock position reference reusing P3.1/P3.2 IDs. */
export interface NonBatchStockPositionRef {
  readonly trackingMode: 'non_batch';
  readonly tenantId: TenantId;
  readonly productId: ProductId;
  readonly baseUnitId: UnitId;
  readonly batchId: null;
  readonly expiryDate: null;
}

export type StockPositionRef = BatchTrackedStockPositionRef | NonBatchStockPositionRef;

/**
 * Traceability reference linking a stock-location record to P3.7.3-B
 * `CustodyAssignmentRecord` and optional P3.7.2-B `CustodyRecord` evidence.
 *
 * Intentionally contains NO transition engine or handover boolean claim:
 * P3.7.2-B `CUSTODY_TRANSITION_MATRIX` remains the sole custody state machine.
 */
export interface CustodyTraceabilityLink {
  readonly custodyAssignmentId: CustodyAssignmentId;
  readonly custodyRecordId: CustodyRecordId | null;
  readonly custodyChainId: CustodyChainId | null;
  readonly custodyStage: CustodyStage | null;
  readonly custodian: ResponsibleCustodian;
  readonly vehicleRef: VehicleCustodyReference | null;
  readonly evidenceRefs: readonly CustodyEvidenceRef[];
}

/**
 * Optional read-only traceability reference to a P3.7.2-A/B transfer position
 * and disposition bucket.
 */
export interface TransferPositionTraceRef {
  readonly transferId: TransferId;
  readonly manifestId: DispatchManifestId | null;
  readonly custodyPosition: CustodyPositionRef;
  readonly dispositionBucket: DispositionBucketKey | null;
}

/**
 * Pure canonical stock-location and custody traceability record.
 *
 * Uses P3.7.3-A `LocationId`, P3.6/P3.6.4 `MovementWarehouseAttribution`,
 * P3.7.3-B `CustodyAssignmentId`, and P3.7.2-B `ResponsibleCustodian` /
 * `CustodyRecordId` / `CustodyEvidenceRef` without duplicating any authority.
 */
export interface StockLocationCustodyRecord extends StockLocationCustodyNonClaims {
  readonly recordId: StockLocationCustodyRecordId;
  readonly tenantId: TenantId;
  readonly locationId: LocationId;
  /**
   * Required `{ mode: 'attributed', warehouseRef }` for warehouse-scoped nodes,
   * `{ mode: 'legacy_unassigned', warehouseRef: null }` for `legacy_unassigned`,
   * and `null` for non-warehouse locations (`in_transit`, `vehicle`).
   */
  readonly warehouseAttribution: MovementWarehouseAttribution | null;
  readonly position: StockPositionRef;
  /** Strictly positive base-10 scaled integer string (`QUANTITY_SCALE = 1000`). */
  readonly quantity: string;
  /** Strict calendar-validated ISO-8601 timestamp with timezone offset or `Z`. */
  readonly recordedAt: string;
  readonly recordedBy: ActorId;
  readonly custodyLink: CustodyTraceabilityLink | null;
  readonly transferTrace: TransferPositionTraceRef | null;
  /** Optional predecessor record ID forming a linear, acyclic traceability chain. */
  readonly priorRecordId: StockLocationCustodyRecordId | null;
}

/**
 * Validated, deeply frozen, deterministically sorted context snapshot resolving
 * stock-location custody records against a P3.7.3-A `LocationHierarchySnapshot`
 * and optional P3.7.3-B `CustodyAssignmentContextSnapshot`.
 */
export interface StockLocationCustodyContextSnapshot extends StockLocationCustodyNonClaims {
  readonly tenantId: TenantId | null;
  readonly records: readonly StockLocationCustodyRecord[];
  readonly activeRecordIds: readonly StockLocationCustodyRecordId[];
  readonly semanticKeys: readonly string[];
  /** Exact `BigInt` scaled totals across active leaf records keyed by JSON position tuple. */
  readonly totalQuantityByPositionKey: Readonly<Record<string, string>>;
  readonly locationHierarchy: LocationHierarchySnapshot;
  readonly custodyAssignmentContext: CustodyAssignmentContextSnapshot | null;
}

// ---------------------------------------------------------------------------
// Internal Strict Pure Helpers
// ---------------------------------------------------------------------------

const CONTROL_CHAR_PATTERN = /[\u0000-\u001F\u007F]/;
const MAX_ID_LENGTH = 128;
const STRICT_ISO_DATETIME_PATTERN =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,9})?(Z|([+-])(\d{2}):(\d{2}))$/;

const VALID_CUSTODY_STAGES = new Set<string>(Object.values(CustodyStage));
const VALID_DISPOSITION_BUCKETS = new Set<string>(DISPOSITION_BUCKET_KEYS);

const NON_CLAIM_KEYS = [
  'isPersisted',
  'isInventoryPosted',
  'isCryptographicallyImmutable',
  'grantsAccess',
  'establishesPhysicalHandover',
  'establishesSellableAvailability',
] as const;

const ALLOWED_POSITION_KEYS = new Set([
  'trackingMode',
  'tenantId',
  'productId',
  'baseUnitId',
  'batchId',
  'expiryDate',
]);

const ALLOWED_CUSTODY_LINK_KEYS = new Set([
  'custodyAssignmentId',
  'custodyRecordId',
  'custodyChainId',
  'custodyStage',
  'custodian',
  'vehicleRef',
  'evidenceRefs',
]);

const ALLOWED_TRANSFER_TRACE_KEYS = new Set([
  'transferId',
  'manifestId',
  'custodyPosition',
  'dispositionBucket',
]);

const ALLOWED_RECORD_KEYS = new Set([
  'recordId',
  'tenantId',
  'locationId',
  'warehouseAttribution',
  'position',
  'quantity',
  'recordedAt',
  'recordedBy',
  'custodyLink',
  'transferTrace',
  'priorRecordId',
  ...NON_CLAIM_KEYS,
]);

function fail(
  code: StockLocationCustodyErrorCode,
  message: string,
  details?: Readonly<Record<string, string | number | boolean | null>>,
): StockLocationCustodyValidationFailure {
  return details ? { valid: false, code, message, details } : { valid: false, code, message };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function assertAllowedKeys(
  obj: Record<string, unknown>,
  allowed: ReadonlySet<string>,
  label: string,
): StockLocationCustodyValidationFailure | null {
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) {
      return fail(
        StockLocationCustodyErrorCode.UnknownField,
        `Unexpected field "${key}" on ${label}.`,
        { field: key },
      );
    }
  }
  return null;
}

function validateStrictId(
  value: unknown,
  label: string,
  errorCode: StockLocationCustodyErrorCode = StockLocationCustodyErrorCode.InvalidIdentity,
): StockLocationCustodyValidationResult<string> {
  if (typeof value !== 'string') {
    return fail(errorCode, `${label} must be a non-empty string.`);
  }
  if (value.length === 0 || value.length > MAX_ID_LENGTH) {
    return fail(errorCode, `${label} must be between 1 and ${MAX_ID_LENGTH} characters.`);
  }
  if (value.trim() !== value || CONTROL_CHAR_PATTERN.test(value)) {
    return fail(
      errorCode,
      `${label} must not contain leading/trailing whitespace or control characters.`,
    );
  }
  return { valid: true, value };
}

function validateCanonicalId(
  value: unknown,
  label: string,
  errorCode: StockLocationCustodyErrorCode = StockLocationCustodyErrorCode.InvalidIdentity,
): StockLocationCustodyValidationResult<string> {
  const res = validateBatchIdentifierStrict(value, label);
  if (!res.valid) {
    return fail(errorCode, res.message, { field: label });
  }
  return { valid: true, value: res.value };
}

function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

function daysInMonth(year: number, month: number): number {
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
 * Strict calendar-validated ISO-8601 timestamp check (rejects impossible dates
 * such as `2026-02-31T08:00:00Z` and out-of-range timezone offsets such as `+25:00`).
 * Uses pure integer parsing without `Date.now()` or floating-point math.
 */
function validateStrictIsoTimestamp(
  value: unknown,
  label: string,
): StockLocationCustodyValidationResult<string> {
  if (typeof value !== 'string') {
    return fail(
      StockLocationCustodyErrorCode.InvalidTimestamp,
      `${label} must be a strict ISO-8601 timestamp string.`,
    );
  }
  const match = STRICT_ISO_DATETIME_PATTERN.exec(value);
  if (!match) {
    return fail(
      StockLocationCustodyErrorCode.InvalidTimestamp,
      `${label} must be a valid ISO-8601 timestamp with timezone offset or Z.`,
    );
  }
  const year = Number.parseInt(match[1], 10);
  const month = Number.parseInt(match[2], 10);
  const day = Number.parseInt(match[3], 10);
  const hour = Number.parseInt(match[4], 10);
  const minute = Number.parseInt(match[5], 10);
  const second = Number.parseInt(match[6], 10);

  if (month < 1 || month > 12 || day < 1 || day > daysInMonth(year, month)) {
    return fail(
      StockLocationCustodyErrorCode.InvalidTimestamp,
      `${label} contains an invalid calendar date.`,
    );
  }
  if (hour > 23 || minute > 59 || second > 59) {
    return fail(
      StockLocationCustodyErrorCode.InvalidTimestamp,
      `${label} contains an invalid time-of-day component.`,
    );
  }
  if (match[7] !== 'Z') {
    const offHour = Number.parseInt(match[9], 10);
    const offMin = Number.parseInt(match[10], 10);
    if (offHour > 23 || offMin > 59) {
      return fail(
        StockLocationCustodyErrorCode.InvalidTimestamp,
        `${label} contains an invalid timezone offset.`,
      );
    }
  }
  return { valid: true, value };
}

function validateNonClaims(
  raw: Record<string, unknown>,
  label: string,
): StockLocationCustodyValidationFailure | null {
  for (const key of NON_CLAIM_KEYS) {
    if (raw[key] !== false) {
      return fail(
        StockLocationCustodyErrorCode.AuthorityViolation,
        `${label}.${key} must be explicitly false in pure stock-location custody contracts.`,
        { field: key },
      );
    }
  }
  return null;
}

function freezeNonClaims(): StockLocationCustodyNonClaims {
  return {
    isPersisted: false,
    isInventoryPosted: false,
    isCryptographicallyImmutable: false,
    grantsAccess: false,
    establishesPhysicalHandover: false,
    establishesSellableAvailability: false,
  };
}

function mapCustodyFailure(
  code: CustodyErrorCode,
  message: string,
  details?: Readonly<Record<string, string | number | boolean | null>>,
): StockLocationCustodyValidationFailure {
  if (code === CustodyErrorCode.TenantMismatch) {
    return fail(StockLocationCustodyErrorCode.TenantMismatch, message, details);
  }
  if (code === CustodyErrorCode.VehicleIdentityConfusion) {
    return fail(StockLocationCustodyErrorCode.VehicleIdentityConfusion, message, details);
  }
  return fail(StockLocationCustodyErrorCode.InvalidCustodyLink, message, details);
}

function mapLocationFailure(
  code: LocationErrorCode,
  message: string,
): StockLocationCustodyValidationFailure {
  if (code === LocationErrorCode.TenantMismatch) {
    return fail(StockLocationCustodyErrorCode.TenantMismatch, message, {
      locationErrorCode: code,
    });
  }
  if (code === LocationErrorCode.LegacyIsolationViolation) {
    return fail(StockLocationCustodyErrorCode.LegacyIsolationViolation, message, {
      locationErrorCode: code,
    });
  }
  if (code === LocationErrorCode.WarehouseMismatch) {
    return fail(StockLocationCustodyErrorCode.WarehouseMismatch, message, {
      locationErrorCode: code,
    });
  }
  return fail(StockLocationCustodyErrorCode.InvalidLocation, message, {
    locationErrorCode: code,
  });
}

function parsePositiveQuantity(
  raw: unknown,
  fieldName: string,
): StockLocationCustodyValidationResult<ScaledQuantity> {
  const res = parseInventoryScaledQuantity(raw, { allowNegative: false, fieldName });
  if (!res.valid) {
    const code =
      res.code === InventoryErrorCode.QuantityOverflow
        ? StockLocationCustodyErrorCode.QuantityOverflow
        : StockLocationCustodyErrorCode.InvalidQuantity;
    return fail(code, res.message, { field: fieldName });
  }
  if (res.value <= 0n) {
    return fail(
      StockLocationCustodyErrorCode.InvalidQuantity,
      `${fieldName} must be strictly positive (> 0).`,
      { field: fieldName },
    );
  }
  return { valid: true, value: res.value };
}

function areCustodiansIdentical(a: ResponsibleCustodian, b: ResponsibleCustodian): boolean {
  if (
    a.kind !== b.kind ||
    (a.tenantId as string) !== (b.tenantId as string) ||
    (a.custodianRefId as string) !== (b.custodianRefId as string) ||
    (a.actorId as string) !== (b.actorId as string) ||
    a.displayName !== b.displayName
  ) {
    return false;
  }
  if (a.kind === 'assigned_driver' && b.kind === 'assigned_driver') {
    return a.driverAssignmentRef === b.driverAssignmentRef;
  }
  if (
    a.kind === 'authorized_operational_custodian' &&
    b.kind === 'authorized_operational_custodian'
  ) {
    return a.authorityRef === b.authorityRef;
  }
  return true;
}

function areVehicleRefsIdentical(
  a: VehicleCustodyReference | null,
  b: VehicleCustodyReference | null,
): boolean {
  if (a === null || b === null) return a === b;
  return (
    (a.tenantId as string) === (b.tenantId as string) &&
    (a.vehicleRefId as string) === (b.vehicleRefId as string) &&
    a.vehicleCode === b.vehicleCode
  );
}

/** Deterministic collision-safe JSON tuple key for stock aggregation at a location. */
export function buildStockLocationPositionKey(record: StockLocationCustodyRecord): string {
  return JSON.stringify([
    record.tenantId,
    record.locationId,
    record.position.productId,
    record.position.baseUnitId,
    record.position.trackingMode,
    record.position.batchId,
  ]);
}

function buildRecordSemanticKey(r: StockLocationCustodyRecord): string {
  return JSON.stringify([
    r.tenantId,
    r.locationId,
    r.position.productId,
    r.position.baseUnitId,
    r.position.trackingMode,
    r.position.batchId,
    r.position.expiryDate,
    r.custodyLink ? r.custodyLink.custodyAssignmentId : null,
    r.custodyLink ? r.custodyLink.custodyRecordId : null,
    r.custodyLink ? r.custodyLink.custodyChainId : null,
    r.custodyLink ? r.custodyLink.custodyStage : null,
    r.custodyLink ? buildCustodyIdentityKey(r.custodyLink.custodian) : null,
    r.transferTrace ? r.transferTrace.transferId : null,
    r.transferTrace ? r.transferTrace.custodyPosition.allocationId : null,
    r.transferTrace ? r.transferTrace.dispositionBucket : null,
    r.recordedAt,
    r.quantity,
  ]);
}

/**
 * Pure adapter returning a canonical P3.6 `InventoryPositionIdentity` for a
 * warehouse-attributed record, or `null` for non-warehouse / legacy records.
 */
export function toInventoryPositionIdentity(
  record: StockLocationCustodyRecord,
): StockLocationCustodyValidationResult<InventoryPositionIdentity | null> {
  if (
    record.warehouseAttribution === null ||
    record.warehouseAttribution.mode !== 'attributed'
  ) {
    return { valid: true, value: null };
  }
  const res = validateInventoryPositionIdentity({
    trackingMode: record.position.trackingMode,
    tenantId: record.tenantId,
    warehouseId: record.warehouseAttribution.warehouseRef.warehouseId,
    productId: record.position.productId,
    batchId: record.position.batchId,
  });
  if (!res.valid) {
    return fail(StockLocationCustodyErrorCode.InvalidPosition, res.message);
  }
  return { valid: true, value: res.value };
}

function validateCustodyLink(
  raw: unknown,
  tenantId: TenantId,
): StockLocationCustodyValidationResult<CustodyTraceabilityLink> {
  if (!isPlainObject(raw)) {
    return fail(
      StockLocationCustodyErrorCode.InvalidCustodyLink,
      'custodyLink must be a plain object or null.',
    );
  }
  const unknownErr = assertAllowedKeys(raw, ALLOWED_CUSTODY_LINK_KEYS, 'CustodyTraceabilityLink');
  if (unknownErr) return unknownErr;

  const assignIdRes = validateStrictId(
    raw.custodyAssignmentId,
    'custodyLink.custodyAssignmentId',
  );
  if (!assignIdRes.valid) return assignIdRes;

  let custodyRecordId: CustodyRecordId | null = null;
  if (raw.custodyRecordId !== null) {
    const recRes = validateCanonicalId(
      raw.custodyRecordId,
      'custodyLink.custodyRecordId',
      StockLocationCustodyErrorCode.InvalidCustodyLink,
    );
    if (!recRes.valid) return recRes;
    custodyRecordId = recRes.value as CustodyRecordId;
  }

  let custodyChainId: CustodyChainId | null = null;
  if (raw.custodyChainId !== null) {
    const chainRes = validateCanonicalId(
      raw.custodyChainId,
      'custodyLink.custodyChainId',
      StockLocationCustodyErrorCode.InvalidCustodyLink,
    );
    if (!chainRes.valid) return chainRes;
    custodyChainId = chainRes.value as CustodyChainId;
  }

  if ((custodyRecordId === null) !== (custodyChainId === null)) {
    return fail(
      StockLocationCustodyErrorCode.InvalidCustodyLink,
      'custodyLink.custodyRecordId and custodyLink.custodyChainId must either both be provided or both be null.',
    );
  }

  let custodyStage: CustodyStage | null = null;
  if (raw.custodyStage !== null) {
    if (typeof raw.custodyStage !== 'string' || !VALID_CUSTODY_STAGES.has(raw.custodyStage)) {
      return fail(
        StockLocationCustodyErrorCode.UnsupportedCombination,
        `Unsupported custodyLink.custodyStage "${String(raw.custodyStage)}".`,
      );
    }
    custodyStage = raw.custodyStage as CustodyStage;
  }

  const custRes = validateResponsibleCustodian(raw.custodian, tenantId);
  if (!custRes.valid) {
    return mapCustodyFailure(custRes.code, custRes.message, custRes.details);
  }
  const custodian = custRes.value;

  let vehicleRef: VehicleCustodyReference | null = null;
  if (raw.vehicleRef !== null) {
    const vehRes = validateVehicleCustodyReference(raw.vehicleRef, tenantId);
    if (!vehRes.valid) {
      return mapCustodyFailure(vehRes.code, vehRes.message, vehRes.details);
    }
    if (
      (vehRes.value.vehicleRefId as string) === (custodian.custodianRefId as string) ||
      (vehRes.value.vehicleRefId as string) === (custodian.actorId as string)
    ) {
      return fail(
        StockLocationCustodyErrorCode.VehicleIdentityConfusion,
        'Vehicle identity must remain distinct from the responsible custodian identity.',
      );
    }
    vehicleRef = vehRes.value;
  }

  if (!Array.isArray(raw.evidenceRefs)) {
    return fail(
      StockLocationCustodyErrorCode.InvalidCustodyLink,
      'custodyLink.evidenceRefs must be an array.',
    );
  }
  const seenEvidence = new Set<string>();
  const evidenceRefs: CustodyEvidenceRef[] = [];
  for (let i = 0; i < raw.evidenceRefs.length; i += 1) {
    const evRes = validateCustodyEvidenceRef(raw.evidenceRefs[i]);
    if (!evRes.valid) {
      return mapCustodyFailure(evRes.code, `evidenceRefs[${i}]: ${evRes.message}`, evRes.details);
    }
    const evId = evRes.value.evidenceId as string;
    if (seenEvidence.has(evId)) {
      return fail(
        StockLocationCustodyErrorCode.DuplicateEvidenceId,
        `Duplicate evidenceId "${evId}" in custodyLink.evidenceRefs.`,
        { evidenceId: evId },
      );
    }
    seenEvidence.add(evId);
    evidenceRefs.push(evRes.value);
  }
  evidenceRefs.sort((a, b) => (a.evidenceId as string).localeCompare(b.evidenceId as string));

  return {
    valid: true,
    value: Object.freeze({
      custodyAssignmentId: assignIdRes.value as CustodyAssignmentId,
      custodyRecordId,
      custodyChainId,
      custodyStage,
      custodian,
      vehicleRef,
      evidenceRefs: Object.freeze(evidenceRefs),
    }),
  };
}

function validateTransferTrace(
  raw: unknown,
  position: StockPositionRef,
): StockLocationCustodyValidationResult<TransferPositionTraceRef> {
  if (!isPlainObject(raw)) {
    return fail(
      StockLocationCustodyErrorCode.ValidationError,
      'transferTrace must be a plain object or null.',
    );
  }
  const unknownErr = assertAllowedKeys(
    raw,
    ALLOWED_TRANSFER_TRACE_KEYS,
    'TransferPositionTraceRef',
  );
  if (unknownErr) return unknownErr;

  const transferIdRes = validateCanonicalId(raw.transferId, 'transferTrace.transferId');
  if (!transferIdRes.valid) return transferIdRes;

  let manifestId: DispatchManifestId | null = null;
  if (raw.manifestId !== null) {
    const manRes = validateCanonicalId(raw.manifestId, 'transferTrace.manifestId');
    if (!manRes.valid) return manRes;
    manifestId = manRes.value as DispatchManifestId;
  }

  const posRes = validateCustodyPositionRef(raw.custodyPosition);
  if (!posRes.valid) {
    return fail(StockLocationCustodyErrorCode.InvalidPosition, posRes.message, {
      custodyErrorCode: posRes.code,
    });
  }
  const cp = posRes.value;
  if (
    cp.trackingMode !== position.trackingMode ||
    (cp.productId as string) !== (position.productId as string) ||
    (cp.baseUnitId as string) !== (position.baseUnitId as string) ||
    (cp.batchId as string | null) !== (position.batchId as string | null) ||
    cp.expiryDate !== position.expiryDate
  ) {
    return fail(
      StockLocationCustodyErrorCode.PositionConflict,
      'transferTrace.custodyPosition does not match record.position.',
    );
  }

  let dispositionBucket: DispositionBucketKey | null = null;
  if (raw.dispositionBucket !== null) {
    if (
      typeof raw.dispositionBucket !== 'string' ||
      !VALID_DISPOSITION_BUCKETS.has(raw.dispositionBucket)
    ) {
      return fail(
        StockLocationCustodyErrorCode.UnsupportedCombination,
        `Unsupported transferTrace.dispositionBucket "${String(raw.dispositionBucket)}".`,
      );
    }
    dispositionBucket = raw.dispositionBucket as DispositionBucketKey;
  }

  return {
    valid: true,
    value: Object.freeze({
      transferId: transferIdRes.value as TransferId,
      manifestId,
      custodyPosition: cp,
      dispositionBucket,
    }),
  };
}

function validateLocationAlignment(
  record: StockLocationCustodyRecord,
  node: LocationHierarchyNode,
): StockLocationCustodyValidationFailure | null {
  if ((record.tenantId as string) !== (node.tenantId as string)) {
    return fail(
      StockLocationCustodyErrorCode.TenantMismatch,
      `Record "${record.recordId}" tenantId does not match location "${node.locationId}" tenantId.`,
    );
  }

  if (node.locationType === LocationType.LegacyUnassigned) {
    if (
      record.warehouseAttribution === null ||
      record.warehouseAttribution.mode !== 'legacy_unassigned'
    ) {
      return fail(
        StockLocationCustodyErrorCode.LegacyIsolationViolation,
        `Record "${record.recordId}" at legacy_unassigned location "${node.locationId}" must use warehouseAttribution.mode "legacy_unassigned".`,
      );
    }
    if (record.custodyLink !== null) {
      return fail(
        StockLocationCustodyErrorCode.LegacyIsolationViolation,
        `Record "${record.recordId}" at legacy_unassigned location "${node.locationId}" cannot carry a custodyLink.`,
      );
    }
    if (record.transferTrace !== null) {
      return fail(
        StockLocationCustodyErrorCode.LegacyIsolationViolation,
        `Record "${record.recordId}" at legacy_unassigned location "${node.locationId}" cannot carry a transferTrace.`,
      );
    }
    return null;
  }

  const owningWhId = getOwningWarehouseId(node);
  if (owningWhId !== null) {
    if (
      record.warehouseAttribution === null ||
      record.warehouseAttribution.mode !== 'attributed'
    ) {
      return fail(
        StockLocationCustodyErrorCode.WarehouseMismatch,
        `Record "${record.recordId}" at warehouse-scoped location "${node.locationId}" requires attributed warehouseAttribution.`,
      );
    }
    if (
      (record.warehouseAttribution.warehouseRef.tenantId as string) !==
        (node.tenantId as string) ||
      (record.warehouseAttribution.warehouseRef.warehouseId as string) !== (owningWhId as string)
    ) {
      return fail(
        StockLocationCustodyErrorCode.WarehouseMismatch,
        `Record "${record.recordId}" warehouseAttribution does not match owning warehouse of location "${node.locationId}".`,
      );
    }
  } else if (record.warehouseAttribution !== null) {
    return fail(
      StockLocationCustodyErrorCode.WarehouseMismatch,
      `Record "${record.recordId}" at non-warehouse location "${node.locationId}" (${node.locationType}) must have warehouseAttribution: null.`,
    );
  }

  if (
    node.locationType === LocationType.InTransit &&
    record.transferTrace !== null &&
    record.transferTrace.manifestId !== null &&
    (record.transferTrace.manifestId as string) !== (node.manifestId as string)
  ) {
    return fail(
      StockLocationCustodyErrorCode.UnsupportedCombination,
      `Record "${record.recordId}" transferTrace.manifestId does not match in_transit location "${node.locationId}" manifestId.`,
    );
  }

  if (record.custodyLink !== null) {
    if (node.locationType === LocationType.Vehicle) {
      if (record.custodyLink.vehicleRef === null) {
        return fail(
          StockLocationCustodyErrorCode.VehicleIdentityConfusion,
          `Record "${record.recordId}" at vehicle location "${node.locationId}" requires a matching separate custodyLink.vehicleRef.`,
        );
      }
      if (
        (record.custodyLink.vehicleRef.tenantId as string) !== (node.tenantId as string) ||
        (record.custodyLink.vehicleRef.vehicleRefId as string) !== (node.vehicleRefId as string) ||
        record.custodyLink.vehicleRef.vehicleCode !== node.vehicleCode
      ) {
        return fail(
          StockLocationCustodyErrorCode.VehicleIdentityConfusion,
          `Record "${record.recordId}" custodyLink.vehicleRef does not match vehicle location "${node.locationId}".`,
        );
      }
    }

    if (record.custodyLink.custodyStage !== null) {
      // Gate with VALID_CUSTODY_STAGES before delegating to P3.7.3-B helper (OBS-BR-02).
      if (!VALID_CUSTODY_STAGES.has(record.custodyLink.custodyStage)) {
        return fail(
          StockLocationCustodyErrorCode.UnsupportedCombination,
          `Unsupported custodyStage "${record.custodyLink.custodyStage}".`,
        );
      }
      const allowedTypes = deriveAllowedLocationTypesForCustodyStage(
        record.custodyLink.custodyStage,
      );
      if (!allowedTypes.includes(node.locationType)) {
        return fail(
          StockLocationCustodyErrorCode.UnsupportedCombination,
          `CustodyStage "${record.custodyLink.custodyStage}" is incompatible with location type "${node.locationType}" per CUSTODY_TRANSITION_MATRIX.`,
          { custodyStage: record.custodyLink.custodyStage, locationType: node.locationType },
        );
      }
    }
  }

  return null;
}

function validateCustodyAssignmentAlignment(
  record: StockLocationCustodyRecord,
  assignment: CustodyAssignmentRecord,
): StockLocationCustodyValidationFailure | null {
  const link = record.custodyLink;
  if (link === null) return null;

  if ((assignment.tenantId as string) !== (record.tenantId as string)) {
    return fail(
      StockLocationCustodyErrorCode.TenantMismatch,
      `Record "${record.recordId}" tenantId does not match custodyAssignment "${assignment.assignmentId}" tenantId.`,
    );
  }
  if ((assignment.locationId as string) !== (record.locationId as string)) {
    return fail(
      StockLocationCustodyErrorCode.CustodyAssignmentMismatch,
      `Record "${record.recordId}" locationId does not match custodyAssignment "${assignment.assignmentId}" locationId.`,
    );
  }
  if (!areCustodiansIdentical(assignment.custodian, link.custodian)) {
    return fail(
      StockLocationCustodyErrorCode.CustodyAssignmentMismatch,
      `Record "${record.recordId}" custodian does not match custodyAssignment "${assignment.assignmentId}".`,
    );
  }
  if (!areVehicleRefsIdentical(assignment.vehicleRef, link.vehicleRef)) {
    return fail(
      StockLocationCustodyErrorCode.VehicleIdentityConfusion,
      `Record "${record.recordId}" vehicleRef does not match custodyAssignment "${assignment.assignmentId}".`,
    );
  }
  if (
    link.custodyStage !== null &&
    assignment.custodyStage !== null &&
    link.custodyStage !== assignment.custodyStage
  ) {
    return fail(
      StockLocationCustodyErrorCode.CustodyAssignmentMismatch,
      `Record "${record.recordId}" custodyStage "${link.custodyStage}" conflicts with custodyAssignment "${assignment.assignmentId}" stage "${assignment.custodyStage}".`,
    );
  }
  return null;
}

// ---------------------------------------------------------------------------
// Public Pure Validators
// ---------------------------------------------------------------------------

/** Validates a discriminated `StockPositionRef` strictly and returns a frozen copy. */
export function validateStockPositionRef(
  raw: unknown,
  expectedTenantId?: TenantId,
): StockLocationCustodyValidationResult<StockPositionRef> {
  if (!isPlainObject(raw)) {
    return fail(
      StockLocationCustodyErrorCode.InvalidPosition,
      'StockPositionRef must be a plain object.',
    );
  }
  const unknownErr = assertAllowedKeys(raw, ALLOWED_POSITION_KEYS, 'StockPositionRef');
  if (unknownErr) return unknownErr;

  const tenantRes = validateCanonicalId(
    raw.tenantId,
    'position.tenantId',
    StockLocationCustodyErrorCode.InvalidPosition,
  );
  if (!tenantRes.valid) return tenantRes;
  const tenantId = tenantRes.value as TenantId;

  if (expectedTenantId !== undefined && (tenantId as string) !== (expectedTenantId as string)) {
    return fail(
      StockLocationCustodyErrorCode.TenantMismatch,
      'position.tenantId does not match expected tenant.',
    );
  }

  const prodRes = validateCanonicalId(
    raw.productId,
    'position.productId',
    StockLocationCustodyErrorCode.InvalidPosition,
  );
  if (!prodRes.valid) return prodRes;

  const unitRes = validateCanonicalId(
    raw.baseUnitId,
    'position.baseUnitId',
    StockLocationCustodyErrorCode.InvalidPosition,
  );
  if (!unitRes.valid) return unitRes;

  if (raw.trackingMode === 'batch_tracked') {
    const batchRes = validateCanonicalId(
      raw.batchId,
      'position.batchId',
      StockLocationCustodyErrorCode.InvalidPosition,
    );
    if (!batchRes.valid) return batchRes;

    let expiryDate: string | null = null;
    if (raw.expiryDate !== null) {
      const expRes = validateIsoDateOnly(raw.expiryDate, 'position.expiryDate');
      if (!expRes.valid) {
        return fail(StockLocationCustodyErrorCode.InvalidPosition, expRes.message);
      }
      expiryDate = expRes.value;
    }

    return {
      valid: true,
      value: Object.freeze({
        trackingMode: 'batch_tracked',
        tenantId,
        productId: prodRes.value as ProductId,
        baseUnitId: unitRes.value as UnitId,
        batchId: batchRes.value as BatchId,
        expiryDate,
      }),
    };
  }

  if (raw.trackingMode === 'non_batch') {
    if (raw.batchId !== null || raw.expiryDate !== null) {
      return fail(
        StockLocationCustodyErrorCode.InvalidPosition,
        'non_batch StockPositionRef requires batchId: null and expiryDate: null.',
      );
    }
    return {
      valid: true,
      value: Object.freeze({
        trackingMode: 'non_batch',
        tenantId,
        productId: prodRes.value as ProductId,
        baseUnitId: unitRes.value as UnitId,
        batchId: null,
        expiryDate: null,
      }),
    };
  }

  return fail(
    StockLocationCustodyErrorCode.InvalidPosition,
    'position.trackingMode must be "batch_tracked" or "non_batch".',
  );
}

/**
 * Validates a single `StockLocationCustodyRecord` structurally and returns a
 * deeply frozen copy. Optionally verifies alignment against a supplied P3.7.3-A
 * `LocationHierarchyNode` and/or P3.7.3-B `CustodyAssignmentRecord`.
 */
export function validateStockLocationCustodyRecord(
  raw: unknown,
  options?: {
    readonly expectedTenantId?: TenantId;
    readonly locationNode?: unknown;
    readonly custodyAssignment?: unknown;
  },
): StockLocationCustodyValidationResult<StockLocationCustodyRecord> {
  if (!isPlainObject(raw)) {
    return fail(
      StockLocationCustodyErrorCode.ValidationError,
      'StockLocationCustodyRecord must be a plain object.',
    );
  }
  const unknownErr = assertAllowedKeys(raw, ALLOWED_RECORD_KEYS, 'StockLocationCustodyRecord');
  if (unknownErr) return unknownErr;

  const idRes = validateStrictId(raw.recordId, 'recordId');
  if (!idRes.valid) return idRes;
  const recordId = asStockLocationCustodyRecordId(idRes.value);

  const tenantRes = validateCanonicalId(raw.tenantId, 'tenantId');
  if (!tenantRes.valid) return tenantRes;
  const tenantId = tenantRes.value as TenantId;

  if (
    options?.expectedTenantId !== undefined &&
    (tenantId as string) !== (options.expectedTenantId as string)
  ) {
    return fail(
      StockLocationCustodyErrorCode.TenantMismatch,
      `Record "${recordId}" tenantId does not match expected tenant.`,
    );
  }

  const nonClaimErr = validateNonClaims(raw, `StockLocationCustodyRecord(${recordId})`);
  if (nonClaimErr) return nonClaimErr;

  const locIdRes = validateStrictId(
    raw.locationId,
    'locationId',
    StockLocationCustodyErrorCode.InvalidLocation,
  );
  if (!locIdRes.valid) return locIdRes;
  const locationId = locIdRes.value as LocationId;

  let priorRecordId: StockLocationCustodyRecordId | null = null;
  if (raw.priorRecordId !== null) {
    const priorRes = validateStrictId(raw.priorRecordId, 'priorRecordId');
    if (!priorRes.valid) return priorRes;
    if (priorRes.value === (recordId as string)) {
      return fail(
        StockLocationCustodyErrorCode.RecordCycle,
        `Record "${recordId}" cannot reference itself as priorRecordId.`,
      );
    }
    priorRecordId = asStockLocationCustodyRecordId(priorRes.value);
  }

  let warehouseAttribution: MovementWarehouseAttribution | null = null;
  if (raw.warehouseAttribution !== null) {
    const attrRes = validateMovementWarehouseAttribution(
      raw.warehouseAttribution,
      tenantId,
      'warehouseAttribution',
    );
    if (!attrRes.valid) {
      const code =
        attrRes.code === InventoryErrorCode.TenantMismatch
          ? StockLocationCustodyErrorCode.TenantMismatch
          : StockLocationCustodyErrorCode.WarehouseMismatch;
      return fail(code, attrRes.message);
    }
    warehouseAttribution = attrRes.value;
  }

  const posRes = validateStockPositionRef(raw.position, tenantId);
  if (!posRes.valid) return posRes;
  const position = posRes.value;

  const qtyRes = parsePositiveQuantity(raw.quantity, 'quantity');
  if (!qtyRes.valid) return qtyRes;

  const atRes = validateStrictIsoTimestamp(raw.recordedAt, 'recordedAt');
  if (!atRes.valid) return atRes;

  const byRes = validateCanonicalId(raw.recordedBy, 'recordedBy');
  if (!byRes.valid) return byRes;

  let custodyLink: CustodyTraceabilityLink | null = null;
  if (raw.custodyLink !== null) {
    const linkRes = validateCustodyLink(raw.custodyLink, tenantId);
    if (!linkRes.valid) return linkRes;
    custodyLink = linkRes.value;
  }

  let transferTrace: TransferPositionTraceRef | null = null;
  if (raw.transferTrace !== null) {
    const trRes = validateTransferTrace(raw.transferTrace, position);
    if (!trRes.valid) return trRes;
    transferTrace = trRes.value;
  }

  const record: StockLocationCustodyRecord = Object.freeze({
    recordId,
    tenantId,
    locationId,
    warehouseAttribution,
    position,
    quantity: serializeScaledQuantity(qtyRes.value),
    recordedAt: atRes.value,
    recordedBy: byRes.value as ActorId,
    custodyLink,
    transferTrace,
    priorRecordId,
    ...freezeNonClaims(),
  });

  if (options?.locationNode !== undefined) {
    const locRes = validateLocationNode(options.locationNode, tenantId);
    if (!locRes.valid) {
      return mapLocationFailure(locRes.code, locRes.message);
    }
    if ((locRes.value.locationId as string) !== (locationId as string)) {
      return fail(
        StockLocationCustodyErrorCode.MissingLocationReference,
        `Record "${recordId}" locationId "${locationId}" does not match supplied locationNode "${locRes.value.locationId}".`,
      );
    }
    const alignErr = validateLocationAlignment(record, locRes.value);
    if (alignErr) return alignErr;
  }

  if (options?.custodyAssignment !== undefined) {
    const asgRes = validateCustodyAssignment(options.custodyAssignment, {
      expectedTenantId: tenantId,
    });
    if (!asgRes.valid) {
      const code =
        asgRes.code === 'CUSTODY_ASSIGNMENT_TENANT_MISMATCH'
          ? StockLocationCustodyErrorCode.TenantMismatch
          : asgRes.code === 'CUSTODY_ASSIGNMENT_VEHICLE_IDENTITY_CONFUSION'
            ? StockLocationCustodyErrorCode.VehicleIdentityConfusion
            : StockLocationCustodyErrorCode.CustodyAssignmentMismatch;
      return fail(code, asgRes.message, { assignmentErrorCode: asgRes.code });
    }
    if (custodyLink === null) {
      return fail(
        StockLocationCustodyErrorCode.CustodyAssignmentMismatch,
        `Record "${recordId}" supplied a custodyAssignment option but has custodyLink: null.`,
      );
    }
    if ((asgRes.value.assignmentId as string) !== (custodyLink.custodyAssignmentId as string)) {
      return fail(
        StockLocationCustodyErrorCode.CustodyAssignmentMismatch,
        `Record "${recordId}" custodyLink.custodyAssignmentId does not match supplied custodyAssignment "${asgRes.value.assignmentId}".`,
      );
    }
    const asgErr = validateCustodyAssignmentAlignment(record, asgRes.value);
    if (asgErr) return asgErr;
  }

  return { valid: true, value: record };
}

/**
 * Deterministically validates a complete context of stock-location custody
 * records against a P3.7.3-A location hierarchy and an optional P3.7.3-B
 * custody assignment context.
 *
 * Returns a deeply frozen, input-order-independent snapshot. Never mutates inputs.
 */
export function validateStockLocationCustodyContext(
  rawRecords: unknown,
  rawLocationNodes: unknown,
  options?: {
    readonly expectedTenantId?: TenantId;
    readonly rawCustodyAssignments?: unknown;
  },
): StockLocationCustodyValidationResult<StockLocationCustodyContextSnapshot> {
  if (!Array.isArray(rawRecords)) {
    return fail(
      StockLocationCustodyErrorCode.ValidationError,
      'Stock location custody records input must be an array.',
    );
  }

  const expectedTenantId = options?.expectedTenantId;
  const hierarchyRes = validateLocationHierarchy(rawLocationNodes, expectedTenantId);
  if (!hierarchyRes.valid) {
    return mapLocationFailure(hierarchyRes.code, `Location hierarchy invalid: ${hierarchyRes.message}`);
  }
  const hierarchy = hierarchyRes.value;
  const locationById = new Map<string, LocationHierarchyNode>();
  for (const node of hierarchy.nodes) {
    locationById.set(node.locationId as string, node);
  }

  let assignmentContext: CustodyAssignmentContextSnapshot | null = null;
  const assignmentById = new Map<string, CustodyAssignmentRecord>();
  if (options?.rawCustodyAssignments !== undefined) {
    const asgCtxRes = validateCustodyAssignmentContext(
      options.rawCustodyAssignments,
      rawLocationNodes,
      expectedTenantId,
    );
    if (!asgCtxRes.valid) {
      const code =
        asgCtxRes.code === 'CUSTODY_ASSIGNMENT_TENANT_MISMATCH'
          ? StockLocationCustodyErrorCode.TenantMismatch
          : asgCtxRes.code === 'CUSTODY_ASSIGNMENT_VEHICLE_IDENTITY_CONFUSION'
            ? StockLocationCustodyErrorCode.VehicleIdentityConfusion
            : StockLocationCustodyErrorCode.CustodyAssignmentMismatch;
      return fail(code, `Custody assignment context invalid: ${asgCtxRes.message}`, {
        assignmentErrorCode: asgCtxRes.code,
      });
    }
    assignmentContext = asgCtxRes.value;
    for (const a of assignmentContext.assignments) {
      assignmentById.set(a.assignmentId as string, a);
    }
  }

  const recordById = new Map<string, StockLocationCustodyRecord>();
  const semanticOwner = new Map<string, string>();
  const productTrackingMode = new Map<string, 'batch_tracked' | 'non_batch'>();
  const batchExpiryByKey = new Map<string, string | null>();
  const validated: StockLocationCustodyRecord[] = [];

  for (let i = 0; i < rawRecords.length; i += 1) {
    const res = validateStockLocationCustodyRecord(rawRecords[i], { expectedTenantId });
    if (!res.valid) {
      return fail(res.code, `records[${i}]: ${res.message}`, res.details);
    }
    const r = res.value;
    const idKey = r.recordId as string;

    if (recordById.has(idKey)) {
      return fail(
        StockLocationCustodyErrorCode.DuplicateRecordId,
        `Duplicate recordId "${idKey}" in validation context.`,
        { recordId: idKey },
      );
    }
    recordById.set(idKey, r);

    const locNode = locationById.get(r.locationId as string);
    if (!locNode) {
      return fail(
        StockLocationCustodyErrorCode.MissingLocationReference,
        `Record "${idKey}" references missing locationId "${r.locationId}".`,
        { recordId: idKey, locationId: r.locationId },
      );
    }
    const locErr = validateLocationAlignment(r, locNode);
    if (locErr) return locErr;

    if (r.custodyLink !== null && assignmentContext !== null) {
      const asg = assignmentById.get(r.custodyLink.custodyAssignmentId as string);
      if (!asg) {
        return fail(
          StockLocationCustodyErrorCode.MissingCustodyReference,
          `Record "${idKey}" references missing custodyAssignmentId "${r.custodyLink.custodyAssignmentId}".`,
          { recordId: idKey, custodyAssignmentId: r.custodyLink.custodyAssignmentId },
        );
      }
      const asgErr = validateCustodyAssignmentAlignment(r, asg);
      if (asgErr) return asgErr;
    }

    // Detect conflicting trackingMode for same (tenantId, productId).
    const prodKey = JSON.stringify([r.tenantId, r.position.productId]);
    const prevMode = productTrackingMode.get(prodKey);
    if (prevMode !== undefined && prevMode !== r.position.trackingMode) {
      return fail(
        StockLocationCustodyErrorCode.PositionConflict,
        `Conflicting trackingMode for product "${r.position.productId}" within tenant "${r.tenantId}".`,
        { productId: r.position.productId },
      );
    }
    productTrackingMode.set(prodKey, r.position.trackingMode);

    // Detect conflicting expiryDate for same (tenantId, productId, batchId).
    if (r.position.trackingMode === 'batch_tracked') {
      const batchKey = JSON.stringify([r.tenantId, r.position.productId, r.position.batchId]);
      if (batchExpiryByKey.has(batchKey)) {
        if (batchExpiryByKey.get(batchKey) !== r.position.expiryDate) {
          return fail(
            StockLocationCustodyErrorCode.PositionConflict,
            `Conflicting expiryDate for batch "${r.position.batchId}" of product "${r.position.productId}" within tenant "${r.tenantId}".`,
            { productId: r.position.productId, batchId: r.position.batchId },
          );
        }
      } else {
        batchExpiryByKey.set(batchKey, r.position.expiryDate);
      }
    }

    const semKey = buildRecordSemanticKey(r);
    const existingSemOwner = semanticOwner.get(semKey);
    if (existingSemOwner !== undefined) {
      return fail(
        StockLocationCustodyErrorCode.DuplicateRecord,
        `Duplicate stock-location custody record between "${existingSemOwner}" and "${idKey}".`,
        { existingRecordId: existingSemOwner, recordId: idKey },
      );
    }
    semanticOwner.set(semKey, idKey);
    validated.push(r);
  }

  // Validate priorRecordId references, tenant match, and linear chain (no forks).
  const supersededIds = new Set<string>();
  const successorByPriorId = new Map<string, string>();
  for (const r of validated) {
    if (r.priorRecordId === null) continue;
    const priorKey = r.priorRecordId as string;
    const prior = recordById.get(priorKey);
    if (!prior) {
      return fail(
        StockLocationCustodyErrorCode.MissingRecordReference,
        `Record "${r.recordId}" references missing priorRecordId "${priorKey}".`,
        { recordId: r.recordId, priorRecordId: priorKey },
      );
    }
    if ((prior.tenantId as string) !== (r.tenantId as string)) {
      return fail(
        StockLocationCustodyErrorCode.TenantMismatch,
        `Record "${r.recordId}" priorRecordId "${priorKey}" belongs to a different tenant.`,
      );
    }
    const existingSuccessor = successorByPriorId.get(priorKey);
    if (existingSuccessor !== undefined) {
      return fail(
        StockLocationCustodyErrorCode.RecordConflict,
        `Branching record fork: both "${existingSuccessor}" and "${r.recordId}" reference priorRecordId "${priorKey}".`,
        { priorRecordId: priorKey },
      );
    }
    successorByPriorId.set(priorKey, r.recordId as string);
    supersededIds.add(priorKey);
  }

  // Iterative 3-color cycle detection over priorRecordId links.
  const visitState = new Map<string, 'visiting' | 'visited'>();
  for (const r of validated) {
    const startId = r.recordId as string;
    if (visitState.get(startId) === 'visited') continue;
    const trail: string[] = [];
    let curId: string | null = startId;
    while (curId !== null) {
      const st = visitState.get(curId);
      if (st === 'visited') break;
      if (st === 'visiting') {
        return fail(
          StockLocationCustodyErrorCode.RecordCycle,
          `Cycle detected in priorRecordId chain involving "${curId}".`,
          { recordId: curId },
        );
      }
      visitState.set(curId, 'visiting');
      trail.push(curId);
      const cur = recordById.get(curId);
      curId = cur && cur.priorRecordId !== null ? (cur.priorRecordId as string) : null;
    }
    for (const id of trail) visitState.set(id, 'visited');
  }

  // Exact BigInt sums across active leaf records only.
  const activeRecords = validated.filter((r) => !supersededIds.has(r.recordId as string));
  const totalsMap = new Map<string, ScaledQuantity>();
  for (const r of activeRecords) {
    const qtyRes = parsePositiveQuantity(r.quantity, 'quantity');
    if (!qtyRes.valid) return qtyRes;
    const posKey = buildStockLocationPositionKey(r);
    const prev = totalsMap.get(posKey);
    const next = prev !== undefined ? addQuantity(prev, qtyRes.value) : qtyRes.value;
    if (next > MAX_INVENTORY_SCALED_QUANTITY || next < -MAX_INVENTORY_SCALED_QUANTITY) {
      return fail(
        StockLocationCustodyErrorCode.QuantityOverflow,
        `Aggregated quantity for position "${posKey}" exceeds supported 64-bit scaled range.`,
      );
    }
    totalsMap.set(posKey, next);
  }

  const frozenTotals: Record<string, string> = {};
  for (const key of [...totalsMap.keys()].sort((a, b) => a.localeCompare(b))) {
    frozenTotals[key] = serializeScaledQuantity(totalsMap.get(key)!);
  }

  const sortedRecords = [...validated].sort((a, b) =>
    (a.recordId as string).localeCompare(b.recordId as string),
  );
  const sortedActiveIds = activeRecords
    .map((r) => r.recordId)
    .sort((a, b) => (a as string).localeCompare(b as string));
  const sortedSemanticKeys = [...semanticOwner.keys()].sort((a, b) => a.localeCompare(b));

  const tenantSet = new Set(sortedRecords.map((r) => r.tenantId as string));
  const resolvedTenant: TenantId | null =
    expectedTenantId ?? (tenantSet.size === 1 ? sortedRecords[0].tenantId : hierarchy.tenantId);

  return {
    valid: true,
    value: Object.freeze({
      tenantId: resolvedTenant,
      records: Object.freeze(sortedRecords),
      activeRecordIds: Object.freeze(sortedActiveIds),
      semanticKeys: Object.freeze(sortedSemanticKeys),
      totalQuantityByPositionKey: Object.freeze(frozenTotals),
      locationHierarchy: hierarchy,
      custodyAssignmentContext: assignmentContext,
      ...freezeNonClaims(),
    }),
  };
}
