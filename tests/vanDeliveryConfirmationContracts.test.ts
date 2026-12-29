/**
 * P9.11 — Adversarial Test Suite for Van Delivery Confirmation & Discrepancy Contracts.
 *
 * Pure, deterministic tests using Node's built-in test runner (`node:test`).
 * Covers:
 * - Governance non-claims, preserved lock sub-tier `'5.75'`, proposed `'5.85'`, terminal statuses.
 * - Full delivery, partial delivery (mixed discrepancies), failed & refused delivery.
 * - Non-mutation (`deepFreeze`) & determinism.
 * - Exact BigInt scaled quantity reconciliation & overflow ceiling checks.
 * - Missing mandatory evidence (customer ack, empty/missing/superseded discrepancy evidenceRefs).
 * - Strict separation of driver declaration vs customer acknowledgement vs verification.
 * - Tenant isolation & reference substitution checks.
 * - Duplicate, conflicting, and superseded confirmations (incl. self-superseding).
 * - Evidence alteration, expiry, staleness, future timestamp, and supersession.
 * - Unsupported approval, resolution, order, stock, return, credit, refund, and financial claims.
 * - Lifecycle transitions, role checks, missing reason, stale version, terminal lock, AI forbidden.
 * - Hostile input scanner (`__proto__`, bypass keys, accessor trap, circular ref, unavailable authority).
 * - Comment-stripped static purity scan & `src/shared/index.ts` barrel isolation check.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';

import type { ProductId } from '../src/shared/catalogue.ts';
import type { UnitDimension, UnitId } from '../src/shared/catalogueTaxonomy.ts';
import { AiAuthorityLevel, DomainId, QUANTITY_SCALE } from '../src/shared/constants.ts';
import {
  DELIVERY_LOCK_SUB_TIER,
  type DeliveryAttemptId,
  type DeliveryExceptionId,
  type DeliveryTripId,
  type DeliveryTripStopId,
  type DeliveryTripStopLineId,
  type PodRecordId,
  type PodVerificationId,
} from '../src/shared/deliveryContracts.ts';
import type { OutletId } from '../src/shared/outletIdentityContracts.ts';
import type { CustomerId, PartyId } from '../src/shared/partyIdentityContracts.ts';
import type { ScaledQuantity } from '../src/shared/quantity.ts';
import type { SalesOrderId, SalesOrderLineId } from '../src/shared/salesOrderContracts.ts';
import { ActorKind, type ActorId, type TenantId } from '../src/shared/security.ts';
import {
  VAN_SALES_LOCK_SUB_TIER_PROPOSED,
  type CustomerVisitId,
  type VanDeliveryLinkId,
  type VanTripId,
} from '../src/shared/vanSalesContracts.ts';
import {
  asVanDeliveryConfirmationId,
  asVanDeliveryConfirmationLineId,
  asVanDeliveryConfirmOpId,
  asVanDeliveryDiscrepancyId,
  asVanDeliveryEvidenceRefId,
  DELIVERY_CONFIRMATION_TERMINAL_STATUSES,
  MAX_SAFE_SCALED_QUANTITY,
  VAN_DELIVERY_CONFIRMATION_NON_CLAIMS,
  VAN_DELIVERY_CONFIRMATION_VERSION,
  VAN_DELIVERY_PRESERVED_LOCK_SUB_TIER,
  VAN_DELIVERY_PROPOSED_LOCK_SUB_TIER,
  VAN_DELIVERY_QUANTITY_SCALE,
  VanDeliveryConfirmationErrorCode,
  type TransitionDeliveryConfirmationRequest,
  type VanDeliveryConfirmationRecord,
} from '../src/shared/vanDeliveryConfirmationContracts.ts';
import {
  assertDeliveryConfirmationAuthorityAvailable,
  evaluateVanDeliveryConfirmation,
  validateDeliveryConfirmationTransition,
  type DeliveryConfirmationValidationContext,
} from '../src/shared/vanDeliveryConfirmationValidators.ts';

// Test-only branded casts (no runtime changes to upstream P3/P5/P6/P8 contracts)
const asTenantId = (v: string): TenantId => v as TenantId;
const asActorId = (v: string): ActorId => v as ActorId;
const asPartyId = (v: string): PartyId => v as PartyId;
const asCustomerId = (v: string): CustomerId => v as CustomerId;
const asOutletId = (v: string): OutletId => v as OutletId;
const asProductId = (v: string): ProductId => v as ProductId;
const asUnitId = (v: string): UnitId => v as UnitId;
const asSalesOrderId = (v: string): SalesOrderId => v as SalesOrderId;
const asSalesOrderLineId = (v: string): SalesOrderLineId => v as SalesOrderLineId;
const asVanTripId = (v: string): VanTripId => v as VanTripId;
const asCustomerVisitId = (v: string): CustomerVisitId => v as CustomerVisitId;
const asVanDeliveryLinkId = (v: string): VanDeliveryLinkId => v as VanDeliveryLinkId;
const asDeliveryTripId = (v: string): DeliveryTripId => v as DeliveryTripId;
const asDeliveryTripStopId = (v: string): DeliveryTripStopId => v as DeliveryTripStopId;
const asDeliveryTripStopLineId = (v: string): DeliveryTripStopLineId =>
  v as DeliveryTripStopLineId;
const asDeliveryAttemptId = (v: string): DeliveryAttemptId => v as DeliveryAttemptId;
const asPodRecordId = (v: string): PodRecordId => v as PodRecordId;
const asPodVerificationId = (v: string): PodVerificationId => v as PodVerificationId;
const asDeliveryExceptionId = (v: string): DeliveryExceptionId => v as DeliveryExceptionId;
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
  overrides: Partial<DeliveryConfirmationValidationContext> = {},
): DeliveryConfirmationValidationContext {
  return {
    expectedTenantId: TENANT,
    expectedSalesOrderId: 'so-1001',
    expectedDeliveryTripId: 'dtrip-1001',
    expectedDeliveryTripStopId: 'dstop-1001',
    expectedDeliveryAttemptId: 'datt-1001',
    expectedOrderLineIds: new Set(['sol-1']),
    currentAsOfUtc: '2026-12-28T10:30:00Z',
    maxEvidenceAgeMinutes: 120,
    authorities: {
      p8DeliveryAuthority: 'available',
      p6OrderAuthority: 'available',
      p5IdentityAuthority: 'available',
      evidenceStorageAuthority: 'available',
      persistenceAuthority: 'available',
    },
    ...overrides,
  };
}

function baseConfirmation(
  overrides: Partial<VanDeliveryConfirmationRecord> = {},
): VanDeliveryConfirmationRecord {
  return {
    contractVersion: VAN_DELIVERY_CONFIRMATION_VERSION,
    confirmationId: asVanDeliveryConfirmationId('vdc-1001'),
    submissionDigestSha256: DIGEST_A,
    tenantId: asTenantId(TENANT),
    vanTripId: asVanTripId('vtrip-1001'),
    customerVisitId: asCustomerVisitId('visit-1001'),
    vanDeliveryLinkId: asVanDeliveryLinkId('vdlink-1001'),
    deliveryTripId: asDeliveryTripId('dtrip-1001'),
    deliveryTripStopId: asDeliveryTripStopId('dstop-1001'),
    deliveryAttemptId: asDeliveryAttemptId('datt-1001'),
    podRecordIdRef: asPodRecordId('pod-1001'),
    salesOrderId: asSalesOrderId('so-1001'),
    partyId: asPartyId('party-1001'),
    customerId: asCustomerId('cust-1001'),
    outletId: asOutletId('outlet-1001'),
    outcome: 'delivered',
    status: 'DECLARED',
    statusReason: 'Initial delivery declaration',
    supersedesConfirmationId: null,
    driverDeclaration: {
      declarationParty: 'driver',
      actorId: asActorId('driver-01'),
      actorKind: ActorKind.HumanUser,
      declaredAtUtc: '2026-12-28T10:00:00Z',
      note: 'Handed over at shop counter',
      isCustomerAcknowledgement: false,
      isAuthoritativeVerification: false,
    },
    customerAcknowledgement: {
      declarationParty: 'customer',
      customerActorId: asActorId('cust-rep-01'),
      partyId: asPartyId('party-1001'),
      customerId: asCustomerId('cust-1001'),
      outletId: asOutletId('outlet-1001'),
      customerVerificationState: 'verified_p5_ref',
      channel: 'signature',
      acknowledgedAtUtc: '2026-12-28T10:05:00Z',
      note: 'Received cartons intact',
      isDriverDeclaration: false,
      isAuthoritativeVerification: false,
    },
    evidenceRefs: [
      {
        evidenceRefId: asVanDeliveryEvidenceRefId('ev-01'),
        tenantId: asTenantId(TENANT),
        confirmationId: asVanDeliveryConfirmationId('vdc-1001'),
        kind: 'signature',
        digestSha256: DIGEST_B,
        provenanceSource: 'mobile-client-ref',
        capturedByActorId: asActorId('driver-01'),
        capturedAtUtc: '2026-12-28T10:05:00Z',
        validUntilUtc: '2026-12-29T10:05:00Z',
        storageAvailability: 'unverified',
        supersededByEvidenceRefId: null,
        isLiveStorageVerified: false,
        isAuthoritativeVerification: false,
      },
      {
        evidenceRefId: asVanDeliveryEvidenceRefId('ev-02'),
        tenantId: asTenantId(TENANT),
        confirmationId: asVanDeliveryConfirmationId('vdc-1001'),
        kind: 'photo',
        digestSha256: DIGEST_C,
        provenanceSource: 'mobile-client-ref',
        capturedByActorId: asActorId('driver-01'),
        capturedAtUtc: '2026-12-28T10:06:00Z',
        validUntilUtc: '2026-12-29T10:06:00Z',
        storageAvailability: 'unverified',
        supersededByEvidenceRefId: null,
        isLiveStorageVerified: false,
        isAuthoritativeVerification: false,
      },
    ],
    verificationClaim: {
      verificationState: 'not_verified_in_p9',
      p8PodVerificationId: null,
      isAuthoritativeP8Approval: false,
    },
    lines: [
      {
        lineId: asVanDeliveryConfirmationLineId('vdcl-1'),
        tenantId: asTenantId(TENANT),
        salesOrderId: asSalesOrderId('so-1001'),
        salesOrderLineId: asSalesOrderLineId('sol-1'),
        deliveryTripStopLineId: asDeliveryTripStopLineId('dtsl-1'),
        productId: asProductId('prod-101'),
        unitId: asUnitId('unit-case'),
        unitDimension: 'count' as UnitDimension,
        orderedQty: q(10_000n),
        dispatchedQty: q(10_000n),
        deliveredQty: q(10_000n),
        undeliveredQty: q(0n),
        discrepancies: [],
        lineOutcome: 'delivered',
      },
    ],
    version: 1,
    createdAtUtc: '2026-12-28T10:00:00Z',
    updatedAtUtc: '2026-12-28T10:06:00Z',
    approvesDelivery: false,
    mutatesOrderState: false,
    postsStock: false,
    createsAuthoritativeReturn: false,
    issuesCreditNote: false,
    authorizesRefund: false,
    postsFinancials: false,
    enablesWarehousePosting: false,
    providesConcurrencySafety: false,
    ...overrides,
  };
}

function baseTransition(
  overrides: Partial<TransitionDeliveryConfirmationRequest> = {},
): TransitionDeliveryConfirmationRequest {
  return {
    contractVersion: VAN_DELIVERY_CONFIRMATION_VERSION,
    operationId: asVanDeliveryConfirmOpId('op-1001'),
    tenantId: asTenantId(TENANT),
    confirmationId: asVanDeliveryConfirmationId('vdc-1001'),
    expectedVersion: 1,
    targetStatus: 'DISCREPANCY_OPEN',
    reason: 'Shortage reported at unloading',
    requestedByActorId: asActorId('driver-01'),
    requestedByActorKind: ActorKind.HumanUser,
    requestedByRole: 'driver',
    requestedAtUtc: '2026-12-28T10:15:00Z',
    ...overrides,
  };
}

function hasCode(
  issues: readonly { readonly code: VanDeliveryConfirmationErrorCode }[],
  code: VanDeliveryConfirmationErrorCode,
): boolean {
  return issues.some((f) => f.code === code);
}

describe('P9.11 Van Delivery Confirmation & Discrepancy Contracts', () => {
  it('enforces governance non-claims, lock sub-tier preservation, and terminal statuses', () => {
    assert.equal(VAN_DELIVERY_CONFIRMATION_VERSION, 'p9.11.v1');
    assert.equal(VAN_DELIVERY_QUANTITY_SCALE, QUANTITY_SCALE);
    assert.equal(VAN_DELIVERY_PRESERVED_LOCK_SUB_TIER, DELIVERY_LOCK_SUB_TIER);
    assert.equal(VAN_DELIVERY_PRESERVED_LOCK_SUB_TIER, '5.75');
    assert.equal(VAN_DELIVERY_PROPOSED_LOCK_SUB_TIER, VAN_SALES_LOCK_SUB_TIER_PROPOSED);
    assert.equal(VAN_DELIVERY_PROPOSED_LOCK_SUB_TIER, '5.85');
    assert.equal(VAN_DELIVERY_CONFIRMATION_NON_CLAIMS.domainId, DomainId.CoreDistribution);
    assert.equal(VAN_DELIVERY_CONFIRMATION_NON_CLAIMS.aiAuthorityLevel, AiAuthorityLevel.None);
    assert.equal(VAN_DELIVERY_CONFIRMATION_NON_CLAIMS.approvesDelivery, false);
    assert.equal(VAN_DELIVERY_CONFIRMATION_NON_CLAIMS.isAuthoritativeP8Verification, false);
    assert.equal(VAN_DELIVERY_CONFIRMATION_NON_CLAIMS.mutatesOrderState, false);
    assert.equal(VAN_DELIVERY_CONFIRMATION_NON_CLAIMS.postsStock, false);
    assert.equal(VAN_DELIVERY_CONFIRMATION_NON_CLAIMS.createsAuthoritativeReturn, false);
    assert.equal(VAN_DELIVERY_CONFIRMATION_NON_CLAIMS.issuesCreditNote, false);
    assert.equal(VAN_DELIVERY_CONFIRMATION_NON_CLAIMS.authorizesRefund, false);
    assert.equal(VAN_DELIVERY_CONFIRMATION_NON_CLAIMS.postsFinancials, false);
    assert.equal(VAN_DELIVERY_CONFIRMATION_NON_CLAIMS.enablesWarehousePosting, false);
    assert.equal(VAN_DELIVERY_CONFIRMATION_NON_CLAIMS.isLiveDeliveryExecution, false);
    assert.equal(VAN_DELIVERY_CONFIRMATION_NON_CLAIMS.isLiveObjectStorageVerified, false);
    assert.equal(VAN_DELIVERY_CONFIRMATION_NON_CLAIMS.providesConcurrencySafety, false);
    assert.equal(VAN_DELIVERY_CONFIRMATION_NON_CLAIMS.isPersisted, false);
    assert.ok(DELIVERY_CONFIRMATION_TERMINAL_STATUSES.has('SUPERSEDED'));
    assert.ok(DELIVERY_CONFIRMATION_TERMINAL_STATUSES.has('CANCELLED'));
    assert.ok(!DELIVERY_CONFIRMATION_TERMINAL_STATUSES.has('READY_FOR_P8_REVALIDATION'));
  });

  it('evaluates full, partial (mixed discrepancies), failed, and refused deliveries deterministically without mutation', () => {
    const full = deepFreeze(baseConfirmation());
    const fullCtx = deepFreeze(baseCtx());
    const eval1 = evaluateVanDeliveryConfirmation(full, fullCtx);
    const eval2 = evaluateVanDeliveryConfirmation(full, fullCtx);
    assert.deepEqual(eval1, eval2);
    assert.equal(eval1.computedStatus, 'READY_FOR_P8_REVALIDATION');
    assert.equal(eval1.isReadyForP8Revalidation, true);
    assert.equal(eval1.hasDiscrepancies, false);
    assert.equal(eval1.blockingIssues.length, 0);
    assert.equal(eval1.approvesDelivery, false);
    assert.equal(eval1.isAuthoritativeP8Verification, false);
    assert.equal(eval1.mutatesOrderState, false);
    assert.equal(eval1.postsStock, false);
    assert.equal(eval1.createsAuthoritativeReturn, false);
    assert.equal(eval1.issuesCreditNote, false);
    assert.equal(eval1.authorizesRefund, false);
    assert.equal(eval1.postsFinancials, false);
    assert.equal(eval1.warehousePostingEnabled, false);

    // Partial delivery with mixed discrepancies summing exactly to undeliveredQty (3_000n)
    const partial = deepFreeze(
      baseConfirmation({
        outcome: 'partial',
        lines: [
          {
            ...baseConfirmation().lines[0],
            deliveredQty: q(7_000n),
            undeliveredQty: q(3_000n),
            lineOutcome: 'partial',
            discrepancies: [
              {
                discrepancyId: asVanDeliveryDiscrepancyId('disc-1'),
                exceptionIdRef: asDeliveryExceptionId('dexc-1'),
                category: 'short_load',
                severity: 'medium',
                reasonCode: 'SHORT_2',
                description: 'Two cases missing from crate',
                quantity: q(2_000n),
                resolutionState: 'pending_p8_revalidation',
                evidenceRefIds: [asVanDeliveryEvidenceRefId('ev-01')],
                createsAuthoritativeReturn: false,
                issuesCreditNote: false,
                authorizesRefund: false,
              },
              {
                discrepancyId: asVanDeliveryDiscrepancyId('disc-2'),
                exceptionIdRef: null,
                category: 'damaged_in_transit',
                severity: 'high',
                reasonCode: 'DMG_1',
                description: 'One case crushed in transit',
                quantity: q(1_000n),
                resolutionState: 'escalated',
                evidenceRefIds: [asVanDeliveryEvidenceRefId('ev-02')],
                createsAuthoritativeReturn: false,
                issuesCreditNote: false,
                authorizesRefund: false,
              },
            ],
          },
        ],
      }),
    );
    const partialEval = evaluateVanDeliveryConfirmation(partial, fullCtx);
    assert.equal(partialEval.computedStatus, 'READY_FOR_P8_REVALIDATION');
    assert.equal(partialEval.isReadyForP8Revalidation, true);
    assert.equal(partialEval.hasDiscrepancies, true);

    // Failed delivery (no customer ack required)
    const failed = deepFreeze(
      baseConfirmation({
        outcome: 'failed',
        customerAcknowledgement: null,
        lines: [
          {
            ...baseConfirmation().lines[0],
            deliveredQty: q(0n),
            undeliveredQty: q(10_000n),
            lineOutcome: 'failed',
            discrepancies: [
              {
                discrepancyId: asVanDeliveryDiscrepancyId('disc-fail'),
                exceptionIdRef: null,
                category: 'customer_closed',
                severity: 'medium',
                reasonCode: 'SHOP_CLOSED',
                description: 'Outlet shutter closed during visit window',
                quantity: q(10_000n),
                resolutionState: 'pending_review',
                evidenceRefIds: [asVanDeliveryEvidenceRefId('ev-02')],
                createsAuthoritativeReturn: false,
                issuesCreditNote: false,
                authorizesRefund: false,
              },
            ],
          },
        ],
      }),
    );
    const failedEval = evaluateVanDeliveryConfirmation(failed, fullCtx);
    assert.equal(failedEval.computedStatus, 'READY_FOR_P8_REVALIDATION');
    assert.equal(failedEval.hasDiscrepancies, true);

    // Refused delivery
    const refused = deepFreeze(
      baseConfirmation({
        outcome: 'refused',
        customerAcknowledgement: null,
        lines: [
          {
            ...baseConfirmation().lines[0],
            deliveredQty: q(0n),
            undeliveredQty: q(10_000n),
            lineOutcome: 'refused',
            discrepancies: [
              {
                discrepancyId: asVanDeliveryDiscrepancyId('disc-ref'),
                exceptionIdRef: null,
                category: 'customer_refused',
                severity: 'high',
                reasonCode: 'REFUSED_PRICE',
                description: 'Customer refused delivery due to price dispute',
                quantity: q(10_000n),
                resolutionState: 'unassigned',
                evidenceRefIds: [asVanDeliveryEvidenceRefId('ev-02')],
                createsAuthoritativeReturn: false,
                issuesCreditNote: false,
                authorizesRefund: false,
              },
            ],
          },
        ],
      }),
    );
    const refusedEval = evaluateVanDeliveryConfirmation(refused, fullCtx);
    assert.equal(refusedEval.computedStatus, 'READY_FOR_P8_REVALIDATION');
    assert.equal(refusedEval.hasDiscrepancies, true);
  });

  it('rejects quantity reconciliation errors, floats, negatives, overflows, and outcome mismatches', () => {
    const ctx = baseCtx();
    const baseLine = baseConfirmation().lines[0];

    // Negative quantity
    const negRes = evaluateVanDeliveryConfirmation(
      baseConfirmation({ lines: [{ ...baseLine, deliveredQty: q(-1n) }] }),
      ctx,
    );
    assert.equal(negRes.computedStatus, 'BLOCKED');
    assert.ok(hasCode(negRes.blockingIssues, VanDeliveryConfirmationErrorCode.InvalidQuantity));

    // Float quantity
    const floatRes = evaluateVanDeliveryConfirmation(
      baseConfirmation({
        lines: [{ ...baseLine, deliveredQty: 1.5 as unknown as ScaledQuantity }],
      }),
      ctx,
    );
    assert.ok(hasCode(floatRes.blockingIssues, VanDeliveryConfirmationErrorCode.InvalidQuantity));

    // Overflow quantity
    const overRes = evaluateVanDeliveryConfirmation(
      baseConfirmation({
        lines: [{ ...baseLine, orderedQty: q(MAX_SAFE_SCALED_QUANTITY + 1n) }],
      }),
      ctx,
    );
    assert.ok(hasCode(overRes.blockingIssues, VanDeliveryConfirmationErrorCode.QuantityOverflow));

    // Dispatched > ordered
    const dispGtOrd = evaluateVanDeliveryConfirmation(
      baseConfirmation({ lines: [{ ...baseLine, dispatchedQty: q(11_000n) }] }),
      ctx,
    );
    assert.ok(
      hasCode(
        dispGtOrd.blockingIssues,
        VanDeliveryConfirmationErrorCode.QuantityReconciliationMismatch,
      ),
    );

    // Delivered > dispatched
    const delGtDisp = evaluateVanDeliveryConfirmation(
      baseConfirmation({
        lines: [{ ...baseLine, deliveredQty: q(12_000n), undeliveredQty: q(0n) }],
      }),
      ctx,
    );
    assert.ok(
      hasCode(
        delGtDisp.blockingIssues,
        VanDeliveryConfirmationErrorCode.DeliveredExceedsDispatched,
      ),
    );

    // delivered + undelivered !== dispatched
    const badSum = evaluateVanDeliveryConfirmation(
      baseConfirmation({
        lines: [{ ...baseLine, deliveredQty: q(6_000n), undeliveredQty: q(2_000n) }],
      }),
      ctx,
    );
    assert.ok(
      hasCode(
        badSum.blockingIssues,
        VanDeliveryConfirmationErrorCode.QuantityReconciliationMismatch,
      ),
    );

    // undelivered > 0n without discrepancy
    const noDisc = evaluateVanDeliveryConfirmation(
      baseConfirmation({
        outcome: 'partial',
        lines: [
          {
            ...baseLine,
            deliveredQty: q(8_000n),
            undeliveredQty: q(2_000n),
            lineOutcome: 'partial',
            discrepancies: [],
          },
        ],
      }),
      ctx,
    );
    assert.ok(
      hasCode(
        noDisc.blockingIssues,
        VanDeliveryConfirmationErrorCode.MissingDiscrepancyDetails,
      ),
    );

    // discrepancy sum mismatch
    const discMismatch = evaluateVanDeliveryConfirmation(
      baseConfirmation({
        outcome: 'partial',
        lines: [
          {
            ...baseLine,
            deliveredQty: q(8_000n),
            undeliveredQty: q(2_000n),
            lineOutcome: 'partial',
            discrepancies: [
              {
                discrepancyId: asVanDeliveryDiscrepancyId('disc-bad'),
                exceptionIdRef: null,
                category: 'missing_quantity',
                severity: 'medium',
                reasonCode: 'MISS_1',
                description: 'Only one case listed',
                quantity: q(1_000n),
                resolutionState: 'unassigned',
                evidenceRefIds: [asVanDeliveryEvidenceRefId('ev-01')],
                createsAuthoritativeReturn: false,
                issuesCreditNote: false,
                authorizesRefund: false,
              },
            ],
          },
        ],
      }),
      ctx,
    );
    assert.ok(
      hasCode(
        discMismatch.blockingIssues,
        VanDeliveryConfirmationErrorCode.QuantityReconciliationMismatch,
      ),
    );

    // delivered outcome with undelivered > 0n
    const delWithUndel = evaluateVanDeliveryConfirmation(
      baseConfirmation({
        lines: [{ ...baseLine, deliveredQty: q(9_000n), undeliveredQty: q(1_000n) }],
      }),
      ctx,
    );
    assert.ok(
      hasCode(
        delWithUndel.blockingIssues,
        VanDeliveryConfirmationErrorCode.QuantityReconciliationMismatch,
      ),
    );

    // failed outcome with delivered > 0n
    const failWithDel = evaluateVanDeliveryConfirmation(
      baseConfirmation({
        outcome: 'failed',
        customerAcknowledgement: null,
        lines: [
          {
            ...baseLine,
            deliveredQty: q(1_000n),
            undeliveredQty: q(9_000n),
            lineOutcome: 'failed',
          },
        ],
      }),
      ctx,
    );
    assert.ok(
      hasCode(
        failWithDel.blockingIssues,
        VanDeliveryConfirmationErrorCode.QuantityReconciliationMismatch,
      ),
    );
  });

  it('returns INCOMPLETE for missing mandatory evidence and blocks missing/superseded discrepancy evidence refs', () => {
    const ctx = baseCtx();
    const noAck = evaluateVanDeliveryConfirmation(
      baseConfirmation({ customerAcknowledgement: null }),
      ctx,
    );
    assert.equal(noAck.computedStatus, 'INCOMPLETE');
    assert.equal(noAck.isReadyForP8Revalidation, false);
    assert.ok(
      hasCode(noAck.blockingIssues, VanDeliveryConfirmationErrorCode.MissingMandatoryEvidence),
    );

    const baseLine = baseConfirmation().lines[0];
    const emptyRefs = evaluateVanDeliveryConfirmation(
      baseConfirmation({
        outcome: 'partial',
        lines: [
          {
            ...baseLine,
            deliveredQty: q(8_000n),
            undeliveredQty: q(2_000n),
            lineOutcome: 'partial',
            discrepancies: [
              {
                discrepancyId: asVanDeliveryDiscrepancyId('disc-e'),
                exceptionIdRef: null,
                category: 'short_load',
                severity: 'medium',
                reasonCode: 'SHORT',
                description: 'No evidence attached',
                quantity: q(2_000n),
                resolutionState: 'pending_review',
                evidenceRefIds: [],
                createsAuthoritativeReturn: false,
                issuesCreditNote: false,
                authorizesRefund: false,
              },
            ],
          },
        ],
      }),
      ctx,
    );
    assert.equal(emptyRefs.computedStatus, 'INCOMPLETE');
    assert.ok(
      hasCode(emptyRefs.blockingIssues, VanDeliveryConfirmationErrorCode.MissingMandatoryEvidence),
    );

    const missingRef = evaluateVanDeliveryConfirmation(
      baseConfirmation({
        outcome: 'partial',
        lines: [
          {
            ...baseLine,
            deliveredQty: q(8_000n),
            undeliveredQty: q(2_000n),
            lineOutcome: 'partial',
            discrepancies: [
              {
                discrepancyId: asVanDeliveryDiscrepancyId('disc-m'),
                exceptionIdRef: null,
                category: 'short_load',
                severity: 'medium',
                reasonCode: 'SHORT',
                description: 'Points to nonexistent evidence',
                quantity: q(2_000n),
                resolutionState: 'pending_review',
                evidenceRefIds: [asVanDeliveryEvidenceRefId('ev-nonexistent')],
                createsAuthoritativeReturn: false,
                issuesCreditNote: false,
                authorizesRefund: false,
              },
            ],
          },
        ],
      }),
      ctx,
    );
    assert.ok(
      hasCode(missingRef.blockingIssues, VanDeliveryConfirmationErrorCode.MissingMandatoryEvidence),
    );

    const baseEv = baseConfirmation().evidenceRefs[0];
    const supRef = evaluateVanDeliveryConfirmation(
      baseConfirmation({
        outcome: 'partial',
        evidenceRefs: [
          { ...baseEv, supersededByEvidenceRefId: asVanDeliveryEvidenceRefId('ev-02') },
          baseConfirmation().evidenceRefs[1],
        ],
        lines: [
          {
            ...baseLine,
            deliveredQty: q(8_000n),
            undeliveredQty: q(2_000n),
            lineOutcome: 'partial',
            discrepancies: [
              {
                discrepancyId: asVanDeliveryDiscrepancyId('disc-s'),
                exceptionIdRef: null,
                category: 'short_load',
                severity: 'medium',
                reasonCode: 'SHORT',
                description: 'Points to superseded evidence',
                quantity: q(2_000n),
                resolutionState: 'pending_review',
                evidenceRefIds: [asVanDeliveryEvidenceRefId('ev-01')],
                createsAuthoritativeReturn: false,
                issuesCreditNote: false,
                authorizesRefund: false,
              },
            ],
          },
        ],
      }),
      ctx,
    );
    assert.ok(hasCode(supRef.blockingIssues, VanDeliveryConfirmationErrorCode.EvidenceSuperseded));
    assert.ok(
      hasCode(supRef.blockingIssues, VanDeliveryConfirmationErrorCode.MissingMandatoryEvidence),
    );
  });

  it('enforces strict separation between driver declarations, customer acknowledgements, and customer identity', () => {
    const ctx = baseCtx();
    const base = baseConfirmation();

    const driverAsCust = evaluateVanDeliveryConfirmation(
      baseConfirmation({
        driverDeclaration: {
          ...base.driverDeclaration,
          isCustomerAcknowledgement: true as unknown as false,
        },
      }),
      ctx,
    );
    assert.ok(
      hasCode(driverAsCust.blockingIssues, VanDeliveryConfirmationErrorCode.DeclarationConfusion),
    );

    const impersonated = evaluateVanDeliveryConfirmation(
      baseConfirmation({
        customerAcknowledgement: {
          ...base.customerAcknowledgement!,
          customerActorId: base.driverDeclaration.actorId,
        },
      }),
      ctx,
    );
    assert.ok(
      hasCode(impersonated.blockingIssues, VanDeliveryConfirmationErrorCode.DeclarationConfusion),
    );

    const custAsDriver = evaluateVanDeliveryConfirmation(
      baseConfirmation({
        customerAcknowledgement: {
          ...base.customerAcknowledgement!,
          isDriverDeclaration: true as unknown as false,
        },
      }),
      ctx,
    );
    assert.ok(
      hasCode(custAsDriver.blockingIssues, VanDeliveryConfirmationErrorCode.DeclarationConfusion),
    );

    const unverifiedCust = evaluateVanDeliveryConfirmation(
      baseConfirmation({
        customerAcknowledgement: {
          ...base.customerAcknowledgement!,
          customerVerificationState: 'unverified',
        },
      }),
      ctx,
    );
    assert.ok(
      hasCode(
        unverifiedCust.blockingIssues,
        VanDeliveryConfirmationErrorCode.CustomerIdentityUnverified,
      ),
    );
  });

  it('blocks cross-tenant references and substituted order/trip/stop/attempt references', () => {
    const ctx = baseCtx();
    const base = baseConfirmation();

    const badTenant = evaluateVanDeliveryConfirmation(
      baseConfirmation({
        tenantId: asTenantId(OTHER_TENANT),
        evidenceRefs: [{ ...base.evidenceRefs[0], tenantId: asTenantId(OTHER_TENANT) }],
        lines: [{ ...base.lines[0], tenantId: asTenantId(OTHER_TENANT) }],
      }),
      ctx,
    );
    assert.ok(
      hasCode(badTenant.blockingIssues, VanDeliveryConfirmationErrorCode.CrossTenantReference),
    );

    const badRefs = evaluateVanDeliveryConfirmation(
      baseConfirmation({
        salesOrderId: asSalesOrderId('so-other'),
        deliveryTripId: asDeliveryTripId('dtrip-other'),
        deliveryTripStopId: asDeliveryTripStopId('dstop-other'),
        deliveryAttemptId: asDeliveryAttemptId('datt-other'),
        lines: [{ ...base.lines[0], salesOrderLineId: asSalesOrderLineId('sol-unexpected') }],
      }),
      ctx,
    );
    assert.equal(
      badRefs.blockingIssues.filter(
        (f) => f.code === VanDeliveryConfirmationErrorCode.ReferenceMismatch,
      ).length >= 5,
      true,
    );
  });

  it('detects duplicate, conflicting, and superseded confirmations including self-supersession', () => {
    const base = baseConfirmation();

    const dup = evaluateVanDeliveryConfirmation(
      base,
      baseCtx({ priorConfirmationDigests: new Map([['vdc-1001', DIGEST_A]]) }),
    );
    assert.ok(hasCode(dup.blockingIssues, VanDeliveryConfirmationErrorCode.DuplicateConfirmation));

    const conflict = evaluateVanDeliveryConfirmation(
      base,
      baseCtx({ priorConfirmationDigests: new Map([['vdc-1001', DIGEST_D]]) }),
    );
    assert.ok(
      hasCode(conflict.blockingIssues, VanDeliveryConfirmationErrorCode.ConflictingSubmission),
    );

    const superseded = evaluateVanDeliveryConfirmation(
      base,
      baseCtx({ supersededConfirmationIds: new Set(['vdc-1001']) }),
    );
    assert.ok(
      hasCode(superseded.blockingIssues, VanDeliveryConfirmationErrorCode.SupersededConfirmation),
    );

    const selfSup = evaluateVanDeliveryConfirmation(
      baseConfirmation({ supersedesConfirmationId: asVanDeliveryConfirmationId('vdc-1001') }),
      baseCtx(),
    );
    assert.ok(
      hasCode(selfSup.blockingIssues, VanDeliveryConfirmationErrorCode.SupersededConfirmation),
    );
  });

  it('detects altered, expired, stale, future-dated, and superseded evidence', () => {
    const base = baseConfirmation();
    const ev = base.evidenceRefs[0];

    const altered = evaluateVanDeliveryConfirmation(
      base,
      baseCtx({ expectedEvidenceDigests: new Map([['ev-01', DIGEST_D]]) }),
    );
    assert.ok(hasCode(altered.blockingIssues, VanDeliveryConfirmationErrorCode.EvidenceAltered));

    const expired = evaluateVanDeliveryConfirmation(
      baseConfirmation({
        evidenceRefs: [{ ...ev, validUntilUtc: '2026-12-28T10:15:00Z' }],
      }),
      baseCtx({ currentAsOfUtc: '2026-12-28T10:30:00Z' }),
    );
    assert.ok(hasCode(expired.blockingIssues, VanDeliveryConfirmationErrorCode.EvidenceExpired));

    const stale = evaluateVanDeliveryConfirmation(
      baseConfirmation({
        evidenceRefs: [{ ...ev, capturedAtUtc: '2026-12-28T06:00:00Z' }],
      }),
      baseCtx({ currentAsOfUtc: '2026-12-28T10:30:00Z', maxEvidenceAgeMinutes: 120 }),
    );
    assert.ok(hasCode(stale.blockingIssues, VanDeliveryConfirmationErrorCode.EvidenceStale));

    const future = evaluateVanDeliveryConfirmation(
      baseConfirmation({
        evidenceRefs: [{ ...ev, capturedAtUtc: '2026-12-28T11:00:00Z' }],
      }),
      baseCtx({ currentAsOfUtc: '2026-12-28T10:30:00Z' }),
    );
    assert.ok(hasCode(future.blockingIssues, VanDeliveryConfirmationErrorCode.InvalidChronology));

    const sup = evaluateVanDeliveryConfirmation(
      baseConfirmation({
        evidenceRefs: [{ ...ev, supersededByEvidenceRefId: asVanDeliveryEvidenceRefId('ev-02') }],
      }),
      baseCtx(),
    );
    assert.ok(hasCode(sup.blockingIssues, VanDeliveryConfirmationErrorCode.EvidenceSuperseded));
  });

  it('rejects unsupported approval, resolution, order, stock, return, credit, refund, and financial claims', () => {
    const base = baseConfirmation();
    const ctx = baseCtx();

    const badClaims = evaluateVanDeliveryConfirmation(
      baseConfirmation({
        outcome: 'partial',
        verificationClaim: {
          verificationState: 'verified' as unknown as 'not_verified_in_p9',
          p8PodVerificationId: asPodVerificationId('pver-1'),
          isAuthoritativeP8Approval: true as unknown as false,
        },
        lines: [
          {
            ...base.lines[0],
            deliveredQty: q(8_000n),
            undeliveredQty: q(2_000n),
            lineOutcome: 'partial',
            discrepancies: [
              {
                discrepancyId: asVanDeliveryDiscrepancyId('disc-x'),
                exceptionIdRef: null,
                category: 'damaged_in_transit',
                severity: 'high',
                reasonCode: 'DMG',
                description: 'Illegal resolved state',
                quantity: q(2_000n),
                resolutionState: 'resolved' as unknown as 'unassigned',
                evidenceRefIds: [asVanDeliveryEvidenceRefId('ev-01')],
                createsAuthoritativeReturn: true as unknown as false,
                issuesCreditNote: true as unknown as false,
                authorizesRefund: true as unknown as false,
              },
            ],
          },
        ],
        approvesDelivery: true as unknown as false,
        mutatesOrderState: true as unknown as false,
        postsStock: true as unknown as false,
        createsAuthoritativeReturn: true as unknown as false,
        issuesCreditNote: true as unknown as false,
        authorizesRefund: true as unknown as false,
        postsFinancials: true as unknown as false,
        enablesWarehousePosting: true as unknown as false,
      }),
      ctx,
    );
    assert.equal(badClaims.computedStatus, 'BLOCKED');
    assert.ok(
      hasCode(
        badClaims.blockingIssues,
        VanDeliveryConfirmationErrorCode.InvalidDiscrepancyResolution,
      ),
    );
    assert.ok(
      hasCode(
        badClaims.blockingIssues,
        VanDeliveryConfirmationErrorCode.UnsupportedApprovalClaim,
      ),
    );
    assert.ok(
      hasCode(badClaims.blockingIssues, VanDeliveryConfirmationErrorCode.OrderAuthorityForbidden),
    );
    assert.ok(
      hasCode(badClaims.blockingIssues, VanDeliveryConfirmationErrorCode.StockAuthorityForbidden),
    );
    assert.ok(
      hasCode(badClaims.blockingIssues, VanDeliveryConfirmationErrorCode.ReturnAuthorityForbidden),
    );
    assert.ok(
      hasCode(
        badClaims.blockingIssues,
        VanDeliveryConfirmationErrorCode.FinancialAuthorityForbidden,
      ),
    );
  });

  it('validates lifecycle transitions, roles, reasons, versions, terminal locks, AI actors, and readiness gating', () => {
    const declared = baseConfirmation({ status: 'DECLARED' });
    const ctx = baseCtx();

    // Valid DECLARED -> DISCREPANCY_OPEN
    const okTrans = validateDeliveryConfirmationTransition(baseTransition(), declared, ctx);
    assert.equal(okTrans.ok, true);

    // Missing reason rejected
    const noReason = validateDeliveryConfirmationTransition(
      baseTransition({ reason: null }),
      declared,
      ctx,
    );
    assert.equal(noReason.ok, false);
    assert.ok(hasCode(noReason.findings, VanDeliveryConfirmationErrorCode.InvalidTransition));

    // Terminal lock on SUPERSEDED / CANCELLED
    for (const term of ['SUPERSEDED', 'CANCELLED'] as const) {
      const locked = validateDeliveryConfirmationTransition(
        baseTransition({ targetStatus: 'DECLARED' }),
        baseConfirmation({ status: term }),
        ctx,
      );
      assert.equal(locked.ok, false);
      assert.ok(hasCode(locked.findings, VanDeliveryConfirmationErrorCode.TerminalStateLocked));
    }

    // Unauthorized role
    const badRole = validateDeliveryConfirmationTransition(
      baseTransition({
        targetStatus: 'READY_FOR_P8_REVALIDATION',
        requestedByRole: 'driver',
      }),
      declared,
      ctx,
    );
    assert.equal(badRole.ok, false);
    assert.ok(hasCode(badRole.findings, VanDeliveryConfirmationErrorCode.InvalidTransition));

    // Stale version
    const staleVer = validateDeliveryConfirmationTransition(
      baseTransition({ expectedVersion: 99 }),
      declared,
      ctx,
    );
    assert.equal(staleVer.ok, false);
    assert.ok(hasCode(staleVer.findings, VanDeliveryConfirmationErrorCode.InvalidVersion));

    // AI actor forbidden
    const aiActor = validateDeliveryConfirmationTransition(
      baseTransition({
        requestedByActorKind: ActorKind.AiAgent as unknown as ActorKind.HumanUser,
      }),
      declared,
      ctx,
    );
    assert.equal(aiActor.ok, false);
    assert.ok(hasCode(aiActor.findings, VanDeliveryConfirmationErrorCode.AiActorForbidden));

    // -> READY_FOR_P8_REVALIDATION allowed when clean, blocked when record has blocking issues
    const readyOk = validateDeliveryConfirmationTransition(
      baseTransition({
        targetStatus: 'READY_FOR_P8_REVALIDATION',
        requestedByRole: 'supervisor',
        reason: null,
      }),
      declared,
      ctx,
    );
    assert.equal(readyOk.ok, true);

    const readyBlocked = validateDeliveryConfirmationTransition(
      baseTransition({
        targetStatus: 'READY_FOR_P8_REVALIDATION',
        requestedByRole: 'supervisor',
        reason: null,
      }),
      baseConfirmation({ status: 'DECLARED', customerAcknowledgement: null }),
      ctx,
    );
    assert.equal(readyBlocked.ok, false);
    assert.ok(
      hasCode(readyBlocked.findings, VanDeliveryConfirmationErrorCode.MissingMandatoryEvidence),
    );
  });

  it('blocks hostile bypass keys, prototype pollution, accessor traps, circular refs, and unavailable authorities', () => {
    const ctx = baseCtx();

    for (const bypassKey of [
      'approveDelivery',
      'authorizeP8',
      'postStock',
      'createReturn',
      'issueCreditNote',
      'authorizeRefund',
      'postFinancials',
      'enableWarehousePosting',
    ]) {
      const payload = { ...baseConfirmation(), [bypassKey]: true };
      const res = evaluateVanDeliveryConfirmation(payload, ctx);
      assert.equal(res.computedStatus, 'BLOCKED');
      assert.ok(
        hasCode(res.blockingIssues, VanDeliveryConfirmationErrorCode.ClientAuthClaimForbidden),
        `Expected ClientAuthClaimForbidden for ${bypassKey}`,
      );
    }

    // __proto__ own property (avoid JSON.stringify on BigInt quantities)
    const protoHostile: Record<string, unknown> = { ...baseConfirmation() };
    Object.defineProperty(protoHostile, '__proto__', {
      value: { admin: true },
      enumerable: true,
      configurable: true,
    });
    const protoRes = evaluateVanDeliveryConfirmation(protoHostile, ctx);
    assert.ok(hasCode(protoRes.blockingIssues, VanDeliveryConfirmationErrorCode.HostileInput));

    // Accessor trap
    const accessorHostile = { ...baseConfirmation() };
    Object.defineProperty(accessorHostile, 'statusReason', {
      enumerable: true,
      get() {
        throw new Error('accessor trap must never be invoked');
      },
    });
    const accRes = evaluateVanDeliveryConfirmation(accessorHostile, ctx);
    assert.ok(hasCode(accRes.blockingIssues, VanDeliveryConfirmationErrorCode.HostileInput));

    // Circular ref
    const circular: Record<string, unknown> = { ...baseConfirmation() };
    circular.self = circular;
    const circRes = evaluateVanDeliveryConfirmation(circular, ctx);
    assert.ok(hasCode(circRes.blockingIssues, VanDeliveryConfirmationErrorCode.HostileInput));

    // Unavailable authority
    const availFail = assertDeliveryConfirmationAuthorityAvailable(
      'p8DeliveryAuthority',
      baseCtx({ authorities: { p8DeliveryAuthority: 'unavailable' } }),
    );
    assert.equal(availFail.ok, false);
    assert.ok(
      hasCode(availFail.findings, VanDeliveryConfirmationErrorCode.AuthorityUnavailable),
    );

    const evalUnavail = evaluateVanDeliveryConfirmation(
      baseConfirmation(),
      baseCtx({
        requireAvailableAuthorities: ['evidenceStorageAuthority'],
        authorities: { evidenceStorageAuthority: 'unverified' },
      }),
    );
    assert.ok(
      hasCode(
        evalUnavail.blockingIssues,
        VanDeliveryConfirmationErrorCode.AuthorityUnavailable,
      ),
    );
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
      'src/shared/vanDeliveryConfirmationContracts.ts',
      'src/shared/vanDeliveryConfirmationValidators.ts',
    ]) {
      const raw = fs.readFileSync(path.resolve(rel), 'utf8');
      const cleaned = stripComments(raw);
      for (const [label, re] of forbidden) {
        assert.equal(re.test(cleaned), false, `${rel} must not contain ${label}`);
      }
    }

    const barrel = fs.readFileSync(path.resolve('src/shared/index.ts'), 'utf8');
    assert.equal(barrel.includes('vanDeliveryConfirmation'), false);
  });
});
