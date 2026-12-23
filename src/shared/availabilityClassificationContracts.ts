/**
 * Shared Pure, Deterministic Availability Classification Contracts
 * for DISTROVA Phase 2 (P3.7.3-D).
 *
 * DB-agnostic, isomorphic, strictly pure, read-only, deterministic, and
 * non-mutating.
 *
 * Composes existing canonical DISTROVA authorities without duplicating them:
 * - P3.7.3-C (`stockLocationCustodyRecords.ts`):
 *   `StockLocationCustodyContextSnapshot`, `StockLocationCustodyRecord`,
 *   `StockLocationCustodyRecordId`, `validateStockLocationCustodyContext`,
 *   `StockPositionRef`
 * - P3.7.3-B (`custodyAssignmentContracts.ts`):
 *   `CustodyAssignmentId`, `CustodyAssignmentRecord`
 * - P3.7.3-A (`locationContracts.ts`):
 *   `LocationId`, `LocationType`, `LocationHierarchyNode`,
 *   `getOwningWarehouseId`
 * - P3.7.2-B (`custodyContracts.ts`):
 *   `DispositionBucketKey`, `NON_SELLABLE_DISPOSITION_BUCKETS`
 * - P3.6 / P3.6.4 (`warehouse.ts`, `inventory.ts`):
 *   `WarehouseId`, `WarehouseLifecycleStatus`, `validateWarehouseId`,
 *   `InventoryPositionTrackingMode`, `StockBucket`,
 *   `MAX_INVENTORY_SCALED_QUANTITY`, `InventoryErrorCode`,
 *   `parseInventoryScaledQuantity`
 * - P3.5 (`inventoryReservation.ts`):
 *   `ReservationId`, `ReservationAllocationId`, `ReservationStatus`,
 *   `ReservationAllocationStatus`, `TERMINAL_RESERVATION_STATUSES`
 * - P3.4 (`batchInventory.ts`):
 *   `BatchId`, `BatchLifecycleStatus`, `BatchErrorCode`,
 *   `ExpiryBoundaryPolicy`, `ExpiryClassification`,
 *   `BatchProjectionCompletenessStatus`, `deriveExpiryClassification`,
 *   `resolveBusinessDateForTimezone`, `validateBatchIdentifierStrict`,
 *   `validateIsoDateOnly`
 * - Foundation (`quantity.ts`, `security.ts`):
 *   `ScaledQuantity`, `addQuantity`, `subtractQuantity`,
 *   `serializeScaledQuantity`, `TenantId`
 *
 * STRICT SCOPE BOUNDARIES (P3.7.3-D):
 * - Pure read-only availability classification contracts ONLY.
 * - Does NOT create a second availability planner, reservation authority,
 *   FEFO engine, stock ledger, location registry, or custody state machine.
 * - Does NOT perform DB, schema, migration, API, UI, RBAC, or posting work.
 * - Does NOT invent owner-policy defaults (expiry boundary, near-expiry days,
 *   mandatory custody link, deactivation rules, or legacy mapping).
 * - Does NOT silently claim upstream `OBS-CR-01` through `OBS-CR-04` are
 *   resolved in P3.7.3-C (tracked explicitly in
 *   `TRACKED_UPSTREAM_CR_OBSERVATIONS`).
 * - Preserves `WAREHOUSE_POSTING_DISABLED` and all existing governance guards.
 */

import {
  BatchErrorCode,
  BatchLifecycleStatus,
  deriveExpiryClassification,
  ExpiryBoundaryPolicy,
  ExpiryClassification,
  resolveBusinessDateForTimezone,
  validateBatchIdentifierStrict,
  validateIsoDateOnly,
  type BatchId,
  type BatchProjectionCompletenessStatus,
} from './batchInventory.ts';
import type { ProductId } from './catalogue.ts';
import type { UnitId } from './catalogueTaxonomy.ts';
import {
  NON_SELLABLE_DISPOSITION_BUCKETS,
  type DispositionBucketKey,
} from './custodyContracts.ts';
import {
  InventoryErrorCode,
  MAX_INVENTORY_SCALED_QUANTITY,
  parseInventoryScaledQuantity,
  StockBucket,
} from './inventory.ts';
import {
  getOwningWarehouseId,
  LocationType,
  type LocationHierarchyNode,
} from './locationContracts.ts';
import {
  addQuantity,
  asScaledQuantity,
  serializeScaledQuantity,
  subtractQuantity,
  type ScaledQuantity,
} from './quantity.ts';
import {
  ReservationAllocationStatus,
  ReservationStatus,
  TERMINAL_RESERVATION_STATUSES,
  type ReservationAllocationId,
  type ReservationId,
} from './inventoryReservation.ts';
import type { TenantId } from './security.ts';
import {
  validateStockLocationCustodyContext,
  type StockLocationCustodyContextSnapshot,
  type StockLocationCustodyRecord,
  type StockLocationCustodyRecordId,
} from './stockLocationCustodyRecords.ts';
import {
  validateWarehouseId,
  WarehouseLifecycleStatus,
  type InventoryPositionTrackingMode,
  type WarehouseId,
} from './warehouse.ts';

// ---------------------------------------------------------------------------
// Explicitly Unresolved Policies & Tracked Upstream Observations
// ---------------------------------------------------------------------------

export const UNRESOLVED_AVAILABILITY_CLASSIFICATION_POLICY_DECISIONS = Object.freeze([
  'mandatory_custody_link_for_eligible_stock',
  'warehouse_deactivation_stock_availability_policy',
  'expiry_boundary_default_policy',
  'near_expiry_sellable_eligibility_policy',
  'missing_expiry_date_policy',
  'over_reserved_stock_handling_policy',
  'legacy_unassigned_availability_policy',
  'accepted_disposition_requires_ledger_posting_policy',
  'warehouse_posting_activation',
] as const);

export type UnresolvedAvailabilityClassificationPolicyDecision =
  (typeof UNRESOLVED_AVAILABILITY_CLASSIFICATION_POLICY_DECISIONS)[number];

/**
 * Honest tracking of open P3.7.3-C-R findings (`OBS-CR-01` through `OBS-CR-04`).
 * P3.7.3-D does NOT modify P3.7.3-C, so all four remain OPEN upstream in C.
 * D applies defensive detection at the classification boundary where relevant.
 */
export const TRACKED_UPSTREAM_CR_OBSERVATIONS = Object.freeze({
  'OBS-CR-01': Object.freeze({
    status: 'open_upstream_in_c' as const,
    summary:
      'P3.7.3-C does not enforce priorRecordId location/warehouse/position continuity or reject links to superseded custodyAssignmentId records.',
    dLayerHandling:
      'Detected defensively and classified as custody_location_exception (CROSS_SCOPE_PRIOR_CHAIN / SUPERSEDED_CUSTODY_ASSIGNMENT).',
  }),
  'OBS-CR-02': Object.freeze({
    status: 'open_upstream_in_c' as const,
    summary:
      'P3.7.3-C does not reject conflicting baseUnitId per (tenantId, productId), non-vehicle vehicleRef, in_transit null manifestId, or disposition/location mismatch.',
    dLayerHandling:
      'baseUnitId conflicts fail closed (AVAILABILITY_POSITION_CONFLICT); non-vehicle vehicleRef, missing in_transit manifestId, and disposition/location mismatches classify as custody_location_exception.',
  }),
  'OBS-CR-03': Object.freeze({
    status: 'open_upstream_in_c' as const,
    summary:
      'P3.7.3-C semantic key omissions, localeCompare ordering, unvalidated adapter tenant check, resolvedTenant mismatch, null link stage, and year 0000 timestamp.',
    dLayerHandling:
      'D uses locale-invariant UTF-16 code-unit sorting, validates inputs strictly, and guards resolvedTenant consistency without modifying C.',
  }),
  'OBS-CR-04': Object.freeze({
    status: 'open_upstream_in_c' as const,
    summary:
      'P3.7.3-C focused test-suite coverage gaps and package.json scripts.test drift (23 registered files).',
    dLayerHandling:
      'D adds dedicated focused tests covering boundary, conservation, and adversarial paths; scripts.test drift remains untouched.',
  }),
} as const);

// ---------------------------------------------------------------------------
// Non-Claim Flags (Strictly False in Pure Classification Layer)
// ---------------------------------------------------------------------------

export interface AvailabilityClassificationNonClaims {
  readonly isPersisted: false;
  readonly isInventoryPosted: false;
  readonly isReservationExecuted: false;
  readonly grantsAccess: false;
  readonly authorizesAllocationOrIssue: false;
  readonly establishesFinalSellablePromise: false;
}

// ---------------------------------------------------------------------------
// Enums & Error Envelope
// ---------------------------------------------------------------------------

/**
 * Mutually exclusive primary classification buckets guaranteeing exact BigInt
 * conservation and zero double-counting:
 * `totalObservedQty === eligibleUnreservedQty + reservedAgainstEligibleQty + unavailableQty + custodyLocationExceptionQty`.
 */
export enum AvailabilityClassificationBucket {
  EligibleUnreserved = 'eligible_unreserved',
  Reserved = 'reserved',
  Unavailable = 'unavailable',
  CustodyLocationException = 'custody_location_exception',
}

export enum AvailabilityExceptionCode {
  // Location / custody structural exceptions
  LocationInTransit = 'LOCATION_IN_TRANSIT',
  LocationInVehicle = 'LOCATION_IN_VEHICLE',
  LocationReceivingInspection = 'LOCATION_RECEIVING_INSPECTION',
  LocationQuarantine = 'LOCATION_QUARANTINE',
  LocationLegacyUnassigned = 'LOCATION_LEGACY_UNASSIGNED',
  CrossScopePriorChain = 'CROSS_SCOPE_PRIOR_CHAIN',
  SupersededCustodyAssignment = 'SUPERSEDED_CUSTODY_ASSIGNMENT',
  NonVehicleWithVehicleRef = 'NON_VEHICLE_WITH_VEHICLE_REF',
  InTransitMissingManifest = 'IN_TRANSIT_MISSING_MANIFEST',
  DispositionLocationMismatch = 'DISPOSITION_LOCATION_MISMATCH',
  NonSellableDisposition = 'NON_SELLABLE_DISPOSITION',
  CustodyStageMismatch = 'CUSTODY_STAGE_MISMATCH',
  // Batch / expiry / warehouse / ledger unavailability
  WarehouseInactive = 'WAREHOUSE_INACTIVE',
  LedgerBucketUnavailable = 'LEDGER_BUCKET_UNAVAILABLE',
  BatchQuarantined = 'BATCH_QUARANTINED',
  BatchBlocked = 'BATCH_BLOCKED',
  BatchArchived = 'BATCH_ARCHIVED',
  BatchExpired = 'BATCH_EXPIRED',
  MissingExpiryDate = 'MISSING_EXPIRY_DATE',
  // Missing / stale / incomplete / unresolved evidence
  MissingBatchEvidence = 'MISSING_BATCH_EVIDENCE',
  ProjectionEvidenceUnverified = 'PROJECTION_EVIDENCE_UNVERIFIED',
  StaleProjection = 'STALE_PROJECTION',
  IncompleteProjection = 'INCOMPLETE_PROJECTION',
  MissingProjection = 'MISSING_PROJECTION',
  UnverifiableProjection = 'UNVERIFIABLE_PROJECTION',
  UnresolvedReservationAttribution = 'UNRESOLVED_RESERVATION_ATTRIBUTION',
  OverReserved = 'OVER_RESERVED',
}

