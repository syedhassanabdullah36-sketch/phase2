/**
 * DISTROVA — P4.5: Pure, Deterministic Purchase Planning Advisory Engine
 * & Draft Requisition Bridge Validators.
 *
 * STRICT INVARIANTS:
 * - Zero floating-point arithmetic for quantities, money, or conversions.
 * - Zero silent rounding, unit conversion, demand fabrication, or supplier auto-selection.
 * - Zero `Date.now()`, zero `Math.random()`, zero `.localeCompare()`, zero mutation.
 * - Explicit zero demand (`0n`) is distinct from missing/unavailable demand (`null`).
 * - Unresolved policies return `UNRESOLVED_POLICY_REQUIRED` instead of defaults.
 * - AI actors cannot promote or approve requisitions or purchase orders.
 */

import {
  compareIsoDateOnly,
  diffIsoDateDays,
  validateIsoDateOnly,
} from './batchInventory.ts';
import {
  normalizePositiveRational,
  parsePositiveRational,
  TaxonomyError,
  type ExactRational,
} from './catalogueTaxonomy.ts';
import { AiAuthorityLevel } from './constants.ts';
import { MAX_INVENTORY_SCALED_QUANTITY } from './inventory.ts';
import { FORBIDDEN_PROTOTYPE_KEYS } from './inventoryEvidenceContracts.ts';
import type { PaisaAmount } from './money.ts';
import { RequisitionLifecycleStatus } from './procurementContracts.ts';
import {
  MAX_PLANNING_COLLECTION_SIZE,
  PURCHASE_PLANNING_CONTRACT_VERSION,
  PURCHASE_PLANNING_NON_CLAIMS,
  PlanningReasonCode,
  PlanningSeverity,
  type DemandAndSupplyBreakdown,
  type DraftRequisitionBridgeRecord,
  type DraftRequisitionValidationResult,
  type EligibleSupplierOfferSummary,
  type PlanningEvidenceField,
  type PlanningFinding,
  type PurchasePlanningEvaluationInput,
  type PurchaseRecommendationRecord,
  type RecommendationOutcomeStatus,
} from './purchasePlanningContracts.ts';
import { asScaledQuantity, type ScaledQuantity } from './quantity.ts';
import { ActorKind, type TenantId } from './security.ts';
import {
  validateLeadTimeCommitmentRecord,
  validateSupplierCommercialOffer,
} from './supplierCommercialOfferValidators.ts';
import { evaluateSupplierProcurementEligibility } from './supplierIdentityValidators.ts';

// ---------------------------------------------------------------------------
// Internal Helpers
// ---------------------------------------------------------------------------

function cmpAscii(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function makeFinding(
  code: PlanningReasonCode,
  field: string,
  message: string,
  severity: PlanningSeverity = PlanningSeverity.Error,
): PlanningFinding {
  return Object.freeze({ code, severity, field, message });
}

function isUsableEvidence<T>(field: PlanningEvidenceField<T>): boolean {
  return (
    (field.status === 'VERIFIED_EVIDENCE' || field.status === 'ADVISORY_ESTIMATE') &&
    field.value !== null
  );
}

function checkNonNegativeBigInt(
  raw: unknown,
  field: string,
  findings: PlanningFinding[],
): raw is ScaledQuantity {
  if (typeof raw !== 'bigint') {
    findings.push(makeFinding(PlanningReasonCode.InvalidQuantity, field, `${field} must be a BigInt ScaledQuantity.`));
    return false;
  }
  if (raw < 0n) {
    findings.push(makeFinding(PlanningReasonCode.InvalidQuantity, field, `${field} cannot be negative.`));
    return false;
  }
  if (raw > MAX_INVENTORY_SCALED_QUANTITY) {
    findings.push(makeFinding(PlanningReasonCode.QuantityOverflow, field, `${field} exceeds BIGINT ceiling.`));
    return false;
  }
  return true;
}

/** Deterministic BigInt-safe canonical JSON serializer. */
export function serializePlanningDeterministically(value: unknown): string {
  const canonicalize = (node: unknown): unknown => {
    if (typeof node === 'bigint') return `${node.toString()}n`;
    if (node === null || typeof node !== 'object') return node;
    if (Array.isArray(node)) return node.map(canonicalize);
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(node as Record<string, unknown>).sort(cmpAscii)) {
      sorted[key] = canonicalize((node as Record<string, unknown>)[key]);
    }
    return sorted;
  };
  return JSON.stringify(canonicalize(value));
}

