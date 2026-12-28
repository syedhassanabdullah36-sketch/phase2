/**
 * P7.03 — Pure Deterministic Validators for Warehouse Location Contracts.
 *
 * Security & Purity Guarantees:
 * - Zero `Date.now`, `new Date`, `Math.random`, `parseFloat`, `.toFixed`,
 *   `.localeCompare`, `process.env`, `localStorage`, or I/O.
 * - Recursive hostile-input inspection (`Reflect.ownKeys`, prototype-pollution
 *   keys, getter/setter accessors, active-path cycle detection allowing DAG refs).
 * - Exact `BigInt` validation for scaled capacity quantities and weights.
 * - Strict unknown-field rejection on all contract objects and DTOs.
 * - Deep-freezes validated output values and findings.
 *
 * A `{ valid: true }` result proves structural validity ONLY — NEVER database
 * existence, stock presence, authorization, or live posting permission.
 */

import { AiAuthorityLevel, DomainId } from './constants.ts';
import type { TenantId } from './security.ts';
import type { WarehouseId } from './warehouse.ts';
import {
  ALLOWED_LOCATION_STATUS_TRANSITIONS,
  MAX_CAPACITY_CARTONS,
  MAX_CAPACITY_UNITS_SCALED,
  MAX_CAPACITY_WEIGHT_GRAMS,
  MAX_LOCATION_CODE_LENGTH,
  MAX_LOCATION_COLLECTION_SIZE,
  MAX_LOCATION_GROUP_LABEL_LENGTH,
  MAX_LOCATION_NAME_LENGTH,
  MAX_LOCATION_NESTING_DEPTH,
  MAX_LOCATION_REASON_LENGTH,
  WAREHOUSE_LOCATION_CONTRACT_VERSION,
  WarehouseLocationErrorCode,
  WarehouseLocationStatus,
  WarehouseLocationStorageClass,
  WarehouseLocationType,
  classifyLocationCapacitySemantics,
  type CreateWarehouseLocationRequestDto,
  type PlacementEligibilityRequest,
  type PlacementEligibilityResult,
  type WarehouseLocationCapacity,
  type WarehouseLocationId,
  type WarehouseLocationIdentity,
  type WarehouseLocationLifecycleState,
  type WarehouseLocationRecord,
  type WarehouseLocationValidationFinding,
  type WarehouseLocationValidationResult,
} from './warehouseLocationContracts.ts';

const CONTROL_CHAR_PATTERN = /[\u0000-\u001f\u007f]/;
const STRICT_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const NORMALIZED_CODE_PATTERN = /^[A-Z0-9][A-Z0-9._-]{0,31}$/;
const UNSIGNED_INT_PATTERN = /^\d+$/;
const STRICT_ISO_UTC_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/;
const FORBIDDEN_KEYS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype']);
const MAX_SCAN_DEPTH = 12;
const MAX_SCAN_NODES = 15_000;

const VALID_LOCATION_TYPES: ReadonlySet<string> = new Set(Object.values(WarehouseLocationType));
const VALID_LOCATION_STATUSES: ReadonlySet<string> = new Set(Object.values(WarehouseLocationStatus));
const VALID_STORAGE_CLASSES: ReadonlySet<string> = new Set(
  Object.values(WarehouseLocationStorageClass),
);

const IDENTITY_KEYS: ReadonlySet<string> = new Set([
  'locationId',
  'tenantId',
  'warehouseId',
  'code',
  'name',
  'type',
  'storageClass',
  'parentLocationId',
  'groupLabel',
]);

const LIFECYCLE_KEYS: ReadonlySet<string> = new Set([
  'status',
  'statusReason',
  'version',
  'updatedAtIso',
  'updatedBy',
]);

const CAPACITY_KEYS: ReadonlySet<string> = new Set([
  'maxUnitsScaled',
  'maxWeightGrams',
  'maxCartons',
]);

const RECORD_KEYS: ReadonlySet<string> = new Set([
  'contractVersion',
  'domainId',
  'aiAuthorityLevel',
  'ownsStockQuantities',
  'isInventoryLedger',
  'impliesStockExistsAtLocation',
  'isPersisted',
  'enablesWarehousePosting',
  'identity',
  'lifecycle',
  'capacity',
  'createdAtIso',
  'createdBy',
]);

const CREATE_DTO_KEYS: ReadonlySet<string> = new Set([
  'warehouseId',
  'code',
  'name',
  'type',
  'storageClass',
  'parentLocationId',
  'groupLabel',
  'capacity',
]);

function deepFreeze<T>(value: T, seen = new WeakSet<object>()): T {
  if (value === null || typeof value !== 'object') return value;
  if (seen.has(value as object)) return value;
  seen.add(value as object);
  for (const key of Reflect.ownKeys(value as object)) {
    const desc = Object.getOwnPropertyDescriptor(value as object, key);
    if (desc && 'value' in desc) {
      deepFreeze(desc.value, seen);
    }
  }
  return Object.freeze(value);
}

