/**
 * DISTROVA — P4.10: Pure, Deterministic GRN Acceptance Validators &
 * Inventory Authority Posting-Intent Boundary.
 *
 * STRICT INVARIANTS:
 * - Zero floating-point arithmetic for quantities.
 * - Zero `Date.now()`, zero `Math.random()`, zero `.localeCompare()`, zero mutation.
 * - Reuses P4.2 `RECEIPT_ACCEPTANCE_LIFECYCLE`, P4.8 receiving record, P4.9
 *   inspection record, and P3.3 `StockLedgerService.postReceipt` reference enums.
 * - Eligibility != Approval != Inventory Posting.
 * - Approver actor MUST differ from BOTH receiving and inspection actors (SoD).
 * - AI actors (`ActorKind.AiAgent`) are permanently denied ALL approval/posting actions.
 * - Posting is strictly NOT EXECUTABLE in P4.10 (`isExecutable: false`).
 * - Unknown posting outcomes are NEVER treated as success or failure.
 * - `rolePermissionMatrixVerified` remains `false`.
 */

import { resolveBusinessDateForTimezone } from './batchInventory.ts';
import type { GoodsInspectionRecord } from './goodsInspectionQualityContracts.ts';
import type { GoodsReceiptReceivingRecord } from './goodsReceiptReceivingContracts.ts';
import {
  GRN_ACCEPTANCE_CONTRACT_VERSION,
  GRN_ACCEPTANCE_NON_CLAIMS,
  GrnAcceptanceErrorCode,
  GrnAcceptanceSeverity,
  MAX_ACCEPTANCE_COLLECTION_SIZE,
  asPostingIntentLineId,
  type AcceptanceBatchScopeLookup,
  type AcceptanceEligibilityResult,
  type AcceptanceLifecycleTransitionRuleRef,
  type GrnAcceptanceDecisionRecord,
  type GrnAcceptanceEligibilitySummary,
  type GrnAcceptanceFinding,
  type GrnAcceptanceValidationResult,
  type GrnInventoryPostingIntent,
  type GrnPostingIntentLine,
  type GrnPostingReconciliationAssessment,
  type GrnPostingReconciliationStatus,
  type PostingIntentId,
} from './grnAcceptanceContracts.ts';
import {
  INVENTORY_EVENT_TYPES,
  INVENTORY_PERMISSIONS,
  InventoryReferenceType,
  InventoryTransactionType,
  MAX_INVENTORY_SCALED_QUANTITY,
  StockBucket,
  StockMovementDirection,
  StockMovementType,
} from './inventory.ts';
import {
  FORBIDDEN_PROTOTYPE_KEYS,
  parseStrictIsoTimestamp,
} from './inventoryEvidenceContracts.ts';
import { ReceiptAcceptanceLifecycleStatus } from './procurementContracts.ts';
import { RECEIPT_ACCEPTANCE_LIFECYCLE } from './procurementLifecycles.ts';
import { validateCrossTenantAndWarehouseScope } from './procurementValidators.ts';
import { asScaledQuantity, type ScaledQuantity } from './quantity.ts';
import {
  ActorKind,
  evaluateGovernanceGuard,
  type ActorId,
  type AuthPrincipal,
  type TenantContext,
  type TenantId,
} from './security.ts';
import type { WarehouseAccessGrant } from './securityTenantIsolationContracts.ts';
import { DISALLOWED_SUPPLIER_PII_FIELDS } from './supplierIdentityContracts.ts';
import type { WarehouseId } from './warehouse.ts';

// ---------------------------------------------------------------------------
// Internal Pure Helpers
// ---------------------------------------------------------------------------

function cmpAscii(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function makeFinding(
  code: GrnAcceptanceErrorCode,
  field: string,
  message: string,
  severity: GrnAcceptanceSeverity = GrnAcceptanceSeverity.Error,
): GrnAcceptanceFinding {
  return Object.freeze({ code, severity, field, message });
}

function makeResult<T>(
  value: T | null,
  findings: readonly GrnAcceptanceFinding[],
  statusOverride?: GrnAcceptanceValidationResult<T>['status'],
): GrnAcceptanceValidationResult<T> {
  const hasError = findings.some(
    (f) =>
      f.severity === GrnAcceptanceSeverity.Error ||
      f.severity === GrnAcceptanceSeverity.Critical,
  );
  const status: GrnAcceptanceValidationResult<T>['status'] = hasError
    ? 'INVALID'
    : statusOverride ?? 'VALID';
  return Object.freeze({
    valid: status === 'VALID',
    status,
    value: status === 'VALID' ? value : null,
    findings: Object.freeze([...findings]),
    contractVersion: GRN_ACCEPTANCE_CONTRACT_VERSION,
    nonClaims: GRN_ACCEPTANCE_NON_CLAIMS,
  });
}

function makeFailure<T>(
  findings: readonly GrnAcceptanceFinding[],
): GrnAcceptanceValidationResult<T> {
  return Object.freeze({
    valid: false,
    status: 'INVALID',
    value: null,
    findings: Object.freeze([...findings]),
    contractVersion: GRN_ACCEPTANCE_CONTRACT_VERSION,
    nonClaims: GRN_ACCEPTANCE_NON_CLAIMS,
  });
}

function checkScaledNonNegative(
  raw: unknown,
  field: string,
  findings: GrnAcceptanceFinding[],
): raw is ScaledQuantity {
  if (typeof raw !== 'bigint') {
    findings.push(
      makeFinding(
        GrnAcceptanceErrorCode.InvalidQuantity,
        field,
        `${field} must be a BigInt ScaledQuantity.`,
      ),
    );
    return false;
  }
  if (raw < 0n) {
    findings.push(
      makeFinding(
        GrnAcceptanceErrorCode.InvalidQuantity,
        field,
        `${field} cannot be negative.`,
      ),
    );
    return false;
  }
  if (raw > MAX_INVENTORY_SCALED_QUANTITY) {
    findings.push(
      makeFinding(
        GrnAcceptanceErrorCode.QuantityOverflow,
        field,
        `${field} exceeds BIGINT ceiling.`,
      ),
    );
    return false;
  }
  return true;
}

/** Deterministic BigInt-safe canonical JSON serializer. */
export function serializeAcceptanceDeterministically(value: unknown): string {
  const canonicalize = (node: unknown): unknown => {
    if (typeof node === 'bigint') return `${node.toString()}n`;
    if (node === null || typeof node !== 'object') return node;
    if (Array.isArray(node)) return node.map(canonicalize);
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(node as Record<string, unknown>).sort(cmpAscii)) {
      sorted[key] = canonicalize((node as Record<string, unknown>)[key]);
    }
    return sorted;
  };
  return JSON.stringify(canonicalize(value));
}

