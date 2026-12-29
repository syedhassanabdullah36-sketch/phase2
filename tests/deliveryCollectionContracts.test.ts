import assert from 'node:assert/strict';
import fs from 'node:fs';
import { describe, it } from 'node:test';

import {
  COLLECTION_GOVERNANCE_VERSION,
  COLLECTION_NON_CLAIMS,
  COLLECTION_RECOVERY_PLAYBOOKS,
  CollectionErrorCode,
  getCollectionRecoveryPlaybook,
  type CashHandoverProposal,
  type CollectionDeclarationEntry,
  type CollectionRecoveryScenario,
  type EvaluateCollectionSettlementInput,
} from '../src/shared/deliveryCollectionContracts.ts';
import { evaluateCollectionSettlement } from '../src/shared/deliveryCollectionValidators.ts';
import {
  asCollectionDeclarationId,
  asDeliveryAttemptId,
  asDeliveryExceptionId,
  asDeliveryTripId,
  asDeliveryTripStopId,
  asDriverSettlementId,
  asExpectedCollectionId,
  DELIVERY_LOCK_SUB_TIER,
  DELIVERY_PROVISIONAL_PERMISSIONS,
} from '../src/shared/deliveryContracts.ts';
import { asPaisa } from '../src/shared/money.ts';
import type { OutletId } from '../src/shared/outletIdentityContracts.ts';
import type { CustomerId } from '../src/shared/partyIdentityContracts.ts';
import type { InvoiceId, PaymentReceiptId, SalesOrderId } from '../src/shared/salesOrderContracts.ts';
import { ActorKind, type ActorId, type TenantId } from '../src/shared/security.ts';

const TENANT = 'tenant-a' as TenantId;
const OTHER_TENANT = 'tenant-b' as TenantId;
const TRIP_1 = asDeliveryTripId('trip-101');
const STOP_1 = asDeliveryTripStopId('stop-201');
const ATT_1 = asDeliveryAttemptId('att-301');
const CUST_1 = 'cust-401' as CustomerId;
const OUTLET_1 = 'outlet-501' as OutletId;
const SO_1 = 'so-601' as SalesOrderId;
const INV_1 = 'inv-701' as InvoiceId;
const EXP_1 = asExpectedCollectionId('exp-801');
const DECL_1 = asCollectionDeclarationId('decl-901');
const DECL_2 = asCollectionDeclarationId('decl-902');
const SETT_1 = asDriverSettlementId('sett-1001');
const EXC_1 = asDeliveryExceptionId('exc-1101');
const RCPT_1 = 'rcpt-1201' as PaymentReceiptId;

const PROPOSER = 'actor-proposer' as ActorId;
const COLLECTOR = 'actor-collector' as ActorId;
const RECEIVER = 'actor-receiver' as ActorId;
const VERIFIER = 'actor-verifier' as ActorId;
const APPROVER = 'actor-approver' as ActorId;

const HASH_A = 'a'.repeat(64);
const HASH_B = 'b'.repeat(64);
const DIGEST_1 = '1'.repeat(64);
const DIGEST_2 = '2'.repeat(64);
const TS = '2026-12-27T10:00:00.000Z';

function makeDeclaration(
  overrides: Partial<CollectionDeclarationEntry> = {},
): CollectionDeclarationEntry {
  return {
    declarationId: DECL_1,
    declarationTenantId: TENANT,
    tripId: TRIP_1,
    tripTenantId: TENANT,
    stopId: STOP_1,
    attemptId: ATT_1,
    customerId: CUST_1,
    customerTenantId: TENANT,
    outletId: OUTLET_1,
    salesOrderId: SO_1,
    invoiceId: INV_1,
    expectedCollectionId: EXP_1,
    expectedTenantId: TENANT,
    declarationAttemptNumber: 1,
    declarationVersion: 1,
    expectedDeclarationVersion: 1,
    expectedCurrency: 'PKR',
    expectedAmountPaisa: asPaisa(500_000n), // PKR 5,000.00
    declaredCurrency: 'PKR',
    declaredAmountPaisa: asPaisa(500_000n),
    paymentMethod: 'cash',
    nonCashMetadata: null,
    evidenceRefs: [
      {
        evidenceId: 'ev-1',
        kind: 'cash_count_sheet',
        referenceKey: 'evidence://trip-101/ev-1',
        sha256Digest: DIGEST_1,
        recordedAtUtc: TS,
      },
    ],
    excessAuthorityEvidenceRef: null,
    disputeRefId: null,
    discrepancyReason: null,
    collectorDeclaredAtUtc: TS,
    ...overrides,
  };
}

