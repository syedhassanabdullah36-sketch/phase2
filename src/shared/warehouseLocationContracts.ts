/**
 * P7.03 — Canonical Warehouse Location, Zone, Group & Bin Domain Contracts.
 *
 * Strictly DB-agnostic, isomorphic, pure contracts matching DISTROVA P3.6/P6
 * conventions and P7.02 domain boundaries:
 * - P3.3 `StockLedgerService` remains the SOLE stock movement and quantity authority.
 * - P3.5 `ReservationLifecycleService` remains the SOLE reservation authority.
 * - `WarehouseLocation` records are operational placement labels ONLY — they
 *   NEVER own stock balances, imply stock exists at a location, or enable posting.
 * - Flat locations work with zero parent/zone/aisle/rack/shelf configuration.
 *   Optional grouping/nesting is supported without forcing enterprise WMS setup.
 *
 * Deep-import only; `src/shared/index.ts` is intentionally NOT modified.
 */

import { AiAuthorityLevel, DomainId, QUANTITY_SCALE } from './constants.ts';
import type { ActorId, PermissionCode, TenantId } from './security.ts';
import type { WarehouseId } from './warehouse.ts';

export const WAREHOUSE_LOCATION_CONTRACT_VERSION = 'p7.03.v1' as const;
export const WAREHOUSE_LOCATION_QUANTITY_SCALE = QUANTITY_SCALE;
export const MAX_LOCATION_CODE_LENGTH = 32 as const;
export const MAX_LOCATION_NAME_LENGTH = 80 as const;
export const MAX_LOCATION_GROUP_LABEL_LENGTH = 48 as const;
export const MAX_LOCATION_REASON_LENGTH = 240 as const;
export const MAX_LOCATION_NESTING_DEPTH = 4 as const;
export const MAX_LOCATION_COLLECTION_SIZE = 2_000 as const;
export const MAX_CAPACITY_UNITS_SCALED = 999_999_999_999_999n;
export const MAX_CAPACITY_WEIGHT_GRAMS = 999_999_999_999n;
export const MAX_CAPACITY_CARTONS = 1_000_000 as const;

// ---------------------------------------------------------------------------
// Branded Identifier
// ---------------------------------------------------------------------------

declare const warehouseLocationIdBrand: unique symbol;

/** Branded opaque identifier for a tenant- and warehouse-scoped location. */
export type WarehouseLocationId = string & { readonly [warehouseLocationIdBrand]: true };

export function asWarehouseLocationId(value: string): WarehouseLocationId {
  return value as WarehouseLocationId;
}

// ---------------------------------------------------------------------------
// Provisional Permissions (No Authorization Executed Here)
// ---------------------------------------------------------------------------

export const WAREHOUSE_LOCATION_PERMISSIONS = Object.freeze({
  READ: `${DomainId.CoreDistribution}:warehouse_location:read` as PermissionCode,
  CREATE: `${DomainId.CoreDistribution}:warehouse_location:create` as PermissionCode,
  UPDATE_STATUS: `${DomainId.CoreDistribution}:warehouse_location:update_status` as PermissionCode,
});

// ---------------------------------------------------------------------------
// Location Types, Operational Statuses & Storage Compatibility
// ---------------------------------------------------------------------------

export enum WarehouseLocationType {
  Storage = 'storage',
  Picking = 'picking',
  Receiving = 'receiving',
  Dispatch = 'dispatch',
  Quarantine = 'quarantine',
  /** Optional organisational container (zone/aisle/rack label). Never holds placement directly. */
  Group = 'group',
}

export enum WarehouseLocationStatus {
  Active = 'active',
  Blocked = 'blocked',
  Inactive = 'inactive',
}

/**
 * Explicit storage environment class. `'unspecified'` means unknown —
 * NEVER assumes universal compatibility with chilled/frozen/hazardous products.
 */
export enum WarehouseLocationStorageClass {
  Ambient = 'ambient',
  DryFood = 'dry_food',
  Chilled = 'chilled',
  Frozen = 'frozen',
  Hazardous = 'hazardous',
  Unspecified = 'unspecified',
}

export const SALEABLE_LOCATION_TYPES: ReadonlySet<WarehouseLocationType> = new Set([
  WarehouseLocationType.Storage,
  WarehouseLocationType.Picking,
]);

export const PLACEABLE_LOCATION_TYPES: ReadonlySet<WarehouseLocationType> = new Set([
  WarehouseLocationType.Storage,
  WarehouseLocationType.Picking,
  WarehouseLocationType.Receiving,
  WarehouseLocationType.Dispatch,
  WarehouseLocationType.Quarantine,
]);

