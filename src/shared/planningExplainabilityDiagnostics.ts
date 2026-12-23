/**
 * Pure, Deterministic Planning Explainability & Risk Diagnostics
 * for DISTROVA Phase 2 (P3.7.4-E).
 *
 * DB-agnostic, isomorphic, strictly read-only, deterministic, and non-mutating.
 *
 * Reuses P3.7.4 A–D outputs directly without duplicating calculation engines:
 * - P3.7.4-A (`replenishmentPlanningContracts.ts`):
 *   `ADVISORY_PLANNING_NON_CLAIMS`, `AdvisoryPlanningNonClaims`
 * - P3.7.4-B (`replenishmentRecommendationRules.ts`):
 *   `ReplenishmentRecommendationCode`, `ReplenishmentRecommendationResult`
 * - P3.7.4-C (`transferQuantityPlanning.ts`):
 *   `TransferQuantityPlanCode`, `TransferQuantityPlanResult`
 * - P3.7.4-D (`batchFefoReservationPlanning.ts`):
 *   `BatchFefoReservationCode`, `BatchFefoReservationPlanningResult`
 * - P3.7.2-C1 (`planningContracts.ts`): `PlanningOutcome`
 *
 * STRICT SCOPE BOUNDARIES (P3.7.4-E):
 * - Synthesizes factual explanations, evidence-backed risk diagnostics,
 *   cross-stage contradiction checks, and verbatim traceability ONLY.
 * - Does NOT compute replenishment recommendations, transfer quantities,
 *   FEFO rankings, availability balances, or invented risk scores/thresholds.
 * - Strictly separates factual evidence findings (`evidence_derived`,
 *   `policy_status`) from caller-supplied assumptions (`caller_assumption`).
 * - NO DB, migrations, API, UI, persisted diagnostics, stock posting,
 *   transfer creation, or reservation mutation.
 * - NEVER calls `Date.now()`, `Math.random()`, `localeCompare()`, or reads
 *   host timezone.
 * - Preserves `WAREHOUSE_POSTING_DISABLED`, `HIGH-01`, and all inherited
 *   findings and production blockers.
 */

import {
  BatchFefoReservationCode,
  type BatchFefoReservationPlanningResult,
} from './batchFefoReservationPlanning.ts';
import { PlanningOutcome } from './planningContracts.ts';
import {
  ADVISORY_PLANNING_NON_CLAIMS,
  type AdvisoryPlanningNonClaims,
} from './replenishmentPlanningContracts.ts';
import {
  ReplenishmentRecommendationCode,
  type ReplenishmentRecommendationResult,
} from './replenishmentRecommendationRules.ts';
import {
  TransferQuantityPlanCode,
  type TransferQuantityPlanResult,
} from './transferQuantityPlanning.ts';

// ---------------------------------------------------------------------------
// Types & Diagnostic Taxonomy
// ---------------------------------------------------------------------------

export type DiagnosticSeverity = 'critical' | 'error' | 'warning' | 'info';

export type DiagnosticEpistemicBasis =
  | 'evidence_derived'
  | 'policy_status'
  | 'caller_assumption';

export type PlanningStage = 'replenishment' | 'transfer_quantity' | 'batch_fefo_reservation' | 'cross_stage';

export type PlanningRiskCategory =
  | 'stock_shortage'
  | 'reservation_pressure'
  | 'expiry_exposure'
  | 'insufficient_source_surplus'
  | 'inbound_dependency'
  | 'missing_or_stale_evidence'
  | 'conflicting_evidence'
  | 'policy_pending'
  | 'scope_or_validation_block'
  | 'contradictory_plan_outputs'
  | 'caller_assumption';

export enum PlanningDiagnosticCode {
  NoPlanningInputs = 'DIAG_NO_PLANNING_INPUTS',
  MalformedInput = 'DIAG_MALFORMED_INPUT',
  StockShortageNegativeNet = 'DIAG_STOCK_SHORTAGE_NEGATIVE_NET',
  StockShortageBelowTrigger = 'DIAG_STOCK_SHORTAGE_BELOW_TRIGGER',
  ReservationOverAllocated = 'DIAG_RESERVATION_OVER_ALLOCATED',
  ReservationConsumesAllEligible = 'DIAG_RESERVATION_CONSUMES_ALL_ELIGIBLE',
  ReservationAppliedOnce = 'DIAG_RESERVATION_APPLIED_ONCE',
  ExpiryExpiredExcluded = 'DIAG_EXPIRY_EXPIRED_EXCLUDED',
  ExpiryNearExpiryReview = 'DIAG_EXPIRY_NEAR_EXPIRY_REVIEW',
  ExpiryNearExpiryExcluded = 'DIAG_EXPIRY_NEAR_EXPIRY_EXCLUDED',
  BatchLifecycleExcluded = 'DIAG_BATCH_LIFECYCLE_EXCLUDED',
  SourceSurplusConstrained = 'DIAG_SOURCE_SURPLUS_CONSTRAINED',
  ExistingClaimsConstrained = 'DIAG_EXISTING_CLAIMS_CONSTRAINED',
  BatchEligibilityConstrained = 'DIAG_BATCH_ELIGIBILITY_CONSTRAINED',
  DonorSurplusUnavailable = 'DIAG_DONOR_SURPLUS_UNAVAILABLE',
  RejectedShortfallPresent = 'DIAG_REJECTED_SHORTFALL_PRESENT',
  InboundPendingDependency = 'DIAG_INBOUND_PENDING_DEPENDENCY',
  MissingOrStaleEvidence = 'DIAG_MISSING_OR_STALE_EVIDENCE',
  ConflictingEvidence = 'DIAG_CONFLICTING_EVIDENCE',
  PolicyPending = 'DIAG_POLICY_PENDING',
  ScopeOrValidationBlocked = 'DIAG_SCOPE_OR_VALIDATION_BLOCKED',
  CrossStageIdentityMismatch = 'DIAG_CROSS_STAGE_IDENTITY_MISMATCH',
  CrossStageContradiction = 'DIAG_CROSS_STAGE_CONTRADICTION',
  ConservationViolation = 'DIAG_CONSERVATION_VIOLATION',
  CallerAssumptionUnverified = 'DIAG_CALLER_ASSUMPTION_UNVERIFIED',
}

