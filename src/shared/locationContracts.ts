/**
 * Shared Canonical Location Identity & Hierarchy Contracts
 * for DISTROVA Phase 2 (P3.7.3-A).
 *
 * DB-agnostic, isomorphic, strictly pure and non-mutating.
 *
 * Reuses existing canonical authorities without duplicating them:
 * - `WarehouseId`, `WarehouseAttributionRef`, `validateWarehouseAttributionRef` (`warehouse.ts`)
 * - `CustodyPhysicalLocation`, `TransitRefId`, `VehicleRefId` (`custodyContracts.ts`)
 * - `DispatchManifestId` (`transferContracts.ts`)
 * - `TenantId` (`security.ts`)
 *
 * STRICT SCOPE BOUNDARIES (P3.7.3-A):
 * - Defines ONLY location types and parent-child relationships already
 *   evidenced in P3.6 (`warehouse`, `legacy_unassigned`) and P3.7.2-B
 *   (`receiving_inspection`, `quarantine`, `in_transit`, `vehicle`).
 * - Does NOT invent sub-warehouse hierarchy levels (aisle, rack, bin, zone,
 *   shelf, region, or depot), default locations, ownership rules, lifecycle
 *   transitions, or normalization/uniqueness policies.
 * - Does NOT create a second warehouse registry, ledger, FEFO, reservation,
 *   quantity conversion, availability, or custody engine.
 * - Structural validity proves shape and hierarchy consistency ONLY — NEVER
 *   database existence, tenant ownership, RBAC access, custody, or stock
 *   availability.
 */

import type { CustodyPhysicalLocation, TransitRefId, VehicleRefId } from './custodyContracts.ts';
import type { TenantId } from './security.ts';
import type { DispatchManifestId } from './transferContracts.ts';
import {
  validateWarehouseAttributionRef,
  type WarehouseAttributionRef,
  type WarehouseId,
} from './warehouse.ts';

// ---------------------------------------------------------------------------
// Branded Identifier
// ---------------------------------------------------------------------------

declare const locationIdBrand: unique symbol;

/** Branded opaque identifier for a validated location node within a tenant. */
export type LocationId = string & { readonly [locationIdBrand]: true };

export function asLocationId(value: string): LocationId {
  return value as LocationId;
}

// ---------------------------------------------------------------------------
// Repository-Evidenced Location Types & Hierarchy Matrix
// ---------------------------------------------------------------------------

/**
 * Location types strictly backed by P3.6 and P3.7.2-B repository evidence:
 * - `warehouse`: P3.6 `WarehouseAttributionRef` root (never nested under another warehouse).
 * - `receiving_inspection`: P3.7.2-B `ReceivingInspectionLocation` child of its owning `warehouse`.
 * - `quarantine`: P3.7.2-B `QuarantineLocation` child of its owning `warehouse`.
 * - `in_transit`: P3.7.2-B `InTransitLocation` root (independent of warehouses).
 * - `vehicle`: P3.7.2-B `VehicleLocation` root (physical location only; never a custodian).
 * - `legacy_unassigned`: P3.6.4/P3.6.5 unassigned scope root sentinel (never given a `warehouseId`).
 */
export enum LocationType {
  Warehouse = 'warehouse',
  ReceivingInspection = 'receiving_inspection',
  Quarantine = 'quarantine',
  InTransit = 'in_transit',
  Vehicle = 'vehicle',
  LegacyUnassigned = 'legacy_unassigned',
}

/**
 * The ONLY parent-child relationships evidenced in existing contracts:
 * - `warehouse` -> `receiving_inspection` (same tenantId + same warehouseId)
 * - `warehouse` -> `quarantine` (same tenantId + same warehouseId)
 *
 * All other location types are strictly root-only (`parentLocationId: null`)
 * until owner policy authorizes additional hierarchy tiers.
 */
export const LOCATION_ALLOWED_PARENT_TYPES: Readonly<Record<LocationType, readonly LocationType[]>> =
  Object.freeze({
    [LocationType.Warehouse]: Object.freeze([]),
    [LocationType.ReceivingInspection]: Object.freeze([LocationType.Warehouse]),
    [LocationType.Quarantine]: Object.freeze([LocationType.Warehouse]),
    [LocationType.InTransit]: Object.freeze([]),
    [LocationType.Vehicle]: Object.freeze([]),
    [LocationType.LegacyUnassigned]: Object.freeze([]),
  });

