import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import { SUPPORTED_COST_CURRENCY } from '../src/shared/costEvidenceContracts.ts';
import { asPaisa, parsePaisaFromMajor } from '../src/shared/money.ts';
import {
  type CustomerId,
  type PartyApprovalEvidenceRecord,
  type PartyApprovalId,
  type PartyId,
} from '../src/shared/partyIdentityContracts.ts';
import { ApprovalLifecycleStatus } from '../src/shared/procurementContracts.ts';
import type { CustomerRelationshipId } from '../src/shared/relationshipLifecycleArchitectureContracts.ts';
import {
  CreditErrorCode,
  SALES_CREDIT_ENGINE_VERSION,
  evaluateCreditExposure,
  verifyCreditExposureSnapshot,
  type CreditEvaluationRequest,
} from '../src/shared/salesCreditEngine.ts';
import type {
  CustomerLedgerEntryId,
  CustomerLedgerEntryRecord,
  SalesApprovalEvidenceRef,
  SalesApprovalRefId,
  SalesAuditEventId,
  SalesOrderId,
  SalesOutboxEventId,
} from '../src/shared/salesOrderContracts.ts';
import { ActorKind } from '../src/shared/security.ts';

const TENANT = 'tenant-1';
const PARTY = 'party-1' as PartyId;
const CUST = 'cust-1' as CustomerId;
const CUST_REL = 'cust-rel-1' as CustomerRelationshipId;
const ORDER_ID = 'so-100' as SalesOrderId;

function makeLedgerEntry(overrides: Partial<CustomerLedgerEntryRecord> = {}): CustomerLedgerEntryRecord {
  return {
    entryId: 'le-1' as CustomerLedgerEntryId,
    tenantId: TENANT,
    partyId: PARTY,
    customerId: CUST,
    customerRelationshipId: CUST_REL,
    sequence: 1n,
    entryType: 'invoice_debit',
    direction: 'debit',
    currency: SUPPORTED_COST_CURRENCY,
    amountPaisa: asPaisa(50_000n),
    sourceDocType: 'invoice',
    sourceDocId: 'inv-1',
    reversalOfEntryId: null,
    policyGateDecisionId: 'P6-OD-02',
    approvalRefId: null,
    idempotencyKey: 'idem-le-1',
    auditRef: {
      auditEventId: 'aud-1' as SalesAuditEventId,
      outboxEventId: 'out-1' as SalesOutboxEventId,
      correlationId: 'corr-1',
      causationId: null,
      actorId: 'acct-1',
      actorKind: ActorKind.HumanUser,
      occurredAtIso: '2026-06-15T10:00:00Z',
      isPersisted: false,
    },
    postedByActorId: 'acct-1',
    postedAtIso: '2026-06-15T10:00:00Z',
    isImmutableAppendOnly: true,
    ...overrides,
  };
}

function makeOverrideApproval(
  overrides: Partial<SalesApprovalEvidenceRef> = {},
  innerOverrides: Partial<PartyApprovalEvidenceRecord> = {},
): SalesApprovalEvidenceRef {
  const inner: PartyApprovalEvidenceRecord = {
    approvalId: 'p5-app-1' as PartyApprovalId,
    tenantId: TENANT,
    // CF-01 compatibility: P5 PartyApprovalSubjectType has P5 subject types only.
    subjectType: 'customer_relationship_lifecycle',
    subjectId: CUST_REL,
    subjectVersion: 1,
    status: ApprovalLifecycleStatus.Approved,
    approverActorId: 'mgr-1',
    submitterActorId: 'sales-1',
    approverActorKind: ActorKind.HumanUser,
    approverPermissionGranted: true,
    decisionReason: 'Approved one-time credit limit override for order so-100',
    decidedAtIso: '2026-06-15T11:30:00Z',
    expiresAtIso: '2026-06-15T18:00:00Z',
    payloadHash: 'a'.repeat(64),
    isPersistedAuditRecord: false,
    ...innerOverrides,
  };
  return {
    approvalRefId: 's-app-1' as SalesApprovalRefId,
    subjectType: 'credit_limit_override',
    subjectId: ORDER_ID,
    partyApprovalEvidence: inner,
    tenantId: TENANT,
    approvedByActorId: 'mgr-1',
    approvedByActorKind: ActorKind.HumanUser,
    submittedByActorId: 'sales-1',
    status: 'approved',
    expiresAtIso: '2026-06-15T18:00:00Z',
    ...overrides,
  };
}

