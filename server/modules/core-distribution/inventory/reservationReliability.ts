/**
 * Deterministic Reservation Reliability, Reconciliation & Recovery Decision
 * Engine (P3.5.7).
 *
 * STRICT READ-ONLY DIAGNOSTIC GUARANTEE:
 * - NEVER posts stock movements or calls `StockLedgerService` write methods.
 * - NEVER repairs, releases, cancels, consumes, or mutates reservation state.
 * - NEVER rewrites transition history, versions, balances, or projections.
 * - NEVER treats caller claims, coordinator responses, or projections as
 *   authoritative ledger evidence.
 * - NEVER interprets missing evidence as proof that no ledger posting occurred
 *   unless an authoritative, complete lookup proves absence.
 * - Production commitment remains strictly BLOCKED while shared PostgreSQL
 *   ACID transaction support is unavailable.
 * - Exact `BigInt` scaled integer arithmetic (`QUANTITY_SCALE = 1000`); zero
 *   floating-point math, zero `Date.now()`, zero random IDs, zero input mutation.
 */

import { createHash } from 'node:crypto';

import type { ProductId } from '../../../../src/shared/catalogue.ts';
import type { BatchId } from '../../../../src/shared/batchInventory.ts';
import {
  StockMovementDirection,
  type InventoryTransactionId,
  type StockMovementId,
} from '../../../../src/shared/inventory.ts';
import {
  ALLOWED_RESERVATION_TRANSITIONS,
  ReservationAllocationStatus,
  ReservationStatus,
  TERMINAL_RESERVATION_STATUSES,
  validateReservationAllocations,
  validateReservationIdentity,
  validateReservationQuantity,
  type ReservationEventId,
  type ReservationEventRecord,
  type ReservationId,
  type ReservationOperationIntent,
  type ReservationRecord,
} from '../../../../src/shared/inventoryReservation.ts';
import type { TenantId } from '../../../../src/shared/security.ts';
import type { ReservationLedgerLinkRecord } from './reservationLedgerCoordinator.ts';
import type { ReservationRepository } from './reservationRepository.ts';
import type { StockLedgerRepository } from './repository.ts';

export type ReliabilityStatus =
  | 'CONSISTENT'
  | 'INCONSISTENT'
  | 'UNVERIFIABLE'
  | 'CONFLICT'
  | 'BLOCKED';

export type ReliabilityDomain =
  | 'reservation'
  | 'history'
  | 'idempotency'
  | 'ledger'
  | 'coordination';

export type ReliabilityEvidenceSource =
  | 'reservation_repository'
  | 'transition_history'
  | 'idempotency_record'
  | 'stock_ledger_repository'
  | 'coordinator_link'
  | 'authoritative_ledger_lookup'
  | 'architecture_capability';

export type ReliabilityFindingCode =
  // Reservation evidence
  | 'RESERVATION_MISSING'
  | 'INVALID_LIFECYCLE_STATE'
  | 'INVALID_RECORD_VERSION'
  | 'SCOPE_MISMATCH'
  | 'INVALID_ALLOCATION_IDENTITY'
  | 'DUPLICATE_ALLOCATION_REFERENCE'
  | 'INVALID_QUANTITY_INVARIANT'
  | 'NEGATIVE_REMAINING_QUANTITY'
  | 'QUANTITY_UNVERIFIABLE'
  // History evidence
  | 'HISTORY_UNAVAILABLE'
  | 'HISTORY_MISSING_TRANSITIONS'
  | 'HISTORY_VERSION_MISMATCH'
  | 'HISTORY_CONFLICTING_STATE_LINK'
  | 'HISTORY_ILLEGAL_TRANSITION'
  | 'HISTORY_DUPLICATE_EVENT_ID'
  | 'HISTORY_DUPLICATE_IDEMPOTENCY_KEY'
  | 'HISTORY_OWNERSHIP_MISMATCH'
  | 'UNSUPPORTED_ACTIVATION_EVENT'
  // Idempotency evidence
  | 'IDEMPOTENCY_VERIFIED'
  | 'IDEMPOTENCY_REPLAY_VERIFIED'
  | 'IDEMPOTENCY_PAYLOAD_CONFLICT'
  | 'IDEMPOTENCY_DUPLICATE_IDENTITY_CONFLICT'
  | 'IDEMPOTENCY_EVIDENCE_MISSING'
  | 'IDEMPOTENCY_FINGERPRINT_CONFLICT'
  // Ledger evidence
  | 'LEDGER_POSTING_VERIFIED'
  | 'LEDGER_POSTING_REJECTED'
  | 'LEDGER_POSTING_ABSENT_AUTHORITATIVE'
  | 'LEDGER_POSTING_OUTCOME_UNKNOWN'
  | 'LEDGER_DUPLICATE_POSTING_IDENTITY'
  | 'LEDGER_CONFLICTING_MOVEMENT_REF'
  | 'LEDGER_EVIDENCE_UNAVAILABLE'
  | 'LEDGER_LOOKUP_INCOMPLETE'
  // Coordination evidence
  | 'ATOMIC_TRANSACTION_UNAVAILABLE'
  | 'COORDINATION_CONSISTENT'
  | 'LEDGER_POSTED_RESERVATION_UNSYNCED'
  | 'RESERVATION_PERSISTENCE_CONFLICT_AFTER_POSTING'
  | 'RECOVERY_EVIDENCE_INSUFFICIENT';

export interface ReliabilityFinding {
  readonly findingId: string;
  readonly domain: ReliabilityDomain;
  readonly status: ReliabilityStatus;
  readonly code: ReliabilityFindingCode;
  readonly invariant: string;
  readonly reason: string;
  readonly evidenceSource: ReliabilityEvidenceSource;
  readonly tenantId: TenantId;
  readonly reservationId: ReservationId;
  readonly productId: ProductId | null;
  readonly batchIds: readonly BatchId[];
  readonly reservationVersion: number | null;
  readonly ledgerTransactionId: InventoryTransactionId | null;
  readonly movementIds: readonly StockMovementId[];
  readonly historyEventIds: readonly ReservationEventId[];
  readonly exactQuantities: Readonly<Record<string, string>>;
}

export type RecoveryDecisionAction =
  | 'no_recovery_required'
  | 'safe_retry_read_only_verification'
  | 'requires_authoritative_ledger_lookup'
  | 'requires_manual_reconciliation'
  | 'blocked_atomicity_unavailable'
  | 'unverifiable_missing_evidence'
  | 'investigate_conflicting_evidence';

export interface RecoveryDecision {
  readonly action: RecoveryDecisionAction;
  readonly reason: string;
  readonly requiredEvidence: readonly string[];
  readonly availableEvidence: readonly string[];
  readonly automaticRecoverySafe: false;
  readonly whyAutomaticRecoveryUnsafe: string;
  readonly mutationPermitted: false;
  readonly stockMovementPosted: false;
  readonly reservationMutated: false;
}

export type AuthoritativeLedgerLookupOutcome =
  | {
      readonly status: 'found';
      readonly complete: true;
      readonly transactionId: InventoryTransactionId;
    }
  | {
      readonly status: 'absent';
      readonly complete: true;
    }
  | {
      readonly status: 'rejected';
      readonly complete: true;
      readonly rejectionCode: string;
      readonly reason: string;
    }
  | {
      readonly status: 'incomplete';
      readonly complete: false;
      readonly reason: string;
    }
  | {
      readonly status: 'unavailable';
      readonly complete: false;
      readonly reason: string;
    };

