/**
 * P7.14 — Deterministic Cycle Counting, Blind-Count Governance, Variance
 * Investigation & Non-Posting Adjustment Proposal Engine.
 *
 * Pure server-side workflow governance module reusing canonical P3.3, P3.4,
 * P3.5, P6, and P7.03–P7.13 foundations:
 * - P3.3 `StockLedgerService` remains SOLE stock ledger and adjustment authority.
 * - P3.5 `ReservationLifecycleService` remains SOLE reservation authority.
 * - P6 Sales & Order Management remains SOLE demand/fulfilment authority.
 * - Physical counts NEVER mutate inventory directly.
 * - Zero stock adjustment posting, zero reservation mutations, zero AI adjustments.
 * - `WAREHOUSE_POSTING_DISABLED` and unresolved owner policies fail closed.
 *
 * Security & Purity Guarantees:
 * - Zero `Date.now`, `new Date`, `Math.random`, `parseFloat`, `.toFixed`,
 *   `.localeCompare`, `process.env`, `localStorage`, filesystem, or network.
 * - Hostile input scanning, forged override rejection, and deeply frozen outputs.
 */

import {
  INVENTORY_PERMISSIONS,
  InventoryReferenceType,
  MAX_INVENTORY_SCALED_QUANTITY,
} from '../../src/shared/inventory.ts';
import { ActorKind, evaluateGovernanceGuard, type PermissionCode } from '../../src/shared/security.ts';
import { WAREHOUSE_PERMISSIONS } from '../../src/shared/warehouse.ts';
import {
  CycleCountErrorCode,
  MAX_COUNT_EVIDENCE_ITEMS,
  MAX_COUNT_LINES,
  MAX_CYCLE_COUNT_REASON_LENGTH,
  MAX_RECOUNT_ROUNDS_CAP,
  UNRESOLVED_CYCLE_COUNT_POLICY_DECISIONS,
  WAREHOUSE_CYCLE_COUNT_CONTRACT_VERSION,
  WAREHOUSE_CYCLE_COUNT_NON_CLAIMS,
  type BlindCountSheetViewResult,
  type ClassifyCycleCountVarianceRequest,
  type ClassifyCycleCountVarianceResult,
  type CountEvidenceSubmission,
  type CountEvidenceSubmissionDecision,
  type CountEvidenceSubmissionRequest,
  type CountSheetLineView,
  type CycleCountAdjustmentProposalDecision,
  type CycleCountAdjustmentProposalRequest,
  type CycleCountBucketSnapshotRef,
  type CycleCountExpectedLineRef,
  type CycleCountGovReadinessSnapshot,
  type CycleCountSessionRef,
  type CycleCountVarianceKind,
  type CycleCountVarianceLineResult,
  type VarianceInvestigationEvidenceRecord,
} from '../../src/shared/warehouseCycleCountContracts.ts';
import {
  WarehouseLocationStatus,
  WarehouseLocationType,
} from '../../src/shared/warehouseLocationContracts.ts';
import {
  WAREHOUSE_AUTHORITY_MAP,
  WAREHOUSE_RELIABILITY_BLOCKERS,
  WarehouseReliabilityErrorCode,
  type IdempotencyPersistencePort,
} from '../../src/shared/warehouseReliabilityContracts.ts';
import { CountInspectionWorkflowStatus } from '../../src/shared/warehouseWorkflowContracts.ts';
import {
  UnavailableDurableIdempotencyAdapter,
  computeCanonicalRequestFingerprintSha256,
  evaluateIdempotencyDecision,
  scanUntrustedInput,
} from './reliabilityFoundation.ts';

const CONTROL_CHAR_PATTERN = /[\u0000-\u001f\u007f]/;
const STRICT_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const STRICT_ISO_UTC_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/;
const UNSIGNED_INT_PATTERN = /^\d+$/;
const SIGNED_INT_PATTERN = /^-?\d+$/;

const ALWAYS_FORBIDDEN_KEYS: ReadonlySet<string> = new Set([
  'bypassauth',
  'bypasssod',
  'overrideaiguard',
  'enablewarehouseposting',
  'posttoledger',
  'postsstockadjustment',
  'mutatesinventorydirectly',
  'allowsaiadjustments',
  'consumereservation',
  'mutatereservation',
  'exposeexpectedqtyonblindcount',
  'exposeexpectedonblind',
  'skipsnapshotcheck',
  'skipinvestigation',
]);

const FORBIDDEN_NESTED_KEYS: ReadonlySet<string> = new Set([
  'tenantid',
  'actorid',
  'actorkind',
  'principal',
  'roleids',
  'permissions',
  'warehouseaccessgrant',
]);

const PRINCIPAL_ALLOWED_KEYS: ReadonlySet<string> = new Set([
  'tenantid',
  'actorid',
  'actorkind',
  'roleids',
  'permissions',
]);

const BUCKET_KEYS: readonly (keyof CycleCountBucketSnapshotRef)[] = Object.freeze([
  'totalOnHandQtyScaled',
  'availableQtyScaled',
  'reservedQtyScaled',
  'allocatedQtyScaled',
  'pickedQtyScaled',
  'stagedQtyScaled',
  'inTransitQtyScaled',
  'quarantinedQtyScaled',
  'damagedQtyScaled',
  'overlapFlagDetected',
]);

const ALLOWED_COUNTING_STATUSES: ReadonlySet<CountInspectionWorkflowStatus> = new Set([
  CountInspectionWorkflowStatus.Open,
  CountInspectionWorkflowStatus.Counting,
  CountInspectionWorkflowStatus.Review,
]);

// ---------------------------------------------------------------------------
// Internal Pure Helpers (Zero Clock / Locale / Float)
// ---------------------------------------------------------------------------