function makeRequest(overrides: Partial<CreditEvaluationRequest> = {}): CreditEvaluationRequest {
  return {
    exposureSnapshotId: 'cexp-1',
    salesOrderId: ORDER_ID,
    orderVersion: 1,
    actor: {
      actorId: 'sales-1',
      actorKind: ActorKind.HumanUser,
      tenantId: TENANT,
    },
    evaluatedAtIso: '2026-06-15T12:00:00Z',
    orderExposurePaisa: asPaisa(20_000n),
    policyMode: 'explicit_caller_simulation',
    simulationPolicy: {
      pendingChequeTreatment: 'include_in_exposure',
      unappliedCreditTreatment: 'exclude_pending_policy',
      orderExposureBasis: 'net_before_tax_preview',
      maxEvidenceAgeSeconds: 3600,
      allowOverrideWithValidApproval: false,
    },
    evidence: {
      tenantId: TENANT,
      partyId: PARTY,
      customerId: CUST,
      customerRelationshipId: CUST_REL,
      partyLifecycleStatus: 'active',
      customerLifecycleStatus: 'active',
      currency: SUPPORTED_COST_CURRENCY,
      approvedCreditLimitPaisa: asPaisa(100_000n),
      ledgerEntries: [
        makeLedgerEntry({ entryId: 'le-1' as CustomerLedgerEntryId, sequence: 1n, amountPaisa: asPaisa(50_000n) }),
        makeLedgerEntry({
          entryId: 'le-2' as CustomerLedgerEntryId,
          sequence: 2n,
          entryType: 'payment_credit',
          direction: 'credit',
          sourceDocType: 'payment_receipt',
          amountPaisa: asPaisa(10_000n),
        }),
      ],
      pendingConfirmedOrderPaisa: asPaisa(15_000n),
      pendingChequeExposurePaisa: asPaisa(5_000n),
      unappliedPaymentCreditPaisa: asPaisa(8_000n),
      otherExposurePaisa: asPaisa(0n),
      cachedArProjectionPaisa: asPaisa(40_000n),
      evidenceCapturedAtIso: '2026-06-15T11:55:00Z',
      isSnapshotComplete: true,
    },
    ...overrides,
  };
}

test('P6.09-01: Default mode fails closed behind P6-OD-02 and ignores forged ratification/approval flags', () => {
  const res = evaluateCreditExposure(
    makeRequest({ policyMode: undefined, ownerRatificationClaim: true, isApprovedClaim: true }),
  );
  assert.equal(res.outcome, 'BLOCKED_UNRESOLVED_POLICY');
  assert.equal(res.approved, false);
  assert.equal(res.isPolicyRatified, false);
  assert.equal(res.isProductionAuthorized, false);
  assert.equal(res.concurrencyGuaranteed, false);
  assert.deepEqual(res.blockedDecisionIds, ['P6-OD-02']);

  // Tax-inclusive exposure blocked behind P6-OD-04
  const taxBlocked = evaluateCreditExposure(
    makeRequest({
      simulationPolicy: {
        pendingChequeTreatment: 'include_in_exposure',
        unappliedCreditTreatment: 'exclude_pending_policy',
        orderExposureBasis: 'tax_inclusive_blocked_p6_od_04',
        maxEvidenceAgeSeconds: 3600,
        allowOverrideWithValidApproval: false,
      },
    }),
  );
  assert.equal(taxBlocked.outcome, 'BLOCKED_UNRESOLVED_POLICY');
  assert.deepEqual(taxBlocked.blockedDecisionIds, ['P6-OD-04']);
  assert.equal(taxBlocked.diagnostics[0].code, CreditErrorCode.TaxBasisUnresolved);

  // Anonymous walk-in credit blocked behind P6-OD-08
  const base = makeRequest();
  const walkIn = evaluateCreditExposure(
    makeRequest({ evidence: { ...base.evidence!, customerRelationshipId: null } }),
  );
  assert.equal(walkIn.outcome, 'BLOCKED_UNRESOLVED_POLICY');
  assert.deepEqual(walkIn.blockedDecisionIds, ['P6-OD-08']);
});

