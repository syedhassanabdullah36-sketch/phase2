/**
 * Pure, Deterministic Advisory Replenishment Recommendation Rules
 * for DISTROVA Phase 2 (P3.7.4-B).
 *
 * DB-agnostic, isomorphic, strictly read-only, deterministic, and non-mutating.
 *
 * Reuses existing canonical authorities without duplication:
 * - P3.7.4-A (`replenishmentPlanningContracts.ts`):
 *   `ADVISORY_PLANNING_NON_CLAIMS`, `mapInputOutcomeToPlanningOutcome`,
 *   `validateAdvisoryReplenishmentPlanningInput`, types
 * - P3.7.2-C1 (`planningContracts.ts`):
 *   `PlanningOutcome`, `PlanningBatchPositionRef`, `PolicyReference`,
 *   `ReplenishmentPlanId`, `PlanningEvidenceId`, `PolicyId`
 * - P3.3 (`inventory.ts`):
 *   `MAX_INVENTORY_SCALED_QUANTITY`, `parseInventoryScaledQuantity`
 * - Foundation (`warehouse.ts`, `transferContracts.ts`, `batchInventory.ts`):
 *   `WarehouseAttributionRef`, `TransferId`, `BatchId`
 *
 * STRICT SCOPE BOUNDARIES (P3.7.4-B):
 * - Pure deterministic advisory replenishment evaluation ONLY.
 * - NO donor ranking, multi-donor transfer allocation, or transfer plan
 *   creation (deferred to Session C+).
 * - NO automated demand forecasting, invented safety-stock/min/target/buffer
 *   defaults, or silent null-to-zero coercion.
 * - NO database, schema, migrations, API routes, UI, stock posting, or
 *   reservation mutation (`WAREHOUSE_POSTING_DISABLED` remains intact).
 * - NEVER calls `Date.now()`, `Math.random()`, `localeCompare()`, or reads
 *   host timezone. All quantities use exact `BigInt` scaled integer math
 *   (`QUANTITY_SCALE = 1000`).
 */

import {
  MAX_INVENTORY_SCALED_QUANTITY,
  parseInventoryScaledQuantity,
} from './inventory.ts';
import {
  PlanningOutcome,
  type PlanningBatchPositionRef,
  type PlanningEvidenceId,
  type PolicyId,
  type PolicyReference,
  type ReplenishmentPlanId,
} from './planningContracts.ts';
import {
  ADVISORY_PLANNING_NON_CLAIMS,
  mapInputOutcomeToPlanningOutcome,
  validateAdvisoryReplenishmentPlanningInput,
  type AdvisoryPlanningNonClaims,
  type AdvisoryReplenishmentPlanningInput,
  type ReplenishmentInputIssue,
  type ReplenishmentInputValidationOutcome,
} from './replenishmentPlanningContracts.ts';
import type { TransferId } from './transferContracts.ts';
import type { WarehouseAttributionRef } from './warehouse.ts';

// ---------------------------------------------------------------------------
// Reason Codes & Types
// ---------------------------------------------------------------------------

export enum ReplenishmentRecommendationCode {
  RecommendedReplenishment = 'REPLEN_REC_RECOMMENDED',
  NoReplenishmentRequired = 'REPLEN_REC_NOT_REQUIRED',
  TriggerReachedTargetUnconfigured = 'REPLEN_REC_TRIGGER_TARGET_UNCONFIGURED',
  NoTriggerPolicyConfigured = 'REPLEN_REC_NO_TRIGGER_POLICY',
  OverReserved = 'REPLEN_REC_OVER_RESERVED',
  BasisBreakdownMismatch = 'REPLEN_REC_BASIS_BREAKDOWN_MISMATCH',
  PendingTransferOtherWarehouse = 'REPLEN_REC_PENDING_OTHER_WAREHOUSE',
  PendingTransferBatchMismatch = 'REPLEN_REC_PENDING_BATCH_MISMATCH',
  ShortageWithNegativeNetPosition = 'REPLEN_REC_NEGATIVE_NET_POSITION',
  MoqMultipleRoundedUp = 'REPLEN_REC_MOQ_ROUNDED_UP',
  DemandObservationRecorded = 'REPLEN_REC_DEMAND_CONTEXT_RECORDED',
  DonorSurplusDerived = 'REPLEN_REC_DONOR_SURPLUS_DERIVED',
  DonorSurplusUnavailable = 'REPLEN_REC_DONOR_SURPLUS_UNAVAILABLE',
  DonorSurplusClaimMismatch = 'REPLEN_REC_DONOR_CLAIM_MISMATCH',
  OverflowGuard = 'REPLEN_REC_QUANTITY_OVERFLOW',
  InputValidationFailed = 'REPLEN_REC_INPUT_VALIDATION_FAILED',
}

