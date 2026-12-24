/**
 * DISTROVA — P4.2 Adversarial Test Suite
 * Pure Procurement Contracts, Lifecycle State Machines & Deterministic Policy Validators.
 *
 * NOTE: These tests verify pure, in-memory, deterministic contract behavior ONLY.
 * They DO NOT prove PostgreSQL ACID transactions, database-level concurrency,
 * durable idempotency, persisted tenant isolation, or production readiness.
 */

import assert from 'node:assert/strict';
import test from 'node:test';

import { asBatchId } from '../src/shared/batchInventory.ts';
import { asProductId, type SupplierId } from '../src/shared/catalogue.ts';
import { asUnitId, UnitDimension } from '../src/shared/catalogueTaxonomy.ts';
import { AiAuthorityLevel, DomainId } from '../src/shared/constants.ts';
import {
  CostEvidenceAvailabilityState,
  TaxRecoverabilityStatus,
  type NeutralExactDecimalRate,
} from '../src/shared/costEvidenceContracts.ts';
import { MAX_INVENTORY_SCALED_QUANTITY } from '../src/shared/inventory.ts';
import { paisaFromInteger, RoundingMode } from '../src/shared/money.ts';
import {
  ApprovalLifecycleStatus,
  AsnLifecycleStatus,
  GoodsReceiptLifecycleStatus,
  InspectionLifecycleStatus,
  PROCUREMENT_CONTRACT_VERSION,
  PROCUREMENT_EVENT_TYPES,
  PROCUREMENT_INHERITED_OWNER_DECISIONS,
  PROCUREMENT_NON_CLAIMS,
  PROCUREMENT_PERMISSIONS,
  ProcurementErrorCode,
  PurchaseOrderLifecycleStatus,
  ReceiptAcceptanceLifecycleStatus,
  RequisitionLifecycleStatus,
  ReturnToSupplierLifecycleStatus,
  SupplierInvoiceMatchLifecycleStatus,
  asApprovalId,
  asGoodsReceiptLineId,
  asPurchaseOrderId,
  asPurchaseOrderLineId,
  asSubstitutionRequestId,
  asSupplierInvoiceId,
  asSupplierOfferId,
  type ApprovalEvidenceRecord,
  type BatchExpiryInspectionEvidence,
  type CommercialTermsEvidence,
  type ProcurementAuditEventEnvelope,
  type ProcurementQuantityProfile,
  type SupplierOfferEvidence,
  type ThreeWayMatchTolerancePolicy,
} from '../src/shared/procurementContracts.ts';
import {
  ALL_PROCUREMENT_LIFECYCLES,
  APPROVAL_LIFECYCLE,
  ASN_LIFECYCLE,
  GOODS_RECEIPT_LIFECYCLE,
  INSPECTION_LIFECYCLE,
  PURCHASE_ORDER_LIFECYCLE,
  RECEIPT_ACCEPTANCE_LIFECYCLE,
  REQUISITION_LIFECYCLE,
  RETURN_TO_SUPPLIER_LIFECYCLE,
  SUPPLIER_INVOICE_MATCH_LIFECYCLE,
  evaluateLifecycleTransition,
} from '../src/shared/procurementLifecycles.ts';
import {
  assertReceiptNotEquatedToStock,
  detectForbiddenPrototypeKeys,
  normalizeSupplierInvoiceNumber,
  serializeProcurementDeterministically,
  validateApprovalEvidence,
  validateBatchExpiryAndShelfLife,
  validateCommercialTermsEvidence,
  validateCrossTenantAndWarehouseScope,
  validateLineQuantityConservation,
  validateMoqAndPackConstraints,
  validateNoDuplicateSupplierInvoices,
  validateOverReceiptDecision,
  validatePartialReceipt,
  validateProcurementAuditEventEnvelope,
  validateSubstitutionEvidence,
  validateSupplierOfferEvidence,
  validateThreeWayQuantityReconciliation,
  validateUniqueReceiptLineIds,
  validateUnresolvedOdPolicyInputs,
  validateUomPackConversionConsistency,
} from '../src/shared/procurementValidators.ts';
import { asScaledQuantity, type ScaledQuantity } from '../src/shared/quantity.ts';
import {
  ActorKind,
  type AuthPrincipal,
  type PermissionCode,
  type TenantContext,
} from '../src/shared/security.ts';
import type { WarehouseAccessGrant } from '../src/shared/securityTenantIsolationContracts.ts';
import { asWarehouseId } from '../src/shared/warehouse.ts';

const TENANT_A = 'tenant-alpha-01';
const TENANT_B = 'tenant-bravo-99';
const WH_A1 = asWarehouseId('WH-A1');
const WH_A2 = asWarehouseId('WH-A2');
const WH_B1 = asWarehouseId('WH-B1');
const SUP_1 = 'sup-001' as SupplierId;
const PROD_1 = asProductId('prod-001');
const PROD_2 = asProductId('prod-002');
const UNIT_EA = asUnitId('unit-ea');
const UNIT_CTN = asUnitId('unit-ctn');
const AS_OF = '2026-12-24T10:00:00Z';
const BIZ_DATE = '2026-12-24';

