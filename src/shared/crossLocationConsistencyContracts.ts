/**
 * Shared Pure, Deterministic Cross-Location Stock Consistency Contracts
 * for DISTROVA Phase 2 (P3.7.3-E).
 *
 * DB-agnostic, isomorphic, strictly pure, read-only, deterministic, and
 * non-mutating.
 *
 * Composes existing canonical DISTROVA authorities without duplicating them:
 * - P3.7.3-D (`availabilityClassificationContracts.ts`):
 *   `classifyStockAvailability`, `buildAvailabilityPositionKey`,
 *   `AvailabilityClassificationSnapshot`, `AvailabilityClassificationErrorCode`,
 *   `AvailabilityExceptionCode`, `AvailabilityProjectionFreshnessStatus`,
 *   `TRACKED_UPSTREAM_CR_OBSERVATIONS`
 * - P3.7.3-C (`stockLocationCustodyRecords.ts`):
 *   `StockLocationCustodyRecord`, `StockLocationCustodyRecordId`
 * - P3.7.3-B (`custodyAssignmentContracts.ts`):
 *   `CustodyAssignmentId`
 * - P3.7.3-A (`locationContracts.ts`):
 *   `LocationId`, `LocationType`, `LocationHierarchyNode`,
 *   `getOwningWarehouseId`
 * - P3.7.2-B (`custodyContracts.ts`):
 *   `ExclusiveCustodyClaim`, `AllocationDispositionSnapshot`,
 *   `DISPOSITION_BUCKET_KEYS`, `DispositionBucketKey`,
 *   `validateNoExclusiveCustodyConflict`,
 *   `validateBatchConservationAcrossSnapshots`, `CustodyRecordId`
 * - P3.6 / P3.3 (`warehouse.ts`, `inventory.ts`):
 *   `WarehouseId`, `validateWarehouseId`, `InventoryPositionTrackingMode`,
 *   `MAX_INVENTORY_SCALED_QUANTITY`, `InventoryErrorCode`,
 *   `parseInventoryScaledQuantity`
 * - P3.4 (`batchInventory.ts`):
 *   `BatchId`, `BatchProjectionCompletenessStatus`,
 *   `validateBatchIdentifierStrict`
 * - P3.5 (`inventoryReservation.ts`):
 *   `ReservationAllocationStatus`, `ReservationStatus`,
 *   `TERMINAL_RESERVATION_STATUSES`
 * - Foundation (`quantity.ts`, `security.ts`, `catalogue.ts`, `catalogueTaxonomy.ts`):
 *   `ScaledQuantity`, `addQuantity`, `subtractQuantity`, `asScaledQuantity`,
 *   `serializeScaledQuantity`, `TenantId`, `ProductId`, `UnitId`
 *
 * STRICT SCOPE BOUNDARIES (P3.7.3-E):
 * - Pure read-only cross-location stock consistency validation ONLY.
 * - Does NOT create a second stock ledger, availability planner, reservation
 *   authority, FEFO engine, location registry, or custody state machine.
 * - Does NOT perform DB, schema, migration, API, UI, RBAC, or posting work.
 * - Does NOT invent owner-policy defaults.
 * - Does NOT silently claim upstream `OBS-CR-01`–`04` or `OBS-DR-01`–`04` are
 *   resolved in C or D (both registers remain explicitly OPEN upstream).
 * - Preserves `WAREHOUSE_POSTING_DISABLED` and all existing governance guards.
 */

import {
  AvailabilityClassificationErrorCode,
  AvailabilityExceptionCode,
  buildAvailabilityPositionKey,
  classifyStockAvailability,
  TRACKED_UPSTREAM_CR_OBSERVATIONS,
  type AvailabilityClassificationInput,
  type AvailabilityClassificationSnapshot,
  type AvailabilityProjectionFreshnessStatus,
} from './availabilityClassificationContracts.ts';
import {
  validateBatchIdentifierStrict,
  type BatchId,
  type BatchProjectionCompletenessStatus,
} from './batchInventory.ts';
import type { ProductId } from './catalogue.ts';
import type { UnitId } from './catalogueTaxonomy.ts';
import {
  buildCustodyAllocationKey,
  DISPOSITION_BUCKET_KEYS,
  validateBatchConservationAcrossSnapshots,
  validateCustodyPhysicalLocation,
  validateCustodyPositionRef,
  validateNoExclusiveCustodyConflict,
  validateResponsibleCustodian,
  type AllocationDispositionSnapshot,
  type CustodyRecordId,
  type DispositionBucketKey,
  type ExclusiveCustodyClaim,
} from './custodyContracts.ts';
import {
  InventoryErrorCode,
  MAX_INVENTORY_SCALED_QUANTITY,
  parseInventoryScaledQuantity,
} from './inventory.ts';
import {
  ReservationAllocationStatus,
  TERMINAL_RESERVATION_STATUSES,
  type ReservationStatus,
} from './inventoryReservation.ts';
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
import type { TenantId } from './security.ts';
import type { StockLocationCustodyRecord } from './stockLocationCustodyRecords.ts';
import {
  validateWarehouseId,
  type InventoryPositionTrackingMode,
  type WarehouseId,
} from './warehouse.ts';

// ---------------------------------------------------------------------------
// Unresolved Owner Policies & Honest Upstream Finding Registers
// ---------------------------------------------------------------------------

export const UNRESOLVED_CROSS_LOCATION_CONSISTENCY_POLICY_DECISIONS = Object.freeze([
  'cross_location_stock_split_policy',
  'custody_record_correction_and_adjustment_policy',
  'discrepancy_write_off_approval_matrix',
  'adjacent_site_transit_policy',
  'legacy_unassigned_reconciliation_policy',
  'reference_balance_authoritative_source_policy',
  'multiple_simultaneous_custodians_per_location',
  'warehouse_posting_activation',
] as const);

export type UnresolvedCrossLocationConsistencyPolicyDecision =
  (typeof UNRESOLVED_CROSS_LOCATION_CONSISTENCY_POLICY_DECISIONS)[number];

/**
 * Honest tracking of open P3.7.3-D-R findings (`OBS-DR-01` through `OBS-DR-04`).
 * P3.7.3-E does NOT modify P3.7.3-C or P3.7.3-D, so all four remain OPEN upstream.
 * E applies defensive detection at the cross-location consistency boundary.
 */
export const TRACKED_UPSTREAM_DR_OBSERVATIONS = Object.freeze({
  'OBS-DR-01': Object.freeze({
    status: 'open_upstream_in_d' as const,
    summary:
      'Cross-scope priorRecordId chains are flagged in D, but the prior record is already excluded by C, suppressing its original warehouse quantity from totalObservedQty.',
    eLayerHandling:
      'E inspects full stockLocationContext.records (including superseded entries) and surfaces CROSS_SCOPE_PRIOR_CHAIN_SUPPRESSED_QTY with exact BigInt suppressedPriorQty.',
  }),
  'OBS-DR-02': Object.freeze({
    status: 'open_upstream_in_d' as const,
    summary:
      'Orphan reservation positions with batchEvidence.expiryDate report expiryClassification: "no_expiry"; reservation-initialized positions without batchEvidence retain expiryDate: null.',
    eLayerHandling:
      'E detects and emits ORPHAN_RESERVATION_EXPIRY_METADATA_MISMATCH and POSITION_EXPIRY_METADATA_DRIFT without modifying D.',
  }),
  'OBS-DR-03': Object.freeze({
    status: 'open_upstream_in_d' as const,
    summary:
      'When expectedTenantId is omitted, D resolvedTenant excludes auxiliary inputs; active reservations with remainingQty "0" skip silently; cross-source trackingMode conflicts are not rejected.',
    eLayerHandling:
      'E computes tenantId across ALL input sources (flagging TENANT_CONSISTENCY_MISMATCH), detects ZERO_QTY_ACTIVE_RESERVATION, and detects TRACKING_MODE_CONFLICT across all sources.',
  }),
  'OBS-DR-04': Object.freeze({
    status: 'open_upstream_in_d' as const,
    summary:
      'P3.7.3-D focused test-suite coverage gaps and package.json scripts.test drift (23 of 47 test files).',
    eLayerHandling:
      'E adds dedicated focused adversarial tests for E boundary paths; scripts.test drift remains untouched.',
  }),
} as const);

// ---------------------------------------------------------------------------
// Strict Non-Claim Flags (Always False in Pure Validation Layer)
// ---------------------------------------------------------------------------

export interface CrossLocationConsistencyNonClaims {
  readonly isPersisted: false;
  readonly isInventoryPosted: false;
  readonly isReconciliationExecuted: false;
  readonly grantsAccess: false;
  readonly authorizesAdjustmentOrWriteOff: false;
  readonly establishesFinalSellablePromise: false;
}

// ---------------------------------------------------------------------------
// Error Codes, Issue Codes & Envelopes
// ---------------------------------------------------------------------------

export enum CrossLocationConsistencyErrorCode {
  ValidationError = 'CROSS_LOC_VALIDATION_ERROR',
  UnknownField = 'CROSS_LOC_UNKNOWN_FIELD',
  TenantMismatch = 'CROSS_LOC_TENANT_MISMATCH',
  InvalidQuantity = 'CROSS_LOC_INVALID_QUANTITY',
  QuantityOverflow = 'CROSS_LOC_QUANTITY_OVERFLOW',
  DuplicateReferenceBalance = 'CROSS_LOC_DUPLICATE_REFERENCE_BALANCE',
  PositionConflict = 'CROSS_LOC_POSITION_CONFLICT',
  ExclusiveClaimInvalid = 'CROSS_LOC_EXCLUSIVE_CLAIM_INVALID',
  DispositionSnapshotInvalid = 'CROSS_LOC_DISPOSITION_SNAPSHOT_INVALID',
  UpstreamClassificationInvalid = 'CROSS_LOC_UPSTREAM_CLASSIFICATION_INVALID',
}

export enum CrossLocationConsistencyIssueCode {
  // Duplicate / double-counting across locations or custody scopes
  DuplicateStockClaimAcrossLocations = 'DUPLICATE_STOCK_CLAIM_ACROSS_LOCATIONS',
  DuplicateCustodyRecordAcrossLocations = 'DUPLICATE_CUSTODY_RECORD_ACROSS_LOCATIONS',
  ExclusiveCustodyClaimConflict = 'EXCLUSIVE_CUSTODY_CLAIM_CONFLICT',
  // Cross-scope, orphan, and structural reference integrity
  CrossScopePriorChainSuppressedQty = 'CROSS_SCOPE_PRIOR_CHAIN_SUPPRESSED_QTY',
  OrphanedReservationReference = 'ORPHANED_RESERVATION_REFERENCE',
  OrphanedWarehouseReference = 'ORPHANED_WAREHOUSE_REFERENCE',
  OrphanedExclusiveClaim = 'ORPHANED_EXCLUSIVE_CLAIM',
  OrphanedDispositionSnapshot = 'ORPHANED_DISPOSITION_SNAPSHOT',
  SupersededAssignmentReference = 'SUPERSEDED_ASSIGNMENT_REFERENCE',
  CustodyStageLocationMismatch = 'CUSTODY_STAGE_LOCATION_MISMATCH',
  NonVehicleWithVehicleRef = 'NON_VEHICLE_WITH_VEHICLE_REF',
  InTransitMissingManifest = 'IN_TRANSIT_MISSING_MANIFEST',
  DispositionLocationMismatch = 'DISPOSITION_LOCATION_MISMATCH',
  // Conflicting & stale cross-location evidence
  CrossLocationExpiryConflict = 'CROSS_LOCATION_EXPIRY_CONFLICT',
  CrossLocationBaseUnitConflict = 'CROSS_LOCATION_BASE_UNIT_CONFLICT',
  TrackingModeConflict = 'TRACKING_MODE_CONFLICT',
  ZeroQtyActiveReservation = 'ZERO_QTY_ACTIVE_RESERVATION',
  StaleReferenceBalance = 'STALE_REFERENCE_BALANCE',
  MissingReferenceBalance = 'MISSING_REFERENCE_BALANCE',
  IncompleteReferenceBalance = 'INCOMPLETE_REFERENCE_BALANCE',
  StaleOrMissingProjectionEvidence = 'STALE_OR_MISSING_PROJECTION_EVIDENCE',
  MissingBatchEvidence = 'MISSING_BATCH_EVIDENCE',
  UnresolvedReservationAttribution = 'UNRESOLVED_RESERVATION_ATTRIBUTION',
  OrphanReservationExpiryMetadataMismatch = 'ORPHAN_RESERVATION_EXPIRY_METADATA_MISMATCH',
  PositionExpiryMetadataDrift = 'POSITION_EXPIRY_METADATA_DRIFT',
  TenantConsistencyMismatch = 'TENANT_CONSISTENCY_MISMATCH',
  // Exact BigInt quantity conservation & reconciliation diagnostics
  ReferenceBalanceMismatch = 'REFERENCE_BALANCE_MISMATCH',
  DispositionQuantityExceeded = 'DISPOSITION_QUANTITY_EXCEEDED',
  DispositionQuantityShortfall = 'DISPOSITION_QUANTITY_SHORTFALL',
  DispositionBucketQuantityExceeded = 'DISPOSITION_BUCKET_QUANTITY_EXCEEDED',
  OverReservedPosition = 'OVER_RESERVED_POSITION',
  LegacyUnassignedStockPresent = 'LEGACY_UNASSIGNED_STOCK_PRESENT',
}