function hasHostilePrototypeKey(value: unknown, maxDepth = 12): boolean {
  const visited = new WeakSet<object>();
  const walk = (node: unknown, depth: number): boolean => {
    if (node === null || typeof node !== 'object') return false;
    if (depth > maxDepth) return true;
    if (visited.has(node)) return false;
    visited.add(node);
    if (Array.isArray(node)) {
      if (node.length > MAX_PLANNING_COLLECTION_SIZE) return true;
      return node.some((item) => walk(item, depth + 1));
    }
    for (const key of Object.getOwnPropertyNames(node)) {
      if (FORBIDDEN_PROTOTYPE_KEYS.has(key)) return true;
    }
    return Object.keys(node as Record<string, unknown>).some((k) =>
      walk((node as Record<string, unknown>)[k], depth + 1),
    );
  };
  return walk(value, 0);
}

function buildRecommendation(
  input: PurchasePlanningEvaluationInput,
  status: RecommendationOutcomeStatus,
  params: {
    suggestedBaseQty: ScaledQuantity | null;
    packAdjustedBaseQty: ScaledQuantity | null;
    packAdjustmentDeltaQty: ScaledQuantity | null;
    breakdown: DemandAndSupplyBreakdown;
    eligibleOffers: readonly EligibleSupplierOfferSummary[];
    excludedOfferReasons: readonly string[];
    comparableMultiSupplierReady: boolean;
    estimatedCommercialAmountPaisa: PaisaAmount | null;
    costEstimateCurrency: string | null;
    costEstimateReason: string | null;
    findings: readonly PlanningFinding[];
    explanation: string;
    provenanceRefs: readonly string[];
  },
): PurchaseRecommendationRecord {
  const allFields = [
    input.supply.availableQty,
    input.supply.reservedQty,
    input.supply.committedOpenPoQty,
    input.supply.inboundAsnQty,
    input.demandQtyForPeriod,
  ];
  const evidenceCompleteness = Object.freeze({
    verifiedCount: allFields.filter((f) => f.status === 'VERIFIED_EVIDENCE').length,
    advisoryCount: allFields.filter((f) => f.status === 'ADVISORY_ESTIMATE').length,
    missingOrUnavailableCount: allFields.filter(
      (f) => f.status === 'MISSING_EVIDENCE' || f.status === 'UNAVAILABLE_CAPABILITY',
    ).length,
    staleCount: allFields.filter((f) => f.status === 'STALE_EVIDENCE').length,
  });

  return Object.freeze({
    recommendationId: input.recommendationId,
    planningRunId: input.planningRunId,
    tenantId: input.tenantId,
    warehouseId: input.warehouseId,
    productId: input.productId,
    baseUnitId: input.baseUnitId,
    status,
    suggestedBaseQty: params.suggestedBaseQty,
    packAdjustedBaseQty: params.packAdjustedBaseQty,
    packAdjustmentDeltaQty: params.packAdjustmentDeltaQty,
    breakdown: Object.freeze(params.breakdown),
    eligibleOffers: Object.freeze([...params.eligibleOffers]),
    excludedOfferReasons: Object.freeze([...params.excludedOfferReasons]),
    comparableMultiSupplierReady: params.comparableMultiSupplierReady,
    estimatedCommercialAmountPaisa: params.estimatedCommercialAmountPaisa,
    costEstimateCurrency: params.costEstimateCurrency,
    costEstimateReason: params.costEstimateReason,
    evidenceCompleteness,
    findings: Object.freeze([...params.findings]),
    explanation: params.explanation,
    provenanceRefs: Object.freeze([...params.provenanceRefs]),
    authorityLevel: AiAuthorityLevel.AdvisoryOnly,
    isApprovedPurchase: false,
    isFinancialCommitment: false,
    contractVersion: PURCHASE_PLANNING_CONTRACT_VERSION,
    nonClaims: PURCHASE_PLANNING_NON_CLAIMS,
  });
}

// ---------------------------------------------------------------------------
// 1. Deterministic Replenishment Recommendation Evaluator
// ---------------------------------------------------------------------------