/** Recursively rejects forbidden prototype keys, disallowed PII keys, deep nesting & oversized arrays. */
export function detectAcceptanceHostileInput(
  value: unknown,
  maxDepth = 14,
): GrnAcceptanceValidationResult<true> {
  const findings: GrnAcceptanceFinding[] = [];
  const visited = new WeakSet<object>();

  const walk = (node: unknown, path: string, depth: number): void => {
    if (node === null || typeof node !== 'object') return;
    if (depth > maxDepth) {
      findings.push(
        makeFinding(
          GrnAcceptanceErrorCode.MalformedInput,
          path,
          `Input nesting depth exceeds ${maxDepth}.`,
        ),
      );
      return;
    }
    if (visited.has(node)) return;
    visited.add(node);

    if (Array.isArray(node)) {
      if (node.length > MAX_ACCEPTANCE_COLLECTION_SIZE) {
        findings.push(
          makeFinding(
            GrnAcceptanceErrorCode.CollectionLimitExceeded,
            path,
            `Collection length ${node.length} exceeds limit ${MAX_ACCEPTANCE_COLLECTION_SIZE}.`,
          ),
        );
        return;
      }
      for (let i = 0; i < node.length; i++) {
        walk(node[i], `${path}[${i}]`, depth + 1);
      }
      return;
    }

    for (const key of Object.getOwnPropertyNames(node)) {
      if (FORBIDDEN_PROTOTYPE_KEYS.has(key)) {
        findings.push(
          makeFinding(
            GrnAcceptanceErrorCode.PrototypePollutionKey,
            `${path}.${key}`,
            `Forbidden prototype key "${key}" rejected.`,
            GrnAcceptanceSeverity.Critical,
          ),
        );
      } else if (DISALLOWED_SUPPLIER_PII_FIELDS.has(key)) {
        findings.push(
          makeFinding(
            GrnAcceptanceErrorCode.DisallowedPiiField,
            `${path}.${key}`,
            `Disallowed personal PII field "${key}" rejected in acceptance evidence.`,
          ),
        );
      }
    }
    for (const key of Object.keys(node as Record<string, unknown>)) {
      walk((node as Record<string, unknown>)[key], `${path}.${key}`, depth + 1);
    }
  };

  walk(value, '$', 0);
  return makeResult<true>(true, findings);
}

// ---------------------------------------------------------------------------
// 1. Acceptance Lifecycle Validator (Reuses P4.2 RECEIPT_ACCEPTANCE_LIFECYCLE)
// ---------------------------------------------------------------------------

export interface AcceptanceTransitionRequest {
  readonly from: ReceiptAcceptanceLifecycleStatus;
  readonly to: ReceiptAcceptanceLifecycleStatus;
  readonly providedEvidence: readonly string[];
  readonly principal: AuthPrincipal | null | undefined;
  readonly tenantContext: TenantContext | null | undefined;
  readonly targetTenantId: TenantId;
  readonly targetWarehouseId: WarehouseId;
  readonly warehouseAccessGrant?: WarehouseAccessGrant | null;
  readonly receivedByActorId: ActorId;
  readonly inspectedByActorId: ActorId;
}