export enum AvailabilityClassificationErrorCode {
  ValidationError = 'AVAILABILITY_VALIDATION_ERROR',
  UnknownField = 'AVAILABILITY_UNKNOWN_FIELD',
  AuthorityViolation = 'AVAILABILITY_AUTHORITY_VIOLATION',
  TenantMismatch = 'AVAILABILITY_TENANT_MISMATCH',
  PreNettedBasisForbidden = 'AVAILABILITY_PRE_NETTED_BASIS_FORBIDDEN',
  InvalidPolicy = 'AVAILABILITY_INVALID_POLICY',
  InvalidBusinessDate = 'AVAILABILITY_INVALID_BUSINESS_DATE',
  InvalidQuantity = 'AVAILABILITY_INVALID_QUANTITY',
  QuantityOverflow = 'AVAILABILITY_QUANTITY_OVERFLOW',
  DuplicateBatchEvidence = 'AVAILABILITY_DUPLICATE_BATCH_EVIDENCE',
  DuplicateProjectionEvidence = 'AVAILABILITY_DUPLICATE_PROJECTION_EVIDENCE',
  DuplicateWarehouseStatus = 'AVAILABILITY_DUPLICATE_WAREHOUSE_STATUS',
  DuplicateReservationAllocation = 'AVAILABILITY_DUPLICATE_RESERVATION_ALLOCATION',
  ConflictingReservationState = 'AVAILABILITY_CONFLICTING_RESERVATION_STATE',
  PositionConflict = 'AVAILABILITY_POSITION_CONFLICT',
  UpstreamContextInvalid = 'AVAILABILITY_UPSTREAM_CONTEXT_INVALID',
}

export interface AvailabilityClassificationFailure {
  readonly valid: false;
  readonly code: AvailabilityClassificationErrorCode;
  readonly message: string;
  readonly details?: Readonly<Record<string, string | number | boolean | null>>;
}

export type AvailabilityClassificationValidationResult<TValue = true> =
  | { readonly valid: true; readonly value: TValue }
  | AvailabilityClassificationFailure;

// ---------------------------------------------------------------------------
// Input Contracts
// ---------------------------------------------------------------------------

export type AvailabilityProjectionFreshnessStatus =
  | 'fresh'
  | 'stale_behind'
  | 'ahead_conflict'
  | 'missing_projection'
  | 'unverifiable';

export type AvailabilityExpiryClassificationValue =
  | ExpiryClassification
  | 'unclassified_not_expired'
  | 'not_applicable';

export interface AvailabilityClassificationPolicyInput {
  readonly expiryBoundaryPolicy: ExpiryBoundaryPolicy;
  readonly expiryTrackingRequired: boolean;
  /** `null` when near-expiry policy is unconfigured; never replaced with a magic default. */
  readonly nearExpiryThresholdDays: number | null;
  /** Explicit `YYYY-MM-DD` business date (no host clock / UTC fallback). */
  readonly businessDate?: string;
  /** Optional explicit instant + IANA timezone alternative to `businessDate`. */
  readonly businessTime?: {
    readonly instantIso: string;
    readonly timezone: string;
  };
  /** Strictly `false` — callers cannot pass pre-netted availability figures. */
  readonly allowPreNettedBasis: false;
}

export interface AvailabilityBatchEvidenceRecord {
  readonly tenantId: TenantId;
  readonly productId: ProductId;
  readonly baseUnitId: UnitId;
  readonly batchId: BatchId;
  readonly lifecycleStatus: BatchLifecycleStatus;
  readonly expiryDate: string | null;
}

export interface AvailabilityReservationAllocationEvidence {
  readonly tenantId: TenantId;
  readonly reservationId: ReservationId;
  readonly allocationId: ReservationAllocationId;
  readonly reservationStatus: ReservationStatus;
  readonly allocationStatus: ReservationAllocationStatus;
  readonly warehouseScope: 'attributed' | 'legacy_unassigned' | 'unresolved';
  readonly warehouseId: WarehouseId | null;
  readonly trackingMode: InventoryPositionTrackingMode;
  readonly productId: ProductId;
  readonly baseUnitId: UnitId;
  readonly batchId: BatchId | null;
  /** Strictly non-negative scaled integer string (`QUANTITY_SCALE = 1000`). */
  readonly remainingQty: string;
}

export interface AvailabilityProjectionEvidence {
  readonly tenantId: TenantId;
  readonly warehouseId: WarehouseId;
  readonly trackingMode: InventoryPositionTrackingMode;
  readonly productId: ProductId;
  readonly batchId: BatchId | null;
  readonly freshnessStatus: AvailabilityProjectionFreshnessStatus;
  readonly completenessStatus: BatchProjectionCompletenessStatus;
  readonly ledgerStockBucket: StockBucket | null;
}

export interface AvailabilityWarehouseStatusEvidence {
  readonly tenantId: TenantId;
  readonly warehouseId: WarehouseId;
  readonly status: WarehouseLifecycleStatus;
}

export interface AvailabilityClassificationInput {
  readonly expectedTenantId?: TenantId;
  readonly records: unknown;
  readonly locationNodes: unknown;
  readonly rawCustodyAssignments?: unknown;
  readonly batchEvidence?: readonly AvailabilityBatchEvidenceRecord[];
  readonly reservationAllocations?: readonly AvailabilityReservationAllocationEvidence[];
  readonly projectionEvidence?: readonly AvailabilityProjectionEvidence[];
  readonly warehouseStatuses?: readonly AvailabilityWarehouseStatusEvidence[];
  readonly policy: AvailabilityClassificationPolicyInput;
}

// ---------------------------------------------------------------------------
// Output Contracts (Deeply Frozen, Deterministic, Exact BigInt Strings)
// ---------------------------------------------------------------------------

export interface AvailabilityLocationBreakdown {
  readonly warehouseQty: string;
  readonly receivingInspectionQty: string;
  readonly quarantineQty: string;
  readonly inTransitQty: string;
  readonly vehicleQty: string;
  readonly legacyUnassignedQty: string;
}

export interface ClassifiedStockLocationRecord extends AvailabilityClassificationNonClaims {
  readonly recordId: StockLocationCustodyRecordId;
  readonly tenantId: TenantId;
  readonly locationId: string;
  readonly locationType: LocationType;
  readonly warehouseScope: 'attributed' | 'legacy_unassigned' | 'non_warehouse';
  readonly warehouseId: WarehouseId | null;
  readonly productId: ProductId;
  readonly baseUnitId: UnitId;
  readonly trackingMode: InventoryPositionTrackingMode;
  readonly batchId: BatchId | null;
  readonly expiryDate: string | null;
  readonly positionKey: string;
  readonly observedQty: string;
  readonly primaryBucket: AvailabilityClassificationBucket;
  readonly eligibleQtyBeforeReservation: string;
  readonly reservedQtyAllocated: string;
  readonly eligibleUnreservedQty: string;
  readonly unavailableQty: string;
  readonly custodyLocationExceptionQty: string;
  readonly expiryClassification: AvailabilityExpiryClassificationValue;
  readonly hasCustodyLink: boolean;
  readonly warehouseStatusVerified: boolean;
  readonly dispositionBucket: DispositionBucketKey | null;
  readonly exceptionCodes: readonly AvailabilityExceptionCode[];
}

export interface ClassifiedPositionAvailabilitySummary
  extends AvailabilityClassificationNonClaims {
  readonly positionKey: string;
  readonly tenantId: TenantId;
  readonly warehouseScope: 'attributed' | 'legacy_unassigned' | 'non_warehouse';
  readonly warehouseId: WarehouseId | null;
  readonly productId: ProductId;
  readonly baseUnitId: UnitId;
  readonly trackingMode: InventoryPositionTrackingMode;
  readonly batchId: BatchId | null;
  readonly expiryDate: string | null;
  readonly totalObservedQty: string;
  readonly physicallyPresentAtWarehouseQty: string;
  readonly locationBreakdown: AvailabilityLocationBreakdown;
  /** Eligible quantity before subtracting active reservations (`eligibleUnreserved + reservedAgainstEligible`). */
  readonly eligibleQty: string;
  /** Authoritative sum of active P3.5 remaining allocations for this exact position. */
  readonly activeReservedQty: string;
  /** Portion of active reservations backed by eligible stock (for exact conservation). */
  readonly reservedAgainstEligibleQty: string;
  /** Exact `max(0, activeReservedQty - eligibleQty)` surfaced explicitly, never silently dropped. */
  readonly unbackedOverReservedQty: string;
  readonly eligibleUnreservedQty: string;
  readonly unavailableQty: string;
  readonly custodyLocationExceptionQty: string;
  readonly expiryClassification: AvailabilityExpiryClassificationValue;
  readonly activeRecordCount: number;
  readonly activeReservationAllocationCount: number;
  readonly warehouseStatusVerified: boolean;
  readonly exceptionCodes: readonly AvailabilityExceptionCode[];
  readonly conservationVerified: true;
  readonly doubleCountingPrevented: true;
}

export interface AvailabilityClassificationTotals {
  readonly totalObservedQty: string;
  readonly physicallyPresentAtWarehouseQty: string;
  readonly locationBreakdown: AvailabilityLocationBreakdown;
  readonly eligibleQty: string;
  readonly activeReservedQty: string;
  readonly reservedAgainstEligibleQty: string;
  readonly unbackedOverReservedQty: string;
  readonly eligibleUnreservedQty: string;
  readonly unavailableQty: string;
  readonly custodyLocationExceptionQty: string;
}

export interface AvailabilityClassificationSnapshot extends AvailabilityClassificationNonClaims {
  readonly status: 'classified' | 'classified_with_exceptions';
  readonly tenantId: TenantId | null;
  readonly businessDate: string;
  readonly availabilityBasis: 'physical_available';
  readonly reservationSubtractedOnce: true;
  readonly conservationVerified: true;
  readonly doubleCountingPrevented: true;
  readonly records: readonly ClassifiedStockLocationRecord[];
  readonly positions: readonly ClassifiedPositionAvailabilitySummary[];
  readonly totals: AvailabilityClassificationTotals;
  readonly excludedSupersededRecordCount: number;
  readonly excludedTerminalReservationCount: number;
  readonly unresolvedReservationAllocationIds: readonly ReservationAllocationId[];
  readonly stockLocationContext: StockLocationCustodyContextSnapshot;
  readonly trackedUpstreamObservations: typeof TRACKED_UPSTREAM_CR_OBSERVATIONS;
  readonly unresolvedPolicyDecisions: readonly UnresolvedAvailabilityClassificationPolicyDecision[];
}

// ---------------------------------------------------------------------------
// Internal Pure Helpers
// ---------------------------------------------------------------------------

const VALID_BATCH_STATUSES = new Set<string>(Object.values(BatchLifecycleStatus));
const VALID_RESERVATION_STATUSES = new Set<string>(Object.values(ReservationStatus));
const VALID_ALLOCATION_STATUSES = new Set<string>(Object.values(ReservationAllocationStatus));
const VALID_STOCK_BUCKETS = new Set<string>(Object.values(StockBucket));
const VALID_WAREHOUSE_STATUSES = new Set<string>(Object.values(WarehouseLifecycleStatus));
const VALID_FRESHNESS = new Set<string>([
  'fresh',
  'stale_behind',
  'ahead_conflict',
  'missing_projection',
  'unverifiable',
]);
const VALID_COMPLETENESS = new Set<string>([
  'complete',
  'incomplete_missing_projection',
  'unverified',
]);

const ALLOWED_INPUT_KEYS = new Set([
  'expectedTenantId',
  'records',
  'locationNodes',
  'rawCustodyAssignments',
  'batchEvidence',
  'reservationAllocations',
  'projectionEvidence',
  'warehouseStatuses',
  'policy',
]);

const ALLOWED_POLICY_KEYS = new Set([
  'expiryBoundaryPolicy',
  'expiryTrackingRequired',
  'nearExpiryThresholdDays',
  'businessDate',
  'businessTime',
  'allowPreNettedBasis',
]);

