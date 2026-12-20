/**
 * Controlled Reservation-to-Stock-Ledger Coordination Boundary (P3.5.6).
 *
 * ARCHITECTURAL FINDING (VERIFIED):
 * - `StockLedgerRepository.runInTransaction` and `ReservationRepository` are
 *   disjoint repository boundaries with NO shared ACID database transaction,
 *   NO PostgreSQL `SELECT ... FOR UPDATE`, and NO transactional outbox.
 * - Therefore, cross-repository atomic commitment of inventory posting AND
 *   reservation lifecycle consumption is NOT available in the current
 *   architecture.
 *
 * SAFE FAIL-CLOSED DEFAULT:
 * - By default (`executionStrategy` omitted or `'fail_closed_require_atomic_tx'`),
 *   `coordinateConsumption(...)` performs full deterministic pre-flight
 *   validation (scope, exact `BigInt` quantities, P3.4-I4 completeness &
 *   per-batch freshness, idempotency conflict checks, and exact ledger issue
 *   payload construction) and FAILS CLOSED with
 *   `status: 'blocked_no_atomic_transaction'` WITHOUT calling
 *   `StockLedgerService.postIssue` or mutating any reservation or stock record.
 * - The explicit `'verified_idempotent_two_step_local_only'` strategy exists
 *   STRICTLY for local deterministic verification & failure-recovery testing
 *   against the real `StockLedgerService` and `ReservationLifecycleService`.
 *   Every result from that strategy explicitly declares
 *   `atomicityGuaranteed: false` and `isProductionSafe: false`.
 *
 * INVARIANTS:
 * - `StockLedgerService` remains the SOLE authoritative inventory posting
 *   authority. Zero secondary stock ledger or quantity engine exists here.
 * - A reservation is NEVER marked consumed unless the corresponding P3.3
 *   ledger posting has been explicitly verified (tenant, movement sum, and
 *   batch-leg equality).
 * - Stable derived ledger idempotency keys prevent duplicate movements across
 *   retries, including recovery after post-ledger / pre-reservation failures.
 * - Exact `BigInt` arithmetic (`QUANTITY_SCALE = 1000`) throughout.
 */

import { createHash } from 'node:crypto';

import type { ProductId } from '../../../../src/shared/catalogue.ts';
import type { UnitId } from '../../../../src/shared/catalogueTaxonomy.ts';
import {
  diffIsoDateDays,
  validateBatchIdentifierStrict,
  validateIsoDateOnly,
  type BatchId,
  type BatchLinkedMovementRef,
  type BatchProjectionCompleteness,
} from '../../../../src/shared/batchInventory.ts';
import {
  INVENTORY_PERMISSIONS,
  InventoryError,
  InventoryReferenceType,
  StockBucket,
  StockMovementDirection,
  type InventoryTransactionId,
  type StockMovementId,
} from '../../../../src/shared/inventory.ts';
import {
  asReservationEventId,
  ReservationAllocationStatus,
  ReservationErrorCode,
  ReservationStatus,
  serializeReservationQuantity,
  TERMINAL_RESERVATION_STATUSES,
  validateProjectionCompletenessForReservation,
  validateReservationIdempotencyMeta,
  validateReservationQuantity,
  type ReservationEventId,
  type ReservationId,
  type ReservationRecord,
} from '../../../../src/shared/inventoryReservation.ts';
import { asScaledQuantity } from '../../../../src/shared/quantity.ts';
import {
  evaluateGovernanceGuard,
  type ActorId,
  type AuthPrincipal,
  type TenantId,
} from '../../../../src/shared/security.ts';
import type { ProductBatchRepository } from './batchRepository.ts';
import type { StockLedgerRepository } from './repository.ts';
import type {
  ConsumeBatchAllocationInput,
  ReservationLifecycleService,
} from './reservationLifecycleService.ts';
import type {
  ReservationCommitmentRecord,
  ReservationRepository,
} from './reservationRepository.ts';
import type {
  LedgerPostingResult,
  PostIssueInput,
  StockLedgerService,
} from './service.ts';

export type ReservationLedgerExecutionStrategy =
  | 'fail_closed_require_atomic_tx'
  | 'verified_idempotent_two_step_local_only';

export interface ReservationBatchFreshnessEvidence {
  readonly batchId: BatchId;
  readonly lastProcessedSequence: string | null | undefined;
  readonly latestAuthoritativeBatchSequence: string | null | undefined;
}

export interface ReservationProjectionTrustEvidence {
  readonly projectionCompleteness: BatchProjectionCompleteness;
  readonly batchFreshness: readonly ReservationBatchFreshnessEvidence[];
}

export type ReservationLedgerLinkStatus =
  | 'ledger_posted_pending_reservation'
  | 'reconciliation_required'
  | 'completed';

export interface ReservationLedgerLinkRecord {
  readonly tenantId: TenantId;
  readonly reservationId: ReservationId;
  readonly idempotencyKey: string;
  readonly derivedLedgerIdempotencyKey: string;
  readonly requestHash: string;
  readonly canonicalRequestDigest: string;
  readonly consumeQty: string;
  readonly batchAllocations: readonly ConsumeBatchAllocationInput[];
  readonly status: ReservationLedgerLinkStatus;
  readonly ledgerTransactionId: InventoryTransactionId;
  readonly movementIds: readonly StockMovementId[];
  readonly batchLegs: readonly BatchLinkedMovementRef[];
  readonly lastErrorCode: string | null;
  readonly lastErrorMessage: string | null;
  /** Authorized actor ID that initiated this coordination link (MEDIUM-02 replay guard). */
  readonly authorizedActorId?: ActorId;
  readonly atomicityGuaranteed: false;
  readonly isProductionSafe: false;
}

