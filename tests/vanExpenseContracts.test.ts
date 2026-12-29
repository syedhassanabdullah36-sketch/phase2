/**
 * P9.14 — Adversarial Test Suite for Van Operational Expenses & Evidence.
 *
 * Pure, deterministic tests using Node's built-in test runner (`node:test`).
 * Covers every §8 P9.14 adversarial requirement with synthetic fixtures only.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';

import type { SupplierId } from '../src/shared/catalogue.ts';
import {
  AiAuthorityLevel,
  DomainId,
  MONEY_DECIMALS,
  PAISA_PER_UNIT,
} from '../src/shared/constants.ts';
import { SUPPORTED_COST_CURRENCY } from '../src/shared/costEvidenceContracts.ts';
import type { VehicleRefId } from '../src/shared/custodyContracts.ts';
import {
  asDeliveryRouteId,
  DELIVERY_LOCK_SUB_TIER,
  type DeliveryOfflineOpId,
  type DeliveryTripId,
} from '../src/shared/deliveryContracts.ts';
import { asPaisa, type PaisaAmount } from '../src/shared/money.ts';
import type { PartyId } from '../src/shared/partyIdentityContracts.ts';
import type { SalesApprovalRefId } from '../src/shared/salesOrderContracts.ts';
import { ActorKind, type ActorId, type TenantId } from '../src/shared/security.ts';
import {
  asVanExpenseAllocationId,
  asVanExpenseDeclarationId,
  asVanExpenseEvidenceRefId,
  asVanExpenseOpId,
  asVanExpenseSummaryId,
  EXPENSE_TERMINAL_STATUSES,
  MAX_SAFE_EXPENSE_PAISA,
  VAN_EXPENSE_CONTRACT_VERSION,
  VAN_EXPENSE_CURRENCY,
  VAN_EXPENSE_MONEY_DECIMALS,
  VAN_EXPENSE_NON_CLAIMS,
  VAN_EXPENSE_PAISA_PER_UNIT,
  VAN_EXPENSE_PRESERVED_LOCK_SUB_TIER,
  VAN_EXPENSE_PROPOSED_LOCK_SUB_TIER,
  VanExpenseErrorCode,
  type TransitionVanExpenseRequest,
  type VanExpenseDeclarationRecord,
} from '../src/shared/vanExpenseContracts.ts';
import {
  assertVanExpenseAuthorityAvailable,
  buildVanExpenseReconciliationSummary,
  evaluateVanExpenseDeclaration,
  validateVanExpenseTransition,
  type VanExpenseValidationContext,
} from '../src/shared/vanExpenseValidators.ts';
import {
  asExpenseEvidenceId,
  asVanCrewAssignmentId,
  asVanExpenseId,
  VAN_SALES_LOCK_SUB_TIER_PROPOSED,
  type VanTripId,
} from '../src/shared/vanSalesContracts.ts';

// Test-only branded casts (zero changes to upstream authority modules)
const asTenantId = (v: string): TenantId => v as TenantId;
const asActorId = (v: string): ActorId => v as ActorId;
const asPartyId = (v: string): PartyId => v as PartyId;
const asSupplierId = (v: string): SupplierId => v as SupplierId;
const asVehicleRefId = (v: string): VehicleRefId => v as VehicleRefId;
const asVanTripId = (v: string): VanTripId => v as VanTripId;
const asDeliveryTripId = (v: string): DeliveryTripId => v as DeliveryTripId;
const asDeliveryOfflineOpId = (v: string): DeliveryOfflineOpId => v as DeliveryOfflineOpId;
const asSalesApprovalRefId = (v: string): SalesApprovalRefId => v as SalesApprovalRefId;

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
  overrides: Partial<VanExpenseValidationContext> = {},
): VanExpenseValidationContext {
  return {
    expectedTenantId: TENANT,
    expectedVehicleRefId: 'veh-01',
    expectedVanTripId: 'vtrip-1001',
    expectedDeliveryRouteId: 'route-1',
    expectedDeliveryTripId: 'dtrip-1001',
    currentAsOfUtc: '2026-12-28T10:30:00Z',
    maxEvidenceAgeMinutes: 720,
    requireVerifiedDeclarer: true,
    requireVerifiedVendor: true,
    requireEvidence: true,
    authorities: {
      p6FinancialAuthority: 'available',
      p5IdentityAuthority: 'available',
      workforceIdentityAuthority: 'available',
      approvalGovernanceAuthority: 'available',
      evidenceStorageAuthority: 'available',
      persistenceAuthority: 'available',
    },
    ...overrides,
  };
}

function baseExpense(
  overrides: Partial<VanExpenseDeclarationRecord> = {},
): VanExpenseDeclarationRecord {
  return {
    contractVersion: VAN_EXPENSE_CONTRACT_VERSION,
    expenseId: asVanExpenseDeclarationId('vex-1001'),
    legacyVanExpenseIdRef: asVanExpenseId('vexp-old-1'),
    operationId: asVanExpenseOpId('vex-op-1'),
    submissionDigestSha256: DIGEST_A,
    tenantId: asTenantId(TENANT),
    vehicleRefId: asVehicleRefId('veh-01'),
    vanTripId: asVanTripId('vtrip-1001'),
    vanCrewAssignmentIdRef: asVanCrewAssignmentId('crew-1'),
    deliveryRouteIdRef: asDeliveryRouteId('route-1'),
    deliveryTripIdRef: asDeliveryTripId('dtrip-1001'),
    category: 'fuel',
    description: 'Diesel refill at Highway Station',
    expenseDateIso: '2026-12-28',
    currency: SUPPORTED_COST_CURRENCY,
    declaredAmountPaisa: asPaisa(450_000n),
    allocatedAmountPaisa: asPaisa(450_000n),
    unallocatedAmountPaisa: asPaisa(0n),
    vendorRef: {
      supplierIdRef: asSupplierId('sup-fuel-1'),
      partyIdRef: asPartyId('party-fuel-1'),
      vendorDisplayName: 'PSO Highway Pump',
      verificationState: 'verified_authority_ref',
    },
    status: 'DECLARED',
    statusReason: 'Mid-route fuel top-up',
    supersedesExpenseId: null,
    declaration: {
      layer: 'expense_declaration',
      declarerActorId: asActorId('driver-01'),
      declarerActorKind: ActorKind.HumanUser,
      declarerPartyIdRef: asPartyId('party-driver-01'),
      declarerVerificationState: 'verified_authority_ref',
      declaredAtUtc: '2026-12-28T09:30:00Z',
      businessPurpose: 'Refuel delivery van for scheduled route stops',
      isApprovedExpense: false,
      isProofOfPayment: false,
      isFinancialPosting: false,
    },
    evidenceRefs: [
      {
        layer: 'supporting_evidence',
        evidenceRefId: asVanExpenseEvidenceRefId('ev-exp-1'),
        legacyExpenseEvidenceIdRef: asExpenseEvidenceId('ee-old-1'),
        tenantId: asTenantId(TENANT),
        expenseId: asVanExpenseDeclarationId('vex-1001'),
        kind: 'fuel_receipt',
        declaredPurpose: 'Printed fuel pump slip',
        ownerActorId: asActorId('driver-01'),
        digestSha256: DIGEST_B,
        provenanceSource: 'mobile-client-ref',
        capturedAtUtc: '2026-12-28T09:31:00Z',
        validUntilUtc: '2027-01-27T09:31:00Z',
        storageAvailability: 'unverified',
        supersededByEvidenceRefId: null,
        isBinaryStorageVerified: false,
        isCryptographicallyVerifiedLive: false,
        isDurableRetentionVerified: false,
        isProofOfPayment: false,
      },
    ],
    policyNonClaim: {
      layer: 'policy_eligibility_non_claim',
      evaluationState: 'not_evaluated_in_p9',
      policyRefId: null,
      policyLimitInvented: false,
      overridesPolicyLimit: false,
    },
    approvalNonClaim: {
      layer: 'approval_decision_non_claim',
      decisionState: 'not_approved_in_p9',
      approvalRefId: null,
      approverActorId: null,
      approvedAmountPaisa: null,
      isAuthoritativeApproval: false,
    },
    financialPostingNonClaim: {
      layer: 'financial_posting_non_claim',
      postingState: 'not_posted_in_p9',
      postedAmountPaisa: null,
      createsLedgerEntry: false,
      postsIntoKhata: false,
      modifiesSupplierBalance: false,
    },
    paymentSettlementNonClaim: {
      layer: 'payment_settlement_non_claim',
      settlementState: 'not_settled_in_p9',
      settledAmountPaisa: null,
      executesPayment: false,
      authorizesRefund: false,
    },
    allocations: [
      {
        allocationId: asVanExpenseAllocationId('alloc-1'),
        tenantId: asTenantId(TENANT),
        expenseId: asVanExpenseDeclarationId('vex-1001'),
        vanTripId: asVanTripId('vtrip-1001'),
        vehicleRefId: asVehicleRefId('veh-01'),
        costCenterRef: 'CC-VAN-01',
        currency: SUPPORTED_COST_CURRENCY,
        allocatedAmountPaisa: asPaisa(450_000n),
      },
    ],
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
    createdAtUtc: '2026-12-28T09:30:00Z',
    updatedAtUtc: '2026-12-28T09:31:00Z',
    createsFinancialLedgerEntries: false,
    postsIntoKhata: false,
    executesPayments: false,
    authorizesRefunds: false,
    approvesExpenses: false,
    modifiesSupplierBalances: false,
    enablesWarehousePosting: false,
    providesConcurrencySafety: false,
    ...overrides,
  };
}

function baseTransition(
  overrides: Partial<TransitionVanExpenseRequest> = {},
): TransitionVanExpenseRequest {
  return {
    contractVersion: VAN_EXPENSE_CONTRACT_VERSION,
    operationId: asVanExpenseOpId('vex-tr-1'),
    tenantId: asTenantId(TENANT),
    expenseId: asVanExpenseDeclarationId('vex-1001'),
    expectedVersion: 1,
    targetStatus: 'READY_FOR_POLICY_REVALIDATION',
    reason: null,
    requestedByActorId: asActorId('supervisor-01'),
    requestedByActorKind: ActorKind.HumanUser,
    requestedByRole: 'supervisor',
    requestedAtUtc: '2026-12-28T10:15:00Z',
    ...overrides,
  };
}

function hasCode(
  issues: readonly { readonly code: VanExpenseErrorCode }[],
  code: VanExpenseErrorCode,
): boolean {
  return issues.some((f) => f.code === code);
}

describe('P9.14 Van Operational Expenses & Evidence Contracts', () => {
  it('enforces governance non-claims, PKR paisa precision, lock sub-tiers, and terminal statuses', () => {
    assert.equal(VAN_EXPENSE_CONTRACT_VERSION, 'p9.14.v1');
    assert.equal(VAN_EXPENSE_CURRENCY, SUPPORTED_COST_CURRENCY);
    assert.equal(VAN_EXPENSE_MONEY_DECIMALS, MONEY_DECIMALS);
    assert.equal(VAN_EXPENSE_PAISA_PER_UNIT, PAISA_PER_UNIT);
    assert.equal(VAN_EXPENSE_PRESERVED_LOCK_SUB_TIER, DELIVERY_LOCK_SUB_TIER);
    assert.equal(VAN_EXPENSE_PRESERVED_LOCK_SUB_TIER, '5.75');
    assert.equal(VAN_EXPENSE_PROPOSED_LOCK_SUB_TIER, VAN_SALES_LOCK_SUB_TIER_PROPOSED);
    assert.equal(VAN_EXPENSE_PROPOSED_LOCK_SUB_TIER, '5.85');
    assert.equal(VAN_EXPENSE_NON_CLAIMS.domainId, DomainId.CoreDistribution);
    assert.equal(VAN_EXPENSE_NON_CLAIMS.aiAuthorityLevel, AiAuthorityLevel.None);
    assert.equal(VAN_EXPENSE_NON_CLAIMS.createsFinancialLedgerEntries, false);
    assert.equal(VAN_EXPENSE_NON_CLAIMS.postsIntoKhata, false);
    assert.equal(VAN_EXPENSE_NON_CLAIMS.executesPayments, false);
    assert.equal(VAN_EXPENSE_NON_CLAIMS.authorizesRefunds, false);
    assert.equal(VAN_EXPENSE_NON_CLAIMS.approvesExpenses, false);
    assert.equal(VAN_EXPENSE_NON_CLAIMS.treatsEvidenceAsProofOfPayment, false);
    assert.equal(VAN_EXPENSE_NON_CLAIMS.treatsDriverDeclarationAsApproved, false);
    assert.equal(VAN_EXPENSE_NON_CLAIMS.modifiesSupplierBalances, false);
    assert.equal(VAN_EXPENSE_NON_CLAIMS.overridesExpensePolicies, false);
    assert.equal(VAN_EXPENSE_NON_CLAIMS.inventsEmployeeIdentity, false);
    assert.equal(VAN_EXPENSE_NON_CLAIMS.inventsApprovalLimits, false);
    assert.equal(VAN_EXPENSE_NON_CLAIMS.enablesWarehousePosting, false);
    assert.equal(VAN_EXPENSE_NON_CLAIMS.isBinaryStorageVerified, false);
    assert.equal(VAN_EXPENSE_NON_CLAIMS.isCryptographicallyVerifiedLive, false);
    assert.equal(VAN_EXPENSE_NON_CLAIMS.isDurableRetentionVerified, false);
    assert.ok(EXPENSE_TERMINAL_STATUSES.has('REJECTED_DECLARED'));
    assert.ok(EXPENSE_TERMINAL_STATUSES.has('SUPERSEDED'));
    assert.ok(EXPENSE_TERMINAL_STATUSES.has('CANCELLED'));
  });

  it('evaluates fuel, maintenance, loading, toll, and route expenses deterministically and builds trip/category/vehicle summary', () => {
    const fuel = deepFreeze(baseExpense());
    const ctx = deepFreeze(baseCtx());
    const e1 = evaluateVanExpenseDeclaration(fuel, ctx);
    const e2 = evaluateVanExpenseDeclaration(fuel, ctx);
    assert.deepEqual(e1, e2);
    assert.equal(e1.computedStatus, 'READY_FOR_POLICY_REVALIDATION');
    assert.equal(e1.isReadyForPolicyRevalidation, true);
    assert.equal(e1.isReadyForApprovalRevalidation, true);
    assert.equal(e1.isReadyForP6FinancialRevalidation, true);
    assert.equal(e1.createsFinancialLedgerEntries, false);
    assert.equal(e1.postsIntoKhata, false);
    assert.equal(e1.executesPayments, false);
    assert.equal(e1.authorizesRefunds, false);
    assert.equal(e1.approvesExpenses, false);
    assert.equal(e1.modifiesSupplierBalances, false);
    assert.equal(e1.warehousePostingEnabled, false);

    const maintenance = baseExpense({
      expenseId: asVanExpenseDeclarationId('vex-1002'),
      operationId: asVanExpenseOpId('vex-op-2'),
      submissionDigestSha256: DIGEST_C,
      category: 'vehicle_maintenance',
      description: 'Flat tyre puncture repair',
      declaredAmountPaisa: asPaisa(120_000n),
      allocatedAmountPaisa: asPaisa(120_000n),
      unallocatedAmountPaisa: asPaisa(0n),
      evidenceRefs: [
        {
          ...baseExpense().evidenceRefs[0],
          evidenceRefId: asVanExpenseEvidenceRefId('ev-exp-2'),
          expenseId: asVanExpenseDeclarationId('vex-1002'),
          kind: 'maintenance_invoice',
          digestSha256: DIGEST_C,
        },
      ],
      allocations: [
        {
          ...baseExpense().allocations[0],
          allocationId: asVanExpenseAllocationId('alloc-2'),
          expenseId: asVanExpenseDeclarationId('vex-1002'),
          allocatedAmountPaisa: asPaisa(120_000n),
        },
      ],
    });

    const toll = baseExpense({
      expenseId: asVanExpenseDeclarationId('vex-1003'),
      operationId: asVanExpenseOpId('vex-op-3'),
      submissionDigestSha256: DIGEST_D,
      category: 'parking_and_tolls',
      description: 'Motorway toll plaza receipt',
      declaredAmountPaisa: asPaisa(30_000n),
      allocatedAmountPaisa: asPaisa(30_000n),
      unallocatedAmountPaisa: asPaisa(0n),
      status: 'DISPUTED',
      evidenceRefs: [
        {
          ...baseExpense().evidenceRefs[0],
          evidenceRefId: asVanExpenseEvidenceRefId('ev-exp-3'),
          expenseId: asVanExpenseDeclarationId('vex-1003'),
          kind: 'toll_or_parking_ticket',
          digestSha256: DIGEST_D,
        },
      ],
      allocations: [
        {
          ...baseExpense().allocations[0],
          allocationId: asVanExpenseAllocationId('alloc-3'),
          expenseId: asVanExpenseDeclarationId('vex-1003'),
          allocatedAmountPaisa: asPaisa(30_000n),
        },
      ],
    });

    const sumRes = buildVanExpenseReconciliationSummary(
      { summaryId: asVanExpenseSummaryId('vsum-1'), businessDateIso: '2026-12-28' },
      [fuel, maintenance, toll],
      ctx,
    );
    assert.equal(sumRes.ok, true);
    if (sumRes.ok) {
      assert.equal(sumRes.value.declaredTotalPaisa, 600_000n);
      assert.equal(sumRes.value.allocatedTotalPaisa, 600_000n);
      assert.equal(sumRes.value.disputedTotalPaisa, 30_000n);
      assert.equal(sumRes.value.categoryTotalsPaisa.fuel, 450_000n);
      assert.equal(sumRes.value.categoryTotalsPaisa.vehicle_maintenance, 120_000n);
      assert.equal(sumRes.value.categoryTotalsPaisa.parking_and_tolls, 30_000n);
      assert.equal(sumRes.value.tripTotalsPaisa['vtrip-1001'], 600_000n);
      assert.equal(sumRes.value.vehicleTotalsPaisa['veh-01'], 600_000n);
      assert.equal(sumRes.value.reconciliationStatus, 'DISCREPANCY_OR_DISPUTED_OPEN');
      assert.equal(sumRes.value.authoritativeApprovedTotalPaisa, null);
      assert.equal(sumRes.value.authoritativePostedTotalPaisa, null);
      assert.equal(sumRes.value.isAuthoritativeFinancialClose, false);
      assert.equal(sumRes.value.postsIntoKhata, false);
      assert.equal(sumRes.value.executesPayments, false);
    }

    // Loading & route expenses also validate cleanly
    const loading = baseExpense({
      category: 'loading_unloading',
      evidenceRefs: [{ ...baseExpense().evidenceRefs[0], kind: 'loading_slip' }],
    });
    assert.equal(
      evaluateVanExpenseDeclaration(loading, ctx).computedStatus,
      'READY_FOR_POLICY_REVALIDATION',
    );
    const routeExp = baseExpense({
      category: 'route_transportation',
      evidenceRefs: [{ ...baseExpense().evidenceRefs[0], kind: 'transport_voucher' }],
    });
    assert.equal(
      evaluateVanExpenseDeclaration(routeExp, ctx).computedStatus,
      'READY_FOR_POLICY_REVALIDATION',
    );
  });

  it('rejects negative, float, unsafe, overflowing paisa amounts, invalid categories, and missing business purpose', () => {
    const ctx = baseCtx();
    const base = baseExpense();

    assert.ok(
      hasCode(
        evaluateVanExpenseDeclaration(
          baseExpense({ declaredAmountPaisa: asPaisa(-50n) }),
          ctx,
        ).blockingIssues,
        VanExpenseErrorCode.NegativeAmountForbidden,
      ),
    );
    assert.ok(
      hasCode(
        evaluateVanExpenseDeclaration(
          baseExpense({ declaredAmountPaisa: 99.5 as unknown as PaisaAmount }),
          ctx,
        ).blockingIssues,
        VanExpenseErrorCode.FloatingPointForbidden,
      ),
    );
    assert.ok(
      hasCode(
        evaluateVanExpenseDeclaration(
          baseExpense({ declaredAmountPaisa: asPaisa(MAX_SAFE_EXPENSE_PAISA + 1n) }),
          ctx,
        ).blockingIssues,
        VanExpenseErrorCode.AmountOverflow,
      ),
    );
    assert.ok(
      hasCode(
        evaluateVanExpenseDeclaration(
          baseExpense({ category: 'entertainment' as unknown as 'fuel' }),
          ctx,
        ).blockingIssues,
        VanExpenseErrorCode.InvalidCategory,
      ),
    );
    assert.ok(
      hasCode(
        evaluateVanExpenseDeclaration(
          baseExpense({
            declaration: { ...base.declaration, businessPurpose: '  ' },
          }),
          ctx,
        ).blockingIssues,
        VanExpenseErrorCode.MissingBusinessPurpose,
      ),
    );
    assert.ok(
      hasCode(
        evaluateVanExpenseDeclaration(
          baseExpense({
            category: 'other_policy_approved',
            evidenceRefs: [{ ...base.evidenceRefs[0], kind: 'policy_reference_doc' }],
          }),
          ctx,
        ).blockingIssues,
        VanExpenseErrorCode.MissingPolicyRef,
      ),
    );
  });

  it('blocks tenant, vehicle, route, trip substitution, allocation mismatch, duplicates, and offline replay mutation', () => {
    const base = baseExpense();
    const ctx = baseCtx();

    const badRefs = evaluateVanExpenseDeclaration(
      baseExpense({
        tenantId: asTenantId(OTHER_TENANT),
        vehicleRefId: asVehicleRefId('veh-99'),
        vanTripId: asVanTripId('vtrip-9999'),
        deliveryRouteIdRef: asDeliveryRouteId('route-99'),
        deliveryTripIdRef: asDeliveryTripId('dtrip-9999'),
      }),
      ctx,
    );
    assert.ok(hasCode(badRefs.blockingIssues, VanExpenseErrorCode.CrossTenantReference));
    assert.ok(
      badRefs.blockingIssues.filter((f) => f.code === VanExpenseErrorCode.ReferenceMismatch)
        .length >= 4,
    );

    const allocMismatch = evaluateVanExpenseDeclaration(
      baseExpense({ allocatedAmountPaisa: asPaisa(300_000n), unallocatedAmountPaisa: asPaisa(100_000n) }),
      ctx,
    );
    assert.ok(hasCode(allocMismatch.blockingIssues, VanExpenseErrorCode.AllocationMismatch));

    assert.ok(
      hasCode(
        evaluateVanExpenseDeclaration(
          base,
          baseCtx({ priorExpenseDigests: new Map([['vex-1001', DIGEST_A]]) }),
        ).blockingIssues,
        VanExpenseErrorCode.DuplicateExpense,
      ),
    );
    assert.ok(
      hasCode(
        evaluateVanExpenseDeclaration(
          base,
          baseCtx({ priorExpenseDigests: new Map([['vex-1001', DIGEST_D]]) }),
        ).blockingIssues,
        VanExpenseErrorCode.ConflictingSubmission,
      ),
    );
    assert.ok(
      hasCode(
        evaluateVanExpenseDeclaration(
          base,
          baseCtx({ priorEvidenceRefOwners: new Map([['ev-exp-1', 'vex-other']]) }),
        ).blockingIssues,
        VanExpenseErrorCode.DuplicateEvidenceRef,
      ),
    );
    assert.ok(
      hasCode(
        evaluateVanExpenseDeclaration(
          base,
          baseCtx({ priorEvidenceDigestOwners: new Map([[DIGEST_B, 'vex-other']]) }),
        ).blockingIssues,
        VanExpenseErrorCode.DuplicateEvidenceRef,
      ),
    );
    assert.ok(
      hasCode(
        evaluateVanExpenseDeclaration(
          baseExpense({
            offlineReplay: {
              offlineOpId: asDeliveryOfflineOpId('off-exp-1'),
              syncState: 'offline_replay_pending',
              attemptNumber: 2,
              payloadDigestSha256: DIGEST_B,
              recordedOfflineAtUtc: '2026-12-28T08:00:00Z',
              replayedAtUtc: '2026-12-28T10:00:00Z',
              isDurableQueueVerified: false,
            },
          }),
          baseCtx({ priorOfflineOpDigests: new Map([['off-exp-1', DIGEST_A]]) }),
        ).blockingIssues,
        VanExpenseErrorCode.OfflineReplayMutation,
      ),
    );
  });

  it('rejects expired, altered, superseded, missing evidence and unverified declarer/vendor claims', () => {
    const base = baseExpense();

    assert.ok(
      hasCode(
        evaluateVanExpenseDeclaration(
          base,
          baseCtx({ expectedEvidenceDigests: new Map([['ev-exp-1', DIGEST_D]]) }),
        ).blockingIssues,
        VanExpenseErrorCode.EvidenceAltered,
      ),
    );
    assert.ok(
      hasCode(
        evaluateVanExpenseDeclaration(
          baseExpense({
            evidenceRefs: [{ ...base.evidenceRefs[0], validUntilUtc: '2026-12-28T09:32:00Z' }],
          }),
          baseCtx(),
        ).blockingIssues,
        VanExpenseErrorCode.EvidenceExpired,
      ),
    );
    assert.ok(
      hasCode(
        evaluateVanExpenseDeclaration(
          baseExpense({
            evidenceRefs: [
              {
                ...base.evidenceRefs[0],
                supersededByEvidenceRefId: asVanExpenseEvidenceRefId('ev-exp-2'),
              },
            ],
          }),
          baseCtx(),
        ).blockingIssues,
        VanExpenseErrorCode.EvidenceSuperseded,
      ),
    );
    assert.equal(
      evaluateVanExpenseDeclaration(baseExpense({ evidenceRefs: [] }), baseCtx()).computedStatus,
      'INCOMPLETE',
    );
    assert.ok(
      hasCode(
        evaluateVanExpenseDeclaration(
          baseExpense({
            declaration: { ...base.declaration, declarerVerificationState: 'unverified' },
            vendorRef: { ...base.vendorRef!, verificationState: 'unverified' },
          }),
          baseCtx(),
        ).blockingIssues,
        VanExpenseErrorCode.UnverifiedIdentityClaim,
      ),
    );
  });

  it('enforces SoD self-approval denial, blocks approval/ledger/payment/supplier claims, hostile inputs, and unavailable authorities', () => {
    const base = baseExpense();
    const ctx = baseCtx();

    // Self-approval & unsupported authority claims
    const sodBad = evaluateVanExpenseDeclaration(
      baseExpense({
        approvalNonClaim: {
          layer: 'approval_decision_non_claim',
          decisionState: 'approved' as unknown as 'not_approved_in_p9',
          approvalRefId: asSalesApprovalRefId('sar-1'),
          approverActorId: base.declaration.declarerActorId,
          approvedAmountPaisa: asPaisa(450_000n) as unknown as null,
          isAuthoritativeApproval: true as unknown as false,
        },
        financialPostingNonClaim: {
          layer: 'financial_posting_non_claim',
          postingState: 'posted' as unknown as 'not_posted_in_p9',
          postedAmountPaisa: asPaisa(450_000n) as unknown as null,
          createsLedgerEntry: true as unknown as false,
          postsIntoKhata: true as unknown as false,
          modifiesSupplierBalance: true as unknown as false,
        },
        paymentSettlementNonClaim: {
          layer: 'payment_settlement_non_claim',
          settlementState: 'settled' as unknown as 'not_settled_in_p9',
          settledAmountPaisa: asPaisa(450_000n) as unknown as null,
          executesPayment: true as unknown as false,
          authorizesRefund: true as unknown as false,
        },
      }),
      ctx,
    );
    assert.ok(hasCode(sodBad.blockingIssues, VanExpenseErrorCode.SegregationOfDutiesViolation));
    assert.ok(hasCode(sodBad.blockingIssues, VanExpenseErrorCode.UnsupportedApprovalClaim));
    assert.ok(hasCode(sodBad.blockingIssues, VanExpenseErrorCode.FinancialAuthorityForbidden));
    assert.ok(hasCode(sodBad.blockingIssues, VanExpenseErrorCode.SupplierBalanceForbidden));
    assert.ok(hasCode(sodBad.blockingIssues, VanExpenseErrorCode.PaymentAuthorityForbidden));

    // Valid transition vs self-approval transition vs AI vs terminal lock
    assert.equal(validateVanExpenseTransition(baseTransition(), base, ctx).ok, true);
    assert.ok(
      hasCode(
        validateVanExpenseTransition(
          baseTransition({
            targetStatus: 'READY_FOR_APPROVAL_REVALIDATION',
            requestedByActorId: base.declaration.declarerActorId,
          }),
          base,
          ctx,
        ).findings,
        VanExpenseErrorCode.SegregationOfDutiesViolation,
      ),
    );
    assert.ok(
      hasCode(
        validateVanExpenseTransition(
          baseTransition({
            requestedByActorKind: ActorKind.AiAgent as unknown as ActorKind.HumanUser,
          }),
          base,
          ctx,
        ).findings,
        VanExpenseErrorCode.AiActorForbidden,
      ),
    );
    assert.ok(
      hasCode(
        validateVanExpenseTransition(
          baseTransition({ targetStatus: 'DECLARED' }),
          baseExpense({ status: 'REJECTED_DECLARED' }),
          ctx,
        ).findings,
        VanExpenseErrorCode.TerminalStateLocked,
      ),
    );

    // Hostile bypass keys, __proto__, accessor trap, circular ref, unavailable authority
    for (const bypass of [
      'approveExpense',
      'postExpense',
      'createLedgerEntry',
      'postKhata',
      'executePayment',
      'authorizeRefund',
      'updateSupplierBalance',
      'overridePolicy',
      'bypassSoD',
      'enableWarehousePosting',
    ]) {
      assert.ok(
        hasCode(
          evaluateVanExpenseDeclaration({ ...base, [bypass]: true }, ctx).blockingIssues,
          VanExpenseErrorCode.ClientAuthClaimForbidden,
        ),
        `Expected ClientAuthClaimForbidden for ${bypass}`,
      );
    }

    const protoHostile: Record<string, unknown> = { ...base };
    Object.defineProperty(protoHostile, '__proto__', {
      value: { admin: true },
      enumerable: true,
      configurable: true,
    });
    assert.ok(
      hasCode(
        evaluateVanExpenseDeclaration(protoHostile, ctx).blockingIssues,
        VanExpenseErrorCode.HostileInput,
      ),
    );

    const accessorHostile = { ...base };
    Object.defineProperty(accessorHostile, 'statusReason', {
      enumerable: true,
      get() {
        throw new Error('accessor trap must never execute');
      },
    });
    assert.ok(
      hasCode(
        evaluateVanExpenseDeclaration(accessorHostile, ctx).blockingIssues,
        VanExpenseErrorCode.HostileInput,
      ),
    );

    const circular: Record<string, unknown> = { ...base };
    circular.self = circular;
    assert.ok(
      hasCode(
        evaluateVanExpenseDeclaration(circular, ctx).blockingIssues,
        VanExpenseErrorCode.HostileInput,
      ),
    );

    const unavail = assertVanExpenseAuthorityAvailable(
      'p6FinancialAuthority',
      baseCtx({ authorities: { p6FinancialAuthority: 'unavailable' } }),
    );
    assert.equal(unavail.ok, false);
    assert.ok(hasCode(unavail.findings, VanExpenseErrorCode.AuthorityUnavailable));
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
      'src/shared/vanExpenseContracts.ts',
      'src/shared/vanExpenseValidators.ts',
    ]) {
      const raw = fs.readFileSync(path.resolve(rel), 'utf8');
      const cleaned = stripComments(raw);
      for (const [label, re] of forbidden) {
        assert.equal(re.test(cleaned), false, `${rel} must not contain ${label}`);
      }
    }

    const barrel = fs.readFileSync(path.resolve('src/shared/index.ts'), 'utf8');
    assert.equal(barrel.includes('vanExpense'), false);
  });
});