function finding(
  code: WarehouseLocationErrorCode,
  path: string,
  message: string,
): WarehouseLocationValidationFinding {
  return Object.freeze({ code, path, message });
}

function fail<T>(
  findings: readonly WarehouseLocationValidationFinding[],
): WarehouseLocationValidationResult<T> {
  return deepFreeze({ valid: false, value: null, findings });
}

function ok<T>(
  value: T,
  findings: readonly WarehouseLocationValidationFinding[] = [],
): WarehouseLocationValidationResult<T> {
  return deepFreeze({ valid: true, value, findings });
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function scanHostileInput(
  root: unknown,
  rootPath: string,
  out: WarehouseLocationValidationFinding[],
): void {
  const active = new WeakSet<object>();
  let visited = 0;

  const walk = (value: unknown, curPath: string, depth: number): void => {
    if (value === null || typeof value !== 'object') return;
    visited += 1;
    if (visited > MAX_SCAN_NODES || depth > MAX_SCAN_DEPTH) {
      out.push(
        finding(
          WarehouseLocationErrorCode.HostileInput,
          curPath,
          'Input exceeds structural depth or node bound.',
        ),
      );
      return;
    }
    if (active.has(value as object)) {
      out.push(
        finding(WarehouseLocationErrorCode.HostileInput, curPath, 'Circular reference rejected.'),
      );
      return;
    }
    active.add(value as object);
    try {
      const proto = Object.getPrototypeOf(value);
      const isArr = Array.isArray(value);
      if (!isArr && proto !== Object.prototype && proto !== null) {
        out.push(
          finding(
            WarehouseLocationErrorCode.HostileInput,
            curPath,
            'Non-plain object prototype rejected.',
          ),
        );
        return;
      }
      for (const key of Reflect.ownKeys(value as object)) {
        if (typeof key === 'symbol') {
          out.push(
            finding(
              WarehouseLocationErrorCode.HostileInput,
              curPath,
              'Symbol keys are not allowed.',
            ),
          );
          continue;
        }
        if (FORBIDDEN_KEYS.has(key)) {
          out.push(
            finding(
              WarehouseLocationErrorCode.HostileInput,
              `${curPath}.${key}`,
              `Forbidden key "${key}" rejected.`,
            ),
          );
          continue;
        }
        const desc = Object.getOwnPropertyDescriptor(value as object, key);
        if (!desc || desc.get || desc.set) {
          out.push(
            finding(
              WarehouseLocationErrorCode.HostileInput,
              `${curPath}.${key}`,
              'Accessor properties (getter/setter) are not allowed.',
            ),
          );
          continue;
        }
        if (!isArr || (key !== 'length' && UNSIGNED_INT_PATTERN.test(key))) {
          walk(desc.value, `${curPath}.${key}`, depth + 1);
        }
      }
    } finally {
      active.delete(value as object);
    }
  };

  walk(root, rootPath, 0);
}

function rejectUnknownKeys(
  obj: Record<string, unknown>,
  allowed: ReadonlySet<string>,
  basePath: string,
  out: WarehouseLocationValidationFinding[],
): void {
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) {
      out.push(
        finding(
          WarehouseLocationErrorCode.UnknownField,
          `${basePath}.${key}`,
          `Unknown field "${key}" is not allowed.`,
        ),
      );
    }
  }
}

function isValidStrictId(raw: unknown): raw is string {
  return (
    typeof raw === 'string' &&
    !CONTROL_CHAR_PATTERN.test(raw) &&
    STRICT_ID_PATTERN.test(raw)
  );
}

function isValidIsoUtc(raw: unknown): raw is string {
  if (typeof raw !== 'string' || !STRICT_ISO_UTC_PATTERN.test(raw)) return false;
  const year = Number(raw.slice(0, 4));
  const month = Number(raw.slice(5, 7));
  const day = Number(raw.slice(8, 10));
  const hour = Number(raw.slice(11, 13));
  const minute = Number(raw.slice(14, 16));
  const second = Number(raw.slice(17, 19));
  if (month < 1 || month > 12 || hour > 23 || minute > 59 || second > 59) return false;
  const isLeap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
  const maxDays = [31, isLeap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1];
  return day >= 1 && day <= maxDays;
}

function isValidBoundedText(raw: unknown, maxLen: number): raw is string {
  return (
    typeof raw === 'string' &&
    raw.length > 0 &&
    raw.length <= maxLen &&
    raw === raw.trim() &&
    !CONTROL_CHAR_PATTERN.test(raw)
  );
}