/**
 * Explicitly unresolved location policies — documented rather than defaulted.
 */
export const UNRESOLVED_LOCATION_POLICY_DECISIONS = Object.freeze([
  'sub_warehouse_hierarchy_levels',
  'location_code_normalization_and_db_uniqueness',
  'bay_and_zone_code_uniqueness_policy',
  'default_location_assignment',
  'legacy_unassigned_migration_mapping',
  'location_lifecycle_and_deactivation_rules',
  'adjacent_site_transit_policy',
] as const);

export type UnresolvedLocationPolicyDecision =
  (typeof UNRESOLVED_LOCATION_POLICY_DECISIONS)[number];

// ---------------------------------------------------------------------------
// Stable Error Codes & Validation Envelopes
// ---------------------------------------------------------------------------

export enum LocationErrorCode {
  ValidationError = 'LOCATION_VALIDATION_ERROR',
  UnknownField = 'LOCATION_UNKNOWN_FIELD',
  InvalidIdentity = 'LOCATION_INVALID_IDENTITY',
  InvalidLocationType = 'LOCATION_INVALID_LOCATION_TYPE',
  TenantMismatch = 'LOCATION_TENANT_MISMATCH',
  WarehouseMismatch = 'LOCATION_WAREHOUSE_MISMATCH',
  DuplicateLocationId = 'LOCATION_DUPLICATE_ID',
  DuplicateSemanticIdentity = 'LOCATION_DUPLICATE_SEMANTIC_IDENTITY',
  MissingParentReference = 'LOCATION_MISSING_PARENT_REFERENCE',
  InvalidParentChild = 'LOCATION_INVALID_PARENT_CHILD',
  UnsupportedHierarchy = 'LOCATION_UNSUPPORTED_HIERARCHY',
  HierarchyCycle = 'LOCATION_HIERARCHY_CYCLE',
  LegacyIsolationViolation = 'LOCATION_LEGACY_ISOLATION_VIOLATION',
  AuthorityViolation = 'LOCATION_AUTHORITY_VIOLATION',
}

export interface LocationValidationFailure {
  readonly valid: false;
  readonly code: LocationErrorCode;
  readonly message: string;
  readonly details?: Readonly<Record<string, string | number | boolean | null>>;
}

export type LocationValidationResult<TValue = true> =
  | { readonly valid: true; readonly value: TValue }
  | LocationValidationFailure;

// ---------------------------------------------------------------------------
// Location Node Contracts (Explicit Discriminated Union + Non-Claims)
// ---------------------------------------------------------------------------

export interface LocationNodeNonClaims {
  readonly isPersisted: false;
  readonly isWarehouseRegistryRecord: false;
  readonly grantsAccess: false;
  readonly establishesCustody: false;
  readonly establishesStockAvailability: false;
}

export interface WarehouseLocationNode extends LocationNodeNonClaims {
  readonly locationId: LocationId;
  readonly locationType: LocationType.Warehouse;
  readonly tenantId: TenantId;
  readonly parentLocationId: null;
  readonly warehouse: WarehouseAttributionRef;
}

export interface ReceivingInspectionLocationNode extends LocationNodeNonClaims {
  readonly locationId: LocationId;
  readonly locationType: LocationType.ReceivingInspection;
  readonly tenantId: TenantId;
  readonly parentLocationId: LocationId;
  readonly warehouse: WarehouseAttributionRef;
  /** Preserved verbatim (no case-folding or normalization invented). */
  readonly bayCode: string | null;
}

export interface QuarantineLocationNode extends LocationNodeNonClaims {
  readonly locationId: LocationId;
  readonly locationType: LocationType.Quarantine;
  readonly tenantId: TenantId;
  readonly parentLocationId: LocationId;
  readonly warehouse: WarehouseAttributionRef;
  /** Preserved verbatim (no case-folding or normalization invented). */
  readonly zoneCode: string | null;
}

export interface InTransitLocationNode extends LocationNodeNonClaims {
  readonly locationId: LocationId;
  readonly locationType: LocationType.InTransit;
  readonly tenantId: TenantId;
  readonly parentLocationId: null;
  readonly transitRefId: TransitRefId;
  readonly manifestId: DispatchManifestId;
}