export type CrossLocationConsistencySeverity = 'error' | 'warning' | 'info';

export interface CrossLocationConsistencyIssue {
  readonly code: CrossLocationConsistencyIssueCode;
  readonly severity: CrossLocationConsistencySeverity;
  readonly message: string;
  readonly positionKey: string | null;
  readonly tenantId: TenantId | null;
  readonly warehouseId: WarehouseId | null;
  readonly locationIds: readonly string[];
  readonly recordIds: readonly string[];
  readonly details?: Readonly<Record<string, string | number | boolean | null>>;
}

export interface CrossLocationConsistencyFailure {
  readonly valid: false;
  readonly code: CrossLocationConsistencyErrorCode;
  readonly message: string;
  readonly details?: Readonly<Record<string, string | number | boolean | null>>;
}

export type CrossLocationConsistencyValidationResult<TValue = true> =
  | { readonly valid: true; readonly value: TValue }
  | CrossLocationConsistencyFailure;

// ---------------------------------------------------------------------------
// Input Contracts
// ---------------------------------------------------------------------------

export type CrossLocationWarehouseScope = 'attributed' | 'legacy_unassigned' | 'non_warehouse';

/**
 * Optional read-only reference/expected stock balance for a canonical position
 * (e.g., from P3.3/P3.4/P3.6.5 projection summaries). Never treated as sellable
 * authority or auto-applied to mutate stock-location records.
 */
export interface CrossLocationReferenceBalance {
  readonly tenantId: TenantId;
  readonly warehouseScope: CrossLocationWarehouseScope;
  readonly warehouseId: WarehouseId | null;
  readonly productId: ProductId;
  readonly baseUnitId: UnitId;
  readonly trackingMode: InventoryPositionTrackingMode;
  readonly batchId: BatchId | null;
  /** Non-negative scaled integer string (`QUANTITY_SCALE = 1000`). */
  readonly expectedQty: string;
  readonly freshnessStatus: AvailabilityProjectionFreshnessStatus;
  readonly completenessStatus: BatchProjectionCompletenessStatus;
}

export interface CrossLocationConsistencyInput {
  readonly expectedTenantId?: TenantId;
  readonly classificationInput: AvailabilityClassificationInput;
  readonly referenceBalances?: readonly CrossLocationReferenceBalance[];
  readonly exclusiveClaims?: readonly ExclusiveCustodyClaim[];
  readonly dispositionSnapshots?: readonly AllocationDispositionSnapshot[];
}

// ---------------------------------------------------------------------------
// Output Contracts (Deeply Frozen, Exact BigInt Strings)
// ---------------------------------------------------------------------------

export interface CrossLocationPositionReconciliation
  extends CrossLocationConsistencyNonClaims {
  readonly positionKey: string;
  readonly tenantId: TenantId;
  readonly warehouseScope: CrossLocationWarehouseScope;
  readonly warehouseId: WarehouseId | null;
  readonly productId: ProductId;
  readonly baseUnitId: UnitId;
  readonly trackingMode: InventoryPositionTrackingMode;
  readonly batchId: BatchId | null;
  readonly observedQty: string;
  readonly referenceQty: string | null;
  /** Signed exact BigInt `observedQty - referenceQty`, or `null` when no reference exists. */
  readonly deltaVsReferenceQty: string | null;
  readonly suppressedPriorQty: string;
  readonly eligibleUnreservedQty: string;
  readonly reservedAgainstEligibleQty: string;
  readonly activeReservedQty: string;
  readonly unbackedOverReservedQty: string;
  readonly unavailableQty: string;
  readonly custodyLocationExceptionQty: string;
  readonly locationCount: number;
  readonly locationIds: readonly string[];
  readonly hasCrossLocationDuplicate: boolean;
  readonly conservationVerified: boolean;
  readonly issueCodes: readonly CrossLocationConsistencyIssueCode[];
}

export interface CrossLocationTransferAllocationCheck
  extends CrossLocationConsistencyNonClaims {
  readonly tenantId: TenantId;
  readonly transferId: string;
  readonly transferLineId: string;
  readonly allocationId: string;
  readonly productId: ProductId;
  readonly baseUnitId: UnitId;
  readonly trackingMode: InventoryPositionTrackingMode;
  readonly batchId: BatchId | null;
  readonly dispatchedQty: string | null;
  readonly tracedQtyAcrossLocations: string;
  /** Signed exact BigInt `tracedQtyAcrossLocations - dispatchedQty`, or `null` when no snapshot exists. */
  readonly deltaVsDispatchedQty: string | null;
  readonly locationIds: readonly string[];
  readonly recordIds: readonly string[];
  readonly hasCrossLocationConflict: boolean;
  readonly issueCodes: readonly CrossLocationConsistencyIssueCode[];
}

export interface CrossLocationTotals {
  readonly totalObservedQty: string;
  readonly totalPhysicallyPresentAtWarehouseQty: string;
  readonly totalInTransitQty: string;
  readonly totalVehicleQty: string;
  readonly totalLegacyUnassignedQty: string;
  readonly totalEligibleUnreservedQty: string;
  readonly totalReservedAgainstEligibleQty: string;
  readonly totalActiveReservedQty: string;
  readonly totalUnbackedOverReservedQty: string;
  readonly totalUnavailableQty: string;
  readonly totalCustodyLocationExceptionQty: string;
  readonly totalSuppressedPriorQty: string;
  readonly totalReferenceQty: string | null;
  readonly totalDeltaVsReferenceQty: string | null;
}

export interface CrossLocationStockConsistencySnapshot
  extends CrossLocationConsistencyNonClaims {
  readonly status: 'consistent' | 'consistent_with_warnings' | 'inconsistent';
  readonly tenantId: TenantId | null;
  readonly businessDate: string;
  readonly conservationVerified: boolean;
  readonly doubleCountingDetected: boolean;
  readonly referenceComparisonPerformed: boolean;
  readonly totals: CrossLocationTotals;
  readonly positionReconciliations: readonly CrossLocationPositionReconciliation[];
  readonly transferAllocationChecks: readonly CrossLocationTransferAllocationCheck[];
  readonly issues: readonly CrossLocationConsistencyIssue[];
  readonly availabilitySnapshot: AvailabilityClassificationSnapshot;
  readonly trackedUpstreamCrObservations: typeof TRACKED_UPSTREAM_CR_OBSERVATIONS;
  readonly trackedUpstreamDrObservations: typeof TRACKED_UPSTREAM_DR_OBSERVATIONS;
  readonly unresolvedPolicyDecisions: readonly UnresolvedCrossLocationConsistencyPolicyDecision[];
}

// ---------------------------------------------------------------------------
// Internal Pure Helpers
// ---------------------------------------------------------------------------

const NON_CLAIMS: CrossLocationConsistencyNonClaims = Object.freeze({
  isPersisted: false,
  isInventoryPosted: false,
  isReconciliationExecuted: false,
  grantsAccess: false,
  authorizesAdjustmentOrWriteOff: false,
  establishesFinalSellablePromise: false,
});

const ALLOWED_INPUT_KEYS = new Set([
  'expectedTenantId',
  'classificationInput',
  'referenceBalances',
  'exclusiveClaims',
  'dispositionSnapshots',
]);

const ALLOWED_REFERENCE_BALANCE_KEYS = new Set([
  'tenantId',
  'warehouseScope',
  'warehouseId',
  'productId',
  'baseUnitId',
  'trackingMode',
  'batchId',
  'expectedQty',
  'freshnessStatus',
  'completenessStatus',
]);

const ALLOWED_EXCLUSIVE_CLAIM_KEYS = new Set([
  'claimId',
  'tenantId',
  'transferId',
  'position',
  'custodian',
  'location',
  'vehicleRef',
  'claimedQty',
  'exclusive',
  'custodyRecordId',
]);

const VALID_WAREHOUSE_SCOPES = new Set<string>([
  'attributed',
  'legacy_unassigned',
  'non_warehouse',
]);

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

const SEVERITY_ORDER: Readonly<Record<CrossLocationConsistencySeverity, number>> = Object.freeze(
  Object.assign(Object.create(null), {
    error: 0,
    warning: 1,
    info: 2,
  }),
);

function fail(
  code: CrossLocationConsistencyErrorCode,
  message: string,
  details?: Readonly<Record<string, string | number | boolean | null>>,
): CrossLocationConsistencyFailure {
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
): CrossLocationConsistencyFailure | null {
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) {
      return fail(
        CrossLocationConsistencyErrorCode.UnknownField,
        `Unexpected field "${key}" on ${label}.`,
        { field: key },
      );
    }
  }
  return null;
}

/** Locale-invariant UTF-16 code-unit comparator (immune to ICU/OS locale drift). */
function compareStringsCanonical(a: string, b: string): -1 | 0 | 1 {
  return a < b ? -1 : a > b ? 1 : 0;
}

function zeroQty(): ScaledQuantity {
  return asScaledQuantity(0n);
}

function checkedAdd(
  a: ScaledQuantity,
  b: ScaledQuantity,
  label: string,
): CrossLocationConsistencyValidationResult<ScaledQuantity> {
  const sum = addQuantity(a, b);
  if (sum > MAX_INVENTORY_SCALED_QUANTITY || sum < -MAX_INVENTORY_SCALED_QUANTITY) {
    return fail(
      CrossLocationConsistencyErrorCode.QuantityOverflow,
      `${label} exceeds supported 64-bit scaled quantity range.`,
    );
  }
  return { valid: true, value: sum };
}

function validateId(
  value: unknown,
  label: string,
): CrossLocationConsistencyValidationResult<string> {
  const res = validateBatchIdentifierStrict(value, label);
  if (!res.valid) {
    return fail(CrossLocationConsistencyErrorCode.ValidationError, res.message, { field: label });
  }
  return { valid: true, value: res.value };
}

function addIssueCode(
  list: CrossLocationConsistencyIssueCode[],
  code: CrossLocationConsistencyIssueCode,
): void {
  if (!list.includes(code)) list.push(code);
}

function buildTenantTransferKey(tenantId: string, transferId: string): string {
  return JSON.stringify([tenantId, transferId]);
}

function buildTransferAllocKey(
  tenantId: string,
  transferId: string,
  position: {
    readonly transferLineId: string;
    readonly allocationId: string;
    readonly productId: string;
    readonly baseUnitId: string;
    readonly trackingMode: InventoryPositionTrackingMode;
    readonly batchId: string | null;
  },
): string {
  return JSON.stringify([
    tenantId,
    transferId,
    position.transferLineId,
    position.allocationId,
    position.productId,
    position.baseUnitId,
    position.trackingMode,
    position.trackingMode === 'batch_tracked' ? position.batchId : null,
  ]);
}

function recordWarehouseScope(node: LocationHierarchyNode): {
  readonly scope: CrossLocationWarehouseScope;
  readonly warehouseId: WarehouseId | null;
} {
  const owningWh = getOwningWarehouseId(node);
  if (node.locationType === LocationType.LegacyUnassigned) {
    return { scope: 'legacy_unassigned', warehouseId: null };
  }
  if (owningWh !== null) {
    return { scope: 'attributed', warehouseId: owningWh };
  }
  return { scope: 'non_warehouse', warehouseId: null };
}