function makeRate(raw: string): NeutralExactDecimalRate {
  const [intPart = '0', fracPart = ''] = raw.replace(/^-/, '').split('.');
  return Object.freeze({
    raw,
    canonicalDecimal: raw,
    integerDigits: intPart,
    fractionalDigits: fracPart,
    fractionalDigitCount: fracPart.length,
    isNegative: raw.startsWith('-'),
    isExplicitZero: /^0(?:\.0+)?$/.test(raw),
    precisionStatus: 'EXACT_RAW_UNROUNDED_SCALE_UNRESOLVED',
  });
}

function makePrincipal(
  overrides: Partial<AuthPrincipal> = {},
  permissions: readonly PermissionCode[] = Object.values(PROCUREMENT_PERMISSIONS),
): AuthPrincipal {
  return Object.freeze({
    actorId: 'actor-mgr-1',
    actorKind: ActorKind.HumanUser,
    tenantId: TENANT_A,
    roleIds: ['manager'],
    permissions,
    ...overrides,
  });
}

function makeTenantCtx(
  tenantId = TENANT_A,
  source: TenantContext['source'] = 'auth_token',
): TenantContext {
  return Object.freeze({
    tenantId,
    isolationMode: 'strict_row_scoped',
    source,
  });
}

function makeWhGrant(
  allowed: readonly ReturnType<typeof asWarehouseId>[] = [WH_A1],
  tenantId = TENANT_A,
): WarehouseAccessGrant {
  return Object.freeze({
    status: 'explicit_allowlist',
    tenantId,
    source: 'server_verified_allowlist',
    allowedWarehouseIds: allowed,
    isPersisted: false,
    grantsWarehouseAccessByDefault: false,
  });
}

function makeApproval(
  overrides: Partial<ApprovalEvidenceRecord> = {},
): ApprovalEvidenceRecord {
  return Object.freeze({
    approvalId: asApprovalId('appr-001'),
    tenantId: TENANT_A,
    warehouseId: WH_A1,
    subjectType: 'grn_override',
    subjectId: 'grn-001',
    subjectRevision: 1,
    status: ApprovalLifecycleStatus.Approved,
    approverActorId: 'actor-owner-1',
    creatorActorId: 'actor-clerk-1',
    approverActorKind: ActorKind.HumanUser,
    approverPermissionGranted: true,
    decisionReason: 'Verified physical count with supplier challan.',
    decidedAt: '2026-12-24T09:00:00Z',
    expiresAt: '2026-12-25T09:00:00Z',
    payloadHash: 'sha256:abc123',
    ...overrides,
  });
}

function makeQtyProfile(
  overrides: Partial<ProcurementQuantityProfile> = {},
): ProcurementQuantityProfile {
  return Object.freeze({
    ordered: asScaledQuantity(10_000n),
    approved: asScaledQuantity(10_000n),
    dispatched: asScaledQuantity(10_000n),
    received: asScaledQuantity(10_000n),
    inspected: asScaledQuantity(10_000n),
    accepted: asScaledQuantity(8_000n),
    rejected: asScaledQuantity(1_000n),
    damaged: asScaledQuantity(1_000n),
    short: asScaledQuantity(0n),
    excess: asScaledQuantity(0n),
    pending: asScaledQuantity(2_000n),
    posted: asScaledQuantity(0n),
    invoiced: asScaledQuantity(0n),
    returned: asScaledQuantity(0n),
    freeGoodsPromotional: asScaledQuantity(1_000n),
    ...overrides,
  });
}

function makeTolerance(
  overrides: Partial<ThreeWayMatchTolerancePolicy> = {},
): ThreeWayMatchTolerancePolicy {
  return Object.freeze({
    policyId: 'tol-zero-default',
    tenantId: TENANT_A,
    qtyToleranceBaseUnits: asScaledQuantity(0n),
    priceTolerancePaisa: paisaFromInteger(0n),
    allowOverReceiptWithoutOverride: false,
    approvedByRef: 'owner-signoff-001',
    ...overrides,
  });
}

// ---------------------------------------------------------------------------
// 1. Non-claims & Authority Boundaries
// ---------------------------------------------------------------------------

test('P4.2 exposes strict non-claims and preserves all 10 unresolved OD decisions', () => {
  assert.equal(PROCUREMENT_CONTRACT_VERSION, 'p4.2.v1');
  assert.equal(PROCUREMENT_NON_CLAIMS.isPersisted, false);
  assert.equal(PROCUREMENT_NON_CLAIMS.isIdempotencyBacked, false);
  assert.equal(PROCUREMENT_NON_CLAIMS.isTransactionalOutboxBacked, false);
  assert.equal(PROCUREMENT_NON_CLAIMS.isAuditSinkPersisted, false);
  assert.equal(PROCUREMENT_NON_CLAIMS.canMutateInventoryLedger, false);
  assert.equal(PROCUREMENT_NON_CLAIMS.invokesStockLedgerService, false);
  assert.equal(PROCUREMENT_NON_CLAIMS.isFinancialLedgerOrGl, false);
  assert.equal(PROCUREMENT_NON_CLAIMS.warehousePostingEnabled, false);
  assert.equal(PROCUREMENT_NON_CLAIMS.rolePermissionMatrixVerified, false);
  assert.equal(PROCUREMENT_NON_CLAIMS.isProductionReady, false);
  assert.equal(PROCUREMENT_NON_CLAIMS.aiAuthorityLevel, AiAuthorityLevel.AdvisoryOnly);
  assert.equal(PROCUREMENT_INHERITED_OWNER_DECISIONS.length, 10);
  assert.ok(
    PROCUREMENT_INHERITED_OWNER_DECISIONS.every(
      (d) => d.status === 'UNRESOLVED_OWNER_SIGN_OFF_REQUIRED',
    ),
  );
  assert.equal(Object.keys(ALL_PROCUREMENT_LIFECYCLES).length, 9);
});

