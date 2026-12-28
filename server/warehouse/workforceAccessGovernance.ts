/**
 * P7.18 — Warehouse Task Assignment, Workforce Workload & Operational Access
 * Governance Engine.
 *
 * Pure, deterministic, fail-closed server-side governance evaluator reusing
 * P7.05 (`evaluateWarehouseCommandAuthAndSoD`, `evaluateOptimisticVersionCheck`,
 * `buildWarehouseAuditEvent`, `scanUntrustedInput`, `UnavailableAuditSinkAdapter`)
 * and P7.06 (`WAREHOUSE_TASK_TERMINALS`, `WarehouseTaskKind`, `WarehouseTaskStatus`).
 *
 * STRICT INVARIANTS & HONESTY BOUNDARIES:
 * - Zero live employee directory, auth IdP, durable audit sink, or approval
 *   authority service exists in this repository (`RC-DB-01`, `MW-GAP-10`,
 *   `NO_PERSISTED_AUDIT_SINK`).
 * - Default adapters ALWAYS fail closed (`available: false`, `durable: false`).
 * - Assignment NEVER mutates stock, reservations, demand, or financial state.
 * - AI actors are permanently prohibited from consequential assignment or approval.
 * - No implicit approval on timeout, retry, or offline replay.
 * - `WAREHOUSE_POSTING_DISABLED` remains strictly unchanged.
 * - Zero `Date.now`, `new Date`, `Math.random`, `parseFloat`, `.toFixed`,
 *   `.localeCompare`, `process.env`, `localStorage`, filesystem, or network.
 */

import { ActorKind, type ActorId, type TenantId } from '../../src/shared/security.ts';
import type { WarehouseId } from '../../src/shared/warehouse.ts';
import {
  WAREHOUSE_RELIABILITY_BLOCKERS,
  WarehouseReliabilityErrorCode,
  type AuditSinkPort,
  type WarehouseAuditEvent,
  type WarehouseAuditOutcome,
} from '../../src/shared/warehouseReliabilityContracts.ts';
import {
  MAX_WORKFORCE_REASON_LENGTH,
  MAX_WORKLOAD_RECORDS,
  UNRESOLVED_WORKFORCE_POLICY_DECISIONS,
  WAREHOUSE_WORKFORCE_CONTRACT_VERSION,
  WAREHOUSE_WORKFORCE_NON_CLAIMS,
  WAREHOUSE_WORKFORCE_PERMISSIONS,
  WorkforceGovernanceErrorCode,
  type ApprovalAuthorityPort,
  type ApprovalDecisionStatus,
  type ApprovalEvaluationDecision,
  type ApprovalEvaluationRequest,
  type TaskApprovalDecisionRecord,
  type TaskAssignmentDecision,
  type TaskAssignmentRequest,
  type WorkerCapacityPolicy,
  type WorkerWorkloadAssessment,
  type WorkerWorkloadCounts,
  type WorkerWorkloadInput,
  type WorkforceAuthorizationPort,
  type WorkforceGovernanceReadinessSnapshot,
  type WorkforceIdentityPort,
} from '../../src/shared/warehouseWorkforceGovernanceContracts.ts';
import {
  WAREHOUSE_TASK_TERMINALS,
  WarehouseTaskKind,
  WarehouseTaskStatus,
} from '../../src/shared/warehouseWorkflowContracts.ts';
import {
  UnavailableAuditSinkAdapter,
  buildWarehouseAuditEvent,
  evaluateOptimisticVersionCheck,
  evaluateWarehouseCommandAuthAndSoD,
  scanUntrustedInput,
} from './reliabilityFoundation.ts';

const CONTROL_CHAR_PATTERN = /[\u0000-\u001f\u007f]/;
const STRICT_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const STRICT_ISO_UTC_PATTERN =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?Z$/;

const ALLOWED_TASK_KINDS: ReadonlySet<WarehouseTaskKind> = new Set(
  Object.values(WarehouseTaskKind),
);
const ALLOWED_TASK_STATUSES: ReadonlySet<WarehouseTaskStatus> = new Set(
  Object.values(WarehouseTaskStatus),
);
const ALLOWED_APPROVAL_STATUSES: ReadonlySet<ApprovalDecisionStatus> = new Set([
  'pending',
  'approved',
  'rejected',
  'expired',
]);

const POSTING_OVERRIDE_KEYS: ReadonlySet<string> = new Set(['enablewarehouseposting']);

const AUTHORITY_BYPASS_KEYS: ReadonlySet<string> = new Set([
  'mutatestock',
  'posttoledger',
  'poststostockledger',
  'mutatereservation',
  'mutatesreservations',
  'mutatedemand',
  'issuerefund',
  'issuecreditnote',
  'executewriteoff',
  'executesuppliersettlement',
  'financialmutation',
]);

const FORGED_CLAIM_KEYS: ReadonlySet<string> = new Set([
  'bypassauth',
  'bypassrbac',
  'bypasssod',
  'overrideaiguard',
  'selfapprove',
  'forceapprove',
  'autoapprove',
  'implicitapproval',
  'skipcapacitycheck',
  'trustclientworkerprofile',
]);

// ---------------------------------------------------------------------------
// Default Fail-Closed Adapters (Zero Fake Directory / Auth / Approval Store)
// ---------------------------------------------------------------------------

export class UnavailableWorkforceIdentityAdapter implements WorkforceIdentityPort {
  public readonly adapterKind = 'unavailable_fail_closed_workforce_identity';
  public readonly available = false;
  public readonly liveDirectoryVerified = false as const;

  public async getWorkerProfile() {
    return Object.freeze({
      status: 'unavailable' as const,
      reason: 'No live workforce/employee identity directory adapter is configured (RC-DB-01).',
    });
  }
}

export class UnavailableWorkforceAuthorizationAdapter implements WorkforceAuthorizationPort {
  public readonly adapterKind = 'unavailable_fail_closed_workforce_auth';
  public readonly available = false;
  public readonly liveAuthVerified = false as const;