/**
 * Deterministic normalization for warehouse location codes.
 * Trims surrounding whitespace, converts ASCII letters to uppercase, and
 * validates strict `[A-Z0-9][A-Z0-9._-]{0,31}` format with no edge dashes.
 */
export function normalizeLocationCodeStrict(
  raw: unknown,
  path = 'code',
): WarehouseLocationValidationResult<string> {
  if (typeof raw !== 'string' || CONTROL_CHAR_PATTERN.test(raw)) {
    return fail([
      finding(
        WarehouseLocationErrorCode.InvalidCode,
        path,
        'Location code must be a printable ASCII string without control characters.',
      ),
    ]);
  }
  const normalized = raw.trim().toUpperCase();
  if (
    normalized.length === 0 ||
    normalized.length > MAX_LOCATION_CODE_LENGTH ||
    !NORMALIZED_CODE_PATTERN.test(normalized) ||
    normalized.endsWith('-') ||
    normalized.endsWith('.') ||
    normalized.endsWith('_')
  ) {
    return fail([
      finding(
        WarehouseLocationErrorCode.InvalidCode,
        path,
        `Location code must normalize to 1-${MAX_LOCATION_CODE_LENGTH} chars matching [A-Z0-9][A-Z0-9._-]* without trailing punctuation.`,
      ),
    ]);
  }
  return ok(normalized);
}

export function validateWarehouseLocationCapacity(
  raw: unknown,
  path = 'capacity',
): WarehouseLocationValidationResult<WarehouseLocationCapacity> {
  const out: WarehouseLocationValidationFinding[] = [];
  scanHostileInput(raw, path, out);
  if (out.length > 0) return fail(out);

  if (!isPlainObject(raw)) {
    return fail([
      finding(
        WarehouseLocationErrorCode.InvalidCapacity,
        path,
        'Capacity must be a plain object with nullable deterministic bounds.',
      ),
    ]);
  }
  rejectUnknownKeys(raw, CAPACITY_KEYS, path, out);

  const parseBigIntCap = (
    val: unknown,
    field: string,
    max: bigint,
  ): string | null => {
    if (val === null) return null;
    if (typeof val !== 'string' || !UNSIGNED_INT_PATTERN.test(val) || val.length > 18) {
      out.push(
        finding(
          WarehouseLocationErrorCode.InvalidCapacity,
          `${path}.${field}`,
          `${field} must be null or a non-negative integer decimal string.`,
        ),
      );
      return null;
    }
    const parsed = BigInt(val);
    if (parsed <= 0n || parsed > max) {
      out.push(
        finding(
          WarehouseLocationErrorCode.InvalidCapacity,
          `${path}.${field}`,
          `${field} must be between 1 and ${max.toString()} (use null for unknown).`,
        ),
      );
      return null;
    }
    return parsed.toString();
  };

  const maxUnitsScaled = parseBigIntCap(
    raw.maxUnitsScaled,
    'maxUnitsScaled',
    MAX_CAPACITY_UNITS_SCALED,
  );
  const maxWeightGrams = parseBigIntCap(
    raw.maxWeightGrams,
    'maxWeightGrams',
    MAX_CAPACITY_WEIGHT_GRAMS,
  );

  let maxCartons: number | null = null;
  if (raw.maxCartons === null) {
    maxCartons = null;
  } else if (
    typeof raw.maxCartons === 'number' &&
    Number.isSafeInteger(raw.maxCartons) &&
    raw.maxCartons >= 1 &&
    raw.maxCartons <= MAX_CAPACITY_CARTONS
  ) {
    maxCartons = raw.maxCartons;
  } else {
    out.push(
      finding(
        WarehouseLocationErrorCode.InvalidCapacity,
        `${path}.maxCartons`,
        `maxCartons must be null or an integer between 1 and ${MAX_CAPACITY_CARTONS}.`,
      ),
    );
  }

  if (out.length > 0) return fail(out);
  return ok({ maxUnitsScaled, maxWeightGrams, maxCartons });
}

export interface ValidateLocationOptions {
  readonly expectedTenantId?: TenantId;
  readonly expectedWarehouseId?: WarehouseId;
}