export interface CallerAssumptionInput {
  readonly assumptionId: string;
  readonly statement: string;
  readonly sourceRef: string | null;
}

export interface CallerAssumptionEntry {
  readonly assumptionId: string;
  readonly statement: string;
  readonly sourceRef: string | null;
  readonly epistemicBasis: 'caller_assumption';
  readonly verifiedByEvidence: false;
}

export interface PlanningExplainabilityInput {
  readonly replenishmentResult: ReplenishmentRecommendationResult | null;
  readonly transferResult: TransferQuantityPlanResult | null;
  readonly batchResult: BatchFefoReservationPlanningResult | null;
  readonly callerAssumptions?: readonly CallerAssumptionInput[];
}

export interface PlanningOutcomeExplanation {
  readonly stage: Exclude<PlanningStage, 'cross_stage'>;
  readonly outcome: PlanningOutcome;
  readonly statusLabel: 'recommended' | 'limited' | 'rejected' | 'no_action' | 'unavailable';
  readonly summary: string;
  readonly recommendedQty: string | null;
  readonly limitingFactor: string | null;
  readonly rejectedQty: string | null;
  readonly reviewRequiredQty: string | null;
}

export interface PlanningRiskDiagnostic {
  readonly diagnosticKey: string;
  readonly code: PlanningDiagnosticCode;
  readonly category: PlanningRiskCategory;
  readonly severity: DiagnosticSeverity;
  readonly epistemicBasis: DiagnosticEpistemicBasis;
  readonly stage: PlanningStage;
  readonly subjectId: string;
  readonly message: string;
  readonly evidenceIds: readonly string[];
  readonly policyIds: readonly string[];
}

export interface PlanningTraceabilityRefs {
  readonly planIds: readonly string[];
  readonly tenantIds: readonly string[];
  readonly warehouseIds: readonly string[];
  readonly productIds: readonly string[];
  readonly unitIds: readonly string[];
  readonly batchIds: readonly string[];
  readonly transferIds: readonly string[];
  readonly evidenceIds: readonly string[];
  readonly policyIds: readonly string[];
}

export interface PlanningDiagnosticCounts {
  readonly critical: number;
  readonly error: number;
  readonly warning: number;
  readonly info: number;
  readonly total: number;
}

export interface PlanningExplainabilityReport {
  readonly overallOutcome: PlanningOutcome;
  readonly explanations: readonly PlanningOutcomeExplanation[];
  readonly diagnostics: readonly PlanningRiskDiagnostic[];
  readonly diagnosticCounts: PlanningDiagnosticCounts;
  /** Unique factual risk categories only (excludes `caller_assumption`). */
  readonly riskFlags: readonly Exclude<PlanningRiskCategory, 'caller_assumption'>[];
  /** Strictly segregated from factual evidence diagnostics. */
  readonly callerAssumptions: readonly CallerAssumptionEntry[];
  readonly traceability: PlanningTraceabilityRefs;
  readonly nonClaims: AdvisoryPlanningNonClaims;
}

// ---------------------------------------------------------------------------
// Internal Pure Helpers (Zero Date.now(), Zero localeCompare(), Zero Floats)
// ---------------------------------------------------------------------------

const SEVERITY_RANK: Readonly<Record<DiagnosticSeverity, number>> = {
  critical: 4,
  error: 3,
  warning: 2,
  info: 1,
};

const OUTCOME_PRIORITY: Readonly<Record<PlanningOutcome, number>> = {
  [PlanningOutcome.Blocked]: 6,
  [PlanningOutcome.ConflictingEvidence]: 5,
  [PlanningOutcome.StaleEvidence]: 4,
  [PlanningOutcome.InsufficientEvidence]: 3,
  [PlanningOutcome.PolicyPending]: 2,
  [PlanningOutcome.ReadyForReview]: 1,
};

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function utf16Compare(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function encodePart(value: string): string {
  return `${value.length}:${value}`;
}

function makeDiagnosticKey(
  code: PlanningDiagnosticCode,
  category: PlanningRiskCategory,
  stage: PlanningStage,
  subjectId: string,
  basis: DiagnosticEpistemicBasis,
): string {
  return [
    encodePart(code),
    encodePart(category),
    encodePart(stage),
    encodePart(subjectId),
    encodePart(basis),
  ].join('|');
}

function deepFreeze<T>(value: T): T {
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) {
    for (const item of value) deepFreeze(item);
    return Object.freeze(value);
  }
  for (const key of Object.keys(value as Record<string, unknown>)) {
    deepFreeze((value as Record<string, unknown>)[key]);
  }
  return Object.freeze(value);
}

function sortedUnique(items: Iterable<string>): readonly string[] {
  return Array.from(new Set(items)).sort(utf16Compare);
}