export function evaluateReplenishmentRecommendation(
  input: PurchasePlanningEvaluationInput,
): PurchaseRecommendationRecord {
  const emptyBreakdown: DemandAndSupplyBreakdown = {
    availableQty: null,
    reservedQty: null,
    committedOpenPoQty: null,
    inboundAsnQty: null,
    netUsableSupplyQty: null,
    demandQtyForPeriod: null,
    reorderPointBaseUnits: input.policy.reorderPointBaseUnits,
    targetStockBaseUnits: input.policy.targetStockBaseUnits,
    rawShortfallQty: null,
  };

  if (hasHostilePrototypeKey(input)) {
    return buildRecommendation(input, 'INVALID_INPUT', {
      suggestedBaseQty: null,
      packAdjustedBaseQty: null,
      packAdjustmentDeltaQty: null,
      breakdown: emptyBreakdown,
      eligibleOffers: [],
      excludedOfferReasons: [],
      comparableMultiSupplierReady: false,
      estimatedCommercialAmountPaisa: null,
      costEstimateCurrency: null,
      costEstimateReason: 'Hostile or oversized input rejected.',
      findings: [makeFinding(PlanningReasonCode.PrototypePollutionKey, '$', 'Forbidden prototype key or collection limit exceeded.', PlanningSeverity.Critical)],
      explanation: 'Input rejected by safety guard.',
      provenanceRefs: [],
    });
  }

  const findings: PlanningFinding[] = [];
  const provenanceRefs: string[] = [
    input.provenance.sourceRefId,
    input.supply.availableQty.sourceRefId,
    input.demandQtyForPeriod.sourceRefId,
    ...input.risk.p38Signals.map((s) => `${s.domain}:${s.schemaVersion}:${s.signalRefId}`),
  ];

  // Tenant & scope checks
  if (!input.tenantContext || input.tenantContext.source !== 'auth_token') {
    findings.push(makeFinding(PlanningReasonCode.TenantContextUnverified, 'tenantContext', 'Verified auth_token TenantContext required.'));
  } else if (input.tenantContext.tenantId !== input.tenantId) {
    findings.push(makeFinding(PlanningReasonCode.TenantMismatch, 'tenantId', 'TenantContext mismatch.'));
  }

  // Horizon & period checks
  const bizCheck = validateIsoDateOnly(input.businessDate, 'businessDate');
  const startCheck = validateIsoDateOnly(input.demandPeriodStart, 'demandPeriodStart');
  const endCheck = validateIsoDateOnly(input.demandPeriodEnd, 'demandPeriodEnd');
  if (!bizCheck.valid || !startCheck.valid || !endCheck.valid) {
    findings.push(makeFinding(PlanningReasonCode.InvalidPeriod, 'demandPeriod', 'Invalid ISO calendar date on businessDate or demand period.'));
  } else if (compareIsoDateOnly(input.demandPeriodEnd, input.demandPeriodStart) < 0) {
    findings.push(makeFinding(PlanningReasonCode.InvalidPeriod, 'demandPeriodEnd', 'demandPeriodEnd precedes demandPeriodStart.'));
  }
  if (!Number.isInteger(input.horizonDays) || input.horizonDays <= 0) {
    findings.push(makeFinding(PlanningReasonCode.InvalidHorizon, 'horizonDays', 'horizonDays must be a positive integer.'));
  }
  if (!Number.isInteger(input.reviewPeriodDays) || input.reviewPeriodDays < 0) {
    findings.push(makeFinding(PlanningReasonCode.InvalidHorizon, 'reviewPeriodDays', 'reviewPeriodDays must be a non-negative integer.'));
  }

  if (findings.length > 0) {
    return buildRecommendation(input, 'INVALID_INPUT', {
      suggestedBaseQty: null,
      packAdjustedBaseQty: null,
      packAdjustmentDeltaQty: null,
      breakdown: emptyBreakdown,
      eligibleOffers: [],
      excludedOfferReasons: [],
      comparableMultiSupplierReady: false,
      estimatedCommercialAmountPaisa: null,
      costEstimateCurrency: null,
      costEstimateReason: 'Scope or period validation failed.',
      findings,
      explanation: 'Cannot evaluate planning recommendation due to invalid scope or period.',
      provenanceRefs,
    });
  }

  // Policy gate (NEVER invent reorderPoint, targetStock, safetyStock, or stale age)
  if (
    input.policy.resolutionState !== 'EXPLICIT_CALLER_SUPPLIED' ||
    !input.policy.signOffEvidenceRef ||
    input.policy.targetStockBaseUnits === null ||
    input.policy.reorderPointBaseUnits === null
  ) {
    findings.push(
      makeFinding(
        PlanningReasonCode.UnresolvedPlanningPolicy,
        'policy',
        'Explicit caller-supplied planning policy (signOffEvidenceRef, reorderPointBaseUnits, targetStockBaseUnits) is required.',
      ),
    );
    return buildRecommendation(input, 'UNRESOLVED_POLICY_REQUIRED', {
      suggestedBaseQty: null,
      packAdjustedBaseQty: null,
      packAdjustmentDeltaQty: null,
      breakdown: emptyBreakdown,
      eligibleOffers: [],
      excludedOfferReasons: [],
      comparableMultiSupplierReady: false,
      estimatedCommercialAmountPaisa: null,
      costEstimateCurrency: null,
      costEstimateReason: 'Planning policy unresolved.',
      findings,
      explanation: 'Planning policy unresolved; zero default thresholds invented.',
      provenanceRefs,
    });
  }

  // Check evidence availability & staleness (distinct zero vs missing/unavailable)
  const missingSupply = !isUsableEvidence(input.supply.availableQty);
  const missingDemand = !isUsableEvidence(input.demandQtyForPeriod);
  if (input.supply.availableQty.status === 'STALE_EVIDENCE') {
    findings.push(makeFinding(PlanningReasonCode.StaleEvidence, 'supply.availableQty', 'Available stock evidence is explicitly marked stale.'));
  } else if (missingSupply) {
    findings.push(makeFinding(PlanningReasonCode.MissingSupplyEvidence, 'supply.availableQty', `Available stock evidence is ${input.supply.availableQty.status}.`));
  }
  if (input.demandQtyForPeriod.status === 'STALE_EVIDENCE') {
    findings.push(makeFinding(PlanningReasonCode.StaleEvidence, 'demandQtyForPeriod', 'Demand evidence is explicitly marked stale.'));
  } else if (missingDemand) {
    findings.push(makeFinding(PlanningReasonCode.MissingDemandEvidence, 'demandQtyForPeriod', `Demand evidence is ${input.demandQtyForPeriod.status}.`));
  }

  // Optional caller-supplied staleness age check
  if (input.policy.maxStaleAgeDays !== null) {
    for (const [fieldName, ev] of [
      ['supply.availableQty', input.supply.availableQty],
      ['demandQtyForPeriod', input.demandQtyForPeriod],
    ] as const) {
      if (ev.observedDate && validateIsoDateOnly(ev.observedDate, fieldName).valid) {
        const ageDays = diffIsoDateDays(ev.observedDate, input.businessDate);
        if (ageDays > input.policy.maxStaleAgeDays) {
          findings.push(
            makeFinding(
              PlanningReasonCode.StaleEvidence,
              fieldName,
              `Evidence age (${ageDays}d) exceeds policy maxStaleAgeDays (${input.policy.maxStaleAgeDays}d).`,
            ),
          );
        }
      }
    }
  }

  if (findings.length > 0) {
    return buildRecommendation(input, 'UNAVAILABLE_INSUFFICIENT_EVIDENCE', {
      suggestedBaseQty: null,
      packAdjustedBaseQty: null,
      packAdjustmentDeltaQty: null,
      breakdown: emptyBreakdown,
      eligibleOffers: [],
      excludedOfferReasons: [],
      comparableMultiSupplierReady: false,
      estimatedCommercialAmountPaisa: null,
      costEstimateCurrency: null,
      costEstimateReason: 'Insufficient or stale evidence.',
      findings,
      explanation: 'Replenishment evaluation unavailable due to missing or stale evidence.',
      provenanceRefs,
    });
  }

  // Validate non-negative BigInt quantities
  const avail = input.supply.availableQty.value!;
  const demand = input.demandQtyForPeriod.value!;
  const reserved = isUsableEvidence(input.supply.reservedQty) ? input.supply.reservedQty.value! : null;
  const committed = isUsableEvidence(input.supply.committedOpenPoQty)
    ? input.supply.committedOpenPoQty.value!
    : 0n;
  const inbound = isUsableEvidence(input.supply.inboundAsnQty)
    ? input.supply.inboundAsnQty.value!
    : 0n;

  if (
    !checkNonNegativeBigInt(avail, 'availableQty', findings) ||
    !checkNonNegativeBigInt(demand, 'demandQtyForPeriod', findings) ||
    (reserved !== null && !checkNonNegativeBigInt(reserved, 'reservedQty', findings)) ||
    !checkNonNegativeBigInt(committed, 'committedOpenPoQty', findings) ||
    !checkNonNegativeBigInt(inbound, 'inboundAsnQty', findings) ||
    !checkNonNegativeBigInt(input.policy.reorderPointBaseUnits, 'reorderPointBaseUnits', findings) ||
    !checkNonNegativeBigInt(input.policy.targetStockBaseUnits, 'targetStockBaseUnits', findings)
  ) {
    return buildRecommendation(input, 'INVALID_INPUT', {
      suggestedBaseQty: null,
      packAdjustedBaseQty: null,
      packAdjustmentDeltaQty: null,
      breakdown: emptyBreakdown,
      eligibleOffers: [],
      excludedOfferReasons: [],
      comparableMultiSupplierReady: false,
      estimatedCommercialAmountPaisa: null,
      costEstimateCurrency: null,
      costEstimateReason: 'Invalid quantity value.',
      findings,
      explanation: 'Invalid negative, non-bigint, or overflowing quantity.',
      provenanceRefs,
    });
  }

  // Risk & expiry warnings (advisory only; caller-supplied thresholds)
  if (
    input.risk.nearestExpiryDays !== null &&
    input.policy.minShelfLifeWarningDays !== null &&
    input.risk.nearestExpiryDays < input.policy.minShelfLifeWarningDays
  ) {
    findings.push(
      makeFinding(
        PlanningReasonCode.ShortExpiryRiskWarning,
        'risk.nearestExpiryDays',
        `Nearest expiry (${input.risk.nearestExpiryDays}d) below warning threshold (${input.policy.minShelfLifeWarningDays}d).`,
        PlanningSeverity.Warning,
      ),
    );
  }
  if (
    input.risk.excessDaysOfSupply !== null &&
    input.policy.overstockWarningDays !== null &&
    input.risk.excessDaysOfSupply > input.policy.overstockWarningDays
  ) {
    findings.push(
      makeFinding(
        PlanningReasonCode.OverstockRiskWarning,
        'risk.excessDaysOfSupply',
        `Excess days of supply (${input.risk.excessDaysOfSupply}d) exceed warning threshold (${input.policy.overstockWarningDays}d).`,
        PlanningSeverity.Warning,
      ),
    );
  }
  if (input.risk.deadStockFlagged === true) {
    findings.push(
      makeFinding(
        PlanningReasonCode.DeadStockRiskWarning,
        'risk.deadStockFlagged',
        'Dead-stock risk flagged by caller-supplied evidence.',
        PlanningSeverity.Warning,
      ),
    );
  }

  // Net usable supply (reserved is NOT double-subtracted; open PO + ASN counted separately)
  const netUsableSupply = avail + committed + inbound;
  const breakdownBase: DemandAndSupplyBreakdown = {
    availableQty: avail,
    reservedQty: reserved,
    committedOpenPoQty: asScaledQuantity(committed),
    inboundAsnQty: asScaledQuantity(inbound),
    netUsableSupplyQty: asScaledQuantity(netUsableSupply),
    demandQtyForPeriod: demand,
    reorderPointBaseUnits: input.policy.reorderPointBaseUnits,
    targetStockBaseUnits: input.policy.targetStockBaseUnits,
    rawShortfallQty: null,
  };

  // Explicit zero-demand distinction
  if (demand === 0n && netUsableSupply >= input.policy.reorderPointBaseUnits) {
    findings.push(
      makeFinding(
        PlanningReasonCode.ZeroDemandNoReplenishment,
        'demandQtyForPeriod',
        'Explicit verified zero demand with supply at/above reorder point; no replenishment recommended.',
        PlanningSeverity.Info,
      ),
    );
    return buildRecommendation(input, 'NO_REPLENISHMENT_NEEDED', {
      suggestedBaseQty: asScaledQuantity(0n),
      packAdjustedBaseQty: asScaledQuantity(0n),
      packAdjustmentDeltaQty: asScaledQuantity(0n),
      breakdown: { ...breakdownBase, rawShortfallQty: asScaledQuantity(0n) },
      eligibleOffers: [],
      excludedOfferReasons: [],
      comparableMultiSupplierReady: false,
      estimatedCommercialAmountPaisa: null,
      costEstimateCurrency: null,
      costEstimateReason: 'No replenishment needed.',
      findings,
      explanation: 'Verified zero demand and sufficient supply; no replenishment recommended.',
      provenanceRefs,
    });
  }

  if (netUsableSupply > input.policy.reorderPointBaseUnits) {
    return buildRecommendation(input, 'NO_REPLENISHMENT_NEEDED', {
      suggestedBaseQty: asScaledQuantity(0n),
      packAdjustedBaseQty: asScaledQuantity(0n),
      packAdjustmentDeltaQty: asScaledQuantity(0n),
      breakdown: { ...breakdownBase, rawShortfallQty: asScaledQuantity(0n) },
      eligibleOffers: [],
      excludedOfferReasons: [],
      comparableMultiSupplierReady: false,
      estimatedCommercialAmountPaisa: null,
      costEstimateCurrency: null,
      costEstimateReason: 'Supply exceeds reorder point.',
      findings,
      explanation: 'Net usable supply exceeds reorder point.',
      provenanceRefs,
    });
  }

  const rawShortfall =
    input.policy.targetStockBaseUnits > netUsableSupply
      ? input.policy.targetStockBaseUnits - netUsableSupply
      : 0n;

  if (rawShortfall === 0n) {
    return buildRecommendation(input, 'NO_REPLENISHMENT_NEEDED', {
      suggestedBaseQty: asScaledQuantity(0n),
      packAdjustedBaseQty: asScaledQuantity(0n),
      packAdjustmentDeltaQty: asScaledQuantity(0n),
      breakdown: { ...breakdownBase, rawShortfallQty: asScaledQuantity(0n) },
      eligibleOffers: [],
      excludedOfferReasons: [],
      comparableMultiSupplierReady: false,
      estimatedCommercialAmountPaisa: null,
      costEstimateCurrency: null,
      costEstimateReason: 'Target stock already met.',
      findings,
      explanation: 'Target stock already met by net usable supply.',
      provenanceRefs,
    });
  }

  // Evaluate candidate supplier offers (NO automatic supplier selection!)
  const eligibleOffers: EligibleSupplierOfferSummary[] = [];
  const excludedOfferReasons: string[] = [];

  let packAdjustedQty: ScaledQuantity | null = null;
  let packDeltaQty: ScaledQuantity | null = null;

  for (const cand of input.candidateOffers) {
    const offer = cand.offer;
    if (offer.tenantId !== input.tenantId) {
      excludedOfferReasons.push(`${offer.offerId}:tenant_mismatch`);
      findings.push(makeFinding(PlanningReasonCode.OfferExcludedInvalidOrExpired, `offer.${offer.offerId}`, 'Offer tenant mismatch.', PlanningSeverity.Warning));
      continue;
    }
    if (offer.productId !== input.productId) {
      excludedOfferReasons.push(`${offer.offerId}:product_mismatch`);
      findings.push(makeFinding(PlanningReasonCode.ProductMismatch, `offer.${offer.offerId}`, 'Offer product mismatch.', PlanningSeverity.Warning));
      continue;
    }
    if (offer.warehouseId !== null && offer.warehouseId !== input.warehouseId) {
      excludedOfferReasons.push(`${offer.offerId}:warehouse_mismatch`);
      findings.push(makeFinding(PlanningReasonCode.WarehouseMismatch, `offer.${offer.offerId}`, 'Offer warehouse mismatch.', PlanningSeverity.Warning));
      continue;
    }

    const supElig = evaluateSupplierProcurementEligibility({
      profile: cand.supplierProfile,
      expectedTenantId: input.tenantId,
      targetWarehouseId: input.warehouseId,
      businessDate: input.businessDate,
    });
    if (!supElig.valid) {
      excludedOfferReasons.push(`${offer.offerId}:ineligible_supplier`);
      findings.push(
        makeFinding(
          PlanningReasonCode.OfferExcludedIneligibleSupplier,
          `offer.${offer.offerId}`,
          `Supplier "${offer.supplierId}" ineligible for procurement.`,
          PlanningSeverity.Warning,
        ),
      );
      continue;
    }

    const offerValid = validateSupplierCommercialOffer({
      offer,
      expectedTenantId: input.tenantId,
      tenantContext: input.tenantContext,
      businessDate: input.businessDate,
    });
    if (!offerValid.valid && offerValid.status === 'INVALID') {
      excludedOfferReasons.push(`${offer.offerId}:invalid_or_expired_offer`);
      findings.push(
        makeFinding(
          PlanningReasonCode.OfferExcludedInvalidOrExpired,
          `offer.${offer.offerId}`,
          `Offer "${offer.offerId}" expired or invalid.`,
          PlanningSeverity.Warning,
        ),
      );
      continue;
    }

    // Optional exact-rational pack conversion verification
    if (cand.packConversionFactor !== null) {
      try {
        const rat: ExactRational =
          typeof cand.packConversionFactor.numerator === 'bigint' &&
          typeof cand.packConversionFactor.denominator === 'bigint'
            ? normalizePositiveRational(
                cand.packConversionFactor.numerator,
                cand.packConversionFactor.denominator,
              )
            : parsePositiveRational(cand.packConversionFactor);
        if ((rawShortfall * rat.numerator) % rat.denominator !== 0n) {
          findings.push(
            makeFinding(
              PlanningReasonCode.InvalidPackConversion,
              `offer.${offer.offerId}.packConversionFactor`,
              'Shortfall cannot convert exactly by pack rational without silent rounding.',
              PlanningSeverity.Warning,
            ),
          );
        }
      } catch (err) {
        const msg = err instanceof TaxonomyError ? err.message : 'Invalid exact rational pack conversion.';
        findings.push(makeFinding(PlanningReasonCode.InvalidPackConversion, `offer.${offer.offerId}`, msg, PlanningSeverity.Warning));
      }
    }

    // Lead-time validation if provided
    let committedDays: number | null = null;
    if (cand.leadTime) {
      const ltCheck = validateLeadTimeCommitmentRecord(cand.leadTime, input.tenantId);
      if (ltCheck.valid) {
        committedDays = cand.leadTime.committedDays;
      }
    }

    // MOQ & pack-multiple advisory warnings (NEVER silently round up unless policy authorizes)
    const moq = offer.moqConstraint.minimumOrderQty;
    const mult = offer.moqConstraint.packMultipleQty;
    if (rawShortfall < moq) {
      findings.push(
        makeFinding(
          PlanningReasonCode.MoqGapWarning,
          `offer.${offer.offerId}.moq`,
          `Suggested shortfall (${rawShortfall}) is below offer MOQ (${moq}).`,
          PlanningSeverity.Warning,
        ),
      );
    }
    if (mult > 0n && rawShortfall % mult !== 0n) {
      if (input.policy.roundUpToPackMultiple === true) {
        const remainder = rawShortfall % mult;
        const delta = mult - remainder;
        packAdjustedQty = asScaledQuantity(rawShortfall + delta);
        packDeltaQty = asScaledQuantity(delta);
        findings.push(
          makeFinding(
            PlanningReasonCode.PackMultipleAdjustment,
            `offer.${offer.offerId}.packMultiple`,
            `Explicit policy rounded up ${rawShortfall} by +${delta} to ${packAdjustedQty}.`,
            PlanningSeverity.Info,
          ),
        );
      } else {
        findings.push(
          makeFinding(
            PlanningReasonCode.PackMultipleNotMet,
            `offer.${offer.offerId}.packMultiple`,
            `Suggested shortfall (${rawShortfall}) is not a multiple of packMultiple (${mult}); no silent rounding applied.`,
            PlanningSeverity.Warning,
          ),
        );
      }
    }

    const basePrice = offer.levelPrices.find((p) => p.pricePaisa !== null)?.pricePaisa ?? null;
    eligibleOffers.push(
      Object.freeze({
        offerId: offer.offerId,
        supplierId: offer.supplierId,
        unitPricePaisa: basePrice,
        currency: offer.currency,
        committedLeadTimeDays: committedDays,
        moqBaseUnits: moq,
        packMultipleBaseUnits: mult,
      }),
    );
  }

  // Multi-supplier comparability requires >=2 eligible offers with identical currency & price availability
  const currencies = new Set(eligibleOffers.map((o) => o.currency));
  const allPriced = eligibleOffers.every((o) => o.unitPricePaisa !== null);
  const comparableMultiSupplierReady =
    eligibleOffers.length >= 2 && currencies.size === 1 && allPriced;
  if (eligibleOffers.length >= 2 && !comparableMultiSupplierReady) {
    findings.push(
      makeFinding(
        PlanningReasonCode.OffersNotComparable,
        'eligibleOffers',
        'Eligible supplier offers differ in currency or lack exact comparable unit prices.',
        PlanningSeverity.Warning,
      ),
    );
  }

  // Estimated commercial amount ONLY if exact policy (OD-03) and single comparable price exist
  let estimatedCommercialAmountPaisa: PaisaAmount | null = null;
  let costEstimateCurrency: string | null = null;
  let costEstimateReason: string | null = null;
  if (input.policy.costPrecisionPolicyRef.resolutionState === 'UNRESOLVED_OWNER_SIGN_OFF_REQUIRED') {
    costEstimateReason = 'OD-03 unit-cost precision policy unresolved; cost estimate omitted.';
    findings.push(
      makeFinding(
        PlanningReasonCode.CostEstimateUnavailable,
        'estimatedCommercialAmountPaisa',
        costEstimateReason,
        PlanningSeverity.Info,
      ),
    );
  } else if (eligibleOffers.length === 1 && eligibleOffers[0].unitPricePaisa !== null) {
    const qtyForCost = packAdjustedQty ?? asScaledQuantity(rawShortfall);
    if ((eligibleOffers[0].unitPricePaisa * qtyForCost) % 1_000n === 0n) {
      estimatedCommercialAmountPaisa = ((eligibleOffers[0].unitPricePaisa * qtyForCost) / 1_000n) as PaisaAmount;
      costEstimateCurrency = eligibleOffers[0].currency;
      costEstimateReason = 'EXACT_DIVISIBLE_BIGINT_ESTIMATE_ADVISORY_ONLY';
    } else {
      costEstimateReason = 'Non-exact paisa product; silent rounding forbidden.';
      findings.push(
        makeFinding(
          PlanningReasonCode.CostEstimateUnavailable,
          'estimatedCommercialAmountPaisa',
          costEstimateReason,
          PlanningSeverity.Info,
        ),
      );
    }
  } else {
    costEstimateReason =
      eligibleOffers.length === 0
        ? 'No eligible supplier offer available.'
        : 'Multiple eligible offers; no automatic supplier selection performed.';
  }

  return buildRecommendation(input, 'RECOMMENDED_ADVISORY', {
    suggestedBaseQty: asScaledQuantity(rawShortfall),
    packAdjustedBaseQty: packAdjustedQty,
    packAdjustmentDeltaQty: packDeltaQty,
    breakdown: { ...breakdownBase, rawShortfallQty: asScaledQuantity(rawShortfall) },
    eligibleOffers,
    excludedOfferReasons,
    comparableMultiSupplierReady,
    estimatedCommercialAmountPaisa,
    costEstimateCurrency,
    costEstimateReason,
    findings,
    explanation: `Advisory replenishment shortfall of ${rawShortfall} base units (${eligibleOffers.length} eligible offer(s); human review required).`,
    provenanceRefs,
  });
}

