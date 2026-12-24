/**
 * DISTROVA — P4.6 Adversarial Test Suite
 * Pure Purchase Order Contracts, Immutable Revisions, Approval Governance
 * & Non-Persistent Commitment-Intent Boundary (`p4.6.v1`).
 *
 * NOTE: Pure, deterministic, in-memory contract tests ONLY.
 * Does NOT prove durable immutability, database uniqueness, concurrent
 * approval safety, live authorization enforcement, or production readiness.
 */

import assert from 'node:assert/strict';
import test from 'node:test';

import { asProductId, type CategoryId, type SupplierId } from '../src/shared/catalogue.ts';
import { asUnitId, UnitDimension } from '../src/shared/catalogueTaxonomy.ts';
import { AiAuthorityLevel } from '../src/shared/constants.ts';
import { CostEvidenceAvailabilityState, type NeutralExactDecimalRate } from '../src/shared/costEvidenceContracts.ts';
import { paisaFromInteger } from '../src/shared/money.ts';
import {
  ApprovalLifecycleStatus,
  PROCUREMENT_PERMISSIONS,
  PurchaseOrderLifecycleStatus,
  RequisitionLifecycleStatus,
  asApprovalId,
  asPurchaseOrderId,
  asPurchaseOrderLineId,
  asPurchaseOrderRevisionId,
  asRequisitionId,
  asSupplierOfferId,
  type ApprovalEvidenceRecord,
  type CommercialTermsEvidence,
  type PurchaseOrderLine,
  type PurchaseOrderRecord,
  type PurchaseOrderRevisionRecord,
  type PurchaseRequisitionRecord,
  type RequisitionLineId,
} from '../src/shared/procurementContracts.ts';
import { asPlanningRecommendationId } from '../src/shared/purchasePlanningContracts.ts';
import {
  PO_INHERITED_OWNER_DECISIONS,
  PURCHASE_ORDER_CONTRACT_VERSION,
  PURCHASE_ORDER_GOVERNANCE_NON_CLAIMS,
  PurchaseOrderGovernanceErrorCode,
  asDelegationRefId,
  type ApprovalDelegationEvidence,
  type ApprovalGovernancePolicyInput,
  type PurchaseOrderDeliveryWindow,
  type PurchaseOrderProposalRecord,
  type PurchaseOrderRevisionProposalRecord,
  type StageApprovalEvidenceRecord,
} from '../src/shared/purchaseOrderContracts.ts';
import {
  comparePurchaseOrderRevisions,
  evaluatePurchaseOrderApprovalGovernance,
  evaluatePurchaseOrderCommitmentIntent,
  serializePurchaseOrderDeterministically,
  validateNoDuplicatePurchaseOrders,
  validatePurchaseOrderOfferAndCommercialIntegrity,
  validatePurchaseOrderProposalIntegrity,
  validatePurchaseOrderRequisitionConsistency,
  validatePurchaseOrderRevisionChain,
  validatePurchaseOrderTransition,
} from '../src/shared/purchaseOrderValidators.ts';
import { asScaledQuantity } from '../src/shared/quantity.ts';
import {
  ActorKind,
  type AuthPrincipal,
  type TenantContext,
} from '../src/shared/security.ts';
import type { WarehouseAccessGrant } from '../src/shared/securityTenantIsolationContracts.ts';
import {
  SupplierOfferLifecycleStatus,
  asPriceListId,
  asPriceListRevisionId,
  type SupplierCommercialOfferRecord,
} from '../src/shared/supplierCommercialOfferContracts.ts';
import {
  SupplierClassification,
  SupplierLifecycleStatus,
  SupplierVerificationStatus,
  type SuppliedEvidenceProvenance,
  type SupplierProcurementProfileRecord,
} from '../src/shared/supplierIdentityContracts.ts';
import { asWarehouseId } from '../src/shared/warehouse.ts';

const TENANT_A = 'tenant-alpha-01';
const TENANT_B = 'tenant-bravo-99';
const WH_A1 = asWarehouseId('WH-A1');
const WH_A2 = asWarehouseId('WH-A2');
const PROD_1 = asProductId('prod-001');
const PROD_2 = asProductId('prod-002');
const SUP_1 = 'sup-001' as SupplierId;
const SUP_2 = 'sup-002' as SupplierId;
const UNIT_EA = asUnitId('unit-ea');
const UNIT_CTN = asUnitId('unit-ctn');
const BIZ_DATE = '2026-12-24';
const AS_OF_TS = '2026-12-24T10:00:00Z';

function makeProv(): SuppliedEvidenceProvenance {
  return Object.freeze({
    sourceSystem: 'caller_snapshot',
    sourceRefId: 'snap-po-001',
    suppliedAt: '2026-12-24T08:00:00Z',
    suppliedBy: 'actor-buyer-1',
    isSupplierSuppliedUntrusted: true,
    isPersistedAuditRecord: false,
  });
}

function makeCtx(tenantId = TENANT_A, source: TenantContext['source'] = 'auth_token'): TenantContext {
  return Object.freeze({
    tenantId,
    isolationMode: 'strict_row_scoped',
    source,
  });
}

