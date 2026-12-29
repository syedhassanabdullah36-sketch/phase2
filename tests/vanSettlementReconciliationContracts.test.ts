import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import type { VehicleRefId } from '../src/shared/custodyContracts.ts';
import { asPaisa, type PaisaAmount } from '../src/shared/money.ts';
import type { CustomerId } from '../src/shared/partyIdentityContracts.ts';
import type { PaymentReceiptId } from '../src/shared/salesOrderContracts.ts';
import { ActorKind, type ActorId, type TenantId } from '../src/shared/security.ts';
import {
  asVanCashReconciliationId,
  asVanTripId,
  asVanTripSettlementId,
} from '../src/shared/vanSalesContracts.ts';
import {
  MAX_SAFE_SETTLEMENT_PAISA,
  VAN_SETTLEMENT_RECON_CONTRACT_VERSION,
  VAN_SETTLEMENT_RECON_NON_CLAIMS,
  VAN_SETTLEMENT_TERMINAL_STATUSES,
  VanSettlementReconErrorCode,
  asVanSettlementAuthorityConfirmationId,
  asVanSettlementEvidenceId,
  asVanSettlementSessionId,
  asVanSettlementTxnId,
  type TransitionVanSettlementRequest,
  type VanSettlementAuthorityAvailability,
  type VanSettlementEvidenceRef,
  type VanSettlementSessionRecord,
  type VanSettlementTxnEntry,
} from '../src/shared/vanSettlementReconciliationContracts.ts';
import {
  assertVanSettlementAuthorityAvailable,
  validateAndReconcileVanSettlement,
  validateVanSettlementTransition,
} from '../src/shared/vanSettlementReconciliationValidators.ts';

const TENANT_A = 'tenant-alpha-01' as TenantId;
const TENANT_B = 'tenant-beta-02' as TenantId;
const VEHICLE_1 = 'veh-van-01' as VehicleRefId;
const TRIP_1 = asVanTripId('trip-van-01');
const COLLECTOR = 'actor-driver-01' as ActorId;
const CUST_1 = 'cust-001' as CustomerId;
const CUST_2 = 'cust-002' as CustomerId;
const T_OPEN = '2026-12-28T06:00:00Z';
const T_MID = '2026-12-28T12:00:00Z';
const T_CLOSE = '2026-12-28T19:00:00Z';

const BASE_CTX = {
  expectedTenantId: TENANT_A,
  expectedVehicleRefId: VEHICLE_1,
  currentAsOfUtc: T_CLOSE,
};

function digest(charSeed: string): string {
  return charSeed.repeat(64).slice(0, 64);
}

function makeEv(
  id: string,
  hexChar: string,
  overrides: Partial<VanSettlementEvidenceRef> = {},
): VanSettlementEvidenceRef {
  return {
    evidenceId: asVanSettlementEvidenceId(id),
    tenantId: TENANT_A,
    kind: 'p6_receipt_query_ref',
    referenceId: `ref-${id}`,
    digestSha256: digest(hexChar),
    capturedAtUtc: T_MID,
    isAuthoritativeReceipt: false,
    ...overrides,
  };
}

function makeTxn(
  id: string,
  kind: VanSettlementTxnEntry['kind'],
  amountPaisa: PaisaAmount,
  overrides: Partial<VanSettlementTxnEntry> = {},
): VanSettlementTxnEntry {
  return {
    txnId: asVanSettlementTxnId(id),
    tenantId: TENANT_A,
    vehicleRefId: VEHICLE_1,
    collectorActorId: COLLECTOR,
    collectorPartyId: null,
    customerId: CUST_1,
    kind,
    paymentMethod: 'cash',
    currency: 'PKR',
    amountPaisa,
    verificationTier: 'authoritative_confirmed',
    paidFromVanCash: true,
    isUnknownOutcome: false,
    occurredAtUtc: T_MID,
    evidenceRefs: [],
    ...overrides,
  };
}