// ---------------------------------------------------------------------------
// 2. Lifecycle State Machines (All 9 Domains)
// ---------------------------------------------------------------------------

test('Rejects illegal, skipped, self-repeated, and terminal-state transitions across lifecycles', () => {
  // Skipped GRN transition: Draft -> Posted
  const skipped = evaluateLifecycleTransition(GOODS_RECEIPT_LIFECYCLE, {
    from: GoodsReceiptLifecycleStatus.Draft,
    to: GoodsReceiptLifecycleStatus.Posted,
    providedEvidence: ['acceptance_decision', 'p3_3_ledger_posting_ref', 'warehouse_posting_enabled_proof'],
    principal: makePrincipal(),
    tenantContext: makeTenantCtx(),
    targetTenantId: TENANT_A,
    targetWarehouseId: WH_A1,
    warehouseAccessGrant: makeWhGrant(),
    creatorActorId: 'actor-creator',
  });
  assert.equal(skipped.valid, false);
  assert.ok(skipped.findings.some((f) => f.code === ProcurementErrorCode.IllegalTransition));

  // Self-transition replay: PO Approved -> Approved
  const selfTx = evaluateLifecycleTransition(PURCHASE_ORDER_LIFECYCLE, {
    from: PurchaseOrderLifecycleStatus.Approved,
    to: PurchaseOrderLifecycleStatus.Approved,
    providedEvidence: ['approval_evidence'],
    principal: makePrincipal(),
    tenantContext: makeTenantCtx(),
    targetTenantId: TENANT_A,
    targetWarehouseId: WH_A1,
    warehouseAccessGrant: makeWhGrant(),
  });
  assert.equal(selfTx.valid, false);
  assert.ok(selfTx.findings.some((f) => f.code === ProcurementErrorCode.SelfTransitionRejected));

  // Terminal-state locked across multiple machines
  const terminalChecks = [
    evaluateLifecycleTransition(REQUISITION_LIFECYCLE, {
      from: RequisitionLifecycleStatus.ConvertedToPo,
      to: RequisitionLifecycleStatus.Draft,
      providedEvidence: [],
      principal: makePrincipal(),
      tenantContext: makeTenantCtx(),
      targetTenantId: TENANT_A,
      targetWarehouseId: WH_A1,
      warehouseAccessGrant: makeWhGrant(),
    }),
    evaluateLifecycleTransition(APPROVAL_LIFECYCLE, {
      from: ApprovalLifecycleStatus.Approved,
      to: ApprovalLifecycleStatus.Rejected,
      providedEvidence: ['decision_reason'],
      principal: makePrincipal(),
      tenantContext: makeTenantCtx(),
      targetTenantId: TENANT_A,
      targetWarehouseId: null,
    }),
    evaluateLifecycleTransition(ASN_LIFECYCLE, {
      from: AsnLifecycleStatus.Received,
      to: AsnLifecycleStatus.Cancelled,
      providedEvidence: ['cancellation_reason'],
      principal: makePrincipal(),
      tenantContext: makeTenantCtx(),
      targetTenantId: TENANT_A,
      targetWarehouseId: WH_A1,
      warehouseAccessGrant: makeWhGrant(),
    }),
    evaluateLifecycleTransition(INSPECTION_LIFECYCLE, {
      from: InspectionLifecycleStatus.FailedRejected,
      to: InspectionLifecycleStatus.Passed,
      providedEvidence: [],
      principal: makePrincipal(),
      tenantContext: makeTenantCtx(),
      targetTenantId: TENANT_A,
      targetWarehouseId: WH_A1,
      warehouseAccessGrant: makeWhGrant(),
    }),
    evaluateLifecycleTransition(RECEIPT_ACCEPTANCE_LIFECYCLE, {
      from: ReceiptAcceptanceLifecycleStatus.Rejected,
      to: ReceiptAcceptanceLifecycleStatus.Accepted,
      providedEvidence: [],
      principal: makePrincipal(),
      tenantContext: makeTenantCtx(),
      targetTenantId: TENANT_A,
      targetWarehouseId: WH_A1,
      warehouseAccessGrant: makeWhGrant(),
    }),
    evaluateLifecycleTransition(SUPPLIER_INVOICE_MATCH_LIFECYCLE, {
      from: SupplierInvoiceMatchLifecycleStatus.Matched,
      to: SupplierInvoiceMatchLifecycleStatus.HoldPriceVariance,
      providedEvidence: [],
      principal: makePrincipal(),
      tenantContext: makeTenantCtx(),
      targetTenantId: TENANT_A,
      targetWarehouseId: null,
    }),
    evaluateLifecycleTransition(RETURN_TO_SUPPLIER_LIFECYCLE, {
      from: ReturnToSupplierLifecycleStatus.Settled,
      to: ReturnToSupplierLifecycleStatus.Cancelled,
      providedEvidence: ['cancellation_reason'],
      principal: makePrincipal(),
      tenantContext: makeTenantCtx(),
      targetTenantId: TENANT_A,
      targetWarehouseId: WH_A1,
      warehouseAccessGrant: makeWhGrant(),
    }),
  ];
  for (const res of terminalChecks) {
    assert.equal(res.valid, false);
    assert.ok(res.findings.some((f) => f.code === ProcurementErrorCode.TerminalStateLocked));
  }
});