test('P6.09-02: Unconditionally blocks AI actors (NO_AI)', () => {
  const res = evaluateCreditExposure(
    makeRequest({ actor: { actorId: 'ai-agent', actorKind: ActorKind.AiAgent, tenantId: TENANT } }),
  );
  assert.equal(res.approved, false);
  assert.equal(res.diagnostics[0].code, CreditErrorCode.AiActorForbidden);
});

test('P6.09-03: Evaluates below-limit, exact limit boundary, and 1-paisa exceeded limit accurately', () => {
  // Base = posted(40k) + pendingOrd(15k) + pendingChq(5k) + other(0) = 60k; limit = 100k
  const below = evaluateCreditExposure(makeRequest({ orderExposurePaisa: asPaisa(39_999n) }));
  assert.equal(below.outcome, 'APPROVED_WITHIN_LIMIT_SIMULATION');
  assert.equal(below.approved, true);
  assert.equal(below.snapshot?.outputs.availableAfterOrderPaisa, '1');
  assert.equal(below.snapshot?.outputs.exceededByPaisa, '0');

  const exact = evaluateCreditExposure(makeRequest({ orderExposurePaisa: asPaisa(40_000n) }));
  assert.equal(exact.outcome, 'APPROVED_WITHIN_LIMIT_SIMULATION');
  assert.equal(exact.approved, true);
  assert.equal(exact.snapshot?.outputs.availableAfterOrderPaisa, '0');
  assert.equal(exact.snapshot?.outputs.exceededByPaisa, '0');

  const over = evaluateCreditExposure(makeRequest({ orderExposurePaisa: asPaisa(40_001n) }));
  assert.equal(over.outcome, 'REJECTED_LIMIT_EXCEEDED');
  assert.equal(over.approved, false);
  assert.equal(over.snapshot?.outputs.availableAfterOrderPaisa, '-1');
  assert.equal(over.snapshot?.outputs.exceededByPaisa, '1');
  assert.equal(verifyCreditExposureSnapshot(over.snapshot).valid, true);
});

test('P6.09-04: Respects explicit cheque/unapplied-credit inclusion rules and handles large BigInt precision', () => {
  // With pending cheques excluded & unapplied credit offsetting: base = 40k + 15k - 8k = 47k
  const alt = evaluateCreditExposure(
    makeRequest({
      orderExposurePaisa: asPaisa(53_000n),
      simulationPolicy: {
        pendingChequeTreatment: 'exclude_from_exposure',
        unappliedCreditTreatment: 'offset_exposure',
        orderExposureBasis: 'net_before_tax_preview',
        maxEvidenceAgeSeconds: 3600,
        allowOverrideWithValidApproval: false,
      },
    }),
  );
  assert.equal(alt.outcome, 'APPROVED_WITHIN_LIMIT_SIMULATION');
  assert.equal(alt.snapshot?.outputs.includedPendingChequePaisa, '0');
  assert.equal(alt.snapshot?.outputs.appliedUnappliedCreditPaisa, '8000');
  assert.equal(alt.snapshot?.outputs.baseExposureBeforeOrderPaisa, '47000');
  assert.equal(alt.snapshot?.outputs.availableAfterOrderPaisa, '0');

  // Large BigInt beyond Number.MAX_SAFE_INTEGER (9007199254740993n)
  const bigBase = 9_007_199_254_740_993n;
  const bigRes = evaluateCreditExposure(
    makeRequest({
      orderExposurePaisa: asPaisa(1n),
      evidence: {
        ...makeRequest().evidence!,
        approvedCreditLimitPaisa: asPaisa(bigBase + 1n),
        ledgerEntries: [makeLedgerEntry({ amountPaisa: asPaisa(bigBase) })],
        pendingConfirmedOrderPaisa: asPaisa(0n),
        pendingChequeExposurePaisa: asPaisa(0n),
        unappliedPaymentCreditPaisa: asPaisa(0n),
        otherExposurePaisa: asPaisa(0n),
        cachedArProjectionPaisa: asPaisa(bigBase),
      },
    }),
  );
  assert.equal(bigRes.approved, true);
  assert.equal(bigRes.snapshot?.outputs.postedReceivablePaisa, bigBase.toString());
  assert.equal(bigRes.snapshot?.outputs.availableAfterOrderPaisa, '0');
  assert.equal(verifyCreditExposureSnapshot(bigRes.snapshot).valid, true);
});

