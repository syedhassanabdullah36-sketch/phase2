/**
 * P8.13 — Pure Reverse Logistics & Warehouse Return Handover Validators.
 *
 * Fail-closed deterministic evaluator bridging P8.12 delivery outcomes to
 * verified P7.07 (inspection), P7.13 (quarantine/quality disposition), and
 * P7.15 (warehouse return governance) contracts while delegating lifecycle
 * state transitions strictly to P8.04 (`driver_return_declaration` and
 * `warehouse_return_handover`).
 *
 * Preserves `DELIVERY_LOCK_SUB_TIER = '5.75'` and `WAREHOUSE_POSTING_DISABLED`.
 * Deep-import only; `src/shared/index.ts` is intentionally NOT modified.
 */

import {
  DELIVERY_LOCK_SUB_TIER,
  type DriverReturnDeclarationStatus,
  type WarehouseReturnHandoverStatus,
} from './deliveryContracts.ts';
import {
  REVERSE_LOGISTICS_GOVERNANCE_VERSION,
  REVERSE_LOGISTICS_NON_CLAIMS,
  ReverseLogisticsErrorCode,
  type EvaluateReverseLogisticsInput,
  type ReverseLogisticsEvaluationResult,
  type ReverseLogisticsIssue,
  type ReverseLogisticsLifecycleStages,
} from './deliveryReverseLogisticsContracts.ts';
import {
  DELIVERY_WORKFLOW_CONTRACT_VERSION,
  type DeliveryTransitionPreconditionFacts,
} from './deliveryWorkflowContracts.ts';
import type { DeliveryWorkflowDiagnostic } from './deliveryWorkflowErrors.ts';
import { validateAuthorityBoundariesInvariant } from './deliveryWorkflowInvariants.ts';
import { evaluateDeliveryTransition } from './deliveryWorkflowValidators.ts';
import { MAX_INVENTORY_SCALED_QUANTITY } from './inventory.ts';
import { ActorKind } from './security.ts';
import type { ReturnStockClassification } from './warehouseReturnContracts.ts';

const SHA256_HEX_RE = /^[a-f0-9]{64}$/;

const NON_SALEABLE_CLASSIFICATIONS: ReadonlySet<ReturnStockClassification> = new Set([
  'quarantine',
  'damaged',
  'expired',
  'recalled',
  'rejected',
]);

const TERMINAL_DECL_STATUSES: ReadonlySet<DriverReturnDeclarationStatus> = new Set([
  'handed_over_uninspected',
  'handover_discrepancy',
]);

const TERMINAL_HANDOVER_STATUSES: ReadonlySet<WarehouseReturnHandoverStatus> = new Set([
  'closed_physical_handover',
]);

function isNonEmpty(v: unknown, maxLen = 512): v is string {
  return typeof v === 'string' && v.trim().length > 0 && v.length <= maxLen;
}

function isValidScaledNonNeg(v: unknown): v is bigint {
  return typeof v === 'bigint' && v >= 0n && v <= MAX_INVENTORY_SCALED_QUANTITY;
}

