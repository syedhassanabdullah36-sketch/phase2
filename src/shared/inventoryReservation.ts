/**
 * Shared Inventory Reservation contracts and deterministic validation engine
 * for DISTROVA Phase 2 (P3.5.2).
 *
 * DB-agnostic and isomorphic (safe for browser and Node.js).
 * Reuses established P3.1–P3.4 primitives without duplicating quantity scaling,
 * identifier rules, idempotency tuple builders, expiry policies, or projection
 * completeness contracts:
 * - `QUANTITY_SCALE = 1000` via `ScaledQuantity` / `parseInventoryScaledQuantity`
 *   / `serializeScaledQuantity` (zero floating-point arithmetic, zero `Number()`).
 * - Strict identifier preservation via `validateBatchIdentifierStrict`.
 * - Idempotency compatibility via `buildInventoryIdempotencyKey` and
 *   `evaluateInventoryIdempotency`.
 * - Projection completeness reuse via `BatchProjectionCompleteness`.
 *
 * STRICT SCOPE BOUNDARIES (P3.5.2):
 * - Domain contracts and pure deterministic validators ONLY.
 * - NO reservation persistence, repository adapter, locking/coordinator,
 *   availability calculation engine, FEFO execution, StockLedgerService edits,
 *   HTTP routes, middleware, database schemas, or UI integration.
 * - Policy register encodes owner-approved DISTROVA Smart-Work V1 locked
 *   fail-closed defaults (P1–P9); runtime config only permits
 *   `partialReservationAllowed` (boolean, default `false`) and
 *   `minShelfLifeDays` (`15 | 30 | 60`, default `30`).
 *   `auto_expire` (`TTL_OFF`) and `override` (`OVERRIDE_OFF`) stay blocked.
 *
 * VALIDATION LAYER SEPARATION:
 * 1. Structural validation — input shape, types, unknown-field rejection.
 * 2. Domain validation     — internal consistency, exact quantities, uniqueness,
 *                            lifecycle transition legality, policy-gate checks.
 * 3. Authoritative check   — existence, real DB tenant/order/product/batch
 *                            ownership, stock availability, and freshness.
 *                            REQUIRES future trusted server/repository checks.
 * 4. Authorization         — actor permissions & AI mutation denial.
 *                            REQUIRES server-side `evaluateGovernanceGuard`.
 *
 * A `{ valid: true }` result from any validator in this module proves
 * structural and domain consistency ONLY — NEVER authoritative ownership,
 * stock availability, concurrency safety, or actor authorization.
 */

import {
  ExpiryBoundaryPolicy,
  validateBatchIdentifierStrict,
  type BatchId,
  type BatchProjectionCompleteness,
} from './batchInventory.ts';
import type { ProductId } from './catalogue.ts';
import type { UnitId } from './catalogueTaxonomy.ts';
import { DomainId } from './constants.ts';
import {
  buildInventoryIdempotencyKey,
  evaluateInventoryIdempotency,
  InventoryReferenceType,
  MAX_INVENTORY_SCALED_QUANTITY,
  parseInventoryScaledQuantity,
  validatePositiveMovementQuantity,
  type InventoryIdempotencyEntry,
  type InventoryTransactionId,
  type StockMovementId,
} from './inventory.ts';
import { serializeScaledQuantity, type ScaledQuantity } from './quantity.ts';
import type { ActorId, PermissionCode, TenantId } from './security.ts';

// ---------------------------------------------------------------------------
// Branded Identifiers
// ---------------------------------------------------------------------------

declare const reservationIdBrand: unique symbol;
declare const reservationAllocationIdBrand: unique symbol;
declare const reservationEventIdBrand: unique symbol;
declare const orderReferenceIdBrand: unique symbol;

export type ReservationId = string & { readonly [reservationIdBrand]: true };
export type ReservationAllocationId = string & { readonly [reservationAllocationIdBrand]: true };
export type ReservationEventId = string & { readonly [reservationEventIdBrand]: true };
export type OrderReferenceId = string & { readonly [orderReferenceIdBrand]: true };

export function asReservationId(value: string): ReservationId {
  return value as ReservationId;
}

export function asReservationAllocationId(value: string): ReservationAllocationId {
  return value as ReservationAllocationId;
}

export function asReservationEventId(value: string): ReservationEventId {
  return value as ReservationEventId;
}

export function asOrderReferenceId(value: string): OrderReferenceId {
  return value as OrderReferenceId;
}

// ---------------------------------------------------------------------------
// Provisional RBAC Permissions & Event Types (No Authorization Executed Here)
// ---------------------------------------------------------------------------

/**
 * Provisional RBAC permission codes pending P2.4 reconciliation.
 * Structural validators NEVER grant these permissions; callers enforce
 * `evaluateGovernanceGuard` on the server before invoking future services.
 * AI actors remain permanently denied on all mutating permissions.
 */
export const RESERVATION_PERMISSIONS = {
  READ: `${DomainId.CoreDistribution}:inventory:reservation_read` as PermissionCode,
  CREATE: `${DomainId.CoreDistribution}:inventory:reservation_create` as PermissionCode,
  RELEASE: `${DomainId.CoreDistribution}:inventory:reservation_release` as PermissionCode,
  CONSUME: `${DomainId.CoreDistribution}:inventory:reservation_consume` as PermissionCode,
  OVERRIDE: `${DomainId.CoreDistribution}:inventory:reservation_override` as PermissionCode,
} as const;

export const RESERVATION_EVENT_TYPES = {
  CREATED: 'core.distribution.inventory.reservation_created',
  RELEASED: 'core.distribution.inventory.reservation_released',
  CANCELLED: 'core.distribution.inventory.reservation_cancelled',
  PARTIALLY_CONSUMED: 'core.distribution.inventory.reservation_partially_consumed',
  CONSUMED: 'core.distribution.inventory.reservation_consumed',
  MODIFIED: 'core.distribution.inventory.reservation_modified',
  EXPIRED: 'core.distribution.inventory.reservation_expired',
} as const;

export type ReservationEventType =
  (typeof RESERVATION_EVENT_TYPES)[keyof typeof RESERVATION_EVENT_TYPES];

// ---------------------------------------------------------------------------
// Error Codes & Structured Validation Envelope
// ---------------------------------------------------------------------------

export enum ReservationErrorCode {
  ValidationError = 'RESERVATION_VALIDATION_ERROR',
  UnknownField = 'RESERVATION_UNKNOWN_FIELD',
  TenantMismatch = 'RESERVATION_TENANT_MISMATCH',
  ProductMismatch = 'RESERVATION_PRODUCT_MISMATCH',
  BaseUnitMismatch = 'RESERVATION_BASE_UNIT_MISMATCH',
  ReservationMismatch = 'RESERVATION_IDENTITY_MISMATCH',
  DuplicateAllocation = 'RESERVATION_DUPLICATE_ALLOCATION',
  ConflictingAllocation = 'RESERVATION_CONFLICTING_ALLOCATION',
  QuantityInvalid = 'RESERVATION_QUANTITY_INVALID',
  QuantityOverflow = 'RESERVATION_QUANTITY_OVERFLOW',
  QuantityMismatch = 'RESERVATION_QUANTITY_MISMATCH',
  InvalidStatus = 'RESERVATION_INVALID_STATUS',
  InvalidTransition = 'RESERVATION_INVALID_TRANSITION',
  TerminalState = 'RESERVATION_TERMINAL_STATE',
  IdempotencyInvalid = 'RESERVATION_IDEMPOTENCY_INVALID',
  PolicyUnresolved = 'RESERVATION_POLICY_UNRESOLVED',
  OperationBlocked = 'RESERVATION_OPERATION_BLOCKED',
  ProjectionIncomplete = 'RESERVATION_PROJECTION_INCOMPLETE',
  AuthoritativeVerificationRequired = 'RESERVATION_AUTHORITATIVE_VERIFICATION_REQUIRED',
}

export class ReservationError extends Error {
  readonly code: ReservationErrorCode;
  readonly details?: Readonly<Record<string, string | number | boolean | null>>;

