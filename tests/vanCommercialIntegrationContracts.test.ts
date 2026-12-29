/**
 * P9.10 — Pricing, Schemes & Credit Integration Adversarial Tests.
 *
 * Pure, deterministic tests over `src/shared/vanCommercialIntegrationContracts.ts`
 * and `src/shared/vanCommercialIntegrationValidators.ts`. Synthetic fixtures only —
 * zero live P6 pricing/credit services, zero order creation, zero stock or Khata posting.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import type { ProductId } from '../src/shared/catalogue.ts';
import { UnitDimension, type UnitId } from '../src/shared/catalogueTaxonomy.ts';
import { DELIVERY_LOCK_SUB_TIER } from '../src/shared/deliveryContracts.ts';
import { asPaisa } from '../src/shared/money.ts';
import type { OutletId } from '../src/shared/outletIdentityContracts.ts';
import type { CustomerId, PartyId } from '../src/shared/partyIdentityContracts.ts';
import { asScaledQuantity } from '../src/shared/quantity.ts';
import { SALES_CREDIT_ENGINE_VERSION } from '../src/shared/salesCreditEngine.ts';
import type {
  SalesApprovalRefId,
  SalesDiscountSnapshotId,
  SalesPriceSnapshotId,
} from '../src/shared/salesOrderContracts.ts';
import {
  PRICING_INTEGRITY_ALGORITHM,
  SALES_PRICING_ENGINE_VERSION,
} from '../src/shared/salesPricingEngine.ts';
import type { ActorId, TenantId } from '../src/shared/security.ts';
import type { SchemeRuleId } from '../src/shared/supplierCommercialOfferContracts.ts';
import {
  VAN_COMMERCIAL_INTEGRATION_NON_CLAIMS,
  VAN_COMMERCIAL_INTEGRATION_VERSION,
  VAN_COMMERCIAL_PRESERVED_DELIVERY_LOCK_SUB_TIER,
  VAN_COMMERCIAL_PROPOSED_LOCK_SUB_TIER,
  VanCommercialIntegrationErrorCode,
  asCommercialAssessmentId,
  asCommercialIntegrationOpId,
  asCreditAssessmentRefId,
  asDiscountQuotationRefId,
  asPricingRequestRefId,
  asSchemeEligibilityEvidenceId,
  type CommercialLineAssessmentInput,
  type CreditIntegrationRecord,
  type PricingEvidenceRecord,
  type SchemeIntegrationRef,
  type UnifiedCommercialAssessmentInput,
} from '../src/shared/vanCommercialIntegrationContracts.ts';
import {
  assertCommercialAuthorityAvailable,
  evaluateCommercialIntegrationIdempotency,
  evaluateUnifiedCommercialAssessment,
  type CommercialIntegrationValidationContext,
} from '../src/shared/vanCommercialIntegrationValidators.ts';
import {
  asCustomerSalesInteractionId,
  asMobileSalesCartLineId,
  asMobileSalesOrderIntentId,
  asMobileSalesSessionId,
} from '../src/shared/vanMobileSalesContracts.ts';

// ---------------------------------------------------------------------------
// Local Test-Only Branded Casts & Synthetic Fixtures
// ---------------------------------------------------------------------------

const asTenantId = (v: string): TenantId => v as TenantId;
const asActorId = (v: string): ActorId => v as ActorId;
const asPartyId = (v: string): PartyId => v as PartyId;
const asCustomerId = (v: string): CustomerId => v as CustomerId;
const asOutletId = (v: string): OutletId => v as OutletId;
const asProductId = (v: string): ProductId => v as ProductId;
const asUnitId = (v: string): UnitId => v as UnitId;
const asPriceSnapshotId = (v: string): SalesPriceSnapshotId => v as SalesPriceSnapshotId;
const asDiscountSnapshotId = (v: string): SalesDiscountSnapshotId => v as SalesDiscountSnapshotId;
const asSalesApprovalRefId = (v: string): SalesApprovalRefId => v as SalesApprovalRefId;
const asSchemeRuleId = (v: string): SchemeRuleId => v as SchemeRuleId;

const TENANT_A = asTenantId('tenant-a');
const TENANT_B = asTenantId('tenant-b');
const SESSION_A = asMobileSalesSessionId('mss-01');
const SESSION_B = asMobileSalesSessionId('mss-other-99');
const INTERACTION_ID = asCustomerSalesInteractionId('csi-01');
const INTENT_ID = asMobileSalesOrderIntentId('msoi-01');
const PARTY_ID = asPartyId('party-01');
const CUSTOMER_ID = asCustomerId('cust-01');
const OUTLET_ID = asOutletId('outlet-01');
const PROD_1 = asProductId('prod-cola-1l');
const PROD_2 = asProductId('prod-juice-500ml');
const UNIT_CASE = asUnitId('unit-case');
const SHA_A = 'a'.repeat(64);
const SHA_B = 'b'.repeat(64);
const AS_OF_DATE = '2026-12-28';
const AS_OF_UTC = '2026-12-28T09:00:00Z';

function deepFreeze<T>(obj: T): T {
  if (obj === null || typeof obj !== 'object') return obj;
  Object.freeze(obj);
  for (const key of Object.keys(obj as Record<string, unknown>)) {
    deepFreeze((obj as Record<string, unknown>)[key]);
  }
  return obj;
}

function makePricingEvidence(overrides?: Partial<PricingEvidenceRecord>): PricingEvidenceRecord {
  return {
    requestRef: {
      pricingRequestRefId: asPricingRequestRefId('preq-01'),
      tenantId: TENANT_A,
      sessionId: SESSION_A,
      partyId: PARTY_ID,
      customerId: CUSTOMER_ID,
      outletId: OUTLET_ID,
      productId: PROD_1,
      unitId: UNIT_CASE,
      unitDimension: UnitDimension.Count,
      quantity: asScaledQuantity(2_000n),
      effectiveDateIso: AS_OF_DATE,
      currency: 'PKR',
      requestedAtUtc: '2026-12-28T08:40:00Z',
    },
    priceSnapshotId: asPriceSnapshotId('psnap-01'),
    taxSnapshotId: null,
    quotedUnitPricePaisa: asPaisa(125_000n),
    p6EngineVersion: SALES_PRICING_ENGINE_VERSION,
    integrityAlgorithm: PRICING_INTEGRITY_ALGORITHM,
    quoteDigestSha256: SHA_A,
    isPolicyRatified: true,
    capturedAtUtc: '2026-12-28T08:45:00Z',
    validUntilUtc: '2026-12-28T12:00:00Z',
    provenanceRef: 'p6-quote-ref-01',
    availabilityState: 'available',
    rejectionCode: null,
    authorizesPricing: false,
    isAuthoritativePriceCalculation: false,
    ...overrides,
  };
}

function makeSchemeRef(overrides?: Partial<SchemeIntegrationRef>): SchemeIntegrationRef {
  return {
    schemeEligibilityId: asSchemeEligibilityEvidenceId('selig-01'),
    schemeRuleId: asSchemeRuleId('srule-01'),
    schemeApplicationId: null,
    discountSnapshotId: asDiscountSnapshotId('dsnap-01'),
    discountQuotationRefId: asDiscountQuotationRefId('dquote-01'),
    tenantId: TENANT_A,
    sessionId: SESSION_A,
    productId: PROD_1,
    currency: 'PKR',
    outcome: 'eligible',
    exclusivityGroupKey: 'grp-promo-a',
    stackingMode: 'single_only',
    stackingPolicyVerified: true,
    referencedDiscountPaisa: asPaisa(5_000n),
    overrideRequested: false,
    overrideApprovalRefId: null,
    overrideApprovedByActorId: null,
    rejectionReason: null,
    supersededBySchemeEligibilityId: null,
    capturedAtUtc: '2026-12-28T08:45:00Z',
    validUntilUtc: '2026-12-28T12:00:00Z',
    provenanceRef: 'p6-scheme-ref-01',
    availabilityState: 'available',
    authorizesDiscount: false,
    decidesEligibility: false,
    ...overrides,
  };
}

function makeCreditRecord(overrides?: Partial<CreditIntegrationRecord>): CreditIntegrationRecord {
  return {
    creditAssessmentRefId: asCreditAssessmentRefId('cred-01'),
    tenantId: TENANT_A,
    sessionId: SESSION_A,
    partyId: PARTY_ID,
    customerId: CUSTOMER_ID,
    currency: 'PKR',
    p6EngineVersion: SALES_CREDIT_ENGINE_VERSION,
    decisionOutcome: 'APPROVED_WITHIN_LIMIT_SIMULATION',
    creditLimitRefPaisa: asPaisa(500_000n),
    outstandingBalanceObservedPaisa: asPaisa(100_000n),
    projectedExposurePaisa: asPaisa(350_000n),
    restrictionStatus: 'none',
    availabilityState: 'available',
    capturedAtUtc: '2026-12-28T08:50:00Z',
    validUntilUtc: '2026-12-28T11:00:00Z',
    provenanceRef: 'p6-credit-ref-01',
    authorizesCredit: false,
    overridesBlockedCustomer: false,
    isDuplicateKhataLedger: false,
    ...overrides,
  };
}

function makeLine(
  overrides?: Partial<CommercialLineAssessmentInput>,
): CommercialLineAssessmentInput {
  return {
    cartLineId: asMobileSalesCartLineId('line-01'),
    productId: PROD_1,
    unitId: UNIT_CASE,
    unitDimension: UnitDimension.Count,
    capacityDimension: 'pallet_positions',
    quantity: asScaledQuantity(2_000n),
    pricingEvidence: makePricingEvidence(),
    schemes: [makeSchemeRef()],
    ...overrides,
  };
}

function makeInput(
  overrides?: Partial<UnifiedCommercialAssessmentInput>,
): UnifiedCommercialAssessmentInput {
  return {
    contractVersion: VAN_COMMERCIAL_INTEGRATION_VERSION,
    assessmentId: asCommercialAssessmentId('uca-01'),
    tenantId: TENANT_A,
    sessionId: SESSION_A,
    interactionId: INTERACTION_ID,
    orderIntentId: INTENT_ID,
    partyId: PARTY_ID,
    customerId: CUSTOMER_ID,
    outletId: OUTLET_ID,
    customerVerificationState: 'verified_p5_ref',
    saleMode: 'credit',
    currency: 'PKR',
    effectiveDateIso: AS_OF_DATE,
    lines: [makeLine()],
    creditRecord: makeCreditRecord(),
    version: 1,
    createsAuthoritativeOrder: false,
    allocatesOrReservesStock: false,
    postsPaymentOrFinancials: false,
    enablesWarehousePosting: false,
    providesConcurrencySafety: false,
    ...overrides,
  };
}

function makeCtx(
  overrides?: Partial<CommercialIntegrationValidationContext>,
): CommercialIntegrationValidationContext {
  return {
    expectedTenantId: TENANT_A,
    expectedSessionId: SESSION_A,
    currentAsOfUtc: AS_OF_UTC,
    currentAsOfDateIso: AS_OF_DATE,
    maxPricingAgeMinutes: 60,
    maxSchemeAgeMinutes: 60,
    maxCreditAgeMinutes: 60,
    hasP6AuthorityContext: true,
    allowSimulationPricing: false,
    allowSimulationCredit: true,
    allowDiscountOverrideWithApproval: false,
    ratifiedStackingPolicy: false,
    knownProductIds: new Set([PROD_1, PROD_2]),
    knownUnitIds: new Set([UNIT_CASE]),
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// 1. Governance Constants & Valid Unified Assessment
// ---------------------------------------------------------------------------

test('governance non-claims hold and valid unified assessment returns READY_FOR_P6_REVALIDATION without authorizing anything', () => {
  assert.equal(VAN_COMMERCIAL_INTEGRATION_VERSION, 'p9.10.v1');
  assert.equal(VAN_COMMERCIAL_PRESERVED_DELIVERY_LOCK_SUB_TIER, '5.75');
  assert.equal(VAN_COMMERCIAL_PRESERVED_DELIVERY_LOCK_SUB_TIER, DELIVERY_LOCK_SUB_TIER);
  assert.equal(VAN_COMMERCIAL_PROPOSED_LOCK_SUB_TIER, '5.85');
  assert.equal(VAN_COMMERCIAL_INTEGRATION_NON_CLAIMS.calculatesAuthoritativePrices, false);
  assert.equal(VAN_COMMERCIAL_INTEGRATION_NON_CLAIMS.decidesSchemeEligibility, false);
  assert.equal(VAN_COMMERCIAL_INTEGRATION_NON_CLAIMS.authorizesDiscountOverride, false);
  assert.equal(VAN_COMMERCIAL_INTEGRATION_NON_CLAIMS.approvesCredit, false);
  assert.equal(VAN_COMMERCIAL_INTEGRATION_NON_CLAIMS.overridesBlockedCustomer, false);
  assert.equal(VAN_COMMERCIAL_INTEGRATION_NON_CLAIMS.ownsKhataOrReceivableLedger, false);
  assert.equal(VAN_COMMERCIAL_INTEGRATION_NON_CLAIMS.createsAuthoritativeOrder, false);
  assert.equal(VAN_COMMERCIAL_INTEGRATION_NON_CLAIMS.allocatesOrReservesStock, false);
  assert.equal(VAN_COMMERCIAL_INTEGRATION_NON_CLAIMS.postsPaymentOrFinancials, false);
  assert.equal(VAN_COMMERCIAL_INTEGRATION_NON_CLAIMS.enablesWarehousePosting, false);

  const input = deepFreeze(makeInput());
  const ctx = deepFreeze(makeCtx());
  const r1 = evaluateUnifiedCommercialAssessment(input, ctx);
  const r2 = evaluateUnifiedCommercialAssessment(input, ctx);
  assert.deepEqual(r1, r2);
  assert.equal(r1.status, 'READY_FOR_P6_REVALIDATION');
  assert.equal(r1.isReadyForP6Revalidation, true);
  assert.equal(r1.pricingStatus, 'ok');
  assert.equal(r1.schemeStatus, 'ok');
  assert.equal(r1.creditStatus, 'ok');
  assert.equal(r1.customerStatus, 'ok');
  assert.equal(r1.isApprovedOrder, false);
  assert.equal(r1.authorizesPricing, false);
  assert.equal(r1.authorizesDiscount, false);
  assert.equal(r1.authorizesCredit, false);
  assert.equal(r1.postsTransaction, false);
  assert.equal(r1.allocatesStock, false);
  assert.equal(r1.postsFinancials, false);
  assert.equal(r1.warehousePostingEnabled, false);
});

// ---------------------------------------------------------------------------
// 2. Pricing Evidence, Precision, Expiry & Staleness
// ---------------------------------------------------------------------------

test('pricing rejects missing, expired, stale, float-precision, unratified, and mismatched evidence', () => {
  const ctx = makeCtx();

  const missingPrice = evaluateUnifiedCommercialAssessment(
    makeInput({ lines: [makeLine({ pricingEvidence: null })] }),
    ctx,
  );
  assert.equal(missingPrice.status, 'INCOMPLETE');
  assert.equal(missingPrice.pricingStatus, 'incomplete');
  assert.ok(missingPrice.blockingIssues.some((f) => f.code === VanCommercialIntegrationErrorCode.MissingPricingEvidence));

  const expiredPrice = evaluateUnifiedCommercialAssessment(
    makeInput({
      lines: [makeLine({ pricingEvidence: makePricingEvidence({ validUntilUtc: '2026-12-28T08:59:00Z' }) })],
    }),
    ctx,
  );
  assert.ok(expiredPrice.blockingIssues.some((f) => f.code === VanCommercialIntegrationErrorCode.ExpiredQuotation));

  const stalePrice = evaluateUnifiedCommercialAssessment(
    makeInput({
      lines: [makeLine({ pricingEvidence: makePricingEvidence({ capturedAtUtc: '2026-12-28T07:00:00Z' }) })],
    }),
    ctx,
  );
  assert.ok(stalePrice.blockingIssues.some((f) => f.code === VanCommercialIntegrationErrorCode.StaleQuotation));

  const floatMoney = evaluateUnifiedCommercialAssessment(
    makeInput({
      lines: [
        makeLine({
          pricingEvidence: makePricingEvidence({
            quotedUnitPricePaisa: 125.5 as unknown as PricingEvidenceRecord['quotedUnitPricePaisa'],
          }),
        }),
      ],
    }),
    ctx,
  );
  assert.ok(floatMoney.blockingIssues.some((f) => f.code === VanCommercialIntegrationErrorCode.InvalidMonetaryPrecision));

  const unratifiedPrice = evaluateUnifiedCommercialAssessment(
    makeInput({
      lines: [makeLine({ pricingEvidence: makePricingEvidence({ isPolicyRatified: false }) })],
    }),
    ctx,
  );
  assert.ok(unratifiedPrice.blockingIssues.some((f) => f.code === VanCommercialIntegrationErrorCode.PricingMismatch));

  const qtyMismatch = evaluateUnifiedCommercialAssessment(
    makeInput({
      lines: [
        makeLine({
          pricingEvidence: makePricingEvidence({
            requestRef: {
              ...makePricingEvidence().requestRef,
              quantity: asScaledQuantity(5_000n),
            },
          }),
        }),
      ],
    }),
    ctx,
  );
  assert.ok(qtyMismatch.blockingIssues.some((f) => f.code === VanCommercialIntegrationErrorCode.PricingMismatch));

  const badProduct = evaluateUnifiedCommercialAssessment(
    makeInput({ lines: [makeLine({ productId: asProductId('prod-unknown') })] }),
    ctx,
  );
  assert.ok(badProduct.blockingIssues.some((f) => f.code === VanCommercialIntegrationErrorCode.InvalidProduct));
});

// ---------------------------------------------------------------------------
// 3. Scheme Conflicts, Stacking Policy & Discount Overrides
// ---------------------------------------------------------------------------

test('schemes block conflicts, superseded refs, unverified stacking, and unauthorized discount overrides', () => {
  const ctx = makeCtx();

  const conflicting = evaluateUnifiedCommercialAssessment(
    makeInput({ lines: [makeLine({ schemes: [makeSchemeRef({ outcome: 'conflicting' })] })] }),
    ctx,
  );
  assert.equal(conflicting.schemeStatus, 'blocked');
  assert.ok(conflicting.blockingIssues.some((f) => f.code === VanCommercialIntegrationErrorCode.SchemeConflict));

  const superseded = evaluateUnifiedCommercialAssessment(
    makeInput({ lines: [makeLine({ schemes: [makeSchemeRef({ outcome: 'superseded' })] })] }),
    ctx,
  );
  assert.ok(superseded.blockingIssues.some((f) => f.code === VanCommercialIntegrationErrorCode.SchemeSuperseded));

  const unverifiedStack = evaluateUnifiedCommercialAssessment(
    makeInput({
      lines: [
        makeLine({
          schemes: [
            makeSchemeRef({ schemeEligibilityId: asSchemeEligibilityEvidenceId('selig-01'), exclusivityGroupKey: 'g1' }),
            makeSchemeRef({ schemeEligibilityId: asSchemeEligibilityEvidenceId('selig-02'), exclusivityGroupKey: 'g2' }),
          ],
        }),
      ],
    }),
    ctx,
  );
  assert.ok(unverifiedStack.blockingIssues.some((f) => f.code === VanCommercialIntegrationErrorCode.UnverifiedSchemeStacking));

  const dupExclGroup = evaluateUnifiedCommercialAssessment(
    makeInput({
      lines: [
        makeLine({
          schemes: [
            makeSchemeRef({ schemeEligibilityId: asSchemeEligibilityEvidenceId('selig-01'), exclusivityGroupKey: 'same' }),
            makeSchemeRef({ schemeEligibilityId: asSchemeEligibilityEvidenceId('selig-02'), exclusivityGroupKey: 'same' }),
          ],
        }),
      ],
    }),
    makeCtx({ ratifiedStackingPolicy: true }),
  );
  assert.ok(dupExclGroup.blockingIssues.some((f) => f.code === VanCommercialIntegrationErrorCode.SchemeConflict));

  const badOverride = evaluateUnifiedCommercialAssessment(
    makeInput({
      lines: [
        makeLine({
          schemes: [
            makeSchemeRef({
              overrideRequested: true,
              overrideApprovalRefId: asSalesApprovalRefId('appr-01'),
              overrideApprovedByActorId: asActorId('mgr-01'),
            }),
          ],
        }),
      ],
    }),
    ctx,
  );
  assert.ok(badOverride.blockingIssues.some((f) => f.code === VanCommercialIntegrationErrorCode.UnauthorizedDiscountOverride));
});

// ---------------------------------------------------------------------------
// 4. Credit, Exposure & Blocked Customer Handling
// ---------------------------------------------------------------------------

test('credit blocks missing, stale, expired, blocked-customer, Khata-duplication, and missing P6 authority context', () => {
  const ctx = makeCtx();

  const missingCredit = evaluateUnifiedCommercialAssessment(
    makeInput({ creditRecord: null }),
    ctx,
  );
  assert.equal(missingCredit.status, 'INCOMPLETE');
  assert.equal(missingCredit.creditStatus, 'incomplete');
  assert.ok(missingCredit.blockingIssues.some((f) => f.code === VanCommercialIntegrationErrorCode.MissingCreditAssessment));

  const staleCredit = evaluateUnifiedCommercialAssessment(
    makeInput({ creditRecord: makeCreditRecord({ capturedAtUtc: '2026-12-28T07:00:00Z' }) }),
    ctx,
  );
  assert.ok(staleCredit.blockingIssues.some((f) => f.code === VanCommercialIntegrationErrorCode.StaleCreditAssessment));

  const expiredCredit = evaluateUnifiedCommercialAssessment(
    makeInput({ creditRecord: makeCreditRecord({ validUntilUtc: '2026-12-28T08:55:00Z' }) }),
    ctx,
  );
  assert.ok(expiredCredit.blockingIssues.some((f) => f.code === VanCommercialIntegrationErrorCode.ExpiredCreditAssessment));

  const blockedCust = evaluateUnifiedCommercialAssessment(
    makeInput({ creditRecord: makeCreditRecord({ restrictionStatus: 'blocked' }) }),
    ctx,
  );
  assert.equal(blockedCust.customerStatus, 'blocked');
  assert.ok(blockedCust.blockingIssues.some((f) => f.code === VanCommercialIntegrationErrorCode.CustomerBlocked));

  const forgedKhata = evaluateUnifiedCommercialAssessment(
    makeInput({
      creditRecord: makeCreditRecord({
        authorizesCredit: true as unknown as false,
        overridesBlockedCustomer: true as unknown as false,
        isDuplicateKhataLedger: true as unknown as false,
      }),
    }),
    ctx,
  );
  assert.ok(forgedKhata.blockingIssues.some((f) => f.code === VanCommercialIntegrationErrorCode.CommercialAuthorityForbidden));
  assert.ok(forgedKhata.blockingIssues.some((f) => f.code === VanCommercialIntegrationErrorCode.FinancialPostingForbidden));

  const noP6Ctx = evaluateUnifiedCommercialAssessment(
    makeInput(),
    makeCtx({ hasP6AuthorityContext: false }),
  );
  assert.ok(noP6Ctx.blockingIssues.some((f) => f.code === VanCommercialIntegrationErrorCode.MissingAuthorityContext));
});

// ---------------------------------------------------------------------------
// 5. Cross-Tenant, Cross-Session Reuse, Authority Unavailable, Replay & Hostile Inputs
// ---------------------------------------------------------------------------

test('blocks cross-tenant, cross-session evidence reuse, authority unavailable, replay conflict, hostile bypass keys, and posting flags', () => {
  const ctx = makeCtx();

  const crossTenant = evaluateUnifiedCommercialAssessment(
    makeInput({ tenantId: TENANT_B }),
    ctx,
  );
  assert.ok(crossTenant.blockingIssues.some((f) => f.code === VanCommercialIntegrationErrorCode.CrossTenantReference));

  const crossSession = evaluateUnifiedCommercialAssessment(
    makeInput(),
    makeCtx({ priorEvidenceBindings: new Map([['psnap-01', SESSION_B]]) }),
  );
  assert.ok(crossSession.blockingIssues.some((f) => f.code === VanCommercialIntegrationErrorCode.CrossSessionEvidenceReuse));

  const authUnavail = evaluateUnifiedCommercialAssessment(
    makeInput({
      lines: [makeLine({ pricingEvidence: makePricingEvidence({ availabilityState: 'unavailable' }) })],
    }),
    ctx,
  );
  assert.equal(authUnavail.status, 'AUTHORITY_UNAVAILABLE');
  assert.equal(authUnavail.pricingStatus, 'authority_unavailable');

  assert.equal(
    assertCommercialAuthorityAvailable('p6CreditAuthority', makeCtx({ authorities: { p6CreditAuthority: 'unavailable' } })).ok,
    false,
  );

  const prior = {
    tenantId: TENANT_A,
    operationId: asCommercialIntegrationOpId('op-c-01'),
    idempotencyKey: 'idem-c-01',
    requestDigestSha256: SHA_A,
  };
  assert.equal(evaluateCommercialIntegrationIdempotency(prior, [prior]).kind, 'replay_match');
  const conflict = evaluateCommercialIntegrationIdempotency(
    { ...prior, requestDigestSha256: SHA_B },
    [prior],
  );
  assert.equal(conflict.kind, 'conflict');

  for (const bypassKey of [
    'approveCredit',
    'overrideBlockedCustomer',
    'overrideDiscount',
    'calculatePrice',
    'createOrder',
    'postKhata',
    'postPayment',
    'allocateStock',
    'enableWarehousePosting',
  ]) {
    const evil = { ...makeInput(), [bypassKey]: true };
    const res = evaluateUnifiedCommercialAssessment(evil, ctx);
    assert.equal(res.status, 'BLOCKED');
    assert.equal(res.isApprovedOrder, false);
    assert.equal(res.authorizesCredit, false);
    assert.equal(res.postsTransaction, false);
    assert.equal(res.allocatesStock, false);
    assert.equal(res.postsFinancials, false);
    assert.equal(res.warehousePostingEnabled, false);
    assert.ok(res.blockingIssues.some((f) => f.code === VanCommercialIntegrationErrorCode.ClientAuthClaimForbidden));
  }

  const protoPayload = JSON.parse('{"__proto__":{"polluted":true}}') as unknown;
  assert.equal(evaluateUnifiedCommercialAssessment(protoPayload, ctx).status, 'BLOCKED');

  const forgedPosting = evaluateUnifiedCommercialAssessment(
    makeInput({
      createsAuthoritativeOrder: true as unknown as false,
      allocatesOrReservesStock: true as unknown as false,
      postsPaymentOrFinancials: true as unknown as false,
      enablesWarehousePosting: true as unknown as false,
    }),
    ctx,
  );
  assert.equal(forgedPosting.status, 'BLOCKED');
  assert.ok(forgedPosting.blockingIssues.some((f) => f.code === VanCommercialIntegrationErrorCode.OrderAuthorityForbidden));
  assert.ok(forgedPosting.blockingIssues.some((f) => f.code === VanCommercialIntegrationErrorCode.StockAuthorityForbidden));
  assert.ok(forgedPosting.blockingIssues.some((f) => f.code === VanCommercialIntegrationErrorCode.FinancialPostingForbidden));
});

// ---------------------------------------------------------------------------
// 6. Static Purity & Barrel Isolation
// ---------------------------------------------------------------------------

function stripComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
}

test('P9.10 modules remain pure and are NOT re-exported from src/shared/index.ts', () => {
  const forbidden = [
    /\bDate\.now\b/,
    /\bnew\s+Date\b/,
    /\bMath\.random\b/,
    /\bcrypto\.randomUUID\b/,
    /\bprocess\.env\b/,
    /\bfetch\s*\(/,
    /\bfs\./,
    /\b(globalThis\.)?window\s*(\.[A-Za-z_]|\[)/,
    /\b(globalThis\.)?document\s*(\.[A-Za-z_]|\[)/,
  ];
  for (const rel of [
    'src/shared/vanCommercialIntegrationContracts.ts',
    'src/shared/vanCommercialIntegrationValidators.ts',
  ]) {
    const raw = fs.readFileSync(path.resolve(rel), 'utf8');
    const code = stripComments(raw);
    for (const pat of forbidden) {
      assert.equal(pat.test(code), false, `Forbidden pattern ${pat} found in ${rel}`);
    }
  }
  const barrel = fs.readFileSync(path.resolve('src/shared/index.ts'), 'utf8');
  assert.equal(barrel.includes('vanCommercialIntegration'), false);
});