function makeGrant(tenantId = TENANT_A, whIds = [WH_A1]): WarehouseAccessGrant {
  return Object.freeze({
    status: 'verified' as const,
    tenantId,
    principalId: 'actor-approver-1',
    allowedWarehouseIds: Object.freeze(whIds),
    source: 'auth_token_claim',
  }) as unknown as WarehouseAccessGrant;
}

function makePrincipal(overrides: Partial<AuthPrincipal> = {}): AuthPrincipal {
  return Object.freeze({
    actorId: 'actor-approver-1',
    actorKind: ActorKind.HumanUser,
    tenantId: TENANT_A,
    roleIds: Object.freeze(['manager']),
    permissions: Object.freeze([
      PROCUREMENT_PERMISSIONS.PO_WRITE,
      PROCUREMENT_PERMISSIONS.PO_APPROVE,
      PROCUREMENT_PERMISSIONS.PO_ISSUE,
      PROCUREMENT_PERMISSIONS.PO_CANCEL,
    ]),
    ...overrides,
  });
}

function makeSupplier(supplierId = SUP_1): SupplierProcurementProfileRecord {
  return Object.freeze({
    identity: Object.freeze({
      tenantId: TENANT_A,
      supplierId,
      identitySource: 'canonical_catalogue_ref' as const,
      isSupplierMasterPersisted: false as const,
    }),
    legalName: 'Indus Supplier',
    displayName: 'Indus Supplier',
    permittedAliases: Object.freeze([]),
    classification: SupplierClassification.AuthorizedDistributor,
    coveredCategoryIds: Object.freeze(['cat-1' as CategoryId]),
    coveredPrincipalIds: Object.freeze([]),
    coveredBrandIds: Object.freeze([]),
    contactRefs: Object.freeze([]),
    addressRefs: Object.freeze([]),
    taxRegistrations: Object.freeze([]),
    externalReferences: Object.freeze([]),
    lifecycleStatus: SupplierLifecycleStatus.Active,
    verificationStatus: SupplierVerificationStatus.EvidenceSubmitted,
    statusReason: null,
    effectiveWindow: Object.freeze({ validFrom: '2026-01-01', validUntil: '2027-12-31' }),
    provenance: makeProv(),
    isAuthoritativeSupplierMaster: false as const,
  });
}

function makeOffer(overrides: Partial<SupplierCommercialOfferRecord> = {}): SupplierCommercialOfferRecord {
  return Object.freeze({
    offerId: asSupplierOfferId('off-1'),
    tenantId: TENANT_A,
    supplierId: SUP_1,
    productId: PROD_1,
    warehouseId: WH_A1,
    baseUnitId: UNIT_EA,
    productMappingRef: null,
    priceListId: asPriceListId('pl-1'),
    priceListRevisionId: asPriceListRevisionId('plr-1'),
    currency: 'PKR',
    levelPrices: Object.freeze([
      Object.freeze({
        level: 'unit' as const,
        unitId: UNIT_CTN,
        packagingId: null,
        unitDimension: UnitDimension.Count,
        baseQtyPerLevel: { numerator: '1', denominator: '1' },
        exactProductRequired: true,
        roundingMode: null,
        pricePaisa: paisaFromInteger(10_000n),
        exactUnitRate: null,
        currency: 'PKR',
      }),
    ]),
    moqConstraint: Object.freeze({
      productId: PROD_1,
      baseUnitId: UNIT_EA,
      minimumOrderQty: asScaledQuantity(12_000n),
      packMultipleQty: asScaledQuantity(6_000n),
      allowBelowMoqOverrideRef: null,
    }),
    tierPricing: Object.freeze([]),
    effectiveWindow: Object.freeze({ validFrom: '2026-01-01', validUntil: '2027-12-31' }),
    status: SupplierOfferLifecycleStatus.Active,
    provenance: makeProv(),
    fxPolicyRef: null,
    unitCostPrecisionPolicyRef: Object.freeze({
      decisionId: 'OD-03' as const,
      resolutionState: 'EXPLICIT_CALLER_SUPPLIED' as const,
      value: 'FIXED_SCALE_2',
      signOffEvidenceRef: 'owner-001',
    }),
    isOfferExecutionAuthority: false as const,
    ...overrides,
  });
}

function makeTerms(overrides: Partial<CommercialTermsEvidence> = {}): CommercialTermsEvidence {
  return Object.freeze({
    currency: 'PKR',
    discountRate: null,
    discountAmountPaisa: null,
    freightCharges: Object.freeze([]),
    taxLines: Object.freeze([]),
    creditTerms: null,
    freeGoodsSchemes: Object.freeze([]),
    availabilityState: CostEvidenceAvailabilityState.Present,
    ...overrides,
  });
}

function makeRate(canonicalDecimal: string): NeutralExactDecimalRate {
  const [integerDigits, fractionalDigits = ''] = canonicalDecimal.split('.');
  return Object.freeze({
    raw: canonicalDecimal,
    canonicalDecimal,
    integerDigits,
    fractionalDigits,
    fractionalDigitCount: fractionalDigits.length,
    isNegative: false,
    isExplicitZero: /^0+(\.0+)?$/.test(canonicalDecimal),
    precisionStatus: 'EXACT_RAW_UNROUNDED_SCALE_UNRESOLVED' as const,
  });
}