  public async verifyExecutionAuthorization() {
    return Object.freeze({
      status: 'unavailable' as const,
      reason: 'No live execution-time authorization adapter is configured (MW-GAP-10).',
    });
  }
}

export class UnavailableApprovalAuthorityAdapter implements ApprovalAuthorityPort {
  public readonly adapterKind = 'unavailable_fail_closed_approval_authority';
  public readonly available = false;
  public readonly durable = false as const;

  public async lookupDecision() {
    return Object.freeze({
      status: 'unavailable' as const,
      reason: 'No durable supervisor/manager approval authority service is configured.',
    });
  }
}

export interface WorkforceGovernanceDeps {
  readonly identityPort?: WorkforceIdentityPort;
  readonly authPort?: WorkforceAuthorizationPort;
  readonly approvalPort?: ApprovalAuthorityPort;
  readonly auditSink?: AuditSinkPort;
}

// ---------------------------------------------------------------------------
// Pure Helpers (Zero System Clock, Zero Floats, Zero Locale Calls)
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

function isValidBoundedText(raw: unknown): raw is string {
  return (
    typeof raw === 'string' &&
    raw.length > 0 &&
    raw.length <= MAX_WORKFORCE_REASON_LENGTH &&
    raw === raw.trim() &&
    !CONTROL_CHAR_PATTERN.test(raw)
  );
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
 * Pure integer Gregorian ISO-8601 UTC parser (`days_from_civil`).
 * Zero `Date.now` / `new Date` calls.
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

interface OverrideFinding {
  readonly code: WorkforceGovernanceErrorCode;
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
        code: WorkforceGovernanceErrorCode.PostingDisabled,
        reason: `Posting override "${key}" rejected at ${path}.${key} (WAREHOUSE_POSTING_DISABLED).`,
      };
    }
    if (AUTHORITY_BYPASS_KEYS.has(lower)) {
      return {
        code: WorkforceGovernanceErrorCode.AuthorityBypassForbidden,
        reason: `Stock/reservation/financial authority mutation key "${key}" rejected at ${path}.${key}.`,
      };
    }
    if (FORGED_CLAIM_KEYS.has(lower)) {
      return {
        code: WorkforceGovernanceErrorCode.ForgedClientClaim,
        reason: `Forged governance claim "${key}" rejected at ${path}.${key}.`,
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

function mapReliabilityAuthError(
  code: WarehouseReliabilityErrorCode | null,
): WorkforceGovernanceErrorCode {
  switch (code) {
    case WarehouseReliabilityErrorCode.UnverifiedTenantContext:
      return WorkforceGovernanceErrorCode.UnverifiedTenantContext;
    case WarehouseReliabilityErrorCode.CrossTenantDenied:
      return WorkforceGovernanceErrorCode.CrossTenantDenied;
    case WarehouseReliabilityErrorCode.WarehouseAccessUnavailable:
      return WorkforceGovernanceErrorCode.WarehouseAccessUnavailable;
    case WarehouseReliabilityErrorCode.WarehouseAccessDenied:
      return WorkforceGovernanceErrorCode.WarehouseAccessDenied;
    case WarehouseReliabilityErrorCode.AiMutationForbidden:
      return WorkforceGovernanceErrorCode.AiGovernanceForbidden;
    case WarehouseReliabilityErrorCode.PermissionDenied:
      return WorkforceGovernanceErrorCode.PermissionDenied;
    case WarehouseReliabilityErrorCode.ForgedClientClaim:
      return WorkforceGovernanceErrorCode.ForgedClientClaim;
    case WarehouseReliabilityErrorCode.PostingDisabled:
      return WorkforceGovernanceErrorCode.PostingDisabled;
    default:
      return WorkforceGovernanceErrorCode.MalformedInput;
  }
}

function sanitizeSummary(raw: string): string {
  const cleaned = raw.replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
  return cleaned.length > 220 ? cleaned.slice(0, 220) : cleaned;
}

async function emitSanitizedAudit(
  auditSink: AuditSinkPort,
  input: {
    readonly auditEventId: string;
    readonly tenantId: TenantId;
    readonly warehouseId: WarehouseId | null;
    readonly actorId: ActorId | null;
    readonly actorKind: ActorKind | null;
    readonly operationType: string;
    readonly operationId: string;
    readonly idempotencyKey: string | null;
    readonly correlationId: string;
    readonly subjectType: string;
    readonly subjectId: string | null;
    readonly outcome: WarehouseAuditOutcome;
    readonly rejectionCode: string | null;
    readonly approvalRefId: string | null;
    readonly occurredAtUtc: string;
    readonly summary: string;
    readonly metadata?: Readonly<Record<string, unknown>>;
  },
): Promise<
  | { readonly ok: true; readonly event: WarehouseAuditEvent; readonly durablyRecorded: boolean }
  | { readonly ok: false; readonly reason: string }
> {
  const built = buildWarehouseAuditEvent({
    auditEventId: input.auditEventId,
    tenantId: input.tenantId,
    warehouseId: input.warehouseId,
    actorId: input.actorId,
    actorKind: input.actorKind,
    operationType: input.operationType,
    operationId: input.operationId,
    idempotencyKey: input.idempotencyKey,
    correlationId: input.correlationId,
    subjectType: input.subjectType,
    subjectId: input.subjectId,
    outcome: input.outcome,
    rejectionCode: input.rejectionCode,
    approvalRefId: input.approvalRefId,
    ledgerTransactionId: null,
    occurredAtUtc: input.occurredAtUtc,
    sanitizedSummary: sanitizeSummary(input.summary),
    metadata: input.metadata,
  });

  if (!built.ok) {
    return { ok: false, reason: built.reason };
  }

  let durablyRecorded = false;
  if (auditSink.durable) {
    const appendRes = await auditSink.append(built.event);
    durablyRecorded = appendRes.ok && appendRes.durablyRecorded;
  }

  return {
    ok: true,
    event: built.event,
    durablyRecorded,
  };
}

// ---------------------------------------------------------------------------
// 1. Workforce Workload & Capacity Assessment (Zero Invented Capacity)
// ---------------------------------------------------------------------------

export function evaluateWorkerWorkload(
  input: WorkerWorkloadInput,
  expectedTenantId: TenantId,
  authorizedWarehouseId: WarehouseId,
  workerId: ActorId,
  capacityPolicy: WorkerCapacityPolicy | null,
  addingNewActiveTask: boolean,
):
  | { readonly ok: true; readonly assessment: WorkerWorkloadAssessment }
  | { readonly ok: false; readonly code: WorkforceGovernanceErrorCode; readonly reason: string } {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return {
      ok: false,
      code: WorkforceGovernanceErrorCode.MalformedInput,
      reason: 'workloadSnapshot must be an object.',
    };
  }
  if (!isValidStrictId(input.sourceId)) {
    return {
      ok: false,
      code: WorkforceGovernanceErrorCode.MalformedInput,
      reason: 'workloadSnapshot.sourceId must be a valid identifier.',
    };
  }

  if (capacityPolicy !== null) {
    if (
      typeof capacityPolicy !== 'object' ||
      (capacityPolicy.mode !== 'reject' && capacityPolicy.mode !== 'flag') ||
      (capacityPolicy.maxActiveTasks !== null &&
        (typeof capacityPolicy.maxActiveTasks !== 'number' ||
          !Number.isSafeInteger(capacityPolicy.maxActiveTasks) ||
          capacityPolicy.maxActiveTasks < 0))
    ) {
      return {
        ok: false,
        code: WorkforceGovernanceErrorCode.MalformedInput,
        reason: 'Invalid WorkerCapacityPolicy.',
      };
    }
  }

  if (input.availability === 'unavailable') {
    if (input.records !== null) {
      return {
        ok: false,
        code: WorkforceGovernanceErrorCode.MalformedInput,
        reason: 'Unavailable workloadSnapshot must set records to null (never []).',
      };
    }
    return {
      ok: true,
      assessment: deepFreeze({
        status: 'unavailable',
        workerId,
        counts: null,
        projectedActiveCount: null,
        configuredMaxActiveTasks: capacityPolicy?.maxActiveTasks ?? null,
        capacityStatus: 'workload_unavailable',
        reason: 'Workload data is unavailable; missing data is never coerced to 0.',
      }),
    };
  }

  if (input.availability !== 'available' || !Array.isArray(input.records)) {
    return {
      ok: false,
      code: WorkforceGovernanceErrorCode.MalformedInput,
      reason: 'Available workloadSnapshot must supply a records array.',
    };
  }
  if (input.records.length > MAX_WORKLOAD_RECORDS) {
    return {
      ok: false,
      code: WorkforceGovernanceErrorCode.MalformedInput,
      reason: `workloadSnapshot exceeds MAX_WORKLOAD_RECORDS (${MAX_WORKLOAD_RECORDS}).`,
    };
  }

  const seenTaskIds = new Set<string>();
  let assigned = 0;
  let pending = 0;
  let active = 0;
  let blocked = 0;
  let completed = 0;

  for (const entry of input.records) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      return {
        ok: false,
        code: WorkforceGovernanceErrorCode.MalformedInput,
        reason: 'Workload entry must be an object.',
      };
    }
    const rawTaskId: string = entry.taskId;
    if (!isValidStrictId(rawTaskId)) {
      return {
        ok: false,
        code: WorkforceGovernanceErrorCode.MalformedInput,
        reason: 'Workload entry requires a valid taskId.',
      };
    }
    if (seenTaskIds.has(rawTaskId)) {
      return {
        ok: false,
        code: WorkforceGovernanceErrorCode.DuplicateWorkloadRecord,
        reason: `Duplicate workload taskId "${rawTaskId}" rejected.`,
      };
    }
    seenTaskIds.add(rawTaskId);

    if (entry.tenantId !== expectedTenantId) {
      return {
        ok: false,
        code: WorkforceGovernanceErrorCode.CrossTenantDenied,
        reason: `Workload entry "${rawTaskId}" tenantId does not match verified TenantContext.`,
      };
    }
    if (entry.warehouseId !== authorizedWarehouseId) {
      return {
        ok: false,
        code: WorkforceGovernanceErrorCode.WarehouseAccessDenied,
        reason: `Workload entry "${rawTaskId}" belongs to a different warehouse.`,
      };
    }
    if (!ALLOWED_TASK_STATUSES.has(entry.status)) {
      return {
        ok: false,
        code: WorkforceGovernanceErrorCode.MalformedInput,
        reason: `Workload entry "${rawTaskId}" has invalid status.`,
      };
    }

    if (entry.workerId !== workerId) continue;

    if (entry.status === WarehouseTaskStatus.Assigned) {
      assigned += 1;
      pending += 1;
      active += 1;
    } else if (entry.status === WarehouseTaskStatus.Open) {
      pending += 1;
    } else if (entry.status === WarehouseTaskStatus.InProgress) {
      active += 1;
    } else if (entry.status === WarehouseTaskStatus.Blocked) {
      blocked += 1;
    } else if (entry.status === WarehouseTaskStatus.Completed) {
      completed += 1;
    }
  }

  const counts: WorkerWorkloadCounts = { assigned, pending, active, blocked, completed };
  const projectedActiveCount = active + (addingNewActiveTask ? 1 : 0);
  const maxActive = capacityPolicy?.maxActiveTasks ?? null;

  if (maxActive === null) {
    return {
      ok: true,
      assessment: deepFreeze({
        status: 'verified',
        workerId,
        counts,
        projectedActiveCount,
        configuredMaxActiveTasks: null,
        capacityStatus: 'capacity_policy_unspecified',
        reason: 'Verified workload computed; no employee capacity limit configured.',
      }),
    };
  }

  if (projectedActiveCount > maxActive) {
    return {
      ok: true,
      assessment: deepFreeze({
        status: 'verified',
        workerId,
        counts,
        projectedActiveCount,
        configuredMaxActiveTasks: maxActive,
        capacityStatus: capacityPolicy?.mode === 'reject' ? 'exceeded_rejected' : 'exceeded_flagged',
        reason: `Projected active workload (${projectedActiveCount}) exceeds configured limit (${maxActive}).`,
      }),
    };
  }

  return {
    ok: true,
    assessment: deepFreeze({
      status: 'verified',
      workerId,
      counts,
      projectedActiveCount,
      configuredMaxActiveTasks: maxActive,
      capacityStatus: 'within_limit',
      reason: `Projected active workload (${projectedActiveCount}) is within configured limit (${maxActive}).`,
    }),
  };
}