export type TriggerPolicySource =
  | 'minimum_stock_qty'
  | 'reorder_point_qty'
  | 'max_of_minimum_and_reorder';

export interface DestinationAvailabilityBreakdown {
  readonly physicalAvailableQty: string;
  readonly activeReservedQty: string;
  readonly blockedUnavailableQty: string;
  readonly reservationSubtractedOnce: true;
}

export interface ReplenishmentEvaluationOptions {
  readonly destinationAvailabilityBreakdown?: DestinationAvailabilityBreakdown;
}

export interface ReplenishmentRecommendationReason {
  readonly code: ReplenishmentRecommendationCode;
  readonly severity: 'blocking' | 'warning' | 'info';
  readonly message: string;
  readonly evidenceIds: readonly PlanningEvidenceId[];
  readonly policyId: PolicyId | null;
}

export interface ExcludedPendingTransferRef {
  readonly transferId: TransferId;
  readonly reason:
    | ReplenishmentRecommendationCode.PendingTransferOtherWarehouse
    | ReplenishmentRecommendationCode.PendingTransferBatchMismatch;
}

export interface ReplenishmentDonorSurplusSummary {
  readonly sourceWarehouse: WarehouseAttributionRef;
  readonly donorAvailableUnreservedQty: string | null;
  readonly donorOutboundPendingQty: string | null;
  readonly protectedBufferQty: string | null;
  readonly derivedSurplusQty: string | null;
  readonly claimedSurplusQty: string | null;
  readonly matchesClaimedSurplus: boolean | null;
  readonly status:
    | 'SURPLUS_DERIVED'
    | 'NO_SURPLUS'
    | 'SURPLUS_UNAVAILABLE'
    | 'CLAIM_MISMATCH';
}

export interface ReplenishmentCalculationBasis {
  readonly availabilityBasis: 'physical_available_minus_reserved_once';
  readonly destinationAvailableQty: string;
  readonly includedInboundPendingQty: string;
  readonly includedOutboundPendingQty: string;
  readonly includedPendingTransferCount: number;
  readonly excludedPendingTransferCount: number;
  /** Exact signed BigInt scaled integer string (may be negative — never clamped). */
  readonly netPositionQty: string;
  readonly triggerPolicySource: TriggerPolicySource | null;
  readonly triggerThresholdQty: string | null;
  readonly safetyStockQty: string | null;
  readonly targetStockQty: string | null;
  readonly minimumOrderMultipleQty: string | null;
  readonly rawShortfallQty: string | null;
  readonly surplusAboveTriggerQty: string | null;
  readonly observedDemandQty: string | null;
  readonly demandWindowStartDate: string | null;
  readonly demandWindowEndDate: string | null;
  readonly demandTimezone: string | null;
}

export interface ReplenishmentRecommendationResult {
  readonly planId: ReplenishmentPlanId | null;
  readonly outcome: PlanningOutcome;
  readonly validationOutcome: ReplenishmentInputValidationOutcome;
  readonly replenishmentRequired: boolean | null;
  /** Exact scaled integer string (`QUANTITY_SCALE = 1000`), or null if blocked/unconfigured. */
  readonly recommendedQty: string | null;
  readonly destinationWarehouse: WarehouseAttributionRef | null;
  readonly position: PlanningBatchPositionRef | null;
  readonly calculation: ReplenishmentCalculationBasis | null;
  readonly includedTransferRefs: readonly TransferId[];
  readonly excludedTransferRefs: readonly ExcludedPendingTransferRef[];
  readonly donorSummaries: readonly ReplenishmentDonorSurplusSummary[];
  readonly policyRefs: readonly PolicyReference[];
  readonly reasons: readonly ReplenishmentRecommendationReason[];
  readonly inputIssues: readonly ReplenishmentInputIssue[];
  readonly nonClaims: AdvisoryPlanningNonClaims;
}

// ---------------------------------------------------------------------------
// Internal Pure Helpers (Zero Date.now(), Zero localeCompare(), Zero Floats)
// ---------------------------------------------------------------------------

const ALLOWED_BREAKDOWN_KEYS = new Set([
  'physicalAvailableQty',
  'activeReservedQty',
  'blockedUnavailableQty',
  'reservationSubtractedOnce',
]);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function utf16Compare(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function deepFreeze<T>(value: T): T {
  if (value === null || typeof value !== 'object') {
    return value;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      deepFreeze(item);
    }
    return Object.freeze(value);
  }
  for (const key of Object.keys(value as Record<string, unknown>)) {
    deepFreeze((value as Record<string, unknown>)[key]);
  }
  return Object.freeze(value);
}