export function validateAcceptanceLifecycleTransition(
  request: AcceptanceTransitionRequest,
): GrnAcceptanceValidationResult<AcceptanceLifecycleTransitionRuleRef> {
  const findings: GrnAcceptanceFinding[] = [];
  const allStates = RECEIPT_ACCEPTANCE_LIFECYCLE.allStates;

  if (!allStates.includes(request.from)) {
    findings.push(
      makeFinding(
        GrnAcceptanceErrorCode.InvalidLifecycleState,
        'from',
        `Unknown acceptance state "${String(request.from)}".`,
      ),
    );
  }
  if (!allStates.includes(request.to)) {
    findings.push(
      makeFinding(
        GrnAcceptanceErrorCode.InvalidLifecycleState,
        'to',
        `Unknown acceptance state "${String(request.to)}".`,
      ),
    );
  }
  if (findings.length > 0) return makeFailure<AcceptanceLifecycleTransitionRuleRef>(findings);

  if (request.from === request.to) {
    return makeFailure<AcceptanceLifecycleTransitionRuleRef>([
      makeFinding(
        GrnAcceptanceErrorCode.SelfTransitionRejected,
        'to',
        `Self-transition "${request.from}" -> "${request.to}" rejected.`,
      ),
    ]);
  }
  if (RECEIPT_ACCEPTANCE_LIFECYCLE.terminalStates.includes(request.from)) {
    return makeFailure<AcceptanceLifecycleTransitionRuleRef>([
      makeFinding(
        GrnAcceptanceErrorCode.TerminalStateLocked,
        'from',
        `Terminal state "${request.from}" cannot transition to "${request.to}".`,
      ),
    ]);
  }

  const rule = RECEIPT_ACCEPTANCE_LIFECYCLE.transitions.find(
    (r) => r.from === request.from && r.to === request.to,
  );
  if (!rule) {
    return makeFailure<AcceptanceLifecycleTransitionRuleRef>([
      makeFinding(
        GrnAcceptanceErrorCode.IllegalLifecycleTransition,
        'transition',
        `Illegal acceptance transition "${request.from}" -> "${request.to}".`,
      ),
    ]);
  }

  if (!request.tenantContext || request.tenantContext.source !== 'auth_token') {
    findings.push(
      makeFinding(
        GrnAcceptanceErrorCode.TenantContextUnverified,
        'tenantContext',
        'Verified auth_token TenantContext required.',
      ),
    );
  } else if (request.tenantContext.tenantId !== request.targetTenantId) {
    findings.push(
      makeFinding(
        GrnAcceptanceErrorCode.TenantMismatch,
        'targetTenantId',
        'TenantContext mismatch.',
      ),
    );
  }

  if (!request.principal) {
    findings.push(
      makeFinding(
        GrnAcceptanceErrorCode.PermissionDenied,
        'principal',
        'Authenticated principal required.',
      ),
    );
  } else if (request.principal.actorKind === ActorKind.AiAgent) {
    findings.push(
      makeFinding(
        GrnAcceptanceErrorCode.AiMutationForbidden,
        'principal.actorKind',
        'AI actors are permanently denied GRN acceptance approvals.',
        GrnAcceptanceSeverity.Critical,
      ),
    );
  } else {
    const guard = evaluateGovernanceGuard({
      principal: request.principal,
      targetTenantId: request.targetTenantId,
      requiredPermission: rule.requiredPermission,
      isStateMutating: true,
    });
    if (!guard.allowed) {
      findings.push(
        makeFinding(
          request.principal.tenantId !== request.targetTenantId
            ? GrnAcceptanceErrorCode.TenantMismatch
            : GrnAcceptanceErrorCode.PermissionDenied,
          'principal',
          guard.reason,
        ),
      );
    }
    if (rule.requiresSegregationOfDuties) {
      if (request.principal.actorId === request.receivedByActorId) {
        findings.push(
          makeFinding(
            GrnAcceptanceErrorCode.SegregationOfDutiesViolation,
            'principal.actorId',
            `Approval actor "${request.principal.actorId}" cannot equal receiving actor.`,
            GrnAcceptanceSeverity.Critical,
          ),
        );
      }
      if (request.principal.actorId === request.inspectedByActorId) {
        findings.push(
          makeFinding(
            GrnAcceptanceErrorCode.SegregationOfDutiesViolation,
            'principal.actorId',
            `Approval actor "${request.principal.actorId}" cannot equal inspection actor.`,
            GrnAcceptanceSeverity.Critical,
          ),
        );
      }
    }
  }

  if (rule.requiresWarehouseScope) {
    if (!request.warehouseAccessGrant || request.warehouseAccessGrant.status === 'unavailable') {
      findings.push(
        makeFinding(
          GrnAcceptanceErrorCode.WarehouseAccessUnavailable,
          'warehouseAccessGrant',
          'WarehouseAccessGrant unavailable (fail-closed per MW-GAP-10).',
        ),
      );
    } else if (request.warehouseAccessGrant.tenantId !== request.targetTenantId) {
      findings.push(
        makeFinding(
          GrnAcceptanceErrorCode.TenantMismatch,
          'warehouseAccessGrant.tenantId',
          'WarehouseAccessGrant tenant mismatch.',
        ),
      );
    } else if (
      !request.warehouseAccessGrant.allowedWarehouseIds.includes(request.targetWarehouseId)
    ) {
      findings.push(
        makeFinding(
          GrnAcceptanceErrorCode.WarehouseAccessDenied,
          'warehouseAccessGrant.allowedWarehouseIds',
          `No access grant for warehouse "${request.targetWarehouseId}".`,
        ),
      );
    }
  }

  const providedSet = new Set(request.providedEvidence);
  for (const reqEv of [...rule.requiredEvidence].sort(cmpAscii)) {
    if (!providedSet.has(reqEv)) {
      findings.push(
        makeFinding(
          GrnAcceptanceErrorCode.MissingRequiredEvidence,
          `evidence.${reqEv}`,
          `Missing required evidence "${reqEv}".`,
        ),
      );
    }
  }

  return makeResult<AcceptanceLifecycleTransitionRuleRef>(
    Object.freeze({
      from: rule.from,
      to: rule.to,
      requiredPermission: rule.requiredPermission,
      requiredEvidence: rule.requiredEvidence,
      requiresSegregationOfDuties: rule.requiresSegregationOfDuties,
      requiresWarehouseScope: rule.requiresWarehouseScope,
    }),
    findings,
  );
}

// ---------------------------------------------------------------------------
// 2. Scope, Actor Spoofing, SoD, Policy Version & Evidence Linkage Validator
// ---------------------------------------------------------------------------