export interface LocationStatusTransitionRule {
  readonly from: WarehouseLocationStatus;
  readonly to: WarehouseLocationStatus;
  readonly requiresReason: boolean;
}

export const ALLOWED_LOCATION_STATUS_TRANSITIONS: readonly LocationStatusTransitionRule[] =
  Object.freeze([
    { from: WarehouseLocationStatus.Active, to: WarehouseLocationStatus.Blocked, requiresReason: true },
    { from: WarehouseLocationStatus.Active, to: WarehouseLocationStatus.Inactive, requiresReason: true },
    { from: WarehouseLocationStatus.Blocked, to: WarehouseLocationStatus.Active, requiresReason: true },
    { from: WarehouseLocationStatus.Blocked, to: WarehouseLocationStatus.Inactive, requiresReason: true },
    { from: WarehouseLocationStatus.Inactive, to: WarehouseLocationStatus.Active, requiresReason: true },
  ]);

// ---------------------------------------------------------------------------
// Error Codes & Validation Result Envelope
// ---------------------------------------------------------------------------

export enum WarehouseLocationErrorCode {
  MalformedInput = 'WH_LOC_MALFORMED_INPUT',
  HostileInput = 'WH_LOC_HOSTILE_INPUT',
  UnknownField = 'WH_LOC_UNKNOWN_FIELD',
  InvalidId = 'WH_LOC_INVALID_ID',
  InvalidCode = 'WH_LOC_INVALID_CODE',
  InvalidType = 'WH_LOC_INVALID_TYPE',
  InvalidStatus = 'WH_LOC_INVALID_STATUS',
  InvalidTransition = 'WH_LOC_INVALID_TRANSITION',
  InvalidStorageClass = 'WH_LOC_INVALID_STORAGE_CLASS',
  InvalidCapacity = 'WH_LOC_INVALID_CAPACITY',
  InvalidTimestamp = 'WH_LOC_INVALID_TIMESTAMP',
  TenantMismatch = 'WH_LOC_TENANT_MISMATCH',
  WarehouseMismatch = 'WH_LOC_WAREHOUSE_MISMATCH',
  DuplicateId = 'WH_LOC_DUPLICATE_ID',
  DuplicateCode = 'WH_LOC_DUPLICATE_CODE',
  ParentNotFound = 'WH_LOC_PARENT_NOT_FOUND',
  ParentInvalid = 'WH_LOC_PARENT_INVALID',
  ParentCycle = 'WH_LOC_PARENT_CYCLE',
  MaxDepthExceeded = 'WH_LOC_MAX_DEPTH_EXCEEDED',
  NonClaimViolated = 'WH_LOC_NON_CLAIM_VIOLATED',
  AiAuthorityForbidden = 'WH_LOC_AI_AUTHORITY_FORBIDDEN',
  CollectionLimitExceeded = 'WH_LOC_COLLECTION_LIMIT_EXCEEDED',
}

export interface WarehouseLocationValidationFinding {
  readonly code: WarehouseLocationErrorCode;
  readonly path: string;
  readonly message: string;
}

export type WarehouseLocationValidationResult<TValue = true> =
  | {
      readonly valid: true;
      readonly value: TValue;
      readonly findings: readonly WarehouseLocationValidationFinding[];
    }
  | {
      readonly valid: false;
      readonly value: null;
      readonly findings: readonly WarehouseLocationValidationFinding[];
    };

// ---------------------------------------------------------------------------
// Capacity, Non-Claims, Identity, Lifecycle & Record Contracts
// ---------------------------------------------------------------------------

/**
 * Optional deterministic capacity bounds. Every `null` field means `unknown`,
 * NEVER unlimited. Base-unit quantities use `BigInt` decimal strings scaled
 * by `QUANTITY_SCALE = 1000`.
 */
export interface WarehouseLocationCapacity {
  readonly maxUnitsScaled: string | null;
  readonly maxWeightGrams: string | null;
  readonly maxCartons: number | null;
}

export type CapacitySemantics = 'unknown' | 'partially_bounded' | 'bounded';

/** Explicit non-claims guaranteeing zero competing stock/posting authority. */
export interface WarehouseLocationNonClaims {
  readonly domainId: DomainId.CoreDistribution;
  readonly aiAuthorityLevel: AiAuthorityLevel.None;
  readonly ownsStockQuantities: false;
  readonly isInventoryLedger: false;
  readonly impliesStockExistsAtLocation: false;
  readonly isPersisted: false;
  readonly enablesWarehousePosting: false;
}