function parseBigIntSafe(raw: string | null | undefined): bigint | null {
  if (typeof raw !== 'string' || !/^-?\d+$/.test(raw)) return null;
  try {
    return BigInt(raw);
  } catch {
    return null;
  }
}

function escalateOutcome(curr: PlanningOutcome, next: PlanningOutcome): PlanningOutcome {
  return OUTCOME_PRIORITY[next] > OUTCOME_PRIORITY[curr] ? next : curr;
}

// ---------------------------------------------------------------------------
// Public Pure Deterministic Synthesizer
// ---------------------------------------------------------------------------

/**
 * Produces deterministic, evidence-backed explanations, risk diagnostics,
 * cross-stage contradiction checks, and verbatim traceability from P3.7.4
 * B–D planning outputs without duplicating any calculation engine or
 * inventing risk thresholds.
 */
export function buildPlanningExplainabilityReport(
  rawInput: unknown,
): PlanningExplainabilityReport {
  const diagMap = new Map<string, PlanningRiskDiagnostic>();
  const explanations: PlanningOutcomeExplanation[] = [];
  const callerAssumptions: CallerAssumptionEntry[] = [];

  const planIds = new Set<string>();
  const tenantIds = new Set<string>();
  const warehouseIds = new Set<string>();
  const productIds = new Set<string>();
  const unitIds = new Set<string>();
  const batchIds = new Set<string>();
  const transferIds = new Set<string>();
  const evidenceIds = new Set<string>();
  const policyIds = new Set<string>();

  const addDiag = (entry: Omit<PlanningRiskDiagnostic, 'diagnosticKey'>): void => {
    const key = makeDiagnosticKey(
      entry.code,
      entry.category,
      entry.stage,
      entry.subjectId,
      entry.epistemicBasis,
    );
    if (!diagMap.has(key)) {
      diagMap.set(key, {
        diagnosticKey: key,
        code: entry.code,
        category: entry.category,
        severity: entry.severity,
        epistemicBasis: entry.epistemicBasis,
        stage: entry.stage,
        subjectId: entry.subjectId,
        message: entry.message,
        evidenceIds: sortedUnique(entry.evidenceIds),
        policyIds: sortedUnique(entry.policyIds),
      });
    } else {
      // Merge unique traceability refs deterministically if identical diagnostic repeats
      const prev = diagMap.get(key)!;
      diagMap.set(key, {
        ...prev,
        severity:
          SEVERITY_RANK[entry.severity] > SEVERITY_RANK[prev.severity]
            ? entry.severity
            : prev.severity,
        evidenceIds: sortedUnique([...prev.evidenceIds, ...entry.evidenceIds]),
        policyIds: sortedUnique([...prev.policyIds, ...entry.policyIds]),
      });
    }
  };

  const finalize = (overallOutcome: PlanningOutcome): PlanningExplainabilityReport => {
    const diagnostics = Array.from(diagMap.values()).sort((a, b) => {
      const sev = SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity];
      if (sev !== 0) return sev;
      const code = utf16Compare(a.code, b.code);
      if (code !== 0) return code;
      return utf16Compare(a.diagnosticKey, b.diagnosticKey);
    });

    let critical = 0;
    let error = 0;
    let warning = 0;
    let info = 0;
    const factualRisks = new Set<Exclude<PlanningRiskCategory, 'caller_assumption'>>();
    for (const d of diagnostics) {
      if (d.severity === 'critical') critical += 1;
      else if (d.severity === 'error') error += 1;
      else if (d.severity === 'warning') warning += 1;
      else info += 1;
      if (d.category !== 'caller_assumption' && d.epistemicBasis !== 'caller_assumption') {
        factualRisks.add(d.category);
      }
    }

    callerAssumptions.sort((a, b) => utf16Compare(a.assumptionId, b.assumptionId));
    explanations.sort((a, b) => utf16Compare(a.stage, b.stage));

    return deepFreeze({
      overallOutcome,
      explanations,
      diagnostics,
      diagnosticCounts: {
        critical,
        error,
        warning,
        info,
        total: diagnostics.length,
      },
      riskFlags: Array.from(factualRisks).sort(utf16Compare),
      callerAssumptions,
      traceability: {
        planIds: sortedUnique(planIds),
        tenantIds: sortedUnique(tenantIds),
        warehouseIds: sortedUnique(warehouseIds),
        productIds: sortedUnique(productIds),
        unitIds: sortedUnique(unitIds),
        batchIds: sortedUnique(batchIds),
        transferIds: sortedUnique(transferIds),
        evidenceIds: sortedUnique(evidenceIds),
        policyIds: sortedUnique(policyIds),
      },
      nonClaims: ADVISORY_PLANNING_NON_CLAIMS,
    });
  };

  if (!isPlainObject(rawInput)) {
    addDiag({
      code: PlanningDiagnosticCode.MalformedInput,
      category: 'scope_or_validation_block',
      severity: 'critical',
      epistemicBasis: 'evidence_derived',
      stage: 'cross_stage',
      subjectId: 'explainability_input',
      message: 'PlanningExplainabilityInput must be a plain object.',
      evidenceIds: [],
      policyIds: [],
    });
    return finalize(PlanningOutcome.Blocked);
  }

  const input = rawInput as unknown as PlanningExplainabilityInput;
  const r = input.replenishmentResult;
  const t = input.transferResult;
  const b = input.batchResult;

  if (r === null && t === null && b === null) {
    addDiag({
      code: PlanningDiagnosticCode.NoPlanningInputs,
      category: 'missing_or_stale_evidence',
      severity: 'error',
      epistemicBasis: 'evidence_derived',
      stage: 'cross_stage',
      subjectId: 'planning_results',
      message: 'No P3.7.4 B, C, or D planning outputs were supplied to explain.',
      evidenceIds: [],
      policyIds: [],
    });
    return finalize(PlanningOutcome.InsufficientEvidence);
  }

  let overallOutcome = PlanningOutcome.ReadyForReview;

  // Caller assumptions (strictly segregated from factual evidence)
  if (Array.isArray(input.callerAssumptions)) {
    const seenAssumptions = new Set<string>();
    for (const a of input.callerAssumptions) {
      if (
        !isPlainObject(a) ||
        typeof a.assumptionId !== 'string' ||
        a.assumptionId.length === 0 ||
        typeof a.statement !== 'string' ||
        a.statement.length === 0
      ) {
        addDiag({
          code: PlanningDiagnosticCode.MalformedInput,
          category: 'scope_or_validation_block',
          severity: 'error',
          epistemicBasis: 'evidence_derived',
          stage: 'cross_stage',
          subjectId: 'callerAssumptions',
          message: 'Malformed caller assumption entry ignored.',
          evidenceIds: [],
          policyIds: [],
        });
        overallOutcome = escalateOutcome(overallOutcome, PlanningOutcome.Blocked);
        continue;
      }
      if (seenAssumptions.has(a.assumptionId)) continue;
      seenAssumptions.add(a.assumptionId);
      const sourceRef = typeof a.sourceRef === 'string' && a.sourceRef.length > 0 ? a.sourceRef : null;
      callerAssumptions.push({
        assumptionId: a.assumptionId,
        statement: a.statement,
        sourceRef,
        epistemicBasis: 'caller_assumption',
        verifiedByEvidence: false,
      });
      addDiag({
        code: PlanningDiagnosticCode.CallerAssumptionUnverified,
        category: 'caller_assumption',
        severity: 'info',
        epistemicBasis: 'caller_assumption',
        stage: 'cross_stage',
        subjectId: a.assumptionId,
        message: `Caller assumption (unverified by authoritative evidence): ${a.statement}`,
        evidenceIds: [],
        policyIds: [],
      });
    }
  }

  // --- Stage B: Replenishment Recommendation ---
  if (r !== null && r !== undefined) {
    overallOutcome = escalateOutcome(overallOutcome, r.outcome);
    if (r.planId) planIds.add(r.planId);
    if (r.destinationWarehouse) {
      tenantIds.add(r.destinationWarehouse.tenantId);
      warehouseIds.add(r.destinationWarehouse.warehouseId);
    }
    if (r.position) {
      productIds.add(r.position.productId);
      unitIds.add(r.position.baseUnitId);
      if (r.position.batchId) batchIds.add(r.position.batchId);
    }
    for (const tid of r.includedTransferRefs) transferIds.add(tid);
    for (const ex of r.excludedTransferRefs) transferIds.add(ex.transferId);
    for (const d of r.donorSummaries) {
      tenantIds.add(d.sourceWarehouse.tenantId);
      warehouseIds.add(d.sourceWarehouse.warehouseId);
    }
    for (const p of r.policyRefs) policyIds.add(p.policyId);
    for (const rs of r.reasons) {
      for (const e of rs.evidenceIds) evidenceIds.add(e);
      if (rs.policyId) policyIds.add(rs.policyId);
    }
    for (const iss of r.inputIssues) {
      for (const e of iss.evidenceIds) evidenceIds.add(e);
      if (iss.policyId) policyIds.add(iss.policyId);
    }

    const rStatusLabel =
      r.outcome !== PlanningOutcome.ReadyForReview
        ? 'unavailable'
        : r.replenishmentRequired === true
          ? 'recommended'
          : 'no_action';
    explanations.push({
      stage: 'replenishment',
      outcome: r.outcome,
      statusLabel: rStatusLabel,
      summary:
        rStatusLabel === 'recommended'
          ? `Replenishment recommended: ${r.recommendedQty} (net position ${r.calculation?.netPositionQty ?? 'unknown'}).`
          : rStatusLabel === 'no_action'
            ? `No replenishment required (net position ${r.calculation?.netPositionQty ?? 'unknown'} meets trigger ${r.calculation?.triggerThresholdQty ?? 'unknown'}).`
            : `Replenishment recommendation unavailable due to outcome "${r.outcome}".`,
      recommendedQty: r.recommendedQty,
      limitingFactor: r.calculation?.triggerPolicySource ?? null,
      rejectedQty: null,
      reviewRequiredQty: null,
    });

    const netPos = parseBigIntSafe(r.calculation?.netPositionQty);
    if (netPos !== null && netPos < 0n) {
      addDiag({
        code: PlanningDiagnosticCode.StockShortageNegativeNet,
        category: 'stock_shortage',
        severity: 'critical',
        epistemicBasis: 'evidence_derived',
        stage: 'replenishment',
        subjectId: r.destinationWarehouse?.warehouseId ?? 'destination',
        message: `Destination net position is negative (${netPos.toString()}).`,
        evidenceIds: [],
        policyIds: r.policyRefs.map((p) => p.policyId),
      });
    } else if (r.replenishmentRequired === true) {
      addDiag({
        code: PlanningDiagnosticCode.StockShortageBelowTrigger,
        category: 'stock_shortage',
        severity: 'warning',
        epistemicBasis: 'evidence_derived',
        stage: 'replenishment',
        subjectId: r.destinationWarehouse?.warehouseId ?? 'destination',
        message: `Destination net position (${r.calculation?.netPositionQty ?? 'unknown'}) is below trigger (${r.calculation?.triggerThresholdQty ?? 'unknown'}).`,
        evidenceIds: [],
        policyIds: r.policyRefs.map((p) => p.policyId),
      });
    }

    const inbound = parseBigIntSafe(r.calculation?.includedInboundPendingQty);
    if (inbound !== null && inbound > 0n) {
      addDiag({
        code: PlanningDiagnosticCode.InboundPendingDependency,
        category: 'inbound_dependency',
        severity: 'info',
        epistemicBasis: 'evidence_derived',
        stage: 'replenishment',
        subjectId: r.destinationWarehouse?.warehouseId ?? 'destination',
        message: `Destination net position relies on ${inbound.toString()} inbound pending transfer unit(s).`,
        evidenceIds: [],
        policyIds: [],
      });
    }

    for (const d of r.donorSummaries) {
      if (d.status === 'SURPLUS_UNAVAILABLE') {
        addDiag({
          code: PlanningDiagnosticCode.DonorSurplusUnavailable,
          category: 'insufficient_source_surplus',
          severity: 'warning',
          epistemicBasis: 'evidence_derived',
          stage: 'replenishment',
          subjectId: d.sourceWarehouse.warehouseId,
          message: `Donor "${d.sourceWarehouse.warehouseId}" surplus cannot be verified because required inputs are null.`,
          evidenceIds: [],
          policyIds: [],
        });
      } else if (d.status === 'CLAIM_MISMATCH') {
        addDiag({
          code: PlanningDiagnosticCode.ConflictingEvidence,
          category: 'conflicting_evidence',
          severity: 'error',
          epistemicBasis: 'evidence_derived',
          stage: 'replenishment',
          subjectId: d.sourceWarehouse.warehouseId,
          message: `Donor "${d.sourceWarehouse.warehouseId}" claimed surplus (${d.claimedSurplusQty}) conflicts with derived surplus (${d.derivedSurplusQty}).`,
          evidenceIds: [],
          policyIds: [],
        });
      }
    }

    if (r.reasons.some((rs) => rs.code === ReplenishmentRecommendationCode.OverReserved)) {
      addDiag({
        code: PlanningDiagnosticCode.ReservationOverAllocated,
        category: 'reservation_pressure',
        severity: 'critical',
        epistemicBasis: 'evidence_derived',
        stage: 'replenishment',
        subjectId: r.destinationWarehouse?.warehouseId ?? 'destination',
        message: 'Destination active reservations exceed physical available quantity.',
        evidenceIds: [],
        policyIds: [],
      });
    }

    mapOutcomeDiagnostic('replenishment', r.planId ?? 'replenishment', r.outcome, r.policyRefs.map((p) => p.policyId), addDiag);
  }

  // --- Stage C: Transfer Quantity Plan ---
  if (t !== null && t !== undefined) {
    overallOutcome = escalateOutcome(overallOutcome, t.outcome);
    if (t.planId) planIds.add(t.planId);
    if (t.sourceWarehouse) {
      tenantIds.add(t.sourceWarehouse.tenantId);
      warehouseIds.add(t.sourceWarehouse.warehouseId);
    }
    if (t.destinationWarehouse) {
      tenantIds.add(t.destinationWarehouse.tenantId);
      warehouseIds.add(t.destinationWarehouse.warehouseId);
    }
    if (t.position) {
      productIds.add(t.position.productId);
      unitIds.add(t.position.baseUnitId);
      if (t.position.batchId) batchIds.add(t.position.batchId);
    }
    for (const a of t.proposedBatchAllocations) {
      batchIds.add(a.batchId);
      evidenceIds.add(a.evidenceId);
    }
    for (const ex of t.excludedBatches) batchIds.add(ex.batchId);
    for (const tid of t.includedPendingTransferRefs) transferIds.add(tid);
    for (const p of t.policyRefs) policyIds.add(p.policyId);
    for (const rs of t.reasons) {
      for (const e of rs.evidenceIds) evidenceIds.add(e);
      if (rs.policyId) policyIds.add(rs.policyId);
    }

    const rejectedBig = parseBigIntSafe(t.quantities.rejectedShortfallQty);
    const reviewBig = parseBigIntSafe(t.quantities.reviewRequiredQty);
    const recBig = parseBigIntSafe(t.quantities.recommendedTransferQty);
    const tStatusLabel =
      t.outcome !== PlanningOutcome.ReadyForReview
        ? 'unavailable'
        : recBig === 0n && rejectedBig !== null && rejectedBig > 0n
          ? 'rejected'
          : recBig === 0n
            ? 'no_action'
            : (rejectedBig !== null && rejectedBig > 0n) || (reviewBig !== null && reviewBig > 0n)
              ? 'limited'
              : 'recommended';

    explanations.push({
      stage: 'transfer_quantity',
      outcome: t.outcome,
      statusLabel: tStatusLabel,
      summary:
        t.outcome === PlanningOutcome.ReadyForReview
          ? `Advisory transfer qty: ${t.quantities.recommendedTransferQty} (limit: ${t.limitingConstraint}, rejected: ${t.quantities.rejectedShortfallQty}, review: ${t.quantities.reviewRequiredQty}).`
          : `Transfer quantity plan unavailable due to outcome "${t.outcome}".`,
      recommendedQty: t.quantities.recommendedTransferQty,
      limitingFactor: t.limitingConstraint,
      rejectedQty: t.quantities.rejectedShortfallQty,
      reviewRequiredQty: t.quantities.reviewRequiredQty,
    });

    if (t.limitingConstraint === 'SOURCE_SURPLUS') {
      addDiag({
        code: PlanningDiagnosticCode.SourceSurplusConstrained,
        category: 'insufficient_source_surplus',
        severity: 'warning',
        epistemicBasis: 'evidence_derived',
        stage: 'transfer_quantity',
        subjectId: t.sourceWarehouse?.warehouseId ?? 'source',
        message: `Transfer limited by source eligible surplus (${t.quantities.eligibleSourceSurplusQty}).`,
        evidenceIds: [],
        policyIds: [],
      });
    } else if (t.limitingConstraint === 'EXISTING_CLAIMS') {
      addDiag({
        code: PlanningDiagnosticCode.ExistingClaimsConstrained,
        category: 'insufficient_source_surplus',
        severity: 'warning',
        epistemicBasis: 'evidence_derived',
        stage: 'transfer_quantity',
        subjectId: t.sourceWarehouse?.warehouseId ?? 'source',
        message: `Transfer limited after deducting existing source claims (${t.quantities.sourceExistingClaimedQty}).`,
        evidenceIds: [],
        policyIds: [],
      });
    } else if (t.limitingConstraint === 'BATCH_ELIGIBILITY') {
      addDiag({
        code: PlanningDiagnosticCode.BatchEligibilityConstrained,
        category: 'expiry_exposure',
        severity: 'warning',
        epistemicBasis: 'evidence_derived',
        stage: 'transfer_quantity',
        subjectId: t.sourceWarehouse?.warehouseId ?? 'source',
        message: `Transfer limited by eligible source batch quantity (${t.quantities.batchEligibleQty}).`,
        evidenceIds: [],
        policyIds: [],
      });
    }
    if (rejectedBig !== null && rejectedBig > 0n) {
      addDiag({
        code: PlanningDiagnosticCode.RejectedShortfallPresent,
        category: 'insufficient_source_surplus',
        severity: 'warning',
        epistemicBasis: 'evidence_derived',
        stage: 'transfer_quantity',
        subjectId: t.planId ?? 'transfer',
        message: `Unfulfilled / rejected transfer shortfall quantity is ${rejectedBig.toString()}.`,
        evidenceIds: [],
        policyIds: [],
      });
    }

    const dstIn = parseBigIntSafe(t.quantities.destinationInboundPendingQty);
    if (dstIn !== null && dstIn > 0n) {
      addDiag({
        code: PlanningDiagnosticCode.InboundPendingDependency,
        category: 'inbound_dependency',
        severity: 'info',
        epistemicBasis: 'evidence_derived',
        stage: 'transfer_quantity',
        subjectId: t.destinationWarehouse?.warehouseId ?? 'destination',
        message: `Destination transfer need references ${dstIn.toString()} inbound pending unit(s).`,
        evidenceIds: [],
        policyIds: [],
      });
    }

    if (t.reasons.some((rs) => rs.code === TransferQuantityPlanCode.OverReserved)) {
      addDiag({
        code: PlanningDiagnosticCode.ReservationOverAllocated,
        category: 'reservation_pressure',
        severity: 'critical',
        epistemicBasis: 'evidence_derived',
        stage: 'transfer_quantity',
        subjectId: t.sourceWarehouse?.warehouseId ?? 'source',
        message: 'Source active reservations exceed physical available quantity.',
        evidenceIds: [],
        policyIds: [],
      });
    }

    mapOutcomeDiagnostic('transfer_quantity', t.planId ?? 'transfer_quantity', t.outcome, t.policyRefs.map((p) => p.policyId), addDiag);
  }

  // --- Stage D: Batch, FEFO & Reservation Eligibility ---
  if (b !== null && b !== undefined) {
    overallOutcome = escalateOutcome(overallOutcome, b.outcome);
    if (b.warehouse) {
      tenantIds.add(b.warehouse.tenantId);
      warehouseIds.add(b.warehouse.warehouseId);
    }
    if (b.productId) productIds.add(b.productId);
    if (b.baseUnitId) unitIds.add(b.baseUnitId);
    for (const bp of b.batchPositions) {
      batchIds.add(bp.batchId);
      evidenceIds.add(bp.evidenceId);
      if (bp.disposition === 'EXCLUDED_EXPIRED') {
        addDiag({
          code: PlanningDiagnosticCode.ExpiryExpiredExcluded,
          category: 'expiry_exposure',
          severity: 'warning',
          epistemicBasis: 'evidence_derived',
          stage: 'batch_fefo_reservation',
          subjectId: bp.batchId,
          message: `Batch "${bp.batchId}" excluded as expired (expiryDate: ${bp.expiryDate}).`,
          evidenceIds: [bp.evidenceId],
          policyIds: [],
        });
      } else if (bp.disposition === 'REVIEW_REQUIRED_NEAR_EXPIRY') {
        addDiag({
          code: PlanningDiagnosticCode.ExpiryNearExpiryReview,
          category: 'expiry_exposure',
          severity: 'warning',
          epistemicBasis: 'evidence_derived',
          stage: 'batch_fefo_reservation',
          subjectId: bp.batchId,
          message: `Near-expiry batch "${bp.batchId}" held for human review (${bp.reviewRequiredQty}).`,
          evidenceIds: [bp.evidenceId],
          policyIds: [],
        });
      } else if (bp.disposition === 'EXCLUDED_NEAR_EXPIRY') {
        addDiag({
          code: PlanningDiagnosticCode.ExpiryNearExpiryExcluded,
          category: 'expiry_exposure',
          severity: 'info',
          epistemicBasis: 'evidence_derived',
          stage: 'batch_fefo_reservation',
          subjectId: bp.batchId,
          message: `Near-expiry batch "${bp.batchId}" excluded by explicit policy.`,
          evidenceIds: [bp.evidenceId],
          policyIds: [],
        });
      } else if (bp.disposition === 'EXCLUDED_LIFECYCLE') {
        addDiag({
          code: PlanningDiagnosticCode.BatchLifecycleExcluded,
          category: 'expiry_exposure',
          severity: 'info',
          epistemicBasis: 'evidence_derived',
          stage: 'batch_fefo_reservation',
          subjectId: bp.batchId,
          message: `Batch "${bp.batchId}" excluded due to non-active lifecycle status.`,
          evidenceIds: [bp.evidenceId],
          policyIds: [],
        });
      }
    }
    for (const p of b.policyRefs) policyIds.add(p.policyId);
    for (const rs of b.reasons) {
      for (const e of rs.evidenceIds) evidenceIds.add(e);
      if (rs.policyId) policyIds.add(rs.policyId);
    }

    explanations.push({
      stage: 'batch_fefo_reservation',
      outcome: b.outcome,
      statusLabel: b.outcome === PlanningOutcome.ReadyForReview ? 'recommended' : 'unavailable',
      summary:
        b.outcome === PlanningOutcome.ReadyForReview && b.totals !== null
          ? `Batch eligibility evaluated: ${b.totals.totalEligibleQty} eligible, ${b.totals.totalActiveReservedQty} reserved, ${b.totals.totalExcludedIneligibleQty} excluded, ${b.totals.totalReviewRequiredQty} review (conservationExact=${b.totals.conservationExact}).`
          : `Batch/FEFO/reservation evaluation unavailable due to outcome "${b.outcome}".`,
      recommendedQty: b.totals?.totalEligibleQty ?? null,
      limitingFactor: b.fefoOrderSource,
      rejectedQty: b.totals?.totalExcludedIneligibleQty ?? null,
      reviewRequiredQty: b.totals?.totalReviewRequiredQty ?? null,
    });

    if (b.totals !== null) {
      if (!b.totals.conservationExact) {
        addDiag({
          code: PlanningDiagnosticCode.ConservationViolation,
          category: 'contradictory_plan_outputs',
          severity: 'critical',
          epistemicBasis: 'evidence_derived',
          stage: 'batch_fefo_reservation',
          subjectId: b.warehouse?.warehouseId ?? 'batch_totals',
          message: 'Batch conservation invariant failed: totals do not reconcile.',
          evidenceIds: [],
          policyIds: [],
        });
        overallOutcome = escalateOutcome(overallOutcome, PlanningOutcome.ConflictingEvidence);
      }
      const resvTot = parseBigIntSafe(b.totals.totalActiveReservedQty);
      const eligTot = parseBigIntSafe(b.totals.totalEligibleQty);
      if (resvTot !== null && resvTot > 0n && eligTot === 0n) {
        addDiag({
          code: PlanningDiagnosticCode.ReservationConsumesAllEligible,
          category: 'reservation_pressure',
          severity: 'warning',
          epistemicBasis: 'evidence_derived',
          stage: 'batch_fefo_reservation',
          subjectId: b.warehouse?.warehouseId ?? 'warehouse',
          message: `Active reservations (${resvTot.toString()}) leave 0 eligible transferable quantity.`,
          evidenceIds: [],
          policyIds: [],
        });
      } else if (resvTot !== null && resvTot > 0n) {
        addDiag({
          code: PlanningDiagnosticCode.ReservationAppliedOnce,
          category: 'reservation_pressure',
          severity: 'info',
          epistemicBasis: 'evidence_derived',
          stage: 'batch_fefo_reservation',
          subjectId: b.warehouse?.warehouseId ?? 'warehouse',
          message: `Active reservations (${resvTot.toString()}) subtracted strictly once.`,
          evidenceIds: [],
          policyIds: [],
        });
      }
    }

    if (b.reasons.some((rs) => rs.code === BatchFefoReservationCode.BatchOverReserved)) {
      addDiag({
        code: PlanningDiagnosticCode.ReservationOverAllocated,
        category: 'reservation_pressure',
        severity: 'critical',
        epistemicBasis: 'evidence_derived',
        stage: 'batch_fefo_reservation',
        subjectId: b.warehouse?.warehouseId ?? 'warehouse',
        message: 'One or more batches have active reservations exceeding physical available stock.',
        evidenceIds: [],
        policyIds: [],
      });
    }

    mapOutcomeDiagnostic('batch_fefo_reservation', b.warehouse?.warehouseId ?? 'batch_fefo_reservation', b.outcome, b.policyRefs.map((p) => p.policyId), addDiag);
  }

  // --- Cross-Stage Contradiction Checks (No New Math, Strict Consistency Only) ---
  if (tenantIds.size > 1) {
    addDiag({
      code: PlanningDiagnosticCode.CrossStageIdentityMismatch,
      category: 'contradictory_plan_outputs',
      severity: 'critical',
      epistemicBasis: 'evidence_derived',
      stage: 'cross_stage',
      subjectId: 'tenantId',
      message: `Cross-stage tenantId mismatch detected: ${sortedUnique(tenantIds).join(', ')}.`,
      evidenceIds: [],
      policyIds: [],
    });
    overallOutcome = escalateOutcome(overallOutcome, PlanningOutcome.Blocked);
  }
  if (productIds.size > 1) {
    addDiag({
      code: PlanningDiagnosticCode.CrossStageIdentityMismatch,
      category: 'contradictory_plan_outputs',
      severity: 'critical',
      epistemicBasis: 'evidence_derived',
      stage: 'cross_stage',
      subjectId: 'productId',
      message: `Cross-stage productId mismatch detected: ${sortedUnique(productIds).join(', ')}.`,
      evidenceIds: [],
      policyIds: [],
    });
    overallOutcome = escalateOutcome(overallOutcome, PlanningOutcome.ConflictingEvidence);
  }
  if (unitIds.size > 1) {
    addDiag({
      code: PlanningDiagnosticCode.CrossStageIdentityMismatch,
      category: 'contradictory_plan_outputs',
      severity: 'critical',
      epistemicBasis: 'evidence_derived',
      stage: 'cross_stage',
      subjectId: 'baseUnitId',
      message: `Cross-stage baseUnitId mismatch detected: ${sortedUnique(unitIds).join(', ')}.`,
      evidenceIds: [],
      policyIds: [],
    });
    overallOutcome = escalateOutcome(overallOutcome, PlanningOutcome.ConflictingEvidence);
  }
  if (r && t) {
    const tRec = parseBigIntSafe(t.quantities.recommendedTransferQty);
    const rRec = parseBigIntSafe(r.recommendedQty);
    if (r.replenishmentRequired === false && tRec !== null && tRec > 0n) {
      addDiag({
        code: PlanningDiagnosticCode.CrossStageContradiction,
        category: 'contradictory_plan_outputs',
        severity: 'critical',
        epistemicBasis: 'evidence_derived',
        stage: 'cross_stage',
        subjectId: t.planId ?? 'transfer_vs_replenishment',
        message: `Contradiction: replenishment reports no replenishment required, yet transfer plan recommends ${tRec.toString()}.`,
        evidenceIds: [],
        policyIds: [],
      });
      overallOutcome = escalateOutcome(overallOutcome, PlanningOutcome.ConflictingEvidence);
    } else if (rRec !== null && tRec !== null && tRec > rRec) {
      addDiag({
        code: PlanningDiagnosticCode.CrossStageContradiction,
        category: 'contradictory_plan_outputs',
        severity: 'critical',
        epistemicBasis: 'evidence_derived',
        stage: 'cross_stage',
        subjectId: t.planId ?? 'transfer_exceeds_recommendation',
        message: `Contradiction: recommended transfer (${tRec.toString()}) exceeds replenishment recommendation (${rRec.toString()}).`,
        evidenceIds: [],
        policyIds: [],
      });
      overallOutcome = escalateOutcome(overallOutcome, PlanningOutcome.ConflictingEvidence);
    }
  }
  if (t && b && t.outcome === PlanningOutcome.ReadyForReview && b.outcome !== PlanningOutcome.ReadyForReview) {
    const tRec = parseBigIntSafe(t.quantities.recommendedTransferQty);
    if (tRec !== null && tRec > 0n) {
      addDiag({
        code: PlanningDiagnosticCode.CrossStageContradiction,
        category: 'contradictory_plan_outputs',
        severity: 'critical',
        epistemicBasis: 'evidence_derived',
        stage: 'cross_stage',
        subjectId: t.planId ?? 'transfer_vs_batch',
        message: `Contradiction: transfer recommends ${tRec.toString()} while batch/reservation evaluation outcome is "${b.outcome}".`,
        evidenceIds: [],
        policyIds: [],
      });
      overallOutcome = escalateOutcome(overallOutcome, PlanningOutcome.ConflictingEvidence);
    }
  }

  return finalize(overallOutcome);
}

