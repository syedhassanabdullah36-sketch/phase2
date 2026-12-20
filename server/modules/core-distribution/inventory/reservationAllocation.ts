/**
 * Pure, Deterministic Reservation Availability & Allocation Planner (P3.5.3).
 *
 * STRICT SCOPE BOUNDARIES:
 * - Planning ONLY. NEVER creates, persists, activates, releases, consumes, or
 *   executes reservations.
 * - NEVER mutates P3.3 authoritative ledger balances, P3.4 batch projections,
 *   or caller-supplied input objects.
 * - NEVER acquires locks, accesses databases/networks, reads `Date.now()`, or
 *   generates random identifiers.
 * - Reuses P3.4.5 `planFefoAllocation` as the SOLE FEFO eligibility, expiry
 *   boundary, and deterministic ordering authority (zero duplicate FEFO logic).
 * - Reuses P3.5.2 reservation contracts, `TERMINAL_RESERVATION_STATUSES`,
 *   `RESERVATION_POLICY_REGISTER`, `evaluateReservationPolicyGate`,
 *   `validateReservationPolicyConfig`, and
 *   `validateProjectionCompletenessForReservation`.
 * - Enforces P3.4-I4 per-batch projection freshness
 *   (`lastProcessedSequence !== latestAuthoritativeBatchSequence`, flagging both
 *   lagging and ahead checkpoints) matching `expiryIntelligence.ts`.
 * - Zero floating-point quantity arithmetic: exact `BigInt` scaled integers
 *   (`QUANTITY_SCALE = 1000`) throughout; all result fields are JSON-safe
 *   strings/primitives (zero leaked `bigint`).
 */

import type { ProductId } from '../../../../src/shared/catalogue.ts';
import type { UnitId } from '../../../../src/shared/catalogueTaxonomy.ts';
import {
  ExpiryBoundaryPolicy,
  resolveBusinessDateForTimezone,
  validateBatchIdentifierStrict,
  validateIsoDateOnly,
  type BatchId,
  type BatchProjectionCompleteness,
  type ProductBatchRecord,
} from '../../../../src/shared/batchInventory.ts';
import {
  InventoryError,
  InventoryErrorCode,
  MAX_INVENTORY_SCALED_QUANTITY,
  parseInventoryScaledQuantity,
  validatePositiveMovementQuantity,
} from '../../../../src/shared/inventory.ts';
import {
  DEFAULT_SMART_WORK_V1_POLICY_CONFIG,
  evaluateReservationPolicyGate,
  ReservationAllocationStatus,
  ReservationErrorCode,
  ReservationStatus,
  serializeReservationQuantity,
  TERMINAL_RESERVATION_STATUSES,
  validateProjectionCompletenessForReservation,
  validateReservationAllocations,
  validateReservationIdentity,
  validateReservationPolicyConfig,
  validateReservationQuantity,
  type ReservationId,
  type ReservationPolicyConfig,
  type ReservationRecord,
} from '../../../../src/shared/inventoryReservation.ts';
import { asScaledQuantity } from '../../../../src/shared/quantity.ts';
import type { TenantId } from '../../../../src/shared/security.ts';
import {
  BATCH_PROJECTION_SCHEMA_VERSION,
  type ProjectedBatchBalanceRecord,
} from './batchProjectionRepository.ts';
import {
  planFefoAllocation,
  type FefoBatchAllocationLine,
  type FefoBatchCandidate,
  type FefoExcludedBatch,
} from './fefoAllocation.ts';

/**
 * Explicit caller declaration of whether upstream `balance.availableQty`
 * includes or already excludes active reservations. Mandatory so the planner
 * can NEVER guess or double-subtract reservations.
 */
export type ReservationAvailabilityBasis =
  | 'physical_available'
  | 'already_net_of_reservations';

export interface ReservationBatchCandidate extends FefoBatchCandidate {
  /**
   * Authoritative latest committed ledger movement sequence for this specific
   * batch (`BigInt` positive integer string). Must match
   * `balance.lastProcessedSequence` exactly (P3.4-I4 M01 semantics).
   */
  readonly latestAuthoritativeBatchSequence: string | null | undefined;
}

export interface ReservationAllocationRequest {
  readonly tenantId: TenantId;
  readonly productId: ProductId;
  readonly baseUnitId?: UnitId;
  /** Strictly positive scaled integer string (`QUANTITY_SCALE = 1000`). */
  readonly requestedQuantity: string;
  /** Explicit date-only business date (`YYYY-MM-DD`). */
  readonly businessDate?: string;
  /** Optional explicit instant + IANA timezone alternative to `businessDate`. */
  readonly businessTime?: {
    readonly instantIso: string;
    readonly timezone: string;
  };
  /** Required explicit flag preventing reservation double-subtraction. */
  readonly availabilityBasis: ReservationAvailabilityBasis;
  /** Explicit boolean forwarded to `planFefoAllocation`. */
  readonly expiryTrackingRequired: boolean;
  /**
   * Optional Smart-Work V1 backend policy config. Strictly allowlists only
   * `partialReservationAllowed` (boolean) and `minShelfLifeDays` (15 | 30 | 60).
   */
  readonly policyConfig?: unknown;
  /** Verified batch candidates with per-batch authoritative sequence checkpoints. */
  readonly candidates: readonly ReservationBatchCandidate[];
  /** Existing reservation records to account for (terminal vs. active derived via P3.5.2). */
  readonly existingReservations?: readonly ReservationRecord[];
  /** Optional explicit list of batch IDs expected to exist in `candidates`. */
  readonly expectedBatchIds?: readonly BatchId[];
  /** Authoritative P3.4-I4 projection completeness summary (must be verified complete). */
  readonly projectionCompleteness: BatchProjectionCompleteness;
}

export interface ReservationPlanIssue {
  readonly code: string;
  readonly message: string;
  readonly batchId?: BatchId;
  readonly reservationId?: ReservationId;
}