const ALLOWED_BUSINESS_TIME_KEYS = new Set(['instantIso', 'timezone']);

const ALLOWED_BATCH_EVIDENCE_KEYS = new Set([
  'tenantId',
  'productId',
  'baseUnitId',
  'batchId',
  'lifecycleStatus',
  'expiryDate',
]);

const ALLOWED_RESERVATION_KEYS = new Set([
  'tenantId',
  'reservationId',
  'allocationId',
  'reservationStatus',
  'allocationStatus',
  'warehouseScope',
  'warehouseId',
  'trackingMode',
  'productId',
  'baseUnitId',
  'batchId',
  'remainingQty',
]);

const ALLOWED_PROJECTION_KEYS = new Set([
  'tenantId',
  'warehouseId',
  'trackingMode',
  'productId',
  'batchId',
  'freshnessStatus',
  'completenessStatus',
  'ledgerStockBucket',
]);

const ALLOWED_WH_STATUS_KEYS = new Set(['tenantId', 'warehouseId', 'status']);

const NON_CLAIMS: AvailabilityClassificationNonClaims = Object.freeze({
  isPersisted: false,
  isInventoryPosted: false,
  isReservationExecuted: false,
  grantsAccess: false,
  authorizesAllocationOrIssue: false,
  establishesFinalSellablePromise: false,
});

const DISPOSITION_ALLOWED_LOCATION_TYPES: Readonly<
  Record<DispositionBucketKey, readonly LocationType[]>
> = Object.freeze(
  Object.assign(Object.create(null), {
    in_transit_unreceived: Object.freeze([LocationType.InTransit, LocationType.Vehicle]),
    received_pending_inspection: Object.freeze([
      LocationType.ReceivingInspection,
      LocationType.Warehouse,
    ]),
    accepted: Object.freeze([LocationType.Warehouse]),
    quarantined: Object.freeze([LocationType.Quarantine, LocationType.Warehouse]),
    rejected_pending_return: Object.freeze([
      LocationType.Quarantine,
      LocationType.ReceivingInspection,
      LocationType.Warehouse,
    ]),
    returned_verified_origin: Object.freeze([LocationType.Warehouse]),
    confirmed_loss: Object.freeze([
      LocationType.Warehouse,
      LocationType.ReceivingInspection,
      LocationType.Quarantine,
      LocationType.InTransit,
      LocationType.Vehicle,
    ]),
  }),
);

function fail(
  code: AvailabilityClassificationErrorCode,
  message: string,
  details?: Readonly<Record<string, string | number | boolean | null>>,
): AvailabilityClassificationFailure {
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
): AvailabilityClassificationFailure | null {
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) {
      return fail(
        AvailabilityClassificationErrorCode.UnknownField,
        `Unexpected field "${key}" on ${label}.`,
        { field: key },
      );
    }
  }
  return null;
}

/** Locale-invariant UTF-16 code-unit comparator (immune to ICU/OS locale differences). */
function compareStringsCanonical(a: string, b: string): -1 | 0 | 1 {
  return a < b ? -1 : a > b ? 1 : 0;
}

function validateId(
  value: unknown,
  label: string,
  code: AvailabilityClassificationErrorCode = AvailabilityClassificationErrorCode.ValidationError,
): AvailabilityClassificationValidationResult<string> {
  const res = validateBatchIdentifierStrict(value, label);
  if (!res.valid) {
    return fail(code, res.message, { field: label });
  }
  return { valid: true, value: res.value };
}

function checkedAdd(
  a: ScaledQuantity,
  b: ScaledQuantity,
  label: string,
): AvailabilityClassificationValidationResult<ScaledQuantity> {
  const sum = addQuantity(a, b);
  if (sum > MAX_INVENTORY_SCALED_QUANTITY || sum < -MAX_INVENTORY_SCALED_QUANTITY) {
    return fail(
      AvailabilityClassificationErrorCode.QuantityOverflow,
      `${label} exceeds supported 64-bit scaled quantity range.`,
    );
  }
  return { valid: true, value: sum };
}

function zeroQty(): ScaledQuantity {
  return asScaledQuantity(0n);
}

/** Collision-safe JSON tuple key for tenant/warehouse/product/unit/tracking/batch summaries. */
export function buildAvailabilityPositionKey(params: {
  readonly tenantId: TenantId;
  readonly warehouseScope: 'attributed' | 'legacy_unassigned' | 'non_warehouse';
  readonly warehouseId: WarehouseId | null;
  readonly productId: ProductId;
  readonly baseUnitId: UnitId;
  readonly trackingMode: InventoryPositionTrackingMode;
  readonly batchId: BatchId | null;
}): string {
  return JSON.stringify([
    params.tenantId,
    params.warehouseScope,
    params.warehouseId,
    params.productId,
    params.baseUnitId,
    params.trackingMode,
    params.batchId,
  ]);
}

function buildProductBatchLookupKey(
  tenantId: string,
  warehouseId: string,
  productId: string,
  trackingMode: string,
  batchId: string | null,
): string {
  return JSON.stringify([tenantId, warehouseId, productId, trackingMode, batchId]);
}

function buildBatchKey(tenantId: string, productId: string, batchId: string): string {
  return JSON.stringify([tenantId, productId, batchId]);
}

function buildProductUnresolvedKey(
  tenantId: string,
  productId: string,
  trackingMode: string,
  batchId: string | null,
): string {
  return JSON.stringify([tenantId, productId, trackingMode, batchId]);
}

function resolvePolicy(
  rawPolicy: unknown,
): AvailabilityClassificationValidationResult<{
  readonly expiryBoundaryPolicy: ExpiryBoundaryPolicy;
  readonly expiryTrackingRequired: boolean;
  readonly nearExpiryThresholdDays: number | null;
  readonly businessDate: string;
}> {
  if (!isPlainObject(rawPolicy)) {
    return fail(
      AvailabilityClassificationErrorCode.InvalidPolicy,
      'policy must be a plain object.',
    );
  }
  const unknownErr = assertAllowedKeys(rawPolicy, ALLOWED_POLICY_KEYS, 'policy');
  if (unknownErr) return unknownErr;

  if (rawPolicy.allowPreNettedBasis !== false) {
    return fail(
      AvailabilityClassificationErrorCode.PreNettedBasisForbidden,
      'policy.allowPreNettedBasis must be explicitly false (pre-netted availability is forbidden to prevent double-subtraction).',
    );
  }
  if (
    rawPolicy.expiryBoundaryPolicy !== ExpiryBoundaryPolicy.OnOrAfter &&
    rawPolicy.expiryBoundaryPolicy !== ExpiryBoundaryPolicy.After
  ) {
    return fail(
      AvailabilityClassificationErrorCode.InvalidPolicy,
      'policy.expiryBoundaryPolicy must be "on_or_after" or "after".',
    );
  }
  if (typeof rawPolicy.expiryTrackingRequired !== 'boolean') {
    return fail(
      AvailabilityClassificationErrorCode.InvalidPolicy,
      'policy.expiryTrackingRequired must be a strict boolean.',
    );
  }
  let nearExpiryThresholdDays: number | null = null;
  if (rawPolicy.nearExpiryThresholdDays !== null) {
    if (
      typeof rawPolicy.nearExpiryThresholdDays !== 'number' ||
      !Number.isInteger(rawPolicy.nearExpiryThresholdDays) ||
      rawPolicy.nearExpiryThresholdDays < 0
    ) {
      return fail(
        AvailabilityClassificationErrorCode.InvalidPolicy,
        'policy.nearExpiryThresholdDays must be null or a non-negative integer.',
      );
    }
    nearExpiryThresholdDays = rawPolicy.nearExpiryThresholdDays;
  }

  const hasDate = rawPolicy.businessDate !== undefined;
  const hasTime = rawPolicy.businessTime !== undefined;
  if (!hasDate && !hasTime) {
    return fail(
      AvailabilityClassificationErrorCode.InvalidBusinessDate,
      'An explicit policy.businessDate (YYYY-MM-DD) or policy.businessTime ({ instantIso, timezone }) is required (no clock fallback).',
    );
  }

  let explicitDate: string | null = null;
  if (hasDate) {
    const res = validateIsoDateOnly(rawPolicy.businessDate, 'policy.businessDate');
    if (!res.valid) {
      return fail(AvailabilityClassificationErrorCode.InvalidBusinessDate, res.message);
    }
    explicitDate = res.value;
  }

  let derivedDate: string | null = null;
  if (hasTime) {
    if (!isPlainObject(rawPolicy.businessTime)) {
      return fail(
        AvailabilityClassificationErrorCode.InvalidBusinessDate,
        'policy.businessTime must be a plain object.',
      );
    }
    const btErr = assertAllowedKeys(
      rawPolicy.businessTime,
      ALLOWED_BUSINESS_TIME_KEYS,
      'policy.businessTime',
    );
    if (btErr) return btErr;
    const tzRes = resolveBusinessDateForTimezone(
      rawPolicy.businessTime.instantIso,
      rawPolicy.businessTime.timezone,
    );
    if (!tzRes.valid) {
      return fail(AvailabilityClassificationErrorCode.InvalidBusinessDate, tzRes.message);
    }
    derivedDate = tzRes.value;
  }

  if (explicitDate !== null && derivedDate !== null && explicitDate !== derivedDate) {
    return fail(
      AvailabilityClassificationErrorCode.InvalidBusinessDate,
      `policy.businessDate (${explicitDate}) conflicts with timezone-derived date (${derivedDate}).`,
    );
  }

  return {
    valid: true,
    value: {
      expiryBoundaryPolicy: rawPolicy.expiryBoundaryPolicy,
      expiryTrackingRequired: rawPolicy.expiryTrackingRequired,
      nearExpiryThresholdDays,
      businessDate: (explicitDate ?? derivedDate)!,
    },
  };
}

function validateWarehouseStatuses(
  raw: unknown,
  expectedTenantId: TenantId | undefined,
): AvailabilityClassificationValidationResult<Map<string, WarehouseLifecycleStatus>> {
  const map = new Map<string, WarehouseLifecycleStatus>();
  if (raw === undefined) return { valid: true, value: map };
  if (!Array.isArray(raw)) {
    return fail(
      AvailabilityClassificationErrorCode.ValidationError,
      'warehouseStatuses must be an array.',
    );
  }
  for (let i = 0; i < raw.length; i += 1) {
    const item = raw[i];
    if (!isPlainObject(item)) {
      return fail(
        AvailabilityClassificationErrorCode.ValidationError,
        `warehouseStatuses[${i}] must be a plain object.`,
      );
    }
    const unknownErr = assertAllowedKeys(item, ALLOWED_WH_STATUS_KEYS, `warehouseStatuses[${i}]`);
    if (unknownErr) return unknownErr;

    const tRes = validateId(item.tenantId, `warehouseStatuses[${i}].tenantId`);
    if (!tRes.valid) return tRes;
    if (expectedTenantId !== undefined && tRes.value !== (expectedTenantId as string)) {
      return fail(
        AvailabilityClassificationErrorCode.TenantMismatch,
        `warehouseStatuses[${i}].tenantId does not match expectedTenantId.`,
      );
    }
    const whRes = validateWarehouseId(item.warehouseId, `warehouseStatuses[${i}].warehouseId`);
    if (!whRes.valid) {
      return fail(AvailabilityClassificationErrorCode.ValidationError, whRes.message);
    }
    if (typeof item.status !== 'string' || !VALID_WAREHOUSE_STATUSES.has(item.status)) {
      return fail(
        AvailabilityClassificationErrorCode.ValidationError,
        `warehouseStatuses[${i}].status must be "active" or "inactive".`,
      );
    }
    const key = JSON.stringify([tRes.value, whRes.value]);
    if (map.has(key)) {
      return fail(
        AvailabilityClassificationErrorCode.DuplicateWarehouseStatus,
        `Duplicate warehouse status entry for warehouse "${whRes.value}" in tenant "${tRes.value}".`,
      );
    }
    map.set(key, item.status as WarehouseLifecycleStatus);
  }
  return { valid: true, value: map };
}

