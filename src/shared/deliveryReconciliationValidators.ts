/**
 * P8.15 — Pure Delivery Reconciliation & Variance Governance Validators.
 *
 * Fail-closed, deterministic evaluator reconciling:
 *   A. Physical quantities (`Q_loaded = Q_delivered + Q_not_delivered` + P8.12 breakdown + P8.13 returns)
 *   B. Delivery & POD evidence (P8.10 outcomes & P8.11 POD verification states)
 *   C. Cash & collection evidence (P8.14 exact BigInt paisa, `Variance = Declared - Verified`)
 *
 * Never executes P3 stock movement, P6 receipt/refund/invoice/AR/Khata posting,
 * P7 warehouse receipt/disposition, or automatic variance write-offs.
 * Delegates P8.04 state machine evaluation strictly to `evaluateDeliveryTransition`.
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
  DELIVERY_LOCK_SUB_TIER,
  type DeliveryReconciliationStatus,
  type PodStatus,
} from './deliveryContracts.ts';
import {
  RECONCILIATION_GOVERNANCE_VERSION,
  RECONCILIATION_NON_CLAIMS,
  ReconciliationErrorCode,
  type DelegatedAuthorityCode,
  type EvaluateDeliveryReconciliationInput,
  type EvidenceReconciliationSummary,
  type MonetaryReconciliationSummary,
  type QuantityReconciliationSummary,
  type ReconciliationEvaluationResult,
  type ReconciliationIssue,
  type ReconciliationLifecycleStage,
  type ReconciliationRecoveryScenario,
  type ReconciliationVarianceCategory,
  type ReconciliationVarianceRecord,
  type VarianceSeverity,
} from './deliveryReconciliationContracts.ts';
import {
  DELIVERY_WORKFLOW_CONTRACT_VERSION,
  type DeliveryTransitionPreconditionFacts,
} from './deliveryWorkflowContracts.ts';
import type { DeliveryWorkflowDiagnostic } from './deliveryWorkflowErrors.ts';
import { validateAuthorityBoundariesInvariant } from './deliveryWorkflowInvariants.ts';
import { evaluateDeliveryTransition } from './deliveryWorkflowValidators.ts';
import { MAX_INVENTORY_SCALED_QUANTITY } from './inventory.ts';
import { ActorKind, type ActorId, type TenantId } from './security.ts';

const SHA256_HEX_RE = /^[a-f0-9]{64}$/;

const DISPUTED_OR_REJECTED_POD: ReadonlySet<PodStatus> = new Set([
  'rejected_tampered',
  'rejected_insufficient',
  'expired_disputed',
]);

const TERMINAL_P804_STATUSES: ReadonlySet<DeliveryReconciliationStatus> = new Set(['balanced']);

function isNonEmpty(v: unknown, maxLen = 512): v is string {
  return typeof v === 'string' && v.trim().length > 0 && v.length <= maxLen;
}

function isValidScaledNonNeg(v: unknown): v is bigint {
  return typeof v === 'bigint' && v >= 0n && v <= MAX_INVENTORY_SCALED_QUANTITY;
}

function hasUntrustedOverride(input: EvaluateDeliveryReconciliationInput): boolean {
  const claims = input.auth.untrustedClientClaims;
  if (!claims) return false;
  return (
    claims.bypassAuth === true ||
    claims.bypassSod === true ||
    claims.assertedApproved === true ||
    claims.assertedReconciliationStatus !== undefined ||
    claims.assertedLifecycleStage !== undefined ||
    (typeof claims.assertedTenantId === 'string' && claims.assertedTenantId !== input.tenantId) ||
    (typeof claims.assertedActorId === 'string' &&
      claims.assertedActorId !== input.auth.principal.actorId)
  );
}

function validateNonNegativePaisa(
  value: unknown,
  label: string,
  ref: string | null,
  issues: ReconciliationIssue[],
): value is bigint {
  if (typeof value === 'number') {
    issues.push({
      code: ReconciliationErrorCode.FloatingPointForbidden,
      severity: 'error',
      ref,
      message: `${label} must be an exact BigInt paisa integer; JS number/floating-point values are forbidden.`,
      recoveryGuidance: 'Use branded BigInt PaisaAmount integers exclusively.',
    });
    return false;
  }
  if (typeof value !== 'bigint') {
    issues.push({
      code: ReconciliationErrorCode.InvalidAmount,
      severity: 'error',
      ref,
      message: `${label} must be an exact BigInt paisa value.`,
      recoveryGuidance: 'Supply a non-negative BigInt PaisaAmount integer.',
    });
    return false;
  }
  if (value < 0n) {
    issues.push({
      code: ReconciliationErrorCode.NegativeAmountForbidden,
      severity: 'error',
      ref,
      message: `${label} cannot be negative.`,
      recoveryGuidance: 'Record variances explicitly rather than negative amounts.',
    });
    return false;
  }
  if (value > MAX_COST_PAISA) {
    issues.push({
      code: ReconciliationErrorCode.InvalidAmount,
      severity: 'error',
      ref,
      message: `${label} exceeds MAX_COST_PAISA safety bound.`,
      recoveryGuidance: 'Verify paisa integer lies within signed 64-bit BIGINT bounds.',
    });
    return false;
  }
  return true;
}

function makeVariance(params: {
  seq: number;
  category: ReconciliationVarianceCategory;
  tenantId: TenantId;
  sourceOperationIds: readonly string[];
  expectedValue: string | null;
  observedValue: string | null;
  exactDiscrepancy: string | null;
  unitOrCurrency: string | null;
  severity: VarianceSeverity;
  resolutionEligible: boolean;
  delegatedAuthority: DelegatedAuthorityCode;
  evidenceRefs: readonly string[];
  ownerActorId: ActorId | null;
  historyRef: string;
  recoveryScenario: ReconciliationRecoveryScenario;
}): ReconciliationVarianceRecord {
  return Object.freeze({
    varianceId: `var:${params.category}:${params.seq}`,
    category: params.category,
    tenantId: params.tenantId,
    sourceOperationIds: Object.freeze([...params.sourceOperationIds]),
    expectedValue: params.expectedValue,
    observedValue: params.observedValue,
    exactDiscrepancy: params.exactDiscrepancy,
    unitOrCurrency: params.unitOrCurrency,
    severity: params.severity,
    resolutionEligible: params.resolutionEligible,
    delegatedAuthority: params.delegatedAuthority,
    evidenceRefs: Object.freeze([...params.evidenceRefs]),
    ownerActorId: params.ownerActorId,
    historyRef: params.historyRef,
    recoveryScenario: params.recoveryScenario,
  });
}

function resolveLifecycleStage(params: {
  input: EvaluateDeliveryReconciliationInput;
  hasErrors: boolean;
  hasVariances: boolean;
  financialAuthorityUnavailable: boolean;
  allowed: boolean;
}): ReconciliationLifecycleStage {
  const { input, hasErrors, hasVariances, financialAuthorityUnavailable, allowed } = params;
  if (input.action === 'mark_blocked_or_unresolved') return 'blocked_or_unresolved';
  if (input.action === 'validate_sources') {
    return hasErrors ? 'blocked_or_unresolved' : 'sources_validated';
  }
  if (input.action === 'calculate_reconciliation') {
    if (hasErrors && !hasVariances) return 'blocked_or_unresolved';
    return hasVariances ? 'variances_identified' : 'reconciliation_calculated';
  }
  if (input.action === 'submit_review') {
    return hasVariances ? 'review_required' : 'reconciliation_calculated';
  }
  if (input.action === 'propose_resolution') {
    // Proposal NEVER implies approval.
    return hasErrors ? 'blocked_or_unresolved' : 'resolution_proposed';
  }
  if (input.action === 'supply_resolution_evidence') {
    if (hasErrors) return 'blocked_or_unresolved';
    return financialAuthorityUnavailable
      ? 'authority_confirmation_pending'
      : 'resolution_evidence_supplied';
  }
  if (input.action === 'attempt_reconciled_closure') {
    if (allowed && !hasVariances && !financialAuthorityUnavailable) {
      return 'reconciled_under_verified_scope';
    }
    return financialAuthorityUnavailable && !hasErrors
      ? 'authority_confirmation_pending'
      : 'blocked_or_unresolved';
  }
  return 'draft';
}

function buildResult(params: {
  allowed: boolean;
  idempotentReplay: boolean;
  nextVersion: number | null;
  nextLifecycleStage: ReconciliationLifecycleStage;
  p804TransitionAllowed: boolean;
  quantitySummary: QuantityReconciliationSummary;
  evidenceSummary: EvidenceReconciliationSummary;
  monetarySummary: MonetaryReconciliationSummary;
  variances: readonly ReconciliationVarianceRecord[];
  preservedSnapshotIds: readonly string[];
  issues: readonly ReconciliationIssue[];
  workflowDiagnostics: readonly DeliveryWorkflowDiagnostic[];
}): ReconciliationEvaluationResult {
  return Object.freeze({
    governanceVersion: RECONCILIATION_GOVERNANCE_VERSION,
    lockSubTier: DELIVERY_LOCK_SUB_TIER,
    warehousePostingFlag: RECONCILIATION_NON_CLAIMS.warehousePostingFlag,
    allowed: params.allowed,
    idempotentReplay: params.idempotentReplay,
    nextVersion: params.nextVersion,
    nextLifecycleStage: params.nextLifecycleStage,
    p804TransitionAllowed: params.p804TransitionAllowed,
    quantitySummary: Object.freeze({ ...params.quantitySummary }),
    evidenceSummary: Object.freeze({ ...params.evidenceSummary }),
    monetarySummary: Object.freeze({ ...params.monetarySummary }),
    variances: Object.freeze(params.variances),
    preservedSnapshotIds: Object.freeze([...params.preservedSnapshotIds]),
    requiresServerSideAuthorization: true as const,
    issues: Object.freeze(params.issues.map((i) => Object.freeze({ ...i }))),
    workflowDiagnostics: Object.freeze(
      params.workflowDiagnostics.map((d) => Object.freeze({ ...d })),
    ),
    executesStockMovementOrAdjustment: RECONCILIATION_NON_CLAIMS.executesStockMovementOrAdjustment,
    executesWarehouseReceiptOrDisposition:
      RECONCILIATION_NON_CLAIMS.executesWarehouseReceiptOrDisposition,
    issuesReceiptOrRefund: RECONCILIATION_NON_CLAIMS.issuesReceiptOrRefund,
    postsInvoiceOrArOrKhata: RECONCILIATION_NON_CLAIMS.postsInvoiceOrArOrKhata,
    postsFinancialLedger: RECONCILIATION_NON_CLAIMS.postsFinancialLedger,
    autoWritesOffVariance: RECONCILIATION_NON_CLAIMS.autoWritesOffVariance,
    resolutionProposalIsApprovedResolution:
      RECONCILIATION_NON_CLAIMS.resolutionProposalIsApprovedResolution,
    reconciledEvidenceIsStockLedgerReconciled:
      RECONCILIATION_NON_CLAIMS.reconciledEvidenceIsStockLedgerReconciled,
    reconciledEvidenceIsFinancialLedgerReconciled:
      RECONCILIATION_NON_CLAIMS.reconciledEvidenceIsFinancialLedgerReconciled,
    declaredReturnIsPhysicallyReceived: RECONCILIATION_NON_CLAIMS.declaredReturnIsPhysicallyReceived,
    enablesWarehousePosting: RECONCILIATION_NON_CLAIMS.enablesWarehousePosting,
    mutatesExistingAuthorityModules: RECONCILIATION_NON_CLAIMS.mutatesExistingAuthorityModules,
    isLiveAuthorization: RECONCILIATION_NON_CLAIMS.isLiveAuthorization,
    isPersisted: RECONCILIATION_NON_CLAIMS.isPersisted,
  });
}

/**
 * Pure, deterministic, fail-closed P8.15 delivery reconciliation and variance
 * governance evaluator. Never mutates stock, warehouse, commercial, or ledger state.
 */
