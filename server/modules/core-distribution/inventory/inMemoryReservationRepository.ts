/**
 * EXPLICITLY NON-PRODUCTION in-memory ReservationRepository adapter (P3.5.4).
 *
 * LIMITATIONS:
 * - Ephemeral single-process memory only; all records are lost on restart.
 * - Unsuitable for multi-process, distributed, or concurrent production use.
 * - Does NOT substitute for PostgreSQL ACID transactions, UNIQUE constraints,
 *   composite foreign keys, advisory locks, or Row-Level Security (RLS).
 * - Does NOT post inventory movements, alter P3.3 ledger balances, or mutate
 *   P3.4 projections.
 * - All state is private to each adapter instance; stored and returned records
 *   are defensively cloned and deep-frozen to prevent external mutation.
 */

import { createHash } from 'node:crypto';

import type { ProductId } from '../../../../src/shared/catalogue.ts';
import {
  compareIsoDateOnly,
  validateBatchIdentifierStrict,
  validateIsoDateOnly,
} from '../../../../src/shared/batchInventory.ts';
import { MAX_INVENTORY_SCALED_QUANTITY } from '../../../../src/shared/inventory.ts';
import {
  buildReservationIdempotencyKey,
  evaluateReservationIdempotency,
  ReservationAllocationStatus,
  ReservationErrorCode,
  ReservationStatus,
  serializeReservationQuantity,
  validateReservationAllocations,
  validateReservationIdentity,
  validateReservationIdempotencyMeta,
  validateReservationQuantity,
  type ReservationEventRecord,
  type ReservationId,
  type ReservationIdempotencyMeta,
  type ReservationOperationIntent,
  type ReservationRecord,
} from '../../../../src/shared/inventoryReservation.ts';
import type { TenantId } from '../../../../src/shared/security.ts';
import type {
  ApplyReservationLifecycleTransitionInput,
  ApplyReservationLifecycleTransitionResult,
  CreateReservationCommitmentInput,
  CreateReservationCommitmentResult,
  ReservationCommitmentRecord,
  ReservationPlanReference,
  ReservationRepository,
  ReservationRepositoryReadResult,
  StoredReservationTransitionRecord,
} from './reservationRepository.ts';

const CREATE_INPUT_KEYS = new Set(['tenantId', 'reservation', 'idempotency', 'planReference']);
const RESERVATION_RECORD_KEYS = new Set([
  'identity',
  'lifecycle',
  'allocations',
  'createdAt',
  'createdBy',
]);
const LIFECYCLE_KEYS = new Set([
  'status',
  'requestedQty',
  'reservedQty',
  'consumedQty',
  'releasedQty',
  'expiresAt',
  'version',
  'updatedAt',
  'updatedBy',
  'lastReason',
]);
const PLAN_REFERENCE_KEYS = new Set([
  'planDigest',
  'businessDate',
  'effectiveExpiryCutoffDate',
  'planAuthorizesExecution',
]);

const ISO_DATETIME_PATTERN =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;
const SHA256_HEX_PATTERN = /^[a-f0-9]{64}$/;
const CONTROL_CHAR_PATTERN = /[\u0000-\u001F\u007F]/;
const MAX_REASON_LENGTH = 500;

function isPlainObject(raw: unknown): raw is Record<string, unknown> {
  return (
    raw !== null &&
    typeof raw === 'object' &&
    !Array.isArray(raw) &&
    (Object.getPrototypeOf(raw) === Object.prototype || Object.getPrototypeOf(raw) === null)
  );
}

function findUnknownKey(obj: Record<string, unknown>, allowed: ReadonlySet<string>): string | null {
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) return key;
  }
  return null;
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function validateStrictIsoDateTime(raw: unknown, fieldName: string): string | null {
  if (typeof raw !== 'string' || !ISO_DATETIME_PATTERN.test(raw)) {
    return `${fieldName} must be a strict ISO-8601 timestamp string.`;
  }
  if (Number.isNaN(Date.parse(raw))) {
    return `${fieldName} is not a valid calendar timestamp.`;
  }
  return null;
}

function validateOptionalReason(raw: unknown, fieldName: string): string | null {
  if (raw === null) return null;
  if (typeof raw !== 'string') return `${fieldName} must be a string or null.`;
  if (raw.length === 0 || raw !== raw.trim() || CONTROL_CHAR_PATTERN.test(raw)) {
    return `${fieldName} cannot be empty, padded with whitespace, or contain control characters.`;
  }
  if (raw.length > MAX_REASON_LENGTH) {
    return `${fieldName} exceeds maximum length of ${MAX_REASON_LENGTH} characters.`;
  }
  return null;
}