test('Enforces legal transitions, required evidence, SoD, AI denial, unverified header & fail-closed WH scope', () => {
  // Valid PO approval with SoD
  const ok = evaluateLifecycleTransition(PURCHASE_ORDER_LIFECYCLE, {
    from: PurchaseOrderLifecycleStatus.PendingApproval,
    to: PurchaseOrderLifecycleStatus.Approved,
    providedEvidence: ['po_revision_snapshot', 'approval_evidence'],
    principal: makePrincipal({ actorId: 'actor-owner' }),
    tenantContext: makeTenantCtx(),
    targetTenantId: TENANT_A,
    targetWarehouseId: WH_A1,
    warehouseAccessGrant: makeWhGrant([WH_A1]),
    creatorActorId: 'actor-buyer',
  });
  assert.equal(ok.valid, true);
  assert.equal(ok.value?.rolePermissionMatrixVerified, false);

  // Self-approval SoD breach
  const sodFail = evaluateLifecycleTransition(PURCHASE_ORDER_LIFECYCLE, {
    from: PurchaseOrderLifecycleStatus.PendingApproval,
    to: PurchaseOrderLifecycleStatus.Approved,
    providedEvidence: ['po_revision_snapshot', 'approval_evidence'],
    principal: makePrincipal({ actorId: 'actor-buyer' }),
    tenantContext: makeTenantCtx(),
    targetTenantId: TENANT_A,
    targetWarehouseId: WH_A1,
    warehouseAccessGrant: makeWhGrant([WH_A1]),
    creatorActorId: 'actor-buyer',
  });
  assert.equal(sodFail.valid, false);
  assert.ok(sodFail.findings.some((f) => f.code === ProcurementErrorCode.SegregationOfDutiesViolation));

  // AI actor permanently denied even with all permissions
  const aiFail = evaluateLifecycleTransition(PURCHASE_ORDER_LIFECYCLE, {
    from: PurchaseOrderLifecycleStatus.PendingApproval,
    to: PurchaseOrderLifecycleStatus.Approved,
    providedEvidence: ['po_revision_snapshot', 'approval_evidence'],
    principal: makePrincipal({ actorId: 'ai-agent-1', actorKind: ActorKind.AiAgent }),
    tenantContext: makeTenantCtx(),
    targetTenantId: TENANT_A,
    targetWarehouseId: WH_A1,
    warehouseAccessGrant: makeWhGrant([WH_A1]),
    creatorActorId: 'actor-buyer',
  });
  assert.equal(aiFail.valid, false);
  assert.ok(aiFail.findings.some((f) => f.code === ProcurementErrorCode.AiMutationForbidden));

  // Missing evidence + unverified header + unavailable warehouse grant
  const multiFail = evaluateLifecycleTransition(GOODS_RECEIPT_LIFECYCLE, {
    from: GoodsReceiptLifecycleStatus.Inspected,
    to: GoodsReceiptLifecycleStatus.ReadyToPost,
    providedEvidence: [],
    principal: makePrincipal({ actorId: 'actor-owner', roleIds: ['owner'], permissions: [] }),
    tenantContext: makeTenantCtx(TENANT_A, 'header_unverified'),
    targetTenantId: TENANT_A,
    targetWarehouseId: WH_A1,
    warehouseAccessGrant: {
      status: 'unavailable',
      tenantId: TENANT_A,
      source: 'unconfigured',
      allowedWarehouseIds: [],
      isPersisted: false,
      grantsWarehouseAccessByDefault: false,
    },
    creatorActorId: 'actor-clerk',
  });
  assert.equal(multiFail.valid, false);
  assert.ok(multiFail.findings.some((f) => f.code === ProcurementErrorCode.TenantContextUnverified));
  assert.ok(multiFail.findings.some((f) => f.code === ProcurementErrorCode.PermissionDenied));
  assert.ok(multiFail.findings.some((f) => f.code === ProcurementErrorCode.WarehouseAccessUnavailable));
  assert.ok(multiFail.findings.some((f) => f.code === ProcurementErrorCode.MissingRequiredEvidence));
});

// ---------------------------------------------------------------------------
// 3. Cross-Tenant & Cross-Warehouse Scope Checks
// ---------------------------------------------------------------------------