export interface IdempotencyCheckClaim {
  readonly operation: ReservationOperationIntent;
  readonly idempotencyKey: string;
  readonly requestHash: string;
  readonly canonicalRequestDigest: string;
}

export interface ReconcileReservationInput {
  readonly tenantId: TenantId;
  readonly reservationId: ReservationId;
  /** Strictly read-only subset of `ReservationRepository`. */
  readonly reservationRepository: Pick<
    ReservationRepository,
    'getCommitmentById' | 'getTransitionHistory' | 'getTransitionByIdempotencyKey'
  >;
  /** Strictly read-only subset of `StockLedgerRepository`. */
  readonly stockLedgerRepository?: Pick<
    StockLedgerRepository,
    | 'getPostedTransactionById'
    | 'getPostedMovementsByTransactionId'
    | 'getBatchLegsByTransactionId'
  > | null;
  /** Optional coordinator link record (treated strictly as non-authoritative claim!). */
  readonly ledgerLink?: ReservationLedgerLinkRecord | null;
  /** Optional authoritative external lookup result for unknown/absent/rejected outcomes. */
  readonly authoritativeLedgerLookup?: AuthoritativeLedgerLookupOutcome | null;
  /** Optional idempotency verification claim. */
  readonly idempotencyCheck?: IdempotencyCheckClaim | null;
  /**
   * Optional explicit flag indicating whether a verified shared ACID DB
   * transaction exists. Defaults strictly to `false`.
   */
  readonly atomicTransactionAvailable?: boolean;
}

export interface ReservationReconciliationReport {
  readonly tenantId: TenantId;
  readonly reservationId: ReservationId;
  readonly overallStatus: ReliabilityStatus;
  readonly productionCommitmentStatus: 'BLOCKED' | 'ALLOWED';
  readonly productionCommitmentAllowed: false;
  readonly findings: readonly ReliabilityFinding[];
  readonly recoveryDecision: RecoveryDecision;
  readonly mutationPerformed: false;
  readonly stockMovementPosted: false;
  readonly silentRepairPerformed: false;
}

const VALID_RESERVATION_STATUSES = new Set<string>(Object.values(ReservationStatus));
const SHA256_HEX_PATTERN = /^[a-f0-9]{64}$/;

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function makeFinding(params: Omit<ReliabilityFinding, 'findingId'>): ReliabilityFinding {
  const sortedBatches = [...new Set(params.batchIds)].sort(compareStrings);
  const sortedMovements = [...new Set(params.movementIds)].sort(compareStrings);
  const sortedEvents = [...new Set(params.historyEventIds)].sort(compareStrings);
  const qtyEntries = Object.entries(params.exactQuantities).sort(([a], [b]) =>
    compareStrings(a, b),
  );
  const sortedQuantities: Record<string, string> = {};
  for (const [k, v] of qtyEntries) sortedQuantities[k] = v;

  const digest = createHash('sha256')
    .update(
      JSON.stringify([
        params.domain,
        params.status,
        params.code,
        params.invariant,
        params.evidenceSource,
        params.tenantId,
        params.reservationId,
        params.productId,
        sortedBatches,
        params.reservationVersion,
        params.ledgerTransactionId,
        sortedMovements,
        sortedEvents,
        sortedQuantities,
        params.reason,
      ]),
    )
    .digest('hex');

  return Object.freeze({
    findingId: `f-${digest.slice(0, 16)}`,
    domain: params.domain,
    status: params.status,
    code: params.code,
    invariant: params.invariant,
    reason: params.reason,
    evidenceSource: params.evidenceSource,
    tenantId: params.tenantId,
    reservationId: params.reservationId,
    productId: params.productId,
    batchIds: Object.freeze(sortedBatches),
    reservationVersion: params.reservationVersion,
    ledgerTransactionId: params.ledgerTransactionId,
    movementIds: Object.freeze(sortedMovements),
    historyEventIds: Object.freeze(sortedEvents),
    exactQuantities: Object.freeze(sortedQuantities),
  });
}

function sortFindings(findings: readonly ReliabilityFinding[]): readonly ReliabilityFinding[] {
  const statusRank: Record<ReliabilityStatus, number> = {
    INCONSISTENT: 0,
    CONFLICT: 1,
    UNVERIFIABLE: 2,
    BLOCKED: 3,
    CONSISTENT: 4,
  };
  return Object.freeze(
    [...findings].sort((a, b) => {
      const s = statusRank[a.status] - statusRank[b.status];
      if (s !== 0) return s;
      const d = compareStrings(a.domain, b.domain);
      if (d !== 0) return d;
      const c = compareStrings(a.code, b.code);
      if (c !== 0) return c;
      return compareStrings(a.findingId, b.findingId);
    }),
  );
}

function rollupStatus(findings: readonly ReliabilityFinding[]): ReliabilityStatus {
  if (findings.some((f) => f.status === 'INCONSISTENT')) return 'INCONSISTENT';
  if (findings.some((f) => f.status === 'CONFLICT')) return 'CONFLICT';
  if (findings.some((f) => f.status === 'UNVERIFIABLE')) return 'UNVERIFIABLE';
  if (findings.some((f) => f.status === 'BLOCKED')) return 'BLOCKED';
  return 'CONSISTENT';
}