function sortReasons(
  reasons: readonly ReplenishmentRecommendationReason[],
): readonly ReplenishmentRecommendationReason[] {
  return [...reasons].sort((a, b) => {
    const codeCmp = utf16Compare(a.code, b.code);
    if (codeCmp !== 0) return codeCmp;
    return utf16Compare(a.message, b.message);
  });
}

function makeReason(
  code: ReplenishmentRecommendationCode,
  severity: 'blocking' | 'warning' | 'info',
  message: string,
  options?: {
    readonly evidenceIds?: readonly PlanningEvidenceId[];
    readonly policyId?: PolicyId | null;
  },
): ReplenishmentRecommendationReason {
  const uniqueIds = options?.evidenceIds
    ? Array.from(new Set(options.evidenceIds)).sort(utf16Compare)
    : [];
  return {
    code,
    severity,
    message,
    evidenceIds: uniqueIds,
    policyId: options?.policyId ?? null,
  };
}

function collectPolicyRefs(input: AdvisoryReplenishmentPlanningInput): readonly PolicyReference[] {
  const byKey = new Map<string, PolicyReference>();
  const add = (ref: PolicyReference): void => {
    const key = `${ref.policyId.length}:${ref.policyId}|${ref.policyDomain.length}:${ref.policyDomain}`;
    if (!byKey.has(key)) {
      byKey.set(key, ref);
    }
  };
  add(input.thresholdPolicy.policyRef);
  for (const donor of input.candidateDonors) {
    add(donor.protectionPolicy.policyRef);
  }
  if (input.policyEnvelope !== null) {
    for (const ref of input.policyEnvelope.policyRefs) {
      add(ref);
    }
  }
  return Array.from(byKey.entries())
    .sort((a, b) => utf16Compare(a[0], b[0]))
    .map((entry) => entry[1]);
}

function parseNonNeg(raw: string): bigint {
  return BigInt(raw);
}

function withinSignedBigIntBounds(value: bigint): boolean {
  return value >= -MAX_INVENTORY_SCALED_QUANTITY && value <= MAX_INVENTORY_SCALED_QUANTITY;
}

function validateAvailabilityBreakdown(
  raw: unknown,
  expectedDestAvailable: bigint,
  stockEvidenceId: PlanningEvidenceId,
): { readonly ok: true } | { readonly ok: false; readonly outcome: PlanningOutcome; readonly reason: ReplenishmentRecommendationReason } {
  if (!isPlainObject(raw)) {
    return {
      ok: false,
      outcome: PlanningOutcome.Blocked,
      reason: makeReason(
        ReplenishmentRecommendationCode.BasisBreakdownMismatch,
        'blocking',
        'destinationAvailabilityBreakdown must be a plain object.',
        { evidenceIds: [stockEvidenceId] },
      ),
    };
  }
  for (const key of Object.keys(raw)) {
    if (!ALLOWED_BREAKDOWN_KEYS.has(key)) {
      return {
        ok: false,
        outcome: PlanningOutcome.Blocked,
        reason: makeReason(
          ReplenishmentRecommendationCode.BasisBreakdownMismatch,
          'blocking',
          `Unexpected field "${key}" in destinationAvailabilityBreakdown.`,
          { evidenceIds: [stockEvidenceId] },
        ),
      };
    }
  }
  if (raw.reservationSubtractedOnce !== true) {
    return {
      ok: false,
      outcome: PlanningOutcome.Blocked,
      reason: makeReason(
        ReplenishmentRecommendationCode.BasisBreakdownMismatch,
        'blocking',
        'destinationAvailabilityBreakdown.reservationSubtractedOnce must literally be true.',
        { evidenceIds: [stockEvidenceId] },
      ),
    };
  }
  const phys = parseInventoryScaledQuantity(raw.physicalAvailableQty, {
    allowNegative: false,
    fieldName: 'physicalAvailableQty',
  });
  const resv = parseInventoryScaledQuantity(raw.activeReservedQty, {
    allowNegative: false,
    fieldName: 'activeReservedQty',
  });
  const blocked = parseInventoryScaledQuantity(raw.blockedUnavailableQty, {
    allowNegative: false,
    fieldName: 'blockedUnavailableQty',
  });
  if (!phys.valid || !resv.valid || !blocked.valid) {
    return {
      ok: false,
      outcome: PlanningOutcome.Blocked,
      reason: makeReason(
        ReplenishmentRecommendationCode.BasisBreakdownMismatch,
        'blocking',
        'destinationAvailabilityBreakdown quantities must be valid non-negative scaled integer strings.',
        { evidenceIds: [stockEvidenceId] },
      ),
    };
  }
  const physBig = BigInt(phys.value);
  const resvBig = BigInt(resv.value);
  if (resvBig > physBig) {
    return {
      ok: false,
      outcome: PlanningOutcome.ConflictingEvidence,
      reason: makeReason(
        ReplenishmentRecommendationCode.OverReserved,
        'blocking',
        `Active reserved quantity (${resvBig.toString()}) exceeds physical available quantity (${physBig.toString()}).`,
        { evidenceIds: [stockEvidenceId] },
      ),
    };
  }
  const net = physBig - resvBig;
  if (net !== expectedDestAvailable) {
    return {
      ok: false,
      outcome: PlanningOutcome.ConflictingEvidence,
      reason: makeReason(
        ReplenishmentRecommendationCode.BasisBreakdownMismatch,
        'blocking',
        `Breakdown net (${net.toString()}) does not match destinationAvailableUnreservedQty (${expectedDestAvailable.toString()}).`,
        { evidenceIds: [stockEvidenceId] },
      ),
    };
  }
  return { ok: true };
}