test('Rejects cross-tenant and cross-warehouse mismatches at contract boundary', () => {
  const res = validateCrossTenantAndWarehouseScope({
    tenantContext: makeTenantCtx(TENANT_A),
    principal: makePrincipal({ tenantId: TENANT_B }),
    documentTenantId: TENANT_A,
    referencedTenantIds: [{ field: 'supplier.tenantId', tenantId: TENANT_B }],
    documentWarehouseId: WH_A1,
    referencedWarehouseIds: [{ field: 'po.warehouseId', warehouseId: WH_B1 }],
    warehouseAccessGrant: makeWhGrant([WH_A2], TENANT_A),
  });
  assert.equal(res.valid, false);
  assert.ok(res.findings.filter((f) => f.code === ProcurementErrorCode.TenantMismatch).length >= 2);
  assert.ok(res.findings.some((f) => f.code === ProcurementErrorCode.WarehouseMismatch));
  assert.ok(res.findings.some((f) => f.code === ProcurementErrorCode.WarehouseAccessDenied));
});

// ---------------------------------------------------------------------------
// 4. Quantities, Conservation, Partial/Over-Receipt & Duplicate Lines
// ---------------------------------------------------------------------------

test('Validates strict quantity conservation and prevents rejected/damaged from becoming accepted or posted', () => {
  const valid = validateLineQuantityConservation(makeQtyProfile());
  assert.equal(valid.valid, true);

  // Conservation broken: accepted + rejected + damaged !== received
  const broken = validateLineQuantityConservation(
    makeQtyProfile({ accepted: asScaledQuantity(9_000n), rejected: asScaledQuantity(1_000n), damaged: asScaledQuantity(1_000n) }),
  );
  assert.equal(broken.valid, false);
  assert.ok(broken.findings.some((f) => f.code === ProcurementErrorCode.QuantityConservationFailed));

  // Rejected/damaged equated to accepted
  const equated = validateLineQuantityConservation(
    makeQtyProfile({ accepted: asScaledQuantity(10_000n), rejected: asScaledQuantity(1_000n), damaged: asScaledQuantity(0n), pending: asScaledQuantity(0n) }),
  );
  assert.equal(equated.valid, false);
  assert.ok(equated.findings.some((f) => f.code === ProcurementErrorCode.RejectedOrDamagedAccepted));

  // Posted > accepted
  const overPosted = validateLineQuantityConservation(
    makeQtyProfile({ posted: asScaledQuantity(9_000n) }),
  );
  assert.equal(overPosted.valid, false);
  assert.ok(overPosted.findings.some((f) => f.code === ProcurementErrorCode.PostedExceedsAccepted));

  // Overflow and negative rejected
  const badTypes = validateLineQuantityConservation(
    makeQtyProfile({
      ordered: asScaledQuantity(-1n),
      received: asScaledQuantity(MAX_INVENTORY_SCALED_QUANTITY + 1n),
      dispatched: 10 as unknown as ScaledQuantity,
    }),
  );
  assert.equal(badTypes.valid, false);
  assert.ok(badTypes.findings.some((f) => f.code === ProcurementErrorCode.InvalidQuantity));
  assert.ok(badTypes.findings.some((f) => f.code === ProcurementErrorCode.QuantityOverflow));

  // Physical receipt without inspection cannot equate to accepted/posted
  const rawReceipt = assertReceiptNotEquatedToStock(
    asScaledQuantity(5_000n),
    asScaledQuantity(5_000n),
    asScaledQuantity(0n),
    false,
  );
  assert.equal(rawReceipt.valid, false);
  assert.ok(rawReceipt.findings.some((f) => f.code === ProcurementErrorCode.PhysicalReceiptEquatedToAccepted));
});

test('Handles partial receipts, over-receipt policy fail-closed, and duplicate/replay line IDs', () => {
  const partial = validatePartialReceipt({
    orderedQty: asScaledQuantity(10_000n),
    cancelledQty: asScaledQuantity(1_000n),
    shortClosedQty: asScaledQuantity(0n),
    priorCumulativeAcceptedQty: asScaledQuantity(3_000n),
    currentAcceptedQty: asScaledQuantity(4_000n),
  });
  assert.equal(partial.valid, true);
  assert.equal(partial.value?.isPartial, true);
  assert.equal(partial.value?.remainingOpenQty, 2_000n);

  const over = validatePartialReceipt({
    orderedQty: asScaledQuantity(10_000n),
    cancelledQty: asScaledQuantity(2_000n),
    shortClosedQty: asScaledQuantity(0n),
    priorCumulativeAcceptedQty: asScaledQuantity(6_000n),
    currentAcceptedQty: asScaledQuantity(3_000n),
  });
  assert.equal(over.valid, false);
  assert.equal(over.findings[0].code, ProcurementErrorCode.OverReceiptNotPermitted);

  // Over-receipt policy fails closed without tolerance or valid override
  const deniedOver = validateOverReceiptDecision({
    excessQty: asScaledQuantity(1_000n),
    tolerancePolicy: null,
    overrideApproval: null,
    targetTenantId: TENANT_A,
    asOfTimestamp: AS_OF,
  });
  assert.equal(deniedOver.valid, false);

  const approvedOver = validateOverReceiptDecision({
    excessQty: asScaledQuantity(1_000n),
    tolerancePolicy: null,
    overrideApproval: makeApproval({ subjectType: 'grn_override' }),
    targetTenantId: TENANT_A,
    asOfTimestamp: AS_OF,
  });
  assert.equal(approvedOver.valid, true);
  assert.equal(approvedOver.value?.mode, 'OVERRIDE');

  // Duplicate line IDs & replay-shaped idempotency keys
  const dup = validateUniqueReceiptLineIds([
    { lineId: asGoodsReceiptLineId('L1'), lineIdempotencyKey: 'key-1' },
    { lineId: asGoodsReceiptLineId('L1'), lineIdempotencyKey: 'key-1' },
  ]);
  assert.equal(dup.valid, false);
  assert.ok(dup.findings.some((f) => f.code === ProcurementErrorCode.DuplicateLineId));
  assert.ok(dup.findings.some((f) => f.code === ProcurementErrorCode.ReplayDetected));
});

