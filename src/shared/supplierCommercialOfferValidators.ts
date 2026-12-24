/**
 * DISTROVA — P4.4: Pure, Deterministic Supplier Offer, Scheme, Price-Composition
 * & Lead-Time Policy Validators.
 *
 * STRICT INVARIANTS:
 * - Zero floating-point arithmetic for money, quantities, or ratios.
 * - Zero silent rounding, clamping, supplier selection, scheme application, or PO commit.
 * - Unresolved policies (`OD-01`–`OD-10` and P4.4 commercial policy topics) return
 *   explicit `status: 'UNRESOLVED_POLICY_REQUIRED'` instead of inventing defaults.
 * - Zero `Date.now()`, zero `Math.random()`, zero `.localeCompare()`, zero mutation.
 */

import { compareIsoDateOnly, validateIsoDateOnly } from './batchInventory.ts';
import {
  assertDimensionCompatible,
  convertQuantityExact,
  normalizePositiveRational,
  parsePositiveRational,
  TaxonomyError,
  type ExactRational,
} from './catalogueTaxonomy.ts';
import {
  CostEvidenceAvailabilityState,
  SUPPORTED_COST_CURRENCY,
} from './costEvidenceContracts.ts';
import { MAX_INVENTORY_SCALED_QUANTITY } from './inventory.ts';
import { FORBIDDEN_PROTOTYPE_KEYS } from './inventoryEvidenceContracts.ts';
import type { PaisaAmount } from './money.ts';
import type { ScaledQuantity } from './quantity.ts';
import type { TenantContext, TenantId } from './security.ts';
import {
  COMMERCIAL_OFFER_CONTRACT_VERSION,
  COMMERCIAL_OFFER_NON_CLAIMS,
  CommercialFindingSeverity,
  CommercialOfferErrorCode,
  MAX_OFFER_COLLECTION_SIZE,
  SchemeKind,
  SupplierOfferLifecycleStatus,
  type CommercialOfferFinding,
  type CommercialPriceCompositionInput,
  type CommercialPriceCompositionSummary,
  type CommercialUnresolvedPolicyTopic,
  type CommercialValidationResult,
  type LeadTimeCommitmentRecord,
  type SchemeApplicationRecord,
  type SupplierCommercialOfferRecord,
  type SupplierPriceListRecord,
  type SupplierSchemeRuleRecord,
  type TieredQuantityPriceBracket,
} from './supplierCommercialOfferContracts.ts';
import {
  validateEffectiveDateWindow,
  validateEffectiveDateWindowsNoOverlap,
} from './supplierIdentityValidators.ts';
import type { ProcurementOwnerDecisionId } from './procurementContracts.ts';

// ---------------------------------------------------------------------------
// Internal Pure Helpers
// ---------------------------------------------------------------------------