export interface ReservationBatchAccountingEntry {
  readonly batchId: BatchId;
  readonly batchNumber: string;
  readonly baseUnitId: UnitId;
  readonly availabilityBasis: ReservationAvailabilityBasis;
  /** Upstream `balance.availableQty` as supplied (scaled integer string). */
  readonly upstreamAvailableQty: string;
  /** Physical available qty when basis is `physical_available`; `null` when upstream is already net. */
  readonly physicalAvailableQty: string | null;
  readonly unavailableQty: string;
  /** Sum of remaining active allocations across non-terminal reservations (scaled integer string). */
  readonly activeReservedQty: string;
  /** Net reservable qty passed to `planFefoAllocation` (scaled integer string). */
  readonly netReservableQty: string;
  readonly activeReservationCount: number;
  readonly lastProcessedSequence: string;
  readonly latestAuthoritativeBatchSequence: string;
}

export interface ReservationAllocationSummaryBase {
  readonly tenantId: TenantId;
  readonly productId: ProductId;
  readonly availabilityBasis: ReservationAvailabilityBasis | null;
  readonly requestedQty: string | null;
  readonly businessDate: string | null;
  readonly effectiveExpiryCutoffDate: string | null;
  readonly policyConfig: ReservationPolicyConfig | null;
  /** Always false: planning never authorizes execution or persistence. */
  readonly executionAuthorized: false;
  /** Always false: planning never mutates ledger, projections, or reservations. */
  readonly mutatedState: false;
  /** True only when projection completeness, freshness, and consistency checks passed. */
  readonly isCompleteAndTrustworthy: boolean;
  readonly issues: readonly ReservationPlanIssue[];
}

export interface ReservationAllocatedPlanResult extends ReservationAllocationSummaryBase {
  readonly status: 'allocated';
  readonly baseUnitId: UnitId | null;
  readonly totalAllocatedQty: string;
  readonly remainingUnallocatedQty: '0';
  readonly partialReservationAuthorized: false;
  readonly isCompleteAndTrustworthy: true;
  readonly allocations: readonly FefoBatchAllocationLine[];
  readonly excludedBatches: readonly FefoExcludedBatch[];
  readonly batchAccounting: readonly ReservationBatchAccountingEntry[];
  readonly excludedTerminalReservationCount: number;
  readonly activeReservationCount: number;
  readonly projectionCompleteness: BatchProjectionCompleteness;
}

export interface ReservationInsufficientStockResult extends ReservationAllocationSummaryBase {
  readonly status: 'insufficient_stock';
  readonly baseUnitId: UnitId | null;
  readonly allocatableQty: string;
  readonly shortfallQty: string;
  readonly partialReservationAuthorized: false;
  readonly isCompleteAndTrustworthy: true;
  readonly excludedBatches: readonly FefoExcludedBatch[];
  readonly batchAccounting: readonly ReservationBatchAccountingEntry[];
  readonly excludedTerminalReservationCount: number;
  readonly activeReservationCount: number;
  readonly projectionCompleteness: BatchProjectionCompleteness;
}

export interface ReservationBlockedPlanResult extends ReservationAllocationSummaryBase {
  readonly status:
    | 'invalid_input'
    | 'ownership_mismatch'
    | 'incomplete_projection'
    | 'stale_or_unverifiable'
    | 'policy_blocked';
  readonly isCompleteAndTrustworthy: false;
  readonly partialReservationAuthorized: false;
}

export type ReservationAllocationPlanResult =
  | ReservationAllocatedPlanResult
  | ReservationInsufficientStockResult
  | ReservationBlockedPlanResult;

const ALLOWED_REQUEST_KEYS = new Set([
  'tenantId',
  'productId',
  'baseUnitId',
  'requestedQuantity',
  'businessDate',
  'businessTime',
  'availabilityBasis',
  'expiryTrackingRequired',
  'policyConfig',
  'candidates',
  'existingReservations',
  'expectedBatchIds',
  'projectionCompleteness',
]);

const VALID_AVAILABILITY_BASES = new Set<string>([
  'physical_available',
  'already_net_of_reservations',
]);

const VALID_RESERVATION_STATUSES = new Set<string>(Object.values(ReservationStatus));
const POSITIVE_INT_PATTERN = /^\d+$/;

