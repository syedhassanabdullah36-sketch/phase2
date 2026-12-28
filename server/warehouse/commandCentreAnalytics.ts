/**
 * P7.17 — Read-Only Warehouse Command Centre & Operational Analytics Engine.
 *
 * Pure, DB-agnostic, deterministic analytics computation over explicit,
 * tenant- and warehouse-scoped operational projection envelopes.
 *
 * STRICT AUTHORITY & READ-ONLY BOUNDARIES:
 * - Strictly READ-ONLY: zero stock posting, adjustment, reservation, demand,
 *   financial, or workflow-state mutation capability.
 * - Never derives authoritative stock balances from operational buckets.
 * - Never double-counts reserved, allocated, picked, staged, or in-transit quantities.
 * - Never coerces missing, unavailable, stale, partial, or conflicting data to `0`.
 * - Never guesses missing, malformed, or inverted timestamps.
 * - Exact `BigInt` integer arithmetic throughout (zero floating-point math).
 * - Zero `Date.now`, `new Date`, `Math.random`, `parseFloat`, `.toFixed`,
 *   `.localeCompare`, `process.env`, `localStorage`, filesystem, or network.
 * - `WAREHOUSE_POSTING_DISABLED` remains strictly unchanged.
 */

import { BatchLifecycleStatus, ExpiryClassification } from '../../src/shared/batchInventory.ts';
import {
  INVENTORY_PERMISSIONS,
  MAX_INVENTORY_SCALED_QUANTITY,
} from '../../src/shared/inventory.ts';
import { evaluateGovernanceGuard } from '../../src/shared/security.ts';
import { WAREHOUSE_PERMISSIONS, type WarehouseId } from '../../src/shared/warehouse.ts';
import {
  CommandCentreErrorCode,
  MAX_ANALYTICS_RECORDS_PER_SOURCE,
  UNRESOLVED_COMMAND_CENTRE_POLICY_DECISIONS,
  WAREHOUSE_COMMAND_CENTRE_CONTRACT_VERSION,
  WAREHOUSE_COMMAND_CENTRE_NON_CLAIMS,
  type AnalyticsSourceEnvelope,
  type CommandCentreBucketProjectionRecord,
  type CommandCentreExceptionCategory,
  type CommandCentreExceptionRecord,
  type CommandCentreQueryRequest,
  type CommandCentreReadinessSnapshot,
  type CommandCentreTaskRecord,
  type DataAvailabilityState,
  type DataFreshnessState,
  type ExceptionVisibilityMetrics,
  type MetricStatus,
  type MetricValue,
  type OperationalOverviewMetrics,
  type OperationalPerformanceMetrics,
  type SourceQualityReport,
  type WarehouseCommandCentreSnapshot,
} from '../../src/shared/warehouseCommandCentreContracts.ts';
import type { OfflineSyncStatus } from '../../src/shared/warehouseOfflineSyncContracts.ts';
import { WAREHOUSE_RELIABILITY_BLOCKERS } from '../../src/shared/warehouseReliabilityContracts.ts';
import {
  CountInspectionWorkflowStatus,
  PackStagingWorkflowStatus,
  PickWorkflowStatus,
  PutawayWorkflowStatus,
  ReceivingWorkflowStatus,
  TransferWorkflowStatus,
  WAREHOUSE_TASK_TERMINALS,
  WarehouseTaskKind,
  WarehouseTaskStatus,
} from '../../src/shared/warehouseWorkflowContracts.ts';
import { scanUntrustedInput } from './reliabilityFoundation.ts';

const CONTROL_CHAR_PATTERN = /[\u0000-\u001f\u007f]/;
const STRICT_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const STRICT_ISO_UTC_PATTERN =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?Z$/;
const STRICT_UNSIGNED_INT_PATTERN = /^(0|[1-9]\d*)$/;

const ALLOWED_TASK_KINDS: ReadonlySet<WarehouseTaskKind> = new Set(
  Object.values(WarehouseTaskKind),
);
const ALLOWED_TASK_STATUSES: ReadonlySet<WarehouseTaskStatus> = new Set(
  Object.values(WarehouseTaskStatus),
);
const ALLOWED_BATCH_STATUSES: ReadonlySet<BatchLifecycleStatus> = new Set(
  Object.values(BatchLifecycleStatus),
);
const ALLOWED_EXPIRY_CLASSIFICATIONS: ReadonlySet<ExpiryClassification> = new Set(
  Object.values(ExpiryClassification),
);

const ALLOWED_WORKFLOW_STATES_BY_KIND: Readonly<Record<WarehouseTaskKind, ReadonlySet<string>>> = {
  [WarehouseTaskKind.Putaway]: new Set<string>(Object.values(PutawayWorkflowStatus)),
  [WarehouseTaskKind.Pick]: new Set<string>(Object.values(PickWorkflowStatus)),
  [WarehouseTaskKind.Pack]: new Set<string>(Object.values(PackStagingWorkflowStatus)),
  [WarehouseTaskKind.CycleCount]: new Set<string>(Object.values(CountInspectionWorkflowStatus)),
  [WarehouseTaskKind.TransferMove]: new Set<string>(Object.values(TransferWorkflowStatus)),
  [WarehouseTaskKind.Inspection]: new Set<string>(Object.values(ReceivingWorkflowStatus)),
};

const ALLOWED_OFFLINE_SYNC_STATUSES: ReadonlySet<OfflineSyncStatus> = new Set<OfflineSyncStatus>([
  'pending',
  'syncing',
  'acknowledged',
  'retryable',
  'conflicted',
  'rejected',
  'reconciliation_required',
]);

const ALLOWED_EXCEPTION_CATEGORIES: ReadonlySet<CommandCentreExceptionCategory> =
  new Set<CommandCentreExceptionCategory>([
    'batch_expiry_alert',
    'quarantined_stock',
    'damaged_stock',
    'recall_exception',
    'cycle_count_discrepancy',
    'reconciliation_unresolved',
  ]);

const MUTATION_FORBIDDEN_KEYS: ReadonlySet<string> = new Set([
  'mutatestock',
  'posttoledger',
  'poststostockledger',
  'attemptedmutation',
  'issuerefund',
  'issuecreditnote',
  'executewriteoff',
  'mutatereservation',
  'mutatesreservations',
  'mutateworkflowstate',
  'mutatedemand',
  'executesuppliersettlement',
]);

const FORGED_CLAIM_KEYS: ReadonlySet<string> = new Set([
  'bypassauth',
  'bypassrbac',
  'bypasssod',
  'deriveauthoritativebalance',
  'overrideaiguard',
  'trustclientstate',
  'skipauth',
]);

const POSTING_OVERRIDE_KEYS: ReadonlySet<string> = new Set(['enablewarehouseposting']);

// ---------------------------------------------------------------------------
// Pure Helpers (Zero System Clock, Zero Floats, Zero Locale Dependencies)
// ---------------------------------------------------------------------------