export function validateCreateWarehouseLocationDto(
  raw: unknown,
  options: ValidateLocationOptions = {},
): WarehouseLocationValidationResult<CreateWarehouseLocationRequestDto> {
  const out: WarehouseLocationValidationFinding[] = [];
  scanHostileInput(raw, 'dto', out);
  if (out.length > 0) return fail(out);

  if (!isPlainObject(raw)) {
    return fail([
      finding(WarehouseLocationErrorCode.MalformedInput, 'dto', 'DTO must be a plain object.'),
    ]);
  }
  rejectUnknownKeys(raw, CREATE_DTO_KEYS, 'dto', out);

  if (!isValidStrictId(raw.warehouseId)) {
    out.push(finding(WarehouseLocationErrorCode.InvalidId, 'dto.warehouseId', 'Invalid warehouseId.'));
  } else if (options.expectedWarehouseId && raw.warehouseId !== options.expectedWarehouseId) {
    out.push(
      finding(
        WarehouseLocationErrorCode.WarehouseMismatch,
        'dto.warehouseId',
        'DTO warehouseId does not match expected warehouse scope.',
      ),
    );
  }

  const codeRes = normalizeLocationCodeStrict(raw.code, 'dto.code');
  if (!codeRes.valid) out.push(...codeRes.findings);

  if (!isValidBoundedText(raw.name, MAX_LOCATION_NAME_LENGTH)) {
    out.push(
      finding(
        WarehouseLocationErrorCode.MalformedInput,
        'dto.name',
        `name must be trimmed printable text (1-${MAX_LOCATION_NAME_LENGTH} chars).`,
      ),
    );
  }

  if (typeof raw.type !== 'string' || !VALID_LOCATION_TYPES.has(raw.type)) {
    out.push(finding(WarehouseLocationErrorCode.InvalidType, 'dto.type', 'Unsupported location type.'));
  }

  const storageClass =
    raw.storageClass === undefined
      ? WarehouseLocationStorageClass.Unspecified
      : raw.storageClass;
  if (typeof storageClass !== 'string' || !VALID_STORAGE_CLASSES.has(storageClass)) {
    out.push(
      finding(
        WarehouseLocationErrorCode.InvalidStorageClass,
        'dto.storageClass',
        'Unsupported storageClass.',
      ),
    );
  }

  let parentLocationId: WarehouseLocationId | null = null;
  if (raw.parentLocationId !== undefined && raw.parentLocationId !== null) {
    if (!isValidStrictId(raw.parentLocationId)) {
      out.push(
        finding(
          WarehouseLocationErrorCode.InvalidId,
          'dto.parentLocationId',
          'Invalid parentLocationId.',
        ),
      );
    } else {
      parentLocationId = raw.parentLocationId as WarehouseLocationId;
    }
  }

  let groupLabel: string | null = null;
  if (raw.groupLabel !== undefined && raw.groupLabel !== null) {
    if (!isValidBoundedText(raw.groupLabel, MAX_LOCATION_GROUP_LABEL_LENGTH)) {
      out.push(
        finding(
          WarehouseLocationErrorCode.MalformedInput,
          'dto.groupLabel',
          `groupLabel must be null or trimmed printable text (1-${MAX_LOCATION_GROUP_LABEL_LENGTH} chars).`,
        ),
      );
    } else {
      groupLabel = raw.groupLabel;
    }
  }

  let capacity: WarehouseLocationCapacity | null = null;
  if (raw.capacity !== undefined && raw.capacity !== null) {
    const capRes = validateWarehouseLocationCapacity(raw.capacity, 'dto.capacity');
    if (!capRes.valid) out.push(...capRes.findings);
    else capacity = capRes.value;
  }

  if (out.length > 0 || !codeRes.valid) return fail(out);

  return ok({
    warehouseId: raw.warehouseId as WarehouseId,
    code: codeRes.value,
    name: raw.name as string,
    type: raw.type as WarehouseLocationType,
    storageClass: storageClass as WarehouseLocationStorageClass,
    parentLocationId,
    groupLabel,
    capacity,
  });
}