function cloneAndFreezeReservation(reservation: ReservationRecord): ReservationRecord {
  const clonedAllocations = reservation.allocations.map((alloc) =>
    Object.freeze({
      identity: Object.freeze({ ...alloc.identity }),
      allocatedQty: alloc.allocatedQty,
      consumedQty: alloc.consumedQty,
      releasedQty: alloc.releasedQty,
      status: alloc.status,
      version: alloc.version,
    }),
  );
  return Object.freeze({
    identity: Object.freeze({ ...reservation.identity }),
    lifecycle: Object.freeze({ ...reservation.lifecycle }),
    allocations: Object.freeze(clonedAllocations),
    createdAt: reservation.createdAt,
    createdBy: reservation.createdBy,
  });
}

function cloneAndFreezeEvent(event: ReservationEventRecord): ReservationEventRecord {
  return Object.freeze({ ...event });
}

function cloneAndFreezeTransition(
  entry: StoredReservationTransitionRecord,
): StoredReservationTransitionRecord {
  return Object.freeze({
    record: cloneAndFreezeCommitment(entry.record),
    event: cloneAndFreezeEvent(entry.event),
    idempotency: Object.freeze({ ...entry.idempotency }),
    canonicalRequestDigest: entry.canonicalRequestDigest,
  });
}

function cloneAndFreezeCommitment(record: ReservationCommitmentRecord): ReservationCommitmentRecord {
  const clonedIdempotency: ReservationIdempotencyMeta = Object.freeze({ ...record.idempotency });
  const clonedPlanRef: ReservationPlanReference | null = record.planReference
    ? Object.freeze({ ...record.planReference })
    : null;
  return Object.freeze({
    reservation: cloneAndFreezeReservation(record.reservation),
    idempotency: clonedIdempotency,
    planReference: clonedPlanRef,
    isInventoryLedgerPosting: false,
  });
}

/**
 * Deterministic SHA-256 fingerprint of the canonical commitment payload.
 * Allocations are sorted by `(batchId, id)` so serialization order is stable.
 */
function computeCanonicalCommitmentFingerprint(
  tenantId: TenantId,
  reservation: ReservationRecord,
  planReference: ReservationPlanReference | null,
): string {
  const sortedAllocations = [...reservation.allocations]
    .sort((a, b) => {
      const batchCmp = compareStrings(a.identity.batchId, b.identity.batchId);
      if (batchCmp !== 0) return batchCmp;
      return compareStrings(a.identity.id, b.identity.id);
    })
    .map((a) => ({
      id: a.identity.id,
      reservationId: a.identity.reservationId,
      tenantId: a.identity.tenantId,
      productId: a.identity.productId,
      batchId: a.identity.batchId,
      baseUnitId: a.identity.baseUnitId,
      allocatedQty: a.allocatedQty,
      consumedQty: a.consumedQty,
      releasedQty: a.releasedQty,
      status: a.status,
      version: a.version,
    }));

  const canonicalTuple = {
    tenantId,
    identity: {
      id: reservation.identity.id,
      tenantId: reservation.identity.tenantId,
      productId: reservation.identity.productId,
      baseUnitId: reservation.identity.baseUnitId,
      referenceType: reservation.identity.referenceType,
      referenceId: reservation.identity.referenceId,
      referenceLineId: reservation.identity.referenceLineId,
    },
    lifecycle: {
      status: reservation.lifecycle.status,
      requestedQty: reservation.lifecycle.requestedQty,
      reservedQty: reservation.lifecycle.reservedQty,
      consumedQty: reservation.lifecycle.consumedQty,
      releasedQty: reservation.lifecycle.releasedQty,
      expiresAt: reservation.lifecycle.expiresAt,
      version: reservation.lifecycle.version,
      updatedAt: reservation.lifecycle.updatedAt,
      updatedBy: reservation.lifecycle.updatedBy,
      lastReason: reservation.lifecycle.lastReason,
    },
    allocations: sortedAllocations,
    createdAt: reservation.createdAt,
    createdBy: reservation.createdBy,
    planReference: planReference
      ? {
          planDigest: planReference.planDigest,
          businessDate: planReference.businessDate,
          effectiveExpiryCutoffDate: planReference.effectiveExpiryCutoffDate,
          planAuthorizesExecution: false,
        }
      : null,
  };

  return createHash('sha256').update(JSON.stringify(canonicalTuple)).digest('hex');
}

interface StoredCommitmentEntry {
  readonly record: ReservationCommitmentRecord;
  readonly canonicalFingerprint: string;
}

interface TenantReservationState {
  readonly byId: Map<ReservationId, StoredCommitmentEntry>;
  readonly byIdempotencyKey: Map<string, ReservationId>;
  readonly idsByProduct: Map<ProductId, ReservationId[]>;
  readonly transitionsByIdempotencyKey: Map<string, StoredReservationTransitionRecord>;
  readonly eventsByReservationId: Map<ReservationId, ReservationEventRecord[]>;
  readonly seenEventIds: Set<string>;
}