export function validateAcceptanceScopeAndActors(
  decision: GrnAcceptanceDecisionRecord,
  grn: GoodsReceiptReceivingRecord | null,
  inspection: GoodsInspectionRecord | null,
  expectedTenantId: TenantId,
): GrnAcceptanceValidationResult<{ readonly decisionBusinessDate: string }> {
  const findings: GrnAcceptanceFinding[] = [];

  if (
    decision.isApprovalExecuted !== false ||
    decision.isInventoryPosted !== false ||
    decision.isSellableStockAvailable !== false ||
    decision.invokesStockLedgerService !== false ||
    decision.isValuationOrCostingAuthority !== false ||
    decision.isInvoiceRecognized !== false ||
    decision.isAccountsPayableEffect !== false
  ) {
    findings.push(
      makeFinding(
        GrnAcceptanceErrorCode.ClaimedAuthorityForbidden,
        'decision',
        'P4.10 acceptance contract cannot claim approval execution, stock posting, ledger invocation, valuation, invoice recognition, or AP effects.',
        GrnAcceptanceSeverity.Critical,
      ),
    );
  }

  const tsCheck = parseStrictIsoTimestamp(decision.decidedAtIso, 'decidedAtIso');
  if (!tsCheck.valid) {
    findings.push(
      makeFinding(
        GrnAcceptanceErrorCode.InvalidTimestampOrTimezone,
        'decidedAtIso',
        tsCheck.explanation,
      ),
    );
  }
  const tzRes = resolveBusinessDateForTimezone(
    decision.decidedAtIso,
    decision.decisionTimezone,
  );
  if (!tzRes.valid) {
    findings.push(
      makeFinding(
        GrnAcceptanceErrorCode.InvalidTimestampOrTimezone,
        'decisionTimezone',
        tzRes.message,
      ),
    );
  }

  // Actor spoofing, AI denial & SoD separation (approver != receiver && approver != inspector)
  const principal = decision.actorContext.principal;
  if (!principal) {
    findings.push(
      makeFinding(
        GrnAcceptanceErrorCode.PermissionDenied,
        'actorContext.principal',
        'Authenticated principal required.',
      ),
    );
  } else {
    if (principal.actorKind === ActorKind.AiAgent) {
      findings.push(
        makeFinding(
          GrnAcceptanceErrorCode.AiMutationForbidden,
          'actorContext.principal.actorKind',
          'AI actors are permanently denied GRN acceptance decisions.',
          GrnAcceptanceSeverity.Critical,
        ),
      );
    }
    if (decision.decidedBy !== principal.actorId) {
      findings.push(
        makeFinding(
          GrnAcceptanceErrorCode.ActorSpoofingDetected,
          'decidedBy',
          `Declared decidedBy ("${decision.decidedBy}") mismatches principal actorId ("${principal.actorId}").`,
          GrnAcceptanceSeverity.Critical,
        ),
      );
    }
    if (decision.decidedBy === decision.actorContext.receivedByActorId) {
      findings.push(
        makeFinding(
          GrnAcceptanceErrorCode.SegregationOfDutiesViolation,
          'decidedBy',
          'Acceptance actor cannot be the same actor who physically received the GRN.',
          GrnAcceptanceSeverity.Critical,
        ),
      );
    }
    if (decision.decidedBy === decision.actorContext.inspectedByActorId) {
      findings.push(
        makeFinding(
          GrnAcceptanceErrorCode.SegregationOfDutiesViolation,
          'decidedBy',
          'Acceptance actor cannot be the same actor who inspected the GRN.',
          GrnAcceptanceSeverity.Critical,
        ),
      );
    }
  }

  const scopeCheck = validateCrossTenantAndWarehouseScope({
    tenantContext: decision.actorContext.tenantContext,
    principal,
    documentTenantId: expectedTenantId,
    referencedTenantIds: [
      { field: 'decision.tenantId', tenantId: decision.tenantId },
      ...(grn ? [{ field: 'grn.tenantId', tenantId: grn.tenantId }] : []),
      ...(inspection ? [{ field: 'inspection.tenantId', tenantId: inspection.tenantId }] : []),
    ],
    documentWarehouseId: decision.warehouseId,
    referencedWarehouseIds: [
      ...(grn ? [{ field: 'grn.warehouseId', warehouseId: grn.warehouseId }] : []),
      ...(inspection ? [{ field: 'inspection.warehouseId', warehouseId: inspection.warehouseId }] : []),
    ],
    warehouseAccessGrant: decision.actorContext.warehouseAccessGrant,
  });
  if (!scopeCheck.valid) {
    for (const f of scopeCheck.findings) {
      findings.push(
        makeFinding(
          f.code.includes('TENANT_CONTEXT')
            ? GrnAcceptanceErrorCode.TenantContextUnverified
            : f.code.includes('TENANT')
              ? GrnAcceptanceErrorCode.TenantMismatch
              : f.code.includes('ACCESS_UNAVAILABLE')
                ? GrnAcceptanceErrorCode.WarehouseAccessUnavailable
                : f.code.includes('ACCESS_DENIED')
                  ? GrnAcceptanceErrorCode.WarehouseAccessDenied
                  : GrnAcceptanceErrorCode.WarehouseMismatch,
          f.field,
          f.message,
        ),
      );
    }
  }

  if (grn) {
    if (decision.goodsReceiptId !== grn.goodsReceiptId) {
      findings.push(
        makeFinding(GrnAcceptanceErrorCode.ReceiptMismatch, 'goodsReceiptId', 'Acceptance goodsReceiptId mismatches GRN.'),
      );
    }
    if (decision.supplierId !== grn.supplierId) {
      findings.push(
        makeFinding(GrnAcceptanceErrorCode.SupplierMismatch, 'supplierId', 'Acceptance supplierId mismatches GRN supplierId.'),
      );
    }
    if (decision.purchaseOrderId !== grn.purchaseOrderId || decision.poRevisionId !== grn.poRevisionId) {
      findings.push(
        makeFinding(GrnAcceptanceErrorCode.ReceiptMismatch, 'purchaseOrderId', 'Acceptance PO/revision linkage mismatches GRN.'),
      );
    }
  }

  if (inspection) {
    if (decision.inspectionId !== inspection.inspectionId) {
      findings.push(
        makeFinding(GrnAcceptanceErrorCode.InspectionMismatch, 'inspectionId', 'Acceptance inspectionId mismatches supplied inspection.'),
      );
    }
    if (decision.goodsReceiptId !== inspection.goodsReceiptId) {
      findings.push(
        makeFinding(GrnAcceptanceErrorCode.ReceiptMismatch, 'inspection.goodsReceiptId', 'Inspection goodsReceiptId mismatches acceptance goodsReceiptId.'),
      );
    }
    if (decision.supplierId !== inspection.supplierId) {
      findings.push(
        makeFinding(GrnAcceptanceErrorCode.SupplierMismatch, 'inspection.supplierId', 'Inspection supplierId mismatches acceptance supplierId.'),
      );
    }
    if (
      decision.expectedInspectionPolicyId !== inspection.policy.policyId ||
      decision.expectedInspectionPolicyVersionId !== inspection.policy.policyVersionId
    ) {
      findings.push(
        makeFinding(
          GrnAcceptanceErrorCode.StalePolicyVersion,
          'expectedInspectionPolicyVersionId',
          `Acceptance expected policy "${decision.expectedInspectionPolicyId}@${decision.expectedInspectionPolicyVersionId}" mismatches inspection policy "${inspection.policy.policyId}@${inspection.policy.policyVersionId}".`,
        ),
      );
    }
  }

  return makeResult<{ readonly decisionBusinessDate: string }>(
    Object.freeze({ decisionBusinessDate: tzRes.valid ? tzRes.value : '' }),
    findings,
  );
}

// ---------------------------------------------------------------------------
// 3. Quantity Reconciliation & Batch/Product Consistency Validator
// ---------------------------------------------------------------------------