function makeSession(
  transactions: VanSettlementTxnEntry[],
  overrides: Partial<VanSettlementSessionRecord> = {},
): VanSettlementSessionRecord {
  return {
    contractVersion: VAN_SETTLEMENT_RECON_CONTRACT_VERSION,
    sessionId: asVanSettlementSessionId('settle-sess-001'),
    settlementId: asVanTripSettlementId('trip-settle-001'),
    cashReconciliationId: asVanCashReconciliationId('cash-recon-001'),
    stockReconciliationId: null,
    stockReconSessionId: null,
    tenantId: TENANT_A,
    vanTripId: TRIP_1,
    vehicleRefId: VEHICLE_1,
    collectorActorId: COLLECTOR,
    collectorPartyId: null,
    currency: 'PKR',
    version: 1,
    status: 'READY_FOR_REVIEW',
    openedAtUtc: T_OPEN,
    closedAtUtc: T_CLOSE,
    preparedByActorId: COLLECTOR,
    preparedByActorKind: ActorKind.HumanUser,
    transactions,
    authorityConfirmationRef: null,
    review: null,
    authorityNonClaims: VAN_SETTLEMENT_RECON_NON_CLAIMS,
    ...overrides,
  };
}

function hasCode(
  res: { readonly ok: boolean; readonly findings: readonly { readonly code: string }[] },
  code: VanSettlementReconErrorCode,
): boolean {
  return !res.ok && res.findings.some((f) => f.code === code);
}

test('exact opening-to-closing cash match with verified receipt, expense, refund, and handover', () => {
  // Expected = 50000 + 120000 - 15000 - 5000 - 100000 = 50000 paisa (PKR 500.00)
  const txns: VanSettlementTxnEntry[] = [
    makeTxn('tx-open', 'opening_cash', asPaisa(50_000n)),
    makeTxn('tx-rcpt', 'p6_receipt_ref', asPaisa(120_000n), {
      p6ReceiptId: 'p6-rcpt-001' as PaymentReceiptId,
      matchedTxnId: asVanSettlementTxnId('tx-decl'),
    }),
    makeTxn('tx-decl', 'collection_declaration', asPaisa(120_000n), {
      verificationTier: 'declared',
      matchedTxnId: asVanSettlementTxnId('tx-rcpt'),
    }),
    makeTxn('tx-exp', 'verified_expense_payment', asPaisa(15_000n), {
      paidFromVanCash: true,
    }),
    makeTxn('tx-ref', 'verified_cash_refund', asPaisa(5_000n)),
    makeTxn('tx-hnd', 'confirmed_cash_handover', asPaisa(100_000n)),
    makeTxn('tx-close', 'closing_physical_cash', asPaisa(50_000n)),
  ];
  const res = validateAndReconcileVanSettlement(makeSession(txns), BASE_CTX);
  assert.equal(res.ok, true);
  if (res.ok) {
    assert.equal(res.value.expectedClosingCashPaisa, 50_000n);
    assert.equal(res.value.physicalClosingCashPaisa, 50_000n);
    assert.equal(res.value.cashVariancePaisa, 0n);
    assert.equal(res.value.isBalancedEvidence, true);
    assert.equal(res.value.isAuthoritativelySettled, false);
    assert.equal(res.value.issuesReceipts, false);
    assert.equal(res.value.postsPaymentsOrLedger, false);
    assert.equal(res.value.deductsFromEmployeePay, false);
    assert.equal(res.value.countsByClassification.matched_collection_and_receipt, 2);
    assert.equal(res.value.countsByClassification.matched_expense_and_payment_ref, 1);
    assert.equal(res.value.countsByClassification.confirmed_cash_handover, 1);
  }
});

