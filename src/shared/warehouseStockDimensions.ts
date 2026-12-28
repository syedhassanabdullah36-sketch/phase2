/**
 * P7.04 — Warehouse Stock Dimensions, Packaging, Batch, Expiry & Handling Unit Contracts.
 *
 * Pure, DB-agnostic, isomorphic domain foundation reusing canonical P3.2, P3.4,
 * P3.6, and P7.03 identities without duplicating any authority:
 * - Product identity: `ProductId` (`src/shared/catalogue.ts`)
 * - Packaging & rational conversion: `PackagingId`, `UnitId`, `SerializedRational`
 *   (`src/shared/catalogueTaxonomy.ts`)
 * - Batch & expiry: `BatchId`, `BatchLifecycleStatus`, `validateIsoDateOnly`
 *   (`src/shared/batchInventory.ts`)
 * - Warehouse & location: `WarehouseId` (`warehouse.ts`),
 *   `WarehouseLocationId` (`warehouseLocationContracts.ts`)
 *
 * STRICT NON-CLAIMS:
 * - Metadata records NEVER own stock quantities, imply stock exists, act as a
 *   second inventory ledger, or perform reservations/posting.
 * - P3.3 `StockLedgerService` remains the SOLE stock ledger and movement authority.
 * - P3.5 `ReservationLifecycleService` remains the SOLE reservation authority.
 * - `WAREHOUSE_POSTING_DISABLED` remains unchanged.
 *
 * Deep-import only; `src/shared/index.ts` is intentionally NOT modified.
 */

import type { BatchId, BatchLifecycleStatus } from './batchInventory.ts';
import type { ProductId } from './catalogue.ts';
import type { PackagingId, SerializedRational, UnitId } from './catalogueTaxonomy.ts';
import { AiAuthorityLevel, DomainId, QUANTITY_SCALE } from './constants.ts';
import type { TenantId } from './security.ts';
import type { WarehouseId } from './warehouse.ts';
import type { WarehouseLocationId } from './warehouseLocationContracts.ts';

export const STOCK_DIMENSIONS_CONTRACT_VERSION = 'p7.04.v1' as const;
export const STOCK_DIMENSIONS_QUANTITY_SCALE = QUANTITY_SCALE;
export const MAX_HANDLING_UNIT_CODE_LENGTH = 40 as const;
export const MAX_HANDLING_UNIT_BARCODE_LENGTH = 80 as const;
export const MAX_POLICY_REF_LENGTH = 128 as const;
export const MAX_DIMENSION_COLLECTION_SIZE = 2_000 as const;
export const MAX_CONVERSION_INTEGER_MAGNITUDE = 999_999_999_999n;

// ---------------------------------------------------------------------------
// Branded Identifier (Only New Identity Needed — Product/Batch/Loc Reused)
// ---------------------------------------------------------------------------

declare const handlingUnitIdBrand: unique symbol;

/** Branded opaque identifier for a tenant-scoped handling unit metadata record. */
export type HandlingUnitId = string & { readonly [handlingUnitIdBrand]: true };

export function asHandlingUnitId(value: string): HandlingUnitId {
  return value as HandlingUnitId;
}

// ---------------------------------------------------------------------------
// Handling Unit Types & Statuses (No Mandatory SSCC / Enterprise Overhead)
// ---------------------------------------------------------------------------

export enum HandlingUnitType {
  Pallet = 'pallet',
  Carton = 'carton',
  Crate = 'crate',
  Box = 'box',
  Drum = 'drum',
  Bag = 'bag',
  Bundle = 'bundle',
  Other = 'other',
}

export enum HandlingUnitStatus {
  Active = 'active',
  Empty = 'empty',
  Damaged = 'damaged',
  Retired = 'retired',
}

// ---------------------------------------------------------------------------
// Explicit Expiry Metadata Semantics (Zero Clock / Timezone / Locale Usage)
// ---------------------------------------------------------------------------

/**
 * Explicit expiry classification metadata.
 * - `expiry_date`: hard expiry date (`YYYY-MM-DD`).
 * - `best_before`: best-before date (`YYYY-MM-DD`).
 * - `missing_unknown`: no expiry captured — NEVER treated as non-expiring.
 * - `explicitly_non_expiring_by_policy`: allowed ONLY with an explicit
 *   non-empty `nonExpiringPolicyRef`.
 */