function checkReservationAndQuantities(
  tenantId: TenantId,
  reservationId: ReservationId,
  reservation: ReservationRecord,
  findings: ReliabilityFinding[],
): { validForLedgerCheck: boolean; productId: ProductId | null; batchIds: BatchId[] } {
  const idRes = validateReservationIdentity(reservation.identity);
  if (!idRes.valid) {
    findings.push(
      makeFinding({
        domain: 'reservation',
        status: 'INCONSISTENT',
        code: 'SCOPE_MISMATCH',
        invariant: 'reservation.identity_valid',
        reason: idRes.message,
        evidenceSource: 'reservation_repository',
        tenantId,
        reservationId,
        productId: null,
        batchIds: [],
        reservationVersion: reservation.lifecycle?.version ?? null,
        ledgerTransactionId: null,
        movementIds: [],
        historyEventIds: [],
        exactQuantities: {},
      }),
    );
    return { validForLedgerCheck: false, productId: null, batchIds: [] };
  }

  const identity = idRes.value;
  if (identity.tenantId !== tenantId || identity.id !== reservationId) {
    findings.push(
      makeFinding({
        domain: 'reservation',
        status: 'INCONSISTENT',
        code: 'SCOPE_MISMATCH',
        invariant: 'reservation.tenant_and_id_match',
        reason: 'Stored reservation identity does not match requested tenantId or reservationId.',
        evidenceSource: 'reservation_repository',
        tenantId,
        reservationId,
        productId: identity.productId,
        batchIds: [],
        reservationVersion: reservation.lifecycle?.version ?? null,
        ledgerTransactionId: null,
        movementIds: [],
        historyEventIds: [],
        exactQuantities: {},
      }),
    );
    return { validForLedgerCheck: false, productId: identity.productId, batchIds: [] };
  }

  const lc = reservation.lifecycle;
  if (!VALID_RESERVATION_STATUSES.has(lc.status)) {
    findings.push(
      makeFinding({
        domain: 'reservation',
        status: 'INCONSISTENT',
        code: 'INVALID_LIFECYCLE_STATE',
        invariant: 'reservation.lifecycle_status_valid',
        reason: `Invalid reservation lifecycle status "${String(lc.status)}".`,
        evidenceSource: 'reservation_repository',
        tenantId,
        reservationId,
        productId: identity.productId,
        batchIds: [],
        reservationVersion: lc.version,
        ledgerTransactionId: null,
        movementIds: [],
        historyEventIds: [],
        exactQuantities: {},
      }),
    );
  }
  if (!Number.isSafeInteger(lc.version) || lc.version < 1) {
    findings.push(
      makeFinding({
        domain: 'reservation',
        status: 'INCONSISTENT',
        code: 'INVALID_RECORD_VERSION',
        invariant: 'reservation.version_positive_integer',
        reason: `Invalid reservation version "${String(lc.version)}".`,
        evidenceSource: 'reservation_repository',
        tenantId,
        reservationId,
        productId: identity.productId,
        batchIds: [],
        reservationVersion: typeof lc.version === 'number' ? lc.version : null,
        ledgerTransactionId: null,
        movementIds: [],
        historyEventIds: [],
        exactQuantities: {},
      }),
    );
  }

  const allocsRes = validateReservationAllocations(identity, reservation.allocations);
  const rawBatchIds = Array.isArray(reservation.allocations)
    ? reservation.allocations.map((a) => a.identity?.batchId).filter(Boolean)
    : [];

  if (!allocsRes.valid) {
    const code: ReliabilityFindingCode =
      allocsRes.code === 'RESERVATION_DUPLICATE_ALLOCATION' ||
      allocsRes.code === 'RESERVATION_CONFLICTING_ALLOCATION'
        ? 'DUPLICATE_ALLOCATION_REFERENCE'
        : allocsRes.code === 'RESERVATION_TENANT_MISMATCH' ||
            allocsRes.code === 'RESERVATION_PRODUCT_MISMATCH' ||
            allocsRes.code === 'RESERVATION_BASE_UNIT_MISMATCH'
          ? 'SCOPE_MISMATCH'
          : allocsRes.code === 'RESERVATION_QUANTITY_INVALID' ||
              allocsRes.code === 'RESERVATION_QUANTITY_OVERFLOW' ||
              allocsRes.code === 'RESERVATION_QUANTITY_MISMATCH'
            ? 'INVALID_QUANTITY_INVARIANT'
            : 'INVALID_ALLOCATION_IDENTITY';

    findings.push(
      makeFinding({
        domain: 'reservation',
        status: 'INCONSISTENT',
        code,
        invariant: 'reservation.allocations_valid',
        reason: allocsRes.message,
        evidenceSource: 'reservation_repository',
        tenantId,
        reservationId,
        productId: identity.productId,
        batchIds: rawBatchIds,
        reservationVersion: lc.version,
        ledgerTransactionId: null,
        movementIds: [],
        historyEventIds: [],
        exactQuantities: {},
      }),
    );
    return { validForLedgerCheck: false, productId: identity.productId, batchIds: rawBatchIds };
  }

  const reqQ = validateReservationQuantity(lc.requestedQty, { allowZero: false, fieldName: 'requestedQty' });
  const resQ = validateReservationQuantity(lc.reservedQty, { allowZero: true, fieldName: 'reservedQty' });
  const conQ = validateReservationQuantity(lc.consumedQty, { allowZero: true, fieldName: 'consumedQty' });
  const relQ = validateReservationQuantity(lc.releasedQty, { allowZero: true, fieldName: 'releasedQty' });
  if (!reqQ.valid || !resQ.valid || !conQ.valid || !relQ.valid) {
    const bad = [reqQ, resQ, conQ, relQ].find((r) => !r.valid)!;
    findings.push(
      makeFinding({
        domain: 'reservation',
        status: 'INCONSISTENT',
        code: 'INVALID_QUANTITY_INVARIANT',
        invariant: 'reservation.lifecycle_quantities_valid',
        reason: bad.message,
        evidenceSource: 'reservation_repository',
        tenantId,
        reservationId,
        productId: identity.productId,
        batchIds: rawBatchIds,
        reservationVersion: lc.version,
        ledgerTransactionId: null,
        movementIds: [],
        historyEventIds: [],
        exactQuantities: {
          requestedQty: String(lc.requestedQty),
          reservedQty: String(lc.reservedQty),
          consumedQty: String(lc.consumedQty),
          releasedQty: String(lc.releasedQty),
        },
      }),
    );
    return { validForLedgerCheck: false, productId: identity.productId, batchIds: rawBatchIds };
  }

  const exactQtys = {
    requestedQty: reqQ.value.toString(),
    reservedQty: resQ.value.toString(),
    consumedQty: conQ.value.toString(),
    releasedQty: relQ.value.toString(),
  };

  let sumAllocated = 0n;
  let sumConsumed = 0n;
  let sumReleased = 0n;
  let sumRemaining = 0n;
  for (const alloc of allocsRes.value) {
    const a = BigInt(alloc.allocatedQty);
    const c = BigInt(alloc.consumedQty);
    const r = BigInt(alloc.releasedQty);
    const rem = a - c - r;
    if (rem < 0n) {
      findings.push(
        makeFinding({
          domain: 'reservation',
          status: 'INCONSISTENT',
          code: 'NEGATIVE_REMAINING_QUANTITY',
          invariant: 'allocation.remaining_non_negative',
          reason: `Allocation "${alloc.identity.id}" has negative remaining quantity.`,
          evidenceSource: 'reservation_repository',
          tenantId,
          reservationId,
          productId: identity.productId,
          batchIds: [alloc.identity.batchId],
          reservationVersion: lc.version,
          ledgerTransactionId: null,
          movementIds: [],
          historyEventIds: [],
          exactQuantities: {
            allocatedQty: alloc.allocatedQty,
            consumedQty: alloc.consumedQty,
            releasedQty: alloc.releasedQty,
          },
        }),
      );
    }
    sumAllocated += a;
    sumConsumed += c;
    sumReleased += r;
    sumRemaining += rem;
  }

  if (
    sumAllocated > reqQ.value ||
    conQ.value > sumAllocated ||
    relQ.value > sumAllocated - conQ.value ||
    resQ.value !== sumRemaining ||
    conQ.value !== sumConsumed ||
    relQ.value !== sumReleased ||
    resQ.value + conQ.value + relQ.value !== reqQ.value
  ) {
    findings.push(
      makeFinding({
        domain: 'reservation',
        status: 'INCONSISTENT',
        code: 'INVALID_QUANTITY_INVARIANT',
        invariant: 'reservation.quantity_accounting_exact',
        reason: 'Lifecycle quantities do not reconcile with sum of batch allocations.',
        evidenceSource: 'reservation_repository',
        tenantId,
        reservationId,
        productId: identity.productId,
        batchIds: rawBatchIds,
        reservationVersion: lc.version,
        ledgerTransactionId: null,
        movementIds: [],
        historyEventIds: [],
        exactQuantities: {
          ...exactQtys,
          sumAllocated: sumAllocated.toString(),
          sumConsumed: sumConsumed.toString(),
          sumReleased: sumReleased.toString(),
          sumRemaining: sumRemaining.toString(),
        },
      }),
    );
  }

  if (TERMINAL_RESERVATION_STATUSES.has(lc.status)) {
    const activeLeft = allocsRes.value.some((a) => a.status === ReservationAllocationStatus.Active);
    if (resQ.value !== 0n || activeLeft) {
      findings.push(
        makeFinding({
          domain: 'reservation',
          status: 'INCONSISTENT',
          code: 'INVALID_LIFECYCLE_STATE',
          invariant: 'reservation.terminal_has_zero_remaining',
          reason: `Terminal reservation (${lc.status}) still holds non-zero reservedQty or active allocations.`,
          evidenceSource: 'reservation_repository',
          tenantId,
          reservationId,
          productId: identity.productId,
          batchIds: rawBatchIds,
          reservationVersion: lc.version,
          ledgerTransactionId: null,
          movementIds: [],
          historyEventIds: [],
          exactQuantities: exactQtys,
        }),
      );
    }
  }

  return { validForLedgerCheck: true, productId: identity.productId, batchIds: rawBatchIds };
}