test('cash shortage and cash surplus calculations are exact signed BigInt paisa', () => {
  const shortage = validateAndReconcileVanSettlement(
    makeSession([
      makeTxn('tx-s-1', 'opening_cash', asPaisa(100_000n)),
      makeTxn('tx-s-2', 'p6_receipt_ref', asPaisa(50_000n), { p6ReceiptId: 'r-1' as PaymentReceiptId }),
      makeTxn('tx-s-3', 'closing_physical_cash', asPaisa(142_500n)), // -7500 paisa
    ]),
    BASE_CTX,
  );
  assert.equal(shortage.ok, true);
  if (shortage.ok) {
    assert.equal(shortage.value.expectedClosingCashPaisa, 150_000n);
    assert.equal(shortage.value.cashVariancePaisa, -7_500n);
    assert.equal(shortage.value.hasDiscrepancies, true);
    assert.equal(shortage.value.isBalancedEvidence, false);
  }

  const surplus = validateAndReconcileVanSettlement(
    makeSession([
      makeTxn('tx-p-1', 'opening_cash', asPaisa(100_000n)),
      makeTxn('tx-p-2', 'closing_physical_cash', asPaisa(105_250n)), // +5250 paisa
    ]),
    BASE_CTX,
  );
  assert.equal(surplus.ok, true);
  if (surplus.ok) {
    assert.equal(surplus.value.cashVariancePaisa, 5_250n);
    assert.equal(surplus.value.hasDiscrepancies, true);
  }
});

test('separates non-cash, unmatched declarations, mismatches, unverified expenses, pending refunds, and unconfirmed handovers', () => {
  const txns: VanSettlementTxnEntry[] = [
    makeTxn('tx-open-1', 'opening_cash', asPaisa(100_000n)),
    // Unmatched collection declaration (missing receipt)
    makeTxn('cd-unmatch', 'collection_declaration', asPaisa(20_000n), {
      verificationTier: 'declared',
    }),
    // Amount / method / customer mismatch against receipt
    makeTxn('cd-mis', 'collection_declaration', asPaisa(30_000n), {
      verificationTier: 'declared',
      paymentMethod: 'cash',
      customerId: CUST_1,
      matchedTxnId: asVanSettlementTxnId('rcpt-mis'),
    }),
    makeTxn('rcpt-mis', 'p6_receipt_ref', asPaisa(25_000n), {
      p6ReceiptId: 'rcpt-mis-1' as PaymentReceiptId,
      paymentMethod: 'bank_transfer',
      customerId: CUST_2,
    }),
    // Non-cash declared payment
    makeTxn('cd-nc', 'collection_declaration', asPaisa(40_000n), {
      verificationTier: 'declared',
      paymentMethod: 'digital_wallet',
    }),
    // Unverified expense declaration (must NOT reduce cash)
    makeTxn('exp-unv', 'expense_declaration', asPaisa(5_000n), {
      verificationTier: 'declared',
    }),
    // Pending refund (must NOT reduce cash)
    makeTxn('ref-pend', 'refund_pending', asPaisa(8_000n), {
      verificationTier: 'declared',
    }),
    // Unconfirmed handover declaration (must NOT reduce cash)
    makeTxn('hnd-unconf', 'handover_declaration', asPaisa(50_000n), {
      verificationTier: 'declared',
    }),
    makeTxn('tx-close-1', 'closing_physical_cash', asPaisa(100_000n)),
  ];

  const res = validateAndReconcileVanSettlement(makeSession(txns), BASE_CTX);
  assert.equal(res.ok, true);
  if (res.ok) {
    // NONE of the unverified/pending/non-cash items alter expected closing cash!
    assert.equal(res.value.expectedClosingCashPaisa, 100_000n);
    assert.equal(res.value.cashVariancePaisa, 0n);
    assert.equal(res.value.nonCashVerifiedRefPaisa, 25_000n);
    assert.equal(res.value.nonCashDeclaredPaisa, 40_000n);
    assert.equal(res.value.unverifiedCollectionDeclaredPaisa, 50_000n);
    assert.equal(res.value.unverifiedExpenseDeclaredPaisa, 5_000n);
    assert.equal(res.value.pendingRefundPaisa, 8_000n);
    assert.equal(res.value.unconfirmedHandoverPaisa, 50_000n);
    assert.equal(res.value.countsByClassification.unmatched_collection_declaration, 2);
    assert.equal(res.value.countsByClassification.missing_receipt_reference, 2);
    assert.equal(res.value.countsByClassification.amount_mismatch, 1);
    assert.equal(res.value.countsByClassification.payment_method_mismatch, 1);
    assert.equal(res.value.countsByClassification.customer_reference_mismatch, 1);
    assert.equal(res.value.countsByClassification.non_cash_payment, 2);
    assert.equal(res.value.countsByClassification.unverified_expense_payment, 1);
    assert.equal(res.value.countsByClassification.pending_refund, 1);
    assert.equal(res.value.countsByClassification.unconfirmed_handover, 1);
    assert.equal(res.value.isBalancedEvidence, false);
  }
});

