/**
 * Deterministic Reservation Lifecycle & State Transition Engine (P3.5.5).
 *
 * STRICT SCOPE BOUNDARIES:
 * - Orchestrates reservation-domain lifecycle transitions strictly through the
 *   `ReservationRepository` port. NEVER bypasses the repository boundary.
 * - NEVER mutates inventory stock, NEVER posts P3.3 stock ledger movements, and
 *   NEVER alters P3.4 batch projections. Every result explicitly sets
 *   `isInventoryLedgerPosting: false` and `stockMutated: false`.
 * - NEVER invents lifecycle states (`Planned`/`Draft` do NOT exist in P3.5.2;
 *   initial commitments start directly in `ReservationStatus.Active`).
 * - NEVER bypasses P3.5.2 `validateReservationTransition` or
 *   `evaluateReservationPolicyGate` (locked Smart-Work V1 `P4 = TTL_OFF` stays
 *   enforced fail-closed).
 * - NEVER reads `Date.now()`, host local clocks, or generates random IDs; all
 *   timestamps, actor IDs, correlation IDs, event IDs, and idempotency keys are
 *   explicit caller-supplied validated inputs.
 * - Exact `BigInt` scaled integer arithmetic (`QUANTITY_SCALE = 1000`) only.
 * - Does NOT claim database durability, distributed locking, or multi-process
 *   concurrency safety.
 */

import { createHash } from 'node:crypto';

import { validateBatchIdentifierStrict, type BatchId } from '../../../../src/shared/batchInventory.ts';
import { MAX_INVENTORY_SCALED_QUANTITY } from '../../../../src/shared/inventory.ts';
import {
  asReservationEventId,
  evaluateReservationIdempotency,
  evaluateReservationPolicyGate,
  RESERVATION_EVENT_TYPES,
  ReservationAllocationStatus,
  ReservationErrorCode,
  ReservationStatus,
  serializeReservationQuantity,
  TERMINAL_RESERVATION_STATUSES,
  validateReservationIdempotencyMeta,
  validateReservationQuantity,
  validateReservationTransition,
  type ReservationAllocationRecord,
  type ReservationEventId,
  type ReservationEventRecord,
  type ReservationId,
  type ReservationIdempotencyMeta,
  type ReservationOperationIntent,
  type ReservationRecord,
} from '../../../../src/shared/inventoryReservation.ts';
import { asScaledQuantity } from '../../../../src/shared/quantity.ts';
import type { ActorId, TenantId } from '../../../../src/shared/security.ts';
import type {
  ReservationCommitmentRecord,
  ReservationRepository,
} from './reservationRepository.ts';

const ISO_DATETIME_PATTERN =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;
const CONTROL_CHAR_PATTERN = /[\u0000-\u001F\u007F]/;
const MAX_REASON_LENGTH = 500;

export interface TransitionAuditInput {
  readonly tenantId: TenantId;
  readonly reservationId: ReservationId;
  readonly expectedVersion: number;
  readonly actorId: ActorId;
  readonly correlationId: string;
  readonly eventId: ReservationEventId;
  readonly idempotencyKey: string;
  readonly requestHash: string;
  readonly occurredAt: string;
  readonly reason: string | null;
}

export interface ReleaseReservationInput extends TransitionAuditInput {
  readonly reason: string;
  readonly targetStatus?: ReservationStatus.Released | ReservationStatus.Cancelled;
}

export interface ConsumeBatchAllocationInput {
  readonly batchId: BatchId;
  /** Strictly positive scaled integer string (`QUANTITY_SCALE = 1000`). */
  readonly quantity: string;
}

export interface ConsumeReservationInput extends TransitionAuditInput {
  /** Strictly positive scaled integer string (`QUANTITY_SCALE = 1000`). */
  readonly consumeQty: string;
  /**
   * Required when multiple active allocations exist so the engine never guesses
   * which batch allocation to decrement. Optional only for single-active-batch
   * reservations where attribution is unambiguous.
   */
  readonly batchAllocations?: readonly ConsumeBatchAllocationInput[];
}

export interface ExpireReservationInput extends TransitionAuditInput {
  /** Explicit caller-supplied business timestamp (ISO-8601 UTC/offset). */
  readonly businessTimeIso: string;
}

export interface ActivateReservationInput {
  readonly tenantId: TenantId;
  readonly reservationId: ReservationId;
}

export interface ReservationExpiryEvaluation {
  readonly eligible: boolean;
  readonly terminal: boolean;
  readonly reason:
    | 'TERMINAL_STATE'
    | 'NO_EXPIRY_TIMESTAMP'
    | 'NOT_YET_EXPIRED'
    | 'PAST_EXPIRY_TIMESTAMP'
    | 'INVALID_TIMESTAMP';
  readonly expiresAt: string | null;
  readonly businessTimeIso: string;
  readonly policyAllowsAutoExpiry: false;
}

