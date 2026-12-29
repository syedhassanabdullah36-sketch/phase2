/**
 * P8.14 — Pure Cash Collection & Delivery Settlement Evidence Validators.
 *
 * Fail-closed, deterministic evaluator enforcing:
 * - Exact BigInt paisa arithmetic (rejects JS numbers/floats and negatives)
 * - Currency consistency (`SUPPORTED_COST_CURRENCY` = 'PKR')
 * - Tenant isolation & server-verified auth_token context
 * - `NO_AI` across every consequential collection, handover, verification & approval role
 * - Strict separation of 6 monetary layers & 8 custody governance stages
 * - Segregation of Duties across proposer, collector, receiver, verifier & approver
 * - Duplicate declaration / attempt / evidence digest protection without double counting
 * - Partial & excess collection rules (explicit upstream authority for excess)
 * - Non-cash instrument metadata validation (zero secrets / zero cleared-funds claims)
 * - Explicit `FinancialAuthorityUnavailable` when P6 PaymentReceipt service is unavailable
 * - Delegation of lifecycle transitions strictly to P8.04 (`collection_evidence`)
 *
 * Purity Guarantees:
 * - Zero `Date.now`, `new Date`, `Math.random`, `.localeCompare`, `parseFloat`,
 *   `.toFixed`, `process.env`, `localStorage`, `sessionStorage`, `console.log`,
 *   `eval`, `new Function`.
 * - Never mutates caller-supplied objects; returns deeply frozen results.
 * - Preserves `DELIVERY_LOCK_SUB_TIER = '5.75'` and `WAREHOUSE_POSTING_DISABLED`.
 * - Deep-import only; `src/shared/index.ts` is intentionally NOT modified.
 */

import { MAX_COST_PAISA, SUPPORTED_COST_CURRENCY } from './costEvidenceContracts.ts';
import {
  COLLECTION_GOVERNANCE_VERSION,
  COLLECTION_NON_CLAIMS,
  CollectionErrorCode,
  type CashCustodyGovernanceStages,
  type CollectionAmountLayers,
  type CollectionDeclarationEntry,
  type CollectionEvaluationResult,
  type CollectionIssue,
  type CollectionVarianceClassification,
  type EvaluateCollectionSettlementInput,
  type NonCashInstrumentMetadata,
  type SettlementReconciliationReference,
} from './deliveryCollectionContracts.ts';
import {
  DELIVERY_LOCK_SUB_TIER,
  type CollectionDeclarationId,
} from './deliveryContracts.ts';
import {
  DELIVERY_WORKFLOW_CONTRACT_VERSION,
  type CollectionWorkflowState,
  type DeliveryTransitionPreconditionFacts,
} from './deliveryWorkflowContracts.ts';
import type { DeliveryWorkflowDiagnostic } from './deliveryWorkflowErrors.ts';
import { validateAuthorityBoundariesInvariant } from './deliveryWorkflowInvariants.ts';
import { evaluateDeliveryTransition } from './deliveryWorkflowValidators.ts';
import type { PaymentMethod } from './salesOrderContracts.ts';
import { ActorKind } from './security.ts';

const SHA256_HEX_RE = /^[a-f0-9]{64}$/;

const TERMINAL_COLLECTION_STATES: ReadonlySet<CollectionWorkflowState> = new Set([
  'rejected',
  'closed_reconciled',
]);

const NON_CASH_METHODS: ReadonlySet<PaymentMethod> = new Set([
  'cheque',
  'bank_transfer',
  'digital_wallet',
  'other_unverified',
]);

/**
 * Redaction/secret-leak guards to ensure sensitive payment credentials and full
 * banking identifiers are never accepted into P8 evidence contracts.
 */
const SENSITIVE_KEYWORD_RE = /\b(?:cvv|cvc|pin|password|passwd|secret|bearer|api[_-]?key|private[_-]?key)\b/i;
const RAW_PAN_RE = /(?<!\d)(?:\d[ -]?){13,19}(?!\d)/;
const RAW_IBAN_RE = /\b[A-Z]{2}\d{2}[A-Z0-9]{12,30}\b/;
const RAW_ACCOUNT_NUMBER_RE = /\b(?:acct|account)[_ -]?(?:no|num|number)?[:= ]+\d{8,}\b/i;

function isNonEmpty(v: unknown, maxLen = 512): v is string {
  return typeof v === 'string' && v.trim().length > 0 && v.length <= maxLen;
}

function containsSensitiveCredential(value: string): boolean {
  return (
    SENSITIVE_KEYWORD_RE.test(value) ||
    RAW_PAN_RE.test(value) ||
    RAW_IBAN_RE.test(value) ||
    RAW_ACCOUNT_NUMBER_RE.test(value)
  );
}

function hasUntrustedOverride(input: EvaluateCollectionSettlementInput): boolean {
  const claims = input.auth.untrustedClientClaims;
  if (!claims) return false;
  return (
    claims.bypassAuth === true ||
    claims.bypassSod === true ||
    claims.assertedApproved === true ||
    (typeof claims.assertedTenantId === 'string' && claims.assertedTenantId !== input.tenantId) ||
    (typeof claims.assertedActorId === 'string' &&
      claims.assertedActorId !== input.auth.principal.actorId)
  );
}

function validateNonNegativePaisa(
  value: unknown,
  label: string,
  ref: string | null,
  issues: CollectionIssue[],
): value is bigint {
  if (typeof value === 'number') {
    issues.push({
      code: CollectionErrorCode.FloatingPointForbidden,
      severity: 'error',
      ref,
      message: `${label} must be an exact BigInt paisa integer; JS number/floating-point values are forbidden.`,
      recoveryGuidance: 'Convert monetary amounts to branded BigInt PaisaAmount integers before evaluation.',
    });
    return false;
  }
  if (typeof value !== 'bigint') {
    issues.push({
      code: CollectionErrorCode.InvalidAmount,
      severity: 'error',
      ref,
      message: `${label} must be an exact BigInt paisa value.`,
      recoveryGuidance: 'Supply a non-negative BigInt PaisaAmount integer.',
    });
    return false;
  }
  if (value < 0n) {
    issues.push({
      code: CollectionErrorCode.NegativeAmountForbidden,
      severity: 'error',
      ref,
      message: `${label} cannot be negative.`,
      recoveryGuidance: 'Record shortfalls or reversals explicitly rather than negative declared amounts.',
    });
    return false;
  }
  if (value > MAX_COST_PAISA) {
    issues.push({
      code: CollectionErrorCode.InvalidAmount,
      severity: 'error',
      ref,
      message: `${label} exceeds MAX_COST_PAISA safety bound.`,
      recoveryGuidance: 'Verify the monetary value is in paisa within 64-bit signed BIGINT bounds.',
    });
    return false;
  }
  return true;
}

