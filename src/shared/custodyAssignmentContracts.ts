/**
 * Shared Canonical Custody Identity & Assignment Contracts
 * for DISTROVA Phase 2 (P3.7.3-B).
 *
 * DB-agnostic, isomorphic, strictly pure, deterministic, and non-mutating.
 *
 * Reuses existing canonical authorities without duplicating them:
 * - P3.7.2-B (`custodyContracts.ts`):
 *   `ResponsibleCustodian`, `CustodyStage`, `CUSTODY_TRANSITION_MATRIX`,
 *   `VehicleCustodyReference`, `VehicleRefId`, `validateResponsibleCustodian`,
 *   `validateVehicleCustodyReference`
 * - P3.7.2-A (`transferContracts.ts`): `CustodianRefId`
 * - P3.7.2-C2 (`vanLoadPlanningContracts.ts`):
 *   `DriverAssignmentRefId`, `DriverAssignmentStatus`
 * - P3.7.3-A (`locationContracts.ts`):
 *   `LocationId`, `LocationType`, `LocationHierarchyNode`,
 *   `LocationHierarchySnapshot`, `getOwningWarehouseId`,
 *   `validateLocationHierarchy`, `validateLocationNode`
 * - P3.6 (`warehouse.ts`):
 *   `WarehouseId`, `WarehouseAttributionRef`, `validateWarehouseAttributionRef`
 * - Security (`security.ts`): `TenantId`, `ActorId`
 *
 * STRICT SCOPE BOUNDARIES (P3.7.3-B):
 * - Pure custody identity and location/vehicle/driver assignment contracts and
 *   deterministic conflict validation ONLY.
 * - Represents ONLY repository-evidenced custodian categories
 *   (`human_actor`, `assigned_driver`, `authorized_operational_custodian`).
 *   Never models a vehicle as a custodian.
 * - Reuses P3.7.2-B `CustodyStage` and `CUSTODY_TRANSITION_MATRIX` directly
 *   (zero duplicate custody state machine).
 * - Integrates with P3.7.3-A location identities without modifying A contracts.
 * - Structural/context validity NEVER proves persistence, physical handover,
 *   RBAC authorization, stock posting, or sellable stock availability.
 * - Does NOT invent business roles, ownership policies, default custodians, or
 *   assignment permissions.
 */

import {
  CUSTODY_TRANSITION_MATRIX,
  CustodyErrorCode,
  CustodyStage,
  validateResponsibleCustodian,
  validateVehicleCustodyReference,
  type CustodyPhysicalLocation,
  type ResponsibleCustodian,
  type VehicleCustodyReference,
  type VehicleRefId,
} from './custodyContracts.ts';
import {
  getOwningWarehouseId,
  LocationType,
  validateLocationHierarchy,
  validateLocationNode,
  type LocationHierarchyNode,
  type LocationHierarchySnapshot,
  type LocationId,
} from './locationContracts.ts';
import type { ActorId, TenantId } from './security.ts';
import type {
  DriverAssignmentRefId,
  DriverAssignmentStatus,
} from './vanLoadPlanningContracts.ts';
import {
  validateWarehouseAttributionRef,
  type WarehouseAttributionRef,
  type WarehouseId,
} from './warehouse.ts';

// ---------------------------------------------------------------------------
// Branded Identifier
// ---------------------------------------------------------------------------

declare const custodyAssignmentIdBrand: unique symbol;

/** Branded opaque identifier for a tenant-scoped custody assignment record. */
export type CustodyAssignmentId = string & { readonly [custodyAssignmentIdBrand]: true };

export function asCustodyAssignmentId(value: string): CustodyAssignmentId {
  return value as CustodyAssignmentId;
}

// ---------------------------------------------------------------------------
// Repository-Evidenced Custodian Categories & Deferred Policy Register
// ---------------------------------------------------------------------------

/**
 * Custodian categories strictly evidenced by P3.7.2-B `ResponsibleCustodian`.
 * Vehicles are explicitly excluded (physical locations/references only).
 * Zero invented business roles (no manager, supervisor, courier, DSR, etc.).
 */
export const SUPPORTED_CUSTODIAN_CATEGORIES = Object.freeze([
  'human_actor',
  'assigned_driver',
  'authorized_operational_custodian',
] as const);

export type CustodianCategory = (typeof SUPPORTED_CUSTODIAN_CATEGORIES)[number];

/**
 * Explicitly unresolved custody-assignment policies — documented rather than
 * silently defaulted until owner decisions are formally approved.
 */
export const UNRESOLVED_CUSTODY_ASSIGNMENT_POLICY_DECISIONS = Object.freeze([
  'custodian_role_location_authorization_matrix',
  'multiple_simultaneous_custodians_per_location',
  'driver_assignment_validity_rules',
  'driver_vehicle_exclusive_binding_policy',
  'assignment_effective_window_and_timezone_policy',
  'legacy_unassigned_custody_mapping',
  'custody_assignment_approval_and_sod_rules',
] as const);

export type UnresolvedCustodyAssignmentPolicyDecision =
  (typeof UNRESOLVED_CUSTODY_ASSIGNMENT_POLICY_DECISIONS)[number];

// ---------------------------------------------------------------------------
// Non-Claim Flags (Explicitly False in Pure Contract Layer)
// ---------------------------------------------------------------------------

export interface CustodyAssignmentNonClaims {
  readonly isPersisted: false;
  readonly grantsAccess: false;
  readonly establishesPhysicalCustody: false;
  readonly establishesStockAvailability: false;
  readonly authorizesPosting: false;
}

// ---------------------------------------------------------------------------
// Stable Error Codes & Validation Envelopes
// ---------------------------------------------------------------------------