function checkTransitionHistory(
  tenantId: TenantId,
  reservationId: ReservationId,
  reservation: ReservationRecord,
  history: readonly ReservationEventRecord[],
  productId: ProductId | null,
  batchIds: readonly BatchId[],
  findings: ReliabilityFinding[],
): void {
  const version = reservation.lifecycle.version;
  const expectedTransitions = version >= 1 ? version - 1 : 0;

  if (history.length !== expectedTransitions) {
    findings.push(
      makeFinding({
        domain: 'history',
        status: 'INCONSISTENT',
        code: history.length < expectedTransitions ? 'HISTORY_MISSING_TRANSITIONS' : 'HISTORY_VERSION_MISMATCH',
        invariant: 'history.count_equals_version_minus_one',
        reason: `Expected ${expectedTransitions} transition event(s) for version ${version}, found ${history.length}.`,
        evidenceSource: 'transition_history',
        tenantId,
        reservationId,
        productId,
        batchIds,
        reservationVersion: version,
        ledgerTransactionId: null,
        movementIds: [],
        historyEventIds: history.map((e) => e.id),
        exactQuantities: {},
      }),
    );
  }

  const seenEventIds = new Set<string>();
  const seenKeys = new Set<string>();
  let expectedFrom: ReservationStatus = ReservationStatus.Active;

  for (let i = 0; i < history.length; i += 1) {
    const evt = history[i];
    if (evt.tenantId !== tenantId || evt.reservationId !== reservationId) {
      findings.push(
        makeFinding({
          domain: 'history',
          status: 'INCONSISTENT',
          code: 'HISTORY_OWNERSHIP_MISMATCH',
          invariant: 'history.event_ownership_matches',
          reason: `Transition event "${evt.id}" tenantId or reservationId does not match scope.`,
          evidenceSource: 'transition_history',
          tenantId,
          reservationId,
          productId,
          batchIds,
          reservationVersion: version,
          ledgerTransactionId: null,
          movementIds: [],
          historyEventIds: [evt.id],
          exactQuantities: {},
        }),
      );
    }

    if (seenEventIds.has(evt.id)) {
      findings.push(
        makeFinding({
          domain: 'history',
          status: 'CONFLICT',
          code: 'HISTORY_DUPLICATE_EVENT_ID',
          invariant: 'history.event_id_unique',
          reason: `Duplicate transition event ID "${evt.id}" in history.`,
          evidenceSource: 'transition_history',
          tenantId,
          reservationId,
          productId,
          batchIds,
          reservationVersion: version,
          ledgerTransactionId: null,
          movementIds: [],
          historyEventIds: [evt.id],
          exactQuantities: {},
        }),
      );
    }
    seenEventIds.add(evt.id);

    if (seenKeys.has(evt.idempotencyKey)) {
      findings.push(
        makeFinding({
          domain: 'history',
          status: 'CONFLICT',
          code: 'HISTORY_DUPLICATE_IDEMPOTENCY_KEY',
          invariant: 'history.idempotency_key_unique',
          reason: `Duplicate transition idempotencyKey "${evt.idempotencyKey}" in history.`,
          evidenceSource: 'transition_history',
          tenantId,
          reservationId,
          productId,
          batchIds,
          reservationVersion: version,
          ledgerTransactionId: null,
          movementIds: [],
          historyEventIds: [evt.id],
          exactQuantities: {},
        }),
      );
    }
    seenKeys.add(evt.idempotencyKey);

    if (evt.fromStatus === null) {
      findings.push(
        makeFinding({
          domain: 'history',
          status: 'INCONSISTENT',
          code: 'UNSUPPORTED_ACTIVATION_EVENT',
          invariant: 'history.no_unsupported_pre_active_transition',
          reason: `Event "${evt.id}" records null fromStatus; P3.5.2 defines no pre-Active state.`,
          evidenceSource: 'transition_history',
          tenantId,
          reservationId,
          productId,
          batchIds,
          reservationVersion: version,
          ledgerTransactionId: null,
          movementIds: [],
          historyEventIds: [evt.id],
          exactQuantities: {},
        }),
      );
    } else if (evt.fromStatus !== expectedFrom) {
      findings.push(
        makeFinding({
          domain: 'history',
          status: 'INCONSISTENT',
          code: 'HISTORY_CONFLICTING_STATE_LINK',
          invariant: 'history.contiguous_state_chain',
          reason: `Event "${evt.id}" starts from "${evt.fromStatus}", expected "${expectedFrom}".`,
          evidenceSource: 'transition_history',
          tenantId,
          reservationId,
          productId,
          batchIds,
          reservationVersion: version,
          ledgerTransactionId: null,
          movementIds: [],
          historyEventIds: [evt.id],
          exactQuantities: {},
        }),
      );
    }

    const legal = ALLOWED_RESERVATION_TRANSITIONS.some(
      (rule) => rule.from === evt.fromStatus && rule.to === evt.toStatus,
    );
    if (evt.fromStatus !== null && !legal) {
      findings.push(
        makeFinding({
          domain: 'history',
          status: 'INCONSISTENT',
          code: 'HISTORY_ILLEGAL_TRANSITION',
          invariant: 'history.transition_in_matrix',
          reason: `Event "${evt.id}" records illegal transition "${evt.fromStatus}" -> "${evt.toStatus}".`,
          evidenceSource: 'transition_history',
          tenantId,
          reservationId,
          productId,
          batchIds,
          reservationVersion: version,
          ledgerTransactionId: null,
          movementIds: [],
          historyEventIds: [evt.id],
          exactQuantities: {},
        }),
      );
    }
    expectedFrom = evt.toStatus;
  }

  if (history.length > 0 && expectedFrom !== reservation.lifecycle.status) {
    findings.push(
      makeFinding({
        domain: 'history',
        status: 'INCONSISTENT',
        code: 'HISTORY_CONFLICTING_STATE_LINK',
        invariant: 'history.tail_matches_current_status',
        reason: `Final history state "${expectedFrom}" does not match current reservation status "${reservation.lifecycle.status}".`,
        evidenceSource: 'transition_history',
        tenantId,
        reservationId,
        productId,
        batchIds,
        reservationVersion: version,
        ledgerTransactionId: null,
        movementIds: [],
        historyEventIds: [history[history.length - 1].id],
        exactQuantities: {},
      }),
    );
  }
}