test('rejects duplicate receipt, duplicate evidence, screenshot-as-receipt, forged declarations, and non-cash physical cash', () => {
  const dupRcpt = makeSession([
    makeTxn('tx-r1', 'p6_receipt_ref', asPaisa(1_000n), { p6ReceiptId: 'dup-r' as PaymentReceiptId }),
    makeTxn('tx-r2', 'p6_receipt_ref', asPaisa(1_000n), { p6ReceiptId: 'dup-r' as PaymentReceiptId }),
  ]);
  assert.equal(
    hasCode(validateAndReconcileVanSettlement(dupRcpt, BASE_CTX), VanSettlementReconErrorCode.DuplicateReceiptRef),
    true,
  );

  const dupEv = makeSession([
    makeTxn('tx-e1', 'opening_cash', asPaisa(1_000n), { evidenceRefs: [makeEv('ev1', 'a')] }),
    makeTxn('tx-e2', 'closing_physical_cash', asPaisa(1_000n), { evidenceRefs: [makeEv('ev2', 'a')] }),
  ]);
  assert.equal(
    hasCode(validateAndReconcileVanSettlement(dupEv, BASE_CTX), VanSettlementReconErrorCode.DuplicateEvidenceDigest),
    true,
  );

  const forgedEv = makeSession([
    makeTxn('fe1', 'opening_cash', asPaisa(1_000n), {
      evidenceRefs: [makeEv('ev-fe', 'b', { isAuthoritativeReceipt: true as unknown as false })],
    }),
  ]);
  assert.equal(
    hasCode(validateAndReconcileVanSettlement(forgedEv, BASE_CTX), VanSettlementReconErrorCode.DeclarationAsAuthoritative),
    true,
  );

  assert.equal(
    hasCode(
      validateAndReconcileVanSettlement(
        makeSession([makeTxn('tx-x1', 'expense_declaration', asPaisa(1_000n), { verificationTier: 'authoritative_confirmed' })]),
        BASE_CTX,
      ),
      VanSettlementReconErrorCode.UnverifiedExpenseAsCashOutflow,
    ),
    true,
  );
  assert.equal(
    hasCode(
      validateAndReconcileVanSettlement(
        makeSession([makeTxn('tx-x2', 'refund_pending', asPaisa(1_000n), { verificationTier: 'authoritative_confirmed' })]),
        BASE_CTX,
      ),
      VanSettlementReconErrorCode.PendingRefundAsCompleted,
    ),
    true,
  );
  assert.equal(
    hasCode(
      validateAndReconcileVanSettlement(
        makeSession([makeTxn('tx-x3', 'handover_declaration', asPaisa(1_000n), { verificationTier: 'authoritative_confirmed' })]),
        BASE_CTX,
      ),
      VanSettlementReconErrorCode.UnconfirmedHandoverAsReceived,
    ),
    true,
  );
  assert.equal(
    hasCode(
      validateAndReconcileVanSettlement(
        makeSession([makeTxn('nc-phys', 'closing_physical_cash', asPaisa(1_000n), { paymentMethod: 'cheque' })]),
        BASE_CTX,
      ),
      VanSettlementReconErrorCode.NonCashInPhysicalCash,
    ),
    true,
  );
});