function validateBatchEvidence(
  raw: unknown,
  expectedTenantId: TenantId | undefined,
  productUnitMap: Map<string, string>,
): AvailabilityClassificationValidationResult<Map<string, AvailabilityBatchEvidenceRecord>> {
  const map = new Map<string, AvailabilityBatchEvidenceRecord>();
  if (raw === undefined) return { valid: true, value: map };
  if (!Array.isArray(raw)) {
    return fail(
      AvailabilityClassificationErrorCode.ValidationError,
      'batchEvidence must be an array.',
    );
  }
  for (let i = 0; i < raw.length; i += 1) {
    const item = raw[i];
    if (!isPlainObject(item)) {
      return fail(
        AvailabilityClassificationErrorCode.ValidationError,
        `batchEvidence[${i}] must be a plain object.`,
      );
    }
    const unknownErr = assertAllowedKeys(
      item,
      ALLOWED_BATCH_EVIDENCE_KEYS,
      `batchEvidence[${i}]`,
    );
    if (unknownErr) return unknownErr;

    const tRes = validateId(item.tenantId, `batchEvidence[${i}].tenantId`);
    if (!tRes.valid) return tRes;
    if (expectedTenantId !== undefined && tRes.value !== (expectedTenantId as string)) {
      return fail(
        AvailabilityClassificationErrorCode.TenantMismatch,
        `batchEvidence[${i}].tenantId does not match expectedTenantId.`,
      );
    }
    const pRes = validateId(item.productId, `batchEvidence[${i}].productId`);
    if (!pRes.valid) return pRes;
    const uRes = validateId(item.baseUnitId, `batchEvidence[${i}].baseUnitId`);
    if (!uRes.valid) return uRes;
    const bRes = validateId(item.batchId, `batchEvidence[${i}].batchId`);
    if (!bRes.valid) return bRes;
    if (
      typeof item.lifecycleStatus !== 'string' ||
      !VALID_BATCH_STATUSES.has(item.lifecycleStatus)
    ) {
      return fail(
        AvailabilityClassificationErrorCode.ValidationError,
        `batchEvidence[${i}].lifecycleStatus "${String(item.lifecycleStatus)}" is invalid.`,
      );
    }
    let expiryDate: string | null = null;
    if (item.expiryDate !== null) {
      const eRes = validateIsoDateOnly(item.expiryDate, `batchEvidence[${i}].expiryDate`);
      if (!eRes.valid) {
        return fail(AvailabilityClassificationErrorCode.ValidationError, eRes.message);
      }
      expiryDate = eRes.value;
    }

    const puKey = JSON.stringify([tRes.value, pRes.value]);
    const prevUnit = productUnitMap.get(puKey);
    if (prevUnit !== undefined && prevUnit !== uRes.value) {
      return fail(
        AvailabilityClassificationErrorCode.PositionConflict,
        `Conflicting baseUnitId for product "${pRes.value}" within tenant "${tRes.value}" in batchEvidence.`,
      );
    }
    productUnitMap.set(puKey, uRes.value);

    const key = buildBatchKey(tRes.value, pRes.value, bRes.value);
    if (map.has(key)) {
      return fail(
        AvailabilityClassificationErrorCode.DuplicateBatchEvidence,
        `Duplicate batchEvidence entry for batch "${bRes.value}" of product "${pRes.value}".`,
      );
    }
    map.set(
      key,
      Object.freeze({
        tenantId: tRes.value as TenantId,
        productId: pRes.value as ProductId,
        baseUnitId: uRes.value as UnitId,
        batchId: bRes.value as BatchId,
        lifecycleStatus: item.lifecycleStatus as BatchLifecycleStatus,
        expiryDate,
      }),
    );
  }
  return { valid: true, value: map };
}

function validateProjectionEvidence(
  raw: unknown,
  expectedTenantId: TenantId | undefined,
): AvailabilityClassificationValidationResult<Map<string, AvailabilityProjectionEvidence>> {
  const map = new Map<string, AvailabilityProjectionEvidence>();
  if (raw === undefined) return { valid: true, value: map };
  if (!Array.isArray(raw)) {
    return fail(
      AvailabilityClassificationErrorCode.ValidationError,
      'projectionEvidence must be an array.',
    );
  }
  for (let i = 0; i < raw.length; i += 1) {
    const item = raw[i];
    if (!isPlainObject(item)) {
      return fail(
        AvailabilityClassificationErrorCode.ValidationError,
        `projectionEvidence[${i}] must be a plain object.`,
      );
    }
    const unknownErr = assertAllowedKeys(
      item,
      ALLOWED_PROJECTION_KEYS,
      `projectionEvidence[${i}]`,
    );
    if (unknownErr) return unknownErr;

    const tRes = validateId(item.tenantId, `projectionEvidence[${i}].tenantId`);
    if (!tRes.valid) return tRes;
    if (expectedTenantId !== undefined && tRes.value !== (expectedTenantId as string)) {
      return fail(
        AvailabilityClassificationErrorCode.TenantMismatch,
        `projectionEvidence[${i}].tenantId does not match expectedTenantId.`,
      );
    }
    const whRes = validateWarehouseId(item.warehouseId, `projectionEvidence[${i}].warehouseId`);
    if (!whRes.valid) {
      return fail(AvailabilityClassificationErrorCode.ValidationError, whRes.message);
    }
    const pRes = validateId(item.productId, `projectionEvidence[${i}].productId`);
    if (!pRes.valid) return pRes;
    if (item.trackingMode !== 'batch_tracked' && item.trackingMode !== 'non_batch') {
      return fail(
        AvailabilityClassificationErrorCode.ValidationError,
        `projectionEvidence[${i}].trackingMode must be "batch_tracked" or "non_batch".`,
      );
    }
    let batchId: BatchId | null = null;
    if (item.trackingMode === 'batch_tracked') {
      const bRes = validateId(item.batchId, `projectionEvidence[${i}].batchId`);
      if (!bRes.valid) return bRes;
      batchId = bRes.value as BatchId;
    } else if (item.batchId !== null) {
      return fail(
        AvailabilityClassificationErrorCode.PositionConflict,
        `projectionEvidence[${i}].batchId must be null for non_batch positions.`,
      );
    }
    if (typeof item.freshnessStatus !== 'string' || !VALID_FRESHNESS.has(item.freshnessStatus)) {
      return fail(
        AvailabilityClassificationErrorCode.ValidationError,
        `projectionEvidence[${i}].freshnessStatus "${String(item.freshnessStatus)}" is invalid.`,
      );
    }
    if (
      typeof item.completenessStatus !== 'string' ||
      !VALID_COMPLETENESS.has(item.completenessStatus)
    ) {
      return fail(
        AvailabilityClassificationErrorCode.ValidationError,
        `projectionEvidence[${i}].completenessStatus "${String(item.completenessStatus)}" is invalid.`,
      );
    }
    let ledgerStockBucket: StockBucket | null = null;
    if (item.ledgerStockBucket !== null) {
      if (
        typeof item.ledgerStockBucket !== 'string' ||
        !VALID_STOCK_BUCKETS.has(item.ledgerStockBucket)
      ) {
        return fail(
          AvailabilityClassificationErrorCode.ValidationError,
          `projectionEvidence[${i}].ledgerStockBucket "${String(item.ledgerStockBucket)}" is invalid.`,
        );
      }
      ledgerStockBucket = item.ledgerStockBucket as StockBucket;
    }

    const key = buildProductBatchLookupKey(
      tRes.value,
      whRes.value,
      pRes.value,
      item.trackingMode,
      batchId,
    );
    if (map.has(key)) {
      return fail(
        AvailabilityClassificationErrorCode.DuplicateProjectionEvidence,
        `Duplicate projectionEvidence entry for warehouse "${whRes.value}", product "${pRes.value}", batch "${String(batchId)}".`,
      );
    }
    map.set(
      key,
      Object.freeze({
        tenantId: tRes.value as TenantId,
        warehouseId: whRes.value,
        trackingMode: item.trackingMode,
        productId: pRes.value as ProductId,
        batchId,
        freshnessStatus: item.freshnessStatus as AvailabilityProjectionFreshnessStatus,
        completenessStatus: item.completenessStatus as BatchProjectionCompletenessStatus,
        ledgerStockBucket,
      }),
    );
  }
  return { valid: true, value: map };
}

interface ParsedReservationEvidence {
  readonly activeByPosKey: Map<
    string,
    {
      readonly tenantId: TenantId;
      readonly warehouseId: WarehouseId;
      readonly productId: ProductId;
      readonly baseUnitId: UnitId;
      readonly trackingMode: InventoryPositionTrackingMode;
      readonly batchId: BatchId | null;
      totalQty: ScaledQuantity;
      count: number;
    }
  >;
  readonly unresolvedByProductKey: Set<string>;
  readonly unresolvedAllocationIds: ReservationAllocationId[];
  readonly excludedTerminalCount: number;
}