function decideRecovery(
  findings: readonly ReliabilityFinding[],
  atomicTransactionAvailable: boolean,
): RecoveryDecision {
  const availableEvidence: string[] = [];
  const requiredEvidence: string[] = [];

  for (const f of findings) {
    if (f.status === 'CONSISTENT') availableEvidence.push(`${f.evidenceSource}:${f.code}`);
  }
  const hasConflict = findings.some((f) => f.status === 'CONFLICT');
  const hasInconsistent = findings.some((f) => f.status === 'INCONSISTENT');
  const hasUnsynced = findings.some((f) => f.code === 'LEDGER_POSTED_RESERVATION_UNSYNCED');
  const hasPersistenceConflict = findings.some(
    (f) => f.code === 'RESERVATION_PERSISTENCE_CONFLICT_AFTER_POSTING',
  );
  const hasUnknownPosting = findings.some((f) => f.code === 'LEDGER_POSTING_OUTCOME_UNKNOWN');
  const hasUnavailableLedger = findings.some(
    (f) => f.code === 'LEDGER_EVIDENCE_UNAVAILABLE' || f.code === 'LEDGER_LOOKUP_INCOMPLETE',
  );
  const hasUnverifiable = findings.some((f) => f.status === 'UNVERIFIABLE');

  if (hasConflict) {
    requiredEvidence.push('Human audit of conflicting idempotency/identity/movement records');
    return Object.freeze({
      action: 'investigate_conflicting_evidence',
      reason: 'Conflicting evidence detected across idempotency, history, or ledger records.',
      requiredEvidence: Object.freeze(requiredEvidence),
      availableEvidence: Object.freeze(availableEvidence),
      automaticRecoverySafe: false,
      whyAutomaticRecoveryUnsafe:
        'Automatic retry or mutation could overwrite conflicting records or duplicate stock movements.',
      mutationPermitted: false,
      stockMovementPosted: false,
      reservationMutated: false,
    });
  }

  if (hasUnsynced || hasPersistenceConflict) {
    requiredEvidence.push(
      'Verified ledger posting transaction + movements',
      'Transaction-aware/manual reconciliation of reservation state without reposting stock',
    );
    return Object.freeze({
      action: 'requires_manual_reconciliation',
      reason:
        'Canonical ledger posting succeeded while reservation state is unsynchronized or hit a persistence conflict.',
      requiredEvidence: Object.freeze(requiredEvidence),
      availableEvidence: Object.freeze(availableEvidence),
      automaticRecoverySafe: false,
      whyAutomaticRecoveryUnsafe:
        'Shared ACID transaction support is unavailable; automatic reposting risks duplicate stock deductions.',
      mutationPermitted: false,
      stockMovementPosted: false,
      reservationMutated: false,
    });
  }

  if (hasInconsistent) {
    requiredEvidence.push('Full reservation, history, and canonical ledger audit');
    return Object.freeze({
      action: 'investigate_conflicting_evidence',
      reason: 'One or more structural, quantity, or history invariants failed.',
      requiredEvidence: Object.freeze(requiredEvidence),
      availableEvidence: Object.freeze(availableEvidence),
      automaticRecoverySafe: false,
      whyAutomaticRecoveryUnsafe: 'Silent repair is prohibited when domain invariants are violated.',
      mutationPermitted: false,
      stockMovementPosted: false,
      reservationMutated: false,
    });
  }

  if (hasUnknownPosting || hasUnavailableLedger) {
    requiredEvidence.push(
      'Authoritative StockLedgerRepository lookup proving posting presence or absence by idempotency key',
    );
    return Object.freeze({
      action: 'requires_authoritative_ledger_lookup',
      reason: 'Ledger posting outcome cannot be proven from currently available read interfaces.',
      requiredEvidence: Object.freeze(requiredEvidence),
      availableEvidence: Object.freeze(availableEvidence),
      automaticRecoverySafe: false,
      whyAutomaticRecoveryUnsafe:
        'Retrying postIssue without authoritative absence proof risks duplicate inventory deductions.',
      mutationPermitted: false,
      stockMovementPosted: false,
      reservationMutated: false,
    });
  }

  if (hasUnverifiable) {
    requiredEvidence.push('Complete missing reservation, history, or idempotency evidence');
    return Object.freeze({
      action: 'unverifiable_missing_evidence',
      reason: 'Required evidence is missing; reconciliation cannot be marked complete.',
      requiredEvidence: Object.freeze(requiredEvidence),
      availableEvidence: Object.freeze(availableEvidence),
      automaticRecoverySafe: false,
      whyAutomaticRecoveryUnsafe: 'Missing evidence must never be treated as proof of consistency.',
      mutationPermitted: false,
      stockMovementPosted: false,
      reservationMutated: false,
    });
  }

  if (!atomicTransactionAvailable) {
    requiredEvidence.push(
      'Shared PostgreSQL ACID transaction spanning inventory ledger and reservations',
    );
    return Object.freeze({
      action: 'blocked_atomicity_unavailable',
      reason:
        'All available evidence is consistent, but production commitment remains blocked pending shared ACID transaction support.',
      requiredEvidence: Object.freeze(requiredEvidence),
      availableEvidence: Object.freeze(availableEvidence),
      automaticRecoverySafe: false,
      whyAutomaticRecoveryUnsafe:
        'Cross-repository writes cannot commit atomically without database transaction support.',
      mutationPermitted: false,
      stockMovementPosted: false,
      reservationMutated: false,
    });
  }

  return Object.freeze({
    action: 'no_recovery_required',
    reason: 'All reservation, history, idempotency, and ledger evidence agree.',
    requiredEvidence: Object.freeze([]),
    availableEvidence: Object.freeze(availableEvidence),
    automaticRecoverySafe: false,
    whyAutomaticRecoveryUnsafe: 'Read-only diagnostic engine never authorizes automatic mutation.',
    mutationPermitted: false,
    stockMovementPosted: false,
    reservationMutated: false,
  });
}

/**
 * Deterministic, read-only reconciliation spanning reservation records,
 * append-only transition history, idempotency metadata, coordinator links,
 * and authoritative `StockLedgerRepository` read evidence.
 */