function createTenantReservationState(): TenantReservationState {
  return {
    byId: new Map(),
    byIdempotencyKey: new Map(),
    idsByProduct: new Map(),
    transitionsByIdempotencyKey: new Map(),
    eventsByReservationId: new Map(),
    seenEventIds: new Set(),
  };
}

function validationError(
  code: string,
  message: string,
  details?: Readonly<Record<string, string | number | boolean | null>>,
): Extract<CreateReservationCommitmentResult, { ok: false; status: 'validation_error' }> {
  return Object.freeze({
    ok: false,
    status: 'validation_error',
    code,
    message,
    ...(details ? { details: Object.freeze({ ...details }) } : {}),
  });
}

export class InMemoryReservationRepository implements ReservationRepository {
  /** Explicit safeguard flag identifying this as a non-production test adapter. */
  readonly isNonProductionAdapter = true as const;

  private readonly byTenant = new Map<TenantId, TenantReservationState>();

  private getOrCreateTenantState(tenantId: TenantId): TenantReservationState {
    let state = this.byTenant.get(tenantId);
    if (!state) {
      state = createTenantReservationState();
      this.byTenant.set(tenantId, state);
    }
    return state;
  }

  async createCommitment(
    input: CreateReservationCommitmentInput,
  ): Promise<CreateReservationCommitmentResult> {
    if (!isPlainObject(input)) {
      return validationError(
        ReservationErrorCode.ValidationError,
        'Commitment input must be a plain object.',
      );
    }
    const unknownInputKey = findUnknownKey(input, CREATE_INPUT_KEYS);
    if (unknownInputKey) {
      return validationError(
        ReservationErrorCode.UnknownField,
        `Unexpected field "${unknownInputKey}" in commitment input.`,
        { field: unknownInputKey },
      );
    }

    const tenantRes = validateBatchIdentifierStrict(input.tenantId, 'tenantId');
    if (!tenantRes.valid) {
      return validationError(ReservationErrorCode.ValidationError, tenantRes.message);
    }
    const tenantId = tenantRes.value as TenantId;

    // Validate idempotency metadata strictly using P3.5.2 validator.
    const idemRes = validateReservationIdempotencyMeta(input.idempotency);
    if (!idemRes.valid) {
      return validationError(idemRes.code, idemRes.message, idemRes.details);
    }
    const idempotency = idemRes.value;
    if (idempotency.tenantId !== tenantId) {
      return validationError(
        ReservationErrorCode.TenantMismatch,
        'Idempotency metadata tenantId does not match commitment tenantId.',
      );
    }
    if (idempotency.operation !== 'create') {
      return validationError(
        ReservationErrorCode.IdempotencyInvalid,
        `Idempotency operation must be "create" for commitment creation (received "${idempotency.operation}").`,
      );
    }

    // Validate reservation record structure and P3.5.2 domain invariants.
    const rawReservation: unknown = input.reservation;
    if (!isPlainObject(rawReservation)) {
      return validationError(
        ReservationErrorCode.ValidationError,
        'reservation must be a plain object.',
      );
    }
    const unknownResKey = findUnknownKey(rawReservation, RESERVATION_RECORD_KEYS);
    if (unknownResKey) {
      return validationError(
        ReservationErrorCode.UnknownField,
        `Unexpected field "${unknownResKey}" in reservation.`,
        { field: unknownResKey },
      );
    }

    const identityRes = validateReservationIdentity(rawReservation.identity);
    if (!identityRes.valid) {
      return validationError(identityRes.code, identityRes.message, identityRes.details);
    }
    const identity = identityRes.value;
    if (identity.tenantId !== tenantId) {
      return validationError(
        ReservationErrorCode.TenantMismatch,
        'Reservation identity tenantId does not match commitment tenantId.',
      );
    }

    const rawLifecycle = rawReservation.lifecycle;
    if (!isPlainObject(rawLifecycle)) {
      return validationError(
        ReservationErrorCode.ValidationError,
        'reservation.lifecycle must be a plain object.',
      );
    }
    const unknownLcKey = findUnknownKey(rawLifecycle, LIFECYCLE_KEYS);
    if (unknownLcKey) {
      return validationError(
        ReservationErrorCode.UnknownField,
        `Unexpected field "${unknownLcKey}" in reservation.lifecycle.`,
        { field: unknownLcKey },
      );
    }

    if (rawLifecycle.status !== ReservationStatus.Active) {
      return validationError(
        ReservationErrorCode.InvalidStatus,
        `Initial commitment record must have lifecycle status "${ReservationStatus.Active}" (received "${String(rawLifecycle.status)}").`,
      );
    }
    if (
      typeof rawLifecycle.version !== 'number' ||
      !Number.isSafeInteger(rawLifecycle.version) ||
      rawLifecycle.version !== 1
    ) {
      return validationError(
        ReservationErrorCode.ValidationError,
        'Initial commitment record lifecycle.version must be exactly 1.',
      );
    }

    const reqQtyRes = validateReservationQuantity(rawLifecycle.requestedQty, {
      allowZero: false,
      fieldName: 'lifecycle.requestedQty',
    });
    if (!reqQtyRes.valid) return validationError(reqQtyRes.code, reqQtyRes.message, reqQtyRes.details);
    const resQtyRes = validateReservationQuantity(rawLifecycle.reservedQty, {
      allowZero: false,
      fieldName: 'lifecycle.reservedQty',
    });
    if (!resQtyRes.valid) return validationError(resQtyRes.code, resQtyRes.message, resQtyRes.details);
    const conQtyRes = validateReservationQuantity(rawLifecycle.consumedQty, {
      allowZero: true,
      fieldName: 'lifecycle.consumedQty',
    });
    if (!conQtyRes.valid) return validationError(conQtyRes.code, conQtyRes.message, conQtyRes.details);
    const relQtyRes = validateReservationQuantity(rawLifecycle.releasedQty, {
      allowZero: true,
      fieldName: 'lifecycle.releasedQty',
    });
    if (!relQtyRes.valid) return validationError(relQtyRes.code, relQtyRes.message, relQtyRes.details);

    if (conQtyRes.value !== 0n || relQtyRes.value !== 0n) {
      return validationError(
        ReservationErrorCode.QuantityMismatch,
        'Initial commitment record must have consumedQty = 0 and releasedQty = 0.',
      );
    }
    if (resQtyRes.value !== reqQtyRes.value) {
      return validationError(
        ReservationErrorCode.QuantityMismatch,
        'Initial commitment record reservedQty must equal requestedQty.',
      );
    }

    if (rawLifecycle.expiresAt !== null) {
      const expErr = validateStrictIsoDateTime(rawLifecycle.expiresAt, 'lifecycle.expiresAt');
      if (expErr) return validationError(ReservationErrorCode.ValidationError, expErr);
    }
    const updatedAtErr = validateStrictIsoDateTime(rawLifecycle.updatedAt, 'lifecycle.updatedAt');
    if (updatedAtErr) return validationError(ReservationErrorCode.ValidationError, updatedAtErr);
    const updatedByRes = validateBatchIdentifierStrict(rawLifecycle.updatedBy, 'lifecycle.updatedBy');
    if (!updatedByRes.valid) {
      return validationError(ReservationErrorCode.ValidationError, updatedByRes.message);
    }
    const reasonErr = validateOptionalReason(rawLifecycle.lastReason, 'lifecycle.lastReason');
    if (reasonErr) return validationError(ReservationErrorCode.ValidationError, reasonErr);

    const createdAtErr = validateStrictIsoDateTime(rawReservation.createdAt, 'reservation.createdAt');
    if (createdAtErr) return validationError(ReservationErrorCode.ValidationError, createdAtErr);
    const createdByRes = validateBatchIdentifierStrict(rawReservation.createdBy, 'reservation.createdBy');
    if (!createdByRes.valid) {
      return validationError(ReservationErrorCode.ValidationError, createdByRes.message);
    }

    const allocsRes = validateReservationAllocations(identity, rawReservation.allocations);
    if (!allocsRes.valid) {
      return validationError(allocsRes.code, allocsRes.message, allocsRes.details);
    }
    const allocations = allocsRes.value;
    if (allocations.length === 0) {
      return validationError(
        ReservationErrorCode.ValidationError,
        'Commitment record must include at least one batch allocation.',
      );
    }

    let allocSum = 0n;
    for (let i = 0; i < allocations.length; i += 1) {
      const alloc = allocations[i];
      if (alloc.status !== ReservationAllocationStatus.Active) {
        return validationError(
          ReservationErrorCode.InvalidStatus,
          `Initial commitment allocations[${i}] must have status "${ReservationAllocationStatus.Active}".`,
        );
      }
      if (alloc.consumedQty !== '0' || alloc.releasedQty !== '0' || alloc.version !== 1) {
        return validationError(
          ReservationErrorCode.QuantityMismatch,
          `Initial commitment allocations[${i}] must have consumedQty = 0, releasedQty = 0, and version = 1.`,
        );
      }
      const qty = BigInt(alloc.allocatedQty);
      if (allocSum + qty > MAX_INVENTORY_SCALED_QUANTITY) {
        return validationError(
          ReservationErrorCode.QuantityOverflow,
          'Sum of batch allocation quantities exceeds maximum scaled BIGINT range.',
        );
      }
      allocSum += qty;
    }
    if (allocSum !== resQtyRes.value) {
      return validationError(
        ReservationErrorCode.QuantityMismatch,
        'Sum of batch allocation allocatedQty must equal reservedQty.',
      );
    }

    // Validate optional planReference (never treats a plan as execution proof).
    let planReference: ReservationPlanReference | null = null;
    if (input.planReference !== undefined && input.planReference !== null) {
      const rawPlan: unknown = input.planReference;
      if (!isPlainObject(rawPlan)) {
        return validationError(
          ReservationErrorCode.ValidationError,
          'planReference must be a plain object or null.',
        );
      }
      const unknownPlanKey = findUnknownKey(rawPlan, PLAN_REFERENCE_KEYS);
      if (unknownPlanKey) {
        return validationError(
          ReservationErrorCode.UnknownField,
          `Unexpected field "${unknownPlanKey}" in planReference.`,
          { field: unknownPlanKey },
        );
      }
      if (rawPlan.planAuthorizesExecution !== false) {
        return validationError(
          ReservationErrorCode.ValidationError,
          'planReference.planAuthorizesExecution must strictly be false.',
        );
      }
      if (
        rawPlan.planDigest !== null &&
        (typeof rawPlan.planDigest !== 'string' || !SHA256_HEX_PATTERN.test(rawPlan.planDigest))
      ) {
        return validationError(
          ReservationErrorCode.ValidationError,
          'planReference.planDigest must be a lowercase 64-character hex SHA-256 digest or null.',
        );
      }
      const bizDateRes = validateIsoDateOnly(rawPlan.businessDate, 'planReference.businessDate');
      if (!bizDateRes.valid) {
        return validationError(ReservationErrorCode.ValidationError, bizDateRes.message);
      }
      const cutoffRes = validateIsoDateOnly(
        rawPlan.effectiveExpiryCutoffDate,
        'planReference.effectiveExpiryCutoffDate',
      );
      if (!cutoffRes.valid) {
        return validationError(ReservationErrorCode.ValidationError, cutoffRes.message);
      }
      if (compareIsoDateOnly(cutoffRes.value, bizDateRes.value) < 0) {
        return validationError(
          ReservationErrorCode.ValidationError,
          'planReference.effectiveExpiryCutoffDate cannot precede planReference.businessDate.',
        );
      }
      planReference = Object.freeze({
        planDigest: rawPlan.planDigest as string | null,
        businessDate: bizDateRes.value,
        effectiveExpiryCutoffDate: cutoffRes.value,
        planAuthorizesExecution: false,
      });
    }

    const normalizedReservation: ReservationRecord = {
      identity,
      lifecycle: Object.freeze({
        status: ReservationStatus.Active,
        requestedQty: serializeReservationQuantity(reqQtyRes.value),
        reservedQty: serializeReservationQuantity(resQtyRes.value),
        consumedQty: '0',
        releasedQty: '0',
        expiresAt: rawLifecycle.expiresAt as string | null,
        version: 1,
        updatedAt: rawLifecycle.updatedAt as string,
        updatedBy: updatedByRes.value,
        lastReason: rawLifecycle.lastReason as string | null,
      }),
      allocations,
      createdAt: rawReservation.createdAt as string,
      createdBy: createdByRes.value,
    };

    const commitmentRecord: ReservationCommitmentRecord = cloneAndFreezeCommitment({
      reservation: normalizedReservation,
      idempotency,
      planReference,
      isInventoryLedgerPosting: false,
    });

    const canonicalFingerprint = computeCanonicalCommitmentFingerprint(
      tenantId,
      commitmentRecord.reservation,
      commitmentRecord.planReference,
    );

    const state = this.getOrCreateTenantState(tenantId);
    const idempotencyTupleKey = buildReservationIdempotencyKey(
      tenantId,
      idempotency.operation,
      idempotency.idempotencyKey,
    );

    // 1. Check idempotency key FIRST so identical retries replay the original record.
    const existingResIdForKey = state.byIdempotencyKey.get(idempotencyTupleKey);
    if (existingResIdForKey !== undefined) {
      const existingEntry = state.byId.get(existingResIdForKey)!;
      const decision = evaluateReservationIdempotency(existingEntry.record.idempotency, idempotency);
      if (decision === 'replay' && existingEntry.canonicalFingerprint === canonicalFingerprint) {
        return Object.freeze({
          ok: true,
          status: 'replayed',
          replayed: true,
          record: cloneAndFreezeCommitment(existingEntry.record),
        });
      }
      return Object.freeze({
        ok: false,
        status: 'conflict',
        code: 'IDEMPOTENCY_CONFLICT',
        message: `Idempotency key "${idempotency.idempotencyKey}" was already used with a different reservation payload or requestHash.`,
        details: Object.freeze({
          idempotencyKey: idempotency.idempotencyKey,
          existingReservationId: existingResIdForKey,
        }),
      });
    }

    // 2. Reject duplicate reservation ID within the same tenant (never overwrite).
    if (state.byId.has(identity.id)) {
      return Object.freeze({
        ok: false,
        status: 'conflict',
        code: 'DUPLICATE_RESERVATION_ID',
        message: `Reservation ID "${identity.id}" already exists in tenant "${tenantId}".`,
        details: Object.freeze({
          reservationId: identity.id,
        }),
      });
    }

    state.byId.set(identity.id, {
      record: commitmentRecord,
      canonicalFingerprint,
    });
    state.byIdempotencyKey.set(idempotencyTupleKey, identity.id);

    let productIds = state.idsByProduct.get(identity.productId);
    if (!productIds) {
      productIds = [];
      state.idsByProduct.set(identity.productId, productIds);
    }
    productIds.push(identity.id);

    return Object.freeze({
      ok: true,
      status: 'created',
      replayed: false,
      record: cloneAndFreezeCommitment(commitmentRecord),
    });
  }

