/**
 * P8.03 — Deterministic, Pure Delivery Domain Validators.
 *
 * Framework-independent, DB-agnostic, fail-closed validators enforcing every
 * P8.02 non-negotiable invariant over `src/shared/deliveryContracts.ts`:
 * - Hostile-input protection (prototype pollution keys, accessors, circular refs, depth limit).
 * - Strict tenant isolation across entities and nested foreign references.
 * - Exact `BigInt` scaled quantity (`QUANTITY_SCALE = 1000`) & minor currency (`PaisaAmount`)
 *   validation — rejects `number` floats, negative quantities, and precision overflow.
 * - Exact per-(manifest, SKU, unit, batch) conservation:
 *   `Q_dispatched === Q_delivered + Q_returned + Q_unresolved` (never assumes `unresolved === 0`).
 * - Duplicate manifest line / stop line / operation ID rejection.
 * - POD verification blocked without confirmed write-once storage, SHA-256 digest,
 *   byte length, upload timestamp, and SoD verifier record.
 * - Cash declaration strictly separated from verification and authoritative receipts;
 *   zero auto-write-off of variance.
 * - Physical return strictly separated from commercial return, credit note, refund,
 *   and stock pickability; driver return declaration never implies warehouse verification.
 * - Manifest corrections require versioned amendments strictly before `handed_over`.
 * - Zero `Date.now`, `new Date`, `Math.random`, `.localeCompare`, `parseFloat`, `.toFixed`,
 *   `process.env`, `localStorage`, `sessionStorage`, `console.log`, `eval`, `new Function`.
 *
 * Deep-import only; `src/shared/index.ts` is intentionally NOT modified.
 */

import { SUPPORTED_COST_CURRENCY } from './costEvidenceContracts.ts';
import {
  DELIVERY_CONTRACT_VERSION,
  DeliveryErrorCode,
  MAX_DELIVERY_RETURN_LINES,
  MAX_DELIVERY_STOP_LINES,
  MAX_DELIVERY_TEXT_LENGTH,
  MAX_MANIFEST_LINES,
  MAX_POD_BYTE_LENGTH,
  type CollectionDeclarationStatus,
  type CollectionEvidence,
  type CustodyHandover,
  type CustodyHandoverOutcome,
  type DeliveryAssignment,
  type DeliveryAssignmentStatus,
  type DeliveryException,
  type DeliveryExceptionCategory,
  type DeliveryExceptionSeverity,
  type DeliveryExceptionStatus,
  type DeliveryExecution,
  type DeliveryExecutionOutcome,
  type DeliveryReconciliation,
  type DeliveryReconciliationStatus,
  type DeliveryStop,
  type DeliveryStopStatus,
  type DeliveryTrip,
  type DeliveryTripStatus,
  type DispatchManifest,
  type DispatchManifestStatus,
  type DriverReturnDeclaration,
  type DriverReturnDeclarationStatus,
  type DriverSettlementStatus,
  type PodCaptureChannel,
  type PodEvidenceKind,
  type PodStatus,
  type ProofOfDelivery,
  type WarehouseReturnHandover,
  type WarehouseReturnHandoverStatus,
} from './deliveryContracts.ts';
import { MAX_INVENTORY_SCALED_QUANTITY } from './inventory.ts';
import { FORBIDDEN_PROTOTYPE_KEYS } from './inventoryEvidenceContracts.ts';
import { MAX_COST_PAISA } from './costEvidenceContracts.ts';
import type { PaisaAmount } from './money.ts';
import type { ScaledQuantity } from './quantity.ts';
import type { PaymentMethod } from './salesOrderContracts.ts';
import { ActorKind, type TenantId } from './security.ts';

// ---------------------------------------------------------------------------
// Validation Result & Finding Shapes
// ---------------------------------------------------------------------------

export interface DeliveryValidationFinding {
  readonly code: DeliveryErrorCode;
  readonly path: string;
  readonly message: string;
}

export type DeliveryValidationResult<T> =
  | { readonly ok: true; readonly value: T; readonly findings: readonly [] }
  | { readonly ok: false; readonly findings: readonly DeliveryValidationFinding[] };

export interface DeliveryValidationContext {
  readonly expectedTenantId: TenantId;
  readonly priorOperationIds?: ReadonlySet<string>;
  readonly priorStopAttemptKeys?: ReadonlySet<string>;
  readonly requirePodVerifierSod?: boolean;
}

// ---------------------------------------------------------------------------
// Constants & Closed Status Sets
// ---------------------------------------------------------------------------

const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;
const STRICT_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const STRICT_ISO_UTC_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/;
const STRICT_ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const SHA256_HEX_RE = /^[a-f0-9]{64}$/;
const MAX_SCAN_DEPTH = 12;
const MAX_SCAN_NODES = 10_000;

const FORBIDDEN_BYPASS_KEYS: ReadonlySet<string> = new Set([
  'bypassauth',
  'bypasssod',
  'overrideaiguard',
  'enablewarehouseposting',
  'posttoledger',
  'forceverifypod',
  'autowriteoffvariance',
  'treatdeclarationasreceipt',
]);

const TRIP_STATUSES: ReadonlySet<DeliveryTripStatus> = new Set([
  'draft', 'planned', 'assigned', 'manifested', 'dispatched',
  'in_progress', 'returning', 'reconciling', 'closed', 'cancelled_pre_dispatch',
]);

const STOP_STATUSES: ReadonlySet<DeliveryStopStatus> = new Set([
  'pending', 'arrived', 'delivered_pending_pod', 'delivered_verified',
  'partially_delivered_pending_pod', 'partially_delivered',
  'failed_pending_return', 'returned_to_warehouse_uninspected',
  'rescheduled', 'cancelled_pre_dispatch',
]);

const ASSIGNMENT_STATUSES: ReadonlySet<DeliveryAssignmentStatus> = new Set([
  'active', 'superseded', 'revoked', 'completed',
]);

const MANIFEST_STATUSES: ReadonlySet<DispatchManifestStatus> = new Set([
  'draft', 'pending_warehouse_ready', 'ready_for_handover',
  'handed_over', 'amended', 'cancelled_pre_dispatch',
]);

const HANDOVER_OUTCOMES: ReadonlySet<CustodyHandoverOutcome> = new Set([
  'accepted', 'rejected', 'partial_exception', 'ambiguous_pending_reconciliation',
]);

const EXECUTION_OUTCOMES: ReadonlySet<DeliveryExecutionOutcome> = new Set([
  'delivered', 'partial', 'failed', 'refused', 'cancelled_post_dispatch',
]);

const POD_KINDS: ReadonlySet<PodEvidenceKind> = new Set([
  'photo', 'signature', 'otp_verification', 'recipient_ack', 'refusal_evidence',
]);

const POD_STATUSES: ReadonlySet<PodStatus> = new Set([
  'pending_upload', 'uploaded_unverified', 'verified',
  'rejected_tampered', 'rejected_insufficient', 'expired_disputed',
]);

const POD_CHANNELS: ReadonlySet<PodCaptureChannel> = new Set(['online', 'offline_queued']);

const EXCEPTION_CATEGORIES: ReadonlySet<DeliveryExceptionCategory> = new Set([
  'customer_closed', 'customer_refused', 'short_load', 'damaged_in_transit',
  'wrong_item', 'expired_rejected', 'price_dispute', 'post_dispatch_cancel_recall',
  'missing_quantity', 'pod_tampered', 'cash_variance',
]);

const EXCEPTION_SEVERITIES: ReadonlySet<DeliveryExceptionSeverity> = new Set([
  'low', 'medium', 'high', 'critical',
]);

const EXCEPTION_STATUSES: ReadonlySet<DeliveryExceptionStatus> = new Set([
  'open', 'under_investigation', 'resolved', 'escalated',
]);

const DRIVER_RETURN_STATUSES: ReadonlySet<DriverReturnDeclarationStatus> = new Set([
  'declared_by_driver', 'pending_warehouse_unload',
  'handed_over_uninspected', 'handover_discrepancy',
]);

const WH_RETURN_STATUSES: ReadonlySet<WarehouseReturnHandoverStatus> = new Set([
  'handed_over_uninspected', 'handover_discrepancy', 'closed_physical_handover',
]);

const COLLECTION_DECL_STATUSES: ReadonlySet<CollectionDeclarationStatus> = new Set([
  'declared', 'pending_verification', 'verified', 'discrepancy', 'rejected',
]);

const SETTLEMENT_STATUSES: ReadonlySet<DriverSettlementStatus> = new Set([
  'draft', 'pending_cashier_verification', 'verified_pending_p6_receipt',
  'discrepancy_escalated', 'closed_reconciled',
]);

const PAYMENT_METHODS: ReadonlySet<PaymentMethod> = new Set([
  'cash', 'bank_transfer', 'cheque', 'digital_wallet', 'other_unverified',
]);