function summarizeDonors(
  input: AdvisoryReplenishmentPlanningInput,
): {
  readonly summaries: readonly ReplenishmentDonorSurplusSummary[];
  readonly reasons: ReplenishmentRecommendationReason[];
  readonly hasClaimMismatch: boolean;
} {
  const reasons: ReplenishmentRecommendationReason[] = [];
  const summaries: ReplenishmentDonorSurplusSummary[] = [];
  let hasClaimMismatch = false;

  const sortedDonors = [...input.candidateDonors].sort((a, b) =>
    utf16Compare(a.candidate.sourceWarehouse.warehouseId, b.candidate.sourceWarehouse.warehouseId),
  );

  for (const donor of sortedDonors) {
    const wh = donor.candidate.sourceWarehouse;
    const availRaw = donor.donorAvailableUnreservedQty;
    const outboundRaw = donor.donorOutboundPendingQty;
    const bufferRaw = donor.protectionPolicy.protectedBufferQty;
    const claimedRaw = donor.candidate.claimedSurplusQty;

    if (availRaw === null || outboundRaw === null || bufferRaw === null) {
      summaries.push({
        sourceWarehouse: wh,
        donorAvailableUnreservedQty: availRaw,
        donorOutboundPendingQty: outboundRaw,
        protectedBufferQty: bufferRaw,
        derivedSurplusQty: null,
        claimedSurplusQty: claimedRaw,
        matchesClaimedSurplus: null,
        status: 'SURPLUS_UNAVAILABLE',
      });
      reasons.push(
        makeReason(
          ReplenishmentRecommendationCode.DonorSurplusUnavailable,
          'warning',
          `Donor "${wh.warehouseId}" surplus cannot be derived because required availability, outbound-pending, or protected-buffer input is null.`,
          {
            evidenceIds: [donor.candidate.surplusEvidence.evidenceId],
            policyId: donor.protectionPolicy.policyRef.policyId,
          },
        ),
      );
      continue;
    }

    const rawSurplus = parseNonNeg(availRaw) - parseNonNeg(outboundRaw) - parseNonNeg(bufferRaw);
    const derived = rawSurplus > 0n ? rawSurplus : 0n;
    const derivedStr = derived.toString();

    if (claimedRaw !== null && parseNonNeg(claimedRaw) !== derived) {
      hasClaimMismatch = true;
      summaries.push({
        sourceWarehouse: wh,
        donorAvailableUnreservedQty: availRaw,
        donorOutboundPendingQty: outboundRaw,
        protectedBufferQty: bufferRaw,
        derivedSurplusQty: derivedStr,
        claimedSurplusQty: claimedRaw,
        matchesClaimedSurplus: false,
        status: 'CLAIM_MISMATCH',
      });
      reasons.push(
        makeReason(
          ReplenishmentRecommendationCode.DonorSurplusClaimMismatch,
          'blocking',
          `Donor "${wh.warehouseId}" claimed surplus (${claimedRaw}) conflicts with derived surplus (${derivedStr}).`,
          {
            evidenceIds: [donor.candidate.surplusEvidence.evidenceId],
            policyId: donor.protectionPolicy.policyRef.policyId,
          },
        ),
      );
    } else {
      summaries.push({
        sourceWarehouse: wh,
        donorAvailableUnreservedQty: availRaw,
        donorOutboundPendingQty: outboundRaw,
        protectedBufferQty: bufferRaw,
        derivedSurplusQty: derivedStr,
        claimedSurplusQty: claimedRaw,
        matchesClaimedSurplus: claimedRaw === null ? null : true,
        status: derived > 0n ? 'SURPLUS_DERIVED' : 'NO_SURPLUS',
      });
      reasons.push(
        makeReason(
          ReplenishmentRecommendationCode.DonorSurplusDerived,
          'info',
          `Donor "${wh.warehouseId}" derived surplus is ${derivedStr}.`,
          {
            evidenceIds: [donor.candidate.surplusEvidence.evidenceId],
            policyId: donor.protectionPolicy.policyRef.policyId,
          },
        ),
      );
    }
  }

  return { summaries, reasons, hasClaimMismatch };
}