// ---------------------------------------------------------------------------
// 5. Exact-Rational UOM / Pack Conversion Edge Cases
// ---------------------------------------------------------------------------

test('Enforces exact-rational conversion consistency without silent rounding', () => {
  // Exact: 2 cartons * (12/1) = 24 base units
  const ok = validateUomPackConversionConsistency({
    enteredUnitId: UNIT_CTN,
    enteredDimension: UnitDimension.Count,
    baseUnitId: UNIT_EA,
    baseDimension: UnitDimension.Count,
    enteredQty: asScaledQuantity(2_000n),
    baseQty: asScaledQuantity(24_000n),
    factor: { numerator: '12', denominator: '1' },
    roundingMode: null,
    exactProductRequired: true,
  });
  assert.equal(ok.valid, true);

  // Non-exact 1/3 rejected when exactProductRequired=true
  const nonExact = validateUomPackConversionConsistency({
    enteredUnitId: UNIT_CTN,
    enteredDimension: UnitDimension.Count,
    baseUnitId: UNIT_EA,
    baseDimension: UnitDimension.Count,
    enteredQty: asScaledQuantity(1_000n),
    baseQty: asScaledQuantity(333n),
    factor: { numerator: '1', denominator: '3' },
    roundingMode: RoundingMode.Floor,
    exactProductRequired: true,
  });
  assert.equal(nonExact.valid, false);
  assert.equal(nonExact.findings[0].code, ProcurementErrorCode.UomRoundingDrift);

  // Explicit roundingMode accepted when exactProductRequired=false
  const roundedOk = validateUomPackConversionConsistency({
    enteredUnitId: UNIT_CTN,
    enteredDimension: UnitDimension.Count,
    baseUnitId: UNIT_EA,
    baseDimension: UnitDimension.Count,
    enteredQty: asScaledQuantity(1_000n),
    baseQty: asScaledQuantity(333n),
    factor: { numerator: 1n, denominator: 3n },
    roundingMode: RoundingMode.HalfUp,
    exactProductRequired: false,
  });
  assert.equal(roundedOk.valid, true);

  // Dimension mismatch rejected
  const dimFail = validateUomPackConversionConsistency({
    enteredUnitId: UNIT_CTN,
    enteredDimension: UnitDimension.Mass,
    baseUnitId: UNIT_EA,
    baseDimension: UnitDimension.Volume,
    enteredQty: asScaledQuantity(1_000n),
    baseQty: asScaledQuantity(1_000n),
    factor: { numerator: '1', denominator: '1' },
    roundingMode: null,
    exactProductRequired: true,
  });
  assert.equal(dimFail.valid, false);
  assert.equal(dimFail.findings[0].code, ProcurementErrorCode.UomDimensionMismatch);

  // Zero denominator rejected
  const zeroDen = validateUomPackConversionConsistency({
    enteredUnitId: UNIT_CTN,
    enteredDimension: UnitDimension.Count,
    baseUnitId: UNIT_EA,
    baseDimension: UnitDimension.Count,
    enteredQty: asScaledQuantity(1_000n),
    baseQty: asScaledQuantity(1_000n),
    factor: { numerator: '1', denominator: '0' },
    roundingMode: null,
    exactProductRequired: true,
  });
  assert.equal(zeroDen.valid, false);
  assert.equal(zeroDen.findings[0].code, ProcurementErrorCode.InvalidRationalFactor);
});

// ---------------------------------------------------------------------------
// 6. Commercial Evidence, MOQ, Batch/Expiry, Substitution & OD-01–OD-10
// ---------------------------------------------------------------------------