function hasUntrustedOverride(input: EvaluateReverseLogisticsInput): boolean {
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

function buildResult(params: {
  allowed: boolean;
  idempotentReplay: boolean;
  nextDeclarationVersion: number | null;
  nextHandoverVersion: number | null;
  p804DeclarationTransitionAllowed: boolean;
  p804HandoverTransitionAllowed: boolean;
  p7AuthorityUnavailable: boolean;
  conservationBalanced: boolean;
  stages: ReverseLogisticsLifecycleStages;
  preservedDeclarationHistoryIds: readonly string[];
  totalDeclaredQty: bigint;
  totalPhysicallyReceivedQty: bigint;
  totalDisputedOrDamagedQty: bigint;
  totalUnreceivedOrUnresolvedQty: bigint;
  issues: readonly ReverseLogisticsIssue[];
  workflowDiagnostics: readonly DeliveryWorkflowDiagnostic[];
}): ReverseLogisticsEvaluationResult {
  return Object.freeze({
    governanceVersion: REVERSE_LOGISTICS_GOVERNANCE_VERSION,
    lockSubTier: DELIVERY_LOCK_SUB_TIER,
    allowed: params.allowed,
    idempotentReplay: params.idempotentReplay,
    nextDeclarationVersion: params.nextDeclarationVersion,
    nextHandoverVersion: params.nextHandoverVersion,
    p804DeclarationTransitionAllowed: params.p804DeclarationTransitionAllowed,
    p804HandoverTransitionAllowed: params.p804HandoverTransitionAllowed,
    p7AuthorityUnavailable: params.p7AuthorityUnavailable,
    conservationBalanced: params.conservationBalanced,
    stages: Object.freeze({ ...params.stages }),
    preservedDeclarationHistoryIds: Object.freeze(
      params.preservedDeclarationHistoryIds as ReverseLogisticsEvaluationResult['preservedDeclarationHistoryIds'],
    ),
    totalDeclaredQty: params.totalDeclaredQty,
    totalPhysicallyReceivedQty: params.totalPhysicallyReceivedQty,
    totalDisputedOrDamagedQty: params.totalDisputedOrDamagedQty,
    totalUnreceivedOrUnresolvedQty: params.totalUnreceivedOrUnresolvedQty,
    requiresServerSideAuthorization: true as const,
    issues: Object.freeze(params.issues.map((i) => Object.freeze({ ...i }))),
    workflowDiagnostics: Object.freeze(
      params.workflowDiagnostics.map((d) => Object.freeze({ ...d })),
    ),
    executesLiveWarehouseReceiving: REVERSE_LOGISTICS_NON_CLAIMS.executesLiveWarehouseReceiving,
    executesLiveInspection: REVERSE_LOGISTICS_NON_CLAIMS.executesLiveInspection,
    movesStockLedger: REVERSE_LOGISTICS_NON_CLAIMS.movesStockLedger,
    declarationIsWarehouseReceipt: REVERSE_LOGISTICS_NON_CLAIMS.declarationIsWarehouseReceipt,
    warehouseReceiptIsSellableStock: REVERSE_LOGISTICS_NON_CLAIMS.warehouseReceiptIsSellableStock,
    inspectionIsInventoryPosting: REVERSE_LOGISTICS_NON_CLAIMS.inspectionIsInventoryPosting,
    dispositionApprovalIsStockMovement:
      REVERSE_LOGISTICS_NON_CLAIMS.dispositionApprovalIsStockMovement,
    issuesRefundOrCreditNote: REVERSE_LOGISTICS_NON_CLAIMS.issuesRefundOrCreditNote,
    postsFinancialOrKhataMutation: REVERSE_LOGISTICS_NON_CLAIMS.postsFinancialOrKhataMutation,
    replacesP7ReturnAuthority: REVERSE_LOGISTICS_NON_CLAIMS.replacesP7ReturnAuthority,
    enablesWarehousePosting: REVERSE_LOGISTICS_NON_CLAIMS.enablesWarehousePosting,
    mutatesP7Authority: REVERSE_LOGISTICS_NON_CLAIMS.mutatesP7Authority,
    isLiveAuthorization: REVERSE_LOGISTICS_NON_CLAIMS.isLiveAuthorization,
    isPersisted: REVERSE_LOGISTICS_NON_CLAIMS.isPersisted,
    hasStockBalanceMutation: REVERSE_LOGISTICS_NON_CLAIMS.hasStockBalanceMutation,
  });
}

/**
 * Pure, deterministic, fail-closed reverse-logistics & warehouse return
 * handover evaluator. Never mutates stock balances or invents P7 authority.
 */
export function evaluateReverseLogisticsHandover(
  input: EvaluateReverseLogisticsInput,
): ReverseLogisticsEvaluationResult {
  const issues: ReverseLogisticsIssue[] = [];
  const workflowDiagnostics: DeliveryWorkflowDiagnostic[] = [];
  const preservedDeclarationHistoryIds = input.priorReturnHistory.map((h) => h.declarationId);

  // 1. Authority boundary non-claims (reuse P8.06 invariant).
  if (input.requestedAuthorityClaims) {
    const boundaryDiags = validateAuthorityBoundariesInvariant(
      'warehouse_return_handover',
      input.requestedAuthorityClaims,
      input.operationId,
    );
    if (boundaryDiags.length > 0) {
      workflowDiagnostics.push(...boundaryDiags);
      issues.push({
        code: ReverseLogisticsErrorCode.NonClaimBoundaryBreach,
        severity: 'error',
        ref: input.declarationId,
        message: 'Requested authority claims violate P8.13 reverse-logistics non-claim boundaries.',
        recoveryGuidance:
          'Reverse-logistics governance cannot claim P3.3 stock ledger, refund, credit note, or warehouse posting authority.',
      });
    }
  }

  // 2. Fail closed on unavailable auth resolver or unverified tenant context.
  if (!input.auth.authResolverAvailable || input.auth.tenantContext.source !== 'auth_token') {
    issues.push({
      code: ReverseLogisticsErrorCode.AuthUnavailable,
      severity: 'error',
      ref: input.declarationId,
      message: 'Authentication resolver is unavailable or tenant context is unverified.',
      recoveryGuidance: 'Fail closed until server-verified auth_token context is available.',
    });
  }

  // 3. Reject untrusted client authorization/bypass claims.
  if (hasUntrustedOverride(input)) {
    issues.push({
      code: ReverseLogisticsErrorCode.UntrustedAuthClaim,
      severity: 'error',
      ref: input.declarationId,
      message: 'Untrusted client authorization, tenant, or bypass claims are rejected.',
      recoveryGuidance: 'Rely solely on server-verified principal and tenant context.',
    });
  }

  // 4. NO_AI across all consequential return, receiving, inspection, and approval roles.
  const roleKinds: Array<{ label: string; kind: ActorKind | null }> = [
    { label: 'principal', kind: input.auth.principal.actorKind },
    { label: 'driver', kind: input.actors.driverActorKind },
    { label: 'warehouse_receiver', kind: input.actors.warehouseReceiverActorKind },
    { label: 'inspector', kind: input.actors.inspectorActorKind },
    { label: 'approver', kind: input.actors.approverActorKind },
  ];
  for (const r of roleKinds) {
    if (r.kind === ActorKind.AiAgent) {
      issues.push({
        code: ReverseLogisticsErrorCode.AiActorForbidden,
        severity: 'error',
        ref: input.declarationId,
        message: `AI actor is forbidden for reverse-logistics role '${r.label}' (NO_AI).`,
        recoveryGuidance: 'Require an authenticated human actor for return and disposition decisions.',
      });
    }
  }

  // 5. Tenant & warehouse isolation.
  if (
    input.declarationTenantId !== input.tenantId ||
    input.auth.tenantContext.tenantId !== input.tenantId ||
    input.auth.principal.tenantId !== input.tenantId
  ) {
    issues.push({
      code: ReverseLogisticsErrorCode.CrossTenantMismatch,
      severity: 'error',
      ref: input.declarationId,
      message: 'One or more reverse-logistics references cross tenant boundaries.',
      recoveryGuidance: 'Reject cross-tenant return references permanently.',
    });
  }
  if (input.warehouseId !== input.expectedWarehouseId) {
    issues.push({
      code: ReverseLogisticsErrorCode.WarehouseMismatch,
      severity: 'error',
      ref: input.warehouseId,
      message: `Return destination warehouse '${input.warehouseId}' does not match expected '${input.expectedWarehouseId}'.`,
      recoveryGuidance: 'Route physical return handover strictly to the authorized destination warehouse.',
    });
  }

  // 6. Explicit P7 authority availability checks (fail closed; NEVER invent replacements).
  let p7AuthorityUnavailable = false;
  const requiresP7Return =
    input.action === 'receive_physical_handover' ||
    input.action === 'flag_handover_discrepancy' ||
    input.action === 'close_physical_handover' ||
    input.action === 'propose_disposition';
  const requiresP7InspectionAndQuality = input.action === 'propose_disposition';

  if (requiresP7Return && !input.p7Authority.p7ReturnGovernanceAvailable) {
    p7AuthorityUnavailable = true;
    issues.push({
      code: ReverseLogisticsErrorCode.P7AuthorityUnavailable,
      severity: 'error',
      ref: input.declarationId,
      message: 'P7.15 warehouse return governance authority is unavailable.',
      recoveryGuidance:
        'Hold return handover uninspected until P7.15 is available; never invent a replacement authority.',
    });
  }
  if (
    requiresP7InspectionAndQuality &&
    (!input.p7Authority.p7InspectionAvailable || !input.p7Authority.p7QualityDispositionAvailable)
  ) {
    p7AuthorityUnavailable = true;
    issues.push({
      code: ReverseLogisticsErrorCode.P7AuthorityUnavailable,
      severity: 'error',
      ref: input.declarationId,
      message: 'P7.07 inspection or P7.13 quality/disposition authority is unavailable.',
      recoveryGuidance:
        'Fail closed without inventing inspection or disposition decisions; retain goods in dock/quarantine custody.',
    });
  }

  // 7. Idempotency replay vs payload conflict.
  let idempotentReplay = false;
  if (!SHA256_HEX_RE.test(input.requestHashSha256) || !isNonEmpty(input.operationId, 128)) {
    issues.push({
      code: ReverseLogisticsErrorCode.DuplicateOperation,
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
        code: ReverseLogisticsErrorCode.IdempotencyPayloadConflict,
        severity: 'error',
        ref: input.operationId,
        message: 'operationId was previously used with a different SHA-256 payload hash.',
        recoveryGuidance: 'Reject conflicting replay; issue a new operationId for intentional changes.',
      });
    }
  }

  // 8. Duplicate warehouse handover acknowledgement protection.
  if (
    !idempotentReplay &&
    input.action === 'receive_physical_handover' &&
    input.returnHandoverId !== null &&
    input.existingHandoverIds.includes(input.returnHandoverId)
  ) {
    issues.push({
      code: ReverseLogisticsErrorCode.DoubleReceiptForbidden,
      severity: 'error',
      ref: input.returnHandoverId,
      message: `Duplicate warehouse return handover acknowledgement '${input.returnHandoverId}'.`,
      recoveryGuidance: 'Do not acknowledge the same physical return handover twice.',
    });
  }

  // 9. Optimistic concurrency checks (declaration & handover versions).
  if (
    !Number.isSafeInteger(input.declarationVersion) ||
    !Number.isSafeInteger(input.expectedDeclarationVersion) ||
    input.declarationVersion !== input.expectedDeclarationVersion
  ) {
    issues.push({
      code: ReverseLogisticsErrorCode.StaleVersion,
      severity: 'error',
      ref: input.declarationId,
      message: `Declaration version conflict: expected=${input.expectedDeclarationVersion} vs current=${input.declarationVersion}.`,
      recoveryGuidance: 'Reload latest declaration version before re-evaluating.',
    });
  }
  if (
    input.handoverVersion !== null &&
    input.expectedHandoverVersion !== null &&
    input.handoverVersion !== input.expectedHandoverVersion
  ) {
    issues.push({
      code: ReverseLogisticsErrorCode.StaleVersion,
      severity: 'error',
      ref: input.returnHandoverId,
      message: `Handover version conflict: expected=${input.expectedHandoverVersion} vs current=${input.handoverVersion}.`,
      recoveryGuidance: 'Reload latest warehouse return handover version before re-evaluating.',
    });
  }

  // 10. Closed trip with unresolved returns check + terminal state locks.
  const hasAnyUnresolvedReturn = input.lines.some((l) => l.unreceivedOrUnresolvedQty > 0n);
  if (input.tripStatus === 'closed' && hasAnyUnresolvedReturn) {
    issues.push({
      code: ReverseLogisticsErrorCode.TripClosedUnresolvedReturn,
      severity: 'error',
      ref: input.tripId,
      message: 'Trip is closed while unresolved return quantities remain unreceived.',
      recoveryGuidance:
        'Open a post-closure exception retaining unresolved quantities explicitly; never drop returns on trip close.',
    });
  }

  if (
    input.currentDeclarationStatus !== input.targetDeclarationStatus &&
    TERMINAL_DECL_STATUSES.has(input.currentDeclarationStatus)
  ) {
    issues.push({
      code: ReverseLogisticsErrorCode.TerminalStateLocked,
      severity: 'error',
      ref: input.declarationId,
      message: `Declaration is in terminal state '${input.currentDeclarationStatus}' and cannot be mutated.`,
      recoveryGuidance: 'Preserve declaration history immutably; open a new declaration if additional goods return.',
    });
  }
  if (
    input.currentHandoverStatus !== null &&
    input.targetHandoverStatus !== null &&
    input.currentHandoverStatus !== input.targetHandoverStatus &&
    TERMINAL_HANDOVER_STATUSES.has(input.currentHandoverStatus)
  ) {
    issues.push({
      code: ReverseLogisticsErrorCode.TerminalStateLocked,
      severity: 'error',
      ref: input.returnHandoverId,
      message: `Warehouse return handover is in terminal state '${input.currentHandoverStatus}'.`,
      recoveryGuidance: 'Preserve closed physical handover immutably.',
    });
  }

  // 11. Segregation of Duties for physical receipt, inspection, and disposition.
  const isWarehouseAction =
    input.action === 'receive_physical_handover' ||
    input.action === 'flag_handover_discrepancy' ||
    input.action === 'close_physical_handover';
  if (
    isWarehouseAction &&
    (!isNonEmpty(input.actors.warehouseReceiverActorId, 128) ||
      input.actors.warehouseReceiverActorId === input.actors.driverActorId)
  ) {
    issues.push({
      code: ReverseLogisticsErrorCode.SodViolation,
      severity: 'error',
      ref: input.returnHandoverId ?? input.declarationId,
      message: 'Warehouse return receiver must be independent from the driver (SoD).',
      recoveryGuidance: 'Assign an independent warehouse receiver distinct from driverActorId.',
    });
  }
  if (
    input.action === 'propose_disposition' &&
    (!isNonEmpty(input.actors.inspectorActorId, 128) ||
      input.actors.inspectorActorId === input.actors.driverActorId ||
      !isNonEmpty(input.actors.approverActorId, 128) ||
      input.actors.approverActorId === input.actors.driverActorId)
  ) {
    issues.push({
      code: ReverseLogisticsErrorCode.UnauthorizedDisposition,
      severity: 'error',
      ref: input.declarationId,
      message: 'Disposition requires independent inspector and approver distinct from the driver.',
      recoveryGuidance: 'Obtain independent P7.07/P7.13 inspector and supervisor approval.',
    });
  }

  // 12. Per-SKU/unit/batch exact BigInt quantity & custody reconciliation.
  const seenLines = new Set<string>();
  const priorReceivedTotals = new Map<string, bigint>();
  for (const h of input.priorReturnHistory) {
    for (const [mlId, qty] of h.physicallyReceivedByLineId.entries()) {
      priorReceivedTotals.set(mlId, (priorReceivedTotals.get(mlId) ?? 0n) + qty);
    }
  }

  let conservationBalanced = input.lines.length > 0;
  let totalDeclaredQty = 0n;
  let totalPhysicallyReceivedQty = 0n;
  let totalDisputedOrDamagedQty = 0n;
  let totalUnreceivedOrUnresolvedQty = 0n;
  let allReceivedVerifiedAndInspected = input.lines.length > 0;
  let allDispositionDetermined = input.lines.length > 0;

  if (input.lines.length === 0) {
    issues.push({
      code: ReverseLogisticsErrorCode.InvalidQuantity,
      severity: 'error',
      ref: input.declarationId,
      message: 'At least one return line is required for reverse-logistics evaluation.',
      recoveryGuidance: 'Supply per-SKU/unit/batch return lines.',
    });
  }

  for (const line of input.lines) {
    if (seenLines.has(line.manifestLineId)) {
      issues.push({
        code: ReverseLogisticsErrorCode.DuplicateLineRef,
        severity: 'error',
        ref: line.manifestLineId,
        message: `Duplicate manifestLineId '${line.manifestLineId}' in return declaration.`,
        recoveryGuidance: 'List each manifest line once to prevent double counting.',
      });
    }
    seenLines.add(line.manifestLineId);

    // Reject SKU, unit, or batch substitution.
    if (
      line.productId !== line.expectedProductId ||
      line.baseUnitId !== line.expectedBaseUnitId ||
      line.batchId !== line.expectedBatchId
    ) {
      issues.push({
        code: ReverseLogisticsErrorCode.SkuUnitBatchMismatch,
        severity: 'error',
        ref: line.manifestLineId,
        message: 'Returned SKU, unit, or batch does not match expected manifest line identity.',
        recoveryGuidance:
          'Reject substitution immediately and place goods in quarantine pending P7.07 verification.',
      });
    }

    const baseValid =
      isValidScaledNonNeg(line.eligibleNotDeliveredQty) &&
      isValidScaledNonNeg(line.priorDeclaredReturnQty) &&
      isValidScaledNonNeg(line.declaredReturnQty) &&
      isValidScaledNonNeg(line.priorPhysicallyReceivedQty) &&
      (line.physicallyReceivedQty === null || isValidScaledNonNeg(line.physicallyReceivedQty)) &&
      isValidScaledNonNeg(line.disputedQty) &&
      isValidScaledNonNeg(line.damagedQty) &&
      isValidScaledNonNeg(line.unreceivedOrUnresolvedQty);

    if (!baseValid) {
      conservationBalanced = false;
      issues.push({
        code: ReverseLogisticsErrorCode.InvalidQuantity,
        severity: 'error',
        ref: line.manifestLineId,
        message: 'All return line quantities must be non-negative exact BigInt scaled integers.',
        recoveryGuidance: 'Use QUANTITY_SCALE=1000 BigInt values within MAX_INVENTORY_SCALED_QUANTITY.',
      });
      continue;
    }

    if (!isNonEmpty(line.declarationReason, 512)) {
      issues.push({
        code: ReverseLogisticsErrorCode.MissingReason,
        severity: 'error',
        ref: line.manifestLineId,
        message: 'Each return line requires a non-empty declarationReason.',
        recoveryGuidance: 'Provide the operational reason for returning this line.',
      });
    }

    // Over-declaration guard against P8.12 eligible undelivered qty.
    if (
      line.priorDeclaredReturnQty + line.declaredReturnQty > line.eligibleNotDeliveredQty &&
      !isNonEmpty(line.excessAuthorityEvidenceRef, 256)
    ) {
      issues.push({
        code: ReverseLogisticsErrorCode.OverDeclarationForbidden,
        severity: 'error',
        ref: line.manifestLineId,
        message: `Declared return (${line.priorDeclaredReturnQty + line.declaredReturnQty}) exceeds eligible undelivered (${line.eligibleNotDeliveredQty}) without excessAuthorityEvidenceRef.`,
        recoveryGuidance: 'Attach explicit authority evidence or correct declared return quantity.',
      });
    }

    // Physical receipt accounting & double-receipt protection.
    const receivedNow = line.physicallyReceivedQty ?? 0n;
    const historyReceived = priorReceivedTotals.get(line.manifestLineId) ?? 0n;
    const effectivePriorReceived =
      line.priorPhysicallyReceivedQty > historyReceived
        ? line.priorPhysicallyReceivedQty
        : historyReceived;

    if (line.physicallyReceivedQty !== null) {
      if (effectivePriorReceived + receivedNow > line.declaredReturnQty) {
        issues.push({
          code: ReverseLogisticsErrorCode.DoubleReceiptForbidden,
          severity: 'error',
          ref: line.manifestLineId,
          message: `Cumulative physically received (${effectivePriorReceived + receivedNow}) exceeds declaredReturnQty (${line.declaredReturnQty}).`,
          recoveryGuidance: 'Reject duplicate or excess physical receipt; open discrepancy exception.',
        });
      }

      if (effectivePriorReceived + receivedNow + line.unreceivedOrUnresolvedQty !== line.declaredReturnQty) {
        conservationBalanced = false;
        issues.push({
          code: ReverseLogisticsErrorCode.ReceiptConservationMismatch,
          severity: 'error',
          ref: line.manifestLineId,
          message: `Receipt conservation breach: declared (${line.declaredReturnQty}) != cumulativeReceived (${effectivePriorReceived + receivedNow}) + unreceivedOrUnresolved (${line.unreceivedOrUnresolvedQty}).`,
          recoveryGuidance: 'Preserve exact shortfall in unreceivedOrUnresolvedQty without silent loss.',
        });
      }

      if (
        (line.unreceivedOrUnresolvedQty > 0n || line.disputedQty > 0n || line.damagedQty > 0n) &&
        !isNonEmpty(line.exceptionRefId, 128) &&
        !isNonEmpty(line.discrepancyResolutionId, 128)
      ) {
        issues.push({
          code: ReverseLogisticsErrorCode.DiscrepancyEvidenceRequired,
          severity: 'error',
          ref: line.manifestLineId,
          message: 'Shortfall, disputed, or damaged quantities require an explicit exceptionRefId or discrepancyResolutionId.',
          recoveryGuidance: 'Open an investigation exception so discrepancies are never silently lost.',
        });
      }
    } else if (isWarehouseAction) {
      issues.push({
        code: ReverseLogisticsErrorCode.ReceiptConservationMismatch,
        severity: 'error',
        ref: line.manifestLineId,
        message: 'Warehouse handover actions require explicit physicallyReceivedQty (never auto-converted from declared qty).',
        recoveryGuidance: 'Perform physical dock count and record exact BigInt physicallyReceivedQty.',
      });
    }

    // Condition, quarantine & disposition governance (reusing P7.13 / P7.15 classifications).
    const needsQuarantine =
      line.requiresQuarantine ||
      line.damagedQty > 0n ||
      (line.conditionClassification !== null &&
        NON_SALEABLE_CLASSIFICATIONS.has(line.conditionClassification));

    if (
      needsQuarantine &&
      (line.dispositionAction === 'restock_to_saleable' ||
        line.qualityDispositionAction === 'release_to_saleable')
    ) {
      issues.push({
        code: ReverseLogisticsErrorCode.UnsafeSaleableDisposition,
        severity: 'error',
        ref: line.manifestLineId,
        message: 'Damaged, expired, recalled, rejected, or quarantined goods cannot be marked restock_to_saleable/release_to_saleable.',
        recoveryGuidance: 'Route to P7.13 quarantine and non-saleable disposition review.',
      });
    }

    if (
      needsQuarantine &&
      input.action === 'propose_disposition' &&
      !isNonEmpty(line.quarantineCaseId, 128)
    ) {
      issues.push({
        code: ReverseLogisticsErrorCode.QuarantineRequired,
        severity: 'error',
        ref: line.manifestLineId,
        message: 'Quarantine-eligible goods require a P7.13 QuarantineCaseId before disposition proposal.',
        recoveryGuidance: 'Open a P7.13 quarantine case referencing this return line.',
      });
    }

    const lineInspected =
      line.physicallyReceivedQty !== null &&
      line.conditionClassification !== null &&
      (line.inspectionId !== null || line.inspectionSessionId !== null);
    if (!lineInspected) allReceivedVerifiedAndInspected = false;

    const lineDisposed =
      lineInspected &&
      (line.dispositionProposalId !== null || line.dispositionRecommendationId !== null) &&
      (line.dispositionAction !== null || line.qualityDispositionAction !== null);
    if (!lineDisposed) allDispositionDetermined = false;

    totalDeclaredQty += line.declaredReturnQty;
    totalPhysicallyReceivedQty += receivedNow;
    totalDisputedOrDamagedQty += line.disputedQty + line.damagedQty;
    totalUnreceivedOrUnresolvedQty += line.unreceivedOrUnresolvedQty;
  }

  // 13. Delegate lifecycle transitions strictly to P8.04 state machines.
  let p804DeclarationTransitionAllowed = true;
  let p804HandoverTransitionAllowed = true;
  let nextDeclarationVersion: number | null =
    input.currentDeclarationStatus === input.targetDeclarationStatus
      ? input.declarationVersion
      : null;
  let nextHandoverVersion: number | null =
    input.currentHandoverStatus !== null &&
    input.currentHandoverStatus === input.targetHandoverStatus
      ? input.handoverVersion
      : null;

  const commonFacts: DeliveryTransitionPreconditionFacts = {
    returnDeclaredQtyScaled: totalDeclaredQty,
    returnPhysicallyReceivedQtyScaled:
      input.lines.some((l) => l.physicallyReceivedQty !== null)
        ? totalPhysicallyReceivedQty
        : undefined,
    returnClaimsCommercialOrFinancial: false,
    autoRestockRequested: false,
    driverActorId: input.actors.driverActorId,
    warehouseIssuerActorId: input.actors.warehouseReceiverActorId,
    receivingDriverActorId: input.actors.driverActorId,
  };

  if (input.currentDeclarationStatus !== input.targetDeclarationStatus) {
    const declEval = evaluateDeliveryTransition({
      domain: 'driver_return_declaration',
      tenantId: input.tenantId,
      currentState: input.currentDeclarationStatus,
      targetState: input.targetDeclarationStatus,
      currentVersion: input.declarationVersion,
      command: {
        contractVersion: DELIVERY_WORKFLOW_CONTRACT_VERSION,
        operationId: `${input.operationId}:decl`,
        idempotencyKey: `idem:${input.operationId}:decl`,
        requestHashSha256: input.requestHashSha256,
        expectedVersion: input.expectedDeclarationVersion,
        occurredAtUtc: input.evaluatedAtUtc,
        evidenceKeys: [...input.evidenceKeys],
        referenceKeys: [...input.referenceKeys],
        referenceTenantIds: [input.declarationTenantId],
        reason: input.reason,
        approvalRefId: input.actors.approverActorId
          ? `approval:${input.actors.approverActorId}`
          : null,
        initiatorActorId: input.auth.principal.actorId,
        approverActorId: input.actors.approverActorId,
      },
      tenantContext: input.auth.tenantContext,
      principal: input.auth.principal,
      facts: commonFacts,
      priorOperationHashes: input.priorOperationHashes,
    });

    p804DeclarationTransitionAllowed = declEval.allowed;
    if (declEval.idempotentReplay) idempotentReplay = true;
    if (!declEval.allowed) {
      issues.push({
        code: ReverseLogisticsErrorCode.InvalidTransition,
        severity: 'error',
        ref: input.declarationId,
        message: `P8.04 driver_return_declaration transition ${input.currentDeclarationStatus} -> ${input.targetDeclarationStatus} denied: ${declEval.reason}`,
        recoveryGuidance: declEval.recoveryPath,
      });
    } else {
      nextDeclarationVersion = declEval.nextVersion;
    }
  }

  if (
    input.currentHandoverStatus !== null &&
    input.targetHandoverStatus !== null &&
    input.currentHandoverStatus !== input.targetHandoverStatus &&
    input.handoverVersion !== null &&
    input.expectedHandoverVersion !== null
  ) {
    const hoEval = evaluateDeliveryTransition({
      domain: 'warehouse_return_handover',
      tenantId: input.tenantId,
      currentState: input.currentHandoverStatus,
      targetState: input.targetHandoverStatus,
      currentVersion: input.handoverVersion,
      command: {
        contractVersion: DELIVERY_WORKFLOW_CONTRACT_VERSION,
        operationId: `${input.operationId}:ho`,
        idempotencyKey: `idem:${input.operationId}:ho`,
        requestHashSha256: input.requestHashSha256,
        expectedVersion: input.expectedHandoverVersion,
        occurredAtUtc: input.evaluatedAtUtc,
        evidenceKeys: [...input.evidenceKeys],
        referenceKeys: [...input.referenceKeys],
        referenceTenantIds: [input.declarationTenantId],
        reason: input.reason,
        approvalRefId: input.actors.approverActorId
          ? `approval:${input.actors.approverActorId}`
          : null,
        initiatorActorId: input.auth.principal.actorId,
        approverActorId: input.actors.approverActorId,
      },
      tenantContext: input.auth.tenantContext,
      principal: input.auth.principal,
      facts: commonFacts,
      priorOperationHashes: input.priorOperationHashes,
    });

    p804HandoverTransitionAllowed = hoEval.allowed;
    if (hoEval.idempotentReplay) idempotentReplay = true;
    if (!hoEval.allowed) {
      issues.push({
        code: ReverseLogisticsErrorCode.InvalidTransition,
        severity: 'error',
        ref: input.returnHandoverId,
        message: `P8.04 warehouse_return_handover transition ${input.currentHandoverStatus} -> ${input.targetHandoverStatus} denied: ${hoEval.reason}`,
        recoveryGuidance: hoEval.recoveryPath,
      });
    } else {
      nextHandoverVersion = hoEval.nextVersion;
    }
  }

  const hasErrors = issues.some((i) => i.severity === 'error');
  const allowed =
    !hasErrors &&
    p804DeclarationTransitionAllowed &&
    p804HandoverTransitionAllowed &&
    workflowDiagnostics.length === 0;

  // 14. Evaluate 6 strictly separated lifecycle stages (P3.3 is ALWAYS false here).
  const stages: ReverseLogisticsLifecycleStages = {
    driverDeclaredForReturn: totalDeclaredQty > 0n,
    preparedForHandover:
      input.targetDeclarationStatus === 'pending_warehouse_unload' ||
      input.targetDeclarationStatus === 'handed_over_uninspected' ||
      input.targetDeclarationStatus === 'handover_discrepancy',
    warehousePhysicallyReceived:
      input.lines.some((l) => l.physicallyReceivedQty !== null) &&
      input.returnHandoverId !== null &&
      isWarehouseAction
        ? allowed
        : input.currentHandoverStatus !== null &&
          input.lines.some((l) => l.physicallyReceivedQty !== null),
    warehouseVerifiedQtyAndCondition: allReceivedVerifiedAndInspected && !p7AuthorityUnavailable,
    p7DeterminedDisposition:
      allDispositionDetermined &&
      !p7AuthorityUnavailable &&
      input.p7Authority.p7ReturnGovernanceAvailable &&
      input.p7Authority.p7InspectionAvailable &&
      input.p7Authority.p7QualityDispositionAvailable,
    p33AuthorizedStockMovement: false as const,
  };

  return buildResult({
    allowed,
    idempotentReplay,
    nextDeclarationVersion: allowed ? nextDeclarationVersion : null,
    nextHandoverVersion: allowed ? nextHandoverVersion : null,
    p804DeclarationTransitionAllowed,
    p804HandoverTransitionAllowed,
    p7AuthorityUnavailable,
    conservationBalanced,
    stages,
    preservedDeclarationHistoryIds,
    totalDeclaredQty,
    totalPhysicallyReceivedQty,
    totalDisputedOrDamagedQty,
    totalUnreceivedOrUnresolvedQty,
    issues,
    workflowDiagnostics,
  });
}