function deepFreeze<T>(value: T): T {
  if (value === null || typeof value !== 'object') return value;
  const obj = value as Record<string, unknown>;
  for (const key of Object.keys(obj)) {
    const child = obj[key];
    if (child !== null && typeof child === 'object' && !Object.isFrozen(child)) {
      deepFreeze(child);
    }
  }
  return Object.freeze(value);
}

function isValidStrictId(raw: unknown): raw is string {
  return (
    typeof raw === 'string' &&
    raw.length > 0 &&
    raw.length <= 128 &&
    !CONTROL_CHAR_PATTERN.test(raw) &&
    STRICT_ID_PATTERN.test(raw)
  );
}

function isNonNegSafeInt(raw: unknown): raw is number {
  return typeof raw === 'number' && Number.isSafeInteger(raw) && raw >= 0;
}

function isPositiveSafeInt(raw: unknown): raw is number {
  return typeof raw === 'number' && Number.isSafeInteger(raw) && raw >= 1;
}

function compareAscii(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

function daysInMonth(year: number, month: number): number {
  if (month === 2) return isLeapYear(year) ? 29 : 28;
  if (month === 4 || month === 6 || month === 9 || month === 11) return 30;
  return 31;
}

/**
 * Howard Hinnant's integer Gregorian calendar conversion (`days_from_civil`)
 * to Unix epoch seconds. Pure integer math; zero `Date` calls.
 */
function parseIsoUtcEpochSeconds(raw: unknown): number | null {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > 40) return null;
  if (CONTROL_CHAR_PATTERN.test(raw)) return null;
  const match = STRICT_ISO_UTC_PATTERN.exec(raw);
  if (!match) return null;

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);

  if (year < 1970 || year > 9999) return null;
  if (month < 1 || month > 12) return null;
  if (day < 1 || day > daysInMonth(year, month)) return null;
  if (hour < 0 || hour > 23) return null;
  if (minute < 0 || minute > 59) return null;
  if (second < 0 || second > 59) return null;

  const yr = month <= 2 ? year - 1 : year;
  const era = Math.floor(yr / 400);
  const yoe = yr - era * 400;
  const mp = month > 2 ? month - 3 : month + 9;
  const doy = Math.floor((153 * mp + 2) / 5) + day - 1;
  const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
  const days = era * 146097 + doe - 719468;

  return days * 86_400 + hour * 3_600 + minute * 60 + second;
}

function parseUnsignedScaledQuantity(raw: unknown): bigint | null {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > 32) return null;
  if (!STRICT_UNSIGNED_INT_PATTERN.test(raw)) return null;
  const parsed = BigInt(raw);
  if (parsed < 0n || parsed > MAX_INVENTORY_SCALED_QUANTITY) return null;
  return parsed;
}

interface OverrideFinding {
  readonly code: CommandCentreErrorCode;
  readonly reason: string;
}

function scanForForbiddenOverrides(
  value: unknown,
  path = '$',
  depth = 0,
  seen = new WeakSet<object>(),
): OverrideFinding | null {
  if (depth > 8 || value === null || typeof value !== 'object') return null;
  const obj = value as object;
  if (seen.has(obj)) return null;
  seen.add(obj);

  for (const key of Reflect.ownKeys(obj)) {
    if (typeof key !== 'string') continue;
    const lower = key.toLowerCase();
    if (POSTING_OVERRIDE_KEYS.has(lower)) {
      return {
        code: CommandCentreErrorCode.PostingDisabled,
        reason: `Warehouse posting override "${key}" rejected at ${path}.${key} (WAREHOUSE_POSTING_DISABLED).`,
      };
    }
    if (MUTATION_FORBIDDEN_KEYS.has(lower)) {
      return {
        code: CommandCentreErrorCode.MutationForbidden,
        reason: `Mutation override "${key}" rejected on read-only analytics at ${path}.${key}.`,
      };
    }
    if (FORGED_CLAIM_KEYS.has(lower)) {
      return {
        code: CommandCentreErrorCode.ForgedClientClaim,
        reason: `Forged authority/override claim "${key}" rejected at ${path}.${key}.`,
      };
    }
    const desc = Object.getOwnPropertyDescriptor(obj, key);
    if (desc && 'value' in desc && typeof desc.value === 'object' && desc.value !== null) {
      const nested = scanForForbiddenOverrides(desc.value, `${path}.${key}`, depth + 1, seen);
      if (nested !== null) return nested;
    }
  }
  return null;
}

function metricValue<T>(
  status: MetricStatus,
  value: T | null,
  reason: string | null = null,
): MetricValue<T> {
  return { status, value, reason };
}

function nullMetric<T>(status: MetricStatus, reason: string): MetricValue<T> {
  return { status, value: null, reason };
}

function unavailableMetricReason(status: MetricStatus, sourceId: string): string {
  switch (status) {
    case 'unavailable':
      return `Source "${sourceId}" is unavailable; missing data is never coerced to 0.`;
    case 'stale':
      return `Source "${sourceId}" is stale beyond maxFreshnessAgeSecondsPolicy.`;
    case 'partial':
      return `Source "${sourceId}" is partial; incomplete dataset is not reported as a verified total.`;
    case 'conflicting':
      return `Source "${sourceId}" has conflicting snapshot evidence.`;
    case 'verified':
      return '';
  }
}

interface SourceInspection {
  readonly report: SourceQualityReport;
  readonly metricStatus: MetricStatus;
}