export function evaluateDeliveryReconciliation(
  input: EvaluateDeliveryReconciliationInput,
): ReconciliationEvaluationResult {
  const issues: ReconciliationIssue[] = [];
  const workflowDiagnostics: DeliveryWorkflowDiagnostic[] = [];
  const variances: ReconciliationVarianceRecord[] = [];
  const preservedSnapshotIds = input.priorSnapshots.map((s) => s.snapshotId);
  let varSeq = 1;
  const pushVariance = (v: Omit<Parameters<typeof makeVariance>[0], 'seq'>) => {
    variances.push(makeVariance({ ...v, seq: varSeq++ }));
  };

  // 1. Authority boundary non-claims (reuse P8.06 invariant).
  if (input.requestedAuthorityClaims) {
    const boundaryDiags = validateAuthorityBoundariesInvariant(
      'delivery_reconciliation',
      input.requestedAuthorityClaims,
      input.reconciliationId,
      input.operationId,
    );
    if (boundaryDiags.length > 0) {
      workflowDiagnostics.push(...boundaryDiags);
      issues.push({
        code: ReconciliationErrorCode.NonClaimBoundaryBreach,
        severity: 'error',
        ref: input.reconciliationId,
        message: 'Requested authority claims violate P8.15 reconciliation non-claim boundaries.',
        recoveryGuidance:
          'P8.15 cannot claim stock movement, warehouse posting, receipt, refund, or ledger authority.',
      });
    }
  }

  // 2. Fail closed on unavailable auth resolver or unverified tenant context.
  if (!input.auth.authResolverAvailable || input.auth.tenantContext.source !== 'auth_token') {
    issues.push({
      code: ReconciliationErrorCode.AuthUnavailable,
      severity: 'error',
      ref: input.reconciliationId,
      message: 'Authentication resolver is unavailable or tenant context is unverified.',
      recoveryGuidance: 'Fail closed until server-verified auth_token context is supplied.',
    });
  }

  // 3. Reject untrusted client status/stage/approval/bypass claims.
  if (hasUntrustedOverride(input)) {
    issues.push({
      code: ReconciliationErrorCode.UntrustedAuthClaim,
      severity: 'error',
      ref: input.reconciliationId,
      message: 'Untrusted client reconciliation status, approval, tenant, or bypass claims are rejected.',
      recoveryGuidance: 'Derive reconciliation state solely from verified sources and server auth.',
    });
  }

  // 4. NO_AI across all consequential reconciliation & resolution roles.
  const roleKinds: Array<{ label: string; kind: ActorKind | null }> = [
    { label: 'principal', kind: input.auth.principal.actorKind },
    { label: 'initiator', kind: input.actors.initiatorActorKind },
    { label: 'reviewer', kind: input.actors.reviewerActorKind },
    { label: 'proposer', kind: input.actors.proposerActorKind },
    { label: 'approver', kind: input.actors.approverActorKind },
  ];
  for (const r of roleKinds) {
    if (r.kind === ActorKind.AiAgent) {
      issues.push({
        code: ReconciliationErrorCode.AiActorForbidden,
        severity: 'error',
        ref: input.reconciliationId,
        message: `AI actor is forbidden for reconciliation role '${r.label}' (NO_AI).`,
        recoveryGuidance: 'Require an authenticated human actor for consequential reconciliation decisions.',
      });
    }
  }

  // 5. Tenant & warehouse isolation.
  if (
    input.auth.tenantContext.tenantId !== input.tenantId ||
    input.auth.principal.tenantId !== input.tenantId
  ) {
    issues.push({
      code: ReconciliationErrorCode.CrossTenantMismatch,
      severity: 'error',
      ref: input.reconciliationId,
      message: 'Auth context tenantId does not match reconciliation tenantId.',
      recoveryGuidance: 'Reject cross-tenant reconciliation references permanently.',
    });
  }
  if (input.warehouseId !== input.expectedWarehouseId) {
    issues.push({
      code: ReconciliationErrorCode.WarehouseMismatch,
      severity: 'error',
      ref: input.warehouseId,
      message: `Warehouse '${input.warehouseId}' does not match expected '${input.expectedWarehouseId}'.`,
      recoveryGuidance: 'Reconcile strictly against the authorized trip warehouse.',
    });
  }
  for (const snap of input.priorSnapshots) {
    if (snap.tenantId !== input.tenantId) {
      issues.push({
        code: ReconciliationErrorCode.CrossTenantMismatch,
        severity: 'error',
        ref: snap.snapshotId,
        message: `Prior snapshot '${snap.snapshotId}' crosses tenant boundaries.`,
        recoveryGuidance: 'Exclude and reject cross-tenant snapshot references.',
      });
    }
  }

  // 6. Idempotency replay vs payload conflict.
  let idempotentReplay = false;
  if (!SHA256_HEX_RE.test(input.requestHashSha256) || !isNonEmpty(input.operationId, 128)) {
    issues.push({
      code: ReconciliationErrorCode.DuplicateSourceOperation,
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
        code: ReconciliationErrorCode.IdempotencyPayloadConflict,
        severity: 'error',
        ref: input.operationId,
        message: 'operationId was previously used with a different SHA-256 payload hash.',
        recoveryGuidance: 'Reject conflicting replay; issue a new operationId for intentional recalculations.',
      });
    }
  }

  // 7. Snapshot optimistic concurrency & terminal state lock.
  if (
    !Number.isSafeInteger(input.reconciliationVersion) ||
    !Number.isSafeInteger(input.expectedReconciliationVersion) ||
    input.reconciliationVersion < 1 ||
    input.reconciliationVersion !== input.expectedReconciliationVersion
  ) {
    issues.push({
      code: ReconciliationErrorCode.StaleReconciliationSnapshot,
      severity: 'error',
      ref: input.reconciliationId,
      message: `Snapshot version conflict: expected=${input.expectedReconciliationVersion} vs current=${input.reconciliationVersion}.`,
      recoveryGuidance: 'Reload latest reconciliation snapshot before re-evaluating.',
    });
    pushVariance({
      category: 'conflicting_or_stale_references',
      tenantId: input.tenantId,
      sourceOperationIds: [input.operationId],
      expectedValue: String(input.expectedReconciliationVersion),
      observedValue: String(input.reconciliationVersion),
      exactDiscrepancy: null,
      unitOrCurrency: 'version',
      severity: 'high',
      resolutionEligible: false,
      delegatedAuthority: 'P8',
      evidenceRefs: input.evidenceKeys,
      ownerActorId: input.actors.reviewerActorId,
      historyRef: `${input.reconciliationId}@v${input.reconciliationVersion}`,
      recoveryScenario: 'stale_source_versions',
    });
  }

  if (
    input.currentP804Status !== input.targetP804Status &&
    TERMINAL_P804_STATUSES.has(input.currentP804Status)
  ) {
    issues.push({
      code: ReconciliationErrorCode.TerminalStateLocked,
      severity: 'error',
      ref: input.reconciliationId,
      message: `Reconciliation is already in terminal P8.04 state '${input.currentP804Status}'.`,
      recoveryGuidance: 'Preserve balanced snapshots immutably; open a compensating reconciliation record if needed.',
    });
  }

  // 8. SoD for variance closure / approval.
  if (input.action === 'attempt_reconciled_closure') {
    if (
      !isNonEmpty(input.actors.approverActorId, 128) ||
      input.actors.approverActorId === input.actors.initiatorActorId ||
      (input.actors.proposerActorId !== null &&
        input.actors.approverActorId === input.actors.proposerActorId)
    ) {
      issues.push({
        code: ReconciliationErrorCode.SodViolation,
        severity: 'error',
        ref: input.reconciliationId,
        message: 'Reconciliation closure requires an independent approver distinct from initiator and proposer (SoD).',
        recoveryGuidance: 'Obtain independent supervisor approval under P6-OD-09.',
      });
    }
  }

  const seenSourceOps = new Set<string>();
  const priorSourceOpSet = new Set(input.priorSourceOperationIds);
  const checkSourceOp = (opId: string, ref: string, ver: number, expectedVer: number, tId: TenantId) => {
    if (tId !== input.tenantId) {
      issues.push({
        code: ReconciliationErrorCode.CrossTenantMismatch,
        severity: 'error',
        ref,
        message: `Source '${ref}' crosses tenant boundaries.`,
        recoveryGuidance: 'Reject cross-tenant source records permanently.',
      });
    }
    if (!isNonEmpty(opId, 128)) {
      issues.push({
        code: ReconciliationErrorCode.DuplicateSourceOperation,
        severity: 'error',
        ref,
        message: `Source '${ref}' is missing sourceOperationId.`,
        recoveryGuidance: 'Bind every reconciliation input to its immutable sourceOperationId.',
      });
    } else if (seenSourceOps.has(opId) || (!idempotentReplay && priorSourceOpSet.has(opId))) {
      issues.push({
        code: ReconciliationErrorCode.DuplicateSourceOperation,
        severity: 'error',
        ref: opId,
        message: `Duplicate sourceOperationId '${opId}' detected.`,
        recoveryGuidance: 'Deduplicate source operations to prevent double counting.',
      });
    }
    seenSourceOps.add(opId);

    if (
      !Number.isSafeInteger(ver) ||
      !Number.isSafeInteger(expectedVer) ||
      ver < 1 ||
      ver !== expectedVer
    ) {
      issues.push({
        code: ReconciliationErrorCode.StaleSourceVersion,
        severity: 'error',
        ref,
        message: `Stale source version on '${ref}': expected=${expectedVer}, current=${ver}.`,
        recoveryGuidance: 'Reload latest immutable source version before recalculating.',
      });
      pushVariance({
        category: 'conflicting_or_stale_references',
        tenantId: input.tenantId,
        sourceOperationIds: [opId],
        expectedValue: String(expectedVer),
        observedValue: String(ver),
        exactDiscrepancy: null,
        unitOrCurrency: 'version',
        severity: 'high',
        resolutionEligible: false,
        delegatedAuthority: 'P8',
        evidenceRefs: [],
        ownerActorId: input.actors.reviewerActorId,
        historyRef: `${ref}@v${ver}`,
        recoveryScenario: 'stale_source_versions',
      });
    }
  };

  // =========================================================================
  // DOMAIN A — PHYSICAL QUANTITY RECONCILIATION (BigInt scaled, scale = 1000)
  // =========================================================================
  const seenManifestLines = new Set<string>();
  let totalLoadedQty = 0n;
  let totalCustodyAcknowledgedQty = 0n;
  let totalDeliveredQty = 0n;
  let totalNotDeliveredQty = 0n;
  let totalDriverDeclaredReturnQty = 0n;
  let totalWarehouseReceivedKnown = 0n;
  let anyWarehouseReturnReceived = false;
  let allReturnsHaveWarehouseReceipt = true;
  let totalDisputedReturnQty = 0n;
  let totalUnresolvedQty = 0n;
  let totalConservationDeltaQty = 0n;
  let conservationBalanced = input.quantityLines.length > 0;

  for (const line of input.quantityLines) {
    checkSourceOp(
      line.sourceOperationId,
      line.manifestLineId,
      line.sourceVersion,
      line.expectedSourceVersion,
      line.tenantId,
    );

    if (seenManifestLines.has(line.manifestLineId)) {
      conservationBalanced = false;
      issues.push({
        code: ReconciliationErrorCode.DoubleCountingForbidden,
        severity: 'error',
        ref: line.manifestLineId,
        message: `Duplicate manifestLineId '${line.manifestLineId}' in quantity reconciliation.`,
        recoveryGuidance: 'Include each manifest line once to prevent double counting.',
      });
    }
    seenManifestLines.add(line.manifestLineId);

    // SKU / unit / batch identity consistency.
    if (
      line.productId !== line.expectedProductId ||
      line.baseUnitId !== line.expectedBaseUnitId ||
      line.batchId !== line.expectedBatchId
    ) {
      conservationBalanced = false;
      issues.push({
        code: ReconciliationErrorCode.SkuUnitBatchMismatch,
        severity: 'error',
        ref: line.manifestLineId,
        message: `SKU/unit/batch mismatch on '${line.manifestLineId}'.`,
        recoveryGuidance: 'Hold mismatched item for P7 inspection/quarantine without rewriting manifest identity.',
      });
      pushVariance({
        category: 'wrong_sku_unit_batch',
        tenantId: input.tenantId,
        sourceOperationIds: [line.sourceOperationId],
        expectedValue: `${line.expectedProductId}|${line.expectedBaseUnitId}|${line.expectedBatchId ?? 'null'}`,
        observedValue: `${line.productId}|${line.baseUnitId}|${line.batchId ?? 'null'}`,
        exactDiscrepancy: null,
        unitOrCurrency: line.expectedBaseUnitId,
        severity: 'critical',
        resolutionEligible: false,
        delegatedAuthority: 'P7',
        evidenceRefs: line.evidenceRefs,
        ownerActorId: input.actors.reviewerActorId,
        historyRef: `${line.manifestLineId}@v${line.sourceVersion}`,
        recoveryScenario: 'wrong_batch_unit',
      });
    }

    const b = line.notDeliveredBreakdown;
    const qtysValid =
      isValidScaledNonNeg(line.loadedQty) &&
      isValidScaledNonNeg(line.custodyAcknowledgedQty) &&
      isValidScaledNonNeg(line.deliveredQty) &&
      isValidScaledNonNeg(line.notDeliveredQty) &&
      isValidScaledNonNeg(b.proposedReturnQty) &&
      isValidScaledNonNeg(b.returnPhysicallyUnverifiedQty) &&
      isValidScaledNonNeg(b.disputedQty) &&
      isValidScaledNonNeg(b.stillInCustodyQty) &&
      isValidScaledNonNeg(b.unresolvedQty) &&
      isValidScaledNonNeg(line.driverDeclaredReturnQty) &&
      (line.warehousePhysicallyReceivedReturnQty === null ||
        isValidScaledNonNeg(line.warehousePhysicallyReceivedReturnQty)) &&
      isValidScaledNonNeg(line.disputedReturnQty) &&
      isValidScaledNonNeg(line.unresolvedReturnQty);

    if (!qtysValid) {
      conservationBalanced = false;
      issues.push({
        code: ReconciliationErrorCode.InvalidQuantity,
        severity: 'error',
        ref: line.manifestLineId,
        message: 'All reconciliation quantities must be non-negative exact BigInt scaled integers.',
        recoveryGuidance: 'Supply QUANTITY_SCALE=1000 BigInt values within MAX_INVENTORY_SCALED_QUANTITY.',
      });
      continue;
    }

    // Core conservation chain: Q_loaded = Q_delivered + Q_not_delivered.
    const accounted = line.deliveredQty + line.notDeliveredQty;
    const delta = accounted - line.loadedQty;
    if (delta !== 0n) {
      conservationBalanced = false;
      totalConservationDeltaQty += delta;
      const isExcess = delta > 0n;
      issues.push({
        code: ReconciliationErrorCode.QuantityConservationMismatch,
        severity: 'error',
        ref: line.manifestLineId,
        message: `Conservation breach on '${line.manifestLineId}': loaded (${line.loadedQty}) != delivered (${line.deliveredQty}) + notDelivered (${line.notDeliveredQty}).`,
        recoveryGuidance: isExcess
          ? 'Investigate surplus quantity before closure; delegate adjustments strictly to P3.3.'
          : 'Record exact missing quantity and escalate exception; delegate adjustments strictly to P3.3.',
      });
      pushVariance({
        category: isExcess ? 'excess_quantity' : 'missing_quantity',
        tenantId: input.tenantId,
        sourceOperationIds: [line.sourceOperationId],
        expectedValue: line.loadedQty.toString(),
        observedValue: accounted.toString(),
        exactDiscrepancy: delta.toString(),
        unitOrCurrency: line.baseUnitId,
        severity: 'critical',
        resolutionEligible: false,
        delegatedAuthority: 'P3.3',
        evidenceRefs: line.evidenceRefs,
        ownerActorId: input.actors.reviewerActorId,
        historyRef: `${line.manifestLineId}@v${line.sourceVersion}`,
        recoveryScenario: isExcess ? 'quantity_surplus' : 'quantity_shortage',
      });
    }

    // Mutually exclusive P8.12 not-delivered breakdown check.
    const breakdownSum =
      b.proposedReturnQty +
      b.returnPhysicallyUnverifiedQty +
      b.disputedQty +
      b.stillInCustodyQty +
      b.unresolvedQty;
    if (breakdownSum !== line.notDeliveredQty) {
      conservationBalanced = false;
      issues.push({
        code: ReconciliationErrorCode.QuantityConservationMismatch,
        severity: 'error',
        ref: line.manifestLineId,
        message: `Not-delivered breakdown sum (${breakdownSum}) != notDeliveredQty (${line.notDeliveredQty}).`,
        recoveryGuidance: 'Reclassify not-delivered quantities into mutually exclusive P8.12 buckets.',
      });
      pushVariance({
        category: 'unresolved_reconciliation',
        tenantId: input.tenantId,
        sourceOperationIds: [line.sourceOperationId],
        expectedValue: line.notDeliveredQty.toString(),
        observedValue: breakdownSum.toString(),
        exactDiscrepancy: (breakdownSum - line.notDeliveredQty).toString(),
        unitOrCurrency: line.baseUnitId,
        severity: 'high',
        resolutionEligible: false,
        delegatedAuthority: 'P8',
        evidenceRefs: line.evidenceRefs,
        ownerActorId: input.actors.reviewerActorId,
        historyRef: `${line.manifestLineId}@v${line.sourceVersion}`,
        recoveryScenario: 'conflicting_reconciliation_results',
      });
    }

    // Declared return vs warehouse physically received return (never collapsed).
    if (line.driverDeclaredReturnQty > 0n) {
      if (line.warehousePhysicallyReceivedReturnQty === null) {
        allReturnsHaveWarehouseReceipt = false;
        conservationBalanced = false;
        issues.push({
          code: ReconciliationErrorCode.ReturnNotReceived,
          severity: 'error',
          ref: line.manifestLineId,
          message: `Driver declared return (${line.driverDeclaredReturnQty}) without warehouse physical receipt.`,
          recoveryGuidance: 'Hold return unreceived; never treat declared return as physically received stock.',
        });
        pushVariance({
          category: 'return_declared_not_received',
          tenantId: input.tenantId,
          sourceOperationIds: [line.sourceOperationId],
          expectedValue: line.driverDeclaredReturnQty.toString(),
          observedValue: null,
          exactDiscrepancy: null,
          unitOrCurrency: line.baseUnitId,
          severity: 'high',
          resolutionEligible: false,
          delegatedAuthority: 'P7',
          evidenceRefs: line.evidenceRefs,
          ownerActorId: input.actors.reviewerActorId,
          historyRef: `${line.returnDeclarationId ?? line.manifestLineId}@v${line.sourceVersion}`,
          recoveryScenario: 'partial_physical_return',
        });
      } else {
        anyWarehouseReturnReceived = true;
        totalWarehouseReceivedKnown += line.warehousePhysicallyReceivedReturnQty;
        const retDelta = line.warehousePhysicallyReceivedReturnQty - line.driverDeclaredReturnQty;
        if (retDelta !== 0n) {
          conservationBalanced = false;
          pushVariance({
            category: 'warehouse_receipt_discrepancy',
            tenantId: input.tenantId,
            sourceOperationIds: [line.sourceOperationId],
            expectedValue: line.driverDeclaredReturnQty.toString(),
            observedValue: line.warehousePhysicallyReceivedReturnQty.toString(),
            exactDiscrepancy: retDelta.toString(),
            unitOrCurrency: line.baseUnitId,
            severity: 'high',
            resolutionEligible: false,
            delegatedAuthority: 'P7',
            evidenceRefs: line.evidenceRefs,
            ownerActorId: input.actors.reviewerActorId,
            historyRef: `${line.warehouseReturnHandoverId ?? line.manifestLineId}@v${line.sourceVersion}`,
            recoveryScenario:
              retDelta < 0n ? 'partial_physical_return' : 'driver_warehouse_return_mismatch',
          });
        }
      }
    }

    totalLoadedQty += line.loadedQty;
    totalCustodyAcknowledgedQty += line.custodyAcknowledgedQty;
    totalDeliveredQty += line.deliveredQty;
    totalNotDeliveredQty += line.notDeliveredQty;
    totalDriverDeclaredReturnQty += line.driverDeclaredReturnQty;
    totalDisputedReturnQty += line.disputedReturnQty + b.disputedQty;
    totalUnresolvedQty += line.unresolvedReturnQty + b.unresolvedQty;
  }

  // =========================================================================
  // DOMAIN B — DELIVERY & POD EVIDENCE RECONCILIATION (P8.10 / P8.11)
  // =========================================================================
  let verifiedPodCount = 0;
  let missingPodCount = 0;
  let disputedOrRejectedPodCount = 0;
  let conflictingOutcomeCount = 0;

  for (const ev of input.evidenceItems) {
    checkSourceOp(
      ev.sourceOperationId,
      `${ev.stopId}:${ev.attemptId}`,
      ev.sourceVersion,
      ev.expectedSourceVersion,
      ev.tenantId,
    );

    if (ev.conflictingOutcomeFlag) {
      conflictingOutcomeCount++;
      issues.push({
        code: ReconciliationErrorCode.ConflictingOutcomes,
        severity: 'error',
        ref: ev.attemptId,
        message: `Conflicting delivery outcome recorded on stop '${ev.stopId}' / attempt '${ev.attemptId}'.`,
        recoveryGuidance: 'Preserve all outcome records and escalate conflicting outcomes for independent review.',
      });
      pushVariance({
        category: 'conflicting_or_stale_references',
        tenantId: input.tenantId,
        sourceOperationIds: [ev.sourceOperationId],
        expectedValue: 'consistent_outcome',
        observedValue: 'conflicting_outcome',
        exactDiscrepancy: null,
        unitOrCurrency: null,
        severity: 'high',
        resolutionEligible: false,
        delegatedAuthority: 'P8',
        evidenceRefs: ev.evidenceRefs,
        ownerActorId: input.actors.reviewerActorId,
        historyRef: `${ev.attemptId}@v${ev.sourceVersion}`,
        recoveryScenario: 'conflicting_reconciliation_results',
      });
    }

    if (ev.podStatus === 'verified' && ev.podRecordId !== null) {
      verifiedPodCount++;
    } else if (ev.podStatus !== null && DISPUTED_OR_REJECTED_POD.has(ev.podStatus)) {
      disputedOrRejectedPodCount++;
      issues.push({
        code: ReconciliationErrorCode.PodDisputedOrRejected,
        severity: 'error',
        ref: ev.podRecordId ?? ev.stopId,
        message: `POD on stop '${ev.stopId}' is '${ev.podStatus}'.`,
        recoveryGuidance: 'Preserve disputed/rejected POD immutably and escalate to P6/P8 review.',
      });
      pushVariance({
        category: 'pod_disputed_or_rejected',
        tenantId: input.tenantId,
        sourceOperationIds: [ev.sourceOperationId],
        expectedValue: 'verified',
        observedValue: ev.podStatus,
        exactDiscrepancy: null,
        unitOrCurrency: null,
        severity: 'high',
        resolutionEligible: false,
        delegatedAuthority: 'P6',
        evidenceRefs: ev.evidenceRefs,
        ownerActorId: input.actors.reviewerActorId,
        historyRef: `${ev.podRecordId ?? ev.stopId}@v${ev.sourceVersion}`,
        recoveryScenario: 'disputed_delivery',
      });
    } else if (ev.outcomeRecorded) {
      missingPodCount++;
      issues.push({
        code: ReconciliationErrorCode.MissingPodEvidence,
        severity: 'error',
        ref: ev.stopId,
        message: `Delivery outcome on stop '${ev.stopId}' is missing verified POD evidence.`,
        recoveryGuidance: 'Attach verified P8.11 POD evidence before closing stop reconciliation.',
      });
      pushVariance({
        category: 'delivery_evidence_missing',
        tenantId: input.tenantId,
        sourceOperationIds: [ev.sourceOperationId],
        expectedValue: 'verified',
        observedValue: ev.podStatus,
        exactDiscrepancy: null,
        unitOrCurrency: null,
        severity: 'medium',
        resolutionEligible: true,
        delegatedAuthority: 'P8',
        evidenceRefs: ev.evidenceRefs,
        ownerActorId: input.actors.reviewerActorId,
        historyRef: `${ev.stopId}@v${ev.sourceVersion}`,
        recoveryScenario: 'missing_pod',
      });
    }
  }

  // =========================================================================
  // DOMAIN C — CASH & COLLECTION RECONCILIATION (P8.14, BigInt paisa)
  // =========================================================================
  const financialAuthorityUnavailable = !input.authorities.p6PaymentsPostingAvailable;
  const seenDeclIds = new Set<string>();
  const seenEvidenceDigests = new Set<string>();
  let totalExpectedPaisa = 0n;
  let totalDeclaredPaisa = 0n;
  let totalHandedOverKnown = 0n;
  let totalVerifiedKnown = 0n;
  let totalAcceptedKnown = 0n;
  let totalPostedKnown = 0n;
  let anyHandedOver = false;
  let anyVerified = false;
  let allVerified = input.collectionItems.length > 0;
  let anyAccepted = false;
  let anyPosted = false;
  let currencyOut: typeof SUPPORTED_COST_CURRENCY | null =
    input.collectionItems.length > 0 ? SUPPORTED_COST_CURRENCY : null;

  for (const col of input.collectionItems) {
    checkSourceOp(
      col.sourceOperationId,
      col.declarationId,
      col.sourceVersion,
      col.expectedSourceVersion,
      col.tenantId,
    );

    if (seenDeclIds.has(col.declarationId)) {
      issues.push({
        code: ReconciliationErrorCode.DoubleCountingForbidden,
        severity: 'error',
        ref: col.declarationId,
        message: `Duplicate collection declarationId '${col.declarationId}' detected.`,
        recoveryGuidance: 'Include each collection declaration once to prevent double counting.',
      });
    }
    seenDeclIds.add(col.declarationId);

    for (const digest of col.evidenceDigests) {
      if (SHA256_HEX_RE.test(digest)) {
        if (seenEvidenceDigests.has(digest)) {
          issues.push({
            code: ReconciliationErrorCode.DoubleCountingForbidden,
            severity: 'error',
            ref: col.declarationId,
            message: `Duplicate collection evidence digest detected on '${col.declarationId}'.`,
            recoveryGuidance: 'Investigate duplicate payment evidence with P6 before resolution.',
          });
          pushVariance({
            category: 'collection_evidence_missing',
            tenantId: input.tenantId,
            sourceOperationIds: [col.sourceOperationId],
            expectedValue: 'unique_evidence_digest',
            observedValue: 'duplicate_evidence_digest',
            exactDiscrepancy: null,
            unitOrCurrency: col.currency,
            severity: 'high',
            resolutionEligible: false,
            delegatedAuthority: 'P6',
            evidenceRefs: col.evidenceRefs,
            ownerActorId: input.actors.reviewerActorId,
            historyRef: `${col.declarationId}@v${col.sourceVersion}`,
            recoveryScenario: 'duplicate_collection_evidence',
          });
        }
        seenEvidenceDigests.add(digest);
      }
    }

    if (col.currency !== SUPPORTED_COST_CURRENCY) {
      currencyOut = null;
      issues.push({
        code: ReconciliationErrorCode.CurrencyMismatch,
        severity: 'error',
        ref: col.declarationId,
        message: `Collection currency '${col.currency}' is not supported; expected ${SUPPORTED_COST_CURRENCY}.`,
        recoveryGuidance: 'Reject non-PKR currency without inventing FX conversion.',
      });
    }

    const expOk = validateNonNegativePaisa(col.expectedAmountPaisa, 'expectedAmountPaisa', col.declarationId, issues);
    const declOk = validateNonNegativePaisa(col.declaredAmountPaisa, 'declaredAmountPaisa', col.declarationId, issues);
    if (expOk) totalExpectedPaisa += col.expectedAmountPaisa;
    if (declOk) totalDeclaredPaisa += col.declaredAmountPaisa;

    if (col.handedOverAmountPaisa !== null) {
      if (validateNonNegativePaisa(col.handedOverAmountPaisa, 'handedOverAmountPaisa', col.declarationId, issues)) {
        anyHandedOver = true;
        totalHandedOverKnown += col.handedOverAmountPaisa;
      }
    }

    if (col.verifiedAmountPaisa !== null) {
      if (validateNonNegativePaisa(col.verifiedAmountPaisa, 'verifiedAmountPaisa', col.declarationId, issues)) {
        anyVerified = true;
        totalVerifiedKnown += col.verifiedAmountPaisa;
        if (declOk) {
          // Exact P8.15 formula: Variance = DeclaredAmountPaisa - VerifiedAmountPaisa
          const lineVariance = col.declaredAmountPaisa - col.verifiedAmountPaisa;
          if (lineVariance !== 0n) {
            const isShortage = lineVariance > 0n;
            issues.push({
              code: ReconciliationErrorCode.CashVarianceUnresolved,
              severity: 'error',
              ref: col.declarationId,
              message: `Cash variance on '${col.declarationId}': declared (${col.declaredAmountPaisa}) - verified (${col.verifiedAmountPaisa}) = ${lineVariance} paisa.`,
              recoveryGuidance:
                'Preserve exact BigInt cash variance and escalate to P6 under P6-OD-08 / P8-OD-02; zero auto-write-off.',
            });
            pushVariance({
              category: isShortage ? 'cash_shortage' : 'cash_surplus',
              tenantId: input.tenantId,
              sourceOperationIds: [col.sourceOperationId],
              expectedValue: col.declaredAmountPaisa.toString(),
              observedValue: col.verifiedAmountPaisa.toString(),
              exactDiscrepancy: lineVariance.toString(),
              unitOrCurrency: col.currency,
              severity: 'high',
              resolutionEligible: false,
              delegatedAuthority: 'P6',
              evidenceRefs: col.evidenceRefs,
              ownerActorId: input.actors.reviewerActorId,
              historyRef: `${col.declarationId}@v${col.sourceVersion}`,
              recoveryScenario: isShortage ? 'cash_shortage' : 'cash_surplus',
            });
          }
        }
      }
    } else {
      allVerified = false;
    }

    if (col.evidenceRefs.length === 0) {
      issues.push({
        code: ReconciliationErrorCode.MissingCollectionEvidence,
        severity: 'error',
        ref: col.declarationId,
        message: `Collection declaration '${col.declarationId}' is missing supporting evidence references.`,
        recoveryGuidance: 'Attach non-sensitive collection evidence references.',
      });
      pushVariance({
        category: 'collection_evidence_missing',
        tenantId: input.tenantId,
        sourceOperationIds: [col.sourceOperationId],
        expectedValue: 'non_empty_evidence_refs',
        observedValue: null,
        exactDiscrepancy: null,
        unitOrCurrency: col.currency,
        severity: 'medium',
        resolutionEligible: true,
        delegatedAuthority: 'P6',
        evidenceRefs: [],
        ownerActorId: input.actors.reviewerActorId,
        historyRef: `${col.declarationId}@v${col.sourceVersion}`,
        recoveryScenario: 'missing_financial_authority',
      });
    }

    // Strict null-posting guarantee when financial posting authority is unavailable.
    if (col.postedAmountPaisa !== null) {
      if (financialAuthorityUnavailable) {
        issues.push({
          code: ReconciliationErrorCode.ForgedPostingAmountForbidden,
          severity: 'error',
          ref: col.declarationId,
          message: `postedAmountPaisa must be strictly null while P6 financial posting authority is unavailable (received non-null value).`,
          recoveryGuidance: 'Never fabricate 0n or a posted amount when financial posting authority is unavailable.',
        });
      } else if (
        validateNonNegativePaisa(col.postedAmountPaisa, 'postedAmountPaisa', col.declarationId, issues)
      ) {
        anyPosted = true;
        totalPostedKnown += col.postedAmountPaisa;
      }
    }

    if (col.financialAuthorityAcceptedAmountPaisa !== null && !financialAuthorityUnavailable) {
      if (
        validateNonNegativePaisa(
          col.financialAuthorityAcceptedAmountPaisa,
          'financialAuthorityAcceptedAmountPaisa',
          col.declarationId,
          issues,
        )
      ) {
        anyAccepted = true;
        totalAcceptedKnown += col.financialAuthorityAcceptedAmountPaisa;
      }
    }
  }

  // Flag unavailable P6 financial posting authority whenever collections exist or closure is attempted.
  if (
    financialAuthorityUnavailable &&
    (input.collectionItems.length > 0 || input.action === 'attempt_reconciled_closure')
  ) {
    pushVariance({
      category: 'financial_authority_unavailable',
      tenantId: input.tenantId,
      sourceOperationIds: input.collectionItems.map((c) => c.sourceOperationId),
      expectedValue: 'p6_payment_receipt_service_available',
      observedValue: 'unavailable',
      exactDiscrepancy: null,
      unitOrCurrency: SUPPORTED_COST_CURRENCY,
      severity: 'high',
      resolutionEligible: false,
      delegatedAuthority: 'P6',
      evidenceRefs: input.evidenceKeys,
      ownerActorId: input.actors.reviewerActorId,
      historyRef: `${input.reconciliationId}@v${input.reconciliationVersion}`,
      recoveryScenario: 'missing_financial_authority',
    });
    if (input.action === 'attempt_reconciled_closure') {
      issues.push({
        code: ReconciliationErrorCode.UpstreamAuthorityUnavailable,
        severity: 'error',
        ref: input.reconciliationId,
        message: 'Cannot close reconciled while P6 financial posting authority is unavailable.',
        recoveryGuidance:
          'Hold in authority_confirmation_pending with postedAmountPaisa=null until P6 Payments authority is implemented.',
      });
    }
  }

  // Guard closure against open variances or open exceptions.
  if (
    input.action === 'attempt_reconciled_closure' &&
    (variances.length > 0 || input.openExceptionIds.length > 0 || totalUnresolvedQty > 0n)
  ) {
    issues.push({
      code: ReconciliationErrorCode.UnauthorizedVarianceClosure,
      severity: 'error',
      ref: input.reconciliationId,
      message: 'Cannot close reconciled while variances, open exceptions, or unresolved quantities remain.',
      recoveryGuidance: 'Resolve every variance through its delegated authority (P3.3/P5/P6/P7/P8) before closure.',
    });
  }

  const varianceDeclaredMinusVerifiedPaisa: bigint | null =
    input.collectionItems.length > 0 && allVerified
      ? totalDeclaredPaisa - totalVerifiedKnown
      : null;

  // Delegate P8.04 state machine evaluation strictly to `delivery_reconciliation`.
  let p804TransitionAllowed = true;
  let nextVersion: number | null =
    input.currentP804Status === input.targetP804Status ? input.reconciliationVersion : null;

  if (input.currentP804Status !== input.targetP804Status) {
    const facts: DeliveryTransitionPreconditionFacts = {
      reconciliationDeltaQtyScaled: totalConservationDeltaQty,
      reconciliationUnresolvedQtyScaled: totalUnresolvedQty,
      reconciliationCashVariancePaisa: varianceDeclaredMinusVerifiedPaisa ?? undefined,
      openExceptionCount: input.openExceptionIds.length,
    };

    const evalRes = evaluateDeliveryTransition({
      domain: 'delivery_reconciliation',
      tenantId: input.tenantId,
      currentState: input.currentP804Status,
      targetState: input.targetP804Status,
      currentVersion: input.reconciliationVersion,
      command: {
        contractVersion: DELIVERY_WORKFLOW_CONTRACT_VERSION,
        operationId: input.operationId,
        idempotencyKey: `idem:${input.operationId}`,
        requestHashSha256: input.requestHashSha256,
        expectedVersion: input.expectedReconciliationVersion,
        occurredAtUtc: input.evaluatedAtUtc,
        evidenceKeys: [...input.evidenceKeys],
        referenceKeys: [...input.referenceKeys],
        referenceTenantIds: [
          input.tenantId,
          ...input.quantityLines.map((l) => l.tenantId),
          ...input.evidenceItems.map((e) => e.tenantId),
          ...input.collectionItems.map((c) => c.tenantId),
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
        code: ReconciliationErrorCode.InvalidTransition,
        severity: 'error',
        ref: input.reconciliationId,
        message: `P8.04 delivery_reconciliation transition ${input.currentP804Status} -> ${input.targetP804Status} denied: ${evalRes.reason}`,
        recoveryGuidance: evalRes.recoveryPath,
      });
    } else {
      nextVersion = evalRes.nextVersion;
    }
  }

  const hasErrors = issues.some((i) => i.severity === 'error');
  const allowed = !hasErrors && p804TransitionAllowed && workflowDiagnostics.length === 0;

  const nextLifecycleStage = resolveLifecycleStage({
    input,
    hasErrors,
    hasVariances: variances.length > 0,
    financialAuthorityUnavailable,
    allowed,
  });

  const quantitySummary: QuantityReconciliationSummary = {
    totalLoadedQty,
    totalCustodyAcknowledgedQty,
    totalDeliveredQty,
    totalNotDeliveredQty,
    totalDriverDeclaredReturnQty,
    totalWarehousePhysicallyReceivedReturnQty:
      anyWarehouseReturnReceived && allReturnsHaveWarehouseReceipt
        ? totalWarehouseReceivedKnown
        : null,
    totalDisputedReturnQty,
    totalUnresolvedQty,
    totalConservationDeltaQty,
    conservationBalanced,
  };

  const evidenceSummary: EvidenceReconciliationSummary = {
    totalStopsChecked: input.evidenceItems.length,
    verifiedPodCount,
    missingPodCount,
    disputedOrRejectedPodCount,
    conflictingOutcomeCount,
  };

  const monetarySummary: MonetaryReconciliationSummary = {
    currency: currencyOut,
    totalExpectedPaisa,
    totalDeclaredPaisa,
    totalHandedOverPaisa: anyHandedOver ? totalHandedOverKnown : null,
    totalVerifiedPaisa: anyVerified ? totalVerifiedKnown : null,
    totalFinancialAuthorityAcceptedPaisa:
      !financialAuthorityUnavailable && anyAccepted ? totalAcceptedKnown : null,
    totalPostedPaisa: !financialAuthorityUnavailable && anyPosted ? totalPostedKnown : null,
    varianceDeclaredMinusVerifiedPaisa,
    financialAuthorityUnavailable,
  };

  return buildResult({
    allowed,
    idempotentReplay,
    nextVersion: allowed ? nextVersion : null,
    nextLifecycleStage,
    p804TransitionAllowed,
    quantitySummary,
    evidenceSummary,
    monetarySummary,
    variances,
    preservedSnapshotIds,
    issues,
    workflowDiagnostics,
  });
}
