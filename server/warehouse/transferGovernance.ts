/**
 * P7.12 — Deterministic Bin Transfers, Inter-Warehouse Transfers &
 * In-Transit Control Governance Engine.
 *
 * Pure server-side workflow governance module reusing canonical P3.3, P3.4,
 * P3.5, P4/P6 transfer contracts, and P7.03–P7.11 foundations:
 * - P3.3 `StockLedgerService` remains SOLE stock ledger and movement authority.
 * - P3.5 `ReservationLifecycleService` remains SOLE reservation authority.
 * - P6 Sales & Order Management remains SOLE sales/fulfilment demand authority.
 * - Zero stock posting, zero silent inventory adjustments, zero reservation mutations.
 * - `WAREHOUSE_POSTING_DISABLED` remains strictly enforced.
 *
 * Security & Purity Guarantees:
 * - Zero `Date.now`, `new Date`, `Math.random`, `parseFloat`, `.toFixed`,
 *   `.localeCompare`, `process.env`, `localStorage`, filesystem, or network.
 * - Hostile input scanning, forged override rejection, and deeply frozen outputs.
 */

import { BatchLifecycleStatus, validateIsoDateOnly } from '../../src/shared/batchInventory.ts';
import { ActorKind, evaluateGovernanceGuard, type PermissionCode } from '../../src/shared/security.ts';
import { TRANSFER_PERMISSIONS } from '../../src/shared/transferContracts.ts';
import { WAREHOUSE_PERMISSIONS } from '../../src/shared/warehouse.ts';
import {
  WarehouseLocationStatus,
  WarehouseLocationType,
  type WarehouseLocationRecord,
} from '../../src/shared/warehouseLocationContracts.ts';
import {
  WAREHOUSE_RELIABILITY_BLOCKERS,
  WarehouseReliabilityErrorCode,
  type IdempotencyPersistencePort,
} from '../../src/shared/warehouseReliabilityContracts.ts';
import { HandlingUnitStatus } from '../../src/shared/warehouseStockDimensions.ts';
import {
  MAX_TRANSFER_DISCREPANCIES,
  MAX_TRANSFER_LINES,
  MAX_TRANSFER_REASON_LENGTH,
  TERMINAL_TRANSFER_GOV_STATUSES,
  TransferGovErrorCode,
  TransferGovernanceStatus,
  UNRESOLVED_TRANSFER_POLICY_DECISIONS,
  WAREHOUSE_TRANSFER_GOV_CONTRACT_VERSION,
  WAREHOUSE_TRANSFER_GOV_NON_CLAIMS,
  type BinTransferAction,
  type BinTransferDecision,
  type BinTransferRequest,
  type InTransitProjectionCheckInput,
  type InterWarehouseTransferDecision,
  type InterWarehouseTransferRequest,
  type TransferCancellationOrRecoveryDecision,
  type TransferCancellationOrRecoveryRequest,
  type TransferDiscrepancyEvidence,
  type TransferGovLineItem,
  type TransferGovReadinessSnapshot,
  type TransferPartialReceiptDecision,
  type TransferPartialReceiptRequest,
  type TransferQuantityAccountingRef,
  type WarehouseTransferCommandKind,
} from '../../src/shared/warehouseTransferGovernanceContracts.ts';
import {
  TransferWorkflowStatus,
  WAREHOUSE_WORKFLOW_CONTRACT_VERSION,
} from '../../src/shared/warehouseWorkflowContracts.ts';
import { evaluateWarehouseWorkflowTransition } from '../../src/shared/warehouseWorkflowValidators.ts';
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