function inspectEnvelopeStructure(
  envelope: AnalyticsSourceEnvelope<unknown> | null | undefined,
  label: string,
  expectedTenantId: string,
  evalEpoch: number,
  maxAgePolicy: number | null,
): { readonly ok: true } | { readonly ok: false; readonly code: CommandCentreErrorCode; readonly reason: string } {
  if (!envelope || typeof envelope !== 'object' || Array.isArray(envelope)) {
    return {
      ok: false,
      code: CommandCentreErrorCode.MalformedInput,
      reason: `Source envelope "${label}" must be a plain object.`,
    };
  }
  if (!isValidStrictId(envelope.sourceId)) {
    return {
      ok: false,
      code: CommandCentreErrorCode.MalformedInput,
      reason: `Source envelope "${label}" requires a valid sourceId.`,
    };
  }
  if (envelope.tenantId !== expectedTenantId) {
    return {
      ok: false,
      code: CommandCentreErrorCode.CrossTenantDenied,
      reason: `Source envelope "${envelope.sourceId}" tenantId does not match verified TenantContext.`,
    };
  }
  if (envelope.isAuthoritativeLiveDb !== false) {
    return {
      ok: false,
      code: CommandCentreErrorCode.ForgedClientClaim,
      reason: `Source envelope "${envelope.sourceId}" cannot claim authoritative live DB backing (RC-DB-01).`,
    };
  }
  if (
    envelope.availability !== 'available' &&
    envelope.availability !== 'partial' &&
    envelope.availability !== 'unavailable'
  ) {
    return {
      ok: false,
      code: CommandCentreErrorCode.MalformedInput,
      reason: `Source envelope "${envelope.sourceId}" has invalid availability state.`,
    };
  }
  if (envelope.snapshotId !== null && !isValidStrictId(envelope.snapshotId)) {
    return {
      ok: false,
      code: CommandCentreErrorCode.MalformedInput,
      reason: `Source envelope "${envelope.sourceId}" has invalid snapshotId.`,
    };
  }
  if (envelope.snapshotVersion !== null && !isPositiveSafeInt(envelope.snapshotVersion)) {
    return {
      ok: false,
      code: CommandCentreErrorCode.MalformedInput,
      reason: `Source envelope "${envelope.sourceId}" snapshotVersion must be a positive safe integer or null.`,
    };
  }
  if (typeof envelope.conflictingSnapshotDetected !== 'boolean') {
    return {
      ok: false,
      code: CommandCentreErrorCode.MalformedInput,
      reason: `Source envelope "${envelope.sourceId}" requires boolean conflictingSnapshotDetected.`,
    };
  }
  if (envelope.lastVerifiedUpdatedAtUtc !== null) {
    const updatedEpoch = parseIsoUtcEpochSeconds(envelope.lastVerifiedUpdatedAtUtc);
    if (updatedEpoch === null) {
      return {
        ok: false,
        code: CommandCentreErrorCode.InvalidTimestamp,
        reason: `Source envelope "${envelope.sourceId}" has invalid lastVerifiedUpdatedAtUtc.`,
      };
    }
    if (updatedEpoch > evalEpoch) {
      return {
        ok: false,
        code: CommandCentreErrorCode.InvalidTimestamp,
        reason: `Source envelope "${envelope.sourceId}" timestamp is ahead of evaluationTimeUtc.`,
      };
    }
  }
  if (envelope.availability === 'unavailable') {
    if (envelope.records !== null) {
      return {
        ok: false,
        code: CommandCentreErrorCode.MalformedInput,
        reason: `Unavailable source "${envelope.sourceId}" must set records to null (never []).`,
      };
    }
  } else {
    if (!Array.isArray(envelope.records)) {
      return {
        ok: false,
        code: CommandCentreErrorCode.MalformedInput,
        reason: `Source "${envelope.sourceId}" with availability "${envelope.availability}" must supply a records array.`,
      };
    }
    if (envelope.records.length > MAX_ANALYTICS_RECORDS_PER_SOURCE) {
      return {
        ok: false,
        code: CommandCentreErrorCode.MalformedInput,
        reason: `Source "${envelope.sourceId}" exceeds MAX_ANALYTICS_RECORDS_PER_SOURCE (${MAX_ANALYTICS_RECORDS_PER_SOURCE}).`,
      };
    }
  }
  // Referenced to keep explicit policy parameter check uniform
  if (maxAgePolicy !== null && !isNonNegSafeInt(maxAgePolicy)) {
    return {
      ok: false,
      code: CommandCentreErrorCode.MalformedInput,
      reason: 'maxFreshnessAgeSecondsPolicy must be null or a non-negative safe integer.',
    };
  }
  return { ok: true };
}

function buildSourceInspection(
  envelope: AnalyticsSourceEnvelope<unknown>,
  evalEpoch: number,
  maxAgePolicy: number | null,
  crossSourceConflictedSnapshotIds: ReadonlySet<string>,
): SourceInspection {
  const crossConflict =
    envelope.snapshotId !== null && crossSourceConflictedSnapshotIds.has(envelope.snapshotId);
  const conflictsDetected = envelope.conflictingSnapshotDetected || crossConflict;

  let freshness: DataFreshnessState;
  let ageSeconds: number | null = null;
  if (envelope.availability === 'unavailable') {
    freshness = 'unavailable';
  } else if (envelope.lastVerifiedUpdatedAtUtc === null) {
    freshness = 'unknown';
  } else {
    const updatedEpoch = parseIsoUtcEpochSeconds(envelope.lastVerifiedUpdatedAtUtc) as number;
    ageSeconds = evalEpoch - updatedEpoch;
    freshness =
      maxAgePolicy === null ? 'unknown' : ageSeconds > maxAgePolicy ? 'stale' : 'fresh';
  }

  const recordCount = envelope.records === null ? null : envelope.records.length;
  const isEmpty = envelope.records === null ? null : envelope.records.length === 0;

  let availability: DataAvailabilityState;
  let metricStatus: MetricStatus;

  if (conflictsDetected) {
    availability = 'conflicting';
    metricStatus = 'conflicting';
  } else if (envelope.availability === 'unavailable') {
    availability = 'unavailable';
    metricStatus = 'unavailable';
  } else if (freshness === 'stale') {
    availability = 'stale';
    metricStatus = 'stale';
  } else if (envelope.availability === 'partial') {
    availability = 'partial';
    metricStatus = 'partial';
  } else if (recordCount === 0) {
    availability = 'empty';
    metricStatus = 'verified';
  } else {
    availability = 'available';
    metricStatus = 'verified';
  }

  const report: SourceQualityReport = {
    sourceId: envelope.sourceId,
    availability,
    freshness,
    snapshotId: envelope.snapshotId,
    snapshotVersion: envelope.snapshotVersion,
    lastVerifiedUpdatedAtUtc: envelope.lastVerifiedUpdatedAtUtc,
    ageSeconds,
    recordCount,
    isEmpty,
    conflictsDetected,
    isAuthoritativeLiveDb: false,
  };

  return { report, metricStatus };
}

// ---------------------------------------------------------------------------
// Record Validation & Read-Only Aggregation
// ---------------------------------------------------------------------------

function buildUnavailableOverview(status: MetricStatus, reason: string): OperationalOverviewMetrics {
  return {
    tasksByWorkflowKind: nullMetric(status, reason),
    tasksByStatus: nullMetric(status, reason),
    receivingWorkloadCount: nullMetric(status, reason),
    putawayWorkloadCount: nullMetric(status, reason),
    pickingWorkloadCount: nullMetric(status, reason),
    packingDispatchWorkloadCount: nullMetric(status, reason),
    transferWorkloadCount: nullMetric(status, reason),
    cycleCountWorkloadCount: nullMetric(status, reason),
    pendingCount: nullMetric(status, reason),
    blockedCount: nullMetric(status, reason),
    conflictedCount: nullMetric(status, reason),
    overdueCount: nullMetric(status, reason),
  };
}

function buildUnavailablePerformance(
  status: MetricStatus,
  reason: string,
  excludedInvalidTimestampCount = 0,
): OperationalPerformanceMetrics {
  return {
    completedTaskCount: nullMetric(status, reason),
    backlogTaskCount: nullMetric(status, reason),
    completionRateBasisPoints: nullMetric(status, reason),
    averageOpenTaskAgeSeconds: nullMetric(status, reason),
    averageProcessingDurationSeconds: nullMetric(status, reason),
    excludedInvalidTimestampCount,
    workloadByWarehouse: nullMetric(status, reason),
  };
}