/**
 * Port for storing reservation-to-ledger coordination references.
 * Non-production in-memory implementation provided below; production requires
 * a PostgreSQL table written inside the same ACID transaction as the ledger
 * posting and reservation transition (transactional outbox / unit of work).
 */
export interface ReservationLedgerReferenceStore {
  getByKey(
    tenantId: TenantId,
    reservationId: ReservationId,
    idempotencyKey: string,
  ): Promise<ReservationLedgerLinkRecord | null>;
  save(record: ReservationLedgerLinkRecord): Promise<void>;
}

function freezeLink(record: ReservationLedgerLinkRecord): ReservationLedgerLinkRecord {
  return Object.freeze({
    ...record,
    batchAllocations: Object.freeze(record.batchAllocations.map((a) => Object.freeze({ ...a }))),
    movementIds: Object.freeze([...record.movementIds]),
    batchLegs: Object.freeze(record.batchLegs.map((l) => Object.freeze({ ...l }))),
  });
}

/**
 * EXPLICITLY NON-PRODUCTION single-process in-memory reference store.
 * NOT durable and NOT safe across multiple processes or concurrent writers.
 */
export class InMemoryReservationLedgerReferenceStore implements ReservationLedgerReferenceStore {
  readonly isNonProductionAdapter = true as const;
  private readonly byKey = new Map<string, ReservationLedgerLinkRecord>();

  private keyFor(tenantId: TenantId, reservationId: ReservationId, idempotencyKey: string): string {
    return JSON.stringify([tenantId, reservationId, idempotencyKey]);
  }

  async getByKey(
    tenantId: TenantId,
    reservationId: ReservationId,
    idempotencyKey: string,
  ): Promise<ReservationLedgerLinkRecord | null> {
    const found = this.byKey.get(this.keyFor(tenantId, reservationId, idempotencyKey));
    return found ? freezeLink(found) : null;
  }

  async save(record: ReservationLedgerLinkRecord): Promise<void> {
    this.byKey.set(
      this.keyFor(record.tenantId, record.reservationId, record.idempotencyKey),
      freezeLink(record),
    );
  }
}

export interface CoordinateReservationConsumptionInput {
  readonly principal: AuthPrincipal | null | undefined;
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
  /** Strictly positive scaled integer string (`QUANTITY_SCALE = 1000`). */
  readonly consumeQty: string;
  /** Optional explicit business date (`YYYY-MM-DD`) for consumption-time expiry verification. */
  readonly businessDate?: string;
  /** Optional explicit breakdown (required when multiple active allocations exist). */
  readonly batchAllocations?: readonly ConsumeBatchAllocationInput[];
  /** Verified P3.4-I4 projection completeness + per-batch freshness evidence. */
  readonly projectionTrust: ReservationProjectionTrustEvidence;
}

export interface CoordinationPlanSummary {
  readonly tenantId: TenantId;
  readonly reservationId: ReservationId;
  readonly productId: ProductId;
  readonly baseUnitId: UnitId;
  readonly consumeQty: string;
  readonly remainingAfterPlannedConsume: string;
  readonly expectedNextReservationStatus: ReservationStatus.PartiallyConsumed | ReservationStatus.Consumed;
  readonly batchAllocations: readonly ConsumeBatchAllocationInput[];
  readonly derivedLedgerIdempotencyKey: string;
  readonly ledgerIssueInput: PostIssueInput;
}

export type CoordinateReservationConsumptionResult =
  | {
      readonly ok: true;
      readonly status: 'coordinated' | 'replayed';
      readonly replayed: boolean;
      readonly ledgerReplayed: boolean;
      readonly ledgerPosted: true;
      readonly reservationConsumed: true;
      readonly duplicatePostingPrevented: boolean;
      readonly ledgerTransactionId: InventoryTransactionId;
      readonly movementIds: readonly StockMovementId[];
      readonly batchLegs: readonly BatchLinkedMovementRef[];
      readonly reservation: ReservationCommitmentRecord;
      readonly link: ReservationLedgerLinkRecord;
      readonly atomicityGuaranteed: false;
      readonly isProductionSafe: false;
    }
  | {
      readonly ok: false;
      readonly status: 'blocked_no_atomic_transaction';
      readonly code: 'SHARED_TRANSACTION_UNAVAILABLE';
      readonly message: string;
      readonly ledgerPosted: false;
      readonly reservationConsumed: false;
      readonly stockMutated: false;
      readonly atomicityGuaranteed: false;
      readonly isProductionSafe: false;
      readonly coordinationPlan: CoordinationPlanSummary;
      readonly missingInfrastructure: readonly string[];
    }
  | {
      readonly ok: false;
      readonly status: 'partial_failure_reconciliation_required';
      readonly code: string;
      readonly message: string;
      readonly ledgerPosted: true;
      readonly reservationConsumed: false;
      readonly reconciliationRequired: true;
      readonly duplicatePostingPrevented: true;
      readonly ledgerTransactionId: InventoryTransactionId;
      readonly movementIds: readonly StockMovementId[];
      readonly batchLegs: readonly BatchLinkedMovementRef[];
      readonly link: ReservationLedgerLinkRecord;
      readonly atomicityGuaranteed: false;
      readonly isProductionSafe: false;
    }
  | {
      readonly ok: false;
      readonly status:
        | 'unauthorized'
        | 'validation_error'
        | 'not_found'
        | 'terminal_state'
        | 'conflict'
        | 'incomplete_projection'
        | 'stale_projection'
        | 'ledger_rejected'
        | 'repository_error';
      readonly code: string;
      readonly message: string;
      readonly ledgerPosted: false;
      readonly reservationConsumed: false;
      readonly stockMutated: false;
      readonly atomicityGuaranteed: false;
      readonly isProductionSafe: false;
    };