export type ReservationLifecycleFailureStatus =
  | 'validation_error'
  | 'not_found'
  | 'terminal_state'
  | 'invalid_transition'
  | 'policy_blocked'
  | 'not_eligible'
  | 'unsupported_transition'
  | 'conflict'
  | 'repository_error';

export type ReservationLifecycleResult =
  | {
      readonly ok: true;
      readonly status: 'transitioned' | 'replayed';
      readonly replayed: boolean;
      readonly record: ReservationCommitmentRecord;
      readonly event: ReservationEventRecord;
      /** Always false: lifecycle engine never posts P3.3 inventory ledger movements. */
      readonly isInventoryLedgerPosting: false;
      /** Always false: lifecycle engine never mutates physical stock balances. */
      readonly stockMutated: false;
    }
  | {
      readonly ok: false;
      readonly status: ReservationLifecycleFailureStatus;
      readonly code: string;
      readonly message: string;
      readonly details?: Readonly<Record<string, string | number | boolean | null>>;
      readonly expiryEvaluation?: ReservationExpiryEvaluation;
      readonly isInventoryLedgerPosting: false;
      readonly stockMutated: false;
    };

function failLifecycle(
  status: ReservationLifecycleFailureStatus,
  code: string,
  message: string,
  extra: {
    readonly details?: Readonly<Record<string, string | number | boolean | null>>;
    readonly expiryEvaluation?: ReservationExpiryEvaluation;
  } = {},
): Extract<ReservationLifecycleResult, { ok: false }> {
  return Object.freeze({
    ok: false,
    status,
    code,
    message,
    ...(extra.details ? { details: Object.freeze({ ...extra.details }) } : {}),
    ...(extra.expiryEvaluation ? { expiryEvaluation: extra.expiryEvaluation } : {}),
    isInventoryLedgerPosting: false,
    stockMutated: false,
  });
}

function parseStrictIsoDateTimeMs(raw: unknown): number | null {
  if (typeof raw !== 'string' || !ISO_DATETIME_PATTERN.test(raw)) {
    return null;
  }
  const ms = Date.parse(raw);
  return Number.isNaN(ms) ? null : ms;
}