export async function reconcileReservationReliability(
  input: ReconcileReservationInput,
): Promise<ReservationReconciliationReport> {
  const findings: ReliabilityFinding[] = [];
  const atomicTransactionAvailable = input.atomicTransactionAvailable ?? false;
  const { tenantId, reservationId } = input;

  if (!atomicTransactionAvailable) {
    findings.push(
      makeFinding({
        domain: 'coordination',
        status: 'BLOCKED',
        code: 'ATOMIC_TRANSACTION_UNAVAILABLE',
        invariant: 'coordination.shared_acid_transaction_required',
        reason:
          'Shared PostgreSQL ACID transaction spanning StockLedgerRepository and ReservationRepository is unavailable.',
        evidenceSource: 'architecture_capability',
        tenantId,
        reservationId,
        productId: null,
        batchIds: [],
        reservationVersion: null,
        ledgerTransactionId: null,
        movementIds: [],
        historyEventIds: [],
        exactQuantities: {},
      }),
    );
  }

  // 1. Load reservation record strictly within tenant scope.
  const resLookup = await input.reservationRepository.getCommitmentById(tenantId, reservationId);
  if (!resLookup.ok) {
    findings.push(
      makeFinding({
        domain: 'reservation',
        status: resLookup.status === 'not_found' ? 'UNVERIFIABLE' : 'INCONSISTENT',
        code: 'RESERVATION_MISSING',
        invariant: 'reservation.exists_in_tenant_scope',
        reason: resLookup.message,
        evidenceSource: 'reservation_repository',
        tenantId,
        reservationId,
        productId: null,
        batchIds: [],
        reservationVersion: null,
        ledgerTransactionId: null,
        movementIds: [],
        historyEventIds: [],
        exactQuantities: {},
      }),
    );
    const sorted = sortFindings(findings);
    return Object.freeze({
      tenantId,
      reservationId,
      overallStatus: rollupStatus(sorted),
      productionCommitmentStatus: 'BLOCKED',
      productionCommitmentAllowed: false,
      findings: sorted,
      recoveryDecision: decideRecovery(sorted, atomicTransactionAvailable),
      mutationPerformed: false,
      stockMovementPosted: false,
      silentRepairPerformed: false,
    });
  }

  const reservation = resLookup.data.reservation;
  const { productId, batchIds } = checkReservationAndQuantities(
    tenantId,
    reservationId,
    reservation,
    findings,
  );
  const version = reservation.lifecycle.version;

  // 2. Load & verify append-only transition history.
  const histLookup = await input.reservationRepository.getTransitionHistory(tenantId, reservationId);
  if (!histLookup.ok) {
    findings.push(
      makeFinding({
        domain: 'history',
        status: 'UNVERIFIABLE',
        code: 'HISTORY_UNAVAILABLE',
        invariant: 'history.readable_in_tenant_scope',
        reason: histLookup.message,
        evidenceSource: 'transition_history',
        tenantId,
        reservationId,
        productId,
        batchIds,
        reservationVersion: version,
        ledgerTransactionId: null,
        movementIds: [],
        historyEventIds: [],
        exactQuantities: {},
      }),
    );
  } else {
    checkTransitionHistory(tenantId, reservationId, reservation, histLookup.data, productId, batchIds, findings);
  }

  // 3. Optional idempotency verification against authoritative stored transition record.
  if (input.idempotencyCheck) {
    const claim = input.idempotencyCheck;
    if (!SHA256_HEX_PATTERN.test(claim.requestHash) || !SHA256_HEX_PATTERN.test(claim.canonicalRequestDigest)) {
      findings.push(
        makeFinding({
          domain: 'idempotency',
          status: 'CONFLICT',
          code: 'IDEMPOTENCY_FINGERPRINT_CONFLICT',
          invariant: 'idempotency.sha256_fingerprint_valid',
          reason: 'Supplied idempotency requestHash or canonicalRequestDigest is malformed.',
          evidenceSource: 'idempotency_record',
          tenantId,
          reservationId,
          productId,
          batchIds,
          reservationVersion: version,
          ledgerTransactionId: null,
          movementIds: [],
          historyEventIds: [],
          exactQuantities: {},
        }),
      );
    } else {
      const idemRes = await input.reservationRepository.getTransitionByIdempotencyKey(
        tenantId,
        claim.operation,
        claim.idempotencyKey,
      );
      if (!idemRes.ok) {
        findings.push(
          makeFinding({
            domain: 'idempotency',
            status: 'UNVERIFIABLE',
            code: 'IDEMPOTENCY_EVIDENCE_MISSING',
            invariant: 'idempotency.record_present',
            reason: `No transition idempotency record found for key "${claim.idempotencyKey}".`,
            evidenceSource: 'idempotency_record',
            tenantId,
            reservationId,
            productId,
            batchIds,
            reservationVersion: version,
            ledgerTransactionId: null,
            movementIds: [],
            historyEventIds: [],
            exactQuantities: {},
          }),
        );
      } else if (idemRes.data.record.reservation.identity.id !== reservationId) {
        findings.push(
          makeFinding({
            domain: 'idempotency',
            status: 'CONFLICT',
            code: 'IDEMPOTENCY_DUPLICATE_IDENTITY_CONFLICT',
            invariant: 'idempotency.bound_to_same_reservation',
            reason: `Idempotency key "${claim.idempotencyKey}" belongs to a different reservation.`,
            evidenceSource: 'idempotency_record',
            tenantId,
            reservationId,
            productId,
            batchIds,
            reservationVersion: version,
            ledgerTransactionId: null,
            movementIds: [],
            historyEventIds: [idemRes.data.event.id],
            exactQuantities: {},
          }),
        );
      } else if (
        idemRes.data.idempotency.requestHash !== claim.requestHash ||
        idemRes.data.canonicalRequestDigest !== claim.canonicalRequestDigest
      ) {
        findings.push(
          makeFinding({
            domain: 'idempotency',
            status: 'CONFLICT',
            code: 'IDEMPOTENCY_PAYLOAD_CONFLICT',
            invariant: 'idempotency.canonical_payload_matches',
            reason: `Idempotency key "${claim.idempotencyKey}" matches a different requestHash or canonical payload.`,
            evidenceSource: 'idempotency_record',
            tenantId,
            reservationId,
            productId,
            batchIds,
            reservationVersion: version,
            ledgerTransactionId: null,
            movementIds: [],
            historyEventIds: [idemRes.data.event.id],
            exactQuantities: {},
          }),
        );
      } else {
        findings.push(
          makeFinding({
            domain: 'idempotency',
            status: 'CONSISTENT',
            code: 'IDEMPOTENCY_REPLAY_VERIFIED',
            invariant: 'idempotency.canonical_payload_matches',
            reason: `Idempotency key "${claim.idempotencyKey}" matches stored canonical payload and fingerprint.`,
            evidenceSource: 'idempotency_record',
            tenantId,
            reservationId,
            productId,
            batchIds,
            reservationVersion: version,
            ledgerTransactionId: null,
            movementIds: [],
            historyEventIds: [idemRes.data.event.id],
            exactQuantities: {},
          }),
        );
      }
    }
  }

  // 4. Authoritative ledger evidence verification (NEVER trust coordinator link alone!).
  const link = input.ledgerLink ?? null;
  const authLookup = input.authoritativeLedgerLookup ?? null;
  let linkScopeValid = true;
  if (link && (link.tenantId !== tenantId || link.reservationId !== reservationId)) {
    linkScopeValid = false;
    findings.push(
      makeFinding({
        domain: 'coordination',
        status: 'CONFLICT',
        code: 'SCOPE_MISMATCH',
        invariant: 'coordinator_link.tenant_and_reservation_match',
        reason: 'Supplied coordinator link tenantId or reservationId does not match requested scope.',
        evidenceSource: 'coordinator_link',
        tenantId,
        reservationId,
        productId,
        batchIds,
        reservationVersion: version,
        ledgerTransactionId: link.ledgerTransactionId,
        movementIds: [...link.movementIds],
        historyEventIds: [],
        exactQuantities: { linkConsumeQty: link.consumeQty },
      }),
    );
  }

  const candidateTxId =
    authLookup?.status === 'found'
      ? authLookup.transactionId
      : linkScopeValid
        ? link?.ledgerTransactionId ?? null
        : null;

  if (authLookup) {
    if (authLookup.status === 'rejected') {
      findings.push(
        makeFinding({
          domain: 'ledger',
          status: 'CONSISTENT',
          code: 'LEDGER_POSTING_REJECTED',
          invariant: 'ledger.authoritative_rejection_confirmed',
          reason: `Authoritative ledger lookup confirmed rejection (${authLookup.rejectionCode}): ${authLookup.reason}`,
          evidenceSource: 'authoritative_ledger_lookup',
          tenantId,
          reservationId,
          productId,
          batchIds,
          reservationVersion: version,
          ledgerTransactionId: null,
          movementIds: [],
          historyEventIds: [],
          exactQuantities: {},
        }),
      );
    } else if (authLookup.status === 'absent') {
      findings.push(
        makeFinding({
          domain: 'ledger',
          status: 'CONSISTENT',
          code: 'LEDGER_POSTING_ABSENT_AUTHORITATIVE',
          invariant: 'ledger.authoritative_absence_proven',
          reason: 'Authoritative complete ledger lookup confirmed no posting occurred.',
          evidenceSource: 'authoritative_ledger_lookup',
          tenantId,
          reservationId,
          productId,
          batchIds,
          reservationVersion: version,
          ledgerTransactionId: null,
          movementIds: [],
          historyEventIds: [],
          exactQuantities: {},
        }),
      );
    } else if (authLookup.status === 'incomplete') {
      findings.push(
        makeFinding({
          domain: 'ledger',
          status: 'UNVERIFIABLE',
          code: 'LEDGER_LOOKUP_INCOMPLETE',
          invariant: 'ledger.lookup_must_be_complete',
          reason: authLookup.reason,
          evidenceSource: 'authoritative_ledger_lookup',
          tenantId,
          reservationId,
          productId,
          batchIds,
          reservationVersion: version,
          ledgerTransactionId: link?.ledgerTransactionId ?? null,
          movementIds: [],
          historyEventIds: [],
          exactQuantities: {},
        }),
      );
    } else if (authLookup.status === 'unavailable') {
      findings.push(
        makeFinding({
          domain: 'ledger',
          status: 'UNVERIFIABLE',
          code: 'LEDGER_EVIDENCE_UNAVAILABLE',
          invariant: 'ledger.evidence_accessible',
          reason: authLookup.reason,
          evidenceSource: 'authoritative_ledger_lookup',
          tenantId,
          reservationId,
          productId,
          batchIds,
          reservationVersion: version,
          ledgerTransactionId: link?.ledgerTransactionId ?? null,
          movementIds: [],
          historyEventIds: [],
          exactQuantities: {},
        }),
      );
    }
  }

  // (candidateTxId already computed above after coordinator link scope check)

  if (candidateTxId !== null) {
    if (!input.stockLedgerRepository) {
      findings.push(
        makeFinding({
          domain: 'ledger',
          status: 'UNVERIFIABLE',
          code: 'LEDGER_EVIDENCE_UNAVAILABLE',
          invariant: 'ledger.repository_required_for_verification',
          reason: `Cannot verify claimed ledger transaction "${candidateTxId}" without authoritative StockLedgerRepository read access.`,
          evidenceSource: 'stock_ledger_repository',
          tenantId,
          reservationId,
          productId,
          batchIds,
          reservationVersion: version,
          ledgerTransactionId: candidateTxId,
          movementIds: [],
          historyEventIds: [],
          exactQuantities: {},
        }),
      );
    } else {
      const tx = await input.stockLedgerRepository.getPostedTransactionById(tenantId, candidateTxId);
      if (!tx) {
        findings.push(
          makeFinding({
            domain: 'ledger',
            status: 'UNVERIFIABLE',
            code: 'LEDGER_POSTING_OUTCOME_UNKNOWN',
            invariant: 'ledger.transaction_present_when_claimed',
            reason: `Claimed ledger transaction "${candidateTxId}" was not found via getPostedTransactionById; absence by idempotency key is not proven.`,
            evidenceSource: 'stock_ledger_repository',
            tenantId,
            reservationId,
            productId,
            batchIds,
            reservationVersion: version,
            ledgerTransactionId: candidateTxId,
            movementIds: [],
            historyEventIds: [],
            exactQuantities: {},
          }),
        );
      } else {
        const movements = await input.stockLedgerRepository.getPostedMovementsByTransactionId(
          tenantId,
          candidateTxId,
        );
        const batchLegs = await input.stockLedgerRepository.getBatchLegsByTransactionId(
          tenantId,
          candidateTxId,
        );

        const seenMvIds = new Set<string>();
        let outSum = 0n;
        let conflictFound = false;
        for (const mv of movements) {
          if (seenMvIds.has(mv.id)) {
            findings.push(
              makeFinding({
                domain: 'ledger',
                status: 'CONFLICT',
                code: 'LEDGER_DUPLICATE_POSTING_IDENTITY',
                invariant: 'ledger.movement_id_unique',
                reason: `Duplicate movement ID "${mv.id}" returned for transaction "${candidateTxId}".`,
                evidenceSource: 'stock_ledger_repository',
                tenantId,
                reservationId,
                productId,
                batchIds,
                reservationVersion: version,
                ledgerTransactionId: candidateTxId,
                movementIds: [mv.id],
                historyEventIds: [],
                exactQuantities: { quantity: mv.quantity },
              }),
            );
            conflictFound = true;
          }
          seenMvIds.add(mv.id);
          if (
            mv.tenantId !== tenantId ||
            (productId !== null && mv.productId !== productId) ||
            mv.direction !== StockMovementDirection.Out
          ) {
            findings.push(
              makeFinding({
                domain: 'ledger',
                status: 'CONFLICT',
                code: 'LEDGER_CONFLICTING_MOVEMENT_REF',
                invariant: 'ledger.movement_scope_and_direction_match',
                reason: `Movement "${mv.id}" tenant/product/direction does not match reservation consumption.`,
                evidenceSource: 'stock_ledger_repository',
                tenantId,
                reservationId,
                productId,
                batchIds,
                reservationVersion: version,
                ledgerTransactionId: candidateTxId,
                movementIds: [mv.id],
                historyEventIds: [],
                exactQuantities: { quantity: mv.quantity },
              }),
            );
            conflictFound = true;
          }
          outSum += BigInt(mv.quantity);
        }

        if (tx.tenantId !== tenantId) {
          findings.push(
            makeFinding({
              domain: 'ledger',
              status: 'CONFLICT',
              code: 'LEDGER_CONFLICTING_MOVEMENT_REF',
              invariant: 'ledger.transaction_tenant_match',
              reason: `Ledger transaction "${candidateTxId}" tenantId does not match requested tenantId.`,
              evidenceSource: 'stock_ledger_repository',
              tenantId,
              reservationId,
              productId,
              batchIds,
              reservationVersion: version,
              ledgerTransactionId: candidateTxId,
              movementIds: movements.map((m) => m.id),
              historyEventIds: [],
              exactQuantities: { ledgerOutSum: outSum.toString() },
            }),
          );
          conflictFound = true;
        }

        if (
          tx.referenceType !== reservation.identity.referenceType ||
          tx.referenceId !== reservation.identity.referenceId
        ) {
          findings.push(
            makeFinding({
              domain: 'ledger',
              status: 'CONFLICT',
              code: 'LEDGER_CONFLICTING_MOVEMENT_REF',
              invariant: 'ledger.transaction_reference_matches_reservation',
              reason: `Ledger transaction "${candidateTxId}" reference (${String(tx.referenceType)}:${String(tx.referenceId)}) does not match reservation reference (${reservation.identity.referenceType}:${reservation.identity.referenceId}).`,
              evidenceSource: 'stock_ledger_repository',
              tenantId,
              reservationId,
              productId,
              batchIds,
              reservationVersion: version,
              ledgerTransactionId: candidateTxId,
              movementIds: movements.map((m) => m.id),
              historyEventIds: [],
              exactQuantities: { ledgerOutSum: outSum.toString() },
            }),
          );
          conflictFound = true;
        }

        const legQtyByBatch = new Map<string, bigint>();
        for (const leg of batchLegs) {
          if (leg.tenantId !== tenantId || (productId !== null && leg.productId !== productId)) {
            findings.push(
              makeFinding({
                domain: 'ledger',
                status: 'CONFLICT',
                code: 'LEDGER_CONFLICTING_MOVEMENT_REF',
                invariant: 'ledger.batch_leg_scope_match',
                reason: `Batch leg for batch "${leg.batchId}" does not match requested tenantId/productId.`,
                evidenceSource: 'stock_ledger_repository',
                tenantId,
                reservationId,
                productId,
                batchIds: [leg.batchId],
                reservationVersion: version,
                ledgerTransactionId: candidateTxId,
                movementIds: [leg.movementId],
                historyEventIds: [],
                exactQuantities: { legQuantity: leg.quantity },
              }),
            );
            conflictFound = true;
          }
          legQtyByBatch.set(leg.batchId, (legQtyByBatch.get(leg.batchId) ?? 0n) + BigInt(leg.quantity));
        }

        if (link && linkScopeValid) {
          if (BigInt(link.consumeQty) !== outSum) {
            findings.push(
              makeFinding({
                domain: 'ledger',
                status: 'CONFLICT',
                code: 'LEDGER_CONFLICTING_MOVEMENT_REF',
                invariant: 'ledger.movement_total_matches_link',
                reason: `Ledger movement sum (${outSum.toString()}) differs from claimed consumeQty (${link.consumeQty}).`,
                evidenceSource: 'stock_ledger_repository',
                tenantId,
                reservationId,
                productId,
                batchIds: batchLegs.map((l) => l.batchId),
                reservationVersion: version,
                ledgerTransactionId: candidateTxId,
                movementIds: movements.map((m) => m.id),
                historyEventIds: [],
                exactQuantities: { ledgerOutSum: outSum.toString(), linkConsumeQty: link.consumeQty },
              }),
            );
            conflictFound = true;
          }

          if (legQtyByBatch.size !== link.batchAllocations.length) {
            findings.push(
              makeFinding({
                domain: 'ledger',
                status: 'CONFLICT',
                code: 'LEDGER_CONFLICTING_MOVEMENT_REF',
                invariant: 'ledger.batch_legs_match_link',
                reason: `Ledger batch leg count (${legQtyByBatch.size}) differs from claimed link allocation count (${link.batchAllocations.length}).`,
                evidenceSource: 'stock_ledger_repository',
                tenantId,
                reservationId,
                productId,
                batchIds: batchLegs.map((l) => l.batchId),
                reservationVersion: version,
                ledgerTransactionId: candidateTxId,
                movementIds: movements.map((m) => m.id),
                historyEventIds: [],
                exactQuantities: { ledgerOutSum: outSum.toString(), linkConsumeQty: link.consumeQty },
              }),
            );
            conflictFound = true;
          } else {
            for (const alloc of link.batchAllocations) {
              const actualLegQty = legQtyByBatch.get(alloc.batchId);
              if (actualLegQty === undefined || actualLegQty !== BigInt(alloc.quantity)) {
                findings.push(
                  makeFinding({
                    domain: 'ledger',
                    status: 'CONFLICT',
                    code: 'LEDGER_CONFLICTING_MOVEMENT_REF',
                    invariant: 'ledger.batch_leg_qty_matches_link',
                    reason: `Ledger batch leg quantity for "${alloc.batchId}" differs from claimed link allocation (${alloc.quantity}).`,
                    evidenceSource: 'stock_ledger_repository',
                    tenantId,
                    reservationId,
                    productId,
                    batchIds: [alloc.batchId],
                    reservationVersion: version,
                    ledgerTransactionId: candidateTxId,
                    movementIds: movements.map((m) => m.id),
                    historyEventIds: [],
                    exactQuantities: {
                      ledgerBatchQty: actualLegQty?.toString() ?? '0',
                      linkBatchQty: alloc.quantity,
                    },
                  }),
                );
                conflictFound = true;
              }
            }
          }
        }

        if (!conflictFound) {
          findings.push(
            makeFinding({
              domain: 'ledger',
              status: 'CONSISTENT',
              code: 'LEDGER_POSTING_VERIFIED',
              invariant: 'ledger.posting_verified_authoritatively',
              reason: `Ledger transaction "${candidateTxId}" and ${movements.length} movement(s) verified against StockLedgerRepository.`,
              evidenceSource: 'stock_ledger_repository',
              tenantId,
              reservationId,
              productId,
              batchIds: batchLegs.map((l) => l.batchId),
              reservationVersion: version,
              ledgerTransactionId: candidateTxId,
              movementIds: movements.map((m) => m.id),
              historyEventIds: [],
              exactQuantities: { ledgerOutSum: outSum.toString() },
            }),
          );

          if (link && link.status !== 'completed') {
            findings.push(
              makeFinding({
                domain: 'coordination',
                status: 'INCONSISTENT',
                code:
                  link.lastErrorCode === 'VERSION_CONFLICT'
                    ? 'RESERVATION_PERSISTENCE_CONFLICT_AFTER_POSTING'
                    : 'LEDGER_POSTED_RESERVATION_UNSYNCED',
                invariant: 'coordination.ledger_and_reservation_synchronized',
                reason: `Ledger transaction "${candidateTxId}" is posted, but reservation link status is "${link.status}".`,
                evidenceSource: 'coordinator_link',
                tenantId,
                reservationId,
                productId,
                batchIds: batchLegs.map((l) => l.batchId),
                reservationVersion: version,
                ledgerTransactionId: candidateTxId,
                movementIds: movements.map((m) => m.id),
                historyEventIds: [],
                exactQuantities: { ledgerOutSum: outSum.toString(), linkConsumeQty: link.consumeQty },
              }),
            );
          } else if (link && link.status === 'completed') {
            findings.push(
              makeFinding({
                domain: 'coordination',
                status: 'CONSISTENT',
                code: 'COORDINATION_CONSISTENT',
                invariant: 'coordination.ledger_and_reservation_synchronized',
                reason: `Verified ledger transaction "${candidateTxId}" matches completed reservation link.`,
                evidenceSource: 'coordinator_link',
                tenantId,
                reservationId,
                productId,
                batchIds: batchLegs.map((l) => l.batchId),
                reservationVersion: version,
                ledgerTransactionId: candidateTxId,
                movementIds: movements.map((m) => m.id),
                historyEventIds: [],
                exactQuantities: { ledgerOutSum: outSum.toString(), linkConsumeQty: link.consumeQty },
              }),
            );
          }
        }
      }
    }
  } else if (
    !authLookup &&
    (reservation.lifecycle.status === ReservationStatus.PartiallyConsumed ||
      reservation.lifecycle.status === ReservationStatus.Consumed)
  ) {
    // StockLedgerRepository outside runInTransaction lacks getIdempotencyRecord;
    // cannot infer absence or success without authoritative transaction lookup!
    findings.push(
      makeFinding({
        domain: 'ledger',
        status: 'UNVERIFIABLE',
        code: 'LEDGER_POSTING_OUTCOME_UNKNOWN',
        invariant: 'ledger.consumed_reservation_requires_ledger_evidence',
        reason:
          'Reservation shows consumption, but no authoritative ledgerTransactionId or complete ledger lookup was supplied.',
        evidenceSource: 'stock_ledger_repository',
        tenantId,
        reservationId,
        productId,
        batchIds,
        reservationVersion: version,
        ledgerTransactionId: null,
        movementIds: [],
        historyEventIds: [],
        exactQuantities: { consumedQty: reservation.lifecycle.consumedQty },
      }),
    );
  }

  const sorted = sortFindings(findings);
  return Object.freeze({
    tenantId,
    reservationId,
    overallStatus: rollupStatus(sorted),
    productionCommitmentStatus: 'BLOCKED',
    productionCommitmentAllowed: false,
    findings: sorted,
    recoveryDecision: decideRecovery(sorted, atomicTransactionAvailable),
    mutationPerformed: false,
    stockMovementPosted: false,
    silentRepairPerformed: false,
  });
}