test('Rejects expired offers, non-PKR currency, MOQ/pack violations, and unresolved tax/OD assertions', () => {
  const expiredOffer: SupplierOfferEvidence = Object.freeze({
    offerId: asSupplierOfferId('off-1'),
    tenantId: TENANT_A,
    supplierId: SUP_1,
    productId: PROD_1,
    packagingId: null,
    baseUnitId: UNIT_EA,
    currency: 'USD',
    unitRate: makeRate('120.50'),
    validFrom: '2026-11-01T00:00:00Z',
    validUntil: '2026-11-30T23:59:59Z',
    isAuthoritativeMaster: false,
    fxPolicyRef: null,
  });
  const offerRes = validateSupplierOfferEvidence(expiredOffer, AS_OF);
  assert.equal(offerRes.valid, false);
  assert.ok(offerRes.findings.some((f) => f.code === ProcurementErrorCode.OfferExpired));
  assert.ok(offerRes.findings.some((f) => f.code === ProcurementErrorCode.UnsupportedCurrency));

  const moqRes = validateMoqAndPackConstraints(
    asScaledQuantity(15_000n),
    {
      productId: PROD_1,
      baseUnitId: UNIT_EA,
      minimumOrderQty: asScaledQuantity(24_000n),
      packMultipleQty: asScaledQuantity(12_000n),
      allowBelowMoqOverrideRef: null,
    },
    false,
  );
  assert.equal(moqRes.valid, false);
  assert.ok(moqRes.findings.some((f) => f.code === ProcurementErrorCode.MoqNotMet));
  assert.ok(moqRes.findings.some((f) => f.code === ProcurementErrorCode.PackMultipleViolation));

  const terms: CommercialTermsEvidence = Object.freeze({
    currency: 'PKR',
    discountRate: null,
    discountAmountPaisa: paisaFromInteger(0n),
    freightCharges: [],
    taxLines: [
      {
        taxCode: 'GST-18',
        rate: makeRate('18'),
        amountPaisa: paisaFromInteger(1800n),
        recoverability: TaxRecoverabilityStatus.Recoverable,
        taxPolicyRef: {
          decisionId: 'OD-06' as const,
          resolutionState: 'UNRESOLVED_OWNER_SIGN_OFF_REQUIRED' as const,
          value: null,
          signOffEvidenceRef: null,
        },
      },
    ],
    creditTerms: { termsCode: 'NET30', creditDays: 30, earlyPaymentDiscountRate: null, earlyPaymentDays: null },
    freeGoodsSchemes: [],
    availabilityState: CostEvidenceAvailabilityState.Present,
  });
  const termsRes = validateCommercialTermsEvidence(terms);
  assert.equal(termsRes.valid, false);
  assert.ok(termsRes.findings.some((f) => f.code === ProcurementErrorCode.TaxPolicyUnresolved));

  const odRes = validateUnresolvedOdPolicyInputs([
    {
      decisionId: 'OD-05',
      resolutionState: 'UNRESOLVED_OWNER_SIGN_OFF_REQUIRED',
      value: 'ZERO_COST_LAYER',
      signOffEvidenceRef: null,
    },
    {
      decisionId: 'OD-01',
      resolutionState: 'EXPLICIT_CALLER_SUPPLIED',
      value: 'FIFO_FINANCIAL',
      signOffEvidenceRef: null,
    },
  ]);
  assert.equal(odRes.valid, false);
  assert.equal(odRes.findings.length, 2);
});

test('Validates batch/expiry shelf life, approvals, and substitution authorization', () => {
  const shortLife: BatchExpiryInspectionEvidence = Object.freeze({
    productId: PROD_1,
    batchId: asBatchId('batch-001'),
    supplierBatchRef: 'MFG-2026-A',
    manufacturingDate: '2026-06-01',
    expiryDate: '2027-01-10',
    requirement: {
      batchTrackingRequired: true,
      expiryTrackingRequired: true,
      minRemainingShelfLifeDays: 60,
      concessionApprovalId: null,
    },
    isBatchFefoAuthority: false,
  });
  const slRes = validateBatchExpiryAndShelfLife(shortLife, BIZ_DATE);
  assert.equal(slRes.valid, false);
  assert.ok(slRes.findings.some((f) => f.code === ProcurementErrorCode.ShelfLifeViolation));

  // Expired approval rejected
  const expAppr = validateApprovalEvidence(
    makeApproval({ expiresAt: '2026-12-01T00:00:00Z' }),
    {
      requiredPermission: PROCUREMENT_PERMISSIONS.GRN_OVERRIDE,
      requiresSegregationOfDuties: true,
      subjectType: 'grn_override',
      subjectId: 'grn-001',
      subjectRevision: 1,
      tenantId: TENANT_A,
      warehouseId: WH_A1,
    },
    AS_OF,
  );
  assert.equal(expAppr.valid, false);
  assert.ok(expAppr.findings.some((f) => f.code === ProcurementErrorCode.ApprovalExpired));

  // Unauthorized substitution rejected
  const subFail = validateSubstitutionEvidence(
    {
      substitutionId: asSubstitutionRequestId('sub-1'),
      tenantId: TENANT_A,
      purchaseOrderId: asPurchaseOrderId('po-1'),
      purchaseOrderLineId: asPurchaseOrderLineId('pol-1'),
      originalProductId: PROD_1,
      substitutedProductId: PROD_2,
      reason: 'Principal SKU pack change',
      requestedBy: 'actor-clerk-1',
      requestedAt: AS_OF,
      approvalEvidence: null,
    },
    AS_OF,
  );
  assert.equal(subFail.valid, false);
  assert.ok(subFail.findings.some((f) => f.code === ProcurementErrorCode.SubstitutionUnauthorized));
});

// ---------------------------------------------------------------------------
// 7. Duplicate Invoices & Three-Way Matching
// ---------------------------------------------------------------------------

