/**
 * DISTROVA — P4.8 Adversarial Test Suite
 * Pure Goods Receipt & Physical Receiving Contracts (`p4.8.v1`).
 *
 * NOTE: Pure, deterministic, in-memory contract tests ONLY.
 * Does NOT prove live receiving, inspection, quality acceptance, durable
 * replay protection, database uniqueness, or inventory posting.
 */

import assert from 'node:assert/strict';
import test from 'node:test';

import type { BatchId } from '../src/shared/batchInventory.ts';
import { asProductId, type CategoryId, type SupplierId } from '../src/shared/catalogue.ts';
import { asUnitId, UnitDimension } from '../src/shared/catalogueTaxonomy.ts';
import { AiAuthorityLevel } from '../src/shared/constants.ts';
import {
  CostEvidenceAvailabilityState,
  type NeutralExactDecimalRate,
} from '../src/shared/costEvidenceContracts.ts';
import {
  GRN_RECEIVING_CONTRACT_VERSION,
  GRN_RECEIVING_NON_CLAIMS,
  GrnReceivingErrorCode,
  GrnReceivingLifecycleStatus,
  asReceiptAmendmentId,
  asReceiptDiscrepancyId,
  asReceivingSessionId,
  type GoodsReceiptReceivingRecord,
  type GrnExistingBatchScopeRef,
} from '../src/shared/goodsReceiptReceivingContracts.ts';
import {
  evaluateGoodsReceiptReceiving,
  serializeGrnReceivingDeterministically,
  validateGrnBatchAndExpiryEvidence,
  validateGrnDiscrepancies,
  validateGrnLineReconciliationAndHistory,
  validateGrnReceivingLifecycleTransition,
  validateNoDuplicateOrReplayReceipts,
} from '../src/shared/goodsReceiptReceivingValidators.ts';
import { paisaFromInteger } from '../src/shared/money.ts';
import {
  PROCUREMENT_PERMISSIONS,
  PurchaseOrderLifecycleStatus,
  asApprovalId,
  asAsnId,
  asGoodsReceiptId,
  asGoodsReceiptLineId,
  asPurchaseOrderId,
  asPurchaseOrderLineId,
  asPurchaseOrderRevisionId,
  type AsnLineId,
  type PurchaseOrderRecord,
} from '../src/shared/procurementContracts.ts';
import { asScaledQuantity } from '../src/shared/quantity.ts';
import {
  ActorKind,
  type AuthPrincipal,
  type TenantContext,
} from '../src/shared/security.ts';
import type { WarehouseAccessGrant } from '../src/shared/securityTenantIsolationContracts.ts';
import {
  AsnEvidenceLifecycleStatus,
  asShipmentId,
  type SupplierDispatchAsnRecord,
} from '../src/shared/supplierDispatchAsnContracts.ts';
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
const BATCH_1 = 'batch-canonical-001' as BatchId;
const BIZ_DATE = '2026-12-26';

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

function makeProv(): SuppliedEvidenceProvenance {
  return Object.freeze({
    sourceSystem: 'warehouse_dock_capture',
    sourceRefId: 'dock-snap-001',
    suppliedAt: '2026-12-26T09:00:00Z',
    suppliedBy: 'actor-recv-1',
    isSupplierSuppliedUntrusted: true,
    isPersistedAuditRecord: false,
  });
}

function makeCtx(tenantId = TENANT_A, source: TenantContext['source'] = 'auth_token'): TenantContext {
  return Object.freeze({ tenantId, isolationMode: 'strict_row_scoped', source });
}

function makeGrant(tenantId = TENANT_A, whIds = [WH_A1]): WarehouseAccessGrant {
  return Object.freeze({
    status: 'verified' as const,
    tenantId,
    principalId: 'actor-recv-1',
    allowedWarehouseIds: Object.freeze(whIds),
    source: 'auth_token_claim',
  }) as unknown as WarehouseAccessGrant;
}