function makeLine(overrides: Partial<PurchaseOrderLine> = {}): PurchaseOrderLine {
  return Object.freeze({
    lineId: asPurchaseOrderLineId('pol-1'),
    productId: PROD_1,
    baseUnitId: UNIT_EA,
    packagingSnapshot: null,
    orderedQty: asScaledQuantity(24_000n),
    approvedQty: asScaledQuantity(24_000n),
    freeGoodsQty: asScaledQuantity(0n),
    cancelledQty: asScaledQuantity(0n),
    shortClosedQty: asScaledQuantity(0n),
    currency: 'PKR',
    unitRate: makeRate('100.00'),
    lineTotalPaisa: paisaFromInteger(240_000n),
    moqConstraint: null,
    offerRef: asSupplierOfferId('off-1'),
    taxLines: Object.freeze([]),
    ...overrides,
  });
}

function makeRevision(overrides: Partial<PurchaseOrderRevisionRecord> = {}): PurchaseOrderRevisionRecord {
  return Object.freeze({
    revisionId: asPurchaseOrderRevisionId('rev-1'),
    purchaseOrderId: asPurchaseOrderId('po-1'),
    revisionNumber: 1,
    tenantId: TENANT_A,
    warehouseId: WH_A1,
    supplierId: SUP_1,
    supersededRevisionId: null,
    changeReason: 'Initial PO proposal',
    payloadHash: 'sha256:rev1-hash',
    createdBy: 'actor-buyer-1',
    createdAt: '2026-12-24T08:00:00Z',
    lines: Object.freeze([makeLine()]),
    commercialTerms: makeTerms(),
    isImmutableSnapshot: true as const,
    ...overrides,
  });
}

function makePo(overrides: Partial<PurchaseOrderRecord> = {}): PurchaseOrderRecord {
  const rev = overrides.currentRevision ?? makeRevision();
  return Object.freeze({
    purchaseOrderId: asPurchaseOrderId('po-1'),
    poNumber: 'PO-2026-0001',
    tenantId: TENANT_A,
    warehouseId: WH_A1,
    supplierId: SUP_1,
    requisitionId: asRequisitionId('req-1'),
    status: PurchaseOrderLifecycleStatus.PendingApproval,
    currentRevisionNumber: rev.revisionNumber,
    currentRevision: rev,
    leadTimeCommitment: null,
    createdBy: 'actor-buyer-1',
    createdAt: '2026-12-24T08:00:00Z',
    approvalEvidence: Object.freeze([]),
    ...overrides,
  });
}

function makeDeliveryWindow(warehouseId = WH_A1): PurchaseOrderDeliveryWindow {
  return Object.freeze({
    destinationWarehouseId: warehouseId,
    deliveryAddressRef: 'dock-north-1',
    expectedDispatchWindow: Object.freeze({ validFrom: '2026-12-25', validUntil: '2026-12-26' }),
    expectedDeliveryWindow: Object.freeze({ validFrom: '2026-12-27', validUntil: '2026-12-29' }),
    leadTimeRef: null,
  });
}

function makeProposal(overrides: Partial<PurchaseOrderProposalRecord> = {}): PurchaseOrderProposalRecord {
  const po = overrides.po ?? makePo();
  const line = po.currentRevision.lines[0];
  return Object.freeze({
    po,
    linkedRequisitionIds: Object.freeze([asRequisitionId('req-1')]),
    linkedRecommendationIds: Object.freeze([asPlanningRecommendationId('rec-1')]),
    supplierProfileRef: makeSupplier(),
    deliveryWindow: makeDeliveryWindow(),
    destinationRef: 'dock-north-1',
    commercialTerms: makeTerms(),
    candidateOffersByLineId: Object.freeze({ [line.lineId]: makeOffer() }),
    lineProposals: Object.freeze([
      Object.freeze({
        line,
        productId: PROD_1,
        baseUnitId: UNIT_EA,
        requisitionId: asRequisitionId('req-1'),
        requisitionLineId: 'rl-1' as RequisitionLineId,
        planningRecommendationId: asPlanningRecommendationId('rec-1'),
        requestedFromRequisitionQty: asScaledQuantity(24_000n),
        excessOverRequisitionOverrideRef: null,
        priceListId: asPriceListId('pl-1'),
        priceListRevisionId: asPriceListRevisionId('plr-1'),
        exactOfferRate: makeRate('100.00'),
        offerUnitPricePaisa: paisaFromInteger(10_000n),
        schemeRuleRefs: Object.freeze([]),
        deliveryWindow: makeDeliveryWindow(),
        moqOverrideApprovalRef: null,
      }),
    ]),
    provenance: makeProv(),
    actorContext: Object.freeze({
      principal: makePrincipal(),
      tenantContext: makeCtx(),
      warehouseAccessGrant: makeGrant(),
    }),
    isSupplierMasterAuthority: false as const,
    isPersisted: false as const,
    ...overrides,
  });
}

