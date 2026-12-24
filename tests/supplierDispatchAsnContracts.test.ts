/**
 * DISTROVA — P4.7 Adversarial Test Suite
 * Pure Supplier Dispatch Advice (ASN), Shipment Evidence & Delivery
 * Commitment Contracts (`p4.7.v1`).
 *
 * NOTE: Pure, deterministic, in-memory contract tests ONLY.
 * Does NOT prove live carrier integration, GPS tracking, durable replay
 * protection, database uniqueness, or physical delivery verification.
 */

import assert from 'node:assert/strict';
import test from 'node:test';

import { asProductId, type CategoryId, type SupplierId } from '../src/shared/catalogue.ts';
import { asUnitId, UnitDimension } from '../src/shared/catalogueTaxonomy.ts';
import { AiAuthorityLevel } from '../src/shared/constants.ts';
import {
  CostEvidenceAvailabilityState,
  type NeutralExactDecimalRate,
} from '../src/shared/costEvidenceContracts.ts';
import { paisaFromInteger } from '../src/shared/money.ts';
import {
  PROCUREMENT_PERMISSIONS,
  PurchaseOrderLifecycleStatus,
  asApprovalId,
  asAsnId,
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
  ASN_EVIDENCE_CONTRACT_VERSION,
  ASN_EVIDENCE_NON_CLAIMS,
  AsnEvidenceErrorCode,
  AsnEvidenceLifecycleStatus,
  asAsnAmendmentId,
  asShipmentId,
  type SupplierDispatchAsnRecord,
} from '../src/shared/supplierDispatchAsnContracts.ts';
import {
  evaluateSupplierDispatchAsn,
  serializeAsnDeterministically,
  validateAsnLifecycleTransition,
  validateNoDuplicateOrReplayAsns,
} from '../src/shared/supplierDispatchAsnValidators.ts';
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
    sourceSystem: 'supplier_portal_snapshot',
    sourceRefId: 'asn-snap-001',
    suppliedAt: '2026-12-24T08:00:00Z',
    suppliedBy: 'actor-ops-1',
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
    principalId: 'actor-ops-1',
    allowedWarehouseIds: Object.freeze(whIds),
    source: 'auth_token_claim',
  }) as unknown as WarehouseAccessGrant;
}