export function validateAcceptanceQuantityReconciliation(
  decision: GrnAcceptanceDecisionRecord,
  grn: GoodsReceiptReceivingRecord | null,
  inspection: GoodsInspectionRecord | null,
  existingBatches: AcceptanceBatchScopeLookup = [],
): GrnAcceptanceValidationResult<{
  readonly totalReceivedQty: ScaledQuantity;
  readonly totalInspectedQty: ScaledQuantity;
  readonly totalPassedQty: ScaledQuantity;
  readonly totalConditionallyEligibleQty: ScaledQuantity;
  readonly totalFailedQty: ScaledQuantity;
  readonly totalDamagedQty: ScaledQuantity;
  readonly totalRejectedQty: ScaledQuantity;
  readonly totalQuarantinedQty: ScaledQuantity;
  readonly totalAcceptedQty: ScaledQuantity;
  readonly totalPendingQty: ScaledQuantity;
  readonly unresolvedPolicy: boolean;
}> {
  const findings: GrnAcceptanceFinding[] = [];
  let missingHistory = false;
  let unresolvedPolicy = false;

  if (decision.lines.length === 0) {
    return makeFailure([
      makeFinding(GrnAcceptanceErrorCode.MalformedInput, 'lines', 'Acceptance decision must contain at least one line.'),
    ]);
  }

  const pol = decision.policyRef;
  if (
    pol.resolutionState !== 'EXPLICIT_CALLER_SUPPLIED' ||
    !pol.signOffEvidenceRef ||
    pol.allowPartialAcceptance === null ||
    pol.allowConditionalAcceptance === null ||
    pol.requireConcessionApprovalForConditional === null
  ) {
    unresolvedPolicy = true;
    findings.push(
      makeFinding(
        GrnAcceptanceErrorCode.PolicyUnresolved,
        'policyRef',
        'Acceptance policy is unresolved or missing required parameters (no automatic acceptance permitted).',
        GrnAcceptanceSeverity.Warning,
      ),
    );
  }

  const grnLineMap = grn ? new Map(grn.lines.map((l) => [l.lineId, l])) : new Map();
  const inspLineMap = inspection
    ? new Map(inspection.lines.map((l) => [l.inspectionLineId, l]))
    : new Map();
  const batchMap = new Map(existingBatches.map((b) => [b.batchId, b]));

  let totalRec = 0n;
  let totalInsp = 0n;
  let totalPass = 0n;
  let totalCond = 0n;
  let totalFail = 0n;
  let totalDmg = 0n;
  let totalRej = 0n;
  let totalQuar = 0n;
  let totalAcc = 0n;
  let totalPend = 0n;

  for (let i = 0; i < decision.lines.length; i++) {
    const line = decision.lines[i];
    const q = line.quantities;

    if (grn) {
      const grnLine = grnLineMap.get(line.goodsReceiptLineId);
      if (!grnLine) {
        findings.push(makeFinding(GrnAcceptanceErrorCode.ReceiptLineMissing, `lines[${i}].goodsReceiptLineId`, `GRN line "${line.goodsReceiptLineId}" missing.`));
      } else {
        if (grnLine.productId !== null && grnLine.productId !== line.productId) {
          findings.push(makeFinding(GrnAcceptanceErrorCode.ProductMismatch, `lines[${i}].productId`, 'Acceptance productId mismatches GRN line.'));
        }
        if (grnLine.baseUnitId !== line.baseUnitId) {
          findings.push(makeFinding(GrnAcceptanceErrorCode.UnitMismatch, `lines[${i}].baseUnitId`, 'Acceptance baseUnitId mismatches GRN line.'));
        }
      }
    }

    if (inspection) {
      const inspLine = inspLineMap.get(line.inspectionLineId);
      if (!inspLine) {
        findings.push(makeFinding(GrnAcceptanceErrorCode.InspectionLineMissing, `lines[${i}].inspectionLineId`, `Inspection line "${line.inspectionLineId}" missing.`));
      } else {
        if (inspLine.goodsReceiptLineId !== line.goodsReceiptLineId) {
          findings.push(makeFinding(GrnAcceptanceErrorCode.ReceiptMismatch, `lines[${i}].goodsReceiptLineId`, 'Inspection line links to a different GRN line.'));
        }
        if (inspLine.productId !== line.productId) {
          findings.push(makeFinding(GrnAcceptanceErrorCode.ProductMismatch, `lines[${i}].productId`, 'Acceptance productId mismatches inspection line.'));
        }
        if (inspLine.batchExpiry.existingCanonicalBatchId !== line.batchId) {
          findings.push(makeFinding(GrnAcceptanceErrorCode.BatchMismatch, `lines[${i}].batchId`, 'Acceptance batchId mismatches inspection line batchId.'));
        }
      }
    }

    if (line.batchId) {
      const ref = batchMap.get(line.batchId);
      if (ref) {
        if (ref.tenantId !== decision.tenantId) {
          findings.push(makeFinding(GrnAcceptanceErrorCode.TenantMismatch, `lines[${i}].batchId`, 'BatchId tenant mismatch.'));
        }
        if (ref.warehouseId !== decision.warehouseId) {
          findings.push(makeFinding(GrnAcceptanceErrorCode.BatchMismatch, `lines[${i}].batchId`, 'BatchId warehouse mismatch.'));
        }
        if (ref.productId !== line.productId) {
          findings.push(makeFinding(GrnAcceptanceErrorCode.BatchMismatch, `lines[${i}].batchId`, 'BatchId product mismatch.'));
        }
      }
    }

    const ok =
      checkScaledNonNegative(q.receivedQty, `lines[${i}].receivedQty`, findings) &&
      checkScaledNonNegative(q.inspectedQty, `lines[${i}].inspectedQty`, findings) &&
      checkScaledNonNegative(q.passedQty, `lines[${i}].passedQty`, findings) &&
      checkScaledNonNegative(q.failedQty, `lines[${i}].failedQty`, findings) &&
      checkScaledNonNegative(q.damagedQty, `lines[${i}].damagedQty`, findings) &&
      checkScaledNonNegative(q.rejectedQty, `lines[${i}].rejectedQty`, findings) &&
      checkScaledNonNegative(q.quarantinedQty, `lines[${i}].quarantinedQty`, findings) &&
      checkScaledNonNegative(q.conditionallyEligibleQty, `lines[${i}].conditionallyEligibleQty`, findings) &&
      checkScaledNonNegative(q.acceptedQty, `lines[${i}].acceptedQty`, findings) &&
      checkScaledNonNegative(q.pendingQty, `lines[${i}].pendingQty`, findings) &&
      (q.previouslyAcceptedQty === null ||
        checkScaledNonNegative(q.previouslyAcceptedQty, `lines[${i}].previouslyAcceptedQty`, findings));
    if (!ok) continue;

    if (grn) {
      const grnLine = grnLineMap.get(line.goodsReceiptLineId);
      if (grnLine && q.receivedQty !== grnLine.quantities.currentReceivedQty) {
        findings.push(makeFinding(GrnAcceptanceErrorCode.EvidenceQuantityDrift, `lines[${i}].receivedQty`, 'receivedQty drifts from P4.8 GRN currentReceivedQty.'));
      }
    }
    if (inspection) {
      const inspLine = inspLineMap.get(line.inspectionLineId);
      if (
        inspLine &&
        (q.passedQty !== inspLine.quantities.passedQty ||
          q.conditionallyEligibleQty !== inspLine.quantities.conditionallyPassedQty ||
          q.failedQty !== inspLine.quantities.failedQty ||
          q.damagedQty !== inspLine.quantities.damagedQty ||
          q.rejectedQty !== inspLine.quantities.rejectedQty ||
          q.quarantinedQty !== inspLine.quantities.quarantinedQty ||
          q.pendingQty !== inspLine.quantities.pendingInspectionQty)
      ) {
        findings.push(makeFinding(GrnAcceptanceErrorCode.EvidenceQuantityDrift, `lines[${i}].quantities`, 'Acceptance quantities drift from P4.9 inspection disposition.'));
      }
    }

    // Conservation invariants reusing P4.8/P4.9 semantics
    const inspSum = q.passedQty + q.failedQty + q.conditionallyEligibleQty;
    if (inspSum !== q.inspectedQty) {
      findings.push(makeFinding(GrnAcceptanceErrorCode.QuantityConservationFailed, `lines[${i}].inspectedQty`, `inspectedQty (${q.inspectedQty}) != passed + failed + conditionallyEligible (${inspSum}).`));
    }
    const physSum = inspSum + q.pendingQty;
    if (physSum !== q.receivedQty) {
      findings.push(makeFinding(GrnAcceptanceErrorCode.QuantityConservationFailed, `lines[${i}].receivedQty`, `receivedQty (${q.receivedQty}) != inspected + pending (${physSum}).`));
    }

    // Uninspected stock cannot be accepted
    if (q.acceptedQty > q.inspectedQty) {
      findings.push(
        makeFinding(
          GrnAcceptanceErrorCode.UninspectedAcceptanceForbidden,
          `lines[${i}].acceptedQty`,
          `acceptedQty (${q.acceptedQty}) exceeds inspectedQty (${q.inspectedQty}).`,
          GrnAcceptanceSeverity.Critical,
        ),
      );
    }

    // Over-acceptance guard: accepted cannot exceed passed + (conditional if allowed & approved)
    const conditionalUsable =
      pol.allowConditionalAcceptance === true &&
      (pol.requireConcessionApprovalForConditional === false || line.concessionApprovalRef !== null)
        ? q.conditionallyEligibleQty
        : 0n;
    const maxAcceptable = q.passedQty + conditionalUsable;
    if (q.acceptedQty > maxAcceptable) {
      if (q.conditionallyEligibleQty > 0n && pol.allowConditionalAcceptance === true && !line.concessionApprovalRef) {
        findings.push(
          makeFinding(
            GrnAcceptanceErrorCode.ConditionalApprovalMissing,
            `lines[${i}].concessionApprovalRef`,
            'Conditional quantity cannot be accepted without explicit concessionApprovalRef.',
          ),
        );
      } else {
        findings.push(
          makeFinding(
            GrnAcceptanceErrorCode.OverAcceptanceForbidden,
            `lines[${i}].acceptedQty`,
            `acceptedQty (${q.acceptedQty}) exceeds eligible pool (${maxAcceptable}).`,
            GrnAcceptanceSeverity.Critical,
          ),
        );
      }
    }

    if (
      line.decisionOutcome === 'partially_accept' &&
      pol.allowPartialAcceptance === false
    ) {
      findings.push(
        makeFinding(
          GrnAcceptanceErrorCode.PartialAcceptanceDisallowed,
          `lines[${i}].decisionOutcome`,
          'Partial acceptance is disallowed by explicit acceptance policy.',
        ),
      );
    }

    if (q.previouslyAcceptedQty === null) {
      missingHistory = true;
      findings.push(
        makeFinding(
          GrnAcceptanceErrorCode.MissingAcceptanceHistory,
          `lines[${i}].previouslyAcceptedQty`,
          'Authoritative prior acceptance history unavailable (never assumed zero).',
          GrnAcceptanceSeverity.Warning,
        ),
      );
    }

    totalRec += q.receivedQty;
    totalInsp += q.inspectedQty;
    totalPass += q.passedQty;
    totalCond += q.conditionallyEligibleQty;
    totalFail += q.failedQty;
    totalDmg += q.damagedQty;
    totalRej += q.rejectedQty;
    totalQuar += q.quarantinedQty;
    totalAcc += q.acceptedQty;
    totalPend += q.pendingQty;
  }

  return makeResult(
    Object.freeze({
      totalReceivedQty: asScaledQuantity(totalRec),
      totalInspectedQty: asScaledQuantity(totalInsp),
      totalPassedQty: asScaledQuantity(totalPass),
      totalConditionallyEligibleQty: asScaledQuantity(totalCond),
      totalFailedQty: asScaledQuantity(totalFail),
      totalDamagedQty: asScaledQuantity(totalDmg),
      totalRejectedQty: asScaledQuantity(totalRej),
      totalQuarantinedQty: asScaledQuantity(totalQuar),
      totalAcceptedQty: asScaledQuantity(totalAcc),
      totalPendingQty: asScaledQuantity(totalPend),
      unresolvedPolicy,
    }),
    findings,
    missingHistory ? 'UNAVAILABLE_HISTORY' : unresolvedPolicy ? 'UNRESOLVED_POLICY_REQUIRED' : 'VALID',
  );
}