function makeRequisition(
  status: RequisitionLifecycleStatus = RequisitionLifecycleStatus.Approved,
  requestedQty = asScaledQuantity(24_000n),
): PurchaseRequisitionRecord {
  return Object.freeze({
    requisitionId: asRequisitionId('req-1'),
    tenantId: TENANT_A,
    warehouseId: WH_A1,
    status,
    revision: 1,
    createdBy: 'actor-buyer-1',
    createdAt: '2026-12-23T08:00:00Z',
    lines: Object.freeze([
      Object.freeze({
        lineId: 'rl-1' as RequisitionLineId,
        productId: PROD_1,
        baseUnitId: UNIT_EA,
        requestedQty,
        freeGoodsRequestedQty: asScaledQuantity(0n),
        preferredSupplierId: SUP_1,
        sourceAdvisoryRef: 'rec-1',
      }),
    ]),
    approvalEvidence: Object.freeze([]),
  });
}

function makeApproval(overrides: Partial<ApprovalEvidenceRecord> = {}): ApprovalEvidenceRecord {
  return Object.freeze({
    approvalId: asApprovalId('app-1'),
    tenantId: TENANT_A,
    warehouseId: WH_A1,
    subjectType: 'purchase_order_revision' as const,
    subjectId: 'rev-1',
    subjectRevision: 1,
    status: ApprovalLifecycleStatus.Approved,
    approverActorId: 'actor-approver-1',
    creatorActorId: 'actor-buyer-1',
    approverActorKind: 'human_user' as const,
    approverPermissionGranted: true,
    decisionReason: 'Verified pricing and quantities.',
    decidedAt: '2026-12-24T09:00:00Z',
    expiresAt: '2026-12-31T23:59:59Z',
    payloadHash: 'sha256:rev1-hash',
    ...overrides,
  });
}

function makePolicy(overrides: Partial<ApprovalGovernancePolicyInput> = {}): ApprovalGovernancePolicyInput {
  return Object.freeze({
    resolutionState: 'EXPLICIT_CALLER_SUPPLIED' as const,
    policyId: 'ap-pol-001',
    signOffEvidenceRef: 'owner-signoff-01',
    currency: 'PKR',
    stages: Object.freeze([
      Object.freeze({
        stageId: 'stage-mgr',
        stageOrder: 1,
        requiredPermission: PROCUREMENT_PERMISSIONS.PO_APPROVE,
        requiresSegregationOfDuties: true,
        minAmountPaisa: paisaFromInteger(0n),
        maxAmountPaisa: null,
        currency: 'PKR',
        allowDelegation: true,
        requiredOnMaterialRevision: true,
      }),
    ]),
    requireFullReapprovalOnMaterialChange: true,
    allowSelfApproval: false as const,
    maxRevisionChainLength: 10,
    ...overrides,
  });
}

function makeStageEv(overrides: Partial<StageApprovalEvidenceRecord> = {}): StageApprovalEvidenceRecord {
  return Object.freeze({
    stageId: 'stage-mgr',
    approval: makeApproval(),
    decisionKind: 'approve' as const,
    delegationRef: null,
    isMaterialReapproval: false,
    claimedRoleLabelOnly: null,
    ...overrides,
  });
}

// ---------------------------------------------------------------------------
// 1. Non-Claims, Proposal Integrity, Requisition & Commercial Consistency
// ---------------------------------------------------------------------------