export enum CustodyAssignmentErrorCode {
  ValidationError = 'CUSTODY_ASSIGNMENT_VALIDATION_ERROR',
  UnknownField = 'CUSTODY_ASSIGNMENT_UNKNOWN_FIELD',
  InvalidIdentity = 'CUSTODY_ASSIGNMENT_INVALID_IDENTITY',
  InvalidCustodian = 'CUSTODY_ASSIGNMENT_INVALID_CUSTODIAN',
  VehicleIdentityConfusion = 'CUSTODY_ASSIGNMENT_VEHICLE_IDENTITY_CONFUSION',
  InvalidLocation = 'CUSTODY_ASSIGNMENT_INVALID_LOCATION',
  MissingLocationReference = 'CUSTODY_ASSIGNMENT_MISSING_LOCATION_REFERENCE',
  LegacyIsolationViolation = 'CUSTODY_ASSIGNMENT_LEGACY_ISOLATION_VIOLATION',
  TenantMismatch = 'CUSTODY_ASSIGNMENT_TENANT_MISMATCH',
  WarehouseMismatch = 'CUSTODY_ASSIGNMENT_WAREHOUSE_MISMATCH',
  UnsupportedCombination = 'CUSTODY_ASSIGNMENT_UNSUPPORTED_COMBINATION',
  DriverAssignmentConflict = 'CUSTODY_ASSIGNMENT_DRIVER_VEHICLE_CONFLICT',
  DuplicateAssignmentId = 'CUSTODY_ASSIGNMENT_DUPLICATE_ID',
  DuplicateAssignment = 'CUSTODY_ASSIGNMENT_DUPLICATE_ASSIGNMENT',
  IdentityConflict = 'CUSTODY_ASSIGNMENT_IDENTITY_CONFLICT',
  AssignmentConflict = 'CUSTODY_ASSIGNMENT_CONFLICT',
  MissingAssignmentReference = 'CUSTODY_ASSIGNMENT_MISSING_REFERENCE',
  AssignmentCycle = 'CUSTODY_ASSIGNMENT_CYCLE',
  AuthorityViolation = 'CUSTODY_ASSIGNMENT_AUTHORITY_VIOLATION',
}

export interface CustodyAssignmentValidationFailure {
  readonly valid: false;
  readonly code: CustodyAssignmentErrorCode;
  readonly message: string;
  readonly details?: Readonly<Record<string, string | number | boolean | null>>;
}

export type CustodyAssignmentValidationResult<TValue = true> =
  | { readonly valid: true; readonly value: TValue }
  | CustodyAssignmentValidationFailure;

// ---------------------------------------------------------------------------
// Core Pure Contracts
// ---------------------------------------------------------------------------

/**
 * Canonical wrapper binding a P3.7.2-B `ResponsibleCustodian` to a
 * collision-safe tenant-scoped identity key without inventing roles or claims.
 */
export interface CustodyIdentityRecord {
  readonly tenantId: TenantId;
  readonly custodian: ResponsibleCustodian;
  /** Deterministic collision-safe JSON tuple key: `[tenantId, kind, custodianRefId]`. */
  readonly identityKey: string;
  readonly isPersisted: false;
  readonly grantsAccess: false;
  readonly establishesPhysicalCustody: false;
}

/**
 * Driver-to-vehicle assignment binding referencing repository-evidenced
 * P3.7.2-C2 `DriverAssignmentReference` semantics without duplicating its
 * planning DTO or inventing validity policies.
 */
export interface CustodyDriverAssignmentBinding {
  readonly assignmentRefId: DriverAssignmentRefId;
  readonly tenantId: TenantId;
  readonly driverActorId: ActorId;
  readonly vehicleRefId: VehicleRefId;
  readonly assignmentStatus: DriverAssignmentStatus;
  readonly validFrom: string | null;
  readonly validUntil: string | null;
}

/**
 * Pure custody assignment record binding an evidenced `ResponsibleCustodian`
 * to a P3.7.3-A `LocationId`, optional owning `WarehouseAttributionRef`,
 * optional `VehicleCustodyReference`, optional `CustodyDriverAssignmentBinding`,
 * and optional P3.7.2-B `CustodyStage`.
 *
 * Assignment alone NEVER proves physical handover, access rights, persistence,
 * posting authorization, or stock availability.
 */
export interface CustodyAssignmentRecord extends CustodyAssignmentNonClaims {
  readonly assignmentId: CustodyAssignmentId;
  readonly tenantId: TenantId;
  readonly locationId: LocationId;
  readonly warehouse: WarehouseAttributionRef | null;
  readonly custodian: ResponsibleCustodian;
  readonly vehicleRef: VehicleCustodyReference | null;
  readonly driverAssignment: CustodyDriverAssignmentBinding | null;
  /** Optional P3.7.2-B stage checked against `CUSTODY_TRANSITION_MATRIX`. */
  readonly custodyStage: CustodyStage | null;
  /** Optional predecessor assignment ID forming a linear reassignment chain. */
  readonly priorAssignmentId: CustodyAssignmentId | null;
}

/**
 * Validated, deeply frozen, deterministically ordered custody assignment
 * context resolved against a P3.7.3-A `LocationHierarchySnapshot`.
 */
export interface CustodyAssignmentContextSnapshot extends CustodyAssignmentNonClaims {
  readonly tenantId: TenantId | null;
  readonly assignments: readonly CustodyAssignmentRecord[];
  readonly activeAssignmentIds: readonly CustodyAssignmentId[];
  readonly identityRecords: readonly CustodyIdentityRecord[];
  readonly locationHierarchy: LocationHierarchySnapshot;
  readonly semanticKeys: readonly string[];
}

// ---------------------------------------------------------------------------
// Internal Pure Helpers & Matrix Derivation (Reusing P3.7.2-B Directly)
// ---------------------------------------------------------------------------