export interface ReservationLedgerCoordinatorOptions {
  readonly stockLedgerService: Pick<StockLedgerService, 'postIssue'>;
  readonly reservationRepository: ReservationRepository;
  readonly lifecycleService: ReservationLifecycleService;
  /** Authoritative batch repository used for consumption-time expiry verification (MEDIUM-01). */
  readonly batchRepository?: Pick<ProductBatchRepository, 'getBatchById'>;
  /** Authoritative ledger read port used to verify per-batch freshness sequences (MEDIUM-03). */
  readonly stockLedgerRepository?: Pick<
    StockLedgerRepository,
    'getPostedMovementsByProduct' | 'getBatchLegsByBatchId'
  >;
  readonly referenceStore?: ReservationLedgerReferenceStore;
  /**
   * Defaults strictly to `'fail_closed_require_atomic_tx'` so callers can
   * NEVER accidentally execute a non-atomic two-step stock+reservation write.
   */
  readonly executionStrategy?: ReservationLedgerExecutionStrategy;
}

const POSITIVE_INT_PATTERN = /^\d+$/;

const MISSING_ATOMIC_INFRASTRUCTURE = Object.freeze([
  'Shared PostgreSQL ACID transaction spanning inventory ledger and reservations',
  'Row-level locking (SELECT ... FOR UPDATE) across reservation, batch, and balance rows',
  'Transactional outbox table committed inside the same ACID transaction',
  'Durable reservation_ledger_links table with UNIQUE (tenant_id, reservation_id, idempotency_key)',
] as const);

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function parsePositiveSeq(raw: unknown): bigint | null {
  if (typeof raw !== 'string' || !POSITIVE_INT_PATTERN.test(raw)) return null;
  const val = BigInt(raw);
  return val > 0n ? val : null;
}

/**
 * Derive a stable, collision-resistant `StockLedgerService` idempotency key
 * scoped strictly to `(tenantId, reservationId, callerIdempotencyKey)`.
 */
export function deriveLedgerIdempotencyKey(
  tenantId: TenantId,
  reservationId: ReservationId,
  callerIdempotencyKey: string,
): string {
  const digest = createHash('sha256')
    .update(JSON.stringify(['reservation_consume_ledger_post', tenantId, reservationId, callerIdempotencyKey]))
    .digest('hex');
  return `res-cons-${digest.slice(0, 48)}`;
}

function computeCanonicalCoordinationDigest(payload: Record<string, unknown>): string {
  return createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}

function failPrePosting(
  status: Extract<
    CoordinateReservationConsumptionResult,
    { ok: false; ledgerPosted: false; status: Exclude<CoordinateReservationConsumptionResult['status'], 'blocked_no_atomic_transaction'> }
  >['status'],
  code: string,
  message: string,
): Extract<CoordinateReservationConsumptionResult, { ok: false; ledgerPosted: false }> {
  return Object.freeze({
    ok: false,
    status,
    code,
    message,
    ledgerPosted: false,
    reservationConsumed: false,
    stockMutated: false,
    atomicityGuaranteed: false,
    isProductionSafe: false,
  });
}

function verifyLedgerPostingMatchesPlan(
  posting: LedgerPostingResult,
  tenantId: TenantId,
  productId: ProductId,
  baseUnitId: UnitId,
  consumeQty: bigint,
  batchAllocations: readonly ConsumeBatchAllocationInput[],
): { ok: true } | { ok: false; message: string } {
  if (posting.lifecycleStage !== 'posted') {
    return { ok: false, message: 'Ledger posting did not reach posted lifecycle stage.' };
  }
  if (posting.transaction.tenantId !== tenantId) {
    return { ok: false, message: 'Ledger posting tenantId mismatch.' };
  }

  let outSum = 0n;
  for (const mv of posting.movements) {
    if (
      mv.tenantId !== tenantId ||
      mv.productId !== productId ||
      mv.baseUnitId !== baseUnitId ||
      mv.direction !== StockMovementDirection.Out
    ) {
      return { ok: false, message: 'Ledger movement does not match expected reservation scope/direction.' };
    }
    outSum += BigInt(mv.quantity);
  }
  if (outSum !== consumeQty) {
    return {
      ok: false,
      message: `Ledger movement total (${outSum.toString()}) does not match requested consumeQty (${consumeQty.toString()}).`,
    };
  }

  // Verify exact batch-leg attribution if legs exist or allocations were expected.
  const actualByBatch = new Map<string, bigint>();
  for (const leg of posting.batchLegs ?? []) {
    if (leg.tenantId !== tenantId || leg.productId !== productId) {
      return { ok: false, message: 'Ledger batch leg ownership mismatch.' };
    }
    actualByBatch.set(leg.batchId, (actualByBatch.get(leg.batchId) ?? 0n) + BigInt(leg.quantity));
  }

  if (actualByBatch.size !== batchAllocations.length) {
    return {
      ok: false,
      message: `Ledger batch leg count (${actualByBatch.size}) does not match reservation batch allocation count (${batchAllocations.length}).`,
    };
  }
  for (const alloc of batchAllocations) {
    const actualQty = actualByBatch.get(alloc.batchId);
    if (actualQty === undefined || actualQty !== BigInt(alloc.quantity)) {
      return {
        ok: false,
        message: `Ledger batch leg quantity mismatch for batch "${alloc.batchId}".`,
      };
    }
  }
  return { ok: true };
}