  async getCommitmentById(
    tenantId: TenantId,
    reservationId: ReservationId,
  ): Promise<ReservationRepositoryReadResult<ReservationCommitmentRecord>> {
    const tenantRes = validateBatchIdentifierStrict(tenantId, 'tenantId');
    if (!tenantRes.valid) {
      return Object.freeze({
        ok: false,
        status: 'validation_error',
        code: ReservationErrorCode.ValidationError,
        message: tenantRes.message,
      });
    }
    const idRes = validateBatchIdentifierStrict(reservationId, 'reservationId');
    if (!idRes.valid) {
      return Object.freeze({
        ok: false,
        status: 'validation_error',
        code: ReservationErrorCode.ValidationError,
        message: idRes.message,
      });
    }

    const entry = this.byTenant.get(tenantRes.value as TenantId)?.byId.get(idRes.value as ReservationId);
    if (!entry) {
      return Object.freeze({
        ok: false,
        status: 'not_found',
        code: 'RESERVATION_NOT_FOUND',
        message: `Reservation "${reservationId}" was not found in tenant scope.`,
      });
    }
    return Object.freeze({
      ok: true,
      status: 'found',
      data: cloneAndFreezeCommitment(entry.record),
    });
  }

  async listCommitmentsByProduct(
    tenantId: TenantId,
    productId: ProductId,
  ): Promise<ReservationRepositoryReadResult<readonly ReservationCommitmentRecord[]>> {
    const tenantRes = validateBatchIdentifierStrict(tenantId, 'tenantId');
    if (!tenantRes.valid) {
      return Object.freeze({
        ok: false,
        status: 'validation_error',
        code: ReservationErrorCode.ValidationError,
        message: tenantRes.message,
      });
    }
    const productRes = validateBatchIdentifierStrict(productId, 'productId');
    if (!productRes.valid) {
      return Object.freeze({
        ok: false,
        status: 'validation_error',
        code: ReservationErrorCode.ValidationError,
        message: productRes.message,
      });
    }

    const state = this.byTenant.get(tenantRes.value as TenantId);
    const ids = state?.idsByProduct.get(productRes.value as ProductId);
    if (!state || !ids || ids.length === 0) {
      return Object.freeze({
        ok: true,
        status: 'found',
        data: Object.freeze([]),
      });
    }

    const records: ReservationCommitmentRecord[] = [];
    for (const id of ids) {
      const entry = state.byId.get(id);
      if (entry) {
        records.push(cloneAndFreezeCommitment(entry.record));
      }
    }
    records.sort((a, b) => {
      const timeCmp = compareStrings(a.reservation.createdAt, b.reservation.createdAt);
      if (timeCmp !== 0) return timeCmp;
      return compareStrings(a.reservation.identity.id, b.reservation.identity.id);
    });

    return Object.freeze({
      ok: true,
      status: 'found',
      data: Object.freeze(records),
    });
  }