const CONTROL_CHAR_PATTERN = /[\u0000-\u001F\u007F]/;
const MAX_ID_LENGTH = 128;
const ISO_DATETIME_PATTERN =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;

const VALID_CUSTODY_STAGES = new Set<string>(Object.values(CustodyStage));
const VALID_DRIVER_ASSIGNMENT_STATUSES = new Set<string>([
  'assigned',
  'pending',
  'expired',
  'revoked',
  'unknown',
]);

const NON_CLAIM_KEYS = [
  'isPersisted',
  'grantsAccess',
  'establishesPhysicalCustody',
  'establishesStockAvailability',
  'authorizesPosting',
] as const;

const ALLOWED_DRIVER_BINDING_KEYS = new Set([
  'assignmentRefId',
  'tenantId',
  'driverActorId',
  'vehicleRefId',
  'assignmentStatus',
  'validFrom',
  'validUntil',
]);

const ALLOWED_ASSIGNMENT_KEYS = new Set([
  'assignmentId',
  'tenantId',
  'locationId',
  'warehouse',
  'custodian',
  'vehicleRef',
  'driverAssignment',
  'custodyStage',
  'priorAssignmentId',
  ...NON_CLAIM_KEYS,
]);

function mapCustodyLocationKindToLocationType(kind: CustodyPhysicalLocation['kind']): LocationType {
  switch (kind) {
    case 'origin_warehouse':
    case 'destination_warehouse':
      return LocationType.Warehouse;
    case 'receiving_inspection':
      return LocationType.ReceivingInspection;
    case 'quarantine':
      return LocationType.Quarantine;
    case 'in_transit':
      return LocationType.InTransit;
    case 'vehicle':
      return LocationType.Vehicle;
  }
}

/**
 * Derived directly from P3.7.2-B `CUSTODY_TRANSITION_MATRIX` — zero duplicate
 * custody state machine or invented location compatibility rules.
 */
const ALLOWED_LOCATION_TYPES_BY_STAGE: Readonly<
  Record<CustodyStage, readonly LocationType[]>
> = (() => {
  const map = new Map<CustodyStage, Set<LocationType>>();
  for (const stage of Object.values(CustodyStage)) {
    map.set(stage, new Set<LocationType>());
  }
  for (const rule of Object.values(CUSTODY_TRANSITION_MATRIX)) {
    const locType = mapCustodyLocationKindToLocationType(rule.requiredLocationKind);
    map.get(rule.resultingStage)?.add(locType);
  }
  const out = {} as Record<CustodyStage, readonly LocationType[]>;
  for (const [stage, set] of map.entries()) {
    out[stage] = Object.freeze([...set].sort((a, b) => a.localeCompare(b)));
  }
  return Object.freeze(out);
})();

/**
 * Pure helper returning P3.7.3-A `LocationType`s permitted for a given
 * P3.7.2-B `CustodyStage`, derived directly from `CUSTODY_TRANSITION_MATRIX`.
 */
export function deriveAllowedLocationTypesForCustodyStage(
  stage: CustodyStage,
): readonly LocationType[] {
  return ALLOWED_LOCATION_TYPES_BY_STAGE[stage] ?? Object.freeze([]);
}