function makePrincipal(overrides: Partial<AuthPrincipal> = {}): AuthPrincipal {
  return Object.freeze({
    actorId: 'actor-recv-1',
    actorKind: ActorKind.HumanUser,
    tenantId: TENANT_A,
    roleIds: Object.freeze(['warehouse_receiver']),
    permissions: Object.freeze([PROCUREMENT_PERMISSIONS.GRN_RECEIVE, PROCUREMENT_PERMISSIONS.ASN_WRITE]),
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

function makePo(overrides: Partial<PurchaseOrderRecord> = {}): PurchaseOrderRecord {
  return Object.freeze({
    purchaseOrderId: asPurchaseOrderId('po-1'),
    poNumber: 'PO-2026-0001',
    tenantId: TENANT_A,
    warehouseId: WH_A1,
    supplierId: SUP_1,
    requisitionId: null,
    status: PurchaseOrderLifecycleStatus.Issued,
    currentRevisionNumber: 2,
    currentRevision: Object.freeze({
      revisionId: asPurchaseOrderRevisionId('rev-2'),
      purchaseOrderId: asPurchaseOrderId('po-1'),
      revisionNumber: 2,
      tenantId: TENANT_A,
      warehouseId: WH_A1,
      supplierId: SUP_1,
      supersededRevisionId: asPurchaseOrderRevisionId('rev-1'),
      changeReason: 'Approved revision 2',
      payloadHash: 'sha256:rev2',
      createdBy: 'actor-buyer-1',
      createdAt: '2026-12-23T08:00:00Z',
      lines: Object.freeze([
        Object.freeze({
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
          offerRef: null,
          taxLines: Object.freeze([]),
        }),
      ]),
      commercialTerms: Object.freeze({
        currency: 'PKR',
        discountRate: null,
        discountAmountPaisa: null,
        freightCharges: Object.freeze([]),
        taxLines: Object.freeze([]),
        creditTerms: null,
        freeGoodsSchemes: Object.freeze([]),
        availabilityState: CostEvidenceAvailabilityState.Present,
      }),
      isImmutableSnapshot: true as const,
    }),
    leadTimeCommitment: null,
    createdBy: 'actor-buyer-1',
    createdAt: '2026-12-23T08:00:00Z',
    approvalEvidence: Object.freeze([]),
    ...overrides,
  });
}

function makeAsn(overrides: Partial<SupplierDispatchAsnRecord> = {}): SupplierDispatchAsnRecord {
  return Object.freeze({
    asnId: asAsnId('asn-1'),
    tenantId: TENANT_A,
    supplierId: SUP_1,
    warehouseId: WH_A1,
    purchaseOrderId: asPurchaseOrderId('po-1'),
    poRevisionId: asPurchaseOrderRevisionId('rev-2'),
    poRevisionNumber: 2,
    poStatus: PurchaseOrderLifecycleStatus.Issued,
    poRevisionStatus: 'active' as const,
    poDeliveryWindow: null,
    status: AsnEvidenceLifecycleStatus.Dispatched,
    amendmentRef: null,
    cancellationReason: null,
    disputeReason: null,
    shipment: Object.freeze({
      shipmentId: asShipmentId('ship-1'),
      consignmentRef: 'CN-1001',
      dispatchRef: 'DISP-2026-01',
      dispatchedAtIso: '2026-12-24T09:00:00+05:00',
      dispatchTimezone: 'Asia/Karachi',
      expectedArrivalWindow: Object.freeze({ validFrom: '2026-12-26', validUntil: '2026-12-28' }),
      originAddressRef: 'lahore-depot-1',
      destinationWarehouseId: WH_A1,
      destinationInstructionsRef: 'dock-gate-2',
      carrier: Object.freeze({
        carrierName: 'Express Cargo',
        consignmentRef: 'CN-1001',
        trackingRef: 'TRK-99',
        vehiclePlateRef: 'LEA-1234',
        driverRefCode: 'DRV-7',
        isCarrierVerified: false as const,
        isGpsTracked: false as const,
        isPersonalPii: false as const,
      }),
      deliveryContact: Object.freeze({
        contactRefId: 'dc-1',
        departmentLabel: 'Dispatch Desk',
        businessChannel: 'dispatch@supplier.example',
        isPersonalPii: false as const,
      }),
      handlingDeclaration: Object.freeze({
        temperatureMinCelsius: 15,
        temperatureMaxCelsius: 25,
        coldChainDeclared: false,
        fragileDeclared: true,
        hazmatDeclared: false,
        handlingInstructions: 'Keep dry',
        isVerifiedCondition: false as const,
      }),
      revisedEta: null,
      completenessState: CostEvidenceAvailabilityState.Present,
      isSupplierSuppliedUntrusted: true as const,
      isConfirmedPhysicalDelivery: false as const,
    }),
    lines: Object.freeze([
      Object.freeze({
        asnLineId: 'al-1' as AsnLineId,
        purchaseOrderLineId: asPurchaseOrderLineId('pol-1'),
        productId: PROD_1,
        baseUnitId: UNIT_EA,
        quantities: Object.freeze({
          poOrderedQty: asScaledQuantity(24_000n),
          poApprovedQty: asScaledQuantity(24_000n),
          asnDeclaredQty: asScaledQuantity(12_000n),
          dispatchedQty: asScaledQuantity(12_000n),
          previouslyDispatchedQty: asScaledQuantity(0n),
          previouslyReceivedQty: null,
          remainingOpenQty: asScaledQuantity(12_000n),
          cancelledQty: asScaledQuantity(0n),
          undeliveredQty: asScaledQuantity(0n),
          disputedQty: asScaledQuantity(0n),
        }),
        packagingConversion: null,
        declaredBatch: Object.freeze({
          supplierBatchRef: 'LOT-2026-A1',
          linkedCanonicalBatchId: null,
          manufacturingDate: '2026-06-01',
          expiryDate: '2027-06-01',
          declaredRemainingShelfLifeDays: 159,
          temperatureConditionNote: 'Ambient dry',
          isInspectedOrAcceptedBatch: false as const,
          isBatchFefoAuthority: false as const,
        }),
        substitutionRequest: null,
        supportingDocRefs: Object.freeze([]),
      }),
    ]),
    overDispatchPolicy: Object.freeze({
      resolutionState: 'EXPLICIT_CALLER_SUPPLIED' as const,
      allowOverDispatch: false,
      maxOverDispatchBaseQty: asScaledQuantity(0n),
      signOffEvidenceRef: 'owner-pol-1',
    }),
    supplierProfileRef: makeSupplier(),
    supportingDocRefs: Object.freeze([]),
    provenance: makeProv(),
    actorContext: Object.freeze({
      principal: makePrincipal(),
      tenantContext: makeCtx(),
      warehouseAccessGrant: makeGrant(),
    }),
    isGrnOrPhysicalReceipt: false as const,
    isInspectedOrAcceptedStock: false as const,
    isInventoryPosted: false as const,
    ...overrides,
  });
}

function makeGrn(overrides: Partial<GoodsReceiptReceivingRecord> = {}): GoodsReceiptReceivingRecord {
  return Object.freeze({
    goodsReceiptId: asGoodsReceiptId('grn-1'),
    grnNumber: 'GRN-2026-0001',
    receivingSessionId: asReceivingSessionId('sess-1'),
    tenantId: TENANT_A,
    supplierId: SUP_1,
    warehouseId: WH_A1,
    receivingDockRef: 'DOCK-02',
    sourceClassification: 'asn_linked' as const,
    purchaseOrderId: asPurchaseOrderId('po-1'),
    poRevisionId: asPurchaseOrderRevisionId('rev-2'),
    poRevisionNumber: 2,
    poStatus: PurchaseOrderLifecycleStatus.Issued,
    poRevisionStatus: 'active' as const,
    asnId: asAsnId('asn-1'),
    shipmentId: asShipmentId('ship-1'),
    asnStatus: AsnEvidenceLifecycleStatus.Dispatched,
    status: GrnReceivingLifecycleStatus.Received,
    receivedAtIso: '2026-12-26T10:30:00+05:00',
    receivedTimezone: 'Asia/Karachi',
    deliveryDocumentRef: 'DC-SUP-7781',
    amendmentRef: null,
    cancellationReason: null,
    disputeReason: null,
    lines: Object.freeze([
      Object.freeze({
        lineId: asGoodsReceiptLineId('grnl-1'),
        purchaseOrderLineId: asPurchaseOrderLineId('pol-1'),
        asnLineId: 'al-1' as AsnLineId,
        productId: PROD_1,
        supplierSku: 'SUP-SKU-01',
        baseUnitId: UNIT_EA,
        isUnidentifiedProduct: false,
        isSubstitutionProposed: false,
        substitutionApprovalRef: null,
        quantities: Object.freeze({
          poOrderedQty: asScaledQuantity(24_000n),
          poApprovedQty: asScaledQuantity(24_000n),
          asnDeclaredQty: asScaledQuantity(12_000n),
          asnDispatchedQty: asScaledQuantity(12_000n),
          previouslyDispatchedQty: asScaledQuantity(0n),
          previouslyReceivedQty: asScaledQuantity(0n),
          currentReceivedQty: asScaledQuantity(12_000n),
          cumulativeReceivedQty: asScaledQuantity(12_000n),
          shortQty: asScaledQuantity(0n),
          excessQty: asScaledQuantity(0n),
          damagedQty: asScaledQuantity(600n),
          disputedQty: asScaledQuantity(0n),
          pendingInspectionQty: asScaledQuantity(11_400n),
          acceptedQty: asScaledQuantity(0n),
          previouslyPostedQty: null,
        }),
        packagingTrace: Object.freeze({
          enteredUnitId: UNIT_CTN,
          enteredDimension: UnitDimension.Count,
          baseUnitId: UNIT_EA,
          baseDimension: UnitDimension.Count,
          enteredQty: asScaledQuantity(2_000n),
          baseQty: asScaledQuantity(12_000n),
          factor: { numerator: '6', denominator: '1' },
          exactProductRequired: true,
          roundingMode: null,
        }),
        batchEntries: Object.freeze([
          Object.freeze({
            existingCanonicalBatchId: BATCH_1,
            supplierDeclaredBatchRef: 'LOT-2026-A1',
            physicallyObservedBatchRef: 'LOT-2026-A1-OBS',
            supplierDeclaredMfgDate: '2026-06-01',
            physicallyObservedMfgDate: '2026-06-02',
            supplierDeclaredExpiryDate: '2027-06-01',
            physicallyObservedExpiryDate: '2027-05-30',
            supplierDeclaredShelfLifeDays: 159,
            observedQty: asScaledQuantity(12_000n),
            isUnidentifiedBatch: false,
            isDamagedBatch: false,
            isVerifiedBatchRecord: false as const,
            isBatchFefoAuthority: false as const,
          }),
        ]),
        discrepancies: Object.freeze([
          Object.freeze({
            discrepancyId: asReceiptDiscrepancyId('disc-1'),
            goodsReceiptLineId: asGoodsReceiptLineId('grnl-1'),
            source: 'physical_receiving' as const,
            discrepancyType: 'DAMAGED_GOODS' as const,
            quantity: asScaledQuantity(600n),
            notes: 'Crushed outer cartons observed at dock.',
            evidenceRefs: Object.freeze(['photo-ref-01']),
            status: 'open' as const,
            resolutionRef: null,
            decidesQualityAcceptance: false as const,
            decidesSupplierCredit: false as const,
          }),
        ]),
        supportingDocRefs: Object.freeze(['dock-tally-01']),
        lineIdempotencyKey: 'idem-grn1-line1',
      }),
    ]),
    headerDiscrepancies: Object.freeze([]),
    receivingPolicy: Object.freeze({
      resolutionState: 'EXPLICIT_CALLER_SUPPLIED' as const,
      allowUnscheduledReceipt: false,
      allowOverReceipt: false,
      maxOverReceiptBaseQty: asScaledQuantity(0n),
      allowMixedBatchLines: false,
      requireBatchAndExpiry: true,
      signOffEvidenceRef: 'owner-rcv-pol-1',
    }),
    supplierProfileRef: makeSupplier(),
    supportingDocRefs: Object.freeze(['dc-scan-7781']),
    provenance: makeProv(),
    actorContext: Object.freeze({
      principal: makePrincipal(),
      tenantContext: makeCtx(),
      warehouseAccessGrant: makeGrant(),
    }),
    isInspectionCompleted: false as const,
    isQualityAccepted: false as const,
    isInventoryPosted: false as const,
    isSellableStockAvailable: false as const,
    ...overrides,
  });
}

const VALID_BATCH_SCOPE: readonly GrnExistingBatchScopeRef[] = Object.freeze([
  Object.freeze({
    batchId: BATCH_1,
    tenantId: TENANT_A,
    productId: PROD_1,
    warehouseId: WH_A1,
  }),
]);

// ---------------------------------------------------------------------------
// 1. Non-Claims & Valid Partial Physical Receipt
// ---------------------------------------------------------------------------

test('P4.8 enforces non-claims and evaluates valid partial physical receipt with exact rational conversion and separated batch evidence', () => {
  assert.equal(GRN_RECEIVING_CONTRACT_VERSION, 'p4.8.v1');
  assert.equal(GRN_RECEIVING_NON_CLAIMS.isInspectionCompleted, false);
  assert.equal(GRN_RECEIVING_NON_CLAIMS.isQualityAccepted, false);
  assert.equal(GRN_RECEIVING_NON_CLAIMS.isInventoryPosted, false);
  assert.equal(GRN_RECEIVING_NON_CLAIMS.isSellableStockAvailable, false);
  assert.equal(GRN_RECEIVING_NON_CLAIMS.isAutoAcceptancePermitted, false);
  assert.equal(GRN_RECEIVING_NON_CLAIMS.invokesStockLedgerService, false);
  assert.equal(GRN_RECEIVING_NON_CLAIMS.warehousePostingEnabled, false);
  assert.equal(GRN_RECEIVING_NON_CLAIMS.rolePermissionMatrixVerified, false);
  assert.equal(GRN_RECEIVING_NON_CLAIMS.aiAuthorityLevel, AiAuthorityLevel.AdvisoryOnly);

  const res = evaluateGoodsReceiptReceiving(
    makeGrn(),
    makePo(),
    makeAsn(),
    TENANT_A,
    BIZ_DATE,
    VALID_BATCH_SCOPE,
  );
  assert.equal(res.valid, true);
  assert.equal(res.status, 'VALID');
  assert.equal(res.value?.totalCurrentReceivedBaseQty, 12_000n);
  assert.equal(res.value?.totalPendingInspectionBaseQty, 11_400n);
  assert.equal(res.value?.totalDamagedBaseQty, 600n);
  assert.equal(res.value?.discrepancyCount, 1);
  assert.equal(res.value?.receivedBusinessDate, '2026-12-26');
  assert.equal(res.value?.isInspectionCompleted, false);
  assert.equal(res.value?.isQualityAccepted, false);
  assert.equal(res.value?.isInventoryPosted, false);
  assert.equal(res.value?.isSellableStockAvailable, false);
  assert.equal(res.value?.rolePermissionMatrixVerified, false);
  assert.ok(
    res.findings.some((f) => f.code === GrnReceivingErrorCode.MissingAuthoritativePostingEvidence),
  );
});

// ---------------------------------------------------------------------------
// 2. Lifecycle Transitions, Terminal Lock, AI Denial & MW-GAP-10
// ---------------------------------------------------------------------------

test('Rejects invalid GRN lifecycle transitions, terminal exits, self-transitions, AI actors, and missing warehouse grants', () => {
  const ok = validateGrnReceivingLifecycleTransition({
    from: GrnReceivingLifecycleStatus.Draft,
    to: GrnReceivingLifecycleStatus.Receiving,
    providedEvidence: ['receiving_session_ref', 'delivery_document_ref'],
    principal: makePrincipal(),
    tenantContext: makeCtx(),
    targetTenantId: TENANT_A,
    targetWarehouseId: WH_A1,
    warehouseAccessGrant: makeGrant(),
  });
  assert.equal(ok.valid, true);

  const skipped = validateGrnReceivingLifecycleTransition({
    from: GrnReceivingLifecycleStatus.Draft,
    to: GrnReceivingLifecycleStatus.AwaitingInspection,
    providedEvidence: ['received_lines', 'quantity_conservation_proof'],
    principal: makePrincipal(),
    tenantContext: makeCtx(),
    targetTenantId: TENANT_A,
    targetWarehouseId: WH_A1,
    warehouseAccessGrant: makeGrant(),
  });
  assert.equal(skipped.valid, false);
  assert.ok(skipped.findings.some((f) => f.code === GrnReceivingErrorCode.IllegalLifecycleTransition));

  const terminal = validateGrnReceivingLifecycleTransition({
    from: GrnReceivingLifecycleStatus.AwaitingInspection,
    to: GrnReceivingLifecycleStatus.Disputed,
    providedEvidence: ['dispute_reason', 'discrepancy_evidence'],
    principal: makePrincipal(),
    tenantContext: makeCtx(),
    targetTenantId: TENANT_A,
    targetWarehouseId: WH_A1,
    warehouseAccessGrant: makeGrant(),
  });
  assert.equal(terminal.valid, false);
  assert.ok(terminal.findings.some((f) => f.code === GrnReceivingErrorCode.TerminalStateLocked));

  const selfTx = validateGrnReceivingLifecycleTransition({
    from: GrnReceivingLifecycleStatus.Received,
    to: GrnReceivingLifecycleStatus.Received,
    providedEvidence: [],
    principal: makePrincipal(),
    tenantContext: makeCtx(),
    targetTenantId: TENANT_A,
    targetWarehouseId: WH_A1,
    warehouseAccessGrant: makeGrant(),
  });
  assert.equal(selfTx.valid, false);
  assert.ok(selfTx.findings.some((f) => f.code === GrnReceivingErrorCode.SelfTransitionRejected));

  const aiDenied = validateGrnReceivingLifecycleTransition({
    from: GrnReceivingLifecycleStatus.Receiving,
    to: GrnReceivingLifecycleStatus.Received,
    providedEvidence: ['received_lines', 'received_timestamp_tz'],
    principal: makePrincipal({ actorKind: ActorKind.AiAgent }),
    tenantContext: makeCtx(),
    targetTenantId: TENANT_A,
    targetWarehouseId: WH_A1,
    warehouseAccessGrant: null,
  });
  assert.equal(aiDenied.valid, false);
  assert.ok(aiDenied.findings.some((f) => f.code === GrnReceivingErrorCode.AiMutationForbidden));
  assert.ok(aiDenied.findings.some((f) => f.code === GrnReceivingErrorCode.WarehouseAccessUnavailable));
});

// ---------------------------------------------------------------------------
// 3. PO/ASN Linkage, Scope Isolation, UNAVAILABLE_HISTORY & Policy Gates
// ---------------------------------------------------------------------------

test('Enforces PO/ASN/tenant/warehouse scope, rejects auto-acceptance & conservation drift, and returns UNAVAILABLE_HISTORY', () => {
  const baseLine = makeGrn().lines[0];

  // Missing prior receipt history -> UNAVAILABLE_HISTORY (never assumes 0n)
  const noHistReceipt = evaluateGoodsReceiptReceiving(
    makeGrn({
      lines: [
        {
          ...baseLine,
          quantities: {
            ...baseLine.quantities,
            previouslyReceivedQty: null,
            cumulativeReceivedQty: null,
          },
        },
      ],
    }),
    makePo(),
    makeAsn(),
    TENANT_A,
    BIZ_DATE,
    VALID_BATCH_SCOPE,
  );
  assert.equal(noHistReceipt.valid, false);
  assert.equal(noHistReceipt.status, 'UNAVAILABLE_HISTORY');
  assert.ok(
    noHistReceipt.findings.some(
      (f) => f.code === GrnReceivingErrorCode.MissingHistoricalReceiptEvidence,
    ),
  );

  // Missing prior ASN dispatch history -> propagates UNAVAILABLE_HISTORY via P4.7 reuse
  const baseAsnLine = makeAsn().lines[0];
  const noHistAsn = validateGrnLineReconciliationAndHistory(
    makeGrn(),
    makePo(),
    makeAsn({
      lines: [
        {
          ...baseAsnLine,
          quantities: { ...baseAsnLine.quantities, previouslyDispatchedQty: null },
        },
      ],
    }),
  );
  assert.equal(noHistAsn.valid, false);
  assert.equal(noHistAsn.status, 'UNAVAILABLE_HISTORY');
  assert.ok(
    noHistAsn.findings.some(
      (f) => f.code === GrnReceivingErrorCode.MissingHistoricalDispatchEvidence,
    ),
  );

  // Unscheduled receipt with unresolved policy -> UNRESOLVED_POLICY_REQUIRED
  const unschedUnres = evaluateGoodsReceiptReceiving(
    makeGrn({
      sourceClassification: 'unscheduled_receipt',
      purchaseOrderId: null,
      poRevisionId: null,
      poRevisionNumber: null,
      poStatus: null,
      poRevisionStatus: null,
      asnId: null,
      shipmentId: null,
      asnStatus: null,
      lines: [{ ...baseLine, purchaseOrderLineId: null, asnLineId: null }],
      receivingPolicy: {
        resolutionState: 'UNRESOLVED_OWNER_SIGN_OFF_REQUIRED',
        allowUnscheduledReceipt: null,
        allowOverReceipt: null,
        maxOverReceiptBaseQty: null,
        allowMixedBatchLines: null,
        requireBatchAndExpiry: null,
        signOffEvidenceRef: null,
      },
    }),
    null,
    null,
    TENANT_A,
    BIZ_DATE,
    VALID_BATCH_SCOPE,
  );
  assert.equal(unschedUnres.valid, false);
  assert.equal(unschedUnres.status, 'UNRESOLVED_POLICY_REQUIRED');
  assert.ok(
    unschedUnres.findings.some(
      (f) => f.code === GrnReceivingErrorCode.UnscheduledReceiptPolicyUnresolved,
    ),
  );

  // Hostile linkage, scope, auto-acceptance, conservation drift, over-receipt & pack drift
  const hostile = evaluateGoodsReceiptReceiving(
    makeGrn({
      supplierId: SUP_2,
      warehouseId: WH_A2,
      poRevisionId: asPurchaseOrderRevisionId('rev-1'),
      poRevisionNumber: 1,
      poRevisionStatus: 'superseded',
      asnStatus: AsnEvidenceLifecycleStatus.Cancelled,
      isQualityAccepted: true as unknown as false,
      lines: [
        {
          ...baseLine,
          isSubstitutionProposed: true,
          substitutionApprovalRef: null,
          quantities: {
            ...baseLine.quantities,
            previouslyReceivedQty: asScaledQuantity(18_000n),
            currentReceivedQty: asScaledQuantity(12_000n),
            cumulativeReceivedQty: asScaledQuantity(30_000n),
            pendingInspectionQty: asScaledQuantity(10_000n),
            damagedQty: asScaledQuantity(0n),
            disputedQty: asScaledQuantity(0n),
            acceptedQty: asScaledQuantity(2_000n),
          },
          packagingTrace: {
            enteredUnitId: UNIT_CTN,
            enteredDimension: UnitDimension.Count,
            baseUnitId: UNIT_EA,
            baseDimension: UnitDimension.Count,
            enteredQty: asScaledQuantity(1_000n),
            baseQty: asScaledQuantity(333n),
            factor: { numerator: '1', denominator: '3' },
            exactProductRequired: true,
            roundingMode: null,
          },
        },
      ],
    }),
    makePo(),
    makeAsn({ status: AsnEvidenceLifecycleStatus.Cancelled }),
    TENANT_B,
    BIZ_DATE,
    VALID_BATCH_SCOPE,
  );
  assert.equal(hostile.valid, false);
  assert.ok(hostile.findings.some((f) => f.code === GrnReceivingErrorCode.ClaimedVerificationForbidden));
  assert.ok(hostile.findings.some((f) => f.code === GrnReceivingErrorCode.TenantMismatch));
  assert.ok(hostile.findings.some((f) => f.code === GrnReceivingErrorCode.WarehouseMismatch));
  assert.ok(hostile.findings.some((f) => f.code === GrnReceivingErrorCode.SupplierMismatch));
  assert.ok(hostile.findings.some((f) => f.code === GrnReceivingErrorCode.PoRevisionMismatch));
  assert.ok(hostile.findings.some((f) => f.code === GrnReceivingErrorCode.PoRevisionSupersededOrCancelled));
  assert.ok(hostile.findings.some((f) => f.code === GrnReceivingErrorCode.AsnCancelledOrInvalid));
  assert.ok(hostile.findings.some((f) => f.code === GrnReceivingErrorCode.UnapprovedSubstitution));
  assert.ok(hostile.findings.some((f) => f.code === GrnReceivingErrorCode.AutoAcceptanceForbidden));
  assert.ok(hostile.findings.some((f) => f.code === GrnReceivingErrorCode.QuantityConservationFailed));
  assert.ok(hostile.findings.some((f) => f.code === GrnReceivingErrorCode.OverReceiptRejected));
  assert.ok(hostile.findings.some((f) => f.code === GrnReceivingErrorCode.UomRoundingDrift));
});

// ---------------------------------------------------------------------------
// 4. Batch Scope, Inverted Dates, Mixed-Batch Policy & Discrepancy Boundaries
// ---------------------------------------------------------------------------

test('Rejects batch scope mismatch, inverted dates, mixed-batch policy violation, verified claims, and invalid discrepancies', () => {
  const baseLine = makeGrn().lines[0];
  const baseBatch = baseLine.batchEntries[0];

  const badBatchRes = validateGrnBatchAndExpiryEvidence(
    makeGrn({
      lines: [
        {
          ...baseLine,
          batchEntries: [
            {
              ...baseBatch,
              existingCanonicalBatchId: BATCH_1,
              physicallyObservedMfgDate: '2028-01-01',
              physicallyObservedExpiryDate: '2027-01-01',
              isVerifiedBatchRecord: true as unknown as false,
            },
            {
              ...baseBatch,
              existingCanonicalBatchId: null,
              physicallyObservedBatchRef: 'LOT-SECOND',
            },
          ],
        },
      ],
    }),
    [
      {
        batchId: BATCH_1,
        tenantId: TENANT_A,
        productId: PROD_2,
        warehouseId: WH_A2,
      },
    ],
  );
  assert.equal(badBatchRes.valid, false);
  assert.ok(badBatchRes.findings.some((f) => f.code === GrnReceivingErrorCode.MixedBatchPolicyRejected));
  assert.ok(badBatchRes.findings.some((f) => f.code === GrnReceivingErrorCode.ClaimedVerificationForbidden));
  assert.ok(badBatchRes.findings.some((f) => f.code === GrnReceivingErrorCode.InvalidExpiryOrMfgDate));
  assert.ok(badBatchRes.findings.some((f) => f.code === GrnReceivingErrorCode.BatchScopeMismatch));

  const badDisc = validateGrnDiscrepancies([
    {
      discrepancyId: asReceiptDiscrepancyId('disc-bad'),
      goodsReceiptLineId: asGoodsReceiptLineId('grnl-1'),
      source: 'physical_receiving',
      discrepancyType: 'UNAPPROVED_SUBSTITUTION',
      quantity: asScaledQuantity(100n),
      notes: '   ',
      evidenceRefs: [],
      status: 'open',
      resolutionRef: null,
      decidesQualityAcceptance: true as unknown as false,
      decidesSupplierCredit: false,
    },
  ]);
  assert.equal(badDisc.valid, false);
  assert.ok(badDisc.findings.some((f) => f.code === GrnReceivingErrorCode.ClaimedVerificationForbidden));
  assert.ok(badDisc.findings.some((f) => f.code === GrnReceivingErrorCode.InvalidDiscrepancyRecord));
});

// ---------------------------------------------------------------------------
// 5. Duplicate/Replay, Amendments, Bad Timestamp/TZ, PII, __proto__ & Determinism
// ---------------------------------------------------------------------------

test('Rejects duplicate/replay receipts, unauthorized amendments, bad timestamps/timezone, PII, __proto__ pollution & guarantees determinism', () => {
  const base = makeGrn();
  const baseLine = base.lines[0];

  const badTs = evaluateGoodsReceiptReceiving(
    makeGrn({
      receivedAtIso: '2026-12-26 10:30:00',
      receivedTimezone: 'Mars/Olympus_Mons',
    }),
    makePo(),
    makeAsn(),
    TENANT_A,
    BIZ_DATE,
    VALID_BATCH_SCOPE,
  );
  assert.equal(badTs.valid, false);
  assert.ok(badTs.findings.some((f) => f.code === GrnReceivingErrorCode.InvalidTimestampOrTimezone));

  const dupRes = validateNoDuplicateOrReplayReceipts([
    base,
    base,
    makeGrn({
      goodsReceiptId: asGoodsReceiptId('grn-2'),
      grnNumber: 'GRN-2026-0002',
      supplierId: SUP_2,
      lines: [
        baseLine,
        { ...baseLine },
      ],
      amendmentRef: {
        amendmentId: asReceiptAmendmentId('amend-1'),
        previousGoodsReceiptId: asGoodsReceiptId('grn-1'),
        reason: '',
        amendedBy: 'actor-recv-1',
        amendedAtIso: '2026-12-26T12:00:00Z',
        approvalRef: asApprovalId('app-1'),
      },
    }),
  ]);
  assert.equal(dupRes.valid, false);
  assert.ok(dupRes.findings.some((f) => f.code === GrnReceivingErrorCode.DuplicateReceiptId));
  assert.ok(dupRes.findings.some((f) => f.code === GrnReceivingErrorCode.DuplicateGrnNumber));
  assert.ok(dupRes.findings.some((f) => f.code === GrnReceivingErrorCode.ReplayDetected));
  assert.ok(dupRes.findings.some((f) => f.code === GrnReceivingErrorCode.DuplicateLineId));
  assert.ok(dupRes.findings.some((f) => f.code === GrnReceivingErrorCode.DuplicateIdempotencyKey));
  assert.ok(dupRes.findings.some((f) => f.code === GrnReceivingErrorCode.UnauthorizedAmendment));

  const withPii = { ...makeGrn(), cnic: '12345-1234567-1' } as unknown as GoodsReceiptReceivingRecord;
  const piiRes = evaluateGoodsReceiptReceiving(withPii, makePo(), makeAsn(), TENANT_A, BIZ_DATE, VALID_BATCH_SCOPE);
  assert.equal(piiRes.valid, false);
  assert.ok(piiRes.findings.some((f) => f.code === GrnReceivingErrorCode.DisallowedPiiField));

  const polluted = { ...makeGrn() };
  Object.defineProperty(polluted, '__proto__', { value: { polluted: true }, enumerable: true, configurable: true });
  const polRes = evaluateGoodsReceiptReceiving(polluted, makePo(), makeAsn(), TENANT_A, BIZ_DATE, VALID_BATCH_SCOPE);
  assert.equal(polRes.valid, false);
  assert.ok(polRes.findings.some((f) => f.code === GrnReceivingErrorCode.PrototypePollutionKey));

  const frozen = makeGrn();
  const s1 = serializeGrnReceivingDeterministically(
    evaluateGoodsReceiptReceiving(frozen, makePo(), makeAsn(), TENANT_A, BIZ_DATE, VALID_BATCH_SCOPE),
  );
  const s2 = serializeGrnReceivingDeterministically(
    evaluateGoodsReceiptReceiving(frozen, makePo(), makeAsn(), TENANT_A, BIZ_DATE, VALID_BATCH_SCOPE),
  );
  assert.equal(s1, s2);
  assert.equal(Object.isFrozen(frozen), true);
});