export function validateWarehouseLocationRecord(
  raw: unknown,
  options: ValidateLocationOptions = {},
): WarehouseLocationValidationResult<WarehouseLocationRecord> {
  const out: WarehouseLocationValidationFinding[] = [];
  scanHostileInput(raw, 'location', out);
  if (out.length > 0) return fail(out);

  if (!isPlainObject(raw)) {
    return fail([
      finding(
        WarehouseLocationErrorCode.MalformedInput,
        'location',
        'Location record must be a plain object.',
      ),
    ]);
  }
  rejectUnknownKeys(raw, RECORD_KEYS, 'location', out);

  if (raw.contractVersion !== WAREHOUSE_LOCATION_CONTRACT_VERSION) {
    out.push(
      finding(
        WarehouseLocationErrorCode.MalformedInput,
        'location.contractVersion',
        `Expected contractVersion "${WAREHOUSE_LOCATION_CONTRACT_VERSION}".`,
      ),
    );
  }
  if (raw.domainId !== DomainId.CoreDistribution) {
    out.push(
      finding(
        WarehouseLocationErrorCode.NonClaimViolated,
        'location.domainId',
        'domainId must be core-distribution.',
      ),
    );
  }
  if (raw.aiAuthorityLevel !== AiAuthorityLevel.None) {
    out.push(
      finding(
        WarehouseLocationErrorCode.AiAuthorityForbidden,
        'location.aiAuthorityLevel',
        'aiAuthorityLevel must be NO_AI (none).',
      ),
    );
  }
  for (const flag of [
    'ownsStockQuantities',
    'isInventoryLedger',
    'impliesStockExistsAtLocation',
    'isPersisted',
    'enablesWarehousePosting',
  ] as const) {
    if (raw[flag] !== false) {
      out.push(
        finding(
          WarehouseLocationErrorCode.NonClaimViolated,
          `location.${flag}`,
          `${flag} must strictly be false.`,
        ),
      );
    }
  }

  if (!isValidIsoUtc(raw.createdAtIso)) {
    out.push(
      finding(
        WarehouseLocationErrorCode.InvalidTimestamp,
        'location.createdAtIso',
        'createdAtIso must be a valid strict ISO-8601 UTC timestamp.',
      ),
    );
  }
  if (!isValidStrictId(raw.createdBy)) {
    out.push(finding(WarehouseLocationErrorCode.InvalidId, 'location.createdBy', 'Invalid createdBy.'));
  }

  // Identity
  const identityRaw = raw.identity;
  let identity: WarehouseLocationIdentity | null = null;
  if (!isPlainObject(identityRaw)) {
    out.push(
      finding(WarehouseLocationErrorCode.MalformedInput, 'location.identity', 'identity must be a plain object.'),
    );
  } else {
    rejectUnknownKeys(identityRaw, IDENTITY_KEYS, 'location.identity', out);
    if (!isValidStrictId(identityRaw.locationId)) {
      out.push(finding(WarehouseLocationErrorCode.InvalidId, 'location.identity.locationId', 'Invalid locationId.'));
    }
    if (!isValidStrictId(identityRaw.tenantId)) {
      out.push(finding(WarehouseLocationErrorCode.InvalidId, 'location.identity.tenantId', 'Invalid tenantId.'));
    } else if (options.expectedTenantId && identityRaw.tenantId !== options.expectedTenantId) {
      out.push(
        finding(
          WarehouseLocationErrorCode.TenantMismatch,
          'location.identity.tenantId',
          'Location tenantId does not match expected tenant scope.',
        ),
      );
    }
    if (!isValidStrictId(identityRaw.warehouseId)) {
      out.push(finding(WarehouseLocationErrorCode.InvalidId, 'location.identity.warehouseId', 'Invalid warehouseId.'));
    } else if (
      options.expectedWarehouseId &&
      identityRaw.warehouseId !== options.expectedWarehouseId
    ) {
      out.push(
        finding(
          WarehouseLocationErrorCode.WarehouseMismatch,
          'location.identity.warehouseId',
          'Location warehouseId does not match expected warehouse scope.',
        ),
      );
    }

    const codeRes = normalizeLocationCodeStrict(identityRaw.code, 'location.identity.code');
    if (!codeRes.valid) out.push(...codeRes.findings);
    else if (codeRes.value !== identityRaw.code) {
      out.push(
        finding(
          WarehouseLocationErrorCode.InvalidCode,
          'location.identity.code',
          `Stored location code must already be normalized ("${codeRes.value}").`,
        ),
      );
    }

    if (!isValidBoundedText(identityRaw.name, MAX_LOCATION_NAME_LENGTH)) {
      out.push(finding(WarehouseLocationErrorCode.MalformedInput, 'location.identity.name', 'Invalid name.'));
    }
    if (typeof identityRaw.type !== 'string' || !VALID_LOCATION_TYPES.has(identityRaw.type)) {
      out.push(finding(WarehouseLocationErrorCode.InvalidType, 'location.identity.type', 'Invalid location type.'));
    }
    if (
      typeof identityRaw.storageClass !== 'string' ||
      !VALID_STORAGE_CLASSES.has(identityRaw.storageClass)
    ) {
      out.push(
        finding(
          WarehouseLocationErrorCode.InvalidStorageClass,
          'location.identity.storageClass',
          'Invalid storageClass.',
        ),
      );
    }
    if (identityRaw.parentLocationId !== null) {
      if (!isValidStrictId(identityRaw.parentLocationId)) {
        out.push(
          finding(
            WarehouseLocationErrorCode.InvalidId,
            'location.identity.parentLocationId',
            'Invalid parentLocationId.',
          ),
        );
      } else if (identityRaw.parentLocationId === identityRaw.locationId) {
        out.push(
          finding(
            WarehouseLocationErrorCode.ParentCycle,
            'location.identity.parentLocationId',
            'Location cannot be its own parent.',
          ),
        );
      }
    }
    if (
      identityRaw.groupLabel !== null &&
      !isValidBoundedText(identityRaw.groupLabel, MAX_LOCATION_GROUP_LABEL_LENGTH)
    ) {
      out.push(
        finding(
          WarehouseLocationErrorCode.MalformedInput,
          'location.identity.groupLabel',
          'Invalid groupLabel.',
        ),
      );
    }

    if (out.length === 0 && codeRes.valid) {
      identity = {
        locationId: identityRaw.locationId as WarehouseLocationId,
        tenantId: identityRaw.tenantId as TenantId,
        warehouseId: identityRaw.warehouseId as WarehouseId,
        code: codeRes.value,
        name: identityRaw.name as string,
        type: identityRaw.type as WarehouseLocationType,
        storageClass: identityRaw.storageClass as WarehouseLocationStorageClass,
        parentLocationId: identityRaw.parentLocationId as WarehouseLocationId | null,
        groupLabel: identityRaw.groupLabel as string | null,
      };
    }
  }

  // Lifecycle
  const lifecycleRaw = raw.lifecycle;
  let lifecycle: WarehouseLocationLifecycleState | null = null;
  if (!isPlainObject(lifecycleRaw)) {
    out.push(
      finding(WarehouseLocationErrorCode.MalformedInput, 'location.lifecycle', 'lifecycle must be a plain object.'),
    );
  } else {
    rejectUnknownKeys(lifecycleRaw, LIFECYCLE_KEYS, 'location.lifecycle', out);
    if (typeof lifecycleRaw.status !== 'string' || !VALID_LOCATION_STATUSES.has(lifecycleRaw.status)) {
      out.push(finding(WarehouseLocationErrorCode.InvalidStatus, 'location.lifecycle.status', 'Invalid status.'));
    }
    if (
      lifecycleRaw.statusReason !== null &&
      !isValidBoundedText(lifecycleRaw.statusReason, MAX_LOCATION_REASON_LENGTH)
    ) {
      out.push(
        finding(
          WarehouseLocationErrorCode.MalformedInput,
          'location.lifecycle.statusReason',
          'Invalid statusReason.',
        ),
      );
    }
    if (
      typeof lifecycleRaw.version !== 'number' ||
      !Number.isSafeInteger(lifecycleRaw.version) ||
      lifecycleRaw.version < 1
    ) {
      out.push(
        finding(
          WarehouseLocationErrorCode.MalformedInput,
          'location.lifecycle.version',
          'version must be a positive safe integer.',
        ),
      );
    }
    if (!isValidIsoUtc(lifecycleRaw.updatedAtIso)) {
      out.push(
        finding(
          WarehouseLocationErrorCode.InvalidTimestamp,
          'location.lifecycle.updatedAtIso',
          'updatedAtIso must be a valid strict ISO-8601 UTC timestamp.',
        ),
      );
    }
    if (!isValidStrictId(lifecycleRaw.updatedBy)) {
      out.push(finding(WarehouseLocationErrorCode.InvalidId, 'location.lifecycle.updatedBy', 'Invalid updatedBy.'));
    }
    if (out.length === 0) {
      lifecycle = {
        status: lifecycleRaw.status as WarehouseLocationStatus,
        statusReason: lifecycleRaw.statusReason as string | null,
        version: lifecycleRaw.version as number,
        updatedAtIso: lifecycleRaw.updatedAtIso as string,
        updatedBy: lifecycleRaw.updatedBy as string,
      };
    }
  }

  // Capacity
  const capRes = validateWarehouseLocationCapacity(raw.capacity, 'location.capacity');
  if (!capRes.valid) out.push(...capRes.findings);

  if (out.length > 0 || !identity || !lifecycle || !capRes.valid) return fail(out);

  return ok({
    contractVersion: WAREHOUSE_LOCATION_CONTRACT_VERSION,
    domainId: DomainId.CoreDistribution,
    aiAuthorityLevel: AiAuthorityLevel.None,
    ownsStockQuantities: false,
    isInventoryLedger: false,
    impliesStockExistsAtLocation: false,
    isPersisted: false,
    enablesWarehousePosting: false,
    identity,
    lifecycle,
    capacity: capRes.value,
    createdAtIso: raw.createdAtIso as string,
    createdBy: raw.createdBy as string,
  });
}