export class ReservationLedgerCoordinator {
  private readonly stockLedgerService: Pick<StockLedgerService, 'postIssue'>;
  private readonly reservationRepository: ReservationRepository;
  private readonly lifecycleService: ReservationLifecycleService;
  private readonly batchRepository: Pick<ProductBatchRepository, 'getBatchById'> | null;
  private readonly stockLedgerRepository: Pick<
    StockLedgerRepository,
    'getPostedMovementsByProduct' | 'getBatchLegsByBatchId'
  > | null;
  private readonly referenceStore: ReservationLedgerReferenceStore;
  private readonly executionStrategy: ReservationLedgerExecutionStrategy;

  constructor(options: ReservationLedgerCoordinatorOptions) {
    this.stockLedgerService = options.stockLedgerService;
    this.reservationRepository = options.reservationRepository;
    this.lifecycleService = options.lifecycleService;
    this.batchRepository = options.batchRepository ?? null;
    this.stockLedgerRepository = options.stockLedgerRepository ?? null;
    this.referenceStore = options.referenceStore ?? new InMemoryReservationLedgerReferenceStore();
    this.executionStrategy = options.executionStrategy ?? 'fail_closed_require_atomic_tx';
  }

  async coordinateConsumption(
    input: CoordinateReservationConsumptionInput,
  ): Promise<CoordinateReservationConsumptionResult> {
    // 1. Structural & identifier validation.
    if (!input || typeof input !== 'object') {
      return failPrePosting(
        'validation_error',
        ReservationErrorCode.ValidationError,
        'Coordination input must be an object.',
      );
    }

    const tenantRes = validateBatchIdentifierStrict(input.tenantId, 'tenantId');
    const resIdRes = validateBatchIdentifierStrict(input.reservationId, 'reservationId');
    const actorRes = validateBatchIdentifierStrict(input.actorId, 'actorId');
    const corrRes = validateBatchIdentifierStrict(input.correlationId, 'correlationId');
    const evtRes = validateBatchIdentifierStrict(input.eventId, 'eventId');
    if (!tenantRes.valid || !resIdRes.valid || !actorRes.valid || !corrRes.valid || !evtRes.valid) {
      const bad = [tenantRes, resIdRes, actorRes, corrRes, evtRes].find((r) => !r.valid)!;
      return failPrePosting('validation_error', ReservationErrorCode.ValidationError, bad.message);
    }

    const tenantId = tenantRes.value as TenantId;
    const reservationId = resIdRes.value as ReservationId;
    const actorId = actorRes.value as ActorId;
    const correlationId = corrRes.value;
    const eventId = asReservationEventId(evtRes.value);

    const idemRes = validateReservationIdempotencyMeta({
      tenantId,
      operation: 'consume',
      idempotencyKey: input.idempotencyKey,
      requestHash: input.requestHash,
    });
    if (!idemRes.valid) {
      return failPrePosting('validation_error', idemRes.code, idemRes.message);
    }

    const consumeQtyRes = validateReservationQuantity(input.consumeQty, {
      allowZero: false,
      fieldName: 'consumeQty',
    });
    if (!consumeQtyRes.valid) {
      return failPrePosting('validation_error', consumeQtyRes.code, consumeQtyRes.message);
    }
    const consumeQtyBigInt = consumeQtyRes.value;
    const consumeQtyStr = serializeReservationQuantity(consumeQtyBigInt);

    // 2. Normalize optional explicit batch breakdown before digest calculation.
    let explicitBreakdown: ConsumeBatchAllocationInput[] | null = null;
    if (input.batchAllocations !== undefined) {
      if (!Array.isArray(input.batchAllocations) || input.batchAllocations.length === 0) {
        return failPrePosting(
          'validation_error',
          ReservationErrorCode.ValidationError,
          'batchAllocations, when provided, must be a non-empty array.',
        );
      }
      const seen = new Set<string>();
      let sum = 0n;
      explicitBreakdown = [];
      for (let i = 0; i < input.batchAllocations.length; i += 1) {
        const entry = input.batchAllocations[i];
        const bRes = validateBatchIdentifierStrict(entry?.batchId, `batchAllocations[${i}].batchId`);
        if (!bRes.valid) {
          return failPrePosting('validation_error', ReservationErrorCode.ValidationError, bRes.message);
        }
        if (seen.has(bRes.value)) {
          return failPrePosting(
            'validation_error',
            ReservationErrorCode.ConflictingAllocation,
            `Duplicate batchId "${bRes.value}" in batchAllocations.`,
          );
        }
        seen.add(bRes.value);
        const qRes = validateReservationQuantity(entry?.quantity, {
          allowZero: false,
          fieldName: `batchAllocations[${i}].quantity`,
        });
        if (!qRes.valid) {
          return failPrePosting('validation_error', qRes.code, qRes.message);
        }
        sum += qRes.value;
        explicitBreakdown.push({
          batchId: bRes.value as BatchId,
          quantity: serializeReservationQuantity(qRes.value),
        });
      }
      if (sum !== consumeQtyBigInt) {
        return failPrePosting(
          'validation_error',
          ReservationErrorCode.QuantityMismatch,
          'Sum of batchAllocations quantities must equal consumeQty.',
        );
      }
      explicitBreakdown.sort((a, b) => compareStrings(a.batchId, b.batchId));
    }

    const derivedLedgerIdempotencyKey = deriveLedgerIdempotencyKey(
      tenantId,
      reservationId,
      idemRes.value.idempotencyKey,
    );
    const canonicalRequestDigest = computeCanonicalCoordinationDigest({
      tenantId,
      reservationId,
      expectedVersion: input.expectedVersion,
      actorId,
      correlationId,
      eventId,
      occurredAt: input.occurredAt,
      reason: input.reason,
      consumeQty: consumeQtyStr,
      batchAllocations: explicitBreakdown,
    });

    try {
      // 2b. Authorization & tenant ownership gate BEFORE reading any replay/reference state (MEDIUM-02).
      if (!input.principal) {
        return failPrePosting(
          'unauthorized',
          'AUTHENTICATION_REQUIRED',
          'An authenticated principal is required before accessing reservation coordination state.',
        );
      }
      const guard = evaluateGovernanceGuard({
        principal: input.principal,
        targetTenantId: tenantId,
        requiredPermission: INVENTORY_PERMISSIONS.WRITE,
        isStateMutating: true,
      });
      if (!guard.allowed) {
        return failPrePosting('unauthorized', 'AUTHORIZATION_DENIED', guard.reason);
      }

      // 3. Check coordination reference store for completed replay, conflict, or pending recovery!
      const existingLink = await this.referenceStore.getByKey(
        tenantId,
        reservationId,
        idemRes.value.idempotencyKey,
      );
      if (existingLink) {
        // Prevent same-tenant, different-principal replay disclosure (MEDIUM-02).
        if (
          existingLink.authorizedActorId !== undefined &&
          existingLink.authorizedActorId !== input.principal.actorId
        ) {
          return failPrePosting(
            'unauthorized',
            'PRINCIPAL_MISMATCH',
            'Completed or pending coordination link cannot be accessed by a different principal.',
          );
        }

        if (
          existingLink.requestHash !== idemRes.value.requestHash ||
          existingLink.canonicalRequestDigest !== canonicalRequestDigest
        ) {
          return failPrePosting(
            'conflict',
            'IDEMPOTENCY_CONFLICT',
            `Idempotency key "${idemRes.value.idempotencyKey}" was already used with a different coordination payload or requestHash.`,
          );
        }

        if (existingLink.status === 'completed') {
          const current = await this.reservationRepository.getCommitmentById(tenantId, reservationId);
          if (!current.ok) {
            return failPrePosting('repository_error', current.code, current.message);
          }
          return Object.freeze({
            ok: true,
            status: 'replayed',
            replayed: true,
            ledgerReplayed: true,
            ledgerPosted: true,
            reservationConsumed: true,
            duplicatePostingPrevented: true,
            ledgerTransactionId: existingLink.ledgerTransactionId,
            movementIds: existingLink.movementIds,
            batchLegs: existingLink.batchLegs,
            reservation: current.data,
            link: existingLink,
            atomicityGuaranteed: false,
            isProductionSafe: false,
          });
        }

        // Recovery path: ledger posting was ALREADY verified on a prior attempt!
        // NEVER post a duplicate movement — and under default strategy NEVER falsely
        // report `ledgerPosted: false` / `stockMutated: false` (HIGH-02).
        if (this.executionStrategy === 'verified_idempotent_two_step_local_only') {
          return await this.resumeReservationConsumption(existingLink, input, eventId, actorId, correlationId);
        }
        return Object.freeze({
          ok: false,
          status: 'partial_failure_reconciliation_required',
          code: existingLink.lastErrorCode ?? 'EXISTING_LEDGER_POSTING_REQUIRES_RECONCILIATION',
          message: `Ledger posting ${existingLink.ledgerTransactionId} already exists, but atomic completion is unavailable under fail-closed default strategy. Do not repost stock.`,
          ledgerPosted: true,
          reservationConsumed: false,
          reconciliationRequired: true,
          duplicatePostingPrevented: true,
          ledgerTransactionId: existingLink.ledgerTransactionId,
          movementIds: existingLink.movementIds,
          batchLegs: existingLink.batchLegs,
          link: existingLink,
          atomicityGuaranteed: false,
          isProductionSafe: false,
        });
      }

      // 4. Verify P3.4-I4 projection completeness gate before touching ledger or reservation.
      const completenessRes = validateProjectionCompletenessForReservation(
        input.projectionTrust?.projectionCompleteness,
      );
      if (!completenessRes.valid) {
        return failPrePosting('incomplete_projection', completenessRes.code, completenessRes.message);
      }

      // 5. Load reservation strictly within tenant scope.
      const resLookup = await this.reservationRepository.getCommitmentById(tenantId, reservationId);
      if (!resLookup.ok) {
        return resLookup.status === 'not_found'
          ? failPrePosting('not_found', resLookup.code, resLookup.message)
          : failPrePosting('validation_error', resLookup.code, resLookup.message);
      }
      const reservation: ReservationRecord = resLookup.data.reservation;
      if (TERMINAL_RESERVATION_STATUSES.has(reservation.lifecycle.status)) {
        return failPrePosting(
          'terminal_state',
          ReservationErrorCode.TerminalState,
          `Reservation "${reservationId}" is already terminal (${reservation.lifecycle.status}).`,
        );
      }
      if (reservation.lifecycle.version !== input.expectedVersion) {
        return failPrePosting(
          'conflict',
          'VERSION_CONFLICT',
          `Reservation "${reservationId}" version mismatch: expected ${input.expectedVersion}, found ${reservation.lifecycle.version}.`,
        );
      }

      // 6. Validate exact remaining quantity and attribute batch allocations.
      const prevReserved = BigInt(reservation.lifecycle.reservedQty);
      if (consumeQtyBigInt > prevReserved) {
        return failPrePosting(
          'validation_error',
          ReservationErrorCode.QuantityMismatch,
          `consumeQty (${consumeQtyStr}) exceeds remaining reservedQty (${prevReserved.toString()}).`,
        );
      }

      const activeAllocs = reservation.allocations.filter(
        (a) => a.status === ReservationAllocationStatus.Active,
      );
      let resolvedBatchAllocs: ConsumeBatchAllocationInput[];
      if (explicitBreakdown === null) {
        if (activeAllocs.length !== 1) {
          return failPrePosting(
            'validation_error',
            ReservationErrorCode.ValidationError,
            'Explicit batchAllocations breakdown is required for multi-batch reservation consumption.',
          );
        }
        resolvedBatchAllocs = [
          {
            batchId: activeAllocs[0].identity.batchId,
            quantity: consumeQtyStr,
          },
        ];
      } else {
        resolvedBatchAllocs = explicitBreakdown;
      }

      const allocByBatch = new Map(reservation.allocations.map((a) => [a.identity.batchId, a]));
      for (const item of resolvedBatchAllocs) {
        const alloc = allocByBatch.get(item.batchId);
        if (!alloc) {
          return failPrePosting(
            'validation_error',
            ReservationErrorCode.ValidationError,
            `Batch "${item.batchId}" does not belong to reservation "${reservationId}".`,
          );
        }
        if (alloc.status === ReservationAllocationStatus.Closed) {
          return failPrePosting(
            'conflict',
            ReservationErrorCode.QuantityMismatch,
            `Batch allocation "${item.batchId}" is already closed.`,
          );
        }
        const remaining =
          BigInt(alloc.allocatedQty) - BigInt(alloc.consumedQty) - BigInt(alloc.releasedQty);
        if (BigInt(item.quantity) > remaining) {
          return failPrePosting(
            'validation_error',
            ReservationErrorCode.QuantityMismatch,
            `Consume qty (${item.quantity}) exceeds remaining allocation (${remaining.toString()}) for batch "${item.batchId}".`,
          );
        }
      }

      // 7. Verify P3.4-I4 per-batch projection freshness for every affected batch.
      const freshnessMap = new Map(
        (input.projectionTrust?.batchFreshness ?? []).map((f) => [f.batchId, f]),
      );
      for (const item of resolvedBatchAllocs) {
        const evidence = freshnessMap.get(item.batchId);
        if (!evidence) {
          return failPrePosting(
            'stale_projection',
            'MISSING_BATCH_FRESHNESS_EVIDENCE',
            `Missing projection freshness evidence for batch "${item.batchId}".`,
          );
        }
        const authSeq = parsePositiveSeq(evidence.latestAuthoritativeBatchSequence);
        if (authSeq === null) {
          return failPrePosting(
            'stale_projection',
            'UNVERIFIABLE_BATCH_SEQUENCE',
            `Batch "${item.batchId}" is missing a valid positive latestAuthoritativeBatchSequence.`,
          );
        }
        const checkpointSeq = parsePositiveSeq(evidence.lastProcessedSequence);
        if (checkpointSeq === null) {
          return failPrePosting(
            'stale_projection',
            'MISSING_PROJECTION_CHECKPOINT',
            `Batch "${item.batchId}" is missing a valid positive lastProcessedSequence checkpoint.`,
          );
        }
        if (checkpointSeq !== authSeq) {
          return failPrePosting(
            'stale_projection',
            'STALE_PROJECTION_SEQUENCE',
            `Batch "${item.batchId}" projection checkpoint (${checkpointSeq.toString()}) does not match authoritative batch sequence (${authSeq.toString()}).`,
          );
        }
      }

      // 7b. Independently verify per-batch freshness against authoritative ledger (MEDIUM-03).
      if (this.stockLedgerRepository) {
        const productMvs = await this.stockLedgerRepository.getPostedMovementsByProduct(
          tenantId,
          reservation.identity.productId,
        );
        const mvSeqById = new Map<string, bigint>();
        for (const mv of productMvs) {
          const parsed = parsePositiveSeq(mv.sequence);
          if (parsed !== null) mvSeqById.set(mv.id, parsed);
        }
        for (const item of resolvedBatchAllocs) {
          const evidence = freshnessMap.get(item.batchId)!;
          const callerAuthSeq = parsePositiveSeq(evidence.latestAuthoritativeBatchSequence)!;
          const callerCheckpointSeq = parsePositiveSeq(evidence.lastProcessedSequence)!;
          const legs = await this.stockLedgerRepository.getBatchLegsByBatchId(tenantId, item.batchId);
          let maxBatchSeq: bigint | null = null;
          for (const leg of legs) {
            const seq = mvSeqById.get(leg.movementId);
            if (seq !== undefined && (maxBatchSeq === null || seq > maxBatchSeq)) {
              maxBatchSeq = seq;
            }
          }
          if (maxBatchSeq === null) {
            return failPrePosting(
              'stale_projection',
              'UNVERIFIABLE_BATCH_SEQUENCE',
              `Authoritative ledger has no committed movement sequence for batch "${item.batchId}".`,
            );
          }
          if (callerAuthSeq !== maxBatchSeq || callerCheckpointSeq !== maxBatchSeq) {
            return failPrePosting(
              'stale_projection',
              'STALE_AUTHORITATIVE_LEDGER_SEQUENCE',
              `Batch "${item.batchId}" caller freshness sequence (${callerCheckpointSeq.toString()}/${callerAuthSeq.toString()}) does not match authoritative ledger batch sequence (${maxBatchSeq.toString()}).`,
            );
          }
        }
      }

      // 8. Build exact authoritative P3.3 StockLedgerService.postIssue input.
      const ledgerIssueInput: PostIssueInput = Object.freeze({
        referenceType: InventoryReferenceType.Order,
        referenceId: reservation.identity.referenceId,
        reason: input.reason ?? `Reservation consumption ${reservationId}`,
        lines: Object.freeze([
          Object.freeze({
            productId: reservation.identity.productId,
            baseUnitId: reservation.identity.baseUnitId,
            quantity: consumeQtyStr,
            bucket: StockBucket.Available,
            batchAllocations: Object.freeze(
              resolvedBatchAllocs.map((a) => Object.freeze({ batchId: a.batchId, quantity: a.quantity })),
            ),
          }),
        ]),
      });

      const remainingAfter = prevReserved - consumeQtyBigInt;
      const coordinationPlan: CoordinationPlanSummary = Object.freeze({
        tenantId,
        reservationId,
        productId: reservation.identity.productId,
        baseUnitId: reservation.identity.baseUnitId,
        consumeQty: consumeQtyStr,
        remainingAfterPlannedConsume: serializeReservationQuantity(asScaledQuantity(remainingAfter)),
        expectedNextReservationStatus:
          remainingAfter === 0n ? ReservationStatus.Consumed : ReservationStatus.PartiallyConsumed,
        batchAllocations: Object.freeze(resolvedBatchAllocs.map((a) => Object.freeze({ ...a }))),
        derivedLedgerIdempotencyKey,
        ledgerIssueInput,
      });

      // 9. Atomicity Gate: FAIL CLOSED by default!
      if (this.executionStrategy !== 'verified_idempotent_two_step_local_only') {
        return Object.freeze({
          ok: false,
          status: 'blocked_no_atomic_transaction',
          code: 'SHARED_TRANSACTION_UNAVAILABLE',
          message:
            'Cross-repository atomic commitment spanning StockLedgerService and ReservationRepository is unavailable. Refusing non-atomic execution.',
          ledgerPosted: false,
          reservationConsumed: false,
          stockMutated: false,
          atomicityGuaranteed: false,
          isProductionSafe: false,
          coordinationPlan,
          missingInfrastructure: MISSING_ATOMIC_INFRASTRUCTURE,
        });
      }

      // 10. Explicitly opted-in LOCAL NON-ATOMIC test/recovery strategy:
      // Step 10a-pre: Verify authoritative expiry & ledger freshness before posting (MEDIUM-01, MEDIUM-03).
      if (!this.stockLedgerRepository) {
        return failPrePosting(
          'stale_projection',
          'AUTHORITATIVE_LEDGER_READ_REQUIRED',
          'Authoritative stockLedgerRepository read access is required to verify freshness before local consumption posting.',
        );
      }
      if (!this.batchRepository) {
        return failPrePosting(
          'validation_error',
          'BATCH_EXPIRY_UNVERIFIABLE',
          'Authoritative batchRepository read access is required to revalidate batch expiry before consumption.',
        );
      }
      const rawBizDate =
        input.businessDate !== undefined
          ? input.businessDate
          : typeof input.occurredAt === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(input.occurredAt)
            ? input.occurredAt.slice(0, 10)
            : '';
      const bizDateRes = validateIsoDateOnly(rawBizDate, 'businessDate');
      if (!bizDateRes.valid) {
        return failPrePosting(
          'validation_error',
          'BATCH_EXPIRY_UNVERIFIABLE',
          'A valid businessDate (YYYY-MM-DD) or ISO-8601 occurredAt timestamp is required for consumption-time expiry verification.',
        );
      }
      const effectiveBusinessDate = bizDateRes.value;
      for (const item of resolvedBatchAllocs) {
        const batch = await this.batchRepository.getBatchById(tenantId, item.batchId);
        if (
          !batch ||
          batch.identity.tenantId !== tenantId ||
          batch.identity.productId !== reservation.identity.productId
        ) {
          return failPrePosting(
            'validation_error',
            'BATCH_EXPIRY_UNVERIFIABLE',
            `Authoritative batch record for "${item.batchId}" is unavailable or mismatched.`,
          );
        }
        const expRes = validateIsoDateOnly(batch.identity.expiryDate, 'batch.identity.expiryDate');
        if (!expRes.valid) {
          return failPrePosting(
            'validation_error',
            'BATCH_EXPIRY_UNVERIFIABLE',
            `Batch "${item.batchId}" is missing a valid authoritative expiryDate.`,
          );
        }
        const daysUntilExpiry = diffIsoDateDays(effectiveBusinessDate, expRes.value);
        // Existing documented rule: ExpiryBoundaryPolicy.After (`daysUntilExpiry < 0` => expired).
        if (daysUntilExpiry < 0) {
          return failPrePosting(
            'validation_error',
            'BATCH_EXPIRED',
            `Batch "${item.batchId}" expired on ${expRes.value} before business date ${effectiveBusinessDate}.`,
          );
        }
      }

      // Step 10a: Post to authoritative P3.3 StockLedgerService FIRST using stable derived idempotency key.
      let posting: LedgerPostingResult;
      try {
        posting = await this.stockLedgerService.postIssue(
          {
            principal: input.principal,
            targetTenantId: tenantId,
            idempotencyKey: derivedLedgerIdempotencyKey,
            correlationId,
            occurredAt: input.occurredAt,
          },
          ledgerIssueInput,
        );
      } catch (err) {
        if (err instanceof InventoryError) {
          return failPrePosting('ledger_rejected', err.code, err.message);
        }
        return failPrePosting(
          'ledger_rejected',
          'LEDGER_POSTING_FAILED',
          err instanceof Error ? err.message : 'Stock ledger posting failed.',
        );
      }

      // Step 10b: Verify returned posting strictly matches tenant, quantity, and batch legs.
      const verify = verifyLedgerPostingMatchesPlan(
        posting,
        tenantId,
        reservation.identity.productId,
        reservation.identity.baseUnitId,
        consumeQtyBigInt,
        resolvedBatchAllocs,
      );
      const movementIds = posting.movements.map((m) => m.id);
      const batchLegs = posting.batchLegs ?? [];

      const pendingLink: ReservationLedgerLinkRecord = freezeLink({
        tenantId,
        reservationId,
        idempotencyKey: idemRes.value.idempotencyKey,
        derivedLedgerIdempotencyKey,
        requestHash: idemRes.value.requestHash,
        canonicalRequestDigest,
        consumeQty: consumeQtyStr,
        batchAllocations: resolvedBatchAllocs,
        status: verify.ok ? 'ledger_posted_pending_reservation' : 'reconciliation_required',
        ledgerTransactionId: posting.transaction.id,
        movementIds,
        batchLegs,
        lastErrorCode: verify.ok ? null : 'LEDGER_POSTING_VERIFICATION_FAILED',
        lastErrorMessage: verify.ok ? null : verify.message,
        authorizedActorId: input.principal.actorId,
        atomicityGuaranteed: false,
        isProductionSafe: false,
      });
      await this.referenceStore.save(pendingLink);

      if (!verify.ok) {
        return Object.freeze({
          ok: false,
          status: 'partial_failure_reconciliation_required',
          code: 'LEDGER_POSTING_VERIFICATION_FAILED',
          message: verify.message,
          ledgerPosted: true,
          reservationConsumed: false,
          reconciliationRequired: true,
          duplicatePostingPrevented: true,
          ledgerTransactionId: posting.transaction.id,
          movementIds: pendingLink.movementIds,
          batchLegs: pendingLink.batchLegs,
          link: pendingLink,
          atomicityGuaranteed: false,
          isProductionSafe: false,
        });
      }

      // Step 10c: Persist reservation-domain consumption strictly after verified ledger posting.
      return await this.finishReservationStep(
        pendingLink,
        posting.replayed,
        input,
        eventId,
        actorId,
        correlationId,
      );
    } catch (err) {
      return failPrePosting(
        'repository_error',
        'COORDINATION_REPOSITORY_FAILURE',
        err instanceof Error ? err.message : 'Unexpected repository failure during coordination.',
      );
    }
  }

