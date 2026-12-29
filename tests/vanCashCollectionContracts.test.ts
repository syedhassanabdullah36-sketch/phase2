/**
 * P9.12 — Adversarial Test Suite for Van Cash Collection & Receipt Integration.
 *
 * Pure, deterministic tests using Node's built-in test runner (`node:test`).
 * Covers every §7 P9.12 adversarial requirement with synthetic fixtures only.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';

import { AiAuthorityLevel, DomainId, MONEY_DECIMALS, PAISA_PER_UNIT } from '../src/shared/constants.ts';
import { SUPPORTED_COST_CURRENCY } from '../src/shared/costEvidenceContracts.ts';
import {
  asCollectionDeclarationId,
  asExpectedCollectionId,
  DELIVERY_LOCK_SUB_TIER,
  type DeliveryAttemptId,
  type DeliveryOfflineOpId,
  type DeliveryTripId,
  type DeliveryTripStopId,
  type DriverSettlementId,
} from '../src/shared/deliveryContracts.ts';
import { asPaisa, type PaisaAmount } from '../src/shared/money.ts';
import type { OutletId } from '../src/shared/outletIdentityContracts.ts';
import type { CustomerId, PartyId } from '../src/shared/partyIdentityContracts.ts';
import type {
  InvoiceId,
  PaymentAllocationId,
  PaymentReceiptId,
  SalesOrderId,
} from '../src/shared/salesOrderContracts.ts';
import { ActorKind, type ActorId, type TenantId } from '../src/shared/security.ts';
import {
  asVanCashCollectionAllocationId,
  asVanCashCollectionDiscrepancyId,
  asVanCashCollectionEvidenceRefId,
  asVanCashCollectionId,
  asVanCashCollectionOpId,
  asVanCashCollectionSessionId,
  asVanDailyCollectionSummaryId,
  CASH_COLLECTION_TERMINAL_STATUSES,
  MAX_SAFE_PAISA_AMOUNT,
  VAN_CASH_COLLECTION_CURRENCY,
  VAN_CASH_COLLECTION_MONEY_DECIMALS,
  VAN_CASH_COLLECTION_NON_CLAIMS,
  VAN_CASH_COLLECTION_PAISA_PER_UNIT,
  VAN_CASH_COLLECTION_PRESERVED_LOCK_SUB_TIER,
  VAN_CASH_COLLECTION_PROPOSED_LOCK_SUB_TIER,
  VAN_CASH_COLLECTION_VERSION,
  VanCashCollectionErrorCode,
  type TransitionCashCollectionRequest,
  type VanCashCollectionRecord,
} from '../src/shared/vanCashCollectionContracts.ts';
import {
  assertCashCollectionAuthorityAvailable,
  buildDailyCollectionSummary,
  evaluateVanCashCollection,
  validateCashCollectionTransition,
  type CashCollectionValidationContext,
} from '../src/shared/vanCashCollectionValidators.ts';
import type { VanDeliveryConfirmationId } from '../src/shared/vanDeliveryConfirmationContracts.ts';
import {
  VAN_SALES_LOCK_SUB_TIER_PROPOSED,
  type CustomerVisitId,
  type VanCashReconciliationId,
  type VanTripId,
} from '../src/shared/vanSalesContracts.ts';

// Test-only branded casts (no modifications to upstream authority modules)
const asTenantId = (v: string): TenantId => v as TenantId;
const asActorId = (v: string): ActorId => v as ActorId;
const asPartyId = (v: string): PartyId => v as PartyId;
const asCustomerId = (v: string): CustomerId => v as CustomerId;
const asOutletId = (v: string): OutletId => v as OutletId;
const asSalesOrderId = (v: string): SalesOrderId => v as SalesOrderId;
const asInvoiceId = (v: string): InvoiceId => v as InvoiceId;
const asPaymentReceiptId = (v: string): PaymentReceiptId => v as PaymentReceiptId;
const asPaymentAllocationId = (v: string): PaymentAllocationId => v as PaymentAllocationId;
const asVanTripId = (v: string): VanTripId => v as VanTripId;
const asCustomerVisitId = (v: string): CustomerVisitId => v as CustomerVisitId;
const asDeliveryConfirmationId = (v: string): VanDeliveryConfirmationId =>
  v as VanDeliveryConfirmationId;
const asDeliveryTripId = (v: string): DeliveryTripId => v as DeliveryTripId;
const asDeliveryTripStopId = (v: string): DeliveryTripStopId => v as DeliveryTripStopId;
const asDeliveryAttemptId = (v: string): DeliveryAttemptId => v as DeliveryAttemptId;
const asDriverSettlementId = (v: string): DriverSettlementId => v as DriverSettlementId;
const asDeliveryOfflineOpId = (v: string): DeliveryOfflineOpId => v as DeliveryOfflineOpId;
const asVanCashReconciliationId = (v: string): VanCashReconciliationId =>
  v as VanCashReconciliationId;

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
  overrides: Partial<CashCollectionValidationContext> = {},
): CashCollectionValidationContext {
  return {
    expectedTenantId: TENANT,
    expectedSessionId: 'csess-1',
    expectedSalesOrderId: 'so-1001',
    expectedInvoiceId: 'inv-1001',
    expectedDeliveryTripId: 'dtrip-1001',
    expectedDeliveryTripStopId: 'dstop-1001',
    expectedDeliveryAttemptId: 'datt-1001',
    currentAsOfUtc: '2026-12-28T10:30:00Z',
    maxEvidenceAgeMinutes: 120,
    maxOutstandingSnapshotAgeMinutes: 60,
    requireOutstandingSnapshot: true,
    requireCustomerAcknowledgement: true,
    requireCollectorVerified: true,
    authorities: {
      p6PaymentAuthority: 'available',
      p6InvoiceAuthority: 'available',
      p5IdentityAuthority: 'available',
      p8DeliveryAuthority: 'available',
      evidenceStorageAuthority: 'available',
      persistenceAuthority: 'available',
    },
    ...overrides,
  };
}

function baseCollection(
  overrides: Partial<VanCashCollectionRecord> = {},
): VanCashCollectionRecord {
  return {
    contractVersion: VAN_CASH_COLLECTION_VERSION,
    collectionId: asVanCashCollectionId('vcc-1001'),
    sessionId: asVanCashCollectionSessionId('csess-1'),
    operationId: asVanCashCollectionOpId('vcc-op-1'),
    submissionDigestSha256: DIGEST_A,
    tenantId: asTenantId(TENANT),
    vanTripId: asVanTripId('vtrip-1001'),
    customerVisitId: asCustomerVisitId('visit-1001'),
    deliveryConfirmationIdRef: asDeliveryConfirmationId('vdc-1001'),
    deliveryTripIdRef: asDeliveryTripId('dtrip-1001'),
    deliveryTripStopIdRef: asDeliveryTripStopId('dstop-1001'),
    deliveryAttemptIdRef: asDeliveryAttemptId('datt-1001'),
    expectedCollectionIdRef: asExpectedCollectionId('exp-1001'),
    collectionDeclarationIdRef: asCollectionDeclarationId('cdcl-1001'),
    settlementIdRef: asDriverSettlementId('settle-1'),
    salesOrderId: asSalesOrderId('so-1001'),
    invoiceId: asInvoiceId('inv-1001'),
    partyId: asPartyId('party-1001'),
    customerId: asCustomerId('cust-1001'),
    outletId: asOutletId('outlet-1001'),
    attemptNumber: 1,
    collectionKind: 'full',
    paymentMethod: 'cash',
    currency: SUPPORTED_COST_CURRENCY,
    declaredAmountPaisa: asPaisa(500_000n),
    allocatedAmountPaisa: asPaisa(500_000n),
    unallocatedAmountPaisa: asPaisa(0n),
    outstandingSnapshotRef: {
      snapshotId: 'snap-1',
      currency: SUPPORTED_COST_CURRENCY,
      outstandingAmountPaisa: asPaisa(500_000n),
      capturedAtUtc: '2026-12-28T10:00:00Z',
      sourceAuthority: 'p6_sales_order_authority',
      verificationState: 'verified_p6_snapshot',
      isClientInferred: false,
    },
    nonCashMetadata: null,
    status: 'DECLARED',
    statusReason: 'Full cash collected at delivery stop',
    supersedesCollectionId: null,
    collectorDeclaration: {
      layer: 'collector_declaration',
      actorId: asActorId('driver-01'),
      actorKind: ActorKind.HumanUser,
      collectorVerificationState: 'verified_p5_ref',
      declaredAtUtc: '2026-12-28T10:05:00Z',
      note: 'Cash counted twice with customer',
      isCustomerAcknowledgement: false,
      isVerifiedPayment: false,
      isAuthoritativeP6Receipt: false,
      isFinancialPosting: false,
    },
    customerAcknowledgement: {
      layer: 'customer_acknowledgement',
      customerActorId: asActorId('cust-rep-01'),
      partyId: asPartyId('party-1001'),
      customerId: asCustomerId('cust-1001'),
      outletId: asOutletId('outlet-1001'),
      customerVerificationState: 'verified_p5_ref',
      acknowledgedAtUtc: '2026-12-28T10:06:00Z',
      note: 'Handed over PKR 5,000 cash',
      isCollectorDeclaration: false,
      isVerifiedPayment: false,
      isAuthoritativeP6Receipt: false,
      isFinancialPosting: false,
    },
    evidenceRefs: [
      {
        layer: 'payment_evidence',
        evidenceRefId: asVanCashCollectionEvidenceRefId('ev-1'),
        tenantId: asTenantId(TENANT),
        collectionId: asVanCashCollectionId('vcc-1001'),
        kind: 'cash_count_sheet',
        digestSha256: DIGEST_B,
        provenanceSource: 'mobile-client-ref',
        capturedByActorId: asActorId('driver-01'),
        capturedAtUtc: '2026-12-28T10:06:00Z',
        validUntilUtc: '2026-12-29T10:06:00Z',
        storageAvailability: 'unverified',
        supersededByEvidenceRefId: null,
        isLiveStorageVerified: false,
        isClearedFunds: false,
        isAuthoritativeP6Receipt: false,
        isFinancialPosting: false,
      },
    ],
    p6ReceiptNonClaim: {
      layer: 'p6_authoritative_receipt_non_claim',
      receiptState: 'not_issued_in_p9',
      p6PaymentReceiptIdRef: null,
      isAuthoritativeP6Receipt: false,
      marksInvoicePaid: false,
    },
    financialPostingNonClaim: {
      layer: 'financial_posting_non_claim',
      postingState: 'not_posted_in_p9',
      postedAmountPaisa: null,
      modifiesCustomerKhata: false,
      postsLedgerTransactions: false,
      authorizesRefund: false,
      issuesCreditNote: false,
    },
    allocations: [
      {
        allocationRefId: asVanCashCollectionAllocationId('alloc-1'),
        tenantId: asTenantId(TENANT),
        collectionId: asVanCashCollectionId('vcc-1001'),
        salesOrderId: asSalesOrderId('so-1001'),
        invoiceId: asInvoiceId('inv-1001'),
        currency: SUPPORTED_COST_CURRENCY,
        allocatedAmountPaisa: asPaisa(500_000n),
        p6PaymentAllocationIdRef: null,
        isAuthoritativeAllocation: false,
      },
    ],
    discrepancies: [],
    offlineReplay: {
      offlineOpId: null,
      syncState: 'online_declaration',
      attemptNumber: 1,
      payloadDigestSha256: DIGEST_A,
      recordedOfflineAtUtc: null,
      replayedAtUtc: null,
      isDurableQueueVerified: false,
    },
    version: 1,
    createdAtUtc: '2026-12-28T10:05:00Z',
    updatedAtUtc: '2026-12-28T10:06:00Z',
    createsAuthoritativeReceipt: false,
    marksInvoicePaid: false,
    modifiesCustomerKhata: false,
    postsLedgerTransactions: false,
    authorizesRefund: false,
    issuesCreditNote: false,
    enablesWarehousePosting: false,
    providesConcurrencySafety: false,
    ...overrides,
  };
}

function baseTransition(
  overrides: Partial<TransitionCashCollectionRequest> = {},
): TransitionCashCollectionRequest {
  return {
    contractVersion: VAN_CASH_COLLECTION_VERSION,
    operationId: asVanCashCollectionOpId('vcc-tr-1'),
    tenantId: asTenantId(TENANT),
    collectionId: asVanCashCollectionId('vcc-1001'),
    expectedVersion: 1,
    targetStatus: 'DISCREPANCY_OPEN',
    reason: 'Shortage reported during count',
    requestedByActorId: asActorId('driver-01'),
    requestedByActorKind: ActorKind.HumanUser,
    requestedByRole: 'driver',
    requestedAtUtc: '2026-12-28T10:15:00Z',
    ...overrides,
  };
}

function hasCode(
  issues: readonly { readonly code: VanCashCollectionErrorCode }[],
  code: VanCashCollectionErrorCode,
): boolean {
  return issues.some((f) => f.code === code);
}

describe('P9.12 Van Cash Collection & Receipt Integration Contracts', () => {
  it('enforces governance non-claims, PKR paisa precision, lock sub-tiers, and terminal statuses', () => {
    assert.equal(VAN_CASH_COLLECTION_VERSION, 'p9.12.v1');
    assert.equal(VAN_CASH_COLLECTION_CURRENCY, SUPPORTED_COST_CURRENCY);
    assert.equal(VAN_CASH_COLLECTION_MONEY_DECIMALS, MONEY_DECIMALS);
    assert.equal(VAN_CASH_COLLECTION_PAISA_PER_UNIT, PAISA_PER_UNIT);
    assert.equal(VAN_CASH_COLLECTION_PRESERVED_LOCK_SUB_TIER, DELIVERY_LOCK_SUB_TIER);
    assert.equal(VAN_CASH_COLLECTION_PRESERVED_LOCK_SUB_TIER, '5.75');
    assert.equal(VAN_CASH_COLLECTION_PROPOSED_LOCK_SUB_TIER, VAN_SALES_LOCK_SUB_TIER_PROPOSED);
    assert.equal(VAN_CASH_COLLECTION_PROPOSED_LOCK_SUB_TIER, '5.85');
    assert.equal(VAN_CASH_COLLECTION_NON_CLAIMS.domainId, DomainId.CoreDistribution);
    assert.equal(VAN_CASH_COLLECTION_NON_CLAIMS.aiAuthorityLevel, AiAuthorityLevel.None);
    assert.equal(VAN_CASH_COLLECTION_NON_CLAIMS.createsAuthoritativeReceipt, false);
    assert.equal(VAN_CASH_COLLECTION_NON_CLAIMS.marksInvoicePaid, false);
    assert.equal(VAN_CASH_COLLECTION_NON_CLAIMS.modifiesCustomerKhata, false);
    assert.equal(VAN_CASH_COLLECTION_NON_CLAIMS.postsLedgerTransactions, false);
    assert.equal(VAN_CASH_COLLECTION_NON_CLAIMS.authorizesRefund, false);
    assert.equal(VAN_CASH_COLLECTION_NON_CLAIMS.issuesCreditNote, false);
    assert.equal(VAN_CASH_COLLECTION_NON_CLAIMS.treatsDeclarationAsVerifiedPayment, false);
    assert.equal(VAN_CASH_COLLECTION_NON_CLAIMS.treatsCustomerAckAsPostedReceipt, false);
    assert.equal(VAN_CASH_COLLECTION_NON_CLAIMS.integratesExternalPaymentProvider, false);
    assert.equal(VAN_CASH_COLLECTION_NON_CLAIMS.enablesWarehousePosting, false);
    assert.equal(VAN_CASH_COLLECTION_NON_CLAIMS.isLiveCollectionExecution, false);
    assert.equal(VAN_CASH_COLLECTION_NON_CLAIMS.isLiveReceiptPersistence, false);
    assert.equal(VAN_CASH_COLLECTION_NON_CLAIMS.hasDurableOfflineStorage, false);
    assert.equal(VAN_CASH_COLLECTION_NON_CLAIMS.providesConcurrencySafety, false);
    assert.equal(VAN_CASH_COLLECTION_NON_CLAIMS.isPersisted, false);
    assert.ok(CASH_COLLECTION_TERMINAL_STATUSES.has('SUPERSEDED'));
    assert.ok(CASH_COLLECTION_TERMINAL_STATUSES.has('CANCELLED'));
    assert.ok(!CASH_COLLECTION_TERMINAL_STATUSES.has('READY_FOR_P6_REVALIDATION'));
  });

  it('evaluates full, partial, zero, bank transfer, and multiple collection attempts deterministically without mutation', () => {
    const full = deepFreeze(baseCollection());
    const ctx = deepFreeze(baseCtx());
    const r1 = evaluateVanCashCollection(full, ctx);
    const r2 = evaluateVanCashCollection(full, ctx);
    assert.deepEqual(r1, r2);
    assert.equal(r1.computedStatus, 'READY_FOR_P6_REVALIDATION');
    assert.equal(r1.isReadyForP6Revalidation, true);
    assert.equal(r1.createsAuthoritativeReceipt, false);
    assert.equal(r1.marksInvoicePaid, false);
    assert.equal(r1.modifiesCustomerKhata, false);
    assert.equal(r1.postsLedgerTransactions, false);
    assert.equal(r1.authorizesRefund, false);
    assert.equal(r1.issuesCreditNote, false);
    assert.equal(r1.treatsDeclarationAsVerifiedPayment, false);
    assert.equal(r1.treatsCustomerAckAsPostedReceipt, false);
    assert.equal(r1.warehousePostingEnabled, false);

    // Partial collection (attempt 2 after prior 200_000n)
    const partial = deepFreeze(
      baseCollection({
        collectionId: asVanCashCollectionId('vcc-1002'),
        operationId: asVanCashCollectionOpId('vcc-op-2'),
        attemptNumber: 2,
        collectionKind: 'partial',
        declaredAmountPaisa: asPaisa(150_000n),
        allocatedAmountPaisa: asPaisa(150_000n),
        unallocatedAmountPaisa: asPaisa(0n),
        evidenceRefs: [
          {
            ...baseCollection().evidenceRefs[0],
            collectionId: asVanCashCollectionId('vcc-1002'),
          },
        ],
        allocations: [
          {
            ...baseCollection().allocations[0],
            allocationRefId: asVanCashCollectionAllocationId('alloc-2'),
            collectionId: asVanCashCollectionId('vcc-1002'),
            allocatedAmountPaisa: asPaisa(150_000n),
          },
        ],
      }),
    );
    const partialRes = evaluateVanCashCollection(
      partial,
      baseCtx({ priorCumulativeDeclaredPaisa: 200_000n }),
    );
    assert.equal(partialRes.computedStatus, 'READY_FOR_P6_REVALIDATION');
    assert.equal(partialRes.isReadyForP6Revalidation, true);

    // Zero collection (no customer ack required when override is false)
    const zero = deepFreeze(
      baseCollection({
        collectionKind: 'zero',
        declaredAmountPaisa: asPaisa(0n),
        allocatedAmountPaisa: asPaisa(0n),
        unallocatedAmountPaisa: asPaisa(0n),
        customerAcknowledgement: null,
        evidenceRefs: [],
        allocations: [],
      }),
    );
    const zeroRes = evaluateVanCashCollection(
      zero,
      baseCtx({ requireCustomerAcknowledgement: false }),
    );
    assert.equal(zeroRes.computedStatus, 'READY_FOR_P6_REVALIDATION');

    // Bank transfer with redacted metadata and bank_transfer_receipt evidence
    const bank = deepFreeze(
      baseCollection({
        paymentMethod: 'bank_transfer',
        nonCashMetadata: {
          instrumentKind: 'bank_transfer',
          maskedInstrumentRef: 'TXN-****4821',
          bankOrProviderCode: 'HBL',
          instrumentDateIso: '2026-12-28',
          claimsFundsAvailable: false,
          claimsBankSettled: false,
        },
        evidenceRefs: [
          {
            ...baseCollection().evidenceRefs[0],
            kind: 'bank_transfer_receipt',
          },
        ],
      }),
    );
    const bankRes = evaluateVanCashCollection(bank, ctx);
    assert.equal(bankRes.computedStatus, 'READY_FOR_P6_REVALIDATION');
  });

  it('rejects negative, float, unsafe, overflowing paisa amounts and unsupported currencies', () => {
    const ctx = baseCtx();

    const neg = evaluateVanCashCollection(
      baseCollection({ declaredAmountPaisa: asPaisa(-100n) }),
      ctx,
    );
    assert.ok(hasCode(neg.blockingIssues, VanCashCollectionErrorCode.NegativeAmountForbidden));

    const flt = evaluateVanCashCollection(
      baseCollection({ declaredAmountPaisa: 12.34 as unknown as PaisaAmount }),
      ctx,
    );
    assert.ok(hasCode(flt.blockingIssues, VanCashCollectionErrorCode.FloatingPointForbidden));

    const numInt = evaluateVanCashCollection(
      baseCollection({ declaredAmountPaisa: 500000 as unknown as PaisaAmount }),
      ctx,
    );
    assert.ok(hasCode(numInt.blockingIssues, VanCashCollectionErrorCode.InvalidAmount));

    const over = evaluateVanCashCollection(
      baseCollection({ declaredAmountPaisa: asPaisa(MAX_SAFE_PAISA_AMOUNT + 1n) }),
      ctx,
    );
    assert.ok(hasCode(over.blockingIssues, VanCashCollectionErrorCode.AmountOverflow));

    const badCur = evaluateVanCashCollection(
      baseCollection({ currency: 'USD' as unknown as 'PKR' }),
      ctx,
    );
    assert.ok(hasCode(badCur.blockingIssues, VanCashCollectionErrorCode.InvalidCurrency));

    const exceedsSnap = evaluateVanCashCollection(
      baseCollection({
        collectionKind: 'partial',
        declaredAmountPaisa: asPaisa(400_000n),
        allocatedAmountPaisa: asPaisa(400_000n),
        allocations: [
          {
            ...baseCollection().allocations[0],
            allocatedAmountPaisa: asPaisa(400_000n),
          },
        ],
      }),
      baseCtx({ priorCumulativeDeclaredPaisa: 200_000n }),
    );
    assert.ok(
      hasCode(exceedsSnap.blockingIssues, VanCashCollectionErrorCode.ExceedsOutstandingBalance),
    );
  });

  it('rejects allocation mismatch, duplicate allocation IDs, and duplicate target allocations', () => {
    const base = baseCollection();
    const ctx = baseCtx();

    const mismatch = evaluateVanCashCollection(
      baseCollection({ allocatedAmountPaisa: asPaisa(400_000n), unallocatedAmountPaisa: asPaisa(100_000n) }),
      ctx,
    );
    assert.ok(hasCode(mismatch.blockingIssues, VanCashCollectionErrorCode.AllocationMismatch));

    const dupAlloc = evaluateVanCashCollection(
      baseCollection({
        allocations: [
          { ...base.allocations[0], allocatedAmountPaisa: asPaisa(250_000n) },
          { ...base.allocations[0], allocatedAmountPaisa: asPaisa(250_000n) },
        ],
      }),
      ctx,
    );
    assert.ok(hasCode(dupAlloc.blockingIssues, VanCashCollectionErrorCode.DuplicateAllocation));
  });

  it('blocks tenant, session, customer, order, invoice, and delivery reference substitution', () => {
    const base = baseCollection();
    const ctx = baseCtx();

    const badTenant = evaluateVanCashCollection(
      baseCollection({
        tenantId: asTenantId(OTHER_TENANT),
        evidenceRefs: [{ ...base.evidenceRefs[0], tenantId: asTenantId(OTHER_TENANT) }],
        allocations: [{ ...base.allocations[0], tenantId: asTenantId(OTHER_TENANT) }],
      }),
      ctx,
    );
    assert.ok(hasCode(badTenant.blockingIssues, VanCashCollectionErrorCode.CrossTenantReference));

    const badRefs = evaluateVanCashCollection(
      baseCollection({
        sessionId: asVanCashCollectionSessionId('csess-other'),
        salesOrderId: asSalesOrderId('so-other'),
        invoiceId: asInvoiceId('inv-other'),
        deliveryTripIdRef: asDeliveryTripId('dtrip-other'),
        deliveryTripStopIdRef: asDeliveryTripStopId('dstop-other'),
        deliveryAttemptIdRef: asDeliveryAttemptId('datt-other'),
      }),
      ctx,
    );
    assert.ok(
      badRefs.blockingIssues.filter(
        (f) => f.code === VanCashCollectionErrorCode.ReferenceMismatch,
      ).length >= 6,
    );
  });

  it('detects duplicates, conflicts, offline replay mutations, and duplicate operation IDs', () => {
    const base = baseCollection();

    const dupCol = evaluateVanCashCollection(
      base,
      baseCtx({ priorCollectionDigests: new Map([['vcc-1001', DIGEST_A]]) }),
    );
    assert.ok(hasCode(dupCol.blockingIssues, VanCashCollectionErrorCode.DuplicateCollection));

    const conflictCol = evaluateVanCashCollection(
      base,
      baseCtx({ priorCollectionDigests: new Map([['vcc-1001', DIGEST_D]]) }),
    );
    assert.ok(hasCode(conflictCol.blockingIssues, VanCashCollectionErrorCode.ConflictingSubmission));

    const dupOp = evaluateVanCashCollection(
      base,
      baseCtx({ priorOperationDigests: new Map([['vcc-op-1', DIGEST_A]]) }),
    );
    assert.ok(hasCode(dupOp.blockingIssues, VanCashCollectionErrorCode.DuplicateOperationId));

    const mutatedOp = evaluateVanCashCollection(
      base,
      baseCtx({ priorOperationDigests: new Map([['vcc-op-1', DIGEST_C]]) }),
    );
    assert.ok(hasCode(mutatedOp.blockingIssues, VanCashCollectionErrorCode.OfflineReplayMutation));

    const offlineMutated = evaluateVanCashCollection(
      baseCollection({
        offlineReplay: {
          offlineOpId: asDeliveryOfflineOpId('off-1'),
          syncState: 'offline_replay_pending',
          attemptNumber: 2,
          payloadDigestSha256: DIGEST_B,
          recordedOfflineAtUtc: '2026-12-28T09:00:00Z',
          replayedAtUtc: '2026-12-28T10:10:00Z',
          isDurableQueueVerified: false,
        },
      }),
      baseCtx({ priorOfflineOpDigests: new Map([['off-1', DIGEST_A]]) }),
    );
    assert.ok(
      hasCode(offlineMutated.blockingIssues, VanCashCollectionErrorCode.OfflineReplayMutation),
    );

    const durableClaim = evaluateVanCashCollection(
      baseCollection({
        offlineReplay: {
          ...base.offlineReplay,
          isDurableQueueVerified: true as unknown as false,
        },
      }),
      baseCtx(),
    );
    assert.ok(
      hasCode(durableClaim.blockingIssues, VanCashCollectionErrorCode.NonClaimBoundaryViolation),
    );
  });

  it('rejects stale/unverified outstanding snapshots, altered/expired/superseded evidence, and sensitive credentials', () => {
    const base = baseCollection();

    const staleSnap = evaluateVanCashCollection(
      baseCollection({
        outstandingSnapshotRef: {
          ...base.outstandingSnapshotRef!,
          capturedAtUtc: '2026-12-28T07:00:00Z',
        },
      }),
      baseCtx({ maxOutstandingSnapshotAgeMinutes: 60 }),
    );
    assert.ok(
      hasCode(staleSnap.blockingIssues, VanCashCollectionErrorCode.OutstandingSnapshotStale),
    );

    const unverifiedSnap = evaluateVanCashCollection(
      baseCollection({
        outstandingSnapshotRef: {
          ...base.outstandingSnapshotRef!,
          verificationState: 'unverified',
          isClientInferred: true as unknown as false,
        },
      }),
      baseCtx(),
    );
    assert.ok(
      hasCode(
        unverifiedSnap.blockingIssues,
        VanCashCollectionErrorCode.OutstandingSnapshotUnverified,
      ),
    );

    const alteredEv = evaluateVanCashCollection(
      base,
      baseCtx({ expectedEvidenceDigests: new Map([['ev-1', DIGEST_D]]) }),
    );
    assert.ok(hasCode(alteredEv.blockingIssues, VanCashCollectionErrorCode.EvidenceAltered));

    const expiredEv = evaluateVanCashCollection(
      baseCollection({
        evidenceRefs: [{ ...base.evidenceRefs[0], validUntilUtc: '2026-12-28T10:07:00Z' }],
      }),
      baseCtx(),
    );
    assert.ok(hasCode(expiredEv.blockingIssues, VanCashCollectionErrorCode.EvidenceExpired));

    const supEv = evaluateVanCashCollection(
      baseCollection({
        evidenceRefs: [
          {
            ...base.evidenceRefs[0],
            supersededByEvidenceRefId: asVanCashCollectionEvidenceRefId('ev-2'),
          },
        ],
      }),
      baseCtx(),
    );
    assert.ok(hasCode(supEv.blockingIssues, VanCashCollectionErrorCode.EvidenceSuperseded));

    const unmaskedPan = evaluateVanCashCollection(
      baseCollection({
        paymentMethod: 'bank_transfer',
        nonCashMetadata: {
          instrumentKind: 'bank_transfer',
          maskedInstrumentRef: '4111222233334444',
          bankOrProviderCode: 'HBL',
          instrumentDateIso: '2026-12-28',
          claimsFundsAvailable: false,
          claimsBankSettled: false,
        },
        evidenceRefs: [{ ...base.evidenceRefs[0], kind: 'bank_transfer_receipt' }],
      }),
      baseCtx(),
    );
    assert.ok(
      hasCode(
        unmaskedPan.blockingIssues,
        VanCashCollectionErrorCode.SensitiveCredentialForbidden,
      ),
    );
  });

  it('enforces all 5 separated layers and blocks receipt, Khata, refund, credit note, and posting claims', () => {
    const base = baseCollection();
    const ctx = baseCtx();

    const breached = evaluateVanCashCollection(
      baseCollection({
        collectorDeclaration: {
          ...base.collectorDeclaration,
          isVerifiedPayment: true as unknown as false,
          isAuthoritativeP6Receipt: true as unknown as false,
        },
        customerAcknowledgement: {
          ...base.customerAcknowledgement!,
          customerActorId: base.collectorDeclaration.actorId,
          customerVerificationState: 'unverified',
          isVerifiedPayment: true as unknown as false,
          isAuthoritativeP6Receipt: true as unknown as false,
        },
        p6ReceiptNonClaim: {
          layer: 'p6_authoritative_receipt_non_claim',
          receiptState: 'issued' as unknown as 'not_issued_in_p9',
          p6PaymentReceiptIdRef: asPaymentReceiptId('pr-1'),
          isAuthoritativeP6Receipt: true as unknown as false,
          marksInvoicePaid: true as unknown as false,
        },
        financialPostingNonClaim: {
          layer: 'financial_posting_non_claim',
          postingState: 'posted' as unknown as 'not_posted_in_p9',
          postedAmountPaisa: asPaisa(500_000n) as unknown as null,
          modifiesCustomerKhata: true as unknown as false,
          postsLedgerTransactions: true as unknown as false,
          authorizesRefund: true as unknown as false,
          issuesCreditNote: true as unknown as false,
        },
        allocations: [
          {
            ...base.allocations[0],
            p6PaymentAllocationIdRef: asPaymentAllocationId('pa-1'),
            isAuthoritativeAllocation: true as unknown as false,
          },
        ],
        createsAuthoritativeReceipt: true as unknown as false,
        marksInvoicePaid: true as unknown as false,
        modifiesCustomerKhata: true as unknown as false,
        postsLedgerTransactions: true as unknown as false,
        authorizesRefund: true as unknown as false,
        issuesCreditNote: true as unknown as false,
      }),
      ctx,
    );
    assert.equal(breached.computedStatus, 'BLOCKED');
    assert.ok(hasCode(breached.blockingIssues, VanCashCollectionErrorCode.LayerConfusion));
    assert.ok(
      hasCode(breached.blockingIssues, VanCashCollectionErrorCode.CustomerIdentityUnverified),
    );
    assert.ok(
      hasCode(breached.blockingIssues, VanCashCollectionErrorCode.ReceiptAuthorityForbidden),
    );
    assert.ok(
      hasCode(breached.blockingIssues, VanCashCollectionErrorCode.KhataAuthorityForbidden),
    );
    assert.ok(
      hasCode(breached.blockingIssues, VanCashCollectionErrorCode.FinancialAuthorityForbidden),
    );
    assert.ok(
      hasCode(breached.blockingIssues, VanCashCollectionErrorCode.RefundAuthorityForbidden),
    );
    assert.ok(
      hasCode(breached.blockingIssues, VanCashCollectionErrorCode.CreditNoteAuthorityForbidden),
    );
  });

  it('handles shortage/excess/disputed discrepancies and builds non-authoritative daily reconciliation summaries', () => {
    const base = baseCollection();
    const ctx = baseCtx();

    const withDisc = baseCollection({
      collectionId: asVanCashCollectionId('vcc-disc-1'),
      operationId: asVanCashCollectionOpId('vcc-op-d1'),
      declaredAmountPaisa: asPaisa(480_000n),
      allocatedAmountPaisa: asPaisa(450_000n),
      unallocatedAmountPaisa: asPaisa(30_000n),
      collectionKind: 'partial',
      evidenceRefs: [
        { ...base.evidenceRefs[0], collectionId: asVanCashCollectionId('vcc-disc-1') },
      ],
      allocations: [
        {
          ...base.allocations[0],
          allocationRefId: asVanCashCollectionAllocationId('alloc-d1'),
          collectionId: asVanCashCollectionId('vcc-disc-1'),
          allocatedAmountPaisa: asPaisa(450_000n),
        },
      ],
      discrepancies: [
        {
          discrepancyId: asVanCashCollectionDiscrepancyId('disc-short-1'),
          type: 'shortage',
          currency: SUPPORTED_COST_CURRENCY,
          amountPaisa: asPaisa(20_000n),
          reasonCode: 'SHORT_200',
          description: 'Customer paid PKR 200 short pending verification',
          resolutionState: 'pending_p6_revalidation',
          evidenceRefIds: [asVanCashCollectionEvidenceRefId('ev-1')],
          autoResolved: false,
          writesOffAmount: false,
        },
      ],
    });

    const summaryRes = buildDailyCollectionSummary(
      {
        summaryId: asVanDailyCollectionSummaryId('dsum-1'),
        reconciliationIdRef: asVanCashReconciliationId('vcr-1'),
        sessionId: asVanCashCollectionSessionId('csess-1'),
        vanTripId: asVanTripId('vtrip-1001'),
        businessDateIso: '2026-12-28',
      },
      [base, withDisc],
      ctx,
    );
    assert.equal(summaryRes.ok, true);
    if (summaryRes.ok) {
      assert.equal(summaryRes.value.declaredCashTotalPaisa, 980_000n);
      assert.equal(summaryRes.value.declaredAllocatedTotalPaisa, 950_000n);
      assert.equal(summaryRes.value.declaredUnallocatedTotalPaisa, 30_000n);
      assert.equal(summaryRes.value.declaredShortageTotalPaisa, 20_000n);
      assert.equal(summaryRes.value.unresolvedDiscrepancyCount, 1);
      assert.equal(summaryRes.value.reconciliationStatus, 'RECONCILIATION_DISCREPANCY_OPEN');
      assert.equal(summaryRes.value.authoritativeReceivedTotalPaisa, null);
      assert.equal(summaryRes.value.authoritativeLedgerBalancePaisa, null);
      assert.equal(summaryRes.value.isAuthoritativeFinancialClose, false);
      assert.equal(summaryRes.value.modifiesCustomerKhata, false);
      assert.equal(summaryRes.value.postsLedgerTransactions, false);
    }

    // Forbidden autoResolved / writesOffAmount / resolved
    const badDisc = evaluateVanCashCollection(
      baseCollection({
        discrepancies: [
          {
            ...withDisc.discrepancies[0],
            evidenceRefIds: [asVanCashCollectionEvidenceRefId('ev-1')],
            resolutionState: 'resolved' as unknown as 'open',
            autoResolved: true as unknown as false,
            writesOffAmount: true as unknown as false,
          },
        ],
      }),
      ctx,
    );
    assert.ok(hasCode(badDisc.blockingIssues, VanCashCollectionErrorCode.InvalidDiscrepancy));
    assert.ok(
      hasCode(badDisc.blockingIssues, VanCashCollectionErrorCode.FinancialAuthorityForbidden),
    );
  });

  it('validates lifecycle transitions, roles, reasons, versions, terminal locks, AI actors, and hostile inputs', () => {
    const declared = baseCollection({ status: 'DECLARED' });
    const ctx = baseCtx();

    assert.equal(validateCashCollectionTransition(baseTransition(), declared, ctx).ok, true);

    const noReason = validateCashCollectionTransition(
      baseTransition({ reason: null }),
      declared,
      ctx,
    );
    assert.equal(noReason.ok, false);
    assert.ok(hasCode(noReason.findings, VanCashCollectionErrorCode.InvalidTransition));

    const badRole = validateCashCollectionTransition(
      baseTransition({ targetStatus: 'READY_FOR_P6_REVALIDATION', requestedByRole: 'driver' }),
      declared,
      ctx,
    );
    assert.equal(badRole.ok, false);

    const aiActor = validateCashCollectionTransition(
      baseTransition({
        requestedByActorKind: ActorKind.AiAgent as unknown as ActorKind.HumanUser,
      }),
      declared,
      ctx,
    );
    assert.equal(aiActor.ok, false);
    assert.ok(hasCode(aiActor.findings, VanCashCollectionErrorCode.AiActorForbidden));

    const locked = validateCashCollectionTransition(
      baseTransition({ targetStatus: 'DECLARED' }),
      baseCollection({ status: 'CANCELLED' }),
      ctx,
    );
    assert.equal(locked.ok, false);
    assert.ok(hasCode(locked.findings, VanCashCollectionErrorCode.TerminalStateLocked));

    // Hostile bypass keys, __proto__, accessor, circular ref, unavailable authority
    for (const bypass of [
      'createReceipt',
      'markInvoicePaid',
      'updateKhata',
      'postLedger',
      'authorizeRefund',
      'issueCreditNote',
      'enableWarehousePosting',
    ]) {
      const res = evaluateVanCashCollection({ ...declared, [bypass]: true }, ctx);
      assert.ok(
        hasCode(res.blockingIssues, VanCashCollectionErrorCode.ClientAuthClaimForbidden),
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
        evaluateVanCashCollection(protoHostile, ctx).blockingIssues,
        VanCashCollectionErrorCode.HostileInput,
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
        evaluateVanCashCollection(accessorHostile, ctx).blockingIssues,
        VanCashCollectionErrorCode.HostileInput,
      ),
    );

    const circular: Record<string, unknown> = { ...declared };
    circular.self = circular;
    assert.ok(
      hasCode(
        evaluateVanCashCollection(circular, ctx).blockingIssues,
        VanCashCollectionErrorCode.HostileInput,
      ),
    );

    const unavail = assertCashCollectionAuthorityAvailable(
      'p6PaymentAuthority',
      baseCtx({ authorities: { p6PaymentAuthority: 'unavailable' } }),
    );
    assert.equal(unavail.ok, false);
    assert.ok(hasCode(unavail.findings, VanCashCollectionErrorCode.AuthorityUnavailable));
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
      'src/shared/vanCashCollectionContracts.ts',
      'src/shared/vanCashCollectionValidators.ts',
    ]) {
      const raw = fs.readFileSync(path.resolve(rel), 'utf8');
      const cleaned = stripComments(raw);
      for (const [label, re] of forbidden) {
        assert.equal(re.test(cleaned), false, `${rel} must not contain ${label}`);
      }
    }

    const barrel = fs.readFileSync(path.resolve('src/shared/index.ts'), 'utf8');
    assert.equal(barrel.includes('vanCashCollection'), false);
  });
});