export function validateLocationStatusTransition(
  currentStatus: WarehouseLocationStatus,
  targetStatus: WarehouseLocationStatus,
  reason: string | null,
): WarehouseLocationValidationResult<{
  readonly from: WarehouseLocationStatus;
  readonly to: WarehouseLocationStatus;
  readonly reason: string;
}> {
  if (!VALID_LOCATION_STATUSES.has(currentStatus) || !VALID_LOCATION_STATUSES.has(targetStatus)) {
    return fail([
      finding(
        WarehouseLocationErrorCode.InvalidStatus,
        'status',
        'Unsupported location status value.',
      ),
    ]);
  }
  const rule = ALLOWED_LOCATION_STATUS_TRANSITIONS.find(
    (r) => r.from === currentStatus && r.to === targetStatus,
  );
  if (!rule) {
    return fail([
      finding(
        WarehouseLocationErrorCode.InvalidTransition,
        'status',
        `Transition "${currentStatus}" -> "${targetStatus}" is not allowed.`,
      ),
    ]);
  }
  if (rule.requiresReason && !isValidBoundedText(reason, MAX_LOCATION_REASON_LENGTH)) {
    return fail([
      finding(
        WarehouseLocationErrorCode.InvalidTransition,
        'statusReason',
        'A non-empty bounded reason is required for location status transitions.',
      ),
    ]);
  }
  return ok({
    from: currentStatus,
    to: targetStatus,
    reason: reason ?? '',
  });
}