function validateNonCashMetadata(
  meta: NonCashInstrumentMetadata,
  paymentMethod: PaymentMethod,
  ref: string,
  issues: CollectionIssue[],
): void {
  if (meta.instrumentKind !== paymentMethod) {
    issues.push({
      code: CollectionErrorCode.MissingEvidence,
      severity: 'error',
      ref,
      message: `nonCashMetadata.instrumentKind ('${meta.instrumentKind}') does not match paymentMethod ('${paymentMethod}').`,
      recoveryGuidance: 'Align declared instrument metadata kind with paymentMethod.',
    });
  }

  if (!isNonEmpty(meta.maskedInstrumentRef, 128)) {
    issues.push({
      code: CollectionErrorCode.MissingEvidence,
      severity: 'error',
      ref,
      message: 'Non-cash declaration requires a maskedInstrumentRef.',
      recoveryGuidance: 'Provide a redacted instrument reference (e.g. last 4 characters only).',
    });
  } else if (containsSensitiveCredential(meta.maskedInstrumentRef)) {
    issues.push({
      code: CollectionErrorCode.SensitiveCredentialForbidden,
      severity: 'error',
      ref,
      message: 'maskedInstrumentRef contains sensitive credential or unredacted banking identifier patterns.',
      recoveryGuidance: 'Redact PAN, CVV, PIN, password, full IBAN, or full account numbers before recording evidence.',
    });
  }

  if (meta.bankOrProviderCode !== null && containsSensitiveCredential(meta.bankOrProviderCode)) {
    issues.push({
      code: CollectionErrorCode.SensitiveCredentialForbidden,
      severity: 'error',
      ref,
      message: 'bankOrProviderCode contains sensitive credential patterns.',
      recoveryGuidance: 'Supply only a public non-sensitive bank or provider code.',
    });
  }

  if (meta.claimsFundsAvailable || meta.claimsBankSettled) {
    issues.push({
      code: CollectionErrorCode.NonCashSettlementClaimForbidden,
      severity: 'error',
      ref,
      message: 'Non-cash delivery collection evidence cannot claim cleared funds or bank settlement.',
      recoveryGuidance:
        'Keep claimsFundsAvailable and claimsBankSettled false pending external P6 financial verification.',
    });
  }
}

function scanTextForSecrets(
  value: string | null,
  label: string,
  ref: string | null,
  issues: CollectionIssue[],
): void {
  if (value !== null && value.length > 0 && containsSensitiveCredential(value)) {
    issues.push({
      code: CollectionErrorCode.SensitiveCredentialForbidden,
      severity: 'error',
      ref,
      message: `${label} contains sensitive payment credential or unredacted banking identifier patterns.`,
      recoveryGuidance: 'Remove sensitive credentials, PANs, CVVs, PINs, passwords, IBANs, and raw account numbers.',
    });
  }
}

function buildResult(params: {
  allowed: boolean;
  idempotentReplay: boolean;
  nextSettlementVersion: number | null;
  p804TransitionAllowed: boolean;
  amountLayers: CollectionAmountLayers;
  custodyStages: CashCustodyGovernanceStages;
  reconciliation: SettlementReconciliationReference;
  preservedHistoryDeclarationIds: readonly CollectionDeclarationId[];
  issues: readonly CollectionIssue[];
  workflowDiagnostics: readonly DeliveryWorkflowDiagnostic[];
}): CollectionEvaluationResult {
  return Object.freeze({
    governanceVersion: COLLECTION_GOVERNANCE_VERSION,
    lockSubTier: DELIVERY_LOCK_SUB_TIER,
    warehousePostingFlag: COLLECTION_NON_CLAIMS.warehousePostingFlag,
    allowed: params.allowed,
    idempotentReplay: params.idempotentReplay,
    nextSettlementVersion: params.nextSettlementVersion,
    p804TransitionAllowed: params.p804TransitionAllowed,
    amountLayers: Object.freeze({ ...params.amountLayers }),
    custodyStages: Object.freeze({ ...params.custodyStages }),
    reconciliation: Object.freeze({ ...params.reconciliation }),
    preservedHistoryDeclarationIds: Object.freeze([...params.preservedHistoryDeclarationIds]),
    requiresServerSideAuthorization: true as const,
    issues: Object.freeze(params.issues.map((i) => Object.freeze({ ...i }))),
    workflowDiagnostics: Object.freeze(
      params.workflowDiagnostics.map((d) => Object.freeze({ ...d })),
    ),
    issuesReceipt: COLLECTION_NON_CLAIMS.issuesReceipt,
    mutatesCustomerKhata: COLLECTION_NON_CLAIMS.mutatesCustomerKhata,
    postsLedger: COLLECTION_NON_CLAIMS.postsLedger,
    executesSettlement: COLLECTION_NON_CLAIMS.executesSettlement,
    mutatesInvoiceOrReceivable: COLLECTION_NON_CLAIMS.mutatesInvoiceOrReceivable,
    integratesBankOrPaymentGateway: COLLECTION_NON_CLAIMS.integratesBankOrPaymentGateway,
    driverDeclarationIsCompanyReceipt: COLLECTION_NON_CLAIMS.driverDeclarationIsCompanyReceipt,
    handoverAckIsFinancialPosting: COLLECTION_NON_CLAIMS.handoverAckIsFinancialPosting,
    nonCashEvidenceIsClearedFunds: COLLECTION_NON_CLAIMS.nonCashEvidenceIsClearedFunds,
    autoWritesOffVariance: COLLECTION_NON_CLAIMS.autoWritesOffVariance,
    enablesWarehousePosting: COLLECTION_NON_CLAIMS.enablesWarehousePosting,
    mutatesP5OrP6Authority: COLLECTION_NON_CLAIMS.mutatesP5OrP6Authority,
    isLiveAuthorization: COLLECTION_NON_CLAIMS.isLiveAuthorization,
    isPersisted: COLLECTION_NON_CLAIMS.isPersisted,
    hasFinancialPosting: COLLECTION_NON_CLAIMS.hasFinancialPosting,
  });
}

function classifyVariance(params: {
  hasNonCash: boolean;
  hasCollectorReceiverDisagreement: boolean;
  discrepancyDeltaPaisa: bigint;
  hasExcessUnauthorized: boolean;
  hasExcessAuthorized: boolean;
  hasPartialRemaining: boolean;
  hasExplicitVarianceReason: boolean;
}): CollectionVarianceClassification {
  if (params.hasCollectorReceiverDisagreement) {
    return 'collector_receiver_disagreement';
  }
  if (params.hasExcessUnauthorized) {
    return 'excess_collection_unauthorized';
  }
  if (params.discrepancyDeltaPaisa < 0n) {
    return params.hasExplicitVarianceReason ? 'cash_shortfall' : 'unresolved_variance';
  }
  if (params.discrepancyDeltaPaisa > 0n) {
    return params.hasExplicitVarianceReason ? 'cash_surplus' : 'unresolved_variance';
  }
  if (params.hasExcessAuthorized) {
    return 'excess_collection_authorized';
  }
  if (params.hasPartialRemaining) {
    return 'partial_collection';
  }
  if (params.hasNonCash) {
    return 'non_cash_unverified';
  }
  return 'exact_match';
}