export const WAREHOUSE_LOCATION_NON_CLAIMS: WarehouseLocationNonClaims = Object.freeze({
  domainId: DomainId.CoreDistribution,
  aiAuthorityLevel: AiAuthorityLevel.None,
  ownsStockQuantities: false,
  isInventoryLedger: false,
  impliesStockExistsAtLocation: false,
  isPersisted: false,
  enablesWarehousePosting: false,
});

/** Immutable warehouse-location identity bound to exactly one tenant & warehouse. */
export interface WarehouseLocationIdentity {
  readonly locationId: WarehouseLocationId;
  readonly tenantId: TenantId;
  readonly warehouseId: WarehouseId;
  /** Canonical normalized uppercase ASCII code (unique within `(tenantId, warehouseId)`). */
  readonly code: string;
  readonly name: string;
  readonly type: WarehouseLocationType;
  readonly storageClass: WarehouseLocationStorageClass;
  /** Optional organisational parent location (null for flat warehouses). */
  readonly parentLocationId: WarehouseLocationId | null;
  /** Optional free-form group/zone label without requiring a parent entity. */
  readonly groupLabel: string | null;
}

export interface WarehouseLocationLifecycleState {
  readonly status: WarehouseLocationStatus;
  readonly statusReason: string | null;
  readonly version: number;
  readonly updatedAtIso: string;
  readonly updatedBy: ActorId;
}

/** Full pure domain contract for an operational P7 warehouse location. */
export interface WarehouseLocationRecord extends WarehouseLocationNonClaims {
  readonly contractVersion: typeof WAREHOUSE_LOCATION_CONTRACT_VERSION;
  readonly identity: WarehouseLocationIdentity;
  readonly lifecycle: WarehouseLocationLifecycleState;
  readonly capacity: WarehouseLocationCapacity;
  readonly createdAtIso: string;
  readonly createdBy: ActorId;
}

/** Client/caller creation request DTO (never accepts tenantId or stock quantities). */
export interface CreateWarehouseLocationRequestDto {
  readonly warehouseId: WarehouseId;
  readonly code: string;
  readonly name: string;
  readonly type: WarehouseLocationType;
  readonly storageClass?: WarehouseLocationStorageClass;
  readonly parentLocationId?: WarehouseLocationId | null;
  readonly groupLabel?: string | null;
  readonly capacity?: WarehouseLocationCapacity | null;
}

export interface PlacementEligibilityRequest {
  readonly location: WarehouseLocationRecord;
  readonly expectedTenantId: TenantId;
  readonly expectedWarehouseId: WarehouseId;
  readonly intent: 'storage_putaway' | 'picking' | 'receiving' | 'dispatch_staging' | 'quarantine';
  readonly requiredStorageClass?: WarehouseLocationStorageClass;
}

export interface PlacementEligibilityResult {
  readonly eligible: boolean;
  readonly capacitySemantics: CapacitySemantics;
  readonly impliesStockExistsAtLocation: false;
  readonly reasons: readonly string[];
}

// ---------------------------------------------------------------------------
// Explicit Unresolved Policy Flags
// ---------------------------------------------------------------------------

export const UNRESOLVED_LOCATION_POLICY_DECISIONS = Object.freeze([
  'P7-OD-01_optional_location_metadata_on_p3_3_movement',
  'location_capacity_enforcement_mode',
  'location_deactivation_with_active_placement_metadata',
  'cross_storage_class_override_approval',
] as const);

// ---------------------------------------------------------------------------
// Pure Operational Semantics Helpers
// ---------------------------------------------------------------------------

export function classifyLocationCapacitySemantics(
  capacity: WarehouseLocationCapacity,
): CapacitySemantics {
  const present =
    (capacity.maxUnitsScaled !== null ? 1 : 0) +
    (capacity.maxWeightGrams !== null ? 1 : 0) +
    (capacity.maxCartons !== null ? 1 : 0);
  if (present === 0) return 'unknown';
  if (present === 3) return 'bounded';
  return 'partially_bounded';
}

export function isLocationEligibleForDirectPlacement(record: WarehouseLocationRecord): boolean {
  return (
    record.lifecycle.status === WarehouseLocationStatus.Active &&
    PLACEABLE_LOCATION_TYPES.has(record.identity.type)
  );
}

export function isLocationEligibleForSaleableStorage(record: WarehouseLocationRecord): boolean {
  return (
    record.lifecycle.status === WarehouseLocationStatus.Active &&
    SALEABLE_LOCATION_TYPES.has(record.identity.type)
  );
}