function makePrincipal(overrides: Partial<AuthPrincipal> = {}): AuthPrincipal {
  return Object.freeze({
    actorId: 'actor-ops-1',
    actorKind: ActorKind.HumanUser,
    tenantId: TENANT_A,
    roleIds: Object.freeze(['manager']),
    permissions: Object.freeze([PROCUREMENT_PERMISSIONS.ASN_WRITE, PROCUREMENT_PERMISSIONS.GRN_RECEIVE]),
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
      revisedEta: Object.freeze({
        originalExpectedArrivalWindow: Object.freeze({ validFrom: '2026-12-26', validUntil: '2026-12-27' }),
        revisedExpectedArrivalWindow: Object.freeze({ validFrom: '2026-12-28', validUntil: '2026-12-29' }),
        delayReasonCode: 'WEATHER_DELAY',
        reportedAtIso: '2026-12-24T11:00:00+05:00',
        reportedTimezone: 'Asia/Karachi',
        isLiveEta: false as const,
      }),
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
        packagingConversion: Object.freeze({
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

// ---------------------------------------------------------------------------
// 1. Non-Claims, Baseline Partial Dispatch & Delayed Revised ETA
// ---------------------------------------------------------------------------

test('P4.7 enforces non-claims and evaluates valid partial dispatch with exact rational conversion and delayed ETA', () => {
  assert.equal(ASN_EVIDENCE_CONTRACT_VERSION, 'p4.7.v1');
  assert.equal(ASN_EVIDENCE_NON_CLAIMS.isGrnOrPhysicalReceipt, false);
  assert.equal(ASN_EVIDENCE_NON_CLAIMS.isInspectedOrAcceptedStock, false);
  assert.equal(ASN_EVIDENCE_NON_CLAIMS.isInventoryPosted, false);
  assert.equal(ASN_EVIDENCE_NON_CLAIMS.isCarrierVerified, false);
  assert.equal(ASN_EVIDENCE_NON_CLAIMS.isGpsTracked, false);
  assert.equal(ASN_EVIDENCE_NON_CLAIMS.isLiveEta, false);
  assert.equal(ASN_EVIDENCE_NON_CLAIMS.isConfirmedPhysicalDelivery, false);
  assert.equal(ASN_EVIDENCE_NON_CLAIMS.rolePermissionMatrixVerified, false);
  assert.equal(ASN_EVIDENCE_NON_CLAIMS.aiAuthorityLevel, AiAuthorityLevel.AdvisoryOnly);

  const res = evaluateSupplierDispatchAsn(makeAsn(), makePo(), TENANT_A, BIZ_DATE);
  assert.equal(res.valid, true);
  assert.equal(res.value?.totalDispatchedBaseQty, 12_000n);
  assert.equal(res.value?.totalRemainingOpenBaseQty, 12_000n);
  assert.equal(res.value?.dispatchBusinessDate, '2026-12-24');
  assert.equal(res.value?.hasDelayedRevisedEta, true);
  assert.equal(res.value?.isGrnOrPhysicalReceipt, false);
  assert.ok(res.findings.some((f) => f.code === AsnEvidenceErrorCode.MissingAuthoritativeReceiptEvidence));
});

// ---------------------------------------------------------------------------
// 2. Lifecycle Transitions, Terminal Lock, AI Denial & MW-GAP-10
// ---------------------------------------------------------------------------

test('Rejects invalid ASN lifecycle transitions, terminal exits, AI actors, and missing warehouse grants', () => {
  // Valid transition: draft -> submitted
  const ok = validateAsnLifecycleTransition({
    from: AsnEvidenceLifecycleStatus.Draft,
    to: AsnEvidenceLifecycleStatus.Submitted,
    providedEvidence: ['po_revision_ref', 'asn_lines', 'shipment_evidence'],
    principal: makePrincipal(),
    tenantContext: makeCtx(),
    targetTenantId: TENANT_A,
    targetWarehouseId: WH_A1,
    warehouseAccessGrant: makeGrant(),
  });
  assert.equal(ok.valid, true);

  // Skipped edge: draft -> delivered
  const skipped = validateAsnLifecycleTransition({
    from: AsnEvidenceLifecycleStatus.Draft,
    to: AsnEvidenceLifecycleStatus.Delivered,
    providedEvidence: ['delivery_evidence_ref'],
    principal: makePrincipal(),
    tenantContext: makeCtx(),
    targetTenantId: TENANT_A,
    targetWarehouseId: WH_A1,
    warehouseAccessGrant: makeGrant(),
  });
  assert.equal(skipped.valid, false);
  assert.ok(skipped.findings.some((f) => f.code === AsnEvidenceErrorCode.IllegalLifecycleTransition));

  // Terminal locked: delivered -> disputed
  const term = validateAsnLifecycleTransition({
    from: AsnEvidenceLifecycleStatus.Delivered,
    to: AsnEvidenceLifecycleStatus.Disputed,
    providedEvidence: ['dispute_reason', 'evidence_ref'],
    principal: makePrincipal(),
    tenantContext: makeCtx(),
    targetTenantId: TENANT_A,
    targetWarehouseId: WH_A1,
    warehouseAccessGrant: makeGrant(),
  });
  assert.equal(term.valid, false);
  assert.ok(term.findings.some((f) => f.code === AsnEvidenceErrorCode.TerminalStateLocked));

  // AI denied & missing warehouse grant fails closed
  const ai = validateAsnLifecycleTransition({
    from: AsnEvidenceLifecycleStatus.Submitted,
    to: AsnEvidenceLifecycleStatus.Confirmed,
    providedEvidence: ['po_revision_ref', 'acknowledgement_ref'],
    principal: makePrincipal({ actorKind: ActorKind.AiAgent }),
    tenantContext: makeCtx(),
    targetTenantId: TENANT_A,
    targetWarehouseId: WH_A1,
    warehouseAccessGrant: null,
  });
  assert.equal(ai.valid, false);
  assert.ok(ai.findings.some((f) => f.code === AsnEvidenceErrorCode.AiMutationForbidden));
  assert.ok(ai.findings.some((f) => f.code === AsnEvidenceErrorCode.WarehouseAccessUnavailable));
});

// ---------------------------------------------------------------------------
// 3. Wrong PO / Superseded Revision / Missing History / Over-Dispatch / Pack Drift
// ---------------------------------------------------------------------------

test('Rejects wrong PO, superseded revision, supplier spoofing, over-dispatch, pack drift & returns UNAVAILABLE_HISTORY when prior dispatch missing', () => {
  // Missing historical dispatch -> UNAVAILABLE_HISTORY
  const baseLine = makeAsn().lines[0];
  const noHist = evaluateSupplierDispatchAsn(
    makeAsn({
      lines: [{ ...baseLine, quantities: { ...baseLine.quantities, previouslyDispatchedQty: null } }],
    }),
    makePo(),
    TENANT_A,
    BIZ_DATE,
  );
  assert.equal(noHist.valid, false);
  assert.equal(noHist.status, 'UNAVAILABLE_HISTORY');
  assert.ok(noHist.findings.some((f) => f.code === AsnEvidenceErrorCode.MissingHistoricalDispatchEvidence));

  // Wrong PO, superseded rev, supplier spoof, over-dispatch, fractional pack drift, bad batch/substitution
  const hostile = evaluateSupplierDispatchAsn(
    makeAsn({
      supplierId: SUP_2,
      warehouseId: WH_A2,
      poRevisionId: asPurchaseOrderRevisionId('rev-1'),
      poRevisionNumber: 1,
      poRevisionStatus: 'superseded',
      lines: [
        {
          ...baseLine,
          quantities: {
            ...baseLine.quantities,
            previouslyDispatchedQty: asScaledQuantity(18_000n),
            asnDeclaredQty: asScaledQuantity(12_000n),
            dispatchedQty: asScaledQuantity(12_000n),
            remainingOpenQty: asScaledQuantity(0n),
          },
          packagingConversion: {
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
          declaredBatch: {
            supplierBatchRef: ' bad-edge-ws ',
            linkedCanonicalBatchId: null,
            manufacturingDate: '2027-06-01',
            expiryDate: '2026-06-01',
            declaredRemainingShelfLifeDays: 99,
            temperatureConditionNote: null,
            isInspectedOrAcceptedBatch: true as unknown as false,
            isBatchFefoAuthority: false,
          },
          substitutionRequest: {
            originalProductId: PROD_1,
            proposedSubstituteProductId: PROD_2,
            reason: 'Out of stock',
            approvalRef: null,
            isAuthorizedSubstitution: false,
          },
        },
      ],
    }),
    makePo(),
    TENANT_B,
    BIZ_DATE,
  );
  assert.equal(hostile.valid, false);
  assert.ok(hostile.findings.some((f) => f.code === AsnEvidenceErrorCode.PoRevisionMismatch));
  assert.ok(hostile.findings.some((f) => f.code === AsnEvidenceErrorCode.PoRevisionSupersededOrCancelled));
  assert.ok(hostile.findings.some((f) => f.code === AsnEvidenceErrorCode.SupplierSpoofingSuspected));
  assert.ok(hostile.findings.some((f) => f.code === AsnEvidenceErrorCode.TenantMismatch));
  assert.ok(hostile.findings.some((f) => f.code === AsnEvidenceErrorCode.WarehouseMismatch));
  assert.ok(hostile.findings.some((f) => f.code === AsnEvidenceErrorCode.OverDispatchRejected));
  assert.ok(hostile.findings.some((f) => f.code === AsnEvidenceErrorCode.UomRoundingDrift));
  assert.ok(hostile.findings.some((f) => f.code === AsnEvidenceErrorCode.InvalidBatchDeclaration));
  assert.ok(hostile.findings.some((f) => f.code === AsnEvidenceErrorCode.InvalidExpiryDateDeclaration));
  assert.ok(hostile.findings.some((f) => f.code === AsnEvidenceErrorCode.ClaimedBatchAuthorityForbidden));
  assert.ok(hostile.findings.some((f) => f.code === AsnEvidenceErrorCode.UnauthorizedSubstitutionRequest));
});

// ---------------------------------------------------------------------------
// 4. Invalid Timezone/Delivery Window, Replay, Shipment Reuse, Amendment, PII, Proto & Determinism
// ---------------------------------------------------------------------------

test('Rejects bad timezone/timestamps, replay, shipment reuse across POs, unauthorized amendment, PII, prototype pollution & ensures determinism', () => {
  const base = makeAsn();
  const badTs = evaluateSupplierDispatchAsn(
    makeAsn({
      shipment: {
        ...base.shipment,
        dispatchedAtIso: '2026-12-24 09:00:00',
        dispatchTimezone: 'Mars/Olympus_Mons',
        expectedArrivalWindow: { validFrom: '2026-12-20', validUntil: '2026-12-19' },
      },
    }),
    makePo(),
    TENANT_A,
    BIZ_DATE,
  );
  assert.equal(badTs.valid, false);
  assert.ok(badTs.findings.some((f) => f.code === AsnEvidenceErrorCode.InvalidTimestampOrTimezone));
  assert.ok(badTs.findings.some((f) => f.code === AsnEvidenceErrorCode.InvalidDeliveryWindow));

  // Duplicate ASN, replay, shipment reused across POs, unauthorized amendment
  const dupRes = validateNoDuplicateOrReplayAsns([
    base,
    base,
    makeAsn({
      asnId: asAsnId('asn-2'),
      purchaseOrderId: asPurchaseOrderId('po-999'),
      amendmentRef: {
        amendmentId: asAsnAmendmentId('am-1'),
        previousAsnId: asAsnId('asn-1'),
        reason: '',
        authorizedBy: 'actor-ops-1',
        amendedAtIso: '2026-12-24T12:00:00Z',
        approvalRef: asApprovalId('app-1'),
      },
    }),
  ]);
  assert.equal(dupRes.valid, false);
  assert.ok(dupRes.findings.some((f) => f.code === AsnEvidenceErrorCode.DuplicateAsnId));
  assert.ok(dupRes.findings.some((f) => f.code === AsnEvidenceErrorCode.DuplicateDispatchRef));
  assert.ok(dupRes.findings.some((f) => f.code === AsnEvidenceErrorCode.ReplayDetected));
  assert.ok(dupRes.findings.some((f) => f.code === AsnEvidenceErrorCode.ShipmentReusedAcrossPos));
  assert.ok(dupRes.findings.some((f) => f.code === AsnEvidenceErrorCode.UnauthorizedAmendment));

  // Disallowed PII & prototype pollution
  const withPii = { ...makeAsn(), cnic: '12345-1234567-1' } as unknown as SupplierDispatchAsnRecord;
  const piiRes = evaluateSupplierDispatchAsn(withPii, makePo(), TENANT_A, BIZ_DATE);
  assert.equal(piiRes.valid, false);
  assert.ok(piiRes.findings.some((f) => f.code === AsnEvidenceErrorCode.DisallowedPiiField));

  const polluted = { ...makeAsn() };
  Object.defineProperty(polluted, '__proto__', { value: { x: 1 }, enumerable: true, configurable: true });
  const polRes = evaluateSupplierDispatchAsn(polluted, makePo(), TENANT_A, BIZ_DATE);
  assert.equal(polRes.valid, false);
  assert.ok(polRes.findings.some((f) => f.code === AsnEvidenceErrorCode.PrototypePollutionKey));

  // Determinism & immutability
  const frozen = makeAsn();
  const s1 = serializeAsnDeterministically(evaluateSupplierDispatchAsn(frozen, makePo(), TENANT_A, BIZ_DATE));
  const s2 = serializeAsnDeterministically(evaluateSupplierDispatchAsn(frozen, makePo(), TENANT_A, BIZ_DATE));
  assert.equal(s1, s2);
  assert.equal(Object.isFrozen(frozen), true);
});