// ---------------------------------------------------------------------------
// 2. Duplicate Recommendation Check
// ---------------------------------------------------------------------------

export function detectDuplicateRecommendations(
  recs: readonly Pick<PurchaseRecommendationRecord, 'tenantId' | 'warehouseId' | 'productId' | 'planningRunId'>[],
): readonly PlanningFinding[] {
  const findings: PlanningFinding[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < recs.length; i++) {
    const r = recs[i];
    const key = JSON.stringify([r.tenantId, r.planningRunId, r.warehouseId, r.productId]);
    if (seen.has(key)) {
      findings.push(
        makeFinding(
          PlanningReasonCode.DuplicateRecommendation,
          `recommendations[${i}]`,
          `Duplicate recommendation for run "${r.planningRunId}", warehouse "${r.warehouseId}", product "${r.productId}".`,
        ),
      );
    } else {
      seen.add(key);
    }
  }
  return Object.freeze(findings);
}

// ---------------------------------------------------------------------------
// 3. Draft Requisition Bridge Validator (P4.2 Requisition Lifecycle Compatible)
// ---------------------------------------------------------------------------

const ALLOWED_DRAFT_BRIDGE_STATUSES: ReadonlySet<RequisitionLifecycleStatus> = new Set([
  RequisitionLifecycleStatus.Draft,
  RequisitionLifecycleStatus.Submitted,
  RequisitionLifecycleStatus.Rejected,
]);