  private async resumeReservationConsumption(
    existingLink: ReservationLedgerLinkRecord,
    input: CoordinateReservationConsumptionInput,
    eventId: ReservationEventId,
    actorId: ActorId,
    correlationId: string,
  ): Promise<CoordinateReservationConsumptionResult> {
    if (existingLink.lastErrorCode === 'LEDGER_POSTING_VERIFICATION_FAILED') {
      return Object.freeze({
        ok: false,
        status: 'partial_failure_reconciliation_required',
        code: 'LEDGER_POSTING_VERIFICATION_FAILED',
        message:
          existingLink.lastErrorMessage ??
          'Prior ledger posting failed verification; refusing to mark reservation consumed.',
        ledgerPosted: true,
        reservationConsumed: false,
        reconciliationRequired: true,
        duplicatePostingPrevented: true,
        ledgerTransactionId: existingLink.ledgerTransactionId,
        movementIds: existingLink.movementIds,
        batchLegs: existingLink.batchLegs,
        link: existingLink,
        atomicityGuaranteed: false,
        isProductionSafe: false,
      });
    }
    return this.finishReservationStep(
      existingLink,
      true, // Verified ledger posting already existed — zero duplicate ledger movement!
      input,
      eventId,
      actorId,
      correlationId,
    );
  }