test('Detects formatted duplicate invoices and three-way matching discrepancies', () => {
  assert.equal(normalizeSupplierInvoiceNumber('inv-001 / a'), 'INV001A');

  const dupInv = validateNoDuplicateSupplierInvoices([
    { invoiceId: asSupplierInvoiceId('i1'), tenantId: TENANT_A, supplierId: SUP_1, rawInvoiceNumber: 'INV-01', fiscalYear: 'FY26' },
    { invoiceId: asSupplierInvoiceId('i2'), tenantId: TENANT_A, supplierId: SUP_1, rawInvoiceNumber: 'inv 01', fiscalYear: 'FY26' },
  ]);
  assert.equal(dupInv.valid, false);
  assert.equal(dupInv.findings[0].code, ProcurementErrorCode.DuplicateInvoice);

  // Exact match
  const exact = validateThreeWayQuantityReconciliation(
    [
      {
        poLineId: 'pol-1',
        poOrderedPaidQty: asScaledQuantity(10_000n),
        poFreeGoodsQty: asScaledQuantity(1_000n),
        poUnitRateDecimal: '100.00',
        acceptedGrnPaidQty: asScaledQuantity(10_000n),
        acceptedGrnFreeGoodsQty: asScaledQuantity(1_000n),
        returnedForCreditQty: asScaledQuantity(2_000n),
        alreadyInvoicedPaidQty: asScaledQuantity(0n),
        invoicePaidQty: asScaledQuantity(8_000n),
        invoiceFreeGoodsQty: asScaledQuantity(1_000n),
        invoiceUnitRateDecimal: '100.00',
        invoiceLineNetPaisa: paisaFromInteger(80_000n),
        expectedLineNetPaisa: paisaFromInteger(80_000n),
        hasGrnReference: true,
      },
    ],
    makeTolerance(),
  );
  assert.equal(exact.valid, true);
  assert.equal(exact.value?.matchedExact, true);

  // Qty, price, free-goods, and missing GRN discrepancies
  const mismatch = validateThreeWayQuantityReconciliation(
    [
      {
        poLineId: 'pol-2',
        poOrderedPaidQty: asScaledQuantity(10_000n),
        poFreeGoodsQty: asScaledQuantity(1_000n),
        poUnitRateDecimal: '100.00',
        acceptedGrnPaidQty: asScaledQuantity(8_000n),
        acceptedGrnFreeGoodsQty: asScaledQuantity(0n),
        returnedForCreditQty: asScaledQuantity(0n),
        alreadyInvoicedPaidQty: asScaledQuantity(0n),
        invoicePaidQty: asScaledQuantity(10_000n),
        invoiceFreeGoodsQty: asScaledQuantity(1_000n),
        invoiceUnitRateDecimal: '105.00',
        invoiceLineNetPaisa: paisaFromInteger(105_000n),
        expectedLineNetPaisa: paisaFromInteger(100_000n),
        hasGrnReference: false,
      },
    ],
    makeTolerance(),
  );
  assert.equal(mismatch.valid, false);
  assert.ok(mismatch.findings.some((f) => f.code === ProcurementErrorCode.MissingGrnReference));
  assert.ok(mismatch.findings.some((f) => f.code === ProcurementErrorCode.ThreeWayQtyMismatch));
  assert.ok(mismatch.findings.some((f) => f.code === ProcurementErrorCode.ThreeWayPriceMismatch));
});

// ---------------------------------------------------------------------------
// 8. Audit Envelope, Determinism, Immutability & Prototype Pollution
// ---------------------------------------------------------------------------

test('Validates audit envelope, rejects prototype pollution, and preserves determinism and immutability', () => {
  const env: ProcurementAuditEventEnvelope = Object.freeze({
    eventId: 'evt-001',
    eventType: PROCUREMENT_EVENT_TYPES.GRN_STATUS_CHANGED,
    schemaVersion: 1,
    sourceDomain: DomainId.CoreDistribution,
    tenantId: TENANT_A,
    actorId: 'actor-clerk-1',
    occurredAt: AS_OF,
    correlationId: 'corr-001',
    idempotencyKey: 'idem-001',
    payload: Object.freeze({
      contractVersion: PROCUREMENT_CONTRACT_VERSION,
      entityType: 'goods_receipt',
      entityId: 'grn-001',
      warehouseId: WH_A1,
      previousState: 'draft',
      nextState: 'received',
      evidenceRefs: Object.freeze(['challan-001']),
      payloadHash: 'sha256:xyz',
      isPersisted: false,
      isOutboxGuaranteed: false,
    }),
  });
  assert.equal(validateProcurementAuditEventEnvelope(env, TENANT_A).valid, true);
  assert.equal(validateProcurementAuditEventEnvelope(env, TENANT_B).valid, false);

  // Prototype pollution check
  const polluted = JSON.parse('{"__proto__":{"admin":true},"ok":1}');
  const protoRes = detectForbiddenPrototypeKeys(polluted);
  assert.equal(protoRes.valid, false);
  assert.ok(protoRes.findings.some((f) => f.code === ProcurementErrorCode.PrototypePollutionKey));

  // Determinism across repeated runs & frozen input immutability
  const frozenProfile = makeQtyProfile();
  const r1 = serializeProcurementDeterministically(validateLineQuantityConservation(frozenProfile));
  const r2 = serializeProcurementDeterministically(validateLineQuantityConservation(frozenProfile));
  assert.equal(r1, r2);
  assert.equal(Object.isFrozen(frozenProfile), true);
});