  async getTransitionByIdempotencyKey(
    tenantId: TenantId,
    operation: ReservationOperationIntent,
    idempotencyKey: string,
  ): Promise<ReservationRepositoryReadResult<StoredReservationTransitionRecord>> {
    const tenantRes = validateBatchIdentifierStrict(tenantId, 'tenantId');
    if (!tenantRes.valid) {
      return Object.freeze({
        ok: false,
        status: 'validation_error',
        code: ReservationErrorCode.ValidationError,
        message: tenantRes.message,
      });
    }
    const tupleKey = buildReservationIdempotencyKey(
      tenantRes.value as TenantId,
      operation,
      idempotencyKey,
    );
    const entry = this.byTenant
      .get(tenantRes.value as TenantId)
      ?.transitionsByIdempotencyKey.get(tupleKey);
    if (!entry) {
      return Object.freeze({
        ok: false,
        status: 'not_found',
        code: 'RESERVATION_NOT_FOUND',
        message: `No transition found for idempotency key "${idempotencyKey}".`,
      });
    }
    return Object.freeze({
      ok: true,
      status: 'found',
      data: cloneAndFreezeTransition(entry),
    });
  }

  async applyLifecycleTransition(
    input: ApplyReservationLifecycleTransitionInput,
  ): Promise<ApplyReservationLifecycleTransitionResult> {
    if (!isPlainObject(input)) {
      return validationError(
        ReservationErrorCode.ValidationError,
        'Lifecycle transition input must be a plain object.',
      );
    }

    const tenantRes = validateBatchIdentifierStrict(input.tenantId, 'tenantId');
    if (!tenantRes.valid) {
      return validationError(ReservationErrorCode.ValidationError, tenantRes.message);
    }
    const tenantId = tenantRes.value as TenantId;

    const idRes = validateBatchIdentifierStrict(input.reservationId, 'reservationId');
    if (!idRes.valid) {
      return validationError(ReservationErrorCode.ValidationError, idRes.message);
    }
    const reservationId = idRes.value as ReservationId;

    const idemRes = validateReservationIdempotencyMeta(input.idempotency);
    if (!idemRes.valid) {
      return validationError(idemRes.code, idemRes.message, idemRes.details);
    }
    const idempotency = idemRes.value;
    if (idempotency.tenantId !== tenantId) {
      return validationError(
        ReservationErrorCode.TenantMismatch,
        'Transition idempotency tenantId does not match input tenantId.',
      );
    }
    if (
      typeof input.canonicalRequestDigest !== 'string' ||
      !SHA256_HEX_PATTERN.test(input.canonicalRequestDigest)
    ) {
      return validationError(
        ReservationErrorCode.ValidationError,
        'canonicalRequestDigest must be a lowercase 64-character hex SHA-256 digest.',
      );
    }

    const state = this.byTenant.get(tenantId);
    const tupleKey = buildReservationIdempotencyKey(
      tenantId,
      idempotency.operation,
      idempotency.idempotencyKey,
    );

    // 1. Check transition idempotency FIRST (handles safe retries after terminal state).
    if (state) {
      const prevTransition = state.transitionsByIdempotencyKey.get(tupleKey);
      if (prevTransition) {
        const decision = evaluateReservationIdempotency(prevTransition.idempotency, idempotency);
        if (
          decision === 'replay' &&
          prevTransition.canonicalRequestDigest === input.canonicalRequestDigest
        ) {
          return Object.freeze({
            ok: true,
            status: 'replayed',
            replayed: true,
            record: cloneAndFreezeCommitment(prevTransition.record),
            event: cloneAndFreezeEvent(prevTransition.event),
          });
        }
        return Object.freeze({
          ok: false,
          status: 'conflict',
          code: 'IDEMPOTENCY_CONFLICT',
          message: `Idempotency key "${idempotency.idempotencyKey}" was already used with a different transition payload or requestHash.`,
          details: Object.freeze({
            idempotencyKey: idempotency.idempotencyKey,
            reservationId: prevTransition.record.reservation.identity.id,
          }),
        });
      }
    }

    // 2. Lookup target reservation strictly within tenant scope.
    const existingEntry = state?.byId.get(reservationId);
    if (!state || !existingEntry) {
      return Object.freeze({
        ok: false,
        status: 'not_found',
        code: 'RESERVATION_NOT_FOUND',
        message: `Reservation "${reservationId}" was not found in tenant scope.`,
      });
    }

    const existingRes = existingEntry.record.reservation;

    // 3. Optimistic version check (single-process only — NOT a DB row lock).
    if (
      typeof input.expectedVersion !== 'number' ||
      !Number.isSafeInteger(input.expectedVersion) ||
      input.expectedVersion < 1
    ) {
      return validationError(
        ReservationErrorCode.ValidationError,
        'expectedVersion must be a positive safe integer.',
      );
    }
    if (existingRes.lifecycle.version !== input.expectedVersion) {
      return Object.freeze({
        ok: false,
        status: 'conflict',
        code: 'VERSION_CONFLICT',
        message: `Reservation "${reservationId}" version mismatch: expected ${input.expectedVersion}, found ${existingRes.lifecycle.version}.`,
        details: Object.freeze({
          expectedVersion: input.expectedVersion,
          actualVersion: existingRes.lifecycle.version,
        }),
      });
    }

    // 4. Verify immutable identity, creation metadata, version increment & event ownership.
    const nextRes = input.nextReservation;
    const nextIdentityRes = validateReservationIdentity(nextRes.identity);
    if (!nextIdentityRes.valid) {
      return validationError(
        nextIdentityRes.code,
        nextIdentityRes.message,
        nextIdentityRes.details,
      );
    }
    if (JSON.stringify(nextIdentityRes.value) !== JSON.stringify(existingRes.identity)) {
      return validationError(
        ReservationErrorCode.ReservationMismatch,
        'Lifecycle transition cannot alter immutable reservation identity fields.',
      );
    }
    if (
      nextRes.createdAt !== existingRes.createdAt ||
      nextRes.createdBy !== existingRes.createdBy
    ) {
      return validationError(
        ReservationErrorCode.ValidationError,
        'Lifecycle transition cannot alter immutable creation metadata.',
      );
    }
    if (nextRes.lifecycle.version !== existingRes.lifecycle.version + 1) {
      return validationError(
        ReservationErrorCode.ValidationError,
        'Lifecycle transition must increment lifecycle.version by exactly 1.',
      );
    }

    const allocsRes = validateReservationAllocations(nextIdentityRes.value, nextRes.allocations);
    if (!allocsRes.valid) {
      return validationError(allocsRes.code, allocsRes.message, allocsRes.details);
    }

    const event = input.event;
    if (
      event.tenantId !== tenantId ||
      event.reservationId !== reservationId ||
      event.fromStatus !== existingRes.lifecycle.status ||
      event.toStatus !== nextRes.lifecycle.status ||
      event.idempotencyKey !== idempotency.idempotencyKey
    ) {
      return validationError(
        ReservationErrorCode.ValidationError,
        'Transition event record does not match reservation scope, status delta, or idempotency key.',
      );
    }
    const eventIdRes = validateBatchIdentifierStrict(event.id, 'event.id');
    if (!eventIdRes.valid) {
      return validationError(ReservationErrorCode.ValidationError, eventIdRes.message);
    }
    if (state.seenEventIds.has(eventIdRes.value)) {
      return Object.freeze({
        ok: false,
        status: 'conflict',
        code: 'DUPLICATE_EVENT_ID',
        message: `Transition event ID "${eventIdRes.value}" already exists in tenant scope.`,
      });
    }

    const updatedCommitment: ReservationCommitmentRecord = cloneAndFreezeCommitment({
      reservation: {
        ...nextRes,
        identity: nextIdentityRes.value,
        allocations: allocsRes.value,
      },
      idempotency: existingEntry.record.idempotency,
      planReference: existingEntry.record.planReference,
      isInventoryLedgerPosting: false,
    });
    const frozenEvent = cloneAndFreezeEvent(event);
    const updatedFingerprint = computeCanonicalCommitmentFingerprint(
      tenantId,
      updatedCommitment.reservation,
      updatedCommitment.planReference,
    );

    const transitionRecord: StoredReservationTransitionRecord = Object.freeze({
      record: updatedCommitment,
      event: frozenEvent,
      idempotency,
      canonicalRequestDigest: input.canonicalRequestDigest,
    });

    // Single-process synchronous commit (NOT ACID across processes/crashes).
    state.byId.set(reservationId, {
      record: updatedCommitment,
      canonicalFingerprint: updatedFingerprint,
    });
    state.transitionsByIdempotencyKey.set(tupleKey, transitionRecord);
    state.seenEventIds.add(frozenEvent.id);

    let history = state.eventsByReservationId.get(reservationId);
    if (!history) {
      history = [];
      state.eventsByReservationId.set(reservationId, history);
    }
    history.push(frozenEvent);

    return Object.freeze({
      ok: true,
      status: 'transitioned',
      replayed: false,
      record: cloneAndFreezeCommitment(updatedCommitment),
      event: cloneAndFreezeEvent(frozenEvent),
    });
  }