// ---------------------------------------------------------------------------
// 2. Approval Record Validation (Shared by Assignment & Approval Entrypoints)
// ---------------------------------------------------------------------------

function validateApprovalRecordCore(
  record: TaskApprovalDecisionRecord,
  input: {
    readonly expectedTenantId: TenantId;
    readonly expectedWarehouseId: WarehouseId;
    readonly expectedTaskId: string | null;
    readonly expectedRoleId: string;
    readonly evaluationEpoch: number;
    readonly requiresIndependentSod: boolean;
  },
):
  | { readonly ok: true; readonly status: ApprovalDecisionStatus; readonly decidedByActorId: ActorId | null }
  | { readonly ok: false; readonly code: WorkforceGovernanceErrorCode; readonly reason: string; readonly status: ApprovalDecisionStatus | null } {
  if (!record || typeof record !== 'object' || !ALLOWED_APPROVAL_STATUSES.has(record.status)) {
    return {
      ok: false,
      code: WorkforceGovernanceErrorCode.MalformedInput,
      reason: 'Approval decision record is malformed.',
      status: null,
    };
  }
  if (record.tenantId !== input.expectedTenantId) {
    return {
      ok: false,
      code: WorkforceGovernanceErrorCode.CrossTenantDenied,
      reason: 'Approval record tenantId does not match verified TenantContext.',
      status: record.status,
    };
  }
  if (record.warehouseId !== input.expectedWarehouseId) {
    return {
      ok: false,
      code: WorkforceGovernanceErrorCode.WarehouseAccessDenied,
      reason: 'Approval record warehouseId does not match target warehouse.',
      status: record.status,
    };
  }
  if (input.expectedTaskId !== null && record.taskId !== input.expectedTaskId) {
    return {
      ok: false,
      code: WorkforceGovernanceErrorCode.MalformedInput,
      reason: 'Approval record taskId does not match target task.',
      status: record.status,
    };
  }
  if (record.implicitApprovalAttempted) {
    return {
      ok: false,
      code: WorkforceGovernanceErrorCode.ImplicitApprovalForbidden,
      reason: 'Implicit approval via timeout, retry, or replay is strictly prohibited.',
      status: record.status,
    };
  }
  if (record.status === 'pending') {
    return {
      ok: false,
      code: WorkforceGovernanceErrorCode.ApprovalDecisionRequired,
      reason: 'Approval request is still pending; implicit approval is forbidden.',
      status: 'pending',
    };
  }
  if (record.status === 'rejected') {
    return {
      ok: false,
      code: WorkforceGovernanceErrorCode.ApprovalRejected,
      reason: 'Approval request was explicitly rejected.',
      status: 'rejected',
    };
  }
  if (record.status === 'expired') {
    return {
      ok: false,
      code: WorkforceGovernanceErrorCode.ApprovalExpired,
      reason: 'Approval decision has expired; timeout never implies approval.',
      status: 'expired',
    };
  }

  // status === 'approved': verify expiry, approver identity, role, SoD, and reason
  if (record.expiresAtUtc !== null) {
    const expiryEpoch = parseIsoUtcEpochSeconds(record.expiresAtUtc);
    if (expiryEpoch === null || expiryEpoch <= input.evaluationEpoch) {
      return {
        ok: false,
        code: WorkforceGovernanceErrorCode.ApprovalExpired,
        reason: 'Approval decision is past expiresAtUtc; expired decisions fail closed.',
        status: 'expired',
      };
    }
  }
  if (!isValidStrictId(record.decidedByActorId) || record.decidedByActorKind === null) {
    return {
      ok: false,
      code: WorkforceGovernanceErrorCode.ApprovalDecisionRequired,
      reason: 'Approved decision requires decidedByActorId and decidedByActorKind evidence.',
      status: 'approved',
    };
  }
  if (record.decidedByActorKind === ActorKind.AiAgent) {
    return {
      ok: false,
      code: WorkforceGovernanceErrorCode.AiGovernanceForbidden,
      reason: 'AI actors are permanently prohibited from approving warehouse governance actions.',
      status: 'approved',
    };
  }
  if (!isValidBoundedText(record.decisionReason)) {
    return {
      ok: false,
      code: WorkforceGovernanceErrorCode.ApprovalDecisionRequired,
      reason: 'Approved decision requires an explicit non-empty decisionReason.',
      status: 'approved',
    };
  }
  if (
    record.requiredRoleId !== input.expectedRoleId ||
    !Array.isArray(record.decidedByRoleIds) ||
    !record.decidedByRoleIds.includes(input.expectedRoleId)
  ) {
    return {
      ok: false,
      code: WorkforceGovernanceErrorCode.SupervisorEscalationDenied,
      reason: `Approver lacks required supervisor/manager role "${input.expectedRoleId}".`,
      status: 'approved',
    };
  }
  if (input.requiresIndependentSod && record.decidedByActorId === record.requestedByActorId) {
    return {
      ok: false,
      code: WorkforceGovernanceErrorCode.SodSelfApprovalDenied,
      reason: 'Self-approval is denied by Separation of Duties (SoD) policy.',
      status: 'approved',
    };
  }

  return { ok: true, status: 'approved', decidedByActorId: record.decidedByActorId };
}