function validateReservationAllocations(
  raw: unknown,
  expectedTenantId: TenantId | undefined,
  productUnitMap: Map<string, string>,
): AvailabilityClassificationValidationResult<ParsedReservationEvidence> {
  const activeByPosKey = new Map<
    string,
    {
      readonly tenantId: TenantId;
      readonly warehouseId: WarehouseId;
      readonly productId: ProductId;
      readonly baseUnitId: UnitId;
      readonly trackingMode: InventoryPositionTrackingMode;
      readonly batchId: BatchId | null;
      totalQty: ScaledQuantity;
      count: number;
    }
  >();
  const unresolvedByProductKey = new Set<string>();
  const unresolvedAllocationIds: ReservationAllocationId[] = [];
  const seenAllocKeys = new Set<string>();
  let excludedTerminalCount = 0;

  if (raw === undefined) {
    return {
      valid: true,
      value: { activeByPosKey, unresolvedByProductKey, unresolvedAllocationIds, excludedTerminalCount },
    };
  }
  if (!Array.isArray(raw)) {
    return fail(
      AvailabilityClassificationErrorCode.ValidationError,
      'reservationAllocations must be an array.',
    );
  }

  for (let i = 0; i < raw.length; i += 1) {
    const item = raw[i];
    if (!isPlainObject(item)) {
      return fail(
        AvailabilityClassificationErrorCode.ValidationError,
        `reservationAllocations[${i}] must be a plain object.`,
      );
    }
    const unknownErr = assertAllowedKeys(
      item,
      ALLOWED_RESERVATION_KEYS,
      `reservationAllocations[${i}]`,
    );
    if (unknownErr) return unknownErr;

    const tRes = validateId(item.tenantId, `reservationAllocations[${i}].tenantId`);
    if (!tRes.valid) return tRes;
    if (expectedTenantId !== undefined && tRes.value !== (expectedTenantId as string)) {
      return fail(
        AvailabilityClassificationErrorCode.TenantMismatch,
        `reservationAllocations[${i}].tenantId does not match expectedTenantId.`,
      );
    }
    const rIdRes = validateId(item.reservationId, `reservationAllocations[${i}].reservationId`);
    if (!rIdRes.valid) return rIdRes;
    const aIdRes = validateId(item.allocationId, `reservationAllocations[${i}].allocationId`);
    if (!aIdRes.valid) return aIdRes;

    const allocKey = JSON.stringify([tRes.value, aIdRes.value]);
    if (seenAllocKeys.has(allocKey)) {
      return fail(
        AvailabilityClassificationErrorCode.DuplicateReservationAllocation,
        `Duplicate reservation allocationId "${aIdRes.value}" within tenant "${tRes.value}".`,
        { allocationId: aIdRes.value },
      );
    }
    seenAllocKeys.add(allocKey);

    if (
      typeof item.reservationStatus !== 'string' ||
      !VALID_RESERVATION_STATUSES.has(item.reservationStatus)
    ) {
      return fail(
        AvailabilityClassificationErrorCode.ValidationError,
        `reservationAllocations[${i}].reservationStatus "${String(item.reservationStatus)}" is invalid.`,
      );
    }
    if (
      typeof item.allocationStatus !== 'string' ||
      !VALID_ALLOCATION_STATUSES.has(item.allocationStatus)
    ) {
      return fail(
        AvailabilityClassificationErrorCode.ValidationError,
        `reservationAllocations[${i}].allocationStatus "${String(item.allocationStatus)}" is invalid.`,
      );
    }
    const resStatus = item.reservationStatus as ReservationStatus;
    const allocStatus = item.allocationStatus as ReservationAllocationStatus;
    const isTerminalRes = TERMINAL_RESERVATION_STATUSES.has(resStatus);

    if (isTerminalRes && allocStatus === ReservationAllocationStatus.Active) {
      return fail(
        AvailabilityClassificationErrorCode.ConflictingReservationState,
        `reservationAllocations[${i}]: allocation "${aIdRes.value}" is active while parent reservation "${rIdRes.value}" is terminal ("${resStatus}").`,
      );
    }

    const pRes = validateId(item.productId, `reservationAllocations[${i}].productId`);
    if (!pRes.valid) return pRes;
    const uRes = validateId(item.baseUnitId, `reservationAllocations[${i}].baseUnitId`);
    if (!uRes.valid) return uRes;
    if (item.trackingMode !== 'batch_tracked' && item.trackingMode !== 'non_batch') {
      return fail(
        AvailabilityClassificationErrorCode.ValidationError,
        `reservationAllocations[${i}].trackingMode must be "batch_tracked" or "non_batch".`,
      );
    }
    let batchId: BatchId | null = null;
    if (item.trackingMode === 'batch_tracked') {
      const bRes = validateId(item.batchId, `reservationAllocations[${i}].batchId`);
      if (!bRes.valid) return bRes;
      batchId = bRes.value as BatchId;
    } else if (item.batchId !== null) {
      return fail(
        AvailabilityClassificationErrorCode.PositionConflict,
        `reservationAllocations[${i}].batchId must be null for non_batch positions.`,
      );
    }

    const qtyRes = parseInventoryScaledQuantity(item.remainingQty, {
      allowNegative: false,
      fieldName: `reservationAllocations[${i}].remainingQty`,
    });
    if (!qtyRes.valid) {
      const code =
        qtyRes.code === InventoryErrorCode.QuantityOverflow
          ? AvailabilityClassificationErrorCode.QuantityOverflow
          : AvailabilityClassificationErrorCode.InvalidQuantity;
      return fail(code, qtyRes.message);
    }

    if (
      item.warehouseScope !== 'attributed' &&
      item.warehouseScope !== 'legacy_unassigned' &&
      item.warehouseScope !== 'unresolved'
    ) {
      return fail(
        AvailabilityClassificationErrorCode.ValidationError,
        `reservationAllocations[${i}].warehouseScope must be "attributed", "legacy_unassigned", or "unresolved".`,
      );
    }
    let warehouseId: WarehouseId | null = null;
    if (item.warehouseScope === 'attributed') {
      const whRes = validateWarehouseId(item.warehouseId, `reservationAllocations[${i}].warehouseId`);
      if (!whRes.valid) {
        return fail(AvailabilityClassificationErrorCode.ValidationError, whRes.message);
      }
      warehouseId = whRes.value;
    } else if (item.warehouseId !== null) {
      return fail(
        AvailabilityClassificationErrorCode.PositionConflict,
        `reservationAllocations[${i}].warehouseId must be null when warehouseScope is "${item.warehouseScope}".`,
      );
    }

    const puKey = JSON.stringify([tRes.value, pRes.value]);
    const prevUnit = productUnitMap.get(puKey);
    if (prevUnit !== undefined && prevUnit !== uRes.value) {
      return fail(
        AvailabilityClassificationErrorCode.PositionConflict,
        `Conflicting baseUnitId for product "${pRes.value}" within tenant "${tRes.value}" in reservationAllocations.`,
      );
    }
    productUnitMap.set(puKey, uRes.value);

    // Exclude terminal reservations and closed allocations from active netting.
    if (isTerminalRes || allocStatus === ReservationAllocationStatus.Closed) {
      excludedTerminalCount += 1;
      continue;
    }
    if (qtyRes.value === 0n) {
      continue;
    }

    if (warehouseId === null) {
      unresolvedByProductKey.add(
        buildProductUnresolvedKey(tRes.value, pRes.value, item.trackingMode, batchId),
      );
      unresolvedAllocationIds.push(aIdRes.value as ReservationAllocationId);
      continue;
    }

    const posKey = buildAvailabilityPositionKey({
      tenantId: tRes.value as TenantId,
      warehouseScope: 'attributed',
      warehouseId,
      productId: pRes.value as ProductId,
      baseUnitId: uRes.value as UnitId,
      trackingMode: item.trackingMode,
      batchId,
    });
    const existing = activeByPosKey.get(posKey);
    if (existing) {
      const next = checkedAdd(existing.totalQty, qtyRes.value, 'activeReservedQty');
      if (!next.valid) return next;
      existing.totalQty = next.value;
      existing.count += 1;
    } else {
      activeByPosKey.set(posKey, {
        tenantId: tRes.value as TenantId,
        warehouseId,
        productId: pRes.value as ProductId,
        baseUnitId: uRes.value as UnitId,
        trackingMode: item.trackingMode,
        batchId,
        totalQty: qtyRes.value,
        count: 1,
      });
    }
  }

  unresolvedAllocationIds.sort(compareStringsCanonical);
  return {
    valid: true,
    value: { activeByPosKey, unresolvedByProductKey, unresolvedAllocationIds, excludedTerminalCount },
  };
}

function addException(list: AvailabilityExceptionCode[], code: AvailabilityExceptionCode): void {
  if (!list.includes(code)) {
    list.push(code);
  }
}

function evaluateExpiryForRecord(params: {
  readonly record: StockLocationCustodyRecord;
  readonly batchEvidence: AvailabilityBatchEvidenceRecord | undefined;
  readonly policy: {
    readonly expiryBoundaryPolicy: ExpiryBoundaryPolicy;
    readonly expiryTrackingRequired: boolean;
    readonly nearExpiryThresholdDays: number | null;
    readonly businessDate: string;
  };
}): {
  readonly classification: AvailabilityExpiryClassificationValue;
  readonly isExpired: boolean;
  readonly isMissingRequiredExpiry: boolean;
} {
  if (params.record.position.trackingMode === 'non_batch') {
    return {
      classification: 'not_applicable',
      isExpired: false,
      isMissingRequiredExpiry: false,
    };
  }
  const effectiveExpiry = params.batchEvidence
    ? params.batchEvidence.expiryDate
    : params.record.position.expiryDate;

  if (effectiveExpiry === null) {
    return {
      classification: ExpiryClassification.NoExpiry,
      isExpired: false,
      isMissingRequiredExpiry: params.policy.expiryTrackingRequired,
    };
  }

  const res = deriveExpiryClassification({
    expiryDate: effectiveExpiry,
    businessDate: params.policy.businessDate,
    boundaryPolicy: params.policy.expiryBoundaryPolicy,
    nearExpiryThresholdDays: params.policy.nearExpiryThresholdDays,
  });

  if (res.valid) {
    return {
      classification: res.value.classification,
      isExpired: res.value.isExpired,
      isMissingRequiredExpiry: false,
    };
  }

  // PolicyNotConfigured occurs strictly when NOT expired and nearExpiryThresholdDays is null.
  if (res.code === BatchErrorCode.PolicyNotConfigured) {
    return {
      classification: 'unclassified_not_expired',
      isExpired: false,
      isMissingRequiredExpiry: false,
    };
  }

  return {
    classification: ExpiryClassification.NoExpiry,
    isExpired: false,
    isMissingRequiredExpiry: params.policy.expiryTrackingRequired,
  };
}

// ---------------------------------------------------------------------------
// Public Pure Availability Classifier
// ---------------------------------------------------------------------------

/**
 * Deterministically classifies stock availability by composing P3.7.3-A/B/C
 * stock-location custody records with explicit P3.4 batch/expiry, P3.5
 * reservation allocation, P3.6 warehouse lifecycle, and P3.6.5 projection
 * freshness/completeness evidence.
 *
 * Guarantees:
 * - Zero double-counting and single subtraction of active P3.5 reservations.
 * - Exact BigInt scaled-integer conservation (`QUANTITY_SCALE = 1000`).
 * - Deeply frozen, locale-invariant, input-order-independent output.
 * - Zero mutation of caller inputs, zero clock calls, zero invented policies.
 */