function makeHandover(overrides: Partial<CashHandoverProposal> = {}): CashHandoverProposal {
  return {
    settlementId: SETT_1,
    settlementTenantId: TENANT,
    currency: 'PKR',
    proposedHandoverAmountPaisa: asPaisa(500_000n),
    receiverAcknowledged: true,
    receiverCountedAmountPaisa: asPaisa(500_000n),
    receiverAckEvidenceRef: 'ack://trip-101/ho-1',
    verifierCountedAmountPaisa: asPaisa(500_000n),
    verifierEvidenceRef: 'verify://trip-101/count-1',
    financialAuthorityAckRef: null,
    financialAuthorityAcceptedAmountPaisa: null,
    proposedAtUtc: TS,
    acknowledgedAtUtc: TS,
    verifiedAtUtc: TS,
    ...overrides,
  };
}

function makeBaseInput(
  overrides: Partial<EvaluateCollectionSettlementInput> = {},
): EvaluateCollectionSettlementInput {
  return {
    operationId: 'op-col-001',
    requestHashSha256: HASH_A,
    action: 'complete_settlement_review',
    tenantId: TENANT,
    tripId: TRIP_1,
    settlementId: SETT_1,
    settlementVersion: 1,
    expectedSettlementVersion: 1,
    currentWorkflowState: 'verified',
    targetWorkflowState: 'verified_pending_p6_receipt',
    declarations: [makeDeclaration()],
    handover: makeHandover(),
    priorHistory: [],
    financialAuthority: {
      p6PaymentReceiptServiceAvailable: false,
      p6CustomerKhataAvailable: false,
      p6LedgerPostingAvailable: false,
      p6ReceiptPolicyRatified: false,
    },
    actors: {
      proposerActorId: PROPOSER,
      proposerActorKind: ActorKind.HumanUser,
      collectorActorId: COLLECTOR,
      collectorActorKind: ActorKind.HumanUser,
      receiverActorId: RECEIVER,
      receiverActorKind: ActorKind.HumanUser,
      verifierActorId: VERIFIER,
      verifierActorKind: ActorKind.HumanUser,
      approverActorId: APPROVER,
      approverActorKind: ActorKind.HumanUser,
    },
    auth: {
      authResolverAvailable: true,
      tenantContext: {
        tenantId: TENANT,
        isolationMode: 'strict_row_scoped',
        source: 'auth_token',
      },
      principal: {
        actorId: VERIFIER,
        actorKind: ActorKind.HumanUser,
        tenantId: TENANT,
        roleIds: ['cashier_verifier'],
        permissions: [
          DELIVERY_PROVISIONAL_PERMISSIONS.COLLECTION_DECLARE,
          DELIVERY_PROVISIONAL_PERMISSIONS.SETTLEMENT_VERIFY,
          DELIVERY_PROVISIONAL_PERMISSIONS.EXCEPTION_RESOLVE,
        ],
      },
    },
    reason: 'Cash handover verified cleanly.',
    evidenceKeys: ['settlement_proposal_ref'],
    referenceKeys: ['declaration_id', 'settlement_id'],
    evaluatedAtUtc: TS,
    ...overrides,
  };
}

function hasCode(result: ReturnType<typeof evaluateCollectionSettlement>, code: CollectionErrorCode) {
  return result.issues.some((i) => i.code === code);
}