const ALWAYS_FORBIDDEN_KEYS: ReadonlySet<string> = new Set([
  'bypassauth',
  'bypasssod',
  'overrideaiguard',
  'enablewarehouseposting',
  'posttoledger',
  'silentlyadjustinventory',
  'blindretrypermitted',
  'consumereservation',
  'mutatereservation',
  'doublecountsintransitstock',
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

const ALLOWED_TRANSFER_LOCATION_TYPES: ReadonlySet<WarehouseLocationType> = new Set([
  WarehouseLocationType.Storage,
  WarehouseLocationType.Picking,
]);

const BIN_TRANSITIONS: Readonly<Record<BinTransferAction, {
  readonly from: ReadonlySet<TransferGovernanceStatus>;
  readonly to: TransferGovernanceStatus;
}>> = Object.freeze({
  authorize: {
    from: new Set([TransferGovernanceStatus.Draft]),
    to: TransferGovernanceStatus.Authorized,
  },
  dispatch: {
    from: new Set([TransferGovernanceStatus.Authorized]),
    to: TransferGovernanceStatus.DispatchedInTransit,
  },
  receive_partial: {
    from: new Set([TransferGovernanceStatus.DispatchedInTransit, TransferGovernanceStatus.PartiallyReceived]),
    to: TransferGovernanceStatus.PartiallyReceived,
  },
  receive_full: {
    from: new Set([TransferGovernanceStatus.DispatchedInTransit, TransferGovernanceStatus.PartiallyReceived]),
    to: TransferGovernanceStatus.Received,
  },
  report_discrepancy: {
    from: new Set([TransferGovernanceStatus.DispatchedInTransit, TransferGovernanceStatus.PartiallyReceived]),
    to: TransferGovernanceStatus.Discrepancy,
  },
  cancel: {
    from: new Set([TransferGovernanceStatus.Draft, TransferGovernanceStatus.Authorized]),
    to: TransferGovernanceStatus.Cancelled,
  },
  mark_reconciliation_required: {
    from: new Set([
      TransferGovernanceStatus.Draft,
      TransferGovernanceStatus.Authorized,
      TransferGovernanceStatus.DispatchedInTransit,
      TransferGovernanceStatus.PartiallyReceived,
      TransferGovernanceStatus.Discrepancy,
    ]),
    to: TransferGovernanceStatus.ReconciliationRequired,
  },
});

const INTER_WH_COMMAND_TARGETS: Readonly<Record<WarehouseTransferCommandKind, TransferWorkflowStatus>> =
  Object.freeze({
    submit: TransferWorkflowStatus.Submitted,
    approve: TransferWorkflowStatus.Approved,
    dispatch: TransferWorkflowStatus.DispatchedPendingPosting,
    handover: TransferWorkflowStatus.InTransit,
    arrive_inspection: TransferWorkflowStatus.ReceivingInspection,
    record_discrepancy: TransferWorkflowStatus.DiscrepancyReview,
    close_reconciled: TransferWorkflowStatus.ClosedReconciled,
    cancel: TransferWorkflowStatus.Cancelled,
  });

const QTY_KEYS: readonly (keyof TransferQuantityAccountingRef)[] = Object.freeze([
  'expectedQtyScaled',
  'dispatchedQtyScaled',
  'receivedGoodQtyScaled',
  'receivedDamagedQtyScaled',
  'discrepantQtyScaled',
  'inTransitQtyScaled',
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

function isValidBoundedText(raw: unknown, maxLen = MAX_TRANSFER_REASON_LENGTH): raw is string {
  return (
    typeof raw === 'string' &&
    raw.length > 0 &&
    raw.length <= maxLen &&
    raw === raw.trim() &&
    !CONTROL_CHAR_PATTERN.test(raw)
  );
}

function parseNonNegBigInt(raw: unknown): bigint | null {
  if (typeof raw !== 'string' || !UNSIGNED_INT_PATTERN.test(raw)) return null;
  try {
    const n = BigInt(raw);
    return n >= 0n ? n : null;
  } catch {
    return null;
  }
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

function checkAuthAndWarehouses(params: {
  readonly tenantContext: BinTransferRequest['tenantContext'];
  readonly principal: BinTransferRequest['principal'];
  readonly targetTenantId: BinTransferRequest['targetTenantId'];
  readonly warehouseAccessGrant: BinTransferRequest['warehouseAccessGrant'];
  readonly requiredPermission: PermissionCode;
  readonly warehouseIds: readonly string[];
}): { readonly ok: true } | { readonly ok: false; readonly code: TransferGovErrorCode; readonly reason: string } {
  const tc = params.tenantContext;
  if (!tc || tc.source !== 'auth_token' || tc.isolationMode !== 'strict_row_scoped' || !isValidStrictId(tc.tenantId)) {
    return {
      ok: false,
      code: TransferGovErrorCode.UnverifiedTenantContext,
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
      code: TransferGovErrorCode.CrossTenantDenied,
      reason: 'Cross-tenant transfer operation denied.',
    };
  }
  if (params.principal.actorKind === ActorKind.AiAgent) {
    return {
      ok: false,
      code: TransferGovErrorCode.AiMutationForbidden,
      reason: 'AI actors are permanently prohibited from authorizing transfers, receipts, adjustments, or dispatch (NO_AI).',
    };
  }
  const gov = evaluateGovernanceGuard({
    principal: params.principal,
    targetTenantId: tc.tenantId,
    requiredPermission: params.requiredPermission,
    isStateMutating: true,
  });
  if (!gov.allowed) {
    return {
      ok: false,
      code: TransferGovErrorCode.PermissionDenied,
      reason: gov.reason,
    };
  }
  const grant = params.warehouseAccessGrant;
  if (!grant || grant.status !== 'explicit_allowlist' || grant.source !== 'server_verified_allowlist') {
    return {
      ok: false,
      code: TransferGovErrorCode.WarehouseAccessUnavailable,
      reason: 'Server-verified WarehouseAccessGrant allowlist is unavailable (MW-GAP-10).',
    };
  }
  if (grant.tenantId !== tc.tenantId) {
    return {
      ok: false,
      code: TransferGovErrorCode.CrossTenantDenied,
      reason: 'WarehouseAccessGrant tenant mismatch.',
    };
  }
  const allowed = new Set<string>(grant.allowedWarehouseIds);
  for (const wh of params.warehouseIds) {
    if (!isValidStrictId(wh)) {
      return {
        ok: false,
        code: TransferGovErrorCode.DualWarehouseScopeInvalid,
        reason: `Invalid warehouseId "${String(wh)}".`,
      };
    }
    if (!allowed.has(wh)) {
      return {
        ok: false,
        code: TransferGovErrorCode.WarehouseAccessDenied,
        reason: `Actor is not authorized for warehouse "${wh}".`,
      };
    }
  }
  return { ok: true };
}

function isTransferLocationEligible(
  loc: WarehouseLocationRecord | null | undefined,
  tenantId: string,
  warehouseId: string,
): { readonly ok: true } | { readonly ok: false; readonly reason: string } {
  if (!loc || !loc.identity || !loc.lifecycle) {
    return { ok: false, reason: 'Location record is missing or malformed.' };
  }
  if (loc.identity.tenantId !== tenantId) {
    return { ok: false, reason: `Location "${loc.identity.code}" tenant mismatch.` };
  }
  if (loc.identity.warehouseId !== warehouseId) {
    return { ok: false, reason: `Location "${loc.identity.code}" warehouse mismatch.` };
  }
  if (loc.lifecycle.status !== WarehouseLocationStatus.Active) {
    return { ok: false, reason: `Location "${loc.identity.code}" is not active (${loc.lifecycle.status}).` };
  }
  if (!ALLOWED_TRANSFER_LOCATION_TYPES.has(loc.identity.type)) {
    return {
      ok: false,
      reason: `Location "${loc.identity.code}" type "${loc.identity.type}" is ineligible for transfer stock (only Storage/Picking allowed).`,
    };
  }
  return { ok: true };
}

function mapWfCode(code: string | null): TransferGovErrorCode {
  if (code === 'WAREHOUSE_POSTING_DISABLED') return TransferGovErrorCode.PostingDisabled;
  if (code === 'WH_WF_TERMINAL_STATE_LOCKED') return TransferGovErrorCode.TerminalStateLocked;
  if (code === 'WH_WF_AI_MUTATION_FORBIDDEN') return TransferGovErrorCode.AiMutationForbidden;
  if (code === 'WH_WF_POLICY_GATE_BLOCKED') return TransferGovErrorCode.PolicyGateBlocked;
  if (code === 'WH_WF_SOD_VIOLATION') return TransferGovErrorCode.SodViolation;
  if (code === 'WH_WF_MISSING_APPROVAL_EVIDENCE') return TransferGovErrorCode.MissingApprovalEvidence;
  if (code === 'WH_WF_VERSION_CONFLICT') return TransferGovErrorCode.VersionConflict;
  if (code === 'WH_WF_WAREHOUSE_ACCESS_DENIED') return TransferGovErrorCode.WarehouseAccessDenied;
  if (code === 'WH_WF_WAREHOUSE_ACCESS_UNAVAILABLE') return TransferGovErrorCode.WarehouseAccessUnavailable;
  if (code === 'WH_WF_PERMISSION_DENIED') return TransferGovErrorCode.PermissionDenied;
  return TransferGovErrorCode.IllegalTransition;
}

// ---------------------------------------------------------------------------
// 1. Quantity Conservation & In-Transit Anti-Double-Counting Validators
// ---------------------------------------------------------------------------

export interface TransferQuantityConservationResult {
  readonly valid: boolean;
  readonly code: TransferGovErrorCode | null;
  readonly reason: string | null;
  readonly parsed: {
    readonly expected: bigint;
    readonly dispatched: bigint;
    readonly receivedGood: bigint;
    readonly receivedDamaged: bigint;
    readonly discrepant: bigint;
    readonly inTransit: bigint;
  } | null;
}

/**
 * Exact BigInt conservation check (`QUANTITY_SCALE = 1000`):
 * - `expected > 0`
 * - `dispatched <= expected`
 * - `receivedGood + receivedDamaged + discrepant + inTransit === dispatched`
 */
export function validateTransferQuantityConservation(raw: unknown): TransferQuantityConservationResult {
  const scan = scanUntrustedInput(raw);
  if (!scan.ok) {
    return deepFreeze({
      valid: false,
      code: TransferGovErrorCode.HostileInput,
      reason: scan.reason ?? 'Hostile input rejected.',
      parsed: null,
    });
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return deepFreeze({
      valid: false,
      code: TransferGovErrorCode.MalformedInput,
      reason: 'quantities must be a plain object.',
      parsed: null,
    });
  }
  const rec = raw as Record<string, unknown>;
  for (const key of Reflect.ownKeys(rec)) {
    if (typeof key !== 'string' || !(QTY_KEYS as readonly string[]).includes(key)) {
      return deepFreeze({
        valid: false,
        code: TransferGovErrorCode.MalformedInput,
        reason: `Unexpected key "${String(key)}" in transfer quantities.`,
        parsed: null,
      });
    }
  }
  const expected = parseNonNegBigInt(rec.expectedQtyScaled);
  const dispatched = parseNonNegBigInt(rec.dispatchedQtyScaled);
  const receivedGood = parseNonNegBigInt(rec.receivedGoodQtyScaled);
  const receivedDamaged = parseNonNegBigInt(rec.receivedDamagedQtyScaled);
  const discrepant = parseNonNegBigInt(rec.discrepantQtyScaled);
  const inTransit = parseNonNegBigInt(rec.inTransitQtyScaled);

  if (
    expected === null ||
    expected <= 0n ||
    dispatched === null ||
    receivedGood === null ||
    receivedDamaged === null ||
    discrepant === null ||
    inTransit === null
  ) {
    return deepFreeze({
      valid: false,
      code: TransferGovErrorCode.MalformedInput,
      reason: 'expectedQtyScaled must be positive and all other transfer quantities must be non-negative integer strings.',
      parsed: null,
    });
  }
  if (dispatched > expected) {
    return deepFreeze({
      valid: false,
      code: TransferGovErrorCode.QuantityConservationViolation,
      reason: `Dispatched quantity (${dispatched}) exceeds expected (${expected}).`,
      parsed: null,
    });
  }
  const sum = receivedGood + receivedDamaged + discrepant + inTransit;
  if (sum !== dispatched) {
    return deepFreeze({
      valid: false,
      code: TransferGovErrorCode.QuantityConservationViolation,
      reason: `Quantity conservation violation: good(${receivedGood}) + damaged(${receivedDamaged}) + discrepant(${discrepant}) + inTransit(${inTransit}) = ${sum} !== dispatched(${dispatched}).`,
      parsed: null,
    });
  }
  return deepFreeze({
    valid: true,
    code: null,
    reason: null,
    parsed: { expected, dispatched, receivedGood, receivedDamaged, discrepant, inTransit },
  });
}

/**
 * Ensures in-transit stock is NEVER double-counted into source available,
 * destination available, or ATP projections.
 */
export function validateInTransitNoDoubleCount(raw: InTransitProjectionCheckInput): {
  readonly valid: boolean;
  readonly code: TransferGovErrorCode | null;
  readonly reason: string | null;
} {
  const scan = scanUntrustedInput(raw);
  if (!scan.ok) {
    return deepFreeze({ valid: false, code: TransferGovErrorCode.HostileInput, reason: scan.reason ?? 'Hostile input.' });
  }
  if (
    raw.inTransitIncludedInSourceAvailable ||
    raw.inTransitIncludedInDestinationAvailable ||
    raw.inTransitIncludedInAtp
  ) {
    return deepFreeze({
      valid: false,
      code: TransferGovErrorCode.InTransitDoubleCount,
      reason: 'In-transit stock cannot be counted in source available, destination available, or ATP projections.',
    });
  }
  const total = parseNonNegBigInt(raw.totalSystemOnHandQtyScaled);
  const srcAvail = parseNonNegBigInt(raw.sourceAvailableQtyScaled);
  const dstAvail = parseNonNegBigInt(raw.destinationAvailableQtyScaled);
  const atp = parseNonNegBigInt(raw.atpQtyScaled);
  const inTransit = parseNonNegBigInt(raw.inTransitQtyScaled);

  if (total === null || srcAvail === null || dstAvail === null || atp === null || inTransit === null) {
    return deepFreeze({
      valid: false,
      code: TransferGovErrorCode.MalformedInput,
      reason: 'All in-transit projection quantities must be non-negative integer strings.',
    });
  }
  if (srcAvail + dstAvail + inTransit > total) {
    return deepFreeze({
      valid: false,
      code: TransferGovErrorCode.InTransitDoubleCount,
      reason: `In-transit double-count violation: source(${srcAvail}) + destination(${dstAvail}) + inTransit(${inTransit}) > totalOnHand(${total}).`,
    });
  }
  if (atp > srcAvail + dstAvail) {
    return deepFreeze({
      valid: false,
      code: TransferGovErrorCode.InTransitDoubleCount,
      reason: `ATP inflation violation: atp(${atp}) exceeds source(${srcAvail}) + destination(${dstAvail}) excluding in-transit.`,
    });
  }
  return deepFreeze({ valid: true, code: null, reason: null });
}

function validateTransferLines(lines: readonly TransferGovLineItem[]): {
  readonly ok: boolean;
  readonly code: TransferGovErrorCode | null;
  readonly reason: string | null;
  readonly totalExpected: bigint;
  readonly totalDispatched: bigint;
  readonly totalReceivedGood: bigint;
  readonly totalReceivedDamaged: bigint;
  readonly totalDiscrepant: bigint;
  readonly totalInTransit: bigint;
  readonly lineIds: Set<string>;
} {
  const empty = new Set<string>();
  if (!Array.isArray(lines) || lines.length === 0 || lines.length > MAX_TRANSFER_LINES) {
    return {
      ok: false,
      code: TransferGovErrorCode.MalformedInput,
      reason: `lines must contain between 1 and ${MAX_TRANSFER_LINES} entries.`,
      totalExpected: 0n,
      totalDispatched: 0n,
      totalReceivedGood: 0n,
      totalReceivedDamaged: 0n,
      totalDiscrepant: 0n,
      totalInTransit: 0n,
      lineIds: empty,
    };
  }
  const seenLineIds = new Set<string>();
  const seenHuIds = new Set<string>();
  let totalExpected = 0n;
  let totalDispatched = 0n;
  let totalReceivedGood = 0n;
  let totalReceivedDamaged = 0n;
  let totalDiscrepant = 0n;
  let totalInTransit = 0n;

  for (const line of lines) {
    if (
      !line ||
      !isValidStrictId(line.lineId) ||
      !isValidStrictId(line.productId) ||
      !isValidStrictId(line.baseUnitId) ||
      (line.packagingId !== null && !isValidStrictId(line.packagingId)) ||
      (line.batchId !== null && !isValidStrictId(line.batchId))
    ) {
      return {
        ok: false,
        code: TransferGovErrorCode.MalformedInput,
        reason: 'Invalid transfer line identifiers.',
        totalExpected,
        totalDispatched,
        totalReceivedGood,
        totalReceivedDamaged,
        totalDiscrepant,
        totalInTransit,
        lineIds: seenLineIds,
      };
    }
    if (seenLineIds.has(line.lineId)) {
      return {
        ok: false,
        code: TransferGovErrorCode.DuplicateLineOrRef,
        reason: `Duplicate transfer lineId "${line.lineId}".`,
        totalExpected,
        totalDispatched,
        totalReceivedGood,
        totalReceivedDamaged,
        totalDiscrepant,
        totalInTransit,
        lineIds: seenLineIds,
      };
    }
    seenLineIds.add(line.lineId);

    if (line.handlingUnitId !== null) {
      if (!isValidStrictId(line.handlingUnitId)) {
        return {
          ok: false,
          code: TransferGovErrorCode.MalformedInput,
          reason: `Invalid handlingUnitId on line "${line.lineId}".`,
          totalExpected,
          totalDispatched,
          totalReceivedGood,
          totalReceivedDamaged,
          totalDiscrepant,
          totalInTransit,
          lineIds: seenLineIds,
        };
      }
      if (seenHuIds.has(line.handlingUnitId)) {
        return {
          ok: false,
          code: TransferGovErrorCode.DuplicateLineOrRef,
          reason: `Duplicate handlingUnitId "${line.handlingUnitId}" across transfer lines.`,
          totalExpected,
          totalDispatched,
          totalReceivedGood,
          totalReceivedDamaged,
          totalDiscrepant,
          totalInTransit,
          lineIds: seenLineIds,
        };
      }
      seenHuIds.add(line.handlingUnitId);
    }

    if (
      line.handlingUnitStatus === HandlingUnitStatus.Damaged ||
      line.handlingUnitStatus === HandlingUnitStatus.Retired
    ) {
      return {
        ok: false,
        code: TransferGovErrorCode.HandlingUnitIneligible,
        reason: `Handling unit on line "${line.lineId}" has ineligible status "${line.handlingUnitStatus}".`,
        totalExpected,
        totalDispatched,
        totalReceivedGood,
        totalReceivedDamaged,
        totalDiscrepant,
        totalInTransit,
        lineIds: seenLineIds,
      };
    }
    if (
      line.batchLifecycleStatus !== null &&
      line.batchLifecycleStatus !== BatchLifecycleStatus.Active
    ) {
      return {
        ok: false,
        code: TransferGovErrorCode.BatchOrExpiryInvalid,
        reason: `Batch on line "${line.lineId}" has ineligible status "${line.batchLifecycleStatus}".`,
        totalExpected,
        totalDispatched,
        totalReceivedGood,
        totalReceivedDamaged,
        totalDiscrepant,
        totalInTransit,
        lineIds: seenLineIds,
      };
    }
    if (line.expiryDate !== null && !validateIsoDateOnly(line.expiryDate, 'expiryDate').valid) {
      return {
        ok: false,
        code: TransferGovErrorCode.BatchOrExpiryInvalid,
        reason: `Invalid expiryDate "${line.expiryDate}" on line "${line.lineId}".`,
        totalExpected,
        totalDispatched,
        totalReceivedGood,
        totalReceivedDamaged,
        totalDiscrepant,
        totalInTransit,
        lineIds: seenLineIds,
      };
    }

    const q = validateTransferQuantityConservation(line.quantities);
    if (!q.valid || !q.parsed) {
      return {
        ok: false,
        code: q.code ?? TransferGovErrorCode.QuantityConservationViolation,
        reason: `Line "${line.lineId}": ${q.reason ?? 'Quantity conservation failed.'}`,
        totalExpected,
        totalDispatched,
        totalReceivedGood,
        totalReceivedDamaged,
        totalDiscrepant,
        totalInTransit,
        lineIds: seenLineIds,
      };
    }
    totalExpected += q.parsed.expected;
    totalDispatched += q.parsed.dispatched;
    totalReceivedGood += q.parsed.receivedGood;
    totalReceivedDamaged += q.parsed.receivedDamaged;
    totalDiscrepant += q.parsed.discrepant;
    totalInTransit += q.parsed.inTransit;
  }

  return {
    ok: true,
    code: null,
    reason: null,
    totalExpected,
    totalDispatched,
    totalReceivedGood,
    totalReceivedDamaged,
    totalDiscrepant,
    totalInTransit,
    lineIds: seenLineIds,
  };
}

function validateDiscrepancies(
  discrepancies: readonly TransferDiscrepancyEvidence[],
  validLineIds: Set<string>,
): { readonly ok: boolean; readonly code: TransferGovErrorCode | null; readonly reason: string | null; readonly openCount: number } {
  if (!Array.isArray(discrepancies) || discrepancies.length > MAX_TRANSFER_DISCREPANCIES) {
    return {
      ok: false,
      code: TransferGovErrorCode.MalformedInput,
      reason: `discrepancies must be an array with at most ${MAX_TRANSFER_DISCREPANCIES} entries.`,
      openCount: 0,
    };
  }
  const seenIds = new Set<string>();
  let openCount = 0;
  for (const d of discrepancies) {
    if (
      !d ||
      !isValidStrictId(d.discrepancyId) ||
      !isValidStrictId(d.lineId) ||
      !isValidStrictId(d.reportedByActorId) ||
      !isValidBoundedText(d.reason) ||
      typeof d.resolved !== 'boolean'
    ) {
      return { ok: false, code: TransferGovErrorCode.DiscrepancyEvidenceRequired, reason: 'Invalid discrepancy evidence record.', openCount };
    }
    if (seenIds.has(d.discrepancyId)) {
      return { ok: false, code: TransferGovErrorCode.DuplicateLineOrRef, reason: `Duplicate discrepancyId "${d.discrepancyId}".`, openCount };
    }
    seenIds.add(d.discrepancyId);
    if (!validLineIds.has(d.lineId)) {
      return { ok: false, code: TransferGovErrorCode.MalformedInput, reason: `Discrepancy "${d.discrepancyId}" references unknown lineId "${d.lineId}".`, openCount };
    }
    const qty = parseNonNegBigInt(d.quantityScaled);
    if (qty === null || qty <= 0n) {
      return { ok: false, code: TransferGovErrorCode.MalformedInput, reason: `Discrepancy "${d.discrepancyId}" quantityScaled must be positive.`, openCount };
    }
    if (!d.resolved) openCount += 1;
  }
  return { ok: true, code: null, reason: null, openCount };
}

// ---------------------------------------------------------------------------
// 2. Durable Idempotency Gate
// ---------------------------------------------------------------------------

export async function checkTransferIdempotency(params: {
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
        ? TransferGovErrorCode.PersistenceUnavailable
        : decision.allowExecution
          ? null
          : TransferGovErrorCode.IdempotencyBlocked,
    reason: decision.reason,
    reconciliationRequired: decision.reconciliationRequired,
    durableIdempotency: port.durable,
    kind: decision.kind,
  });
}

// ---------------------------------------------------------------------------
// 3. Internal Bin Transfer Evaluator (Same Warehouse, Two Active Locations)
// ---------------------------------------------------------------------------

function denyBin(
  req: Partial<BinTransferRequest>,
  code: TransferGovErrorCode,
  reason: string,
  extras?: {
    readonly totalDispatchedQtyScaled?: string;
    readonly totalInTransitQtyScaled?: string;
    readonly durableIdempotency?: boolean;
    readonly reconciliationRequired?: boolean;
  },
): BinTransferDecision {
  return deepFreeze({
    allowed: false,
    code,
    reason,
    binTransferId: (req.binTransferId ?? 'unknown') as BinTransferRequest['binTransferId'],
    warehouseId: (req.warehouseId ?? 'unknown') as BinTransferRequest['warehouseId'],
    sourceLocationId: req.sourceLocation?.identity?.locationId ?? null,
    destinationLocationId: req.destinationLocation?.identity?.locationId ?? null,
    nextStatus: null,
    nextVersion: null,
    totalDispatchedQtyScaled: extras?.totalDispatchedQtyScaled ?? '0',
    totalInTransitQtyScaled: extras?.totalInTransitQtyScaled ?? '0',
    durableIdempotency: extras?.durableIdempotency ?? false,
    reconciliationRequired: extras?.reconciliationRequired ?? false,
    retryAllowed: false,
    silentlyAdjustsInventory: false,
    modifiesStockLedger: false,
    invokesStockLedgerService: false,
    mutatesReservations: false,
    warehousePostingEnabled: false,
  });
}

export async function evaluateBinTransfer(
  request: BinTransferRequest,
  idempotencyPort: IdempotencyPersistencePort = new UnavailableDurableIdempotencyAdapter(),
): Promise<BinTransferDecision> {
  const hostile = scanUntrustedInput(request);
  if (!hostile.ok) {
    return denyBin(request, TransferGovErrorCode.HostileInput, hostile.reason ?? 'Hostile input rejected.');
  }
  const forged = scanForForgedOverrides(request);
  if (forged !== null) {
    return denyBin(request, TransferGovErrorCode.ForgedClientClaim, forged);
  }
  if (
    !isValidStrictId(request.binTransferId) ||
    !isValidStrictId(request.idempotencyKey) ||
    !isValidStrictId(request.operationId) ||
    !isValidStrictId(request.initiatorActorId) ||
    !isValidIsoUtc(request.occurredAtUtc)
  ) {
    return denyBin(request, TransferGovErrorCode.MalformedInput, 'Invalid bin transfer identifiers or timestamp.');
  }

  const auth = checkAuthAndWarehouses({
    tenantContext: request.tenantContext,
    principal: request.principal,
    targetTenantId: request.targetTenantId,
    warehouseAccessGrant: request.warehouseAccessGrant,
    requiredPermission: WAREHOUSE_PERMISSIONS.UPDATE,
    warehouseIds: [request.warehouseId],
  });
  if (!auth.ok) {
    return denyBin(request, auth.code, auth.reason);
  }

  if (TERMINAL_TRANSFER_GOV_STATUSES.has(request.currentStatus)) {
    return denyBin(
      request,
      TransferGovErrorCode.TerminalStateLocked,
      `Terminal bin transfer status "${request.currentStatus}" cannot transition.`,
    );
  }
  const rule = BIN_TRANSITIONS[request.action];
  if (!rule) {
    return denyBin(request, TransferGovErrorCode.MalformedInput, `Unsupported bin transfer action "${String(request.action)}".`);
  }
  if (
    request.action === 'cancel' &&
    (request.currentStatus === TransferGovernanceStatus.DispatchedInTransit ||
      request.currentStatus === TransferGovernanceStatus.PartiallyReceived ||
      request.currentStatus === TransferGovernanceStatus.Discrepancy ||
      request.currentStatus === TransferGovernanceStatus.ReconciliationRequired)
  ) {
    return denyBin(
      request,
      TransferGovErrorCode.CancelBlockedAfterDispatch,
      `Bin transfer cannot be cancelled once in status "${request.currentStatus}".`,
    );
  }
  if (!rule.from.has(request.currentStatus)) {
    return denyBin(
      request,
      TransferGovErrorCode.IllegalTransition,
      `Illegal bin transfer transition "${request.currentStatus}" -> "${request.action}".`,
    );
  }
  if (request.currentVersion !== request.expectedVersion) {
    return denyBin(
      request,
      TransferGovErrorCode.VersionConflict,
      `Version conflict: expected ${request.expectedVersion}, current is ${request.currentVersion}.`,
    );
  }

  // Location eligibility at both ends (same warehouse, distinct active Storage/Picking bins)
  const srcCheck = isTransferLocationEligible(request.sourceLocation, request.targetTenantId, request.warehouseId);
  if (!srcCheck.ok) {
    return denyBin(request, TransferGovErrorCode.LocationIneligible, `Source ${srcCheck.reason}`);
  }
  const dstCheck = isTransferLocationEligible(request.destinationLocation, request.targetTenantId, request.warehouseId);
  if (!dstCheck.ok) {
    return denyBin(request, TransferGovErrorCode.LocationIneligible, `Destination ${dstCheck.reason}`);
  }
  if (request.sourceLocation.identity.locationId === request.destinationLocation.identity.locationId) {
    return denyBin(request, TransferGovErrorCode.SameLocationRejected, 'Source and destination bin locations must be distinct.');
  }

  const linesRes = validateTransferLines(request.lines);
  if (!linesRes.ok) {
    return denyBin(request, linesRes.code ?? TransferGovErrorCode.MalformedInput, linesRes.reason ?? 'Invalid lines.');
  }
  const discRes = validateDiscrepancies(request.discrepancies, linesRes.lineIds);
  if (!discRes.ok) {
    return denyBin(request, discRes.code ?? TransferGovErrorCode.DiscrepancyEvidenceRequired, discRes.reason ?? 'Invalid discrepancies.');
  }

  if (request.action === 'mark_reconciliation_required') {
    return denyBin(
      request,
      TransferGovErrorCode.ReconciliationRequired,
      'Bin transfer flagged for reconciliation; blind retries are forbidden.',
      {
        totalDispatchedQtyScaled: linesRes.totalDispatched.toString(),
        totalInTransitQtyScaled: linesRes.totalInTransit.toString(),
        reconciliationRequired: true,
      },
    );
  }
  if (request.action === 'report_discrepancy' && request.discrepancies.length === 0) {
    return denyBin(
      request,
      TransferGovErrorCode.DiscrepancyEvidenceRequired,
      'Reporting a bin transfer discrepancy requires explicit discrepancy evidence.',
    );
  }
  if (request.action === 'cancel' && !isValidBoundedText(request.reason)) {
    return denyBin(request, TransferGovErrorCode.MalformedInput, 'Cancelling a bin transfer requires a bounded reason.');
  }

  if (request.requireSod) {
    if (request.initiatorActorId === request.principal.actorId) {
      return denyBin(request, TransferGovErrorCode.SodViolation, 'SoD violation: bin transfer actor cannot equal initiatorActorId.');
    }
    if (!isValidStrictId(request.approvalRefId)) {
      return denyBin(request, TransferGovErrorCode.MissingApprovalEvidence, 'SoD-governed bin transfer requires a valid approvalRefId.');
    }
  }

  const fp = computeCanonicalRequestFingerprintSha256('warehouse.bin_transfer', {
    binTransferId: request.binTransferId,
    action: request.action,
    sourceLocationId: request.sourceLocation.identity.locationId,
    destinationLocationId: request.destinationLocation.identity.locationId,
    totalDispatchedQtyScaled: linesRes.totalDispatched.toString(),
    expectedVersion: request.expectedVersion,
  });
  if (!fp.ok) {
    return denyBin(request, TransferGovErrorCode.HostileInput, fp.reason);
  }

  const idem = await checkTransferIdempotency({
    tenantId: request.targetTenantId,
    operationType: 'warehouse.bin_transfer',
    idempotencyKey: request.idempotencyKey,
    requestHashSha256: fp.digestSha256,
    port: idempotencyPort,
  });
  if (!idem.allowed) {
    return denyBin(request, idem.code ?? TransferGovErrorCode.IdempotencyBlocked, idem.reason, {
      totalDispatchedQtyScaled: linesRes.totalDispatched.toString(),
      totalInTransitQtyScaled: linesRes.totalInTransit.toString(),
      durableIdempotency: idem.durableIdempotency,
      reconciliationRequired: idem.reconciliationRequired,
    });
  }
  if (!idempotencyPort.durable || !idempotencyPort.crossProcessSafe) {
    return denyBin(
      request,
      TransferGovErrorCode.PersistenceUnavailable,
      'Bin transfer requires a durable, cross-process safe idempotency store (RC-IDEM-01 / RC-DB-01).',
      {
        totalDispatchedQtyScaled: linesRes.totalDispatched.toString(),
        totalInTransitQtyScaled: linesRes.totalInTransit.toString(),
      },
    );
  }

  return deepFreeze({
    allowed: true,
    code: null,
    reason: `Bin transfer action "${request.action}" approved as workflow metadata (zero stock ledger or reservation mutation).`,
    binTransferId: request.binTransferId,
    warehouseId: request.warehouseId,
    sourceLocationId: request.sourceLocation.identity.locationId,
    destinationLocationId: request.destinationLocation.identity.locationId,
    nextStatus: rule.to,
    nextVersion: request.currentVersion + 1,
    totalDispatchedQtyScaled: linesRes.totalDispatched.toString(),
    totalInTransitQtyScaled: linesRes.totalInTransit.toString(),
    durableIdempotency: idem.durableIdempotency,
    reconciliationRequired: false,
    retryAllowed: false,
    silentlyAdjustsInventory: false,
    modifiesStockLedger: false,
    invokesStockLedgerService: false,
    mutatesReservations: false,
    warehousePostingEnabled: false,
  });
}

// ---------------------------------------------------------------------------
// 4. Inter-Warehouse Transfer Evaluator (Dual-WH Auth + P7.06 State Machine)
// ---------------------------------------------------------------------------

function denyInterWh(
  req: Partial<InterWarehouseTransferRequest>,
  code: TransferGovErrorCode,
  reason: string,
  extras?: {
    readonly totalExpectedQtyScaled?: string;
    readonly totalDispatchedQtyScaled?: string;
    readonly totalInTransitQtyScaled?: string;
    readonly durableIdempotency?: boolean;
    readonly reconciliationRequired?: boolean;
  },
): InterWarehouseTransferDecision {
  return deepFreeze({
    allowed: false,
    code,
    reason,
    transferId: (req.transferId ?? 'unknown') as InterWarehouseTransferRequest['transferId'],
    sourceWarehouseId: (req.sourceWarehouseId ?? 'unknown') as InterWarehouseTransferRequest['sourceWarehouseId'],
    destinationWarehouseId: (req.destinationWarehouseId ?? 'unknown') as InterWarehouseTransferRequest['destinationWarehouseId'],
    nextWorkflowStatus: null,
    nextVersion: null,
    totalExpectedQtyScaled: extras?.totalExpectedQtyScaled ?? '0',
    totalDispatchedQtyScaled: extras?.totalDispatchedQtyScaled ?? '0',
    totalInTransitQtyScaled: extras?.totalInTransitQtyScaled ?? '0',
    durableIdempotency: extras?.durableIdempotency ?? false,
    reconciliationRequired: extras?.reconciliationRequired ?? false,
    retryAllowed: false,
    doubleCountsInTransitStock: false,
    silentlyAdjustsInventory: false,
    modifiesStockLedger: false,
    invokesStockLedgerService: false,
    mutatesReservations: false,
    warehousePostingEnabled: false,
  });
}

export async function evaluateInterWarehouseTransfer(
  request: InterWarehouseTransferRequest,
  idempotencyPort: IdempotencyPersistencePort = new UnavailableDurableIdempotencyAdapter(),
): Promise<InterWarehouseTransferDecision> {
  const hostile = scanUntrustedInput(request);
  if (!hostile.ok) {
    return denyInterWh(request, TransferGovErrorCode.HostileInput, hostile.reason ?? 'Hostile input rejected.');
  }
  const forged = scanForForgedOverrides(request);
  if (forged !== null) {
    return denyInterWh(request, TransferGovErrorCode.ForgedClientClaim, forged);
  }
  if (
    !isValidStrictId(request.transferId) ||
    !isValidStrictId(request.idempotencyKey) ||
    !isValidStrictId(request.operationId) ||
    !isValidStrictId(request.initiatorActorId) ||
    !isValidIsoUtc(request.occurredAtUtc)
  ) {
    return denyInterWh(request, TransferGovErrorCode.MalformedInput, 'Invalid transfer identifiers or timestamp.');
  }
  if (
    !isValidStrictId(request.sourceWarehouseId) ||
    !isValidStrictId(request.destinationWarehouseId) ||
    request.sourceWarehouseId === request.destinationWarehouseId
  ) {
    return denyInterWh(
      request,
      TransferGovErrorCode.DualWarehouseScopeInvalid,
      'Inter-warehouse transfer requires two distinct valid warehouse IDs.',
    );
  }

  // Dual-warehouse eligibility check at both ends
  const srcLoc = isTransferLocationEligible(request.sourceLocation, request.targetTenantId, request.sourceWarehouseId);
  if (!srcLoc.ok) {
    return denyInterWh(request, TransferGovErrorCode.LocationIneligible, `Source ${srcLoc.reason}`);
  }
  const dstLoc = isTransferLocationEligible(request.destinationLocation, request.targetTenantId, request.destinationWarehouseId);
  if (!dstLoc.ok) {
    return denyInterWh(request, TransferGovErrorCode.LocationIneligible, `Destination ${dstLoc.reason}`);
  }

  // In-transit anti-double-counting check
  const projCheck = validateInTransitNoDoubleCount(request.inTransitProjection);
  if (!projCheck.valid) {
    return denyInterWh(
      request,
      projCheck.code ?? TransferGovErrorCode.InTransitDoubleCount,
      projCheck.reason ?? 'In-transit projection double-count violation.',
    );
  }

  const linesRes = validateTransferLines(request.lines);
  if (!linesRes.ok) {
    return denyInterWh(request, linesRes.code ?? TransferGovErrorCode.MalformedInput, linesRes.reason ?? 'Invalid lines.');
  }
  const discRes = validateDiscrepancies(request.discrepancies, linesRes.lineIds);
  if (!discRes.ok) {
    return denyInterWh(request, discRes.code ?? TransferGovErrorCode.DiscrepancyEvidenceRequired, discRes.reason ?? 'Invalid discrepancies.');
  }

  const targetStatus = INTER_WH_COMMAND_TARGETS[request.commandKind];
  if (!targetStatus) {
    return denyInterWh(request, TransferGovErrorCode.MalformedInput, `Unsupported commandKind "${String(request.commandKind)}".`);
  }

  const fp = computeCanonicalRequestFingerprintSha256(`warehouse.transfer.${request.commandKind}`, {
    transferId: request.transferId,
    sourceWarehouseId: request.sourceWarehouseId,
    destinationWarehouseId: request.destinationWarehouseId,
    totalDispatchedQtyScaled: linesRes.totalDispatched.toString(),
    expectedVersion: request.expectedVersion,
  });
  if (!fp.ok) {
    return denyInterWh(request, TransferGovErrorCode.HostileInput, fp.reason);
  }

  // Delegate authorization, dual-WH allowlist, SoD, evidence, and WAREHOUSE_POSTING_DISABLED to P7.06
  const transition = evaluateWarehouseWorkflowTransition({
    domain: 'transfer',
    tenantId: request.targetTenantId,
    warehouseId: request.sourceWarehouseId,
    secondaryWarehouseId: request.destinationWarehouseId,
    currentState: request.currentWorkflowStatus,
    targetState: targetStatus,
    currentVersion: request.currentVersion,
    command: {
      contractVersion: WAREHOUSE_WORKFLOW_CONTRACT_VERSION,
      operationId: request.operationId,
      idempotencyKey: request.idempotencyKey,
      requestHashSha256: fp.digestSha256,
      expectedVersion: request.expectedVersion,
      occurredAtUtc: request.occurredAtUtc,
      evidence: {
        evidenceKeys: [...request.evidenceKeys],
        reason: request.reason,
        approvalRefId: request.approvalRefId,
        initiatorActorId: request.initiatorActorId,
      },
    },
    tenantContext: request.tenantContext,
    principal: request.principal,
    warehouseAccessGrant: request.warehouseAccessGrant,
  });

  if (!transition.allowed) {
    return denyInterWh(request, mapWfCode(transition.code), transition.reason, {
      totalExpectedQtyScaled: linesRes.totalExpected.toString(),
      totalDispatchedQtyScaled: linesRes.totalDispatched.toString(),
      totalInTransitQtyScaled: linesRes.totalInTransit.toString(),
    });
  }

  const idem = await checkTransferIdempotency({
    tenantId: request.targetTenantId,
    operationType: `warehouse.transfer.${request.commandKind}`,
    idempotencyKey: request.idempotencyKey,
    requestHashSha256: fp.digestSha256,
    port: idempotencyPort,
  });
  if (!idem.allowed) {
    return denyInterWh(request, idem.code ?? TransferGovErrorCode.IdempotencyBlocked, idem.reason, {
      totalExpectedQtyScaled: linesRes.totalExpected.toString(),
      totalDispatchedQtyScaled: linesRes.totalDispatched.toString(),
      totalInTransitQtyScaled: linesRes.totalInTransit.toString(),
      durableIdempotency: idem.durableIdempotency,
      reconciliationRequired: idem.reconciliationRequired,
    });
  }
  if (!idempotencyPort.durable || !idempotencyPort.crossProcessSafe) {
    return denyInterWh(
      request,
      TransferGovErrorCode.PersistenceUnavailable,
      'Inter-warehouse transfer requires a durable, cross-process safe idempotency store (RC-IDEM-01 / RC-DB-01).',
      {
        totalExpectedQtyScaled: linesRes.totalExpected.toString(),
        totalDispatchedQtyScaled: linesRes.totalDispatched.toString(),
        totalInTransitQtyScaled: linesRes.totalInTransit.toString(),
      },
    );
  }

  return deepFreeze({
    allowed: true,
    code: null,
    reason: `Inter-warehouse transfer command "${request.commandKind}" approved as workflow metadata (zero stock ledger or reservation mutation).`,
    transferId: request.transferId,
    sourceWarehouseId: request.sourceWarehouseId,
    destinationWarehouseId: request.destinationWarehouseId,
    nextWorkflowStatus: targetStatus,
    nextVersion: transition.nextVersion,
    totalExpectedQtyScaled: linesRes.totalExpected.toString(),
    totalDispatchedQtyScaled: linesRes.totalDispatched.toString(),
    totalInTransitQtyScaled: linesRes.totalInTransit.toString(),
    durableIdempotency: idem.durableIdempotency,
    reconciliationRequired: false,
    retryAllowed: false,
    doubleCountsInTransitStock: false,
    silentlyAdjustsInventory: false,
    modifiesStockLedger: false,
    invokesStockLedgerService: false,
    mutatesReservations: false,
    warehousePostingEnabled: false,
  });
}

// ---------------------------------------------------------------------------
// 5. Partial Receipt & Discrepancy Evaluator (Zero Silent Stock Posting)
// ---------------------------------------------------------------------------

export async function evaluateTransferPartialReceiptAndDiscrepancy(
  request: TransferPartialReceiptRequest,
  idempotencyPort: IdempotencyPersistencePort = new UnavailableDurableIdempotencyAdapter(),
): Promise<TransferPartialReceiptDecision> {
  const deny = (
    code: TransferGovErrorCode,
    reason: string,
    extras?: Partial<TransferPartialReceiptDecision>,
  ): TransferPartialReceiptDecision =>
    deepFreeze({
      allowed: false,
      code,
      reason,
      transferId: (request?.transferId ?? 'unknown') as TransferPartialReceiptRequest['transferId'],
      receiptId: (request?.receiptId ?? 'unknown') as TransferPartialReceiptRequest['receiptId'],
      nextGovStatus: null,
      totalDispatchedQtyScaled: extras?.totalDispatchedQtyScaled ?? '0',
      totalReceivedGoodQtyScaled: extras?.totalReceivedGoodQtyScaled ?? '0',
      totalReceivedDamagedQtyScaled: extras?.totalReceivedDamagedQtyScaled ?? '0',
      totalDiscrepantQtyScaled: extras?.totalDiscrepantQtyScaled ?? '0',
      totalRemainingInTransitQtyScaled: extras?.totalRemainingInTransitQtyScaled ?? '0',
      hasOpenDiscrepancies: extras?.hasOpenDiscrepancies ?? false,
      durableIdempotency: extras?.durableIdempotency ?? false,
      reconciliationRequired: extras?.reconciliationRequired ?? false,
      silentlyAdjustsInventory: false,
      modifiesStockLedger: false,
      invokesStockLedgerService: false,
      mutatesReservations: false,
      warehousePostingEnabled: false,
    });

  const hostile = scanUntrustedInput(request);
  if (!hostile.ok) return deny(TransferGovErrorCode.HostileInput, hostile.reason ?? 'Hostile input rejected.');
  const forged = scanForForgedOverrides(request);
  if (forged !== null) return deny(TransferGovErrorCode.ForgedClientClaim, forged);

  if (
    !isValidStrictId(request.transferId) ||
    !isValidStrictId(request.receiptId) ||
    !isValidStrictId(request.idempotencyKey) ||
    !isValidStrictId(request.operationId) ||
    !isValidStrictId(request.initiatorActorId) ||
    !isValidIsoUtc(request.occurredAtUtc)
  ) {
    return deny(TransferGovErrorCode.MalformedInput, 'Invalid partial receipt identifiers or timestamp.');
  }
  if (request.sourceWarehouseId === request.destinationWarehouseId) {
    return deny(TransferGovErrorCode.DualWarehouseScopeInvalid, 'Source and destination warehouses must be distinct.');
  }
  const auth = checkAuthAndWarehouses({
    tenantContext: request.tenantContext,
    principal: request.principal,
    targetTenantId: request.targetTenantId,
    warehouseAccessGrant: request.warehouseAccessGrant,
    requiredPermission: TRANSFER_PERMISSIONS.RECEIVE,
    warehouseIds: [request.sourceWarehouseId, request.destinationWarehouseId],
  });
  if (!auth.ok) return deny(auth.code, auth.reason);

  if (
    request.currentGovStatus !== TransferGovernanceStatus.DispatchedInTransit &&
    request.currentGovStatus !== TransferGovernanceStatus.PartiallyReceived &&
    request.currentGovStatus !== TransferGovernanceStatus.Discrepancy
  ) {
    return deny(
      TERMINAL_TRANSFER_GOV_STATUSES.has(request.currentGovStatus)
        ? TransferGovErrorCode.TerminalStateLocked
        : TransferGovErrorCode.IllegalTransition,
      `Cannot record receipt from status "${request.currentGovStatus}".`,
    );
  }

  const dstCheck = isTransferLocationEligible(request.destinationLocation, request.targetTenantId, request.destinationWarehouseId);
  if (!dstCheck.ok) return deny(TransferGovErrorCode.LocationIneligible, `Destination ${dstCheck.reason}`);

  const linesRes = validateTransferLines(request.lines);
  if (!linesRes.ok) return deny(linesRes.code ?? TransferGovErrorCode.MalformedInput, linesRes.reason ?? 'Invalid lines.');

  const discRes = validateDiscrepancies(request.discrepancies, linesRes.lineIds);
  if (!discRes.ok) return deny(discRes.code ?? TransferGovErrorCode.DiscrepancyEvidenceRequired, discRes.reason ?? 'Invalid discrepancies.');

  // Every line reporting damaged or discrepant quantity MUST carry discrepancy evidence
  if ((linesRes.totalReceivedDamaged > 0n || linesRes.totalDiscrepant > 0n) && request.discrepancies.length === 0) {
    return deny(
      TransferGovErrorCode.DiscrepancyEvidenceRequired,
      'Damaged or discrepant received quantities require explicit discrepancy evidence records.',
      {
        totalDispatchedQtyScaled: linesRes.totalDispatched.toString(),
        totalReceivedGoodQtyScaled: linesRes.totalReceivedGood.toString(),
        totalReceivedDamagedQtyScaled: linesRes.totalReceivedDamaged.toString(),
        totalDiscrepantQtyScaled: linesRes.totalDiscrepant.toString(),
        totalRemainingInTransitQtyScaled: linesRes.totalInTransit.toString(),
      },
    );
  }

  if (request.requireSod) {
    if (request.initiatorActorId === request.principal.actorId) {
      return deny(TransferGovErrorCode.SodViolation, 'SoD violation: receipt recorder cannot equal initiatorActorId.');
    }
    if (!isValidStrictId(request.approvalRefId)) {
      return deny(TransferGovErrorCode.MissingApprovalEvidence, 'SoD-governed partial receipt requires approvalRefId.');
    }
  }

  const fp = computeCanonicalRequestFingerprintSha256('warehouse.transfer.partial_receipt', {
    transferId: request.transferId,
    receiptId: request.receiptId,
    totalReceivedGoodQtyScaled: linesRes.totalReceivedGood.toString(),
    totalReceivedDamagedQtyScaled: linesRes.totalReceivedDamaged.toString(),
    totalDiscrepantQtyScaled: linesRes.totalDiscrepant.toString(),
    totalRemainingInTransitQtyScaled: linesRes.totalInTransit.toString(),
  });
  if (!fp.ok) return deny(TransferGovErrorCode.HostileInput, fp.reason);

  const idem = await checkTransferIdempotency({
    tenantId: request.targetTenantId,
    operationType: 'warehouse.transfer.partial_receipt',
    idempotencyKey: request.idempotencyKey,
    requestHashSha256: fp.digestSha256,
    port: idempotencyPort,
  });
  if (!idem.allowed) {
    return deny(idem.code ?? TransferGovErrorCode.IdempotencyBlocked, idem.reason, {
      durableIdempotency: idem.durableIdempotency,
      reconciliationRequired: idem.reconciliationRequired,
    });
  }
  if (!idempotencyPort.durable || !idempotencyPort.crossProcessSafe) {
    return deny(
      TransferGovErrorCode.PersistenceUnavailable,
      'Transfer receipt requires a durable, cross-process safe idempotency store (RC-IDEM-01 / RC-DB-01).',
    );
  }

  const hasOpenDiscrepancies = discRes.openCount > 0 || linesRes.totalReceivedDamaged > 0n || linesRes.totalDiscrepant > 0n;
  const nextGovStatus = hasOpenDiscrepancies
    ? TransferGovernanceStatus.Discrepancy
    : linesRes.totalInTransit > 0n
      ? TransferGovernanceStatus.PartiallyReceived
      : TransferGovernanceStatus.Received;

  return deepFreeze({
    allowed: true,
    code: null,
    reason: `Transfer receipt evidence evaluated as "${nextGovStatus}" (zero silent inventory adjustment or posting).`,
    transferId: request.transferId,
    receiptId: request.receiptId,
    nextGovStatus,
    totalDispatchedQtyScaled: linesRes.totalDispatched.toString(),
    totalReceivedGoodQtyScaled: linesRes.totalReceivedGood.toString(),
    totalReceivedDamagedQtyScaled: linesRes.totalReceivedDamaged.toString(),
    totalDiscrepantQtyScaled: linesRes.totalDiscrepant.toString(),
    totalRemainingInTransitQtyScaled: linesRes.totalInTransit.toString(),
    hasOpenDiscrepancies,
    durableIdempotency: idem.durableIdempotency,
    reconciliationRequired: false,
    silentlyAdjustsInventory: false,
    modifiesStockLedger: false,
    invokesStockLedgerService: false,
    mutatesReservations: false,
    warehousePostingEnabled: false,
  });
}

// ---------------------------------------------------------------------------
// 6. Cancellation & Ambiguous-Commit Recovery Governance
// ---------------------------------------------------------------------------

export async function evaluateTransferCancellationOrRecovery(
  request: TransferCancellationOrRecoveryRequest,
  idempotencyPort: IdempotencyPersistencePort = new UnavailableDurableIdempotencyAdapter(),
): Promise<TransferCancellationOrRecoveryDecision> {
  const deny = (
    code: TransferGovErrorCode,
    reason: string,
    reconciliationRequired = false,
    durableIdempotency = false,
  ): TransferCancellationOrRecoveryDecision =>
    deepFreeze({
      allowed: false,
      code,
      reason,
      transferId: (request?.transferId ?? 'unknown') as TransferCancellationOrRecoveryRequest['transferId'],
      nextGovStatus: null,
      reconciliationRequired,
      blindRetryPermitted: false,
      durableIdempotency,
      modifiesStockLedger: false,
      mutatesReservations: false,
      warehousePostingEnabled: false,
    });

  const hostile = scanUntrustedInput(request);
  if (!hostile.ok) return deny(TransferGovErrorCode.HostileInput, hostile.reason ?? 'Hostile input rejected.');
  const forged = scanForForgedOverrides(request);
  if (forged !== null) return deny(TransferGovErrorCode.ForgedClientClaim, forged);

  if (
    !isValidStrictId(request.transferId) ||
    !isValidStrictId(request.idempotencyKey) ||
    !isValidStrictId(request.operationId) ||
    !isValidStrictId(request.initiatorActorId) ||
    !isValidIsoUtc(request.occurredAtUtc) ||
    !isValidBoundedText(request.reason)
  ) {
    return deny(TransferGovErrorCode.MalformedInput, 'Invalid cancellation/recovery identifiers, timestamp, or reason.');
  }

  const requiredPermission =
    request.kind === 'cancel' ? TRANSFER_PERMISSIONS.CANCEL : TRANSFER_PERMISSIONS.APPROVE;
  const auth = checkAuthAndWarehouses({
    tenantContext: request.tenantContext,
    principal: request.principal,
    targetTenantId: request.targetTenantId,
    warehouseAccessGrant: request.warehouseAccessGrant,
    requiredPermission,
    warehouseIds: [request.sourceWarehouseId, request.destinationWarehouseId],
  });
  if (!auth.ok) return deny(auth.code, auth.reason);

  if (request.kind === 'reconcile_ambiguous') {
    if (request.initiatorActorId === request.principal.actorId) {
      return deny(TransferGovErrorCode.SodViolation, 'SoD violation: reconciliation reviewer cannot equal initiatorActorId.', true);
    }
    if (!isValidStrictId(request.approvalRefId)) {
      return deny(TransferGovErrorCode.MissingApprovalEvidence, 'Ambiguous commit recovery requires approvalRefId.', true);
    }
    return deny(
      TransferGovErrorCode.ReconciliationRequired,
      'Uncertain/ambiguous transfer operation requires manual/durable ledger reconciliation before any follow-up; blind retries are forbidden.',
      true,
    );
  }

  if (request.kind !== 'cancel') {
    return deny(TransferGovErrorCode.MalformedInput, 'Unsupported cancellation/recovery kind.');
  }
  if (request.priorAttemptAmbiguous) {
    return deny(
      TransferGovErrorCode.ReconciliationRequired,
      'Cannot cancel while prior transfer attempt outcome is ambiguous; reconcile first without blind retry.',
      true,
    );
  }
  if (TERMINAL_TRANSFER_GOV_STATUSES.has(request.currentGovStatus)) {
    return deny(TransferGovErrorCode.TerminalStateLocked, `Terminal transfer status "${request.currentGovStatus}" cannot be cancelled.`);
  }
  if (
    request.currentGovStatus !== TransferGovernanceStatus.Draft &&
    request.currentGovStatus !== TransferGovernanceStatus.Authorized
  ) {
    return deny(
      TransferGovErrorCode.CancelBlockedAfterDispatch,
      `Cancellation blocked in status "${request.currentGovStatus}" (unresolved transfer_cancel_after_dispatch_policy).`,
    );
  }

  const fp = computeCanonicalRequestFingerprintSha256('warehouse.transfer.cancel', {
    transferId: request.transferId,
    currentGovStatus: request.currentGovStatus,
    reason: request.reason,
  });
  if (!fp.ok) return deny(TransferGovErrorCode.HostileInput, fp.reason);

  const idem = await checkTransferIdempotency({
    tenantId: request.targetTenantId,
    operationType: 'warehouse.transfer.cancel',
    idempotencyKey: request.idempotencyKey,
    requestHashSha256: fp.digestSha256,
    port: idempotencyPort,
  });
  if (!idem.allowed) {
    return deny(idem.code ?? TransferGovErrorCode.IdempotencyBlocked, idem.reason, idem.reconciliationRequired, idem.durableIdempotency);
  }
  if (!idempotencyPort.durable || !idempotencyPort.crossProcessSafe) {
    return deny(
      TransferGovErrorCode.PersistenceUnavailable,
      'Transfer cancellation requires a durable, cross-process safe idempotency store (RC-IDEM-01 / RC-DB-01).',
    );
  }

  return deepFreeze({
    allowed: true,
    code: null,
    reason: 'Pre-dispatch transfer cancellation approved as workflow metadata (zero stock ledger or reservation mutation).',
    transferId: request.transferId,
    nextGovStatus: TransferGovernanceStatus.Cancelled,
    reconciliationRequired: false,
    blindRetryPermitted: false,
    durableIdempotency: idem.durableIdempotency,
    modifiesStockLedger: false,
    mutatesReservations: false,
    warehousePostingEnabled: false,
  });
}

export function inspectTransferGovernanceReadiness(): TransferGovReadinessSnapshot {
  return deepFreeze({
    contractVersion: WAREHOUSE_TRANSFER_GOV_CONTRACT_VERSION,
    nonClaims: WAREHOUSE_TRANSFER_GOV_NON_CLAIMS,
    unresolvedPolicies: UNRESOLVED_TRANSFER_POLICY_DECISIONS,
    openBlockers: WAREHOUSE_RELIABILITY_BLOCKERS,
  });
}