// ---------------------------------------------------------------------------
// Public Pure Deterministic Evaluator
// ---------------------------------------------------------------------------

/**
 * Evaluates a caller-parameterized advisory replenishment recommendation by
 * strictly reusing P3.7.4-A validation and exact `BigInt` scaled-integer math.
 *
 * Zero invented forecasts, zero default thresholds, zero silent null-to-zero
 * coercion, zero mutation of caller inputs.
 */
export function evaluateReplenishmentRecommendation(
  rawInput: unknown,
  options?: ReplenishmentEvaluationOptions,
): ReplenishmentRecommendationResult {
  const validation = validateAdvisoryReplenishmentPlanningInput(rawInput);

  if (!validation.valid) {
    const rawObj = isPlainObject(rawInput) ? rawInput : null;
    const rawPlanId =
      rawObj && typeof rawObj.planId === 'string' && rawObj.planId.length > 0
        ? (rawObj.planId as ReplenishmentPlanId)
        : null;
    return deepFreeze({
      planId: rawPlanId,
      outcome: mapInputOutcomeToPlanningOutcome(validation.outcome),
      validationOutcome: validation.outcome,
      replenishmentRequired: null,
      recommendedQty: null,
      destinationWarehouse: null,
      position: null,
      calculation: null,
      includedTransferRefs: [],
      excludedTransferRefs: [],
      donorSummaries: [],
      policyRefs: [],
      reasons: sortReasons([
        makeReason(
          ReplenishmentRecommendationCode.InputValidationFailed,
          'blocking',
          `Input validation failed with outcome "${validation.outcome}" (${validation.issues.length} issue(s)).`,
        ),
      ]),
      inputIssues: validation.issues,
      nonClaims: ADVISORY_PLANNING_NON_CLAIMS,
    });
  }

  const input = validation.value;
  const policyRefs = collectPolicyRefs(input);
  const reasons: ReplenishmentRecommendationReason[] = [];
  const destAvail = parseNonNeg(input.destinationAvailableUnreservedQty!);

  if (options?.destinationAvailabilityBreakdown !== undefined) {
    const bdCheck = validateAvailabilityBreakdown(
      options.destinationAvailabilityBreakdown,
      destAvail,
      input.stockEvidence.evidenceId,
    );
    if (!bdCheck.ok) {
      return deepFreeze({
        planId: input.planId,
        outcome: bdCheck.outcome,
        validationOutcome: validation.outcome,
        replenishmentRequired: null,
        recommendedQty: null,
        destinationWarehouse: input.destinationWarehouse,
        position: input.position,
        calculation: null,
        includedTransferRefs: [],
        excludedTransferRefs: [],
        donorSummaries: [],
        policyRefs,
        reasons: sortReasons([bdCheck.reason]),
        inputIssues: [],
        nonClaims: ADVISORY_PLANNING_NON_CLAIMS,
      });
    }
  }

  // Partition pending transfers strictly by destination warehouse and batch identity
  let inboundPending = 0n;
  let outboundPending = 0n;
  const includedTransferIds: TransferId[] = [];
  const excludedTransferRefs: ExcludedPendingTransferRef[] = [];

  for (const pt of input.pendingTransfers) {
    if (pt.ref.warehouse.warehouseId !== input.destinationWarehouse.warehouseId) {
      excludedTransferRefs.push({
        transferId: pt.ref.transferId,
        reason: ReplenishmentRecommendationCode.PendingTransferOtherWarehouse,
      });
      reasons.push(
        makeReason(
          ReplenishmentRecommendationCode.PendingTransferOtherWarehouse,
          'info',
          `Excluded pending transfer "${pt.ref.transferId}" targeting warehouse "${pt.ref.warehouse.warehouseId}".`,
          { evidenceIds: [pt.evidence.evidenceId] },
        ),
      );
      continue;
    }
    if (input.position.trackingMode === 'batch_tracked' && pt.batchId !== input.position.batchId) {
      excludedTransferRefs.push({
        transferId: pt.ref.transferId,
        reason: ReplenishmentRecommendationCode.PendingTransferBatchMismatch,
      });
      reasons.push(
        makeReason(
          ReplenishmentRecommendationCode.PendingTransferBatchMismatch,
          'info',
          `Excluded pending transfer "${pt.ref.transferId}" for non-matching batch "${pt.batchId}".`,
          { evidenceIds: [pt.evidence.evidenceId] },
        ),
      );
      continue;
    }
    const qty = parseNonNeg(pt.ref.quantity);
    if (pt.ref.direction === 'inbound') {
      inboundPending += qty;
    } else {
      outboundPending += qty;
    }
    includedTransferIds.push(pt.ref.transferId);
  }

  includedTransferIds.sort(utf16Compare);
  excludedTransferRefs.sort((a, b) => {
    const idCmp = utf16Compare(a.transferId, b.transferId);
    if (idCmp !== 0) return idCmp;
    return utf16Compare(a.reason, b.reason);
  });

  const netPosition = destAvail + inboundPending - outboundPending;
  if (
    !withinSignedBigIntBounds(inboundPending) ||
    !withinSignedBigIntBounds(outboundPending) ||
    !withinSignedBigIntBounds(netPosition)
  ) {
    return deepFreeze({
      planId: input.planId,
      outcome: PlanningOutcome.Blocked,
      validationOutcome: validation.outcome,
      replenishmentRequired: null,
      recommendedQty: null,
      destinationWarehouse: input.destinationWarehouse,
      position: input.position,
      calculation: null,
      includedTransferRefs: includedTransferIds,
      excludedTransferRefs,
      donorSummaries: [],
      policyRefs,
      reasons: sortReasons([
        ...reasons,
        makeReason(
          ReplenishmentRecommendationCode.OverflowGuard,
          'blocking',
          'Pending transfer sum or net position exceeds MAX_INVENTORY_SCALED_QUANTITY.',
          { evidenceIds: [input.stockEvidence.evidenceId] },
        ),
      ]),
      inputIssues: [],
      nonClaims: ADVISORY_PLANNING_NON_CLAIMS,
    });
  }

  const tp = input.thresholdPolicy;
  const minQty = tp.minimumStockQty !== null ? parseNonNeg(tp.minimumStockQty) : null;
  const ropQty = tp.reorderPointQty !== null ? parseNonNeg(tp.reorderPointQty) : null;
  const safetyQty = tp.safetyStockQty !== null ? parseNonNeg(tp.safetyStockQty) : null;
  const targetQty = tp.targetStockQty !== null ? parseNonNeg(tp.targetStockQty) : null;
  const moqQty =
    tp.minimumOrderMultipleQty !== null ? parseNonNeg(tp.minimumOrderMultipleQty) : null;

  // Summarize donors deterministically (read-only; no ranking/allocation in Session B)
  const donorResult = summarizeDonors(input);
  reasons.push(...donorResult.reasons);

  // Attach demand observation context strictly without forecasting
  const dem = input.demandObservation;
  if (dem !== null) {
    reasons.push(
      makeReason(
        ReplenishmentRecommendationCode.DemandObservationRecorded,
        'info',
        `Recorded historical demand observation (${dem.observedDemandQty}) for ${dem.context.windowStartDate}..${dem.context.windowEndDate} (${dem.context.timezone}); not a forecast.`,
        { evidenceIds: [dem.context.evidence.evidenceId] },
      ),
    );
  }

  let triggerSource: TriggerPolicySource | null = null;
  let triggerQty: bigint | null = null;
  if (minQty !== null && ropQty !== null) {
    triggerQty = minQty >= ropQty ? minQty : ropQty;
    triggerSource = 'max_of_minimum_and_reorder';
  } else if (minQty !== null) {
    triggerQty = minQty;
    triggerSource = 'minimum_stock_qty';
  } else if (ropQty !== null) {
    triggerQty = ropQty;
    triggerSource = 'reorder_point_qty';
  }

  const baseCalc = {
    availabilityBasis: 'physical_available_minus_reserved_once' as const,
    destinationAvailableQty: destAvail.toString(),
    includedInboundPendingQty: inboundPending.toString(),
    includedOutboundPendingQty: outboundPending.toString(),
    includedPendingTransferCount: includedTransferIds.length,
    excludedPendingTransferCount: excludedTransferRefs.length,
    netPositionQty: netPosition.toString(),
    triggerPolicySource: triggerSource,
    triggerThresholdQty: triggerQty !== null ? triggerQty.toString() : null,
    safetyStockQty: safetyQty !== null ? safetyQty.toString() : null,
    targetStockQty: targetQty !== null ? targetQty.toString() : null,
    minimumOrderMultipleQty: moqQty !== null ? moqQty.toString() : null,
    observedDemandQty: dem !== null ? dem.observedDemandQty : null,
    demandWindowStartDate: dem !== null ? dem.context.windowStartDate : null,
    demandWindowEndDate: dem !== null ? dem.context.windowEndDate : null,
    demandTimezone: dem !== null ? dem.context.timezone : null,
  };

  if (donorResult.hasClaimMismatch) {
    return deepFreeze({
      planId: input.planId,
      outcome: PlanningOutcome.ConflictingEvidence,
      validationOutcome: validation.outcome,
      replenishmentRequired: null,
      recommendedQty: null,
      destinationWarehouse: input.destinationWarehouse,
      position: input.position,
      calculation: {
        ...baseCalc,
        rawShortfallQty: null,
        surplusAboveTriggerQty: null,
      },
      includedTransferRefs: includedTransferIds,
      excludedTransferRefs,
      donorSummaries: donorResult.summaries,
      policyRefs,
      reasons: sortReasons(reasons),
      inputIssues: [],
      nonClaims: ADVISORY_PLANNING_NON_CLAIMS,
    });
  }

  if (triggerQty === null) {
    reasons.push(
      makeReason(
        ReplenishmentRecommendationCode.NoTriggerPolicyConfigured,
        'blocking',
        'Neither minimumStockQty nor reorderPointQty is configured; cannot determine replenishment trigger without inventing a policy default.',
        { policyId: tp.policyRef.policyId },
      ),
    );
    return deepFreeze({
      planId: input.planId,
      outcome: PlanningOutcome.PolicyPending,
      validationOutcome: validation.outcome,
      replenishmentRequired: null,
      recommendedQty: null,
      destinationWarehouse: input.destinationWarehouse,
      position: input.position,
      calculation: {
        ...baseCalc,
        rawShortfallQty: null,
        surplusAboveTriggerQty: null,
      },
      includedTransferRefs: includedTransferIds,
      excludedTransferRefs,
      donorSummaries: donorResult.summaries,
      policyRefs,
      reasons: sortReasons(reasons),
      inputIssues: [],
      nonClaims: ADVISORY_PLANNING_NON_CLAIMS,
    });
  }

  if (netPosition < 0n) {
    reasons.push(
      makeReason(
        ReplenishmentRecommendationCode.ShortageWithNegativeNetPosition,
        'warning',
        `Net position (${netPosition.toString()}) is negative because outbound pending transfers exceed available stock plus inbound pending transfers.`,
        { evidenceIds: [input.stockEvidence.evidenceId] },
      ),
    );
  }

  if (netPosition >= triggerQty) {
    const surplusAboveTrigger = netPosition - triggerQty;
    reasons.push(
      makeReason(
        ReplenishmentRecommendationCode.NoReplenishmentRequired,
        'info',
        `Net position (${netPosition.toString()}) meets or exceeds trigger threshold (${triggerQty.toString()}); surplus above trigger is ${surplusAboveTrigger.toString()}.`,
        { policyId: tp.policyRef.policyId },
      ),
    );
    return deepFreeze({
      planId: input.planId,
      outcome: PlanningOutcome.ReadyForReview,
      validationOutcome: validation.outcome,
      replenishmentRequired: false,
      recommendedQty: '0',
      destinationWarehouse: input.destinationWarehouse,
      position: input.position,
      calculation: {
        ...baseCalc,
        rawShortfallQty: '0',
        surplusAboveTriggerQty: surplusAboveTrigger.toString(),
      },
      includedTransferRefs: includedTransferIds,
      excludedTransferRefs,
      donorSummaries: donorResult.summaries,
      policyRefs,
      reasons: sortReasons(reasons),
      inputIssues: [],
      nonClaims: ADVISORY_PLANNING_NON_CLAIMS,
    });
  }

  if (targetQty === null) {
    reasons.push(
      makeReason(
        ReplenishmentRecommendationCode.TriggerReachedTargetUnconfigured,
        'blocking',
        `Net position (${netPosition.toString()}) is below trigger threshold (${triggerQty.toString()}), but targetStockQty is null; cannot invent an order-up-to target.`,
        { policyId: tp.policyRef.policyId },
      ),
    );
    return deepFreeze({
      planId: input.planId,
      outcome: PlanningOutcome.PolicyPending,
      validationOutcome: validation.outcome,
      replenishmentRequired: true,
      recommendedQty: null,
      destinationWarehouse: input.destinationWarehouse,
      position: input.position,
      calculation: {
        ...baseCalc,
        rawShortfallQty: null,
        surplusAboveTriggerQty: '0',
      },
      includedTransferRefs: includedTransferIds,
      excludedTransferRefs,
      donorSummaries: donorResult.summaries,
      policyRefs,
      reasons: sortReasons(reasons),
      inputIssues: [],
      nonClaims: ADVISORY_PLANNING_NON_CLAIMS,
    });
  }

  const rawShortfall = targetQty - netPosition;
  if (!withinSignedBigIntBounds(rawShortfall)) {
    reasons.push(
      makeReason(
        ReplenishmentRecommendationCode.OverflowGuard,
        'blocking',
        'Computed raw shortfall exceeds MAX_INVENTORY_SCALED_QUANTITY.',
        { policyId: tp.policyRef.policyId },
      ),
    );
    return deepFreeze({
      planId: input.planId,
      outcome: PlanningOutcome.Blocked,
      validationOutcome: validation.outcome,
      replenishmentRequired: null,
      recommendedQty: null,
      destinationWarehouse: input.destinationWarehouse,
      position: input.position,
      calculation: {
        ...baseCalc,
        rawShortfallQty: null,
        surplusAboveTriggerQty: '0',
      },
      includedTransferRefs: includedTransferIds,
      excludedTransferRefs,
      donorSummaries: donorResult.summaries,
      policyRefs,
      reasons: sortReasons(reasons),
      inputIssues: [],
      nonClaims: ADVISORY_PLANNING_NON_CLAIMS,
    });
  }

  let recommended = rawShortfall;
  if (moqQty !== null && rawShortfall > 0n) {
    const remainder = rawShortfall % moqQty;
    if (remainder !== 0n) {
      recommended = rawShortfall + (moqQty - remainder);
      if (!withinSignedBigIntBounds(recommended)) {
        reasons.push(
          makeReason(
            ReplenishmentRecommendationCode.OverflowGuard,
            'blocking',
            'MOQ-rounded recommended quantity exceeds MAX_INVENTORY_SCALED_QUANTITY.',
            { policyId: tp.policyRef.policyId },
          ),
        );
        return deepFreeze({
          planId: input.planId,
          outcome: PlanningOutcome.Blocked,
          validationOutcome: validation.outcome,
          replenishmentRequired: null,
          recommendedQty: null,
          destinationWarehouse: input.destinationWarehouse,
          position: input.position,
          calculation: {
            ...baseCalc,
            rawShortfallQty: rawShortfall.toString(),
            surplusAboveTriggerQty: '0',
          },
          includedTransferRefs: includedTransferIds,
          excludedTransferRefs,
          donorSummaries: donorResult.summaries,
          policyRefs,
          reasons: sortReasons(reasons),
          inputIssues: [],
          nonClaims: ADVISORY_PLANNING_NON_CLAIMS,
        });
      }
      reasons.push(
        makeReason(
          ReplenishmentRecommendationCode.MoqMultipleRoundedUp,
          'info',
          `Rounded raw shortfall (${rawShortfall.toString()}) up to MOQ multiple ${moqQty.toString()} -> ${recommended.toString()}.`,
          { policyId: tp.policyRef.policyId },
        ),
      );
    }
  }

  reasons.push(
    makeReason(
      ReplenishmentRecommendationCode.RecommendedReplenishment,
      'info',
      `Net position (${netPosition.toString()}) is below trigger (${triggerQty.toString()}); advisory recommendation to target (${targetQty.toString()}) is ${recommended.toString()}.`,
      { policyId: tp.policyRef.policyId },
    ),
  );

  return deepFreeze({
    planId: input.planId,
    outcome: PlanningOutcome.ReadyForReview,
    validationOutcome: validation.outcome,
    replenishmentRequired: true,
    recommendedQty: recommended.toString(),
    destinationWarehouse: input.destinationWarehouse,
    position: input.position,
    calculation: {
      ...baseCalc,
      rawShortfallQty: rawShortfall.toString(),
      surplusAboveTriggerQty: '0',
    },
    includedTransferRefs: includedTransferIds,
    excludedTransferRefs,
    donorSummaries: donorResult.summaries,
    policyRefs,
    reasons: sortReasons(reasons),
    inputIssues: [],
    nonClaims: ADVISORY_PLANNING_NON_CLAIMS,
  });
}