function validateTaskRecords(
  records: readonly CommandCentreTaskRecord[],
  expectedTenantId: string,
  authorizedWarehouses: ReadonlySet<string>,
): { readonly ok: true } | { readonly ok: false; readonly code: CommandCentreErrorCode; readonly reason: string } {
  const seenIds = new Set<string>();
  for (const rec of records) {
    if (!rec || typeof rec !== 'object' || Array.isArray(rec)) {
      return {
        ok: false,
        code: CommandCentreErrorCode.MalformedInput,
        reason: 'Task record must be an object.',
      };
    }
    if (!isValidStrictId(rec.taskId)) {
      return {
        ok: false,
        code: CommandCentreErrorCode.MalformedInput,
        reason: 'Task record requires a valid taskId.',
      };
    }
    if (seenIds.has(rec.taskId)) {
      return {
        ok: false,
        code: CommandCentreErrorCode.DuplicateRecord,
        reason: `Duplicate taskId "${rec.taskId}" detected in tasks source.`,
      };
    }
    seenIds.add(rec.taskId);

    if (rec.tenantId !== expectedTenantId) {
      return {
        ok: false,
        code: CommandCentreErrorCode.CrossTenantDenied,
        reason: `Task "${rec.taskId}" tenantId does not match verified TenantContext.`,
      };
    }
    if (!authorizedWarehouses.has(rec.warehouseId)) {
      return {
        ok: false,
        code: CommandCentreErrorCode.WarehouseAccessDenied,
        reason: `Task "${rec.taskId}" belongs to unauthorized warehouse "${rec.warehouseId}".`,
      };
    }
    if (!ALLOWED_TASK_KINDS.has(rec.taskKind)) {
      return {
        ok: false,
        code: CommandCentreErrorCode.InvalidWorkflowState,
        reason: `Task "${rec.taskId}" has unknown taskKind "${String(rec.taskKind)}".`,
      };
    }
    if (!ALLOWED_TASK_STATUSES.has(rec.status)) {
      return {
        ok: false,
        code: CommandCentreErrorCode.InvalidWorkflowState,
        reason: `Task "${rec.taskId}" has unknown status "${String(rec.status)}".`,
      };
    }
    const allowedStates = ALLOWED_WORKFLOW_STATES_BY_KIND[rec.taskKind];
    if (typeof rec.workflowState !== 'string' || !allowedStates.has(rec.workflowState)) {
      return {
        ok: false,
        code: CommandCentreErrorCode.InvalidWorkflowState,
        reason: `Task "${rec.taskId}" workflowState "${String(rec.workflowState)}" is invalid for taskKind "${rec.taskKind}".`,
      };
    }
    if (typeof rec.isConflicted !== 'boolean') {
      return {
        ok: false,
        code: CommandCentreErrorCode.MalformedInput,
        reason: `Task "${rec.taskId}" requires boolean isConflicted.`,
      };
    }
    if (rec.offlineSyncStatus !== null && !ALLOWED_OFFLINE_SYNC_STATUSES.has(rec.offlineSyncStatus)) {
      return {
        ok: false,
        code: CommandCentreErrorCode.MalformedInput,
        reason: `Task "${rec.taskId}" has invalid offlineSyncStatus "${String(rec.offlineSyncStatus)}".`,
      };
    }
  }
  return { ok: true };
}

function validateExceptionRecords(
  records: readonly CommandCentreExceptionRecord[],
  expectedTenantId: string,
  authorizedWarehouses: ReadonlySet<string>,
): { readonly ok: true } | { readonly ok: false; readonly code: CommandCentreErrorCode; readonly reason: string } {
  const seenIds = new Set<string>();
  for (const rec of records) {
    if (!rec || typeof rec !== 'object' || Array.isArray(rec)) {
      return {
        ok: false,
        code: CommandCentreErrorCode.MalformedInput,
        reason: 'Exception record must be an object.',
      };
    }
    if (!isValidStrictId(rec.exceptionId)) {
      return {
        ok: false,
        code: CommandCentreErrorCode.MalformedInput,
        reason: 'Exception record requires a valid exceptionId.',
      };
    }
    if (seenIds.has(rec.exceptionId)) {
      return {
        ok: false,
        code: CommandCentreErrorCode.DuplicateRecord,
        reason: `Duplicate exceptionId "${rec.exceptionId}" detected in exceptions source.`,
      };
    }
    seenIds.add(rec.exceptionId);

    if (rec.tenantId !== expectedTenantId) {
      return {
        ok: false,
        code: CommandCentreErrorCode.CrossTenantDenied,
        reason: `Exception "${rec.exceptionId}" tenantId does not match verified TenantContext.`,
      };
    }
    if (!authorizedWarehouses.has(rec.warehouseId)) {
      return {
        ok: false,
        code: CommandCentreErrorCode.WarehouseAccessDenied,
        reason: `Exception "${rec.exceptionId}" belongs to unauthorized warehouse "${rec.warehouseId}".`,
      };
    }
    if (typeof rec.overlapFlagDetected !== 'boolean') {
      return {
        ok: false,
        code: CommandCentreErrorCode.MalformedInput,
        reason: `Exception "${rec.exceptionId}" requires boolean overlapFlagDetected.`,
      };
    }
    if (rec.overlapFlagDetected) {
      return {
        ok: false,
        code: CommandCentreErrorCode.BucketDoubleCount,
        reason: `Exception "${rec.exceptionId}" flagged with overlapping/double-counted evidence.`,
      };
    }
    if (!ALLOWED_EXCEPTION_CATEGORIES.has(rec.category)) {
      return {
        ok: false,
        code: CommandCentreErrorCode.MalformedInput,
        reason: `Exception "${rec.exceptionId}" has unknown category "${String(rec.category)}".`,
      };
    }
    if (
      rec.expiryClassification !== null &&
      !ALLOWED_EXPIRY_CLASSIFICATIONS.has(rec.expiryClassification)
    ) {
      return {
        ok: false,
        code: CommandCentreErrorCode.MalformedInput,
        reason: `Exception "${rec.exceptionId}" has invalid expiryClassification.`,
      };
    }
    if (
      rec.batchLifecycleStatus !== null &&
      !ALLOWED_BATCH_STATUSES.has(rec.batchLifecycleStatus)
    ) {
      return {
        ok: false,
        code: CommandCentreErrorCode.MalformedInput,
        reason: `Exception "${rec.exceptionId}" has invalid batchLifecycleStatus.`,
      };
    }
    if (rec.quantityScaled !== null && parseUnsignedScaledQuantity(rec.quantityScaled) === null) {
      return {
        ok: false,
        code: CommandCentreErrorCode.QuantityOutOfRange,
        reason: `Exception "${rec.exceptionId}" has invalid or out-of-range quantityScaled.`,
      };
    }
    if (typeof rec.resolved !== 'boolean') {
      return {
        ok: false,
        code: CommandCentreErrorCode.MalformedInput,
        reason: `Exception "${rec.exceptionId}" requires boolean resolved.`,
      };
    }
  }
  return { ok: true };
}