  constructor(
    code: ReservationErrorCode,
    message: string,
    details?: Readonly<Record<string, string | number | boolean | null>>,
  ) {
    super(message);
    this.name = 'ReservationError';
    this.code = code;
    this.details = details;
  }
}

export interface ReservationValidationFailure {
  readonly valid: false;
  readonly code: ReservationErrorCode;
  readonly message: string;
  readonly details?: Readonly<Record<string, string | number | boolean | null>>;
}

export type ReservationValidationResult<TValue = true> =
  | { readonly valid: true; readonly value: TValue }
  | ReservationValidationFailure;

function fail(
  code: ReservationErrorCode,
  message: string,
  details?: Readonly<Record<string, string | number | boolean | null>>,
): ReservationValidationFailure {
  return { valid: false, code, message, ...(details ? { details } : {}) };
}

function isPlainObject(raw: unknown): raw is Record<string, unknown> {
  return (
    raw !== null &&
    typeof raw === 'object' &&
    !Array.isArray(raw) &&
    (Object.getPrototypeOf(raw) === Object.prototype || Object.getPrototypeOf(raw) === null)
  );
}

function assertAllowedKeys(
  obj: Record<string, unknown>,
  allowed: ReadonlySet<string>,
  context: string,
): ReservationValidationFailure | null {
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) {
      return fail(
        ReservationErrorCode.UnknownField,
        `Unexpected field "${key}" in ${context}.`,
        { field: key, context },
      );
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// Nine Approved Smart-Work V1 Business-Policy Gates (Locked Fail-Closed Rules)
// ---------------------------------------------------------------------------

/**
 * Exact nine P3.5.1 business policies locked under DISTROVA Smart-Work V1.
 * P2 (`partialReservationAllowed`) and P7 (`minShelfLifeDays`) expose strictly
 * validated backend configuration; P1/P3/P4/P5/P6/P8/P9 stay locked.
 */
export const RESERVATION_POLICY_IDS = [
  'order_status_trigger',
  'partial_reservation_permission',
  'insufficient_stock_behavior',
  'automatic_expiry_ttl',
  'cancellation_release_behavior',
  'order_modification_reallocation',
  'expiry_eligibility_policy',
  'manager_override_authorization',
  'consumption_trigger_event',
] as const;

export type ReservationPolicyId = (typeof RESERVATION_POLICY_IDS)[number];

export const ALLOWED_MIN_SHELF_LIFE_DAYS = Object.freeze([15, 30, 60] as const);
export type ReservationMinShelfLifeDays = (typeof ALLOWED_MIN_SHELF_LIFE_DAYS)[number];

export interface ReservationPolicyGateEntry {
  readonly policyId: ReservationPolicyId;
  readonly referenceCode: 'P1' | 'P2' | 'P3' | 'P4' | 'P5' | 'P6' | 'P7' | 'P8' | 'P9';
  readonly status: 'approved' | 'unresolved';
  readonly approvedValue: string | boolean | null;
  readonly ownerApprovalRequired: false;
  readonly featureEnabled: boolean;
}

/**
 * Immutable, server-controlled policy register encoding DISTROVA Smart-Work V1.
 * Disabled policies (`P4 = TTL_OFF`, `P8 = OVERRIDE_OFF`) keep
 * `featureEnabled: false` so gated operations/transitions fail closed.
 */
export const RESERVATION_POLICY_REGISTER: Readonly<
  Record<ReservationPolicyId, ReservationPolicyGateEntry>
> = Object.freeze({
  order_status_trigger: Object.freeze({
    policyId: 'order_status_trigger',
    referenceCode: 'P1',
    status: 'approved',
    approvedValue: 'CONFIRMED_ONLY',
    ownerApprovalRequired: false,
    featureEnabled: true,
  }),
  partial_reservation_permission: Object.freeze({
    policyId: 'partial_reservation_permission',
    referenceCode: 'P2',
    status: 'approved',
    approvedValue: false,
    ownerApprovalRequired: false,
    featureEnabled: true,
  }),
  insufficient_stock_behavior: Object.freeze({
    policyId: 'insufficient_stock_behavior',
    referenceCode: 'P3',
    status: 'approved',
    approvedValue: 'REJECT',
    ownerApprovalRequired: false,
    featureEnabled: true,
  }),
  automatic_expiry_ttl: Object.freeze({
    policyId: 'automatic_expiry_ttl',
    referenceCode: 'P4',
    status: 'approved',
    approvedValue: 'TTL_OFF',
    ownerApprovalRequired: false,
    featureEnabled: false,
  }),
  cancellation_release_behavior: Object.freeze({
    policyId: 'cancellation_release_behavior',
    referenceCode: 'P5',
    status: 'approved',
    approvedValue: 'IMMEDIATE_RELEASE',
    ownerApprovalRequired: false,
    featureEnabled: true,
  }),
  order_modification_reallocation: Object.freeze({
    policyId: 'order_modification_reallocation',
    referenceCode: 'P6',
    status: 'approved',
    approvedValue: 'FULL_RELEASE_RE_FEFO',
    ownerApprovalRequired: false,
    featureEnabled: true,
  }),
  expiry_eligibility_policy: Object.freeze({
    policyId: 'expiry_eligibility_policy',
    referenceCode: 'P7',
    status: 'approved',
    approvedValue: 'AFTER_BUSINESS_DATE:30_DAYS_MIN_SHELF_LIFE',
    ownerApprovalRequired: false,
    featureEnabled: true,
  }),
  manager_override_authorization: Object.freeze({
    policyId: 'manager_override_authorization',
    referenceCode: 'P8',
    status: 'approved',
    approvedValue: 'OVERRIDE_OFF',
    ownerApprovalRequired: false,
    featureEnabled: false,
  }),
  consumption_trigger_event: Object.freeze({
    policyId: 'consumption_trigger_event',
    referenceCode: 'P9',
    status: 'approved',
    approvedValue: 'DISPATCH',
    ownerApprovalRequired: false,
    featureEnabled: true,
  }),
});

/**
 * Backend-only Smart-Work V1 runtime reservation policy configuration.
 * Only `partialReservationAllowed` (P2, default `false`) and
 * `minShelfLifeDays` (P7, allowlist `15 | 30 | 60`, default `30`) are
 * configurable. P1/P3/P4/P5/P6/P8/P9 remain locked to approved V1 defaults.
 */
export interface ReservationPolicyConfig {
  readonly orderStatusTrigger: 'CONFIRMED_ONLY';
  readonly partialReservationAllowed: boolean;
  readonly insufficientStockBehavior: 'REJECT';
  readonly automaticExpiryTtl: 'TTL_OFF';
  readonly cancellationReleaseBehavior: 'IMMEDIATE_RELEASE';
  readonly orderModificationReallocation: 'FULL_RELEASE_RE_FEFO';
  readonly expiryBoundaryPolicy: ExpiryBoundaryPolicy.After;
  readonly minShelfLifeDays: ReservationMinShelfLifeDays;
  readonly managerOverrideAuthorization: 'OVERRIDE_OFF';
  readonly consumptionTriggerEvent: 'DISPATCH';
}

export const DEFAULT_SMART_WORK_V1_POLICY_CONFIG: ReservationPolicyConfig = Object.freeze({
  orderStatusTrigger: 'CONFIRMED_ONLY',
  partialReservationAllowed: false,
  insufficientStockBehavior: 'REJECT',
  automaticExpiryTtl: 'TTL_OFF',
  cancellationReleaseBehavior: 'IMMEDIATE_RELEASE',
  orderModificationReallocation: 'FULL_RELEASE_RE_FEFO',
  expiryBoundaryPolicy: ExpiryBoundaryPolicy.After,
  minShelfLifeDays: 30,
  managerOverrideAuthorization: 'OVERRIDE_OFF',
  consumptionTriggerEvent: 'DISPATCH',
});

const RESERVATION_POLICY_CONFIG_KEYS = new Set([
  'partialReservationAllowed',
  'minShelfLifeDays',
]);

/**
 * Validate backend-supplied reservation policy configuration overrides.
 * Strictly allows ONLY `partialReservationAllowed` (boolean, default `false`)
 * and `minShelfLifeDays` (`15 | 30 | 60`, default `30`). Rejects floats,
 * unknown keys, and any attempt to override locked P1/P3/P4/P5/P6/P8/P9 rules.
 */
export function validateReservationPolicyConfig(
  raw: unknown,
): ReservationValidationResult<ReservationPolicyConfig> {
  if (!isPlainObject(raw)) {
    return fail(
      ReservationErrorCode.ValidationError,
      'Reservation policy configuration must be a plain object.',
    );
  }
  const unknownKey = assertAllowedKeys(
    raw,
    RESERVATION_POLICY_CONFIG_KEYS,
    'reservationPolicyConfig',
  );
  if (unknownKey) return unknownKey;

  let partialReservationAllowed = DEFAULT_SMART_WORK_V1_POLICY_CONFIG.partialReservationAllowed;
  if (raw.partialReservationAllowed !== undefined) {
    if (typeof raw.partialReservationAllowed !== 'boolean') {
      return fail(
        ReservationErrorCode.ValidationError,
        'partialReservationAllowed must be a strict boolean.',
        { field: 'partialReservationAllowed' },
      );
    }
    partialReservationAllowed = raw.partialReservationAllowed;
  }

  let minShelfLifeDays: ReservationMinShelfLifeDays =
    DEFAULT_SMART_WORK_V1_POLICY_CONFIG.minShelfLifeDays;
  if (raw.minShelfLifeDays !== undefined) {
    if (
      typeof raw.minShelfLifeDays !== 'number' ||
      !Number.isInteger(raw.minShelfLifeDays) ||
      !(ALLOWED_MIN_SHELF_LIFE_DAYS as readonly number[]).includes(raw.minShelfLifeDays)
    ) {
      return fail(
        ReservationErrorCode.ValidationError,
        'minShelfLifeDays must be one of the exact integers: 15, 30, or 60.',
        { field: 'minShelfLifeDays' },
      );
    }
    minShelfLifeDays = raw.minShelfLifeDays as ReservationMinShelfLifeDays;
  }

  return {
    valid: true,
    value: Object.freeze({
      ...DEFAULT_SMART_WORK_V1_POLICY_CONFIG,
      partialReservationAllowed,
      minShelfLifeDays,
    }),
  };
}

// ---------------------------------------------------------------------------
// Lifecycle Statuses & Operation Intents (Strictly Separated)
// ---------------------------------------------------------------------------

/**
 * Reservation lifecycle statuses justified by P3.5.1 §11.
 * Transitions into policy-dependent states remain gated by `RESERVATION_POLICY_REGISTER`.
 */
export enum ReservationStatus {
  Active = 'active',
  PartiallyConsumed = 'partially_consumed',
  Consumed = 'consumed',
  Released = 'released',
  Cancelled = 'cancelled',
  Expired = 'expired',
}

export enum ReservationAllocationStatus {
  Active = 'active',
  Closed = 'closed',
}

/** Operation intent is strictly separate from lifecycle status. */
export type ReservationOperationIntent =
  | 'create'
  | 'retrieve'
  | 'release'
  | 'consume'
  | 'modify'
  | 'auto_expire'
  | 'override';

export const TERMINAL_RESERVATION_STATUSES: ReadonlySet<ReservationStatus> = new Set([
  ReservationStatus.Consumed,
  ReservationStatus.Released,
  ReservationStatus.Cancelled,
  ReservationStatus.Expired,
]);

const VALID_RESERVATION_STATUSES = new Set<string>(Object.values(ReservationStatus));
const VALID_ALLOCATION_STATUSES = new Set<string>(Object.values(ReservationAllocationStatus));
const VALID_REFERENCE_TYPES = new Set<string>(Object.values(InventoryReferenceType));

/**
 * Centralized, unbypassable policy dependency mapping per operation.
 * Callers cannot omit or override entries in this map.
 */
export const OPERATION_REQUIRED_POLICIES: Readonly<
  Record<ReservationOperationIntent, readonly ReservationPolicyId[]>
> = Object.freeze({
  create: Object.freeze([
    'order_status_trigger',
    'partial_reservation_permission',
    'insufficient_stock_behavior',
    'expiry_eligibility_policy',
  ] as const),
  retrieve: Object.freeze([] as const),
  release: Object.freeze(['cancellation_release_behavior'] as const),
  consume: Object.freeze(['consumption_trigger_event', 'expiry_eligibility_policy'] as const),
  modify: Object.freeze([
    'order_modification_reallocation',
    'partial_reservation_permission',
    'insufficient_stock_behavior',
    'expiry_eligibility_policy',
  ] as const),
  auto_expire: Object.freeze(['automatic_expiry_ttl'] as const),
  override: Object.freeze(['manager_override_authorization'] as const),
});

export interface ReservationTransitionRule {
  readonly from: ReservationStatus;
  readonly to: ReservationStatus;
  readonly requiredPolicies: readonly ReservationPolicyId[];
}

/**
 * Explicit allowed transitions — every non-listed pair and terminal egress is rejected.
 *
 * NOTE: `PartiallyConsumed` represents dispatching part of an ALREADY-reserved
 * hold (governed by P9 `consumption_trigger_event`), NOT P2 partial reservation
 * creation when eligible stock < requested qty (`partialReservationAllowed`).
 */
export const ALLOWED_RESERVATION_TRANSITIONS: readonly ReservationTransitionRule[] = Object.freeze([
  Object.freeze({
    from: ReservationStatus.Active,
    to: ReservationStatus.PartiallyConsumed,
    requiredPolicies: Object.freeze(['consumption_trigger_event'] as const),
  }),
  Object.freeze({
    from: ReservationStatus.Active,
    to: ReservationStatus.Consumed,
    requiredPolicies: Object.freeze(['consumption_trigger_event'] as const),
  }),
  Object.freeze({
    from: ReservationStatus.Active,
    to: ReservationStatus.Released,
    requiredPolicies: Object.freeze(['cancellation_release_behavior'] as const),
  }),
  Object.freeze({
    from: ReservationStatus.Active,
    to: ReservationStatus.Cancelled,
    requiredPolicies: Object.freeze(['cancellation_release_behavior'] as const),
  }),
  Object.freeze({
    from: ReservationStatus.Active,
    to: ReservationStatus.Expired,
    requiredPolicies: Object.freeze(['automatic_expiry_ttl'] as const),
  }),
  Object.freeze({
    from: ReservationStatus.PartiallyConsumed,
    to: ReservationStatus.PartiallyConsumed,
    requiredPolicies: Object.freeze(['consumption_trigger_event'] as const),
  }),
  Object.freeze({
    from: ReservationStatus.PartiallyConsumed,
    to: ReservationStatus.Consumed,
    requiredPolicies: Object.freeze(['consumption_trigger_event'] as const),
  }),
  Object.freeze({
    from: ReservationStatus.PartiallyConsumed,
    to: ReservationStatus.Released,
    requiredPolicies: Object.freeze(['cancellation_release_behavior'] as const),
  }),
  Object.freeze({
    from: ReservationStatus.PartiallyConsumed,
    to: ReservationStatus.Cancelled,
    requiredPolicies: Object.freeze(['cancellation_release_behavior'] as const),
  }),
  Object.freeze({
    from: ReservationStatus.PartiallyConsumed,
    to: ReservationStatus.Expired,
    requiredPolicies: Object.freeze(['automatic_expiry_ttl'] as const),
  }),
]);

// ---------------------------------------------------------------------------
// Separated Immutable Identity & Mutable Lifecycle Contracts
// ---------------------------------------------------------------------------

/**
 * Strictly immutable reservation identity.
 * Structural validation checks format only; actual database ownership and
 * existence require future authoritative repository/service verification.
 */
export interface ReservationIdentity {
  readonly id: ReservationId;
  readonly tenantId: TenantId;
  readonly productId: ProductId;
  readonly baseUnitId: UnitId;
  readonly referenceType: InventoryReferenceType;
  readonly referenceId: OrderReferenceId;
  readonly referenceLineId: string | null;
}

/** Immutable identifying anchor for a single batch allocation within a reservation. */
export interface ReservationAllocationIdentity {
  readonly id: ReservationAllocationId;
  readonly reservationId: ReservationId;
  readonly tenantId: TenantId;
  readonly productId: ProductId;
  readonly batchId: BatchId;
  readonly baseUnitId: UnitId;
}

/**
 * Batch-level allocation record.
 * Intentionally excludes physical stock balances, available quantities, and
 * ledger sequence numbers so client requests cannot fabricate stock facts.
 */
export interface ReservationAllocationRecord {
  readonly identity: ReservationAllocationIdentity;
  /** Strictly positive scaled integer string (`QUANTITY_SCALE = 1000`). */
  readonly allocatedQty: string;
  /** Non-negative scaled integer string (`QUANTITY_SCALE = 1000`). */
  readonly consumedQty: string;
  /** Non-negative scaled integer string (`QUANTITY_SCALE = 1000`). */
  readonly releasedQty: string;
  readonly status: ReservationAllocationStatus;
  readonly version: number;
}

/** Mutable lifecycle state kept strictly separate from immutable identity. */
export interface ReservationLifecycleState {
  readonly status: ReservationStatus;
  /** Strictly positive scaled integer string (`QUANTITY_SCALE = 1000`). */
  readonly requestedQty: string;
  /** Non-negative scaled integer string (`QUANTITY_SCALE = 1000`). */
  readonly reservedQty: string;
  /** Non-negative scaled integer string (`QUANTITY_SCALE = 1000`). */
  readonly consumedQty: string;
  /** Non-negative scaled integer string (`QUANTITY_SCALE = 1000`). */
  readonly releasedQty: string;
  /** Passive nullable ISO-8601 UTC timestamp metadata (no auto-expiry until P4 approved). */
  readonly expiresAt: string | null;
  readonly version: number;
  readonly updatedAt: string;
  readonly updatedBy: ActorId;
  readonly lastReason: string | null;
}

export interface ReservationRecord {
  readonly identity: ReservationIdentity;
  readonly lifecycle: ReservationLifecycleState;
  readonly allocations: readonly ReservationAllocationRecord[];
  readonly createdAt: string;
  readonly createdBy: ActorId;
}

/** Append-only transition audit event contract for future P3.5.3+. */
export interface ReservationEventRecord {
  readonly id: ReservationEventId;
  readonly tenantId: TenantId;
  readonly reservationId: ReservationId;
  readonly eventType: ReservationEventType;
  readonly fromStatus: ReservationStatus | null;
  readonly toStatus: ReservationStatus;
  readonly actorId: ActorId;
  readonly correlationId: string;
  readonly idempotencyKey: string;
  readonly reason: string | null;
  readonly occurredAt: string;
}

// ---------------------------------------------------------------------------
// Idempotency Metadata Contract (Reuses P3.3.2 Tuple Semantics)
// ---------------------------------------------------------------------------

export interface ReservationIdempotencyMeta {
  readonly tenantId: TenantId;
  readonly operation: ReservationOperationIntent;
  readonly idempotencyKey: string;
  readonly requestHash: string;
}

export function buildReservationIdempotencyKey(
  tenantId: TenantId,
  operation: ReservationOperationIntent,
  idempotencyKey: string,
): string {
  return buildInventoryIdempotencyKey(tenantId, `reservation:${operation}`, idempotencyKey);
}

export function evaluateReservationIdempotency(
  existing: ReservationIdempotencyMeta | undefined,
  incoming: ReservationIdempotencyMeta,
): 'new' | 'replay' | 'conflict' {
  const toEntry = (meta: ReservationIdempotencyMeta): InventoryIdempotencyEntry => ({
    tenantId: meta.tenantId,
    operation: `reservation:${meta.operation}`,
    idempotencyKey: meta.idempotencyKey,
    requestHash: meta.requestHash,
  });
  return evaluateInventoryIdempotency(existing ? toEntry(existing) : undefined, toEntry(incoming));
}

// ---------------------------------------------------------------------------
// Discriminated Future-Facing Operation Contracts (Intent vs. Derived Facts)
// ---------------------------------------------------------------------------

export interface ClientBatchAllocationIntent {
  readonly batchId: BatchId;
  /** Strictly positive scaled integer string (`QUANTITY_SCALE = 1000`). */
  readonly quantity: string;
}

export interface CreateReservationIntent {
  readonly kind: 'create';
  readonly productId: ProductId;
  readonly baseUnitId: UnitId;
  readonly referenceType: InventoryReferenceType;
  readonly referenceId: OrderReferenceId;
  readonly referenceLineId?: string | null;
  /** Strictly positive scaled integer string (`QUANTITY_SCALE = 1000`). */
  readonly requestedQty: string;
  /** Optional explicit expiry boundary policy input (does NOT approve P7). */
  readonly expiryBoundaryPolicy?: ExpiryBoundaryPolicy;
  readonly expiryTrackingRequired?: boolean;
  /** Optional ISO-8601 UTC passive metadata (does NOT enable TTL auto-expiry P4). */
  readonly expiresAt?: string | null;
  readonly batchAllocations?: readonly ClientBatchAllocationIntent[];
  readonly reason?: string | null;
}

export interface RetrieveReservationIntent {
  readonly kind: 'retrieve';
  readonly reservationId: ReservationId;
}

export interface ReleaseReservationIntent {
  readonly kind: 'release';
  readonly reservationId: ReservationId;
  readonly expectedVersion: number;
  readonly reason: string;
}

export interface ConsumeReservationIntent {
  readonly kind: 'consume';
  readonly reservationId: ReservationId;
  readonly expectedVersion: number;
  /** Strictly positive scaled integer string (`QUANTITY_SCALE = 1000`). */
  readonly consumeQty: string;
  /** Link to the authoritative P3.3 physical issue transaction (server-assigned on commit). */
  readonly ledgerTransactionId?: InventoryTransactionId | null;
  readonly ledgerMovementId?: StockMovementId | null;
  readonly reason?: string | null;
}

export type ReservationOperationInput =
  | CreateReservationIntent
  | RetrieveReservationIntent
  | ReleaseReservationIntent
  | ConsumeReservationIntent;

/**
 * Explicit compatibility boundary with P3.3 physical ledger and P3.4 projections:
 * physical `availableQty` stays distinct from `activeReservedQty` so reservations
 * can NEVER be subtracted twice or written as physical ledger movements.
 */
export interface ReservableQuantitySummary {
  readonly tenantId: TenantId;
  readonly productId: ProductId;
  readonly batchId: BatchId | null;
  readonly baseUnitId: UnitId;
  /** Authoritative physical available balance (scaled integer string). */
  readonly physicalAvailableQty: string;
  /** Sum of remaining active reserved allocations (scaled integer string). */
  readonly activeReservedQty: string;
  /** Derived `physicalAvailableQty - activeReservedQty` (scaled integer string). */
  readonly reservableQty: string;
  /** Reused verbatim from P3.4-I4 `src/shared/batchInventory.ts`. */
  readonly projectionCompleteness: BatchProjectionCompleteness;
}

export interface ReservationOperationOutcomeBase {
  readonly operation: ReservationOperationIntent;
  readonly validationScope: 'structural_and_domain_only' | 'authoritative_verified';
}

export type ReservationOperationResult<TData = ReservationRecord> =
  | (ReservationOperationOutcomeBase & {
      readonly ok: true;
      readonly data: TData;
    })
  | (ReservationOperationOutcomeBase & {
      readonly ok: false;
      readonly error: ReservationValidationFailure;
    });

// ---------------------------------------------------------------------------
// Deterministic Pure Validators
// ---------------------------------------------------------------------------

const ISO_DATETIME_PATTERN =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;
const SHA256_HEX_PATTERN = /^[a-f0-9]{64}$/;
const SAFE_IDEMPOTENCY_PATTERN = /^[a-zA-Z0-9._-]{1,128}$/;
const MAX_REASON_LENGTH = 500;
const CONTROL_CHAR_PATTERN = /[\u0000-\u001F\u007F]/;

const RESERVATION_IDENTITY_KEYS = new Set([
  'id',
  'tenantId',
  'productId',
  'baseUnitId',
  'referenceType',
  'referenceId',
  'referenceLineId',
]);

const ALLOCATION_IDENTITY_KEYS = new Set([
  'id',
  'reservationId',
  'tenantId',
  'productId',
  'batchId',
  'baseUnitId',
]);

const ALLOCATION_RECORD_KEYS = new Set([
  'identity',
  'allocatedQty',
  'consumedQty',
  'releasedQty',
  'status',
  'version',
]);

const CLIENT_ALLOCATION_INTENT_KEYS = new Set(['batchId', 'quantity']);

const CREATE_INTENT_KEYS = new Set([
  'kind',
  'productId',
  'baseUnitId',
  'referenceType',
  'referenceId',
  'referenceLineId',
  'requestedQty',
  'expiryBoundaryPolicy',
  'expiryTrackingRequired',
  'expiresAt',
  'batchAllocations',
  'reason',
]);

const RETRIEVE_INTENT_KEYS = new Set(['kind', 'reservationId']);
const RELEASE_INTENT_KEYS = new Set(['kind', 'reservationId', 'expectedVersion', 'reason']);
const CONSUME_INTENT_KEYS = new Set([
  'kind',
  'reservationId',
  'expectedVersion',
  'consumeQty',
  'ledgerTransactionId',
  'ledgerMovementId',
  'reason',
]);

const IDEMPOTENCY_META_KEYS = new Set(['tenantId', 'operation', 'idempotencyKey', 'requestHash']);

const VALID_OPERATIONS = new Set<string>(Object.keys(OPERATION_REQUIRED_POLICIES));

function validateStrictId(raw: unknown, fieldName: string): ReservationValidationResult<string> {
  const res = validateBatchIdentifierStrict(raw, fieldName);
  if (!res.valid) {
    return fail(ReservationErrorCode.ValidationError, res.message, res.details);
  }
  return { valid: true, value: res.value };
}

function validateOptionalReason(
  raw: unknown,
  fieldName: string,
  required: boolean,
): ReservationValidationResult<string | null> {
  if (raw === undefined || raw === null) {
    if (required) {
      return fail(
        ReservationErrorCode.ValidationError,
        `${fieldName} is required and must be a non-empty string.`,
        { field: fieldName },
      );
    }
    return { valid: true, value: null };
  }
  if (typeof raw !== 'string') {
    return fail(ReservationErrorCode.ValidationError, `${fieldName} must be a string.`, {
      field: fieldName,
    });
  }
  if (raw.length === 0 || raw !== raw.trim() || CONTROL_CHAR_PATTERN.test(raw)) {
    return fail(
      ReservationErrorCode.ValidationError,
      `${fieldName} cannot be empty, padded with whitespace, or contain control characters.`,
      { field: fieldName },
    );
  }
  if (raw.length > MAX_REASON_LENGTH) {
    return fail(
      ReservationErrorCode.ValidationError,
      `${fieldName} exceeds maximum length of ${MAX_REASON_LENGTH} characters.`,
      { field: fieldName },
    );
  }
  return { valid: true, value: raw };
}

function validateOptionalIsoDateTime(
  raw: unknown,
  fieldName: string,
): ReservationValidationResult<string | null> {
  if (raw === undefined || raw === null) {
    return { valid: true, value: null };
  }
  if (typeof raw !== 'string' || !ISO_DATETIME_PATTERN.test(raw)) {
    return fail(
      ReservationErrorCode.ValidationError,
      `${fieldName} must be a strict ISO-8601 timestamp string or null.`,
      { field: fieldName },
    );
  }
  const ms = Date.parse(raw);
  if (Number.isNaN(ms)) {
    return fail(
      ReservationErrorCode.ValidationError,
      `${fieldName} is not a valid calendar timestamp.`,
      { field: fieldName },
    );
  }
  return { valid: true, value: raw };
}

/**
 * Exact BigInt scaled quantity validator reusing `src/shared/inventory.ts`
 * (`QUANTITY_SCALE = 1000`, BIGINT bounds, zero floating-point conversion).
 */
export function validateReservationQuantity(
  raw: unknown,
  options: { readonly allowZero?: boolean; readonly fieldName?: string } = {},
): ReservationValidationResult<ScaledQuantity> {
  const fieldName = options.fieldName ?? 'quantity';
  const parsed = options.allowZero
    ? parseInventoryScaledQuantity(raw, { allowNegative: false, fieldName })
    : validatePositiveMovementQuantity(raw, fieldName);

  if (!parsed.valid) {
    const code =
      parsed.code === 'QUANTITY_OVERFLOW'
        ? ReservationErrorCode.QuantityOverflow
        : ReservationErrorCode.QuantityInvalid;
    return fail(code, parsed.message, { field: fieldName });
  }
  if (parsed.value > MAX_INVENTORY_SCALED_QUANTITY || parsed.value < 0n) {
    return fail(
      parsed.value < 0n
        ? ReservationErrorCode.QuantityInvalid
        : ReservationErrorCode.QuantityOverflow,
      `${fieldName} is out of valid non-negative 64-bit scaled range.`,
      { field: fieldName },
    );
  }
  return { valid: true, value: parsed.value };
}

/** Canonical wire serialization delegating verbatim to `serializeScaledQuantity`. */
export function serializeReservationQuantity(quantity: ScaledQuantity): string {
  return serializeScaledQuantity(quantity);
}

/**
 * Validate immutable reservation identity (structural & domain format ONLY).
 * Does NOT prove database existence, ownership, or tenant authorization.
 */
export function validateReservationIdentity(
  raw: unknown,
): ReservationValidationResult<ReservationIdentity> {
  if (!isPlainObject(raw)) {
    return fail(ReservationErrorCode.ValidationError, 'Reservation identity must be a plain object.');
  }
  const unknownKey = assertAllowedKeys(raw, RESERVATION_IDENTITY_KEYS, 'reservationIdentity');
  if (unknownKey) return unknownKey;

  const id = validateStrictId(raw.id, 'id');
  if (!id.valid) return id;
  const tenantId = validateStrictId(raw.tenantId, 'tenantId');
  if (!tenantId.valid) return tenantId;
  const productId = validateStrictId(raw.productId, 'productId');
  if (!productId.valid) return productId;
  const baseUnitId = validateStrictId(raw.baseUnitId, 'baseUnitId');
  if (!baseUnitId.valid) return baseUnitId;

  if (typeof raw.referenceType !== 'string' || !VALID_REFERENCE_TYPES.has(raw.referenceType)) {
    return fail(
      ReservationErrorCode.ValidationError,
      `Invalid referenceType "${String(raw.referenceType)}".`,
      { field: 'referenceType' },
    );
  }
  const referenceId = validateStrictId(raw.referenceId, 'referenceId');
  if (!referenceId.valid) return referenceId;

  let referenceLineId: string | null = null;
  if (raw.referenceLineId !== undefined && raw.referenceLineId !== null) {
    const lineRes = validateStrictId(raw.referenceLineId, 'referenceLineId');
    if (!lineRes.valid) return lineRes;
    referenceLineId = lineRes.value;
  }

  return {
    valid: true,
    value: Object.freeze({
      id: asReservationId(id.value),
      tenantId: tenantId.value,
      productId: productId.value as ProductId,
      baseUnitId: baseUnitId.value as UnitId,
      referenceType: raw.referenceType as InventoryReferenceType,
      referenceId: asOrderReferenceId(referenceId.value),
      referenceLineId,
    }),
  };
}

/**
 * Validate a set of batch-level allocations for structural shape, identity
 * consistency with parent reservation, exact BigInt quantity invariants, and
 * absence of duplicate or conflicting allocation/batch keys.
 */
export function validateReservationAllocations(
  parent: ReservationIdentity,
  rawAllocations: unknown,
): ReservationValidationResult<readonly ReservationAllocationRecord[]> {
  if (!Array.isArray(rawAllocations)) {
    return fail(ReservationErrorCode.ValidationError, 'allocations must be an array.');
  }

  const seenAllocIds = new Set<string>();
  const seenBatchIds = new Set<string>();
  const validated: ReservationAllocationRecord[] = [];

  for (let i = 0; i < rawAllocations.length; i += 1) {
    const item = rawAllocations[i];
    if (!isPlainObject(item)) {
      return fail(
        ReservationErrorCode.ValidationError,
        `allocations[${i}] must be a plain object.`,
        { index: i },
      );
    }
    const unknownTop = assertAllowedKeys(item, ALLOCATION_RECORD_KEYS, `allocations[${i}]`);
    if (unknownTop) return unknownTop;

    if (!isPlainObject(item.identity)) {
      return fail(
        ReservationErrorCode.ValidationError,
        `allocations[${i}].identity must be a plain object.`,
        { index: i },
      );
    }
    const unknownId = assertAllowedKeys(
      item.identity,
      ALLOCATION_IDENTITY_KEYS,
      `allocations[${i}].identity`,
    );
    if (unknownId) return unknownId;

    const allocId = validateStrictId(item.identity.id, `allocations[${i}].identity.id`);
    if (!allocId.valid) return allocId;
    const resId = validateStrictId(
      item.identity.reservationId,
      `allocations[${i}].identity.reservationId`,
    );
    if (!resId.valid) return resId;
    const tenantId = validateStrictId(item.identity.tenantId, `allocations[${i}].identity.tenantId`);
    if (!tenantId.valid) return tenantId;
    const productId = validateStrictId(
      item.identity.productId,
      `allocations[${i}].identity.productId`,
    );
    if (!productId.valid) return productId;
    const batchId = validateStrictId(item.identity.batchId, `allocations[${i}].identity.batchId`);
    if (!batchId.valid) return batchId;
    const baseUnitId = validateStrictId(
      item.identity.baseUnitId,
      `allocations[${i}].identity.baseUnitId`,
    );
    if (!baseUnitId.valid) return baseUnitId;

    // Domain ownership consistency (structural only — NOT DB proof).
    if (resId.value !== parent.id) {
      return fail(
        ReservationErrorCode.ReservationMismatch,
        `allocations[${i}] reservationId does not match parent reservation identity.`,
        { index: i },
      );
    }
    if (tenantId.value !== parent.tenantId) {
      return fail(
        ReservationErrorCode.TenantMismatch,
        `allocations[${i}] tenantId does not match parent reservation tenantId.`,
        { index: i },
      );
    }
    if (productId.value !== parent.productId) {
      return fail(
        ReservationErrorCode.ProductMismatch,
        `allocations[${i}] productId does not match parent reservation productId.`,
        { index: i },
      );
    }
    if (baseUnitId.value !== parent.baseUnitId) {
      return fail(
        ReservationErrorCode.BaseUnitMismatch,
        `allocations[${i}] baseUnitId does not match parent reservation baseUnitId.`,
        { index: i },
      );
    }

    if (seenAllocIds.has(allocId.value)) {
      return fail(
        ReservationErrorCode.DuplicateAllocation,
        `Duplicate allocation id "${allocId.value}" in reservation.`,
        { index: i },
      );
    }
    if (seenBatchIds.has(batchId.value)) {
      return fail(
        ReservationErrorCode.ConflictingAllocation,
        `Duplicate/conflicting allocation for batch "${batchId.value}" in reservation.`,
        { index: i },
      );
    }
    seenAllocIds.add(allocId.value);
    seenBatchIds.add(batchId.value);

    const allocatedQty = validateReservationQuantity(item.allocatedQty, {
      allowZero: false,
      fieldName: `allocations[${i}].allocatedQty`,
    });
    if (!allocatedQty.valid) return allocatedQty;
    const consumedQty = validateReservationQuantity(item.consumedQty, {
      allowZero: true,
      fieldName: `allocations[${i}].consumedQty`,
    });
    if (!consumedQty.valid) return consumedQty;
    const releasedQty = validateReservationQuantity(item.releasedQty, {
      allowZero: true,
      fieldName: `allocations[${i}].releasedQty`,
    });
    if (!releasedQty.valid) return releasedQty;

    if (consumedQty.value + releasedQty.value > allocatedQty.value) {
      return fail(
        ReservationErrorCode.QuantityMismatch,
        `allocations[${i}] consumedQty + releasedQty exceeds allocatedQty.`,
        { index: i },
      );
    }

    if (typeof item.status !== 'string' || !VALID_ALLOCATION_STATUSES.has(item.status)) {
      return fail(
        ReservationErrorCode.InvalidStatus,
        `allocations[${i}] has invalid status "${String(item.status)}".`,
        { index: i },
      );
    }
    if (typeof item.version !== 'number' || !Number.isSafeInteger(item.version) || item.version < 1) {
      return fail(
        ReservationErrorCode.ValidationError,
        `allocations[${i}].version must be a positive safe integer.`,
        { index: i },
      );
    }

    const remaining = allocatedQty.value - consumedQty.value - releasedQty.value;
    if (item.status === ReservationAllocationStatus.Closed && remaining !== 0n) {
      return fail(
        ReservationErrorCode.QuantityMismatch,
        `allocations[${i}] cannot be closed while remaining quantity is non-zero.`,
        { index: i },
      );
    }
    if (item.status === ReservationAllocationStatus.Active && remaining === 0n) {
      return fail(
        ReservationErrorCode.QuantityMismatch,
        `allocations[${i}] cannot remain active with zero remaining quantity.`,
        { index: i },
      );
    }

    validated.push(
      Object.freeze({
        identity: Object.freeze({
          id: asReservationAllocationId(allocId.value),
          reservationId: asReservationId(resId.value),
          tenantId: tenantId.value,
          productId: productId.value as ProductId,
          batchId: batchId.value as BatchId,
          baseUnitId: baseUnitId.value as UnitId,
        }),
        allocatedQty: serializeReservationQuantity(allocatedQty.value),
        consumedQty: serializeReservationQuantity(consumedQty.value),
        releasedQty: serializeReservationQuantity(releasedQty.value),
        status: item.status as ReservationAllocationStatus,
        version: item.version,
      }),
    );
  }

  return { valid: true, value: Object.freeze(validated) };
}

/**
 * Evaluate policy readiness for a reservation operation using ONLY the central
 * `RESERVATION_POLICY_REGISTER` and `OPERATION_REQUIRED_POLICIES`.
 * Callers cannot supply arbitrary overrides to bypass unresolved gates.
 */
export function evaluateReservationPolicyGate(
  operation: ReservationOperationIntent,
): ReservationValidationResult<{
  readonly operation: ReservationOperationIntent;
  readonly requiredPolicies: readonly ReservationPolicyId[];
  readonly blocked: false;
}> {
  if (!VALID_OPERATIONS.has(operation)) {
    return fail(
      ReservationErrorCode.OperationBlocked,
      `Unknown reservation operation "${String(operation)}".`,
    );
  }
  const required = OPERATION_REQUIRED_POLICIES[operation];
  const unresolved = required.filter(
    (policyId) => RESERVATION_POLICY_REGISTER[policyId].status !== 'approved',
  );
  if (unresolved.length > 0) {
    return fail(
      ReservationErrorCode.PolicyUnresolved,
      `Operation "${operation}" is blocked pending owner approval of required business policies: ${unresolved.join(', ')}.`,
      {
        operation,
        unresolvedCount: unresolved.length,
        unresolvedPolicies: unresolved.join(','),
      },
    );
  }
  const disabled = required.filter(
    (policyId) => !RESERVATION_POLICY_REGISTER[policyId].featureEnabled,
  );
  if (disabled.length > 0) {
    return fail(
      ReservationErrorCode.OperationBlocked,
      `Operation "${operation}" is disabled under locked Smart-Work V1 policy: ${disabled.join(', ')}.`,
      {
        operation,
        disabledCount: disabled.length,
        disabledPolicies: disabled.join(','),
      },
    );
  }
  return {
    valid: true,
    value: Object.freeze({
      operation,
      requiredPolicies: required,
      blocked: false as const,
    }),
  };
}

/**
 * Validate a lifecycle transition for structural legality and fail-closed
 * policy readiness. Does NOT authorize any actor to execute the transition.
 */
export function validateReservationTransition(
  fromStatus: unknown,
  toStatus: unknown,
  options: { readonly enforcePolicyGates?: boolean } = {},
): ReservationValidationResult<{
  readonly from: ReservationStatus;
  readonly to: ReservationStatus;
  readonly requiredPolicies: readonly ReservationPolicyId[];
}> {
  const enforcePolicyGates = options.enforcePolicyGates ?? true;

  if (typeof fromStatus !== 'string' || !VALID_RESERVATION_STATUSES.has(fromStatus)) {
    return fail(
      ReservationErrorCode.InvalidStatus,
      `Invalid current reservation status "${String(fromStatus)}".`,
    );
  }
  if (typeof toStatus !== 'string' || !VALID_RESERVATION_STATUSES.has(toStatus)) {
    return fail(
      ReservationErrorCode.InvalidStatus,
      `Invalid target reservation status "${String(toStatus)}".`,
    );
  }

  const from = fromStatus as ReservationStatus;
  const to = toStatus as ReservationStatus;

  if (TERMINAL_RESERVATION_STATUSES.has(from)) {
    return fail(
      ReservationErrorCode.TerminalState,
      `Reservation status "${from}" is terminal and cannot transition to "${to}".`,
      { fromStatus: from, toStatus: to },
    );
  }

  const rule = ALLOWED_RESERVATION_TRANSITIONS.find((r) => r.from === from && r.to === to);
  if (!rule) {
    return fail(
      ReservationErrorCode.InvalidTransition,
      `Transition from "${from}" to "${to}" is not defined in the reservation lifecycle.`,
      { fromStatus: from, toStatus: to },
    );
  }

  if (enforcePolicyGates) {
    const unresolved = rule.requiredPolicies.filter(
      (policyId) => RESERVATION_POLICY_REGISTER[policyId].status !== 'approved',
    );
    if (unresolved.length > 0) {
      return fail(
        ReservationErrorCode.PolicyUnresolved,
        `Transition "${from}" -> "${to}" is blocked pending owner approval of: ${unresolved.join(', ')}.`,
        {
          fromStatus: from,
          toStatus: to,
          unresolvedPolicies: unresolved.join(','),
        },
      );
    }
    const disabled = rule.requiredPolicies.filter(
      (policyId) => !RESERVATION_POLICY_REGISTER[policyId].featureEnabled,
    );
    if (disabled.length > 0) {
      return fail(
        ReservationErrorCode.OperationBlocked,
        `Transition "${from}" -> "${to}" is disabled under locked Smart-Work V1 policy: ${disabled.join(', ')}.`,
        {
          fromStatus: from,
          toStatus: to,
          disabledPolicies: disabled.join(','),
        },
      );
    }
  }

  return {
    valid: true,
    value: Object.freeze({
      from,
      to,
      requiredPolicies: rule.requiredPolicies,
    }),
  };
}

/** Validate idempotency metadata shape (tuple key + SHA-256 hex digest). */
export function validateReservationIdempotencyMeta(
  raw: unknown,
): ReservationValidationResult<ReservationIdempotencyMeta> {
  if (!isPlainObject(raw)) {
    return fail(
      ReservationErrorCode.IdempotencyInvalid,
      'Idempotency metadata must be a plain object.',
    );
  }
  const unknownKey = assertAllowedKeys(raw, IDEMPOTENCY_META_KEYS, 'idempotencyMeta');
  if (unknownKey) return unknownKey;

  const tenantId = validateStrictId(raw.tenantId, 'tenantId');
  if (!tenantId.valid) {
    return fail(ReservationErrorCode.IdempotencyInvalid, tenantId.message, tenantId.details);
  }
  if (typeof raw.operation !== 'string' || !VALID_OPERATIONS.has(raw.operation)) {
    return fail(
      ReservationErrorCode.IdempotencyInvalid,
      `Invalid idempotency operation "${String(raw.operation)}".`,
    );
  }
  if (typeof raw.idempotencyKey !== 'string' || !SAFE_IDEMPOTENCY_PATTERN.test(raw.idempotencyKey)) {
    return fail(
      ReservationErrorCode.IdempotencyInvalid,
      'idempotencyKey must be 1–128 ASCII characters matching [a-zA-Z0-9._-].',
    );
  }
  if (typeof raw.requestHash !== 'string' || !SHA256_HEX_PATTERN.test(raw.requestHash)) {
    return fail(
      ReservationErrorCode.IdempotencyInvalid,
      'requestHash must be a lowercase 64-character hex SHA-256 digest.',
    );
  }

  return {
    valid: true,
    value: Object.freeze({
      tenantId: tenantId.value,
      operation: raw.operation as ReservationOperationIntent,
      idempotencyKey: raw.idempotencyKey,
      requestHash: raw.requestHash,
    }),
  };
}

/**
 * Pure structural/domain validator for discriminated future-facing operation
 * intents (`create`, `retrieve`, `release`, `consume`).
 * Rejects unknown or client-forged authoritative fields (`tenantId`,
 * `availableQty`, `sequence`, `approvedPolicies`, etc.).
 */
export function validateReservationOperationInput(
  raw: unknown,
): ReservationValidationResult<ReservationOperationInput> {
  if (!isPlainObject(raw)) {
    return fail(ReservationErrorCode.ValidationError, 'Operation input must be a plain object.');
  }
  if (typeof raw.kind !== 'string') {
    return fail(
      ReservationErrorCode.OperationBlocked,
      'Operation input must declare a string discriminator "kind".',
    );
  }

  switch (raw.kind) {
    case 'create': {
      const unknownKey = assertAllowedKeys(raw, CREATE_INTENT_KEYS, 'createReservation');
      if (unknownKey) return unknownKey;

      const productId = validateStrictId(raw.productId, 'productId');
      if (!productId.valid) return productId;
      const baseUnitId = validateStrictId(raw.baseUnitId, 'baseUnitId');
      if (!baseUnitId.valid) return baseUnitId;
      if (typeof raw.referenceType !== 'string' || !VALID_REFERENCE_TYPES.has(raw.referenceType)) {
        return fail(
          ReservationErrorCode.ValidationError,
          `Invalid referenceType "${String(raw.referenceType)}".`,
        );
      }
      const referenceId = validateStrictId(raw.referenceId, 'referenceId');
      if (!referenceId.valid) return referenceId;

      let referenceLineId: string | null | undefined;
      if (raw.referenceLineId !== undefined) {
        if (raw.referenceLineId === null) {
          referenceLineId = null;
        } else {
          const lineRes = validateStrictId(raw.referenceLineId, 'referenceLineId');
          if (!lineRes.valid) return lineRes;
          referenceLineId = lineRes.value;
        }
      }

      const requestedQty = validateReservationQuantity(raw.requestedQty, {
        allowZero: false,
        fieldName: 'requestedQty',
      });
      if (!requestedQty.valid) return requestedQty;

      if (
        raw.expiryBoundaryPolicy !== undefined &&
        raw.expiryBoundaryPolicy !== 'on_or_after' &&
        raw.expiryBoundaryPolicy !== 'after'
      ) {
        return fail(
          ReservationErrorCode.ValidationError,
          `Invalid expiryBoundaryPolicy "${String(raw.expiryBoundaryPolicy)}".`,
        );
      }
      if (
        raw.expiryTrackingRequired !== undefined &&
        typeof raw.expiryTrackingRequired !== 'boolean'
      ) {
        return fail(
          ReservationErrorCode.ValidationError,
          'expiryTrackingRequired must be a boolean.',
        );
      }
      const expiresAtRes = validateOptionalIsoDateTime(raw.expiresAt, 'expiresAt');
      if (!expiresAtRes.valid) return expiresAtRes;
      const reasonRes = validateOptionalReason(raw.reason, 'reason', false);
      if (!reasonRes.valid) return reasonRes;

      let batchAllocations: readonly ClientBatchAllocationIntent[] | undefined;
      if (raw.batchAllocations !== undefined) {
        if (!Array.isArray(raw.batchAllocations) || raw.batchAllocations.length === 0) {
          return fail(
            ReservationErrorCode.ValidationError,
            'batchAllocations, when provided, must be a non-empty array.',
          );
        }
        const seenBatches = new Set<string>();
        const normalizedAllocs: ClientBatchAllocationIntent[] = [];
        let allocSum = 0n;
        for (let i = 0; i < raw.batchAllocations.length; i += 1) {
          const entry = raw.batchAllocations[i];
          if (!isPlainObject(entry)) {
            return fail(
              ReservationErrorCode.ValidationError,
              `batchAllocations[${i}] must be a plain object.`,
            );
          }
          const unknownAlloc = assertAllowedKeys(
            entry,
            CLIENT_ALLOCATION_INTENT_KEYS,
            `batchAllocations[${i}]`,
          );
          if (unknownAlloc) return unknownAlloc;
          const bId = validateStrictId(entry.batchId, `batchAllocations[${i}].batchId`);
          if (!bId.valid) return bId;
          if (seenBatches.has(bId.value)) {
            return fail(
              ReservationErrorCode.ConflictingAllocation,
              `Duplicate batchId "${bId.value}" in batchAllocations.`,
              { index: i },
            );
          }
          seenBatches.add(bId.value);
          const qRes = validateReservationQuantity(entry.quantity, {
            allowZero: false,
            fieldName: `batchAllocations[${i}].quantity`,
          });
          if (!qRes.valid) return qRes;
          allocSum += qRes.value;
          normalizedAllocs.push(
            Object.freeze({
              batchId: bId.value as BatchId,
              quantity: serializeReservationQuantity(qRes.value),
            }),
          );
        }
        if (allocSum !== requestedQty.value) {
          return fail(
            ReservationErrorCode.QuantityMismatch,
            'Sum of batchAllocations quantities must equal requestedQty.',
          );
        }
        batchAllocations = Object.freeze(normalizedAllocs);
      }

      return {
        valid: true,
        value: Object.freeze({
          kind: 'create',
          productId: productId.value as ProductId,
          baseUnitId: baseUnitId.value as UnitId,
          referenceType: raw.referenceType as InventoryReferenceType,
          referenceId: asOrderReferenceId(referenceId.value),
          ...(referenceLineId !== undefined ? { referenceLineId } : {}),
          requestedQty: serializeReservationQuantity(requestedQty.value),
          ...(raw.expiryBoundaryPolicy !== undefined
            ? { expiryBoundaryPolicy: raw.expiryBoundaryPolicy as ExpiryBoundaryPolicy }
            : {}),
          ...(raw.expiryTrackingRequired !== undefined
            ? { expiryTrackingRequired: raw.expiryTrackingRequired }
            : {}),
          ...(raw.expiresAt !== undefined ? { expiresAt: expiresAtRes.value } : {}),
          ...(batchAllocations !== undefined ? { batchAllocations } : {}),
          ...(raw.reason !== undefined ? { reason: reasonRes.value } : {}),
        }),
      };
    }

    case 'retrieve': {
      const unknownKey = assertAllowedKeys(raw, RETRIEVE_INTENT_KEYS, 'retrieveReservation');
      if (unknownKey) return unknownKey;
      const reservationId = validateStrictId(raw.reservationId, 'reservationId');
      if (!reservationId.valid) return reservationId;
      return {
        valid: true,
        value: Object.freeze({
          kind: 'retrieve',
          reservationId: asReservationId(reservationId.value),
        }),
      };
    }

    case 'release': {
      const unknownKey = assertAllowedKeys(raw, RELEASE_INTENT_KEYS, 'releaseReservation');
      if (unknownKey) return unknownKey;
      const reservationId = validateStrictId(raw.reservationId, 'reservationId');
      if (!reservationId.valid) return reservationId;
      if (
        typeof raw.expectedVersion !== 'number' ||
        !Number.isSafeInteger(raw.expectedVersion) ||
        raw.expectedVersion < 1
      ) {
        return fail(
          ReservationErrorCode.ValidationError,
          'expectedVersion must be a positive safe integer.',
        );
      }
      const reason = validateOptionalReason(raw.reason, 'reason', true);
      if (!reason.valid) return reason;
      return {
        valid: true,
        value: Object.freeze({
          kind: 'release',
          reservationId: asReservationId(reservationId.value),
          expectedVersion: raw.expectedVersion,
          reason: reason.value!,
        }),
      };
    }

    case 'consume': {
      const unknownKey = assertAllowedKeys(raw, CONSUME_INTENT_KEYS, 'consumeReservation');
      if (unknownKey) return unknownKey;
      const reservationId = validateStrictId(raw.reservationId, 'reservationId');
      if (!reservationId.valid) return reservationId;
      if (
        typeof raw.expectedVersion !== 'number' ||
        !Number.isSafeInteger(raw.expectedVersion) ||
        raw.expectedVersion < 1
      ) {
        return fail(
          ReservationErrorCode.ValidationError,
          'expectedVersion must be a positive safe integer.',
        );
      }
      const consumeQty = validateReservationQuantity(raw.consumeQty, {
        allowZero: false,
        fieldName: 'consumeQty',
      });
      if (!consumeQty.valid) return consumeQty;

      let ledgerTransactionId: InventoryTransactionId | null | undefined;
      if (raw.ledgerTransactionId !== undefined) {
        if (raw.ledgerTransactionId === null) {
          ledgerTransactionId = null;
        } else {
          const txRes = validateStrictId(raw.ledgerTransactionId, 'ledgerTransactionId');
          if (!txRes.valid) return txRes;
          ledgerTransactionId = txRes.value as InventoryTransactionId;
        }
      }
      let ledgerMovementId: StockMovementId | null | undefined;
      if (raw.ledgerMovementId !== undefined) {
        if (raw.ledgerMovementId === null) {
          ledgerMovementId = null;
        } else {
          const mvRes = validateStrictId(raw.ledgerMovementId, 'ledgerMovementId');
          if (!mvRes.valid) return mvRes;
          ledgerMovementId = mvRes.value as StockMovementId;
        }
      }
      const reasonRes = validateOptionalReason(raw.reason, 'reason', false);
      if (!reasonRes.valid) return reasonRes;

      return {
        valid: true,
        value: Object.freeze({
          kind: 'consume',
          reservationId: asReservationId(reservationId.value),
          expectedVersion: raw.expectedVersion,
          consumeQty: serializeReservationQuantity(consumeQty.value),
          ...(ledgerTransactionId !== undefined ? { ledgerTransactionId } : {}),
          ...(ledgerMovementId !== undefined ? { ledgerMovementId } : {}),
          ...(raw.reason !== undefined ? { reason: reasonRes.value } : {}),
        }),
      };
    }

    default:
      return fail(
        ReservationErrorCode.OperationBlocked,
        `Unsupported reservation operation kind "${raw.kind}".`,
        { kind: raw.kind },
      );
  }
}

/**
 * Enforce P3.4-I4 projection completeness as a fail-closed precondition for
 * future reservation allocation decisions. Incomplete or unverified datasets
 * are NEVER treated as confirmed stock availability.
 */
export function validateProjectionCompletenessForReservation(
  raw: unknown,
): ReservationValidationResult<BatchProjectionCompleteness> {
  if (!isPlainObject(raw)) {
    return fail(
      ReservationErrorCode.ProjectionIncomplete,
      'Projection completeness metadata is required before reservation allocation.',
    );
  }
  const completeness = raw as unknown as BatchProjectionCompleteness;
  if (
    completeness.status !== 'complete' ||
    completeness.isComplete !== true ||
    completeness.missingProjectionCount !== 0 ||
    !Array.isArray(completeness.unprojectedCommittedBatches) ||
    completeness.unprojectedCommittedBatches.length !== 0 ||
    !Array.isArray(completeness.orphanedLedgerBatchIds) ||
    completeness.orphanedLedgerBatchIds.length !== 0
  ) {
    return fail(
      ReservationErrorCode.ProjectionIncomplete,
      'Batch projection dataset is incomplete or unverified; cannot confirm reservable stock.',
      {
        status: typeof completeness.status === 'string' ? completeness.status : 'unknown',
        isComplete: completeness.isComplete === true,
        missingProjectionCount:
          typeof completeness.missingProjectionCount === 'number'
            ? completeness.missingProjectionCount
            : -1,
      },
    );
  }
  return { valid: true, value: completeness };
}