  async getTransitionHistory(
    tenantId: TenantId,
    reservationId: ReservationId,
  ): Promise<ReservationRepositoryReadResult<readonly ReservationEventRecord[]>> {
    const tenantRes = validateBatchIdentifierStrict(tenantId, 'tenantId');
    if (!tenantRes.valid) {
      return Object.freeze({
        ok: false,
        status: 'validation_error',
        code: ReservationErrorCode.ValidationError,
        message: tenantRes.message,
      });
    }
    const idRes = validateBatchIdentifierStrict(reservationId, 'reservationId');
    if (!idRes.valid) {
      return Object.freeze({
        ok: false,
        status: 'validation_error',
        code: ReservationErrorCode.ValidationError,
        message: idRes.message,
      });
    }

    const state = this.byTenant.get(tenantRes.value as TenantId);
    if (!state || !state.byId.has(idRes.value as ReservationId)) {
      return Object.freeze({
        ok: false,
        status: 'not_found',
        code: 'RESERVATION_NOT_FOUND',
        message: `Reservation "${reservationId}" was not found in tenant scope.`,
      });
    }
    const history = state.eventsByReservationId.get(idRes.value as ReservationId) ?? [];
    return Object.freeze({
      ok: true,
      status: 'found',
      data: Object.freeze(history.map((e) => cloneAndFreezeEvent(e))),
    });
  }
}