test('P4.6 enforces non-claims, proposal integrity, requisition consistency, offer/MOQ/pack & OD-01–OD-10 preservation', () => {
  assert.equal(PURCHASE_ORDER_CONTRACT_VERSION, 'p4.6.v1');
  assert.equal(PURCHASE_ORDER_GOVERNANCE_NON_CLAIMS.isPersisted, false);
  assert.equal(PURCHASE_ORDER_GOVERNANCE_NON_CLAIMS.isDatabaseUnique, false);
  assert.equal(PURCHASE_ORDER_GOVERNANCE_NON_CLAIMS.isDurableImmutabilityGuaranteed, false);
  assert.equal(PURCHASE_ORDER_GOVERNANCE_NON_CLAIMS.isConcurrentApprovalSafe, false);
  assert.equal(PURCHASE_ORDER_GOVERNANCE_NON_CLAIMS.isFinancialLedgerOrGl, false);
  assert.equal(PURCHASE_ORDER_GOVERNANCE_NON_CLAIMS.isPersistedCommitment, false);
  assert.equal(PURCHASE_ORDER_GOVERNANCE_NON_CLAIMS.rolePermissionMatrixVerified, false);
  assert.equal(PURCHASE_ORDER_GOVERNANCE_NON_CLAIMS.aiAuthorityLevel, AiAuthorityLevel.AdvisoryOnly);
  assert.equal(PO_INHERITED_OWNER_DECISIONS.length, 10);

  const proposal = makeProposal();
  assert.equal(validatePurchaseOrderProposalIntegrity(proposal, TENANT_A, BIZ_DATE).valid, true);
  assert.equal(validatePurchaseOrderRequisitionConsistency(proposal, [makeRequisition()]).valid, true);
  assert.equal(validatePurchaseOrderOfferAndCommercialIntegrity(proposal, BIZ_DATE).valid, true);

  // Unapproved requisition & over-order without override rejected
  const unapprovedReq = validatePurchaseOrderRequisitionConsistency(proposal, [
    makeRequisition(RequisitionLifecycleStatus.Draft, asScaledQuantity(10_000n)),
  ]);
  assert.equal(unapprovedReq.valid, false);
  assert.ok(unapprovedReq.findings.some((f) => f.code === PurchaseOrderGovernanceErrorCode.RequisitionNotApproved));
  assert.ok(unapprovedReq.findings.some((f) => f.code === PurchaseOrderGovernanceErrorCode.OrderedExceedsRequisition));

  // Expired offer, MOQ violation, pack-multiple violation, OD-04 unresolved freight
  const badLine = makeLine({ orderedQty: asScaledQuantity(5_000n), approvedQty: asScaledQuantity(5_000n) });
  const badComm = validatePurchaseOrderOfferAndCommercialIntegrity(
    makeProposal({
      po: makePo({ currentRevision: makeRevision({ lines: [badLine] }) }),
      commercialTerms: makeTerms({
        freightCharges: [
          {
            chargeRef: 'fr-1',
            currency: 'PKR',
            amountPaisa: paisaFromInteger(5_000n),
            allocationPolicyRef: {
              decisionId: 'OD-04',
              resolutionState: 'UNRESOLVED_OWNER_SIGN_OFF_REQUIRED',
              value: null,
              signOffEvidenceRef: null,
            },
          },
        ],
      }),
      candidateOffersByLineId: {
        [badLine.lineId]: makeOffer({
          effectiveWindow: { validFrom: '2025-01-01', validUntil: '2025-12-31' },
          supplierId: SUP_2,
          productId: PROD_2,
          warehouseId: WH_A2,
        }),
      },
      lineProposals: [
        {
          ...makeProposal().lineProposals[0],
          line: badLine,
          priceListId: asPriceListId('pl-other'),
          exactOfferRate: makeRate('99.00'),
        },
      ],
    }),
    BIZ_DATE,
  );
  assert.equal(badComm.valid, false);
  assert.ok(badComm.findings.some((f) => f.code === PurchaseOrderGovernanceErrorCode.OfferInvalidOrExpired));
  assert.ok(badComm.findings.some((f) => f.code === PurchaseOrderGovernanceErrorCode.SupplierMismatch));
  assert.ok(badComm.findings.some((f) => f.code === PurchaseOrderGovernanceErrorCode.ProductMismatch));
  assert.ok(badComm.findings.some((f) => f.code === PurchaseOrderGovernanceErrorCode.WarehouseMismatch));
  assert.ok(badComm.findings.some((f) => f.code === PurchaseOrderGovernanceErrorCode.OfferPriceListMismatch));
  assert.ok(badComm.findings.some((f) => f.code === PurchaseOrderGovernanceErrorCode.OfferRateMismatch));
  assert.ok(badComm.findings.some((f) => f.code === PurchaseOrderGovernanceErrorCode.MoqNotMet));
  assert.ok(badComm.findings.some((f) => f.code === PurchaseOrderGovernanceErrorCode.PackMultipleViolation));
  assert.ok(badComm.findings.some((f) => f.code === PurchaseOrderGovernanceErrorCode.UnresolvedOwnerDecision));
});

// ---------------------------------------------------------------------------
// 2. Illegal Lifecycle Transitions & AI / SoD / MW-GAP-10 Guards
// ---------------------------------------------------------------------------

test('Rejects illegal PO lifecycle transitions, AI transitions, missing warehouse grant, and SoD bypass', () => {
  // Draft -> Issued skipped edge forbidden
  const skipped = validatePurchaseOrderTransition(
    makeProposal({ po: makePo({ status: PurchaseOrderLifecycleStatus.Draft }) }),
    PurchaseOrderLifecycleStatus.Issued,
    ['approval_evidence', 'issue_timestamp'],
  );
  assert.equal(skipped.valid, false);
  assert.ok(skipped.findings.some((f) => f.code === PurchaseOrderGovernanceErrorCode.IllegalLifecycleTransition));

  // AI actor forbidden
  const aiRes = validatePurchaseOrderTransition(
    makeProposal({
      actorContext: {
        principal: makePrincipal({ actorKind: ActorKind.AiAgent }),
        tenantContext: makeCtx(),
        warehouseAccessGrant: makeGrant(),
      },
    }),
    PurchaseOrderLifecycleStatus.Approved,
    ['po_revision_snapshot', 'approval_evidence'],
  );
  assert.equal(aiRes.valid, false);
  assert.ok(aiRes.findings.some((f) => f.code === PurchaseOrderGovernanceErrorCode.AiApprovalForbidden));

  // Creator self-approval forbidden (SoD)
  const sodRes = validatePurchaseOrderTransition(
    makeProposal({
      actorContext: {
        principal: makePrincipal({ actorId: 'actor-buyer-1' }),
        tenantContext: makeCtx(),
        warehouseAccessGrant: makeGrant(),
      },
    }),
    PurchaseOrderLifecycleStatus.Approved,
    ['po_revision_snapshot', 'approval_evidence'],
  );
  assert.equal(sodRes.valid, false);
  assert.ok(sodRes.findings.some((f) => f.code === PurchaseOrderGovernanceErrorCode.SegregationOfDutiesViolation));

  // Missing warehouse grant fails closed (MW-GAP-10)
  const noGrant = validatePurchaseOrderTransition(
    makeProposal({
      actorContext: {
        principal: makePrincipal(),
        tenantContext: makeCtx(),
        warehouseAccessGrant: null,
      },
    }),
    PurchaseOrderLifecycleStatus.Approved,
    ['po_revision_snapshot', 'approval_evidence'],
  );
  assert.equal(noGrant.valid, false);
  assert.ok(noGrant.findings.some((f) => f.code === PurchaseOrderGovernanceErrorCode.WarehouseAccessUnavailable));
});