test('rejects cross-tenant refs, unsafe monetary values, floats, negative amounts, and invalid currency', () => {
  assert.equal(
    hasCode(
      validateAndReconcileVanSettlement(
        makeSession([makeTxn('tx-ct', 'opening_cash', asPaisa(1_000n), { tenantId: TENANT_B })]),
        BASE_CTX,
      ),
      VanSettlementReconErrorCode.TenantMismatch,
    ),
    true,
  );
  assert.equal(
    hasCode(
      validateAndReconcileVanSettlement(
        makeSession([makeTxn('tx-fl', 'opening_cash', 10.5 as unknown as PaisaAmount)]),
        BASE_CTX,
      ),
      VanSettlementReconErrorCode.InvalidMoneyType,
    ),
    true,
  );
  assert.equal(
    hasCode(
      validateAndReconcileVanSettlement(
        makeSession([makeTxn('neg', 'opening_cash', asPaisa(-500n))]),
        BASE_CTX,
      ),
      VanSettlementReconErrorCode.NegativeAmountForbidden,
    ),
    true,
  );
  assert.equal(
    hasCode(
      validateAndReconcileVanSettlement(
        makeSession([makeTxn('tx-ov', 'opening_cash', asPaisa(MAX_SAFE_SETTLEMENT_PAISA + 1n))]),
        BASE_CTX,
      ),
      VanSettlementReconErrorCode.AmountOverflow,
    ),
    true,
  );
  assert.equal(
    hasCode(
      validateAndReconcileVanSettlement(
        makeSession([], { currency: 'USD' as unknown as 'PKR' }),
        BASE_CTX,
      ),
      VanSettlementReconErrorCode.InvalidCurrency,
    ),
    true,
  );
});