  private async finishReservationStep(
    link: ReservationLedgerLinkRecord,
    ledgerReplayed: boolean,
    input: CoordinateReservationConsumptionInput,
    eventId: ReservationEventId,
    actorId: ActorId,
    correlationId: string,
  ): Promise<CoordinateReservationConsumptionResult> {
    const consumeRes = await this.lifecycleService.consumeReservation({
      tenantId: link.tenantId,
      reservationId: link.reservationId,
      expectedVersion: input.expectedVersion,
      consumeQty: link.consumeQty,
      batchAllocations: link.batchAllocations,
      actorId,
      correlationId,
      eventId,
      idempotencyKey: link.idempotencyKey,
      requestHash: link.requestHash,
      occurredAt: input.occurredAt,
      reason: input.reason,
    });

    if (!consumeRes.ok) {
      const reconLink: ReservationLedgerLinkRecord = freezeLink({
        ...link,
        status: 'reconciliation_required',
        lastErrorCode: consumeRes.code,
        lastErrorMessage: consumeRes.message,
      });
      await this.referenceStore.save(reconLink);
      return Object.freeze({
        ok: false,
        status: 'partial_failure_reconciliation_required',
        code: consumeRes.code,
        message: `Ledger posting ${link.ledgerTransactionId} succeeded, but reservation update failed: ${consumeRes.message}`,
        ledgerPosted: true,
        reservationConsumed: false,
        reconciliationRequired: true,
        duplicatePostingPrevented: true,
        ledgerTransactionId: link.ledgerTransactionId,
        movementIds: link.movementIds,
        batchLegs: link.batchLegs,
        link: reconLink,
        atomicityGuaranteed: false,
        isProductionSafe: false,
      });
    }

    const completedLink: ReservationLedgerLinkRecord = freezeLink({
      ...link,
      status: 'completed',
      lastErrorCode: null,
      lastErrorMessage: null,
    });
    await this.referenceStore.save(completedLink);

    return Object.freeze({
      ok: true,
      status: consumeRes.replayed && ledgerReplayed ? 'replayed' : 'coordinated',
      replayed: consumeRes.replayed && ledgerReplayed,
      ledgerReplayed,
      ledgerPosted: true,
      reservationConsumed: true,
      duplicatePostingPrevented: ledgerReplayed,
      ledgerTransactionId: link.ledgerTransactionId,
      movementIds: link.movementIds,
      batchLegs: link.batchLegs,
      reservation: consumeRes.record,
      link: completedLink,
      atomicityGuaranteed: false,
      isProductionSafe: false,
    });
  }
}