// ---------------------------------------------------------------------------
// 4. Duplicate, Replay & Contradictory Decision Integrity Validator
// ---------------------------------------------------------------------------

export function validateNoDuplicateOrReplayAcceptance(
  decisions: readonly GrnAcceptanceDecisionRecord[],
): GrnAcceptanceValidationResult<true> {
  const hostile = detectAcceptanceHostileInput(decisions);
  if (!hostile.valid) return hostile;

  const findings: GrnAcceptanceFinding[] = [];
  const seenIds = new Set<string>();
  const seenKeys = new Set<string>();
  const seenGrnLineOutcome = new Map<string, string>();

  for (let i = 0; i < decisions.length; i++) {
    const d = decisions[i];
    if (seenIds.has(d.acceptanceDecisionId)) {
      findings.push(makeFinding(GrnAcceptanceErrorCode.DuplicateDecisionId, `decisions[${i}].acceptanceDecisionId`, `Duplicate acceptanceDecisionId "${d.acceptanceDecisionId}".`));
    } else {
      seenIds.add(d.acceptanceDecisionId);
    }
    if (!d.idempotencyKey || !d.idempotencyKey.trim()) {
      findings.push(makeFinding(GrnAcceptanceErrorCode.DuplicateIdempotencyKey, `decisions[${i}].idempotencyKey`, 'Non-empty idempotencyKey required.'));
    } else if (seenKeys.has(d.idempotencyKey)) {
      findings.push(makeFinding(GrnAcceptanceErrorCode.ReplayDetected, `decisions[${i}].idempotencyKey`, `Replay/duplicate idempotencyKey "${d.idempotencyKey}".`));
    } else {
      seenKeys.add(d.idempotencyKey);
    }

    const seenLineIds = new Set<string>();
    const seenLineKeys = new Set<string>();
    for (let j = 0; j < d.lines.length; j++) {
      const l = d.lines[j];
      if (seenLineIds.has(l.lineDecisionId)) {
        findings.push(makeFinding(GrnAcceptanceErrorCode.DuplicateLineDecisionId, `decisions[${i}].lines[${j}].lineDecisionId`, `Duplicate lineDecisionId "${l.lineDecisionId}".`));
      } else {
        seenLineIds.add(l.lineDecisionId);
      }
      if (!l.lineIdempotencyKey || !l.lineIdempotencyKey.trim()) {
        findings.push(makeFinding(GrnAcceptanceErrorCode.DuplicateIdempotencyKey, `decisions[${i}].lines[${j}].lineIdempotencyKey`, 'Non-empty lineIdempotencyKey required.'));
      } else if (seenLineKeys.has(l.lineIdempotencyKey)) {
        findings.push(makeFinding(GrnAcceptanceErrorCode.DuplicateIdempotencyKey, `decisions[${i}].lines[${j}].lineIdempotencyKey`, `Duplicate lineIdempotencyKey "${l.lineIdempotencyKey}".`));
      } else {
        seenLineKeys.add(l.lineIdempotencyKey);
      }
      const lineKey = `${d.goodsReceiptId}:${l.goodsReceiptLineId}`;
      const prevOutcome = seenGrnLineOutcome.get(lineKey);
      if (prevOutcome !== undefined && prevOutcome !== l.decisionOutcome) {
        findings.push(makeFinding(GrnAcceptanceErrorCode.ContradictoryLineDecision, `decisions[${i}].lines[${j}]`, `Contradictory outcomes ("${prevOutcome}" vs "${l.decisionOutcome}") for GRN line "${l.goodsReceiptLineId}".`));
      } else {
        seenGrnLineOutcome.set(lineKey, l.decisionOutcome);
      }
    }
  }

  return makeResult<true>(true, findings);
}