test('P6.09-05: Rejects missing, incomplete, stale, future-dated, negative, and AR-projection-mismatched evidence', () => {
  const baseEv = makeRequest().evidence!;

  // Missing pendingConfirmedOrderPaisa (never coerced to 0n)
  const missing = evaluateCreditExposure(
    makeRequest({ evidence: { ...baseEv, pendingConfirmedOrderPaisa: null } }),
  );
  assert.equal(missing.outcome, 'INVALID_OR_INCOMPLETE_EVIDENCE');
  assert.equal(missing.diagnostics[0].code, CreditErrorCode.MissingRequiredEvidence);

  // Incomplete snapshot flag
  const incomplete = evaluateCreditExposure(
    makeRequest({ evidence: { ...baseEv, isSnapshotComplete: false } }),
  );
  assert.equal(incomplete.outcome, 'INVALID_OR_INCOMPLETE_EVIDENCE');

  // Negative credit limit
  const negLimit = evaluateCreditExposure(
    makeRequest({ evidence: { ...baseEv, approvedCreditLimitPaisa: asPaisa(-1n) } }),
  );
  assert.equal(negLimit.diagnostics[0].code, CreditErrorCode.InvalidAmount);

  // Stale evidence (> 3600s)
  const stale = evaluateCreditExposure(
    makeRequest({ evidence: { ...baseEv, evidenceCapturedAtIso: '2026-06-15T10:59:59Z' } }),
  );
  assert.equal(stale.diagnostics[0].code, CreditErrorCode.EvidenceStale);

  // Future-dated evidence
  const future = evaluateCreditExposure(
    makeRequest({ evidence: { ...baseEv, evidenceCapturedAtIso: '2026-06-15T12:00:01Z' } }),
  );
  assert.equal(future.diagnostics[0].code, CreditErrorCode.EvidenceFutureDated);

  // Cached AR projection mismatch halts credit evaluation
  const mismatch = evaluateCreditExposure(
    makeRequest({ evidence: { ...baseEv, cachedArProjectionPaisa: asPaisa(39_999n) } }),
  );
  assert.equal(mismatch.diagnostics[0].code, CreditErrorCode.ArProjectionMismatch);

  // Zero credit limit with zero order exposure is valid; positive order fails limit
  const zeroLimit = evaluateCreditExposure(
    makeRequest({
      orderExposurePaisa: parsePaisaFromMajor('0.00'),
      evidence: {
        ...baseEv,
        approvedCreditLimitPaisa: asPaisa(0n),
        ledgerEntries: [],
        pendingConfirmedOrderPaisa: asPaisa(0n),
        pendingChequeExposurePaisa: asPaisa(0n),
        unappliedPaymentCreditPaisa: asPaisa(0n),
        otherExposurePaisa: asPaisa(0n),
        cachedArProjectionPaisa: asPaisa(0n),
      },
    }),
  );
  assert.equal(zeroLimit.approved, true);
});