function validateReasonText(
  raw: unknown,
  fieldName: string,
  required: boolean,
): { ok: true; value: string | null } | { ok: false; message: string } {
  if (raw === null || raw === undefined) {
    if (required) return { ok: false, message: `${fieldName} is required.` };
    return { ok: true, value: null };
  }
  if (typeof raw !== 'string') {
    return { ok: false, message: `${fieldName} must be a string or null.` };
  }
  if (raw.length === 0 || raw !== raw.trim() || CONTROL_CHAR_PATTERN.test(raw)) {
    return {
      ok: false,
      message: `${fieldName} cannot be empty, padded with whitespace, or contain control characters.`,
    };
  }
  if (raw.length > MAX_REASON_LENGTH) {
    return { ok: false, message: `${fieldName} exceeds max length of ${MAX_REASON_LENGTH}.` };
  }
  return { ok: true, value: raw };
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function computeCanonicalRequestDigest(payload: Record<string, unknown>): string {
  return createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}

function validateCommonAuditInput(
  input: TransitionAuditInput,
  operation: ReservationOperationIntent,
  requireReason: boolean,
):
  | {
      ok: true;
      value: {
        tenantId: TenantId;
        reservationId: ReservationId;
        expectedVersion: number;
        actorId: ActorId;
        correlationId: string;
        eventId: ReservationEventId;
        occurredAt: string;
        reason: string | null;
        idempotency: ReservationIdempotencyMeta;
      };
    }
  | { ok: false; result: Extract<ReservationLifecycleResult, { ok: false }> } {
  if (!input || typeof input !== 'object') {
    return {
      ok: false,
      result: failLifecycle('validation_error', ReservationErrorCode.ValidationError, 'Transition input must be an object.'),
    };
  }

  const tenantRes = validateBatchIdentifierStrict(input.tenantId, 'tenantId');
  if (!tenantRes.valid) {
    return { ok: false, result: failLifecycle('validation_error', ReservationErrorCode.ValidationError, tenantRes.message) };
  }
  const resIdRes = validateBatchIdentifierStrict(input.reservationId, 'reservationId');
  if (!resIdRes.valid) {
    return { ok: false, result: failLifecycle('validation_error', ReservationErrorCode.ValidationError, resIdRes.message) };
  }
  const actorRes = validateBatchIdentifierStrict(input.actorId, 'actorId');
  if (!actorRes.valid) {
    return { ok: false, result: failLifecycle('validation_error', ReservationErrorCode.ValidationError, actorRes.message) };
  }
  const corrRes = validateBatchIdentifierStrict(input.correlationId, 'correlationId');
  if (!corrRes.valid) {
    return { ok: false, result: failLifecycle('validation_error', ReservationErrorCode.ValidationError, corrRes.message) };
  }
  const evtRes = validateBatchIdentifierStrict(input.eventId, 'eventId');
  if (!evtRes.valid) {
    return { ok: false, result: failLifecycle('validation_error', ReservationErrorCode.ValidationError, evtRes.message) };
  }

  if (
    typeof input.expectedVersion !== 'number' ||
    !Number.isSafeInteger(input.expectedVersion) ||
    input.expectedVersion < 1
  ) {
    return {
      ok: false,
      result: failLifecycle(
        'validation_error',
        ReservationErrorCode.ValidationError,
        'expectedVersion must be a positive safe integer.',
      ),
    };
  }

  if (parseStrictIsoDateTimeMs(input.occurredAt) === null) {
    return {
      ok: false,
      result: failLifecycle(
        'validation_error',
        ReservationErrorCode.ValidationError,
        'occurredAt must be a strict ISO-8601 timestamp string.',
      ),
    };
  }

  const reasonRes = validateReasonText(input.reason, 'reason', requireReason);
  if (!reasonRes.ok) {
    return {
      ok: false,
      result: failLifecycle('validation_error', ReservationErrorCode.ValidationError, reasonRes.message),
    };
  }

  const idemRes = validateReservationIdempotencyMeta({
    tenantId: tenantRes.value,
    operation,
    idempotencyKey: input.idempotencyKey,
    requestHash: input.requestHash,
  });
  if (!idemRes.valid) {
    return {
      ok: false,
      result: failLifecycle('validation_error', idemRes.code, idemRes.message, {
        details: idemRes.details,
      }),
    };
  }

  return {
    ok: true,
    value: {
      tenantId: tenantRes.value as TenantId,
      reservationId: resIdRes.value as ReservationId,
      expectedVersion: input.expectedVersion,
      actorId: actorRes.value as ActorId,
      correlationId: corrRes.value,
      eventId: asReservationEventId(evtRes.value),
      occurredAt: input.occurredAt,
      reason: reasonRes.value,
      idempotency: idemRes.value,
    },
  };
}

/**
 * Pure deterministic expiry eligibility evaluator using explicit caller-supplied
 * business time. Zero `Date.now()` calls and zero invented grace periods.
 *
 * Boundary semantics:
 * - `businessTime < expiresAt`  -> `NOT_YET_EXPIRED` (`eligible: false`)
 * - `businessTime >= expiresAt` -> `PAST_EXPIRY_TIMESTAMP` (`eligible: true`)
 *
 * Note: Under locked Smart-Work V1 policy `P4 = TTL_OFF`,
 * `policyAllowsAutoExpiry` is strictly `false`.
 */
export function evaluateReservationExpiry(params: {
  readonly reservation: ReservationRecord;
  readonly businessTimeIso: string;
}): ReservationExpiryEvaluation {
  const { reservation, businessTimeIso } = params;
  const businessMs = parseStrictIsoDateTimeMs(businessTimeIso);
  if (businessMs === null) {
    return Object.freeze({
      eligible: false,
      terminal: TERMINAL_RESERVATION_STATUSES.has(reservation.lifecycle.status),
      reason: 'INVALID_TIMESTAMP',
      expiresAt: reservation.lifecycle.expiresAt,
      businessTimeIso: String(businessTimeIso),
      policyAllowsAutoExpiry: false,
    });
  }

  if (TERMINAL_RESERVATION_STATUSES.has(reservation.lifecycle.status)) {
    return Object.freeze({
      eligible: false,
      terminal: true,
      reason: 'TERMINAL_STATE',
      expiresAt: reservation.lifecycle.expiresAt,
      businessTimeIso,
      policyAllowsAutoExpiry: false,
    });
  }

  if (reservation.lifecycle.expiresAt === null) {
    return Object.freeze({
      eligible: false,
      terminal: false,
      reason: 'NO_EXPIRY_TIMESTAMP',
      expiresAt: null,
      businessTimeIso,
      policyAllowsAutoExpiry: false,
    });
  }

  const expiresMs = parseStrictIsoDateTimeMs(reservation.lifecycle.expiresAt);
  if (expiresMs === null) {
    return Object.freeze({
      eligible: false,
      terminal: false,
      reason: 'INVALID_TIMESTAMP',
      expiresAt: reservation.lifecycle.expiresAt,
      businessTimeIso,
      policyAllowsAutoExpiry: false,
    });
  }

  if (businessMs < expiresMs) {
    return Object.freeze({
      eligible: false,
      terminal: false,
      reason: 'NOT_YET_EXPIRED',
      expiresAt: reservation.lifecycle.expiresAt,
      businessTimeIso,
      policyAllowsAutoExpiry: false,
    });
  }

  return Object.freeze({
    eligible: true,
    terminal: false,
    reason: 'PAST_EXPIRY_TIMESTAMP',
    expiresAt: reservation.lifecycle.expiresAt,
    businessTimeIso,
    policyAllowsAutoExpiry: false,
  });
}

export class ReservationLifecycleService {
  private readonly repository: ReservationRepository;

  constructor(repository: ReservationRepository) {
    this.repository = repository;
  }

  /**
   * Explicitly reports the verified P3.5.2 contract gap: `ReservationStatus`
   * defines NO `Planned` or `Draft` pre-`Active` state. Commitments created via
   * P3.5.4 `createCommitment` start directly in `ReservationStatus.Active`.
   * Never invents a state or bypasses validation.
   */
  async activateReservation(_input: ActivateReservationInput): Promise<ReservationLifecycleResult> {
    return failLifecycle(
      'unsupported_transition',
      'ACTIVATION_PRE_STATE_MISSING',
      'P3.5.2 ReservationStatus defines no pre-active (Planned/Draft) state; commitment records already begin in Active status.',
    );
  }

  /**
   * Terminate an `Active` or `PartiallyConsumed` reservation as `Released`
   * (default) or `Cancelled`, strictly within the reservation domain.
   * Zero stock mutation or ledger posting occurs.
   */
  async releaseReservation(input: ReleaseReservationInput): Promise<ReservationLifecycleResult> {
    const commonRes = validateCommonAuditInput(input, 'release', true);
    if (!commonRes.ok) return commonRes.result;
    const common = commonRes.value;

    const targetStatus = input.targetStatus ?? ReservationStatus.Released;
    if (
      targetStatus !== ReservationStatus.Released &&
      targetStatus !== ReservationStatus.Cancelled
    ) {
      return failLifecycle(
        'validation_error',
        ReservationErrorCode.InvalidStatus,
        `releaseReservation targetStatus must be "released" or "cancelled" (received "${String(targetStatus)}").`,
      );
    }

    const requestDigest = computeCanonicalRequestDigest({
      operation: 'release',
      tenantId: common.tenantId,
      reservationId: common.reservationId,
      expectedVersion: common.expectedVersion,
      targetStatus,
      actorId: common.actorId,
      correlationId: common.correlationId,
      eventId: common.eventId,
      occurredAt: common.occurredAt,
      reason: common.reason,
    });

    try {
      const replayCheck = await this.checkTransitionIdempotency(common.idempotency, requestDigest);
      if (replayCheck) return replayCheck;

      const currentRes = await this.repository.getCommitmentById(
        common.tenantId,
        common.reservationId,
      );
      if (!currentRes.ok) {
        return currentRes.status === 'not_found'
          ? failLifecycle('not_found', currentRes.code, currentRes.message)
          : failLifecycle('validation_error', currentRes.code, currentRes.message, {
              details: currentRes.details,
            });
      }

      const current = currentRes.data.reservation;
      if (current.lifecycle.version !== common.expectedVersion) {
        return failLifecycle(
          'conflict',
          'VERSION_CONFLICT',
          `Reservation "${common.reservationId}" version mismatch: expected ${common.expectedVersion}, found ${current.lifecycle.version}.`,
          {
            details: {
              expectedVersion: common.expectedVersion,
              actualVersion: current.lifecycle.version,
            },
          },
        );
      }

      const transitionCheck = validateReservationTransition(
        current.lifecycle.status,
        targetStatus,
        { enforcePolicyGates: true },
      );
      if (!transitionCheck.valid) {
        return mapTransitionFailure(transitionCheck.code, transitionCheck.message, transitionCheck.details);
      }

      const policyGate = evaluateReservationPolicyGate('release');
      if (!policyGate.valid) {
        return failLifecycle('policy_blocked', policyGate.code, policyGate.message, {
          details: policyGate.details,
        });
      }

      // Move all remaining unconsumed/unreleased qty on every active allocation to releasedQty.
      let totalReleasedAdded = 0n;
      const nextAllocations: ReservationAllocationRecord[] = current.allocations.map((alloc) => {
        if (alloc.status === ReservationAllocationStatus.Closed) {
          return alloc;
        }
        const allocated = BigInt(alloc.allocatedQty);
        const consumed = BigInt(alloc.consumedQty);
        const released = BigInt(alloc.releasedQty);
        const remaining = allocated - consumed - released;
        totalReleasedAdded += remaining;
        return Object.freeze({
          identity: alloc.identity,
          allocatedQty: alloc.allocatedQty,
          consumedQty: alloc.consumedQty,
          releasedQty: serializeReservationQuantity(asScaledQuantity(released + remaining)),
          status: ReservationAllocationStatus.Closed,
          version: alloc.version + 1,
        });
      });

      const prevReserved = BigInt(current.lifecycle.reservedQty);
      const prevReleased = BigInt(current.lifecycle.releasedQty);
      if (totalReleasedAdded !== prevReserved) {
        return failLifecycle(
          'conflict',
          ReservationErrorCode.QuantityMismatch,
          `Allocation remaining sum (${totalReleasedAdded.toString()}) does not match lifecycle.reservedQty (${prevReserved.toString()}).`,
        );
      }

      const nextReservation: ReservationRecord = {
        identity: current.identity,
        lifecycle: {
          ...current.lifecycle,
          status: targetStatus,
          reservedQty: '0',
          releasedQty: serializeReservationQuantity(asScaledQuantity(prevReleased + totalReleasedAdded)),
          version: current.lifecycle.version + 1,
          updatedAt: common.occurredAt,
          updatedBy: common.actorId,
          lastReason: common.reason,
        },
        allocations: nextAllocations,
        createdAt: current.createdAt,
        createdBy: current.createdBy,
      };

      const event: ReservationEventRecord = {
        id: common.eventId,
        tenantId: common.tenantId,
        reservationId: common.reservationId,
        eventType:
          targetStatus === ReservationStatus.Cancelled
            ? RESERVATION_EVENT_TYPES.CANCELLED
            : RESERVATION_EVENT_TYPES.RELEASED,
        fromStatus: current.lifecycle.status,
        toStatus: targetStatus,
        actorId: common.actorId,
        correlationId: common.correlationId,
        idempotencyKey: common.idempotency.idempotencyKey,
        reason: common.reason,
        occurredAt: common.occurredAt,
      };

      return await this.commitTransition({
        tenantId: common.tenantId,
        reservationId: common.reservationId,
        expectedVersion: common.expectedVersion,
        nextReservation,
        event,
        idempotency: common.idempotency,
        canonicalRequestDigest: requestDigest,
      });
    } catch (err) {
      return failLifecycle(
        'repository_error',
        'REPOSITORY_FAILURE',
        err instanceof Error ? err.message : 'Unexpected repository failure during release.',
      );
    }
  }

  /**
   * Record a reservation-domain partial or full consumption transition ONLY.
   * NEVER posts P3.3 inventory movements or mutates physical stock.
   */
  async consumeReservation(input: ConsumeReservationInput): Promise<ReservationLifecycleResult> {
    const commonRes = validateCommonAuditInput(input, 'consume', false);
    if (!commonRes.ok) return commonRes.result;
    const common = commonRes.value;

    const consumeQtyRes = validateReservationQuantity(input.consumeQty, {
      allowZero: false,
      fieldName: 'consumeQty',
    });
    if (!consumeQtyRes.valid) {
      return failLifecycle('validation_error', consumeQtyRes.code, consumeQtyRes.message, {
        details: consumeQtyRes.details,
      });
    }
    const consumeQtyBigInt = consumeQtyRes.value;

    const normalizedBreakdown: Array<{ batchId: BatchId; quantity: string }> = [];
    if (input.batchAllocations !== undefined) {
      if (!Array.isArray(input.batchAllocations) || input.batchAllocations.length === 0) {
        return failLifecycle(
          'validation_error',
          ReservationErrorCode.ValidationError,
          'batchAllocations, when provided, must be a non-empty array.',
        );
      }
      const seenBatches = new Set<string>();
      let sum = 0n;
      for (let i = 0; i < input.batchAllocations.length; i += 1) {
        const entry = input.batchAllocations[i];
        const bRes = validateBatchIdentifierStrict(entry?.batchId, `batchAllocations[${i}].batchId`);
        if (!bRes.valid) {
          return failLifecycle('validation_error', ReservationErrorCode.ValidationError, bRes.message);
        }
        if (seenBatches.has(bRes.value)) {
          return failLifecycle(
            'validation_error',
            ReservationErrorCode.ConflictingAllocation,
            `Duplicate batchId "${bRes.value}" in consume batchAllocations.`,
          );
        }
        seenBatches.add(bRes.value);
        const qRes = validateReservationQuantity(entry?.quantity, {
          allowZero: false,
          fieldName: `batchAllocations[${i}].quantity`,
        });
        if (!qRes.valid) {
          return failLifecycle('validation_error', qRes.code, qRes.message, {
            details: qRes.details,
          });
        }
        sum += qRes.value;
        if (sum > MAX_INVENTORY_SCALED_QUANTITY) {
          return failLifecycle(
            'validation_error',
            ReservationErrorCode.QuantityOverflow,
            'Sum of consume batchAllocations exceeds maximum scaled BIGINT range.',
          );
        }
        normalizedBreakdown.push({
          batchId: bRes.value as BatchId,
          quantity: serializeReservationQuantity(qRes.value),
        });
      }
      if (sum !== consumeQtyBigInt) {
        return failLifecycle(
          'validation_error',
          ReservationErrorCode.QuantityMismatch,
          'Sum of batchAllocations quantities must equal consumeQty.',
        );
      }
      normalizedBreakdown.sort((a, b) => compareStrings(a.batchId, b.batchId));
    }

    const requestDigest = computeCanonicalRequestDigest({
      operation: 'consume',
      tenantId: common.tenantId,
      reservationId: common.reservationId,
      expectedVersion: common.expectedVersion,
      consumeQty: serializeReservationQuantity(consumeQtyBigInt),
      batchAllocations: input.batchAllocations !== undefined ? normalizedBreakdown : null,
      actorId: common.actorId,
      correlationId: common.correlationId,
      eventId: common.eventId,
      occurredAt: common.occurredAt,
      reason: common.reason,
    });

    try {
      const replayCheck = await this.checkTransitionIdempotency(common.idempotency, requestDigest);
      if (replayCheck) return replayCheck;

      const currentRes = await this.repository.getCommitmentById(
        common.tenantId,
        common.reservationId,
      );
      if (!currentRes.ok) {
        return currentRes.status === 'not_found'
          ? failLifecycle('not_found', currentRes.code, currentRes.message)
          : failLifecycle('validation_error', currentRes.code, currentRes.message, {
              details: currentRes.details,
            });
      }

      const current = currentRes.data.reservation;
      if (TERMINAL_RESERVATION_STATUSES.has(current.lifecycle.status)) {
        return failLifecycle(
          'terminal_state',
          ReservationErrorCode.TerminalState,
          `Reservation "${common.reservationId}" is terminal (${current.lifecycle.status}) and cannot be consumed.`,
        );
      }
      if (current.lifecycle.version !== common.expectedVersion) {
        return failLifecycle(
          'conflict',
          'VERSION_CONFLICT',
          `Reservation "${common.reservationId}" version mismatch: expected ${common.expectedVersion}, found ${current.lifecycle.version}.`,
          {
            details: {
              expectedVersion: common.expectedVersion,
              actualVersion: current.lifecycle.version,
            },
          },
        );
      }

      const prevReserved = BigInt(current.lifecycle.reservedQty);
      const prevConsumed = BigInt(current.lifecycle.consumedQty);
      if (consumeQtyBigInt > prevReserved) {
        return failLifecycle(
          'validation_error',
          ReservationErrorCode.QuantityMismatch,
          `consumeQty (${consumeQtyBigInt.toString()}) exceeds remaining reservedQty (${prevReserved.toString()}).`,
          {
            details: {
              consumeQty: consumeQtyBigInt.toString(),
              remainingReservedQty: prevReserved.toString(),
            },
          },
        );
      }

      const activeAllocs = current.allocations.filter(
        (a) => a.status === ReservationAllocationStatus.Active,
      );
      const consumeByBatch = new Map<BatchId, bigint>();
      if (normalizedBreakdown.length === 0) {
        if (activeAllocs.length !== 1) {
          return failLifecycle(
            'validation_error',
            ReservationErrorCode.ValidationError,
            'Explicit batchAllocations breakdown is required when consuming a reservation with multiple active batches.',
          );
        }
        consumeByBatch.set(activeAllocs[0].identity.batchId, consumeQtyBigInt);
      } else {
        for (const item of normalizedBreakdown) {
          consumeByBatch.set(item.batchId, BigInt(item.quantity));
        }
      }

      const allocBatchIds = new Set(current.allocations.map((a) => a.identity.batchId));
      for (const batchId of consumeByBatch.keys()) {
        if (!allocBatchIds.has(batchId)) {
          return failLifecycle(
            'validation_error',
            ReservationErrorCode.ValidationError,
            `Batch "${batchId}" does not belong to reservation "${common.reservationId}".`,
          );
        }
      }

      const nextAllocations: ReservationAllocationRecord[] = [];
      for (const alloc of current.allocations) {
        const take = consumeByBatch.get(alloc.identity.batchId) ?? 0n;
        if (take === 0n) {
          nextAllocations.push(alloc);
          continue;
        }
        if (alloc.status === ReservationAllocationStatus.Closed) {
          return failLifecycle(
            'conflict',
            ReservationErrorCode.QuantityMismatch,
            `Allocation for batch "${alloc.identity.batchId}" is already closed and cannot be consumed.`,
          );
        }
        const allocated = BigInt(alloc.allocatedQty);
        const consumed = BigInt(alloc.consumedQty);
        const released = BigInt(alloc.releasedQty);
        const remaining = allocated - consumed - released;
        if (take > remaining) {
          return failLifecycle(
            'validation_error',
            ReservationErrorCode.QuantityMismatch,
            `Consume qty (${take.toString()}) for batch "${alloc.identity.batchId}" exceeds remaining allocation (${remaining.toString()}).`,
          );
        }
        const newRemaining = remaining - take;
        nextAllocations.push(
          Object.freeze({
            identity: alloc.identity,
            allocatedQty: alloc.allocatedQty,
            consumedQty: serializeReservationQuantity(asScaledQuantity(consumed + take)),
            releasedQty: alloc.releasedQty,
            status:
              newRemaining === 0n
                ? ReservationAllocationStatus.Closed
                : ReservationAllocationStatus.Active,
            version: alloc.version + 1,
          }),
        );
      }

      const nextReserved = prevReserved - consumeQtyBigInt;
      const nextConsumed = prevConsumed + consumeQtyBigInt;
      const nextStatus =
        nextReserved === 0n ? ReservationStatus.Consumed : ReservationStatus.PartiallyConsumed;

      const transitionCheck = validateReservationTransition(
        current.lifecycle.status,
        nextStatus,
        { enforcePolicyGates: true },
      );
      if (!transitionCheck.valid) {
        return mapTransitionFailure(transitionCheck.code, transitionCheck.message, transitionCheck.details);
      }

      const policyGate = evaluateReservationPolicyGate('consume');
      if (!policyGate.valid) {
        return failLifecycle('policy_blocked', policyGate.code, policyGate.message, {
          details: policyGate.details,
        });
      }

      const nextReservation: ReservationRecord = {
        identity: current.identity,
        lifecycle: {
          ...current.lifecycle,
          status: nextStatus,
          reservedQty: serializeReservationQuantity(asScaledQuantity(nextReserved)),
          consumedQty: serializeReservationQuantity(asScaledQuantity(nextConsumed)),
          version: current.lifecycle.version + 1,
          updatedAt: common.occurredAt,
          updatedBy: common.actorId,
          lastReason: common.reason,
        },
        allocations: nextAllocations,
        createdAt: current.createdAt,
        createdBy: current.createdBy,
      };

      const event: ReservationEventRecord = {
        id: common.eventId,
        tenantId: common.tenantId,
        reservationId: common.reservationId,
        eventType:
          nextStatus === ReservationStatus.Consumed
            ? RESERVATION_EVENT_TYPES.CONSUMED
            : RESERVATION_EVENT_TYPES.PARTIALLY_CONSUMED,
        fromStatus: current.lifecycle.status,
        toStatus: nextStatus,
        actorId: common.actorId,
        correlationId: common.correlationId,
        idempotencyKey: common.idempotency.idempotencyKey,
        reason: common.reason,
        occurredAt: common.occurredAt,
      };

      return await this.commitTransition({
        tenantId: common.tenantId,
        reservationId: common.reservationId,
        expectedVersion: common.expectedVersion,
        nextReservation,
        event,
        idempotency: common.idempotency,
        canonicalRequestDigest: requestDigest,
      });
    } catch (err) {
      return failLifecycle(
        'repository_error',
        'REPOSITORY_FAILURE',
        err instanceof Error ? err.message : 'Unexpected repository failure during consume.',
      );
    }
  }

  /**
   * Evaluate expiry eligibility using explicit caller-supplied `businessTimeIso`
   * and enforce locked Smart-Work V1 policy `P4 = TTL_OFF` fail-closed.
   * Terminal reservations are NEVER overwritten.
   */
  async expireReservation(input: ExpireReservationInput): Promise<ReservationLifecycleResult> {
    const commonRes = validateCommonAuditInput(input, 'auto_expire', false);
    if (!commonRes.ok) return commonRes.result;
    const common = commonRes.value;

    if (parseStrictIsoDateTimeMs(input.businessTimeIso) === null) {
      return failLifecycle(
        'validation_error',
        ReservationErrorCode.ValidationError,
        'businessTimeIso must be a strict ISO-8601 timestamp string.',
      );
    }

    const requestDigest = computeCanonicalRequestDigest({
      operation: 'auto_expire',
      tenantId: common.tenantId,
      reservationId: common.reservationId,
      expectedVersion: common.expectedVersion,
      businessTimeIso: input.businessTimeIso,
      actorId: common.actorId,
      correlationId: common.correlationId,
      eventId: common.eventId,
      occurredAt: common.occurredAt,
      reason: common.reason,
    });

    try {
      const replayCheck = await this.checkTransitionIdempotency(common.idempotency, requestDigest);
      if (replayCheck) return replayCheck;

      const currentRes = await this.repository.getCommitmentById(
        common.tenantId,
        common.reservationId,
      );
      if (!currentRes.ok) {
        return currentRes.status === 'not_found'
          ? failLifecycle('not_found', currentRes.code, currentRes.message)
          : failLifecycle('validation_error', currentRes.code, currentRes.message, {
              details: currentRes.details,
            });
      }

      const current = currentRes.data.reservation;
      if (TERMINAL_RESERVATION_STATUSES.has(current.lifecycle.status)) {
        const evalRes = evaluateReservationExpiry({
          reservation: current,
          businessTimeIso: input.businessTimeIso,
        });
        return failLifecycle(
          'terminal_state',
          ReservationErrorCode.TerminalState,
          `Reservation "${common.reservationId}" is already terminal (${current.lifecycle.status}) and cannot expire.`,
          { expiryEvaluation: evalRes },
        );
      }

      if (current.lifecycle.version !== common.expectedVersion) {
        return failLifecycle(
          'conflict',
          'VERSION_CONFLICT',
          `Reservation "${common.reservationId}" version mismatch: expected ${common.expectedVersion}, found ${current.lifecycle.version}.`,
          {
            details: {
              expectedVersion: common.expectedVersion,
              actualVersion: current.lifecycle.version,
            },
          },
        );
      }

      const evalRes = evaluateReservationExpiry({
        reservation: current,
        businessTimeIso: input.businessTimeIso,
      });
      if (!evalRes.eligible) {
        return failLifecycle(
          'not_eligible',
          evalRes.reason,
          `Reservation "${common.reservationId}" is not eligible for expiry (${evalRes.reason}).`,
          { expiryEvaluation: evalRes },
        );
      }

      // Enforce P3.5.2 transition matrix + locked Smart-Work V1 P4 = TTL_OFF fail-closed.
      const transitionCheck = validateReservationTransition(
        current.lifecycle.status,
        ReservationStatus.Expired,
        { enforcePolicyGates: true },
      );
      if (!transitionCheck.valid) {
        return failLifecycle(
          transitionCheck.code === ReservationErrorCode.TerminalState
            ? 'terminal_state'
            : 'policy_blocked',
          transitionCheck.code,
          transitionCheck.message,
          { details: transitionCheck.details, expiryEvaluation: evalRes },
        );
      }

      const policyGate = evaluateReservationPolicyGate('auto_expire');
      if (!policyGate.valid) {
        return failLifecycle('policy_blocked', policyGate.code, policyGate.message, {
          details: policyGate.details,
          expiryEvaluation: evalRes,
        });
      }

      // Unreachable while P4 = TTL_OFF; retained fail-closed without mutating stock.
      return failLifecycle(
        'policy_blocked',
        ReservationErrorCode.OperationBlocked,
        'Automatic reservation expiry remains blocked pending P4 TTL policy enablement.',
        { expiryEvaluation: evalRes },
      );
    } catch (err) {
      return failLifecycle(
        'repository_error',
        'REPOSITORY_FAILURE',
        err instanceof Error ? err.message : 'Unexpected repository failure during expiry evaluation.',
      );
    }
  }

  private async checkTransitionIdempotency(
    idempotency: ReservationIdempotencyMeta,
    canonicalRequestDigest: string,
  ): Promise<ReservationLifecycleResult | null> {
    const existing = await this.repository.getTransitionByIdempotencyKey(
      idempotency.tenantId,
      idempotency.operation,
      idempotency.idempotencyKey,
    );
    if (!existing.ok) {
      if (existing.status === 'not_found') return null;
      return failLifecycle('validation_error', existing.code, existing.message, {
        details: existing.details,
      });
    }

    const decision = evaluateReservationIdempotency(existing.data.idempotency, idempotency);
    if (
      decision === 'replay' &&
      existing.data.canonicalRequestDigest === canonicalRequestDigest
    ) {
      return Object.freeze({
        ok: true,
        status: 'replayed',
        replayed: true,
        record: existing.data.record,
        event: existing.data.event,
        isInventoryLedgerPosting: false,
        stockMutated: false,
      });
    }
    return failLifecycle(
      'conflict',
      'IDEMPOTENCY_CONFLICT',
      `Idempotency key "${idempotency.idempotencyKey}" was already used with a different transition payload or requestHash.`,
      {
        details: {
          idempotencyKey: idempotency.idempotencyKey,
        },
      },
    );
  }

  private async commitTransition(params: {
    tenantId: TenantId;
    reservationId: ReservationId;
    expectedVersion: number;
    nextReservation: ReservationRecord;
    event: ReservationEventRecord;
    idempotency: ReservationIdempotencyMeta;
    canonicalRequestDigest: string;
  }): Promise<ReservationLifecycleResult> {
    const saved = await this.repository.applyLifecycleTransition(params);
    if (!saved.ok) {
      const status: ReservationLifecycleFailureStatus =
        saved.status === 'not_found'
          ? 'not_found'
          : saved.status === 'conflict'
            ? 'conflict'
            : 'validation_error';
      return failLifecycle(status, saved.code, saved.message, {
        details: saved.status === 'not_found' ? undefined : saved.details,
      });
    }
    return Object.freeze({
      ok: true,
      status: saved.status,
      replayed: saved.replayed,
      record: saved.record,
      event: saved.event,
      isInventoryLedgerPosting: false,
      stockMutated: false,
    });
  }
}

function mapTransitionFailure(
  code: ReservationErrorCode,
  message: string,
  details?: Readonly<Record<string, string | number | boolean | null>>,
): Extract<ReservationLifecycleResult, { ok: false }> {
  const status: ReservationLifecycleFailureStatus =
    code === ReservationErrorCode.TerminalState
      ? 'terminal_state'
      : code === ReservationErrorCode.OperationBlocked ||
          code === ReservationErrorCode.PolicyUnresolved
        ? 'policy_blocked'
        : code === ReservationErrorCode.InvalidTransition
          ? 'invalid_transition'
          : 'validation_error';
  return failLifecycle(status, code, message, { details });
}