const RECONCILIATION_STATUSES: ReadonlySet<DeliveryReconciliationStatus> = new Set([
  'balanced', 'unresolved_discrepancies', 'incomplete',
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

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function isValidStrictId(raw: unknown): raw is string {
  return (
    typeof raw === 'string' &&
    raw.length > 0 &&
    raw.length <= 128 &&
    !CONTROL_CHAR_RE.test(raw) &&
    STRICT_ID_RE.test(raw)
  );
}

function isValidBoundedText(raw: unknown, maxLen: number = MAX_DELIVERY_TEXT_LENGTH): raw is string {
  return (
    typeof raw === 'string' &&
    raw.length > 0 &&
    raw.length <= maxLen &&
    raw === raw.trim() &&
    !CONTROL_CHAR_RE.test(raw)
  );
}

function isValidIsoUtc(raw: unknown): raw is string {
  if (typeof raw !== 'string' || !STRICT_ISO_UTC_RE.test(raw)) return false;
  const month = Number.parseInt(raw.slice(5, 7), 10);
  const day = Number.parseInt(raw.slice(8, 10), 10);
  const hour = Number.parseInt(raw.slice(11, 13), 10);
  const minute = Number.parseInt(raw.slice(14, 16), 10);
  const second = Number.parseInt(raw.slice(17, 19), 10);
  return (
    month >= 1 && month <= 12 &&
    day >= 1 && day <= 31 &&
    hour >= 0 && hour <= 23 &&
    minute >= 0 && minute <= 59 &&
    second >= 0 && second <= 59
  );
}

function isValidIsoDateOnly(raw: unknown): raw is string {
  if (typeof raw !== 'string' || !STRICT_ISO_DATE_RE.test(raw)) return false;
  const month = Number.parseInt(raw.slice(5, 7), 10);
  const day = Number.parseInt(raw.slice(8, 10), 10);
  return month >= 1 && month <= 12 && day >= 1 && day <= 31;
}

function isValidSha256(raw: unknown): raw is string {
  return typeof raw === 'string' && SHA256_HEX_RE.test(raw);
}

function isValidPositiveInt(raw: unknown): raw is number {
  return typeof raw === 'number' && Number.isSafeInteger(raw) && raw >= 1;
}

function addFinding(
  findings: DeliveryValidationFinding[],
  code: DeliveryErrorCode,
  path: string,
  message: string,
): void {
  findings.push(Object.freeze({ code, path, message }));
}

function finish<T>(
  raw: T,
  findings: DeliveryValidationFinding[],
): DeliveryValidationResult<T> {
  if (findings.length > 0) {
    return deepFreeze({ ok: false, findings });
  }
  return deepFreeze({ ok: true, value: raw, findings: [] });
}

function scanHostileInput(root: unknown, findings: DeliveryValidationFinding[]): boolean {
  let ok = true;
  let nodes = 0;
  const active = new WeakSet<object>();

  const visit = (value: unknown, path: string, depth: number): void => {
    nodes += 1;
    if (nodes > MAX_SCAN_NODES || depth > MAX_SCAN_DEPTH) {
      addFinding(findings, DeliveryErrorCode.HostileInput, path, 'Input exceeds structural safety bounds.');
      ok = false;
      return;
    }
    if (value === null || typeof value !== 'object') {
      if (typeof value === 'function' || typeof value === 'symbol') {
        addFinding(findings, DeliveryErrorCode.HostileInput, path, `Disallowed value type "${typeof value}".`);
        ok = false;
      }
      return;
    }
    const obj = value as object;
    if (active.has(obj)) {
      addFinding(findings, DeliveryErrorCode.HostileInput, path, 'Circular reference rejected.');
      ok = false;
      return;
    }
    if (Array.isArray(obj)) {
      active.add(obj);
      for (let i = 0; i < obj.length; i += 1) {
        const desc = Object.getOwnPropertyDescriptor(obj, i);
        if (desc && (typeof desc.get === 'function' || typeof desc.set === 'function')) {
          addFinding(findings, DeliveryErrorCode.HostileInput, `${path}[${i}]`, 'Accessor property rejected.');
          ok = false;
          continue;
        }
        visit(obj[i], `${path}[${i}]`, depth + 1);
      }
      active.delete(obj);
      return;
    }
    if (!isPlainObject(obj)) {
      addFinding(findings, DeliveryErrorCode.HostileInput, path, 'Only plain objects and arrays are allowed.');
      ok = false;
      return;
    }
    active.add(obj);
    for (const key of Object.getOwnPropertyNames(obj)) {
      if (FORBIDDEN_PROTOTYPE_KEYS.has(key)) {
        addFinding(findings, DeliveryErrorCode.HostileInput, `${path}.${key}`, `Forbidden prototype key "${key}".`);
        ok = false;
        continue;
      }
      if (FORBIDDEN_BYPASS_KEYS.has(key.toLowerCase())) {
        addFinding(findings, DeliveryErrorCode.ForgedAuthorityClaim, `${path}.${key}`, `Forbidden override key "${key}".`);
        ok = false;
        continue;
      }
      const desc = Object.getOwnPropertyDescriptor(obj, key);
      if (desc && (typeof desc.get === 'function' || typeof desc.set === 'function')) {
        addFinding(findings, DeliveryErrorCode.HostileInput, `${path}.${key}`, 'Accessor property rejected.');
        ok = false;
        continue;
      }
      visit(obj[key], `${path}.${key}`, depth + 1);
    }
    active.delete(obj);
  };

  visit(root, '$', 0);
  return ok;
}

function checkHeader(
  raw: Record<string, unknown>,
  ctx: DeliveryValidationContext,
  findings: DeliveryValidationFinding[],
): boolean {
  if (!isValidStrictId(ctx.expectedTenantId)) {
    addFinding(findings, DeliveryErrorCode.CrossTenantReference, 'ctx.expectedTenantId', 'Expected tenantId is invalid.');
    return false;
  }
  if (raw.contractVersion !== DELIVERY_CONTRACT_VERSION) {
    addFinding(
      findings,
      DeliveryErrorCode.InvalidStateFields,
      '$.contractVersion',
      `Expected contractVersion "${DELIVERY_CONTRACT_VERSION}".`,
    );
  }
  if (!isValidStrictId(raw.tenantId)) {
    addFinding(findings, DeliveryErrorCode.InvalidIdentifier, '$.tenantId', 'Invalid tenantId.');
    return false;
  }
  if (raw.tenantId !== ctx.expectedTenantId) {
    addFinding(findings, DeliveryErrorCode.CrossTenantReference, '$.tenantId', 'Entity tenantId does not match expected tenant.');
    return false;
  }
  return true;
}

function readNonNegScaledQty(
  raw: unknown,
  path: string,
  findings: DeliveryValidationFinding[],
): ScaledQuantity | null {
  if (typeof raw !== 'bigint') {
    addFinding(
      findings,
      DeliveryErrorCode.InvalidQuantity,
      path,
      'Quantity must be an exact BigInt ScaledQuantity (QUANTITY_SCALE = 1000); numbers and floats are rejected.',
    );
    return null;
  }
  if (raw < 0n || raw > MAX_INVENTORY_SCALED_QUANTITY) {
    addFinding(
      findings,
      DeliveryErrorCode.InvalidQuantity,
      path,
      'Quantity must be within [0, MAX_INVENTORY_SCALED_QUANTITY].',
    );
    return null;
  }
  return raw as ScaledQuantity;
}

function readPaisa(
  raw: unknown,
  path: string,
  findings: DeliveryValidationFinding[],
  allowNegative: boolean,
): PaisaAmount | null {
  if (typeof raw !== 'bigint') {
    addFinding(
      findings,
      DeliveryErrorCode.InvalidMoney,
      path,
      'Monetary amount must be an exact BigInt PaisaAmount; numbers and floats are rejected.',
    );
    return null;
  }
  if ((!allowNegative && raw < 0n) || raw < -MAX_COST_PAISA || raw > MAX_COST_PAISA) {
    addFinding(
      findings,
      DeliveryErrorCode.InvalidMoney,
      path,
      allowNegative
        ? 'Monetary amount exceeds MAX_COST_PAISA bounds.'
        : 'Monetary amount must be non-negative and within MAX_COST_PAISA.',
    );
    return null;
  }
  return raw as PaisaAmount;
}

function requireTenantMatch(
  rawTenant: unknown,
  expected: TenantId,
  path: string,
  findings: DeliveryValidationFinding[],
): void {
  if (!isValidStrictId(rawTenant) || rawTenant !== expected) {
    addFinding(findings, DeliveryErrorCode.CrossTenantReference, path, 'Cross-tenant or invalid nested tenantId.');
  }
}

function requireFalseFlag(
  raw: Record<string, unknown>,
  field: string,
  code: DeliveryErrorCode,
  findings: DeliveryValidationFinding[],
): void {
  if (raw[field] !== false) {
    addFinding(findings, code, `$.${field}`, `Field "${field}" must strictly be false.`);
  }
}

function makeSkuBatchKey(
  manifestId: string,
  productId: string,
  baseUnitId: string,
  batchId: string | null,
): string {
  return `${manifestId}\u0000${productId}\u0000${baseUnitId}\u0000${batchId ?? '__NO_BATCH__'}`;
}

// ---------------------------------------------------------------------------
// 1. DeliveryTrip
// ---------------------------------------------------------------------------

export function validateDeliveryTrip(
  raw: unknown,
  ctx: DeliveryValidationContext,
): DeliveryValidationResult<DeliveryTrip> {
  const findings: DeliveryValidationFinding[] = [];
  if (!isPlainObject(raw)) {
    addFinding(findings, DeliveryErrorCode.MalformedInput, '$', 'DeliveryTrip must be a plain object.');
    return finish(raw as unknown as DeliveryTrip, findings);
  }
  if (!scanHostileInput(raw, findings)) return finish(raw as unknown as DeliveryTrip, findings);
  checkHeader(raw, ctx, findings);

  if (!isValidStrictId(raw.tripId)) addFinding(findings, DeliveryErrorCode.InvalidIdentifier, '$.tripId', 'Invalid tripId.');
  if (!isValidStrictId(raw.warehouseId)) addFinding(findings, DeliveryErrorCode.InvalidIdentifier, '$.warehouseId', 'Invalid warehouseId.');
  if (!isValidIsoDateOnly(raw.plannedDateIso)) addFinding(findings, DeliveryErrorCode.InvalidTimestamp, '$.plannedDateIso', 'Invalid plannedDateIso.');
  if (!isValidPositiveInt(raw.version)) addFinding(findings, DeliveryErrorCode.InvalidVersion, '$.version', 'version must be a positive safe integer.');
  if (!isValidStrictId(raw.createdByActorId)) addFinding(findings, DeliveryErrorCode.InvalidIdentifier, '$.createdByActorId', 'Invalid createdByActorId.');
  if (!isValidIsoUtc(raw.createdAtUtc)) addFinding(findings, DeliveryErrorCode.InvalidTimestamp, '$.createdAtUtc', 'Invalid createdAtUtc.');
  requireFalseFlag(raw, 'stockStatusImplied', DeliveryErrorCode.PostingFlagViolation, findings);

  const status = raw.status as DeliveryTripStatus;
  if (!TRIP_STATUSES.has(status)) {
    addFinding(findings, DeliveryErrorCode.InvalidStatus, '$.status', 'Invalid DeliveryTrip status.');
  }

  if (raw.routeRef !== null) {
    if (!isPlainObject(raw.routeRef)) {
      addFinding(findings, DeliveryErrorCode.MalformedInput, '$.routeRef', 'routeRef must be object or null.');
    } else {
      requireTenantMatch(raw.routeRef.tenantId, ctx.expectedTenantId, '$.routeRef.tenantId', findings);
      if (!isValidStrictId(raw.routeRef.routeId)) addFinding(findings, DeliveryErrorCode.InvalidIdentifier, '$.routeRef.routeId', 'Invalid routeId.');
      if (!isValidBoundedText(raw.routeRef.routeCode, 64)) addFinding(findings, DeliveryErrorCode.MalformedInput, '$.routeRef.routeCode', 'Invalid routeCode.');
      if (!isValidBoundedText(raw.routeRef.routeLabel, 128)) addFinding(findings, DeliveryErrorCode.MalformedInput, '$.routeRef.routeLabel', 'Invalid routeLabel.');
    }
  }

  if (raw.dispatchedAtUtc !== null && !isValidIsoUtc(raw.dispatchedAtUtc)) {
    addFinding(findings, DeliveryErrorCode.InvalidTimestamp, '$.dispatchedAtUtc', 'Invalid dispatchedAtUtc.');
  }
  if (raw.closedAtUtc !== null && !isValidIsoUtc(raw.closedAtUtc)) {
    addFinding(findings, DeliveryErrorCode.InvalidTimestamp, '$.closedAtUtc', 'Invalid closedAtUtc.');
  }
  if ((status === 'dispatched' || status === 'in_progress' || status === 'returning' || status === 'reconciling' || status === 'closed') && raw.dispatchedAtUtc === null) {
    addFinding(findings, DeliveryErrorCode.InvalidStateFields, '$.dispatchedAtUtc', `Trip in "${status}" requires dispatchedAtUtc.`);
  }
  if (status === 'closed' && raw.closedAtUtc === null) {
    addFinding(findings, DeliveryErrorCode.InvalidStateFields, '$.closedAtUtc', 'Closed trip requires closedAtUtc.');
  }
  if ((status === 'draft' || status === 'planned' || status === 'cancelled_pre_dispatch') && raw.dispatchedAtUtc !== null) {
    addFinding(findings, DeliveryErrorCode.InvalidStateFields, '$.dispatchedAtUtc', `Trip in "${status}" cannot have dispatchedAtUtc.`);
  }
  if ((status === 'assigned' || status === 'manifested' || status === 'dispatched' || status === 'in_progress') && !isValidStrictId(raw.activeAssignmentRefId)) {
    addFinding(findings, DeliveryErrorCode.InvalidStateFields, '$.activeAssignmentRefId', `Trip in "${status}" requires activeAssignmentRefId.`);
  }

  if (!Array.isArray(raw.manifestIds) || !Array.isArray(raw.stopIds)) {
    addFinding(findings, DeliveryErrorCode.MalformedInput, '$', 'manifestIds and stopIds must be arrays.');
  } else {
    const seenManifests = new Set<string>();
    for (let i = 0; i < raw.manifestIds.length; i += 1) {
      const id = raw.manifestIds[i];
      if (!isValidStrictId(id) || seenManifests.has(id)) {
        addFinding(findings, DeliveryErrorCode.DuplicateLine, `$.manifestIds[${i}]`, 'Invalid or duplicate manifestId.');
      } else {
        seenManifests.add(id);
      }
    }
    const seenStops = new Set<string>();
    for (let i = 0; i < raw.stopIds.length; i += 1) {
      const id = raw.stopIds[i];
      if (!isValidStrictId(id) || seenStops.has(id)) {
        addFinding(findings, DeliveryErrorCode.DuplicateLine, `$.stopIds[${i}]`, 'Invalid or duplicate stopId.');
      } else {
        seenStops.add(id);
      }
    }
  }

  return finish(raw as unknown as DeliveryTrip, findings);
}

// ---------------------------------------------------------------------------
// 2. DeliveryStop
// ---------------------------------------------------------------------------

export function validateDeliveryStop(
  raw: unknown,
  ctx: DeliveryValidationContext,
): DeliveryValidationResult<DeliveryStop> {
  const findings: DeliveryValidationFinding[] = [];
  if (!isPlainObject(raw)) {
    addFinding(findings, DeliveryErrorCode.MalformedInput, '$', 'DeliveryStop must be a plain object.');
    return finish(raw as unknown as DeliveryStop, findings);
  }
  if (!scanHostileInput(raw, findings)) return finish(raw as unknown as DeliveryStop, findings);
  checkHeader(raw, ctx, findings);

  for (const field of ['stopId', 'tripId', 'salesOrderId', 'partyId', 'customerId', 'outletId', 'deliveryRefId']) {
    if (!isValidStrictId(raw[field])) addFinding(findings, DeliveryErrorCode.InvalidIdentifier, `$.${field}`, `Invalid ${field}.`);
  }
  if (!isValidPositiveInt(raw.sequenceNumber)) addFinding(findings, DeliveryErrorCode.InvalidStateFields, '$.sequenceNumber', 'sequenceNumber must be >= 1.');
  if (!isValidPositiveInt(raw.version)) addFinding(findings, DeliveryErrorCode.InvalidVersion, '$.version', 'version must be >= 1.');
  requireFalseFlag(raw, 'stockStatusImplied', DeliveryErrorCode.PostingFlagViolation, findings);

  const status = raw.status as DeliveryStopStatus;
  if (!STOP_STATUSES.has(status)) {
    addFinding(findings, DeliveryErrorCode.InvalidStatus, '$.status', 'Invalid DeliveryStop status.');
  }
  if (raw.arrivedAtUtc !== null && !isValidIsoUtc(raw.arrivedAtUtc)) {
    addFinding(findings, DeliveryErrorCode.InvalidTimestamp, '$.arrivedAtUtc', 'Invalid arrivedAtUtc.');
  }
  if (raw.completedAtUtc !== null && !isValidIsoUtc(raw.completedAtUtc)) {
    addFinding(findings, DeliveryErrorCode.InvalidTimestamp, '$.completedAtUtc', 'Invalid completedAtUtc.');
  }
  if ((status === 'delivered_verified' || status === 'partially_delivered') && raw.completedAtUtc === null) {
    addFinding(findings, DeliveryErrorCode.InvalidStateFields, '$.completedAtUtc', `Stop in "${status}" requires completedAtUtc.`);
  }
  if (status === 'pending' && (raw.arrivedAtUtc !== null || raw.completedAtUtc !== null)) {
    addFinding(findings, DeliveryErrorCode.InvalidStateFields, '$.status', 'Pending stop cannot have arrivedAtUtc or completedAtUtc.');
  }

  if (!Array.isArray(raw.lines) || raw.lines.length === 0 || raw.lines.length > MAX_DELIVERY_STOP_LINES) {
    addFinding(findings, DeliveryErrorCode.MalformedInput, '$.lines', 'lines must be a non-empty bounded array.');
  } else {
    const seenLineIds = new Set<string>();
    const seenKeys = new Set<string>();
    for (let i = 0; i < raw.lines.length; i += 1) {
      const line = raw.lines[i];
      const lp = `$.lines[${i}]`;
      if (!isPlainObject(line)) {
        addFinding(findings, DeliveryErrorCode.MalformedInput, lp, 'Stop line must be a plain object.');
        continue;
      }
      requireTenantMatch(line.tenantId, ctx.expectedTenantId, `${lp}.tenantId`, findings);
      if (line.stopId !== raw.stopId) addFinding(findings, DeliveryErrorCode.InvalidStateFields, `${lp}.stopId`, 'Line stopId mismatch.');
      if (!isValidStrictId(line.stopLineId) || seenLineIds.has(line.stopLineId)) {
        addFinding(findings, DeliveryErrorCode.DuplicateLine, `${lp}.stopLineId`, 'Invalid or duplicate stopLineId.');
      } else {
        seenLineIds.add(line.stopLineId);
      }
      if (!isValidStrictId(line.salesOrderLineId) || !isValidStrictId(line.productId) || !isValidStrictId(line.baseUnitId)) {
        addFinding(findings, DeliveryErrorCode.InvalidIdentifier, lp, 'Invalid orderLine/product/unit ID.');
      }
      if (line.batchId !== null && !isValidStrictId(line.batchId)) {
        addFinding(findings, DeliveryErrorCode.InvalidIdentifier, `${lp}.batchId`, 'Invalid batchId.');
      }
      const key = `${String(line.salesOrderLineId)}\u0000${String(line.productId)}\u0000${String(line.batchId ?? '__NO_BATCH__')}`;
      if (seenKeys.has(key)) {
        addFinding(findings, DeliveryErrorCode.DuplicateLine, lp, 'Duplicate (salesOrderLineId, productId, batchId) stop line.');
      } else {
        seenKeys.add(key);
      }
      const qty = readNonNegScaledQty(line.plannedQty, `${lp}.plannedQty`, findings);
      if (qty !== null && qty === 0n) {
        addFinding(findings, DeliveryErrorCode.InvalidQuantity, `${lp}.plannedQty`, 'plannedQty must be > 0n.');
      }
    }
  }

  return finish(raw as unknown as DeliveryStop, findings);
}

// ---------------------------------------------------------------------------
// 3. DeliveryAssignment (Vehicle != Custodian; No AI; No Invented EmployeeId)
// ---------------------------------------------------------------------------

export function validateDeliveryAssignment(
  raw: unknown,
  ctx: DeliveryValidationContext,
): DeliveryValidationResult<DeliveryAssignment> {
  const findings: DeliveryValidationFinding[] = [];
  if (!isPlainObject(raw)) {
    addFinding(findings, DeliveryErrorCode.MalformedInput, '$', 'DeliveryAssignment must be a plain object.');
    return finish(raw as unknown as DeliveryAssignment, findings);
  }
  if (!scanHostileInput(raw, findings)) return finish(raw as unknown as DeliveryAssignment, findings);
  checkHeader(raw, ctx, findings);

  for (const field of ['assignmentRefId', 'tripId', 'warehouseId', 'driverActorId', 'assignedByActorId']) {
    if (!isValidStrictId(raw[field])) addFinding(findings, DeliveryErrorCode.InvalidIdentifier, `$.${field}`, `Invalid ${field}.`);
  }
  if (raw.driverActorKind === ActorKind.AiAgent) {
    addFinding(findings, DeliveryErrorCode.AiActorForbidden, '$.driverActorKind', 'AI actors cannot be assigned as delivery drivers.');
  }
  if (!isValidPositiveInt(raw.version)) addFinding(findings, DeliveryErrorCode.InvalidVersion, '$.version', 'version must be >= 1.');
  if (!ASSIGNMENT_STATUSES.has(raw.status as DeliveryAssignmentStatus)) {
    addFinding(findings, DeliveryErrorCode.InvalidStatus, '$.status', 'Invalid DeliveryAssignment status.');
  }
  requireFalseFlag(raw, 'isLiveHrVerified', DeliveryErrorCode.ForgedAuthorityClaim, findings);

  if (!isValidIsoUtc(raw.validFromUtc) || !isValidIsoUtc(raw.validUntilUtc)) {
    addFinding(findings, DeliveryErrorCode.InvalidTimestamp, '$.validFromUtc', 'Invalid validity timestamps.');
  } else if (raw.validUntilUtc < raw.validFromUtc) {
    addFinding(findings, DeliveryErrorCode.InvalidStateFields, '$.validUntilUtc', 'validUntilUtc cannot precede validFromUtc.');
  }

  if (!isPlainObject(raw.vehicleRef)) {
    addFinding(findings, DeliveryErrorCode.MalformedInput, '$.vehicleRef', 'vehicleRef must be a plain object.');
  } else {
    requireTenantMatch(raw.vehicleRef.tenantId, ctx.expectedTenantId, '$.vehicleRef.tenantId', findings);
    if (!isValidStrictId(raw.vehicleRef.vehicleRefId)) {
      addFinding(findings, DeliveryErrorCode.InvalidIdentifier, '$.vehicleRef.vehicleRefId', 'Invalid vehicleRefId.');
    }
  }

  if (!isPlainObject(raw.custodianRef)) {
    addFinding(findings, DeliveryErrorCode.MalformedInput, '$.custodianRef', 'custodianRef must be a plain object.');
  } else {
    requireTenantMatch(raw.custodianRef.tenantId, ctx.expectedTenantId, '$.custodianRef.tenantId', findings);
    const vehId = isPlainObject(raw.vehicleRef) ? raw.vehicleRef.vehicleRefId : null;
    if (
      raw.custodianRef.kind === 'vehicle' ||
      (vehId !== null && (raw.custodianRef.custodianRefId === vehId || raw.driverActorId === vehId))
    ) {
      addFinding(
        findings,
        DeliveryErrorCode.VehicleAsCustodianForbidden,
        '$.custodianRef',
        'A vehicle reference can never be a responsible custodian or driverActorId.',
      );
    }
    if (raw.custodianRef.kind === 'assigned_driver' && raw.custodianRef.actorId !== raw.driverActorId) {
      addFinding(findings, DeliveryErrorCode.InvalidStateFields, '$.custodianRef.actorId', 'custodianRef.actorId must match driverActorId.');
    }
  }

  if (raw.supersedesAssignmentRefId !== null) {
    if (!isValidStrictId(raw.supersedesAssignmentRefId)) {
      addFinding(findings, DeliveryErrorCode.InvalidIdentifier, '$.supersedesAssignmentRefId', 'Invalid supersedesAssignmentRefId.');
    }
    if (!isValidBoundedText(raw.reassignmentReason)) {
      addFinding(findings, DeliveryErrorCode.InvalidAmendment, '$.reassignmentReason', 'Reassignment requires explicit reassignmentReason.');
    }
  }

  return finish(raw as unknown as DeliveryAssignment, findings);
}

// ---------------------------------------------------------------------------
// 4. DispatchManifest & Versioned Amendment Validation
// ---------------------------------------------------------------------------

export function validateDispatchManifest(
  raw: unknown,
  ctx: DeliveryValidationContext,
): DeliveryValidationResult<DispatchManifest> {
  const findings: DeliveryValidationFinding[] = [];
  if (!isPlainObject(raw)) {
    addFinding(findings, DeliveryErrorCode.MalformedInput, '$', 'DispatchManifest must be a plain object.');
    return finish(raw as unknown as DispatchManifest, findings);
  }
  if (!scanHostileInput(raw, findings)) return finish(raw as unknown as DispatchManifest, findings);
  checkHeader(raw, ctx, findings);

  for (const field of ['manifestId', 'tripId', 'warehouseId']) {
    if (!isValidStrictId(raw[field])) addFinding(findings, DeliveryErrorCode.InvalidIdentifier, `$.${field}`, `Invalid ${field}.`);
  }
  if (!isValidPositiveInt(raw.manifestVersion)) {
    addFinding(findings, DeliveryErrorCode.InvalidVersion, '$.manifestVersion', 'manifestVersion must be >= 1.');
  }
  const status = raw.status as DispatchManifestStatus;
  if (!MANIFEST_STATUSES.has(status)) {
    addFinding(findings, DeliveryErrorCode.InvalidStatus, '$.status', 'Invalid DispatchManifest status.');
  }
  requireFalseFlag(raw, 'impliesStockIssued', DeliveryErrorCode.PostingFlagViolation, findings);

  if (typeof raw.manifestVersion === 'number' && raw.manifestVersion > 1) {
    if (!isValidStrictId(raw.supersedesManifestId)) {
      addFinding(findings, DeliveryErrorCode.InvalidAmendment, '$.supersedesManifestId', 'Version > 1 requires supersedesManifestId.');
    }
    if (!isValidBoundedText(raw.amendmentReason)) {
      addFinding(findings, DeliveryErrorCode.InvalidAmendment, '$.amendmentReason', 'Version > 1 requires amendmentReason.');
    }
  }
  if (status === 'amended' && (!isValidStrictId(raw.supersedesManifestId) || !isValidBoundedText(raw.amendmentReason))) {
    addFinding(findings, DeliveryErrorCode.InvalidAmendment, '$.status', 'Amended manifest requires supersedesManifestId and amendmentReason.');
  }
  if (status === 'handed_over') {
    if (!isValidSha256(raw.contentDigestSha256)) {
      addFinding(findings, DeliveryErrorCode.InvalidStateFields, '$.contentDigestSha256', 'Handed-over manifest requires 64-hex SHA-256 contentDigestSha256.');
    }
    if (!isValidIsoUtc(raw.handedOverAtUtc)) {
      addFinding(findings, DeliveryErrorCode.InvalidTimestamp, '$.handedOverAtUtc', 'Handed-over manifest requires handedOverAtUtc.');
    }
    if (!isValidStrictId(raw.finalizedByActorId) || !isValidIsoUtc(raw.finalizedAtUtc)) {
      addFinding(findings, DeliveryErrorCode.InvalidStateFields, '$.finalizedByActorId', 'Handed-over manifest requires finalization metadata.');
    }
  }
  if ((status === 'draft' || status === 'cancelled_pre_dispatch') && raw.handedOverAtUtc !== null) {
    addFinding(findings, DeliveryErrorCode.InvalidStateFields, '$.handedOverAtUtc', `Manifest in "${status}" cannot have handedOverAtUtc.`);
  }

  if (!Array.isArray(raw.lines) || raw.lines.length === 0 || raw.lines.length > MAX_MANIFEST_LINES) {
    addFinding(findings, DeliveryErrorCode.MalformedInput, '$.lines', 'Manifest lines must be a non-empty bounded array.');
  } else {
    const seenIds = new Set<string>();
    const seenTuples = new Set<string>();
    for (let i = 0; i < raw.lines.length; i += 1) {
      const line = raw.lines[i];
      const lp = `$.lines[${i}]`;
      if (!isPlainObject(line)) {
        addFinding(findings, DeliveryErrorCode.MalformedInput, lp, 'Manifest line must be a plain object.');
        continue;
      }
      requireTenantMatch(line.tenantId, ctx.expectedTenantId, `${lp}.tenantId`, findings);
      if (line.manifestId !== raw.manifestId) {
        addFinding(findings, DeliveryErrorCode.InvalidStateFields, `${lp}.manifestId`, 'Line manifestId mismatch.');
      }
      if (!isValidStrictId(line.manifestLineId) || seenIds.has(line.manifestLineId)) {
        addFinding(findings, DeliveryErrorCode.DuplicateLine, `${lp}.manifestLineId`, 'Invalid or duplicate manifestLineId.');
      } else {
        seenIds.add(line.manifestLineId);
      }
      for (const f of ['stopId', 'salesOrderId', 'salesOrderLineId', 'packStagingId', 'packageId', 'productId', 'baseUnitId']) {
        if (!isValidStrictId(line[f])) addFinding(findings, DeliveryErrorCode.InvalidIdentifier, `${lp}.${f}`, `Invalid ${f}.`);
      }
      if (line.batchId !== null && !isValidStrictId(line.batchId)) {
        addFinding(findings, DeliveryErrorCode.InvalidIdentifier, `${lp}.batchId`, 'Invalid batchId.');
      }
      if (line.handlingUnitId !== null && !isValidStrictId(line.handlingUnitId)) {
        addFinding(findings, DeliveryErrorCode.InvalidIdentifier, `${lp}.handlingUnitId`, 'Invalid handlingUnitId.');
      }
      if (line.reservationId !== null && !isValidStrictId(line.reservationId)) {
        addFinding(findings, DeliveryErrorCode.InvalidIdentifier, `${lp}.reservationId`, 'Invalid reservationId.');
      }
      const tupleKey = `${String(line.stopId)}\u0000${String(line.salesOrderLineId)}\u0000${String(line.packageId)}\u0000${String(line.batchId ?? '__NO_BATCH__')}`;
      if (seenTuples.has(tupleKey)) {
        addFinding(findings, DeliveryErrorCode.DuplicateLine, lp, 'Duplicate/conflicting manifest line tuple (stopId, salesOrderLineId, packageId, batchId).');
      } else {
        seenTuples.add(tupleKey);
      }
      const qty = readNonNegScaledQty(line.dispatchedQty, `${lp}.dispatchedQty`, findings);
      if (qty !== null && qty === 0n) {
        addFinding(findings, DeliveryErrorCode.InvalidQuantity, `${lp}.dispatchedQty`, 'dispatchedQty must be > 0n.');
      }
    }
  }

  return finish(raw as unknown as DispatchManifest, findings);
}

export function validateManifestAmendment(
  previous: DispatchManifest,
  next: DispatchManifest,
  ctx: DeliveryValidationContext,
): DeliveryValidationResult<DispatchManifest> {
  const findings: DeliveryValidationFinding[] = [];
  const nextCheck = validateDispatchManifest(next, ctx);
  if (!nextCheck.ok) {
    findings.push(...nextCheck.findings);
  }
  if (previous.tenantId !== ctx.expectedTenantId || next.tenantId !== ctx.expectedTenantId) {
    addFinding(findings, DeliveryErrorCode.CrossTenantReference, '$.tenantId', 'Amendment cannot cross tenant boundaries.');
  }
  if (previous.tripId !== next.tripId || previous.warehouseId !== next.warehouseId) {
    addFinding(findings, DeliveryErrorCode.InvalidAmendment, '$.tripId', 'Amendment must preserve tripId and warehouseId.');
  }
  if (previous.status === 'handed_over') {
    addFinding(
      findings,
      DeliveryErrorCode.InvalidAmendment,
      'previous.status',
      'Post-handover manifest is immutable; use compensating exception/return events instead of amendment.',
    );
  }
  if (next.manifestVersion !== previous.manifestVersion + 1) {
    addFinding(findings, DeliveryErrorCode.InvalidVersion, '$.manifestVersion', 'Amendment must increment manifestVersion by exactly 1.');
  }
  if (next.supersedesManifestId !== previous.manifestId) {
    addFinding(findings, DeliveryErrorCode.InvalidAmendment, '$.supersedesManifestId', 'Amendment must reference previous manifestId.');
  }
  if (!isValidBoundedText(next.amendmentReason)) {
    addFinding(findings, DeliveryErrorCode.InvalidAmendment, '$.amendmentReason', 'Amendment requires explicit amendmentReason.');
  }
  return finish(next, findings);
}

// ---------------------------------------------------------------------------
// 5. CustodyHandover
// ---------------------------------------------------------------------------

export function validateCustodyHandover(
  raw: unknown,
  ctx: DeliveryValidationContext,
): DeliveryValidationResult<CustodyHandover> {
  const findings: DeliveryValidationFinding[] = [];
  if (!isPlainObject(raw)) {
    addFinding(findings, DeliveryErrorCode.MalformedInput, '$', 'CustodyHandover must be a plain object.');
    return finish(raw as unknown as CustodyHandover, findings);
  }
  if (!scanHostileInput(raw, findings)) return finish(raw as unknown as CustodyHandover, findings);
  checkHeader(raw, ctx, findings);

  for (const f of ['handoverRefId', 'operationId', 'manifestId', 'tripId', 'warehouseId', 'vehicleRefId', 'fromCustodianRefId', 'toCustodianRefId', 'warehouseIssuerActorId', 'receivingDriverActorId']) {
    if (!isValidStrictId(raw[f])) addFinding(findings, DeliveryErrorCode.InvalidIdentifier, `$.${f}`, `Invalid ${f}.`);
  }
  if (ctx.priorOperationIds && isValidStrictId(raw.operationId) && ctx.priorOperationIds.has(raw.operationId)) {
    addFinding(findings, DeliveryErrorCode.DuplicateOperationId, '$.operationId', 'Duplicate handover operationId rejected.');
  }
  if (!HANDOVER_OUTCOMES.has(raw.outcome as CustodyHandoverOutcome)) {
    addFinding(findings, DeliveryErrorCode.InvalidStatus, '$.outcome', 'Invalid CustodyHandover outcome.');
  }
  if (!isValidIsoUtc(raw.occurredAtUtc)) addFinding(findings, DeliveryErrorCode.InvalidTimestamp, '$.occurredAtUtc', 'Invalid occurredAtUtc.');
  if (raw.warehouseIssuerActorId === raw.receivingDriverActorId) {
    addFinding(findings, DeliveryErrorCode.SodViolation, '$.receivingDriverActorId', 'SoD violation: warehouse issuer cannot accept handover as driver.');
  }
  if (raw.toCustodianRefId === raw.vehicleRefId || raw.fromCustodianRefId === raw.vehicleRefId) {
    addFinding(findings, DeliveryErrorCode.VehicleAsCustodianForbidden, '$.toCustodianRefId', 'Vehicle ID cannot be a custodianRefId.');
  }
  if (raw.outcome === 'accepted' && !isValidStrictId(raw.acceptanceEvidenceRef)) {
    addFinding(findings, DeliveryErrorCode.InvalidStateFields, '$.acceptanceEvidenceRef', 'Accepted handover requires acceptanceEvidenceRef.');
  }
  if ((raw.outcome === 'rejected' || raw.outcome === 'partial_exception') && !isValidBoundedText(raw.exceptionReason)) {
    addFinding(findings, DeliveryErrorCode.InvalidStateFields, '$.exceptionReason', 'Rejected or partial handover requires exceptionReason.');
  }
  requireFalseFlag(raw, 'enablesWarehousePosting', DeliveryErrorCode.PostingFlagViolation, findings);
  requireFalseFlag(raw, 'mutatesReservations', DeliveryErrorCode.PostingFlagViolation, findings);

  return finish(raw as unknown as CustodyHandover, findings);
}

// ---------------------------------------------------------------------------
// 6. DeliveryExecution
// ---------------------------------------------------------------------------

export function validateDeliveryExecution(
  raw: unknown,
  ctx: DeliveryValidationContext,
): DeliveryValidationResult<DeliveryExecution> {
  const findings: DeliveryValidationFinding[] = [];
  if (!isPlainObject(raw)) {
    addFinding(findings, DeliveryErrorCode.MalformedInput, '$', 'DeliveryExecution must be a plain object.');
    return finish(raw as unknown as DeliveryExecution, findings);
  }
  if (!scanHostileInput(raw, findings)) return finish(raw as unknown as DeliveryExecution, findings);
  checkHeader(raw, ctx, findings);

  for (const f of ['attemptId', 'operationId', 'stopId', 'tripId', 'manifestId', 'driverActorId']) {
    if (!isValidStrictId(raw[f])) addFinding(findings, DeliveryErrorCode.InvalidIdentifier, `$.${f}`, `Invalid ${f}.`);
  }
  if (ctx.priorOperationIds && isValidStrictId(raw.operationId) && ctx.priorOperationIds.has(raw.operationId)) {
    addFinding(findings, DeliveryErrorCode.DuplicateOperationId, '$.operationId', 'Duplicate execution operationId rejected.');
  }
  if (!isValidPositiveInt(raw.attemptNumber)) {
    addFinding(findings, DeliveryErrorCode.InvalidVersion, '$.attemptNumber', 'attemptNumber must be >= 1.');
  } else if (ctx.priorStopAttemptKeys && isValidStrictId(raw.stopId)) {
    const k = `${raw.stopId}#${raw.attemptNumber}`;
    if (ctx.priorStopAttemptKeys.has(k)) {
      addFinding(findings, DeliveryErrorCode.DuplicateOperationId, '$.attemptNumber', 'Duplicate (stopId, attemptNumber) rejected.');
    }
  }
  const outcome = raw.outcome as DeliveryExecutionOutcome;
  if (!EXECUTION_OUTCOMES.has(outcome)) {
    addFinding(findings, DeliveryErrorCode.InvalidStatus, '$.outcome', 'Invalid DeliveryExecution outcome.');
  }
  if (!isValidIsoUtc(raw.occurredAtUtc)) addFinding(findings, DeliveryErrorCode.InvalidTimestamp, '$.occurredAtUtc', 'Invalid occurredAtUtc.');
  requireFalseFlag(raw, 'impliesStockIssued', DeliveryErrorCode.PostingFlagViolation, findings);
  requireFalseFlag(raw, 'impliesInvoiceFinalized', DeliveryErrorCode.PostingFlagViolation, findings);

  if ((outcome === 'failed' || outcome === 'refused' || outcome === 'cancelled_post_dispatch') && !isValidBoundedText(raw.reasonCode, 128)) {
    addFinding(findings, DeliveryErrorCode.InvalidStateFields, '$.reasonCode', `Outcome "${outcome}" requires reasonCode.`);
  }

  if (!Array.isArray(raw.lines) || raw.lines.length === 0 || raw.lines.length > MAX_DELIVERY_STOP_LINES) {
    addFinding(findings, DeliveryErrorCode.MalformedInput, '$.lines', 'lines must be a non-empty bounded array.');
  } else {
    const seen = new Set<string>();
    for (let i = 0; i < raw.lines.length; i += 1) {
      const line = raw.lines[i];
      const lp = `$.lines[${i}]`;
      if (!isPlainObject(line)) {
        addFinding(findings, DeliveryErrorCode.MalformedInput, lp, 'Execution line must be a plain object.');
        continue;
      }
      requireTenantMatch(line.tenantId, ctx.expectedTenantId, `${lp}.tenantId`, findings);
      if (line.attemptId !== raw.attemptId) addFinding(findings, DeliveryErrorCode.InvalidStateFields, `${lp}.attemptId`, 'Line attemptId mismatch.');
      if (!isValidStrictId(line.outcomeLineId) || seen.has(line.outcomeLineId)) {
        addFinding(findings, DeliveryErrorCode.DuplicateLine, `${lp}.outcomeLineId`, 'Invalid or duplicate outcomeLineId.');
      } else {
        seen.add(line.outcomeLineId);
      }
      for (const f of ['manifestLineId', 'productId', 'baseUnitId']) {
        if (!isValidStrictId(line[f])) addFinding(findings, DeliveryErrorCode.InvalidIdentifier, `${lp}.${f}`, `Invalid ${f}.`);
      }
      const expected = readNonNegScaledQty(line.expectedQty, `${lp}.expectedQty`, findings);
      const delivered = readNonNegScaledQty(line.deliveredQty, `${lp}.deliveredQty`, findings);
      const returned = readNonNegScaledQty(line.returnedToVehicleQty, `${lp}.returnedToVehicleQty`, findings);
      const unresolved = readNonNegScaledQty(line.unresolvedQty, `${lp}.unresolvedQty`, findings);
      if (expected !== null && delivered !== null && returned !== null && unresolved !== null) {
        if ((outcome === 'failed' || outcome === 'refused' || outcome === 'cancelled_post_dispatch') && delivered > 0n) {
          addFinding(findings, DeliveryErrorCode.InvalidStateFields, `${lp}.deliveredQty`, `Outcome "${outcome}" cannot report deliveredQty > 0n.`);
        }
        const sum = delivered + returned + unresolved;
        if (sum > expected) {
          addFinding(findings, DeliveryErrorCode.QuantityOverAllocation, lp, 'delivered + returned + unresolved exceeds expectedQty.');
        } else if (sum !== expected) {
          addFinding(findings, DeliveryErrorCode.QuantityConservationViolation, lp, 'delivered + returned + unresolved must equal expectedQty.');
        }
      }
    }
  }

  return finish(raw as unknown as DeliveryExecution, findings);
}

// ---------------------------------------------------------------------------
// 7. ProofOfDelivery (Write-Once Evidence Integrity Gate)
// ---------------------------------------------------------------------------

export function validateProofOfDelivery(
  raw: unknown,
  ctx: DeliveryValidationContext,
): DeliveryValidationResult<ProofOfDelivery> {
  const findings: DeliveryValidationFinding[] = [];
  if (!isPlainObject(raw)) {
    addFinding(findings, DeliveryErrorCode.MalformedInput, '$', 'ProofOfDelivery must be a plain object.');
    return finish(raw as unknown as ProofOfDelivery, findings);
  }
  if (!scanHostileInput(raw, findings)) return finish(raw as unknown as ProofOfDelivery, findings);
  checkHeader(raw, ctx, findings);

  for (const f of ['podRecordId', 'tripId', 'stopId', 'attemptId', 'manifestId', 'capturedByActorId']) {
    if (!isValidStrictId(raw[f])) addFinding(findings, DeliveryErrorCode.InvalidIdentifier, `$.${f}`, `Invalid ${f}.`);
  }
  if (!POD_KINDS.has(raw.evidenceKind as PodEvidenceKind)) addFinding(findings, DeliveryErrorCode.InvalidStatus, '$.evidenceKind', 'Invalid evidenceKind.');
  if (!POD_CHANNELS.has(raw.captureChannel as PodCaptureChannel)) addFinding(findings, DeliveryErrorCode.InvalidStatus, '$.captureChannel', 'Invalid captureChannel.');
  if (!isValidIsoUtc(raw.capturedAtUtc)) addFinding(findings, DeliveryErrorCode.InvalidTimestamp, '$.capturedAtUtc', 'Invalid capturedAtUtc.');
  const status = raw.status as PodStatus;
  if (!POD_STATUSES.has(status)) addFinding(findings, DeliveryErrorCode.InvalidStatus, '$.status', 'Invalid PodStatus.');
  requireFalseFlag(raw, 'liveObjectStorageVerified', DeliveryErrorCode.ForgedAuthorityClaim, findings);

  const meta = raw.storageMetadata;
  if (!isPlainObject(meta)) {
    addFinding(findings, DeliveryErrorCode.MalformedInput, '$.storageMetadata', 'storageMetadata must be a plain object.');
  } else {
    if (!isValidSha256(meta.sha256Digest)) {
      addFinding(findings, DeliveryErrorCode.PodDigestInvalid, '$.storageMetadata.sha256Digest', 'sha256Digest must be lowercase 64-hex.');
    }
    if (!isValidBoundedText(meta.contentType, 128)) {
      addFinding(findings, DeliveryErrorCode.MalformedInput, '$.storageMetadata.contentType', 'Invalid contentType.');
    }
    if (typeof meta.byteLength !== 'number' || !Number.isSafeInteger(meta.byteLength) || meta.byteLength <= 0 || meta.byteLength > MAX_POD_BYTE_LENGTH) {
      addFinding(findings, DeliveryErrorCode.PodIntegrityIncomplete, '$.storageMetadata.byteLength', 'byteLength must be a positive safe integer within MAX_POD_BYTE_LENGTH.');
    }
    if (status === 'pending_upload' && (meta.storageConfirmed === true || meta.integrityVerified === true || raw.verification !== null)) {
      addFinding(findings, DeliveryErrorCode.PodIntegrityIncomplete, '$.status', 'pending_upload POD cannot claim confirmed storage or verification.');
    }
    if (status === 'verified') {
      if (
        meta.storageConfirmed !== true ||
        meta.integrityVerified !== true ||
        meta.writeOnce !== true ||
        !isValidBoundedText(meta.objectKey, 256) ||
        !isValidIsoUtc(meta.uploadedAtUtc)
      ) {
        addFinding(
          findings,
          DeliveryErrorCode.PodIntegrityIncomplete,
          '$.storageMetadata',
          'Verified POD requires writeOnce, storageConfirmed, integrityVerified, objectKey, and uploadedAtUtc.',
        );
      }
    }
  }

  const requireSod = ctx.requirePodVerifierSod !== false;
  if (status === 'verified') {
    if (!isPlainObject(raw.verification)) {
      addFinding(findings, DeliveryErrorCode.PodIntegrityIncomplete, '$.verification', 'Verified POD requires a verification record.');
    } else {
      requireTenantMatch(raw.verification.tenantId, ctx.expectedTenantId, '$.verification.tenantId', findings);
      if (raw.verification.podRecordId !== raw.podRecordId) {
        addFinding(findings, DeliveryErrorCode.InvalidStateFields, '$.verification.podRecordId', 'Verification podRecordId mismatch.');
      }
      if (raw.verification.decision !== 'verified') {
        addFinding(findings, DeliveryErrorCode.InvalidStateFields, '$.verification.decision', 'Verified POD requires decision="verified".');
      }
      if (raw.verification.verifierActorKind === ActorKind.AiAgent) {
        addFinding(findings, DeliveryErrorCode.AiActorForbidden, '$.verification.verifierActorKind', 'AI actors cannot verify POD.');
      }
      if (!isValidStrictId(raw.verification.verifierActorId) || !isValidIsoUtc(raw.verification.verifiedAtUtc)) {
        addFinding(findings, DeliveryErrorCode.PodIntegrityIncomplete, '$.verification', 'Verification requires verifierActorId and verifiedAtUtc.');
      }
      if (requireSod && raw.verification.verifierActorId === raw.capturedByActorId) {
        addFinding(findings, DeliveryErrorCode.SodViolation, '$.verification.verifierActorId', 'SoD violation: capturing actor cannot self-verify POD.');
      }
    }
  }

  return finish(raw as unknown as ProofOfDelivery, findings);
}

// ---------------------------------------------------------------------------
// 8. DeliveryException
// ---------------------------------------------------------------------------

export function validateDeliveryException(
  raw: unknown,
  ctx: DeliveryValidationContext,
): DeliveryValidationResult<DeliveryException> {
  const findings: DeliveryValidationFinding[] = [];
  if (!isPlainObject(raw)) {
    addFinding(findings, DeliveryErrorCode.MalformedInput, '$', 'DeliveryException must be a plain object.');
    return finish(raw as unknown as DeliveryException, findings);
  }
  if (!scanHostileInput(raw, findings)) return finish(raw as unknown as DeliveryException, findings);
  checkHeader(raw, ctx, findings);

  for (const f of ['exceptionId', 'tripId', 'openedByActorId']) {
    if (!isValidStrictId(raw[f])) addFinding(findings, DeliveryErrorCode.InvalidIdentifier, `$.${f}`, `Invalid ${f}.`);
  }
  if (!EXCEPTION_CATEGORIES.has(raw.category as DeliveryExceptionCategory)) addFinding(findings, DeliveryErrorCode.InvalidStatus, '$.category', 'Invalid exception category.');
  if (!EXCEPTION_SEVERITIES.has(raw.severity as DeliveryExceptionSeverity)) addFinding(findings, DeliveryErrorCode.InvalidStatus, '$.severity', 'Invalid exception severity.');
  if (!EXCEPTION_STATUSES.has(raw.status as DeliveryExceptionStatus)) addFinding(findings, DeliveryErrorCode.InvalidStatus, '$.status', 'Invalid exception status.');
  if (!isValidBoundedText(raw.reason)) addFinding(findings, DeliveryErrorCode.MalformedInput, '$.reason', 'Exception requires explicit reason.');
  if (!isValidIsoUtc(raw.openedAtUtc)) addFinding(findings, DeliveryErrorCode.InvalidTimestamp, '$.openedAtUtc', 'Invalid openedAtUtc.');
  if (raw.status === 'resolved' && (!isValidBoundedText(raw.resolutionNote) || !isValidIsoUtc(raw.resolvedAtUtc))) {
    addFinding(findings, DeliveryErrorCode.InvalidStateFields, '$.resolutionNote', 'Resolved exception requires resolutionNote and resolvedAtUtc.');
  }
  if (Array.isArray(raw.affectedLines)) {
    for (let i = 0; i < raw.affectedLines.length; i += 1) {
      const l = raw.affectedLines[i];
      if (!isPlainObject(l)) {
        addFinding(findings, DeliveryErrorCode.MalformedInput, `$.affectedLines[${i}]`, 'Affected line must be object.');
        continue;
      }
      if (!isValidStrictId(l.productId) || !isValidStrictId(l.baseUnitId)) {
        addFinding(findings, DeliveryErrorCode.InvalidIdentifier, `$.affectedLines[${i}]`, 'Invalid product/unit ID.');
      }
      readNonNegScaledQty(l.affectedQty, `$.affectedLines[${i}].affectedQty`, findings);
    }
  } else {
    addFinding(findings, DeliveryErrorCode.MalformedInput, '$.affectedLines', 'affectedLines must be an array.');
  }

  return finish(raw as unknown as DeliveryException, findings);
}

// ---------------------------------------------------------------------------
// 9. DriverReturnDeclaration (NOT Warehouse Verification or Commercial Return)
// ---------------------------------------------------------------------------

export function validateDriverReturnDeclaration(
  raw: unknown,
  ctx: DeliveryValidationContext,
): DeliveryValidationResult<DriverReturnDeclaration> {
  const findings: DeliveryValidationFinding[] = [];
  if (!isPlainObject(raw)) {
    addFinding(findings, DeliveryErrorCode.MalformedInput, '$', 'DriverReturnDeclaration must be a plain object.');
    return finish(raw as unknown as DriverReturnDeclaration, findings);
  }
  if (!scanHostileInput(raw, findings)) return finish(raw as unknown as DriverReturnDeclaration, findings);
  checkHeader(raw, ctx, findings);

  for (const f of ['declarationId', 'operationId', 'tripId', 'manifestId', 'driverActorId', 'destinationWarehouseId']) {
    if (!isValidStrictId(raw[f])) addFinding(findings, DeliveryErrorCode.InvalidIdentifier, `$.${f}`, `Invalid ${f}.`);
  }
  if (ctx.priorOperationIds && isValidStrictId(raw.operationId) && ctx.priorOperationIds.has(raw.operationId)) {
    addFinding(findings, DeliveryErrorCode.DuplicateOperationId, '$.operationId', 'Duplicate return declaration operationId.');
  }
  if (!DRIVER_RETURN_STATUSES.has(raw.status as DriverReturnDeclarationStatus)) {
    addFinding(findings, DeliveryErrorCode.InvalidStatus, '$.status', 'Invalid DriverReturnDeclaration status.');
  }
  if (!isValidPositiveInt(raw.version)) addFinding(findings, DeliveryErrorCode.InvalidVersion, '$.version', 'version must be >= 1.');
  if (!isValidIsoUtc(raw.declaredAtUtc)) addFinding(findings, DeliveryErrorCode.InvalidTimestamp, '$.declaredAtUtc', 'Invalid declaredAtUtc.');
  requireFalseFlag(raw, 'isWarehouseVerified', DeliveryErrorCode.ReturnBoundaryViolation, findings);
  requireFalseFlag(raw, 'isCommercialReturn', DeliveryErrorCode.ReturnBoundaryViolation, findings);

  if (!Array.isArray(raw.lines) || raw.lines.length === 0 || raw.lines.length > MAX_DELIVERY_RETURN_LINES) {
    addFinding(findings, DeliveryErrorCode.MalformedInput, '$.lines', 'lines must be a non-empty bounded array.');
  } else {
    const seen = new Set<string>();
    for (let i = 0; i < raw.lines.length; i += 1) {
      const l = raw.lines[i];
      const lp = `$.lines[${i}]`;
      if (!isPlainObject(l)) {
        addFinding(findings, DeliveryErrorCode.MalformedInput, lp, 'Declaration line must be object.');
        continue;
      }
      requireTenantMatch(l.tenantId, ctx.expectedTenantId, `${lp}.tenantId`, findings);
      if (!isValidStrictId(l.manifestLineId) || seen.has(l.manifestLineId)) {
        addFinding(findings, DeliveryErrorCode.DuplicateLine, `${lp}.manifestLineId`, 'Invalid or duplicate manifestLineId.');
      } else {
        seen.add(l.manifestLineId);
      }
      readNonNegScaledQty(l.undeliveredQty, `${lp}.undeliveredQty`, findings);
      readNonNegScaledQty(l.customerReturnedQty, `${lp}.customerReturnedQty`, findings);
      readNonNegScaledQty(l.damagedInTransitQty, `${lp}.damagedInTransitQty`, findings);
      readNonNegScaledQty(l.missingQty, `${lp}.missingQty`, findings);
    }
  }

  return finish(raw as unknown as DriverReturnDeclaration, findings);
}

// ---------------------------------------------------------------------------
// 10. WarehouseReturnHandover (Physical Dock Receipt -> P7.15; Non-Financial)
// ---------------------------------------------------------------------------

export function validateWarehouseReturnHandover(
  raw: unknown,
  ctx: DeliveryValidationContext,
): DeliveryValidationResult<WarehouseReturnHandover> {
  const findings: DeliveryValidationFinding[] = [];
  if (!isPlainObject(raw)) {
    addFinding(findings, DeliveryErrorCode.MalformedInput, '$', 'WarehouseReturnHandover must be a plain object.');
    return finish(raw as unknown as WarehouseReturnHandover, findings);
  }
  if (!scanHostileInput(raw, findings)) return finish(raw as unknown as WarehouseReturnHandover, findings);
  checkHeader(raw, ctx, findings);

  for (const f of ['returnHandoverId', 'operationId', 'declarationId', 'tripId', 'manifestId', 'destinationWarehouseId', 'driverActorId', 'warehouseReceiverActorId']) {
    if (!isValidStrictId(raw[f])) addFinding(findings, DeliveryErrorCode.InvalidIdentifier, `$.${f}`, `Invalid ${f}.`);
  }
  if (ctx.priorOperationIds && isValidStrictId(raw.operationId) && ctx.priorOperationIds.has(raw.operationId)) {
    addFinding(findings, DeliveryErrorCode.DuplicateOperationId, '$.operationId', 'Duplicate return handover operationId.');
  }
  if (raw.driverActorId === raw.warehouseReceiverActorId) {
    addFinding(findings, DeliveryErrorCode.SodViolation, '$.warehouseReceiverActorId', 'SoD violation: driver cannot receive their own return handover.');
  }
  if (!WH_RETURN_STATUSES.has(raw.status as WarehouseReturnHandoverStatus)) {
    addFinding(findings, DeliveryErrorCode.InvalidStatus, '$.status', 'Invalid WarehouseReturnHandover status.');
  }
  if (!isValidPositiveInt(raw.version)) addFinding(findings, DeliveryErrorCode.InvalidVersion, '$.version', 'version must be >= 1.');
  if (!isValidIsoUtc(raw.receivedAtUtc)) addFinding(findings, DeliveryErrorCode.InvalidTimestamp, '$.receivedAtUtc', 'Invalid receivedAtUtc.');

  for (const flag of ['isCommercialReturn', 'issuesCreditNote', 'issuesRefund', 'makesStockPickable', 'postsStockReceipt']) {
    requireFalseFlag(raw, flag, DeliveryErrorCode.ReturnBoundaryViolation, findings);
  }

  let hasVariance = false;
  if (!Array.isArray(raw.lines) || raw.lines.length === 0 || raw.lines.length > MAX_DELIVERY_RETURN_LINES) {
    addFinding(findings, DeliveryErrorCode.MalformedInput, '$.lines', 'lines must be a non-empty bounded array.');
  } else {
    const seen = new Set<string>();
    for (let i = 0; i < raw.lines.length; i += 1) {
      const l = raw.lines[i];
      const lp = `$.lines[${i}]`;
      if (!isPlainObject(l)) {
        addFinding(findings, DeliveryErrorCode.MalformedInput, lp, 'Handover line must be object.');
        continue;
      }
      requireTenantMatch(l.tenantId, ctx.expectedTenantId, `${lp}.tenantId`, findings);
      if (!isValidStrictId(l.manifestLineId) || seen.has(l.manifestLineId)) {
        addFinding(findings, DeliveryErrorCode.DuplicateLine, `${lp}.manifestLineId`, 'Invalid or duplicate manifestLineId.');
      } else {
        seen.add(l.manifestLineId);
      }
      const declared = readNonNegScaledQty(l.declaredQty, `${lp}.declaredQty`, findings);
      const received = readNonNegScaledQty(l.physicallyReceivedQty, `${lp}.physicallyReceivedQty`, findings);
      if (typeof l.varianceQty !== 'bigint') {
        addFinding(findings, DeliveryErrorCode.InvalidQuantity, `${lp}.varianceQty`, 'varianceQty must be an exact BigInt.');
      } else if (declared !== null && received !== null) {
        const expectedVar = received - declared;
        if (l.varianceQty !== expectedVar) {
          addFinding(findings, DeliveryErrorCode.QuantityConservationViolation, `${lp}.varianceQty`, 'varianceQty must equal physicallyReceivedQty - declaredQty.');
        }
        if (expectedVar !== 0n) hasVariance = true;
      }
    }
  }

  if (hasVariance && raw.status !== 'handover_discrepancy') {
    addFinding(findings, DeliveryErrorCode.InvalidStateFields, '$.status', 'Non-zero dock variance requires status="handover_discrepancy".');
  }

  return finish(raw as unknown as WarehouseReturnHandover, findings);
}

// ---------------------------------------------------------------------------
// 11. CollectionEvidence (Declaration != Verification != Authoritative Receipt)
// ---------------------------------------------------------------------------

export function validateCollectionEvidence(
  raw: unknown,
  ctx: DeliveryValidationContext,
): DeliveryValidationResult<CollectionEvidence> {
  const findings: DeliveryValidationFinding[] = [];
  if (!isPlainObject(raw)) {
    addFinding(findings, DeliveryErrorCode.MalformedInput, '$', 'CollectionEvidence must be a plain object.');
    return finish(raw as unknown as CollectionEvidence, findings);
  }
  if (!scanHostileInput(raw, findings)) return finish(raw as unknown as CollectionEvidence, findings);
  checkHeader(raw, ctx, findings);

  if (!isValidStrictId(raw.tripId)) addFinding(findings, DeliveryErrorCode.InvalidIdentifier, '$.tripId', 'Invalid tripId.');
  requireFalseFlag(raw, 'isAuthoritativeReceipt', DeliveryErrorCode.CashAuthorityViolation, findings);
  requireFalseFlag(raw, 'postsCustomerLedger', DeliveryErrorCode.CashAuthorityViolation, findings);
  requireFalseFlag(raw, 'autoWritesOffVariance', DeliveryErrorCode.CashAuthorityViolation, findings);

  if (raw.settlementStatus !== null && !SETTLEMENT_STATUSES.has(raw.settlementStatus as DriverSettlementStatus)) {
    addFinding(findings, DeliveryErrorCode.InvalidStatus, '$.settlementStatus', 'Invalid settlementStatus.');
  }

  const exp = raw.expected;
  let expCurrency: unknown = null;
  if (!isPlainObject(exp)) {
    addFinding(findings, DeliveryErrorCode.MalformedInput, '$.expected', 'expected must be a plain object.');
  } else {
    requireTenantMatch(exp.tenantId, ctx.expectedTenantId, '$.expected.tenantId', findings);
    if (exp.currency !== SUPPORTED_COST_CURRENCY) {
      addFinding(findings, DeliveryErrorCode.InvalidCurrency, '$.expected.currency', `Currency must be "${SUPPORTED_COST_CURRENCY}".`);
    }
    expCurrency = exp.currency;
    readPaisa(exp.expectedAmountPaisa, '$.expected.expectedAmountPaisa', findings, false);
  }

  const decl = raw.declaration;
  let declaredAmt: PaisaAmount | null = null;
  let driverId: unknown = null;
  if (!isPlainObject(decl)) {
    addFinding(findings, DeliveryErrorCode.MalformedInput, '$.declaration', 'declaration must be a plain object.');
  } else {
    requireTenantMatch(decl.tenantId, ctx.expectedTenantId, '$.declaration.tenantId', findings);
    if (ctx.priorOperationIds && isValidStrictId(decl.operationId) && ctx.priorOperationIds.has(decl.operationId)) {
      addFinding(findings, DeliveryErrorCode.DuplicateOperationId, '$.declaration.operationId', 'Duplicate collection operationId.');
    }
    if (decl.currency !== SUPPORTED_COST_CURRENCY || (expCurrency !== null && decl.currency !== expCurrency)) {
      addFinding(findings, DeliveryErrorCode.InvalidCurrency, '$.declaration.currency', 'Currency mismatch or unsupported currency.');
    }
    if (!PAYMENT_METHODS.has(decl.paymentMethod as PaymentMethod)) {
      addFinding(findings, DeliveryErrorCode.InvalidStatus, '$.declaration.paymentMethod', 'Invalid paymentMethod.');
    }
    if (!COLLECTION_DECL_STATUSES.has(decl.status as CollectionDeclarationStatus)) {
      addFinding(findings, DeliveryErrorCode.InvalidStatus, '$.declaration.status', 'Invalid declaration status.');
    }
    if (!isValidStrictId(decl.driverActorId)) {
      addFinding(findings, DeliveryErrorCode.InvalidIdentifier, '$.declaration.driverActorId', 'Invalid driverActorId.');
    }
    if (!isValidIsoUtc(decl.declaredAtUtc)) {
      addFinding(findings, DeliveryErrorCode.InvalidTimestamp, '$.declaration.declaredAtUtc', 'Invalid declaredAtUtc.');
    }
    driverId = decl.driverActorId;
    declaredAmt = readPaisa(decl.declaredAmountPaisa, '$.declaration.declaredAmountPaisa', findings, false);
    if ((decl.status === 'verified' || decl.status === 'discrepancy') && raw.verification === null) {
      addFinding(
        findings,
        DeliveryErrorCode.CashAuthorityViolation,
        '$.declaration.status',
        'Cash verification cannot be inferred from driver declaration without an independent verification record.',
      );
    }
  }

  const ver = raw.verification;
  if (ver !== null) {
    if (!isPlainObject(ver)) {
      addFinding(findings, DeliveryErrorCode.MalformedInput, '$.verification', 'verification must be object or null.');
    } else {
      if (ver.verifierActorKind === ActorKind.AiAgent) {
        addFinding(findings, DeliveryErrorCode.AiActorForbidden, '$.verification.verifierActorKind', 'AI actors cannot verify cash collections.');
      }
      if (!isValidStrictId(ver.verifierActorId) || !isValidIsoUtc(ver.verifiedAtUtc)) {
        addFinding(findings, DeliveryErrorCode.CashAuthorityViolation, '$.verification', 'Verification requires verifierActorId and verifiedAtUtc.');
      }
      if (driverId !== null && ver.verifierActorId === driverId) {
        addFinding(findings, DeliveryErrorCode.SodViolation, '$.verification.verifierActorId', 'SoD violation: driver cannot self-verify cash collection.');
      }
      const verifiedAmt = readPaisa(ver.verifiedAmountPaisa, '$.verification.verifiedAmountPaisa', findings, false);
      const varianceAmt = readPaisa(ver.variancePaisa, '$.verification.variancePaisa', findings, true);
      if (declaredAmt !== null && verifiedAmt !== null && varianceAmt !== null) {
        if (varianceAmt !== verifiedAmt - declaredAmt) {
          addFinding(findings, DeliveryErrorCode.CashVarianceUnresolved, '$.verification.variancePaisa', 'variancePaisa must equal verifiedAmountPaisa - declaredAmountPaisa.');
        }
        if (varianceAmt !== 0n) {
          if (!isValidBoundedText(ver.varianceReason)) {
            addFinding(findings, DeliveryErrorCode.CashVarianceUnresolved, '$.verification.varianceReason', 'Non-zero variance requires explicit varianceReason.');
          }
          if (raw.settlementStatus === 'closed_reconciled' && !isValidStrictId(ver.escalationApprovalRef)) {
            addFinding(
              findings,
              DeliveryErrorCode.CashVarianceUnresolved,
              '$.settlementStatus',
              'Cannot close settlement with non-zero cash variance without escalationApprovalRef.',
            );
          }
        }
      }
    }
  } else if (raw.settlementStatus === 'verified_pending_p6_receipt' || raw.settlementStatus === 'closed_reconciled') {
    addFinding(findings, DeliveryErrorCode.CashAuthorityViolation, '$.settlementStatus', 'Settlement cannot be verified or closed without verification record.');
  }

  return finish(raw as unknown as CollectionEvidence, findings);
}

// ---------------------------------------------------------------------------
// 12. DeliveryReconciliation (Q_dispatched = Q_delivered + Q_returned + Q_unresolved)
// ---------------------------------------------------------------------------

export function validateDeliveryReconciliation(
  raw: unknown,
  ctx: DeliveryValidationContext,
): DeliveryValidationResult<DeliveryReconciliation> {
  const findings: DeliveryValidationFinding[] = [];
  if (!isPlainObject(raw)) {
    addFinding(findings, DeliveryErrorCode.MalformedInput, '$', 'DeliveryReconciliation must be a plain object.');
    return finish(raw as unknown as DeliveryReconciliation, findings);
  }
  if (!scanHostileInput(raw, findings)) return finish(raw as unknown as DeliveryReconciliation, findings);
  checkHeader(raw, ctx, findings);

  for (const f of ['tripId', 'warehouseId']) {
    if (!isValidStrictId(raw[f])) addFinding(findings, DeliveryErrorCode.InvalidIdentifier, `$.${f}`, `Invalid ${f}.`);
  }
  if (!RECONCILIATION_STATUSES.has(raw.status as DeliveryReconciliationStatus)) {
    addFinding(findings, DeliveryErrorCode.InvalidStatus, '$.status', 'Invalid DeliveryReconciliation status.');
  }
  if (!isValidIsoUtc(raw.evaluatedAtUtc)) addFinding(findings, DeliveryErrorCode.InvalidTimestamp, '$.evaluatedAtUtc', 'Invalid evaluatedAtUtc.');
  requireFalseFlag(raw, 'liveDatabaseBacked', DeliveryErrorCode.ForgedAuthorityClaim, findings);
  requireFalseFlag(raw, 'derivesAuthoritativeStockBalances', DeliveryErrorCode.PostingFlagViolation, findings);
  requireFalseFlag(raw, 'derivesAuthoritativeArBalances', DeliveryErrorCode.CashAuthorityViolation, findings);
  requireFalseFlag(raw, 'enablesWarehousePosting', DeliveryErrorCode.PostingFlagViolation, findings);

  let anyUnresolved = false;
  if (!Array.isArray(raw.lines) || raw.lines.length === 0 || raw.lines.length > MAX_MANIFEST_LINES) {
    addFinding(findings, DeliveryErrorCode.MalformedInput, '$.lines', 'lines must be a non-empty bounded array.');
  } else {
    const seen = new Set<string>();
    for (let i = 0; i < raw.lines.length; i += 1) {
      const l = raw.lines[i];
      const lp = `$.lines[${i}]`;
      if (!isPlainObject(l)) {
        addFinding(findings, DeliveryErrorCode.MalformedInput, lp, 'Reconciliation line must be object.');
        continue;
      }
      requireTenantMatch(l.tenantId, ctx.expectedTenantId, `${lp}.tenantId`, findings);
      if (!isValidStrictId(l.manifestId) || !isValidStrictId(l.productId) || !isValidStrictId(l.baseUnitId)) {
        addFinding(findings, DeliveryErrorCode.InvalidIdentifier, lp, 'Invalid manifestId/productId/baseUnitId.');
        continue;
      }
      if (l.batchId !== null && !isValidStrictId(l.batchId)) {
        addFinding(findings, DeliveryErrorCode.InvalidIdentifier, `${lp}.batchId`, 'Invalid batchId.');
        continue;
      }
      const key = makeSkuBatchKey(l.manifestId, l.productId, l.baseUnitId, l.batchId as string | null);
      if (seen.has(key)) {
        addFinding(findings, DeliveryErrorCode.DuplicateLine, lp, 'Duplicate reconciliation key (manifestId, productId, baseUnitId, batchId).');
      } else {
        seen.add(key);
      }

      const dispatched = readNonNegScaledQty(l.dispatchedQty, `${lp}.dispatchedQty`, findings);
      const delivered = readNonNegScaledQty(l.deliveredQty, `${lp}.deliveredQty`, findings);
      const returned = readNonNegScaledQty(l.returnedQty, `${lp}.returnedQty`, findings);
      const unresolved = readNonNegScaledQty(l.unresolvedQty, `${lp}.unresolvedQty`, findings);
      if (typeof l.conservationDeltaQty !== 'bigint') {
        addFinding(findings, DeliveryErrorCode.QuantityConservationViolation, `${lp}.conservationDeltaQty`, 'conservationDeltaQty must be an exact BigInt.');
      } else if (dispatched !== null && delivered !== null && returned !== null && unresolved !== null) {
        const allocated = delivered + returned + unresolved;
        const delta = dispatched - allocated;
        if (l.conservationDeltaQty !== delta) {
          addFinding(findings, DeliveryErrorCode.QuantityConservationViolation, `${lp}.conservationDeltaQty`, 'conservationDeltaQty must equal dispatched - (delivered + returned + unresolved).');
        }
        if (allocated > dispatched) {
          addFinding(findings, DeliveryErrorCode.QuantityOverAllocation, lp, 'delivered + returned + unresolved exceeds dispatchedQty.');
        } else if (delta !== 0n) {
          addFinding(
            findings,
            DeliveryErrorCode.QuantityConservationViolation,
            lp,
            'Conservation violation: Q_dispatched must equal Q_delivered + Q_returned + Q_unresolved.',
          );
        }
        if (unresolved > 0n || delta !== 0n) {
          anyUnresolved = true;
        }
      }
    }
  }

  if (raw.cashSummary !== null) {
    if (!isPlainObject(raw.cashSummary)) {
      addFinding(findings, DeliveryErrorCode.MalformedInput, '$.cashSummary', 'cashSummary must be object or null.');
    } else {
      if (raw.cashSummary.currency !== SUPPORTED_COST_CURRENCY) {
        addFinding(findings, DeliveryErrorCode.InvalidCurrency, '$.cashSummary.currency', `Currency must be "${SUPPORTED_COST_CURRENCY}".`);
      }
      readPaisa(raw.cashSummary.totalExpectedPaisa, '$.cashSummary.totalExpectedPaisa', findings, false);
      const declared = readPaisa(raw.cashSummary.totalDeclaredCashPaisa, '$.cashSummary.totalDeclaredCashPaisa', findings, false);
      const verified = readPaisa(raw.cashSummary.totalVerifiedCashPaisa, '$.cashSummary.totalVerifiedCashPaisa', findings, false);
      const variance = readPaisa(raw.cashSummary.cashVariancePaisa, '$.cashSummary.cashVariancePaisa', findings, true);
      if (declared !== null && verified !== null && variance !== null) {
        if (variance !== verified - declared) {
          addFinding(findings, DeliveryErrorCode.CashVarianceUnresolved, '$.cashSummary.cashVariancePaisa', 'cashVariancePaisa must equal verified - declared.');
        }
        if (variance !== 0n) anyUnresolved = true;
      }
    }
  }

  if (anyUnresolved && raw.status === 'balanced') {
    addFinding(findings, DeliveryErrorCode.QuantityConservationViolation, '$.status', 'Reconciliation cannot claim status="balanced" with unresolved quantities or cash variance.');
  }
  if (anyUnresolved && raw.hasUnresolvedDiscrepancies !== true) {
    addFinding(findings, DeliveryErrorCode.InvalidStateFields, '$.hasUnresolvedDiscrepancies', 'hasUnresolvedDiscrepancies must be true when unresolved quantities or cash variance exist.');
  }

  return finish(raw as unknown as DeliveryReconciliation, findings);
}