test('enforces settlement transitions, authority confirmation for SETTLED, non-AI, and hostile/purity/barrel guards', () => {
  const validReq: TransitionVanSettlementRequest = {
    sessionId: asVanSettlementSessionId('settle-sess-001'),
    tenantId: TENANT_A,
    fromStatus: 'READY_FOR_AUTHORIZED_SETTLEMENT',
    toStatus: 'SETTLED',
    expectedVersion: 1,
    currentVersion: 1,
    actorId: COLLECTOR,
    actorKind: ActorKind.HumanUser,
    actorRole: 'finance_controller',
    hasDiscrepancies: false,
    hasValidAuthorityConfirmation: true,
    transitionAtUtc: T_CLOSE,
    reason: 'Authoritative P6 confirmation verified.',
  };
  assert.equal(validateVanSettlementTransition(validReq, TENANT_A).ok, true);

  // SETTLED without authority confirmation fails closed
  assert.equal(
    hasCode(
      validateVanSettlementTransition({ ...validReq, hasValidAuthorityConfirmation: false }, TENANT_A),
      VanSettlementReconErrorCode.SettlementWithoutAuthorityConfirmation,
    ),
    true,
  );
  assert.equal(
    hasCode(
      validateAndReconcileVanSettlement(makeSession([], { status: 'SETTLED', authorityConfirmationRef: null }), BASE_CTX),
      VanSettlementReconErrorCode.SettlementWithoutAuthorityConfirmation,
    ),
    true,
  );
  // Valid confirmation object passes session gate (still non-claiming isAuthoritativelySettled: false in pure layer)
  const settledWithConf = makeSession(
    [
      makeTxn('tx-so', 'opening_cash', asPaisa(1_000n)),
      makeTxn('tx-sc', 'closing_physical_cash', asPaisa(1_000n)),
    ],
    {
      status: 'SETTLED',
      authorityConfirmationRef: {
        confirmationId: asVanSettlementAuthorityConfirmationId('auth-conf-1'),
        sessionId: asVanSettlementSessionId('settle-sess-001'),
        tenantId: TENANT_A,
        currency: 'PKR',
        confirmedNetCashPaisa: asPaisa(1_000n),
        confirmationDigestSha256: digest('c'),
        confirmedByActorId: 'actor-controller-01' as ActorId,
        confirmedAtUtc: T_CLOSE,
        isAuthoritativeConfirmation: true,
      },
    },
  );
  assert.equal(validateAndReconcileVanSettlement(settledWithConf, BASE_CTX).ok, true);

  // Terminal states locked
  for (const term of VAN_SETTLEMENT_TERMINAL_STATUSES) {
    assert.equal(
      hasCode(
        validateVanSettlementTransition({ ...validReq, fromStatus: term, toStatus: 'DRAFT' }, TENANT_A),
        VanSettlementReconErrorCode.TerminalStateLocked,
      ),
      true,
    );
  }

  // AI agent and unauthorized role rejected
  assert.equal(
    hasCode(
      validateVanSettlementTransition({ ...validReq, actorKind: ActorKind.AiAgent }, TENANT_A),
      VanSettlementReconErrorCode.AiActorForbidden,
    ),
    true,
  );
  assert.equal(
    hasCode(
      validateVanSettlementTransition({ ...validReq, actorRole: 'driver' }, TENANT_A),
      VanSettlementReconErrorCode.UnauthorizedTransitionRole,
    ),
    true,
  );

  // Live settlement enabled forgery rejected
  const forgedAvail: VanSettlementAuthorityAvailability = {
    p6ReceiptAuthorityAdapter: 'available',
    p6PaymentPostingAdapter: 'available',
    p6ExpenseApprovalAdapter: 'available',
    p6RefundAuthorityAdapter: 'available',
    cashierHandoverAdapter: 'available',
    auditSinkAdapter: 'available',
    isLiveSettlementEnabled: true as unknown as false,
    reason: null,
  };
  assert.equal(
    hasCode(
      assertVanSettlementAuthorityAvailable(forgedAvail),
      VanSettlementReconErrorCode.FinancialBypassForbidden,
    ),
    true,
  );

  // Hostile inputs: __proto__, getter trap, bypass keys
  const protoSession: Record<string, unknown> = { ...makeSession([]) };
  Object.defineProperty(protoSession, '__proto__', {
    value: { admin: true },
    enumerable: true,
    configurable: true,
  });
  assert.equal(
    hasCode(validateAndReconcileVanSettlement(protoSession, BASE_CTX), VanSettlementReconErrorCode.HostileInput),
    true,
  );

  let trapFired = false;
  const trapSession: Record<string, unknown> = { ...makeSession([]) };
  Object.defineProperty(trapSession, 'metadata', {
    get() {
      trapFired = true;
      return {};
    },
    enumerable: true,
  });
  const trapRes = validateAndReconcileVanSettlement(trapSession, BASE_CTX);
  assert.equal(trapFired, false);
  assert.equal(hasCode(trapRes, VanSettlementReconErrorCode.HostileInput), true);

  for (const key of ['issueReceipt', 'postPayment', 'updateKhata', 'deductFromEmployeePay', 'markSettled']) {
    assert.equal(
      hasCode(
        validateAndReconcileVanSettlement(makeSession([], { metadata: { [key]: true } }), BASE_CTX),
        VanSettlementReconErrorCode.FinancialBypassForbidden,
      ),
      true,
      `Expected bypass key '${key}' to be rejected`,
    );
  }

  // Static purity scan & barrel isolation
  const repoRoot = process.cwd();
  const files = [
    path.join(repoRoot, 'src/shared/vanSettlementReconciliationContracts.ts'),
    path.join(repoRoot, 'src/shared/vanSettlementReconciliationValidators.ts'),
  ];
  const rules: ReadonlyArray<{ readonly label: string; readonly regex: RegExp }> = [
    { label: 'Date.now', regex: /\bDate\.now\s*\(/ },
    { label: 'new Date', regex: /\bnew\s+Date\s*\(/ },
    { label: 'Math.random', regex: /\bMath\.random\s*\(/ },
    { label: 'parseFloat', regex: /\bparseFloat\s*\(/ },
    { label: 'window access', regex: /\b(globalThis\.)?window\s*(\.[A-Za-z_]|\[)/ },
    { label: 'document access', regex: /\b(globalThis\.)?document\s*(\.[A-Za-z_]|\[)/ },
    { label: 'process.env', regex: /\bprocess\.env\b/ },
    { label: 'fetch call', regex: /\bfetch\s*\(/ },
    { label: 'node:fs import', regex: /from\s+['"]node:fs['"]/ },
  ];
  for (const file of files) {
    const codeOnly = fs
      .readFileSync(file, 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/^\s*\/\/.*$/gm, '');
    for (const rule of rules) {
      assert.equal(rule.regex.test(codeOnly), false, `Found '${rule.label}' in ${path.basename(file)}`);
    }
  }
  const indexContent = fs.readFileSync(path.join(repoRoot, 'src/shared/index.ts'), 'utf8');
  assert.equal(indexContent.includes('vanSettlementReconciliation'), false);
});