// ---------------------------------------------------------------------------
// 5. Full Pure Acceptance Eligibility Evaluator
// ---------------------------------------------------------------------------

export function evaluateGrnAcceptanceEligibility(
  decision: GrnAcceptanceDecisionRecord,
  grn: GoodsReceiptReceivingRecord | null,
  inspection: GoodsInspectionRecord | null,
  expectedTenantId: TenantId,
  existingBatches: AcceptanceBatchScopeLookup = [],
): GrnAcceptanceValidationResult<GrnAcceptanceEligibilitySummary> {
  const hostile = detectAcceptanceHostileInput(decision);
  if (!hostile.valid) return makeFailure<GrnAcceptanceEligibilitySummary>(hostile.findings);

  const scopeRes = validateAcceptanceScopeAndActors(decision, grn, inspection, expectedTenantId);
  const qtyRes = validateAcceptanceQuantityReconciliation(decision, grn, inspection, existingBatches);

  const findings: GrnAcceptanceFinding[] = [...scopeRes.findings, ...qtyRes.findings];
  const hasError = findings.some(
    (f) => f.severity === GrnAcceptanceSeverity.Error || f.severity === GrnAcceptanceSeverity.Critical,
  );
  if (hasError) return makeFailure<GrnAcceptanceEligibilitySummary>(findings);

  if (qtyRes.status === 'UNAVAILABLE_HISTORY') {
    return makeResult<GrnAcceptanceEligibilitySummary>(null, findings, 'UNAVAILABLE_HISTORY');
  }
  if (qtyRes.status === 'UNRESOLVED_POLICY_REQUIRED') {
    return makeResult<GrnAcceptanceEligibilitySummary>(null, findings, 'UNRESOLVED_POLICY_REQUIRED');
  }

  const evidenceRefs = new Set<string>(decision.supportingDocRefs);
  for (const l of decision.lines) {
    for (const ref of l.evidenceRefs) evidenceRefs.add(ref);
  }

  const inspOutcome = decision.inspectionEligibilityOutcome;
  let eligibilityResult: AcceptanceEligibilityResult;
  if (inspOutcome === 'UNRESOLVED_POLICY_REQUIRED') {
    eligibilityResult = 'UNRESOLVED_POLICY_REQUIRED';
  } else if (inspOutcome === 'BLOCKED_PENDING_EVIDENCE') {
    eligibilityResult = 'BLOCKED';
  } else if (inspOutcome === 'REJECTED_UNDER_SUPPLIED_POLICY') {
    eligibilityResult = 'REJECTED';
  } else if (inspOutcome === 'PARTIALLY_ELIGIBLE' || qtyRes.value!.totalPendingQty > 0n || qtyRes.value!.totalFailedQty > 0n) {
    eligibilityResult = 'PARTIALLY_ELIGIBLE';
  } else {
    eligibilityResult = 'ELIGIBLE_FOR_APPROVAL';
  }

  const totals = qtyRes.value!;
  return makeResult<GrnAcceptanceEligibilitySummary>(
    Object.freeze({
      acceptanceDecisionId: decision.acceptanceDecisionId,
      goodsReceiptId: decision.goodsReceiptId,
      inspectionId: decision.inspectionId,
      policyRefId: decision.policyRef.policyRefId,
      policyVersion: decision.policyRef.policyVersion,
      decisionBusinessDate: scopeRes.value!.decisionBusinessDate,
      eligibilityResult,
      totalReceivedQty: totals.totalReceivedQty,
      totalInspectedQty: totals.totalInspectedQty,
      totalPassedQty: totals.totalPassedQty,
      totalConditionallyEligibleQty: totals.totalConditionallyEligibleQty,
      totalFailedQty: totals.totalFailedQty,
      totalDamagedQty: totals.totalDamagedQty,
      totalRejectedQty: totals.totalRejectedQty,
      totalQuarantinedQty: totals.totalQuarantinedQty,
      totalAcceptedQty: totals.totalAcceptedQty,
      totalPendingQty: totals.totalPendingQty,
      evidenceRefsUsed: Object.freeze([...evidenceRefs].sort(cmpAscii)),
      isApprovalExecuted: false,
      isInventoryPosted: false,
      isSellableStockAvailable: false,
      invokesStockLedgerService: false,
      rolePermissionMatrixVerified: false,
    }),
    findings,
  );
}