function fail(
  code: CustodyAssignmentErrorCode,
  message: string,
  details?: Readonly<Record<string, string | number | boolean | null>>,
): CustodyAssignmentValidationFailure {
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
): CustodyAssignmentValidationFailure | null {
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) {
      return fail(
        CustodyAssignmentErrorCode.UnknownField,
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
): CustodyAssignmentValidationResult<string> {
  if (typeof value !== 'string') {
    return fail(CustodyAssignmentErrorCode.InvalidIdentity, `${label} must be a non-empty string.`);
  }
  if (value.length === 0 || value.length > MAX_ID_LENGTH) {
    return fail(
      CustodyAssignmentErrorCode.InvalidIdentity,
      `${label} must be between 1 and ${MAX_ID_LENGTH} characters.`,
    );
  }
  if (value.trim() !== value || CONTROL_CHAR_PATTERN.test(value)) {
    return fail(
      CustodyAssignmentErrorCode.InvalidIdentity,
      `${label} must not contain leading/trailing whitespace or control characters.`,
    );
  }
  return { valid: true, value };
}

function validateOptionalTimestamp(
  value: unknown,
  label: string,
): CustodyAssignmentValidationResult<string | null> {
  if (value === null) return { valid: true, value: null };
  if (
    typeof value !== 'string' ||
    !ISO_DATETIME_PATTERN.test(value) ||
    Number.isNaN(Date.parse(value))
  ) {
    return fail(
      CustodyAssignmentErrorCode.ValidationError,
      `${label} must be a valid ISO-8601 timestamp with timezone offset or Z, or null.`,
    );
  }
  return { valid: true, value };
}

function validateNonClaims(
  raw: Record<string, unknown>,
  label: string,
): CustodyAssignmentValidationFailure | null {
  for (const key of NON_CLAIM_KEYS) {
    if (raw[key] !== false) {
      return fail(
        CustodyAssignmentErrorCode.AuthorityViolation,
        `${label}.${key} must be explicitly false in pure custody assignment contracts.`,
        { field: key },
      );
    }
  }
  return null;
}

function freezeNonClaims(): CustodyAssignmentNonClaims {
  return {
    isPersisted: false,
    grantsAccess: false,
    establishesPhysicalCustody: false,
    establishesStockAvailability: false,
    authorizesPosting: false,
  };
}

function mapCustodyValidatorFailure(
  code: CustodyErrorCode,
  message: string,
  details?: Readonly<Record<string, string | number | boolean | null>>,
): CustodyAssignmentValidationFailure {
  if (code === CustodyErrorCode.TenantMismatch) {
    return fail(CustodyAssignmentErrorCode.TenantMismatch, message, details);
  }
  if (code === CustodyErrorCode.VehicleIdentityConfusion) {
    return fail(CustodyAssignmentErrorCode.VehicleIdentityConfusion, message, details);
  }
  return fail(CustodyAssignmentErrorCode.InvalidCustodian, message, details);
}

/** Deterministic collision-safe JSON tuple key for a custodian identity. */
export function buildCustodyIdentityKey(custodian: ResponsibleCustodian): string {
  return JSON.stringify([custodian.tenantId, custodian.kind, custodian.custodianRefId]);
}

function buildCustodianActorKey(custodian: ResponsibleCustodian): string {
  return JSON.stringify([custodian.tenantId, custodian.kind, custodian.actorId]);
}

function buildAssignmentSemanticKey(a: CustodyAssignmentRecord): string {
  return JSON.stringify([
    a.tenantId,
    a.locationId,
    a.custodian.kind,
    a.custodian.custodianRefId,
    a.vehicleRef ? a.vehicleRef.vehicleRefId : null,
    a.custodyStage,
  ]);
}

function validateVehicleCustodianSeparation(
  custodian: ResponsibleCustodian,
  vehicleRef: VehicleCustodyReference,
): CustodyAssignmentValidationFailure | null {
  if (
    (vehicleRef.vehicleRefId as string) === (custodian.custodianRefId as string) ||
    (vehicleRef.vehicleRefId as string) === (custodian.actorId as string)
  ) {
    return fail(
      CustodyAssignmentErrorCode.VehicleIdentityConfusion,
      'Vehicle identity must remain distinct from the responsible custodian identity.',
    );
  }
  return null;
}

function validateLocationAlignment(
  assignment: CustodyAssignmentRecord,
  node: LocationHierarchyNode,
): CustodyAssignmentValidationFailure | null {
  if ((assignment.tenantId as string) !== (node.tenantId as string)) {
    return fail(
      CustodyAssignmentErrorCode.TenantMismatch,
      `Assignment "${assignment.assignmentId}" tenantId does not match location "${node.locationId}" tenantId.`,
    );
  }

  if (node.locationType === LocationType.LegacyUnassigned) {
    return fail(
      CustodyAssignmentErrorCode.LegacyIsolationViolation,
      `Custody cannot be assigned to isolated legacy_unassigned location "${node.locationId}".`,
    );
  }

  const owningWhId: WarehouseId | null = getOwningWarehouseId(node);
  if (owningWhId !== null) {
    if (assignment.warehouse === null) {
      return fail(
        CustodyAssignmentErrorCode.WarehouseMismatch,
        `Assignment "${assignment.assignmentId}" targeting warehouse-scoped location "${node.locationId}" requires matching warehouse attribution.`,
      );
    }
    if (
      (assignment.warehouse.tenantId as string) !== (node.tenantId as string) ||
      (assignment.warehouse.warehouseId as string) !== (owningWhId as string)
    ) {
      return fail(
        CustodyAssignmentErrorCode.WarehouseMismatch,
        `Assignment "${assignment.assignmentId}" warehouse attribution does not match owning warehouse of location "${node.locationId}".`,
      );
    }
  } else if (assignment.warehouse !== null) {
    return fail(
      CustodyAssignmentErrorCode.WarehouseMismatch,
      `Assignment "${assignment.assignmentId}" targeting non-warehouse location "${node.locationId}" (${node.locationType}) must have warehouse: null.`,
    );
  }

  if (node.locationType === LocationType.Vehicle) {
    if (assignment.vehicleRef === null) {
      return fail(
        CustodyAssignmentErrorCode.VehicleIdentityConfusion,
        `Assignment "${assignment.assignmentId}" targeting vehicle location "${node.locationId}" requires a matching separate vehicleRef.`,
      );
    }
    if (
      (assignment.vehicleRef.tenantId as string) !== (node.tenantId as string) ||
      (assignment.vehicleRef.vehicleRefId as string) !== (node.vehicleRefId as string) ||
      assignment.vehicleRef.vehicleCode !== node.vehicleCode
    ) {
      return fail(
        CustodyAssignmentErrorCode.VehicleIdentityConfusion,
        `Assignment "${assignment.assignmentId}" vehicleRef does not match vehicle location "${node.locationId}".`,
      );
    }
  }

  if (assignment.custodyStage !== null) {
    const allowedTypes = deriveAllowedLocationTypesForCustodyStage(assignment.custodyStage);
    if (!allowedTypes.includes(node.locationType)) {
      return fail(
        CustodyAssignmentErrorCode.UnsupportedCombination,
        `CustodyStage "${assignment.custodyStage}" is incompatible with location type "${node.locationType}" per CUSTODY_TRANSITION_MATRIX.`,
        { custodyStage: assignment.custodyStage, locationType: node.locationType },
      );
    }
  }

  return null;
}

// ---------------------------------------------------------------------------
// Public Pure Validators
// ---------------------------------------------------------------------------

/**
 * Validates a P3.7.2-B `ResponsibleCustodian` and returns a frozen
 * `CustodyIdentityRecord` with a collision-safe JSON tuple identity key.
 */
export function validateCustodyIdentityRecord(
  raw: unknown,
  expectedTenantId?: TenantId,
): CustodyAssignmentValidationResult<CustodyIdentityRecord> {
  const custRes = validateResponsibleCustodian(raw, expectedTenantId);
  if (!custRes.valid) {
    return mapCustodyValidatorFailure(custRes.code, custRes.message, custRes.details);
  }
  const custodian = custRes.value;
  return {
    valid: true,
    value: Object.freeze({
      tenantId: custodian.tenantId,
      custodian,
      identityKey: buildCustodyIdentityKey(custodian),
      isPersisted: false,
      grantsAccess: false,
      establishesPhysicalCustody: false,
    }),
  };
}

/**
 * Validates a driver-to-vehicle binding strictly and returns a frozen copy.
 * Fail-closed: only `'assigned'` status is permitted for active custody
 * assignment references until `driver_assignment_validity_rules` is resolved.
 */
export function validateCustodyDriverAssignmentBinding(
  raw: unknown,
  expectedTenantId?: TenantId,
): CustodyAssignmentValidationResult<CustodyDriverAssignmentBinding> {
  if (!isPlainObject(raw)) {
    return fail(
      CustodyAssignmentErrorCode.DriverAssignmentConflict,
      'driverAssignment must be a plain object.',
    );
  }
  const unknownErr = assertAllowedKeys(
    raw,
    ALLOWED_DRIVER_BINDING_KEYS,
    'CustodyDriverAssignmentBinding',
  );
  if (unknownErr) return unknownErr;

  const refRes = validateStrictId(raw.assignmentRefId, 'driverAssignment.assignmentRefId');
  if (!refRes.valid) return refRes;

  const tenantRes = validateStrictId(raw.tenantId, 'driverAssignment.tenantId');
  if (!tenantRes.valid) return tenantRes;
  if (expectedTenantId !== undefined && tenantRes.value !== (expectedTenantId as string)) {
    return fail(
      CustodyAssignmentErrorCode.TenantMismatch,
      'driverAssignment.tenantId does not match expected tenant.',
    );
  }

  const actorRes = validateStrictId(raw.driverActorId, 'driverAssignment.driverActorId');
  if (!actorRes.valid) return actorRes;

  const vehRes = validateStrictId(raw.vehicleRefId, 'driverAssignment.vehicleRefId');
  if (!vehRes.valid) return vehRes;

  if (
    typeof raw.assignmentStatus !== 'string' ||
    !VALID_DRIVER_ASSIGNMENT_STATUSES.has(raw.assignmentStatus)
  ) {
    return fail(
      CustodyAssignmentErrorCode.DriverAssignmentConflict,
      `Unsupported driverAssignment.assignmentStatus "${String(raw.assignmentStatus)}".`,
    );
  }
  if (raw.assignmentStatus !== 'assigned') {
    return fail(
      CustodyAssignmentErrorCode.DriverAssignmentConflict,
      `driverAssignment "${refRes.value}" has status "${raw.assignmentStatus}"; only "assigned" bindings are accepted fail-closed.`,
      { assignmentStatus: raw.assignmentStatus },
    );
  }

  const fromRes = validateOptionalTimestamp(raw.validFrom, 'driverAssignment.validFrom');
  if (!fromRes.valid) return fromRes;

  const untilRes = validateOptionalTimestamp(raw.validUntil, 'driverAssignment.validUntil');
  if (!untilRes.valid) return untilRes;

  if (
    fromRes.value !== null &&
    untilRes.value !== null &&
    Date.parse(fromRes.value) >= Date.parse(untilRes.value)
  ) {
    return fail(
      CustodyAssignmentErrorCode.ValidationError,
      'driverAssignment.validFrom must be strictly earlier than driverAssignment.validUntil.',
    );
  }

  return {
    valid: true,
    value: Object.freeze({
      assignmentRefId: refRes.value as DriverAssignmentRefId,
      tenantId: tenantRes.value as TenantId,
      driverActorId: actorRes.value as ActorId,
      vehicleRefId: vehRes.value as VehicleRefId,
      assignmentStatus: 'assigned',
      validFrom: fromRes.value,
      validUntil: untilRes.value,
    }),
  };
}

/**
 * Validates a single `CustodyAssignmentRecord` structurally and returns a
 * deeply frozen copy. Optionally validates cross-domain alignment against a
 * supplied P3.7.3-A `LocationHierarchyNode`.
 */
export function validateCustodyAssignment(
  raw: unknown,
  options?: {
    readonly expectedTenantId?: TenantId;
    readonly locationNode?: unknown;
  },
): CustodyAssignmentValidationResult<CustodyAssignmentRecord> {
  if (!isPlainObject(raw)) {
    return fail(
      CustodyAssignmentErrorCode.ValidationError,
      'Custody assignment must be a plain object.',
    );
  }
  const unknownErr = assertAllowedKeys(raw, ALLOWED_ASSIGNMENT_KEYS, 'CustodyAssignmentRecord');
  if (unknownErr) return unknownErr;

  const idRes = validateStrictId(raw.assignmentId, 'assignmentId');
  if (!idRes.valid) return idRes;
  const assignmentId = asCustodyAssignmentId(idRes.value);

  const tenantRes = validateStrictId(raw.tenantId, 'tenantId');
  if (!tenantRes.valid) return tenantRes;
  const tenantId = tenantRes.value as TenantId;

  if (
    options?.expectedTenantId !== undefined &&
    (tenantId as string) !== (options.expectedTenantId as string)
  ) {
    return fail(
      CustodyAssignmentErrorCode.TenantMismatch,
      `Assignment "${assignmentId}" tenantId does not match expected tenant.`,
    );
  }

  const nonClaimErr = validateNonClaims(raw, `CustodyAssignment(${assignmentId})`);
  if (nonClaimErr) return nonClaimErr;

  const locIdRes = validateStrictId(raw.locationId, 'locationId');
  if (!locIdRes.valid) {
    return fail(CustodyAssignmentErrorCode.InvalidLocation, locIdRes.message);
  }
  const locationId = locIdRes.value as LocationId;

  let priorAssignmentId: CustodyAssignmentId | null = null;
  if (raw.priorAssignmentId !== null) {
    const priorRes = validateStrictId(raw.priorAssignmentId, 'priorAssignmentId');
    if (!priorRes.valid) return priorRes;
    if (priorRes.value === (assignmentId as string)) {
      return fail(
        CustodyAssignmentErrorCode.AssignmentCycle,
        `Assignment "${assignmentId}" cannot reference itself as priorAssignmentId.`,
      );
    }
    priorAssignmentId = asCustodyAssignmentId(priorRes.value);
  }

  let warehouse: WarehouseAttributionRef | null = null;
  if (raw.warehouse !== null) {
    const whRes = validateWarehouseAttributionRef(raw.warehouse);
    if (!whRes.valid) {
      return fail(CustodyAssignmentErrorCode.WarehouseMismatch, whRes.message);
    }
    if ((whRes.value.tenantId as string) !== (tenantId as string)) {
      return fail(
        CustodyAssignmentErrorCode.TenantMismatch,
        `Assignment "${assignmentId}" warehouse.tenantId mismatches assignment tenantId.`,
      );
    }
    warehouse = Object.freeze({
      tenantId: whRes.value.tenantId,
      warehouseId: whRes.value.warehouseId,
    });
  }

  const custRes = validateResponsibleCustodian(raw.custodian, tenantId);
  if (!custRes.valid) {
    return mapCustodyValidatorFailure(custRes.code, custRes.message, custRes.details);
  }
  const custodian = custRes.value;

  let vehicleRef: VehicleCustodyReference | null = null;
  if (raw.vehicleRef !== null) {
    const vehRes = validateVehicleCustodyReference(raw.vehicleRef, tenantId);
    if (!vehRes.valid) {
      return mapCustodyValidatorFailure(vehRes.code, vehRes.message, vehRes.details);
    }
    const sepErr = validateVehicleCustodianSeparation(custodian, vehRes.value);
    if (sepErr) return sepErr;
    vehicleRef = vehRes.value;
  }

  let driverAssignment: CustodyDriverAssignmentBinding | null = null;
  if (raw.driverAssignment !== null) {
    const bindRes = validateCustodyDriverAssignmentBinding(raw.driverAssignment, tenantId);
    if (!bindRes.valid) return bindRes;
    driverAssignment = bindRes.value;

    if (custodian.kind !== 'assigned_driver') {
      return fail(
        CustodyAssignmentErrorCode.UnsupportedCombination,
        `driverAssignment can only be bound to custodian kind "assigned_driver", received "${custodian.kind}".`,
      );
    }
    if (vehicleRef === null) {
      return fail(
        CustodyAssignmentErrorCode.DriverAssignmentConflict,
        `Assignment "${assignmentId}" with driverAssignment requires a matching vehicleRef.`,
      );
    }
    if ((driverAssignment.driverActorId as string) !== (custodian.actorId as string)) {
      return fail(
        CustodyAssignmentErrorCode.DriverAssignmentConflict,
        `driverAssignment.driverActorId does not match custodian.actorId on assignment "${assignmentId}".`,
      );
    }
    if ((driverAssignment.assignmentRefId as string) !== custodian.driverAssignmentRef) {
      return fail(
        CustodyAssignmentErrorCode.DriverAssignmentConflict,
        `driverAssignment.assignmentRefId does not match custodian.driverAssignmentRef on assignment "${assignmentId}".`,
      );
    }
    if ((driverAssignment.vehicleRefId as string) !== (vehicleRef.vehicleRefId as string)) {
      return fail(
        CustodyAssignmentErrorCode.DriverAssignmentConflict,
        `driverAssignment.vehicleRefId does not match vehicleRef.vehicleRefId on assignment "${assignmentId}".`,
      );
    }
  }

  let custodyStage: CustodyStage | null = null;
  if (raw.custodyStage !== null) {
    if (typeof raw.custodyStage !== 'string' || !VALID_CUSTODY_STAGES.has(raw.custodyStage)) {
      return fail(
        CustodyAssignmentErrorCode.UnsupportedCombination,
        `Unsupported custodyStage "${String(raw.custodyStage)}".`,
      );
    }
    custodyStage = raw.custodyStage as CustodyStage;
  }

  const record: CustodyAssignmentRecord = Object.freeze({
    assignmentId,
    tenantId,
    locationId,
    warehouse,
    custodian,
    vehicleRef,
    driverAssignment,
    custodyStage,
    priorAssignmentId,
    ...freezeNonClaims(),
  });

  if (options?.locationNode !== undefined) {
    const locRes = validateLocationNode(options.locationNode, tenantId);
    if (!locRes.valid) {
      return fail(CustodyAssignmentErrorCode.InvalidLocation, locRes.message, {
        locationErrorCode: locRes.code,
      });
    }
    if ((locRes.value.locationId as string) !== (locationId as string)) {
      return fail(
        CustodyAssignmentErrorCode.MissingLocationReference,
        `Assignment "${assignmentId}" locationId "${locationId}" does not match supplied locationNode "${locRes.value.locationId}".`,
      );
    }
    const alignErr = validateLocationAlignment(record, locRes.value);
    if (alignErr) return alignErr;
  }

  return { valid: true, value: record };
}

/**
 * Deterministically validates a complete custody assignment context against a
 * P3.7.3-A location hierarchy:
 * - Validates the supplied location hierarchy via `validateLocationHierarchy`.
 * - Validates every assignment record individually and checks non-claims.
 * - Rejects duplicate `assignmentId` values.
 * - Rejects contradictory custodian identity records across the context.
 * - Rejects duplicate exact semantic assignments.
 * - Resolves every `locationId` against the validated hierarchy and checks
 *   tenant isolation, warehouse alignment, vehicle match, legacy isolation, and
 *   P3.7.2-B `CUSTODY_TRANSITION_MATRIX` stage compatibility.
 * - Validates `priorAssignmentId` existence, tenant match, linear chaining (no
 *   branching forks), and iterative 3-color cycle freedom.
 * - Detects active (leaf-assignment) vehicle/driver conflicts across the context.
 *
 * Returns a deeply frozen, deterministically sorted snapshot. Never mutates input.
 */
export function validateCustodyAssignmentContext(
  rawAssignments: unknown,
  rawLocationNodes: unknown,
  expectedTenantId?: TenantId,
): CustodyAssignmentValidationResult<CustodyAssignmentContextSnapshot> {
  if (!Array.isArray(rawAssignments)) {
    return fail(
      CustodyAssignmentErrorCode.ValidationError,
      'Custody assignments input must be an array.',
    );
  }

  const hierarchyRes = validateLocationHierarchy(rawLocationNodes, expectedTenantId);
  if (!hierarchyRes.valid) {
    return fail(
      CustodyAssignmentErrorCode.InvalidLocation,
      `Location hierarchy invalid: ${hierarchyRes.message}`,
      { locationErrorCode: hierarchyRes.code },
    );
  }
  const hierarchy = hierarchyRes.value;
  const locationById = new Map<string, LocationHierarchyNode>();
  for (const node of hierarchy.nodes) {
    locationById.set(node.locationId as string, node);
  }

  const assignmentById = new Map<string, CustodyAssignmentRecord>();
  const semanticOwner = new Map<string, string>();
  const identityByRef = new Map<string, CustodyIdentityRecord>();
  const custodianRefByActor = new Map<string, string>();
  const validated: CustodyAssignmentRecord[] = [];

  for (let i = 0; i < rawAssignments.length; i += 1) {
    const res = validateCustodyAssignment(rawAssignments[i], { expectedTenantId });
    if (!res.valid) {
      return fail(res.code, `assignments[${i}]: ${res.message}`, res.details);
    }
    const a = res.value;
    const idKey = a.assignmentId as string;

    if (assignmentById.has(idKey)) {
      return fail(
        CustodyAssignmentErrorCode.DuplicateAssignmentId,
        `Duplicate assignmentId "${idKey}" in validation context.`,
        { assignmentId: idKey },
      );
    }
    assignmentById.set(idKey, a);

    // Resolve and validate location integration against P3.7.3-A hierarchy.
    const locNode = locationById.get(a.locationId as string);
    if (!locNode) {
      return fail(
        CustodyAssignmentErrorCode.MissingLocationReference,
        `Assignment "${idKey}" references missing locationId "${a.locationId}".`,
        { assignmentId: idKey, locationId: a.locationId },
      );
    }
    const alignErr = validateLocationAlignment(a, locNode);
    if (alignErr) return alignErr;

    // Detect contradictory custodian identity details across assignments.
    const identityKey = buildCustodyIdentityKey(a.custodian);
    const existingIdentity = identityByRef.get(identityKey);
    if (existingIdentity) {
      if (
        (existingIdentity.custodian.actorId as string) !== (a.custodian.actorId as string) ||
        existingIdentity.custodian.displayName !== a.custodian.displayName
      ) {
        return fail(
          CustodyAssignmentErrorCode.IdentityConflict,
          `Conflicting identity details for custodian "${a.custodian.custodianRefId}" within tenant "${a.tenantId}".`,
          { custodianRefId: a.custodian.custodianRefId },
        );
      }
      if (
        existingIdentity.custodian.kind === 'assigned_driver' &&
        a.custodian.kind === 'assigned_driver' &&
        existingIdentity.custodian.driverAssignmentRef !== a.custodian.driverAssignmentRef
      ) {
        return fail(
          CustodyAssignmentErrorCode.DriverAssignmentConflict,
          `Conflicting driverAssignmentRef for assigned_driver "${a.custodian.custodianRefId}".`,
        );
      }
      if (
        existingIdentity.custodian.kind === 'authorized_operational_custodian' &&
        a.custodian.kind === 'authorized_operational_custodian' &&
        existingIdentity.custodian.authorityRef !== a.custodian.authorityRef
      ) {
        return fail(
          CustodyAssignmentErrorCode.IdentityConflict,
          `Conflicting authorityRef for authorized_operational_custodian "${a.custodian.custodianRefId}".`,
        );
      }
    } else {
      identityByRef.set(
        identityKey,
        Object.freeze({
          tenantId: a.tenantId,
          custodian: a.custodian,
          identityKey,
          isPersisted: false,
          grantsAccess: false,
          establishesPhysicalCustody: false,
        }),
      );
    }

    const actorKey = buildCustodianActorKey(a.custodian);
    const existingRefForActor = custodianRefByActor.get(actorKey);
    if (
      existingRefForActor !== undefined &&
      existingRefForActor !== (a.custodian.custodianRefId as string)
    ) {
      return fail(
        CustodyAssignmentErrorCode.IdentityConflict,
        `Actor "${a.custodian.actorId}" is mapped to conflicting custodianRefIds ("${existingRefForActor}" vs "${a.custodian.custodianRefId}") for kind "${a.custodian.kind}".`,
      );
    }
    custodianRefByActor.set(actorKey, a.custodian.custodianRefId as string);

    // Reject duplicate exact semantic assignment tuples.
    const semKey = buildAssignmentSemanticKey(a);
    const existingSemOwner = semanticOwner.get(semKey);
    if (existingSemOwner !== undefined) {
      return fail(
        CustodyAssignmentErrorCode.DuplicateAssignment,
        `Duplicate custody assignment between "${existingSemOwner}" and "${idKey}".`,
        { existingAssignmentId: existingSemOwner, assignmentId: idKey },
      );
    }
    semanticOwner.set(semKey, idKey);
    validated.push(a);
  }

  // Validate priorAssignmentId references, tenant match, and linear chain (no forks).
  const supersededIds = new Set<string>();
  const successorByPriorId = new Map<string, string>();
  for (const a of validated) {
    if (a.priorAssignmentId === null) continue;
    const priorKey = a.priorAssignmentId as string;
    const prior = assignmentById.get(priorKey);
    if (!prior) {
      return fail(
        CustodyAssignmentErrorCode.MissingAssignmentReference,
        `Assignment "${a.assignmentId}" references missing priorAssignmentId "${priorKey}".`,
        { assignmentId: a.assignmentId, priorAssignmentId: priorKey },
      );
    }
    if ((prior.tenantId as string) !== (a.tenantId as string)) {
      return fail(
        CustodyAssignmentErrorCode.TenantMismatch,
        `Assignment "${a.assignmentId}" priorAssignmentId "${priorKey}" belongs to a different tenant.`,
      );
    }
    const existingSuccessor = successorByPriorId.get(priorKey);
    if (existingSuccessor !== undefined) {
      return fail(
        CustodyAssignmentErrorCode.AssignmentConflict,
        `Branching reassignment fork: both "${existingSuccessor}" and "${a.assignmentId}" reference priorAssignmentId "${priorKey}".`,
        { priorAssignmentId: priorKey },
      );
    }
    successorByPriorId.set(priorKey, a.assignmentId as string);
    supersededIds.add(priorKey);
  }

  // Iterative 3-color cycle detection over priorAssignmentId links.
  const visitState = new Map<string, 'visiting' | 'visited'>();
  for (const a of validated) {
    const startId = a.assignmentId as string;
    if (visitState.get(startId) === 'visited') continue;
    const trail: string[] = [];
    let curId: string | null = startId;
    while (curId !== null) {
      const st = visitState.get(curId);
      if (st === 'visited') break;
      if (st === 'visiting') {
        return fail(
          CustodyAssignmentErrorCode.AssignmentCycle,
          `Cycle detected in priorAssignmentId chain involving "${curId}".`,
          { assignmentId: curId },
        );
      }
      visitState.set(curId, 'visiting');
      trail.push(curId);
      const cur = assignmentById.get(curId);
      curId = cur && cur.priorAssignmentId !== null ? (cur.priorAssignmentId as string) : null;
    }
    for (const id of trail) visitState.set(id, 'visited');
  }

  // Detect active (leaf-assignment) vehicle and driver-assignment conflicts.
  const activeAssignments = validated.filter((a) => !supersededIds.has(a.assignmentId as string));
  const activeVehicleCustodian = new Map<string, { assignmentId: string; custodianKey: string }>();
  const activeDriverRefBinding = new Map<
    string,
    { assignmentId: string; driverActorId: string; vehicleRefId: string }
  >();

  for (const a of activeAssignments) {
    if (a.vehicleRef !== null) {
      const vehLocKey = JSON.stringify([a.tenantId, a.locationId, a.vehicleRef.vehicleRefId]);
      const custKey = buildCustodyIdentityKey(a.custodian);
      const prev = activeVehicleCustodian.get(vehLocKey);
      if (prev && prev.custodianKey !== custKey) {
        return fail(
          CustodyAssignmentErrorCode.AssignmentConflict,
          `Conflicting active custodians assigned to vehicle "${a.vehicleRef.vehicleRefId}" at location "${a.locationId}" ("${prev.assignmentId}" vs "${a.assignmentId}").`,
        );
      }
      activeVehicleCustodian.set(vehLocKey, {
        assignmentId: a.assignmentId as string,
        custodianKey: custKey,
      });
    }

    if (a.driverAssignment !== null) {
      const refKey = JSON.stringify([a.tenantId, a.driverAssignment.assignmentRefId]);
      const prevRef = activeDriverRefBinding.get(refKey);
      if (
        prevRef &&
        (prevRef.driverActorId !== (a.driverAssignment.driverActorId as string) ||
          prevRef.vehicleRefId !== (a.driverAssignment.vehicleRefId as string))
      ) {
        return fail(
          CustodyAssignmentErrorCode.DriverAssignmentConflict,
          `Conflicting driver/vehicle bindings share driverAssignmentRefId "${a.driverAssignment.assignmentRefId}" ("${prevRef.assignmentId}" vs "${a.assignmentId}").`,
        );
      }
      activeDriverRefBinding.set(refKey, {
        assignmentId: a.assignmentId as string,
        driverActorId: a.driverAssignment.driverActorId as string,
        vehicleRefId: a.driverAssignment.vehicleRefId as string,
      });
    }
  }

  // Deterministic ordering independent of input order.
  const sortedAssignments = [...validated].sort((x, y) =>
    (x.assignmentId as string).localeCompare(y.assignmentId as string),
  );
  const sortedActiveIds = activeAssignments
    .map((a) => a.assignmentId)
    .sort((x, y) => (x as string).localeCompare(y as string));
  const sortedIdentities = [...identityByRef.values()].sort((x, y) =>
    x.identityKey.localeCompare(y.identityKey),
  );
  const sortedSemanticKeys = [...semanticOwner.keys()].sort((x, y) => x.localeCompare(y));

  const tenantSet = new Set(sortedAssignments.map((a) => a.tenantId as string));
  const resolvedTenant: TenantId | null =
    expectedTenantId ?? (tenantSet.size === 1 ? sortedAssignments[0].tenantId : hierarchy.tenantId);

  return {
    valid: true,
    value: Object.freeze({
      tenantId: resolvedTenant,
      assignments: Object.freeze(sortedAssignments),
      activeAssignmentIds: Object.freeze(sortedActiveIds),
      identityRecords: Object.freeze(sortedIdentities),
      locationHierarchy: hierarchy,
      semanticKeys: Object.freeze(sortedSemanticKeys),
      ...freezeNonClaims(),
    }),
  };
}