export interface VehicleLocationNode extends LocationNodeNonClaims {
  readonly locationId: LocationId;
  readonly locationType: LocationType.Vehicle;
  readonly tenantId: TenantId;
  readonly parentLocationId: null;
  readonly vehicleRefId: VehicleRefId;
  /** Preserved verbatim (no case-folding or normalization invented). */
  readonly vehicleCode: string;
}

export interface LegacyUnassignedLocationNode extends LocationNodeNonClaims {
  readonly locationId: LocationId;
  readonly locationType: LocationType.LegacyUnassigned;
  readonly tenantId: TenantId;
  readonly parentLocationId: null;
  readonly scope: 'legacy_unassigned';
}

export type LocationHierarchyNode =
  | WarehouseLocationNode
  | ReceivingInspectionLocationNode
  | QuarantineLocationNode
  | InTransitLocationNode
  | VehicleLocationNode
  | LegacyUnassignedLocationNode;

export interface LocationHierarchySnapshot {
  readonly tenantId: TenantId | null;
  readonly nodes: readonly LocationHierarchyNode[];
  readonly rootLocationIds: readonly LocationId[];
  readonly childrenByParentId: Readonly<Record<string, readonly LocationId[]>>;
  readonly semanticKeys: readonly string[];
  readonly isPersisted: false;
  readonly isWarehouseRegistryRecord: false;
  readonly grantsAccess: false;
  readonly establishesCustody: false;
  readonly establishesStockAvailability: false;
}

// ---------------------------------------------------------------------------
// Internal Strict Pure Helpers
// ---------------------------------------------------------------------------

const CONTROL_CHAR_PATTERN = /[\u0000-\u001F\u007F]/;
const MAX_ID_LENGTH = 128;
const MAX_CODE_LENGTH = 64;

const VALID_LOCATION_TYPES = new Set<string>(Object.values(LocationType));

const NON_CLAIM_KEYS = [
  'isPersisted',
  'isWarehouseRegistryRecord',
  'grantsAccess',
  'establishesCustody',
  'establishesStockAvailability',
] as const;

const ALLOWED_KEYS_BY_TYPE: Readonly<Record<LocationType, ReadonlySet<string>>> = {
  [LocationType.Warehouse]: new Set([
    'locationId',
    'locationType',
    'tenantId',
    'parentLocationId',
    'warehouse',
    ...NON_CLAIM_KEYS,
  ]),
  [LocationType.ReceivingInspection]: new Set([
    'locationId',
    'locationType',
    'tenantId',
    'parentLocationId',
    'warehouse',
    'bayCode',
    ...NON_CLAIM_KEYS,
  ]),
  [LocationType.Quarantine]: new Set([
    'locationId',
    'locationType',
    'tenantId',
    'parentLocationId',
    'warehouse',
    'zoneCode',
    ...NON_CLAIM_KEYS,
  ]),
  [LocationType.InTransit]: new Set([
    'locationId',
    'locationType',
    'tenantId',
    'parentLocationId',
    'transitRefId',
    'manifestId',
    ...NON_CLAIM_KEYS,
  ]),
  [LocationType.Vehicle]: new Set([
    'locationId',
    'locationType',
    'tenantId',
    'parentLocationId',
    'vehicleRefId',
    'vehicleCode',
    ...NON_CLAIM_KEYS,
  ]),
  [LocationType.LegacyUnassigned]: new Set([
    'locationId',
    'locationType',
    'tenantId',
    'parentLocationId',
    'scope',
    ...NON_CLAIM_KEYS,
  ]),
};