export enum StockExpiryKind {
  ExpiryDate = 'expiry_date',
  BestBefore = 'best_before',
  MissingUnknown = 'missing_unknown',
  ExplicitlyNonExpiringByPolicy = 'explicitly_non_expiring_by_policy',
}

export interface StockExpiryMetadata {
  readonly kind: StockExpiryKind;
  /** Strict Gregorian `YYYY-MM-DD`, required for `expiry_date`/`best_before`, null otherwise. */
  readonly date: string | null;
  /** Optional strict Gregorian `YYYY-MM-DD`; must be <= `date` when both present. */
  readonly manufacturedDate: string | null;
  /** Required iff `kind === 'explicitly_non_expiring_by_policy'`. */
  readonly nonExpiringPolicyRef: string | null;
}

// ---------------------------------------------------------------------------
// Authoritative Quantity Semantics Separation (Read-Only Reference Enum)
// ---------------------------------------------------------------------------

/**
 * Quantities strictly owned outside P7.04 metadata (P3.3/P3.4/P3.5/P3.7/P7 ops).
 * Included so callers cannot confuse dimension metadata with stock balances.
 */
export const EXTERNAL_QUANTITY_TYPES = Object.freeze([
  'on_hand',
  'reserved',
  'allocated',
  'picked',
  'staged',
  'in_transit',
  'quarantined',
  'damaged',
  'expired',
  'available',
  'unavailable',
] as const);

export type ExternalQuantityType = (typeof EXTERNAL_QUANTITY_TYPES)[number];

// ---------------------------------------------------------------------------
// Error Codes & Validation Envelope
// ---------------------------------------------------------------------------

export enum StockDimensionErrorCode {
  MalformedInput = 'STK_DIM_MALFORMED_INPUT',
  HostileInput = 'STK_DIM_HOSTILE_INPUT',
  UnknownField = 'STK_DIM_UNKNOWN_FIELD',
  InvalidId = 'STK_DIM_INVALID_ID',
  InvalidCode = 'STK_DIM_INVALID_CODE',
  InvalidConversion = 'STK_DIM_INVALID_CONVERSION',
  NonIntegralConversion = 'STK_DIM_NON_INTEGRAL_CONVERSION',
  InvalidBatch = 'STK_DIM_INVALID_BATCH',
  DuplicateBatch = 'STK_DIM_DUPLICATE_BATCH',
  InvalidExpiry = 'STK_DIM_INVALID_EXPIRY',
  MissingExpiryPolicy = 'STK_DIM_MISSING_EXPIRY_POLICY',
  InvalidHandlingUnit = 'STK_DIM_INVALID_HANDLING_UNIT',
  DuplicateHandlingUnit = 'STK_DIM_DUPLICATE_HANDLING_UNIT',
  TenantMismatch = 'STK_DIM_TENANT_MISMATCH',
  ProductMismatch = 'STK_DIM_PRODUCT_MISMATCH',
  BaseUnitMismatch = 'STK_DIM_BASE_UNIT_MISMATCH',
  WarehouseMismatch = 'STK_DIM_WAREHOUSE_MISMATCH',
  NonClaimViolated = 'STK_DIM_NON_CLAIM_VIOLATED',
  AiAuthorityForbidden = 'STK_DIM_AI_AUTHORITY_FORBIDDEN',
  CollectionLimitExceeded = 'STK_DIM_COLLECTION_LIMIT_EXCEEDED',
}

export interface StockDimensionValidationFinding {
  readonly code: StockDimensionErrorCode;
  readonly path: string;
  readonly message: string;
}

export type StockDimensionValidationResult<TValue = true> =
  | {
      readonly valid: true;
      readonly value: TValue;
      readonly findings: readonly StockDimensionValidationFinding[];
    }
  | {
      readonly valid: false;
      readonly value: null;
      readonly findings: readonly StockDimensionValidationFinding[];
    };

// ---------------------------------------------------------------------------
// Metadata Contracts (Zero Stock Quantities Stored Anywhere)
// ---------------------------------------------------------------------------