function parseReferenceBalances(
  raw: unknown,
  expectedTenantId: TenantId | undefined,
): CrossLocationConsistencyValidationResult<
  Map<string, { readonly entry: CrossLocationReferenceBalance; readonly qty: ScaledQuantity }>
> {
  const map = new Map<
    string,
    { readonly entry: CrossLocationReferenceBalance; readonly qty: ScaledQuantity }
  >();
  if (raw === undefined) return { valid: true, value: map };
  if (!Array.isArray(raw)) {
    return fail(
      CrossLocationConsistencyErrorCode.ValidationError,
      'referenceBalances must be an array.',
    );
  }

  for (let i = 0; i < raw.length; i += 1) {
    const item = raw[i];
    if (!isPlainObject(item)) {
      return fail(
        CrossLocationConsistencyErrorCode.ValidationError,
        `referenceBalances[${i}] must be a plain object.`,
      );
    }
    const unk = assertAllowedKeys(
      item,
      ALLOWED_REFERENCE_BALANCE_KEYS,
      `referenceBalances[${i}]`,
    );
    if (unk) return unk;

    const tRes = validateId(item.tenantId, `referenceBalances[${i}].tenantId`);
    if (!tRes.valid) return tRes;
    if (expectedTenantId !== undefined && tRes.value !== (expectedTenantId as string)) {
      return fail(
        CrossLocationConsistencyErrorCode.TenantMismatch,
        `referenceBalances[${i}].tenantId does not match expectedTenantId.`,
      );
    }

    if (typeof item.warehouseScope !== 'string' || !VALID_WAREHOUSE_SCOPES.has(item.warehouseScope)) {
      return fail(
        CrossLocationConsistencyErrorCode.ValidationError,
        `referenceBalances[${i}].warehouseScope must be "attributed", "legacy_unassigned", or "non_warehouse".`,
      );
    }
    const scope = item.warehouseScope as CrossLocationWarehouseScope;
    let warehouseId: WarehouseId | null = null;
    if (scope === 'attributed') {
      const whRes = validateWarehouseId(item.warehouseId, `referenceBalances[${i}].warehouseId`);
      if (!whRes.valid) {
        return fail(CrossLocationConsistencyErrorCode.ValidationError, whRes.message);
      }
      warehouseId = whRes.value;
    } else if (item.warehouseId !== null) {
      return fail(
        CrossLocationConsistencyErrorCode.PositionConflict,
        `referenceBalances[${i}].warehouseId must be null when warehouseScope is "${scope}".`,
      );
    }

    const pRes = validateId(item.productId, `referenceBalances[${i}].productId`);
    if (!pRes.valid) return pRes;
    const uRes = validateId(item.baseUnitId, `referenceBalances[${i}].baseUnitId`);
    if (!uRes.valid) return uRes;
    if (item.trackingMode !== 'batch_tracked' && item.trackingMode !== 'non_batch') {
      return fail(
        CrossLocationConsistencyErrorCode.ValidationError,
        `referenceBalances[${i}].trackingMode must be "batch_tracked" or "non_batch".`,
      );
    }
    let batchId: BatchId | null = null;
    if (item.trackingMode === 'batch_tracked') {
      const bRes = validateId(item.batchId, `referenceBalances[${i}].batchId`);
      if (!bRes.valid) return bRes;
      batchId = bRes.value as BatchId;
    } else if (item.batchId !== null) {
      return fail(
        CrossLocationConsistencyErrorCode.PositionConflict,
        `referenceBalances[${i}].batchId must be null for non_batch positions.`,
      );
    }

    const qtyRes = parseInventoryScaledQuantity(item.expectedQty, {
      allowNegative: false,
      fieldName: `referenceBalances[${i}].expectedQty`,
    });
    if (!qtyRes.valid) {
      const code =
        qtyRes.code === InventoryErrorCode.QuantityOverflow
          ? CrossLocationConsistencyErrorCode.QuantityOverflow
          : CrossLocationConsistencyErrorCode.InvalidQuantity;
      return fail(code, qtyRes.message);
    }

    if (typeof item.freshnessStatus !== 'string' || !VALID_FRESHNESS.has(item.freshnessStatus)) {
      return fail(
        CrossLocationConsistencyErrorCode.ValidationError,
        `referenceBalances[${i}].freshnessStatus "${String(item.freshnessStatus)}" is invalid.`,
      );
    }
    if (
      typeof item.completenessStatus !== 'string' ||
      !VALID_COMPLETENESS.has(item.completenessStatus)
    ) {
      return fail(
        CrossLocationConsistencyErrorCode.ValidationError,
        `referenceBalances[${i}].completenessStatus "${String(item.completenessStatus)}" is invalid.`,
      );
    }

    const posKey = buildAvailabilityPositionKey({
      tenantId: tRes.value as TenantId,
      warehouseScope: scope,
      warehouseId,
      productId: pRes.value as ProductId,
      baseUnitId: uRes.value as UnitId,
      trackingMode: item.trackingMode,
      batchId,
    });
    if (map.has(posKey)) {
      return fail(
        CrossLocationConsistencyErrorCode.DuplicateReferenceBalance,
        `Duplicate referenceBalances entry for position "${posKey}".`,
        { positionKey: posKey },
      );
    }

    map.set(posKey, {
      entry: Object.freeze({
        tenantId: tRes.value as TenantId,
        warehouseScope: scope,
        warehouseId,
        productId: pRes.value as ProductId,
        baseUnitId: uRes.value as UnitId,
        trackingMode: item.trackingMode,
        batchId,
        expectedQty: serializeScaledQuantity(qtyRes.value),
        freshnessStatus: item.freshnessStatus as AvailabilityProjectionFreshnessStatus,
        completenessStatus: item.completenessStatus as BatchProjectionCompletenessStatus,
      }),
      qty: qtyRes.value,
    });
  }

  return { valid: true, value: map };
}

function freezeIssue(issue: CrossLocationConsistencyIssue): CrossLocationConsistencyIssue {
  return Object.freeze({
    ...issue,
    locationIds: Object.freeze([...issue.locationIds].sort(compareStringsCanonical)),
    recordIds: Object.freeze([...issue.recordIds].sort(compareStringsCanonical)),
    ...(issue.details ? { details: Object.freeze({ ...issue.details }) } : {}),
  });
}

// ---------------------------------------------------------------------------
// Public Pure Cross-Location Stock Consistency Validator
// ---------------------------------------------------------------------------

/**
 * Pure, read-only, deterministic cross-location stock consistency validator.
 *
 * Delegates classification and single reservation subtraction verbatim to
 * P3.7.3-D `classifyStockAvailability`, exclusive custody conflict detection
 * to P3.7.2-B `validateNoExclusiveCustodyConflict`, and disposition snapshot
 * conservation to P3.7.2-B `validateBatchConservationAcrossSnapshots`.
 *
 * Never mutates inputs, never creates a second authority, never invents owner
 * policies, and never closes upstream `OBS-CR-01`–`04` or `OBS-DR-01`–`04`.
 */