function fail(
  code: LocationErrorCode,
  message: string,
  details?: Readonly<Record<string, string | number | boolean | null>>,
): LocationValidationFailure {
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
): LocationValidationFailure | null {
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) {
      return fail(
        LocationErrorCode.UnknownField,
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
): LocationValidationResult<string> {
  if (typeof value !== 'string') {
    return fail(LocationErrorCode.InvalidIdentity, `${label} must be a non-empty string.`);
  }
  if (value.length === 0 || value.length > MAX_ID_LENGTH) {
    return fail(
      LocationErrorCode.InvalidIdentity,
      `${label} must be between 1 and ${MAX_ID_LENGTH} characters.`,
    );
  }
  if (value.trim() !== value || CONTROL_CHAR_PATTERN.test(value)) {
    return fail(
      LocationErrorCode.InvalidIdentity,
      `${label} must not contain leading/trailing whitespace or control characters.`,
    );
  }
  return { valid: true, value };
}

function validateOptionalVerbatimCode(
  value: unknown,
  label: string,
): LocationValidationResult<string | null> {
  if (value === null) return { valid: true, value: null };
  if (typeof value !== 'string') {
    return fail(LocationErrorCode.ValidationError, `${label} must be a string or null.`);
  }
  if (value.length === 0 || value.length > MAX_CODE_LENGTH) {
    return fail(
      LocationErrorCode.ValidationError,
      `${label} must be between 1 and ${MAX_CODE_LENGTH} characters when provided.`,
    );
  }
  if (value.trim() !== value || CONTROL_CHAR_PATTERN.test(value)) {
    return fail(
      LocationErrorCode.ValidationError,
      `${label} must not contain leading/trailing whitespace or control characters.`,
    );
  }
  return { valid: true, value };
}

function validateRequiredVerbatimCode(
  value: unknown,
  label: string,
): LocationValidationResult<string> {
  const res = validateOptionalVerbatimCode(value, label);
  if (!res.valid) return res;
  if (res.value === null) {
    return fail(LocationErrorCode.ValidationError, `${label} must be a non-empty string.`);
  }
  return { valid: true, value: res.value };
}

function validateNonClaims(
  raw: Record<string, unknown>,
  label: string,
): LocationValidationFailure | null {
  for (const key of NON_CLAIM_KEYS) {
    if (raw[key] !== false) {
      return fail(
        LocationErrorCode.AuthorityViolation,
        `${label}.${key} must be explicitly false in pure location contracts.`,
        { field: key },
      );
    }
  }
  return null;
}

function buildSemanticIdentityKey(node: LocationHierarchyNode): string {
  switch (node.locationType) {
    case LocationType.Warehouse:
      return JSON.stringify([node.tenantId, node.locationType, node.warehouse.warehouseId]);
    case LocationType.ReceivingInspection:
      return JSON.stringify([
        node.tenantId,
        node.locationType,
        node.warehouse.warehouseId,
        node.bayCode,
      ]);
    case LocationType.Quarantine:
      return JSON.stringify([
        node.tenantId,
        node.locationType,
        node.warehouse.warehouseId,
        node.zoneCode,
      ]);
    case LocationType.InTransit:
      return JSON.stringify([
        node.tenantId,
        node.locationType,
        node.transitRefId,
        node.manifestId,
      ]);
    case LocationType.Vehicle:
      return JSON.stringify([node.tenantId, node.locationType, node.vehicleRefId]);
    case LocationType.LegacyUnassigned:
      return JSON.stringify([node.tenantId, node.locationType]);
  }
}

function freezeNonClaims(): LocationNodeNonClaims {
  return {
    isPersisted: false,
    isWarehouseRegistryRecord: false,
    grantsAccess: false,
    establishesCustody: false,
    establishesStockAvailability: false,
  };
}

// ---------------------------------------------------------------------------
// Public Pure Validators
// ---------------------------------------------------------------------------

/**
 * Validates a single location identity node strictly and returns a deeply
 * frozen canonical copy. Never mutates input or invents defaults.
 */
export function validateLocationNode(
  raw: unknown,
  expectedTenantId?: TenantId,
): LocationValidationResult<LocationHierarchyNode> {
  if (!isPlainObject(raw)) {
    return fail(LocationErrorCode.ValidationError, 'Location node must be a plain object.');
  }
  if (typeof raw.locationType !== 'string' || !VALID_LOCATION_TYPES.has(raw.locationType)) {
    return fail(
      LocationErrorCode.InvalidLocationType,
      `Unsupported or missing locationType "${String(raw.locationType)}".`,
    );
  }
  const locationType = raw.locationType as LocationType;

  const unknownErr = assertAllowedKeys(
    raw,
    ALLOWED_KEYS_BY_TYPE[locationType],
    `LocationNode(${locationType})`,
  );
  if (unknownErr) return unknownErr;

  const idRes = validateStrictId(raw.locationId, 'locationId');
  if (!idRes.valid) return idRes;
  const locationId = asLocationId(idRes.value);

  const tenantRes = validateStrictId(raw.tenantId, 'tenantId');
  if (!tenantRes.valid) return tenantRes;
  const tenantId = tenantRes.value as TenantId;

  if (expectedTenantId !== undefined && (tenantId as string) !== (expectedTenantId as string)) {
    return fail(
      LocationErrorCode.TenantMismatch,
      `Location "${locationId}" tenantId does not match expected tenant.`,
    );
  }

  const nonClaimErr = validateNonClaims(raw, `LocationNode(${locationId})`);
  if (nonClaimErr) return nonClaimErr;

  const allowedParents = LOCATION_ALLOWED_PARENT_TYPES[locationType];
  let parentLocationId: LocationId | null = null;
  if (raw.parentLocationId !== null) {
    const parentRes = validateStrictId(raw.parentLocationId, 'parentLocationId');
    if (!parentRes.valid) return parentRes;
    parentLocationId = asLocationId(parentRes.value);
    if (allowedParents.length === 0) {
      return fail(
        LocationErrorCode.UnsupportedHierarchy,
        `Location type "${locationType}" is root-only and cannot have parentLocationId "${parentLocationId}".`,
      );
    }
    if ((parentLocationId as string) === (locationId as string)) {
      return fail(
        LocationErrorCode.HierarchyCycle,
        `Location "${locationId}" cannot reference itself as parentLocationId.`,
      );
    }
  } else if (allowedParents.length > 0) {
    return fail(
      LocationErrorCode.InvalidParentChild,
      `Location type "${locationType}" requires a non-null parentLocationId referencing its owning warehouse.`,
    );
  }

  switch (locationType) {
    case LocationType.Warehouse: {
      const whRes = validateWarehouseAttributionRef(raw.warehouse);
      if (!whRes.valid) {
        return fail(LocationErrorCode.WarehouseMismatch, whRes.message);
      }
      if ((whRes.value.tenantId as string) !== (tenantId as string)) {
        return fail(
          LocationErrorCode.TenantMismatch,
          `Warehouse location "${locationId}" warehouse.tenantId mismatches node tenantId.`,
        );
      }
      return {
        valid: true,
        value: Object.freeze({
          locationId,
          locationType: LocationType.Warehouse,
          tenantId,
          parentLocationId: null,
          warehouse: Object.freeze({
            tenantId: whRes.value.tenantId,
            warehouseId: whRes.value.warehouseId,
          }),
          ...freezeNonClaims(),
        }),
      };
    }

    case LocationType.ReceivingInspection: {
      const whRes = validateWarehouseAttributionRef(raw.warehouse);
      if (!whRes.valid) {
        return fail(LocationErrorCode.WarehouseMismatch, whRes.message);
      }
      if ((whRes.value.tenantId as string) !== (tenantId as string)) {
        return fail(
          LocationErrorCode.TenantMismatch,
          `Receiving inspection location "${locationId}" warehouse.tenantId mismatches node tenantId.`,
        );
      }
      const bayRes = validateOptionalVerbatimCode(raw.bayCode, 'bayCode');
      if (!bayRes.valid) return bayRes;
      return {
        valid: true,
        value: Object.freeze({
          locationId,
          locationType: LocationType.ReceivingInspection,
          tenantId,
          parentLocationId: parentLocationId!,
          warehouse: Object.freeze({
            tenantId: whRes.value.tenantId,
            warehouseId: whRes.value.warehouseId,
          }),
          bayCode: bayRes.value,
          ...freezeNonClaims(),
        }),
      };
    }

    case LocationType.Quarantine: {
      const whRes = validateWarehouseAttributionRef(raw.warehouse);
      if (!whRes.valid) {
        return fail(LocationErrorCode.WarehouseMismatch, whRes.message);
      }
      if ((whRes.value.tenantId as string) !== (tenantId as string)) {
        return fail(
          LocationErrorCode.TenantMismatch,
          `Quarantine location "${locationId}" warehouse.tenantId mismatches node tenantId.`,
        );
      }
      const zoneRes = validateOptionalVerbatimCode(raw.zoneCode, 'zoneCode');
      if (!zoneRes.valid) return zoneRes;
      return {
        valid: true,
        value: Object.freeze({
          locationId,
          locationType: LocationType.Quarantine,
          tenantId,
          parentLocationId: parentLocationId!,
          warehouse: Object.freeze({
            tenantId: whRes.value.tenantId,
            warehouseId: whRes.value.warehouseId,
          }),
          zoneCode: zoneRes.value,
          ...freezeNonClaims(),
        }),
      };
    }

    case LocationType.InTransit: {
      const trRes = validateStrictId(raw.transitRefId, 'transitRefId');
      if (!trRes.valid) return trRes;
      const manRes = validateStrictId(raw.manifestId, 'manifestId');
      if (!manRes.valid) return manRes;
      return {
        valid: true,
        value: Object.freeze({
          locationId,
          locationType: LocationType.InTransit,
          tenantId,
          parentLocationId: null,
          transitRefId: trRes.value as TransitRefId,
          manifestId: manRes.value as DispatchManifestId,
          ...freezeNonClaims(),
        }),
      };
    }

    case LocationType.Vehicle: {
      const vehRes = validateStrictId(raw.vehicleRefId, 'vehicleRefId');
      if (!vehRes.valid) return vehRes;
      const codeRes = validateRequiredVerbatimCode(raw.vehicleCode, 'vehicleCode');
      if (!codeRes.valid) return codeRes;
      return {
        valid: true,
        value: Object.freeze({
          locationId,
          locationType: LocationType.Vehicle,
          tenantId,
          parentLocationId: null,
          vehicleRefId: vehRes.value as VehicleRefId,
          vehicleCode: codeRes.value,
          ...freezeNonClaims(),
        }),
      };
    }

    case LocationType.LegacyUnassigned: {
      if (raw.scope !== 'legacy_unassigned') {
        return fail(
          LocationErrorCode.LegacyIsolationViolation,
          `legacy_unassigned location "${locationId}" must have scope "legacy_unassigned".`,
        );
      }
      return {
        valid: true,
        value: Object.freeze({
          locationId,
          locationType: LocationType.LegacyUnassigned,
          tenantId,
          parentLocationId: null,
          scope: 'legacy_unassigned' as const,
          ...freezeNonClaims(),
        }),
      };
    }
  }
}

/**
 * Pure single-edge check confirming that `parent -> child` is allowed,
 * same-tenant, non-cyclic (no self-edge), and warehouse-aligned.
 */
export function validateLocationParentChildEdge(
  parent: LocationHierarchyNode,
  child: LocationHierarchyNode,
): LocationValidationResult<true> {
  if ((parent.locationId as string) === (child.locationId as string)) {
    return fail(
      LocationErrorCode.HierarchyCycle,
      `Location "${child.locationId}" cannot be its own parent.`,
    );
  }
  if ((parent.tenantId as string) !== (child.tenantId as string)) {
    return fail(
      LocationErrorCode.TenantMismatch,
      `Parent "${parent.locationId}" and child "${child.locationId}" belong to different tenants.`,
    );
  }
  if (child.locationType === LocationType.LegacyUnassigned || parent.locationType === LocationType.LegacyUnassigned) {
    return fail(
      LocationErrorCode.LegacyIsolationViolation,
      'legacy_unassigned scope must remain completely isolated with no parent or child links.',
    );
  }
  const allowedParents = LOCATION_ALLOWED_PARENT_TYPES[child.locationType];
  if (!allowedParents.includes(parent.locationType)) {
    return fail(
      LocationErrorCode.UnsupportedHierarchy,
      `Unsupported parent-child edge "${parent.locationType}" -> "${child.locationType}".`,
    );
  }
  if (
    parent.locationType === LocationType.Warehouse &&
    (child.locationType === LocationType.ReceivingInspection ||
      child.locationType === LocationType.Quarantine)
  ) {
    if ((parent.warehouse.warehouseId as string) !== (child.warehouse.warehouseId as string)) {
      return fail(
        LocationErrorCode.WarehouseMismatch,
        `Child "${child.locationId}" warehouseId does not match parent warehouse "${parent.locationId}".`,
      );
    }
  }
  return { valid: true, value: true };
}

/**
 * Deterministically validates a complete location hierarchy context:
 * - Individual node validity and explicit non-claims.
 * - Single-tenant consistency when `expectedTenantId` is provided (and
 *   cross-tenant parent rejection regardless).
 * - Duplicate `locationId` detection.
 * - Duplicate canonical semantic identity detection within a tenant.
 * - Missing/dangling `parentLocationId` reference detection.
 * - Unsupported parent-child relationship & warehouseId mismatch detection.
 * - General graph cycle detection (self-loops and arbitrary-length cycles).
 *
 * Returns a deeply frozen, sorted, deterministic snapshot.
 */
export function validateLocationHierarchy(
  rawNodes: unknown,
  expectedTenantId?: TenantId,
): LocationValidationResult<LocationHierarchySnapshot> {
  if (!Array.isArray(rawNodes)) {
    return fail(LocationErrorCode.ValidationError, 'Location hierarchy input must be an array.');
  }

  const nodesById = new Map<string, LocationHierarchyNode>();
  const semanticKeyOwner = new Map<string, string>();
  const validatedNodes: LocationHierarchyNode[] = [];

  for (let i = 0; i < rawNodes.length; i += 1) {
    const res = validateLocationNode(rawNodes[i], expectedTenantId);
    if (!res.valid) {
      return fail(res.code, `nodes[${i}]: ${res.message}`, res.details);
    }
    const node = res.value;
    const idKey = node.locationId as string;

    if (nodesById.has(idKey)) {
      return fail(
        LocationErrorCode.DuplicateLocationId,
        `Duplicate locationId "${idKey}" in validation context.`,
        { locationId: idKey },
      );
    }
    nodesById.set(idKey, node);

    const semanticKey = buildSemanticIdentityKey(node);
    const existingOwner = semanticKeyOwner.get(semanticKey);
    if (existingOwner !== undefined) {
      return fail(
        LocationErrorCode.DuplicateSemanticIdentity,
        `Duplicate semantic location identity between "${existingOwner}" and "${idKey}".`,
        { existingLocationId: existingOwner, locationId: idKey },
      );
    }
    semanticKeyOwner.set(semanticKey, idKey);
    validatedNodes.push(node);
  }

  // 1. Validate that every non-null parentLocationId exists in context.
  for (const node of validatedNodes) {
    if (node.parentLocationId !== null) {
      const parentKey = node.parentLocationId as string;
      if (!nodesById.has(parentKey)) {
        return fail(
          LocationErrorCode.MissingParentReference,
          `Location "${node.locationId}" references missing parentLocationId "${parentKey}".`,
          { locationId: node.locationId, parentLocationId: parentKey },
        );
      }
    }
  }

  // 2. Explicit 3-color cycle detection over parent links (handles arbitrary lengths).
  const state = new Map<string, 'visiting' | 'visited'>();
  for (const node of validatedNodes) {
    const startId = node.locationId as string;
    if (state.get(startId) === 'visited') continue;

    const trail: string[] = [];
    let currentId: string | null = startId;
    while (currentId !== null) {
      const curState = state.get(currentId);
      if (curState === 'visited') break;
      if (curState === 'visiting') {
        return fail(
          LocationErrorCode.HierarchyCycle,
          `Cycle detected in location hierarchy involving "${currentId}".`,
          { locationId: currentId },
        );
      }
      state.set(currentId, 'visiting');
      trail.push(currentId);
      const curNode = nodesById.get(currentId);
      currentId = curNode && curNode.parentLocationId !== null
        ? (curNode.parentLocationId as string)
        : null;
    }
    for (const id of trail) {
      state.set(id, 'visited');
    }
  }

  // 3. Validate allowed parent-child edges, tenant match, and warehouse alignment.
  const childrenMap = new Map<string, LocationId[]>();
  const rootIds: LocationId[] = [];

  for (const node of validatedNodes) {
    if (node.parentLocationId === null) {
      rootIds.push(node.locationId);
      continue;
    }
    const parentKey = node.parentLocationId as string;
    const parent = nodesById.get(parentKey)!;
    const edgeRes = validateLocationParentChildEdge(parent, node);
    if (!edgeRes.valid) {
      return edgeRes;
    }
    const list = childrenMap.get(parentKey) ?? [];
    list.push(node.locationId);
    childrenMap.set(parentKey, list);
  }

  // Deterministic ordering by locationId.
  const sortedNodes = [...validatedNodes].sort((a, b) =>
    (a.locationId as string).localeCompare(b.locationId as string),
  );
  const sortedRootIds = [...rootIds].sort((a, b) => (a as string).localeCompare(b as string));
  const frozenChildren: Record<string, readonly LocationId[]> = {};
  const sortedParentKeys = [...childrenMap.keys()].sort((a, b) => a.localeCompare(b));
  for (const parentKey of sortedParentKeys) {
    const kids = childrenMap.get(parentKey)!;
    frozenChildren[parentKey] = Object.freeze(
      [...kids].sort((a, b) => (a as string).localeCompare(b as string)),
    );
  }
  const sortedSemanticKeys = [...semanticKeyOwner.keys()].sort((a, b) => a.localeCompare(b));

  const tenantSet = new Set(sortedNodes.map((n) => n.tenantId as string));
  const resolvedTenant: TenantId | null =
    expectedTenantId ?? (tenantSet.size === 1 ? sortedNodes[0].tenantId : null);

  return {
    valid: true,
    value: Object.freeze({
      tenantId: resolvedTenant,
      nodes: Object.freeze(sortedNodes),
      rootLocationIds: Object.freeze(sortedRootIds),
      childrenByParentId: Object.freeze(frozenChildren),
      semanticKeys: Object.freeze(sortedSemanticKeys),
      ...freezeNonClaims(),
    }),
  };
}

/**
 * Pure adapter mapping a P3.7.2-B `CustodyPhysicalLocation` onto a canonical
 * `LocationHierarchyNode` without mutating input or creating a custody engine.
 * Note: `origin_warehouse` and `destination_warehouse` both represent a P3.6
 * `warehouse` node (`warehouseId` preserved unchanged).
 */
export function fromCustodyPhysicalLocation(
  location: CustodyPhysicalLocation,
  locationId: LocationId,
  parentLocationId: LocationId | null,
): LocationValidationResult<LocationHierarchyNode> {
  switch (location.kind) {
    case 'origin_warehouse':
    case 'destination_warehouse':
      return validateLocationNode({
        locationId,
        locationType: LocationType.Warehouse,
        tenantId: location.warehouse.tenantId,
        parentLocationId,
        warehouse: location.warehouse,
        ...freezeNonClaims(),
      });
    case 'receiving_inspection':
      return validateLocationNode({
        locationId,
        locationType: LocationType.ReceivingInspection,
        tenantId: location.warehouse.tenantId,
        parentLocationId,
        warehouse: location.warehouse,
        bayCode: location.bayCode,
        ...freezeNonClaims(),
      });
    case 'quarantine':
      return validateLocationNode({
        locationId,
        locationType: LocationType.Quarantine,
        tenantId: location.warehouse.tenantId,
        parentLocationId,
        warehouse: location.warehouse,
        zoneCode: location.zoneCode,
        ...freezeNonClaims(),
      });
    case 'in_transit':
      return validateLocationNode({
        locationId,
        locationType: LocationType.InTransit,
        tenantId: location.tenantId,
        parentLocationId,
        transitRefId: location.transitRefId,
        manifestId: location.manifestId,
        ...freezeNonClaims(),
      });
    case 'vehicle':
      return validateLocationNode({
        locationId,
        locationType: LocationType.Vehicle,
        tenantId: location.tenantId,
        parentLocationId,
        vehicleRefId: location.vehicleRefId,
        vehicleCode: location.vehicleCode,
        ...freezeNonClaims(),
      });
  }
}

/**
 * Pure helper returning the owning `WarehouseId` for warehouse-scoped nodes,
 * or `null` for `in_transit`, `vehicle`, and `legacy_unassigned`.
 */
export function getOwningWarehouseId(node: LocationHierarchyNode): WarehouseId | null {
  switch (node.locationType) {
    case LocationType.Warehouse:
    case LocationType.ReceivingInspection:
    case LocationType.Quarantine:
      return node.warehouse.warehouseId;
    case LocationType.InTransit:
    case LocationType.Vehicle:
    case LocationType.LegacyUnassigned:
      return null;
  }
}