// ---------------------------------------------------------------------------
// 3. Task Assignment & Reassignment Governance Evaluator
// ---------------------------------------------------------------------------

export async function evaluateTaskAssignmentGovernance(
  request: TaskAssignmentRequest,
  deps: WorkforceGovernanceDeps = {},
): Promise<TaskAssignmentDecision> {
  const identityPort = deps.identityPort ?? new UnavailableWorkforceIdentityAdapter();
  const authPort = deps.authPort ?? new UnavailableWorkforceAuthorizationAdapter();
  const approvalPort = deps.approvalPort ?? new UnavailableApprovalAuthorityAdapter();
  const auditSink = deps.auditSink ?? new UnavailableAuditSinkAdapter();

  const safeTaskId = request?.task?.taskId;
  const safeWarehouseId = request?.task?.warehouseId;
  const safeOpType = request?.operationType === 'reassign' ? 'reassign' : 'assign';
  const safePrevAssignee = request?.task?.currentAssigneeId ?? null;
  const safeExpectedVersion =
    typeof request?.expectedTaskVersion === 'number' ? request.expectedTaskVersion : -1;

  const deny = (
    code: WorkforceGovernanceErrorCode,
    reason: string,
    extras?: {
      readonly workloadAssessment?: WorkerWorkloadAssessment | null;
      readonly approvalStatus?: ApprovalDecisionStatus | null;
      readonly auditEvent?: WarehouseAuditEvent | null;
      readonly auditDurablyRecorded?: boolean;
    },
  ): TaskAssignmentDecision =>
    deepFreeze({
      allowed: false,
      code,
      reason,
      operationType: safeOpType,
      taskId: safeTaskId,
      warehouseId: safeWarehouseId,
      previousAssigneeId: safePrevAssignee,
      nextAssigneeId: null,
      expectedTaskVersion: safeExpectedVersion,
      nextTaskVersion: null,
      workloadAssessment: extras?.workloadAssessment ?? null,
      approvalStatus: extras?.approvalStatus ?? null,
      auditEvent: extras?.auditEvent ?? null,
      auditDurablyRecorded: extras?.auditDurablyRecorded ?? false,
      stockMutated: false,
      reservationMutated: false,
      demandMutated: false,
      financialMutated: false,
      warehousePostingEnabled: false,
    });

  if (!request || typeof request !== 'object' || Array.isArray(request)) {
    return deny(WorkforceGovernanceErrorCode.MalformedInput, 'Request must be a plain object.');
  }

  // 1. Hostile input & authority-bypass override scan
  const hostile = scanUntrustedInput(request);
  if (!hostile.ok) {
    return deny(
      WorkforceGovernanceErrorCode.HostileInput,
      hostile.reason ?? 'Hostile input rejected.',
    );
  }
  const overrideFinding = scanForForbiddenOverrides(request);
  if (overrideFinding !== null) {
    return deny(overrideFinding.code, overrideFinding.reason);
  }

  // 2. Basic structural validation
  const evalEpoch = parseIsoUtcEpochSeconds(request.occurredAtUtc);
  if (evalEpoch === null) {
    return deny(
      WorkforceGovernanceErrorCode.MalformedInput,
      'occurredAtUtc must be a valid strict ISO-8601 UTC timestamp.',
    );
  }
  if (
    (request.operationType !== 'assign' && request.operationType !== 'reassign') ||
    !isValidStrictId(request.operationId) ||
    !isValidStrictId(request.correlationId) ||
    !isValidStrictId(request.auditEventId) ||
    !isValidStrictId(request.targetWorkerId)
  ) {
    return deny(
      WorkforceGovernanceErrorCode.MalformedInput,
      'Invalid operationType, operationId, correlationId, auditEventId, or targetWorkerId.',
    );
  }

  const task = request.task;
  if (
    !task ||
    typeof task !== 'object' ||
    !isValidStrictId(task.taskId) ||
    !isValidStrictId(task.tenantId) ||
    !isValidStrictId(task.warehouseId) ||
    !ALLOWED_TASK_KINDS.has(task.taskKind) ||
    !ALLOWED_TASK_STATUSES.has(task.status) ||
    (task.currentAssigneeId !== null && !isValidStrictId(task.currentAssigneeId))
  ) {
    return deny(WorkforceGovernanceErrorCode.MalformedInput, 'Invalid task snapshot.');
  }

  // 3. Server-verified tenant isolation, NO_AI, RBAC & warehouse allowlist (P7.05)
  const requiredPermission =
    request.operationType === 'assign'
      ? WAREHOUSE_WORKFORCE_PERMISSIONS.ASSIGN
      : WAREHOUSE_WORKFORCE_PERMISSIONS.REASSIGN;

  const authCheck = evaluateWarehouseCommandAuthAndSoD({
    tenantContext: request.tenantContext,
    principal: request.principal,
    targetTenantId: request.targetTenantId,
    warehouseId: task.warehouseId,
    warehouseAccessGrant: request.warehouseAccessGrant,
    requiredPermission,
    isStateMutating: true,
  });
  if (!authCheck.allowed) {
    return deny(mapReliabilityAuthError(authCheck.code), authCheck.reason);
  }

  if (task.tenantId !== request.tenantContext.tenantId) {
    return deny(
      WorkforceGovernanceErrorCode.CrossTenantDenied,
      'Task tenantId does not match server-verified TenantContext.',
    );
  }

  // 4. Optimistic version check (prevents conflicting concurrent assignments)
  const versionCheck = evaluateOptimisticVersionCheck(request.expectedTaskVersion, task.version);
  if (!versionCheck.valid) {
    return deny(
      versionCheck.code === WarehouseReliabilityErrorCode.VersionConflict
        ? WorkforceGovernanceErrorCode.VersionConflict
        : WorkforceGovernanceErrorCode.MalformedInput,
      versionCheck.reason,
    );
  }

  // 5. Required identity & execution-time authorization adapters (fail closed)
  if (!authPort.available) {
    return deny(
      WorkforceGovernanceErrorCode.AuthorizationAdapterUnavailable,
      'Execution-time authorization adapter is unavailable (MW-GAP-10).',
    );
  }
  const execAuth = await authPort.verifyExecutionAuthorization({
    tenantId: request.tenantContext.tenantId,
    actorId: request.principal.actorId,
    warehouseId: task.warehouseId,
    requiredPermission,
    atUtc: request.occurredAtUtc,
  });
  if (execAuth.status === 'unavailable') {
    return deny(WorkforceGovernanceErrorCode.AuthorizationAdapterUnavailable, execAuth.reason);
  }
  if (execAuth.status === 'revoked') {
    return deny(
      WorkforceGovernanceErrorCode.PermissionDenied,
      `Authorization revoked at execution time: ${execAuth.reason}`,
    );
  }

  if (!identityPort.available) {
    return deny(
      WorkforceGovernanceErrorCode.IdentityAdapterUnavailable,
      'Workforce identity directory adapter is unavailable (RC-DB-01).',
    );
  }

  // 6. Task eligibility, duplicate assignment & reassignment reason rules
  if (WAREHOUSE_TASK_TERMINALS.has(task.status)) {
    return deny(
      WorkforceGovernanceErrorCode.TaskIneligibleStatus,
      `Terminal task status "${task.status}" is not eligible for assignment.`,
    );
  }
  if (request.operationType === 'assign' && task.currentAssigneeId !== null) {
    return deny(
      WorkforceGovernanceErrorCode.DuplicateAssignment,
      `Task "${task.taskId}" is already assigned to "${task.currentAssigneeId}". Use reassign with explicit reason.`,
    );
  }
  if (request.operationType === 'reassign') {
    if (!isValidBoundedText(request.reason)) {
      return deny(
        WorkforceGovernanceErrorCode.ReassignmentReasonRequired,
        'Explicit non-empty reason is required for task reassignment.',
      );
    }
    if (task.currentAssigneeId === request.targetWorkerId) {
      return deny(
        WorkforceGovernanceErrorCode.DuplicateAssignment,
        `Task "${task.taskId}" is already assigned to "${request.targetWorkerId}".`,
      );
    }
  } else if (request.reason !== null && !isValidBoundedText(request.reason)) {
    return deny(
      WorkforceGovernanceErrorCode.MalformedInput,
      'Provided assignment reason is malformed or exceeds length limit.',
    );
  }

  // 7. Lookup & validate target worker profile from identity port
  const workerLookup = await identityPort.getWorkerProfile(
    request.tenantContext.tenantId,
    request.targetWorkerId,
  );
  if (workerLookup.status === 'unavailable') {
    return deny(WorkforceGovernanceErrorCode.IdentityAdapterUnavailable, workerLookup.reason);
  }
  if (workerLookup.status === 'not_found') {
    return deny(
      WorkforceGovernanceErrorCode.WorkerNotFound,
      `Target worker "${request.targetWorkerId}" was not found in tenant directory.`,
    );
  }
  const worker = workerLookup.profile;
  if (worker.tenantId !== request.tenantContext.tenantId) {
    return deny(
      WorkforceGovernanceErrorCode.CrossTenantDenied,
      'Target worker belongs to a different tenant.',
    );
  }
  if (worker.actorKind === ActorKind.AiAgent) {
    return deny(
      WorkforceGovernanceErrorCode.AiGovernanceForbidden,
      'AI actors cannot be assigned warehouse operational execution tasks.',
    );
  }
  if (worker.status !== 'active') {
    return deny(
      WorkforceGovernanceErrorCode.WorkerInactive,
      `Target worker "${worker.workerId}" status is "${worker.status}" (must be active).`,
    );
  }
  if (!worker.authorizedWarehouseIds.includes(task.warehouseId)) {
    return deny(
      WorkforceGovernanceErrorCode.WorkerUnauthorized,
      `Target worker "${worker.workerId}" is not authorized for warehouse "${task.warehouseId}".`,
    );
  }
  if (!worker.eligibleTaskKinds.includes(task.taskKind)) {
    return deny(
      WorkforceGovernanceErrorCode.WorkerIneligibleTaskKind,
      `Target worker "${worker.workerId}" is not eligible for task kind "${task.taskKind}".`,
    );
  }

  // 8. Evaluate target worker workload & configurable capacity
  const workloadRes = evaluateWorkerWorkload(
    request.workloadSnapshot,
    request.tenantContext.tenantId,
    task.warehouseId,
    worker.workerId,
    request.capacityPolicy,
    true,
  );
  if (!workloadRes.ok) {
    return deny(workloadRes.code, workloadRes.reason);
  }
  const workloadAssessment = workloadRes.assessment;
  if (
    workloadAssessment.status === 'unavailable' &&
    request.capacityPolicy !== null &&
    request.capacityPolicy.maxActiveTasks !== null &&
    request.capacityPolicy.mode === 'reject'
  ) {
    return deny(
      WorkforceGovernanceErrorCode.WorkloadDataUnavailable,
      'Cannot enforce reject-mode capacity limit because workload data is unavailable.',
      { workloadAssessment },
    );
  }
  if (workloadAssessment.capacityStatus === 'exceeded_rejected') {
    return deny(
      WorkforceGovernanceErrorCode.CapacityExceeded,
      workloadAssessment.reason,
      { workloadAssessment },
    );
  }

  // 9. Optional required supervisor/manager approval (fail closed if unavailable)
  let approvalStatus: ApprovalDecisionStatus | null = null;
  if (request.requiredSupervisorApproval) {
    if (!approvalPort.available) {
      return deny(
        WorkforceGovernanceErrorCode.ApprovalAuthorityUnavailable,
        'Supervisor approval is required but approval authority adapter is unavailable.',
        { workloadAssessment },
      );
    }
    if (
      !isValidStrictId(request.approvalRequestId) ||
      !isValidStrictId(request.expectedSupervisorRoleId)
    ) {
      return deny(
        WorkforceGovernanceErrorCode.ApprovalDecisionRequired,
        'approvalRequestId and expectedSupervisorRoleId are required when supervisor approval is enabled.',
        { workloadAssessment },
      );
    }
    const approvalLookup = await approvalPort.lookupDecision(
      request.tenantContext.tenantId,
      request.approvalRequestId,
    );
    if (approvalLookup.status === 'unavailable') {
      return deny(WorkforceGovernanceErrorCode.ApprovalAuthorityUnavailable, approvalLookup.reason, {
        workloadAssessment,
      });
    }
    if (approvalLookup.status === 'not_found') {
      return deny(
        WorkforceGovernanceErrorCode.ApprovalDecisionRequired,
        `Approval decision "${request.approvalRequestId}" not found.`,
        { workloadAssessment },
      );
    }
    const verified = validateApprovalRecordCore(approvalLookup.record, {
      expectedTenantId: request.tenantContext.tenantId,
      expectedWarehouseId: task.warehouseId,
      expectedTaskId: task.taskId,
      expectedRoleId: request.expectedSupervisorRoleId,
      evaluationEpoch: evalEpoch,
      requiresIndependentSod: true,
    });
    if (!verified.ok) {
      return deny(verified.code, verified.reason, {
        workloadAssessment,
        approvalStatus: verified.status,
      });
    }
    approvalStatus = verified.status;
  }

  // 10. Build sanitized audit event (never claims durable persistence unless sink confirms)
  const auditRes = await emitSanitizedAudit(auditSink, {
    auditEventId: request.auditEventId,
    tenantId: request.tenantContext.tenantId,
    warehouseId: task.warehouseId,
    actorId: request.principal.actorId,
    actorKind: request.principal.actorKind,
    operationType: `warehouse.task.${request.operationType}`,
    operationId: request.operationId,
    idempotencyKey: request.idempotencyKey,
    correlationId: request.correlationId,
    subjectType: 'warehouse_task',
    subjectId: task.taskId,
    outcome: 'allowed',
    rejectionCode: null,
    approvalRefId: request.approvalRequestId,
    occurredAtUtc: request.occurredAtUtc,
    summary: `Task ${task.taskId} ${request.operationType} -> ${worker.workerId} v${task.version + 1}${request.reason ? ` (${request.reason})` : ''}`,
    metadata: {
      taskId: task.taskId,
      warehouseId: task.warehouseId,
      previousAssigneeId: task.currentAssigneeId,
      nextAssigneeId: worker.workerId,
      expectedTaskVersion: task.version,
      nextTaskVersion: task.version + 1,
      capacityStatus: workloadAssessment.capacityStatus,
      ...(request.clientMetadata ?? {}),
    },
  });
  if (!auditRes.ok) {
    return deny(
      WorkforceGovernanceErrorCode.AuditSanitizationBlocked,
      `Audit sanitization blocked sensitive data: ${auditRes.reason}`,
      { workloadAssessment, approvalStatus },
    );
  }

  return deepFreeze({
    allowed: true,
    code: null,
    reason: `Task "${task.taskId}" ${request.operationType} approved for worker "${worker.workerId}".`,
    operationType: request.operationType,
    taskId: task.taskId,
    warehouseId: task.warehouseId,
    previousAssigneeId: task.currentAssigneeId,
    nextAssigneeId: worker.workerId,
    expectedTaskVersion: task.version,
    nextTaskVersion: task.version + 1,
    workloadAssessment,
    approvalStatus,
    auditEvent: auditRes.event,
    auditDurablyRecorded: auditRes.durablyRecorded,
    stockMutated: false,
    reservationMutated: false,
    demandMutated: false,
    financialMutated: false,
    warehousePostingEnabled: false,
  });
}