export function validateCrossLocationStockConsistency(
  rawInput: unknown,
): CrossLocationConsistencyValidationResult<CrossLocationStockConsistencySnapshot> {
  if (!isPlainObject(rawInput)) {
    return fail(
      CrossLocationConsistencyErrorCode.ValidationError,
      'CrossLocationConsistencyInput must be a plain object.',
    );
  }
  const topUnknown = assertAllowedKeys(
    rawInput,
    ALLOWED_INPUT_KEYS,
    'CrossLocationConsistencyInput',
  );
  if (topUnknown) return topUnknown;

  let expectedTenantId: TenantId | undefined;
  if (rawInput.expectedTenantId !== undefined) {
    const tRes = validateId(rawInput.expectedTenantId, 'expectedTenantId');
    if (!tRes.valid) return tRes;
    expectedTenantId = tRes.value as TenantId;
  }

  if (!isPlainObject(rawInput.classificationInput)) {
    return fail(
      CrossLocationConsistencyErrorCode.ValidationError,
      'classificationInput must be a plain object.',
    );
  }

  // Ensure expectedTenantId alignment when provided at both levels.
  const nestedExpected = rawInput.classificationInput.expectedTenantId;
  if (
    expectedTenantId !== undefined &&
    nestedExpected !== undefined &&
    nestedExpected !== expectedTenantId
  ) {
    return fail(
      CrossLocationConsistencyErrorCode.TenantMismatch,
      'expectedTenantId conflicts with classificationInput.expectedTenantId.',
    );
  }

  const effectiveClassificationInput: AvailabilityClassificationInput =
    expectedTenantId !== undefined && nestedExpected === undefined
      ? ({
          ...rawInput.classificationInput,
          expectedTenantId,
        } as unknown as AvailabilityClassificationInput)
      : (rawInput.classificationInput as unknown as AvailabilityClassificationInput);

  // Delegate verbatim to P3.7.3-D pure availability classifier.
  const availRes = classifyStockAvailability(effectiveClassificationInput);
  if (!availRes.valid) {
    const code =
      availRes.code === AvailabilityClassificationErrorCode.TenantMismatch
        ? CrossLocationConsistencyErrorCode.TenantMismatch
        : availRes.code === AvailabilityClassificationErrorCode.QuantityOverflow
          ? CrossLocationConsistencyErrorCode.QuantityOverflow
          : availRes.code === AvailabilityClassificationErrorCode.InvalidQuantity
            ? CrossLocationConsistencyErrorCode.InvalidQuantity
            : availRes.code === AvailabilityClassificationErrorCode.PositionConflict
              ? CrossLocationConsistencyErrorCode.PositionConflict
              : CrossLocationConsistencyErrorCode.UpstreamClassificationInvalid;
    return fail(code, `Upstream availability classification failed: ${availRes.message}`, {
      upstreamCode: availRes.code,
    });
  }
  const avail = availRes.value;
  const ctx = avail.stockLocationContext;

  // Validate optional referenceBalances.
  const refRes = parseReferenceBalances(rawInput.referenceBalances, expectedTenantId);
  if (!refRes.valid) return refRes;
  const refMap = refRes.value;

  // Validate optional exclusiveClaims strictly BEFORE downstream dereferencing or P3.7.2-B checks (E-01).
  let exclusiveClaims: readonly ExclusiveCustodyClaim[] = [];
  if (rawInput.exclusiveClaims !== undefined) {
    if (!Array.isArray(rawInput.exclusiveClaims)) {
      return fail(
        CrossLocationConsistencyErrorCode.ValidationError,
        'exclusiveClaims must be an array.',
      );
    }
    const validatedClaims: ExclusiveCustodyClaim[] = [];
    for (let i = 0; i < rawInput.exclusiveClaims.length; i += 1) {
      const c = rawInput.exclusiveClaims[i];
      if (!isPlainObject(c)) {
        return fail(
          CrossLocationConsistencyErrorCode.ExclusiveClaimInvalid,
          `exclusiveClaims[${i}] must be a plain object.`,
        );
      }
      const unkClaim = assertAllowedKeys(
        c,
        ALLOWED_EXCLUSIVE_CLAIM_KEYS,
        `exclusiveClaims[${i}]`,
      );
      if (unkClaim) return unkClaim;

      const claimIdRes = validateId(c.claimId, `exclusiveClaims[${i}].claimId`);
      if (!claimIdRes.valid) {
        return fail(CrossLocationConsistencyErrorCode.ExclusiveClaimInvalid, claimIdRes.message, {
          field: `exclusiveClaims[${i}].claimId`,
        });
      }
      const claimTenantRes = validateId(c.tenantId, `exclusiveClaims[${i}].tenantId`);
      if (!claimTenantRes.valid) {
        return fail(CrossLocationConsistencyErrorCode.ExclusiveClaimInvalid, claimTenantRes.message, {
          field: `exclusiveClaims[${i}].tenantId`,
        });
      }
      const claimTenant = claimTenantRes.value as TenantId;
      if (expectedTenantId !== undefined && claimTenant !== expectedTenantId) {
        return fail(
          CrossLocationConsistencyErrorCode.TenantMismatch,
          `exclusiveClaims[${i}].tenantId does not match expectedTenantId.`,
        );
      }
      const transferIdRes = validateId(c.transferId, `exclusiveClaims[${i}].transferId`);
      if (!transferIdRes.valid) {
        return fail(CrossLocationConsistencyErrorCode.ExclusiveClaimInvalid, transferIdRes.message, {
          field: `exclusiveClaims[${i}].transferId`,
        });
      }
      const custodyRecIdRes = validateId(
        c.custodyRecordId,
        `exclusiveClaims[${i}].custodyRecordId`,
      );
      if (!custodyRecIdRes.valid) {
        return fail(
          CrossLocationConsistencyErrorCode.ExclusiveClaimInvalid,
          custodyRecIdRes.message,
          { field: `exclusiveClaims[${i}].custodyRecordId` },
        );
      }
      if (c.exclusive !== true) {
        return fail(
          CrossLocationConsistencyErrorCode.ExclusiveClaimInvalid,
          `exclusiveClaims[${i}].exclusive must be strictly true.`,
        );
      }
      const posRes = validateCustodyPositionRef(c.position);
      if (!posRes.valid) {
        return fail(
          CrossLocationConsistencyErrorCode.ExclusiveClaimInvalid,
          `exclusiveClaims[${i}].position is invalid: ${posRes.message}`,
          { upstreamCode: posRes.code },
        );
      }
      const locRes = validateCustodyPhysicalLocation(c.location, claimTenant);
      if (!locRes.valid) {
        return fail(
          CrossLocationConsistencyErrorCode.ExclusiveClaimInvalid,
          `exclusiveClaims[${i}].location is invalid: ${locRes.message}`,
          { upstreamCode: locRes.code },
        );
      }
      const custRes = validateResponsibleCustodian(c.custodian, claimTenant);
      if (!custRes.valid) {
        return fail(
          CrossLocationConsistencyErrorCode.ExclusiveClaimInvalid,
          `exclusiveClaims[${i}].custodian is invalid: ${custRes.message}`,
          { upstreamCode: custRes.code },
        );
      }
      if (c.vehicleRef !== null && !isPlainObject(c.vehicleRef)) {
        return fail(
          CrossLocationConsistencyErrorCode.ExclusiveClaimInvalid,
          `exclusiveClaims[${i}].vehicleRef must be a plain object or null.`,
        );
      }
      const claimedQtyRes = parseInventoryScaledQuantity(c.claimedQty, {
        allowNegative: false,
        fieldName: `exclusiveClaims[${i}].claimedQty`,
      });
      if (!claimedQtyRes.valid || claimedQtyRes.value <= 0n) {
        return fail(
          CrossLocationConsistencyErrorCode.ExclusiveClaimInvalid,
          claimedQtyRes.valid
            ? `exclusiveClaims[${i}].claimedQty must be strictly greater than zero.`
            : claimedQtyRes.message,
        );
      }
      validatedClaims.push(c as unknown as ExclusiveCustodyClaim);
    }
    exclusiveClaims = validatedClaims;
  }

  // Validate optional dispositionSnapshots via P3.7.2-B authority.
  let dispositionSnapshots: readonly AllocationDispositionSnapshot[] = [];
  if (rawInput.dispositionSnapshots !== undefined) {
    if (!Array.isArray(rawInput.dispositionSnapshots)) {
      return fail(
        CrossLocationConsistencyErrorCode.ValidationError,
        'dispositionSnapshots must be an array.',
      );
    }
    dispositionSnapshots = rawInput.dispositionSnapshots as readonly AllocationDispositionSnapshot[];
    for (let i = 0; i < dispositionSnapshots.length; i += 1) {
      const s = dispositionSnapshots[i];
      if (!s || typeof s !== 'object' || typeof (s as { tenantId?: unknown }).tenantId !== 'string') {
        return fail(
          CrossLocationConsistencyErrorCode.DispositionSnapshotInvalid,
          `dispositionSnapshots[${i}] must be an object with a valid tenantId.`,
        );
      }
      if (expectedTenantId !== undefined && (s as AllocationDispositionSnapshot).tenantId !== expectedTenantId) {
        return fail(
          CrossLocationConsistencyErrorCode.TenantMismatch,
          `dispositionSnapshots[${i}].tenantId does not match expectedTenantId.`,
        );
      }
    }
    const dispConsRes = validateBatchConservationAcrossSnapshots(dispositionSnapshots);
    if (!dispConsRes.valid) {
      return fail(
        CrossLocationConsistencyErrorCode.DispositionSnapshotInvalid,
        `Disposition snapshot conservation failed: ${dispConsRes.message}`,
        { upstreamCode: dispConsRes.code },
      );
    }
  }

  // Build dispatched quantity lookup partitioned by (tenantId, transferId) (E-02, E-04).
  const dispatchedByTenantTransfer = new Map<string, Map<string, ScaledQuantity>>();
  const dispSnapByTransferAlloc = new Map<string, AllocationDispositionSnapshot>();
  for (const snap of dispositionSnapshots) {
    const qtyRes = parseInventoryScaledQuantity(snap.dispatchedQty, {
      allowNegative: false,
      fieldName: 'dispositionSnapshot.dispatchedQty',
    });
    if (!qtyRes.valid) {
      return fail(CrossLocationConsistencyErrorCode.InvalidQuantity, qtyRes.message);
    }
    const p = snap.position;
    const scopeKey = buildTenantTransferKey(snap.tenantId, snap.transferId);
    const allocKey = buildCustodyAllocationKey(p);
    let scopedMap = dispatchedByTenantTransfer.get(scopeKey);
    if (!scopedMap) {
      scopedMap = new Map<string, ScaledQuantity>();
      dispatchedByTenantTransfer.set(scopeKey, scopedMap);
    }
    if (scopedMap.has(allocKey)) {
      return fail(
        CrossLocationConsistencyErrorCode.DispositionSnapshotInvalid,
        `Duplicate disposition snapshot allocation key within tenant "${snap.tenantId}" transfer "${snap.transferId}".`,
      );
    }
    scopedMap.set(allocKey, qtyRes.value);

    const tKey = buildTransferAllocKey(snap.tenantId, snap.transferId, p);
    if (dispSnapByTransferAlloc.has(tKey)) {
      return fail(
        CrossLocationConsistencyErrorCode.DispositionSnapshotInvalid,
        `Duplicate disposition snapshot composite identity for transfer "${snap.transferId}" allocation "${p.allocationId}".`,
      );
    }
    dispSnapByTransferAlloc.set(tKey, snap);
  }

  // Collect issues deterministically.
  const issues: CrossLocationConsistencyIssue[] = [];
  const positionIssueCodes = new Map<string, CrossLocationConsistencyIssueCode[]>();
  const addPosIssueCode = (posKey: string, code: CrossLocationConsistencyIssueCode): void => {
    const existing = positionIssueCodes.get(posKey);
    if (existing) addIssueCode(existing, code);
    else positionIssueCodes.set(posKey, [code]);
  };
  let doubleCountingDetected = false;
  let conservationBroken = false;

  // Partition exclusiveClaims by (tenantId, transferId) before delegating to P3.7.2-B (E-04).
  if (exclusiveClaims.length > 0) {
    const seenClaimIdsGlobal = new Set<string>();
    const claimsByTenantTransfer = new Map<string, ExclusiveCustodyClaim[]>();
    const duplicateGlobalClaims: ExclusiveCustodyClaim[] = [];
    for (const claim of exclusiveClaims) {
      if (seenClaimIdsGlobal.has(claim.claimId)) {
        duplicateGlobalClaims.push(claim);
        continue;
      }
      seenClaimIdsGlobal.add(claim.claimId);
      const scopeKey = buildTenantTransferKey(claim.tenantId, claim.transferId);
      const list = claimsByTenantTransfer.get(scopeKey);
      if (list) list.push(claim);
      else claimsByTenantTransfer.set(scopeKey, [claim]);
    }
    for (const dup of duplicateGlobalClaims) {
      doubleCountingDetected = true;
      issues.push(
        freezeIssue({
          code: CrossLocationConsistencyIssueCode.ExclusiveCustodyClaimConflict,
          severity: 'error',
          message: `Duplicate exclusive custody claimId "${dup.claimId}".`,
          positionKey: null,
          tenantId: dup.tenantId,
          warehouseId: null,
          locationIds: [],
          recordIds: [],
          details: { claimId: dup.claimId, transferId: dup.transferId, upstreamCode: 'CUSTODY_DUPLICATE_EVENT' },
        }),
      );
    }
    for (const scopeKey of [...claimsByTenantTransfer.keys()].sort(compareStringsCanonical)) {
      const scopedClaims = claimsByTenantTransfer.get(scopeKey)!;
      const scopedDispatched = dispatchedByTenantTransfer.get(scopeKey) ?? new Map<string, ScaledQuantity>();
      const claimRes = validateNoExclusiveCustodyConflict(scopedClaims, scopedDispatched);
      if (!claimRes.valid) {
        doubleCountingDetected = true;
        const [scopeTenantId] = JSON.parse(scopeKey) as [TenantId, string];
        issues.push(
          freezeIssue({
            code: CrossLocationConsistencyIssueCode.ExclusiveCustodyClaimConflict,
            severity: 'error',
            message: claimRes.message,
            positionKey: null,
            tenantId: scopeTenantId,
            warehouseId: null,
            locationIds: [],
            recordIds: [],
            details: { upstreamCode: claimRes.code },
          }),
        );
      }
    }
  }

  // Index locations and ALL records (including superseded, for OBS-DR-01 defense).
  const locationById = new Map<string, LocationHierarchyNode>();
  const knownWarehouseKeys = new Set<string>();
  for (const node of ctx.locationHierarchy.nodes) {
    locationById.set(node.locationId as string, node);
    const wh = getOwningWarehouseId(node);
    if (wh !== null) knownWarehouseKeys.add(JSON.stringify([node.tenantId, wh]));
  }
  const allRecordById = new Map<string, StockLocationCustodyRecord>();
  for (const r of ctx.records) {
    allRecordById.set(r.recordId as string, r);
  }
  const activeIdSet = new Set<string>(ctx.activeRecordIds);
  const activeRecords = ctx.records
    .filter((r) => activeIdSet.has(r.recordId as string))
    .sort((a, b) => compareStringsCanonical(a.recordId as string, b.recordId as string));

  // Track tenant consistency across ALL input sources (OBS-DR-03 defense).
  const allTenants = new Set<string>();
  for (const n of ctx.locationHierarchy.nodes) allTenants.add(n.tenantId);
  for (const r of ctx.records) allTenants.add(r.tenantId);
  for (const [key] of refMap.entries()) {
    const parsed = JSON.parse(key) as [string, ...unknown[]];
    allTenants.add(parsed[0]);
  }
  for (const c of exclusiveClaims) allTenants.add(c.tenantId);
  for (const s of dispositionSnapshots) allTenants.add(s.tenantId);

  const rawBatchEv = Array.isArray(effectiveClassificationInput.batchEvidence)
    ? effectiveClassificationInput.batchEvidence
    : [];
  const rawProjEv = Array.isArray(effectiveClassificationInput.projectionEvidence)
    ? effectiveClassificationInput.projectionEvidence
    : [];
  const rawWhStatuses = Array.isArray(effectiveClassificationInput.warehouseStatuses)
    ? effectiveClassificationInput.warehouseStatuses
    : [];
  const rawResvAllocs = Array.isArray(effectiveClassificationInput.reservationAllocations)
    ? effectiveClassificationInput.reservationAllocations
    : [];

  for (const b of rawBatchEv) allTenants.add(b.tenantId);
  for (const p of rawProjEv) allTenants.add(p.tenantId);
  for (const w of rawWhStatuses) allTenants.add(w.tenantId);
  for (const ra of rawResvAllocs) allTenants.add(ra.tenantId);

  const resolvedTenant: TenantId | null =
    expectedTenantId ?? (allTenants.size === 1 ? ([...allTenants][0] as TenantId) : null);

  if (expectedTenantId === undefined && allTenants.size > 1) {
    issues.push(
      freezeIssue({
        code: CrossLocationConsistencyIssueCode.TenantConsistencyMismatch,
        severity: 'warning',
        message: `Input spans ${allTenants.size} tenants without expectedTenantId; snapshot tenantId kept strictly null.`,
        positionKey: null,
        tenantId: null,
        warehouseId: null,
        locationIds: [],
        recordIds: [],
        details: { tenantCount: allTenants.size },
      }),
    );
  }

  // Track cross-source baseUnitId, trackingMode, and batch expiry consistency (OBS-DR-03).
  const unitByTenantProduct = new Map<string, string>();
  const modeByTenantProduct = new Map<string, InventoryPositionTrackingMode>();
  const expiryByTenantBatch = new Map<string, string | null>();
  const batchExpiryEvidenceMap = new Map<string, string | null>();

  const checkUnitModeExpiry = (params: {
    readonly tenantId: string;
    readonly productId: string;
    readonly baseUnitId: string | null;
    readonly trackingMode: InventoryPositionTrackingMode | null;
    readonly batchId: string | null;
    readonly expiryDate: string | null | undefined;
    readonly source: string;
  }): void => {
    const tpKey = JSON.stringify([params.tenantId, params.productId]);
    if (params.baseUnitId !== null) {
      const prevUnit = unitByTenantProduct.get(tpKey);
      if (prevUnit !== undefined && prevUnit !== params.baseUnitId) {
        issues.push(
          freezeIssue({
            code: CrossLocationConsistencyIssueCode.CrossLocationBaseUnitConflict,
            severity: 'error',
            message: `Conflicting baseUnitId for product "${params.productId}" in tenant "${params.tenantId}" (${prevUnit} vs ${params.baseUnitId} from ${params.source}).`,
            positionKey: null,
            tenantId: params.tenantId as TenantId,
            warehouseId: null,
            locationIds: [],
            recordIds: [],
            details: { source: params.source, prevUnit, nextUnit: params.baseUnitId },
          }),
        );
      } else {
        unitByTenantProduct.set(tpKey, params.baseUnitId);
      }
    }
    if (params.trackingMode !== null) {
      const prevMode = modeByTenantProduct.get(tpKey);
      if (prevMode !== undefined && prevMode !== params.trackingMode) {
        issues.push(
          freezeIssue({
            code: CrossLocationConsistencyIssueCode.TrackingModeConflict,
            severity: 'error',
            message: `Conflicting trackingMode for product "${params.productId}" in tenant "${params.tenantId}" (${prevMode} vs ${params.trackingMode} from ${params.source}).`,
            positionKey: null,
            tenantId: params.tenantId as TenantId,
            warehouseId: null,
            locationIds: [],
            recordIds: [],
            details: { source: params.source, prevMode, nextMode: params.trackingMode },
          }),
        );
      } else {
        modeByTenantProduct.set(tpKey, params.trackingMode);
      }
    }
    if (params.batchId !== null && params.expiryDate !== undefined) {
      const tbKey = JSON.stringify([params.tenantId, params.productId, params.batchId]);
      if (expiryByTenantBatch.has(tbKey)) {
        const prevExp = expiryByTenantBatch.get(tbKey);
        if (prevExp !== params.expiryDate) {
          issues.push(
            freezeIssue({
              code: CrossLocationConsistencyIssueCode.CrossLocationExpiryConflict,
              severity: 'error',
              message: `Conflicting expiryDate for batch "${params.batchId}" of product "${params.productId}" (${String(prevExp)} vs ${String(params.expiryDate)} from ${params.source}).`,
              positionKey: null,
              tenantId: params.tenantId as TenantId,
              warehouseId: null,
              locationIds: [],
              recordIds: [],
              details: { source: params.source, prevExpiry: prevExp ?? null, nextExpiry: params.expiryDate },
            }),
          );
        }
      } else {
        expiryByTenantBatch.set(tbKey, params.expiryDate);
      }
    }
  };

  for (const r of activeRecords) {
    checkUnitModeExpiry({
      tenantId: r.tenantId,
      productId: r.position.productId,
      baseUnitId: r.position.baseUnitId,
      trackingMode: r.position.trackingMode,
      batchId: r.position.batchId,
      expiryDate: r.position.trackingMode === 'batch_tracked' ? r.position.expiryDate : undefined,
      source: `record:${r.recordId}`,
    });
  }
  for (const b of rawBatchEv) {
    batchExpiryEvidenceMap.set(JSON.stringify([b.tenantId, b.productId, b.batchId]), b.expiryDate);
    checkUnitModeExpiry({
      tenantId: b.tenantId,
      productId: b.productId,
      baseUnitId: b.baseUnitId,
      trackingMode: 'batch_tracked',
      batchId: b.batchId,
      expiryDate: b.expiryDate,
      source: `batchEvidence:${b.batchId}`,
    });
  }
  for (const p of rawProjEv) {
    checkUnitModeExpiry({
      tenantId: p.tenantId,
      productId: p.productId,
      baseUnitId: null,
      trackingMode: p.trackingMode,
      batchId: p.batchId,
      expiryDate: undefined,
      source: `projectionEvidence:${p.warehouseId}`,
    });
  }
  for (const ra of rawResvAllocs) {
    checkUnitModeExpiry({
      tenantId: ra.tenantId,
      productId: ra.productId,
      baseUnitId: ra.baseUnitId,
      trackingMode: ra.trackingMode,
      batchId: ra.batchId,
      expiryDate: undefined,
      source: `reservationAllocation:${ra.allocationId}`,
    });

    // OBS-DR-03 defense: flag active reservations with remainingQty === '0' (matches P3.5 invariant).
    const isTerminal = TERMINAL_RESERVATION_STATUSES.has(ra.reservationStatus as ReservationStatus);
    if (!isTerminal && ra.allocationStatus === ReservationAllocationStatus.Active) {
      const qRes = parseInventoryScaledQuantity(ra.remainingQty, { allowNegative: false });
      if (qRes.valid && qRes.value === 0n) {
        issues.push(
          freezeIssue({
            code: CrossLocationConsistencyIssueCode.ZeroQtyActiveReservation,
            severity: 'error',
            message: `Active reservation allocation "${ra.allocationId}" has zero remainingQty (violates P3.5 active allocation invariant).`,
            positionKey: null,
            tenantId: ra.tenantId,
            warehouseId: ra.warehouseId,
            locationIds: [],
            recordIds: [],
            details: { allocationId: ra.allocationId, reservationId: ra.reservationId },
          }),
        );
      }
    }
  }
  for (const [, refObj] of refMap.entries()) {
    const e = refObj.entry;
    checkUnitModeExpiry({
      tenantId: e.tenantId,
      productId: e.productId,
      baseUnitId: e.baseUnitId,
      trackingMode: e.trackingMode,
      batchId: e.batchId,
      expiryDate: undefined,
      source: 'referenceBalances',
    });
  }
  for (const snap of dispositionSnapshots) {
    checkUnitModeExpiry({
      tenantId: snap.tenantId,
      productId: snap.position.productId,
      baseUnitId: snap.position.baseUnitId,
      trackingMode: snap.position.trackingMode,
      batchId: snap.position.trackingMode === 'batch_tracked' ? snap.position.batchId : null,
      expiryDate: snap.position.trackingMode === 'batch_tracked' ? snap.position.expiryDate : undefined,
      source: `dispositionSnapshot:${snap.transferId}`,
    });
  }
  for (const claim of exclusiveClaims) {
    checkUnitModeExpiry({
      tenantId: claim.tenantId,
      productId: claim.position.productId,
      baseUnitId: claim.position.baseUnitId,
      trackingMode: claim.position.trackingMode,
      batchId: claim.position.trackingMode === 'batch_tracked' ? claim.position.batchId : null,
      expiryDate:
        claim.position.trackingMode === 'batch_tracked' ? claim.position.expiryDate : undefined,
      source: `exclusiveClaim:${claim.claimId}`,
    });
  }

  // Detect orphaned warehouse references in warehouseStatuses, projectionEvidence, and referenceBalances.
  const reportedOrphanWh = new Set<string>();
  const checkWhRef = (tenantId: string, warehouseId: WarehouseId | null, source: string): void => {
    if (warehouseId === null) return;
    const key = JSON.stringify([tenantId, warehouseId]);
    if (!knownWarehouseKeys.has(key) && !reportedOrphanWh.has(`${source}:${key}`)) {
      reportedOrphanWh.add(`${source}:${key}`);
      issues.push(
        freezeIssue({
          code: CrossLocationConsistencyIssueCode.OrphanedWarehouseReference,
          severity: 'warning',
          message: `${source} references warehouse "${warehouseId}" in tenant "${tenantId}" with no matching locationHierarchy node.`,
          positionKey: null,
          tenantId: tenantId as TenantId,
          warehouseId,
          locationIds: [],
          recordIds: [],
          details: { source },
        }),
      );
    }
  };
  for (const w of rawWhStatuses) checkWhRef(w.tenantId, w.warehouseId, 'warehouseStatuses');
  for (const p of rawProjEv) checkWhRef(p.tenantId, p.warehouseId, 'projectionEvidence');
  for (const [, refObj] of refMap.entries()) {
    checkWhRef(refObj.entry.tenantId, refObj.entry.warehouseId, 'referenceBalances');
  }

  // OBS-DR-01 defense: inspect ALL records (including superseded) for cross-scope priorRecordId suppression.
  const suppressedPriorByPosKey = new Map<string, ScaledQuantity>();
  let totalSuppressedPrior = zeroQty();
  for (const r of ctx.records) {
    if (r.priorRecordId === null) continue;
    const prior = allRecordById.get(r.priorRecordId as string);
    if (!prior) continue;
    const curNode = locationById.get(r.locationId as string);
    const priorNode = locationById.get(prior.locationId as string);
    if (!curNode || !priorNode) continue;

    const curWh = getOwningWarehouseId(curNode);
    const priorWh = getOwningWarehouseId(priorNode);
    const isCrossScope =
      (prior.locationId as string) !== (r.locationId as string) ||
      priorWh !== curWh ||
      (prior.position.productId as string) !== (r.position.productId as string) ||
      (prior.position.baseUnitId as string) !== (r.position.baseUnitId as string) ||
      prior.position.trackingMode !== r.position.trackingMode ||
      (prior.position.batchId as string | null) !== (r.position.batchId as string | null);

    if (!isCrossScope) continue;
    const pqRes = parseInventoryScaledQuantity(prior.quantity, { allowNegative: false });
    if (!pqRes.valid) continue;

    const priorScope = recordWarehouseScope(priorNode);
    const priorPosKey = buildAvailabilityPositionKey({
      tenantId: prior.tenantId,
      warehouseScope: priorScope.scope,
      warehouseId: priorScope.warehouseId,
      productId: prior.position.productId,
      baseUnitId: prior.position.baseUnitId,
      trackingMode: prior.position.trackingMode,
      batchId: prior.position.batchId,
    });

    const nextPriorPos = checkedAdd(
      suppressedPriorByPosKey.get(priorPosKey) ?? zeroQty(),
      pqRes.value,
      'suppressedPriorQty',
    );
    if (!nextPriorPos.valid) return nextPriorPos;
    suppressedPriorByPosKey.set(priorPosKey, nextPriorPos.value);

    const nextTotalSup = checkedAdd(totalSuppressedPrior, pqRes.value, 'totalSuppressedPriorQty');
    if (!nextTotalSup.valid) return nextTotalSup;
    totalSuppressedPrior = nextTotalSup.value;

    conservationBroken = true;
    addPosIssueCode(priorPosKey, CrossLocationConsistencyIssueCode.CrossScopePriorChainSuppressedQty);
    issues.push(
      freezeIssue({
        code: CrossLocationConsistencyIssueCode.CrossScopePriorChainSuppressedQty,
        severity: 'error',
        message: `Record "${r.recordId}" (location "${r.locationId}") supersedes cross-scope prior record "${prior.recordId}" (location "${prior.locationId}"), suppressing ${serializeScaledQuantity(pqRes.value)} units from observed totals.`,
        positionKey: priorPosKey,
        tenantId: prior.tenantId,
        warehouseId: priorScope.warehouseId,
        locationIds: [prior.locationId, r.locationId],
        recordIds: [prior.recordId, r.recordId],
        details: {
          suppressedPriorQty: serializeScaledQuantity(pqRes.value),
          priorWarehouseId: priorWh,
          successorWarehouseId: curWh,
        },
      }),
    );
  }

  // Detect duplicate custodyRecordId across locations/custodians and track active records by location & transfer allocation.
  const custodyRecordUsage = new Map<
    string,
    {
      readonly locationIds: Set<string>;
      readonly recordIds: Set<string>;
      readonly positionKeys: Set<string>;
      readonly tenantId: TenantId;
    }
  >();
  const activeCustodyRecordIds = new Set<string>();
  const locationsByPosKey = new Map<string, Set<string>>();
  const recordExpiryByPosKey = new Map<string, Set<string>>();
  const activeTransferTraces = new Map<
    string,
    {
      readonly tenantId: TenantId;
      readonly transferId: string;
      readonly transferLineId: string;
      readonly allocationId: string;
      readonly productId: ProductId;
      readonly baseUnitId: UnitId;
      readonly trackingMode: InventoryPositionTrackingMode;
      readonly batchId: BatchId | null;
      tracedQty: ScaledQuantity;
      readonly bucketQty: Map<DispositionBucketKey, ScaledQuantity>;
      readonly locationIds: Set<string>;
      readonly recordIds: Set<string>;
      readonly positionKeys: Set<string>;
    }
  >();

  for (const r of activeRecords) {
    const node = locationById.get(r.locationId as string)!;
    const sc = recordWarehouseScope(node);
    const posKey = buildAvailabilityPositionKey({
      tenantId: r.tenantId,
      warehouseScope: sc.scope,
      warehouseId: sc.warehouseId,
      productId: r.position.productId,
      baseUnitId: r.position.baseUnitId,
      trackingMode: r.position.trackingMode,
      batchId: r.position.batchId,
    });

    const locSet = locationsByPosKey.get(posKey) ?? new Set<string>();
    locSet.add(r.locationId);
    locationsByPosKey.set(posKey, locSet);

    if (r.position.trackingMode === 'batch_tracked' && r.position.expiryDate !== null) {
      const expSet = recordExpiryByPosKey.get(posKey) ?? new Set<string>();
      expSet.add(r.position.expiryDate);
      recordExpiryByPosKey.set(posKey, expSet);
    }

    if (r.custodyLink !== null && r.custodyLink.custodyRecordId !== null) {
      const cKey = JSON.stringify([r.tenantId, r.custodyLink.custodyRecordId]);
      activeCustodyRecordIds.add(cKey);
      const usage = custodyRecordUsage.get(cKey);
      if (usage) {
        usage.locationIds.add(r.locationId);
        usage.recordIds.add(r.recordId);
        usage.positionKeys.add(posKey);
      } else {
        custodyRecordUsage.set(cKey, {
          locationIds: new Set([r.locationId]),
          recordIds: new Set([r.recordId]),
          positionKeys: new Set([posKey]),
          tenantId: r.tenantId,
        });
      }
    }

    if (r.transferTrace !== null) {
      const qRes = parseInventoryScaledQuantity(r.quantity, { allowNegative: false });
      if (!qRes.valid) {
        return fail(CrossLocationConsistencyErrorCode.InvalidQuantity, qRes.message);
      }
      const p = r.transferTrace.custodyPosition;
      const tKey = buildTransferAllocKey(r.tenantId, r.transferTrace.transferId, p);
      const existing = activeTransferTraces.get(tKey);
      if (existing) {
        const sumRes = checkedAdd(existing.tracedQty, qRes.value, 'tracedQtyAcrossLocations');
        if (!sumRes.valid) return sumRes;
        existing.tracedQty = sumRes.value;
        existing.locationIds.add(r.locationId);
        existing.recordIds.add(r.recordId);
        existing.positionKeys.add(posKey);
        if (r.transferTrace.dispositionBucket !== null) {
          const prevB = existing.bucketQty.get(r.transferTrace.dispositionBucket) ?? zeroQty();
          const bRes = checkedAdd(prevB, qRes.value, 'dispositionBucketQty');
          if (!bRes.valid) return bRes;
          existing.bucketQty.set(r.transferTrace.dispositionBucket, bRes.value);
        }
      } else {
        const bucketQty = new Map<DispositionBucketKey, ScaledQuantity>();
        if (r.transferTrace.dispositionBucket !== null) {
          bucketQty.set(r.transferTrace.dispositionBucket, qRes.value);
        }
        activeTransferTraces.set(tKey, {
          tenantId: r.tenantId,
          transferId: r.transferTrace.transferId,
          transferLineId: p.transferLineId,
          allocationId: p.allocationId,
          productId: p.productId,
          baseUnitId: p.baseUnitId,
          trackingMode: p.trackingMode,
          batchId: p.trackingMode === 'batch_tracked' ? p.batchId : null,
          tracedQty: qRes.value,
          bucketQty,
          locationIds: new Set([r.locationId]),
          recordIds: new Set([r.recordId]),
          positionKeys: new Set([posKey]),
        });
      }
    }
  }

  // Flag duplicate custodyRecordId across distinct active records or locations and mark affected positions (E-03).
  for (const [cKey, usage] of custodyRecordUsage.entries()) {
    if (usage.recordIds.size > 1) {
      const [, custodyRecordId] = JSON.parse(cKey) as [string, CustodyRecordId];
      doubleCountingDetected = true;
      for (const pKey of usage.positionKeys) {
        addPosIssueCode(
          pKey,
          CrossLocationConsistencyIssueCode.DuplicateCustodyRecordAcrossLocations,
        );
      }
      issues.push(
        freezeIssue({
          code: CrossLocationConsistencyIssueCode.DuplicateCustodyRecordAcrossLocations,
          severity: 'error',
          message: `custodyRecordId "${custodyRecordId}" is referenced by ${usage.recordIds.size} active stock-location records across ${usage.locationIds.size} location(s).`,
          positionKey: null,
          tenantId: usage.tenantId,
          warehouseId: null,
          locationIds: [...usage.locationIds],
          recordIds: [...usage.recordIds],
          details: { custodyRecordId },
        }),
      );
    }
  }

  // Check exclusiveClaims for orphaned references (no matching active stock-location record).
  for (const claim of exclusiveClaims) {
    const cKey = JSON.stringify([claim.tenantId, claim.custodyRecordId]);
    if (!activeCustodyRecordIds.has(cKey)) {
      issues.push(
        freezeIssue({
          code: CrossLocationConsistencyIssueCode.OrphanedExclusiveClaim,
          severity: 'warning',
          message: `Exclusive custody claim "${claim.claimId}" references custodyRecordId "${claim.custodyRecordId}" with no matching active stock-location record.`,
          positionKey: null,
          tenantId: claim.tenantId,
          warehouseId: null,
          locationIds: [],
          recordIds: [],
          details: { claimId: claim.claimId, custodyRecordId: claim.custodyRecordId },
        }),
      );
    }
  }

  // Cross-check transfer allocations across locations vs P3.7.2-B disposition snapshots.
  const allTransferAllocKeys = new Set<string>([
    ...activeTransferTraces.keys(),
    ...dispSnapByTransferAlloc.keys(),
  ]);
  const transferAllocationChecks: CrossLocationTransferAllocationCheck[] = [];

  for (const tKey of [...allTransferAllocKeys].sort(compareStringsCanonical)) {
    const trace = activeTransferTraces.get(tKey);
    const snap = dispSnapByTransferAlloc.get(tKey);
    const issueCodes: CrossLocationConsistencyIssueCode[] = [];
    let hasConflict = false;

    if (snap && !trace) {
      addIssueCode(issueCodes, CrossLocationConsistencyIssueCode.OrphanedDispositionSnapshot);
      issues.push(
        freezeIssue({
          code: CrossLocationConsistencyIssueCode.OrphanedDispositionSnapshot,
          severity: 'warning',
          message: `Disposition snapshot for transfer "${snap.transferId}" allocation "${snap.position.allocationId}" has zero active stock-location trace records.`,
          positionKey: null,
          tenantId: snap.tenantId,
          warehouseId: null,
          locationIds: [],
          recordIds: [],
          details: {
            transferId: snap.transferId,
            transferLineId: snap.position.transferLineId,
            allocationId: snap.position.allocationId,
            dispatchedQty: snap.dispatchedQty,
          },
        }),
      );
      transferAllocationChecks.push(
        Object.freeze({
          tenantId: snap.tenantId,
          transferId: snap.transferId,
          transferLineId: snap.position.transferLineId,
          allocationId: snap.position.allocationId,
          productId: snap.position.productId,
          baseUnitId: snap.position.baseUnitId,
          trackingMode: snap.position.trackingMode,
          batchId: snap.position.trackingMode === 'batch_tracked' ? snap.position.batchId : null,
          dispatchedQty: snap.dispatchedQty,
          tracedQtyAcrossLocations: '0',
          deltaVsDispatchedQty: serializeScaledQuantity(
            subtractQuantity(zeroQty(), parseInventoryScaledQuantity(snap.dispatchedQty, { allowNegative: false }).valid
              ? (parseInventoryScaledQuantity(snap.dispatchedQty, { allowNegative: false }) as { valid: true; value: ScaledQuantity }).value
              : zeroQty()),
          ),
          locationIds: Object.freeze([]),
          recordIds: Object.freeze([]),
          hasCrossLocationConflict: false,
          issueCodes: Object.freeze([...issueCodes].sort(compareStringsCanonical)),
          ...NON_CLAIMS,
        }),
      );
      continue;
    }

    if (trace) {
      let dispatchedQty: ScaledQuantity | null = null;
      let delta: ScaledQuantity | null = null;

      if (snap) {
        const dRes = parseInventoryScaledQuantity(snap.dispatchedQty, { allowNegative: false });
        if (!dRes.valid) {
          return fail(CrossLocationConsistencyErrorCode.InvalidQuantity, dRes.message);
        }
        dispatchedQty = dRes.value;
        delta = subtractQuantity(trace.tracedQty, dispatchedQty);

        if (trace.tracedQty > dispatchedQty) {
          doubleCountingDetected = true;
          conservationBroken = true;
          hasConflict = true;
          addIssueCode(issueCodes, CrossLocationConsistencyIssueCode.DispositionQuantityExceeded);
          if (trace.locationIds.size > 1) {
            addIssueCode(issueCodes, CrossLocationConsistencyIssueCode.DuplicateStockClaimAcrossLocations);
            for (const pKey of trace.positionKeys) {
              addPosIssueCode(
                pKey,
                CrossLocationConsistencyIssueCode.DuplicateStockClaimAcrossLocations,
              );
            }
            issues.push(
              freezeIssue({
                code: CrossLocationConsistencyIssueCode.DuplicateStockClaimAcrossLocations,
                severity: 'error',
                message: `Transfer allocation "${trace.allocationId}" is represented across ${trace.locationIds.size} locations totaling ${serializeScaledQuantity(trace.tracedQty)}, exceeding dispatchedQty ${serializeScaledQuantity(dispatchedQty)}.`,
                positionKey: null,
                tenantId: trace.tenantId,
                warehouseId: null,
                locationIds: [...trace.locationIds],
                recordIds: [...trace.recordIds],
                details: {
                  transferId: trace.transferId,
                  allocationId: trace.allocationId,
                  tracedQty: serializeScaledQuantity(trace.tracedQty),
                  dispatchedQty: serializeScaledQuantity(dispatchedQty),
                },
              }),
            );
          }
          issues.push(
            freezeIssue({
              code: CrossLocationConsistencyIssueCode.DispositionQuantityExceeded,
              severity: 'error',
              message: `Traced stock for transfer "${trace.transferId}" allocation "${trace.allocationId}" (${serializeScaledQuantity(trace.tracedQty)}) exceeds dispatchedQty (${serializeScaledQuantity(dispatchedQty)}).`,
              positionKey: null,
              tenantId: trace.tenantId,
              warehouseId: null,
              locationIds: [...trace.locationIds],
              recordIds: [...trace.recordIds],
              details: {
                deltaQty: serializeScaledQuantity(delta),
                dispatchedQty: serializeScaledQuantity(dispatchedQty),
              },
            }),
          );
        } else if (trace.tracedQty < dispatchedQty) {
          conservationBroken = true;
          hasConflict = true;
          addIssueCode(issueCodes, CrossLocationConsistencyIssueCode.DispositionQuantityShortfall);
          issues.push(
            freezeIssue({
              code: CrossLocationConsistencyIssueCode.DispositionQuantityShortfall,
              severity: 'error',
              message: `Traced stock for transfer "${trace.transferId}" allocation "${trace.allocationId}" (${serializeScaledQuantity(trace.tracedQty)}) is below dispatchedQty (${serializeScaledQuantity(dispatchedQty)}).`,
              positionKey: null,
              tenantId: trace.tenantId,
              warehouseId: null,
              locationIds: [...trace.locationIds],
              recordIds: [...trace.recordIds],
              details: {
                deltaQty: serializeScaledQuantity(delta),
                dispatchedQty: serializeScaledQuantity(dispatchedQty),
              },
            }),
          );
        }

        // Verify per-bucket caps across locations.
        for (const bucketKey of DISPOSITION_BUCKET_KEYS) {
          const tracedB = trace.bucketQty.get(bucketKey) ?? zeroQty();
          if (tracedB === 0n) continue;
          const bRes = parseInventoryScaledQuantity(snap.buckets[bucketKey], { allowNegative: false });
          if (!bRes.valid) continue;
          if (tracedB > bRes.value) {
            conservationBroken = true;
            hasConflict = true;
            addIssueCode(
              issueCodes,
              CrossLocationConsistencyIssueCode.DispositionBucketQuantityExceeded,
            );
            issues.push(
              freezeIssue({
                code: CrossLocationConsistencyIssueCode.DispositionBucketQuantityExceeded,
                severity: 'error',
                message: `Disposition bucket "${bucketKey}" on transfer "${trace.transferId}" allocation "${trace.allocationId}" traces ${serializeScaledQuantity(tracedB)} exceeding snapshot bucket qty ${serializeScaledQuantity(bRes.value)}.`,
                positionKey: null,
                tenantId: trace.tenantId,
                warehouseId: null,
                locationIds: [...trace.locationIds],
                recordIds: [...trace.recordIds],
                details: {
                  bucket: bucketKey,
                  tracedQty: serializeScaledQuantity(tracedB),
                  snapshotBucketQty: serializeScaledQuantity(bRes.value),
                },
              }),
            );
          }
        }
      }

      transferAllocationChecks.push(
        Object.freeze({
          tenantId: trace.tenantId,
          transferId: trace.transferId,
          transferLineId: trace.transferLineId,
          allocationId: trace.allocationId,
          productId: trace.productId,
          baseUnitId: trace.baseUnitId,
          trackingMode: trace.trackingMode,
          batchId: trace.batchId,
          dispatchedQty: dispatchedQty !== null ? serializeScaledQuantity(dispatchedQty) : null,
          tracedQtyAcrossLocations: serializeScaledQuantity(trace.tracedQty),
          deltaVsDispatchedQty: delta !== null ? serializeScaledQuantity(delta) : null,
          locationIds: Object.freeze([...trace.locationIds].sort(compareStringsCanonical)),
          recordIds: Object.freeze([...trace.recordIds].sort(compareStringsCanonical)),
          hasCrossLocationConflict: hasConflict,
          issueCodes: Object.freeze([...issueCodes].sort(compareStringsCanonical)),
          ...NON_CLAIMS,
        }),
      );
    }
  }

  // Reconcile D positions vs referenceBalances and lift D/OBS-DR-02 diagnostics cleanly.
  const availPosByKey = new Map(avail.positions.map((p) => [p.positionKey, p]));
  const allPosKeys = new Set<string>([
    ...availPosByKey.keys(),
    ...refMap.keys(),
    ...suppressedPriorByPosKey.keys(),
  ]);

  let totalRefQty = zeroQty();
  let totalDeltaRef = zeroQty();
  const referenceComparisonPerformed = refMap.size > 0;
  const positionReconciliations: CrossLocationPositionReconciliation[] = [];

  for (const posKey of [...allPosKeys].sort(compareStringsCanonical)) {
    const pos = availPosByKey.get(posKey);
    const refObj = refMap.get(posKey);
    const supPriorQty = suppressedPriorByPosKey.get(posKey) ?? zeroQty();
    const issueCodes: CrossLocationConsistencyIssueCode[] = [
      ...(positionIssueCodes.get(posKey) ?? []),
    ];

    const tenantId = pos ? pos.tenantId : refObj ? refObj.entry.tenantId : (JSON.parse(posKey)[0] as TenantId);
    const warehouseScope = pos
      ? pos.warehouseScope
      : refObj
        ? refObj.entry.warehouseScope
        : (JSON.parse(posKey)[1] as CrossLocationWarehouseScope);
    const warehouseId = pos
      ? pos.warehouseId
      : refObj
        ? refObj.entry.warehouseId
        : (JSON.parse(posKey)[2] as WarehouseId | null);
    const productId = pos
      ? pos.productId
      : refObj
        ? refObj.entry.productId
        : (JSON.parse(posKey)[3] as ProductId);
    const baseUnitId = pos
      ? pos.baseUnitId
      : refObj
        ? refObj.entry.baseUnitId
        : (JSON.parse(posKey)[4] as UnitId);
    const trackingMode = pos
      ? pos.trackingMode
      : refObj
        ? refObj.entry.trackingMode
        : (JSON.parse(posKey)[5] as InventoryPositionTrackingMode);
    const batchId = pos
      ? pos.batchId
      : refObj
        ? refObj.entry.batchId
        : (JSON.parse(posKey)[6] as BatchId | null);

    const obsQty = pos ? asScaledQuantity(BigInt(pos.totalObservedQty)) : zeroQty();
    const refQty = refObj ? refObj.qty : null;
    const deltaRef = refQty !== null ? subtractQuantity(obsQty, refQty) : null;

    if (refQty !== null && deltaRef !== null) {
      const nextR = checkedAdd(totalRefQty, refQty, 'totalReferenceQty');
      if (!nextR.valid) return nextR;
      totalRefQty = nextR.value;
      const nextD = checkedAdd(totalDeltaRef, deltaRef, 'totalDeltaVsReferenceQty');
      if (!nextD.valid) return nextD;
      totalDeltaRef = nextD.value;

      if (deltaRef !== 0n) {
        conservationBroken = true;
        addIssueCode(issueCodes, CrossLocationConsistencyIssueCode.ReferenceBalanceMismatch);
        issues.push(
          freezeIssue({
            code: CrossLocationConsistencyIssueCode.ReferenceBalanceMismatch,
            severity: 'error',
            message: `Observed stock (${serializeScaledQuantity(obsQty)}) does not match reference balance (${serializeScaledQuantity(refQty)}) for position "${posKey}" (delta ${serializeScaledQuantity(deltaRef)}).`,
            positionKey: posKey,
            tenantId,
            warehouseId,
            locationIds: [...(locationsByPosKey.get(posKey) ?? [])],
            recordIds: [],
            details: {
              observedQty: serializeScaledQuantity(obsQty),
              referenceQty: serializeScaledQuantity(refQty),
              deltaQty: serializeScaledQuantity(deltaRef),
            },
          }),
        );
      }

      if (
        refObj!.entry.freshnessStatus === 'stale_behind' ||
        refObj!.entry.freshnessStatus === 'ahead_conflict' ||
        refObj!.entry.freshnessStatus === 'unverifiable'
      ) {
        addIssueCode(issueCodes, CrossLocationConsistencyIssueCode.StaleReferenceBalance);
        issues.push(
          freezeIssue({
            code: CrossLocationConsistencyIssueCode.StaleReferenceBalance,
            severity: 'warning',
            message: `Reference balance for position "${posKey}" has non-fresh status "${refObj!.entry.freshnessStatus}".`,
            positionKey: posKey,
            tenantId,
            warehouseId,
            locationIds: [...(locationsByPosKey.get(posKey) ?? [])],
            recordIds: [],
            details: { freshnessStatus: refObj!.entry.freshnessStatus },
          }),
        );
      } else if (refObj!.entry.freshnessStatus === 'missing_projection') {
        addIssueCode(issueCodes, CrossLocationConsistencyIssueCode.MissingReferenceBalance);
        issues.push(
          freezeIssue({
            code: CrossLocationConsistencyIssueCode.MissingReferenceBalance,
            severity: 'warning',
            message: `Reference balance for position "${posKey}" reports missing_projection.`,
            positionKey: posKey,
            tenantId,
            warehouseId,
            locationIds: [...(locationsByPosKey.get(posKey) ?? [])],
            recordIds: [],
          }),
        );
      }

      if (refObj!.entry.completenessStatus !== 'complete') {
        addIssueCode(issueCodes, CrossLocationConsistencyIssueCode.IncompleteReferenceBalance);
        issues.push(
          freezeIssue({
            code: CrossLocationConsistencyIssueCode.IncompleteReferenceBalance,
            severity: 'warning',
            message: `Reference balance for position "${posKey}" has completenessStatus "${refObj!.entry.completenessStatus}".`,
            positionKey: posKey,
            tenantId,
            warehouseId,
            locationIds: [...(locationsByPosKey.get(posKey) ?? [])],
            recordIds: [],
            details: { completenessStatus: refObj!.entry.completenessStatus },
          }),
        );
      }
    }

    if (pos) {
      // Translate key D exceptions into E diagnostics.
      for (const ex of pos.exceptionCodes) {
        if (ex === AvailabilityExceptionCode.OverReserved) {
          if (pos.activeRecordCount === 0) {
            addIssueCode(issueCodes, CrossLocationConsistencyIssueCode.OrphanedReservationReference);
            issues.push(
              freezeIssue({
                code: CrossLocationConsistencyIssueCode.OrphanedReservationReference,
                severity: 'error',
                message: `Orphan active reservation (${pos.activeReservedQty}) exists for position "${posKey}" with zero observed stock records.`,
                positionKey: posKey,
                tenantId,
                warehouseId,
                locationIds: [],
                recordIds: [],
                details: { unbackedOverReservedQty: pos.unbackedOverReservedQty },
              }),
            );
          } else {
            addIssueCode(issueCodes, CrossLocationConsistencyIssueCode.OverReservedPosition);
            issues.push(
              freezeIssue({
                code: CrossLocationConsistencyIssueCode.OverReservedPosition,
                severity: 'error',
                message: `Position "${posKey}" is over-reserved by ${pos.unbackedOverReservedQty} units.`,
                positionKey: posKey,
                tenantId,
                warehouseId,
                locationIds: [...(locationsByPosKey.get(posKey) ?? [])],
                recordIds: [],
                details: { unbackedOverReservedQty: pos.unbackedOverReservedQty },
              }),
            );
          }
        } else if (
          ex === AvailabilityExceptionCode.StaleProjection ||
          ex === AvailabilityExceptionCode.MissingProjection ||
          ex === AvailabilityExceptionCode.UnverifiableProjection ||
          ex === AvailabilityExceptionCode.IncompleteProjection ||
          ex === AvailabilityExceptionCode.ProjectionEvidenceUnverified
        ) {
          addIssueCode(issueCodes, CrossLocationConsistencyIssueCode.StaleOrMissingProjectionEvidence);
        } else if (ex === AvailabilityExceptionCode.MissingBatchEvidence) {
          addIssueCode(issueCodes, CrossLocationConsistencyIssueCode.MissingBatchEvidence);
        } else if (ex === AvailabilityExceptionCode.UnresolvedReservationAttribution) {
          addIssueCode(issueCodes, CrossLocationConsistencyIssueCode.UnresolvedReservationAttribution);
        } else if (ex === AvailabilityExceptionCode.SupersededCustodyAssignment) {
          addIssueCode(issueCodes, CrossLocationConsistencyIssueCode.SupersededAssignmentReference);
          issues.push(
            freezeIssue({
              code: CrossLocationConsistencyIssueCode.SupersededAssignmentReference,
              severity: 'error',
              message: `Position "${posKey}" references a superseded custody assignment.`,
              positionKey: posKey,
              tenantId,
              warehouseId,
              locationIds: [...(locationsByPosKey.get(posKey) ?? [])],
              recordIds: [],
            }),
          );
        } else if (ex === AvailabilityExceptionCode.CustodyStageMismatch) {
          addIssueCode(issueCodes, CrossLocationConsistencyIssueCode.CustodyStageLocationMismatch);
          issues.push(
            freezeIssue({
              code: CrossLocationConsistencyIssueCode.CustodyStageLocationMismatch,
              severity: 'error',
              message: `Position "${posKey}" has a custody stage incompatible with its location type.`,
              positionKey: posKey,
              tenantId,
              warehouseId,
              locationIds: [...(locationsByPosKey.get(posKey) ?? [])],
              recordIds: [],
            }),
          );
        } else if (ex === AvailabilityExceptionCode.NonVehicleWithVehicleRef) {
          addIssueCode(issueCodes, CrossLocationConsistencyIssueCode.NonVehicleWithVehicleRef);
          issues.push(
            freezeIssue({
              code: CrossLocationConsistencyIssueCode.NonVehicleWithVehicleRef,
              severity: 'error',
              message: `Position "${posKey}" carries a vehicleRef on a non-vehicle location.`,
              positionKey: posKey,
              tenantId,
              warehouseId,
              locationIds: [...(locationsByPosKey.get(posKey) ?? [])],
              recordIds: [],
            }),
          );
        } else if (ex === AvailabilityExceptionCode.InTransitMissingManifest) {
          addIssueCode(issueCodes, CrossLocationConsistencyIssueCode.InTransitMissingManifest);
          issues.push(
            freezeIssue({
              code: CrossLocationConsistencyIssueCode.InTransitMissingManifest,
              severity: 'error',
              message: `Position "${posKey}" is in_transit without a transfer manifestId.`,
              positionKey: posKey,
              tenantId,
              warehouseId,
              locationIds: [...(locationsByPosKey.get(posKey) ?? [])],
              recordIds: [],
            }),
          );
        } else if (ex === AvailabilityExceptionCode.DispositionLocationMismatch) {
          addIssueCode(issueCodes, CrossLocationConsistencyIssueCode.DispositionLocationMismatch);
          issues.push(
            freezeIssue({
              code: CrossLocationConsistencyIssueCode.DispositionLocationMismatch,
              severity: 'error',
              message: `Position "${posKey}" has a transfer disposition bucket incompatible with its location type.`,
              positionKey: posKey,
              tenantId,
              warehouseId,
              locationIds: [...(locationsByPosKey.get(posKey) ?? [])],
              recordIds: [],
            }),
          );
        } else if (ex === AvailabilityExceptionCode.LocationLegacyUnassigned) {
          addIssueCode(issueCodes, CrossLocationConsistencyIssueCode.LegacyUnassignedStockPresent);
          issues.push(
            freezeIssue({
              code: CrossLocationConsistencyIssueCode.LegacyUnassignedStockPresent,
              severity: 'info',
              message: `Position "${posKey}" carries isolated legacy_unassigned stock (${pos.totalObservedQty}); never assigned to any warehouse.`,
              positionKey: posKey,
              tenantId,
              warehouseId: null,
              locationIds: [...(locationsByPosKey.get(posKey) ?? [])],
              recordIds: [],
            }),
          );
        }
      }

      // OBS-DR-02 defensive checks (without modifying D).
      if (pos.activeRecordCount === 0 && pos.trackingMode === 'batch_tracked' && pos.batchId !== null) {
        const beExpiry = batchExpiryEvidenceMap.get(
          JSON.stringify([pos.tenantId, pos.productId, pos.batchId]),
        );
        if (beExpiry !== undefined && beExpiry !== null && pos.expiryClassification === 'no_expiry') {
          addIssueCode(
            issueCodes,
            CrossLocationConsistencyIssueCode.OrphanReservationExpiryMetadataMismatch,
          );
          issues.push(
            freezeIssue({
              code: CrossLocationConsistencyIssueCode.OrphanReservationExpiryMetadataMismatch,
              severity: 'warning',
              message: `Orphan reservation position "${posKey}" reports expiryClassification "no_expiry" despite batchEvidence.expiryDate "${beExpiry}" (upstream OBS-DR-02).`,
              positionKey: posKey,
              tenantId,
              warehouseId,
              locationIds: [],
              recordIds: [],
              details: { batchExpiryDate: beExpiry },
            }),
          );
        }
      }
      if (pos.activeRecordCount > 0 && pos.expiryDate === null) {
        const recExps = recordExpiryByPosKey.get(posKey);
        if (recExps && recExps.size > 0) {
          addIssueCode(issueCodes, CrossLocationConsistencyIssueCode.PositionExpiryMetadataDrift);
          issues.push(
            freezeIssue({
              code: CrossLocationConsistencyIssueCode.PositionExpiryMetadataDrift,
              severity: 'warning',
              message: `Position "${posKey}" summary reports expiryDate null despite active records carrying expiryDate (upstream OBS-DR-02).`,
              positionKey: posKey,
              tenantId,
              warehouseId,
              locationIds: [...(locationsByPosKey.get(posKey) ?? [])],
              recordIds: [],
            }),
          );
        }
      }
    }

    const posLocs = [...(locationsByPosKey.get(posKey) ?? [])].sort(compareStringsCanonical);
    const hasPosCrossLocDup =
      issueCodes.includes(CrossLocationConsistencyIssueCode.DuplicateStockClaimAcrossLocations) ||
      issueCodes.includes(CrossLocationConsistencyIssueCode.DuplicateCustodyRecordAcrossLocations);
    const posConservationOk =
      !issueCodes.includes(CrossLocationConsistencyIssueCode.ReferenceBalanceMismatch) &&
      !issueCodes.includes(CrossLocationConsistencyIssueCode.CrossScopePriorChainSuppressedQty);

    positionReconciliations.push(
      Object.freeze({
        positionKey: posKey,
        tenantId,
        warehouseScope,
        warehouseId,
        productId,
        baseUnitId,
        trackingMode,
        batchId,
        observedQty: serializeScaledQuantity(obsQty),
        referenceQty: refQty !== null ? serializeScaledQuantity(refQty) : null,
        deltaVsReferenceQty: deltaRef !== null ? serializeScaledQuantity(deltaRef) : null,
        suppressedPriorQty: serializeScaledQuantity(supPriorQty),
        eligibleUnreservedQty: pos ? pos.eligibleUnreservedQty : '0',
        reservedAgainstEligibleQty: pos ? pos.reservedAgainstEligibleQty : '0',
        activeReservedQty: pos ? pos.activeReservedQty : '0',
        unbackedOverReservedQty: pos ? pos.unbackedOverReservedQty : '0',
        unavailableQty: pos ? pos.unavailableQty : '0',
        custodyLocationExceptionQty: pos ? pos.custodyLocationExceptionQty : '0',
        locationCount: posLocs.length,
        locationIds: Object.freeze(posLocs),
        hasCrossLocationDuplicate: hasPosCrossLocDup,
        conservationVerified: posConservationOk,
        issueCodes: Object.freeze([...issueCodes].sort(compareStringsCanonical)),
        ...NON_CLAIMS,
      }),
    );
  }

  // Lift snapshot-level projection/batch/unresolved-reservation diagnostics once per affected position.
  for (const pos of avail.positions) {
    if (pos.exceptionCodes.includes(AvailabilityExceptionCode.StaleProjection) ||
        pos.exceptionCodes.includes(AvailabilityExceptionCode.MissingProjection) ||
        pos.exceptionCodes.includes(AvailabilityExceptionCode.UnverifiableProjection) ||
        pos.exceptionCodes.includes(AvailabilityExceptionCode.IncompleteProjection) ||
        pos.exceptionCodes.includes(AvailabilityExceptionCode.ProjectionEvidenceUnverified)) {
      issues.push(
        freezeIssue({
          code: CrossLocationConsistencyIssueCode.StaleOrMissingProjectionEvidence,
          severity: 'warning',
          message: `Position "${pos.positionKey}" has stale, missing, incomplete, or unverified projection evidence.`,
          positionKey: pos.positionKey,
          tenantId: pos.tenantId,
          warehouseId: pos.warehouseId,
          locationIds: [...(locationsByPosKey.get(pos.positionKey) ?? [])],
          recordIds: [],
        }),
      );
    }
    if (pos.exceptionCodes.includes(AvailabilityExceptionCode.MissingBatchEvidence)) {
      issues.push(
        freezeIssue({
          code: CrossLocationConsistencyIssueCode.MissingBatchEvidence,
          severity: 'warning',
          message: `Position "${pos.positionKey}" is batch_tracked at warehouse without batchEvidence.`,
          positionKey: pos.positionKey,
          tenantId: pos.tenantId,
          warehouseId: pos.warehouseId,
          locationIds: [...(locationsByPosKey.get(pos.positionKey) ?? [])],
          recordIds: [],
        }),
      );
    }
    if (pos.exceptionCodes.includes(AvailabilityExceptionCode.UnresolvedReservationAttribution)) {
      issues.push(
        freezeIssue({
          code: CrossLocationConsistencyIssueCode.UnresolvedReservationAttribution,
          severity: 'warning',
          message: `Position "${pos.positionKey}" is affected by unresolved/legacy reservation attribution.`,
          positionKey: pos.positionKey,
          tenantId: pos.tenantId,
          warehouseId: pos.warehouseId,
          locationIds: [...(locationsByPosKey.get(pos.positionKey) ?? [])],
          recordIds: [],
        }),
      );
    }
  }

  // Sort issues canonically (severity -> code -> positionKey -> tenantId -> message).
  const sortedIssues = [...issues].sort((a, b) => {
    const s = SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity];
    if (s !== 0) return s;
    const c = compareStringsCanonical(a.code, b.code);
    if (c !== 0) return c;
    const pk = compareStringsCanonical(a.positionKey ?? '', b.positionKey ?? '');
    if (pk !== 0) return pk;
    const ti = compareStringsCanonical(a.tenantId ?? '', b.tenantId ?? '');
    if (ti !== 0) return ti;
    return compareStringsCanonical(a.message, b.message);
  });

  const hasError = sortedIssues.some((i) => i.severity === 'error');
  const hasWarning = sortedIssues.some((i) => i.severity === 'warning');
  const status: CrossLocationStockConsistencySnapshot['status'] = hasError
    ? 'inconsistent'
    : hasWarning
      ? 'consistent_with_warnings'
      : 'consistent';

  const conservationVerified = !conservationBroken && !doubleCountingDetected && avail.conservationVerified;

  return {
    valid: true,
    value: Object.freeze({
      status,
      tenantId: resolvedTenant,
      businessDate: avail.businessDate,
      conservationVerified,
      doubleCountingDetected,
      referenceComparisonPerformed,
      totals: Object.freeze({
        totalObservedQty: avail.totals.totalObservedQty,
        totalPhysicallyPresentAtWarehouseQty: avail.totals.physicallyPresentAtWarehouseQty,
        totalInTransitQty: avail.totals.locationBreakdown.inTransitQty,
        totalVehicleQty: avail.totals.locationBreakdown.vehicleQty,
        totalLegacyUnassignedQty: avail.totals.locationBreakdown.legacyUnassignedQty,
        totalEligibleUnreservedQty: avail.totals.eligibleUnreservedQty,
        totalReservedAgainstEligibleQty: avail.totals.reservedAgainstEligibleQty,
        totalActiveReservedQty: avail.totals.activeReservedQty,
        totalUnbackedOverReservedQty: avail.totals.unbackedOverReservedQty,
        totalUnavailableQty: avail.totals.unavailableQty,
        totalCustodyLocationExceptionQty: avail.totals.custodyLocationExceptionQty,
        totalSuppressedPriorQty: serializeScaledQuantity(totalSuppressedPrior),
        totalReferenceQty: referenceComparisonPerformed ? serializeScaledQuantity(totalRefQty) : null,
        totalDeltaVsReferenceQty: referenceComparisonPerformed
          ? serializeScaledQuantity(totalDeltaRef)
          : null,
      }),
      positionReconciliations: Object.freeze(positionReconciliations),
      transferAllocationChecks: Object.freeze(transferAllocationChecks),
      issues: Object.freeze(sortedIssues),
      availabilitySnapshot: avail,
      trackedUpstreamCrObservations: TRACKED_UPSTREAM_CR_OBSERVATIONS,
      trackedUpstreamDrObservations: TRACKED_UPSTREAM_DR_OBSERVATIONS,
      unresolvedPolicyDecisions: UNRESOLVED_CROSS_LOCATION_CONSISTENCY_POLICY_DECISIONS,
      ...NON_CLAIMS,
    }),
  };
}