function cmpAscii(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function makeFinding(
  code: CommercialOfferErrorCode,
  field: string,
  message: string,
  severity: CommercialFindingSeverity = CommercialFindingSeverity.Error,
  policyRef: ProcurementOwnerDecisionId | CommercialUnresolvedPolicyTopic | null = null,
): CommercialOfferFinding {
  return Object.freeze({ code, severity, field, message, policyRef });
}

function makeOutcome<T>(
  value: T | null,
  findings: readonly CommercialOfferFinding[],
): CommercialValidationResult<T> {
  const hasUnresolved = findings.some(
    (f) => f.code === CommercialOfferErrorCode.UnresolvedPolicyRequired,
  );
  const hasHardError = findings.some(
    (f) =>
      f.code !== CommercialOfferErrorCode.UnresolvedPolicyRequired &&
      (f.severity === CommercialFindingSeverity.Error ||
        f.severity === CommercialFindingSeverity.Critical),
  );
  const status = hasHardError
    ? 'INVALID'
    : hasUnresolved
      ? 'UNRESOLVED_POLICY_REQUIRED'
      : 'VALID';
  return Object.freeze({
    valid: status === 'VALID',
    status,
    value: status === 'VALID' ? value : null,
    findings: Object.freeze([...findings]),
    contractVersion: COMMERCIAL_OFFER_CONTRACT_VERSION,
    nonClaims: COMMERCIAL_OFFER_NON_CLAIMS,
  });
}

function checkNonNegativeBigInt(
  raw: unknown,
  field: string,
  findings: CommercialOfferFinding[],
): raw is bigint {
  if (typeof raw !== 'bigint') {
    findings.push(
      makeFinding(CommercialOfferErrorCode.InvalidMoneyOrQuantity, field, `${field} must be a BigInt.`),
    );
    return false;
  }
  if (raw < 0n) {
    findings.push(
      makeFinding(CommercialOfferErrorCode.InvalidMoneyOrQuantity, field, `${field} cannot be negative.`),
    );
    return false;
  }
  if (raw > MAX_INVENTORY_SCALED_QUANTITY) {
    findings.push(
      makeFinding(CommercialOfferErrorCode.QuantityOverflow, field, `${field} exceeds signed 64-bit BIGINT ceiling.`),
    );
    return false;
  }
  return true;
}

/** Deterministic BigInt-safe canonical JSON serializer. */
export function serializeCommercialDeterministically(value: unknown): string {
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

export function detectCommercialHostileInput(
  value: unknown,
  maxDepth = 12,
): CommercialValidationResult<true> {
  const findings: CommercialOfferFinding[] = [];
  const visited = new WeakSet<object>();

  const walk = (node: unknown, path: string, depth: number): void => {
    if (node === null || typeof node !== 'object') return;
    if (depth > maxDepth) {
      findings.push(
        makeFinding(CommercialOfferErrorCode.MalformedInput, path, `Nesting depth exceeds ${maxDepth}.`),
      );
      return;
    }
    if (visited.has(node)) return;
    visited.add(node);

    if (Array.isArray(node)) {
      if (node.length > MAX_OFFER_COLLECTION_SIZE) {
        findings.push(
          makeFinding(
            CommercialOfferErrorCode.CollectionLimitExceeded,
            path,
            `Collection length ${node.length} exceeds ${MAX_OFFER_COLLECTION_SIZE}.`,
          ),
        );
        return;
      }
      for (let i = 0; i < node.length; i++) walk(node[i], `${path}[${i}]`, depth + 1);
      return;
    }

    for (const key of Object.getOwnPropertyNames(node)) {
      if (FORBIDDEN_PROTOTYPE_KEYS.has(key)) {
        findings.push(
          makeFinding(
            CommercialOfferErrorCode.PrototypePollutionKey,
            `${path}.${key}`,
            `Forbidden prototype key "${key}" rejected.`,
            CommercialFindingSeverity.Critical,
          ),
        );
      }
    }
    for (const key of Object.keys(node as Record<string, unknown>)) {
      walk((node as Record<string, unknown>)[key], `${path}.${key}`, depth + 1);
    }
  };

  walk(value, '$', 0);
  return makeOutcome(true, findings);
}

// ---------------------------------------------------------------------------
// 1. Price-List & Offer Validators
// ---------------------------------------------------------------------------

export function validateSupplierPriceListRecords(
  lists: readonly SupplierPriceListRecord[],
  expectedTenantId: TenantId,
): CommercialValidationResult<true> {
  const findings: CommercialOfferFinding[] = [];
  const overlapInputs = [];

  for (let i = 0; i < lists.length; i++) {
    const pl = lists[i];
    if (pl.tenantId !== expectedTenantId) {
      findings.push(
        makeFinding(CommercialOfferErrorCode.TenantMismatch, `lists[${i}].tenantId`, 'Price-list tenant mismatch.'),
      );
    }
    if (pl.currency !== SUPPORTED_COST_CURRENCY) {
      findings.push(
        makeFinding(
          CommercialOfferErrorCode.UnsupportedCurrency,
          `lists[${i}].currency`,
          `Currency "${pl.currency}" requires ratified OD-06 FX policy.`,
          CommercialFindingSeverity.Error,
          'OD-06',
        ),
      );
    }
    if (!pl.provenance.sourceRefId || !pl.provenance.sourceSystem) {
      findings.push(
        makeFinding(CommercialOfferErrorCode.MissingProvenance, `lists[${i}].provenance`, 'Price-list provenance is required.'),
      );
    }
    const winCheck = validateEffectiveDateWindow(pl.effectiveWindow, `lists[${i}].effectiveWindow`);
    if (!winCheck.valid) {
      findings.push(
        makeFinding(
          CommercialOfferErrorCode.InvalidDateRange,
          `lists[${i}].effectiveWindow`,
          winCheck.findings.map((f) => f.message).join('; '),
        ),
      );
    } else if (pl.status === SupplierOfferLifecycleStatus.Active) {
      overlapInputs.push({
        scopeKey: `${pl.tenantId}:${pl.supplierId}:${pl.priceListId}`,
        window: pl.effectiveWindow,
      });
    }
  }

  const overlapCheck = validateEffectiveDateWindowsNoOverlap(overlapInputs);
  if (!overlapCheck.valid) {
    for (const f of overlapCheck.findings) {
      findings.push(
        makeFinding(CommercialOfferErrorCode.OverlappingPriceListPeriod, f.field, f.message),
      );
    }
  }

  return makeOutcome(true, findings);
}

export function validateTieredQuantityPricing(
  brackets: readonly TieredQuantityPriceBracket[],
  expectedCurrency: string,
): CommercialValidationResult<true> {
  const findings: CommercialOfferFinding[] = [];
  if (brackets.length === 0) return makeOutcome(true, []);

  for (let i = 0; i < brackets.length; i++) {
    const b = brackets[i];
    const minOk = checkNonNegativeBigInt(b.minBaseQty, `brackets[${i}].minBaseQty`, findings);
    if (b.maxBaseQty !== null) {
      const maxOk = checkNonNegativeBigInt(b.maxBaseQty, `brackets[${i}].maxBaseQty`, findings);
      if (minOk && maxOk && b.maxBaseQty < b.minBaseQty) {
        findings.push(
          makeFinding(CommercialOfferErrorCode.InvalidTierBracket, `brackets[${i}]`, 'maxBaseQty precedes minBaseQty.'),
        );
      }
    }
    if (b.currency !== expectedCurrency) {
      findings.push(
        makeFinding(CommercialOfferErrorCode.UnsupportedCurrency, `brackets[${i}].currency`, 'Tier currency mismatches offer currency.'),
      );
    }
    if (b.unitPricePaisa === null && b.exactUnitRate === null) {
      findings.push(
        makeFinding(CommercialOfferErrorCode.InvalidTierBracket, `brackets[${i}]`, 'Tier bracket must supply unitPricePaisa or exactUnitRate.'),
      );
    } else if (b.unitPricePaisa !== null) {
      checkNonNegativeBigInt(b.unitPricePaisa, `brackets[${i}].unitPricePaisa`, findings);
    }
  }

  const sorted = [...brackets].sort((a, b) =>
    a.minBaseQty < b.minBaseQty ? -1 : a.minBaseQty > b.minBaseQty ? 1 : 0,
  );
  for (let i = 1; i < sorted.length; i++) {
    const prev = sorted[i - 1];
    const curr = sorted[i];
    if (prev.maxBaseQty === null || curr.minBaseQty <= prev.maxBaseQty) {
      findings.push(
        makeFinding(
          CommercialOfferErrorCode.InvalidTierBracket,
          `brackets[${i}]`,
          `Tiered pricing bracket starting at ${curr.minBaseQty} overlaps previous ending ${prev.maxBaseQty ?? 'OPEN'}.`,
        ),
      );
    }
  }

  return makeOutcome(true, findings);
}

export interface OfferValidationRequest {
  readonly offer: SupplierCommercialOfferRecord;
  readonly expectedTenantId: TenantId;
  readonly tenantContext: TenantContext | null | undefined;
  readonly businessDate: string;
  readonly orderQtyBaseUnits?: ScaledQuantity | null;
}

export function validateSupplierCommercialOffer(
  request: OfferValidationRequest,
): CommercialValidationResult<true> {
  const { offer } = request;
  const findings: CommercialOfferFinding[] = [];

  if (!request.tenantContext || request.tenantContext.source !== 'auth_token') {
    findings.push(
      makeFinding(CommercialOfferErrorCode.TenantContextUnverified, 'tenantContext', 'Verified auth_token TenantContext required.'),
    );
  } else if (request.tenantContext.tenantId !== request.expectedTenantId) {
    findings.push(
      makeFinding(CommercialOfferErrorCode.TenantMismatch, 'tenantContext.tenantId', 'TenantContext mismatch.'),
    );
  }

  if (offer.tenantId !== request.expectedTenantId) {
    findings.push(makeFinding(CommercialOfferErrorCode.TenantMismatch, 'offer.tenantId', 'Offer tenant mismatch.'));
  }

  if (offer.currency !== SUPPORTED_COST_CURRENCY) {
    findings.push(
      makeFinding(
        CommercialOfferErrorCode.UnsupportedCurrency,
        'offer.currency',
        `Currency "${offer.currency}" requires ratified OD-06 FX policy.`,
        CommercialFindingSeverity.Error,
        'OD-06',
      ),
    );
  }

  if (offer.productMappingRef) {
    const m = offer.productMappingRef;
    if (m.tenantId !== offer.tenantId) {
      findings.push(makeFinding(CommercialOfferErrorCode.TenantMismatch, 'productMappingRef.tenantId', 'Mapping tenant mismatch.'));
    }
    if (m.supplierId !== offer.supplierId) {
      findings.push(makeFinding(CommercialOfferErrorCode.SupplierMismatch, 'productMappingRef.supplierId', 'Mapping supplierId mismatch.'));
    }
    if (m.productId !== offer.productId) {
      findings.push(makeFinding(CommercialOfferErrorCode.ProductMismatch, 'productMappingRef.productId', 'Mapping productId mismatch.'));
    }
  }

  if (offer.moqConstraint.productId !== offer.productId) {
    findings.push(
      makeFinding(CommercialOfferErrorCode.ProductMismatch, 'moqConstraint.productId', 'MOQ constraint productId does not match offer.'),
    );
  }

  // Validity window & expiry against explicit businessDate
  const bizCheck = validateIsoDateOnly(request.businessDate, 'businessDate');
  const winCheck = validateEffectiveDateWindow(offer.effectiveWindow, 'offer.effectiveWindow');
  if (!bizCheck.valid) {
    findings.push(makeFinding(CommercialOfferErrorCode.InvalidDateRange, 'businessDate', bizCheck.message));
  } else if (!winCheck.valid) {
    findings.push(
      makeFinding(
        CommercialOfferErrorCode.InvalidDateRange,
        'offer.effectiveWindow',
        winCheck.findings.map((f) => f.message).join('; '),
      ),
    );
  } else {
    if (compareIsoDateOnly(request.businessDate, offer.effectiveWindow.validFrom) < 0) {
      findings.push(
        makeFinding(CommercialOfferErrorCode.OfferNotYetValid, 'offer.effectiveWindow.validFrom', `Offer not yet valid on ${request.businessDate}.`),
      );
    }
    if (
      offer.effectiveWindow.validUntil !== null &&
      compareIsoDateOnly(request.businessDate, offer.effectiveWindow.validUntil) > 0
    ) {
      findings.push(
        makeFinding(CommercialOfferErrorCode.OfferExpired, 'offer.effectiveWindow.validUntil', `Offer expired on ${offer.effectiveWindow.validUntil}.`),
      );
    }
  }

  // Level price pack conversions (exact rational check, zero silent rounding)
  for (let i = 0; i < offer.levelPrices.length; i++) {
    const lp = offer.levelPrices[i];
    if (lp.currency !== offer.currency) {
      findings.push(makeFinding(CommercialOfferErrorCode.UnsupportedCurrency, `levelPrices[${i}].currency`, 'Level price currency mismatch.'));
    }
    if (lp.pricePaisa === null && lp.exactUnitRate === null) {
      findings.push(makeFinding(CommercialOfferErrorCode.InvalidMoneyOrQuantity, `levelPrices[${i}]`, 'Price entry requires pricePaisa or exactUnitRate.'));
    } else if (lp.pricePaisa !== null) {
      checkNonNegativeBigInt(lp.pricePaisa, `levelPrices[${i}].pricePaisa`, findings);
    }
    let normalized: ExactRational;
    try {
      normalized =
        typeof lp.baseQtyPerLevel.numerator === 'bigint' &&
        typeof lp.baseQtyPerLevel.denominator === 'bigint'
          ? normalizePositiveRational(lp.baseQtyPerLevel.numerator, lp.baseQtyPerLevel.denominator)
          : parsePositiveRational(lp.baseQtyPerLevel);
      assertDimensionCompatible(lp.unitDimension, lp.unitDimension);
    } catch (err) {
      const msg = err instanceof TaxonomyError ? err.message : 'Invalid exact rational pack conversion factor.';
      findings.push(makeFinding(CommercialOfferErrorCode.InvalidPackConversion, `levelPrices[${i}].baseQtyPerLevel`, msg));
      continue;
    }

    if (lp.exactProductRequired && (1_000n * normalized.numerator) % normalized.denominator !== 0n) {
      findings.push(
        makeFinding(
          CommercialOfferErrorCode.InvalidPackConversion,
          `levelPrices[${i}].baseQtyPerLevel`,
          `Fractional pack conversion ${normalized.numerator}/${normalized.denominator} cannot convert exactly to scale 1000 without explicit rounding policy.`,
        ),
      );
    } else if (!lp.exactProductRequired && lp.roundingMode === null) {
      findings.push(
        makeFinding(
          CommercialOfferErrorCode.UnresolvedPolicyRequired,
          `levelPrices[${i}].roundingMode`,
          'Explicit roundingMode required for non-exact pack conversion.',
          CommercialFindingSeverity.Error,
          'rounding_mode',
        ),
      );
    } else if (!lp.exactProductRequired && lp.roundingMode !== null) {
      // Confirm canonical conversion executes cleanly without float math.
      convertQuantityExact(1_000n as ScaledQuantity, normalized, lp.roundingMode);
    }
  }

  // Optional orderQty MOQ & order-multiple check
  if (request.orderQtyBaseUnits !== undefined && request.orderQtyBaseUnits !== null) {
    const qtyOk = checkNonNegativeBigInt(request.orderQtyBaseUnits, 'orderQtyBaseUnits', findings);
    const moqOk = checkNonNegativeBigInt(offer.moqConstraint.minimumOrderQty, 'moqConstraint.minimumOrderQty', findings);
    const multOk = checkNonNegativeBigInt(offer.moqConstraint.packMultipleQty, 'moqConstraint.packMultipleQty', findings);
    if (qtyOk && moqOk && request.orderQtyBaseUnits < offer.moqConstraint.minimumOrderQty && !offer.moqConstraint.allowBelowMoqOverrideRef) {
      findings.push(
        makeFinding(
          CommercialOfferErrorCode.MoqViolation,
          'orderQtyBaseUnits',
          `Order quantity (${request.orderQtyBaseUnits}) is below MOQ (${offer.moqConstraint.minimumOrderQty}).`,
        ),
      );
    }
    if (qtyOk && multOk && offer.moqConstraint.packMultipleQty > 0n && request.orderQtyBaseUnits % offer.moqConstraint.packMultipleQty !== 0n) {
      findings.push(
        makeFinding(
          CommercialOfferErrorCode.OrderMultipleViolation,
          'orderQtyBaseUnits',
          `Order quantity (${request.orderQtyBaseUnits}) is not an exact multiple of ${offer.moqConstraint.packMultipleQty}.`,
        ),
      );
    }
  }

  const tierCheck = validateTieredQuantityPricing(offer.tierPricing, offer.currency);
  if (!tierCheck.valid) findings.push(...tierCheck.findings);

  if (offer.unitCostPrecisionPolicyRef.resolutionState === 'UNRESOLVED_OWNER_SIGN_OFF_REQUIRED') {
    findings.push(
      makeFinding(
        CommercialOfferErrorCode.UnresolvedPolicyRequired,
        'unitCostPrecisionPolicyRef',
        'OD-03 unit-cost precision policy remains unresolved.',
        CommercialFindingSeverity.Error,
        'OD-03',
      ),
    );
  }

  return makeOutcome(true, findings);
}

// ---------------------------------------------------------------------------
// 2. FMCG Scheme Rules, Bonus-Cap, Duplicate & Stacking Validators
// ---------------------------------------------------------------------------

export function validateSchemeRulesAndApplications(
  rules: readonly SupplierSchemeRuleRecord[],
  applications: readonly SchemeApplicationRecord[],
  expectedTenantId: TenantId,
): CommercialValidationResult<true> {
  const findings: CommercialOfferFinding[] = [];
  const ruleMap = new Map<string, SupplierSchemeRuleRecord>();

  for (let i = 0; i < rules.length; i++) {
    const r = rules[i];
    if (r.tenantId !== expectedTenantId) {
      findings.push(makeFinding(CommercialOfferErrorCode.TenantMismatch, `rules[${i}].tenantId`, 'Scheme rule tenant mismatch.'));
    }
    const winCheck = validateEffectiveDateWindow(r.effectiveWindow, `rules[${i}].effectiveWindow`);
    if (!winCheck.valid) {
      findings.push(makeFinding(CommercialOfferErrorCode.InvalidDateRange, `rules[${i}].effectiveWindow`, 'Invalid scheme effective window.'));
    }
    if (
      (r.kind === SchemeKind.BuyXGetY || r.kind === SchemeKind.ThresholdQuantityFree) &&
      (r.triggerMinBaseQty <= 0n || r.freeBaseQtyPerTrigger <= 0n)
    ) {
      findings.push(
        makeFinding(CommercialOfferErrorCode.InvalidSchemeThreshold, `rules[${i}]`, 'Buy-X-Get-Y / threshold scheme requires strictly positive trigger and free quantities.'),
      );
    }
    if (r.maxFreeBaseQtyCap !== null && r.maxFreeBaseQtyCap < 0n) {
      findings.push(
        makeFinding(CommercialOfferErrorCode.InvalidSchemeThreshold, `rules[${i}].maxFreeBaseQtyCap`, 'maxFreeBaseQtyCap cannot be negative.'),
      );
    }
    if (r.stackingPolicy.resolutionState === 'UNRESOLVED_OWNER_SIGN_OFF_REQUIRED') {
      findings.push(
        makeFinding(
          CommercialOfferErrorCode.UnresolvedPolicyRequired,
          `rules[${i}].stackingPolicy`,
          'Scheme stacking/exclusivity policy is unresolved.',
          CommercialFindingSeverity.Error,
          'scheme_stacking_exclusivity',
        ),
      );
    }
    if (r.freeGoodsCostAllocationPolicyRef.resolutionState === 'UNRESOLVED_OWNER_SIGN_OFF_REQUIRED') {
      findings.push(
        makeFinding(
          CommercialOfferErrorCode.UnresolvedPolicyRequired,
          `rules[${i}].freeGoodsCostAllocationPolicyRef`,
          'OD-05 free-goods cost allocation policy remains unresolved.',
          CommercialFindingSeverity.Error,
          'OD-05',
        ),
      );
    }
    ruleMap.set(r.schemeRuleId, r);
  }

  const seenAppIds = new Set<string>();
  const seenOfferRuleClaims = new Set<string>();
  const appsByOffer = new Map<string, { rule: SupplierSchemeRuleRecord; app: SchemeApplicationRecord }[]>();

  for (let i = 0; i < applications.length; i++) {
    const app = applications[i];
    if (app.tenantId !== expectedTenantId) {
      findings.push(makeFinding(CommercialOfferErrorCode.TenantMismatch, `applications[${i}].tenantId`, 'Scheme application tenant mismatch.'));
    }
    if (app.treatsFreeGoodsAsPaidInventory !== false) {
      findings.push(
        makeFinding(
          CommercialOfferErrorCode.FreeGoodsConflatedWithPaid,
          `applications[${i}].treatsFreeGoodsAsPaidInventory`,
          'Free goods can never be silently treated as paid inventory.',
        ),
      );
    }
    if (!app.approvalRef) {
      findings.push(
        makeFinding(CommercialOfferErrorCode.UnapprovedScheme, `applications[${i}].approvalRef`, 'Unapproved scheme application is prohibited.'),
      );
    }
    if (seenAppIds.has(app.applicationId)) {
      findings.push(makeFinding(CommercialOfferErrorCode.DuplicateBonusClaim, `applications[${i}].applicationId`, `Duplicate scheme applicationId "${app.applicationId}".`));
    } else {
      seenAppIds.add(app.applicationId);
    }

    const claimKey = JSON.stringify([app.offerId, app.schemeRuleId, app.productId]);
    if (seenOfferRuleClaims.has(claimKey)) {
      findings.push(
        makeFinding(
          CommercialOfferErrorCode.DuplicateBonusClaim,
          `applications[${i}]`,
          `Duplicate bonus/scheme claim for offer "${app.offerId}", rule "${app.schemeRuleId}", product "${app.productId}".`,
        ),
      );
    } else {
      seenOfferRuleClaims.add(claimKey);
    }

    const rule = ruleMap.get(app.schemeRuleId);
    if (!rule) continue;

    if (rule.supplierId !== app.supplierId) {
      findings.push(makeFinding(CommercialOfferErrorCode.SupplierMismatch, `applications[${i}].supplierId`, 'Application supplierId mismatches scheme rule.'));
    }
    if (!rule.eligibleProductIds.includes(app.productId)) {
      findings.push(makeFinding(CommercialOfferErrorCode.ProductMismatch, `applications[${i}].productId`, 'Product is not eligible for referenced scheme rule.'));
    }

    // Free-goods entitlement cap & diversion defense
    if (
      (rule.kind === SchemeKind.BuyXGetY || rule.kind === SchemeKind.ThresholdQuantityFree) &&
      rule.triggerMinBaseQty > 0n
    ) {
      const triggers = app.purchasedBaseQty / rule.triggerMinBaseQty;
      let maxEntitled = triggers * rule.freeBaseQtyPerTrigger;
      if (rule.maxFreeBaseQtyCap !== null && maxEntitled > rule.maxFreeBaseQtyCap) {
        maxEntitled = rule.maxFreeBaseQtyCap;
      }
      if (app.claimedFreeBaseQty > maxEntitled) {
        findings.push(
          makeFinding(
            CommercialOfferErrorCode.FreeGoodsCapExceeded,
            `applications[${i}].claimedFreeBaseQty`,
            `Claimed free qty (${app.claimedFreeBaseQty}) exceeds entitled max (${maxEntitled}).`,
          ),
        );
      }
    }

    const list = appsByOffer.get(app.offerId) ?? [];
    list.push({ rule, app });
    appsByOffer.set(app.offerId, list);
  }

  // Stacking / exclusivity conflict detection per offer
  for (const [offerId, entries] of appsByOffer.entries()) {
    if (entries.length <= 1) continue;
    const exclusiveSingle = entries.some((e) => e.rule.stackingPolicy.mode === 'EXCLUSIVE_SINGLE_MANUAL');
    if (exclusiveSingle) {
      findings.push(
        makeFinding(
          CommercialOfferErrorCode.SchemeStackingConflict,
          `offer.${offerId}`,
          `Exclusive scheme conflicts with ${entries.length} concurrent scheme applications on offer "${offerId}".`,
          CommercialFindingSeverity.Error,
          'scheme_stacking_exclusivity',
        ),
      );
      continue;
    }
    const groups = new Set<string>();
    for (const e of entries) {
      if (e.rule.stackingPolicy.mode === 'GROUP_EXCLUSIVE' && e.rule.stackingPolicy.exclusivityGroupKey) {
        const g = e.rule.stackingPolicy.exclusivityGroupKey;
        if (groups.has(g)) {
          findings.push(
            makeFinding(
              CommercialOfferErrorCode.SchemeStackingConflict,
              `offer.${offerId}.group.${g}`,
              `Multiple schemes from exclusive group "${g}" applied to offer "${offerId}".`,
              CommercialFindingSeverity.Error,
              'scheme_stacking_exclusivity',
            ),
          );
        }
        groups.add(g);
      }
    }
  }

  return makeOutcome(true, findings);
}

// ---------------------------------------------------------------------------
// 3. Commercial Price Composition Validator (Exact BigInt, Zero Defaults)
// ---------------------------------------------------------------------------

export function validateCommercialPriceComposition(
  input: CommercialPriceCompositionInput,
): CommercialValidationResult<CommercialPriceCompositionSummary> {
  const findings: CommercialOfferFinding[] = [];

  if (input.currency !== SUPPORTED_COST_CURRENCY) {
    findings.push(
      makeFinding(CommercialOfferErrorCode.UnsupportedCurrency, 'currency', `Currency "${input.currency}" requires OD-06.`, CommercialFindingSeverity.Error, 'OD-06'),
    );
  }
  if (input.taxEvidenceState !== CostEvidenceAvailabilityState.Present) {
    findings.push(
      makeFinding(CommercialOfferErrorCode.MissingTaxEvidence, 'taxEvidenceState', `Tax evidence state is "${input.taxEvidenceState}" (never defaulted to zero).`),
    );
  }

  const baseOk = checkNonNegativeBigInt(input.basePricePaisa, 'basePricePaisa', findings);
  const discOk = checkNonNegativeBigInt(input.lineDiscountPaisa, 'lineDiscountPaisa', findings);
  const schemeOk = checkNonNegativeBigInt(input.schemeBenefitPaisa, 'schemeBenefitPaisa', findings);

  let freightTotal = 0n;
  for (let i = 0; i < input.freightCharges.length; i++) {
    const fc = input.freightCharges[i];
    if (fc.currency !== input.currency) {
      findings.push(makeFinding(CommercialOfferErrorCode.UnsupportedCurrency, `freightCharges[${i}].currency`, 'Freight currency mismatch.'));
    }
    if (checkNonNegativeBigInt(fc.amountPaisa, `freightCharges[${i}].amountPaisa`, findings)) {
      freightTotal += fc.amountPaisa;
    }
  }

  let taxTotal = 0n;
  for (let i = 0; i < input.taxLines.length; i++) {
    if (checkNonNegativeBigInt(input.taxLines[i].amountPaisa, `taxLines[${i}].amountPaisa`, findings)) {
      taxTotal += input.taxLines[i].amountPaisa;
    }
  }

  let otherTotal = 0n;
  for (let i = 0; i < input.otherCharges.length; i++) {
    const oc = input.otherCharges[i];
    if (oc.currency !== input.currency) {
      findings.push(makeFinding(CommercialOfferErrorCode.UnsupportedCurrency, `otherCharges[${i}].currency`, 'Other charge currency mismatch.'));
    }
    if (checkNonNegativeBigInt(oc.amountPaisa, `otherCharges[${i}].amountPaisa`, findings)) {
      otherTotal += oc.amountPaisa;
    }
  }

  // Unresolved policy checks — NEVER invent ordering, inclusion, allocation, or rounding
  const policyChecks: readonly [typeof input.discountOrderingPolicyRef, CommercialUnresolvedPolicyTopic | ProcurementOwnerDecisionId][] = [
    [input.discountOrderingPolicyRef, 'discount_application_ordering'],
    [input.taxInclusionPolicyRef, 'tax_inclusion_exclusion'],
    [input.freightAllocationPolicyRef, 'OD-04'],
    [input.freeGoodsAllocationPolicyRef, 'OD-05'],
    [input.roundingPolicyRef, 'rounding_mode'],
  ];
  for (const [policy, topic] of policyChecks) {
    if (policy.resolutionState === 'UNRESOLVED_OWNER_SIGN_OFF_REQUIRED') {
      findings.push(
        makeFinding(
          CommercialOfferErrorCode.UnresolvedPolicyRequired,
          topic,
          `Required policy "${topic}" remains unresolved; P4.4 will not invent a default.`,
          CommercialFindingSeverity.Error,
          topic,
        ),
      );
    }
  }

  if (!baseOk || !discOk || !schemeOk) {
    return makeOutcome<CommercialPriceCompositionSummary>(null, findings);
  }

  const totalDiscount = input.lineDiscountPaisa + input.schemeBenefitPaisa;
  if (totalDiscount > input.basePricePaisa) {
    findings.push(
      makeFinding(
        CommercialOfferErrorCode.CommercialComponentMismatch,
        'lineDiscountPaisa',
        `Combined discount and scheme benefit (${totalDiscount}) exceed base price (${input.basePricePaisa}).`,
      ),
    );
  }

  const computedNet = input.basePricePaisa - totalDiscount + freightTotal + taxTotal + otherTotal;
  let variance: PaisaAmount | null = null;
  if (input.expectedPayablePaisa !== null) {
    if (checkNonNegativeBigInt(input.expectedPayablePaisa, 'expectedPayablePaisa', findings)) {
      variance = (input.expectedPayablePaisa - computedNet) as PaisaAmount;
      if (variance !== 0n) {
        findings.push(
          makeFinding(
            CommercialOfferErrorCode.CommercialComponentMismatch,
            'expectedPayablePaisa',
            `Expected payable (${input.expectedPayablePaisa}) differs from exact component total (${computedNet}) by ${variance} paisa.`,
          ),
        );
      }
    }
  }

  return makeOutcome(
    Object.freeze({
      basePricePaisa: input.basePricePaisa,
      totalDiscountAndSchemePaisa: totalDiscount as PaisaAmount,
      totalFreightPaisa: freightTotal as PaisaAmount,
      totalTaxEvidencePaisa: taxTotal as PaisaAmount,
      totalOtherChargesPaisa: otherTotal as PaisaAmount,
      computedNetTotalPaisa: computedNet as PaisaAmount,
      varianceVsExpectedPaisa: variance,
    }),
    findings,
  );
}

// ---------------------------------------------------------------------------
// 4. Lead-Time & Delivery Commitment Validator
// ---------------------------------------------------------------------------

export function validateLeadTimeCommitmentRecord(
  record: LeadTimeCommitmentRecord,
  expectedTenantId: TenantId,
): CommercialValidationResult<true> {
  const findings: CommercialOfferFinding[] = [];

  if (record.tenantId !== expectedTenantId) {
    findings.push(makeFinding(CommercialOfferErrorCode.TenantMismatch, 'tenantId', 'Lead-time tenant mismatch.'));
  }
  if (record.isCalibratedPrediction !== false || record.isLiveDeliveryTracking !== false) {
    findings.push(
      makeFinding(
        CommercialOfferErrorCode.ClaimedPredictionOrTracking,
        'flags',
        'P4.4 lead-time contracts cannot claim calibrated predictions or live delivery tracking.',
      ),
    );
  }
  if (
    !Number.isInteger(record.minDays) ||
    !Number.isInteger(record.committedDays) ||
    !Number.isInteger(record.maxDays) ||
    record.minDays < 0 ||
    record.committedDays < record.minDays ||
    record.maxDays < record.committedDays
  ) {
    findings.push(
      makeFinding(
        CommercialOfferErrorCode.InvalidLeadTimeRange,
        'committedDays',
        `Invalid lead-time range: min=${record.minDays}, committed=${record.committedDays}, max=${record.maxDays}.`,
      ),
    );
  }
  if (record.dayBasis === 'unresolved' || record.dayBasisPolicyRef.resolutionState === 'UNRESOLVED_OWNER_SIGN_OFF_REQUIRED') {
    findings.push(
      makeFinding(
        CommercialOfferErrorCode.UnresolvedPolicyRequired,
        'dayBasis',
        'Lead-time day basis (business vs calendar days) remains unresolved.',
        CommercialFindingSeverity.Error,
        'lead_time_day_basis',
      ),
    );
  }
  const dispatchWin = validateEffectiveDateWindow(record.expectedDispatchWindow, 'expectedDispatchWindow');
  const deliveryWin = validateEffectiveDateWindow(record.expectedDeliveryWindow, 'expectedDeliveryWindow');
  if (!dispatchWin.valid) {
    findings.push(makeFinding(CommercialOfferErrorCode.InvalidLeadTimeWindow, 'expectedDispatchWindow', 'Invalid dispatch window.'));
  }
  if (!deliveryWin.valid) {
    findings.push(makeFinding(CommercialOfferErrorCode.InvalidLeadTimeWindow, 'expectedDeliveryWindow', 'Invalid delivery window.'));
  }
  if (dispatchWin.valid && deliveryWin.valid) {
    if (compareIsoDateOnly(record.expectedDeliveryWindow.validFrom, record.expectedDispatchWindow.validFrom) < 0) {
      findings.push(
        makeFinding(
          CommercialOfferErrorCode.InvalidLeadTimeWindow,
          'expectedDeliveryWindow.validFrom',
          'Delivery window start cannot precede dispatch window start.',
        ),
      );
    }
  }
  if (record.evidenceKind === 'revised_commitment' && (!record.revisionReason || record.revisionReason.trim().length === 0)) {
    findings.push(
      makeFinding(CommercialOfferErrorCode.MissingProvenance, 'revisionReason', 'Revised commitment requires explicit revisionReason.'),
    );
  }
  if (
    record.commitmentRef.warehouseId !== null &&
    record.commitmentRef.warehouseId !== record.warehouseId
  ) {
    findings.push(
      makeFinding(CommercialOfferErrorCode.WarehouseMismatch, 'commitmentRef.warehouseId', 'Commitment reference warehouse mismatch.'),
    );
  }

  return makeOutcome(true, findings);
}