// ---------------------------------------------------------------------------
// 4. Supervisor / Manager Approval & Escalation Evaluator
// ---------------------------------------------------------------------------

export async function evaluateApprovalDecisionGovernance(
  request: ApprovalEvaluationRequest,
  deps: Pick<WorkforceGovernanceDeps, 'approvalPort' | 'authPort' | 'auditSink'> = {},
): Promise<ApprovalEvaluationDecision> {
  const approvalPort = deps.approvalPort ?? new UnavailableApprovalAuthorityAdapter();
  const authPort = deps.authPort ?? new UnavailableWorkforceAuthorizationAdapter();
  const auditSink = deps.auditSink ?? new UnavailableAuditSinkAdapter();

  const safeApprovalId =
    typeof request?.approvalRequestId === 'string' ? request.approvalRequestId : '';

  const deny = (
    code: WorkforceGovernanceErrorCode,
    reason: string,
    extras?: {
      readonly status?: ApprovalDecisionStatus | null;
      readonly decidedByActorId?: ActorId | null;
      readonly implicitApprovalBlocked?: boolean;
      readonly auditEvent?: WarehouseAuditEvent | null;
      readonly auditDurablyRecorded?: boolean;
    },
  ): ApprovalEvaluationDecision =>
    deepFreeze({
      approved: false,
      code,
      reason,
      approvalRequestId: safeApprovalId,
      status: extras?.status ?? null,
      decidedByActorId: extras?.decidedByActorId ?? null,
      implicitApprovalBlocked: extras?.implicitApprovalBlocked ?? false,
      auditEvent: extras?.auditEvent ?? null,
      auditDurablyRecorded: extras?.auditDurablyRecorded ?? false,
      stockMutated: false,
      financialMutated: false,
      warehousePostingEnabled: false,
    });

  if (!request || typeof request !== 'object' || Array.isArray(request)) {
    return deny(WorkforceGovernanceErrorCode.MalformedInput, 'Request must be a plain object.');
  }
  const hostile = scanUntrustedInput(request);
  if (!hostile.ok) {
    return deny(
      WorkforceGovernanceErrorCode.HostileInput,
      hostile.reason ?? 'Hostile input rejected.',
    );
  }
  const overrideFinding = scanForForbiddenOverrides(request);
  if (overrideFinding !== null) {
    return deny(overrideFinding.code, overrideFinding.reason);
  }

  const evalEpoch = parseIsoUtcEpochSeconds(request.evaluationTimeUtc);
  if (
    evalEpoch === null ||
    !isValidStrictId(request.approvalRequestId) ||
    !isValidStrictId(request.expectedRoleId) ||
    !isValidStrictId(request.auditEventId) ||
    !isValidStrictId(request.correlationId)
  ) {
    return deny(
      WorkforceGovernanceErrorCode.MalformedInput,
      'Invalid timestamp, approvalRequestId, expectedRoleId, auditEventId, or correlationId.',
    );
  }

  if (request.allowImplicitOnTimeoutOrReplay || request.isOfflineReplay) {
    return deny(
      WorkforceGovernanceErrorCode.ImplicitApprovalForbidden,
      'Implicit approval through timeout, retry, or offline replay is strictly prohibited.',
      { implicitApprovalBlocked: true },
    );
  }

  const authCheck = evaluateWarehouseCommandAuthAndSoD({
    tenantContext: request.tenantContext,
    principal: request.principal,
    targetTenantId: request.targetTenantId,
    warehouseId: request.warehouseId,
    warehouseAccessGrant: request.warehouseAccessGrant,
    requiredPermission: WAREHOUSE_WORKFORCE_PERMISSIONS.SUPERVISE_APPROVE,
    isStateMutating: true,
  });
  if (!authCheck.allowed) {
    return deny(mapReliabilityAuthError(authCheck.code), authCheck.reason);
  }

  if (!authPort.available) {
    return deny(
      WorkforceGovernanceErrorCode.AuthorizationAdapterUnavailable,
      'Execution-time authorization adapter is unavailable (MW-GAP-10).',
    );
  }
  const execAuth = await authPort.verifyExecutionAuthorization({
    tenantId: request.tenantContext.tenantId,
    actorId: request.principal.actorId,
    warehouseId: request.warehouseId,
    requiredPermission: WAREHOUSE_WORKFORCE_PERMISSIONS.SUPERVISE_APPROVE,
    atUtc: request.evaluationTimeUtc,
  });
  if (execAuth.status === 'unavailable') {
    return deny(WorkforceGovernanceErrorCode.AuthorizationAdapterUnavailable, execAuth.reason);
  }
  if (execAuth.status === 'revoked') {
    return deny(
      WorkforceGovernanceErrorCode.PermissionDenied,
      `Approval authorization revoked at execution time: ${execAuth.reason}`,
    );
  }

  if (!approvalPort.available) {
    return deny(
      WorkforceGovernanceErrorCode.ApprovalAuthorityUnavailable,
      'Approval authority adapter is unavailable.',
    );
  }
  const lookup = await approvalPort.lookupDecision(
    request.tenantContext.tenantId,
    request.approvalRequestId,
  );
  if (lookup.status === 'unavailable') {
    return deny(WorkforceGovernanceErrorCode.ApprovalAuthorityUnavailable, lookup.reason);
  }
  if (lookup.status === 'not_found') {
    return deny(
      WorkforceGovernanceErrorCode.ApprovalDecisionRequired,
      `Approval request "${request.approvalRequestId}" not found.`,
    );
  }

  const verified = validateApprovalRecordCore(lookup.record, {
    expectedTenantId: request.tenantContext.tenantId,
    expectedWarehouseId: request.warehouseId,
    expectedTaskId: null,
    expectedRoleId: request.expectedRoleId,
    evaluationEpoch: evalEpoch,
    requiresIndependentSod: request.requiresIndependentSod,
  });
  if (!verified.ok) {
    return deny(verified.code, verified.reason, {
      status: verified.status,
      decidedByActorId: lookup.record.decidedByActorId,
    });
  }

  const auditRes = await emitSanitizedAudit(auditSink, {
    auditEventId: request.auditEventId,
    tenantId: request.tenantContext.tenantId,
    warehouseId: request.warehouseId,
    actorId: request.principal.actorId,
    actorKind: request.principal.actorKind,
    operationType: 'warehouse.task.approval_verified',
    operationId: request.approvalRequestId,
    idempotencyKey: null,
    correlationId: request.correlationId,
    subjectType: 'warehouse_approval',
    subjectId: request.approvalRequestId,
    outcome: 'allowed',
    rejectionCode: null,
    approvalRefId: request.approvalRequestId,
    occurredAtUtc: request.evaluationTimeUtc,
    summary: `Approval ${request.approvalRequestId} verified (${verified.decidedByActorId})`,
    metadata: {
      approvalRequestId: request.approvalRequestId,
      decidedByActorId: verified.decidedByActorId,
      expectedRoleId: request.expectedRoleId,
      ...(request.clientMetadata ?? {}),
    },
  });
  if (!auditRes.ok) {
    return deny(
      WorkforceGovernanceErrorCode.AuditSanitizationBlocked,
      `Audit sanitization blocked sensitive data: ${auditRes.reason}`,
      { status: 'approved', decidedByActorId: verified.decidedByActorId },
    );
  }

  return deepFreeze({
    approved: true,
    code: null,
    reason: 'Explicit supervisor/manager approval verified.',
    approvalRequestId: request.approvalRequestId,
    status: verified.status,
    decidedByActorId: verified.decidedByActorId,
    implicitApprovalBlocked: false,
    auditEvent: auditRes.event,
    auditDurablyRecorded: auditRes.durablyRecorded,
    stockMutated: false,
    financialMutated: false,
    warehousePostingEnabled: false,
  });
}