export interface StockDimensionNonClaims {
  readonly domainId: DomainId.CoreDistribution;
  readonly aiAuthorityLevel: AiAuthorityLevel.None;
  readonly ownsStockQuantities: false;
  readonly isInventoryLedger: false;
  readonly isReservationAuthority: false;
  readonly impliesStockExists: false;
  readonly isPersisted: false;
  readonly enablesWarehousePosting: false;
}

export const STOCK_DIMENSION_NON_CLAIMS: StockDimensionNonClaims = Object.freeze({
  domainId: DomainId.CoreDistribution,
  aiAuthorityLevel: AiAuthorityLevel.None,
  ownsStockQuantities: false,
  isInventoryLedger: false,
  isReservationAuthority: false,
  impliesStockExists: false,
  isPersisted: false,
  enablesWarehousePosting: false,
});

/**
 * Packaging dimension reference linking to canonical P3.2 `PackagingId` & `UnitId`.
 * Products with a single base unit omit this (optional).
 */
export interface StockPackagingRef {
  readonly packagingId: PackagingId;
  readonly tenantId: TenantId;
  readonly productId: ProductId;
  readonly unitId: UnitId;
  readonly baseUnitId: UnitId;
  /** Exact positive rational: base units per 1 package unit. */
  readonly baseQtyPerPackage: SerializedRational;
  /** Optional display label (e.g. "Carton of 24"). Never used in conversion math. */
  readonly label: string | null;
}

/**
 * Batch/lot metadata reference reusing canonical P3.4 `BatchId` & lifecycle enum.
 * Products without batch tracking omit this (optional).
 */
export interface StockBatchRef {
  readonly batchId: BatchId;
  readonly tenantId: TenantId;
  readonly productId: ProductId;
  readonly baseUnitId: UnitId;
  readonly batchNumber: string;
  readonly normalizedBatchNumber: string;
  readonly lifecycleStatus: BatchLifecycleStatus;
  readonly expiry: StockExpiryMetadata;
}

/**
 * Minimal handling-unit metadata (pallet, carton, crate, etc.).
 * Optional external barcode — zero mandatory SSCC or enterprise LPN requirements.
 * NEVER stores stock quantities or creates a second inventory ledger.
 */
export interface HandlingUnitRef extends StockDimensionNonClaims {
  readonly handlingUnitId: HandlingUnitId;
  readonly tenantId: TenantId;
  /** Normalized uppercase ASCII identifier unique per tenant. */
  readonly code: string;
  readonly type: HandlingUnitType;
  readonly status: HandlingUnitStatus;
  readonly warehouseId: WarehouseId | null;
  readonly locationId: WarehouseLocationId | null;
  /** Optional external barcode / SSCC / QR string; never mandatory. */
  readonly externalBarcode: string | null;
}

/**
 * Composite pure stock dimension identity binding canonical references.
 * Optional fields remain explicit `null` when absent.
 */
export interface StockDimensionMetadataRecord extends StockDimensionNonClaims {
  readonly contractVersion: typeof STOCK_DIMENSIONS_CONTRACT_VERSION;
  readonly tenantId: TenantId;
  readonly productId: ProductId;
  readonly baseUnitId: UnitId;
  readonly warehouseId: WarehouseId | null;
  readonly locationId: WarehouseLocationId | null;
  readonly packaging: StockPackagingRef | null;
  readonly batch: StockBatchRef | null;
  readonly handlingUnit: HandlingUnitRef | null;
  /** Optional direct expiry metadata when batch is absent. */
  readonly standaloneExpiry: StockExpiryMetadata | null;
}

export interface ExactBaseConversionResult {
  readonly packageCount: string;
  readonly baseQtyPerPackage: SerializedRational;
  readonly baseQtyUnscaled: string;
  readonly baseQtyScaled: string;
  readonly quantityScale: typeof QUANTITY_SCALE;
}

export const UNRESOLVED_STOCK_DIMENSION_POLICIES = Object.freeze([
  'non_expiring_product_classification_policy',
  'mandatory_batch_tracking_by_category_policy',
  'P7-OD-01_optional_location_metadata_on_p3_3_movement',
  'P7-OD-02_min_remaining_shelf_life_and_fefo_override',
] as const);