interface AggregatedBuckets {
  readonly reservedQtyScaled: bigint;
  readonly allocatedQtyScaled: bigint;
  readonly pickedQtyScaled: bigint;
  readonly stagedQtyScaled: bigint;
  readonly inTransitQtyScaled: bigint;
  readonly quarantinedQtyScaled: bigint;
  readonly damagedQtyScaled: bigint;
}

function validateAndAggregateBuckets(
  records: readonly CommandCentreBucketProjectionRecord[],
  expectedTenantId: string,
  authorizedWarehouses: ReadonlySet<string>,
):
  | { readonly ok: true; readonly totals: AggregatedBuckets }
  | { readonly ok: false; readonly code: CommandCentreErrorCode; readonly reason: string } {
  const seenIds = new Set<string>();
  let reservedTotal = 0n;
  let allocatedTotal = 0n;
  let pickedTotal = 0n;
  let stagedTotal = 0n;
  let inTransitTotal = 0n;
  let quarantinedTotal = 0n;
  let damagedTotal = 0n;

  for (const rec of records) {
    if (!rec || typeof rec !== 'object' || Array.isArray(rec)) {
      return {
        ok: false,
        code: CommandCentreErrorCode.MalformedInput,
        reason: 'Bucket projection record must be an object.',
      };
    }
    if (!isValidStrictId(rec.projectionId) || !isValidStrictId(rec.productId)) {
      return {
        ok: false,
        code: CommandCentreErrorCode.MalformedInput,
        reason: 'Bucket projection requires valid projectionId and productId.',
      };
    }
    if (seenIds.has(rec.projectionId)) {
      return {
        ok: false,
        code: CommandCentreErrorCode.DuplicateRecord,
        reason: `Duplicate projectionId "${rec.projectionId}" detected in quantities source.`,
      };
    }
    seenIds.add(rec.projectionId);

    if (rec.tenantId !== expectedTenantId) {
      return {
        ok: false,
        code: CommandCentreErrorCode.CrossTenantDenied,
        reason: `Projection "${rec.projectionId}" tenantId does not match verified TenantContext.`,
      };
    }
    if (!authorizedWarehouses.has(rec.warehouseId)) {
      return {
        ok: false,
        code: CommandCentreErrorCode.WarehouseAccessDenied,
        reason: `Projection "${rec.projectionId}" belongs to unauthorized warehouse "${rec.warehouseId}".`,
      };
    }
    if (typeof rec.overlapFlagDetected !== 'boolean') {
      return {
        ok: false,
        code: CommandCentreErrorCode.MalformedInput,
        reason: `Projection "${rec.projectionId}" requires boolean overlapFlagDetected.`,
      };
    }
    if (rec.overlapFlagDetected) {
      return {
        ok: false,
        code: CommandCentreErrorCode.BucketDoubleCount,
        reason: `Projection "${rec.projectionId}" flagged with overlapping/double-counted bucket evidence.`,
      };
    }

    const reserved = parseUnsignedScaledQuantity(rec.reservedQtyScaled);
    const allocated = parseUnsignedScaledQuantity(rec.allocatedQtyScaled);
    const picked = parseUnsignedScaledQuantity(rec.pickedQtyScaled);
    const staged = parseUnsignedScaledQuantity(rec.stagedQtyScaled);
    const inTransit = parseUnsignedScaledQuantity(rec.inTransitQtyScaled);
    const quarantined = parseUnsignedScaledQuantity(rec.quarantinedQtyScaled);
    const damaged = parseUnsignedScaledQuantity(rec.damagedQtyScaled);

    if (
      reserved === null ||
      allocated === null ||
      picked === null ||
      staged === null ||
      inTransit === null ||
      quarantined === null ||
      damaged === null
    ) {
      return {
        ok: false,
        code: CommandCentreErrorCode.QuantityOutOfRange,
        reason: `Projection "${rec.projectionId}" contains invalid or out-of-range scaled BigInt quantity.`,
      };
    }

    // Strict subset invariant: prevents double-counting across fulfilment lifecycle stages
    if (allocated > reserved || picked > allocated || staged > picked) {
      return {
        ok: false,
        code: CommandCentreErrorCode.BucketDoubleCount,
        reason: `Projection "${rec.projectionId}" violates reserved >= allocated >= picked >= staged invariant.`,
      };
    }

    reservedTotal += reserved;
    allocatedTotal += allocated;
    pickedTotal += picked;
    stagedTotal += staged;
    inTransitTotal += inTransit;
    quarantinedTotal += quarantined;
    damagedTotal += damaged;

    if (
      reservedTotal > MAX_INVENTORY_SCALED_QUANTITY ||
      allocatedTotal > MAX_INVENTORY_SCALED_QUANTITY ||
      pickedTotal > MAX_INVENTORY_SCALED_QUANTITY ||
      stagedTotal > MAX_INVENTORY_SCALED_QUANTITY ||
      inTransitTotal > MAX_INVENTORY_SCALED_QUANTITY ||
      quarantinedTotal > MAX_INVENTORY_SCALED_QUANTITY ||
      damagedTotal > MAX_INVENTORY_SCALED_QUANTITY
    ) {
      return {
        ok: false,
        code: CommandCentreErrorCode.QuantityOutOfRange,
        reason: 'Aggregated bucket quantity exceeds MAX_INVENTORY_SCALED_QUANTITY.',
      };
    }
  }

  return {
    ok: true,
    totals: {
      reservedQtyScaled: reservedTotal,
      allocatedQtyScaled: allocatedTotal,
      pickedQtyScaled: pickedTotal,
      stagedQtyScaled: stagedTotal,
      inTransitQtyScaled: inTransitTotal,
      quarantinedQtyScaled: quarantinedTotal,
      damagedQtyScaled: damagedTotal,
    },
  };
}

// ---------------------------------------------------------------------------
// Public Entrypoints
// ---------------------------------------------------------------------------