export function validateDraftRequisitionBridge(
  draft: DraftRequisitionBridgeRecord,
  expectedTenantId: TenantId,
  linkedRecommendations: readonly PurchaseRecommendationRecord[] = [],
): DraftRequisitionValidationResult {
  const findings: PlanningFinding[] = [];
  const req = draft.requisition;

  if (req.tenantId !== expectedTenantId) {
    findings.push(makeFinding(PlanningReasonCode.TenantMismatch, 'requisition.tenantId', 'Requisition tenant mismatch.'));
  }
  if (draft.requestingActorKind === ActorKind.AiAgent) {
    findings.push(
      makeFinding(
        PlanningReasonCode.AiPromotionForbidden,
        'requestingActorKind',
        'AI actors cannot submit, promote, or approve requisitions.',
      ),
    );
  }
  if (draft.autoPromotedFromRecommendation !== false) {
    findings.push(
      makeFinding(
        PlanningReasonCode.AutoPromotionForbidden,
        'autoPromotedFromRecommendation',
        'Recommendations cannot be silently auto-promoted into requisitions.',
      ),
    );
  }
  if (draft.createsPurchaseOrder !== false || draft.createsFinancialCommitment !== false) {
    findings.push(
      makeFinding(
        PlanningReasonCode.MalformedInput,
        'boundaries',
        'Draft requisition bridge cannot create purchase orders or financial commitments.',
      ),
    );
  }
  if (!ALLOWED_DRAFT_BRIDGE_STATUSES.has(req.status)) {
    findings.push(
      makeFinding(
        PlanningReasonCode.UnsupportedRequisitionState,
        'requisition.status',
        `Status "${req.status}" is not permitted in P4.5 draft requisition bridge (allowed: draft, submitted, rejected).`,
      ),
    );
  }

  const seenLineIds = new Set<string>();
  const seenProdKeys = new Set<string>();
  for (let i = 0; i < req.lines.length; i++) {
    const line = req.lines[i];
    if (seenLineIds.has(line.lineId)) {
      findings.push(makeFinding(PlanningReasonCode.DuplicateRequisitionLine, `requisition.lines[${i}].lineId`, `Duplicate requisition lineId "${line.lineId}".`));
    } else {
      seenLineIds.add(line.lineId);
    }
    const prodKey = JSON.stringify([line.productId, line.baseUnitId, line.preferredSupplierId ?? 'NONE']);
    if (seenProdKeys.has(prodKey)) {
      findings.push(makeFinding(PlanningReasonCode.DuplicateRequisitionLine, `requisition.lines[${i}]`, `Duplicate product/unit/supplier line for "${line.productId}".`));
    } else {
      seenProdKeys.add(prodKey);
    }
    checkNonNegativeBigInt(line.requestedQty, `requisition.lines[${i}].requestedQty`, findings);
    checkNonNegativeBigInt(line.freeGoodsRequestedQty, `requisition.lines[${i}].freeGoodsRequestedQty`, findings);
    if (line.requestedQty === 0n && line.freeGoodsRequestedQty === 0n) {
      findings.push(makeFinding(PlanningReasonCode.InvalidQuantity, `requisition.lines[${i}]`, 'Requisition line must request a positive quantity.'));
    }
  }

  for (const rec of linkedRecommendations) {
    if (rec.tenantId !== req.tenantId) {
      findings.push(makeFinding(PlanningReasonCode.TenantMismatch, `linkedRecommendation.${rec.recommendationId}`, 'Linked recommendation tenant mismatch.'));
    }
    if (rec.warehouseId !== req.warehouseId) {
      findings.push(makeFinding(PlanningReasonCode.WarehouseMismatch, `linkedRecommendation.${rec.recommendationId}`, 'Linked recommendation warehouse mismatch.'));
    }
  }

  return Object.freeze({
    valid: findings.length === 0,
    requisitionId: req.requisitionId,
    findings: Object.freeze(findings),
    contractVersion: PURCHASE_PLANNING_CONTRACT_VERSION,
    nonClaims: PURCHASE_PLANNING_NON_CLAIMS,
  });
}