describe('P8.14 Cash Collection & Delivery Settlement Evidence', () => {
  it('evaluates a valid non-posting settlement review with distinct layers and non-claims', () => {
    const res = evaluateCollectionSettlement(makeBaseInput());
    assert.equal(res.allowed, true);
    assert.equal(res.governanceVersion, COLLECTION_GOVERNANCE_VERSION);
    assert.equal(res.lockSubTier, DELIVERY_LOCK_SUB_TIER);
    assert.equal(res.lockSubTier, '5.75');
    assert.equal(res.warehousePostingFlag, 'WAREHOUSE_POSTING_DISABLED');
    assert.equal(res.nextSettlementVersion, 2);

    // 6 distinct monetary layers — never inferred or collapsed.
    assert.equal(res.amountLayers.amountExpectedPaisa, 500_000n);
    assert.equal(res.amountLayers.amountDeclaredCollectedPaisa, 500_000n);
    assert.equal(res.amountLayers.amountPhysicallyHandedOverPaisa, 500_000n);
    assert.equal(res.amountLayers.amountIndependentlyVerifiedPaisa, 500_000n);
    assert.equal(res.amountLayers.amountAcceptedByFinancialAuthorityPaisa, null);
    assert.equal(res.amountLayers.amountPostedToLedgerPaisa, null);

    // 8 separated custody governance stages.
    assert.equal(res.custodyStages.collectorDeclarationPresent, true);
    assert.equal(res.custodyStages.supportingEvidencePresent, true);
    assert.equal(res.custodyStages.cashHandoverProposalPresent, true);
    assert.equal(res.custodyStages.receivingActorAcknowledged, true);
    assert.equal(res.custodyStages.physicalVerificationPresent, true);
    assert.equal(res.custodyStages.settlementReviewCompleted, true);
    assert.equal(res.custodyStages.financialAuthorityAcknowledgementRefPresent, false);

    // Financial authority remains unavailable; settlement stays unresolved.
    assert.equal(res.reconciliation.financialAuthorityUnavailable, true);
    assert.equal(res.reconciliation.unresolvedSettlement, true);
    assert.equal(res.reconciliation.varianceClassification, 'exact_match');
    assert.equal(res.reconciliation.remainingExpectedBalancePaisa, 0n);
    assert.equal(res.reconciliation.discrepancyDeltaPaisa, 0n);

    // Explicit non-claims.
    assert.equal(res.issuesReceipt, false);
    assert.equal(res.mutatesCustomerKhata, false);
    assert.equal(res.postsLedger, false);
    assert.equal(res.executesSettlement, false);
    assert.equal(res.mutatesInvoiceOrReceivable, false);
    assert.equal(res.integratesBankOrPaymentGateway, false);
    assert.equal(res.driverDeclarationIsCompanyReceipt, false);
    assert.equal(res.handoverAckIsFinancialPosting, false);
    assert.equal(res.nonCashEvidenceIsClearedFunds, false);
    assert.equal(res.autoWritesOffVariance, false);
    assert.equal(res.enablesWarehousePosting, false);
    assert.equal(res.mutatesP5OrP6Authority, false);
    assert.equal(res.isLiveAuthorization, false);
    assert.equal(res.isPersisted, false);
    assert.equal(res.hasFinancialPosting, false);
    assert.equal(COLLECTION_NON_CLAIMS.postsLedger, false);
  });

  it('rejects cross-tenant references across declarations, customers, trips, and handover', () => {
    const res = evaluateCollectionSettlement(
      makeBaseInput({
        declarations: [
          makeDeclaration({
            declarationTenantId: OTHER_TENANT,
            customerTenantId: OTHER_TENANT,
          }),
        ],
        handover: makeHandover({ settlementTenantId: OTHER_TENANT }),
      }),
    );
    assert.equal(res.allowed, false);
    assert.equal(hasCode(res, CollectionErrorCode.CrossTenantMismatch), true);
  });

  it('rejects negative amounts and JS floating-point / number values', () => {
    const negRes = evaluateCollectionSettlement(
      makeBaseInput({
        declarations: [makeDeclaration({ declaredAmountPaisa: asPaisa(-100n) })],
      }),
    );
    assert.equal(negRes.allowed, false);
    assert.equal(hasCode(negRes, CollectionErrorCode.NegativeAmountForbidden), true);

    const floatRes = evaluateCollectionSettlement(
      makeBaseInput({
        declarations: [
          makeDeclaration({ declaredAmountPaisa: 1234.56 as unknown as ReturnType<typeof asPaisa> }),
        ],
      }),
    );
    assert.equal(floatRes.allowed, false);
    assert.equal(hasCode(floatRes, CollectionErrorCode.FloatingPointForbidden), true);

    const intNumberRes = evaluateCollectionSettlement(
      makeBaseInput({
        handover: makeHandover({
          verifierCountedAmountPaisa: 500000 as unknown as ReturnType<typeof asPaisa>,
        }),
      }),
    );
    assert.equal(intNumberRes.allowed, false);
    assert.equal(hasCode(intNumberRes, CollectionErrorCode.FloatingPointForbidden), true);
  });

  it('rejects currency mismatches and non-PKR currencies', () => {
    const res = evaluateCollectionSettlement(
      makeBaseInput({
        declarations: [
          makeDeclaration({
            declaredCurrency: 'USD' as unknown as 'PKR',
          }),
        ],
        handover: makeHandover({ currency: 'EUR' as unknown as 'PKR' }),
      }),
    );
    assert.equal(res.allowed, false);
    assert.equal(hasCode(res, CollectionErrorCode.CurrencyMismatch), true);
  });

  it('prevents duplicate declarations, duplicate attempts, duplicate evidence digests, and double counting', () => {
    const dupBatch = evaluateCollectionSettlement(
      makeBaseInput({
        declarations: [
          makeDeclaration({ declarationId: DECL_1, declarationAttemptNumber: 1 }),
          makeDeclaration({
            declarationId: DECL_1,
            declarationAttemptNumber: 1,
            evidenceRefs: [
              {
                evidenceId: 'ev-1',
                kind: 'cash_count_sheet',
                referenceKey: 'evidence://trip-101/ev-1',
                sha256Digest: DIGEST_1,
                recordedAtUtc: TS,
              },
            ],
          }),
        ],
      }),
    );
    assert.equal(dupBatch.allowed, false);
    assert.equal(hasCode(dupBatch, CollectionErrorCode.DoubleCountingForbidden), true);
    assert.equal(dupBatch.reconciliation.duplicatePaymentEvidenceDetected, true);

    const priorDup = evaluateCollectionSettlement(
      makeBaseInput({
        priorHistory: [
          {
            declarationId: DECL_1,
            expectedCollectionId: EXP_1,
            declarationAttemptNumber: 1,
            declaredCurrency: 'PKR',
            declaredAmountPaisa: asPaisa(200_000n),
            handedOverAmountPaisa: null,
            verifiedAmountPaisa: null,
            paymentMethod: 'cash',
            evidenceDigests: [DIGEST_1],
            handoverId: null,
            recordedAtUtc: TS,
            status: 'active',
          },
        ],
      }),
    );
    assert.equal(priorDup.allowed, false);
    assert.equal(hasCode(priorDup, CollectionErrorCode.DuplicateCollection), true);

    const conflict = evaluateCollectionSettlement(
      makeBaseInput({
        priorOperationHashes: new Map([['op-col-001', HASH_B]]),
      }),
    );
    assert.equal(conflict.allowed, false);
    assert.equal(hasCode(conflict, CollectionErrorCode.IdempotencyPayloadConflict), true);

    const replay = evaluateCollectionSettlement(
      makeBaseInput({
        action: 'record_declaration',
        currentWorkflowState: 'declared',
        targetWorkflowState: 'declared',
        handover: null,
        priorOperationHashes: new Map([['op-col-001', HASH_A]]),
      }),
    );
    assert.equal(replay.idempotentReplay, true);
    assert.equal(replay.allowed, true);
  });

  it('tracks partial collection across multiple attempts without double counting', () => {
    const res = evaluateCollectionSettlement(
      makeBaseInput({
        action: 'record_declaration',
        currentWorkflowState: 'declared',
        targetWorkflowState: 'pending_verification',
        handover: null,
        evidenceKeys: ['declaration_amount_ref'],
        referenceKeys: ['declaration_id', 'expected_collection_id', 'trip_id'],
        declarations: [
          makeDeclaration({
            declarationId: DECL_2,
            declarationAttemptNumber: 2,
            declaredAmountPaisa: asPaisa(150_000n),
            evidenceRefs: [
              {
                evidenceId: 'ev-2',
                kind: 'cash_count_sheet',
                referenceKey: 'evidence://trip-101/ev-2',
                sha256Digest: DIGEST_2,
                recordedAtUtc: TS,
              },
            ],
          }),
        ],
        priorHistory: [
          {
            declarationId: DECL_1,
            expectedCollectionId: EXP_1,
            declarationAttemptNumber: 1,
            declaredCurrency: 'PKR',
            declaredAmountPaisa: asPaisa(200_000n),
            handedOverAmountPaisa: asPaisa(200_000n),
            verifiedAmountPaisa: asPaisa(200_000n),
            paymentMethod: 'cash',
            evidenceDigests: [DIGEST_1],
            handoverId: SETT_1,
            recordedAtUtc: TS,
            status: 'active',
          },
          {
            // Rejected prior attempt must NOT be double counted in active cumulative sum.
            declarationId: asCollectionDeclarationId('decl-rej'),
            expectedCollectionId: EXP_1,
            declarationAttemptNumber: 99,
            declaredCurrency: 'PKR',
            declaredAmountPaisa: asPaisa(500_000n),
            handedOverAmountPaisa: null,
            verifiedAmountPaisa: null,
            paymentMethod: 'cash',
            evidenceDigests: [],
            handoverId: null,
            recordedAtUtc: TS,
            status: 'rejected',
          },
        ],
      }),
    );
    assert.equal(res.allowed, true);
    assert.equal(res.reconciliation.varianceClassification, 'partial_collection');
    assert.equal(res.reconciliation.remainingExpectedBalancePaisa, 150_000n); // 500k - 200k - 150k
    assert.equal(res.reconciliation.unresolvedSettlement, true);
    // Handover/verification MUST NOT be inferred from declaration.
    assert.equal(res.amountLayers.amountPhysicallyHandedOverPaisa, null);
    assert.equal(res.amountLayers.amountIndependentlyVerifiedPaisa, null);
  });

  it('blocks excess collection without explicit upstream authority evidence', () => {
    const blocked = evaluateCollectionSettlement(
      makeBaseInput({
        declarations: [makeDeclaration({ declaredAmountPaisa: asPaisa(550_000n) })],
        handover: makeHandover({
          proposedHandoverAmountPaisa: asPaisa(550_000n),
          receiverCountedAmountPaisa: asPaisa(550_000n),
          verifierCountedAmountPaisa: asPaisa(550_000n),
        }),
      }),
    );
    assert.equal(blocked.allowed, false);
    assert.equal(hasCode(blocked, CollectionErrorCode.ExcessCollectionWithoutAuthority), true);
    assert.equal(blocked.reconciliation.varianceClassification, 'excess_collection_unauthorized');

    const authorized = evaluateCollectionSettlement(
      makeBaseInput({
        declarations: [
          makeDeclaration({
            declaredAmountPaisa: asPaisa(550_000n),
            excessAuthorityEvidenceRef: 'p6-overpay-auth://trip-101/01',
          }),
        ],
        handover: makeHandover({
          proposedHandoverAmountPaisa: asPaisa(550_000n),
          receiverCountedAmountPaisa: asPaisa(550_000n),
          verifierCountedAmountPaisa: asPaisa(550_000n),
        }),
      }),
    );
    assert.equal(authorized.allowed, true);
    assert.equal(authorized.reconciliation.varianceClassification, 'excess_collection_authorized');
  });

  it('detects cash shortfall, cash surplus, and collector/receiver disagreement without auto-write-off', () => {
    const shortfallNoDispute = evaluateCollectionSettlement(
      makeBaseInput({
        handover: makeHandover({
          verifierCountedAmountPaisa: asPaisa(470_000n),
        }),
        reason: null,
      }),
    );
    assert.equal(shortfallNoDispute.allowed, false);
    assert.equal(hasCode(shortfallNoDispute, CollectionErrorCode.CashVarianceUnresolved), true);
    assert.equal(shortfallNoDispute.reconciliation.discrepancyDeltaPaisa, -30_000n);

    const surplusWithDispute = evaluateCollectionSettlement(
      makeBaseInput({
        action: 'flag_discrepancy',
        currentWorkflowState: 'pending_verification',
        targetWorkflowState: 'discrepancy',
        evidenceKeys: ['cashier_count_ref', 'variance_reason'],
        referenceKeys: ['declaration_id', 'exception_id'],
        declarations: [
          makeDeclaration({
            disputeRefId: EXC_1,
            discrepancyReason: 'Extra PKR 200 note counted at dock.',
          }),
        ],
        handover: makeHandover({
          verifierCountedAmountPaisa: asPaisa(520_000n),
        }),
        reason: 'Surplus recorded for audit review.',
      }),
    );
    assert.equal(surplusWithDispute.allowed, true);
    assert.equal(surplusWithDispute.reconciliation.varianceClassification, 'cash_surplus');
    assert.equal(surplusWithDispute.reconciliation.discrepancyDeltaPaisa, 20_000n);
    assert.equal(surplusWithDispute.autoWritesOffVariance, false);

    const disagreement = evaluateCollectionSettlement(
      makeBaseInput({
        handover: makeHandover({
          proposedHandoverAmountPaisa: asPaisa(500_000n),
          receiverCountedAmountPaisa: asPaisa(480_000n),
          verifierCountedAmountPaisa: asPaisa(480_000n),
        }),
      }),
    );
    assert.equal(disagreement.allowed, false);
    assert.equal(hasCode(disagreement, CollectionErrorCode.CollectorReceiverDisagreement), true);
    assert.equal(
      disagreement.reconciliation.varianceClassification,
      'collector_receiver_disagreement',
    );
  });

  it('rejects missing handover acknowledgement and non-cash cleared-funds or secret claims', () => {
    const missingAck = evaluateCollectionSettlement(
      makeBaseInput({
        handover: makeHandover({
          receiverAcknowledged: false,
          receiverCountedAmountPaisa: null,
        }),
      }),
    );
    assert.equal(missingAck.allowed, false);
    assert.equal(hasCode(missingAck, CollectionErrorCode.MissingHandoverAcknowledgement), true);
    assert.equal(missingAck.amountLayers.amountPhysicallyHandedOverPaisa, null);

    const badNonCash = evaluateCollectionSettlement(
      makeBaseInput({
        declarations: [
          makeDeclaration({
            paymentMethod: 'cheque',
            nonCashMetadata: {
              instrumentKind: 'cheque',
              maskedInstrumentRef: 'PK36SCBL0000001123456702',
              bankOrProviderCode: 'CVV 123',
              instrumentDateIso: '2026-12-27',
              claimsFundsAvailable: true,
              claimsBankSettled: true,
            },
          }),
        ],
      }),
    );
    assert.equal(badNonCash.allowed, false);
    assert.equal(hasCode(badNonCash, CollectionErrorCode.SensitiveCredentialForbidden), true);
    assert.equal(hasCode(badNonCash, CollectionErrorCode.NonCashSettlementClaimForbidden), true);
  });

  it('enforces SoD, NO_AI, stale versions, terminal locks, and unavailable financial authority', () => {
    const sod = evaluateCollectionSettlement(
      makeBaseInput({
        actors: {
          proposerActorId: PROPOSER,
          proposerActorKind: ActorKind.HumanUser,
          collectorActorId: COLLECTOR,
          collectorActorKind: ActorKind.HumanUser,
          receiverActorId: COLLECTOR,
          receiverActorKind: ActorKind.HumanUser,
          verifierActorId: COLLECTOR,
          verifierActorKind: ActorKind.HumanUser,
          approverActorId: PROPOSER,
          approverActorKind: ActorKind.HumanUser,
        },
      }),
    );
    assert.equal(sod.allowed, false);
    assert.equal(hasCode(sod, CollectionErrorCode.SodViolation), true);

    const ai = evaluateCollectionSettlement(
      makeBaseInput({
        actors: {
          proposerActorId: PROPOSER,
          proposerActorKind: ActorKind.HumanUser,
          collectorActorId: COLLECTOR,
          collectorActorKind: ActorKind.HumanUser,
          receiverActorId: RECEIVER,
          receiverActorKind: ActorKind.HumanUser,
          verifierActorId: VERIFIER,
          verifierActorKind: ActorKind.AiAgent,
          approverActorId: APPROVER,
          approverActorKind: ActorKind.HumanUser,
        },
      }),
    );
    assert.equal(ai.allowed, false);
    assert.equal(hasCode(ai, CollectionErrorCode.AiActorForbidden), true);

    const stale = evaluateCollectionSettlement(
      makeBaseInput({
        settlementVersion: 3,
        expectedSettlementVersion: 2,
      }),
    );
    assert.equal(stale.allowed, false);
    assert.equal(hasCode(stale, CollectionErrorCode.StaleVersion), true);

    const closeUnavailable = evaluateCollectionSettlement(
      makeBaseInput({
        action: 'close_reconciled',
        currentWorkflowState: 'verified_pending_p6_receipt',
        targetWorkflowState: 'closed_reconciled',
        handover: makeHandover({
          financialAuthorityAckRef: RCPT_1,
          financialAuthorityAcceptedAmountPaisa: asPaisa(500_000n),
        }),
        evidenceKeys: ['p6_receipt_confirmation_ref'],
        referenceKeys: ['settlement_id', 'linked_payment_receipt_ref_id'],
      }),
    );
    assert.equal(closeUnavailable.allowed, false);
    assert.equal(hasCode(closeUnavailable, CollectionErrorCode.FinancialAuthorityUnavailable), true);
    assert.equal(closeUnavailable.amountLayers.amountAcceptedByFinancialAuthorityPaisa, null);
    assert.equal(closeUnavailable.amountLayers.amountPostedToLedgerPaisa, null);

    const claimBreach = evaluateCollectionSettlement(
      makeBaseInput({
        requestedAuthorityClaims: { postsPaymentReceipt: true, postsLedgerEntry: true },
      }),
    );
    assert.equal(claimBreach.allowed, false);
    assert.equal(hasCode(claimBreach, CollectionErrorCode.NonClaimBoundaryBreach), true);
  });

  it('provides all 12 history-preserving recovery playbooks and maintains purity', () => {
    const scenarios: readonly CollectionRecoveryScenario[] = [
      'missing_collection_declaration',
      'duplicate_collection',
      'partial_cash_collection',
      'excess_declaration',
      'cash_shortfall',
      'cash_surplus',
      'collector_receiver_disagreement',
      'interrupted_cash_handover',
      'missing_or_disputed_payment_evidence',
      'non_cash_settlement_unverified',
      'stale_settlement_version',
      'financial_authority_unavailable',
    ];
    assert.equal(Object.keys(COLLECTION_RECOVERY_PLAYBOOKS).length, 12);
    for (const s of scenarios) {
      const pb = getCollectionRecoveryPlaybook(s);
      assert.equal(pb.preservesOriginalDeclarationsAndHistory, true);
      assert.equal(pb.autoWritesOffVariance, false);
      assert.equal(pb.autoIssuesReceipt, false);
      assert.equal(pb.autoPostsLedger, false);
      assert.equal(pb.autoClaimsBankSettlement, false);
    }

    const validatorSrc = fs.readFileSync(
      new URL('../src/shared/deliveryCollectionValidators.ts', import.meta.url),
      'utf8',
    );
    const codeOnly = validatorSrc.replace(/\/\*[\s\S]*?\*\/|\/\/.*/g, '');
    for (const forbidden of [
      'Date.now',
      'new Date',
      'Math.random',
      '.localeCompare',
      'parseFloat',
      '.toFixed',
      'process.env',
      'localStorage',
      'sessionStorage',
      'console.log',
      'eval(',
      'new Function',
    ]) {
      assert.equal(
        codeOnly.includes(forbidden),
        false,
        `Forbidden non-pure token found: ${forbidden}`,
      );
    }
  });
});