export function computeWarehouseCommandCentreSnapshot(
  request: CommandCentreQueryRequest,
): WarehouseCommandCentreSnapshot {
  const safeEvalTime =
    typeof request?.evaluationTimeUtc === 'string' ? request.evaluationTimeUtc : '';

  const fail = (
    code: CommandCentreErrorCode,
    reason: string,
    authorizedWarehouseIds: readonly WarehouseId[] = [],
  ): WarehouseCommandCentreSnapshot =>
    deepFreeze({
      ok: false,
      code,
      reason,
      contractVersion: WAREHOUSE_COMMAND_CENTRE_CONTRACT_VERSION,
      evaluationTimeUtc: safeEvalTime,
      authorizedWarehouseIds,
      overview: null,
      exceptions: null,
      performance: null,
      dataQuality: [],
      isReadOnly: true,
      derivesAuthoritativeStockBalances: false,
      mutatesStockLedger: false,
      mutatesReservations: false,
      mutatesDemand: false,
      mutatesWorkflowState: false,
      liveDatabaseBacked: false,
      warehousePostingEnabled: false,
    });

  if (!request || typeof request !== 'object' || Array.isArray(request)) {
    return fail(CommandCentreErrorCode.MalformedInput, 'Query request must be a plain object.');
  }

  // 1. Hostile input & forged/mutation override scans
  const hostile = scanUntrustedInput(request);
  if (!hostile.ok) {
    return fail(
      CommandCentreErrorCode.HostileInput,
      hostile.reason ?? 'Hostile input detected in command centre query.',
    );
  }
  const overrideFinding = scanForForbiddenOverrides(request);
  if (overrideFinding !== null) {
    return fail(overrideFinding.code, overrideFinding.reason);
  }

  // 2. Reference evaluation timestamp & freshness policy validation
  const evalEpoch = parseIsoUtcEpochSeconds(request.evaluationTimeUtc);
  if (evalEpoch === null) {
    return fail(
      CommandCentreErrorCode.InvalidTimestamp,
      'Valid strict ISO-8601 UTC evaluationTimeUtc is required.',
    );
  }
  if (
    request.maxFreshnessAgeSecondsPolicy !== null &&
    !isNonNegSafeInt(request.maxFreshnessAgeSecondsPolicy)
  ) {
    return fail(
      CommandCentreErrorCode.MalformedInput,
      'maxFreshnessAgeSecondsPolicy must be null or a non-negative safe integer.',
    );
  }

  // 3. Server-verified tenant isolation, read permission & warehouse allowlist (MW-GAP-10)
  const tc = request.tenantContext;
  if (
    !tc ||
    tc.source !== 'auth_token' ||
    tc.isolationMode !== 'strict_row_scoped' ||
    !isValidStrictId(tc.tenantId)
  ) {
    return fail(
      CommandCentreErrorCode.UnverifiedTenantContext,
      'Server-verified auth_token TenantContext with strict_row_scoped isolation is required.',
    );
  }
  const principal = request.principal;
  if (
    !principal ||
    !isValidStrictId(principal.actorId) ||
    principal.tenantId !== tc.tenantId ||
    request.targetTenantId !== tc.tenantId
  ) {
    return fail(
      CommandCentreErrorCode.CrossTenantDenied,
      'Target/principal tenantId does not match server-verified TenantContext.',
    );
  }

  const whReadGuard = evaluateGovernanceGuard({
    principal,
    targetTenantId: tc.tenantId,
    requiredPermission: WAREHOUSE_PERMISSIONS.READ,
    isStateMutating: false,
  });
  const invReadGuard = evaluateGovernanceGuard({
    principal,
    targetTenantId: tc.tenantId,
    requiredPermission: INVENTORY_PERMISSIONS.READ,
    isStateMutating: false,
  });
  if (!whReadGuard.allowed && !invReadGuard.allowed) {
    return fail(
      CommandCentreErrorCode.PermissionDenied,
      'Read permission required (warehouse:read or inventory:read).',
    );
  }

  const grant = request.warehouseAccessGrant;
  if (
    !grant ||
    grant.status !== 'explicit_allowlist' ||
    grant.source !== 'server_verified_allowlist'
  ) {
    return fail(
      CommandCentreErrorCode.WarehouseAccessUnavailable,
      'Server-verified WarehouseAccessGrant allowlist is unavailable (MW-GAP-10).',
    );
  }
  if (grant.tenantId !== tc.tenantId) {
    return fail(
      CommandCentreErrorCode.CrossTenantDenied,
      'WarehouseAccessGrant tenantId does not match verified TenantContext.',
    );
  }

  if (
    !Array.isArray(request.requestedWarehouseIds) ||
    request.requestedWarehouseIds.length === 0
  ) {
    return fail(
      CommandCentreErrorCode.MalformedInput,
      'At least one requestedWarehouseId is required.',
    );
  }
  const grantSet = new Set<string>(grant.allowedWarehouseIds);
  const requestedUnique: WarehouseId[] = [];
  const requestedSet = new Set<string>();
  for (const whId of request.requestedWarehouseIds) {
    const rawWhId: string = whId;
    if (!isValidStrictId(rawWhId)) {
      return fail(
        CommandCentreErrorCode.MalformedInput,
        'requestedWarehouseIds must contain valid warehouse identifiers.',
      );
    }
    if (!grantSet.has(rawWhId)) {
      return fail(
        CommandCentreErrorCode.WarehouseAccessDenied,
        `Principal is not authorized for warehouse "${rawWhId}".`,
      );
    }
    if (!requestedSet.has(rawWhId)) {
      requestedSet.add(rawWhId);
      requestedUnique.push(whId);
    }
  }
  requestedUnique.sort(compareAscii);

  // 4. Validate source envelopes & detect cross-source snapshot version conflicts
  const envChecks = [
    inspectEnvelopeStructure(
      request.tasksSource,
      'tasksSource',
      tc.tenantId,
      evalEpoch,
      request.maxFreshnessAgeSecondsPolicy,
    ),
    inspectEnvelopeStructure(
      request.exceptionsSource,
      'exceptionsSource',
      tc.tenantId,
      evalEpoch,
      request.maxFreshnessAgeSecondsPolicy,
    ),
    inspectEnvelopeStructure(
      request.quantitiesSource,
      'quantitiesSource',
      tc.tenantId,
      evalEpoch,
      request.maxFreshnessAgeSecondsPolicy,
    ),
  ];
  for (const check of envChecks) {
    if (!check.ok) {
      return fail(check.code, check.reason, requestedUnique);
    }
  }

  const snapshotVersionsById = new Map<string, number | null>();
  const crossSourceConflictedSnapshotIds = new Set<string>();
  for (const env of [request.tasksSource, request.exceptionsSource, request.quantitiesSource]) {
    if (env.snapshotId !== null) {
      if (!snapshotVersionsById.has(env.snapshotId)) {
        snapshotVersionsById.set(env.snapshotId, env.snapshotVersion);
      } else if (snapshotVersionsById.get(env.snapshotId) !== env.snapshotVersion) {
        crossSourceConflictedSnapshotIds.add(env.snapshotId);
      }
    }
  }

  const tasksInspection = buildSourceInspection(
    request.tasksSource,
    evalEpoch,
    request.maxFreshnessAgeSecondsPolicy,
    crossSourceConflictedSnapshotIds,
  );
  const exceptionsInspection = buildSourceInspection(
    request.exceptionsSource,
    evalEpoch,
    request.maxFreshnessAgeSecondsPolicy,
    crossSourceConflictedSnapshotIds,
  );
  const quantitiesInspection = buildSourceInspection(
    request.quantitiesSource,
    evalEpoch,
    request.maxFreshnessAgeSecondsPolicy,
    crossSourceConflictedSnapshotIds,
  );

  // 5. Fail-closed record-level validation (even for partial/stale records present)
  if (request.tasksSource.records !== null) {
    const taskCheck = validateTaskRecords(request.tasksSource.records, tc.tenantId, requestedSet);
    if (!taskCheck.ok) {
      return fail(taskCheck.code, taskCheck.reason, requestedUnique);
    }
  }
  if (request.exceptionsSource.records !== null) {
    const excCheck = validateExceptionRecords(
      request.exceptionsSource.records,
      tc.tenantId,
      requestedSet,
    );
    if (!excCheck.ok) {
      return fail(excCheck.code, excCheck.reason, requestedUnique);
    }
  }
  let bucketTotals: AggregatedBuckets | null = null;
  if (request.quantitiesSource.records !== null) {
    const qtyCheck = validateAndAggregateBuckets(
      request.quantitiesSource.records,
      tc.tenantId,
      requestedSet,
    );
    if (!qtyCheck.ok) {
      return fail(qtyCheck.code, qtyCheck.reason, requestedUnique);
    }
    bucketTotals = qtyCheck.totals;
  }

  // 6. Compute Operational Overview & Performance (strictly from verified tasks source)
  let overview: OperationalOverviewMetrics;
  let performance: OperationalPerformanceMetrics;

  if (tasksInspection.metricStatus !== 'verified' || request.tasksSource.records === null) {
    const reason = unavailableMetricReason(
      tasksInspection.metricStatus,
      request.tasksSource.sourceId,
    );
    overview = buildUnavailableOverview(tasksInspection.metricStatus, reason);
    performance = buildUnavailablePerformance(tasksInspection.metricStatus, reason, 0);
  } else {
    const tasks = request.tasksSource.records;
    const byKind: Record<WarehouseTaskKind, number> = {
      [WarehouseTaskKind.Putaway]: 0,
      [WarehouseTaskKind.Pick]: 0,
      [WarehouseTaskKind.Pack]: 0,
      [WarehouseTaskKind.CycleCount]: 0,
      [WarehouseTaskKind.TransferMove]: 0,
      [WarehouseTaskKind.Inspection]: 0,
    };
    const byStatus: Record<WarehouseTaskStatus, number> = {
      [WarehouseTaskStatus.Open]: 0,
      [WarehouseTaskStatus.Assigned]: 0,
      [WarehouseTaskStatus.InProgress]: 0,
      [WarehouseTaskStatus.Blocked]: 0,
      [WarehouseTaskStatus.Completed]: 0,
      [WarehouseTaskStatus.Cancelled]: 0,
    };
    const workloadByWh: Record<string, number> = {};
    for (const whId of requestedUnique) {
      workloadByWh[whId] = 0;
    }

    let pendingCount = 0;
    let blockedCount = 0;
    let conflictedCount = 0;
    let overdueCount = 0;
    let completedCount = 0;
    let backlogCount = 0;
    let excludedInvalidTimestampCount = 0;

    let openAgeSumSeconds = 0n;
    let openAgeValidCount = 0n;
    let processingSumSeconds = 0n;
    let processingValidCount = 0n;

    for (const task of tasks) {
      byKind[task.taskKind] += 1;
      byStatus[task.status] += 1;
      const isTerminal = WAREHOUSE_TASK_TERMINALS.has(task.status);

      if (
        task.status === WarehouseTaskStatus.Open ||
        task.status === WarehouseTaskStatus.Assigned
      ) {
        pendingCount += 1;
      }
      if (task.status === WarehouseTaskStatus.Blocked) {
        blockedCount += 1;
      }
      if (
        task.isConflicted ||
        task.offlineSyncStatus === 'conflicted' ||
        task.offlineSyncStatus === 'reconciliation_required'
      ) {
        conflictedCount += 1;
      }

      if (!isTerminal) {
        backlogCount += 1;
        workloadByWh[task.warehouseId] += 1;

        if (task.createdAtUtc === null) {
          excludedInvalidTimestampCount += 1;
        } else {
          const createdEpoch = parseIsoUtcEpochSeconds(task.createdAtUtc);
          if (createdEpoch === null || createdEpoch > evalEpoch) {
            excludedInvalidTimestampCount += 1;
          } else {
            openAgeSumSeconds += BigInt(evalEpoch - createdEpoch);
            openAgeValidCount += 1n;
          }
        }

        if (task.dueAtUtc !== null) {
          const dueEpoch = parseIsoUtcEpochSeconds(task.dueAtUtc);
          if (dueEpoch === null) {
            excludedInvalidTimestampCount += 1;
          } else if (dueEpoch < evalEpoch) {
            overdueCount += 1;
          }
        }
      } else if (task.status === WarehouseTaskStatus.Completed) {
        completedCount += 1;
        if (task.startedAtUtc === null || task.completedAtUtc === null) {
          excludedInvalidTimestampCount += 1;
        } else {
          const startEpoch = parseIsoUtcEpochSeconds(task.startedAtUtc);
          const completeEpoch = parseIsoUtcEpochSeconds(task.completedAtUtc);
          if (startEpoch === null || completeEpoch === null || completeEpoch < startEpoch) {
            excludedInvalidTimestampCount += 1;
          } else {
            processingSumSeconds += BigInt(completeEpoch - startEpoch);
            processingValidCount += 1n;
          }
        }
      }
    }

    const activeByKind = (kind: WarehouseTaskKind): number =>
      tasks.reduce(
        (acc, t) =>
          t.taskKind === kind && !WAREHOUSE_TASK_TERMINALS.has(t.status) ? acc + 1 : acc,
        0,
      );

    overview = {
      tasksByWorkflowKind: metricValue('verified', byKind),
      tasksByStatus: metricValue('verified', byStatus),
      receivingWorkloadCount: metricValue('verified', activeByKind(WarehouseTaskKind.Inspection)),
      putawayWorkloadCount: metricValue('verified', activeByKind(WarehouseTaskKind.Putaway)),
      pickingWorkloadCount: metricValue('verified', activeByKind(WarehouseTaskKind.Pick)),
      packingDispatchWorkloadCount: metricValue('verified', activeByKind(WarehouseTaskKind.Pack)),
      transferWorkloadCount: metricValue('verified', activeByKind(WarehouseTaskKind.TransferMove)),
      cycleCountWorkloadCount: metricValue('verified', activeByKind(WarehouseTaskKind.CycleCount)),
      pendingCount: metricValue('verified', pendingCount),
      blockedCount: metricValue('verified', blockedCount),
      conflictedCount: metricValue('verified', conflictedCount),
      overdueCount: metricValue('verified', overdueCount),
    };

    const totalTasks = BigInt(tasks.length);
    const completionRateBps: MetricValue<number> =
      totalTasks === 0n
        ? nullMetric('verified', 'No tasks present; completion rate is undefined (not 0%).')
        : metricValue('verified', Number((BigInt(completedCount) * 10_000n) / totalTasks));

    const avgOpenAge: MetricValue<number> =
      openAgeValidCount === 0n
        ? nullMetric('verified', 'No open tasks with valid creation timestamps.')
        : metricValue('verified', Number(openAgeSumSeconds / openAgeValidCount));

    const avgProcDuration: MetricValue<number> =
      processingValidCount === 0n
        ? nullMetric('verified', 'No completed tasks with valid start/completion timestamps.')
        : metricValue('verified', Number(processingSumSeconds / processingValidCount));

    performance = {
      completedTaskCount: metricValue('verified', completedCount),
      backlogTaskCount: metricValue('verified', backlogCount),
      completionRateBasisPoints: completionRateBps,
      averageOpenTaskAgeSeconds: avgOpenAge,
      averageProcessingDurationSeconds: avgProcDuration,
      excludedInvalidTimestampCount,
      workloadByWarehouse: metricValue('verified', workloadByWh),
    };
  }

  // 7. Compute Exception Visibility (exception counts + non-overlapping BigInt buckets)
  let expiryAlertsCount: MetricValue<number>;
  let quarantinedExceptionsCount: MetricValue<number>;
  let damagedExceptionsCount: MetricValue<number>;
  let recallExceptionsCount: MetricValue<number>;
  let cycleCountDiscrepanciesCount: MetricValue<number>;
  let unresolvedReconciliationCount: MetricValue<number>;

  if (
    exceptionsInspection.metricStatus !== 'verified' ||
    request.exceptionsSource.records === null
  ) {
    const reason = unavailableMetricReason(
      exceptionsInspection.metricStatus,
      request.exceptionsSource.sourceId,
    );
    expiryAlertsCount = nullMetric(exceptionsInspection.metricStatus, reason);
    quarantinedExceptionsCount = nullMetric(exceptionsInspection.metricStatus, reason);
    damagedExceptionsCount = nullMetric(exceptionsInspection.metricStatus, reason);
    recallExceptionsCount = nullMetric(exceptionsInspection.metricStatus, reason);
    cycleCountDiscrepanciesCount = nullMetric(exceptionsInspection.metricStatus, reason);
    unresolvedReconciliationCount = nullMetric(exceptionsInspection.metricStatus, reason);
  } else {
    let expiry = 0;
    let quarantined = 0;
    let damaged = 0;
    let recall = 0;
    let variance = 0;
    let reconciliation = 0;
    for (const exc of request.exceptionsSource.records) {
      if (exc.resolved) continue;
      switch (exc.category) {
        case 'batch_expiry_alert':
          expiry += 1;
          break;
        case 'quarantined_stock':
          quarantined += 1;
          break;
        case 'damaged_stock':
          damaged += 1;
          break;
        case 'recall_exception':
          recall += 1;
          break;
        case 'cycle_count_discrepancy':
          variance += 1;
          break;
        case 'reconciliation_unresolved':
          reconciliation += 1;
          break;
      }
    }
    expiryAlertsCount = metricValue('verified', expiry);
    quarantinedExceptionsCount = metricValue('verified', quarantined);
    damagedExceptionsCount = metricValue('verified', damaged);
    recallExceptionsCount = metricValue('verified', recall);
    cycleCountDiscrepanciesCount = metricValue('verified', variance);
    unresolvedReconciliationCount = metricValue('verified', reconciliation);
  }

  let reservedQtyScaled: MetricValue<string>;
  let allocatedQtyScaled: MetricValue<string>;
  let pickedQtyScaled: MetricValue<string>;
  let stagedQtyScaled: MetricValue<string>;
  let inTransitQtyScaled: MetricValue<string>;
  let quarantinedQtyScaled: MetricValue<string>;
  let damagedQtyScaled: MetricValue<string>;

  if (quantitiesInspection.metricStatus !== 'verified' || bucketTotals === null) {
    const reason = unavailableMetricReason(
      quantitiesInspection.metricStatus,
      request.quantitiesSource.sourceId,
    );
    reservedQtyScaled = nullMetric(quantitiesInspection.metricStatus, reason);
    allocatedQtyScaled = nullMetric(quantitiesInspection.metricStatus, reason);
    pickedQtyScaled = nullMetric(quantitiesInspection.metricStatus, reason);
    stagedQtyScaled = nullMetric(quantitiesInspection.metricStatus, reason);
    inTransitQtyScaled = nullMetric(quantitiesInspection.metricStatus, reason);
    quarantinedQtyScaled = nullMetric(quantitiesInspection.metricStatus, reason);
    damagedQtyScaled = nullMetric(quantitiesInspection.metricStatus, reason);
  } else {
    reservedQtyScaled = metricValue('verified', bucketTotals.reservedQtyScaled.toString());
    allocatedQtyScaled = metricValue('verified', bucketTotals.allocatedQtyScaled.toString());
    pickedQtyScaled = metricValue('verified', bucketTotals.pickedQtyScaled.toString());
    stagedQtyScaled = metricValue('verified', bucketTotals.stagedQtyScaled.toString());
    inTransitQtyScaled = metricValue('verified', bucketTotals.inTransitQtyScaled.toString());
    quarantinedQtyScaled = metricValue('verified', bucketTotals.quarantinedQtyScaled.toString());
    damagedQtyScaled = metricValue('verified', bucketTotals.damagedQtyScaled.toString());
  }

  const exceptions: ExceptionVisibilityMetrics = {
    expiryAlertsCount,
    quarantinedExceptionsCount,
    damagedExceptionsCount,
    recallExceptionsCount,
    cycleCountDiscrepanciesCount,
    unresolvedReconciliationCount,
    reservedQtyScaled,
    allocatedQtyScaled,
    pickedQtyScaled,
    stagedQtyScaled,
    inTransitQtyScaled,
    quarantinedQtyScaled,
    damagedQtyScaled,
  };

  return deepFreeze({
    ok: true,
    code: null,
    reason: 'Read-only command centre snapshot computed deterministically.',
    contractVersion: WAREHOUSE_COMMAND_CENTRE_CONTRACT_VERSION,
    evaluationTimeUtc: request.evaluationTimeUtc,
    authorizedWarehouseIds: requestedUnique,
    overview,
    exceptions,
    performance,
    dataQuality: [
      tasksInspection.report,
      exceptionsInspection.report,
      quantitiesInspection.report,
    ],
    isReadOnly: true,
    derivesAuthoritativeStockBalances: false,
    mutatesStockLedger: false,
    mutatesReservations: false,
    mutatesDemand: false,
    mutatesWorkflowState: false,
    liveDatabaseBacked: false,
    warehousePostingEnabled: false,
  });
}

export function inspectCommandCentreReadiness(): CommandCentreReadinessSnapshot {
  return deepFreeze({
    contractVersion: WAREHOUSE_COMMAND_CENTRE_CONTRACT_VERSION,
    nonClaims: WAREHOUSE_COMMAND_CENTRE_NON_CLAIMS,
    unresolvedPolicies: UNRESOLVED_COMMAND_CENTRE_POLICY_DECISIONS,
    openBlockers: [...WAREHOUSE_RELIABILITY_BLOCKERS],
  });
}