/**
 * Validates a collection of warehouse locations for:
 * - Individual record validity & tenant/warehouse scope consistency.
 * - Duplicate `locationId` and duplicate normalized `code` per `(tenantId, warehouseId)`.
 * - Parent existence, same-tenant/same-warehouse ownership, parent must be `type === 'group'`.
 * - Cycle detection across arbitrary chains & max optional nesting depth (`4`).
 */
export function validateWarehouseLocationCollection(
  records: unknown,
  options: ValidateLocationOptions = {},
): WarehouseLocationValidationResult<readonly WarehouseLocationRecord[]> {
  if (!Array.isArray(records)) {
    return fail([
      finding(
        WarehouseLocationErrorCode.MalformedInput,
        'locations',
        'locations must be an array.',
      ),
    ]);
  }
  if (records.length > MAX_LOCATION_COLLECTION_SIZE) {
    return fail([
      finding(
        WarehouseLocationErrorCode.CollectionLimitExceeded,
        'locations',
        `locations exceeds maximum batch size of ${MAX_LOCATION_COLLECTION_SIZE}.`,
      ),
    ]);
  }

  const out: WarehouseLocationValidationFinding[] = [];
  const validated: WarehouseLocationRecord[] = [];
  const byId = new Map<string, WarehouseLocationRecord>();
  const seenCodes = new Map<string, string>();

  for (let i = 0; i < records.length; i += 1) {
    const res = validateWarehouseLocationRecord(records[i], options);
    if (!res.valid) {
      for (const f of res.findings) {
        out.push(finding(f.code, `locations[${i}].${f.path}`, f.message));
      }
      continue;
    }
    const rec = res.value;
    const id = rec.identity.locationId;
    if (byId.has(id)) {
      out.push(
        finding(
          WarehouseLocationErrorCode.DuplicateId,
          `locations[${i}].identity.locationId`,
          `Duplicate locationId "${id}".`,
        ),
      );
      continue;
    }
    byId.set(id, rec);

    const codeKey = `${rec.identity.tenantId}\0${rec.identity.warehouseId}\0${rec.identity.code}`;
    if (seenCodes.has(codeKey)) {
      out.push(
        finding(
          WarehouseLocationErrorCode.DuplicateCode,
          `locations[${i}].identity.code`,
          `Duplicate location code "${rec.identity.code}" in warehouse "${rec.identity.warehouseId}".`,
        ),
      );
      continue;
    }
    seenCodes.set(codeKey, id);
    validated.push(rec);
  }

  // Deterministic parent, cross-scope, cycle, and depth checks
  for (let i = 0; i < validated.length; i += 1) {
    const rec = validated[i];
    const parentId = rec.identity.parentLocationId;
    if (parentId === null) continue;

    const parent = byId.get(parentId);
    if (!parent) {
      out.push(
        finding(
          WarehouseLocationErrorCode.ParentNotFound,
          `locations[${i}].identity.parentLocationId`,
          `Parent location "${parentId}" not found.`,
        ),
      );
      continue;
    }
    if (parent.identity.tenantId !== rec.identity.tenantId) {
      out.push(
        finding(
          WarehouseLocationErrorCode.TenantMismatch,
          `locations[${i}].identity.parentLocationId`,
          `Parent location "${parentId}" belongs to another tenant.`,
        ),
      );
      continue;
    }
    if (parent.identity.warehouseId !== rec.identity.warehouseId) {
      out.push(
        finding(
          WarehouseLocationErrorCode.WarehouseMismatch,
          `locations[${i}].identity.parentLocationId`,
          `Parent location "${parentId}" belongs to another warehouse.`,
        ),
      );
      continue;
    }
    if (parent.identity.type !== WarehouseLocationType.Group) {
      out.push(
        finding(
          WarehouseLocationErrorCode.ParentInvalid,
          `locations[${i}].identity.parentLocationId`,
          `Parent location "${parentId}" must have type "group".`,
        ),
      );
      continue;
    }

    // Cycle & nesting depth walk
    const visited = new Set<string>([rec.identity.locationId]);
    let cursor: WarehouseLocationRecord | undefined = parent;
    let depth = 1;
    while (cursor) {
      if (visited.has(cursor.identity.locationId)) {
        out.push(
          finding(
            WarehouseLocationErrorCode.ParentCycle,
            `locations[${i}].identity.parentLocationId`,
            `Parent cycle detected involving "${cursor.identity.locationId}".`,
          ),
        );
        break;
      }
      visited.add(cursor.identity.locationId);
      if (depth > MAX_LOCATION_NESTING_DEPTH) {
        out.push(
          finding(
            WarehouseLocationErrorCode.MaxDepthExceeded,
            `locations[${i}].identity.parentLocationId`,
            `Location nesting exceeds maximum depth of ${MAX_LOCATION_NESTING_DEPTH}.`,
          ),
        );
        break;
      }
      const nextParentId: WarehouseLocationId | null = cursor.identity.parentLocationId;
      cursor = nextParentId ? byId.get(nextParentId) : undefined;
      depth += 1;
    }
  }

  if (out.length > 0) return fail(out);

  // Deterministic ordering by (tenantId, warehouseId, code)
  const ordered = [...validated].sort((a, b) => {
    const ka = `${a.identity.tenantId}\0${a.identity.warehouseId}\0${a.identity.code}`;
    const kb = `${b.identity.tenantId}\0${b.identity.warehouseId}\0${b.identity.code}`;
    return ka < kb ? -1 : ka > kb ? 1 : 0;
  });

  return ok(ordered);
}