// ---------------------------------------------------------------------------
// 3. Immutable Revision Chain, Materiality Diff & Historical Mutation Guards
// ---------------------------------------------------------------------------

test('Validates immutable revision chains, materiality diffs, duplicates, gaps, broken links & mutations', () => {
  const rev1 = makeRevision();
  const rev2 = makeRevision({
    revisionId: asPurchaseOrderRevisionId('rev-2'),
    revisionNumber: 2,
    supersededRevisionId: rev1.revisionId,
    changeReason: 'Corrected delivery contact note',
    payloadHash: 'sha256:rev2-hash',
  });
  const rev3 = makeRevision({
    revisionId: asPurchaseOrderRevisionId('rev-3'),
    revisionNumber: 3,
    supersededRevisionId: rev2.revisionId,
    changeReason: 'Increased ordered quantity',
    payloadHash: 'sha256:rev3-hash',
    lines: [makeLine({ orderedQty: asScaledQuantity(30_000n), approvedQty: asScaledQuantity(30_000n), lineTotalPaisa: paisaFromInteger(300_000n) })],
  });

  // Direct comparison checks
  assert.equal(comparePurchaseOrderRevisions(rev1, rev2).overallMateriality, 'NON_MATERIAL');
  assert.equal(comparePurchaseOrderRevisions(rev2, rev3).overallMateriality, 'MATERIAL');
  assert.equal(comparePurchaseOrderRevisions(rev2, rev3).requiresReapproval, true);

  const makeProp = (
    revision: PurchaseOrderRevisionRecord,
    previousRevisionNumber: number | null,
    revisionStatus: PurchaseOrderRevisionProposalRecord['revisionStatus'],
    supersededBy?: PurchaseOrderRevisionRecord,
  ): PurchaseOrderRevisionProposalRecord => ({
    revision,
    previousRevisionId: revision.supersededRevisionId,
    previousRevisionNumber,
    revisionStatus,
    sourceEvidenceRefs: ['req-1'],
    lineProposals: [],
    supersessionEvidence: supersededBy
      ? {
          supersededByRevisionId: supersededBy.revisionId,
          supersededByRevisionNumber: supersededBy.revisionNumber,
          supersededAt: '2026-12-24T09:00:00Z',
          reason: 'Replaced by newer revision',
          recordedBy: 'actor-buyer-1',
        }
      : null,
    cancellationEvidence: null,
    provenance: makeProv(),
    isDurableImmutabilityGuaranteed: false,
  });

  const validChain = validatePurchaseOrderRevisionChain(
    [makeProp(rev1, null, 'superseded', rev2), makeProp(rev2, 1, 'superseded', rev3), makeProp(rev3, 2, 'active')],
    TENANT_A,
    WH_A1,
  );
  assert.equal(validChain.valid, true);
  assert.equal(validChain.value?.latestChangeMateriality, 'MATERIAL');
  assert.equal(validChain.value?.requiresReapprovalFromLatestChange, true);

  // Adversarial chain: duplicate id/number, skipped rev 4, broken link, mutation flag, missing supersession evidence
  const badChain = validatePurchaseOrderRevisionChain(
    [
      { ...makeProp(rev1, null, 'active'), revision: { ...rev1, isImmutableSnapshot: false as unknown as true } },
      makeProp(rev1, null, 'superseded'),
      {
        ...makeProp({ ...rev3, revisionNumber: 4, supersededRevisionId: asPurchaseOrderRevisionId('rev-missing') }, 2, 'cancelled'),
      },
    ],
    TENANT_A,
    WH_A1,
  );
  assert.equal(badChain.valid, false);
  assert.ok(badChain.findings.some((f) => f.code === PurchaseOrderGovernanceErrorCode.DuplicateRevisionId));
  assert.ok(badChain.findings.some((f) => f.code === PurchaseOrderGovernanceErrorCode.DuplicateRevisionNumber));
  assert.ok(badChain.findings.some((f) => f.code === PurchaseOrderGovernanceErrorCode.InvalidRevisionSequence));
  assert.ok(badChain.findings.some((f) => f.code === PurchaseOrderGovernanceErrorCode.BrokenRevisionChain));
  assert.ok(badChain.findings.some((f) => f.code === PurchaseOrderGovernanceErrorCode.HistoricalRevisionMutation));
  assert.ok(badChain.findings.some((f) => f.code === PurchaseOrderGovernanceErrorCode.InvalidCancellationEvidence));
});

// ---------------------------------------------------------------------------
// 4. Approval Governance: Policy Gate, AI Denial, Spoofing, SoD, Delegation & Reapproval
// ---------------------------------------------------------------------------