export function classifyStockAvailability(
  rawInput: unknown,
): AvailabilityClassificationValidationResult<AvailabilityClassificationSnapshot> {
  if (!isPlainObject(rawInput)) {
    return fail(
      AvailabilityClassificationErrorCode.ValidationError,
      'AvailabilityClassificationInput must be a plain object.',
    );
  }
  const inputUnknown = assertAllowedKeys(
    rawInput,
    ALLOWED_INPUT_KEYS,
    'AvailabilityClassificationInput',
  );
  if (inputUnknown) return inputUnknown;

  let expectedTenantId: TenantId | undefined;
  if (rawInput.expectedTenantId !== undefined) {
    const tRes = validateId(rawInput.expectedTenantId, 'expectedTenantId');
    if (!tRes.valid) return tRes;
    expectedTenantId = tRes.value as TenantId;
  }

  const policyRes = resolvePolicy(rawInput.policy);
  if (!policyRes.valid) return policyRes;
  const policy = policyRes.value;

  // Validate P3.7.3-C context (reuses A hierarchy + optional B assignment context).
  const ctxRes = validateStockLocationCustodyContext(rawInput.records, rawInput.locationNodes, {
    ...(expectedTenantId !== undefined ? { expectedTenantId } : {}),
    ...(rawInput.rawCustodyAssignments !== undefined
      ? { rawCustodyAssignments: rawInput.rawCustodyAssignments }
      : {}),
  });
  if (!ctxRes.valid) {
    const code =
      ctxRes.code === 'STOCK_LOC_CUSTODY_TENANT_MISMATCH'
        ? AvailabilityClassificationErrorCode.TenantMismatch
        : ctxRes.code === 'STOCK_LOC_CUSTODY_AUTHORITY_VIOLATION'
          ? AvailabilityClassificationErrorCode.AuthorityViolation
          : ctxRes.code === 'STOCK_LOC_CUSTODY_POSITION_CONFLICT'
            ? AvailabilityClassificationErrorCode.PositionConflict
            : ctxRes.code === 'STOCK_LOC_CUSTODY_QUANTITY_OVERFLOW'
              ? AvailabilityClassificationErrorCode.QuantityOverflow
              : AvailabilityClassificationErrorCode.UpstreamContextInvalid;
    return fail(code, `Stock location custody context invalid: ${ctxRes.message}`, {
      upstreamCode: ctxRes.code,
    });
  }
  const ctx = ctxRes.value;

  // Detect conflicting baseUnitId per (tenantId, productId) across records + upstream evidence (OBS-CR-02).
  const productUnitMap = new Map<string, string>();
  for (const r of ctx.records) {
    const puKey = JSON.stringify([r.tenantId, r.position.productId]);
    const prevUnit = productUnitMap.get(puKey);
    if (prevUnit !== undefined && prevUnit !== (r.position.baseUnitId as string)) {
      return fail(
        AvailabilityClassificationErrorCode.PositionConflict,
        `Conflicting baseUnitId for product "${r.position.productId}" within tenant "${r.tenantId}".`,
        { productId: r.position.productId },
      );
    }
    productUnitMap.set(puKey, r.position.baseUnitId as string);
  }

  const whStatusRes = validateWarehouseStatuses(rawInput.warehouseStatuses, expectedTenantId);
  if (!whStatusRes.valid) return whStatusRes;
  const warehouseStatusMap = whStatusRes.value;

  const batchRes = validateBatchEvidence(rawInput.batchEvidence, expectedTenantId, productUnitMap);
  if (!batchRes.valid) return batchRes;
  const batchEvidenceMap = batchRes.value;

  const projRes = validateProjectionEvidence(rawInput.projectionEvidence, expectedTenantId);
  if (!projRes.valid) return projRes;
  const projectionEvidenceMap = projRes.value;

  const resvRes = validateReservationAllocations(
    rawInput.reservationAllocations,
    expectedTenantId,
    productUnitMap,
  );
  if (!resvRes.valid) return resvRes;
  const parsedReservations = resvRes.value;

  // Index locations, records, and superseded P3.7.3-B assignment IDs (for OBS-CR-01 detection).
  const locationById = new Map<string, LocationHierarchyNode>();
  for (const node of ctx.locationHierarchy.nodes) {
    locationById.set(node.locationId as string, node);
  }

  const recordById = new Map<string, StockLocationCustodyRecord>();
  for (const r of ctx.records) {
    recordById.set(r.recordId as string, r);
  }

  const supersededAssignmentIds = new Set<string>();
  const assignmentStageById = new Map<string, string | null>();
  if (ctx.custodyAssignmentContext !== null) {
    for (const a of ctx.custodyAssignmentContext.assignments) {
      assignmentStageById.set(a.assignmentId as string, a.custodyStage);
      if (a.priorAssignmentId !== null) {
        supersededAssignmentIds.add(a.priorAssignmentId as string);
      }
    }
  }

  const activeIdSet = new Set<string>(ctx.activeRecordIds);
  const excludedSupersededRecordCount = ctx.records.length - activeIdSet.size;
  const activeRecords = ctx.records
    .filter((r) => activeIdSet.has(r.recordId as string))
    .sort((a, b) => compareStringsCanonical(a.recordId as string, b.recordId as string));

  // Verify batchEvidence consistency against active batch-tracked records.
  for (const r of activeRecords) {
    if (r.position.trackingMode !== 'batch_tracked') continue;
    const bKey = buildBatchKey(r.tenantId, r.position.productId, r.position.batchId);
    const be = batchEvidenceMap.get(bKey);
    if (!be) continue;
    if ((be.baseUnitId as string) !== (r.position.baseUnitId as string)) {
      return fail(
        AvailabilityClassificationErrorCode.PositionConflict,
        `batchEvidence baseUnitId conflicts with record "${r.recordId}" for batch "${r.position.batchId}".`,
      );
    }
    if (be.expiryDate !== r.position.expiryDate) {
      return fail(
        AvailabilityClassificationErrorCode.PositionConflict,
        `batchEvidence expiryDate (${String(be.expiryDate)}) conflicts with record "${r.recordId}" (${String(r.position.expiryDate)}).`,
      );
    }
  }

  // Mutable working state per active record before reservation netting.
  interface RecordWorkItem {
    readonly record: StockLocationCustodyRecord;
    readonly node: LocationHierarchyNode;
    readonly warehouseScope: 'attributed' | 'legacy_unassigned' | 'non_warehouse';
    readonly warehouseId: WarehouseId | null;
    readonly positionKey: string;
    readonly qty: ScaledQuantity;
    readonly exceptions: AvailabilityExceptionCode[];
    readonly expiryClassification: AvailabilityExpiryClassificationValue;
    readonly warehouseStatusVerified: boolean;
    baseBucket: AvailabilityClassificationBucket;
    eligibleBeforeResv: ScaledQuantity;
    reservedAllocated: ScaledQuantity;
    eligibleUnreserved: ScaledQuantity;
    unavailable: ScaledQuantity;
    exceptionQty: ScaledQuantity;
  }

  const workItems: RecordWorkItem[] = [];
  const eligibleByPosKey = new Map<string, RecordWorkItem[]>();
  let anyException = parsedReservations.unresolvedAllocationIds.length > 0;

  for (const r of activeRecords) {
    const node = locationById.get(r.locationId as string)!;
    const qtyRes = parseInventoryScaledQuantity(r.quantity, {
      allowNegative: false,
      fieldName: `records[${r.recordId}].quantity`,
    });
    if (!qtyRes.valid) {
      return fail(AvailabilityClassificationErrorCode.InvalidQuantity, qtyRes.message);
    }
    const qty = qtyRes.value;

    const owningWhId = getOwningWarehouseId(node);
    const warehouseScope: 'attributed' | 'legacy_unassigned' | 'non_warehouse' =
      node.locationType === LocationType.LegacyUnassigned
        ? 'legacy_unassigned'
        : owningWhId !== null
          ? 'attributed'
          : 'non_warehouse';
    const warehouseId: WarehouseId | null = warehouseScope === 'attributed' ? owningWhId : null;

    const positionKey = buildAvailabilityPositionKey({
      tenantId: r.tenantId,
      warehouseScope,
      warehouseId,
      productId: r.position.productId,
      baseUnitId: r.position.baseUnitId,
      trackingMode: r.position.trackingMode,
      batchId: r.position.batchId,
    });

    const exceptions: AvailabilityExceptionCode[] = [];
    const batchEv =
      r.position.trackingMode === 'batch_tracked'
        ? batchEvidenceMap.get(buildBatchKey(r.tenantId, r.position.productId, r.position.batchId))
        : undefined;
    const expiryEval = evaluateExpiryForRecord({
      record: r,
      batchEvidence: batchEv,
      policy,
    });

    // Defensive checks for upstream OBS-CR-01 & OBS-CR-02 (without modifying C).
    if (r.priorRecordId !== null) {
      const prior = recordById.get(r.priorRecordId as string);
      if (prior) {
        const priorNode = locationById.get(prior.locationId as string);
        const priorWh = priorNode ? getOwningWarehouseId(priorNode) : null;
        if (
          (prior.locationId as string) !== (r.locationId as string) ||
          priorWh !== owningWhId ||
          (prior.position.productId as string) !== (r.position.productId as string) ||
          (prior.position.baseUnitId as string) !== (r.position.baseUnitId as string) ||
          prior.position.trackingMode !== r.position.trackingMode ||
          (prior.position.batchId as string | null) !== (r.position.batchId as string | null)
        ) {
          addException(exceptions, AvailabilityExceptionCode.CrossScopePriorChain);
        }
      }
    }
    if (r.custodyLink !== null) {
      const asgId = r.custodyLink.custodyAssignmentId as string;
      if (supersededAssignmentIds.has(asgId)) {
        addException(exceptions, AvailabilityExceptionCode.SupersededCustodyAssignment);
      }
      if (
        r.custodyLink.custodyStage === null &&
        assignmentStageById.has(asgId) &&
        assignmentStageById.get(asgId) !== null
      ) {
        addException(exceptions, AvailabilityExceptionCode.CustodyStageMismatch);
      }
      if (node.locationType !== LocationType.Vehicle && r.custodyLink.vehicleRef !== null) {
        addException(exceptions, AvailabilityExceptionCode.NonVehicleWithVehicleRef);
      }
    }
    if (
      node.locationType === LocationType.InTransit &&
      r.transferTrace !== null &&
      r.transferTrace.manifestId === null
    ) {
      addException(exceptions, AvailabilityExceptionCode.InTransitMissingManifest);
    }
    if (r.transferTrace !== null && r.transferTrace.dispositionBucket !== null) {
      const allowedLocs = DISPOSITION_ALLOWED_LOCATION_TYPES[r.transferTrace.dispositionBucket];
      if (!allowedLocs || !allowedLocs.includes(node.locationType)) {
        addException(exceptions, AvailabilityExceptionCode.DispositionLocationMismatch);
      }
      if (NON_SELLABLE_DISPOSITION_BUCKETS.has(r.transferTrace.dispositionBucket)) {
        addException(exceptions, AvailabilityExceptionCode.NonSellableDisposition);
      }
    }

    // Location-based classification.
    let isLocationException = false;
    switch (node.locationType) {
      case LocationType.InTransit:
        addException(exceptions, AvailabilityExceptionCode.LocationInTransit);
        isLocationException = true;
        break;
      case LocationType.Vehicle:
        addException(exceptions, AvailabilityExceptionCode.LocationInVehicle);
        isLocationException = true;
        break;
      case LocationType.ReceivingInspection:
        addException(exceptions, AvailabilityExceptionCode.LocationReceivingInspection);
        isLocationException = true;
        break;
      case LocationType.Quarantine:
        addException(exceptions, AvailabilityExceptionCode.LocationQuarantine);
        isLocationException = true;
        break;
      case LocationType.LegacyUnassigned:
        addException(exceptions, AvailabilityExceptionCode.LocationLegacyUnassigned);
        isLocationException = true;
        break;
      case LocationType.Warehouse:
        break;
    }

    // Warehouse lifecycle status (never invented when omitted).
    let warehouseStatusVerified = false;
    let isWarehouseInactive = false;
    if (warehouseId !== null) {
      const whKey = JSON.stringify([r.tenantId, warehouseId]);
      const st = warehouseStatusMap.get(whKey);
      if (st !== undefined) {
        warehouseStatusVerified = true;
        if (st === WarehouseLifecycleStatus.Inactive) {
          addException(exceptions, AvailabilityExceptionCode.WarehouseInactive);
          isWarehouseInactive = true;
        }
      }
    }

    // Projection freshness/completeness & ledger bucket checks for warehouse stock.
    let hasProjectionException = false;
    let isLedgerUnavailable = false;
    if (node.locationType === LocationType.Warehouse && warehouseId !== null) {
      const projKey = buildProductBatchLookupKey(
        r.tenantId,
        warehouseId,
        r.position.productId,
        r.position.trackingMode,
        r.position.batchId,
      );
      const proj = projectionEvidenceMap.get(projKey);
      if (!proj) {
        addException(exceptions, AvailabilityExceptionCode.ProjectionEvidenceUnverified);
        hasProjectionException = true;
      } else {
        if (proj.freshnessStatus === 'stale_behind' || proj.freshnessStatus === 'ahead_conflict') {
          addException(exceptions, AvailabilityExceptionCode.StaleProjection);
          hasProjectionException = true;
        } else if (proj.freshnessStatus === 'missing_projection') {
          addException(exceptions, AvailabilityExceptionCode.MissingProjection);
          hasProjectionException = true;
        } else if (proj.freshnessStatus === 'unverifiable') {
          addException(exceptions, AvailabilityExceptionCode.UnverifiableProjection);
          hasProjectionException = true;
        }
        if (proj.completenessStatus !== 'complete') {
          addException(exceptions, AvailabilityExceptionCode.IncompleteProjection);
          hasProjectionException = true;
        }
        if (proj.ledgerStockBucket === StockBucket.Unavailable) {
          addException(exceptions, AvailabilityExceptionCode.LedgerBucketUnavailable);
          isLedgerUnavailable = true;
        }
      }
    }

    // Batch lifecycle & expiry checks (for batch-tracked warehouse stock).
    let isBatchUnavailable = false;
    let isMissingBatchEvidence = false;
    if (r.position.trackingMode === 'batch_tracked') {
      if (!batchEv) {
        if (node.locationType === LocationType.Warehouse) {
          addException(exceptions, AvailabilityExceptionCode.MissingBatchEvidence);
          isMissingBatchEvidence = true;
        }
      } else {
        if (batchEv.lifecycleStatus === BatchLifecycleStatus.Quarantined) {
          addException(exceptions, AvailabilityExceptionCode.BatchQuarantined);
          isBatchUnavailable = true;
        } else if (batchEv.lifecycleStatus === BatchLifecycleStatus.Blocked) {
          addException(exceptions, AvailabilityExceptionCode.BatchBlocked);
          isBatchUnavailable = true;
        } else if (batchEv.lifecycleStatus === BatchLifecycleStatus.Archived) {
          addException(exceptions, AvailabilityExceptionCode.BatchArchived);
          isBatchUnavailable = true;
        }
      }
      if (expiryEval.isExpired) {
        addException(exceptions, AvailabilityExceptionCode.BatchExpired);
        isBatchUnavailable = true;
      }
      if (expiryEval.isMissingRequiredExpiry) {
        addException(exceptions, AvailabilityExceptionCode.MissingExpiryDate);
        isBatchUnavailable = true;
      }
    }

    // Unresolved (non-attributed/legacy) active reservation matching this product/batch.
    const unresKey = buildProductUnresolvedKey(
      r.tenantId,
      r.position.productId,
      r.position.trackingMode,
      r.position.batchId,
    );
    const hasUnresolvedResv =
      node.locationType === LocationType.Warehouse &&
      parsedReservations.unresolvedByProductKey.has(unresKey);
    if (hasUnresolvedResv) {
      addException(exceptions, AvailabilityExceptionCode.UnresolvedReservationAttribution);
    }

    const hasCustodyOrStructuralException = exceptions.some(
      (c) =>
        c === AvailabilityExceptionCode.CrossScopePriorChain ||
        c === AvailabilityExceptionCode.SupersededCustodyAssignment ||
        c === AvailabilityExceptionCode.NonVehicleWithVehicleRef ||
        c === AvailabilityExceptionCode.InTransitMissingManifest ||
        c === AvailabilityExceptionCode.DispositionLocationMismatch ||
        c === AvailabilityExceptionCode.CustodyStageMismatch,
    );
    const hasNonSellableWarehouseDisposition =
      node.locationType === LocationType.Warehouse &&
      exceptions.includes(AvailabilityExceptionCode.NonSellableDisposition);

    // Deterministic primary classification priority (fail-closed):
    // 1) Custody/location/projection/missing-batch/unresolved-reservation exceptions
    // 2) Unavailable (batch status, expiry, missing required expiry, inactive warehouse,
    //    unavailable ledger bucket, non-sellable disposition at warehouse)
    // 3) Eligible (subject to single subtraction of active P3.5 reservations below)
    let baseBucket: AvailabilityClassificationBucket;
    if (
      isLocationException ||
      hasCustodyOrStructuralException ||
      hasProjectionException ||
      isMissingBatchEvidence ||
      hasUnresolvedResv
    ) {
      baseBucket = AvailabilityClassificationBucket.CustodyLocationException;
    } else if (
      isWarehouseInactive ||
      isLedgerUnavailable ||
      isBatchUnavailable ||
      hasNonSellableWarehouseDisposition
    ) {
      baseBucket = AvailabilityClassificationBucket.Unavailable;
    } else {
      baseBucket = AvailabilityClassificationBucket.EligibleUnreserved;
    }

    if (exceptions.length > 0) {
      anyException = true;
    }

    const item: RecordWorkItem = {
      record: r,
      node,
      warehouseScope,
      warehouseId,
      positionKey,
      qty,
      exceptions,
      expiryClassification: expiryEval.classification,
      warehouseStatusVerified,
      baseBucket,
      eligibleBeforeResv:
        baseBucket === AvailabilityClassificationBucket.EligibleUnreserved ? qty : zeroQty(),
      reservedAllocated: zeroQty(),
      eligibleUnreserved:
        baseBucket === AvailabilityClassificationBucket.EligibleUnreserved ? qty : zeroQty(),
      unavailable: baseBucket === AvailabilityClassificationBucket.Unavailable ? qty : zeroQty(),
      exceptionQty:
        baseBucket === AvailabilityClassificationBucket.CustodyLocationException
          ? qty
          : zeroQty(),
    };
    workItems.push(item);

    if (baseBucket === AvailabilityClassificationBucket.EligibleUnreserved) {
      const list = eligibleByPosKey.get(positionKey);
      if (list) list.push(item);
      else eligibleByPosKey.set(positionKey, [item]);
    }
  }

  // Single subtraction of active P3.5 reservation allocations across eligible records
  // in canonical recordId order (never subtracted twice, never silently dropped).
  interface PositionAgg {
    readonly positionKey: string;
    readonly tenantId: TenantId;
    readonly warehouseScope: 'attributed' | 'legacy_unassigned' | 'non_warehouse';
    readonly warehouseId: WarehouseId | null;
    readonly productId: ProductId;
    readonly baseUnitId: UnitId;
    readonly trackingMode: InventoryPositionTrackingMode;
    readonly batchId: BatchId | null;
    readonly expiryDate: string | null;
    totalObserved: ScaledQuantity;
    warehouseQty: ScaledQuantity;
    receivingInspectionQty: ScaledQuantity;
    quarantineQty: ScaledQuantity;
    inTransitQty: ScaledQuantity;
    vehicleQty: ScaledQuantity;
    legacyUnassignedQty: ScaledQuantity;
    eligibleQty: ScaledQuantity;
    activeReservedQty: ScaledQuantity;
    reservedAgainstEligibleQty: ScaledQuantity;
    unbackedOverReservedQty: ScaledQuantity;
    eligibleUnreservedQty: ScaledQuantity;
    unavailableQty: ScaledQuantity;
    custodyLocationExceptionQty: ScaledQuantity;
    expiryClassification: AvailabilityExpiryClassificationValue;
    activeRecordCount: number;
    activeReservationAllocationCount: number;
    warehouseStatusVerified: boolean;
    readonly exceptions: AvailabilityExceptionCode[];
  }

  const posAggMap = new Map<string, PositionAgg>();

  function getOrCreatePosAgg(init: {
    readonly positionKey: string;
    readonly tenantId: TenantId;
    readonly warehouseScope: 'attributed' | 'legacy_unassigned' | 'non_warehouse';
    readonly warehouseId: WarehouseId | null;
    readonly productId: ProductId;
    readonly baseUnitId: UnitId;
    readonly trackingMode: InventoryPositionTrackingMode;
    readonly batchId: BatchId | null;
    readonly expiryDate: string | null;
    readonly expiryClassification: AvailabilityExpiryClassificationValue;
    readonly warehouseStatusVerified: boolean;
  }): PositionAgg {
    const existing = posAggMap.get(init.positionKey);
    if (existing) return existing;
    const created: PositionAgg = {
      ...init,
      totalObserved: zeroQty(),
      warehouseQty: zeroQty(),
      receivingInspectionQty: zeroQty(),
      quarantineQty: zeroQty(),
      inTransitQty: zeroQty(),
      vehicleQty: zeroQty(),
      legacyUnassignedQty: zeroQty(),
      eligibleQty: zeroQty(),
      activeReservedQty: zeroQty(),
      reservedAgainstEligibleQty: zeroQty(),
      unbackedOverReservedQty: zeroQty(),
      eligibleUnreservedQty: zeroQty(),
      unavailableQty: zeroQty(),
      custodyLocationExceptionQty: zeroQty(),
      activeRecordCount: 0,
      activeReservationAllocationCount: 0,
      exceptions: [],
    };
    posAggMap.set(init.positionKey, created);
    return created;
  }

  // First, apply reservation netting once per attributed position key.
  for (const [posKey, resvEntry] of parsedReservations.activeByPosKey.entries()) {
    let remainingToAllocate = resvEntry.totalQty;
    const eligibleItems = eligibleByPosKey.get(posKey) ?? [];
    for (const item of eligibleItems) {
      if (remainingToAllocate === 0n) break;
      const take =
        item.eligibleUnreserved <= remainingToAllocate
          ? item.eligibleUnreserved
          : remainingToAllocate;
      item.reservedAllocated = addQuantity(item.reservedAllocated, take);
      item.eligibleUnreserved = subtractQuantity(item.eligibleUnreserved, take);
      remainingToAllocate = subtractQuantity(remainingToAllocate, take);
      if (item.eligibleUnreserved === 0n && item.reservedAllocated > 0n) {
        item.baseBucket = AvailabilityClassificationBucket.Reserved;
      }
    }

    const batchEv =
      resvEntry.trackingMode === 'batch_tracked' && resvEntry.batchId !== null
        ? batchEvidenceMap.get(
            buildBatchKey(resvEntry.tenantId, resvEntry.productId, resvEntry.batchId),
          )
        : undefined;
    const agg = getOrCreatePosAgg({
      positionKey: posKey,
      tenantId: resvEntry.tenantId,
      warehouseScope: 'attributed',
      warehouseId: resvEntry.warehouseId,
      productId: resvEntry.productId,
      baseUnitId: resvEntry.baseUnitId,
      trackingMode: resvEntry.trackingMode,
      batchId: resvEntry.batchId,
      expiryDate: batchEv ? batchEv.expiryDate : null,
      expiryClassification:
        resvEntry.trackingMode === 'non_batch' ? 'not_applicable' : ExpiryClassification.NoExpiry,
      warehouseStatusVerified: warehouseStatusMap.has(
        JSON.stringify([resvEntry.tenantId, resvEntry.warehouseId]),
      ),
    });
    const nextResv = checkedAdd(agg.activeReservedQty, resvEntry.totalQty, 'activeReservedQty');
    if (!nextResv.valid) return nextResv;
    agg.activeReservedQty = nextResv.value;
    agg.activeReservationAllocationCount += resvEntry.count;
    if (remainingToAllocate > 0n) {
      agg.unbackedOverReservedQty = remainingToAllocate;
      addException(agg.exceptions, AvailabilityExceptionCode.OverReserved);
      anyException = true;
    }
  }

  // Aggregate all active record items into position summaries + global totals.
  let tObserved = zeroQty();
  let tWarehouse = zeroQty();
  let tRecv = zeroQty();
  let tQuar = zeroQty();
  let tTransit = zeroQty();
  let tVehicle = zeroQty();
  let tLegacy = zeroQty();
  let tEligible = zeroQty();
  let tActiveReserved = zeroQty();
  let tReservedBacked = zeroQty();
  let tUnbacked = zeroQty();
  let tEligibleUnreserved = zeroQty();
  let tUnavailable = zeroQty();
  let tException = zeroQty();

  const frozenRecords: ClassifiedStockLocationRecord[] = [];
  for (const item of workItems) {
    const r = item.record;
    const agg = getOrCreatePosAgg({
      positionKey: item.positionKey,
      tenantId: r.tenantId,
      warehouseScope: item.warehouseScope,
      warehouseId: item.warehouseId,
      productId: r.position.productId,
      baseUnitId: r.position.baseUnitId,
      trackingMode: r.position.trackingMode,
      batchId: r.position.batchId,
      expiryDate: r.position.expiryDate,
      expiryClassification: item.expiryClassification,
      warehouseStatusVerified: item.warehouseStatusVerified,
    });
    if (agg.activeRecordCount === 0) {
      agg.expiryClassification = item.expiryClassification;
      agg.warehouseStatusVerified = item.warehouseStatusVerified;
    } else {
      agg.warehouseStatusVerified = agg.warehouseStatusVerified && item.warehouseStatusVerified;
    }

    const addObs = checkedAdd(agg.totalObserved, item.qty, 'totalObservedQty');
    if (!addObs.valid) return addObs;
    agg.totalObserved = addObs.value;

    switch (item.node.locationType) {
      case LocationType.Warehouse: {
        const s = checkedAdd(agg.warehouseQty, item.qty, 'warehouseQty');
        if (!s.valid) return s;
        agg.warehouseQty = s.value;
        break;
      }
      case LocationType.ReceivingInspection: {
        const s = checkedAdd(agg.receivingInspectionQty, item.qty, 'receivingInspectionQty');
        if (!s.valid) return s;
        agg.receivingInspectionQty = s.value;
        break;
      }
      case LocationType.Quarantine: {
        const s = checkedAdd(agg.quarantineQty, item.qty, 'quarantineQty');
        if (!s.valid) return s;
        agg.quarantineQty = s.value;
        break;
      }
      case LocationType.InTransit: {
        const s = checkedAdd(agg.inTransitQty, item.qty, 'inTransitQty');
        if (!s.valid) return s;
        agg.inTransitQty = s.value;
        break;
      }
      case LocationType.Vehicle: {
        const s = checkedAdd(agg.vehicleQty, item.qty, 'vehicleQty');
        if (!s.valid) return s;
        agg.vehicleQty = s.value;
        break;
      }
      case LocationType.LegacyUnassigned: {
        const s = checkedAdd(agg.legacyUnassignedQty, item.qty, 'legacyUnassignedQty');
        if (!s.valid) return s;
        agg.legacyUnassignedQty = s.value;
        break;
      }
    }

    agg.eligibleQty = addQuantity(agg.eligibleQty, item.eligibleBeforeResv);
    agg.reservedAgainstEligibleQty = addQuantity(
      agg.reservedAgainstEligibleQty,
      item.reservedAllocated,
    );
    agg.eligibleUnreservedQty = addQuantity(agg.eligibleUnreservedQty, item.eligibleUnreserved);
    agg.unavailableQty = addQuantity(agg.unavailableQty, item.unavailable);
    agg.custodyLocationExceptionQty = addQuantity(
      agg.custodyLocationExceptionQty,
      item.exceptionQty,
    );
    agg.activeRecordCount += 1;
    for (const ex of item.exceptions) addException(agg.exceptions, ex);

    const sortedExceptions = [...item.exceptions].sort(compareStringsCanonical);
    frozenRecords.push(
      Object.freeze({
        recordId: r.recordId,
        tenantId: r.tenantId,
        locationId: r.locationId,
        locationType: item.node.locationType,
        warehouseScope: item.warehouseScope,
        warehouseId: item.warehouseId,
        productId: r.position.productId,
        baseUnitId: r.position.baseUnitId,
        trackingMode: r.position.trackingMode,
        batchId: r.position.batchId,
        expiryDate: r.position.expiryDate,
        positionKey: item.positionKey,
        observedQty: serializeScaledQuantity(item.qty),
        primaryBucket: item.baseBucket,
        eligibleQtyBeforeReservation: serializeScaledQuantity(item.eligibleBeforeResv),
        reservedQtyAllocated: serializeScaledQuantity(item.reservedAllocated),
        eligibleUnreservedQty: serializeScaledQuantity(item.eligibleUnreserved),
        unavailableQty: serializeScaledQuantity(item.unavailable),
        custodyLocationExceptionQty: serializeScaledQuantity(item.exceptionQty),
        expiryClassification: item.expiryClassification,
        hasCustodyLink: r.custodyLink !== null,
        warehouseStatusVerified: item.warehouseStatusVerified,
        dispositionBucket: r.transferTrace ? r.transferTrace.dispositionBucket : null,
        exceptionCodes: Object.freeze(sortedExceptions),
        ...NON_CLAIMS,
      }),
    );
  }

  const frozenPositions: ClassifiedPositionAvailabilitySummary[] = [];
  const sortedPosKeys = [...posAggMap.keys()].sort(compareStringsCanonical);
  for (const key of sortedPosKeys) {
    const agg = posAggMap.get(key)!;
    const addT = (
      cur: ScaledQuantity,
      delta: ScaledQuantity,
      label: string,
    ): AvailabilityClassificationValidationResult<ScaledQuantity> =>
      checkedAdd(cur, delta, label);

    const nObs = addT(tObserved, agg.totalObserved, 'totals.totalObservedQty');
    if (!nObs.valid) return nObs;
    tObserved = nObs.value;
    const nWh = addT(tWarehouse, agg.warehouseQty, 'totals.warehouseQty');
    if (!nWh.valid) return nWh;
    tWarehouse = nWh.value;
    const nRecv = addT(tRecv, agg.receivingInspectionQty, 'totals.receivingInspectionQty');
    if (!nRecv.valid) return nRecv;
    tRecv = nRecv.value;
    const nQuar = addT(tQuar, agg.quarantineQty, 'totals.quarantineQty');
    if (!nQuar.valid) return nQuar;
    tQuar = nQuar.value;
    const nTr = addT(tTransit, agg.inTransitQty, 'totals.inTransitQty');
    if (!nTr.valid) return nTr;
    tTransit = nTr.value;
    const nVeh = addT(tVehicle, agg.vehicleQty, 'totals.vehicleQty');
    if (!nVeh.valid) return nVeh;
    tVehicle = nVeh.value;
    const nLeg = addT(tLegacy, agg.legacyUnassignedQty, 'totals.legacyUnassignedQty');
    if (!nLeg.valid) return nLeg;
    tLegacy = nLeg.value;

    tEligible = addQuantity(tEligible, agg.eligibleQty);
    const nActResv = addT(tActiveReserved, agg.activeReservedQty, 'totals.activeReservedQty');
    if (!nActResv.valid) return nActResv;
    tActiveReserved = nActResv.value;
    tReservedBacked = addQuantity(tReservedBacked, agg.reservedAgainstEligibleQty);
    const nUnb = addT(tUnbacked, agg.unbackedOverReservedQty, 'totals.unbackedOverReservedQty');
    if (!nUnb.valid) return nUnb;
    tUnbacked = nUnb.value;
    tEligibleUnreserved = addQuantity(tEligibleUnreserved, agg.eligibleUnreservedQty);
    tUnavailable = addQuantity(tUnavailable, agg.unavailableQty);
    tException = addQuantity(tException, agg.custodyLocationExceptionQty);

    const physWh = addQuantity(
      addQuantity(agg.warehouseQty, agg.receivingInspectionQty),
      agg.quarantineQty,
    );
    const bucketSum = addQuantity(
      addQuantity(agg.eligibleUnreservedQty, agg.reservedAgainstEligibleQty),
      addQuantity(agg.unavailableQty, agg.custodyLocationExceptionQty),
    );
    const locSum = addQuantity(
      addQuantity(physWh, agg.inTransitQty),
      addQuantity(agg.vehicleQty, agg.legacyUnassignedQty),
    );
    if (bucketSum !== agg.totalObserved || locSum !== agg.totalObserved) {
      return fail(
        AvailabilityClassificationErrorCode.PositionConflict,
        `Internal conservation invariant failed for position "${key}".`,
      );
    }

    frozenPositions.push(
      Object.freeze({
        positionKey: agg.positionKey,
        tenantId: agg.tenantId,
        warehouseScope: agg.warehouseScope,
        warehouseId: agg.warehouseId,
        productId: agg.productId,
        baseUnitId: agg.baseUnitId,
        trackingMode: agg.trackingMode,
        batchId: agg.batchId,
        expiryDate: agg.expiryDate,
        totalObservedQty: serializeScaledQuantity(agg.totalObserved),
        physicallyPresentAtWarehouseQty: serializeScaledQuantity(physWh),
        locationBreakdown: Object.freeze({
          warehouseQty: serializeScaledQuantity(agg.warehouseQty),
          receivingInspectionQty: serializeScaledQuantity(agg.receivingInspectionQty),
          quarantineQty: serializeScaledQuantity(agg.quarantineQty),
          inTransitQty: serializeScaledQuantity(agg.inTransitQty),
          vehicleQty: serializeScaledQuantity(agg.vehicleQty),
          legacyUnassignedQty: serializeScaledQuantity(agg.legacyUnassignedQty),
        }),
        eligibleQty: serializeScaledQuantity(agg.eligibleQty),
        activeReservedQty: serializeScaledQuantity(agg.activeReservedQty),
        reservedAgainstEligibleQty: serializeScaledQuantity(agg.reservedAgainstEligibleQty),
        unbackedOverReservedQty: serializeScaledQuantity(agg.unbackedOverReservedQty),
        eligibleUnreservedQty: serializeScaledQuantity(agg.eligibleUnreservedQty),
        unavailableQty: serializeScaledQuantity(agg.unavailableQty),
        custodyLocationExceptionQty: serializeScaledQuantity(agg.custodyLocationExceptionQty),
        expiryClassification: agg.expiryClassification,
        activeRecordCount: agg.activeRecordCount,
        activeReservationAllocationCount: agg.activeReservationAllocationCount,
        warehouseStatusVerified: agg.warehouseStatusVerified,
        exceptionCodes: Object.freeze([...agg.exceptions].sort(compareStringsCanonical)),
        conservationVerified: true,
        doubleCountingPrevented: true,
        ...NON_CLAIMS,
      }),
    );
  }

  const totalPhysWh = addQuantity(addQuantity(tWarehouse, tRecv), tQuar);

  // Guard resolvedTenant consistency (OBS-CR-03 lesson applied in D without modifying C).
  const allTenants = new Set<string>();
  for (const r of frozenRecords) allTenants.add(r.tenantId);
  for (const p of frozenPositions) allTenants.add(p.tenantId);
  for (const n of ctx.locationHierarchy.nodes) allTenants.add(n.tenantId);
  const resolvedTenant: TenantId | null =
    expectedTenantId ?? (allTenants.size === 1 ? ([...allTenants][0] as TenantId) : null);

  return {
    valid: true,
    value: Object.freeze({
      status: anyException ? 'classified_with_exceptions' : 'classified',
      tenantId: resolvedTenant,
      businessDate: policy.businessDate,
      availabilityBasis: 'physical_available',
      reservationSubtractedOnce: true,
      conservationVerified: true,
      doubleCountingPrevented: true,
      records: Object.freeze(frozenRecords),
      positions: Object.freeze(frozenPositions),
      totals: Object.freeze({
        totalObservedQty: serializeScaledQuantity(tObserved),
        physicallyPresentAtWarehouseQty: serializeScaledQuantity(totalPhysWh),
        locationBreakdown: Object.freeze({
          warehouseQty: serializeScaledQuantity(tWarehouse),
          receivingInspectionQty: serializeScaledQuantity(tRecv),
          quarantineQty: serializeScaledQuantity(tQuar),
          inTransitQty: serializeScaledQuantity(tTransit),
          vehicleQty: serializeScaledQuantity(tVehicle),
          legacyUnassignedQty: serializeScaledQuantity(tLegacy),
        }),
        eligibleQty: serializeScaledQuantity(tEligible),
        activeReservedQty: serializeScaledQuantity(tActiveReserved),
        reservedAgainstEligibleQty: serializeScaledQuantity(tReservedBacked),
        unbackedOverReservedQty: serializeScaledQuantity(tUnbacked),
        eligibleUnreservedQty: serializeScaledQuantity(tEligibleUnreserved),
        unavailableQty: serializeScaledQuantity(tUnavailable),
        custodyLocationExceptionQty: serializeScaledQuantity(tException),
      }),
      excludedSupersededRecordCount,
      excludedTerminalReservationCount: parsedReservations.excludedTerminalCount,
      unresolvedReservationAllocationIds: Object.freeze(
        parsedReservations.unresolvedAllocationIds,
      ),
      stockLocationContext: ctx,
      trackedUpstreamObservations: TRACKED_UPSTREAM_CR_OBSERVATIONS,
      unresolvedPolicyDecisions: UNRESOLVED_AVAILABILITY_CLASSIFICATION_POLICY_DECISIONS,
      ...NON_CLAIMS,
    }),
  };
}