/**
 * Pure placement eligibility evaluation.
 * Never claims stock exists at the location (`impliesStockExistsAtLocation: false`)
 * and never assumes `'unspecified'` storage class matches specialized product needs.
 */
export function evaluateLocationPlacementEligibility(
  req: PlacementEligibilityRequest,
): PlacementEligibilityResult {
  const reasons: string[] = [];
  const rec = req.location;
  const capacitySemantics = classifyLocationCapacitySemantics(rec.capacity);

  if (rec.identity.tenantId !== req.expectedTenantId) {
    reasons.push('TENANT_MISMATCH');
  }
  if (rec.identity.warehouseId !== req.expectedWarehouseId) {
    reasons.push('WAREHOUSE_MISMATCH');
  }
  if (rec.lifecycle.status !== WarehouseLocationStatus.Active) {
    reasons.push(`LOCATION_NOT_ACTIVE:${rec.lifecycle.status}`);
  }
  if (rec.identity.type === WarehouseLocationType.Group) {
    reasons.push('GROUP_LOCATION_NOT_PLACEABLE');
  }

  if (req.intent === 'quarantine' && rec.identity.type !== WarehouseLocationType.Quarantine) {
    reasons.push('QUARANTINE_INTENT_REQUIRES_QUARANTINE_LOCATION');
  }
  if (req.intent !== 'quarantine' && rec.identity.type === WarehouseLocationType.Quarantine) {
    reasons.push('QUARANTINE_LOCATION_EXCLUDED_FROM_NORMAL_PLACEMENT');
  }
  if (req.intent === 'dispatch_staging' && rec.identity.type !== WarehouseLocationType.Dispatch) {
    reasons.push('DISPATCH_STAGING_REQUIRES_DISPATCH_LOCATION');
  }
  if (
    req.intent === 'storage_putaway' &&
    rec.identity.type !== WarehouseLocationType.Storage &&
    rec.identity.type !== WarehouseLocationType.Picking
  ) {
    reasons.push('STORAGE_PUTAWAY_REQUIRES_STORAGE_OR_PICKING_LOCATION');
  }
  if (req.intent === 'picking' && rec.identity.type !== WarehouseLocationType.Picking && rec.identity.type !== WarehouseLocationType.Storage) {
    reasons.push('PICKING_REQUIRES_PICKING_OR_STORAGE_LOCATION');
  }
  if (req.intent === 'receiving' && rec.identity.type !== WarehouseLocationType.Receiving) {
    reasons.push('RECEIVING_REQUIRES_RECEIVING_LOCATION');
  }

  if (
    req.requiredStorageClass !== undefined &&
    req.requiredStorageClass !== WarehouseLocationStorageClass.Unspecified
  ) {
    if (rec.identity.storageClass !== req.requiredStorageClass) {
      reasons.push(
        rec.identity.storageClass === WarehouseLocationStorageClass.Unspecified
          ? 'STORAGE_CLASS_UNSPECIFIED_NOT_COMPATIBLE'
          : 'STORAGE_CLASS_MISMATCH',
      );
    }
  }

  return deepFreeze({
    eligible: reasons.length === 0,
    capacitySemantics,
    impliesStockExistsAtLocation: false as const,
    reasons,
  });
}
