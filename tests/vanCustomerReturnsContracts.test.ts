/**
 * P9.13 — Adversarial Test Suite for Customer Returns & Reverse Logistics Integration.
 *
 * Pure, deterministic tests using Node's built-in test runner (`node:test`).
 * Covers every §7 P9.13 adversarial requirement with synthetic fixtures only.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';

import type { BatchId } from '../src/shared/batchInventory.ts';
import type { ProductId } from '../src/shared/catalogue.ts';
import type { UnitDimension, UnitId } from '../src/shared/catalogueTaxonomy.ts';
import { AiAuthorityLevel, DomainId, QUANTITY_SCALE } from '../src/shared/constants.ts';
import {
  asDriverReturnDeclarationId,
  asWarehouseReturnHandoverId,
  DELIVERY_LOCK_SUB_TIER,
  type DeliveryAttemptId,
  type DeliveryOfflineOpId,
  type DeliveryTripId,
  type DeliveryTripStopId,
} from '../src/shared/deliveryContracts.ts';
import type { InventoryTransactionId } from '../src/shared/inventory.ts';
import type { OutletId } from '../src/shared/outletIdentityContracts.ts';
import type { CustomerId, PartyId } from '../src/shared/partyIdentityContracts.ts';
import type { ScaledQuantity } from '../src/shared/quantity.ts';
import type {
  CreditNoteId,
  InvoiceId,
  SalesOrderId,
  SalesOrderLineId,
  SalesReturnId,
} from '../src/shared/salesOrderContracts.ts';
import { ActorKind, type ActorId, type TenantId } from '../src/shared/security.ts';
import {
  asVanCustomerReturnEvidenceRefId,
  asVanCustomerReturnId,
  asVanCustomerReturnLineId,
  asVanCustomerReturnOpId,
  CUSTOMER_RETURN_TERMINAL_STATUSES,
  MAX_SAFE_RETURN_SCALED_QUANTITY,
  VAN_CUSTOMER_RETURNS_NON_CLAIMS,
  VAN_CUSTOMER_RETURNS_PRESERVED_LOCK_SUB_TIER,
  VAN_CUSTOMER_RETURNS_PROPOSED_LOCK_SUB_TIER,
  VAN_CUSTOMER_RETURNS_QUANTITY_SCALE,
  VAN_CUSTOMER_RETURNS_VERSION,
  VanCustomerReturnsErrorCode,
  type TransitionCustomerReturnRequest,
  type VanCustomerReturnRecord,
} from '../src/shared/vanCustomerReturnsContracts.ts';
import {
  assertCustomerReturnsAuthorityAvailable,
  evaluateVanCustomerReturn,
  validateCustomerReturnTransition,
  type CustomerReturnsValidationContext,
} from '../src/shared/vanCustomerReturnsValidators.ts';
import type { VanDeliveryConfirmationId } from '../src/shared/vanDeliveryConfirmationContracts.ts';
import {
  asVanReturnRequestId,
  VAN_SALES_LOCK_SUB_TIER_PROPOSED,
  type CustomerVisitId,
  type VanTripId,
} from '../src/shared/vanSalesContracts.ts';
import type {
  ReturnInspectionId,
  WarehouseReturnSessionId,
} from '../src/shared/warehouseReturnContracts.ts';

// Test-only branded casts (zero changes to upstream authority modules)
const asTenantId = (v: string): TenantId => v as TenantId;
const asActorId = (v: string): ActorId => v as ActorId;
const asPartyId = (v: string): PartyId => v as PartyId;
const asCustomerId = (v: string): CustomerId => v as CustomerId;
const asOutletId = (v: string): OutletId => v as OutletId;
const asProductId = (v: string): ProductId => v as ProductId;
const asUnitId = (v: string): UnitId => v as UnitId;
const asBatchId = (v: string): BatchId => v as BatchId;
const asSalesOrderId = (v: string): SalesOrderId => v as SalesOrderId;
const asSalesOrderLineId = (v: string): SalesOrderLineId => v as SalesOrderLineId;
const asInvoiceId = (v: string): InvoiceId => v as InvoiceId;
const asSalesReturnId = (v: string): SalesReturnId => v as SalesReturnId;
const asCreditNoteId = (v: string): CreditNoteId => v as CreditNoteId;
const asInventoryTxId = (v: string): InventoryTransactionId => v as InventoryTransactionId;
const asP7SessionId = (v: string): WarehouseReturnSessionId => v as WarehouseReturnSessionId;
const asP7InspectionId = (v: string): ReturnInspectionId => v as ReturnInspectionId;
const asVanTripId = (v: string): VanTripId => v as VanTripId;
const asCustomerVisitId = (v: string): CustomerVisitId => v as CustomerVisitId;
const asDeliveryConfirmationId = (v: string): VanDeliveryConfirmationId =>
  v as VanDeliveryConfirmationId;
const asDeliveryTripId = (v: string): DeliveryTripId => v as DeliveryTripId;
const asDeliveryTripStopId = (v: string): DeliveryTripStopId => v as DeliveryTripStopId;
const asDeliveryAttemptId = (v: string): DeliveryAttemptId => v as DeliveryAttemptId;
const asDeliveryOfflineOpId = (v: string): DeliveryOfflineOpId => v as DeliveryOfflineOpId;
const q = (n: bigint): ScaledQuantity => n as ScaledQuantity;

const DIGEST_A = 'a'.repeat(64);
const DIGEST_B = 'b'.repeat(64);
const DIGEST_C = 'c'.repeat(64);
const DIGEST_D = 'd'.repeat(64);
const TENANT = 'tenant-alpha';
const OTHER_TENANT = 'tenant-beta';

function deepFreeze<T>(obj: T): T {
  if (obj === null || typeof obj !== 'object') return obj;
  Object.freeze(obj);
  for (const key of Object.getOwnPropertyNames(obj)) {
    const val = (obj as Record<string, unknown>)[key];
    if (val !== null && typeof val === 'object' && !Object.isFrozen(val)) {
      deepFreeze(val);
    }
  }
  return obj;
}

function baseCtx(
  overrides: Partial<CustomerReturnsValidationContext> = {},
): CustomerReturnsValidationContext {
  return {
    expectedTenantId: TENANT,
    expectedSalesOrderId: 'so-1001',
    expectedOrderLineIds: new Set(['sol-1']),
    expectedDeliveryTripId: 'dtrip-1001',
    expectedDeliveryTripStopId: 'dstop-1001',
    expectedDeliveryAttemptId: 'datt-1001',
    currentAsOfUtc: '2026-12-28T10:30:00Z',
    currentBusinessDateIso: '2026-12-28',
    maxEvidenceAgeMinutes: 120,
    maxEligibilitySnapshotAgeMinutes: 60,
    requireEligibilitySnapshot: true,
    requireDriverDeclaration: true,
    requireBatchAndExpiry: true,
    authorities: {
      p8DeliveryAuthority: 'available',
      p7WarehouseAuthority: 'available',
      p3StockAuthority: 'available',
      p6CommercialAuthority: 'available',
      p5IdentityAuthority: 'available',
      evidenceStorageAuthority: 'available',
      persistenceAuthority: 'available',
    },
    ...overrides,
  };
}

function baseReturn(overrides: Partial<VanCustomerReturnRecord> = {}): VanCustomerReturnRecord {
  return {
    contractVersion: VAN_CUSTOMER_RETURNS_VERSION,
    returnId: asVanCustomerReturnId('vcr-1001'),
    legacyVanReturnRequestIdRef: asVanReturnRequestId('vrr-1001'),
    operationId: asVanCustomerReturnOpId('vcr-op-1'),
    submissionDigestSha256: DIGEST_A,
    tenantId: asTenantId(TENANT),
    vanTripId: asVanTripId('vtrip-1001'),
    customerVisitId: asCustomerVisitId('visit-1001'),
    salesOrderId: asSalesOrderId('so-1001'),
    invoiceId: asInvoiceId('inv-1001'),
    deliveryConfirmationIdRef: asDeliveryConfirmationId('vdc-1001'),
    deliveryTripIdRef: asDeliveryTripId('dtrip-1001'),
    deliveryTripStopIdRef: asDeliveryTripStopId('dstop-1001'),
    deliveryAttemptIdRef: asDeliveryAttemptId('datt-1001'),
    driverReturnDeclarationIdRef: asDriverReturnDeclarationId('drd-1001'),
    warehouseReturnHandoverIdRef: asWarehouseReturnHandoverId('wrh-1001'),
    partyId: asPartyId('party-1001'),
    customerId: asCustomerId('cust-1001'),
    outletId: asOutletId('outlet-1001'),
    returnKind: 'full',
    status: 'DECLARED',
    statusReason: 'Customer returned unopened cartons from order',
    supersedesReturnId: null,
    customerRequest: {
      layer: 'customer_return_request',
      customerActorId: asActorId('cust-rep-01'),
      partyId: asPartyId('party-1001'),
      customerId: asCustomerId('cust-1001'),
      outletId: asOutletId('outlet-1001'),
      customerVerificationState: 'verified_p5_ref',
      requestedAtUtc: '2026-12-28T10:00:00Z',
      explanation: 'Excess quantity ordered by shop',
      isDriverDeclaration: false,
      isWarehouseInspection: false,
      isAuthoritativeStockReceipt: false,
      isCommercialApproval: false,
    },
    driverDeclaration: {
      layer: 'driver_collected_goods',
      driverActorId: asActorId('driver-01'),
      actorKind: ActorKind.HumanUser,
      collectedAtUtc: '2026-12-28T10:05:00Z',
      note: 'Picked up 10 sealed cases for warehouse inspection',
      isCustomerAcknowledgement: false,
      isWarehouseInspection: false,
      isAuthoritativeStockReceipt: false,
      isCommercialApproval: false,
    },
    evidenceRefs: [
      {
        layer: 'physical_goods_evidence',
        evidenceRefId: asVanCustomerReturnEvidenceRefId('ev-1'),
        tenantId: asTenantId(TENANT),
        returnId: asVanCustomerReturnId('vcr-1001'),
        kind: 'photo',
        digestSha256: DIGEST_B,
        provenanceSource: 'mobile-client-ref',
        capturedByActorId: asActorId('driver-01'),
        capturedAtUtc: '2026-12-28T10:05:00Z',
        validUntilUtc: '2026-12-29T10:05:00Z',
        storageAvailability: 'unverified',
        supersededByEvidenceRefId: null,
        isLiveStorageVerified: false,
        isWarehouseInspection: false,
        isAuthoritativeStockReceipt: false,
      },
    ],
    warehouseInspectionNonClaim: {
      layer: 'warehouse_inspection_non_claim',
      inspectionState: 'not_inspected_in_p9',
      p7ReturnSessionIdRef: null,
      p7InspectionIdRef: null,
      isWarehouseVerified: false,
    },
    stockReceiptNonClaim: {
      layer: 'stock_receipt_non_claim',
      receiptState: 'not_posted_in_p9',
      inventoryTransactionIdRef: null,
      increasesWarehouseStock: false,
      increasesVehicleStock: false,
      makesStockAvailable: false,
    },
    commercialAdjustmentNonClaim: {
      layer: 'commercial_adjustment_non_claim',
      decisionState: 'not_decided_in_p9',
      p6SalesReturnIdRef: null,
      p6CreditNoteIdRef: null,
      issuesCreditNote: false,
      authorizesRefund: false,
      modifiesCustomerKhata: false,
      reversesInvoice: false,
    },
    offlineReplay: {
      offlineOpId: null,
      syncState: 'online_declaration',
      attemptNumber: 1,
      payloadDigestSha256: DIGEST_A,
      recordedOfflineAtUtc: null,
      replayedAtUtc: null,
      isDurableQueueVerified: false,
    },
    lines: [
      {
        lineId: asVanCustomerReturnLineId('vcrl-1'),
        tenantId: asTenantId(TENANT),
        salesOrderId: asSalesOrderId('so-1001'),
        salesOrderLineId: asSalesOrderLineId('sol-1'),
        productId: asProductId('prod-101'),
        unitId: asUnitId('unit-case'),
        unitDimension: 'count' as UnitDimension,
        batchTracked: true,
        batchId: asBatchId('batch-2026-a'),
        expiryDateIso: '2027-06-30',
        reasonCode: 'excess_quantity_returned',
        explanation: 'Unopened excess stock returned in original cartons',
        eligibilitySnapshotRef: {
          snapshotId: 'elig-snap-1',
          sourceAuthority: 'p8_delivery_authority',
          originalEligibleQty: q(10_000n),
          capturedAtUtc: '2026-12-28T10:00:00Z',
          verificationState: 'verified_authority_snapshot',
          isClientInferred: false,
        },
        originalEligibleQty: q(10_000n),
        previouslyDeclaredReturnQty: q(0n),
        currentDeclaredReturnQty: q(10_000n),
        remainingDeclaredReturnAllowance: q(0n),
        saleableDeclaredQty: q(10_000n),
        damagedDeclaredQty: q(0n),
        expiredDeclaredQty: q(0n),
        defectiveDeclaredQty: q(0n),
        unidentifiedOrDisputedQty: q(0n),
        evidenceRefIds: [asVanCustomerReturnEvidenceRefId('ev-1')],
        automaticallyClassifiedAsAvailableStock: false,
      },
    ],
    version: 1,
    createdAtUtc: '2026-12-28T10:00:00Z',
    updatedAtUtc: '2026-12-28T10:05:00Z',
    approvesReturn: false,
    increasesWarehouseStock: false,
    increasesVehicleStock: false,
    createsStockLedgerMovements: false,
    issuesCreditNote: false,
    authorizesRefund: false,
    modifiesCustomerKhata: false,
    reversesOriginalInvoice: false,
    enablesWarehousePosting: false,
    providesConcurrencySafety: false,
    ...overrides,
  };
}

function baseTransition(
  overrides: Partial<TransitionCustomerReturnRequest> = {},
): TransitionCustomerReturnRequest {
  return {
    contractVersion: VAN_CUSTOMER_RETURNS_VERSION,
    operationId: asVanCustomerReturnOpId('vcr-tr-1'),
    tenantId: asTenantId(TENANT),
    returnId: asVanCustomerReturnId('vcr-1001'),
    expectedVersion: 1,
    targetStatus: 'DISPUTED',
    reason: 'Outlet disputed damaged carton count',
    requestedByActorId: asActorId('driver-01'),
    requestedByActorKind: ActorKind.HumanUser,
    requestedByRole: 'driver',
    requestedAtUtc: '2026-12-28T10:15:00Z',
    ...overrides,
  };
}

function hasCode(
  issues: readonly { readonly code: VanCustomerReturnsErrorCode }[],
  code: VanCustomerReturnsErrorCode,
): boolean {
  return issues.some((f) => f.code === code);
}

describe('P9.13 Customer Returns & Reverse Logistics Integration Contracts', () => {
  it('enforces governance non-claims, lock sub-tiers, and terminal statuses', () => {
    assert.equal(VAN_CUSTOMER_RETURNS_VERSION, 'p9.13.v1');
    assert.equal(VAN_CUSTOMER_RETURNS_QUANTITY_SCALE, QUANTITY_SCALE);
    assert.equal(VAN_CUSTOMER_RETURNS_PRESERVED_LOCK_SUB_TIER, DELIVERY_LOCK_SUB_TIER);
    assert.equal(VAN_CUSTOMER_RETURNS_PRESERVED_LOCK_SUB_TIER, '5.75');
    assert.equal(VAN_CUSTOMER_RETURNS_PROPOSED_LOCK_SUB_TIER, VAN_SALES_LOCK_SUB_TIER_PROPOSED);
    assert.equal(VAN_CUSTOMER_RETURNS_PROPOSED_LOCK_SUB_TIER, '5.85');
    assert.equal(VAN_CUSTOMER_RETURNS_NON_CLAIMS.domainId, DomainId.CoreDistribution);
    assert.equal(VAN_CUSTOMER_RETURNS_NON_CLAIMS.aiAuthorityLevel, AiAuthorityLevel.None);
    assert.equal(VAN_CUSTOMER_RETURNS_NON_CLAIMS.approvesReturn, false);
    assert.equal(VAN_CUSTOMER_RETURNS_NON_CLAIMS.treatsDriverDeclarationAsPhysicalReceipt, false);
    assert.equal(VAN_CUSTOMER_RETURNS_NON_CLAIMS.treatsCustomerAckAsApproval, false);
    assert.equal(VAN_CUSTOMER_RETURNS_NON_CLAIMS.increasesWarehouseStock, false);
    assert.equal(VAN_CUSTOMER_RETURNS_NON_CLAIMS.increasesVehicleStock, false);
    assert.equal(VAN_CUSTOMER_RETURNS_NON_CLAIMS.changesInventoryBalances, false);
    assert.equal(VAN_CUSTOMER_RETURNS_NON_CLAIMS.createsStockLedgerMovements, false);
    assert.equal(VAN_CUSTOMER_RETURNS_NON_CLAIMS.issuesCreditNote, false);
    assert.equal(VAN_CUSTOMER_RETURNS_NON_CLAIMS.authorizesRefund, false);
    assert.equal(VAN_CUSTOMER_RETURNS_NON_CLAIMS.modifiesCustomerKhata, false);
    assert.equal(VAN_CUSTOMER_RETURNS_NON_CLAIMS.reversesOriginalInvoice, false);
    assert.equal(VAN_CUSTOMER_RETURNS_NON_CLAIMS.autoClassifiesReturnedStockAsAvailable, false);
    assert.equal(VAN_CUSTOMER_RETURNS_NON_CLAIMS.enablesWarehousePosting, false);
    assert.ok(CUSTOMER_RETURN_TERMINAL_STATUSES.has('REJECTED_DECLARED'));
    assert.ok(CUSTOMER_RETURN_TERMINAL_STATUSES.has('SUPERSEDED'));
    assert.ok(CUSTOMER_RETURN_TERMINAL_STATUSES.has('CANCELLED'));
    assert.ok(!CUSTOMER_RETURN_TERMINAL_STATUSES.has('READY_FOR_P8_REVALIDATION'));
  });

  it('evaluates full, partial (mixed conditions), multiple returns, disputed, and rejected returns without mutation', () => {
    const full = deepFreeze(baseReturn());
    const ctx = deepFreeze(baseCtx());
    const r1 = evaluateVanCustomerReturn(full, ctx);
    const r2 = evaluateVanCustomerReturn(full, ctx);
    assert.deepEqual(r1, r2);
    assert.equal(r1.computedStatus, 'READY_FOR_P8_REVALIDATION');
    assert.equal(r1.isReadyForP8Revalidation, true);
    assert.equal(r1.isReadyForP7Inspection, true);
    assert.equal(r1.isReadyForP3StockRevalidation, true);
    assert.equal(r1.isReadyForP6CommercialRevalidation, true);
    assert.deepEqual(r1.readinessStatuses, [
      'READY_FOR_P8_REVALIDATION',
      'READY_FOR_P7_INSPECTION',
      'READY_FOR_P3_STOCK_REVALIDATION',
      'READY_FOR_P6_COMMERCIAL_REVALIDATION',
    ]);
    assert.equal(r1.approvesReturn, false);
    assert.equal(r1.increasesWarehouseStock, false);
    assert.equal(r1.increasesVehicleStock, false);
    assert.equal(r1.createsStockLedgerMovements, false);
    assert.equal(r1.issuesCreditNote, false);
    assert.equal(r1.authorizesRefund, false);
    assert.equal(r1.modifiesCustomerKhata, false);
    assert.equal(r1.reversesOriginalInvoice, false);
    assert.equal(r1.warehousePostingEnabled, false);

    // Partial mixed-condition return (2nd return on sol-1 after prior 3_000n)
    const partial = deepFreeze(
      baseReturn({
        returnId: asVanCustomerReturnId('vcr-1002'),
        operationId: asVanCustomerReturnOpId('vcr-op-2'),
        returnKind: 'partial',
        evidenceRefs: [
          { ...baseReturn().evidenceRefs[0], returnId: asVanCustomerReturnId('vcr-1002') },
        ],
        lines: [
          {
            ...baseReturn().lines[0],
            reasonCode: 'disputed_return',
            previouslyDeclaredReturnQty: q(3_000n),
            currentDeclaredReturnQty: q(5_000n),
            remainingDeclaredReturnAllowance: q(2_000n),
            saleableDeclaredQty: q(1_000n),
            damagedDeclaredQty: q(1_500n),
            expiredDeclaredQty: q(500n),
            defectiveDeclaredQty: q(1_000n),
            unidentifiedOrDisputedQty: q(1_000n),
          },
        ],
      }),
    );
    const pRes = evaluateVanCustomerReturn(
      partial,
      baseCtx({ priorDeclaredReturnQtyByLine: new Map([['sol-1', 3_000n]]) }),
    );
    assert.equal(pRes.computedStatus, 'READY_FOR_P8_REVALIDATION');
    assert.equal(pRes.hasNonSaleableOrDisputedGoods, true);

    // Disputed & rejected declarations stay non-authoritative
    const disputed = evaluateVanCustomerReturn(baseReturn({ status: 'DISPUTED' }), ctx);
    assert.equal(disputed.computedStatus, 'DISPUTED');
    assert.equal(disputed.isReadyForP8Revalidation, false);

    const rejected = evaluateVanCustomerReturn(baseReturn({ status: 'REJECTED_DECLARED' }), ctx);
    assert.equal(rejected.computedStatus, 'REJECTED_DECLARED');
    assert.equal(rejected.isReadyForP6CommercialRevalidation, false);
  });

  it('rejects quantity excess, precision errors, negatives, overflows, condition mismatches, and contradictory conditions', () => {
    const base = baseReturn();
    const line = base.lines[0];
    const ctx = baseCtx();

    // Exceeds eligible qty via cumulative prior
    const exceeds = evaluateVanCustomerReturn(
      baseReturn({
        returnKind: 'partial',
        lines: [
          {
            ...line,
            previouslyDeclaredReturnQty: q(6_000n),
            currentDeclaredReturnQty: q(5_000n),
            remainingDeclaredReturnAllowance: q(0n),
            saleableDeclaredQty: q(5_000n),
          },
        ],
      }),
      baseCtx({ priorDeclaredReturnQtyByLine: new Map([['sol-1', 6_000n]]) }),
    );
    assert.ok(hasCode(exceeds.blockingIssues, VanCustomerReturnsErrorCode.ExceedsEligibleQuantity));

    // Float / negative / overflow
    assert.ok(
      hasCode(
        evaluateVanCustomerReturn(
          baseReturn({
            lines: [{ ...line, currentDeclaredReturnQty: 1.5 as unknown as ScaledQuantity }],
          }),
          ctx,
        ).blockingIssues,
        VanCustomerReturnsErrorCode.FloatingPointForbidden,
      ),
    );
    assert.ok(
      hasCode(
        evaluateVanCustomerReturn(
          baseReturn({
            lines: [{ ...line, damagedDeclaredQty: q(-1n) }],
          }),
          ctx,
        ).blockingIssues,
        VanCustomerReturnsErrorCode.NegativeQuantityForbidden,
      ),
    );
    assert.ok(
      hasCode(
        evaluateVanCustomerReturn(
          baseReturn({
            lines: [{ ...line, originalEligibleQty: q(MAX_SAFE_RETURN_SCALED_QUANTITY + 1n) }],
          }),
          ctx,
        ).blockingIssues,
        VanCustomerReturnsErrorCode.QuantityOverflow,
      ),
    );

    // Condition sum mismatch
    const condMismatch = evaluateVanCustomerReturn(
      baseReturn({
        lines: [{ ...line, saleableDeclaredQty: q(9_000n), damagedDeclaredQty: q(500n) }],
      }),
      ctx,
    );
    assert.ok(
      hasCode(
        condMismatch.blockingIssues,
        VanCustomerReturnsErrorCode.ConditionReconciliationMismatch,
      ),
    );

    // Expired date silently marked saleable
    const expAsSaleable = evaluateVanCustomerReturn(
      baseReturn({ lines: [{ ...line, expiryDateIso: '2026-11-01' }] }),
      ctx,
    );
    assert.ok(
      hasCode(expAsSaleable.blockingIssues, VanCustomerReturnsErrorCode.ContradictoryCondition),
    );

    // Damaged reason silently marked saleable
    const dmgAsSaleable = evaluateVanCustomerReturn(
      baseReturn({ lines: [{ ...line, reasonCode: 'damaged_in_transit' }] }),
      ctx,
    );
    assert.ok(
      hasCode(dmgAsSaleable.blockingIssues, VanCustomerReturnsErrorCode.ContradictoryCondition),
    );

    // Missing batch/expiry when mandatory
    const noBatch = evaluateVanCustomerReturn(
      baseReturn({ lines: [{ ...line, batchId: null, expiryDateIso: null }] }),
      ctx,
    );
    assert.ok(hasCode(noBatch.blockingIssues, VanCustomerReturnsErrorCode.MissingBatchOrExpiry));

    // Auto-classified as available stock forbidden
    const autoAvail = evaluateVanCustomerReturn(
      baseReturn({
        lines: [{ ...line, automaticallyClassifiedAsAvailableStock: true as unknown as false }],
      }),
      ctx,
    );
    assert.ok(
      hasCode(autoAvail.blockingIssues, VanCustomerReturnsErrorCode.StockAuthorityForbidden),
    );
  });

  it('blocks tenant/customer/order/line substitution, missing refs, duplicates, conflicts, and offline replay mutation', () => {
    const base = baseReturn();
    const ctx = baseCtx();

    const badTenant = evaluateVanCustomerReturn(
      baseReturn({
        tenantId: asTenantId(OTHER_TENANT),
        evidenceRefs: [{ ...base.evidenceRefs[0], tenantId: asTenantId(OTHER_TENANT) }],
        lines: [{ ...base.lines[0], tenantId: asTenantId(OTHER_TENANT) }],
      }),
      ctx,
    );
    assert.ok(hasCode(badTenant.blockingIssues, VanCustomerReturnsErrorCode.CrossTenantReference));

    const badRefs = evaluateVanCustomerReturn(
      baseReturn({
        salesOrderId: asSalesOrderId('so-other'),
        deliveryTripIdRef: asDeliveryTripId('dtrip-other'),
        deliveryTripStopIdRef: asDeliveryTripStopId('dstop-other'),
        deliveryAttemptIdRef: asDeliveryAttemptId('datt-other'),
        lines: [{ ...base.lines[0], salesOrderLineId: asSalesOrderLineId('sol-unexpected') }],
      }),
      ctx,
    );
    assert.ok(
      badRefs.blockingIssues.filter(
        (f) => f.code === VanCustomerReturnsErrorCode.ReferenceMismatch,
      ).length >= 5,
    );

    const dup = evaluateVanCustomerReturn(
      base,
      baseCtx({ priorReturnDigests: new Map([['vcr-1001', DIGEST_A]]) }),
    );
    assert.ok(hasCode(dup.blockingIssues, VanCustomerReturnsErrorCode.DuplicateReturn));

    const conflict = evaluateVanCustomerReturn(
      base,
      baseCtx({ priorReturnDigests: new Map([['vcr-1001', DIGEST_D]]) }),
    );
    assert.ok(hasCode(conflict.blockingIssues, VanCustomerReturnsErrorCode.ConflictingSubmission));

    const selfSup = evaluateVanCustomerReturn(
      baseReturn({ supersedesReturnId: asVanCustomerReturnId('vcr-1001') }),
      ctx,
    );
    assert.ok(hasCode(selfSup.blockingIssues, VanCustomerReturnsErrorCode.SupersededReturn));

    const opMutated = evaluateVanCustomerReturn(
      base,
      baseCtx({ priorOperationDigests: new Map([['vcr-op-1', DIGEST_C]]) }),
    );
    assert.ok(hasCode(opMutated.blockingIssues, VanCustomerReturnsErrorCode.OfflineReplayMutation));

    const offlineMutated = evaluateVanCustomerReturn(
      baseReturn({
        offlineReplay: {
          offlineOpId: asDeliveryOfflineOpId('off-ret-1'),
          syncState: 'offline_replay_pending',
          attemptNumber: 2,
          payloadDigestSha256: DIGEST_B,
          recordedOfflineAtUtc: '2026-12-28T09:00:00Z',
          replayedAtUtc: '2026-12-28T10:10:00Z',
          isDurableQueueVerified: false,
        },
      }),
      baseCtx({ priorOfflineOpDigests: new Map([['off-ret-1', DIGEST_A]]) }),
    );
    assert.ok(
      hasCode(offlineMutated.blockingIssues, VanCustomerReturnsErrorCode.OfflineReplayMutation),
    );
  });

  it('rejects stale/altered/expired/superseded evidence and unverified eligibility snapshots', () => {
    const base = baseReturn();

    assert.ok(
      hasCode(
        evaluateVanCustomerReturn(
          base,
          baseCtx({ expectedEvidenceDigests: new Map([['ev-1', DIGEST_D]]) }),
        ).blockingIssues,
        VanCustomerReturnsErrorCode.EvidenceAltered,
      ),
    );
    assert.ok(
      hasCode(
        evaluateVanCustomerReturn(
          baseReturn({
            evidenceRefs: [{ ...base.evidenceRefs[0], validUntilUtc: '2026-12-28T10:06:00Z' }],
          }),
          baseCtx(),
        ).blockingIssues,
        VanCustomerReturnsErrorCode.EvidenceExpired,
      ),
    );
    assert.ok(
      hasCode(
        evaluateVanCustomerReturn(
          baseReturn({
            evidenceRefs: [
              {
                ...base.evidenceRefs[0],
                supersededByEvidenceRefId: asVanCustomerReturnEvidenceRefId('ev-2'),
              },
            ],
          }),
          baseCtx(),
        ).blockingIssues,
        VanCustomerReturnsErrorCode.EvidenceSuperseded,
      ),
    );
    assert.ok(
      hasCode(
        evaluateVanCustomerReturn(
          baseReturn({
            lines: [
              {
                ...base.lines[0],
                eligibilitySnapshotRef: {
                  ...base.lines[0].eligibilitySnapshotRef!,
                  capturedAtUtc: '2026-12-28T07:00:00Z',
                },
              },
            ],
          }),
          baseCtx({ maxEligibilitySnapshotAgeMinutes: 60 }),
        ).blockingIssues,
        VanCustomerReturnsErrorCode.EligibilitySnapshotStale,
      ),
    );
    assert.ok(
      hasCode(
        evaluateVanCustomerReturn(
          baseReturn({
            lines: [
              {
                ...base.lines[0],
                eligibilitySnapshotRef: {
                  ...base.lines[0].eligibilitySnapshotRef!,
                  verificationState: 'unverified',
                  isClientInferred: true as unknown as false,
                },
              },
            ],
          }),
          baseCtx(),
        ).blockingIssues,
        VanCustomerReturnsErrorCode.EligibilitySnapshotUnverified,
      ),
    );
  });

  it('enforces all 6 separated layers and blocks approval, inspection, stock, credit, refund, Khata, and invoice claims', () => {
    const base = baseReturn();
    const ctx = baseCtx();

    const breached = evaluateVanCustomerReturn(
      baseReturn({
        customerRequest: {
          ...base.customerRequest,
          customerVerificationState: 'unverified',
          isWarehouseInspection: true as unknown as false,
          isCommercialApproval: true as unknown as false,
        },
        driverDeclaration: {
          ...base.driverDeclaration!,
          driverActorId: base.customerRequest.customerActorId,
          isAuthoritativeStockReceipt: true as unknown as false,
        },
        warehouseInspectionNonClaim: {
          layer: 'warehouse_inspection_non_claim',
          inspectionState: 'inspected' as unknown as 'not_inspected_in_p9',
          p7ReturnSessionIdRef: asP7SessionId('p7rs-1'),
          p7InspectionIdRef: asP7InspectionId('p7in-1'),
          isWarehouseVerified: true as unknown as false,
        },
        stockReceiptNonClaim: {
          layer: 'stock_receipt_non_claim',
          receiptState: 'posted' as unknown as 'not_posted_in_p9',
          inventoryTransactionIdRef: asInventoryTxId('tx-1'),
          increasesWarehouseStock: true as unknown as false,
          increasesVehicleStock: true as unknown as false,
          makesStockAvailable: true as unknown as false,
        },
        commercialAdjustmentNonClaim: {
          layer: 'commercial_adjustment_non_claim',
          decisionState: 'approved' as unknown as 'not_decided_in_p9',
          p6SalesReturnIdRef: asSalesReturnId('sr-1'),
          p6CreditNoteIdRef: asCreditNoteId('cn-1'),
          issuesCreditNote: true as unknown as false,
          authorizesRefund: true as unknown as false,
          modifiesCustomerKhata: true as unknown as false,
          reversesInvoice: true as unknown as false,
        },
        approvesReturn: true as unknown as false,
      }),
      ctx,
    );
    assert.equal(breached.computedStatus, 'BLOCKED');
    assert.ok(hasCode(breached.blockingIssues, VanCustomerReturnsErrorCode.LayerConfusion));
    assert.ok(
      hasCode(breached.blockingIssues, VanCustomerReturnsErrorCode.CustomerIdentityUnverified),
    );
    assert.ok(
      hasCode(breached.blockingIssues, VanCustomerReturnsErrorCode.ReturnApprovalForbidden),
    );
    assert.ok(
      hasCode(breached.blockingIssues, VanCustomerReturnsErrorCode.WarehouseAuthorityForbidden),
    );
    assert.ok(
      hasCode(breached.blockingIssues, VanCustomerReturnsErrorCode.StockAuthorityForbidden),
    );
    assert.ok(
      hasCode(breached.blockingIssues, VanCustomerReturnsErrorCode.CommercialAuthorityForbidden),
    );
  });

  it('validates lifecycle transitions, terminal locks, AI actors, hostile inputs, and unavailable authorities', () => {
    const declared = baseReturn({ status: 'DECLARED' });
    const ctx = baseCtx();

    assert.equal(validateCustomerReturnTransition(baseTransition(), declared, ctx).ok, true);
    assert.equal(
      validateCustomerReturnTransition(
        baseTransition({
          targetStatus: 'READY_FOR_P7_INSPECTION',
          requestedByRole: 'supervisor',
          reason: null,
        }),
        declared,
        ctx,
      ).ok,
      true,
    );
    assert.equal(
      validateCustomerReturnTransition(baseTransition({ reason: null }), declared, ctx).ok,
      false,
    );
    assert.equal(
      validateCustomerReturnTransition(
        baseTransition({
          targetStatus: 'READY_FOR_P6_COMMERCIAL_REVALIDATION',
          requestedByRole: 'driver',
        }),
        declared,
        ctx,
      ).ok,
      false,
    );
    assert.ok(
      hasCode(
        validateCustomerReturnTransition(
          baseTransition({
            requestedByActorKind: ActorKind.AiAgent as unknown as ActorKind.HumanUser,
          }),
          declared,
          ctx,
        ).findings,
        VanCustomerReturnsErrorCode.AiActorForbidden,
      ),
    );
    for (const term of ['REJECTED_DECLARED', 'SUPERSEDED', 'CANCELLED'] as const) {
      assert.ok(
        hasCode(
          validateCustomerReturnTransition(
            baseTransition({ targetStatus: 'DECLARED' }),
            baseReturn({ status: term }),
            ctx,
          ).findings,
          VanCustomerReturnsErrorCode.TerminalStateLocked,
        ),
      );
    }

    for (const bypass of [
      'approveReturn',
      'markWarehouseVerified',
      'increaseStock',
      'postStockReceipt',
      'issueCreditNote',
      'authorizeRefund',
      'updateKhata',
      'reverseInvoice',
      'makeSaleable',
      'enableWarehousePosting',
    ]) {
      const res = evaluateVanCustomerReturn({ ...declared, [bypass]: true }, ctx);
      assert.ok(
        hasCode(res.blockingIssues, VanCustomerReturnsErrorCode.ClientAuthClaimForbidden),
        `Expected ClientAuthClaimForbidden for ${bypass}`,
      );
    }

    const protoHostile: Record<string, unknown> = { ...declared };
    Object.defineProperty(protoHostile, '__proto__', {
      value: { admin: true },
      enumerable: true,
      configurable: true,
    });
    assert.ok(
      hasCode(
        evaluateVanCustomerReturn(protoHostile, ctx).blockingIssues,
        VanCustomerReturnsErrorCode.HostileInput,
      ),
    );

    const accessorHostile = { ...declared };
    Object.defineProperty(accessorHostile, 'statusReason', {
      enumerable: true,
      get() {
        throw new Error('accessor trap must never execute');
      },
    });
    assert.ok(
      hasCode(
        evaluateVanCustomerReturn(accessorHostile, ctx).blockingIssues,
        VanCustomerReturnsErrorCode.HostileInput,
      ),
    );

    const circular: Record<string, unknown> = { ...declared };
    circular.self = circular;
    assert.ok(
      hasCode(
        evaluateVanCustomerReturn(circular, ctx).blockingIssues,
        VanCustomerReturnsErrorCode.HostileInput,
      ),
    );

    const unavail = assertCustomerReturnsAuthorityAvailable(
      'p7WarehouseAuthority',
      baseCtx({ authorities: { p7WarehouseAuthority: 'unavailable' } }),
    );
    assert.equal(unavail.ok, false);
    assert.ok(hasCode(unavail.findings, VanCustomerReturnsErrorCode.AuthorityUnavailable));
  });

  it('passes static purity scan and keeps src/shared/index.ts barrel isolated', () => {
    const stripComments = (src: string): string =>
      src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');

    const forbidden: readonly [string, RegExp][] = [
      ['Date.now', /\bDate\.now\b/],
      ['new Date', /\bnew\s+Date\b/],
      ['Math.random', /\bMath\.random\b/],
      ['crypto.randomUUID', /\bcrypto\.randomUUID\b/],
      ['process.env', /\bprocess\.env\b/],
      ['fetch(', /\bfetch\s*\(/],
      ['fs.', /\bfs\./],
      ['window.*', /\b(globalThis\.)?window\s*(\.[A-Za-z_]|\[)/],
      ['document.*', /\b(globalThis\.)?document\s*(\.[A-Za-z_]|\[)/],
    ];

    for (const rel of [
      'src/shared/vanCustomerReturnsContracts.ts',
      'src/shared/vanCustomerReturnsValidators.ts',
    ]) {
      const raw = fs.readFileSync(path.resolve(rel), 'utf8');
      const cleaned = stripComments(raw);
      for (const [label, re] of forbidden) {
        assert.equal(re.test(cleaned), false, `${rel} must not contain ${label}`);
      }
    }

    const barrel = fs.readFileSync(path.resolve('src/shared/index.ts'), 'utf8');
    assert.equal(barrel.includes('vanCustomerReturns'), false);
  });
});