test('Evaluates approval governance: unresolved policy, AI denial, spoofing, SoD, delegation, conflicts & material reapproval', () => {
  const po = makePo();

  // Unresolved policy fails closed
  const unresolved = evaluatePurchaseOrderApprovalGovernance({
    po,
    policy: makePolicy({ resolutionState: 'UNRESOLVED_OWNER_SIGN_OFF_REQUIRED', signOffEvidenceRef: null }),
    stageEvidence: [],
    latestChangeMateriality: null,
    asOfTimestamp: AS_OF_TS,
  });
  assert.equal(unresolved.outcome, 'UNRESOLVED_POLICY_REQUIRED');
  assert.equal(unresolved.rolePermissionMatrixVerified, false);

  // Valid approval succeeds
  const ok = evaluatePurchaseOrderApprovalGovernance({
    po,
    policy: makePolicy(),
    stageEvidence: [makeStageEv()],
    latestChangeMateriality: null,
    asOfTimestamp: AS_OF_TS,
  });
  assert.equal(ok.outcome, 'APPROVED_PROPOSAL');
  assert.deepEqual(ok.satisfiedStageIds, ['stage-mgr']);

  // AI approval permanently denied
  const aiApp = evaluatePurchaseOrderApprovalGovernance({
    po,
    policy: makePolicy(),
    stageEvidence: [makeStageEv({ approval: makeApproval({ approverActorKind: 'ai_agent' }) })],
    latestChangeMateriality: null,
    asOfTimestamp: AS_OF_TS,
  });
  assert.equal(aiApp.outcome, 'DENIED_INVALID_EVIDENCE');
  assert.ok(aiApp.findings.some((f) => f.code === PurchaseOrderGovernanceErrorCode.AiApprovalForbidden));

  // Role label spoofing denied
  const spoof = evaluatePurchaseOrderApprovalGovernance({
    po,
    policy: makePolicy(),
    stageEvidence: [makeStageEv({ approval: makeApproval({ approverPermissionGranted: false }), claimedRoleLabelOnly: 'Owner' })],
    latestChangeMateriality: null,
    asOfTimestamp: AS_OF_TS,
  });
  assert.equal(spoof.outcome, 'DENIED_INVALID_EVIDENCE');
  assert.ok(spoof.findings.some((f) => f.code === PurchaseOrderGovernanceErrorCode.ApprovalSpoofingSuspected));

  // SoD violation & payloadHash mismatch denied
  const sod = evaluatePurchaseOrderApprovalGovernance({
    po,
    policy: makePolicy(),
    stageEvidence: [makeStageEv({ approval: makeApproval({ approverActorId: 'actor-buyer-1', payloadHash: 'sha256:tampered' }) })],
    latestChangeMateriality: null,
    asOfTimestamp: AS_OF_TS,
  });
  assert.equal(sod.outcome, 'DENIED_INVALID_EVIDENCE');
  assert.ok(sod.findings.some((f) => f.code === PurchaseOrderGovernanceErrorCode.ApprovalPayloadHashMismatch));

  // Material change on rev 2 with approval for rev 1 -> REAPPROVAL_REQUIRED
  const rev2Po = makePo({ currentRevision: makeRevision({ revisionId: asPurchaseOrderRevisionId('rev-2'), revisionNumber: 2, payloadHash: 'sha256:rev2' }) });
  const reapp = evaluatePurchaseOrderApprovalGovernance({
    po: rev2Po,
    policy: makePolicy(),
    stageEvidence: [makeStageEv()],
    latestChangeMateriality: 'MATERIAL',
    asOfTimestamp: AS_OF_TS,
  });
  assert.equal(reapp.outcome, 'REAPPROVAL_REQUIRED');
  assert.equal(reapp.reapprovalRequired, true);

  // Conflicting approve + reject on same stage
  const conflict = evaluatePurchaseOrderApprovalGovernance({
    po,
    policy: makePolicy(),
    stageEvidence: [
      makeStageEv(),
      makeStageEv({ approval: makeApproval({ approvalId: asApprovalId('app-2'), status: ApprovalLifecycleStatus.Rejected }), decisionKind: 'reject' }),
    ],
    latestChangeMateriality: null,
    asOfTimestamp: AS_OF_TS,
  });
  assert.equal(conflict.outcome, 'DENIED_INVALID_EVIDENCE');
  assert.ok(conflict.findings.some((f) => f.code === PurchaseOrderGovernanceErrorCode.ApprovalConflict));

  // Expired approval
  const expired = evaluatePurchaseOrderApprovalGovernance({
    po,
    policy: makePolicy(),
    stageEvidence: [makeStageEv({ approval: makeApproval({ expiresAt: '2026-12-01T00:00:00Z' }) })],
    latestChangeMateriality: null,
    asOfTimestamp: AS_OF_TS,
  });
  assert.equal(expired.outcome, 'EXPIRED');

  // Delegation: valid vs over-cap/revoked/SoD bypass
  const validDel: ApprovalDelegationEvidence = {
    delegationRefId: asDelegationRefId('del-1'),
    tenantId: TENANT_A,
    warehouseId: WH_A1,
    delegatorActorId: 'actor-owner-1',
    delegateActorId: 'actor-approver-1',
    requiredPermission: PROCUREMENT_PERMISSIONS.PO_APPROVE,
    currency: 'PKR',
    maxAmountPaisa: paisaFromInteger(500_000n),
    validFrom: '2026-12-01T00:00:00Z',
    validUntil: '2026-12-31T23:59:59Z',
    revokedAt: null,
    policyAllowsDelegation: true,
    signOffEvidenceRef: 'del-signoff-1',
  };
  assert.equal(
    evaluatePurchaseOrderApprovalGovernance({
      po,
      policy: makePolicy(),
      stageEvidence: [makeStageEv({ delegationRef: validDel })],
      latestChangeMateriality: null,
      asOfTimestamp: AS_OF_TS,
    }).outcome,
    'APPROVED_PROPOSAL',
  );
  const badDel = evaluatePurchaseOrderApprovalGovernance({
    po,
    policy: makePolicy(),
    stageEvidence: [makeStageEv({ delegationRef: { ...validDel, delegatorActorId: 'actor-buyer-1', maxAmountPaisa: paisaFromInteger(100n), revokedAt: '2026-12-20T00:00:00Z' } })],
    latestChangeMateriality: null,
    asOfTimestamp: AS_OF_TS,
  });
  assert.equal(badDel.outcome, 'DENIED_INVALID_EVIDENCE');
  assert.ok(badDel.findings.some((f) => f.code === PurchaseOrderGovernanceErrorCode.SegregationOfDutiesViolation));
  assert.ok(badDel.findings.some((f) => f.code === PurchaseOrderGovernanceErrorCode.DelegationInvalid));
});