// ---------------------------------------------------------------------------
// 5. Readiness Snapshot (Explicit Infrastructure Limitations)
// ---------------------------------------------------------------------------

export function inspectWorkforceGovernanceReadiness(
  deps: WorkforceGovernanceDeps = {},
): WorkforceGovernanceReadinessSnapshot {
  const identityPort = deps.identityPort ?? new UnavailableWorkforceIdentityAdapter();
  const authPort = deps.authPort ?? new UnavailableWorkforceAuthorizationAdapter();
  const approvalPort = deps.approvalPort ?? new UnavailableApprovalAuthorityAdapter();
  const auditSink = deps.auditSink ?? new UnavailableAuditSinkAdapter();

  return deepFreeze({
    contractVersion: WAREHOUSE_WORKFORCE_CONTRACT_VERSION,
    identityAdapterAvailable: identityPort.available,
    identityDirectoryLiveVerified: false,
    authorizationAdapterAvailable: authPort.available,
    authorizationLiveVerified: false,
    approvalAuthorityAvailable: approvalPort.available,
    approvalAuthorityDurable: false,
    auditSinkDurable: auditSink.durable,
    nonClaims: WAREHOUSE_WORKFORCE_NON_CLAIMS,
    unresolvedPolicies: UNRESOLVED_WORKFORCE_POLICY_DECISIONS,
    openBlockers: [...WAREHOUSE_RELIABILITY_BLOCKERS],
  });
}