function isPlainObject(raw: unknown): raw is Record<string, unknown> {
  return (
    raw !== null &&
    typeof raw === 'object' &&
    !Array.isArray(raw) &&
    (Object.getPrototypeOf(raw) === Object.prototype || Object.getPrototypeOf(raw) === null)
  );
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function sortIssues(issues: readonly ReservationPlanIssue[]): readonly ReservationPlanIssue[] {
  const copy = [...issues];
  copy.sort((a, b) => {
    const codeCmp = compareStrings(a.code, b.code);
    if (codeCmp !== 0) return codeCmp;
    const batchCmp = compareStrings(a.batchId ?? '', b.batchId ?? '');
    if (batchCmp !== 0) return batchCmp;
    const resCmp = compareStrings(a.reservationId ?? '', b.reservationId ?? '');
    if (resCmp !== 0) return resCmp;
    return compareStrings(a.message, b.message);
  });
  return Object.freeze(copy.map((item) => Object.freeze({ ...item })));
}

/**
 * Pure UTC Gregorian calendar date addition for an already-validated
 * `YYYY-MM-DD` date and positive integer day offset (`15 | 30 | 60`).
 * Never reads `Date.now()` or host local timezone.
 */
function addIsoDateDaysUtc(isoDate: string, days: number): string {
  const [yStr, mStr, dStr] = isoDate.split('-');
  const utcMs = Date.UTC(Number(yStr), Number(mStr) - 1, Number(dStr) + days);
  const d = new Date(utcMs);
  const outY = d.getUTCFullYear().toString().padStart(4, '0');
  const outM = (d.getUTCMonth() + 1).toString().padStart(2, '0');
  const outD = d.getUTCDate().toString().padStart(2, '0');
  return `${outY}-${outM}-${outD}`;
}

function parsePositiveSequence(raw: unknown): bigint | null {
  if (typeof raw !== 'string' || !POSITIVE_INT_PATTERN.test(raw)) {
    return null;
  }
  const value = BigInt(raw);
  return value > 0n ? value : null;
}

function makeBlockedResult(
  status: ReservationBlockedPlanResult['status'],
  issues: readonly ReservationPlanIssue[],
  context: {
    tenantId?: TenantId;
    productId?: ProductId;
    availabilityBasis?: ReservationAvailabilityBasis | null;
    requestedQty?: string | null;
    businessDate?: string | null;
    effectiveExpiryCutoffDate?: string | null;
    policyConfig?: ReservationPolicyConfig | null;
  },
): ReservationBlockedPlanResult {
  return Object.freeze({
    status,
    tenantId: context.tenantId ?? ('' as TenantId),
    productId: context.productId ?? ('' as ProductId),
    availabilityBasis: context.availabilityBasis ?? null,
    requestedQty: context.requestedQty ?? null,
    businessDate: context.businessDate ?? null,
    effectiveExpiryCutoffDate: context.effectiveExpiryCutoffDate ?? null,
    policyConfig: context.policyConfig ?? null,
    executionAuthorized: false,
    mutatedState: false,
    isCompleteAndTrustworthy: false,
    partialReservationAuthorized: false,
    issues: sortIssues(issues),
  });
}

function resolveBusinessDate(
  request: ReservationAllocationRequest,
): { ok: true; value: string } | { ok: false; issue: ReservationPlanIssue } {
  const hasExplicitDate = request.businessDate !== undefined;
  const hasBusinessTime = request.businessTime !== undefined;

  if (!hasExplicitDate && !hasBusinessTime) {
    return {
      ok: false,
      issue: {
        code: 'MISSING_BUSINESS_DATE',
        message:
          'An explicit businessDate (YYYY-MM-DD) or businessTime ({ instantIso, timezone }) is required.',
      },
    };
  }

  let explicitDate: string | null = null;
  if (hasExplicitDate) {
    const dateRes = validateIsoDateOnly(request.businessDate, 'businessDate');
    if (!dateRes.valid) {
      return {
        ok: false,
        issue: { code: 'INVALID_BUSINESS_DATE', message: dateRes.message },
      };
    }
    explicitDate = dateRes.value;
  }

  let derivedDate: string | null = null;
  if (hasBusinessTime) {
    if (!isPlainObject(request.businessTime)) {
      return {
        ok: false,
        issue: {
          code: 'INVALID_BUSINESS_TIME',
          message: 'businessTime must be a plain object with instantIso and timezone.',
        },
      };
    }
    const tzRes = resolveBusinessDateForTimezone(
      request.businessTime.instantIso,
      request.businessTime.timezone,
    );
    if (!tzRes.valid) {
      return {
        ok: false,
        issue: { code: 'INVALID_BUSINESS_TIME', message: tzRes.message },
      };
    }
    derivedDate = tzRes.value;
  }

  if (explicitDate !== null && derivedDate !== null && explicitDate !== derivedDate) {
    return {
      ok: false,
      issue: {
        code: 'CONFLICTING_BUSINESS_DATE',
        message: `Supplied businessDate (${explicitDate}) conflicts with timezone-derived business date (${derivedDate}).`,
      },
    };
  }

  return { ok: true, value: (explicitDate ?? derivedDate)! };
}

interface ParsedCandidateEntry {
  readonly batch: ProductBatchRecord;
  readonly balance: ProjectedBatchBalanceRecord;
  readonly batchId: BatchId;
  readonly verifiedReceiptSequence: string | null;
  readonly latestAuthoritativeBatchSequence: string;
  readonly lastProcessedSequence: string;
  readonly upstreamAvailable: bigint;
  readonly unavailable: bigint;
  readonly onHand: bigint;
}

/**
 * Compute a deterministic, non-mutating, policy-gated reservation allocation
 * plan on top of P3.4 projections, P3.4-I4 freshness/completeness invariants,
 * P3.4.5 `planFefoAllocation`, and P3.5.2 reservation contracts.
 */
export function planReservationAllocation(
  request: ReservationAllocationRequest,
): ReservationAllocationPlanResult {
  // 1. Structural request & unknown-key rejection (blocks caller policy overrides).
  if (!isPlainObject(request)) {
    return makeBlockedResult(
      'invalid_input',
      [{ code: 'INVALID_REQUEST', message: 'Reservation allocation request must be a plain object.' }],
      {},
    );
  }

  const unknownKeys = Object.keys(request).filter((key) => !ALLOWED_REQUEST_KEYS.has(key));
  if (unknownKeys.length > 0) {
    const isPolicyOverrideAttempt = unknownKeys.some((key) =>
      /policy|override|approved/i.test(key),
    );
    return makeBlockedResult(
      isPolicyOverrideAttempt ? 'policy_blocked' : 'invalid_input',
      unknownKeys
        .sort(compareStrings)
        .map((key) => ({
          code: isPolicyOverrideAttempt ? 'POLICY_OVERRIDE_FORBIDDEN' : 'UNKNOWN_REQUEST_FIELD',
          message: `Unexpected field "${key}" in reservation allocation request.`,
        })),
      {},
    );
  }

  const tenantRes = validateBatchIdentifierStrict(request.tenantId, 'tenantId');
  const productRes = validateBatchIdentifierStrict(request.productId, 'productId');
  if (!tenantRes.valid || !productRes.valid) {
    const issues: ReservationPlanIssue[] = [];
    if (!tenantRes.valid) {
      issues.push({ code: 'INVALID_TENANT_ID', message: tenantRes.message });
    }
    if (!productRes.valid) {
      issues.push({ code: 'INVALID_PRODUCT_ID', message: productRes.message });
    }
    return makeBlockedResult('invalid_input', issues, {});
  }

  const tenantId = tenantRes.value as TenantId;
  const productId = productRes.value as ProductId;

  if (request.baseUnitId !== undefined) {
    const unitRes = validateBatchIdentifierStrict(request.baseUnitId, 'baseUnitId');
    if (!unitRes.valid) {
      return makeBlockedResult(
        'invalid_input',
        [{ code: 'INVALID_BASE_UNIT_ID', message: unitRes.message }],
        { tenantId, productId },
      );
    }
  }

  if (
    typeof request.availabilityBasis !== 'string' ||
    !VALID_AVAILABILITY_BASES.has(request.availabilityBasis)
  ) {
    return makeBlockedResult(
      'invalid_input',
      [
        {
          code: 'INVALID_AVAILABILITY_BASIS',
          message:
            'availabilityBasis must explicitly be "physical_available" or "already_net_of_reservations".',
        },
      ],
      { tenantId, productId },
    );
  }
  const availabilityBasis = request.availabilityBasis;

  if (typeof request.expiryTrackingRequired !== 'boolean') {
    return makeBlockedResult(
      'invalid_input',
      [
        {
          code: 'INVALID_EXPIRY_TRACKING_FLAG',
          message: 'expiryTrackingRequired must be an explicit boolean.',
        },
      ],
      { tenantId, productId, availabilityBasis },
    );
  }

  const reqQtyRes = validatePositiveMovementQuantity(request.requestedQuantity, 'requestedQuantity');
  if (!reqQtyRes.valid) {
    return makeBlockedResult(
      'invalid_input',
      [{ code: reqQtyRes.code, message: reqQtyRes.message }],
      { tenantId, productId, availabilityBasis },
    );
  }
  const requestedQtyStr = serializeReservationQuantity(reqQtyRes.value);

  const businessDateRes = resolveBusinessDate(request);
  if (!businessDateRes.ok) {
    return makeBlockedResult('invalid_input', [businessDateRes.issue], {
      tenantId,
      productId,
      availabilityBasis,
      requestedQty: requestedQtyStr,
    });
  }
  const businessDate = businessDateRes.value;

  // 2. Centralized P3.5.2 policy register gate & strict V1 config validation.
  const policyGate = evaluateReservationPolicyGate('create');
  if (!policyGate.valid) {
    return makeBlockedResult(
      'policy_blocked',
      [{ code: policyGate.code, message: policyGate.message }],
      { tenantId, productId, availabilityBasis, requestedQty: requestedQtyStr, businessDate },
    );
  }

  let policyConfig: ReservationPolicyConfig = DEFAULT_SMART_WORK_V1_POLICY_CONFIG;
  if (request.policyConfig !== undefined) {
    const cfgRes = validateReservationPolicyConfig(request.policyConfig);
    if (!cfgRes.valid) {
      const blocked = cfgRes.code === ReservationErrorCode.UnknownField;
      return makeBlockedResult(
        blocked ? 'policy_blocked' : 'invalid_input',
        [
          {
            code: blocked ? 'POLICY_OVERRIDE_FORBIDDEN' : cfgRes.code,
            message: cfgRes.message,
          },
        ],
        { tenantId, productId, availabilityBasis, requestedQty: requestedQtyStr, businessDate },
      );
    }
    policyConfig = cfgRes.value;
  }

  // P7 locked Smart-Work V1 cutoff: shift effective businessDate forward by minShelfLifeDays
  // and delegate verbatim to P3.4.5 planFefoAllocation with ExpiryBoundaryPolicy.After.
  // Batch expiring exactly minShelfLifeDays from businessDate yields diff === 0 -> eligible.
  // Batch expiring (minShelfLifeDays - 1) days out yields diff === -1 -> BATCH_EXPIRED.
  const effectiveExpiryCutoffDate = addIsoDateDaysUtc(businessDate, policyConfig.minShelfLifeDays);

  const baseCtx = {
    tenantId,
    productId,
    availabilityBasis,
    requestedQty: requestedQtyStr,
    businessDate,
    effectiveExpiryCutoffDate,
    policyConfig,
  };

  // 3. P3.4-I4 projection completeness gate (fail closed on missing/unverified).
  const completenessRes = validateProjectionCompletenessForReservation(
    request.projectionCompleteness,
  );
  if (!completenessRes.valid) {
    return makeBlockedResult(
      'incomplete_projection',
      [{ code: completenessRes.code, message: completenessRes.message }],
      baseCtx,
    );
  }
  const projectionCompleteness = completenessRes.value;

  // 4. Validate candidates: ownership, schema, P3.4-I4 per-batch freshness, balance integrity.
  if (!Array.isArray(request.candidates)) {
    return makeBlockedResult(
      'invalid_input',
      [{ code: 'INVALID_CANDIDATES', message: 'candidates must be an array.' }],
      baseCtx,
    );
  }

  const parsedCandidates = new Map<BatchId, ParsedCandidateEntry>();
  const ownershipIssues: ReservationPlanIssue[] = [];
  const invalidCandidateIssues: ReservationPlanIssue[] = [];
  const staleIssues: ReservationPlanIssue[] = [];
  let resolvedBaseUnitId: UnitId | null = request.baseUnitId ?? null;

  for (let i = 0; i < request.candidates.length; i += 1) {
    const rawCandidate: unknown = request.candidates[i];
    if (!isPlainObject(rawCandidate)) {
      invalidCandidateIssues.push({
        code: 'INVALID_CANDIDATE',
        message: `candidates[${i}] must contain batch and balance records.`,
      });
      continue;
    }
    const candidate = rawCandidate as unknown as ReservationBatchCandidate;
    if (!candidate.batch || !candidate.balance) {
      invalidCandidateIssues.push({
        code: 'INVALID_CANDIDATE',
        message: `candidates[${i}] must contain batch and balance records.`,
      });
      continue;
    }
    const { batch, balance } = candidate;
    if (!batch.identity || !batch.lifecycle) {
      invalidCandidateIssues.push({
        code: 'INVALID_CANDIDATE',
        message: `candidates[${i}].batch must include identity and lifecycle records.`,
      });
      continue;
    }
    const batchIdRes = validateBatchIdentifierStrict(batch.identity.id, `candidates[${i}].batch.identity.id`);
    if (!batchIdRes.valid) {
      invalidCandidateIssues.push({
        code: 'INVALID_BATCH_ID',
        message: batchIdRes.message,
      });
      continue;
    }
    const batchId = batchIdRes.value as BatchId;

    if (parsedCandidates.has(batchId)) {
      invalidCandidateIssues.push({
        code: 'DUPLICATE_CANDIDATE_BATCH',
        message: `Duplicate candidate batchId "${batchId}" supplied.`,
        batchId,
      });
      continue;
    }

    if (batch.identity.tenantId !== tenantId || balance.tenantId !== tenantId) {
      ownershipIssues.push({
        code: 'CANDIDATE_TENANT_MISMATCH',
        message: `Batch "${batchId}" tenantId does not match request tenantId.`,
        batchId,
      });
      continue;
    }
    if (batch.identity.productId !== productId || balance.productId !== productId) {
      ownershipIssues.push({
        code: 'CANDIDATE_PRODUCT_MISMATCH',
        message: `Batch "${batchId}" productId does not match request productId.`,
        batchId,
      });
      continue;
    }
    if (balance.batchId !== batchId) {
      ownershipIssues.push({
        code: 'CANDIDATE_BATCH_ID_MISMATCH',
        message: `Projection balance.batchId "${balance.batchId}" does not match batch.identity.id "${batchId}".`,
        batchId,
      });
      continue;
    }
    if (batch.identity.baseUnitId !== balance.baseUnitId) {
      ownershipIssues.push({
        code: 'CANDIDATE_BASE_UNIT_MISMATCH',
        message: `Batch "${batchId}" identity baseUnitId does not match projected balance baseUnitId.`,
        batchId,
      });
      continue;
    }
    if (resolvedBaseUnitId === null) {
      resolvedBaseUnitId = balance.baseUnitId;
    } else if (balance.baseUnitId !== resolvedBaseUnitId) {
      ownershipIssues.push({
        code: 'CANDIDATE_BASE_UNIT_MISMATCH',
        message: `Batch "${batchId}" baseUnitId "${balance.baseUnitId}" conflicts with expected "${resolvedBaseUnitId}".`,
        batchId,
      });
      continue;
    }

    if (balance.projectionSchemaVersion !== BATCH_PROJECTION_SCHEMA_VERSION) {
      staleIssues.push({
        code: 'PROJECTION_SCHEMA_MISMATCH',
        message: `Batch "${batchId}" projectionSchemaVersion ${balance.projectionSchemaVersion} does not match expected ${BATCH_PROJECTION_SCHEMA_VERSION}.`,
        batchId,
      });
      continue;
    }

    // P3.4-I4 M01 exact per-batch freshness check (matching expiryIntelligence.ts:455-463).
    const authSeq = parsePositiveSequence(candidate.latestAuthoritativeBatchSequence);
    if (authSeq === null) {
      staleIssues.push({
        code: 'UNVERIFIABLE_BATCH_SEQUENCE',
        message: `Batch "${batchId}" is missing a valid positive latestAuthoritativeBatchSequence.`,
        batchId,
      });
      continue;
    }
    const checkpointSeq = parsePositiveSequence(balance.lastProcessedSequence);
    if (checkpointSeq === null) {
      staleIssues.push({
        code: 'MISSING_PROJECTION_CHECKPOINT',
        message: `Batch "${batchId}" projection is missing a valid positive lastProcessedSequence checkpoint.`,
        batchId,
      });
      continue;
    }
    if (checkpointSeq !== authSeq) {
      staleIssues.push({
        code: 'STALE_PROJECTION_SEQUENCE',
        message: `Batch "${batchId}" projection checkpoint (${checkpointSeq.toString()}) does not match authoritative batch sequence (${authSeq.toString()}).`,
        batchId,
      });
      continue;
    }

    const availRes = parseInventoryScaledQuantity(balance.availableQty, { allowNegative: true });
    const unavailRes = parseInventoryScaledQuantity(balance.unavailableQty, { allowNegative: true });
    const onHandRes = parseInventoryScaledQuantity(balance.onHandQty, { allowNegative: true });
    if (!availRes.valid || !unavailRes.valid || !onHandRes.valid) {
      staleIssues.push({
        code: 'INVALID_PROJECTION_QUANTITY',
        message: `Batch "${batchId}" projection contains an unparseable quantity string.`,
        batchId,
      });
      continue;
    }
    if (availRes.value < 0n || unavailRes.value < 0n || onHandRes.value < 0n) {
      staleIssues.push({
        code: 'NEGATIVE_PROJECTION_BALANCE',
        message: `Batch "${batchId}" projection contains a negative stock balance.`,
        batchId,
      });
      continue;
    }
    if (onHandRes.value !== availRes.value + unavailRes.value) {
      staleIssues.push({
        code: 'CONTRADICTORY_PROJECTION_BALANCE',
        message: `Batch "${batchId}" projection violates onHandQty = availableQty + unavailableQty.`,
        batchId,
      });
      continue;
    }

    parsedCandidates.set(batchId, {
      batch,
      balance,
      batchId,
      verifiedReceiptSequence: candidate.verifiedReceiptSequence,
      latestAuthoritativeBatchSequence: authSeq.toString(),
      lastProcessedSequence: checkpointSeq.toString(),
      upstreamAvailable: availRes.value,
      unavailable: unavailRes.value,
      onHand: onHandRes.value,
    });
  }

  if (invalidCandidateIssues.length > 0) {
    return makeBlockedResult('invalid_input', invalidCandidateIssues, baseCtx);
  }
  if (ownershipIssues.length > 0) {
    return makeBlockedResult('ownership_mismatch', ownershipIssues, baseCtx);
  }
  if (staleIssues.length > 0) {
    return makeBlockedResult('stale_or_unverifiable', staleIssues, baseCtx);
  }

  // 5. Validate existing reservations & aggregate active allocations per batch.
  const activeReservedByBatch = new Map<BatchId, bigint>();
  const activeReservationCountByBatch = new Map<BatchId, number>();
  const activeReservationRefsByBatch = new Map<BatchId, ReservationId[]>();
  const seenReservationIds = new Set<string>();
  const seenAllocationIds = new Set<string>();

  let excludedTerminalReservationCount = 0;
  let activeReservationCount = 0;

  if (request.existingReservations !== undefined) {
    if (!Array.isArray(request.existingReservations)) {
      return makeBlockedResult(
        'invalid_input',
        [{ code: 'INVALID_RESERVATIONS_LIST', message: 'existingReservations must be an array.' }],
        baseCtx,
      );
    }

    const resInvalidIssues: ReservationPlanIssue[] = [];
    const resOwnershipIssues: ReservationPlanIssue[] = [];

    for (let i = 0; i < request.existingReservations.length; i += 1) {
      const record = request.existingReservations[i];
      if (!isPlainObject(record) || !record.identity || !record.lifecycle) {
        resInvalidIssues.push({
          code: 'INVALID_RESERVATION_RECORD',
          message: `existingReservations[${i}] must include identity, lifecycle, and allocations.`,
        });
        continue;
      }

      const idRes = validateReservationIdentity(record.identity);
      if (!idRes.valid) {
        resInvalidIssues.push({ code: idRes.code, message: idRes.message });
        continue;
      }
      const identity = idRes.value;

      if (seenReservationIds.has(identity.id)) {
        resInvalidIssues.push({
          code: 'DUPLICATE_RESERVATION_ID',
          message: `Duplicate reservation id "${identity.id}" in existingReservations.`,
          reservationId: identity.id,
        });
        continue;
      }
      seenReservationIds.add(identity.id);

      if (identity.tenantId !== tenantId) {
        resOwnershipIssues.push({
          code: 'RESERVATION_TENANT_MISMATCH',
          message: `Reservation "${identity.id}" tenantId does not match request tenantId.`,
          reservationId: identity.id,
        });
        continue;
      }
      if (identity.productId !== productId) {
        resOwnershipIssues.push({
          code: 'RESERVATION_PRODUCT_MISMATCH',
          message: `Reservation "${identity.id}" productId does not match request productId.`,
          reservationId: identity.id,
        });
        continue;
      }
      if (resolvedBaseUnitId !== null && identity.baseUnitId !== resolvedBaseUnitId) {
        resOwnershipIssues.push({
          code: 'RESERVATION_BASE_UNIT_MISMATCH',
          message: `Reservation "${identity.id}" baseUnitId "${identity.baseUnitId}" conflicts with expected "${resolvedBaseUnitId}".`,
          reservationId: identity.id,
        });
        continue;
      }

      const lifecycle = record.lifecycle;
      if (
        !isPlainObject(lifecycle) ||
        typeof lifecycle.status !== 'string' ||
        !VALID_RESERVATION_STATUSES.has(lifecycle.status)
      ) {
        resInvalidIssues.push({
          code: ReservationErrorCode.InvalidStatus,
          message: `Reservation "${identity.id}" has invalid lifecycle status.`,
          reservationId: identity.id,
        });
        continue;
      }

      const rReq = validateReservationQuantity(lifecycle.requestedQty, {
        allowZero: false,
        fieldName: `existingReservations[${i}].lifecycle.requestedQty`,
      });
      const rRes = validateReservationQuantity(lifecycle.reservedQty, {
        allowZero: true,
        fieldName: `existingReservations[${i}].lifecycle.reservedQty`,
      });
      const rCon = validateReservationQuantity(lifecycle.consumedQty, {
        allowZero: true,
        fieldName: `existingReservations[${i}].lifecycle.consumedQty`,
      });
      const rRel = validateReservationQuantity(lifecycle.releasedQty, {
        allowZero: true,
        fieldName: `existingReservations[${i}].lifecycle.releasedQty`,
      });
      if (!rReq.valid || !rRes.valid || !rCon.valid || !rRel.valid) {
        const bad = [rReq, rRes, rCon, rRel].find((x) => !x.valid)!;
        resInvalidIssues.push({
          code: bad.code,
          message: bad.message,
          reservationId: identity.id,
        });
        continue;
      }
      if (rCon.value + rRel.value > rReq.value) {
        resInvalidIssues.push({
          code: ReservationErrorCode.QuantityMismatch,
          message: `Reservation "${identity.id}" consumedQty + releasedQty exceeds requestedQty.`,
          reservationId: identity.id,
        });
        continue;
      }

      const allocsRes = validateReservationAllocations(identity, record.allocations);
      if (!allocsRes.valid) {
        const isOwnershipErr =
          allocsRes.code === ReservationErrorCode.TenantMismatch ||
          allocsRes.code === ReservationErrorCode.ProductMismatch ||
          allocsRes.code === ReservationErrorCode.BaseUnitMismatch;
        (isOwnershipErr ? resOwnershipIssues : resInvalidIssues).push({
          code: allocsRes.code,
          message: allocsRes.message,
          reservationId: identity.id,
        });
        continue;
      }
      const allocations = allocsRes.value;

      let duplicateAllocFound = false;
      for (const alloc of allocations) {
        if (seenAllocationIds.has(alloc.identity.id)) {
          resInvalidIssues.push({
            code: 'DUPLICATE_ALLOCATION_ID',
            message: `Duplicate allocation id "${alloc.identity.id}" across reservations.`,
            batchId: alloc.identity.batchId,
            reservationId: identity.id,
          });
          duplicateAllocFound = true;
        } else {
          seenAllocationIds.add(alloc.identity.id);
        }
      }
      if (duplicateAllocFound) continue;

      const status = lifecycle.status as ReservationStatus;
      // Terminal vs. active derived exclusively from P3.5.2 TERMINAL_RESERVATION_STATUSES.
      if (TERMINAL_RESERVATION_STATUSES.has(status)) {
        const hasLingeringActive = allocations.some(
          (alloc) => alloc.status === ReservationAllocationStatus.Active,
        );
        if (hasLingeringActive) {
          resInvalidIssues.push({
            code: 'TERMINAL_RESERVATION_HAS_ACTIVE_ALLOCATION',
            message: `Terminal reservation "${identity.id}" (${status}) cannot contain active batch allocations.`,
            reservationId: identity.id,
          });
          continue;
        }
        excludedTerminalReservationCount += 1;
        continue;
      }

      activeReservationCount += 1;
      for (const alloc of allocations) {
        if (alloc.status !== ReservationAllocationStatus.Active) continue;
        const allocated = BigInt(alloc.allocatedQty);
        const consumed = BigInt(alloc.consumedQty);
        const released = BigInt(alloc.releasedQty);
        const remaining = allocated - consumed - released;
        if (remaining <= 0n) continue;

        const batchId = alloc.identity.batchId;
        const prev = activeReservedByBatch.get(batchId) ?? 0n;
        const next = prev + remaining;
        if (next > MAX_INVENTORY_SCALED_QUANTITY) {
          resInvalidIssues.push({
            code: ReservationErrorCode.QuantityOverflow,
            message: `Aggregated active reserved quantity for batch "${batchId}" exceeds BIGINT max range.`,
            batchId,
            reservationId: identity.id,
          });
          continue;
        }
        activeReservedByBatch.set(batchId, next);
        activeReservationCountByBatch.set(
          batchId,
          (activeReservationCountByBatch.get(batchId) ?? 0) + 1,
        );
        const refs = activeReservationRefsByBatch.get(batchId) ?? [];
        refs.push(identity.id);
        activeReservationRefsByBatch.set(batchId, refs);
      }
    }

    if (resInvalidIssues.length > 0) {
      return makeBlockedResult('invalid_input', resInvalidIssues, baseCtx);
    }
    if (resOwnershipIssues.length > 0) {
      return makeBlockedResult('ownership_mismatch', resOwnershipIssues, baseCtx);
    }
  }

  // 6. Never treat missing batch data as zero stock.
  const missingBatchIssues: ReservationPlanIssue[] = [];
  if (request.expectedBatchIds !== undefined) {
    if (!Array.isArray(request.expectedBatchIds)) {
      return makeBlockedResult(
        'invalid_input',
        [{ code: 'INVALID_EXPECTED_BATCH_IDS', message: 'expectedBatchIds must be an array.' }],
        baseCtx,
      );
    }
    const seenExpected = new Set<string>();
    for (let i = 0; i < request.expectedBatchIds.length; i += 1) {
      const idCheck = validateBatchIdentifierStrict(
        request.expectedBatchIds[i],
        `expectedBatchIds[${i}]`,
      );
      if (!idCheck.valid) {
        return makeBlockedResult(
          'invalid_input',
          [{ code: 'INVALID_EXPECTED_BATCH_ID', message: idCheck.message }],
          baseCtx,
        );
      }
      const expectedId = idCheck.value as BatchId;
      if (seenExpected.has(expectedId)) {
        return makeBlockedResult(
          'invalid_input',
          [
            {
              code: 'DUPLICATE_EXPECTED_BATCH_ID',
              message: `Duplicate expected batchId "${expectedId}".`,
              batchId: expectedId,
            },
          ],
          baseCtx,
        );
      }
      seenExpected.add(expectedId);
      if (!parsedCandidates.has(expectedId)) {
        missingBatchIssues.push({
          code: 'MISSING_EXPECTED_BATCH',
          message: `Expected batch "${expectedId}" is missing from candidates; missing batch data is never treated as zero stock.`,
          batchId: expectedId,
        });
      }
    }
  }

  for (const [batchId, resIds] of activeReservationRefsByBatch.entries()) {
    if (!parsedCandidates.has(batchId)) {
      for (const reservationId of resIds) {
        missingBatchIssues.push({
          code: 'MISSING_BATCH_FOR_RESERVATION',
          message: `Active reservation "${reservationId}" references batch "${batchId}", which is missing from candidates.`,
          batchId,
          reservationId,
        });
      }
    }
  }
  if (missingBatchIssues.length > 0) {
    return makeBlockedResult('ownership_mismatch', missingBatchIssues, baseCtx);
  }

  // 7. Compute net reservable balances without double-subtraction or input mutation.
  const sortedBatchIds = [...parsedCandidates.keys()].sort(compareStrings);
  const contradictionIssues: ReservationPlanIssue[] = [];
  const fefoCandidates: FefoBatchCandidate[] = [];
  const batchAccounting: ReservationBatchAccountingEntry[] = [];

  for (const batchId of sortedBatchIds) {
    const entry = parsedCandidates.get(batchId)!;
    const activeReserved = activeReservedByBatch.get(batchId) ?? 0n;
    const batchResCount = activeReservationCountByBatch.get(batchId) ?? 0;

    let netReservable: bigint;
    let physicalAvailableQty: string | null;
    let adjustedBalance: ProjectedBatchBalanceRecord;

    if (availabilityBasis === 'physical_available') {
      if (activeReserved > entry.upstreamAvailable) {
        contradictionIssues.push({
          code: 'RESERVED_EXCEEDS_AVAILABLE',
          message: `Active reserved quantity (${activeReserved.toString()}) exceeds physical available quantity (${entry.upstreamAvailable.toString()}) for batch "${batchId}".`,
          batchId,
        });
        continue;
      }
      netReservable = entry.upstreamAvailable - activeReserved;
      physicalAvailableQty = serializeReservationQuantity(asScaledQuantity(entry.upstreamAvailable));
      // Keep onHandQty === availableQty + unavailableQty invariant intact for planFefoAllocation.
      adjustedBalance = {
        ...entry.balance,
        availableQty: serializeReservationQuantity(asScaledQuantity(netReservable)),
        onHandQty: serializeReservationQuantity(asScaledQuantity(netReservable + entry.unavailable)),
      };
    } else {
      // Upstream declared availableQty is already net of active reservations — NEVER double-subtract.
      netReservable = entry.upstreamAvailable;
      physicalAvailableQty = null;
      adjustedBalance = { ...entry.balance };
    }

    fefoCandidates.push({
      batch: entry.batch,
      balance: adjustedBalance,
      verifiedReceiptSequence: entry.verifiedReceiptSequence,
    });

    batchAccounting.push(
      Object.freeze({
        batchId,
        batchNumber: entry.batch.identity.batchNumber,
        baseUnitId: entry.balance.baseUnitId,
        availabilityBasis,
        upstreamAvailableQty: serializeReservationQuantity(asScaledQuantity(entry.upstreamAvailable)),
        physicalAvailableQty,
        unavailableQty: serializeReservationQuantity(asScaledQuantity(entry.unavailable)),
        activeReservedQty: serializeReservationQuantity(asScaledQuantity(activeReserved)),
        netReservableQty: serializeReservationQuantity(asScaledQuantity(netReservable)),
        activeReservationCount: batchResCount,
        lastProcessedSequence: entry.lastProcessedSequence,
        latestAuthoritativeBatchSequence: entry.latestAuthoritativeBatchSequence,
      }),
    );
  }

  if (contradictionIssues.length > 0) {
    return makeBlockedResult('stale_or_unverifiable', contradictionIssues, baseCtx);
  }

  // 8. Delegate eligibility, expiry boundary, and FEFO ordering EXCLUSIVELY to P3.4.5.
  let fefoPlan;
  try {
    fefoPlan = planFefoAllocation({
      tenantId,
      productId,
      ...(request.baseUnitId !== undefined ? { baseUnitId: request.baseUnitId } : {}),
      requestedQuantity: requestedQtyStr,
      businessDate: effectiveExpiryCutoffDate,
      policy: {
        expiryBoundaryPolicy: ExpiryBoundaryPolicy.After,
        expiryTrackingRequired: request.expiryTrackingRequired,
      },
      candidates: fefoCandidates,
      projectionCompleteness,
    });
  } catch (err) {
    if (err instanceof InventoryError) {
      const mappedStatus: ReservationBlockedPlanResult['status'] =
        err.code === InventoryErrorCode.TenantMismatch ||
        err.code === InventoryErrorCode.BaseUnitMismatch
          ? 'ownership_mismatch'
          : err.code === InventoryErrorCode.NegativeStockForbidden ||
              err.code === InventoryErrorCode.InvariantViolation
            ? 'stale_or_unverifiable'
            : 'invalid_input';
      return makeBlockedResult(
        mappedStatus,
        [{ code: err.code, message: err.message }],
        baseCtx,
      );
    }
    throw err;
  }

  // 9. Exhaustive discriminated union result (never authorize partial reservation or execution).
  if (fefoPlan.hasShortfall) {
    return Object.freeze({
      status: 'insufficient_stock',
      tenantId,
      productId,
      baseUnitId: fefoPlan.baseUnitId,
      availabilityBasis,
      requestedQty: fefoPlan.requestedQty,
      allocatableQty: fefoPlan.totalAllocatedQty,
      shortfallQty: fefoPlan.remainingUnallocatedQty,
      businessDate,
      effectiveExpiryCutoffDate,
      policyConfig,
      executionAuthorized: false,
      mutatedState: false,
      isCompleteAndTrustworthy: true,
      partialReservationAuthorized: false,
      excludedBatches: fefoPlan.excludedBatches,
      batchAccounting: Object.freeze(batchAccounting),
      excludedTerminalReservationCount,
      activeReservationCount,
      projectionCompleteness: fefoPlan.projectionCompleteness,
      issues: Object.freeze([
        Object.freeze({
          code: 'INSUFFICIENT_RESERVABLE_STOCK',
          message: `Requested ${fefoPlan.requestedQty} exceeds net reservable eligible quantity ${fefoPlan.totalAllocatedQty} (shortfall ${fefoPlan.remainingUnallocatedQty}).`,
        }),
      ]),
    });
  }

  return Object.freeze({
    status: 'allocated',
    tenantId,
    productId,
    baseUnitId: fefoPlan.baseUnitId,
    availabilityBasis,
    requestedQty: fefoPlan.requestedQty,
    totalAllocatedQty: fefoPlan.totalAllocatedQty,
    remainingUnallocatedQty: '0',
    businessDate,
    effectiveExpiryCutoffDate,
    policyConfig,
    executionAuthorized: false,
    mutatedState: false,
    isCompleteAndTrustworthy: true,
    partialReservationAuthorized: false,
    allocations: fefoPlan.allocations,
    excludedBatches: fefoPlan.excludedBatches,
    batchAccounting: Object.freeze(batchAccounting),
    excludedTerminalReservationCount,
    activeReservationCount,
    projectionCompleteness: fefoPlan.projectionCompleteness,
    issues: Object.freeze([]),
  });
}