function collectActivePriorByExpectedId(
  input: EvaluateCollectionSettlementInput,
): Map<string, bigint> {
  const totals = new Map<string, bigint>();
  for (const entry of input.priorHistory) {
    if (entry.status === 'rejected' || entry.status === 'superseded_by_correction') {
      continue;
    }
    if (typeof entry.declaredAmountPaisa !== 'bigint' || entry.declaredAmountPaisa < 0n) {
      continue;
    }
    totals.set(
      entry.expectedCollectionId,
      (totals.get(entry.expectedCollectionId) ?? 0n) + entry.declaredAmountPaisa,
    );
  }
  return totals;
}

function hasDuplicateEvidenceDigest(
  decl: CollectionDeclarationEntry,
  seenEvidenceIds: Set<string>,
  seenDigests: Set<string>,
  priorDigests: Set<string>,
  issues: CollectionIssue[],
): boolean {
  let duplicate = false;
  for (const ev of decl.evidenceRefs) {
    scanTextForSecrets(ev.referenceKey, `evidenceRefs[${ev.evidenceId}].referenceKey`, decl.declarationId, issues);
    if (!isNonEmpty(ev.evidenceId, 128) || !isNonEmpty(ev.referenceKey, 256)) {
      issues.push({
        code: CollectionErrorCode.MissingEvidence,
        severity: 'error',
        ref: decl.declarationId,
        message: 'Each evidence reference requires non-empty evidenceId and referenceKey.',
        recoveryGuidance: 'Supply immutable evidence identifier and non-sensitive reference key.',
      });
    }
    if (seenEvidenceIds.has(ev.evidenceId)) {
      duplicate = true;
      issues.push({
        code: CollectionErrorCode.DuplicateCollection,
        severity: 'error',
        ref: ev.evidenceId,
        message: `Duplicate evidenceId '${ev.evidenceId}' detected across declarations.`,
        recoveryGuidance: 'Attach unique payment evidence per declaration to prevent double counting.',
      });
    }
    seenEvidenceIds.add(ev.evidenceId);

    if (ev.sha256Digest !== null) {
      if (!SHA256_HEX_RE.test(ev.sha256Digest)) {
        issues.push({
          code: CollectionErrorCode.MissingEvidence,
          severity: 'error',
          ref: ev.evidenceId,
          message: `Evidence '${ev.evidenceId}' has invalid sha256Digest format.`,
          recoveryGuidance: 'Supply a lowercase 64-hex SHA-256 digest when provided.',
        });
      } else if (seenDigests.has(ev.sha256Digest) || priorDigests.has(ev.sha256Digest)) {
        duplicate = true;
        issues.push({
          code: CollectionErrorCode.DuplicateCollection,
          severity: 'error',
          ref: ev.evidenceId,
          message: `Duplicate payment evidence digest detected for '${ev.evidenceId}'.`,
          recoveryGuidance:
            'Investigate possible duplicate payment submission; never credit the same evidence twice.',
        });
      } else {
        seenDigests.add(ev.sha256Digest);
      }
    }
  }
  return duplicate;
}

/**
 * Pure, deterministic, fail-closed cash collection and delivery settlement
 * evidence evaluator. Never issues receipts, mutates Khata/AR, posts ledgers,
 * executes bank settlements, or invents unavailable P6 financial authority.
 */