test('P6.09-06: Rejects cross-tenant, wrong-customer, duplicate, and direction-mismatched ledger entries', () => {
  const baseEv = makeRequest().evidence!;

  const xt = evaluateCreditExposure(
    makeRequest({
      evidence: { ...baseEv, ledgerEntries: [makeLedgerEntry({ tenantId: 'tenant-other' })], cachedArProjectionPaisa: null },
    }),
  );
  assert.equal(xt.diagnostics.some((d) => d.code === CreditErrorCode.TenantMismatch), true);

  const wrongCust = evaluateCreditExposure(
    makeRequest({
      evidence: {
        ...baseEv,
        ledgerEntries: [makeLedgerEntry({ customerId: 'cust-other' as CustomerId })],
        cachedArProjectionPaisa: null,
      },
    }),
  );
  assert.equal(wrongCust.diagnostics.some((d) => d.code === CreditErrorCode.CustomerIdentityMismatch), true);

  const dupSeq = evaluateCreditExposure(
    makeRequest({
      evidence: {
        ...baseEv,
        ledgerEntries: [
          makeLedgerEntry({ entryId: 'e1' as CustomerLedgerEntryId, sequence: 1n }),
          makeLedgerEntry({ entryId: 'e2' as CustomerLedgerEntryId, sequence: 1n }),
        ],
        cachedArProjectionPaisa: null,
      },
    }),
  );
  assert.equal(dupSeq.diagnostics.some((d) => d.code === CreditErrorCode.DuplicateLedgerSequence), true);

  const dupId = evaluateCreditExposure(
    makeRequest({
      evidence: {
        ...baseEv,
        ledgerEntries: [
          makeLedgerEntry({ entryId: 'same' as CustomerLedgerEntryId, sequence: 1n }),
          makeLedgerEntry({ entryId: 'same' as CustomerLedgerEntryId, sequence: 2n }),
        ],
        cachedArProjectionPaisa: null,
      },
    }),
  );
  assert.equal(dupId.diagnostics.some((d) => d.code === CreditErrorCode.DuplicateLedgerEntryId), true);

  const badDir = evaluateCreditExposure(
    makeRequest({
      evidence: {
        ...baseEv,
        ledgerEntries: [makeLedgerEntry({ entryType: 'invoice_debit', direction: 'credit' })],
        cachedArProjectionPaisa: null,
      },
    }),
  );
  assert.equal(badDir.diagnostics.some((d) => d.code === CreditErrorCode.LedgerDirectionMismatch), true);
});

test('P6.09-07: Party hold and non-active customer cannot be bypassed even with override approval', () => {
  const baseEv = makeRequest().evidence!;
  const held = evaluateCreditExposure(
    makeRequest({
      orderExposurePaisa: asPaisa(50_000n),
      simulationPolicy: {
        ...makeRequest().simulationPolicy!,
        allowOverrideWithValidApproval: true,
      },
      evidence: { ...baseEv, partyLifecycleStatus: 'restricted_hold' },
      overrideApprovalRef: makeOverrideApproval(),
    }),
  );
  assert.equal(held.outcome, 'REJECTED_PARTY_OR_CUSTOMER_HOLD');
  assert.equal(held.approved, false);
  assert.equal(held.diagnostics[0].code, CreditErrorCode.PartyHoldBlocked);

  const suspended = evaluateCreditExposure(
    makeRequest({ evidence: { ...baseEv, customerLifecycleStatus: 'suspended' } }),
  );
  assert.equal(suspended.outcome, 'REJECTED_PARTY_OR_CUSTOMER_HOLD');
  assert.equal(suspended.diagnostics[0].code, CreditErrorCode.CustomerNotActive);
});

test('P6.09-08: Validates credit_limit_override approval reusing P5 validator, enforcing SoD & expiry', () => {
  const overridePolicy = {
    ...makeRequest().simulationPolicy!,
    allowOverrideWithValidApproval: true,
  };

  // Valid override approves
  const ok = evaluateCreditExposure(
    makeRequest({
      orderExposurePaisa: asPaisa(50_000n),
      simulationPolicy: overridePolicy,
      overrideApprovalRef: makeOverrideApproval(),
    }),
  );
  assert.equal(ok.outcome, 'APPROVED_OVERRIDE_SIMULATION');
  assert.equal(ok.approved, true);
  assert.equal(ok.snapshot?.inputs.overrideApprovalRefId, 's-app-1');
  assert.equal(verifyCreditExposureSnapshot(ok.snapshot).valid, true);

  // Wrong subjectType rejected
  const badSubj = evaluateCreditExposure(
    makeRequest({
      orderExposurePaisa: asPaisa(50_000n),
      simulationPolicy: overridePolicy,
      overrideApprovalRef: makeOverrideApproval({ subjectType: 'discount_approval' }),
    }),
  );
  assert.equal(badSubj.approved, false);
  assert.equal(badSubj.diagnostics.some((d) => d.code === CreditErrorCode.InvalidApprovalEvidence), true);

  // SoD violation (approver === initiator/submitter) rejected
  const sod = evaluateCreditExposure(
    makeRequest({
      orderExposurePaisa: asPaisa(50_000n),
      simulationPolicy: overridePolicy,
      overrideApprovalRef: makeOverrideApproval(
        { approvedByActorId: 'sales-1' },
        { approverActorId: 'sales-1' },
      ),
    }),
  );
  assert.equal(sod.approved, false);
  assert.equal(sod.diagnostics.some((d) => d.code === CreditErrorCode.SegregationOfDutiesViolation), true);

  // Expired approval rejected
  const exp = evaluateCreditExposure(
    makeRequest({
      orderExposurePaisa: asPaisa(50_000n),
      simulationPolicy: overridePolicy,
      overrideApprovalRef: makeOverrideApproval(
        { expiresAtIso: '2026-06-15T11:59:59Z' },
        { expiresAtIso: '2026-06-15T11:59:59Z' },
      ),
    }),
  );
  assert.equal(exp.approved, false);
  assert.equal(exp.diagnostics.some((d) => d.code === CreditErrorCode.ApprovalExpired), true);

  // Inner P5 approverPermissionGranted: false rejected
  const noPerm = evaluateCreditExposure(
    makeRequest({
      orderExposurePaisa: asPaisa(50_000n),
      simulationPolicy: overridePolicy,
      overrideApprovalRef: makeOverrideApproval({}, { approverPermissionGranted: false }),
    }),
  );
  assert.equal(noPerm.approved, false);
  assert.equal(noPerm.diagnostics.some((d) => d.code === CreditErrorCode.InvalidApprovalEvidence), true);
});