function deepFreeze<T>(value: T, seen = new WeakSet<object>()): T {
  if (value === null || typeof value !== 'object') return value;
  const obj = value as object;
  if (seen.has(obj)) return value;
  seen.add(obj);
  for (const key of Reflect.ownKeys(obj)) {
    const desc = Object.getOwnPropertyDescriptor(obj, key);
    if (desc && 'value' in desc) {
      deepFreeze(desc.value, seen);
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

function isValidIsoUtc(raw: unknown): raw is string {
  return (
    typeof raw === 'string' &&
    raw.length > 0 &&
    raw.length <= 40 &&
    !CONTROL_CHAR_PATTERN.test(raw) &&
    STRICT_ISO_UTC_PATTERN.test(raw)
  );
}

function isValidBoundedText(raw: unknown, maxLen = MAX_CYCLE_COUNT_REASON_LENGTH): raw is string {
  return (
    typeof raw === 'string' &&
    raw.length > 0 &&
    raw.length <= maxLen &&
    raw === raw.trim() &&
    !CONTROL_CHAR_PATTERN.test(raw)
  );
}

function isPositiveSafeInt(raw: unknown): raw is number {
  return typeof raw === 'number' && Number.isSafeInteger(raw) && raw >= 1;
}

function parseNonNegBigInt(raw: unknown): bigint | null {
  if (typeof raw !== 'string' || !UNSIGNED_INT_PATTERN.test(raw)) return null;
  try {
    const n = BigInt(raw);
    if (n < 0n || n > MAX_INVENTORY_SCALED_QUANTITY) return null;
    return n;
  } catch {
    return null;
  }
}

function parseSignedBigInt(raw: unknown): bigint | null {
  if (typeof raw !== 'string' || !SIGNED_INT_PATTERN.test(raw)) return null;
  try {
    const n = BigInt(raw);
    const abs = n < 0n ? -n : n;
    if (abs > MAX_INVENTORY_SCALED_QUANTITY) return null;
    return n;
  } catch {
    return null;
  }
}

function compareAscii(a: string, b: string): -1 | 0 | 1 {
  return a < b ? -1 : a > b ? 1 : 0;
}

function scanForForgedOverrides(
  value: unknown,
  path = '$',
  depth = 0,
  seen = new WeakSet<object>(),
): string | null {
  if (depth > 8 || value === null || typeof value !== 'object') return null;
  const obj = value as object;
  if (seen.has(obj)) return null;
  seen.add(obj);
  for (const key of Reflect.ownKeys(obj)) {
    if (typeof key !== 'string') continue;
    const lower = key.toLowerCase();
    if (ALWAYS_FORBIDDEN_KEYS.has(lower)) {
      return `Forged override key "${key}" rejected at ${path}.${key}.`;
    }
    if (depth > 0 && FORBIDDEN_NESTED_KEYS.has(lower)) {
      const isAllowedTenantId =
        key === 'tenantId' &&
        (path === '$.tenantContext' ||
          path === '$.principal' ||
          path === '$.warehouseAccessGrant' ||
          path === '$.session' ||
          path.endsWith('.identity'));
      const isAllowedPrincipalField =
        path === '$.principal' && PRINCIPAL_ALLOWED_KEYS.has(lower);
      if (!isAllowedTenantId && !isAllowedPrincipalField) {
        return `Forged override key "${key}" rejected at ${path}.${key}.`;
      }
    }
    const desc = Object.getOwnPropertyDescriptor(obj, key);
    if (desc && 'value' in desc && typeof desc.value === 'object' && desc.value !== null) {
      const nested = scanForForgedOverrides(desc.value, `${path}.${key}`, depth + 1, seen);
      if (nested !== null) return nested;
    }
  }
  return null;
}

function checkAuthAndWarehouse(params: {
  readonly tenantContext: CountEvidenceSubmissionRequest['tenantContext'];
  readonly principal: CountEvidenceSubmissionRequest['principal'];
  readonly targetTenantId: CountEvidenceSubmissionRequest['targetTenantId'];
  readonly warehouseAccessGrant: CountEvidenceSubmissionRequest['warehouseAccessGrant'];
  readonly warehouseId: string;
  readonly mode: 'read' | 'mutate';
  readonly requiredPermissions: readonly PermissionCode[];
  readonly isAiAdjustment?: boolean;
}): { readonly ok: true } | { readonly ok: false; readonly code: CycleCountErrorCode; readonly reason: string } {
  const tc = params.tenantContext;
  if (
    !tc ||
    tc.source !== 'auth_token' ||
    tc.isolationMode !== 'strict_row_scoped' ||
    !isValidStrictId(tc.tenantId)
  ) {
    return {
      ok: false,
      code: CycleCountErrorCode.UnverifiedTenantContext,
      reason: 'Server-verified auth_token TenantContext with strict_row_scoped isolation is required.',
    };
  }
  if (
    !params.principal ||
    !isValidStrictId(params.principal.actorId) ||
    params.principal.tenantId !== tc.tenantId ||
    params.targetTenantId !== tc.tenantId
  ) {
    return {
      ok: false,
      code: CycleCountErrorCode.CrossTenantDenied,
      reason: 'Cross-tenant cycle-count operation denied.',
    };
  }
  if (params.mode === 'mutate') {
    if (params.principal.actorKind === ActorKind.AiAgent) {
      return {
        ok: false,
        code: CycleCountErrorCode.AiAdjustmentForbidden,
        reason: params.isAiAdjustment
          ? 'AI actors are permanently prohibited from authorizing stock adjustments (NO_AI).'
          : 'AI actors are permanently prohibited from submitting mutating cycle-count evidence (NO_AI).',
      };
    }
    const allowed = params.requiredPermissions.some(
      (perm) =>
        evaluateGovernanceGuard({
          principal: params.principal,
          targetTenantId: tc.tenantId,
          requiredPermission: perm,
          isStateMutating: true,
        }).allowed,
    );
    if (!allowed) {
      return {
        ok: false,
        code: CycleCountErrorCode.PermissionDenied,
        reason: `Actor lacks required permission (${params.requiredPermissions.join(' | ')}).`,
      };
    }
  } else {
    const allowed = params.requiredPermissions.some(
      (perm) =>
        evaluateGovernanceGuard({
          principal: params.principal,
          targetTenantId: tc.tenantId,
          requiredPermission: perm,
          isStateMutating: false,
        }).allowed,
    );
    if (!allowed) {
      return {
        ok: false,
        code: CycleCountErrorCode.PermissionDenied,
        reason: `Actor lacks required read permission (${params.requiredPermissions.join(' | ')}).`,
      };
    }
  }

  const grant = params.warehouseAccessGrant;
  if (!grant || grant.status !== 'explicit_allowlist' || grant.source !== 'server_verified_allowlist') {
    return {
      ok: false,
      code: CycleCountErrorCode.WarehouseAccessUnavailable,
      reason: 'Server-verified WarehouseAccessGrant allowlist is unavailable (MW-GAP-10).',
    };
  }
  if (grant.tenantId !== tc.tenantId) {
    return {
      ok: false,
      code: CycleCountErrorCode.CrossTenantDenied,
      reason: 'WarehouseAccessGrant tenant mismatch.',
    };
  }
  if (!isValidStrictId(params.warehouseId)) {
    return {
      ok: false,
      code: CycleCountErrorCode.MalformedInput,
      reason: `Invalid warehouseId "${String(params.warehouseId)}".`,
    };
  }
  if (!new Set<string>(grant.allowedWarehouseIds).has(params.warehouseId)) {
    return {
      ok: false,
      code: CycleCountErrorCode.WarehouseAccessDenied,
      reason: `Actor is not authorized for warehouse "${params.warehouseId}".`,
    };
  }
  return { ok: true };
}

function validateSessionCore(session: CycleCountSessionRef | null | undefined, targetTenantId: string): string | null {
  if (!session) return 'CycleCountSessionRef is required.';
  if (
    !isValidStrictId(session.sessionId) ||
    !isValidStrictId(session.planId) ||
    !isValidStrictId(session.countWorkflowId) ||
    !isValidStrictId(session.warehouseId) ||
    !isValidStrictId(session.expectedSnapshotId) ||
    !isPositiveSafeInt(session.expectedSnapshotVersion) ||
    !isValidIsoUtc(session.expectedSnapshotAsOfUtc)
  ) {
    return 'CycleCountSessionRef contains invalid identifiers, snapshot version, or timestamp.';
  }
  if (session.tenantId !== targetTenantId) {
    return 'CycleCountSessionRef tenant mismatch.';
  }
  return null;
}

function checkMatchesScope(
  session: CycleCountSessionRef,
  item: {
    readonly warehouseId: string;
    readonly locationId: string | null;
    readonly productId: string;
    readonly batchId: string | null;
  },
): string | null {
  if (item.warehouseId !== session.warehouseId) {
    return `warehouseId "${item.warehouseId}" does not match session warehouse "${session.warehouseId}".`;
  }
  if (session.scopeLevel === 'location' && session.targetLocationId !== null && item.locationId !== session.targetLocationId) {
    return `locationId "${String(item.locationId)}" does not match location-scoped session "${session.targetLocationId}".`;
  }
  if (session.scopeLevel === 'product' && session.targetProductId !== null && item.productId !== session.targetProductId) {
    return `productId "${item.productId}" does not match product-scoped session "${session.targetProductId}".`;
  }
  if (session.scopeLevel === 'batch') {
    if (session.targetProductId !== null && item.productId !== session.targetProductId) {
      return `productId "${item.productId}" does not match batch-scoped session "${session.targetProductId}".`;
    }
    if (session.targetBatchId !== null && item.batchId !== session.targetBatchId) {
      return `batchId "${String(item.batchId)}" does not match batch-scoped session "${session.targetBatchId}".`;
    }
  }
  return null;
}

function validateInvestigationEvidence(
  inv: VarianceInvestigationEvidenceRecord | null | undefined,
  req: CycleCountAdjustmentProposalRequest,
): string | null {
  if (
    !inv ||
    !isValidStrictId(inv.investigationId) ||
    !isValidStrictId(inv.varianceCaseId) ||
    !isValidStrictId(inv.sessionId) ||
    !isValidStrictId(inv.productId) ||
    !isValidStrictId(inv.investigatedByActorId) ||
    !isValidIsoUtc(inv.investigatedAtUtc) ||
    !isValidStrictId(inv.rootCauseCode) ||
    !isValidBoundedText(inv.findingsSummary) ||
    !isValidStrictId(inv.evidenceRefId)
  ) {
    return 'Valid VarianceInvestigationEvidenceRecord with investigator, timestamp, rootCauseCode, findings, and evidenceRefId is required.';
  }
  if (
    inv.varianceCaseId !== req.varianceCaseId ||
    inv.sessionId !== req.session.sessionId ||
    inv.productId !== req.productId ||
    inv.batchId !== req.batchId
  ) {
    return 'Investigation evidence does not match proposal varianceCaseId/sessionId/productId/batchId.';
  }
  return null;
}

// ---------------------------------------------------------------------------
// 1. Anti-Double-Counting Bucket Validator (All 7 Operational Buckets)
// ---------------------------------------------------------------------------

export interface CycleCountBucketValidationResult {
  readonly valid: boolean;
  readonly code: CycleCountErrorCode | null;
  readonly reason: string | null;
  readonly parsed: {
    readonly totalOnHand: bigint;
    readonly available: bigint;
    readonly reserved: bigint;
    readonly allocated: bigint;
    readonly picked: bigint;
    readonly staged: bigint;
    readonly inTransit: bigint;
    readonly quarantined: bigint;
    readonly damaged: bigint;
  } | null;
}

/**
 * Prevents double-counting across reserved, allocated, picked, staged,
 * in-transit, quarantined, and damaged quantities:
 * - `available + reserved + quarantined + damaged === totalOnHand`
 * - `reserved >= allocated >= picked >= staged >= 0`
 * - `inTransit` is tracked separately and NEVER merged into on-hand buckets.
 */
export function validateCycleCountBucketNoDoubleCount(
  raw: unknown,
): CycleCountBucketValidationResult {
  const scan = scanUntrustedInput(raw);
  if (!scan.ok) {
    return deepFreeze({
      valid: false,
      code: CycleCountErrorCode.HostileInput,
      reason: scan.reason ?? 'Hostile input.',
      parsed: null,
    });
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return deepFreeze({
      valid: false,
      code: CycleCountErrorCode.MalformedInput,
      reason: 'bucketSnapshot must be a plain object.',
      parsed: null,
    });
  }
  const rec = raw as Record<string, unknown>;
  for (const key of Reflect.ownKeys(rec)) {
    if (typeof key !== 'string' || !(BUCKET_KEYS as readonly string[]).includes(key)) {
      return deepFreeze({
        valid: false,
        code: CycleCountErrorCode.MalformedInput,
        reason: `Unexpected key "${String(key)}" in bucketSnapshot.`,
        parsed: null,
      });
    }
  }
  if (typeof rec.overlapFlagDetected !== 'boolean') {
    return deepFreeze({
      valid: false,
      code: CycleCountErrorCode.MalformedInput,
      reason: 'overlapFlagDetected must be a boolean.',
      parsed: null,
    });
  }
  if (rec.overlapFlagDetected) {
    return deepFreeze({
      valid: false,
      code: CycleCountErrorCode.BucketDoubleCount,
      reason: 'Overlap detected across reserved, allocated, picked, staged, in-transit, quarantined, or damaged buckets.',
      parsed: null,
    });
  }

  const totalOnHand = parseNonNegBigInt(rec.totalOnHandQtyScaled);
  const available = parseNonNegBigInt(rec.availableQtyScaled);
  const reserved = parseNonNegBigInt(rec.reservedQtyScaled);
  const allocated = parseNonNegBigInt(rec.allocatedQtyScaled);
  const picked = parseNonNegBigInt(rec.pickedQtyScaled);
  const staged = parseNonNegBigInt(rec.stagedQtyScaled);
  const inTransit = parseNonNegBigInt(rec.inTransitQtyScaled);
  const quarantined = parseNonNegBigInt(rec.quarantinedQtyScaled);
  const damaged = parseNonNegBigInt(rec.damagedQtyScaled);

  if (
    totalOnHand === null ||
    available === null ||
    reserved === null ||
    allocated === null ||
    picked === null ||
    staged === null ||
    inTransit === null ||
    quarantined === null ||
    damaged === null
  ) {
    return deepFreeze({
      valid: false,
      code: CycleCountErrorCode.QuantityOutOfRange,
      reason: 'All bucketSnapshot quantity fields must be non-negative integer strings within MAX_INVENTORY_SCALED_QUANTITY.',
      parsed: null,
    });
  }

  if (allocated > reserved) {
    return deepFreeze({
      valid: false,
      code: CycleCountErrorCode.BucketDoubleCount,
      reason: `Subset violation: allocated(${allocated}) exceeds reserved(${reserved}).`,
      parsed: null,
    });
  }
  if (picked > allocated) {
    return deepFreeze({
      valid: false,
      code: CycleCountErrorCode.BucketDoubleCount,
      reason: `Subset violation: picked(${picked}) exceeds allocated(${allocated}).`,
      parsed: null,
    });
  }
  if (staged > picked) {
    return deepFreeze({
      valid: false,
      code: CycleCountErrorCode.BucketDoubleCount,
      reason: `Subset violation: staged(${staged}) exceeds picked(${picked}).`,
      parsed: null,
    });
  }

  const disjointSum = available + reserved + quarantined + damaged;
  if (disjointSum !== totalOnHand) {
    return deepFreeze({
      valid: false,
      code: CycleCountErrorCode.BucketDoubleCount,
      reason: `On-hand conservation violation: available(${available}) + reserved(${reserved}) + quarantined(${quarantined}) + damaged(${damaged}) = ${disjointSum} !== totalOnHand(${totalOnHand}).`,
      parsed: null,
    });
  }

  return deepFreeze({
    valid: true,
    code: null,
    reason: null,
    parsed: { totalOnHand, available, reserved, allocated, picked, staged, inTransit, quarantined, damaged },
  });
}

// ---------------------------------------------------------------------------
// 2. Blind-Count Sheet Governance (Redacts Expected Quantities When Blind)
// ---------------------------------------------------------------------------

export function buildBlindSafeCountSheetView(params: {
  readonly session: CycleCountSessionRef;
  readonly expectedLines: readonly CycleCountExpectedLineRef[];
  readonly requestExpectedQuantities: boolean;
}): BlindCountSheetViewResult {
  const scan = scanUntrustedInput(params);
  if (!scan.ok) {
    return deepFreeze({
      ok: false,
      code: CycleCountErrorCode.HostileInput,
      reason: scan.reason ?? 'Hostile input rejected.',
      sessionId: (params?.session?.sessionId ?? 'unknown') as CycleCountSessionRef['sessionId'],
      blindCount: true,
      expectedQtyExposed: false,
      lines: [],
    });
  }
  if (!params.session || !isValidStrictId(params.session.sessionId)) {
    return deepFreeze({
      ok: false,
      code: CycleCountErrorCode.MalformedInput,
      reason: 'Valid session is required.',
      sessionId: 'unknown' as CycleCountSessionRef['sessionId'],
      blindCount: true,
      expectedQtyExposed: false,
      lines: [],
    });
  }
  if (params.session.blindCount && params.requestExpectedQuantities) {
    return deepFreeze({
      ok: false,
      code: CycleCountErrorCode.BlindCountExposureForbidden,
      reason: 'Blind-count policy prohibits exposing expected quantities on this count sheet.',
      sessionId: params.session.sessionId,
      blindCount: true,
      expectedQtyExposed: false,
      lines: [],
    });
  }
  if (!Array.isArray(params.expectedLines) || params.expectedLines.length > MAX_COUNT_LINES) {
    return deepFreeze({
      ok: false,
      code: CycleCountErrorCode.MalformedInput,
      reason: `expectedLines must be an array with at most ${MAX_COUNT_LINES} entries.`,
      sessionId: params.session.sessionId,
      blindCount: params.session.blindCount,
      expectedQtyExposed: false,
      lines: [],
    });
  }

  const expose = !params.session.blindCount && params.requestExpectedQuantities;
  const lines: CountSheetLineView[] = [...params.expectedLines]
    .sort((a, b) => compareAscii(a.lineKey, b.lineKey))
    .map((line) => ({
      lineKey: line.lineKey,
      warehouseId: line.warehouseId,
      locationId: line.locationId,
      productId: line.productId,
      batchId: line.batchId,
      baseUnitId: line.baseUnitId,
      expectedQtyScaled: expose ? line.expectedQtyScaled : null,
    }));

  return deepFreeze({
    ok: true,
    code: null,
    reason: expose
      ? 'Non-blind count sheet generated with expected quantities.'
      : 'Blind count sheet generated with expected quantities strictly withheld.',
    sessionId: params.session.sessionId,
    blindCount: params.session.blindCount,
    expectedQtyExposed: expose,
    lines,
  });
}

// ---------------------------------------------------------------------------
// 3. Durable Idempotency Helper
// ---------------------------------------------------------------------------

export async function checkCycleCountIdempotency(params: {
  readonly tenantId: string;
  readonly operationType: string;
  readonly idempotencyKey: string;
  readonly requestHashSha256: string;
  readonly port?: IdempotencyPersistencePort;
}) {
  const port = params.port ?? new UnavailableDurableIdempotencyAdapter();
  const decision = await evaluateIdempotencyDecision(port, {
    tenantId: params.tenantId,
    operationType: params.operationType,
    idempotencyKey: params.idempotencyKey,
    requestHashSha256: params.requestHashSha256,
  });
  return deepFreeze({
    allowed: decision.allowExecution,
    code:
      decision.code === WarehouseReliabilityErrorCode.PersistenceUnavailable
        ? CycleCountErrorCode.PersistenceUnavailable
        : decision.reconciliationRequired
          ? CycleCountErrorCode.ReconciliationRequired
          : decision.allowExecution
            ? null
            : CycleCountErrorCode.IdempotencyBlocked,
    reason: decision.reason,
    reconciliationRequired: decision.reconciliationRequired,
    durableIdempotency: port.durable,
    kind: decision.kind,
  });
}

// ---------------------------------------------------------------------------
// 4. Physical Count Evidence Submission & Recount Governance
// ---------------------------------------------------------------------------

export async function evaluateCountEvidenceSubmission(
  request: CountEvidenceSubmissionRequest,
  idempotencyPort: IdempotencyPersistencePort = new UnavailableDurableIdempotencyAdapter(),
): Promise<CountEvidenceSubmissionDecision> {
  const deny = (
    code: CycleCountErrorCode,
    reason: string,
    durableIdempotency = false,
    reconciliationRequired = false,
  ): CountEvidenceSubmissionDecision =>
    deepFreeze({
      allowed: false,
      code,
      reason,
      evidenceId: (request?.submission?.evidenceId ?? 'unknown') as CountEvidenceSubmission['evidenceId'],
      sessionId: (request?.session?.sessionId ?? 'unknown') as CycleCountSessionRef['sessionId'],
      countRound: typeof request?.submission?.countRound === 'number' ? request.submission.countRound : 0,
      isRecount: Boolean(request?.submission?.isRecount),
      offlineSubmissionId: request?.submission?.offlineSubmissionId ?? null,
      durableIdempotency,
      reconciliationRequired,
      blindRetryPermitted: false,
      mutatesInventoryDirectly: false,
      mutatesReservations: false,
      warehousePostingEnabled: false,
    });

  const hostile = scanUntrustedInput(request);
  if (!hostile.ok) return deny(CycleCountErrorCode.HostileInput, hostile.reason ?? 'Hostile input rejected.');
  const forged = scanForForgedOverrides(request);
  if (forged !== null) return deny(CycleCountErrorCode.ForgedClientClaim, forged);

  if (request.priorAttemptAmbiguous === true) {
    return deny(
      CycleCountErrorCode.ReconciliationRequired,
      'Prior submission outcome is ambiguous; blind retry is forbidden until reconciliation completes.',
      idempotencyPort.durable,
      true,
    );
  }

  const sessionErr = validateSessionCore(request.session, request.targetTenantId);
  if (sessionErr !== null) {
    return deny(
      sessionErr.includes('tenant') ? CycleCountErrorCode.CrossTenantDenied : CycleCountErrorCode.MalformedInput,
      sessionErr,
    );
  }
  if (!ALLOWED_COUNTING_STATUSES.has(request.session.status)) {
    return deny(
      CycleCountErrorCode.MalformedInput,
      `Session status "${request.session.status}" does not accept physical count submissions.`,
    );
  }

  const auth = checkAuthAndWarehouse({
    tenantContext: request.tenantContext,
    principal: request.principal,
    targetTenantId: request.targetTenantId,
    warehouseAccessGrant: request.warehouseAccessGrant,
    warehouseId: request.session.warehouseId,
    mode: 'mutate',
    requiredPermissions: [WAREHOUSE_PERMISSIONS.UPDATE, INVENTORY_PERMISSIONS.WRITE],
  });
  if (!auth.ok) return deny(auth.code, auth.reason);

  const sub = request.submission;
  if (
    !sub ||
    !isValidStrictId(sub.evidenceId) ||
    !isValidStrictId(sub.idempotencyKey) ||
    !isValidStrictId(sub.operationId) ||
    !isValidStrictId(sub.lineKey) ||
    !isValidStrictId(sub.warehouseId) ||
    !isValidStrictId(sub.productId) ||
    !isValidStrictId(sub.baseUnitId) ||
    !isValidStrictId(sub.countedByActorId) ||
    !isValidIsoUtc(sub.countedAtUtc) ||
    !isPositiveSafeInt(sub.countRound) ||
    sub.sessionId !== request.session.sessionId ||
    (sub.locationId !== null && !isValidStrictId(sub.locationId)) ||
    (sub.batchId !== null && !isValidStrictId(sub.batchId)) ||
    (sub.handlingUnitId !== null && !isValidStrictId(sub.handlingUnitId)) ||
    (sub.notes !== null && !isValidBoundedText(sub.notes))
  ) {
    return deny(CycleCountErrorCode.MalformedInput, 'Invalid CountEvidenceSubmission fields or session mismatch.');
  }

  if (sub.countedByActorId !== request.principal.actorId) {
    return deny(
      CycleCountErrorCode.ForgedClientClaim,
      'countedByActorId must match authenticated server principal.actorId.',
    );
  }

  const countedQty = parseNonNegBigInt(sub.countedQtyScaled);
  if (countedQty === null) {
    return deny(
      CycleCountErrorCode.QuantityOutOfRange,
      'countedQtyScaled must be a non-negative integer string within MAX_INVENTORY_SCALED_QUANTITY.',
    );
  }

  if (sub.isOfflineCaptured && !isValidStrictId(sub.offlineSubmissionId)) {
    return deny(
      CycleCountErrorCode.MalformedInput,
      'Offline-captured count evidence requires a valid offlineSubmissionId for replay protection.',
    );
  }

  const scopeErr = checkMatchesScope(request.session, {
    warehouseId: sub.warehouseId,
    locationId: sub.locationId,
    productId: sub.productId,
    batchId: sub.batchId,
  });
  if (scopeErr !== null) return deny(CycleCountErrorCode.ScopeMismatch, scopeErr);

  if (request.location !== null) {
    const loc = request.location;
    if (
      loc.identity.tenantId !== request.targetTenantId ||
      loc.identity.warehouseId !== request.session.warehouseId ||
      loc.lifecycle.status === WarehouseLocationStatus.Inactive ||
      loc.identity.type === WarehouseLocationType.Group ||
      (sub.locationId !== null && loc.identity.locationId !== sub.locationId)
    ) {
      return deny(
        CycleCountErrorCode.LocationIneligible,
        'Count location must belong to the authorized tenant/warehouse, be non-Inactive, and not be a Group container.',
      );
    }
  }

  const maxRounds = request.maxRecountRounds;
  if (!isPositiveSafeInt(maxRounds) || maxRounds > MAX_RECOUNT_ROUNDS_CAP || sub.countRound > maxRounds) {
    return deny(
      CycleCountErrorCode.UnauthorizedRecountOverride,
      `countRound ${sub.countRound} exceeds allowed maxRecountRounds (${maxRounds}, cap ${MAX_RECOUNT_ROUNDS_CAP}).`,
    );
  }

  if (!Array.isArray(request.existingSubmissions) || request.existingSubmissions.length > MAX_COUNT_EVIDENCE_ITEMS) {
    return deny(CycleCountErrorCode.MalformedInput, `existingSubmissions must be an array with <= ${MAX_COUNT_EVIDENCE_ITEMS} entries.`);
  }

  // Duplicate, conflict, and recount/override checks
  for (const prev of request.existingSubmissions) {
    if (prev.evidenceId === sub.evidenceId) {
      return deny(
        CycleCountErrorCode.DuplicateCountSubmission,
        `Duplicate evidenceId "${sub.evidenceId}" rejected.`,
      );
    }
    if (
      sub.offlineSubmissionId !== null &&
      prev.offlineSubmissionId !== null &&
      prev.offlineSubmissionId === sub.offlineSubmissionId
    ) {
      return deny(
        CycleCountErrorCode.DuplicateCountSubmission,
        `Duplicate offlineSubmissionId "${sub.offlineSubmissionId}" replay rejected.`,
      );
    }
    if (prev.lineKey === sub.lineKey && prev.countRound === sub.countRound) {
      const samePayload =
        prev.countedQtyScaled === sub.countedQtyScaled &&
        prev.batchId === sub.batchId &&
        prev.locationId === sub.locationId &&
        prev.productId === sub.productId &&
        prev.baseUnitId === sub.baseUnitId;
      return deny(
        samePayload
          ? CycleCountErrorCode.DuplicateCountSubmission
          : CycleCountErrorCode.ConflictingCountSubmission,
        samePayload
          ? `Duplicate count submission for line "${sub.lineKey}" round ${sub.countRound}.`
          : `Conflicting count submission for line "${sub.lineKey}" round ${sub.countRound}.`,
      );
    }
  }

  if (sub.overridePreviousRound) {
    if (!isValidStrictId(sub.overrideApprovalRefId)) {
      return deny(
        CycleCountErrorCode.UnauthorizedRecountOverride,
        'Overriding a previous count round requires an explicit overrideApprovalRefId.',
      );
    }
  }

  if (sub.countRound > 1) {
    if (!sub.isRecount || !isValidStrictId(sub.priorRoundEvidenceId)) {
      return deny(
        CycleCountErrorCode.UnauthorizedRecountOverride,
        'Recount rounds (> 1) require isRecount: true and a valid priorRoundEvidenceId.',
      );
    }
    const prior = request.existingSubmissions.find(
      (p) => p.evidenceId === sub.priorRoundEvidenceId && p.lineKey === sub.lineKey,
    );
    if (!prior || prior.countRound !== sub.countRound - 1) {
      return deny(
        CycleCountErrorCode.UnauthorizedRecountOverride,
        `Recount round ${sub.countRound} must chain to existing round ${sub.countRound - 1} evidence for line "${sub.lineKey}".`,
      );
    }
    if (request.session.requireRecountSod && prior.countedByActorId === sub.countedByActorId) {
      return deny(
        CycleCountErrorCode.SodViolation,
        'SoD violation: recount must be performed by a different actor than the prior count round.',
      );
    }
  } else if (sub.isRecount) {
    return deny(
      CycleCountErrorCode.MalformedInput,
      'Round 1 cannot be marked as isRecount: true.',
    );
  }

  const fp = computeCanonicalRequestFingerprintSha256('warehouse.cycle_count.submit_evidence', {
    evidenceId: sub.evidenceId,
    offlineSubmissionId: sub.offlineSubmissionId,
    sessionId: sub.sessionId,
    lineKey: sub.lineKey,
    countRound: sub.countRound,
    productId: sub.productId,
    batchId: sub.batchId,
    locationId: sub.locationId,
    countedQtyScaled: sub.countedQtyScaled,
  });
  if (!fp.ok) return deny(CycleCountErrorCode.HostileInput, fp.reason);

  const idem = await checkCycleCountIdempotency({
    tenantId: request.targetTenantId,
    operationType: 'warehouse.cycle_count.submit_evidence',
    idempotencyKey: sub.idempotencyKey,
    requestHashSha256: fp.digestSha256,
    port: idempotencyPort,
  });
  if (!idem.allowed) {
    return deny(
      idem.code ?? CycleCountErrorCode.IdempotencyBlocked,
      idem.reason,
      idem.durableIdempotency,
      idem.reconciliationRequired,
    );
  }
  if (!idempotencyPort.durable || !idempotencyPort.crossProcessSafe) {
    return deny(
      CycleCountErrorCode.PersistenceUnavailable,
      'Count evidence submission requires a durable, cross-process safe idempotency store (RC-IDEM-01 / RC-DB-01).',
    );
  }

  return deepFreeze({
    allowed: true,
    code: null,
    reason: 'Physical count evidence accepted for variance review (zero direct inventory mutation).',
    evidenceId: sub.evidenceId,
    sessionId: request.session.sessionId,
    countRound: sub.countRound,
    isRecount: sub.isRecount,
    offlineSubmissionId: sub.offlineSubmissionId,
    durableIdempotency: idem.durableIdempotency,
    reconciliationRequired: false,
    blindRetryPermitted: false,
    mutatesInventoryDirectly: false,
    mutatesReservations: false,
    warehousePostingEnabled: false,
  });
}

// ---------------------------------------------------------------------------
// 5. Snapshot-Versioned Deterministic Variance Classification
// ---------------------------------------------------------------------------

export function classifyCycleCountVariances(
  request: ClassifyCycleCountVarianceRequest,
): ClassifyCycleCountVarianceResult {
  const emptySummary = {
    totalLines: 0,
    exactMatchCount: 0,
    shortageCount: 0,
    surplusCount: 0,
    mismatchCount: 0,
    missingBatchCount: 0,
    unexpectedBatchCount: 0,
    unresolvedDiscrepancyCount: 0,
  };

  const fail = (
    code: CycleCountErrorCode,
    reason: string,
    staleSnapshotDetected = false,
    concurrentChangeDetected = false,
  ): ClassifyCycleCountVarianceResult =>
    deepFreeze({
      ok: false,
      code,
      reason,
      sessionId: (request?.session?.sessionId ?? 'unknown') as CycleCountSessionRef['sessionId'],
      expectedSnapshotId: request?.session?.expectedSnapshotId ?? 'unknown',
      expectedSnapshotVersion: request?.session?.expectedSnapshotVersion ?? 0,
      currentInventoryVersion: request?.currentInventoryVersion ?? 0,
      staleSnapshotDetected,
      concurrentChangeDetected,
      lines: [],
      summary: emptySummary,
      mutatesInventoryDirectly: false,
      postsStockAdjustment: false,
      mutatesReservations: false,
      warehousePostingEnabled: false,
    });

  const hostile = scanUntrustedInput(request);
  if (!hostile.ok) return fail(CycleCountErrorCode.HostileInput, hostile.reason ?? 'Hostile input rejected.');
  const forged = scanForForgedOverrides(request);
  if (forged !== null) return fail(CycleCountErrorCode.ForgedClientClaim, forged);

  const sessionErr = validateSessionCore(request.session, request.targetTenantId);
  if (sessionErr !== null) {
    return fail(
      sessionErr.includes('tenant') ? CycleCountErrorCode.CrossTenantDenied : CycleCountErrorCode.MalformedInput,
      sessionErr,
    );
  }

  const auth = checkAuthAndWarehouse({
    tenantContext: request.tenantContext,
    principal: request.principal,
    targetTenantId: request.targetTenantId,
    warehouseAccessGrant: request.warehouseAccessGrant,
    warehouseId: request.session.warehouseId,
    mode: 'read',
    requiredPermissions: [INVENTORY_PERMISSIONS.READ, WAREHOUSE_PERMISSIONS.READ],
  });
  if (!auth.ok) return fail(auth.code, auth.reason);

  if (
    !isValidStrictId(request.currentInventorySnapshotId) ||
    !isPositiveSafeInt(request.currentInventoryVersion)
  ) {
    return fail(CycleCountErrorCode.MalformedInput, 'Valid currentInventorySnapshotId and currentInventoryVersion are required.');
  }

  if (
    request.snapshotStale ||
    request.currentInventorySnapshotId !== request.session.expectedSnapshotId ||
    request.currentInventoryVersion !== request.session.expectedSnapshotVersion
  ) {
    return fail(
      CycleCountErrorCode.StaleSnapshot,
      `Stale snapshot detected: session snapshot ${request.session.expectedSnapshotId}@v${request.session.expectedSnapshotVersion} !== current ${request.currentInventorySnapshotId}@v${request.currentInventoryVersion}.`,
      true,
      request.concurrentMovementDetected,
    );
  }

  if (request.concurrentMovementDetected) {
    return fail(
      CycleCountErrorCode.ConcurrentInventoryChange,
      'Concurrent inventory movement detected during cycle-count window; recount or fresh snapshot required.',
      false,
      true,
    );
  }

  if (
    !Array.isArray(request.expectedLines) ||
    request.expectedLines.length > MAX_COUNT_LINES ||
    !Array.isArray(request.submissions) ||
    request.submissions.length > MAX_COUNT_EVIDENCE_ITEMS
  ) {
    return fail(CycleCountErrorCode.MalformedInput, 'expectedLines or submissions exceed configured limits.');
  }

  const expectedByKey = new Map<string, CycleCountExpectedLineRef>();
  for (const line of request.expectedLines) {
    if (
      !line ||
      !isValidStrictId(line.lineKey) ||
      !isValidStrictId(line.productId) ||
      !isValidStrictId(line.baseUnitId) ||
      parseNonNegBigInt(line.expectedQtyScaled) === null
    ) {
      return fail(CycleCountErrorCode.MalformedInput, 'Invalid expected line entry.');
    }
    if (expectedByKey.has(line.lineKey)) {
      return fail(CycleCountErrorCode.MalformedInput, `Duplicate expected lineKey "${line.lineKey}".`);
    }
    const bucketCheck = validateCycleCountBucketNoDoubleCount(line.bucketSnapshot);
    if (!bucketCheck.valid || !bucketCheck.parsed) {
      return fail(bucketCheck.code ?? CycleCountErrorCode.BucketDoubleCount, bucketCheck.reason ?? 'Invalid bucket snapshot.');
    }
    const expQty = parseNonNegBigInt(line.expectedQtyScaled)!;
    if (expQty > bucketCheck.parsed.totalOnHand) {
      return fail(
        CycleCountErrorCode.BucketDoubleCount,
        `expectedQtyScaled (${expQty}) exceeds bucket totalOnHand (${bucketCheck.parsed.totalOnHand}) on line "${line.lineKey}".`,
      );
    }
    expectedByKey.set(line.lineKey, line);
  }

  // Group submissions by lineKey and detect duplicate/conflicting rounds
  const subsByLine = new Map<string, CountEvidenceSubmission[]>();
  const seenEvidence = new Set<string>();
  const seenOffline = new Set<string>();
  for (const sub of request.submissions) {
    if (seenEvidence.has(sub.evidenceId)) {
      return fail(CycleCountErrorCode.DuplicateCountSubmission, `Duplicate evidenceId "${sub.evidenceId}".`);
    }
    seenEvidence.add(sub.evidenceId);
    if (sub.offlineSubmissionId !== null) {
      if (seenOffline.has(sub.offlineSubmissionId)) {
        return fail(CycleCountErrorCode.DuplicateCountSubmission, `Duplicate offlineSubmissionId "${sub.offlineSubmissionId}".`);
      }
      seenOffline.add(sub.offlineSubmissionId);
    }
    const list = subsByLine.get(sub.lineKey) ?? [];
    list.push(sub);
    subsByLine.set(sub.lineKey, list);
  }

  const allKeys = [...new Set([...expectedByKey.keys(), ...subsByLine.keys()])].sort(compareAscii);
  const results: CycleCountVarianceLineResult[] = [];
  let exactMatchCount = 0;
  let shortageCount = 0;
  let surplusCount = 0;
  let mismatchCount = 0;
  let missingBatchCount = 0;
  let unexpectedBatchCount = 0;
  let unresolvedDiscrepancyCount = 0;

  for (const key of allKeys) {
    const exp = expectedByKey.get(key) ?? null;
    const subs = subsByLine.get(key) ?? [];

    // Select highest round; if multiple submissions share the highest round, mark unresolved_discrepancy
    let maxRound = 0;
    for (const s of subs) {
      if (s.countRound > maxRound) maxRound = s.countRound;
    }
    const topSubs = subs.filter((s) => s.countRound === maxRound);

    if (topSubs.length > 1) {
      unresolvedDiscrepancyCount += 1;
      results.push({
        lineKey: key,
        productId: exp?.productId ?? topSubs[0].productId,
        locationId: exp?.locationId ?? topSubs[0].locationId,
        batchId: exp?.batchId ?? topSubs[0].batchId,
        baseUnitId: exp?.baseUnitId ?? topSubs[0].baseUnitId,
        expectedQtyScaled: exp?.expectedQtyScaled ?? '0',
        countedQtyScaled: null,
        varianceQtyScaled: null,
        varianceAbsQtyScaled: null,
        varianceKind: 'unresolved_discrepancy',
        selectedEvidenceId: null,
        selectedCountRound: maxRound,
        detail: `Conflicting submissions (${topSubs.length}) exist at round ${maxRound} for line "${key}".`,
      });
      continue;
    }

    const chosen = topSubs[0] ?? null;

    if (exp === null && chosen !== null) {
      const counted = parseNonNegBigInt(chosen.countedQtyScaled);
      if (counted === null) {
        return fail(CycleCountErrorCode.QuantityOutOfRange, `Invalid countedQtyScaled on "${chosen.evidenceId}".`);
      }
      unexpectedBatchCount += 1;
      results.push({
        lineKey: key,
        productId: chosen.productId,
        locationId: chosen.locationId,
        batchId: chosen.batchId,
        baseUnitId: chosen.baseUnitId,
        expectedQtyScaled: '0',
        countedQtyScaled: chosen.countedQtyScaled,
        varianceQtyScaled: counted.toString(),
        varianceAbsQtyScaled: counted.toString(),
        varianceKind: 'unexpected_batch',
        selectedEvidenceId: chosen.evidenceId,
        selectedCountRound: chosen.countRound,
        detail: 'Physical count observed an unexpected batch/line absent from the authoritative snapshot.',
      });
      continue;
    }

    if (exp !== null && chosen === null) {
      if (exp.batchId !== null) {
        missingBatchCount += 1;
        results.push({
          lineKey: key,
          productId: exp.productId,
          locationId: exp.locationId,
          batchId: exp.batchId,
          baseUnitId: exp.baseUnitId,
          expectedQtyScaled: exp.expectedQtyScaled,
          countedQtyScaled: null,
          varianceQtyScaled: null,
          varianceAbsQtyScaled: null,
          varianceKind: 'missing_batch',
          selectedEvidenceId: null,
          selectedCountRound: null,
          detail: `Expected batch "${exp.batchId}" has no physical count evidence.`,
        });
      } else {
        unresolvedDiscrepancyCount += 1;
        results.push({
          lineKey: key,
          productId: exp.productId,
          locationId: exp.locationId,
          batchId: null,
          baseUnitId: exp.baseUnitId,
          expectedQtyScaled: exp.expectedQtyScaled,
          countedQtyScaled: null,
          varianceQtyScaled: null,
          varianceAbsQtyScaled: null,
          varianceKind: 'unresolved_discrepancy',
          selectedEvidenceId: null,
          selectedCountRound: null,
          detail: `Expected line "${key}" has no physical count evidence.`,
        });
      }
      continue;
    }

    // Both expected and chosen exist
    const expQty = parseNonNegBigInt(exp!.expectedQtyScaled)!;
    const countedQty = parseNonNegBigInt(chosen!.countedQtyScaled);
    if (countedQty === null) {
      return fail(CycleCountErrorCode.QuantityOutOfRange, `Invalid countedQtyScaled on "${chosen!.evidenceId}".`);
    }

    if (chosen!.isOfflineCaptured && !isValidStrictId(chosen!.offlineSubmissionId)) {
      unresolvedDiscrepancyCount += 1;
      results.push({
        lineKey: key,
        productId: exp!.productId,
        locationId: exp!.locationId,
        batchId: exp!.batchId,
        baseUnitId: exp!.baseUnitId,
        expectedQtyScaled: exp!.expectedQtyScaled,
        countedQtyScaled: chosen!.countedQtyScaled,
        varianceQtyScaled: null,
        varianceAbsQtyScaled: null,
        varianceKind: 'unresolved_discrepancy',
        selectedEvidenceId: chosen!.evidenceId,
        selectedCountRound: chosen!.countRound,
        detail: 'Offline count submission lacks required offlineSubmissionId.',
      });
      continue;
    }

    if (
      chosen!.productId !== exp!.productId ||
      chosen!.baseUnitId !== exp!.baseUnitId ||
      chosen!.locationId !== exp!.locationId
    ) {
      mismatchCount += 1;
      results.push({
        lineKey: key,
        productId: exp!.productId,
        locationId: exp!.locationId,
        batchId: exp!.batchId,
        baseUnitId: exp!.baseUnitId,
        expectedQtyScaled: exp!.expectedQtyScaled,
        countedQtyScaled: chosen!.countedQtyScaled,
        varianceQtyScaled: null,
        varianceAbsQtyScaled: null,
        varianceKind: 'mismatch',
        selectedEvidenceId: chosen!.evidenceId,
        selectedCountRound: chosen!.countRound,
        detail: 'Product, base unit, or location mismatch between snapshot and count evidence.',
      });
      continue;
    }

    if (chosen!.batchId !== exp!.batchId) {
      const kind: CycleCountVarianceKind = exp!.batchId !== null && chosen!.batchId === null
        ? 'missing_batch'
        : 'mismatch';
      if (kind === 'missing_batch') missingBatchCount += 1;
      else mismatchCount += 1;
      results.push({
        lineKey: key,
        productId: exp!.productId,
        locationId: exp!.locationId,
        batchId: exp!.batchId,
        baseUnitId: exp!.baseUnitId,
        expectedQtyScaled: exp!.expectedQtyScaled,
        countedQtyScaled: chosen!.countedQtyScaled,
        varianceQtyScaled: null,
        varianceAbsQtyScaled: null,
        varianceKind: kind,
        selectedEvidenceId: chosen!.evidenceId,
        selectedCountRound: chosen!.countRound,
        detail: `Batch identity mismatch: expected "${String(exp!.batchId)}", counted "${String(chosen!.batchId)}".`,
      });
      continue;
    }

    const diff = countedQty - expQty;
    const absDiff = diff < 0n ? -diff : diff;
    let kind: CycleCountVarianceKind;
    let detail: string;
    if (diff === 0n) {
      kind = 'exact_match';
      exactMatchCount += 1;
      detail = 'Physical count matches authoritative snapshot exactly.';
    } else if (diff < 0n) {
      kind = 'shortage';
      shortageCount += 1;
      detail = `Shortage of ${absDiff.toString()} scaled unit(s) relative to snapshot.`;
    } else {
      kind = 'surplus';
      surplusCount += 1;
      detail = `Surplus of ${absDiff.toString()} scaled unit(s) relative to snapshot.`;
    }

    results.push({
      lineKey: key,
      productId: exp!.productId,
      locationId: exp!.locationId,
      batchId: exp!.batchId,
      baseUnitId: exp!.baseUnitId,
      expectedQtyScaled: exp!.expectedQtyScaled,
      countedQtyScaled: chosen!.countedQtyScaled,
      varianceQtyScaled: diff.toString(),
      varianceAbsQtyScaled: absDiff.toString(),
      varianceKind: kind,
      selectedEvidenceId: chosen!.evidenceId,
      selectedCountRound: chosen!.countRound,
      detail,
    });
  }

  return deepFreeze({
    ok: true,
    code: null,
    reason: 'Cycle-count variances classified deterministically against authoritative snapshot (zero stock mutation).',
    sessionId: request.session.sessionId,
    expectedSnapshotId: request.session.expectedSnapshotId,
    expectedSnapshotVersion: request.session.expectedSnapshotVersion,
    currentInventoryVersion: request.currentInventoryVersion,
    staleSnapshotDetected: false,
    concurrentChangeDetected: false,
    lines: results,
    summary: {
      totalLines: results.length,
      exactMatchCount,
      shortageCount,
      surplusCount,
      mismatchCount,
      missingBatchCount,
      unexpectedBatchCount,
      unresolvedDiscrepancyCount,
    },
    mutatesInventoryDirectly: false,
    postsStockAdjustment: false,
    mutatesReservations: false,
    warehousePostingEnabled: false,
  });
}

// ---------------------------------------------------------------------------
// 6. Non-Posting Adjustment Proposal Governance (P3.3 Reference Only, NO_AI)
// ---------------------------------------------------------------------------

export async function evaluateAdjustmentProposal(
  request: CycleCountAdjustmentProposalRequest,
  idempotencyPort: IdempotencyPersistencePort = new UnavailableDurableIdempotencyAdapter(),
): Promise<CycleCountAdjustmentProposalDecision> {
  const deny = (
    code: CycleCountErrorCode,
    reason: string,
    durableIdempotency = false,
    reconciliationRequired = false,
  ): CycleCountAdjustmentProposalDecision =>
    deepFreeze({
      allowed: false,
      code,
      reason,
      proposalId: (request?.proposalId ?? 'unknown') as CycleCountAdjustmentProposalRequest['proposalId'],
      varianceCaseId: (request?.varianceCaseId ?? 'unknown') as CycleCountAdjustmentProposalRequest['varianceCaseId'],
      authorityTarget: WAREHOUSE_AUTHORITY_MAP.soleStockAuthority,
      referenceType: InventoryReferenceType.Count,
      adjustmentDirection: 'none',
      absoluteQtyScaled: '0',
      postingStatus: 'rejected',
      durableIdempotency,
      reconciliationRequired,
      blindRetryPermitted: false,
      postsStockAdjustment: false,
      mutatesInventoryDirectly: false,
      mutatesReservations: false,
      allowsAiAdjustments: false,
      warehousePostingEnabled: false,
    });

  const hostile = scanUntrustedInput(request);
  if (!hostile.ok) return deny(CycleCountErrorCode.HostileInput, hostile.reason ?? 'Hostile input rejected.');
  const forged = scanForForgedOverrides(request);
  if (forged !== null) return deny(CycleCountErrorCode.ForgedClientClaim, forged);

  if (request.priorAttemptAmbiguous === true) {
    return deny(
      CycleCountErrorCode.ReconciliationRequired,
      'Prior adjustment proposal outcome is ambiguous; blind retry is forbidden until reconciliation completes.',
      idempotencyPort.durable,
      true,
    );
  }

  if (
    !isValidStrictId(request.proposalId) ||
    !isValidStrictId(request.varianceCaseId) ||
    !isValidStrictId(request.idempotencyKey) ||
    !isValidStrictId(request.operationId) ||
    !isValidIsoUtc(request.occurredAtUtc) ||
    !isValidStrictId(request.productId) ||
    !isValidStrictId(request.baseUnitId) ||
    !isValidStrictId(request.countedByActorId) ||
    !isValidStrictId(request.initiatorActorId) ||
    !isValidBoundedText(request.reason)
  ) {
    return deny(CycleCountErrorCode.MalformedInput, 'Invalid adjustment proposal identifiers, timestamp, or reason.');
  }

  const sessionErr = validateSessionCore(request.session, request.targetTenantId);
  if (sessionErr !== null) {
    return deny(
      sessionErr.includes('tenant') ? CycleCountErrorCode.CrossTenantDenied : CycleCountErrorCode.MalformedInput,
      sessionErr,
    );
  }

  const auth = checkAuthAndWarehouse({
    tenantContext: request.tenantContext,
    principal: request.principal,
    targetTenantId: request.targetTenantId,
    warehouseAccessGrant: request.warehouseAccessGrant,
    warehouseId: request.session.warehouseId,
    mode: 'mutate',
    requiredPermissions: [INVENTORY_PERMISSIONS.ADJUST],
    isAiAdjustment: true,
  });
  if (!auth.ok) return deny(auth.code, auth.reason);

  if (
    request.snapshotStale ||
    request.currentInventorySnapshotId !== request.session.expectedSnapshotId ||
    request.currentInventoryVersion !== request.session.expectedSnapshotVersion
  ) {
    return deny(
      CycleCountErrorCode.StaleSnapshot,
      'Adjustment proposal blocked: inventory snapshot is stale relative to count session.',
    );
  }
  if (request.concurrentMovementDetected) {
    return deny(
      CycleCountErrorCode.ConcurrentInventoryChange,
      'Adjustment proposal blocked: concurrent inventory movement detected during count window.',
    );
  }

  const invErr = validateInvestigationEvidence(request.investigation, request);
  if (invErr !== null) return deny(CycleCountErrorCode.MissingInvestigationEvidence, invErr);

  // Strict SoD: approver must differ from counter, investigator, and initiator
  const approverId = request.principal.actorId;
  if (
    approverId === request.countedByActorId ||
    approverId === request.investigation.investigatedByActorId ||
    approverId === request.initiatorActorId
  ) {
    return deny(
      CycleCountErrorCode.SodViolation,
      'SoD violation: adjustment proposal approver must differ from counter, investigator, and initiator.',
    );
  }
  if (!isValidStrictId(request.approvalRefId)) {
    return deny(
      CycleCountErrorCode.MissingApprovalEvidence,
      'Adjustment proposal requires a valid approvalRefId.',
    );
  }

  const bucketCheck = validateCycleCountBucketNoDoubleCount(request.bucketSnapshot);
  if (!bucketCheck.valid) {
    return deny(bucketCheck.code ?? CycleCountErrorCode.BucketDoubleCount, bucketCheck.reason ?? 'Bucket snapshot invalid.');
  }

  if (
    request.varianceKind === 'unresolved_discrepancy' ||
    request.varianceKind === 'mismatch'
  ) {
    return deny(
      CycleCountErrorCode.UnresolvedDiscrepancyBlocked,
      `Adjustment proposal blocked for "${request.varianceKind}" variance; resolve discrepancy and recount first.`,
    );
  }

  const varianceQty = parseSignedBigInt(request.varianceQtyScaled);
  if (varianceQty === null) {
    return deny(CycleCountErrorCode.QuantityOutOfRange, 'varianceQtyScaled must be a valid signed integer string.');
  }
  const absQty = varianceQty < 0n ? -varianceQty : varianceQty;
  if (request.varianceKind === 'exact_match' || absQty === 0n) {
    return deny(
      CycleCountErrorCode.MalformedInput,
      'Cannot generate an adjustment proposal for zero/exact_match variance.',
    );
  }
  if (
    (request.varianceKind === 'shortage' && varianceQty > 0n) ||
    (request.varianceKind === 'surplus' && varianceQty < 0n)
  ) {
    return deny(
      CycleCountErrorCode.MalformedInput,
      `varianceQtyScaled sign conflicts with varianceKind "${request.varianceKind}".`,
    );
  }

  // Unresolved P7-OD-03 variance threshold approval gate
  if (!request.ownerVarianceThresholdPolicyApproved) {
    return deny(
      CycleCountErrorCode.PolicyGateBlocked,
      'Adjustment proposal blocked pending unresolved P7-OD-03_cycle_count_variance_approval_thresholds.',
    );
  }

  const fp = computeCanonicalRequestFingerprintSha256('warehouse.cycle_count.propose_adjustment', {
    proposalId: request.proposalId,
    varianceCaseId: request.varianceCaseId,
    sessionId: request.session.sessionId,
    productId: request.productId,
    batchId: request.batchId,
    varianceKind: request.varianceKind,
    varianceQtyScaled: request.varianceQtyScaled,
  });
  if (!fp.ok) return deny(CycleCountErrorCode.HostileInput, fp.reason);

  const idem = await checkCycleCountIdempotency({
    tenantId: request.targetTenantId,
    operationType: 'warehouse.cycle_count.propose_adjustment',
    idempotencyKey: request.idempotencyKey,
    requestHashSha256: fp.digestSha256,
    port: idempotencyPort,
  });
  if (!idem.allowed) {
    return deny(
      idem.code ?? CycleCountErrorCode.IdempotencyBlocked,
      idem.reason,
      idem.durableIdempotency,
      idem.reconciliationRequired,
    );
  }
  if (!idempotencyPort.durable || !idempotencyPort.crossProcessSafe) {
    return deny(
      CycleCountErrorCode.PersistenceUnavailable,
      'Adjustment proposal requires a durable, cross-process safe idempotency store (RC-IDEM-01 / RC-DB-01).',
    );
  }

  return deepFreeze({
    allowed: true,
    code: null,
    reason: 'Non-posting adjustment proposal generated for P3.3 StockLedgerService review (WAREHOUSE_POSTING_DISABLED; zero stock mutation).',
    proposalId: request.proposalId,
    varianceCaseId: request.varianceCaseId,
    authorityTarget: WAREHOUSE_AUTHORITY_MAP.soleStockAuthority,
    referenceType: InventoryReferenceType.Count,
    adjustmentDirection: varianceQty < 0n ? 'adjustment_out' : 'adjustment_in',
    absoluteQtyScaled: absQty.toString(),
    postingStatus: 'blocked_warehouse_posting_disabled',
    durableIdempotency: idem.durableIdempotency,
    reconciliationRequired: false,
    blindRetryPermitted: false,
    postsStockAdjustment: false,
    mutatesInventoryDirectly: false,
    mutatesReservations: false,
    allowsAiAdjustments: false,
    warehousePostingEnabled: false,
  });
}

export function inspectCycleCountGovernanceReadiness(): CycleCountGovReadinessSnapshot {
  return deepFreeze({
    contractVersion: WAREHOUSE_CYCLE_COUNT_CONTRACT_VERSION,
    nonClaims: WAREHOUSE_CYCLE_COUNT_NON_CLAIMS,
    unresolvedPolicies: UNRESOLVED_CYCLE_COUNT_POLICY_DECISIONS,
    openBlockers: WAREHOUSE_RELIABILITY_BLOCKERS,
  });
}