// ---------------------------------------------------------------------------
// 6. Immutable Non-Executable Inventory Posting-Intent Builder
// ---------------------------------------------------------------------------

export function buildGrnInventoryPostingIntent(
  postingIntentId: PostingIntentId,
  decision: GrnAcceptanceDecisionRecord,
): GrnAcceptanceValidationResult<GrnInventoryPostingIntent> {
  const acceptedLines = decision.lines.filter((l) => l.quantities.acceptedQty > 0n);
  if (acceptedLines.length === 0) {
    return makeFailure<GrnInventoryPostingIntent>([
      makeFinding(
        GrnAcceptanceErrorCode.MalformedInput,
        'lines',
        'Posting intent requires at least one line with acceptedQty > 0n.',
      ),
    ]);
  }

  const intentLines: GrnPostingIntentLine[] = acceptedLines.map((l) =>
    Object.freeze({
      postingIntentLineId: asPostingIntentLineId(`pil-${l.lineDecisionId}`),
      goodsReceiptLineId: l.goodsReceiptLineId,
      acceptanceLineDecisionId: l.lineDecisionId,
      productId: l.productId,
      baseUnitId: l.baseUnitId,
      batchId: l.batchId,
      quantity: l.quantities.acceptedQty,
      movementType: StockMovementType.Receipt,
      direction: StockMovementDirection.In,
      targetBucket: StockBucket.Available,
      warehouseAttribution: Object.freeze({
        tenantId: decision.tenantId,
        warehouseId: decision.warehouseId,
      }),
    }),
  );

  const intent: GrnInventoryPostingIntent = Object.freeze({
    postingIntentId,
    contractVersion: GRN_ACCEPTANCE_CONTRACT_VERSION,
    targetAuthority: 'StockLedgerService.postReceipt',
    requiredPermission: INVENTORY_PERMISSIONS.WRITE,
    transactionType: InventoryTransactionType.Receipt,
    referenceType: InventoryReferenceType.Grn,
    expectedEventType: INVENTORY_EVENT_TYPES.RECEIPT_POSTED,
    tenantId: decision.tenantId,
    warehouseId: decision.warehouseId,
    goodsReceiptId: decision.goodsReceiptId,
    inspectionId: decision.inspectionId,
    acceptanceDecisionId: decision.acceptanceDecisionId,
    idempotencyKey: decision.idempotencyKey,
    lines: Object.freeze(intentLines),
    expectedPostingResultRef: Object.freeze({
      transactionId: null,
      postingId: null,
      movementIds: Object.freeze([]),
      idempotencyKey: decision.idempotencyKey,
      outcomeStatus: 'NOT_EXECUTABLE',
    }),
    executionStatus: 'NOT_EXECUTABLE_IN_P4_10',
    isExecutable: false,
    requiresDurableIdempotency: true,
    requiresAtomicAcceptanceAndPostingTx: true,
    warehousePostingEnabled: false,
    invokesStockLedgerService: false,
  });

  return makeResult<GrnInventoryPostingIntent>(intent, [
    makeFinding(
      GrnAcceptanceErrorCode.PostingNotExecutable,
      'executionStatus',
      'Posting intent built for contract boundary ONLY; StockLedgerService posting is disabled and not executable in P4.10.',
      GrnAcceptanceSeverity.Info,
    ),
  ]);
}

// ---------------------------------------------------------------------------
// 7. Posting Failure & Reconciliation Outcome Classifier
// ---------------------------------------------------------------------------

export function classifyGrnPostingReconciliationOutcome(
  input: {
    readonly reportedStatus: GrnPostingReconciliationStatus;
    readonly hasAuthoritativeTransactionId: boolean;
    readonly hasAuthoritativePostingId: boolean;
  },
): GrnPostingReconciliationAssessment {
  if (input.reportedStatus === 'DUPLICATE_REQUEST') {
    return Object.freeze({
      status: 'DUPLICATE_REQUEST',
      requiresManualReconciliation: false,
      treatAsSuccess: false,
      treatAsFailure: true,
      rationale: 'Duplicate idempotency request must be rejected without re-posting inventory.',
    });
  }
  if (input.reportedStatus === 'INCOMPLETE_EVIDENCE') {
    return Object.freeze({
      status: 'INCOMPLETE_EVIDENCE',
      requiresManualReconciliation: false,
      treatAsSuccess: false,
      treatAsFailure: true,
      rationale: 'Incomplete acceptance/inspection evidence blocks posting execution.',
    });
  }
  if (input.reportedStatus === 'POSTING_REQUEST_REJECTED') {
    return Object.freeze({
      status: 'POSTING_REQUEST_REJECTED',
      requiresManualReconciliation: false,
      treatAsSuccess: false,
      treatAsFailure: true,
      rationale: 'Explicit authoritative rejection confirmed no posting occurred.',
    });
  }
  if (input.reportedStatus === 'NOT_EXECUTABLE') {
    return Object.freeze({
      status: 'NOT_EXECUTABLE',
      requiresManualReconciliation: false,
      treatAsSuccess: false,
      treatAsFailure: false,
      rationale: 'P4.10 boundary is non-executable; no posting attempt was made.',
    });
  }
  if (
    input.reportedStatus === 'UNKNOWN_OUTCOME_RECONCILIATION_REQUIRED' ||
    (input.reportedStatus === 'CONFIRMED_POSTED_EXTERNAL_REF' &&
      (!input.hasAuthoritativeTransactionId || !input.hasAuthoritativePostingId))
  ) {
    return Object.freeze({
      status: 'UNKNOWN_OUTCOME_RECONCILIATION_REQUIRED',
      requiresManualReconciliation: true,
      treatAsSuccess: false,
      treatAsFailure: false,
      rationale: 'Unknown or unverified posting outcome must NEVER be assumed successful or failed; durable reconciliation required.',
    });
  }
  if (input.reportedStatus === 'MISSING_AUTHORITATIVE_RESULT') {
    return Object.freeze({
      status: 'MISSING_AUTHORITATIVE_RESULT',
      requiresManualReconciliation: true,
      treatAsSuccess: false,
      treatAsFailure: false,
      rationale: 'Missing authoritative StockLedgerService result requires reconciliation via durable idempotency key.',
    });
  }
  return Object.freeze({
    status: 'CONFIRMED_POSTED_EXTERNAL_REF',
    requiresManualReconciliation: false,
    treatAsSuccess: false,
    treatAsFailure: false,
    rationale: 'External posting reference supplied; P4.10 does not independently verify live database commit state.',
  });
}