function mapOutcomeDiagnostic(
  stage: Exclude<PlanningStage, 'cross_stage'>,
  subjectId: string,
  outcome: PlanningOutcome,
  polIds: readonly string[],
  addDiag: (entry: Omit<PlanningRiskDiagnostic, 'diagnosticKey'>) => void,
): void {
  if (outcome === PlanningOutcome.StaleEvidence || outcome === PlanningOutcome.InsufficientEvidence) {
    addDiag({
      code: PlanningDiagnosticCode.MissingOrStaleEvidence,
      category: 'missing_or_stale_evidence',
      severity: 'error',
      epistemicBasis: 'evidence_derived',
      stage,
      subjectId,
      message: `Stage "${stage}" cannot finalize due to ${outcome}.`,
      evidenceIds: [],
      policyIds: [],
    });
  } else if (outcome === PlanningOutcome.ConflictingEvidence) {
    addDiag({
      code: PlanningDiagnosticCode.ConflictingEvidence,
      category: 'conflicting_evidence',
      severity: 'error',
      epistemicBasis: 'evidence_derived',
      stage,
      subjectId,
      message: `Stage "${stage}" detected conflicting evidence.`,
      evidenceIds: [],
      policyIds: [],
    });
  } else if (outcome === PlanningOutcome.PolicyPending) {
    addDiag({
      code: PlanningDiagnosticCode.PolicyPending,
      category: 'policy_pending',
      severity: 'warning',
      epistemicBasis: 'policy_status',
      stage,
      subjectId,
      message: `Stage "${stage}" requires explicit owner policy resolution.`,
      evidenceIds: [],
      policyIds: polIds,
    });
  } else if (outcome === PlanningOutcome.Blocked) {
    addDiag({
      code: PlanningDiagnosticCode.ScopeOrValidationBlocked,
      category: 'scope_or_validation_block',
      severity: 'critical',
      epistemicBasis: 'evidence_derived',
      stage,
      subjectId,
      message: `Stage "${stage}" blocked by scope, tenant, or validation failure.`,
      evidenceIds: [],
      policyIds: [],
    });
  }
}