// ---------------------------------------------------------------------------
// 5. Commitment Intent, Duplicates, Cross-Tenant, Prototype Pollution & Determinism
// ---------------------------------------------------------------------------

test('Enforces commitment-intent non-claims, duplicate/replay detection, cross-tenant rejection, prototype guard & determinism', () => {
  const poIssued = makePo({ status: PurchaseOrderLifecycleStatus.Issued });
  const approvedGov = evaluatePurchaseOrderApprovalGovernance({
    po: poIssued,
    policy: makePolicy(),
    stageEvidence: [makeStageEv()],
    latestChangeMateriality: null,
    asOfTimestamp: AS_OF_TS,
  });

  const intent = evaluatePurchaseOrderCommitmentIntent({
    commitmentIntentId: 'ci-1',
    po: poIssued,
    approvalResult: approvedGov,
    commercialCheckValid: true,
    revisionChainValid: true,
    recordedAt: AS_OF_TS,
  });
  assert.equal(intent.valid, true);
  assert.equal(intent.value?.intentState, 'commitment_ready_proposal');
  assert.equal(intent.value?.isFinancialLedgerOrGl, false);
  assert.equal(intent.value?.isPersistedCommitment, false);
  assert.equal(intent.value?.isSupplierObligation, false);
  assert.equal(intent.value?.isAccountsPayableEntry, false);
  assert.equal(intent.value?.isExecutablePurchaseAuthorization, false);
  assert.equal(intent.value?.requiresFuturePersistenceBoundary, true);

  // Blocked without valid commercial or approval
  const blockedIntent = evaluatePurchaseOrderCommitmentIntent({
    commitmentIntentId: 'ci-2',
    po: poIssued,
    approvalResult: approvedGov,
    commercialCheckValid: false,
    revisionChainValid: true,
    recordedAt: AS_OF_TS,
  });
  assert.equal(blockedIntent.valid, false);
  assert.ok(blockedIntent.findings.some((f) => f.code === PurchaseOrderGovernanceErrorCode.CommitmentIntentInvalid));

  // Duplicate PO / poNumber / replay detection
  const dups = validateNoDuplicatePurchaseOrders([poIssued, poIssued]);
  assert.equal(dups.valid, false);
  assert.ok(dups.findings.some((f) => f.code === PurchaseOrderGovernanceErrorCode.DuplicatePurchaseOrder));
  assert.ok(dups.findings.some((f) => f.code === PurchaseOrderGovernanceErrorCode.ReplayDetected));

  // Cross-tenant rejection & prototype pollution guard
  assert.equal(validatePurchaseOrderProposalIntegrity(makeProposal(), TENANT_B, BIZ_DATE).valid, false);
  const polluted = { ...makeProposal() };
  Object.defineProperty(polluted, '__proto__', { value: { evil: true }, enumerable: true, configurable: true });
  const polRes = validatePurchaseOrderProposalIntegrity(polluted, TENANT_A, BIZ_DATE);
  assert.equal(polRes.valid, false);
  assert.ok(polRes.findings.some((f) => f.code === PurchaseOrderGovernanceErrorCode.PrototypePollutionKey));

  // Determinism & frozen immutability
  const frozen = makeProposal();
  const s1 = serializePurchaseOrderDeterministically(validatePurchaseOrderProposalIntegrity(frozen, TENANT_A, BIZ_DATE));
  const s2 = serializePurchaseOrderDeterministically(validatePurchaseOrderProposalIntegrity(frozen, TENANT_A, BIZ_DATE));
  assert.equal(s1, s2);
  assert.equal(Object.isFrozen(frozen), true);
});