export function evaluateCollectionSettlement(
  input: EvaluateCollectionSettlementInput,
): CollectionEvaluationResult {
  const issues: CollectionIssue[] = [];
  const workflowDiagnostics: DeliveryWorkflowDiagnostic[] = [];
  const preservedHistoryDeclarationIds = input.priorHistory.map((h) => h.declarationId);

  // 1. Authority boundary non-claims (reuse P8.06 invariant).
  if (input.requestedAuthorityClaims) {
    const boundaryDiags = validateAuthorityBoundariesInvariant(
      'collection_evidence',
      input.requestedAuthorityClaims,
      input.settlementId ?? input.tripId,
      input.operationId,
    );
    if (boundaryDiags.length > 0) {
      workflowDiagnostics.push(...boundaryDiags);
      issues.push({
        code: CollectionErrorCode.NonClaimBoundaryBreach,
        severity: 'error',
        ref: input.settlementId ?? input.tripId,
        message: 'Requested authority claims violate P8.14 collection non-claim boundaries.',
        recoveryGuidance:
          'P8.14 cannot claim PaymentReceipt issuance, ledger posting, invoice mutation, or warehouse posting authority.',
      });
    }
  }

  // 2. Fail closed on unavailable auth resolver or unverified tenant context.
  if (!input.auth.authResolverAvailable || input.auth.tenantContext.source !== 'auth_token') {
    issues.push({
      code: CollectionErrorCode.AuthUnavailable,
      severity: 'error',
      ref: input.settlementId ?? input.tripId,
      message: 'Authentication resolver is unavailable or tenant context is unverified.',
      recoveryGuidance: 'Fail closed until server-verified auth_token context is supplied.',
    });
  }

  // 3. Reject untrusted client authorization/bypass claims.
  if (hasUntrustedOverride(input)) {
    issues.push({
      code: CollectionErrorCode.UntrustedAuthClaim,
      severity: 'error',
      ref: input.settlementId ?? input.tripId,
      message: 'Untrusted client authorization, tenant, or bypass claims are rejected.',
      recoveryGuidance: 'Rely solely on server-verified principal and tenant context.',
    });
  }

  // 4. NO_AI across all consequential collection, handover, verification & approval roles.
  const roleKinds: Array<{ label: string; kind: ActorKind | null }> = [
    { label: 'principal', kind: input.auth.principal.actorKind },
    { label: 'proposer', kind: input.actors.proposerActorKind },
    { label: 'collector', kind: input.actors.collectorActorKind },
    { label: 'receiver', kind: input.actors.receiverActorKind },
    { label: 'verifier', kind: input.actors.verifierActorKind },
    { label: 'approver', kind: input.actors.approverActorKind },
  ];
  for (const r of roleKinds) {
    if (r.kind === ActorKind.AiAgent) {
      issues.push({
        code: CollectionErrorCode.AiActorForbidden,
        severity: 'error',
        ref: input.settlementId ?? input.tripId,
        message: `AI actor is forbidden for collection role '${r.label}' (NO_AI).`,
        recoveryGuidance:
          'Require an authenticated human actor for all consequential financial evidence decisions.',
      });
    }
  }

  // 5. Tenant isolation across principal, tenantContext, settlement, and declarations.
  if (
    input.auth.tenantContext.tenantId !== input.tenantId ||
    input.auth.principal.tenantId !== input.tenantId ||
    (input.handover !== null && input.handover.settlementTenantId !== input.tenantId)
  ) {
    issues.push({
      code: CollectionErrorCode.CrossTenantMismatch,
      severity: 'error',
      ref: input.settlementId ?? input.tripId,
      message: 'Settlement or auth context crosses tenant boundaries.',
      recoveryGuidance: 'Reject cross-tenant collection references permanently.',
    });
  }

  // Scan top-level reason for secrets.
  scanTextForSecrets(input.reason, 'reason', input.settlementId ?? input.tripId, issues);

  // 6. Idempotency replay vs payload conflict.
  let idempotentReplay = false;
  if (!SHA256_HEX_RE.test(input.requestHashSha256) || !isNonEmpty(input.operationId, 128)) {
    issues.push({
      code: CollectionErrorCode.DuplicateOperation,
      severity: 'error',
      ref: input.operationId || null,
      message: 'operationId and lowercase 64-hex requestHashSha256 are required.',
      recoveryGuidance: 'Supply a deterministic operationId and SHA-256 request digest.',
    });
  } else if (input.priorOperationHashes && input.priorOperationHashes.has(input.operationId)) {
    const priorHash = input.priorOperationHashes.get(input.operationId);
    if (priorHash === input.requestHashSha256) {
      idempotentReplay = true;
    } else {
      issues.push({
        code: CollectionErrorCode.IdempotencyPayloadConflict,
        severity: 'error',
        ref: input.operationId,
        message: 'operationId was previously used with a different SHA-256 payload digest.',
        recoveryGuidance: 'Reject conflicting replay; issue a new operationId for intentional changes.',
      });
    }
  }

  // 7. Optimistic concurrency & terminal state lock on settlement.
  if (
    !Number.isSafeInteger(input.settlementVersion) ||
    !Number.isSafeInteger(input.expectedSettlementVersion) ||
    input.settlementVersion < 1 ||
    input.settlementVersion !== input.expectedSettlementVersion
  ) {
    issues.push({
      code: CollectionErrorCode.StaleVersion,
      severity: 'error',
      ref: input.settlementId ?? input.tripId,
      message: `Settlement version conflict: expected=${input.expectedSettlementVersion} vs current=${input.settlementVersion}.`,
      recoveryGuidance: 'Reload latest settlement version before re-evaluating.',
    });
  }

  if (
    input.currentWorkflowState !== input.targetWorkflowState &&
    TERMINAL_COLLECTION_STATES.has(input.currentWorkflowState)
  ) {
    issues.push({
      code: CollectionErrorCode.TerminalStateLocked,
      severity: 'error',
      ref: input.settlementId ?? input.tripId,
      message: `Collection workflow is in terminal state '${input.currentWorkflowState}' and cannot mutate.`,
      recoveryGuidance:
        'Preserve terminal settlement history immutably; open a compensating record if needed.',
    });
  }

  // 8. Segregation of Duties across proposer, collector, receiver, verifier, and approver.
  const { proposerActorId, collectorActorId, receiverActorId, verifierActorId, approverActorId } =
    input.actors;
  if (!isNonEmpty(proposerActorId, 128) || !isNonEmpty(collectorActorId, 128)) {
    issues.push({
      code: CollectionErrorCode.SodViolation,
      severity: 'error',
      ref: input.settlementId ?? input.tripId,
      message: 'Valid proposerActorId and collectorActorId are required.',
      recoveryGuidance: 'Identify both proposer and collector actors from server-verified identity.',
    });
  }

  const requiresReceiver =
    input.action === 'acknowledge_handover' ||
    input.action === 'verify_physical_cash' ||
    input.action === 'flag_discrepancy' ||
    input.action === 'complete_settlement_review' ||
    input.action === 'request_financial_authority_ack' ||
    input.action === 'close_reconciled';
  if (
    requiresReceiver &&
    (!isNonEmpty(receiverActorId, 128) ||
      receiverActorId === collectorActorId ||
      receiverActorId === proposerActorId)
  ) {
    issues.push({
      code: CollectionErrorCode.SodViolation,
      severity: 'error',
      ref: input.settlementId ?? input.tripId,
      message: 'Receiving actor must be distinct from collector and proposer (SoD).',
      recoveryGuidance: 'Assign an independent receiving actor for physical cash handover acknowledgement.',
    });
  }

  const requiresVerifier =
    input.action === 'verify_physical_cash' ||
    input.action === 'complete_settlement_review' ||
    input.action === 'request_financial_authority_ack' ||
    input.action === 'close_reconciled';
  if (
    requiresVerifier &&
    (!isNonEmpty(verifierActorId, 128) ||
      verifierActorId === collectorActorId ||
      verifierActorId === proposerActorId)
  ) {
    issues.push({
      code: CollectionErrorCode.SodViolation,
      severity: 'error',
      ref: input.settlementId ?? input.tripId,
      message: 'Independent verifier must be distinct from collector and proposer (SoD).',
      recoveryGuidance: 'Assign an independent cashier/verifier distinct from the collector.',
    });
  }

  const requiresApprover =
    input.action === 'close_reconciled' ||
    (input.targetWorkflowState === 'verified_pending_p6_receipt' &&
      input.currentWorkflowState === 'discrepancy_escalated');
  if (
    requiresApprover &&
    (!isNonEmpty(approverActorId, 128) ||
      approverActorId === proposerActorId ||
      approverActorId === collectorActorId)
  ) {
    issues.push({
      code: CollectionErrorCode.SodViolation,
      severity: 'error',
      ref: input.settlementId ?? input.tripId,
      message: 'Settlement approver must be independent from proposer and collector (SoD).',
      recoveryGuidance: 'Obtain independent supervisor approval under P6-OD-09.',
    });
  }

  // 9. P6 Financial Authority availability check (fail closed; NEVER substitute receipt/ledger).
  const p6Available =
    input.financialAuthority.p6PaymentReceiptServiceAvailable &&
    input.financialAuthority.p6ReceiptPolicyRatified;
  const financialAuthorityUnavailable = !p6Available;
  const requestsFinancialAuthorityClaim =
    input.action === 'request_financial_authority_ack' ||
    input.action === 'close_reconciled' ||
    input.targetWorkflowState === 'closed_reconciled';

  if (requestsFinancialAuthorityClaim && financialAuthorityUnavailable) {
    issues.push({
      code: CollectionErrorCode.FinancialAuthorityUnavailable,
      severity: 'error',
      ref: input.settlementId ?? input.tripId,
      message:
        'P6 PaymentReceipt posting authority is unavailable or P6-OD-08 is not ratified; cannot acknowledge receipt or close reconciled.',
      recoveryGuidance:
        'Hold settlement in non-posting verified_pending_p6_receipt state until P6 Payments authority is implemented and P6-OD-08 is ratified.',
    });
  }

  if (
    input.handover !== null &&
    (input.handover.financialAuthorityAckRef !== null ||
      input.handover.financialAuthorityAcceptedAmountPaisa !== null) &&
    !input.financialAuthority.p6PaymentReceiptServiceAvailable
  ) {
    issues.push({
      code: CollectionErrorCode.FinancialAuthorityUnavailable,
      severity: 'error',
      ref: input.settlementId ?? input.tripId,
      message:
        'Cannot record financial authority acknowledgement or accepted amount while P6 PaymentReceipt service is unavailable.',
      recoveryGuidance:
        'Keep financialAuthorityAckRef and financialAuthorityAcceptedAmountPaisa null until real P6 Payments confirmation exists.',
    });
  }

  // 10. Validate declarations: missing, duplicates, tenant, currency, BigInt paisa, non-cash, evidence.
  if (input.declarations.length === 0) {
    issues.push({
      code: CollectionErrorCode.MissingDeclaration,
      severity: 'error',
      ref: input.settlementId ?? input.tripId,
      message: 'At least one collection declaration is required.',
      recoveryGuidance:
        'Record a collection declaration referencing expectedCollectionId, tripId, stopId, and customerId.',
    });
  }

  const seenDeclarationIds = new Set<string>();
  const seenAttemptKeys = new Set<string>();
  const seenEvidenceIds = new Set<string>();
  const seenDigests = new Set<string>();
  const priorDeclarationIds = new Set<string>();
  const priorAttemptKeys = new Set<string>();
  const priorDigests = new Set<string>();

  for (const h of input.priorHistory) {
    priorDeclarationIds.add(h.declarationId);
    priorAttemptKeys.add(`${h.expectedCollectionId}:${h.declarationAttemptNumber}`);
    for (const d of h.evidenceDigests) {
      if (SHA256_HEX_RE.test(d)) priorDigests.add(d);
    }
  }

  const activePriorByExpected = collectActivePriorByExpectedId(input);
  const currentDeclaredByExpected = new Map<string, bigint>();
  const expectedAmountByExpected = new Map<string, bigint>();
  const excessAuthorizedByExpected = new Set<string>();

  let totalExpectedPaisa = 0n;
  let totalDeclaredPaisa = 0n;
  let allHaveEvidence = input.declarations.length > 0;
  let hasNonCash = false;
  let duplicatePaymentEvidenceDetected = false;
  let collectionToStopMatched = input.declarations.length > 0;
  let collectionToInvoiceRefMatched = input.declarations.length > 0;
  let anyExplicitDisputeOrReason = isNonEmpty(input.reason);

  for (const decl of input.declarations) {
    scanTextForSecrets(decl.discrepancyReason, 'discrepancyReason', decl.declarationId, issues);
    scanTextForSecrets(
      decl.excessAuthorityEvidenceRef,
      'excessAuthorityEvidenceRef',
      decl.declarationId,
      issues,
    );

    if (decl.disputeRefId !== null || isNonEmpty(decl.discrepancyReason)) {
      anyExplicitDisputeOrReason = true;
    }

    // Tenant isolation per declaration & upstream refs.
    if (
      decl.declarationTenantId !== input.tenantId ||
      decl.tripTenantId !== input.tenantId ||
      decl.customerTenantId !== input.tenantId ||
      decl.expectedTenantId !== input.tenantId
    ) {
      issues.push({
        code: CollectionErrorCode.CrossTenantMismatch,
        severity: 'error',
        ref: decl.declarationId,
        message: `Declaration '${decl.declarationId}' contains cross-tenant trip, customer, or expected collection references.`,
        recoveryGuidance: 'Reject cross-tenant references permanently.',
      });
    }

    if (decl.tripId !== input.tripId) {
      collectionToStopMatched = false;
      issues.push({
        code: CollectionErrorCode.CrossTenantMismatch,
        severity: 'error',
        ref: decl.declarationId,
        message: `Declaration '${decl.declarationId}' tripId ('${decl.tripId}') does not match evaluation tripId ('${input.tripId}').`,
        recoveryGuidance: 'Match declarations strictly to their assigned trip and stop.',
      });
    }

    if (
      !isNonEmpty(decl.stopId, 128) ||
      !isNonEmpty(decl.attemptId, 128) ||
      !isNonEmpty(decl.customerId, 128) ||
      !isNonEmpty(decl.expectedCollectionId, 128)
    ) {
      collectionToStopMatched = false;
      issues.push({
        code: CollectionErrorCode.MissingDeclaration,
        severity: 'error',
        ref: decl.declarationId,
        message: 'Declaration requires stopId, attemptId, customerId, and expectedCollectionId.',
        recoveryGuidance: 'Bind every declaration to exact P8 stop/attempt and P5 customer identity refs.',
      });
    }

    if (!isNonEmpty(decl.salesOrderId, 128)) {
      collectionToInvoiceRefMatched = false;
      issues.push({
        code: CollectionErrorCode.MissingDeclaration,
        severity: 'error',
        ref: decl.declarationId,
        message: 'Declaration requires an upstream salesOrderId reference.',
        recoveryGuidance: 'Reference the upstream P6 sales order (and invoiceId when issued).',
      });
    }

    // Declaration optimistic concurrency.
    if (
      !Number.isSafeInteger(decl.declarationVersion) ||
      !Number.isSafeInteger(decl.expectedDeclarationVersion) ||
      decl.declarationVersion < 1 ||
      decl.declarationVersion !== decl.expectedDeclarationVersion
    ) {
      issues.push({
        code: CollectionErrorCode.StaleVersion,
        severity: 'error',
        ref: decl.declarationId,
        message: `Declaration version conflict on '${decl.declarationId}'.`,
        recoveryGuidance: 'Reload latest declaration version before re-evaluating.',
      });
    }

    // Duplicate declaration / attempt number protection (without blocking exact idempotent replay).
    const attemptKey = `${decl.expectedCollectionId}:${decl.declarationAttemptNumber}`;
    if (
      !Number.isSafeInteger(decl.declarationAttemptNumber) ||
      decl.declarationAttemptNumber < 1
    ) {
      issues.push({
        code: CollectionErrorCode.InvalidAmount,
        severity: 'error',
        ref: decl.declarationId,
        message: 'declarationAttemptNumber must be a positive safe integer.',
        recoveryGuidance: 'Increment declarationAttemptNumber monotonically per expectedCollectionId.',
      });
    }
    if (seenDeclarationIds.has(decl.declarationId)) {
      duplicatePaymentEvidenceDetected = true;
      issues.push({
        code: CollectionErrorCode.DoubleCountingForbidden,
        severity: 'error',
        ref: decl.declarationId,
        message: `Duplicate declarationId '${decl.declarationId}' in same evaluation batch.`,
        recoveryGuidance: 'Include each declaration once to prevent double counting.',
      });
    } else if (!idempotentReplay && priorDeclarationIds.has(decl.declarationId)) {
      duplicatePaymentEvidenceDetected = true;
      issues.push({
        code: CollectionErrorCode.DuplicateCollection,
        severity: 'error',
        ref: decl.declarationId,
        message: `declarationId '${decl.declarationId}' already exists in immutable collection history.`,
        recoveryGuidance:
          'Do not re-record an existing declaration; use matching operationId/hash for idempotent replay or increment attempt number.',
      });
    }
    seenDeclarationIds.add(decl.declarationId);

    if (seenAttemptKeys.has(attemptKey)) {
      duplicatePaymentEvidenceDetected = true;
      issues.push({
        code: CollectionErrorCode.DoubleCountingForbidden,
        severity: 'error',
        ref: decl.declarationId,
        message: `Duplicate collection attempt '${attemptKey}' in same evaluation batch.`,
        recoveryGuidance: 'Use distinct attempt numbers for multiple partial collection attempts.',
      });
    } else if (!idempotentReplay && priorAttemptKeys.has(attemptKey)) {
      duplicatePaymentEvidenceDetected = true;
      issues.push({
        code: CollectionErrorCode.DuplicateCollection,
        severity: 'error',
        ref: decl.declarationId,
        message: `Collection attempt '${attemptKey}' already exists in history.`,
        recoveryGuidance: 'Increment declarationAttemptNumber for subsequent collection attempts.',
      });
    }
    seenAttemptKeys.add(attemptKey);

    // Currency consistency (PKR where established).
    if (
      decl.expectedCurrency !== SUPPORTED_COST_CURRENCY ||
      decl.declaredCurrency !== SUPPORTED_COST_CURRENCY ||
      decl.expectedCurrency !== decl.declaredCurrency
    ) {
      issues.push({
        code: CollectionErrorCode.CurrencyMismatch,
        severity: 'error',
        ref: decl.declarationId,
        message: `Currency mismatch on '${decl.declarationId}': expected=${decl.expectedCurrency}, declared=${decl.declaredCurrency}; repository supports ${SUPPORTED_COST_CURRENCY} only.`,
        recoveryGuidance: 'Reject non-PKR or mismatched currency values without inventing FX conversion.',
      });
    }

    // Exact BigInt paisa validation.
    const expOk = validateNonNegativePaisa(
      decl.expectedAmountPaisa,
      'expectedAmountPaisa',
      decl.declarationId,
      issues,
    );
    const declOk = validateNonNegativePaisa(
      decl.declaredAmountPaisa,
      'declaredAmountPaisa',
      decl.declarationId,
      issues,
    );

    if (expOk) {
      if (!expectedAmountByExpected.has(decl.expectedCollectionId)) {
        expectedAmountByExpected.set(decl.expectedCollectionId, decl.expectedAmountPaisa);
        totalExpectedPaisa += decl.expectedAmountPaisa;
      } else if (
        expectedAmountByExpected.get(decl.expectedCollectionId) !== decl.expectedAmountPaisa
      ) {
        issues.push({
          code: CollectionErrorCode.AmountMismatch,
          severity: 'error',
          ref: decl.expectedCollectionId,
          message: `Conflicting expectedAmountPaisa values for '${decl.expectedCollectionId}'.`,
          recoveryGuidance: 'Preserve a single immutable upstream expected collectible snapshot per expectedCollectionId.',
        });
      }
    }
    if (declOk) {
      totalDeclaredPaisa += decl.declaredAmountPaisa;
      currentDeclaredByExpected.set(
        decl.expectedCollectionId,
        (currentDeclaredByExpected.get(decl.expectedCollectionId) ?? 0n) + decl.declaredAmountPaisa,
      );
    }

    if (isNonEmpty(decl.excessAuthorityEvidenceRef, 256)) {
      excessAuthorizedByExpected.add(decl.expectedCollectionId);
    }

    // Evidence references & duplicate digest detection.
    if (decl.evidenceRefs.length === 0) {
      allHaveEvidence = false;
      if (input.action !== 'record_declaration' || NON_CASH_METHODS.has(decl.paymentMethod)) {
        issues.push({
          code: CollectionErrorCode.MissingEvidence,
          severity: 'error',
          ref: decl.declarationId,
          message: `Declaration '${decl.declarationId}' is missing supporting evidence references.`,
          recoveryGuidance: 'Attach at least one non-sensitive supporting evidence reference.',
        });
      }
    } else if (
      hasDuplicateEvidenceDigest(decl, seenEvidenceIds, seenDigests, priorDigests, issues)
    ) {
      duplicatePaymentEvidenceDetected = true;
    }

    // Non-cash instrument metadata validation.
    if (NON_CASH_METHODS.has(decl.paymentMethod)) {
      hasNonCash = true;
      if (decl.nonCashMetadata === null) {
        issues.push({
          code: CollectionErrorCode.MissingEvidence,
          severity: 'error',
          ref: decl.declarationId,
          message: `Non-cash paymentMethod '${decl.paymentMethod}' requires nonCashMetadata.`,
          recoveryGuidance: 'Attach redacted instrument metadata without banking secrets or funds-cleared claims.',
        });
      } else {
        validateNonCashMetadata(decl.nonCashMetadata, decl.paymentMethod, decl.declarationId, issues);
      }
    } else if (decl.nonCashMetadata !== null) {
      issues.push({
        code: CollectionErrorCode.InvalidAmount,
        severity: 'error',
        ref: decl.declarationId,
        message: 'Cash declarations must not carry nonCashMetadata.',
        recoveryGuidance: 'Set nonCashMetadata to null for cash declarations.',
      });
    }
  }

  // 11. Partial & excess collection accounting across active prior history + current declarations.
  let remainingExpectedBalancePaisa = 0n;
  let hasExcessUnauthorized = false;
  let hasExcessAuthorized = false;

  for (const [expId, expAmount] of expectedAmountByExpected.entries()) {
    const priorActive = activePriorByExpected.get(expId) ?? 0n;
    const currentDeclared = currentDeclaredByExpected.get(expId) ?? 0n;
    const cumulativeDeclared = priorActive + currentDeclared;

    if (cumulativeDeclared > expAmount) {
      if (excessAuthorizedByExpected.has(expId)) {
        hasExcessAuthorized = true;
      } else {
        hasExcessUnauthorized = true;
        issues.push({
          code: CollectionErrorCode.ExcessCollectionWithoutAuthority,
          severity: 'error',
          ref: expId,
          message: `Cumulative declared amount (${cumulativeDeclared}) exceeds expected (${expAmount}) without excessAuthorityEvidenceRef.`,
          recoveryGuidance:
            'Attach explicit upstream excessAuthorityEvidenceRef or correct the declared amount before proceeding.',
        });
      }
    } else if (cumulativeDeclared < expAmount) {
      remainingExpectedBalancePaisa += expAmount - cumulativeDeclared;
    }
  }

  const hasPartialRemaining = remainingExpectedBalancePaisa > 0n;
  if (hasPartialRemaining && input.action === 'close_reconciled') {
    issues.push({
      code: CollectionErrorCode.PartialCollectionUnresolved,
      severity: 'error',
      ref: input.settlementId ?? input.tripId,
      message: `Unresolved expected balance remains (${remainingExpectedBalancePaisa} paisa); cannot close reconciled.`,
      recoveryGuidance: 'Keep remaining balance explicitly unresolved until subsequent collection or P6 resolution.',
    });
  }

  // 12. Cash handover proposal, receiver acknowledgement, physical verification & variance checks.
  let amountPhysicallyHandedOverPaisa: bigint | null = null;
  let amountIndependentlyVerifiedPaisa: bigint | null = null;
  let amountAcceptedByFinancialAuthorityPaisa: bigint | null = null;
  let hasCollectorReceiverDisagreement = false;
  let discrepancyDeltaPaisa = 0n;

  const requiresHandoverProposal =
    input.action === 'submit_handover_proposal' ||
    input.action === 'acknowledge_handover' ||
    input.action === 'verify_physical_cash' ||
    input.action === 'flag_discrepancy' ||
    input.action === 'complete_settlement_review' ||
    input.action === 'request_financial_authority_ack' ||
    input.action === 'close_reconciled';

  if (requiresHandoverProposal && input.handover === null) {
    issues.push({
      code: CollectionErrorCode.MissingHandoverAcknowledgement,
      severity: 'error',
      ref: input.settlementId ?? input.tripId,
      message: `Action '${input.action}' requires an explicit CashHandoverProposal.`,
      recoveryGuidance: 'Submit a cash handover proposal before acknowledgement, verification, or review.',
    });
  }

  if (input.handover !== null) {
    const ho = input.handover;
    if (ho.currency !== SUPPORTED_COST_CURRENCY) {
      issues.push({
        code: CollectionErrorCode.CurrencyMismatch,
        severity: 'error',
        ref: ho.settlementId,
        message: `Handover currency '${ho.currency}' does not match ${SUPPORTED_COST_CURRENCY}.`,
        recoveryGuidance: 'Use consistent PKR currency across declarations and handover.',
      });
    }

    const propOk = validateNonNegativePaisa(
      ho.proposedHandoverAmountPaisa,
      'proposedHandoverAmountPaisa',
      ho.settlementId,
      issues,
    );

    if (ho.receiverAcknowledged) {
      const recOk = validateNonNegativePaisa(
        ho.receiverCountedAmountPaisa,
        'receiverCountedAmountPaisa',
        ho.settlementId,
        issues,
      );
      if (recOk) {
        amountPhysicallyHandedOverPaisa = ho.receiverCountedAmountPaisa;
        if (propOk && ho.receiverCountedAmountPaisa !== ho.proposedHandoverAmountPaisa) {
          hasCollectorReceiverDisagreement = true;
          discrepancyDeltaPaisa = ho.receiverCountedAmountPaisa - ho.proposedHandoverAmountPaisa;
          const hasDisputeRef =
            input.declarations.some((d) => d.disputeRefId !== null) && anyExplicitDisputeOrReason;
          if (input.action !== 'flag_discrepancy' || !hasDisputeRef) {
            issues.push({
              code: CollectionErrorCode.CollectorReceiverDisagreement,
              severity: 'error',
              ref: ho.settlementId,
              message: `Collector/receiver disagreement: proposed (${ho.proposedHandoverAmountPaisa}) != receiverCounted (${ho.receiverCountedAmountPaisa}).`,
              recoveryGuidance:
                'Preserve both amounts immutably, attach a disputeRefId and reason, and flag discrepancy for independent verification.',
            });
          }
        }
      }
      if (!isNonEmpty(ho.receiverAckEvidenceRef, 256)) {
        issues.push({
          code: CollectionErrorCode.MissingEvidence,
          severity: 'error',
          ref: ho.settlementId,
          message: 'Receiver acknowledgement requires receiverAckEvidenceRef.',
          recoveryGuidance: 'Attach handover slip or acknowledgement evidence reference.',
        });
      }
    } else if (
      input.action === 'acknowledge_handover' ||
      input.action === 'verify_physical_cash' ||
      input.action === 'complete_settlement_review' ||
      input.action === 'request_financial_authority_ack' ||
      input.action === 'close_reconciled'
    ) {
      issues.push({
        code: CollectionErrorCode.MissingHandoverAcknowledgement,
        severity: 'error',
        ref: ho.settlementId,
        message: 'Physical cash handover must be explicitly acknowledged by an independent receiver.',
        recoveryGuidance: 'Record receiverAcknowledged=true with exact receiverCountedAmountPaisa.',
      });
    }

    if (ho.verifierCountedAmountPaisa !== null) {
      const verOk = validateNonNegativePaisa(
        ho.verifierCountedAmountPaisa,
        'verifierCountedAmountPaisa',
        ho.settlementId,
        issues,
      );
      if (verOk) {
        amountIndependentlyVerifiedPaisa = ho.verifierCountedAmountPaisa;
        if (verOk && ho.verifierCountedAmountPaisa !== totalDeclaredPaisa) {
          discrepancyDeltaPaisa = ho.verifierCountedAmountPaisa - totalDeclaredPaisa;
          const hasDisputeRef = input.declarations.some((d) => d.disputeRefId !== null);
          if (!anyExplicitDisputeOrReason) {
            issues.push({
              code: CollectionErrorCode.CashVarianceUnresolved,
              severity: 'error',
              ref: ho.settlementId,
              message: `Cash variance detected: verified (${ho.verifierCountedAmountPaisa}) - declared (${totalDeclaredPaisa}) = ${discrepancyDeltaPaisa} paisa without explicit reason.`,
              recoveryGuidance:
                'Explain the exact BigInt variance and attach a dispute reference; zero automatic write-off.',
            });
          } else if (!hasDisputeRef) {
            issues.push({
              code: CollectionErrorCode.DisputeReferenceRequired,
              severity: 'error',
              ref: ho.settlementId,
              message: 'Non-zero cash variance requires an explicit disputeRefId (DeliveryExceptionId).',
              recoveryGuidance: 'Open a cash_variance DeliveryException and attach its ID.',
            });
          }
        }
      }
      if (!isNonEmpty(ho.verifierEvidenceRef, 256)) {
        issues.push({
          code: CollectionErrorCode.MissingEvidence,
          severity: 'error',
          ref: ho.settlementId,
          message: 'Independent verification requires verifierEvidenceRef.',
          recoveryGuidance: 'Attach cash count sheet or verifier evidence reference.',
        });
      }
    } else if (
      input.action === 'verify_physical_cash' ||
      input.action === 'complete_settlement_review' ||
      input.action === 'request_financial_authority_ack' ||
      input.action === 'close_reconciled'
    ) {
      issues.push({
        code: CollectionErrorCode.MissingHandoverAcknowledgement,
        severity: 'error',
        ref: ho.settlementId,
        message: 'Physical verification count is required; never inferred from declaration or handover.',
        recoveryGuidance: 'Record exact BigInt verifierCountedAmountPaisa after independent count.',
      });
    }

    if (
      p6Available &&
      ho.financialAuthorityAckRef !== null &&
      ho.financialAuthorityAcceptedAmountPaisa !== null
    ) {
      if (
        validateNonNegativePaisa(
          ho.financialAuthorityAcceptedAmountPaisa,
          'financialAuthorityAcceptedAmountPaisa',
          ho.settlementId,
          issues,
        )
      ) {
        amountAcceptedByFinancialAuthorityPaisa = ho.financialAuthorityAcceptedAmountPaisa;
      }
    }
  }

  // 13. Delegate lifecycle transition strictly to P8.04 `collection_evidence` state machine.
  let p804TransitionAllowed = true;
  let nextSettlementVersion: number | null =
    input.currentWorkflowState === input.targetWorkflowState ? input.settlementVersion : null;

  if (input.currentWorkflowState !== input.targetWorkflowState) {
    const facts: DeliveryTransitionPreconditionFacts = {
      driverActorId: input.actors.collectorActorId,
      cashVerificationRecordPresent: amountIndependentlyVerifiedPaisa !== null,
      cashDeclaredPaisa: totalDeclaredPaisa,
      cashVerifiedPaisa: amountIndependentlyVerifiedPaisa ?? undefined,
      cashVariancePaisa:
        amountIndependentlyVerifiedPaisa !== null
          ? amountIndependentlyVerifiedPaisa - totalDeclaredPaisa
          : undefined,
      cashVarianceApproved:
        input.actors.approverActorId !== null &&
        input.actors.approverActorId !== input.actors.collectorActorId &&
        input.actors.approverActorId !== input.actors.proposerActorId &&
        anyExplicitDisputeOrReason,
    };

    const evalRes = evaluateDeliveryTransition({
      domain: 'collection_evidence',
      tenantId: input.tenantId,
      currentState: input.currentWorkflowState,
      targetState: input.targetWorkflowState,
      currentVersion: input.settlementVersion,
      command: {
        contractVersion: DELIVERY_WORKFLOW_CONTRACT_VERSION,
        operationId: input.operationId,
        idempotencyKey: `idem:${input.operationId}`,
        requestHashSha256: input.requestHashSha256,
        expectedVersion: input.expectedSettlementVersion,
        occurredAtUtc: input.evaluatedAtUtc,
        evidenceKeys: [...input.evidenceKeys],
        referenceKeys: [...input.referenceKeys],
        referenceTenantIds: [
          input.tenantId,
          ...(input.handover ? [input.handover.settlementTenantId] : []),
          ...input.declarations.map((d) => d.declarationTenantId),
        ],
        reason: input.reason,
        approvalRefId: input.actors.approverActorId
          ? `approval:${input.actors.approverActorId}`
          : null,
        initiatorActorId: input.auth.principal.actorId,
        approverActorId: input.actors.approverActorId,
      },
      tenantContext: input.auth.tenantContext,
      principal: input.auth.principal,
      facts,
      priorOperationHashes: input.priorOperationHashes,
    });

    p804TransitionAllowed = evalRes.allowed;
    if (evalRes.idempotentReplay) idempotentReplay = true;
    if (!evalRes.allowed) {
      issues.push({
        code: CollectionErrorCode.InvalidTransition,
        severity: 'error',
        ref: input.settlementId ?? input.tripId,
        message: `P8.04 collection_evidence transition ${input.currentWorkflowState} -> ${input.targetWorkflowState} denied: ${evalRes.reason}`,
        recoveryGuidance: evalRes.recoveryPath,
      });
    } else {
      nextSettlementVersion = evalRes.nextVersion;
    }
  }

  // 14. Assemble strictly separated 6 monetary layers, 8 governance stages & reconciliation ref.
  const varianceClassification = classifyVariance({
    hasNonCash,
    hasCollectorReceiverDisagreement,
    discrepancyDeltaPaisa,
    hasExcessUnauthorized,
    hasExcessAuthorized,
    hasPartialRemaining,
    hasExplicitVarianceReason: anyExplicitDisputeOrReason,
  });

  const hasErrors = issues.some((i) => i.severity === 'error');
  const allowed = !hasErrors && p804TransitionAllowed && workflowDiagnostics.length === 0;

  const amountLayers: CollectionAmountLayers = {
    currency: SUPPORTED_COST_CURRENCY,
    amountExpectedPaisa: totalExpectedPaisa,
    amountDeclaredCollectedPaisa: totalDeclaredPaisa,
    amountPhysicallyHandedOverPaisa,
    amountIndependentlyVerifiedPaisa,
    amountAcceptedByFinancialAuthorityPaisa,
    amountPostedToLedgerPaisa: null,
  };

  const custodyStages: CashCustodyGovernanceStages = {
    collectorDeclarationPresent: input.declarations.length > 0,
    supportingEvidencePresent: allHaveEvidence,
    cashHandoverProposalPresent: input.handover !== null,
    receivingActorAcknowledged:
      input.handover !== null &&
      input.handover.receiverAcknowledged &&
      amountPhysicallyHandedOverPaisa !== null,
    physicalVerificationPresent: amountIndependentlyVerifiedPaisa !== null,
    varianceOrDisputeRecorded:
      discrepancyDeltaPaisa !== 0n ||
      hasCollectorReceiverDisagreement ||
      hasExcessUnauthorized ||
      input.declarations.some((d) => d.disputeRefId !== null),
    settlementReviewCompleted:
      allowed &&
      (input.action === 'complete_settlement_review' ||
        input.targetWorkflowState === 'verified_pending_p6_receipt'),
    financialAuthorityAcknowledgementRefPresent:
      p6Available &&
      input.handover !== null &&
      input.handover.financialAuthorityAckRef !== null &&
      amountAcceptedByFinancialAuthorityPaisa !== null,
  };

  const reconciliation: SettlementReconciliationReference = {
    collectionToStopMatched,
    collectionToInvoiceRefMatched,
    handoverToReconciliationRefId: input.handover?.settlementId ?? input.settlementId,
    linkedPaymentReceiptRefId:
      p6Available && input.handover !== null ? input.handover.financialAuthorityAckRef : null,
    varianceClassification,
    duplicatePaymentEvidenceDetected,
    financialAuthorityUnavailable,
    unresolvedSettlement:
      hasPartialRemaining ||
      discrepancyDeltaPaisa !== 0n ||
      hasCollectorReceiverDisagreement ||
      hasExcessUnauthorized ||
      hasNonCash ||
      financialAuthorityUnavailable ||
      !custodyStages.financialAuthorityAcknowledgementRefPresent,
    remainingExpectedBalancePaisa,
    discrepancyDeltaPaisa,
  };

  return buildResult({
    allowed,
    idempotentReplay,
    nextSettlementVersion: allowed ? nextSettlementVersion : null,
    p804TransitionAllowed,
    amountLayers,
    custodyStages,
    reconciliation,
    preservedHistoryDeclarationIds,
    issues,
    workflowDiagnostics,
  });
}