test('P6.09-09: Snapshot JSON round-trip, tamper detection, immutability & reversed ledger order determinism', () => {
  const req1 = makeRequest();
  const revEntries = [...req1.evidence!.ledgerEntries!].reverse();
  const req2 = makeRequest({ evidence: { ...req1.evidence!, ledgerEntries: revEntries } });
  const origSeqOrder = req2.evidence!.ledgerEntries!.map((e) => e.sequence);

  const r1 = evaluateCreditExposure(req1);
  const r2 = evaluateCreditExposure(req2);
  assert.ok(r1.snapshot && r2.snapshot);
  assert.deepEqual(req2.evidence!.ledgerEntries!.map((e) => e.sequence), origSeqOrder);
  assert.equal(r1.snapshot.integrityDigest, r2.snapshot.integrityDigest);
  assert.equal(Object.isFrozen(r1.snapshot), true);
  assert.equal(Object.isFrozen(r1.snapshot.outputs), true);

  const roundTripped = JSON.parse(JSON.stringify(r1.snapshot));
  assert.equal(verifyCreditExposureSnapshot(roundTripped).valid, true);
  assert.equal(verifyCreditExposureSnapshot(roundTripped).calculationVersion, SALES_CREDIT_ENGINE_VERSION);

  // Tamper output by 1 paisa
  const tampered = JSON.parse(JSON.stringify(r1.snapshot));
  tampered.outputs.availableAfterOrderPaisa = '99999';
  const bad = verifyCreditExposureSnapshot(tampered);
  assert.equal(bad.valid, false);
  assert.equal(bad.diagnostics.some((d) => d.code === CreditErrorCode.SnapshotIntegrityMismatch), true);
  assert.equal(bad.diagnostics.some((d) => d.code === CreditErrorCode.SnapshotRecomputationMismatch), true);

  // Forged concurrencyGuaranteed: true rejected
  const forgedConc = { ...JSON.parse(JSON.stringify(r1.snapshot)), concurrencyGuaranteed: true };
  assert.equal(verifyCreditExposureSnapshot(forgedConc).valid, false);
});

test('P6.09-10: Runtime purity scan on salesCreditEngine.ts finds zero forbidden APIs', () => {
  const src = fs.readFileSync(path.resolve('src/shared/salesCreditEngine.ts'), 'utf8');
  const executable = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
  for (const banned of [
    'Date.now(',
    'new Date(',
    'Date.parse(',
    'Math.random(',
    'Math.round(',
    'Math.floor(',
    'parseFloat(',
    '.toFixed(',
    '.localeCompare(',
    'process.env',
    'localStorage',
    'sessionStorage',
    'indexedDB',
    'node:',
    'express',
    'fetch(',
  ]) {
    assert.equal(executable.includes(banned), false, `Forbidden token found: ${banned}`);
  }
});
